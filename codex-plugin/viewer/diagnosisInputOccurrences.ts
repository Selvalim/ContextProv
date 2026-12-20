import { stableVersionedLocalUnitId } from "./contextVersionedUnits";
import {
  validateResolvedPoolReference,
  type DiagnosticDatasetIndex,
} from "./diagnosisEvaluationProvenance";
import type {
  DiagnosticInputOccurrenceRef,
  RedundancyResult,
  ResolvedInformationPoolRef,
} from "./diagnosisEvaluationTypes";
import { parseLocalContextUnitId } from "./diagnosisTypes";
import type {
  InputContextOccurrence,
  InputEvidenceRef,
  InputSourceContent,
  ProvenanceOperation,
} from "./provenanceTypes";

export interface DiagnosticInputOccurrenceFragment {
  mapping: InputEvidenceRef & {
    content_location: "input";
    span: { start: number; end: number };
  };
  source: InputSourceContent;
  /** Exact Python-Unicode-indexed slice of the independently decoded body. */
  content: string;
}

export interface ResolvedDiagnosticInputOccurrence {
  occurrence: InputContextOccurrence;
  fragments: readonly DiagnosticInputOccurrenceFragment[];
}

type OccurrenceInspection =
  | { valid: true; value: ResolvedDiagnosticInputOccurrence }
  | { valid: false; problems: readonly string[] };

/** Neither semantic IDs nor content hashes identify a physical input position. */
const sameBody = (
  left: Pick<InputEvidenceRef, "content_id" | "field_path">,
  right: Pick<InputEvidenceRef, "content_id" | "field_path">,
) =>
  left.content_id === right.content_id && left.field_path === right.field_path;

const overlaps = (
  left: DiagnosticInputOccurrenceFragment,
  right: DiagnosticInputOccurrenceFragment,
) => sameBody(left.mapping, right.mapping) &&
  left.mapping.span.start < right.mapping.span.end &&
  right.mapping.span.start < left.mapping.span.end;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isText = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;

const isFieldPath = (value: unknown): value is string | null =>
  value === null || isText(value);

/**
 * Reject malformed imported records before identity comparisons. In particular,
 * a missing field_path must never become another spelling of the root path.
 * The provenance loader owns full dataset parsing; this boundary also protects
 * direct callers of the diagnostic validator and source-evidence renderer.
 */
const validateCanonicalInputRecords = (input: ProvenanceOperation["input"]): string[] => {
  const problems: string[] = [];
  if (!Array.isArray(input.source_contents) || !Array.isArray(input.input_occurrences)) {
    return ["requires canonical input_occurrences and source_contents arrays"];
  }
  const sourceKeys = new Set<string>();
  input.source_contents.forEach((value: unknown, sourceIndex) => {
    const field = `source_contents[${sourceIndex}]`;
    if (!isRecord(value)) {
      problems.push(`${field} must be a source record`);
      return;
    }
    if (!isText(value.content_id) || !isText(value.source_id) || typeof value.content !== "string") {
      problems.push(`${field} requires content_id, source_id and exact string content`);
    }
    if (!isFieldPath(value.field_path)) {
      problems.push(`${field}.field_path must be an explicit string or null`);
    }
    if (isText(value.content_id) && isFieldPath(value.field_path)) {
      const key = JSON.stringify([value.content_id, value.field_path]);
      if (sourceKeys.has(key)) problems.push(`${field} duplicates an operation input source key`);
      sourceKeys.add(key);
    }
  });
  const occurrenceIds = new Set<string>();
  input.input_occurrences.forEach((value: unknown, occurrenceIndex) => {
    const field = `input_occurrences[${occurrenceIndex}]`;
    if (!isRecord(value)) {
      problems.push(`${field} must be an occurrence record`);
      return;
    }
    if (!isText(value.occurrence_id) || !isText(value.source_unit_id) || typeof value.content !== "string") {
      problems.push(`${field} requires occurrence_id, source_unit_id and exact string content`);
    }
    if (isText(value.occurrence_id)) {
      if (occurrenceIds.has(value.occurrence_id)) problems.push(`${field}.occurrence_id duplicates a canonical occurrence ID`);
      occurrenceIds.add(value.occurrence_id);
    }
    if (!Array.isArray(value.raw_content_mappings)) {
      problems.push(`${field}.raw_content_mappings must be an array`);
      return;
    }
    if (value.raw_content_mappings.length === 0) problems.push(`${field} must have at least one physical input mapping`);
    value.raw_content_mappings.forEach((mapping: unknown, mappingIndex) => {
      const mappingField = `${field}.raw_content_mappings[${mappingIndex}]`;
      if (!isRecord(mapping)) {
        problems.push(`${mappingField} must be an input mapping record`);
        return;
      }
      if (!isText(mapping.content_id) || !isText(mapping.mapping_type)) {
        problems.push(`${mappingField} requires content_id and mapping_type`);
      }
      if (mapping.content_location !== "input") problems.push(`${mappingField} must reference input, never output or another operation`);
      if (!isFieldPath(mapping.field_path)) problems.push(`${mappingField}.field_path must be an explicit string or null`);
      if (mapping.trace_content_id !== undefined && mapping.trace_content_id !== null && !isText(mapping.trace_content_id)) {
        problems.push(`${mappingField}.trace_content_id must be a string or null when provided`);
      }
      if (!isRecord(mapping.span) || typeof mapping.span.start !== "number" || typeof mapping.span.end !== "number" ||
        !Number.isSafeInteger(mapping.span.start) || !Number.isSafeInteger(mapping.span.end) ||
        mapping.span.start < 0 || mapping.span.end <= mapping.span.start) {
        problems.push(`${mappingField}.span must be a nonempty in-bounds Unicode codepoint range`);
      }
    });
  });
  return problems;
};

