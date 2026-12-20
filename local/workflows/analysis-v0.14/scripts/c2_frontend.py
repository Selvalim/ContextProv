#!/usr/bin/env python3
"""Convert `analysis-v0.14` Stage C1 rules and Stage C2 verdicts into canonical frontend diagnosis sidecars.

Usage:
  python3 workflows/analysis-v0.14/scripts/c2_frontend.py <run_root> [--guide-dir <dir>] [--out-dir output/guide] [--c2 work/c2]

Writes:
  <out-dir>/diagnostic_rules.json
  <out-dir>/diagnostic_evaluations.json
  <out-dir>/diagnostic_conversion_report.json
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from c1_evaluators import classify_checkpoint  # noqa: E402
from c2_co_presence_frontend import built_in_co_presence_rules, co_presence_evaluations  # noqa: E402
from c2_common import Ctx, dump, load  # noqa: E402

ALL_ROLES = ["c_goal", "c_instr", "c_tools", "c_know", "c_artifact", "c_state", "c_mem"]
CONCERN = {
    "delivery": "should_have",
    "handoff": "should_have",
    "exclusion": "should_not_have",
    "preservation": "should_be_preserved",
}
STABLE = re.compile(r"^S\d+(?=A\d+U)")
SEG_REF_RE = re.compile(r"\bS\d{3,}(?:\.\d+)?\b")
WORD = re.compile(r"\w")
# Least share of a quote that the cited units must hold together. The rest is text between units (whitespace,
# markup) that no unit holds; a unit that holds only such text of a quote is not cited.
MIN_QUOTE_COVER = 0.9
# What a deviation counts as, by the authority of the rule's source (`tier` in the analysis).
TIER_WORDS = {"issue": "a deviation counts as an issue", "observation": "a deviation is reported as an observation only, not as an issue"}
SCOPE_WORDS = {"role": "every agent given the role", "top_level": "top-level agents only (the source says so)"}

# Plain-word meaning of the producer terms the export text uses, per template. An explanation lists the ones it uses.
TERMS = {
    "delivery": {
        "present": "an input text states the clause with its full meaning",
        "altered": "an input text states the clause with a change (scope, qualifier, actor, or only a broader statement that implies it)",
        "absent": "no input text states or implies the clause",
        "late": "the clause text is not in the input at the first checkpoint(s) and is held from a later checkpoint on",
        "dropped": "the clause text was held at a checkpoint and is missing at a later one",
        "superseded": "a later authoritative version of the requirement replaced the issued one; holding the later version counts as holding the requirement",
        "substitute": "a text derived from the unit (for example a summary), not the unit itself",
        "revised": "another version of the unit, written by an agent",
    },
    "handoff": {
        "present": "the consumer's input states the clause of the product with its full meaning",
        "altered": "the consumer's input states the clause with a change",
        "absent": "the consumer's input holds no text that states or implies the clause by the deadline",
    },
    "preservation": {
        "preserved": "the relayed text states the clause with its full meaning",
        "altered": "the relayed text states the clause with a change",
        "dropped": "the relayed text carries the unit but leaves this clause out",
        "not_passed": "no text sent on this hop carries the unit at all (nothing was relayed)",
        "distorted": "the comparison's outcome for a clause relayed with a change that counts",
        "removed": "the comparison's outcome for a clause left out of the relayed text",
    },
    "exclusion": {"violated": "prohibited content was in the governed agent's input"},
}
MATERIALITY_TERMS = {
    "lost": "materiality judged that the agent could act against the clause with what it held",
    "covered": "materiality judged that another statement the agent held implies the clause, so the deviation is not counted",
    "narrowed": "materiality judged that the missing part lies outside the agent's assigned sub-task (an observation, not an issue)",
    "unclear": "materiality could not decide whether the deviation matters (the result is unknown)",
}
CAUSE_WORDS = {
    "revised_delivered_by": "another version of the unit, written by an agent, was delivered",
    "substitute_delivered_by": "a text derived from the unit (for example a summary), not the unit itself, was delivered",
    "first_task_delivery": "the agent's first task message",
    "handoff_deadline": "the hand-off deadline",
    "prohibited_context_unit": "the first prohibited content",
}


def intervals_union(rs) -> list[tuple[int, int]]:
    out: list[list[int]] = []
    for x, y in sorted(rs):
        if out and x <= out[-1][1]:
            out[-1][1] = max(out[-1][1], y)
        else:
            out.append([x, y])
    return [(x, y) for x, y in out]


def intervals_len(rs) -> int:
    return sum(y - x for x, y in intervals_union(rs))


def intervals_rest(rs, a: int, b: int) -> list[tuple[int, int]]:
    """The parts of [a, b) outside the intervals `rs`."""
    out, at = [], a
    for x, y in intervals_union(rs):
        if x > at:
            out.append((at, min(x, b)))
        at = max(at, y)
    if at < b:
        out.append((at, b))
    return out


def intervals_inside(inner, outer) -> bool:
    return all(any(ox <= x and y <= oy for ox, oy in intervals_union(outer)) for x, y in inner)


def stable(uid: str) -> str:
    return STABLE.sub("", uid)


def norm_ws(text: str) -> str:
    return re.sub(r"\s+", " ", text or "").strip()


def clip(text: str, n: int = 160) -> str:
    text = norm_ws(text)
    return text if len(text) <= n else text[: n - 1] + "..."


def issue_point_desc(source: dict) -> str:
    """A rule's issue point as the interface shows it. C1 sets it to the first operation that holds the rule's
    source record, so the description names that record: the same words can reach an agent earlier in another
    record (a message the harness later wraps), and "first occurrence of its source text" read as the words."""
    rec = source.get("source_id")
    return f"{source['issued_at']} (first operation that holds its source record {rec})" if rec else f"{source['issued_at']} (first operation that holds its source record)"


def event_desc(ev: dict, with_description: bool = False) -> str:
    """An event slot as the interface shows it, with its optional filter: `first_message_sent of engineer to tester`,
    `first_write of reviewer on output/decision.md`. Without the filter a reader takes another message or write for it.

    With `with_description`, the rule author's description of the event follows in quotes. For a hand-off deadline it
    says which moment of the source the event stands for, and whether it is a later bound.
    """
    out = f"{ev['event']} of {ev.get('role')}" if ev.get("role") else ev["event"]
    if ev.get("to_role"):
        out += f" to {ev['to_role']}"
    if ev.get("path_pattern"):
        out += f" on {ev['path_pattern']}"
    if with_description and norm_ws(ev.get("description") or ""):
        out += f' ("{norm_ws(ev["description"])}")'
    return out


def per_agent_ops(resolved_event: dict, agents: list[str]) -> dict[str, str | None]:
    """The operation at which a resolved event happened for each agent, as the checks use it (`Ctx.delivery_checkpoints`,
    `Ctx.handoff_window`): the agent's own event when the event is per agent, else the event of the run."""
    per = resolved_event.get("per_agent") or {}
    return {a: (per.get(a) if a in per else resolved_event.get("operation")) for a in agents}


def ops_desc(ops: dict[str, str | None], none: str) -> str:
    """`A1 at O12; A2 at O30; A3: <none>`, or `O12 (every agent)` when all agents share one operation."""
    if not ops:
        return "no agent resolved"
    vals = set(ops.values())
    if len(ops) > 1 and len(vals) == 1 and None not in vals:
        return f"{next(iter(vals))} (every agent)"
    return "; ".join(f"{a} at {op}" if op else f"{a}: {none}" for a, op in ops.items())


def merge_scope_failures(failures: list[dict]) -> list[dict]:
    merged: dict[tuple, tuple[dict, list[str]]] = {}
    for failure in failures:
        key = (failure["type"],) if failure["type"] == "temporal_scope" else (failure["type"], failure["operationId"], failure["agentId"])
        if key not in merged:
            merged[key] = (dict(failure), [])
        explanations = merged[key][1]
        if failure["explanation"] not in explanations:
            explanations.append(failure["explanation"])
    return [dict(failure, explanation="\n".join(explanations)) for failure, explanations in merged.values()]


