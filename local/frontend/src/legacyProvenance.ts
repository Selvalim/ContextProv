import { LEGACY_UNIT_CHANGE_DESCRIPTION } from "./localUnitChange";
import type { ProvenanceDatasetDocuments } from "./provenanceDataLoader";
import { diagnosticAgentIds, type DiagnosticRule } from "./diagnosisTypes";
import type { ProvenanceDataset } from "./provenanceTypes";

export const isLegacyProvenanceVersion = (version: string): boolean =>
  version === "0.6.0" || version === "0.7.0";

/** Viewing adapter only. Preserve version, fingerprints, content and recorded outcomes. */
export const adaptLegacyProvenanceDocuments = (
  documents: ProvenanceDatasetDocuments,
): ProvenanceDatasetDocuments => {
  const version = documents.description.schema_version;
  if (!isLegacyProvenanceVersion(version)) throw new Error(`Not a legacy provenance version: ${version}`);
  return {
    ...documents,
    operations: documents.operations.map(operation => {
      if (Object.hasOwn(operation.input, "source_contents") || Object.hasOwn(operation.input, "input_occurrences")) {
        throw new Error(`${operation.operation_id}: legacy data cannot declare schema 0.8 input evidence`);
      }
      return {
        ...operation,
        summary: version === "0.6.0"
          ? operation.summary?.trim() || "Legacy operation; no operation-level explanation was recorded."
          : operation.summary,
        // Empty in the view model means unavailable for these legacy versions.
        // Never derive physical evidence from semantic units or stamp the data 0.8.
        input: { ...operation.input, source_contents: [], input_occurrences: [] },
      };
    }),
    states: version !== "0.6.0" ? documents.states : documents.states.map(state => ({
      ...state,
      agents: state.agents.map(agent => {
        const delta = agent.state_delta as typeof agent.state_delta & { modified_unit_pairs?: [string, string][] };
        if (!Array.isArray(delta.modified_unit_pairs)) return agent;
        if (Object.hasOwn(delta, "modified_units")) throw new Error("Legacy delta mixes modified_unit_pairs and modified_units");
        const { modified_unit_pairs, ...rest } = delta;
        return {
          ...agent,
          state_delta: {
            ...rest,
            modified_units: modified_unit_pairs.map(([previous_unit_id, current_unit_id]) => ({
              previous_unit_id, current_unit_id, description: LEGACY_UNIT_CHANGE_DESCRIPTION,
            })),
          },
        };
      }),
    })),
  };
};

/** Check the recorded legacy reference contract, without claiming complete input realization. */
export const validateLegacyDiagnosticRuleReferences = (
  rule: DiagnosticRule,
  dataset: ProvenanceDataset,
): string[] => {
  if (!isLegacyProvenanceVersion(dataset.description.schema_version)) {
    throw new Error("Legacy reference validation requires provenance schema 0.6.0 or 0.7.0");
  }
  const problems: string[] = [];
  const agents = new Set(dataset.description.agents.map(agent => agent.agent_id));
  const operations = new Set(dataset.operations.map(operation => operation.operation_id));
  diagnosticAgentIds(rule.locationScopes).forEach((agent, index) => {
    if (!agents.has(agent)) problems.push(`locationScopes.agent_information_pools.agentIds[${index}] references unknown agent ${agent}`);
  });
  if (rule.source.type === "context_unit") {
    const source = rule.source;
    if (!agents.has(source.ownerAgentId)) {
      problems.push(`source.ownerAgentId references unknown agent ${source.ownerAgentId}`);
    } else if (!String(source.unitId).startsWith(`${source.ownerAgentId}U`)) {
      problems.push(`source.unitId ${source.unitId} does not belong to ${source.ownerAgentId}`);
    } else {
      const versions = dataset.states.flatMap(state => state.agents
        .filter(agent => agent.agent_id === source.ownerAgentId)
        .flatMap(agent => [...agent.units, ...(agent.snapshot_units ?? [])])
        .filter(unit => unit.unit_id.replace(/^S\d+(?=A\d+U)/, "") === source.unitId));
      if (!versions.length) problems.push(`source.unitId ${source.unitId} is absent from ${source.ownerAgentId}'s states`);
      else {
        if (!versions.some(unit => unit.origin.source_type === source.authority)) {
          problems.push(`source.authority ${source.authority} does not match the referenced unit's recorded origin`);
        }
        if (!versions.some(unit => unit.content.replace(/\s+/g, " ").trim() === source.content.replace(/\s+/g, " ").trim())) {
          problems.push(`source.content does not exactly match any recorded version of ${source.unitId}`);
        }
        if (source.rawRef !== undefined && !versions.some(unit => unit.origin.raw_ref === source.rawRef)) {
          problems.push(`source.rawRef does not match any recorded version of ${source.unitId}`);
        }
      }
    }
  }
  const queries = rule.temporalScope.type === "point" ? [rule.temporalScope.query] : [
    rule.temporalScope.startQuery, rule.temporalScope.checkpointQuery,
    rule.temporalScope.end.type === "boundary" ? rule.temporalScope.end.query : undefined,
  ];
  queries.forEach(query => {
    for (const match of query?.matchAll(/\bO\d+\b/g) ?? []) {
      if (!operations.has(match[0])) problems.push(`temporalScope references unknown operation ${match[0]}`);
    }
  });
  return problems;
};
