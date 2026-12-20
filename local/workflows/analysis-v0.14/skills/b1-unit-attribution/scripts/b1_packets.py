#!/usr/bin/env python3
"""Build Stage B1 attribution task packets (`analysis-v0.14`, trace- and model-agnostic).

Usage:
  python3 workflows/analysis-v0.14/skills/b1-unit-attribution/scripts/b1_packets.py <run_root> [--batch-kb 120] [--batches-json FILE] [--sample-seed 9]

Outputs under `<run_root>/work/packets/`:
  index.json            unit/atom registry mapping short IDs (`S000`...) to exact source spans
  anchors.md            user-authored texts for the anchor pass (`--anchors`)
  batch-<name>.md       dynamically balanced per-agent timelines (`--batch <name>`)
  sample.md             seeded 20% blind-sample packet (generated once `work/outputs/anchors.json` exists)
"""
from __future__ import annotations

import argparse
import json
import random
import re
import sys
from bisect import bisect_left
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))  # shared workflow scripts
from common import TAG, WORKFLOW_ROOT, agent_sort_key, dump_json, hide_tag_ids, load_json, pack_agent_batches  # noqa: E402

SENT = re.compile(r"(?<=[.!?;:])\s+(?=\S)")
HARNESS_HIDDEN = {"codex-base", "sandbox", "tooldef"}
LONG_LINE = 400
GUIDE_PATH = WORKFLOW_ROOT / "skills/b1-unit-attribution/references/attribution-guide.md"


def atomize(text: str, strip: bool = True) -> list[tuple[int, int]]:
    spans: list[tuple[int, int]] = []
    for m in re.finditer(r"[^\n]+", text):
        s, e = m.start(), m.end()
        if not text[s:e].strip():
            continue
        if e - s > LONG_LINE:
            cuts = [s] + [s + x.end() for x in SENT.finditer(text[s:e])] + [e]
            pieces = [(a, b) for a, b in zip(cuts, cuts[1:]) if text[a:b].strip()]
        else:
            pieces = [(s, e)]
        for a, b in pieces:
            while a < b and text[a].isspace():
                a += 1
            while b > a and text[b - 1].isspace():
                b -= 1
            spans.append((a, b))
    merged: list[tuple[int, int]] = []
    carry: int | None = None
    for a, b in spans:
        visible = (TAG.sub("", text[a:b]) if strip else text[a:b]).strip()
        if not visible:
            carry = a if carry is None else carry
            continue
        merged.append((carry if carry is not None else a, b))
        carry = None
    if carry is not None and merged:
        merged[-1] = (merged[-1][0], spans[-1][1])
    return merged