const inspectDiagnosticInputOccurrence = (
  reference: DiagnosticInputOccurrenceRef,
  pool: ResolvedInformationPoolRef,
  index: DiagnosticDatasetIndex,
  field: string,
): OccurrenceInspection => {
  const problems: string[] = [];
  if (pool.type !== "operation_input") {
    return { valid: false, problems: [`${field} requires an operation_input pool`] };
  }
  const poolProblem = validateResolvedPoolReference(pool, index);
  if (poolProblem) return { valid: false, problems: [`${field}.pool ${poolProblem}`] };
  const operation = index.operations.get(pool.operationId);
  if (!operation) return { valid: false, problems: [`${field} references unknown operation ${pool.operationId}`] };
  const { unit } = reference;
  if (unit.type !== "agent_unit" || unit.agentId !== operation.actor_agent_id) {
    problems.push(`${field}.unit must be a local unit owned by input actor ${operation.actor_agent_id}`);
  }
  try {
    parseLocalContextUnitId(unit.unitId);
    if (!unit.unitId.startsWith(`${operation.actor_agent_id}U`)) {
      problems.push(`${field}.unit.unitId must belong to input actor ${operation.actor_agent_id}`);
    }
  } catch {
    problems.push(`${field}.unit.unitId must be a stable local-unit ID`);
  }
  if (!index.localByState.get(operation.before_state_id)?.get(unit.agentId)?.has(unit.unitId)) {
    problems.push(`${field}.unit is not defined in its owner's before-state at ${pool.operationId}`);
  }
  // Direct input is positive evidence even if retained-pool membership is
  // qualified unknown. A historical or carry-forward unit by itself is not.
  if (!operation.input.local_to_input.some((mapping) =>
    mapping.source_agent_id === operation.actor_agent_id &&
    mapping.source_unit_ids.some((sourceId) => stableVersionedLocalUnitId(sourceId) === unit.unitId) &&
    index.inputUnits.get(pool.operationId)?.has(mapping.target_input_unit_id)
  )) {
    problems.push(`${field}.unit has no direct input binding in ${pool.operationId}`);
  }
  const recordProblems = validateCanonicalInputRecords(operation.input);
  if (recordProblems.length > 0) {
    return { valid: false, problems: [...problems, ...recordProblems.map((problem) => `${field} ${problem}`)] };
  }
  const matches = operation.input.input_occurrences.filter((occurrence) =>
    occurrence.occurrence_id === reference.occurrenceId
  );
  const [occurrence] = matches;
  if (matches.length !== 1 || !occurrence) {
    return { valid: false, problems: [...problems, `${field}.occurrenceId must identify exactly one occurrence in ${pool.operationId}`] };
  }
  if (occurrence.source_unit_id !== unit.unitId) {
    problems.push(`${field}.unit does not match canonical occurrence source_unit_id ${occurrence.source_unit_id}`);
  }
  if (occurrence.raw_content_mappings.length === 0) {
    problems.push(`${field} must have at least one physical input mapping`);
  }
  const fragments: DiagnosticInputOccurrenceFragment[] = [];
  occurrence.raw_content_mappings.forEach((mapping, mappingIndex) => {
    const mappingField = `${field}.raw_content_mappings[${mappingIndex}]`;
    if (mapping.content_location !== "input") {
      problems.push(`${mappingField} must reference input, never output or another operation`);
      return;
    }
    const sources = operation.input.source_contents.filter((source) => sameBody(mapping, source));
    const [source] = sources;
    if (sources.length !== 1 || !source) {
      problems.push(`${mappingField} must identify exactly one decoded input body in ${pool.operationId}`);
      return;
    }
    const { span } = mapping;
    const codepoints = Array.from(source.content);
    if (!span || !Number.isSafeInteger(span.start) || !Number.isSafeInteger(span.end) ||
      span.start < 0 || span.end <= span.start || span.end > codepoints.length) {
      problems.push(`${mappingField}.span must be a nonempty in-bounds Unicode codepoint range`);
      return;
    }
    const fragment: DiagnosticInputOccurrenceFragment = {
      mapping: { ...mapping, content_location: "input", span },
      source,
      content: codepoints.slice(span.start, span.end).join(""),
    };
    if (fragments.some((previous) => overlaps(previous, fragment))) {
      problems.push(`${mappingField} duplicates or overlaps a physical input position within this occurrence`);
    }
    fragments.push(fragment);
  });
  if (fragments.map((fragment) => fragment.content).join("") !== occurrence.content) {
    problems.push(`${field}.content must equal the ordered exact concatenation of its source fragments`);
  }
  return problems.length > 0
    ? { valid: false, problems }
    : { valid: true, value: { occurrence, fragments } };
};

