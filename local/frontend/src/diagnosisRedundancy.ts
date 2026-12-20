import { diagnosticSelectionTargets } from "./diagnosisSelection";
import {
  buildDiagnosticUnitLineages,
  layoutDiagnosticLineageGraph,
  type DiagnosticLineageLink,
  type DiagnosticLineageNode,
} from "./diagnosisLineage";
import type {
  DiagnosticInputOccurrenceRef,
  RedundancyDiagnosticEvaluation,
  ResolvedInformationPoolRef,
} from "./diagnosisEvaluationTypes";
import {
  buildDiagnosticDatasetIndex,
  diagnosticPoolIsComplete,
} from "./diagnosisEvaluationProvenance";
import {
  resolveDiagnosticInputOccurrence,
  validateDiagnosticInputOccurrenceGroup,
  type ResolvedDiagnosticInputOccurrence,
} from "./diagnosisInputOccurrences";
import type { ProvenanceDataset } from "./provenanceTypes";

export type RedundancyGroup =
  RedundancyDiagnosticEvaluation["result"]["groups"][number];

export interface DistinctUnitRedundancyProvenance {
  type: "distinct_units";
  group: RedundancyGroup;
  nodes: readonly DiagnosticLineageNode[];
  links: readonly DiagnosticLineageLink[];
  targetNodeIds: readonly string[];
  truncated: boolean;
  unresolvedReferences: readonly string[];
}

export interface RedundancyInputOccurrenceEvidence {
  reference: DiagnosticInputOccurrenceRef;
  resolved: ResolvedDiagnosticInputOccurrence | undefined;
}

export interface InputOccurrenceRedundancyProvenance {
  type: "input_occurrences";
  group: RedundancyGroup;
  occurrences: readonly RedundancyInputOccurrenceEvidence[];
  retainedMembershipUnknown: boolean;
  problems: readonly string[];
}

export type RedundancyGroupProvenance =
  | DistinctUnitRedundancyProvenance
  | InputOccurrenceRedundancyProvenance;

export const redundancyPoolLabel = (pool: ResolvedInformationPoolRef) => {
  switch (pool.type) {
    case "global_information_pool":
      return `Global · ${pool.stateId} · ${pool.operationId}`;
    case "agent_information_pool":
      return `${pool.agentId} local · ${pool.stateId} · ${pool.operationId}`;
    case "operation_input":
      return `${pool.agentId} input · ${pool.operationId}`;
  }
};

/** Keep physical input occurrences separate; only semantic units share a graph. */
export function buildRedundancyGroupProvenance(
  data: ProvenanceDataset,
  group: RedundancyGroup,
): RedundancyGroupProvenance {
  if (group.evidence.type === "input_occurrences") {
    const index = buildDiagnosticDatasetIndex(data);
    const operation = index.operations.get(group.pool.operationId);
    return {
      type: "input_occurrences",
      group,
      problems: validateDiagnosticInputOccurrenceGroup(group, index, group.groupId),
      occurrences: group.evidence.occurrences.map((reference) => ({
        reference,
        resolved: resolveDiagnosticInputOccurrence(reference, group.pool, index),
      })),
      retainedMembershipUnknown: group.pool.type === "operation_input" && operation !== undefined &&
        !diagnosticPoolIsComplete({
          type: "agent_information_pool",
          agentId: group.pool.agentId,
          operationId: group.pool.operationId,
          stateId: operation.before_state_id,
        }, index),
    };
  }
  const lineages = buildDiagnosticUnitLineages(
    data,
    group.evidence.units.map((unit) => ({
      unit,
      observedAt: [group.pool],
      relatedOperations: [],
      explanation: group.explanation,
    })),
  );
  const nodeById = new Map<string, DiagnosticLineageNode>();
  const linkById = new Map<string, DiagnosticLineageLink>();
  lineages.forEach((lineage) => {
    lineage.nodes.forEach((node) => {
      const current = nodeById.get(node.nodeId);
      nodeById.set(node.nodeId, {
        ...node,
        isOccurrence: node.isOccurrence || Boolean(current?.isOccurrence),
      });
    });
    lineage.links.forEach((link) => linkById.set(link.linkId, link));
  });
  return {
    type: "distinct_units",
    group,
    nodes: [...nodeById.values()],
    links: [...linkById.values()],
    targetNodeIds: [...new Set(lineages.map((lineage) => lineage.occurrenceNodeId))],
    truncated: lineages.some((lineage) => lineage.truncated),
    unresolvedReferences: [...new Set(lineages.flatMap((lineage) => lineage.unresolvedReferences))],
  };
}

/** Place all redundant targets in the rightmost column and their sources leftward. */
export function layoutRedundancyGroupProvenance(
  provenance: DistinctUnitRedundancyProvenance,
) {
  return layoutDiagnosticLineageGraph(
    provenance.nodes,
    provenance.links,
    provenance.targetNodeIds,
    {
      nodeWidth: 118,
      nodeHeight: 40,
      columnGap: 42,
      rowGap: 10,
      top: 29,
      side: 16,
      bottom: 17,
      minimumWidth: 600,
      minimumHeight: 154,
    },
  );
}

export function redundancySelectionTargets(data: ProvenanceDataset, group: RedundancyGroup) {
  const units = group.evidence.type === "distinct_units"
    ? group.evidence.units
    : group.evidence.occurrences.map(occurrence => occurrence.unit);
  return diagnosticSelectionTargets(data, units.map(unit => ({ unit, pool: group.pool })));
}

/** Feed the existing unit-path view from either evidence format without changing stored evidence. */
export function buildRedundancyUnitPathProvenance(data: ProvenanceDataset, group: RedundancyGroup): DistinctUnitRedundancyProvenance {
  const units = group.evidence.type === "distinct_units"
    ? group.evidence.units
    : group.evidence.occurrences.map(occurrence => occurrence.unit);
  const pathGroup: RedundancyGroup = { ...group, evidence: { type: "distinct_units", units } };
  // This temporary projection requests unit ancestry, not a new redundancy verdict.
  return buildRedundancyGroupProvenance(data, pathGroup) as DistinctUnitRedundancyProvenance;
}

export function redundancyEvidenceCountLabel(group: RedundancyGroup): string {
  return group.evidence.type === "distinct_units"
    ? `${group.evidence.units.length} units`
    : `${group.evidence.occurrences.length} occurrences`;
}
