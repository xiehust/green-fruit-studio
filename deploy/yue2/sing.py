#!/usr/bin/env python3
"""Runs on this computer with tunnel.sh open: let YuE2 write many scores, and sing only those that fit.

  ./sing.py ~/song --list song.json               16 scores and at most 4 songs for every style
  ./sing.py ~/song --list song.json --keep 8      goes on from there; what is already made is skipped
  ./sing.py ~/song --list song.json --plans 40 --keep 0    only look at scores, nothing is sung

The model cannot be told how long a song should be, but the score it writes first says how long it will be,
after how many seconds the singing starts, and how far the melody moves. Scores take seconds, songs take longer.
"""

import argparse
import io
import json
import math
import re
import sys
import time
import urllib.error
import urllib.request
import zipfile
from fractions import Fraction
from pathlib import Path

HERE = Path(__file__).resolve().parent
LETTERS = dict(zip("CDEFGAB", (0, 2, 4, 5, 7, 9, 11)))
SHARPS = {"C": 0, "G": 1, "D": 2, "A": 3, "E": 4, "B": 5, "F#": 6, "C#": 7, "F": -1, "Bb": -2, "Eb": -3, "Ab": -4, "Db": -5, "Gb": -6, "Cb": -7}
NOTE = re.compile(r"(\^\^|\^|__|_|=)?([A-Ga-g])([,']*)(\d*)(/?)(\d*)(-?)")


def key_signature(key):
    """{letter: semitones} of a key such as D, Bbm or F#min."""
    tonic, minor = re.match(r"([A-G][#b]?)\s*(m(?!aj))?", key.strip()).groups()
    count = SHARPS.get(tonic, 0) - (3 if minor else 0)
    return {letter: (1 if count > 0 else -1) for letter in ("FCGDAEB" if count > 0 else "BEADGCF")[: abs(count)]}


def first_note(notes, start):
    """Which note a section begins with. A line often starts a little before the bar line: a few notes after a
    rest that run on into the section belong to it."""
    first = i = sum(at < start for at, _, _ in notes)
    while i and i < len(notes) and notes[i - 1][0] + notes[i - 1][2] == notes[i][0] and start - notes[i - 1][0] <= Fraction(3, 8):
        i -= 1
    return i if 0 < i < len(notes) and notes[i - 1][0] + notes[i - 1][2] < notes[i][0] else first


def read_score(abc):
    """What the sung part of a YuE2 score says: length, first note, number of notes, and how the pitch moves."""
    unit, meter, tempo, key = Fraction(1, 16), Fraction(1), 120, {}
    voice, at, notes, held, sections = None, Fraction(0), [], False, []  # time in whole notes
    for line in abc.splitlines():
        line = line.strip()
        if line.startswith("%"):
            sections.append((line.strip("% "), at))
        elif field := re.match(r"([A-Za-z]):\s*(.*)", line):
            name, value = field.groups()
            if name == "L":
                unit = Fraction(value)
            elif name == "M":
                meter = Fraction(1) if value == "C" else Fraction(value)
            elif name == "Q":
                tempo = int(value.split("=")[-1])
            elif name == "K":
                key = key_signature(value)
            elif name == "V":
                voice = value.split()[0]
        elif voice == "Vocal":
            for bar in re.sub(r'"[^"]*"|!.*?!', "", line).split("|"):
                altered = {}
                for token in re.finditer(r"\[K:([^\]]*)\]|(Z)(\d*)|([zx])(\d*)(/?)(\d*)|" + NOTE.pattern, bar):
                    change, whole, bars, rest, *_ = token.groups()
                    if change:
                        key, altered = key_signature(change), {}
                    elif whole:
                        at += meter * int(bars or 1)
                    elif rest:
                        at += unit * Fraction(int(token[5] or 1), int(token[7] or (2 if token[6] else 1)))
                        held = False
                    else:
                        sign, letter, octave, much, slash, less, tie = token.groups()[7:]
                        if sign:
                            altered[letter.upper()] = {"^^": 2, "^": 1, "=": 0, "_": -1, "__": -2}[sign]
                        pitch = 60 + LETTERS[letter.upper()] + altered.get(letter.upper(), key.get(letter.upper(), 0))
                        pitch += 12 * (letter.islower() + octave.count("'") - octave.count(","))
                        long = unit * Fraction(int(much or 1), int(less or (2 if slash else 1)))
                        if held:
                            notes[-1][2] += long
                        else:
                            notes.append([at, pitch, long])
                        at += long
                        held = bool(tie)
    second = Fraction(240, tempo)  # of one whole note
    starts = [first_note(notes, start) for _, start in sections] + [len(notes)]
    sung = [[name.lower(), after - first] for (name, _), first, after in zip(sections, starts, starts[1:]) if after > first]
    pitches = [pitch for _, pitch, _ in notes]
    return {
        "seconds": round(float(at * second), 1),
        "bpm": tempo,
        "intro": round(float(notes[0][0] * second), 1) if notes else None,
        "notes": len(notes),
        "low": min(pitches, default=None),
        "high": max(pitches, default=None),
        "sections": [f"{name} {float(start * second):.0f}" for name, start in sections],
        "sung": sung,
        "ending": round(float((at - notes[-1][0] - notes[-1][2]) * second), 1) if notes else None,
    }


