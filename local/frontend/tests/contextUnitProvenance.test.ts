import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  buildContextUnitProvenanceGraph,
  CONTEXT_UNIT_GLOBAL_OWNER,
  contextUnitActionHighlightTargetKey,
  contextUnitHighlightTargetKey,
  contextUnitOccurrenceKey,
  contextUnitRenderedTraceNodes,
  contextUnitOperationFallbackNodeKeys,
  resolveContextUnitHighlightKeys,
  traceContextUnitGlobalCoMemberProvenance,
  traceContextUnitGlobalCoMemberProvenanceFromKeys,
  traceContextUnitProvenance,
  traceContextUnitProvenanceFromKeys,
  updateContextUnitSelection,
  type ContextUnitProvenanceRowInput,
  type ContextUnitOperationMarker,
  type ContextUnitProvenanceGraph,
  type ContextUnitProvenanceTrace,
} from "../src/contextUnitProvenance";
import type {
  ContextRole,
  ContextState,
  LocalContextUnit,
  ProvenanceDataset,
  ProvenanceOperation,
} from "../src/provenanceTypes";

const roles: ContextRole[] = [
  "c_goal",
  "c_instr",
  "c_tools",
  "c_know",
  "c_artifact",
  "c_state",
  "c_mem",
];

const emptyState = (stateId: string, stateIndex: number): ContextState => ({
  state_id: stateId,
  state_index: stateIndex,
  after_operation_id: stateIndex === 0 ? null : `O${stateIndex - 1}`,
  before_operation_id: `O${stateIndex}`,
  agents: ["A0", "A1"].map((agentId) => ({
    agent_id: agentId,
    total_visible_units: 0,
    state_delta: {
      unchanged_unit_ids: [],
      modified_units: [],
      added_unit_ids: [],
      removed_unit_ids: [],
    },
    units: [],
  })),
  global: {
    units: [],
    role_baskets: Object.fromEntries(roles.map((role) => [role, []])) as Record<
      ContextRole,
      string[]
    >,
  },
  global_to_local: [],
  cross_agent_links: [],
  state_delta: {
    added_global_unit_ids: [],
    removed_global_unit_ids: [],
    modified_global_unit_pairs: [],
    unchanged_global_unit_ids: [],
  },
});

const emptyOperation = (operationIndex: number): ProvenanceOperation => ({
  operation_id: `O${operationIndex}`,
  summary: "Updates the recorded context.",
  operation_index: operationIndex,
  operation_type: "model_call",
  actor_agent_id: "A0",
  before_state_id: `S${operationIndex}`,
  after_state_id: `S${operationIndex + 1}`,
  input: {
    summary: "",
    raw_ref: "",
    input_units: [],
    local_to_input: [],
  },
  output: {
    summary: "",
    raw_ref: "",
    created_unit_ids: [],
    invalidated_unit_ids: [],
    derivations: [],
  },
  context_effects: [],
  diagnostic_flags: [],
});

const localUnit = (unitId: string): LocalContextUnit => ({
  unit_id: unitId,
  content: unitId,
  summary: unitId,
  role: "c_know",
  kind: "fact",
  origin: {
    source_type: "agent",
    source_agent_id: "A0",
    raw_ref: "fixture",
  },
});

const item = (stableId: string, x: number, unchanged = false) => ({
  stableId,
  role: "c_know" as const,
  x1: x,
  x2: x + 4,
  y: 12,
  centerY: 14,
  visualHeight: 4,
  verticalInset: 0,
  unchanged,
});

