import { useIntroduction } from "./introductionContext";
import type { ResolvedInformationPoolRef } from "../diagnosisEvaluationTypes";
import { formatAgentPathLabel } from "../agentPathLabel";
import {
  contextDetailVisibleSpans,
  contextDetailIntersectsVisibleSpan,
} from "../contextProvenanceVisibility";
import {
  ContextProvenanceFrame,
  CONTEXT_AGENT_COLUMN_WIDTH,
  CONTEXT_OPERATION_HEADER_HEIGHT,
  type ContextProvenanceFrameLayout,
} from "./ContextProvenanceFrame";
import { useUnitDetail } from "./UnitDetailDrawer";
import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import type { ReactNode, RefObject } from "react";
import {
  filterActionUnitGroups,
  getActionProvenanceModel,
  GLOBAL_ACTION_AGENT_ID,
  type IndexedAction,
} from "../actionProvenanceModel";
import {
  calculateContextMultiColumnSpan,
  calculateGlobalMembershipTracks,
  calculateReadableSnapshotLayout,
  calculateSharedExpandedColumnSpan,
  createGlobalMembershipTrackPath,
} from "../contextProvenanceLayout";
import {
  CONTEXT_UNIT_PAINT_LAYER_ORDER,
  CONTEXT_ROLE_ORDER,
  contextCellStackHeight,
  createContextCellStackMetrics,
  createContextUnitRenderLayers,
  findContextCoordinateIndex,
  findContextCellHitCandidates,
  isContextDetailCoveredByCard,
  getContextProvenanceDatasetIndex,
  hitTestContextSceneCell,
  layoutContextCellUnits,
  sortContextUnitsForScene,
  visibleGlobalUnitIdsByState,
  stableGlobalContextUnitId,
  stableLocalContextUnitId,
  type ContextSceneCellHit,
} from "../contextProvenanceScene";
import {
  buildContextUnitProvenanceGraph,
  contextUnitRenderedTraceNodes,
  CONTEXT_UNIT_GLOBAL_OWNER,
  contextUnitActionHighlightTargetKey,
  contextUnitOccurrenceKey,
  contextUnitOperationFallbackNodeKeys,
  resolveContextUnitHighlightKeys,
  traceContextUnitGlobalCoMemberProvenanceFromKeys,
  traceContextUnitProvenanceFromKeys,
  updateContextUnitSelection,
  type ContextUnitHighlightTarget,
  type ContextUnitActionHighlightTarget,
  type ContextUnitGlobalCoMemberProvenanceTrace,
  type ContextUnitOccurrence,
  type ContextUnitOperationCellFrame,
  type ContextUnitProvenanceGraph,
  type ContextUnitProvenanceTrace,
} from "../contextUnitProvenance";
import { contextUnitHorizontalPortX } from "../contextUnitProvenanceGeometry";
import { cardGlyphForOwnOperation, cardSuccessors, incomingCardGlyph, outgoingCardGlyph, measureIncomingCards, operationFrameBounds, type IncomingCard, type IncomingCardGlyph } from "../contextUnitCardIncoming";
import type {
  ContextRole,
  LocalContextUnit,
  ProvenanceAgentDescription,
  ProvenanceOperation,
} from "../provenanceTypes";
import type { ProvenanceDataset } from "../provenanceTypes";
import {
  EXECUTING_OPERATION_CELL_META,
  OPERATION_META,
  UNIT_ROLE_META,
  UNIT_ROLE_LINK_COLORS,
  VISUAL_STATE_COLORS,
} from "../visualEncoding";
import {
  ActionCardContent,
  ACTION_DELTA_STATUSES,
  calculateActionDeltaLayout,
  type ActionUnitGroups,
} from "./actionProvenanceShared";
import { UnitMetadataTooltip } from "./UnitMetadataTooltip";
import { tooltipPosition } from "./UnitMetadataTooltip";
import { OperationMetadataTooltip } from "./OperationMetadataTooltip";
import { OperationCellWatermark } from "./OperationTypeIcon";
import { findCardOperationAtPoint } from "../operationCellInteraction";

interface UnitProvenanceModeProps {
  columnScale?: number;
  /**
   * Whether to traverse and render 1-hop `operation.output.derivations` links.
   * Enabled by default so inferred derivations are inspectable (drawn as dashed
   * strokes) without expanding multi-hop transitive closures into hairballs.
   */
  showDerivations?: boolean;
  missingLocations?: readonly ResolvedInformationPoolRef[];
  onOperationSelect?: (operationId: string) => void;
  data: ProvenanceDataset;
  selectedAgentIds: ReadonlySet<string>;
  selectedRoles: ReadonlySet<ContextRole>;
  stateRange: readonly [number, number];
  operationRange: readonly [number, number];
  width: number;
  height: number;
  containerRef: RefObject<HTMLDivElement | null>;
  flippedActionIds: ReadonlySet<string>;
  onToggleFlippedAction: (actionId: string) => void;
  selectedUnits: readonly ContextUnitHighlightTarget[];
  onFocusedUnitsChange?: (units: readonly ContextUnitHighlightTarget[]) => void;
  onSelectedUnitsChange: (
    selectedUnits: readonly ContextUnitHighlightTarget[],
  ) => void;
}

export const ROLE_ORDER: ContextRole[] = [...CONTEXT_ROLE_ORDER];

export const DEFAULT_SELECTED_ROLES = ROLE_ORDER.filter(
  (role) => role !== "c_tools" && role !== "c_mem",
);

export const ROLE_META = UNIT_ROLE_META;
export { OPERATION_META };

const darkenHexColor = (hex: string, factor = 0.68) => {
  const channels = hex
    .replace("#", "")
    .match(/.{2}/g)
    ?.map((channel) =>
      Math.max(0, Math.min(255, Math.round(Number.parseInt(channel, 16) * factor))),
    );
  return channels
    ? `#${channels.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`
    : hex;
};

const lightenHexColor = (hex: string, whiteMix = 0.78) => {
  const channels = hex
    .replace("#", "")
    .match(/.{2}/g)
    ?.map((channel) => {
      const value = Number.parseInt(channel, 16);
      return Math.max(
        0,
        Math.min(255, Math.round(value + (255 - value) * whiteMix)),
      );
    });
  return channels
    ? `#${channels.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`
    : hex;
};

// Opaque pale colors keep unchanged tracks independent of the cell underneath.
const ROLE_UNCHANGED_COLORS = Object.fromEntries(
  ROLE_ORDER.map((role) => [role, lightenHexColor(ROLE_META[role].color, 0.5)]),
) as Record<ContextRole, string>;

const ROLE_TRACE_COLORS = Object.fromEntries(
  ROLE_ORDER.map((role) => [role, role === "c_state" ? UNIT_ROLE_LINK_COLORS[role] : darkenHexColor(role === "c_mem" ? "#9A8270" : ROLE_META[role].color, 0.85)]),
) as Record<ContextRole, string>;

const ROLE_HIGHLIGHT_COLORS = Object.fromEntries(
  ROLE_ORDER.map((role) => [role, darkenHexColor(role === "c_mem" ? "#9A8270" : ROLE_META[role].color)]),
) as Record<ContextRole, string>;

const ROLE_MEMBERSHIP_DOT_COLORS = Object.fromEntries(
  ROLE_ORDER.map((role) => [
    role,
    lightenHexColor(ROLE_META[role].color),
  ]),
) as Record<ContextRole, string>;

const LEFT = CONTEXT_AGENT_COLUMN_WIDTH;
const RIGHT = 8;
const TOP = CONTEXT_OPERATION_HEADER_HEIGHT;
const MIN_ROW_HEIGHT = 56;
const CARD_ONLY_ROW_HEIGHT = 60;
const ROW_PADDING = 8;
const GROUP_GAP = 0.9;
const UNCHANGED_SLOT_HEIGHT = 0.28;
const GLOBAL_UNCHANGED_SLOT_HEIGHT = 0.12;
const ROW_SNAPSHOT_EXTRA_COLUMN_SPAN = 0.35;
const EXPANDED_UNIT_MIN_ASPECT_RATIO = 1.2;
const SNAPSHOT_UNIT_ASPECT_RATIO = 1.35;
const MIN_READABLE_EXPANDED_UNIT_SLOT_HEIGHT = 4.5;
const MAX_EXPANDED_UNIT_SLOT_HEIGHT = 6.5;
const MIN_LAYOUT_UNIT_SLOT_HEIGHT = 1.25;
const MIN_NORMAL_UNIT_SLOT_HEIGHT = 5.5;
const UNIT_VISUAL_HEIGHT_RATIO = 0.92;
const MIN_TIMELINE_SNAPSHOT_GUTTER = 6;
const MIN_OPERATION_INTERVAL_WIDTH = 9;
const MAX_STRETCHED_OPERATION_INTERVAL_WIDTH = 20;
const BOTTOM = 7;
const ACTION_GROUP_FRAME_INSET = 1.25;
const ACTION_GROUP_FRAME_STROKE = VISUAL_STATE_COLORS.actionGroupFrame;
const ACTION_CARD_INSET = 2.5;
// Keep card glyphs at the compact row scale, even beside expanded action details.
const ACTION_CARD_UNIT_SIZE = 6.5;
const ACTION_CARD_ICON_ONLY_MAX_WIDTH = 20;
const ACTION_CARD_HOVER_DELAY_MS = 1200;
const ACTION_CARD_EXPANSION_GAP = 1.5;

const GLOBAL_MEMBERSHIP_STROKE = VISUAL_STATE_COLORS.globalMembership;
export const GLOBAL_AGENT_ID = "GLOBAL";

// A peer message that just arrived in the receiver's context. Some traces encode
// a send as a `send_to_agent` effect on an ordinary model_call (not a dedicated
// message_send op) and the delivery as a `received_message` unit — recognise both
// so sends stop looking like plain model calls and a receive reads as a receive.
const RECEIVED_MESSAGE_STROKE = VISUAL_STATE_COLORS.receivedMessage;

const stableLocalId = stableLocalContextUnitId;
const stableGlobalId = stableGlobalContextUnitId;

const estimatedTextWidth = (value: string) =>
  Array.from(value).reduce((textWidth, character) => {
    if (/\s/.test(character)) return textWidth + 3.8;
    if (/[\u2E80-\u9FFF\uF900-\uFAFF]/.test(character)) {
      return textWidth + 11;
    }
    return textWidth + 7;
  }, 0);



/**
 * Determine which agent rows contain visible context in a range without
 * constructing the Unit-mode matrices, stack metrics, or SVG scene.
 */
export const collectAvailableUnitAgentIds = (
  data: ProvenanceDataset,
  selectedRoles: ReadonlySet<ContextRole>,
  stateRange: readonly [number, number],
) => {
  const datasetIndex = getContextProvenanceDatasetIndex(data);
  const visibleStates = data.states.slice(stateRange[0], stateRange[1] + 1);
  const availableAgentIds = new Set<string>([GLOBAL_AGENT_ID]);

  for (const agent of data.description.agents) {
    const terminalStateIndex =
      datasetIndex.terminalStateIndexByAgentId.get(agent.agent_id);
    const hasVisibleContext = visibleStates.some((state) => {
      if (
        terminalStateIndex === undefined ||
        state.state_index > terminalStateIndex
      ) {
        return false;
      }
      const agentState = datasetIndex.agentStateByStateId
        .get(state.state_id)
        ?.get(agent.agent_id);
      if (!agentState) return false;
      const partition = datasetIndex.agentCellByStateId
        .get(state.state_id)
        ?.get(agent.agent_id);
      if (!partition) return false;
      return Array.from(selectedRoles).some(
        (role) =>
          (partition.unitsByRole.get(role)?.length ?? 0) > 0 ||
          partition.changedRoles.has(role),
      );
    });
    if (hasVisibleContext) availableAgentIds.add(agent.agent_id);
  }

  return availableAgentIds;
};

/** Match the existing range-change behavior, which selects agent rows with a
 * role-visible delta rather than every row that merely carries context. */
export const collectUnitAgentIdsWithContextChanges = (
  data: ProvenanceDataset,
  selectedRoles: ReadonlySet<ContextRole>,
  stateRange: readonly [number, number],
) => {
  const datasetIndex = getContextProvenanceDatasetIndex(data);
  const visibleStates = data.states.slice(stateRange[0], stateRange[1] + 1);
  const changedAgentIds = new Set<string>();

  for (const agent of data.description.agents) {
    const terminalStateIndex =
      datasetIndex.terminalStateIndexByAgentId.get(agent.agent_id);
    const hasContextChange = visibleStates.some((state) => {
      if (
        terminalStateIndex === undefined ||
        state.state_index > terminalStateIndex
      ) {
        return false;
      }
      const agentState = datasetIndex.agentStateByStateId
        .get(state.state_id)
        ?.get(agent.agent_id);
      if (!agentState) return false;
      const changedRoles = datasetIndex.agentCellByStateId
        .get(state.state_id)
        ?.get(agent.agent_id)?.changedRoles;
      return changedRoles
        ? Array.from(selectedRoles).some((role) => changedRoles.has(role))
        : false;
    });
    if (hasContextChange) changedAgentIds.add(agent.agent_id);
  }

  return changedAgentIds;
};

interface HoveredContextUnit {
  unit: LocalContextUnit;
  stableId: string;
  stateId: string;
  owner: string;
  occurrenceKey: string;
  left: number;
  top: number;
}

interface HoveredOperation {
  operation: ProvenanceOperation;
  stateId: string;
  owner: string;
  left: number;
  top: number;
}

interface FrozenUnitSceneProps {
  revision: object;
  render: () => ReactNode;
}

/**
 * The render closure changes whenever tooltip state changes, but the SVG scene
 * must not reconcile unless an actual scene input changes. The revision object
 * is memoized from those inputs and is the sole comparison key.
 */
const FrozenUnitScene = memo(
  ({ render }: FrozenUnitSceneProps) => render(),
  (previous, next) => previous.revision === next.revision,
);

const UNIT_PROVENANCE_HIGHLIGHT =
  VISUAL_STATE_COLORS.provenanceHighlight;

