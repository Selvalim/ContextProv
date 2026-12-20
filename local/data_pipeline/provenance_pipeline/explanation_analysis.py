"""Offline, evidence-bound explanations; never infer or change provenance status."""

from __future__ import annotations

import re
from copy import deepcopy
from typing import Any

from .source_inventory import operations_source_fingerprint as source_fingerprint
from .state_storage import facts_fingerprint

EXPLANATION_ANALYSIS_SCHEMA_VERSION = "explanation-analysis-v0.1"
PURPOSE_SOURCES = {
    "direct_instruction",
    "message_instruction",
    "resource_operation",
    "inferred",
    "unknown",
}


class ExplanationAnalysisValidationError(ValueError):
    def __init__(self, errors: list[str]) -> None:
        self.errors = errors
        super().__init__("Invalid explanation analysis: " + "; ".join(errors))


def described_modified_link(link: dict[str, Any]) -> bool:
    """A native local modified link that Stage B3 describes.

    A same-version rewording (``change_kind`` ``"rewording"``, state schema
    v0.6) keeps the fixed description written by state reconstruction.
    """
    return link.get("relation") == "modified" and link.get("change_kind") != "rewording"


def state_fingerprint(state_data: dict[str, Any]) -> str:
    return facts_fingerprint(state_data)


def _text(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip()) and value == value.strip()


def _fragment(value: Any) -> bool:
    return (
        _text(value)
        and bool(re.search(r"[A-Za-z]", value))
        # One clause: no line break, no sentence end at the end, and no sentence end followed by a new sentence.
        # Punctuation inside quoted tool output (`?? workspace/`, `v1.2 beta`) is not a sentence end.
        and not re.search(r"[\r\n]|[.!?]\s*$|[.!?]\s+[A-Z]", value)
    )


def _summary(row: dict[str, Any]) -> str:
    purpose = f"To {row['purpose']}, " if row["purpose"] is not None else ""
    result = f"; {row['result']}" if row["result"] is not None else ""
    return f"{purpose}{row['behavior']}{result}."


