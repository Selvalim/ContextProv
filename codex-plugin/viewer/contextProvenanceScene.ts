import { globalDisplayUnit } from "./contextGlobalDisplayUnit";
import type {
  AgentContextState,
  ContextRole,
  LocalContextUnit,
  ProvenanceAgentDescription,
  ProvenanceDataset,
  ProvenanceOperation,
} from "./provenanceTypes";
import { getVersionedContextUnitIndex } from "./contextVersionedUnits";
import {
  calculateAgentTerminalStateIndices,
  calculateBalancedRoleGrid,
  calculateGlobalMembershipOnlyModifiedUnitIds,
  calculateGlobalMembershipSnapshots,
} from "./contextProvenanceLayout";

export const CONTEXT_ROLE_ORDER: readonly ContextRole[] = [
  "c_goal",
  "c_instr",
  "c_tools",
  "c_know",
  "c_artifact",
  "c_state",
  "c_mem",
];

export const stableLocalContextUnitId = (id: string) =>
  id.replace(/^S\d+(?=A\d+U)/, "");

export const stableGlobalContextUnitId = (id: string) =>
  id.replace(/^S\d+(?=GU)/, "");

/** Display-only membership filter. Call with already-filtered local rows so
 * agents beyond their last operation and hidden roles cannot keep Global alive.
 * The normalized provenance dataset and its lineage remain untouched. */
export function visibleGlobalUnitIdsByState(
  data: ProvenanceDataset,
  localRows: readonly { cells: readonly {
    state: { state_id: string };
    units: readonly LocalContextUnit[];
  }[] }[],
) {
  const visibleLocalIds = new Map<string, Set<string>>();
  localRows.forEach((row) => row.cells.forEach((cell) => {
    const ids = visibleLocalIds.get(cell.state.state_id) ?? new Set<string>();
    cell.units.forEach((unit) => ids.add(stableLocalContextUnitId(unit.unit_id)));
    visibleLocalIds.set(cell.state.state_id, ids);
  }));
  const fullStates = getVersionedContextUnitIndex(data).globalByState;
  return new Map(data.states.map((state) => {
    const localIds = visibleLocalIds.get(state.state_id);
    const ids = new Set<string>();
    fullStates.get(state.state_id)?.forEach((unit, id) => {
      if (unit.member_unit_ids.some((member) => localIds?.has(stableLocalContextUnitId(member)))) {
        ids.add(stableGlobalContextUnitId(id));
      }
    });
    return [state.state_id, ids] as const;
  }));
}

/** Preserve the established role, change-status, and stable-ID paint order. */
export const sortContextUnitsForScene = (
  units: readonly LocalContextUnit[],
  unchangedUnitIds: ReadonlySet<string>,
) =>
  [...units].sort((first, second) => {
    const roleOrder =
      CONTEXT_ROLE_ORDER.indexOf(first.role) -
      CONTEXT_ROLE_ORDER.indexOf(second.role);
    if (roleOrder !== 0) return roleOrder;

    const firstUnchanged = unchangedUnitIds.has(
      stableLocalContextUnitId(first.unit_id),
    );
    const secondUnchanged = unchangedUnitIds.has(
      stableLocalContextUnitId(second.unit_id),
    );
    if (firstUnchanged !== secondUnchanged) return firstUnchanged ? -1 : 1;

    return stableLocalContextUnitId(first.unit_id).localeCompare(
      stableLocalContextUnitId(second.unit_id),
    );
  });

export interface ContextProvenanceDatasetIndex {
  localUnitByStableId: ReadonlyMap<string, LocalContextUnit>;
  agentStateByStateId: ReadonlyMap<
    string,
    ReadonlyMap<string, AgentContextState>
  >;
  operationByBeforeStateId: ReadonlyMap<string, ProvenanceOperation>;
  contextRoleByUnitId: ReadonlyMap<string, ContextRole>;
  agentById: ReadonlyMap<string, ProvenanceAgentDescription>;
  terminalStateIndexByAgentId: ReadonlyMap<string, number>;
  globalMembershipSnapshots: ReadonlyMap<
    string,
    ReadonlyMap<string, ReadonlySet<string>>
  >;
  agentCellByStateId: ReadonlyMap<
    string,
    ReadonlyMap<string, ContextCellRolePartition>
  >;
  globalCellByStateId: ReadonlyMap<string, ContextCellRolePartition>;
}

/** Dataset-invariant role partitions let role filters select whole groups
 * without re-reading, deduplicating, sorting, and regrouping every state. */
