import { loadProvenanceDataset } from "./provenanceDataLoader";
import { useCallback, useEffect, useRef, useState } from "react";
import { DatabaseOutlined, InfoCircleOutlined } from "@ant-design/icons";
import { Button, Result, Spin } from "antd";
import { IntroductionProvider } from "./components/IntroductionDrawer";
import { useIntroduction } from "./components/introductionContext";
import { UnitDetailProvider } from "./components/UnitDetailDrawer";
import { ContextProvenanceView } from "./components/ContextProvenanceView";
import { ContextSnapshotWorkspace } from "./components/ContextSnapshotWorkspace";
import type { ResolvedInformationPoolRef } from "./diagnosisEvaluationTypes";
import type { ContextUnitHighlightTarget } from "./contextUnitProvenance";
import { fetchDiagnosticDatasetSidecar, validateDiagnosticDatasetSidecar, type DiagnosticDatasetSidecar } from "./diagnosisDataLoader";
import type { ProvenanceDataset } from "./provenanceTypes";

function Header({data}: {data: ProvenanceDataset}) {
  const { openTask } = useIntroduction();
  return <header className="app-header">
    <div className="brand-block">
      <div className="brand-mark"><DatabaseOutlined /></div>
      <div className="brand-name">ContextProv</div>
    </div>
    <div className="header-meta">
      <span>Case 1 · SEC1 Guide</span>
      <span>{data.description.agents.length} agents · {data.operations.length} operations</span>
      <Button size="small" icon={<InfoCircleOutlined />} aria-label="Task introduction" onClick={openTask}/>
    </div>
  </header>;
}

function Workspace({provenanceData, diagnosis}: {
  provenanceData: ProvenanceDataset;
  diagnosis?: DiagnosticDatasetSidecar;
}) {
  const publishedProvenance = provenanceData;
  const dataFingerprint = provenanceData.description.data_fingerprint ?? provenanceData.description.run_id;
  const [selectedDiagnosticRuleId, setSelectedDiagnosticRuleId] = useState<string>();
  const [selectedOperationId, setSelectedOperationId] = useState<string>();
  const [selectedProvenanceUnits, setSelectedProvenanceUnits] = useState<readonly ContextUnitHighlightTarget[]>([]);
  const [missingLocations, setMissingLocations] = useState<readonly ResolvedInformationPoolRef[]>([]);
  const missingFocusActive = useRef(false);
  const handleProvenanceUnitsChange = useCallback((units: readonly ContextUnitHighlightTarget[]) => {
    missingFocusActive.current = false;
    setMissingLocations([]);
    setSelectedProvenanceUnits(units);
  }, []);
  const handleMissingLocationsChange = useCallback((pools: readonly ResolvedInformationPoolRef[]) => {
    if (!pools.length && missingFocusActive.current) setSelectedProvenanceUnits([]);
    missingFocusActive.current = pools.length > 0;
    setMissingLocations(pools);
  }, []);
  const handleDiagnosisUnits = useCallback((units: readonly ContextUnitHighlightTarget[]) => {
    handleProvenanceUnitsChange(units);
    const stateId = units[0]?.stateId;
    if (!stateId) return;
    const operation = publishedProvenance?.operations.find(op => op.before_state_id === stateId)
      ?? publishedProvenance?.operations.find(op => op.after_state_id === stateId);
    if (operation) setSelectedOperationId(operation.operation_id);
  }, [publishedProvenance, handleProvenanceUnitsChange]);
  return (
    <IntroductionProvider data={provenanceData}>
    <div className="app-shell">
      <Header data={provenanceData}/>
      <UnitDetailProvider key={dataFingerprint} data={provenanceData}>
      <main className="main-content">
        <section
          className="primary-workspace"
          aria-label="Primary analysis workspace"
        >
          <div className="provenance-only-grid">
            <ContextProvenanceView
              missingLocations={missingLocations}
              selectedOperationId={selectedOperationId}
              onOperationSelect={setSelectedOperationId}
              key={`provenance-${provenanceData.description.run_id}`}
              data={provenanceData}
              selectedUnits={selectedProvenanceUnits}
              onSelectedUnitsChange={handleProvenanceUnitsChange}
            />
          </div>

          <div className="secondary-view-grid">
            <ContextSnapshotWorkspace
              onMissingLocationsChange={handleMissingLocationsChange}
              selectedUnits={selectedProvenanceUnits}
              onSelectProvenanceUnits={handleDiagnosisUnits}
              selectedOperationId={selectedOperationId}
              onOperationChange={setSelectedOperationId}
              key={`snapshot-workspace-${provenanceData.description.run_id}`}
              data={provenanceData}
              diagnosticData={diagnosis}
              selectedDiagnosticRuleId={selectedDiagnosticRuleId}
              onSelectedDiagnosticRuleIdChange={setSelectedDiagnosticRuleId}
            />
          </div>
        </section>
      </main>
      </UnitDetailProvider>
    </div>
    </IntroductionProvider>
  );
}

const caseOne = {id: "case-1", label: "SEC1 Guide", basePath: "/data/case-1"};

export default function App() {
  const [dataset, setDataset] = useState<{
    provenanceData: ProvenanceDataset;
    diagnosis: DiagnosticDatasetSidecar;
  }>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    Promise.all([
      loadProvenanceDataset(caseOne, signal),
      fetchDiagnosticDatasetSidecar(caseOne.basePath, signal),
    ]).then(([provenanceData, document]) => {
      if (signal.aborted) return;
      const diagnosis = validateDiagnosticDatasetSidecar(document, provenanceData);
      if (!diagnosis) throw new Error("Missing Case 1 diagnostic results");
      setDataset({provenanceData, diagnosis});
    }).catch(reason => {
      if (!signal.aborted) setError(String(reason));
    });
    return () => controller.abort();
  }, []);

  if (error) return <Result status="error" title="Could not load Case 1" subTitle={error} />;
  if (!dataset) return <div className="loading-screen"><Spin /> Loading SEC1 Guide…</div>;
  return <Workspace {...dataset} />;
}
