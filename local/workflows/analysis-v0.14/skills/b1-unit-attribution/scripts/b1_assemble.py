#!/usr/bin/env python3
"""Assemble `output/unit_analysis.json` (`unit-analysis-v0.2`) from Stage B1 `work/decisions.json` (`analysis-v0.14`).

Usage:
  python3 workflows/analysis-v0.14/skills/b1-unit-attribution/scripts/b1_assemble.py <input_dir> <out_path> [--decisions work/decisions.json]
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))  # shared workflow scripts
from common import dump_json, load_json  # noqa: E402

KEY_RE = re.compile(r"[^A-Za-z0-9._:/-]+")

DEV_KEYS = {
    "You are Codex, a coding agent": ("codex-base-instructions", "Codex base instructions"),
    "<permissions instructions>": ("sandbox-permission-instructions", "Sandbox and approval permissions"),
    "You are `/root`, the primary agent": ("root-team-role-instructions", "Root team-coordination role"),
    "You are an agent in a team of agents": ("subagent-team-role-instructions", "Sub-agent team role"),
}
INSTRUCTION_KEY_PREFIX = {"developer_instruction": "dev-instr", "system_instruction": "system-instr", "runtime_context": "runtime-instr"}


def safe_key(value: str) -> str:
    key = KEY_RE.sub("-", value).strip("-._:/") or "unit"
    if not key[0].isalnum():
        key = "u" + key
    return key[:200]


def operation_order(normalized: dict) -> dict[str, int]:
    ops = normalized.get("operations", normalized)
    return {op["operation_id"]: index for index, op in enumerate(ops)}


def first_output(source: dict) -> dict:
    outs = [o for o in source["occurrences"] if o["location"] == "output"]
    return outs[0] if outs else source["occurrences"][0]


def coarse_realizations(inventory: dict) -> list[dict]:
    sources = inventory["sources"]
    by_id = {s["source_id"]: s for s in sources}
    realizations: list[dict] = []
    namespace_children: dict[str, list[str]] = defaultdict(list)
    namespace_of_child: dict[str, str] = {}
    ns_sources = [s for s in sources if (s["occurrences"][0]["field_path"] or "") == "$::namespace_context"]
    for ns in ns_sources:
        content_ids = {o["content_id"] for o in ns["occurrences"]}
        for s in sources:
            fp = s["occurrences"][0]["field_path"] or ""
            if fp.startswith("$.tools[") and any(o["content_id"] in content_ids for o in s["occurrences"]):
                namespace_children[ns["source_id"]].append(s["source_id"])
                namespace_of_child[s["source_id"]] = ns["source_id"]
    for ns_id, kids in namespace_children.items():
        kids.sort(key=lambda sid: int(re.search(r"\$\.tools\[(\d+)\]", by_id[sid]["occurrences"][0]["field_path"]).group(1)))

    for s in sources:
        sid, text = s["source_id"], s["text"]
        if not text.strip() or sid in namespace_of_child:
            continue
        occ = first_output(s)
        carrier = occ["carrier"]["type"]
        fp = occ["field_path"] or ""
        base = dict(source_id=sid, spans=[(0, len(text))], version="v1", origin="coarse")
        if carrier == "tool_definition" and fp == "$::namespace_context":
            name = json.loads(text).get("name") or sid
            parts = [(sid, 0, len(text))] + [(k, 0, len(by_id[k]["text"])) for k in namespace_children[sid]]
            realizations.append(dict(base, parts=parts, key=f"tool-namespace:{safe_key(name)}", label="tool", tool_name=safe_key(name), title=f"{name} tool namespace"))
            continue
        if carrier == "tool_definition":
            j = json.loads(text)
            name = j.get("name") or j.get("type") or sid
            realizations.append(dict(base, key=f"tool:{safe_key(name)}", label="tool", tool_name=safe_key(name), title=f"{name} tool definition"))
            continue
        if carrier in INSTRUCTION_KEY_PREFIX:
            # Harness instructions: Codex developer messages, a system prompt, or harness text placed in the call
            # (HyperAgent's per-role answer format). Stage B1 packets treat all three as role instructions.
            matched = next((v for prefix, v in DEV_KEYS.items() if text.startswith(prefix)), None) if carrier == "developer_instruction" else None
            if matched:
                key, title = matched
            else:
                first_ln = next((ln.strip() for ln in text.splitlines() if ln.strip()), "Developer instruction")
                key, title = f"{INSTRUCTION_KEY_PREFIX[carrier]}:{sid}:{safe_key(first_ln[:48])}", first_ln[:120]
            realizations.append(dict(base, key=key, label="instruction", tool_name=None, title=title))
            continue
        op = occ["operation_id"]
        name = occ["source"]["name"]
        if carrier == "tool_result":
            label, key, title = "memory", f"tool-result:{op}:{safe_key(name)}", f"{name} ({op})"
        elif carrier in {"tool_request", "conversation_message"}:
            label, key, title = "memory", f"patch-request:{op}:{safe_key(name)}", f"{name} ({op})"
        elif carrier == "user_message":
            if text.startswith("<environment_context>"):
                label, key, title = "state", f"environment-context:{op}", "Environment context"
            else:
                label, key, title = "goal", f"user-message:{op}", f"User message ({op})"
        elif carrier == "agent_message":
            label, key, title = "memory", f"delivered-message:{op}", f"Delivered message ({op})"
        else:
            label, key, title = "memory", f"model-output:{op}:{safe_key(name)}", f"{name} ({op})"
        realizations.append(dict(base, key=key, label=label, tool_name=None, title=title))
    return realizations


def apply_decisions(realizations: list[dict], decisions: dict) -> list[dict]:
    replaced = {d["source_id"] for d in decisions["realizations"]}
    kept = [r for r in realizations if r["source_id"] not in replaced]
    return kept + [dict(r, origin=r.get("origin", "decision")) for r in decisions["realizations"]]


def realization_parts(r: dict) -> list[tuple[str, int, int]]:
    if "parts" in r:
        return [tuple(p) for p in r["parts"]]
    return [(r["source_id"], s, e) for s, e in r["spans"]]


def occurrence_groups(r: dict, by_id: dict) -> list[list[dict]]:
    parts = realization_parts(r)
    first_sid = parts[0][0]
    groups = []
    for occ in by_id[first_sid]["occurrences"]:
        group = []
        for sid, _s, _e in parts:
            if sid == first_sid:
                group.append(occ)
                continue
            match = [
                o for o in by_id[sid]["occurrences"]
                if o["operation_id"] == occ["operation_id"]
                and o["location"] == occ["location"]
                and o["agent_id"] == occ["agent_id"]
                and o["scope_id"] == occ["scope_id"]
                and o["content_id"] == occ["content_id"]
            ]
            if len(match) != 1:
                raise ValueError(f"cannot co-locate part {sid} with {occ['occurrence_id']}")
            group.append(match[0])
        groups.append(group)
    return groups


def resolve_conflicts(realizations: list[dict], by_id: dict) -> tuple[list[dict], list[str]]:
    versions_by_key: dict[str, list[str]] = defaultdict(list)
    for r in realizations:
        if r["version"] not in versions_by_key[r["key"]]:
            versions_by_key[r["key"]].append(r["version"])
    for k, v in versions_by_key.items():  # v1, v2, ... are numbered in time order; the list order above is not
        v.sort(key=lambda x: (int(x[1:]) if x[1:].isdigit() else 10**9, x))
    multi = {k for k, v in versions_by_key.items() if len(v) > 1}
    if not multi:
        return realizations, []
    present: dict[tuple, dict[str, set[str]]] = defaultdict(lambda: defaultdict(set))
    for r in realizations:
        if r["key"] in multi:
            for g in occurrence_groups(r, by_id):
                o = g[0]
                present[(o["operation_id"], o["location"], o["agent_id"], o["scope_id"])][r["key"]].add(r["version"])
    out, notes = [], []
    for r in realizations:
        if r["key"] not in multi:
            out.append(r)
            continue
        rank = versions_by_key[r["key"]].index(r["version"])
        superseded = set()
        for g in occurrence_groups(r, by_id):
            o = g[0]
            boundary = (o["operation_id"], o["location"], o["agent_id"], o["scope_id"])
            newer = [v for v in present[boundary][r["key"]] if versions_by_key[r["key"]].index(v) > rank]
            if newer:
                superseded.add(o["occurrence_id"])
        if not superseded:
            out.append(r)
            continue
        out.append(dict(r, exclude_occurrences=superseded))
        out.append(
            dict(
                r,
                key=f"{r['key']}.{r['version']}.history",
                version="v1",
                label="memory",
                global_key=None,
                title=f"Superseded: {r['title']}",
                only_occurrences=superseded,
                rationale=f"Historical copy of {r['key']} {r['version']} retained after a newer version entered the same context.",
            )
        )
        notes.append(f"{r['key']} {r['version']}: {len(superseded)} occurrences rebound to history identity")
    return out, notes


def build(inventory: dict, realizations: list[dict], limitations: list[str]) -> dict:
    by_id = {s["source_id"]: s for s in inventory["sources"]}
    realizations, notes = resolve_conflicts(realizations, by_id)
    units: dict[str, dict] = {}
    bindings: list[dict] = []
    for r in realizations:
        key = r["key"]
        unit = units.setdefault(
            key,
            dict(
                semantic_key=key,
                label=r["label"],
                title=r["title"][:200],
                tool_name=r.get("tool_name"),
                identity_rationale=r.get("identity_rationale") or f"{r['title']}: one information object as authored in the v0.14 analysis.",
                versions=[],
            ),
        )
        if unit["label"] != r["label"]:
            raise ValueError(f"label conflict for {key}: {unit['label']} vs {r['label']}")
        version = next((v for v in unit["versions"] if v["version_id"] == r["version"]), None)
        if version is None:
            version = dict(
                version_id=r["version"],
                global_semantic_key=r.get("global_key") or f"{key}.{r['version']}",
                rationale=r.get("version_rationale") or "Single semantic version of this information object.",
                variants=[],
            )
            unit["versions"].append(version)
        parts = realization_parts(r)
        part_objs = [dict(source_id=sid, start=s, end=e) for sid, s, e in parts]
        variant = next((v for v in version["variants"] if v["parts"] == part_objs), None)
        if variant is None:
            variant = dict(
                variant_id=f"var{len(version['variants']) + 1}",
                parts=part_objs,
                rationale=r.get("rationale") or "Exact source realization of this information object.",
            )
            version["variants"].append(variant)
        groups_by_scope: dict[tuple[str, str | None], list[list[str]]] = defaultdict(list)
        for g in occurrence_groups(r, by_id):
            oid = g[0]["occurrence_id"]
            if "exclude_occurrences" in r and oid in r["exclude_occurrences"]:
                continue
            if "only_occurrences" in r and oid not in r["only_occurrences"]:
                continue
            groups_by_scope[(g[0]["agent_id"], g[0]["scope_id"])].append([o["occurrence_id"] for o in g])
        for (agent, scope), groups in sorted(groups_by_scope.items(), key=lambda x: (x[0][0], str(x[0][1]))):
            bindings.append(
                dict(
                    semantic_key=key,
                    version_id=r["version"],
                    variant_id=variant["variant_id"],
                    agent_id=agent,
                    scope_id=scope,
                    occurrence_groups=groups,
                    rationale=r.get("binding_rationale") or f"{agent} observed this exact realization at these occurrences.",
                    reuse_rationale=r.get("reuse_rationale"),
                )
            )
    bound = {(b["semantic_key"], b["version_id"], b["variant_id"]) for b in bindings}
    for unit in list(units.values()):
        for version in unit["versions"]:
            version["variants"] = [v for v in version["variants"] if (unit["semantic_key"], version["version_id"], v["variant_id"]) in bound]
        unit["versions"] = [v for v in unit["versions"] if v["variants"]]
        if not unit["versions"]:
            del units[unit["semantic_key"]]
    return dict(
        schema_version="unit-analysis-v0.2",
        run_id=inventory["run_id"],
        source_fingerprint=inventory["source_fingerprint"],
        inventory_fingerprint=inventory["inventory_fingerprint"],
        units=list(units.values()),
        bindings=bindings,
        limitations=limitations + notes,
    )


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("input_dir", type=Path)
    ap.add_argument("out", type=Path)
    ap.add_argument("--decisions", type=Path)
    args = ap.parse_args()

    inventory = load_json(args.input_dir / "source_inventory.json")
    realizations = coarse_realizations(inventory)
    limitations = [
        "v0.14 analysis: sources without authored decisions keep one coarse unit per decoded body; tool namespaces are grouped into one Tool unit.",
    ]
    if args.decisions:
        decisions = load_json(args.decisions)
        realizations = apply_decisions(realizations, decisions)
        limitations += decisions.get("limitations", [])
    analysis = build(inventory, realizations, limitations)
    dump_json(args.out, analysis, indent=1)
    print(f"units={len(analysis['units'])} bindings={len(analysis['bindings'])} -> {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
