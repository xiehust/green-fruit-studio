#!/usr/bin/env python3
"""Runs on the machine: style and lyrics in, a song out, one request at a time. Listens on 127.0.0.1 and nowhere else.

POST /v1/plans {"style": "...", "lyrics": "...", "seed": 7, "count": 1}
  only the scores, as JSON, with the seeds seed, seed+1, ...; takes seconds, so look at many and sing the best
POST /v1/songs {"style": "...", "lyrics": "...", "seed": 7}
  a ZIP with song.flac, score.abc and result.json. The same seed gives the score that /v1/plans gave.
  "abc" sings a score of your own instead. "cot" is full (melody and chords, the default), melody or off.
  "fit": {"tries": 6, "intro": 12, "ending": 6, "seconds": [45, 150]} writes up to that many scores, takes what is too much
  from the front of the intro, lets the end ring out, and sings the first score that fits the lyrics, or the one with the
  fewest problems; result.json says which seed and what was wrong with it.
  "listen": true adds listening.json: when every character is sung, the beats, and what a program hears. When that
  fails the song comes all the same, and result.json has listening_problem.
POST /v1/listen {"audio": "<FLAC or WAV in Base64>", "lyrics": "...", "stems": true}
  the same for any song, as a ZIP with listening.json and, with stems, vocals.flac and accompaniment.flac.
GET /health answers what is loaded, whether it can listen, and how much memory the card has used at most.
"""

import argparse
import base64
import binascii
import io
import json
import math
import os
import subprocess
import tempfile
import threading
import time
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from score import count_syllables, problems, read_score, round_off, shorten_intro

HERE = Path(__file__).resolve().parent
MAX_COUNT = 50
MAX_TRIES = 12
MAX_BODY = 256 * 1024
MAX_SONG_BODY = 160 * 1024 * 1024  # a song in Base64
LISTEN_SECONDS = 900
PYTHON = "env/bin/python3.12"
MODES = ("full", "melody", "off")
WHERE = "there is /health, /v1/plans, /v1/songs and /v1/listen"


class Refused(ValueError):
    """The request is wrong; the message says what to change."""


def read_request(body, for_plans):
    try:
        asked = json.loads(body)
    except ValueError:
        raise Refused("the body is not JSON") from None
    if not isinstance(asked, dict):
        raise Refused("the body is not an object")
    wanted = {"style": None, "lyrics": None, "seed": 0, "cot": "full", **({"count": 1} if for_plans else {"abc": None, "fit": None, "listen": False})}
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
    if not for_plans:
        if not isinstance(wanted["listen"], bool):
            raise Refused("listen is true or false")
        if wanted["fit"] is not None:
            if wanted["abc"] is not None or wanted["cot"] == "off":
                raise Refused("fit chooses a score, so it goes with neither abc nor cot off")
            wanted["fit"] = read_fit(wanted["fit"])
    return wanted


def is_number(value, least, most):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and least <= value <= most


def read_fit(given):
    fit = {"tries": 6, "intro": 12, "ending": 6, "seconds": [0, 360]}
    if not isinstance(given, dict) or set(given) - set(fit):
        raise Refused(f"fit has only {', '.join(fit)}")
    fit.update(given)
    if not isinstance(fit["tries"], int) or not is_number(fit["tries"], 1, MAX_TRIES):
        raise Refused(f"tries is a whole number from 1 to {MAX_TRIES}")
    for name in ("intro", "ending"):
        if not is_number(fit[name], 0, 60):
            raise Refused(f"{name} is a number of seconds from 0 to 60")
    seconds = fit["seconds"]
    if not isinstance(seconds, list) or len(seconds) != 2 or not all(is_number(one, 0, 600) for one in seconds) or seconds[0] > seconds[1]:
        raise Refused("seconds is the least and the most, up to 600")
    return fit


def read_song(body):
    """(song, lyrics, with stems?)"""
    try:
        asked = json.loads(body)
    except ValueError:
        raise Refused("the body is not JSON") from None
    if not isinstance(asked, dict) or set(asked) - {"audio", "lyrics", "stems"}:
        raise Refused("there is audio, lyrics and stems")
    lyrics, stems = asked.get("lyrics", ""), asked.get("stems", False)
    if not isinstance(lyrics, str) or len(lyrics) > 10000 or not isinstance(stems, bool):
        raise Refused("lyrics is a text of at most 10000 characters, stems is true or false")
    try:
        song = base64.b64decode(asked.get("audio") or "", validate=True)
    except (ValueError, TypeError, binascii.Error):
        song = b""
    if song[:4] not in (b"fLaC", b"RIFF"):
        raise Refused("audio is a FLAC or WAV file in Base64")
    return song, lyrics, stems


def choose_score(write, asked):
    """(seed, score, what it says and what is wrong with it). write(seed) answers what /v1/plans does for one seed."""
    fit, best = asked["fit"], None
    syllables = count_syllables(asked["lyrics"])
    for seed in range(asked["seed"], asked["seed"] + fit["tries"]):
        written = write(seed)
        abc, wrong = written["abc"], []
        try:
            abc = round_off(shorten_intro(abc, fit["intro"]), fit["ending"])
            if syllables:
                wrong = problems(read_score(abc), fit, syllables)
        except (ValueError, LookupError, AttributeError, TypeError, ArithmeticError) as error:
            # an unusual score can still be sung as it was written
            abc, wrong = written["abc"], [f"the score could not be read: {type(error).__name__}"]
        if written["truncated"]:
            wrong = [*wrong, "the score is not finished"]
        if best is None or len(wrong) < len(best[2]["problems"]):
            best = seed, abc, {"seed": seed, "problems": wrong, "written": written["abc"]}
        if not wrong:
            break
    return best


