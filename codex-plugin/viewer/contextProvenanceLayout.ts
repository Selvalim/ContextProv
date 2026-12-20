import type {
  ContextRole,
  ContextState,
  GlobalContextUnit,
  LocalContextUnit,
  ProvenanceOperation,
} from "./provenanceTypes";

interface ContextLayoutCell {
  units: readonly LocalContextUnit[];
  unchangedUnitIds: ReadonlySet<string>;
}

interface ExpandedContextCell {
  assemblySpan: number;
  usesMultiColumnLayout: boolean;
}

export interface BalancedRoleGrid {
  columns: number;
  rows: number;
  rowUnitCounts: readonly number[];
}

export interface ReadableSnapshotLayoutOptions {
  roleUnitCounts: readonly number[];
  availableWidth: number;
  rowHeight: number;
  targetUnitHeight: number;
  maximumUnitHeight: number;
  unitGap: number;
  groupGap: number;
  rowPadding: number;
  unitAspectRatio: number;
  extraColumnSpan: number;
}

export interface ReadableSnapshotLayout {
  columns: number;
  packedRows: number;
  unitHeight: number;
  columnWidth: number;
  frameWidth: number;
  horizontalPadding: number;
}

export interface GlobalMembershipUnitPosition {
  stableId: string;
  role: ContextRole;
  x1: number;
  x2: number;
  centerY: number;
  visualHeight: number;
}

export interface GlobalMembershipCellLayout {
  stateId: string;
  unitPositions: readonly GlobalMembershipUnitPosition[];
  memberAgentIdsByGlobalUnit: ReadonlyMap<string, ReadonlySet<string>>;
  placeDotsInsideUnits?: boolean;
}

export interface GlobalMembershipDot {
  stateId: string;
  globalUnitId: string;
  role: ContextRole;
  x: number;
  y: number;
  radius: number;
  outlineWidth: number;
}

export interface GlobalMembershipTrack {
  agentId: string;
  stateId: string;
  strokeWidth: number;
  dots: GlobalMembershipDot[];
}

// Prevent a dominant role from becoming a long, single-row horizontal strip.
// Increase this value to favor fewer rows; decrease it for squarer role groups.
const MAX_DOMINANT_ROLE_ASPECT_RATIO = 5;

const stableLocalId = (id: string) => id.replace(/^S\d+(?=A\d+U)/, "");
const stableGlobalId = (id: string) => id.replace(/^S\d+(?=GU)/, "");

const globalMembershipSignature = (unit: GlobalContextUnit) =>
  JSON.stringify({
    memberUnitIds: [...unit.member_unit_ids].map(stableLocalId).sort(),
    memberAgentIds: [...unit.member_agents].sort(),
  });

/**
 * Finds Global units whose delta is caused only by a changed local membership.
 *
 * Compact states store complete definitions only for changed Global units, so
 * the previous definition must be carried forward. A stable role and summary
 * mean the Global information itself is unchanged; member units and agents are
 * still allowed to update the Global→Local dots independently.
 */
export function calculateGlobalMembershipOnlyModifiedUnitIds(
  states: readonly ContextState[],
) {
  const activeUnits = new Map<string, GlobalContextUnit>();
  const membershipOnlyIdsByState = new Map<string, ReadonlySet<string>>();

  states.forEach((state) => {
    const incomingUnits = new Map(
      state.global.units.map((unit) => [
        stableGlobalId(unit.global_unit_id),
        unit,
      ] as const),
    );
    const membershipOnlyIds = new Set<string>();

    state.state_delta.modified_global_unit_pairs.forEach(
      ([previousUnitId, currentUnitId]) => {
        const previous = activeUnits.get(stableGlobalId(previousUnitId));
        const current = incomingUnits.get(stableGlobalId(currentUnitId));
        if (
          previous &&
          current &&
          previous.role === current.role &&
          previous.summary === current.summary &&
          globalMembershipSignature(previous) !==
            globalMembershipSignature(current)
        ) {
          membershipOnlyIds.add(stableGlobalId(currentUnitId));
        }
      },
    );
    membershipOnlyIdsByState.set(state.state_id, membershipOnlyIds);

    state.state_delta.removed_global_unit_ids.forEach((unitId) => {
      activeUnits.delete(stableGlobalId(unitId));
    });
    state.state_delta.modified_global_unit_pairs.forEach(
      ([previousUnitId]) => {
        activeUnits.delete(stableGlobalId(previousUnitId));
      },
    );
    incomingUnits.forEach((unit, unitId) => {
      activeUnits.set(unitId, unit);
    });
  });

  return membershipOnlyIdsByState;
}

