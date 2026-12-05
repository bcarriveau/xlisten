#!/usr/bin/env python3
"""Checks the repo the way Home Assistant's Supervisor reads an app repository.

Rules copied from supervisor/store/data.py + store/validate.py + apps/validate.py (2026):
 * repository.yaml at the repo root: name required, url (valid URL) and maintainer optional.
 * every config.{yaml,yml,json} found by glob("**/config.*"), skipping any path part that starts
   with "." or equals "rootfs", is an app.  Exactly one is expected here.
 * app config: name/version/slug/description/arch required; slug [-_.A-Za-z0-9]+; arch in the allowed
   list; map entries match RE_VOLUME; schema entries match the option-type grammar; every option has
   a schema entry and its default value fits it.
Also checks the build context (Dockerfile COPY sources exist, build.yaml), CRLF-free, version agreement.
Needs: python3 + pyyaml.  Run: python3 test/addon-repo-check.py
"""
import pathlib, re, sys, yaml
root = pathlib.Path(__file__).resolve().parent.parent
bad = []
def fail(m): bad.append(m); print("FAIL:", m)
def ok(m): print("ok:  ", m)

# --- repository.yaml
rf = [p for p in root.glob("repository.*") if p.suffix in (".yaml", ".yml", ".json")]
if len(rf) != 1: fail("need exactly one repository.yaml at repo root, found %s" % rf)
else:
    r = yaml.safe_load(rf[0].read_text())
    if not isinstance(r.get("name"), str) or not r["name"]: fail("repository.yaml: name (string) is required")
    if "url" in r and not re.match(r"^https?://[^\s/]+\.[^\s/]+", str(r["url"])): fail("repository.yaml: bad url")
    if "maintainer" in r and not isinstance(r["maintainer"], str): fail("repository.yaml: maintainer must be a string")
    ok("repository.yaml: %s" % {k: r[k] for k in ("name", "url", "maintainer") if k in r})

# --- discover apps like the Supervisor
apps = [p for p in root.glob("**/config.*")
        if p.suffix in (".json", ".yaml", ".yml")
        and not [x for x in p.relative_to(root).parts if x.startswith(".") or x == "rootfs"]
        and "node_modules" not in p.parts]
print("discovered by glob('**/config.*'):", [str(p.relative_to(root)) for p in apps])
if len(apps) != 1: fail("expected exactly 1 app, found %d" % len(apps))
if not apps: sys.exit(1)
cfgp = apps[0]; d = cfgp.parent; c = yaml.safe_load(cfgp.read_text())
if d.parent != root: fail("app folder should sit directly under the repo root")

for k in ("name", "version", "slug", "description", "arch"):
    if k not in c: fail("config.yaml: missing %s" % k)
if not re.fullmatch(r"[-_.A-Za-z0-9]+", str(c.get("slug", ""))): fail("bad slug")
if not isinstance(c.get("version"), str): fail("version must be a quoted string")
elif not re.fullmatch(r"[0-9]+(\.[0-9]+)*", c["version"]): fail("odd version %r" % c["version"])
allowed_arch = {"aarch64", "amd64", "armhf", "armv7", "i386"}
if not set(c.get("arch", [])) <= allowed_arch: fail("bad arch %s" % c.get("arch"))
if c.get("startup", "application") not in {"initialize", "system", "services", "application", "once"}: fail("bad startup")
if c.get("boot", "auto") not in {"auto", "manual", "manual_only"}: fail("bad boot")
if "url" in c and not str(c["url"]).startswith("http"): fail("bad url")
if "image" in c: fail("'image' is set: the Supervisor would try to pull it instead of building locally")
vol = re.compile(r"^(data|config|ssl|local_apps|addons|backup|share|media|homeassistant_config|all_app_configs|all_addon_configs|app_config|addon_config)(?::(rw|ro))?$")
for m in c.get("map", []):
    if not (isinstance(m, dict) or vol.match(m)): fail("bad map entry %r" % m)

# The importer writes temporary audio and publishes it in the selected music folder.
if (d / "rootfs/usr/local/bin/playlist-import.py").exists():
    for required in ("media:rw", "share:rw", "ssl:ro"):
        if required not in c.get("map", []):
            fail("playlist importer requires explicit mount " + required)

elem = re.compile(r"^(?:str|bool|float|int|password|email|url|port|match\(.*\)|list\(.+\)|device(?:\(.+\))?)(?:\((?:-?\d+(?:\.\d+)?)?,?(?:-?\d+(?:\.\d+)?)?\))?\??$")
opts, sch = c.get("options", {}), c.get("schema", {})
for k in opts:
    if k not in sch: fail("option %s has no schema entry" % k)
for k, t in sch.items():
    if not isinstance(t, str) or not elem.match(t): fail("schema %s: unsupported type %r" % (k, t)); continue
    v = opts.get(k); base = t.rstrip("?")
    if k not in opts and not t.endswith("?"): fail("schema %s is required but has no default in options" % k)
    if v is None: continue
    m = re.match(r"int\((-?\d+),(-?\d+)\)", base)
    if base.startswith("int") and (type(v) is not int or (m and not int(m[1]) <= v <= int(m[2]))): fail("option %s=%r does not fit %s" % (k, v, t))
    if base == "bool" and type(v) is not bool: fail("option %s=%r is not bool" % (k, v))
    if base == "port" and not (type(v) is int and 1 <= v <= 65535): fail("option %s=%r is not a port" % (k, v))
    if base == "str" and not isinstance(v, str): fail("option %s=%r is not str" % (k, v))
ok("config.yaml %s v%s: %d options, schema fits" % (c["slug"], c["version"], len(opts)))

# --- build context
df = d / "Dockerfile"
if not df.exists(): fail("no Dockerfile in the app folder")
else:
    txt = df.read_text()
    for src in re.findall(r"^COPY\s+(\S+)\s+\S+", txt, re.M):
        if not (d / src).exists(): fail("Dockerfile COPY source missing: %s" % src)
    if 'sed -i "s/\\r$//"' not in txt: fail("Dockerfile no longer strips CR")
    else: ok("Dockerfile: COPY sources exist, CR strip present")
    if not re.search(r"^ARG BUILD_FROM", txt, re.M) or "FROM ${BUILD_FROM}" not in txt: fail("Dockerfile must use BUILD_FROM")
for f in ("DOCS.md", "CHANGELOG.md", "icon.png", "rootfs/run.sh"):
    if not (d / f).exists(): fail("missing %s" % f)
for p in d.rglob("*"):
    if p.is_file() and p.suffix in (".sh", ".yaml", ".md") and b"\r" in p.read_bytes(): fail("CRLF in %s (git/Windows copy?) -- Dockerfile strips it, but avoid" % p.relative_to(root))
if not (d / "rootfs/run.sh").read_text().startswith("#!"): fail("run.sh has no shebang")

# --- version agreement
sv = re.search(r'PHONESYNC_VERSION\s+"([^"]+)"', (root / "server/phonesync-server.cpp").read_text())
if not sv or sv[1] != c["version"]: fail("server PHONESYNC_VERSION %s != config.yaml %s" % (sv and sv[1], c["version"]))
if not re.search(r"^##\s*%s\b" % re.escape(c["version"]), (d / "CHANGELOG.md").read_text(), re.M): fail("CHANGELOG has no entry for %s" % c["version"])
else: ok("version %s agrees across config.yaml, server, CHANGELOG" % c["version"])

print("\nRESULT:", "FAIL (%d)" % len(bad) if bad else "PASS")
sys.exit(1 if bad else 0)
