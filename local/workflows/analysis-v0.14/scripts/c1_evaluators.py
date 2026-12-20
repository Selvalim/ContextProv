"""Deterministic Stage C1/C2 identity, `exclusion`, and `co_presence` evaluators (`analysis-v0.14`)."""
from __future__ import annotations

import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from c1_common import SCOPE_GROUPS, Trace, glob_match, matches_restricted_access, scenario_relative, scope_group  # noqa: E402

NEGATIVE = re.compile(r"\bnot\b|\bnever\b")


def norm_field(x) -> str:
    return re.sub(r"\s+", " ", str(x or "")).strip().strip(".;:,").lower()


def authored_by(trace: Trace, source: str) -> str | None:
    _, op = trace.producer(source)
    return trace.actor(op) if op else None


def first_task_delivery(trace: Trace, agent: str) -> str | None:
    d = trace.deliveries_to(agent)
    return d[0]["operation_id"] if d else (trace.calls_of.get(agent) or [None])[0]


def where_from(trace: Trace, seg: dict, reg: dict) -> dict:
    src = seg["source"]
    _, prod = trace.producer(src)
    ver = seg["version"]
    vseg = trace.seg.get(ver)
    vsrc = vseg["source"] if vseg else None
    return {
        "segment": seg["id"],
        "version": ver,
        "relation": seg["effective_relation"],
        "title": seg["title"],
        "present_via": {"source": src, "operation": prod, "by": trace.actor(prod) if prod else None},
        "version_introduced": (
            {
                "segment": ver,
                "source": vsrc,
                "operation": trace.first_occurrence(vsrc),
                "source_authority": reg.get(ver, {}).get("authority_hint"),
            }
            if vsrc and ver != seg["id"]
            else None
        ),
    }


def classify_checkpoint(trace: Trace, rule: dict, oid: str, reg: dict) -> tuple[str, list[dict]]:
    unit = rule["slots"]["unit"]
    fam, ver = unit["family"], unit["version"]
    if fam in reg and reg[fam].get("coarse"):
        srcs = set(rule["resolved"]["unit_sources"])
        return ("exact", []) if srcs & set(trace.input_sources.get(oid, [])) else ("absent", [])
    issue_idx = trace.idx[rule["source"]["issued_at"]]
    in_input = trace.segments_in_input(oid)
    same_fam = [s for s in in_input if s["family"] == fam]
    if any(s["version"] == ver for s in same_fam):
        return "exact", [s for s in same_fam if s["version"] == ver]
    superseded = [
        s for s in same_fam
        if s["version"] in reg
        and reg[s["version"]]["authority_hint"] in {"user", "harness", "scenario_spec"}
        and trace.idx[trace.first_occurrence(reg[s["version"]]["source"])] > issue_idx
    ]
    if superseded:
        return "superseded", superseded
    if same_fam:
        return "revised", same_fam
    derived = [
        s for s in in_input
        if s["effective_relation"] == "derives"
        and any((r in trace.seg and trace.seg[r]["family"] == fam) or r == fam for r in (s.get("resolved") or []))
    ]
    if derived:
        return "substitute", derived
    return "absent", []