/**
 * Returns the final after-state index that should remain visible for each
 * agent. Context after this state is not actionable history for that agent
 * because the trace contains no later operation by the agent.
 */
export function calculateAgentTerminalStateIndices(
  operations: readonly ProvenanceOperation[],
  states: readonly Pick<ContextState, "state_id" | "state_index">[],
) {
  const stateIndexById = new Map(
    states.map((state) => [state.state_id, state.state_index]),
  );
  const terminalStateIndexByAgentId = new Map<string, number>();
  operations.forEach((operation) => {
    const afterStateIndex =
      stateIndexById.get(operation.after_state_id) ?? operation.operation_index + 1;
    const current = terminalStateIndexByAgentId.get(operation.actor_agent_id);
    if (current === undefined || afterStateIndex > current) {
      terminalStateIndexByAgentId.set(
        operation.actor_agent_id,
        afterStateIndex,
      );
    }
  });
  return terminalStateIndexByAgentId;
}

/**
 * Reconstructs a complete Global→Local membership snapshot for every state.
 * The source schema stores mappings only for changed global units, so unchanged
 * memberships must be carried forward until their global unit is replaced or
 * removed.
 */
export function calculateGlobalMembershipSnapshots(
  states: readonly ContextState[],
) {
  const currentMembership = new Map<string, Set<string>>();
  const snapshots = new Map<
    string,
    ReadonlyMap<string, ReadonlySet<string>>
  >();

  states.forEach((state) => {
    state.state_delta.removed_global_unit_ids.forEach((unitId) => {
      currentMembership.delete(stableGlobalId(unitId));
    });
    state.state_delta.modified_global_unit_pairs.forEach(([previousUnitId]) => {
      currentMembership.delete(stableGlobalId(previousUnitId));
    });

    const changedUnitIds = new Set([
      ...state.state_delta.added_global_unit_ids.map(stableGlobalId),
      ...state.state_delta.modified_global_unit_pairs.map(([, currentUnitId]) =>
        stableGlobalId(currentUnitId),
      ),
    ]);
    changedUnitIds.forEach((unitId) => {
      currentMembership.set(unitId, new Set<string>());
    });

    state.global.units.forEach((unit) => {
      const stableId = stableGlobalId(unit.global_unit_id);
      if (!changedUnitIds.has(stableId)) return;
      const agentIds = currentMembership.get(stableId) ?? new Set<string>();
      unit.member_agents.forEach((agentId) => agentIds.add(agentId));
      currentMembership.set(stableId, agentIds);
    });
    (state.global_to_local ?? []).forEach((mapping) => {
      const stableId = stableGlobalId(mapping.global_unit_id);
      const agentIds = currentMembership.get(stableId) ?? new Set<string>();
      agentIds.add(mapping.target_agent_id);
      currentMembership.set(stableId, agentIds);
    });

    snapshots.set(
      state.state_id,
      new Map(
        Array.from(currentMembership, ([unitId, agentIds]) => [
          unitId,
          new Set(agentIds),
        ]),
      ),
    );
  });

  return snapshots;
}

const countChangedUnits = (cell: ContextLayoutCell) =>
  cell.units.reduce(
    (count, unit) =>
      count + (cell.unchangedUnitIds.has(stableLocalId(unit.unit_id)) ? 0 : 1),
    0,
  );

/**
 * Finds the smallest useful column count for a block-based context snapshot.
 *
 * Units remain grouped by role, so the occupied vertical length for `columns`
 * is the sum of ceil(roleUnitCount / columns). The target is the largest
 * changed-unit stack in the following states, with at least one row per role.
 * Columns never exceed the largest role group because additional columns could
 * not reduce the snapshot height and would only create empty horizontal space.
 * A second cap keeps the largest role group within a configurable aspect ratio,
 * allowing extra rows when the height-only solution would form a long strip.
 */
