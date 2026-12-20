import type { LocalContextUnit, ProvenanceDataset } from "./provenanceTypes";
import { getVersionedContextUnitIndex, stableVersionedLocalUnitId } from "./contextVersionedUnits";

/** Compatibility placeholder, not an explanation recorded in the trace. */
export const LEGACY_UNIT_CHANGE_DESCRIPTION =
  "Legacy dataset records a modification; no change explanation was recorded.";

export interface LocalUnitChange {
  description: string;
  beforeStateId?: string;
  afterStateId: string;
  before?: LocalContextUnit;
  after?: LocalContextUnit;
}

/** A modified action block holds the latest revision inside that action.
 * Its end snapshot may merely carry that revision forward, so search actual
 * modification records, excluding the action's pre-operation snapshot. */
export function resolveActionLocalUnitChange(
  data: ProvenanceDataset,
  action: { agentId: string; startStateIndex: number; endStateIndex: number },
  unitId: string,
): LocalUnitChange | undefined {
  const stableId = stableVersionedLocalUnitId(unitId);
  const state = data.states.filter((candidate) =>
    candidate.state_index > action.startStateIndex && candidate.state_index <= action.endStateIndex &&
    candidate.agents.some((agent) => agent.agent_id === action.agentId &&
      agent.state_delta.modified_units.some((change) => stableVersionedLocalUnitId(change.current_unit_id) === stableId)),
  ).sort((a, b) => b.state_index - a.state_index)[0];
  return state ? resolveLocalUnitChange(data, state.state_id, stableId, action.agentId) : undefined;
}

/** Resolve only the two recorded states; a stable UID is never a latest-version lookup. */
export function resolveLocalUnitChange(data: ProvenanceDataset, stateId: string, unitId: string, agentId?: string): LocalUnitChange | undefined {
  const state = data.states.find((item) => item.state_id === stateId);
  const stableId = stableVersionedLocalUnitId(unitId);
  const agent = state?.agents.find((item) => (!agentId || item.agent_id === agentId) && item.state_delta.modified_units.some((change) => stableVersionedLocalUnitId(change.current_unit_id) === stableId));
  const change = agent?.state_delta.modified_units.find((item) => stableVersionedLocalUnitId(item.current_unit_id) === stableId);
  if (!state || !agent || !change) return undefined;
  const operation = data.operations.find((item) => item.operation_id === state.after_operation_id && item.after_state_id === stateId);
  const beforeStateId = operation?.before_state_id ?? data.states.find((item) => item.state_index === state.state_index - 1)?.state_id;
  const index = getVersionedContextUnitIndex(data);
  return {
    description: change.description,
    beforeStateId,
    afterStateId: stateId,
    before: beforeStateId ? index.localByState.get(beforeStateId)?.get(agent.agent_id)?.get(stableVersionedLocalUnitId(change.previous_unit_id)) : undefined,
    after: index.localByState.get(stateId)?.get(agent.agent_id)?.get(stableId),
  };
}
