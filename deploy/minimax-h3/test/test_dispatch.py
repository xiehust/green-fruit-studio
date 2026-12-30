"""python3 -m unittest discover -s deploy/minimax-h3/test"""

import argparse
import http.client
import importlib.util
import json
import re
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

from fake_server import MEBI, FakeServer

PROGRAM = Path(__file__).resolve().parent.parent / "dispatch.py"
BENCH = PROGRAM.parent / "bench.py"
MARK = "form-1"


def free_port():
    with socket.socket() as one:
        one.bind(("127.0.0.1", 0))
        return one.getsockname()[1]


def form(steps=None, prompt="a street", file=b"picture", file_first=False):
    def part(name, value, more=""):
        head = f'--{MARK}\r\ncontent-disposition: form-data; name="{name}"{more}\r\n\r\n'
        return head.encode() + (value if isinstance(value, bytes) else value.encode()) + b"\r\n"

    fields = part("prompt", prompt) + (b"" if steps is None else part("num_inference_steps", steps))
    files = part("input_references", file, '; filename="a.jpg"')
    return (files + fields if file_first else fields + files) + f"--{MARK}--\r\n".encode()


class ProgramTest(unittest.TestCase):
    def setUp(self):
        self.program = None
        self.fakes = []

    def tearDown(self):
        self.stop_program()
        for one in self.fakes:
            one.stop()

    def stop_program(self):
        if self.program:
            self.program.kill()
            self.program.wait()
            self.program.stdout.close()
            self.program = None

    def start(self, *weights):
        self.fakes = [FakeServer(port=0) for _ in weights]
        self.servers = [f"{kind}:{one.port}" for kind, one in zip(weights, self.fakes)]
        self.port = free_port()
        self.start_program()
        return self.fakes

    def start_program(self):
        command = [sys.executable, "-I", str(PROGRAM), "--port", str(self.port), *self.servers]
        self.program = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        self.assertIn(b"listening on 127.0.0.1", self.program.stdout.readline())

    def ask(self, method, path, body=None, headers=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=30)
        try:
            connection.request(method, path, body=body, headers=headers or {})
            answer = connection.getresponse()
            content = answer.read()
            if answer.getheader("content-type") == "application/json":
                content = json.loads(content)
            return answer.status, content
        finally:
            connection.close()

    def post(self, body=None, headers=None):
        kind = {"content-type": f"multipart/form-data; boundary={MARK}"}
        return self.ask("POST", "/v1/videos", form() if body is None else body, {**kind, **(headers or {})})

    def count_posts(self):
        return [len(one.posts) for one in self.fakes]

    def memory_peak(self):
        """The most memory the program ever held, in MiB."""
        status = Path(f"/proc/{self.program.pid}/status").read_text()
        return int(re.search(r"VmHWM:\s+(\d+)", status).group(1)) / 1024


