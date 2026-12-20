from __future__ import annotations

import json
import re
from collections import defaultdict
from typing import Any

from .common import (
    compact_preview,
    iso_time,
    item_text,
    json_format,
    normalize_resource_name,
    parse_json_string,
    unique,
)
from .shell_access import classify_command_access as _classify_command_access
from .trace_bundle import TraceBundle
from .operation_contract import OPERATION_SCHEMA, content_item as make_content_item, reindex_items


MESSAGE_TOOLS = {
    "send_message": "direct",
    "spawn_agent": "spawn",
    "followup_task": "followup",
    "assign_agent_task": "followup",
    "handoff_thread": "handoff",
}

_MAS_BLOCK = re.compile(
    r"<mas\s+(?P<attributes>[^>]*)>(?P<body>.*?)</mas>",
    re.IGNORECASE | re.DOTALL,
)
_MAS_ATTRIBUTE = re.compile(r"([A-Za-z_][\w-]*)=[\"']([^\"']*)[\"']")
_DIRECTIVE_PREFIX = re.compile(
    r"^(?:do next|next|proceed|please|stand by|wait for|review|inspect|implement|verify|"
    r"apply|produce|prepare|coordinate|continue|resume|task|update|fix|finish|analy[sz]e)\b",
    re.IGNORECASE,
)


def _unwrap_message_text(value: Any) -> str:
    current: Any = value
    for _ in range(4):
        text = item_text(current)
        parsed = parse_json_string(text)
        if isinstance(parsed, str) and parsed == text:
            return text
        current = parsed
    return item_text(current)


def _mas_blocks(text: str) -> list[dict[str, str]]:
    return [
        {
            **{
                key.lower(): value
                for key, value in _MAS_ATTRIBUTE.findall(match.group("attributes"))
            },
            "body": re.sub(r"\s+", " ", match.group("body")).strip(),
        }
        for match in _MAS_BLOCK.finditer(text)
    ]


def _message_envelope(value: Any) -> dict[str, Any] | None:
    """Return a trace delivery envelope, excluding an agent's own plain output."""
    current: Any = value
    for _ in range(5):
        if isinstance(current, dict) and {
            "author",
            "recipient",
            "content",
        }.issubset(current):
            return current
        text = item_text(current)
        parsed = parse_json_string(text)
        if parsed == current or (isinstance(parsed, str) and parsed == text):
            return None
        current = parsed
    return None


def _is_directed_to_actor(envelope: dict[str, Any], actor_name: str) -> bool:
    recipient = envelope.get("recipient")
    if isinstance(recipient, dict):
        recipient = (
            recipient.get("agent_path")
            or recipient.get("agent_name")
            or recipient.get("agent_id")
        )
    recipient_key = str(recipient or "").lower().strip().rstrip("/")
    actor_key = actor_name.lower().strip().strip("/")
    return bool(
        recipient_key
        and actor_key
        and (
            recipient_key == actor_key
            or recipient_key.rsplit("/", 1)[-1] == actor_key
        )
    )


def _task_semantics(text: str, actor_name: str) -> dict[str, str | None]:
    blocks = _mas_blocks(text)
    shared_goal = next(
        (block["body"] for block in blocks if block.get("type", "").lower() == "goal"),
        None,
    )
    last_block = list(_MAS_BLOCK.finditer(text))[-1] if blocks else None
    first_block = next(iter(_MAS_BLOCK.finditer(text)), None)
    prefix = text[: first_block.start()].strip() if first_block else text.strip()
    prefix = re.sub(r"^(?:[\s`>*#-]+)", "", prefix)
    tail = text[last_block.end() :].strip() if last_block else text.strip()
    tail = re.sub(r"^(?:[\s`>*#-]+)", "", tail)
    direct_purpose = tail if tail and _DIRECTIVE_PREFIX.match(tail) else None
    if not direct_purpose and prefix and _DIRECTIVE_PREFIX.match(prefix):
        direct_purpose = prefix

    actor_key = actor_name.lower().strip("/")
    local_blocks = [
        block
        for block in blocks
        if block.get("type", "").lower()
        in {"role", "requirement", "deliverable", "collab", "dependency", "unit", "projection"}
        and (
            block.get("owner", "").lower().strip("/") in {actor_key, "root"}
            or block.get("to", "").lower().strip("/") == actor_key
            or actor_key in block.get("body", "").lower()
        )
    ]
    if not direct_purpose:
        preferred_types = ("projection", "role", "deliverable", "unit", "requirement", "collab", "dependency")
        for preferred_type in preferred_types:
            candidate = next(
                (
                    block["body"]
                    for block in local_blocks
                    if block.get("type", "").lower() == preferred_type
                ),
                None,
            )
            if candidate:
                direct_purpose = candidate
                break
    return {
        "direct_purpose": compact_preview(direct_purpose, 260) if direct_purpose else None,
        "shared_goal": compact_preview(shared_goal, 260) if shared_goal else None,
    }


