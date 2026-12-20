---
name: b3-operation-summary
description: Write short evidence-bound summaries of each operation in a recorded multi-agent trace (purpose, behavior, result) and describe what changed on each modified Context Unit link. Use for Stage B3 of the ContextProv analysis-v0.14 workflow, when a task card assigns an operation-summary batch. The summaries are reading aids for the interface and are never used as evidence by rule extraction or evaluation.
compatibility: Requires the repository's uv project interpreter (Python 3.11+ with ijson, created with uv sync --locked), the data_pipeline package in this repository, and the shared helpers in workflows/analysis-v0.14/scripts. Runs inside a prepared RUN_ROOT under results/.
metadata:
  workflow: analysis-v0.14
  stage: B3
---

# B3: Operation summaries

Stage B3 adds two kinds of text that help a person scan a long trace in the interface: a one-line summary per operation, and a description of what changed on each agent-local `modified` link. A same-version rewording is also shown as `modified`, but Stage B2 writes its description, so it is not in the packets. They do not change provenance links or unit identities, and Stages C1 and C2 never see them.

## How to use this skill

1. Read the isolation protocol and the task card you were given. The task card is authoritative: it lists the files you may read (`direct_reads`), the files a checker may load on your behalf (`checker_only`), and the paths you may write (`writes`).
2. Read [explanation-guide.md](references/explanation-guide.md).
3. Write your answer to the assigned output path, then run the check command printed on the task card from `RUN_ROOT` until it reports `0 error(s)`.

| Pass (task role) | Guide to read | Output | Check script |
| --- | --- | --- | --- |
| Summary batch (`b3-batch`) | [explanation-guide.md](references/explanation-guide.md) | `work/b3/outputs/batch-<name>.json` | `scripts/b3_explanations.py check --batch <name>` |

## Scripts

`scripts/b3_explanations.py` takes `RUN_ROOT` as its first argument and imports shared helpers from `../../scripts/`.

- `check <answer> --batch <name>`: run by the analyst holding a task card.
- `packets`: orchestrator only. Builds bounded batch packets from the B2 state archive.
- `materialize`: orchestrator only. Validates all batches, writes `output/explanation_analysis.json`, and updates `output/guide/`.

A passing check proves schema and reference consistency, not semantic correctness.
