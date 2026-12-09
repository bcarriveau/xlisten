#!/usr/bin/env python3
"""Render the opt-in public listener; reject unsafe paths and port conflicts."""
import sys
from pathlib import Path

def render(template, public_port, https_port, backend_port, cert, key, music):
    port = int(public_port)
    if not 1024 <= port <= 65535 or port in (int(https_port), int(backend_port), 8098, 18098):
        raise ValueError("public_https_port must be 1024–65535 and distinct from local HTTPS, HTTP, setup and visitor-control ports")
    def quoted(path):
        path = str(path)
        if any(c in path for c in '"\\$;\r\n\x00'):
            raise ValueError("Unsupported character in public listener file path")
        return '"' + path + '"'
    root = Path(music).resolve(strict=True)
    if not root.is_dir() or not any(root.is_relative_to(Path(p)) for p in ("/media", "/share")):
        raise ValueError("Cellular music_dir must be a directory under /media or /share")
    # Put the capture variable inside the quoted alias, not outside it.
    replacements = {"PUBLIC_PORT": str(port), "CERT": quoted(cert), "KEY": quoted(key),
                    "MUSIC": quoted(str(root))[:-1], "BACKEND": "127.0.0.1:" + str(int(backend_port))}
    for name, value in replacements.items():
        if name == "MUSIC":
            template = template.replace("%%MUSIC%%/$1;", value + '/$1";')
        else:
            template = template.replace("%%" + name + "%%", value)
    if "%%" in template:
        raise ValueError("Unresolved public nginx template variable")
    return template

if __name__ == "__main__":
    template, output, *args = sys.argv[1:]
    Path(output).write_text(render(Path(template).read_text(), *args), encoding="utf-8")
