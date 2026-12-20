"""Offer repeated content for review without inferring that a repetition is waste."""

import json
import re
from collections import defaultdict
from functools import lru_cache


def material(text):
    """Remove known transport noise only. Keep numbers, negations and qualifiers."""
    text = re.sub(
        r"^Script completed\s+Wall time [\d.]+ seconds\s+Output:\s*", "", text
    ).strip()
    if text.startswith("{"):
        try:
            record = json.loads(text)
        except ValueError:
            record = {}
        if isinstance(record.get("output"), str) and "wall_time_seconds" in record:
            text = record["output"]
        elif record.get("type") == "custom_tool_call" and isinstance(
            record.get("input"), str
        ):
            text = record["input"]
    text = " ".join(text.split())
    if text.startswith("Message Type:") and text.endswith("Payload:"):
        return ""
    return text


def repetitions(checkpoints, operations, table):
    """First co-presence of each set of distinct deliveries, per concrete pool."""
    by_id = {op["operation_id"]: op for op in operations}
    seen, result = set(), []

    @lru_cache(maxsize=None)
    def local(index):
        unit = table[index]
        origin = unit.get("origin") or {}
        ref = re.fullmatch(r"(O\d+)O\d+", origin.get("raw_ref") or "")
        source = (
            ref[1]
            if ref
            else unit["membership_evidence"].get("last_observed_operation_id")
        )
        return unit["unit_id"], source, material(unit.get("content") or "")

    def collect(checkpoint, items):
        groups = defaultdict(dict)
        for uid, source, text in items:
            if text:
                groups[text][uid] = source
        for text, sources in groups.items():
            if len(sources) < 2:
                continue
            key = (text, tuple(sorted(sources.items())))
            if key in seen:
                continue
            seen.add(key)
            result.append(
                dict(
                    checkpoint=checkpoint["operation"],
                    agent=checkpoint["actor"],
                    ids=list(sources),
                    operationIds=list(
                        dict.fromkeys(oid for oid in sources.values() if oid in by_id)
                    ),
                )
            )

    for point in checkpoints:
        collect(point, (local(i) for i in point["local"]))
        oid = point["operation"]
        collect(
            point,
            (
                (unit["input_unit_id"], oid, material(unit.get("content") or ""))
                for unit in by_id[oid]["input"]["input_units"]
            ),
        )
        collect(
            point,
            (
                (occ["occurrence_id"], oid, material(occ.get("content") or ""))
                for occ in by_id[oid]["input"].get("input_occurrences", [])
            ),
        )
    return result


def require_reviews(candidates, evaluation):
    """A skipped comparison cannot be reported as a successful review."""
    reviewed = {
        (review["checkpoint"], frozenset(review["ids"])): frozenset(
            review["operationIds"]
        )
        for review in evaluation["result"].get("reviews", [])
    }
    for item in candidates:
        key = (item["checkpoint"], frozenset(item["ids"]))
        if reviewed.get(key) != frozenset(item["operationIds"]):
            raise ValueError(
                f"Missing provenance review for {item['ids']} at {item['checkpoint']}. "
                "Review all redundancy_candidates.json entries, including useful repetitions."
            )
