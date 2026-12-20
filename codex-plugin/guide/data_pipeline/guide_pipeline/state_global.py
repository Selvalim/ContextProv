"""Global equivalence and continuity from authored versions and local members."""
from __future__ import annotations

from collections import defaultdict
from typing import Any

from .common import clone
from .observations import global_membership
from .source_inventory import UnitAnalysisError
from .state_semantics import SEMANTIC_FIELDS, semantic_payload, unique_records


def global_key(unit: dict[str, Any]) -> tuple[str, str]:
    if unit.get("resource_name"):
        return f"resource:{unit['resource_name']}", "resource_name"
    if unit["label"] == "tool" and unit.get("tool_name"):
        return f"tool:{unit['tool_name']}", "tool_name"
    if not unit.get("global_semantic_key"):
        raise UnitAnalysisError(f"{unit['unit_id']}: semantic unit lacks a version-bound global equivalence key")
    return f"{unit['label']}:{unit['global_semantic_key']}", "semantic"


def _member_ids(entry: dict[str, Any]) -> set[str]:
    return {value[value.index("A"):] for value in entry["mapping"]["local_state_unit_ids"]}


def build_global(
    state_index: int,
    snapshot: dict[str, dict[str, dict[str, Any]]],
    agent_order: list[str],
    previous: dict[str, Any] | None,
    counter: int,
    qualified: bool,
) -> tuple[dict[str, Any], int]:
    groups: dict[str, list[dict[str, Any]]] = defaultdict(list)
    bases: dict[str, str] = {}
    for agent_id in agent_order:
        for unit in snapshot.get(agent_id, {}).values():
            key, basis = global_key(unit)
            groups[key].append(unit)
            bases[key] = basis
    previous_by_key = previous.get("_by_key", {}) if previous else {}
    matched = {key: key for key in groups if key in previous_by_key}
    used = set(matched.values())
    # A changed semantic version may continue an existing Global UID through
    # the same stable local member. Equal text alone supplies no continuity.
    candidates: list[tuple[int, int, str, str]] = []
    for key, members in groups.items():
        if key in matched:
            continue
        current_ids = {member["unit_id"] for member in members}
        for old_key, old in previous_by_key.items():
            if old_key in used or old["unit"]["label"] != members[0]["label"]:
                continue
            previous_ids = _member_ids(old)
            overlap = len(current_ids & previous_ids)
            if overlap:
                candidates.append((int(current_ids == previous_ids), overlap, key, old_key))
    for _, _, key, old_key in sorted(candidates, reverse=True):
        if key not in matched and old_key not in used:
            matched[key] = old_key
            used.add(old_key)

    entries: dict[str, Any] = {}
    units: list[dict[str, Any]] = []
    mappings: list[dict[str, Any]] = []
    for index, key in enumerate(sorted(groups)):
        members = groups[key]
        old_key = matched.get(key)
        old = previous_by_key.get(old_key) if old_key is not None else None
        global_id = old["unit"]["global_unit_id"] if old else f"G{counter}"
        if not old:
            counter += 1
        representative = members[0]
        chosen_variant = None
        # Preserve an exact supported expression; never fabricate connective
        # prose or stringify the different agents' expressions together.
        if old:
            for member in members:
                for variant in member.get("raw_variants", []):
                    if variant["content"] == old["unit"]["content"]:
                        representative, chosen_variant = member, variant
                        break
                if chosen_variant is not None:
                    break
        label = "artifact" if any(member["label"] == "artifact" for member in members) else representative["label"]
        record = {
            "global_unit_id": global_id, "state_global_unit_id": f"S{state_index}{global_id}",
            "label": label, "title": representative["title"], "content": representative["content"],
            "resource_name": representative.get("resource_name"), "tool_name": representative.get("tool_name"),
            **semantic_payload(representative),
            "raw_content_mappings": unique_records([raw for member in members for raw in member["raw_content_mappings"]]),
            "member_representations": [
                {field: clone(member[field]) for field in ("agent_id", "unit_id", "content", *SEMANTIC_FIELDS) if field in member}
                for member in members
            ],
        }
        if chosen_variant is not None:
            record["content"] = chosen_variant["content"]
            record["content_parts"] = clone(chosen_variant["content_parts"])
        if qualified:
            record["membership_evidence"] = global_membership(members)
        mapping = {
            "mapping_id": f"S{state_index}GM{index}", "state_global_unit_id": record["state_global_unit_id"],
            "local_state_unit_ids": sorted(f"S{state_index}{member['unit_id']}" for member in members),
            "merge_basis": bases[key], "merge_key": key,
        }
        units.append(record)
        mappings.append(mapping)
        entries[key] = {"unit": record, "mapping": mapping, "previous_key": old_key}

    changes = {name: [] for name in ("unchanged_unit_ids", "modified_unit_ids", "added_unit_ids", "removed_unit_ids")}
    links: list[dict[str, Any]] = []
    if previous:
        for key, entry in entries.items():
            old = previous_by_key.get(entry["previous_key"])
            target_id = entry["unit"]["state_global_unit_id"]
            if old:
                same = (old["unit"]["content"] == entry["unit"]["content"]
                        and old["unit"]["label"] == entry["unit"]["label"]
                        and _member_ids(old) == _member_ids(entry))
                relation = "unchanged" if same else "modified"
                changes[f"{relation}_unit_ids"].append(target_id)
                sources = [old["unit"]["state_global_unit_id"]]
                local_sources: list[str] = []
                description = f"The global unit is {relation} from the previous state."
            else:
                relation = "aggregated_from"
                changes["added_unit_ids"].append(target_id)
                sources = []
                local_sources = entry["mapping"]["local_state_unit_ids"]
                description = "A new global unit is aggregated from the explicitly equivalent current local members."
            links.append({
                "link_id": f"S{state_index}-GL{len(links)}", "relation": relation,
                "source_global_state_unit_ids": sources, "source_local_state_unit_ids": local_sources,
                "target_global_state_unit_id": target_id, "description": description,
            })
        for key in sorted(set(previous_by_key) - used):
            changes["removed_unit_ids"].append(previous_by_key[key]["unit"]["state_global_unit_id"])
    return {
        "information_units": units, "global_to_local_mappings": mappings,
        "changes_from_previous_state": changes, "provenance_links": links, "_by_key": entries,
    }, counter
