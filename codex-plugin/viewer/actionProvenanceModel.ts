import { calculateGlobalMembershipOnlyModifiedUnitIds } from "./contextProvenanceLayout";
import {
  getVersionedContextUnitIndex,
  hasAuthoritativeGlobalContextSnapshot,
  type VersionedContextUnitIndex,
} from "./contextVersionedUnits";
import type {
  AgentAction,
  ContextRole,
  ContextState,
  CrossAgentContextLink,
  GlobalAction,
  GlobalContextUnit,
  LocalContextUnit,
  ProvenanceDataset,
  ProvenanceOperation,
} from "./provenanceTypes";

export type OperationId = ProvenanceOperation["operation_id"];
export type StateId = ContextState["state_id"];
export type ActionId = string;
export type AgentId = string;

export const GLOBAL_ACTION_AGENT_ID = "GLOBAL";

export const ACTION_PROVENANCE_ROLE_ORDER: readonly ContextRole[] = [
  "c_goal",
  "c_instr",
  "c_tools",
  "c_know",
  "c_artifact",
  "c_state",
  "c_mem",
];

export const stableActionLocalUnitId = (id: string) =>
  id.replace(/^S\d+(?=A\d+U)/, "");

export const stableActionGlobalUnitId = (id: string) =>
  id.replace(/^S\d+(?=G)/, "");

export interface IndexedAction {
  id: ActionId;
  agentId: AgentId;
  title: string;
  summary: string;
  status: string;
  operationIds: readonly OperationId[];
  startOperationId: OperationId;
  endOperationId: OperationId;
  startStateId: StateId;
  endStateId: StateId;
  startOperationIndex: number;
  endOperationIndex: number;
  startStateIndex: number;
  endStateIndex: number;
}

export interface ActionUnitIdGroups {
  unchanged: readonly string[];
  modified: readonly string[];
  removed: readonly string[];
  added: readonly string[];
}

export interface ActionUnitGroups {
  unchanged: LocalContextUnit[];
  modified: LocalContextUnit[];
  removed: LocalContextUnit[];
  added: LocalContextUnit[];
}

export interface IndexedCrossAgentLink {
  stateId: StateId;
  stateIndex: number;
  link: CrossAgentContextLink;
}

export interface ProvenanceSnapshotAccess {
  getLocalSnapshot(
    stateId: StateId,
    agentId: AgentId,
  ): ReadonlyMap<string, LocalContextUnit>;

  getGlobalSnapshot(
    stateId: StateId,
  ): ReadonlyMap<string, LocalContextUnit>;

  getGlobalMembership(
    stateId: StateId,
  ): ReadonlyMap<string, ReadonlySet<AgentId>>;
}

export interface ActionProvenanceModel {
  operationById: ReadonlyMap<OperationId, ProvenanceOperation>;
  operationIndexById: ReadonlyMap<OperationId, number>;
  actionsByAgentId: ReadonlyMap<AgentId, readonly IndexedAction[]>;
  actionById: ReadonlyMap<ActionId, IndexedAction>;
  rawUnitGroupsByActionId: ReadonlyMap<ActionId, ActionUnitIdGroups>;
  unitGroupsByActionId: ReadonlyMap<ActionId, ActionUnitGroups>;
  crossAgentLinksByOperationId: ReadonlyMap<
    OperationId,
    readonly IndexedCrossAgentLink[]
  >;
  snapshots: ProvenanceSnapshotAccess;

  stateById: ReadonlyMap<StateId, ContextState>;
  stateIndexById: ReadonlyMap<StateId, number>;
  localUnitByStableId: ReadonlyMap<string, LocalContextUnit>;
  globalUnitByStableId: ReadonlyMap<string, LocalContextUnit>;
  globalMembershipOnlyIdsByState: ReadonlyMap<StateId, ReadonlySet<string>>;
}

