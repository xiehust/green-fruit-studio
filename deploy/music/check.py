#!/usr/bin/env python3
"""Runs on this computer: measure the pieces compose.py made, since nobody listened to them yet.

  ./check.py ~/music

Writes check.json, 清单.md (one table per mood) and <mood>-试听.mp3: the first 15 seconds of every piece,
one second apart, brought to the same loudness so that the louder one does not win. Nothing is deleted.

Needs ffmpeg and: pip install numpy faster-whisper torch transformers. Two models look for voices: Whisper for
words, and an AudioSet classifier for voices without words. Both are often wrong about music; they only say
which pieces to listen to first.
"""

import argparse
import json
import re
import subprocess
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

QUIET = -50  # dBFS; below this it counts as silence
PREVIEW_LOUDNESS = -18  # LUFS
# AudioSet classes: speech, shouting and whispering, singing of every kind, beatboxing, vocal music
VOICES = [*range(16), *range(27, 38), 218, 254]


def judge(one):
    """What to look out for in one piece; empty when nothing was found."""
    notes = []
    if one["flat_tops"]:
        notes.append(f"削波：{one['flat_tops']} 处")
    if one["loudness"] < -30:
        notes.append(f"太轻：{one['loudness']} LUFS")
    lead, inside, tail = one["silence"]["lead"], one["silence"]["inside"], one["silence"]["tail"]
    if lead >= 2:
        notes.append(f"开头静音 {lead} 秒")
    if inside >= 3:
        notes.append(f"中间静音 {inside} 秒")
    if tail >= 8:
        notes.append(f"结尾静音 {tail} 秒")
    if one["cut_off"]:
        notes.append("结尾没有收住，要自己渐弱")
    if one["words"]:
        notes.append("听写出了字：" + "；".join(f"{w['at']:.0f} 秒“{w['text']}”" for w in one["words"][:3]))
    if one["voice"]["score"] >= 0.3:
        notes.append(f"像人声：{one['voice']['at']} 秒附近，{one['voice']['kind']}（{one['voice']['score']:.0%}）")
    return notes


def is_words(text):
    """Whisper also names what it hears, as in [Music], (gentle piano) or ♪; that is not somebody speaking."""
    return bool(re.search(r"\w", re.sub(r"\[[^\]]*\]|\([^)]*\)|\*[^*]*\*", "", text)))


def is_heard(one):
    """The limits Whisper itself uses for "nobody is speaking", "only guessing" and "repeating itself"."""
    return one.no_speech_prob < 0.6 and one.avg_logprob > -1 and one.compression_ratio < 2.4 and is_words(one.text)


def ffmpeg(*args, feed=None):
    return subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-y", *map(str, args)], input=feed, capture_output=True, check=True)


def loudness(file, seconds=None):
    """Integrated loudness in LUFS, its range in LU, and the true peak in dBTP."""
    length = ["-t", seconds] if seconds else []
    said = ffmpeg(*length, "-i", file, "-af", "ebur128=peak=true:framelog=quiet", "-f", "null", "-").stderr.decode()
    summary = said[said.rindex("Summary:") :]
    return tuple(float(re.search(rf"{name}:\s+(-?[\d.]+|-?inf)", summary).group(1)) for name in ("I", "LRA", "Peak"))


def longest_run(flags):
    """(start, length) of the longest stretch of true values."""
    best, start = (0, 0), None
    for i, flag in enumerate([*flags, False]):
        if flag and start is None:
            start = i
        elif not flag and start is not None:
            best = max(best, (start, i - start), key=lambda run: run[1])
            start = None
    return best


