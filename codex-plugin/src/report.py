"""Write one offline report. Trace strings never enter executable HTML."""

import base64
import gzip
import json
import os
import shutil
import tempfile
from pathlib import Path

DIST = Path(__file__).resolve().parents[1] / "dist"
FILES = {
    "description": "run_description.json",
    "operations": "operations.json",
    "actions": "actions.provenance.json",
}


def write_snapshots(states, out):
    def encode(obj):
        return json.dumps(obj, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()

    index = {}
    out.write(b"[")
    for pos, state in enumerate(states):
        if pos:
            out.write(b",")
        for pool in [state["global"], *state["agents"]]:
            for field in ("units", "snapshot_units"):
                if field in pool:
                    pool[field] = [index.setdefault(encode(unit), len(index)) for unit in pool[field]]
        out.write(encode(state))
    out.write(b'],"unitTable":[')
    for pos, unit in enumerate(index):
        if pos:
            out.write(b",")
        out.write(unit)
    out.write(b"]")


def pack(folder, destination, diagnosis):
    with gzip.open(destination, "wb", compresslevel=5) as out:
        # snapshots.json already contains both states and unitTable.
        with (folder / "snapshots.json").open("rb") as source:
            source.seek(-1, os.SEEK_END)
            if source.read(1) != b"}":
                raise ValueError("Incomplete snapshots")
            source.seek(0)
            remaining = os.fstat(source.fileno()).st_size - 1
            while remaining:
                part = source.read(min(remaining, 1048576))
                if not part:
                    raise ValueError("Incomplete snapshots")
                out.write(part)
                remaining -= len(part)
        for key, name in FILES.items():
            out.write(b"," + json.dumps(key).encode() + b":")
            with (folder / name).open("rb") as source:
                shutil.copyfileobj(source, out)
        if diagnosis is not None:
            out.write(b',"diagnosis":' + json.dumps(diagnosis, allow_nan=False).encode())
        out.write(b"}")


def render(payload, destination):
    destination.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=destination.parent, delete=False) as out:
        try:
            out.write(b"""<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; base-uri 'none'; form-action 'none'">
<title>ContextProv</title><style>""")
            out.write((DIST / "viewer.css").read_bytes())
            out.write(
                b'</style></head><body><div id="root">Opening ContextProv...</div><script type="application/octet-stream" id="session">'
            )
            with payload.open("rb") as data:
                while part := data.read(3 * 65536):
                    out.write(base64.b64encode(part))
            out.write(b"</script><script>")
            out.write((DIST / "viewer.js").read_bytes().replace(b"</script", b"<\\/script"))
            out.write(b"</script></body></html>")
            out.close()
            os.replace(out.name, destination)
        finally:
            Path(out.name).unlink(missing_ok=True)
