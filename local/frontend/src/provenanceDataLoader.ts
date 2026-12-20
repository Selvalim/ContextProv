import { adaptLegacyProvenanceDocuments, isLegacyProvenanceVersion } from "./legacyProvenance";
import type {
  ContextRole,
  ContextState,
  GlobalContextUnit,
  GlobalStateDelta,
  LocalStateDelta,
  ProvenanceActions,
  ProvenanceDataset,
  ProvenanceOperation,
  RunDescription,
} from "./provenanceTypes";
import { parseOperationInputEvidence } from "./provenanceInputEvidence";

export interface ProvenanceDatasetSource {
  id: string;
  label: string;
  scenarioLabel?: string;
  basePath: string;
  default?: boolean;
  disabled?: boolean;
}

/** Input documents for the visualization and workflow validators. */
export interface ProvenanceDatasetDocuments {
  description: RunDescription;
  operations: readonly ProvenanceOperation[];
  states: readonly ContextState[];
  actions?: ProvenanceActions;
}

type ItemTransform<T> = (value: T, index: number) => T;

const fetchResponse = async (url: string, signal: AbortSignal) => {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`${url}: HTTP ${response.status}`);
  }
  return response;
};

const fetchJson = async <T>(url: string, signal: AbortSignal): Promise<T> =>
  (await fetchResponse(url, signal)).json() as Promise<T>;

const fetchOptionalJson = async <T>(
  url: string,
  signal: AbortSignal,
): Promise<T | undefined> => {
  const response = await fetch(url, { signal });
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.json() as Promise<T>;
};

async function fetchJsonLines<T>(
  url: string,
  signal: AbortSignal,
  transform: ItemTransform<T>,
): Promise<T[]> {
  const response = await fetchResponse(url, signal);
  const output: T[] = [];
  const consumeLine = (line: string) => {
    const trimmed = line.trim();
    if (trimmed) {
      output.push(transform(JSON.parse(trimmed) as T, output.length));
    }
  };

  if (!response.body) {
    (await response.text()).split(/\r?\n/).forEach(consumeLine);
    return output;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      consumeLine(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
    }
  }

  buffer += decoder.decode();
  consumeLine(buffer);
  return output;
}

/** Accept either a JSON array or a JSONL stream without dataset-specific flags. */
async function fetchCollection<T>(
  baseUrl: string,
  signal: AbortSignal,
  transform: ItemTransform<T>,
): Promise<T[]> {
  const jsonUrl = `${baseUrl}.json`;
  const jsonResponse = await fetch(jsonUrl, { signal });
  const contentType = jsonResponse.headers.get("content-type") ?? "";

  if (jsonResponse.ok && contentType.includes("json")) {
    const values = (await jsonResponse.json()) as unknown;
    if (!Array.isArray(values)) {
      throw new Error(`${jsonUrl} must contain a JSON array`);
    }
    return (values as T[]).map(transform);
  }

  if (!jsonResponse.ok && jsonResponse.status !== 404) {
    throw new Error(`${jsonUrl}: HTTP ${jsonResponse.status}`);
  }

  return fetchJsonLines(`${baseUrl}.jsonl`, signal, transform);
}

const stableGlobalId = (id: string) => id.replace(/^S\d+(?=GU)/, "");
const stableLocalId = (id: string) => id.replace(/^S\d+(?=A\d+U)/, "");