def shorten_intro(abc, most):
    """The score with whole bars taken from the front of its intro, until the singing starts in time."""
    head, mark, rest = abc.partition("% intro\n")
    intro, next_mark, song = rest.partition("\n% ")
    score = read_score(abc)
    if not mark or not next_mark or not score["intro"] or score["intro"] <= most:
        return abc
    if re.search(r"^[MK]:|\[K:", intro, re.MULTILINE):
        return abc  # the key or meter changes in there; leave it alone
    voices, voice = {"Vocal": [], "Ins": []}, None
    for line in intro.splitlines():
        if line.startswith("V:"):
            voice = line[2:].split()[0]
        else:
            for bar in line.strip().strip("|").split("|"):
                voices[voice] += ["Z"] * int(bar[1:] or 1) if re.fullmatch(r"Z\d*", bar) else [bar]
    meter = re.search(r"^M:\s*(\S+)", head, re.MULTILINE).group(1)
    seconds = float(Fraction(240, score["bpm"]) * (1 if meter == "C" else Fraction(meter)))
    drop = min(math.ceil((score["intro"] - most) / seconds), len(voices["Vocal"]) - 1)
    bars = [(name, voices[name][drop:]) for name in voices]
    # YuE2 writes at most four bars in a row
    groups = [f"V: {name}\n{'|'.join(one[at : at + 4])}|" for at in range(0, len(bars[0][1]), 4) for name, one in bars]
    return head + mark + "\n".join(groups) + next_mark + song


def round_off(abc, least):
    """The score with bars added to its end, until the song has time to ring out after the last word: the chord of
    the key, one long note and rests. Without them YuE2 sometimes stops in the middle of a sound."""
    score = read_score(abc)
    if score["ending"] is None or score["ending"] >= least:
        return abc
    last = {name: re.findall(rf"^{name}:\s*(\S+)", abc, re.MULTILINE)[-1] for name in "MLK"}
    meter = Fraction(1) if last["M"] == "C" else Fraction(last["M"])
    bars = math.ceil((least - score["ending"]) / float(Fraction(240, score["bpm"]) * meter))
    long, rests = int(meter / Fraction(last["L"])), f"Z{bars - 1}|" if bars > 1 else ""
    tonic = last["K"][:2].rstrip("m")
    low = f"^{tonic[0]}" if tonic.endswith("#") else tonic[0]  # the flats and sharps of the key already apply
    low = tonic[0] if tonic[0] in key_signature(last["K"]) else low
    return f"{abc.rstrip()}\nV: Vocal\n\"{last['K'].replace('min', 'm')}\"z{long}|{rests}\nV: Ins\n{low}{long}|{rests}\n"


def problems(score, wanted, syllables):
    """Why a score is not worth singing; empty when it fits."""
    found = []
    least, most = wanted["seconds"]
    if not least <= score["seconds"] <= most:
        found.append(f"{score['seconds']} s long")
    if score["intro"] is None or score["intro"] > wanted["intro"]:
        found.append(f"singing starts after {score['intro']} s")
    if "bpm" in wanted and not wanted["bpm"][0] <= score["bpm"] <= wanted["bpm"][1]:
        found.append(f"{score['bpm']} BPM")
    # Fewer notes than syllables: words get swallowed. Many more: lines come again, or words nobody wrote. The model
    # may put the words of one section under the name of the next, so what counts is how far the song should be.
    total = sum(count for _, count in syllables)
    if not 0.97 * total <= score["notes"] <= 1.06 * total:
        found.append(f"{score['notes']} notes for {total} syllables")
    wanted_by = {name: sum(count for _, count in syllables[: i + 1]) for i, (name, _) in enumerate(syllables[:-1])}
    notes_by = {name: sum(count for _, count in score["sung"][: i + 1]) for i, (name, _) in enumerate(score["sung"][:-1])}
    for name in wanted_by.keys() & notes_by.keys():
        # the last part may already be sung in the section before it
        most = total if name == syllables[-2][0] else wanted_by[name]
        if not 0.95 * wanted_by[name] - 2 <= notes_by[name] <= 1.08 * most + 2:
            found.append(f"{notes_by[name]} notes up to the end of the {name}, {wanted_by[name]} syllables")
    return found


