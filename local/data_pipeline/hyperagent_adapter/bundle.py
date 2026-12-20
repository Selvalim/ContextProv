"""Confined, byte-fingerprinted loading; no imported harness code is executed."""
from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .types import ApiRecord, BundlePath, HyperAgentTraceError, SourceRef


OPTIONAL_FILES = (
    "outer_groupchat.json", "agent_chat_messages.json", "baseline_test.json",
    "final_test.json", "task_prompt.txt", "git_diff.patch", "git_status.txt",
    "access_policy.json", "access_policy.snapshot.json", "access_policy.json.audit.jsonl",
    "console.log", "RUN_SUMMARY.md", "trace_analysis.json", "chat_result.json",
)


@dataclass
class HyperAgentBundle:
    root: Path
    manifest: dict[str, Any]
    records: list[ApiRecord]
    documents: dict[str, Any]
    fingerprints: dict[str, str]
    limitations: list[dict[str, Any]] = field(default_factory=list)
    line_records: dict[str, dict[int, dict[str, Any]]] = field(default_factory=dict)

    @classmethod
    def load(cls, root: Path) -> HyperAgentBundle:
        if root.is_symlink() or not root.is_dir():
            raise HyperAgentTraceError(f"Expected a regular bundle directory: {root}")
        root = root.resolve()
        documents: dict[str, Any] = {}
        fingerprints: dict[str, str] = {}
        limitations: list[dict[str, Any]] = []
        records: list[ApiRecord] = []
        line_records: dict[str, dict[int, dict[str, Any]]] = {}
        for name in ("manifest.json", "api_calls.jsonl", *OPTIONAL_FILES):
            relative = BundlePath.parse(name)
            path = root / relative.value
            if path.is_symlink():
                raise HyperAgentTraceError(f"Source must not be a symlink: {name}")
            if not path.exists():
                if name in {"manifest.json", "api_calls.jsonl"}:
                    raise HyperAgentTraceError(f"Missing required source: {name}")
                limitations.append({"code": "missing_optional_source", "source": name})
                continue
            if not path.is_file():
                raise HyperAgentTraceError(f"Expected a regular source file: {name}")
            data = path.read_bytes()
            fingerprints[name] = hashlib.sha256(data).hexdigest()
            if name.endswith(".jsonl"):
                values = []
                line_records[name] = {}
                lines = data.splitlines(keepends=True)
                nonempty = [index for index, line in enumerate(lines) if line.strip()]
                last = nonempty[-1] if nonempty else -1
                for index in nonempty:
                    try:
                        value = json.loads(lines[index])
                    except (json.JSONDecodeError, UnicodeDecodeError) as error:
                        # Only an unterminated final line can be a torn append.
                        if index == last and not lines[index].endswith((b"\n", b"\r")):
                            limitations.append({"code": "truncated_jsonl_tail", "source": name, "line": index + 1, "omitted_bytes": len(lines[index]), "byte_offset": sum(map(len, lines[:index]))})
                            continue
                        raise HyperAgentTraceError(f"{name}:{index + 1}: malformed JSONL record") from error
                    if not isinstance(value, dict):
                        raise HyperAgentTraceError(f"{name}:{index + 1}: expected a JSON object")
                    values.append(value)
                    line_records[name][index + 1] = value
                    if name == "api_calls.jsonl":
                        records.append(ApiRecord(index + 1, value))
                documents[name] = values
            elif name.endswith(".json"):
                try:
                    documents[name] = json.loads(data)
                except (json.JSONDecodeError, UnicodeDecodeError) as error:
                    raise HyperAgentTraceError(f"{name}: malformed JSON") from error
            else:
                try:
                    documents[name] = data.decode("utf-8")
                except UnicodeDecodeError as error:
                    raise HyperAgentTraceError(f"{name}: expected UTF-8 text") from error
        manifest = documents["manifest.json"]
        if not isinstance(manifest, dict):
            raise HyperAgentTraceError("manifest.json must contain an object")
        for name, shape in (("outer_groupchat.json", list), ("agent_chat_messages.json", dict)):
            if name in documents and not isinstance(documents[name], shape):
                raise HyperAgentTraceError(f"{name}: expected {shape.__name__}")
        if not any(record.is_generation for record in records):
            raise HyperAgentTraceError("No recorded generation operations are available")
        return cls(root, manifest, records, documents, fingerprints, limitations, line_records)

    @property
    def run_id(self) -> str:
        # The byte identity is independent of the import destination/root path.
        return "hyperagent-" + self.fingerprints["manifest.json"][:24]

    @property
    def outer_messages(self) -> list[dict[str, Any]]:
        messages = self.documents.get("outer_groupchat.json", [])
        if any(not isinstance(message, dict) for message in messages):
            raise HyperAgentTraceError("outer_groupchat.json contains a non-object message")
        return messages

    def resolve(self, ref: SourceRef) -> Any:
        if ref.line is not None:
            value = self.line_records.get(ref.path.value, {}).get(ref.line)
            if value is None:
                raise HyperAgentTraceError(f"Missing source record: {ref.locator}")
        else:
            value = self.documents[ref.path.value]
        for encoded in ref.pointer.split("/")[1:]:
            part = encoded.replace("~1", "/").replace("~0", "~")
            if isinstance(value, list):
                if not part.isascii() or not part.isdecimal() or (len(part) > 1 and part.startswith("0")):
                    raise HyperAgentTraceError(f"Invalid JSON array pointer: {ref.locator}")
                value = value[int(part)]
            else:
                value = value[part]
        return value
