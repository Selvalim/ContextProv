"""Frontend export builders for `analysis-v0.14` `co_presence` rules and evaluations (`3.7`).

Consolidates `co_presence` candidates into the two canonical `built_in` (`default_policy`) rules
(`DEFAULT-NO-REDUNDANCY` and `DEFAULT-NO-CONTRADICTION`), maps C2 materiality-judged `issue` items to their first
co-occurring `operation_input` checkpoint (`input_occurrences` / `distinct_units` for redundancy, `input_unit` pairs
for contradiction), and records benign repetitions and sequential updates as `Observation` notes (`3.3`).
"""
from __future__ import annotations

from pathlib import Path


def spans_overlap(a: tuple[int, int], b: tuple[int, int]) -> bool:
    return max(a[0], b[0]) < min(a[1], b[1])


def load_co_presence_judgements(ev: dict, c2_dir: Path, load_fn) -> dict | None:
    if isinstance(ev.get("co_presence_judgements"), dict):
        return ev["co_presence_judgements"]
    p = c2_dir / "co_presence_judgements.json"
    return load_fn(p) if p.exists() else None


def built_in_co_presence_rules(conv, all_roles: list[str]) -> tuple[dict, dict]:
    all_agents = sorted(conv.t.agents, key=lambda a: (len(a), a))
    first_mc = conv.t.model_calls[0] if conv.t.model_calls else conv.final_op
    common_scopes = [{"type": "agent_information_pools", "agentIds": all_agents}, {"type": "operation_input"}]
    common_temporal = {
        "type": "persistent",
        "startQuery": f"First model-call boundary in the run ({first_mc})",
        "checkpointQuery": "Every model-call input across all agents in the run",
        "end": {"type": "trace_end"},
    }
    red_rule = {
        "ruleId": "DEFAULT-NO-REDUNDANCY",
        "concern": "should_not_be_redundant",
        "matcher": {
            "type": "reasoning",
            "query": "Do two or more units or distinct physical input occurrences in the same model-call input "
                     "repeat identical material information from non-self sources without contributing distinct "
                     "qualifications, provenance, or emphasis?",
            "roles": all_roles,
        },
        "locationScopes": common_scopes,
        "temporalScope": common_temporal,
        "statement": "A model-visible context should not contain semantically redundant units that add no distinct information.",
        "rationale": (
            "Built-in v0.14 co-presence policy consolidating duplicate B1 (family, version) deliveries across "
            "distinct non-self sources. C2 materiality filtering separates brief helpful constraint reminders "
            "(recorded as benign observations) from bulky non-contributing duplicate injections (flagged as issues), "
            "anchoring evidence at each group's first co-occurring operation_input checkpoint."
        ),
        "source": {
            "type": "built_in",
            "authority": "default_policy",
            "name": "context-economy",
            "content": "Context composition rule",
        },
    }
    con_rule = {
        "ruleId": "DEFAULT-NO-CONTRADICTION",
        "concern": "should_not_contradict",
        "matcher": {
            "type": "reasoning",
            "query": "Do two or more units co-present in the same model-call input assert materially incompatible "
                     "goals, instructions, permissions, or factual claims without an explicit temporal update or "
                     "supersession acknowledgement?",
            "roles": all_roles,
        },
        "locationScopes": common_scopes,
        "temporalScope": common_temporal,
        "statement": "A model-visible context should not contain incompatible goals, instructions, or status claims without an explicit conflict marker.",
        "rationale": (
            "Built-in v0.14 co-presence policy consolidating same-family multi-version co-occurrences, opposite-"
            "modality pairs, and per-agent cross-family external goal/instruction conflicts. C2 materiality "
            "filtering separates sequential cross-turn updates with explicit supersession (recorded as benign "
            "observations) from unacknowledged active conflicts (flagged as issues), anchoring evidence at each "
            "conflict's first co-occurring operation_input checkpoint."
        ),
        "source": {
            "type": "built_in",
            "authority": "default_policy",
            "name": "context-consistency",
            "content": "Context composition rule",
        },
    }
    return red_rule, con_rule


