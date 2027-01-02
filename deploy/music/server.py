#!/usr/bin/env python3
"""Runs on the machine: text in, WAV out, one request at a time. Listens on 127.0.0.1 and nowhere else.

POST /v1/music {"prompt": "...", "seconds": 60, "seed": 7, "count": 1}
  count 1 answers a WAV, more answer a ZIP of <seed>.wav with the seeds seed, seed+1, ...
  steps, guidance and negative_prompt are optional; the last two only matter to the base model.
GET /health answers what is loaded and how much memory the card has used at most.
"""

import argparse
import io
import json
import math
import threading
import time
import wave
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

MAX_SECONDS = 380
MAX_COUNT = 20
MAX_BODY = 64 * 1024
# The finished model is made for 8 steps without guidance; the base model needs both, see its README.
DEFAULTS = {False: {"steps": 8, "guidance": 1.0}, True: {"steps": 50, "guidance": 7.0}}


class Refused(ValueError):
    """The request is wrong; the message says what to change."""


def read_request(body, is_base):
    try:
        asked = json.loads(body)
    except ValueError:
        raise Refused("the body is not JSON") from None
    if not isinstance(asked, dict):
        raise Refused("the body is not an object")
    wanted = {"prompt": None, "seconds": 60, "seed": 0, "count": 1, "negative_prompt": None, **DEFAULTS[is_base]}
    if unknown := set(asked) - set(wanted):
        raise Refused(f"unknown: {', '.join(sorted(unknown))}")
    wanted.update(asked)
    for name, longest in (("prompt", 2000), ("negative_prompt", 1000)):
        text = wanted[name]
        if name == "negative_prompt" and text is None:
            continue
        if not isinstance(text, str) or not text.strip() or len(text) > longest:
            raise Refused(f"{name} is a text of 1 to {longest} characters")
    limits = {"seconds": (1, MAX_SECONDS), "guidance": (0, 20), "seed": (0, 2**32 - 1 - MAX_COUNT), "count": (1, MAX_COUNT), "steps": (1, 100)}
    for name, (least, most) in limits.items():
        value = wanted[name]
        kinds = (int, float) if name in ("seconds", "guidance") else (int,)
        if isinstance(value, bool) or not isinstance(value, kinds) or not math.isfinite(value) or not least <= value <= most:
            raise Refused(f"{name} is {'a' if len(kinds) == 2 else 'a whole'} number from {least} to {most}")
    return wanted


def to_wav(samples, rate):
    """samples: float array of shape (2, n). Peaks above full scale are turned down, not cut off."""
    import numpy as np

    peak = float(np.abs(samples).max()) if samples.size else 0.0
    if not math.isfinite(peak):
        raise RuntimeError("the model returned something that is not sound")
    if peak > 0.98:
        samples = samples * (0.98 / peak)
    file = io.BytesIO()
    with wave.open(file, "wb") as out:
        out.setnchannels(samples.shape[0])
        out.setsampwidth(2)
        out.setframerate(rate)
        out.writeframes((samples.T * 32767).round().astype("<i2").tobytes())
    return file.getvalue()


