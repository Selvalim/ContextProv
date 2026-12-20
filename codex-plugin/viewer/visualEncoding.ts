import type { DiagnosticConcern } from "./diagnosisTypes";
import type { ContextRole, ProvenanceOperation } from "./provenanceTypes";

/**
 * Shared semantic visual encodings for MASsemble's data views.
 *
 * Data-bearing colors belong here so the same concept is rendered consistently
 * across provenance, snapshot, overview, and diagnosis views. Layout chrome
 * and one-off neutral shades remain in CSS because they do not encode data.
 */

export const UNIT_ROLE_META = {
  // A restrained palette inspired by warm mineral and botanical tones. Goal
  // uses muted red, distinct from brighter diagnostic and failure reds.
  c_goal: { label: "Goal", color: "#CE5555" },
  c_instr: { label: "Instruction", color: "#7EA278" },
  c_tools: { label: "Tools", color: "#9A86BE" },
  c_know: { label: "Knowledge", color: "#6582B8" },
  c_artifact: { label: "Artifact", color: "#D0A64B" },
  c_state: { label: "State", color: "#E49BC5" },
  c_mem: { label: "Memory", color: "#AD9888" },
} as const satisfies Record<ContextRole, { label: string; color: string }>;

export const UNIT_ROLE_COLORS = Object.fromEntries(
  Object.entries(UNIT_ROLE_META).map(([role, meta]) => [role, meta.color]),
) as Record<ContextRole, string>;

/** Darker role colors used for lineage links over pale backgrounds. */
export const UNIT_ROLE_LINK_COLORS: Record<ContextRole, string> = {
  c_goal: "#A34040",
  c_instr: "#5B7C57",
  c_tools: "#726199",
  c_know: "#49628E",
  c_artifact: "#9D792D",
  c_state: "#B34F8A",
  c_mem: "#756151",
};

export const ASSEMBLY_DELTA_META = {
  unchanged: {
    label: "Unchanged",
    icon: "#73828A",
    background: "#EEF2F4",
    border: "#D9E1E5",
  },
  modified: {
    label: "Modified",
    icon: "#587B8D",
    background: "#EAF1F5",
    border: "#D1E0E7",
  },
  removed: {
    label: "Removed",
    icon: "#AD6E66",
    background: "#F8ECEA",
    border: "#EDD4D0",
  },
  added: {
    label: "Added",
    icon: "#5F8669",
    background: "#EAF3EC",
    border: "#D2E3D6",
  },
} as const;

export const DIAGNOSTIC_CONCERN_META = {
  should_have: {
    shortLabel: "Presence +",
    label: "Should have",
    color: "#527D8A",
    symbol: "+",
  },
  should_not_have: {
    shortLabel: "Presence −",
    label: "Should not have",
    color: "#B66F64",
    symbol: "−",
  },
  should_be_preserved: {
    shortLabel: "Preservation",
    label: "Should be preserved",
    color: "#A48045",
    symbol: "≈",
  },
  should_not_be_redundant: {
    shortLabel: "Redundancy",
    label: "Should not be redundant",
    color: "#7E769A",
    symbol: "≡",
  },
  should_not_contradict: {
    shortLabel: "Contradiction",
    label: "Should not contradict",
    color: "#9C5F68",
    symbol: "≠",
  },
} as const satisfies Record<
  DiagnosticConcern,
  { shortLabel: string; label: string; color: string; symbol: string }
>;

export const AGENT_COLOR_PALETTE = [
  "#176B87", // blue-green
  "#B54E3A", // vermilion
  "#2F7A55", // jade
  "#7655A4", // violet
  "#A97618", // amber
  "#376FA5", // indigo
  "#A34F78", // plum
  "#4F5E68", // slate
] as const;

export const VISUAL_STATE_COLORS = {
  /** Highest-salience color, reserved for an actively traced lineage. */
  provenanceHighlight: "#D13F39",
  receivedMessage: "#D4863C",
  operation: "#405963",
  globalMembership: "#20262B",
  actionGroupFrame: "#748892",
  unclassifiedUnit: "#8795A3",
} as const;

/**
 * Executing-operation cells are painted translucently over white matrix rows.
 * `background` is the resulting visible color and is reused by flipped cards
 * so switching representations does not introduce a new semantic color.
 */
export const EXECUTING_OPERATION_CELL_META = {
  active: {
    fill: "#DCE8F2",
    fillOpacity: 0.52,
    background: "#EDF3F8",
    border: "#AEC2CE",
  },
  failed: {
    fill: "#F0D2CF",
    fillOpacity: 0.68,
    background: "#F5E0DE",
    border: "#D1A09A",
  },
} as const;

export const OPERATION_META: Record<
  ProvenanceOperation["operation_type"],
  { label: string; legendLabel: string; color: string }
> = {
  model_call: {
    label: "Model call",
    legendLabel: "Model",
    color: VISUAL_STATE_COLORS.operation,
  },
  tool_call: {
    label: "Tool call",
    legendLabel: "Tool",
    color: VISUAL_STATE_COLORS.operation,
  },
  message_send: {
    label: "Message send",
    legendLabel: "Message",
    color: VISUAL_STATE_COLORS.operation,
  },
};

/** Translate legacy role tokens only at presentation boundaries. */
export function formatRoleLabels(text: string): string {
  return text.replace(/\bc_(?:goal|instr|tools|know|artifact|state|mem)\b/g,
    token => UNIT_ROLE_META[token as ContextRole].label);
}
