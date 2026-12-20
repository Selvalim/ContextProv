import { formatRoleLabels } from "../visualEncoding";
import { IntroductionContext } from "./introductionContext";
import { useState, useEffect, useCallback, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Button, Drawer } from "antd";
import type { ProvenanceDataset } from "../provenanceTypes";
import { OPERATION_META } from "../visualEncoding";


export function IntroductionProvider({ data, children }: { data: ProvenanceDataset; children: ReactNode }) {
  const [target, setTarget] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const showOperationMenu = useCallback((id: string, point: { clientX: number; clientY: number }) => {
    setMenu({ id, x: Math.max(8, Math.min(point.clientX, window.innerWidth - 140)),
      y: Math.max(8, Math.min(point.clientY, window.innerHeight - 48)) });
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
  useEffect(() => {
    const showOperation = (event: MouseEvent) => {
      if (event.defaultPrevented || !(event.target instanceof Element)) return;
      const element = event.target.closest('[data-diagnostic-operation], .operation-type-icon[data-operation-id]');
      const id = element?.getAttribute('data-diagnostic-operation') || element?.getAttribute('data-operation-id');
      if (id && data.operations.some(op => op.operation_id === id)) { event.preventDefault(); showOperationMenu(id, event); }
    };
    document.addEventListener('contextmenu', showOperation);
    return () => document.removeEventListener('contextmenu', showOperation);
  }, [data, showOperationMenu]);
  const operation = target && target !== "task" ? data.operations.find(op => op.operation_id === target) : undefined;
  const initialUnits = data.operations[0]?.input.input_units ?? [];
  const goals = [...new Set(initialUnits.filter(unit => unit.role === "c_goal").map(unit => unit.content).filter(Boolean))];
  const instructions = [...new Set(initialUnits.filter(unit => unit.role === "c_instr" &&
    !/^(You are Codex|You are `\/root`|<permissions instructions>|<environment_context>)/.test(unit.content.trim()))
    .map(unit => unit.content).filter(Boolean))];
  const section = (title: string, content?: string) => content ? <section><h3>{title}</h3><pre>{formatRoleLabels(content ?? "")}</pre></section> : null;
  return <IntroductionContext.Provider value={{ openTask: () => setTarget("task"), openOperation: id => setTarget(id),
    showOperationMenu, close: () => { setTarget(null); setMenu(null); }, isOpen: Boolean(target), menuOpen: Boolean(menu) }}>
    {children}
    {menu && createPortal(<div className="unit-context-menu" role="menu"
      style={{ left: menu.x, top: menu.y }} onPointerDown={event => event.stopPropagation()}>
      <button role="menuitem" autoFocus onClick={() => { setTarget(menu.id); setMenu(null); }}>Details</button>
    </div>, document.body)}
    <Drawer title={operation ? `${operation.operation_id} · Operation details` : "Task introduction"}
      open={Boolean(target)} onClose={() => setTarget(null)} placement="right" size={520}
      mask={{ enabled: true, blur: false, closable: true }} styles={{ mask: { background: "rgba(20, 40, 50, 0.08)" } }}
      closable={false} extra={<Button size="small" aria-label="Close details" onClick={() => setTarget(null)}>Close</Button>}
      rootClassName="introduction-drawer">
      {operation ? <>
        <dl className="unit-detail-metadata">
          <dt>Type</dt><dd>{OPERATION_META[operation.operation_type].label}</dd>
          <dt>Actor</dt><dd>{operation.actor_agent_id} · {data.description.agents.find(a => a.agent_id === operation.actor_agent_id)?.description ?? "External source"}</dd>
          <dt>States</dt><dd>{operation.before_state_id} → {operation.after_state_id}</dd>
        </dl>
        {section("Summary", operation.summary)}
        {section("Input", operation.input.content || operation.input.summary)}
        {section("Output", operation.output.content || operation.output.summary)}
        {section("Context updates", operation.context_effects.map(effect => `${effect.effect_type} → ${effect.target_agent_id}${effect.unit_id ? ` · ${effect.unit_id}` : ""}`).join("\n"))}
      </> : <>
        <h2>{data.description.scenario_id}</h2>
        {section("Recorded task goals", goals.join("\n\n"))}
        {section("Recorded requirements", instructions.join("\n\n"))}
        {!goals.length && !instructions.length && <p>This dataset does not record separate task goals or requirements in its initial input.</p>}
        {section("Agents", data.description.agents.map(agent => `${agent.agent_id} · ${agent.description}`).join("\n"))}
      </>}
    </Drawer>
  </IntroductionContext.Provider>;
}
