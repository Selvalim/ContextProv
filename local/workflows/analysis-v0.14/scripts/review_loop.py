#!/usr/bin/env python3
"""Drive the author/reviewer loop of every `analysis-v0.14` review until it converges or hits the round cap.

A review round is one review of the authors' current answers. A problem is a correction the reviewer asks for. While
problems remain and the cap is not reached, each affected author corrects its own answer or contests the problem, and
the same reviewer rechecks. The loop ends when a review raises no problems (`converged`), or after `ROUND_CAP` reviews
(`capped`): the reviewer's remaining corrections are then applied by the stage resolver and recorded as imposed. The
two report-only reviews have no corrections a script can apply, so at the cap they end `capped_unresolved` and the
orchestrator must stop for a human decision.

The loop is identified by the name of the review's phase-2 task registration (for example `c1_review_phase2`), which
names the review file, its checker and its reads. Authors are found from the registrations that write each answer.

Usage (orchestrator, after each review round has passed its checker):
  python3 workflows/analysis-v0.14/scripts/review_loop.py <run_root> advance <phase2_task_name>

Usage (author, printed on its response task card):
  python3 workflows/analysis-v0.14/scripts/review_loop.py <run_root> check-response <phase2_task_name> <author_task_name> <response.json>

Files:
  orchestrator/review_loops/<loop>.json                 loop record: state and per-round counts (for reporting)
  work/review_loops/<loop>/round-<k>/review.*           the round's review, as archived
  work/review_loops/<loop>/round-<k>/problems.json      its problems, grouped by author task
  work/review_loops/<loop>/round-<k>/answers/           the answers that review judged
  work/review_loops/<loop>/round-<k>/response-<author>.json   each author's response to that round's problems
"""
from __future__ import annotations

import argparse
import re
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import dump_json, load_json, sha256_file  # noqa: E402

ROUND_CAP = 3  # reviews per loop, so at most two author revisions
RESPONSE_SCHEMA = "review-response-v0.14"
ACTIONS = ("corrected", "contested")
REPORT_VERDICT = re.compile(r"Verdict:\s*(accept|repair)\b", re.IGNORECASE)

# Reviews whose output is a Markdown report with a `Verdict:` line instead of JSON corrections.
REPORT_KINDS = {
    "b1-anchor-review-phase2": "work/outputs/anchors.json",
    "b1-reseg-review-phase2": "work/outputs/reseg.json",
}


def report_verdict(text: str) -> re.Match | None:
    """The verdict of a report-only review, which the review guide puts on the report's first line.

    Only the first line that is neither blank nor a Markdown heading counts, so a `Verdict:` line further down (after
    the findings, or in a quoted example) is not read as the verdict.
    """
    first = next((line.strip() for line in text.splitlines() if line.strip() and not line.lstrip().startswith("#")), "")
    return REPORT_VERDICT.match(first)


def _answer_holding(root: Path, pattern: str, list_key: str, id_key: str, ident: str) -> str:
    """Run-relative path of the batch answer whose `list_key` rows include `ident`."""
    for p in sorted(root.glob(pattern)):
        rows = load_json(p).get(list_key, [])
        if list_key == "sources":  # B1 answers nest segments under sources
            rows = [seg for src in rows for seg in src.get("segments", [])]
        if any(r.get(id_key) == ident for r in rows):
            return str(p.relative_to(root))
    raise SystemExit(f"no author answer matching `{pattern}` contains {id_key}={ident!r}")


