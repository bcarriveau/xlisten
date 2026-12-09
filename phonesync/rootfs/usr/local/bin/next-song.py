#!/usr/bin/env python3
"""Read-only FPP live playlist lookahead. Never controls the show."""
import ipaddress
import json
import os
import tempfile
import time
from pathlib import Path
from urllib.request import Request, build_opener, ProxyHandler, HTTPRedirectHandler

OPTIONS = Path("/data/options.json")
IMPORT = Path("/data/playlist-import.json")
OUTPUT = Path("/opt/phonesync/www/next-song.json")
EXTENSIONS = {".mp3", ".m4a", ".aac", ".ogg", ".wav", ".flac", ".oga", ".opus"}

class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

OPENER = build_opener(ProxyHandler({}), NoRedirect())

def host_ip(host):
    ip = ipaddress.IPv4Address(host)
    if not any(ip in ipaddress.IPv4Network(n) for n in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")) or ip in ipaddress.IPv4Network("172.30.32.0/23"):
        raise ValueError("FPP must be a private LAN IPv4 address")
    return str(ip)

def read_json(path):
    return json.loads(path.read_text())

def get(host, path):
    with OPENER.open(Request("http://" + host_ip(host) + path), timeout=1.5) as response:
        data = response.read(4 * 1024 * 1024 + 1)
        if len(data) > 4 * 1024 * 1024:
            raise ValueError("FPP response too large")
        return json.loads(data)

def audio_name(value):
    if not isinstance(value, str) or not value or "/" in value or chr(92) in value or any(ord(c) < 32 for c in value):
        return ""
    if value.startswith(".") or Path(value).suffix.lower() not in EXTENSIONS:
        return ""
    return value

def entry_media(entry):
    if not isinstance(entry, dict) or entry.get("type") not in ("both", "media"):
        return ""
    if str(entry.get("enabled", 1)).lower() not in ("1", "true"):
        return ""
    media = entry.get("media", entry)
    if not isinstance(media, dict) or media.get("fileMode", "single") != "single" or media.get("mediaPrefix"):
        return ""
    if entry.get("fileMode", "single") != "single" or entry.get("mediaPrefix"):
        return ""
    return audio_name(media.get("mediaName", entry.get("mediaName")))

def playlist_name(value):
    if not isinstance(value, str):
        return ""
    return value.replace(chr(92), "/").rsplit("/", 1)[-1].removesuffix(".json")

def identity(status):
    p = status.get("current_playlist", {})
    return (status.get("status_name"), p.get("playlist"), p.get("index"), p.get("count"), status.get("repeat_mode"), status.get("current_song"), status.get("current_sequence"))

def resolve(status, live, lead):
    # Deliberately refuse ambiguous transitions, wraps, branches, dynamic entries,
    # paused/stopping shows and nested inserts; MultiSync open remains the fallback.
    p = status.get("current_playlist", {})
    if str(status.get("status_name", "")).lower() != "playing" or status.get("breadcrumbs") or status.get("global_pause", {}).get("active"):
        return {}
    if p.get("type") not in ("media", "both") or p.get("generated") or not p.get("playlist"):
        return {}
    if playlist_name(live.get("name")) != playlist_name(p["playlist"]):
        return {}
    current = audio_name(status.get("current_song"))
    remaining = int(status.get("seconds_remaining", -1))
    if not current or not 0 < remaining <= lead:
        return {}
    sections = [live.get(k, []) for k in ("leadIn", "mainPlaylist", "leadOut")]
    if not all(isinstance(s, list) for s in sections):
        return {}
    entries = [e for section in sections for e in section]
    i = int(p["index"]) - 1
    if int(p["count"]) != len(entries) or not 0 <= i < len(entries):
        return {}
    # Match the current item and require the immediately following entry to be
    # a simple enabled, fixed media item. No filename-based search or guessing.
    if entry_media(entries[i]) != current:
        return {}
    actual = entry_media(live.get("currentEntry", {}))
    if actual and actual != current:
        return {}
    # A known unlimited, fixed-order repeat wraps to the first main item.
    # Shuffle mode 2 draws a new order at the boundary: never predict it.
    main_start, main_end = len(sections[0]), len(sections[0]) + len(sections[1])
    repeat = str(status.get("repeat_mode", "0")).lower() in ("1", "true")
    if i == main_end-1 and repeat:
        if str(live.get("repeat", "0")).lower() not in ("1", "true") or int(live.get("random", -1)) not in (0, 1):
            return {}
        if "loopCount" not in live or int(live["loopCount"]) != 0:
            return {}
        j = main_start
    else:
        j = i+1
    if j >= len(entries):
        return {}
    upcoming = entry_media(entries[j])
    if not upcoming or upcoming == current:
        return {}
    return {"current": current, "next": upcoming, "remaining": remaining}

def atomic_write(value):
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", dir=OUTPUT.parent, prefix=".xl-next-", delete=False) as f:
        tmp = Path(f.name)
        try:
            json.dump(value, f, separators=(",", ":"))
            f.flush()
            os.chmod(tmp, 0o644)
            os.replace(tmp, OUTPUT)
        finally:
            tmp.unlink(missing_ok=True)

def sample(options):
    if options.get("next_song_preload", True) is False:
        return {}
    host = options.get("fpp_address") or (read_json(IMPORT).get("host") if IMPORT.exists() else "")
    if not host:
        return {}
    lead = max(5, min(120, int(options.get("preload_lead_seconds", 30))))
    status = get(host, "/api/fppd/status")
    if str(status.get("status_name", "")).lower() != "playing" or not 0 < int(status.get("seconds_remaining", -1)) <= lead:
        return {}
    live = get(host, "/api/fppd/playlist/config")
    after = get(host, "/api/fppd/status")
    if identity(status) != identity(after):
        return {}
    result = resolve(after, live, lead)
    if result:
        music = Path(options["music_dir"]).resolve()
        path = music / result["next"]
        if path.is_symlink() or not path.is_file():
            return {}
    return result

def main():
    atomic_write({})
    while True:
        try:
            value = sample(read_json(OPTIONS))
        except (OSError, ValueError, TypeError, KeyError, AttributeError):
            value = {}
        value["updatedAt"] = int(time.time())
        try:
            atomic_write(value)
        except OSError:
            pass
        time.sleep(2)

if __name__ == "__main__":
    main()
