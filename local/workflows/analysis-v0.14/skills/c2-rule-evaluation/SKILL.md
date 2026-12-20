---
name: c2-rule-evaluation
description: Evaluate Context-Assembly Rules against a recorded multi-agent trace by collecting verbatim clause-level evidence for delivery, handoff and preservation cases, verifying that evidence, labelling the materiality of discrepancies and of co-present redundant or conflicting units, and reviewing those labels. Use for Stage C2 of the ContextProv analysis-v0.14 workflow, when a task card assigns an evaluation, blind, verification, materiality or co-presence pass, or a review of one. Analysts record evidence and labels only; final verdicts are derived by script.
compatibility: Requires the repository's uv project interpreter (Python 3.11+, created with uv sync --locked) and the shared helpers in workflows/analysis-v0.14/scripts. Runs inside a prepared RUN_ROOT under results/.
metadata:
  workflow: analysis-v0.14
  stage: C2
---

# C2: Rule evaluation

Stage C2 checks the Stage C1 rules against the reconstructed contexts. A deterministic lookup settles exact-identity presence and `exclusion` rules first. Analysts then read the eligible texts for the remaining cases and record verbatim evidence per clause. An author then judges whether each discrepancy is material, and whether co-present duplicate or conflicting units are real defects or benign; a reviewer checks those labels, and the two settle disagreements in the review rounds described below. A script derives the verdicts from this checked evidence; you never write a verdict yourself.

## How to use this skill

1. Read the isolation protocol and the task card you were given. The task card is authoritative: it lists the files you may read (`direct_reads`), the files a checker may load on your behalf (`checker_only`), and the paths you may write (`writes`).
2. Read the guide(s) for your pass from the table below. Read only the guides your task card lists.
3. Write your answer to the assigned output path(s), then run the check command printed on the task card from `RUN_ROOT` until it reports `0 errors`.

| Pass (task role) | Guides to read | Output | Check script |
| --- | --- | --- | --- |
| Case evaluation (`c2-eval-batch`) | [eval-guide.md](references/eval-guide.md) | `work/c2/outputs/<case-id>.json` | `scripts/c2_check.py` |
| Blind evaluation (`c2-blind`) | [eval-guide.md](references/eval-guide.md) | paths listed on the task card | `scripts/c2_check.py` |
| Verification, phases 1 and 2 (`c2-review-*`) | [eval-guide.md](references/eval-guide.md), [review-guide.md](references/review-guide.md) | notes, then `work/c2/outputs/review.json` | `scripts/c2_check.py` |
| Materiality (`c2-materiality`) | [materiality-guide.md](references/materiality-guide.md) | `work/c2/materiality/outputs/<case-id>.json` | `scripts/c2_materiality.py check` |
| Materiality review, phases 1 and 2 (`c2-materiality-review-*`) | [materiality-guide.md](references/materiality-guide.md), [materiality-review-guide.md](references/materiality-review-guide.md) | notes, then `work/c2/materiality/reviews/<Mxx>.json` | `scripts/c2_materiality.py check-review` |
| Co-presence (`c2-co-presence`) | [co-presence-guide.md](references/co-presence-guide.md) | `work/c2/co_presence/outputs/co_presence.json` | `scripts/c2_co_presence.py check` |
| Co-presence review, phases 1 and 2 (`c2-co-presence-review-*`) | [co-presence-guide.md](references/co-presence-guide.md), [co-presence-review-guide.md](references/co-presence-review-guide.md) | notes, then `work/c2/co_presence/outputs/review.json` | `scripts/c2_co_presence.py check-review` |

Every review (evidence verification, materiality review, co-presence review) runs in two phases. In phase 1 you read only the source packets and freeze your own notes; the candidate answers are released to you in phase 2. Never open a candidate before then. Blind evaluators never read primary answers.

## Review rounds

A review can take up to three rounds, and you may be asked to continue a task you already finished.

- **If you are an author** and receive a response task: the reviewer has raised problems with your answer. For each one, re-read the source. Correct your answer file where the source shows the reviewer is right; leave it and contest where the source supports what you wrote. Then write the response file named on the task card, with one `corrected` or `contested` entry per problem and a reason that cites the source. Change nothing that no problem refers to.
- **If you are a reviewer** and receive a recheck task: read each author's response and the revised answers. Verify corrections against the source, weigh contested points on their evidence, and withdraw a problem when the author is right. Then rewrite your review as a complete review of the answers as they now stand. Raise a new problem only where a revision introduced it.
- Neither side gives in just to end the exchange. If corrections still remain after the third review, the reviewer's remaining corrections are applied as they stand.

## Scripts

All scripts take `RUN_ROOT` as their first argument and import shared helpers from `../../scripts/` (`common.py`, `c1_common.py`, `c1_evaluators.py`, `c2_common.py`).

Run by the analyst holding a task card:

- `scripts/c2_check.py`: structural check of a case answer or a verification review.
- `scripts/c2_materiality.py check | check-review`: structural check of a materiality answer or of a materiality review.
- `scripts/c2_co_presence.py check | check-review`: structural check of a co-presence answer or of a co-presence review.

Run by the orchestrator only:

- `scripts/c2_lookup.py`: deterministic identity and `exclusion` lookup.
- `scripts/c2_packets.py`: builds the case packets.
- `scripts/c2_review.py build | blind`: selects cases for verification and for the blind sample.
- `scripts/c2_check.py --merge-reviews`: merges sharded verification reviews.
- `scripts/c2_materiality.py packets`, `scripts/c2_co_presence.py packets | resolve`: build the packets, and apply the co-presence review to the author's answer.
- `scripts/c2_resolve.py`: writes `output/evaluation_analysis.json`.

Conversion of the results to the interface's wire format is done by the shared `../../scripts/c2_frontend.py`, not by this skill.

A passing check proves schema and reference consistency, not semantic correctness.
