#!/usr/bin/env python3
"""Runs on the machine: style and lyrics in, a song out, one request at a time. Listens on 127.0.0.1 and nowhere else.

POST /v1/plans {"style": "...", "lyrics": "...", "seed": 7, "count": 1}
  only the scores, as JSON, with the seeds seed, seed+1, ...; takes seconds, so look at many and sing the best
POST /v1/songs {"style": "...", "lyrics": "...", "seed": 7}
  a ZIP with song.flac, score.abc and result.json. The same seed gives the score that /v1/plans gave.
  "abc" sings a score of your own instead. "cot" is full (melody and chords, the default), melody or off.
GET /health answers what is loaded and how much memory the card has used at most.
"""

import argparse
import io
import json
import math
import threading
import time
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

MAX_COUNT = 50
MAX_BODY = 256 * 1024
MODES = ("full", "melody", "off")


class Refused(ValueError):
    """The request is wrong; the message says what to change."""


def read_request(body, for_plans):
    try:
        asked = json.loads(body)
    except ValueError:
        raise Refused("the body is not JSON") from None
    if not isinstance(asked, dict):
        raise Refused("the body is not an object")
    wanted = {"style": None, "lyrics": None, "seed": 0, "cot": "full", **({"count": 1} if for_plans else {"abc": None})}
    if unknown := set(asked) - set(wanted):
        raise Refused(f"unknown: {', '.join(sorted(unknown))}")
    wanted.update(asked)
    for name, longest in (("style", 2000), ("lyrics", 10000), ("abc", 50000)):
        text = wanted.get(name)
        if name == "abc" and text is None:
            continue
        if not isinstance(text, str) or not text.strip() or len(text) > longest:
            raise Refused(f"{name} is a text of 1 to {longest} characters")
    if wanted["cot"] not in MODES or (wanted["cot"] == "off" and (for_plans or wanted["abc"] is not None)):
        raise Refused("cot is full, melody or off; off has no score")
    for name, least, most in (("seed", 0, 2**32 - 1 - MAX_COUNT), ("count", 1, MAX_COUNT)):
        value = wanted.get(name, least)
        if isinstance(value, bool) or not isinstance(value, int) or not least <= value <= most:
            raise Refused(f"{name} is a whole number from {least} to {most}")
    return wanted


def turn_down(samples):
    """Peaks above full scale are turned down with the rest of the song, not cut off."""
    import numpy as np

    peak = float(np.abs(samples).max()) if samples.size else 0.0
    if not peak or not math.isfinite(peak):
        raise RuntimeError("the model returned something that is not sound")
    return samples * min(1.0, 0.98 / peak), peak


