#!/usr/bin/env python3
"""One video port in front of several vLLM-Omni servers on the same machine.

    dispatch.py --port 8002 full:8011 full:8012 fast:8013

A new video goes to the server with the fewest unfinished ones. Everything after that (status,
content, delete) goes to the server that took it. A video is handed over at most once: when it is
not clear whether a server took it, the caller is told so and nothing is sent again.

The servers are the only record. What is remembered here only saves asking, so a restart loses
nothing. Uploads and downloads pass through in small pieces. Listens on 127.0.0.1 only.
Standard library only; Python 3.9 or later.
"""

import argparse
import http.client
import json
import re
import sys
import threading
import time
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, unquote, urlsplit

HOST = "127.0.0.1"
PIECE = 256 * 1024
# How much of a form may be held while looking for num_inference_steps, see Handler.peek_weights.
FORM_HEAD_MAX = 2 * 1024 * 1024
ANSWER_MAX = 64 * 1024 * 1024
# studio gives /health 10 seconds, and one look takes two of these.
LOOK_SECONDS = 3
# A server answers a new video once it has read the whole form.
HAND_OVER_SECONDS = 600
RELAY_SECONDS = 60
OWNERS_MAX = 10_000
UNFINISHED = ("queued", "in_progress")
# Named so that studio cannot tell the weights from it and leaves the choice to the owner.
MIXED_MODEL = "H3-mixed"
HOP_BY_HOP = {
    "connection",
    "expect",
    "host",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "proxy-connection",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
}
ID = re.compile(r"[\w.~:-]{1,200}", re.ASCII)
VIDEO_PATH = re.compile(r"/v1/videos/([^/]+)(/content)?")
FAILURES = (OSError, http.client.HTTPException)


class Server:
    def __init__(self, weights, port):
        self.weights = weights
        self.port = port

    def connect(self, timeout):
        connection = http.client.HTTPConnection(HOST, self.port, timeout=timeout)
        connection.connect()
        return connection

    def ask(self, path):
        """A small JSON answer: (status, content). Raises one of FAILURES when there is none."""
        connection = self.connect(LOOK_SECONDS)
        try:
            connection.request("GET", path)
            answer = connection.getresponse()
            return answer.status, parse(answer.read(ANSWER_MAX))
        finally:
            connection.close()

    def videos(self):
        """Every video it knows, or None when it cannot take or report videos now."""
        try:
            # The engine can be dead while its web server still answers, so look at health first.
            if self.ask("/health")[0] != 200:
                return None
            status, content = self.ask("/v1/videos")
        except FAILURES:
            return None
        data = content.get("data") if isinstance(content, dict) else None
        return data if status == 200 and isinstance(data, list) else None

    def knows(self, video):
        """True, False, or None when it cannot say."""
        try:
            status, content = self.ask("/v1/videos/" + quote(video, safe=""))
        except FAILURES:
            return None
        # A failed video comes with an error status, but it is still this server's.
        if isinstance(content, dict) and content.get("id") == video:
            return True
        return False if status == 404 else None


def parse(content):
    try:
        return json.loads(content)
    except ValueError:
        return None


def count_unfinished(videos):
    return sum(1 for one in videos if isinstance(one, dict) and one.get("status") in UNFINISHED)


class Pool:
    def __init__(self, servers):
        self.servers = servers
        self.is_mixed = len({one.weights for one in servers}) > 1
        self.choosing = threading.Lock()
        self.lock = threading.Lock()
        # Being handed over, so perhaps not in the server's own list yet.
        self.on_the_way = {one: 0 for one in servers}
        self.last_used = {one: 0.0 for one in servers}
        self.owners = OrderedDict()
        self.workers = ThreadPoolExecutor(max_workers=8 * len(servers))

    def look(self, servers=None):
        """What every server has, asked at the same time: [(server, videos or None)]."""
        servers = self.servers if servers is None else servers
        return list(zip(servers, self.workers.map(Server.videos, servers)))

    def take(self, weights):
        """Reserve the least busy server, or None. One at a time, so two requests cannot both see it
        as free. The caller must release() it."""
        with self.choosing:
            # Read before asking: whatever has left this count by now is in the server's list.
            with self.lock:
                on_the_way = dict(self.on_the_way)
            wanted = [one for one in self.servers if weights in (None, one.weights)]
            free = [
                (count_unfinished(videos) + on_the_way[one], self.last_used[one], one.port, one)
                for one, videos in self.look(wanted)
                if videos is not None
            ]
            if not free:
                return None
            server = min(free, key=lambda one: one[:3])[3]
            with self.lock:
                self.on_the_way[server] += 1
                self.last_used[server] = time.monotonic()
            return server

    def release(self, server):
        with self.lock:
            self.on_the_way[server] -= 1

    def remember(self, video, server):
        with self.lock:
            self.owners[video] = server
            self.owners.move_to_end(video)
            while len(self.owners) > OWNERS_MAX:
                self.owners.popitem(last=False)

    def forget(self, video):
        with self.lock:
            self.owners.pop(video, None)

    def find(self, video):
        """(server, []) when found, (None, []) when nobody has it, (None, ports) when those servers
        cannot say."""
        with self.lock:
            owner = self.owners.get(video)
        if owner:
            return owner, []
        answers = list(zip(self.servers, self.workers.map(lambda one: one.knows(video), self.servers)))
        for server, knows in answers:
            if knows:
                self.remember(video, server)
                return server, []
        return None, [server.port for server, knows in answers if knows is None]