function ContextUnitProvenanceHighlightOverlay({
  missingMarkers,
  containerRef,
  graph,
  startNodeKeys,
  trace,
  directTrace,
  coMemberTrace,
  incomingCards,
  width,
  height,
}: {
  missingMarkers?: ReactNode;
  containerRef: RefObject<HTMLDivElement | null>;
  graph: ContextUnitProvenanceGraph;
  startNodeKeys: ReadonlySet<string>;
  trace: ContextUnitProvenanceTrace;
  directTrace: ContextUnitProvenanceTrace;
  coMemberTrace: ContextUnitGlobalCoMemberProvenanceTrace;
  incomingCards: readonly IncomingCard[];
  width: number;
  height: number;
}) {
  if (trace.nodeKeys.size === 0 && coMemberTrace.nodeKeys.size === 0 && !missingMarkers) return null;

  const directNodes = contextUnitRenderedTraceNodes(directTrace).nodeKeys;
  const directLifespans = new Set(directTrace.lifespanSpans.map(span => span.lifespanId));
  const directOperations = new Set(directTrace.operationMarkers.map(marker => marker.operationId));
  const directRemovals = new Set(directTrace.removalMarkers.map(marker => marker.markerId));
  const directInputs = new Set(directTrace.inputMarkers.map(marker => marker.markerId));
  const branchKind = (direct: boolean) => direct ? "direct" : "ancestor";
  const renderedTrace = contextUnitRenderedTraceNodes(trace);
  const renderedCoMemberTrace = contextUnitRenderedTraceNodes(coMemberTrace);
  const incomingBorders = new Map<string, { glyph: IncomingCardGlyph; color: string; priority: number }>();
  const directGlyphKeys = new Set([...cardSuccessors(incomingCards, graph, directTrace).reached.values()].map(value => value.glyph.key));
  incomingCards.forEach(card => card.glyphs.forEach(glyph => {
    const matchesDirectOccurrence = [...directNodes].some(key => {
      const node = graph.nodesByKey.get(key);
      return node?.agentId === card.agentId && node.stableId === glyph.unitId &&
        (card.startStateIndex === undefined || node.stateIndex >= card.startStateIndex) &&
        (card.endStateIndex === undefined || node.stateIndex <= card.endStateIndex);
    });
    if (matchesDirectOccurrence) directGlyphKeys.add(glyph.key);
  }));
  const usageColorsFor = (selectedTrace: ContextUnitProvenanceTrace) => {
    const colors = new Map<string, string>();
    // Prefer the focused identity when an operation consumes several traced units.
    const keys = [...selectedTrace.identityNodeKeys, ...selectedTrace.nodeKeys];
    for (const key of keys) {
      const node = graph.nodesByKey.get(key);
      const coreId = graph.coreNodeIdByVisualKey?.get(key);
      if (!node || !coreId) continue;
      for (const usage of graph.lineageIndex?.usagesBySourceNodeId.get(coreId) ?? []) {
        if (!colors.has(usage.operationId)) colors.set(usage.operationId, ROLE_TRACE_COLORS[node.role]);
      }
    }
    return colors;
  };
  const usageColors = usageColorsFor(trace);
  const sharedUsageColors = usageColorsFor(coMemberTrace);
  const outgoingNodeKeys = new Set<string>();
  const successors = cardSuccessors(incomingCards, graph, trace);
  const blueSuccessors = cardSuccessors(incomingCards, graph, coMemberTrace);
  const glyphBounds = (glyph: IncomingCardGlyph, blue: boolean, identity: boolean, role?: ContextRole) => {
    const color = role ? ROLE_TRACE_COLORS[role] : "#202020";
    const priority = (blue ? 0 : 2) + Number(identity);
    if ((incomingBorders.get(glyph.key)?.priority ?? -1) <= priority) {
      incomingBorders.set(glyph.key, { glyph, color, priority });
    }
    return {
      isOutlined: true,
      left: glyph.x - 0.7, right: glyph.x + glyph.width + 0.7,
      top: glyph.y - 0.7, bottom: glyph.y + glyph.height + 0.7,
      centerX: glyph.x + glyph.width / 2, centerY: glyph.y + glyph.height / 2,
    };
  };
  const incomingBounds = (
    source: ContextUnitOccurrence | ContextUnitOperationCellFrame,
    target: ContextUnitOccurrence,
    blue: boolean,
    identity: boolean,
  ) => {
    const glyph = incomingCardGlyph(incomingCards, source, target, graph);
    return glyph ? glyphBounds(glyph, blue, identity, target.role) : undefined;
  };
  const outgoingBounds = (
    source: ContextUnitOccurrence,
    target: ContextUnitOccurrence,
    blue: boolean,
    identity: boolean,
  ) => {
    const glyph = outgoingCardGlyph(incomingCards, source, target, graph);
    if (!glyph) return undefined;
    outgoingNodeKeys.add(source.key);
    return glyphBounds(glyph, blue, identity, source.role);
  };
  const internalCardPath = (sourceKey: string, targetKey: string, blue: boolean, identity: boolean) => {
    const pair = (blue ? blueSuccessors : successors).internalPair(sourceKey, targetKey);
    if (!pair) return undefined;
    if (pair.source.key === pair.target.key) {
      glyphBounds(pair.source, blue, identity, graph.nodesByKey.get(sourceKey)?.role);
      return "";
    }
    const source = glyphBounds(pair.source, blue, identity, graph.nodesByKey.get(sourceKey)?.role);
    const target = glyphBounds(pair.target, blue, identity, graph.nodesByKey.get(targetKey)?.role);
    // In the same glyph column use top/bottom ports; otherwise use side ports.
    if (Math.abs(source.centerX - target.centerX) < 1) {
      const down = target.centerY > source.centerY;
      return `M${source.centerX},${down ? source.bottom : source.top} L${target.centerX},${down ? target.top : target.bottom}`;
    }
    const forward = target.centerX > source.centerX;
    const sourceX = forward ? source.right : source.left;
    const targetX = forward ? target.left : target.right;
    const bendX = (sourceX + targetX) / 2;
    return `M${sourceX},${source.centerY} C${bendX},${source.centerY} ${bendX},${target.centerY} ${targetX},${target.centerY}`;
  };

  type HighlightNode = NonNullable<ReturnType<typeof graph.nodesByKey.get>>;
  const nodeHighlightBounds = (
    node: HighlightNode,
    outlinedNodeKeys: ReadonlySet<string>,
  ) => {
    const isOutlined = !node.unchanged || outlinedNodeKeys.has(node.key);
    if (node.unchanged) {
      const markerHeight = Math.max(1.8, Math.min(3, node.x2 - node.x1));
      return {
        isOutlined,
        left: node.x1 - (isOutlined ? 0.7 : 0),
        right: node.x2 + (isOutlined ? 0.7 : 0),
        top: isOutlined ? node.centerY - markerHeight / 2 : node.centerY,
        bottom: isOutlined ? node.centerY + markerHeight / 2 : node.centerY,
        centerX: (node.x1 + node.x2) / 2,
        centerY: node.centerY,
      };
    }
    const top = node.y + node.verticalInset - 0.7;
    return {
      isOutlined,
      left: node.x1 - 0.7,
      right: node.x2 + 0.7,
      top,
      bottom: top + node.visualHeight + 1.4,
      centerX: (node.x1 + node.x2) / 2,
      centerY: node.centerY,
    };
  };
  const edgePath = (
    edge: NonNullable<ReturnType<typeof graph.edgesById.get>>,
    outlinedNodeKeys: ReadonlySet<string>,
    blue = false,
  ) => {
    const source = graph.nodesByKey.get(edge.sourceKey);
    const target = graph.nodesByKey.get(edge.targetKey);
    if (!source || !target) return "";
    const internal = internalCardPath(source.key, target.key, blue,
      (blue ? coMemberTrace : trace).identityEdgeIds.has(edge.id));
    if (internal !== undefined) return internal;
    const sourceBounds = outgoingBounds(source, target, blue,
      (blue ? coMemberTrace : trace).identityEdgeIds.has(edge.id)) ??
      nodeHighlightBounds(source, outlinedNodeKeys);
    const targetBounds = incomingBounds(source, target, blue,
      (blue ? coMemberTrace : trace).identityEdgeIds.has(edge.id)) ??
      nodeHighlightBounds(target, outlinedNodeKeys);
    if (source.agentId !== target.agentId) {
      const flowsDown = targetBounds.centerY >= sourceBounds.centerY;
      const sourceY = flowsDown ? sourceBounds.bottom : sourceBounds.top;
      const targetY = flowsDown ? targetBounds.top : targetBounds.bottom;
      const bendY = sourceY + (targetY - sourceY) / 2;
      return `M${sourceBounds.centerX},${sourceY} C${sourceBounds.centerX},${bendY} ${targetBounds.centerX},${bendY} ${targetBounds.centerX},${targetY}`;
    }
    const forward = targetBounds.centerX >= sourceBounds.centerX;
    const sourceX = contextUnitHorizontalPortX(
      sourceBounds,
      forward,
      "source",
    );
    const targetX = contextUnitHorizontalPortX(
      targetBounds,
      forward,
      "target",
    );
    const bendX = sourceX + (targetX - sourceX) / 2;
    return `M${sourceX},${sourceBounds.centerY} C${bendX},${sourceBounds.centerY} ${bendX},${targetBounds.centerY} ${targetX},${targetBounds.centerY}`;
  };
  const lifespanPath = (
    span: ContextUnitProvenanceTrace["lifespanSpans"][number],
    outlinedNodeKeys: ReadonlySet<string>,
    blue = false,
    role?: ContextRole,
  ) => {
    if (span.occurrenceCount < 2 || span.points.length < 2) return "";
    const projection = blue ? blueSuccessors : successors;
    const points = projection.lifespanPoints(span.points);
    // A lifespan may now contain just its card glyph if all carried samples
    // are hidden. Keep that endpoint highlighted even without a drawn segment.
    for (const point of points) {
      const anchor = projection.reached.get(point.nodeKey);
      if (anchor) glyphBounds(anchor.glyph, blue, span.identity === "self", graph.nodesByKey.get(point.nodeKey)?.role);
    }
    return points.slice(1).map((targetPoint, index) => {
      const sourcePoint = points[index];
      const sourceNode = graph.nodesByKey.get(sourcePoint.nodeKey);
      const targetNode = graph.nodesByKey.get(targetPoint.nodeKey);
      if (role && (sourceNode?.role ?? targetNode?.role) !== role) return "";
      const internal = internalCardPath(sourcePoint.nodeKey, targetPoint.nodeKey, blue, span.identity === "self");
      if (internal !== undefined) return internal;
      const sourceBounds = sourceNode
        ? (targetNode ? outgoingBounds(sourceNode, targetNode, blue, span.identity === "self") : undefined) ??
          nodeHighlightBounds(sourceNode, outlinedNodeKeys)
        : undefined;
      const targetBounds = targetNode
        ? (sourceNode ? incomingBounds(sourceNode, targetNode, blue, span.identity === "self") : undefined) ??
          nodeHighlightBounds(targetNode, outlinedNodeKeys)
        : undefined;
      // Card glyphs can move relative to the original timeline samples.
      // Choose ports from their displayed positions, as edgePath does.
      const forward = (targetBounds?.centerX ?? targetPoint.x) >=
        (sourceBounds?.centerX ?? sourcePoint.x);
      const sourceX = sourceBounds
        ? contextUnitHorizontalPortX(sourceBounds, forward, "source")
        : forward
          ? sourcePoint.x2
          : sourcePoint.x1;
      const targetX = targetBounds
        ? contextUnitHorizontalPortX(targetBounds, forward, "target")
        : forward
          ? targetPoint.x1
          : targetPoint.x2;
      const bendX = sourceX + (targetX - sourceX) / 2;
      const sourceY = sourceBounds?.centerY ?? sourcePoint.y;
      const targetY = targetBounds?.centerY ?? targetPoint.y;
      return `M${sourceX},${sourceY} C${bendX},${sourceY} ${bendX},${targetY} ${targetX},${targetY}`;
    }).filter(Boolean).join(" ");
  };
  const operationFrameLinkedNodeKeys = (
    selectedTrace: ContextUnitProvenanceTrace,
    marker: ContextUnitProvenanceTrace["operationMarkers"][number],
  ) => contextUnitOperationFallbackNodeKeys(graph, selectedTrace, marker);
  const hasVisibleOperationBranch = (
    selectedTrace: ContextUnitProvenanceTrace,
    cell: ContextUnitOperationCellFrame,
    targetKey: string,
    blue = false,
  ) => [...selectedTrace.edgeIds].some(id => {
    const edge = graph.edgesById.get(id);
    if (!edge || edge.operationId !== cell.operationId || edge.targetKey !== targetKey ||
      edge.relation === "continuity") return false;
    const source = graph.nodesByKey.get(edge.sourceKey);
    // Only suppress a duplicate from the operation's own row. A receiver's
    // old-to-new version edge does not replace the sender-to-receiver link.
    if (!source || source.agentId !== cell.agentId) return false;
    return Boolean(edgePath(edge, new Set<string>(), blue));
  });
  const operationOriginPath = (
    cell: ContextUnitOperationCellFrame,
    node: ContextUnitOccurrence,
    inset: number,
    outlinedNodeKeys: ReadonlySet<string>,
    blue = false,
  ) => {
    const cellCenterX = cell.x + cell.width / 2;
    const cellCenterY = cell.y + cell.height / 2;
    const identity = (blue ? coMemberTrace : trace).operationMarkers
      .some((marker) => marker.operationId === cell.operationId && marker.isIdentityBoundary);
    const ownGlyph = cardGlyphForOwnOperation(incomingCards, node, cell, graph);
    if (ownGlyph) {
      glyphBounds(ownGlyph, blue, identity, node.role);
      return { ports: "horizontal", path: "" };
    }
    const nodeBounds = incomingBounds(cell, node, blue, identity) ?? nodeHighlightBounds(node, outlinedNodeKeys);
    if (node.agentId !== cell.agentId) {
      const flowsDown = nodeBounds.centerY >= cellCenterY;
      const sourceY = flowsDown
        ? cell.y + cell.height - inset
        : cell.y + inset;
      const targetY = flowsDown ? nodeBounds.top : nodeBounds.bottom;
      const bendY = sourceY + (targetY - sourceY) / 2;
      return {
        ports: "vertical",
        path: `M${cellCenterX},${sourceY} C${cellCenterX},${bendY} ${nodeBounds.centerX},${bendY} ${nodeBounds.centerX},${targetY}`,
      };
    }
    const forward = nodeBounds.centerX >= cellCenterX;
    const sourceX = forward
      ? cell.x + cell.width - inset
      : cell.x + inset;
    const targetX = contextUnitHorizontalPortX(
      nodeBounds,
      forward,
      "target",
    );
    const bendX = sourceX + (targetX - sourceX) * 0.55;
    return {
      ports: "horizontal",
      path: `M${sourceX},${cellCenterY} C${bendX},${cellCenterY} ${bendX},${nodeBounds.centerY} ${targetX},${nodeBounds.centerY}`,
    };
  };
  const startNode = Array.from(startNodeKeys).flatMap((key) => {
    const node = graph.nodesByKey.get(key);
    return node ? [node] : [];
  })[0];
  // Unchanged branch points join directly at the continuity line, without
  // introducing a unit-shaped marker or leaving a gap for its old outline.
  const primaryOutlinedNodeKeys = new Set(startNodeKeys);
  // Co-member unchanged units are pass-through points: join both links at the center.
  const coMemberOutlinedNodeKeys = new Set<string>();
  const primaryOperationIds = new Set<string>();
  const primaryLifespanIds = new Set(
    trace.lifespanSpans.map((span) => span.lifespanId),
  );
  const primaryInputMarkerIds = new Set(
    trace.inputMarkers.map((marker) => marker.markerId),
  );
  const primaryRemovalSignatures = new Set(
    trace.removalMarkers.map((marker) =>
      `${marker.operationId ?? ""}\u001e${marker.x}\u001e${marker.y}\u001e${marker.afterStateId}`
    ),
  );
  const primaryOperationOriginSignatures = new Set<string>();
  const primaryLinePaths = new Set<string>();
  trace.lifespanSpans.forEach((span) => {
    const path = lifespanPath(span, primaryOutlinedNodeKeys);
    if (path) primaryLinePaths.add(path);
  });
  trace.edgeIds.forEach((edgeId) => {
    const edge = graph.edgesById.get(edgeId);
    if (!edge || edge.relation === "continuity") return;
    const path = edgePath(edge, primaryOutlinedNodeKeys);
    if (path) primaryLinePaths.add(path);
  });
  trace.operationMarkers.forEach((marker) => {
    const cell = graph.operationCellById?.get(marker.operationId);
    if (!cell) return;
    const inset = 0.7;
    operationFrameLinkedNodeKeys(trace, marker).forEach((nodeKey) => {
      const node = graph.nodesByKey.get(nodeKey);
      if (!node) return;
      const origin = operationOriginPath(cell, node, inset, primaryOutlinedNodeKeys);
      if (!origin.path) return;
      primaryOperationIds.add(marker.operationId);
      primaryOperationOriginSignatures.add(`${marker.operationId}\u001e${nodeKey}`);
      if (!hasVisibleOperationBranch(trace, cell, nodeKey)) primaryLinePaths.add(origin.path);
    });
  });
  const drawnCoMemberLinePaths = new Set<string>();

  return (
    <svg
      className="context-unit-provenance-highlight-overlay"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      aria-hidden="true"
    >
      <g
        className="context-unit-provenance-co-member-layer"
        data-global-co-member-count={coMemberTrace.coMemberStartNodeKeys.size}
      >
        <g className="context-unit-provenance-co-member-lifespans" data-trace-kind="global-member">
          {coMemberTrace.lifespanSpans.flatMap((span) => {
            const path = lifespanPath(span, coMemberOutlinedNodeKeys, true);
            if (
              !path ||
              primaryLifespanIds.has(span.lifespanId) ||
              primaryLinePaths.has(path) ||
              drawnCoMemberLinePaths.has(path)
            ) return [];
            drawnCoMemberLinePaths.add(path);
            return [(
              <g
                key={span.lifespanId}
                className={
                  span.identity === "self" ? "is-identity" : "is-related"
                }
                data-lineage-identity={span.identity}
                data-global-co-member-provenance="true"
              >
                <title>
                  {span.identity === "self"
                    ? "Same Global unit · co-member lifespan"
                    : "Same Global unit · co-member related lineage"}
                </title>
                <path className="is-halo" d={path} />
                {ROLE_ORDER.map(role => {
                  const rolePath = lifespanPath(span, coMemberOutlinedNodeKeys, true, role);
                  return rolePath ? <path key={role} d={rolePath} style={{ stroke: ROLE_TRACE_COLORS[role] }} /> : null;
                })}
              </g>
            )];
          })}
        </g>
        <g className="context-unit-provenance-co-member-links" data-trace-kind="global-member">
          {Array.from(coMemberTrace.edgeIds).map((edgeId) => {
            const edge = graph.edgesById.get(edgeId);
            if (!edge || edge.relation === "continuity") return null;
            const path = edgePath(edge, coMemberOutlinedNodeKeys, true);
            if (
              !path ||
              trace.edgeIds.has(edgeId) ||
              primaryLinePaths.has(path) ||
              drawnCoMemberLinePaths.has(path)
            ) return null;
            drawnCoMemberLinePaths.add(path);
            const isIdentity = coMemberTrace.identityEdgeIds.has(edgeId);
            return (
              <g
                key={edge.id}
                className={isIdentity ? "is-identity" : "is-related"}
                data-lineage-identity={isIdentity ? "self" : "related"}
                data-provenance-relation={edge.relation}
                data-global-co-member-provenance="true"
              >
                <title>
                  {`Same Global unit · ${isIdentity ? "co-member" : "related lineage"} · ${edge.relation} · ${edge.evidence ?? "inferred"} · ${edge.sourceField ?? "reconstructed snapshots"}`}
                </title>
                <path className="is-halo" d={path} />
                <path d={path} style={{ stroke: ROLE_TRACE_COLORS[graph.nodesByKey.get(edge.sourceKey)!.role] }} />
              </g>
            );
          })}
        </g>
        <g className="context-unit-provenance-co-member-operations" data-trace-kind="global-member">
          {coMemberTrace.operationMarkers.map((marker) => {
            const cell = graph.operationCellById?.get(marker.operationId);
            if (!cell) return null;
            const inset = 0.7;
            let hasCoveredBranch = false;
            const originLinks = operationFrameLinkedNodeKeys(
              coMemberTrace,
              marker,
            ).flatMap((nodeKey) => {
              const node = graph.nodesByKey.get(nodeKey);
              if (!node) return [];
              if (hasVisibleOperationBranch(coMemberTrace, cell, nodeKey, true) ||
                  hasVisibleOperationBranch(trace, cell, nodeKey)) {
                hasCoveredBranch = true;
                return [];
              }
              const originSignature = `${marker.operationId}\u001e${nodeKey}`;
              if (primaryOperationOriginSignatures.has(originSignature)) {
                return [];
              }
              const origin = operationOriginPath(
                cell,
                node,
                inset,
                coMemberOutlinedNodeKeys,
                true,
              );
              if (
                !origin.path ||
                primaryLinePaths.has(origin.path) ||
                drawnCoMemberLinePaths.has(origin.path)
              ) return [];
              drawnCoMemberLinePaths.add(origin.path);
              return [(
                <path
                  className="context-unit-provenance-co-member-operation-origin-link"
                  data-operation-id={marker.operationId}
                  data-provenance-relation={marker.relation}
                  data-target-unit-id={node.stableId}
                  data-link-ports={origin.ports}
                  key={nodeKey}
                  d={origin.path}
                  style={{ stroke: ROLE_TRACE_COLORS[node.role] }}
                />
              )];
            });
            // Retain the operation frame when an existing branch replaces its line.
            const drawsFrame = (originLinks.length > 0 || hasCoveredBranch) && !primaryOperationIds.has(marker.operationId);
            if (!drawsFrame && originLinks.length === 0) return null;
            const operationClassName = marker.isIdentityBoundary
              ? "is-identity-boundary"
              : "is-related";
            return (
              <g
                key={`${marker.operationId}:${marker.relation}`}
                className={operationClassName}
                data-global-co-member-provenance="true"
                data-identity-boundary={marker.isIdentityBoundary ? "true" : undefined}
              >
                <title>
                  {marker.isIdentityBoundary
                    ? `${marker.operationId} · Global co-member identity boundary (${marker.identityBoundaryRelations.join(", ")}) · ${marker.evidence} · ${marker.sourceField}`
                    : `${marker.operationId} · Global co-member related lineage (${marker.relation}) · ${marker.evidence} · ${marker.sourceField}`}
                </title>
                {drawsFrame && (
                  <g pointerEvents="none">
                  <rect
                    className="context-unit-provenance-co-member-operation-cell-frame"
                    data-operation-id={marker.operationId}
                style={{ stroke: (() => {
                  // Fallback links exclude nodes already connected by a trace edge.
                  // Use that edge's source, matching the color of the visible line.
                  const edges = Array.from(coMemberTrace.edgeIds)
                    .map(id => graph.edgesById.get(id))
                    .filter(edge => edge?.operationId === marker.operationId && edge.relation !== "continuity");
                  const edge = edges.find(edge => edge && coMemberTrace.identityEdgeIds.has(edge.id)) ?? edges[0];
                  const node = (edge && graph.nodesByKey.get(edge.sourceKey)) ??
                    [...marker.adjacentNodeKeys, ...marker.truncatedNodeKeys]
                      .map(key => graph.nodesByKey.get(key)).find(Boolean);
                  return node ? ROLE_TRACE_COLORS[node.role] : "#202020";
                })() }}

                    {...operationFrameBounds(incomingCards, cell, inset)}
                    rx={1.8}
                  />
                </g>
                )}
                {originLinks}
              </g>
            );
          })}
        </g>
        <g className="context-unit-provenance-co-member-inputs" data-trace-kind="global-member">
          {coMemberTrace.inputMarkers.map((marker) =>
            primaryInputMarkerIds.has(marker.markerId) ? null : (
            <rect
              key={marker.markerId}
              x={marker.x - 2.2}
              y={marker.y - 1.7}
              width={4.4}
              height={3.4}
              rx={0.8}
              data-global-co-member-provenance="true"
            >
              <title>
                {`${marker.unitId} · input to ${marker.operationId} · Global co-member lineage`}
              </title>
            </rect>
          ))}
        </g>
        <g className="context-unit-provenance-co-member-usages">
          {Array.from(coMemberTrace.usageOperationIds).flatMap((operationId) => {
            if (trace.usageOperationIds.has(operationId)) return [];
            const cell = graph.operationCellById?.get(operationId);
            if (!cell) return [];
            const markerX = cell.x + cell.width / 2;
            const markerY = cell.y + 5;
            return [(
              <g
                key={operationId}
                data-co-member-usage-operation-id={operationId}
                transform={`translate(${markerX} ${markerY})`}
              >
                <title>
                  {`${operationId} uses a Global co-member unit as operation input; usage is not lineage.`}
                </title>
                <path
                  className="context-unit-provenance-co-member-usage-triangle"
                  style={{ fill: sharedUsageColors.get(operationId), stroke: sharedUsageColors.get(operationId) }}
                  d="M-3,-1.8 L3,-1.8 L0,2.4 Z"
                />
              </g>
            )];
          })}
        </g>
        <g className="context-unit-provenance-co-member-removals" data-trace-kind="global-member">
          {coMemberTrace.removalMarkers.map((marker) =>
            primaryRemovalSignatures.has(
              `${marker.operationId ?? ""}\u001e${marker.x}\u001e${marker.y}\u001e${marker.afterStateId}`,
            ) ? null : (
            <g
              key={marker.markerId}
              transform={`translate(${marker.x} ${marker.y})`}
              data-global-co-member-provenance="true"
            >
              <title>
                {`Global co-member removed${marker.operationId ? ` by ${marker.operationId}` : ""} before ${marker.afterStateId}`}
              </title>
              <path d="M-2.6,-2.6 L2.6,2.6 M2.6,-2.6 L-2.6,2.6" />
            </g>
          ))}
        </g>
        <g className="context-unit-provenance-co-member-units" data-trace-kind="global-member">
          {Array.from(renderedCoMemberTrace.nodeKeys).map((nodeKey) => {
            if (renderedTrace.nodeKeys.has(nodeKey)) return null;
            if (blueSuccessors.reached.has(nodeKey) || outgoingNodeKeys.has(nodeKey)) return null;
            const node = graph.nodesByKey.get(nodeKey);
            if (!node) return null;
            const isSource =
              coMemberTrace.coMemberStartNodeKeys.has(nodeKey) ||
              coMemberTrace.sharedGlobalNodeKeys.has(nodeKey);
            const isIdentity = renderedCoMemberTrace.identityNodeKeys.has(nodeKey);
            const className = [
              isIdentity ? "is-identity" : "is-related",
              isSource ? "is-source" : "",
            ].filter(Boolean).join(" ");
            if (node.unchanged) return null;
            return (
              <rect
                key={node.key}
                className={className}
                data-lineage-identity={isIdentity ? "self" : "related"}
                style={{ stroke: ROLE_TRACE_COLORS[node.role], fill: "none" }}
                data-global-co-member-unit-id={node.stableId}
                data-highlighted-state-id={node.stateId}
                x={node.x1 - 0.7}
                y={node.y + node.verticalInset - 0.7}
                width={node.x2 - node.x1 + 1.4}
                height={node.visualHeight + 1.4}
                rx={2.1}
              />
            );
          })}
        </g>
      </g>
      <g className="context-unit-provenance-highlight-lifespans">
        {trace.lifespanSpans.flatMap((span) => {
          const path = lifespanPath(span, primaryOutlinedNodeKeys);
          if (!path) return [];
          return [(
            <g
              key={span.lifespanId}
              data-trace-kind={branchKind(directLifespans.has(span.lifespanId))}
              className={
                span.identity === "self" ? "is-identity" : "is-related"
              }
              data-lineage-identity={span.identity}
            >
              <path className="is-halo" d={path} />
              {ROLE_ORDER.map(role => {
                const rolePath = lifespanPath(span, primaryOutlinedNodeKeys, false, role);
                return rolePath ? <path key={role} d={rolePath} style={{ stroke: ROLE_TRACE_COLORS[role] }} /> : null;
              })}
            </g>
          )];
        })}
      </g>
      <g className="context-unit-provenance-highlight-links">
        {Array.from(trace.edgeIds).map((edgeId) => {
          const edge = graph.edgesById.get(edgeId);
          if (!edge) return null;
          if (edge.relation === "continuity") return null;
          const path = edgePath(edge, primaryOutlinedNodeKeys);
          const isIdentity = trace.identityEdgeIds.has(edgeId);
          // `data-provenance-relation="derivation"` drives the dashed stroke in
          // `styles.css` so LLM-inferred synthesis links (`operation.output.derivations`)
          // remain visually distinct from solid recorded transfers (R1 W3).
          const evidenceLabel = edge.relation === "derivation"
            ? "inferred derivation"
            : (edge.evidence ?? "inferred");
          return path ? (
            <g
              key={edge.id}
              data-trace-kind={branchKind(directTrace.edgeIds.has(edgeId))}
              className={isIdentity ? "is-identity" : "is-related"}
              data-lineage-identity={isIdentity ? "self" : "related"}
              data-provenance-relation={edge.relation}
            >
              <title>
                {`${isIdentity ? "Same unit" : "Related lineage"} · ${edge.relation} · ${evidenceLabel} · ${edge.sourceField ?? "reconstructed snapshots"}`}
              </title>
              <path className="is-halo" d={path} />
              <path d={path} style={{ stroke: ROLE_TRACE_COLORS[graph.nodesByKey.get(edge.sourceKey)!.role] }} />
            </g>
          ) : null;
        })}
      </g>
      <g className="context-unit-provenance-highlight-operations">
        {trace.operationMarkers.map((marker) => {
          const cell = graph.operationCellById?.get(marker.operationId);
          if (!cell) return null;
          const inset = 0.7;
          const originLinks = operationFrameLinkedNodeKeys(trace, marker).flatMap(nodeKey => {
            const node = graph.nodesByKey.get(nodeKey);
            if (!node) return [];
            const origin = operationOriginPath(cell, node, inset, primaryOutlinedNodeKeys);
            return origin.path ? [{ nodeKey, node, origin }] : [];
          });
          // Keep the frame for recorded results even when a visible branch
          // makes its separate operation-to-result stroke redundant.
          if (originLinks.length === 0) return null;
          const operationClassName = marker.isIdentityBoundary
            ? "is-identity-boundary"
            : "is-related";
          return (
            <g
              key={`${marker.operationId}:${marker.relation}`}
              data-trace-kind={branchKind(directOperations.has(marker.operationId))}
              className={operationClassName}
              data-identity-boundary={marker.isIdentityBoundary ? "true" : undefined}
            >
              <title>
                {marker.isIdentityBoundary
                  ? `${marker.operationId} · identity boundary (${marker.identityBoundaryRelations.join(", ")}) · ${marker.evidence} · ${marker.sourceField}`
                  : `${marker.operationId} · related lineage (${marker.relation}) · ${marker.evidence} · ${marker.sourceField}`}
              </title>
              <g pointerEvents="none">
                  <rect
                className="context-unit-provenance-operation-cell-frame"
                data-operation-id={marker.operationId}
                style={{ stroke: (() => {
                  // Fallback links exclude nodes already connected by a trace edge.
                  // Use that edge's source, matching the color of the visible line.
                  const edges = Array.from(trace.edgeIds)
                    .map(id => graph.edgesById.get(id))
                    .filter(edge => edge?.operationId === marker.operationId && edge.relation !== "continuity");
                  const edge = edges.find(edge => edge && trace.identityEdgeIds.has(edge.id)) ?? edges[0];
                  const node = (edge && graph.nodesByKey.get(edge.sourceKey)) ??
                    [...marker.adjacentNodeKeys, ...marker.truncatedNodeKeys]
                      .map(key => graph.nodesByKey.get(key)).find(Boolean);
                  return node ? ROLE_TRACE_COLORS[node.role] : "#202020";
                })() }}
                {...operationFrameBounds(incomingCards, cell, inset)}
                rx={1.8}
              />
                </g>
              {originLinks.map(({ nodeKey, node, origin }) => {
                if (hasVisibleOperationBranch(trace, cell, nodeKey)) return null;
                return (
                  <path
                    className="context-unit-provenance-operation-origin-link"
                    data-operation-id={marker.operationId}
                    data-provenance-relation={marker.relation}
                    data-target-unit-id={node.stableId}
                    data-link-ports={origin.ports}
                    key={nodeKey}
                    d={origin.path}
                    style={{ stroke: ROLE_TRACE_COLORS[node.role] }}
                  />
                );
              })}
            </g>
          );
        })}
      </g>
      <g className="context-unit-provenance-highlight-inputs">
        {trace.inputMarkers.map((marker) => (
          <rect
            key={marker.markerId}
            data-trace-kind={branchKind(directInputs.has(marker.markerId))}
            x={marker.x - 2.2}
            y={marker.y - 1.7}
            width={4.4}
            height={3.4}
            rx={0.8}
          >
            <title>{`${marker.unitId} · input to ${marker.operationId}`}</title>
          </rect>
        ))}
      </g>
      <g className="context-unit-provenance-highlight-usages">
        {Array.from(trace.usageOperationIds).flatMap((operationId) => {
          const cell = graph.operationCellById?.get(operationId);
          if (!cell) return [];
          const markerX = cell.x + cell.width / 2;
          const markerY = cell.y + 5;
          return [(
            <g
              key={operationId}
              data-trace-kind={branchKind(directTrace.usageOperationIds.has(operationId))}
              data-usage-operation-id={operationId}
              transform={`translate(${markerX} ${markerY})`}
            >
              <title>{`${operationId} uses this unit as operation input; usage is not lineage.`}</title>
              <path
                className="context-unit-provenance-usage-triangle"
                style={{ fill: usageColors.get(operationId), stroke: usageColors.get(operationId) }}
                d="M-3,-1.8 L3,-1.8 L0,2.4 Z"
              />
            </g>
          )];
        })}
      </g>
      <g className="context-unit-provenance-highlight-removals">
        {trace.removalMarkers.map((marker) => (
          <g data-trace-kind={branchKind(directRemovals.has(marker.markerId))} key={marker.markerId} transform={`translate(${marker.x} ${marker.y})`}>
            <title>
              {`Removed${marker.operationId ? ` by ${marker.operationId}` : ""} before ${marker.afterStateId}`}
            </title>
            <path d="M-2.6,-2.6 L2.6,2.6 M2.6,-2.6 L-2.6,2.6" />
          </g>
        ))}
      </g>
      <g className="context-unit-provenance-highlight-units">
        {Array.from(renderedTrace.nodeKeys).map((nodeKey) => {
          if (successors.reached.has(nodeKey) || outgoingNodeKeys.has(nodeKey)) return null;
          const node = graph.nodesByKey.get(nodeKey);
          if (!node) return null;
          const isSource = startNodeKeys.has(nodeKey);
          const isIdentity = renderedTrace.identityNodeKeys.has(nodeKey);
          const className = [
            isIdentity ? "is-identity" : "is-related",
            isSource ? "is-source" : "",
          ].filter(Boolean).join(" ");
          if (node.unchanged) {
            if (!isSource) return null;
            const markerHeight = Math.max(1.8, Math.min(3, node.x2 - node.x1));
            return (
              <rect
                key={node.key}
                data-trace-kind={branchKind(directNodes.has(nodeKey))}
                className={className}
                data-lineage-identity={isIdentity ? "self" : "related"}
                style={{ stroke: ROLE_TRACE_COLORS[node.role], fill: "none" }}
                data-highlighted-unit-id={node.stableId}
                data-highlighted-state-id={node.stateId}
                x={node.x1 - 0.7}
                y={node.centerY - markerHeight / 2}
                width={node.x2 - node.x1 + 1.4}
                height={markerHeight}
                rx={markerHeight / 2}
              />
            );
          }
          return (
            <rect
              key={node.key}
                data-trace-kind={branchKind(directNodes.has(nodeKey))}
              className={className}
              data-lineage-identity={isIdentity ? "self" : "related"}
              style={{ stroke: ROLE_TRACE_COLORS[node.role], fill: "none" }}
                data-highlighted-unit-id={node.stableId}
              data-highlighted-state-id={node.stateId}
              x={node.x1 - 0.7}
              y={node.y + node.verticalInset - 0.7}
              width={node.x2 - node.x1 + 1.4}
              height={node.visualHeight + 1.4}
              rx={2.1}
            />
          );
        })}
      </g>
      <g className="context-unit-provenance-card-incoming-units">
        {Array.from(incomingBorders.values()).map(({ glyph, color, priority }) => (
          <rect
            key={glyph.key}
            data-card-incoming-unit={glyph.unitId}
            data-card-incoming-glyph={glyph.key}
            data-trace-kind={priority < 2 ? "global-member" : branchKind(directGlyphKeys.has(glyph.key))}
            x={glyph.x - 0.7} y={glyph.y - 0.7}
            width={glyph.width + 1.4} height={glyph.height + 1.4}
            rx={1.6} fill="none" stroke={color} strokeWidth={1.35}
            vectorEffect="non-scaling-stroke"
          />
        ))}
      </g>
      {startNode && (trace.outsideBeforeCount > 0 || trace.outsideAfterCount > 0) && (
        <g className="context-unit-provenance-highlight-boundaries">
          {trace.outsideBeforeCount > 0 && (
            <text x={3} y={Math.max(8, startNode.centerY - 5)}>
              {`← ${trace.outsideBeforeCount} outside range`}
            </text>
          )}
          {trace.outsideAfterCount > 0 && (
            <text
              x={width - 3}
              y={Math.max(8, startNode.centerY - 5)}
              textAnchor="end"
            >
              {`${trace.outsideAfterCount} outside range →`}
            </text>
          )}
        </g>
      )}
      <g className="context-unit-provenance-focus-markers" pointerEvents="none">
        {Array.from(startNodeKeys).map((nodeKey) => {
          const node = graph.nodesByKey.get(nodeKey);
          if (!node) return null;
          const glyph = successors.reached.get(nodeKey)?.glyph;
          // A flipped card must anchor to its visible block, never the hidden
          // detail position. Filtered/missing block glyphs stay hidden.
          if (!glyph && incomingCards.some((card) => card.agentId === node.agentId &&
            ((card.startStateIndex !== undefined && card.endStateIndex !== undefined &&
              node.stateIndex >= card.startStateIndex && node.stateIndex <= card.endStateIndex) ||
              ((node.x1 + node.x2) / 2 >= card.regionLeft &&
                (node.x1 + node.x2) / 2 <= card.regionRight)))) return null;
          if (!glyph && !renderedTrace.nodeKeys.has(nodeKey)) return null;
          const bounds = nodeHighlightBounds(node, primaryOutlinedNodeKeys);
          const x = Math.min(width - 5, (glyph ? glyph.x + glyph.width : bounds.right) + 3);
          const y = Math.max(5, (glyph ? glyph.y : bounds.top) - 2);
          return (
            <g key={nodeKey} transform={`translate(${x} ${y})`}
              data-focus-unit-id={node.stableId} data-focus-state-id={node.stateId}
              data-focus-agent-id={node.agentId}>
              <title>{`Current focus · ${node.stableId} · ${node.agentId} · ${node.stateId}`}</title>
              <path d="M0,-4.5 L1.32,-1.82 L4.28,-1.39 L2.14,0.70 L2.65,3.64 L0,2.25 L-2.65,3.64 L-2.14,0.70 L-4.28,-1.39 L-1.32,-1.82 Z" />
            </g>
          );
        })}
      </g>
      {missingMarkers}
    </svg>
  );
}

