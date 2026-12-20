#!/usr/bin/env python3
"""Resolve Stage B1 model attribution outputs into assembler decisions and `output/links.json` (`analysis-v0.14`).

Usage:
  python3 workflows/analysis-v0.14/skills/b1-unit-attribution/scripts/b1_resolve.py <run_root>
      [--overrides work/outputs/review.json] [--resegment work/outputs/reseg.json] [--escalations work/escalations.json]
"""
from __future__ import annotations

import argparse
import json
import random
import re
import sys
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))  # shared workflow scripts
from common import SEG_ID, Ctx, dump_json, load_json  # noqa: E402


def slug(text: str, limit: int = 60) -> str:
    s = re.sub(r"[^A-Za-z0-9]+", "-", text.lower()).strip("-")
    return s[:limit].rstrip("-") or "unit"


def esc(s: str) -> str:
    return json.dumps(s, ensure_ascii=False)[1:-1]


# A JSON-escaped line break: an odd run of backslashes before `n` (`\\n` is an escaped backslash followed by `n`).
ESCAPED_NL = re.compile(r"(?<!\\)(?:\\\\)*\\n")
SENTENCE_MARK = re.compile(r"[.!?]+")
LIST_NUMBER = re.compile(r"(?:^|(?<=[\s+\-*>(#])|(?<=\\n))\d{1,3}$")
CLAUSE_END = re.compile(r"[;:,](?=\s)")
JSON_QUOTE = re.compile(r'(?<!\\)(?:\\\\)*"')  # an unescaped `"` (after an even run of backslashes)


def sentence_ends(text: str):
    """`(end, next_start)` for each sentence end in `text`.

    A sentence ends at `.`, `!` or `?` followed by the end of the text, a JSON-escaped line break or quote, or by
    space and then a character that can begin a sentence (not a lower-case letter or a digit, so `pp. 12`, `e.g. the`
    and `vs. that` do not end one). The period of a list number (`1. Inspect`) and of `e.g.` / `i.e.` never does.
    """
    n = len(text)
    for m in SENTENCE_MARK.finditer(text):
        j = m.end()
        before = text[max(0, m.start() - 12):m.start()]
        if m.group() == "." and (LIST_NUMBER.search(before) or before.lower().endswith(("e.g", "i.e"))):
            continue
        if j == n or text.startswith("\\n", j) or text.startswith('"', j) or text.startswith('\\"', j):
            yield j, j
            continue
        if not text[j].isspace():
            continue
        k = j
        while k < n and text[k].isspace():
            k += 1
        if k == n or not (text[k].islower() or text[k].isdigit()):
            yield j, k


def statement_bounds(text: str) -> tuple[list[int], list[int]]:
    """Offsets where a statement may start, and where one may end, in `text` (both sorted).

    Boundaries are line breaks, JSON-escaped line breaks, sentence ends and, in a JSON text, the quotes that open and
    close each string, so that a passage of a JSON payload never takes in the keys and brackets around its string.
    """
    starts, ends = {0}, {len(text)}
    for i, ch in enumerate(text):
        if ch == "\n":
            ends.add(i)
            starts.add(i + 1)
    for m in ESCAPED_NL.finditer(text):
        ends.add(m.end() - 2)
        starts.add(m.end())
    if text.lstrip()[:1] in ("{", "["):
        for m in JSON_QUOTE.finditer(text):
            q = m.end() - 1
            ends.add(q)
            starts.add(q + 1)
    for end, nxt in sentence_ends(text):
        ends.add(end)
        starts.add(nxt)
    return sorted(starts), sorted(ends)


def trim(text: str, s: int, e: int) -> tuple[int, int]:
    while s < e and text[s].isspace():
        s += 1
    while e > s and text[e - 1].isspace():
        e -= 1
    return s, e


