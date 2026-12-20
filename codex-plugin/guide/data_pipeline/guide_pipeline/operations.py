"""Effect and status evidence for recorded deliveries and tool calls."""

import re
from typing import Any

from .common import json_format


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
    if tool_name == "exec_command" and status != "failed" and result_exit_code not in (None, 0):
        return "failed", {
            "failure_type": "tool_error",
            "reason": f"Tool result reports process exit code {result_exit_code}.",
            "raw_status": "result_exit_code",
        }
    return status, failure


def _effect_content(
    content: Any, output_id: str, carrier_type: str, carrier_name: str
) -> dict[str, Any]:
    return {
        "content": content,
        "carrier": {"type": carrier_type, "name": carrier_name},
        "source_output_refs": [
            {
                "content_id": output_id,
                "mapping_type": "full",
                "span": None,
                "field_path": None,
            }
        ],
        "format": json_format(content),
    }


def _populate_effects(operation: dict[str, Any]) -> None:
    effects: list[dict[str, Any]] = []
    if operation["status"] == "failed":
        visible_outputs = [
            item
            for item in operation["output"]
            if item.get("carrier", {}).get("type") != "runtime_context"
        ]
        if operation["actor"]["agent_id"].startswith("A") and visible_outputs:
            effects.append(
                {
                    "effect_id": "",
                    "effect_type": "add_information_to_agent",
                    "summary": f"Add the observed operation error to {operation['actor']['agent_id']}.",
                    "target_agent_id": operation["actor"]["agent_id"],
                    "addition_type": "error_information",
                    "added_content": [
                        _effect_content(
                            item["content"], item["content_id"], "tool_result", item["carrier"]["name"]
                        )
                        for item in visible_outputs
                    ],
                }
            )
    if operation["status"] != "failed" and operation["operation_type"] == "message_send":
        message = operation.get("message_content")
        if message is not None and operation["receivers"] and operation["output"]:
            for receiver in operation["receivers"]:
                if not receiver.get("agent_id"):
                    continue
                effects.append(
                    {
                        "effect_id": "",
                        "effect_type": "add_information_to_agent",
                        "summary": f"Deliver the message to {receiver['agent_id']} immediately after the operation.",
                        "target_agent_id": receiver["agent_id"],
                        "addition_type": "spawn_initial_context"
                        if operation["operation_subtype"] == "spawn"
                        else "message",
                        "added_content": [
                            _effect_content(
                                message,
                                operation["output"][0]["content_id"],
                                "agent_message",
                                operation["operation_subtype"],
                            )
                        ],
                    }
                )
        delivery_results = [
            item for item in operation["output"][1:] if item["carrier"]["type"] == "tool_result"
        ]
        if operation["actor"]["agent_id"].startswith("A") and delivery_results:
            effects.append(
                {
                    "effect_id": "",
                    "effect_type": "add_information_to_agent",
                    "summary": f"Add the delivery result to {operation['actor']['agent_id']}.",
                    "target_agent_id": operation["actor"]["agent_id"],
                    "addition_type": "runtime_information",
                    "added_content": [
                        _effect_content(
                            item["content"], item["content_id"], "tool_result", item["carrier"]["name"]
                        )
                        for item in delivery_results
                    ],
                }
            )
    elif operation["status"] != "failed" and operation["operation_type"] == "model_call":
        visible = [
            item for item in operation["output"] if item["carrier"]["type"] == "assistant_message"
        ]
        if visible:
            effects.append(
                {
                    "effect_id": "",
                    "effect_type": "add_information_to_agent",
                    "summary": f"Add the model response to {operation['actor']['agent_id']}.",
                    "target_agent_id": operation["actor"]["agent_id"],
                    "addition_type": "reasoning_result",
                    "added_content": [
                        _effect_content(
                            item["content"],
                            item["content_id"],
                            "model_response",
                            item["carrier"]["name"],
                        )
                        for item in visible
                    ],
                }
            )
    elif operation["operation_type"] == "tool_call":
        if operation["status"] != "failed" and operation["output"]:
            effects.append(
                {
                    "effect_id": "",
                    "effect_type": "add_information_to_agent",
                    "summary": f"Add the tool result to {operation['actor']['agent_id']}.",
                    "target_agent_id": operation["actor"]["agent_id"],
                    "addition_type": "tool_result",
                    "added_content": [
                        _effect_content(
                            operation["output"][0]["content"],
                            operation["output"][0]["content_id"],
                            "tool_result",
                            operation["operation_subtype"],
                        )
                    ],
                }
            )
        for access in operation["external_accesses"]:
            if access["status"] != "completed" or access["access_type"] not in {
                "create",
                "update",
                "delete",
                "rename",
            }:
                continue
            change_type = "modify" if access["access_type"] == "update" else access["access_type"]
            raw_update = operation["input"][0]["content"]
            effects.append(
                {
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
                    "source_output_refs": [
                        {
                            "content_id": operation["output"][0]["content_id"],
                            "mapping_type": "full",
                            "span": None,
                            "field_path": None,
                        }
                    ]
                    if operation["output"]
                    else [],
                }
            )
    operation["effects"] = effects
    for index, effect in enumerate(effects):
        effect["effect_id"] = f"{operation['operation_id']}E{index}"