export interface ContextCellRolePartition {
  unitsByRole: ReadonlyMap<ContextRole, readonly LocalContextUnit[]>;
  stackGroupByRole: ReadonlyMap<ContextRole, ContextUnitRoleGroup>;
  unchangedUnitIds: ReadonlySet<string>;
  changedRoles: ReadonlySet<ContextRole>;
}

const datasetIndexCache = new WeakMap<
  ProvenanceDataset,
  ContextProvenanceDatasetIndex
>();

/**
 * Build immutable, dataset-wide lookups once and reuse them across Strict Mode
 * remounts and every provenance-scene recomputation for the same dataset.
 */
export const getContextProvenanceDatasetIndex = (
  data: ProvenanceDataset,
): ContextProvenanceDatasetIndex => {
  const cached = datasetIndexCache.get(data);
  if (cached) return cached;

  const localUnitByStableId = new Map<string, LocalContextUnit>();
  const agentStateByStateId = new Map<
    string,
    ReadonlyMap<string, AgentContextState>
  >();
  const contextRoleByUnitId = new Map<string, ContextRole>();

  data.states.forEach((state) => {
    agentStateByStateId.set(
      state.state_id,
      new Map(state.agents.map((agentState) => [agentState.agent_id, agentState])),
    );
    state.agents.forEach((agentState) => {
      [...agentState.units, ...(agentState.snapshot_units ?? [])].forEach(
        (unit) => {
          const stableId = stableLocalContextUnitId(unit.unit_id);
          localUnitByStableId.set(stableId, unit);
          contextRoleByUnitId.set(unit.unit_id, unit.role);
          contextRoleByUnitId.set(stableId, unit.role);
        },
      );
    });
    state.global.units.forEach((unit) => {
      contextRoleByUnitId.set(unit.global_unit_id, unit.role);
      contextRoleByUnitId.set(
        stableGlobalContextUnitId(unit.global_unit_id),
        unit.role,
      );
    });
  });
  data.operations.forEach((operation) => {
    operation.output.derivations?.forEach((derivation) => {
      contextRoleByUnitId.set(derivation.unit_id, derivation.role);
      contextRoleByUnitId.set(
        stableLocalContextUnitId(derivation.unit_id),
        derivation.role,
      );
      contextRoleByUnitId.set(
        stableGlobalContextUnitId(derivation.unit_id),
        derivation.role,
      );
    });
  });

  // Stable IDs identify one unit across time, but their role and content can
  // change. Keep the latest-version lookup above for callers that explicitly
  // need it; cell partitions must use the version active in that state.
  const versionedDatasetIndex = getVersionedContextUnitIndex(data);
  const orderedStates = [...data.states].sort(
    (first, second) => first.state_index - second.state_index,
  );
  const previousStateIdByStateId = new Map(
    orderedStates.slice(1).map((state, index) => [
      state.state_id,
      orderedStates[index].state_id,
    ]),
  );

  const createRolePartition = (
    units: readonly LocalContextUnit[],
    unchangedUnitIds: ReadonlySet<string>,
    changedRoles: ReadonlySet<ContextRole>,
  ): ContextCellRolePartition => {
    const sortedUnits = sortContextUnitsForScene(units, unchangedUnitIds);
    const unitsByRole = new Map<ContextRole, readonly LocalContextUnit[]>();
    const stackGroupByRole = new Map<ContextRole, ContextUnitRoleGroup>();
    CONTEXT_ROLE_ORDER.forEach((role) => {
      const roleUnits = sortedUnits.filter((unit) => unit.role === role);
      if (roleUnits.length === 0) return;
      const unchanged = roleUnits.map((unit) =>
        unchangedUnitIds.has(stableLocalContextUnitId(unit.unit_id)),
      );
      unitsByRole.set(role, roleUnits);
      stackGroupByRole.set(role, {
        role,
        units: roleUnits,
        unchangedCount: unchanged.filter(Boolean).length,
        changedCount: unchanged.filter((value) => !value).length,
        normalGapCount: unchanged.slice(0, -1).reduce(
          (count, value, index) =>
            count + (value && unchanged[index + 1] ? 0 : 1),
          0,
        ),
      });
    });
    return {
      unitsByRole,
      stackGroupByRole,
      unchangedUnitIds,
      changedRoles,
    };
  };

  const agentCellByStateId = new Map<
    string,
    ReadonlyMap<string, ContextCellRolePartition>
  >();
  data.states.forEach((state) => {
    const cells = new Map<string, ContextCellRolePartition>();
    state.agents.forEach((agentState) => {
      const currentUnits = versionedDatasetIndex.localByState
        .get(state.state_id)
        ?.get(agentState.agent_id);
      const previousStateId = previousStateIdByStateId.get(state.state_id);
      const previousUnits = previousStateId
        ? versionedDatasetIndex.localByState
            .get(previousStateId)
            ?.get(agentState.agent_id)
        : undefined;
      const visibleIds = [
        ...agentState.state_delta.unchanged_unit_ids,
        ...agentState.state_delta.added_unit_ids,
        ...agentState.state_delta.modified_units.map((change) => change.current_unit_id),
      ];
      const unchangedUnitIds = new Set(
        agentState.state_delta.unchanged_unit_ids.map(
          stableLocalContextUnitId,
        ),
      );
      const units = Array.from(
        new Set(visibleIds.map(stableLocalContextUnitId)),
      ).flatMap((unitId) => {
        const unit = currentUnits?.get(unitId);
        return unit ? [unit] : [];
      });
      const changedRoles = new Set<ContextRole>();
      agentState.state_delta.added_unit_ids.forEach((unitId) => {
        const stableId = stableLocalContextUnitId(unitId);
        const role = currentUnits?.get(stableId)?.role;
        if (role) changedRoles.add(role);
      });
      agentState.state_delta.modified_units.forEach(
        ({ previous_unit_id: previousUnitId, current_unit_id: currentUnitId }) => {
          const previousStableId = stableLocalContextUnitId(previousUnitId);
          const currentStableId = stableLocalContextUnitId(currentUnitId);
          const previousRole = previousUnits?.get(previousStableId)?.role;
          const currentRole = currentUnits?.get(currentStableId)?.role;
          if (previousRole) changedRoles.add(previousRole);
          if (currentRole) changedRoles.add(currentRole);
        },
      );
      agentState.state_delta.removed_unit_ids.forEach((unitId) => {
        const stableId = stableLocalContextUnitId(unitId);
        const role = previousUnits?.get(stableId)?.role;
        if (role) changedRoles.add(role);
      });
      cells.set(
        agentState.agent_id,
        createRolePartition(units, unchangedUnitIds, changedRoles),
      );
    });
    agentCellByStateId.set(state.state_id, cells);
  });

  const membershipOnlyIdsByState =
    calculateGlobalMembershipOnlyModifiedUnitIds(data.states);
  const globalCellByStateId = new Map<string, ContextCellRolePartition>();
  data.states.forEach((state) => {
    const currentGlobalUnits = versionedDatasetIndex.globalByState.get(
      state.state_id,
    );
    const previousStateId = previousStateIdByStateId.get(state.state_id);
    const previousGlobalUnits = previousStateId
      ? versionedDatasetIndex.globalByState.get(previousStateId)
      : undefined;
    const visibleIds = CONTEXT_ROLE_ORDER.flatMap(
      (role) => state.global.role_baskets[role] ?? [],
    );
    const unchangedUnitIds = new Set([
      ...state.state_delta.unchanged_global_unit_ids.map(
        stableGlobalContextUnitId,
      ),
      ...(membershipOnlyIdsByState.get(state.state_id) ?? []),
    ]);
    const units = Array.from(
      new Set(visibleIds.map(stableGlobalContextUnitId)),
    ).flatMap((unitId) => {
      const unit = currentGlobalUnits?.get(unitId);
      return unit ? [globalDisplayUnit(data, state.state_id, unit)] : [];
    });
    const membershipOnlyIds =
      membershipOnlyIdsByState.get(state.state_id) ?? new Set<string>();
    const changedRoles = new Set<ContextRole>();
    state.state_delta.added_global_unit_ids.forEach((unitId) => {
      const role = currentGlobalUnits?.get(
        stableGlobalContextUnitId(unitId),
      )?.role;
      if (role) changedRoles.add(role);
    });
    state.state_delta.modified_global_unit_pairs.forEach(
      ([previousUnitId, currentUnitId]) => {
        if (membershipOnlyIds.has(stableGlobalContextUnitId(currentUnitId))) {
          return;
        }
        const previousRole = previousGlobalUnits?.get(
          stableGlobalContextUnitId(previousUnitId),
        )?.role;
        const currentRole = currentGlobalUnits?.get(
          stableGlobalContextUnitId(currentUnitId),
        )?.role;
        if (previousRole) changedRoles.add(previousRole);
        if (currentRole) changedRoles.add(currentRole);
      },
    );
    state.state_delta.removed_global_unit_ids.forEach((unitId) => {
      const role = previousGlobalUnits?.get(
        stableGlobalContextUnitId(unitId),
      )?.role;
      if (role) changedRoles.add(role);
    });
    globalCellByStateId.set(
      state.state_id,
      createRolePartition(units, unchangedUnitIds, changedRoles),
    );
  });

  const index: ContextProvenanceDatasetIndex = {
    localUnitByStableId,
    agentStateByStateId,
    operationByBeforeStateId: new Map(
      data.operations.map((operation) => [operation.before_state_id, operation]),
    ),
    contextRoleByUnitId,
    agentById: new Map(
      data.description.agents.map((agent) => [agent.agent_id, agent]),
    ),
    terminalStateIndexByAgentId: calculateAgentTerminalStateIndices(
      data.operations,
      data.states,
    ),
    globalMembershipSnapshots: calculateGlobalMembershipSnapshots(data.states),
    agentCellByStateId,
    globalCellByStateId,
  };
  datasetIndexCache.set(data, index);
  return index;
};

