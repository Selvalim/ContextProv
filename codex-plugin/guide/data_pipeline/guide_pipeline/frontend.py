from __future__ import annotations

from typing import Any

from .common import FRONTEND_ROLES, clone, compact_preview, item_text
from .source_inventory import SourceId, content_views, is_context_item


def _native_input_authority(item: dict[str, Any]) -> str:
    source = item.get("source", {})
    carrier = item.get("carrier", {})
    if source.get("agent_id") is not None:
        return "trace"
    if source.get("type") == "user" and carrier.get("type") == "user_message":
        return "user"
    if (
        (source.get("type") == "system" and carrier.get("type") == "system_instruction")
        or (source.get("type") == "developer" and carrier.get("type") == "developer_instruction")
        or (source.get("type") == "harness" and carrier.get("type") in ("tool_definition", "runtime_context"))
    ):
        return "harness"
    return "trace"


def _origin(unit: dict[str, Any], native_inputs: dict[tuple[str, str], list[dict[str, Any]]] | None) -> dict[str, Any]:
    mapping = (unit.get("raw_content_mappings") or [{}])[0]
    operation_id = unit.get("created_by_operation_id")
    source_type = "trace" if operation_id is None and (unit.get("membership_evidence") or unit.get("first_seen_state_id") not in {None, "S0"}) else ("harness" if operation_id is None else ("tool" if unit.get("subtype") == "tool_result" else "agent"))
    mappings = unit.get("raw_content_mappings") or []
    if mappings and native_inputs is not None:
        supported = []
        for variant in unit.get("raw_variants", []):
            parts = variant["content_parts"]
            if variant["content"] != unit["content"] or "".join(part["text"] for part in parts) != unit["content"]:
                continue
            for realization in unit.get("occurrence_evidence", []):
                if realization["variant_id"] != variant["variant_id"] or len(realization["occurrence_ids"]) != len(parts):
                    continue
                evidence = []
                for index, part in enumerate(parts):
                    selected = [ref for ref in mappings if ref.get("variant_id") == variant["variant_id"] and ref.get("part_index") == index and ref.get("occurrence_id") == realization["occurrence_ids"][index]]
                    if len(selected) != 1:
                        break
                    ref = selected[0]
                    records = native_inputs.get((unit["agent_id"], ref.get("content_id", "")), [])
                    if len(records) != 1:
                        break
                    expected_location = "output" if records[0].get("_recorded_message_delivery") else "input"
                    if ref.get("content_location") != expected_location or ref.get("span") != part["span"] or ref.get("source_id") != part["source_id"]:
                        break
                    start, end = part["span"]["start"], part["span"]["end"]
                    if not any(view.field_path == ref.get("field_path") and SourceId.from_text(view.text).value == part["source_id"] and type(start) is int and type(end) is int and 0 <= start < end <= len(view.text) and view.text[start:end] == part["text"] for view in content_views(records[0])):
                        break
                    source = records[0].get("source", {})
                    authority = records[0].get("_recorded_authority", _native_input_authority(records[0]))
                    evidence.append((ref["content_id"], authority, source.get("agent_id")))
                # A single origin/raw_ref cannot stand for a policy assembled
                # from different authors or messages. Never borrow one part's authority.
                if evidence and len(evidence) == len(parts) and len(set(evidence)) == 1:
                    supported.append(evidence[0])
        if supported:
            content_id, source_type, source_agent_id = min(supported, key=lambda value: {"harness": 0, "user": 1}.get(value[1], 2))
            return {"source_type": source_type, "source_agent_id": source_agent_id, "raw_ref": content_id}
        if any(ref.get("content_location") == "input" for ref in mappings):
            source_type = "trace"
    return {
        "source_type": source_type,
        "source_agent_id": None,
        "raw_ref": mapping.get("content_id", ""),
    }


def _local_unit(unit: dict[str, Any], native_inputs: dict[tuple[str, str], list[dict[str, Any]]] | None) -> dict[str, Any]:
    record = {
        "unit_id": unit["unit_id"],
        "content": unit["content"],
        "summary": unit["title"],
        "role": FRONTEND_ROLES[unit["label"]],
        "kind": unit.get("subtype") or unit["label"],
        "origin": _origin(unit, native_inputs),
    }
    for key in ("membership_evidence", "conversation_scope", "resource_version_evidence", "content_parts", "raw_variants", "occurrence_evidence", "raw_content_mappings", "semantic_version_id", "global_semantic_key"):
        if key in unit:
            record[key] = clone(unit[key])
    return record


def _stable(value: str) -> str:
    if "A" in value and "U" in value:
        return value[value.index("A"):]
    if "G" in value:
        return value[value.index("G"):]
    return value


def _local_agent_id(value: str) -> str | None:
    stable = _stable(value)
    if stable.startswith("A") and "U" in stable:
        return stable.split("U", 1)[0]
    return None