def validate_explanation_analysis(
    normalized: dict[str, Any], state_data: dict[str, Any], analysis: Any
) -> list[str]:
    """Return contract/reference errors; linguistic truth requires semantic review.

    Inputs normalized/state_data must already be valid native Guide artifacts.
    Analysis is untrusted JSON and malformed shapes produce errors, not coercion.
    """
    errors: list[str] = []

    def shape(value: Any, fields: set[str], path: str) -> bool:
        if not isinstance(value, dict):
            errors.append(f"{path}: expected object")
            return False
        if set(value) != fields:
            errors.append(f"{path}: expected exact fields {sorted(fields)}")
            return False
        return True

    root = {
        "schema_version",
        "run_id",
        "source_fingerprint",
        "state_fingerprint",
        "operations",
        "modified_links",
    }
    if not shape(analysis, root, "analysis"):
        return errors
    for field, expected in (
        ("schema_version", EXPLANATION_ANALYSIS_SCHEMA_VERSION),
        ("run_id", normalized["run_id"]),
        ("source_fingerprint", source_fingerprint(normalized)),
        ("state_fingerprint", state_fingerprint(state_data)),
    ):
        if analysis[field] != expected:
            errors.append(f"analysis.{field}: does not match current source")
    if state_data["run_id"] != normalized["run_id"]:
        errors.append("states.run_id: does not match operations")
    operations = {op["operation_id"]: op for op in normalized["operations"]}
    contents = {}
    for op in operations.values():
        for side in ("input", "output"):
            for item in op[side]:
                contents[item["content_id"]] = (op, side)
    units = {}
    links = {}
    for state in state_data["states"]:
        for agent in state["agents"]:
            for unit in agent["information_units"]:
                units[unit["state_unit_id"]] = ({"state_index": state["state_index"]}, agent["agent_id"])
        for link in state.get("links_from_previous_state", []):
            if described_modified_link(link):
                key = (
                    link["link_id"],
                    link["target_state_unit_id"],
                    tuple(link["source_state_unit_ids"]),
                )
                links[key] = link

    def limitations(value: Any, path: str) -> None:
        if not isinstance(value, list) or any(not _text(v) for v in value):
            errors.append(f"{path}: expected array of nonempty limitations")

    def evidence(value: Any, op: dict[str, Any], mode: str, path: str) -> None:
        if not isinstance(value, list):
            errors.append(f"{path}: expected evidence array")
            return
        seen = set()
        for i, ref in enumerate(value):
            loc = f"{path}[{i}]"
            if not isinstance(ref, dict) or not isinstance(ref.get("kind"), str):
                errors.append(f"{loc}: expected typed evidence reference")
                continue
            kind = ref["kind"]
            fields = {
                "content": {"kind", "content_id"},
                "state_unit": {"kind", "state_unit_id"},
                "effect": {"kind", "operation_id", "effect_id"},
                "status": {"kind", "operation_id"},
            }.get(kind)
            if fields is None or not shape(ref, fields, loc):
                errors.append(f"{loc}: unsupported evidence reference")
                continue
            if any(not _text(v) for v in ref.values()):
                errors.append(f"{loc}: reference values must be nonempty strings")
                continue
            identity = tuple(sorted(ref.items()))
            if identity in seen:
                errors.append(f"{loc}: duplicate evidence reference")
            seen.add(identity)
            if kind == "content":
                record = contents.get(ref["content_id"])
                if record is None:
                    errors.append(f"{loc}: unknown content")
                    continue
                owner, side = record
                available = owner["operation_index"] < op["operation_index"] or (
                    owner["operation_id"] == op["operation_id"] and side == "input"
                )
                if mode == "purpose" and not available:
                    errors.append(
                        f"{loc}: purpose evidence is after operation-before boundary"
                    )
                if mode in {"result", "behavior"} and (
                    owner["operation_id"] != op["operation_id"]
                    or (mode == "result" and side != "output")
                ):
                    errors.append(
                        f"{loc}: {mode} evidence must be current operation {'outputs' if mode == 'result' else 'inputs/outputs'}"
                    )
            elif kind == "state_unit":
                record = units.get(ref["state_unit_id"])
                if record is None:
                    errors.append(f"{loc}: unknown state unit")
                elif (
                    mode == "purpose"
                    and record[0]["state_index"] > op["operation_index"]
                ):
                    errors.append(
                        f"{loc}: purpose state is after operation-before boundary"
                    )
                elif mode != "purpose":
                    errors.append(
                        f"{loc}: state units cannot prove observed operation outcomes/behavior"
                    )
            else:
                if mode == "purpose" or ref["operation_id"] != op["operation_id"]:
                    errors.append(
                        f"{loc}: status/effect must belong to current operation behavior/result"
                    )
                if kind == "effect" and ref["effect_id"] not in {
                    e["effect_id"] for e in op.get("effects", [])
                }:
                    errors.append(f"{loc}: unknown current operation effect")

    rows = analysis["operations"]
    if not isinstance(rows, list):
        errors.append("operations: expected array")
        rows = []
    seen_ops = set()
    fields = {
        "operation_id",
        "summary",
        "purpose",
        "purpose_source",
        "behavior",
        "result",
        "purpose_evidence",
        "behavior_evidence",
        "result_evidence",
        "limitations",
    }
    for i, row in enumerate(rows):
        path = f"operations[{i}]"
        if not shape(row, fields, path):
            continue
        oid = row["operation_id"]
        if not isinstance(oid, str) or oid not in operations:
            errors.append(f"{path}: unknown operation_id")
            continue
        if oid in seen_ops:
            errors.append(f"{path}: duplicate operation")
        seen_ops.add(oid)
        op = operations[oid]
        for field in ("purpose", "behavior", "result"):
            if row[field] is None and field != "behavior":
                continue
            if not _fragment(row[field]):
                errors.append(
                    f"{path}.{field}: expected English clause without terminal punctuation or newline"
                )
        if (
            not isinstance(row["purpose_source"], str)
            or row["purpose_source"] not in PURPOSE_SOURCES
        ):
            errors.append(f"{path}: invalid purpose_source")
        if (row["purpose"] is None) != (row["purpose_source"] == "unknown"):
            errors.append(
                f"{path}: null purpose requires unknown source and vice versa"
            )
        if row["summary"] != _summary(row):
            errors.append(
                f"{path}.summary: must compose purpose, behavior and optional observed result exactly"
            )
        limitations(row["limitations"], f"{path}.limitations")
        if (
            row["purpose"] is None
            or row["purpose_source"] == "inferred"
        ) and not row["limitations"]:
            errors.append(
                f"{path}: unknown or inferred purpose requires explicit limitations"
            )
        for mode in ("purpose", "behavior", "result"):
            refs = row[f"{mode}_evidence"]
            evidence(refs, op, mode, f"{path}.{mode}_evidence")
            if row[mode] is None and refs != []:
                errors.append(f"{path}: null {mode} requires empty evidence")
            elif row[mode] is not None and not refs:
                errors.append(f"{path}: {mode} requires evidence")
    if seen_ops != set(operations):
        errors.append(
            f"operations: missing coverage {sorted(set(operations) - seen_ops)}"
        )

    rows = analysis["modified_links"]
    if not isinstance(rows, list):
        errors.append("modified_links: expected array")
        rows = []
    seen_links = set()
    fields = {
        "link_id",
        "operation_id",
        "source_state_unit_ids",
        "target_state_unit_id",
        "description",
        "limitations",
    }
    for i, row in enumerate(rows):
        path = f"modified_links[{i}]"
        if not shape(row, fields, path):
            continue
        if (
            not all(
                _text(row[k])
                for k in ("link_id", "operation_id", "target_state_unit_id")
            )
            or not isinstance(row["source_state_unit_ids"], list)
            or not all(_text(x) for x in row["source_state_unit_ids"])
        ):
            errors.append(f"{path}: invalid link references")
            continue
        key = (
            row["link_id"],
            row["target_state_unit_id"],
            tuple(row["source_state_unit_ids"]),
        )
        link = links.get(key)
        if link is None:
            errors.append(f"{path}: unknown native local modified link")
            continue
        if key in seen_links:
            errors.append(f"{path}: duplicate modified link")
        seen_links.add(key)
        if row["operation_id"] != link["operation_id"]:
            errors.append(f"{path}: operation_id does not match native link")
        target = units.get(row["target_state_unit_id"])
        op = operations.get(row["operation_id"])
        if (
            target is None
            or op is None
            or target[0]["state_index"] != op["operation_index"] + 1
        ):
            errors.append(f"{path}: target must be current operation after-state unit")
        for sid in row["source_state_unit_ids"]:
            source = units.get(sid)
            if (
                source is None
                or target is None
                or op is None
                or source[0]["state_index"] != op["operation_index"]
                or source[1] != target[1]
            ):
                errors.append(
                    f"{path}: source must be same-agent operation before-state unit"
                )
        if not _text(row["description"]):
            errors.append(f"{path}: description must be nonempty")
        limitations(row["limitations"], f"{path}.limitations")
    if seen_links != set(links):
        errors.append(
            "modified_links: every native local modified link must occur exactly once"
        )
    return errors


