"""Retain exact authored representations while reconciling a local identity."""
from __future__ import annotations

import json
import re
from typing import Any

from .common import clone, digest
from .source_inventory import UnitAnalysisError

# How a continuing unit is classified as unchanged; each state schema names one.
EXACT_TEXT = "exact_text"              # state-reconstruction-v0.4
SEMANTIC_VERSION = "semantic_version"  # state-reconstruction-v0.5
NORMALIZED_TEXT = "normalized_text"    # state-reconstruction-v0.6
CONTINUITY_RULES = (EXACT_TEXT, SEMANTIC_VERSION, NORMALIZED_TEXT)
REWORDING = "rewording"

_JSON_ESCAPE = re.compile(r'\\(u[0-9a-fA-F]{4}|["\\/bfnrt])')

SEMANTIC_FIELDS = (
    "semantic_key", "global_semantic_key", "semantic_version_id",
    "content_parts", "raw_variants", "occurrence_evidence", "mas_attributes",
)


def unique_records(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    result: list[dict[str, Any]] = []
    seen: set[str] = set()
    for record in records:
        marker = digest(record, length=64)
        if marker not in seen:
            result.append(clone(record))
            seen.add(marker)
    return result


def semantic_payload(candidate: dict[str, Any]) -> dict[str, Any]:
    return {key: clone(candidate[key]) for key in SEMANTIC_FIELDS if key in candidate}


def update_representation(existing: dict[str, Any], candidate: dict[str, Any], *, replace_evidence: bool) -> None:
    """Keep the prior exact wording only while the current evidence supports it.

    A complete input replaces support; an explicit addition may add equivalent
    support to an already retained version. A version update always replaces
    support, so the previous version's sources never masquerade as current.
    """
    previous_content = existing["content"]
    same_version = existing.get("semantic_version_id") == candidate.get("semantic_version_id")
    old_variants = existing.get("raw_variants", []) if same_version and not replace_evidence else []
    old_occurrences = existing.get("occurrence_evidence", []) if same_version and not replace_evidence else []
    old_mappings = existing.get("raw_content_mappings", []) if same_version and not replace_evidence else []
    existing.update(semantic_payload(candidate))
    existing["raw_content_mappings"] = unique_records([*old_mappings, *candidate.get("raw_content_mappings", [])])
    if "raw_variants" not in candidate:
        existing["content"] = candidate["content"]
        return
    variants = unique_records([*old_variants, *candidate["raw_variants"]])
    by_id: dict[str, dict[str, Any]] = {}
    for variant in variants:
        previous = by_id.get(variant["variant_id"])
        if previous is not None and previous != variant:
            raise UnitAnalysisError("One semantic version has conflicting definitions of a raw variant")
        by_id[variant["variant_id"]] = variant
    existing["raw_variants"] = variants
    existing["occurrence_evidence"] = unique_records([*old_occurrences, *candidate["occurrence_evidence"]])
    # Show the most readable currently supported wording (a decoded message rather
    # than its JSON-escaped transport copy); among equally readable wordings keep
    # the previous one, then the candidate's. Every option is supported evidence.
    chosen = min(variants, key=lambda variant: (
        _escape_count(variant["content"]),
        variant["content"] != previous_content,
        not (variant["content"] == candidate["content"] and variant["content_parts"] == candidate["content_parts"]),
    ))
    existing["content"] = chosen["content"]
    existing["content_parts"] = clone(chosen["content_parts"])


def normalized_text(text: str) -> str:
    """The text compared for continuity: JSON transport escapes decoded and whitespace collapsed.

    Decoding repeats until stable, because a copy may be escaped more than
    once. Nothing else is normalized: any other difference is a wording change.
    """
    previous = None
    while previous != text:
        previous = text
        text = _JSON_ESCAPE.sub(lambda match: json.loads(f'"\\{match.group(1)}"'), text)
    return " ".join(text.split())


def _authored(prior: dict[str, Any], unit: dict[str, Any]) -> bool:
    return (not unit.get("resource_name") and isinstance(prior.get("semantic_version_id"), str)
            and isinstance(unit.get("semantic_version_id"), str))


def same_local_information(prior: dict[str, Any], unit: dict[str, Any], *, rule: str = NORMALIZED_TEXT) -> bool:
    """Return whether a continuing unit is unchanged between two states.

    An authored semantic unit is unchanged while its identity, semantic
    version, role and resource stay the same and, under ``NORMALIZED_TEXT``
    (state-reconstruction-v0.6), its text is the same after
    ``normalized_text``. A same-version rewording is therefore ``modified``.
    ``SEMANTIC_VERSION`` (v0.5) ignored the text of an authored unit.
    Tracked resources and units without an authored version keep the exact
    content rule, as does ``EXACT_TEXT`` (v0.4) for every unit.
    """
    if rule not in CONTINUITY_RULES:
        raise ValueError(f"unknown continuity rule {rule!r}")
    if prior.get("label") != unit.get("label") or prior.get("resource_name") != unit.get("resource_name"):
        return False
    if rule != EXACT_TEXT and _authored(prior, unit):
        if prior.get("semantic_key") != unit.get("semantic_key") or prior.get("semantic_version_id") != unit.get("semantic_version_id"):
            return False
        if rule == SEMANTIC_VERSION:
            return True
        before, after = prior.get("content") or "", unit.get("content") or ""
        return before == after or normalized_text(before) == normalized_text(after)
    return prior.get("content") == unit.get("content")


def is_rewording(prior: dict[str, Any], unit: dict[str, Any]) -> bool:
    """A continuing authored unit whose identity, version, role and resource stay the same but whose normalized text changes."""
    return (same_local_information(prior, unit, rule=SEMANTIC_VERSION)
            and not same_local_information(prior, unit, rule=NORMALIZED_TEXT))


def _escape_count(text: str) -> int:
    """Count JSON transport escapes that make a wording harder to read."""
    return text.count('\\"') + text.count("\\n") + text.count("\\u")


def realized_occurrences(candidate: dict[str, Any], unit_id: str) -> list[dict[str, Any]]:
    """Export each complete physical input realization, independently of UID."""
    variants = {variant["variant_id"]: variant for variant in candidate["raw_variants"]}
    mappings = candidate["raw_content_mappings"]
    result: list[dict[str, Any]] = []
    seen: set[str] = set()
    for evidence in candidate["occurrence_evidence"]:
        variant = variants[evidence["variant_id"]]
        refs: list[dict[str, Any]] = []
        for index, occurrence_id in enumerate(evidence["occurrence_ids"]):
            part = variant["content_parts"][index]
            matches = [ref for ref in mappings if ref.get("variant_id") == variant["variant_id"]
                       and ref.get("part_index") == index and ref.get("occurrence_id") == occurrence_id
                       and ref.get("span") == part["span"] and ref.get("source_id") == part["source_id"]]
            if not matches or any(ref.get("content_location") != "input" for ref in matches):
                raise UnitAnalysisError("Input realization lacks its exact input part mapping")
            refs.append(clone(matches[0]))
        positions = [{"content_id": ref["content_id"], "field_path": ref.get("field_path"), "span": ref["span"]} for ref in refs]
        marker = digest(positions, length=32)
        if marker in seen:
            continue
        seen.add(marker)
        occurrence_id = "INPUT-OCC-" + digest({"positions": positions, "unit_id": unit_id}, length=32)
        result.append({"occurrence_id": occurrence_id, "source_unit_id": unit_id,
                       "content": variant["content"], "raw_content_mappings": refs})
    return result
