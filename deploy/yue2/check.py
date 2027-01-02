#!/usr/bin/env python3
"""Runs on this computer: measure the songs sing.py made, since nobody listened to them yet.

  ./check.py ~/song

For every song: the voice and the accompaniment on their own, what a program hears in the voice compared with the
lyrics, when every character is sung and how clearly, how the pitch moves, beats, loudness, silence, clipping and the ending.
Writes check.json, 清单.md, and a folder for every song. Nothing is deleted; done songs are skipped.

Needs ffmpeg and requirements-check.txt. What is heard is often wrong about singing, and no program here can
tell whether a song is good.
"""

import argparse
import difflib
import importlib.util
import json
import re
import shutil
from pathlib import Path

HERE = Path(__file__).resolve().parent
RATE = 48000


def music_check():
    """Loudness, silence, clipping and the ending are measured as for the background music."""
    spec = importlib.util.spec_from_file_location("music_check", HERE.parent / "music" / "check.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# --- words


def lines_of(lyrics):
    """[(section, line)]"""
    section, found = "", []
    for line in map(str.strip, lyrics.splitlines()):
        if tag := re.fullmatch(r"\[([^\]]*)\]", line):
            section = tag.group(1)
        elif line:
            found.append((section, line))
    return found


def characters(text):
    return re.findall(r"[\u4e00-\u9fff]|[A-Za-z']+", text)


def sounds(text_characters):
    """Written differently but pronounced the same counts as the same; so do pairs the programs mix up in singing."""
    from pypinyin import lazy_pinyin

    plain = []
    for one in text_characters:
        sound = lazy_pinyin(one)[0].lower()
        sound = re.sub(r"^(zh|ch|sh)", lambda m: m.group()[0], sound)
        plain.append(re.sub(r"ng$", "n", sound))
    return plain


def differences(wanted, heard):
    """[{kind, at, wanted, heard}]; at counts the characters of the lyrics."""
    found = []
    for kind, a, b, c, d in difflib.SequenceMatcher(None, sounds(wanted), sounds(heard), autojunk=False).get_opcodes():
        if kind != "equal":
            found.append({"kind": {"delete": "漏", "insert": "多", "replace": "不同"}[kind], "at": a, "wanted": "".join(wanted[a:b]), "heard": "".join(heard[c:d])})
    return found


def spelled(letters):
    """Pinyin as the aligner would hear it: it does not tell z, zh, c, ch, s, sh, q, j and x apart in singing, nor n and ng."""
    return re.sub(r"(?<=[aeiou])(ng|n)", "n", re.sub(r"zh|ch|sh|[zcsqjx]", "s", letters))


def clearness(text, letters):
    """0 to 1: how much of a line can be read from the sound alone, without guessing from what would make sense."""
    from pypinyin import lazy_pinyin

    wanted = spelled("".join(lazy_pinyin("".join(characters(text)))).lower())
    return round(difflib.SequenceMatcher(None, wanted, spelled(letters), autojunk=False).ratio(), 2)


# --- judging


def judge(one):
    """What to look out for; empty when nothing was found."""
    notes = []
    for wrong in one["differences"]:
        said = {"漏": f"没有听到“{wrong['wanted']}”", "多": f"多出“{wrong['heard']}”", "不同": f"“{wrong['wanted']}”听成“{wrong['heard']}”"}
        notes.append(said[wrong["kind"]])
    for line in one["lines"]:
        if line["clear"] < 0.4:
            notes.append(f"唱得不清楚：“{line['text']}”")
    if one["cut_short"]:
        notes.append("模型到了上限，没有唱完")
    if one["cut_off"]:
        notes.append("结尾没有收住")
    if one["flat_tops"]:
        notes.append(f"削波 {one['flat_tops']} 处")
    if one["silence"]["inside"] >= 1.5:
        notes.append(f"中间静音 {one['silence']['inside']} 秒")
    if one["intro"] > 12:
        notes.append(f"前奏 {one['intro']} 秒")
    if one["voice"]["female"] < 0.5:
        notes.append(f"不像女声（{one['voice']['female']:.0%}）")
    if one["pitch"]["spread"] < 2:
        notes.append(f"音高起伏小，像念白（{one['pitch']['spread']} 个半音）")
    return notes


def tempo(beats):
    """(BPM, how uneven the beats are in ms)"""
    import numpy as np

    steps = np.diff(beats)
    middle = float(np.median(steps))
    steady = steps[np.abs(steps - middle) < 0.2 * middle]
    return round(60 / float(steady.mean()), 1), round(float(steady.std()) * 1000)


# --- measuring


class Ears:
    """Loads every model once. They are kept where Hugging Face and torch keep theirs."""

    def __init__(self, threads):
        import torch
        from beat_this.inference import Audio2Beats
        from demucs.pretrained import get_model
        from qwen_asr import Qwen3ASRModel
        from torchaudio.pipelines import MMS_FA

        torch.set_num_threads(threads)
        self.torch = torch
        # four models, each best at one part; only the one for the voice is needed
        everything = get_model("htdemucs_ft")
        self.demucs = everything.models[everything.sources.index("vocals")].eval()
        self.qwen = Qwen3ASRModel.from_pretrained("Qwen/Qwen3-ASR-1.7B", dtype=torch.float32, device_map="cpu", max_new_tokens=1024)
        self.aligner = MMS_FA.get_model(with_star=False).eval()
        self.letters = MMS_FA.get_dict(star=None)
        self.beats = Audio2Beats(checkpoint_path="final0", device="cpu", dbn=False)

    def split(self, sound):
        """The voice, and the song without it; the two add up to the song exactly."""
        import numpy as np
        import soxr
        from demucs.apply import apply_model

        rate = self.demucs.samplerate
        mix = self.torch.from_numpy(soxr.resample(sound, RATE, rate).T.copy()).float()
        middle, scale = mix.mean(), mix.std() + 1e-8
        with self.torch.inference_mode():
            stems = apply_model(self.demucs, ((mix - middle) / scale)[None], shifts=1, split=True, overlap=0.25, device="cpu")[0]
        voice = soxr.resample((stems[self.demucs.sources.index("vocals")] * scale).T.numpy(), rate, RATE)
        voice = np.pad(voice, ((0, max(0, len(sound) - len(voice))), (0, 0)))[: len(sound)].astype("f4")
        return voice, sound - voice

    def words(self, voice16):
        return self.qwen.transcribe((voice16, 16000), language="Chinese")[0].text

    def align(self, voice16, wanted):
        """((start, end) of every character, what the sound spells from one time to another, heard twice). The text is given, so
        this finds a place even for what is not sung."""
        import numpy as np
        from pypinyin import lazy_pinyin
        from torchaudio.functional import forced_align, merge_tokens

        words = [[self.letters[letter] for letter in lazy_pinyin(one)[0].lower() if letter in self.letters] for one in wanted]
        # The model goes deaf for whole lines when it gets a song at once, and sometimes at the edges of a piece: so 20
        # seconds at a time with 2 more around them, and once more with the pieces starting 10 seconds later.
        frame, size, around = 320, 1000, 100
        count = len(voice16) // frame

        def listen(offset):
            pieces = []
            for at in [0, *range(offset or size, count, size)]:
                end = min(count, offset if at < offset else at + size)
                first = max(0, at - around)
                piece = voice16[first * frame : (end + around) * frame + 80]
                with self.torch.inference_mode():
                    part = self.aligner(self.torch.from_numpy(np.pad(piece, (0, max(0, 400 - len(piece)))))[None])[0][0]
                pieces.append(part[at - first : end - first])
            return self.torch.log_softmax(self.torch.cat(pieces), -1)

        both = [listen(0), listen(size // 2)]
        length = min(map(len, both))
        emission = self.torch.stack([one[:length] for one in both]).exp().mean(0).log()[None]
        path, scores = forced_align(emission, self.torch.tensor([sum(words, [])]), blank=0)
        spans = merge_tokens(path[0], scores[0].exp())
        step = frame / 16000
        found, i = [], 0
        for word in words:
            part = spans[i : i + len(word)]
            found.append([part[0].start * step, part[-1].end * step])
            i += len(word)
        # Only the start of a vowel is found, so a held note goes on until the next one or until the voice is gone.
        level = np.sqrt((voice16[: len(voice16) // frame * frame].reshape(-1, frame) ** 2).mean(1))
        silent = level < 0.05 * np.percentile(level, 95)
        for one, after in zip(found, [*found[1:], [len(voice16) / 16000] * 2]):
            at = int(one[1] * 50)
            while at < len(silent) and at / 50 < after[0] and not silent[at : at + 3].all():
                at += 1
            one[1] = max(one[1], min(at / 50, after[0]))
        letters = {number: letter for letter, number in self.letters.items()}
        best = [one.argmax(-1).tolist() for one in both]

        def spell(start, end):
            parts = [one[max(0, round(start / step) - 4) : round(end / step)] for one in best]
            return ["".join(letters[one] for i, one in enumerate(part) if one and (i == 0 or part[i - 1] != one)) for part in parts]

        return [(round(start, 3), round(end, 3)) for start, end in found], spell


def pitch_of(voice16):
    """One value every 10 ms in MIDI numbers, nan where nobody sings."""
    import librosa

    hertz, _, _ = librosa.pyin(voice16, fmin=100, fmax=1100, sr=16000, frame_length=1024, hop_length=160)
    return librosa.hz_to_midi(hertz)


def describe_pitch(midi):
    import numpy as np

    sung = midi[~np.isnan(midi)]
    low, middle, high = np.percentile(sung, [5, 50, 95])
    return {
        "low_hz": round(440 * 2 ** ((low - 69) / 12)),
        "median_hz": round(440 * 2 ** ((middle - 69) / 12)),
        "high_hz": round(440 * 2 ** ((high - 69) / 12)),
        "range": round(float(high - low), 1),
        "spread": round(float(sung.std()), 1),
    }


def how_female(voice16, torch, cache={}):
    """A classifier for speech; for singing only a hint, next to the pitch."""
    from transformers import Wav2Vec2Model, Wav2Vec2PreTrainedModel, Wav2Vec2Processor

    if not cache:

        class Head(torch.nn.Module):
            def __init__(self, config, labels):
                super().__init__()
                self.dense = torch.nn.Linear(config.hidden_size, config.hidden_size)
                self.dropout = torch.nn.Dropout(0)
                self.out_proj = torch.nn.Linear(config.hidden_size, labels)

            def forward(self, x):
                return self.out_proj(torch.tanh(self.dense(x)))

        class AgeGender(Wav2Vec2PreTrainedModel):
            def __init__(self, config):
                super().__init__(config)
                self.wav2vec2 = Wav2Vec2Model(config)
                self.age = Head(config, 1)
                self.gender = Head(config, 3)
                self.init_weights()

            def forward(self, x):
                state = self.wav2vec2(x)[0].mean(1)
                return self.age(state), torch.softmax(self.gender(state), 1)

        name = "audeering/wav2vec2-large-robust-24-ft-age-gender"
        cache["model"], cache["processor"] = AgeGender.from_pretrained(name).eval(), Wav2Vec2Processor.from_pretrained(name)
    ages, kinds = [], []
    for at in range(0, len(voice16) - 80000, 80000):
        piece = voice16[at : at + 80000]
        if (piece**2).mean() ** 0.5 < 0.01:
            continue
        with torch.inference_mode():
            age, kind = cache["model"](cache["processor"](piece, sampling_rate=16000, return_tensors="pt").input_values)
        ages.append(float(age) * 100)
        kinds.append(kind[0].tolist())  # female, male, child
    female = sum(k[0] + k[2] for k in kinds) / len(kinds)
    return {"female": round(female, 2), "age": round(sorted(ages)[len(ages) // 2])}


def measure(file, lyrics, ears, folder):
    import numpy as np
    import soundfile
    import soxr

    sound, rate = soundfile.read(file, dtype="float32", always_2d=True)
    if rate != RATE:
        raise ValueError(f"{file}: {rate} Hz")
    folder.mkdir(exist_ok=True)
    voice, rest = ears.split(sound)
    for name, one in (("voice", voice), ("accompaniment", rest)):
        soundfile.write(folder / f"{name}.wav", one, RATE, subtype="PCM_24")
    voice16 = soxr.resample(voice.mean(1), RATE, 16000).astype("f4")
    wanted_lines = lines_of(lyrics)
    wanted = characters("".join(line for _, line in wanted_lines))
    heard = ears.words(voice16)
    times, spell = ears.align(voice16, wanted)
    lines, i = [], 0
    for section, text in wanted_lines:
        count = len(characters(text))
        part = times[i : i + count]
        lines.append({"section": section, "text": text, "start": part[0][0], "end": part[-1][1], "clear": max(clearness(text, one) for one in spell(part[0][0], part[-1][1])), "characters": [{"text": c, "start": s, "end": e} for c, (s, e) in zip(characters(text), part)]})
        i += count
    beats, downbeats = ears.beats(sound.mean(1), RATE)
    bpm, uneven = tempo(beats)
    midi = pitch_of(voice16)
    np.save(folder / "pitch.npy", midi)
    return {
        **music_check().measure(file),
        "intro": lines[0]["start"],
        "heard": heard,
        "differences": differences(wanted, characters(heard)),
        "pitch": describe_pitch(midi),
        "voice": how_female(voice16, ears.torch),
        "bpm": bpm,
        "uneven_ms": uneven,
        "beats": [round(float(one), 3) for one in beats],
        "downbeats": [round(float(one), 3) for one in downbeats],
        "lines": lines,
    }


def table(checked):
    rows = ["| 编号 | 秒数 | 前奏 | BPM | 响度 LUFS | 真峰值 dBTP | 音域 Hz | 像女声 | 听写和歌词不同 | 清楚 | 要留意 |", "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |"]
    for one in checked:
        notes = "；".join(one["notes"]) or "没有发现问题"
        rows.append(f"| {one['name']} | {one['seconds']} | {one['intro']:.1f} | {one['bpm']} | {one['loudness']} | {one['true_peak']} | {one['pitch']['low_hz']}–{one['pitch']['high_hz']} | {one['voice']['female']:.0%} | {len(one['differences'])} | {sum(line['clear'] for line in one['lines']) / len(one['lines']):.0%} | {notes} |")
    return "\n".join(rows)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--threads", type=int, default=8)
    parser.add_argument("--part", default="1/1", help="2/3: only the second third of the songs, to run several at once; finish with one run without it")
    args = parser.parse_args()
    if not shutil.which("ffmpeg"):
        parser.error("install ffmpeg first")
    made = json.loads((args.folder / "manifest.json").read_text())
    songs = [one for one in made.values() if "result" in one]
    which, parts = map(int, args.part.split("/"))
    ears, checked = None, []
    for one in songs[which - 1 :: parts]:
        folder = args.folder / one["name"]
        file = folder / "check.json"
        if not file.exists():
            ears = ears or Ears(args.threads)
            numbers = measure(args.folder / f"{one['name']}.flac", one["lyrics"], ears, folder)
            file.write_text(json.dumps({"name": one["name"], "cut_short": one["result"]["cut_short"], **numbers}, ensure_ascii=False, indent=1) + "\n")
        checked.append(json.loads(file.read_text()))
        checked[-1]["notes"] = judge(checked[-1])
        print(one["name"], "；".join(checked[-1]["notes"]) or "ok", flush=True)
    if parts == 1:
        (args.folder / "check.json").write_text(json.dumps(checked, ensure_ascii=False, indent=1) + "\n")
        (args.folder / "清单.md").write_text(f"# YuE2 候选\n\n{len(checked)} 首。没有人听过，下面都是程序量的。\n\n{table(checked)}\n")