export interface ActionDetailCell {
  operationId: OperationId;
  operationNumber: number;
  stateId: StateId;
  units: LocalContextUnit[];
  unchangedUnitIds: Set<string>;
}

const EMPTY_LOCAL_SNAPSHOT: ReadonlyMap<string, LocalContextUnit> = new Map();
const EMPTY_GLOBAL_MEMBERSHIP: ReadonlyMap<
  string,
  ReadonlySet<AgentId>
> = new Map();

const completeActionTitle = (
  title: string,
  activitySummary: string | undefined,
  purpose: string,
) =>
  title.trim().endsWith("…") && activitySummary?.trim()
    ? activitySummary
    : title || activitySummary || purpose;

const actionFromAgent = (action: AgentAction): Omit<
  IndexedAction,
  | "startOperationIndex"
  | "endOperationIndex"
  | "startStateIndex"
  | "endStateIndex"
> => ({
  id: action.action_id,
  agentId: action.agent_id,
  title: action.purpose?.trim() || completeActionTitle(action.title, action.activity_summary, action.purpose),
  summary:
    action.summary || action.activity_summary || action.outcome || action.purpose,
  status: action.status,
  operationIds: action.operation_ids,
  startOperationId: action.start_operation_id,
  endOperationId: action.end_operation_id,
  startStateId: action.start_state_id,
  endStateId: action.end_state_id,
});

const actionFromGlobal = (action: GlobalAction): Omit<
  IndexedAction,
  | "startOperationIndex"
  | "endOperationIndex"
  | "startStateIndex"
  | "endStateIndex"
> => ({
  id: action.global_action_id,
  agentId: GLOBAL_ACTION_AGENT_ID,
  title: action.purpose?.trim() || completeActionTitle(action.title, action.activity_summary, action.purpose),
  summary:
    action.summary || action.activity_summary || action.outcome || action.purpose,
  status: action.status,
  operationIds: action.operation_ids,
  startOperationId: action.start_operation_id,
  endOperationId: action.end_operation_id,
  startStateId: action.start_state_id,
  endStateId: action.end_state_id,
});

const createLocalUnitIndex = (data: ProvenanceDataset) => {
  const localUnitByStableId = new Map<string, LocalContextUnit>();
  data.states.forEach((state) => {
    state.agents.forEach((agentState) => {
      [...agentState.units, ...(agentState.snapshot_units ?? [])].forEach(
        (unit) => {
          localUnitByStableId.set(stableActionLocalUnitId(unit.unit_id), unit);
        },
      );
    });
  });
  return localUnitByStableId;
};

const createGlobalUnitIndex = (
  data: ProvenanceDataset,
  localUnitByStableId: ReadonlyMap<string, LocalContextUnit>,
) => {
  const definitions = new Map<
    string,
    (typeof data.states)[number]["global"]["units"][number]
  >();
  data.states.forEach((state) => {
    state.global.units.forEach((unit) => {
      definitions.set(
        stableActionGlobalUnitId(unit.global_unit_id),
        unit,
      );
    });
  });

  return new Map<string, LocalContextUnit>(
    Array.from(definitions, ([stableId, unit]) => {
      const representative = unit.member_unit_ids
        .map((memberId) =>
          localUnitByStableId.get(stableActionLocalUnitId(memberId)),
        )
        .find((candidate) => candidate !== undefined);
      return [
        stableId,
        {
          unit_id: stableId,
          content: representative?.content ?? unit.summary,
          summary: unit.summary,
          role: unit.role,
          kind: representative?.kind ?? "global_context_unit",
          origin: representative?.origin ?? {
            source_type: "global",
            source_agent_id: null,
            raw_ref: unit.global_unit_id,
          },
        },
      ] as const;
    }),
  );
};

const cloneMembership = (
  membership: ReadonlyMap<string, ReadonlySet<AgentId>>,
) =>
  new Map(
    Array.from(membership, ([unitId, agentIds]) => [
      unitId,
      new Set(agentIds),
    ] as const),
  );

