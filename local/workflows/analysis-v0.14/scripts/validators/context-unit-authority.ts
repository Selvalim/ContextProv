import {
  bindAuthorityInventory,
  isAuthorityObject as isObject,
  nativeBodyAuthority,
  type AuthorityBody,
  type AuthorityDataset,
} from "./prompt-authority";

type JsonObject = Record<string, unknown>;
const normalize = (value: string) => value.replace(/\s+/g, " ").trim();
const sameSpan = (left: JsonObject, right: JsonObject) => left.start === right.start && left.end === right.end;

const exactPart = (part: JsonObject, mapping: JsonObject, body: AuthorityBody): boolean => {
  const occurrence = body.occurrence;
  const span = mapping.span;
  const expectedSpan = part.span;
  if (!isObject(span) || !isObject(expectedSpan) || !sameSpan(span, expectedSpan) ||
    typeof span.start !== "number" || typeof span.end !== "number" ||
    !Number.isSafeInteger(span.start) || !Number.isSafeInteger(span.end) ||
    span.start < 0 || span.start >= span.end || span.end > Array.from(body.text).length ||
    mapping.content_location !== "input" || mapping.content_id !== occurrence.content_id ||
    mapping.field_path !== occurrence.field_path || mapping.source_id !== body.sourceId ||
    part.source_id !== body.sourceId || typeof part.text !== "string") return false;
  const traceIds = occurrence.trace_content_ids as string[];
  const traceId = traceIds.length === 1 ? traceIds[0] : null;
  return mapping.trace_content_id === traceId &&
    Array.from(body.text).slice(span.start, span.end).join("") === part.text;
};

/** Resolve one complete supported raw variant, without borrowing another variant's authority. */
const supportsVariant = (
  source: JsonObject,
  version: JsonObject,
  variant: JsonObject,
  bodies: Map<string, AuthorityBody>,
): boolean => {
  if (typeof variant.variant_id !== "string" || typeof variant.content !== "string" ||
    !Array.isArray(variant.content_parts) || variant.content_parts.length === 0 ||
    !variant.content_parts.every(isObject) || !Array.isArray(version.occurrence_evidence) ||
    !Array.isArray(version.raw_content_mappings)) return false;
  const parts = variant.content_parts;
  if (parts.some((part) => typeof part.text !== "string") || parts.map((part) => part.text).join("") !== variant.content) return false;
  const reference = source.rawRef ?? (isObject(version.origin) ? version.origin.raw_ref : undefined);
  if (typeof reference !== "string") return false;
  const scope = version.conversation_scope;
  if (scope !== undefined && scope !== null && (!isObject(scope) || !(scope.scope_id === null || typeof scope.scope_id === "string"))) return false;
  const scopeId = isObject(scope) ? scope.scope_id : null;
  for (const realization of version.occurrence_evidence) {
    if (!isObject(realization) || realization.variant_id !== variant.variant_id ||
      !Array.isArray(realization.occurrence_ids) || realization.occurrence_ids.length !== parts.length ||
      !realization.occurrence_ids.every((value) => typeof value === "string")) continue;
    const selected: Array<{ body: AuthorityBody; mapping: JsonObject }> = [];
    let valid = true;
    for (const [index, part] of parts.entries()) {
      const occurrenceId = realization.occurrence_ids[index] as string;
      const body = bodies.get(occurrenceId);
      const mappings = version.raw_content_mappings.filter((mapping): mapping is JsonObject => isObject(mapping) &&
        mapping.occurrence_id === occurrenceId && mapping.variant_id === variant.variant_id && mapping.part_index === index);
      const mapping = mappings.length === 1 ? mappings[0] : undefined;
      if (!body || !mapping || body.occurrence.content_id !== reference ||
        body.operation.operationType !== "model_call" || body.operation.actorAgentId !== source.ownerAgentId ||
        body.occurrence.scope_id !== scopeId || nativeBodyAuthority(body) !== source.authority ||
        !exactPart(part, mapping, body)) {
        valid = false;
        break;
      }
      selected.push({ body, mapping });
    }
    if (!valid) continue;
    // A composed policy cannot duplicate, reverse, or overlap source positions.
    // The independently projected decoded body order is authoritative.
    const messageBodies = [...bodies.values()].filter((body) => body.occurrence.content_id === reference && body.occurrence.agent_id === source.ownerAgentId);
    for (let index = 1; index < selected.length; index += 1) {
      const previous = selected[index - 1];
      const current = selected[index];
      const before = messageBodies.indexOf(previous.body);
      const after = messageBodies.indexOf(current.body);
      const previousSpan = previous.mapping.span as JsonObject;
      const currentSpan = current.mapping.span as JsonObject;
      if (before > after || (before === after && (previousSpan.end as number) > (currentSpan.start as number))) valid = false;
    }
    if (valid) return true;
  }
  return false;
};

/** Establish native authority for both adapters from exact occurrence-bound evidence. */
export const checkContextUnitAuthority = (
  source: JsonObject,
  versions: readonly JsonObject[],
  dataset: AuthorityDataset,
): string[] => {
  if (!["codex", "hyperagent"].includes(dataset.sourceFormat)) return ["unsupported dataset source format"];
  if (typeof source.content !== "string" || normalize(source.content) === "" ||
    typeof source.ownerAgentId !== "string" || typeof source.unitId !== "string" ||
    !new RegExp(`^${source.ownerAgentId}U\\d+$`).test(source.unitId) ||
    !["user", "harness"].includes(source.authority as string)) return ["invalid context-unit authority reference"];
  const inventory = bindAuthorityInventory(dataset);
  if (inventory.error !== undefined) return [inventory.error];
  const bodies = new Map(inventory.bodies.map((body) => [body.occurrence.occurrence_id as string, body]));
  let contentFound = false;
  for (const version of versions) {
    if (typeof version.unit_id !== "string" || version.unit_id.replace(/^S\d+(?=A\d+U\d+$)/, "") !== source.unitId ||
      !Array.isArray(version.raw_variants)) continue;
    for (const variant of version.raw_variants) {
      if (!isObject(variant) || typeof variant.content !== "string" || normalize(variant.content) !== normalize(source.content)) continue;
      contentFound = true;
      if (supportsVariant(source, version, variant, bodies)) return [];
    }
  }
  return [contentFound
    ? "authority is not supported by a complete exact native-input realization with the same owner, conversation scope, raw reference, and trace mappings"
    : "content does not match a complete raw variant of the same observed unit version"];
};