def carve_spans(text: str, quotes: list[tuple[int, int]]) -> list[tuple[int, int, list[tuple[int, int]]]]:
    """Non-overlapping carves `(start, end, quotes in it)` for the quoted spans of one unsegmented text, in text order.

    Quotes whose own spans overlap form one carve. Each carve is its quotes widened to the enclosing statement
    (`statement_bounds`). Where two carves would then overlap, both quotes lie in one statement; it is cut between
    them, after the last clause mark (`;`, `:` or `,`) or else the last space before the second quote.
    """
    from bisect import bisect_left, bisect_right

    groups: list[list] = []  # [core_start, core_end, members]
    for s, e in sorted(set(quotes)):
        if groups and s < groups[-1][1]:
            groups[-1][1] = max(groups[-1][1], e)
            groups[-1][2].append((s, e))
        else:
            groups.append([s, e, [(s, e)]])
    starts, ends = statement_bounds(text)
    out: list[list] = []
    for cs, ce, members in groups:
        s = starts[bisect_right(starts, cs) - 1]
        e = ends[bisect_left(ends, ce)]
        if out and out[-1][1] > s:  # two quotes in one statement: cut between them
            prev_core_end, gap = out[-1][3], text[out[-1][3]:cs]
            marks = [m.end() for m in CLAUSE_END.finditer(gap)] or [i + 1 for i, ch in enumerate(gap) if ch.isspace()]
            cut = prev_core_end + (marks[-1] if marks else len(gap))
            out[-1][1], s = cut, cut
        out.append([s, e, members, ce])
    result = []
    for s, e, members, _ in out:
        s, e = trim(text, s, e)
        result.append((s, e, members))
    return result


