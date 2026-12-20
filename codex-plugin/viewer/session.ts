import { normalizeProvenanceDocuments, type ProvenanceDatasetDocuments } from "./provenanceDataLoader";
import { parseDiagnosticRules, parseDiagnosticEvaluations } from "./diagnosisWireSchemas";
import { validateDiagnosticDatasetSidecar } from "./diagnosisDataLoader";

// Expand exact record references before applying the normal snapshot validators.
function expandSnapshots(states: unknown, table: unknown[]) {
  if (!Array.isArray(states)) throw Error("Missing snapshots");
  for (const state of states) {
    for (const pool of [state.global, ...state.agents]) {
      for (const field of ["units", "snapshot_units"]) {
        if (pool[field] === undefined) continue;
        pool[field] = pool[field].map((id: number) => {
          if (!Number.isInteger(id) || !table[id]) throw Error("Invalid snapshot unit reference");
          return table[id];
        });
      }
    }
  }
}

export function parseSession(data: ProvenanceDatasetDocuments & {
  unitTable?: unknown[];
  diagnosis?: {rules: unknown; evaluations: unknown}
}) {
  if (data.unitTable) expandSnapshots(data.states, data.unitTable);
  const provenanceData = normalizeProvenanceDocuments(data);
  if (!data.diagnosis) return { provenanceData };
  const rules = parseDiagnosticRules(data.diagnosis.rules);
  const evaluations = parseDiagnosticEvaluations(data.diagnosis.evaluations);
  const ids = new Set(rules.map(rule => rule.ruleId));
  if (ids.size !== rules.length || rules.length !== evaluations.length ||
      new Set(evaluations.map(e => e.ruleId)).size !== rules.length)
    throw Error("Each distinct rule requires exactly one evaluation.");
  const diagnosis = validateDiagnosticDatasetSidecar({rules, evaluations}, provenanceData);
  return { provenanceData, diagnosis };
}
