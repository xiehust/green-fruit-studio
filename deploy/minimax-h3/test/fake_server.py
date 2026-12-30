"""Stands in for one vLLM-Omni video server: the same routes and answers, no model."""

import json
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MEBI = 1024 * 1024


class FakeServer:
    def __init__(self, model="/m/H3/Ref2VA", port=0):
        self.model = model
        self.jobs = {}
        self.posts = []
        self.asked = []
        self.is_healthy = True
        # The state a new video starts in.
        self.new_status = "queued"
        # What to do with the next videos: None, "refuse" (400 before reading), "vanish" (read the
        # form, then close without a word).
        self.trouble = None
        self.content_bytes = 1000
        self.cut_content_at = None
        # Set once the first bytes of a form have arrived.
        self.started_reading = threading.Event()
        owner = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"
            disable_nagle_algorithm = True

            def log_message(self, *_):
                pass

            def answer(self, status, content):
                body = json.dumps(content).encode()
                self.send_response(status)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self):
                owner.asked.append(("GET", self.path))
                path = self.path.split("?")[0]
                if path == "/health":
                    return self.answer(200 if owner.is_healthy else 503, {})
                if path == "/v1/models":
                    return self.answer(200, {"object": "list", "data": [{"id": owner.model}]})
                if path == "/v1/videos":
                    return self.answer(200, {"object": "list", "data": list(owner.jobs.values())})
                job = owner.jobs.get(path.split("/")[3])
                if not job:
                    return self.answer(404, {"detail": "Video not found"})
                if path.endswith("/content"):
                    return self.send_content()
                return self.answer(500 if job["status"] == "failed" else 200, job)

            def send_content(self):
                self.send_response(200)
                self.send_header("content-type", "video/mp4")
                self.send_header("content-length", str(owner.content_bytes))
                self.end_headers()
                left = owner.content_bytes if owner.cut_content_at is None else owner.cut_content_at
                while left:
                    size = min(left, MEBI)
                    self.wfile.write(b"v" * size)
                    left -= size
                if owner.cut_content_at is not None:
                    self.close_connection = True

            def do_DELETE(self):
                owner.asked.append(("DELETE", self.path))
                job = owner.jobs.pop(self.path.split("/")[3], None)
                self.answer(200 if job else 404, {"deleted": bool(job)})

            def do_POST(self):
                owner.asked.append(("POST", self.path))
                if owner.trouble == "refuse":
                    self.close_connection = True
                    return self.answer(400, {"detail": "no"})
                size, head, tail = 0, b"", b""
                for piece in self.pieces():
                    owner.started_reading.set()
                    size += len(piece)
                    head = (head + piece)[:MEBI] if len(head) < MEBI else head
                    tail = (tail + piece)[-100:]
                if not tail.endswith(b"--\r\n"):
                    self.close_connection = True
                    return self.answer(400, {"detail": "the form is cut off"})
                owner.posts.append({"bytes": size, "head": head, "headers": dict(self.headers)})
                if owner.trouble == "vanish":
                    self.close_connection = True
                    return None
                return self.answer(200, owner.add(owner.new_status))

            def pieces(self):
                if self.headers.get("transfer-encoding") == "chunked":
                    while True:
                        left = int(self.rfile.readline(), 16)
                        if left:
                            yield self.rfile.read(left)
                        self.rfile.readline()
                        if not left:
                            return
                left = int(self.headers["content-length"])
                while left:
                    piece = self.rfile.read1(min(left, MEBI))
                    if not piece:
                        return
                    left -= len(piece)
                    yield piece

        class Listener(ThreadingHTTPServer):
            daemon_threads = True

            def handle_error(self, *_):
                pass

        self.listener = Listener(("127.0.0.1", port), Handler)
        self.port = self.listener.server_address[1]
        threading.Thread(target=self.listener.serve_forever, args=(0.02,), daemon=True).start()

    def add(self, status="queued", created_at=None):
        job = {"id": f"video_gen_{uuid.uuid4().hex}", "object": "video", "status": status}
        job["created_at"] = int(time.time()) if created_at is None else created_at
        self.jobs[job["id"]] = job
        return job

    def stop(self):
        self.listener.shutdown()
        self.listener.server_close()