def _operation_purpose(operation: dict[str, Any]) -> tuple[str, str | None, str]:
    actor_name = str(operation["actor"].get("agent_name") or "")
    shared_goal: str | None = None
    local_fallback: str | None = None
    # A complete model request contains the actor's entire conversation.  Its
    # own older assistant messages, tool calls, and patches are evidence of
    # work already performed, not fresh task assignments.  Prefer a genuine
    # user message, then only a decoded delivery addressed to this actor.
    for item in reversed(operation["input"]):
        if item.get("carrier", {}).get("type") != "user_message":
            continue
        semantics = _task_semantics(_unwrap_message_text(item["content"]), actor_name)
        shared_goal = shared_goal or semantics["shared_goal"]
        if semantics["direct_purpose"]:
            return str(semantics["direct_purpose"]), shared_goal, "direct_instruction"
        local_fallback = local_fallback or semantics["shared_goal"]

    for item in reversed(operation["input"]):
        envelope = _message_envelope(item["content"])
        if not envelope or not _is_directed_to_actor(envelope, actor_name):
            continue
        semantics = _task_semantics(_unwrap_message_text(envelope["content"]), actor_name)
        shared_goal = shared_goal or semantics["shared_goal"]
        if semantics["direct_purpose"]:
            return str(semantics["direct_purpose"]), shared_goal, "message_instruction"
        local_fallback = local_fallback or semantics["shared_goal"]

    if operation["operation_type"] == "message_send":
        request_text = str(operation.get("message_content") or "")
        if not request_text and operation["input"]:
            request_text = _unwrap_message_text(operation["input"][-1]["content"])
        semantics = _task_semantics(request_text, actor_name)
        shared_goal = shared_goal or semantics["shared_goal"]
        if semantics["direct_purpose"]:
            return str(semantics["direct_purpose"]), shared_goal, "message_instruction"

    resources = unique(
        access["resource_name"] for access in operation.get("external_accesses", [])
    )
    if resources:
        behavior = "Update" if any(
            access["access_type"] in {"create", "update", "delete", "rename"}
            for access in operation["external_accesses"]
        ) else "Inspect"
        return f"{behavior} {', '.join(resources)}", shared_goal, "resource_operation"

    if local_fallback:
        return local_fallback, shared_goal or local_fallback, "shared_goal_fallback"
    return f"Execute {operation['operation_subtype']}", shared_goal, "operation_fallback"


def build_agents(bundle: TraceBundle) -> tuple[list[dict[str, Any]], dict[str, dict[str, Any]]]:
    ordered = sorted(
        bundle.threads.values(),
        key=lambda value: (value.get("execution", {}).get("started_seq", 10**12), value["thread_id"]),
    )
    agents: list[dict[str, Any]] = []
    by_thread: dict[str, dict[str, Any]] = {}
    for index, thread in enumerate(ordered):
        origin = thread.get("origin", {})
        path = thread.get("agent_path") or f"agent_{index}"
        name = "root" if path == "/root" else path.rstrip("/").rsplit("/", 1)[-1]
        role = origin.get("task_name") or origin.get("agent_role") or ("orchestrator" if index == 0 else name)
        record = {
            "agent_id": f"A{index}",
            "agent_index": index,
            "agent_name": name,
            "agent_path": path,
            "agent_role": role,
            "thread_id": thread["thread_id"],
            "parent_thread_id": origin.get("parent_thread_id"),
            "first_seen_seq": thread.get("execution", {}).get("started_seq"),
        }
        agents.append(record)
        by_thread[thread["thread_id"]] = record
    return agents, by_thread


def _actor(agent: dict[str, Any] | None) -> dict[str, Any]:
    if agent is None:
        return {"agent_id": "HARNESS", "agent_name": "harness", "thread_id": None}
    return {key: agent[key] for key in ("agent_id", "agent_name", "thread_id")}


def _status(execution: dict[str, Any]) -> tuple[str, dict[str, Any] | None]:
    raw = str(execution.get("status") or "running").lower()
    if raw == "completed":
        return "completed", None
    if raw in {"failed", "cancelled", "timed_out", "error"}:
        failure_type = {"cancelled": "cancelled", "timed_out": "timeout"}.get(raw, "unknown")
        return "failed", {"failure_type": failure_type, "reason": execution.get("failure") or execution.get("error"), "raw_status": raw}
    return "in_progress", None


def _result_exit_code(result: Any) -> int | None:
    if isinstance(result, dict):
        if isinstance(result.get("exit_code"), int):
            return result["exit_code"]
        for value in result.values():
            exit_code = _result_exit_code(value)
            if exit_code is not None:
                return exit_code
        return None
    if isinstance(result, list):
        for value in result:
            exit_code = _result_exit_code(value)
            if exit_code is not None:
                return exit_code
        return None
    if isinstance(result, str):
        match = re.search(r"Process exited (?:with )?code\s+(-?\d+)", result)
        return int(match.group(1)) if match else None
    return None


def _status_with_result_evidence(
    tool_name: str,
    status: str,
    failure: dict[str, Any] | None,
    result: Any,
) -> tuple[str, dict[str, Any] | None]:
    result_exit_code = _result_exit_code(result)
    if (
        tool_name == "exec_command"
        and status != "failed"
        and result_exit_code not in (None, 0)
    ):
        return "failed", {
            "failure_type": "tool_error",
            "reason": f"Tool result reports process exit code {result_exit_code}.",
            "raw_status": "result_exit_code",
        }
    return status, failure


def _payload_arguments(invocation: Any) -> tuple[str | None, dict[str, Any], Any]:
    if not isinstance(invocation, dict):
        return None, {}, invocation
    tool_name = invocation.get("tool_name")
    payload = invocation.get("payload") or {}
    raw = payload.get("arguments") if payload.get("type") == "function" else payload.get("input")
    parsed = parse_json_string(raw)
    return tool_name, parsed if isinstance(parsed, dict) else {}, parsed