const normalizeLocalDelta = (
  delta: Partial<LocalStateDelta> | null | undefined,
  agentId: string,
): LocalStateDelta => {
  if (!delta || "modified_unit_pairs" in delta || !Array.isArray(delta.modified_units)) {
    throw new Error("Local state delta requires modified_units (schema 0.8.0).");
  }
  const previousIds = new Set<string>();
  const currentIds = new Set<string>();
  for (const change of delta.modified_units) {
    if (
      !change || typeof change !== "object" || Array.isArray(change) ||
      Object.keys(change).length !== 3 ||
      !["previous_unit_id", "current_unit_id", "description"].every((key) => Object.hasOwn(change, key)) ||
      typeof change.description !== "string" || !change.description.trim()
    ) {
      throw new Error("Each modified_units entry requires exactly previous_unit_id, current_unit_id and a nonempty description.");
    }
    for (const [id, seen] of [
      [change.previous_unit_id, previousIds],
      [change.current_unit_id, currentIds],
    ] as const) {
      const match = typeof id === "string" ? /^(?:S\d+)?(A\d+)U\d+$/.exec(id) : null;
      if (!match || match[1] !== agentId) {
        throw new Error(`modified_units IDs must be local unit IDs owned by ${agentId}, optionally state-prefixed.`);
      }
      const stableId = stableLocalId(id);
      if (seen.has(stableId)) {
        throw new Error(`modified_units contains a duplicate predecessor or successor: ${stableId}.`);
      }
      seen.add(stableId);
    }
  }
  return {
    unchanged_unit_ids: delta.unchanged_unit_ids ?? [],
    modified_units: delta.modified_units,
    added_unit_ids: delta.added_unit_ids ?? [],
    removed_unit_ids: delta.removed_unit_ids ?? [],
  };
};

const normalizeGlobalDelta = (
  delta: Partial<GlobalStateDelta> | null | undefined,
): GlobalStateDelta => ({
  added_global_unit_ids: delta?.added_global_unit_ids ?? [],
  removed_global_unit_ids: delta?.removed_global_unit_ids ?? [],
  modified_global_unit_pairs: delta?.modified_global_unit_pairs ?? [],
  unchanged_global_unit_ids: delta?.unchanged_global_unit_ids ?? [],
});

const globalUnitSignature = (unit: GlobalContextUnit) =>
  JSON.stringify({
    summary: unit.summary ?? "",
    role: unit.role,
    memberUnitIds: (unit.member_unit_ids ?? []).map(stableLocalId).sort(),
    memberAgents: [...(unit.member_agents ?? [])].sort(),
    aggregationRelation: unit.aggregation_relation ?? "",
  });

/**
 * Produces one canonical delta representation from either canonical delta input
 * or repeated full snapshots. Encoding is inferred from the records themselves.
 */