const applyGlobalMembershipState = (
  active: Map<string, Set<AgentId>>,
  state: ContextState,
) => {
  if (hasAuthoritativeGlobalContextSnapshot(state)) {
    active.clear();
    state.global.units.forEach((unit) => {
      active.set(
        stableActionGlobalUnitId(unit.global_unit_id),
        new Set(unit.member_agents),
      );
    });
    (state.global_to_local ?? []).forEach((mapping) => {
      const stableId = stableActionGlobalUnitId(mapping.global_unit_id);
      const agentIds = active.get(stableId) ?? new Set<AgentId>();
      agentIds.add(mapping.target_agent_id);
      active.set(stableId, agentIds);
    });
    return;
  }

  state.state_delta.removed_global_unit_ids.forEach((unitId) => {
    active.delete(stableActionGlobalUnitId(unitId));
  });
  state.state_delta.modified_global_unit_pairs.forEach(([previousId]) => {
    active.delete(stableActionGlobalUnitId(previousId));
  });
  const changedIds = new Set([
    ...state.state_delta.added_global_unit_ids.map(stableActionGlobalUnitId),
    ...state.state_delta.modified_global_unit_pairs.map(([, currentId]) =>
      stableActionGlobalUnitId(currentId),
    ),
  ]);
  changedIds.forEach((unitId) => active.set(unitId, new Set()));
  state.global.units.forEach((unit) => {
    const stableId = stableActionGlobalUnitId(unit.global_unit_id);
    if (!changedIds.has(stableId)) return;
    const agentIds = active.get(stableId) ?? new Set<AgentId>();
    unit.member_agents.forEach((agentId) => agentIds.add(agentId));
    active.set(stableId, agentIds);
  });
  (state.global_to_local ?? []).forEach((mapping) => {
    const stableId = stableActionGlobalUnitId(mapping.global_unit_id);
    const agentIds = active.get(stableId) ?? new Set<AgentId>();
    agentIds.add(mapping.target_agent_id);
    active.set(stableId, agentIds);
  });
};

const createActionGlobalDisplayUnit = (
  versionedUnits: VersionedContextUnitIndex,
  stateId: StateId,
  unit: GlobalContextUnit,
): LocalContextUnit => {
  const stateLocalUnits = versionedUnits.localByState.get(stateId);
  const representative = unit.member_unit_ids
    .map((memberUnitId) => {
      const memberStableId = stableActionLocalUnitId(memberUnitId);
      const ownerId = memberStableId.match(/^(A\d+)U/)?.[1];
      if (ownerId) {
        return stateLocalUnits?.get(ownerId)?.get(memberStableId);
      }
      return Array.from(stateLocalUnits?.values() ?? [])
        .map((units) => units.get(memberStableId))
        .find((candidate) => candidate !== undefined);
    })
    .find((candidate) => candidate !== undefined);
  return {
    unit_id: stableActionGlobalUnitId(unit.global_unit_id),
    content: representative?.content ?? unit.summary,
    summary: unit.summary,
    role: unit.role,
    kind: representative?.kind ?? "global_context_unit",
    origin: representative?.origin ?? {
      source_type: "global",
      source_agent_id: null,
      raw_ref: unit.global_unit_id,
    },
  };
};

