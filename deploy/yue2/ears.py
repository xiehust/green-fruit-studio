"""Hearing a song: its voice alone, when every character is sung, what a program hears in it, and the beats. Used by check.py
on this computer and by listen.py on the machine. Needs requirements-check.txt or requirements-listen.txt."""

import difflib
import functools
import re

RATE = 48000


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


def tempo(beats):
    """(BPM, how uneven the beats are in ms)"""
    import numpy as np

    steps = np.diff(beats)
    middle = float(np.median(steps))
    steady = steps[np.abs(steps - middle) < 0.2 * middle]
    return round(60 / float(steady.mean()), 1), round(float(steady.std()) * 1000)


# --- measuring


class Ears:
    """Every model is loaded when it is first needed and can be let go with del, so that the card never holds all of them.
    They are kept where Hugging Face and torch keep theirs."""

    def __init__(self, threads, device="cpu"):
        import torch

        torch.set_num_threads(threads)
        self.torch, self.device = torch, device

    @functools.cached_property
    def demucs(self):
        from demucs.pretrained import get_model

        # four models, each best at one part; only the one for the voice is needed
        everything = get_model("htdemucs_ft")
        return everything.models[everything.sources.index("vocals")].eval()

    @functools.cached_property
    def qwen(self):
        from qwen_asr import Qwen3ASRModel

        kind = self.torch.float32 if self.device == "cpu" else self.torch.bfloat16
        return Qwen3ASRModel.from_pretrained("Qwen/Qwen3-ASR-1.7B", dtype=kind, device_map=self.device, max_new_tokens=1024)

    @functools.cached_property
    def aligner(self):
        from torchaudio.pipelines import MMS_FA

        return MMS_FA.get_model(with_star=False).eval().to(self.device)

    @functools.cached_property
    def letters(self):
        from torchaudio.pipelines import MMS_FA

        return MMS_FA.get_dict(star=None)

    @functools.cached_property
    def beats(self):
        from beat_this.inference import Audio2Beats

        return Audio2Beats(checkpoint_path="final0", device=self.device, dbn=False)

    def split(self, sound):
        """The voice, and the song without it; the two add up to the song exactly."""
        import numpy as np
        import soxr
        from demucs.apply import apply_model

        rate = self.demucs.samplerate
        mix = self.torch.from_numpy(soxr.resample(sound, RATE, rate).T.copy()).float()
        middle, scale = mix.mean(), mix.std() + 1e-8
        with self.torch.inference_mode():
            stems = apply_model(self.demucs, ((mix - middle) / scale)[None], shifts=1, split=True, overlap=0.25, device=self.device)[0].cpu()
        voice = soxr.resample((stems[self.demucs.sources.index("vocals")] * scale).T.numpy(), rate, RATE)
        voice = np.pad(voice, ((0, max(0, len(sound) - len(voice))), (0, 0)))[: len(sound)].astype("f4")
        return voice, sound - voice

    def words(self, voice16, language="Chinese"):
        return self.qwen.transcribe((voice16, 16000), language=language)[0].text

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
                    part = self.aligner(self.torch.from_numpy(np.pad(piece, (0, max(0, 400 - len(piece)))))[None].to(self.device))[0][0].float().cpu()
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

    def lines(self, voice16, lyrics):
        """[{section, text, start, end, clear, characters: [{text, start, end}]}]"""
        wanted = [(section, text, characters(text)) for section, text in lines_of(lyrics)]
        wanted = [one for one in wanted if one[2]]
        if not wanted:
            return []
        times, spell = self.align(voice16, [one for _, _, part in wanted for one in part])
        found, i = [], 0
        for section, text, sung in wanted:
            part = times[i : i + len(sung)]
            i += len(sung)
            start, end = part[0][0], part[-1][1]
            clear = max(clearness(text, one) for one in spell(start, end))
            found.append({"section": section, "text": text, "start": start, "end": end, "clear": clear, "characters": [{"text": c, "start": s, "end": e} for c, (s, e) in zip(sung, part)]})
        return found
