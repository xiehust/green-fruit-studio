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
import re
import sys
import time
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

from score import count_syllables, problems, read_score, round_off, shorten_intro

HERE = Path(__file__).resolve().parent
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