class Songs:
    def __init__(self, folder):
        import torch
        from yue2 import YuE2Pipeline
        from yue2.modeling_vae import YuE2VAE

        self.torch = torch
        started = time.monotonic()
        self.pipe = YuE2Pipeline.from_pretrained(folder / "YuE2-3B", vae=folder / "YuE2-Vae", device="cuda", local_files_only=True, progress=False)
        self.pipe._load_model()
        # The decoder is small enough to stay on the card. decode() of the pipeline would move the model to the
        # main memory and back for every song, and cut off what is above full scale.
        self.decoder = YuE2VAE.from_pretrained(self.pipe.vae_dir, decoder_only=True, device="cuda", local_files_only=True)
        torch.cuda.reset_peak_memory_stats()
        self.loaded_in = round(time.monotonic() - started, 1)

    def plan(self, asked, seed):
        plan = self.pipe.plan(asked["style"], asked["lyrics"], seed=seed, cot=asked["cot"])
        return {"seed": seed, "abc": plan.abc, "truncated": plan.truncated}

    def sing(self, asked):
        """(FLAC, score or None, what happened)"""
        import soundfile

        clock = [time.monotonic()]

        def lap():
            clock.append(time.monotonic())
            return round(clock[-1] - clock[-2], 2)

        took = {}
        plan = self.pipe.plan(asked["style"], asked["lyrics"], seed=asked["seed"], cot=asked["cot"], abc=asked["abc"])
        took["score"] = lap()
        semantic = self.pipe.generate_semantic(plan)
        took["tokens"] = lap()
        latents = self.torch.as_tensor(self.pipe.synthesize(semantic)).T.unsqueeze(0)
        took["sound"] = lap()
        with self.torch.inference_mode():
            sound = self.decoder.decode_tiled(latents, core_frames=1024, halo_frames=16, output_device="cpu")[0].float().T.numpy()
        sound, peak = turn_down(sound)
        file = io.BytesIO()
        soundfile.write(file, sound, 48000, format="FLAC", subtype="PCM_24")
        took["decoding"] = lap()
        # cut short: the model ran into its limit instead of ending the song
        cut_short = plan.truncated or semantic.truncated
        return file.getvalue(), plan.abc, {"seconds": round(len(sound) / 48000, 2), "cut_short": cut_short, "peak_before": round(peak, 3), "took": took}

    def state(self):
        cuda = self.torch.cuda
        return {
            "model": "YuE2-3B",
            "loaded_in_seconds": self.loaded_in,
            "card": cuda.get_device_name(),
            "memory_gib": round(cuda.get_device_properties(0).total_memory / 2**30, 1),
            "most_allocated_gib": round(cuda.max_memory_allocated() / 2**30, 2),
            "most_reserved_gib": round(cuda.max_memory_reserved() / 2**30, 2),
        }


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 60

    def is_local(self):
        """A web page open on the computer with the tunnel must not be able to reach this by another name."""
        return self.headers.get("Host", "").rsplit(":", 1)[0] in ("127.0.0.1", "localhost") and "Origin" not in self.headers

    def answer(self, status, body, kind="application/json"):
        if isinstance(body, dict):
            body = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        if status >= 400:
            self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if not self.is_local():
            self.answer(403, {"error": "only for this machine"})
        elif self.path == "/health":
            self.answer(200, self.server.songs.state())
        else:
            self.answer(404, {"error": "there is /health, /v1/plans and /v1/songs"})

    def do_POST(self):
        length = self.headers.get("Content-Length", "")
        if not self.is_local():
            return self.answer(403, {"error": "only for this machine"})
        if self.path not in ("/v1/plans", "/v1/songs"):
            return self.answer(404, {"error": "there is /health, /v1/plans and /v1/songs"})
        if self.headers.get_content_type() != "application/json":
            return self.answer(415, {"error": "send application/json"})
        if not length.isdecimal() or int(length) > MAX_BODY:
            return self.answer(413, {"error": f"send at most {MAX_BODY} bytes, with their length"})
        for_plans = self.path == "/v1/plans"
        try:
            asked = read_request(self.rfile.read(int(length)), for_plans)
        except Refused as error:
            return self.answer(400, {"error": str(error)})
        songs = self.server.songs
        try:
            with self.server.busy:
                if for_plans:
                    return_value = {"plans": [songs.plan(asked, asked["seed"] + i) for i in range(asked["count"])]}
                else:
                    sound, score, result = songs.sing(asked)
        except Exception as error:  # the next request may well work
            self.log_message("failed: %r", error)
            return self.answer(500, {"error": f"{type(error).__name__}: {error}"[:500]})
        if for_plans:
            return self.answer(200, return_value)
        self.log_message("%s", json.dumps(result))
        pack = io.BytesIO()
        with zipfile.ZipFile(pack, "w") as file:
            file.writestr("song.flac", sound)
            file.writestr("result.json", json.dumps(result))
            if score is not None:
                file.writestr("score.abc", score)
        self.answer(200, pack.getvalue(), "application/zip")


def serve(songs, port):
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    server.daemon_threads = True
    server.songs = songs
    server.busy = threading.Lock()
    return server


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("folder", type=Path, help="where YuE2-3B and YuE2-Vae are")
    parser.add_argument("--port", type=int, default=8004)
    args = parser.parse_args()
    songs = Songs(args.folder)
    print("READY", json.dumps(songs.state()), flush=True)
    serve(songs, args.port).serve_forever()