const createSnapshotAccess = (
  data: ProvenanceDataset,
  versionedUnits: VersionedContextUnitIndex,
): ProvenanceSnapshotAccess => {
  const states = [...data.states].sort(
    (first, second) => first.state_index - second.state_index,
  );
  const statePositionById = new Map(
    states.map((state, position) => [state.state_id, position]),
  );
  const globalCache = new Map<
    StateId,
    ReadonlyMap<string, LocalContextUnit>
  >();
  const membershipCache = new Map<
    number,
    ReadonlyMap<string, ReadonlySet<AgentId>>
  >();

  const getLocalSnapshot = (stateId: StateId, agentId: AgentId) =>
    versionedUnits.localByState.get(stateId)?.get(agentId) ??
    EMPTY_LOCAL_SNAPSHOT;

  const getGlobalSnapshot = (stateId: StateId) => {
    const cached = globalCache.get(stateId);
    if (cached) return cached;
    const position = statePositionById.get(stateId);
    if (position === undefined) return EMPTY_LOCAL_SNAPSHOT;
    const state = states[position];
    const visibleIds = ACTION_PROVENANCE_ROLE_ORDER.flatMap(
      (role) => state.global.role_baskets[role] ?? [],
    ).map(stableActionGlobalUnitId);
    const snapshot = new Map<string, LocalContextUnit>();
    const stateGlobalUnits = versionedUnits.globalByState.get(stateId);
    visibleIds.forEach((stableId) => {
      const unit = stateGlobalUnits?.get(stableId);
      if (!unit) return;
      snapshot.set(
        stableId,
        createActionGlobalDisplayUnit(versionedUnits, stateId, unit),
      );
    });
    globalCache.set(stateId, snapshot);
    return snapshot;
  };

  const getGlobalMembership = (stateId: StateId) => {
    const targetPosition = statePositionById.get(stateId);
    if (targetPosition === undefined) return EMPTY_GLOBAL_MEMBERSHIP;
    const exact = membershipCache.get(targetPosition);
    if (exact) return exact;

    let startPosition = -1;
    let active = new Map<string, Set<AgentId>>();
    for (let position = targetPosition; position >= 0; position -= 1) {
      const cached = membershipCache.get(position);
      if (cached) {
        active = cloneMembership(cached);
        startPosition = position;
        break;
      }
      if (hasAuthoritativeGlobalContextSnapshot(states[position])) {
        applyGlobalMembershipState(active, states[position]);
        startPosition = position;
        break;
      }
    }
    for (
      let position = startPosition + 1;
      position <= targetPosition;
      position += 1
    ) {
      applyGlobalMembershipState(active, states[position]);
    }
    const snapshot = cloneMembership(active);
    membershipCache.set(targetPosition, snapshot);
    return snapshot;
  };

  return {
    getLocalSnapshot,
    getGlobalSnapshot,
    getGlobalMembership,
  };
};

interface IndexedUnitVersion {
  stateIndex: number;
  unit: LocalContextUnit;
}

interface ActionUnitVersionHistories {
  localByAgentId: Map<
    AgentId,
    Map<string, IndexedUnitVersion[]>
  >;
  global: Map<string, IndexedUnitVersion[]>;
}

const appendUnitVersion = (
  histories: Map<string, IndexedUnitVersion[]>,
  stableId: string,
  version: IndexedUnitVersion,
) => {
  const versions = histories.get(stableId) ?? [];
  versions.push(version);
  histories.set(stableId, versions);
};

const createActionUnitVersionHistories = (
  data: ProvenanceDataset,
  versionedUnits: VersionedContextUnitIndex,
): ActionUnitVersionHistories => {
  const localByAgentId = new Map<
    AgentId,
    Map<string, IndexedUnitVersion[]>
  >();
  const global = new Map<string, IndexedUnitVersion[]>();

  [...data.states]
    .sort((first, second) => first.state_index - second.state_index)
    .forEach((state) => {
      state.agents.forEach((agentState) => {
        const histories = localByAgentId.get(agentState.agent_id) ?? new Map();
        localByAgentId.set(agentState.agent_id, histories);
        const versionsInState = new Map(
          [
            ...(agentState.snapshot_units ?? []),
            ...agentState.units,
          ].map((unit) => [stableActionLocalUnitId(unit.unit_id), unit]),
        );
        versionsInState.forEach((unit, stableId) => {
          appendUnitVersion(histories, stableId, {
            stateIndex: state.state_index,
            unit,
          });
        });
      });

      state.global.units.forEach((unit) => {
        const stableId = stableActionGlobalUnitId(unit.global_unit_id);
        appendUnitVersion(global, stableId, {
          stateIndex: state.state_index,
          unit: createActionGlobalDisplayUnit(
            versionedUnits,
            state.state_id,
            unit,
          ),
        });
      });
    });

  return { localByAgentId, global };
};

