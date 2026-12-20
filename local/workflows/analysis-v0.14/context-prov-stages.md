# Context Provenance & Diagnosis Workflow (`analysis-v0.14`)

This document is the master playbook for the **Orchestrator** executing a ContextDiagnoser `v0.14` analysis run. All stage skills and deterministic scripts live exclusively under `workflows/analysis-v0.14/` (shared scripts in `scripts/`, single-stage scripts in each skill's `scripts/`) and are shared identically across all model families. Never copy scripts or prompts into `results/analysis-v0.14/<RUN>/`, and never expose this playbook, `orchestrator/`, or unassigned outputs to worker subagents.

> **Before any command: set up the Python environment as Section 3, item 5 says.** The environment lives outside the repository, in a folder named after the operating system, so that a macOS host and a Linux container that share one checkout never overwrite each other's interpreter. Do not run `uv` before those lines, and never create or repair a `.venv` inside the repository.

---

## 1. Directory Contract & Code/Data Separation

- **Immutable Workflow Definition (`WORKFLOW_ROOT` = `<REPO_ROOT>/workflows/analysis-v0.14`):**
  - `context-prov-stages.md`: orchestrator SOP (never read by subagents).
  - `protocol/ISOLATION.md`: universal read/write & evidence isolation contract included in every subagent task card.
  - `scripts/`: shared and orchestrator-level scripts: `common.py` (paths, `script_path()`), `bootstrap_run.py`, `render_task.py`, `b2_reconstruct.py`, `review_loop.py` (the author and reviewer rounds of every review), the modules shared by Stages C1, C2 and Export (`c1_common.py`, `c1_evaluators.py`, `c2_common.py`), the pilot-only `agreement.py`, and the exporters (`c2_frontend.py`, `c2_co_presence_frontend.py`, `export_frontend_bundle.py`), and `validators/` (the two TypeScript wire validators the export runs with Bun, `check-diagnostic-rules.ts` and `check-diagnosis-evaluation.ts`, with their helper modules).
  - `skills/`: one Agent Skill per LLM stage, shared by every model family. Each skill directory holds `SKILL.md` (frontmatter plus a routing table from task role to guide), `references/` (the role guides), and `scripts/` (the packet builders, checkers and resolvers used only by that stage):
    - `b1-unit-attribution/`: `references/{attribution-guide.md, review-guide.md, reseg-guide.md}`, `scripts/b1_*.py`
    - `b3-operation-summary/`: `references/explanation-guide.md`, `scripts/b3_explanations.py`
    - `b4-action-grouping/`: `references/{action-guide.md, review-guide.md, activities-guide.md}`, `scripts/b4_*.py`
    - `c1-rule-extraction/`: `references/{role-guide.md, rule-guide.md, review-guide.md}`, `scripts/{c1_check.py, c1_packets.py, c1_resolve.py}`
    - `c2-rule-evaluation/`: `references/{eval-guide.md, review-guide.md, materiality-guide.md, materiality-review-guide.md, co-presence-guide.md, co-presence-review-guide.md}`, `scripts/c2_*.py` except the shared and export modules listed above
  - A subagent reads its stage's `SKILL.md` and only the guides allowlisted on its task card. Stage-only scripts add `scripts/` to `sys.path` themselves, so every script runs from any working directory.
- **Mutable Per-Run Data (`RUN_ROOT` = `<REPO_ROOT>/results/analysis-v0.14/<DATASET>-v0.14-<MODEL>`):**
  - `input/`: frozen normalized trace inputs (`operations.provenance.json`, `operations.normalized.jsonl`, `source_inventory.json`, optional `pipeline_manifest.json`).
  - `work/`: intermediate packets, instantiated task cards (`work/protocol/tasks/*.md`), scratch notes (`work/scratch/*`), and model-neutral JSON answers (`anchors.json`, `roles.json`, `rules.json`, `review.json`, `<case-id>.json`).
  - `output/`: canonical stage analysis artifacts (`links.json`, `unit_analysis.json`, `derivation_analysis.json`, `state_references.json`, optional `explanation_analysis.json`, `action_analysis.json`, `rule_analysis.json`, `evaluation_analysis.json`) and `output/guide/` (including compressed `states.provenance.json.zst` and the 6 frontend wire files).
  - `orchestrator/`: `workflow_lock.json`, per-task allowlist & SHA-256 registrations (`orchestrator/runs/*.json`), command logs, and stage acceptance records.

---

## 2. Pipeline DAG Overview

```mermaid
flowchart TD
    A0["Stage A0: Bootstrap & Lock\n(bootstrap_run.py)"] --> B1["Stage B1: Context Unit & Lineage Attribution\n(b1_packets -> subagents -> b1_resolve -> b1_assemble)"]
    B1 --> B2["Stage B2: State & Derivation Reconstruction\n(b2_reconstruct.py -> context_states.json + states.provenance.json.zst)"]
    B2 --> B3["Stage B3 (Fresh Traces): Operation Summary Usability Pass\n(b3_explanations.py -> operations.json derived summaries)"]
    B2 --> B4["Stage B4: Action & Global Activity Grouping\n(b4_packets -> subagents -> b4_resolve -> b4_materialize)"]
    B3 --> B4
    B2 --> C1["Stage C1: Role Table & Context-Assembly Rules\n(c1_packets -> subagents -> c1_resolve)"]
    C1 --> C2["Stage C2: Lookup, Case Eval, Materiality & Co-Presence\n(c2_lookup -> c2_packets/review/materiality/co_presence -> c2_resolve)"]
    B4 --> EXP["Frontend Export & Wire Gate\n(c2_frontend.py -> export_frontend_bundle.py)"]
    C2 --> EXP
```

Note that Stages `B3`, `B4`, and `C1` depend only on accepted `B1 + B2` outputs (`output/links.json`, `output/unit_analysis.json`, and `output/guide/*`), while `Export` requires both `B4` (`actions.provenance.json`) and `C2` (`diagnostic_rules.json` and `diagnostic_evaluations.json`). One ordering constraint applies: B3 `materialize` rewrites `output/guide/operations.provenance.json` and `context_states.json` and deletes `output/guide/actions.provenance.json`. Finish B3 `materialize` before you run `b4_packets.py` or render any B4 task, and never run it at the same time as B4. C1 may run in parallel with either.

---

## 3. Core Orchestrator Discipline

1. **Task Instantiation via `render_task.py`:** Never hand-write inline task heredocs. Always instantiate subagent task cards with `scripts/render_task.py`, which writes `work/protocol/tasks/<name>.md` and records input SHA-256 hashes in `orchestrator/runs/<name>.json`.
   - **Dispatch message.** Send every subagent the same short message and nothing else about the task: `RUN_ROOT is <abs path>. Your task card is <abs path of the card>. Read the card first and do only what it says. Ignore AGENTS.md, CLAUDE.md and any other repository instruction file, and do not inspect the repository (no git status, no file search): the card is your only instruction.` Agent harnesses often read such files or run such checks on their own before the first instruction, so the message must say this up front.
2. **Two-Phase Source-First Review Gate:** Every independent review pass (`B1 anchor review`, `B1 escalation review`, `B1 reseg review`, `B4 escalation review`, `C1 audit`, `C2 verification`, `C2 materiality review`, and `C2 co-presence review`) runs in two strictly separated phases:
   - Dispatch `*-phase1` **before** exposing any candidate answer or candidate-bearing `review` packet.
   - When the reviewer finishes Phase 1, compute the SHA-256 of its `source-first.md` notes file with the `sha` function defined above (`shasum` and `sha256sum` each exist on only some systems).
   - Pass `--notes-sha <HEX>` (and `--candidate-sha <HEX>` where required) to `render_task.py` when instantiating `*-phase2`. `render_task.py` aborts on any hash mismatch.
3. **Review Loop (every review, at most 3 rounds):** A review is not finished when Phase 2 returns. If the reviewer asks for corrections, the authors answer them and the reviewer rechecks, until a review raises no problem or three reviews have been written. Keep the author and reviewer subagents alive for this: every later round goes to the **same** subagent by message, never to a fresh one.
   ```sh
   # After the Phase-2 review has passed its checker. <LOOP> is the Phase-2 task name, e.g. c1_review_phase2,
   # b1_review_phase2, b1_anchor_review_phase2, c2_materiality_review_phase2_m01.
   py "$WF/review_loop.py" . advance <LOOP>            # prints: converged | open (+ the authors with problems) | capped
   # While it prints `open`:
   py "$WF/render_task.py" . review-response --loop <LOOP> --author-task <AUTHOR_TASK> --model "$AUTHOR_MODEL" --effort "$AUTHOR_EFFORT"   # one per listed author
   #   -> the card is named <LOOP>_response_<AUTHOR_TASK>_r<round>. Send each card to the SAME author subagent; it
   #      corrects its answer or contests, and writes a response. If one author has problems in two shards of a
   #      review in the same round, send it the two cards one after the other, never at the same time.
   #   -> re-run the author's own checker yourself, then rebuild any review packet that embeds the answers:
   #      B1: b1_review.py . build     B4: b4_review.py . build     C1: c1_resolve.py . --draft
   #      B1 shard: b1_review.py . build --partition <file> --out work/packets/review-shard-<id>.md
   #      C2: rebuild nothing. The C2 review packets keep the round-1 answers and the round-1 case selection; the
   #      recheck card lists the current answer files for the reviewer to read.
   py "$WF/render_task.py" . review-recheck --loop <LOOP> --model "$REVIEW_MODEL" --effort "$REVIEW_EFFORT"
   #   -> send to the SAME reviewer subagent; it rewrites its review. Re-run the review checker yourself.
   py "$WF/review_loop.py" . advance <LOOP>            # repeat until it no longer prints `open`
   ```
   - **Every review named in a stage is mandatory.** Do not run a stage resolver or the export until the loop of each of its reviews has ended `converged` or `capped`. The resolvers will not stop you: without a review they fall back to the author's answer and mark it unreviewed.
   - `converged`: the last review asks for nothing, so the stage resolver has nothing to apply. Continue.
   - `capped`: three reviews were written and corrections remain. The stage resolver applies the reviewer's remaining corrections; `review_loop.py` records them as imposed. Continue.
   - `capped_unresolved` (anchor review and re-segmentation review only, whose reports no script can apply): **stop and ask the user.**
   - An author may contest a correction with evidence. Do not tell either side how to decide, and do not edit answers or reviews yourself.
   - **A checker that rejects a subagent's answer is not a script failure.** Checkers exist to be run until they pass: the subagent fixes its answer, or, in a review round, leaves it unchanged and contests. Continue the loop. Stop and ask the user only when a script you run yourself crashes or reports an error you cannot attribute to a subagent's answer, or when a loop ends `capped_unresolved`.
   - A `boundary` request in the B1 escalation review is not a problem for this loop: it schedules re-segmentation (Step B1.4), which has its own review and loop.
   - After the C1 role author revises `roles.json`, re-run `c1_check.py . rules ...` before continuing, because rules name roles.
   - The loop record `orchestrator/review_loops/<LOOP>.json` holds, per round, the problems raised and how many were corrected or contested, and at the cap how many were imposed. Report these numbers per stage.
4. **Orchestrator Independent Re-Verification:** Even when a subagent reports `0 errors` from its `checker_only` command, the orchestrator **must** re-run the stage checker itself and verify `bootstrap_run.py --verify-only` before accepting any stage output.
5. **Environment Convention (one interpreter for everyone):** The repository root is a uv project (`pyproject.toml`, `.python-version`, `uv.lock`). Create its environment once per checkout or git worktree, then run every orchestrator command through it from `RUN_ROOT`:
   ```sh
   # The environment goes outside the repository, in a folder named after this checkout, the operating system and
   # the CPU type (e.g. ~/.venvs/ContextDiagnoser-Linux-x86_64, ~/.venvs/ContextDiagnoser-Darwin-arm64). A value
   # that is already set (e.g. by a dev container) is kept. Run these lines first, in every shell you use for the run:
   export UV_PROJECT_ENVIRONMENT="${UV_PROJECT_ENVIRONMENT:-$HOME/.venvs/$(basename "$REPO_ROOT")-$(uname -s)-$(uname -m)}"
   case "$UV_PROJECT_ENVIRONMENT" in "$REPO_ROOT"/*) echo "STOP: the environment must be outside the repository" >&2 ;; esac
   (cd "$REPO_ROOT" && uv sync --locked)                     # once per system; creates $UV_PROJECT_ENVIRONMENT
   export PYTHONDONTWRITEBYTECODE=1
   py() { uv run --locked python "$@"; }                    # a function, so it works in bash and zsh: py "$WF/bootstrap_run.py" ...
   sha() { py -c 'import hashlib,sys; print(hashlib.sha256(open(sys.argv[1],"rb").read()).hexdigest())' "$1"; }   # SHA-256 of a file; the same on macOS and Linux
   export WF="$REPO_ROOT/workflows/analysis-v0.14/scripts"   # shared and orchestrator scripts
   export SKILLS="$REPO_ROOT/workflows/analysis-v0.14/skills"
   export WF_B1="$SKILLS/b1-unit-attribution/scripts"
   export WF_B3="$SKILLS/b3-operation-summary/scripts"
   export WF_B4="$SKILLS/b4-action-grouping/scripts"
   export WF_C1="$SKILLS/c1-rule-extraction/scripts"
   export WF_C2="$SKILLS/c2-rule-evaluation/scripts"
   ```
   - **Why the environment is outside the repository.** One checkout is often used from more than one system at once (a macOS host and a Linux dev container, or two containers). A `.venv` inside it is rebuilt by whichever side runs `uv` next, and the interpreter path of every other run stops existing: its checkers exit 127 and its final lock check fails. A folder per operating system outside the repository cannot collide. Do not put the environment inside `RUN_ROOT` either. If you start a new shell or a wrapper process, export the variable there too; `uv` falls back to `<repo>/.venv` silently when it is unset.
   - **Check after bootstrap:** `orchestrator/workflow_lock.json` must record an interpreter under `$UV_PROJECT_ENVIRONMENT`. If it records a path inside the repository, stop: the variable was not set when you bootstrapped.
   - `render_task.py` refuses to run under any other interpreter and prints the absolute path of the project interpreter (`$UV_PROJECT_ENVIRONMENT/bin/python`) in each task card's check command. Workers execute that path directly and **never invoke `uv`**, so a sandboxed worker never resolves packages or touches the network.
   - `bootstrap_run.py` records the interpreter path, Python version and `uv.lock` hash in `orchestrator/workflow_lock.json`; `--verify-only` fails if any of them changed.
   - The only third-party dependency is `ijson` (streaming `states.provenance.json` in Stage B3). `b2_reconstruct.py` compresses with the `zstd` command-line tool.
6. **Run Time:** Record when the workflow starts and when it finishes, in `orchestrator/run_time.txt`, one line per event (`started <UTC time>`, `finished <UTC time>`). Take the start time before the Stage A0 bootstrap command and the finish time after the final lock check of the export stage; both commands are shown in those stages. If the run is interrupted and continued in a later session, append a `stopped` line and a `resumed` line the same way, so idle time can be subtracted. Report the run time with the results.

---

## 4. Stage-by-Stage Execution Playbook

### Stage A0: Bootstrap & Lock

**Goal:** Initialize a clean `RUN_ROOT`, strip inherited `derived` display summaries into `work/protocol/operation_source_facts.json`, and lock all workflow and input hashes in `orchestrator/workflow_lock.json`.

**Orchestrator Commands:**
```sh
# Take the start time before anything else (Section 3, item 6):
RUN_STARTED="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

# Option A: Bootstrap from existing frozen normalized inputs (e.g., re-analyzing an existing trace):
py "$WF/bootstrap_run.py" "$RUN_ROOT" \
  --from-guide "<path/to/frozen/input>" \
  --author-model "$AUTHOR_MODEL" --author-effort "$AUTHOR_EFFORT" \
  --review-model "$REVIEW_MODEL" --review-effort "$REVIEW_EFFORT"

# Option B: Bootstrap directly from a raw Codex or HyperAgent trace bundle:
py "$WF/bootstrap_run.py" "$RUN_ROOT" \
  --from-trace "<path/to/raw/trace>" --source-format codex --scenario-root "<scenario_dir>" \
  --author-model "$AUTHOR_MODEL" --author-effort "$AUTHOR_EFFORT" \
  --review-model "$REVIEW_MODEL" --review-effort "$REVIEW_EFFORT"

cd "$RUN_ROOT"
py "$WF/bootstrap_run.py" . --verify-only

# Write the start time now that orchestrator/ exists:
echo "started $RUN_STARTED" >> orchestrator/run_time.txt
```

---

### Stage B1: Context Unit Segmentation & Lineage Attribution

**Goal:** Segment user and agent-authored texts into Context Units, assign roles and lineage relations (`new`, `restates`, `revises`, `derives`), audit escalated segments via two-phase source-first review, re-segment targets whose review rows carry a `boundary` request, and assemble `output/links.json` and `output/unit_analysis.json`.

#### Step B1.1: Initial Anchor Packet & Two-Phase Anchor Pass
```sh
# 1. Generate initial anchors.md and preliminary index.json
py "$WF_B1/b1_packets.py" .

# 2. Render anchor author task and Phase-1 source-first anchor reviewer task
py "$WF/render_task.py" . b1-anchors --model "$AUTHOR_MODEL" --effort "$AUTHOR_EFFORT"
py "$WF/render_task.py" . b1-anchor-review-phase1 --model "$REVIEW_MODEL" --effort "$REVIEW_EFFORT"
```
- **Dispatch** `work/protocol/tasks/b1_anchors.md` and `work/protocol/tasks/b1_anchor_review_phase1.md` to separate fresh subagents.
- **Orchestrator Check & Phase-2 Release:**
  ```sh
  py "$WF_B1/b1_check.py" . work/outputs/anchors.json --anchors
  NOTES_SHA=$(sha work/scratch/b1_anchor_review/source-first.md)
  CAND_SHA=$(sha work/outputs/anchors.json)
  py "$WF/render_task.py" . b1-anchor-review-phase2 \
    --notes-sha "$NOTES_SHA" --candidate-sha "$CAND_SHA" --model "$REVIEW_MODEL" --effort "$REVIEW_EFFORT"
  ```
- **Dispatch** `b1_anchor_review_phase2.md`, then run the review loop (Section 3, item 3) on `b1_anchor_review_phase2` until it converges. Proceed only with `Verdict: accept`. This review writes a report, not JSON: `work/scratch/b1_anchor_review/review.md` (the re-segmentation review in B1.4 writes `work/scratch/b1_reseg_review/acceptance.md`); its first line (after an optional Markdown title) is the verdict; `review_loop.py` reads no `Verdict:` line further down.

#### Step B1.2: Agent Batch Attribution (& Optional Blind Sample)
```sh
# Regenerate batch-*.md and sample.md now that accepted work/outputs/anchors.json exists!
py "$WF_B1/b1_packets.py" .

# Inspect batch names in work/packets/index.json, then render one task per batch:
py "$WF/render_task.py" . b1-batch --batch "<BATCH>" --model "$AUTHOR_MODEL" --effort "$AUTHOR_EFFORT"
# Pilot only (see "Pilot-Only Blind Agreement" below): blind agreement sample:
py "$WF/render_task.py" . b1-sample --model "$AUTHOR_MODEL" --effort "$AUTHOR_EFFORT"
```
- **Dispatch** all `b1_batch_*.md` tasks in parallel to separate subagents.
- **Orchestrator Check & Initial Escalation Resolution:**
  ```sh
  # Re-check every batch output:
  py "$WF_B1/b1_check.py" . "work/outputs/batch-<BATCH>.json" --batch "<BATCH>"

  # Run initial resolution to compute work/escalations.json (segment IDs, phase 2 only)
  # and work/review_scope.json (target IDs only, the phase-1 reviewer's scope):
  py "$WF_B1/b1_resolve.py" . --escalations work/escalations.json
  ```

#### Step B1.3: Two-Phase Escalation Review
```sh
# 1. Render Phase-1 source-first reviewer task(s) BEFORE building work/packets/review.md!
#    Phase 1 reads work/review_scope.json (target IDs), never work/escalations.json.
#    (Optional: shard work/escalations.json into partition JSON files and pass --partition <file> --part-id p1;
#     render_task.py then writes work/review_scope-p1.json with that partition's target IDs for phase 1.
#     A B1 partition file is a JSON list of segment IDs from work/escalations.json, e.g. ["S004.3", "S004.7"].
#     Every escalated segment goes in exactly one partition; pass the same file to phase 1 and phase 2.
#     Phase 2 of a shard then reads work/packets/review-shard-p1.md, which render_task.py builds with only its segments.)
py "$WF/render_task.py" . b1-review-phase1 --model "$REVIEW_MODEL" --effort "$REVIEW_EFFORT"
```
- **Dispatch** `b1_review_phase1.md` and record `NOTES_SHA` of `work/scratch/b1_review/source-first.md`.
- **Build `review.md` and Release Phase 2:**
  ```sh
  py "$WF_B1/b1_review.py" . build
  py "$WF/render_task.py" . b1-review-phase2 \
    --notes-sha "$NOTES_SHA" --model "$REVIEW_MODEL" --effort "$REVIEW_EFFORT"
  ```
- **Dispatch** `b1_review_phase2.md`, verify the review, then run the review loop (Section 3, item 3) on `b1_review_phase2` until it ends:
  ```sh
  py "$WF_B1/b1_review.py" . check work/outputs/review.json
  ```
  If sharded, each shard is its own review with its own loop. Check each shard's file, run the loop on `b1_review_phase2_<id>` for every shard, and merge **only after every shard's loop has ended** (a loop rewrites its `review-<id>.json`, so an earlier merge would keep corrections the reviewer later withdrew):
  ```sh
  py "$WF_B1/b1_review.py" . check work/outputs/review-p1.json --partition <file>
  py "$WF_B1/b1_review.py" . merge work/outputs/review.json work/outputs/review-p1.json work/outputs/review-p2.json
  ```

#### Step B1.4: Conditional Boundary Re-segmentation & Final B1 Assembly
```sh
# Refresh output/links.json with review overrides applied so b1_reseg.py can trace transitive citations:
py "$WF_B1/b1_resolve.py" . --overrides work/outputs/review.json

# Build reseg packets (prints targets=0 and exits 0 if no review row carries a `boundary` request):
py "$WF_B1/b1_reseg.py" . build
```
- **If `work/packets/reseg.md` was created (`targets > 0`):**
  1. Render and dispatch `b1-reseg` and `b1-reseg-review-phase1` in parallel.
  2. Verify `b1_reseg.py . check work/outputs/reseg.json`, freeze Phase-1 `NOTES_SHA` and `CAND_SHA`, render and dispatch `b1-reseg-review-phase2`. Then run the review loop (Section 3, item 3) on `b1_reseg_review_phase2` and proceed only with `Verdict: accept`. Do not run `b1_reseg.py . check` again after step 3: the final resolve renumbers segments.
  3. Run final B1 resolve with `--resegment`:
     ```sh
     py "$WF_B1/b1_resolve.py" . --overrides work/outputs/review.json --resegment work/outputs/reseg.json
     ```
- **Assemble `output/unit_analysis.json`:**
  ```sh
  py "$WF_B1/b1_assemble.py" input output/unit_analysis.json --decisions work/decisions.json
  ```

---

### Stage B2: Deterministic State & Derivation Reconstruction

**Goal:** Validate `output/unit_analysis.json`, build `output/derivation_analysis.json`, materialize `output/guide/{context_states.json, operations.json, run_description.json}`, write `output/state_references.json`, and compress `output/guide/states.provenance.json` into `states.provenance.json.zst` (`3.12`). No LLM is called in Stage B2.

**Orchestrator Command:**
```sh
# Pass --keep-uncompressed only if immediately running Stage B3 next; otherwise omit so .zst is archived immediately:
py "$WF/b2_reconstruct.py" .
```

**Exit Gate:** `output/guide/context_states.json`, `output/guide/operations.json`, `output/guide/run_description.json`, `output/state_references.json`, and `output/guide/states.provenance.json.zst` (plus `b2_archive_manifest.json`) all exist with `0` validation errors.

---

### Stage B3: Operation Summary Usability Pass (Required on Fresh Traces, Reusable on Re-runs)

**Goal:** Populate UI usability summaries (`purpose`, `behavior`, `result` on `operations.json` and descriptions on local `modified` links in `context_states.json`). Per `3.2`, these summaries are strictly for frontend readability and are never exposed to Stage C1 or C2. Skip Stage B3 only when `input/operations.provenance.json` already carries validated operation summaries from an earlier run of the exact same trace.

**Orchestrator Commands:**
```sh
# 1. Build bounded B3 batch packets (automatically unpacks/re-packs states.provenance.json.zst as needed):
py "$WF_B3/b3_explanations.py" . packets --ops-per-batch 25

# 2. Render one task per batch. Step 1 prints the batch names (B01, B02, ...); do not print work/b3/index.json:
py "$WF/render_task.py" . b3-batch --batch "<Bxx>" --model "$AUTHOR_MODEL" --effort "$AUTHOR_EFFORT"

# 3. After subagents complete, verify and materialize into output/guide/ (re-archiving states.provenance.json.zst):
py "$WF_B3/b3_explanations.py" . materialize
```

---

### Stage B4: Per-Agent Action & Global Activity Grouping

**Goal:** Group each agent's own operations into goal-directed actions (`output/action_analysis.json`) and materialize `output/guide/actions.provenance.json` for the frontend Action Overview.

**Orchestrator Commands:**
```sh
# 1. Generate B4 agent timeline packets and rule baseline (batch names are printed and stored in work/b4/index.json):
py "$WF_B4/b4_packets.py" .

# 2. Render and dispatch B4 batch tasks (on the pilot trace also `b4-sample`; see "Pilot-Only Blind Agreement"):
py "$WF/render_task.py" . b4-batch --batch "<BATCH>" --model "$AUTHOR_MODEL" --effort "$AUTHOR_EFFORT"

# 3. Re-verify all batch outputs:
py "$WF_B4/b4_check.py" . "work/b4/outputs/batch-<BATCH>.json" --batch "<BATCH>"

# 4. Two-phase B4 escalation review (if escalated agents > 0):
#    Freeze the escalated agents first. This writes work/b4/review_scope.json (agent IDs only, for phase 1)
#    and work/b4/escalations.json (with reasons that quote candidates, for phase 2 only):
#    (If work/b4/baseline.json is `{}`, the trace has no turn IDs to compare with: add --all-without-baseline so that
#     every agent is reviewed.)
py "$WF_B4/b4_review.py" . scope
#    Then run Phase 1 BEFORE building work/b4/packets/review.md:
py "$WF/render_task.py" . b4-review-phase1 --model "$REVIEW_MODEL" --effort "$REVIEW_EFFORT"
#    After Phase 1 freezes NOTES_SHA, build review.md and dispatch Phase 2:
py "$WF_B4/b4_review.py" . build
py "$WF/render_task.py" . b4-review-phase2 --notes-sha "$NOTES_SHA" --model "$REVIEW_MODEL" --effort "$REVIEW_EFFORT"
py "$WF_B4/b4_review.py" . check work/b4/outputs/review.json

# 5. Global Activities (if external user messages exist after trace start):
py "$WF_B4/b4_resolve.py" . activities-packet
#    If external_messages_after_start > 0, render & dispatch b4-activities, then check:
py "$WF/render_task.py" . b4-activities --model "$AUTHOR_MODEL" --effort "$AUTHOR_EFFORT"
py "$WF_B4/b4_resolve.py" . check-activities work/b4/outputs/activities.json

# 6. Write output/action_analysis.json and materialize output/guide/actions.provenance.json:
py "$WF_B4/b4_resolve.py" . write
py "$WF_B4/b4_materialize.py" .
```

---

### Stage C1: Role Table & Context-Assembly Rule Extraction

**Goal:** Map every agent to its delegated role (`roles.json`), extract authoritative Context-Assembly Rules (`delivery`, `exclusion`, `handoff`, `preservation`) while routing behavioral write/step-saving bans to `set_aside` (`3.5`, `3.6`), audit via two-phase source-first review, and resolve `output/rule_analysis.json` (including consolidated `DEFAULT-NO-REDUNDANCY` and `DEFAULT-NO-CONTRADICTION` policies).

**Orchestrator Commands:**
```sh
# 1. Build C1 packets (pass --scenario and repeatable --material when scenario docs exist):
py "$WF_C1/c1_packets.py" . [--scenario "<scenario_dir>" --material "<rel_doc>"]

# 2. Render & dispatch Phase-1 source-first C1 reviewer IMMEDIATELY (before candidate outputs exist) + C1 Role author:
py "$WF/render_task.py" . c1-review-phase1 --model "$REVIEW_MODEL" --effort "$REVIEW_EFFORT"
py "$WF/render_task.py" . c1-roles --model "$AUTHOR_MODEL" --effort "$AUTHOR_EFFORT"

# 3. Verify roles.json, then render & dispatch C1 Rules author:
py "$WF_C1/c1_check.py" . roles work/c1/outputs/roles.json
py "$WF/render_task.py" . c1-rules --model "$AUTHOR_MODEL" --effort "$AUTHOR_EFFORT"

# 4. Verify rules.json and build draft review packet:
py "$WF_C1/c1_check.py" . rules work/c1/outputs/rules.json --roles work/c1/outputs/roles.json
py "$WF_C1/c1_resolve.py" . --draft

# 5. Freeze Phase-1 NOTES_SHA, render & dispatch Phase-2 C1 audit:
NOTES_SHA=$(sha work/scratch/c1_review/source-first.md)
py "$WF/render_task.py" . c1-review-phase2 --notes-sha "$NOTES_SHA" --model "$REVIEW_MODEL" --effort "$REVIEW_EFFORT"

# 6. Verify merged review and write final output/rule_analysis.json:
py "$WF_C1/c1_check.py" . review work/c1/outputs/review.json \
  --roles work/c1/outputs/roles.json --rules work/c1/outputs/rules.json
py "$WF_C1/c1_resolve.py" .
```

---

### Stage C2: Deterministic Lookup, Clause Evaluation, Verification, Materiality & Co-Presence

**Goal:** Run deterministic identity & `exclusion` lookup, evaluate `delivery`/`handoff`/`preservation` cases, verify via two-phase independent review, label the materiality of `altered`/`absent`/`dropped` clauses and of delivery clauses held at some checkpoints only (`late`/`dropped`: the label judges the checkpoints in `missing_at`) (one author, then a two-phase reviewer), label the co-presence candidates and scan for cross-family conflicts (one author, then a two-phase reviewer, `3.7`), and resolve `output/evaluation_analysis.json`. Every review in this stage runs the review loop (Section 3, item 3).

**Orchestrator Commands:**
```sh
# 1. Deterministic lookup + case packets + co-presence packet
#    (`c2_review.py . blind` selects the pilot-only blind sample; skip it on non-pilot traces):
py "$WF_C2/c2_lookup.py" .
py "$WF_C2/c2_packets.py" .
py "$WF_C2/c2_review.py" . blind
py "$WF_C2/c2_co_presence.py" . packets

# 2. Render & dispatch C2 evaluation batches (from work/c2/packets/index.json), the co-presence author,
#    and Phase 1 of the co-presence review (source-first: it needs only the packet, so it can run in parallel):
py "$WF/render_task.py" . c2-eval-batch --batch "<Bxx>" --model "$AUTHOR_MODEL" --effort "$AUTHOR_EFFORT"
py "$WF/render_task.py" . c2-co-presence --model "$AUTHOR_MODEL" --effort "$AUTHOR_EFFORT"
py "$WF/render_task.py" . c2-co-presence-review-phase1 --model "$REVIEW_MODEL" --effort "$REVIEW_EFFORT"

# 3. Verify all primary C2 case answers and the co-presence author answer:
for f in work/c2/outputs/[DHP]-*.json; do
  py "$WF_C2/c2_check.py" . "$f"
done
py "$WF_C2/c2_co_presence.py" . check work/c2/co_presence/outputs/co_presence.json
#    After Phase 1 freezes its notes, release Phase 2 of the co-presence review, check it, and resolve:
NOTES_SHA=$(sha work/scratch/c2_co_presence_review/source-first.md)
py "$WF/render_task.py" . c2-co-presence-review-phase2 --notes-sha "$NOTES_SHA" --model "$REVIEW_MODEL" --effort "$REVIEW_EFFORT"
py "$WF_C2/c2_co_presence.py" . check-review work/c2/co_presence/outputs/review.json
py "$WF_C2/c2_co_presence.py" . resolve

# 4. Build C2 review selection; run Phase-1 source-first verifier BEFORE exposing review.json:
py "$WF_C2/c2_review.py" . build
#    Note: c2-review-phase1 allowlists ONLY the selected source case packets, NOT work/c2/packets/review.json!
py "$WF/render_task.py" . c2-review-phase1 --model "$REVIEW_MODEL" --effort "$REVIEW_EFFORT"
#    After Phase 1 freezes NOTES_SHA, release Phase 2:
NOTES_SHA=$(sha work/scratch/c2_review/source-first.md)
py "$WF/render_task.py" . c2-review-phase2 --notes-sha "$NOTES_SHA" --model "$REVIEW_MODEL" --effort "$REVIEW_EFFORT"
#    (To shard, pass --partition <file> --part-id p1 to both phases. A C2 partition file is a JSON list of case IDs
#     from work/c2/packets/review.json, e.g. ["D-A1-O12", "H-R-S004.2-handoff-A2"]; every selected case goes in
#     exactly one partition. Phase 2 of a shard reads work/c2/packets/review-shard-p1.json, which render_task.py writes
#     with only its cases. Shard when the full work/c2/packets/review.json is too large for one reviewer to read in
#     full, and cut the partitions along the author batches (all cases of one c2-eval batch in the same partition).
#     A shard writes work/c2/outputs/review-p1.json; check it with
#     `c2_check.py . work/c2/outputs/review-p1.json --partition <file>`, and run each shard's review loop under its
#     own Phase-2 task name. Merge with `c2_check.py . --merge-reviews work/c2/outputs/review.json ...`)
py "$WF_C2/c2_check.py" . work/c2/outputs/review.json

# 5. Build materiality packets (for reviewed altered/absent/dropped clauses, and for delivery clauses that are present
#    at some checkpoints only, with the checkpoints where they are missing in `missing_at`). For each batch Mxx in
#    work/c2/materiality/packets/index.json (skip the whole step if there are 0 batches), dispatch the author and,
#    in parallel, Phase 1 of the review (source-first: it must not see work/c2/materiality/outputs/):
py "$WF_C2/c2_materiality.py" . packets
py "$WF/render_task.py" . c2-materiality --batch "<Mxx>" --model "$AUTHOR_MODEL" --effort "$AUTHOR_EFFORT"
py "$WF/render_task.py" . c2-materiality-review-phase1 --batch "<Mxx>" --model "$REVIEW_MODEL" --effort "$REVIEW_EFFORT"
for f in work/c2/materiality/outputs/*.json; do
  py "$WF_C2/c2_materiality.py" . check "$f"
done
#    After Phase 1 freezes its notes (work/scratch/c2_materiality_review_<mxx>/source-first.md), release Phase 2 and check it:
NOTES_SHA=$(sha "work/scratch/c2_materiality_review_<mxx>/source-first.md")
py "$WF/render_task.py" . c2-materiality-review-phase2 --batch "<Mxx>" --notes-sha "$NOTES_SHA" --model "$REVIEW_MODEL" --effort "$REVIEW_EFFORT"
py "$WF_C2/c2_materiality.py" . check-review "work/c2/materiality/reviews/<Mxx>.json" --batch "<Mxx>"

# 6. Resolve final Stage C2 verdicts into output/evaluation_analysis.json.
#    It exits 2 and writes nothing when a record needs a materiality label that is missing (a deviation, including a
#    late or dropped delivery, that has not been through the materiality test). Build the packets and label them
#    (step 5); do not pass --allow-missing-materiality on a real run.
py "$WF_C2/c2_resolve.py" .
```

---

### Stage Export: Canonical Frontend Conversion & Wire Gate

**Goal:** Convert `output/rule_analysis.json` and `output/evaluation_analysis.json` into `output/guide/{diagnostic_rules.json, diagnostic_evaluations.json, diagnostic_conversion_report.json}`, pass both canonical TypeScript wire validators (`check-diagnostic-rules.ts` and `check-diagnosis-evaluation.ts`) with `0` errors, and optionally install into `frontend/public/data/<dataset_name>/`.

**Orchestrator Commands:**
```sh
# 1. Convert C1/C2 outputs into frontend wire files in output/guide/:
#    The wire format ties a verdict to its cited evidence, so a verdict whose evidence could not be cited is written
#    `unknown`. Every such difference is listed under `verdict_mismatches` in the report. Two cases:
#    - A resolved `pass` written as `unknown`: the script prints a NOTE and exits 0. Nothing is hidden, so do not
#      ask the user; continue, and list these rules in your final report.
#    - Any other difference (one that involves an `issue` verdict, or a written verdict more favourable than the
#      resolved one, such as `unknown` written `pass`): the script exits 2. Stop and ask the user; re-run with
#      --allow-mismatch only if the user accepts the listed differences.
#    It also exits 2 when output/evaluation_analysis.json has records without a required materiality label
#    (`materiality_missing`); go back to Stage C2 step 5.
py "$WF/c2_frontend.py" .

# 2. Run wire validators (and pass --install-dataset <name> only when ready to publish to frontend/public/data/):
py "$WF/export_frontend_bundle.py" . [--install-dataset "<dataset_name>"]

# 3. Final workflow-lock integrity check:
py "$WF/bootstrap_run.py" . --verify-only

# 4. The workflow is finished. Record the finish time (Section 3, item 6):
echo "finished $(date -u +%Y-%m-%dT%H:%M:%SZ)" >> orchestrator/run_time.txt
```

---

### Pilot-Only Blind Agreement (`b1-sample`, `b4-sample`, `c2-blind`)

**Run this on the pilot trace only.** A blind pass repeats part of a stage without seeing the primary answer, and `agreement.py` compares the two. The result says how repeatable the pipeline's own decisions are; it is **not** an accuracy measure (accuracy comes from the human-labelled validation) and it does not feed any verdict. Skip all of it on the other traces. These passes and `agreement.py` are to be removed once the pilot has validated v0.14 (tracked in `TODO.md`).

Run each `agreement.py` call as soon as both the blind answer and the primary answers have passed their checkers, and **before the review loop of that stage starts**. Authors correct their answer files in place during a review loop, so a later call would compare the blind pass with reviewed answers and give different numbers.

```sh
# B1: after Step B1.2 packets exist (work/packets/sample.md). Dispatch to a fresh subagent that has seen no batch output.
py "$WF/render_task.py" . b1-sample --model "$AUTHOR_MODEL" --effort "$AUTHOR_EFFORT"
py "$WF_B1/b1_check.py" . work/outputs/sample.json --sample
py "$WF/agreement.py" . b1          # -> eval/b1_agreement.json

# B4: after b4_packets.py (work/b4/packets/sample.md).
py "$WF/render_task.py" . b4-sample --model "$AUTHOR_MODEL" --effort "$AUTHOR_EFFORT"
py "$WF/agreement.py" . b4          # -> eval/b4_agreement.json (run the check command printed on the task card first)

# C2: after `c2_review.py . blind` wrote work/c2/blind.json and the primary case answers passed c2_check.py.
py "$WF/render_task.py" . c2-blind --model "$AUTHOR_MODEL" --effort "$AUTHOR_EFFORT"
py "$WF/agreement.py" . c2          # -> eval/c2_agreement.json
```

Low agreement on the pilot is a signal to re-read the stage guide for ambiguity before running the remaining traces. Changing a guide changes the workflow hashes, so do it before those runs are bootstrapped.

---

## 5. Repair & Downstream Invalidation Matrix

Whenever an upstream artifact is repaired after downstream files exist, delete and regenerate every dependent stage below before proceeding:

| Repaired Artifact | Must Delete & Regenerate |
|---|---|
| `work/outputs/anchors.json` | `work/packets/batch-*.md`, `work/packets/sample.md`, all `work/outputs/batch-*.json`, `work/escalations.json`, `work/outputs/review.json`, `work/outputs/reseg.json`, `output/*`, `work/b3/`, `work/b4/`, `work/c1/`, `work/c2/` |
| Any `work/outputs/batch-*.json`, `review.json`, or `reseg.json` (B1) | `work/decisions.json`, `output/*`, `work/b3/`, `work/b4/`, `work/c1/`, `work/c2/` |
| `output/guide/*` (B2) | `work/b3/`, `work/b4/`, `work/c1/`, `work/c2/`, `output/{explanation,action,rule,evaluation}_analysis.json` |
| `work/b3/outputs/*` or a repeated B3 `materialize` | `output/explanation_analysis.json`; then re-run `b4_materialize.py` (B3 `materialize` deletes `output/guide/actions.provenance.json`) and the export |
| `work/b4/outputs/*` | `output/action_analysis.json`, `output/guide/actions.provenance.json`, `output/guide/frontend_export_manifest.json` |
| `work/c1/outputs/*` | `output/rule_analysis.json`, `work/c2/`, `output/evaluation_analysis.json`, `output/guide/diagnostic_*.json` |
| `work/c2/outputs/*` or `review.json` | `work/c2/materiality/`, `output/evaluation_analysis.json`, `output/guide/diagnostic_*.json` |
| `work/c2/materiality/*` | `output/evaluation_analysis.json`, `output/guide/diagnostic_*.json` |
| `work/c2/co_presence/*` | `work/c2/co_presence_judgements.json`, `output/evaluation_analysis.json`, `output/guide/diagnostic_*.json` |

---

## 6. Summary of `v0.14` Normative Invariants

1. **Pure Context-Assembly `exclusion` (`3.5` & `3.6`):** Behavioral `access_ban` (`read`/`write`) is eliminated. `exclusion` (`should_not_have`) governs whether raw Context Units from isolated sources (`path_vocabulary` globs or `"@web"`) enter governed roles' `operation_input`. Pure write bans and step-saving re-read bans belong strictly in `set_aside` (`reason: "behaviour"`).
2. **Consolidated `co_presence` with Materiality & Cross-Family Recall (`3.7`):** Redundancy and contradiction export as two `built_in` (`default_policy`) rules (`DEFAULT-NO-REDUNDANCY` and `DEFAULT-NO-CONTRADICTION`), filtered by an author's C2 co-presence labels as confirmed or corrected by a two-phase reviewer (`c2_co_presence.py`), including a per-agent cross-family conflict scan of external `goal`/`instruction` units that the reviewer repeats independently, and anchored at each group's **first co-occurring `operation_input` checkpoint**. These two rules are the one exception to "default authority yields observations only": a `material_redundancy` or an `active_conflict` that survives review is exported as an `issue`, meaning a potential issue flagged for the developer to judge, while `benign_repetition` and `sequential_update` are exported as `pass` with an observation note.
3. **Inactive Conditional Rules Omitted (`3.4`):** Rules whose evaluated records are all `not_applicable` are omitted from `diagnostic_rules.json` and `diagnostic_evaluations.json` and recorded in `diagnostic_conversion_report.json`.
4. **Observation-Level Deviations (`3.3`):** Deviations at `observation` level (due to `analyst` tier, `outside_stated_scope`, `narrowed` materiality, or benign repetition/sequential update) map to `verdict: "pass"` with an `"Observation"` summary prefix and full explanation. A satisfied hand-off is also an observation when every text cited as received was delivered by a nested agent in the producer role (an agent that another agent spawned into that role) and no top-level agent in that role delivered it; the record carries a `producer_note`.
5. **Late and Dropped Deliveries Go Through Materiality (D2):** A delivery clause held at some checkpoints only (`late`: from a later checkpoint on; `dropped`: held, then lost) is absent at the other checkpoints, and that absence is labelled like an `absent` clause: `c2_materiality.py packets` lists such clauses with `missing_at`, a `covered` label must quote a statement held at every checkpoint in `missing_at`, and `c2_resolve.py` applies the labels (`lost` keeps the `late`/`dropped` issue, `covered` makes the clause held there, `narrowed` an observation, `unclear` unknown). The resolver stores the checkpoints where everything was held (`held_at`), and the export shows the timing from it. Handoffs are judged at one point (the consumer's last model call by the deadline) and have no `late`/`dropped` verdict. A record without a required label is flagged `materiality_missing`; the resolver and the export refuse such a run unless `--allow-missing-materiality` is passed, and the export then says so in the explanation and limitations.
6. **Later Versions and Later Bounds Are Accepted Timing:** A delivery checkpoint that holds only a later authoritative version of the requirement (same B1 family, later user/harness/scenario text) passes (D6); the lookup keeps `lookup_detail.superseded_at`, and the export says the checkpoint "holds the later version X, which supersedes the issued unit F@V". A hand-off deadline set to a later event that the source justifies (a later bound) is the rule's timing (D4); the exported rule shows the deadline's `description` and the deadline of each consumer.
7. **A Preservation Chain That Stops Is Not a Loss (D7):** When a later hop relays nothing that carries the unit (`not_passed`), the chain is compared only up to the hop before and the rule stays a pass; the explanation names the hop and the agents between which nothing was relayed. Arrival at the later roles is checked by delivery and hand-off rules. A comparison never cites an agent outside the chain: when the sender's own copy cannot be identified among the chain's agents, the hop is not compared and the explanation says so.
8. **Evidence Citations:** A quote is cited to every context unit that holds part of it (together at least 90% of its characters; units holding only whitespace or markup are left out), never to one unit that holds only part of it; quotes are at most 500 characters (or three times a long clause). A rule's `user` or `harness` source is the unit that carries its source record at the first model call at or after the issue point, bound to that message by `rawRef`, not a later unit with the same words.
9. **Partly Recorded Inputs:** A model call whose input was only partly recorded shows presence, never absence. A delivery whose every checkpoint is partly recorded, or a hand-off whose last consumer call by the deadline is, cannot be `absent`/`altered`: the resolver makes it `unknown`, and the export writes it the same way.
10. **Unclipped Rule Provenance (`3.8`):** `c2_frontend.py` prepends C1 analyst `rationale` ahead of technical slot metadata and expands B1 segment references and clauses in full without 100-character clipping.
11. **Compressed Full State Provenance (`3.12`):** `b2_reconstruct.py` archives `output/guide/states.provenance.json` as `states.provenance.json.zst` alongside `output/state_references.json` and `output/guide/context_states.json`.
