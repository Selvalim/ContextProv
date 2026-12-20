import { diagnosticSelectionTargets } from "./diagnosisSelection";
import { getVersionedContextUnitIndex, stableVersionedLocalUnitId, stableVersionedGlobalUnitId } from "./contextVersionedUnits";
import { buildDiagnosticUnitLineages, layoutDiagnosticLineageGraph, type DiagnosticLineageNode, type DiagnosticLineageLink } from './diagnosisLineage';
import type { PreservationResult } from './diagnosisEvaluationTypes';
import type { ProvenanceDataset } from './provenanceTypes';
import { type ContextUnitHighlightTarget } from './contextUnitProvenance';
export type PreservationComparison = PreservationResult['comparisons'][number];

/** Use the same occurrence selection as clicks in Provenance View. */
export function preservationSelectionTargets(data: ProvenanceDataset, comparison: PreservationComparison): ContextUnitHighlightTarget[] {
  return diagnosticSelectionTargets(data, [comparison.before, ...(comparison.after ? [comparison.after] : [])]);
}

/** A shortest directed evidence path; unrelated ancestors and sibling branches are excluded. */
export function preservationConnectingPath(links: readonly DiagnosticLineageLink[], before: string, after: string) {
  const incoming = new Map<string, DiagnosticLineageLink>();
  const queue = [before];
  const visited = new Set(queue);
  for (let i = 0; i < queue.length && !visited.has(after); i++) {
    for (const link of links) {
      if (link.sourceNodeId !== queue[i] || visited.has(link.targetNodeId)) continue;
      visited.add(link.targetNodeId);
      incoming.set(link.targetNodeId, link);
      queue.push(link.targetNodeId);
    }
  }
  if (!visited.has(after)) return undefined;
  const path: DiagnosticLineageLink[] = [];
  for (let current = after; current !== before;) {
    const link = incoming.get(current)!;
    path.push(link);
    current = link.sourceNodeId;
  }
  return path.reverse();
}

/** Only locate removal when the declared operation explicitly removes this unchanged version. */
function recordedRemoval(data: ProvenanceDataset, comparison: PreservationComparison) {
  if (comparison.outcome !== 'removed' || !comparison.transitionOperationId) return undefined;
  const ref = comparison.before.unit;
  if (ref.type === 'input_unit') return undefined;
  const operation = data.operations.find(op => op.operation_id === comparison.transitionOperationId);
  const boundary = data.states.find(state => state.state_id === operation?.after_state_id);
  const pool = comparison.before.pool;
  const beforeStateId = 'stateId' in pool ? pool.stateId : data.operations.find(op => op.operation_id === pool.operationId)?.before_state_id;
  const start = data.states.find(state => state.state_id === beforeStateId);
  if (!operation || !boundary || !start || boundary.state_index <= start.state_index) return undefined;
  const stableId = ref.type === 'agent_unit' ? stableVersionedLocalUnitId(ref.unitId) : stableVersionedGlobalUnitId(ref.unitId);
  const removed = ref.type === 'agent_unit'
    ? boundary.agents.find(agent => agent.agent_id === ref.agentId)?.state_delta.removed_unit_ids.map(stableVersionedLocalUnitId)
    : boundary.state_delta.removed_global_unit_ids.map(stableVersionedGlobalUnitId);
  if (!removed?.includes(stableId)) return undefined;
  const index = getVersionedContextUnitIndex(data);
  const versionAt = (stateId: string) => ref.type === 'agent_unit'
    ? index.localByState.get(stateId)?.get(ref.agentId)?.get(stableId)?.unit_id
    : index.globalByState.get(stateId)?.get(stableId)?.global_unit_id;
  const version = versionAt(start.state_id);
  if (!version || versionAt(boundary.state_id) || data.states.some(state =>
    state.state_index >= start.state_index && state.state_index < boundary.state_index && versionAt(state.state_id) !== version)) return undefined;
  return operation;
}

/** Resolve each observation at its recorded pool; never fabricate an after-version for removal. */
export function buildPreservationProvenance(data: ProvenanceDataset, comparison: PreservationComparison) {
  const observations = [comparison.before, ...(comparison.after ? [comparison.after] : [])];
  const lineages = buildDiagnosticUnitLineages(data, observations.map(observation => ({
    unit: observation.unit, observedAt: [observation.pool], relatedOperations: [], explanation: comparison.explanation,
  })));
  const nodes = new Map<string, DiagnosticLineageNode>();
  const links = new Map<string, DiagnosticLineageLink>();
  for (const lineage of lineages) {
    for (const node of lineage.nodes) nodes.set(node.nodeId, { ...node, isOccurrence: node.isOccurrence || Boolean(nodes.get(node.nodeId)?.isOccurrence) });
    for (const link of lineage.links) links.set(link.linkId, link);
  }
  const beforeNodeId = lineages[0].occurrenceNodeId;
  const afterNodeId = lineages[1]?.occurrenceNodeId;
  const terminal = recordedRemoval(data, comparison);
  let path = afterNodeId ? preservationConnectingPath([...links.values()], beforeNodeId, afterNodeId) : undefined;
  let terminalNodeId: string | undefined;
  if (terminal) {
    terminalNodeId = `operation:${terminal.operation_id}`;
    nodes.set(terminalNodeId, { nodeId: terminalNodeId, type: 'operation', label: terminal.operation_id,
      meta: `${terminal.actor_agent_id} · removal`, detail: terminal.output.summary,
      operationId: terminal.operation_id, agentId: terminal.actor_agent_id, isOccurrence: false });
    path = [{ linkId: `preservation-removal:${beforeNodeId}:${terminalNodeId}`, sourceNodeId: beforeNodeId,
      targetNodeId: terminalNodeId, type: 'related_operation', label: 'removed', operationId: terminal.operation_id,
      evidence: 'explicit', sourceField: comparison.before.unit.type === 'global_unit'
        ? 'state.state_delta.removed_global_unit_ids' : 'state.agents.state_delta.removed_unit_ids' }];
  }
  const status = terminal ? 'removed' : afterNodeId && path ? 'connected' : afterNodeId ? 'unconnected' : 'missing-after';
  const displayedIds = new Set([beforeNodeId, ...(afterNodeId ? [afterNodeId] : []),
    ...(path ?? []).flatMap(link => [link.sourceNodeId, link.targetNodeId])]);
  return {
    nodes: [...nodes.values()].filter(node => displayedIds.has(node.nodeId)), links: path ?? [],
    beforeNodeId, afterNodeId, terminalNodeId, status,
    beforePath: lineages[0],
    afterPath: lineages[1],
    truncated: lineages.some(lineage => lineage.truncated),
    unresolvedReferences: [...new Set(lineages.flatMap(lineage => lineage.unresolvedReferences))],
  };
}
export function layoutPreservationProvenance(provenance: PreservationPathGraphData) {
  return layoutDiagnosticLineageGraph(provenance.nodes, provenance.links,
    [provenance.terminalNodeId ?? provenance.afterNodeId ?? provenance.beforeNodeId],
    { nodeWidth: 118, nodeHeight: 40, columnGap: 42, rowGap: 10, top: 29, side: 16, bottom: 17, minimumWidth: 600, minimumHeight: 154 });
}

export interface PreservationPathGraphData {
  nodes: readonly DiagnosticLineageNode[];
  links: readonly DiagnosticLineageLink[];
  beforeNodeId: string;
  afterNodeId?: string;
  terminalNodeId?: string;
}
