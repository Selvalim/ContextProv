#!/usr/bin/env python3
"""Validate Stage C1 `roles`, `rules`, and `review` outputs (`analysis-v0.14`, `exclusion` schema).

Usage:
  python3 workflows/analysis-v0.14/skills/c1-rule-extraction/scripts/c1_check.py <run_root> roles  <roles.json>
  python3 workflows/analysis-v0.14/skills/c1-rule-extraction/scripts/c1_check.py <run_root> rules  <rules.json>  --roles <roles.json>
  python3 workflows/analysis-v0.14/skills/c1-rule-extraction/scripts/c1_check.py <run_root> review <review.json> --roles <roles.json> --rules <rules.json>
"""
from __future__ import annotations

import argparse
import json
import copy
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))  # shared workflow scripts
from c1_common import (  # noqa: E402
    EVENT_KINDS,
    LLM_TEMPLATES,
    SET_ASIDE_REASONS,
    STATED_SCOPES,
    Trace,
    agent_ids,
    glob_match,
    load,
    locate,
    packet_registry,
    resolve_event,
    resolve_recipients,
)

ROLES_SCHEMA = "c1-roles-answer-v0.14"
RULES_SCHEMA = "c1-rules-answer-v0.14"
REVIEW_SCHEMA = "c1-review-v0.14"

RULE_KEYS = {
    "template",
    "segment",
    "also_segments",
    "explicit",
    "statement",
    "clauses",
    "slots",
    "rationale",
    "stated_scope",
    "scope_evidence",
}
SLOT_KEYS = {
    "delivery": {"unit", "recipients"},
    "exclusion": {"roles", "sources"},
    "handoff": {"producer", "product", "consumer", "deadline"},
    "preservation": {"unit", "must_survive", "along"},
}
OPTIONAL_SLOTS = {
    "delivery": {"by"},
    "exclusion": {"after", "units"},
    "handoff": {"condition"},
    "preservation": set(),
}
NO_ROLE_EVENTS = {"next_user_message", "trace_end"}
ROLES_TOP = {"schema", "agents", "note"}
ROLE_ROW_KEYS = {"agent_id", "role", "parent_agent_id", "spawned_by_operation", "evidence", "rationale"}
RULES_TOP = {"schema", "rules", "set_aside", "note"}
REVIEW_TOP = {"schema", "role_changes", "rule_changes", "notes", "note"}


def unknown_keys(ans: dict, allowed: set[str], label: str) -> list[str]:
    return [f"{label}: unknown top-level key {k!r}; allowed: {sorted(allowed)}" for k in sorted(set(ans) - allowed)]


def check_roles(trace: Trace, ans: dict) -> tuple[list[str], list[str]]:
    errs, warns = [], []
    if ans.get("schema") != ROLES_SCHEMA:
        errs.append(f"roles: schema must be {ROLES_SCHEMA!r}, got {ans.get('schema')!r}")
    errs += unknown_keys(ans, ROLES_TOP, "roles")
    rows = ans.get("agents")
    if not isinstance(rows, list):
        return errs + ["roles: 'agents' must be a list"], warns
    seen: dict[str, dict] = {}
    spawn_of: dict[str, dict] = {}
    for o in trace.spawn_ops():
        for r in o.get("receivers", []):
            if r.get("agent_id"):
                spawn_of[r["agent_id"]] = o
    for i, r in enumerate(rows):
        a = r.get("agent_id")
        where = f"roles.agents[{i}] ({a})"
        if a not in trace.agent_info:
            errs.append(f"{where}: unknown agent id")
            continue
        if a in seen:
            errs.append(f"{where}: agent listed twice")
        extra = set(r) - ROLE_ROW_KEYS
        if extra:
            errs.append(f"{where}: unknown keys {sorted(extra)}; allowed {sorted(ROLE_ROW_KEYS)}")
        seen[a] = r
        if not isinstance(r.get("role"), str) or not r["role"].strip() or r["role"] == "*":
            errs.append(f"{where}: 'role' must be a non-empty lowercase job name other than '*'")
        rec_parent = trace.parent(a)
        if r.get("parent_agent_id") != rec_parent:
            errs.append(f"{where}: parent_agent_id {r.get('parent_agent_id')!r} differs from recorded parent {rec_parent!r}")
        sp = r.get("spawned_by_operation")
        if rec_parent is None:
            if sp is not None:
                errs.append(f"{where}: root agent without recorded parent must have spawned_by_operation null")
        else:
            rec = spawn_of.get(a)
            if rec is None:
                warns.append(f"{where}: record has no spawn operation for this agent")
            elif sp != rec["operation_id"]:
                errs.append(f"{where}: spawned_by_operation {sp!r} differs from recorded spawn {rec['operation_id']}")
        ev = r.get("evidence") or {}
        if not isinstance(ev, dict):
            errs.append(f"{where}: evidence must be an object")
            ev = {}
        for oid in ev.get("operation_ids", []):
            if oid not in trace.op:
                errs.append(f"{where}: evidence operation {oid!r} does not exist")
        for sid in ev.get("segment_ids", []):
            if sid not in trace.seg and sid not in trace.by_short:
                errs.append(f"{where}: evidence segment {sid!r} does not exist")
        if not r.get("rationale"):
            warns.append(f"{where}: empty rationale")
    for a in trace.agents:
        if a not in seen:
            errs.append(f"roles: agent {a} missing")
    return errs, warns


