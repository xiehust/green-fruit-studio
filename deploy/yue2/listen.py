#!/usr/bin/env python3
"""Runs on the machine, started by server.py for one song and gone afterwards, so that singing gets the memory of the card
back: when every line and character is sung, where the beats are, what a program hears, and on request the voice alone.

  listen.py SONG LYRICS FOLDER [--stems]

Writes listening.json, and with --stems vocals.flac and accompaniment.flac with 16 bits, which add up to the song.
"""

import argparse
import json
import re
from pathlib import Path

from ears import RATE, Ears, characters, differences, lines_of, tempo

KINDS = {"漏": "missing", "多": "extra", "不同": "different"}


def read_song(file):
    """48 kHz, two channels, as 32-bit floats"""
    import numpy as np
    import soundfile
    import soxr

    sound, rate = soundfile.read(file, dtype="float32", always_2d=True)
    sound = sound[:, :2] if sound.shape[1] > 1 else np.repeat(sound, 2, axis=1)
    return sound if rate == RATE else soxr.resample(sound, rate, RATE).astype("f4")


def listen(sound, lyrics, ears):
    """(what listening.json says, voice, everything else)"""
    import soxr

    beats, downbeats = ears.beats(sound.mean(1), RATE)
    del ears.beats
    voice, rest = ears.split(sound)
    del ears.demucs
    voice16 = soxr.resample(voice.mean(1), RATE, 16000).astype("f4")
    wanted = [one for _, line in lines_of(lyrics) for one in characters(line)]
    lines = ears.lines(voice16, lyrics)
    heard = ""
    if wanted:
        del ears.aligner
        heard = ears.words(voice16, "Chinese" if re.search(r"[\u4e00-\u9fff]", lyrics) else None)
    return (
        {
            "version": 1,
            "seconds": round(len(sound) / RATE, 3),
            "bpm": tempo(beats)[0] if len(beats) > 2 else None,
            "beats": [round(float(one), 3) for one in beats],
            "downbeats": [round(float(one), 3) for one in downbeats],
            "heard": heard,
            "differences": [{**one, "kind": KINDS[one["kind"]]} for one in differences(wanted, characters(heard))] if wanted else [],
            "lines": lines,
        },
        voice,
        rest,
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("song", type=Path)
    parser.add_argument("lyrics", type=Path)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--stems", action="store_true")
    parser.add_argument("--threads", type=int, default=8)
    args = parser.parse_args()
    import soundfile
    import torch

    ears = Ears(args.threads, "cuda" if torch.cuda.is_available() else "cpu")
    said, voice, rest = listen(read_song(args.song), args.lyrics.read_text(), ears)
    if args.stems:
        for name, one in (("vocals", voice), ("accompaniment", rest)):
            soundfile.write(args.folder / f"{name}.flac", one, RATE, format="FLAC", subtype="PCM_16")
    (args.folder / "listening.json").write_text(json.dumps(said, ensure_ascii=False))