def count_syllables(lyrics):
    """[[section, syllables]]: Chinese characters, and roughly the syllables of everything else."""
    found = []
    for name, words in re.findall(r"\[([^\]]*)\]([^\[]*)", lyrics):
        count = len(re.findall(r"[\u4e00-\u9fff]", words)) + len(re.findall(r"[aeiouy]+", words, re.IGNORECASE))
        if count:
            found.append([re.sub(r"\s*\d+$", "", name.strip().lower()), count])
    return found


def read_list(path):
    wanted = json.loads(Path(path).read_text())
    if missing := {"lyrics", "styles", "seed"} - set(wanted):
        sys.exit(f"{path} lacks {', '.join(sorted(missing))}")
    if bad := [name for name in wanted["styles"] if not re.fullmatch(r"[\w-]+", name)]:
        sys.exit(f"a style name has only letters, digits, - and _: {', '.join(bad)}")
    return {"seconds": [0, 360], "intro": 30, "ending": 5, "cot": "full", **wanted}


def ask(address, path, body=None):
    request = urllib.request.Request(address + path, json.dumps(body).encode() if body else None, {"Content-Type": "application/json"})
    # never through a proxy: this is the tunnel on this computer
    with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request, timeout=900) as answer:
        return answer.read()


def make(address, folder, wanted, plans, keep):
    """Returns the names of the songs that failed."""
    folder.mkdir(parents=True, exist_ok=True)
    list_file = folder / "manifest.json"
    made = json.loads(list_file.read_text()) if list_file.exists() else {}
    syllables, failed = count_syllables(wanted["lyrics"]), []

    def save():
        list_file.write_text(json.dumps(made, ensure_ascii=False, indent=1) + "\n")

    for style_name, style in wanted["styles"].items():
        request = {"style": style, "lyrics": wanted["lyrics"], "cot": wanted["cot"]}
        mine = {}
        for seed in range(wanted["seed"], wanted["seed"] + plans):
            name = f"{style_name}-{seed}"
            if any(made.get(name, {}).get(key) != value for key, value in request.items()):
                (plan,) = json.loads(ask(address, "/v1/plans", {**request, "seed": seed}))["plans"]
                made[name] = {"name": name, **request, "seed": seed, "written": plan["abc"], "cut_short": plan["truncated"]}
                save()
            mine[name] = made[name]
            abc = round_off(shorten_intro(made[name]["written"], wanted["intro"]), wanted["ending"])
            if made[name].get("abc") != abc:
                made[name].pop("result", None)  # sung from another score
            score = made[name]["score"] = read_score(abc)
            made[name]["abc"] = abc
            made[name]["problems"] = problems(score, wanted, syllables) + (["the score is not finished"] if made[name]["cut_short"] else [])
            print(f"{name}: {score['seconds']} s, {score['bpm']} BPM, singing from {score['intro']} s, {score['notes']} notes; {'; '.join(mine[name]['problems']) or 'fits'}", flush=True)
        save()
        total = sum(count for _, count in syllables)
        fitting = sorted((one for one in mine.values() if not one["problems"]), key=lambda one: abs(one["score"]["notes"] - total))
        print(f"{style_name}: {len(fitting)} of {plans} scores fit")
        for one in fitting[:keep]:
            file = folder / f"{one['name']}.flac"
            if file.exists() and "result" in one:
                continue
            started = time.monotonic()
            try:
                pack = ask(address, "/v1/songs", {**request, "seed": one["seed"], "abc": one["abc"]})
            except urllib.error.HTTPError as error:
                print(f"{one['name']}: {error.read().decode(errors='replace')}", file=sys.stderr)
                failed.append(one["name"])
                continue
            with zipfile.ZipFile(io.BytesIO(pack)) as parts:
                part = file.with_suffix(".part")
                part.write_bytes(parts.read("song.flac"))
                part.replace(file)
                one["result"] = json.loads(parts.read("result.json"))
            save()
            print(f"{file.name}: {one['result']['seconds']} s, sung in {sum(one['result']['took'].values()):.0f} s, {time.monotonic() - started:.0f} s with the download", flush=True)
    return failed


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--list", type=Path, default=HERE / "song.json", help="lyrics, styles, seed, and what fits: seconds, intro, ending, bpm")
    parser.add_argument("--plans", type=int, default=16, help="scores for every style")
    parser.add_argument("--keep", type=int, default=4, help="songs for every style, at most")
    parser.add_argument("--port", type=int, default=18004)
    args = parser.parse_args()
    try:
        failed = make(f"http://127.0.0.1:{args.port}", args.folder, read_list(args.list), args.plans, args.keep)
    except OSError as error:
        sys.exit(f"{error}; is tunnel.sh still running? Run this again to go on")
    if failed:
        sys.exit(f"not made: {', '.join(failed)}")
