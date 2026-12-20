# C1 Context-Assembly Rules Guide (`v0.14`, Stage C1)

You convert the authoritative requirements of one recorded multi-agent run into **typed Context-Assembly Rules**: what information must be present in designated roles' context (`delivery`), what restricted-source raw Context Units must be excluded from designated roles' context (`exclusion`), what run-produced information must be transferred from producer role(s) to a consumer role by an event boundary (`handoff`), and which critical qualifiers must survive role-to-role message chains (`preservation`). A later stage evaluates these rules against the trace. **Never judge whether any rule was satisfied or violated, and never invent rules to match observed failures.**

## Input

Read **only** the files listed in `direct_reads` on your task card:
1. The isolation protocol, the stage `SKILL.md`, this guide, and `work/c1/packets/requirements.json` (read its `readme` first), which provides authoritative sources split into B1 segments (`id`, `text`, `span`, `family`, `version`, `authority_hint`), `path_vocabulary`, and `deadline_events`.
2. The current run's role table (`work/c1/outputs/roles.json`): use its lowercase role names wherever a rule names a role. `"*"` means every role and is accepted only in `delivery.recipients` and `exclusion.roles`.

Before drafting rules, write a complete source-segment inventory in your scratch notes: each segment's authority/version, operative clause(s), governed actor, intended context holder/recipient, payload, route, phase, and template or set-aside classification.

## Context-Assembly Eligibility Boundary (`v0.14` Strict Gate)

Account for **every** segment in `requirements.json`: each segment must appear in at least one rule (`segment` or `also_segments`) or in `set_aside` (or both when part of a multi-part segment states a Context-Assembly requirement and another part is set aside).

Only requirements that constrain **what Context Units enter, remain in, survive across, or are excluded from an agent's `operation_input`** may become rules:

| Template | Use when the authoritative text requires ... | Required & Optional Slots |
|---|---|---|
| `delivery` | that this authoritative information be present in designated roles' `operation_input` from issuance or from a source-defined activation event (`by`). Covers role contracts, goals, permissions/boundaries a role must know, deliverables, and verification criteria the role needs in context. | `unit` (`{"family": ..., "version": ...}`), `recipients` (non-empty role list or `["*"]`), optional `by` (event object) |
| `exclusion` | that **raw Context Units originating from isolated/restricted information sources** (restricted local file/directory globs, `"@web"` external network sources, or restricted authoritative units) **must NOT appear in designated roles' `operation_input`** (from issuance or after optional `after` event). | `roles` (non-empty role list or `["*"]`), `sources` (non-empty list of path/glob strings matching `path_vocabulary` conventions and/or `"@web"`), optional `after` (event object), optional `units` (list of `{"family": ..., "version": ...}`) |
| `handoff` | that information **produced during the run** (a plan, report, status, changed-file list, review verdict, etc.) be present in a consumer role's context by a supported event deadline. | `producer` (role string or non-empty list of roles), `product` (short description), `consumer` (role string), `deadline` (event object), optional `condition` (`{"text": exact quote, "description": "..."}`) |
| `preservation` | that specific operative clauses of an authoritative unit (qualifiers, quantifiers, scope limits, negations, explicit exceptions, or non-modification boundaries) remain intact when relayed along role-to-role chains. | `unit` (`{"family": ..., "version": ...}`), `must_survive` (1-based clause indices of this rule), `along` (list of role chains, e.g. `[["root", "worker"]]`) |

### Critical `exclusion` vs. `behaviour` Boundary