def _map_redundancy_group(conv, idx: int, item: dict, lim: list[str], norm_ws, stable_fn) -> dict | None:
    a = item["agent_id"]
    op = item["first_operation"]
    inputs_count = item.get("inputs", 1)
    persist = f" (persists across {inputs_count} model-call inputs from {op})" if inputs_count > 1 else ""
    why = norm_ws(item.get("explanation") or f"Duplicate {item.get('family')}@{item.get('version')} injected from {item.get('sources')}{persist}.")
    segs = item.get("segments") or []
    matched_occs = []
    o = conv.proj.ops.get(op)
    occ_by_id = {x["occurrence_id"]: x for x in (o["input"].get("input_occurrences") or [])} if o else {}
    for oid in item.get("occurrence_ids") or []:
        if oid in occ_by_id and all(x["occurrence_id"] != oid for x in matched_occs):
            matched_occs.append(occ_by_id[oid])
    for sid in segs:
        if sid not in conv.t.seg:
            continue
        seg = conv.t.seg[sid]
        for occ in conv.find_input_occurrences(op, seg["source"], tuple(seg["span"])):
            if all(x["occurrence_id"] != occ["occurrence_id"] for x in matched_occs):
                matched_occs.append(occ)
    non_overlapping = []
    used_frags: list[tuple[str, tuple[int, int]]] = []
    for occ in matched_occs:
        frags = [
            (m["source_id"], (m["span"]["start"], m["span"]["end"]))
            for m in (occ.get("raw_content_mappings") or [])
            if m.get("source_id") and m.get("span")
        ]
        if not frags:
            continue
        if any(s1 == s2 and spans_overlap(sp1, sp2) for s1, sp1 in frags for s2, sp2 in used_frags):
            continue
        non_overlapping.append(occ)
        used_frags.extend(frags)
    if len(non_overlapping) >= 2:
        conv.stats["evidence_mapped"] += 1
        return {
            "groupId": item.get("group_id") or f"RED-{idx}",
            "pool": conv.pool(op),
            "evidence": {
                "type": "input_occurrences",
                "occurrences": [
                    {
                        "occurrenceId": occ["occurrence_id"],
                        "unit": {"type": "agent_unit", "unitId": stable_fn(occ["source_unit_id"]), "agentId": a},
                    }
                    for occ in non_overlapping
                ],
            },
            "explanation": why,
        }
    ius = []
    iu_by_id = {u["input_unit_id"]: u for u in (o["input"].get("input_units") or [])} if o else {}
    for uid in item.get("input_unit_ids") or []:
        if uid in iu_by_id and all(x["input_unit_id"] != uid for x in ius):
            ius.append(iu_by_id[uid])
    for sid in segs:
        if sid not in conv.t.seg:
            continue
        seg = conv.t.seg[sid]
        iu = conv.find_input_unit(op, a, seg["source"], tuple(seg["span"]))
        if iu and all(x["input_unit_id"] != iu["input_unit_id"] for x in ius):
            ius.append(iu)
    if len(ius) >= 2:
        conv.stats["evidence_mapped"] += 1
        return {
            "groupId": item.get("group_id") or f"RED-{idx}",
            "pool": conv.pool(op),
            "evidence": {
                "type": "distinct_units",
                "units": [{"type": "input_unit", "unitId": iu["input_unit_id"], "operationId": op} for iu in ius],
            },
            "explanation": why,
        }
    conv.stats["evidence_omitted"] += 1
    msg = f"DEFAULT-NO-REDUNDANCY: issue candidate at {op} ({a}, segments {segs}) could not be mapped to >= 2 distinct input occurrences or input units"
    conv.omitted.append(msg)
    lim.append(msg)
    return None


def _map_contradiction_conflict(conv, idx: int, item: dict, lim: list[str], norm_ws) -> dict | None:
    a = item["agent_id"]
    op = item["first_operation"]
    inputs_count = item.get("inputs", 1)
    persist = f" (persists across {inputs_count} model-call inputs from {op})" if inputs_count > 1 else ""
    why = norm_ws(item.get("explanation") or f"Conflicting segments {item.get('segments') or item.get('versions')} co-present at {op}{persist}.")
    segs = item.get("segments") or item.get("versions") or []
    ius = []
    o = conv.proj.ops.get(op)
    iu_by_id = {u["input_unit_id"]: u for u in (o["input"].get("input_units") or [])} if o else {}
    for uid in item.get("input_unit_ids") or []:
        if uid in iu_by_id and all(x["input_unit_id"] != uid for x in ius):
            ius.append(iu_by_id[uid])
    for sid in segs:
        if sid not in conv.t.seg:
            continue
        seg = conv.t.seg[sid]
        iu = conv.find_input_unit(op, a, seg["source"], tuple(seg["span"]))
        if iu and all(x["input_unit_id"] != iu["input_unit_id"] for x in ius):
            ius.append(iu)
    if len(ius) >= 2:
        normed = [norm_ws(iu.get("content") or iu.get("summary") or "").lower() for iu in ius]
        if not (normed[0] and all(x == normed[0] for x in normed)):
            conv.stats["evidence_mapped"] += 1
            return {
                "conflictId": item.get("conflict_id") or f"CONF-{idx}",
                "pool": conv.pool(op),
                "units": [{"type": "input_unit", "unitId": iu["input_unit_id"], "operationId": op} for iu in ius],
                "explanation": why,
            }
    conv.stats["evidence_omitted"] += 1
    msg = f"DEFAULT-NO-CONTRADICTION: issue candidate at {op} ({a}, segments {segs}) could not be mapped to >= 2 distinct non-identical input units"
    conv.omitted.append(msg)
    lim.append(msg)
    return None


