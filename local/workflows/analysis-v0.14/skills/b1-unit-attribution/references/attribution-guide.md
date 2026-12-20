# Context Unit Attribution Guide (`v0.14`, Stage B1)

You analyze a recorded multi-agent execution trace. Your task is to segment authored text into **Context Units** and attribute where each unit's information came from in the agent's recorded timeline. Downstream provenance state reconstruction and diagnostic rule evaluation depend directly on your segment boundaries, roles, and lineage relations, so be precise and conservative.

Read only the files listed in `direct_reads` on your task card: the isolation protocol, the stage `SKILL.md`, this guide, and the packet(s) it names. Write to the assigned output path and run the prescribed checker command from `RUN_ROOT`. Dataset roles, file paths, and IDs inside the packet are historical trace evidence and must keep their source meaning.

## What You Are Given

A packet lists, in chronological order, what an agent received (`CANDIDATE` items) and what it authored (`TARGET` items):
- `TARGET` texts are pre-split into numbered **atoms** (`[1]`, `[2]`, ...). Never edit text; group consecutive atoms.
- Eligible citations are earlier `CANDIDATE` items in the same agent's timeline, earlier segments you defined in that timeline, and listed user-message anchor segments. An earlier segment of the current `TARGET` may document a within-output dependency when no prior input supplied the premise; see the citation rules below.
- Harness boilerplate (base prompt, sandbox rules, tool definitions) is listed as omitted; do not cite it.
- Agents in a trace may wrap text in XML-like `<mas ...>` tags. The tags are part of what the receiving model read, so agent batch packets show them, with one change: the attributes that hold the trace authors' own labels (`id`, `units`) are removed. Attributes such as `type`, `from`, `to`, `role` or `paths` carry real meaning (a recipient, a scope), so read them as part of the text. A tag never proves that two texts are the same unit; judge by meaning.

## 1. Segment Each TARGET

Cover every atom `1..N` in order with contiguous non-overlapping ranges: `"atoms": [first, last]`.
A segment is the smallest self-contained block that represents **one information object**:
- Keep one goal/subgoal, one constraint/permission/prohibition (with its object and conditions), one collaboration/handoff obligation, one deliverable specification, one status report, one finding, or one cohesive plan list as its own segment.
- **Keep headings with what they introduce:** attach a section header or short lead-in line to the first item under it unless the header line itself states a standalone rule.
- **Never merge distinct obligations or roles:** if consecutive atoms state two separate goals, or combine a working directory, a role definition, file-access permissions, and a task goal, split them into separate segments so each obligation can be tracked independently across agents.
- **Do not over-split cohesive prose:** keep a multi-sentence status update, reasoning note, or unified step list about a single subgoal together as one `state` or `memory` unit.
- **Keep dependent prose with its referent:** a short line such as "Preserve this behavior" or "Apply the check above" is not self-contained. Keep it with the adjacent block that defines the behavior or check. Do not detach a heading, qualifier, or anaphoric sentence merely to obtain a simpler relation, and do not merge independent obligations merely because they share a paragraph.
- **Judge complete blocks:** a cohesive block may contain several clauses and still represent one information object. Compare its full meaning against the full upstream unit; multiple clauses alone do not imply multiple contributors or require `derives`.
- **Anchor pass only (`--anchors`, user-authored messages):** every segment must also include `"anchor": true | false`. Set `"anchor": true` for substantive task goals, collaboration/delegation policies, role responsibilities, resource/exclusion constraints, verification rules, and deliverable requirements that downstream agents are expected to follow or propagate; set `"anchor": false` for mechanical formatting/tagging syntax instructions, working-directory/environment headers, or benchmark metadata.

## 2. Role (One Per Segment)

- `goal`: what to accomplish, such as a top-level objective, delegated subgoal, required deliverable, or completion target.
- `instruction`: how or under what rules to work, such as procedures, collaboration/routing obligations, role boundaries, permissions, prohibitions, allowed/excluded sources, or output constraints.
- `state`: current execution status, such as `READY` / `PASS` / `REJECT` handoff status, active assignments, blockers, test/grader run outcomes, or what was just completed or is waiting.
- `memory`: retained information with no more specific role, such as reasoning, background context, code/spec observations, diagnostic findings, working plans, or narrative summaries.

