"""Optional HA visitor show control. Only the TLS proxy exposes the visitor endpoints."""
import hashlib
import hmac
import ipaddress
import json
import os
import secrets
import tempfile
import threading
import time
from collections import deque
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.request import Request, build_opener, ProxyHandler, HTTPRedirectHandler

PORT = 18098
CODE_TTL = 8 * 3600
MAX_ACTIVE_CODES = 10

class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

OPENER = build_opener(ProxyHandler({}), NoRedirect())

def host_ip(host):
    ip = ipaddress.IPv4Address(host)
    if not any(ip in ipaddress.IPv4Network(n) for n in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")) or ip in ipaddress.IPv4Network("172.30.32.0/23"):
        raise ValueError("FPP must be a private LAN IPv4 address.")
    return str(ip)

def name(value):
    if not isinstance(value, str) or not 0 < len(value) <= 200 or any(ord(c) < 32 for c in value) or "/" in value or chr(92) in value or value in (".", "..") or "%VAR:" in value:
        raise ValueError("Set a valid fixed FPP target name.")
    return value

def request_fpp(host, path, payload=None):
    data = None if payload is None else json.dumps(payload).encode()
    headers = {} if data is None else {"Content-Type": "application/json"}
    with OPENER.open(Request("http://" + host_ip(host) + path, data=data, headers=headers), timeout=2) as response:
        content = response.read(1024 * 1024 + 1)
        if len(content) > 1024 * 1024:
            raise ValueError("FPP response too large")
        if payload is not None:
            return response.status
        return json.loads(content)

def atomic_json(path, data):
    path = Path(path)
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, prefix=".xl-code-", delete=False) as stream:
        tmp = Path(stream.name)
        try:
            json.dump(data, stream)
            stream.flush()
            os.fsync(stream.fileno())
            os.replace(tmp, path)
        finally:
            tmp.unlink(missing_ok=True)

def classify(status, static_name=""):
    """The only allowed pre-start states are idle or an explicitly named static playlist, regardless of entry type."""
    if not isinstance(status, dict):
        return "unavailable"
    state = str(status.get("status_name", "")).lower()
    mode = str(status.get("mode_name", "")).lower()
    if mode not in ("player", "master"):
        return "unavailable"
    playlist = status.get("current_playlist", {})
    if not isinstance(playlist, dict):
        return "unavailable"
    if state == "idle" and str(status.get("status")) == "0" and playlist.get("playlist") == "" and status.get("current_song") == "":
        return "ready"
    if state == "playing":
        # The owner explicitly authorizes replacement of this playlist.
        # Audio, lead-in/out commands and playlist pauses between entries
        # do not change its identity. An inserted child playlist stays protected.
        if static_name and playlist.get("playlist") == static_name and not status.get("breadcrumbs"):
            return "ready"
        return "running"
    if state in ("paused", "stopping gracefully", "stopping gracefully after loop", "stopping now", "testing"):
        return "busy"
    return "unavailable"