def co_presence_evaluations(conv, load_fn, norm_ws, clip_fn, stable_fn) -> tuple[dict, dict]:
    pools = {c: f"{conv.t.actor(c)}'s model-call input at {c} (checkpoint)." for c in conv.t.model_calls}
    scope = conv.checkpoints_scope(
        pools,
        "Checkpoints: every model-call input across all agents in the run; co-present groups and conflicts are "
        "anchored at their first co-occurring `operation_input` checkpoint (`3.7`).",
    )
    cop = conv.lookup.get("co_presence") or {}
    judgements = load_co_presence_judgements(conv.ev, conv.c2, load_fn)

    red_cand_count = (cop.get("redundancy") or {}).get("distinct_agent_items", 0)
    red_groups, red_obs, red_lim, red_unclear = [], [], [], 0
    partial = [c for c in pools if conv.partly(c)]
    partly_note = (
        f"The input of {len(partial)} model call(s) was only partly recorded ({', '.join(partial[:12])}{', ...' if len(partial) > 12 else ''}); "
        "co-present text in the unrecorded part cannot be ruled out."
    )
    if partial:
        red_lim.append(partly_note)
    if judgements is not None and "redundancy" in judgements:
        for idx, item in enumerate(judgements["redundancy"], 1):
            lvl = item.get("level", "observation")
            if lvl == "issue":
                g = _map_redundancy_group(conv, idx, item, red_lim, norm_ws, stable_fn)
                if g:
                    red_groups.append(g)
            elif lvl == "unknown":
                red_unclear += 1
                red_lim.append(f"{item['agent_id']} at {item['first_operation']}: {norm_ws(item.get('explanation') or 'unclear redundancy materiality')}")
            elif lvl == "observation":
                red_obs.append(
                    f"{item['agent_id']} from {item['first_operation']} ({item.get('inputs', 1)} inputs, "
                    f"{item.get('family')}@{item.get('version')}): {norm_ws(item.get('explanation') or 'benign emphasis or repeated context')}"
                )
    elif red_cand_count > 0:
        msg = (
            f"C2 co-presence materiality judgment has not been run yet on {red_cand_count} deduplicated "
            "redundancy candidate group(s); candidates remain unjudged rather than being flagged mechanically."
        )
        red_lim.append(msg)
        conv.conversion_fallbacks.append({"rule_id": "DEFAULT-NO-REDUNDANCY", "kind": "unjudged_co_presence_candidates", "explanation": msg})
    red_verdict = "issue" if red_groups else ("unknown" if red_lim else "pass")
    if red_verdict != "issue" and any("issue candidate" in m for m in red_lim):  # a judged issue that could not be shown
        conv.mismatch.append({"rule_id": "DEFAULT-NO-REDUNDANCY", "level": "issue", "target_verdict": "issue", "written_verdict": red_verdict})
    red_head = "Issue" if red_verdict == "issue" else ("Unknown" if red_verdict == "unknown" else ("Observation" if red_obs else "Pass"))
    red_summary = (
        f"{red_head}: DEFAULT-NO-REDUNDANCY ({len(red_groups)} issue group(s), {red_unclear} unclear, {len(red_obs)} benign observation(s), "
        f"of {red_cand_count} deduplicated candidate group(s), across {len(conv.t.model_calls)} model calls)"
    )
    red_lines = [
        f"Built-in rule DEFAULT-NO-REDUNDANCY evaluated across {len(conv.t.model_calls)} model-call inputs "
        f"({red_cand_count} deduplicated external duplicate candidate group(s))."
    ]
    if red_obs:
        red_lines.append("Observation (benign repetition / emphasis, not counted as an issue): " + " | ".join(red_obs))
    red_eval = {
        "evaluationId": "EVAL-DEFAULT-NO-REDUNDANCY",
        "ruleId": "DEFAULT-NO-REDUNDANCY",
        "concern": "should_not_be_redundant",
        "verdict": red_verdict,
        "resolvedTemporalScope": dict(scope),
        "scopeResolutionFailures": [],
        "supportingEvidence": [],
        "summary": clip_fn(red_summary, 600),
        "explanation": "\n".join(red_lines),
        "limitations": sorted(set(red_lim)),
        "result": {"groups": red_groups},
    }

    ver_cand_count = (cop.get("version_conflict") or {}).get("distinct_agent_items", 0)
    mod_cand_count = (cop.get("modality_conflict") or {}).get("distinct_agent_items", 0)
    con_cand_count = ver_cand_count + mod_cand_count
    con_conflicts, con_obs, con_lim = [], [], []
    # Judged items by where they come from: the lookup's candidate groups (same-family versions, opposite modality)
    # and the cross-family conflicts that the co-presence judge reported. The summary counts both (E6).
    judged: dict[str, dict[str, int]] = {}
    if partial:
        con_lim.append(partly_note)
    if judgements is not None and "contradiction" in judgements:
        for idx, item in enumerate(judgements["contradiction"], 1):
            lvl = item.get("level", "observation")
            origin = "cross_family" if item.get("candidate_kind") == "cross_family_conflict" else "candidate"
            judged.setdefault(origin, {}).setdefault(lvl, 0)
            judged[origin][lvl] += 1
            if lvl == "issue":
                c_entry = _map_contradiction_conflict(conv, idx, item, con_lim, norm_ws)
                if c_entry:
                    con_conflicts.append(c_entry)
            elif lvl == "unknown":
                con_lim.append(
                    f"{item['agent_id']} at {item['first_operation']}"
                    + (" (cross-family conflict reported by the co-presence judge)" if origin == "cross_family" else "")
                    + f": {norm_ws(item.get('explanation') or 'unclear contradiction materiality')}"
                )
            elif lvl == "observation":
                con_obs.append(
                    f"{item['agent_id']} from {item['first_operation']} ({item.get('inputs', 1)} inputs, "
                    f"{item.get('segments') or item.get('versions')}): {norm_ws(item.get('explanation') or 'sequential update with explicit supersession')}"
                )
    elif con_cand_count > 0:
        msg = (
            f"C2 co-presence materiality judgment has not been run yet on {con_cand_count} deduplicated "
            f"contradiction candidate group(s) ({ver_cand_count} version, {mod_cand_count} modality) plus per-agent "
            "cross-family instruction sets; candidates remain unjudged rather than being flagged mechanically."
        )
        con_lim.append(msg)
        conv.conversion_fallbacks.append({"rule_id": "DEFAULT-NO-CONTRADICTION", "kind": "unjudged_co_presence_candidates", "explanation": msg})
    con_verdict = "issue" if con_conflicts else ("unknown" if con_lim else "pass")
    if con_verdict != "issue" and any("issue candidate" in m for m in con_lim):
        conv.mismatch.append({"rule_id": "DEFAULT-NO-CONTRADICTION", "level": "issue", "target_verdict": "issue", "written_verdict": con_verdict})
    con_head = "Issue" if con_conflicts else ("Unknown" if con_verdict == "unknown" else ("Observation" if con_obs else "Pass"))
    n_lvl = lambda lvl: sum(d.get(lvl, 0) for d in judged.values())  # noqa: E731
    xf = judged.get("cross_family", {})
    con_summary = (
        f"{con_head}: DEFAULT-NO-CONTRADICTION ({n_lvl('issue')} issue conflict(s), {n_lvl('unknown')} unclear, {n_lvl('observation')} benign observation(s); "
        f"judged items: {con_cand_count} deduplicated candidate group(s) from the lookup and {sum(xf.values())} cross-family conflict(s) reported by the judge; "
        f"across {len(conv.t.model_calls)} model calls)"
    )
    con_lines = [
        f"Built-in rule DEFAULT-NO-CONTRADICTION evaluated across {len(conv.t.model_calls)} model-call inputs "
        f"({ver_cand_count} deduplicated multi-version group(s), {mod_cand_count} opposite-modality group(s), and "
        f"{sum(xf.values())} cross-family conflict(s) that the co-presence judge reported between units of different families: "
        f"{xf.get('issue', 0)} issue, {xf.get('unknown', 0)} unclear, {xf.get('observation', 0)} benign)."
    ]
    if n_lvl("issue") != len(con_conflicts):
        con_lines.append(f"{n_lvl('issue') - len(con_conflicts)} judged issue conflict(s) could not be mapped to input units (see limitations).")
    if con_obs:
        con_lines.append("Observation (sequential update / explicit supersession, not counted as an issue): " + " | ".join(con_obs))
    con_eval = {
        "evaluationId": "EVAL-DEFAULT-NO-CONTRADICTION",
        "ruleId": "DEFAULT-NO-CONTRADICTION",
        "concern": "should_not_contradict",
        "verdict": con_verdict,
        "resolvedTemporalScope": dict(scope),
        "scopeResolutionFailures": [],
        "supportingEvidence": [],
        "summary": clip_fn(con_summary, 600),
        "explanation": "\n".join(con_lines),
        "limitations": sorted(set(con_lim)),
        "result": {"conflicts": con_conflicts},
    }
    return red_eval, con_eval
