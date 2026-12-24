"""Optional HA visitor show control. Only the TLS proxy exposes the visitor endpoints."""
import hashlib
import hmac
import ipaddress
import json
import math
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
CODE_DURATIONS = {"1h": 3600, "8h": CODE_TTL, "24h": 86400,
                  "7d": 7 * 86400, "30d": 30 * 86400, "never": None}
MAX_ACTIVE_CODES = 10
MAX_ACTIVITY = 200
SKIP_MIN_REMAINING = 8  # Leave time for fresh checks and avoid racing a natural transition.
SKIP_COOLDOWN = 8
AUDIO_EXTENSIONS = {".mp3", ".m4a", ".aac", ".ogg", ".wav", ".flac", ".oga", ".opus"}

def fixed_media(entry):
    """Identify only simple, enabled, non-dynamic music entries from FPP's live config."""
    if not isinstance(entry, dict) or entry.get("type") not in ("media", "both"):
        return ""
    if str(entry.get("enabled", 1)).lower() not in ("1", "true"):
        return ""
    if entry.get("playOnce") or entry.get("generated") or entry.get("deprecated"):
        return ""
    media = entry.get("media", entry)
    if not isinstance(media, dict) or media.get("type", "media") != "media":
        return ""
    for config in (entry, media):
        if (config.get("fileMode", "single") != "single" or config.get("mediaPrefix")
                or config.get("playOnce") or config.get("generated") or config.get("deprecated")):
            return ""
    value = media.get("mediaName", entry.get("mediaName"))
    if (not isinstance(value, str) or not value or value.startswith(".") or "/" in value
            or chr(92) in value or any(ord(c) < 32 for c in value)
            or Path(value).suffix.lower() not in AUDIO_EXTENSIONS):
        return ""
    return value

def song_snapshot(status, player):
    """Match FPP's status and live playlist snapshot; never infer from file names alone."""
    try:
        pl = status["current_playlist"]
        details = player["details"]
        current = details["currentEntry"]
        sections = [details.get(k, []) for k in ("leadIn", "mainPlaylist", "leadOut")]
        if (str(status.get("status_name", "")).lower() != "playing"
                or str(status.get("mode_name", "")).lower() not in ("player", "master")
                or status.get("breadcrumbs") or status.get("global_pause", {}).get("active")
                or pl.get("generated") or player.get("scheduled") is not False
                or details.get("name") != player.get("name")
                or pl.get("playlist") != player.get("name")
                or not all(isinstance(section, list) for section in sections)):
            return None
        index = int(pl["index"])
        count = int(pl["count"])
        entries = [entry for section in sections for entry in section]
        if index != int(player["position"]) or count != len(entries) or not 1 <= index <= count:
            return None
        song = fixed_media(current)
        item = entries[index - 1]
        plays = current.get("playCount")
        if (not song or song != status.get("current_song") or song != fixed_media(item)
                or current.get("type") != pl.get("type") or current.get("type") != item.get("type")
                or type(plays) is not int or plays < 1 or item.get("playCount") != plays
                or str(current.get("isPlaying", 0)).lower() not in ("1", "true")):
            return None
        return {"key": (index, plays, song, status.get("current_sequence", "")),
                "index": index, "count": count, "song": song,
                "elapsed": int(status.get("seconds_played", -1)),
                "remaining": int(status.get("seconds_remaining", -1)),
                "main_start": len(sections[0]) + 1,
                "main_end": len(sections[0]) + len(sections[1]),
                "entries": entries, "details": details}
    except (ValueError, TypeError, KeyError, AttributeError, IndexError):
        return None

def skip_candidate(song):
    if not song or song["elapsed"] < 0 or song["remaining"] < SKIP_MIN_REMAINING:
        return None
    index = song["index"]
    # Only adjacent music in the MAIN section. Never cross a command, lead-in,
    # lead-out or loop boundary. FPP NextItem resets its loop counter, so also
    # refuse finite repeating playlists.
    if not song["main_start"] <= index < song["main_end"]:
        return None
    details = song["details"]
    if str(details.get("repeat", 0)).lower() in ("1", "true") and str(details.get("loopCount", "")) != "0":
        return None
    upcoming = fixed_media(song["entries"][index])
    if not upcoming or upcoming == song["song"]:
        return None
    return {"key": song["key"], "index": index, "count": song["count"],
            "song": song["song"], "next": upcoming, "elapsed": song["elapsed"]}

