"""Shared helpers and `Ctx` for Stage C2 (`analysis-v0.14`, model-neutral `.json` filenames)."""
from __future__ import annotations

import argparse
import re
import sys
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from c1_common import Trace, dump, load, locate, packet_registry  # noqa: E402, F401
from common import sha256_file as sha  # noqa: E402, F401

FULL_TEXT_LIMIT = 6000
OMIT_KINDS = {"tooldef"}
CLAUSE_STATUS = {
    "delivery": ("present", "altered", "absent"),
    "handoff": ("present", "altered", "absent"),
    "preservation": ("preserved", "altered", "dropped", "not_passed"),
}
NEGATIVE_VERDICTS = {"absent", "altered", "violated", "late", "dropped"}
LEVEL_ORDER = {"issue": 3, "unknown": 2, "observation": 1, "none": 0}
# Longest quote a C2 answer or materiality label may cite. The guides ask for the shortest passage that establishes
# the clause (normally one sentence); a long quote spreads over several context units and hides which part matters.
QUOTE_MAX = 500


def quote_limit(clause_text: str | None = None) -> int:
    """The longest quote accepted for a clause: `QUOTE_MAX`, or three times the clause for a long clause."""
    return max(QUOTE_MAX, 3 * len(clause_text or ""))


def timing_gaps(ctx, rec: dict, clauses: list[dict]) -> dict[int, list[str]]:
    """Where each `present` clause of a delivery record is missing: the checkpoints whose input does not hold its quote.

    A clause held from a later checkpoint on (`late`), or held and then lost (`dropped`), is absent at these
    checkpoints, so its absence there goes through the materiality test like an `absent` clause. A checkpoint whose
    input was only partly recorded is left out: there the quote could be in the part that was not recorded.
    """
    if rec.get("template") != "delivery":
        return {}
    cps = rec.get("checkpoints") or []
    out: dict[int, list[str]] = {}
    for c in clauses:
        if c.get("status") != "present":
            continue
        at = set(c.get("quote_at") or [])
        gaps = [x for x in cps if x not in at and not ctx.partly(x)]
        if gaps:
            out[c["n"]] = gaps
    return out


def fully_recorded(ctx, cps: list[str]) -> list[str]:
    """The checkpoints whose input was recorded in full (where a clause can be shown to be missing)."""
    return [c for c in cps if not ctx.partly(c)]


def common_args(ap: argparse.ArgumentParser) -> argparse.ArgumentParser:
    ap.add_argument("root", type=Path)
    ap.add_argument("--c2", type=Path, help="C2 work directory (default <root>/work/c2)")
    ap.add_argument("--suffix", default=".json", help="answer file suffix (default .json)")
    return ap


def c2_dir(args: argparse.Namespace) -> Path:
    return (args.c2 or (args.root / "work/c2")).resolve()


def written_index(trace: Trace) -> dict[tuple[str, str], set[str]]:
    """Texts an agent wrote that are recorded only as later input (HyperAgent), as `(writing call, agent)` -> texts.

    They stand in for the missing output occurrence wherever authored texts are looked up (`Ctx.authored_outputs`).
    Empty for a Codex trace, whose texts have output occurrences.
    """
    out: dict[tuple[str, str], set[str]] = defaultdict(set)
    for sh in trace.by_short:
        w = trace.written_at(sh)
        if w:
            out[(w[1], w[0])].add(trace.twin_of.get(sh, sh))
    return out