def resolve_clauses(rule: dict, reg: dict, where: str, errs: list[str], warns: list[str]) -> list[dict]:
    out = []
    allowed = [rule.get("segment")] + list(rule.get("also_segments") or [])
    for k, c in enumerate(rule.get("clauses") or [], 1):
        if not isinstance(c, dict) or not isinstance(c.get("text"), str) or not c["text"].strip():
            errs.append(f"{where}: clause {k} must be an object with non-empty 'text'")
            continue
        sid = c.get("segment") or rule.get("segment")
        if sid not in allowed or sid not in reg:
            errs.append(f"{where}: clause {k} names segment {sid!r}, which is not in segment / also_segments")
            continue
        seg = reg[sid]
        hint = c.get("start")
        hits = locate(seg["text"], c["text"], hint if isinstance(hint, int) else None)
        if not hits:
            errs.append(f"{where}: clause {k} {c['text'][:60]!r} is not an exact quote of segment {sid}")
            continue
        if len(hits) > 1 and not isinstance(hint, int):
            errs.append(f"{where}: clause {k} {c['text'][:60]!r} occurs {len(hits)} times in {sid}; supply 'start' ({[h[0] for h in hits]})")
            continue
        a, b = hits[0]
        base = seg["span"][0]
        out.append({"n": k, "segment": sid, "text": seg["text"][a:b], "segment_span": [a, b], "source": seg["source"], "span": [base + a, base + b]})
    spans = sorted((c["segment"], c["segment_span"][0], c["segment_span"][1], c["n"]) for c in out)
    for x, y in zip(spans, spans[1:]):
        if x[0] == y[0] and y[1] < x[2]:
            warns.append(f"{where}: clauses {x[3]} and {y[3]} overlap")
    return out


def check_unit(unit: dict, trace: Trace, reg: dict, where: str, errs: list[str]) -> None:
    if not isinstance(unit, dict) or not unit.get("family") or not unit.get("version"):
        errs.append(f"{where}: unit must be {{'family': ..., 'version': ...}}")
        return
    fam, ver = unit["family"], unit["version"]
    if fam in trace.family:
        versions = {l["version"] for l in trace.family[fam]}
        if ver not in versions:
            errs.append(f"{where}: version {ver!r} does not exist for family {fam!r} (versions: {sorted(versions)})")
    elif fam in reg and reg[fam].get("coarse"):
        if ver != fam:
            errs.append(f"{where}: coarse unit {fam!r} has single version {fam!r}")
    else:
        errs.append(f"{where}: family {fam!r} does not exist")


