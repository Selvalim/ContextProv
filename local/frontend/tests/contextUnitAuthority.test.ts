import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkContextUnitAuthority } from "../../workflows/analysis-v0.14/scripts/validators/context-unit-authority";

const repository = fileURLToPath(new URL("../../", import.meta.url));
const message = (...text: string[]) => ({ type: "message", role: "user", content: text.map((value) => ({ type: "input_text", text: value })) });
const input = (content: unknown, type = "user", carrier = "user_message", author: string | null = null) => ({
  content, source: { type, agent_id: author }, carrier: { type: carrier }, format: typeof content === "string" ? "text" : "json",
});
const fixture = (inputs = [input(message("Keep 🧪 tests. ", "Do not publish."))], scope: string | null = "conversation-one") => {
  const normalized = {
    run_id: "run", agents: [{ agent_id: "A0" }],
    operations: [{ operation_id: "O0", operation_type: "model_call", actor: { agent_id: "A0" },
      conversation_scope: scope === null ? null : { scope_id: scope },
      input: inputs.map((item, index) => ({ ...item, content_id: `O0I${index}`, trace_content_id: `trace:${index}` })), effects: [],
    }],
  };
  const generated = JSON.parse(execFileSync("uv", ["run", "python", "-c", `
import json,sys
from data_pipeline.provenance_pipeline.source_inventory import build_source_inventory,content_views,SourceId
n=json.load(sys.stdin);i=build_source_inventory(n)
print(json.dumps({"sourceInventory":i,"sourceFingerprint":i["source_fingerprint"],"inventoryFingerprint":i["inventory_fingerprint"],"operationRecords":[{"operationId":o["operation_id"],"operationIndex":k,"operationType":o["operation_type"],"actorAgentId":o["actor"]["agent_id"],"scopeId":(o.get("conversation_scope") or {}).get("scope_id"),"sourceContents":[{"content_id":x["content_id"],"field_path":v.field_path,"content":v.text,"source_id":SourceId.from_text(v.text).value} for x in o["input"] for v in content_views(x)]} for k,o in enumerate(n["operations"])]},ensure_ascii=False))
`], { cwd: repository, input: JSON.stringify(normalized), encoding: "utf8" }));
  return { ...generated, agentIds: ["A0"], runId: "run", sourceFormat: "codex" };
};
const realization = (dataset: ReturnType<typeof fixture>, contentId = "O0I0", variantId = "raw-original") => {
  const bodies = dataset.operationRecords[0].sourceContents.filter((body: any) => body.content_id === contentId);
  const contentParts: any[] = [];
  const mappings: any[] = [];
  const ids: string[] = [];
  for (const [index, body] of bodies.entries()) {
    const entry = dataset.sourceInventory.sources.find((value: any) => value.source_id === body.source_id);
    const occurrence = entry.occurrences.find((value: any) => value.content_id === contentId && value.field_path === body.field_path);
    const span = { start: 0, end: Array.from(body.content).length };
    contentParts.push({ source_id: body.source_id, text: body.content, span });
    mappings.push({ content_id: contentId, content_location: "input", mapping_type: "span", field_path: body.field_path, span,
      trace_content_id: occurrence.trace_content_ids[0], source_id: body.source_id, occurrence_id: occurrence.occurrence_id, variant_id: variantId, part_index: index });
    ids.push(occurrence.occurrence_id);
  }
  return {
    variant: { variant_id: variantId, content: contentParts.map((part) => part.text).join(""), content_parts: contentParts },
    mappings, evidence: { variant_id: variantId, occurrence_ids: ids },
  };
};
const version = (dataset: ReturnType<typeof fixture>, contentId = "O0I0") => {
  const raw = realization(dataset, contentId);
  const scopeId = dataset.operationRecords[0].scopeId;
  return {
    unit_id: "A0U1", content: raw.variant.content, role: "c_mem",
    origin: { source_type: "user", source_agent_id: null, raw_ref: contentId },
    conversation_scope: scopeId === null ? null : { scope_id: scopeId },
    raw_variants: [raw.variant], raw_content_mappings: raw.mappings, occurrence_evidence: [raw.evidence],
  };
};
const source = (unit: ReturnType<typeof version>, content = unit.content) => ({
  type: "context_unit", authority: "user", ownerAgentId: "A0", unitId: "A0U1", rawRef: "O0I0", content,
});