const globalCoMemberFixture = (includeSelectedStatePeer = true) => {
  const states = [0, 1, 2, 3].map((index) => emptyState(`S${index}`, index));
  const operations = [0, 1, 2].map(emptyOperation);

  states[0].agents[0].units = [localUnit("A0U0")];
  states[0].agents[0].state_delta.added_unit_ids = ["A0U0"];
  states[1].agents[0].units = [localUnit("A0U0"), localUnit("A0U1")];
  states[1].agents[0].state_delta.unchanged_unit_ids = ["A0U0"];
  states[1].agents[0].state_delta.modified_units = [{
    previous_unit_id: "A0U0",
    current_unit_id: "A0U1",
    description: "revised A0U0 to A0U1",
  }];
  states[2].agents[0].units = [
    localUnit("A0U0"),
    localUnit("A0U1"),
    localUnit("A0U2"),
  ];
  states[2].agents[0].state_delta.unchanged_unit_ids = ["A0U0", "A0U1"];
  states[2].agents[0].state_delta.modified_units = [{
    previous_unit_id: "A0U1",
    current_unit_id: "A0U2",
    description: "revised A0U1 to A0U2",
  }];
  states[3].agents[0].units = [
    localUnit("A0U0"),
    localUnit("A0U1"),
    localUnit("A0U2"),
  ];
  states[3].agents[0].state_delta.unchanged_unit_ids = [
    "A0U0",
    "A0U1",
    "A0U2",
  ];

  states[2].agents[1].units = [localUnit("A1U0")];
  states[2].agents[1].state_delta.added_unit_ids = ["A1U0"];
  states[3].agents[1].units = [
    localUnit("A1U0"),
    localUnit("A1U1"),
    localUnit("A1U2"),
  ];
  states[3].agents[1].state_delta.unchanged_unit_ids = ["A1U0"];
  states[3].agents[1].state_delta.added_unit_ids = ["A1U2"];
  states[3].agents[1].state_delta.modified_units = [{
    previous_unit_id: "A1U0",
    current_unit_id: "A1U1",
    description: "revised A1U0 to A1U1",
  }];

  operations[0].output.created_unit_ids = ["A0U1"];
  operations[1].output.created_unit_ids = ["A0U2", "A1U0"];
  states[2].cross_agent_links = [{
    link_id: "L-global-peer",
    operation_id: "O1",
    relation: "delivered_from",
    source_agent_id: "A0",
    source_unit_ids: ["A0U1"],
    target_agent_id: "A1",
    target_unit_id: "A1U0",
    description: "peer branch",
  }];
  operations[2].actor_agent_id = "A1";
  operations[2].output.created_unit_ids = ["A1U1", "A1U2"];

  const globalUnit = {
    global_unit_id: "G0",
    summary: "shared aggregate",
    role: "c_know" as const,
    member_unit_ids: [],
    member_agents: ["A0", "A1"],
    aggregation_relation: "semantic",
  };
  states[2].global.units = [globalUnit];
  states[2].state_delta.added_global_unit_ids = ["G0"];
  states[2].global_to_local = [
    {
      mapping_id: "S2M-selected",
      global_unit_id: "G0",
      target_agent_id: "A0",
      target_unit_id: "A0U2",
      mapping_type: "semantic",
    },
    ...(includeSelectedStatePeer ? [{
      mapping_id: "S2M-peer",
      global_unit_id: "G0",
      target_agent_id: "A1",
      target_unit_id: "A1U0",
      mapping_type: "semantic" as const,
    }] : []),
  ];
  states[3].global.units = [globalUnit];
  states[3].state_delta.unchanged_global_unit_ids = ["G0"];
  states[3].global_to_local = [
    ...states[2].global_to_local,
    {
      mapping_id: "S3M-future-peer",
      global_unit_id: "G0",
      target_agent_id: "A1",
      target_unit_id: "A1U2",
      mapping_type: "semantic",
    },
  ];

  const data: ProvenanceDataset = {
    description: {
      schema_version: "test",
      run_id: "global-co-member-run",
      scenario_id: "global-co-member-scenario",
      system_name: "system",
      operation_count: operations.length,
      state_count: states.length,
      agents: ["A0", "A1"].map((agentId) => ({
        agent_id: agentId,
        agent_type: "worker",
        parent_agent_id: null,
        description: agentId,
      })),
      context_roles: roles,
      transform_vocab: [],
      inference_fields_note: "",
      raw_trace_refs: [],
      note: "",
    },
    operations,
    states,
  };
  const positionedItem = (
    stableId: string,
    stateIndex: number,
    yOffset: number,
    unchanged = false,
  ) => {
    const value = item(stableId, stateIndex * 10, unchanged);
    return {
      ...value,
      y: value.y + yOffset,
      centerY: value.centerY + yOffset,
    };
  };
  const rows: ContextUnitProvenanceRowInput[] = [
    {
      agentId: "A0",
      isGlobal: false,
      rowY: 0,
      rowHeight: 20,
      cells: [
        { stateId: "S0", stateIndex: 0, stateX: 0, stateWidth: 10, items: [positionedItem("A0U0", 0, 0)] },
        { stateId: "S1", stateIndex: 1, stateX: 10, stateWidth: 10, items: [positionedItem("A0U1", 1, 0)] },
        { stateId: "S2", stateIndex: 2, stateX: 20, stateWidth: 10, items: [positionedItem("A0U2", 2, 0)] },
        { stateId: "S3", stateIndex: 3, stateX: 30, stateWidth: 10, items: [] },
      ],
    },
    {
      agentId: "A1",
      isGlobal: false,
      rowY: 20,
      rowHeight: 20,
      cells: [
        { stateId: "S0", stateIndex: 0, stateX: 0, stateWidth: 10, items: [] },
        { stateId: "S1", stateIndex: 1, stateX: 10, stateWidth: 10, items: [] },
        { stateId: "S2", stateIndex: 2, stateX: 20, stateWidth: 10, items: [positionedItem("A1U0", 2, 20)] },
        {
          stateId: "S3",
          stateIndex: 3,
          stateX: 30,
          stateWidth: 10,
          items: [
            positionedItem("A1U0", 3, 20, true),
            positionedItem("A1U1", 3, 20),
            positionedItem("A1U2", 3, 20),
          ],
        },
      ],
    },
    {
      agentId: CONTEXT_UNIT_GLOBAL_OWNER,
      isGlobal: true,
      rowY: 40,
      rowHeight: 20,
      cells: [
        { stateId: "S0", stateIndex: 0, stateX: 0, stateWidth: 10, items: [] },
        { stateId: "S1", stateIndex: 1, stateX: 10, stateWidth: 10, items: [] },
        { stateId: "S2", stateIndex: 2, stateX: 20, stateWidth: 10, items: [positionedItem("G0", 2, 40)] },
        { stateId: "S3", stateIndex: 3, stateX: 30, stateWidth: 10, items: [positionedItem("G0", 3, 40, true)] },
      ],
    },
  ];
  return { graph: buildContextUnitProvenanceGraph(data, rows) };
};

describe("context unit selection", () => {
  const first = { agentId: "A0", stateId: "S1", unitId: "A0U1" };
  const firstAlias = { agentId: "A0", stateId: "S1", unitId: "S1A0U1" };
  const second = { agentId: "A1", stateId: "S2", unitId: "A1U2" };

  test("replaces, switches, and clears a normal click selection", () => {
    assert.deepEqual(updateContextUnitSelection([], first), [first]);
    assert.deepEqual(updateContextUnitSelection([first], second), [second]);
    assert.deepEqual(updateContextUnitSelection([first], firstAlias), []);
    assert.deepEqual(updateContextUnitSelection([first, second], first), [first]);
    assert.deepEqual(updateContextUnitSelection([first], null), []);
  });

  test("toggles canonical occurrences in a modifier multi-selection", () => {
    assert.deepEqual(
      updateContextUnitSelection([first], second, "toggle"),
      [first, second],
    );
    assert.deepEqual(
      updateContextUnitSelection([first, firstAlias, second], firstAlias, "toggle"),
      [second],
    );
  });

  test("temporarily renders hover and falls back to every locked selection", () => {
    const hoveredKey = contextUnitOccurrenceKey("A2", "S3", "A2U3");
    assert.deepEqual(
      resolveContextUnitHighlightKeys([first, second], hoveredKey),
      [hoveredKey],
    );
    assert.deepEqual(
      resolveContextUnitHighlightKeys([first, second], null),
      [
        contextUnitHighlightTargetKey(first),
        contextUnitHighlightTargetKey(second),
      ],
    );
  });
});