def check_roles_list(vals, roles: set[str], where: str, errs: list[str], star: bool = True) -> None:
    if not isinstance(vals, list) or not vals:
        errs.append(f"{where}: must be a non-empty list of role names")
        return
    for v in vals:
        if v == "*" and star:
            continue
        if v not in roles:
            errs.append(f"{where}: role {v!r} is not in the role table (roles: {sorted(roles)})")


def check_scope(rule: dict, reg: dict, where: str, errs: list[str], warns: list[str]) -> tuple[str, dict | None]:
    scope = rule.get("stated_scope", "role")
    if scope not in STATED_SCOPES:
        errs.append(f"{where}.stated_scope: must be one of {list(STATED_SCOPES)}, got {scope!r}")
        return "role", None
    ev = rule.get("scope_evidence")
    if scope == "role":
        if ev:
            warns.append(f"{where}: scope_evidence is ignored when stated_scope is 'role'")
        return scope, None
    if not ev:
        errs.append(f"{where}: stated_scope 'top_level' requires verbatim scope_evidence")
        return scope, None
    clause = ev if isinstance(ev, dict) else {"text": ev}
    got = resolve_clauses(dict(rule, clauses=[clause]), reg, f"{where}.scope_evidence", errs, [])
    return scope, (got[0] if got else None)


def check_event(d: dict, roles: set[str], where: str, errs: list[str], warns: list[str]) -> None:
    if not isinstance(d, dict):
        errs.append(f"{where}: must be an object")
        return
    extra = set(d) - {"event", "role", "description", "path_pattern", "to_role"}
    if extra:
        errs.append(f"{where}: unknown keys {sorted(extra)}")
    for k in ("event", "role", "to_role", "path_pattern"):
        if d.get(k) is not None and not isinstance(d[k], str):
            errs.append(f"{where}.{k}: must be a string, got {d[k]!r}")
            return
    if d.get("event") not in EVENT_KINDS:
        errs.append(f"{where}.event: must be one of {list(EVENT_KINDS)}, got {d.get('event')!r}")
    if d.get("event") not in NO_ROLE_EVENTS and d.get("role") not in roles:
        errs.append(f"{where}.role: {d.get('role')!r} is not a role in the role table")
    if d.get("to_role") is not None and d.get("to_role") not in roles:
        errs.append(f"{where}.to_role: {d.get('to_role')!r} is not a role in the role table")
    if d.get("path_pattern") is not None and d.get("event") != "first_write":
        errs.append(f"{where}.path_pattern: only valid with event first_write")
    if d.get("to_role") is not None and d.get("event") != "first_message_sent":
        errs.append(f"{where}.to_role: only valid with event first_message_sent")
    if not d.get("description"):
        warns.append(f"{where}: empty description")


def assign_ids(rules: list[dict], reg: dict) -> list[str]:
    base = [f"R-{r.get('segment')}-{r.get('template')}" for r in rules if isinstance(r, dict)]
    if len(base) != len(rules):
        return [f"R-invalid-{i}" for i in range(len(rules))]
    ids = list(base)
    groups: dict[str, list[int]] = {}
    for i, b in enumerate(base):
        groups.setdefault(b, []).append(i)
    for b, members in groups.items():
        if len(members) < 2:
            continue

        def key(i: int) -> tuple[int, str]:
            seg = reg.get(rules[i].get("segment"), {"text": ""})
            first = min(
                [locate(seg["text"], c["text"])[0][0] for c in rules[i].get("clauses") or [] if isinstance(c, dict) and isinstance(c.get("text"), str) and locate(seg["text"], c["text"])]
                or [10**9]
            )
            return (first, rules[i].get("statement") or "")

        for n, i in enumerate(sorted(members, key=key), 1):
            ids[i] = f"{b}-{n}"
    return ids


