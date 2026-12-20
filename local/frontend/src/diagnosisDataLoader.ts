import {
  validateDiagnosticEvaluationReferences,
  type DiagnosticEvaluation,
} from "./diagnosisEvaluationTypes";
import {
  validateDiagnosticRule,
  validateDiagnosticRuleReferences,
  type DiagnosticRule,
} from "./diagnosisTypes";
import {
  parseDiagnosticEvaluations,
  parseDiagnosticRules,
} from "./diagnosisWireSchemas";
import type { ProvenanceDataset } from "./provenanceTypes";
import { isLegacyProvenanceVersion, validateLegacyDiagnosticRuleReferences } from "./legacyProvenance";

export interface DiagnosticDatasetSidecar {
  rules: readonly DiagnosticRule[];
  evaluations: readonly DiagnosticEvaluation[];
}

/** Parsed sidecar documents that have not yet been checked against provenance. */
export interface DiagnosticDatasetSidecarDocument {
  rules: readonly DiagnosticRule[];
  evaluations: readonly DiagnosticEvaluation[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Adapt recorded legacy fields only; canonical 0.8 documents stay strict. */
export const normalizeLegacyDiagnosticEvaluations = (document: unknown, schemaVersion: string): unknown => {
  if (!isLegacyProvenanceVersion(schemaVersion) || !Array.isArray(document)) return document;
  return document.map(evaluation => {
    if (!isRecord(evaluation) || !isRecord(evaluation.result)) return evaluation;
    if (schemaVersion === "0.6.0" && evaluation.concern === "should_have" && !("unknownAt" in evaluation.result)) {
      return { ...evaluation, result: { ...evaluation.result, unknownAt: [] } };
    }
    if (evaluation.concern !== "should_not_be_redundant" || !Array.isArray(evaluation.result.groups)) return evaluation;
    return {
      ...evaluation,
      result: {
        ...evaluation.result,
        groups: evaluation.result.groups.map(group => {
          if (!isRecord(group)) return group;
          if ("evidence" in group) throw new Error("Legacy redundancy requires recorded units, not schema 0.8 evidence");
          const { units, ...rest } = group;
          return { ...rest, evidence: { type: "distinct_units", units } };
        }),
      },
    };
  });
};

const fetchOptionalJson = async (
  url: string,
  signal: AbortSignal,
): Promise<unknown | undefined> => {
  const response = await fetch(url, { signal });
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.json() as Promise<unknown>;
};

/** Number of distinct concern-specific issue claims in one evaluation. */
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
 * Fetch and parse optional rule/evaluation sidecars without consulting the
 * provenance dataset. Keeping this stage independent lets it run concurrently
 * with provenance loading and normalization.
 */
export async function fetchDiagnosticDatasetSidecar(
  basePath: string,
  signal: AbortSignal,
): Promise<DiagnosticDatasetSidecarDocument | undefined> {
  const normalizedBasePath = basePath.replace(/\/$/, "");
  const [rawRules, rawEvaluationDocument] = await Promise.all([
    fetchOptionalJson(`${normalizedBasePath}/diagnostic_rules.json`, signal),
    fetchOptionalJson(
      `${normalizedBasePath}/diagnostic_evaluations.json`,
      signal,
    ),
  ]);

  if (rawRules === undefined && rawEvaluationDocument === undefined) {
    return undefined;
  }
  if (rawRules === undefined || rawEvaluationDocument === undefined) {
    throw new Error(
      `${normalizedBasePath} must provide both diagnostic_rules.json and diagnostic_evaluations.json`,
    );
  }
  const rules = parseDiagnosticRules(rawRules);
  const description = await fetchOptionalJson(`${normalizedBasePath}/run_description.json`, signal);
  const evaluationDocument = normalizeLegacyDiagnosticEvaluations(
    rawEvaluationDocument,
    isRecord(description) && typeof description.schema_version === "string" ? description.schema_version : "",
  );
  const evaluations = parseDiagnosticEvaluations(evaluationDocument);

  return { rules, evaluations };
}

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
  const validateReferences = isLegacyProvenanceVersion(dataset.description.schema_version)
    ? validateLegacyDiagnosticRuleReferences : validateDiagnosticRuleReferences;
  const ruleProblems = rules.flatMap((rule) =>
    [
      ...validateDiagnosticRule(rule),
      ...validateReferences(rule, dataset),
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
