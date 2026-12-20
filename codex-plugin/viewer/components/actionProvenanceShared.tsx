import { stableActionLocalUnitId } from "../actionProvenanceModel";
import type { ContextRole, LocalContextUnit } from "../provenanceTypes";
import {
  ASSEMBLY_DELTA_META,
  UNIT_ROLE_COLORS,
} from "../visualEncoding";

export interface ActionUnitGroups {
  unchanged: LocalContextUnit[];
  modified: LocalContextUnit[];
  removed: LocalContextUnit[];
  added: LocalContextUnit[];
}

export type ActionDeltaStatus = keyof ActionUnitGroups;

export interface ActionDeltaLayout {
  boxWidths: Record<ActionDeltaStatus, number>;
  columns: Record<ActionDeltaStatus, number>;
  rows: number;
  glyphSize: number;
  glyphGap: number;
  totalWidth: number;
}

export const DELTA_META = ASSEMBLY_DELTA_META;

export const ACTION_DELTA_STATUSES: ActionDeltaStatus[] = [
  "unchanged",
  "modified",
  "removed",
  "added",
];

export const ACTION_ROLE_COLORS: Record<ContextRole, string> =
  UNIT_ROLE_COLORS;

export const DELTA_BOX_GAP = 3;
const DELTA_BOX_MIN_WIDTH = 18;
const DELTA_ICON_COLUMN_WIDTH = 7;
const DELTA_BOX_HORIZONTAL_CHROME = DELTA_ICON_COLUMN_WIDTH + 7;
const MAX_UNIT_ROWS = 5;
export const DELTA_BOX_VERTICAL_CHROME = 6;
const UNIT_GLYPH_GAP_RATIO = 0.2;
const MIN_UNIT_GLYPH_GAP = 1.25;

export const calculateActionDeltaLayout = (
  groups: ActionUnitGroups,
  totalHeight: number,
  fixedGlyphSize?: number,
): ActionDeltaLayout => {
  let rows = MAX_UNIT_ROWS;
  const glyphAreaHeight = Math.max(
    rows,
    totalHeight - DELTA_BOX_VERTICAL_CHROME,
  );
  const rawGlyphSize =
    glyphAreaHeight / (rows + (rows - 1) * UNIT_GLYPH_GAP_RATIO);
  const glyphSize = fixedGlyphSize ?? Math.max(3, Math.floor(rawGlyphSize * 2) / 2);
  const glyphGap = Math.max(
    MIN_UNIT_GLYPH_GAP,
    Math.floor(glyphSize * UNIT_GLYPH_GAP_RATIO * 4) / 4,
  );
  if (fixedGlyphSize !== undefined) {
    // Fill the available height with additional rows, never larger glyphs.
    rows = Math.max(1, Math.floor(
      (totalHeight - DELTA_BOX_VERTICAL_CHROME + glyphGap) / (glyphSize + glyphGap),
    ));
  }
  const columns = Object.fromEntries(
    ACTION_DELTA_STATUSES.map((status) => [
      status,
      Math.max(0, Math.ceil(groups[status].length / rows)),
    ]),
  ) as Record<ActionDeltaStatus, number>;
  const minimumWidths = Object.fromEntries(
    ACTION_DELTA_STATUSES.map((status) => {
      const columnCount = columns[status];
      const glyphWidth =
        columnCount > 0
          ? columnCount * glyphSize +
            Math.max(0, columnCount - 1) * glyphGap
          : 0;
      return [
        status,
        columnCount === 0 ? 0 : Math.max(
          DELTA_BOX_MIN_WIDTH,
          DELTA_BOX_HORIZONTAL_CHROME + glyphWidth,
        ),
      ];
    }),
  ) as Record<ActionDeltaStatus, number>;
  const minimumTotalWidth =
    ACTION_DELTA_STATUSES.reduce(
      (sum, status) => sum + minimumWidths[status],
      0,
    ) +
    DELTA_BOX_GAP * Math.max(
      0,
      ACTION_DELTA_STATUSES.filter((status) => columns[status] > 0).length - 1,
    );
  const boxWidths = Object.fromEntries(
    ACTION_DELTA_STATUSES.map((status) => [status, minimumWidths[status]]),
  ) as Record<ActionDeltaStatus, number>;

  return {
    boxWidths,
    columns,
    rows,
    glyphSize,
    glyphGap,
    totalWidth: minimumTotalWidth,
  };
};

