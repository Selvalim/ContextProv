import { useIntroduction } from "./introductionContext";
import { resolveLocalUnitChange, type LocalUnitChange } from "../localUnitChange";
import { LocalUnitChangePresentation } from "./LocalUnitChangePresentation";
import { createContext, useEffect, useCallback, useContext, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Button, Drawer, Typography } from "antd";
import type { ContextRole, ProvenanceDataset } from "../provenanceTypes";
import { getVersionedContextUnitIndex } from "../contextVersionedUnits";
import { UNIT_ROLE_META } from "../visualEncoding";

export interface UnitDetailTarget {
  unitId: string;
  agentId: string;
  stateId: string;
  operationId?: string;
  pool?: string;
  status?: string;
  role?: ContextRole;
  /** Only supplied for operation input, which is not a state unit. */
  inputContent?: string;
  inputSummary?: string;
}

const UnitDetailContext = createContext<{
  getLocalChange: (stateId: string, unitId: string, agentId?: string) => LocalUnitChange | undefined;
  openUnit: (target: UnitDetailTarget) => void;
  selected: UnitDetailTarget | null;
  menuOpen: boolean;
  showMenu: (target: UnitDetailTarget, point: { clientX: number; clientY: number }) => void;
}>({ getLocalChange: () => undefined, openUnit: () => {}, selected: null, menuOpen: false, showMenu: () => {} });
export const useUnitDetail = () => useContext(UnitDetailContext);