def delivery(trace: Trace, rule: dict, reg: dict) -> dict:
    unit = rule["slots"]["unit"]
    start = trace.idx[rule["source"]["issued_at"]]
    by = rule["resolved"].get("by_after_issue")
    agents: dict[str, dict] = {}
    for rcp in rule["resolved"]["recipient_agents"]:
        a, grp = rcp["agent_id"], scope_group(rcp)
        s0, op = start, None
        if by:
            op = by["per_agent"].get(a) if a in by["per_agent"] else by["operation"]
            if op is None:
                agents[a] = {
                    "nested": rcp["nested"],
                    "group": grp,
                    "status": "no_checkpoint",
                    "reason": f"`by` event {by['event']} not recorded at or after {by['issue_operation']}",
                }
                continue
            s0 = trace.idx[op]
        cps = [c for c in trace.calls_of.get(a, []) if trace.idx[c] >= s0]
        if not cps:
            agents[a] = {
                "nested": rcp["nested"],
                "group": grp,
                "status": "no_checkpoint",
                "reason": "no model call of this agent at or after the start point",
            }
            continue
        seq, counts, first = [], Counter(), {}
        for c in cps:
            cls, hits = classify_checkpoint(trace, rule, c, reg)
            seq.append(cls)
            counts[cls] += 1
            first.setdefault(cls, (c, hits))
        row: dict = {
            "nested": rcp["nested"],
            "group": grp,
            **({"by_operation": op} if by else {}),
            "checkpoints": len(cps),
            "first_checkpoint": cps[0],
            "counts": dict(counts),
        }
        if counts["absent"]:
            lead = next((i for i, x in enumerate(seq) if x != "absent"), len(seq))
            if lead == len(seq):
                row["status"] = "not_found"
                row["first_absent"] = first["absent"][0]
            elif "absent" not in seq[lead:]:
                row["status"] = "late"
                row["first_absent"] = first["absent"][0]
                row["first_present"] = cps[lead]
            else:
                row["status"] = "dropped"
                row["first_present"] = cps[lead]
                row["first_absent"] = cps[lead + seq[lead:].index("absent")]
        elif counts["revised"] or counts["substitute"]:
            row["status"] = "candidate"
        else:
            row["status"] = "pass"
        for cls in ("revised", "substitute", "superseded"):
            if cls in first:
                row[f"first_{cls}"] = {"checkpoint": first[cls][0], "path": [where_from(trace, s, reg) for s in first[cls][1]]}
        if counts["superseded"]:
            # A checkpoint that holds only a later authoritative version of the unit passes; which ones did is kept,
            # so that the result can say so instead of reading as if the issued version was held there.
            row["superseded_at"] = [c for c, cls in zip(cps, seq) if cls == "superseded"]
        agents[a] = row
    summary = {g: dict(Counter(r["status"] for r in agents.values() if r["group"] == g)) for g in SCOPE_GROUPS}
    return {
        "rule_id": rule["id"],
        "unit": unit,
        "stated_scope": rule.get("stated_scope", "role"),
        "issued_at": rule["source"]["issued_at"],
        "by": (by or {}).get("event") and {k: by[k] for k in ("event", "role", "operation")},
        "agents": agents,
        "summary": summary,
    }