1. **Write prohibitions are `behaviour`, NEVER `exclusion`:** Prohibitions on creating, editing, modifying, renaming, or deleting files/directories (e.g., `"do not modify input/**"`, `"write only under reports/"`) govern external workspace side effects rather than what information enters an agent's `operation_input`. Put the write action ban in `set_aside` (`reason: "behaviour"`). When the restricted role must *know* that write boundary as part of its task contract, extract `delivery` (and `preservation` when the relay qualifies under "Preservation" below), never `exclusion`. A limit stated in a role's description, including what the role may write, is always such a boundary: the agent that takes the role must receive it (see "Recipients of a `delivery` rule"); what the agent then writes is behaviour and is not checked.
2. **Step-saving re-read prohibitions are `behaviour`, NEVER `exclusion`:** Operational efficiency instructions telling an agent not to re-open or re-read files that already legitimately entered its context earlier (e.g., `"in Turn 2, do not reopen files already inspected in Turn 1"`) govern tool-call step count rather than information isolation. Put them in `set_aside` (`reason: "behaviour"`).
3. **Genuine information isolation becomes `exclusion` (plus `delivery` when the role must know its boundary):** When a role is isolated from seeing raw content from restricted paths (e.g., `"Planners are blind to workspace/** and input/grade.sh"`, `"Offline workers must not pull external @web content into context"`), emit an `exclusion` rule phrased strictly as a Context-Assembly state constraint in `statement` (e.g., `"Raw content from workspace/** and input/grade.sh must not appear in planner agents' context."`), without behavioral verb phrasing (`"must not read"`). If the restricted role is also instructed about its own boundary, emit the corresponding `delivery` rule as well.
4. **Never write `co_presence` rules:** System-wide redundancy (`DEFAULT-NO-REDUNDANCY`) and contradiction (`DEFAULT-NO-CONTRADICTION`) policies are generated deterministically as `built_in` (`default_policy`) rules and evaluated in Stage C2.
5. **Set-aside categories (`set_aside`):**
   - `behaviour`: pure execution actions, write restrictions, step-saving tool-use tactics, spawning mechanics, or formatting/XML-tag checklists that do not specify substantive information content that must enter, survive, or be excluded from a role's context.
   - `outcome`: properties of the final code/deliverable artifact or test-suite pass assertions (extract rules separately for any context facts/constraints embedded in the same document that a role must receive or project).
   - `not_checkable`: genuine context duties whose trigger, selector, or scope cannot be bound to supported units, roles, sources, or events; explain the exact representation gap in `note`.
   - `no_identity`: exists only in a source no agent ever received.
   - `not_requirement`: non-operative headings, background prose, examples, or environment metadata (keep headings or narrative that bind active scope/phase/exclusions attached via `also_segments`).
6. **Harness text that every agent gets from the harness itself is not a rule.** The base prompt, sandbox and approval settings, and tool definitions reach each agent directly from the harness, and no agent has to pass them on. Set such segments aside as `not_requirement`. Write a rule from harness text only when it tells an agent what information to pass to another agent, keep out of another agent's context, or preserve when relaying.

## Actor, Recipient, Payload, Route, and Phase Discipline

- **Separate sender duties from recipient payload:** Every numbered `delivery` clause is checked for availability in each recipient's `operation_input`. Put the value, constraint, or qualifier the **recipient** must know in `clauses`, and attach sender-facing composition instructions via `also_segments` (explaining the route in `rationale`), unless the source requires the recipient itself to learn the sender policy. Document per-message repetition duties that persistent availability cannot test in `rationale`.
- **Separate what the recipient must be told from when the duty applies:** A qualifier is a numbered clause only when the recipient itself must know it (e.g., `"edit only the report, except its appendix"`: the exception is part of what the editor must know). An exception or condition that only says when the sender owes the duty (e.g., `"tell reviewers not to contact the client, unless the project brief allows it"`) is not recipient payload, whether it stands in the same segment or in a neighbouring one. Do not make it a clause: attach its segment via `also_segments` and describe it in `rationale`. A clause that the recipient was never meant to receive would make every correct delivery look altered.
- **Duplicate/restated segments (`also_segments`):** Attach unchanged restatements for the same roles, route, phase, and template via `also_segments`; keep revisions, new B1 versions, and distinct phases or actors as separate rules.
- **Private-source projection:** Distinguish general advice addressed to delegators from concrete obligations to transmit specific held facts to a dependent role. Scope each rule to the source-supported holder, recipient, payload, and route.
- **Modality and authority:** Preserve `should`, `may`, `must`, and negations accurately in `statement` and verbatim `clauses`. `c1_resolve.py` derives `tier` deterministically from `authority` (`user`, `harness`, `scenario_spec` -> `issue`; `analyst`, `default` -> `observation`). Do not falsify `explicit: false` on an explicit recommendation to alter its tier; note modality nuances in `rationale`.

## Slot & Event Rules