interface UnitActionFrame extends IndexedAction {
  x: number;
  width: number;
  y: number;
  rowHeight: number;
  deltaGroups: ActionUnitGroups;
  operationCells: readonly {
    operationId: string;
    operation: ProvenanceOperation;
    x: number;
    width: number;
    failed: boolean;
    external: boolean;
  }[];
}

interface UnitActionCardLayerProps {
  onSelectOperation?: (operationId: string) => void;
  onHoverOperation: (operation: ProvenanceOperation | null, point: { clientX: number; clientY: number }) => void;
  frames: readonly UnitActionFrame[];
  flippedActionIds: ReadonlySet<string>;
  canvasWidth: number;
  onToggleFlippedAction: (actionId: string) => void;
  onHoverUnit: (target: ContextUnitActionHighlightTarget | null) => void;
  onSelectUnit: (
    target: ContextUnitActionHighlightTarget,
    additive: boolean,
    menuPoint?: { clientX: number; clientY: number },
  ) => void;
}

const desiredUnitActionCardWidth = (action: UnitActionFrame) => {
  const cardHeight = Math.max(
    0.5,
    action.rowHeight - ACTION_CARD_INSET * 2,
  );
  const cardPadding = Math.min(3, action.width * 0.1);
  const cardTitle =
    action.title.trim() || action.summary.trim() || action.id;
  const lineHeight = 13.5;
  const lineCount = Math.max(
    1,
    Math.floor((cardHeight - cardPadding * 2) / lineHeight),
  );
  const longestTokenWidth = Math.max(
    0,
    ...cardTitle.split(/\s+/).map(estimatedTextWidth),
  );
  const desiredCopyWidth = Math.max(
    150,
    longestTokenWidth + 16,
    estimatedTextWidth(cardTitle) / lineCount + 16,
  );
  const deltaLayout = calculateActionDeltaLayout(
    action.deltaGroups,
    Math.max(18, cardHeight - 8),
    ACTION_CARD_UNIT_SIZE,
  );
  return (
    cardPadding * 2 + desiredCopyWidth +
    (deltaLayout.totalWidth > 0 ? 5 : 0) + deltaLayout.totalWidth
  );
};

/**
 * Keeps card hover state below the frozen Unit scene so expanding one card does
 * not rebuild the state matrix, unit geometry, or batched paint layers.
 */