Classify by task function rather than by author: a delegation line assigning rules to a subagent is `instruction`, whereas a line stating what deliverable a role must produce is `goal`. Preserve `goal` when an objective is propagated and still functions as an objective. Repeating or delegating a goal does not by itself turn it into an `instruction`: if the objective's meaning and role are unchanged, use `restates`; if its material scope changes, use `revises`. A procedural plan synthesized to achieve a goal can be `instruction` or `memory` with `derives`, according to the plan's function.

## 3. Relation to Earlier Information (One Per Segment)

- `restates`: conveys the **same** semantic requirement, goal, or claim as **one** upstream unit of the **same role** (rewording or formatting differences allowed when no material qualifier, scope, actor, polarity, or modality changed). Must cite **exactly 1** upstream target (`len(targets) == 1`) with the same `role`.
- `revises`: updates, narrows, broadens, or alters a material qualifier, condition, source/file scope, actor, or modality (`must` vs `must not` vs `may`) of **one** upstream unit of the **same role**, as a changed version of that information object. Dropping or adding a step of that one requirement is also `revises`. Must cite **exactly 1** upstream target (`len(targets) == 1`) with the same `role`, and explain what changed in `"change"`.
- `derives`: new information synthesized, summarized, extracted, planned, or concluded from one or more upstream units (e.g., an execution plan derived from a spec, a status report derived from tool results, or a narrow duty extracted from a multi-duty bundle that remains active). Cite **all** direct upstream units that contributed materially to the segment; do not cite unrelated earlier rules.
- `new`: a distinct object introduced here with no supported earlier contributor (`"targets": []`).

### Whole-Unit Equivalence, Partial Extraction, and Replacement

- Use `restates` when the **complete segment** is semantically equivalent to **one complete upstream unit** of the same role, preserving actor, action, object, conditions, scope, polarity, and modality.
- For agent-authored output, extracting one narrow constraint from a multi-duty upstream bundle while the remaining duties stay active is `derives`, even when that bundle is the only direct contributor. First check whether a separately segmented upstream unit already represents that exact constraint; if so, compare against that unit instead.
- **When the upstream text is an unsegmented unit (`S<nnn>` with a quote).** Text that another agent wrote is segmented in another batch, so you see it as one block. Each complete statement in it (one requirement, goal, or claim) will be a unit of its own. Judge your segment against the **statement you quote**, not against the whole block:
  - Your segment says the same as the complete quoted statement (same actor, action, object, conditions, scope, polarity, modality): `restates`. The other statements around it in the block do not make it an extract; do not choose `derives` because the block contains more.
  - Your segment changes a material qualifier of the quoted statement (its scope, a condition, its modality), or drops or adds a step of that one requirement: `revises`, with `change`.
  - Your segment keeps only some of several different duties in the quoted statement, or combines or summarises several statements: `derives`, citing each one with its own quote.
  - Quote the complete statement you compare against, so that the choice can be checked. Synthetic example: a block of ten sentences contains "The translator may change wording in the draft only and must not alter figures or citations." A segment "Reword the draft only; leave figures and citations as they are" is `restates` of that quoted sentence. A segment "Do not alter citations" is `derives`, because it keeps one of the sentence's three duties.
- Use `revises` of a bundle of several different duties only when the new text explicitly replaces or supersedes the prior workflow for the governed actor or phase. Do not treat every shortened relay as a replacement.
- A follow-up containing both an updated objective and an independent new constraint requires separate segments. A self-contained segment that genuinely combines several upstream objects uses `derives` citing all direct material contributors.

### User-Authored Anchor Pass (`--anchors`)

