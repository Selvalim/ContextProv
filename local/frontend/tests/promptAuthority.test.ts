import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkCatalogPromptAuthority, type PromptAuthorityDataset } from "../../workflows/analysis-v0.14/scripts/validators/prompt-authority";

const repository = fileURLToPath(new URL("../../", import.meta.url));
const documentRule = { source: { type: "document", reference: "data/scenarios/example/prompt.txt#L1" } };
const message = (...text: string[]) => ({ type: "message", role: "user", content: text.map((value) => ({ type: "input_text", text: value })) });
const item = (content: unknown, sourceType = "user", carrierType = "user_message") => ({
  content, source: { type: sourceType, agent_id: null }, carrier: { type: carrierType }, format: typeof content === "string" ? "text" : "json",
});
const fixture = (inputs: ReturnType<typeof item>[][], agents = inputs.map(() => "A0"), contextAgents = [...new Set(agents)]) => {
  const normalized = {
    run_id: "run", agents: contextAgents.map((agent_id) => ({ agent_id })),
    operations: inputs.map((input, index) => ({
      operation_id: `O${index}`, operation_type: "model_call", actor: { agent_id: agents[index] },
      input: input.map((value, offset) => ({ ...value, content_id: `O${index}I${offset}`, trace_content_id: `conversation_item:${index}:${offset}` })),
      effects: [],
    })),
  };
  // Use the production decoder/fingerprinter, not hand-authored occurrence metadata.
  const generated = JSON.parse(execFileSync("uv", ["run", "python", "-c", `
import json,sys
from data_pipeline.provenance_pipeline.source_inventory import build_source_inventory,content_views,SourceId
n=json.load(sys.stdin)
i=build_source_inventory(n)
print(json.dumps({"sourceInventory":i,"sourceFingerprint":i["source_fingerprint"],"inventoryFingerprint":i["inventory_fingerprint"],"operationRecords":[{"operationId":o["operation_id"],"operationIndex":k,"operationType":o["operation_type"],"actorAgentId":o["actor"]["agent_id"],"scopeId":None,"sourceContents":[{"content_id":x["content_id"],"field_path":v.field_path,"content":v.text,"source_id":SourceId.from_text(v.text).value} for x in o["input"] for v in content_views(x)]} for k,o in enumerate(n["operations"])]},ensure_ascii=False))
`], { cwd: repository, input: JSON.stringify(normalized), encoding: "utf8" }));
  return { ...generated, agentIds: contextAgents, runId: "run", sourceFormat: "codex", rootAgentIds: ["A0"] } as PromptAuthorityDataset & { sourceInventory: any };
};
const check = (dataset: PromptAuthorityDataset, prompt: string, rules: readonly unknown[] = [documentRule]) =>
  checkCatalogPromptAuthority(rules, dataset, "/repo/data/scenarios/example/prompt.txt", prompt, "/repo");

test("prompt authority uses complete decoded multipart bodies in message order, with no inserted separators", () => {
  const dataset = fixture([[item("Keep tests."), item(message("Review 🧪 café. ", "Keep tests."))]]);
  assert.deepEqual(check(dataset, "Review 🧪 café. Keep tests."), []);
  assert.match(check(dataset, "Review 🧪 café.")[0], /differs/);
  // The second message's second body was inventoried first in the earlier raw message.
  assert.deepEqual(check(fixture([[item(message("A", "B"))]]), "AB"), []);
  assert.match(check(fixture([[item(message("A", "B"))]]), "A B")[0], /differs/);
});

test("known decoded message fields and plain inputs establish the same complete prompt", () => {
  for (const content of ["Keep tests.", message("Keep tests."), JSON.stringify(message("Keep tests."))]) {
    assert.deepEqual(check(fixture([[item(content)]]), " Keep tests. "), []);
  }
});

test("a current prompt revision must use captured context-unit authority instead", () => {
  const dataset = fixture([[item("Keep tests.")]]);
  assert.match(check(dataset, "Keep tests. Publish automatically.")[0], /differs.*captured initial/);
  assert.deepEqual(check(dataset, "Keep tests. Publish automatically.", [{ source: { type: "context_unit", unitId: "A0U17" } }]), []);
});

test("separate messages and later peer messages cannot authorize a combined or initial prompt", () => {
  assert.match(check(fixture([[item("First part "), item("Second part")]]), "First part Second part")[0], /differs/);
  const dataset = fixture([[item("Original request")], [item("Changed request")], [item("Peer request")]], ["A0", "A0", "A1"]);
  assert.match(check(dataset, "Changed request")[0], /differs/);
  dataset.sourceFormat = "hyperagent";
  dataset.rootAgentIds = ["A1", "A0"];
  assert.deepEqual(check(dataset, "Original request"), []);
  assert.match(check(dataset, "Peer request")[0], /differs/);
  dataset.operationRecords[2].operationIndex = 0;
  assert.match(check(dataset, "Original request")[0], /ambiguous/);
});

