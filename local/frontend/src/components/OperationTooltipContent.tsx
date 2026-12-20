import type { ProvenanceOperation } from "../provenanceTypes";
import { UNIT_ROLE_META, formatRoleLabels } from "../visualEncoding";

const compactPreview = (value: string | undefined, limit = 360) => {
  const normalized = formatRoleLabels(value?.replace(/\s+/g, " ").trim() ?? "");
  return normalized.length > limit
    ? `${normalized.slice(0, limit).trimEnd()}…`
    : normalized;
};

export function OperationTooltipContent({ operation }: { operation: ProvenanceOperation }) {
  return (
    <>
      <p className="operation-cell-tooltip-summary">{formatRoleLabels(operation.summary ?? "")}</p>
      <div className="operation-cell-tooltip-grid">
        <section>
          <div className="operation-cell-tooltip-section-title">
            <strong>INPUT</strong>
            <span>
              {operation.input.input_units.length} units
            </span>
          </div>
          <p className="operation-cell-tooltip-summary">
            {compactPreview(
              operation.input.content ||
                operation.input.summary,
            ) || "No input summary recorded."}
          </p>
          <div className="operation-cell-tooltip-unit-list">
            {operation.input.input_units
              .slice(0, 3)
              .map((unit) => (
                <div key={unit.input_unit_id}>
                  <span>
                    {unit.input_unit_id} · {UNIT_ROLE_META[unit.role].label}
                  </span>
                  <p>
                    {compactPreview(unit.content || unit.summary, 180) ||
                      "(empty input unit)"}
                  </p>
                </div>
              ))}
            {operation.input.input_units.length > 3 && (
              <small>
                +{operation.input.input_units.length - 3}{" "}
                more input units
              </small>
            )}
          </div>
        </section>
        <section>
          <div className="operation-cell-tooltip-section-title">
            <strong>OUTPUT</strong>
            <span>
              {operation.output.created_unit_ids.length}{" "}
              created
            </span>
          </div>
          <p className="operation-cell-tooltip-summary">
            {compactPreview(
              operation.output.content ||
                operation.output.summary,
            ) || "No output summary recorded."}
          </p>
          <div className="operation-cell-tooltip-output-list">
            <div>
              <span>Created units</span>
              <p>
                {operation.output.created_unit_ids.join(", ") ||
                  "None"}
              </p>
            </div>
            <div>
              <span>Invalidated units</span>
              <p>
                {operation.output.invalidated_unit_ids.join(
                  ", ",
                ) || "None"}
              </p>
            </div>
            <div>
              <span>Context effects</span>
              <p>
                {operation.context_effects
                  .slice(0, 5)
                  .map(
                    (effect) =>
                      `${effect.effect_type} → ${effect.target_agent_id}${effect.unit_id ? ` (${effect.unit_id})` : ""}`,
                  )
                  .join("; ") || "None"}
              </p>
            </div>
          </div>
        </section>
      </div>
    </>
  );
}
