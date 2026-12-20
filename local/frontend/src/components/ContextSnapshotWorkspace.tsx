import type { ResolvedInformationPoolRef } from "../diagnosisEvaluationTypes";
import type { ContextUnitHighlightTarget } from "../contextUnitProvenance";
import { memo, useCallback, useMemo, useState } from "react";
import type { DiagnosticDatasetSidecar } from "../diagnosisDataLoader";
import type { ProvenanceDataset } from "../provenanceTypes";
import {
  ContextSnapshotView,
  defaultContextSnapshotOperationId,
  type ContextSnapshotLayoutSnapshot,
} from "./ContextSnapshotView";
import { RadialContextSnapshotView } from "./RadialContextSnapshotView";

interface Props {
  selectedUnits?: readonly ContextUnitHighlightTarget[];
  onMissingLocationsChange?: (pools: readonly ResolvedInformationPoolRef[]) => void;
  onSelectProvenanceUnits?: (units: readonly ContextUnitHighlightTarget[]) => void;
  selectedOperationId?: string;
  onOperationChange?: (operationId: string) => void;
  data: ProvenanceDataset;
  diagnosticData?: DiagnosticDatasetSidecar;
  selectedDiagnosticRuleId?: string;
  onSelectedDiagnosticRuleIdChange?: (ruleId: string) => void;
}

/**
 * Keeps measured layouts local while accepting shared operation selection.
 */
export const ContextSnapshotWorkspace = memo(function ContextSnapshotWorkspace({
  selectedOperationId: controlledOperationId,
  onOperationChange,
  data,
  diagnosticData,
  selectedDiagnosticRuleId,
  onSelectedDiagnosticRuleIdChange,
  onSelectProvenanceUnits,
  onMissingLocationsChange,
  selectedUnits,
}: Props) {
  const runId = data.description.run_id;
  const [snapshotLayout, setSnapshotLayout] =
    useState<ContextSnapshotLayoutSnapshot>();
  const [localOperationId, setSelectedOperationId] = useState(() =>
    defaultContextSnapshotOperationId(data),
  );
  const selectedOperationId = controlledOperationId ?? localOperationId;

  const effectiveOperationId = useMemo(
    () =>
      data.operations.some(
        (operation) => operation.operation_id === selectedOperationId,
      )
        ? selectedOperationId
        : defaultContextSnapshotOperationId(data),
    [data, selectedOperationId],
  );
  const handleOperationChange = useCallback((operationId: string) => {
    setSelectedOperationId(operationId);
    onOperationChange?.(operationId);
  }, [onOperationChange]);
  const currentLayout = snapshotLayout?.runId === runId
    ? snapshotLayout
    : undefined;

  return (
    <>
      <RadialContextSnapshotView
        selectedUnits={selectedUnits}
        data={data}
        selectedOperationId={effectiveOperationId}
        snapshot={currentLayout}
        onOperationChange={handleOperationChange}
      />
      <ContextSnapshotView
        onMissingLocationsChange={onMissingLocationsChange}
        selectedUnits={selectedUnits}
        onOperationChange={handleOperationChange}
        onSelectProvenanceUnits={onSelectProvenanceUnits}
        data={data}
        diagnosticData={diagnosticData}
        selectedDiagnosticRuleId={selectedDiagnosticRuleId}
        onSelectedDiagnosticRuleIdChange={onSelectedDiagnosticRuleIdChange}
        empty
        selectedOperationId={effectiveOperationId}
        onLayoutChange={setSnapshotLayout}
      />
    </>
  );
});
