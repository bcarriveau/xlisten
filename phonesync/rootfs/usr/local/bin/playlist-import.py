#!/usr/bin/env python3
"""Read-only FPP playlist importer; separate Supervisor-only HA ingress UI."""
import hashlib
import html
import ipaddress
import json
import os
import secrets
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from string import Template
from urllib.parse import parse_qs, quote
from urllib.request import Request, build_opener, ProxyHandler, HTTPRedirectHandler
from urllib.error import HTTPError

EXT = ("mp3", "m4a", "aac", "ogg", "wav", "flac", "MP3", "M4A", "WAV")
MAX_FILE = 512 * 1024 * 1024
RATE = 1024 * 1024
SUPERVISOR = "172.30.32.2"

class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

OPENER = build_opener(ProxyHandler({}), NoRedirect())

def host_ip(value):
    ip = ipaddress.IPv4Address(value.strip())
    if not any(ip in ipaddress.IPv4Network(net) for net in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")):
        raise ValueError("Enter the FPP player's private LAN IPv4 address.")
    if ip in ipaddress.IPv4Network("172.30.32.0/23"):
        raise ValueError("Enter the FPP address, not the Supervisor network.")
    return str(ip)

def filename(value):
    if not isinstance(value, str) or not value or value in (".", "..") or any(c in value for c in ("/", "\\", "\x00")) or any(ord(c) < 32 for c in value):
        raise ValueError("Unsupported file or playlist name")
    return value

class FPP:
    def __init__(self, host):
        self.host = host_ip(host)
        self.file_sizes = {}
    def get(self, path, headers=None):
        return OPENER.open(Request("http://" + self.host + path, headers=headers or {}), timeout=8)
    def json(self, path):
        with self.get(path) as r:
            b = r.read(4 * 1024 * 1024 + 1)
        if len(b) > 4 * 1024 * 1024:
            raise ValueError("FPP response too large")
        return json.loads(b)
    def playlists(self):
        p = self.json("/api/plugin/xlisten")
        if not isinstance(p, dict) or p.get("repoName") != "xlisten":
            raise ValueError("Install the xListen FPP plugin first.")
        names = self.json("/api/playlists")
        if not isinstance(names, list) or not all(isinstance(n, str) for n in names):
            raise ValueError("Unrecognized FPP playlist listing")
        return sorted(set(map(filename, names)))
    def idle(self):
        s = self.json("/api/system/status")
        # Fail closed: do not transfer when status is unavailable or ambiguous.
        return isinstance(s, dict) and str(s.get("status")) == "0" and str(s.get("status_name", "")).lower() == "idle"
    def library(self):
        # FPP download responses may be chunked (Apache strips Content-Length).
        # Read authoritative byte sizes from the full file listing instead.
        data = self.json("/api/files/Music")
        if isinstance(data, dict):
            data = data.get("files", data.get("Files"))
        if not isinstance(data, list):
            raise ValueError("Unrecognized FPP music listing")
        self.file_sizes = {}
        for item in data:
            if not isinstance(item, dict) or item.get("isDirectory"):
                continue
            n = item.get("name")
            if isinstance(n, str) and "/" not in n and "\\" not in n:
                n = filename(n)
                size = item.get("sizeBytes")
                if type(size) is int or (isinstance(size, str) and size.isdecimal()):
                    self.file_sizes[n] = int(size)
                else:
                    self.file_sizes[n] = None
        return set(self.file_sizes)
    def plan(self, playlists):
        available = set(self.playlists())
        if not playlists or not set(playlists) <= available:
            raise ValueError("Choose existing FPP playlists.")
        library = self.library()
        files, warnings = set(), []
        for name in playlists:
            p = self.json("/api/playlist/" + quote(filename(name), safe="") + "?mergeSubs=1")
            if not isinstance(p, dict) or not isinstance(p.get("mainPlaylist"), list):
                raise ValueError("Unrecognized playlist format: " + name)
            for section in ("leadIn", "mainPlaylist", "leadOut"):
                items = p.get(section, [])
                if not isinstance(items, list):
                    raise ValueError("Unrecognized playlist section: " + section)
                for item in items:
                    if not isinstance(item, dict):
                        continue
                    if str(item.get("enabled", 1)).lower() in ("0", "false"):
                        continue
                    kind = str(item.get("type", "")).lower()
                    media = item.get("mediaName")
                    if media:
                        n = filename(media)
                        if n in library and n.rsplit(".", 1)[-1].lower() in {x.lower() for x in EXT}:
                            files.add(n)
                        else:
                            warnings.append("Missing or unsupported media: " + n)
                    elif kind == "sequence" and item.get("sequenceName"):
                        stem = filename(item["sequenceName"]).rsplit(".", 1)[0]
                        n = next((stem + "." + e for e in EXT if stem + "." + e in library), None)
                        if n:
                            files.add(n)
                    elif kind in ("playlist", "random", "branch", "conditional", "dynamic"):
                        warnings.append("Unresolved dynamic or nested playlist item in " + name + ": " + kind)
        return sorted(files), sorted(set(warnings))

def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        for b in iter(lambda: f.read(1024 * 1024), b""):
            h.update(b)
    return h.hexdigest()

def atomic_json(path, data):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=2), encoding="utf-8")
    os.replace(tmp, path)