const latestUnitVersionAtOrBefore = (
  versions: readonly IndexedUnitVersion[] | undefined,
  stateIndex: number,
) => {
  if (!versions || versions.length === 0) return undefined;
  let low = 0;
  let high = versions.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (versions[middle].stateIndex <= stateIndex) low = middle + 1;
    else high = middle;
  }
  return low > 0 ? versions[low - 1].unit : undefined;
};

const resolveActionUnitGroups = (
  action: IndexedAction,
  raw: ActionUnitIdGroups,
  histories: ActionUnitVersionHistories,
  snapshots: ProvenanceSnapshotAccess,
): ActionUnitGroups => {
  const versionsByStableId =
    action.agentId === GLOBAL_ACTION_AGENT_ID
      ? histories.global
      : histories.localByAgentId.get(action.agentId) ?? new Map();
  const endSnapshot =
    action.agentId === GLOBAL_ACTION_AGENT_ID
      ? snapshots.getGlobalSnapshot(action.endStateId)
      : snapshots.getLocalSnapshot(action.endStateId, action.agentId);
  const resolve = (ids: readonly string[], preferEndSnapshot: boolean) =>
    ids.flatMap((stableId) => {
      const unit =
        (preferEndSnapshot ? endSnapshot.get(stableId) : undefined) ??
        latestUnitVersionAtOrBefore(
          versionsByStableId.get(stableId),
          action.endStateIndex,
        );
      return unit ? [unit] : [];
    });
  return {
    unchanged: resolve(raw.unchanged, true),
    modified: resolve(raw.modified, true),
    removed: resolve(raw.removed, false),
    added: resolve(raw.added, true),
  };
};

const uniqueIds = (ids: Iterable<string>) => Array.from(new Set(ids));

interface IndexedActionDelta {
  stateIndex: number;
  addedIds: readonly string[];
  removedIds: readonly string[];
  modifiedIds: readonly string[];
}

const createActionDeltaIndexes = (states: readonly ContextState[]) => {
  const globalDeltas: IndexedActionDelta[] = [];
  const localDeltasByAgentId = new Map<AgentId, IndexedActionDelta[]>();

  states.forEach((state) => {
    const globalDelta: IndexedActionDelta = {
      stateIndex: state.state_index,
      addedIds: state.state_delta.added_global_unit_ids.map(
        stableActionGlobalUnitId,
      ),
      removedIds: state.state_delta.removed_global_unit_ids.map(
        stableActionGlobalUnitId,
      ),
      modifiedIds: state.state_delta.modified_global_unit_pairs.map(
        ([, currentId]) => stableActionGlobalUnitId(currentId),
      ),
    };
    if (
      globalDelta.addedIds.length > 0 ||
      globalDelta.removedIds.length > 0 ||
      globalDelta.modifiedIds.length > 0
    ) {
      globalDeltas.push(globalDelta);
    }

    state.agents.forEach((agentState) => {
      const localDelta: IndexedActionDelta = {
        stateIndex: state.state_index,
        addedIds: agentState.state_delta.added_unit_ids.map(
          stableActionLocalUnitId,
        ),
        removedIds: agentState.state_delta.removed_unit_ids.map(
          stableActionLocalUnitId,
        ),
        modifiedIds: agentState.state_delta.modified_units.map(
          ({ current_unit_id: currentId }) => stableActionLocalUnitId(currentId),
        ),
      };
      if (
        localDelta.addedIds.length === 0 &&
        localDelta.removedIds.length === 0 &&
        localDelta.modifiedIds.length === 0
      ) {
        return;
      }
      const agentDeltas =
        localDeltasByAgentId.get(agentState.agent_id) ?? [];
      agentDeltas.push(localDelta);
      localDeltasByAgentId.set(agentState.agent_id, agentDeltas);
    });
  });
  return { globalDeltas, localDeltasByAgentId };
};