const UnitActionCardLayer = memo(function UnitActionCardLayer({
  onSelectOperation,
  onHoverOperation,
  frames,
  flippedActionIds,
  canvasWidth,
  onToggleFlippedAction,
  onHoverUnit,
  onSelectUnit,
}: UnitActionCardLayerProps) {
  const { showOperationMenu } = useIntroduction();
  const [hoveredActionCardId, setHoveredActionCardId] = useState<string | null>(
    null,
  );
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelPendingHover = useCallback(() => {
    if (hoverTimerRef.current === null) return;
    clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = null;
  }, []);
  const scheduleHover = useCallback(
    (actionId: string) => {
      cancelPendingHover();
      if (hoveredActionCardId === actionId) return;
      hoverTimerRef.current = setTimeout(() => {
        hoverTimerRef.current = null;
        setHoveredActionCardId(actionId);
      }, ACTION_CARD_HOVER_DELAY_MS);
    },
    [cancelPendingHover, hoveredActionCardId],
  );
  const toggleAction = useCallback(
    (actionId: string) => {
      cancelPendingHover();
      setHoveredActionCardId(null);
      onToggleFlippedAction(actionId);
    },
    [cancelPendingHover, onToggleFlippedAction],
  );

  useEffect(
    () => () => {
      cancelPendingHover();
    },
    [cancelPendingHover],
  );
  useEffect(() => {
    if (
      hoveredActionCardId &&
      !flippedActionIds.has(hoveredActionCardId)
    ) {
      setHoveredActionCardId(null);
    }
  }, [flippedActionIds, hoveredActionCardId]);

  const expandedCardGeometryById = new Map<
    string,
    { x: number; width: number }
  >();
  const framesByRow = new Map<number, UnitActionFrame[]>();
  frames.forEach((frame) => {
    const rowFrames = framesByRow.get(frame.y) ?? [];
    rowFrames.push(frame);
    framesByRow.set(frame.y, rowFrames);
  });
  framesByRow.forEach((rowFrames) => {
    const orderedFrames = [...rowFrames].sort(
      (first, second) => first.x - second.x,
    );
    let occupiedRight = LEFT + ACTION_CARD_INSET;
    orderedFrames.forEach((action, index) => {
      const originalRight = action.x + action.width;
      let geometry = { x: action.x, width: action.width };
      if (flippedActionIds.has(action.id)) {
        const nextFrame = orderedFrames[index + 1];
        const rightBoundary = Math.min(
          canvasWidth - RIGHT - ACTION_CARD_INSET,
          nextFrame
            ? nextFrame.x - ACTION_CARD_EXPANSION_GAP
            : Number.POSITIVE_INFINITY,
        );
        const requiredExpansion = Math.max(
          0,
          desiredUnitActionCardWidth(action) - action.width,
        );
        const rightExpansion = Math.min(
          requiredExpansion,
          Math.max(0, rightBoundary - originalRight),
        );
        const leftExpansion = Math.min(
          requiredExpansion - rightExpansion,
          Math.max(0, action.x - occupiedRight),
        );
        geometry = {
          x: action.x - leftExpansion,
          width: action.width + leftExpansion + rightExpansion,
        };
      }
      expandedCardGeometryById.set(action.id, geometry);
      occupiedRight = Math.max(
        occupiedRight,
        geometry.x + geometry.width + ACTION_CARD_EXPANSION_GAP,
      );
    });
  });

  return (
    <g className="context-action-card-top-layer">
      {[...frames]
        .sort(
          (first, second) =>
            Number(first.id === hoveredActionCardId) -
            Number(second.id === hoveredActionCardId),
        )
        .map((action) => {
          const isFlipped = flippedActionIds.has(action.id);
          const handleSize = Math.min(7, Math.max(4, action.width - 1));
          const handleX = action.x + 0.5;
          const handleY =
            action.y +
            Math.max(
              0.5,
              action.rowHeight - handleSize - ACTION_CARD_INSET - 0.75,
            );
          if (!isFlipped) {
            return action.width >= 5 ? (
              <g
                className="context-action-flip-handle"
                key={`${action.id}-flip-handle`}
                role="button"
                tabIndex={0}
                aria-label={`Show action card for ${action.title}`}
                onMouseMove={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  toggleAction(action.id);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    toggleAction(action.id);
                  }
                }}
              >
                <rect
                  x={handleX}
                  y={handleY}
                  width={handleSize}
                  height={handleSize}
                  rx={1.4}
                />
                <text
                  x={handleX + handleSize / 2}
                  y={handleY + handleSize / 2 + 1.8}
                  textAnchor="middle"
                >
                  ↻
                </text>
                <title>{`Show ${action.title} as an action card`}</title>
              </g>
            ) : null;
          }

          const cardX = action.x;
          const cardY = action.y + ACTION_CARD_INSET;
          const cardWidth = action.width;
          const cardHeight = Math.max(
            0.5,
            action.rowHeight - ACTION_CARD_INSET * 2,
          );
          const cardPadding = Math.min(3, cardWidth * 0.1);
          const cardTitle =
            action.title.trim() || action.summary.trim() || action.id;
          const compactDisplayMode =
            cardWidth < ACTION_CARD_ICON_ONLY_MAX_WIDTH ? "icon" : "summary";
          const compactLineHeight = 12.5;
          const compactLineCount = Math.max(
            1,
            Math.floor(
              (cardHeight - cardPadding * 2) / compactLineHeight,
            ),
          );
          const deltaLayout = calculateActionDeltaLayout(
            action.deltaGroups,
            Math.max(18, cardHeight - 8),
            ACTION_CARD_UNIT_SIZE,
          );
          const expandedGap = 5;
          const expandedLineHeight = 13.5;
          const expandedLineCount = Math.max(
            1,
            Math.floor(
              (cardHeight - cardPadding * 2) / expandedLineHeight,
            ),
          );
          const isHovered = hoveredActionCardId === action.id;
          const expandedGeometry = expandedCardGeometryById.get(action.id) ?? {
            x: cardX,
            width: cardWidth,
          };
          const activeCardX = expandedGeometry.x;
          const activeCardWidth = expandedGeometry.width;
          const cardTranslationX = activeCardX - cardX;
          const cardTransform = `translateX(${cardTranslationX}px)`;
          const isSpatiallyExpanded =
            activeCardX !== cardX || activeCardWidth !== cardWidth;
          const activeContentWidth = Math.max(
            1,
            activeCardWidth - cardPadding * 2,
          );
          const blocksFit = activeContentWidth >= deltaLayout.totalWidth;
          const showStructuredContent = blocksFit;
          const widthAfterBlocks = Math.max(
            0,
            activeContentWidth - deltaLayout.totalWidth,
          );
          const structuredContentGap = showStructuredContent && deltaLayout.totalWidth > 0
            ? Math.min(expandedGap, widthAfterBlocks)
            : 0;
          const activeCopyWidth = Math.max(
            0,
            widthAfterBlocks - structuredContentGap,
          );
          const showCardText =
            isSpatiallyExpanded || isHovered || compactDisplayMode !== "icon";
          const renderCardContent = showStructuredContent || showCardText;

          return (
            <g
              className={`context-action-card-overlay${isHovered ? " is-hovered" : ""}`}
              key={`${action.id}-card`}
              data-action-id={action.id}
              data-agent-id={action.agentId}
              data-unit-region-left={action.x - 0.75}
              data-unit-region-right={action.x + action.width + 0.75}
              data-start-state-index={action.startOperationIndex}
              data-end-state-index={action.endOperationIndex + 1}
              role="button"
              tabIndex={0}
              aria-expanded={isSpatiallyExpanded || isHovered}
              aria-label={`Hide action card for ${action.title}`}
              onMouseMove={(event) => {
                event.stopPropagation();
                const target = event.target as Element | null;
                const glyph = target?.closest<HTMLElement>(
                  "[data-unit-id][data-agent-id]",
                );
                if (!glyph || !event.currentTarget.contains(glyph)) {
                  const svg = event.currentTarget.ownerSVGElement;
                  const inverse = svg?.getScreenCTM()?.inverse();
                  const position = inverse ? new DOMPoint(event.clientX, event.clientY).matrixTransform(inverse) : null;
                  const operation = position ? findCardOperationAtPoint(
                    action.operationCells, position.x, position.y, cardY, cardHeight,
                  ) : null;
                  onHoverOperation(operation, event);
                  return;
                }
                const agentId = glyph.dataset.agentId;
                const unitId = glyph.dataset.unitId;
                if (!agentId || !unitId) {
                  onHoverUnit(null);
                  return;
                }
                onHoverUnit({
                  agentId,
                  unitId,
                  deltaStatus: glyph.dataset.deltaStatus,
                  startStateIndex: action.startOperationIndex,
                  endStateIndex: action.endOperationIndex + 1,
                });
              }}
              onContextMenu={(event) => {
                const glyph = (event.target as Element).closest<HTMLElement>("[data-unit-id][data-agent-id]");
                if (!glyph?.dataset.unitId || !glyph.dataset.agentId) {
                  const inverse = event.currentTarget.ownerSVGElement?.getScreenCTM()?.inverse();
                  const point = inverse ? new DOMPoint(event.clientX, event.clientY).matrixTransform(inverse) : null;
                  const operation = point ? findCardOperationAtPoint(action.operationCells, point.x, point.y, cardY, cardHeight) : undefined;
                  if (operation) { event.preventDefault(); event.stopPropagation(); onHoverOperation(null, event); showOperationMenu(operation.operation_id, event); }
                  return;
                }
                event.preventDefault();
                event.stopPropagation();
                onSelectUnit({ agentId: glyph.dataset.agentId, unitId: glyph.dataset.unitId,
                  startStateIndex: action.startOperationIndex, endStateIndex: action.endOperationIndex + 1,
                }, false, event);
              }}
              onMouseEnter={() => scheduleHover(action.id)}
              onMouseLeave={() => {
                cancelPendingHover();
                onHoverUnit(null);
                setHoveredActionCardId((current) =>
                  current === action.id ? null : current,
                );
              }}
              onFocus={() => {
                cancelPendingHover();
                setHoveredActionCardId(action.id);
              }}
              onBlur={() => {
                cancelPendingHover();
                setHoveredActionCardId((current) =>
                  current === action.id ? null : current,
                );
              }}
              onClick={(event) => {
                event.stopPropagation();
                const target = event.target as Element | null;
                const glyph = target?.closest<HTMLElement>(
                  "[data-unit-id][data-agent-id]",
                );
                if (glyph && event.currentTarget.contains(glyph)) {
                  const agentId = glyph.dataset.agentId;
                  const unitId = glyph.dataset.unitId;
                  if (agentId && unitId) {
                    onSelectUnit(
                      {
                        agentId,
                        unitId,
                        startStateIndex: action.startOperationIndex,
                        endStateIndex: action.endOperationIndex + 1,
                      },
                      event.metaKey || event.ctrlKey || event.shiftKey,
                    );
                    return;
                  }
                }
                const inverse = event.currentTarget.ownerSVGElement?.getScreenCTM()?.inverse();
                const position = inverse ? new DOMPoint(event.clientX, event.clientY).matrixTransform(inverse) : null;
                const operation = position ? findCardOperationAtPoint(
                  action.operationCells, position.x, position.y, cardY, cardHeight,
                ) : null;
                if (operation) {
                  onSelectOperation?.(operation.operation_id);
                  return;
                }
                toggleAction(action.id);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  toggleAction(action.id);
                }
              }}
            >
              <rect
                className="context-action-card-resizable context-action-card-surface"
                data-global-card={action.agentId === GLOBAL_ACTION_AGENT_ID}
                x={cardX}
                y={cardY}
                width={activeCardWidth}
                height={cardHeight}
                rx={isHovered ? 3 : 2.2}
                fill="#FFFFFF"
                fillOpacity={0.82}
                data-action-status={action.status}
                style={{
                  width: `${activeCardWidth}px`,
                  transform: cardTransform,
                }}
              />
              {action.operationCells.filter(cell => action.agentId !== GLOBAL_ACTION_AGENT_ID || cell.external).map((operationCell) => {
                const operationCellMeta = EXECUTING_OPERATION_CELL_META.active;
                return (
                  <rect
                    className="context-action-card-operation-cell"
                    data-external-operation={operationCell.external}
                    key={`${action.id}-${operationCell.operationId}-cell`}
                    data-operation-id={operationCell.operationId}
                    data-operation-failed={
                      operationCell.failed ? "true" : undefined
                    }
                    x={operationCell.x + 0.3}
                    y={cardY + 0.65}
                    width={Math.max(0, operationCell.width - 0.6)}
                    height={Math.max(0, cardHeight - 1.3)}
                    rx={1.15}
                    fill={operationCellMeta.background}
                    fillOpacity={0.58}
                    pointerEvents="none"
                  />
                );
              })}
              {action.agentId !== GLOBAL_ACTION_AGENT_ID && action.operationCells.map(operationCell => {
                const size = Math.min(7, Math.max(0.2, operationCell.width - 0.8));
                return <OperationCellWatermark key={`${operationCell.operationId}-watermark`}
                  operationType={effectiveOperationType(operationCell.operation)}
                  failed={operationCell.failed}
                  cx={operationCell.x + operationCell.width / 2}
                  cy={cardY + cardHeight - size / 2 - 1.5}
                  size={size}
                />;
              })}
              {renderCardContent && activeContentWidth >= 3 && cardHeight >= 8 && (
                <foreignObject
                  className="context-action-card-resizable context-action-card-content-object"
                  x={cardX + cardPadding}
                  y={cardY + cardPadding}
                  width={activeContentWidth}
                  height={Math.max(1, cardHeight - cardPadding * 2)}
                  pointerEvents="auto"
                  style={{
                    width: `${activeContentWidth}px`,
                    transform: cardTransform,
                  }}
                >
                  <div
                    className={`context-action-card-content-layout${showStructuredContent ? " is-expanded" : ""}`}
                    style={
                      showStructuredContent
                        ? {
                            gridTemplateColumns: `${deltaLayout.totalWidth}px ${activeCopyWidth}px`,
                            gap: structuredContentGap,
                          }
                        : undefined
                    }
                  >
                    {showStructuredContent ? (
                      <ActionCardContent
                        title={cardTitle}
                        actionId={action.id}
                        agentId={action.agentId}
                        groups={action.deltaGroups}
                        deltaLayout={deltaLayout}
                        titleLineCount={expandedLineCount}
                        onUnitClick={(unitId, additive, deltaStatus) =>
                          onSelectUnit({
                            agentId: action.agentId,
                            unitId,
                            deltaStatus,
                            startStateIndex: action.startOperationIndex,
                            endStateIndex: action.endOperationIndex + 1,
                          }, additive)
                        }
                      />
                    ) : (
                      <div
                        className="context-action-card-title"
                        style={{
                          WebkitLineClamp: compactLineCount,
                          paddingRight: cardWidth >= 12 ? 5 : 0,
                        }}
                      >
                        {cardTitle}
                      </div>
                    )}
                  </div>
                </foreignObject>
              )}
              {!isHovered &&
                !isSpatiallyExpanded &&
                compactDisplayMode === "icon" && (
                <text
                  className="context-action-card-expand-hint"
                  x={cardX + cardWidth / 2}
                  y={cardY + cardHeight / 2 + 2}
                  textAnchor="middle"
                >
                  ›
                </text>
              )}
            </g>
          );
        })}
    </g>
  );
});

