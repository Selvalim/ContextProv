from __future__ import annotations

import json
import re
from typing import Any

from .action_analysis import require_valid_action_analysis
from .action_observation import ReadDisplay, read_display
from .common import canonical_text, clone, compact_preview, digest, item_text, unique


_PURPOSE_STOPWORDS = {
    "about", "after", "agent", "before", "current", "from", "into", "only",
    "should", "that", "their", "then", "these", "this", "through", "using", "with",
}


def _purpose_terms(value: str) -> set[str]:
    return {
        token
        for token in re.findall(r"[a-z0-9_./-]+", canonical_text(value).lower())
        if len(token) >= 4 and token not in _PURPOSE_STOPWORDS
    }


def _goal_units(
    states_by_id: dict[str, dict[str, Any]],
    state_id: str,
    agent_id: str,
    purpose: str,
) -> list[str]:
    state = states_by_id.get(state_id, {})
    agent = next((value for value in state.get("agents", []) if value["agent_id"] == agent_id), None)
    if not agent:
        return []
    purpose_terms = _purpose_terms(purpose)
    matches: list[str] = []
    units = agent.get("information_units", agent.get("units", []))
    for unit in units:
        if unit.get("label") != "goal" and unit.get("role") != "c_goal":
            continue
        candidate_terms = _purpose_terms(
            f"{unit.get('title') or unit.get('summary') or ''} {unit.get('content') or ''}"
        )
        overlap = purpose_terms & candidate_terms
        denominator = min(len(purpose_terms), len(candidate_terms))
        if denominator and len(overlap) >= min(2, denominator) and len(overlap) / denominator >= 0.34:
            matches.append(unit["unit_id"])
    return matches


def _operation_index(operation_id: str) -> int:
    return int(operation_id[1:])


def _global_goal_units(
    states_by_id: dict[str, dict[str, Any]],
    state_id: str,
    purpose: str,
) -> list[str]:
    state = states_by_id.get(state_id, {})
    purpose_key = canonical_text(purpose)
    if not purpose_key:
        return []
    matches: list[str] = []
    global_state = state.get("global", {})
    units = global_state.get("information_units", global_state.get("units", []))
    for unit in units:
        if unit.get("label") != "goal" and unit.get("role") != "c_goal":
            continue
        candidate_keys = [
            canonical_text(unit.get("title") or unit.get("summary") or ""),
            canonical_text(unit.get("content") or ""),
        ]
        if any(
            candidate_key
            and (
                purpose_key == candidate_key
                or purpose_key in candidate_key
                or candidate_key in purpose_key
            )
            for candidate_key in candidate_keys
        ):
            matches.append(unit["global_unit_id"])
    return unique(matches)


def _group_shared_goal(operations: list[dict[str, Any]]) -> str | None:
    counts: dict[str, tuple[str, int]] = {}
    for operation in operations:
        value = operation["derived"]["semantic_signature"].get("shared_goal")
        if not value:
            continue
        key = canonical_text(value)
        original, count = counts.get(key, (str(value), 0))
        counts[key] = (original, count + 1)
    if not counts:
        return None
    return max(counts.values(), key=lambda entry: entry[1])[0]


def _behavior_phrase(value: str) -> str:
    if value == "Generate a model response":
        return "model reasoning"
    if value == "Send information to another agent":
        return "cross-agent communication"
    if value.startswith("Execute "):
        return f"{value[8:]} tool execution"
    return value[:1].lower() + value[1:] if value else value


_SUBAGENT_NOTIFICATION = re.compile(
    r"^\s*<subagent_notification>\s*(\{.*\})\s*</subagent_notification>\s*$",
    re.DOTALL,
)
_MAS_CONTENT = re.compile(r"<mas\s+[^>]*>(.*?)</mas>", re.IGNORECASE | re.DOTALL)
_ACTIVITY_TERMS = re.compile(
    r"\b(?:blocked|checked|completed|confirmed|coordinated|created|fixed|inspected|"
    r"made no|passed|produced|queued|reported|updated|validated|verified|wrote)\b",
    re.IGNORECASE,
)


