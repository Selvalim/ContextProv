import type { ProvenanceOperation } from "../provenanceTypes";
import { OPERATION_META } from "../visualEncoding";

export { OPERATION_META };

/** White silhouettes retain the shared operation shapes in cards. */
export function OperationCellWatermark({ operationType, cx, cy, size, failed = false }: {
  operationType: ProvenanceOperation["operation_type"];
  cx: number; cy: number; size: number;
  failed?: boolean;
}) {
  const radius = size / 2;
  return <g className="operation-cell-watermark" data-operation-type={operationType}
    pointerEvents="none" aria-hidden="true" fill="#FFFFFF"
    stroke={failed ? "#C64F48" : "none"} strokeWidth={0.9} strokeLinejoin="round">
    {operationType === "model_call" ? <circle cx={cx} cy={cy} r={radius} />
      : operationType === "tool_call" ? <rect x={cx - radius} y={cy - radius}
          width={size} height={size} rx={size * 0.2} />
      : <path d={`M${cx},${cy - radius} L${cx + radius},${cy} L${cx},${cy + radius} L${cx - radius},${cy} Z`} />}
  </g>;
}

export function OperationTypeIcon({
  operationType,
  operationId,
  cx,
  cy,
  diameter,
  color: colorOverride,
}: {
  operationType: ProvenanceOperation["operation_type"];
  operationId?: string;
  cx: number;
  cy: number;
  diameter: number;
  color?: string;
}) {
  const radius = diameter / 2;
  const glyphStrokeWidth = Math.max(0.32, diameter * 0.075);
  const showGlyph = diameter >= 4.8;
  const { label, color: defaultColor } = OPERATION_META[operationType];
  const color = colorOverride ?? defaultColor;
  const accessibleLabel = operationId ? `${operationId}: ${label}` : label;

  return (
    <g
      className="operation-type-icon"
      data-operation-id={operationId}
      data-operation-type={operationType}
      role="img"
      aria-label={accessibleLabel}
    >
      <title>{operationId ? `${operationId} · ${label}` : label}</title>
      {operationType === "model_call" && (
        <>
          <circle cx={cx} cy={cy} r={radius} fill={color} />
          {showGlyph && (
            <g stroke="#FFFFFF" strokeWidth={glyphStrokeWidth}>
              <path
                d={`M${cx - diameter * 0.2},${cy + diameter * 0.16} L${cx},${cy - diameter * 0.2} L${cx + diameter * 0.2},${cy + diameter * 0.16} Z`}
                fill="none"
                strokeLinejoin="round"
              />
              <circle cx={cx} cy={cy - diameter * 0.2} r={diameter * 0.065} fill="#FFFFFF" stroke="none" />
              <circle cx={cx - diameter * 0.2} cy={cy + diameter * 0.16} r={diameter * 0.065} fill="#FFFFFF" stroke="none" />
              <circle cx={cx + diameter * 0.2} cy={cy + diameter * 0.16} r={diameter * 0.065} fill="#FFFFFF" stroke="none" />
            </g>
          )}
        </>
      )}
      {operationType === "tool_call" && (
        <>
          <rect
            x={cx - radius}
            y={cy - radius}
            width={diameter}
            height={diameter}
            rx={diameter * 0.2}
            fill={color}
          />
          {showGlyph && (
            <g fill="none" stroke="#FFFFFF" strokeWidth={glyphStrokeWidth} strokeLinecap="round">
              <path d={`M${cx - diameter * 0.2},${cy + diameter * 0.2} L${cx + diameter * 0.18},${cy - diameter * 0.18}`} />
              <circle cx={cx - diameter * 0.2} cy={cy + diameter * 0.2} r={diameter * 0.085} />
              <path d={`M${cx + diameter * 0.11},${cy - diameter * 0.23} L${cx + diameter * 0.24},${cy - diameter * 0.1}`} />
            </g>
          )}
        </>
      )}
      {operationType === "message_send" && (
        <>
          <path
            d={`M${cx},${cy - radius} L${cx + radius},${cy} L${cx},${cy + radius} L${cx - radius},${cy} Z`}
            fill={color}
          />
          {showGlyph && (
            <g
              fill="none"
              stroke="#FFFFFF"
              strokeWidth={glyphStrokeWidth}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect
                x={cx - diameter * 0.25}
                y={cy - diameter * 0.16}
                width={diameter * 0.5}
                height={diameter * 0.32}
                rx={diameter * 0.035}
              />
              <path d={`M${cx - diameter * 0.25},${cy - diameter * 0.14} L${cx},${cy + diameter * 0.03} L${cx + diameter * 0.25},${cy - diameter * 0.14}`} />
            </g>
          )}
        </>
      )}
    </g>
  );
}