def _receiver(
    target: str | None,
    by_thread: dict[str, dict[str, Any]],
    threads: dict[str, dict[str, Any]],
    actor: dict[str, Any] | None = None,
) -> dict[str, Any]:
    target_text = str(target or "")
    exact = by_thread.get(target_text)
    if exact:
        result = _actor(exact)
        result["requested_name"] = target_text
        return result
    if target_text and not target_text.startswith("/") and actor:
        expected_path = actor["agent_path"].rstrip("/") + "/" + target_text
        path_match = next((agent for thread_id, agent in by_thread.items() if threads[thread_id].get("agent_path") == expected_path), None)
        if path_match:
            result = _actor(path_match)
            result["requested_name"] = target_text
            return result
        return {"agent_id": None, "agent_name": target_text, "thread_id": None, "requested_name": target_text}
    matches = []
    for thread_id, agent in by_thread.items():
        path = threads[thread_id].get("agent_path", "")
        if target_text in {path, path.rstrip("/").rsplit("/", 1)[-1], agent["agent_name"]}:
            matches.append(agent)
    result = _actor(matches[0]) if len(matches) == 1 else {
        "agent_id": None,
        "agent_name": target_text or "unresolved",
        "thread_id": None,
    }
    result["requested_name"] = target_text or None
    return result


def _event_maps(bundle: TraceBundle) -> dict[str, dict[str, dict[str, Any]]]:
    maps: dict[str, dict[str, dict[str, Any]]] = defaultdict(dict)
    id_fields = {
        "inference_started": "inference_call_id",
        "tool_call_started": "tool_call_id",
        "agent_result_observed": "edge_id",
    }
    for event in bundle.raw_events:
        payload = event.get("payload", {})
        field = id_fields.get(payload.get("type"))
        if field and payload.get(field):
            maps[payload["type"]][str(payload[field])] = event
    return maps


_PATH_TOKEN = re.compile(
    r"(?<![A-Za-z0-9_])((?:/Users/[^\s'\"`;,|&]+/)?(?:input|workspace|output|scripts|SUBMISSION)/[^\s'\"`;,|&:)\]]+)"
)


def _paths_in(value: Any, scenario_root: str | None) -> list[str]:
    text = item_text(value)
    return unique(normalize_resource_name(match.group(1), scenario_root) for match in _PATH_TOKEN.finditer(text))


def _patch_changes(patch: str, scenario_root: str | None) -> list[dict[str, str]]:
    changes: list[dict[str, str]] = []
    for line in patch.splitlines():
        match = re.match(r"\*\*\* (Add|Update|Delete) File: (.+)$", line)
        if not match:
            continue
        action = {"Add": "create", "Update": "update", "Delete": "delete"}[match.group(1)]
        changes.append({"access_type": action, "resource_name": normalize_resource_name(match.group(2), scenario_root)})
    actions_by_resource: dict[str, list[str]] = defaultdict(list)
    for change in changes:
        actions_by_resource[change["resource_name"]].append(change["access_type"])
    normalized: list[dict[str, str]] = []
    for resource_name, actions in actions_by_resource.items():
        # apply_patch represents full-file replacement as Delete + Add. The
        # resource exists both before and after the atomic operation, so its
        # provenance transition is one update rather than a transient delete.
        access_type = (
            "update"
            if "delete" in actions and "create" in actions
            else actions[-1]
        )
        normalized.append({
            "access_type": access_type,
            "resource_name": resource_name,
        })
    return normalized


def _external_accesses(
    bundle: TraceBundle,
    tool: dict[str, Any],
    invocation: Any,
    result: Any,
    status: str,
    scenario_root: str | None,
) -> list[dict[str, Any]]:
    tool_name, arguments, raw_arguments = _payload_arguments(invocation)
    candidates: list[dict[str, Any]] = []
    if tool_name == "apply_patch" and isinstance(raw_arguments, str):
        candidates.extend(_patch_changes(raw_arguments, scenario_root))
    terminal_id = tool.get("terminal_operation_id")
    terminal = bundle.state.get("terminal_operations", {}).get(terminal_id, {}) if terminal_id else {}
    command = ""
    request = terminal.get("request", {})
    if not request and tool_name == "exec_command" and arguments.get("cmd"):
        request = {
            "display_command": str(arguments["cmd"]),
            "command": [],
            "cwd": arguments.get("workdir"),
        }
    if request:
        raw_command = request.get("command") or []
        command = request.get("display_command") or " ".join(raw_command)
        classification_command = command
        if (
            isinstance(raw_command, list)
            and len(raw_command) >= 3
            and str(raw_command[0]).rsplit("/", 1)[-1] in {"bash", "sh", "zsh"}
            and raw_command[1] in {"-c", "-lc"}
        ):
            classification_command = str(raw_command[2])
        candidates.extend(
            _classify_command_access(
                classification_command,
                scenario_root,
                cwd=request.get("cwd"),
                status=status,
                terminal_result=terminal.get("result") or result,
            )
        )
    if not candidates:
        paths = _paths_in(raw_arguments, scenario_root)
        candidates.extend({"access_type": "read", "resource_name": path} for path in paths)

    dedup: dict[tuple[str, str], dict[str, Any]] = {}
    for candidate in candidates:
        # ``.`` is the canonical scenario-root resource, not punctuation.
        name = candidate["resource_name"].rstrip(",")
        if not name or name.endswith("/**") or name == "structure/**":
            continue
        record = {
            "access_id": "",
            "access_type": candidate["access_type"],
            "resource_name": name,
            "resource_type": candidate.get("resource_type") or (
                "directory"
                if name in {".", "input", "workspace", "output", "scripts", "SUBMISSION"}
                else "file"
            ),
            "status": candidate.get("status", status),
            "detail": {
                "command": command or None,
                "line_range": None,
                "query": None,
                "old_name": candidate.get("old_name"),
                "new_name": candidate.get("new_name"),
            },
        }
        dedup[(record["access_type"], name)] = record
    return list(dedup.values())


