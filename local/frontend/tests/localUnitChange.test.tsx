import assert from "node:assert/strict";
import React from "react";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { r5Dataset } from "./diagnosisEvaluationR5Fixture";
import { LEGACY_UNIT_CHANGE_DESCRIPTION, resolveActionLocalUnitChange, resolveLocalUnitChange } from "../src/localUnitChange";
import { LocalUnitChangePresentation } from "../src/components/LocalUnitChangePresentation";
import { OperationTooltipContent } from "../src/components/OperationTooltipContent";
import { createStateNormalizer, normalizeOperation } from "../src/provenanceDataLoader";
import type { ContextState, ProvenanceDataset, ProvenanceOperation } from "../src/provenanceTypes";

function fixture(): ProvenanceDataset {
  const data = structuredClone(r5Dataset);
  const unit = { unit_id: "A0U0", role: "c_state" as const, kind: "plan", summary: "Plan", origin: { source_type: "agent" as const, source_agent_id: null, raw_ref: "test" } };
  data.states = [0, 1, 2].map((n) => ({
    ...structuredClone(data.states[0]), state_id: `S${n}`, state_index: n,
    after_operation_id: n ? `O${n - 1}` : null,
    agents: [{ agent_id: "A0", total_visible_units: 1,
      units: [{ ...unit, content: ["first\n  exact", "second\n  exact", "LATEST must not appear"][n] }],
      state_delta: { unchanged_unit_ids: [], added_unit_ids: n ? [] : [unit.unit_id], removed_unit_ids: [], modified_units: n ? [{ previous_unit_id: unit.unit_id, current_unit_id: unit.unit_id, description: `Revision ${n}` }] : [] },
    }],
  }));
  data.operations = [0, 1].map((n) => ({ ...structuredClone(data.operations[0]), operation_id: `O${n}`, before_state_id: `S${n}`, after_state_id: `S${n+1}` }));
  return data;
}

test("local changes retain exact state content across repeated same-UID modifications", () => {
  const change = resolveLocalUnitChange(fixture(), "S1", "A0U0", "A0");
  assert.ok(change);
  assert.equal(change.description, "Revision 1");
  assert.equal(change.before?.content, "first\n  exact");
  assert.equal(change.after?.content, "second\n  exact");
  const markup = renderToStaticMarkup(<LocalUnitChangePresentation change={change} />);
  for (const value of ["What changed", "Before (S0)", "After (S1)", "first\n  exact", "second\n  exact"]) assert.ok(markup.includes(value));
  assert.ok(!markup.includes("LATEST"));
  assert.equal(resolveLocalUnitChange(fixture(), "S0", "A0U0"), undefined);
});

test("missing change explanations show only before and after, including legacy placeholders", () => {
  const change = resolveLocalUnitChange(fixture(), "S1", "A0U0")!;
  for (const description of ["", " \n ", LEGACY_UNIT_CHANGE_DESCRIPTION]) {
    const markup = renderToStaticMarkup(<LocalUnitChangePresentation change={{ ...change, description }} />);
    assert.ok(!markup.includes("What changed"));
    assert.ok(!markup.includes(LEGACY_UNIT_CHANGE_DESCRIPTION));
    assert.ok(markup.includes("Before (S0)"));
    assert.ok(markup.includes("After (S1)"));
    assert.equal((markup.match(/<section>/g) ?? []).length, 2);
  }
  const explained = renderToStaticMarkup(<LocalUnitChangePresentation change={change} />);
  assert.ok(explained.includes("What changed"));
  assert.ok(explained.includes("Revision 1"));
});

test("action modified blocks resolve the latest actual revision within their own interval", () => {
  const data = fixture();
  const action = { agentId: "A0", startStateIndex: 0, endStateIndex: 1 };
  assert.equal(resolveActionLocalUnitChange(data, action, "S1A0U0")?.afterStateId, "S1");
  assert.equal(resolveActionLocalUnitChange(data, { ...action, endStateIndex: 2 }, "A0U0")?.afterStateId, "S2");
  // End of action is unchanged: do not lose the earlier modification or use a later version.
  data.states[2].agents[0].state_delta = { added_unit_ids: [], removed_unit_ids: [], modified_units: [], unchanged_unit_ids: ["A0U0"] };
  const change = resolveActionLocalUnitChange(data, { ...action, endStateIndex: 2 }, "A0U0");
  assert.equal(change?.afterStateId, "S1");
  assert.equal(change?.before?.content, "first\n  exact");
  assert.equal(change?.after?.content, "second\n  exact");
  assert.equal(resolveActionLocalUnitChange(data, { ...action, startStateIndex: 1, endStateIndex: 2 }, "A0U0"), undefined);
  assert.equal(resolveActionLocalUnitChange(data, { ...action, agentId: "A1" }, "A0U0"), undefined);
});

test("missing before states show unavailable content without using a later version", () => {
  const data = fixture();
  data.operations[0].before_state_id = "S-missing";
  const change = resolveLocalUnitChange(data, "S1", "A0U0");
  assert.ok(change);
  assert.equal(change.before, undefined);
  assert.ok(renderToStaticMarkup(<LocalUnitChangePresentation change={change} />).includes("Content unavailable at this state."));
});