def copy_one(fpp, music, name, previous):
    dest = music / filename(name)
    if dest.is_symlink() or (dest.exists() and not dest.is_file()):
        raise ValueError("Unsafe destination: " + name)
    old = digest(dest) if dest.exists() else None
    owned = bool(previous and old and previous.get("sha256") == old)
    if old and not owned:
        return "Already on HA — existing file kept (not compared with FPP)", previous
    if not fpp.idle():
        raise RuntimeError("FPP is not idle; import paused. Use Sync playlists again when idle.")
    expected = fpp.file_sizes.get(name)
    if expected is None or not 0 < expected <= MAX_FILE:
        raise ValueError("FPP music listing has no valid byte size for: " + name)
    headers = {"Accept-Encoding": "identity"}
    if owned and previous.get("source") == fpp.host and previous.get("size") == expected:
        if previous.get("etag"):
            headers["If-None-Match"] = previous["etag"]
        if previous.get("modified"):
            headers["If-Modified-Since"] = previous["modified"]
    try:
        r = fpp.get("/api/file/Music/" + quote(name, safe=""), headers)
    except HTTPError as e:
        if e.code == 304 and owned and previous.get("size") == expected and ("If-None-Match" in headers or "If-Modified-Since" in headers):
            return "Unchanged", previous
        raise
    tmp = None
    try:
        with r:
            if r.status != 200 or r.headers.get_content_type() in ("text/html", "application/json", "text/plain"):
                raise ValueError("FPP did not return an audio file: " + name)
            advertised = r.headers.get("Content-Length")
            if advertised is not None and int(advertised) != expected:
                raise ValueError("FPP file size changed since playlist scan: " + name + ". Sync again.")
            if r.headers.get("Content-Encoding", "identity").lower() != "identity":
                raise ValueError("Unexpected encoded audio response: " + name)
            h = hashlib.sha256()
            count = 0
            last_check = time.monotonic()
            with tempfile.NamedTemporaryFile(dir=music, prefix=".xlisten-", suffix=".part", delete=False) as out:
                tmp = Path(out.name)
                while True:
                    start = time.monotonic()
                    b = r.read(65536)
                    if not b:
                        break
                    count += len(b)
                    if count > expected:
                        raise ValueError("File exceeds advertised size")
                    h.update(b)
                    out.write(b)
                    time.sleep(max(0, len(b) / RATE - (time.monotonic() - start)))
                    if time.monotonic() - last_check >= 1:
                        if not fpp.idle():
                            raise RuntimeError("Show started; transfer stopped. Retry while idle.")
                        last_check = time.monotonic()
                out.flush()
                os.fsync(out.fileno())
            if count != expected or digest(tmp) != h.hexdigest():
                raise ValueError(f"Incomplete or corrupt transfer: {name} (received {count:,} of {expected:,} bytes)")
            if not fpp.idle():
                raise RuntimeError("Show started; transfer stopped. Retry while idle.")
            if dest.is_symlink() or (dest.exists() and digest(dest) != old) or (old and not dest.exists()):
                raise ValueError("Destination changed during import: " + name)
            record = {"source": fpp.host, "sha256": h.hexdigest(), "size": count,
                      "etag": r.headers.get("ETag"), "modified": r.headers.get("Last-Modified")}
            if old == record["sha256"]:
                return "Unchanged", record
            os.chmod(tmp, 0o644)
            if old is None:
                # Atomic no-overwrite publication for a new file.
                os.link(tmp, dest)
            else:
                os.replace(tmp, dest)
            return ("Updated" if old else "Imported"), record
    finally:
        if tmp is not None:
            tmp.unlink(missing_ok=True)

