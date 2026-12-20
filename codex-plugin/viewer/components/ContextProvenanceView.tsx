import type { ResolvedInformationPoolRef } from "../diagnosisEvaluationTypes";
import { Card, InputNumber, Select } from "antd";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ContextRole, ProvenanceDataset } from "../provenanceTypes";
import type { ContextUnitHighlightTarget } from "../contextUnitProvenance";
import { ProvenanceUnitTooltipLayer } from "./UnitMetadataTooltip";
import { clampProvenanceZoom, provenanceZoomScrollOffset, MIN_PROVENANCE_ZOOM, MAX_PROVENANCE_ZOOM, PROVENANCE_ZOOM_STEP } from "../provenanceZoom";
import {
  collectAvailableUnitAgentIds,
  collectUnitAgentIdsWithContextChanges,
  DEFAULT_SELECTED_ROLES,
  GLOBAL_AGENT_ID,
  OPERATION_META,
  OperationTypeIcon,
  ROLE_META,
  ROLE_ORDER,
  UnitProvenanceMode,
} from "./UnitProvenanceMode";

export interface ContextProvenanceViewProps {
  missingLocations?: readonly ResolvedInformationPoolRef[];
  selectedOperationId?: string;
  onOperationSelect?: (operationId: string) => void;
  data: ProvenanceDataset;
  /** Controlled locked selections. Omit to let the view manage them locally. */
  selectedUnits?: readonly ContextUnitHighlightTarget[];
  /** Initial locked selections for uncontrolled use. */
  defaultSelectedUnits?: readonly ContextUnitHighlightTarget[];
  /** Emits every click-driven selection change, in both control modes. */
  onSelectedUnitsChange?: (
    selectedUnits: readonly ContextUnitHighlightTarget[],
  ) => void;
  /** @deprecated Use selectedUnits with a one-item array. */
  highlightedUnit?: ContextUnitHighlightTarget | null;
}

type StateRange = [number, number];
type OperationRange = [number, number];

const equalRange = (
  left: readonly [number, number],
  right: readonly [number, number],
) => left[0] === right[0] && left[1] === right[1];

const equalStringArrays = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length &&
  left.every((value, index) => value === right[index]);

const collectActionIds = (data: ProvenanceDataset) =>
  new Set([
    ...(data.actions?.global_actions.map(
      (action) => action.global_action_id,
    ) ?? []),
    ...(data.actions?.agent_actions.map((action) => action.action_id) ?? []),
  ]);