const firstDeltaAfter = (
  deltas: readonly IndexedActionDelta[],
  stateIndex: number,
) => {
  let low = 0;
  let high = deltas.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (deltas[middle].stateIndex <= stateIndex) low = middle + 1;
    else high = middle;
  }
  return low;
};

const createRawActionUnitGroups = (
  action: IndexedAction,
  deltas: readonly IndexedActionDelta[],
  snapshots: ProvenanceSnapshotAccess,
): ActionUnitIdGroups => {
  const isGlobal = action.agentId === GLOBAL_ACTION_AGENT_ID;
  const startSnapshot = isGlobal
    ? snapshots.getGlobalSnapshot(action.startStateId)
    : snapshots.getLocalSnapshot(action.startStateId, action.agentId);
  const endSnapshot = isGlobal
    ? snapshots.getGlobalSnapshot(action.endStateId)
    : snapshots.getLocalSnapshot(action.endStateId, action.agentId);
  const addedIds = new Set<string>();
  const removedIds = new Set<string>();
  const modifiedIds = new Set<string>();

  for (
    let index = firstDeltaAfter(deltas, action.startStateIndex);
    index < deltas.length &&
    deltas[index].stateIndex <= action.endStateIndex;
    index += 1
  ) {
    const delta = deltas[index];
    delta.addedIds.forEach((id) => addedIds.add(id));
    delta.removedIds.forEach((id) => removedIds.add(id));
    delta.modifiedIds.forEach((id) => modifiedIds.add(id));
  }

  const changedIds = new Set([
    ...addedIds,
    ...removedIds,
    ...modifiedIds,
  ]);
  return {
    unchanged: Array.from(startSnapshot.keys()).filter(
      (stableId) => endSnapshot.has(stableId) && !changedIds.has(stableId),
    ),
    modified: uniqueIds(modifiedIds),
    removed: uniqueIds(removedIds),
    added: uniqueIds(addedIds),
  };
};

const actionModelCache = new WeakMap<
  ProvenanceDataset,
  ActionProvenanceModel | undefined
>();