test("both adapters prove exact native multipart authority independent of unit role", () => {
  const dataset = fixture();
  const unit = version(dataset);
  for (const format of ["codex", "hyperagent"]) {
    dataset.sourceFormat = format;
    assert.deepEqual(checkContextUnitAuthority(source(unit), [unit], dataset), []);
  }
});

test("Python Unicode spans must bind exact text rather than JavaScript UTF-16 offsets", () => {
  const dataset = fixture([input("Before 🧪 Keep tests. After")]);
  const unit = version(dataset);
  const text = "🧪 Keep tests.";
  const start = Array.from("Before ").length;
  const span = { start, end: start + Array.from(text).length };
  unit.raw_variants[0].content = text;
  unit.raw_variants[0].content_parts[0] = { ...unit.raw_variants[0].content_parts[0], text, span };
  unit.raw_content_mappings[0].span = { ...span };
  unit.content = text;
  assert.deepEqual(checkContextUnitAuthority(source(unit), [unit], dataset), []);
  unit.raw_content_mappings[0].span.end += 1;
  unit.raw_variants[0].content_parts[0].span.end += 1;
  assert.match(checkContextUnitAuthority(source(unit), [unit], dataset)[0], /exact native-input/);
});

test("equivalent agent wording cannot borrow a different user variant's authority", () => {
  const dataset = fixture([input("Preserve every test.", "agent", "agent_message", "A1"), input("Keep tests.")]);
  const unit = version(dataset);
  unit.origin = { source_type: "agent", source_agent_id: "A1", raw_ref: "O0I0" } as any;
  const user = realization(dataset, "O0I1", "raw-user");
  unit.raw_variants.push(user.variant);
  unit.raw_content_mappings.push(...user.mappings);
  unit.occurrence_evidence.push(user.evidence);
  assert.match(checkContextUnitAuthority(source(unit), [unit], dataset)[0], /not supported/);
  assert.match(checkContextUnitAuthority({ ...source(unit), rawRef: "O0I1" }, [unit], dataset)[0], /not supported/);
  // Exact native user wording remains a usable source even while canonical wording is agent-authored.
  assert.deepEqual(checkContextUnitAuthority({ ...source(unit, "Keep tests."), rawRef: "O0I1" }, [unit], dataset), []);
});

test("same-text agent quotation and forged projected origin do not become harness or user policy", () => {
  for (const [type, carrier, author] of [["agent", "agent_message", "A1"], ["user", "user_message", "A1"]]) {
    const dataset = fixture([input("Do not publish.", type, carrier, author)]);
    const unit = version(dataset);
    assert.match(checkContextUnitAuthority(source(unit), [unit], dataset)[0], /not supported/);
    unit.origin.source_type = "harness";
    assert.match(checkContextUnitAuthority({ ...source(unit), authority: "harness" }, [unit], dataset)[0], /not supported/);
  }
});

test("native developer and system policies require their matching original carrier", () => {
  for (const [type, carrier] of [["developer", "developer_instruction"], ["system", "system_instruction"], ["harness", "runtime_context"]]) {
    const dataset = fixture([input("Do not publish.", type, carrier)], null);
    const unit = version(dataset);
    assert.deepEqual(checkContextUnitAuthority({ ...source(unit), authority: "harness" }, [unit], dataset), []);
    assert.match(checkContextUnitAuthority(source(unit), [unit], dataset)[0], /not supported/);
  }
});

test("an explicit null conversation scope binds the observed unscoped authority", () => {
  const dataset = fixture([input("Keep tests.")], null);
  const unit = version(dataset);
  unit.conversation_scope = { scope_id: null } as any;
  assert.deepEqual(checkContextUnitAuthority(source(unit), [unit], dataset), []);
  unit.conversation_scope = { scope_id: "invented-scope" };
  assert.match(checkContextUnitAuthority(source(unit), [unit], dataset)[0], /not supported/);
});