export const ContextProvenanceView = memo(function ContextProvenanceView({
  data,
  selectedUnits: controlledSelectedUnits,
  defaultSelectedUnits = [],
  onSelectedUnitsChange,
  highlightedUnit,
  onOperationSelect,
  selectedOperationId,
  missingLocations,
}: ContextProvenanceViewProps) {
  const matrixContainerRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const [columnScale, setColumnScale] = useState(1);
  const requestedZoomRef = useRef(1);
  const renderedZoomRef = useRef(1);
  const pendingZoomScrollRef = useRef<{ left: number; top: number } | null>(null);
  const changeZoom = useCallback((value: number, point?: { clientX: number; clientY: number }) => {
    const next = clampProvenanceZoom(value);
    if (next === requestedZoomRef.current) return;
    const container = matrixContainerRef.current;
    if (container) {
      const rect = container.getBoundingClientRect();
      // Account for the app's own 90% scale, independently of this view's zoom.
      const anchorX = point && rect.width > 0
        ? (point.clientX - rect.left) * container.clientWidth / rect.width : container.clientWidth / 2;
      const anchorY = point && rect.height > 0
        ? (point.clientY - rect.top) * container.clientHeight / rect.height : container.clientHeight / 2;
      pendingZoomScrollRef.current = {
        left: provenanceZoomScrollOffset(container.scrollLeft, anchorX, renderedZoomRef.current, next),
        top: provenanceZoomScrollOffset(container.scrollTop, anchorY, renderedZoomRef.current, next),
      };
    }
    requestedZoomRef.current = next;
    setZoom(next);
  }, []);
  useLayoutEffect(() => {
    renderedZoomRef.current = zoom;
    if (pendingZoomScrollRef.current && matrixContainerRef.current) {
      matrixContainerRef.current.scrollTo(pendingZoomScrollRef.current);
      pendingZoomScrollRef.current = null;
    }
  }, [zoom]);
  useEffect(() => {
    const container = matrixContainerRef.current;
    if (!container) return;
    const onWheel = (event: WheelEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.deltaY === 0) return;
      event.preventDefault();
      changeZoom(requestedZoomRef.current + (event.deltaY < 0 ? PROVENANCE_ZOOM_STEP : -PROVENANCE_ZOOM_STEP), event);
    };
    container.addEventListener("wheel", onWheel, { passive: false });
    return () => container.removeEventListener("wheel", onWheel);
  }, [changeZoom]);
  const [focusedUnits, setFocusedUnits] = useState<readonly ContextUnitHighlightTarget[]>([]);
  const [uncontrolledSelectedUnits, setUncontrolledSelectedUnits] = useState<
    readonly ContextUnitHighlightTarget[]
  >(() => [...defaultSelectedUnits]);
  const legacySelectedUnits = highlightedUnit === undefined
    ? undefined
    : highlightedUnit
      ? [highlightedUnit]
      : [];
  const selectedUnits = controlledSelectedUnits ??
    legacySelectedUnits ??
    uncontrolledSelectedUnits;
  const selectionIsControlled = controlledSelectedUnits !== undefined ||
    highlightedUnit !== undefined;
  const handleSelectedUnitsChange = useCallback((
    next: readonly ContextUnitHighlightTarget[],
  ) => {
    if (!selectionIsControlled) setUncontrolledSelectedUnits([...next]);
    onSelectedUnitsChange?.(next);
  }, [onSelectedUnitsChange, selectionIsControlled]);
  const [matrixSize, setMatrixSize] = useState({ width: 1200, height: 360 });
  const [stateRange, setStateRange] = useState<StateRange>([
    0,
    data.states.length - 1,
  ]);
  const committedStateRangeRef = useRef<StateRange>(stateRange);
  const [selectedAgentIds, setSelectedAgentIds] = useState<string[]>([
    GLOBAL_AGENT_ID,
    ...data.description.agents.map((agent) => agent.agent_id),
  ]);
  const [selectedRoles, setSelectedRoles] = useState<ContextRole[]>(
    DEFAULT_SELECTED_ROLES,
  );
  // Enabled by default so 1-hop inferred `derivation` edges (`operation.output.derivations`)
  // are visible and inspectable alongside recorded provenance, while allowing users
  // to isolate deterministic recorded transfers when desired.
  const [showDerivations, setShowDerivations] = useState(true);
  const [flippedUnitActionIds, setFlippedUnitActionIds] = useState<Set<string>>(
    () => collectActionIds(data),
  );
  useEffect(() => {
    if (!selectedUnits.length) return;
    const index = getVersionedContextUnitIndex(data);
    const roles = selectedUnits.flatMap(target => {
      const unit = target.agentId === GLOBAL_AGENT_ID
        ? index.globalByState.get(target.stateId)?.get(stableVersionedGlobalUnitId(target.unitId))
        : index.localByState.get(target.stateId)?.get(target.agentId)?.get(stableVersionedLocalUnitId(target.unitId));
      return unit ? [unit.role] : [];
    });
    setSelectedRoles(current => roles.every(role => current.includes(role)) ? current : [...new Set([...current, ...roles])]);
    const agents = selectedUnits.map(target => target.agentId);
    setSelectedAgentIds(current => agents.every(agent => current.includes(agent)) ? current : [...new Set([...current, ...agents])]);
    const indices = selectedUnits.map(target => data.states.findIndex(state => state.state_id === target.stateId)).filter(index => index >= 0);
    if (indices.length) setStateRange(current => {
      const start = Math.min(current[0], ...indices), end = Math.max(current[1], ...indices);
      return start === current[0] && end === current[1] ? current : [start, end];
    });
  }, [data, selectedUnits]);
  useEffect(() => {
    const op = data.operations.find(op => op.operation_id === selectedOperationId);
    if (!op) return;
    setSelectedAgentIds(current => current.includes(op.actor_agent_id) ? current : [...current, op.actor_agent_id]);
    const indices = data.states.flatMap((state, i) => state.state_id === op.before_state_id || state.state_id === op.after_state_id ? [i] : []);
    if (indices.length) setStateRange(current => [Math.min(current[0], ...indices), Math.max(current[1], ...indices)]);
  }, [data, selectedOperationId]);
  useEffect(() => {
    if (!missingLocations?.length) return;
    const agents = missingLocations.map(pool => pool.type === 'global_information_pool' ? GLOBAL_AGENT_ID : pool.agentId);
    setSelectedAgentIds(current => agents.every(agent => current.includes(agent)) ? current : [...new Set([...current, ...agents])]);
    const indices = missingLocations.flatMap(pool => {
      const stateId = pool.type === 'operation_input' ? data.operations.find(op => op.operation_id === pool.operationId)?.before_state_id : pool.stateId;
      const index = data.states.findIndex(state => state.state_id === stateId);
      return index < 0 ? [] : [index];
    });
    if (indices.length) setStateRange(current => {
      const start = Math.min(current[0], ...indices), end = Math.max(current[1], ...indices);
      return start === current[0] && end === current[1] ? current : [start, end];
    });
  }, [data, missingLocations]);
  const selectedAgentIdSet = useMemo(
    () => new Set(selectedAgentIds),
    [selectedAgentIds],
  );
  const selectedRoleSet = useMemo(
    () => new Set<ContextRole>(selectedRoles),
    [selectedRoles],
  );

  useEffect(() => {
    setFlippedUnitActionIds(collectActionIds(data));
  }, [data, data.description.run_id]);

  useLayoutEffect(() => {
    const container = matrixContainerRef.current;
    if (!container) return;

    const updateSize = (width: number, height: number) => {
      if (width <= 0 || height <= 0) return;
      setMatrixSize((current) =>
        Math.abs(current.width - width) < 0.5 &&
        Math.abs(current.height - height) < 0.5
          ? current
          : { width, height },
      );
    };
    // Match ResizeObserver's unscaled layout coordinates under workspace zoom.
    updateSize(container.clientWidth, container.clientHeight);

    const observer = new ResizeObserver(([entry]) => {
      updateSize(entry.contentRect.width, entry.contentRect.height);
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  // Scroll once to the first recorded handoff. Keep all earlier columns available.
  const openedRun = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const container = matrixContainerRef.current;
    if (!container || openedRun.current === data.description.run_id) return;
    const frame = requestAnimationFrame(() => {
      openedRun.current = data.description.run_id;
      if (!selectedOperationId || container.scrollLeft) return;
      const index = data.operations.findIndex(op => op.operation_id === selectedOperationId);
      const tick = Array.from(container.querySelectorAll<SVGTextElement>(".matrix-state-label"))
        .filter(label => Number(label.dataset.operationId?.slice(1)) <= index).at(-1);
      if (tick) container.scrollLeft = Math.max(0, Number(tick.getAttribute("x")) - container.clientWidth * 0.16);
    });
    return () => cancelAnimationFrame(frame);
  }, [data, selectedOperationId, matrixSize]);

  const operationRange = useMemo<OperationRange>(
    () => [
      Math.max(1, Math.min(data.operations.length, stateRange[0] + 1)),
      Math.max(1, Math.min(data.operations.length, stateRange[1])),
    ],
    [data.operations.length, stateRange],
  );
  const operationOrdinalById = useMemo(
    () =>
      new Map(
        data.operations.map((operation) => [
          operation.operation_id,
          operation.operation_index + 1,
        ]),
      ),
    [data.operations],
  );
  const displayedAvailableAgentIds = useMemo(
    () => collectAvailableUnitAgentIds(data, selectedRoleSet, stateRange),
    [data, selectedRoleSet, stateRange],
  );

  const commitStateRange = useCallback(
    (value: StateRange) => {
      if (!equalRange(committedStateRangeRef.current, value)) {
        committedStateRangeRef.current = value;
        setStateRange(value);
      }
      setSelectedAgentIds((currentSelectedAgentIds) => {
        const changedAgentIds = collectUnitAgentIdsWithContextChanges(
          data,
          selectedRoleSet,
          value,
        );
        const nextSelectedAgentIds = [
          ...(currentSelectedAgentIds.includes(GLOBAL_AGENT_ID)
            ? [GLOBAL_AGENT_ID]
            : []),
          ...data.description.agents
            .map((agent) => agent.agent_id)
            .filter((agentId) => changedAgentIds.has(agentId)),
        ];
        return equalStringArrays(
          currentSelectedAgentIds,
          nextSelectedAgentIds,
        )
          ? currentSelectedAgentIds
          : nextSelectedAgentIds;
      });
    },
    [data, selectedRoleSet],
  );
  const handleOperationRangeChange = useCallback(
    (value: OperationRange) => commitStateRange([value[0] - 1, value[1]]),
    [commitStateRange],
  );

  const visibleUnitActionIds = useMemo(() => {
    if (!data.actions) return [];
    const intersectsRange = (
      startOperationId: string,
      endOperationId: string,
    ) => {
      const start = operationOrdinalById.get(startOperationId) ?? 1;
      const end = operationOrdinalById.get(endOperationId) ?? start;
      return end >= operationRange[0] && start <= operationRange[1];
    };
    return [
      ...(selectedAgentIdSet.has(GLOBAL_AGENT_ID)
        ? data.actions.global_actions
            .filter((action) =>
              intersectsRange(
                action.start_operation_id,
                action.end_operation_id,
              ),
            )
            .map((action) => action.global_action_id)
        : []),
      ...data.actions.agent_actions
        .filter(
          (action) =>
            selectedAgentIdSet.has(action.agent_id) &&
            intersectsRange(
              action.start_operation_id,
              action.end_operation_id,
            ),
        )
        .map((action) => action.action_id),
    ];
  }, [
    data.actions,
    operationOrdinalById,
    operationRange,
    selectedAgentIdSet,
  ]);
  const allVisibleUnitActionsFlipped =
    visibleUnitActionIds.length > 0 &&
    visibleUnitActionIds.every((actionId) =>
      flippedUnitActionIds.has(actionId),
    );
  const toggleAllVisibleUnitActions = useCallback(() => {
    setFlippedUnitActionIds((current) => {
      const next = new Set(current);
      visibleUnitActionIds.forEach((actionId) => {
        if (allVisibleUnitActionsFlipped) next.delete(actionId);
        else next.add(actionId);
      });
      return next;
    });
  }, [allVisibleUnitActionsFlipped, visibleUnitActionIds]);
  const toggleUnitAction = useCallback((actionId: string) => {
    setFlippedUnitActionIds((current) => {
      const next = new Set(current);
      if (next.has(actionId)) next.delete(actionId);
      else next.add(actionId);
      return next;
    });
  }, []);

  return (
    <Card
      className="workspace-card context-provenance-card"
      data-run-id={data.description.run_id}
      data-schema-version={data.description.schema_version}
      data-fingerprint={data.description.data_fingerprint}
      data-selected-unit-count={selectedUnits.length}
      title={
        <span className="context-provenance-title">Provenance View</span>
      }
      extra={
        <div className="local-context-matrix-toolbar">
          <span className="provenance-focus-label" title={focusedUnits.map((unit) =>
            `${unit.unitId} · ${unit.agentId} · ${unit.stateId}`).join("\n")} aria-live="polite">
            Focus: <strong>{focusedUnits[0]?.unitId ?? "—"}</strong>
            {focusedUnits[0] && <span> · {focusedUnits[0].agentId} · {focusedUnits[0].stateId}</span>}
            {focusedUnits.length > 1 && <span> +{focusedUnits.length - 1}</span>}
          </span>
          <div className="matrix-agent-filter">
            <span>AGENTS</span>
            <Select
              aria-label="Choose agents to display"
              mode="multiple"
              size="small"
              value={selectedAgentIds}
              maxTagCount={1}
              maxTagPlaceholder={(omitted) => `+${omitted.length} agents`}
              placeholder="No changes in range"
              popupMatchSelectWidth={270}
              showSearch={false}
              options={[
                {
                  value: GLOBAL_AGENT_ID,
                  label: "Global · shared context",
                  disabled: !displayedAvailableAgentIds.has(GLOBAL_AGENT_ID),
                },
                ...data.description.agents.map((agent) => ({
                  value: agent.agent_id,
                  label: `${agent.description.replace("/root/", "")} · ${agent.agent_id}`,
                  disabled: !displayedAvailableAgentIds.has(agent.agent_id),
                })),
              ]}
              onChange={setSelectedAgentIds}
            />
          </div>
          <div className="matrix-range-control">
            <div className="matrix-range-editor">
              <span title="Operation range">RANGE</span>
              <div className="matrix-range-inputs">
                <InputNumber
                  aria-label="Start operation"
                  className="matrix-range-input"
                  size="small"
                  prefix="O"
                  min={1}
                  max={operationRange[1]}
                  step={1}
                  precision={0}
                  controls={false}
                  value={operationRange[0]}
                  onChange={(value) => {
                    if (typeof value === "number") {
                      handleOperationRangeChange([value, operationRange[1]]);
                    }
                  }}
                />
                <span className="matrix-range-separator">–</span>
                <InputNumber
                  aria-label="End operation"
                  className="matrix-range-input"
                  size="small"
                  prefix="O"
                  min={operationRange[0]}
                  max={data.operations.length}
                  step={1}
                  precision={0}
                  controls={false}
                  value={operationRange[1]}
                  onChange={(value) => {
                    if (typeof value === "number") {
                      handleOperationRangeChange([operationRange[0], value]);
                    }
                  }}
                />
              </div>
            </div>
          </div>
          <div className="provenance-zoom-controls provenance-column-controls" role="group" aria-label="Operation column spacing" title="Adjust horizontal operation spacing only; click percentage to reset">
            <span>Columns</span>
            <input type="range" min="25" max="200" step="5" value={Math.round(columnScale * 100)}
              aria-label="Operation column width" aria-valuetext={`${Math.round(columnScale * 100)}% of default spacing`}
              onChange={event => setColumnScale(Number(event.target.value) / 100)} />
            <button type="button" className="provenance-zoom-reset" aria-label="Reset operation column width"
              onClick={() => setColumnScale(1)}>{Math.round(columnScale * 100)}%</button>
          </div>
          <div className="provenance-zoom-controls" role="group" aria-label="Provenance zoom" title="Zoom this view · Ctrl/⌘ + scroll · click percentage to reset">
            <span>Zoom</span>
            <button type="button" aria-label="Zoom out provenance" disabled={zoom <= MIN_PROVENANCE_ZOOM}
              onClick={() => changeZoom(requestedZoomRef.current - PROVENANCE_ZOOM_STEP)}>−</button>
            <button type="button" className="provenance-zoom-reset" aria-label="Reset provenance zoom to 100%"
              onClick={() => changeZoom(1)}>{Math.round(zoom * 100)}%</button>
            <button type="button" aria-label="Zoom in provenance" disabled={zoom >= MAX_PROVENANCE_ZOOM}
              onClick={() => changeZoom(requestedZoomRef.current + PROVENANCE_ZOOM_STEP)}>+</button>
          </div>
          <div className="provenance-link-legend" aria-label="Provenance links and usage symbols">
            <span title="Direct: the selected units’ own upstream sources and downstream consequences; color follows unit role">
              <svg viewBox="0 0 20 10" aria-hidden="true"><path d="M1,7 C7,7 13,3 19,3" stroke="currentColor" style={{ strokeWidth: 1.8 }} /></svg>Direct
            </span>
            <span title="Source branches: other downstream branches of the selected units’ sources">
              <svg viewBox="0 0 20 10" aria-hidden="true"><path d="M1,7 C7,7 13,3 19,3" stroke="currentColor" style={{ strokeWidth: 1, opacity: 0.78 }} /></svg>Source branches
            </span>
            {/* Long dashes visually separate LLM-inferred 1-hop `derivation` edges from solid recorded transfers (R1 W3) and short-dashed Global co-member paths. */}
            <button
              type="button"
              className="provenance-derivation-toggle"
              aria-pressed={showDerivations}
              aria-label={`${showDerivations ? "Hide" : "Show"} inferred 1-hop derivation links`}
              title="Derivations (1-hop inferred): LLM-inferred synthesis links from operation.output.derivations, drawn with long dashes to separate them from recorded transfers; click to toggle"
              onClick={() => setShowDerivations((current) => !current)}
            >
              <svg viewBox="0 0 20 10" aria-hidden="true"><path d="M1,7 C7,7 13,3 19,3" stroke="currentColor" strokeDasharray="6 3" /></svg>Derivations
            </button>
            <span title="Global members: lineage expanded through shared Global membership; short dashes distinguish it from direct, source, and derivation paths">
              <svg viewBox="0 0 20 10" aria-hidden="true"><path d="M1,7 C7,7 13,3 19,3" stroke="currentColor" strokeDasharray="2.5 2.5" /></svg>Global members
            </span>
            <span title="Usage: this operation uses the unit as input; color follows the input source unit’s role; usage is not a lineage relationship">
              <svg viewBox="0 0 20 10" aria-hidden="true"><polygon points="6,2 14,2 10,8" fill="currentColor" /></svg>Usage
            </span>
          </div>
          <div
            className="operation-type-legend"
            aria-label="Operation type symbols"
          >
            <strong className="provenance-legend-label">Operation type</strong>
            {(["model_call", "tool_call", "message_send"] as const).map(
              (operationType) => (
                <span key={operationType}>
                  <svg viewBox="0 0 12 12" aria-hidden="true">
                    <OperationTypeIcon
                      operationType={operationType}
                      cx={6}
                      cy={6}
                      diameter={10}
                    />
                  </svg>
                  {OPERATION_META[operationType].legendLabel}
                </span>
              ),
            )}
          </div>
          <div
            className="local-context-role-legend"
            aria-label="Filter context units by role"
          >
            <strong className="provenance-legend-label">Unit role</strong>
            {ROLE_ORDER.map((role) => (
              <button
                key={role}
                type="button"
                aria-pressed={selectedRoleSet.has(role)}
                aria-label={`${selectedRoleSet.has(role) ? "Hide" : "Show"} ${ROLE_META[role].label} context units`}
                onClick={() => {
                  setSelectedRoles((currentRoles) =>
                    currentRoles.includes(role)
                      ? currentRoles.filter(
                          (currentRole) => currentRole !== role,
                        )
                      : ROLE_ORDER.filter(
                          (candidateRole) =>
                            candidateRole === role ||
                            currentRoles.includes(candidateRole),
                        ),
                  );
                }}
              >
                <i style={{ background: ROLE_META[role].color }} />
                {ROLE_META[role].label}
              </button>
            ))}
          </div>
          {data.actions && (
            <button
              type="button"
              className="context-action-card-toggle"
              aria-pressed={allVisibleUnitActionsFlipped}
              aria-label={
                allVisibleUnitActionsFlipped
                  ? "Show all visible actions as unit details"
                  : "Show all visible actions as cards"
              }
              title={
                allVisibleUnitActionsFlipped
                  ? "Flip all visible actions back to unit details"
                  : "Flip all visible actions to cards"
              }
              disabled={visibleUnitActionIds.length === 0}
              onClick={toggleAllVisibleUnitActions}
            >
              <span aria-hidden="true">↻</span>
              <span>{allVisibleUnitActionsFlipped ? "Flip to units" : "Flip to cards"}</span>
            </button>
          )}
        </div>
      }
    >
      {Boolean(missingLocations?.length) && <div className="provenance-missing-legend"><i /> Expected here · {missingLocations!.length} required location{missingLocations!.length === 1 ? '' : 's'} · magnifier marks information not found</div>}
      <div className="local-context-matrix-scroll" ref={matrixContainerRef}>
        <div className="provenance-zoom-layer" style={{ zoom }} data-provenance-zoom={zoom}>
        <UnitProvenanceMode
          showDerivations={showDerivations}
          missingLocations={missingLocations}
          onOperationSelect={onOperationSelect}
          onFocusedUnitsChange={setFocusedUnits}
          data={data}
          selectedAgentIds={selectedAgentIdSet}
          selectedRoles={selectedRoleSet}
          stateRange={stateRange}
          operationRange={operationRange}
          width={matrixSize.width}
          columnScale={columnScale}
          height={matrixSize.height}
          containerRef={matrixContainerRef}
          flippedActionIds={flippedUnitActionIds}
          onToggleFlippedAction={toggleUnitAction}
          selectedUnits={selectedUnits}
          onSelectedUnitsChange={handleSelectedUnitsChange}
        />
        </div>
        <ProvenanceUnitTooltipLayer
          data={data}
          containerRef={matrixContainerRef}
        />
      </div>
    </Card>
  );
});
import { getVersionedContextUnitIndex, stableVersionedLocalUnitId, stableVersionedGlobalUnitId } from "../contextVersionedUnits";
