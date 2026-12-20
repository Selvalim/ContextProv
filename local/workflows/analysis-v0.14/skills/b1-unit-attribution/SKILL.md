---
name: b1-unit-attribution
description: Segment the authored text of a recorded multi-agent trace into Context Units, assign each unit a role (goal, instruction, state, memory) and a lineage relation (new, restates, revises, derives), and review or repair those decisions. Use for Stage B1 of the ContextProv analysis-v0.14 workflow, when a task card assigns an anchor, batch, blind-sample, escalation-review or re-segmentation pass.
compatibility: Requires the repository's uv project interpreter (Python 3.11+, created with uv sync --locked) and the shared helpers in workflows/analysis-v0.14/scripts. Runs inside a prepared RUN_ROOT under results/.
metadata:
  workflow: analysis-v0.14
  stage: B1
---

# B1: Context Unit attribution

Stage B1 turns the text that users and agents wrote during a run into Context Units and records where each unit's information came from. Stage B2 rebuilds context states from these decisions, and Stages C1 and C2 evaluate rules against them, so boundaries, roles and relations must be precise and conservative.

## How to use this skill

1. Read the isolation protocol and the task card you were given. The task card is authoritative: it lists the files you may read (`direct_reads`), the files a checker may load on your behalf (`checker_only`), and the paths you may write (`writes`).
2. Read the guide(s) for your pass from the table below. Read only the guides your task card lists.
3. Write your answer to the assigned output path, then run the check command printed on the task card from `RUN_ROOT` until it reports `0 error(s)`.

| Pass (task role) | Guides to read | Output | Check script |
| --- | --- | --- | --- |
| Anchor pass (`b1-anchors`) | [attribution-guide.md](references/attribution-guide.md) | `work/outputs/anchors.json` | `scripts/b1_check.py --anchors` |
| Agent batch (`b1-batch`) | [attribution-guide.md](references/attribution-guide.md) | `work/outputs/batch-<name>.json` | `scripts/b1_check.py --batch <name>` |
| Blind sample (`b1-sample`) | [attribution-guide.md](references/attribution-guide.md) | `work/outputs/sample.json` | `scripts/b1_check.py --sample` |
| Anchor review, phases 1 and 2 (`b1-anchor-review-*`) | [attribution-guide.md](references/attribution-guide.md), [review-guide.md](references/review-guide.md) | notes, then a review report | none |
| Escalation review, phases 1 and 2 (`b1-review-*`) | [attribution-guide.md](references/attribution-guide.md), [review-guide.md](references/review-guide.md) | notes, then `work/outputs/review.json` | `scripts/b1_review.py check` |
| Re-segmentation (`b1-reseg`) | [attribution-guide.md](references/attribution-guide.md), [reseg-guide.md](references/reseg-guide.md) | `work/outputs/reseg.json` | `scripts/b1_reseg.py check` |
| Re-segmentation review, phases 1 and 2 (`b1-reseg-review-*`) | as listed on the task card | notes, then an acceptance report | none |

Review passes run in two phases. In phase 1 you read only source packets and freeze your own notes; candidate answers are released to you in phase 2. Never open a candidate before then.

## Review rounds

A review can take up to three rounds, and you may be asked to continue a task you already finished.

- **If you are an author** and receive a response task: the reviewer has raised problems with your answer. For each one, re-read the source. Correct your answer file where the source shows the reviewer is right; leave it and contest where the source supports what you wrote. Then write the response file named on the task card, with one `corrected` or `contested` entry per problem and a reason that cites the source. Change nothing that no problem refers to.
- **If you are a reviewer** and receive a recheck task: read each author's response and the revised answers. Verify corrections against the source, weigh contested points on their evidence, and withdraw a problem when the author is right. Then rewrite your review as a complete review of the answers as they now stand. Raise a new problem only where a revision introduced it.
- Neither side gives in just to end the exchange. If corrections still remain after the third review, the reviewer's remaining corrections are applied as they stand.

## Scripts

All scripts take `RUN_ROOT` as their first argument and import shared helpers from `../../scripts/`.

Run by the analyst holding a task card:

- `scripts/b1_check.py`: structural check of an anchor, batch or sample answer.
- `scripts/b1_review.py check`: structural check of an escalation review.
- `scripts/b1_reseg.py check`: structural check of a re-segmentation answer.

Run by the orchestrator only:

- `scripts/b1_packets.py`: builds the anchor, batch and sample packets and `work/packets/index.json`.
- `scripts/b1_resolve.py`: resolves answers into `output/links.json` and lists escalations.
- `scripts/b1_review.py build | merge`: builds the escalation review packet and merges sharded reviews.
- `scripts/b1_reseg.py build`: builds the re-segmentation packets.
- `scripts/b1_assemble.py`: assembles `output/unit_analysis.json`.

A passing check proves schema and reference consistency, not semantic correctness.