export function calculateContextMultiColumnSpan(
  snapshotUnits: readonly LocalContextUnit[],
  followingCells: readonly ContextLayoutCell[],
) {
  if (snapshotUnits.length === 0) return 1;

  const roleCounts = new Map<ContextRole, number>();
  snapshotUnits.forEach((unit) => {
    roleCounts.set(unit.role, (roleCounts.get(unit.role) ?? 0) + 1);
  });

  const targetStackRows = Math.max(
    roleCounts.size,
    1,
    ...followingCells.map(countChangedUnits),
  );
  const maxUsefulColumns = Math.max(1, ...roleCounts.values());
  let heightBasedColumns = maxUsefulColumns;

  for (let columns = 1; columns <= maxUsefulColumns; columns += 1) {
    const packedRows = Array.from(roleCounts.values()).reduce(
      (rows, roleUnitCount) => rows + Math.ceil(roleUnitCount / columns),
      0,
    );
    if (packedRows <= targetStackRows) {
      heightBasedColumns = columns;
      break;
    }
  }

  const dominantRoleUnitCount = maxUsefulColumns;
  let maxBalancedColumns = 1;
  for (let columns = 1; columns <= dominantRoleUnitCount; columns += 1) {
    const dominantRoleRows = Math.ceil(dominantRoleUnitCount / columns);
    if (
      columns <=
      MAX_DOMINANT_ROLE_ASPECT_RATIO * dominantRoleRows
    ) {
      maxBalancedColumns = columns;
    }
  }

  return Math.min(heightBasedColumns, maxBalancedColumns);
}

/**
 * Uses one shared packing grid for every expanded cell in a state column.
 * This keeps vertically aligned snapshots comparable even when their
 * individually calculated spans differ.
 */
export function calculateSharedExpandedColumnSpan(
  cells: readonly ExpandedContextCell[],
) {
  return Math.max(
    1,
    ...cells
      .filter((cell) => cell.usesMultiColumnLayout)
      .map((cell) => cell.assemblySpan),
  );
}

/**
 * Keep the row count implied by the shared snapshot grid, but let one role use
 * fewer columns when that produces more even rows. For example, 22 units in a
 * 12-column snapshot become 11 + 11 instead of 12 + 10.
 */
export function calculateBalancedRoleGrid(
  unitCount: number,
  maximumColumns: number,
): BalancedRoleGrid {
  if (unitCount <= 0) return { columns: 0, rows: 0, rowUnitCounts: [] };
  const rows = Math.ceil(unitCount / Math.max(1, maximumColumns));
  const columns = Math.ceil(unitCount / rows);
  const smallerRowSize = Math.floor(unitCount / rows);
  const largerRowCount = unitCount % rows;
  const rowUnitCounts = Array.from(
    { length: rows },
    (_, rowIndex) => smallerRowSize + (rowIndex < largerRowCount ? 1 : 0),
  );
  return { columns, rows, rowUnitCounts };
}

/**
 * Select the narrowest grid that reaches a shared readable unit size. Dense
 * snapshots gain columns; sparse snapshots stop growing as soon as they reach
 * the target. If the target cannot fit, the candidate with the largest unit
 * size wins. This keeps snapshot glyphs comparable without reserving empty
 * columns around small role groups.
 */
export function calculateReadableSnapshotLayout({
  roleUnitCounts,
  availableWidth,
  rowHeight,
  targetUnitHeight,
  maximumUnitHeight,
  unitGap,
  groupGap,
  rowPadding,
  unitAspectRatio,
  extraColumnSpan,
}: ReadableSnapshotLayoutOptions): ReadableSnapshotLayout {
  const counts = roleUnitCounts.filter((count) => count > 0);
  if (counts.length === 0) {
    return {
      columns: 1,
      packedRows: 0,
      unitHeight: targetUnitHeight,
      columnWidth: 0,
      frameWidth: 0,
      horizontalPadding: 0,
    };
  }

  const maximumColumns = Math.max(...counts);
  const unitWidthFactor = 0.92 * unitAspectRatio + 0.08;
  let best: ReadableSnapshotLayout | undefined;
  for (let columns = 1; columns <= maximumColumns; columns += 1) {
    const rowCounts = counts.map((count) => Math.ceil(count / columns));
    const packedRows = rowCounts.reduce((sum, count) => sum + count, 0);
    const verticalGap =
      Math.max(0, counts.length - 1) * groupGap +
      rowCounts.reduce(
        (sum, count) => sum + Math.max(0, count - 1) * unitGap,
        0,
      );
    const verticalFit =
      (rowHeight - rowPadding - verticalGap) / Math.max(1, packedRows);
    const horizontalFit =
      (availableWidth / (columns + extraColumnSpan) - unitGap) /
      unitWidthFactor;
    const unitHeight = Math.max(
      0.25,
      Math.min(
        targetUnitHeight,
        maximumUnitHeight,
        verticalFit,
        horizontalFit,
      ),
    );
    const columnWidth = unitHeight * unitWidthFactor + unitGap;
    const frameWidth = Math.min(
      availableWidth,
      (columns + extraColumnSpan) * columnWidth,
    );
    const horizontalPadding = Math.max(
      0,
      (frameWidth - columns * columnWidth) / 2,
    );
    const candidate = {
      columns,
      packedRows,
      unitHeight,
      columnWidth,
      frameWidth,
      horizontalPadding,
    };
    if (
      !best ||
      candidate.unitHeight > best.unitHeight + 0.01 ||
      (Math.abs(candidate.unitHeight - best.unitHeight) <= 0.01 &&
        candidate.frameWidth < best.frameWidth - 0.01)
    ) {
      best = candidate;
    }
  }
  return best!;
}

