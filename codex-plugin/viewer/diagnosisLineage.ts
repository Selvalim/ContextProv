import { formatRoleLabels } from "./visualEncoding";
import dagre from "@dagrejs/dagre";
import {
  buildDiagnosticDatasetIndex,
} from "./diagnosisEvaluationProvenance";
import type {
  DiagnosticEvaluation,
  DiagnosticUnitMatch,
  DiagnosticUnitRef,
  OperationRef,
  ResolvedInformationPoolRef,
} from "./diagnosisEvaluationTypes";
import type {
  AgentId,
  LocalContextUnitId,
  OperationId,
} from "./diagnosisTypes";
import type {
  ContextRole,
  ProvenanceDataset,
  ProvenanceOperation,
  UnitOrigin,
} from "./provenanceTypes";
import {
  getProvenanceLineageIndex,
  PROVENANCE_GLOBAL_OWNER,
  resolveProvenanceTraceStart,
  stableProvenanceGlobalUnitId,
  stableProvenanceLocalUnitId,
  traceProvenanceLineage,
  type ProvenanceLineageEdge,
  type ProvenanceLineageIndex,
  type ProvenanceLineageNode,
  type ProvenanceOccurrenceNode,
  type ProvenanceTraceStart,
} from "./provenanceLineage";

export type ShouldNotHaveDiagnosticEvaluation = Extract<
  DiagnosticEvaluation,
  { concern: "should_not_have" }
>;

export type ShouldNotHaveOccurrence =
  ShouldNotHaveDiagnosticEvaluation["result"]["occurrences"][number];

/** A recorded matched unit to trace, independent of the rule's concern. */
export interface DiagnosticLineageTarget extends DiagnosticUnitMatch {
  relatedOperations: readonly OperationRef[];
}

export type DiagnosticLineageNodeType = "unit" | "operation" | "origin";

/** UI-ready node in one recorded unit's upstream provenance lineage. */
export interface DiagnosticLineageNode {
  nodeId: string;
  type: DiagnosticLineageNodeType;
  label: string;
  meta: string;
  detail: string;
  /** Exact recorded occurrence used for version-aware hover content. */
  stateId?: string;
  role?: ContextRole;
  unit?: DiagnosticUnitRef;
  operationId?: string;
  operationType?: ProvenanceOperation["operation_type"];
  agentId?: string;
  isOccurrence: boolean;
}

export type DiagnosticLineageLinkType =
  | "origin"
  | "global_membership"
  | "global_to_local"
  | "local_to_input"
  | "operation_input"
  | "operation_output"
  | "derivation"
  | "cross_agent"
  | "modified"
  | "related_operation";

/** Source-to-target relation reconstructed from a serialized provenance link. */
export interface DiagnosticLineageLink {
  linkId: string;
  sourceNodeId: string;
  targetNodeId: string;
  type: DiagnosticLineageLinkType;
  label: string;
  operationId?: string;
  evidence?: "explicit" | "inferred";
  sourceField?: string;
}