def input_author(s: dict, ops: list[dict], op_index: dict[str, int]) -> tuple[str, str] | None:
    """`(agent, model call)` that wrote a text the trace records only as input, else None.

    Some harnesses (HyperAgent) never record a model's answer as an output occurrence: the text appears only where a
    later call reads it, with `source.type == "agent"` and the writer in `source.agent_id`. The text was written by that
    agent's last model call before its first occurrence (later stages take a text's author from the actor of this
    operation). A text with any output occurrence keeps that occurrence as its authoring point, so Codex traces are
    unaffected, and a text whose writer made no model call before it is left unattributed.
    """
    if any(o["location"] == "output" for o in s["occurrences"]):
        return None
    occs = sorted(s["occurrences"], key=lambda o: op_index[o["operation_id"]])
    agent = next((o["source"]["agent_id"] for o in occs if o["source"].get("type") == "agent" and o["source"].get("agent_id")), None)
    if agent is None:
        return None
    first = op_index[occs[0]["operation_id"]]
    calls = [op["operation_id"] for op in ops[:first] if op["operation_type"] == "model_call" and op["actor"].get("agent_id") == agent]
    return (agent, calls[-1]) if calls else None


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("root", type=Path)
    ap.add_argument("--batch-kb", type=int, default=120)
    ap.add_argument("--batches-json", type=Path, help="Optional JSON mapping `{batch_name: [agent_ids]}`.")
    ap.add_argument("--sample-seed", type=int, default=9)
    ap.add_argument("--sample-share", type=float, default=0.2)
    args = ap.parse_args()

    root = args.root.resolve()
    (root / "work/packets").mkdir(parents=True, exist_ok=True)
    inv = load_json(root / "input/source_inventory.json")
    norm = load_json(root / "input/operations.provenance.json")
    ops = norm["operations"]
    op_index = {o["operation_id"]: i for i, o in enumerate(ops)}
    sources = inv["sources"]
    by_id = {s["source_id"]: s for s in sources}

    def carrier(s: dict) -> str:
        return s["occurrences"][0]["carrier"]["type"]

    authored_in_input = {s["source_id"]: input_author(s, ops, op_index) for s in sources}

    def producer(s: dict) -> tuple[str | None, str | None]:
        outs = [o for o in s["occurrences"] if o["location"] == "output"]
        if outs:
            return outs[0]["agent_id"], outs[0]["operation_id"]
        return authored_in_input[s["source_id"]] or (None, None)

    followup_calls: dict[str, str] = {}
    for s in sources:
        if carrier(s) != "assistant_message":
            continue
        try:
            j = json.loads(s["text"])
        except Exception:  # noqa: BLE001
            continue
        call_args = j.get("arguments") if isinstance(j, dict) else None
        if isinstance(call_args, dict) and isinstance(call_args.get("message"), str):
            followup_calls[call_args["message"]] = s["source_id"]

    kind: dict[str, str] = {}
    for s in sources:
        c, t = carrier(s), s["text"]
        if not t.strip():
            kind[s["source_id"]] = "empty"
        elif c == "tool_definition":
            kind[s["source_id"]] = "tooldef"
        elif authored_in_input[s["source_id"]]:
            # Text an agent wrote that the trace records only where it was read (HyperAgent records no model output
            # as an output occurrence). Its author segments it like a Codex model output.
            kind[s["source_id"]] = "call" if t.lstrip().startswith("{") else "prose"
        elif c == "runtime_context":
            # Harness text placed in a model call, such as HyperAgent's per-role answer format with worked examples:
            # it tells the agent how to work, like a role instruction.
            kind[s["source_id"]] = "role-instr"
        elif c in {"developer_instruction", "system_instruction"}:
            kind[s["source_id"]] = (
                "codex-base" if t.startswith("You are Codex")
                else "sandbox" if t.startswith("<permissions")
                else "role-instr"
            )
        elif c == "user_message":
            kind[s["source_id"]] = "env" if t.startswith("<environment_context>") else "user"
        elif c == "agent_message" and t.startswith('{"parts"'):
            kind[s["source_id"]] = "wrapper"
        elif c == "agent_message":
            kind[s["source_id"]] = "delegation"
        elif c == "assistant_message" and not t.lstrip().startswith("{"):
            kind[s["source_id"]] = "prose"
        elif c == "assistant_message" and s["source_id"] in followup_calls.values():
            kind[s["source_id"]] = "delegation-call"
        elif c == "assistant_message":
            kind[s["source_id"]] = "call"
        elif c == "tool_result":
            kind[s["source_id"]] = "tool-result"
        else:
            kind[s["source_id"]] = "patch"

    short = {s["source_id"]: f"S{i:03d}" for i, s in enumerate(sources)}
    index: dict = {"units": {}, "batches": {}, "followup_calls": {}, "twins": {}, "sample_targets": []}
    for s in sources:
        sid = s["source_id"]
        entry: dict = {"source_id": sid, "kind": kind[sid], "carrier": carrier(s), "producer": producer(s)}
        if kind[sid] in {"prose", "delegation", "user"}:
            entry["atoms"] = atomize(s["text"], strip=kind[sid] != "user")
        if authored_in_input[sid]:
            # `[agent, model call]` that wrote a text the trace records only as later input (no output occurrence).
            # Stage B2 takes it as the text's producing call, and Stage C2 as a text that agent authored. Absent on
            # every text that has an output occurrence, so Codex indexes are unchanged.
            entry["written_at"] = list(authored_in_input[sid])
        index["units"][short[sid]] = entry

    texts = {s["text"]: s["source_id"] for s in sources}
    for s in sources:
        if kind[s["source_id"]] == "wrapper":
            try:
                decoded = json.loads(s["text"])["parts"][0]["text"]
            except Exception:  # noqa: BLE001
                decoded = None
            if decoded and decoded in texts:
                index["twins"][short[s["source_id"]]] = short[texts[decoded]]
    for msg, call_sid in followup_calls.items():
        dec = next((s for s in sources if s["text"] == msg and carrier(s) == "agent_message"), None)
        if dec:
            index["followup_calls"][short[dec["source_id"]]] = short[call_sid]
            index["twins"][short[call_sid]] = short[dec["source_id"]]

    def sender(sid: str) -> list:
        """Who wrote a text. A delegation message is recorded as output where its recipient first holds it, so its
        author is the producer of the call that sent it."""
        call = index["followup_calls"].get(short[sid])
        return list(index["units"][call or short[sid]]["producer"])

    def render_atoms(sid: str) -> str:
        s = by_id[sid]
        raw = kind[sid] == "user"
        lines = []
        # Hide tag IDs on the whole text first: an atom may begin or end inside a tag.
        shown, idx = (s["text"], None) if raw else hide_tag_ids(s["text"])
        for n, (a, b) in enumerate(index["units"][short[sid]]["atoms"], 1):
            piece = shown[a:b] if raw else shown[bisect_left(idx, a) : bisect_left(idx, b)]
            lines.append(f"  [{n}] {piece.strip()}")
        return "\n".join(lines)

    def render_text(sid: str, limit: int | None = None) -> str:
        vis = by_id[sid]["text"] if kind[sid] == "user" else hide_tag_ids(by_id[sid]["text"])[0]
        vis = vis.strip()
        if limit and len(vis) > limit:
            return vis[:limit] + f"\n  ...[truncated; {len(vis) - limit} more characters not shown]"
        return vis

    user_sids = [s["source_id"] for s in sources if kind[s["source_id"]] == "user"]
    anchors_lines = ["# Texts to segment: user-authored task messages\n"]
    for sid in user_sids:
        occ = min(by_id[sid]["occurrences"], key=lambda o: op_index[o["operation_id"]])
        anchors_lines.append(f"## {short[sid]} (first seen at {occ['operation_id']} by {occ['agent_id']}, {carrier(by_id[sid])})\n")
        anchors_lines.append(render_atoms(sid) + "\n")
    (root / "work/packets/anchors.md").write_text("\n".join(anchors_lines) + "\n", encoding="utf-8")

    anchor_segments: dict[str, list[tuple[str, str, str]]] = {}
    anchors_out = root / "work/outputs/anchors.json"
    if anchors_out.exists():
        for src in load_json(anchors_out)["sources"]:
            atoms = index["units"][src["target"]]["atoms"]
            text = by_id[index["units"][src["target"]]["source_id"]]["text"]
            anchor_segments[src["target"]] = [
                (seg["id"], seg["role"], text[atoms[seg["atoms"][0] - 1][0]:atoms[seg["atoms"][1] - 1][1]].strip())
                for seg in src["segments"]
            ]

    written_at: dict[tuple[str, str], list[str]] = {}
    for s in sources:
        if authored_in_input[s["source_id"]] and kind[s["source_id"]] == "prose":
            written_at.setdefault(authored_in_input[s["source_id"]], []).append(s["source_id"])

    def build_agent_timeline(agent: str) -> tuple[list[str], list[str], list[str]]:
        t_lines = [f"\n## Agent {agent} timeline\n"]
        targets: list[str] = []
        seen: set[str] = set()
        agent_ops = sorted(
            {o["operation_id"] for s in sources for o in s["occurrences"] if o["agent_id"] == agent}
            | {op["operation_id"] for op in ops if op["actor"].get("agent_id") == agent},
            key=lambda x: op_index[x],
        )
        for oid in agent_ops:
            op = ops[op_index[oid]]
            occ_here = [(s, o) for s in sources for o in s["occurrences"] if o["operation_id"] == oid and o["agent_id"] == agent]
            new_in = []
            for s, o in occ_here:
                sid = s["source_id"]
                if o["location"] != "input" or sid in seen or kind[sid] == "empty":
                    continue
                seen.add(sid)
                new_in.append(sid)
            outs = []
            for s, o in occ_here:
                sid = s["source_id"]
                if o["location"] == "output" and producer(s) == (agent, oid) and kind[sid] in {"prose", "delegation-call"}:
                    if sid not in outs:
                        outs.append(sid)
                    seen.add(sid)
            for sid in written_at.get((agent, oid), []):  # written here, recorded only where later calls read it
                if sid not in outs:
                    outs.append(sid)
                seen.add(sid)
            if op["actor"].get("agent_id") == agent:
                for s in sources:
                    sid = s["source_id"]
                    if (
                        kind[sid] == "delegation"
                        and short[sid] not in index["followup_calls"]
                        and producer(s)[1] == oid
                        and sid not in outs
                    ):
                        outs.append(sid)
                        seen.add(sid)
            for sid in list(outs):
                if kind[sid] == "delegation-call":
                    dec = next((k for k, v in index["followup_calls"].items() if v == short[sid]), None)
                    if dec:
                        outs[outs.index(sid)] = index["units"][dec]["source_id"]
                    else:  # a call with a `message` argument but no delivered copy has no atoms to attribute
                        outs.remove(sid)
            if not new_in and not outs:
                continue
            actor = op["actor"].get("agent_id")
            t_lines.append(f"\n### {oid} {op['operation_type']} (actor {actor})\n")
            hidden = [sid for sid in new_in if kind[sid] == "tooldef"]
            if hidden:
                t_lines.append(f"- CANDIDATES {short[hidden[0]]}..{short[hidden[-1]]} [{len(hidden)} tool definitions] (harness boilerplate; content omitted)")
            for sid in new_in:
                k = kind[sid]
                if k == "tooldef":
                    continue
                if k in HARNESS_HIDDEN:
                    t_lines.append(f"- CANDIDATE {short[sid]} [{k}] (harness boilerplate; content omitted)")
                elif short[sid] in anchor_segments:
                    body = "\n".join(f"  {i} [{r}] {t}" for i, r, t in anchor_segments[short[sid]])
                    t_lines.append(f"- CANDIDATE {short[sid]} [user message, segmented; cite segments by id]:\n{body}")
                elif k == "wrapper" and short[sid] in index["twins"]:
                    t_lines.append(f"- CANDIDATE {short[sid]} [JSON-wrapped copy of {index['twins'][short[sid]]}; cite that unit instead]")
                elif k in {"prose", "delegation", "user"}:
                    t_lines.append(f"- CANDIDATE {short[sid]} [{k}, {'sent' if k == 'delegation' else 'produced'} by {sender(sid)[0]}]:\n```\n{render_text(sid)}\n```")
                elif k == "tool-result":
                    t_lines.append(f"- CANDIDATE {short[sid]} [tool-result; ASSIGN ROLE] ({by_id[sid]['occurrences'][0]['source']['name']}):\n```\n{render_text(sid, 12000)}\n```")
                else:
                    t_lines.append(f"- CANDIDATE {short[sid]} [{k}]:\n```\n{render_text(sid, 12000)}\n```")
            for sid in outs:
                label = "delegation message sent by this agent" if short[sid] in index["followup_calls"] else "model output"
                t_lines.append(f"- TARGET {short[sid]} [{label}] (segment these atoms):\n{render_atoms(sid)}")
                targets.append(short[sid])
        tool_results = sorted({
            short[s["source_id"]] for s in sources
            if kind[s["source_id"]] == "tool-result"
            and any(o["agent_id"] == agent and o["location"] == "input" for o in s["occurrences"])
        })
        return t_lines, targets, tool_results

    all_agents = sorted(
        {o["agent_id"] for s in sources for o in s["occurrences"] if o.get("agent_id")},
        key=agent_sort_key,
    )
    rendered_per_agent = {a: build_agent_timeline(a) for a in all_agents}
    if args.batches_json:
        batches = load_json(args.batches_json)
    else:
        weights = [(a, len("\n".join(rendered_per_agent[a][0]).encode("utf-8"))) for a in all_agents]
        batches = pack_agent_batches(weights, target_bytes=args.batch_kb * 1000)

    for old_pkt in (root / "work/packets").glob("batch-*.md"):
        old_pkt.unlink()

    for batch, agents in batches.items():
        targets: list[str] = []
        tool_results: set[str] = set()
        lines = [
            f"# Batch {batch}: agents {', '.join(agents)}\n",
            "Each agent's timeline is printed whole, one agent after another, so the order of the sections is not the order of events. "
            "Operation IDs (`O<n>`) are numbered in run order: compare them to tell which text came first across agents.\n",
        ]
        for agent in agents:
            a_lines, a_targets, a_tools = rendered_per_agent[agent]
            lines.extend(a_lines)
            targets.extend(a_targets)
            tool_results.update(a_tools)
        index["batches"][batch] = {"agents": agents, "targets": targets, "tool_results": sorted(tool_results)}
        if anchors_out.exists():  # before the anchors are accepted a batch packet would lack their segments
            (root / f"work/packets/batch-{batch}.md").write_text("\n".join(lines) + "\n", encoding="utf-8")

    if anchors_out.exists():
        all_targets = sorted({t for b in index["batches"].values() for t in b["targets"]})
        if all_targets:
            sample_targets = sorted(random.Random(args.sample_seed).sample(all_targets, max(1, round(args.sample_share * len(all_targets)))))
            index["sample_targets"] = sample_targets
            batch_for_t = {t: bname for bname, b in index["batches"].items() for t in b["targets"]}
            slines = [
                "# Blind sample packet (`analysis-v0.14`)\n",
                f"Segment ONLY the {len(sample_targets)} sampled TARGET items listed below following `{GUIDE_PATH}`.",
                "Write `{\"sources\": [...]}` (no `tool_result_roles`) to `work/outputs/sample.json`.",
                "Citation rule for blind sample: you may cite anchor segments shown in the timeline, earlier segments you define inside `sample.json` itself, or whole/quoted candidate units (`{\"unit\": \"S900\", \"quote\": \"...\"}`). Do NOT cite `S<nnn>.<k>` segment IDs from targets outside this sample.",
                "For candidate context before each target, read the corresponding agent timeline in `work/packets/batch-<batch>.md` up to that target's operation.\n",
            ]
            for t in sample_targets:
                bname = batch_for_t[t]
                prod = sender(index["units"][t]["source_id"])
                lbl = "delegation message sent by this agent" if t in index["followup_calls"] else "model output"
                slines.append(f"\n## TARGET {t} [{lbl}] (batch `{bname}`, producer {prod[0]} at {prod[1]})\n")
                slines.append(render_atoms(index["units"][t]["source_id"]))
            (root / "work/packets/sample.md").write_text("\n".join(slines) + "\n", encoding="utf-8")
            print(f"sample     targets={len(sample_targets):3d} ({', '.join(sample_targets)})")

    dump_json(root / "work/packets/index.json", index, indent=1)
    for batch, b in index["batches"].items():
        pkt = root / f"work/packets/batch-{batch}.md"
        size = f"{pkt.stat().st_size / 1000:.0f} kB" if pkt.exists() else "not written until the anchors are accepted"
        print(f"{batch:18s} targets={len(b['targets']):3d} tool_results={len(b['tool_results']):3d} packet={size}")
    print(f"anchors: {len(user_sids)} user texts; {(root / 'work/packets/anchors.md').stat().st_size // 1000} kB")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
