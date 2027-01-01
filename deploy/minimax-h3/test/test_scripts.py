"""Runs the scripts with an "aws" and a "docker" that only take notes."""

import json
import os
import re
import shutil
import socket
import subprocess
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
SCRIPTS = HERE.parent
OLD = {"instance": "i-old", "nat": "nat-old", "address": "eip-old", "vpc": "vpc-old", "subnet": "subnet-old", "table": "rtb-old", "group": "sg-old"}
NEW = {name: value.replace("old", "video") for name, value in OLD.items()}
PAIR = "ca-central-1/green-fruit-h3"
VIDEO = "ap-northeast-1/green-fruit-h3-video"


def program(path, text):
    path.write_text(text)
    path.chmod(0o755)


class ScriptTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.home = Path(folder.name)
        self.bin = self.home / "bin"
        self.bin.mkdir()
        shutil.copy(HERE / "fake_aws.py", self.bin / "aws")
        (self.bin / "aws").chmod(0o755)
        program(self.bin / "session-manager-plugin", "#!/bin/sh\n")
        program(self.bin / "sleep", "#!/bin/sh\n")
        self.set_state()

    def set_state(self, machines=None, exists=(), files=None):
        state = {"machines": machines or {}, "exists": list(exists), "files": files or {}}
        (self.home / "state.json").write_text(json.dumps(state))
        (self.home / "calls.jsonl").write_text("")

    def machines(self):
        return json.loads((self.home / "state.json").read_text())["machines"]

    def calls(self, *words):
        lines = (self.home / "calls.jsonl").read_text().splitlines()
        return [one for one in map(json.loads, lines) if all(word in one for word in words)]

    def run_script(self, name, *args, machine=None, **settings):
        env = {"PATH": f"{self.bin}:/usr/bin:/bin", "HOME": str(self.home), "FAKE_AWS": str(self.home)}
        if machine:
            env["H3_MACHINE"] = machine
        done = subprocess.run(
            ["bash", str(SCRIPTS / name), *args],
            env={**env, **settings},
            capture_output=True,
            text=True,
            timeout=60,
        )
        return done.returncode, done.stdout + done.stderr

    # --- two machines side by side

    def test_down_only_ends_its_own_machine(self):
        self.set_state({PAIR: OLD, VIDEO: NEW})
        self.assertEqual(self.run_script("down.sh", machine="video")[0], 0)
        self.assertEqual(self.machines()[PAIR], OLD)
        self.assertNotIn("instance", self.machines()[VIDEO])
        self.assertFalse(any("old" in one for call in self.calls() for one in call))
        # With nothing of its own left it still leaves the other one alone.
        self.assertEqual(self.run_script("down.sh", machine="video")[0], 0)
        self.assertEqual(self.run_script("down.sh", machine="image")[0], 0)
        self.assertEqual(self.machines()[PAIR], OLD)

    def test_without_settings_it_is_still_the_two_card_machine(self):
        self.set_state({PAIR: OLD, VIDEO: NEW})
        self.assertIn("already running: i-old", self.run_script("up.sh")[1])
        self.assertEqual(self.run_script("down.sh")[0], 0)
        self.assertNotIn("instance", self.machines()[PAIR])
        self.assertEqual(self.machines()[VIDEO], NEW)

    def test_the_machine_is_not_forgotten_in_another_region(self):
        self.set_state({"ap-southeast-4/green-fruit-h3-video": {}})
        self.assertEqual(self.run_script("setup.sh", machine="video", H3_REGION="ap-southeast-4")[0], 0)
        # From now on it is found without being told, and the wrong region is refused.
        self.run_script("status.sh", machine="video")
        self.assertIn("ap-southeast-4", self.calls("describe-instances")[-1])
        status, said = self.run_script("down.sh", machine="video", H3_REGION="ap-northeast-1")
        self.assertEqual(status, 1)
        self.assertIn("set up in ap-southeast-4", said)
        # Moving it is refused while something still runs in the old place.
        self.set_state({"ap-southeast-4/green-fruit-h3-video": {"nat": "nat-left"}})
        status, said = self.run_script("setup.sh", machine="video", H3_REGION="ap-northeast-1")
        self.assertEqual(status, 1)
        self.assertIn("still has something running", said)
        self.set_state()
        self.assertEqual(self.run_script("setup.sh", machine="video", H3_REGION="ap-northeast-1")[0], 0)

    def test_another_machine_cannot_take_the_name_of_the_two_card_one(self):
        self.set_state({PAIR: OLD})
        self.assertEqual(self.run_script("down.sh", machine="video", H3_NAME="green-fruit-h3")[0], 1)
        self.assertEqual(self.machines()[PAIR], OLD)

    def test_regions_outside_the_license(self):
        for region in ["us-west-2", "eu-west-2", "eu-central-1", "ap-northeast-2"]:
            for name in ["setup.sh", "up.sh"]:
                self.assertEqual(self.run_script(name, machine="image", H3_REGION=region)[0], 1)
        self.assertEqual(self.calls("ec2"), [])
        # What is there by mistake can still be ended.
        self.assertEqual(self.run_script("down.sh", machine="image", H3_REGION="us-west-2")[0], 0)

    # --- what a machine may do

    def policy(self, machine=None):
        self.set_state()
        self.assertEqual(self.run_script("setup.sh", machine=machine)[0], 0)
        (call,) = self.calls("put-role-policy")
        policy = json.loads(call[call.index("--policy-document") + 1])
        writes = [one for one in policy["Statement"] if "s3:PutObject" in one["Action"]]
        return call[call.index("--role-name") + 1], policy, writes[0]["Resource"]

    def test_each_role_reaches_only_its_own_models(self):
        tokyo, canada = ("arn:aws:s3:::green-fruit-h3-111122223333-" + one for one in ("ap-northeast-1", "ca-central-1"))
        image = "image-*.tar.zst"
        self.assertEqual(
            [self.policy("video")[i] for i in (0, 2)],
            [
                "green-fruit-h3-video",
                [f"{tokyo}/{one}" for one in ("models/H3/*", "models/H3.complete", "models/FastH3-Omni-BF16/*", "models/FastH3-Omni-BF16.complete", image)],
            ],
        )
        self.assertEqual(
            [self.policy("image")[i] for i in (0, 2)],
            ["green-fruit-h3-image", [f"{canada}/{one}" for one in ("models/H3-Image/*", "models/H3-Image.complete", image)]],
        )
        name, policy, writes = self.policy()
        self.assertEqual(name, "green-fruit-h3")
        self.assertIn(f"{canada}/hfcache.tar", writes)
        self.assertNotIn(f"{canada}/serve.sh", writes)
        for one in policy["Statement"]:
            self.assertNotIn("*", one["Action"] if isinstance(one["Action"], str) else "".join(one["Action"]))

    # --- starting

    def start(self, machine, **settings):
        own = {"video": VIDEO, "image": "ca-central-1/green-fruit-h3-image", None: PAIR}[machine]
        network = {name: value for name, value in NEW.items() if name not in ("instance", "nat", "address")}
        self.set_state({own: network})
        status, said = self.run_script("up.sh", machine=machine, **settings)
        self.assertEqual(status, 0, said)
        (call,) = self.calls("run-instances")
        return call, Path(call[call.index("--user-data") + 1].removeprefix("file://")).read_text()

    def test_what_is_started(self):
        for machine, kind, region in [(None, "g7e.12xlarge", "ca-central-1"), ("video", "p5en.48xlarge", "ap-northeast-1"), ("image", "g7e.4xlarge", "ca-central-1")]:
            call, boot = self.start(machine)
            self.assertIn(kind, call)
            self.assertIn(region, call)
            self.assertIn("--no-associate-public-ip-address", call)
            self.assertIn("terminate", call)
            self.assertLess(len(boot.encode()), 16 * 1024)
            self.assertEqual(re.findall(r"@[A-Z]+@", boot), [])
            subprocess.run(["bash", "-n"], input=boot, text=True, check=True)
            # The machine reads its scripts exactly where they were put.
            put = {call[-1] for call in self.calls("s3", "cp")}
            prefix = "" if machine is None else f"boot/green-fruit-h3-{machine}/"
            self.assertIn(f"s3://green-fruit-h3-111122223333-{region}/{prefix}serve.sh", put)
            self.assertIn(f'"s3://$B/{prefix}$f"', boot)

    def test_what_the_video_machine_starts_with(self):
        self.assertIn('MODE="full4:2"', self.start("video")[1])
        self.assertIn('MODE="full2:4 lora"', self.start("video", H3_MODE="full2:4 lora")[1])

    def test_a_dry_run_starts_nothing(self):
        self.set_state({VIDEO: {"group": "sg", "subnet": "subnet"}})
        self.assertIn("nothing started", self.run_script("up.sh", "--dry-run", machine="video")[1])
        self.assertEqual(self.calls("create-nat-gateway") + self.calls("allocate-address"), [])
        self.assertNotIn("instance", self.machines()[VIDEO])

    def test_modes_that_do_not_fit(self):
        for mode in ["full2:5", "full4:2 fast:1", "full2:0", "draft", "full2:4;reboot", "", "lora", "fast:8 lora", "full2:0 fast:1 lora"]:
            self.assertEqual(self.run_script("mode.sh", mode, machine="video")[0], 1, mode)
        self.assertEqual(self.run_script("up.sh", machine="video", H3_MODE="full4:3")[0], 1)
        self.assertEqual(self.calls("ssm") + self.calls("run-instances"), [])

    def test_modes_of_the_two_card_machine(self):
        self.set_state({PAIR: OLD})
        for mode in [["draft", "lora"], ["final", "reboot"], ["full4:2"], []]:
            self.assertEqual(self.run_script("mode.sh", *mode)[0], 1, mode)
        self.assertEqual(self.calls("send-command"), [])
        for mode in [["draft"], ["final"], ["final", "lora"]]:
            self.assertEqual(self.run_script("mode.sh", *mode)[0], 0, mode)
            self.assertIn(f"serve.sh {' '.join(mode)} >", str(self.calls("send-command")[-1]))

    # --- ports on this computer

    def test_tunnels_of_two_machines_do_not_meet(self):
        def ports(machine):
            place = "ca-central-1/green-fruit-h3-image" if machine == "image" else VIDEO
            self.set_state({place: {"instance": "i-1"}})
            self.run_script("tunnel.sh", machine=machine, H3_VIDEO_PORT="39182", H3_IMAGE_PORT="39181")
            return [json.loads(call[call.index("--parameters") + 1]) for call in self.calls("start-session")]

        self.assertEqual(ports("video"), [{"portNumber": ["8002"], "localPortNumber": ["39182"]}])
        self.assertEqual(ports("image"), [{"portNumber": ["8001"], "localPortNumber": ["39181"]}])
        with socket.create_server(("127.0.0.1", 0)) as taken:
            self.set_state({VIDEO: {"instance": "i-1"}})
            port = str(taken.getsockname()[1])
            self.assertIn("already in use", self.run_script("tunnel.sh", machine="video", H3_VIDEO_PORT=port)[1])
        self.assertEqual(self.calls("start-session"), [])

    # --- copying models between regions

    def test_models_are_copied_only_when_asked(self):
        source = {"models/H3/a": 144_000_000_000, "models/H3.complete": 3, "models/H3-Image/a": 1, "models/H3-Image.complete": 3}
        source["image-91e0d4f0251ff7b417f34f091aeab47682def7e9448304cb668dacfdc6864a6e.tar.zst"] = 21_000_000_000
        ours = "green-fruit-h3-111122223333-ap-northeast-1"
        files = {"green-fruit-h3-111122223333-ca-central-1": source}
        self.set_state(exists=[ours], files=files)
        said = self.run_script("copy-models.sh", "ca-central-1", machine="video")[1]
        self.assertIn("165 GB in all, about 3.30 USD", said)
        self.assertEqual(self.calls("sync") + self.calls("cp"), [])
        self.assertEqual(self.run_script("copy-models.sh", "ca-central-1", "--yes", machine="video")[0], 0)
        copied = [call[3] for call in self.calls("--source-region")]
        self.assertEqual([one.split("/")[-2:] for one in copied[:2]], [["H3", ""], ["models", "H3.complete"]])
        self.assertEqual(len(copied), 3)
        self.assertTrue(all(call[3].startswith(f"s3://{ours}/") for call in self.calls("--source-region")))
        # Run again after everything arrived.
        self.set_state(exists=[ours], files={**files, ours: source})
        self.run_script("copy-models.sh", "ca-central-1", "--yes", machine="video")
        self.assertEqual(self.calls("--source-region"), [])