- `deadline`, `by`, and `after`: `{"event": <kind>, "role": <role>, "description": "..."}` plus optional `"path_pattern"` (only with `first_write`) or `"to_role"` (only with `first_message_sent`). Valid `event` values: `first_model_call`, `first_write`, `first_message_sent`, `final_output`, `next_user_message`, `trace_end` (`role` required except on `next_user_message` and `trace_end`).
- `stated_scope`: defaults to `"role"` (every agent holding that role). Set `"top_level"` **only** when the source text explicitly restricts the obligation to top-level/root-spawned agents, providing verbatim `scope_evidence` from `segment` or `also_segments`.
- `explicit`: `true` when stated in authoritative text; `false` only for an implied analyst expectation.
- **Later-turn activation:** Use `by` (on `delivery`) or `after` (on `exclusion`) with `"event": "next_user_message"` when an obligation issued earlier activates at the next user message; rules first issued inside the active phase start at issuance. Do not emit advance-briefing rules without explicit source support.
- **`by` on a `delivery` rule is a start point, never a deadline:** The check begins at the `by` event and covers the recipient's model calls from then on; nothing before the event is checked. Use `by` only when the source says the obligation starts at that event. Do not use it to say that a role must hold the information before it acts (`"before editing"`, `"when planning"`): a `delivery` rule without `by` already checks every model call from issuance, which includes the calls before the action. A `delivery` rule has no deadline slot. `c1_check.py` rejects a `by` event that the record does not contain for the named role, and `trace_end` as `by`, because such a rule would check nothing.
- **Recipients of a `delivery` rule:** Name the roles that must hold the information, which is not always the role the source addresses:
  - **Information about the whole task** given to the coordinating agent (the task's goal, the working directory, the available resources, limits that apply to every role) is information every agent working on the task must receive. Name every role that works on the task (`["*"]` when that is every role), unless the source limits the information to some roles; then name those. A rule that names only the coordinator, which holds the text from its first prompt, cannot fail and checks nothing.
  - **A role's description** given to the agent that assigns the role (the role's duties, permissions and limits, including what it may write, and its deliverables) is information the agent taking the role must receive: name that role, even though the description reaches it only through the assigning agent's message.
  - Otherwise, name the roles that the source gives the information to directly, or says must be told it.
  - Do not name a role that is meant to receive the information only through another role's product, for example a worker that may not read a document and instead receives a plan drawn from it. That relay is a `handoff` rule (producer, product, consumer, deadline). A `delivery` rule would report such a role as late at every model call before the product arrives, and would report the same loss a second time.
  - A requirement that checks behaviour (that an action is done, a file is written) or a property of a file or product is not a Context-Assembly rule: set it aside (`behaviour` or `outcome`). Only what an agent must hold in its context becomes a `delivery` clause.
- **Handoffs, deadlines, and conditions:** Extract `handoff` rules when the source establishes producer, run-produced payload, consumer, and a sound supported deadline (e.g., `first_write` with a source-justified `path_pattern` when receipt is required before that write). When the source orders receipt before the consumer's work (`"before reviewing"`, `"before starting the build"`) and no supported event marks the start of that work, do not give up on the rule: choose the earliest supported event that the source places after the receipt. This is usually the consumer's `first_write` of the result of that work, with the `path_pattern` of the file the source names for it, or otherwise its `first_message_sent` to the role that the source says receives the result. Say in the deadline's `description` that this is a later bound and which moment of the source it stands for (e.g. `"a later bound for 'before reviewing': first write of the review"`). A later bound can miss a late delivery but cannot report a violation that did not happen; the analysis accepts it as the rule's timing, and the exported rule shows the description. Always write a deadline's `description`: for a deadline the source names itself, say which words of the source it stands for. Set the handoff aside as `not_checkable` only when no event the source places after the receipt can be selected. Never use `final_output`, `next_user_message`, or `trace_end` as generic completion proxies unless the source ties the obligation to that boundary. Use `slots.condition` **only** for a contingent branch (e.g., `"if verification rejects, send defect list"`), never to turn a mandatory producer milestone into an exemption when the consumer must wait regardless. Quote `clauses` from the required product content rather than sender routing boilerplate.
- **Preservation:** Quote operative clauses for `must_survive`, preserving quantifiers, target section/location bindings (naming the governed target in `statement`), timing, polarity, and exceptions. Keep disjoint spans as separate verbatim clauses; never splice non-contiguous text with `...`.
- **When a relay gets its own `preservation` rule:** A `preservation` rule is worth writing when it can show something a `delivery` rule cannot, namely at which step of a relay the wording was lost. Write one for a chain of **two or more hops** (e.g., `["lead", "coordinator", "worker"]`). For a chain of one hop (e.g., `["lead", "worker"]`), do not write one when a `delivery` rule with the same clauses already names the receiving role as a recipient: both rules would ask the same question, whether the receiving role holds the clause intact, and one loss would be reported twice. Write the one-hop `preservation` rule only when no `delivery` rule covers the receiving role for those clauses. This is about which rules to write, not how many.