test("a partial phrase, missing part or synthesized separator cannot claim full unit authority", () => {
  const dataset = fixture();
  const original = version(dataset);
  assert.match(checkContextUnitAuthority(source(original, "Keep 🧪 tests."), [original], dataset)[0], /complete raw variant/);
  for (const mutate of [
    (unit: any) => unit.occurrence_evidence[0].occurrence_ids.pop(),
    (unit: any) => unit.raw_content_mappings.pop(),
    (unit: any) => { unit.raw_variants[0].content = unit.raw_variants[0].content_parts.map((part: any) => part.text).join("\n"); unit.content = unit.raw_variants[0].content; },
  ]) {
    const unit = structuredClone(original);
    mutate(unit);
    assert.match(checkContextUnitAuthority(source(unit), [unit], dataset)[0], /not supported/);
  }
});

test("exact raw reference, owner, conversation scope, source ID and trace locator are all required together", () => {
  const dataset = fixture();
  const original = version(dataset);
  for (const mutate of [
    (unit: any) => { unit.raw_content_mappings[0].trace_content_id = "trace:unrelated"; },
    (unit: any) => { unit.raw_content_mappings[0].source_id = "SRC-" + "0".repeat(32); },
    (unit: any) => { unit.raw_content_mappings[0].content_id = "O0I1"; },
    (unit: any) => { unit.raw_content_mappings[0].field_path = "$.content[99].text"; },
    (unit: any) => { unit.raw_content_mappings[0].content_location = "output"; },
    (unit: any) => { unit.conversation_scope.scope_id = "other-conversation"; },
  ]) {
    const unit = structuredClone(original);
    mutate(unit);
    assert.match(checkContextUnitAuthority(source(unit), [unit], dataset)[0], /not supported/);
  }
  assert.match(checkContextUnitAuthority({ ...source(original), rawRef: "O9I0" }, [original], dataset)[0], /not supported/);
  assert.match(checkContextUnitAuthority({ ...source(original), ownerAgentId: "A1" }, [original], dataset)[0], /invalid.*reference/);
});

test("parts from different messages cannot masquerade as a single rawRef realization", () => {
  const dataset = fixture([input("First "), input("second")]);
  const unit = version(dataset);
  const second = realization(dataset, "O0I1");
  unit.raw_variants[0].content_parts.push(...second.variant.content_parts);
  unit.raw_variants[0].content += second.variant.content;
  unit.content = unit.raw_variants[0].content;
  second.mappings[0].part_index = 1;
  unit.raw_content_mappings.push(...second.mappings);
  unit.occurrence_evidence[0].occurrence_ids.push(...second.evidence.occurrence_ids);
  assert.match(checkContextUnitAuthority(source(unit), [unit], dataset)[0], /not supported/);
});

test("reordered or duplicated source positions do not produce an authoritative composition", () => {
  const dataset = fixture();
  const unit = version(dataset);
  unit.raw_variants[0].content_parts.reverse();
  unit.occurrence_evidence[0].occurrence_ids.reverse();
  unit.raw_content_mappings.reverse();
  unit.raw_content_mappings.forEach((mapping, index) => { mapping.part_index = index; });
  unit.raw_variants[0].content = unit.raw_variants[0].content_parts.map((part) => part.text).join("");
  unit.content = unit.raw_variants[0].content;
  assert.match(checkContextUnitAuthority(source(unit), [unit], dataset)[0], /not supported/);
  const repeated = version(dataset);
  repeated.raw_content_mappings.push(structuredClone(repeated.raw_content_mappings[0]));
  assert.match(checkContextUnitAuthority(source(repeated), [repeated], dataset)[0], /not supported/);
});

test("tampered inventory and independent decoded body cannot validate against the occurrence's own content", () => {
  const dataset = fixture();
  const unit = version(dataset);
  dataset.operationRecords[0].sourceContents[0].content = "Invented authority";
  assert.match(checkContextUnitAuthority(source(unit), [unit], dataset)[0], /source_contents/);
  const clean = fixture();
  clean.sourceInventory.sources[0].occurrences[0].source.type = "harness";
  assert.match(checkContextUnitAuthority(source(unit), [unit], clean)[0], /fingerprint/);
});