class Music:
    def __init__(self, folder, name):
        import torch
        from stable_audio_3.loading_utils import load_diffusion_cond
        from stable_audio_3.model import StableAudioModel

        started = time.monotonic()
        self.torch = torch
        self.name = name
        self.is_base = name.endswith("-base")
        config = json.loads((folder / "model_config.json").read_text())
        # Both models name the gated repository for the text encoder; use the copy that came with this one.
        for one in config["model"]["conditioning"]["configs"]:
            if one["type"] == "t5gemma":
                one["config"]["repo_id"] = str(folder)
        self.has_card = torch.cuda.is_available()
        device = "cuda" if self.has_card else "cpu"
        model = load_diffusion_cond(config, str(folder / "model.safetensors"), device=device, model_half=self.has_card)
        model.use_lora = False
        model.lora_names = []
        self.model = StableAudioModel(model, config, device, self.has_card)
        if self.has_card:  # loading takes more than making music; report only the latter
            torch.cuda.empty_cache()
            torch.cuda.reset_peak_memory_stats()
        self.loaded_in = round(time.monotonic() - started, 1)

    def make(self, asked, seed):
        """One piece; the same seed and settings give the same piece, whatever count was asked for."""
        with self.torch.inference_mode():
            # generate() would cut off peaks above full scale, so take the latents and decode them here
            latents = self.model.generate(
                prompt=asked["prompt"],
                negative_prompt=asked["negative_prompt"],
                duration=asked["seconds"],
                # as long as the model can; left out, everything ends after 120 seconds
                sample_size=self.model.model_config["sample_size"],
                steps=asked["steps"],
                cfg_scale=asked["guidance"],
                seed=seed,
                return_latents=True,
                disable_tqdm=True,
            )
            codec = self.model.same
            sound = codec.decode(latents.to(next(codec.parameters()).dtype))
            rate = self.model.model.sample_rate
            length = int(asked["seconds"] * rate)
            if sound.shape[-1] < length:
                raise RuntimeError(f"the model made only {sound.shape[-1] / rate:.0f} seconds")
            return to_wav(sound[0, :, :length].float().cpu().numpy(), rate)

    def state(self):
        card = {}
        if self.has_card:
            cuda = self.torch.cuda
            card = {
                "card": cuda.get_device_name(),
                "memory_gib": round(cuda.get_device_properties(0).total_memory / 2**30, 1),
                "most_allocated_gib": round(cuda.max_memory_allocated() / 2**30, 2),
                "most_reserved_gib": round(cuda.max_memory_reserved() / 2**30, 2),
            }
        return {"model": self.name, "loaded_in_seconds": self.loaded_in, **card}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 60

    def is_local(self):
        """A web page open on the computer with the tunnel must not be able to reach this by another name."""
        return self.headers.get("Host", "").rsplit(":", 1)[0] in ("127.0.0.1", "localhost") and "Origin" not in self.headers

    def answer(self, status, body, kind="application/json", **more):
        if isinstance(body, dict):
            body = json.dumps(body).encode()
        self.send_response(status)
        for name, value in {"Content-Type": kind, "Content-Length": len(body), **more}.items():
            self.send_header(name.replace("_", "-"), str(value))
        if status >= 400:
            self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if not self.is_local():
            self.answer(403, {"error": "only for this machine"})
        elif self.path == "/health":
            self.answer(200, self.server.music.state())
        else:
            self.answer(404, {"error": "there is /health and /v1/music"})

    def do_POST(self):
        length = self.headers.get("Content-Length", "")
        if not self.is_local():
            return self.answer(403, {"error": "only for this machine"})
        if self.path != "/v1/music":
            return self.answer(404, {"error": "there is /health and /v1/music"})
        if self.headers.get_content_type() != "application/json":
            return self.answer(415, {"error": "send application/json"})
        if not length.isdecimal() or int(length) > MAX_BODY:
            return self.answer(413, {"error": f"send at most {MAX_BODY} bytes, with their length"})
        try:
            asked = read_request(self.rfile.read(int(length)), self.server.music.is_base)
        except Refused as error:
            return self.answer(400, {"error": str(error)})
        seeds = [asked["seed"] + i for i in range(asked["count"])]
        try:
            with self.server.busy:
                started = time.monotonic()
                made = [self.server.music.make(asked, seed) for seed in seeds]
                took = f"{time.monotonic() - started:.2f}"
        except Exception as error:  # the next request may well work
            self.log_message("failed: %r", error)
            return self.answer(500, {"error": f"{type(error).__name__}: {error}"[:500]})
        self.log_message("%d x %s s in %s s", len(made), asked["seconds"], took)
        if len(made) == 1:
            return self.answer(200, made[0], "audio/wav", X_Took=took)
        pack = io.BytesIO()
        with zipfile.ZipFile(pack, "w") as file:
            for seed, one in zip(seeds, made, strict=True):
                file.writestr(f"{seed}.wav", one)
        self.answer(200, pack.getvalue(), "application/zip", X_Took=took)


def serve(music, port):
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    server.daemon_threads = True
    server.music = music
    server.busy = threading.Lock()
    return server


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("folder", type=Path, help="where the model is")
    parser.add_argument("--name", required=True, help="medium or medium-base")
    parser.add_argument("--port", type=int, default=8003)
    args = parser.parse_args()
    music = Music(args.folder, args.name)
    print("READY", json.dumps(music.state()), flush=True)
    serve(music, args.port).serve_forever()