def project_states(state_data: dict[str, Any], normalized: dict[str, Any]) -> list[dict[str, Any]]:
    # Native identities determine authority; creation and observation timing stay untouched.
    native_inputs: dict[tuple[str, str], list[dict[str, Any]]] = {}
    for operation in normalized["operations"]:
        for item in operation["input"]:
            input_id = item["content_id"]
            if not input_id.startswith(f"{operation['operation_id']}I") or not input_id[len(operation["operation_id"]) + 1:].isdigit():
                continue
            native_inputs.setdefault((operation["actor"]["agent_id"], input_id), []).append(item)
    if normalized.get("source", {}).get("format") == "codex-rollout":
        roots = {agent["agent_id"] for agent in normalized["agents"] if not agent.get("parent_thread_id") and agent.get("agent_role") == "main"}
        for operation in normalized["operations"]:
            if operation.get("operation_type") != "message_send" or operation.get("actor", {}).get("agent_id") != "HARNESS":
                continue
            for item in operation["output"]:
                role = item.get("source", {}).get("type")
                if role not in {"user", "developer", "system"} or operation.get("operation_subtype") != "recorded_" + role + "_message":
                    continue
                targets = {effect["target_agent_id"] for effect in operation.get("effects", [])
                           if effect.get("effect_type") == "add_information_to_agent"
                           and any(ref.get("content_id") == item["content_id"]
                                   for content in effect.get("added_content", [])
                                   for ref in content.get("source_output_refs", []))}
                for target in targets:
                    authority = "trace" if role == "user" and target not in roots else _native_input_authority(item)
                    native_inputs.setdefault((target, item["content_id"]), []).append({**item, "_recorded_message_delivery": True, "_recorded_authority": authority})
    output = []
    previous_local_records: dict[str, dict[str, Any]] = {}
    for state in state_data["states"]:
        state_index = state["state_index"]
        is_qualified = state.get("observation", {}).get("mode") == "qualified"
        modified_links = {
            link["target_state_unit_id"]: link
            for link in state["links_from_previous_state"]
            if link["relation"] == "modified"
        }
        global_mapping_by_id = {mapping["state_global_unit_id"]: mapping for mapping in state["global"]["global_to_local_mappings"]}
        global_units = []
        role_baskets = {role: [] for role in FRONTEND_ROLES.values()}
        changed_global_ids = {
            _stable(value)
            for value in state["global"]["changes_from_previous_state"]["added_unit_ids"]
            + state["global"]["changes_from_previous_state"]["modified_unit_ids"]
        }
        if state_index == 0:
            changed_global_ids = {unit["global_unit_id"] for unit in state["global"]["information_units"]}
        for unit in state["global"]["information_units"]:
            mapping = global_mapping_by_id[unit["state_global_unit_id"]]
            local_ids = [_stable(value) for value in mapping["local_state_unit_ids"]]
            member_agents = sorted({value.split("U", 1)[0] for value in local_ids})
            record = {
                "global_unit_id": unit["global_unit_id"],
                "summary": unit["title"],
                "role": FRONTEND_ROLES[unit["label"]],
                "member_unit_ids": local_ids,
                "member_agents": member_agents,
                "aggregation_relation": mapping["merge_basis"],
            }
            if "membership_evidence" in unit:
                record["membership_evidence"] = clone(unit["membership_evidence"])
            if is_qualified or unit["global_unit_id"] in changed_global_ids:
                global_units.append(record)
            role_baskets[record["role"]].append(record["global_unit_id"])
        global_to_local = []
        for mapping in state["global"]["global_to_local_mappings"]:
            global_id = _stable(mapping["state_global_unit_id"])
            if not is_qualified and global_id not in changed_global_ids:
                continue
            for local_id in mapping["local_state_unit_ids"]:
                stable_id = _stable(local_id)
                global_to_local.append({
                    "mapping_id": f"{mapping['mapping_id']}:{stable_id}",
                    "global_unit_id": global_id,
                    "target_agent_id": stable_id.split("U", 1)[0],
                    "target_unit_id": stable_id,
                    "mapping_type": mapping["merge_basis"],
                })
        agent_records = []
        for agent in state["agents"]:
            delta = agent["changes_from_previous_state"]
            changed_local_ids = {
                _stable(value)
                for value in delta["added_unit_ids"] + delta["modified_unit_ids"]
            }
            if state_index == 0:
                changed_local_ids = {unit["unit_id"] for unit in agent["information_units"]}
            units = []
            for unit in agent["information_units"]:
                record = _local_unit(unit, native_inputs)
                old = previous_local_records.get(unit["unit_id"])
                if record == old:
                    record = old
                # Evidence-only changes update the saved representation without
                # turning a continuing semantic identity into modified/add/remove.
                if is_qualified or unit["unit_id"] in changed_local_ids or previous_local_records.get(unit["unit_id"]) != record:
                    units.append(record)
                previous_local_records[unit["unit_id"]] = record
            added_ids = [unit["unit_id"] for unit in agent["information_units"]] if state_index == 0 else [_stable(value) for value in delta["added_unit_ids"]]
            agent_records.append({
                "agent_id": agent["agent_id"],
                "total_visible_units": len(agent["information_units"]),
                "state_delta": {
                    "unchanged_unit_ids": [_stable(value) for value in delta["unchanged_unit_ids"]],
                    "modified_units": [{
                        "previous_unit_id": _stable(modified_links[value]["source_state_unit_ids"][0]),
                        "current_unit_id": _stable(value),
                        "description": modified_links[value]["description"],
                    } for value in delta["modified_unit_ids"]],
                    "added_unit_ids": added_ids,
                    "removed_unit_ids": [_stable(value) for value in delta["removed_unit_ids"]],
                },
                "units": units,
            })
            if "observation" in agent:
                agent_records[-1]["observation"] = clone(agent["observation"])
        global_delta = state["global"]["changes_from_previous_state"]
        added_global_ids = [unit["global_unit_id"] for unit in state["global"]["information_units"]] if state_index == 0 else [_stable(value) for value in global_delta["added_unit_ids"]]
        cross_agent_links = []
        for link in state.get("links_from_previous_state", []):
            target_unit_id = _stable(link["target_state_unit_id"])
            target_agent_id = _local_agent_id(target_unit_id)
            if target_agent_id is None:
                continue
            source_ids_by_agent: dict[str, list[str]] = {}
            for source_state_unit_id in link.get("source_state_unit_ids", []):
                source_unit_id = _stable(source_state_unit_id)
                source_agent_id = _local_agent_id(source_unit_id)
                if source_agent_id is None or source_agent_id == target_agent_id:
                    continue
                source_ids_by_agent.setdefault(source_agent_id, []).append(source_unit_id)
            for source_agent_id, source_unit_ids in source_ids_by_agent.items():
                cross_agent_links.append({
                    "link_id": f"{link['link_id']}:{source_agent_id}",
                    "operation_id": link["operation_id"],
                    "relation": link["relation"],
                    "source_agent_id": source_agent_id,
                    "source_unit_ids": source_unit_ids,
                    "target_agent_id": target_agent_id,
                    "target_unit_id": target_unit_id,
                    "description": link.get("description", ""),
                })
        output.append({
            "state_id": state["state_id"],
            "state_index": state["state_index"],
            "after_operation_id": state["after_operation_id"],
            "before_operation_id": state["before_operation_id"],
            "agents": agent_records,
            "global": {"units": global_units, "role_baskets": role_baskets},
            "global_to_local": global_to_local,
            "cross_agent_links": cross_agent_links,
            "state_delta": {
                "added_global_unit_ids": added_global_ids,
                "removed_global_unit_ids": [_stable(value) for value in global_delta["removed_unit_ids"]],
                "modified_global_unit_pairs": [[_stable(value), _stable(value)] for value in global_delta["modified_unit_ids"]],
                "unchanged_global_unit_ids": [_stable(value) for value in global_delta["unchanged_unit_ids"]],
            },
        })
        if is_qualified:
            output[-1]["observation"] = clone(state["observation"])
            output[-1]["global"]["snapshot_units"] = clone(global_units)
    return output