const parseJsonObject = (value: string | undefined) => {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

interface MessageReceiverReference {
  value: string;
  requestedOnly: boolean;
}

const requestedMessageTargets = (operation: ProvenanceOperation) => {
  const envelope = parseJsonObject(operation.input.content);
  const payload =
    envelope?.payload && typeof envelope.payload === "object"
      ? (envelope.payload as Record<string, unknown>)
      : null;
  const rawArguments = payload?.arguments;
  const args =
    typeof rawArguments === "string"
      ? parseJsonObject(rawArguments)
      : rawArguments && typeof rawArguments === "object"
        ? (rawArguments as Record<string, unknown>)
        : null;
  if (!args) return [];

  return [
    args.target,
    args.receiver,
    args.recipient,
    args.target_agent_id,
    args.task_name,
  ].filter(
    (value): value is string =>
      typeof value === "string" && value.length > 0,
  );
};

const messageReceiverReferences = (
  operation: ProvenanceOperation,
): MessageReceiverReference[] => {
  const deliveredReceiverIds = Array.from(
    new Set(
      operation.context_effects
        .filter(
          (effect) =>
            effect.effect_type === "add_information_to_agent" &&
            effect.target_agent_id !== operation.actor_agent_id,
        )
        .map((effect) => effect.target_agent_id),
    ),
  );
  if (deliveredReceiverIds.length > 0) {
    return deliveredReceiverIds.map((value) => ({
      value,
      requestedOnly: false,
    }));
  }

  return Array.from(new Set(requestedMessageTargets(operation))).map(
    (value) => ({
      value,
      requestedOnly: true,
    }),
  );
};

const FAILURE_DIAGNOSTIC_FLAGS = new Set([
  "wrong_routing",
  "operation_failed",
  "tool_error",
  "routing_failed",
  "timeout",
  "permission_denied",
]);

const isFailedOperation = (operation: ProvenanceOperation) => {
  if (
    operation.diagnostic_flags.some((flag) =>
      FAILURE_DIAGNOSTIC_FLAGS.has(flag.toLowerCase()),
    )
  ) {
    return true;
  }

  const outputText = [operation.output.summary, operation.output.content]
    .filter(Boolean)
    .join("\n");
  return [
    /status\s*[=:]\s*failed\b/i,
    /(?:process exited with code|exit code:)\s*[1-9]\d*/i,
    /command failed with exit code\s*[1-9]\d*/i,
    /["']type["']\s*:\s*["']error["']/i,
    /\b(?:timed out|permission denied)\b/i,
  ].some((pattern) => pattern.test(outputText));
};

// True when an operation dispatches a peer message, whether as a dedicated
// message_send op or as a send_to_agent effect riding on a model/tool call.
const operationSendsMessage = (operation: ProvenanceOperation) =>
  operation.operation_type === "message_send" ||
  operation.context_effects.some(
    (effect) => effect.effect_type === "send_to_agent",
  );

// The glyph an operation should render as: an effect-encoded send is shown with
// the same "Message" glyph as a first-class message_send op.
const effectiveOperationType = (
  operation: ProvenanceOperation,
): ProvenanceOperation["operation_type"] =>
  operationSendsMessage(operation) ? "message_send" : operation.operation_type;

export function OperationTypeIcon({
  operationType,
  operationId,
  cx,
  cy,
  diameter,
}: {
  operationType: ProvenanceOperation["operation_type"];
  operationId?: string;
  cx: number;
  cy: number;
  diameter: number;
}) {
  const radius = diameter / 2;
  const glyphStrokeWidth = Math.max(0.32, diameter * 0.075);
  const showGlyph = diameter >= 4.8;
  const { label, color } = OPERATION_META[operationType];
  const accessibleLabel = operationId ? `${operationId}: ${label}` : label;

  return (
    <g
      className="operation-type-icon"
      data-operation-id={operationId}
      data-operation-type={operationType}
      role="img"
      aria-label={accessibleLabel}
    >
      <title>{operationId ? `${operationId} · ${label}` : label}</title>
      {operationType === "model_call" && (
        <>
          <circle cx={cx} cy={cy} r={radius} fill={color} />
          {showGlyph && (
            <g stroke="#FFFFFF" strokeWidth={glyphStrokeWidth}>
              <path
                d={`M${cx - diameter * 0.2},${cy + diameter * 0.16} L${cx},${cy - diameter * 0.2} L${cx + diameter * 0.2},${cy + diameter * 0.16} Z`}
                fill="none"
                strokeLinejoin="round"
              />
              <circle
                cx={cx}
                cy={cy - diameter * 0.2}
                r={diameter * 0.065}
                fill="#FFFFFF"
                stroke="none"
              />
              <circle
                cx={cx - diameter * 0.2}
                cy={cy + diameter * 0.16}
                r={diameter * 0.065}
                fill="#FFFFFF"
                stroke="none"
              />
              <circle
                cx={cx + diameter * 0.2}
                cy={cy + diameter * 0.16}
                r={diameter * 0.065}
                fill="#FFFFFF"
                stroke="none"
              />
            </g>
          )}
        </>
      )}
      {operationType === "tool_call" && (
        <>
          <rect
            x={cx - radius}
            y={cy - radius}
            width={diameter}
            height={diameter}
            rx={diameter * 0.2}
            fill={color}
          />
          {showGlyph && (
            <g
              fill="none"
              stroke="#FFFFFF"
              strokeWidth={glyphStrokeWidth}
              strokeLinecap="round"
            >
              <path
                d={`M${cx - diameter * 0.2},${cy + diameter * 0.2} L${cx + diameter * 0.18},${cy - diameter * 0.18}`}
              />
              <circle
                cx={cx - diameter * 0.2}
                cy={cy + diameter * 0.2}
                r={diameter * 0.085}
              />
              <path
                d={`M${cx + diameter * 0.11},${cy - diameter * 0.23} L${cx + diameter * 0.24},${cy - diameter * 0.1}`}
              />
            </g>
          )}
        </>
      )}
      {operationType === "message_send" && (
        <>
          <path
            d={`M${cx},${cy - radius} L${cx + radius},${cy} L${cx},${cy + radius} L${cx - radius},${cy} Z`}
            fill={color}
          />
          {showGlyph && (
            <g
              fill="none"
              stroke="#FFFFFF"
              strokeWidth={glyphStrokeWidth}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect
                x={cx - diameter * 0.25}
                y={cy - diameter * 0.16}
                width={diameter * 0.5}
                height={diameter * 0.32}
                rx={diameter * 0.035}
              />
              <path
                d={`M${cx - diameter * 0.25},${cy - diameter * 0.14} L${cx},${cy + diameter * 0.03} L${cx + diameter * 0.25},${cy - diameter * 0.14}`}
              />
            </g>
          )}
        </>
      )}
    </g>
  );
}

type ContextScenePointerHit =
  | {
      type: "unit";
      unit: LocalContextUnit;
      stableId: string;
      stateId: string;
      agentId: string;
      owner: string;
    }
  | {
      type: "operation";
      operation: ProvenanceOperation;
      stateId: string;
      owner: string;
    };

interface UnitSceneInteractionProps {
  showDerivations: boolean;
  missingMarkers?: ReactNode;
  onOperationSelect?: (operationId: string) => void;
  onFocusedUnitsChange?: (units: readonly ContextUnitHighlightTarget[]) => void;
  layout: ContextProvenanceFrameLayout;
  revision: object;
  containerRef: RefObject<HTMLDivElement | null>;
  agentById: ReadonlyMap<string, ProvenanceAgentDescription>;
  provenanceGraph: ContextUnitProvenanceGraph;
  width: number;
  height: number;
  selectedUnits: readonly ContextUnitHighlightTarget[];
  onSelectedUnitsChange: (
    selectedUnits: readonly ContextUnitHighlightTarget[],
  ) => void;
  resolvePointerHit: (
    event: ReactMouseEvent<SVGSVGElement>,
  ) => ContextScenePointerHit | undefined;
  renderSvg: (handlers: {
    onSelectActionOperation: (operationId: string) => void;
    onHoverActionOperation: UnitActionCardLayerProps["onHoverOperation"];
    onMouseMove: (event: ReactMouseEvent<SVGSVGElement>) => void;
    onMouseLeave: () => void;
    onClick: (event: ReactMouseEvent<SVGSVGElement>) => void;
    onContextMenu: (event: ReactMouseEvent<SVGSVGElement>) => void;
    onHoverActionUnit: (target: ContextUnitActionHighlightTarget | null) => void;
    onSelectActionUnit: (
      target: ContextUnitActionHighlightTarget,
      additive: boolean,
      menuPoint?: { clientX: number; clientY: number },
    ) => void;
  }) => ReactNode;
}

/**
 * Own tooltip state below the scene-building component. Hover changes therefore
 * update only this small interaction layer, while the frozen SVG and all parent
 * layout calculations retain their identities.
 */
function UnitSceneInteraction({
  showDerivations,
  missingMarkers,
  onOperationSelect,
  onFocusedUnitsChange,
  layout,
  revision,
  containerRef,
  agentById,
  provenanceGraph,
  width,
  height,
  selectedUnits,
  onSelectedUnitsChange,
  resolvePointerHit,
  renderSvg,
}: UnitSceneInteractionProps) {
  const { showMenu, menuOpen } = useUnitDetail();
  const [hoveredUnit, setHoveredUnit] = useState<HoveredContextUnit | null>(null);
  const { showOperationMenu } = useIntroduction();
  const [hoveredOperation, setHoveredOperation] =
    useState<HoveredOperation | null>(null);
  const [hoveredActionUnitKey, setHoveredActionUnitKey] = useState<
    string | null
  >(null);
  const hoveredUnitRef = useRef<HoveredContextUnit | null>(null);
  const hoveredOperationRef = useRef<HoveredOperation | null>(null);
  const selectedUnitsRef = useRef(selectedUnits);
  const onOperationSelectRef = useRef(onOperationSelect);
  onOperationSelectRef.current = onOperationSelect;
  const selectOperation = useCallback((operationId: string) => onOperationSelectRef.current?.(operationId), []);
  const onSelectedUnitsChangeRef = useRef(onSelectedUnitsChange);
  selectedUnitsRef.current = selectedUnits;
  onSelectedUnitsChangeRef.current = onSelectedUnitsChange;

  const clearHoveredUnit = useCallback(() => {
    hoveredUnitRef.current = null;
    setHoveredUnit(null);
  }, []);
  const clearHoveredOperation = useCallback(() => {
    hoveredOperationRef.current = null;
    setHoveredOperation(null);
  }, []);
  const clearHover = useCallback(() => {
    clearHoveredUnit();
    clearHoveredOperation();
    setHoveredActionUnitKey(null);
  }, [clearHoveredOperation, clearHoveredUnit]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    container.addEventListener("scroll", clearHover, { passive: true });
    return () => container.removeEventListener("scroll", clearHover);
  }, [containerRef, clearHover]);

  const clearLocalHover = useCallback(() => {
    clearHoveredUnit();
    clearHoveredOperation();
    setHoveredActionUnitKey(null);
  }, [clearHoveredOperation, clearHoveredUnit]);

  const handleHoverActionUnit = useCallback((
    target: ContextUnitActionHighlightTarget | null,
  ) => {
    clearHoveredUnit();
    clearHoveredOperation();
    const nextKey = target
      ? contextUnitActionHighlightTargetKey(provenanceGraph, target)
      : null;
    setHoveredActionUnitKey((current) => current === nextKey ? current : nextKey);
  }, [clearHoveredOperation, clearHoveredUnit, provenanceGraph]);

  const selectOccurrence = useCallback((
    target: ContextUnitHighlightTarget | null,
    additive: boolean,
  ) => {
    const next = updateContextUnitSelection(
      selectedUnitsRef.current,
      target,
      additive ? "toggle" : "replace",
    );
    onSelectedUnitsChangeRef.current(next);
  }, []);

  const handleSelectActionUnit = useCallback((
    target: ContextUnitActionHighlightTarget,
    additive: boolean,
    menuPoint?: { clientX: number; clientY: number },
  ) => {
    const occurrenceKey = contextUnitActionHighlightTargetKey(
      provenanceGraph,
      target,
    );
    const occurrence = occurrenceKey
      ? provenanceGraph.nodesByKey.get(occurrenceKey)
      : undefined;
    if (!occurrence) return;
    if (menuPoint) {
      showMenu({ agentId: occurrence.agentId, stateId: occurrence.stateId, unitId: occurrence.stableId }, menuPoint);
      return;
    }
    selectOccurrence({
      agentId: occurrence.agentId,
      stateId: occurrence.stateId,
      unitId: occurrence.stableId,
    }, additive);
  }, [provenanceGraph, selectOccurrence, showMenu]);

  useEffect(() => clearLocalHover(), [clearLocalHover, revision, menuOpen]);

  const calculateTooltipPosition = useCallback((
    clientX: number,
    clientY: number,
    preferredWidth: number,
    preferredHeight: number,
  ) => {
    const container = containerRef.current;
    if (!container) return null;
    const containerRect = container.getBoundingClientRect();
    const tooltipWidth = Math.min(
      preferredWidth,
      Math.max(210, containerRect.width - 16),
    );
    const left = Math.min(
      Math.max(containerRect.left + 8, clientX + 14),
      Math.max(containerRect.left + 8, containerRect.right - tooltipWidth - 8),
    );
    const top = Math.min(
      Math.max(containerRect.top + 8, clientY + 12),
      Math.max(containerRect.top + 8, containerRect.bottom - preferredHeight - 8),
    );
    return { left, top };
  }, [containerRef]);

  const handleHoverActionOperation = useCallback<UnitActionCardLayerProps["onHoverOperation"]>((operation, point) => {
    clearHoveredUnit();
    setHoveredActionUnitKey(null);
    if (!operation) { clearHoveredOperation(); return; }
    if (hoveredOperationRef.current?.operation === operation) return;
    const next = {
      operation,
      stateId: operation.before_state_id,
      owner: agentById.get(operation.actor_agent_id)?.description ?? operation.actor_agent_id,
      ...tooltipPosition(point.clientX, point.clientY, 400, 500),
    };
    hoveredOperationRef.current = next;
    setHoveredOperation(next);
  }, [agentById, clearHoveredOperation, clearHoveredUnit]);

  const handlePointerMove = useCallback((
    event: ReactMouseEvent<SVGSVGElement>,
  ) => {
    setHoveredActionUnitKey((current) => current === null ? current : null);
    const hit = resolvePointerHit(event);
    if (!hit) {
      clearHover();
      return;
    }

    if (hit.type === "unit") {
      const nextIdentity = `${hit.owner}:${hit.stateId}:${hit.stableId}`;
      const current = hoveredUnitRef.current;
      const currentIdentity = current
        ? `${current.owner}:${current.stateId}:${current.stableId}`
        : null;
      if (nextIdentity === currentIdentity) return;
      const position = calculateTooltipPosition(
        event.clientX,
        event.clientY,
        360,
        360,
      );
      if (!position) return;
      const nextHoveredUnit: HoveredContextUnit = {
        unit: hit.unit,
        stableId: hit.stableId,
        stateId: hit.stateId,
        owner: hit.owner,
        occurrenceKey: contextUnitOccurrenceKey(
          hit.agentId,
          hit.stateId,
          hit.stableId,
        ),
        ...position,
      };
      hoveredOperationRef.current = null;
      hoveredUnitRef.current = nextHoveredUnit;
      setHoveredOperation(null);
      setHoveredUnit(nextHoveredUnit);
      return;
    }

    const nextIdentity = `${hit.operation.operation_id}:${hit.stateId}:${hit.owner}`;
    const current = hoveredOperationRef.current;
    const currentIdentity = current
      ? `${current.operation.operation_id}:${current.stateId}:${current.owner}`
      : null;
    if (nextIdentity === currentIdentity && !hoveredUnitRef.current) return;
    const position = tooltipPosition(event.clientX, event.clientY, 400, 500);
    if (!position) return;
    const nextHoveredOperation: HoveredOperation = {
      operation: hit.operation,
      stateId: hit.stateId,
      owner: hit.owner,
      ...position,
    };
    hoveredUnitRef.current = null;
    hoveredOperationRef.current = nextHoveredOperation;
    setHoveredUnit(null);
    setHoveredOperation(nextHoveredOperation);
  }, [
    calculateTooltipPosition,
    clearHover,
    resolvePointerHit,
  ]);

  const handlePointerClick = useCallback((
    event: ReactMouseEvent<SVGSVGElement>,
  ) => {
    const hit = resolvePointerHit(event);
    if (hit?.type === "unit") {
      selectOccurrence({
        agentId: hit.agentId,
        stateId: hit.stateId,
        unitId: hit.stableId,
      }, event.metaKey || event.ctrlKey || event.shiftKey);
      return;
    }
    if (hit?.type === "operation") {
      selectOperation(hit.operation.operation_id);
      return;
    }
    clearHover();
    selectOccurrence(null, false);
  }, [clearHover, resolvePointerHit, selectOccurrence, selectOperation]);

  const formatAgentReference = (agentId: string) => {
    if (agentId === "HARNESS") return "Harness (HARNESS)";
    const agent = agentById.get(agentId);
    return agent ? `${agent.description} (${agentId})` : agentId;
  };
  const hoveredMessageRoute =
    hoveredOperation && operationSendsMessage(hoveredOperation.operation)
      ? {
          sender: formatAgentReference(
            hoveredOperation.operation.actor_agent_id,
          ),
          receivers: messageReceiverReferences(hoveredOperation.operation),
        }
      : null;
  const hoveredHighlightKey =
    hoveredActionUnitKey ?? hoveredUnit?.occurrenceKey ?? null;
  const activeHighlightKeys = useMemo(
    () => resolveContextUnitHighlightKeys(selectedUnits, hoveredHighlightKey)
      .filter((key) => provenanceGraph.nodesByKey.has(key)),
    [hoveredHighlightKey, provenanceGraph, selectedUnits],
  );
  const activeStartNodeKeys = useMemo(
    () => new Set(activeHighlightKeys),
    [activeHighlightKeys],
  );
  useEffect(() => {
    onFocusedUnitsChange?.(activeHighlightKeys.flatMap((key) => {
      const node = provenanceGraph.nodesByKey.get(key);
      return node ? [{ agentId: node.agentId, stateId: node.stateId, unitId: node.stableId }] : [];
    }));
  }, [activeHighlightKeys, onFocusedUnitsChange, provenanceGraph]);
  const isHighlightActive = activeHighlightKeys.length > 0;
  const [incomingCards, setIncomingCards] = useState<readonly IncomingCard[]>([]);
  useLayoutEffect(() => {
    const root = containerRef.current;
    if (!root || !isHighlightActive) return;
    let frame = 0;
    let signature = "";
    const measure = () => {
      frame = 0;
      const cards = measureIncomingCards(root);
      const next = JSON.stringify(cards);
      if (next !== signature) { signature = next; setIncomingCards(cards); }
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
    measure();
    const layer = root.querySelector(".context-action-card-top-layer");
    const observer = new MutationObserver(schedule);
    if (layer) observer.observe(layer, { childList: true, subtree: true, attributes: true });
    const resize = new ResizeObserver(schedule);
    resize.observe(root);
    layer?.addEventListener("transitionend", schedule);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect(); resize.disconnect();
      layer?.removeEventListener("transitionend", schedule);
    };
  }, [containerRef, revision, isHighlightActive]);
  // Traverse 1-hop `derivation` edges when `showDerivations` is enabled (the
  // default), bounded by `DEFAULT_UNIT_PROVENANCE_MAX_DERIVATION_HOPS` inside
  // `contextUnitProvenance.ts` to avoid multi-hop transitive hairballs.
  const activeTrace = useMemo(
    () => traceContextUnitProvenanceFromKeys(
      provenanceGraph,
      activeHighlightKeys,
      true,
      showDerivations,
    ),
    [activeHighlightKeys, provenanceGraph, showDerivations],
  );
  const activeDirectTrace = useMemo(
    () => traceContextUnitProvenanceFromKeys(
      provenanceGraph,
      activeHighlightKeys,
      false,
      showDerivations,
    ),
    [activeHighlightKeys, provenanceGraph, showDerivations],
  );
  const activeGlobalCoMemberTrace = useMemo(
    () => traceContextUnitGlobalCoMemberProvenanceFromKeys(
      provenanceGraph,
      activeHighlightKeys,
    ),
    [activeHighlightKeys, provenanceGraph],
  );
  const activeLineageEvidence = useMemo(() => {
    if (!hoveredUnit) return [];
    return [...new Set([
      ...Array.from(activeTrace.edgeIds).flatMap((edgeId) => {
        const edge = provenanceGraph.edgesById.get(edgeId);
        if (
          !edge ||
          edge.sourceKey !== hoveredUnit.occurrenceKey &&
            edge.targetKey !== hoveredUnit.occurrenceKey
        ) return [];
        return [
          `${activeTrace.identityEdgeIds.has(edgeId) ? "same unit" : "related lineage"} · ${edge.relation} · ${edge.evidence ?? "inferred"} · ${edge.sourceField ?? "reconstructed snapshots"}`,
        ];
      }),
      ...activeTrace.operationMarkers
        .filter((marker) => marker.adjacentNodeKeys.includes(hoveredUnit.occurrenceKey))
        .map((marker) =>
          marker.isIdentityBoundary
            ? `${marker.operationId} · identity boundary (${marker.identityBoundaryRelations.join(", ")}) · ${marker.evidence} · ${marker.sourceField}`
            : `${marker.operationId} · related lineage (${marker.relation}) · ${marker.evidence} · ${marker.sourceField}`
        ),
    ])];
  }, [activeTrace, hoveredUnit, provenanceGraph]);
  return (
    <ContextProvenanceFrame
      layout={layout}
      onAxisHover={clearHover}
      onAxisClick={() => {
        clearHover();
        selectOccurrence(null, false);
      }}
    >
      <FrozenUnitScene
        revision={revision}
        render={() =>
          renderSvg({
            onMouseMove: handlePointerMove,
            onMouseLeave: clearHover,
            onClick: handlePointerClick,
            onContextMenu: (event) => {
              const hit = resolvePointerHit(event);
              if (hit?.type === "operation") {
                event.preventDefault(); clearHover(); showOperationMenu(hit.operation.operation_id, event); return;
              }
              if (hit?.type !== "unit") return;
              event.preventDefault();
              showMenu({ unitId: hit.stableId, agentId: hit.agentId, stateId: hit.stateId }, event);
            },
            onHoverActionUnit: handleHoverActionUnit,
            onSelectActionOperation: selectOperation,
            onHoverActionOperation: handleHoverActionOperation,
            onSelectActionUnit: handleSelectActionUnit,
          })
        }
      />
      <svg
        className={`context-unit-provenance-scene-dimmer${
          isHighlightActive ? " is-active" : ""
        }`}
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        aria-hidden="true"
      >
        <rect x={0} y={0} width={width} height={height} />
      </svg>
      <ContextUnitProvenanceHighlightOverlay
        missingMarkers={missingMarkers}
        containerRef={containerRef}
        graph={provenanceGraph}
        startNodeKeys={activeStartNodeKeys}
        trace={activeTrace}
        directTrace={activeDirectTrace}
        coMemberTrace={activeGlobalCoMemberTrace}
        incomingCards={incomingCards}
        width={width}
        height={height}
      />
      {!menuOpen && hoveredOperation && !hoveredUnit && (
        <OperationMetadataTooltip
          operation={hoveredOperation.operation}
          owner={hoveredOperation.owner}
          left={hoveredOperation.left}
          top={hoveredOperation.top}
          messageRoute={hoveredMessageRoute ? {
            sender: hoveredMessageRoute.sender,
            receivers: hoveredMessageRoute.receivers.map((receiver) =>
              `${formatAgentReference(receiver.value)}${receiver.requestedOnly ? " (requested)" : ""}`),
          } : null}
        />
      )}
      {hoveredUnit && (
        <UnitMetadataTooltip
          unit={hoveredUnit.unit}
          unitId={hoveredUnit.stableId}
          context={{
            owner: hoveredUnit.owner,
            pool:
              hoveredUnit.stableId.startsWith("G")
                ? "Global information pool"
                : "Agent information pool",
            stateId: hoveredUnit.stateId,
            lineageEvidence: activeLineageEvidence,
          }}
          left={hoveredUnit.left}
          top={hoveredUnit.top}
        />
      )}
    </ContextProvenanceFrame>
  );
}

export const UnitProvenanceMode = memo(function UnitProvenanceMode({
  showDerivations = true,
  onOperationSelect,
  missingLocations,
  data,
  selectedAgentIds: requestedSelectedAgentIds,
  selectedRoles: requestedSelectedRoleSet,
  stateRange,
  operationRange,
  width: viewportWidth,
  columnScale = 1,
  height: viewportHeight,
  containerRef: matrixContainerRef,
  onFocusedUnitsChange,
  flippedActionIds,
  onToggleFlippedAction,
  selectedUnits,
  onSelectedUnitsChange,
}: UnitProvenanceModeProps) {
  const svgIdPrefix = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const selectedAgentIds = requestedSelectedAgentIds;
  const selectedRoleSet = requestedSelectedRoleSet;
  const datasetIndex = useMemo(
    () => getContextProvenanceDatasetIndex(data),
    [data],
  );
  const actionModel = useMemo(() => getActionProvenanceModel(data), [data]);
  const terminalStateIndexByAgentId = datasetIndex.terminalStateIndexByAgentId;
  const selectedRoleOrder = useMemo(
    () => ROLE_ORDER.filter((role) => selectedRoleSet.has(role)),
    [selectedRoleSet],
  );

  const matrix = useMemo(() => {
    return data.description.agents.map((agent) => {
      const terminalStateIndex = terminalStateIndexByAgentId.get(
        agent.agent_id,
      );
      const cells = data.states.map((state) => {
        const isAfterLastOperation =
          terminalStateIndex === undefined ||
          state.state_index > terminalStateIndex;
        if (isAfterLastOperation) {
          return {
            state,
            units: [] as LocalContextUnit[],
            unchangedUnitIds: new Set<string>(),
            stackMetrics: createContextCellStackMetrics([], new Set(), false),
            hasContextChange: false,
            isAfterLastOperation: true,
          };
        }
        const agentState = datasetIndex.agentStateByStateId
          .get(state.state_id)
          ?.get(agent.agent_id);
        const partition = datasetIndex.agentCellByStateId
          .get(state.state_id)
          ?.get(agent.agent_id);
        if (!agentState || !partition) {
          return {
            state,
            units: [] as LocalContextUnit[],
            unchangedUnitIds: new Set<string>(),
            stackMetrics: createContextCellStackMetrics([], new Set(), false),
            hasContextChange: false,
            isAfterLastOperation: false,
          };
        }

        const units = selectedRoleOrder.flatMap(
          (role) => partition.unitsByRole.get(role) ?? [],
        );
        const hasContextChange = selectedRoleOrder.some((role) =>
          partition.changedRoles.has(role),
        );

        return {
          state,
          units,
          unchangedUnitIds: partition.unchangedUnitIds,
          stackMetrics: {
            isGlobal: false,
            groups: selectedRoleOrder.flatMap((role) => {
              const group = partition.stackGroupByRole.get(role);
              return group ? [group] : [];
            }),
          },
          hasContextChange,
          isAfterLastOperation: false,
        };
      });
      const initialAssemblyIndex = cells.findIndex((cell) => cell.units.length > 0);
      const initialAssemblySpan =
        initialAssemblyIndex >= 0
          ? calculateContextMultiColumnSpan(
              cells[initialAssemblyIndex].units,
              cells.slice(initialAssemblyIndex + 1),
          )
        : 1;
      const terminalSnapshotIndex = cells.findIndex(
        (cell) =>
          cell.state.state_index === terminalStateIndex &&
          cell.units.length > 0,
      );
      const terminalSnapshotSpan =
        terminalSnapshotIndex >= 0
          ? calculateContextMultiColumnSpan(
              cells[terminalSnapshotIndex].units,
              [],
            )
          : 1;

      return {
        agent,
        isGlobal: false,
        cells: cells.map((cell, index) => {
          const isInitialAssembly = index === initialAssemblyIndex;
          const isTerminalSnapshot = index === terminalSnapshotIndex;
          const assemblySpan = isInitialAssembly
            ? initialAssemblySpan
            : isTerminalSnapshot
              ? terminalSnapshotSpan
              : 1;
          return {
            ...cell,
            unchangedUnitIds: isTerminalSnapshot
              ? new Set<string>()
              : cell.unchangedUnitIds,
            isGlobalCell: false,
            isInitialAssembly,
            isTerminalSnapshot,
            assemblySpan,
            usesMultiColumnLayout: assemblySpan > 1,
            isRangeBaseline: false,
            isRangeEndpoint: false,
          };
        }),
      };
    });
  }, [
    data.description.agents,
    data.states,
    datasetIndex,
    selectedRoleOrder,
    terminalStateIndexByAgentId,
  ]);

  const visibleGlobalIds = useMemo(() => visibleGlobalUnitIdsByState(
    data,
    matrix.filter((row) => selectedAgentIds.has(row.agent.agent_id)),
  ), [data, matrix, selectedAgentIds]);

  const globalMatrix = useMemo(() => {
    const cells = data.states.map((state) => {
      const partition = datasetIndex.globalCellByStateId.get(state.state_id);
      const units = selectedRoleOrder.flatMap(
        (role) => partition?.unitsByRole.get(role) ?? [],
      ).filter((unit) => visibleGlobalIds.get(state.state_id)?.has(stableGlobalId(unit.unit_id)));
      const unchangedUnitIds = partition?.unchangedUnitIds ?? new Set<string>();
      const hasContextChange = units.some((unit) =>
        partition?.changedRoles.has(unit.role),
      );

      return {
        state,
        units,
        unchangedUnitIds,
        stackMetrics: createContextCellStackMetrics(units, unchangedUnitIds, true),
        hasContextChange,
        isAfterLastOperation: false,
      };
    });
    const initialAssemblyIndex = cells.findIndex((cell) => cell.units.length > 0);
    const initialAssemblySpan =
      initialAssemblyIndex >= 0
        ? calculateContextMultiColumnSpan(
            cells[initialAssemblyIndex].units,
            cells.slice(initialAssemblyIndex + 1),
          )
        : 1;

    return {
      agent: {
        agent_id: GLOBAL_AGENT_ID,
        agent_type: "shared",
        parent_agent_id: null,
        description: "Global",
      },
      isGlobal: true,
      cells: cells.map((cell, index) => ({
        ...cell,
        isGlobalCell: true,
        isInitialAssembly: index === initialAssemblyIndex,
        isTerminalSnapshot: false,
        assemblySpan: index === initialAssemblyIndex ? initialAssemblySpan : 1,
        usesMultiColumnLayout:
          index === initialAssemblyIndex && initialAssemblySpan > 1,
        isRangeBaseline: false,
        isRangeEndpoint: false,
      })),
    };
  }, [data.states, datasetIndex, selectedRoleOrder, visibleGlobalIds]);

  const visibleStates = data.states.slice(stateRange[0], stateRange[1] + 1);
  const createVisibleRow = (row: (typeof matrix)[number]) => {
    const cells = row.cells.slice(stateRange[0], stateRange[1] + 1);
    const lastVisibleStateIndex = cells.length - 1;
    const boundaryComparisonCells = cells.filter(
      (cell, index) =>
        index !== 0 &&
        index !== lastVisibleStateIndex &&
        !cell.isInitialAssembly &&
        !cell.usesMultiColumnLayout,
    );
    const rangeBaselineSpan =
      cells[0]
        ? calculateContextMultiColumnSpan(
            cells[0].units,
            boundaryComparisonCells,
          )
        : 1;
    const rangeEndpointSpan =
      lastVisibleStateIndex >= 0
        ? calculateContextMultiColumnSpan(
            cells[lastVisibleStateIndex].units,
            boundaryComparisonCells,
          )
        : 1;

    return {
      ...row,
      cells: cells.map((cell, visibleStateIndex) => {
        const isRangeBaseline = visibleStateIndex === 0;
        const isRangeEndpoint = visibleStateIndex === lastVisibleStateIndex;
        if (!isRangeBaseline && !isRangeEndpoint) return cell;
        const endpointSpan = Math.max(
          isRangeBaseline ? rangeBaselineSpan : 1,
          isRangeEndpoint ? rangeEndpointSpan : 1,
        );
        const assemblySpan = Math.max(cell.assemblySpan, endpointSpan);
        const endpointUnchangedUnitIds = new Set<string>();
        const endpointUnits = sortContextUnitsForScene(
          cell.units,
          endpointUnchangedUnitIds,
        );
        return {
          ...cell,
          // Both range boundaries are complete snapshots: draw every unit as
          // a block and do not connect either boundary to an adjacent state.
          units: endpointUnits,
          unchangedUnitIds: endpointUnchangedUnitIds,
          stackMetrics: createContextCellStackMetrics(
            endpointUnits,
            endpointUnchangedUnitIds,
            cell.isGlobalCell,
          ),
          assemblySpan,
          usesMultiColumnLayout: assemblySpan > 1,
          isRangeBaseline,
          isRangeEndpoint,
        };
      }),
    };
  };
  const visibleGlobalRow = createVisibleRow(globalMatrix);
  const visibleMatrix = matrix.map(createVisibleRow);
  const availableMatrix = visibleMatrix.filter((row) =>
    row.cells.some(
      (cell) => cell.units.length > 0 || cell.hasContextChange,
    ),
  );
  const selectedUnitMatrix = [
    ...(selectedAgentIds.has(GLOBAL_AGENT_ID) ? [visibleGlobalRow] : []),
    ...availableMatrix.filter((row) =>
      selectedAgentIds.has(row.agent.agent_id),
    ),
  ];
  const activeMatrix = selectedUnitMatrix;
  const activeAgentIds = activeMatrix
    .filter((row) => !row.isGlobal)
    .map((row) => row.agent.agent_id);
  const nonFlippedAgentOperationIds = useMemo(() => {
    const operationIds = new Set<string>();
    if (!actionModel) return operationIds;
    actionModel.actionsByAgentId.forEach((actions, agentId) => {
      if (agentId === GLOBAL_ACTION_AGENT_ID) return;
      actions.forEach((action) => {
        if (flippedActionIds.has(action.id)) return;
        action.operationIds.forEach((operationId) =>
          operationIds.add(operationId),
        );
      });
    });
    return operationIds;
  }, [actionModel, flippedActionIds]);
  // Keep the existing Unit layout as the baseline. Only rows whose visible
  // actions are all cards may tighten; a single opened action restores the row.
  const cardOnlyRows = activeMatrix.map((row) => {
    const actions = (actionModel?.actionsByAgentId.get(
      row.isGlobal ? GLOBAL_ACTION_AGENT_ID : row.agent.agent_id,
    ) ?? []).filter((action) =>
      action.endOperationIndex + 1 >= operationRange[0] &&
      action.startOperationIndex + 1 <= operationRange[1],
    );
    return actions.length > 0 && actions.every((action) => flippedActionIds.has(action.id));
  });
  const operationByBeforeStateId = datasetIndex.operationByBeforeStateId;
  const agentById = datasetIndex.agentById;
  const globalMembershipSnapshots = datasetIndex.globalMembershipSnapshots;
  const totalRowHeight = Math.max(
    MIN_ROW_HEIGHT * activeMatrix.length,
    viewportHeight - TOP - BOTTOM,
  );
  const rowHeightBudget = totalRowHeight;
  const stateContentSpans = visibleStates.map((_, visibleStateIndex) =>
    calculateSharedExpandedColumnSpan(
      activeMatrix.flatMap((row) => {
        const cell = row.cells[visibleStateIndex];
        return cell &&
          !cell.isInitialAssembly &&
          !cell.isTerminalSnapshot &&
          !cell.isRangeBaseline &&
          !cell.isRangeEndpoint
          ? [cell]
          : [];
      }),
    ),
  );
  const maxVisibleUnitCount = Math.max(
    0,
    ...activeMatrix.flatMap((row) => row.cells.map((cell) => cell.units.length)),
  );
  const unitGap =
    maxVisibleUnitCount > 120 ? 0.055 : maxVisibleUnitCount > 70 ? 0.1 : 0.24;
  const sharedSpanByStateId = new Map(
    visibleStates.map((state, index) => [state.state_id, stateContentSpans[index]]),
  );
  const cellColumnSpan = (
    cell: (typeof activeMatrix)[number]["cells"][number],
  ) =>
    cell.usesMultiColumnLayout
      ? cell.isInitialAssembly ||
        cell.isTerminalSnapshot ||
        cell.isRangeBaseline ||
        cell.isRangeEndpoint
        ? cell.assemblySpan
        : (sharedSpanByStateId.get(cell.state.state_id) ?? cell.assemblySpan)
      : 1;

  const stackHeight = (
    cell: (typeof activeMatrix)[number]["cells"][number],
    candidateUnitHeight: number,
    unchangedSlotScale = 1,
  ) => {
    const sharedColumnSpan = cellColumnSpan(cell);
    return contextCellStackHeight(cell.stackMetrics, {
      candidateUnitHeight,
      unchangedSlotScale,
      sharedColumnSpan,
      usesMultiColumnLayout: cell.usesMultiColumnLayout,
      unitGap,
      groupGap: GROUP_GAP,
      localUnchangedSlotHeight: UNCHANGED_SLOT_HEIGHT,
      globalUnchangedSlotHeight: GLOBAL_UNCHANGED_SLOT_HEIGHT,
      maxExpandedUnitHeight: MAX_EXPANDED_UNIT_SLOT_HEIGHT,
    });
  };

  const requiredRowHeight = (
    row: (typeof activeMatrix)[number],
    candidateUnitHeight: number,
    unchangedSlotScale = 1,
  ) =>
    Math.max(
      MIN_ROW_HEIGHT,
      ROW_PADDING +
        Math.max(
          0,
          ...row.cells.map((cell) =>
            stackHeight(cell, candidateUnitHeight, unchangedSlotScale),
          ),
        ),
    );

  const requiredHeightAt = (candidateUnitHeight: number, slotScale: number) =>
    activeMatrix.reduce(
      (sum, row) =>
        sum + requiredRowHeight(row, candidateUnitHeight, slotScale),
      0,
    );
  let unchangedSlotScale = 1;
  if (
    requiredHeightAt(MIN_LAYOUT_UNIT_SLOT_HEIGHT, unchangedSlotScale) >
    rowHeightBudget
  ) {
    let lowerSlotScale = 0.02;
    let upperSlotScale = 1;
    for (let iteration = 0; iteration < 32; iteration += 1) {
      const candidate = (lowerSlotScale + upperSlotScale) / 2;
      if (
        requiredHeightAt(MIN_LAYOUT_UNIT_SLOT_HEIGHT, candidate) <=
        rowHeightBudget
      ) {
        lowerSlotScale = candidate;
      } else {
        upperSlotScale = candidate;
      }
    }
    unchangedSlotScale = lowerSlotScale;
  }

  let solvedUnitHeight = MIN_LAYOUT_UNIT_SLOT_HEIGHT;
  if (maxVisibleUnitCount > 0) {
    let lowerUnitHeight = MIN_LAYOUT_UNIT_SLOT_HEIGHT;
    let upperUnitHeight = 4;
    while (
      requiredHeightAt(upperUnitHeight, unchangedSlotScale) < rowHeightBudget
    ) {
      upperUnitHeight *= 2;
    }
    for (let iteration = 0; iteration < 36; iteration += 1) {
      const candidate = (lowerUnitHeight + upperUnitHeight) / 2;
      const requiredHeight = requiredHeightAt(candidate, unchangedSlotScale);
      if (requiredHeight <= rowHeightBudget) lowerUnitHeight = candidate;
      else upperUnitHeight = candidate;
    }
    solvedUnitHeight = lowerUnitHeight;
  }
  // Keep timeline changes on the same visual scale as expanded cell units.
  const normalUnitHeight = Math.min(
    MAX_EXPANDED_UNIT_SLOT_HEIGHT,
    Math.max(solvedUnitHeight, MIN_NORMAL_UNIT_SLOT_HEIGHT),
  );
  const expandedUnitHeight = Math.min(
    solvedUnitHeight,
    MAX_EXPANDED_UNIT_SLOT_HEIGHT,
  );
  const rowHeights = activeMatrix.map((row) =>
    Math.max(
      MIN_ROW_HEIGHT,
      ROW_PADDING +
        Math.max(
          0,
          ...row.cells.map((cell) =>
            stackHeight(
              cell,
              cell.usesMultiColumnLayout
                ? expandedUnitHeight
                : normalUnitHeight,
              unchangedSlotScale,
            ),
          ),
        ),
    ),
  );
  const totalCalculatedHeight = rowHeights.reduce((sum, rowHeight) => sum + rowHeight, 0);
  if (rowHeights.length > 0) {
    const sharedRemainder = Math.max(
      0,
      rowHeightBudget - totalCalculatedHeight,
    ) / rowHeights.length;
    rowHeights.forEach((rowHeight, index) => {
      rowHeights[index] = rowHeight + sharedRemainder;
    });
  }
  rowHeights.forEach((_, index) => {
    if (cardOnlyRows[index]) {
      // Give compact cards room for larger glyphs without inflating detail rows.
      rowHeights[index] = CARD_ONLY_ROW_HEIGHT;
    }
  });
  let nextRowY = TOP;
  const rowLayouts = activeMatrix.map((row, index) => {
    const layout = { row, y: nextRowY, height: rowHeights[index] };
    nextRowY += layout.height;
    return layout;
  });
  const contentRowHeight = nextRowY - TOP;
  const renderedRowHeight = Math.max(totalRowHeight, contentRowHeight);
  const height = TOP + renderedRowHeight + BOTTOM;
  const unitVisualHeight = normalUnitHeight * UNIT_VISUAL_HEIGHT_RATIO;
  const unitBlockGap = Math.max(
    unitGap,
    normalUnitHeight + unitGap - unitVisualHeight,
  );
  const expandedUnitVisualHeight =
    expandedUnitHeight * UNIT_VISUAL_HEIGHT_RATIO;
  const expandedUnitBlockGap = Math.max(
    unitGap,
    expandedUnitHeight + unitGap - expandedUnitVisualHeight,
  );
  const preferredExpandedColumnWidth =
    expandedUnitVisualHeight * EXPANDED_UNIT_MIN_ASPECT_RATIO +
    expandedUnitBlockGap;
  const snapshotUnitHeightCeilings = rowLayouts
    .flatMap(({ row, height: rowHeight }) =>
      row.cells.flatMap((cell) => {
        if (
          cell.units.length === 0 ||
          (!cell.isInitialAssembly &&
            !cell.isTerminalSnapshot &&
            !cell.isRangeBaseline &&
            !cell.isRangeEndpoint)
        ) {
          return [];
        }
        const roleCount = ROLE_ORDER.filter((role) =>
          cell.units.some((unit) => unit.role === role),
        ).length;
        return roleCount > 0
          ? [
              (rowHeight -
                ROW_PADDING -
                Math.max(0, roleCount - 1) * GROUP_GAP) /
                roleCount,
            ]
          : [];
      }),
    )
    .sort((first, second) => first - second);
  const sharedReadableSnapshotUnitHeight = Math.min(
    MAX_EXPANDED_UNIT_SLOT_HEIGHT,
    Math.max(
      MIN_READABLE_EXPANDED_UNIT_SLOT_HEIGHT,
      snapshotUnitHeightCeilings[
        Math.floor(
          Math.max(0, snapshotUnitHeightCeilings.length - 1) * 0.25,
        )
      ] ?? expandedUnitHeight,
    ),
  );
  const readableSnapshotWidths = visibleStates.map((_, visibleStateIndex) =>
    Math.max(
      0,
      ...rowLayouts.flatMap(({ row, height: rowHeight }) => {
        const cell = row.cells[visibleStateIndex];
        if (
          !cell ||
          cell.units.length === 0 ||
          (!cell.isInitialAssembly &&
            !cell.isTerminalSnapshot &&
            !cell.isRangeBaseline &&
            !cell.isRangeEndpoint)
        ) {
          return [];
        }
        return [
          calculateReadableSnapshotLayout({
            roleUnitCounts: ROLE_ORDER.map(
              (role) => cell.units.filter((unit) => unit.role === role).length,
            ),
            availableWidth: Number.MAX_SAFE_INTEGER,
            rowHeight,
            targetUnitHeight: sharedReadableSnapshotUnitHeight,
            maximumUnitHeight: MAX_EXPANDED_UNIT_SLOT_HEIGHT,
            unitGap,
            groupGap: GROUP_GAP,
            rowPadding: ROW_PADDING,
            unitAspectRatio: SNAPSHOT_UNIT_ASPECT_RATIO,
            extraColumnSpan: ROW_SNAPSHOT_EXTRA_COLUMN_SPAN,
          }).frameWidth,
        ];
      }),
    ),
  );
  const desiredLeadingTimelineSnapshotGutter = Math.max(
    MIN_TIMELINE_SNAPSHOT_GUTTER,
    (readableSnapshotWidths[0] ?? 0) - preferredExpandedColumnWidth,
  );
  const desiredTrailingTimelineSnapshotGutter = Math.max(
    MIN_TIMELINE_SNAPSHOT_GUTTER,
    (readableSnapshotWidths[readableSnapshotWidths.length - 1] ?? 0) -
      preferredExpandedColumnWidth,
  );
  const viewportTimelineWidth = Math.max(1, viewportWidth - LEFT - RIGHT);
  const maximumCombinedSnapshotGutter = viewportTimelineWidth * 0.55;
  const desiredCombinedSnapshotGutter =
    desiredLeadingTimelineSnapshotGutter +
    desiredTrailingTimelineSnapshotGutter;
  const snapshotGutterScale = Math.min(
    1,
    maximumCombinedSnapshotGutter /
      Math.max(1, desiredCombinedSnapshotGutter),
  );
  const leadingTimelineSnapshotGutter =
    desiredLeadingTimelineSnapshotGutter * snapshotGutterScale;
  const trailingTimelineSnapshotGutter =
    desiredTrailingTimelineSnapshotGutter * snapshotGutterScale;
  const stateWidthWeights = stateContentSpans.map((contentSpan) =>
    Math.max(1, contentSpan),
  );
  const minimumBaseColumnWidth = Math.max(
    MIN_OPERATION_INTERVAL_WIDTH,
    preferredExpandedColumnWidth,
  );
  const minimumStatePlotWidth = stateWidthWeights.reduce(
    (sum, weight) => sum + weight * minimumBaseColumnWidth,
    0,
  );
  let width = Math.max(
    1,
    viewportWidth,
    LEFT +
      RIGHT +
      leadingTimelineSnapshotGutter +
      trailingTimelineSnapshotGutter +
      minimumStatePlotWidth,
  );
  const availableStateWidth = Math.max(
    1,
    width -
      LEFT -
      RIGHT -
      leadingTimelineSnapshotGutter -
      trailingTimelineSnapshotGutter,
  );
  const expandedStateWeight = stateWidthWeights.reduce(
    (sum, weight) => sum + (weight > 1 ? weight : 0),
    0,
  );
  const regularStateCount = stateWidthWeights.filter(
    (contentSpan) => contentSpan === 1,
  ).length;
  let expandedColumnWidth = preferredExpandedColumnWidth;
  let regularColumnWidth =
    availableStateWidth / Math.max(1, visibleStates.length);

  if (regularStateCount > 0) {
    const preferredExpandedWidth =
      expandedStateWeight * preferredExpandedColumnWidth;
    if (preferredExpandedWidth < availableStateWidth) {
      regularColumnWidth =
        (availableStateWidth - preferredExpandedWidth) / regularStateCount;
    } else {
      const fittedColumnWidth =
        availableStateWidth /
        Math.max(1, expandedStateWeight + regularStateCount);
      expandedColumnWidth = fittedColumnWidth;
      regularColumnWidth = fittedColumnWidth;
    }
  } else if (expandedStateWeight > 0) {
    expandedColumnWidth = Math.min(
      preferredExpandedColumnWidth,
      availableStateWidth / expandedStateWeight,
    );
  }

  const stateWidths = stateWidthWeights.map((weight) =>
    weight > 1 ? weight * expandedColumnWidth : regularColumnWidth,
  );
  const allocatedStateWidth = stateWidths.reduce(
    (sum, stateWidth) => sum + stateWidth,
    0,
  );
  if (stateWidths.length > 0 && allocatedStateWidth < availableStateWidth) {
    const sharedExtraWidth =
      (availableStateWidth - allocatedStateWidth) / stateWidths.length;
    stateWidths.forEach((stateWidth, index) => {
      stateWidths[index] = stateWidth + sharedExtraWidth;
    });
  }

  // Sparse timelines need not fill a wide viewport. Cap only the extra space
  // given to ordinary operations; preserve readable multi-column snapshots.
  const regularColumnLimit = Math.max(
    MAX_STRETCHED_OPERATION_INTERVAL_WIDTH,
    minimumBaseColumnWidth,
  );
  stateWidths.forEach((stateWidth, index) => {
    if (stateWidthWeights[index] !== 1) return;
    const compactWidth = Math.min(stateWidth, regularColumnLimit);
    width -= stateWidth - compactWidth;
    stateWidths[index] = compactWidth;
  });
  regularColumnWidth = Math.min(regularColumnWidth, regularColumnLimit);

  // Scale the original time layout uniformly and gently only when no action
  // details are open. Preserve the viewport fit and minimum operation spacing.
  if (cardOnlyRows.length > 0 && cardOnlyRows.every(Boolean)) {
    const plotWidth = stateWidths.reduce((sum, value) => sum + value, 0);
    const compactScale = Math.min(1, Math.max(
      0.92,
      (viewportWidth - LEFT - RIGHT - leadingTimelineSnapshotGutter - trailingTimelineSnapshotGutter) / Math.max(1, plotWidth),
      MIN_OPERATION_INTERVAL_WIDTH / Math.max(1, Math.min(...stateWidths)),
    ));
    stateWidths.forEach((value, index) => { stateWidths[index] = value * compactScale; });
    regularColumnWidth *= compactScale;
    expandedColumnWidth *= compactScale;
    width -= plotWidth * (1 - compactScale);
  }
  // Manual density changes time spacing, not row height, fonts or the entire SVG.
  // Apply after automatic minimum spacing so users can explicitly compact sparse runs.
  const horizontalScale = Number.isFinite(columnScale) ? Math.min(2, Math.max(0.25, columnScale)) : 1;
  const unscaledPlotWidth = stateWidths.reduce((sum, value) => sum + value, 0);
  stateWidths.forEach((value, index) => { stateWidths[index] = value * horizontalScale; });
  regularColumnWidth *= horizontalScale;
  expandedColumnWidth *= horizontalScale;
  width += unscaledPlotWidth * (horizontalScale - 1);
  let nextStateX = LEFT + leadingTimelineSnapshotGutter;
  const stateLayouts = visibleStates.map((state, index) => {
    const layout = {
      state,
      x: nextStateX,
      width: stateWidths[index],
      contentSpan: stateWidthWeights[index],
    };
    nextStateX += layout.width;
    return layout;
  });
  const normalUnitColumnWidth =
    regularStateCount > 0 ? regularColumnWidth : expandedColumnWidth;
  const labelStep = (visibleStates.length <= 24 ? 1 : visibleStates.length <= 60 ? 5 : 10) * Math.ceil(1 / horizontalScale);

  const unitLayoutRevision = useMemo(
    () => ({}),
    [
      data,
      viewportHeight,
      viewportWidth,
      columnScale,
      selectedAgentIds,
      selectedRoleSet,
      stateRange,
      flippedActionIds,
    ],
  );
  const unitSceneRevision = useMemo(
    () => ({}),
    [unitLayoutRevision, flippedActionIds, missingLocations],
  );
  const renderedRows = useMemo(() => {
    return rowLayouts.map(({ row, y, height: rowHeight }) => {
    const calculateRowSnapshotBounds = (
      cell: (typeof row.cells)[number],
      visibleStateIndex: number,
    ) => {
      const stateLayout = stateLayouts[visibleStateIndex];
      if (
        !cell.isInitialAssembly &&
        !cell.isTerminalSnapshot &&
        !cell.isRangeBaseline &&
        !cell.isRangeEndpoint
      ) {
        return {
          x: stateLayout.x,
          width: stateLayout.width,
          rowSnapshotUnitHeight: undefined,
          rowSnapshotColumnSpan: undefined,
          rowSnapshotHorizontalPadding: 0,
        };
      }

      const isBorrowableCell = (candidateIndex: number) => {
        const candidate = row.cells[candidateIndex];
        return (
          candidate !== undefined &&
          candidate.units.length === 0 &&
          !candidate.hasContextChange
        );
      };
      let leftIndex = visibleStateIndex - 1;
      while (leftIndex >= 0 && isBorrowableCell(leftIndex)) leftIndex -= 1;
      let rightIndex = visibleStateIndex + 1;
      while (
        rightIndex < row.cells.length &&
        isBorrowableCell(rightIndex)
      ) {
        rightIndex += 1;
      }

      const availableLeft =
        leftIndex >= 0
          ? stateLayouts[leftIndex].x + stateLayouts[leftIndex].width
          : LEFT;
      const availableRight =
        rightIndex < stateLayouts.length
          ? stateLayouts[rightIndex].x
          : width - RIGHT;
      const readableLayout = calculateReadableSnapshotLayout({
        roleUnitCounts: ROLE_ORDER.map(
          (role) => cell.units.filter((unit) => unit.role === role).length,
        ),
        availableWidth: Math.max(1, availableRight - availableLeft),
        rowHeight,
        targetUnitHeight: sharedReadableSnapshotUnitHeight,
        maximumUnitHeight: MAX_EXPANDED_UNIT_SLOT_HEIGHT,
        unitGap,
        groupGap: GROUP_GAP,
        rowPadding: ROW_PADDING,
        unitAspectRatio: SNAPSHOT_UNIT_ASPECT_RATIO,
        extraColumnSpan: ROW_SNAPSHOT_EXTRA_COLUMN_SPAN,
      });
      const snapshotWidth = Math.max(
        1,
        Math.min(readableLayout.frameWidth, availableRight - availableLeft),
      );
      const stateCenter = stateLayout.x + stateLayout.width / 2;
      const isLeadingSnapshot =
        (cell.isInitialAssembly || cell.isRangeBaseline) &&
        !cell.isTerminalSnapshot &&
        !cell.isRangeEndpoint;
      const isTrailingSnapshot =
        cell.isTerminalSnapshot || cell.isRangeEndpoint;
      const preferredSnapshotX = isLeadingSnapshot
        ? stateLayout.x + stateLayout.width - snapshotWidth
        : isTrailingSnapshot
          ? stateLayout.x
          : stateCenter - snapshotWidth / 2;
      const snapshotX = Math.min(
        Math.max(preferredSnapshotX, availableLeft),
        availableRight - snapshotWidth,
      );

      return {
        x: snapshotX,
        width: snapshotWidth,
        rowSnapshotUnitHeight: readableLayout.unitHeight,
        rowSnapshotColumnSpan: readableLayout.columns,
        rowSnapshotHorizontalPadding: readableLayout.horizontalPadding,
      };
    };
    const cellLayouts = row.cells.map((cell, visibleStateIndex) => {
      const stateLayout = stateLayouts[visibleStateIndex];
      const snapshotBounds = calculateRowSnapshotBounds(
        cell,
        visibleStateIndex,
      );
      const executingOperation = operationByBeforeStateId.get(
        cell.state.state_id,
      );
      const isExecutingOperationCell = Boolean(executingOperation && (row.isGlobal
        ? !agentById.has(executingOperation.actor_agent_id)
        : executingOperation.actor_agent_id === row.agent.agent_id));
      const cellOperation = isExecutingOperationCell
        ? executingOperation
        : undefined;
      const inputSourceStableIds = new Set(
        (cellOperation?.input.local_to_input ?? [])
          .filter(
            (mapping) => mapping.source_agent_id === row.agent.agent_id,
          )
          .flatMap((mapping) => mapping.source_unit_ids)
          .map(stableLocalId),
      );
      const isRowExpandedSnapshot =
        cell.isInitialAssembly ||
        cell.isTerminalSnapshot ||
        cell.isRangeBaseline ||
        cell.isRangeEndpoint;
      const sharedColumnSpan =
        snapshotBounds.rowSnapshotColumnSpan ?? cellColumnSpan(cell);
      const items = layoutContextCellUnits(cell, {
        cellX: snapshotBounds.x,
        cellWidth: snapshotBounds.width,
        rowY: y,
        rowHeight,
        stackHeight: stackHeight(
          cell,
          cell.usesMultiColumnLayout
            ? expandedUnitHeight
            : normalUnitHeight,
          unchangedSlotScale,
        ),
        sharedColumnSpan,
        unitHeight: normalUnitHeight,
        unitVisualHeight,
        unitBlockGap,
        expandedUnitHeight,
        expandedUnitVisualHeight,
        expandedUnitBlockGap,
        expandedColumnWidth,
        normalUnitColumnWidth,
        unitGap,
        groupGap: GROUP_GAP,
        unchangedSlotScale,
        localUnchangedSlotHeight: UNCHANGED_SLOT_HEIGHT,
        globalUnchangedSlotHeight: GLOBAL_UNCHANGED_SLOT_HEIGHT,
        isRowExpandedSnapshot,
        rowSnapshotUnitHeight: snapshotBounds.rowSnapshotUnitHeight,
        rowSnapshotHorizontalPadding:
          snapshotBounds.rowSnapshotHorizontalPadding,
        alignRoleGroupLeft:
          cell.isTerminalSnapshot || cell.isRangeEndpoint,
      });
      return {
        cell,
        x: snapshotBounds.x,
        width: snapshotBounds.width,
        stateX: stateLayout.x,
        stateWidth: stateLayout.width,
        executingOperation: cellOperation,
        isExecutingOperationCell,
        inputSourceStableIds,
        items,
      };
    });
    const firstContextCellIndex = cellLayouts.findIndex(
      ({ cell }) => cell.units.length > 0,
    );
    const actionAgentId = row.isGlobal
      ? GLOBAL_ACTION_AGENT_ID
      : row.agent.agent_id;
    const rowActions = actionModel?.actionsByAgentId.get(actionAgentId) ?? [];
    const leadingSnapshotLayout = cellLayouts.find(
      ({ cell }) =>
        cell.units.length > 0 &&
        (cell.isRangeBaseline || cell.isInitialAssembly),
    );
    const visibleRowActions = rowActions.filter(
      (action) =>
        action.endOperationIndex + 1 >= operationRange[0] &&
        action.startOperationIndex + 1 <= operationRange[1],
    );
    const firstVisibleActionId = [...visibleRowActions].sort(
      (first, second) =>
        Math.max(operationRange[0], first.startOperationIndex + 1) -
          Math.max(operationRange[0], second.startOperationIndex + 1) ||
        first.startOperationIndex - second.startOperationIndex,
    )[0]?.id;
    const actionGroupFrames: UnitActionFrame[] = visibleRowActions.flatMap(
      (action) => {
        const actionStart = action.startOperationIndex + 1;
        const actionEnd = action.endOperationIndex + 1;
        const clippedStart = Math.max(operationRange[0], actionStart);
        const clippedEnd = Math.min(operationRange[1], actionEnd);
        const startCellLayout =
          cellLayouts[clippedStart - operationRange[0]];
        const endBoundaryCellLayout =
          cellLayouts[clippedEnd - operationRange[0] + 1];
        const startLayout = stateLayouts[clippedStart - operationRange[0]];
        const endBoundaryLayout =
          stateLayouts[clippedEnd - operationRange[0] + 1];
        if (
          !startCellLayout ||
          !endBoundaryCellLayout ||
          !startLayout ||
          !endBoundaryLayout
        ) {
          return [];
        }

        const frameStartX =
          action.id === firstVisibleActionId && leadingSnapshotLayout
            ? Math.min(startLayout.x, leadingSnapshotLayout.x)
            : startCellLayout.cell.isInitialAssembly ||
                startCellLayout.cell.isRangeBaseline
              ? startCellLayout.x
              : startLayout.x;
        const frameX = frameStartX + ACTION_GROUP_FRAME_INSET;
        const terminalStateIndex = row.isGlobal
          ? undefined
          : terminalStateIndexByAgentId.get(row.agent.agent_id);
        const reachesTerminalSnapshot =
          actionEnd <= operationRange[1] &&
          terminalStateIndex !== undefined &&
          endBoundaryLayout.state.state_index === terminalStateIndex;
        const reachesRangeEndpoint =
          clippedEnd === operationRange[1] &&
          endBoundaryCellLayout.cell.isRangeEndpoint;
        const frameEndX =
          (reachesTerminalSnapshot || reachesRangeEndpoint
            ? endBoundaryCellLayout.x + endBoundaryCellLayout.width
            : endBoundaryLayout.x) - ACTION_GROUP_FRAME_INSET;
        // Aggregated action documents can omit HARNESS events. Keep their
        // real timeline positions within the Global card's covered interval.
        const frameOperationIds = row.isGlobal
          ? [...new Set([...action.operationIds, ...data.operations
              .filter((operation, index) => index + 1 >= clippedStart && index + 1 <= clippedEnd &&
                !agentById.has(operation.actor_agent_id))
              .map(operation => operation.operation_id)])]
          : action.operationIds;
        const operationCells = frameOperationIds.flatMap((operationId) => {
          const operationIndex = actionModel?.operationIndexById.get(operationId);
          if (operationIndex === undefined) return [];
          const visibleOperationIndex =
            operationIndex + 1 - operationRange[0];
          const operationStateLayout = stateLayouts[visibleOperationIndex];
          if (!operationStateLayout) return [];
          const operationCellX = Math.max(frameX, operationStateLayout.x);
          const operationCellRight = Math.min(
            frameEndX,
            operationStateLayout.x + operationStateLayout.width,
          );
          if (operationCellRight <= operationCellX) return [];
          return [
            {
              operationId,
              x: operationCellX,
              operation: data.operations[operationIndex],
              width: operationCellRight - operationCellX,
              failed: isFailedOperation(data.operations[operationIndex]),
              external: !agentById.has(data.operations[operationIndex].actor_agent_id),
            },
          ];
        });
        const deltaGroups = actionModel
          ? filterActionUnitGroups(actionModel, action, selectedRoleSet)
          : { unchanged: [], modified: [], removed: [], added: [] };
        if (row.isGlobal) {
          // A card summarizes its clipped history, not just its final state.
          // Keep a unit only if a displayed member exists somewhere in that history.
          const visibleIds = new Set(cellLayouts
            .slice(clippedStart - operationRange[0], clippedEnd - operationRange[0] + 2)
            .flatMap(({ cell }) => cell.units.map((unit) => stableGlobalId(unit.unit_id))));
          for (const status of ACTION_DELTA_STATUSES) {
            deltaGroups[status] = deltaGroups[status].filter((unit) => visibleIds.has(stableGlobalId(unit.unit_id)));
          }
        }
        return [
          {
            ...action,
            x: frameX,
            width: Math.max(0.5, frameEndX - frameX),
            y,
            rowHeight,
            deltaGroups,
            operationCells,
          },
        ];
      },
    );
    const isExpandedGlobalEndpoint = (
      cell: (typeof cellLayouts)[number]["cell"],
    ) =>
      cell.usesMultiColumnLayout &&
      (cell.isRangeBaseline || cell.isRangeEndpoint);
    const globalMembershipDotOnlyStateIds = new Set(
      row.isGlobal
        ? cellLayouts
            .filter(({ cell }) => isExpandedGlobalEndpoint(cell))
            .map(({ cell }) => cell.state.state_id)
        : [],
    );
    const globalMembershipTracks = row.isGlobal
      ? calculateGlobalMembershipTracks(
          cellLayouts
            .filter(
              ({ cell }, cellIndex) =>
                cellIndex > 0 || isExpandedGlobalEndpoint(cell),
            )
            .map(({ cell, items }) => {
              const directMembership = new Map<string, Set<string>>();
              const useFullSnapshotMembership =
                isExpandedGlobalEndpoint(cell);
              const isWithinAgentOperationLifetime = (agentId: string) => {
                const terminalStateIndex =
                  terminalStateIndexByAgentId.get(agentId);
                return (
                  terminalStateIndex !== undefined &&
                  cell.state.state_index <= terminalStateIndex
                );
              };
              if (useFullSnapshotMembership) {
                globalMembershipSnapshots
                  .get(cell.state.state_id)
                  ?.forEach((agentIds, globalUnitId) => {
                    directMembership.set(
                      globalUnitId,
                      new Set(
                        Array.from(agentIds).filter(
                          isWithinAgentOperationLifetime,
                        ),
                      ),
                    );
                  });
              } else {
                (cell.state.global_to_local ?? []).forEach((mapping) => {
                  if (
                    !isWithinAgentOperationLifetime(mapping.target_agent_id)
                  ) {
                    return;
                  }
                  const stableId = stableGlobalId(mapping.global_unit_id);
                  const agentIds =
                    directMembership.get(stableId) ?? new Set<string>();
                  agentIds.add(mapping.target_agent_id);
                  directMembership.set(stableId, agentIds);
                });
              }
              return {
                stateId: cell.state.state_id,
                unitPositions: items
                  .filter(
                    (item) =>
                      useFullSnapshotMembership || !item.unchanged,
                  )
                  .map((item) => ({
                    stableId: item.stableId,
                    role: item.role,
                    x1: item.x1,
                    x2: item.x2,
                    centerY: item.centerY,
                    visualHeight: item.visualHeight,
                  })),
                memberAgentIdsByGlobalUnit: directMembership,
                placeDotsInsideUnits: useFullSnapshotMembership,
              };
            }),
          activeAgentIds,
        )
      : [];
    return {
      row,
      y,
      rowHeight,
      cellLayouts: cellLayouts.map((cellLayout) => ({
        ...cellLayout,
        // Unchanged continuity lines remain non-interactive; card glyph handlers are separate.
        hitItems: cellLayout.items.filter((item) => !item.unchanged),
      })),
      globalMembershipDotOnlyStateIds,
      globalMembershipTracks,
      actionGroupFrames,
      firstContextCellIndex,
    };
    });
  }, [unitLayoutRevision]);

  // Paint-only culling never changes the cells used by hit testing or provenance.
  // It runs when layout or cards change, never when the viewport scrolls.
  const paintedRows = useMemo(() => renderedRows.map((renderedRow) => {
    const flippedActionFrames = renderedRow.actionGroupFrames.filter((action) =>
      flippedActionIds.has(action.id));
    const detailSpans = contextDetailVisibleSpans(LEFT, width - RIGHT, flippedActionFrames);
    const { cellLayouts } = renderedRow;
    const renderLayers = createContextUnitRenderLayers(cellLayouts.map((cell) => ({
      ...cell,
      // Glyph strokes are at most 1.8 px; a 1 px pad also retains edge antialiasing.
      items: flippedActionFrames.length === 0 ? cell.items : cell.items.filter((item) =>
        contextDetailIntersectsVisibleSpan(detailSpans, item.x1, item.x2, 1)),
    })));
    const connectionCommands = new Map<ContextRole, string[]>(
      ROLE_ORDER.map((role) => [role, []]),
    );
    for (let cellIndex = 1; cellIndex < cellLayouts.length; cellIndex += 1) {
      const previousItems = new Map(
        cellLayouts[cellIndex - 1].items.map((item) => [item.stableId, item]),
      );
      cellLayouts[cellIndex].items.forEach((item) => {
        if (!item.unchanged) return;
        const previous = previousItems.get(item.stableId);
        if (!previous) return;
        const span = Math.max(0.5, item.x1 - previous.x2);
        const bend = span * 0.5;
        if (flippedActionFrames.length > 0 && !contextDetailIntersectsVisibleSpan(
          detailSpans,
          Math.min(previous.x2, item.x1 - bend),
          Math.max(previous.x2 + bend, item.x1),
          0.2,
        )) return;
        connectionCommands
          .get(item.role)
          ?.push(
            `M${previous.x2},${previous.centerY} C${previous.x2 + bend},${previous.centerY} ${item.x1 - bend},${item.centerY} ${item.x1},${item.centerY}`,
          );
      });
    }
    return { ...renderedRow, renderLayers, connectionCommands, flippedActionFrames, detailSpans };
  }), [renderedRows, flippedActionIds, width]);

  const rowHitBounds = useMemo(
    () =>
      renderedRows.map(({ y, rowHeight }) => ({
        start: y,
        end: y + rowHeight,
      })),
    [renderedRows],
  );
  const stateHitBounds = useMemo(
    () =>
      stateLayouts.map(({ x, width: stateWidth }) => ({
        start: x,
        end: x + stateWidth,
      })),
    [unitLayoutRevision],
  );

  const resolveUnitScenePointerHit = useCallback((
    event: ReactMouseEvent<SVGSVGElement>,
  ): ContextScenePointerHit | undefined => {
    // Cards handle their visible DOM glyphs themselves. Never hit-test the
    // underlying expanded scene through a card's block, text, or empty space.
    if (event.target instanceof Element &&
      event.target.closest(".context-action-card-overlay")) return undefined;
    const transformation = event.currentTarget.getScreenCTM();
    if (!transformation) return undefined;
    let svgPoint: DOMPoint;
    try {
      const point = event.currentTarget.createSVGPoint();
      point.x = event.clientX;
      point.y = event.clientY;
      svgPoint = point.matrixTransform(transformation.inverse());
    } catch {
      return undefined;
    }
    const rowIndex = findContextCoordinateIndex(svgPoint.y, rowHitBounds);
    const stateIndex = findContextCoordinateIndex(svgPoint.x, stateHitBounds);
    const renderedRow = renderedRows[rowIndex];
    if (!renderedRow) return undefined;
    const flippedFrames = renderedRow.actionGroupFrames.filter((frame) => flippedActionIds.has(frame.id));
    // SVG masks hide paint, not hit regions. Block the whole detail interval,
    // including the gaps above/below the shorter card surface.
    if (isContextDetailCoveredByCard(svgPoint.x, undefined, flippedFrames)) return undefined;
    const candidates = findContextCellHitCandidates(svgPoint.x, stateIndex, renderedRow.cellLayouts);
    let resolvedCellLayout = renderedRow.cellLayouts[stateIndex];
    let hit: ContextSceneCellHit<ProvenanceOperation> | undefined;
    for (const candidateIndex of candidates) {
      const cellLayout = renderedRow.cellLayouts[candidateIndex];
      if (isContextDetailCoveredByCard(svgPoint.x, cellLayout.cell.state.state_index, flippedFrames)) continue;
      hit = hitTestContextSceneCell(
        cellLayout.hitItems,
        candidateIndex === stateIndex && cellLayout.executingOperation
          ? {
              value: cellLayout.executingOperation,
              x: cellLayout.stateX + 0.35,
              y: renderedRow.y + 0.5,
              width: Math.max(0, cellLayout.stateWidth - 0.7),
              height: Math.max(0, renderedRow.rowHeight - 1),
              radius: 1.5,
            }
          : undefined,
        svgPoint.x,
        svgPoint.y,
      );
      if (hit) {
        resolvedCellLayout = cellLayout;
        break;
      }
    }
    if (hit?.type === "unit") {
      const agentId = renderedRow.row.isGlobal
        ? GLOBAL_AGENT_ID
        : renderedRow.row.agent.agent_id;
      return {
        type: "unit",
        unit: hit.item.unit,
        stableId: hit.item.stableId,
        stateId: resolvedCellLayout.cell.state.state_id,
        agentId,
        owner: renderedRow.row.agent.description,
      };
    }
    if (hit?.type === "operation") {
      return {
        type: "operation",
        operation: hit.value,
        stateId: resolvedCellLayout.cell.state.state_id,
        owner: renderedRow.row.agent.description,
      };
    }
    return undefined;
  }, [
    renderedRows,
    rowHitBounds,
    stateHitBounds,
    flippedActionIds,
  ]);

  const unitProvenanceGraph = useMemo(
    () => buildContextUnitProvenanceGraph(
      data,
      renderedRows.map(({ row, y, rowHeight, cellLayouts }) => ({
        agentId: row.agent.agent_id,
        isGlobal: row.isGlobal,
        rowY: y,
        rowHeight,
        cells: cellLayouts.map(({ cell, items, stateX, stateWidth }) => ({
          stateId: cell.state.state_id,
          stateIndex: cell.state.state_index,
          stateX,
          stateWidth,
          items,
        })),
      })),
    ),
    [data, renderedRows],
  );

  const frameLayout = useMemo<ContextProvenanceFrameLayout>(() => ({
    width,
    height,
    rows: renderedRows.map(({ row, y, rowHeight }) => ({
      agentId: row.agent.agent_id,
      description: row.agent.description,
      isGlobal: row.isGlobal,
      y,
      height: rowHeight,
    })),
    states: stateLayouts.map(({ state, x, width: stateWidth }, index) => ({
      id: state.state_id,
      // Use the actual operation at this boundary, not a renamed state ID.
      // The trailing snapshot has no operation inside the selected range.
      operationId: index < stateLayouts.length - 1
        ? operationByBeforeStateId.get(state.state_id)?.operation_id
        : undefined,
      x,
      width: stateWidth,
      showLabel: index === 0 || index === stateLayouts.length - 2 ||
        (stateRange[0] + index) % labelStep === 0,
    })),
  }), [width, height, renderedRows, stateLayouts, stateRange, labelStep, operationByBeforeStateId]);

  return (
    <UnitSceneInteraction
            missingMarkers={missingLocations?.length ? (<g className="provenance-missing-locations" pointerEvents="none">
            {missingLocations?.map((pool, index) => {
              const stateId = pool.type === 'operation_input'
                ? data.operations.find(op => op.operation_id === pool.operationId)?.before_state_id : pool.stateId;
              const agentId = pool.type === 'global_information_pool' ? 'GLOBAL' : pool.agentId;
              const samePosition = (candidate: ResolvedInformationPoolRef) => {
                const candidateAgent = candidate.type === 'global_information_pool' ? 'GLOBAL' : candidate.agentId;
                const candidateState = candidate.type === 'operation_input'
                  ? data.operations.find(op => op.operation_id === candidate.operationId)?.before_state_id : candidate.stateId;
                return candidateAgent === agentId && candidateState === stateId;
              };
              if (missingLocations.findIndex(samePosition) !== index) return null;
              const poolTypes = missingLocations.filter(samePosition).map(candidate => candidate.type).join(', ');
              const row = renderedRows.find(row => row.row.agent.agent_id === agentId);
              const column = stateLayouts.find(column => column.state.state_id === stateId);
              if (!row || !column) return null;
              const x = column.x + 1, y = row.y + 2;
              const w = Math.max(2, column.width - 2), h = Math.max(4, row.rowHeight - 4);
              return <g key={`${pool.type}:${pool.operationId}:${index}`} data-missing-operation={pool.operationId}
                data-missing-agent={agentId} data-missing-state={stateId} data-missing-pool-type={poolTypes}
                aria-label={`Expected information missing: ${agentId} · ${pool.operationId} · ${stateId} · ${poolTypes}`}>
                <rect x={x} y={y} width={w} height={h} rx="2" fill="none" stroke="#202020" strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
                <g className="provenance-missing-search" transform={`translate(${x - 6},${y + h - 2})`}>
                  <g fill="none" stroke="#202020" strokeWidth="1.4" strokeLinecap="round">
                    <circle r="3.6" />
                    <path d="M2.7,2.7 L6,6 M-1.7,0 H1.7" />
                  </g>
                </g>
              </g>;
            })}
          </g>) : null}
            onOperationSelect={onOperationSelect}
            showDerivations={showDerivations}
            onFocusedUnitsChange={onFocusedUnitsChange}
            layout={frameLayout}
            revision={unitSceneRevision}
            containerRef={matrixContainerRef}
            agentById={agentById}
            provenanceGraph={unitProvenanceGraph}
            width={width}
            height={height}
            selectedUnits={selectedUnits}
            onSelectedUnitsChange={onSelectedUnitsChange}
            resolvePointerHit={resolveUnitScenePointerHit}
            renderSvg={({
              onMouseMove,
              onMouseLeave,
              onClick,
              onContextMenu,
              onHoverActionUnit,
              onSelectActionOperation,
              onHoverActionOperation,
              onSelectActionUnit,
            }) => (
              <svg
                className="local-context-matrix"
                viewBox={`0 0 ${width} ${height}`}
                style={{ width, minWidth: width, height, minHeight: height }}
                role="img"
                aria-label={`Global and agent context units for operations O${operationRange[0]} to O${operationRange[1]}`}
                onMouseMove={onMouseMove}
                onMouseLeave={onMouseLeave}
                onClick={onClick}
                onContextMenu={onContextMenu}
              >
          <rect
            x={LEFT}
            y={TOP}
            width={width - LEFT - RIGHT}
            height={contentRowHeight}
            fill="#FFFFFF"
            stroke="#DCE4E8"
          />

          {stateLayouts.map(({ state, x, width: stateWidth }, visibleStateIndex) => {
            const stateIndex = stateRange[0] + visibleStateIndex;
            return (
              <Fragment key={state.state_id}>
                <line
                  x1={x}
                  x2={x}
                  y1={TOP - 5}
                  y2={TOP + contentRowHeight}
                  stroke={stateIndex % labelStep === 0 ? "#CDD8DE" : "#EDF1F3"}
                  strokeWidth={stateIndex % labelStep === 0 ? 0.8 : 0.42}
                />
              </Fragment>
            );
          })}

          {paintedRows.map(({
            row,
            y,
            rowHeight,
            cellLayouts,
            renderLayers,
            connectionCommands,
            globalMembershipDotOnlyStateIds,
            globalMembershipTracks,
            actionGroupFrames,
            firstContextCellIndex,
            flippedActionFrames,
            detailSpans,
          }, rowIndex) => {
            const actionDetailClipId = `${svgIdPrefix}-unit-action-detail-${rowIndex}`;
            const actionDetailClip =
              flippedActionFrames.length > 0
                ? `url(#${actionDetailClipId})`
                : undefined;
            return (
              <g key={row.agent.agent_id}>
                {flippedActionFrames.length > 0 && (
                  <defs>
                    <clipPath id={actionDetailClipId} clipPathUnits="userSpaceOnUse">
                      {detailSpans.map((span) => (
                        <rect key={span.x} x={span.x} y={y} width={span.width} height={rowHeight} />
                      ))}
                    </clipPath>
                  </defs>
                )}
                <rect
                  x={0}
                  y={y}
                  width={LEFT}
                  height={rowHeight}
                  fill="#F8FAFB"
                />
                <rect
                  x={LEFT}
                  y={y}
                  width={width - LEFT - RIGHT}
                  height={rowHeight}
                  fill="#FFFFFF"
                />
                <g
                  className="executing-operation-background-layer"
                  clipPath={actionDetailClip}
                >
                  {cellLayouts.flatMap(
                    ({
                      cell,
                      stateX,
                      stateWidth,
                      executingOperation,
                      isExecutingOperationCell,
                    }) =>
                      isExecutingOperationCell && executingOperation &&
                      (flippedActionFrames.length === 0 || contextDetailIntersectsVisibleSpan(
                        detailSpans, stateX + 0.35, stateX + stateWidth - 0.35, 0,
                      ))
                        ? [
                            <rect
                              className={`executing-operation-cell-background${isFailedOperation(executingOperation) ? " is-failed" : ""}`}
                              key={`${row.agent.agent_id}-${cell.state.state_id}-active-background`}
                              data-operation-id={executingOperation.operation_id}
                              data-external-operation={row.isGlobal}
                              data-operation-failed={
                                isFailedOperation(executingOperation)
                                  ? "true"
                                  : undefined
                              }
                              x={stateX + 0.35}
                              y={y + 0.5}
                              width={Math.max(0, stateWidth - 0.7)}
                              height={Math.max(0, rowHeight - 1)}
                              rx={1.5}
                              fill={EXECUTING_OPERATION_CELL_META.active.fill}
                              fillOpacity={EXECUTING_OPERATION_CELL_META.active.fillOpacity}
                              pointerEvents="none"
                            />,
                          ]
                        : [],
                  )}
                </g>
                {actionGroupFrames.length > 0 && (
                  <g
                    className="context-action-group-frames"
                    clipPath={actionDetailClip}
                  >
                    {actionGroupFrames
                      .filter((action) => !flippedActionIds.has(action.id))
                      .map((action) => (
                        <rect
                          className="context-action-group-frame"
                          key={action.id}
                          data-action-id={action.id}
                          data-start-operation={action.startOperationId}
                          data-end-operation={action.endOperationId}
                          x={action.x}
                          y={y + ACTION_GROUP_FRAME_INSET}
                          width={action.width}
                          height={Math.max(
                            0.5,
                            rowHeight - ACTION_GROUP_FRAME_INSET * 2,
                          )}
                          rx={2}
                          fill="none"
                          stroke={ACTION_GROUP_FRAME_STROKE}
                          strokeWidth={0.7}
                          strokeOpacity={0.72}
                          strokeDasharray="2.5 2"
                          pointerEvents="stroke"
                          role="button"
                          tabIndex={0}
                          aria-label={`Show action card for ${action.title}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            onToggleFlippedAction(action.id);
                          }}
                          onKeyDown={(event) => {
                            if (event.key === "Enter" || event.key === " ") {
                              event.preventDefault();
                              onToggleFlippedAction(action.id);
                            }
                          }}
                        >
                          <title>{`${action.title} · ${action.startOperationId}–${action.endOperationId} · click to show action card`}</title>
                        </rect>
                      ))}
                  </g>
                )}
                <line
                  x1={0}
                  x2={width - RIGHT}
                  y1={y + rowHeight}
                  y2={y + rowHeight}
                  stroke="#DCE4E8"
                />
                <g
                  className="context-unit-continuity"
                  clipPath={actionDetailClip}
                >
                  {ROLE_ORDER.flatMap((role) => {
                    const commands = connectionCommands.get(role) ?? [];
                    return commands.length > 0
                      ? [
                          <path
                            key={`${row.agent.agent_id}-${role}-continuity`}
                            d={commands.join(" ")}
                            fill="none"
                            stroke={ROLE_UNCHANGED_COLORS[role]}
                            strokeWidth={0.4}
                          />,
                        ]
                      : [];
                  })}
                </g>

                <g
                  className="context-unit-glyph-layers"
                  pointerEvents="none"
                  clipPath={actionDetailClip}
                >
                  {CONTEXT_UNIT_PAINT_LAYER_ORDER.map((layer) => {
                    if (layer === "ordinaryUnchanged") {
                      return (
                        <g key={layer} data-context-unit-paint-layer={layer}>
                          {renderLayers.ordinaryUnchanged.map((group) => (
                            <path
                              className="context-unit-unchanged"
                              key={group.role}
                              d={group.path}
                              fill="none"
                              stroke={ROLE_UNCHANGED_COLORS[group.role]}
                              strokeWidth={0.38}
                              strokeLinecap="round"
                            />
                          ))}
                        </g>
                      );
                    }
                    // Input-source unchanged tracks use their role color, without an outline.
                    if (layer === "inputOutlines") return null;
                    if (layer === "inputBases") {
                      return (
                        <g key={layer} data-context-unit-paint-layer={layer}>
                          {renderLayers.inputBases.map((group) => (
                            <path
                              className="context-unit-unchanged"
                              key={group.role}
                              d={group.path}
                              fill="none"
                              stroke={ROLE_META[group.role].color}
                              strokeWidth={0.38}
                              strokeLinecap="round"
                            />
                          ))}
                        </g>
                      );
                    }
                    return (
                      <g key={layer} data-context-unit-paint-layer={layer}>
                        {renderLayers.changed.map((group, index) => (
                          <path
                            className={`context-unit-changed${group.strokeKind === "input" ? " is-input-source" : ""}`}
                            key={`${group.role}-${group.strokeKind}-${index}`}
                            d={group.path}
                            fill={ROLE_META[group.role].color}
                            stroke={
                              group.strokeKind === "received"
                                ? RECEIVED_MESSAGE_STROKE
                                : group.strokeKind === "input"
                                  ? ROLE_HIGHLIGHT_COLORS[group.role]
                                  : "none"
                            }
                            strokeWidth={group.strokeWidth}
                          />
                        ))}
                      </g>
                    );
                  })}
                </g>

                <g className="context-unit-cells" clipPath={actionDetailClip}>
                  {cellLayouts.map(
                    ({
                      cell,
                      x,
                      width: cellWidth,
                      executingOperation,
                      isExecutingOperationCell,
                    }, cellIndex) => {
                      if (
                        cell.isAfterLastOperation ||
                        firstContextCellIndex < 0 ||
                        cellIndex < firstContextCellIndex
                      ) {
                        return null;
                      }

                      // Expanded snapshot cells may extend beyond the original
                      // action frame. Once that action is shown as a card, omit
                      // the cell frame itself so its left/right edges cannot
                      // remain visible outside the card's detail clip.
                      const isExpandedCell = cell.usesMultiColumnLayout;
                      const overlapsFlippedAction = flippedActionFrames.some(
                        (action) =>
                          x < action.x + action.width &&
                          x + cellWidth > action.x,
                      );
                      if ((isExpandedCell && overlapsFlippedAction) ||
                        (flippedActionFrames.length > 0 && !contextDetailIntersectsVisibleSpan(
                          detailSpans, x, x + cellWidth, 0.6,
                        ))) {
                        return null;
                      }

                      return (
                        <rect
                          key={`${row.agent.agent_id}-${cell.state.state_id}`}
                          className={
                            [
                              cell.isInitialAssembly && cellColumnSpan(cell) > 1
                                ? "context-initial-assembly"
                                : "",
                              cell.isTerminalSnapshot && cellColumnSpan(cell) > 1
                                ? "context-terminal-snapshot"
                                : "",
                              cell.usesMultiColumnLayout
                                ? "context-multicolumn-cell"
                                : "",
                              cell.isRangeEndpoint
                                ? "context-range-endpoint-cell"
                                : "",
                            ]
                              .filter(Boolean)
                              .join(" ") || undefined
                          }
                          data-assembly-span={cellColumnSpan(cell)}
                          data-range-baseline-cell={
                            cell.isRangeBaseline ? "true" : undefined
                          }
                          data-range-endpoint-cell={
                            cell.isRangeEndpoint ? "true" : undefined
                          }
                          data-initial-assembly-cell={
                            cell.isInitialAssembly ? "true" : undefined
                          }
                          data-terminal-snapshot-cell={
                            cell.isTerminalSnapshot ? "true" : undefined
                          }
                          data-executing-operation-cell={
                            isExecutingOperationCell ? "true" : undefined
                          }
                          x={x}
                          y={y}
                          width={cellWidth}
                          height={rowHeight}
                          fill="transparent"
                          stroke={
                            (cell.isInitialAssembly ||
                              cell.isTerminalSnapshot) &&
                            !row.isGlobal
                              ? "#71879A"
                              : "#EDF1F3"
                          }
                          strokeWidth={
                            (cell.isInitialAssembly ||
                              cell.isTerminalSnapshot) &&
                            !row.isGlobal
                              ? 1.15
                              : 0.35
                          }
                          rx={
                            (cell.isInitialAssembly ||
                              cell.isTerminalSnapshot) &&
                            !row.isGlobal
                              ? 1.5
                              : 0
                          }
                          pointerEvents="none"
                        >
                          <title>
                            {`${row.agent.description} · ${cell.state.state_id}: ${cell.units.length} ${row.isGlobal ? "global" : "local"} context units${executingOperation ? ` · before ${executingOperation.operation_id}` : ""}`}
                          </title>
                        </rect>
                      );
                    },
                  )}
                </g>
                {row.isGlobal && globalMembershipTracks.length > 0 && (
                  <g
                    className="global-membership-lines"
                    pointerEvents="none"
                    clipPath={actionDetailClip}
                  >
                    {globalMembershipTracks.map((track) => {
                      if (
                        globalMembershipDotOnlyStateIds.has(track.stateId) ||
                        (flippedActionFrames.length > 0 && !contextDetailIntersectsVisibleSpan(
                          detailSpans,
                          Math.min(...track.dots.map((dot) => dot.x)),
                          Math.max(...track.dots.map((dot) => dot.x)),
                          track.strokeWidth / 2,
                        ))
                      ) {
                        return null;
                      }
                      const path = createGlobalMembershipTrackPath(track.dots);
                      return path ? (
                        <path
                          key={`${track.stateId}-${track.agentId}-membership-track`}
                          data-state-id={track.stateId}
                          data-agent-id={track.agentId}
                          d={path}
                          fill="none"
                          stroke={GLOBAL_MEMBERSHIP_STROKE}
                          strokeWidth={track.strokeWidth}
                          strokeOpacity={0.46}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      ) : null;
                    })}
                  </g>
                )}
                {row.isGlobal && globalMembershipTracks.length > 0 && (
                  <g
                    className="global-membership-dots"
                    pointerEvents="none"
                    clipPath={actionDetailClip}
                  >
                    {globalMembershipTracks.flatMap((track) =>
                      track.dots.filter((dot) => flippedActionFrames.length === 0 ||
                        contextDetailIntersectsVisibleSpan(detailSpans, dot.x, dot.x,
                          dot.radius + dot.outlineWidth / 2)).map((dot, dotIndex) => (
                        <circle
                          key={`${track.agentId}-${dot.stateId}-${dot.globalUnitId}-${dotIndex}`}
                          data-state-id={dot.stateId}
                          data-agent-id={track.agentId}
                          data-global-unit-id={dot.globalUnitId}
                          cx={dot.x}
                          cy={dot.y}
                          r={dot.radius}
                          fill={ROLE_MEMBERSHIP_DOT_COLORS[dot.role]}
                          stroke={GLOBAL_MEMBERSHIP_STROKE}
                          strokeWidth={dot.outlineWidth}
                        >
                          <title>{`${track.agentId} · ${dot.stateId} · ${dot.globalUnitId}`}</title>
                        </circle>
                      )),
                    )}
                  </g>
                )}
                {(
                  <g
                    className="operation-cell-type-icons"
                    pointerEvents="none"
                  >
                    {cellLayouts.flatMap(
                      ({ stateX, stateWidth, executingOperation }) => {
                        if (
                          !executingOperation ||
                          (row.isGlobal
                            ? agentById.has(executingOperation.actor_agent_id) || flippedActionFrames.length > 0
                            : !nonFlippedAgentOperationIds.has(executingOperation.operation_id))
                        ) {
                          return [];
                        }
                        const diameter = Math.min(
                          7,
                          Math.max(0.2, stateWidth - 0.8),
                        );
                        return [
                          <OperationTypeIcon
                            key={`${row.agent.agent_id}-${executingOperation.operation_id}-cell-icon`}
                            operationType={effectiveOperationType(
                              executingOperation,
                            )}
                            operationId={executingOperation.operation_id}
                            cx={stateX + stateWidth / 2}
                            cy={y + rowHeight - ACTION_CARD_INSET - 1.5 - diameter / 2}
                            diameter={diameter}
                          />,
                        ];
                      },
                    )}
                  </g>
                )}
              </g>
            );
          })}
          <line
            x1={width - RIGHT}
            x2={width - RIGHT}
            y1={TOP}
            y2={TOP + contentRowHeight}
            stroke="#DCE4E8"
          />
          <UnitActionCardLayer
            frames={renderedRows.flatMap((row) => row.actionGroupFrames)}
            flippedActionIds={flippedActionIds}
            canvasWidth={width}
            onToggleFlippedAction={onToggleFlippedAction}
            onHoverUnit={onHoverActionUnit}
            onSelectOperation={onSelectActionOperation}
            onHoverOperation={onHoverActionOperation}
            onSelectUnit={onSelectActionUnit}
          />
              </svg>
            )}
    />
  );
});