export const createStateNormalizer = () => {
  let previousGlobalByStableId = new Map<string, GlobalContextUnit>();
  let globalEncoding: "auto" | "snapshot" = "auto";

  return (rawState: ContextState): ContextState => {
    const rawGlobalDelta = normalizeGlobalDelta(rawState.state_delta);
    const rawGlobalUnits = rawState.global?.units ?? [];
    const rawGlobalByStableId = new Map(
      rawGlobalUnits.map((unit) => [stableGlobalId(unit.global_unit_id), unit]),
    );
    const declaredChangedGlobalIds = new Set([
      ...rawGlobalDelta.added_global_unit_ids.map(stableGlobalId),
      ...rawGlobalDelta.modified_global_unit_pairs.map(([, currentId]) =>
        stableGlobalId(currentId),
      ),
    ]);

    if (
      globalEncoding === "auto" &&
      rawGlobalUnits.some((unit) => {
        const stableId = stableGlobalId(unit.global_unit_id);
        return (
          previousGlobalByStableId.has(stableId) &&
          !declaredChangedGlobalIds.has(stableId)
        );
      })
    ) {
      globalEncoding = "snapshot";
    }

    const currentGlobalByStableId =
      globalEncoding === "snapshot"
        ? new Map(rawGlobalByStableId)
        : new Map(previousGlobalByStableId);

    if (globalEncoding === "auto") {
      rawGlobalDelta.removed_global_unit_ids.forEach((id) =>
        currentGlobalByStableId.delete(stableGlobalId(id)),
      );
      rawGlobalDelta.modified_global_unit_pairs.forEach(([previousId]) =>
        currentGlobalByStableId.delete(stableGlobalId(previousId)),
      );
      rawGlobalByStableId.forEach((unit, id) =>
        currentGlobalByStableId.set(id, unit),
      );
    }

    const addedGlobalUnitIds: string[] = [];
    const removedGlobalUnitIds: string[] = [];
    const modifiedGlobalUnitPairs: [string, string][] = [];
    const unchangedGlobalUnitIds: string[] = [];

    currentGlobalByStableId.forEach((unit, stableId) => {
      const previous = previousGlobalByStableId.get(stableId);
      if (!previous) {
        addedGlobalUnitIds.push(unit.global_unit_id);
      } else if (
        previous !== unit &&
        globalUnitSignature(previous) !== globalUnitSignature(unit)
      ) {
        modifiedGlobalUnitPairs.push([
          previous.global_unit_id,
          unit.global_unit_id,
        ]);
      } else {
        unchangedGlobalUnitIds.push(unit.global_unit_id);
      }
    });

    previousGlobalByStableId.forEach((unit, stableId) => {
      if (!currentGlobalByStableId.has(stableId)) {
        removedGlobalUnitIds.push(unit.global_unit_id);
      }
    });

    const changedGlobalStableIds = new Set([
      ...addedGlobalUnitIds.map(stableGlobalId),
      ...modifiedGlobalUnitPairs.map(([, currentId]) => stableGlobalId(currentId)),
    ]);

    const agents = (rawState.agents ?? []).map((agent) => {
      const stateDelta = normalizeLocalDelta(agent.state_delta, agent.agent_id);
      const changedLocalStableIds = new Set([
        ...stateDelta.added_unit_ids.map(stableLocalId),
        ...stateDelta.modified_units.map(({ current_unit_id: currentId }) =>
          stableLocalId(currentId),
        ),
      ]);
      const declaredVisibleLocalIds = new Set([
        ...stateDelta.unchanged_unit_ids.map(stableLocalId),
        ...stateDelta.added_unit_ids.map(stableLocalId),
        ...stateDelta.modified_units.map(({ current_unit_id: currentId }) =>
          stableLocalId(currentId),
        ),
      ]);
      const normalizedUnits = (agent.units ?? []).map((unit) => ({
        ...unit,
        kind: unit.kind || "context_unit",
        origin: {
          ...unit.origin,
          raw_ref: unit.origin?.raw_ref ?? "",
        },
      }));
      const suppliedUnitIds = new Set(
        normalizedUnits.map((unit) => stableLocalId(unit.unit_id)),
      );
      const containsCompleteSnapshot =
        declaredVisibleLocalIds.size > 0 &&
        normalizedUnits.length >= declaredVisibleLocalIds.size &&
        Array.from(declaredVisibleLocalIds).every((unitId) =>
          suppliedUnitIds.has(unitId),
        );

      return {
        ...agent,
        state_delta: stateDelta,
        total_visible_units:
          agent.total_visible_units ??
          Math.max(declaredVisibleLocalIds.size, agent.units?.length ?? 0),
        // A partial patch may update source evidence for an unchanged UID.
        // Complete snapshots already preserve that evidence independently.
        units: containsCompleteSnapshot
          ? normalizedUnits.filter((unit) => changedLocalStableIds.has(stableLocalId(unit.unit_id)))
          : normalizedUnits,
        snapshot_units: containsCompleteSnapshot ? normalizedUnits : undefined,
      };
    });

    const state: ContextState = {
      ...rawState,
      agents,
      cross_agent_links: rawState.cross_agent_links ?? [],
      global: {
        ...rawState.global,
        snapshot_units: rawState.observation?.mode === "qualified"
          ? [...currentGlobalByStableId.values()]
          : rawState.global?.snapshot_units,
        role_baskets: rawState.global?.role_baskets ??
          ({} as Record<ContextRole, string[]>),
        units: [...currentGlobalByStableId.values()].filter((unit) =>
          changedGlobalStableIds.has(stableGlobalId(unit.global_unit_id)),
        ),
      },
      global_to_local: (rawState.global_to_local ?? []).filter((mapping) =>
        changedGlobalStableIds.has(stableGlobalId(mapping.global_unit_id)),
      ),
      state_delta: {
        added_global_unit_ids: addedGlobalUnitIds,
        removed_global_unit_ids: removedGlobalUnitIds,
        modified_global_unit_pairs: modifiedGlobalUnitPairs,
        unchanged_global_unit_ids: unchangedGlobalUnitIds,
      },
    };

    previousGlobalByStableId = currentGlobalByStableId;
    return state;
  };
};

export const normalizeDescription = (description: RunDescription): RunDescription => {
  if (description.schema_version !== "0.8.0") {
    throw new Error(`Unsupported provenance schema ${description.schema_version}; expected 0.8.0.`);
  }
  return descriptionWithDefaults(description);
};