export const getActionProvenanceModel = (
  data: ProvenanceDataset,
): ActionProvenanceModel | undefined => {
  if (actionModelCache.has(data)) return actionModelCache.get(data);
  if (!data.actions) {
    actionModelCache.set(data, undefined);
    return undefined;
  }

  const operationById = new Map(
    data.operations.map((operation) => [operation.operation_id, operation]),
  );
  const operationIndexById = new Map(
    data.operations.map((operation) => [
      operation.operation_id,
      operation.operation_index,
    ]),
  );
  const stateById = new Map(
    data.states.map((state) => [state.state_id, state]),
  );
  const stateIndexById = new Map(
    data.states.map((state) => [state.state_id, state.state_index]),
  );
  const localUnitByStableId = createLocalUnitIndex(data);
  const globalUnitByStableId = createGlobalUnitIndex(
    data,
    localUnitByStableId,
  );
  const versionedUnits = getVersionedContextUnitIndex(data);
  const snapshots = createSnapshotAccess(data, versionedUnits);

  const actions = [
    ...data.actions.global_actions.map(actionFromGlobal),
    ...data.actions.agent_actions.map(actionFromAgent),
  ].map((action): IndexedAction => ({
    ...action,
    startOperationIndex: operationIndexById.get(action.startOperationId) ?? 0,
    endOperationIndex: operationIndexById.get(action.endOperationId) ?? 0,
    startStateIndex: stateIndexById.get(action.startStateId) ?? 0,
    endStateIndex:
      stateIndexById.get(action.endStateId) ??
      stateIndexById.get(action.startStateId) ??
      0,
  }));
  const actionsByAgentId = new Map<AgentId, IndexedAction[]>();
  actions.forEach((action) => {
    const agentActions = actionsByAgentId.get(action.agentId) ?? [];
    agentActions.push(action);
    actionsByAgentId.set(action.agentId, agentActions);
  });
  actionsByAgentId.forEach((agentActions) => {
    agentActions.sort(
      (first, second) =>
        first.startOperationIndex - second.startOperationIndex,
    );
  });
  const actionById = new Map(actions.map((action) => [action.id, action]));
  const sortedStates = [...data.states].sort(
    (first, second) => first.state_index - second.state_index,
  );
  const { globalDeltas, localDeltasByAgentId } =
    createActionDeltaIndexes(sortedStates);
  const rawUnitGroupsByActionId = new Map(
    actions.map((action) => [
      action.id,
      createRawActionUnitGroups(
        action,
        action.agentId === GLOBAL_ACTION_AGENT_ID
          ? globalDeltas
          : localDeltasByAgentId.get(action.agentId) ?? [],
        snapshots,
      ),
    ] as const),
  );
  const unitVersionHistories = createActionUnitVersionHistories(
    data,
    versionedUnits,
  );
  const unitGroupsByActionId = new Map(
    actions.map((action) => [
      action.id,
      resolveActionUnitGroups(
        action,
        rawUnitGroupsByActionId.get(action.id) ?? {
          unchanged: [],
          modified: [],
          removed: [],
          added: [],
        },
        unitVersionHistories,
        snapshots,
      ),
    ] as const),
  );
  const crossAgentLinksByOperationId = new Map<
    OperationId,
    IndexedCrossAgentLink[]
  >();
  sortedStates.forEach((state) => {
    (state.cross_agent_links ?? []).forEach((link) => {
      const links = crossAgentLinksByOperationId.get(link.operation_id) ?? [];
      links.push({
        stateId: state.state_id,
        stateIndex: state.state_index,
        link,
      });
      crossAgentLinksByOperationId.set(link.operation_id, links);
    });
  });

  const model: ActionProvenanceModel = {
    operationById,
    operationIndexById,
    actionsByAgentId,
    actionById,
    rawUnitGroupsByActionId,
    unitGroupsByActionId,
    crossAgentLinksByOperationId,
    snapshots,
    stateById,
    stateIndexById,
    localUnitByStableId,
    globalUnitByStableId,
    globalMembershipOnlyIdsByState:
      calculateGlobalMembershipOnlyModifiedUnitIds(data.states),
  };
  actionModelCache.set(data, model);
  return model;
};

const roleSort = (first: LocalContextUnit, second: LocalContextUnit) =>
  ACTION_PROVENANCE_ROLE_ORDER.indexOf(first.role) -
    ACTION_PROVENANCE_ROLE_ORDER.indexOf(second.role) ||
  first.unit_id.localeCompare(second.unit_id);

const filterUnitsByRole = (
  units: readonly LocalContextUnit[],
  selectedRoles: ReadonlySet<ContextRole>,
) =>
  units
    .filter((unit) => selectedRoles.has(unit.role))
    .sort(roleSort);

export const filterActionUnitGroups = (
  model: ActionProvenanceModel,
  action: IndexedAction,
  selectedRoles: ReadonlySet<ContextRole>,
): ActionUnitGroups => {
  const groups = model.unitGroupsByActionId.get(action.id) ?? {
    unchanged: [],
    modified: [],
    removed: [],
    added: [],
  };
  return {
    unchanged: filterUnitsByRole(groups.unchanged, selectedRoles),
    modified: filterUnitsByRole(groups.modified, selectedRoles),
    removed: filterUnitsByRole(groups.removed, selectedRoles),
    added: filterUnitsByRole(groups.added, selectedRoles),
  };
};

