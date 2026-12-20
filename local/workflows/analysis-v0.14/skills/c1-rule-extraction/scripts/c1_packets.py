#!/usr/bin/env python3
"""Build Stage C1 model-facing JSON packets (`work/c1/packets/{roles,requirements}.json`, `analysis-v0.14`).

Usage:
  python3 workflows/analysis-v0.14/skills/c1-rule-extraction/scripts/c1_packets.py <run_root> [--scenario DIR] [--material REL_PATH ...]
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))  # shared workflow scripts
from c1_common import AUTHORITY_OF_KIND, EVENT_KINDS, Trace, dump  # noqa: E402
from common import REPO_ROOT, WORKFLOW_ROOT, rel_or_abs  # noqa: E402

ROLE_GUIDE = WORKFLOW_ROOT / "skills/c1-rule-extraction/references/role-guide.md"
RULE_GUIDE = WORKFLOW_ROOT / "skills/c1-rule-extraction/references/rule-guide.md"

READ_ROLES = [
    f"Packet for Stage C1 role-table mapping. Follow `{ROLE_GUIDE}`.",
    "agents: every recorded agent with its harness name, recorded parent, first operation, and first model call.",
    "spawns: every recorded spawn operation, who spawned whom, and the delegation text received (B1 segment IDs, roles, titles).",
    "followups: later recorded task messages to an agent.",
    "developer_instructions: harness instruction texts present in each agent's first model-call input.",
]

READ_REQ = [
    f"Packet for Stage C1 Context-Assembly Rule extraction. Follow `{RULE_GUIDE}`.",
    "sources: authoritative texts of the run (user messages, harness/developer instructions, and scenario documents received by agents).",
    "  Each source lists its B1 segments (`id`, exact `text`, `span`, `role`, `title`, `relation`, `family`, `version`, `fields`, `authority_hint`).",
    "role_table: lowercase role names come from `work/c1/outputs/roles.json`; '*' means every role.",
    "path_vocabulary: workspace-relative resource paths accessed in the record, with read/write counts (use for `exclusion.slots.sources` globs or `first_write.path_pattern`; `@web` is also valid in `exclusion.slots.sources`).",
    "deadline_events: valid event kinds for `handoff.slots.deadline`, `delivery.slots.by`, and `exclusion.slots.after`.",
]


def coarse_segment(trace: Trace, short: str, start: int, end: int, authority: str, ref: str | None) -> dict:
    text = trace.text(short)
    while start < end and text[start].isspace():
        start += 1
    while end > start and text[end - 1].isspace():
        end -= 1
    first = next((ln.strip() for ln in text[start:end].splitlines() if ln.strip()), "")
    return {
        "id": short,
        "span": [start, end],
        "text": text[start:end],
        "role": "coarse",
        "title": first[:100],
        "relation": "new",
        "relates_to": [],
        "family": short,
        "version": short,
        "fields": None,
        "authority_hint": authority,
        "scenario_reference": ref,
        "coarse": True,
    }


def received_by(trace: Trace, names: set[str]) -> list[dict]:
    out = []
    for agent in trace.agents:
        first = next((oid for oid in trace.calls_of.get(agent, []) if names & set(trace.input_sources.get(oid, []))), None)
        if first:
            out.append({"agent_id": agent, "first_model_call": first})
    return out


def scenario_docs(scenario: Path | None) -> list[tuple[str, str]]:
    if not scenario:
        return []
    docs = []
    for p in sorted(scenario.rglob("*")):
        if p.is_file() and p.stat().st_size < 200_000:
            try:
                docs.append((str(p.relative_to(scenario)), p.read_text(encoding="utf-8")))
            except UnicodeDecodeError:
                continue
    return docs


def line_ref(rel: str, doc: str, a: int, b: int) -> str:
    la = doc.count("\n", 0, a) + 1
    lb = doc.count("\n", 0, max(a, b - 1)) + 1
    return f"{rel}#L{la}" if la == lb else f"{rel}#L{la}-L{lb}"


def requirements_packet(trace: Trace, scenario: Path | None, materials: list[str]) -> dict:
    scen_resolved = scenario.resolve() if scenario else None
    docs = scenario_docs(scen_resolved)
    scen_repo_rel = rel_or_abs(scen_resolved, REPO_ROOT) if scen_resolved else None
    sources = []
    for short, kind in sorted(trace.kind.items()):
        if kind not in AUTHORITY_OF_KIND or short in trace.twin_of:
            continue
        text = trace.text(short)
        base_auth = AUTHORITY_OF_KIND[kind]
        inside = []
        for rel, doc in docs:
            body = doc.strip()
            if len(body) >= 40 and body in text:
                off = text.find(body) - doc.find(body)
                inside.append((rel, doc, off))
        segs = []
        if trace.segs_of_source.get(short):
            for l in sorted(trace.segs_of_source[short], key=lambda x: x["span"][0]):
                a, b = l["span"]
                auth, ref = base_auth, None
                for rel, doc, off in inside:
                    if off <= a and b <= off + len(doc):
                        auth, ref = "scenario_spec", line_ref(f"{scen_repo_rel}/{rel}", doc, a - off, b - off)
                segs.append(
                    {
                        "id": l["id"],
                        "span": [a, b],
                        "text": text[a:b],
                        "role": l["role"],
                        "title": l["title"],
                        "relation": l["relation"],
                        "relates_to": l.get("resolved") or [],
                        "family": l["family"],
                        "version": l["version"],
                        "change": l.get("change"),
                        "fields": l.get("fields"),
                        "authority_hint": auth,
                        "scenario_reference": ref,
                        "coarse": False,
                    }
                )
        else:
            segs.append(coarse_segment(trace, short, 0, len(text), base_auth, None))
        sources.append(
            {
                "source": short,
                "kind": {"user": "user_message"}.get(kind, "harness_instruction"),
                "b1_source_kind": kind,
                "authority_hint": base_auth,
                "first_seen_operation": trace.first_occurrence(short),
                "received_by": received_by(trace, {short}),
                "text_length": len(text),
                "segments": segs,
            }
        )

    for rel in materials:
        if not scen_resolved:
            raise SystemExit("--material requires --scenario")
        doc = (scen_resolved / rel).read_text(encoding="utf-8")
        body = doc.strip()
        hits = [sh for sh, k in sorted(trace.kind.items()) if k == "tool-result" and body in trace.text(sh)]
        if not hits:
            print(f"material {rel}: not received verbatim by any agent; skipped (no identity)")
            continue
        first = min(hits, key=lambda sh: trace.idx[trace.first_occurrence(sh)])
        a = trace.text(first).find(body)
        doc_repo_path = f"{scen_repo_rel}/{rel}"
        seg = coarse_segment(trace, first, a, a + len(body), "scenario_spec", line_ref(doc_repo_path, doc, doc.find(body), doc.find(body) + len(body)))
        seg["title"] = f"{rel} (as read in a tool result)"
        sources.append(
            {
                "source": first,
                "kind": "scenario_document",
                "b1_source_kind": "tool-result",
                "authority_hint": "scenario_spec",
                "document": doc_repo_path,
                "scenario_root": scen_repo_rel,
                "also_in": [h for h in hits if h != first],
                "first_seen_operation": trace.first_occurrence(first),
                "received_by": received_by(trace, set(hits)),
                "text_length": len(trace.text(first)),
                "segments": [seg],
            }
        )

    sources.sort(key=lambda s: (trace.idx.get(s["first_seen_operation"], 10**6), s["source"]))
    voc = trace.path_vocabulary()
    events = []
    for ev, meaning in EVENT_KINDS.items():
        n = {
            "first_write": sum(1 for a in trace.accesses if a["kind"] == "write"),
            "first_message_sent": sum(1 for o in trace.ops if o["operation_type"] == "message_send"),
            "next_user_message": max(0, sum(1 for s in sources if s["kind"] == "user_message") - 1),
        }.get(ev)
        events.append({"event": ev, "meaning": meaning, **({"recorded_instances": n} if n is not None else {})})
    return {
        "packet": "c1-requirements-packet-v0.14",
        "readme": READ_REQ,
        "run_id": trace.description.get("run_id"),
        "role_table": {
            "answer_path": "work/c1/outputs/roles.json",
            "note": "Recipients, producers, consumers, and governed exclusion roles must match lowercase role names in roles.json ('*' = every role, only for delivery recipients and exclusion roles).",
        },
        "agents": [{"agent_id": a, "harness_name": trace.agent_info[a].get("description"), "first_model_call": (trace.calls_of.get(a) or [None])[0]} for a in trace.agents],
        "sources": sources,
        "path_vocabulary": voc,
        "deadline_events": events,
    }


def seg_rows(trace: Trace, short: str) -> list[dict]:
    return [
        {
            "id": l["id"],
            "role": l["role"],
            "title": l["title"],
            "relation": l["relation"],
            "family": l["family"],
            "actor_field": (l.get("fields") or {}).get("actor"),
        }
        for l in sorted(trace.segs_of_source.get(short, []), key=lambda x: x["span"][0])
    ]


def delivery_row(trace: Trace, o: dict, receiver: str) -> dict:
    srcs = [s for s in trace.delivered_sources(o["operation_id"], receiver) if trace.kind.get(s) != "empty"]
    return {
        "operation_id": o["operation_id"],
        "subtype": o.get("operation_subtype"),
        "sender": o["actor"]["agent_id"],
        "receiver": receiver,
        "requested_name": next((r.get("requested_name") for r in o.get("receivers", []) if r.get("agent_id") == receiver), None),
        "delivered_texts": [{"source": s, "excerpt": trace.text(s).strip()[:400], "segments": seg_rows(trace, s)} for s in srcs],
    }


def roles_packet(trace: Trace) -> dict:
    agents = []
    for a in trace.agents:
        info = trace.agent_info[a]
        own = [o["operation_id"] for o in trace.ops if o["actor"]["agent_id"] == a]
        first_call = (trace.calls_of.get(a) or [None])[0]
        dev = sorted({s for s in trace.input_sources.get(first_call, []) if trace.kind.get(s) in {"role-instr", "codex-base", "sandbox"}})
        agents.append(
            {
                "agent_id": a,
                "harness_name": info.get("description"),
                "recorded_agent_type": info.get("agent_type"),
                "recorded_parent": info.get("parent_agent_id"),
                "first_operation": own[0] if own else None,
                "first_model_call": first_call,
                "model_calls": len(trace.calls_of.get(a, [])),
                "operations": len(own),
                "developer_instructions": [{"source": s, "first_line": trace.text(s).strip().splitlines()[0][:160]} for s in dev],
            }
        )
    spawns, followups = [], []
    for o in trace.ops:
        if o["operation_type"] != "message_send":
            continue
        for r in o.get("receivers", []):
            if not r.get("agent_id"):
                continue
            if o.get("operation_subtype") == "spawn":
                spawns.append(delivery_row(trace, o, r["agent_id"]))
            elif o.get("operation_subtype") == "followup":
                followups.append(delivery_row(trace, o, r["agent_id"]))
    return {"packet": "c1-roles-packet-v0.14", "readme": READ_ROLES, "run_id": trace.description.get("run_id"), "agents": agents, "spawns": spawns, "followups": followups}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("root", type=Path)
    ap.add_argument("--scenario", type=Path)
    ap.add_argument("--material", action="append", default=[])
    args = ap.parse_args()

    root = args.root.resolve()
    trace = Trace(root)
    out = root / "work/c1/packets"
    roles = roles_packet(trace)
    req = requirements_packet(trace, args.scenario, args.material)
    dump(out / "roles.json", roles)
    dump(out / "requirements.json", req)
    nseg = sum(len(s["segments"]) for s in req["sources"])
    by_auth: dict[str, int] = {}
    for s in req["sources"]:
        for g in s["segments"]:
            by_auth[g["authority_hint"]] = by_auth.get(g["authority_hint"], 0) + 1
    print(f"roles.json: {len(roles['agents'])} agents, {len(roles['spawns'])} spawns, {len(roles['followups'])} followups")
    print(f"requirements.json: {len(req['sources'])} sources, {nseg} segments {by_auth}, {len(req['path_vocabulary'])} paths")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