class DispatchTest(ProgramTest):
    # --- who gets a new video

    def test_the_least_busy_server_takes_it(self):
        busy, idle, half = self.start("full", "full", "full")
        busy.add("in_progress"), busy.add("queued"), half.add("in_progress")
        # Finished ones do not count.
        for _ in range(5):
            idle.add("completed")
        self.assertEqual(self.post()[0], 200)
        self.assertEqual(self.count_posts(), [0, 1, 0])

    def test_four_at_once_go_to_four_servers(self):
        self.start("full", "full", "full", "full")
        threads = [threading.Thread(target=self.post) for _ in range(8)]
        for one in threads:
            one.start()
        for one in threads:
            one.join()
        self.assertEqual(self.count_posts(), [2, 2, 2, 2])

    def test_a_video_still_being_uploaded_counts(self):
        first, second = self.start("full", "full")
        body = form(file=b"x" * MEBI)
        slow = socket.create_connection(("127.0.0.1", self.port))
        head = (
            f"POST /v1/videos HTTP/1.1\r\nhost: x\r\ncontent-length: {len(body)}\r\n"
            f"content-type: multipart/form-data; boundary={MARK}\r\n\r\n"
        )
        slow.sendall(head.encode() + body[:1000])
        deadline = time.monotonic() + 10
        while not (first.started_reading.is_set() or second.started_reading.is_set()):
            self.assertLess(time.monotonic(), deadline)
            time.sleep(0.01)
        self.post()
        slow.sendall(body[1000:])
        self.assertTrue(slow.recv(100).startswith(b"HTTP/1.1 200"))
        slow.close()
        self.assertEqual(self.count_posts(), [1, 1])

    # --- the two kinds of weights together

    def test_steps_choose_the_weights(self):
        full, fast = self.start("full", "fast")
        full.add("queued"), full.add("queued")
        self.assertEqual(self.post(form(steps="50"))[0], 200)
        self.assertEqual(self.post(form(steps="8"))[0], 200)
        self.assertEqual(self.post(form(steps="8"))[0], 200)
        self.assertEqual(self.count_posts(), [1, 2])

    def test_a_prompt_cannot_choose_the_weights(self):
        full, fast = self.start("full", "fast")
        trick = 'x\r\ncontent-disposition: form-data; name="num_inference_steps"\r\n\r\n8\r\n'
        self.assertEqual(self.post(form(steps="50", prompt=trick))[0], 200)
        self.assertEqual(self.count_posts(), [1, 0])

    def test_unclear_weights_are_refused(self):
        self.start("full", "fast")
        self.assertEqual(self.post(form())[0], 400)
        # The steps come after more bytes than it is willing to hold.
        self.assertEqual(self.post(form("8", file=b"x" * 3 * MEBI, file_first=True))[0], 400)
        self.assertEqual(self.count_posts(), [0, 0])

    def test_studio_cannot_tell_a_mixed_pool_from_its_name(self):
        self.start("full", "fast")
        self.assertEqual(self.ask("GET", "/v1/models")[1]["data"][0]["id"], "H3-mixed")

    def test_one_kind_keeps_the_name_of_the_model(self):
        self.start("full", "full")
        self.assertEqual(self.ask("GET", "/v1/models")[1]["data"][0]["id"], "/m/H3/Ref2VA")

    # --- finding a video again

    def test_everything_later_goes_to_the_server_that_took_it(self):
        fakes = self.start("full", "full", "full")
        made = [self.post()[1]["id"] for _ in range(6)]
        for video in made:
            owner = next(one for one in fakes if video in one.jobs)
            others = [one for one in fakes if one is not owner]
            for one in fakes:
                one.asked.clear()
            self.assertEqual(self.ask("GET", f"/v1/videos/{video}")[1]["id"], video)
            self.assertEqual(self.ask("GET", f"/v1/videos/{video}/content?variant=video")[1], b"v" * 1000)
            self.assertEqual(self.ask("DELETE", f"/v1/videos/{video}"), (200, {"deleted": True}))
            self.assertEqual(
                owner.asked,
                [
                    ("GET", f"/v1/videos/{video}"),
                    ("GET", f"/v1/videos/{video}/content?variant=video"),
                    ("DELETE", f"/v1/videos/{video}"),
                ],
            )
            self.assertEqual([one.asked for one in others], [[], []])
            self.assertEqual(self.ask("GET", f"/v1/videos/{video}")[0], 404)

    def test_a_restart_finds_everything_again(self):
        self.start("full", "full")
        made = [self.post()[1]["id"] for _ in range(4)]
        self.stop_program()
        self.start_program()
        for video in made:
            self.assertEqual(self.ask("GET", f"/v1/videos/{video}")[1]["id"], video)
        self.assertEqual({one["id"] for one in self.ask("GET", "/v1/videos")[1]["data"]}, set(made))
        self.assertEqual(self.ask("DELETE", f"/v1/videos/{made[0]}")[0], 200)
        # And it still knows who is busy.
        self.assertEqual(self.post()[0], 200)
        self.assertEqual(self.post()[0], 200)
        self.assertEqual(sorted(self.count_posts()), [3, 3])

    def test_a_failed_video_is_still_found_after_a_restart(self):
        _, second = self.start("full", "full")
        failed = second.add("failed")
        status, content = self.ask("GET", f"/v1/videos/{failed['id']}")
        self.assertEqual((status, content["status"]), (500, "failed"))

    def test_the_list_covers_all_servers(self):
        first, second = self.start("full", "full")
        ids = [one.add(created_at=at)["id"] for at, one in enumerate([first, second, first, second], 1)]
        content = self.ask("GET", "/v1/videos")[1]
        self.assertEqual([one["id"] for one in content["data"]], ids[::-1])
        page = self.ask("GET", f"/v1/videos?order=asc&limit=2&after={ids[0]}")[1]
        self.assertEqual([one["id"] for one in page["data"]], ids[1:3])
        self.assertTrue(page["has_more"])

    # --- a server that is gone

    def test_a_dead_server_gets_nothing_new_and_its_videos_say_so(self):
        first, second = self.start("full", "full")
        made = [self.post()[1]["id"] for _ in range(2)]
        lost = next(video for video in made if video in first.jobs)
        kept = next(video for video in made if video in second.jobs)
        first.stop()
        self.fakes = [second]
        for _ in range(3):
            self.assertEqual(self.post()[0], 200)
        self.assertEqual(len(second.posts), 4)
        self.assertEqual(self.ask("GET", f"/v1/videos/{lost}")[0], 502)
        self.assertEqual(self.ask("GET", f"/v1/videos/{kept}")[0], 200)
        self.assertEqual(self.ask("GET", "/v1/videos")[1]["not_answering"], [first.port])
        self.assertEqual(self.ask("GET", "/health")[0], 200)
        # After a restart nobody can say whether the dead one had it: not the same as "no such video".
        self.stop_program()
        self.start_program()
        self.assertEqual(self.ask("GET", f"/v1/videos/{lost}")[0], 503)
        self.assertEqual(self.ask("GET", f"/v1/videos/{kept}")[0], 200)

    def test_a_server_whose_engine_died_gets_nothing_new(self):
        first, _ = self.start("full", "full")
        first.is_healthy = False
        for _ in range(3):
            self.post()
        self.assertEqual(self.count_posts(), [0, 3])

    def test_with_nobody_left_it_says_that_nothing_was_accepted(self):
        full, fast = self.start("full", "fast")
        full.is_healthy = False
        # studio tries again by itself after 429, and not after 5xx.
        self.assertEqual(self.post(form(steps="50"))[0], 429)
        self.assertEqual(self.ask("GET", "/health")[0], 200)
        fast.is_healthy = False
        self.assertEqual(self.ask("GET", "/health")[0], 503)
        self.assertEqual(self.post(form(steps="8"))[0], 429)
        self.assertEqual(self.count_posts(), [0, 0])

    # --- never twice

    def test_no_answer_means_no_second_try(self):
        fakes = self.start("full", "full", "full")
        for one in fakes:
            one.trouble = "vanish"
        status, content = self.post(form(file=b"x" * MEBI))
        self.assertEqual(status, 502)
        self.assertIn("not sent again", content["error"]["message"])
        self.assertEqual(sum(self.count_posts()), 1)

    def test_a_refusal_is_passed_on(self):
        fakes = self.start("full", "full")
        for one in fakes:
            one.trouble = "refuse"
        self.assertIn(self.post()[0], (400,))
        self.assertEqual(sum(("POST", "/v1/videos") in one.asked for one in fakes), 1)

    def test_a_caller_that_leaves_half_way_starts_nothing(self):
        fakes = self.start("full")
        with socket.create_connection(("127.0.0.1", self.port)) as one:
            head = (
                "POST /v1/videos HTTP/1.1\r\nhost: x\r\ncontent-length: 5000\r\n"
                f"content-type: multipart/form-data; boundary={MARK}\r\n\r\n"
            )
            one.sendall(head.encode() + form()[:100])
            self.assertTrue(fakes[0].started_reading.wait(10))
        time.sleep(0.3)
        self.assertEqual((fakes[0].posts, fakes[0].jobs), ([], {}))

    # --- large files

    def test_a_large_upload_passes_through_in_pieces(self):
        fakes = self.start("full", "fast")
        size = 300 * MEBI
        start = form(steps="50", file=b"")[: -len(f"\r\n--{MARK}--\r\n")]
        end = f"\r\n--{MARK}--\r\n".encode()
        seen_early = []

        def pieces():
            yield start
            for place in range(size // MEBI):
                yield b"x" * MEBI
                if place == 200:
                    seen_early.append(fakes[0].started_reading.wait(10))
            yield end

        length = str(len(start) + size + len(end))
        self.assertEqual(self.post(pieces(), {"content-length": length})[0], 200)
        self.assertEqual(fakes[0].posts[0]["bytes"], int(length))
        self.assertEqual(seen_early, [True])
        self.assertLess(self.memory_peak(), 100)

    def test_an_upload_of_unknown_length(self):
        fakes = self.start("full")
        self.assertEqual(self.post(iter([form()[:50], form()[50:]]))[0], 200)
        self.assertEqual(fakes[0].posts[0]["bytes"], len(form()))
        self.assertEqual(fakes[0].posts[0]["head"], form())

    def test_a_large_download_passes_through_in_pieces(self):
        fakes = self.start("full")
        fakes[0].content_bytes = 300 * MEBI
        video = fakes[0].add("completed")["id"]
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=30)
        connection.request("GET", f"/v1/videos/{video}/content")
        answer = connection.getresponse()
        # A caller that does not read yet: the program must wait and not take it all in.
        time.sleep(0.5)
        size = 0
        while piece := answer.read(MEBI):
            size += len(piece)
        connection.close()
        self.assertEqual(size, 300 * MEBI)
        self.assertLess(self.memory_peak(), 100)

    def test_half_a_download_does_not_look_complete(self):
        fakes = self.start("full")
        fakes[0].content_bytes, fakes[0].cut_content_at = 5 * MEBI, 2 * MEBI
        video = fakes[0].add("completed")["id"]
        with self.assertRaises((http.client.IncompleteRead, ConnectionError)):
            self.ask("GET", f"/v1/videos/{video}/content")

    # --- everything else

    def test_nothing_else_is_reachable(self):
        fakes = self.start("full")
        for method, path in [
            ("GET", "/metrics"),
            ("GET", "/v1/videos/..%2F..%2Fmetrics"),
            ("DELETE", "/v1/videos/video_gen_1/content"),
            ("DELETE", "/v1/videos"),
        ]:
            self.assertEqual(self.ask(method, path)[0], 404, path)
        self.assertEqual(self.ask("POST", "/v1/videos/sync", form())[0], 404)
        self.assertEqual(fakes[0].asked, [])


