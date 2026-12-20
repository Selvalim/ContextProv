import type { GlobalContextUnit, LocalContextUnit, ProvenanceDataset } from "./provenanceTypes";
import { getVersionedContextUnitIndex, stableVersionedLocalUnitId as stableLocalContextUnitId, stableVersionedGlobalUnitId as stableGlobalContextUnitId } from "./contextVersionedUnits";

/** Shared full metadata for a global unit at one exact snapshot. */
export const globalDisplayUnit = (
    data: ProvenanceDataset,
    stateId: string,
    unit: GlobalContextUnit,
  ): LocalContextUnit => {
    const localUnitsByAgent = getVersionedContextUnitIndex(data).localByState.get(stateId);
    const representativeUnit = unit.member_unit_ids
      .map((memberUnitId) => {
        const stableId = stableLocalContextUnitId(memberUnitId);
        const ownerId = stableId.match(/^(A\d+)U/)?.[1];
        if (ownerId) return localUnitsByAgent?.get(ownerId)?.get(stableId);
        return Array.from(localUnitsByAgent?.values() ?? [])
          .map((units) => units.get(stableId))
          .find((memberUnit) => memberUnit !== undefined);
      })
      .find((memberUnit) => memberUnit !== undefined);
    const stableId = stableGlobalContextUnitId(unit.global_unit_id);
    return {
      unit_id: stableId,
      content: representativeUnit?.content ?? unit.summary,
      summary: unit.summary,
      role: unit.role,
      kind: representativeUnit?.kind ?? "global_context_unit",
      origin: representativeUnit?.origin ?? {
        source_type: "global",
        source_agent_id: null,
        raw_ref: unit.global_unit_id,
      },
    };
  };