def measure(file):
    import numpy as np

    raw = ffmpeg("-i", file, "-f", "f32le", "-ac", 2, "-ar", 44100, "-").stdout
    sound = np.frombuffer(raw, "<f4").reshape(-1, 2)
    peak = float(np.abs(sound).max())
    # A cut-off peak is flat: four samples in a row at the very top
    flat = 0
    for side in sound.T:
        top = np.abs(side) >= 0.9995 * peak
        runs = np.flatnonzero(np.convolve(top, np.ones(4), "valid") == 4)
        flat += int((np.diff(runs, prepend=-9) > 1).sum())
    step = 2205  # 50 ms
    frames = sound[: len(sound) // step * step].reshape(-1, step * 2)
    level = 20 * np.log10(np.sqrt((frames**2).mean(1)) + 1e-9)
    quiet = level < QUIET
    loud = np.flatnonzero(~quiet)
    lead, tail = (int(loud[0]), int(len(quiet) - 1 - loud[-1])) if len(loud) else (len(quiet), 0)
    inside = longest_run(quiet[lead : len(quiet) - tail].tolist())[1] if len(loud) else 0
    integrated, spread, true_peak = loudness(file)
    return {
        "seconds": round(len(sound) / 44100, 2),
        "loudness": integrated,
        "range": spread,
        "true_peak": true_peak,
        "flat_tops": flat,
        "silence": {name: round(count * 0.05, 1) for name, count in (("lead", lead), ("inside", inside), ("tail", tail))},
        "cut_off": bool(level[-5:].max() > -35),
    }


def listen(files, cache=None):
    """{file: (words, voice)}"""
    import numpy as np
    import torch
    from faster_whisper import WhisperModel
    from transformers import ASTFeatureExtractor, ASTForAudioClassification

    torch.set_num_threads(16)  # with all cores it gets slower as soon as the computer has other work
    workers = 4
    whisper = WhisperModel("medium", device="cpu", compute_type="int8", cpu_threads=8, num_workers=workers, download_root=cache)
    name = "MIT/ast-finetuned-audioset-10-10-0.4593"
    features = ASTFeatureExtractor.from_pretrained(name, cache_dir=cache)
    tagger = ASTForAudioClassification.from_pretrained(name, cache_dir=cache).eval()

    def words(sound):
        # Over music Whisper falls into repeating itself: one try, and never more than somebody could say in 30 s
        said, _ = whisper.transcribe(sound, condition_on_previous_text=False, temperature=0.0, beam_size=1, max_new_tokens=120)
        return [{"at": round(one.start, 1), "text": one.text.strip()} for one in said if is_heard(one)]

    def voice(sound):
        starts = range(0, max(1, len(sound) - 80000), 80000)
        pieces = [sound[at : at + 160000] for at in starts]
        with torch.inference_mode():
            scores = torch.sigmoid(tagger(**features(pieces, sampling_rate=16000, return_tensors="pt")).logits)[:, VOICES]
        best = int(scores.argmax())
        window, kind = divmod(best, len(VOICES))
        return {"score": round(float(scores.max()), 3), "kind": tagger.config.id2label[VOICES[kind]], "at": f"{window * 5}–{window * 5 + 10}"}

    sounds = [np.frombuffer(ffmpeg("-i", file, "-f", "f32le", "-ac", 1, "-ar", 16000, "-").stdout, "<f4") for file in files]
    with ThreadPoolExecutor(workers) as pool:
        said = list(pool.map(words, sounds))
    return {file: (said[i], voice(sounds[i])) for i, file in enumerate(files)}


def preview(files, target):
    """The first 15 seconds of each, a second apart."""
    inputs, chain = [], []
    for i, file in enumerate(files):
        measured, _, peak = loudness(file, 15)
        gain = min(PREVIEW_LOUDNESS - measured, -1 - peak)
        inputs += ["-t", 15, "-i", file]
        chain.append(f"[{i}]volume={gain:.2f}dB,afade=t=out:st=14.7:d=0.3,apad=pad_dur={1 if i < len(files) - 1 else 0}[p{i}]")
    joined = "".join(f"[p{i}]" for i in range(len(files)))
    ffmpeg(*inputs, "-filter_complex", ";".join(chain) + f";{joined}concat=n={len(files)}:v=0:a=1", "-b:a", "192k", target)


def table(mood, pieces):
    lines = [f"## {mood}", "", "| 编号 | 秒数 | 种子 | 响度 LUFS | 真峰值 dBTP | 像人声 | 要留意 | 提示词 |", "| --- | --- | --- | --- | --- | --- | --- | --- |"]
    for one in pieces:
        notes = "；".join(one["notes"]).replace("|", "/") or "没有发现问题"
        lines.append(f"| {one['name']} | {one['seconds']} | {one['seed']} | {one['loudness']} | {one['true_peak']} | {one['voice']['score']:.0%} | {notes} | `{one['prompt']}` |")
    return "\n".join(lines)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--cache", help="where to keep the two models")
    args = parser.parse_args()
    made = json.loads((args.folder / "manifest.json").read_text())
    files = [args.folder / one["file"] for one in made]
    with ThreadPoolExecutor(8) as pool:
        measured = list(pool.map(measure, files))
    heard = listen(files, args.cache)
    moods = defaultdict(list)
    for one, file, numbers in zip(made, files, measured, strict=True):
        one.update(numbers, words=heard[file][0], voice=heard[file][1])
        one["notes"] = judge(one)
        moods[one["name"].rsplit("-", 1)[0]].append(one)
        print(one["name"], one["loudness"], "；".join(one["notes"]) or "ok")
    (args.folder / "check.json").write_text(json.dumps(made, ensure_ascii=False, indent=1) + "\n")
    models = "、".join(sorted({f"Stable Audio 3 {one['model'].title()}" for one in made}))
    head = f"# 背景音乐候选\n\n{len(made)} 条，{models}。没有人听过，下面都是程序量的；“像人声”是分类模型给的最高一段，30% 以上才标出来。\n"
    (args.folder / "清单.md").write_text("\n\n".join([head.rstrip(), *(table(mood, pieces) for mood, pieces in moods.items())]) + "\n")
    for mood, pieces in moods.items():
        preview([args.folder / one["file"] for one in pieces], args.folder / f"{mood}-试听.mp3")
