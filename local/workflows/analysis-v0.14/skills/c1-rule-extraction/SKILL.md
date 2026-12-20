---
name: c1-rule-extraction
description: Map every agent in a recorded multi-agent trace to its delegated role, convert the run's authoritative requirements into typed Context-Assembly Rules (delivery, exclusion, handoff, preservation) with everything else set aside, and audit both. Use for Stage C1 of the ContextProv analysis-v0.14 workflow, when a task card assigns a role-table, rule-extraction or audit pass. This stage states what contexts should contain; it never judges whether a rule was met.
compatibility: Requires the repository's uv project interpreter (Python 3.11+, created with uv sync --locked) and the shared helpers in workflows/analysis-v0.14/scripts. Runs inside a prepared RUN_ROOT under results/.
metadata:
  workflow: analysis-v0.14
  stage: C1
---

# C1: Role table and Context-Assembly Rules

Stage C1 produces two things. The role table maps each recorded agent to the role its delegation assigned. The rule set restates the run's authoritative requirements as typed rules about what must enter, survive in, or stay out of an agent's operation input. Requirements about behavior or final outcomes are set aside with a reason. Stage C2 later evaluates the rules against the trace.

Never judge whether a rule was satisfied or violated, and never shape a rule to match what the agents did.

## How to use this skill

1. Read the isolation protocol and the task card you were given. The task card is authoritative: it lists the files you may read (`direct_reads`), the files a checker may load on your behalf (`checker_only`), and the paths you may write (`writes`).
2. Read the guide(s) for your pass from the table below. Read only the guides your task card lists.
3. Write your answer to the assigned output path, then run the check command printed on the task card from `RUN_ROOT` until it reports `0 errors`.

| Pass (task role) | Guides to read | Output | Check script |
| --- | --- | --- | --- |
| Role table (`c1-roles`) | [role-guide.md](references/role-guide.md) | `work/c1/outputs/roles.json` | `scripts/c1_check.py roles` |
| Rule extraction (`c1-rules`) | [rule-guide.md](references/rule-guide.md) | `work/c1/outputs/rules.json` | `scripts/c1_check.py rules` |
| Audit, phases 1 and 2 (`c1-review-*`) | [role-guide.md](references/role-guide.md), [rule-guide.md](references/rule-guide.md), [review-guide.md](references/review-guide.md) | notes, then `work/c1/outputs/review.json` | `scripts/c1_check.py review` |

The audit runs in two phases. In phase 1 you read only the source packets and freeze your own inventory; the candidate roles and rules are released to you in phase 2. Never open a candidate before then.

## Review rounds

A review can take up to three rounds, and you may be asked to continue a task you already finished.

- **If you are an author** and receive a response task: the reviewer has raised problems with your answer. For each one, re-read the source. Correct your answer file where the source shows the reviewer is right; leave it and contest where the source supports what you wrote. Then write the response file named on the task card, with one `corrected` or `contested` entry per problem and a reason that cites the source. Change nothing that no problem refers to.
- **If you are a reviewer** and receive a recheck task: read each author's response and the revised answers. Verify corrections against the source, weigh contested points on their evidence, and withdraw a problem when the author is right. Then rewrite your review as a complete review of the answers as they now stand. Raise a new problem only where a revision introduced it.
- Neither side gives in just to end the exchange. If corrections still remain after the third review, the reviewer's remaining corrections are applied as they stand.

## Scripts

All scripts take `RUN_ROOT` as their first argument and import shared helpers from `../../scripts/` (including `c1_common.py` and `c1_evaluators.py`, which Stage C2 also uses).

Run by the analyst holding a task card:

- `scripts/c1_check.py roles | rules | review`: structural check of the matching answer.

Run by the orchestrator only:

- `scripts/c1_packets.py`: builds the role and requirement packets.
- `scripts/c1_resolve.py`: builds the draft review packet (`--draft`) and writes `output/rule_analysis.json`.

A passing check proves schema and reference consistency, not semantic correctness.
