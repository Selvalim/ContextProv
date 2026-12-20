import {
  validateDiagnosticEvaluationReferences,
  type DiagnosticEvaluation,
} from "./diagnosisEvaluationTypes";
import {
  validateDiagnosticRule,
  validateDiagnosticRuleReferences,
  type DiagnosticRule,
} from "./diagnosisTypes";

import type { ProvenanceDataset } from "./provenanceTypes";

export interface DiagnosticDatasetSidecar {
  rules: readonly DiagnosticRule[];
  evaluations: readonly DiagnosticEvaluation[];
}

/** Parsed sidecar documents that have not yet been checked against provenance. */
export interface DiagnosticDatasetSidecarDocument {
  rules: readonly DiagnosticRule[];
  evaluations: readonly DiagnosticEvaluation[];
}

export const diagnosticEvaluationIssueCount = (
  evaluation: DiagnosticEvaluation,
): number => {
  switch (evaluation.concern) {
    case "should_have":
      return evaluation.result.type === "point"
        ? evaluation.result.missingAt.length
        : evaluation.result.missingEpisodes.length;
    case "should_not_have":
      return evaluation.result.occurrences.length;
    case "should_be_preserved":
      return evaluation.result.comparisons.filter(
        (comparison) =>
          comparison.outcome === "distorted" ||
          comparison.outcome === "removed",
      ).length;
    case "should_not_be_redundant":
      return evaluation.result.groups.length;
    case "should_not_contradict":
      return evaluation.result.conflicts.length;
  }
};

/**
 * Validate parsed sidecars only after normalized provenance is available.
 * Nothing is published to React state unless this complete reference check
 * succeeds.
 */
export function validateDiagnosticDatasetSidecar(
  document: DiagnosticDatasetSidecarDocument | undefined,
  dataset: ProvenanceDataset,
): DiagnosticDatasetSidecar | undefined {
  if (!document) return undefined;
  const { rules, evaluations } = document;
  const ruleProblems = rules.flatMap((rule) =>
    [
      ...validateDiagnosticRule(rule),
      ...validateDiagnosticRuleReferences(rule, dataset),
    ].map(
      (problem) => `${String(rule.ruleId)}: ${problem}`,
    ),
  );
  const evaluationProblems = validateDiagnosticEvaluationReferences(
    evaluations,
    rules,
    dataset,
  );
  const problems = [...ruleProblems, ...evaluationProblems];
  if (problems.length > 0) {
    const preview = problems.slice(0, 8).join("; ");
    const remainder = problems.length > 8
      ? `; ${problems.length - 8} more problem(s)`
      : "";
    throw new Error(`Invalid diagnostic sidecars: ${preview}${remainder}`);
  }

  return {
    rules,
    evaluations,
  };
}