export interface ContextUnitRoleGroup {
  role: ContextRole;
  units: readonly LocalContextUnit[];
  unchangedCount: number;
  changedCount: number;
  normalGapCount: number;
}

export interface ContextCellStackMetrics {
  isGlobal: boolean;
  groups: readonly ContextUnitRoleGroup[];
}

/** Group an already role-sorted cell once for sizing and final placement. */
export const createContextCellStackMetrics = (
  units: readonly LocalContextUnit[],
  unchangedUnitIds: ReadonlySet<string>,
  isGlobal: boolean,
): ContextCellStackMetrics => ({
  isGlobal,
  groups: CONTEXT_ROLE_ORDER.flatMap((role) => {
    const roleUnits = units.filter((unit) => unit.role === role);
    if (roleUnits.length === 0) return [];
    const unchanged = roleUnits.map((unit) =>
      unchangedUnitIds.has(stableLocalContextUnitId(unit.unit_id)),
    );
    return [
      {
        role,
        units: roleUnits,
        unchangedCount: unchanged.filter(Boolean).length,
        changedCount: unchanged.filter((value) => !value).length,
        normalGapCount: unchanged.slice(0, -1).reduce(
          (count, value, index) =>
            count + (value && unchanged[index + 1] ? 0 : 1),
          0,
        ),
      },
    ];
  }),
});

