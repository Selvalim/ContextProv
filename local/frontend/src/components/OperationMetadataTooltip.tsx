import { formatRoleLabels } from "../visualEncoding";
import { useIntroduction } from "./introductionContext";
import { createPortal } from "react-dom";
import type { CSSProperties } from "react";
import type { ProvenanceOperation } from "../provenanceTypes";
import { OPERATION_META } from "../visualEncoding";
import { OperationTypeIcon } from "./OperationTypeIcon";
import { useUnitDetail } from "./UnitDetailDrawer";

const preview = (text: string | undefined, limit = 240) => {
  const value = formatRoleLabels(text?.replace(/\s+/g, " ").trim() || "Not recorded.");
  return value.length > limit ? `${value.slice(0, limit).trimEnd()}…` : value;
};

export function OperationMetadataTooltip({ operation, owner, left, top, messageRoute }: {
  operation: ProvenanceOperation;
  owner: string;
  left: number;
  top: number;
  messageRoute?: { sender: string; receivers: string[] } | null;
}) {
  const { menuOpen } = useUnitDetail();
  const { isOpen: introductionOpen } = useIntroduction();
  if (menuOpen || introductionOpen) return null;
  const meta = OPERATION_META[operation.operation_type];
  return createPortal(
    <div className="unit-metadata-tooltip operation-metadata-tooltip" role="tooltip"
      data-operation-tooltip-id={operation.operation_id}
      style={{ left, top, "--unit-role-color": meta.color } as CSSProperties}>
      <div className="unit-metadata-tooltip-accent" />
      <div className="unit-metadata-tooltip-heading">
        <div className="unit-metadata-tooltip-role">
          <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
            <OperationTypeIcon operationType={operation.operation_type} cx={11} cy={11} diameter={18} />
          </svg>
          <span>{meta.label}</span>
        </div>
        <code>{operation.operation_id}</code>
      </div>
      <div className="unit-metadata-tooltip-tags">
        <span>{operation.actor_agent_id} · {owner}</span>
        <span>{operation.before_state_id} → {operation.after_state_id}</span>
      </div>
      {messageRoute && <div className="operation-metadata-route">
        <label>Message route</label>
        <p>{messageRoute.sender} → {messageRoute.receivers.join(", ") || "Receiver not recorded"}</p>
      </div>}
      <div className="operation-metadata-counts">
        <span><strong>{operation.input.input_units.length}</strong> input units</span>
        <span><strong>{operation.output.created_unit_ids.length}</strong> created</span>
        <span><strong>{operation.output.invalidated_unit_ids.length}</strong> invalidated</span>
      </div>
      <div className="unit-metadata-tooltip-body">
        {operation.summary && <section><label>Summary</label><p>{preview(operation.summary)}</p></section>}
        <section><label>Input</label><p>{preview(operation.input.summary || operation.input.content)}</p></section>
        <section><label>Output</label><p>{preview(operation.output.summary || operation.output.content)}</p></section>
      </div>
      {operation.context_effects.length > 0 && <div className="unit-metadata-tooltip-origin">
        <label>Context updates</label>
        <div>{operation.context_effects.slice(0, 3).map((effect, index) =>
          <span key={index}>{effect.effect_type.replaceAll("_", " ")} → {effect.target_agent_id}{effect.unit_id ? ` · ${effect.unit_id}` : ""}</span>
        )}{operation.context_effects.length > 3 && <span>+{operation.context_effects.length - 3} more</span>}</div>
      </div>}
    </div>, document.body,
  );
}