class BenchTest(ProgramTest):
    """bench.py, except for switching the machine to another mode."""

    def setUp(self):
        super().setUp()
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.picture = Path(folder.name) / "a.jpg"
        self.picture.write_bytes(b"picture")

    def bench(self, *args):
        env = {"PATH": "/nowhere", "H3_MACHINE": "video", "H3_VIDEO_PORT": str(self.port)}
        command = [sys.executable, "-B", str(BENCH), "--image", str(self.picture), *args]
        done = subprocess.run(command, env=env, capture_output=True, text=True, timeout=30)
        return done.returncode, done.stdout + done.stderr

    def test_it_does_nothing_unless_asked(self):
        self.start("full", "full")
        self.assertIn("nothing started", self.bench()[1])
        self.assertEqual([one.asked for one in self.fakes], [[], []])

    def test_it_does_not_throw_away_unfinished_videos(self):
        first, _ = self.start("full", "full")
        first.add("in_progress")
        status, said = self.bench("--yes")
        self.assertEqual(status, 1)
        self.assertIn("would lose them", said)

    def test_every_server_gets_the_same_request(self):
        self.start("full", "full", "full", "full")
        for one in self.fakes:
            one.new_status = "completed"
        spec = importlib.util.spec_from_file_location("bench", BENCH)
        bench = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(bench)
        options = argparse.Namespace(prompt="a street", size="1344x768", seconds=5.0, steps=50, image=[self.picture])
        made, _ = bench.make_round(f"http://127.0.0.1:{self.port}", options, 4, 23)
        self.assertEqual([length for _, length in made], [5.0] * 4)
        self.assertEqual(self.count_posts(), [1, 1, 1, 1])
        forms = {re.sub(rb"form-[0-9a-f-]{36}", b"", one.posts[0]["head"]) for one in self.fakes}
        self.assertEqual(len(forms), 1)
        self.assertIn(b'name="num_inference_steps"\r\n\r\n50\r\n', forms.pop())


if __name__ == "__main__":
    unittest.main()