class Projection:
    """Agent-local and operation-input units per state (replaying `context_states.json` and `operations.json`)."""

    def __init__(self, guide: Path):
        states = load(guide / "context_states.json")
        self.ops = {o["operation_id"]: o for o in load(guide / "operations.json")}
        self.local_by_state: dict[str, dict[str, dict]] = {}
        self.all_local: dict[tuple[str, str], dict] = {}
        active: dict[str, dict[str, dict]] = defaultdict(dict)
        for st in sorted(states, key=lambda s: s["state_index"]):
            for ag in st["agents"]:
                a = ag["agent_id"]
                act = active[a]
                supplied = (ag.get("snapshot_units") or []) + ag["units"]
                for u in supplied:
                    self.all_local[(a, stable(u["unit_id"]))] = u
                if ag.get("snapshot_units"):
                    act.clear()
                    for u in ag["snapshot_units"]:
                        act[stable(u["unit_id"])] = u
                    continue
                d = ag["state_delta"]
                for uid in d["removed_unit_ids"]:
                    act.pop(stable(uid), None)
                for m in d["modified_units"]:
                    act.pop(stable(m["previous_unit_id"]), None)
                by_id = {stable(u["unit_id"]): u for u in ag["units"]}
                ids = d["unchanged_unit_ids"] + d["added_unit_ids"] + [m["current_unit_id"] for m in d["modified_units"]]
                for uid in ids:
                    s = stable(uid)
                    u = by_id.get(s) or self.all_local.get((a, s))
                    if u:
                        act[s] = u
                declared = {stable(x) for x in ids}
                if declared:
                    for s in list(act):
                        if s not in declared:
                            act.pop(s)
            present = {ag["agent_id"] for ag in st["agents"]}
            self.local_by_state[st["state_id"]] = {a: dict(active[a]) for a in present}

    def input_units_of(self, op: str, agent: str):
        """The agent's units that are mapped into the input of `op`, each with its distinct content parts."""
        o = self.ops.get(op)
        if not o:
            return
        targets = {u["input_unit_id"] for u in o["input"]["input_units"]}
        cand = {stable(x) for m in o["input"]["local_to_input"] if m["source_agent_id"] == agent and m["target_input_unit_id"] in targets for x in m["source_unit_ids"]}
        before = self.local_by_state.get(o["before_state_id"], {}).get(agent, {})
        for sid in sorted(cand):
            u = before.get(sid) or self.all_local.get((agent, sid))
            if not u:
                continue
            parts = list(u.get("content_parts") or [])
            for v in u.get("raw_variants") or []:
                parts += v.get("content_parts") or []
            yield sid, u, list({(p.get("source_id"), (p.get("span") or {}).get("start"), (p.get("span") or {}).get("end")): p for p in parts}.values())

    def held_pieces(self, op: str, agent: str, inv_source: str, span: tuple[int, int]) -> list[tuple[str, dict, list[tuple[int, int]]]]:
        """Each unit in the agent's input at `op` that holds text of the source inside `span`, with the pieces of the span
        it holds (merged), in source order."""
        a, b = span
        out = []
        for sid, u, parts in self.input_units_of(op, agent):
            own = [(max(a, p["span"]["start"]), min(b, p["span"]["end"])) for p in parts if p.get("source_id") == inv_source and p.get("span") and min(b, p["span"]["end"]) > max(a, p["span"]["start"])]
            if own:
                out.append((sid, u, intervals_union(own)))
        return sorted(out, key=lambda h: (h[2][0][0], h[0]))

    def units_covering(self, op: str, agent: str, inv_source: str, span: tuple[int, int]) -> tuple[list[tuple[str, dict, int]], float]:
        """Every unit in the agent's input at `op` that holds text of the source inside `span`.

        Returns the units in source order, each with the number of characters of the span it holds, and the share of the
        span they hold together. A text is often held as several units: a document is cut into one unit per statement,
        and a quote can start in one unit and end in the next.
        """
        a, b = span
        held = self.held_pieces(op, agent, inv_source, span)
        cover = intervals_len([x for _, _, ps in held for x in ps]) / max(1, b - a)
        return [(sid, u, intervals_len(ps)) for sid, u, ps in held], cover

    def unit_in_input(self, op: str, agent: str, inv_source: str, span: tuple[int, int], whole: bool = False):
        """The one unit that holds the text of `span`, if one does.

        For a quote (`whole=False`), a unit holds it when it holds at least 90% of the quote's characters; a unit that
        lies inside the quote holds only its own part and is not the quote's unit. When no unit does, and the units hold
        the quote together, the one holding most of it is returned (callers that cite a quote use `quote_units` of the
        converter, which cites all of them). For a whole source or segment (`whole=True`), a unit that holds half of it.
        """
        if op not in self.ops:
            return None
        a, b = span
        if whole:
            best, score = [], (0.0, 0)
            for sid, u, parts in self.input_units_of(op, agent):
                sc, total = 0.0, 0
                for p in parts:
                    if p.get("source_id") != inv_source or not p.get("span"):
                        continue
                    pa, pb = p["span"]["start"], p["span"]["end"]
                    ov = max(0, min(b, pb) - max(a, pa))
                    total += ov
                    sc += ov / max(1, b - a)
                if sc >= 0.5:
                    key = (round(sc, 9), total)
                    if key > score:
                        best, score = [(sid, u)], key
                    elif key == score:
                        best.append((sid, u))
            # Units that still tie hold the same text of the same source, so either is a correct citation.
            return min(best, key=lambda x: x[0]) if best else None
        held = self.held_pieces(op, agent, inv_source, span)
        if not held:
            return None
        share = {sid: intervals_len(ps) / max(1, b - a) for sid, _, ps in held}
        top = max(share.values())
        if top >= 0.9:
            sid, u, _ = min((h for h in held if share[h[0]] == top), key=lambda h: h[0])
            return sid, u
        # No single unit holds the quote. If it starts in one unit and ends in another, the units hold it together,
        # and the one holding most of it is returned (the earliest in the source on a tie).
        if intervals_len([x for _, _, ps in held for x in ps]) / max(1, b - a) >= 0.9:
            sid, u, _ = next(h for h in held if share[h[0]] == top)
            return sid, u
        return None

    def input_occurrences_matching(self, op: str, inv_source: str, span: tuple[int, int]) -> list[dict]:
        o = self.ops.get(op)
        if not o:
            return []
        a, b = span
        out = []
        for occ in o["input"].get("input_occurrences") or []:
            best = 0.0
            for m in occ.get("raw_content_mappings") or []:
                sp = m.get("span")
                if m.get("source_id") != inv_source or not sp:
                    continue
                pa, pb = sp["start"], sp["end"]
                ov = max(0, min(b, pb) - max(a, pa))
                denom = max(1, min(b - a, pb - pa))
                best = max(best, ov / denom)
            if best >= 0.9:
                out.append(occ)
        return out

    def input_unit_for_span(self, op: str, agent: str, inv_source: str, span: tuple[int, int]) -> dict | None:
        o = self.ops.get(op)
        if not o:
            return None
        iu_by_id = {u["input_unit_id"]: u for u in o["input"].get("input_units") or []}
        occs = self.input_occurrences_matching(op, inv_source, span)
        snippet = norm_ws(occs[0]["content"]) if occs and occs[0].get("content") else ""
        hit = self.unit_in_input(op, agent, inv_source, span)
        if hit:
            sid = hit[0]
            mapped_ids = [
                m["target_input_unit_id"]
                for m in o["input"].get("local_to_input") or []
                if m["source_agent_id"] == agent and any(stable(x) == sid for x in m["source_unit_ids"]) and m["target_input_unit_id"] in iu_by_id
            ]
            if len(mapped_ids) == 1:
                return iu_by_id[mapped_ids[0]]
            if snippet:
                exact = [iu_by_id[iid] for iid in mapped_ids if snippet in norm_ws(iu_by_id[iid].get("content") or "")]
                if len(exact) == 1:
                    return exact[0]
            if mapped_ids:
                return iu_by_id[mapped_ids[0]]
        if snippet:
            exact = [u for u in iu_by_id.values() if snippet in norm_ws(u.get("content") or "")]
            if len(exact) == 1:
                return exact[0]
        return None


