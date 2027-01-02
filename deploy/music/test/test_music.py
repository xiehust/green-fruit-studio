"""The scripts with an "aws" that only takes notes, and the server with a model that only makes a tone."""

import contextlib
import importlib.util
import io
import json
import re
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import types
import unittest
import unittest.mock
import urllib.error
import urllib.request
import wave
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
SCRIPTS = HERE.parent
RUNNING = {"instance": "i-1", "nat": "nat-1", "address": "eip-1"}
NETWORK = {"vpc": "vpc-1", "group": "sg-1", "table": "rtb-1"}
PRICES = {"g7.2xlarge": {"us-west-2a": "1.2", "us-west-2b": "1.0", "us-west-2c": "0.1"}, "g5.2xlarge": {"us-west-2a": "0.7"}}


def load(name):
    spec = importlib.util.spec_from_file_location(f"music_{name}", SCRIPTS / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


server, compose, check = load("server"), load("compose"), load("check")


class ScriptTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.home = Path(folder.name)
        self.bin = self.home / "bin"
        self.bin.mkdir()
        shutil.copy(HERE / "fake_aws.py", self.bin / "aws")
        for name in ("session-manager-plugin", "sleep"):
            (self.bin / name).write_text("#!/bin/sh\n")
        for one in self.bin.iterdir():
            one.chmod(0o755)
        self.set_state()

    def set_state(self, things=None, **more):
        (self.home / "state.json").write_text(json.dumps({"things": things or {}, "prices": PRICES, **more}))
        (self.home / "calls.jsonl").write_text("")

    def things(self):
        return json.loads((self.home / "state.json").read_text())["things"]

    def calls(self, *words):
        lines = (self.home / "calls.jsonl").read_text().splitlines()
        return [one for one in map(json.loads, lines) if all(word in one for word in words)]

    def run_script(self, name, *args, **settings):
        env = {"PATH": f"{self.bin}:/usr/bin:/bin", "HOME": str(self.home), "FAKE_AWS": str(self.home), **settings}
        done = subprocess.run(["bash", str(SCRIPTS / name), *args], env=env, capture_output=True, text=True, timeout=60)
        return done.returncode, done.stdout + done.stderr

    def test_the_bucket_is_private_and_the_role_only_reads_it(self):
        self.assertEqual(self.run_script("setup.sh")[0], 0)
        (block,) = self.calls("put-public-access-block")
        self.assertEqual(block[-1].count("=true"), 4)
        (call,) = self.calls("put-role-policy")
        bucket = "arn:aws:s3:::green-fruit-music-111122223333-us-west-2"
        for one in json.loads(call[call.index("--policy-document") + 1])["Statement"]:
            actions = one["Action"] if isinstance(one["Action"], list) else [one["Action"]]
            self.assertFalse(any("*" in action or "Put" in action or "Parameter" in action for action in actions))
            if any(action.startswith("s3:") for action in actions):
                self.assertTrue(all(where.startswith(bucket) for where in ([one["Resource"]] if isinstance(one["Resource"], str) else one["Resource"])))
        self.assertEqual(self.calls("attach-role-policy"), [])

    def test_nothing_may_come_in(self):
        self.run_script("setup.sh")
        self.assertEqual(self.calls("authorize-security-group-ingress"), [])
        (out,) = self.calls("authorize-security-group-egress")
        self.assertIn("FromPort=443,ToPort=443", out[-1])
        self.assertEqual(len(self.calls("revoke-security-group-egress")), 1)
        # two zones and the one of the NAT gateway
        self.assertEqual(len(self.calls("create-subnet")), 3)
        self.set_state(NETWORK, has_all=True, inbound=1)
        status, said = self.run_script("up.sh")
        self.assertEqual(status, 1)
        self.assertIn("inbound rule", said)
        self.assertEqual(self.calls("run-instances"), [])

    def start(self, *args, **more):
        self.set_state(NETWORK, has_all=True, **more)
        return self.run_script("up.sh", *args)

    def test_what_is_started(self):
        status, said = self.start()
        self.assertEqual(status, 0, said)
        (call,) = self.calls("run-instances")
        for one in ("g7.2xlarge", "subnet-b", "--no-associate-public-ip-address", "terminate", "HttpTokens=required,HttpPutResponseHopLimit=1"):
            self.assertIn(one, call)
        self.assertIn("MaxPrice=2}", " ".join(call))
        boot = Path(call[call.index("--user-data") + 1].removeprefix("file://")).read_text()
        self.assertEqual(re.findall(r"@[A-Z]+@", boot), [])
        self.assertLess(len(boot.encode()), 16 * 1024)
        # the clock starts before anything that can go wrong
        commands = [one for one in boot.splitlines() if one and not one.startswith("#")]
        self.assertEqual(commands[0], "shutdown -h +115")
        subprocess.run(["bash", "-n"], input=boot, text=True, check=True)

    def test_it_looks_elsewhere_only_when_there_is_none_left(self):
        none = "InsufficientInstanceCapacity"
        status, said = self.start(errors={"g7.2xlarge subnet-b": none, "g7.2xlarge subnet-a": none})
        self.assertEqual(status, 0)
        self.assertIn("g5.2xlarge in us-west-2a", said)
        status, said = self.start(errors={"g7.2xlarge subnet-b": "UnauthorizedOperation"})
        self.assertEqual(status, 1)
        self.assertIn("run down.sh", said)
        self.assertEqual(len(self.calls("run-instances")), 1)

    def test_a_dry_run_starts_nothing(self):
        self.assertIn("nothing started", self.start("--dry-run")[1])
        self.assertEqual(self.things(), NETWORK)

    def test_it_does_not_start_without_the_model(self):
        self.set_state(NETWORK, exists=["env/.*"])
        self.assertIn("prepare.sh", self.run_script("up.sh")[1])
        self.assertEqual(self.things(), NETWORK)

    def test_down_removes_all_that_costs_money(self):
        self.set_state({**NETWORK, **RUNNING})
        status, said = self.run_script("down.sh")
        self.assertEqual((status, self.things()), (0, NETWORK))
        self.assertIn("are gone", said)
        # the machine ended by itself
        self.set_state({**NETWORK, "nat": "nat-1", "address": "eip-1"})
        self.assertEqual(self.run_script("down.sh")[0], 0)
        self.assertEqual(self.things(), NETWORK)
        # it does not say so when it is not true
        self.set_state({**NETWORK, **RUNNING}, stuck=["nat-1"])
        status, said = self.run_script("down.sh")
        self.assertEqual(status, 1)
        self.assertNotIn("are gone", said)

    def test_the_tunnel_only_forwards_the_port(self):
        self.set_state({**NETWORK, **RUNNING})
        self.run_script("tunnel.sh", MUSIC_PORT="39183")
        (call,) = self.calls("start-session")
        self.assertEqual(json.loads(call[-1]), {"portNumber": ["8003"], "localPortNumber": ["39183"]})
        self.set_state({**NETWORK, **RUNNING})
        with socket.create_server(("127.0.0.1", 0)) as taken:
            self.assertIn("already in use", self.run_script("tunnel.sh", MUSIC_PORT=str(taken.getsockname()[1]))[1])

    def test_hours_are_whole_and_few(self):
        for hours in ("0", "1.5", "24", "x"):
            self.assertEqual(self.run_script("up.sh", MUSIC_HOURS=hours)[0], 1)


class Tone:
    """In place of the model: the seed is the sample."""

    is_base = False

    def __init__(self):
        self.asked = []

    def make(self, asked, seed):
        self.asked.append({**asked, "seed": seed})
        if "broken" in asked["prompt"]:
            raise RuntimeError("out of memory")
        file = io.BytesIO()
        with wave.open(file, "wb") as out:
            out.setnchannels(1)
            out.setsampwidth(2)
            out.setframerate(8000)
            out.writeframes(struct.pack("<h", seed) * 80)
        return file.getvalue()

    def state(self):
        return {"model": "medium"}


class ServerTest(unittest.TestCase):
    def setUp(self):
        self.tone = Tone()
        self.server = server.serve(self.tone, 0)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True).start()
        self.address = f"http://127.0.0.1:{self.server.server_address[1]}"
        quiet = unittest.mock.patch.object(server.Handler, "log_message", lambda *_: None)
        quiet.start()
        self.addCleanup(quiet.stop)

    def post(self, body, **headers):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        request = urllib.request.Request(self.address + "/v1/music", data, {"Content-Type": "application/json", **headers})
        try:
            with urllib.request.urlopen(request, timeout=10) as answer:
                return answer.status, answer.read()
        except urllib.error.HTTPError as error:
            return error.code, error.read()

    def test_it_only_listens_here(self):
        self.assertEqual(self.server.server_address[0], "127.0.0.1")
        self.assertNotIn("share=True", (SCRIPTS / "server.py").read_text())

    def test_one_and_several(self):
        status, one = self.post({"prompt": "calm", "seconds": 12.5, "seed": 7})
        self.assertEqual((status, one), (200, self.tone.make({"prompt": "calm"}, 7)))
        self.assertEqual({key: self.tone.asked[0][key] for key in ("seconds", "steps", "guidance")}, {"seconds": 12.5, "steps": 8, "guidance": 1.0})
        status, pack = self.post({"prompt": "calm", "seed": 6, "count": 3})
        with zipfile.ZipFile(io.BytesIO(pack)) as file:
            self.assertEqual(file.namelist(), ["6.wav", "7.wav", "8.wav"])
            self.assertEqual(file.read("7.wav"), one)

    def test_the_base_model_has_its_own_settings(self):
        self.assertEqual(server.read_request(b'{"prompt": "x"}', True)["steps"], 50)

    def test_what_it_refuses(self):
        for body in [b"no", [], {}, {"prompt": " "}, {"prompt": "x" * 2001}, {"prompt": "x", "secnds": 3}, *({"prompt": "x", **wrong} for wrong in (
            {"seconds": 0}, {"seconds": 381}, {"seconds": "60"}, {"seconds": True}, {"seed": -1}, {"seed": 1.5}, {"count": 21}, {"steps": 0}, {"negative_prompt": 3},
        ))]:  # fmt: skip
            self.assertEqual(self.post(body)[0], 400, body)
        self.assertEqual(self.post(b'{"prompt": "x", "seconds": NaN}')[0], 400)
        self.assertEqual(self.post(b" " * 70000)[0], 413)
        self.assertEqual(self.post({"prompt": "x"}, **{"Content-Type": "text/plain"})[0], 415)
        self.assertEqual(self.tone.asked, [])

    def test_a_web_page_cannot_use_it(self):
        self.assertEqual(self.post({"prompt": "x"}, Origin="https://example.com")[0], 403)
        self.assertEqual(self.post({"prompt": "x"}, Host="example.com")[0], 403)

    def test_a_failure_does_not_end_it(self):
        self.assertEqual(self.post({"prompt": "broken"})[0], 500)
        self.assertEqual(self.post({"prompt": "calm"})[0], 200)

    # --- compose.py, talking to this server

    def test_compose_goes_on_where_it_stopped(self):
        with tempfile.TemporaryDirectory() as folder:
            folder = Path(folder)
            wanted = [{"name": name, "prompt": prompt, "seconds": 60, "seed": 5} for name, prompt in (("a-1", "calm"), ("a-2", "broken"), ("a-3", "loud"))]
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(compose.compose(self.address, folder, wanted), ["a-2"])
                self.tone.asked.clear()
                wanted[1]["prompt"], wanted[2]["seed"] = "fixed", 6
                self.assertEqual(compose.compose(self.address, folder, wanted), [])
            # a-1 was there; a-2 had failed; a-3 is wanted with another seed
            self.assertEqual([(one["prompt"], one["seed"]) for one in self.tone.asked], [("fixed", 5), ("loud", 6)])
            made = {one["name"]: one for one in json.loads((folder / "manifest.json").read_text())}
            self.assertEqual({name: (one["seed"], one["model"], one["file"]) for name, one in made.items()}["a-3"], (6, "medium", "a-3.wav"))
            self.assertEqual(sorted(one.name for one in folder.iterdir()), ["a-1.wav", "a-2.wav", "a-3.wav", "manifest.json"])