def project_operations(normalized: dict[str, Any], state_data: dict[str, Any]) -> list[dict[str, Any]]:
    states = state_data["states"]
    output = []
    for operation in normalized["operations"]:
        index = operation["operation_index"]
        before = states[index]
        after = states[index + 1]
        actor = next((agent for agent in before["agents"] if agent["agent_id"] == operation["actor"]["agent_id"]), None)
        next_input = actor.get("next_operation_input") if actor else None
        input_units = []
        local_to_input = []
        if next_input:
            units_by_id = {unit["state_unit_id"]: unit for unit in actor["information_units"]}
            for position, mapping in enumerate(next_input["local_to_input_mappings"]):
                unit = units_by_id.get(mapping["source_local_state_unit_id"])
                if not unit:
                    continue
                input_unit_id = f"{operation['operation_id']}IU{position}"
                input_units.append({
                    "input_unit_id": input_unit_id,
                    "content": unit["content"],
                    "summary": unit["title"],
                    "kind": unit.get("subtype") or unit["label"],
                    "role": FRONTEND_ROLES[unit["label"]],
                    "input_role": "context",
                    "position": position,
                })
                local_to_input.append({
                    "mapping_id": mapping["mapping_id"],
                    "source_agent_id": operation["actor"]["agent_id"],
                    "source_unit_ids": [unit["unit_id"]],
                    "target_input_unit_id": input_unit_id,
                    "assembly_action": "include" if mapping["inclusion"] == "full" else "include_partial",
                })
        created = []
        invalidated = []
        for agent in after["agents"]:
            created.extend(unit["unit_id"] for unit in agent["information_units"] if unit.get("created_by_operation_id") == operation["operation_id"] and unit["state_unit_id"] in agent["changes_from_previous_state"]["added_unit_ids"])
            invalidated.extend(_stable(value) for value in agent["changes_from_previous_state"]["removed_unit_ids"])
        context_effects = []
        for effect in operation["effects"]:
            context_effects.append({
                "effect_type": effect["effect_type"],
                "target_agent_id": effect.get("target_agent_id") or operation["actor"]["agent_id"],
                "unit_id": None,
            })
        output.append({
            "operation_id": operation["operation_id"],
            "operation_index": index,
            "operation_type": operation["operation_type"],
            "summary": operation["derived"]["summary"] or f"Recorded {operation['operation_type'].replace('_', ' ')} ({operation['operation_subtype']}).",
            "summary_status": "analyst_authored" if operation["derived"].get("explanation_evidence") else "pending",
            "actor_agent_id": operation["actor"]["agent_id"],
            "before_state_id": f"S{index}",
            "after_state_id": f"S{index + 1}",
            "input": {
                "summary": f"{operation['actor']['agent_id']} {operation['operation_subtype']} ({len(input_units)} mapped local units)",
                "content": compact_preview("\n\n".join(item_text(item["content"]) for item in operation["input"]), 2000),
                "raw_ref": operation["raw_operation_ref"]["id"],
                "input_units": input_units,
                "local_to_input": local_to_input,
                "source_contents": [
                    {"content_id": item["content_id"], "field_path": view.field_path,
                     "content": view.text, "source_id": SourceId.from_text(view.text).value}
                    for item in operation["input"] if is_context_item(item)
                    for view in content_views(item)
                ],
                "input_occurrences": clone(next_input["input_occurrences"]) if next_input else [],
            },
            "output": {
                "summary": operation["derived"]["semantic_signature"].get("actual_outcome") or operation["derived"]["summary"],
                "content": compact_preview("\n\n".join(item_text(item["content"]) for item in operation["output"]), 2000),
                "raw_ref": operation["raw_operation_ref"]["id"],
                "created_unit_ids": created,
                "invalidated_unit_ids": invalidated,
                "derivations": [],
            },
            "context_effects": context_effects,
            "diagnostic_flags": ([operation["failure"]["reason"] or operation["failure"]["type"]] if operation["failure"] else []),
        })
        for key in ("attribution", "conversation_scope", "ordering", "evidence", "input_assembly"):
            if key in operation:
                output[-1][key] = clone(operation[key])
    return output


