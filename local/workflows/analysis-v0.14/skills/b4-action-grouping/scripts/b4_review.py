#!/usr/bin/env python3
"""Build and check Stage B4 escalation review packets (`analysis-v0.14`).

Usage:
  python3 workflows/analysis-v0.14/skills/b4-action-grouping/scripts/b4_review.py <run_root> scope [--all-without-baseline]
  python3 workflows/analysis-v0.14/skills/b4-action-grouping/scripts/b4_review.py <run_root> build
  python3 workflows/analysis-v0.14/skills/b4-action-grouping/scripts/b4_review.py <run_root> check <review.json>
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))  # shared workflow scripts
from b4_check import check_agent  # noqa: E402
from b4_common import Run, load_json  # noqa: E402
from b4_packets import timeline  # noqa: E402
from common import WORKFLOW_ROOT, dump_json  # noqa: E402

ACTION_GUIDE = WORKFLOW_ROOT / "skills/b4-action-grouping/references/action-guide.md"
REVIEW_GUIDE = WORKFLOW_ROOT / "skills/b4-action-grouping/references/review-guide.md"


def batch_answers(root: Path) -> dict[str, dict]:
    idx = load_json(root / "work/b4/index.json")
    rows: dict[str, dict] = {}
    for batch in sorted(idx["batches"]):
        p = root / f"work/b4/outputs/batch-{batch}.json"
        if not p.exists():
            raise SystemExit(f"missing B4 batch output: {p}")
        for row in load_json(p)["agents"]:
            if row["agent"] in rows:
                raise SystemExit(f"agent {row['agent']} is answered twice in the B4 batch outputs ({p.name}); each agent needs one row")
            rows[row["agent"]] = row
    return rows


def escalations(root: Path, review_all: bool = False) -> dict[str, list[str]]:
    index = load_json(root / "work/b4/index.json")
    base = load_json(root / "work/b4/baseline.json")
    reasons: dict[str, list[str]] = {}
    for agent, row in batch_answers(root).items():
        own = index["agents"][agent]["own"]
        why = ["no rule baseline (harness records no turn markers); reviewed in full"] if review_all and not base else []
        starts = [own[a["ops"][0] - 1] for a in row["actions"]]
        if agent in base and starts != [b["operation_ids"][0] for b in base[agent]]:
            why.append(f"action starts {starts} differ from rule baseline {[b['operation_ids'][0] for b in base[agent]]}")
        for k, a in enumerate(row["actions"], 1):
            if a["confidence"] != "high":
                why.append(f"action {k}: confidence {a['confidence']}")
            if not a["goal"].get("units"):
                why.append(f"action {k}: inferred title instead of goal units")
            if a["end"]["type"] in {"blocked", "failed"}:
                why.append(f"action {k}: ended {a['end']['type']}")
        if why:
            reasons[agent] = why
    return reasons


def write_scope(root: Path, review_all: bool = False) -> int:
    """Freeze which agents are escalated. Run before phase 1.

    `review_scope.json` holds agent IDs only and is all a phase-1 reviewer sees. `escalations.json` also holds the
    reasons, which quote candidate decisions, so it is released with the phase-2 packet.
    """
    reasons = escalations(root, review_all)
    dump_json(root / "work/b4/escalations.json", reasons, indent=1)
    dump_json(root / "work/b4/review_scope.json", {"agents": list(reasons)}, indent=1)
    print(f"escalated agents={len(reasons)} {list(reasons)}")
    return 0


def build_packet(root: Path) -> int:
    run = Run(root / "output/guide")
    scope_path = root / "work/b4/escalations.json"
    if not scope_path.is_file():
        raise SystemExit("missing work/b4/escalations.json; run `b4_review.py <run_root> scope` before phase 1")
    reasons = load_json(scope_path)
    answers = batch_answers(root)
    out = [
        "# Action grouping: escalation review (`analysis-v0.14`)",
        "",
        f"Read `{ACTION_GUIDE}` and `{REVIEW_GUIDE}`. Audit each escalated agent below against its timeline.",
        "- Confirm with `{\"agent\": ..., \"verdict\": \"confirm\", \"reason\": ...}` when all actions are sound.",
        "- Replace with `{\"agent\": ..., \"verdict\": \"replace\", \"reason\": ..., \"actions\": [...]}` supplying the complete corrected action list when repairs are needed.",
        "Write `{\"agents\": [...]}` to `work/b4/outputs/review.json`.",
        "The rule baseline cited below uses harness turn markers and goal versions; treat it as a cross-check, never as ground truth.",
        "",
    ]
    used: set[str] = set()
    for agent, why in reasons.items():
        lines, _ = timeline(run, agent)
        out += lines
        out.append("Escalated because: " + "; ".join(why))
        out.append("Decision under review:\n```json\n" + json.dumps(answers[agent], ensure_ascii=False, indent=1) + "\n```\n")
        used.update(h for line in lines for h in re.findall(r"\bU\d+\b", line))
        used.update(h for a in answers[agent]["actions"] for h in a["goal"].get("units") or [])
    legend = ["Goal units (handle: title | identity, version):"] + [
        f"- {h}: {run.handles[h]['title']} | {run.handles[h]['semantic_key']}, {run.handles[h]['version_id']}"
        for h in sorted(used, key=lambda x: int(x[1:]))
    ]
    first = next((i for i, line in enumerate(out) if line.startswith("## Agent")), len(out))
    out[first:first] = legend + [""]
    (root / "work/b4/packets/review.md").write_text("\n".join(out) + "\n", encoding="utf-8")
    print(f"review packet for {len(reasons)} escalated agent(s): work/b4/packets/review.md")
    return 0


def check_review(root: Path, path: Path) -> int:
    index = load_json(root / "work/b4/index.json")
    order = {o["operation_id"]: i for i, o in enumerate(load_json(root / "output/guide/operations.provenance.json")["operations"])}
    reasons = load_json(root / "work/b4/escalations.json")
    review: dict = {}
    errors: list[str] = []
    for r in load_json(path).get("agents", []):
        if r.get("agent") in review:
            errors.append(f"{r.get('agent')}: reviewed twice; give each agent one row")
            continue
        review[r.get("agent")] = r
    errors += [f"missing review for {a}" for a in reasons if a not in review]
    for agent, r in review.items():
        if agent not in reasons:
            errors.append(f"{agent}: not escalated")
            continue
        if r.get("verdict") not in {"confirm", "replace"}:
            errors.append(f"{agent}: verdict must be confirm or replace")
        if not (isinstance(r.get("reason"), str) and r["reason"].strip()):
            errors.append(f"{agent}: reason required")
        if r.get("verdict") == "replace":
            errors += check_agent(index, agent, r, order)
    for e in errors:
        print("ERROR", e)
    print(f"{len(errors)} error(s)")
    return 1 if errors else 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("root", type=Path)
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("scope")
    s.add_argument("--all-without-baseline", action="store_true")
    sub.add_parser("build")
    c = sub.add_parser("check")
    c.add_argument("review", type=Path)
    args = ap.parse_args()

    root = args.root.resolve()
    if args.cmd == "scope":
        return write_scope(root, args.all_without_baseline)
    if args.cmd == "build":
        return build_packet(root)
    return check_review(root, args.review)


if __name__ == "__main__":
    raise SystemExit(main())