export interface ContextStackHeightOptions {
  candidateUnitHeight: number;
  unchangedSlotScale: number;
  sharedColumnSpan: number;
  usesMultiColumnLayout: boolean;
  unitGap: number;
  groupGap: number;
  localUnchangedSlotHeight: number;
  globalUnchangedSlotHeight: number;
  maxExpandedUnitHeight: number;
}

/**
 * Evaluate the existing row-height equation from precomputed counts instead of
 * filtering every cell's complete unit list on every binary-search iteration.
 */
export const contextCellStackHeight = (
  metrics: ContextCellStackMetrics,
  options: ContextStackHeightOptions,
) => {
  if (metrics.groups.length === 0) return 0;
  const groupGaps = Math.max(0, metrics.groups.length - 1) * options.groupGap;
  if (options.usesMultiColumnLayout && options.sharedColumnSpan > 1) {
    const expandedUnitHeight = Math.min(
      options.candidateUnitHeight,
      options.maxExpandedUnitHeight,
    );
    return metrics.groups.reduce((height, group) => {
      const columns = Math.min(options.sharedColumnSpan, group.units.length);
      const rows = Math.ceil(group.units.length / columns);
      return (
        height +
        rows * expandedUnitHeight +
        Math.max(0, rows - 1) * options.unitGap
      );
    }, groupGaps);
  }

  const unchangedSlotHeight =
    (metrics.isGlobal
      ? options.globalUnchangedSlotHeight
      : options.localUnchangedSlotHeight) * options.unchangedSlotScale;
  return metrics.groups.reduce(
    (height, group) =>
      height +
      group.unchangedCount * unchangedSlotHeight +
      group.changedCount * options.candidateUnitHeight +
      group.normalGapCount * options.unitGap,
    groupGaps,
  );
};

export interface ContextUnitLayoutItem {
  unit: LocalContextUnit;
  stableId: string;
  unchanged: boolean;
  role: ContextRole;
  x1: number;
  x2: number;
  width: number;
  y: number;
  centerY: number;
  visualHeight: number;
  verticalInset: number;
}

export interface ContextUnitLayoutCell {
  units: readonly LocalContextUnit[];
  unchangedUnitIds: ReadonlySet<string>;
  stackMetrics: ContextCellStackMetrics;
  isGlobalCell: boolean;
  usesMultiColumnLayout: boolean;
}

