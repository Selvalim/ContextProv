"""Verify materialized input evidence against actual decoded fields and exact text."""
from __future__ import annotations

from collections import defaultdict
from typing import Any

from .source_inventory import OccurrenceId, SourceId, UnitAnalysisError, content_views, is_context_item
from .unit_analysis_model import exact_fields, require_array, require_text, uncovered_ranges


def _exact_parts(value: Any) -> list[dict[str, Any]]:
    parts = require_array(value, "content_parts", nonempty=True)
    for part in parts:
        exact_fields(part, {"source_id", "span", "text"}, "content_part")
        SourceId.parse(part["source_id"])
        exact_fields(part["span"], {"start", "end"}, "content_part.span")
        start, end = part["span"]["start"], part["span"]["end"]
        if type(start) is not int or type(end) is not int or not 0 <= start < end:
            raise UnitAnalysisError("Invalid exact content span")
        if not isinstance(part["text"], str) or len(part["text"]) != end - start:
            raise UnitAnalysisError("Invalid exact content part")
    return parts


def _raw_variants(unit: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """Shape and composition checks do not accept a summary as canonical content."""
    variants: dict[str, dict[str, Any]] = {}
    for raw in require_array(unit.get("raw_variants"), "unit.raw_variants", nonempty=True):
        exact_fields(raw, {"variant_id", "content", "content_parts"}, "raw_variant")
        variant_id = require_text(raw["variant_id"], "raw_variant.variant_id")
        if variant_id in variants:
            raise UnitAnalysisError("Duplicate raw variant")
        parts = _exact_parts(raw["content_parts"])
        if raw["content"] != "".join(part["text"] for part in parts):
            raise UnitAnalysisError("Raw variant is not the exact composition of its parts")
        variants[variant_id] = raw
    canonical_parts = _exact_parts(unit.get("content_parts"))
    if not any(unit.get("content") == raw["content"] and canonical_parts == raw["content_parts"] for raw in variants.values()):
        raise UnitAnalysisError("Canonical content is not an evidenced raw variant")
    return variants


def input_coverage(operation: dict[str, Any], units: list[dict[str, Any]]) -> dict[str, Any]:
    """Only complete realizations with exact current-input mappings cover a view.

    A reference alone, a lossy canonical rewrite, or a partially mapped composed
    variant cannot conceal a missing source span. Equivalent wording may cover
    an input when its complete raw variant and occurrence evidence are retained.
    """
    views: dict[tuple[str, str | None], tuple[str, str, str]] = {}
    content_order: list[str] = []
    for item in operation["input"]:
        if not is_context_item(item):
            continue
        content_id = item["content_id"]
        content_order.append(content_id)
        for view in content_views(item):
            occurrence_id = OccurrenceId.from_location(operation["operation_id"], content_id, "input", operation["actor"]["agent_id"], view.field_path).value
            views[(content_id, view.field_path)] = (view.text, SourceId.from_text(view.text).value, occurrence_id)
    by_occurrence = {occurrence_id: (key, text, source_id) for key, (text, source_id, occurrence_id) in views.items()}
    covered: dict[tuple[str, str | None], list[tuple[int, int]]] = defaultdict(list)
    for unit in units:
        try:
            variants = _raw_variants(unit)
            mappings = require_array(unit.get("raw_content_mappings"), "unit.raw_content_mappings")
            mapping_index: dict[tuple[str, int, str], list[dict[str, Any]]] = defaultdict(list)
            for mapping in mappings:
                if not isinstance(mapping, dict):
                    raise UnitAnalysisError("Invalid raw content mapping")
                variant_id, part_index, occurrence_id = mapping.get("variant_id"), mapping.get("part_index"), mapping.get("occurrence_id")
                if not isinstance(variant_id, str) or type(part_index) is not int or not isinstance(occurrence_id, str):
                    continue
                span = mapping.get("span")
                if not isinstance(span, dict) or set(span) != {"start", "end"}:
                    continue
                if type(span["start"]) is not int or type(span["end"]) is not int or not 0 <= span["start"] < span["end"]:
                    continue
                mapping_index[(variant_id, part_index, occurrence_id)].append(mapping)
            evidence = require_array(unit.get("occurrence_evidence"), "unit.occurrence_evidence")
            valid_groups: list[tuple[str, list[tuple[tuple[str, str | None], tuple[int, int]]]]] = []
            for realization in evidence:
                exact_fields(realization, {"variant_id", "occurrence_ids"}, "occurrence_evidence")
                variant_id = require_text(realization["variant_id"], "occurrence_evidence.variant_id")
                if variant_id not in variants:
                    raise UnitAnalysisError("Occurrence refers to an unknown raw variant")
                parts = variants[variant_id]["content_parts"]
                refs = require_array(realization["occurrence_ids"], "occurrence_evidence.occurrence_ids")
                if len(refs) != len(parts) or any(not isinstance(ref, str) for ref in refs):
                    raise UnitAnalysisError("Occurrence does not bind every composed part")
                # Historical/output mappings have no role in this input's coverage.
                if any(ref not in by_occurrence for ref in refs):
                    continue
                supported: list[tuple[tuple[str, str | None], tuple[int, int]]] = []
                previous_ends: dict[str, int] = {}
                for index, (part, ref) in enumerate(zip(parts, refs, strict=True)):
                    key, text, source_id = by_occurrence[ref]
                    start, end = part["span"]["start"], part["span"]["end"]
                    if start < previous_ends.get(ref, 0):
                        break
                    previous_ends[ref] = end
                    if source_id != part["source_id"] or not end <= len(text) or text[start:end] != part["text"]:
                        break
                    if not any(
                        mapping.get("content_id") == key[0] and mapping.get("content_location") == "input"
                        and mapping.get("mapping_type") == "span" and mapping.get("field_path") == key[1]
                        and mapping.get("source_id") == source_id and mapping.get("span") == part["span"]
                        for mapping in mapping_index[(variant_id, index, ref)]
                    ):
                        break
                    supported.append((key, (start, end)))
                else:
                    valid_groups.append((variant_id, supported))
            # The canonical variant must itself have complete current support.
            # Otherwise adding an invented, unmapped variant could hide a summary.
            canonical_ids = {variant_id for variant_id, variant in variants.items() if variant["content"] == unit.get("content") and variant["content_parts"] == unit.get("content_parts")}
            if not any(variant_id in canonical_ids for variant_id, _ in valid_groups):
                continue
            for _, supported in valid_groups:
                for key, span in supported:
                    covered[key].append(span)
        except UnitAnalysisError:
            # Invalid evidence is not credited. The independent coverage report
            # identifies the exact input spans left unsupported by that evidence.
            continue
    missing_spans: list[dict[str, Any]] = []
    uncovered_ids: set[str] = set()
    for key, (text, _, _) in views.items():
        missing = uncovered_ranges(text, covered[key])
        if missing:
            uncovered_ids.add(key[0])
            missing_spans.extend({"content_id": key[0], "field_path": key[1], **span} for span in missing)
    return {
        "covered_content_ids": [content_id for content_id in content_order if content_id not in uncovered_ids],
        "uncovered_content_ids": [content_id for content_id in content_order if content_id in uncovered_ids],
        "uncovered_spans": missing_spans,
    }
