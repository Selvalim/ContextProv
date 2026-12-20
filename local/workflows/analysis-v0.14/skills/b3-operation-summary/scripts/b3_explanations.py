#!/usr/bin/env python3
"""Stage B3 UI usability Operation Summary & modified-link explanation workflow (`analysis-v0.14`).

Per `3.2`, Operation Summaries are LLM-generated UI usability helpers stored in `operations.json` (`derived` fields)
and `context_states.json` (`modified` link descriptions); they are excluded from C1/C2 diagnostic evidence.

Usage:
  python3 workflows/analysis-v0.14/skills/b3-operation-summary/scripts/b3_explanations.py <run_root> packets [--ops-per-batch 25]
  python3 workflows/analysis-v0.14/skills/b3-operation-summary/scripts/b3_explanations.py <run_root> check <batch_out.json> --batch <Bxx>
  python3 workflows/analysis-v0.14/skills/b3-operation-summary/scripts/b3_explanations.py <run_root> materialize [--keep-uncompressed]
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))  # shared workflow scripts
from b2_reconstruct import archive_states, unpack_states  # noqa: E402
from common import REPO_ROOT, WORKFLOW_ROOT, dump_json, load_json  # noqa: E402

sys.path.insert(0, str(REPO_ROOT))
from data_pipeline.provenance_pipeline import pipeline as provenance_pipeline  # noqa: E402
from data_pipeline.provenance_pipeline.explanation_analysis import (  # noqa: E402
    EXPLANATION_ANALYSIS_SCHEMA_VERSION,
    PURPOSE_SOURCES,
    _fragment,
    _summary,
    _text,
    described_modified_link,
    source_fingerprint,
    state_fingerprint,
    validate_explanation_analysis,
)
from data_pipeline.provenance_pipeline.state_storage import read_states  # noqa: E402
from data_pipeline.provenance_pipeline.validate import validate_states  # noqa: E402

GUIDE_DOC = WORKFLOW_ROOT / "skills/b3-operation-summary/references/explanation-guide.md"


EVIDENCE_KEYS = {
    "content": {"kind", "content_id"},
    "state_unit": {"kind", "state_unit_id"},
    "effect": {"kind", "operation_id", "effect_id"},
    "status": {"kind", "operation_id"},
}
OUTPUT_LIMIT = 12000  # an operation's own output is the direct evidence for its summary: shown whole, up to this size
LINK_LIMIT = 1200


def flat(val) -> str:
    return " ".join((val if isinstance(val, str) else str(val)).split())


def preview_text(val, limit: int = 500) -> str:
    s = flat(val)
    return s if len(s) <= limit else s[:limit] + "..."


def output_text(val, limit: int = OUTPUT_LIMIT) -> str:
    """The whole output; only a very long one is cut, in the middle, so that its beginning and its end both stay."""
    s = flat(val)
    if len(s) <= limit:
        return s
    half = limit // 2
    return f"{s[:half]} ...[{len(s) - 2 * half} characters omitted]... {s[-half:]}"


def window(s: str, start: int, limit: int = LINK_LIMIT) -> str:
    return ("..." if start else "") + s[start:start + limit] + ("..." if len(s) > start + limit else "")


def link_previews(befores: dict[str, str], after: str, limit: int = LINK_LIMIT) -> tuple[dict[str, str], str]:
    """Previews of a modified unit that start shortly before the first place where the texts differ, so that the
    change is visible even when it lies far from the beginning."""
    def common(a: str, b: str) -> int:
        n = 0
        for x, y in zip(a, b):
            if x != y:
                break
            n += 1
        return n

    # With several sources, an unrelated or empty one differs from the start; the change to show is the one against
    # the source that shares the longest beginning with the new text.
    firsts = [common(b, after) for b in befores.values() if b != after]
    start = max(0, max(firsts) - limit // 4) if firsts else 0
    return {k: window(b, start, limit) for k, b in befores.items()}, window(after, start, limit)


def build_packets(root: Path, ops_per_batch: int) -> int:
    guide = root / "output/guide"
    was_packed = not (guide / "states.provenance.json").is_file()
    raw_states = unpack_states(guide)
    try:
        norm = load_json(guide / "operations.provenance.json")
        state_data = read_states(raw_states)
    finally:
        if was_packed and raw_states.is_file():
            raw_states.unlink()

    ops = norm["operations"]
    states = state_data["states"]
    state_by_idx = {st["state_index"]: st for st in states}

    unit_text_by_id: dict[str, str] = {}
    unit_full_by_id: dict[str, str] = {}
    unit_agent_by_id: dict[str, str] = {}
    # Evidence for a purpose may cite anything seen so far. Those sets only grow, so the index stores each ID once,
    # in first-seen order, and every operation records how many leading entries it may cite.
    unit_order: list[str] = []
    units_seen_up_to: list[int] = []
    acc_units: set[str] = set()
    mod_links_by_op: dict[str, list[dict]] = {}
    for st in sorted(states, key=lambda x: x["state_index"]):
        for ag in st.get("agents", []):
            for u in ag.get("information_units", []):
                uid = u["state_unit_id"]
                if uid not in acc_units:
                    acc_units.add(uid)
                    unit_order.append(uid)
                unit_agent_by_id[uid] = ag["agent_id"]
                if uid not in unit_text_by_id:
                    unit_full_by_id[uid] = flat(u.get("content") or u.get("title") or "")
                    unit_text_by_id[uid] = preview_text(unit_full_by_id[uid], 400)
        for ln in st.get("links_from_previous_state", []):
            # A same-version rewording keeps the fixed description written in Stage B2.
            if described_modified_link(ln):
                target_uid = ln["target_state_unit_id"]
                befores, after = link_previews({sid: unit_full_by_id.get(sid, "") for sid in ln["source_state_unit_ids"]}, unit_full_by_id.get(target_uid, ""))
                mod_links_by_op.setdefault(ln["operation_id"], []).append(
                    {
                        "link_id": ln["link_id"],
                        "operation_id": ln["operation_id"],
                        "agent_id": unit_agent_by_id.get(target_uid, ""),
                        "source_state_unit_ids": ln["source_state_unit_ids"],
                        "target_state_unit_id": target_uid,
                        "before_previews": befores,
                        "after_preview": after,
                    }
                )
        units_seen_up_to.append(len(unit_order))

    prior_contents: set[str] = set()
    content_order: list[str] = []
    op_entries: list[dict] = []
    for idx, op in enumerate(ops):
        oid = op["operation_id"]
        in_items = [{"content_id": item["content_id"], "preview": preview_text(item.get("content"), 400)} for item in op.get("input", []) if item.get("content_id")]
        out_items = [{"content_id": item["content_id"], "preview": output_text(item.get("content"))} for item in op.get("output", []) if item.get("content_id")]
        effects = [{"effect_id": e["effect_id"], "effect_type": e.get("effect_type"), "target_agent_id": e.get("target_agent_id")} for e in op.get("effects", []) if e.get("effect_id")]
        before_st = state_by_idx.get(idx, {})
        actor_id = op["actor"]["agent_id"]
        actor_units = [
            {"state_unit_id": u["state_unit_id"], "role": u.get("label"), "preview": unit_text_by_id.get(u["state_unit_id"], "")}
            for ag in before_st.get("agents", [])
            if ag["agent_id"] == actor_id
            for u in ag.get("information_units", [])
        ]
        cur_in_ids = [x["content_id"] for x in in_items]
        cur_out_ids = [x["content_id"] for x in out_items]
        eff_ids = [x["effect_id"] for x in effects]
        op_entries.append(
            {
                "operation_id": oid,
                "operation_type": op["operation_type"],
                "operation_subtype": op.get("operation_subtype"),
                "actor": op["actor"],
                "status": op.get("status"),
                "inputs": in_items,
                "outputs": out_items,
                "effects": effects,
                "actor_before_units": actor_units[:40],
                "actor_before_units_total": len(actor_units),
                "modified_links": mod_links_by_op.get(oid, []),
                "_allowed": {
                    "prior_contents": len(content_order),
                    "in_contents": sorted(set(cur_in_ids)),
                    "purpose_state_units": units_seen_up_to[idx] if idx < len(units_seen_up_to) else 0,
                    "cur_contents": sorted(set(cur_in_ids) | set(cur_out_ids)),
                    "out_contents": sorted(set(cur_out_ids)),
                    "effects": sorted(eff_ids),
                },
            }
        )
        for cid in [*cur_in_ids, *cur_out_ids]:
            if cid not in prior_contents:
                prior_contents.add(cid)
                content_order.append(cid)

    pkt_dir = root / "work/b3/packets"
    pkt_dir.mkdir(parents=True, exist_ok=True)
    for old in pkt_dir.glob("batch-*.json"):
        old.unlink()

    batches_meta: dict[str, dict] = {}
    for b_idx, start in enumerate(range(0, len(op_entries), ops_per_batch), 1):
        bname = f"B{b_idx:02d}"
        chunk = op_entries[start:start + ops_per_batch]
        public_ops = [{k: v for k, v in row.items() if k != "_allowed"} for row in chunk]
        mod_links = [ml for row in chunk for ml in row["modified_links"]]
        pkt = {
            "packet": "b3-explanation-packet-v0.14",
            "batch": bname,
            "guide": str(GUIDE_DOC),
            "answer_path": f"work/b3/outputs/batch-{bname}.json",
            "operations": public_ops,
            "modified_links": mod_links,
        }
        dump_json(pkt_dir / f"batch-{bname}.json", pkt, indent=1)
        batches_meta[bname] = {
            "operations": {row["operation_id"]: row["_allowed"] for row in chunk},
            "modified_links": [
                {
                    "link_id": ml["link_id"],
                    "operation_id": ml["operation_id"],
                    "source_state_unit_ids": ml["source_state_unit_ids"],
                    "target_state_unit_id": ml["target_state_unit_id"],
                }
                for ml in mod_links
            ],
        }
    index = {
        "schema": "b3-index-v0.14",
        "run_id": norm["run_id"],
        "source_fingerprint": source_fingerprint(norm),
        "state_fingerprint": state_fingerprint(state_data),
        "content_order": content_order,
        "state_unit_order": unit_order,
        "batches": batches_meta,
    }
    dump_json(root / "work/b3/index.json", index, indent=None)
    print(f"Built {len(batches_meta)} B3 batches covering {len(op_entries)} operations.")
    print("Batches (render one b3-batch task for each): " + " ".join(batches_meta))
    return 0


def check_batch(root: Path, out_path: Path, batch: str) -> int:
    idx = load_json(root / "work/b3/index.json")
    if batch not in idx["batches"]:
        print(f"ERROR unknown batch {batch}")
        return 1
    meta = idx["batches"][batch]
    ans = load_json(out_path)
    errors: list[str] = []
    op_rows = ans.get("operations")
    if not isinstance(op_rows, list):
        print("ERROR operations must be a list")
        return 1
    expected_ops = meta["operations"]
    got_ops = {r.get("operation_id"): r for r in op_rows if isinstance(r, dict)}
    if len(got_ops) != len(op_rows):
        errors.append("duplicate operation_id in batch")
    for oid in expected_ops:
        if oid not in got_ops:
            errors.append(f"{oid}: missing operation row")
    for oid, r in got_ops.items():
        if oid not in expected_ops:
            errors.append(f"{oid}: unexpected operation_id for batch {batch}")
            continue
        allow = expected_ops[oid]
        purpose_contents = set(idx["content_order"][: allow["prior_contents"]]) | set(allow["in_contents"])
        purpose_units = set(idx["state_unit_order"][: allow["purpose_state_units"]])
        req_keys = {"operation_id", "summary", "purpose", "purpose_source", "behavior", "result", "purpose_evidence", "behavior_evidence", "result_evidence", "limitations"}
        if set(r) != req_keys:
            errors.append(f"{oid}: exact keys required {sorted(req_keys)}")
            continue
        if r["purpose_source"] not in PURPOSE_SOURCES:
            errors.append(f"{oid}: invalid purpose_source {r['purpose_source']!r}")
        if r["purpose"] is None and r["purpose_source"] != "unknown":
            errors.append(f"{oid}: null purpose requires purpose_source='unknown'")
        if r["purpose"] is not None and (r["purpose_source"] == "unknown" or not _fragment(r["purpose"])):
            errors.append(f"{oid}: non-null purpose must be a single clause fragment without terminal punctuation")
        if not _fragment(r["behavior"]):
            errors.append(f"{oid}: behavior must be a single clause fragment without terminal punctuation")
        if r["result"] is not None and not _fragment(r["result"]):
            errors.append(f"{oid}: non-null result must be a single clause fragment without terminal punctuation")
        if _fragment(r["behavior"]) and (r["purpose"] is None or _fragment(r["purpose"])) and (r["result"] is None or _fragment(r["result"])):
            if r["summary"] != _summary(r):
                errors.append(f"{oid}: summary must equal {_summary(r)!r}")
        if not isinstance(r["limitations"], list) or any(not _text(v) for v in r["limitations"]):
            errors.append(f"{oid}: limitations must be a list of non-empty strings without leading or trailing spaces ([] when there are none)")
        if r["purpose_source"] in {"inferred", "unknown"} and not r.get("limitations"):
            errors.append(f"{oid}: purpose_source {r['purpose_source']} requires non-empty limitations")
        for fld, ev_key in (("purpose", "purpose_evidence"), ("behavior", "behavior_evidence"), ("result", "result_evidence")):
            ev = r[ev_key]
            if not isinstance(ev, list):
                errors.append(f"{oid}.{ev_key}: must be a list")
                continue
            if (r[fld] is None) != (len(ev) == 0):
                errors.append(f"{oid}.{ev_key}: empty iff {fld} is null")
            seen_items = set()
            for item in ev:
                kind = item.get("kind") if isinstance(item, dict) else None
                want = EVIDENCE_KEYS.get(kind)
                if want is None or set(item) != want or any(not _text(v) for v in item.values()):
                    errors.append(f"{oid}.{ev_key}: evidence item must be one of the shapes in the guide, with exactly its keys and non-empty string values, got {item}")
                    continue
                ident = tuple(sorted(item.items()))
                if ident in seen_items:
                    errors.append(f"{oid}.{ev_key}: evidence item listed twice: {item}")
                seen_items.add(ident)
                if ev_key == "purpose_evidence":
                    ok = (kind == "content" and item.get("content_id") in purpose_contents) or (
                        kind == "state_unit" and item.get("state_unit_id") in purpose_units
                    )
                elif ev_key == "behavior_evidence":
                    ok = (
                        (kind == "content" and item.get("content_id") in allow["cur_contents"])
                        or (kind == "effect" and item.get("operation_id") == oid and item.get("effect_id") in allow["effects"])
                        or (kind == "status" and item.get("operation_id") == oid)
                    )
                else:
                    ok = (
                        (kind == "content" and item.get("content_id") in allow["out_contents"])
                        or (kind == "effect" and item.get("operation_id") == oid and item.get("effect_id") in allow["effects"])
                        or (kind == "status" and item.get("operation_id") == oid)
                    )
                if not ok:
                    errors.append(f"{oid}.{ev_key}: inadmissible evidence reference {item}")

    expected_mls = {(m["link_id"], m["target_state_unit_id"], tuple(m["source_state_unit_ids"])): m for m in meta["modified_links"]}
    ml_rows = ans.get("modified_links") or []
    got_mls = {}
    ml_keys = {"link_id", "operation_id", "source_state_unit_ids", "target_state_unit_id", "description", "limitations"}
    for m in ml_rows:
        if not isinstance(m, dict) or set(m) != ml_keys:
            errors.append(f"modified_link requires exact keys {sorted(ml_keys)}")
            continue
        key = (m.get("link_id"), m.get("target_state_unit_id"), tuple(m.get("source_state_unit_ids") or []))
        if key in got_mls:
            errors.append(f"duplicate modified_link {key[0]}")
        got_mls[key] = m
        if key not in expected_mls:
            errors.append(f"unexpected modified_link {key}")
        elif m.get("operation_id") != expected_mls[key]["operation_id"]:
            errors.append(f"{key[0]}: operation_id mismatch")
        elif not _text(m.get("description")):
            errors.append(f"{key[0]}: description must be non-empty text without leading or trailing spaces")
        elif not isinstance(m.get("limitations"), list) or any(not _text(v) for v in m["limitations"]):
            errors.append(f"{key[0]}: limitations must be a list of non-empty strings without leading or trailing spaces")
    for key in expected_mls:
        if key not in got_mls:
            errors.append(f"missing modified_link {key[0]}")

    for e in errors:
        print("ERROR", e)
    print(f"{len(errors)} error(s)")
    return 1 if errors else 0


def materialize(root: Path, keep_uncompressed: bool) -> int:
    idx = load_json(root / "work/b3/index.json")
    all_ops: list[dict] = []
    all_mls: list[dict] = []
    for bname in sorted(idx["batches"]):
        p = root / f"work/b3/outputs/batch-{bname}.json"
        if not p.is_file():
            raise SystemExit(f"missing B3 batch output {p}")
        rc = check_batch(root, p, bname)
        if rc != 0:
            return rc
        d = load_json(p)
        all_ops.extend(d["operations"])
        all_mls.extend(d.get("modified_links") or [])

    doc = {
        "schema_version": EXPLANATION_ANALYSIS_SCHEMA_VERSION,
        "run_id": idx["run_id"],
        "source_fingerprint": idx["source_fingerprint"],
        "state_fingerprint": idx["state_fingerprint"],
        "operations": all_ops,
        "modified_links": all_mls,
    }
    out_path = root / "output/explanation_analysis.json"

    guide = root / "output/guide"
    was_packed = not (guide / "states.provenance.json").is_file()
    raw_states = unpack_states(guide)
    try:
        norm = load_json(guide / "operations.provenance.json")
        state_data = read_states(raw_states)
        errs = validate_explanation_analysis(norm, state_data, doc)
        if errs:
            for e in errs:
                print("ERROR", e)
            return 1
        dump_json(out_path, doc, indent=1)  # only a document that passed validation replaces the previous one
        provenance_pipeline.materialize_guide_explanations(guide.resolve(), doc, analysis_path=out_path.resolve())
        explained_norm = load_json(guide / "operations.provenance.json")
        explained_states = read_states(guide / "states.provenance.json")
        unit_analysis = load_json(guide / "unit_analysis.json")
        quality = validate_states(explained_norm, explained_states, unit_analysis)
        if not quality["passed"]:
            print(f"ERROR state validation failed after explanations: {quality['errors'][:3]}")
            return 1
        dump_json(guide / "quality_report.json", quality, indent=2)
        manifest = load_json(guide / "pipeline_manifest.json")
        manifest["quality_passed"] = True
        manifest["validation_scope"] = "operations_states_and_explanations"
        if "quality_report.json" not in manifest.get("guide_outputs", []):
            manifest.setdefault("guide_outputs", []).append("quality_report.json")
        dump_json(guide / "pipeline_manifest.json", manifest, indent=2)
        print(f"Materialized {len(all_ops)} operation summaries and {len(all_mls)} modified-link descriptions into {guide}.")
    finally:
        if (was_packed or not keep_uncompressed) and (guide / "states.provenance.json").is_file():
            archive_states(guide)
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("root", type=Path)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p_pkt = sub.add_parser("packets")
    p_pkt.add_argument("--ops-per-batch", type=int, default=25)
    p_chk = sub.add_parser("check")
    p_chk.add_argument("output", type=Path)
    p_chk.add_argument("--batch", required=True)
    p_mat = sub.add_parser("materialize")
    p_mat.add_argument("--keep-uncompressed", action="store_true")
    args = ap.parse_args()

    root = args.root.resolve()
    if args.cmd == "packets":
        return build_packets(root, args.ops_per_batch)
    if args.cmd == "check":
        return check_batch(root, args.output, args.batch)
    return materialize(root, args.keep_uncompressed)


if __name__ == "__main__":
    raise SystemExit(main())