class ServeTest(unittest.TestCase):
    """serve.sh, with /opt/h3 moved to a temporary folder."""

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.home = Path(folder.name)
        self.bin = self.home / "bin"
        self.bin.mkdir()
        (self.home / "h3").mkdir()
        for name in ["serve.sh", "fetch.sh"]:
            text = (SCRIPTS / name).read_text().replace("/opt/h3", f"{self.home}/h3").replace("/opt/dlami/nvme", f"{self.home}/disk")
            (self.home / "h3" / name).write_text(text.replace("-v " + f"{self.home}/h3:", "-v /opt/h3:"))
        note = f'#!/bin/bash\nprintf "%s\\n" "${{0##*/}} $*" >> {self.home}/calls\n'
        for name in ["docker", "systemctl", "systemd-run", "aws", "sleep"]:
            program(self.bin / name, note)
        program(self.bin / "nvidia-smi", "#!/bin/sh\nseq 8\n")

    def serve(self, *args):
        (self.home / "calls").write_text("")
        env = {"PATH": f"{self.bin}:/usr/bin:/bin", "B": "bucket", "IMG": "x@sha256:1"}
        done = subprocess.run(["bash", str(self.home / "h3/serve.sh"), *args], env=env, capture_output=True, text=True, timeout=60)
        calls = (self.home / "calls").read_text().splitlines()
        return done.returncode, calls, [one for one in calls if one.startswith("docker run ")]

    def read(self, runs, pattern):
        return [re.search(pattern, one).group(1) for one in runs]

    def check_apart(self, runs):
        """No two servers share a card, a web port or a port for their cards to meet on."""
        ports = self.read(runs, r"--port (\d+)") + self.read(runs, r"MASTER_PORT=(\d+)")
        self.assertEqual(len(set(ports)), 2 * len(runs))
        self.assertTrue(all(8002 < int(one) < 32768 for one in ports))
        cards = ",".join(self.read(runs, r'--gpus "device=([\d,]+)"')).split(",")
        self.assertEqual(sorted(cards), [str(one) for one in range(len(cards))])
        self.assertTrue(all("--host 127.0.0.1" in one and "/m:ro" in one for one in runs))

    def test_four_servers_of_two_cards(self):
        status, calls, runs = self.serve("pool", "full2:4")
        self.assertEqual(status, 0)
        self.check_apart(runs)
        self.assertEqual(self.read(runs, r'"device=([\d,]+)"'), ["0,1", "2,3", "4,5", "6,7"])
        self.assertIn("full:8011 full:8012 full:8013 full:8014", calls[-1])
        self.assertIn("-I", calls[-1])
        # The same model settings as on the two-card machine.
        _, _, (final,) = self.serve("final")
        settings = final.split(" serve ")[1].rsplit(" --port", 1)[0]
        self.assertTrue(all(settings in one for one in runs))

    def test_two_servers_of_four_cards(self):
        for mode, split in [("full4:2", "--tensor-parallel-size 1 --usp 4"), ("full4tp:2", "--tensor-parallel-size 2 --usp 2")]:
            status, calls, runs = self.serve("pool", mode)
            self.assertEqual(status, 0)
            self.check_apart(runs)
            self.assertEqual(self.read(runs, r'"device=([\d,]+)"'), ["0,1,2,3", "4,5,6,7"])
            self.assertTrue(all(f"--num-gpus 4 {split} --ring 1 --text-encoder-tp-size 4" in one for one in runs))
            # The same files as for two cards, so nothing is fetched to switch.
            self.assertTrue(all("/m/H3/Ref2VA" in one for one in runs))
            self.assertEqual([one for one in calls if one.startswith("aws")], [])

    def test_a_mix(self):
        status, calls, runs = self.serve("pool", "full2:3", "fast:2")
        self.assertEqual(status, 0)
        self.check_apart(runs)
        self.assertEqual(self.read(runs, r'"device=([\d,]+)"'), ["0,1", "2,3", "4,5", "6", "7"])
        self.assertIn("full:8011 full:8012 full:8013 fast:8014 fast:8015", calls[-1])
        self.assertEqual((self.home / "h3/servers").read_text().split()[1::2], ["8011", "8012", "8013", "8014", "8015"])

    def test_lora_only_when_asked_and_only_for_full_h3(self):
        for args in [["pool", "full4:1", "fast:1"], ["final"], ["draft"]]:
            self.assertFalse(any("lora" in one for one in self.serve(*args)[2]))
        for args in [["pool", "full4:2", "lora"], ["pool", "lora", "full4tp:1", "full2:2"], ["final", "lora"]]:
            status, _, runs = self.serve(*args)
            self.assertEqual(status, 0)
            self.assertTrue(all("--lora-backend peft --host 127.0.0.1" in one for one in runs))
        _, calls, (full, fast) = self.serve("pool", "full4:1", "fast:1", "lora")
        self.assertIn("--lora-backend peft", full)
        self.assertNotIn("lora", fast)
        self.assertIn("full:8011 fast:8012", calls[-1])
        self.assertEqual(self.serve("pool", "fast:8", "lora")[::2], (1, []))

    def test_the_old_servers_stay_when_the_new_ones_cannot_come(self):
        for args in [["full2:5"], ["full2"], []]:
            status, calls, runs = self.serve("pool", *args)
            self.assertEqual((status, runs), (1, []))
            self.assertFalse(any("docker" in one or "stop" in one for one in calls))
        # The fast model cannot be fetched.
        program(self.bin / "aws", "#!/bin/sh\ncase $2 in ls) exit 0;; esac\nexit 1\n")
        status, calls, runs = self.serve("pool", "fast:8")
        self.assertEqual((status, runs), (1, []))
        self.assertFalse(any("docker" in one or "stop" in one for one in calls))

    def test_images_alone(self):
        _, _, (run,) = self.serve("image")
        self.assertIn('--gpus "device=0"', run)
        self.assertIn("/m/H3-Image", run)
        self.assertIn("--host 127.0.0.1 --port 8001", run)


if __name__ == "__main__":
    unittest.main()