class VisitorControl:
    def __init__(self, options, path="/data/visitor-code.json", import_path="/data/playlist-import.json", fpp=request_fpp):
        self.options = options
        self.path = Path(path)
        self.import_path = Path(import_path)
        self.fpp = fpp
        self.lock = threading.RLock()
        self.attempts = deque()
        self.cooldown_until = 0
        self.cached = {"enabled": False, "state": "disabled", "canStart": False}
        self.records = []
        if self.path.exists():
            try:
                os.chmod(self.path, 0o600)
                stored = json.loads(self.path.read_text())
                if isinstance(stored, dict) and isinstance(stored.get("codes"), list):
                    self.records = [r for r in stored["codes"] if isinstance(r, dict)]
                elif isinstance(stored, dict) and stored.get("digest") and stored.get("salt"):
                    # 0.6.70/71 stored only a hash. Preserve its permission until
                    # expiry or revocation, but its original PIN cannot be recovered.
                    self.records = [dict(stored, id=secrets.token_hex(12), label="Legacy code")]
            except (OSError, ValueError):
                self.records = []

    def settings(self):
        if self.options.get("visitor_start_enabled") is not True:
            return None
        host = self.options.get("fpp_address") or (json.loads(self.import_path.read_text()).get("host") if self.import_path.exists() else "")
        host = host_ip(host)
        action = self.options.get("visitor_start_action", "playlist")
        if action not in ("playlist", "preset"):
            raise ValueError("Invalid start action")
        target = name(self.options.get("visitor_start_target", ""))
        static = self.options.get("visitor_static_playlist", "")
        if static:
            static = name(static)
            if action == "playlist" and static == target:
                raise ValueError("Static and musical playlists must differ.")
        cooldown = max(60, min(3600, int(self.options.get("visitor_start_cooldown_seconds", 120))))
        return host, action, target, static, cooldown

    def requires_code(self):
        # Only an explicit boolean false enables unrestricted guest starts.
        return self.options.get("visitor_start_require_code", True) is not False

    def scope(self, settings):
        return hashlib.sha256(json.dumps(settings[:4], separators=(",", ":")).encode()).hexdigest()

    def active_codes(self, settings):
        scope = self.scope(settings)
        now = time.time()
        valid = []
        for r in self.records:
            try:
                pin = r.get("code")
                recoverable = isinstance(pin, str) and len(pin) == 6 and all(c in "0123456789" for c in pin)
                legacy = isinstance(r.get("digest"), str) and isinstance(r.get("salt"), str)
                if r.get("scope") == scope and float(r.get("expires", 0)) > now and (recoverable or legacy) and isinstance(r.get("id"), str):
                    valid.append(r)
            except (ValueError, TypeError, OverflowError):
                continue
        return valid

    def live_code(self, settings):
        return bool(self.active_codes(settings))

    def save_codes(self, records):
        # Recoverable PINs are deliberately stored in a private 0600 add-on
        # data file. Only the authenticated HA ingress admin UI displays them.
        atomic_json(self.path, {"version": 2, "codes": records})
        self.records = records

    @staticmethod
    def digest(code, salt):
        return hashlib.pbkdf2_hmac("sha256", code.encode("ascii"), bytes.fromhex(salt), 240000).hex()

    def matches(self, record, code):
        if isinstance(record.get("code"), str):
            return hmac.compare_digest(code, record["code"])
        try:
            return hmac.compare_digest(self.digest(code, record["salt"]), record["digest"])
        except (ValueError, TypeError, KeyError):
            return False

    def find_code(self, settings, code):
        match = None
        # No early exit: do not reveal a code's position in the list.
        for r in self.active_codes(settings):
            if self.matches(r, code):
                match = r
        return match

    def generate(self, label=""):
        with self.lock:
            settings = self.settings()
            if not settings:
                raise ValueError("Enable Visitor Start in the add-on configuration first.")
            if not isinstance(label, str) or len(label) > 80 or any(ord(c) < 32 for c in label):
                raise ValueError("Use a label of up to 80 characters.")
            records = self.active_codes(settings)
            if len(records) >= MAX_ACTIVE_CODES:
                raise ValueError("Maximum 10 active codes. Revoke one or wait for expiry.")
            while True:
                code = f"{secrets.randbelow(1000000):06d}"
                if not any(self.matches(r, code) for r in records):
                    break
            record = {"id": secrets.token_hex(12), "scope": self.scope(settings), "label": label.strip(), "code": code, "expires": int(time.time()) + CODE_TTL}
            self.save_codes(records + [record])
            self.cached = {"enabled": True, "state": "checking", "canStart": False}
            # Do not reset the guessing budget or the start cooldown.
            return code

    def revoke(self, code_id=None):
        with self.lock:
            if code_id is None:
                self.save_codes([])
            else:
                self.save_codes([r for r in self.records if r.get("id") != code_id])
            self.cached["canStart"] = False

    def admin_codes(self):
        with self.lock:
            try:
                settings = self.settings()
                if not settings:
                    return []
                return [{"id": r["id"], "label": r.get("label") or "Visitor", "code": r.get("code", ""),
                         "expires": datetime.fromtimestamp(r["expires"]).astimezone().strftime("%Y-%m-%d %H:%M %Z")}
                        for r in self.active_codes(settings)]
            except (OSError, ValueError, TypeError, AttributeError, OverflowError):
                return []

    def admin_status(self):
        with self.lock:
            try:
                settings = self.settings()
                if not settings:
                    return "Visitor Start is disabled. Enable it in the add-on configuration."
                if not self.requires_code():
                    return "Public start enabled: anyone who can reach the HTTPS visitor site may request the configured show without a code. Existing codes remain available if code protection is re-enabled."
                count = len(self.active_codes(settings))
                if not count:
                    return "No valid visitor codes. Generate one below."
                return f"{count} of {MAX_ACTIVE_CODES} active codes. Each expires eight hours after generation."
            except (OSError, ValueError, TypeError, AttributeError):
                return "Visitor Start configuration is incomplete. Check FPP address and fixed action target."

    def refresh(self):
        with self.lock:
            try:
                settings = self.settings()
                if not settings:
                    self.cached = {"enabled": False, "state": "disabled", "canStart": False}
                    return
                active = self.active_codes(settings)
                if active != self.records:
                    self.save_codes(active)
                state = classify(self.fpp(settings[0], "/api/fppd/status"), settings[3])
                if state == "ready" and time.monotonic() < self.cooldown_until:
                    state = "busy"
                authorized = not self.requires_code() or self.live_code(settings)
                self.cached = {"enabled": True, "state": state, "canStart": state == "ready" and authorized,
                               "reason": "no_code" if state == "ready" and not authorized else state}
            except (OSError, ValueError, TypeError, AttributeError, KeyError):
                self.cached = {"enabled": True, "state": "unavailable", "canStart": False}

    def status(self):
        with self.lock:
            result = dict(self.cached)
            result["requireCode"] = self.requires_code()
            try:
                settings = self.settings()
                authorized = bool(settings and (not self.requires_code() or self.live_code(settings)))
                result["canStart"] = bool(result["canStart"] and authorized)
                if result["state"] == "ready" and not authorized:
                    result["reason"] = "no_code"
            except (OSError, ValueError, TypeError, AttributeError):
                result["canStart"] = False
            return result

    def start(self, code):
        with self.lock:
            try:
                settings = self.settings()
                required = self.requires_code()
                if not settings or (required and not self.live_code(settings)):
                    return 403, "Show start is not available."
                now = time.monotonic()
                while self.attempts and now - self.attempts[0] >= 3600:
                    self.attempts.popleft()
                if len(self.attempts) >= 24 or sum(now - t < 60 for t in self.attempts) >= 6:
                    return 429, "Too many attempts. Try again later."
                self.attempts.append(now)
                matched = None
                if required:
                    if not isinstance(code, str) or len(code) != 6 or any(c not in "0123456789" for c in code):
                        return 403, "Invalid or expired code."
                    matched = self.find_code(settings, code)
                    if matched is None:
                        return 403, "Invalid or expired code."
                elif not isinstance(code, str) or code != "":
                    return 400, "No code is needed for this show."
                if now < self.cooldown_until:
                    return 409, "A start was recently requested. Please wait."
                host, action, target, static, cooldown = settings
                # Check the exact configured target exists before the final fresh status check.
                if action == "playlist":
                    targets = self.fpp(host, "/api/playlists")
                else:
                    targets = self.fpp(host, "/api/commandPresets?names=true")
                if not isinstance(targets, list) or target not in targets:
                    return 503, "Show start configuration is unavailable."
                if classify(self.fpp(host, "/api/fppd/status"), static) != "ready":
                    return 409, "Show is already running or unavailable."
                if required and matched not in self.active_codes(settings):
                    return 403, "Invalid or expired code."
                # Reserve cooldown even on a timeout: FPP may have executed the request.
                self.cooldown_until = time.monotonic() + cooldown
                self.cached = {"enabled": True, "state": "busy", "canStart": False}
                payload = {"command": "Start Playlist", "args": [target, "false", "true"]} if action == "playlist" else {"command": "Trigger Command Preset", "args": [target]}
                result = self.fpp(host, "/api/command", payload)
                if result != 200:
                    return 503, "FPP did not confirm the request. Check show status."
                return 200, "Show start requested. Please wait for playback."
            except (OSError, ValueError, TypeError, AttributeError, KeyError):
                return 503, "FPP is unavailable. Check show status before retrying."

def visitor_handler(control):
    class Handler(BaseHTTPRequestHandler):
        def setup(self):
            super().setup()
            self.connection.settimeout(4)
        def log_message(self, *args):
            # Never log any request URL, body, visitor PIN or FPP response.
            pass
        def reply(self, status, value):
            body = json.dumps(value).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        def do_GET(self):
            if self.path == "/visitor/status":
                self.reply(200, control.status())
            else:
                self.reply(404, {})
        def do_POST(self):
            if self.path != "/visitor/start":
                return self.reply(404, {})
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if not 0 < size <= 256 or self.headers.get_content_type() != "application/json":
                    raise ValueError("Invalid request")
                data = json.loads(self.rfile.read(size))
                if not isinstance(data, dict) or set(data) != {"code"}:
                    raise ValueError("Invalid request")
                status, message = control.start(data["code"])
                self.reply(status, {"message": message})
            except (ValueError, OSError, TypeError):
                self.reply(400, {"message": "Invalid request."})
    return Handler

def launch(control):
    server = ThreadingHTTPServer(("127.0.0.1", PORT), visitor_handler(control))
    def poll():
        while True:
            control.refresh()
            time.sleep(2)
    threading.Thread(target=poll, daemon=True).start()
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server
