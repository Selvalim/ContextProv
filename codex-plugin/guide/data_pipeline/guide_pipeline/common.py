from __future__ import annotations

import copy
import hashlib
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable

LABELS = (
    "goal",
    "instruction",
    "tool",
    "state",
    "memory",
    "external_knowledge",
    "artifact",
)

# Serialize Guide labels as frontend roles; this is not an annotation parser.
FRONTEND_ROLES = {
    "goal": "c_goal",
    "instruction": "c_instr",
    "tool": "c_tools",
    "state": "c_state",
    "memory": "c_mem",
    "external_knowledge": "c_know",
    "artifact": "c_artifact",
}

def read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def read_jsonl(path: Path) -> list[dict[str, Any]]:
    values: list[dict[str, Any]] = []
    with path.open(encoding="utf-8") as handle:
        for line_number, line in enumerate(handle, 1):
            if not line.strip():
                continue
            value = json.loads(line)
            if not isinstance(value, dict):
                raise ValueError(f"{path}:{line_number} is not a JSON object")
            values.append(value)
    return values


def write_json(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(value, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )


def clone(value: Any) -> Any:
    # JSON trees contain no cycles. Copy containers without duplicating text.
    if type(value) is dict:
        return {key: clone(item) for key, item in value.items()}
    if type(value) is list:
        return [clone(item) for item in value]
    if value is None or type(value) in (str, int, float, bool):
        return value
    return copy.deepcopy(value)


def iso_time(unix_ms: int | float | None) -> str | None:
    if unix_ms is None:
        return None
    return datetime.fromtimestamp(float(unix_ms) / 1000, tz=timezone.utc).isoformat(
        timespec="milliseconds"
    ).replace("+00:00", "Z")


def canonical_text(value: Any) -> str:
    if isinstance(value, str):
        return re.sub(r"\s+", " ", value).strip()
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def digest(value: Any, length: int = 16) -> str:
    return hashlib.sha256(canonical_text(value).encode("utf-8")).hexdigest()[:length]


def compact_preview(value: Any, limit: int = 220) -> str:
    text = canonical_text(value)
    if len(text) <= limit:
        return text
    return text[: limit - 1].rstrip() + "…"


def json_format(value: Any) -> str:
    return "text" if isinstance(value, str) else "json"


def item_text(value: Any) -> str:
    if isinstance(value, str):
        return value
    if isinstance(value, (int, float, bool)) or value is None:
        return json.dumps(value, ensure_ascii=False)
    if isinstance(value, list):
        return "\n".join(item_text(item) for item in value)
    if not isinstance(value, dict):
        return str(value)

    if isinstance(value.get("text"), str):
        return value["text"]
    if isinstance(value.get("output"), str):
        return value["output"]
    content = value.get("content")
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for part in content:
            if isinstance(part, dict):
                for key in ("text", "input_text", "output_text", "content"):
                    if isinstance(part.get(key), str):
                        parts.append(part[key])
                        break
            elif isinstance(part, str):
                parts.append(part)
        if parts:
            return "\n".join(parts)
    return json.dumps(value, ensure_ascii=False, sort_keys=True)


def parse_json_string(value: Any) -> Any:
    if not isinstance(value, str):
        return value
    try:
        return json.loads(value)
    except json.JSONDecodeError:
        return value


def unique(values: Iterable[str]) -> list[str]:
    seen: set[str] = set()
    output: list[str] = []
    for value in values:
        if value and value not in seen:
            seen.add(value)
            output.append(value)
    return output


def normalize_resource_name(value: str, scenario_root: str | None = None) -> str:
    text = value.strip().strip("'\"`()[]{}:,;")
    text = text.replace("\\", "/")
    if scenario_root:
        scenario = scenario_root.rstrip("/") + "/"
        marker = scenario.replace("\\", "/")
        if marker in text:
            text = text.split(marker, 1)[1]
    # Raw traces retain the original machine's absolute scenario directory.
    # Canonical Guide datasets use the scenario-visible roots so that the same
    # resource keeps one identity when the trace is rebuilt elsewhere.
    visible_root = re.search(
        r"(?:^|/)(input|workspace|output|scripts|SUBMISSION)(?=/|$)",
        text,
    )
    if visible_root:
        text = text[visible_root.start(1) :]
    else:
        # Some raw runs were executed from a sibling ``scenarios/<id>`` tree
        # rather than the catalog's current scenario path.  Strip that
        # machine-specific prefix while retaining any scenario-relative path.
        scenario_path = re.search(r"(?:^|/)scenarios/[^/]+(?:/(.*))?$", text)
        if scenario_path:
            text = scenario_path.group(1) or "."
    text = re.sub(r"^\./", "", text)
    return text