class App:
    def __init__(self, music, state):
        self.music = Path(music).resolve()
        self.path = Path(state)
        self.lock = threading.Lock()
        self.visitor = None
        self.relay_port = 32399
        self.fpp_address = ""
        self.token = secrets.token_urlsafe(32)
        self.state = {"host": "", "playlists": [], "files": {}}
        if self.path.exists():
            self.state.update(json.loads(self.path.read_text()))
        self.busy = False
        self.completed = 0
        self.total = 0
        self.counts = {"Imported": 0, "Updated": 0, "Unchanged": 0, "Already on HA": 0}
        self.message = "Enter the FPP player's LAN IP to list playlists."
    def status(self):
        with self.lock:
            result = {"busy": self.busy, "message": self.message, "completed": self.completed, "total": self.total, "counts": dict(self.counts)}
        if self.visitor is not None:
            if self.visitor.end_enabled():
                result["visitorEnd"] = self.visitor.admin_end_status()
            if self.visitor.skip_enabled():
                result["visitorSkip"] = self.visitor.admin_skip_status()
            result["visitorActivity"] = self.visitor.admin_activity()
        result["connection"] = {"available": False, "fpp_address": self.fpp_address or self.state.get("host", ""), "relay_port": self.relay_port}
        # Read the local timing server only; do not contact FPP or start an import here.
        # The admin page can show the missing current song even before a playlist is selected.
        try:
            port = int(os.environ.get("XL_BACKEND_PORT", "8099"))
            with OPENER.open(f"http://127.0.0.1:{port}/status.json", timeout=0.5) as r:
                report = json.loads(r.read(4 * 1024 * 1024))
            st = report.get("state", {})
            source = report.get("input", {})
            relay = report.get("relay", {})
            result["connection"].update(available=True, active=source.get("active", "none"),
                relay_packets=source.get("relayPackets", 0), multisync_packets=source.get("multisyncPackets", 0),
                protocol=relay.get("proto", 0), clients=report.get("clients", 0), playing=st.get("playing") is True)
            if st.get("playing") and st.get("audioAvailable") is False:
                result["missing_audio"] = st.get("file", "")
        except Exception:
            pass
        return result
    def save(self):
        atomic_json(self.path, self.state)
    def run(self, host, playlists):
        try:
            # Check the actual destination mount before requesting any audio.
            try:
                with tempfile.NamedTemporaryFile(dir=self.music, prefix=".xlisten-write-check-"):
                    pass
            except OSError as e:
                raise RuntimeError(f"Cannot write to HA music folder {self.music}. Check the add-on storage permissions and restart it after updating. ({e.strerror})") from e
            fpp = FPP(host)
            files, warnings = fpp.plan(playlists)
            with self.lock:
                self.state["host"], self.state["playlists"] = host, playlists
                self.save()
            results = list(warnings)
            counts = {"Imported": 0, "Updated": 0, "Unchanged": 0, "Already on HA": 0}
            with self.lock:
                self.total = len(files)
            for i, name in enumerate(files, 1):
                with self.lock:
                    self.message = f"Checking file {i}/{len(files)}: {name}" + ("\n\n" + "\n".join(results) if results else "")
                    previous = self.state["files"].get(name)
                result, record = copy_one(fpp, self.music, name, previous)
                with self.lock:
                    if record is not None:
                        self.state["files"][name] = record
                        self.save()
                    self.completed = i
                results.append(result + ": " + name)
                key = "Already on HA" if result.startswith("Already on HA") else result
                counts[key] = counts.get(key, 0) + 1
                with self.lock:
                    self.counts = dict(counts)
            with self.lock:
                summary = f"Finished checking {len(files)} audio files.\n" + " | ".join(f"{k}: {v}" for k, v in counts.items())
                self.message = summary + ("\n\n" + "\n".join(results) if results else "\nNo audio files found in the selected playlists.")
        except Exception as e:
            with self.lock:
                self.message = "Import stopped: " + str(e)
        finally:
            with self.lock:
                self.busy = False