test("loader rejects obsolete or malformed semantic fields and retains valid descriptions", () => {
  const data = fixture();
  const operation = { ...data.operations[0], summary: "Revises the execution plan." };
  assert.equal(normalizeOperation(operation).summary, operation.summary);
  for (const summary of [undefined, 42, " "]) assert.throws(() => normalizeOperation({ ...operation, summary } as ProvenanceOperation), /requires summary/);
  assert.equal(createStateNormalizer()(data.states[1]).agents[0].state_delta.modified_units[0].description, "Revision 1");
  for (const delta of [
    { modified_unit_pairs: [] },
    { modified_units: [], modified_unit_pairs: [] },
    { modified_units: [["A0U0", "A0U0"]] },
    { modified_units: [{ previous_unit_id: "A0U0", current_unit_id: "A0U0", description: "" }] },
    { modified_units: [{ previous_unit_id: "", current_unit_id: "A0U0", description: "Changed" }] },
  ]) {
    const state = structuredClone(data.states[1]);
    state.agents[0].state_delta = delta as unknown as ContextState["agents"][number]["state_delta"];
    assert.throws(() => createStateNormalizer()(state), /modified_units/);
  }
});

test("operation tooltip preserves content precedence, bounded previews, overflow counts and output evidence", () => {
  const operation = structuredClone(fixture().operations[0]);
  operation.summary = "Updates the execution plan.";
  operation.input.content = `  ${"x".repeat(361)}\n `;
  operation.input.summary = "INPUT SUMMARY MUST NOT REPLACE CONTENT";
  operation.input.input_units = [0, 1, 2, 3].map((i) => ({
    ...operation.input.input_units[0], input_unit_id: `O0I${i}`,
    role: "c_state", kind: "plan",
    content: i === 0 ? ` ${"y".repeat(181)} ` : i === 3 ? "HIDDEN FOURTH BODY" : "",
    summary: i === 1 ? "  summary\n fallback " : "",
  }));
  operation.output.content = "";
  operation.output.summary = "  completed\n the update ";
  operation.output.created_unit_ids = ["A0U2", "A0U3"];
  operation.output.invalidated_unit_ids = ["A0U1"];
  operation.context_effects = Array.from({ length: 6 }, (_, i) => ({
    effect_type: "update_context", target_agent_id: "A0", unit_id: `A0U${10+i}`,
  }));
  const html = renderToStaticMarkup(<OperationTooltipContent operation={operation} />);
  assert.ok(html.indexOf(operation.summary) < html.indexOf("operation-cell-tooltip-grid"));
  assert.ok(html.includes(`${"x".repeat(360)}…`));
  assert.ok(!html.includes("x".repeat(361)));
  assert.ok(!html.includes(operation.input.summary));
  assert.ok(html.includes(`${"y".repeat(180)}…`));
  assert.ok(!html.includes("y".repeat(181)));
  assert.ok(html.includes("summary fallback"));
  assert.ok(html.includes("(empty input unit)"));
  assert.ok(html.includes("4 units"));
  assert.ok(html.includes("+1 more input units"));
  assert.ok(!html.includes("HIDDEN FOURTH BODY"));
  assert.ok(html.includes("completed the update"));
  assert.ok(html.includes("A0U2, A0U3"));
  assert.ok(html.includes("A0U1</p>"));
  assert.ok(html.includes("update_context → A0 (A0U14)"));
  assert.ok(!html.includes("A0U15"));
  operation.input = { ...operation.input, content: "", summary: "", input_units: [] };
  operation.output = { ...operation.output, content: "", summary: "", created_unit_ids: [], invalidated_unit_ids: [] };
  operation.context_effects = [];
  const empty = renderToStaticMarkup(<OperationTooltipContent operation={operation} />);
  assert.ok(empty.includes("No input summary recorded."));
  assert.ok(empty.includes("No output summary recorded."));
  assert.equal((empty.match(/<p>None<\/p>/g) ?? []).length, 3);
});

test("local modification parsing enforces exact shape, ownership and unique predecessors/successors", () => {
  const change = { previous_unit_id: "A0U0", current_unit_id: "A0U1", description: "Revised the plan." };
  const normalizeChanges = (changes: unknown[]) => {
    const state = fixture().states[1];
    state.agents[0].state_delta.modified_units = changes as typeof state.agents[0].state_delta.modified_units;
    return createStateNormalizer()(state).agents[0].state_delta.modified_units;
  };
  for (const id of [null, 42, "", " A0U0", "A0U0 ", "A0U0\n", "G0", "O0I0", "A0U-1", "SxA0U0", "S0S1A0U0", "A0U0extra", "A1U0"]) {
    for (const field of ["previous_unit_id", "current_unit_id"]) {
      assert.throws(() => normalizeChanges([{ ...change, [field]: id }]), /modified_units/, `${field}: ${JSON.stringify(id)}`);
    }
  }
  for (const malformed of [null, [], "change", { ...change, extra: true }, { ...change, description: null }, { previous_unit_id: "A0U0", current_unit_id: "A0U1" }]) {
    assert.throws(() => normalizeChanges([malformed]), /modified_units/);
  }
  for (const duplicate of [
    change,
    { ...change, previous_unit_id: "S0A0U0", current_unit_id: "A0U2" },
    { ...change, previous_unit_id: "A0U2", current_unit_id: "S1A0U1" },
  ]) assert.throws(() => normalizeChanges([change, duplicate]), /duplicate/);
  const qualified = { ...change, previous_unit_id: "S0A0U0", current_unit_id: "S1A0U1" };
  const sameIdentity = { previous_unit_id: "A0U2", current_unit_id: "A0U2", description: "Changed this identity in place." };
  assert.deepEqual(normalizeChanges([qualified, sameIdentity]), [qualified, sameIdentity]);
  assert.throws(() => normalizeChanges([{ ...qualified, previous_unit_id: "S0A1U0", current_unit_id: "S1A1U1" }]), /owned by A0/);
});
