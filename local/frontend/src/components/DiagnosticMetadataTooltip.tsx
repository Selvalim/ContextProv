import { globalDisplayUnit } from "../contextGlobalDisplayUnit";
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import type { DiagnosticUnitRef, ResolvedInformationPoolRef } from '../diagnosisEvaluationTypes';
import type { DiagnosticLineageNode } from '../diagnosisLineage';
import type { ContextRole, ProvenanceDataset } from '../provenanceTypes';
import { getVersionedContextUnitIndex, stableVersionedLocalUnitId, stableVersionedGlobalUnitId } from '../contextVersionedUnits';
import { UnitMetadataTooltip, tooltipPosition } from './UnitMetadataTooltip';
import { OperationMetadataTooltip } from './OperationMetadataTooltip';
import { useUnitDetail } from './UnitDetailDrawer';

export interface DiagnosticTooltipTarget {
  unit?: DiagnosticUnitRef;
  stateId?: string;
  operationId?: string;
  role?: ContextRole;
  detail?: string;
  pool?: ResolvedInformationPoolRef;
}
export const diagnosticUnitTooltip = (target: DiagnosticTooltipTarget) => ({
  'data-diagnostic-tooltip': JSON.stringify(target),
});
export const diagnosticNodeTooltip = (node: DiagnosticLineageNode) => node.type === 'operation'
  ? { 'data-diagnostic-operation': node.operationId }
  : node.unit ? diagnosticUnitTooltip(node) : {};

export function resolveDiagnosticTooltipUnit(data: ProvenanceDataset, target: DiagnosticTooltipTarget) {
  const ref = target.unit;
  if (!ref) return null;
  const operationId = ref.type === 'input_unit' ? ref.operationId : target.pool?.operationId ?? target.operationId;
  const operation = data.operations.find(value => value.operation_id === operationId);
  const stateId = target.stateId ?? (target.pool && 'stateId' in target.pool ? target.pool.stateId : undefined) ?? operation?.before_state_id;
  const ownerId = ref.type === 'agent_unit' ? ref.agentId : ref.type === 'input_unit' ? operation?.actor_agent_id : 'GLOBAL';
  const index = getVersionedContextUnitIndex(data);
  const local = ref.type === 'agent_unit' && stateId ? index.localByState.get(stateId)?.get(ref.agentId)?.get(stableVersionedLocalUnitId(ref.unitId)) : undefined;
  const global = ref.type === 'global_unit' && stateId ? index.globalByState.get(stateId)?.get(stableVersionedGlobalUnitId(ref.unitId)) : undefined;
  const input = ref.type === 'input_unit' ? operation?.input.input_units.find(unit => unit.input_unit_id === ref.unitId) : undefined;
  const value = local ?? input ?? (global && stateId ? globalDisplayUnit(data, stateId, global) : undefined);
  const role = value?.role ?? global?.role ?? target.role;
  if (!role) return null;
  const agent = data.description.agents.find(value => value.agent_id === ownerId);
  return {
    unit: { unitId: ref.unitId, role, kind: value?.kind ?? (global ? 'global' : 'context'),
      content: value?.content ?? global?.summary ?? target.detail ?? 'Content unavailable at this observation.',
      summary: value?.summary ?? global?.summary ?? '', origin: value && 'origin' in value ? value.origin : undefined },
    context: { stateId, operationId, owner: agent ? `${ownerId}: ${agent.description}` : ownerId,
      pool: ref.type === 'input_unit' ? 'Operation input' : ref.type === 'global_unit' ? 'Global information pool' : 'Agent information pool' },
  };
}

/** One delegated layer keeps the existing path-hover handlers intact. */
export function useDiagnosticMetadataTooltip(data: ProvenanceDataset, selectionKey: string | undefined) {
  const [hovered, setHovered] = useState<{ target: DiagnosticTooltipTarget; operationId?: string; left: number; top: number } | null>(null);
  const activeKey = useRef('');
  const { menuOpen } = useUnitDetail();
  const clear = () => { activeKey.current = ''; setHovered(null); };
  useEffect(clear, [data, selectionKey, menuOpen]);
  const onPointerMoveCapture = (event: PointerEvent<HTMLDivElement>) => {
    if (menuOpen) return;
    const element = (event.target as Element).closest<HTMLElement>('[data-diagnostic-tooltip], [data-diagnostic-operation]');
    if (!element) { if (activeKey.current) clear(); return; }
    const encoded = element.dataset.diagnosticTooltip;
    const operationId = element.dataset.diagnosticOperation;
    const key = encoded ?? operationId ?? '';
    if (key === activeKey.current) return;
    activeKey.current = key;
    setHovered({ target: encoded ? JSON.parse(encoded) : {}, operationId,
      ...tooltipPosition(event.clientX, event.clientY, operationId ? 400 : 360, operationId ? 500 : 390) });
  };
  const operation = hovered?.operationId ? data.operations.find(value => value.operation_id === hovered.operationId) : undefined;
  const resolved = hovered && !operation ? resolveDiagnosticTooltipUnit(data, hovered.target) : null;
  const tooltip = !hovered || menuOpen ? null : operation ? <OperationMetadataTooltip operation={operation}
    owner={data.description.agents.find(agent => agent.agent_id === operation.actor_agent_id)?.description ?? operation.actor_agent_id}
    left={hovered.left} top={hovered.top} /> : resolved ? <UnitMetadataTooltip {...resolved} left={hovered.left} top={hovered.top} /> : null;
  return { tooltip, handlers: { onPointerMoveCapture, onPointerLeave: clear, onScrollCapture: clear, onPointerDownCapture: clear } };
}