class Resolver:
    def __init__(self, root: Path, overrides: dict | None, reseg: dict | None = None):
        self.ctx = Ctx(root)
        self.root = root
        self.op_index = {
            o["operation_id"]: i
            for i, o in enumerate(load_json(root / "input/operations.provenance.json")["operations"])
        }
        self.segments: dict[str, dict] = {}
        self.by_source: dict[str, list[str]] = defaultdict(list)
        self.tool_roles: dict[str, dict] = {}
        self.carves: dict[str, list[list[int]]] = defaultdict(list)
        self.notes: list[str] = []
        self.overrides = {o["id"]: o for o in (overrides or {}).get("segments", []) if o.get("verdict") == "correct"}
        self.reviewed_ids = {o["id"] for o in (overrides or {}).get("segments", [])}
        self.resegmented = {s["target"]: s for s in (overrides or {}).get("sources", [])}
        self.reseg = {s["target"]: s for s in (reseg or {}).get("sources", [])}
        self.old_atoms: dict[str, dict[str, list[int]]] = defaultdict(dict)

    def first_op(self, short: str) -> int:
        sid = self.ctx.units[short]["source_id"]
        return min(self.op_index[o["operation_id"]] for o in self.ctx.by_sid[sid]["occurrences"])

    def load(self, path: Path, stage_role: str, batch: str) -> None:
        out = load_json(path)
        for src in out["sources"]:
            t = src["target"]
            src = self.resegmented.get(t, src) if t in self.resegmented and batch != "review" else src
            seg_role, regrouped = stage_role, t in self.reseg
            if regrouped:
                self.old_atoms[t] = {seg["id"]: seg["atoms"] for seg in src["segments"]}
                src, seg_role = self.reseg[t], "reseg"
            atoms = self.ctx.atoms(t)
            for seg in src["segments"]:
                if not regrouped and seg["id"] in self.overrides:
                    ov = self.overrides[seg["id"]]
                    seg = dict(
                        seg,
                        **{k: ov[k] for k in ("role", "title", "relation", "targets", "change", "fields", "confidence") if k in ov},
                    )
                a, b = seg["atoms"]
                rec = dict(
                    seg,
                    source=t,
                    span=[atoms[a - 1][0], atoms[b - 1][1]],
                    pass_role=seg_role,
                    batch=batch,
                    reviewed=seg["id"] in self.reviewed_ids or t in self.resegmented or regrouped,
                    resegmented=regrouped,
                )
                self.segments[seg["id"]] = rec
                self.by_source[t].append(seg["id"])
        for r in out.get("tool_result_roles", []):
            prev = self.tool_roles.get(r["unit"])
            if prev and prev["role"] != r["role"]:
                self.notes.append(f"tool result {r['unit']}: role {prev['role']} ({prev['batch']}) vs {r['role']} ({batch}); kept first")
                continue
            self.tool_roles[r["unit"]] = dict(r, batch=batch)

    def remap_citations(self) -> None:
        maps: dict[str, dict[str, list[str]]] = {}
        for t, old in self.old_atoms.items():
            new = {sid: self.segments[sid]["atoms"] for sid in self.by_source[t]}
            maps[t] = {o: [n for n, (c, d) in new.items() if c <= b and a <= d] for o, (a, b) in old.items()}
        for sid, seg in self.segments.items():
            if seg["source"] in maps or not seg.get("targets"):
                continue
            refs = []
            for ref in seg["targets"]:
                m = SEG_ID.match(ref["unit"])
                if not m or m.group(1) not in maps:
                    refs.append(ref)
                    continue
                new_ids = maps[m.group(1)].get(ref["unit"], [ref["unit"]])
                if new_ids != [ref["unit"]]:
                    self.notes.append(f"{sid}: citation {ref['unit']} remapped to {', '.join(new_ids)} after re-segmentation")
                refs.extend(dict(ref, unit=n) for n in new_ids)
            seg["targets"] = refs

    def resolve_ref(self, ref: dict) -> list[str]:
        u, q = ref["unit"], ref.get("quote")
        if SEG_ID.match(u):
            return [u] if u in self.segments else []
        twin = self.ctx.index["twins"].get(u)
        if twin:
            u = twin
        if u in self.by_source:
            if q is None:
                return list(self.by_source[u])
            span = self.ctx.find_quote(u, q)
            return [sid for sid in self.by_source[u] if span and self.segments[sid]["span"][0] < span[1] and span[0] < self.segments[sid]["span"][1]]
        if q is None:
            return [f"{u}@whole"]
        span = self.ctx.find_quote(u, q)
        if span is None:
            return []
        self.carves[u].append(list(span))
        return [f"{u}@quote:{span[0]}-{span[1]}"]

    def finalize_carves(self) -> None:
        """Cut each quoted passage of an unsegmented unit into a carve of its own.

        A carve is the quoted span widened to the statement around it: to the nearest sentence end, line break,
        JSON-escaped line break (`\\n` in a JSON payload, which has no real line breaks) or JSON string quote. Quotes
        share a carve only when their own spans overlap. When two quotes lie in one statement, the statement is cut
        between them, so different quotes never merge and carves never overlap.
        """
        self.carve_id: dict[str, str] = {}
        self.carve_spans: dict[str, list[list[int]]] = {}
        for u, spans in self.carves.items():
            text = self.ctx.text(u)
            carves = carve_spans(text, [tuple(s) for s in spans])
            self.carve_spans[u] = [[s, e] for s, e, _ in carves]
            for k, (_, _, members) in enumerate(carves, 1):
                for s0, e0 in members:
                    self.carve_id[f"{u}@quote:{s0}-{e0}"] = f"{u}.c{k}"

    def assign(self) -> None:
        self.remap_citations()
        order = sorted(
            self.segments,
            key=lambda sid: (self.first_op(self.segments[sid]["source"]), self.segments[sid]["source"], int(sid.split(".")[1])),
        )
        for sid in order:
            seg = self.segments[sid]
            seg["resolved"] = []
            for ref in seg.get("targets") or []:
                hits = self.resolve_ref(ref)
                if not hits:
                    self.notes.append(f"{sid}: citation {ref['unit']} {str(ref.get('quote'))[:40]!r} unresolved")
                seg["resolved"].extend(hits)
        self.finalize_carves()
        self.family: dict[str, str] = {}
        self.version: dict[str, str] = {}
        self.label: dict[str, str] = {}

        # A restates/revises link takes the family of the segment it cites, so the cited segment must be assigned
        # first. The checkers allow a citation of any segment defined earlier in the answer file, which is not always
        # earlier in this order (a delegation is first seen at its send operation). Such a segment waits its turn.
        queue, waited = list(order), 0
        while queue:
            sid = queue.pop(0)
            seg = self.segments[sid]
            cited = [self.carve_id.get(h, h) for h in seg["resolved"]]
            if seg["relation"] in {"restates", "revises"} and len(set(cited)) == 1 and cited[0] in self.segments and cited[0] not in self.family and cited[0] != sid:
                if waited < len(queue) + 1:
                    queue.append(sid)
                    waited += 1
                    continue
                self.notes.append(f"{sid}: {seg['relation']} {cited[0]} is part of a citation cycle; kept as derives")
                seg["relation"] = "derives"
            waited = 0
            refs: list[str] = []
            for h in seg["resolved"]:
                h = self.carve_id.get(h, h)
                if h not in refs:
                    refs.append(h)
            seg["resolved"] = refs
            rel = seg["relation"]
            own_family, own_version = sid, sid
            link = None
            if rel in {"restates", "revises"}:
                if len(refs) == 1:
                    tgt = refs[0]
                    if tgt not in self.segments:
                        # An uncut passage or whole text has the role its source carries (a tool result's assigned
                        # role, else its kind's default), never the role of whichever segment cited it first.
                        self.family.setdefault(tgt, tgt)
                        self.version.setdefault(tgt, tgt)
                        self.label.setdefault(tgt, self.default_role(tgt.split("@")[0].split(".")[0]))
                    tlabel = self.label.get(tgt) if tgt not in self.segments else self.segments[tgt]["role"]
                    if tlabel != seg["role"]:
                        self.notes.append(f"{sid}: {rel} {tgt} across roles {tlabel}->{seg['role']}; kept as derives")
                        rel = "derives"
                    else:
                        link = tgt
                else:
                    self.notes.append(f"{sid}: {rel} with {len(refs)} resolved targets; kept as derives")
                    rel = "derives"
            if link is not None:
                fam = self.family[link]
                if any(self.family.get(o) == fam for o in self.by_source[seg["source"]] if o != sid and o in self.family):
                    self.notes.append(f"{sid}: family already realized in {seg['source']}; kept as derives")
                    rel = "derives"
                else:
                    own_family = fam
                    own_version = self.version[link] if rel == "restates" else sid
            seg["effective_relation"] = rel
            self.family[sid] = own_family
            self.version[sid] = own_version
            self.label[sid] = seg["role"]

    def emit(self) -> list[dict]:
        ctx = self.ctx
        fam_members: dict[str, list[str]] = defaultdict(list)
        for node, fam in self.family.items():
            fam_members[fam].append(node)
        fam_key, fam_title = {}, {}
        for fam in fam_members:
            title = self.segments[fam]["title"] if fam in self.segments else self.coarse_title(fam)
            fam_key[fam] = f"{slug(title)}:{fam.replace('@', '-')}"[:200]
            fam_title[fam] = title
        version_ids: dict[tuple[str, str], str] = {}
        for fam, members in fam_members.items():
            seen: list[str] = []
            for m in sorted(members, key=self.node_order):
                v = self.version[m]
                if v not in seen:
                    seen.append(v)
            for i, v in enumerate(seen, 1):
                version_ids[(fam, v)] = f"v{i}"

        realizations: list[dict] = []

        def add(source_short: str, parts: list[tuple[str, int, int]], node: str, rationale: str) -> None:
            fam, ver = self.family[node], self.version[node]
            realizations.append(
                dict(
                    source_id=ctx.units[source_short]["source_id"],
                    parts=parts,
                    key=fam_key[fam],
                    version=version_ids[(fam, ver)],
                    label=self.label[node],
                    title=fam_title[fam],
                    tool_name=None,
                    identity_rationale=f"v0.14 attribution: {fam_title[fam]}.",
                    rationale=rationale,
                    version_rationale="Semantic version established by v0.14 attribution (restates preserves version; revises creates a new version).",
                    global_key=f"{fam_key[fam]}.{version_ids[(fam, ver)]}"[:200],
                )
            )

        # A delivered text can have several JSON copies (the harness wrapper and the follow-up call that sent it).
        wrappers_of: dict[str, list[str]] = defaultdict(list)
        for wrapper, decoded in ctx.index["twins"].items():
            wrappers_of[decoded].append(wrapper)
        for src, sids in self.by_source.items():
            sid_src = ctx.units[src]["source_id"]
            for sid in sids:
                s, e = self.segments[sid]["span"]
                add(src, [(sid_src, s, e)], sid, f"{sid}: atoms {self.segments[sid]['atoms']} of {src}.")
            for wrapper in wrappers_of.get(src, []):
                realizations.extend(self.mirror(wrapper, src, sids, add))

        for u, entry in ctx.units.items():
            if u in self.by_source or entry["kind"] in {"empty", "tooldef", "delegation-call", "wrapper"}:
                continue
            if f"{u}@whole" in self.family:
                text = ctx.text(u)
                add(u, [(entry["source_id"], 0, len(text))], f"{u}@whole", f"Whole {u}, cited by a later unit.")
                continue
            carves = self.carve_spans.get(u, [])
            if not carves and u not in self.tool_roles:
                continue
            text = ctx.text(u)
            default_role = self.default_role(u)
            for k, (s, e) in enumerate(carves, 1):
                node = f"{u}.c{k}"
                if node not in self.family:
                    self.family[node], self.version[node], self.label[node] = node, node, default_role
                if node not in fam_key:
                    fam_key[node] = f"{slug(self.coarse_title(node))}:{node}"
                    fam_title[node] = self.coarse_title(node)
                    version_ids[(node, node)] = "v1"
                add(u, [(entry["source_id"], s, e)], node, f"Passage of {u} cited by a later unit.")
            rest, cur = [], 0
            for s, e in carves + [[len(text), len(text)]]:
                if text[cur:s].strip():
                    a, b = cur, s
                    while text[a].isspace():
                        a += 1
                    while text[b - 1].isspace():
                        b -= 1
                    rest.append((entry["source_id"], a, b))
                cur = e
            if rest:
                node = f"{u}@rest"
                self.family[node], self.version[node], self.label[node] = node, node, default_role
                fam_key[node] = f"{slug(self.coarse_title(u))}:{u}"
                fam_title[node] = self.coarse_title(u)
                version_ids[(node, node)] = "v1"
                add(u, rest, node, f"Remaining text of {u} after cited passages.")
        return realizations

    def mirror(self, wrapper: str, src: str, sids: list[str], add) -> list[dict]:
        ctx = self.ctx
        wtext, dtext = ctx.text(wrapper), ctx.text(src)
        escaped = esc(dtext)
        if escaped not in wtext:
            self.notes.append(f"{wrapper}: could not locate exact JSON-escaped copy of {src}; skipped wrapper mirror")
            return []
        base = wtext.index(escaped)
        end_all = base + len(escaped)
        wsid = ctx.units[wrapper]["source_id"]
        spans = [self.segments[s]["span"] for s in sids]
        cuts = [base] + [base + len(esc(dtext[:spans[i][0]])) for i in range(1, len(spans))] + [end_all]
        for i, sid in enumerate(sids):
            add(wrapper, [(wsid, cuts[i], cuts[i + 1])], sid, f"{sid} as JSON-escaped in {wrapper}.")
        env_parts = [(wsid, a, b) for a, b in ((0, base), (end_all, len(wtext))) if wtext[a:b].strip()]
        if env_parts:
            title = "Delegation call envelope" if ctx.units[wrapper]["kind"] == "delegation-call" else "Harness delivery envelope"
            return [
                dict(
                    source_id=wsid,
                    parts=env_parts,
                    key=f"{slug(title)}:{wrapper}",
                    version="v1",
                    label="memory",
                    title=f"{title} ({wrapper})",
                    tool_name=None,
                    identity_rationale=f"{title} around {src}.",
                    rationale="JSON wrapper text around the delivered message.",
                    version_rationale="Single version.",
                    global_key=f"{slug(title)}:{wrapper}.v1",
                )
            ]
        return []

    def default_role(self, u: str) -> str:
        """Role of the uncut text of unit `u`: the role assigned to it as a tool result, else its kind's default."""
        return self.tool_roles.get(u, {}).get("role") or {"role-instr": "instruction", "env": "state"}.get(self.ctx.units[u]["kind"], "memory")

    def coarse_title(self, node: str) -> str:
        u = node.split("@")[0].split(".")[0]
        e = self.ctx.units[u]
        name = self.ctx.by_sid[e["source_id"]]["occurrences"][0]["source"]["name"]
        return f"Passage of {name} ({u})" if ".c" in node else f"{name} ({u})"

    def node_order(self, node: str) -> tuple[int, int, int, int]:
        """Run order of a node: first occurrence of its source, then source number, then segment or carve number."""
        u = node.split("@")[0].split(".")[0]
        m = re.search(r"\.c?(\d+)$", node)
        return (self.first_op(u), int(u[1:]), 1 if "@" in node else 0, int(m.group(1)) if m else 0)

    def anchor_families(self) -> set[str]:
        return {self.family[s] for s, seg in self.segments.items() if seg.get("anchor")}

    def links(self) -> list[dict]:
        anchors = self.anchor_families()
        rows = []
        for sid, seg in sorted(self.segments.items(), key=lambda kv: self.node_order(kv[0])):
            rows.append(
                dict(
                    id=sid,
                    source=seg["source"],
                    span=seg["span"],
                    role=seg["role"],
                    title=seg["title"],
                    relation=seg["relation"],
                    effective_relation=seg.get("effective_relation"),
                    cited=[r["unit"] + (f" «{r['quote']}»" if r.get("quote") else "") for r in seg.get("targets") or []],
                    resolved=seg.get("resolved"),
                    change=seg.get("change"),
                    fields=seg.get("fields"),
                    confidence=seg["confidence"],
                    pass_role=seg["pass_role"],
                    batch=seg["batch"],
                    reviewed=seg["reviewed"],
                    resegmented=seg.get("resegmented", False),
                    family=self.family.get(sid),
                    version=self.version.get(sid),
                    anchor_related=self.family.get(sid) in anchors or any(self.family.get(r) in anchors for r in seg.get("resolved") or []),
                )
            )
        return rows

    def escalations(self, links: list[dict], seed: int = 9) -> tuple[list[str], list[str]]:
        esc_ids = [
            r["id"]
            for r in links
            if r["batch"] != "anchors"
            and (
                r["relation"] in {"revises", "new"}
                or r["confidence"] == "low"
                or r["relation"] != r["effective_relation"]
                or (r["role"] in {"goal", "instruction"} and (r["confidence"] == "medium" or r["relation"] == "derives"))
            )
        ]
        batch_targets = sorted({r["source"] for r in links if r["batch"] != "anchors"})
        sample = sorted(random.Random(seed).sample(batch_targets, max(1, round(0.2 * len(batch_targets))))) if batch_targets else []
        return esc_ids, sample


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("root", type=Path)
    ap.add_argument("--overrides", type=Path)
    ap.add_argument("--resegment", type=Path)
    ap.add_argument("--escalations", type=Path)
    args = ap.parse_args()

    root = args.root.resolve()
    overrides = load_json(args.overrides) if args.overrides else None
    reseg = load_json(args.resegment) if args.resegment else None
    r = Resolver(root, overrides, reseg)
    r.load(root / "work/outputs/anchors.json", "anchors", "anchors")
    idx = load_json(root / "work/packets/index.json")
    for batch in sorted(idx["batches"]):
        p = root / f"work/outputs/batch-{batch}.json"
        if not p.exists():
            raise SystemExit(f"missing batch output: {p}")
        r.load(p, "batch", batch)
    r.assign()
    realizations = r.emit()
    decisions = dict(
        realizations=realizations,
        limitations=[
            "v0.14 attribution: authored model and user texts were segmented by isolated LLM passes with two-phase source-first review of escalated decisions; identity links follow restates/revises decisions only.",
            "Passages of tool results and instructions cited by later units were carved around each quoted statement (to its sentence end, line break, JSON-escaped line break or JSON string quote; quotes that do not overlap get separate passages); other unsegmented content remains one coarse unit per decoded body.",
        ],
    )
    dump_json(root / "work/decisions.json", decisions, indent=1)
    links = r.links()
    dump_json(root / "output/links.json", dict(links=links, notes=r.notes, carves=dict(r.carve_spans)), indent=1)
    fam_sizes: dict[str, int] = defaultdict(int)
    for row in links:
        fam_sizes[row["family"]] += 1
    print(
        f"segments={len(links)} realizations={len(realizations)} carved_units={len(r.carve_spans)} "
        f"multi_member_families={sum(1 for v in fam_sizes.values() if v > 1)} notes={len(r.notes)}"
    )
    if args.escalations:
        esc_ids, sample = r.escalations(links)
        dump_json(args.escalations, dict(segments=esc_ids, sample_targets=sample), indent=1)
        # Phase-1 reviewers get target IDs only: segment IDs would reveal how the candidate cut each target.
        scope = sorted({sid.rsplit(".", 1)[0] for sid in esc_ids})
        dump_json(args.escalations.parent / "review_scope.json", dict(targets=scope), indent=1)
        print(f"escalated segments={len(esc_ids)} blind sample targets={len(sample)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