export interface ContextUnitLayoutOptions {
  cellX: number;
  cellWidth: number;
  rowY: number;
  rowHeight: number;
  stackHeight: number;
  sharedColumnSpan: number;
  unitHeight: number;
  unitVisualHeight: number;
  unitBlockGap: number;
  expandedUnitHeight: number;
  expandedUnitVisualHeight: number;
  expandedUnitBlockGap: number;
  expandedColumnWidth: number;
  normalUnitColumnWidth: number;
  unitGap: number;
  groupGap: number;
  unchangedSlotScale: number;
  localUnchangedSlotHeight: number;
  globalUnchangedSlotHeight: number;
  isRowExpandedSnapshot?: boolean;
  rowSnapshotUnitHeight?: number;
  rowSnapshotHorizontalPadding?: number;
  alignRoleGroupLeft?: boolean;
}

/**
 * Place every unit exactly once for rendering, continuity, membership, and hit
 * testing. The caller supplies the already solved dimensions so this function
 * cannot accidentally diverge from the established sizing equations.
 */
export const layoutContextCellUnits = (
  cell: ContextUnitLayoutCell,
  options: ContextUnitLayoutOptions,
): ContextUnitLayoutItem[] => {
  if (cell.units.length === 0) return [];

  const isRowExpandedSnapshot = options.isRowExpandedSnapshot ?? false;
  const usesExpandedUnitSizing =
    isRowExpandedSnapshot ||
    (cell.usesMultiColumnLayout && options.sharedColumnSpan > 1);
  const cellUnitHeight = isRowExpandedSnapshot
    ? (options.rowSnapshotUnitHeight ?? options.expandedUnitHeight)
    : usesExpandedUnitSizing
      ? options.expandedUnitHeight
      : options.unitHeight;
  const cellUnitVisualHeight = isRowExpandedSnapshot
    ? cellUnitHeight * 0.92
    : usesExpandedUnitSizing
      ? options.expandedUnitVisualHeight
      : options.unitVisualHeight;
  const cellUnitBlockGap = Math.max(
    options.unitGap,
    cellUnitHeight + options.unitGap - cellUnitVisualHeight,
  );
  const horizontalPadding = options.rowSnapshotHorizontalPadding ?? 0;
  const contentX = options.cellX + horizontalPadding;
  const contentWidth = Math.max(
    1,
    options.cellWidth - horizontalPadding * 2,
  );
  const rowSnapshotColumnWidth =
    cellUnitVisualHeight * 1.2 + cellUnitBlockGap;
  const unitColumnWidth = isRowExpandedSnapshot
    ? Math.min(
        rowSnapshotColumnWidth,
        contentWidth / Math.max(1, options.sharedColumnSpan),
      )
    : usesExpandedUnitSizing
      ? options.expandedColumnWidth
      : Math.min(options.normalUnitColumnWidth, contentWidth);
  const unitWidth = Math.max(1, unitColumnWidth - cellUnitBlockGap);
  const unitInset = cellUnitBlockGap / 2;
  const unchangedLineWidth = Math.max(1.5, unitWidth * 0.58);
  const unchangedLineInset = (unitColumnWidth - unchangedLineWidth) / 2;
  const renderedStackHeight = isRowExpandedSnapshot
    ? cell.stackMetrics.groups.reduce((height, group, groupIndex) => {
        const rows = Math.ceil(
          group.units.length / Math.max(1, options.sharedColumnSpan),
        );
        return (
          height +
          (groupIndex > 0 ? options.groupGap : 0) +
          rows * cellUnitHeight +
          Math.max(0, rows - 1) * options.unitGap
        );
      }, 0)
    : options.stackHeight;
  const innerTop =
    options.rowY +
    Math.max(0, (options.rowHeight - renderedStackHeight) / 2);
  let currentY = innerTop;

  return cell.stackMetrics.groups.flatMap((group, groupIndex) => {
    if (groupIndex > 0) currentY += options.groupGap;
    if (usesExpandedUnitSizing && options.sharedColumnSpan > 1) {
      const { rows, rowUnitCounts } = calculateBalancedRoleGrid(
        group.units.length,
        options.sharedColumnSpan,
      );
      const groupStartY = currentY;
      currentY +=
        rows * cellUnitHeight + Math.max(0, rows - 1) * options.unitGap;
      const rowStartIndices = rowUnitCounts.reduce<number[]>(
        (starts, rowUnitCount) => [
          ...starts,
          starts[starts.length - 1] + rowUnitCount,
        ],
        [0],
      );
      return group.units.map((unit, unitIndex) => {
        const stableId = stableLocalContextUnitId(unit.unit_id);
        const unchanged = cell.unchangedUnitIds.has(stableId);
        const rowIndex = Math.max(
          0,
          rowStartIndices.findIndex(
            (start, index) =>
              index < rowUnitCounts.length &&
              unitIndex >= start &&
              unitIndex < rowStartIndices[index + 1],
          ),
        );
        const indexInRow = unitIndex - rowStartIndices[rowIndex];
        const unitsInRow = rowUnitCounts[rowIndex];
        const rowStartX = options.alignRoleGroupLeft
          ? contentX
          : contentX + contentWidth - unitsInRow * unitColumnWidth;
        const y =
          groupStartY + rowIndex * (cellUnitHeight + options.unitGap);
        const x1 =
          rowStartX +
          indexInRow * unitColumnWidth +
          (unchanged ? unchangedLineInset : unitInset);
        const width = unchanged ? unchangedLineWidth : unitWidth;
        return {
          unit,
          stableId,
          unchanged,
          role: group.role,
          x1,
          x2: x1 + width,
          width,
          y,
          centerY: y + cellUnitHeight / 2,
          visualHeight: cellUnitVisualHeight,
          verticalInset: (cellUnitHeight - cellUnitVisualHeight) / 2,
        };
      });
    }

    const glyphColumnX =
      contentX + (contentWidth - unitColumnWidth) / 2;
    const unchangedSlotHeight =
      (cell.isGlobalCell
        ? options.globalUnchangedSlotHeight
        : options.localUnchangedSlotHeight) * options.unchangedSlotScale;
    return group.units.map((unit, unitIndex) => {
      const stableId = stableLocalContextUnitId(unit.unit_id);
      const unchanged = cell.unchangedUnitIds.has(stableId);
      const glyphHeight = unchanged
        ? unchangedSlotHeight
        : options.unitHeight;
      const nextUnit = group.units[unitIndex + 1];
      const nextUnchanged = nextUnit
        ? cell.unchangedUnitIds.has(
            stableLocalContextUnitId(nextUnit.unit_id),
          )
        : false;
      const gapAfter =
        nextUnit && !(unchanged && nextUnchanged) ? options.unitGap : 0;
      const y = currentY;
      currentY += glyphHeight + gapAfter;
      const x1 =
        glyphColumnX + (unchanged ? unchangedLineInset : unitInset);
      const width = unchanged ? unchangedLineWidth : unitWidth;
      return {
        unit,
        stableId,
        unchanged,
        role: group.role,
        x1,
        x2: x1 + width,
        width,
        y,
        centerY: y + glyphHeight / 2,
        visualHeight: cellUnitVisualHeight,
        verticalInset: (cellUnitHeight - cellUnitVisualHeight) / 2,
      };
    });
  });
};

