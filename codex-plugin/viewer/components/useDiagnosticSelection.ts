import { useEffect, useRef, type MouseEvent, type KeyboardEvent } from 'react';
import { contextUnitHighlightTargetKey, type ContextUnitHighlightTarget } from '../contextUnitProvenance';
import { stableVersionedLocalUnitId, stableVersionedGlobalUnitId } from '../contextVersionedUnits';
import type { ProvenanceDataset } from '../provenanceTypes';
import { resolveDiagnosticTooltipUnit, type DiagnosticTooltipTarget } from './DiagnosticMetadataTooltip';

export function diagnosticNodeSelectionTargets(data: ProvenanceDataset, target: DiagnosticTooltipTarget) {
  const resolved = resolveDiagnosticTooltipUnit(data, target);
  const unit = target.unit;
  if (!unit || !resolved?.context.stateId) return [];
  const stateId = resolved.context.stateId;
  if (unit.type === 'input_unit') {
    const operation = data.operations.find(op => op.operation_id === unit.operationId);
    if (!operation) return [];
    const targets = operation.input.local_to_input.filter(mapping => mapping.target_input_unit_id === unit.unitId)
      .flatMap(mapping => mapping.source_unit_ids.map(unitId => ({agentId: mapping.source_agent_id,
        stateId: operation.before_state_id, unitId: stableVersionedLocalUnitId(unitId)})));
    return [...new Map(targets.map(target => [contextUnitHighlightTargetKey(target), target])).values()];
  }
  return [{ agentId: unit.type === 'global_unit' ? 'GLOBAL' : unit.agentId, stateId,
    unitId: unit.type === 'global_unit' ? stableVersionedGlobalUnitId(unit.unitId) : stableVersionedLocalUnitId(unit.unitId) }];
}

export function useDiagnosticSelection(data: ProvenanceDataset, selectedUnits: readonly ContextUnitHighlightTarget[], selectedOperationId: string | undefined,
  onUnits?: (units: readonly ContextUnitHighlightTarget[]) => void, onOperation?: (id: string) => void) {
  const ref = useRef<HTMLDivElement>(null);
  const selector = '[data-diagnostic-tooltip], [data-diagnostic-operation]';
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const keys = new Set(selectedUnits.map(contextUnitHighlightTargetKey));
    const update = () => root.querySelectorAll<HTMLElement>(selector).forEach(element => {
      // Tags already have their own selection action; preserve it.
      if (element.closest('button')) return;
      const encoded = element.dataset.diagnosticTooltip;
      const targets = encoded ? diagnosticNodeSelectionTargets(data, JSON.parse(encoded)) : [];
      const selected = encoded ? targets.length > 0 && targets.every(target => keys.has(contextUnitHighlightTargetKey(target)))
        : element.dataset.diagnosticOperation === selectedOperationId;
      element.setAttribute('data-diagnosis-selected', String(selected));
      element.setAttribute('role', 'button');
      element.setAttribute('tabindex', '0');
      element.setAttribute('aria-pressed', String(selected));
    });
    update();
    const observer = new MutationObserver(update);
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [data, selectedUnits, selectedOperationId]);
  const activate = (event: MouseEvent<HTMLDivElement> | KeyboardEvent<HTMLDivElement>) => {
    const element = (event.target as Element).closest<HTMLElement>(selector);
    if (!element || element.closest('button')) return;
    const encoded = element.dataset.diagnosticTooltip;
    if (encoded) {
      const targets = diagnosticNodeSelectionTargets(data, JSON.parse(encoded));
      if (!targets.length) return;
      const toggle = event.ctrlKey || event.metaKey || event.shiftKey;
      const next = new Map((toggle ? selectedUnits : []).map(target => [contextUnitHighlightTargetKey(target), target]));
      targets.forEach(target => { const key = contextUnitHighlightTargetKey(target); if (toggle && next.has(key)) next.delete(key); else next.set(key, target); });
      onUnits?.([...next.values()]);
    } else if (element.dataset.diagnosticOperation) {
      onUnits?.([]);
      onOperation?.(element.dataset.diagnosticOperation);
    }
  };
  return { ref, onClick: activate, onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
    if ((event.key === 'Enter' || event.key === ' ') && (event.target as Element).closest(selector) && !(event.target as Element).closest('button')) {
      event.preventDefault(); activate(event);
    }
  } };
}