def require_valid_explanation_analysis(
    normalized: dict[str, Any], state_data: dict[str, Any], analysis: Any
) -> None:
    errors = validate_explanation_analysis(normalized, state_data, analysis)
    if errors:
        raise ExplanationAnalysisValidationError(errors)


def apply_explanation_analysis(
    normalized: dict[str, Any], state_data: dict[str, Any], analysis: dict[str, Any]
) -> tuple[dict[str, Any], dict[str, Any]]:
    require_valid_explanation_analysis(normalized, state_data, analysis)
    normalized = deepcopy(normalized)
    rows = {row["operation_id"]: row for row in analysis["operations"]}
    for op in normalized["operations"]:
        row = rows[op["operation_id"]]
        derived = op.setdefault("derived", {})
        derived["summary"] = row["summary"]
        resources = list(
            dict.fromkeys(a["resource_name"] for a in op.get("external_accesses", []))
        )
        derived["semantic_signature"] = {
            "purpose": row["purpose"],
            "purpose_source": row["purpose_source"],
            "shared_goal": None,
            "behavior": row["behavior"],
            "targets": resources
            or [
                r.get("agent_id") or r.get("requested_name")
                for r in op.get("receivers", [])
            ],
            "resource_names": resources,
            "expected_outcome": None,
            "actual_outcome": row["result"],
            "progress": "no_progress"
            if op["status"] == "failed"
            else ("progress" if op.get("effects") else "unknown"),
        }
        derived["explanation_evidence"] = {
            k: deepcopy(row[k])
            for k in (
                "purpose_evidence",
                "behavior_evidence",
                "result_evidence",
                "limitations",
            )
        }
    rows = {
        (r["link_id"], r["target_state_unit_id"], tuple(r["source_state_unit_ids"])): r
        for r in analysis["modified_links"]
    }
    explained_states = []
    for original in state_data["states"]:
        state = deepcopy(original)
        for link in state.get("links_from_previous_state", []):
            if described_modified_link(link):
                key = (
                    link["link_id"],
                    link["target_state_unit_id"],
                    tuple(link["source_state_unit_ids"]),
                )
                link["description"] = rows[key]["description"]
        explained_states.append(state)
    return normalized, {**state_data, "states": explained_states}