class Ctx:
    """Trace + rule analysis + derived indexes shared across Stage C2 scripts."""

    def __init__(self, root: Path, analysis_path: Path):
        self.root = Path(root).resolve()
        self.trace = Trace(self.root)
        self.reg = packet_registry(self.root)
        self.analysis_path = Path(analysis_path).resolve()
        self.analysis = load(self.analysis_path)
        self.rules = {r["id"]: r for r in self.analysis["rules"]}
        t = self.trace
        self.out_at: dict[tuple[str, str], set[str]] = defaultdict(set)
        for s in t.inv["sources"]:
            sh = t.short[s["source_id"]]
            dec = t.twin_of.get(sh, sh)
            for o in s["occurrences"]:
                if o["location"] == "output":
                    self.out_at[(o["operation_id"], o["agent_id"])].add(dec)
        self.written = written_index(t)

    def authored_by(self, source: str) -> str | None:
        _, op = self.trace.producer(source)
        return self.trace.actor(op) if op else None

    def partly(self, oid: str) -> bool:
        """Whether the recorded input of a model call is incomplete (`input_assembly.effective_input_complete` is false).

        Text found in such an input is evidence that it was there. Text not found is not evidence that it was absent.
        """
        return (self.trace.op.get(oid, {}).get("input_assembly") or {}).get("effective_input_complete") is False

    def inputs_at(self, oid: str) -> set[str]:
        return set(self.trace.input_sources.get(oid, []))

    def delivered_to(self, agent: str, until_idx: int | None = None) -> list[tuple[str, str, str]]:
        out = []
        for o in self.trace.deliveries_to(agent):
            if until_idx is not None and self.trace.idx[o["operation_id"]] > until_idx:
                continue
            for s in sorted(self.out_at.get((o["operation_id"], agent), [])):
                if self.trace.kind.get(s) != "empty":
                    out.append((o["operation_id"], o["actor"]["agent_id"], s))
        return out

    def sent_by(self, agents: set[str], receivers: set[str] | None = None) -> list[tuple[str, str, str, str]]:
        out = []
        for o in self.trace.ops:
            if o["operation_type"] != "message_send" or o["actor"]["agent_id"] not in agents:
                continue
            for r in o.get("receivers", []):
                ra = r.get("agent_id")
                if receivers is not None and ra not in receivers:
                    continue
                for s in sorted(self.out_at.get((o["operation_id"], ra), [])):
                    out.append((o["operation_id"], o["actor"]["agent_id"], ra, s))
        return out

    def authored_outputs(self, agents: set[str]) -> list[tuple[str, str, str]]:
        out = []
        for o in self.trace.ops:
            a = o["actor"]["agent_id"]
            if a not in agents:
                continue
            key = (o["operation_id"], a)
            for s in sorted(self.out_at.get(key, set()) | self.written.get(key, set())):
                if self.trace.kind.get(s) in {"prose", "patch", "delegation"} and self.authored_by(s) == a:
                    out.append((o["operation_id"], a, s))
        return out

    def written_op(self, source: str) -> str | None:
        """The operation at which a text came into being: the call that wrote it when the trace records it only as
        later input (`written_at`), else its first recorded occurrence."""
        w = self.trace.written_at(source)
        return w[1] if w else self.trace.first_occurrence(source)

    def delivery_checkpoints(self, rule: dict, agent: str) -> tuple[list[str], str | None]:
        t = self.trace
        start = t.idx[rule["source"]["issued_at"]]
        by = rule.get("resolved", {}).get("by_after_issue")
        if by:
            op = by["per_agent"].get(agent) if agent in by["per_agent"] else by["operation"]
            if op is None:
                return [], f"`by` event {by['event']} not recorded at or after {by['issue_operation']}"
            start = t.idx[op]
        cps = [c for c in t.calls_of.get(agent, []) if t.idx[c] >= start]
        return cps, (None if cps else "no model call of this agent at or after the start point")

    def active_since_issue(self, rule: dict, agent: str) -> bool:
        """True when the agent has a model call at or after the operation that issued the rule."""
        t = self.trace
        start = t.idx[rule["source"]["issued_at"]]
        return any(t.idx[c] >= start for c in t.calls_of.get(agent, []))

    def handoff_window(self, rule: dict, consumer: str) -> tuple[list[str], str | None, bool]:
        t = self.trace
        res = rule["resolved"]
        ev = res.get("deadline_after_issue") or {}
        dl = ev.get("per_agent", {}).get(consumer) if consumer in ev.get("per_agent", {}) else ev.get("operation")
        unresolved = bool(res.get("deadline_unresolved")) or dl is None
        start = t.idx[rule["source"]["issued_at"]]
        end = t.idx[dl] if dl else len(t.ops)
        cps = [c for c in t.calls_of.get(consumer, []) if start <= t.idx[c] <= end]
        return cps, dl, unresolved

    def sources_at(self, checkpoints: list[str]) -> dict[str, list[str]]:
        out: dict[str, list[str]] = defaultdict(list)
        for c in checkpoints:
            for s in sorted(self.inputs_at(c)):
                out[s].append(c)
        return dict(out)

    def source_entry(self, source: str, present_at=None, full: bool | None = None, **extra) -> dict:
        t = self.trace
        text = t.text(source)
        kind = t.kind.get(source)
        inline = (len(text) <= FULL_TEXT_LIMIT and kind not in OMIT_KINDS) if full is None else full
        first = next((ln.strip() for ln in text.splitlines() if ln.strip()), "")[:160]
        e: dict = {"source": source, "kind": kind, "chars": len(text), "first_line": first, **extra}
        if present_at is not None:
            e["present_at"] = present_at
        if inline:
            e["text"] = text
        else:
            e["text_omitted"] = (
                "harness tool definition" if kind in OMIT_KINDS else f"longer than {FULL_TEXT_LIMIT} characters"
            ) + "; not shown, but covered by the term search"
        return e

    def quote_in(self, source: str, quote: str) -> list[tuple[int, int]]:
        if source not in self.trace.by_short:
            return []
        return locate(self.trace.text(source), quote)

    def term_hits(self, terms: list[str], sources, limit: int = 10) -> list[dict]:
        hits = []
        for term in terms:
            words = [re.escape(w) for w in str(term).split()]
            if not words:
                continue
            pat = re.compile(r"(?<!\w)" + r"\s+".join(words) + r"(?!\w)", re.I)  # whole words: "READY" is not in "already"
            n = 0
            for s in sorted(set(sources)):
                text = self.trace.text(s)
                for m in pat.finditer(text):
                    a = max(0, m.start() - 40)
                    hits.append({"term": term, "source": s, "offset": m.start(), "context": re.sub(r"\s+", " ", text[a:a + 80])})
                    n += 1
                    if n >= limit:
                        break
                if n >= limit:
                    break
        return hits

    def quote_coverage(self, quote: str, checkpoints: list[str]) -> list[str]:
        return [c for c in checkpoints if any(locate(self.trace.text(s), quote) for s in self.inputs_at(c))]


def lookup_path(c2: Path) -> Path:
    return c2 / "lookup.json"


def load_ctx(root: Path, c2: Path) -> tuple[Ctx, dict]:
    lk = load(lookup_path(c2))
    ap = Path(lk["analysis"])
    return Ctx(root, ap if ap.is_absolute() else (Path(root) / ap)), lk
