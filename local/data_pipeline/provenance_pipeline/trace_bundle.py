from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .common import read_json, read_jsonl


@dataclass
class TraceBundle:
    root: Path
    state: dict[str, Any]
    raw_events: list[dict[str, Any]]

    @classmethod
    def load(cls, root: Path) -> "TraceBundle":
        state_path = root / "state.json"
        trace_path = root / "trace.jsonl"
        if not state_path.is_file() or not trace_path.is_file():
            raise FileNotFoundError(
                f"Expected state.json and trace.jsonl under {root}"
            )
        return cls(root=root, state=read_json(state_path), raw_events=read_jsonl(trace_path))

    def payload(self, raw_payload_id: str | None) -> Any:
        if not raw_payload_id:
            return None
        metadata = self.state.get("raw_payloads", {}).get(raw_payload_id)
        if metadata and metadata.get("path"):
            path = self.root / metadata["path"]
        else:
            suffix = raw_payload_id.split(":")[-1]
            path = self.root / "payloads" / f"{suffix}.json"
        if not path.is_file():
            return None
        return read_json(path)

    def payload_ref(self, raw_payload_id: str | None, suffix: str = "") -> str | None:
        if not raw_payload_id:
            return None
        metadata = self.state.get("raw_payloads", {}).get(raw_payload_id)
        relative = metadata.get("path") if metadata else None
        if not relative:
            relative = f"payloads/{raw_payload_id.split(':')[-1]}.json"
        return relative + suffix

    def event_seq_by(self, event_type: str, id_field: str) -> dict[str, int]:
        output: dict[str, int] = {}
        for event in self.raw_events:
            payload = event.get("payload", {})
            if payload.get("type") != event_type:
                continue
            value = payload.get(id_field)
            if value is not None:
                output[str(value)] = int(event["seq"])
        return output

    @property
    def conversation_items(self) -> dict[str, dict[str, Any]]:
        return self.state.get("conversation_items", {})

    @property
    def threads(self) -> dict[str, dict[str, Any]]:
        return self.state.get("threads", {})
