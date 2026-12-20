"""Lossless, classification-independent sources for offline unit analysis."""
from __future__ import annotations

import hashlib
import json
import math
import re
from dataclasses import dataclass, field
from typing import Any

from .common import clone, digest


class UnitAnalysisError(ValueError):
    """An analyst document cannot be bound to the recorded source."""


@dataclass(frozen=True, order=True)
class SourceId:
    value: str

    @classmethod
    def parse(cls, value: Any) -> SourceId:
        if not isinstance(value, str) or not re.fullmatch(r"SRC-[0-9a-f]{32}", value):
            raise UnitAnalysisError(f"Invalid source identifier: {value!r}")
        return cls(value)

    @classmethod
    def from_text(cls, text: str) -> SourceId:
        # Hash a JSON object: digest(str) intentionally collapses whitespace.
        return cls("SRC-" + digest({"text": text}, length=32))


@dataclass(frozen=True, order=True)
class OccurrenceId:
    value: str

    @classmethod
    def parse(cls, value: Any) -> OccurrenceId:
        if not isinstance(value, str) or not re.fullmatch(r"OCC-[0-9a-f]{32}", value):
            raise UnitAnalysisError(f"Invalid source occurrence identifier: {value!r}")
        return cls(value)

    @classmethod
    def from_location(cls, operation_id: str, content_id: str, location: str, agent_id: str, field_path: str | None) -> OccurrenceId:
        return cls("OCC-" + digest({
            "operation_id": operation_id, "content_id": content_id,
            "location": location, "agent_id": agent_id, "field_path": field_path,
        }, length=32))


@dataclass(frozen=True)
class ContentView:
    text: str
    field_path: str | None
    decoding: tuple[str, ...] = ()
    transport_fields: tuple[str, ...] = ()


