import type {
  ContextRole,
  ContextState,
  GlobalContextUnit,
  LocalContextUnit,
  ProvenanceDataset,
} from "./provenanceTypes";

export const stableVersionedLocalUnitId = (id: string) =>
  id.replace(/^S\d+(?=A\d+U)/, "");

export const stableVersionedGlobalUnitId = (id: string) =>
  id.replace(/^S\d+(?=GU)/, "");

const VERSIONED_CONTEXT_ROLES: readonly ContextRole[] = [
  "c_goal",
  "c_instr",
  "c_tools",
  "c_know",
  "c_artifact",
  "c_state",
  "c_mem",
];

/** A complete Global snapshot can reset state even when its delta is sparse. */
export const hasAuthoritativeGlobalContextSnapshot = (
  state: ContextState,
) => {
  const visibleIds = VERSIONED_CONTEXT_ROLES.flatMap(
    (role) => state.global.role_baskets[role] ?? [],
  ).map(stableVersionedGlobalUnitId);
  if (visibleIds.length === 0) {
    return (
      state.global.units.length === 0 &&
      VERSIONED_CONTEXT_ROLES.every((role) =>
        Object.hasOwn(state.global.role_baskets, role),
      )
    );
  }
  const suppliedIds = new Set(
    state.global.units.map((unit) =>
      stableVersionedGlobalUnitId(unit.global_unit_id),
    ),
  );
  return visibleIds.every((unitId) => suppliedIds.has(unitId));
};

export interface VersionedContextUnitIndex {
  localByState: Map<
    string,
    Map<string, Map<string, LocalContextUnit>>
  >;
  globalByState: Map<string, Map<string, GlobalContextUnit>>;
  allLocalUnits: Map<string, LocalContextUnit>;
  allGlobalUnits: Map<string, GlobalContextUnit>;
}

const versionedContextUnitIndexCache = new WeakMap<
  ProvenanceDataset,
  VersionedContextUnitIndex
>();

/**
 * Replay state deltas once while retaining the exact unit version active in
 * each state. Stable IDs express identity, not immutable role or content.
 */
export const getVersionedContextUnitIndex = (
  dataset: ProvenanceDataset,
): VersionedContextUnitIndex => {
  const cached = versionedContextUnitIndexCache.get(dataset);
  if (cached) return cached;

  const localActive = new Map<string, Map<string, LocalContextUnit>>(
    dataset.description.agents.map((agent) => [agent.agent_id, new Map()]),
  );
  const globalActive = new Map<string, GlobalContextUnit>();
  const localByState = new Map<
    string,
    Map<string, Map<string, LocalContextUnit>>
  >();
  const globalByState = new Map<string, Map<string, GlobalContextUnit>>();
  const allLocalUnits = new Map<string, LocalContextUnit>();
  const allGlobalUnits = new Map<string, GlobalContextUnit>();

  [...dataset.states]
    .sort((first, second) => first.state_index - second.state_index)
    .forEach((state) => {
      state.agents.forEach((agentState) => {
        const active = localActive.get(agentState.agent_id) ?? new Map();
        localActive.set(agentState.agent_id, active);
        const supplied = [
          ...(agentState.snapshot_units ?? []),
          ...agentState.units,
        ];
        supplied.forEach((unit) => {
          allLocalUnits.set(
            `${agentState.agent_id}:${stableVersionedLocalUnitId(unit.unit_id)}`,
            unit,
          );
        });

        if (agentState.snapshot_units) {
          active.clear();
          agentState.snapshot_units.forEach((unit) => {
            active.set(stableVersionedLocalUnitId(unit.unit_id), unit);
          });
          return;
        }

        agentState.state_delta.removed_unit_ids.forEach((unitId) => {
          active.delete(stableVersionedLocalUnitId(unitId));
        });
        agentState.state_delta.modified_units.forEach(({ previous_unit_id: previousId }) => {
          active.delete(stableVersionedLocalUnitId(previousId));
        });
        const suppliedById = new Map(
          agentState.units.map((unit) => [
            stableVersionedLocalUnitId(unit.unit_id),
            unit,
          ]),
        );
        [
          // A continuing identity may carry fresh raw evidence without a
          // semantic modification; replay that supplied representation too.
          ...agentState.state_delta.unchanged_unit_ids,
          ...agentState.state_delta.added_unit_ids,
          ...agentState.state_delta.modified_units.map(
            ({ current_unit_id: currentId }) => currentId,
          ),
        ].forEach((unitId) => {
          const stableId = stableVersionedLocalUnitId(unitId);
          const unit =
            suppliedById.get(stableId) ??
            allLocalUnits.get(`${agentState.agent_id}:${stableId}`);
          if (unit) active.set(stableId, unit);
        });
        const declaredVisibleIds = new Set(
          [
            ...agentState.state_delta.unchanged_unit_ids,
            ...agentState.state_delta.added_unit_ids,
            ...agentState.state_delta.modified_units.map(
              ({ current_unit_id: currentId }) => currentId,
            ),
          ].map(stableVersionedLocalUnitId),
        );
        if (declaredVisibleIds.size > 0) {
          Array.from(active.keys()).forEach((stableId) => {
            if (!declaredVisibleIds.has(stableId)) active.delete(stableId);
          });
        }
      });

      const presentAgentIds = new Set(
        state.agents.map((agentState) => agentState.agent_id),
      );
      localByState.set(
        state.state_id,
        new Map(
          Array.from(localActive)
            .filter(([agentId]) => presentAgentIds.has(agentId))
            .map(([agentId, units]) => [agentId, new Map(units)]),
        ),
      );

      const suppliedGlobal = new Map(
        state.global.units.map((unit) => [
          stableVersionedGlobalUnitId(unit.global_unit_id),
          unit,
        ]),
      );
      state.global.units.forEach((unit) => {
        allGlobalUnits.set(
          stableVersionedGlobalUnitId(unit.global_unit_id),
          unit,
        );
      });
      if (hasAuthoritativeGlobalContextSnapshot(state)) {
        globalActive.clear();
        suppliedGlobal.forEach((unit, stableId) => {
          globalActive.set(stableId, unit);
        });
      } else {
        state.state_delta.removed_global_unit_ids.forEach((unitId) => {
          globalActive.delete(stableVersionedGlobalUnitId(unitId));
        });
        state.state_delta.modified_global_unit_pairs.forEach(([previousId]) => {
          globalActive.delete(stableVersionedGlobalUnitId(previousId));
        });
        [
          ...state.state_delta.added_global_unit_ids,
          ...state.state_delta.modified_global_unit_pairs.map(
            ([, currentId]) => currentId,
          ),
        ].forEach((unitId) => {
          const stableId = stableVersionedGlobalUnitId(unitId);
          const unit =
            suppliedGlobal.get(stableId) ?? allGlobalUnits.get(stableId);
          if (unit) globalActive.set(stableId, unit);
        });
      }
      globalByState.set(state.state_id, new Map(globalActive));
    });

  const index: VersionedContextUnitIndex = {
    localByState,
    globalByState,
    allLocalUnits,
    allGlobalUnits,
  };
  versionedContextUnitIndexCache.set(dataset, index);
  return index;
};