export interface ContextUnitRenderCell {
  items: readonly ContextUnitLayoutItem[];
  inputSourceStableIds: ReadonlySet<string>;
}

export type ContextUnitChangedStrokeKind = "none" | "input" | "received";
export interface ContextUnitLinePathGroup {
  role: ContextRole;
  items: readonly ContextUnitLayoutItem[];
  path: string;
}
export interface ContextUnitInputOutlinePathGroup
  extends ContextUnitLinePathGroup {
  strokeWidth: number;
}
export interface ContextUnitChangedPathGroup {
  role: ContextRole;
  items: readonly ContextUnitLayoutItem[];
  path: string;
  strokeKind: ContextUnitChangedStrokeKind;
  strokeWidth: number;
}

/**
 * Unit glyphs are compacted into style layers while pointer resolution retains
 * the original per-cell item order independently from visual batching.
 */
export interface ContextUnitRenderLayers {
  ordinaryUnchanged: readonly ContextUnitLinePathGroup[];
  inputOutlines: readonly ContextUnitInputOutlinePathGroup[];
  inputBases: readonly ContextUnitLinePathGroup[];
  changed: readonly ContextUnitChangedPathGroup[];
  hitItemsByCell: readonly (readonly ContextUnitLayoutItem[])[];
}

export const CONTEXT_UNIT_PAINT_LAYER_ORDER = [
  "ordinaryUnchanged",
  "inputOutlines",
  "inputBases",
  "changed",
] as const;

const contextUnitLinePath = (item: ContextUnitLayoutItem) =>
  `M${item.x1},${item.centerY} L${item.x2},${item.centerY}`;