def same_question_key(r) -> str | None:
    """What makes two `delivery` (or two `preservation`) rules ask the same question: template, unit, roles, start
    point and stated scope. The start point is the event and its filter; its `description` is free text, and two rules
    that start at the same event but describe it in other words still ask one question."""
    s = r.get("slots") if isinstance(r, dict) else None
    if not isinstance(s, dict) or r.get("template") not in ("delivery", "preservation") or not isinstance(s.get("unit"), dict):
        return None
    who = sorted(x for x in s.get("recipients") or [] if isinstance(x, str)) if r["template"] == "delivery" else s.get("along")
    by = {k: v for k, v in s["by"].items() if k != "description"} if isinstance(s.get("by"), dict) else s.get("by")
    return json.dumps([r["template"], s["unit"].get("family"), s["unit"].get("version"), who, by, r.get("stated_scope") or "role"], sort_keys=True, default=str)


def check_rules(trace: Trace, reg: dict, roles_ans: dict, ans: dict) -> tuple[list[str], list[str], list[dict]]:
    errs, warns = [], []
    if ans.get("schema") != RULES_SCHEMA:
        errs.append(f"rules: schema must be {RULES_SCHEMA!r}, got {ans.get('schema')!r}")
    errs += unknown_keys(ans, RULES_TOP, "rules")
    roles = {r.get("role") for r in roles_ans.get("agents", [])}
    rules = ans.get("rules")
    if not isinstance(rules, list):
        return errs + ["rules: 'rules' must be a list"], warns, []
    ids = assign_ids(rules, reg)
    resolved: list[dict] = []
    covered: set[str] = set()
    voc = trace.path_vocabulary()
    for i, r in enumerate(rules):
        where = f"rules[{i}] ({ids[i]})"
        info: dict = {"id": ids[i], "clauses": [], "unmatched_sources": []}
        resolved.append(info)
        if not isinstance(r, dict):
            errs.append(f"{where}: must be an object")
            continue
        extra = set(r) - RULE_KEYS
        if extra:
            errs.append(f"{where}: unknown keys {sorted(extra)}")
        t = r.get("template")
        if t == "access_ban":
            errs.append(
                f"{where}: template 'access_ban' was removed in v0.14; use 'exclusion' (slots: roles, sources, optional after/units) "
                "for restricted raw sources in operation_input, or set_aside reason 'behaviour' for write/action restrictions"
            )
            continue
        if t not in LLM_TEMPLATES:
            errs.append(f"{where}: template must be one of {list(LLM_TEMPLATES)} (co_presence is built-in), got {t!r}")
            continue
        sid = r.get("segment")
        if sid not in reg:
            errs.append(f"{where}: segment {sid!r} is not an authoritative segment of the packet")
            continue
        also = r.get("also_segments") or []
        if not isinstance(also, list):
            errs.append(f"{where}: also_segments must be a list")
            also = []
        for a in also:
            if a not in reg:
                errs.append(f"{where}: also_segment {a!r} is not an authoritative segment of the packet")
        covered.update([sid] + [a for a in also if a in reg])
        if not isinstance(r.get("explicit"), bool):
            errs.append(f"{where}: explicit must be true or false")
        for k in ("statement", "rationale"):
            if not isinstance(r.get(k), str) or not r[k].strip():
                errs.append(f"{where}: '{k}' must be a non-empty string")
        if not r.get("clauses"):
            errs.append(f"{where}: at least one clause is required")
        info["clauses"] = resolve_clauses(r, reg, where, errs, warns)
        info["scope"], info["scope_evidence"] = check_scope(r, reg, where, errs, warns)
        s = r.get("slots")
        if not isinstance(s, dict):
            errs.append(f"{where}: slots must be an object")
            continue
        missing, extra_s = SLOT_KEYS[t] - set(s), set(s) - SLOT_KEYS[t] - OPTIONAL_SLOTS[t]
        if missing:
            errs.append(f"{where}: missing slots {sorted(missing)}")
        if extra_s:
            errs.append(f"{where}: unknown slots {sorted(extra_s)}")
        if t in ("delivery", "preservation"):
            check_unit(s.get("unit"), trace, reg, f"{where}.unit", errs)
            u = s.get("unit") or {}
            if isinstance(u, dict) and u.get("family") and u.get("family") != reg[sid]["family"]:
                warns.append(f"{where}: unit family {u.get('family')} is not the segment's own family {reg[sid]['family']}")
        if t == "delivery":
            check_roles_list(s.get("recipients"), roles, f"{where}.recipients", errs)
            if s.get("by") is not None:
                check_event(s["by"], roles, f"{where}.by", errs, warns)
                by = s["by"]
                typed = isinstance(by, dict) and all(by.get(k) is None or isinstance(by[k], str) for k in ("event", "role", "to_role", "path_pattern"))
                if typed and by.get("event") == "trace_end":
                    errs.append(f"{where}.by: a check that starts at the end of the record checks nothing; `by` is the point where the check starts, not a deadline")
                elif typed and by.get("event") == "next_user_message":
                    issued = trace.first_occurrence(reg[sid]["source"])
                    if resolve_event(trace, by, [], issued)["operation"] is None:
                        warns.append(f"{where}.by: no user message follows {issued}, so the rule never starts and every recipient will be not applicable")
                elif typed and by.get("event") in EVENT_KINDS and by.get("role") in roles:
                    roots = trace.root_agents()
                    issued = trace.first_occurrence(reg[sid]["source"])
                    to = agent_ids(resolve_recipients(roles_ans, [by["to_role"]], roots)) if by.get("to_role") in roles else None
                    ev = resolve_event(trace, by, agent_ids(resolve_recipients(roles_ans, [by["role"]], roots)), issued, to)
                    if ev["operation"] is None:
                        errs.append(
                            f"{where}.by: no agent of role {by['role']!r} has a recorded {by['event']} at or after {issued}, so the rule would "
                            "check nothing. `by` is the point where the check starts, not a deadline: remove it to check from issuance, or "
                            "choose an event that the record contains"
                        )
                    else:
                        recips = s.get("recipients") if isinstance(s.get("recipients"), list) else []
                        without = [a for a, op in ev["per_agent"].items() if op is None and a in agent_ids(resolve_recipients(roles_ans, [x for x in recips if isinstance(x, str)], roots))]
                        if without:
                            warns.append(f"{where}.by: recipients {without} have no recorded {by['event']} of their own and will be not applicable")
        elif t == "exclusion":
            check_roles_list(s.get("roles"), roles, f"{where}.roles", errs)
            srcs = s.get("sources")
            if not isinstance(srcs, list) or not srcs or not all(isinstance(p, str) and p.strip() for p in srcs):
                errs.append(f"{where}.sources: must be a non-empty list of restricted path globs and/or '@web'")
            else:
                for p in srcs:
                    if p != "@web" and not any(glob_match(p, path) for path in voc):
                        info["unmatched_sources"].append(p)
                        warns.append(f"{where}: restricted source pattern {p!r} matches no accessed path in path_vocabulary")
            if s.get("after") is not None:
                check_event(s["after"], roles, f"{where}.after", errs, warns)
            if s.get("units") is not None:
                if not isinstance(s["units"], list) or not s["units"]:
                    errs.append(f"{where}.units: when supplied, must be a non-empty list of {{'family': ..., 'version': ...}}")
                else:
                    for idx_u, u_obj in enumerate(s["units"]):
                        check_unit(u_obj, trace, reg, f"{where}.units[{idx_u}]", errs)
        elif t == "handoff":
            prod = s.get("producer")
            prods = prod if isinstance(prod, list) else [prod]
            if not prods or any(p not in roles for p in prods):
                errs.append(f"{where}.producer: must be a role or non-empty list of roles from the role table, got {prod!r}")
            if s.get("consumer") not in roles:
                errs.append(f"{where}.consumer: {s.get('consumer')!r} is not a role in the role table")
            if not isinstance(s.get("product"), str) or not s["product"].strip():
                errs.append(f"{where}.product: must be a non-empty short description")
            check_event(s.get("deadline"), roles, f"{where}.deadline", errs, warns)
            cond = s.get("condition")
            if cond is not None:
                if not isinstance(cond, dict) or not isinstance(cond.get("text"), str) or set(cond) - {"text", "description", "start", "segment"}:
                    errs.append(f"{where}.condition: must be {{'text': exact quote, 'description': ...}}")
                else:
                    got = resolve_clauses(dict(r, clauses=[cond]), reg, f"{where}.condition", errs, [])
                    info["condition"] = dict(got[0], description=cond.get("description")) if got else None
        elif t == "preservation":
            ms = s.get("must_survive")
            n = len(r.get("clauses") or [])
            if not isinstance(ms, list) or not ms or any(not isinstance(x, int) or not 1 <= x <= n for x in ms):
                errs.append(f"{where}.must_survive: must list clause numbers 1..{n}")
            along = s.get("along")
            if not isinstance(along, list) or not along:
                errs.append(f"{where}.along: must be a non-empty list of role chains")
            else:
                for chain in along:
                    if not isinstance(chain, list) or len(chain) < 2:
                        errs.append(f"{where}.along: each chain must list at least two roles, got {chain!r}")
                    else:
                        check_roles_list(chain, roles, f"{where}.along", errs, star=False)

    # Two rules that ask the same question of the same roles about the same source are one rule: verdicts are
    # recorded per clause, so each requirement is a clause. Written as separate rules, one loss is reported once
    # per rule, and the number of issue rules depends on how finely the author happened to split the source.
    same: dict[str, list[str]] = {}
    for i, r in enumerate(rules):
        key = same_question_key(r)
        if key is not None:
            same.setdefault(key, []).append(ids[i])
    for group in same.values():
        if len(group) > 1:
            errs.append(
                f"rules {group} have the same template, the same unit and the same roles: merge them into one rule with one clause per requirement "
                "(a verdict is recorded per clause, so nothing is lost; separate rules would report one loss several times)"
            )

    sa = ans.get("set_aside")
    if not isinstance(sa, list):
        errs.append("rules: 'set_aside' must be a list")
        sa = []
    sseen: set[str] = set()
    for i, x in enumerate(sa):
        sid = x.get("segment") if isinstance(x, dict) else None
        if sid not in reg:
            errs.append(f"set_aside[{i}]: segment {sid!r} is not an authoritative segment of the packet")
            continue
        if sid in sseen:
            errs.append(f"set_aside[{i}]: segment {sid} set aside twice")
        sseen.add(sid)
        if x.get("reason") not in SET_ASIDE_REASONS:
            errs.append(f"set_aside[{i}] ({sid}): reason must be one of {list(SET_ASIDE_REASONS)}, got {x.get('reason')!r}")
        covered.add(sid)
    for sid in reg:
        if sid not in covered:
            errs.append(f"coverage: segment {sid} is neither in a rule nor set aside")
    return errs, warns, resolved


