#!/usr/bin/env python3
"""Compare ways to split the eight cards: how long one video takes, and how much video the whole
machine makes in an hour. Runs on this computer, through tunnel.sh. Takes over the video machine:
it switches modes, which loses unfinished videos, so it refuses to start while there are any.

    H3_MACHINE=video ./bench.py --image front.jpg --yes

For every way it waits for all servers, gives each one a video to warm up (the first one also
compiles, and is not counted), then gives each one the same request at the same moment.
Standard library only.
"""

import argparse
import base64
import io
import json
import mimetypes
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
import wave
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
PROMPT = (
    "The person in <Picture 1> stands in a quiet room, turns to the window and takes two slow "
    "steps towards it. The camera slowly moves closer. Nobody speaks."
)
SWITCH_SECONDS = 40 * 60
VIDEO_SECONDS = 60 * 60
POLL_SECONDS = 2


def call(url, body=None, content_type=None):
    headers = {"content-type": content_type} if content_type else {}
    request = urllib.request.Request(url, data=body, headers=headers)
    # Never through a proxy: the address is this computer's own.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(request, timeout=120) as answer:
        return json.load(answer)


def read_servers(base):
    """The servers behind the port, or None when nothing is ready."""
    try:
        return call(f"{base}/health")["servers"]
    except (OSError, ValueError, KeyError):
        return None


def silence(seconds):
    """What studio sends for a shot without words, so that the model does not read the prompt aloud."""
    rate = 32000
    content = io.BytesIO()
    with wave.open(content, "wb") as sound:
        sound.setnchannels(1)
        sound.setsampwidth(2)
        sound.setframerate(rate)
        sound.writeframes(bytes(2 * int(rate * (seconds + 0.7))))
    return base64.b64encode(content.getvalue()).decode()


def to_form(options, seed):
    extra = {"task": "ref2va", "duration": options.seconds, "audio_flow_shift": 3, "audio_mode": "lock_source"}
    fields = {
        "prompt": options.prompt,
        "size": options.size,
        "fps": "24",
        "num_inference_steps": str(options.steps),
        "flow_shift": "12",
        "seed": str(seed),
        "extra_params": json.dumps(extra),
        "audio_reference": json.dumps({"audio_url": f"data:audio/wav;base64,{silence(options.seconds)}"}),
    }
    mark = f"form-{uuid.uuid4()}"
    open_part = f'--{mark}\r\ncontent-disposition: form-data; name='
    body = "".join(f'{open_part}"{name}"\r\n\r\n{value}\r\n' for name, value in fields.items()).encode()
    for path in options.image:
        kind = mimetypes.guess_type(path.name)[0] or "image/jpeg"
        head = f'{open_part}"input_references"; filename="image{path.suffix}"\r\ncontent-type: {kind}\r\n\r\n'
        body += head.encode() + path.read_bytes() + b"\r\n"
    return body + f"--{mark}--\r\n".encode(), f"multipart/form-data; boundary={mark}"


def make(base, options, seed):
    """Make one video. Returns (seconds it took, seconds of video)."""
    started = time.monotonic()
    video = call(f"{base}/v1/videos", *to_form(options, seed))
    while video.get("status") in ("queued", "in_progress"):
        if time.monotonic() - started > VIDEO_SECONDS:
            raise RuntimeError(f"{video['id']} is not finished after an hour")
        time.sleep(POLL_SECONDS)
        video = call(f"{base}/v1/videos/{video['id']}")
    if video.get("status") != "completed":
        raise RuntimeError(f"{video.get('id')} ended as {video.get('status')}")
    frames = video.get("num_frames")
    length = video.get("duration_s") or (frames / 24 if frames else options.seconds)
    return time.monotonic() - started, float(length)


def make_round(base, options, count, seed):
    started = time.monotonic()
    with ThreadPoolExecutor(max_workers=count) as workers:
        made = list(workers.map(lambda _: make(base, options, seed), range(count)))
    return made, time.monotonic() - started


def count_servers(way):
    return sum(int(one.split(":")[1]) for one in way.split())


def switch(base, way):
    print(f"\n{way}: switching", flush=True)
    before = json.dumps(read_servers(base))
    subprocess.run([str(HERE / "mode.sh"), *way.split()], check=True, stdout=subprocess.DEVNULL)
    deadline = time.monotonic() + SWITCH_SECONDS
    has_changed = False
    while time.monotonic() < deadline:
        time.sleep(POLL_SECONDS)
        servers = read_servers(base)
        # Until the old servers have stopped, the port still answers for them.
        has_changed = has_changed or json.dumps(servers) != before
        if has_changed and servers and len(servers) == count_servers(way):
            if all(one["unfinished"] is not None for one in servers):
                return
    raise RuntimeError(f"{way} is not ready after {SWITCH_SECONDS // 60} minutes; see status.sh")


def main():
    parser = argparse.ArgumentParser(description="Compare ways to split the eight cards.")
    parser.add_argument("--image", type=Path, action="append", required=True, help="a reference picture, can be repeated")
    parser.add_argument("--ways", nargs="+", default=["full2:4", "full4:2"], help="modes of mode.sh, one argument each")
    parser.add_argument("--size", default="1344x768")
    parser.add_argument("--seconds", type=float, default=5.0)
    parser.add_argument("--steps", type=int, default=50)
    parser.add_argument("--seed", type=int, default=23)
    parser.add_argument("--prompt", default=PROMPT)
    parser.add_argument("--yes", action="store_true", help="really switch modes and make videos")
    options = parser.parse_args()
    if os.environ.get("H3_MACHINE") != "video":
        parser.error("set H3_MACHINE=video")
    if any("fast" in way for way in options.ways):
        parser.error("this compares full H3 only")
    base = f"http://127.0.0.1:{os.environ.get('H3_VIDEO_PORT', '18002')}"
    videos = 2 * sum(map(count_servers, options.ways))
    print(f"{' and '.join(options.ways)}: {videos} videos of {options.seconds:g} seconds, {options.steps} steps, {options.size}")
    if not options.yes:
        print("nothing started; add --yes to run. The machine must be up and tunnel.sh running")
        return
    servers = read_servers(base)
    if servers is None:
        sys.exit(f"nothing ready on {base}: start the machine and tunnel.sh first")
    if any(one["unfinished"] for one in servers):
        sys.exit("there are unfinished videos; switching would lose them")
    rows = []
    for way in options.ways:
        switch(base, way)
        count = count_servers(way)
        warm, _ = make_round(base, options, count, options.seed + 1)
        print(f"{way}: warmed up, {max(took for took, _ in warm):.0f} s; measuring", flush=True)
        made, wall = make_round(base, options, count, options.seed)
        rows.append((way, made, 3600 * sum(length for _, length in made) / wall))
    print("\nmode       each video took (s)            seconds of video per hour, whole machine")
    for way, made, per_hour in rows:
        print(f"{way:<10} {' '.join(f'{took:.0f}' for took, _ in made):<30} {per_hour:.0f}")
    print(f"\nthe machine is now in {options.ways[-1]}; mode.sh changes it")


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, OSError, subprocess.CalledProcessError) as problem:
        sys.exit(str(problem))
