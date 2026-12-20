---
name: b4-action-grouping
description: Group each agent's operations in a recorded multi-agent trace into goal-directed actions, divide the whole run into Global Activities when later user requests arrive, and review escalated groupings. Use for Stage B4 of the ContextProv analysis-v0.14 workflow, when a task card assigns an action batch, blind sample, escalation review or activities pass. The groupings drive the Action Overview in the interface and are navigation aids, not provenance claims.
compatibility: Requires the repository's uv project interpreter (Python 3.11+, created with uv sync --locked) and the shared helpers in workflows/analysis-v0.14/scripts. Runs inside a prepared RUN_ROOT under results/.
metadata:
  workflow: analysis-v0.14
  stage: B4
---

# B4: Action grouping

Stage B4 groups each agent's own operations into actions, where one action is a consecutive stretch of work toward one assigned goal. It also splits the run into Global Activities when an external user message arrives after the start. The interface draws one card per action, so boundaries must follow recorded goal changes and stay conservative.

## How to use this skill

1. Read the isolation protocol and the task card you were given. The task card is authoritative: it lists the files you may read (`direct_reads`), the files a checker may load on your behalf (`checker_only`), and the paths you may write (`writes`).
2. Read the guide(s) for your pass from the table below. Read only the guides your task card lists.
3. Write your answer to the assigned output path, then run the check command printed on the task card from `RUN_ROOT` until it reports `0 error(s)`.

| Pass (task role) | Guides to read | Output | Check script |
| --- | --- | --- | --- |
| Action batch (`b4-batch`) | [action-guide.md](references/action-guide.md) | `work/b4/outputs/batch-<name>.json` | `scripts/b4_check.py --batch <name>` |
| Blind sample (`b4-sample`) | [action-guide.md](references/action-guide.md) | `work/b4/outputs/sample.json` | `scripts/b4_check.py --agents <ids>` |
| Escalation review, phases 1 and 2 (`b4-review-*`) | [action-guide.md](references/action-guide.md), [review-guide.md](references/review-guide.md) | notes, then `work/b4/outputs/review.json` | `scripts/b4_review.py check` |
| Global Activities (`b4-activities`) | [activities-guide.md](references/activities-guide.md) | `work/b4/outputs/activities.json` | `scripts/b4_resolve.py check-activities` |

The escalation review runs in two phases. In phase 1 you read only the source timelines and freeze your own notes; the candidate groupings are released to you in phase 2. Never open a candidate before then.

## Review rounds

A review can take up to three rounds, and you may be asked to continue a task you already finished.

- **If you are an author** and receive a response task: the reviewer has raised problems with your answer. For each one, re-read the source. Correct your answer file where the source shows the reviewer is right; leave it and contest where the source supports what you wrote. Then write the response file named on the task card, with one `corrected` or `contested` entry per problem and a reason that cites the source. Change nothing that no problem refers to.
- **If you are a reviewer** and receive a recheck task: read each author's response and the revised answers. Verify corrections against the source, weigh contested points on their evidence, and withdraw a problem when the author is right. Then rewrite your review as a complete review of the answers as they now stand. Raise a new problem only where a revision introduced it.
- Neither side gives in just to end the exchange. If corrections still remain after the third review, the reviewer's remaining corrections are applied as they stand.

## Scripts

All scripts take `RUN_ROOT` as their first argument and import shared helpers from `../../scripts/`. `scripts/b4_common.py` is a helper module, not a command.

Run by the analyst holding a task card:

- `scripts/b4_check.py`: structural check of a batch or sample answer.
- `scripts/b4_review.py check`: structural check of an escalation review.
- `scripts/b4_resolve.py check-activities`: structural check of an activities answer.

Run by the orchestrator only:

- `scripts/b4_packets.py`: builds agent timeline packets and the rule baseline.
- `scripts/b4_review.py scope | build`: `scope` freezes the escalated agents before review phase 1 (`work/b4/review_scope.json`); `build` writes the phase-2 review packet.
- `scripts/b4_resolve.py activities-packet | write`: builds the activities packet and writes `output/action_analysis.json`.
- `scripts/b4_materialize.py`: writes `output/guide/actions.provenance.json`.

A passing check proves schema and reference consistency, not semantic correctness.
