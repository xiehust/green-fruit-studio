#!/usr/bin/env python3
"""Runs on this computer with tunnel.sh open: make every piece of a list and keep what it was made from.

  ./compose.py ~/music                      the five moods in moods.json, six each
  ./compose.py ~/music --list my.json       your own list: name, prompt, seconds, seed
  ./compose.py ~/music --takes 3            each piece three times, with the seeds seed, seed+1, seed+2

Pieces that are already there with the same settings are skipped, so it can be run again after a break.
"""

import argparse
import json
import re
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent


def read_list(path, takes):
    wanted = []
    for number, one in enumerate(json.loads(Path(path).read_text()), 1):
        if missing := {"name", "prompt", "seconds", "seed"} - set(one):
            sys.exit(f"entry {number} in {path} lacks {', '.join(sorted(missing))}")
        if not re.fullmatch(r"[\w-]+", one["name"]):
            sys.exit(f"entry {number}: a name has only letters, digits, - and _")
        for take in range(takes):
            wanted.append({**one, "name": one["name"] + (f"-{take + 1}" if takes > 1 else ""), "seed": one["seed"] + take})
    if len({one["name"] for one in wanted}) < len(wanted):
        sys.exit("two entries have the same name")
    return wanted


def ask(address, path, body=None):
    request = urllib.request.Request(address + path, json.dumps(body).encode() if body else None, {"Content-Type": "application/json"})
    # never through a proxy: this is the tunnel on this computer
    with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request, timeout=600) as answer:
        return answer.read(), answer.headers


def compose(address, folder, wanted):
    """Makes what is missing and returns the names of those that failed."""
    folder.mkdir(parents=True, exist_ok=True)
    list_file = folder / "manifest.json"
    made = {one["name"]: one for one in json.loads(list_file.read_text())} if list_file.exists() else {}
    model = json.loads(ask(address, "/health")[0])["model"]
    failed = []
    for one in wanted:
        entry = {**one, "model": model}
        file = folder / f"{one['name']}.wav"
        before = made.get(one["name"], {})
        if file.exists() and all(before.get(key) == value for key, value in entry.items()):
            print(f"{file.name}: already there")
            continue
        started = time.monotonic()
        try:
            sound, headers = ask(address, "/v1/music", {key: value for key, value in one.items() if key != "name"})
        except urllib.error.HTTPError as error:
            print(f"{file.name}: {error.read().decode(errors='replace')}", file=sys.stderr)
            failed.append(one["name"])
            continue
        except OSError as error:
            sys.exit(f"{file.name}: {error}; is tunnel.sh still running? Run this again to go on")
        part = file.with_suffix(".part")
        part.write_bytes(sound)
        part.replace(file)
        made[one["name"]] = {**entry, "file": file.name, "made_in": float(headers["X-Took"])}
        list_file.write_text(json.dumps(list(made.values()), ensure_ascii=False, indent=1) + "\n")
        print(f"{file.name}: {one['seconds']} s of music in {headers['X-Took']} s, {time.monotonic() - started:.1f} s with the download", flush=True)
    return failed


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--list", type=Path, default=HERE / "moods.json")
    parser.add_argument("--takes", type=int, default=1)
    parser.add_argument("--port", type=int, default=18003)
    args = parser.parse_args()
    if failed := compose(f"http://127.0.0.1:{args.port}", args.folder, read_list(args.list, args.takes)):
        sys.exit(f"not made: {', '.join(failed)}")
