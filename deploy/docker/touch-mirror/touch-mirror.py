"""Relay one completed browser gesture to the other local Holtdroid phones."""
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from math import isfinite
from os import environ
from pathlib import Path
from urllib.error import URLError
from urllib.parse import quote
from urllib.request import ProxyHandler, Request, build_opener

ORIGINS = {"http://127.0.0.1:8080", "http://localhost:8080"}
DASHBOARD = environ.get("HOLTDROID_URL", "http://127.0.0.1:8080")
ALLOWED_HOSTS = {"127.0.0.1:8083", "localhost:8083"}
LOCAL = build_opener(ProxyHandler({}))
MAX_BODY = 4096


def holtdroid(path, payload=None):
    data = None if payload is None else json.dumps(payload).encode()
    request = Request(DASHBOARD + path, data=data, headers={"Content-Type": "application/json"})
    with LOCAL.open(request, timeout=5) as response:
        body = response.read()
    return json.loads(body) if body else {}


def ready_phones():
    sessions = holtdroid("/api/v1/sessions")["items"]
    return [item for item in sessions if item["state"] == "ready"]


def active_phones(source, peer=None):
    ready = ready_phones()
    leader = next((item for item in ready if item["id"] == source), None)
    if not leader:
        raise ValueError("The phone you’re controlling is no longer ready.")
    targets = [phone for phone in ready if phone["id"] != source and (peer is None or phone["id"] == peer)]
    return leader, targets


def gesture_from(payload):
    if payload.get("kind") not in {"tap", "long-press", "swipe"}:
        raise ValueError("Unrecognized touch gesture.")
    values = [payload.get(key) for key in ("x", "y", "x2", "y2")]
    if not all(type(v) in (int, float) and isfinite(v) and 0 <= v <= 1 for v in values):
        raise ValueError("Invalid touch coordinates.")
    duration = payload.get("durationMs")
    if type(duration) is not int or not 0 <= duration <= 10000:
        raise ValueError("Invalid touch duration.")
    return dict(zip(("x", "y", "x2", "y2"), values),
                kind=payload["kind"], durationMs=duration)


def prepare(phone, gesture):
    provider = quote(phone["provider"], safe="")
    phone_id = quote(phone["id"], safe="")
    agent = f"/s/{provider}/{phone_id}/v1"
    device = holtdroid(agent + "/device")
    screen = phone.get("capabilities", {}).get("screen", {})
    width = device.get("screenWidth") or screen.get("width")
    height = device.get("screenHeight") or screen.get("height")
    if not width or not height:
        raise ValueError("The screen size is unavailable.")
    action = dict(gesture)
    for key in ("x", "x2"):
        action[key] = round(action[key] * (width - 1))
    for key in ("y", "y2"):
        action[key] = round(action[key] * (height - 1))
    hierarchy = None
    if action["kind"] == "tap":
        try:
            hierarchy = holtdroid(agent + "/device/ui")
        except (URLError, TimeoutError):
            pass
    return agent, action, hierarchy


def tap_label(action, hierarchy):
    if not hierarchy:
        return []
    x, y = action["x"], action["y"]
    inside = [
        node for node in hierarchy.get("nodes", ())
        if node.get("w", 0) > 0 and node.get("h", 0) > 0
        and node["x"] <= x < node["x"] + node["w"]
        and node["y"] <= y < node["y"] + node["h"]
    ]
    inside.sort(key=lambda node: node["w"] * node["h"])
    return [
        (key, label) for node in inside
        for key in ("text", "description", "resourceId")
        if (label := node.get(key, "").strip())
        and (key != "resourceId" or node.get("clickable"))
    ]


def matched_point(signals, hierarchy):
    if not hierarchy:
        return None
    for key, label in signals:
        matches = [
            node for node in hierarchy.get("nodes", ())
            if node.get(key, "").strip() == label and node.get("w", 0) > 0 and node.get("h", 0) > 0
        ]
        if len(matches) == 1:
            node = matches[0]
            return node["x"] + node["w"] // 2, node["y"] + node["h"] // 2
    return None