/** Encode the same geometry as an SVG rect with equal rx and ry. */
export const contextUnitRoundedRectanglePath = (
  item: ContextUnitLayoutItem,
) => {
  const left = item.x1;
  const top = item.y + item.verticalInset;
  const right = left + item.width;
  const bottom = top + item.visualHeight;
  const radius = Math.min(
    1.8,
    item.width / 2,
    item.visualHeight / 2,
  );

  return [
    `M${left + radius},${top}`,
    `H${right - radius}`,
    `A${radius},${radius} 0 0 1 ${right},${top + radius}`,
    `V${bottom - radius}`,
    `A${radius},${radius} 0 0 1 ${right - radius},${bottom}`,
    `H${left + radius}`,
    `A${radius},${radius} 0 0 1 ${left},${bottom - radius}`,
    `V${top + radius}`,
    `A${radius},${radius} 0 0 1 ${left + radius},${top}`,
    "Z",
  ].join(" ");
};

interface MutablePathGroup {
  items: ContextUnitLayoutItem[];
  commands: string[];
}

const appendPathItem = (
  groups: Map<string, MutablePathGroup>,
  key: string,
  item: ContextUnitLayoutItem,
  command: string,
) => {
  const group = groups.get(key) ?? { items: [], commands: [] };
  group.items.push(item);
  group.commands.push(command);
  groups.set(key, group);
};

const lineGroupsByRole = (
  groups: ReadonlyMap<string, MutablePathGroup>,
): ContextUnitLinePathGroup[] =>
  CONTEXT_ROLE_ORDER.flatMap((role) => {
    const group = groups.get(role);
    return group
      ? [{ role, items: group.items, path: group.commands.join(" ") }]
      : [];
  });

export const createContextUnitRenderLayers = (
  cells: readonly ContextUnitRenderCell[],
): ContextUnitRenderLayers => {
  const ordinaryUnchanged = new Map<string, MutablePathGroup>();
  const inputOutlines = new Map<string, MutablePathGroup>();
  const inputOutlineWidths = new Map<string, number>();
  const inputBases = new Map<string, MutablePathGroup>();
  const changed = new Map<string, MutablePathGroup>();
  const changedStyles = new Map<
    string,
    Omit<ContextUnitChangedPathGroup, "items" | "path">
  >();

  cells.forEach(({ items, inputSourceStableIds }) => {
    items.forEach((item) => {
      const isInputSource = inputSourceStableIds.has(item.stableId);
      if (item.unchanged) {
        const linePath = contextUnitLinePath(item);
        if (!isInputSource) {
          appendPathItem(ordinaryUnchanged, item.role, item, linePath);
          return;
        }

        const outlineWidth = Math.max(
          1.05,
          Math.min(1.8, item.visualHeight * 0.2),
        );
        const outlineKey = `${item.role}:${outlineWidth}`;
        appendPathItem(inputOutlines, outlineKey, item, linePath);
        inputOutlineWidths.set(outlineKey, outlineWidth);
        appendPathItem(inputBases, item.role, item, linePath);
        return;
      }

      const strokeKind: ContextUnitChangedStrokeKind =
        item.unit.kind === "received_message"
          ? "received"
          : isInputSource
            ? "input"
            : "none";
      const strokeWidth =
        strokeKind === "received"
          ? Math.max(1, Math.min(1.7, item.visualHeight * 0.24))
          : strokeKind === "input"
            ? Math.max(0.85, Math.min(1.4, item.visualHeight * 0.17))
            : 0;
      const styleKey = `${item.role}:${strokeKind}:${strokeWidth}`;
      appendPathItem(
        changed,
        styleKey,
        item,
        contextUnitRoundedRectanglePath(item),
      );
      changedStyles.set(styleKey, {
        role: item.role,
        strokeKind,
        strokeWidth,
      });
    });
  });

  const ordinaryUnchangedLayers = lineGroupsByRole(ordinaryUnchanged);
  const inputOutlineLayers = CONTEXT_ROLE_ORDER.flatMap((role) =>
    Array.from(inputOutlines.entries()).flatMap(([key, group]) =>
      key.startsWith(`${role}:`)
        ? [
            {
              role,
              items: group.items,
              path: group.commands.join(" "),
              strokeWidth: inputOutlineWidths.get(key) ?? 0,
            },
          ]
        : [],
    ),
  );
  const changedLayers = CONTEXT_ROLE_ORDER.flatMap((role) =>
    Array.from(changed.entries()).flatMap(([key, group]) => {
      const style = changedStyles.get(key);
      return style?.role === role
        ? [{ ...style, items: group.items, path: group.commands.join(" ") }]
        : [];
    }),
  );
  return {
    ordinaryUnchanged: ordinaryUnchangedLayers,
    inputOutlines: inputOutlineLayers,
    inputBases: lineGroupsByRole(inputBases),
    changed: changedLayers,
    hitItemsByCell: cells.map(({ items }) => items),
  };
};

