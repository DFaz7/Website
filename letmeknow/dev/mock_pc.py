"""Test PCs for Let Me Know: PROTOCOL.md with fake data, plus the site itself, so the app can be clicked through.

    python letmeknow/dev/mock_pc.py            # site on http://localhost:8765/letmeknow/, PCs on 8791-8801
    python letmeknow/dev/mock_pc.py --port 8765 --quiet

Each fake PC prints its pairing code. In the app: Add a PC, Type code instead, address http://localhost:8791 (or
8792 to 8801) and the code. GET /dev/code on a PC (no Origin header) answers its current code and QR text.
Nothing is written to disk; pushes are printed, not sent (the alert key is a throwaway made at start).

Test hooks, all without an Origin header so the app itself can't call them (they are for dev/controls.mjs and
dev/shots.mjs): GET /dev/fill?n=10 (that many other phones paired), /dev/log (every call the PCs got, newest last; ?clear=1 empties it), /dev/reset (every PC back to
its start: no paired devices, a new code, answering), /dev/legacy?on=1 (answer as a 1.1 PC), /dev/down?on=1,
/dev/dropPair?on=1 (this PC's pairing gets no answer while /v1/hello does), /dev/quefix?scene=...,
/dev/hide?task=t1&on=1 (a task disappears from /v1/status), /dev/answer?mode=busy|refused|server (answers
fail that way; mode= for normal), /dev/swbump?on=1 (the site's sw.js changes, so an open
app is offered an update), /dev/own?on=1 (every request counts as one from the owner's own device: see below)

Protocol 1.3 (PROTOCOL.md, The owner's apps): every fake PC answers hello with "network":1, takes own pairings, and
serves /v1/network (every fake PC that isn't off, as the owner's PCs), /v1/network/forget and the two key endpoints.
The real apps decide "own" from Tailscale; here nothing is own unless --own is given or /dev/own?on=1 is set, so
the phone adds apps by itself only when asked to (the controls walk runs without it).
"""
from __future__ import annotations

import argparse
import base64
import datetime as dt
import functools
import hashlib
import hmac
import http.server
import json
import os
import re
import secrets
import socket
import threading
import time

ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
LOCK = threading.Lock()
QUIET = False
ANSWER_WORDS = {"skip": "Skipped", "do_it": "Sign Me Up is waiting for you at the PC", "retry": "Trying again"}
# What an SMU PC answers when it can't take an answer (/dev/answer?mode=...): status, error, message.
ANSWER_FAILS = {
    "busy": (503, "busy", "Sign Me Up is still on it. Look on the PC to see what happened."),
    "refused": (409, "refused", "That answer doesn't fit what Sign Me Up is asking now."),
    "server": (500, "server", "Sign Me Up couldn't take the answer. Answer it on the PC."),
}
ANSWERED_PAUSE = 30  # s a fake wait stays answered before it asks again


def log(*a) -> None:
    if not QUIET:
        print(*a, flush=True)


def b64url(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


KEY_PEMS: dict[str, str] = {}  # public key -> its throwaway private key (PKCS#8 PEM), for /v1/network/key/pem
KEY_MADE: dict[str, str] = {}  # public key -> when it was made (ISO 8601), for /v1/network/key


def vapid_public_key() -> str:
    """A real P-256 public point when `cryptography` is there (so subscribe() accepts it), else 65 random bytes (and
    then no PEM: the key endpoints answer 404 "no key")."""
    try:
        from cryptography.hazmat.primitives import serialization
        from cryptography.hazmat.primitives.asymmetric import ec
        priv = ec.generate_private_key(ec.SECP256R1())
        pub = b64url(priv.public_key().public_bytes(serialization.Encoding.X962,
                                                    serialization.PublicFormat.UncompressedPoint))
        KEY_PEMS[pub] = priv.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                           serialization.NoEncryption()).decode()
    except ImportError:
        pub = b64url(b"\x04" + secrets.token_bytes(64))
    KEY_MADE[pub] = now_iso()
    return pub


def now_iso(t: float | None = None) -> str:
    return dt.datetime.fromtimestamp(t or time.time()).astimezone().isoformat(timespec="seconds")


VAPID = vapid_public_key()
ALL: list["FakePC"] = []  # every fake PC, for /dev/reset
CALLS: list[dict] = []  # calls the PCs got (GET /dev/log)
SW_BUMP = False  # /dev/swbump: sw.js is served with one more line, which makes browsers install it as a new version
LEGACY = False  # --legacy: answer as a 1.1 PC (no alert key, identity or watch in /v1/status, no 409 "key", no 1.3)
OWN = False  # every request counts as the owner's own device (/dev/own, --own); the start value is OWN_START
OWN_START = False
PHONE_ID = re.compile(r"^[0-9a-f]{16}\Z")
FORGOTTEN_MAX = 50


def key_id(public_key: str) -> str:
    """PROTOCOL.md 1.2: the first 16 hex characters of sha256 over the 65 raw public-key bytes."""
    raw = base64.urlsafe_b64decode(public_key + "=" * (-len(public_key) % 4))
    return hashlib.sha256(raw).hexdigest()[:16]


def new_code() -> str:
    s = "".join(secrets.choice(ALPHABET) for _ in range(8))
    return f"{s[:4]}-{s[4:]}"


def norm_code(text: str) -> str:
    s = str(text or "").upper().replace("-", "").replace(" ", "").replace("O", "0").replace("I", "1").replace("L", "1")
    return f"{s[:4]}-{s[4:]}" if len(s) == 8 else ""


QUEFIX_SCENES = ("in-order-60", "out-1", "out-many", "near", "unsure", "bars", "one", "cap", "long-names",
                 "manual-old")