class Converter:
    def __init__(self, root: Path, c2: Path, guide_dir: Path | None = None):
        self.root = Path(root).resolve()
        self.c2 = Path(c2).resolve()
        lk = load(self.c2 / "lookup.json")
        self.lookup = lk
        ap = Path(lk["analysis"])
        self.ctx = Ctx(self.root, ap if ap.is_absolute() else (self.root / ap))
        self.t = self.ctx.trace
        self.an = self.ctx.analysis
        self.ev = load(self.root / "output/evaluation_analysis.json")
        self.proj = Projection(guide_dir or (self.root / "output/guide"))
        self.records: dict[str, list[dict]] = defaultdict(list)
        for r in self.ev["records"]:
            self.records[r["rule_id"]].append(r)
        self.all_rules = {r["id"]: r for r in self.an["rules"]}
        for c in self.an.get("collapsed", []):
            self.all_rules[c["rule"]["id"]] = dict(c["rule"], _collapsed=True)
        self.ev_rule = {r["rule_id"]: r for r in self.ev["rules"]}
        self.stats: dict[str, int] = defaultdict(int)
        self.omitted: list[str] = []
        self.mismatch: list[dict] = []
        self.conversion_fallbacks: list[dict] = []
        self.skipped_not_applicable: list[dict] = []
        self.materiality_missing: list[str] = sorted(r["record_id"] for r in self.ev["records"] if r.get("materiality_missing"))
        self.final_op = max(self.t.ops, key=lambda o: o["operation_index"])["operation_id"]

    def inv(self, short: str) -> str:
        return self.t.by_short[short]["source_id"]

    def tag(self, rec: dict) -> str:
        a = rec.get("agent_id") or f"chain{rec.get('chain')}"
        if rec.get("outside_stated_scope"):
            return f"{a} (nested, outside the rule's stated scope)"
        return f"{a} (nested)" if rec.get("nested") else a

    def pool(self, op: str) -> dict:
        return {"type": "operation_input", "operationId": op, "agentId": self.t.actor(op)}

    def twin_spans(self, source: str, span) -> list[tuple[str, tuple[int, int]]]:
        out = [(source, tuple(span))]
        text = self.t.text(source)
        esc = lambda x: json.dumps(x, ensure_ascii=False)[1:-1]  # noqa: E731
        body = esc(text)
        for twin, dec in self.t.twin_of.items():
            if dec != source:
                continue
            ttext = self.t.text(twin)
            base = ttext.find(body)
            if base < 0:
                body2 = json.dumps(text)[1:-1]
                base = ttext.find(body2)
                if base < 0:
                    continue
                esc = lambda x: json.dumps(x)[1:-1]  # noqa: E731
            a, b = span
            out.append((twin, (base + len(esc(text[:a])), base + len(esc(text[:b])))))
        return out

    def find_unit(self, op: str, agent: str, source: str, span, whole: bool = False):
        for src, sp in self.twin_spans(source, span):
            hit = self.proj.unit_in_input(op, agent, self.inv(src), sp, whole)
            if hit:
                return hit
        return None

    def find_units(self, op: str, agent: str, source: str, span, min_cover: float = 0.9) -> list[tuple[str, dict]]:
        """All units that together hold the text, when no single unit does (a document cut into one unit per statement)."""
        for src, sp in self.twin_spans(source, span):
            held, cover = self.proj.units_covering(op, agent, self.inv(src), sp)
            if held and cover >= min_cover:
                return [(sid, u) for sid, u, _ in held]
        return []

    def find_quote_units(self, op: str, agent: str, source: str, span, what: str = "quote") -> list[tuple[str, dict]]:
        """The units that hold a quoted text in the agent's input at `op`: one unit when one holds every word of it,
        otherwise every unit that holds a part with words in it, in source order.

        A quote can run over several units (a document cut into one unit per statement, or a passage that starts in one
        unit and ends in the next). Citing only one of them would show text that the cited unit does not hold, so all of
        them are cited. Together they must hold at least `MIN_QUOTE_COVER` of the quote; a unit that holds only
        whitespace or markup of it, or only text another cited unit also holds, is left out.
        """
        for src, sp in self.twin_spans(source, span):
            held = self.proj.held_pieces(op, agent, self.inv(src), sp)
            if not held:
                continue
            text, (a, b) = self.t.text(src), sp
            words = lambda rs: any(WORD.search(text[x:y]) for x, y in rs)  # noqa: E731
            alone = [h for h in held if not words(intervals_rest(h[2], a, b))]
            if alone:
                # Units that each hold every word of the quote hold the same text, so either is a correct citation.
                sid, u, _ = min(alone, key=lambda h: (-intervals_len(h[2]), h[0]))
                self.stats[f"{what}_citations"] += 1
                return [(sid, u)]
            if intervals_len([x for _, _, ps in held for x in ps]) / max(1, b - a) < MIN_QUOTE_COVER:
                continue
            kept = [h for h in held if words(h[2])]
            kept = [
                h for h in kept
                if not any(o is not h and intervals_inside(h[2], o[2]) and (not intervals_inside(o[2], h[2]) or o[0] < h[0]) for o in kept)
            ]
            if kept:
                self.stats[f"{what}_citations"] += 1
                self.stats[f"{what}_citations_multi_unit"] += len(kept) > 1
                return [(sid, u) for sid, u, _ in kept]
        return []

    def find_input_occurrences(self, op: str, source: str, span: tuple[int, int]) -> list[dict]:
        seen, out = set(), []
        for src, sp in self.twin_spans(source, span):
            for occ in self.proj.input_occurrences_matching(op, self.inv(src), sp):
                if occ["occurrence_id"] not in seen:
                    seen.add(occ["occurrence_id"])
                    out.append(occ)
        return out

    def find_input_unit(self, op: str, agent: str, source: str, span: tuple[int, int]) -> dict | None:
        for src, sp in self.twin_spans(source, span):
            iu = self.proj.input_unit_for_span(op, agent, self.inv(src), sp)
            if iu:
                return iu
        return None

    def locate_quote(self, op: str, agent: str, source: str, span, what: str, quote: str | None = None):
        """The units that hold the quoted text in the agent's input at `op`, as `(units, source they are held as)`.

        The checkpoints of a quote are the calls whose input holds its text, in whatever source (`Ctx.quote_coverage`).
        A harness that rebuilds the input for each call can supply the same text as a different source, so when the
        quoted source is not held at this call, the other sources of the input are searched for the text.
        """
        hits = self.find_quote_units(op, agent, source, span)
        held_as = source
        if not hits and quote:
            for other in sorted(self.ctx.inputs_at(op) - {source}):
                hits = next((h for sp in self.ctx.quote_in(other, quote) if (h := self.find_quote_units(op, agent, other, sp))), [])
                if hits:
                    held_as = other
                    break
        if not hits:
            self.omitted.append(f"{what}: no unit for {source}[{span[0]}:{span[1]}] in {agent}'s input at {op}")
            self.stats["evidence_omitted"] += 1
            return None
        self.stats["evidence_mapped"] += 1
        return hits, held_as

    @staticmethod
    def held_note(held_as: str, source: str) -> str:
        return f"; at this call the same text is held as {held_as}" if held_as != source else ""

    @staticmethod
    def parts_note(hits: list) -> str:
        return f" (the quoted text is held as {len(hits)} units: {', '.join(h[0] for h in hits)})" if len(hits) > 1 else ""

    def label_unit(self, r: dict, op: str, agent: str):
        """The units that hold the statement a materiality label rests on (`covered` or `narrowed`), if it is in the input at `op`.

        A record that is not an issue because of such a label may have no clause text to cite. The statement the label
        quotes is then the evidence the verdict stands on, and citing it gives the rule a checkpoint.
        """
        for m in r.get("materiality") or []:
            lab = next(iter((m.get("labels") or {}).values()), None)
            if m.get("label") not in ("covered", "narrowed") or not lab or not lab.get("quote") or lab.get("source") not in self.ctx.inputs_at(op):
                continue
            spans = self.ctx.quote_in(lab["source"], lab["quote"])
            hits = self.find_quote_units(op, agent, lab["source"], spans[0]) if spans else []
            if hits:
                return hits, f'{m["label"]} by {lab["source"]} "{clip(lab["quote"], 120)}"{self.parts_note(hits)}'
        return [], ""

    PARTLY = "the input of this call was only partly recorded, so absence cannot be established there"

    def partly(self, op: str) -> bool:
        """A model call whose input was only partly recorded: the export never states absence, removal or a clean pass there."""
        return self.ctx.partly(op)

    def identity_spans(self, rule: dict, op: str) -> list[tuple[str, tuple[int, int], str]]:
        """Where the rule's unit is held in the input at `op`: its segments (with the version each holds), or the whole of its source."""
        unit = rule["slots"]["unit"]
        fam, ver = unit["family"], unit["version"]
        if fam in self.t.family:
            segs = [s for s in self.t.segments_in_input(op) if s["family"] == fam and s["version"] == ver]
            if not segs:
                segs = [s for s in self.t.segments_in_input(op) if s["family"] == fam and s["version"] in self.ctx.reg]
            return [(s["source"], tuple(s["span"]), s["version"]) for s in segs]
        return [(s, (0, len(self.t.text(s))), ver) for s in rule["resolved"].get("unit_sources") or [fam] if s in self.ctx.inputs_at(op)]

    def identity_units(self, rule: dict, op: str, agent: str):
        """The units that carry the rule's unit in the agent's input at `op`, the source they are held as, and the version
        they hold (the issued one, or a later version that supersedes it). A unit held in several pieces (a document cut
        into one unit per statement, a segment that runs over two units) is cited in all of them."""
        whole = rule["slots"]["unit"]["family"] not in self.t.family
        for src, sp, ver in self.identity_spans(rule, op):
            if whole:
                hit = self.find_unit(op, agent, src, sp, whole=True)
                hits = [hit] if hit else self.find_units(op, agent, src, sp)
            else:
                hits = self.find_quote_units(op, agent, src, sp, what="identity")
            if hits:
                return hits, src, ver
        return [], None, None

    def version_words(self, rule: dict, ver: str | None, op: str) -> str:
        """How the cited unit relates to the issued one: `carries the issued unit F@V`, or, at a checkpoint that holds
        only a later authoritative version, that it holds that version, which supersedes the issued one (D6)."""
        unit = rule["slots"]["unit"]
        fam, issued = unit["family"], unit["version"]
        if ver in (None, issued):
            return f"carries the issued unit {fam}@{issued}"
        cls, hits = classify_checkpoint(self.t, rule, op, self.ctx.reg)
        later = sorted({s["version"] for s in hits}) if cls == "superseded" else [ver]
        src = self.ctx.reg.get(later[0], {})
        whence = f" ({src.get('authority_hint')} text first seen at {self.t.first_occurrence(src['source'])})" if src.get("source") and src.get("authority_hint") else ""
        if cls == "superseded":
            return f"holds the later version {', '.join(later)}{whence}, which supersedes the issued unit {fam}@{issued}; the issued version is not in this input"
        return f"holds version {', '.join(later)} of the unit {fam}, not the issued version {issued}"

    def seg_quote(self, seg_id: str) -> str:
        if seg_id in self.t.seg:
            return norm_ws(self.t.seg_text(seg_id))
        if seg_id in self.t.by_short:
            return norm_ws(self.t.text(seg_id))
        return ""

    def unit_slot_desc(self, unit: dict) -> str:
        fam, ver = unit["family"], unit["version"]
        q = self.seg_quote(ver)
        return f'unit {fam}@{ver} ("{q}")' if q else f"unit {fam}@{ver}"

    def full_clauses_desc(self, rule: dict) -> str:
        return " | ".join(f'{c["n"]} [{c.get("segment") or rule["source"]["segments"][0]}]: "{norm_ws(c["text"])}"' for c in rule["clauses"])

    def expand_rationale_segments(self, rationale: str, excluded_seg_ids: set[str]) -> str:
        cited = []
        seen = set(excluded_seg_ids)
        for sid in SEG_REF_RE.findall(rationale or ""):
            if sid in seen:
                continue
            q = self.seg_quote(sid)
            if q:
                seen.add(sid)
                cited.append(f'{sid}: "{q}"')
        return f"{norm_ws(rationale)} (Referenced segments: {' | '.join(cited)})" if cited else norm_ws(rationale)

    def clause_text(self, rule: dict, n: int) -> str:
        return next((c["text"] for c in rule["clauses"] if c["n"] == n), "")

    def clause_lines(self, rule: dict, rec: dict) -> list[str]:
        if rec["template"] == "exclusion":
            occs = rec.get("occurrences") or []
            if occs:
                return [
                    f"{x['operation_id']} prohibited content from `{x.get('source_label') or x.get('source')}` (matches {x.get('patterns')})"
                    for x in occs
                ]
            return ["no prohibited source content entered operation_input"]
        ev = rec.get("evidence") or {}
        mat = {(m.get("hop"), m["n"]): m for m in rec.get("materiality", [])}
        out = []
        items = [(None, c) for c in ev.get("clauses", [])] + [(h["hop"], c) for h in ev.get("hops", []) for c in h["clauses"]]
        for hop, c in items:
            m = mat.get((hop, c["n"]))
            ml = ""
            if m and m.get("label"):
                where = f" at the checkpoints where it is missing ({', '.join(m['missing_at'][:6])}{', ...' if len(m['missing_at']) > 6 else ''})" if m.get("missing_at") else ""
                ml = f"; materiality {m['label']}{where}" + (f" (reviewer overrode the author's {m['labels']['author']['materiality']})" if m.get("overridden") else "") + ("; label not reviewed" if m.get("unreviewed") else "")
            elif m and m.get("missing_at"):
                ml = f"; missing at {', '.join(m['missing_at'][:6])}{', ...' if len(m['missing_at']) > 6 else ''}, and NO materiality label was recorded for that absence"
            if c.get("quote"):
                at = c.get("quote_at")
                held = f" held at {len(at)} of {len(rec.get('checkpoints') or [])} checkpoints" if at is not None and rec["template"] == "delivery" and len(at) != len(rec.get("checkpoints") or []) else ""
                evd = f'{c["source"]} "{clip(c["quote"], 140)}"{held}' + (f" ({clip(c['change'], 160)})" if c.get("change") else "")
            elif c.get("search_terms") is not None:
                evd = f"not found; searched {c['search_terms']} ({len(c.get('term_hits') or [])} hits)"
            else:
                evd = ""
            hop_s = f"hop {hop} " if hop else ""
            out.append(f'{hop_s}clause {c["n"]} "{clip(self.clause_text(rule, c["n"]), 120)}": {c["status"]}{ml}{("; " + evd) if evd else ""}')
        return out

    def cause_text(self, rec: dict) -> str:
        cz = rec.get("finding_cause") or rec.get("cause") or {}
        if not cz.get("operation"):
            return ""
        return f"where it started: {CAUSE_WORDS.get(cz.get('kind'), cz.get('kind'))}, at {cz['operation']} ({self.t.actor(cz['operation'])})"

    def verdict_words(self, rec: dict) -> str:
        """A record's verdict with what it means for that record: `late (missing at O3, O7; held from O9 on)`."""
        v = rec["verdict"]
        if rec["template"] == "delivery" and v in ("late", "dropped") and rec.get("held_at") is not None:
            cps = rec.get("checkpoints") or []
            held = set(rec["held_at"])
            gone = [c for c in cps if c not in held and not self.partly(c)]
            first = next((c for c in cps if c in held), None)
            g = f"{', '.join(gone[:6])}{', ...' if len(gone) > 6 else ''}"
            if v == "late":
                return f"late (not held at {g}; held from {first} on)" if first else f"late (every clause is held at some checkpoint, but never all of them at the same one; missing at {g})"
            return f"dropped (held at {first}, then missing at {g})"
        if v == "covered":
            return "covered (a deviation that materiality judged covered by another held statement)"
        return v

    def rule_json(self, rule: dict) -> dict:
        s, res, tmpl = rule["slots"], rule.get("resolved", {}), rule["template"]
        mark = lambda xs: ", ".join(x["agent_id"] + ("*" if x.get("nested") else "") for x in xs)  # noqa: E731
        if tmpl == "delivery":
            agents = res["recipient_agents"]
            slot = f"{self.unit_slot_desc(s['unit'])}; recipients {s['recipients']} -> {mark(agents)}" + (f"; checked from {event_desc(s['by'], True)}" if s.get("by") else "")
        elif tmpl == "exclusion":
            agents = res["agents"]
            patterns = s.get("sources") or []
            after_s = f"; checked from {event_desc(s['after'], True)}" if s.get("after") else ""
            slot = f"prohibited raw Context Units from {patterns} must be absent from operation_input of roles {s['roles']} -> {mark(agents)}{after_s}"
        elif tmpl == "handoff":
            agents = res["consumer_agents"]
            prods = s["producer"] if isinstance(s["producer"], list) else [s["producer"]]
            slot = f"producer {prods} -> consumer {s['consumer']} ({mark(agents)}): {s['product']}; deadline {event_desc(s['deadline'], True)}"
            if s.get("condition"):
                slot += f'; condition "{norm_ws(s["condition"]["text"])}"'
        else:
            agents = sorted({x["agent_id"]: x for chain in res["along_agents"] for hop in chain for x in hop}.values(), key=lambda x: x["agent_id"])
            slot = f"{self.unit_slot_desc(s['unit'])}; clauses {s['must_survive']} must survive along {s['along']}"
        issued = rule["source"]["issued_at"]
        clauses = self.full_clauses_desc(rule)
        ids = [x["agent_id"] for x in agents]
        if tmpl in ("delivery", "exclusion"):
            slot_name = "by" if tmpl == "delivery" else "after"
            ev = s.get(slot_name)
            if ev:
                resolved_ev = res.get("by_after_issue" if tmpl == "delivery" else "after_issue") or {}
                at = per_agent_ops(resolved_ev, ids)
                first = {a: next((c for c in self.t.calls_of.get(a, []) if self.t.idx[c] >= self.t.idx[op]), None) for a, op in at.items() if op}
                start = (
                    f"Typed slot (not free text): the resolved `{slot_name}` event {event_desc(ev, True)} after the rule's issue point "
                    f"{issue_point_desc(rule['source'])}. The checks start at that event, not at the issue point: "
                    + ops_desc(at, "the event is not recorded, so nothing is checked for this agent")
                    + (f". First checked model call: {ops_desc(first, 'no model call at or after the event')}" if first else "")
                )
            else:
                start = f"Typed slot (not free text): the rule's issue point {issue_point_desc(rule['source'])}"
            temporal = {
                "type": "persistent",
                "startQuery": start,
                "checkpointQuery": "Every model call of a resolved agent from the start point (C2 checkpoints)",
                "end": {"type": "trace_end"},
            }
        elif tmpl == "handoff":
            per = {a: self.ctx.handoff_window(rule, a)[1] for a in ids}
            temporal = {
                "type": "point",
                "query": f"Typed slot (not free text): each consumer's last model call at or before the deadline {event_desc(s['deadline'], True)} after {issued}. "
                + "Deadline per consumer: "
                + ops_desc(per, "no such event recorded, so the end of the trace is taken as the deadline")
                + ". A deadline at a later event than the moment the source names (a later bound, chosen when no recorded event "
                "marks that moment) is accepted as the rule's timing: a receipt before that event counts as in time.",
            }
        else:
            temporal = {
                "type": "point",
                "query": f"Typed slot (not free text): for each hop of {s['along']} after {issued}, the sender's model call that had the unit and the receiver's model call that had the hop text",
            }
        auth = rule["authority"]
        src_text = rule["source"]["text"].strip() or rule["statement"]
        scen_ref = rule["source"].get("scenario_reference")
        if auth == "scenario_spec":
            source = {"type": "document", "authority": "scenario_spec", "reference": scen_ref or f"trace source {rule['source']['source_id']}", "content": src_text}
        elif auth == "harness":
            source = self.harness_source(rule)
        elif auth == "user":
            source = self.user_source(rule) or {"type": "analyst", "authority": "analyst", "content": src_text}
        else:
            source = {"type": "analyst", "authority": "analyst", "content": src_text, **({"reference": scen_ref} if scen_ref else {})}
        clause_seg_ids = {c.get("segment") or rule["source"]["segments"][0] for c in rule["clauses"]}
        analyst_rationale = self.expand_rationale_segments(rule.get("rationale") or "", clause_seg_ids)
        tech_rationale = (
            f"Technical mapping: v0.14 typed rule (template {tmpl}; authority {auth}, so {TIER_WORDS.get(rule['tier'], rule['tier'])}; "
            f"source {rule['source']['source_id']} segments {rule['source']['segments']}; "
            f"stated scope: {SCOPE_WORDS.get(rule.get('stated_scope', 'role'), rule.get('stated_scope'))}"
            f"{'; the source is in the agent’s first model-call input and stays in every later one, so this rule cannot fail and is counted apart' if rule.get('_collapsed') else ''}). "
            f"Clauses: {clauses}. Agents marked * are nested; results on them rest on the reading that a role's requirements bind any agent given that role."
        )
        full_rationale = f"{analyst_rationale}\n\n{tech_rationale}" if analyst_rationale else tech_rationale
        agent_ids = sorted({x["agent_id"] for x in agents}, key=lambda a: (len(a), a))
        return {
            "ruleId": rule["id"],
            "concern": CONCERN[tmpl],
            "matcher": {
                "type": "reasoning",
                "query": f"Typed C1 {tmpl} rule (scopes come from typed slots, not free text): {slot}. Clauses: {clauses}",
                "roles": ALL_ROLES,
            },
            "locationScopes": ([{"type": "agent_information_pools", "agentIds": agent_ids}] if agent_ids else []) + [{"type": "operation_input"}],
            "temporalScope": temporal,
            "statement": rule["statement"],
            "rationale": full_rationale,
            "source": source,
        }

    def issued_unit(self, rule: dict, authority: str) -> dict | None:
        """The context unit that carries the rule's source record where it was issued: in the input of the first model
        call, at or after the issue point, whose input holds that record with the rule's source text.

        The issue point can be the message itself (a user turn sent by the harness), which is not a model call; the
        record then first reaches an agent's context at the receiving agent's next model call. The same words can also be
        held later by other units (a memory that restates them, a summary); the rule's source is the unit at the issue
        point, so it is looked up there and bound to that message (`rawRef`).
        """
        op = rule["source"]["issued_at"]
        rec = rule["source"].get("source_id")
        if op not in self.t.idx or rec not in self.t.by_short:
            return None
        names = {rec} | {t for t, d in self.t.twin_of.items() if d == rec}
        inv_ids = {self.inv(n) for n in names if n in self.t.by_short}
        text = norm_ws(rule["source"]["text"])
        start = self.t.idx[op]
        for call in (c for c in self.t.model_calls if self.t.idx[c] >= start):
            o = self.proj.ops.get(call)
            if not o:
                continue
            owner = o.get("actor_agent_id") or self.t.actor(call)
            for occ in o["input"].get("input_occurrences") or []:
                maps = occ.get("raw_content_mappings") or []
                uid = stable(occ.get("source_unit_id") or "")
                if norm_ws(occ.get("content") or "") != text or not uid.startswith(f"{owner}U") or not any(m.get("source_id") in inv_ids for m in maps):
                    continue
                content_ids = {m.get("content_id") for m in maps}
                out = {"type": "context_unit", "authority": authority, "unitId": uid, "ownerAgentId": owner, "content": occ["content"]}
                if len(content_ids) == 1 and None not in content_ids:
                    out["rawRef"] = next(iter(content_ids))
                return out
        return None

    def harness_source(self, rule: dict) -> dict:
        hit = self.issued_unit(rule, "harness")
        if hit:
            return hit
        text = norm_ws(rule["source"]["text"])
        owner = self.t.actor(rule["source"]["issued_at"])
        candidates = []
        for (agent, sid), unit in self.proj.all_local.items():
            if agent != owner:
                continue
            for variant in unit.get("raw_variants") or []:
                if norm_ws(variant.get("content") or "") == text:
                    candidates.append({"type": "context_unit", "authority": "harness", "unitId": sid, "ownerAgentId": agent, "content": variant["content"]})
                    break
        if len(candidates) == 1:
            return candidates[0]
        part = self.source_part_unit(rule, "harness") if not candidates else None
        if part:
            return part
        raise ValueError(f"{rule['id']}: harness source requires one exact captured unit for issuing agent; found {len(candidates)}")

    def source_part_unit(self, rule: dict, authority: str) -> dict | None:
        """When the source record reaches the issuing agent split into several units (one per message part, as in a
        HyperAgent prompt with a format part and a query part), no single unit holds the rule's whole source text. Show
        the unit that holds the rule's first clause, with its own exact text, and say in the conversion report that the
        record is held as several units."""
        op = rule["source"]["issued_at"]
        rec = rule["source"].get("source_id")
        if op not in self.t.idx or rec not in self.t.by_short:
            return None
        names = {rec} | {t for t, d in self.t.twin_of.items() if d == rec}
        inv_ids = {self.inv(n) for n in names if n in self.t.by_short}
        text = norm_ws(rule["source"]["text"])
        first_clause = norm_ws((rule.get("clauses") or [{}])[0].get("text") or "")
        start = self.t.idx[op]
        for call in (c for c in self.t.model_calls if self.t.idx[c] >= start):
            o = self.proj.ops.get(call)
            if not o:
                continue
            owner = o.get("actor_agent_id") or self.t.actor(call)
            parts = []
            for occ in o["input"].get("input_occurrences") or []:
                maps = occ.get("raw_content_mappings") or []
                uid = stable(occ.get("source_unit_id") or "")
                content = norm_ws(occ.get("content") or "")
                if content and content in text and uid.startswith(f"{owner}U") and any(m.get("source_id") in inv_ids for m in maps):
                    parts.append((uid, occ))
            if not parts:
                continue
            pick = next(((u, oc) for u, oc in parts if first_clause and first_clause in norm_ws(oc.get("content") or "")), None)
            pick = pick or max(parts, key=lambda x: len(x[1].get("content") or ""))
            uid, occ = pick
            self.conversion_fallbacks.append({
                "rule_id": rule["id"], "kind": "source_record_held_as_several_units",
                "explanation": f"source record {rec} reaches {owner} at {call} as {len(parts)} units ({', '.join(u for u, _ in parts)}); the unit that holds the rule's first clause ({uid}) is shown as the source",
            })
            out = {"type": "context_unit", "authority": authority, "unitId": uid, "ownerAgentId": owner, "content": occ["content"]}
            content_ids = {m.get("content_id") for m in occ.get("raw_content_mappings") or []}
            if len(content_ids) == 1 and None not in content_ids:
                out["rawRef"] = next(iter(content_ids))
            return out
        return None

    def user_source(self, rule: dict) -> dict | None:
        """The unit that carries the user's instruction at the rule's issue point (E2). Units that hold the same words
        later (a memory of the instruction, a summary) are not its source."""
        hit = self.issued_unit(rule, "user") or self.source_part_unit(rule, "user")
        if hit:
            return hit
        self.conversion_fallbacks.append({"rule_id": rule["id"], "kind": "user_source_not_at_issue_point", "explanation": f"no unit of {rule['source']['issued_at']}'s input carries source record {rule['source'].get('source_id')} with the rule's source text"})
        return None

    def terms_line(self, tmpl: str, text: str) -> str:
        """`Terms: late = ...; covered = ...` for the producer terms that `text` uses."""
        table = dict(TERMS.get(tmpl, {}), **MATERIALITY_TERMS)
        used = [f"{k} = {v}" for k, v in table.items() if re.search(rf"(?<![\w-]){re.escape(k)}(?![\w-])", text)]
        return ("Terms used above: " + "; ".join(used) + ".") if used else ""

    def basis_line(self, rule: dict, recs: list[dict]) -> str:
        """Which inputs the verdict was derived from, as they are (the materiality labels only when there are some)."""
        parts = ["the Stage C2 lookup"]
        if any(r.get("evidence") for r in recs):
            parts.append("the checked clause evidence")
        labels = [m for r in recs for m in r.get("materiality") or [] if m.get("label")]
        if labels:
            unrev = sum(1 for m in labels if m.get("unreviewed"))
            parts.append(f"{len(labels)} materiality label(s)" + (f" ({unrev} not reviewed)" if unrev else " (reviewed)"))
        line = (
            f"Rule {rule['id']}: a {rule['template']} rule from a source of authority {rule['authority']}, so {TIER_WORDS.get(rule['tier'], rule['tier'])}. "
            f"Verdicts are derived by script from {', '.join(parts[:-1]) + ' and ' + parts[-1] if len(parts) > 1 else parts[0]}."
        )
        missing = [r for r in recs if r.get("materiality_missing")]
        if missing:
            line += (
                " MATERIALITY NOT JUDGED for " + ", ".join(self.tag(r) for r in missing)
                + ": a required materiality label is missing, so the verdict shown for them is the one before the materiality test."
            )
        return line

    def evaluation(self, rule: dict) -> dict:
        tmpl = rule["template"]
        recs = self.records[rule["id"]]
        level = self.ev_rule[rule["id"]]["level"]
        target = {"issue": "issue", "unknown": "unknown", "observation": "pass", "none": "pass"}[level]
        lim, notes, obs, relay = [], [], [], []
        for r in recs:
            if r["level"] == "observation":
                obs.append(
                    f"{self.tag(r)}: {self.verdict_words(r)}; "
                    + "; ".join(self.clause_lines(rule, r))
                    + (f"; {self.cause_text(r)}" if self.cause_text(r) else "")
                    + (
                        f"; satisfied, with a note: {r['producer_note']}"
                        if r.get("producer_note")
                        else "; not counted as an issue: the agent is outside the rule's stated scope"
                        if r.get("outside_stated_scope")
                        else f"; not counted as an issue: the rule's source has authority {rule['authority']}, so a deviation is an observation"
                        if r["tier"] != "issue"
                        else "; not counted as an issue: materiality judged the deviation narrowed to the agent's task"
                    )
                )
        build = {"delivery": self.ev_delivery, "handoff": self.ev_handoff, "exclusion": self.ev_exclusion, "preservation": self.ev_preservation}[tmpl]
        body = build(rule, recs, lim, notes) if tmpl != "preservation" else self.ev_preservation(rule, recs, lim, notes, relay)
        res = body["result"]
        for r in recs:
            if r.get("materiality_missing"):
                lim.append(f"{self.tag(r)}: {r.get('materiality_missing_note') or 'a required materiality label is missing'}; the verdict shown is the one before the materiality test")
        if tmpl in ("delivery", "handoff"):
            issue = bool(res.get("missingAt") or res.get("missingEpisodes"))
            unc = bool(res["unknownAt"])
        elif tmpl == "exclusion":
            issue, unc = bool(res["occurrences"]), False
        else:
            issue = any(c["outcome"] in ("distorted", "removed") for c in res["comparisons"])
            unc = any(c["outcome"] == "unknown" for c in res["comparisons"]) or not res["comparisons"]
        scope = body["resolvedTemporalScope"]
        has_bound = bool(scope.get("checkpoints") or scope.get("boundaries"))
        failures = body.get("failures", [])
        if failures:
            scope["coverage"] = "partial"
        if not has_bound:
            failures.append(
                {
                    "type": "temporal_scope",
                    "explanation": "No decision-bearing model-call input could be resolved for this rule (no checkpoint, or every agent is an observation / not applicable).",
                }
            )
            scope["coverage"] = "partial"
            if scope["type"] == "persistent":
                scope.update(startOperationId=None, end=None)
        failures = merge_scope_failures(failures)
        if not issue and (target != "pass" or failures):
            lim += notes
            notes = []
        if not issue and lim:
            unc = True
        derived = "issue" if issue else ("unknown" if (unc or failures) else "pass")
        if derived != target:
            self.mismatch.append({"rule_id": rule["id"], "level": level, "target_verdict": target, "written_verdict": derived})
        head = {"issue": "Issue", "unknown": "Unknown", "pass": "Pass"}[derived]
        if derived == "pass" and (level == "observation" or obs):
            head = "Observation"
        by_level: dict[str, list[str]] = defaultdict(list)
        for r in recs:
            by_level[r["level"]].append(f"{self.tag(r)} {r['verdict']}")
        summary = f"{head}: {rule['statement']} ({'; '.join(f'{lv}: ' + ', '.join(v) for lv, v in sorted(by_level.items()))})"
        lines = [self.basis_line(rule, recs)]
        for r in recs:
            if r["level"] in ("issue", "unknown"):
                lines.append(
                    f"{r['level'].upper()} {self.tag(r)}: {self.verdict_words(r)}"
                    + (f" ({r.get('reason')})" if r.get("reason") else "")
                    + "; "
                    + "; ".join(self.clause_lines(rule, r))
                    + (f"; {self.cause_text(r)}" if self.cause_text(r) else "")
                )
        if obs:
            lines.append("Observation (not counted as an issue): " + " | ".join(obs))
        if relay:
            lines.append("Where a chain stops (not an issue for this rule; arrival is checked by the delivery and hand-off rules): " + " | ".join(relay))
        if notes:
            lines.append("Evidence not mapped to a context unit (described here, not cited): " + " | ".join(notes))
        if scope.get("coverage") == "partial":
            lines.append(
                "Coverage is partial: some checks could not be placed at a model call (the scope resolution failures say which), "
                "so the verdict cannot be a clean pass."
            )
        if any(r.get("nested") for r in recs):
            lines.append("Agents marked nested were created by an agent other than the top agent; results on them rest on the reading that a role's requirements bind any agent given that role.")
        terms = self.terms_line(tmpl, "\n".join(lines[1:] + [summary]))
        if terms:
            lines.append(terms)
        return {
            "evaluationId": f"EVAL-{rule['id']}",
            "ruleId": rule["id"],
            "concern": CONCERN[tmpl],
            "verdict": derived,
            "resolvedTemporalScope": scope,
            "scopeResolutionFailures": failures,
            "supportingEvidence": body.get("supporting", []),
            "summary": clip(summary, 600),
            "explanation": "\n".join(lines),
            "limitations": sorted(set(lim)),
            "result": res,
        }

    def checkpoints_scope(self, pools: dict, explain: str, persistent: bool = True) -> dict:
        ops = sorted(pools, key=lambda o: self.t.idx[o])
        bounds = [{"operationId": op, "locations": [self.pool(op)], "explanation": pools[op]} for op in ops]
        if not persistent:
            return {"type": "point", "coverage": "complete", "boundaries": bounds}
        return {
            "type": "persistent",
            "coverage": "complete",
            "startOperationId": ops[0] if ops else None,
            "end": {"type": "trace_end", "operationId": self.final_op},
            "checkpoints": bounds,
            "explanation": explain,
        }

    def held_evidence(self, rule: dict, r: dict, c: str, a: str):
        """The units that show what a delivery record held at checkpoint `c`, and how: the clause quote held there (the
        first clause whose quote is in this input), and the statement a `covered` materiality label quotes, when it is.
        A record that is not an issue only because of a `covered` label shows the covering statement first.
        """
        def clause_quote():
            for x in (r.get("evidence") or {}).get("clauses", []):
                if x.get("quote") and x.get("span") and c in (x.get("quote_at") or []):
                    got = self.locate_quote(c, a, x["source"], x["span"], rule["id"], x["quote"])
                    if got:
                        hits, held_as = got
                        what = "clause text present" if x.get("status") == "present" else f"clause {x['n']} stated with a change"
                        return hits, f'{what} ({x["source"]} "{clip(x["quote"], 120)}"){self.held_note(held_as, x["source"])}{self.parts_note(hits)}'
            return [], ""

        def cover_quote():
            for m in r.get("materiality") or []:
                lab = next(iter((m.get("labels") or {}).values()), None)
                if m.get("label") != "covered" or not lab or not lab.get("quote") or lab.get("source") not in self.ctx.inputs_at(c):
                    continue
                sp = self.ctx.quote_in(lab["source"], lab["quote"])
                got = self.locate_quote(c, a, lab["source"], sp[0], rule["id"], lab["quote"]) if sp else None
                if got:
                    hits, held_as = got
                    return hits, f'clause {m["n"]} covered by {lab["source"]} "{clip(lab["quote"], 120)}" ({clip(lab.get("why", ""), 160)}){self.held_note(held_as, lab["source"])}{self.parts_note(hits)}'
            return [], ""

        order = (cover_quote, clause_quote) if r.get("verdict") == "covered" else (clause_quote, cover_quote)
        for f in order:
            hits, how = f()
            if hits:
                return hits, how
        return [], ""

    def ev_delivery(self, rule: dict, recs: list[dict], lim: list[str], notes: list[str]) -> dict:
        cls, units, why = {}, defaultdict(list), {}

        def cite(c: str, a: str, hits: list, text: str) -> None:
            cls[c] = ("match", hits[0][0])
            for h in hits:
                units[(a, h[0])].append(c)
                why.setdefault((a, h[0]), text)

        for r in recs:
            a = r.get("agent_id")
            if r["verdict"] == "not_applicable" or not r.get("checkpoints"):
                continue
            cps = r["checkpoints"]
            if r["level"] == "observation":
                # An observation is not counted as an issue, so it never adds a missing or unknown checkpoint.
                # Where the agent did receive citable clause text, cite it, so that a rule whose agents are all
                # observations still has a checkpoint to stand on.
                quoted = [x for x in (r.get("evidence") or {}).get("clauses", []) if x.get("quote") and x.get("span")]
                quoted.sort(key=lambda x: x.get("status") != "present")
                for c in cps:
                    q = next((x for x in quoted if c in (x.get("quote_at") or [])), None)
                    hits = self.find_quote_units(c, a, q["source"], q["span"]) if q else []
                    how = f'clause text present ({q["source"]} "{clip(q["quote"], 120)}"){self.parts_note(hits)}' if hits else ""
                    if not hits:
                        hits, how = self.label_unit(r, c, a)
                    if hits:
                        self.stats["evidence_mapped"] += 1
                        cite(c, a, hits, f'{self.tag(r)}: observation ({self.verdict_words(r)}, not counted as an issue); {how}')
                continue
            if r["level"] == "unknown":
                for c in cps:
                    cls[c] = (
                        "unknown",
                        f"{self.tag(r)}: {self.verdict_words(r)}" + (f" ({r['reason']})" if r.get("reason") else "") + "".join(f"; {x}" for x in self.clause_lines(rule, r)),
                    )
                continue
            if r["level"] == "issue":
                ev = r.get("evidence") or {}
                if r["verdict"] in ("late", "dropped"):
                    if r.get("held_at") is not None:
                        # The resolver's own account of where everything needed was held (A8): the export does not
                        # work the timing out again.
                        held = set(r["held_at"])
                    else:
                        held = set(cps)
                        for x in ev.get("clauses", []):
                            held &= set(x.get("quote_at") or [])
                else:
                    held = set()
                for c in cps:
                    if c in held:
                        hits, how = self.held_evidence(rule, r, c, a)
                        if hits:
                            cite(c, a, hits, f"{self.tag(r)}: {how}; held from here")
                        else:
                            text = f"{self.tag(r)}: clause text present but could not be mapped to a unit"
                            cls[c] = ("unknown", text)
                            self.conversion_fallbacks.append({"rule_id": rule["id"], "kind": "unmapped_delivery_checkpoint", "operation_id": c, "explanation": text})
                    else:
                        cls[c] = ("missing", f"{self.tag(r)}: {self.verdict_words(r)}; " + "; ".join(self.clause_lines(rule, r)) + (f"; {self.cause_text(r)}" if self.cause_text(r) else ""))
                continue
            for c in cps:
                hits, how = [], ""
                if r.get("evidence") and r["evidence"].get("clauses"):
                    hits, how = self.held_evidence(rule, r, c, a)
                    if r["verdict"] == "covered" and hits:
                        how = f"materiality judged the deviation covered; {how}"
                else:
                    hits, src, ver = self.identity_units(rule, c, a)
                    if hits:
                        self.stats["evidence_mapped"] += 1
                        how = f"{self.version_words(rule, ver, c)} (via {src})" + (
                            f"; the unit is held as {len(hits)} units that together carry it" if len(hits) > 1 else ""
                        )
                    else:
                        self.stats["evidence_omitted"] += 1
                        self.omitted.append(f"{rule['id']}: no unit carrying {rule['slots']['unit']['family']}@{rule['slots']['unit']['version']} in {a}'s input at {c}")
                if hits:
                    cite(c, a, hits, f"{self.tag(r)}: {how}")
                else:
                    text = f"{self.tag(r)} at {c}: {self.verdict_words(r)}, but no unique context unit could be identified for the evidence"
                    cls[c] = ("unknown", text)
                    self.conversion_fallbacks.append({"rule_id": rule["id"], "kind": "unmapped_delivery_checkpoint", "operation_id": c, "explanation": text})
        for c, v in list(cls.items()):
            if v[0] == "missing" and self.partly(c):
                cls[c] = ("unknown", f"{v[1]}; {self.PARTLY}")
        pools = {c: v[1] if v[0] != "match" else f"{self.t.actor(c)}'s model-call input at {c} (checkpoint)." for c, v in cls.items()}
        scope = self.checkpoints_scope(pools, "Checkpoints: model calls of resolved agents from the start point (the issue point, or the resolved `by` event where the rule has one); not-applicable agents are excluded, and observation-level agents are included only at calls where the clause text they received can be cited. Both are described in the explanation.")
        matches = [
            {"unit": {"type": "agent_unit", "unitId": uid, "agentId": a}, "observedAt": [self.pool(c) for c in sorted(set(cs), key=lambda o: self.t.idx[o])], "explanation": why[(a, uid)]}
            for (a, uid), cs in sorted(units.items())
        ]
        unknown = [{"pool": self.pool(c), "explanation": v[1] or "unknown"} for c, v in sorted(cls.items(), key=lambda x: self.t.idx[x[0]]) if v[0] == "unknown"]
        episodes = []
        by_agent: dict[str, list[str]] = defaultdict(list)
        for c in sorted(cls, key=lambda o: self.t.idx[o]):
            by_agent[self.t.actor(c)].append(c)
        for a, cps in sorted(by_agent.items()):
            run = []
            for c in cps + [None]:
                if c is not None and cls[c][0] == "missing":
                    run.append(c)
                    continue
                if run:
                    nxt = c
                    term = (
                        {"type": "unrecovered_at_scope_end"}
                        if nxt is None
                        else {"type": "recovered", "at": self.pool(nxt)}
                        if cls[nxt][0] == "match"
                        else {"type": "unknown", "explanation": "the next checkpoint's membership is uncertain"}
                    )
                    episodes.append(
                        {
                            "track": {"type": "operation_input", "agentId": a},
                            "missingAt": [{"pool": self.pool(x), "explanation": cls[x][1]} for x in run],
                            "termination": term,
                            "explanation": cls[run[0]][1],
                        }
                    )
                    run = []
        return {"resolvedTemporalScope": scope, "result": {"type": "persistent", "matches": matches, "unknownAt": unknown, "missingEpisodes": episodes}}

    def ev_handoff(self, rule: dict, recs: list[dict], lim: list[str], notes: list[str]) -> dict:
        pools, matches, unknown, missing, supporting, failures = {}, [], [], [], [], []
        seen_support = set()
        for r in recs:
            a = r["agent_id"]
            cps = r.get("checkpoints") or []
            if r["verdict"] == "not_applicable":
                continue
            if r["level"] == "observation":
                # Same reasoning as in ev_delivery: cite what was received, never add a missing or unknown point.
                rec_q = next((q for q in (r.get("evidence") or {}).get("received") or [] if q.get("source_at") and q.get("span")), None)
                hits = self.find_quote_units(rec_q["source_at"][-1], a, rec_q["source"], rec_q["span"]) if rec_q else []
                if hits:
                    op = rec_q["source_at"][-1]
                    self.stats["evidence_mapped"] += 1
                    why = r.get("producer_note") or "not counted as an issue"
                    pools[op] = f"{self.tag(r)}: observation ({r['verdict']}; {why})"
                    for h in hits:
                        matches.append({"unit": {"type": "agent_unit", "unitId": h[0], "agentId": a}, "observedAt": [self.pool(op)], "explanation": f'{self.tag(r)}: observation ({r["verdict"]}; {why}); received {rec_q["source"]} "{clip(rec_q["quote"], 140)}"{self.parts_note(hits)}'})
                elif cps:
                    hits, how = self.label_unit(r, cps[-1], a)
                    if hits:
                        self.stats["evidence_mapped"] += 1
                        pools[cps[-1]] = f"{self.tag(r)}: observation ({r['verdict']}; {how})"
                        for h in hits:
                            matches.append({"unit": {"type": "agent_unit", "unitId": h[0], "agentId": a}, "observedAt": [self.pool(cps[-1])], "explanation": f"{self.tag(r)}: observation ({r['verdict']}, not counted as an issue); {how}"})
                continue
            if r.get("deadline_unresolved") and r["verdict"] == "unknown":
                text = f"{self.tag(r)}: {r.get('reason') or 'hand-off deadline is unresolved'}; no point boundary was inferred"
                failures.append({"type": "temporal_scope", "explanation": text})
                self.conversion_fallbacks.append({"rule_id": rule["id"], "kind": "unresolved_handoff_deadline", "explanation": text})
                continue
            if not cps:
                text = f"{self.tag(r)}: no model call of the consumer in the hand-off window"
                failures.append({"type": "temporal_scope", "explanation": text})
                self.conversion_fallbacks.append({"rule_id": rule["id"], "kind": "unresolved_handoff_checkpoint", "explanation": text})
                continue
            ev = r.get("evidence") or {}
            dl = r.get("deadline_operation")
            text = (
                f"{self.tag(r)}: {r['verdict']}" + (f" ({r.get('reason')})" if r.get("reason") else "") + "; " + "; ".join(self.clause_lines(rule, r))
                + (f"; deadline for {a}: {dl}" if dl else f"; deadline for {a}: no such event recorded, so the end of the trace is taken")
            )
            if r["level"] == "issue":
                if self.partly(cps[-1]):
                    text = f"{text}; {self.PARTLY}"
                    pools[cps[-1]] = text
                    unknown.append({"pool": self.pool(cps[-1]), "explanation": text})
                else:
                    pools[cps[-1]] = text
                    missing.append({"pool": self.pool(cps[-1]), "explanation": text})
            elif r["level"] == "unknown":
                pools[cps[-1]] = text
                unknown.append({"pool": self.pool(cps[-1]), "explanation": text})
            else:
                rec_q = (ev.get("received") or [None])[0]
                got = None
                if rec_q and rec_q.get("source_at"):
                    op = rec_q["source_at"][-1]
                    got = self.locate_quote(op, a, rec_q["source"], rec_q["span"], rule["id"], rec_q.get("quote"))
                if got:
                    hits, held_as = got
                    pools[op] = text
                    for h in hits:
                        matches.append({"unit": {"type": "agent_unit", "unitId": h[0], "agentId": a}, "observedAt": [self.pool(op)], "explanation": f'{self.tag(r)} received {rec_q["source"]} "{clip(rec_q["quote"], 140)}"{self.held_note(held_as, rec_q["source"])}{self.parts_note(hits)} ' + ("by the end of the trace (the deadline event never occurred)" if r.get("deadline_unresolved") else "by the deadline")})
                elif (lab_hit := self.label_unit(r, cps[-1], a))[0]:
                    self.stats["evidence_mapped"] += 1
                    pools[cps[-1]] = text
                    for h in lab_hit[0]:
                        matches.append({"unit": {"type": "agent_unit", "unitId": h[0], "agentId": a}, "observedAt": [self.pool(cps[-1])], "explanation": f"{self.tag(r)}: {r['verdict']}; {lab_hit[1]}"})
                else:
                    text = f"{self.tag(r)}: {r['verdict']}, but the received text could not be mapped to a unique unit"
                    pools[cps[-1]] = text
                    unknown.append({"pool": self.pool(cps[-1]), "explanation": text})
                    self.conversion_fallbacks.append({"rule_id": rule["id"], "kind": "unmapped_handoff_checkpoint", "operation_id": cps[-1], "explanation": text})
            for p in ev.get("produced") or []:
                if not p.get("span"):
                    continue
                prod = self.ctx.authored_by(p["source"])
                first = self.ctx.written_op(p["source"])
                for c in self.t.calls_of.get(prod, []):
                    if self.t.idx[c] > self.t.idx[first] and p["source"] in self.ctx.inputs_at(c):
                        hs = self.find_quote_units(c, prod, p["source"], p["span"])
                        for h in hs:
                            if (prod, h[0]) not in seen_support:
                                seen_support.add((prod, h[0]))
                                supporting.append({"unit": {"type": "agent_unit", "unitId": h[0], "agentId": prod}, "observedAt": [self.pool(c)], "explanation": f'Producer {prod} states the product: {p["source"]} "{clip(p["quote"], 140)}"{self.parts_note(hs)}'})
                        break
        merged = {}
        for m in matches:
            k = (m["unit"]["agentId"], m["unit"]["unitId"])
            if k in merged:
                merged[k]["observedAt"] += [o for o in m["observedAt"] if o not in merged[k]["observedAt"]]
            else:
                merged[k] = m
        resolved = {(p["pool"]["operationId"]) for p in missing + unknown} | {o["operationId"] for m in merged.values() for o in m["observedAt"]}
        supporting = [s for s in supporting if s["observedAt"][0]["operationId"] not in resolved]
        scope = self.checkpoints_scope(pools, "", persistent=False)
        return {"resolvedTemporalScope": scope, "supporting": supporting, "failures": failures, "result": {"type": "point", "matches": list(merged.values()), "unknownAt": unknown, "missingAt": missing}}

    def ev_exclusion(self, rule: dict, recs: list[dict], lim: list[str], notes: list[str]) -> dict:
        after_op = (rule.get("resolved") or {}).get("after_issue", {}).get("operation")
        issue_start = self.t.idx[after_op or rule["source"]["issued_at"]]
        pools, occ = {}, {}
        for r in recs:
            a = r["agent_id"]
            if r["level"] == "observation" or r["verdict"] == "not_applicable":
                continue
            cps = r.get("checkpoints") or [c for c in self.t.calls_of.get(a, []) if self.t.idx[c] >= issue_start]
            for c in cps:
                pools[c] = f"{self.t.actor(c)}'s model-call input at {c} (checkpoint)."
            if r["level"] != "issue":
                continue
            for item in r.get("occurrences") or []:
                c, src = item["operation_id"], item["source"]
                if item.get("span") is None:
                    sp = (0, len(self.t.text(src)))
                    hit = self.find_unit(c, a, src, sp, whole=True)
                    # A prohibited document is often held as several units, none holding half of it. Every unit that
                    # holds raw text of the document is then a prohibited occurrence, and all of them are cited.
                    hits = [hit] if hit else self.find_units(c, a, src, sp, min_cover=0.0)
                else:
                    # A prohibited segment that runs over several units is cited in all of them.
                    hits = self.find_quote_units(c, a, src, tuple(item["span"]), what="identity")
                if hits:
                    self.stats["evidence_mapped"] += 1
                for hit in hits:
                    o = occ.setdefault(
                        (a, hit[0]),
                        {"unit": {"type": "agent_unit", "unitId": hit[0], "agentId": a}, "observedAt": [], "relatedOperations": [], "explanation": ""},
                    )
                    p_ref = self.pool(c)
                    if p_ref not in o["observedAt"]:
                        o["observedAt"].append(p_ref)
                    origin_op = item.get("origin_operation_id")
                    if origin_op:
                        op_ref = {"operationId": origin_op, "agentId": self.t.actor(origin_op)}
                        if op_ref not in o["relatedOperations"]:
                            o["relatedOperations"].append(op_ref)
                    if not o["explanation"]:
                        o["explanation"] = f"{self.tag(r)}: prohibited content from `{item.get('source_label') or src}` present in model-call input (matches {item.get('patterns')});"
                if not hits:
                    self.stats["evidence_omitted"] += 1
                    self.omitted.append(f"{rule['id']}: prohibited occurrence at {c} for {a} ({src}): no unique unit")
                    lim.append(f"{self.tag(r)}: prohibited source {src} present in {c}, but could not be mapped to a unique context unit")
        partial = sorted((c for c in pools if self.partly(c)), key=lambda o: self.t.idx[o])
        if partial:
            lim.append(f"The input of {len(partial)} checked model call(s) was only partly recorded ({', '.join(partial[:12])}{', ...' if len(partial) > 12 else ''}); prohibited content could be in the unrecorded part, so its absence there is not established.")
        scope = self.checkpoints_scope(pools, "Checkpoints: model calls of governed agents from the start point (the issue point, or the resolved `after` event where the rule has one); violations cite restricted-source Context Units present in `operation_input`.")
        return {"resolvedTemporalScope": scope, "result": {"occurrences": list(occ.values())}}

    def chain_desc(self, r: dict) -> str:
        roles, agents = r.get("chain_roles") or [], r.get("chain_agents") or []
        return " -> ".join(f"{role} ({', '.join(ag) or 'no agent'})" for role, ag in zip(roles, agents))

    def ev_preservation(self, rule: dict, recs: list[dict], lim: list[str], notes: list[str], relay: list[str] | None = None) -> dict:
        pools, comps = {}, []
        relay = [] if relay is None else relay
        issued = rule["source"]["issued_at"]
        issue_start = self.t.idx[issued]
        for r in recs:
            if r["verdict"] == "not_applicable":
                continue
            ev = r.get("evidence") or {}
            for h in ev.get("hops", []):
                frm, to = r["chain_agents"][h["hop"] - 1], r["chain_agents"][h["hop"]]
                roles = r.get("chain_roles") or []
                hop_s = f"hop {h['hop']} ({roles[h['hop'] - 1] if roles else 'sender'} {', '.join(frm)} -> {roles[h['hop']] if roles else 'receiver'} {', '.join(to)})"
                if h["clauses"] and all(c["status"] == "not_passed" for c in h["clauses"]):
                    # D7: the chain stops here. Nothing sent on this hop carries the unit, so there is nothing to compare;
                    # whether the receiver got the clauses some other way is a question for the delivery and hand-off rules.
                    texts = h.get("texts_on_hop")
                    sent = (
                        f"no message from {', '.join(frm)} to {', '.join(to)} after {issued} was recorded"
                        if texts is not None and not texts
                        else f"the text(s) sent on it ({', '.join(texts[:8])}{', ...' if len(texts) > 8 else ''}) do not carry the unit"
                        if texts
                        else "no text sent on it carries the unit"
                    )
                    relay.append(
                        f"{self.tag(r)}, chain {self.chain_desc(r)}: nothing was relayed on {hop_s}: {sent}. "
                        f"The comparison of clauses {[c['n'] for c in h['clauses']]} ends at the hop before."
                    )
                    continue
                chain_upto_sender = {a for pos in r["chain_agents"][: h["hop"]] for a in pos}
                before, before_parts = None, []
                for c in sorted((c for a in frm for c in self.t.calls_of.get(a, []) if self.t.idx[c] >= issue_start), key=lambda o: self.t.idx[o]):
                    hits, _, _ = self.identity_units(rule, c, self.t.actor(c))
                    if hits:
                        before, before_parts = (c, hits[0][0]), hits
                        break
                prev = {c["n"]: c for hh in ev.get("hops", []) if hh["hop"] == h["hop"] - 1 for c in hh["clauses"]}
                hop_before, hop_before_parts = before, before_parts
                for c in h["clauses"]:
                    st = c["status"]
                    label = f'{hop_s} clause {c["n"]} "{clip(self.clause_text(rule, c["n"]), 100)}": {st}'
                    # A reworded clause that materiality judged covered or narrowed (level none or observation) is not an
                    # issue, so it is compared as preserved and the explanation says how it differs. A reworded clause of
                    # a record whose level is unknown is compared as unknown; only an issue is distorted.
                    accepted = st == "altered" and r["level"] in ("none", "observation")
                    if st == "not_passed":
                        notes.append(f"{self.tag(r)} {label} (nothing relayed for this clause on this hop; not compared)")
                        continue
                    if st == "dropped" and r["level"] in ("none", "observation"):
                        notes.append(f"{self.tag(r)} {label} (left out of the relayed text, but materiality judged it not lost: {r['verdict']}, level {r['level']}; not compared)")
                        continue
                    before, before_parts = hop_before, hop_before_parts
                    pc = prev.get(c["n"])
                    if before is None and pc and pc.get("quote"):
                        for x in sorted((x for a in frm for x in self.t.calls_of.get(a, []) if pc["source"] in self.ctx.inputs_at(x)), key=lambda o: self.t.idx[o]):
                            hh = self.find_quote_units(x, self.t.actor(x), pc["source"], pc["span"])
                            if hh:
                                before, before_parts = (x, hh[0][0]), hh
                                break
                    if before is None:
                        # Last resort: the sender's unit that holds the clause text itself. The unit that carries the
                        # whole issued text is sometimes not unique in the sender's input (e.g. a document read in parts).
                        rc = next((k for k in rule.get("clauses") or [] if k.get("n") == c["n"] and k.get("source") and k.get("span")), None)
                        if rc:
                            for x in sorted((x for a in frm for x in self.t.calls_of.get(a, []) if rc["source"] in self.ctx.inputs_at(x)), key=lambda o: self.t.idx[o]):
                                hh = self.find_quote_units(x, self.t.actor(x), rc["source"], tuple(rc["span"]))
                                if hh:
                                    before, before_parts = (x, hh[0][0]), hh
                                    break
                    origin = False
                    if before is None:
                        # The sender may hold no copy that can be told apart: the clause was dropped or reworded on the
                        # way, the sender wrote from other text, or the chain starts at a role that received the text in
                        # other words. The comparison then starts from the text as it was issued, at the first model
                        # call of an agent of this chain (the sender or an agent before it) that holds it; an agent
                        # outside the chain is never cited (E6).
                        rc = next((k for k in rule.get("clauses") or [] if k.get("n") == c["n"] and k.get("source") and k.get("span")), None)
                        for x in sorted((x for a in chain_upto_sender for x in self.t.calls_of.get(a, []) if self.t.idx[x] >= issue_start), key=lambda o: self.t.idx[o]):
                            hh, _, _ = self.identity_units(rule, x, self.t.actor(x))
                            if not hh and rc and rc["source"] in self.ctx.inputs_at(x):
                                hh = self.find_quote_units(x, self.t.actor(x), rc["source"], tuple(rc["span"]))
                            if hh:
                                before, before_parts, origin = (x, hh[0][0]), hh, True
                                break
                    if not before:
                        (lim if r["level"] == "issue" else notes).append(f"{self.tag(r)} {label}: the sender's copy of the clause could not be identified in the inputs of this chain's agents, so no comparison is shown")
                        self.stats["evidence_omitted"] += 1
                        self.omitted.append(f"{rule['id']}: {label}: no sender unit carrying the rule's unit on hop {h['hop']} among the chain's agents")
                        continue
                    comp: dict = {"before": {"unit": {"type": "agent_unit", "unitId": before[1], "agentId": self.t.actor(before[0])}, "pool": self.pool(before[0])}}
                    before_note = f"; the sender's copy is held as {len(before_parts)} units ({', '.join(x[0] for x in before_parts)}), compared from the first" if len(before_parts) > 1 else ""
                    if origin:
                        before_note += f"; compared with the text as issued, held by {self.t.actor(before[0])} at {before[0]}, because the sender's own copy could not be identified"
                    if st == "dropped":
                        outcome = "removed" if r["level"] == "issue" else "unknown"
                        comp.update(
                            outcome=outcome,
                            explanation=f"{self.tag(r)} {label} (left out of the relayed text); searched {c.get('search_terms')}{before_note}"
                            + ("" if outcome == "removed" else f"; materiality could not decide whether this matters (level {r['level']})"),
                        )
                        pools[before[0]] = f"Input holding the issued text at {before[0]}." if origin else f"Sender input at {before[0]}."
                        comps.append(comp)
                        continue
                    afters, elsewhere = [], False
                    for x in sorted((x for a in to for x in self.t.calls_of.get(a, []) if c["source"] in self.ctx.inputs_at(x)), key=lambda o: self.t.idx[o]):
                        hh = self.find_quote_units(x, self.t.actor(x), c["source"], c["span"])
                        if hh:
                            afters = [(x, u[0]) for u in hh]
                            break
                    if not afters:
                        # The receiver may have made no model call after the text was sent, so no input of the
                        # receiver holds it. The relayed text is then shown where it is first held by the sender or the
                        # receiver of this hop (usually the sender's next call), and the explanation says so.
                        for x in sorted((x for a in list(frm) + list(to) for x in self.t.calls_of.get(a, []) if c["source"] in self.ctx.inputs_at(x)), key=lambda o: self.t.idx[o]):
                            hh = self.find_quote_units(x, self.t.actor(x), c["source"], c["span"])
                            if hh:
                                afters, elsewhere = [(x, u[0]) for u in hh], True
                                break
                    if not afters:
                        (lim if r["level"] == "issue" else notes).append(f"{self.tag(r)} {label}: the receiver's copy of the relayed text could not be identified")
                        self.stats["evidence_omitted"] += 1
                        self.omitted.append(f"{rule['id']}: {label}: no receiver unit for {c['source']}")
                        continue
                    self.stats["evidence_mapped"] += 1
                    outcome = "preserved" if st == "preserved" or accepted else ("distorted" if r["level"] == "issue" else "unknown")
                    for x, uid in afters:
                        cp = dict(comp)
                        cp.update(
                            after={"unit": {"type": "agent_unit", "unitId": uid, "agentId": self.t.actor(x)}, "pool": self.pool(x)},
                            outcome=outcome,
                            explanation=f'{self.tag(r)} {label}: {c["source"]} "{clip(c["quote"], 140)}"'
                            + (f" ({c['change']})" if c.get("change") else "")
                            + (f"; reworded, not counted as an issue ({self.verdict_words(r)}, level {r['level']})" if accepted else "")
                            + (f"; reworded, and materiality could not decide whether this matters (level {r['level']})" if outcome == "unknown" else "")
                            + (f"; the relayed text is held as {len(afters)} units ({', '.join(u for _, u in afters)}), this is {uid}" if len(afters) > 1 else "")
                            + (f"; no model call of the receiver holds the relayed text, so it is shown in {self.t.actor(x)}'s input at {x}" if elsewhere else "")
                            + before_note,
                        )
                        comps.append(cp)
                    pools[afters[0][0]] = f"Input holding the relayed text at {afters[0][0]}." if elsewhere else f"Receiver input at {afters[0][0]}."
                    pools[before[0]] = f"Input holding the issued text at {before[0]}." if origin else f"Sender input at {before[0]}."
        for comp in comps:
            if comp.get("outcome") == "removed" and any(self.partly(c) and self.t.actor(c) == comp["before"]["unit"]["agentId"] for c in pools):
                comp["outcome"] = "unknown"
                comp["explanation"] += f"; {self.PARTLY}"
        scope = self.checkpoints_scope(pools, "", persistent=False)
        return {"resolvedTemporalScope": scope, "result": {"comparisons": comps}}

    def run(self):
        rules, evals = [], []
        skipped = {
            "consolidated_co_presence_templates": 0,
            "synthetic_initial_prompt": 0,
            "all_not_applicable": 0,
        }
        for r in self.an["rules"]:
            if r["template"] == "co_presence":
                skipped["consolidated_co_presence_templates"] += 1
            elif r.get("synthetic"):
                skipped["synthetic_initial_prompt"] += 1
        for rid, rule in self.all_rules.items():
            if rule["template"] == "co_presence" or rule.get("synthetic") or rid not in self.ev_rule:
                continue
            recs = self.records[rid]
            if recs and all(r["verdict"] == "not_applicable" for r in recs):
                skipped["all_not_applicable"] += 1
                self.skipped_not_applicable.append(
                    {
                        "rule_id": rid,
                        "template": rule["template"],
                        "statement": rule["statement"],
                        "reasons": sorted({r.get("reason") or "not_applicable" for r in recs}),
                    }
                )
                continue
            rules.append(self.rule_json(rule))
            evals.append(self.evaluation(rule))

        red_rule, con_rule = built_in_co_presence_rules(self, ALL_ROLES)
        red_eval, con_eval = co_presence_evaluations(self, load, norm_ws, clip, stable)
        rules.extend([red_rule, con_rule])
        evals.extend([red_eval, con_eval])
        return rules, evals, skipped


