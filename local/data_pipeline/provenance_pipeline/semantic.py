"""Recorded transport decoding and effect-owned resource candidates.

Semantic unit segmentation is exclusively supplied by validated analyst input.
"""
from __future__ import annotations

import json
import re
from typing import Any

_MESSAGE_ENVELOPE_KEYS = {"author", "recipient", "other_recipients", "trigger_turn", "content"}
_MESSAGE_ITEM_KEYS = {"content", "text", "type", "phase", "role"}
_SUBAGENT_NOTIFICATION = re.compile(
    r"^\s*<subagent_notification>\s*(\{.*\})\s*</subagent_notification>\s*$",
    re.DOTALL,
)


def _routing_address(value: Any) -> bool:
    return isinstance(value, str) or (
        isinstance(value, dict) and set(value) == {"agent_id"} and isinstance(value["agent_id"], str)
    )


def _message_body(value: Any) -> str | None:
    if (
        isinstance(value, dict)
        and {"author", "recipient", "content"} <= value.keys() <= _MESSAGE_ENVELOPE_KEYS
        and isinstance(value["content"], str)
        and _routing_address(value["author"])
        and _routing_address(value["recipient"])
        and isinstance(value.get("other_recipients", []), list)
        and all(_routing_address(address) for address in value.get("other_recipients", []))
        and isinstance(value.get("trigger_turn", False), bool)
    ):
        return value["content"]
    return None


def _decoded_message_envelope(value: Any) -> tuple[Any, str | None]:
    """Decode only a known single-body transport envelope, preserving all others.

    A semantic sibling, multiple content parts, or unknown envelope field must
    remain in the complete source instead of disappearing behind one text field.
    Recognized routing metadata remains in the immutable operation occurrence.
    """
    if isinstance(value, str):
        match = _SUBAGENT_NOTIFICATION.fullmatch(value)
        if match:
            try:
                decoded = json.loads(match.group(1))
            except json.JSONDecodeError:
                decoded = None
            if isinstance(decoded, dict) and set(decoded) == {"agent_path", "status"} and isinstance(decoded["agent_path"], str):
                status = decoded["status"]
                if isinstance(status, dict) and len(status) == 1:
                    for name in ("completed", "failed", "errored", "cancelled"):
                        if isinstance(status.get(name), str):
                            return status[name], f"$.subagent_notification.status.{name}"
    body = _message_body(value)
    if body is not None:
        return body, "$.content"
    if not isinstance(value, dict) or not value.keys() <= _MESSAGE_ITEM_KEYS:
        return value, None
    if isinstance(value.get("text"), str) and "content" not in value:
        text, field_path = value["text"], "$.text"
    elif isinstance(value.get("content"), list) and len(value["content"]) == 1 and "text" not in value:
        part = value["content"][0]
        if not isinstance(part, dict) or not part.keys() <= {"text", "type"} or not isinstance(part.get("text"), str):
            return value, None
        text, field_path = part["text"], "$.content[0].text"
    else:
        return value, None
    try:
        decoded = json.loads(text)
    except json.JSONDecodeError:
        return value, None
    body = _message_body(decoded)
    return (body, f"{field_path}::decoded.content") if body is not None else (value, None)


def resource_candidate(resource_name: str, label: str, content: str, mapping: dict[str, Any], semantic_suffix: str = "") -> dict[str, Any]:
    return {
        "semantic_key": f"resource:{resource_name}{semantic_suffix}",
        "label": label,
        "subtype": "file",
        "title": resource_name.rsplit("/", 1)[-1],
        "content": content,
        "resource_name": resource_name,
        "tool_name": None,
        "raw_content_mappings": [mapping],
        "mas_attributes": {},
    }