def quefix_scene(scene: str) -> dict:
    """A QueFix view for one look of the list (GET /dev/quefix?scene=...): how many windows, which are out of order,
    near the front, not sure or progress bars, and how old the scan is. Positions rise with rank, as TabGod sends
    them; unsure rows come after the sure ones (TabGod's own order: an unconfirmed reading never leads)."""
    n = {"in-order-60": 60, "one": 1, "cap": 100, "long-names": 12}.get(scene, 24)
    long_names = ["Alexandra-Catherine Montgomery-Smythe (14)", "Christopher Wolfeschlegel (3)",
                  "Profile with a really very long name indeed", "Maximilian (102)"]
    rows = []
    for i in range(n):
        rank = i + 1
        if scene == "long-names" and i < len(long_names):
            name = long_names[i]
        else:
            name = ["Milo (10)", "3", "Ava (7)", "", "12", "Jo (5)"][i] if i < 6 else str(20 + i)
        bar = scene == "bars" and i % 3 == 1
        queue = (120 if scene == "near" else 842 if scene != "manual-old" else 1204) + i * (95 if scene == "near" else 311)
        pct = max(5, 97 - i * 4)
        position = f"{pct}%" if bar else f"{queue:,}"
        near = pct > 90 if bar else queue < 1000
        rows.append({"rank": rank, "name": name, "position": position, "bar": bar, "sure": True, "near": near,
                     "desktop": 1 + i % 3})
    if scene == "unsure":
        # three readings the engine isn't sure of, one of them unreadable ("?"): TabGod lists them last
        for r, pos in zip(rows[1:4], ["1,153", "?", "2,397"]):
            r.update(sure=False, near=False, position=pos)
        rows = [r for r in rows if r["sure"]] + [r for r in rows if not r["sure"]]
    pairs = {"out-1": [{"first": "7", "then": "3"}],
             "out-many": [{"first": "7", "then": "3"}, {"first": "12", "then": "Jo (5)"}, {"first": "24", "then": "22"},
                          {"first": "31", "then": "27"}, {"first": "40", "then": "33"}]}.get(scene, [])
    out_count = {"out-1": 1, "out-many": 8}.get(scene, 0)
    age = 260 if scene == "manual-old" else 4
    return {"live": scene != "manual-old", "scanned_at": now_iso(time.time() - age),
            "windows": 120 if scene == "cap" else n,
            "desktops": 1 if n == 1 else 3, "near_count": sum(r["near"] for r in rows), "in_order": out_count == 0,
            "out_of_order_count": out_count, "out_of_order": pairs, "rows": rows}