export interface PositionedDiagnosticLineageNode {
  node: DiagnosticLineageNode;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DiagnosticLineageNodeFrame {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Visual bounds inside a fixed layout slot; links terminate on these bounds. */
export function diagnosticLineageNodeFrame(
  position: PositionedDiagnosticLineageNode,
): DiagnosticLineageNodeFrame {
  if (position.node.type === "operation") {
    const size = Math.min(34, position.height * 0.82);
    return {
      x: position.x + (position.width - size) / 2,
      y: position.y + (position.height - size) / 2,
      width: size,
      height: size,
    };
  }
  if (position.node.unit?.type === "input_unit") {
    const width = position.width * 0.82;
    const height = Math.max(40, position.height * 0.9);
    return {
      x: position.x + (position.width - width) / 2,
      y: position.y + (position.height - height) / 2,
      width,
      height,
    };
  }
  return {
    x: position.x,
    y: position.y,
    width: position.width,
    height: position.height,
  };
}

export interface DiagnosticLineageGraphLayoutOptions {
  nodeWidth?: number;
  nodeHeight?: number;
  columnGap?: number;
  rowGap?: number;
  top?: number;
  side?: number;
  bottom?: number;
  minimumWidth?: number;
  minimumHeight?: number;
}

/** Shared left-to-right DAG layout, including reserved space for edge labels. */
export function layoutDiagnosticLineageGraph(
  nodes: readonly DiagnosticLineageNode[],
  links: readonly DiagnosticLineageLink[],
  targetNodeIds: readonly string[],
  options: DiagnosticLineageGraphLayoutOptions = {},
) {
  const { nodeWidth = 132, nodeHeight = 45, columnGap = 46, rowGap = 12,
    top = 31, side = 18, bottom = 20, minimumWidth = 640, minimumHeight = 176 } = options;
  const graph = new dagre.graphlib.Graph({ multigraph: true });
  graph.setGraph({ rankdir: 'LR', ranker: 'network-simplex',
    nodesep: Math.max(22, rowGap), edgesep: 16, ranksep: Math.max(34, columnGap) });
  const nodeIds = new Set(nodes.map(node => node.nodeId));
  // Stable insertion order keeps unrelated hover/selection changes from shifting the graph.
  [...nodes].sort((a, b) => a.nodeId.localeCompare(b.nodeId)).forEach(node => {
    const frame = diagnosticLineageNodeFrame({ node, x: 0, y: 0, width: nodeWidth, height: nodeHeight });
    graph.setNode(node.nodeId, { width: frame.width, height: frame.height });
  });
  const validLinks = links.filter(link => nodeIds.has(link.sourceNodeId) && nodeIds.has(link.targetNodeId));
  [...validLinks].sort((a, b) => a.linkId.localeCompare(b.linkId)).forEach(link => {
    const label = [link.operationId, link.label].filter(Boolean).join(' · ');
    graph.setEdge(link.sourceNodeId, link.targetNodeId, {
      width: Math.min(24, label.length) * 5.5, height: 17, labelpos: 'c',
      weight: link.type === 'related_operation' ? 1 : 2,
    }, link.linkId);
  });
  if (nodes.length) dagre.layout(graph);
  const bounds = graph.graph();
  const graphWidth = Math.max(minimumWidth, (bounds.width ?? 0) + side * 2);
  const graphHeight = Math.max(minimumHeight, (bounds.height ?? 0) + top + bottom);
  const offsetX = side;
  const offsetY = top + (graphHeight - top - bottom - (bounds.height ?? 0)) / 2;
  const positions = new Map<string, PositionedDiagnosticLineageNode>();
  nodes.forEach(node => {
    const placed = graph.node(node.nodeId);
    positions.set(node.nodeId, { node, x: placed.x + offsetX - nodeWidth / 2,
      y: placed.y + offsetY - nodeHeight / 2, width: nodeWidth, height: nodeHeight });
  });
  const edgeRoutes = new Map<string, { path: string; labelX: number; labelY: number; points: { x: number; y: number }[] }>();
  validLinks.forEach(link => {
    const edge = graph.edge({ v: link.sourceNodeId, w: link.targetNodeId, name: link.linkId });
    const points = edge.points.map((point: { x: number; y: number }) => ({ x: point.x + offsetX, y: point.y + offsetY }));
    // Dagre intersects rectangular bounds; operation glyphs are circles.
    const circleEndpoint = (nodeId: string, index: number, neighbour: number) => {
      const position = positions.get(nodeId)!;
      if (position.node.type !== 'operation') return;
      const frame = diagnosticLineageNodeFrame(position);
      const cx = frame.x + frame.width / 2, cy = frame.y + frame.height / 2;
      const dx = points[neighbour].x - cx, dy = points[neighbour].y - cy;
      const length = Math.hypot(dx, dy) || 1;
      points[index] = { x: cx + dx / length * frame.width / 2, y: cy + dy / length * frame.height / 2 };
    };
    circleEndpoint(link.sourceNodeId, 0, 1);
    circleEndpoint(link.targetNodeId, points.length - 1, points.length - 2);
    edgeRoutes.set(link.linkId, { points, path: roundedDiagnosticPath(points),
      labelX: edge.x + offsetX, labelY: edge.y + offsetY });
  });
  return { positions, edgeRoutes, graphWidth, graphHeight };
}

/** Round only near bends, preserving the router's clearance around other nodes. */
function roundedDiagnosticPath(points: readonly { x: number; y: number }[]) {
  if (!points.length) return '';
  let path = `M${points[0].x},${points[0].y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const previous = points[i - 1], point = points[i], next = points[i + 1];
    const before = Math.hypot(point.x - previous.x, point.y - previous.y);
    const after = Math.hypot(next.x - point.x, next.y - point.y);
    const radius = Math.min(8, before / 2, after / 2);
    if (!radius) continue;
    const x1 = point.x + (previous.x - point.x) * radius / before;
    const y1 = point.y + (previous.y - point.y) * radius / before;
    const x2 = point.x + (next.x - point.x) * radius / after;
    const y2 = point.y + (next.y - point.y) * radius / after;
    path += ` L${x1},${y1} Q${point.x},${point.y} ${x2},${y2}`;
  }
  const last = points[points.length - 1];
  return `${path} L${last.x},${last.y}`;
}

/**
 * Complete view model for one recorded unit. `unresolvedReferences`
 * makes partial construction explicit instead of silently dropping broken links.
 */
export interface DiagnosticUnitLineage {
  occurrenceIndex: number;
  occurrence: DiagnosticLineageTarget;
  occurrenceNodeId: string;
  nodes: readonly DiagnosticLineageNode[];
  links: readonly DiagnosticLineageLink[];
  rootNodeIds: readonly string[];
  unresolvedReferences: readonly string[];
  truncated: boolean;
}

export type ShouldNotHaveLineage = DiagnosticUnitLineage;

/** Forbidden-unit lineages grouped by the agent information pool they diagnose. */
export interface ShouldNotHaveAgentLineageGroup {
  agentId: string;
  lineages: readonly ShouldNotHaveLineage[];
}

/** One deduplicated operation used by any forbidden-unit provenance path. */
export interface ShouldNotHaveOperationSequenceItem {
  operation: ProvenanceOperation;
  occurrenceIndices: readonly number[];
  /** False if any lineage uses this operation beyond merely observing a unit. */
  observationOnly: boolean;
  /** Keep these terminal checkpoints visible when intermediate observations fold. */
  lastObservedOccurrenceIndices: readonly number[];
  /** Agent units that directly feed this operation, optionally through an input unit. */
  agentUnitsBefore: readonly ShouldNotHaveSequenceAgentUnit[];
  /** Forbidden units introduced into context immediately after this operation. */
  forbiddenUnitsAfter: readonly ShouldNotHaveSequenceUnit[];
}

/** One real agent unit connected to an operation on a lineage path. */
export interface ShouldNotHaveSequenceAgentUnit {
  nodeId: string;
  unit: Extract<DiagnosticUnitRef, { type: "agent_unit" }>;
  label: string;
  detail: string;
  role?: ContextRole;
  /** Operations that explicitly created this agent unit on the lineage path. */
  producerOperationIds: readonly OperationId[];
  /** Optional materialized operation-input projection between the unit and operation. */
  inputUnit?: {
    nodeId: string;
    unit: Extract<DiagnosticUnitRef, { type: "input_unit" }>;
    label: string;
    detail: string;
    role?: ContextRole;
  };
  occurrenceIndices: readonly number[];
}

/** One forbidden occurrence positioned after its causal operation. */
export interface ShouldNotHaveSequenceUnit {
  occurrenceIndex: number;
  unit: DiagnosticUnitRef;
  role?: ContextRole;
  observedAt: readonly ResolvedInformationPoolRef[];
  explanation: string;
}

export interface DiagnosticLineageBuildOptions {
  maxDepth?: number;
  maxNodes?: number;
  maxOperationInputs?: number;
}

/**
 * Partition rule-level occurrences into concrete agent information-pool views.
 * Global units use the agent pools or operation inputs where they were observed;
 * a purely global occurrence falls back to a dedicated GLOBAL pool card.
 */
export function groupShouldNotHaveLineagesByAgent(
  data: ProvenanceDataset,
  lineages: readonly ShouldNotHaveLineage[],
): ShouldNotHaveAgentLineageGroup[] {
  const operationById = new Map(
    data.operations.map((operation) => [operation.operation_id, operation]),
  );
  const groups = new Map<string, ShouldNotHaveLineage[]>();

  lineages.forEach((lineage) => {
    const agentIds = new Set<string>();
    if (lineage.occurrence.unit.type === "agent_unit") {
      agentIds.add(lineage.occurrence.unit.agentId);
    } else if (lineage.occurrence.unit.type === "input_unit") {
      const operation = operationById.get(lineage.occurrence.unit.operationId);
      if (operation) agentIds.add(operation.actor_agent_id);
    }
    lineage.occurrence.observedAt.forEach((pool) => {
      if (pool.type !== "global_information_pool") {
        agentIds.add(pool.agentId);
      }
    });
    if (agentIds.size === 0) {
      lineage.occurrence.relatedOperations.forEach(({ agentId }) =>
        agentIds.add(agentId)
      );
    }
    if (agentIds.size === 0) agentIds.add("GLOBAL");

    agentIds.forEach((agentId) => {
      const group = groups.get(agentId) ?? [];
      group.push(lineage);
      groups.set(agentId, group);
    });
  });

  const agentOrder = new Map(
    data.description.agents.map((agent, index) => [agent.agent_id, index]),
  );
  return Array.from(groups, ([agentId, groupedLineages]) => ({
    agentId,
    lineages: groupedLineages,
  })).sort(
    (first, second) =>
      (agentOrder.get(first.agentId) ?? Number.MAX_SAFE_INTEGER) -
        (agentOrder.get(second.agentId) ?? Number.MAX_SAFE_INTEGER) ||
      first.agentId.localeCompare(second.agentId),
  );
}

const DEFAULT_BUILD_OPTIONS = {
  maxDepth: 9,
  maxNodes: 84,
  maxOperationInputs: 10,
} as const;

const stableLocalId = (id: string) => id.replace(/^S\d+(?=A\d+U)/, "");
const stableGlobalId = (id: string) => id.replace(/^S\d+(?=GU)/, "");

const unitNodeId = (unit: DiagnosticUnitRef) => {
  switch (unit.type) {
    case "global_unit":
      return `unit:global:${stableGlobalId(unit.unitId)}`;
    case "agent_unit":
      return `unit:agent:${unit.agentId}:${stableLocalId(unit.unitId)}`;
    case "input_unit":
      return `unit:input:${unit.operationId}:${unit.unitId}`;
  }
};

const operationNodeId = (operationId: string) => `operation:${operationId}`;

const compactText = (value: string | undefined, fallback: string, limit = 240) => {
  const normalized = value?.replace(/\s+/g, " ").trim() || fallback;
  return normalized.length > limit
    ? `${normalized.slice(0, limit - 1).trimEnd()}…`
    : normalized;
};

const operationTypeLabel = (type: string) =>
  type
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");

const createOperationNode = (
  operation: ProvenanceOperation,
): DiagnosticLineageNode => ({
  nodeId: operationNodeId(operation.operation_id),
  type: "operation",
  label: operation.operation_id,
  meta: formatRoleLabels(`${operation.actor_agent_id} · ${operationTypeLabel(operation.operation_type)}`),
  detail: compactText(
    operation.output.summary || operation.input.summary,
    operation.operation_type,
  ),
  operationId: operation.operation_id,
  operationType: operation.operation_type,
  agentId: operation.actor_agent_id,
  isOccurrence: false,
});

const createOriginNode = (
  origin: UnitOrigin | undefined,
  fallbackId: string,
): DiagnosticLineageNode => {
  const sourceType = origin?.source_type || "source";
  const rawRef = origin?.raw_ref || fallbackId;
  return {
    nodeId: `origin:${sourceType}:${origin?.source_agent_id ?? ""}:${rawRef}`,
    type: "origin",
    label: sourceType,
    meta: origin?.source_agent_id
      ? `${origin.source_agent_id} · raw source`
      : "raw source",
    detail: rawRef,
    agentId: origin?.source_agent_id ?? undefined,
    isOccurrence: false,
  };
};

const createUnresolvedUnitNode = (
  data: ProvenanceDataset,
  target: DiagnosticLineageTarget,
): DiagnosticLineageNode => {
  const dataset = buildDiagnosticDatasetIndex(data);
  const unit = target.unit;
  if (unit.type === "agent_unit") {
    const value = dataset.allLocalUnits.get(
      `${unit.agentId}:${stableLocalId(unit.unitId)}`,
    );
    return {
      nodeId: unitNodeId(unit),
      type: "unit",
      unit,
      label: stableLocalId(unit.unitId),
      meta: formatRoleLabels(`${unit.agentId} · ${value?.role ?? "agent unit"}`),
      detail: compactText(value?.content || value?.summary, unit.unitId),
      role: value?.role,
      agentId: unit.agentId,
      isOccurrence: true,
    };
  }
  if (unit.type === "global_unit") {
    const value = dataset.allGlobalUnits.get(stableGlobalId(unit.unitId));
    return {
      nodeId: unitNodeId(unit),
      type: "unit",
      unit,
      label: stableGlobalId(unit.unitId),
      meta: formatRoleLabels(`Global · ${value?.role ?? "unit"}`),
      detail: compactText(value?.summary, unit.unitId),
      role: value?.role,
      isOccurrence: true,
    };
  }
  const value = dataset.inputUnits.get(unit.operationId)?.get(unit.unitId);
  const operation = dataset.operations.get(unit.operationId);
  return {
    nodeId: unitNodeId(unit),
    type: "unit",
    unit,
    label: unit.unitId,
    meta: formatRoleLabels(`${unit.operationId} input · ${value?.role ?? "unit"}`),
    detail: compactText(value?.content || value?.summary, unit.unitId),
    role: value?.role,
    operationId: unit.operationId,
    agentId: operation?.actor_agent_id,
    isOccurrence: true,
  };
};

const poolLabel = (pool: ResolvedInformationPoolRef) => {
  switch (pool.type) {
    case "global_information_pool":
      return `Global at ${pool.operationId}`;
    case "agent_information_pool":
      return `${pool.agentId} at ${pool.operationId}`;
    case "operation_input":
      return `${pool.operationId} input`;
  }
};

/** Compact human-readable label used by the occurrence picker and tooltips. */
export const diagnosticObservedPoolLabel = poolLabel;

/** Build one independently inspectable upstream graph for every forbidden unit. */
export function buildShouldNotHaveLineages(
  data: ProvenanceDataset,
  evaluation: ShouldNotHaveDiagnosticEvaluation,
  options: DiagnosticLineageBuildOptions = {},
): ShouldNotHaveLineage[] {
  return buildDiagnosticUnitLineages(data, evaluation.result.occurrences, options);
}

const diagnosticTraceStart = (
  data: ProvenanceDataset,
  index: ProvenanceLineageIndex,
  target: DiagnosticLineageTarget,
): ProvenanceTraceStart | undefined => {
  if (target.unit.type === "input_unit") {
    return {
      type: "input_unit",
      operationId: target.unit.operationId,
      unitId: target.unit.unitId,
    };
  }
  const operationById = new Map(
    data.operations.map((operation) => [operation.operation_id, operation]),
  );
  const candidates: ProvenanceTraceStart[] = [];
  target.observedAt.forEach((pool) => {
    const stateId = pool.type === "operation_input"
      ? operationById.get(pool.operationId)?.before_state_id
      : pool.stateId;
    if (!stateId) return;
    if (target.unit.type === "agent_unit") {
      if (
        pool.type === "agent_information_pool" &&
        pool.agentId !== target.unit.agentId
      ) return;
      candidates.push({
        type: "agent_unit" as const,
        agentId: target.unit.agentId,
        stateId,
        unitId: target.unit.unitId,
      });
      return;
    }
    candidates.push({
      type: "global_unit" as const,
      stateId,
      unitId: target.unit.unitId,
    });
  });
  const resolvedCandidates = candidates.filter((candidate) =>
    resolveProvenanceTraceStart(index, candidate)
  );
  resolvedCandidates.sort((first, second) => {
    const firstNodeId = resolveProvenanceTraceStart(index, first);
    const secondNodeId = resolveProvenanceTraceStart(index, second);
    const firstNode = firstNodeId ? index.nodesById.get(firstNodeId) : undefined;
    const secondNode = secondNodeId ? index.nodesById.get(secondNodeId) : undefined;
    const firstIndex = firstNode && "stateIndex" in firstNode
      ? firstNode.stateIndex
      : Number.MAX_SAFE_INTEGER;
    const secondIndex = secondNode && "stateIndex" in secondNode
      ? secondNode.stateIndex
      : Number.MAX_SAFE_INTEGER;
    return firstIndex - secondIndex;
  });
  if (resolvedCandidates[0]) return resolvedCandidates[0];

  const stableId = target.unit.type === "agent_unit"
    ? stableProvenanceLocalUnitId(target.unit.unitId)
    : stableProvenanceGlobalUnitId(target.unit.unitId);
  const fallback = Array.from(index.nodesById.values())
    .filter((node): node is ProvenanceOccurrenceNode =>
      (node.type === "agent_unit" || node.type === "global_unit") &&
      node.type === target.unit.type &&
      node.stableUnitId === stableId &&
      (node.type !== "agent_unit" ||
        target.unit.type !== "agent_unit" ||
        node.agentId === target.unit.agentId)
    )
    .sort((first, second) => first.stateIndex - second.stateIndex)[0];
  if (!fallback) return undefined;
  return fallback.type === "agent_unit"
    ? {
        type: "agent_unit",
        agentId: fallback.agentId,
        stateId: fallback.stateId,
        unitId: fallback.unitId,
      }
    : {
        type: "global_unit",
        stateId: fallback.stateId,
        unitId: fallback.unitId,
      };
};

const diagnosticLinkTypeForSharedEdge = (
  edge: ProvenanceLineageEdge,
  index: ProvenanceLineageIndex,
): DiagnosticLineageLinkType => {
  if (edge.relation === "created_by") return "operation_output";
  if (edge.relation === "delivered") return "cross_agent";
  if (edge.relation === "modified") return "modified";
  if (edge.relation === "derivation") {
    const source = index.nodesById.get(edge.sourceNodeId);
    const target = index.nodesById.get(edge.targetNodeId);
    if (target?.type === "input_unit") return "local_to_input";
    if (target?.type === "operation" || source?.type === "input_unit") {
      return "operation_input";
    }
    return "derivation";
  }
  return "derivation";
};

const diagnosticLinkLabelForSharedEdge = (edge: ProvenanceLineageEdge) => {
  switch (edge.relation) {
    case "continuity":
      return "continued";
    case "modified":
      return "modified";
    case "delivered":
      return "delivered";
    case "derivation":
      return "derived";
    case "created_by":
      return "created";
  }
};

/**
 * Adapt the shared occurrence-aware resolver to the compact upstream graphs
 * used throughout Diagnosis View. Pure continuity is collapsed into lifespan
 * nodes so a long-lived unit does not consume the diagnosis node budget.
 */
export function buildDiagnosticUnitLineages(
  data: ProvenanceDataset,
  targets: readonly DiagnosticLineageTarget[],
  options: DiagnosticLineageBuildOptions = {},
): DiagnosticUnitLineage[] {
  const index = getProvenanceLineageIndex(data);
  const limits = { ...DEFAULT_BUILD_OPTIONS, ...options };

  return targets.map((occurrence, occurrenceIndex) => {
    const start = diagnosticTraceStart(data, index, occurrence);
    if (!start) {
      const fallbackNode = createUnresolvedUnitNode(data, occurrence);
      return {
        occurrenceIndex,
        occurrence,
        occurrenceNodeId: fallbackNode.nodeId,
        nodes: [fallbackNode],
        links: [],
        rootNodeIds: [fallbackNode.nodeId],
        unresolvedReferences: [
          `Unable to resolve an exact snapshot occurrence for ${occurrence.unit.unitId}`,
        ],
        truncated: false,
      };
    }
    const trace = traceProvenanceLineage(index, {
      start,
      directions: ["upstream"],
      maxDepth: limits.maxDepth * 3,
      maxNodes: limits.maxNodes * 24,
    });
    const nodes = new Map<string, DiagnosticLineageNode>();
    const links = new Map<string, DiagnosticLineageLink>();
    const unresolved = new Set<string>();
    let truncated = trace.upstream.truncated;

    const visualNodeId = (coreNodeId: string) => {
      const node = index.nodesById.get(coreNodeId);
      if (!node) return coreNodeId;
      if (node.type === "operation") return operationNodeId(node.operationId);
      if (node.type === "input_unit") {
        return unitNodeId({
          type: "input_unit",
          operationId: node.operationId as OperationId,
          unitId: node.unitId,
        });
      }
      const lifespanId = index.lifespanIdByOccurrenceNodeId.get(coreNodeId);
      return lifespanId ? `unit:${lifespanId}` : coreNodeId;
    };

    const addNode = (node: DiagnosticLineageNode) => {
      if (nodes.has(node.nodeId)) {
        if (node.isOccurrence) {
          nodes.set(node.nodeId, { ...nodes.get(node.nodeId)!, isOccurrence: true });
        }
        return true;
      }
      if (nodes.size >= limits.maxNodes) {
        truncated = true;
        return false;
      }
      nodes.set(node.nodeId, node);
      return true;
    };

    const createSharedNode = (
      coreNode: ProvenanceLineageNode,
    ): DiagnosticLineageNode => {
      if (coreNode.type === "operation") return createOperationNode(coreNode.operation);
      if (coreNode.type === "input_unit") {
        return {
          nodeId: visualNodeId(coreNode.nodeId),
          type: "unit",
          unit: {
            type: "input_unit",
            operationId: coreNode.operationId as OperationId,
            unitId: coreNode.unitId,
          },
          label: coreNode.unitId,
          meta: formatRoleLabels(`${coreNode.operationId} input · ${coreNode.role}`),
          detail: compactText(
            coreNode.unit.content || coreNode.unit.summary,
            coreNode.unitId,
          ),
          role: coreNode.role,
          operationId: coreNode.operationId,
          agentId: coreNode.agentId,
          isOccurrence: coreNode.nodeId === trace.startNodeId,
        };
      }
      const lifespanId = index.lifespanIdByOccurrenceNodeId.get(coreNode.nodeId);
      const lifespan = lifespanId ? index.lifespansById.get(lifespanId) : undefined;
      const diagnosticUnit: DiagnosticUnitRef = coreNode.type === "agent_unit"
        ? {
            type: "agent_unit",
            agentId: coreNode.agentId as AgentId,
            unitId: coreNode.stableUnitId as LocalContextUnitId,
          }
        : {
            type: "global_unit",
            unitId: coreNode.stableUnitId,
          };
      const stateLabel = lifespan && lifespan.startStateId !== lifespan.endStateId
        ? `${lifespan.startStateId}–${lifespan.endStateId}`
        : coreNode.stateId;
      const isOccurrence = lifespan?.occurrenceNodeIds.includes(
        trace.startNodeId ?? "",
      ) ?? coreNode.nodeId === trace.startNodeId;
      return {
        nodeId: visualNodeId(coreNode.nodeId),
        type: "unit",
        unit: diagnosticUnit,
        label: coreNode.stableUnitId,
        meta: `${coreNode.agentId} · ${formatRoleLabels(coreNode.role)} · ${stateLabel}${
          isOccurrence
            ? ` · observed ${start.type === "input_unit" ? coreNode.stateId : start.stateId}`
            : ""
        }`,
        detail: compactText(
          coreNode.type === "agent_unit"
            ? coreNode.unit.content || coreNode.unit.summary
            : coreNode.unit.summary,
          coreNode.unitId,
        ),
        role: coreNode.role,
        agentId: coreNode.agentId,
        stateId: coreNode.stateId,
        isOccurrence,
      };
    };

    trace.upstream.nodeIds.forEach((coreNodeId) => {
      const coreNode = index.nodesById.get(coreNodeId);
      if (coreNode) addNode(createSharedNode(coreNode));
    });

    trace.upstream.edgeIds.forEach((edgeId) => {
      const edge = index.edgesById.get(edgeId);
      if (!edge || edge.relation === "continuity") return;
      const sourceNodeId = visualNodeId(edge.sourceNodeId);
      const targetNodeId = visualNodeId(edge.targetNodeId);
      if (sourceNodeId === targetNodeId) return;
      const linkId = `${sourceNodeId}->${targetNodeId}:${edge.relation}:${edge.pathId ?? ""}`;
      if (!nodes.has(sourceNodeId) || !nodes.has(targetNodeId) || links.has(linkId)) {
        return;
      }
      links.set(linkId, {
        linkId,
        sourceNodeId,
        targetNodeId,
        type: diagnosticLinkTypeForSharedEdge(edge, index),
        label: diagnosticLinkLabelForSharedEdge(edge),
        operationId: edge.operationId,
        evidence: edge.evidence,
        sourceField: edge.sourceField,
      });
    });

    trace.upstream.terminals.forEach((terminal) => {
      if (terminal.type === "unresolved") {
        unresolved.add(terminal.reason);
        return;
      }
      if (terminal.type !== "initial_origin") return;
      const targetNodeId = visualNodeId(terminal.nodeId);
      const originNode = createOriginNode(terminal.origin, terminal.nodeId);
      if (!nodes.has(targetNodeId) || !addNode(originNode)) return;
      const linkId = `${originNode.nodeId}->${targetNodeId}:origin`;
      links.set(linkId, {
        linkId,
        sourceNodeId: originNode.nodeId,
        targetNodeId,
        type: "origin",
        label: "origin",
        evidence: "explicit",
        sourceField: "unit.origin",
      });
    });

    if (trace.startNodeId) {
      index.memberships
        .filter((membership) => membership.globalNodeId === trace.startNodeId)
        .forEach((membership) => {
          const localNode = index.nodesById.get(membership.localNodeId);
          if (!localNode || localNode.type !== "agent_unit") return;
          const localDiagnosticNode = createSharedNode(localNode);
          if (!addNode(localDiagnosticNode)) return;
          const globalNodeId = visualNodeId(membership.globalNodeId);
          if (!nodes.has(globalNodeId)) return;
          const linkId = `${localDiagnosticNode.nodeId}->${globalNodeId}:global_membership`;
          links.set(linkId, {
            linkId,
            sourceNodeId: localDiagnosticNode.nodeId,
            targetNodeId: globalNodeId,
            type: "global_membership",
            label: membership.mappingType || "member",
            evidence: "explicit",
            sourceField: membership.sourceField,
          });
        });
    }

    // A selected operation-input unit may be assembled from local units even
    // when no output derivation consumes it. Keep this as an auxiliary usage
    // edge in Diagnosis without promoting it to canonical lineage.
    if (start.type === "input_unit" && trace.startNodeId) {
      (index.usagesByInputNodeId.get(trace.startNodeId) ?? []).forEach((usage) => {
        const sourceNode = index.nodesById.get(usage.sourceNodeId);
        if (!sourceNode || sourceNode.type !== "agent_unit") return;
        const sourceDiagnosticNode = createSharedNode(sourceNode);
        if (!addNode(sourceDiagnosticNode)) return;
        const inputNodeId = visualNodeId(trace.startNodeId!);
        if (!nodes.has(inputNodeId)) return;
        const linkId = `${sourceDiagnosticNode.nodeId}->${inputNodeId}:usage:${usage.usageId}`;
        links.set(linkId, {
          linkId,
          sourceNodeId: sourceDiagnosticNode.nodeId,
          targetNodeId: inputNodeId,
          type: "local_to_input",
          label: usage.assemblyAction || "assembled",
          operationId: usage.operationId,
          evidence: "explicit",
          sourceField: usage.sourceField,
        });
      });
    }

    const occurrenceNodeId = trace.startNodeId
      ? visualNodeId(trace.startNodeId)
      : unitNodeId(occurrence.unit);
    occurrence.relatedOperations.forEach((reference) => {
      const operation = data.operations.find(
        (candidate) => candidate.operation_id === reference.operationId,
      );
      if (!operation) {
        unresolved.add(`Unknown related operation ${reference.operationId}`);
        return;
      }
      const operationNode = createOperationNode(operation);
      if (!addNode(operationNode) || !nodes.has(occurrenceNodeId)) return;
      const alreadyConnected = Array.from(links.values()).some(
        (link) =>
          link.sourceNodeId === operationNode.nodeId &&
          link.targetNodeId === occurrenceNodeId,
      );
      if (alreadyConnected) return;
      const linkId = `${operationNode.nodeId}->${occurrenceNodeId}:related_operation`;
      links.set(linkId, {
        linkId,
        sourceNodeId: operationNode.nodeId,
        targetNodeId: occurrenceNodeId,
        type: "related_operation",
        label: "related operation",
        operationId: operation.operation_id,
        evidence: "explicit",
        sourceField: "diagnostic evaluation relatedOperations",
      });
    });

    if (!nodes.has(occurrenceNodeId) && trace.startNodeId) {
      const startNode = index.nodesById.get(trace.startNodeId);
      if (startNode) addNode(createSharedNode(startNode));
    }
    const targetIds = new Set(
      Array.from(links.values(), (link) => link.targetNodeId),
    );
    return {
      occurrenceIndex,
      occurrence,
      occurrenceNodeId,
      nodes: Array.from(nodes.values()),
      links: Array.from(links.values()),
      rootNodeIds: Array.from(nodes.keys()).filter((nodeId) => !targetIds.has(nodeId)),
      unresolvedReferences: Array.from(unresolved),
      truncated,
    };
  });
}

/**
 * Merge the operation references from every occurrence lineage of one rule.
 * Observation boundaries are included because they are the terminal checkpoints
 * at which a forbidden unit is known to be present.
 */
export function buildShouldNotHaveOperationSequence(
  data: ProvenanceDataset,
  lineages: readonly ShouldNotHaveLineage[],
  informationPoolAgentId?: string,
): ShouldNotHaveOperationSequenceItem[] {
  const operationById = new Map(
    data.operations.map((operation) => [operation.operation_id, operation]),
  );
  const occurrenceIndicesByOperation = new Map<string, Set<number>>();
  const provenanceOperationIds = new Set<string>();
  const lastObservedOccurrencesByOperation = new Map<string, Set<number>>();
  const forbiddenUnitsByOperation = new Map<
    string,
    Map<number, ShouldNotHaveSequenceUnit>
  >();
  const agentUnitsByOperation = new Map<
    string,
    Map<
      string,
      {
        agentNode: DiagnosticLineageNode;
        inputNode?: DiagnosticLineageNode;
        occurrenceIndices: Set<number>;
        producerOperationIds: Set<OperationId>;
      }
    >
  >();

  lineages.forEach((lineage) => {
    const nodeById = new Map(lineage.nodes.map((node) => [node.nodeId, node]));
    const incomingUnitNodesByTarget = new Map<string, DiagnosticLineageNode[]>();
    lineage.links.forEach((link) => {
      const source = nodeById.get(link.sourceNodeId);
      if (source?.type !== "unit" || !source.unit) return;
      const incoming = incomingUnitNodesByTarget.get(link.targetNodeId) ?? [];
      incoming.push(source);
      incomingUnitNodesByTarget.set(link.targetNodeId, incoming);
    });
    const operationIds = new Set<string>();
    lineage.nodes.forEach((node) => {
      if (node.operationId) operationIds.add(node.operationId);
    });
    lineage.links.forEach((link) => {
      if (link.operationId) operationIds.add(link.operationId);
    });
    lineage.occurrence.relatedOperations.forEach((reference) =>
      operationIds.add(reference.operationId)
    );
    operationIds.forEach((operationId) =>
      provenanceOperationIds.add(operationId)
    );
    lineage.occurrence.observedAt.forEach((pool) =>
      operationIds.add(pool.operationId)
    );
    const lastObservedOperation = lineage.occurrence.observedAt
      .flatMap((pool) => {
        const operation = operationById.get(pool.operationId);
        return operation ? [operation] : [];
      })
      .sort((first, second) => first.operation_index - second.operation_index)
      .at(-1);
    if (lastObservedOperation) {
      const operationId = lastObservedOperation.operation_id;
      const indices = lastObservedOccurrencesByOperation.get(operationId) ??
        new Set<number>();
      indices.add(lineage.occurrenceIndex);
      lastObservedOccurrencesByOperation.set(operationId, indices);
    }

    operationIds.forEach((operationId) => {
      if (!operationById.has(operationId)) return;
      const occurrenceIndices =
        occurrenceIndicesByOperation.get(operationId) ?? new Set<number>();
      occurrenceIndices.add(lineage.occurrenceIndex);
      occurrenceIndicesByOperation.set(operationId, occurrenceIndices);
    });

    const addAgentUnit = (
      operationId: string,
      agentNode: DiagnosticLineageNode,
      inputNode?: DiagnosticLineageNode,
    ) => {
      if (agentNode.unit?.type !== "agent_unit") return;
      const units =
        agentUnitsByOperation.get(operationId) ??
        new Map<
          string,
          {
            agentNode: DiagnosticLineageNode;
            inputNode?: DiagnosticLineageNode;
            occurrenceIndices: Set<number>;
            producerOperationIds: Set<OperationId>;
          }
        >();
      const key = `${agentNode.nodeId}->${inputNode?.nodeId ?? operationId}`;
      const aggregate = units.get(key) ?? {
        agentNode,
        inputNode,
        occurrenceIndices: new Set<number>(),
        producerOperationIds: new Set<OperationId>(),
      };
      aggregate.occurrenceIndices.add(lineage.occurrenceIndex);
      lineage.links.forEach((link) => {
        if (link.targetNodeId !== agentNode.nodeId) return;
        const producer = nodeById.get(link.sourceNodeId);
        if (
          producer?.type === "operation" &&
          producer.operationId &&
          operationById.has(producer.operationId)
        ) {
          aggregate.producerOperationIds.add(
            producer.operationId as OperationId,
          );
        }
      });
      units.set(key, aggregate);
      agentUnitsByOperation.set(operationId, units);
    };

    lineage.links.forEach((link) => {
      const source = nodeById.get(link.sourceNodeId);
      const target = nodeById.get(link.targetNodeId);
      if (
        source?.type !== "unit" ||
        !source.unit ||
        target?.type !== "operation" ||
        !target.operationId ||
        !operationById.has(target.operationId)
      ) {
        return;
      }
      if (source.unit.type === "agent_unit") {
        addAgentUnit(target.operationId, source);
        return;
      }
      if (source.unit.type !== "input_unit") return;
      (incomingUnitNodesByTarget.get(source.nodeId) ?? []).forEach(
        (agentNode) => addAgentUnit(target.operationId!, agentNode, source),
      );
    });

    const occurrenceNode = lineage.nodes.find(
      (node) => node.nodeId === lineage.occurrenceNodeId,
    );
    lineage.occurrence.relatedOperations.forEach(({ operationId }) => {
      if (!operationById.has(operationId)) return;
      const units =
        forbiddenUnitsByOperation.get(operationId) ??
        new Map<number, ShouldNotHaveSequenceUnit>();
      units.set(lineage.occurrenceIndex, {
        occurrenceIndex: lineage.occurrenceIndex,
        unit: lineage.occurrence.unit,
        role: occurrenceNode?.role,
        observedAt: lineage.occurrence.observedAt,
        explanation: lineage.occurrence.explanation,
      });
      forbiddenUnitsByOperation.set(operationId, units);
    });
  });

  // Every concrete agent-pool card has an explicit lifetime. Keep the owner's
  // first and last operations even when neither participates in the issue
  // provenance; the compact renderer folds the uneventful span between them.
  const boundaryOperationIds = new Set<string>();
  if (informationPoolAgentId && informationPoolAgentId !== "GLOBAL") {
    const agentOperations = data.operations
      .filter((operation) => operation.actor_agent_id === informationPoolAgentId)
      .sort((first, second) => first.operation_index - second.operation_index);
    const boundaryOperations = [agentOperations[0], agentOperations.at(-1)]
      .filter((operation): operation is ProvenanceOperation => Boolean(operation));
    const allOccurrenceIndices = lineages.map((lineage) => lineage.occurrenceIndex);
    boundaryOperations.forEach((operation) => {
      boundaryOperationIds.add(operation.operation_id);
      const indices = occurrenceIndicesByOperation.get(operation.operation_id) ?? new Set<number>();
      allOccurrenceIndices.forEach((index) => indices.add(index));
      occurrenceIndicesByOperation.set(operation.operation_id, indices);
    });
  }

  return Array.from(occurrenceIndicesByOperation, ([operationId, indices]) => ({
    operation: operationById.get(operationId)!,
    occurrenceIndices: Array.from(indices).sort((first, second) => first - second),
    observationOnly: !provenanceOperationIds.has(operationId) &&
      !boundaryOperationIds.has(operationId),
    lastObservedOccurrenceIndices: Array.from(
      lastObservedOccurrencesByOperation.get(operationId) ?? [],
    ).sort((first, second) => first - second),
    agentUnitsBefore: Array.from(
      agentUnitsByOperation.get(operationId)?.values() ?? [],
      ({
        agentNode,
        inputNode,
        occurrenceIndices,
        producerOperationIds,
      }) => ({
        nodeId: agentNode.nodeId,
        unit: agentNode.unit as Extract<
          DiagnosticUnitRef,
          { type: "agent_unit" }
        >,
        label: agentNode.label,
        detail: agentNode.detail,
        role: agentNode.role,
        producerOperationIds: Array.from(producerOperationIds).sort(
          (first, second) =>
            operationById.get(first)!.operation_index -
              operationById.get(second)!.operation_index ||
            first.localeCompare(second),
        ),
        inputUnit: inputNode?.unit?.type === "input_unit"
          ? {
              nodeId: inputNode.nodeId,
              unit: inputNode.unit,
              label: inputNode.label,
              detail: inputNode.detail,
              role: inputNode.role,
            }
          : undefined,
        occurrenceIndices: Array.from(occurrenceIndices).sort(
          (first, second) => first - second,
        ),
      }),
    ).sort(
      (first, second) =>
        first.label.localeCompare(second.label) ||
        first.nodeId.localeCompare(second.nodeId),
    ),
    forbiddenUnitsAfter: Array.from(
      forbiddenUnitsByOperation.get(operationId)?.values() ?? [],
    ).sort((first, second) => first.occurrenceIndex - second.occurrenceIndex),
  })).sort(
    (first, second) =>
      first.operation.operation_index - second.operation.operation_index ||
      first.operation.operation_id.localeCompare(second.operation.operation_id),
  );
}

/**
 * Fold intermediate observation-only checkpoints into the sequence's existing
 * operation gaps. Preserve every causal operation and each occurrence's final
 * observation so its observation span still has an exact endpoint.
 * The full sequence and observedAt records remain available to explain gaps.
 */
export function compactShouldNotHaveOperationSequence(
  items: readonly ShouldNotHaveOperationSequenceItem[],
): ShouldNotHaveOperationSequenceItem[] {
  return items.filter(
    (item) => !item.observationOnly || item.lastObservedOccurrenceIndices.length > 0,
  );
}