def hear(ears, song, lyrics, stems):
    """{file name: bytes}. In a process of its own with its own packages: they need not get along with those for singing,
    and the memory of the card is free again afterwards."""
    with tempfile.TemporaryDirectory() as folder:
        folder = Path(folder)
        (folder / "song").write_bytes(song)
        (folder / "lyrics.txt").write_text(lyrics)
        # everything was packed with its models, and the machine cannot reach anything else
        models = {"HF_HOME": str(ears / "hf"), "HF_HUB_OFFLINE": "1", "TORCH_HOME": str(ears / "torch")}
        command = [str(ears / PYTHON), str(HERE / "listen.py"), str(folder / "song"), str(folder / "lyrics.txt"), str(folder), *(["--stems"] if stems else [])]
        try:
            done = subprocess.run(command, capture_output=True, text=True, timeout=LISTEN_SECONDS, env={**os.environ, **models})
        except subprocess.TimeoutExpired:
            raise RuntimeError(f"listening took longer than {LISTEN_SECONDS} s") from None
        if done.returncode:
            last = (done.stderr.strip().splitlines() or ["no reason given"])[-1]
            raise RuntimeError(f"listening failed: {last}"[:400])
        names = ["listening.json", *(["vocals.flac", "accompaniment.flac"] if stems else [])]
        return {name: (folder / name).read_bytes() for name in names}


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
        chosen = {}
        if asked.get("fit"):
            seed, abc, chosen = choose_score(lambda seed: self.plan(asked, seed), asked)
            asked = {**asked, "seed": seed, "abc": abc}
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
        return file.getvalue(), plan.abc, {"seconds": round(len(sound) / 48000, 2), "cut_short": cut_short, "peak_before": round(peak, 3), "took": took, **chosen}

    def make_room(self):
        """Give back what is only kept in reserve, before another process needs the card."""
        self.torch.cuda.empty_cache()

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
            self.answer(200, {**self.server.songs.state(), "listens": self.server.ears is not None})
        else:
            self.answer(404, {"error": WHERE})

    def do_POST(self):
        length = self.headers.get("Content-Length", "")
        if not self.is_local():
            return self.answer(403, {"error": "only for this machine"})
        if self.path not in ("/v1/plans", "/v1/songs", "/v1/listen"):
            return self.answer(404, {"error": WHERE})
        if self.headers.get_content_type() != "application/json":
            return self.answer(415, {"error": "send application/json"})
        most = MAX_SONG_BODY if self.path == "/v1/listen" else MAX_BODY
        if not length.isdecimal() or int(length) > most:
            return self.answer(413, {"error": f"send at most {most} bytes, with their length"})
        if self.path == "/v1/listen":
            return self.listen(int(length))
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
                    heard = {}
                    if asked["listen"]:
                        try:
                            heard = self.hear(sound, asked["lyrics"], False)
                        except Exception as error:  # the song is there; it can be listened to later
                            self.log_message("not listened to: %r", error)
                            result["listening_problem"] = str(error)[:400]
        except Exception as error:  # the next request may well work
            self.log_message("failed: %r", error)
            return self.answer(500, {"error": f"{type(error).__name__}: {error}"[:500]})
        if for_plans:
            return self.answer(200, return_value)
        self.log_message("%s", json.dumps(result))
        files = {"song.flac": sound, "result.json": json.dumps(result), **heard}
        if score is not None:
            files["score.abc"] = score
        self.answer_files(files)

    def answer_files(self, files):
        pack = io.BytesIO()
        with zipfile.ZipFile(pack, "w") as file:
            for name, content in files.items():
                file.writestr(name, content)
        self.answer(200, pack.getvalue(), "application/zip")

    def hear(self, song, lyrics, stems):
        if self.server.ears is None:
            raise RuntimeError("this machine was packed without what listening needs; run prepare.sh again")
        self.server.songs.make_room()
        return hear(self.server.ears, song, lyrics, stems)

    def listen(self, length):
        if self.server.ears is None:
            return self.answer(501, {"error": "this machine was packed without what listening needs; run prepare.sh again"})
        try:
            song, lyrics, stems = read_song(self.rfile.read(length))
        except Refused as error:
            return self.answer(400, {"error": str(error)})
        try:
            with self.server.busy:
                files = self.hear(song, lyrics, stems)
        except Exception as error:  # the next request may well work
            self.log_message("failed: %r", error)
            return self.answer(500, {"error": f"{type(error).__name__}: {error}"[:500]})
        self.answer_files(files)


def serve(songs, port, ears=None):
    """ears: the folder with what listen.py needs, or None"""
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    server.daemon_threads = True
    server.songs = songs
    server.ears = ears
    server.busy = threading.Lock()
    return server


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("folder", type=Path, help="where YuE2-3B and YuE2-Vae are")
    parser.add_argument("--port", type=int, default=8004)
    parser.add_argument("--ears", type=Path, help="the folder prepare.sh packed for listen.py; without it, nothing is listened to")
    args = parser.parse_args()
    songs = Songs(args.folder)
    print("READY", json.dumps(songs.state()), flush=True)
    serve(songs, args.port, args.ears if args.ears and (args.ears / PYTHON).exists() else None).serve_forever()