export function ActionDeltaIcon({ status }: { status: ActionDeltaStatus }) {
  const color = DELTA_META[status].icon;
  return (
    <svg viewBox="0 0 12 12" aria-hidden="true">
      <g
        fill="none"
        stroke={color}
        strokeWidth={1.45}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {status === "unchanged" && (
          <>
            <path d="M2 4.25h8M2 7.75h8" />
            <circle cx="2" cy="4.25" r="0.65" />
            <circle cx="10" cy="7.75" r="0.65" />
          </>
        )}
        {status === "modified" && (
          <>
            <path d="M2.2 8.9l.55-2.25 4.8-4.8 2.15 2.15-4.8 4.8z" />
            <path d="M6.85 2.55L9 4.7M2.15 9.85h7.7" />
          </>
        )}
        {status === "removed" && <path d="M2 6h8" />}
        {status === "added" && <path d="M2 6h8M6 2v8" />}
      </g>
    </svg>
  );
}

interface ActionCardContentProps {
  title: string;
  actionId: string;
  agentId: string;
  groups: ActionUnitGroups;
  deltaLayout: ActionDeltaLayout;
  crossAgentTargetGlyphKeys?: ReadonlySet<string>;
  titleLineCount?: number;
  onUnitClick?: (unitId: string, additive: boolean, deltaStatus: string) => void;
}

/** Canonical content for action cards flipped open inside Unit Mode. */
export function ActionCardContent({
  title,
  actionId,
  agentId,
  groups,
  deltaLayout,
  crossAgentTargetGlyphKeys,
  titleLineCount,
  onUnitClick,
}: ActionCardContentProps) {
  const visibleStatuses = ACTION_DELTA_STATUSES.filter(
    (status) => groups[status].length > 0,
  );
  return (
    <>
      <span
        className="action-delta-grid"
        style={{
          gridTemplateColumns: visibleStatuses.map(
            (status) => `${deltaLayout.boxWidths[status]}px`,
          ).join(" "),
        }}
      >
        {visibleStatuses.map((status) => {
          const units = groups[status];
          return (
            <span
              className={`action-delta-box action-delta-${status}`}
              key={status}
              aria-label={`${DELTA_META[status].label}: ${units.length} units`}
              style={{
                background: DELTA_META[status].background,
                borderColor: DELTA_META[status].border,
              }}
            >
              <span className="action-delta-icon">
                <ActionDeltaIcon status={status} />
              </span>
              <span
                className="action-unit-glyphs"
                style={{
                  gridTemplateRows: `repeat(${deltaLayout.rows}, ${deltaLayout.glyphSize}px)`,
                  gridAutoFlow: "column",
                  gridAutoColumns: `${deltaLayout.glyphSize}px`,
                  gap: deltaLayout.glyphGap,
                }}
              >
                {units.map((unit) => {
                  const unitKey = `${actionId}:${status}:${stableActionLocalUnitId(unit.unit_id)}`;
                  const fromAnotherAgent =
                    crossAgentTargetGlyphKeys?.has(unitKey) ?? false;
                  return (
                    <i
                      key={`${status}:${unit.unit_id}`}
                      className={`action-unit-glyph${fromAnotherAgent ? " action-unit-glyph-from-other" : ""}`}
                      data-action-id={actionId}
                      data-agent-id={agentId}
                      data-delta-status={status}
                      data-unit-id={stableActionLocalUnitId(unit.unit_id)}
                      data-unit-tooltip-id={unit.unit_id}
                      data-unit-tooltip-owner={agentId}
                      data-unit-tooltip-pool={
                        agentId === "GLOBAL"
                          ? "Global information pool"
                          : "Agent information pool"
                      }
                      data-unit-tooltip-action={actionId}
                      data-unit-tooltip-status={status}
                      data-cross-agent-origin={
                        fromAnotherAgent ? "true" : undefined
                      }
                      data-unit-selectable={onUnitClick ? "true" : undefined}
                      style={{ background: ACTION_ROLE_COLORS[unit.role] }}
                      onPointerDown={onUnitClick
                        ? (event) => {
                            if (event.button !== 0) return;
                            event.preventDefault();
                            event.stopPropagation();
                            onUnitClick(
                              stableActionLocalUnitId(unit.unit_id),
                              event.metaKey || event.ctrlKey || event.shiftKey,
                              status,
                            );
                          }
                        : undefined}
                      onClick={onUnitClick
                        ? (event) => event.stopPropagation()
                        : undefined}
                    />
                  );
                })}
              </span>
            </span>
          );
        })}
      </span>
      <span className="action-card-copy">
        <span
          className="action-card-title"
          style={
            titleLineCount
              ? {
                  display: "-webkit-box",
                  WebkitBoxOrient: "vertical",
                  WebkitLineClamp: titleLineCount,
                  overflow: "hidden",
                }
              : undefined
          }
        >
          {title}
        </span>
      </span>
    </>
  );
}

export const completeActionTitle = (
  title: string,
  activitySummary: string | undefined,
  purpose: string,
) =>
  title.trim().endsWith("…") && activitySummary?.trim()
    ? activitySummary
    : title || activitySummary || purpose;