export function UnitDetailProvider({ data, children }: { data: ProvenanceDataset; children: ReactNode }) {
  const introduction = useIntroduction();
  const getLocalChange = useCallback((stateId: string, unitId: string, agentId?: string) => resolveLocalUnitChange(data, stateId, unitId, agentId), [data]);
  const [selected, setSelected] = useState<UnitDetailTarget | null>(null);
  const openUnit = useCallback((target: UnitDetailTarget) => { introduction.close(); setSelected(target); }, [introduction.close]);
  const [menu, setMenu] = useState<{ target: UnitDetailTarget; x: number; y: number } | null>(null);
  useEffect(() => { if (introduction.isOpen) { setSelected(null); setMenu(null); } }, [introduction.isOpen]);
  const showMenu = useCallback((target: UnitDetailTarget, point: { clientX: number; clientY: number }) => {
    setMenu({ target, x: Math.max(8, Math.min(point.clientX || 8, window.innerWidth - 140)), y: Math.max(8, Math.min(point.clientY || 8, window.innerHeight - 48)) });
  }, []);
  useEffect(() => {
    if (!menu) return;
    const dismiss = () => setMenu(null);
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") dismiss(); };
    window.addEventListener("pointerdown", dismiss);
    window.addEventListener("scroll", dismiss, true);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointerdown", dismiss);
      window.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("keydown", key);
    };
  }, [menu]);
  const index = selected ? getVersionedContextUnitIndex(data) : null;
  const global = selected && index?.globalByState.get(selected.stateId)?.get(selected.unitId);
  const local = selected && index?.localByState.get(selected.stateId)?.get(selected.agentId)?.get(selected.unitId);
  const isInput = selected?.pool === "Input";
  const content = isInput ? selected.inputContent : local?.content;
  const summary = isInput ? selected.inputSummary : local?.summary ?? global?.summary;
  const role = (isInput ? selected.role : local?.role ?? global?.role) ?? selected?.role;
  const owner = data.description.agents.find((agent) => agent.agent_id === selected?.agentId);
  const change = selected && !isInput ? getLocalChange(selected.stateId, selected.unitId, selected.agentId) : undefined;
  const fullText = content || summary || "";
  const membership = !isInput ? local?.membership_evidence : undefined;
  const aggregateEvidence = !isInput ? global?.membership_evidence : undefined;

  return (
    <UnitDetailContext.Provider value={{ getLocalChange, openUnit, selected, showMenu, menuOpen: Boolean(menu) || introduction.menuOpen }}>
      {children}
      {menu && createPortal(
        <div className="unit-context-menu" role="menu" style={{ left: menu.x, top: menu.y }} onPointerDown={(event) => event.stopPropagation()}>
          <button role="menuitem" autoFocus onClick={() => { openUnit(menu.target); setMenu(null); }}>Details</button>
        </div>, document.body,
      )}
      <Drawer
        title="Unit details"
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
        mask={{ enabled: true, blur: false, closable: true }}
        styles={{ mask: { background: "rgba(20, 40, 50, 0.08)" } }}
        closable={false}
        placement="right"
        size={480}
        rootClassName="unit-detail-drawer"
        extra={<Button size="small" aria-label="Close unit details" onClick={() => setSelected(null)}>Close</Button>}
      >
        {selected && <>
          <div className="unit-detail-identity">
            <Typography.Text strong copyable>{selected.unitId}</Typography.Text>
            {role && <span style={{ color: UNIT_ROLE_META[role].color }}>{UNIT_ROLE_META[role].label}</span>}
          </div>
          <dl className="unit-detail-metadata">
            <dt>Owner</dt><dd>{owner ? `${owner.description} (${selected.agentId})` : selected.agentId}</dd>
            <dt>State</dt><dd>{selected.stateId}</dd>
            {selected.operationId && <><dt>Operation</dt><dd>{selected.operationId}</dd></>}
            {selected.pool && <><dt>Pool</dt><dd>{selected.pool}</dd></>}
            {local && <><dt>Version ID</dt><dd>{local.unit_id}</dd></>}
            {global && <><dt>Version ID</dt><dd>{global.global_unit_id}</dd></>}
          </dl>
          {membership && <div className="unit-detail-observation" role="note" aria-label="Context observation evidence">
            <strong>{membership.pool_membership === "tracked_resource" ? "Recorded resource evidence" : "Retained membership is unknown"}</strong>
            <p>{membership.basis === "inferred_carry_forward"
              ? "This reconstruction carries an earlier observation forward. Presence at this state has not been directly confirmed."
              : membership.basis === "observed_input"
                ? "This content was captured in an operation input. The recording does not establish its membership in the agent’s retained context."
                : membership.basis === "observed_output"
                  ? "This content was delivered in a message or tool result. Its subsequent retention is unknown."
                  : "The recording contains a resource observation. This does not establish a complete retained context pool."}</p>
            <dl className="unit-detail-metadata">
              <dt>Last observation</dt><dd>{membership.last_observed_operation_id} · {membership.last_observed_state_id}</dd>
            </dl>
          </div>}
          {aggregateEvidence && <div className="unit-detail-observation" role="note" aria-label="Context observation evidence">
            <strong>Shared availability is not established</strong>
            <p>This aggregate combines qualified local observations; it does not prove that every agent could access this content.</p>
          </div>}
          {change && <LocalUnitChangePresentation change={change} />}
          <div className="unit-detail-content-heading">
            <strong>{content ? "Full content" : global ? "Aggregation summary" : "Summary"}</strong>
            {fullText && <Typography.Text copyable={{ text: fullText }}>Copy</Typography.Text>}
          </div>
          {!content && <p className="unit-detail-note">{global
            ? "This global unit records an aggregation summary, not a separate full content body."
            : summary ? "Only a summary is available for this unit." : "Content is unavailable for this unit at the selected state."}</p>}
          <pre className="unit-detail-content">{fullText || "No content available."}</pre>
          <details className="unit-detail-source">
            <summary>Source and changes</summary>
            <dl className="unit-detail-metadata">
              {selected.status && <><dt>Status</dt><dd>{selected.status}</dd></>}
              {local && <><dt>Kind</dt><dd>{local.kind}</dd><dt>Source</dt><dd>{local.origin.source_type}</dd><dt>Source agent</dt><dd>{local.origin.source_agent_id || "—"}</dd><dt>Reference</dt><dd>{local.origin.raw_ref || "—"}</dd></>}
              {global && <><dt>Relation</dt><dd>{global.aggregation_relation}</dd><dt>Members</dt><dd>{global.member_unit_ids.join(", ")}</dd></>}
            </dl>
          </details>
        </>}
      </Drawer>
    </UnitDetailContext.Provider>
  );
}