def read_field(head, boundary, name):
    """A form field that is completely inside the first bytes of a form, or None."""
    for part in (b"\r\n" + head).split(b"\r\n--" + boundary)[1:-1]:
        headers, found, value = part.partition(b"\r\n\r\n")
        if found and re.search(rb'(?i)[;\s]name="?' + name + rb'"?\s*(;|\r\n|$)', headers):
            return value.decode("utf-8", "replace").strip()
    return None


class BadRequest(Exception):
    pass


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    disable_nagle_algorithm = True
    timeout = 120
    pool = None

    # --- answers

    def answer(self, status, content):
        body = json.dumps(content).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        if self.close_connection:
            self.send_header("connection", "close")
        self.end_headers()
        self.wfile.write(body)

    def refuse(self, status, message):
        self.answer(status, {"error": {"message": message, "type": "h3_dispatch", "code": status}})

    def log_request(self, code="-", size="-"):
        # studio asks for progress all the time; keep the log for what changes something or fails.
        if self.command != "GET" or int(code) >= 400:
            super().log_request(code, size)

    # --- requests

    def do_GET(self):
        url = urlsplit(self.path)
        if url.path == "/health":
            return self.report_health()
        if url.path == "/v1/models":
            return self.report_models()
        if url.path == "/v1/videos":
            return self.list_videos(parse_qs(url.query))
        return self.pass_on(url)

    def do_DELETE(self):
        self.pass_on(urlsplit(self.path))

    def do_POST(self):
        # Whatever happens to the upload, nothing after it on this connection can be trusted.
        self.close_connection = True
        url = urlsplit(self.path)
        try:
            pieces = self.read_body()
            if url.path != "/v1/videos":
                return self.refuse_unsent(404, "only POST /v1/videos is available here", pieces)
            weights, held = None, b""
            if self.pool.is_mixed:
                weights, held = self.peek_weights(pieces)
                if weights is None:
                    message = (
                        "full and fast H3 are both running: send num_inference_steps (8 for fast, "
                        "50 for full) before the files"
                    )
                    return self.refuse_unsent(400, message, pieces)
            server = self.pool.take(weights)
            if server is None:
                # 429 and not 503: studio sends it again by itself only when it knows for certain
                # that nobody took it.
                message = f"no {weights or 'video'} server can take work now; nothing was accepted"
                return self.refuse_unsent(429, message, pieces)
            try:
                self.hand_over(server, held, pieces)
            finally:
                self.pool.release(server)
        except BadRequest as problem:
            self.refuse(400, str(problem))

    def refuse_unsent(self, status, message, pieces):
        # Read the rest first: closing with unread bytes would reset the connection before the
        # caller sees the answer.
        for _ in pieces:
            pass
        self.refuse(status, message)

    # --- reading an upload

    def read_body(self):
        length = self.headers.get("content-length")
        coding = self.headers.get("transfer-encoding")
        if coding is not None:
            if coding.strip().lower() != "chunked" or length is not None:
                raise BadRequest("unsupported transfer-encoding")
            return self.read_chunked()
        if length is None or not re.fullmatch(r"[0-9]{1,15}", length):
            raise BadRequest("content-length is missing or wrong")
        return self.read_exactly(int(length))

    def read_exactly(self, left):
        while left:
            piece = self.rfile.read1(min(PIECE, left))
            if not piece:
                raise ConnectionError("the caller stopped in the middle of the upload")
            left -= len(piece)
            yield piece

    def read_chunked(self):
        while True:
            line = self.rfile.readline(1024)
            size = re.fullmatch(rb"([0-9a-fA-F]{1,12})\s*(;.*)?\r?\n", line, re.DOTALL)
            if not size:
                raise ConnectionError("the caller stopped in the middle of the upload")
            left = int(size.group(1), 16)
            if left == 0:
                while self.rfile.readline(65536).strip():
                    pass
                return
            yield from self.read_exactly(left)
            self.rfile.readline(8)

    def peek_weights(self, pieces):
        """Which weights the form asks for, and the bytes read to find out. Steps tell them apart:
        fast H3 only runs 8, full H3 never that few."""
        boundary = re.search(r'(?i)boundary="?([^";,]+)', self.headers.get("content-type") or "")
        held = b""
        if not boundary:
            return None, held
        mark = boundary.group(1).strip().encode("latin-1")
        while len(held) < FORM_HEAD_MAX:
            piece = next(pieces, None)
            if piece is None:
                break
            held += piece
            steps = read_field(held, mark, b"num_inference_steps")
            if steps is not None:
                if not re.fullmatch(r"[0-9]{1,4}", steps):
                    return None, held
                return "fast" if int(steps) == 8 else "full", held
        return None, held

    # --- handing a video over

    def hand_over(self, server, held, pieces):
        try:
            connection = server.connect(HAND_OVER_SECONDS)
        except OSError:
            message = f"server {server.port} just went away; nothing was accepted"
            return self.refuse_unsent(429, message, pieces)
        try:
            answered = self.send_form(connection, held, pieces)
            try:
                answer = connection.getresponse()
                body = answer.read(ANSWER_MAX)
            except FAILURES:
                message = (
                    f"server {server.port} went away while taking this video, so it may or may "
                    "not have been accepted; it was not sent again"
                )
                if not answered:
                    return self.refuse_unsent(502, message, pieces)
                return self.refuse(502, message)
            video = parse(body)
            video = video.get("id") if isinstance(video, dict) else None
            if 200 <= answer.status < 300 and isinstance(video, str):
                self.pool.remember(video, server)
                self.log_message("%s -> %s %d", video, server.weights, server.port)
            if not answered:
                for _ in pieces:
                    pass
            self.send_response(answer.status)
            self.send_header("content-type", answer.getheader("content-type", "application/json"))
            self.send_header("content-length", str(len(body)))
            self.send_header("connection", "close")
            self.end_headers()
            self.wfile.write(body)
        finally:
            # When the caller left half way, this also cuts the form short, so no video starts.
            connection.close()

    def send_form(self, connection, held, pieces):
        """False when the server stopped reading, for example because it refuses the request."""
        connection.putrequest("POST", self.path, skip_accept_encoding=True)
        for name, value in self.headers.items():
            if name.lower() not in HOP_BY_HOP:
                connection.putheader(name, value)
        is_chunked = self.headers.get("content-length") is None
        if is_chunked:
            connection.putheader("transfer-encoding", "chunked")

        def send(piece):
            connection.send(b"%x\r\n%s\r\n" % (len(piece), piece) if is_chunked else piece)

        try:
            connection.endheaders()
            if held:
                send(held)
        except OSError:
            return False
        for piece in pieces:
            try:
                send(piece)
            except OSError:
                return False
        if is_chunked:
            try:
                connection.send(b"0\r\n\r\n")
            except OSError:
                pass
        return True

    # --- everything about a video that was handed over

    def pass_on(self, url):
        found = VIDEO_PATH.fullmatch(url.path)
        video = unquote(found.group(1)) if found else ""
        if not ID.fullmatch(video) or (self.command == "DELETE" and found.group(2)):
            return self.refuse(404, "not available here")
        server, silent = self.pool.find(video)
        if server is None and silent:
            ports = ", ".join(map(str, silent))
            message = f"cannot tell where this video is: no answer from server {ports}"
            return self.refuse(503, message)
        if server is None:
            return self.refuse(404, "Video not found")
        path = f"/v1/videos/{quote(video, safe='')}{found.group(2) or ''}"
        self.relay(server, path + (f"?{url.query}" if url.query else ""), video)

    def relay(self, server, path, video):
        dropped = HOP_BY_HOP | {"content-length"}
        headers = {k: v for k, v in self.headers.items() if k.lower() not in dropped}
        try:
            connection = server.connect(RELAY_SECONDS)
        except OSError:
            return self.refuse(502, describe_silent(server))
        try:
            try:
                connection.request(self.command, path, headers=headers)
                answer = connection.getresponse()
            except FAILURES:
                return self.refuse(502, describe_silent(server))
            if self.command == "DELETE" and 200 <= answer.status < 300:
                self.pool.forget(video)
            self.stream(answer)
        finally:
            connection.close()

    def stream(self, answer):
        length = answer.getheader("content-length")
        has_body = answer.status not in (204, 304)
        self.send_response_only(answer.status)
        for name, value in answer.getheaders():
            if name.lower() not in HOP_BY_HOP:
                self.send_header(name, value)
        if length is None and has_body:
            self.send_header("transfer-encoding", "chunked")
        self.end_headers()
        self.log_request(answer.status)
        sent = 0
        while has_body:
            try:
                piece = answer.read(PIECE)
            except FAILURES:
                piece = b""
                sent = -1
            if not piece:
                break
            self.wfile.write(piece if length is not None else b"%x\r\n%s\r\n" % (len(piece), piece))
            sent += len(piece)
        if sent < 0 or (has_body and length is not None and sent != int(length)):
            # Cut the connection, so the caller cannot take half a file for a whole one.
            self.log_message("the server stopped in the middle of %s", self.path)
            self.close_connection = True
        elif length is None and has_body:
            self.wfile.write(b"0\r\n\r\n")

    # --- about all servers

    def report_health(self):
        seen = self.pool.look()
        is_ready = any(videos is not None for _, videos in seen)
        servers = [
            {
                "port": one.port,
                "weights": one.weights,
                "unfinished": None if videos is None else count_unfinished(videos),
            }
            for one, videos in seen
        ]
        status = "healthy" if is_ready else "unhealthy"
        self.answer(200 if is_ready else 503, {"status": status, "servers": servers})

    def report_models(self):
        if self.pool.is_mixed:
            model = {"id": MIXED_MODEL, "object": "model", "owned_by": "h3-dispatch"}
            return self.answer(200, {"object": "list", "data": [model]})
        for server in self.pool.servers:
            try:
                status, content = server.ask("/v1/models")
            except FAILURES:
                continue
            if status == 200 and content is not None:
                return self.answer(200, content)
        return self.refuse(503, "no server is answering")

    def list_videos(self, query):
        order = query.get("order", ["desc"])[-1]
        limit = query.get("limit", [None])[-1]
        if order not in ("asc", "desc") or not (limit is None or re.fullmatch(r"\d{1,3}", limit)):
            return self.refuse(400, "order is asc or desc, limit is a number up to 999")
        seen = self.pool.look()
        if all(videos is None for _, videos in seen):
            return self.refuse(503, "no server is answering")
        found = [one for _, videos in seen for one in videos or [] if isinstance(one, dict)]
        found.sort(key=lambda one: one.get("created_at") or 0, reverse=order == "desc")
        after = query.get("after", [None])[-1]
        if after is not None:
            places = [place for place, one in enumerate(found) if one.get("id") == after]
            found = found[places[0] + 1 :] if places else []
        page = found if limit is None else found[: int(limit)]
        content = {
            "object": "list",
            "data": page,
            "first_id": page[0].get("id") if page else None,
            "last_id": page[-1].get("id") if page else None,
            "has_more": len(page) < len(found),
        }
        silent = [one.port for one, videos in seen if videos is None]
        if silent:
            # Their videos are missing from the list, not gone.
            content["not_answering"] = silent
        self.answer(200, content)