def _json_text(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


def _decode_json(value: str) -> Any:
    def unique_members(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
        result = {}
        for name, member in pairs:
            if name in result:
                raise ValueError(f"Duplicate JSON object member: {name}")
            result[name] = member
        return result

    def invalid_constant(value: str) -> None:
        raise ValueError(f"Invalid JSON constant: {value}")

    def finite_float(value: str) -> float:
        result = float(value)
        if not math.isfinite(result):
            raise ValueError(f"JSON number is not representable as a finite float: {value}")
        return result

    return json.loads(value, object_pairs_hook=unique_members, parse_constant=invalid_constant, parse_float=finite_float)


def _child(path: str | None, name: str) -> str:
    return f"{path or '$'}.{name}"


def _structured_view(value: Any, path: str | None, decoding: tuple[str, ...], transport: tuple[str, ...]) -> ContentView:
    return ContentView(_json_text(value), f"{path or '$'}::canonical_json", decoding, transport)


def _is_namespace_definition(value: dict[str, Any]) -> bool:
    if set(value) != {"type", "name", "description", "tools"} or value.get("type") != "namespace":
        return False
    if not isinstance(value["name"], str) or not value["name"] or not isinstance(value["description"], str):
        return False
    children = value["tools"]
    if not isinstance(children, list) or not children:
        return False
    for child in children:
        if not isinstance(child, dict) or set(child) != {"type", "name", "description", "parameters", "strict"}:
            return False
        if child["type"] != "function" or not isinstance(child["name"], str) or not child["name"] or not isinstance(child["description"], str) or not isinstance(child["parameters"], dict) or type(child["strict"]) is not bool:
            return False
    return len({child["name"] for child in children}) == len(children)


def _invocation_views(name: str, arguments: Any, path: str | None, argument_path: str, decoding: tuple[str, ...], transport: tuple[str, ...]) -> list[ContentView]:
    # Canonical structural projections retain invocation names and all arguments.
    # Only the explicitly known message argument is a separate delivered body.
    if isinstance(arguments, str):
        try:
            arguments = _decode_json(arguments)
            argument_path += "::decoded"
        except ValueError:
            pass
    message_tools = {"spawn_agent", "send_message", "send_input", "send_message_to_agent"}
    if name in message_tools and isinstance(arguments, dict) and isinstance(arguments.get("message"), str):
        descriptor = {"name": name, "arguments": {key: value for key, value in arguments.items() if key != "message"}}
        return [
            ContentView(_json_text(descriptor), f"{path or '$'}::invocation_descriptor", (*decoding, "invocation_descriptor"), transport),
            *_decode_views(arguments["message"], f"{argument_path}.message", (*decoding, "message_argument"), transport),
        ]
    return [ContentView(_json_text({"name": name, "arguments": arguments}), f"{path or '$'}::invocation", (*decoding, "invocation"), transport)]


def _decode_views(value: Any, path: str | None, decoding: tuple[str, ...], transport: tuple[str, ...]) -> list[ContentView]:
    if isinstance(value, str):
        notification = re.fullmatch(r"\s*<subagent_notification>\s*(\{.*\})\s*</subagent_notification>\s*", value, re.DOTALL)
        if notification:
            try:
                payload = _decode_json(notification.group(1))
            except ValueError:
                payload = None
            if isinstance(payload, dict) and set(payload) == {"agent_path", "status"} and isinstance(payload["agent_path"], str):
                status = payload["status"]
                if isinstance(status, dict) and len(status) == 1:
                    outcome, body = next(iter(status.items()))
                    if outcome in {"completed", "failed", "errored", "cancelled"} and isinstance(body, str):
                        return _decode_views(body, f"{path or '$'}::subagent_notification.status.{outcome}", (*decoding, "subagent_notification"), (*transport, f"{path or '$'}::subagent_notification.agent_path"))
        # A string is unescaped only when the complete value is a known carrier.
        # Generic JSON and quoted/code snippets keep their exact original text.
        try:
            parsed = _decode_json(value)
        except ValueError:
            parsed = None
        if isinstance(parsed, dict) and _known_container(parsed):
            return _decode_views(parsed, f"{path or '$'}::decoded", (*decoding, "json_carrier"), transport)
        return [ContentView(value, path, decoding, transport)]
    if not isinstance(value, dict):
        return [_structured_view(value, path, decoding, transport)]
    keys = set(value)
    if _is_namespace_definition(value):
        # The shared rules occur once physically. Each child retains its complete
        # declaration, and authors may explicitly reuse the one context occurrence.
        context = {key: value[key] for key in ("description", "name", "type")}
        return [
            ContentView(_json_text(context), f"{path or '$'}::namespace_context", (*decoding, "tool_namespace_context"), transport),
            *[_structured_view(child, f"{_child(path, 'tools')}[{index}]", (*decoding, "tool_namespace_child"), transport)
              for index, child in enumerate(value["tools"])],
        ]
    envelope_keys = {"author", "recipient", "other_recipients", "trigger_turn", "content"}
    if {"author", "recipient", "content"} <= keys <= envelope_keys and isinstance(value["content"], str):
        if _routing_address(value["author"]) and _routing_address(value["recipient"]) and isinstance(value.get("other_recipients", []), list) and all(_routing_address(address) for address in value.get("other_recipients", [])) and isinstance(value.get("trigger_turn", False), bool):
            return _decode_views(value["content"], _child(path, "content"), (*decoding, "message_envelope"), (*transport, *(_child(path, key) for key in sorted(keys - {"content"}))))
    if value.get("type") == "direct_response" and keys == {"type", "response_item"}:
        return _decode_views(value["response_item"], _child(path, "response_item"), (*decoding, "direct_response"), (*transport, _child(path, "type")))
    if value.get("type") == "function_call_output" and {"type", "call_id", "output"} <= keys <= {"type", "call_id", "output", "id"}:
        return _decode_views(value["output"], _child(path, "output"), (*decoding, "function_call_output"), (*transport, *(_child(path, key) for key in sorted(keys - {"output"}))))
    if value.get("type") in {"message", "reasoning"} and keys <= {"type", "role", "phase", "content", "id"} and isinstance(value.get("content"), list):
        views: list[ContentView] = []
        outer_transport = (*transport, *(_child(path, key) for key in sorted(keys - {"content"})))
        for index, part in enumerate(value["content"]):
            part_path = f"{_child(path, 'content')}[{index}]"
            if isinstance(part, dict) and part.get("type") in {"input_text", "output_text", "text"} and isinstance(part.get("text"), str) and set(part) <= {"type", "text", "annotations"}:
                views.extend(_decode_views(part["text"], f"{part_path}.text", (*decoding, "message_text"), (*outer_transport, f"{part_path}.type")))
                if part.get("annotations"):
                    views.append(_structured_view(part["annotations"], f"{part_path}.annotations", (*decoding, "message_annotations"), outer_transport))
            else:
                views.append(_structured_view(part, part_path, (*decoding, "retained_content_part"), outer_transport))
        return views
    if value.get("type") == "function_call" and {"type", "name", "arguments"} <= keys <= {"type", "name", "arguments", "call_id", "id", "status"} and isinstance(value["name"], str):
        if "status" in value:
            # An execution status is semantic evidence, not a routing field.
            return [_structured_view(value, path, decoding, transport)]
        fields = tuple(_child(path, key) for key in sorted(keys - {"name", "arguments"}))
        return _invocation_views(value["name"], value["arguments"], path, _child(path, "arguments"), (*decoding, "function_call"), (*transport, *fields))
    if keys == {"tool_name", "tool_namespace", "payload"} and isinstance(value["tool_name"], str) and isinstance(value["payload"], dict):
        payload = value["payload"]
        if payload.get("type") == "function" and set(payload) == {"type", "arguments"}:
            namespace = value["tool_namespace"]
            if namespace is None or isinstance(namespace, str):
                name = f"{namespace}.{value['tool_name']}" if namespace else value["tool_name"]
                return _invocation_views(name, payload["arguments"], path, f"{_child(path, 'payload')}.arguments", (*decoding, "tool_request"), (*transport, f"{_child(path, 'payload')}.type"))
    return [_structured_view(value, path, decoding, transport)]


def _routing_address(value: Any) -> bool:
    return isinstance(value, str) or (isinstance(value, dict) and set(value) == {"agent_id"} and isinstance(value["agent_id"], str))


def _known_container(value: dict[str, Any]) -> bool:
    return value.get("type") in {"message", "function_call", "function_call_output", "direct_response"} or {"author", "recipient", "content"} <= value.keys() or _is_namespace_definition(value)


def content_views(item: dict[str, Any]) -> list[ContentView]:
    """Return every semantic body with an independently reproducible raw locator.

    Unknown structures and semantic siblings remain represented. Known routing
    fields remain in the immutable item and each occurrence's decoding record.
    No classifier runs here and no source can be dropped by an analyst.
    """
    value = item.get("content")
    if item.get("format") == "opaque":
        # Remove only proven serialization shells around the same unavailable
        # payload. Its bytes remain opaque; this does not recover reasoning.
        if isinstance(value, dict) and value.get("type") == "reasoning":
            if set(value) == {"type", "content", "summary", "encrypted_content"} and value["content"] == [] and value["summary"] == [] and isinstance(value["encrypted_content"], str):
                return [ContentView(value["encrypted_content"], "$.encrypted_content", ("opaque_payload",), ("$.type", "$.content", "$.summary"))]
            if set(value) <= {"type", "content", "role", "phase"} and isinstance(value.get("content"), list) and len(value["content"]) == 1:
                part = value["content"][0]
                if isinstance(part, dict) and set(part) == {"type", "label", "value"} and part["type"] == "encoded" and part["label"] == "encrypted_content" and isinstance(part["value"], str):
                    return [ContentView(part["value"], "$.content[0].value", ("opaque_payload",), ("$.type", "$.role", "$.phase", "$.content[0].type", "$.content[0].label"))]
        return [ContentView(value, None, ("opaque",))] if isinstance(value, str) else [_structured_view(value, None, ("opaque",), ())]
    views = _decode_views(value, None, (), ())
    paths = [view.field_path for view in views]
    if len(paths) != len(set(paths)):
        raise UnitAnalysisError(f"{item.get('content_id')}: decoded bodies have ambiguous field paths")
    return views


def content_view(item: dict[str, Any]) -> ContentView:
    """Require one body where a caller explicitly needs a scalar resource value."""
    views = content_views(item)
    if len(views) != 1:
        raise UnitAnalysisError(f"{item.get('content_id')}: expected one body, found {len(views)}; use content_views")
    return views[0]


def is_context_item(item: dict[str, Any]) -> bool:
    """Routing configuration is preserved evidence, not model-visible prose."""
    return not (
        (item.get("source") or {}).get("type") == "harness"
        and (item.get("carrier") or {}).get("name") == "model request configuration"
    )


def operations_source_fingerprint(normalized: dict[str, Any]) -> str:
    facts = clone(normalized)
    for operation in facts["operations"]:
        operation.pop("derived", None)
    return digest(facts, length=32)


def effect_item(content: dict[str, Any], operation: dict[str, Any]) -> dict[str, Any]:
    refs = content.get("source_output_refs")
    if not isinstance(refs, list) or len(refs) != 1:
        raise UnitAnalysisError(f"{operation['operation_id']} information effect requires exactly one full output source")
    ref = refs[0]
    if (
        not isinstance(ref, dict)
        or set(ref) != {"content_id", "mapping_type", "field_path", "span"}
        or ref["mapping_type"] != "full"
        or ref["field_path"] is not None
        or ref["span"] is not None
    ):
        raise UnitAnalysisError(
            f"{operation['operation_id']} information effect requires a full output reference with explicit null field_path and span; "
            "partial output admission cannot be broadened to a complete body"
        )
    content_id = ref["content_id"]
    if not isinstance(content_id, str) or not re.fullmatch(re.escape(operation["operation_id"]) + r"O\d+", content_id):
        raise UnitAnalysisError(f"{operation['operation_id']} information effect has an invalid output identifier: {content_id!r}")
    outputs = [item for item in operation["output"] if item["content_id"] == content_id]
    if not outputs:
        raise UnitAnalysisError(f"{operation['operation_id']} effect references missing output {content_id}")
    if len(outputs) != 1:
        raise UnitAnalysisError(f"{operation['operation_id']} effect references ambiguous output {content_id}")
    output = outputs[0]
    if content.get("content") != output.get("content"):
        raise UnitAnalysisError(
            f"{operation['operation_id']} information effect body does not equal its recorded output {content_id}; "
            "partial output admission needs explicit source mapping and cannot be rebased as a complete body"
        )
    # Field paths always resolve against the actual immutable output. Do not
    # manufacture a different root by copying an effect's derived body into it.
    return clone(output)


@dataclass
class SourceDocument:
    source_id: SourceId
    text: str
    occurrences: list[dict[str, Any]] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {"source_id": self.source_id.value, "text": self.text, "occurrences": self.occurrences}


def source_documents(normalized: dict[str, Any]) -> dict[SourceId, SourceDocument]:
    """Inventory eligible inputs and recorded information additions before segmentation.

    Identical source bodies share an analysis template, never a local identity.
    Occurrence provenance and per-origin candidate keys remain independent.
    Unretained outputs remain available in normalized operations for explanation
    analysis; their mere presence cannot admit them to an agent pool.
    """
    documents: dict[SourceId, SourceDocument] = {}

    def add(item: dict[str, Any], operation: dict[str, Any], location: str, target: str) -> None:
        if not is_context_item(item):
            return
        for view in content_views(item):
            source_id = SourceId.from_text(view.text)
            document = documents.setdefault(source_id, SourceDocument(source_id, view.text))
            occurrence = {
                "occurrence_id": OccurrenceId.from_location(operation["operation_id"], item["content_id"], location, target, view.field_path).value,
                "operation_id": operation["operation_id"],
                "content_id": item["content_id"],
                "location": location,
                "agent_id": target,
                "scope_id": (operation.get("conversation_scope") or {}).get("scope_id"),
                "field_path": view.field_path,
                "source": clone(item.get("source", {})),
                "carrier": clone(item.get("carrier", {})),
                "format": item.get("format"),
                "trace_content_ids": item_trace_ids(item),
                "decoding": list(view.decoding),
                "transport_fields": list(view.transport_fields),
            }
            if occurrence not in document.occurrences:
                document.occurrences.append(occurrence)

    agents = {agent["agent_id"] for agent in normalized["agents"]}
    for operation in normalized["operations"]:
        actor = operation["actor"]["agent_id"]
        if actor in agents:
            for item in operation["input"]:
                add(item, operation, "input", actor)
        for effect in operation.get("effects", []):
            if effect.get("effect_type") != "add_information_to_agent" or effect.get("target_agent_id") not in agents:
                continue
            for content in effect.get("added_content", []):
                add(effect_item(content, operation), operation, "output", effect["target_agent_id"])
    return documents


def item_trace_ids(item: dict[str, Any]) -> list[str]:
    values = item.get("trace_content_ids") or []
    if item.get("trace_content_id"):
        values = [*values, item["trace_content_id"]]
    return sorted(set(values))


def build_source_inventory(normalized: dict[str, Any]) -> dict[str, Any]:
    inventory = {
        "schema_version": "unit-source-inventory-v0.2",
        "run_id": normalized["run_id"],
        "source_fingerprint": operations_source_fingerprint(normalized),
        "sources": [document.to_dict() for document in source_documents(normalized).values()],
    }
    inventory["inventory_fingerprint"] = inventory_fingerprint(inventory)
    return inventory


def inventory_fingerprint(inventory: dict[str, Any]) -> str:
    """Bind decoded bodies and occurrences independently of frozen operations."""
    payload = {key: value for key, value in inventory.items() if key != "inventory_fingerprint"}
    return hashlib.sha256(_json_text(payload).encode("utf-8")).hexdigest()