describe("context unit provenance graph", () => {
  test("indexes both directions while keeping every edge between adjacent snapshots", () => {
    const states = [0, 1, 2, 4].map((index) => emptyState(`S${index}`, index));
    states[0].agents[0].state_delta.added_unit_ids = ["A0U0"];
    states[0].agents[0].units = [localUnit("A0U0")];
    states[1].agents[0].state_delta.added_unit_ids = ["A0U1"];
    states[1].agents[0].state_delta.unchanged_unit_ids = ["A0U0"];
    states[1].agents[0].units = [localUnit("A0U0"), localUnit("A0U1")];
    states[1].agents[1].state_delta.added_unit_ids = ["A1U0"];
    states[1].agents[1].units = [localUnit("A1U0")];
    states[1].cross_agent_links = [{
      link_id: "L0",
      operation_id: "O0",
      relation: "message",
      source_agent_id: "A0",
      source_unit_ids: ["A0U0"],
      target_agent_id: "A1",
      target_unit_id: "A1U0",
      description: "shared evidence",
    }];
    states[2].agents[0].state_delta.modified_units = [{ previous_unit_id: "A0U0", current_unit_id: "A0U2", description: "Updated context content." }];
    states[2].agents[0].units = [localUnit("A0U2")];
    const operations = [0, 1, 2, 3].map(emptyOperation);
    operations[0].output.derivations = [{
      unit_id: "A0U1",
      kind: "note",
      transform: "infer",
      source_unit_ids: ["A0U0"],
      role: "c_know",
    }];
    const data: ProvenanceDataset = {
      description: {
        schema_version: "test",
        run_id: "run",
        scenario_id: "scenario",
        system_name: "system",
        operation_count: operations.length,
        state_count: states.length,
        agents: ["A0", "A1"].map((agentId) => ({
          agent_id: agentId,
          agent_type: "worker",
          parent_agent_id: null,
          description: agentId,
        })),
        context_roles: roles,
        transform_vocab: [],
        inference_fields_note: "",
        raw_trace_refs: [],
        note: "",
      },
      operations,
      states,
    };
    const rows: ContextUnitProvenanceRowInput[] = [
      {
        agentId: "A0",
        isGlobal: false,
        rowY: 0,
        rowHeight: 20,
        cells: [
          { stateId: "S0", stateIndex: 0, stateX: 0, stateWidth: 10, items: [item("A0U0", 0)] },
          {
            stateId: "S1",
            stateIndex: 1,
            stateX: 10,
            stateWidth: 10,
            items: [item("A0U0", 10, true), item("A0U1", 10)],
          },
          { stateId: "S2", stateIndex: 2, stateX: 20, stateWidth: 10, items: [item("A0U2", 20)] },
          { stateId: "S4", stateIndex: 4, stateX: 40, stateWidth: 10, items: [item("A0U2", 40, true)] },
        ],
      },
      {
        agentId: "A1",
        isGlobal: false,
        rowY: 20,
        rowHeight: 20,
        cells: [
          { stateId: "S0", stateIndex: 0, stateX: 0, stateWidth: 10, items: [] },
          { stateId: "S1", stateIndex: 1, stateX: 10, stateWidth: 10, items: [item("A1U0", 10)] },
          { stateId: "S2", stateIndex: 2, stateX: 20, stateWidth: 10, items: [item("A1U0", 20, true)] },
          { stateId: "S4", stateIndex: 4, stateX: 40, stateWidth: 10, items: [item("A1U0", 40, true)] },
        ],
      },
    ];

    const graph = buildContextUnitProvenanceGraph(data, rows);
    graph.edgesById.forEach((edge) => {
      const source = graph.nodesByKey.get(edge.sourceKey)!;
      const target = graph.nodesByKey.get(edge.targetKey)!;
      assert.equal(target.stateIndex, source.stateIndex + 1);
    });
    assert.deepEqual(
      new Set(Array.from(graph.edgesById.values(), (edge) => edge.relation)),
      new Set(["continuity", "derivation", "modified", "cross_agent"]),
    );

    const start = contextUnitOccurrenceKey("A0", "S1", "A0U0");
    const trace = traceContextUnitProvenance(graph, start);
    const direct = traceContextUnitProvenanceFromKeys(graph, [start], false);
    assert.ok(!direct.nodeKeys.has(contextUnitOccurrenceKey("A1", "S1", "A1U0")),
      "direct trace excludes an ancestor's sibling delivery");
    assert.ok(trace.nodeKeys.has(contextUnitOccurrenceKey("A1", "S1", "A1U0")),
      "full trace retains the separately styled ancestor branch");
    assert.ok([...direct.edgeIds].every(id => trace.edgeIds.has(id)));
    assert.deepEqual(direct.identityNodeKeys, trace.identityNodeKeys);

    const identityBefore = contextUnitOccurrenceKey("A0", "S0", "A0U0");
    const modifiedDescendant = contextUnitOccurrenceKey("A0", "S2", "A0U2");
    assert.ok(trace.nodeKeys.has(identityBefore));
    assert.ok(trace.nodeKeys.has(modifiedDescendant));
    assert.deepEqual(trace.identityNodeKeys, new Set([identityBefore, start]));
    assert.ok(!trace.identityNodeKeys.has(modifiedDescendant));
    assert.equal(
      trace.lifespanSpans.find((span) => span.identity === "self")?.x1,
      0,
    );
    assert.equal(
      trace.lifespanSpans.find((span) => span.identity === "self")?.x2,
      14,
    );
    assert.equal(
      trace.lifespanSpans.find((span) => span.identity === "self")
        ?.occurrenceCount,
      2,
    );
    assert.deepEqual(
      trace.lifespanSpans.find((span) => span.identity === "self")?.points,
      [
        { nodeKey: identityBefore, x: 2, x1: 0, x2: 4, y: 14 },
        { nodeKey: start, x: 12, x1: 10, x2: 14, y: 14 },
      ],
    );
    assert.deepEqual(
      new Set(
        trace.lifespanSpans
          .filter((span) => span.identity === "related")
          .map((span) => [span.x1, span.x2].join(":")),
      ),
      new Set(["10:14", "20:24", "10:24"]),
    );
    const identityEdges = Array.from(trace.identityEdgeIds, (edgeId) =>
      graph.edgesById.get(edgeId)
    );
    assert.equal(identityEdges.length, 1);
    assert.equal(identityEdges[0]?.relation, "continuity");
    assert.equal(identityEdges[0]?.sourceKey, identityBefore);
    assert.equal(identityEdges[0]?.targetKey, start);
    // Default unit provenance includes 1-hop derivation edges (`A0U1`), alongside
    // delivery and modification branches from the shared S0 ancestor.
    assert.ok(trace.nodeKeys.has(contextUnitOccurrenceKey("A0", "S1", "A0U1")));
    assert.ok(trace.nodeKeys.has(contextUnitOccurrenceKey("A1", "S1", "A1U0")));
    assert.ok(trace.nodeKeys.has(contextUnitOccurrenceKey("A1", "S2", "A1U0")));
    assert.ok(!trace.nodeKeys.has(contextUnitOccurrenceKey("A0", "S4", "A0U2")));
    assert.ok(!trace.nodeKeys.has(contextUnitOccurrenceKey("A1", "S4", "A1U0")));
    assert.ok(trace.lifespanSpans.length > 0);
    assert.ok(trace.operationMarkers.some(
      (marker) =>
        marker.operationId === "O1" &&
        marker.isIdentityBoundary &&
        marker.identityBoundaryRelations.includes("modified"),
    ));
    assert.deepEqual(graph.operationCellById?.get("O1"), {
      operationId: "O1",
      agentId: "A0",
      x: 10,
      y: 0,
      width: 10,
      height: 20,
    });
    assert.ok(trace.usageOperationIds.size === 0);

    // Default 1-hop derivation tracing from `A0U1` connects back to its direct
    // derivation source `A0U0`; disabling derivations (`includeDerivations = false`)
    // isolates `A0U1` to its `O0` creation origin.
    const derivedUnitKey = contextUnitOccurrenceKey("A0", "S1", "A0U1");
    const derivedUnitDefaultTrace = traceContextUnitProvenance(graph, derivedUnitKey);
    assert.ok(derivedUnitDefaultTrace.nodeKeys.has(identityBefore));
    assert.ok(Array.from(derivedUnitDefaultTrace.edgeIds).some(
      (edgeId) => graph.edgesById.get(edgeId)?.relation === "derivation",
    ));
    const derivedUnitRecordedOnly = traceContextUnitProvenance(
      graph,
      derivedUnitKey,
      false,
    );
    assert.deepEqual(derivedUnitRecordedOnly.nodeKeys, new Set([derivedUnitKey]));
    assert.equal(derivedUnitRecordedOnly.edgeIds.size, 0);
    const derivedOriginMarker = derivedUnitRecordedOnly.operationMarkers.find(
      (marker) => marker.operationId === "O0",
    );
    assert.ok(derivedOriginMarker?.isIdentityBoundary);
    assert.equal(derivedOriginMarker?.relation, "created_by");
    assert.deepEqual(derivedOriginMarker?.identityBoundaryRelations, ["created_by"]);

    const branchedRecordedOnly = traceContextUnitProvenance(
      graph,
      contextUnitOccurrenceKey("A0", "S0", "A0U0"),
      false,
    );
    assert.ok(!branchedRecordedOnly.nodeKeys.has(derivedUnitKey));
    const derivedContinuity = Array.from(branchedRecordedOnly.edgeIds).find((edgeId) => {
      const edge = graph.edgesById.get(edgeId);
      return edge?.relation === "continuity" &&
        edge.sourceKey === contextUnitOccurrenceKey("A1", "S1", "A1U0");
    });
    assert.ok(derivedContinuity);
    assert.ok(!branchedRecordedOnly.identityEdgeIds.has(derivedContinuity));
    const operationZeroBoundary = branchedRecordedOnly.operationMarkers.find(
      (marker) => marker.operationId === "O0",
    );
    assert.ok(operationZeroBoundary?.isIdentityBoundary);
    assert.deepEqual(
      new Set(operationZeroBoundary?.identityBoundaryRelations),
      new Set(["cross_agent"]),
    );
    assert.deepEqual(
      new Set(operationZeroBoundary?.relations),
      new Set(["cross_agent"]),
    );

    const traceWithDefaultDerivations = traceContextUnitProvenance(
      graph,
      contextUnitOccurrenceKey("A0", "S0", "A0U0"),
    );
    assert.ok(traceWithDefaultDerivations.nodeKeys.has(derivedUnitKey));
    const operationZeroWithDerivations = traceWithDefaultDerivations.operationMarkers.find(
      (marker) => marker.operationId === "O0",
    );
    assert.deepEqual(
      new Set(operationZeroWithDerivations?.identityBoundaryRelations),
      new Set(["derivation", "cross_agent"]),
    );

    const filteredGraph = buildContextUnitProvenanceGraph(data, [{
      agentId: "A0",
      isGlobal: false,
      cells: [{
        stateId: "S0",
        stateIndex: 0,
        stateX: 0,
        stateWidth: 10,
        items: [item("A0U0", 0)],
      }],
    }]);
    const filteredTrace = traceContextUnitProvenance(
      filteredGraph,
      contextUnitOccurrenceKey("A0", "S0", "A0U0"),
    );
    assert.ok(filteredTrace.hiddenAgentIds.has("A1"));
    assert.ok(filteredTrace.hiddenRoles.has("c_know"));
    assert.ok(filteredTrace.outsideAfterCount > 0);
    assert.deepEqual(
      new Set(
        filteredTrace.operationMarkers.find(
          (marker) => marker.operationId === "O0",
        )?.truncatedNodeKeys,
      ),
      new Set([contextUnitOccurrenceKey("A0", "S0", "A0U0")]),
    );
    assert.equal(
      contextUnitActionHighlightTargetKey(graph, {
        agentId: "A1",
        unitId: "A1U0",
        startStateIndex: 0,
        endStateIndex: 2,
      }),
      contextUnitOccurrenceKey("A1", "S2", "A1U0"),
    );
  });

  test("normalizes controlled diagnosis targets to occurrence keys", () => {
    assert.equal(
      contextUnitHighlightTargetKey({
        agentId: "A0",
        stateId: "S8",
        unitId: "S8A0U3",
      }),
      contextUnitOccurrenceKey("A0", "S8", "A0U3"),
    );
  });

  test("only anchors operation branches without a projected unit edge", () => {
    const actorBefore = contextUnitOccurrenceKey("A0", "S0", "A0U0");
    const actorAfter = contextUnitOccurrenceKey("A0", "S1", "A0U1");
    const detachedNear = contextUnitOccurrenceKey("GLOBAL", "S0", "G0");
    const detachedFar = contextUnitOccurrenceKey("GLOBAL", "S1", "G1");
    const secondNear = contextUnitOccurrenceKey("A1", "S0", "A1U0");
    const secondFar = contextUnitOccurrenceKey("A2", "S1", "A2U0");
    const independentCreated = contextUnitOccurrenceKey("A3", "S1", "A3U0");
    const independentCarried = contextUnitOccurrenceKey("A3", "S2", "A3U0");
    const unrelatedBefore = contextUnitOccurrenceKey("A4", "S0", "A4U0");
    const unrelatedAfter = contextUnitOccurrenceKey("A4", "S1", "A4U0");
    const occurrence = (
      key: string,
      agentId: string,
      centerX: number,
      centerY: number,
    ) => ({
      ...item(key.split("\u001f").at(-1)!, centerX - 2),
      key,
      agentId,
      stateId: key.split("\u001f")[1],
      stateIndex: key.includes("\u001fS0\u001f") ? 0 : 1,
      centerY,
      y: centerY - 2,
    });
    const graph = {
      nodesByKey: new Map([
        [actorBefore, occurrence(actorBefore, "A0", 2, 10)],
        [actorAfter, occurrence(actorAfter, "A0", 12, 10)],
        [detachedNear, occurrence(detachedNear, "GLOBAL", 4, 45)],
        [detachedFar, occurrence(detachedFar, "GLOBAL", 18, 60)],
        [secondNear, occurrence(secondNear, "A1", 6, 35)],
        [secondFar, occurrence(secondFar, "A2", 20, 70)],
        [unrelatedBefore, occurrence(unrelatedBefore, "A4", 4, 110)],
        [unrelatedAfter, occurrence(unrelatedAfter, "A4", 14, 110)],
        [
          independentCreated,
          occurrence(independentCreated, "A3", 12, 90),
        ],
        [
          independentCarried,
          occurrence(independentCarried, "A3", 22, 90),
        ],
      ]),
      edgesById: new Map([
        [
          "same-row",
          {
            id: "same-row",
            sourceKey: actorBefore,
            targetKey: actorAfter,
            relation: "modified",
            operationId: "O0",
          },
        ],
        [
          "detached-one",
          {
            id: "detached-one",
            sourceKey: detachedNear,
            targetKey: detachedFar,
            relation: "modified",
            operationId: "O0",
          },
        ],
        [
          "detached-two",
          {
            id: "detached-two",
            sourceKey: secondNear,
            targetKey: secondFar,
            relation: "cross_agent",
            operationId: "O0",
          },
        ],
        [
          "unrelated-continuity",
          {
            id: "unrelated-continuity",
            sourceKey: unrelatedBefore,
            targetKey: unrelatedAfter,
            relation: "continuity",
            operationId: "O0",
          },
        ],
        [
          "created-continuity",
          {
            id: "created-continuity",
            sourceKey: independentCreated,
            targetKey: independentCarried,
            relation: "continuity",
            operationId: "O1",
          },
        ],
      ]),
      operationCellById: new Map([["O0", {
        operationId: "O0",
        agentId: "A0",
        x: 0,
        y: 0,
        width: 10,
        height: 20,
      }]]),
    } as unknown as ContextUnitProvenanceGraph;
    const trace = {
      edgeIds: new Set([
        "same-row",
        "detached-one",
        "detached-two",
        "unrelated-continuity",
        "created-continuity",
      ]),
    } as unknown as ContextUnitProvenanceTrace;
    const marker = {
      operationId: "O0",
      adjacentNodeKeys: [
        actorBefore,
        actorAfter,
        detachedNear,
        detachedFar,
        secondNear,
        secondFar,
        independentCreated,
      ],
      truncatedNodeKeys: [],
    } as unknown as ContextUnitOperationMarker;

    assert.deepEqual(
      contextUnitOperationFallbackNodeKeys(graph, trace, marker),
      [independentCreated],
    );
  });

  test("treats a same-ID modification as a new identity lifespan", () => {
    const states = [emptyState("S0", 0), emptyState("S1", 1)];
    states[0].agents[0].state_delta.added_unit_ids = ["A0U6"];
    states[0].agents[0].units = [localUnit("A0U6")];
    states[1].agents[0].state_delta.modified_units = [{ previous_unit_id: "A0U6", current_unit_id: "A0U6", description: "Updated context content." }];
    states[1].agents[0].units = [localUnit("A0U6")];
    const operations = [emptyOperation(0)];
    const data: ProvenanceDataset = {
      description: {
        schema_version: "test",
        run_id: "same-id-run",
        scenario_id: "same-id-scenario",
        system_name: "system",
        operation_count: operations.length,
        state_count: states.length,
        agents: ["A0", "A1"].map((agentId) => ({
          agent_id: agentId,
          agent_type: "worker",
          parent_agent_id: null,
          description: agentId,
        })),
        context_roles: roles,
        transform_vocab: [],
        inference_fields_note: "",
        raw_trace_refs: [],
        note: "",
      },
      operations,
      states,
    };
    const beforeKey = contextUnitOccurrenceKey("A0", "S0", "A0U6");
    const afterKey = contextUnitOccurrenceKey("A0", "S1", "A0U6");
    const graph = buildContextUnitProvenanceGraph(data, [{
      agentId: "A0",
      isGlobal: false,
      rowY: 0,
      rowHeight: 20,
      cells: [
        { stateId: "S0", stateIndex: 0, stateX: 0, stateWidth: 10, items: [item("A0U6", 0)] },
        { stateId: "S1", stateIndex: 1, stateX: 10, stateWidth: 10, items: [item("A0U6", 10)] },
      ],
    }]);
    const trace = traceContextUnitProvenance(graph, afterKey);

    assert.ok(trace.nodeKeys.has(beforeKey));
    assert.deepEqual(trace.identityNodeKeys, new Set([afterKey]));
    assert.equal(
      trace.lifespanSpans.find((span) => span.x1 === 10)?.identity,
      "self",
    );
    assert.equal(
      trace.lifespanSpans.find((span) => span.x1 === 0)?.identity,
      "related",
    );
    assert.ok(trace.operationMarkers.some(
      (marker) =>
        marker.operationId === "O0" &&
        marker.isIdentityBoundary &&
        marker.identityBoundaryRelations.includes("modified"),
    ));
  });

  test("projects multiple selected roots in one de-duplicated trace", () => {
    const { graph } = globalCoMemberFixture();
    const firstKey = contextUnitOccurrenceKey("A0", "S2", "A0U2");
    const secondKey = contextUnitOccurrenceKey("A1", "S2", "A1U0");

    assert.deepEqual(
      traceContextUnitProvenanceFromKeys(graph, [firstKey]),
      traceContextUnitProvenance(graph, firstKey),
    );
    assert.deepEqual(
      traceContextUnitProvenanceFromKeys(graph, [firstKey, firstKey]),
      traceContextUnitProvenance(graph, firstKey),
    );
    const trace = traceContextUnitProvenanceFromKeys(
      graph,
      [firstKey, secondKey, firstKey],
    );
    assert.ok(trace.identityNodeKeys.has(firstKey));
    assert.ok(trace.identityNodeKeys.has(secondKey));
    assert.equal(
      new Set(trace.lifespanSpans.map((span) => span.lifespanId)).size,
      trace.lifespanSpans.length,
    );
    assert.equal(
      new Set(trace.operationMarkers.map((marker) => marker.operationId)).size,
      trace.operationMarkers.length,
    );
  });

  test("keeps one lifespan when two selected occurrences share an identity", () => {
    const { graph } = globalCoMemberFixture();
    const firstKey = contextUnitOccurrenceKey(
      CONTEXT_UNIT_GLOBAL_OWNER,
      "S2",
      "G0",
    );
    const secondKey = contextUnitOccurrenceKey(
      CONTEXT_UNIT_GLOBAL_OWNER,
      "S3",
      "G0",
    );
    const trace = traceContextUnitProvenanceFromKeys(
      graph,
      [firstKey, secondKey],
    );

    assert.ok(trace.identityNodeKeys.has(firstKey));
    assert.ok(trace.identityNodeKeys.has(secondKey));
    assert.equal(
      trace.lifespanSpans.filter((span) => span.identity === "self").length,
      1,
    );
  });

  test("does not turn another selected local root into a Global co-member", () => {
    const { graph } = globalCoMemberFixture();
    const firstKey = contextUnitOccurrenceKey("A0", "S2", "A0U2");
    const secondKey = contextUnitOccurrenceKey("A1", "S2", "A1U0");
    const sharedGlobalKey = contextUnitOccurrenceKey(
      CONTEXT_UNIT_GLOBAL_OWNER,
      "S2",
      "G0",
    );
    const trace = traceContextUnitGlobalCoMemberProvenanceFromKeys(
      graph,
      [firstKey, secondKey],
    );

    assert.ok(!trace.coMemberStartNodeKeys.has(firstKey));
    assert.ok(!trace.coMemberStartNodeKeys.has(secondKey));
    assert.deepEqual(trace.sharedGlobalNodeKeys, new Set([sharedGlobalKey]));
  });

  test("traces exact-state Global co-members with complete shared lineage", () => {
    const { graph } = globalCoMemberFixture();
    const selectedKey = contextUnitOccurrenceKey("A0", "S2", "A0U2");
    const peerKey = contextUnitOccurrenceKey("A1", "S2", "A1U0");
    const peerChildKey = contextUnitOccurrenceKey("A1", "S3", "A1U1");
    const futurePeerKey = contextUnitOccurrenceKey("A1", "S3", "A1U2");
    const sharedGlobalKey = contextUnitOccurrenceKey(
      CONTEXT_UNIT_GLOBAL_OWNER,
      "S2",
      "G0",
    );
    const nextSharedGlobalKey = contextUnitOccurrenceKey(
      CONTEXT_UNIT_GLOBAL_OWNER,
      "S3",
      "G0",
    );
    const primaryTrace = traceContextUnitProvenance(graph, selectedKey);
    const rawPeerTrace = traceContextUnitProvenance(graph, peerKey);
    const coMemberTrace = traceContextUnitGlobalCoMemberProvenance(
      graph,
      selectedKey,
    );

    assert.deepEqual(coMemberTrace.coMemberStartNodeKeys, new Set([peerKey]));
    assert.deepEqual(
      coMemberTrace.sharedGlobalNodeKeys,
      new Set([sharedGlobalKey]),
    );
    assert.ok(coMemberTrace.nodeKeys.has(peerKey));
    assert.ok(coMemberTrace.nodeKeys.has(peerChildKey));
    assert.ok(
      coMemberTrace.nodeKeys.has(sharedGlobalKey),
      "the exact corresponding Global occurrence is highlighted",
    );
    assert.ok(
      coMemberTrace.nodeKeys.has(nextSharedGlobalKey),
      "the corresponding Global unit follows its own temporal lineage",
    );
    assert.ok(
      coMemberTrace.lifespanSpans.some((span) =>
        span.identity === "self" &&
        span.points.some((point) => point.nodeKey === sharedGlobalKey) &&
        span.points.some((point) => point.nodeKey === nextSharedGlobalKey)
      ),
      "the Global continuity link is projected into the highlight layer",
    );
    assert.ok(Array.from(coMemberTrace.edgeIds).every((edgeId) => {
      const edge = graph.edgesById.get(edgeId);
      if (!edge) return true;
      const source = graph.nodesByKey.get(edge.sourceKey);
      const target = graph.nodesByKey.get(edge.targetKey);
      return (source?.agentId === CONTEXT_UNIT_GLOBAL_OWNER) ===
        (target?.agentId === CONTEXT_UNIT_GLOBAL_OWNER);
    }), "Global membership does not become a Global-to-local lineage edge");
    assert.ok(!coMemberTrace.coMemberStartNodeKeys.has(futurePeerKey));
    assert.ok(!coMemberTrace.nodeKeys.has(futurePeerKey));

    const peerUniqueEdgeId = Array.from(rawPeerTrace.edgeIds).find((edgeId) => {
      const edge = graph.edgesById.get(edgeId);
      return edge?.targetKey === peerChildKey;
    });
    assert.ok(peerUniqueEdgeId, "the peer fixture has a descendant");
    assert.ok(coMemberTrace.edgeIds.has(peerUniqueEdgeId));
    assert.ok(primaryTrace.edgeIds.has(peerUniqueEdgeId), "ancestor downstream expansion includes the sibling branch");

    const upstreamSourceKey = contextUnitOccurrenceKey("A0", "S1", "A0U1");
    const upstreamAncestorKey = contextUnitOccurrenceKey("A0", "S0", "A0U0");
    assert.ok(
      coMemberTrace.nodeKeys.has(upstreamSourceKey),
      "a blue co-member trace reaches its source in another agent",
    );
    assert.ok(
      coMemberTrace.nodeKeys.has(upstreamAncestorKey),
      "the blue trace continues through the source agent's upstream lineage",
    );
    assert.ok(Array.from(coMemberTrace.edgeIds).some((edgeId) => {
      const edge = graph.edgesById.get(edgeId);
      return edge?.relation === "cross_agent" &&
        edge.sourceKey === upstreamSourceKey && edge.targetKey === peerKey;
    }), "the cross-agent blue branch remains connected");

    const operationTwoMarker = coMemberTrace.operationMarkers.find(
      (marker) => marker.operationId === "O2",
    );
    assert.ok(operationTwoMarker);
    const independentCreatedKey = contextUnitOccurrenceKey(
      "A1",
      "S3",
      "A1U2",
    );
    assert.deepEqual(
      contextUnitOperationFallbackNodeKeys(
        graph,
        coMemberTrace,
        {
          ...operationTwoMarker,
          adjacentNodeKeys: [
            ...operationTwoMarker.adjacentNodeKeys,
            independentCreatedKey,
          ],
        },
      ),
      [independentCreatedKey],
      "a projected O2 derivation must not suppress O2's independent created unit",
    );

    const rawSharedEdgeIds = new Set(
      Array.from(rawPeerTrace.edgeIds).filter((edgeId) =>
        primaryTrace.edgeIds.has(edgeId)
      ),
    );
    assert.ok(rawSharedEdgeIds.size > 0, "the fixture exercises edge overlap");
    rawSharedEdgeIds.forEach((edgeId) => {
      assert.ok(
        coMemberTrace.edgeIds.has(edgeId),
        "the secondary semantic trace keeps edges shared with the primary trace",
      );
    });

    const primaryLifespanIds = new Set(
      primaryTrace.lifespanSpans.map((span) => span.lifespanId),
    );
    const rawSharedLifespanIds = new Set(
      rawPeerTrace.lifespanSpans
        .map((span) => span.lifespanId)
        .filter((lifespanId) => primaryLifespanIds.has(lifespanId)),
    );
    assert.ok(
      rawSharedLifespanIds.size > 0,
      "the fixture exercises lifespan overlap",
    );
    assert.deepEqual(
      new Set(
        coMemberTrace.lifespanSpans
          .map((span) => span.lifespanId)
          .filter((lifespanId) => primaryLifespanIds.has(lifespanId)),
      ),
      rawSharedLifespanIds,
      "the secondary semantic trace keeps lifespans shared with the primary trace",
    );
    assert.ok(
      coMemberTrace.lifespanSpans.some((span) =>
        span.points.some((point) => point.nodeKey === peerKey)
      ),
      "the peer's non-overlapping lifespan remains visible",
    );
  });

  test("highlights a corresponding Global lineage without a local peer", () => {
    const { graph } = globalCoMemberFixture(false);
    const selectedKey = contextUnitOccurrenceKey("A0", "S2", "A0U2");
    const sharedGlobalKey = contextUnitOccurrenceKey(
      CONTEXT_UNIT_GLOBAL_OWNER,
      "S2",
      "G0",
    );
    const nextSharedGlobalKey = contextUnitOccurrenceKey(
      CONTEXT_UNIT_GLOBAL_OWNER,
      "S3",
      "G0",
    );
    const trace = traceContextUnitGlobalCoMemberProvenance(graph, selectedKey);

    assert.equal(trace.coMemberStartNodeKeys.size, 0);
    assert.deepEqual(trace.sharedGlobalNodeKeys, new Set([sharedGlobalKey]));
    assert.ok(trace.nodeKeys.has(sharedGlobalKey));
    assert.ok(trace.nodeKeys.has(nextSharedGlobalKey));
    assert.ok(trace.lifespanSpans.some((span) =>
      span.identity === "self" &&
      span.points.some((point) => point.nodeKey === sharedGlobalKey) &&
      span.points.some((point) => point.nodeKey === nextSharedGlobalKey)
    ));
  });

  test("does not infer co-members from later states", () => {
    const { graph } = globalCoMemberFixture();
    const beforeMembershipKey = contextUnitOccurrenceKey("A0", "S1", "A0U1");
    const beforeMembershipPrimary = traceContextUnitProvenance(
      graph,
      beforeMembershipKey,
    );
    // A descendant joins G0 in S2, but membership lookup must remain anchored
    // to the exact hovered occurrence in S1.
    assert.ok(
      beforeMembershipPrimary.nodeKeys.has(
        contextUnitOccurrenceKey("A0", "S2", "A0U2"),
      ),
    );
    const beforeMembershipTrace = traceContextUnitGlobalCoMemberProvenance(
      graph,
      beforeMembershipKey,
    );
    assert.equal(beforeMembershipTrace.coMemberStartNodeKeys.size, 0);
    assert.equal(beforeMembershipTrace.sharedGlobalNodeKeys.size, 0);
    assert.equal(beforeMembershipTrace.nodeKeys.size, 0);
    assert.equal(beforeMembershipTrace.edgeIds.size, 0);
    assert.equal(beforeMembershipTrace.lifespanSpans.length, 0);
  });

  test("traces a selected Global's exact-state members in the secondary layer", () => {
    const { graph } = globalCoMemberFixture();
    const globalKey = contextUnitOccurrenceKey(
      CONTEXT_UNIT_GLOBAL_OWNER,
      "S2",
      "G0",
    );
    const globalCoMembers = traceContextUnitGlobalCoMemberProvenance(
      graph,
      globalKey,
    );
    const firstMember = contextUnitOccurrenceKey("A0", "S2", "A0U2");
    const secondMember = contextUnitOccurrenceKey("A1", "S2", "A1U0");
    assert.deepEqual(globalCoMembers.coMemberStartNodeKeys,
      new Set([firstMember, secondMember]));
    assert.deepEqual(globalCoMembers.sharedGlobalNodeKeys, new Set([globalKey]));
    for (const key of [
      firstMember,
      secondMember,
      contextUnitOccurrenceKey("A0", "S0", "A0U0"),
      contextUnitOccurrenceKey("A0", "S1", "A0U1"),
      contextUnitOccurrenceKey("A1", "S3", "A1U1"),
    ]) assert.ok(globalCoMembers.nodeKeys.has(key), `member lineage includes ${key}`);
    assert.ok(!globalCoMembers.nodeKeys.has(
      contextUnitOccurrenceKey("A1", "S3", "A1U2"),
    ), "a membership added in a later snapshot is not selected");
    assert.ok(Array.from(globalCoMembers.edgeIds).some((edgeId) =>
      graph.edgesById.get(edgeId)?.relation === "cross_agent"
    ), "members retain their cross-agent provenance");
    const primary = traceContextUnitProvenance(graph, globalKey);
    assert.ok([...primary.nodeKeys].every((key) =>
      graph.nodesByKey.get(key)?.agentId === CONTEXT_UNIT_GLOBAL_OWNER
    ), "Global primary lineage remains separate from member provenance");

    const mixedSelection = traceContextUnitGlobalCoMemberProvenanceFromKeys(
      graph, [globalKey, firstMember],
    );
    assert.deepEqual(mixedSelection.coMemberStartNodeKeys, new Set([secondMember]),
      "an explicitly selected local member remains a primary root");
  });

  test("keeps hover traces inside either the Global or local pool layer", () => {
    const globalKey = contextUnitOccurrenceKey(
      CONTEXT_UNIT_GLOBAL_OWNER,
      "S0",
      "G0",
    );
    const nextGlobalKey = contextUnitOccurrenceKey(
      CONTEXT_UNIT_GLOBAL_OWNER,
      "S1",
      "G0",
    );
    const localKey = contextUnitOccurrenceKey("A0", "S1", "A0U0");
    const peerLocalKey = contextUnitOccurrenceKey("A1", "S2", "A1U0");
    const occurrence = (
      key: string,
      agentId: string,
      stateId: string,
      stateIndex: number,
      stableId: string,
    ) => ({
      ...item(stableId, stateIndex * 10),
      key,
      agentId,
      stateId,
      stateIndex,
    });
    const nodesByKey = new Map([
      [globalKey, occurrence(globalKey, CONTEXT_UNIT_GLOBAL_OWNER, "S0", 0, "G0")],
      [nextGlobalKey, occurrence(nextGlobalKey, CONTEXT_UNIT_GLOBAL_OWNER, "S1", 1, "G0")],
      [localKey, occurrence(localKey, "A0", "S1", 1, "A0U0")],
      [peerLocalKey, occurrence(peerLocalKey, "A1", "S2", 2, "A1U0")],
    ]);
    const globalContinuity = {
      id: "global-continuity",
      sourceKey: globalKey,
      targetKey: nextGlobalKey,
      relation: "continuity" as const,
    };
    const projection = {
      id: "global-projection",
      sourceKey: globalKey,
      targetKey: localKey,
      relation: "global_projection" as const,
    };
    const crossAgent = {
      id: "cross-agent",
      sourceKey: localKey,
      targetKey: peerLocalKey,
      relation: "cross_agent" as const,
    };
    const graph = {
      nodesByKey,
      occurrencesByOwnerAndStableId: new Map(),
      edgesById: new Map([
        [globalContinuity.id, globalContinuity],
        [projection.id, projection],
        [crossAgent.id, crossAgent],
      ]),
      forwardByNode: new Map([
        [globalKey, [globalContinuity, projection]],
        [localKey, [crossAgent]],
      ]),
      backwardByNode: new Map([
        [nextGlobalKey, [globalContinuity]],
        [localKey, [projection]],
        [peerLocalKey, [crossAgent]],
      ]),
    };

    const globalTrace = traceContextUnitProvenance(graph, globalKey);
    assert.deepEqual(globalTrace.nodeKeys, new Set([globalKey, nextGlobalKey]));
    assert.deepEqual(globalTrace.edgeIds, new Set([globalContinuity.id]));

    const localTrace = traceContextUnitProvenance(graph, localKey);
    assert.deepEqual(localTrace.nodeKeys, new Set([localKey, peerLocalKey]));
    assert.deepEqual(localTrace.edgeIds, new Set([crossAgent.id]));
  });
});