def find_problems(root: Path, kind: str, review_path: Path) -> list[dict]:
    """Corrections requested by one review, each with the run-relative answer file its author must revise."""
    if kind in REPORT_KINDS:
        m = report_verdict(review_path.read_text(encoding="utf-8-sig"))
        if not m:
            raise SystemExit(f"{review_path}: the first line (after any title) must be `Verdict: accept` or `Verdict: repair`")
        if m.group(1).lower() == "accept":
            return []
        return [{"id": "repair", "answer": REPORT_KINDS[kind], "summary": "The report asks for repairs; see its list of required changes."}]
    doc = load_json(review_path)
    out: list[dict] = []
    if kind == "b1-review-phase2":
        # A `boundary` request is not a problem for this loop: it schedules re-segmentation, which has its own review.
        for r in doc.get("segments", []):
            if r.get("verdict") == "correct":
                out.append({"id": r["id"], "answer": _answer_holding(root, "work/outputs/batch-*.json", "sources", "id", r["id"]), "summary": r.get("reason", "")})
    elif kind == "b4-review-phase2":
        for r in doc.get("agents", []):
            if r.get("verdict") == "replace":
                out.append({"id": r["agent"], "answer": _answer_holding(root, "work/b4/outputs/batch-*.json", "agents", "agent", r["agent"]), "summary": r.get("reason", "")})
    elif kind == "c1-review-phase2":
        for i, r in enumerate(doc.get("role_changes", [])):
            out.append({"id": f"role_changes[{i}]:{r.get('agent_id')}", "answer": "work/c1/outputs/roles.json", "summary": r.get("reason", "")})
        for i, r in enumerate(doc.get("rule_changes", [])):
            out.append({"id": f"rule_changes[{i}]:{r.get('action')}:{r.get('rule_id') or (r.get('rule') or {}).get('segment')}", "answer": "work/c1/outputs/rules.json", "summary": r.get("reason", "")})
    elif kind == "c2-review-phase2":
        for c in doc.get("cases", []):
            for o in c.get("overrides", []):
                where = ":".join(str(o[k]) for k in ("rule_id", "hop", "clause") if o.get(k) is not None)
                out.append({"id": f"{c['case_id']}:{where}", "answer": f"work/c2/outputs/{c['case_id']}.json", "summary": o.get("reason", "")})
    elif kind == "c2-materiality-review-phase2":
        for c in doc.get("cases", []):
            for o in c.get("overrides", []):
                where = ":".join(str(o[k]) for k in ("rule_id", "hop", "n") if o.get(k) is not None)
                out.append({"id": f"{c['case_id']}:{where}", "answer": f"work/c2/materiality/outputs/{c['case_id']}.json", "summary": o.get("reason", "")})
    elif kind == "c2-co-presence-review-phase2":
        answer = "work/c2/co_presence/outputs/co_presence.json"
        for name, id_key in (("redundancy", "group_id"), ("conflicts", "conflict_id")):
            for r in doc.get(name, []):
                if r.get("verdict") != "confirm":
                    out.append({"id": r[id_key], "answer": answer, "summary": r.get("reason", "")})
        for r in doc.get("cross_family_conflicts", []):
            if r.get("verdict") != "confirm":
                out.append({"id": f"{r.get('verdict')}:{r.get('agent_id')}:{'+'.join(sorted(r.get('segments') or []))}", "answer": answer, "summary": r.get("reason", "")})
    else:
        raise SystemExit(f"`{kind}` is not a phase-2 review role; pass the name of a review's phase-2 task registration")
    return out


def author_of(root: Path, answer: str) -> str:
    """Name of the author task that writes `answer` (the latest one, so a re-issued author is found)."""
    hits = []
    for p in sorted((root / "orchestrator/runs").glob("*.json")):
        reg = load_json(p)
        kind = reg.get("role_kind", "")
        if "review" in kind or not isinstance(reg.get("writes"), list):
            continue
        if answer in reg["writes"]:
            hits.append((reg.get("created_utc", ""), reg["task_name"]))
    if not hits:
        raise SystemExit(f"no author task registration writes {answer}")
    return max(hits)[1]


def loop_paths(root: Path, loop: str) -> tuple[Path, Path]:
    return root / "orchestrator/review_loops" / f"{loop}.json", root / "work/review_loops" / loop


def response_path(root: Path, loop: str, round_no: int, author: str) -> Path:
    return loop_paths(root, loop)[1] / f"round-{round_no}" / f"response-{author}.json"


def advance(root: Path, loop: str) -> int:
    reg_path = root / "orchestrator/runs" / f"{loop}.json"
    if not reg_path.is_file():
        raise SystemExit(f"no task registration `{loop}`")
    reg = load_json(reg_path)
    kind = reg["role_kind"]
    review_rel = reg["writes"][0]
    review_path = root / review_rel
    if not review_path.is_file():
        raise SystemExit(f"missing review {review_path}")
    record_path, work = loop_paths(root, loop)
    record = load_json(record_path) if record_path.is_file() else {
        "schema": "review-loop-v0.14", "loop": loop, "role_kind": kind, "review": review_rel, "round_cap": ROUND_CAP, "state": "open", "rounds": [],
    }
    if record["state"] != "open":
        print(f"{loop}: already {record['state']} after round {len(record['rounds'])}; nothing to advance")
        return 0

    rounds = record["rounds"]
    if rounds:  # close the previous round: every affected author must have responded, and the reviewer must have rechecked
        prev = rounds[-1]
        counts = {a: 0 for a in ACTIONS}
        for author in prev["by_author"]:
            rp = response_path(root, loop, prev["round"], author)
            if not rp.is_file():
                raise SystemExit(f"round {prev['round']}: author `{author}` has not responded ({rp.relative_to(root)})")
            bad = check_response(root, loop, author, rp)
            if bad:
                raise SystemExit(f"round {prev['round']}: the response of `{author}` is not valid ({rp.relative_to(root)}): " + "; ".join(bad[:5]))
            for row in load_json(rp).get("responses", []):
                if row.get("action") in counts:
                    counts[row["action"]] += 1
        recheck = root / "orchestrator/runs" / f"{loop}_recheck_r{prev['round'] + 1}.json"
        if not recheck.is_file():
            raise SystemExit(f"round {prev['round'] + 1}: no recheck task was rendered (`render_task.py <run_root> review-recheck --loop {loop}`)")
        if sha256_file(review_path) == prev.get("review_sha256"):
            # Legitimate when the reviewer keeps every problem word for word, but more often the recheck has not run yet.
            print(f"  note: `{review_rel}` is unchanged since round {prev['round']}; make sure the reviewer finished its recheck before this advance")
        prev["responses"] = counts

    round_no = len(rounds) + 1
    problems = find_problems(root, kind, review_path)
    by_author: dict[str, list[dict]] = {}
    for prob in problems:
        by_author.setdefault(author_of(root, prob["answer"]), []).append(prob)
    rdir = work / f"round-{round_no}"
    (rdir / "answers").mkdir(parents=True, exist_ok=True)
    archived = rdir / f"review{review_path.suffix}"
    shutil.copy2(review_path, archived)
    for answer in sorted({p["answer"] for p in problems}):
        dest = rdir / "answers" / answer.replace("/", "__")
        shutil.copy2(root / answer, dest)
    dump_json(rdir / "problems.json", {"schema": "review-problems-v0.14", "loop": loop, "role_kind": kind, "round": round_no, "review": review_rel, "by_author": by_author}, indent=1)
    rounds.append(
        {
            "round": round_no,
            "review_sha256": sha256_file(review_path),
            "review_archive": str(archived.relative_to(root)),
            "problems": len(problems),
            "by_author": {a: [p["id"] for p in ps] for a, ps in by_author.items()},
        }
    )
    if not problems:
        record["state"] = "converged"
    elif round_no >= ROUND_CAP:
        record["state"] = "capped_unresolved" if kind in REPORT_KINDS else "capped"
        record["imposed"] = len(problems)
    dump_json(record_path, record, indent=1)

    print(f"{loop}: round {round_no} of at most {ROUND_CAP}, {len(problems)} problem(s), state={record['state']}")
    if record["state"] == "open":
        for author in by_author:
            print(f"  next: render_task.py <run_root> review-response --loop {loop} --author-task {author}   ({len(by_author[author])} problem(s); send to the SAME author subagent)")
        print(f"  then: render_task.py <run_root> review-recheck --loop {loop}   (send to the SAME reviewer subagent), recheck its output, and advance again")
    elif record["state"] == "capped":
        print(f"  cap reached: the stage resolver applies the reviewer's {len(problems)} remaining correction(s); they are recorded as imposed")
    elif record["state"] == "capped_unresolved":
        print("  cap reached on a report-only review: STOP and ask the user how to proceed; no script can apply the reviewer's repairs")
    return 0