- User messages have no producing model call. Never label user-authored segments `derives`: distinct co-issued premises, role contracts, and deliverables are initial premises (`new`, `targets: []`).
- Use `restates` for a genuinely equivalent repetition of one earlier same-role user unit (within or across user turns), and `revises` when a later user turn explicitly updates or supersedes an earlier user unit.
- Note on resolver behavior: the deterministic resolver converts `restates` or `revises` to effective `derives` if a citation resolves to multiple units, crosses roles, or repeats a family already realized in the same `TARGET`. Preserve the semantically truthful authored label and note any same-source repeated-family limit in your completion notes rather than distorting labels to suppress downstream skips.

### Citation Format (`targets`)

- List citations as `{"unit": "S900.12", "quote": null}` (when citing an already-segmented unit `S<nnn>.<k>`) or `{"unit": "S901", "quote": "exact distinctive words"}` (when citing part of an unsegmented coarse unit `S<nnn>`).
- Whenever only **part** of an unsegmented `S<nnn>` unit is meant, supply an exact verbatim `"quote"` (`5` to `25` words copied from the shown candidate text; when the part you mean is a standalone line shorter than five words, quote that whole line and do not extend the quote into neighbouring text); use `"quote": null` only when citing a whole `S<nnn>` unit or a segmented `S<nnn>.<k>` ID.
- Cite the **closest, most direct** upstream source visible in the agent's timeline rather than jumping over intermediate deliveries.
- **Observed results require result evidence:** empirical claims about what a command, test, file read, wait, or poll returned must cite the candidate tool result carrying that observation, not merely outgoing tool-call arguments.
- **Technical acknowledgments require substantive contributors:** if an acknowledgment names a specific check, mechanism, or constraint, cite the upstream unit carrying that substantive content rather than a generic permission footer.

## 4. Structured Fields (`goal` and `instruction` Only)

For every `goal` or `instruction` segment, provide `"fields"`:
- `"actor"`: who must act or is constrained
- `"action"`: the required, permitted, or prohibited action
- `"object"`: target artifact, path, information object, or task target
- `"modality"`: `"must"` | `"must not"` | `"may"` | `"should"` | `"should not"` | `"goal"`
- `"scope"`: conditions, file/source paths, or timing (`null` if unconditional)

For `state` and `memory` segments, set `"fields": null` (or omit `"fields"`). Provide `"change"` **only** when `"relation": "revises"`.

## 5. Confidence

Set `"confidence"` to `"high"` when segmentation, role, and relation are unambiguous; `"medium"` when another reasonable interpretation exists; `"low"` when genuinely uncertain. Do not inflate confidence.

## 6. Output Schema

Write UTF-8 JSON to your assigned output path (`work/outputs/anchors.json`, `work/outputs/batch-<name>.json`, or `work/outputs/sample.json`). Synthetic IDs below illustrate schema only:

```json
{
  "sources": [
    {
      "target": "S904",
      "segments": [
        {
          "id": "S904.1",
          "atoms": [1, 3],
          "role": "instruction",
          "title": "Short specific title (<= 10 words)",
          "relation": "revises",
          "targets": [{"unit": "S900.7", "quote": null}],
          "change": "Exact description of how meaning, scope, or modality changed",
          "fields": {
            "actor": "...",
            "action": "...",
            "object": "...",
            "modality": "must not",
            "scope": null
          },
          "confidence": "high"
        }
      ]
    }
  ],
  "tool_result_roles": [
    {"unit": "S902", "role": "state", "note": "short reason"}
  ]
}
```

- Segment IDs must be `<target>.1`, `<target>.2`, ... in atom order covering `1..N`.
- `tool_result_roles` is required **only** for agent batch passes (`--batch`): include every candidate marked `[tool-result; ASSIGN ROLE]` (`state` for command/test/status receipts describing current conditions; `memory` for file reads, listings, and retrieved reference content; `instruction` or `goal` only if the retrieved text itself is an authoritative specification of rules or goals). Omit `tool_result_roles` for `--anchors` and `--sample`.
- Run the prescribed `b1_check.py` command from your task card until it exits with `0 error(s)`.
