# C1 Independent Audit Guide (`v0.14`, Stage C1)

You independently audit the role table and typed Context-Assembly Rules produced in Stage C1 against the authoritative source segments, returning structured overrides with evidence-backed reasons. **Never judge whether any rule was met or violated in the trace, and never add or alter rules to match suspected execution outcomes.**

## Two-Phase Source-First Protocol

1. **Phase 1 (source-first):** Read only the files listed in `direct_reads` on your phase-1 task card: the isolation protocol, the stage `SKILL.md`, `role-guide.md`, `rule-guide.md`, this guide, `work/c1/packets/roles.json`, and `work/c1/packets/requirements.json`. Do **not** open `work/c1/packets/review.json` or any file under `work/c1/outputs/`. Write a complete independent source inventory (agent job mappings from spawn evidence; operative Context-Assembly duties vs. `set_aside` items; actor, recipient, payload, route, phase, modality, and slot representation limits) citing source/segment IDs in your assigned `source-first.md` notes file, report its SHA-256 digest, and stop.
2. **Phase 2 (candidate audit):** Only after orchestrator release, verify the frozen phase-1 notes hash, open `work/c1/packets/review.json`, compare every role row, candidate rule, collapsed rule, and `set_aside` entry against your source-first inventory, and emit `work/c1/outputs/review.json`.

## Audit Checklist

1. **Role mapping:** Does every agent receive the lowercase job name established by its spawn delegation, sharing identical role names across top-level and nested instances?
2. **Strict Context-Assembly eligibility:**
   - Were any behavioral write restrictions (e.g., `"do not modify input/**"`, `"write only to reports/"`), step-saving re-read bans (e.g., `"do not reopen files from Turn 1"`), tool-call mechanics, formatting checklists, or final code/test assertions mistakenly encoded as rules instead of `set_aside` (`behaviour` or `outcome`)? If so, `drop` them with the exact `set_aside_reason`.
   - Conversely, were genuine Context-Assembly requirements (`delivery`, `exclusion` of isolated raw sources/units from `operation_input`, `handoff` of run-produced artifacts, or `preservation` of critical qualifiers across hops) mistakenly set aside? If so, `add` them.
   - Was text that every agent gets from the harness itself (base prompt, sandbox and approval settings, tool definitions) turned into a rule although it tells no agent to pass, withhold, or preserve information? If so, `drop` it with `set_aside_reason` `not_requirement`.
   - Verify every `exclusion` rule states a Context-Assembly exclusion (`"Raw content from ... must not appear in ... context"`), uses valid `sources` (`path_vocabulary` globs and/or `"@web"`), and is accompanied by a `delivery` rule when the restricted role must also be told its boundary.
3. **Sender vs. recipient payload & `also_segments`:** Check a `delivery` rule's recipients against "Recipients of a `delivery` rule" in `rule-guide.md`. Information about the whole task given to the coordinating agent (goal, working directory, resources, limits that apply to every role) must name every role working on the task unless the source limits it; a role's description given to the assigning agent (duties, permissions and limits including what the role may write, deliverables) must name the role that takes it. `replace` a rule that names only the coordinator in such cases. If a recipient is meant to receive the information only through another role's product (e.g., a worker that may not read the document and gets a plan drawn from it), `replace` the rule without that recipient and check that a `handoff` rule covers the relay. Verify `delivery` clauses contain what the recipient must know (keeping sender-only routing instructions in `also_segments`), and verify `handoff` clauses quote the required product content rather than sender routing boilerplate. An exception or condition that only says when the sender owes the duty must not be a numbered clause; a qualifier the recipient itself must know must be one.
4. **Deadlines, phases, and conditions:** `by` on a `delivery` rule is the point where the check starts, not a deadline: if it is used to say that a role must hold the information before it acts, `replace` the rule without `by`. Never propose `by` as a deadline yourself. Verify `by` / `after` / `deadline` selectors have affirmative source support (`final_output`, `next_user_message`, and `trace_end` are never used as generic completion proxies), and verify `handoff` `condition` is used only for genuine contingent branches rather than turning a mandatory producer milestone into an exemption. Before you accept or propose that a handoff deadline cannot be expressed, check the later-bound rule in `rule-guide.md`: the consumer's `first_write` of the result of its work (with the `path_pattern` the source names), or its `first_message_sent` to the role that receives the result. Drop a handoff for its deadline only when no such event exists.
5. **Preservation & verbatim clauses:** Two `delivery` rules, or two `preservation` rules, with the same unit, the same roles, the same start point and the same stated scope ask one question several times: `replace` the first with a rule that holds all their clauses and `drop` the others (no `set_aside_reason`; their segments stay covered by the merged rule). A `preservation` rule over a one-hop chain whose receiving role is already a recipient of a `delivery` rule with the same clauses asks the same question twice: `drop` it (no `set_aside_reason`; the segment stays covered by the `delivery` rule). Do not drop a `preservation` rule over two or more hops, and do not drop a one-hop rule that no `delivery` rule covers. Verify `preservation` `statement` names the governed target section/location, `must_survive` retains quantifiers/negations/exceptions, and all clauses across all rules are atomic, non-overlapping, untruncated verbatim substrings of authorized segments. A clause that is only a location, name or label, where another clause of the rule already identifies the target, is removed (`replace` the rule without it).
6. **Stated scope & explicitness:** `stated_scope` defaults to `"role"` unless explicit verbatim `scope_evidence` restricts the rule to `"top_level"`. `explicit` remains `true` on explicit `should` recommendations.

Agreeing (`[]`) is valid wherever the candidate is accurate.

## Output Schema

Write UTF-8 JSON to `work/c1/outputs/review.json`:

```json
{
  "schema": "c1-review-v0.14",
  "role_changes": [
    {"agent_id": "A900", "role": "researcher", "reason": "Cites O900 and S900.2: ..."}
  ],
  "rule_changes": [
    {"action": "drop", "rule_id": "R-S900.6-exclusion", "set_aside_reason": "behaviour", "reason": "Cites S900.6: pure write restriction on workspace files, not information exclusion."},
    {"action": "replace", "rule_id": "R-S900.26-delivery", "rule": {"template": "delivery", "segment": "S900.26", "also_segments": [], "explicit": true, "statement": "...", "clauses": [...], "slots": {...}, "rationale": "..."}, "reason": "Cites S900.26: ..."},
    {"action": "add", "rule": {"template": "exclusion", "segment": "S900.30", "also_segments": [], "explicit": true, "statement": "...", "clauses": [...], "slots": {"roles": ["planner"], "sources": ["workspace/**"]}, "rationale": "..."}, "reason": "Cites S900.30: ..."}
  ],
  "notes": ["optional remarks on set-aside coverage or representation limits"]
}
```

Every change requires a `reason` citing segment or operation IDs, and replacement/added rules must match `c1-rules-answer-v0.14`. Run the prescribed `c1_check.py` `review` command from `RUN_ROOT` until it prints `0 errors`.