const descriptionWithDefaults = (description: RunDescription): RunDescription => ({
  ...description,
  context_roles: description.context_roles ?? [],
  transform_vocab: description.transform_vocab ?? [],
  inference_fields_note: description.inference_fields_note ?? "",
  raw_trace_refs: description.raw_trace_refs ?? [],
  note: description.note ?? "",
});

export const normalizeOperation = (operation: ProvenanceOperation): ProvenanceOperation => {
  if (typeof operation.summary !== "string" || !operation.summary.trim()) {
    throw new Error(`Operation ${operation.operation_id} requires summary (schema 0.8.0).`);
  }
  const evidence = parseOperationInputEvidence(operation.operation_id, operation.input?.source_contents, operation.input?.input_occurrences);
  return {
    ...operation,
    input: {
      ...operation.input,
      summary: operation.input?.summary ?? "",
      raw_ref: operation.input?.raw_ref ?? "",
      input_units: (operation.input?.input_units ?? []).map((unit) => ({
        ...unit,
        kind: unit.kind || unit.input_role || "context_input",
      })),
      local_to_input: operation.input?.local_to_input ?? [],
      ...evidence,
    },
    output: {
      ...operation.output,
      summary: operation.output?.summary ?? "",
      raw_ref: operation.output?.raw_ref ?? "",
      created_unit_ids: operation.output?.created_unit_ids ?? [],
      invalidated_unit_ids: operation.output?.invalidated_unit_ids ?? [],
    },
    context_effects: operation.context_effects ?? [],
    diagnostic_flags: operation.diagnostic_flags ?? [],
  };
};

export const validateDataset = (dataset: ProvenanceDataset) => {
  const { description, operations, states } = dataset;
  if (description.operation_count !== operations.length) {
    throw new Error(
      `Schema mismatch: operation_count=${description.operation_count}, loaded=${operations.length}`,
    );
  }
  if (description.state_count !== states.length) {
    throw new Error(
      `Schema mismatch: state_count=${description.state_count}, loaded=${states.length}`,
    );
  }

  const agentIds = new Set(description.agents.map((agent) => agent.agent_id));
  const stateIds = new Set(states.map((state) => state.state_id));
  states.forEach((state) => {
    state.agents.forEach((agent) => {
      if (!agentIds.has(agent.agent_id)) {
        throw new Error(
          `Schema mismatch: ${state.state_id} references unknown agent ${agent.agent_id}`,
        );
      }
    });
  });
  operations.forEach((operation) => {
    if (
      !stateIds.has(operation.before_state_id) ||
      !stateIds.has(operation.after_state_id)
    ) {
      throw new Error(
        `Schema mismatch: ${operation.operation_id} references an unknown state`,
      );
    }
  });
};

/**
 * Normalize already-parsed provenance documents without relying on browser
 * globals.
 */
export const normalizeProvenanceDocuments = (
  documents: ProvenanceDatasetDocuments,
): ProvenanceDataset => {
  const legacy = isLegacyProvenanceVersion(documents.description.schema_version);
  if (legacy) documents = adaptLegacyProvenanceDocuments(documents);
  const normalizeState = createStateNormalizer();
  const dataset: ProvenanceDataset = {
    description: legacy ? descriptionWithDefaults(documents.description) : normalizeDescription(documents.description),
    operations: documents.operations.map(normalizeOperation),
    states: documents.states.map(normalizeState),
    actions: documents.actions,
  };
  validateDataset(dataset);
  return dataset;
};

export async function loadProvenanceDataset(
  source: ProvenanceDatasetSource,
  signal: AbortSignal,
): Promise<ProvenanceDataset> {
  const [description, operations, states, actions] = await Promise.all([
    fetchJson<RunDescription>(`${source.basePath}/run_description.json`, signal),
    fetchCollection<ProvenanceOperation>(
      `${source.basePath}/operations`,
      signal,
      (operation) => operation,
    ),
    fetchCollection<ContextState>(
      `${source.basePath}/context_states`,
      signal,
      (state) => state,
    ),
    fetchOptionalJson<ProvenanceActions>(
      `${source.basePath}/actions.provenance.json`,
      signal,
    ),
  ]);

  return normalizeProvenanceDocuments({
    description,
    operations,
    states,
    actions,
  });
}
