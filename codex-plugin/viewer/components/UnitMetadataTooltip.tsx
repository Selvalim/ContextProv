import { formatRoleLabels } from "../visualEncoding";
import { useIntroduction } from "./introductionContext";
import { getVersionedContextUnitIndex } from "../contextVersionedUnits";
import { getActionProvenanceModel } from "../actionProvenanceModel";
import { resolveActionLocalUnitChange } from "../localUnitChange";
import { LocalUnitChangePresentation } from "./LocalUnitChangePresentation";
import { useUnitDetail } from "./UnitDetailDrawer";
import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, RefObject } from "react";
import { createPortal } from "react-dom";
import type {
  ContextRole,
  LocalContextUnit,
  ProvenanceDataset,
  UnitOrigin,
} from "../provenanceTypes";
import { UNIT_ROLE_META } from "../visualEncoding";

export interface UnitMetadataTooltipContext {
  owner?: string;
  pool?: string;
  stateId?: string;
  operationId?: string;
  actionId?: string;
  deltaStatus?: string;
  /** Relation evidence is intentionally explanatory, never a visual encoding. */
  lineageEvidence?: readonly string[];
}

export interface UnitMetadataTooltipUnit {
  unitId: string;
  role: ContextRole;
  kind: string;
  content: string;
  summary: string;
  origin?: UnitOrigin;
}

interface UnitMetadataTooltipProps {
  unit: UnitMetadataTooltipUnit | LocalContextUnit;
  unitId?: string;
  context?: UnitMetadataTooltipContext;
  left: number;
  top: number;
}

interface UnitIdentity {
  label: "Tool" | "External resource" | "Artifact";
  value: string;
}

