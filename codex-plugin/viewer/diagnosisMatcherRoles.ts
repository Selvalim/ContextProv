import type { DiagnosticEvaluation, DiagnosticUnitRef, ResolvedInformationPoolRef } from "./diagnosisEvaluationTypes";
import { diagnosticUnitRoleInPool, type DiagnosticDatasetIndex } from "./diagnosisEvaluationProvenance";
import type { DiagnosticRule } from "./diagnosisTypes";

/** Result candidates obey the frozen role filter; outside supporting context need not match it. */
export const validateDiagnosticMatcherRoles = (
  evaluation: DiagnosticEvaluation,
  rule: DiagnosticRule,
  index: DiagnosticDatasetIndex,
): string[] => {
  const problems: string[] = [];
  const check = (field: string, unit: DiagnosticUnitRef, pool: ResolvedInformationPoolRef) => {
    const role = diagnosticUnitRoleInPool(unit, pool, index);
    // The provenance validator reports missing units, pools and projections.
    if (role !== undefined && !rule.matcher.roles.includes(role)) {
      problems.push(`${evaluation.evaluationId}: ${field} role ${role} at ${pool.operationId} is excluded by rule.matcher.roles`);
    }
  };
  switch (evaluation.concern) {
    case "should_have":
      evaluation.result.matches.forEach((match, i) => match.observedAt.forEach((pool, j) =>
        check(`result.matches[${i}].unit observedAt[${j}]`, match.unit, pool)));
      break;
    case "should_not_have":
      evaluation.result.occurrences.forEach((match, i) => match.observedAt.forEach((pool, j) =>
        check(`result.occurrences[${i}].unit observedAt[${j}]`, match.unit, pool)));
      break;
    case "should_be_preserved":
      evaluation.result.comparisons.forEach((comparison, i) => {
        check(`result.comparisons[${i}].before.unit`, comparison.before.unit, comparison.before.pool);
        if (comparison.after) check(`result.comparisons[${i}].after.unit`, comparison.after.unit, comparison.after.pool);
      });
      break;
    case "should_not_be_redundant":
      evaluation.result.groups.forEach((group, i) => {
        if (group.evidence.type === "distinct_units") {
          group.evidence.units.forEach((unit, j) => check(`result.groups[${i}].evidence.units[${j}]`, unit, group.pool));
        } else {
          group.evidence.occurrences.forEach((occurrence, j) =>
            check(`result.groups[${i}].evidence.occurrences[${j}].unit`, occurrence.unit, group.pool));
        }
      });
      break;
    case "should_not_contradict":
      evaluation.result.conflicts.forEach((conflict, i) => conflict.units.forEach((unit, j) =>
        check(`result.conflicts[${i}].units[${j}]`, unit, conflict.pool)));
      break;
  }
  return problems;
};