def apply_review(roles_ans: dict, rules_ans: dict, review: dict, reg: dict) -> tuple[dict, dict, list[str]]:
    errs = []
    if review.get("schema") != REVIEW_SCHEMA:
        errs.append(f"review: schema must be {REVIEW_SCHEMA!r}, got {review.get('schema')!r}")
    errs += unknown_keys(review, REVIEW_TOP, "review")
    roles2, rules2 = copy.deepcopy(roles_ans), copy.deepcopy(rules_ans)
    rows = {r["agent_id"]: r for r in roles2.get("agents", [])}
    def changes(key: str) -> list[tuple[int, dict]]:
        vals = review.get(key) or []
        if not isinstance(vals, list):
            errs.append(f"review.{key}: must be a list")
            return []
        for i, ch in enumerate(vals):
            if not isinstance(ch, dict):
                errs.append(f"review.{key}[{i}]: must be an object")
        return [(i, ch) for i, ch in enumerate(vals) if isinstance(ch, dict)]

    for i, ch in changes("role_changes"):
        a = ch.get("agent_id")
        if a not in rows:
            errs.append(f"review.role_changes[{i}]: unknown agent {a!r}")
            continue
        if not ch.get("reason"):
            errs.append(f"review.role_changes[{i}]: reason required")
        bad = set(ch) - {"agent_id", "reason", "role", "parent_agent_id", "spawned_by_operation", "evidence", "rationale"}
        if bad:
            errs.append(f"review.role_changes[{i}]: unknown keys {sorted(bad)}")
        for k in ("role", "parent_agent_id", "spawned_by_operation", "evidence", "rationale"):
            if k in ch:
                rows[a][k] = ch[k]
    ids = assign_ids(rules2.get("rules", []), reg)
    by_id = dict(zip(ids, range(len(ids))))
    drop, replace, adds = set(), {}, []
    dropped_with_reason: list[tuple[int, dict]] = []
    for i, ch in changes("rule_changes"):
        act, rid = ch.get("action"), ch.get("rule_id")
        if not ch.get("reason"):
            errs.append(f"review.rule_changes[{i}]: reason required")
        if act in ("drop", "replace") and rid not in by_id:
            errs.append(f"review.rule_changes[{i}]: rule id {rid!r} is not in draft")
            continue
        if act == "drop":
            drop.add(by_id[rid])
            if ch.get("set_aside_reason"):
                dropped_with_reason.append((by_id[rid], ch))
        elif act == "replace":
            replace[by_id[rid]] = ch.get("rule")
        elif act == "add":
            adds.append(ch.get("rule"))
        else:
            errs.append(f"review.rule_changes[{i}]: action must be drop, replace, or add")
    old_rules = rules2.get("rules", [])
    rules2["rules"] = [replace.get(j, r) for j, r in enumerate(old_rules) if j not in drop] + adds
    # A dropped rule's segments are set aside with the reviewer's reason, unless a rule that remains still covers them.
    # This includes its `also_segments`: otherwise the drop could leave one uncovered, and a review has no other way
    # to set a segment aside.
    still = {x for r in rules2["rules"] if isinstance(r, dict) for x in [r.get("segment"), *(r.get("also_segments") if isinstance(r.get("also_segments"), list) else [])]}
    for j, ch in dropped_with_reason:
        r = old_rules[j]
        for seg in [r.get("segment"), *(r.get("also_segments") if isinstance(r.get("also_segments"), list) else [])]:
            if seg not in still and not any(x.get("segment") == seg for x in rules2.get("set_aside") or []):
                rules2.setdefault("set_aside", []).append({"segment": seg, "reason": ch["set_aside_reason"], "note": f"review: {ch.get('reason')}"})
    return roles2, rules2, errs