const parseJsonObject = (value: string | undefined) => {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

const unitIdentity = (
  unit: UnitMetadataTooltipUnit | LocalContextUnit,
): UnitIdentity | null => {
  if (unit.role === "c_tools") {
    const definition = parseJsonObject(unit.content);
    const toolName =
      (typeof definition?.name === "string" && definition.name) ||
      (typeof definition?.type === "string" && definition.type) ||
      null;
    return toolName ? { label: "Tool", value: toolName } : null;
  }

  if (unit.role !== "c_know" && unit.role !== "c_artifact") return null;
  const tracedPath = unit.content.match(
    /^Current traced version of ([\s\S]+?)\. Evidence:/,
  )?.[1];
  const resourceName =
    tracedPath?.trim() ||
    (unit.kind === "file" ? unit.summary.trim() : "");
  if (!resourceName) return null;
  return {
    label: unit.role === "c_artifact" ? "Artifact" : "External resource",
    value: resourceName,
  };
};

const readableToken = (value: string) =>
  value
    .replace(/^c_/, "")
    .replaceAll("_", " ")
    .replace(/\b\w/g, (character) => character.toUpperCase());

const contentPreview = (value: string, limit = 720) => {
  const normalized = value.replace(/\s+/g, " ").trim();
  return normalized.length > limit
    ? `${normalized.slice(0, limit).trimEnd()}…`
    : normalized;
};

export function UnitMetadataTooltip({
  unit,
  unitId,
  context,
  left,
  top,
}: UnitMetadataTooltipProps) {
  const { menuOpen, getLocalChange } = useUnitDetail();
  const { isOpen: introductionOpen } = useIntroduction();
  if (menuOpen || introductionOpen) return null;
  const resolvedUnitId =
    unitId ?? ("unitId" in unit ? unit.unitId : unit.unit_id);
  const change = context?.stateId && !resolvedUnitId.startsWith("G") ? getLocalChange(context.stateId, resolvedUnitId) : undefined;
  const roleMeta = UNIT_ROLE_META[unit.role];
  const identity = unitIdentity(unit);
  const summary = unit.summary.trim();
  const content = contentPreview(unit.content || unit.summary) || "No content recorded.";
  const showSeparateSummary =
    summary.length > 0 &&
    summary.replace(/\s+/g, " ").trim() !==
      unit.content.replace(/\s+/g, " ").trim();
  const locationItems = [
    context?.owner,
    context?.pool,
    context?.stateId,
    context?.operationId,
  ].filter((value): value is string => Boolean(value));
  const workflowItems = [
    context?.actionId ? `Action ${context.actionId}` : undefined,
    context?.deltaStatus
      ? readableToken(context.deltaStatus)
      : undefined,
  ].filter((value): value is string => Boolean(value));
  const originItems = [
    unit.origin?.source_type
      ? readableToken(unit.origin.source_type)
      : undefined,
    unit.origin?.source_agent_id ?? undefined,
    unit.origin?.raw_ref || undefined,
  ].filter((value): value is string => Boolean(value));

  return createPortal(
    <div
      className="unit-metadata-tooltip"
      style={{
        left,
        top,
        "--unit-role-color": roleMeta.color,
      } as CSSProperties}
      role="tooltip"
    >
      <div className="unit-metadata-tooltip-accent" />
      <div className="unit-metadata-tooltip-heading">
        <div className="unit-metadata-tooltip-role">
          <i />
          <span>{roleMeta.label}</span>
        </div>
        <code>{resolvedUnitId}</code>
      </div>

      <div className="unit-metadata-tooltip-tags">
        <span>{readableToken(unit.kind || "unknown")}</span>
        {locationItems.map((item) => (
          <span key={`location:${item}`}>{formatRoleLabels(item)}</span>
        ))}
        {workflowItems.map((item) => (
          <span className="is-workflow" key={`workflow:${item}`}>
            {item}
          </span>
        ))}
      </div>

      {identity && (
        <div className="unit-metadata-tooltip-identity">
          <span>{identity.label}</span>
          <strong>{identity.value}</strong>
        </div>
      )}

      {change && <LocalUnitChangePresentation change={change} />}
      {!change && <div className="unit-metadata-tooltip-body">
        {showSeparateSummary && (
          <section>
            <label>Summary</label>
            <p className="is-summary">{formatRoleLabels(summary ?? "")}</p>
          </section>
        )}
        <section>
          <label>Content</label>
          <p>{formatRoleLabels(content ?? "")}</p>
        </section>
      </div>}

      {originItems.length > 0 && (
        <div className="unit-metadata-tooltip-origin">
          <label>Origin</label>
          <div>
            {originItems.map((item) => (
              <span key={`origin:${item}`}>{formatRoleLabels(item)}</span>
            ))}
          </div>
        </div>
      )}
      {context?.lineageEvidence && context.lineageEvidence.length > 0 && (
        <div className="unit-metadata-tooltip-origin">
          <label>Lineage evidence</label>
          <div>
            {context.lineageEvidence.map((item) => (
              <span key={item}>{formatRoleLabels(item)}</span>
            ))}
          </div>
        </div>
      )}
    </div>,
    document.body,
  );
}

interface IndexedUnitMetadata extends UnitMetadataTooltipUnit {
  defaultOwner?: string;
  defaultPool?: string;
}

interface ProvenanceUnitTooltipLayerProps {
  data: ProvenanceDataset;
  containerRef: RefObject<HTMLDivElement | null>;
}

interface HoveredIndexedUnit {
  key: string;
  unit: IndexedUnitMetadata;
  context: UnitMetadataTooltipContext;
  left: number;
  top: number;
}

const stableLocalUnitId = (unitId: string) =>
  unitId.replace(/^S\d+(?=A\d+U)/, "");

export const tooltipPosition = (clientX: number, clientY: number, preferredWidth = 360, estimatedHeight = 390) => {
  const width = Math.min(preferredWidth, Math.max(260, window.innerWidth - 24));
  const gap = 14;
  const left =
    clientX + gap + width <= window.innerWidth - 10
      ? clientX + gap
      : Math.max(10, clientX - width - gap);
  const top = Math.min(
    Math.max(10, clientY + 12),
    Math.max(10, window.innerHeight - estimatedHeight - 10),
  );
  return { left, top };
};

const unitMetadataIndex = (data: ProvenanceDataset) => {
  const index = new Map<string, IndexedUnitMetadata>();
  const agentLabelById = new Map(
    data.description.agents.map((agent) => [
      agent.agent_id,
      `${agent.agent_id}: ${agent.description.replace(/^\/root\/?/, "") || "root"}`,
    ]),
  );
  const register = (
    unit: LocalContextUnit,
    defaultOwner?: string,
    defaultPool = "Agent information pool",
  ) => {
    const metadata: IndexedUnitMetadata = {
      unitId: stableLocalUnitId(unit.unit_id),
      role: unit.role,
      kind: unit.kind,
      content: unit.content,
      summary: unit.summary,
      origin: unit.origin,
      defaultOwner,
      defaultPool,
    };
    index.set(unit.unit_id, metadata);
    index.set(stableLocalUnitId(unit.unit_id), metadata);
  };

  data.states.forEach((state) => {
    state.agents.forEach((agentState) => {
      const owner = agentLabelById.get(agentState.agent_id) ?? agentState.agent_id;
      agentState.units.forEach((unit) => register(unit, owner));
      agentState.snapshot_units?.forEach((unit) => register(unit, owner));
    });
    state.global.units.forEach((unit) => {
      const metadata: IndexedUnitMetadata = {
        unitId: unit.global_unit_id,
        role: unit.role,
        kind: "global unit",
        content: unit.summary,
        summary: unit.summary,
        defaultOwner: "Global",
        defaultPool: "Global information pool",
      };
      index.set(unit.global_unit_id, metadata);
    });
  });
  data.operations.forEach((operation) => {
    operation.input.input_units.forEach((unit) => {
      index.set(unit.input_unit_id, {
        unitId: unit.input_unit_id,
        role: unit.role,
        kind: unit.kind,
        content: unit.content,
        summary: unit.summary,
        defaultOwner:
          agentLabelById.get(operation.actor_agent_id) ??
          operation.actor_agent_id,
        defaultPool: "Operation input",
      });
    });
  });
  return { index, agentLabelById };
};

/**
 * One delegated hover controller serves every HTML or imperative SVG unit
 * glyph carrying `data-unit-tooltip-id`. This keeps dense scenes handler-free.
 */
export function ProvenanceUnitTooltipLayer({
  data,
  containerRef,
}: ProvenanceUnitTooltipLayerProps) {
  const { menuOpen } = useUnitDetail();
  const actionModel = useMemo(() => getActionProvenanceModel(data), [data]);
  const { index, agentLabelById } = useMemo(
    () => unitMetadataIndex(data),
    [data],
  );
  const [hovered, setHovered] = useState<HoveredIndexedUnit | null>(null);
  const hoveredKeyRef = useRef<string | null>(null);
  const pendingTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const cancelPending = () => {
      if (pendingTimerRef.current !== null) {
        window.clearTimeout(pendingTimerRef.current);
        pendingTimerRef.current = null;
      }
    };
    const clear = () => {
      cancelPending();
      hoveredKeyRef.current = null;
      setHovered(null);
    };
    if (menuOpen) {
      clear();
      return;
    }
    const handlePointerMove = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) {
        clear();
        return;
      }
      const glyph = target.closest<HTMLElement | SVGElement>(
        "[data-unit-tooltip-id]",
      );
      if (!glyph || !container.contains(glyph)) {
        if (hoveredKeyRef.current !== null) clear();
        return;
      }
      const unitId = glyph.dataset.unitTooltipId;
      if (!unitId) return;
      const indexedUnit = index.get(unitId) ?? index.get(stableLocalUnitId(unitId));
      const action = glyph.dataset.unitTooltipAction
        ? actionModel?.actionById.get(glyph.dataset.unitTooltipAction)
        : undefined;
      const actionChange = !glyph.dataset.unitTooltipState &&
        glyph.dataset.unitTooltipStatus === "modified" && action && action.agentId !== "GLOBAL"
        ? resolveActionLocalUnitChange(data, action, unitId)
        : undefined;
      const stateId = glyph.dataset.unitTooltipState ?? actionChange?.afterStateId;
      const stateLocalUnits = stateId ? getVersionedContextUnitIndex(data).localByState.get(stateId) : undefined;
      const exactUnit = actionChange?.after ?? (stateLocalUnits && Array.from(stateLocalUnits.values()).map((units) => units.get(stableLocalUnitId(unitId))).find(Boolean));
      const isLocal = /^(?:S\d+)?A\d+U/.test(unitId);
      const unit = stateId && isLocal
        ? exactUnit && { ...indexedUnit, unitId, ...exactUnit }
        : indexedUnit;
      if (!unit) return;
      const context: UnitMetadataTooltipContext = {
        owner:
          (glyph.dataset.unitTooltipOwner
            ? agentLabelById.get(glyph.dataset.unitTooltipOwner) ??
              glyph.dataset.unitTooltipOwner
            : undefined) ?? unit.defaultOwner,
        pool: glyph.dataset.unitTooltipPool ?? unit.defaultPool,
        stateId,
        operationId: glyph.dataset.unitTooltipOperation ?? (actionChange
          ? data.states.find(state => state.state_id === actionChange.afterStateId)?.after_operation_id ?? undefined
          : undefined),
        actionId: glyph.dataset.unitTooltipAction,
        deltaStatus: glyph.dataset.unitTooltipStatus,
      };
      const key = [
        unitId,
        context.owner,
        context.pool,
        context.stateId,
        context.operationId,
        context.actionId,
        context.deltaStatus,
      ].join(":" );
      if (hoveredKeyRef.current === key) return;
      cancelPending();
      hoveredKeyRef.current = key;
      const position = tooltipPosition(event.clientX, event.clientY);
      pendingTimerRef.current = window.setTimeout(() => {
        pendingTimerRef.current = null;
        setHovered({ key, unit, context, ...position });
      }, 120);
    };

    container.addEventListener("pointermove", handlePointerMove, true);
    container.addEventListener("pointerleave", clear);
    container.addEventListener("scroll", clear, { passive: true });
    return () => {
      cancelPending();
      container.removeEventListener("pointermove", handlePointerMove, true);
      container.removeEventListener("pointerleave", clear);
      container.removeEventListener("scroll", clear);
    };
  }, [actionModel, agentLabelById, containerRef, data, index, menuOpen]);

  return hovered ? (
    <UnitMetadataTooltip
      key={hovered.key}
      unit={hovered.unit}
      context={hovered.context}
      left={hovered.left}
      top={hovered.top}
    />
  ) : null;
}
