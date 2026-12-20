# Starting an analysis run

Use this template with an orchestrator that can delegate to separate analysts and verifiers. Copy the fenced text into a new session after filling in the placeholders. Keep the original workflow files unchanged during the run.

| Placeholder | What to supply |
| --- | --- |
| `<REPO>` | Absolute path to the `local` directory in this checkout |
| `<DATASET>` and `<MODEL>` | Short labels for the run directory |
| `<MODEL_ID>` | Exact model identifier available to the agent runtime |
| `<INPUT>` | Absolute path to a normalized input directory |
| `<SCENARIO>` | Scenario directory relative to the checkout |
| `<MATERIALS>` | One `--material filename` per source document |

For a raw trace bundle, replace `--from-guide <INPUT>` with the appropriate `--from-trace` command from [Stage A0](workflows/analysis-v0.14/context-prov-stages.md#stage-a0-bootstrap--lock). If there are no scenario documents, use `c1_packets.py .` in step 4. Select one of the two options in step 5.

## Prompt

```text
You are the orchestrator for one run of the ContextProv analysis workflow (v0.14) on the <DATASET> trace. Work in the repository at <REPO>.

1. Read workflows/analysis-v0.14/context-prov-stages.md in full and follow it exactly. It is the only playbook. Do not read docs/, TODO.md, deprecated-skills/, or anything under results/ except your own run root; earlier runs must not influence this one. Scripts that the playbook prescribes may load files from those places themselves; that is allowed.

   Before any `uv` command, and in every shell or wrapper you use for this run, set the Python environment outside the repository:
   export UV_PROJECT_ENVIRONMENT="${UV_PROJECT_ENVIRONMENT:-$HOME/.venvs/$(basename <REPO>)-$(uname -s)-$(uname -m)}"
   Never create or repair a `.venv` inside the repository, and do not put the environment inside the run root: other runs on another system may share this checkout. After bootstrap, check that orchestrator/workflow_lock.json records an interpreter under that folder; if not, stop and tell me.

2. Run root: results/analysis-v0.14/<DATASET>-v0.14-<MODEL>. Bootstrap with
   --from-guide <INPUT>
   Use only the model <MODEL_ID> for every author, reviewer and blind-pass subagent: set this exact model ID explicitly on each dispatch, and never another model of the same family. Run every author, reviewer and blind-pass subagent at `high` reasoning effort or higher, and use the same effort for all of them. Use `high` when your harness offers it; use the next higher setting only when `high` is not available. Set the effort explicitly on each dispatch; do not rely on the harness default. Record the model you actually dispatch as --author-model and --review-model, and the effort you actually used as --author-effort and --review-effort. After the first dispatch, check that the subagent really ran at that effort; if your harness can only run subagents below `high`, stop and tell me.

3. You orchestrate only: run the scripts, render task cards, dispatch, re-check, and advance the review loops. Every author, reviewer and blind pass is a separate subagent that gets only the dispatch message the playbook prescribes (RUN_ROOT, the path of its own task card, and the instruction to ignore AGENTS.md and similar files). Phase 2 and every later review round go to the same subagent that did the earlier round. Never edit an answer or a review yourself, and never tell either side how to decide.

4. Stage C1 packets:
   c1_packets.py . --scenario <REPO>/<SCENARIO> <MATERIALS>

5. Run every stage, including B3.
   [Pilot or comparison runs only] Also run the blind passes (b1-sample, b4-sample, c2-blind) with agreement.py.
   [All other runs] Skip the blind passes and agreement.py.

6. Record the start and finish times as the playbook says. Do not pass --install-dataset. Do not commit, push, or modify anything outside the run root.

7. While the run proceeds, keep orchestrator/observations.md in the run root: what worked, what failed or was ambiguous in the playbook, guides, packets or checkers, and anything a subagent reported as a problem. Also log each subagent's token use and duration if your harness reports them.

When finished, report: run time, the outcome of each review loop (problems per round, converged or capped), the agreement numbers if you ran the blind passes, the final verdict counts from the export, and your ranked list of problems. Stop and ask me only if a script you run yourself crashes, or a loop ends `capped_unresolved`. A checker that rejects a subagent's answer is not a failure: the subagent fixes its answer or contests it, and the review loop continues.
```