def report(errs: list[str], warns: list[str], label: str) -> int:
    for w in warns:
        print(f"warning: {w}")
    for e in errs:
        print(f"ERROR: {e}")
    print(f"{label}: {len(errs)} errors, {len(warns)} warnings")
    return 1 if errs else 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("root", type=Path)
    ap.add_argument("kind", choices=["roles", "rules", "review"])
    ap.add_argument("answer", type=Path)
    ap.add_argument("--roles", type=Path)
    ap.add_argument("--rules", type=Path)
    args = ap.parse_args()

    trace = Trace(args.root)
    ans = load(args.answer)
    if args.kind == "roles":
        errs, warns = check_roles(trace, ans)
        return report(errs, warns, "roles")
    reg = packet_registry(args.root)
    if not args.roles:
        print("ERROR: --roles is required")
        return 1
    roles = load(args.roles)
    if args.kind == "rules":
        rerrs, _ = check_roles(trace, roles)
        if rerrs:
            print(f"ERROR: role table {args.roles} has {len(rerrs)} errors; fix it first")
            return 1
        errs, warns, _ = check_rules(trace, reg, roles, ans)
        return report(errs, warns, "rules")
    if not args.rules:
        print("ERROR: --rules is required for review")
        return 1
    roles2, rules2, errs = apply_review(roles, load(args.rules), ans, reg)
    e1, w1 = check_roles(trace, roles2)
    e2, w2, _ = check_rules(trace, reg, roles2, rules2)
    return report(errs + e1 + e2, w1 + w2, "review (merged)")


if __name__ == "__main__":
    raise SystemExit(main())