/** Resolve only source-validated evidence for source clickthrough and highlighting. */
export const resolveDiagnosticInputOccurrence = (
  reference: DiagnosticInputOccurrenceRef,
  pool: ResolvedInformationPoolRef,
  index: DiagnosticDatasetIndex,
): ResolvedDiagnosticInputOccurrence | undefined => {
  const result = inspectDiagnosticInputOccurrence(reference, pool, index, "occurrence");
  return result.valid ? result.value : undefined;
};

/** Verify simultaneous physical occurrences, without judging semantic redundancy. */
export const validateDiagnosticInputOccurrenceGroup = (
  group: RedundancyResult["groups"][number],
  index: DiagnosticDatasetIndex,
  field: string,
): string[] => {
  if (group.evidence.type !== "input_occurrences") return [];
  const problems: string[] = [];
  const positions: { fragment: DiagnosticInputOccurrenceFragment; field: string }[] = [];
  group.evidence.occurrences.forEach((reference, occurrenceIndex) => {
    const occurrenceField = `${field}.evidence.occurrences[${occurrenceIndex}]`;
    const result = inspectDiagnosticInputOccurrence(reference, group.pool, index, occurrenceField);
    if (!result.valid) {
      problems.push(...result.problems);
      return;
    }
    result.value.fragments.forEach((fragment, fragmentIndex) => {
      const fragmentField = `${occurrenceField}.raw_content_mappings[${fragmentIndex}]`;
      const previous = positions.find((position) => overlaps(position.fragment, fragment));
      if (previous) {
        problems.push(`${fragmentField} reuses or overlaps the physical input position at ${previous.field}; occurrence IDs and unit IDs do not establish multiplicity`);
      }
      positions.push({ fragment, field: fragmentField });
    });
  });
  return problems;
};
