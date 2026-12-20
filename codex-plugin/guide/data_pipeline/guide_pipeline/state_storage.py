"""In-memory native snapshots with per-snapshot JSON input and output.

The reader returns an owned document. Validators and projections read it without
mutating it; authors copy snapshots before changing their contents.
"""
from __future__ import annotations

import hashlib
import gzip
import json
import math
from collections.abc import Iterator
from decimal import Decimal
from pathlib import Path
from typing import Any, BinaryIO


def json_chunks(value: Any, *, sort_keys: bool = False) -> Iterator[bytes]:
    """Match compact json.dumps bytes, without constructing a whole native file."""
    options = {"ensure_ascii": False, "allow_nan": False, "separators": (",", ":"), "sort_keys": sort_keys}
    if isinstance(value, dict) and isinstance(value.get("states"), list):
        yield b"{"
        for index, key in enumerate(sorted(value) if sort_keys else value):
            if index:
                yield b","
            yield json.dumps(key, **options).encode("utf-8") + b":"
            if key == "states":
                yield b"["
                for position, state in enumerate(value[key]):
                    if position:
                        yield b","
                    yield json.dumps(state, **options).encode("utf-8")
                yield b"]"
            else:
                yield json.dumps(value[key], **options).encode("utf-8")
        yield b"}"
    elif isinstance(value, list):
        yield b"["
        for index, item in enumerate(value):
            if index:
                yield b","
            yield json.dumps(item, **options).encode("utf-8")
        yield b"]"
    else:
        yield json.dumps(value, **options).encode("utf-8")


def write_json(handle: BinaryIO, value: Any) -> None:
    handle.writelines(json_chunks(value))
    handle.write(b"\n")


def read_states(path: Path) -> dict[str, Any]:
    """Parse complete snapshots once; returned dictionaries belong to the caller."""
    import ijson

    try:
        return _read_states(path)
    except (ijson.JSONError, StopIteration) as failure:
        raise ValueError(f"Invalid native state JSON in {path}: {failure}") from failure


def _native_value(value: Any) -> Any:
    if not isinstance(value, Decimal):
        return value
    number = float(value)
    if not math.isfinite(number):
        raise ValueError("Native state JSON number is outside the finite float range")
    return number


def _read_states(path: Path) -> dict[str, Any]:
    import ijson

    # Share immutable decoded strings across snapshots, never mutable containers.
    strings: dict[str, str] = {}
    def native(value):
        value = _native_value(value)
        if isinstance(value, str):
            return strings.setdefault(value, value)
        return value
    result: dict[str, Any] = {}
    states: list[dict[str, Any]] = []
    with open_native_state(path) as handle:
        events = iter(ijson.parse(handle, use_float=False))
        if next(events, None) != ("", "start_map", None):
            raise ValueError("Native states must be a JSON object")
        for prefix, event, value in events:
            if prefix == "" and event == "end_map":
                break
            if prefix != "" or event != "map_key" or value in result:
                raise ValueError("Invalid or duplicate native state document field")
            key = value
            first = next(events)
            if key == "states":
                if first != ("states", "start_array", None):
                    raise ValueError("Native states must be an array")
                for prefix, event, value in events:
                    if prefix == "states" and event == "end_array":
                        break
                    if (prefix, event) != ("states.item", "start_map"):
                        raise ValueError("Native snapshot must be an object")
                    builder = ijson.common.ObjectBuilder()
                    builder.event(event, value)
                    depth = 1
                    for _, event, value in events:
                        builder.event(event, native(value))
                        depth += (event in {"start_map", "start_array"}) - (event in {"end_map", "end_array"})
                        if depth == 0:
                            break
                    states.append(builder.value)
                result[key] = states
            else:
                builder = ijson.common.ObjectBuilder()
                _, event, value = first
                builder.event(event, native(value))
                depth = int(event in {"start_map", "start_array"})
                while depth:
                    _, event, value = next(events)
                    builder.event(event, native(value))
                    depth += (event in {"start_map", "start_array"}) - (event in {"end_map", "end_array"})
                result[key] = builder.value
        if next(events, None) is not None:
            raise ValueError("Trailing native state document content")
    if "states" not in result:
        raise ValueError("Missing native states array")
    return result


def facts_fingerprint(state_data: dict[str, Any]) -> str:
    """Hash the existing canonical contract, omitting only link descriptions."""
    digest = hashlib.sha256()
    options = {"sort_keys": True, "ensure_ascii": False, "separators": (",", ":"), "allow_nan": False}
    digest.update(b"{")
    for index, key in enumerate(sorted(state_data)):
        if index:
            digest.update(b",")
        digest.update(json.dumps(key, **options).encode("utf-8") + b":")
        if key != "states":
            digest.update(json.dumps(state_data[key], **options).encode("utf-8"))
            continue
        digest.update(b"[")
        for position, state in enumerate(state_data[key]):
            if position:
                digest.update(b",")
            facts = {**state}
            if "global" in state:
                facts["global"] = {**state["global"]}
            for container, field in ((facts, "links_from_previous_state"), (facts.get("global", {}), "provenance_links")):
                if field in container:
                    container[field] = [{k: v for k, v in link.items() if k != "description"} for link in container[field]]
            digest.update(json.dumps(facts, **options).encode("utf-8"))
        digest.update(b"]")
    digest.update(b"}")
    return digest.hexdigest()


def read_state_array(path: Path) -> list[dict[str, Any]]:
    """Read the frontend array without a whole-file string or duplicate text."""
    import ijson
    strings: dict[str, str] = {}
    result = []
    with open_native_state(path) as handle:
        events = iter(ijson.parse(handle, use_float=False))
        if next(events, None) != ("", "start_array", None):
            raise ValueError("Frontend states must be an array")
        ended = False
        for prefix, event, value in events:
            if (prefix, event) == ("", "end_array"):
                ended = True
                break
            if (prefix, event) != ("item", "start_map"):
                raise ValueError("Frontend snapshot must be an object")
            builder = ijson.common.ObjectBuilder()
            builder.event(event, value)
            depth = 1
            for _, event, value in events:
                value = _native_value(value)
                if isinstance(value, str):
                    value = strings.setdefault(value, value)
                builder.event(event, value)
                depth += (event in {"start_map", "start_array"}) - (event in {"end_map", "end_array"})
                if depth == 0:
                    break
            if depth:
                raise ValueError("Incomplete frontend snapshot")
            result.append(builder.value)
        if not ended or next(events, None) is not None:
            raise ValueError("Incomplete or trailing frontend state document")
    return result


def open_native_state(path):
    handle = path.open("rb")
    magic = handle.read(2)
    handle.seek(0)
    if magic == b"\x1f\x8b":
        handle.close()
        return gzip.open(path, "rb")
    return handle
