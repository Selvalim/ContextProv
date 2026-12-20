import type { ReactNode } from "react";

export const CONTEXT_AGENT_COLUMN_WIDTH = 112;
export const CONTEXT_OPERATION_HEADER_HEIGHT = 18;

/** Coordinates come directly from the timeline layout; axes never lay it out again. */
export interface ContextProvenanceFrameLayout {
  width: number;
  height: number;
  rows: readonly {
    agentId: string;
    description: string;
    isGlobal: boolean;
    y: number;
    height: number;
  }[];
  states: readonly {
    id: string;
    operationId?: string;
    x: number;
    width: number;
    showLabel: boolean;
  }[];
}

interface ContextProvenanceFrameProps {
  layout: ContextProvenanceFrameLayout;
  children: ReactNode;
  onAxisHover: () => void;
  onAxisClick: () => void;
}

export function ContextProvenanceFrame({
  layout,
  children,
  onAxisHover,
  onAxisClick,
}: ContextProvenanceFrameProps) {
  const { width, height, rows, states } = layout;
  const left = CONTEXT_AGENT_COLUMN_WIDTH;
  const top = CONTEXT_OPERATION_HEADER_HEIGHT;
  const axisEvents = { onMouseEnter: onAxisHover, onClick: onAxisClick };

  return (
    <div className="context-provenance-canvas" style={{ width, height }}>
      {children}
      <div
        className="matrix-frozen-agent-column"
        style={{ width: left, height, marginBottom: -height }}
        {...axisEvents}
      >
        <svg width={left} height={height} aria-label="Context agents">
          {rows.map((row) => {
            const centerY = row.y + row.height / 2;
            return (
              <g key={row.agentId} data-agent-id={row.agentId}
                className={row.isGlobal ? "matrix-global-agent-label" : undefined}>
                <rect x={0} y={row.y} width={left} height={row.height}
                  fill={row.isGlobal ? "#EDF3F7" : "#F8FAFB"} />
                {row.isGlobal && <rect x={0} y={row.y} width={3} height={row.height} fill="#66869B" />}
                <line x1={0} x2={left} y1={row.y + row.height} y2={row.y + row.height} stroke="#DCE4E8" />
                <circle cx={18} cy={centerY} r={7} fill={row.isGlobal ? "#66869B" : "#E6EFF1"} />
                <text x={18} y={centerY + 2.25} textAnchor="middle"
                  className={`matrix-agent-badge${row.isGlobal ? " is-global" : ""}`}>
                  {row.isGlobal ? "G" : row.agentId}
                </text>
                <text x={31} y={centerY + 3}
                  className={`matrix-agent-name${row.isGlobal ? " is-global" : ""}`}>
                  {row.isGlobal ? "Global" : formatAgentPathLabel(row.description)}
                  <title>{row.description}</title>
                </text>
              </g>
            );
          })}
        </svg>
      </div>
      <div
        className="matrix-frozen-operation-header"
        style={{ width, height: top, marginBottom: -top }}
        {...axisEvents}
      >
        <svg width={width} height={top} aria-label="Context operations">
          <line x1={left} x2={width} y1={top - 0.5} y2={top - 0.5} stroke="#DCE4E8" strokeWidth={0.8} />
          {states.filter((state) => state.showLabel && state.operationId).map((state) => (
            <text key={state.id} x={state.x} y={top / 2 + 2.5}
              textAnchor="middle" className="matrix-state-label" data-state-id={state.id}
              data-operation-id={state.operationId}>
              {state.operationId}
            </text>
          ))}
        </svg>
      </div>
      <div
        className="matrix-frozen-axis-corner"
        style={{ width: left, height: top, marginBottom: -top }}
        {...axisEvents}
      >
        <svg width={left} height={top} aria-hidden="true">
          <line x1={0} x2={left} y1={top - 0.5} y2={top - 0.5} stroke="#DCE4E8" />
          <line x1={left - 0.5} x2={left - 0.5} y1={0} y2={top} stroke="#DCE4E8" />
          <text x={12} y={top / 2 + 2.5} className="matrix-axis-corner-label">OPERATION</text>
        </svg>
      </div>
    </div>
  );
}

const formatAgentPathLabel = (description: string, maxLength = 13) => {
  const pathSegments = description
    .replace(/^\/+|\/+$/g, "")
    .split("/")
    .filter(Boolean);
  const agentSegments =
    pathSegments[0] === "root" && pathSegments.length > 1
      ? pathSegments.slice(1)
      : pathSegments;
  if (agentSegments.length === 0) return "root";

  const leaf = agentSegments[agentSegments.length - 1];
  const abbreviatedParents = agentSegments
    .slice(0, -1)
    .map((segment) => `${segment.slice(0, 2)}…`);
  const parentPrefix =
    abbreviatedParents.length > 0 ? `${abbreviatedParents.join("/")}/` : "";
  const leafBudget = maxLength - parentPrefix.length;
  if (leafBudget >= 3) {
    const abbreviatedLeaf =
      leaf.length > leafBudget
        ? `${leaf.slice(0, leafBudget - 1)}…`
        : leaf;
    return `${parentPrefix}${abbreviatedLeaf}`;
  }

  const compactPrefix = abbreviatedParents.length > 0 ? "…/" : "";
  const compactLeafBudget = Math.max(2, maxLength - compactPrefix.length);
  return `${compactPrefix}${
    leaf.length > compactLeafBudget
      ? `${leaf.slice(0, compactLeafBudget - 1)}…`
      : leaf
  }`;
};
