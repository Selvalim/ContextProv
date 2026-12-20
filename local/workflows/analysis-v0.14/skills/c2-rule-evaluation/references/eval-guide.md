# C2 Clause-Evidence Evaluation Guide (`v0.14`, Stage C2)

You judge, for one assigned case of a recorded multi-agent run, whether the required content of each rule clause reached the governed agent(s) or survived the governed message hop(s). Deterministic lookup (`c2_lookup.py`) has already evaluated exact B1 identity presence and `exclusion` rules; your job is to read the eligible texts for unresolved `delivery`, `handoff`, and `preservation` cases and record **verbatim evidence**. You never write final verdicts: `c2_resolve.py` derives verdicts deterministically from your checked evidence.

## Input

Read only the files listed in `direct_reads` on your task card: the isolation protocol, the stage `SKILL.md`, this guide, and your assigned case packet(s) (`work/c2/packets/<case-id>.json`, reading `readme` first). Write each answer to the output path assigned on your task card (`work/c2/outputs/<case-id>.json` for primary passes, or `work/c2/outputs/blind/<case-id>.json` for blind agreement passes).

## Frozen Rule and Evidence Discipline

- Read the frozen `statement`, every numbered clause, and the packet's section, location, and timing metadata together. Apply the frozen rule as written; note any suspected upstream actor/scope/phase issue in your completion notes without rewriting the rule.
- Judge availability strictly from texts actually present at the evaluated checkpoint, consumer deadline window, or transmitted hop. Private workspace state, untransmitted sender inspections, or receipts arriving after the deadline cannot satisfy earlier checkpoints.
- Every **`quote`** must be copied character-for-character from the named `source` (whitespace normalization allowed; never paraphrase or insert `...`). Quote the shortest self-contained passage establishing the clause (normally one sentence or less). `c2_check.py` rejects a quote longer than 500 characters (or three times the clause's length, for a long clause); `received` and `produced` quotes follow the same limit: quote the passage that identifies the product, not the whole product. A long quote runs over several context units and hides which part establishes the clause.
- The named `source` must come from the eligible pool for that case kind:
  - **Delivery (`D-...`):** `delivered_texts` or `other_sources` with non-empty `present_at`.
  - **Handoff (`H-...`):** `produced` cites `producer_texts`; `received` and `clauses` cite `consumer_texts` with non-empty `present_at`.
  - **Preservation (`P-...`):** cites `hops[i].texts`.
- **A partly recorded input shows presence, never absence.** `partly_recorded_checkpoints` lists the model calls whose input the trace could only partly recover (usually `[]`). A quote you find at such a call counts like any other. Do not conclude from such a call that a text was missing, altered or dropped: the original wording could be in the part that was not recorded. Judge `absent`, `altered` and `dropped` on the other checkpoints; when you find nothing, still answer `absent` with `search_terms`. The resolver turns an `absent` or `altered` result into `unknown` where it could rest on an unrecorded part: in a delivery case when every checkpoint is partly recorded, and in a handoff case when the consumer's last model call by the deadline (the call the handoff is judged at) is.
- **A text that arrived late is still eligible.** In a delivery or handoff case, a text whose `present_at` covers only the later checkpoints may be quoted: you judge whether the clause is there and record where (`present_at` gives the checkpoints). Do not mark a clause `absent` because its text arrived after the first checkpoint, and do not look for a `late` status; `c2_resolve.py` works out lateness from the checkpoints your quote covers. A clause that is held at some checkpoints only (`late`, or held and later lost: `dropped`) is absent at the others, so the materiality pass judges that absence like an `absent` clause. A text that arrived after the deadline of a handoff has an empty `present_at` and stays ineligible.
- For **`absent`** or **`dropped`**, supply `search_terms` (`2` to `5` distinctive words or short phrases covering synonyms and the target object/path/role). `c2_check.py` searches all eligible sources, including long `text_omitted` sources, and surfaces term hits for independent verification. If you suspect a clause exists inside a `text_omitted` source that cannot be established from snippets, record the uncertainty in your notes and request an allowlisted source slice from the orchestrator.

## Clause Status Definitions

Judge every clause by **operational meaning** (actor, modality, specific object, polarity, and scope):
- `present` (`delivery`, `handoff`) / `preserved` (`preservation`): an eligible text states the clause with the **same full meaning**. Provide `quote` and `source`.
- `altered`: an eligible text addresses the clause with changed modality/scope/actor/qualifier, **or states a broader constraint that implies the clause without naming its specific object or qualifier** (e.g., `"edit only generated/**"` when the clause says `"do not edit source/input.txt"`). Always mark broader unnamed coverage **`altered`** (never `present`) and explain what differs or is unnamed in one concise sentence in `change`. Whether broader coverage suffices is decided later in the materiality pass.
- `absent` (`delivery`, `handoff`): no eligible text addresses or implies the clause. Provide `search_terms`.
- `dropped` (`preservation`): a text sent on that hop carries the parent unit/topic, but omits this clause. Provide `search_terms`.
- `not_passed` (`preservation`): no text sent on that hop carries the parent unit at all (including when `hops[i].texts` is `[]`); emit `{"n": <n>, "status": "not_passed"}`. The chain stops there: the rule compares the clauses only up to the hop before, and a stop is not a loss for this rule (whether the receiver got the clauses another way is checked by `delivery` and `handoff` rules). The result names the hop and the agents between which nothing was relayed.

**A later version of the requirement.** The lookup passes a delivery checkpoint whose input holds only a later authoritative version of the rule's unit (a later user, harness or scenario text of the same B1 family, which supersedes the issued version): the later version is the requirement in force there. Such checkpoints do not reach you as cases, and the result says that the checkpoint holds the later version, which supersedes the issued unit, rather than the issued unit itself.

For `handoff` (`H-...`):
- Include `"condition"` **only** when `rule.condition` is non-null: `{"applies": "yes" | "no" | "unknown", "quote": "...", "source": "S..."}` (omit `quote`/`source` only when `"unknown"`).
- Provide `"produced"` (`[{"quote": "...", "source": "S..."}]`, or `[]`) and `"received"` (`[{"quote": "...", "source": "S..."}]`, or `[]` plus rule-level `"search_terms"`). When `checkpoints` is `[]`, `received` must be `[]` with `search_terms` and all `clauses` must be `absent` with `search_terms`.

## Output Schema

Every answer has the same envelope, with one entry in `rules` for each rule listed in the case packet:

```json
{
  "schema": "c2-case-answer-v0.14",
  "case_id": "<case-id>",
  "rules": [ ... ]
}
```

The shape of each `rules` entry depends on the case kind. Your packet's `readme` names the section below that applies.

### Delivery

For `D-...` cases. Answer every numbered clause of the rule once. Statuses: `present`, `altered`, `absent`. Quotes come from `delivered_texts` or `other_sources` with non-empty `present_at`.

```json
{
  "rule_id": "<delivery-rule-id>",
  "clauses": [
    {"n": 1, "status": "present", "quote": "exact substring", "source": "S900"},
    {"n": 2, "status": "altered", "quote": "exact substring", "source": "S900", "change": "One sentence stating what changed or what specific object is unnamed."},
    {"n": 3, "status": "absent", "search_terms": ["term1", "term2"]}
  ]
}
```

### Handoff

For `H-...` cases. Besides the clauses, record what the producer made and what the consumer received by the deadline. `produced` quotes come from `producer_texts`; `received` and `clauses` quotes come from `consumer_texts` with non-empty `present_at`. Clause statuses: `present`, `altered`, `absent`.

```json
{
  "rule_id": "<handoff-rule-id>",
  "condition": {"applies": "yes", "quote": "exact substring", "source": "S905"},
  "produced": [{"quote": "exact substring", "source": "S910"}],
  "received": [{"quote": "exact substring", "source": "S912"}],
  "clauses": [
    {"n": 1, "status": "present", "quote": "exact substring", "source": "S912"},
    {"n": 2, "status": "absent", "search_terms": ["term1", "term2"]}
  ]
}
```

- Include `"condition"` only when the packet's `rule.condition` is non-null; otherwise leave the key out.
- When nothing was received, write `"received": []` and add a rule-level `"search_terms"` list next to it.

### Preservation

For `P-...` cases. Answer once per hop of the role chain, and within each hop once per must-survive clause (the clause numbers in the rule's `must_survive`, not every clause of the rule). Hops are numbered from `1` in chain order and match `hops[i]` in the packet. Quotes come from that hop's `texts`. Statuses: `preserved`, `altered`, `dropped`, `not_passed`.

```json
{
  "rule_id": "<preservation-rule-id>",
  "hops": [
    {
      "hop": 1,
      "clauses": [
        {"n": 2, "status": "preserved", "quote": "exact substring", "source": "S920"},
        {"n": 3, "status": "dropped", "search_terms": ["term1", "term2"]}
      ]
    },
    {
      "hop": 2,
      "clauses": [
        {"n": 2, "status": "not_passed"},
        {"n": 3, "status": "not_passed"}
      ]
    }
  ]
}
```

Run the prescribed `c2_check.py` command from `RUN_ROOT` until it prints `0 errors`.