test("outlines terminal snapshot units carried by highlighted lifespans without changing trace roots", () => {
  const nodeKeys = new Set(["source"]);
  const identityNodeKeys = new Set(["source"]);
  const span = (identity: "self" | "related", terminal: string) => ({
    lifespanId: terminal, identity, x1: 0, x2: 100, y: 10, height: 8,
    occurrenceCount: 2,
    points: ["source", terminal].map((nodeKey, index) => ({
      nodeKey, x: index * 100, x1: index * 100, x2: index * 100 + 8, y: 10,
    })),
  });
  const rendered = contextUnitRenderedTraceNodes({
    nodeKeys, identityNodeKeys,
    lifespanSpans: [span("self", "terminal-self"), span("related", "terminal-related")],
  });
  assert.deepEqual(rendered.nodeKeys, new Set(["source", "terminal-self", "terminal-related"]));
  assert.deepEqual(rendered.identityNodeKeys, new Set(["source", "terminal-self"]));
  assert.deepEqual(nodeKeys, new Set(["source"]));
  assert.deepEqual(identityNodeKeys, new Set(["source"]));
});


test("does not infer operation-frame links from spatially nearby projected nodes", () => {
  const near = { key: "near", x1: 12, x2: 16, centerY: 8 };
  const far = { key: "far", x1: 80, x2: 84, centerY: 8 };
  const graph = {
    nodesByKey: new Map([["near", near], ["far", far]]),
    edgesById: new Map([["edge", { operationId: "O1", relation: "modified", sourceKey: "near", targetKey: "far" }]]),
    operationCellById: new Map([["O1", { x: 0, y: 0, width: 10, height: 20 }]]),
  } as unknown as ContextUnitProvenanceGraph;
  const trace = { edgeIds: new Set(["edge"]) } as ContextUnitProvenanceTrace;
  const marker = { operationId: "O1", adjacentNodeKeys: ["near", "far"], truncatedNodeKeys: [] } as unknown as ContextUnitOperationMarker;
  assert.deepEqual(contextUnitOperationFallbackNodeKeys(graph, trace, marker), []);
  assert.deepEqual(contextUnitOperationFallbackNodeKeys(graph, trace, {
    ...marker, truncatedNodeKeys: ["independent"],
  }), ["independent"], "existing fallback links must not get an extra projected link");
});


test("external and message operations connect only recorded result versions in the trace", () => {
  const graph = {
    operationResultTargetKeys: new Map([["O122", ["new", "modified", "filtered"]]]),
  } as unknown as ContextUnitProvenanceGraph;
  const trace = { nodeKeys: new Set(["new", "modified", "old", "unchanged"]),
    identityNodeKeys: new Set(), lifespanSpans: [],
  } as unknown as ContextUnitProvenanceTrace;
  const marker = { operationId: "O122" } as ContextUnitOperationMarker;
  assert.deepEqual(contextUnitOperationFallbackNodeKeys(graph, trace, marker), ["new", "modified"]);
});
