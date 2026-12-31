#!/usr/bin/env python3
"""Nightly backup of the stack, run by cron on leosrv. Usage: backup.py <service uuid>

Leaves two things beside itself:

  db/<date>.dump          the public schema, pg_dump's custom format
  db/<date>.objects.json  what the file store held at that moment
  files/                  the files themselves, each one once

Storage writes every upload under a name of its own and never changes it, so one
growing folder serves every night's dump. A file goes once no kept dump lists it.
The content type sits in an extended attribute that this copy does not carry; the
list has it, and `restore.mjs` uploads from the two together.
"""
import datetime, json, os, pathlib, re, subprocess, sys

KEEP = 30
uuid = sys.argv[1]
if not re.fullmatch(r"[a-z0-9]{20,30}", uuid):
    sys.exit("not a service uuid")
os.umask(0o077)
here = pathlib.Path(__file__).resolve().parent
db, files = here / "db", here / "files"
db.mkdir(exist_ok=True)
files.mkdir(exist_ok=True)
day = datetime.date.today().isoformat()


def run(*command, **kw):
    return subprocess.run(command, check=True, **kw)


part = db / f"{day}.part"
with part.open("wb") as out:
    run("docker", "exec", f"db-{uuid}", "pg_dump", "-U", "postgres", "-Fc", "-n", "public", "postgres", stdout=out)
listing = run(
    "docker", "exec", f"db-{uuid}", "psql", "-U", "postgres", "-At", "-c",
    "select coalesce(json_agg(json_build_object('bucket', bucket_id, 'name', name, 'version', version,"
    " 'size', (metadata->>'size')::bigint, 'type', metadata->>'mimetype',"
    " 'cache', metadata->>'cacheControl')), '[]') from storage.objects",
    stdout=subprocess.PIPE,
).stdout

tar = subprocess.Popen(
    ["docker", "exec", f"storage-{uuid}", "tar", "-C", "/var/lib/storage/files/track-tale", "-cf", "-", "."],
    stdout=subprocess.PIPE,
)
run("tar", "-C", str(files), "--skip-old-files", "-xf", "-", stdin=tar.stdout)
if tar.wait() != 0:
    sys.exit("reading the file store failed")


def path(o):
    return f"{o['bucket']}/{o['name']}/{o['version']}"


# A backup nobody checked is a hope. Only a complete one gets its final name.
objects = json.loads(listing)
missing = [path(o) for o in objects if not (files / path(o)).is_file() or (files / path(o)).stat().st_size != o["size"]]
if missing:
    sys.exit(f"{len(missing)} files missing or incomplete, e.g. {missing[0]}")
with part.open("rb") as dump:
    run("docker", "exec", "-i", f"db-{uuid}", "pg_restore", "-l", stdin=dump, stdout=subprocess.DEVNULL)
(db / f"{day}.objects.json").write_bytes(listing)
part.rename(db / f"{day}.dump")

dumps = sorted(db.glob("????-??-??.dump"))
for old in dumps[:-KEEP]:
    old.unlink()
    old.with_suffix(".objects.json").unlink(missing_ok=True)
kept = {path(o) for d in dumps[-KEEP:] for o in json.loads(d.with_suffix(".objects.json").read_text())}
for f in files.rglob("*"):
    if f.is_file() and str(f.relative_to(files)) not in kept:
        f.unlink()

print(f"{datetime.datetime.now():%F %T} ok: {len(objects)} files, dump {(db / f'{day}.dump').stat().st_size / 1e6:.1f} MB")