def handler(app):
    esc = lambda v: html.escape(str(v), quote=True)
    template_path = Path(__file__).resolve().parent.parent / "share/xlisten/playlist-import.html"
    template = Template(template_path.read_text(encoding="utf-8"))
    class Handler(BaseHTTPRequestHandler):
        def allowed(self):
            if self.client_address[0] != SUPERVISOR:
                self.send_error(403)
                return False
            return True
        def page(self, host=None, names=None, error=""):
            with app.lock:
                host = app.state["host"] if host is None else host
                selected = list(app.state["playlists"])
                message, busy = app.message, app.busy
            checkboxes = "".join('<label class="choice"><input type="checkbox" name="playlist" value="' + esc(n) + '"' + (" checked" if n in selected else "") + '><span>' + esc(n) + '</span></label>' for n in (names or []))
            form = '<input type="hidden" name="csrf" value="' + esc(app.token) + '">'
            if names and not busy:
                playlist_section = '<form method="post" action="./">' + form + '<input type="hidden" name="host" value="' + esc(host) + '"><div class="choices">' + checkboxes + '</div><button class="primary wide" name="action" value="sync">Import selected playlists</button></form>'
            elif names is not None and not names:
                playlist_section = '<p class="hint">No playlists found on this FPP player.</p>'
            else:
                playlist_section = '<p class="hint">' + ("Saved selection: " + esc(", ".join(selected)) + ". Load playlists to sync again." if selected else "Load playlists above to get started.") + '</p>'
            visitor_section = ""
            if app.visitor is not None:
                visitor_section = '<section class="card"><h2>Visitor Start Show</h2><p class="hint">' + esc(app.visitor.admin_status()) + '</p>'
                if app.visitor.options.get("visitor_start_enabled") is True and not app.visitor.requires_code():
                    visitor_section += '<p class="hint" style="color:#e8cf6b"><strong>Warning: code protection is OFF.</strong> Anyone reaching the visitor HTTPS site can request a show start when allowed.</p>'
                if app.visitor.end_enabled():
                    visitor_section += '<p class="hint"><strong>Visitor End Show:</strong> <span id="visitor-end-status" role="status">' + esc(app.visitor.admin_end_status()) + '</span></p>'
                if app.visitor.skip_enabled():
                    visitor_section += '<p class="hint"><strong>Visitor Skip Song:</strong> <span id="visitor-skip-status" role="status">' + esc(app.visitor.admin_skip_status()) + '</span></p>'
                codes = app.visitor.admin_codes()
                for r in codes:
                    display = esc(r["code"]) if r["code"] else "Legacy PIN (not recoverable)"
                    visitor_section += '<div class="code-row"><div><strong>' + esc(r["label"]) + '</strong><div class="visitor-pin">' + display + '</div><small>' + ("" if r["permanent"] else "Expires ") + esc(r["expires"]) + '</small><div><small>Key ref: ' + esc(r["activity_key"]) + '</small></div></div><form method="post" action="./">' + form + '<input type="hidden" name="code_id" value="' + esc(r["id"]) + '"><button name="action" value="visitor-revoke">Revoke</button></form></div>'
                visitor_section += '<form method="post" action="./">' + form + '<label class="field" for="visitor-label">Name / label (optional)</label><div class="row"><input id="visitor-label" name="visitor_label" type="text" maxlength="80" placeholder="e.g. Family or neighbor" autocomplete="off"></div><div class="visitor-expiration"><label class="field" for="visitor-expiration">Expiration</label><select id="visitor-expiration" name="visitor_expiration"><option value="1h">1 hour</option><option value="8h" selected>8 hours (default)</option><option value="24h">24 hours (1 day)</option><option value="7d">7 days</option><option value="30d">30 days</option><option value="never">Never expires</option></select></div><button class="primary wide" name="action" value="visitor-generate">Generate code</button></form>'
                if codes:
                    visitor_section += '<form method="post" action="./">' + form + '<button class="wide" name="action" value="visitor-revoke-all">Revoke all codes</button></form>'
                visitor_section += '<p class="hint">Codes remain visible here until expiry or revocation. Never-expiring codes can be revoked at any time. Share only with people you authorize to start the show. Reload this page to update the expiry list.</p></section>'
                visitor_section += '<section class="card" id="visitor-activity"><div class="status-head"><h2>Visitor Activity</h2><span class="state" id="activity-count"></span></div><p class="hint">Latest 200 visitor show requests. Key labels are saved with each entry.</p><p id="activity-error" class="error" role="status" hidden></p><p id="activity-empty" class="hint">Loading history…</p><div id="activity-list" class="activity-list" hidden></div><form id="activity-clear-form" method="post" action="./">' + form + '<button class="wide" id="activity-clear" name="action" value="visitor-clear-activity" disabled>Clear history</button></form><p class="hint">FPP acknowledged means the command was accepted, not that playback or shutdown completed.</p></section>'
            body = template.substitute(visitor_section=visitor_section, csrf=form, host=esc(host), error='<p class="error" role="alert">' + esc(error) + '</p>' if error else "", playlist_section=playlist_section, state_text="Working…" if busy else "Ready", message=esc(message), music_dir=esc(app.music))
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Content-Length", str(len(body.encode())))
            self.end_headers()
            self.wfile.write(body.encode())
        def do_GET(self):
            if not self.allowed():
                return
            if self.path.partition("?")[2] == "status=1":
                body = json.dumps(app.status()).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            self.page()
        def do_POST(self):
            if not self.allowed():
                return
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if not 0 < size <= 65536:
                    raise ValueError("Invalid request size")
                data = parse_qs(self.rfile.read(size).decode(), max_num_fields=512)
                if not secrets.compare_digest(data.get("csrf", [""])[0], app.token):
                    self.send_error(403)
                    return
                action = data.get("action", [""])[0]
                if action in ("visitor-generate", "visitor-revoke", "visitor-revoke-all", "visitor-clear-activity"):
                    if app.visitor is None:
                        raise ValueError("Visitor control is unavailable.")
                    if action == "visitor-generate":
                        app.visitor.generate(data.get("visitor_label", [""])[0], data.get("visitor_expiration", ["8h"])[0])
                    elif action == "visitor-revoke":
                        code_id = data.get("code_id", [""])[0]
                        if not code_id:
                            raise ValueError("Select a code to revoke.")
                        app.visitor.revoke(code_id)
                    elif action == "visitor-clear-activity":
                        app.visitor.clear_activity()
                    else:
                        app.visitor.revoke()
                    # POST/redirect/GET: refreshing the admin page must not create another code.
                    self.send_response(303)
                    self.send_header("Location", "./#visitor-activity" if action == "visitor-clear-activity" else "./")
                    self.send_header("Cache-Control", "no-store")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                host = host_ip(data.get("host", [""])[0])
                if action == "list":
                    self.page(host, FPP(host).playlists())
                elif action == "sync":
                    names = list(dict.fromkeys(data.get("playlist", [])))
                    if not names:
                        raise ValueError("Select at least one playlist")
                    with app.lock:
                        if app.busy:
                            raise ValueError("Import already running")
                        app.busy = True
                        app.completed = app.total = 0
                        app.counts = dict.fromkeys(app.counts, 0)
                        app.message = "Checking playlist and idle state…"
                    threading.Thread(target=app.run, args=(host, names), daemon=True).start()
                    self.page(host)
                else:
                    raise ValueError("Unknown action")
            except Exception as e:
                self.page(error=str(e))
    return Handler

if __name__ == "__main__":
    options = json.loads(Path("/data/options.json").read_text())
    app = App(options["music_dir"], "/data/playlist-import.json")
    app.relay_port = int(options.get("relay_port", 32399))
    app.fpp_address = options.get("fpp_address") or ""
    from visitor_control import VisitorControl, launch
    try:
        app.visitor = VisitorControl(options)
        visitor_server = launch(app.visitor)
    except OSError:
        app.visitor = None
        print("Visitor control unavailable: loopback service could not bind.", flush=True)
    ThreadingHTTPServer(("0.0.0.0", 8098), handler(app)).serve_forever()
