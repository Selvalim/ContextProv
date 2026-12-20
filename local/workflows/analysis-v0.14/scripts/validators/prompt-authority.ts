import { createHash } from "node:crypto";
import { resolve } from "node:path";

type JsonObject = Record<string, unknown>;

export type AuthorityOperation = {
  operationId: string;
  operationIndex: number;
  operationType: string;
  actorAgentId: string;
  scopeId: string | null;
  /** Independently decoded operation.input.source_contents, in recorded body order. */
  sourceContents: unknown;
};

export type AuthorityDataset = {
  sourceFormat: "codex" | "hyperagent";
  runId: string;
  sourceFingerprint: string;
  /** The pipeline manifest's binding, never copied from the inventory being checked. */
  inventoryFingerprint: string;
  sourceInventory: unknown;
  agentIds: readonly string[];
  operationRecords: readonly AuthorityOperation[];
};

export type PromptAuthorityDataset = AuthorityDataset & { rootAgentIds: readonly string[] };
export type AuthorityBody = {
  sourceId: string;
  text: string;
  occurrence: JsonObject;
  operation: AuthorityOperation;
};
type AuthorityInventory = { bodies: AuthorityBody[]; error?: never } | { bodies?: never; error: string };
type CapturedPromptInput = { rawRef: string; content: string };

export const isAuthorityObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isObject = isAuthorityObject;
const normalizedText = (value: string) => value.replace(/\s+/g, " ").trim();
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string");

