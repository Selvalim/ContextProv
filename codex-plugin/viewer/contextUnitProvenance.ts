import {
  getProvenanceLineageIndex,
  PROVENANCE_GLOBAL_OWNER,
  provenanceOccurrenceNodeId,
  stableProvenanceGlobalUnitId,
  stableProvenanceLocalUnitId,
  traceProvenanceLineage,
  traceProvenanceLineageFromNodeIds,
  type ProvenanceLineageEdge,
  type ProvenanceLineageIndex,
  type ProvenanceLineageRelation,
  type ProvenanceLineageTrace,
  type ProvenanceTerminal,
} from "./provenanceLineage";
import type { ContextRole, ProvenanceDataset } from "./provenanceTypes";

export const CONTEXT_UNIT_GLOBAL_OWNER = PROVENANCE_GLOBAL_OWNER;

/**
 * Default derivation-hop budget for interactive unit selection in Provenance
 * View:
 * 1. Derivations (`operation.output.derivations`) are enabled by default so all
 *    six provenance link types in Section 4.2 are inspectable and auditable on
 *    the exported frontend dataset.
 * 2. Unlike identity-preserving `continuity`, `modified`, and `delivered`
 *    links, `derivation` is a many-to-many LLM-inferred synthesis relation
 *    across distinct unit identities. Capping traversal at 1 derivation hop
 *    exposes direct derivation inputs and immediate derived outputs without
 *    expanding multi-hop transitive closures into a trace-wide hairball.
 * 3. `UnitProvenanceMode` renders `derivation` links with dashed strokes to
 *    visually separate LLM-inferred derivations from deterministic recorded
 *    transfers (addressing R1 W3).
 */
export const DEFAULT_UNIT_PROVENANCE_MAX_DERIVATION_HOPS = 1;

export type ContextUnitProvenanceRelation =
  | "continuity"
  | "modified"
  | "derivation"
  | "cross_agent"
  | "created_by";

export interface ContextUnitOccurrenceInput {
  stableId: string;
  role: ContextRole;
  x1: number;
  x2: number;
  y: number;
  centerY: number;
  visualHeight: number;
  verticalInset: number;
  unchanged: boolean;
}

export interface ContextUnitProvenanceCellInput {
  stateId: string;
  stateIndex: number;
  stateX?: number;
  stateWidth?: number;
  items: readonly ContextUnitOccurrenceInput[];
}

export interface ContextUnitProvenanceRowInput {
  agentId: string;
  isGlobal: boolean;
  rowY?: number;
  rowHeight?: number;
  cells: readonly ContextUnitProvenanceCellInput[];
}