def relay(leader, targets, gesture):
    with ThreadPoolExecutor(max_workers=min(1 + len(targets), 4)) as pool:
        lead = pool.submit(prepare, leader, gesture)
        others = [pool.submit(prepare, phone, gesture) for phone in targets]
        source_agent, source_action, source_ui = lead.result()
        signals = tap_label(source_action, source_ui) if source_action["kind"] == "tap" else []
        followers = []
        for task in others:
            try:
                agent, action, hierarchy = task.result()
            except (URLError, TimeoutError, ValueError):
                continue
            if signals and source_ui and hierarchy and source_ui.get("package") == hierarchy.get("package"):
                point = matched_point(signals, hierarchy)
                if point is not None:
                    action["x"], action["y"] = point
            followers.append((agent, action))
        holtdroid(source_agent + "/device/input", source_action)
        sent = [pool.submit(holtdroid, agent + "/device/input", action) for agent, action in followers]
        count = 0
        for task in sent:
            try:
                task.result()
                count += 1
            except (URLError, TimeoutError):
                pass
        return count


class MirrorHandler(BaseHTTPRequestHandler):
    def allowed(self):
        return (self.headers.get("Host") in ALLOWED_HOSTS
                and self.headers.get("Origin") in ORIGINS
                and self.path == "/mirror")

    def reply(self, status, payload=None):
        data = b"" if payload is None else json.dumps(payload).encode()
        self.send(status, data, "application/json")

    def send(self, status, data, content_type):
        self.send_response(status)
        if self.allowed():
            self.send_header("Access-Control-Allow-Origin", self.headers["Origin"])
            self.send_header("Access-Control-Allow-Methods", "POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Vary", "Origin")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.headers.get("Host") not in ALLOWED_HOSTS:
            return self.reply(403)
        if self.path == "/":
            page = Path(__file__).with_name("pair.html").read_bytes()
            return self.send(200, page, "text/html; charset=utf-8")
        if self.path == "/sessions":
            try:
                return self.reply(200, [
                    {"id": item["id"], "provider": item["provider"], "label": item.get("name")}
                    for item in ready_phones()
                ])
            except (URLError, TimeoutError):
                return self.reply(502, {"error": "Could not reach Holtdroid."})
        return self.reply(404)

    def do_OPTIONS(self):
        self.reply(204 if self.allowed() else 403)

    def do_POST(self):
        if not self.allowed() or self.headers.get_content_type() != "application/json":
            return self.reply(403)
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= MAX_BODY:
                raise ValueError("Invalid mirror request size.")
            payload = json.loads(self.rfile.read(size))
            if not isinstance(payload, dict) or not isinstance(payload.get("source"), str):
                raise ValueError("Missing source phone.")
            raw_gesture = payload.get("gesture")
            if raw_gesture is not None and not isinstance(raw_gesture, dict):
                raise ValueError("Invalid touch gesture.")
            gesture = None if raw_gesture is None else gesture_from(raw_gesture)
            peer = payload.get("peer")
            if peer is not None and (not isinstance(peer, str) or peer == payload["source"]):
                raise ValueError("Invalid phone pairing.")
            leader, targets = active_phones(payload["source"], peer)
            delivered = relay(leader, targets, gesture) if gesture is not None else 0
            return self.reply(200, {"targets": len(targets), "delivered": delivered})
        except (ValueError, UnicodeError) as error:
            return self.reply(400, {"error": str(error)})
        except (URLError, TimeoutError):
            return self.reply(502, {"error": "Could not reach Holtdroid."})


if __name__ == "__main__":
    ThreadingHTTPServer((environ.get("MIRROR_BIND", "127.0.0.1"), 8083), MirrorHandler).serve_forever()