def _unwrap_report(value: Any) -> str:
    text = item_text(value).strip()
    match = _SUBAGENT_NOTIFICATION.match(text)
    if match:
        try:
            decoded = json.loads(match.group(1))
        except json.JSONDecodeError:
            decoded = None
        status = decoded.get("status") if isinstance(decoded, dict) else None
        if isinstance(status, dict):
            for status_name in ("completed", "failed", "errored", "cancelled"):
                if isinstance(status.get(status_name), str):
                    return status[status_name]
    try:
        decoded = json.loads(text)
    except json.JSONDecodeError:
        decoded = None
    if isinstance(decoded, dict) and isinstance(decoded.get("content"), str):
        return decoded["content"]
    return text


def _clean_report(value: Any) -> str:
    text = _unwrap_report(value)
    text = _MAS_CONTENT.sub(lambda match: f" {match.group(1)} ", text)
    text = re.sub(r"</?[A-Za-z_][^>]*>", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def _reported_result(operations: list[dict[str, Any]]) -> str:
    for operation in reversed(operations):
        if operation.get("operation_subtype") == "agent_result":
            value = operation.get("message_content")
            if value is None and operation.get("output"):
                value = operation["output"][-1].get("content")
            report = _clean_report(value) if value is not None else ""
            if report:
                return report
        if operation.get("operation_type") == "model_call":
            for item in reversed(operation.get("output", [])):
                if item.get("source", {}).get("type") != "model":
                    continue
                content = item.get("content")
                if content is None:
                    continue
                if isinstance(content, dict) and content.get("type") != "message":
                    # Function calls and encrypted reasoning are model output
                    # records, but neither is an agent's reported result.
                    continue
                report = _clean_report(content)
                if report:
                    return report
    return ""


def _past_tense(verb: str) -> str:
    irregular = {
        "be": "was",
        "do": "did",
        "go": "went",
        "have": "had",
        "make": "made",
        "read": "read",
        "send": "sent",
        "write": "wrote",
    }
    lower = verb.lower()
    if lower in irregular:
        return irregular[lower]
    if lower.endswith("e"):
        return f"{verb}d"
    if lower.endswith("y") and len(verb) > 1 and lower[-2] not in "aeiou":
        return f"{verb[:-1]}ied"
    return f"{verb}ed"


def _retrospective_sentence(value: str) -> str:
    sentence = value.strip()
    future = re.match(r"^I(?:'|’)ll\s+([A-Za-z]+)\s+(.*)$", sentence)
    if future:
        return f"Reported an intention to {future.group(1).lower()} {future.group(2)}"
    sentence = re.sub(
        r"^I(?:'|’)m ready, but I need\s+",
        "Reported readiness but remained blocked pending ",
        sentence,
        flags=re.IGNORECASE,
    )
    sentence = re.sub(
        r"^The follow-up is queued\s+",
        "Queued the follow-up ",
        sentence,
        flags=re.IGNORECASE,
    )
    return sentence


def _activity_title(report: str) -> str:
    sentences = [
        _retrospective_sentence(sentence)
        for sentence in re.split(r"(?<=[.!?])\s+", report)
        if sentence.strip() and sentence.strip().lower() not in {"done.", "completed."}
    ]
    if not sentences:
        return ""
    selected = [sentences[0]]
    if len(sentences[0]) < 60:
        evidence = next(
            (
                sentence
                for sentence in sentences[1:]
                if _ACTIVITY_TERMS.search(sentence)
            ),
            None,
        )
        if evidence and len(evidence) <= 300:
            selected.append(evidence)
    return " ".join(selected)


def _resource_list(values: list[str], limit: int = 5) -> str:
    shown = values[:limit]
    suffix = f" and {len(values) - limit} more" if len(values) > limit else ""
    return f"{', '.join(shown)}{suffix}"


def _message_was_delivered(operation: dict[str, Any]) -> bool:
    if operation.get("status") != "completed":
        return False
    recipients = {
        receiver["agent_id"]
        for receiver in operation.get("receivers", [])
        if receiver.get("agent_id")
    }
    addition_type = (
        "spawn_initial_context"
        if operation.get("operation_subtype") == "spawn"
        else "message"
    )
    return any(
        effect.get("effect_type") == "add_information_to_agent"
        and effect.get("target_agent_id") in recipients
        and effect.get("addition_type") == addition_type
        for effect in operation.get("effects", [])
    )


def _activity_clauses(operations: list[dict[str, Any]]) -> list[str]:
    # Shell directory-create accesses are inferred from commands. Idempotent
    # mkdir and compound-command fallbacks do not establish a new directory.
    directory_requests = unique(
        access["resource_name"]
        for operation in operations
        for access in operation.get("external_accesses", [])
        if operation.get("operation_subtype") == "exec_command"
        and access.get("status") == "completed"
        and access.get("access_type") == "create"
        and access.get("resource_type") == "directory"
    )
    changes = {
        access_type: unique(
            access["resource_name"]
            for operation in operations
            for access in operation.get("external_accesses", [])
            if access.get("status") == "completed"
            and access.get("access_type") == access_type
            and not (
                access_type == "create"
                and access.get("resource_type") == "directory"
                and operation.get("operation_subtype") == "exec_command"
            )
        )
        for access_type in ("create", "update", "delete", "rename")
    }
    changed = unique(
        directory_requests + [
            resource_name
            for resources in changes.values()
            for resource_name in resources
        ]
    )
    observations: dict[ReadDisplay, list[str]] = {kind: [] for kind in ReadDisplay}
    execution_requests: list[str] = []
    for operation in operations:
        for access in operation.get("external_accesses", []):
            name = access["resource_name"]
            if access.get("access_type") == "execute":
                # Execution targets (including PDF tools) are requests, not
                # proof that file contents were returned. A pipeline may exit
                # zero even when the requested executable was unavailable.
                execution_requests.append(name)
            elif access.get("status") == "completed" and name not in changed:
                if access.get("access_type") in {"read", "list", "search", "fetch"}:
                    observations[read_display(operation, access)].append(name)
    inspected = unique(observations[ReadDisplay.CONTENT])
    metadata = unique(name for name in observations[ReadDisplay.METADATA] if name not in inspected)
    indirect = unique(name for name in observations[ReadDisplay.INDIRECT] if name not in inspected + metadata)
    listings = unique(name for name in observations[ReadDisplay.LISTING] if name not in inspected)
    validations = unique(name for name in observations[ReadDisplay.VALIDATION] if name not in inspected)
    messages = [
        operation
        for operation in operations
        if operation.get("operation_type") == "message_send"
        and operation.get("operation_subtype") in {"spawn", "direct", "followup", "agent_result"}
    ]
    subtypes = [
        operation["operation_subtype"]
        for operation in messages
        if _message_was_delivered(operation)
    ]
    clauses: list[str] = []
    if inspected:
        clauses.append(f"inspected {_resource_list(inspected)}")
    if metadata:
        clauses.append(f"checked counts or metadata for {_resource_list(metadata)}")
    if listings:
        clauses.append(f"listed {_resource_list(listings)}")
    if validations:
        clauses.append(f"checked JSON validity for {_resource_list(validations)}")
    if indirect:
        clauses.append(f"used {_resource_list(indirect)} as copy input")
    unavailable_count = len(observations[ReadDisplay.UNAVAILABLE_RESULT])
    if unavailable_count:
        clauses.append(
            f"made {unavailable_count} external access request{'s' if unavailable_count != 1 else ''} "
            "without captured results"
        )
    if execution_requests:
        clauses.append(f"requested execution involving {_resource_list(unique(execution_requests))}")
    if directory_requests:
        clauses.append(f"requested directory creation for {_resource_list(directory_requests)}")
    for access_type, verb in (
        # A successful Add File or touch can overwrite an existing path. The
        # frozen create classification contains no independent absence proof.
        ("create", "wrote"),
        ("update", "updated"),
        ("delete", "deleted"),
        ("rename", "renamed"),
    ):
        if changes[access_type]:
            clauses.append(f"{verb} {_resource_list(changes[access_type])}")
    spawn_count = subtypes.count("spawn")
    if spawn_count:
        clauses.append(f"spawned {spawn_count} agent{'s' if spawn_count != 1 else ''}")
    handoff_count = sum(subtype in {"direct", "followup"} for subtype in subtypes)
    if handoff_count:
        clauses.append(
            f"sent {handoff_count} delegation or handoff message{'s' if handoff_count != 1 else ''}"
        )
    if "agent_result" in subtypes:
        clauses.append("reported the resulting status")
    failed_count = sum(operation.get("status") == "failed" for operation in messages)
    unconfirmed_count = len(messages) - len(subtypes) - failed_count
    if failed_count:
        clauses.append(
            f"made {failed_count} failed message delivery attempt{'s' if failed_count != 1 else ''}"
        )
    if unconfirmed_count:
        clauses.append(
            f"made {unconfirmed_count} message delivery attempt{'s' if unconfirmed_count != 1 else ''} "
            "without confirmed delivery"
        )
    for operation in operations:
        if operation.get("operation_type") != "model_call" or operation.get("status") == "completed":
            continue
        failure = operation.get("failure") or {}
        status = "cancelled" if failure.get("failure_type") == "cancelled" else operation.get("status", "unknown")
        output_scope = " without recorded output" if not operation.get("output") else " with recorded output"
        clauses.append(f"had model call {operation['operation_id']} recorded as {status}{output_scope}")
    if not clauses:
        model_count = sum(
            operation.get("operation_type") == "model_call" for operation in operations
        )
        if model_count:
            clauses.append(
                f"made {model_count} model call{'s' if model_count != 1 else ''}"
            )
    return clauses


def _activity_summary(
    subject: str,
    operations: list[dict[str, Any]],
    leading_clauses: list[str] | None = None,
) -> tuple[str, str, str | None]:
    report = _reported_result(operations)
    clauses = [*(leading_clauses or []), *_activity_clauses(operations)]
    evidence = f"{subject} " + ", ".join(clauses) + "." if clauses else ""
    # Titles describe observed trace activity. A model's self-report remains
    # available as the outcome and in the detailed summary, but cannot turn an
    # inspection-only action into an unsupported implementation claim.
    title = evidence or _activity_title(report)
    if not title:
        count = len(operations)
        title = f"{subject} had {count} recorded operation{'s' if count != 1 else ''}."
    summary_parts = [evidence] if evidence else []
    if report:
        summary_parts.append(f"Reported result: {compact_preview(report, 700)}")
    return title, " ".join(summary_parts), report or None


def _states_by_id(state_data: dict[str, Any] | list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    states = state_data if isinstance(state_data, list) else state_data["states"]
    return {state["state_id"]: state for state in states}


def _action_effects(operations: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [
        {"source_operation_id": operation["operation_id"], **clone(effect)}
        for operation in operations
        for effect in operation.get("effects", [])
    ]


def _action_resources(operations: list[dict[str, Any]]) -> list[str]:
    return unique(
        resource
        for operation in operations
        for resource in operation.get("derived", {})
        .get("semantic_signature", {})
        .get("resource_names", [])
    )


def build_actions(
    normalized: dict[str, Any],
    state_data: dict[str, Any] | list[dict[str, Any]],
    analysis: dict[str, Any],
) -> dict[str, Any]:
    """Materialize action provenance from analyst-owned semantic boundaries."""
    require_valid_action_analysis(normalized, analysis)
    operations_by_id = {
        operation["operation_id"]: operation
        for operation in normalized["operations"]
    }
    # Only action-start snapshots are used to ground goals. Avoid retaining the
    # whole native graph when its ordered states are backed by temporary files.
    state_sequence = state_data if isinstance(state_data, list) else state_data["states"]
    start_indexes = {
        min(_operation_index(operation_id) for operation_id in row["operation_ids"])
        for row in analysis["agent_actions"]
    }
    states_by_id = {f"S{index}": state_sequence[index] for index in start_indexes}
    agent_names = {
        agent["agent_id"]: agent.get("agent_name") or agent["agent_id"]
        for agent in normalized["agents"]
    }

    action_indexes: dict[str, int] = {}
    agent_actions: list[dict[str, Any]] = []
    for analyzed in analysis["agent_actions"]:
        agent_id = analyzed["agent_id"]
        action_index = action_indexes.get(agent_id, 0)
        action_indexes[agent_id] = action_index + 1
        operations = [
            operations_by_id[operation_id]
            for operation_id in analyzed["operation_ids"]
        ]
        first = operations[0]
        last = operations[-1]
        start_state_id = f"S{first['operation_index']}"
        activity_title, activity_detail, _ = _activity_summary(
            agent_names[agent_id],
            operations,
        )
        agent_actions.append(
            {
                "action_id": analyzed["action_id"],
                "action_index": action_index,
                "agent_id": agent_id,
                "operation_ids": clone(analyzed["operation_ids"]),
                "start_operation_id": first["operation_id"],
                "end_operation_id": last["operation_id"],
                "start_state_id": start_state_id,
                "end_state_id": f"S{last['operation_index'] + 1}",
                "title": compact_preview(activity_title, 260),
                "purpose": analyzed["goal"],
                "expected_outcome": analyzed["expected_outcome"],
                "shared_goal": _group_shared_goal(operations),
                "activity_summary": activity_title,
                "summary": activity_detail,
                "status": analyzed["status"],
                "outcome": analyzed["outcome"],
                "outcome_evidence_operation_ids": clone(
                    analyzed["outcome_evidence_operation_ids"]
                ),
                "goal_unit_ids": _goal_units(
                    states_by_id,
                    start_state_id,
                    agent_id,
                    analyzed["goal"],
                ),
                "resource_names": _action_resources(operations),
                "boundary_before": clone(analyzed["boundary_before"]),
                "continuation_of_action_id": analyzed[
                    "continuation_of_action_id"
                ],
                "same_action_triggers": clone(analyzed["same_action_triggers"]),
                "action_effects": _action_effects(operations),
            }
        )

    agent_action_by_id = {
        action["action_id"]: action for action in agent_actions
    }
    global_actions: list[dict[str, Any]] = []
    for global_action_index, analyzed in enumerate(analysis["global_actions"]):
        members = [
            agent_action_by_id[action_id]
            for action_id in analyzed["member_action_ids"]
        ]
        operation_ids = sorted(
            unique(
                operation_id
                for member in members
                for operation_id in member["operation_ids"]
            ),
            key=_operation_index,
        )
        operations = [
            operations_by_id[operation_id] for operation_id in operation_ids
        ]
        first = operations[0]
        last = operations[-1]
        participating_agent_ids = unique(
            member["agent_id"] for member in members
        )
        activity_title, activity_detail, _ = _activity_summary(
            "The MAS",
            operations,
            [
                f"coordinated {len(participating_agent_ids)} agents through "
                f"{len(members)} agent actions"
            ],
        )
        global_action_id = analyzed["global_action_id"]
        global_actions.append(
            {
                "global_action_id": global_action_id,
                "global_action_index": global_action_index,
                "member_action_ids": clone(analyzed["member_action_ids"]),
                "participating_agent_ids": participating_agent_ids,
                "operation_ids": operation_ids,
                "start_operation_id": first["operation_id"],
                "end_operation_id": last["operation_id"],
                "start_state_id": f"S{first['operation_index']}",
                "end_state_id": f"S{last['operation_index'] + 1}",
                "title": compact_preview(activity_title, 260),
                "purpose": analyzed["motive"],
                "activity_summary": activity_title,
                "summary": activity_detail,
                "status": analyzed["status"],
                "outcome": analyzed["outcome"],
                "outcome_evidence_operation_ids": clone(
                    analyzed["outcome_evidence_operation_ids"]
                ),
                "global_goal_unit_ids": _global_goal_units(
                    states_by_id,
                    f"S{first['operation_index']}",
                    analyzed["motive"],
                ),
                "resource_names": _action_resources(operations),
                "boundary_before": clone(analyzed["boundary_before"]),
                "continuation_of_global_action_id": analyzed[
                    "continuation_of_global_action_id"
                ],
                "plan_ids": [
                    plan["plan_id"]
                    for plan in analysis["plan_versions"]
                    if plan["global_action_id"] == global_action_id
                ],
                "action_effects": _action_effects(operations),
            }
        )

    return {
        "schema_version": "action-aggregation-v0.4",
        "run_id": normalized["run_id"],
        "analysis_schema_version": analysis["schema_version"],
        "analysis_fingerprint": digest(analysis, length=32),
        "segmentation_policy": {
            "global_action_boundary": "shared_motive_change",
            "agent_action_boundary": "independently_assessable_outcome_subgoal",
            "operation_coverage": "exactly_once_per_recorded_agent",
            "source": "analyst_with_deterministic_validation",
        },
        "agent_actions": agent_actions,
        "global_actions": global_actions,
        "plan_versions": clone(analysis["plan_versions"]),
    }