export interface ContextUnitOperationCellFrame {
  operationId: string;
  agentId: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ContextUnitOccurrence extends ContextUnitOccurrenceInput {
  key: string;
  agentId: string;
  stateId: string;
  stateIndex: number;
}

export interface ContextUnitProvenanceEdge {
  id: string;
  sourceKey: string;
  targetKey: string;
  relation: ContextUnitProvenanceRelation;
  operationId?: string;
  inputUnitIds?: readonly string[];
  coreEdgeIds?: readonly string[];
  evidence?: "explicit" | "inferred";
  sourceField?: string;
}

export interface ContextUnitProvenanceGraph {
  nodesByKey: ReadonlyMap<string, ContextUnitOccurrence>;
  occurrencesByOwnerAndStableId: ReadonlyMap<
    string,
    readonly ContextUnitOccurrence[]
  >;
  edgesById: ReadonlyMap<string, ContextUnitProvenanceEdge>;
  forwardByNode: ReadonlyMap<string, readonly ContextUnitProvenanceEdge[]>;
  backwardByNode: ReadonlyMap<string, readonly ContextUnitProvenanceEdge[]>;
  lineageIndex?: ProvenanceLineageIndex;
  coreNodeIdByVisualKey?: ReadonlyMap<string, string>;
  visualKeyByCoreNodeId?: ReadonlyMap<string, string>;
  operationXById?: ReadonlyMap<string, number>;
  operationCellById?: ReadonlyMap<string, ContextUnitOperationCellFrame>;
  operationResultTargetKeys?: ReadonlyMap<string, readonly string[]>;
  visibleStateIndexRange?: readonly [number, number];
}

export interface ContextUnitOperationMarker {
  operationId: string;
  x: number;
  y: number;
  relation: ContextUnitProvenanceRelation;
  /** All lineage relations that pass through this operation. */
  relations: readonly ContextUnitProvenanceRelation[];
  /** True when the selected unit's exact identity begins or stops crossing here. */
  isIdentityBoundary: boolean;
  identityBoundaryRelations: readonly ContextUnitProvenanceRelation[];
  evidence: "explicit" | "inferred";
  sourceField: string;
  adjacentNodeKeys: readonly string[];
  truncatedNodeKeys: readonly string[];
}

export interface ContextUnitInputMarker {
  markerId: string;
  operationId: string;
  unitId: string;
  x: number;
  y: number;
}

export interface ContextUnitLifespanSpan {
  lifespanId: string;
  identity: "self" | "related";
  x1: number;
  x2: number;
  y: number;
  height: number;
  occurrenceCount: number;
  points: readonly {
    nodeKey: string;
    x: number;
    x1: number;
    x2: number;
    y: number;
  }[];
}

export interface ContextUnitRemovalMarker {
  markerId: string;
  operationId?: string;
  x: number;
  y: number;
  afterStateId: string;
}

export interface ContextUnitProvenanceTrace {
  nodeKeys: ReadonlySet<string>;
  edgeIds: ReadonlySet<string>;
  /** Visible occurrences that belong to the hovered occurrence's exact lifespan. */
  identityNodeKeys: ReadonlySet<string>;
  /** Continuity edges inside that exact lifespan, excluding ancestor/descendant continuity. */
  identityEdgeIds: ReadonlySet<string>;
  identityLifespanId?: string;
  operationMarkers: readonly ContextUnitOperationMarker[];
  inputMarkers: readonly ContextUnitInputMarker[];
  lifespanSpans: readonly ContextUnitLifespanSpan[];
  removalMarkers: readonly ContextUnitRemovalMarker[];
  usageOperationIds: ReadonlySet<string>;
  hiddenAgentIds: ReadonlySet<string>;
  hiddenRoles: ReadonlySet<ContextRole>;
  outsideBeforeCount: number;
  outsideAfterCount: number;
  terminals: readonly ProvenanceTerminal[];
}

/**
 * A second provenance layer for the Global occurrence corresponding to the
 * selection and for local occurrences that share it at the selected snapshot.
 *
 * The trace fields contain the complete union of every visible co-member's
 * lineage. Rendering may skip primitives that are already covered by the
 * primary red/pink trace, but the semantic trace itself remains intact.
 */
export interface ContextUnitGlobalCoMemberProvenanceTrace
  extends ContextUnitProvenanceTrace {
  /** Global occurrences responsible for this one-hop expansion. */
  sharedGlobalNodeKeys: ReadonlySet<string>;
  /** Visible local occurrences used as independent provenance roots. */
  coMemberStartNodeKeys: ReadonlySet<string>;
}

export interface ContextUnitHighlightTarget {
  agentId: string;
  stateId: string;
  unitId: string;
}

export interface ContextUnitActionHighlightTarget {
  agentId: string;
  unitId: string;
  startStateIndex: number;
  endStateIndex: number;
  deltaStatus?: string;
}

export type ContextUnitSelectionMode = "replace" | "toggle";

/** Lifespan lines also render carried occurrences outside the traversed roots. */
export function contextUnitRenderedTraceNodes(
  trace: Pick<ContextUnitProvenanceTrace, "nodeKeys" | "identityNodeKeys" | "lifespanSpans">,
) {
  const nodeKeys = new Set(trace.nodeKeys);
  const identityNodeKeys = new Set(trace.identityNodeKeys);
  for (const span of trace.lifespanSpans) {
    for (const point of span.points) {
      nodeKeys.add(point.nodeKey);
      if (span.identity === "self") identityNodeKeys.add(point.nodeKey);
    }
  }
  return { nodeKeys, identityNodeKeys };
}

const keySeparator = "\u001f";

export const contextUnitOccurrenceKey = (
  agentId: string,
  stateId: string,
  stableId: string,
) => [agentId, stateId, stableId].join(keySeparator);

export const contextUnitHighlightTargetKey = (
  target: ContextUnitHighlightTarget,
) => contextUnitOccurrenceKey(
  target.agentId,
  target.stateId,
  target.agentId === CONTEXT_UNIT_GLOBAL_OWNER
    ? stableProvenanceGlobalUnitId(target.unitId)
    : stableProvenanceLocalUnitId(target.unitId),
);

/**
 * Applies a click selection intent using occurrence identity rather than object
 * identity. A normal click replaces the selection (or clears the sole selected
 * occurrence); a modifier click toggles one occurrence in a multi-selection.
 */
export const updateContextUnitSelection = (
  current: readonly ContextUnitHighlightTarget[],
  target: ContextUnitHighlightTarget | null,
  mode: ContextUnitSelectionMode = "replace",
): readonly ContextUnitHighlightTarget[] => {
  if (!target) return [];

  const uniqueCurrent = new Map<string, ContextUnitHighlightTarget>();
  current.forEach((item) => {
    const key = contextUnitHighlightTargetKey(item);
    if (!uniqueCurrent.has(key)) uniqueCurrent.set(key, item);
  });
  const targetKey = contextUnitHighlightTargetKey(target);

  if (mode === "toggle") {
    if (uniqueCurrent.has(targetKey)) uniqueCurrent.delete(targetKey);
    else uniqueCurrent.set(targetKey, target);
    return [...uniqueCurrent.values()];
  }

  return uniqueCurrent.size === 1 && uniqueCurrent.has(targetKey)
    ? []
    : [target];
};

/** Hover is transient and replaces the rendered selection without mutating it. */
export const resolveContextUnitHighlightKeys = (
  selected: readonly ContextUnitHighlightTarget[],
  hoveredKey: string | null | undefined,
): readonly string[] => hoveredKey
  ? [hoveredKey]
  : [...new Set(selected.map(contextUnitHighlightTargetKey))];

export const contextUnitActionHighlightTargetKey = (
  graph: ContextUnitProvenanceGraph,
  target: ContextUnitActionHighlightTarget,
) => {
  const stableId = target.agentId === CONTEXT_UNIT_GLOBAL_OWNER
    ? stableProvenanceGlobalUnitId(target.unitId)
    : stableProvenanceLocalUnitId(target.unitId);
  const directOccurrences = graph.occurrencesByOwnerAndStableId.get(
    `${target.agentId}${keySeparator}${stableId}`,
  );
  const inferredOwner = stableId.match(/^(A\d+)U/)?.[1];
  const occurrences = directOccurrences ?? (
    inferredOwner
      ? graph.occurrencesByOwnerAndStableId.get(
          `${inferredOwner}${keySeparator}${stableId}`,
        )
      : undefined
  );
  if (!occurrences) return null;
  if (target.deltaStatus === "added") {
    const added = occurrences.find((occurrence) =>
      occurrence.stateIndex >= target.startStateIndex &&
      occurrence.stateIndex <= target.endStateIndex && !occurrence.unchanged
    );
    if (added) return added.key;
  }
  for (let index = occurrences.length - 1; index >= 0; index -= 1) {
    const occurrence = occurrences[index];
    if (
      occurrence.stateIndex >= target.startStateIndex &&
      occurrence.stateIndex <= target.endStateIndex
    ) return occurrence.key;
  }
  return null;
};

const visualRelation = (
  relation: ProvenanceLineageRelation,
  includeDerivations = true,
): ContextUnitProvenanceRelation =>
  relation === "delivered"
    ? "cross_agent"
    : !includeDerivations && relation === "derivation"
    ? "created_by"
    : relation;

const primaryVisualRelation = (
  relations: readonly ContextUnitProvenanceRelation[],
): ContextUnitProvenanceRelation => {
  if (relations.includes("cross_agent")) return "cross_agent";
  if (relations.includes("modified")) return "modified";
  if (relations.includes("derivation")) return "derivation";
  if (relations.includes("created_by")) return "created_by";
  return "continuity";
};

/** Attach Unit-mode coordinates to the shared semantic lineage index. */
export function buildContextUnitProvenanceGraph(
  data: ProvenanceDataset,
  rows: readonly ContextUnitProvenanceRowInput[],
): ContextUnitProvenanceGraph {
  const lineageIndex = getProvenanceLineageIndex(data);
  const nodesByKey = new Map<string, ContextUnitOccurrence>();
  const occurrencesByOwnerAndStableId = new Map<
    string,
    ContextUnitOccurrence[]
  >();
  const coreNodeIdByVisualKey = new Map<string, string>();
  const visualKeyByCoreNodeId = new Map<string, string>();
  const operationXById = new Map<string, number>();
  const operationCellById = new Map<string, ContextUnitOperationCellFrame>();
  const visibleStateIndices: number[] = [];
  const operationByBeforeStateId = new Map(
    data.operations.map((operation) => [operation.before_state_id, operation]),
  );

  rows.forEach((row) => {
    const agentId = row.isGlobal ? CONTEXT_UNIT_GLOBAL_OWNER : row.agentId;
    row.cells.forEach((cell) => {
      visibleStateIndices.push(cell.stateIndex);
      const operation = operationByBeforeStateId.get(cell.stateId);
      if (
        operation &&
        cell.stateX !== undefined &&
        cell.stateWidth !== undefined &&
        !operationXById.has(operation.operation_id)
      ) {
        operationXById.set(
          operation.operation_id,
          cell.stateX + cell.stateWidth / 2,
        );
      }
      if (
        operation &&
        (row.isGlobal
          ? !data.description.agents.some(agent => agent.agent_id === operation.actor_agent_id)
          : operation.actor_agent_id === row.agentId) &&
        cell.stateX !== undefined &&
        cell.stateWidth !== undefined &&
        row.rowY !== undefined &&
        row.rowHeight !== undefined
      ) {
        operationCellById.set(operation.operation_id, {
          operationId: operation.operation_id,
          agentId: row.agentId,
          x: cell.stateX,
          y: row.rowY,
          width: cell.stateWidth,
          height: row.rowHeight,
        });
      }
      cell.items.forEach((item) => {
        const key = contextUnitOccurrenceKey(agentId, cell.stateId, item.stableId);
        const occurrence: ContextUnitOccurrence = {
          ...item,
          key,
          agentId,
          stateId: cell.stateId,
          stateIndex: cell.stateIndex,
        };
        nodesByKey.set(key, occurrence);
        const ownerStableId = `${agentId}${keySeparator}${item.stableId}`;
        const occurrences = occurrencesByOwnerAndStableId.get(ownerStableId) ?? [];
        occurrences.push(occurrence);
        occurrencesByOwnerAndStableId.set(ownerStableId, occurrences);
        const coreNodeId = provenanceOccurrenceNodeId(
          row.isGlobal ? "global_unit" : "agent_unit",
          agentId,
          cell.stateId,
          item.stableId,
        );
        if (lineageIndex.nodesById.has(coreNodeId)) {
          coreNodeIdByVisualKey.set(key, coreNodeId);
          visualKeyByCoreNodeId.set(coreNodeId, key);
        }
      });
    });
  });
  occurrencesByOwnerAndStableId.forEach((occurrences) =>
    occurrences.sort((first, second) => first.stateIndex - second.stateIndex)
  );

  const edgesById = new Map<string, ContextUnitProvenanceEdge>();
  lineageIndex.edgesById.forEach((edge) => {
    if (edge.relation !== "continuity") return;
    const sourceKey = visualKeyByCoreNodeId.get(edge.sourceNodeId);
    const targetKey = visualKeyByCoreNodeId.get(edge.targetNodeId);
    if (!sourceKey || !targetKey) return;
    edgesById.set(edge.edgeId, {
      id: edge.edgeId,
      sourceKey,
      targetKey,
      relation: "continuity",
      operationId: edge.operationId,
      coreEdgeIds: [edge.edgeId],
      evidence: edge.evidence,
      sourceField: edge.sourceField,
    });
  });

  const edgesByPathId = new Map<string, ProvenanceLineageEdge[]>();
  lineageIndex.edgesById.forEach((edge) => {
    if (!edge.pathId || edge.relation === "continuity") return;
    const pathEdges = edgesByPathId.get(edge.pathId) ?? [];
    pathEdges.push(edge);
    edgesByPathId.set(edge.pathId, pathEdges);
  });
  edgesByPathId.forEach((pathEdges, pathId) => {
    const occurrenceSources = pathEdges.flatMap((edge) => {
      const node = lineageIndex.nodesById.get(edge.sourceNodeId);
      return node?.type === "agent_unit" || node?.type === "global_unit"
        ? [node]
        : [];
    });
    const occurrenceTargets = pathEdges.flatMap((edge) => {
      const node = lineageIndex.nodesById.get(edge.targetNodeId);
      return node?.type === "agent_unit" || node?.type === "global_unit"
        ? [node]
        : [];
    });
    const operationId = pathEdges.find((edge) => edge.operationId)?.operationId;
    const pathRelations = [
      ...new Set(pathEdges.map((edge) => visualRelation(edge.relation))),
    ];
    const relation = primaryVisualRelation(pathRelations);
    const inputUnitIds = pathEdges.flatMap((edge) => {
      const source = lineageIndex.nodesById.get(edge.sourceNodeId);
      const target = lineageIndex.nodesById.get(edge.targetNodeId);
      return [source, target].flatMap((node) =>
        node?.type === "input_unit" ? [node.unitId] : []
      );
    });
    const corePathEdgeIds = (sourceNodeId: string, targetNodeId: string) => {
      const queue: Array<{ nodeId: string; edgeIds: string[] }> = [{
        nodeId: sourceNodeId,
        edgeIds: [],
      }];
      const visited = new Set<string>();
      while (queue.length > 0) {
        const current = queue.shift()!;
        if (current.nodeId === targetNodeId) return current.edgeIds;
        if (visited.has(current.nodeId)) continue;
        visited.add(current.nodeId);
        pathEdges
          .filter((edge) => edge.sourceNodeId === current.nodeId)
          .forEach((edge) => queue.push({
            nodeId: edge.targetNodeId,
            edgeIds: [...current.edgeIds, edge.edgeId],
          }));
      }
      return [];
    };
    occurrenceSources.forEach((source) => {
      occurrenceTargets.forEach((target) => {
        const sourceKey = visualKeyByCoreNodeId.get(source.nodeId);
        const targetKey = visualKeyByCoreNodeId.get(target.nodeId);
        if (!sourceKey || !targetKey || sourceKey === targetKey) return;
        const id = `visual:${pathId}:${source.nodeId}:${target.nodeId}`;
        const projectedCoreEdgeIds = corePathEdgeIds(
          source.nodeId,
          target.nodeId,
        );
        if (projectedCoreEdgeIds.length === 0) return;
        edgesById.set(id, {
          id,
          sourceKey,
          targetKey,
          relation,
          operationId,
          inputUnitIds: [...new Set(inputUnitIds)],
          coreEdgeIds: projectedCoreEdgeIds,
          evidence: pathEdges.every((edge) => edge.evidence === "explicit")
            ? "explicit"
            : "inferred",
          sourceField: [...new Set(pathEdges.map((edge) => edge.sourceField))]
            .join(" + "),
        });
      });
    });
  });

  const forwardByNode = new Map<string, ContextUnitProvenanceEdge[]>();
  const backwardByNode = new Map<string, ContextUnitProvenanceEdge[]>();
  edgesById.forEach((edge) => {
    const forward = forwardByNode.get(edge.sourceKey) ?? [];
    forward.push(edge);
    forwardByNode.set(edge.sourceKey, forward);
    const backward = backwardByNode.get(edge.targetKey) ?? [];
    backward.push(edge);
    backwardByNode.set(edge.targetKey, backward);
  });
  const visibleStateIndexRange: readonly [number, number] | undefined =
    visibleStateIndices.length > 0
      ? [Math.min(...visibleStateIndices), Math.max(...visibleStateIndices)]
      : undefined;
  const operationResultTargetKeys = new Map<string, readonly string[]>();
  const agentIds = new Set(data.description.agents.map(agent => agent.agent_id));
  const statesById = new Map(data.states.map(state => [state.state_id, state]));
  data.operations.forEach(operation => {
    const isExternal = !agentIds.has(operation.actor_agent_id);
    if (!isExternal && operation.operation_type !== "message_send") return;
    const affectedAgentIds = new Set(operation.context_effects.map(effect => effect.target_agent_id));
    affectedAgentIds.add(operation.actor_agent_id);
    const createdIds = new Set(operation.output.created_unit_ids.map(stableProvenanceLocalUnitId));
    const targetKeys = new Set<string>();
    const after = statesById.get(operation.after_state_id);
    after?.agents.forEach(agent => {
      if (!affectedAgentIds.has(agent.agent_id)) return;
      const modifiedIds = new Set(agent.state_delta.modified_units.map(pair => stableProvenanceLocalUnitId(pair.current_unit_id)));
      agent.units.forEach(unit => {
        const id = stableProvenanceLocalUnitId(unit.unit_id);
        if (!createdIds.has(id) && !modifiedIds.has(id)) return;
        const key = contextUnitOccurrenceKey(agent.agent_id, operation.after_state_id, id);
        if (nodesByKey.has(key)) targetKeys.add(key);
      });
    });
    operationResultTargetKeys.set(operation.operation_id, [...targetKeys]);
  });
  return {
    nodesByKey,
    occurrencesByOwnerAndStableId,
    edgesById,
    forwardByNode,
    backwardByNode,
    lineageIndex,
    coreNodeIdByVisualKey,
    visualKeyByCoreNodeId,
    operationXById,
    operationCellById,
    operationResultTargetKeys,
    visibleStateIndexRange,
  };
}

const emptyTrace = (): ContextUnitProvenanceTrace => ({
  nodeKeys: new Set(),
  edgeIds: new Set(),
  identityNodeKeys: new Set(),
  identityEdgeIds: new Set(),
  operationMarkers: [],
  inputMarkers: [],
  lifespanSpans: [],
  removalMarkers: [],
  usageOperationIds: new Set(),
  hiddenAgentIds: new Set(),
  hiddenRoles: new Set(),
  outsideBeforeCount: 0,
  outsideAfterCount: 0,
  terminals: [],
});

const emptyGlobalCoMemberTrace = ():
  ContextUnitGlobalCoMemberProvenanceTrace => ({
    ...emptyTrace(),
    sharedGlobalNodeKeys: new Set(),
    coMemberStartNodeKeys: new Set(),
  });

const fallbackTrace = (
  graph: ContextUnitProvenanceGraph,
  startKey: string,
): ContextUnitProvenanceTrace => {
  const startNode = graph.nodesByKey.get(startKey);
  if (!startNode) return emptyTrace();
  const startsInGlobalPool = startNode.agentId === CONTEXT_UNIT_GLOBAL_OWNER;
  const nodeKeys = new Set<string>([startKey]);
  const edgeIds = new Set<string>();
  const queue = [startKey];
  while (queue.length > 0) {
    const nodeKey = queue.shift()!;
    const connected = [
      ...(graph.forwardByNode.get(nodeKey) ?? []),
      ...(graph.backwardByNode.get(nodeKey) ?? []),
    ];
    connected.forEach((edge) => {
      const adjacentKey = edge.sourceKey === nodeKey
        ? edge.targetKey
        : edge.sourceKey;
      const adjacent = graph.nodesByKey.get(adjacentKey);
      if (
        !adjacent ||
        (adjacent.agentId === CONTEXT_UNIT_GLOBAL_OWNER) !== startsInGlobalPool
      ) return;
      edgeIds.add(edge.id);
      if (nodeKeys.has(adjacentKey)) return;
      nodeKeys.add(adjacentKey);
      queue.push(adjacentKey);
    });
  }
  const identityNodeKeys = new Set<string>([startKey]);
  const identityEdgeIds = new Set<string>();
  const identityQueue = [startKey];
  while (identityQueue.length > 0) {
    const nodeKey = identityQueue.shift()!;
    const connected = [
      ...(graph.forwardByNode.get(nodeKey) ?? []),
      ...(graph.backwardByNode.get(nodeKey) ?? []),
    ];
    connected.forEach((edge) => {
      if (edge.relation !== "continuity") return;
      const adjacentKey = edge.sourceKey === nodeKey
        ? edge.targetKey
        : edge.sourceKey;
      identityEdgeIds.add(edge.id);
      if (identityNodeKeys.has(adjacentKey)) return;
      identityNodeKeys.add(adjacentKey);
      identityQueue.push(adjacentKey);
    });
  }
  return {
    ...emptyTrace(),
    nodeKeys,
    edgeIds,
    identityNodeKeys,
    identityEdgeIds,
  };
};

interface ContextUnitTraceProjectionOverride {
  trace: ProvenanceLineageTrace;
  identityCoreNodeIds: ReadonlySet<string>;
  identityLifespanIds: ReadonlySet<string>;
}

const traceContextUnitProvenanceInternal = (
  graph: ContextUnitProvenanceGraph,
  startKey: string | null | undefined,
  projectionOverride?: ContextUnitTraceProjectionOverride,
  expandAncestorBranches = true,
  includeDerivations = true,
  maxDerivationHops = DEFAULT_UNIT_PROVENANCE_MAX_DERIVATION_HOPS,
): ContextUnitProvenanceTrace => {
  if (!startKey) return emptyTrace();
  const startVisualNode = graph.nodesByKey.get(startKey);
  const lineageIndex = graph.lineageIndex;
  const startCoreNodeId = graph.coreNodeIdByVisualKey?.get(startKey);
  if (!startVisualNode || !lineageIndex || !startCoreNodeId) {
    return fallbackTrace(graph, startKey);
  }
  const startCoreNode = lineageIndex.nodesById.get(startCoreNodeId);
  if (
    !startCoreNode ||
    startCoreNode.type === "operation" ||
    startCoreNode.type === "input_unit"
  ) return emptyTrace();
  const trace = projectionOverride?.trace ??
    traceProvenanceLineage(lineageIndex, {
      start: startCoreNode.type === "agent_unit"
        ? {
            type: "agent_unit",
            agentId: startCoreNode.agentId,
            stateId: startCoreNode.stateId,
            unitId: startCoreNode.unitId,
          }
        : {
            type: "global_unit",
            stateId: startCoreNode.stateId,
            unitId: startCoreNode.unitId,
          },
      directions: ["upstream", "downstream"],
      expandAncestorBranches,
      includeDerivations,
      maxDerivationHops,
    });
  const tracedCoreNodeIds = new Set([
    ...trace.upstream.nodeIds,
    ...trace.downstream.nodeIds,
  ]);
  const tracedCoreEdgeIds = new Set([
    ...trace.upstream.edgeIds,
    ...trace.downstream.edgeIds,
  ]);
  const identityLifespanId = projectionOverride
    ? undefined
    : lineageIndex.lifespanIdByOccurrenceNodeId.get(startCoreNodeId);
  const identityLifespanIds = projectionOverride?.identityLifespanIds ??
    new Set(identityLifespanId ? [identityLifespanId] : []);
  const identityCoreNodeIds = projectionOverride?.identityCoreNodeIds ??
    new Set(
      identityLifespanId
        ? lineageIndex.lifespansById.get(identityLifespanId)
            ?.occurrenceNodeIds ?? [startCoreNodeId]
        : [startCoreNodeId],
    );
  const nodeKeys = new Set<string>();
  const identityNodeKeys = new Set<string>();
  const hiddenAgentIds = new Set<string>();
  const hiddenRoles = new Set<ContextRole>();
  const outsideBeforeStateIds = new Set<string>();
  const outsideAfterStateIds = new Set<string>();
  const [visibleStart, visibleEnd] = graph.visibleStateIndexRange ?? [
    Number.NEGATIVE_INFINITY,
    Number.POSITIVE_INFINITY,
  ];
  tracedCoreNodeIds.forEach((coreNodeId) => {
    const coreNode = lineageIndex.nodesById.get(coreNodeId);
    if (coreNode?.type !== "agent_unit" && coreNode?.type !== "global_unit") {
      return;
    }
    const visualKey = graph.visualKeyByCoreNodeId?.get(coreNodeId);
    if (visualKey) {
      nodeKeys.add(visualKey);
      if (identityCoreNodeIds.has(coreNodeId)) identityNodeKeys.add(visualKey);
    } else {
      hiddenAgentIds.add(coreNode.agentId);
      hiddenRoles.add(coreNode.role);
    }
    if (coreNode.stateIndex < visibleStart) {
      outsideBeforeStateIds.add(coreNode.stateId);
    }
    if (coreNode.stateIndex > visibleEnd) {
      outsideAfterStateIds.add(coreNode.stateId);
    }
  });
  const edgeIds = new Set<string>();
  const identityEdgeIds = new Set<string>();
  graph.edgesById.forEach((edge) => {
    const coreEdgeIds = edge.coreEdgeIds ?? [];
    if (
      coreEdgeIds.length > 0 &&
      coreEdgeIds.every((edgeId) => tracedCoreEdgeIds.has(edgeId))
    ) {
      edgeIds.add(edge.id);
      if (
        edge.relation === "continuity" &&
        identityNodeKeys.has(edge.sourceKey) &&
        identityNodeKeys.has(edge.targetKey)
      ) {
        identityEdgeIds.add(edge.id);
      }
    }
  });

  const identityBoundaryRelationsByOperationId = new Map<
    string,
    Set<ContextUnitProvenanceRelation>
  >();
  tracedCoreEdgeIds.forEach((edgeId) => {
    const edge = lineageIndex.edgesById.get(edgeId);
    if (
      !edge?.operationId ||
      edge.relation === "continuity" ||
      !identityCoreNodeIds.has(edge.sourceNodeId) &&
        !identityCoreNodeIds.has(edge.targetNodeId)
    ) {
      return;
    }
    const relations = identityBoundaryRelationsByOperationId.get(
      edge.operationId,
    ) ?? new Set<ContextUnitProvenanceRelation>();
    relations.add(visualRelation(edge.relation, includeDerivations));
    identityBoundaryRelationsByOperationId.set(edge.operationId, relations);
  });

  const operationMarkers: ContextUnitOperationMarker[] = [];
  tracedCoreNodeIds.forEach((coreNodeId) => {
    const node = lineageIndex.nodesById.get(coreNodeId);
    if (node?.type !== "operation") return;
    const selectedEdges = [
      ...(lineageIndex.incomingByNodeId.get(node.nodeId) ?? []),
      ...(lineageIndex.outgoingByNodeId.get(node.nodeId) ?? []),
    ].filter((edge) => tracedCoreEdgeIds.has(edge.edgeId));
    const adjacentVisualNodes = selectedEdges.flatMap((edge) => {
      const adjacentId = edge.sourceNodeId === node.nodeId
        ? edge.targetNodeId
        : edge.sourceNodeId;
      const key = graph.visualKeyByCoreNodeId?.get(adjacentId);
      const visual = key ? graph.nodesByKey.get(key) : undefined;
      return visual ? [visual] : [];
    });
    const incomingEdges = selectedEdges.filter(
      (edge) => edge.targetNodeId === node.nodeId,
    );
    const outgoingEdges = selectedEdges.filter(
      (edge) => edge.sourceNodeId === node.nodeId,
    );
    const isHiddenOccurrence = (nodeId: string) => {
      const adjacent = lineageIndex.nodesById.get(nodeId);
      return (
        adjacent?.type === "agent_unit" || adjacent?.type === "global_unit"
      ) && !graph.visualKeyByCoreNodeId?.has(nodeId);
    };
    const visibleOccurrenceKey = (nodeId: string) => {
      const adjacent = lineageIndex.nodesById.get(nodeId);
      if (
        adjacent?.type !== "agent_unit" && adjacent?.type !== "global_unit"
      ) return undefined;
      return graph.visualKeyByCoreNodeId?.get(nodeId);
    };
    const hasHiddenIncomingOccurrence = incomingEdges.some((edge) =>
      isHiddenOccurrence(edge.sourceNodeId)
    );
    const hasHiddenOutgoingOccurrence = outgoingEdges.some((edge) =>
      isHiddenOccurrence(edge.targetNodeId)
    );
    const truncatedNodeKeys = [
      ...(hasHiddenIncomingOccurrence
        ? outgoingEdges.flatMap((edge) => {
            const key = visibleOccurrenceKey(edge.targetNodeId);
            return key ? [key] : [];
          })
        : []),
      ...(hasHiddenOutgoingOccurrence
        ? incomingEdges.flatMap((edge) => {
            const key = visibleOccurrenceKey(edge.sourceNodeId);
            return key ? [key] : [];
          })
        : []),
    ];
    const y = adjacentVisualNodes.length > 0
      ? adjacentVisualNodes.reduce((sum, item) => sum + item.centerY, 0) /
        adjacentVisualNodes.length
      : startVisualNode.centerY;
    const relations = [
      ...new Set(selectedEdges.map((edge) => visualRelation(edge.relation, includeDerivations))),
    ];
    const relation = relations.length > 0
      ? primaryVisualRelation(relations)
      : "created_by";
    const operationCell = graph.operationCellById?.get(node.operationId);
    const identityBoundaryRelations = [
      ...(identityBoundaryRelationsByOperationId.get(node.operationId) ?? []),
    ];
    operationMarkers.push({
      operationId: node.operationId,
      x: operationCell
        ? operationCell.x + operationCell.width / 2
        : graph.operationXById?.get(node.operationId) ?? startVisualNode.x1 - 8,
      y: operationCell
        ? operationCell.y + operationCell.height / 2
        : y,
      relation,
      relations,
      isIdentityBoundary: identityBoundaryRelations.length > 0,
      identityBoundaryRelations,
      evidence: selectedEdges.every((edge) => edge.evidence === "explicit")
        ? "explicit"
        : "inferred",
      sourceField: [...new Set(selectedEdges.map((edge) => edge.sourceField))]
        .join(" + ") || "operation.output.created_unit_ids",
      adjacentNodeKeys: [...new Set(adjacentVisualNodes.map((item) => item.key))],
      truncatedNodeKeys: [...new Set(truncatedNodeKeys)],
    });
  });

  const inputMarkers: ContextUnitInputMarker[] = [];
  tracedCoreNodeIds.forEach((coreNodeId) => {
    const node = lineageIndex.nodesById.get(coreNodeId);
    if (node?.type !== "input_unit") return;
    const operationMarker = operationMarkers.find(
      (marker) => marker.operationId === node.operationId,
    );
    if (!operationMarker) return;
    inputMarkers.push({
      markerId: node.nodeId,
      operationId: node.operationId,
      unitId: node.unitId,
      x: operationMarker.x - 7 - inputMarkers.filter(
        (marker) => marker.operationId === node.operationId,
      ).length * 5,
      y: operationMarker.y,
    });
  });

  const lifespanSpans: ContextUnitLifespanSpan[] = Array.from(
    trace.lifespanIds,
  ).flatMap((lifespanId) => {
    const lifespan = lineageIndex.lifespansById.get(lifespanId);
    if (!lifespan) return [];
    const visibleOccurrences = lifespan.occurrenceNodeIds.flatMap((nodeId) => {
      const key = graph.visualKeyByCoreNodeId?.get(nodeId);
      const occurrence = key ? graph.nodesByKey.get(key) : undefined;
      return occurrence ? [occurrence] : [];
    });
    if (visibleOccurrences.length === 0) return [];
    const first = visibleOccurrences[0];
    const last = visibleOccurrences.at(-1)!;
    return [{
      lifespanId,
      identity: identityLifespanIds.has(lifespanId) ? "self" : "related",
      x1: first.x1,
      x2: last.x2,
      y: first.centerY,
      height: Math.max(2, first.visualHeight),
      occurrenceCount: visibleOccurrences.length,
      points: visibleOccurrences.map((occurrence) => ({
        nodeKey: occurrence.key,
        x: (occurrence.x1 + occurrence.x2) / 2,
        x1: occurrence.x1,
        x2: occurrence.x2,
        y: occurrence.centerY,
      })),
    }];
  });
  const terminals = [...trace.upstream.terminals, ...trace.downstream.terminals];
  const removalMarkers = terminals.flatMap((terminal, index) => {
    if (terminal.type !== "removed") return [];
    const key = graph.visualKeyByCoreNodeId?.get(terminal.nodeId);
    const occurrence = key ? graph.nodesByKey.get(key) : undefined;
    if (!occurrence) return [];
    return [{
      markerId: `removal:${terminal.nodeId}:${index}`,
      operationId: terminal.operationId,
      x: terminal.operationId
        ? graph.operationXById?.get(terminal.operationId) ?? occurrence.x2
        : occurrence.x2,
      y: occurrence.centerY,
      afterStateId: terminal.afterStateId,
    }];
  });
  return {
    nodeKeys,
    edgeIds,
    identityNodeKeys,
    identityEdgeIds,
    identityLifespanId,
    operationMarkers,
    inputMarkers,
    lifespanSpans,
    removalMarkers,
    usageOperationIds: new Set(trace.usages.map((usage) => usage.operationId)),
    hiddenAgentIds,
    hiddenRoles,
    outsideBeforeCount: outsideBeforeStateIds.size,
    outsideAfterCount: outsideAfterStateIds.size,
    terminals,
  };
};

export function traceContextUnitProvenance(
  graph: ContextUnitProvenanceGraph,
  startKey: string | null | undefined,
  includeDerivations = true,
  maxDerivationHops = DEFAULT_UNIT_PROVENANCE_MAX_DERIVATION_HOPS,
): ContextUnitProvenanceTrace {
  return traceContextUnitProvenanceInternal(
    graph,
    startKey,
    undefined,
    true,
    includeDerivations,
    maxDerivationHops,
  );
}

/**
 * Visible occurrence nodes that still need a direct operation-frame link.
 * Any projected unit-to-unit edge already explains its own endpoints, even
 * when it lives outside the actor row. Only genuinely unprojected created or
 * truncated branches need the extra operation-to-unit fallback.
 */
export const contextUnitOperationFallbackNodeKeys = (
  graph: ContextUnitProvenanceGraph,
  trace: ContextUnitProvenanceTrace,
  marker: ContextUnitOperationMarker,
) => {
  const resultTargets = graph.operationResultTargetKeys?.get(marker.operationId);
  if (resultTargets) {
    const visibleTrace = contextUnitRenderedTraceNodes(trace).nodeKeys;
    // Link only the recorded new/modified versions, never surviving context
    // or a nearest spatial neighbour. Preserve the existing version edges.
    return resultTargets.filter(key => visibleTrace.has(key));
  }
  const nodeKeysWithProjectedEdges = new Set<string>();
  trace.edgeIds.forEach((edgeId) => {
    const edge = graph.edgesById.get(edgeId);
    if (
      edge?.operationId !== marker.operationId ||
      edge.relation === "continuity"
    ) return;
    nodeKeysWithProjectedEdges.add(edge.sourceKey);
    nodeKeysWithProjectedEdges.add(edge.targetKey);
  });

  return [...new Set([
    ...marker.truncatedNodeKeys,
    ...marker.adjacentNodeKeys,
  ])].filter((nodeKey) => !nodeKeysWithProjectedEdges.has(nodeKey));
};

const contextUnitRemovalMarkerSignature = (
  marker: ContextUnitRemovalMarker,
) => `${marker.operationId ?? ""}\u001e${marker.x}\u001e${marker.y}\u001e${marker.afterStateId}`;

const mergeContextUnitOperationMarker = (
  first: ContextUnitOperationMarker,
  second: ContextUnitOperationMarker,
): ContextUnitOperationMarker => {
  const relations = [...new Set([...first.relations, ...second.relations])];
  return {
    ...first,
    relation: primaryVisualRelation(relations),
    relations,
    isIdentityBoundary: first.isIdentityBoundary || second.isIdentityBoundary,
    identityBoundaryRelations: [...new Set([
      ...first.identityBoundaryRelations,
      ...second.identityBoundaryRelations,
    ])],
    evidence:
      first.evidence === "explicit" && second.evidence === "explicit"
        ? "explicit"
        : "inferred",
    sourceField: [...new Set([
      ...first.sourceField.split(" + "),
      ...second.sourceField.split(" + "),
    ])].join(" + "),
    adjacentNodeKeys: [...new Set([
      ...first.adjacentNodeKeys,
      ...second.adjacentNodeKeys,
    ])],
    truncatedNodeKeys: [...new Set([
      ...first.truncatedNodeKeys,
      ...second.truncatedNodeKeys,
    ])],
  };
};

/**
 * Trace several selected occurrences as one semantic multi-root query. Shared
 * branches, operations, usages, and lifespans are projected only once.
 */
export function traceContextUnitProvenanceFromKeys(
  graph: ContextUnitProvenanceGraph,
  startKeys: readonly string[],
  expandAncestorBranches = true,
  includeDerivations = true,
  maxDerivationHops = DEFAULT_UNIT_PROVENANCE_MAX_DERIVATION_HOPS,
): ContextUnitProvenanceTrace {
  const visibleStartKeys = [...new Set(startKeys)].filter((key) =>
    graph.nodesByKey.has(key)
  );
  if (visibleStartKeys.length === 0) return emptyTrace();
  if (visibleStartKeys.length === 1) {
    return traceContextUnitProvenanceInternal(
      graph,
      visibleStartKeys[0],
      undefined,
      expandAncestorBranches,
      includeDerivations,
      maxDerivationHops,
    );
  }

  const lineageIndex = graph.lineageIndex;
  if (!lineageIndex) {
    // Legacy fixture fallback: retain the selected occurrences themselves.
    const traces = visibleStartKeys.map((key) => fallbackTrace(graph, key));
    return {
      ...emptyTrace(),
      nodeKeys: new Set(traces.flatMap((trace) => [...trace.nodeKeys])),
      edgeIds: new Set(traces.flatMap((trace) => [...trace.edgeIds])),
      identityNodeKeys: new Set(
        traces.flatMap((trace) => [...trace.identityNodeKeys]),
      ),
      identityEdgeIds: new Set(
        traces.flatMap((trace) => [...trace.identityEdgeIds]),
      ),
    };
  }

  const startCoreNodeIds = visibleStartKeys.flatMap((key) => {
    const coreNodeId = graph.coreNodeIdByVisualKey?.get(key);
    const node = coreNodeId ? lineageIndex.nodesById.get(coreNodeId) : undefined;
    return node?.type === "agent_unit" || node?.type === "global_unit"
      ? [coreNodeId!]
      : [];
  });
  if (startCoreNodeIds.length === 0) {
    return {
      ...emptyTrace(),
      nodeKeys: new Set(visibleStartKeys),
      identityNodeKeys: new Set(visibleStartKeys),
    };
  }

  const identityLifespanIds = new Set<string>();
  const identityCoreNodeIds = new Set<string>();
  startCoreNodeIds.forEach((coreNodeId) => {
    const lifespanId = lineageIndex.lifespanIdByOccurrenceNodeId.get(coreNodeId);
    if (!lifespanId) {
      identityCoreNodeIds.add(coreNodeId);
      return;
    }
    identityLifespanIds.add(lifespanId);
    const lifespan = lineageIndex.lifespansById.get(lifespanId);
    (lifespan?.occurrenceNodeIds ?? [coreNodeId]).forEach((nodeId) =>
      identityCoreNodeIds.add(nodeId)
    );
  });
  const semanticTrace = traceProvenanceLineageFromNodeIds(lineageIndex, {
    startNodeIds: startCoreNodeIds,
    directions: ["upstream", "downstream"],
    expandAncestorBranches,
    includeDerivations,
    maxDerivationHops,
  });
  return traceContextUnitProvenanceInternal(
    graph,
    visibleStartKeys[0],
    {
      trace: semanticTrace,
      identityCoreNodeIds,
      identityLifespanIds,
    },
    expandAncestorBranches,
    includeDerivations,
    maxDerivationHops,
  );
}

/**
 * Find a selected Global occurrence's members, or a local occurrence's
 * one-hop, same-snapshot Global co-members, and
 * merge their independent provenance traces into a secondary visual layer.
 * Membership expansion deliberately stops after this hop: a peer's own Global
 * memberships cannot pull unrelated units into the selection.
 *
 * Note: co-member lineage stays focused on identity-preserving propagation by
 * default (`includeDerivations = false`) unless explicitly enabled, so one-hop
 * Global membership does not compound with cross-identity derivations.
 */
export function traceContextUnitGlobalCoMemberProvenanceFromKeys(
  graph: ContextUnitProvenanceGraph,
  startKeys: readonly string[],
  includeDerivations = false,
  maxDerivationHops = DEFAULT_UNIT_PROVENANCE_MAX_DERIVATION_HOPS,
): ContextUnitGlobalCoMemberProvenanceTrace {
  const uniqueStartKeys = [...new Set(startKeys)];
  if (uniqueStartKeys.length === 0) return emptyGlobalCoMemberTrace();
  const lineageIndex = graph.lineageIndex;
  if (!lineageIndex) return emptyGlobalCoMemberTrace();
  const primaryCoreNodeIds = new Set(
    uniqueStartKeys.flatMap((startKey) => {
      const coreNodeId = graph.coreNodeIdByVisualKey?.get(startKey);
      return coreNodeId ? [coreNodeId] : [];
    }),
  );
  const localStartCoreNodeIds = new Set(
    [...primaryCoreNodeIds].filter((coreNodeId) =>
      lineageIndex.nodesById.get(coreNodeId)?.type === "agent_unit"
    ),
  );
  // A Global selection is already the exact membership anchor. Do not search
  // its temporal descendants for memberships from other snapshots.
  const sharedGlobalCoreNodeIds = new Set(
    [...primaryCoreNodeIds].filter((coreNodeId) =>
      lineageIndex.nodesById.get(coreNodeId)?.type === "global_unit"
    ),
  );
  lineageIndex.memberships.forEach((membership) => {
    if (localStartCoreNodeIds.has(membership.localNodeId)) {
      sharedGlobalCoreNodeIds.add(membership.globalNodeId);
    }
  });
  if (sharedGlobalCoreNodeIds.size === 0) return emptyGlobalCoMemberTrace();

  const sharedGlobalNodeKeys = new Set<string>();
  const visibleSharedGlobalCoreNodeIds = new Set<string>();
  sharedGlobalCoreNodeIds.forEach((coreNodeId) => {
    const visualKey = graph.visualKeyByCoreNodeId?.get(coreNodeId);
    if (!visualKey) return;
    sharedGlobalNodeKeys.add(visualKey);
    visibleSharedGlobalCoreNodeIds.add(coreNodeId);
  });

  const peerCoreNodeIds = new Set<string>();
  lineageIndex.memberships.forEach((membership) => {
    if (
      !sharedGlobalCoreNodeIds.has(membership.globalNodeId) ||
      primaryCoreNodeIds.has(membership.localNodeId)
    ) return;
    peerCoreNodeIds.add(membership.localNodeId);
  });

  const coMemberStartNodeKeys = new Set<string>();
  const visiblePeerCoreNodeIds = new Set<string>();
  const hiddenAgentIds = new Set<string>();
  const hiddenRoles = new Set<ContextRole>();
  peerCoreNodeIds.forEach((coreNodeId) => {
    const visualKey = graph.visualKeyByCoreNodeId?.get(coreNodeId);
    if (visualKey) {
      coMemberStartNodeKeys.add(visualKey);
      visiblePeerCoreNodeIds.add(coreNodeId);
      return;
    }
    const node = lineageIndex.nodesById.get(coreNodeId);
    if (node?.type === "agent_unit") {
      hiddenAgentIds.add(node.agentId);
      hiddenRoles.add(node.role);
    }
  });

  if (
    coMemberStartNodeKeys.size === 0 &&
    sharedGlobalNodeKeys.size === 0
  ) {
    return {
      ...emptyGlobalCoMemberTrace(),
      sharedGlobalNodeKeys,
      coMemberStartNodeKeys,
      hiddenAgentIds,
      hiddenRoles,
    };
  }

  const identityLifespanIds = new Set<string>();
  const identityCoreNodeIds = new Set<string>();
  const visibleIdentityRootCoreNodeIds = new Set([
    ...visiblePeerCoreNodeIds,
    ...visibleSharedGlobalCoreNodeIds,
  ]);
  visibleIdentityRootCoreNodeIds.forEach((coreNodeId) => {
    const lifespanId = lineageIndex.lifespanIdByOccurrenceNodeId.get(coreNodeId);
    if (!lifespanId) {
      identityCoreNodeIds.add(coreNodeId);
      return;
    }
    identityLifespanIds.add(lifespanId);
    const lifespan = lineageIndex.lifespansById.get(lifespanId);
    (lifespan?.occurrenceNodeIds ?? [coreNodeId]).forEach((nodeId) =>
      identityCoreNodeIds.add(nodeId)
    );
  });
  const semanticStartNodeIds = new Set([
    ...visiblePeerCoreNodeIds,
    ...visibleSharedGlobalCoreNodeIds,
  ]);
  const semanticTrace = traceProvenanceLineageFromNodeIds(lineageIndex, {
    startNodeIds: [...semanticStartNodeIds],
    directions: ["upstream", "downstream"],
    expandAncestorBranches: true,
    includeDerivations,
    maxDerivationHops,
  });
  const anchorKey = coMemberStartNodeKeys.values().next().value ??
    sharedGlobalNodeKeys.values().next().value;
  const traces = [traceContextUnitProvenanceInternal(
    graph,
    anchorKey,
    {
      trace: semanticTrace,
      identityCoreNodeIds,
      identityLifespanIds,
    },
    true,
    includeDerivations,
    maxDerivationHops,
  )];

  const nodeKeys = new Set<string>();
  const edgeIds = new Set<string>();
  const identityNodeKeys = new Set<string>();
  const identityEdgeIds = new Set<string>();
  const operationMarkersById = new Map<string, ContextUnitOperationMarker>();
  const inputMarkersById = new Map<string, ContextUnitInputMarker>();
  const lifespanSpansById = new Map<string, ContextUnitLifespanSpan>();
  const removalMarkersBySignature = new Map<
    string,
    ContextUnitRemovalMarker
  >();
  const usageOperationIds = new Set<string>();
  const terminalsBySignature = new Map<string, ProvenanceTerminal>();
  let outsideBeforeCount = 0;
  let outsideAfterCount = 0;

  traces.forEach((trace) => {
    trace.nodeKeys.forEach((nodeKey) => nodeKeys.add(nodeKey));
    trace.edgeIds.forEach((edgeId) => edgeIds.add(edgeId));
    trace.identityNodeKeys.forEach((nodeKey) => identityNodeKeys.add(nodeKey));
    trace.identityEdgeIds.forEach((edgeId) => identityEdgeIds.add(edgeId));
    trace.operationMarkers.forEach((marker) => {
      const existing = operationMarkersById.get(marker.operationId);
      operationMarkersById.set(
        marker.operationId,
        existing ? mergeContextUnitOperationMarker(existing, marker) : marker,
      );
    });
    trace.inputMarkers.forEach((marker) => {
      if (!inputMarkersById.has(marker.markerId)) {
        inputMarkersById.set(marker.markerId, marker);
      }
    });
    trace.lifespanSpans.forEach((span) => {
      const existing = lifespanSpansById.get(span.lifespanId);
      if (!existing || existing.identity === "related" && span.identity === "self") {
        lifespanSpansById.set(span.lifespanId, span);
      }
    });
    trace.removalMarkers.forEach((marker) =>
      removalMarkersBySignature.set(
        contextUnitRemovalMarkerSignature(marker),
        marker,
      )
    );
    trace.usageOperationIds.forEach((operationId) =>
      usageOperationIds.add(operationId)
    );
    trace.hiddenAgentIds.forEach((agentId) => hiddenAgentIds.add(agentId));
    trace.hiddenRoles.forEach((role) => hiddenRoles.add(role));
    outsideBeforeCount = Math.max(outsideBeforeCount, trace.outsideBeforeCount);
    outsideAfterCount = Math.max(outsideAfterCount, trace.outsideAfterCount);
    trace.terminals.forEach((terminal) =>
      terminalsBySignature.set(JSON.stringify(terminal), terminal)
    );
  });

  return {
    nodeKeys,
    edgeIds,
    identityNodeKeys,
    identityEdgeIds,
    operationMarkers: [...operationMarkersById.values()],
    inputMarkers: [...inputMarkersById.values()],
    lifespanSpans: [...lifespanSpansById.values()],
    removalMarkers: [...removalMarkersBySignature.values()],
    usageOperationIds,
    hiddenAgentIds,
    hiddenRoles,
    outsideBeforeCount,
    outsideAfterCount,
    terminals: [...terminalsBySignature.values()],
    sharedGlobalNodeKeys,
    coMemberStartNodeKeys,
  };
}

export function traceContextUnitGlobalCoMemberProvenance(
  graph: ContextUnitProvenanceGraph,
  startKey: string | null | undefined,
  includeDerivations = false,
  maxDerivationHops = DEFAULT_UNIT_PROVENANCE_MAX_DERIVATION_HOPS,
): ContextUnitGlobalCoMemberProvenanceTrace {
  return traceContextUnitGlobalCoMemberProvenanceFromKeys(
    graph,
    startKey ? [startKey] : [],
    includeDerivations,
    maxDerivationHops,
  );
}