// Match Python's ensure_ascii=False, sort_keys=True serialization, including
// numeric-looking object keys and supplementary Unicode key ordering.
const compareKeys = (left: string, right: string): number => {
  const a = Array.from(left, (value) => value.codePointAt(0)!);
  const b = Array.from(right, (value) => value.codePointAt(0)!);
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    if (a[index] !== b[index]) return a[index] - b[index];
  }
  return a.length - b.length;
};
const canonicalJson = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isObject(value)) return `{${Object.keys(value).sort(compareKeys).map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new Error("source inventory contains a non-JSON value");
  return encoded;
};
const hash = (value: unknown) => createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
const locator = (contentId: unknown, fieldPath: unknown) => JSON.stringify([contentId, fieldPath]);

/** Validate the inventory binding, then resolve exact decoded bodies without interpreting paths. */
export const bindAuthorityInventory = (dataset: AuthorityDataset): AuthorityInventory => {
  const inventory = dataset.sourceInventory;
  if (!isObject(inventory) || inventory.schema_version !== "unit-source-inventory-v0.2" ||
    inventory.run_id !== dataset.runId || inventory.source_fingerprint !== dataset.sourceFingerprint ||
    !/^[0-9a-f]{32}$/.test(dataset.sourceFingerprint) || !/^[0-9a-f]{64}$/.test(dataset.inventoryFingerprint) ||
    inventory.inventory_fingerprint !== dataset.inventoryFingerprint || !Array.isArray(inventory.sources)) {
    return { error: "source inventory does not bind to this run and pipeline source/inventory fingerprints" };
  }
  const { inventory_fingerprint: _fingerprint, ...payload } = inventory;
  try {
    if (hash(payload) !== dataset.inventoryFingerprint) return { error: "source inventory content does not match its bound fingerprint" };
  } catch {
    return { error: "source inventory cannot be fingerprinted as JSON" };
  }
  const agents = new Set(dataset.agentIds);
  const operations = new Map(dataset.operationRecords.map((operation) => [operation.operationId, operation]));
  if (operations.size !== dataset.operationRecords.length) return { error: "duplicate operation identity in authority input" };
  const sources = new Set<string>();
  const occurrences = new Set<string>();
  const inputBodies = new Map<string, Map<string, AuthorityBody>>();
  for (const entry of inventory.sources) {
    if (!isObject(entry) || typeof entry.text !== "string" || typeof entry.source_id !== "string" ||
      entry.source_id !== `SRC-${hash({ text: entry.text }).slice(0, 32)}` || sources.has(entry.source_id) ||
      !Array.isArray(entry.occurrences) || entry.occurrences.length === 0) {
      return { error: "malformed source inventory entry or invalid source identity" };
    }
    sources.add(entry.source_id);
    for (const occurrence of entry.occurrences) {
      if (!isObject(occurrence) || typeof occurrence.occurrence_id !== "string" ||
        typeof occurrence.operation_id !== "string" || typeof occurrence.content_id !== "string" ||
        typeof occurrence.agent_id !== "string" || !agents.has(occurrence.agent_id) || !["input", "output"].includes(occurrence.location as string) ||
        !(occurrence.scope_id === null || typeof occurrence.scope_id === "string") ||
        !(occurrence.field_path === null || typeof occurrence.field_path === "string") ||
        !isObject(occurrence.source) || !isObject(occurrence.carrier) ||
        !strings(occurrence.trace_content_ids) || !strings(occurrence.decoding) || !strings(occurrence.transport_fields)) {
        return { error: "malformed source inventory occurrence" };
      }
      const identity = {
        operation_id: occurrence.operation_id, content_id: occurrence.content_id, location: occurrence.location,
        agent_id: occurrence.agent_id, field_path: occurrence.field_path,
      };
      if (occurrence.occurrence_id !== `OCC-${hash(identity).slice(0, 32)}` || occurrences.has(occurrence.occurrence_id)) {
        return { error: "duplicate or invalid source occurrence identity" };
      }
      occurrences.add(occurrence.occurrence_id);
      const operation = operations.get(occurrence.operation_id);
      if (!operation || operation.scopeId !== occurrence.scope_id) return { error: "source occurrence operation or conversation scope does not match" };
      if (occurrence.location !== "input") continue;
      if (operation.actorAgentId !== occurrence.agent_id || !new RegExp(`^${operation.operationId}I\\d+$`).test(occurrence.content_id)) {
        return { error: "source occurrence does not bind to its native input actor and content reference" };
      }
      const bodies = inputBodies.get(operation.operationId) ?? new Map<string, AuthorityBody>();
      const key = locator(occurrence.content_id, occurrence.field_path);
      if (bodies.has(key)) return { error: "conflicting captured source bodies at the same decoded input position" };
      bodies.set(key, { sourceId: entry.source_id, text: entry.text, occurrence, operation });
      inputBodies.set(operation.operationId, bodies);
    }
  }
  const bodies: AuthorityBody[] = [];
  for (const operation of dataset.operationRecords) {
    // External harness verification is recorded but does not enter an agent context inventory.
    if (!agents.has(operation.actorAgentId)) continue;
    if (!Array.isArray(operation.sourceContents)) return { error: "operation input has no independent decoded source_contents" };
    const expected = inputBodies.get(operation.operationId) ?? new Map<string, AuthorityBody>();
    const seen = new Set<string>();
    // The independent projection supplies body order. Inventory sources are
    // deduplicated by text and therefore cannot establish multipart order.
    for (const value of operation.sourceContents) {
      if (!isObject(value) || typeof value.content_id !== "string" || typeof value.content !== "string" ||
        !(value.field_path === null || typeof value.field_path === "string")) {
        return { error: "malformed decoded operation input source body" };
      }
      const key = locator(value.content_id, value.field_path);
      const body = expected.get(key);
      if (!body || seen.has(key) || body.text !== value.content || body.sourceId !== value.source_id) {
        return { error: "decoded source_contents and bound inventory disagree on an exact input body" };
      }
      seen.add(key);
      bodies.push(body);
    }
    if (seen.size !== expected.size) return { error: "decoded input source_contents omits an inventory body" };
  }
  return { bodies };
};

/** Authority belongs to the recorded author and carrier, never a semantic label or equivalent wording. */
export const nativeBodyAuthority = (body: AuthorityBody): "user" | "harness" | undefined => {
  const source = body.occurrence.source as JsonObject;
  const carrier = body.occurrence.carrier as JsonObject;
  if (source.agent_id !== null && source.agent_id !== undefined) return undefined;
  if (source.type === "user" && carrier.type === "user_message") return "user";
  if ((source.type === "system" && carrier.type === "system_instruction") ||
    (source.type === "developer" && carrier.type === "developer_instruction") ||
    (source.type === "harness" && ["tool_definition", "runtime_context"].includes(carrier.type as string)) ||
    (source.type === "runtime" && carrier.type === "runtime_context")) return "harness";
  return undefined;
};

const completePromptText = (parts: readonly AuthorityBody[]): string | undefined => {
  if (!parts.length || parts.some((body) => nativeBodyAuthority(body) !== "user" ||
    body.occurrence.format === "opaque" ||
    !(body.occurrence.decoding as string[]).every((step) => ["json_carrier", "message_text", "message_envelope", "direct_response"].includes(step)) ||
    (typeof body.occurrence.field_path === "string" && /::(?:canonical_json|invocation|invocation_descriptor)$/.test(body.occurrence.field_path)))) return undefined;
  // All views from this single raw message are retained; no synthesized separators.
  return parts.map((body) => body.text).join("");
};

const discoverCapturedInputs = (dataset: PromptAuthorityDataset): { inputs: CapturedPromptInput[]; error?: string } => {
  if (dataset.rootAgentIds.length === 0 || (dataset.sourceFormat === "codex" && dataset.rootAgentIds.length !== 1)) {
    return { inputs: [], error: `expected exactly one root agent, found ${dataset.rootAgentIds.length}` };
  }
  const initialCalls = dataset.operationRecords
    .filter((operation) => dataset.rootAgentIds.includes(operation.actorAgentId) && operation.operationType === "model_call")
    .sort((left, right) => left.operationIndex - right.operationIndex);
  const initial = initialCalls[0];
  if (!initial) return { inputs: [], error: "root agents have no model call" };
  if (initialCalls[1]?.operationIndex === initial.operationIndex) return { inputs: [], error: "initial root model-call boundary is ambiguous" };
  const inventory = bindAuthorityInventory(dataset);
  if (inventory.error !== undefined) return { inputs: [], error: inventory.error };
  const messages = new Map<string, AuthorityBody[]>();
  for (const body of inventory.bodies) {
    if (body.operation.operationId !== initial.operationId) continue;
    const rawRef = body.occurrence.content_id as string;
    messages.set(rawRef, [...(messages.get(rawRef) ?? []), body]);
  }
  const inputs: CapturedPromptInput[] = [];
  for (const [rawRef, parts] of messages) {
    const content = completePromptText(parts);
    if (content !== undefined && normalizedText(content)) inputs.push({ rawRef, content });
  }
  return inputs.length ? { inputs } : { inputs: [], error: `no complete supported user-message input is captured at ${initial.operationId}` };
};

export const checkCatalogPromptAuthority = (
  rules: readonly unknown[], dataset: PromptAuthorityDataset, promptPath: string,
  promptContent: string, repositoryRoot: string,
): string[] => {
  const discovery = discoverCapturedInputs(dataset);
  if (discovery.error) return [`catalog prompt authority cannot be established: ${discovery.error}; refusing to validate prompt-derived document authority against this run`];
  if (discovery.inputs.some((input) => normalizedText(input.content) === normalizedText(promptContent))) return [];
  const errors: string[] = [];
  rules.forEach((value, index) => {
    const rule = value as JsonObject;
    const source = rule.source as JsonObject;
    if (source.type !== "document" || typeof source.reference !== "string") return;
    if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(source.reference)) return;
    if (resolve(repositoryRoot, source.reference.split("#", 1)[0]) !== promptPath) return;
    errors.push(`$[${index}].source.reference resolves to the current catalog prompt, but that file differs from the complete captured initial user inputs (${discovery.inputs.map((input) => input.rawRef).join(", ")}); rebind this rule to the exact captured context_unit segment with its owner, authority, raw reference, and full content`);
  });
  return errors;
};
