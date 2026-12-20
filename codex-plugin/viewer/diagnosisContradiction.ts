import {
  buildDiagnosticUnitLineages,
  layoutDiagnosticLineageGraph,
  type DiagnosticLineageLink,
  type DiagnosticLineageNode,
} from "./diagnosisLineage";
import type {
  ContradictionDiagnosticEvaluation,
  ResolvedInformationPoolRef,
} from "./diagnosisEvaluationTypes";
import type { ProvenanceDataset } from "./provenanceTypes";

export type ContradictionConflict =
  ContradictionDiagnosticEvaluation["result"]["conflicts"][number];

export interface ContradictionConflictProvenance {
  conflict: ContradictionConflict;
  nodes: readonly DiagnosticLineageNode[];
  links: readonly DiagnosticLineageLink[];
  targetNodeIds: readonly string[];
  truncated: boolean;
  unresolvedReferences: readonly string[];
}

export const contradictionPoolLabel = (pool: ResolvedInformationPoolRef) => {
  switch (pool.type) {
    case "global_information_pool":
      return `Global · ${pool.operationId}`;
    case "agent_information_pool":
      return `${pool.agentId} local · ${pool.operationId}`;
    case "operation_input":
      return `${pool.agentId} input · ${pool.operationId}`;
  }
};

/** Merge every conflicting unit's real upstream lineage into one graph. */
export function buildContradictionConflictProvenance(
  data: ProvenanceDataset,
  conflict: ContradictionConflict,
): ContradictionConflictProvenance {
  const lineages = buildDiagnosticUnitLineages(
    data,
    conflict.units.map((unit) => ({
      unit,
      observedAt: [conflict.pool],
      relatedOperations: [],
      explanation: conflict.explanation,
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
    conflict,
    nodes: [...nodeById.values()],
    links: [...linkById.values()],
    targetNodeIds: [...new Set(lineages.map((lineage) => lineage.occurrenceNodeId))],
    truncated: lineages.some((lineage) => lineage.truncated),
    unresolvedReferences: [...new Set(lineages.flatMap((lineage) => lineage.unresolvedReferences))],
  };
}

/** Place all conflicting units in the rightmost column and their sources leftward. */
export function layoutContradictionConflictProvenance(
  provenance: ContradictionConflictProvenance,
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