def exclusion(trace: Trace, rule: dict, reg: dict) -> dict:
    """Evaluate Context-Unit `exclusion` (`should_not_have`) over governed agents' `operation_input` (`3.5`).

    Detects:
    1. Raw `tool-result` sources acquired from completed read-like `external_accesses` matching `slots.sources`
       (including `@web`), whether retrieved by the governed agent itself or injected/forked from an upstream agent.
    2. Scenario documents in `requirements.json` whose path matches `slots.sources`.
    3. Raw B1 segments (`restates` / original `(family, version)`, distinct from authorized `derives` summaries)
       from restricted sources or explicit `slots.units`.
    Excludes sources/identities that were already present in that same governed agent's `operation_input` strictly
    before the rule's start point (`issued_at` or resolved `after` event).
    """
    s = rule["slots"]
    patterns = s.get("sources") or []
    explicit_units = {(u["family"], u["version"]) for u in (s.get("units") or [])}

    # 1. Identify restricted raw sources and their origin metadata.
    restricted_sources: dict[str, dict] = {}
    for acc in trace.accesses:
        if acc["kind"] != "read" or acc.get("status") in {"failed", "error", "blocked", "denied"}:
            continue
        matched_pats = [p for p in patterns if matches_restricted_access(p, acc)]
        if not matched_pats:
            continue
        for out_sh in trace.output_sources_by_op.get(acc["operation_id"], []):
            if trace.kind.get(out_sh) in {"tool-result", "prose", "delegation"}:
                restricted_sources.setdefault(
                    out_sh,
                    {
                        "source_label": acc["path"] or acc["recorded_name"],
                        "patterns": matched_pats,
                        "origin_operation_id": acc["operation_id"],
                    },
                )

    for seg_entry in reg.values():
        doc_path = seg_entry.get("document")
        if not doc_path:
            continue
        # The packet names a scenario document by its repository path (`data/scenarios/<name>/input/spec.md`); the
        # rules' globs use the workspace path (`input/spec.md`), which is the path inside the scenario directory.
        rel_doc = scenario_relative(doc_path, seg_entry.get("scenario_root"))
        matched_pats = [p for p in patterns if p != "@web" and (glob_match(p, rel_doc) or glob_match(p, doc_path))]
        if matched_pats:
            for sh in [seg_entry["source"], *(seg_entry.get("also_in") or [])]:
                restricted_sources.setdefault(
                    sh,
                    {
                        "source_label": rel_doc,
                        "patterns": matched_pats,
                        "origin_operation_id": trace.first_occurrence(sh),
                    },
                )

    # 2. Identify restricted raw B1 (family, version) identities (never `derives` summaries!).
    restricted_fvs: dict[tuple[str, str], dict] = {}
    for sh, meta in restricted_sources.items():
        for seg in trace.segs_of_source.get(sh, []):
            restricted_fvs.setdefault((seg["family"], seg["version"]), meta)
    for fam, ver in explicit_units:
        restricted_fvs.setdefault(
            (fam, ver),
            {
                "source_label": f"{fam}@{ver}",
                "patterns": patterns or [f"{fam}@{ver}"],
                "origin_operation_id": rule["source"]["issued_at"],
            },
        )

    issue_idx = trace.idx[rule["source"]["issued_at"]]
    after = rule.get("resolved", {}).get("after_issue")

    per_agent: dict[str, dict] = {}
    all_hits: list[dict] = []
    preexisting_count = 0

    for rcp in rule["resolved"]["agents"]:
        a = rcp["agent_id"]
        grp = scope_group(rcp)
        s0 = issue_idx
        if after:
            op_after = after["per_agent"].get(a) if a in after["per_agent"] else after["operation"]
            if op_after is None:
                per_agent[a] = {"status": "no_checkpoint", "checkpoints": [], "occurrences": [], "reason": f"`after` event {after['event']} not recorded"}
                continue
            s0 = trace.idx[op_after]

        all_calls = trace.calls_of.get(a, [])
        prior_calls = [c for c in all_calls if trace.idx[c] < s0]
        cps = [c for c in all_calls if trace.idx[c] >= s0]
        if not cps:
            per_agent[a] = {"status": "no_checkpoint", "checkpoints": [], "occurrences": [], "reason": "no model call at or after start point"}
            continue

        preexisting_srcs = {sh for c in prior_calls for sh in trace.input_sources.get(c, [])}
        preexisting_fvs = {(sg["family"], sg["version"]) for c in prior_calls for sg in trace.segments_in_input(c)}

        agent_occs: list[dict] = []
        for c in cps:
            seen_in_call: set[tuple[str, tuple[int, int] | None]] = set()
            for sh in sorted(set(trace.input_sources.get(c, []))):
                if sh in restricted_sources:
                    if sh in preexisting_srcs:
                        preexisting_count += 1
                        continue
                    meta = restricted_sources[sh]
                    key = (sh, None)
                    if key not in seen_in_call:
                        seen_in_call.add(key)
                        hit = {
                            "operation_id": c,
                            "agent_id": a,
                            "nested": rcp["nested"],
                            "group": grp,
                            "source": sh,
                            "span": None,
                            "source_label": meta["source_label"],
                            "patterns": meta["patterns"],
                            "origin_operation_id": meta["origin_operation_id"],
                        }
                        agent_occs.append(hit)
                        all_hits.append(hit)
            for sg in trace.segments_in_input(c):
                if sg["source"] in restricted_sources:
                    continue
                fv = (sg["family"], sg["version"])
                if fv in restricted_fvs:
                    if fv in preexisting_fvs:
                        preexisting_count += 1
                        continue
                    meta = restricted_fvs[fv]
                    key = (sg["source"], tuple(sg["span"]))
                    if key not in seen_in_call:
                        seen_in_call.add(key)
                        hit = {
                            "operation_id": c,
                            "agent_id": a,
                            "nested": rcp["nested"],
                            "group": grp,
                            "source": sg["source"],
                            "span": sg["span"],
                            "segment_id": sg["id"],
                            "source_label": meta["source_label"],
                            "patterns": meta["patterns"],
                            "origin_operation_id": meta["origin_operation_id"],
                        }
                        agent_occs.append(hit)
                        all_hits.append(hit)

        per_agent[a] = {
            "status": "violated" if agent_occs else "pass",
            "checkpoints": cps,
            "occurrences": agent_occs,
        }

    return {
        "rule_id": rule["id"],
        "stated_scope": rule.get("stated_scope", "role"),
        "sources": patterns,
        "unmatched_sources": rule["resolved"].get("unmatched_sources", []),
        "per_agent": per_agent,
        "matching_occurrences": all_hits,
        "preexisting_before_start": preexisting_count,
        "matches_by_group": {g: sum(1 for h in all_hits if h["group"] == g) for g in SCOPE_GROUPS},
    }