test("opaque or unknown semantic siblings cannot be silently dropped to prove prompt completeness", () => {
  for (const content of [
    { ...message("Keep tests."), instruction: "Do not publish" },
    { type: "message", role: "user", content: [{ type: "input_text", text: "Keep tests.", instruction: "Do not publish" }] },
    { type: "message", role: "user", content: [{ type: "input_text", text: "Keep tests." }, { type: "image", url: "example" }] },
    { type: "message", role: "user", content: [{ type: "input_text", text: "Keep tests.", annotations: [{ text: "Do not publish" }] }] },
  ]) assert.match(check(fixture([[item(content)]]), "Keep tests.")[0], /no complete supported/);
});

test("source and inventory fingerprints bind actual decoded content, not a self-claimed hash", () => {
  const original = fixture([[item(message("Keep tests."))]]);
  for (const field of ["run_id", "source_fingerprint", "inventory_fingerprint"]) {
    const dataset = structuredClone(original);
    dataset.sourceInventory[field] = "stale";
    assert.match(check(dataset, "Keep tests.")[0], /does not bind/);
  }
  const changed = structuredClone(original);
  changed.sourceInventory.sources[0].text = "Invented authority";
  assert.match(check(changed, "Invented authority")[0], /content does not match.*fingerprint/);
  // Even a valid replacement inventory cannot replace the manifest's independent binding.
  const replacement = fixture([[item(message("Invented authority"))]]);
  replacement.sourceFingerprint = original.sourceFingerprint;
  replacement.inventoryFingerprint = original.inventoryFingerprint;
  assert.match(check(replacement, "Invented authority")[0], /does not bind/);
});

test("independent decoded projection rejects missing, altered and conflicting body positions", () => {
  const original = fixture([[item(message("Keep tests. ", "Do not publish."))]]);
  for (const mutate of [
    (parts: any[]) => parts.pop(),
    (parts: any[]) => { parts[0].content = "Invented authority"; },
    (parts: any[]) => { parts[0].field_path = "$.content[99].text"; },
    (parts: any[]) => parts.push(structuredClone(parts[0])),
  ]) {
    const dataset = structuredClone(original);
    mutate(dataset.operationRecords[0].sourceContents as any[]);
    assert.match(check(dataset, "Keep tests.")[0], /source_contents/);
  }
});

test("recorded source author and carrier, not policy text, determine authority", () => {
  for (const value of [item(message("Keep tests."), "agent", "agent_message"), item("Keep tests.", "user", "system_instruction")]) {
    assert.match(check(fixture([[value]]), "Keep tests.")[0], /no complete supported/);
  }
});

test("input actor and conversation scope must agree with independently recorded operations", () => {
  for (const field of ["actorAgentId", "scopeId"] as const) {
    const dataset = fixture([[item("Keep tests.")]]);
    dataset.operationRecords[0][field] = field === "actorAgentId" ? "A1" : "another-conversation";
    if (field === "actorAgentId") dataset.rootAgentIds = ["A1"];
    assert.match(check(dataset, "Keep tests.")[0], /scope|actor/);
  }
});


test("external HARNESS verification sources are recorded outside the agent context inventory", () => {
  const dataset = fixture([[item({ command: "run checks" }, "harness", "runtime_context")], [item(message("Keep tests."))]], ["HARNESS", "A0"], ["A0"]);
  dataset.sourceFormat = "hyperagent";
  dataset.operationRecords[0].operationType = "tool_call";
  assert.deepEqual(check(dataset, "Keep tests."), []);
  (dataset.operationRecords[1].sourceContents as unknown[]).pop();
  assert.match(check(dataset, "Keep tests.")[0], /source_contents omits/);
});

test("a HyperAgent runtime context counts as harness text", async () => {
  const { nativeBodyAuthority } = await import("../../workflows/analysis-v0.14/scripts/validators/prompt-authority");
  const body = (source: Record<string, unknown>, carrier: Record<string, unknown>) =>
    ({ occurrence: { source, carrier } }) as unknown as Parameters<typeof nativeBodyAuthority>[0];
  assert.equal(nativeBodyAuthority(body({ type: "runtime", agent_id: null }, { type: "runtime_context" })), "harness");
  assert.equal(nativeBodyAuthority(body({ type: "harness", agent_id: null }, { type: "runtime_context" })), "harness");
  assert.equal(nativeBodyAuthority(body({ type: "runtime", agent_id: null }, { type: "user_message" })), undefined);
  assert.equal(nativeBodyAuthority(body({ type: "agent", agent_id: "A0" }, { type: "runtime_context" })), undefined);
});