def describe_silent(server):
    return (
        f"the server that took this video ({server.port}) is not answering; if it has stopped, "
        "the video is gone. It was not sent to another one"
    )


class Listener(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 128

    def handle_error(self, request, client_address):
        problem = sys.exc_info()[1]
        if isinstance(problem, OSError):
            print(f"connection ended: {problem}", file=sys.stderr, flush=True)
        else:
            super().handle_error(request, client_address)


def read_server(text):
    found = re.fullmatch(r"(full|fast):([0-9]{4,5})", text)
    if not found:
        raise argparse.ArgumentTypeError("write full:PORT or fast:PORT")
    return Server(found.group(1), int(found.group(2)))


def main():
    parser = argparse.ArgumentParser(description="One video port in front of several H3 servers.")
    parser.add_argument("--port", type=int, default=8002)
    parser.add_argument("servers", nargs="+", type=read_server, metavar="full:PORT|fast:PORT")
    options = parser.parse_args()
    ports = [options.port] + [one.port for one in options.servers]
    if len(set(ports)) != len(ports):
        parser.error("every port must be different")
    Handler.pool = Pool(options.servers)
    listener = Listener((HOST, options.port), Handler)
    print(f"listening on {HOST}:{options.port}", flush=True)
    listener.serve_forever()


if __name__ == "__main__":
    main()
