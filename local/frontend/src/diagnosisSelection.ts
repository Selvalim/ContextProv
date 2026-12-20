import { stableVersionedLocalUnitId, stableVersionedGlobalUnitId } from "./contextVersionedUnits";
import { contextUnitHighlightTargetKey, type ContextUnitHighlightTarget } from "./contextUnitProvenance";
import type { DiagnosticUnitRef, ResolvedInformationPoolRef } from "./diagnosisEvaluationTypes";
import type { ProvenanceDataset } from "./provenanceTypes";

/** Use the same occurrence selection as clicks in Provenance View. */
export function diagnosticSelectionTargets(data: ProvenanceDataset, observations: readonly { unit: DiagnosticUnitRef; pool: ResolvedInformationPoolRef; stateId?: string }[]): ContextUnitHighlightTarget[] {
  const targets = observations.flatMap(({ unit, pool, stateId: observedStateId }) => {
    const operation = data.operations.find(op => op.operation_id === (unit.type === 'input_unit' ? unit.operationId : pool.operationId));
    const stateId = unit.type === 'input_unit' ? operation?.before_state_id : observedStateId ?? ('stateId' in pool ? pool.stateId : operation?.before_state_id);
    if (!stateId) return [];
    if (unit.type === 'input_unit') {
      return (operation?.input.local_to_input ?? [])
        .filter(mapping => mapping.target_input_unit_id === unit.unitId)
        .flatMap(mapping => mapping.source_unit_ids.map(unitId => ({
          agentId: mapping.source_agent_id, stateId, unitId: stableVersionedLocalUnitId(unitId),
        })));
    }
    return [{ agentId: unit.type === 'global_unit' ? 'GLOBAL' : unit.agentId,
      stateId, unitId: unit.type === 'global_unit' ? stableVersionedGlobalUnitId(unit.unitId) : stableVersionedLocalUnitId(unit.unitId) }];
  });
  return [...new Map(targets.map(target => [contextUnitHighlightTargetKey(target), target])).values()];
}
