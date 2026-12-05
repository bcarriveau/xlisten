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
        self.token = secrets.token_urlsafe(32)
        self.state = {"host": "", "playlists": [], "files": {}}
        if self.path.exists():
            self.state.update(json.loads(self.path.read_text()))
        self.busy = False
        self.completed = 0
        self.total = 0
        self.message = "Enter the FPP player's LAN IP to list playlists."
    def status(self):
        with self.lock:
            return {"busy": self.busy, "message": self.message, "completed": self.completed, "total": self.total}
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
            checkboxes = "".join('<label><input type="checkbox" name="playlist" value="' + esc(n) + '"' + (" checked" if n in selected else "") + "> " + esc(n) + "</label><br>" for n in (names or []))
            form = '<input type="hidden" name="csrf" value="' + esc(app.token) + '">'
            if names is not None and not busy:
                form2 = '<form method="post" action="./">' + form + '<input type="hidden" name="host" value="' + esc(host) + '">' + checkboxes + '<button name="action" value="sync">Import selected playlists</button></form>'
            else:
                form2 = ""
            body = '<!doctype html><html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>xListen setup</title><style>body{font:16px system-ui;margin:24px;max-width:680px}button,input{font:inherit;padding:8px;margin:5px 0}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#eee;padding:12px;color:#222}label{line-height:1.8}</style><h1>xListen setup</h1><p>Install xListen on FPP first. Enter its private LAN IP. Imports only run while FPP is idle, and never remove music.</p><form method="post" action="./">' + form + '<label>FPP address <input name="host" required value="' + esc(host) + '"></label><br><button name="action" value="list">Load playlists</button></form>' + form2 + '<p>' + esc(error) + '</p><h2>Import status</h2><p id="import-state">' + ("Working…" if busy else "Ready") + '</p><progress id="import-progress" hidden max="1" value="0"></progress><pre id="import-status" aria-live="polite">' + esc(message) + '</pre><small id="poll-note">Status updates automatically.</small> &nbsp; <a href="./">Refresh page</a><p>Timing relay: set ForwardTo to the HA LAN IP and relay port in FPP. Disable ServeLocally if HA serves visitors. Restart fppd only when the show is stopped.</p><script>(function(){\nconst status=document.getElementById("import-status");\nconst state=document.getElementById("import-state");\nconst progress=document.getElementById("import-progress");\nconst note=document.getElementById("poll-note");\nasync function poll(){\n  try {\n    const response=await fetch("./?status=1",{cache:"no-store",credentials:"same-origin"});\n    if(!response.ok)throw new Error("HTTP "+response.status);\n    const data=await response.json();\n    status.textContent=data.message;\n    state.textContent=data.busy?"Working…":data.message.startsWith("Import stopped:")?"Import stopped":"Ready";\n    progress.hidden=!data.busy||!data.total;\n    progress.max=Math.max(1,data.total);\n    progress.value=data.completed;\n    document.querySelectorAll(\'button[value="sync"]\').forEach(b=>b.disabled=data.busy);\n    note.textContent="Status updates automatically.";\n  } catch(e) {note.textContent="Status connection interrupted. Retrying automatically…";}\n  setTimeout(poll,1000);\n}\npoll();\n})();</script></html>'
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
                host = host_ip(data.get("host", [""])[0])
                action = data.get("action", [""])[0]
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
    ThreadingHTTPServer(("0.0.0.0", 8098), handler(app)).serve_forever()