def same_song_status(status, candidate, expected):
    """Final cheap status check just before issuing FPP's unconditional Next Item."""
    try:
        pl = status["current_playlist"]
        return (str(status.get("status_name", "")).lower() == "playing"
                and str(status.get("mode_name", "")).lower() in ("player", "master")
                and not status.get("breadcrumbs") and not status.get("global_pause", {}).get("active")
                and not pl.get("generated") and pl.get("type") in ("both", "media")
                and pl.get("playlist") == expected and int(pl["index"]) == candidate["index"]
                and int(pl["count"]) == candidate["count"]
                and status.get("current_song") == candidate["song"]
                and status.get("current_sequence", "") == candidate["key"][3]
                and int(status["seconds_remaining"]) >= SKIP_MIN_REMAINING
                and int(status["seconds_played"]) >= candidate["elapsed"] - 1)
    except (ValueError, TypeError, KeyError, AttributeError):
        return False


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
        self.end_attempts = deque()
        self.cooldown_until = 0
        self.cached = {"enabled": False, "state": "disabled", "canStart": False}
        self.records = []
        self.activity_path = self.path.with_name("visitor-activity.json")
        self.activity = []
        self.activity_error = False
        self._load_activity()
        # Memory-only run binding for End and Skip: never transfer permission to a later show or across an HA restart.
        self.end_grant = None
        self.end_available = False
        self._reset_skip()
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

    def _load_activity(self):
        if not self.activity_path.exists():
            return
        try:
            os.chmod(self.activity_path, 0o600)
            stored = json.loads(self.activity_path.read_text())
            entries = stored["entries"]
            if not isinstance(entries, list):
                raise ValueError("Invalid visitor activity")
            for entry in entries[:MAX_ACTIVITY]:
                if (not isinstance(entry, dict)
                        or entry.get("action") not in ("start", "end", "skip")
                        or entry.get("result") not in ("acknowledged", "unconfirmed")
                        or type(entry.get("time")) is not int or entry["time"] < 0
                        or not isinstance(entry.get("label"), str)
                        or not isinstance(entry.get("key"), str)):
                    raise ValueError("Invalid visitor activity")
                # Only these non-secret fields leave the private activity store.
                self.activity.append({k: entry[k] for k in ("time", "label", "key", "action", "result")})
        except (OSError, ValueError, TypeError, KeyError):
            self.activity = []
            self.activity_error = True

    @staticmethod
    def activity_key(record):
        # This is a reference to a random database ID, NOT the six-digit PIN.
        return record["id"][-8:] if record else ""

    def _save_activity(self, entries):
        atomic_json(self.activity_path, {"version": 1, "entries": entries})
        self.activity_error = False

    def admin_activity(self):
        with self.lock:
            return {"entries": [dict(entry) for entry in self.activity], "storageWarning": self.activity_error}

    def clear_activity(self):
        with self.lock:
            try:
                self._save_activity([])
            except OSError:
                self.activity_error = True
                raise ValueError("Could not clear visitor activity on disk. Check add-on storage.") from None
            self.activity = []

    def _send_activity_command(self, host, payload, action, record):
        """Log only a validated, dispatched command, not guesses or rejected requests.
        HTTP 200 acknowledges the command; it does not prove playback completed.
        Logging is independent of the actual command and must not change its result.
        """
        entry = {"time": int(time.time()), "label": (record.get("label") or "Visitor") if record else "Public (no code)",
                 "key": self.activity_key(record), "action": action, "result": "unconfirmed"}
        try:
            result = self.fpp(host, "/api/command", payload)
            if result == 200:
                entry["result"] = "acknowledged"
            return result
        finally:
            self.activity = ([entry] + self.activity)[:MAX_ACTIVITY]
            try:
                self._save_activity(self.activity)
            except OSError:
                # Retain the in-memory log and expose a warning to the administrator.
                # A logging failure must never turn an accepted command into a retry.
                self.activity_error = True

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

    def end_enabled(self):
        return (self.options.get("visitor_start_enabled") is True
                and self.requires_code()
                and self.options.get("visitor_end_enabled") is True)

    def skip_enabled(self):
        return (self.options.get("visitor_start_enabled") is True
                and self.requires_code()
                and self.options.get("visitor_skip_enabled") is True)

    def run_enabled(self):
        return self.end_enabled() or self.skip_enabled()

    def _reset_skip(self):
        self.skip_target = None
        self.skip_pending = None
        self.skip_blocked = None
        self.skip_until = 0
        self.skip_notice = ""
        self.skip_notice_until = 0

    def _expected_playlist(self, settings):
        host, action, target, static, _ = settings
        if action == "playlist":
            return target
        # A preset that directly starts one fixed playlist is identifiable.
        # Arbitrary or delayed presets cannot prove which show belongs to this visitor.
        presets = self.fpp(host, "/api/commandPresets")
        matches = [p for p in presets.get("commands", []) if isinstance(p, dict) and p.get("name") == target]
        if len(matches) != 1 or matches[0].get("command") != "Start Playlist":
            return None
        args = matches[0].get("args")
        if not isinstance(args, list) or not args:
            return None
        expected = name(args[0])
        return expected if expected != static else None

    def _player_snapshot(self, host):
        # FPP 9.5+ provides this playlist-instance timestamp in /api/player/status.
        data = self.fpp(host, "/api/player/status")
        rows = data.get("playlists") if isinstance(data, dict) else None
        if not isinstance(rows, list) or len(rows) != 1 or not isinstance(rows[0], dict):
            return None
        p = rows[0]
        title, began, scheduled = p.get("name"), p.get("startTime"), p.get("scheduled")
        if not isinstance(title, str) or type(began) is not int or began < 0 or type(scheduled) is not bool:
            return None
        return (title, began, scheduled), p

    def _player_identity(self, host):
        snapshot = self._player_snapshot(host)
        return snapshot[0] if snapshot else None

    def _run_allowed(self, settings):
        g = self.end_grant
        return bool(settings and self.run_enabled() and g
                    and g["scope"] == self.scope(settings)
                    and any(r["id"] == g["code_id"] for r in self.active_codes(settings)))

    def _end_allowed(self, settings):
        return self.end_enabled() and self._run_allowed(settings)

    def _skip_allowed(self, settings):
        return self.skip_enabled() and self._run_allowed(settings)

    def _expire_skip(self, now):
        if self.skip_pending and now >= self.skip_pending["deadline"]:
            self.skip_pending = None
            self.skip_notice = "unconfirmed"
            self.skip_notice_until = now + 10

    def _refresh_end(self, settings, fpp_status):
        self.end_available = False
        previous, self.skip_target = self.skip_target, None
        if not self._run_allowed(settings):
            self.end_grant = None
            self._reset_skip()
            return
        g = self.end_grant
        if g["phase"] in ("ended", "expired"):
            self._reset_skip()
            return
        now = time.monotonic()
        state = str(fpp_status.get("status_name", "")).lower()
        playlist = fpp_status.get("current_playlist", {})
        title = playlist.get("playlist") if isinstance(playlist, dict) else None
        # Never authorize a nested/inserted playlist or a remote player.
        if fpp_status.get("breadcrumbs") or str(fpp_status.get("mode_name", "")).lower() not in ("player", "master"):
            self._expire_skip(now)
            return
        if g["phase"] == "starting":
            if now > g["deadline"]:
                g["phase"] = "expired"
                self._reset_skip()
                return
            if state != "playing" or title != g["expected"]:
                return
        elif state == "idle" and title == "":
            g["phase"] = "ended"
            self._reset_skip()
            return
        try:
            snapshot = self._player_snapshot(settings[0])
        except (OSError, ValueError, TypeError, AttributeError, KeyError):
            self._expire_skip(now)
            return
        if snapshot is None:
            self._expire_skip(now)
            return
        identity, player = snapshot
        if g["phase"] == "starting":
            if (identity[0] != g["expected"] or identity[1] <= g["before"][1]
                    or identity[2] is not False):
                return
            g["identity"] = identity
            g["phase"] = "available"
        if identity != g["identity"] or title != g["expected"]:
            g["phase"] = "ended"
            self._reset_skip()
            return
        if state == "stopping gracefully" and g["phase"] in ("requested", "unconfirmed"):
            g["phase"] = "pending"
        elif g["phase"] == "requested" and now > g["deadline"]:
            # Do not send a second stop on a lost/ambiguous response.
            g["phase"] = "unconfirmed"
        if self.skip_enabled() and g["phase"] == "available":
            self._refresh_skip(fpp_status, player, previous, now)
        else:
            self._reset_skip()
        self.end_available = (self.end_enabled() and g["phase"] == "available"
                              and state == "playing" and not self.skip_pending)

    def _refresh_skip(self, status, player, previous, now):
        song = song_snapshot(status, player)
        pending = self.skip_pending
        if pending:
            if song and song["key"] != pending["key"]:
                self.skip_notice = ("confirmed" if song["index"] == pending["index"] + 1
                                    and song["song"] == pending["next"] else "unconfirmed")
            elif now >= pending["deadline"]:
                self.skip_notice = "unconfirmed"
            else:
                return
            self.skip_pending = None
            self.skip_notice_until = now + 10
        candidate = skip_candidate(song)
        if not candidate or now < self.skip_until or candidate["key"] == self.skip_blocked:
            return
        if (previous and previous["key"] == candidate["key"] and previous["next"] == candidate["next"]
                and candidate["elapsed"] >= previous["elapsed"] - 1):
            candidate["id"] = previous["id"]
        else:
            candidate["id"] = secrets.token_hex(12)
        self.skip_target = candidate

    def admin_skip_status(self):
        with self.lock:
            if not self.skip_enabled():
                return "Disabled"
            if self.skip_pending:
                return "Skip requested — awaiting the next song."
            if not self.end_grant or self.end_grant["phase"] != "available":
                return "Waiting for an eligible code-authorized show."
            if self.skip_target:
                return "Available for the current song."
            return "Not available for this playlist item."

    def admin_end_status(self):
        with self.lock:
            if not self.end_enabled():
                return "Disabled"
            g = self.end_grant
            if not g:
                return "Enabled — waiting for a code-authorized show start."
            return {"starting": "Waiting to identify the visitor-started show.",
                    "available": "Visitor may request a graceful stop of this show.",
                    "requested": "Graceful stop requested — awaiting FPP confirmation.",
                    "pending": "Graceful stop pending — current song and lead-out may finish.",
                    "ended": "Visitor show ended or changed.",
                    "expired": "Show identity not confirmed; stop permission expired.",
                    "unconfirmed": "Stop request not confirmed — check FPP."}.get(g["phase"], "Unavailable")

    def _check_action_code(self, settings, code):
        # Bound guesses globally across browsers/IPs, separately from Start.
        # A valid format and matching run are required before consuming the budget.
        if not isinstance(code, str) or len(code) != 6 or any(c not in "0123456789" for c in code):
            return 403, "Enter the six-digit code used to start the show."
        now = time.monotonic()
        while self.end_attempts and now - self.end_attempts[0] >= 3600:
            self.end_attempts.popleft()
        if len(self.end_attempts) >= 24 or sum(now - t < 60 for t in self.end_attempts) >= 6:
            return 429, "Too many attempts. Try again later."
        self.end_attempts.append(now)
        record = next((r for r in self.active_codes(settings) if r["id"] == self.end_grant["code_id"]), None)
        if record is None or not self.matches(record, code):
            return 403, "That is not the code used to start this show."
        return None

    def stop(self, code, run_id):
        with self.lock:
            try:
                settings = self.settings()
                # The public run ID is not a credential. It prevents a stale dialog
                # from stopping a replacement show, even if both used the same PIN.
                if not self._end_allowed(settings) or self.end_grant["run_id"] != run_id:
                    return 409, "This show can no longer be ended from this page."
                if self.end_grant["phase"] != "available" or not self.end_available:
                    return 409, "This show cannot be stopped or a stop is already pending."
                error = self._check_action_code(settings, code)
                if error:
                    return error
                # A fresh check immediately before the fixed command, not the UI/cache.
                current = self.fpp(settings[0], "/api/fppd/status")
                self._refresh_end(settings, current)
                if not self._end_allowed(settings) or self.end_grant["run_id"] != run_id or not self.end_available:
                    return 409, "This show cannot be stopped or a stop is already pending."
                self.skip_target = None
                self.end_grant["phase"] = "requested"
                self.end_grant["deadline"] = time.monotonic() + 15
                self.end_available = False
                record = next(r for r in self.records if r["id"] == self.end_grant["code_id"])
                result = self._send_activity_command(settings[0], {"command": "Stop Gracefully", "args": ["false"]}, "end", record)
                if result != 200:
                    return 503, "Stop request not confirmed. Check FPP status."
                return 200, "Stop requested. Waiting for FPP to confirm."
            except (OSError, ValueError, TypeError, AttributeError, KeyError):
                return 503, "Stop request not confirmed. Check FPP status."

    def skip(self, code, run_id, track_id):
        with self.lock:
            try:
                settings = self.settings()
                target = self.skip_target
                if (not self._skip_allowed(settings) or self.end_grant["phase"] != "available"
                        or self.end_grant["run_id"] != run_id or not target
                        or target["id"] != track_id or self.skip_pending):
                    return 409, "This song can no longer be skipped."
                error = self._check_action_code(settings, code)
                if error:
                    return error
                host = settings[0]
                self._refresh_end(settings, self.fpp(host, "/api/fppd/status"))
                fresh = self.skip_target
                if (not self._skip_allowed(settings) or self.end_grant["run_id"] != run_id
                        or not fresh or fresh["id"] != track_id or fresh["key"] != target["key"]
                        or fresh["next"] != target["next"]):
                    return 409, "The song changed or is no longer eligible to skip."
                # Match the song again after the live playlist snapshot, immediately
                # before the command. Do not skip close to its natural end.
                if not same_song_status(self.fpp(host, "/api/fppd/status"), fresh, self.end_grant["expected"]):
                    self.skip_target = None
                    return 409, "The song changed or is too close to its end."
                if not self._skip_allowed(settings):
                    self.skip_target = None
                    return 409, "This show can no longer be controlled with that code."
                now = time.monotonic()
                self.skip_pending = dict(fresh, deadline=now + 15)
                self.skip_blocked = fresh["key"]
                self.skip_until = now + SKIP_COOLDOWN
                self.skip_target = None
                self.end_available = False
                self.skip_notice = ""
                # A timeout is ambiguous: do not send another request for this item.
                record = next(r for r in self.records if r["id"] == self.end_grant["code_id"])
                result = self._send_activity_command(host, {"command": "Next Playlist Item", "args": []}, "skip", record)
                if result != 200:
                    return 503, "Skip request not confirmed. Check the show."
                return 200, "Skip requested — waiting for the next song."
            except (OSError, ValueError, TypeError, AttributeError, KeyError):
                return 503, "Skip request not confirmed. Check the show."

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
                expires = r.get("expires", 0)
                # Only explicit null denotes permanent; missing/zero/malformed expiry fails closed.
                live = expires is None or (type(expires) is int and expires > now)
                if r.get("scope") == scope and live and (recoverable or legacy) and isinstance(r.get("id"), str):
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

    def generate(self, label="", expiration="8h"):
        with self.lock:
            settings = self.settings()
            if not settings:
                raise ValueError("Enable Visitor Start in the add-on configuration first.")
            if not isinstance(label, str) or len(label) > 80 or any(ord(c) < 32 for c in label):
                raise ValueError("Use a label of up to 80 characters.")
            if not isinstance(expiration, str) or expiration not in CODE_DURATIONS:
                raise ValueError("Choose a valid code expiration.")
            ttl = CODE_DURATIONS[expiration]
            records = self.active_codes(settings)
            if len(records) >= MAX_ACTIVE_CODES:
                raise ValueError("Maximum 10 active codes. Revoke one or wait for expiry.")
            while True:
                code = f"{secrets.randbelow(1000000):06d}"
                if not any(self.matches(r, code) for r in records):
                    break
            record = {"id": secrets.token_hex(12), "scope": self.scope(settings), "label": label.strip(), "code": code, "expires": None if ttl is None else int(time.time()) + ttl}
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
                         "activity_key": self.activity_key(r),
                         "expires": "Never expires" if r["expires"] is None else datetime.fromtimestamp(r["expires"]).astimezone().strftime("%Y-%m-%d %H:%M %Z"),
                         "permanent": r["expires"] is None}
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
                return f"{count} of {MAX_ACTIVE_CODES} active codes. Each has its own expiration; permanent codes remain active until revoked or the configured show scope changes."
            except (OSError, ValueError, TypeError, AttributeError):
                return "Visitor Start configuration is incomplete. Check FPP address and fixed action target."

    def refresh(self):
        with self.lock:
            try:
                settings = self.settings()
                if not settings:
                    self.cached = {"enabled": False, "state": "disabled", "canStart": False}
                    self.end_grant = None
                    self.end_available = False
                    self._reset_skip()
                    return
                active = self.active_codes(settings)
                if active != self.records:
                    self.save_codes(active)
                fpp_status = self.fpp(settings[0], "/api/fppd/status")
                state = classify(fpp_status, settings[3])
                self._refresh_end(settings, fpp_status)
                authorized = not self.requires_code() or self.live_code(settings)
                remaining = max(0, math.ceil(self.cooldown_until - time.monotonic()))
                # Distinguish a confirmed idle/static show in its start cooldown from
                # a genuinely busy player. The visitor may see the disabled form,
                # but the server's original start guard still applies.
                cooling = state == "ready" and remaining > 0
                self.cached = {"enabled": True, "state": "busy" if cooling else state,
                               "canStart": state == "ready" and authorized and not cooling,
                               "reason": ("no_code" if not authorized else "cooldown" if cooling else state)
                               if state == "ready" else state}
                if cooling and authorized:
                    self.cached["retryAfterSeconds"] = remaining
            except (OSError, ValueError, TypeError, AttributeError, KeyError):
                self.cached = {"enabled": True, "state": "unavailable", "canStart": False}
                self.end_available = False
                self.skip_target = None
                self._expire_skip(time.monotonic())

    def status(self):
        with self.lock:
            result = dict(self.cached)
            result["requireCode"] = self.requires_code()
            try:
                settings = self.settings()
                authorized = bool(settings and (not self.requires_code() or self.live_code(settings)))
                result["canStart"] = bool(result["canStart"] and authorized)
                if (result["state"] == "ready" or result.get("reason") == "cooldown") and not authorized:
                    result["reason"] = "no_code"
                    result.pop("retryAfterSeconds", None)
                if self._run_allowed(settings):
                    g = self.end_grant
                    if self.end_enabled():
                        result["canEnd"] = self.end_available and g["phase"] == "available"
                        if result["canEnd"]:
                            result["endRunId"] = g["run_id"]
                        if g["phase"] in ("starting", "requested", "pending", "unconfirmed"):
                            result["endState"] = g["phase"]
                    if self.skip_enabled():
                        t = self.skip_target
                        result["canSkip"] = bool(t and g["phase"] == "available")
                        if result["canSkip"]:
                            result.update(skipRunId=g["run_id"], skipTrackId=t["id"],
                                          skipCurrentSong=t["song"], skipNextSong=t["next"])
                        if self.skip_pending:
                            result["skipState"] = "requested"
                        elif self.skip_notice and time.monotonic() < self.skip_notice_until:
                            result["skipState"] = self.skip_notice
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
                expected, before = None, None
                if matched and self.run_enabled():
                    try:
                        expected = self._expected_playlist(settings)
                        before = self._player_identity(host) if expected else None
                    except (OSError, ValueError, TypeError, AttributeError, KeyError):
                        pass  # Start Show still works when FPP cannot prove run ownership.
                if classify(self.fpp(host, "/api/fppd/status"), static) != "ready":
                    return 409, "Show is already running or unavailable."
                if required and matched not in self.active_codes(settings):
                    return 403, "Invalid or expired code."
                # Reserve cooldown even on a timeout: FPP may have executed the request.
                self.cooldown_until = time.monotonic() + cooldown
                self.cached = {"enabled": True, "state": "busy", "canStart": False}
                payload = {"command": "Start Playlist", "args": [target, "false", "true"]} if action == "playlist" else {"command": "Trigger Command Preset", "args": [target]}
                self.end_grant = None
                self.end_available = False
                self._reset_skip()
                result = self._send_activity_command(host, payload, "start", matched)
                if result != 200:
                    return 503, "FPP did not confirm the request. Check show status."
                if expected and before is not None and matched and self.run_enabled():
                    self.end_grant = {"run_id": secrets.token_hex(12), "code_id": matched["id"], "scope": self.scope(settings),
                                      "expected": expected, "before": before, "identity": None,
                                      "phase": "starting", "deadline": time.monotonic() + 30}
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
            if self.path not in ("/visitor/start", "/visitor/end", "/visitor/skip"):
                return self.reply(404, {})
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if not 0 < size <= 256 or self.headers.get_content_type() != "application/json":
                    raise ValueError("Invalid request")
                data = json.loads(self.rfile.read(size))
                if self.path == "/visitor/skip":
                    if (not isinstance(data, dict) or set(data) != {"code", "runId", "trackId"}
                            or any(not isinstance(data[k], str) or len(data[k]) != 24 for k in ("runId", "trackId"))):
                        raise ValueError("Invalid request")
                    status, message = control.skip(data["code"], data["runId"], data["trackId"])
                    self.reply(status, {"message": message})
                    return
                if self.path == "/visitor/end":
                    if (not isinstance(data, dict) or set(data) != {"code", "runId"}
                            or not isinstance(data["runId"], str) or len(data["runId"]) != 24):
                        raise ValueError("Invalid request")
                    status, message = control.stop(data["code"], data["runId"])
                    self.reply(status, {"message": message})
                    return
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