def _effect_content(content: Any, output_id: str, carrier_type: str, carrier_name: str) -> dict[str, Any]:
    return {
        "content": content,
        "carrier": {"type": carrier_type, "name": carrier_name},
        "source_output_refs": [{
            "content_id": output_id,
            "mapping_type": "full",
            "span": None,
            "field_path": None,
        }],
        "format": json_format(content),
    }


def _derive(operation: dict[str, Any]) -> dict[str, Any]:
    actor = operation["actor"]["agent_id"]
    subtype = operation["operation_subtype"]
    resources = unique(access["resource_name"] for access in operation["external_accesses"])
    status = operation["status"]
    if operation["operation_type"] == "model_call":
        summary = f"{actor} calls the model with {len(operation['input'])} complete input items."
        behavior = "Generate a model response"
    elif operation["operation_type"] == "message_send":
        receivers = ", ".join(str(value.get("agent_id") or value.get("requested_name")) for value in operation["receivers"])
        summary = f"{actor} sends a {subtype} message to {receivers or 'an unresolved receiver'}."
        behavior = "Send information to another agent"
    else:
        verb = "uses"
        if resources and any(access["access_type"] in {"create", "update", "delete", "rename"} for access in operation["external_accesses"]):
            verb = "updates"
        elif resources:
            verb = "accesses"
        summary = f"{actor} {verb} {', '.join(resources) if resources else subtype}."
        behavior = f"Execute {subtype}"
    output_preview = compact_preview(item_text(operation["output"][0]["content"]), 180) if operation["output"] else None
    purpose, shared_goal, purpose_source = _operation_purpose(operation)
    return {
        "summary": summary,
        "semantic_signature": {
            "purpose": purpose,
            "shared_goal": shared_goal,
            "purpose_source": purpose_source,
            "behavior": behavior,
            "targets": resources or [value.get("agent_id") or value.get("requested_name") for value in operation["receivers"]],
            "resource_names": resources,
            "expected_outcome": None,
            "actual_outcome": output_preview,
            "progress": "no_progress" if status == "failed" else ("progress" if operation["effects"] else "unknown"),
        },
    }


def _conversation_item_content(
    bundle: TraceBundle,
    item: dict[str, Any],
) -> tuple[Any, bool, bool]:
    """Return content, recovery completeness, and whether it is opaque."""
    kind = item.get("kind") or "message"
    role = item.get("role") or "assistant"
    channel = item.get("channel")
    call_id = item.get("call_id")
    parts = item.get("body", {}).get("parts") or []

    for part in parts:
        raw_payload_id = part.get("raw_payload_id") if isinstance(part, dict) else None
        payload = bundle.payload(raw_payload_id)
        if not isinstance(payload, dict):
            continue
        output_items = payload.get("output_items") or []
        match = next(
            (
                output
                for output in output_items
                if isinstance(output, dict) and call_id and output.get("call_id") == call_id
            ),
            None,
        )
        if match is not None:
            opaque = bool(match.get("encrypted_content")) if isinstance(match, dict) else False
            return match, True, opaque

    if not parts:
        return None, False, True

    text_parts = [
        part["text"]
        for part in parts
        if isinstance(part, dict) and isinstance(part.get("text"), str)
    ]
    text = "\n".join(text_parts)
    if len(text_parts) != len(parts):
        complete = all(
            isinstance(part, dict)
            and (
                isinstance(part.get("text"), str)
                or "value" in part
            )
            for part in parts
        )
        opaque = any(
            isinstance(part, dict)
            and (
                part.get("type") == "encoded"
                or part.get("label") == "encrypted_content"
            )
            for part in parts
        )
        content: dict[str, Any] = {
            "type": kind,
            "role": role,
            "content": parts,
        }
        if channel:
            content["phase"] = channel
        if call_id:
            content["call_id"] = call_id
        return content, complete, opaque
    if kind in {"function_call_output", "custom_tool_call_output"}:
        return {"type": kind, "call_id": call_id, "output": text}, True, False
    if kind in {"function_call", "custom_tool_call"}:
        return {
            "type": kind,
            "call_id": call_id,
            "content": text,
        }, True, False
    content_type = "output_text" if role == "assistant" else "input_text"
    content = {
        "type": "message",
        "role": role,
        "content": [{"type": content_type, "text": text}],
    }
    if channel:
        content["phase"] = channel
    return content, True, False