class ListTest(unittest.TestCase):
    def test_the_moods(self):
        wanted = compose.read_list(SCRIPTS / "moods.json", 1)
        self.assertEqual(len(wanted), 30)
        for one in wanted:
            self.assertIn("instrumental, no vocals", one["prompt"])
            self.assertTrue(60 <= one["seconds"] <= 90)
            server.read_request(json.dumps({key: one[key] for key in ("prompt", "seconds", "seed")}), False)
        self.assertEqual([one["seed"] for one in compose.read_list(SCRIPTS / "moods.json", 2)[:2]], [101, 102])


class CheckTest(unittest.TestCase):
    good = {"loudness": -16, "flat_tops": 0, "silence": {"lead": 0.1, "inside": 1, "tail": 3}, "cut_off": False, "words": [], "voice": {"score": 0.1, "kind": "Choir", "at": "0–10"}}

    def test_what_is_pointed_out(self):
        self.assertEqual(check.judge(self.good), [])
        for wrong, said in [
            ({"flat_tops": 2}, "削波"),
            ({"loudness": -40}, "太轻"),
            ({"silence": {"lead": 0, "inside": 4, "tail": 0}}, "中间静音"),
            ({"cut_off": True}, "没有收住"),
            ({"words": [{"at": 3, "text": "hello"}]}, "hello"),
            ({"voice": {"score": 0.5, "kind": "Choir", "at": "5–15"}}, "像人声"),
        ]:
            (note,) = check.judge({**self.good, **wrong})
            self.assertIn(said, note)

    def test_names_of_sounds_are_not_words(self):
        for text in ("[Music]", "(gentle piano)", "♪♪", "*drums*"):
            self.assertFalse(check.is_words(text))
        self.assertTrue(check.is_words("[Music] hello"))

    def test_whisper_over_music_is_not_believed(self):
        said = types.SimpleNamespace(text="I'm sorry, I'm sorry", no_speech_prob=0.1, avg_logprob=-0.3, compression_ratio=1.2)
        self.assertTrue(check.is_heard(said))
        for wrong in ({"no_speech_prob": 0.9}, {"avg_logprob": -1.5}, {"compression_ratio": 15}, {"text": "[Music]"}):
            self.assertFalse(check.is_heard(types.SimpleNamespace(**{**vars(said), **wrong})))

    def test_the_longest_silence(self):
        self.assertEqual(check.longest_run([1, 0, 1, 1, 0, 1]), (2, 2))
        self.assertEqual(check.longest_run([]), (0, 0))


if __name__ == "__main__":
    sys.exit(unittest.main())
