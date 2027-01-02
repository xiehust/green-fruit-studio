"""The scripts with an "aws" that only takes notes, the server with a model that only makes a tone, and scores."""

import base64
import contextlib
import hashlib
import importlib.util
import io
import json
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import unittest
import unittest.mock
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
SCRIPTS = HERE.parent
RUNNING = {"instance": "i-1", "nat": "nat-1", "address": "eip-1"}
NETWORK = {"vpc": "vpc-1", "group": "sg-1", "table": "rtb-1"}
PRICES = {"g7.2xlarge": {"us-west-2a": "1.2", "us-west-2b": "1.0", "us-west-2c": "0.1"}, "g5.2xlarge": {"us-west-2a": "0.7"}}
SCORE = (HERE / "score.abc").read_text()


def load(name):
    spec = importlib.util.spec_from_file_location(f"yue2_{name}", SCRIPTS / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


sys.path.insert(0, str(SCRIPTS))  # as when they are run
server, sing, check, scores, ears = load("server"), load("sing"), load("check"), load("score"), load("ears")


class ScriptTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.home = Path(folder.name)
        self.bin = self.home / "bin"
        self.bin.mkdir()
        shutil.copy(HERE / "fake_aws.py", self.bin / "aws")
        for name in ("session-manager-plugin", "sleep", "systemctl"):
            (self.bin / name).write_text("#!/bin/sh\n")
        (self.bin / "systemd-run").write_text(f'#!/bin/sh\necho "$@" >> {self.home}/timers\n')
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
        bucket = "arn:aws:s3:::green-fruit-yue2-111122223333-us-west-2"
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
        self.set_state(NETWORK, has_all=True, inbound=1)
        status, said = self.run_script("up.sh")
        self.assertEqual(status, 1)
        self.assertIn("inbound rule", said)
        self.assertEqual(self.calls("run-instances"), [])

    def start(self, *args, settings=None, **more):
        self.set_state(NETWORK, has_all=True, **more)
        return self.run_script("up.sh", *args, **(settings or {}))

    def boot(self):
        (call,) = self.calls("run-instances")
        return Path(call[call.index("--user-data") + 1].removeprefix("file://")).read_text()

    def test_what_is_started(self):
        status, said = self.start()
        self.assertEqual(status, 0, said)
        (call,) = self.calls("run-instances")
        for one in ("g7.2xlarge", "subnet-b", "--no-associate-public-ip-address", "terminate", "HttpTokens=required,HttpPutResponseHopLimit=1"):
            self.assertIn(one, call)
        self.assertIn("MaxPrice=2}", " ".join(call))
        boot = self.boot()
        self.assertEqual(re.findall(r"@[A-Z]+@", boot), [])
        self.assertLess(len(boot.encode()), 16 * 1024)
        subprocess.run(["bash", "-n"], input=boot, text=True, check=True)

    def test_time_and_money_both_end_it(self):
        def minutes(**settings):
            self.assertEqual(self.start(settings=settings)[0], 0)
            # the clock starts before anything that can go wrong
            first = [one for one in self.boot().splitlines() if one and not one.startswith("#")][0]
            return int(re.fullmatch(r"shutdown -h \+(\d+)", first).group(1))

        self.assertEqual(minutes(YUE_HOURS="1"), 55)
        for budget, price in ((4, 2), (1, 2), (3, 1.5)):
            left = minutes(YUE_HOURS="9", YUE_BUDGET=str(budget), YUE_MAX_PRICE=str(price))
            self.assertLessEqual(left / 60 * (price + 0.06) + 0.06, budget)
            self.assertGreater((left + 2) / 60 * (price + 0.06) + 0.06, budget)
        # this computer removes the NAT gateway a little later
        timer = (self.home / "timers").read_text().splitlines()[-1]
        self.assertIn(f"--on-active={left + 15}m", timer)
        self.assertIn("down.sh", timer)
        self.assertEqual(self.start(settings={"YUE_BUDGET": "0.5"})[0], 1)
        self.assertEqual(self.calls("run-instances"), [])

    def test_wrong_settings_start_nothing(self):
        for wrong in ({"YUE_HOURS": "0"}, {"YUE_HOURS": "1.5"}, {"YUE_HOURS": "24"}, {"YUE_BUDGET": "much"}, {"YUE_MAX_PRICE": "-1"}):
            self.assertEqual(self.start(settings=wrong)[0], 1)
            self.assertEqual(self.calls("run-instances"), [])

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
        self.assertFalse((self.home / "timers").exists())

    def test_it_does_not_start_without_the_model(self):
        self.set_state(NETWORK, exists=["env/.*"])
        self.assertIn("prepare.sh", self.run_script("up.sh")[1])
        self.assertEqual(self.things(), NETWORK)

    def prepare(self, wrong=False):
        """prepare.sh with programs that only make files: nothing is downloaded. Returns (status, said, what was sent)."""
        scripts = self.home / "scripts"
        shutil.rmtree(scripts, ignore_errors=True)
        shutil.copytree(SCRIPTS, scripts)
        common = (scripts / "common.sh").read_text()
        good = hashlib.sha256(b"weights").hexdigest()
        # the address is all that the stand-in for curl knows
        common, count = re.subn(r"(\.pt|\.ckpt)=[0-9a-f]{64}=", rf"\1={'0' * 64 if wrong else good}=", common)
        self.assertEqual(count, 2)
        (scripts / "common.sh").write_text(common)
        for name, script in {
            "uv": """case "$1 $2" in
              "python install") mkdir -p "$UV_PYTHON_INSTALL_DIR/$5/lib";;
              "python find") echo /bin/true;;
              *) while [ "$1" != --target ]; do shift; done; mkdir -p "$2"; echo made > "$2/package.py";; esac""",
            "uvx": """while [ $# -gt 0 ]; do [ "$1" != --local-dir ] || { mkdir -p "$2"; echo w > "$2/model.safetensors"; }; shift; done
              [ -z "$HF_HOME" ] || mkdir -p "$HF_HOME"; """,
            "git": """[ "$1" != init ] || { mkdir -p "$3/src/yue2"; }""",
            "curl": """while [ "$1" != -o ]; do shift; done; printf weights > "$2"; """,
            "zstd": """while [ "$1" != -o ]; do shift; done; cat > "$2"; """,
        }.items():
            (self.bin / name).write_text(f"#!/bin/bash\n{script}\n")
            (self.bin / name).chmod(0o755)
        self.set_state(NETWORK, exists=["green-fruit-yue2-.*", r"models/.*\.safetensors"])
        work = self.home / "work"
        env = {"PATH": f"{self.bin}:/usr/bin:/bin", "HOME": str(self.home), "FAKE_AWS": str(self.home), "YUE_WORK": str(work)}
        done = subprocess.run(["bash", str(scripts / "prepare.sh")], env=env, capture_output=True, text=True, timeout=60)
        sent = [re.sub(r"[0-9a-f]{16}", "*", call[-1].split("/", 3)[-1]) for call in self.calls("s3") if "s3://" in call[-1]]
        return done.returncode, done.stdout + done.stderr, sent

    def test_everything_is_packed_once(self):
        status, said, sent = self.prepare()
        self.assertEqual(status, 0, said)
        # the singing first, so that it does not wait for the listening
        self.assertEqual(sent, ["env/*.tar.zst", "models/*/YuE2-3B/", "models/*/YuE2-Vae/", "models/*.complete", "env/listen-*.tar.zst"])
        pack = subprocess.run(["tar", "-tf", str(self.home / "work" / "packed.tar.zst")], capture_output=True, text=True, check=True).stdout
        for one in ("./torch/hub/checkpoints/model.pt", "./torch/hub/checkpoints/beat_this-final0.ckpt", "./hf/hub/models--Qwen--Qwen3-ASR-1.7B/refs/main", "./env/lib/python3.12/site-packages/package.py"):
            self.assertIn(one, pack)

    def test_a_wrong_download_is_not_packed(self):
        status, said, sent = self.prepare(wrong=True)
        self.assertEqual(status, 1)
        self.assertIn("model.pt is not what it should be", said)
        self.assertNotIn("Traceback", said)
        self.assertNotIn("env/listen-*.tar.zst", sent)

    def test_a_bucket_from_before_listening_still_sings(self):
        self.set_state(NETWORK, exists=[r"env/\w+\.tar\.zst", r"models/.*"])
        status, said = self.run_script("up.sh")
        self.assertEqual(status, 0, said)
        self.assertIn("prepare.sh adds it", said)
        self.assertIn('pack="";', self.boot())
        self.start()
        self.assertRegex(self.boot(), r'pack="env/listen-\w+\.tar\.zst";')
        sent = [call[-1].rsplit("/", 1)[-1] for call in self.calls("s3", "cp")]
        self.assertEqual(sent, ["server.py", "score.py", "ears.py", "listen.py"])

    def test_down_removes_all_that_costs_money(self):
        for things in ({**NETWORK, **RUNNING}, {**NETWORK, "nat": "nat-1", "address": "eip-1"}):  # the second: the machine ended by itself
            self.set_state(things)
            status, said = self.run_script("down.sh")
            self.assertEqual((status, self.things()), (0, NETWORK))
            self.assertIn("are gone", said)
            self.assertNotIn("ending", json.loads((self.home / "state.json").read_text()))  # it waited until the machine was gone
        # it does not say so when it is not true
        self.set_state({**NETWORK, **RUNNING}, stuck=["nat-1"])
        status, said = self.run_script("down.sh")
        self.assertEqual(status, 1)
        self.assertNotIn("are gone", said)

    def test_the_tunnel_only_forwards_the_port(self):
        self.set_state({**NETWORK, **RUNNING})
        self.run_script("tunnel.sh", YUE_PORT="39184")
        (call,) = self.calls("start-session")
        self.assertEqual(json.loads(call[-1]), {"portNumber": ["8004"], "localPortNumber": ["39184"]})
        self.set_state({**NETWORK, **RUNNING})
        with socket.create_server(("127.0.0.1", 0)) as taken:
            self.assertIn("already in use", self.run_script("tunnel.sh", YUE_PORT=str(taken.getsockname()[1]))[1])


class Tone:
    """In place of the model: the song is its seed."""

    def __init__(self):
        self.planned, self.sung, self.scores = [], [], {}

    def make_room(self):
        pass

    def plan(self, asked, seed):
        self.planned.append(seed)
        return {"seed": seed, "abc": self.scores.get(seed, SCORE), "truncated": False}

    def sing(self, asked):
        self.sung.append(asked)
        if "broken" in asked["style"]:
            raise RuntimeError("out of memory")
        if asked.get("fit"):
            seed, abc, chosen = server.choose_score(lambda seed: self.plan(asked, seed), asked)
            return str(seed).encode(), abc, {"seconds": 30.0, "cut_short": False, "took": {}, **chosen}
        return str(asked["seed"]).encode(), asked["abc"], {"seconds": 30.0, "cut_short": False, "took": {"tokens": 1.0}}

    def state(self):
        return {"model": "YuE2-3B"}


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

    def post(self, path, body, **headers):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        request = urllib.request.Request(self.address + path, data, {"Content-Type": "application/json", **headers})
        try:
            with urllib.request.urlopen(request, timeout=10) as answer:
                return answer.status, answer.read()
        except urllib.error.HTTPError as error:
            return error.code, error.read()

    def test_scores_and_a_song(self):
        self.assertEqual(self.server.server_address[0], "127.0.0.1")
        ask = {"style": "ballad", "lyrics": "[Verse]\n晚风", "seed": 7}
        status, body = self.post("/v1/plans", {**ask, "count": 3})
        self.assertEqual((status, [one["seed"] for one in json.loads(body)["plans"]]), (200, [7, 8, 9]))
        status, pack = self.post("/v1/songs", {**ask, "abc": SCORE})
        self.assertEqual(status, 200)
        with zipfile.ZipFile(io.BytesIO(pack)) as file:
            self.assertEqual((file.read("song.flac"), file.read("score.abc").decode()), (b"7", SCORE))
            self.assertFalse(json.loads(file.read("result.json"))["cut_short"])

    def test_what_it_refuses(self):
        good = {"style": "x", "lyrics": "y"}
        for wrong in [b"no", [], {}, {"style": "x"}, *({**good, **one} for one in (
            {"style": " "}, {"lyrics": "y" * 10001}, {"sed": 1}, {"seed": -1}, {"seed": True}, {"seed": 1.5}, {"cot": "none"}, {"abc": ""}, {"cot": "off", "abc": "X:1"}, {"count": 2},
        ))]:  # fmt: skip
            self.assertEqual(self.post("/v1/songs", wrong)[0], 400, wrong)
        for wrong in ({"count": 0}, {"count": 51}, {"cot": "off"}, {"abc": "X:1"}):
            self.assertEqual(self.post("/v1/plans", {**good, **wrong})[0], 400, wrong)
        self.assertEqual(self.post("/v1/songs", b" " * 300000)[0], 413)
        self.assertEqual(self.post("/v1/songs", good, **{"Content-Type": "text/plain"})[0], 415)
        self.assertEqual(self.post("/v1/song", good)[0], 404)
        self.assertEqual((self.tone.planned, self.tone.sung), ([], []))

    def test_a_web_page_cannot_use_it(self):
        for headers in ({"Origin": "https://example.com"}, {"Host": "example.com"}):
            self.assertEqual(self.post("/v1/songs", {"style": "x", "lyrics": "y"}, **headers)[0], 403)

    def test_a_failure_does_not_end_it(self):
        self.assertEqual(self.post("/v1/songs", {"style": "broken", "lyrics": "y"})[0], 500)
        self.assertEqual(self.post("/v1/songs", {"style": "x", "lyrics": "y"})[0], 200)

    def test_it_takes_the_score_that_fits(self):
        """SCORE has 9 notes and starts singing after 12 seconds."""
        ask = {"style": "x", "lyrics": "[Verse]\n晚风吹过窗台下\n[Chorus]\n等你", "seed": 3}
        self.tone.scores = {3: "X:1\nnothing", 4: SCORE}
        fit = {"tries": 4, "intro": 4, "ending": 7, "seconds": [10, 60]}
        status, pack = self.post("/v1/songs", {**ask, "fit": fit})
        self.assertEqual(status, 200)
        with zipfile.ZipFile(io.BytesIO(pack)) as file:
            result = json.loads(file.read("result.json"))
            self.assertEqual((result["seed"], result["problems"], result["written"]), (4, [], SCORE))
            self.assertLessEqual(scores.read_score(file.read("score.abc").decode())["intro"], 4)
        self.assertEqual(self.tone.planned, [3, 4])
        # nothing fits: the best one is sung all the same, and says what is wrong
        self.tone.planned.clear()
        status, pack = self.post("/v1/songs", {**ask, "fit": {**fit, "seconds": [200, 300], "tries": 3}})
        with zipfile.ZipFile(io.BytesIO(pack)) as file:
            self.assertEqual(len(json.loads(file.read("result.json"))["problems"]), 1)
        self.assertEqual(self.tone.planned, [3, 4, 5])
        for wrong in ({"fit": {"tries": 0}}, {"fit": {"tries": 13}}, {"fit": {"intro": -1}}, {"fit": {"seconds": [9, 3]}}, {"fit": {"more": 1}}, {"fit": {}, "abc": SCORE}, {"fit": {}, "cot": "off"}, {"listen": 1}):
            self.assertEqual(self.post("/v1/songs", {**ask, **wrong})[0], 400, wrong)

    def give_ears(self, script):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        python = Path(folder.name) / server.PYTHON
        python.parent.mkdir(parents=True)
        python.write_text(f"#!/bin/bash\n{script}\n")
        python.chmod(0o755)
        self.server.ears = Path(folder.name)

    def test_it_listens(self):
        song = {"audio": base64.b64encode(b"fLaC song").decode(), "lyrics": "[Verse]\n晚风", "stems": True}
        ask = {"style": "x", "lyrics": "[Verse]\n晚风", "listen": True}
        with urllib.request.urlopen(self.address + "/health") as answer:
            self.assertEqual(json.loads(answer.read()), {"model": "YuE2-3B", "listens": False})
        # a machine that was packed before this was there still sings
        self.assertEqual(self.post("/v1/listen", song)[0], 501)
        status, pack = self.post("/v1/songs", ask)
        with zipfile.ZipFile(io.BytesIO(pack)) as file:
            self.assertEqual(status, 200)
            self.assertIn("prepare.sh", json.loads(file.read("result.json"))["listening_problem"])
        # listen.py SONG LYRICS FOLDER [--stems]
        self.give_ears('[ "$HF_HOME" = "$(dirname "$0" | sed s,/env/bin,,)/hf" ] || exit 9; cat "$2" "$3" > "$4/listening.json"; [ "$5" != --stems ] || { echo v > "$4/vocals.flac"; echo a > "$4/accompaniment.flac"; }')
        status, pack = self.post("/v1/listen", song)
        self.assertEqual(status, 200)
        with zipfile.ZipFile(io.BytesIO(pack)) as file:
            self.assertEqual({name: file.read(name).decode() for name in file.namelist()}, {"listening.json": "fLaC song[Verse]\n晚风", "vocals.flac": "v\n", "accompaniment.flac": "a\n"})
        with zipfile.ZipFile(io.BytesIO(self.post("/v1/songs", ask)[1])) as file:
            self.assertEqual(set(file.namelist()), {"song.flac", "result.json", "listening.json"})
        # when listening fails, the song is not lost
        self.give_ears("echo no memory >&2; exit 1")
        with zipfile.ZipFile(io.BytesIO(self.post("/v1/songs", ask)[1])) as file:
            self.assertEqual(json.loads(file.read("result.json"))["listening_problem"], "listening failed: no memory")
        self.assertEqual(self.post("/v1/listen", song)[0], 500)
        for wrong in ({}, {**song, "audio": "!"}, {**song, "audio": base64.b64encode(b"ID3").decode()}, {**song, "stems": 1}, {**song, "lyrics": 1}, {**song, "more": 1}):
            self.assertEqual(self.post("/v1/listen", wrong)[0], 400, wrong)

    # --- sing.py, talking to this server

    def test_it_sings_what_fits_and_goes_on_where_it_stopped(self):
        wanted = {"lyrics": "[Verse]\n晚风吹过窗台下\n[Chorus]\n等你", "styles": {"a": "ballad", "b": "broken"}, "seed": 5, "seconds": [10, 40], "intro": 4, "ending": 7, "cot": "full"}
        with tempfile.TemporaryDirectory() as folder, contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            folder = Path(folder) / "new"
            self.assertEqual(sing.make(self.address, folder, wanted, 3, 1), ["b-5"])
            self.assertEqual(self.tone.planned, [5, 6, 7] * 2)
            self.assertLessEqual(scores.read_score(self.tone.sung[0]["abc"])["intro"], 4)
            self.assertEqual((folder / "a-5.flac").read_bytes(), b"5")
            self.tone.planned.clear(), self.tone.sung.clear()
            del wanted["styles"]["b"]
            self.assertEqual(sing.make(self.address, folder, wanted, 3, 2), [])
            self.assertEqual((self.tone.planned, [one["seed"] for one in self.tone.sung]), ([], [6]))
            # nothing fits any more, so nothing is sung
            self.assertEqual(sing.make(self.address, folder, {**wanted, "seconds": [60, 90]}, 3, 3), [])
            self.assertEqual(len(self.tone.sung), 1)


class ScoreTest(unittest.TestCase):
    """score.abc: 60 BPM, so a bar takes 4 seconds: an intro of 3 bars, a verse of 2 and a chorus of 2."""

    def test_what_a_score_says(self):
        score = scores.read_score(SCORE)
        self.assertEqual((score["seconds"], score["bpm"], score["intro"]), (28.0, 60, 12.0))
        # the tied note is one note; the two notes before the bar line begin the chorus
        self.assertEqual(score["sung"], [["verse", 6], ["chorus", 3]])
        # B flat comes from the key, f sharp from the sign, which also counts for the next f in this bar
        self.assertEqual((score["low"], score["high"]), (69, 78))
        self.assertEqual(score["ending"], 4.0)

    def test_the_intro_loses_whole_bars(self):
        cut = scores.shorten_intro(SCORE, 5)
        score = scores.read_score(cut)
        self.assertEqual((score["intro"], score["seconds"], score["sung"]), (4.0, 20.0, [["verse", 6], ["chorus", 3]]))
        self.assertEqual(cut[cut.index("% verse") :], SCORE[SCORE.index("% verse") :])
        self.assertIn('V: Vocal\n"F"z16|\nV: Ins\nc8a8|\n% verse', cut)
        self.assertEqual(scores.shorten_intro(SCORE, 12), SCORE)
        # one bar always stays
        self.assertEqual(scores.read_score(scores.shorten_intro(SCORE, 0))["intro"], 4.0)

    def test_the_end_gets_time_to_ring_out(self):
        longer = scores.round_off(SCORE, 7)
        self.assertEqual(scores.read_score(longer)["ending"], 8.0)
        self.assertTrue(longer.endswith('V: Vocal\n"F"z16|\nV: Ins\nF16|\n'))
        self.assertEqual(scores.round_off(SCORE, 4), SCORE)
        self.assertIn('"F#m"z16|Z1|\nV: Ins\nF16|Z1|', scores.round_off(SCORE.replace("K:F", "K:F#m"), 12))

    def test_syllables(self):
        self.assertEqual(scores.count_syllables("[Verse 1]\n晚风 吹过\nhello you\n\n[Chorus]\n等你"), [["verse", 7], ["chorus", 2]])

    def test_what_does_not_fit(self):
        score = {"seconds": 90, "bpm": 72, "intro": 10, "notes": 100, "sung": [["verse", 60], ["chorus", 40]]}
        wanted, words = {"seconds": [80, 105], "intro": 12, "bpm": [68, 78]}, [["verse", 60], ["chorus", 40]]
        self.assertEqual(scores.problems(score, wanted, words), [])
        for wrong, said in [
            ({"seconds": 120}, "120 s long"), ({"intro": 17}, "after 17 s"), ({"intro": None}, "after None"), ({"bpm": 90}, "90 BPM"),
            ({"notes": 90}, "90 notes"), ({"notes": 120}, "120 notes"), ({"sung": [["verse", 50], ["chorus", 50]]}, "50 notes up to the end of the verse"),
        ]:  # fmt: skip
            (found,) = scores.problems({**score, **wrong}, wanted, words)
            self.assertIn(said, found)

    def test_the_example(self):
        wanted = sing.read_list(SCRIPTS / "song.json")
        self.assertEqual([name for name, _ in scores.count_syllables(wanted["lyrics"])], ["verse", "chorus", "outro"])
        for style in wanted["styles"].values():
            server.read_request(json.dumps({"style": style, "lyrics": wanted["lyrics"]}), False)


class CheckTest(unittest.TestCase):
    good = {"differences": [], "cut_short": False, "cut_off": False, "flat_tops": 0, "silence": {"inside": 0.2}, "intro": 10, "voice": {"female": 0.99}, "pitch": {"spread": 5}, "lines": [{"text": "等你", "clear": 0.7}]}

    def test_what_is_pointed_out(self):
        self.assertEqual(check.judge(self.good), [])
        for wrong, said in [
            ({"differences": [{"kind": "漏", "wanted": "抱我", "heard": ""}]}, "没有听到“抱我”"),
            ({"differences": [{"kind": "多", "wanted": "", "heard": "歌词"}]}, "多出“歌词”"),
            ({"differences": [{"kind": "不同", "wanted": "唱", "heard": "想"}]}, "“唱”听成“想”"),
            ({"lines": [{"text": "等你", "clear": 0.1}]}, "不清楚：“等你”"),
            ({"cut_short": True}, "没有唱完"),
            ({"cut_off": True}, "没有收住"),
            ({"flat_tops": 3}, "削波"),
            ({"silence": {"inside": 2}}, "中间静音"),
            ({"intro": 15}, "前奏"),
            ({"voice": {"female": 0.2}}, "不像女声"),
            ({"pitch": {"spread": 1}}, "像念白"),
        ]:
            (note,) = check.judge({**self.good, **wrong})
            self.assertIn(said, note)

    def test_lines_and_characters(self):
        self.assertEqual(ears.lines_of("[Verse]\n晚风 来\n\n[Outro]\n等你"), [("Verse", "晚风 来"), ("Outro", "等你")])
        self.assertEqual(ears.characters("晚风，hello 你！"), ["晚", "风", "hello", "你"])


if __name__ == "__main__":
    sys.exit(unittest.main())