def _effective_model_inputs(
    bundle: TraceBundle,
    call: dict[str, Any],
    request: dict[str, Any],
    request_ref: str | None,
    request_available: bool,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    request_item_ids = call.get("request_item_ids") or []
    resolved_items = [bundle.conversation_items.get(item_id) for item_id in request_item_ids]
    all_items_resolved = bool(request_item_ids) and all(item is not None for item in resolved_items)
    previous_response_id = request.get("previous_response_id")
    raw_mode = (
        "incremental_with_previous_response"
        if previous_response_id
        else ("self_contained" if request_available else "unknown")
    )
    inputs: list[dict[str, Any]] = []

    if "instructions" in request:
        inputs.append(make_content_item("", request["instructions"], "developer", "model instructions", request_ref, "/instructions"))

    if all_items_resolved:
        recovered_items = [
            _conversation_item_content(bundle, item)
            for item in resolved_items
            if item is not None
        ]
        for index, (item_id, item) in enumerate(zip(request_item_ids, resolved_items)):
            assert item is not None
            content, complete, opaque = recovered_items[index]
            role = item.get("role") or "assistant"
            content_item = make_content_item(
                "",
                content,
                role,
                f"effective model input item {index}",
                "state.json",
                f"/conversation_items/{item_id}",
                "opaque" if opaque or not complete else None,
            )
            content_item["trace_content_id"] = item_id
            inputs.append(content_item)
        effective_input_complete = all(complete for _, complete, _ in recovered_items)
        effective_input_source = "request_item_ids"
    else:
        for index, item in enumerate(request.get("input") or []):
            role = item.get("role") if isinstance(item, dict) else None
            content_item = make_content_item("", item, role or "agent", f"raw model input item {index}", request_ref, f"/input/{index}")
            if index < len(request_item_ids):
                content_item["trace_content_id"] = request_item_ids[index]
            inputs.append(content_item)
        effective_input_complete = request_available and not previous_response_id
        effective_input_source = "raw_request_payload" if request_available else "unknown"

    for index, definition in enumerate(request.get("tools") or []):
        name = definition.get("name") if isinstance(definition, dict) else f"tool {index}"
        inputs.append(make_content_item("", definition, "harness", f"tool definition: {name}", request_ref, f"/tools/{index}"))
    config = {key: value for key, value in request.items() if key not in {"instructions", "input", "tools"}}
    if config:
        inputs.append(make_content_item("", config, "harness", "model request configuration", request_ref, "/"))

    return inputs, {
        "raw_request_mode": raw_mode,
        "previous_response_id": previous_response_id,
        "effective_input_complete": effective_input_complete,
        "effective_input_source": effective_input_source,
        "effective_conversation_item_ids": list(request_item_ids),
        "retained_pool_complete": effective_input_complete,
        "pool_scope_id": None,
        "pool_observation_basis": "codex_effective_conversation",
    }


def _hosted_web_accesses(response: dict[str, Any]) -> list[dict[str, Any]]:
    accesses: list[dict[str, Any]] = []
    for output_index, item in enumerate(response.get("output_items") or []):
        if not isinstance(item, dict) or item.get("type") != "web_search_call":
            continue
        action = item.get("action") or {}
        action_type = str(action.get("type") or "unknown")
        url = action.get("url")
        query = action.get("query") or action.get("pattern")
        if url:
            resource_type = "web_page"
            resource_name = str(url)
            access_type = "search" if action_type == "find_in_page" else "read"
        else:
            resource_type = "api"
            resource_name = "hosted_web_search"
            access_type = "search"
        accesses.append({
            "access_id": "",
            "access_type": access_type,
            "resource_name": resource_name,
            "resource_type": resource_type,
            "status": str(item.get("status") or "unknown"),
            "detail": {
                "query": query,
                "queries": action.get("queries"),
                "action_type": action_type,
                "result_available": any(
                    item.get(field) not in (None, [], {}, "")
                    for field in ("result", "results", "content")
                ),
                "response_output_index": output_index,
            },
        })
    return accesses


def _resolved_tool_status(
    bundle: TraceBundle,
    tool: dict[str, Any],
) -> tuple[str, dict[str, Any] | None, int | float | None]:
    terminal_id = tool.get("terminal_operation_id")
    terminal = (
        bundle.state.get("terminal_operations", {}).get(terminal_id)
        if terminal_id
        else None
    )
    if terminal:
        terminal_execution = terminal.get("execution", {})
        terminal_status, terminal_failure = _status(terminal_execution)
        if terminal_status == "failed":
            result = terminal.get("result") or {}
            exit_code = result.get("exit_code")
            reason = (
                f"Terminal command exited with code {exit_code}."
                if exit_code is not None
                else "Terminal command execution failed."
            )
            terminal_failure = {
                "failure_type": "tool_error",
                "reason": reason,
                "raw_status": "terminal_failed",
            }
        return (
            terminal_status,
            terminal_failure,
            terminal_execution.get("ended_at_unix_ms"),
        )

    status, failure = _status(tool.get("execution", {}))
    ended_at_unix_ms = tool.get("execution", {}).get("ended_at_unix_ms")
    if status != "in_progress":
        return status, failure, ended_at_unix_ms

    thread_execution = bundle.threads.get(tool["thread_id"], {}).get("execution", {})
    thread_status = str(thread_execution.get("status") or "running").lower()
    thread_ended_seq = thread_execution.get("ended_seq")
    tool_started_seq = tool.get("execution", {}).get("started_seq")
    if (
        thread_status in {"completed", "failed", "cancelled", "timed_out", "error"}
        and thread_ended_seq is not None
        and tool_started_seq is not None
        and int(thread_ended_seq) >= int(tool_started_seq)
    ):
        return (
            "failed",
            {
                "failure_type": "incomplete_trace",
                "reason": (
                    "The tool has no completion or result record, and its owning "
                    f"thread terminated with status {thread_status}."
                ),
                "raw_status": "running_at_thread_end",
            },
            thread_execution.get("ended_at_unix_ms"),
        )
    return status, failure, ended_at_unix_ms


def _build_model_candidate(bundle: TraceBundle, call: dict[str, Any], event: dict[str, Any], actor: dict[str, Any]) -> dict[str, Any]:
    raw_request = bundle.payload(call.get("raw_request_payload_id"))
    request_available = isinstance(raw_request, dict)
    request = raw_request if request_available else {}
    response = bundle.payload(call.get("raw_response_payload_id")) or {}
    request_ref = bundle.payload_ref(call.get("raw_request_payload_id"))
    inputs, input_assembly = _effective_model_inputs(bundle, call, request, request_ref, request_available)

    outputs: list[dict[str, Any]] = []
    response_ref = bundle.payload_ref(call.get("raw_response_payload_id"))
    for index, item in enumerate(response.get("output_items") or []):
        content_item = make_content_item("", item, "model", f"model output item {index}", response_ref, f"/output_items/{index}")
        if index < len(call.get("response_item_ids", [])):
            content_item["trace_content_id"] = call["response_item_ids"][index]
        outputs.append(content_item)
    metadata = {key: value for key, value in response.items() if key != "output_items"}
    if metadata:
        outputs.append(make_content_item("", metadata, "runtime", "model response metadata", response_ref, "/"))
    status, failure = _status(call.get("execution", {}))
    if status == "failed" and failure and not failure.get("reason"):
        failure["reason"] = "Inference was cancelled or failed before a complete response."
    return {
        "sort_seq": event["seq"],
        "raw_operation_ref": {"type": "inference_call", "id": call["inference_call_id"], "start_seq": event["seq"]},
        "operation_type": "model_call",
        "operation_subtype": "inference",
        "actor": _actor(actor),
        "receivers": [],
        "timing": {"started_at": iso_time(call.get("execution", {}).get("started_at_unix_ms")), "ended_at": iso_time(call.get("execution", {}).get("ended_at_unix_ms"))},
        "status": status,
        "failure": failure,
        "input": inputs,
        "output": outputs,
        "external_accesses": _hosted_web_accesses(response),
        "effects": [],
        "codex_turn_id": call.get("codex_turn_id"),
        "request_item_ids": call.get("request_item_ids", []),
        "response_item_ids": call.get("response_item_ids", []),
        "input_assembly": input_assembly,
    }


def _find_spawn_receiver(bundle: TraceBundle, tool_id: str, by_thread: dict[str, dict[str, Any]]) -> dict[str, Any] | None:
    for edge in bundle.state.get("interaction_edges", {}).values():
        if edge.get("kind") != "spawn_agent" or edge.get("source", {}).get("tool_call_id") != tool_id:
            continue
        edge_id = edge.get("edge_id")
        for thread_id, thread in bundle.threads.items():
            if thread.get("origin", {}).get("spawn_edge_id") == edge_id:
                result = _actor(by_thread[thread_id])
                result["requested_name"] = thread.get("origin", {}).get("task_name")
                return result
    return None


def _build_tool_candidate(
    bundle: TraceBundle,
    tool: dict[str, Any],
    event: dict[str, Any],
    actor: dict[str, Any],
    by_thread: dict[str, dict[str, Any]],
    scenario_root: str | None,
) -> dict[str, Any]:
    invocation = bundle.payload(tool.get("raw_invocation_payload_id"))
    result = bundle.payload(tool.get("raw_result_payload_id"))
    tool_name, arguments, raw_arguments = _payload_arguments(invocation)
    tool_name = tool_name or tool.get("kind", {}).get("type") or "unknown_tool"
    message_subtype = MESSAGE_TOOLS.get(tool_name)
    status, failure, ended_at_unix_ms = _resolved_tool_status(bundle, tool)
    status, failure = _status_with_result_evidence(
        tool_name,
        status,
        failure,
        result,
    )
    if isinstance(result, dict) and result.get("type") == "error":
        status = "failed"
        failure = {"failure_type": "delivery_failed" if message_subtype else "tool_error", "reason": result.get("error"), "raw_status": "error"}
    receivers: list[dict[str, Any]] = []
    if message_subtype == "spawn":
        receiver = _find_spawn_receiver(bundle, tool["tool_call_id"], by_thread)
        if receiver:
            receivers.append(receiver)
    elif message_subtype:
        receivers.append(_receiver(arguments.get("target") or arguments.get("threadId"), by_thread, bundle.threads, actor))
    operation_type = "message_send" if message_subtype else "tool_call"
    operation_subtype = message_subtype or tool_name
    input_items = [make_content_item("", invocation, "tool", f"complete {tool_name} request", bundle.payload_ref(tool.get("raw_invocation_payload_id")), "/")]
    if tool.get("model_visible_call_item_ids"):
        input_items[0]["trace_content_ids"] = tool["model_visible_call_item_ids"]
    output_items: list[dict[str, Any]] = []
    if message_subtype and status == "completed" and (arguments.get("message") or arguments.get("prompt")) is not None:
        delivered_item = make_content_item("", arguments.get("message") or arguments.get("prompt"), "message_function", "delivered message content", bundle.payload_ref(tool.get("raw_invocation_payload_id")), "/payload/arguments/message")
        delivery_edge = next((
            edge for edge in bundle.state.get("interaction_edges", {}).values()
            if edge.get("source", {}).get("tool_call_id") == tool["tool_call_id"]
        ), None)
        target_item_id = delivery_edge.get("target", {}).get("item_id") if delivery_edge else None
        if target_item_id:
            delivered_item["trace_content_id"] = target_item_id
        output_items.append(delivered_item)
    if result is not None:
        result_item = make_content_item("", result, "tool", f"complete {tool_name} result", bundle.payload_ref(tool.get("raw_result_payload_id")), "/")
        if tool.get("model_visible_output_item_ids"):
            result_item["trace_content_ids"] = tool["model_visible_output_item_ids"]
        output_items.append(result_item)
    accesses = _external_accesses(bundle, tool, invocation, result, status, scenario_root) if operation_type == "tool_call" else []
    return {
        "sort_seq": event["seq"],
        "raw_operation_ref": {"type": "tool_call", "id": tool["tool_call_id"], "start_seq": event["seq"]},
        "operation_type": operation_type,
        "operation_subtype": operation_subtype,
        "actor": _actor(actor),
        "receivers": receivers,
        "timing": {"started_at": iso_time(tool.get("execution", {}).get("started_at_unix_ms")), "ended_at": iso_time(ended_at_unix_ms)},
        "status": status,
        "failure": failure,
        "input": input_items,
        "output": output_items,
        "external_accesses": accesses,
        "effects": [],
        "codex_turn_id": tool.get("started_by_codex_turn_id"),
        "model_visible_call_item_ids": tool.get("model_visible_call_item_ids", []),
        "model_visible_output_item_ids": tool.get("model_visible_output_item_ids", []),
        "message_content": arguments.get("message") or arguments.get("prompt") or (raw_arguments if isinstance(raw_arguments, str) else None),
    }


def _build_agent_result_candidate(
    bundle: TraceBundle,
    event: dict[str, Any],
    by_thread: dict[str, dict[str, Any]],
) -> dict[str, Any]:
    payload = event["payload"]
    actor = by_thread[payload["child_thread_id"]]
    receiver = by_thread[payload["parent_thread_id"]]
    raw_ref = bundle.payload_ref((payload.get("carried_payload") or {}).get("raw_payload_id"))
    message = payload.get("message", "")
    target_item_id = bundle.state.get("interaction_edges", {}).get(payload["edge_id"], {}).get("target", {}).get("item_id")
    input_item = make_content_item("", message, "agent", "agent result message", raw_ref, "/message")
    output_item = make_content_item("", message, "message_function", "delivered agent result", raw_ref, "/message")
    if target_item_id:
        output_item["trace_content_id"] = target_item_id
    return {
        "sort_seq": event["seq"],
        "raw_operation_ref": {"type": "agent_result_edge", "id": payload["edge_id"], "start_seq": event["seq"]},
        "operation_type": "message_send",
        "operation_subtype": "agent_result",
        "actor": _actor(actor),
        "receivers": [{**_actor(receiver), "requested_name": receiver["agent_path"]}],
        "timing": {"started_at": iso_time(event.get("wall_time_unix_ms")), "ended_at": iso_time(event.get("wall_time_unix_ms"))},
        "status": "completed",
        "failure": None,
        "input": [input_item],
        "output": [output_item],
        "external_accesses": [],
        "effects": [],
        "codex_turn_id": payload.get("child_codex_turn_id"),
        "message_content": message,
    }


def _harness_candidates(bundle: TraceBundle, by_thread: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
    turns = bundle.state.get("codex_turns", {})
    first_turn_by_thread: dict[str, str] = {}
    for turn_id, turn in sorted(turns.items(), key=lambda pair: pair[1].get("execution", {}).get("started_seq", 10**12)):
        first_turn_by_thread.setdefault(turn["thread_id"], turn_id)
    candidates = []
    for item_id, item in bundle.conversation_items.items():
        if item.get("role") != "user" or item.get("produced_by"):
            continue
        turn_id = item.get("codex_turn_id")
        if not turn_id or first_turn_by_thread.get(item.get("thread_id")) == turn_id:
            continue
        content = item_text(item.get("body"))
        if content.lstrip().startswith("<environment_context>"):
            continue
        turn = turns.get(turn_id, {})
        receiver = by_thread.get(item["thread_id"])
        seq = float(turn.get("execution", {}).get("started_seq", 10**12)) - 0.5
        candidates.append({
            "sort_seq": seq,
            "raw_operation_ref": {"type": "conversation_item", "id": item_id, "start_seq": None},
            "operation_type": "message_send",
            "operation_subtype": "user_input",
            "actor": _actor(None),
            "receivers": [{**_actor(receiver), "requested_name": receiver["agent_path"]}] if receiver else [],
            "timing": {"started_at": iso_time(item.get("first_seen_at_unix_ms")), "ended_at": iso_time(item.get("first_seen_at_unix_ms"))},
            "status": "completed",
            "failure": None,
            "input": [make_content_item("", content, "user", "user message", None, item_id)],
            "output": [make_content_item("", content, "message_function", "delivered user message", None, item_id)],
            "external_accesses": [],
            "effects": [],
            "codex_turn_id": turn_id,
            "message_content": content,
        })
    return candidates


def _populate_effects(operation: dict[str, Any]) -> None:
    effects: list[dict[str, Any]] = []
    if operation["status"] == "failed":
        visible_outputs = [
            item
            for item in operation["output"]
            if item.get("carrier", {}).get("type") != "runtime_context"
        ]
        if operation["actor"]["agent_id"].startswith("A") and visible_outputs:
            effects.append({
                "effect_id": "",
                "effect_type": "add_information_to_agent",
                "summary": f"Add the observed operation error to {operation['actor']['agent_id']}.",
                "target_agent_id": operation["actor"]["agent_id"],
                "addition_type": "error_information",
                "added_content": [
                    _effect_content(item["content"], item["content_id"], "tool_result", item["carrier"]["name"])
                    for item in visible_outputs
                ],
            })
    if operation["status"] != "failed" and operation["operation_type"] == "message_send":
        message = operation.get("message_content")
        if message is not None and operation["receivers"] and operation["output"]:
            for receiver in operation["receivers"]:
                if not receiver.get("agent_id"):
                    continue
                effects.append({
                    "effect_id": "",
                    "effect_type": "add_information_to_agent",
                    "summary": f"Deliver the message to {receiver['agent_id']} immediately after the operation.",
                    "target_agent_id": receiver["agent_id"],
                    "addition_type": "spawn_initial_context" if operation["operation_subtype"] == "spawn" else "message",
                    "added_content": [_effect_content(message, operation["output"][0]["content_id"], "agent_message", operation["operation_subtype"])],
                })
        delivery_results = [item for item in operation["output"][1:] if item["carrier"]["type"] == "tool_result"]
        if operation["actor"]["agent_id"].startswith("A") and delivery_results:
            effects.append({
                "effect_id": "",
                "effect_type": "add_information_to_agent",
                "summary": f"Add the delivery result to {operation['actor']['agent_id']}.",
                "target_agent_id": operation["actor"]["agent_id"],
                "addition_type": "runtime_information",
                "added_content": [_effect_content(item["content"], item["content_id"], "tool_result", item["carrier"]["name"]) for item in delivery_results],
            })
    elif operation["status"] != "failed" and operation["operation_type"] == "model_call":
        visible = [item for item in operation["output"] if item["carrier"]["type"] == "assistant_message"]
        if visible:
            effects.append({
                "effect_id": "",
                "effect_type": "add_information_to_agent",
                "summary": f"Add the model response to {operation['actor']['agent_id']}.",
                "target_agent_id": operation["actor"]["agent_id"],
                "addition_type": "reasoning_result",
                "added_content": [_effect_content(item["content"], item["content_id"], "model_response", item["carrier"]["name"]) for item in visible],
            })
    elif operation["operation_type"] == "tool_call":
        if operation["status"] != "failed" and operation["output"]:
            effects.append({
                "effect_id": "",
                "effect_type": "add_information_to_agent",
                "summary": f"Add the tool result to {operation['actor']['agent_id']}.",
                "target_agent_id": operation["actor"]["agent_id"],
                "addition_type": "tool_result",
                "added_content": [_effect_content(operation["output"][0]["content"], operation["output"][0]["content_id"], "tool_result", operation["operation_subtype"])],
            })
        for access in operation["external_accesses"]:
            if access["status"] != "completed" or access["access_type"] not in {"create", "update", "delete", "rename"}:
                continue
            change_type = "modify" if access["access_type"] == "update" else access["access_type"]
            raw_update = operation["input"][0]["content"]
            effects.append({
                "effect_id": "",
                "effect_type": "update_external_resource",
                "summary": f"{change_type.title()} {access['resource_name']}.",
                "resource_update": {
                    "resource_type": access["resource_type"],
                    "resource_name": access["resource_name"],
                    "change_type": change_type,
                    "old_name": access.get("detail", {}).get("old_name"),
                    "new_name": access.get("detail", {}).get("new_name"),
                    "before_content": None,
                    "after_content": None,
                    "diff": raw_update if operation["operation_subtype"] == "apply_patch" else None,
                    "update_content": {"complete_request": raw_update},
                },
                "source_output_refs": [{"content_id": operation["output"][0]["content_id"], "mapping_type": "full", "span": None, "field_path": None}] if operation["output"] else [],
            })
    operation["effects"] = effects
    for index, effect in enumerate(effects):
        effect["effect_id"] = f"{operation['operation_id']}E{index}"


def build_operations(bundle: TraceBundle, scenario_root: str | None = None) -> dict[str, Any]:
    agents, by_thread = build_agents(bundle)
    events = _event_maps(bundle)
    candidates: list[dict[str, Any]] = []
    for call in bundle.state.get("inference_calls", {}).values():
        event = events["inference_started"].get(call["inference_call_id"])
        if event:
            candidates.append(_build_model_candidate(bundle, call, event, by_thread[call["thread_id"]]))
    for tool in bundle.state.get("tool_calls", {}).values():
        event = events["tool_call_started"].get(tool["tool_call_id"])
        if event:
            candidates.append(_build_tool_candidate(bundle, tool, event, by_thread[tool["thread_id"]], by_thread, scenario_root))
    for event in events["agent_result_observed"].values():
        candidates.append(_build_agent_result_candidate(bundle, event, by_thread))
    candidates.extend(_harness_candidates(bundle, by_thread))
    candidates.sort(key=lambda value: (value["sort_seq"], value["raw_operation_ref"]["id"]))

    operations: list[dict[str, Any]] = []
    run_id = bundle.state.get("rollout_id") or bundle.state.get("trace_id")
    for index, candidate in enumerate(candidates):
        candidate.pop("sort_seq", None)
        operation = {
            "schema_version": OPERATION_SCHEMA,
            "run_id": run_id,
            "operation_id": f"O{index}",
            "operation_index": index,
            "derived": {},
            **candidate,
        }
        reindex_items(operation)
        for access_index, access in enumerate(operation["external_accesses"]):
            access["access_id"] = f"O{index}A{access_index}"
        _populate_effects(operation)
        operation["derived"] = _derive(operation)
        operations.append(operation)
    return {
        "schema_version": OPERATION_SCHEMA,
        "run_id": run_id,
        "trace_id": bundle.state.get("trace_id"),
        "canonical_order": "raw_trace_start_event_order",
        "source": {"format": "codex", "harness": "Codex", "adapter_version": "codex-guide-v1"},
        "state_observation": {"mode": "trace_reconstruction", "initial_context_placement": "activation_assembly"},
        "agents": agents,
        "operations": operations,
    }