/**
 * Builds independent membership tracks inside each Global state column.
 *
 * Dots sit directly on their mapped global-unit glyphs. If a global unit maps
 * to multiple agents, their dots are distributed across that glyph so they do
 * not overlap. Tracks are deliberately split by state so no line can cross a
 * column boundary.
 */
export function calculateGlobalMembershipTracks(
  cells: readonly GlobalMembershipCellLayout[],
  visibleAgentIds: readonly string[],
): GlobalMembershipTrack[] {
  if (visibleAgentIds.length === 0) return [];

  const visibleAgentIdSet = new Set(visibleAgentIds);
  return cells.flatMap((cell) => {
    const unitsByAgentId = new Map(
      visibleAgentIds.map((agentId) => [
        agentId,
        [] as GlobalMembershipUnitPosition[],
      ]),
    );
    cell.unitPositions.forEach((unit) => {
      const mappedAgentIds = Array.from(
        cell.memberAgentIdsByGlobalUnit.get(unit.stableId) ?? [],
      ).filter((agentId) => visibleAgentIdSet.has(agentId));
      mappedAgentIds.forEach((agentId) => {
        unitsByAgentId.get(agentId)?.push(unit);
      });
    });

    const participatingAgentIds = visibleAgentIds.filter(
      (agentId) => (unitsByAgentId.get(agentId)?.length ?? 0) > 0,
    );
    const laneIndexByAgentId = new Map(
      participatingAgentIds.map((agentId, laneIndex) => [agentId, laneIndex]),
    );

    return participatingAgentIds.flatMap((agentId) => {
      const mappedUnits = unitsByAgentId.get(agentId) ?? [];
      if (mappedUnits.length === 0) return [];

      const commonLeft = Math.max(...mappedUnits.map((unit) => unit.x1));
      const commonRight = Math.min(...mappedUnits.map((unit) => unit.x2));
      const hasCommonHorizontalRange = commonLeft <= commonRight;
      const laneLeft = hasCommonHorizontalRange
        ? commonLeft
        : Math.min(...mappedUnits.map((unit) => unit.x1));
      const laneRight = hasCommonHorizontalRange
        ? commonRight
        : Math.max(...mappedUnits.map((unit) => unit.x2));
      const laneIndex = laneIndexByAgentId.get(agentId) ?? 0;
      const laneRatio =
        (laneIndex + 1) / (participatingAgentIds.length + 1);
      const x = laneLeft + (laneRight - laneLeft) * laneRatio;
      const unitShortSides = mappedUnits.map((unit) =>
        Math.max(0.1, Math.min(unit.x2 - unit.x1, unit.visualHeight)),
      );
      const referenceShortSide = Math.min(...unitShortSides);
      const strokeWidth = Math.max(
        0.52,
        Math.min(1.15, referenceShortSide * 0.16),
      );
      const dots = mappedUnits.map((unit, unitIndex) => {
        const unitShortSide = unitShortSides[unitIndex];
        return {
          stateId: cell.stateId,
          globalUnitId: unit.stableId,
          role: unit.role,
          x: cell.placeDotsInsideUnits
            ? unit.x1 + (unit.x2 - unit.x1) * laneRatio
            : x,
          y: unit.centerY,
          radius: Math.max(0.86, Math.min(2.2, unitShortSide * 0.32)),
          outlineWidth: Math.max(
            0.24,
            Math.min(0.58, unitShortSide * 0.08),
          ),
        };
      });

      return [{ agentId, stateId: cell.stateId, strokeWidth, dots }];
    });
  });
}

export function createGlobalMembershipTrackPath(
  dots: readonly GlobalMembershipDot[],
) {
  if (dots.length < 2) return "";

  return dots.slice(1).reduce((path, dot, index) => {
    const previous = dots[index];
    if (Math.abs(dot.x - previous.x) < 0.01) {
      return `${path} L${dot.x},${dot.y}`;
    }
    const bendX = previous.x + (dot.x - previous.x) * 0.5;
    return `${path} C${bendX},${previous.y} ${bendX},${dot.y} ${dot.x},${dot.y}`;
  }, `M${dots[0].x},${dots[0].y}`);
}