export const selectActionsInOperationRange = (
  actions: readonly IndexedAction[],
  operationRange: readonly [number, number],
) => {
  const startIndex = operationRange[0] - 1;
  const endIndex = operationRange[1] - 1;
  return actions.filter(
    (action) =>
      action.endOperationIndex >= startIndex &&
      action.startOperationIndex <= endIndex,
  );
};

const sortActionDetailUnits = (
  units: readonly LocalContextUnit[],
  unchangedUnitIds: ReadonlySet<string>,
) =>
  [...units].sort((first, second) => {
    const roleOrder =
      ACTION_PROVENANCE_ROLE_ORDER.indexOf(first.role) -
      ACTION_PROVENANCE_ROLE_ORDER.indexOf(second.role);
    if (roleOrder !== 0) return roleOrder;
    const firstUnchanged = unchangedUnitIds.has(
      stableActionLocalUnitId(first.unit_id),
    );
    const secondUnchanged = unchangedUnitIds.has(
      stableActionLocalUnitId(second.unit_id),
    );
    if (firstUnchanged !== secondUnchanged) return firstUnchanged ? -1 : 1;
    return stableActionLocalUnitId(first.unit_id).localeCompare(
      stableActionLocalUnitId(second.unit_id),
    );
  });

export const createActionDetailCells = (
  model: ActionProvenanceModel,
  action: IndexedAction,
  selectedRoles: ReadonlySet<ContextRole>,
  operationRange: readonly [number, number],
): ActionDetailCell[] => {
  const isGlobal = action.agentId === GLOBAL_ACTION_AGENT_ID;
  return action.operationIds
    .flatMap((operationId) => {
      const operation = model.operationById.get(operationId);
      const operationIndex = model.operationIndexById.get(operationId);
      if (!operation || operationIndex === undefined) return [];
      const operationNumber = operationIndex + 1;
      return operationNumber >= operationRange[0] &&
        operationNumber <= operationRange[1]
        ? [{ operation, operationNumber }]
        : [];
    })
    .sort((first, second) => first.operationNumber - second.operationNumber)
    .map(({ operation, operationNumber }) => {
      const snapshot = isGlobal
        ? model.snapshots.getGlobalSnapshot(operation.before_state_id)
        : model.snapshots.getLocalSnapshot(
            operation.before_state_id,
            action.agentId,
          );
      const state = model.stateById.get(operation.before_state_id);
      const unchangedUnitIds = new Set(
        isGlobal
          ? [
              ...(state?.state_delta.unchanged_global_unit_ids ?? []).map(
                stableActionGlobalUnitId,
              ),
              ...(
                model.globalMembershipOnlyIdsByState.get(
                  operation.before_state_id,
                ) ?? []
              ),
            ]
          : (
              state?.agents.find(
                (agentState) => agentState.agent_id === action.agentId,
              )?.state_delta.unchanged_unit_ids ?? []
            ).map(stableActionLocalUnitId),
      );
      return {
        operationId: operation.operation_id,
        operationNumber,
        stateId: operation.before_state_id,
        units: sortActionDetailUnits(
          Array.from(snapshot.values()).filter((unit) =>
            selectedRoles.has(unit.role),
          ),
          unchangedUnitIds,
        ),
        unchangedUnitIds,
      };
    });
};

export const createExpandedActionDetailCells = (
  model: ActionProvenanceModel,
  actions: readonly IndexedAction[],
  expandedActionIds: ReadonlySet<ActionId>,
  selectedRoles: ReadonlySet<ContextRole>,
  operationRange: readonly [number, number],
) =>
  new Map(
    actions.flatMap((action) =>
      expandedActionIds.has(action.id)
        ? [[
            action.id,
            createActionDetailCells(
              model,
              action,
              selectedRoles,
              operationRange,
            ),
          ] as const]
        : [],
    ),
  );