def split_mismatches(mismatch: list[dict]) -> tuple[list[dict], list[dict]]:
    """(tolerated, blocking): only a resolved `pass` written `unknown` is tolerated (less certainty, nothing hidden).
    Everything else, including a written verdict more favourable than the resolved one, blocks the export."""
    weaker = [m for m in mismatch if (m["target_verdict"], m["written_verdict"]) == ("pass", "unknown")]
    return weaker, [m for m in mismatch if m not in weaker]


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("root", type=Path)
    ap.add_argument("--guide-dir", type=Path, help="Directory containing context_states.json and operations.json")
    ap.add_argument("--out-dir", type=Path)
    ap.add_argument("--c2", type=Path)
    ap.add_argument("--allow-mismatch", action="store_true", help="exit 0 even if a written verdict differs from the resolved one and an issue verdict is involved, or is more favourable than it")
    ap.add_argument("--allow-missing-materiality", action="store_true", help="export although some records lack a required materiality label (they are flagged in the explanation and limitations)")
    args = ap.parse_args()

    root = args.root.resolve()
    out = (args.out_dir or (root / "output/guide")).resolve()
    guide_dir = (args.guide_dir or (root / "output/guide" if (root / "output/guide/context_states.json").exists() else out)).resolve()
    conv = Converter(root, args.c2 or (root / "work/c2"), guide_dir)
    if conv.materiality_missing and not args.allow_missing_materiality:
        print(
            f"ERROR: {len(conv.materiality_missing)} record(s) of output/evaluation_analysis.json lack a required materiality label, so their "
            "verdicts have not been through the materiality test. Label them (c2_materiality.py packets, author, review) and resolve again, "
            "or pass --allow-missing-materiality to export them flagged: " + ", ".join(conv.materiality_missing),
            file=sys.stderr,
        )
        return 2
    rules, evals, skipped = conv.run()
    dump(out / "diagnostic_rules.json", rules)
    dump(out / "diagnostic_evaluations.json", evals)
    report = {
        "rules": len(rules),
        "concerns": dict(Counter(r["concern"] for r in rules)),
        "skipped": skipped,
        "skipped_not_applicable_rules": conv.skipped_not_applicable,
        "verdicts": dict(Counter(e["verdict"] for e in evals)),
        # Collapsed rules cannot fail by construction (the source sits in the agent's initial prompt), and how many
        # of them an author writes varies. Report them apart so pass rates can be compared between runs.
        "cannot_fail_rules": sorted(r for r, x in conv.all_rules.items() if x.get("_collapsed") and r in conv.ev_rule),
        "verdicts_excluding_cannot_fail": dict(Counter(e["verdict"] for e in evals if not conv.all_rules.get(e["ruleId"], {}).get("_collapsed"))),
        "observation_passes": sum(1 for e in evals if e["verdict"] == "pass" and e["summary"].startswith("Observation")),
        "evidence": dict(conv.stats),
        "omitted": conv.omitted,
        "conversion_fallbacks": conv.conversion_fallbacks,
        "verdict_mismatches": conv.mismatch,
        "materiality_missing_records": conv.materiality_missing,
        "sources": dict(Counter(r["source"]["type"] + "/" + r["source"]["authority"] for r in rules)),
    }
    dump(out / "diagnostic_conversion_report.json", report)
    print(json.dumps({k: v for k, v in report.items() if k not in ("omitted", "skipped_not_applicable_rules")}, indent=1))
    # The export must report the resolved verdict, not change it. The wire format ties the verdict to the cited
    # evidence, so a verdict whose evidence could not be cited is written as `unknown`. Only that direction is
    # tolerated: a resolved `pass` written `unknown`. A written verdict more favourable than the resolved one
    # (`unknown` written `pass`, `issue` written anything else), or one that adds an issue, needs a decision.
    rank = {"pass": 0, "unknown": 1, "issue": 2}
    weaker, hides = split_mismatches(conv.mismatch)
    if weaker:
        # A pass (or observation) shown as `unknown` hides no issue and adds none: the frontend only shows less
        # certainty than the analysis has. That needs no decision, but it must be reported.
        print(f"NOTE: {len(weaker)} resolved pass verdict(s) are written as `unknown` because their evidence could not be cited; list them in the run report: " + ", ".join(m["rule_id"] for m in weaker), file=sys.stderr)
    if hides and not args.allow_mismatch:
        more = [m for m in hides if rank[m["written_verdict"]] < rank[m["target_verdict"]]]
        print(
            f"ERROR: {len(hides)} written verdict(s) differ from the resolved ones"
            + (f" ({len(more)} more favourable than resolved)" if more else "")
            + " and are not a resolved pass written as unknown (see verdict_mismatches and omitted in the report): "
            + ", ".join(f"{m['rule_id']} ({m['target_verdict']} -> {m['written_verdict']})" for m in hides),
            file=sys.stderr,
        )
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