class FakePC:
    def __init__(self, name: str, app: str, port: int, tasks: list[dict], busy: bool, down: bool = False,
                 revoked: bool = False, quefix: str = "", vapid: str | None = None, mute: bool = False):
        self.name, self.app, self.port, self.busy = name, app, port, busy
        self.vapid = VAPID if vapid is None else vapid  # this PC's alert key; another one shows the key warning
        self.quefix = quefix  # TabGod only: "live" (out of order), "scan" (in order, a manual scan) or "" (none)
        self.down = down  # pairs, then never answers /v1/status: the phone shows "Can't reach"
        self.revoked = revoked  # pairs, then refuses the token: the phone shows "Not paired"
        self.hidden: set[str] = set()  # task ids left out of /v1/status (/dev/hide)
        self.answer_mode = ""  # /dev/answer
        self.mute = mute  # never answers anything (a PC that is off): a refused connection takes seconds on Windows
        self.drop_pair = False  # /v1/pair gets no answer while /v1/hello does (/dev/dropPair)
        self.initial = (down, revoked, quefix)
        self.id = hashlib.sha256(name.encode()).hexdigest()[:16]  # one id per PC, shared by SMU and TabGod
        self.tasks = tasks
        self.start = time.time()
        self.devices: dict[str, dict] = {}  # device id -> {name, hash, push, paired_at, last_seen, phone, via}
        self.forgotten: list[str] = []  # 1.3: phone ids removed on the owner's PCs (newest last, at most 50)
        self.code, self.code_until, self.code_tries = new_code(), time.time() + 600, 0
        self.pair_times: list[float] = []
        self.last_push: dict[str, float] = {}
        self.was_needed: dict[str, bool] = {}
        # Answers from the phone: task id -> its open question's id, the questions answered (id -> answer), and
        # when each task was last answered (its wait then stops for ANSWERED_PAUSE s, then a new question opens)
        self.question: dict[str, str] = {}
        self.answered: dict[str, str] = {}
        self.answered_at: dict[str, float] = {}

    def url(self) -> str:
        return f"http://localhost:{self.port}"

    def reset(self) -> None:
        """Back to the start: nobody paired, a new code, no answers given, as the PC was when the script began."""
        self.down, self.revoked, self.quefix = self.initial
        self.drop_pair = False
        self.answer_mode = ""
        self.hidden = set()
        self.start = time.time()
        self.devices = {}
        self.forgotten = []
        self.code, self.code_until, self.code_tries = new_code(), time.time() + 600, 0
        self.pair_times, self.last_push, self.was_needed = [], {}, {}
        self.question, self.answered, self.answered_at = {}, {}, {}

    def host(self) -> str:
        """The first label of this PC's name as MagicDNS would give it: "Office PC" -> "office-pc"."""
        return re.sub(r"[^a-z0-9]+", "-", self.name.lower()).strip("-")

    def forget(self, phone: str) -> int:
        """POST /v1/network/forget: every device with that phone id goes, and the id is kept (50 at most)."""
        gone = [i for i, d in self.devices.items() if d.get("phone") == phone]
        for i in gone:
            log(f"[{self.name} {self.app}] removed {self.devices.pop(i)['name']} (forgotten)")
        self.forgotten = [p for p in self.forgotten if p != phone] + [phone]
        del self.forgotten[:-FORGOTTEN_MAX]
        return len(gone)

    def qr_text(self) -> str:
        return json.dumps({"lmk": 1, "app": self.app, "url": self.url(), "pc": self.id, "name": self.name,
                           "code": self.code}, separators=(",", ":"))

    def fresh_code(self) -> None:
        self.code, self.code_until, self.code_tries = new_code(), time.time() + 600, 0
        log(f"[{self.name} {self.app} :{self.port}] pairing code {self.code}")

    def status(self) -> dict:
        """Fake progress: a running task gains a person every minute; a task with "asks" needs the owner while it
        runs."""
        el = time.time() - self.start
        out = []
        for t in self.tasks:
            if t["id"] in self.hidden:
                continue
            done, left = t["done"], t["left"]
            running = self.busy and t.get("run", False)
            if running:
                step = min(left, int(el // 60))
                done, left = done + step, left - step
                running = left > 0
            why = ""
            if t.get("asks") and running and time.time() - self.answered_at.get(t["id"], 0) > ANSWERED_PAUSE:
                why = t["asks"]
            if why and t.get("answers"):
                self.question.setdefault(t["id"], "q_" + secrets.token_hex(6))
            else:
                self.question.pop(t["id"], None)
            per = t.get("per")
            eta = None if per is None or not left else int(per * left - (el % 60 if running else 0))
            out.append({"id": t["id"], "name": t["name"], "done": done, "failed": t["failed"], "left": left,
                        "running": running, "needs_you": bool(why), "needs_you_reason": why or None,
                        "learned": per is not None, "per_person_seconds": per, "gap_seconds": t.get("gap"),
                        "eta_seconds": eta, "eta_at": now_iso(time.time() + eta) if eta is not None else None})
            if t.get("detail"):
                out[-1]["detail"] = self.detail(t["detail"])
                if t["id"] in self.question:
                    out[-1]["detail"]["question"] = {"id": self.question[t["id"]], "answers": t["answers"]}
            self.maybe_push(t["id"], t["name"], bool(why), why)
        st = {"app": self.app, "protocol": 1,
              "device": {"name": self.name, "id": self.id, "active": any(x["running"] for x in out)},
              "tasks": out}
        if self.app == "tabgod" and self.quefix:
            st["quefix"] = self.quefix_view()
        if not LEGACY:
            st["vapid_public_key"] = self.vapid
            st["identity"] = self.identity()
            st["watch"] = "watching" if st["device"]["active"] else "ready"
        return st

    def identity(self) -> dict | None:
        """PROTOCOL.md 1.2: this PC's alert identity. `others`: other paired devices that hold a subscription."""
        if not self.vapid:
            return None
        return {"key_id": key_id(self.vapid), "share": False, "managed": False,
                "others": max(0, sum(1 for d in self.devices.values() if d["push"]) - 1)}

    def quefix_view(self) -> dict:
        """TabGod's QueFix (PROTOCOL.md): 24 windows on 3 desktops by queue position; "live" has two out of order and
        two near the front, "scan" one near the front. Any other value is one of the QUEFIX_SCENES below."""
        if self.quefix in QUEFIX_SCENES:
            return quefix_scene(self.quefix)
        live = self.quefix == "live"
        names = ["Milo (10)", "3", "Ava (7)", "", "12", "Jo (5)"]
        rows = []
        for i in range(24):
            name = names[i] if i < len(names) else str(20 + i)
            bar = i >= 20
            pct, queue = 60 + (i - 20) * 11, (842 if live else 1204) + i * 311
            near = pct > 90 if bar else queue < 1000  # near the front: above 90 % or under 1,000 in the queue
            rows.append({"rank": i + 1, "name": name, "position": f"{pct}%" if bar else f"{queue:,}", "bar": bar,
                         "sure": i not in (4, 9), "near": near, "desktop": None if i == 7 else 1 + i % 3})
        return {"live": live, "scanned_at": now_iso(time.time() - (3 if live else 95)), "windows": 24, "desktops": 3,
                "near_count": sum(r["near"] for r in rows), "in_order": not live, "out_of_order_count": 2 if live else 0,
                "out_of_order": [{"first": "7", "then": "3"}, {"first": "12", "then": "Jo (5)"}] if live else [],
                "rows": rows}

    def detail(self, d: dict) -> dict:
        """A task's detail (PROTOCOL.md), with "since" and each problem's time given as seconds before start."""
        out = {k: v for k, v in d.items() if k in ("kind", "step", "page", "what_to_do")}
        if "since_ago" in d:
            out["since"] = now_iso(self.start - d["since_ago"])
        # "at": None is what SMU sends today (PROTOCOL.md says an ISO time)
        out["recent"] = [{"at": None if "ago" not in r else now_iso(self.start - r["ago"]),
                          "result": r.get("result", "failed"), "reason": r["reason"]}
                         for r in d.get("recent", [])]
        return out

    def answer(self, body: dict) -> tuple[int, dict]:
        """POST /v1/answer (PROTOCOL.md, Answers): once per question, only while it is open, only its answers."""
        qid, ans = body.get("question"), body.get("answer")
        if not isinstance(qid, str) or not isinstance(ans, str):
            return 400, {"error": "bad request", "message": "The phone sent something Sign Me Up can't read."}
        if self.answer_mode in ANSWER_FAILS:
            status, error, message = ANSWER_FAILS[self.answer_mode]
            return status, {"error": error, "message": message}
        if ans not in ANSWER_WORDS:
            return 422, {"error": "answer", "message": "Sign Me Up doesn't know that answer."}
        if qid in self.answered:
            return 409, {"error": "answered", "message": f"That was answered already: {ANSWER_WORDS[self.answered[qid]]}."}
        tid = next((k for k, v in self.question.items() if v == qid), None)
        if tid is None:
            return 409, {"error": "stale", "message": "That question is over: Sign Me Up isn't waiting on it any more."}
        if ans not in next(t["answers"] for t in self.tasks if t["id"] == tid):
            return 422, {"error": "answer", "message": "Sign Me Up can't do that for this question. Answer it on the PC."}
        self.answered[qid] = ans
        self.question.pop(tid)
        self.answered_at[tid] = time.time()
        log(f"[{self.name} {self.app}] answer {ans} to {qid}")
        return 200, {"ok": True, "answer": ans, "message": ANSWER_WORDS[ans]}

    def maybe_push(self, tid: str, tname: str, needed: bool, why: str) -> None:
        was = self.was_needed.get(tid, False)
        self.was_needed[tid] = needed
        if not needed or was:
            return
        if time.time() - self.last_push.get(tid, 0) < 60:
            return
        self.last_push[tid] = time.time()
        payload = {"v": 1, "app": self.app, "kind": "needs_you", "pc": self.id, "pc_name": self.name, "task": tid,
                   "task_name": tname, "title": f"{self.name} needs you", "body": f"{tname}: {why}", "at": now_iso()}
        if tid in self.question:
            payload["question"] = self.question[tid]
            payload["answers"] = next(t["answers"] for t in self.tasks if t["id"] == tid)
        for d in self.devices.values():
            if d["push"]:
                log(f"[{self.name} {self.app}] push to {d['name']}: {json.dumps(payload)}")


def set_legacy(on: bool) -> None:
    global LEGACY
    LEGACY = on


def set_own(on: bool) -> None:
    global OWN
    OWN = on


APP_ORDER = {"smu": 0, "tabgod": 1, "anyphone": 2}


def network_list() -> list[dict]:
    """GET /v1/network (PROTOCOL.md 1.3): every fake PC that answers (a PC that is off is left out), by host, then
    SMU, TabGod, AnyPhone. The address is the one its QR code gives."""
    apps = [{"app": x.app, "url": x.url(), "host": x.host()} for x in ALL if not x.mute]
    apps.sort(key=lambda a: (a["host"], APP_ORDER.get(a["app"], 9), a["url"]))
    return apps


class Server(http.server.ThreadingHTTPServer):
    """A longer queue of waiting connections: a page that loads a dozen files at once got "connection refused" from the
    default queue of 5 on Windows."""
    request_queue_size = 128
    daemon_threads = True


class Server6(Server):
    """The same on ::1: Windows tries it first for "localhost", and a refused or silent ::1 cost every new connection
    seconds on a busy PC."""
    address_family = socket.AF_INET6


def set_sw_bump(on: bool) -> None:
    global SW_BUMP
    SW_BUMP = on


def make_handler(pc: FakePC, origins: set[str]):
    class H(http.server.BaseHTTPRequestHandler):
        server_version, sys_version = "LMK-mock", ""

        def log_message(self, *_a) -> None:
            pass

        def origin_ok(self) -> tuple[bool, str]:
            o = self.headers.get("Origin")
            return (o is None or o in origins), (o or "")

        def send(self, code: int, data: dict | None = None) -> None:
            rec = getattr(self, "rec", None)
            if rec:
                CALLS.append({**rec, "status": code})
                del CALLS[:-2000]
                self.rec = None
            body = b"" if data is None else json.dumps(data).encode()
            self.send_response(code)
            ok, o = self.origin_ok()
            if ok and o:
                self.send_header("Access-Control-Allow-Origin", o)
                self.send_header("Vary", "Origin")
            if self.command == "OPTIONS":
                self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE")
                self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
                self.send_header("Access-Control-Max-Age", "600")
            self.send_header("Cache-Control", "no-store")
            if data is not None:
                self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def body(self) -> dict | None:
            try:
                n = int(self.headers.get("Content-Length") or 0)
                if not 0 <= n <= 16384:
                    return None
                v = json.loads(self.rfile.read(n) or b"{}") if n else {}
                return v if isinstance(v, dict) else None
            except (ValueError, OSError):
                return None

        def me(self) -> str | None:
            auth = self.headers.get("Authorization") or ""
            if not auth.startswith("Bearer ") or pc.revoked:
                return None
            h = hashlib.sha256(auth[7:].encode()).hexdigest()
            for did, d in pc.devices.items():
                if hmac.compare_digest(d["hash"], h):
                    d["last_seen"] = now_iso()
                    return did
            return None

        def do_OPTIONS(self) -> None:
            ok, _ = self.origin_ok()
            self.send(204 if ok else 403)

        def do_GET(self) -> None:
            self.route("GET")

        def do_POST(self) -> None:
            self.route("POST")

        def do_PUT(self) -> None:
            self.route("PUT")

        def do_DELETE(self) -> None:
            self.route("DELETE")

        def route(self, method: str) -> None:
            ok, _ = self.origin_ok()
            body = self.body() if method in ("POST", "PUT") else {}
            if not ok:
                return self.send(403, {"error": "origin"})
            if body is None:
                return self.send(400, {"error": "bad request"})
            path = self.path.split("?")[0]
            with LOCK:
                self.rec = None
                if pc.mute and not path.startswith("/dev/"):
                    self.close_connection = True
                    return None
                if path.startswith("/v1/") and self.headers.get("Origin"):
                    self.rec = {"port": pc.port, "method": method, "path": path, "body": body or None,
                                "auth": bool(self.headers.get("Authorization"))}
                if method == "GET" and path == "/dev/log" and not self.headers.get("Origin"):
                    out = list(CALLS)
                    if "clear=1" in self.path:
                        CALLS.clear()
                    return self.send(200, {"calls": out})
                if method == "GET" and path == "/dev/reset" and not self.headers.get("Origin"):
                    CALLS.clear()
                    for x in ALL:
                        x.reset()
                    set_legacy(False)
                    set_sw_bump(False)
                    set_own(OWN_START)
                    return self.send(200, {"ok": True})
                if method == "GET" and path == "/dev/own" and not self.headers.get("Origin"):
                    set_own(self.path.endswith("on=1"))
                    return self.send(200, {"own": OWN})
                if method == "GET" and path == "/dev/hide" and not self.headers.get("Origin"):
                    tid = self.path.partition("task=")[2].split("&")[0]
                    (pc.hidden.add if self.path.endswith("on=1") else pc.hidden.discard)(tid)
                    return self.send(200, {"hidden": sorted(pc.hidden)})
                if method == "GET" and path == "/dev/fill" and not self.headers.get("Origin"):
                    for i in range(int(self.path.partition("n=")[2] or 0)):  # other phones already paired
                        pc.devices[f"d_fill{i}"] = {"name": f"Phone {i}", "hash": secrets.token_hex(32), "push": None,
                                                    "paired_at": now_iso(), "last_seen": now_iso()}
                    return self.send(200, {"devices": len(pc.devices)})
                if method == "GET" and path == "/dev/answer" and not self.headers.get("Origin"):
                    pc.answer_mode = self.path.partition("mode=")[2]
                    return self.send(200, {"answer_mode": pc.answer_mode})
                if method == "GET" and path == "/dev/swbump" and not self.headers.get("Origin"):
                    set_sw_bump(self.path.endswith("on=1"))
                    return self.send(200, {"swbump": SW_BUMP})
                if method == "GET" and path == "/dev/legacy" and not self.headers.get("Origin"):
                    set_legacy(self.path.endswith("on=1"))
                    return self.send(200, {"legacy": LEGACY})
                if method == "GET" and path == "/dev/dropPair" and not self.headers.get("Origin"):
                    pc.drop_pair = self.path.endswith("on=1")
                    return self.send(200, {"dropPair": pc.drop_pair})
                if method == "GET" and path == "/v1/hello":
                    return self.send(200, {"app": pc.app, "protocol": 1, "version": "mock",
                                           **({} if LEGACY else {"network": 1})})
                # 1.3, PC to PC: no token, never from a page (any Origin), only from the owner's own devices
                if path in ("/v1/network/forget", "/v1/network/key", "/v1/network/key/pem") and not LEGACY:
                    return self.pc_to_pc(method, path, body)
                if method == "GET" and path == "/dev/code" and not self.headers.get("Origin"):
                    return self.send(200, {"code": pc.code, "qr": pc.qr_text(), "vapid": pc.vapid})
                # Test hooks for the screenshots (no Origin, so the app itself can't call them): which QueFix look
                # TabGod shows ("" for none, as when QueFix is turned off), and whether the PC stops answering.
                if method == "GET" and path == "/dev/quefix" and not self.headers.get("Origin") and pc.app == "tabgod":
                    pc.quefix = self.path.partition("scene=")[2]
                    return self.send(200, {"quefix": pc.quefix})
                if method == "GET" and path == "/dev/down" and not self.headers.get("Origin"):
                    pc.down = self.path.endswith("on=1")
                    return self.send(200, {"down": pc.down})
                if method == "POST" and path == "/v1/pair":
                    if pc.drop_pair:  # no answer at all
                        self.rec = None
                        self.close_connection = True
                        return None
                    return self.pair(body)
                did = self.me()
                if not did:
                    return self.send(401, {"error": "token"})
                if method == "GET" and path == "/v1/status":
                    if pc.down:  # no answer at all, like a PC that's off the tailnet
                        self.close_connection = True
                        return None
                    return self.send(200, pc.status())
                if method == "GET" and path == "/v1/devices":
                    return self.send(200, {"devices": [
                        {"id": i, "name": d["name"], "paired_at": d["paired_at"], "last_seen": d["last_seen"],
                         "push": bool(d["push"]), "me": i == did, **({} if LEGACY else {"phone": bool(d.get("phone"))})}
                        for i, d in pc.devices.items()]})
                if method == "GET" and path == "/v1/network" and not LEGACY:
                    if not OWN:
                        return self.send(403, {"error": "own"})
                    apps = network_list()
                    log(f"[{pc.name} {pc.app}] network: {len(apps)} apps")
                    return self.send(200, {"apps": apps})
                if method == "PUT" and path == "/v1/devices/me":
                    d = pc.devices[did]
                    if "phone" in body and not LEGACY:
                        phone = body["phone"]
                        if not isinstance(phone, str) or not PHONE_ID.match(phone):
                            return self.send(400, {"error": "bad request"})
                        if phone in pc.forgotten:  # a lost phone paired before 1.3: it goes now
                            log(f"[{pc.name} {pc.app}] removed {pc.devices.pop(did)['name']} (forgotten)")
                            return self.send(401, {"error": "token"})
                        d.setdefault("phone", phone)  # a device that has one keeps it
                    if "name" in body and isinstance(body["name"], str) and body["name"].strip():
                        d["name"] = body["name"].strip()[:40]
                    sent_key = body.get("vapid_public_key")
                    if not LEGACY and isinstance(body.get("push"), dict) and isinstance(sent_key, str) \
                            and sent_key != pc.vapid:
                        return self.send(409, {"error": "key", "vapid_public_key": pc.vapid})
                    if "push" in body:
                        d["push"] = body["push"] if isinstance(body["push"], dict) else None
                    log(f"[{pc.name} {pc.app}] device {d['name']}: push {'on' if d['push'] else 'off'}")
                    return self.send(200, {"ok": True})
                if method == "POST" and path == "/v1/devices/me/test":
                    d = pc.devices[did]
                    if not d["push"]:
                        return self.send(409, {"error": "no push"})
                    log(f"[{pc.name} {pc.app}] test push to {d['name']}")
                    return self.send(200, {"ok": True})
                if method == "POST" and path == "/v1/answer" and pc.app == "smu":
                    return self.send(*pc.answer(body))
                if method == "POST" and path == "/v1/token/rotate":
                    tok = b64url(secrets.token_bytes(32))
                    pc.devices[did]["hash"] = hashlib.sha256(tok.encode()).hexdigest()
                    return self.send(200, {"token": tok})
                if method == "DELETE" and path.startswith("/v1/devices/"):
                    target = path.rsplit("/", 1)[1]
                    target = did if target == "me" else target
                    if target not in pc.devices:
                        return self.send(404, {"error": "unknown device"})
                    gone = pc.devices.pop(target)
                    log(f"[{pc.name} {pc.app}] removed {gone['name']}")
                    # 1.3: another device removing one with a phone id removes that phone on every app of the
                    # owner's PCs (this one's forgotten list, then forget on the others that are on); /me does not
                    if not LEGACY and target != did and gone.get("phone"):
                        for x in ALL:
                            if x is pc or not x.mute:
                                x.forget(gone["phone"])
                    return self.send(200, {"ok": True})
                return self.send(404, {"error": "not found"})

        def pc_to_pc(self, method: str, path: str, body: dict) -> None:
            """1.3: POST /v1/network/forget, GET /v1/network/key and POST /v1/network/key/pem."""
            if self.headers.get("Origin"):
                return self.send(403, {"error": "origin"})
            if not OWN:
                return self.send(403, {"error": "own"})
            if method == "POST" and path == "/v1/network/forget":
                phone = body.get("phone")
                if not isinstance(phone, str) or not PHONE_ID.match(phone):
                    return self.send(400, {"error": "bad request"})
                return self.send(200, {"ok": True, "removed": pc.forget(phone)})
            pem = KEY_PEMS.get(pc.vapid, "")
            if method == "GET" and path == "/v1/network/key":
                if not pc.vapid:
                    return self.send(404, {"error": "no key"})
                return self.send(200, {"key_id": key_id(pc.vapid), "made_at": KEY_MADE.get(pc.vapid, ""), "managed": False})
            if method == "POST" and path == "/v1/network/key/pem":
                if not pc.vapid or not pem:
                    return self.send(404, {"error": "no key"})
                return self.send(200, {"key_id": key_id(pc.vapid), "made_at": KEY_MADE.get(pc.vapid, ""), "pem": pem})
            return self.send(404, {"error": "not found"})

        def pair(self, body: dict) -> None:
            t = time.time()
            pc.pair_times = [x for x in pc.pair_times if t - x < 60] + [t]
            if len(pc.pair_times) > 5:
                return self.send(429, {"error": "slow down"})
            code, name = norm_code(body.get("code", "")), str(body.get("device_name") or "").strip()[:40]
            if not name:
                return self.send(400, {"error": "bad request"})
            # 1.3: this device's id, and an own pairing (no code) for the owner's own devices
            phone = None if LEGACY else body.get("phone")
            own = not LEGACY and body.get("own") is True
            if (own or phone is not None) and not (isinstance(phone, str) and PHONE_ID.match(phone)):
                return self.send(400, {"error": "bad request"})
            if own:
                if not OWN or phone in pc.forgotten:
                    return self.send(403, {"error": "own"})
            elif t > pc.code_until or code != pc.code:
                pc.code_tries += 1
                if pc.code_tries >= 5 or t > pc.code_until:
                    pc.fresh_code()
                return self.send(403, {"error": "code"})
            same = [i for i, d in pc.devices.items() if phone and d.get("phone") == phone]
            if len(pc.devices) - len(same) >= 10:
                return self.send(409, {"error": "full"})
            for i in same:  # a re-add replaces the device with the same phone: its token is dead now
                pc.devices.pop(i)
            if phone and not own and phone in pc.forgotten:  # a scan always brings a forgotten phone back
                pc.forgotten.remove(phone)
            tok = b64url(secrets.token_bytes(32))
            did = "d_" + secrets.token_hex(3)
            pc.devices[did] = {"name": name, "hash": hashlib.sha256(tok.encode()).hexdigest(), "push": None,
                               "paired_at": now_iso(), "last_seen": now_iso(), "via": "own" if own else "code",
                               **({"phone": phone} if phone else {})}
            log(f"[{pc.name} {pc.app}] paired {name}{' (own)' if own else ''}")
            if own:
                return self.send(200, {"token": tok, "device_id": did, "app": pc.app,
                                       "pc": {"id": pc.id, "name": pc.name}, "vapid_public_key": pc.vapid,
                                       "identity": pc.identity()})
            pc.fresh_code()
            return self.send(200, {"token": tok, "device_id": did, "app": pc.app,
                                   "pc": {"id": pc.id, "name": pc.name}, "vapid_public_key": pc.vapid,
                                   **({} if LEGACY else {"identity": pc.identity()})})

    return H


def site_handler(root: str):
    class Site(http.server.SimpleHTTPRequestHandler):
        extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, ".js": "text/javascript",
                          ".mjs": "text/javascript", ".webmanifest": "application/manifest+json",
                          ".svg": "image/svg+xml", ".png": "image/png", ".css": "text/css", ".html": "text/html"}

        def log_message(self, *_a) -> None:
            pass

        def end_headers(self) -> None:
            self.send_header("Cache-Control", "no-cache")
            super().end_headers()

        def do_GET(self) -> None:
            # Only the worker's own file changes (see SW_BUMP).
            if SW_BUMP and self.path.split("?")[0].endswith("/letmeknow/sw.js"):
                body = open(os.path.join(self.directory, "letmeknow", "sw.js"), "rb").read() + b"\n// bumped\n"
                self.send_response(200)
                self.send_header("Content-Type", "text/javascript")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            super().do_GET()

    return functools.partial(Site, directory=root)


LONG_NAME = "Sign Me Up: spring community centre sign-ups and reminder emails, over-60s group"  # 80
LONG_REASON = ("IWM needs you. The sign-in on the form asks for a code that was sent to a phone number SMU does not "
               "know, so IWM stopped. Fix it in IWM, then SMU carries on")  # 160
LONG_WHAT = ("On Front office PC, open Sign Me Up and press I'll do this step, then do the step yourself. When you "
             "have finished the step, open Sign Me Up again and check that the next person has started before you "
             "leave the PC")  # about 220
LONG_FAILS = [
    {"reason": 'the form needs "Preferred contact method" and this task has no saved answer for it'},
    {"reason": "number 14 - filled but not submitted: the form was not sent: SMU could not find its send button"},
    {"reason": "a CAPTCHA was not solved within 15 minutes"},
    {"reason": "Skipped by you."},
    {"reason": "the email's link didn't open in It Wasn't Me's browser (the page took too long to load)"},
]
SMU_WAITS = [
    {"id": "k1", "name": "Email check", "done": 5, "failed": 0, "left": 20, "run": True, "per": 90, "gap": 20,
     "asks": "Is this the form's email?", "answers": ["skip", "do_it"],
     "detail": {"kind": "email_check", "since_ago": 120,
                "what_to_do": "On Front office PC, open Sign Me Up and say whether this is the form's email."}},
    {"id": "k2", "name": "Question box", "done": 8, "failed": 1, "left": 12, "run": True, "per": 70, "gap": 20,
     "asks": "A question", "answers": ["skip", "do_it"],
     "detail": {"kind": "question", "since_ago": 45,
                "what_to_do": "On Front office PC, open Sign Me Up and answer its question."}},
    {"id": "k3", "name": "Email step", "done": 2, "failed": 0, "left": 30, "run": True, "per": 110, "gap": 20,
     "asks": "Needs attention", "answers": ["skip", "do_it", "retry"],
     "detail": {"kind": "attention", "since_ago": 600,
                "what_to_do": "On Front office PC, open Sign Me Up and press I'll do this step, then do the step yourself.",
                "recent": [{"reason": "no email arrived for this person"}, {"reason": "Skipped by you."}]}},
    {"id": "k4", "name": "First watch", "done": 0, "failed": 0, "left": 40, "run": True, "per": None,
     "asks": "Watching you fill the form",
     "detail": {"kind": "watching", "since_ago": 30,
                "what_to_do": "On Front office PC, fill in the form yourself: Sign Me Up is watching."}},
    {"id": "k5", "name": "My own sign-up", "done": 11, "failed": 0, "left": 5, "run": True, "per": 60, "gap": 20,
     "asks": "Finish your own sign-up",
     "detail": {"kind": "finish", "since_ago": 200, "what_to_do": "On Front office PC, finish your own sign-up."}},
    {"id": "k6", "name": "Club list", "done": 6, "failed": 2, "left": 9, "run": True, "per": 80, "gap": 20,
     "asks": "IWM needs you. Fix the sign-in in IWM.", "detail": {"kind": "iwm", "since_ago": 400,
     "what_to_do": "On Front office PC, open It Wasn't Me and read its notice.",
     "recent": [{"reason": "It Wasn't Me closed unexpectedly."}]}},
    {"id": "k7", "name": "Own notice", "done": 6, "failed": 2, "left": 9, "run": True, "per": 80, "gap": 20,
     "asks": "It Wasn't Me hasn't moved on to the next person for 12 min."},
    {"id": "k8", "name": "Old wording", "done": 3, "failed": 0, "left": 10, "run": True, "per": 80, "gap": 20,
     "asks": "Needs attention", "answers": ["skip", "do_it"], "detail": {"since_ago": 60}},
    {"id": "k9", "name": LONG_NAME, "done": 1204, "failed": 137, "left": 2866, "run": True, "per": 95, "gap": 20,
     "asks": LONG_REASON, "answers": ["skip", "do_it", "retry"],
     "detail": {"kind": "iwm", "step": "Preferred contact method for the over-60s group", "page": "Step 2 of 4",
                "since_ago": 3700, "what_to_do": LONG_WHAT, "recent": LONG_FAILS}},
]


def fake_pcs() -> list[FakePC]:
    """Several PCs with both apps, in every state the phone shows: needs you, short and long runs, learning the form,
    idle, can't reach and not paired."""
    return [
        FakePC("Office PC", "smu", 8791, [
            {"id": "t1", "name": "Gym list", "done": 12, "failed": 1, "left": 30, "run": True, "per": 95, "gap": 20,
             "asks": "Needs attention", "answers": ["skip", "do_it", "retry"],
             "detail": {"kind": "attention", "step": "Date of birth", "page": "Step 2 of 4", "since_ago": 360,
                        "recent": [
                            {"ago": 900, "reason": "The form said the email is already in use"},
                            {"ago": 2400, "result": "skipped", "reason": "No email arrived within 10 minutes"},
                        ]}},
            {"id": "t2", "name": "Newsletter sign-ups", "done": 0, "failed": 0, "left": 18, "per": None},
            {"id": "t3", "name": "Spring offers", "done": 40, "failed": 2, "left": 0, "per": 80, "gap": 15},
        ], busy=True),
        FakePC("Office PC", "tabgod", 8792, [
            {"id": "g1", "name": "Profiles batch A", "done": 7, "failed": 0, "left": 6, "run": True, "per": 45,
             "gap": 10},
        ], busy=True, quefix="live"),
        FakePC("Workshop PC", "smu", 8793, [
            {"id": "m1", "name": "Club members", "done": 3, "failed": 0, "left": 70, "run": True, "per": 120,
             "gap": 25, "detail": {"recent": [{"ago": 1500, "reason": "The page didn't load in time"}]}},
        ], busy=True),
        FakePC("Workshop PC", "tabgod", 8794, [
            {"id": "g2", "name": "Profiles batch B", "done": 20, "failed": 1, "left": 12, "per": 240, "gap": 30},
        ], busy=False, quefix="scan"),
        FakePC("Spare room PC", "smu", 8795, [
            {"id": "n1", "name": "Book club", "done": 0, "failed": 0, "left": 25, "run": True, "per": None},
        ], busy=True),
        FakePC("Spare room PC", "tabgod", 8796, [
            {"id": "g3", "name": "Profiles batch C", "done": 4, "failed": 2, "left": 9, "run": True, "per": 200,
             "gap": 30, "asks": "Both AIs couldn't do a step"},
        ], busy=True),
        FakePC("Desktop", "smu", 8797, [
            {"id": "d1", "name": "Winter offers", "done": 1, "failed": 0, "left": 50, "run": True, "per": 90},
        ], busy=True, down=True),
        FakePC("Laptop", "tabgod", 8798, [], busy=False, revoked=True),
        # AnyPhone, a PC with a very long name and task names (for layout), and a PC with an alert key of its own
        FakePC("Phone rig", "anyphone", 8799, [
            {"id": "a1", "name": "SIM batch 4", "done": 9, "failed": 1, "left": 14, "run": True, "per": 70, "gap": 10,
             "asks": "A SIM needs a PIN"},
            {"id": "a2", "name": "Texts to send", "done": 30, "failed": 0, "left": 0, "per": 20},
        ], busy=True),
        FakePC("Office workstation upstairs", "smu", 8800, [
            {"id": "x1", "name": "Spring community centre sign-ups and reminder emails for the over-60s group",
             "done": 1204, "failed": 137, "left": 2866, "run": True, "per": 95, "gap": 20,
             "asks": "The form asked a question SMU couldn't answer and both AIs gave up on step 3"},
        ], busy=True),
        # Every kind of wait SMU can report (its texts: the PC's own what_to_do sentences, the question tables) and the
        # longest sentences it can send, as the next SMU release words them ("Sign Me Up" in sentences, "SMU" the badge)
        FakePC("Front office PC", "smu", 8802, SMU_WAITS, busy=True),
        FakePC("Spare PC", "smu", 8803, [], busy=False, mute=True),  # a PC that is off: pair it, or point the phone at it
        FakePC("Shed PC", "tabgod", 8801, [
            {"id": "f1", "name": "Profiles batch F", "done": 3, "failed": 0, "left": 20, "run": True, "per": 60,
             "gap": 10},
        ], busy=True, vapid=vapid_public_key()),
    ]


def below_normal_priority() -> None:
    """A test tool stays out of the way of real work on this PC (--normal-priority keeps it at normal, for timings)."""
    if os.name == "nt":
        import ctypes
        k = ctypes.windll.kernel32
        k.SetPriorityClass(k.GetCurrentProcess(), 0x4000)  # BELOW_NORMAL_PRIORITY_CLASS
    else:
        os.nice(5)


def add_v6(servers: list, a, port: int, handler) -> None:
    """Also listen on ::1 when the main copy is on 127.0.0.1 and this PC has IPv6 loopback."""
    if a.host != "127.0.0.1":
        return
    try:
        servers.append(Server6(("::1", port), handler))
    except OSError:
        pass


def main() -> None:
    global QUIET, LEGACY, OWN, OWN_START
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--port", type=int, default=8765, help="the site's port (0: don't serve the site)")
    ap.add_argument("--quiet", action="store_true")
    ap.add_argument("--legacy", action="store_true", help="answer as a protocol 1.1 PC (no alert-key fields)")
    ap.add_argument("--own", action="store_true",
                    help="count every request as one from the owner's own device (own pairing, /v1/network)")
    ap.add_argument("--normal-priority", action="store_true", help="don't lower this process's priority")
    ap.add_argument("--pc-offset", type=int, default=0, help="add this to every PC's port (a second copy beside the first)")
    ap.add_argument("--host", default="127.0.0.1", help="the loopback address to listen on (a copy beside the first uses 127.0.0.2)")
    ap.add_argument("--root", help="the folder served as the site (default: this repository)")
    a = ap.parse_args()
    QUIET = a.quiet
    LEGACY = a.legacy
    OWN = OWN_START = a.own
    if not a.normal_priority:
        below_normal_priority()
    origins = {f"http://localhost:{a.port}", f"http://127.0.0.1:{a.port}"}
    root = a.root or os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    servers = []
    if a.port:
        servers.append(Server((a.host, a.port), site_handler(root)))
        add_v6(servers, a, a.port, site_handler(root))
        log(f"site: http://localhost:{a.port}/letmeknow/")
    ALL.extend(fake_pcs())
    for pc in ALL:
        pc.port += a.pc_offset
    for pc in ALL:
        handler = make_handler(pc, origins)
        servers.append(Server((a.host, pc.port), handler))
        add_v6(servers, a, pc.port, handler)
        log(f"[{pc.name} {pc.app} :{pc.port}] address {pc.url()}  pairing code {pc.code}")
    for s in servers:
        s.daemon_threads = True
        threading.Thread(target=s.serve_forever, daemon=True).start()
    try:
        while True:
            time.sleep(3600)
    except KeyboardInterrupt:
        pass
    finally:
        for s in servers:
            s.shutdown()
            s.server_close()


if __name__ == "__main__":
    main()