def check_response(root: Path, loop: str, author: str, path: Path) -> list[str]:
    """Run by the author. Reads only `work/review_loops/`, never the orchestrator's loop record."""
    _, work = loop_paths(root, loop)
    round_dirs = sorted(work.glob("round-*/problems.json"), key=lambda p: int(p.parent.name.split("-")[1]))
    if not round_dirs:
        return [f"no problems recorded for loop `{loop}`"]
    current = load_json(round_dirs[-1])
    rdir = round_dirs[-1].parent
    errs: list[str] = []
    problems = current["by_author"].get(author)
    if problems is None:
        return [f"round {current['round']} raised no problem for author `{author}`"]
    want = [p["id"] for p in problems]
    doc = load_json(path)
    for key, expect in (("schema", RESPONSE_SCHEMA), ("loop", loop), ("round", current["round"]), ("author_task", author)):
        if doc.get(key) != expect:
            errs.append(f"{key} must be {expect!r}, got {doc.get(key)!r}")
    seen: set[str] = set()
    for i, row in enumerate(doc.get("responses") or []):
        pid = row.get("problem")
        where = f"responses[{i}] ({pid})"
        if pid not in want:
            errs.append(f"{where}: not one of your problems this round")
            continue
        if pid in seen:
            errs.append(f"{where}: answered twice")
        seen.add(pid)
        if row.get("action") not in ACTIONS:
            errs.append(f"{where}: action must be one of {list(ACTIONS)}")
        if not (isinstance(row.get("reason"), str) and row["reason"].strip()):
            errs.append(f"{where}: non-empty 'reason' required")
    errs.extend(f"problem {pid}: no response" for pid in want if pid not in seen)

    if current["role_kind"] == "b1-review-phase2":
        # Corrections in this loop change labels, never cuts: a changed cut would shift segment IDs under the review.
        cuts = lambda p: [(seg["id"], tuple(seg["atoms"])) for src in load_json(p)["sources"] for seg in src["segments"]]  # noqa: E731
        for answer in sorted({p["answer"] for p in problems}):
            if cuts(root / answer) != cuts(rdir / "answers" / answer.replace("/", "__")):
                errs.append(f"{answer}: segment IDs and atom ranges must stay as they were; a wrong cut is fixed by re-segmentation, not in this loop")
    return errs


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("run_root", type=Path)
    sub = ap.add_subparsers(dest="cmd", required=True)
    adv = sub.add_parser("advance")
    adv.add_argument("loop")
    chk = sub.add_parser("check-response")
    chk.add_argument("loop")
    chk.add_argument("author_task")
    chk.add_argument("response", type=Path)
    args = ap.parse_args()
    root = args.run_root.resolve()
    if args.cmd == "advance":
        return advance(root, args.loop)
    errs = check_response(root, args.loop, args.author_task, args.response)
    for e in errs:
        print(f"ERROR: {e}")
    print(f"{args.response}: {len(errs)} errors")
    return 1 if errs else 0


if __name__ == "__main__":
    raise SystemExit(main())
