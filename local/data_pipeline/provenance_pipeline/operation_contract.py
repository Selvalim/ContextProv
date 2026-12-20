"""Shared operation payload construction and stable local indexing."""
from __future__ import annotations

from typing import Any

from .common import json_format

OPERATION_SCHEMA = "operation-normalization-v0.7"


def content_item(
    content_id: str,
    content: Any,
    carrier_type: str,
    carrier_name: str,
    raw_payload_ref: str | None = None,
    raw_item_ref: str | None = None,
    content_format: str | None = None,
) -> dict[str, Any]:
    if carrier_type == "developer":
        normalized_carrier = "developer_instruction"
    elif carrier_type == "system":
        normalized_carrier = "system_instruction"
    elif carrier_type == "user":
        normalized_carrier = "user_message"
    elif carrier_type in {"agent", "assistant"}:
        normalized_carrier = "assistant_message" if "output" in carrier_name or "response" in carrier_name else "conversation_message"
    elif carrier_type == "model":
        normalized_carrier = "assistant_message"
    elif carrier_type == "message_function":
        normalized_carrier = "agent_message"
    elif carrier_type == "tool":
        normalized_carrier = "tool_request" if "request" in carrier_name else "tool_result"
    elif carrier_type == "harness" and "tool definition" in carrier_name:
        normalized_carrier = "tool_definition"
    elif carrier_type in {"harness", "runtime", "trace"}:
        normalized_carrier = "runtime_context"
    else:
        normalized_carrier = "other"
    opaque = False
    if isinstance(content, dict):
        opaque = isinstance(content.get("encrypted_content"), str) or any(
            isinstance(part, dict)
            and (
                part.get("type") == "encoded"
                or part.get("label") == "encrypted_content"
            )
            for part in content.get("content", [])
            if isinstance(content.get("content"), list)
        )
    return {
        "content_id": content_id,
        "content": content,
        "carrier": {"type": normalized_carrier, "name": carrier_name},
        "source": {
            "type": carrier_type,
            "name": carrier_name,
            "agent_id": None,
            "resource_name": None,
            "trace_ref": raw_payload_ref + (f"#{raw_item_ref}" if raw_item_ref else "") if raw_payload_ref else raw_item_ref,
        },
        "format": content_format or ("opaque" if opaque else json_format(content)),
        "raw_payload_ref": raw_payload_ref,
        "raw_item_ref": raw_item_ref,
    }


def reindex_items(operation: dict[str, Any]) -> None:
    op_id = operation["operation_id"]
    for location in ("input", "output"):
        prefix = "I" if location == "input" else "O"
        for index, item in enumerate(operation[location]):
            item["content_id"] = f"{op_id}{prefix}{index}"
            item[f"{location}_id"] = item["content_id"]
            item["order"] = index