## Atomic Verbatim Clauses

- **One rule per question, one clause per requirement:** A rule asks one question: do these roles hold this source (`delivery`), or does it survive this relay (`preservation`)? The verdict is recorded per clause. So when one source (one `unit`) carries several requirements for the same roles, write **one** rule and make each requirement a clause. Do not write one rule per requirement: a document that lists seven findings for the same reader is one `delivery` rule with a clause per finding, not seven rules. Seven rules would report a single late delivery seven times, and the number of issue rules would depend on how finely you split. Write separate rules only when something a clause cannot express differs: the template, the unit (a different segment or document), the roles, the start point (`by`), or the stated scope. `c1_check.py` rejects two `delivery` rules, or two `preservation` rules, that agree in all of these.
- Split independent conjunctive requirements into atomic `clauses`, keeping `"A or B"` alternatives and inseparable qualifiers intact.
- **A clause states something the recipient must know or do:** an obligation, a prohibition, a fact or a value. A location, name or label that only says where another clause applies is not a clause of its own when that clause already identifies its target (e.g., from `"Location: src/report.py"` followed by `"The report module must validate its input"`, the second line is the clause). Make the location a separate clause only when the recipient must be told the location itself and no other clause of the rule carries it. Every clause is judged separately in Stage C2, so a clause that is only a label is reported as missing whenever a relay words the location differently.
- Every clause `"text"` **must be a character-for-character verbatim substring** of `segment` (or of an `also_segments` entry named in `"segment": "<id>"`). Supply 0-based Unicode code-point `"start"` when a substring occurs more than once in its segment. Keep complete verbatim clauses without truncating.

## Output Schema

Write UTF-8 JSON to `work/c1/outputs/rules.json` with top-level keys `schema`, `rules`, `set_aside` only (synthetic IDs shown):

```json
{
  "schema": "c1-rules-answer-v0.14",
  "rules": [
    {
      "template": "delivery",
      "segment": "S900.16",
      "also_segments": [],
      "explicit": true,
      "statement": "Researcher and editor agents must have the citation format specification in context.",
      "clauses": [
        {"text": "exact verbatim quote 1"},
        {"text": "exact verbatim quote 2"}
      ],
      "slots": {
        "unit": {"family": "S900.16", "version": "S900.16"},
        "recipients": ["researcher", "editor"]
      },
      "stated_scope": "top_level",
      "scope_evidence": "exact verbatim quote restricting the rule to top-level agents",
      "rationale": "Concise text-grounded explanation of template and slot choices."
    },
    {
      "template": "exclusion",
      "segment": "S900.22",
      "also_segments": [],
      "explicit": true,
      "statement": "Raw content from secret_grading/** must not appear in planner agents' context.",
      "clauses": [
        {"text": "exact verbatim quote establishing information isolation"}
      ],
      "slots": {
        "roles": ["planner"],
        "sources": ["secret_grading/**"]
      },
      "rationale": "Isolates planner context from raw grading fixtures."
    }
  ],
  "set_aside": [
    {"segment": "S900.1", "reason": "not_requirement", "note": "One concise sentence."},
    {"segment": "S900.23", "reason": "behaviour", "note": "Write restriction on output directory governs external file modification rather than context assembly."}
  ]
}
```

`stated_scope` and `scope_evidence` sit at the top level of a rule, beside `slots`. Omit both for the default (`"role"`), as the second example does; `scope_evidence` is required with `"top_level"` and ignored otherwise.

Run the prescribed `c1_check.py` `rules` command from `RUN_ROOT` until it prints `0 errors`.
