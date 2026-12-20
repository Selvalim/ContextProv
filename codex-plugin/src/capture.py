"""Select a Codex rollout and its recorded child sessions without resuming them."""

import json
import os
import re
from pathlib import Path

ID = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}")


def metadata(path):
    with path.open("rb") as stream:
        record = json.loads(stream.readline())
    if record.get("type") != "session_meta":
        raise ValueError("Expected a Codex rollout beginning with session_meta")
    data = record["payload"]
    if not ID.fullmatch(data["id"]) or not data.get("cwd"):
        raise ValueError("Invalid session ID or missing project path")
    source = data.get("source")
    source = source if isinstance(source, dict) else {}
    sub = source.get("subagent") or source.get("subAgent") or source.get("sub_agent")
    spawn = sub.get("thread_spawn", {}) if isinstance(sub, dict) else {}
    return dict(
        id=data["id"],
        cwd=data["cwd"],
        agentPath=spawn.get("agent_path") or data.get("agent_path"),
        parentId=spawn.get("parent_thread_id") or data.get("parent_thread_id"),
        agent=data.get("agent_nickname") or data.get("agent_role") or spawn.get("agent_nickname"),
    )


def select(target):
    home = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex").expanduser()
    roots = [(home / name).resolve() for name in ("sessions", "archived_sessions")]
    supplied = Path(target).expanduser()
    if supplied.is_file():
        root = supplied.resolve()
        if root.suffix != ".jsonl":
            raise ValueError("Expected a .jsonl rollout")
        if not any(root.is_relative_to(r) for r in roots):
            return [(root, metadata(root))]
    else:
        if not ID.fullmatch(target):
            raise ValueError("Expected a local Codex thread ID or rollout.jsonl path")
        root = None
    files = sorted(
        p
        for r in roots
        for p in r.rglob("rollout-*.jsonl")
        if not p.is_symlink() and p.resolve().is_relative_to(r)
    )
    if root is None:
        matches = [p for p in files if p.name.endswith("-" + target + ".jsonl")]
        if len(matches) != 1 or metadata(matches[0])["id"] != target:
            raise ValueError("Could not uniquely locate this thread. Specify its local rollout file.")
        root = matches[0]
    first = metadata(root)
    children = {}
    for path in files:
        if path == root:
            continue
        try:
            child = metadata(path)
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            continue
        if child["parentId"] and child["cwd"] == first["cwd"]:
            children.setdefault(child["parentId"], []).append((path, child))
    result = [(root, first)]
    seen = {first["id"]}
    for _, parent in result:
        for path, child in children.get(parent["id"], []):
            if child["id"] not in seen:
                result.append((path, child))
                seen.add(child["id"])
    return result


def capture(target, work):
    selected = select(target)
    raw = work / "raw"
    raw.mkdir(mode=0o700)
    for path, meta in selected:
        with path.open("rb") as source, (raw / (meta["id"] + ".jsonl")).open("xb") as out:
            remaining = os.fstat(source.fileno()).st_size
            while remaining:
                line = source.readline(remaining)
                if not line:
                    raise ValueError("Rollout changed while being captured")
                remaining -= len(line)
                if line.strip():
                    try:
                        json.loads(line)
                    except ValueError:
                        if remaining or line.endswith(b"\n"):
                            raise ValueError("Invalid JSON in selected rollout") from None
                        print("Skipped an unfinished final record.", flush=True)
                        break
                out.write(line)
    snapshot = {"id": selected[0][1]["id"], "traces": [{"thread": t} for _, t in selected]}
    (work / "history-snapshot.json").write_text(json.dumps(snapshot), encoding="utf-8")
    return snapshot