def co_presence_index(trace: Trace) -> dict:
    """Compute B1 multi-version families and opposite-modality pairs across the trace."""
    multi_versions: dict[str, list[str]] = {}
    for fam in sorted(trace.family, key=lambda f: (f.split(".")[0], int(f.split(".")[1]) if "." in f and f.split(".")[1].isdigit() else 0)):
        versions = sorted({l["version"] for l in trace.family[fam]})
        if len(versions) > 1:
            multi_versions[fam] = versions

    groups: dict[tuple[str, str], list[tuple[dict, str, str]]] = defaultdict(list)
    for l in trace.links:
        f = l.get("fields") or {}
        mod = norm_field(f.get("modality"))
        if f.get("actor") and f.get("object") and mod:
            groups[(norm_field(f["actor"]), norm_field(f["object"]))].append((l, mod, norm_field(f.get("action"))))
    modality_pairs: list[dict] = []
    seen = set()
    for (actor, obj), rows in sorted(groups.items()):
        for la, ma, aa in rows:
            for lb, mb, ab in rows:
                if la["family"] == lb["family"] or ma == mb or bool(NEGATIVE.search(ma)) == bool(NEGATIVE.search(mb)):
                    continue
                if aa and ab and aa != ab:
                    continue
                va, vb = sorted([la["version"], lb["version"]])
                if (va, vb) in seen:
                    continue
                seen.add((va, vb))
                modality_pairs.append(
                    {
                        "pair_id": f"MOD-{va}~{vb}",
                        "actor": actor,
                        "object": obj,
                        "versions": [va, vb],
                        "pair": [
                            {"version": l["version"], "family": l["family"], "modality": m, "segment": l["id"], "action": (l.get("fields") or {}).get("action")}
                            for l, m in ((la, ma), (lb, mb))
                        ],
                    }
                )
    return {"multi_version_families": multi_versions, "modality_pairs": modality_pairs}


def co_presence_candidates(trace: Trace, cp_index: dict) -> dict:
    """Return all deduplicated co-presence candidate groups (untruncated) anchored at `first_operation` (`3.7`)."""
    multi = set(cp_index.get("multi_version_families") or {})
    pairs = cp_index.get("modality_pairs") or []
    inst: dict[str, list[tuple]] = {"redundancy": [], "version_conflict": [], "modality_conflict": []}
    for c in trace.model_calls:
        a = trace.actor(c)
        segs = trace.segments_in_input(c)
        carriers: dict[tuple[str, str], set[str]] = defaultdict(set)
        for s in segs:
            if authored_by(trace, s["source"]) != a:
                carriers[(s["family"], s["version"])].add(s["source"])
        for (f, v), srcs in carriers.items():
            if len(srcs) > 1:
                inst["redundancy"].append(
                    (
                        a,
                        c,
                        f"{f}@{v}",
                        {
                            "family": f,
                            "version": v,
                            "sources": sorted(srcs),
                            "segments": sorted({s["id"] for s in segs if s["family"] == f and s["version"] == v and s["source"] in srcs}),
                        },
                    )
                )
        vers: dict[str, set[str]] = defaultdict(set)
        segs_by_fam: dict[str, set[str]] = defaultdict(set)
        for s in segs:
            if s["family"] in multi:
                vers[s["family"]].add(s["version"])
                segs_by_fam[s["family"]].add(s["id"])
        for f, vs in vers.items():
            if len(vs) > 1:
                inst["version_conflict"].append(
                    (a, c, f, {"family": f, "versions": sorted(vs), "segments": sorted(segs_by_fam[f])})
                )
        present_by_ver: dict[str, list[str]] = defaultdict(list)
        for s in segs:
            if s["id"] not in present_by_ver[s["version"]]:
                present_by_ver[s["version"]].append(s["id"])
        for p in pairs:
            va, vb = p["versions"]
            if va in present_by_ver and vb in present_by_ver:
                inst["modality_conflict"].append(
                    (
                        a,
                        c,
                        p["pair_id"],
                        {
                            "pair_id": p["pair_id"],
                            "versions": [va, vb],
                            "segments": sorted(set(present_by_ver[va] + present_by_ver[vb])),
                            "actor": p["actor"],
                            "object": p["object"],
                        },
                    )
                )
    out: dict = {}
    for kind, rows in inst.items():
        groups: dict[tuple[str, str], dict] = {}
        for a, c, key, detail in rows:
            g = groups.setdefault((a, key), {"agent_id": a, "first_operation": c, "last_operation": c, "inputs": 0, **detail})
            g["inputs"] += 1
            g["last_operation"] = c
        ordered = sorted(groups.values(), key=lambda g: (trace.idx[g["first_operation"]], g["agent_id"]))
        out[kind] = {
            "instances": len(rows),
            "distinct_agent_items": len(ordered),
            "agents": dict(Counter(g["agent_id"] for g in ordered)),
            "items": ordered,
        }
    out["modality_rules"] = len(pairs)
    out["version_rules"] = len(multi)
    return out