export const pointInContextRoundedRectangle = (
  x: number,
  y: number,
  left: number,
  top: number,
  width: number,
  height: number,
  radius: number,
) => {
  if (x < left || x > left + width || y < top || y > top + height) {
    return false;
  }
  if (
    (x >= left + radius && x <= left + width - radius) ||
    (y >= top + radius && y <= top + height - radius)
  ) {
    return true;
  }
  const centerX = x < left + radius ? left + radius : left + width - radius;
  const centerY = y < top + radius ? top + radius : top + height - radius;
  return (x - centerX) ** 2 + (y - centerY) ** 2 <= radius ** 2;
};

/** Return the topmost unit under the pointer using the former SVG hit areas. */
export const hitTestContextUnitItems = (
  items: readonly ContextUnitLayoutItem[],
  x: number,
  y: number,
): ContextUnitLayoutItem | undefined => {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item.unchanged) {
      const halfHitHeight = Math.max(3, item.visualHeight) / 2;
      if (
        x >= item.x1 &&
        x <= item.x2 &&
        y >= item.centerY - halfHitHeight &&
        y <= item.centerY + halfHitHeight
      ) {
        return item;
      }
      continue;
    }

    const top = item.y + item.verticalInset;
    const radius = Math.min(1.8, item.width / 2, item.visualHeight / 2);
    if (
      pointInContextRoundedRectangle(
        x,
        y,
        item.x1,
        top,
        item.width,
        item.visualHeight,
        radius,
      )
    ) {
      return item;
    }
  }
  return undefined;
};

export interface ContextCoordinateBound {
  start: number;
  end: number;
}

/** Locate one ordered row or state column without scanning all bounds. */
export const findContextCoordinateIndex = (
  coordinate: number,
  bounds: readonly ContextCoordinateBound[],
) => {
  let low = 0;
  let high = bounds.length - 1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const bound = bounds[middle];
    if (coordinate < bound.start) high = middle - 1;
    else if (coordinate > bound.end) low = middle + 1;
    else return middle;
  }
  return -1;
};

/** Expanded snapshots can extend outside the time columns, including both
 * endpoint gutters. Test their visible bounds before the ordinary column.
 */
/** SVG paint masks do not disable hits. Also exclude displaced endpoint glyphs. */
export const isContextDetailCoveredByCard = (
  x: number,
  stateIndex: number | undefined,
  cards: readonly { x: number; width: number; startOperationIndex: number; endOperationIndex: number }[],
) => cards.some((card) =>
  (x >= card.x - 0.75 && x <= card.x + card.width + 0.75) ||
  (stateIndex !== undefined && stateIndex >= card.startOperationIndex &&
    stateIndex <= card.endOperationIndex + 1)
);

export const findContextCellHitCandidates = (
  x: number,
  stateIndex: number,
  cells: readonly { x: number; width: number; stateX: number; stateWidth: number }[],
): number[] => {
  const candidates: number[] = [];
  for (let index = cells.length - 1; index >= 0; index--) {
    const cell = cells[index];
    if (index !== stateIndex && (cell.width !== cell.stateWidth || cell.x !== cell.stateX) &&
      x >= cell.x && x <= cell.x + cell.width) candidates.push(index);
  }
  if (stateIndex >= 0 && cells[stateIndex]) candidates.push(stateIndex);
  return candidates;
};

export interface ContextOperationHitRegion<T> {
  value: T;
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
}

export type ContextSceneCellHit<T> =
  | { type: "unit"; item: ContextUnitLayoutItem }
  | { type: "operation"; value: T };

/**
 * Resolve one cell hit in visual paint order. Units are rendered above the
 * executing-operation background and therefore always take precedence.
 */
export const hitTestContextSceneCell = <T,>(
  items: readonly ContextUnitLayoutItem[],
  operation: ContextOperationHitRegion<T> | undefined,
  x: number,
  y: number,
): ContextSceneCellHit<T> | undefined => {
  const unit = hitTestContextUnitItems(items, x, y);
  if (unit) return { type: "unit", item: unit };
  if (
    operation &&
    pointInContextRoundedRectangle(
      x,
      y,
      operation.x,
      operation.y,
      operation.width,
      operation.height,
      operation.radius,
    )
  ) {
    return { type: "operation", value: operation.value };
  }
  return undefined;
};