def project_description(
    normalized: dict[str, Any],
    state_data: dict[str, Any],
    trace_root: str,
    data_fingerprint: str,
) -> dict[str, Any]:
    thread_to_agent = {agent["thread_id"]: agent["agent_id"] for agent in normalized["agents"] if agent.get("thread_id") is not None}
    source = normalized.get("source", {})
    harness = source.get("harness", "Codex")
    root = str(trace_root).replace("\\", "/")
    scenario_id = "unknown"
    for marker in ("/traces/", "/datasets/"):
        if marker in root:
            part = root.split(marker, 1)[1].split("/", 1)[0]
            scenario_id = part.removesuffix("-pre137") if part.endswith("-pre137") else part
            break
    if "/scenarios/" in root:
        scenario_id = root.split("/scenarios/", 1)[1].split("/", 1)[0]
    return {
        "schema_version": "0.8.0",
        "run_id": normalized["run_id"],
        "data_fingerprint": data_fingerprint,
        "scenario_id": scenario_id,
        "system_name": f"{harness.lower()}_multi_agent",
        "source": clone(source),
        "state_observation": clone(normalized.get("state_observation", {})),
        "operation_count": len(normalized["operations"]),
        "state_count": len(state_data["states"]),
        "agents": [{
            "agent_id": agent["agent_id"],
            "agent_type": agent["agent_role"],
            "parent_agent_id": agent.get("parent_agent_id") or thread_to_agent.get(agent.get("parent_thread_id")),
            "description": agent["agent_path"],
        } for agent in normalized["agents"]],
        "context_roles": list(FRONTEND_ROLES.values()),
        "transform_vocab": ["copy", "restate", "compress", "infer", "distort", "execute"],
        "inference_fields_note": "Source-bound unit analysis supplies semantic segmentation. Operation explanations are a separate offline stage. Membership and ordering qualifications are preserved; passing validation does not prove complete observability.",
        "raw_trace_refs": [trace_root],
        "note": f"Generated from the selected {scenario_id} {harness} trace by the Guide-compliant pipeline.",
    }
