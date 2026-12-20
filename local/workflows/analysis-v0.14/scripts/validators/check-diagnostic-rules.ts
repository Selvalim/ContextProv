#!/usr/bin/env bun

import { access, readFile } from "node:fs/promises";
import {
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import { pathToFileURL } from "node:url";

import { checkCatalogPromptAuthority } from "./prompt-authority";
import { checkContextUnitAuthority } from "./context-unit-authority";

type JsonObject = Record<string, unknown>;

type Options = {
  input?: string;
  repo?: string;
  dataDir?: string;
  catalogManifest?: string;
  diagnosisManifest?: string;
  help: boolean;
};

const AGENT_ID = /^A\d+$/;

const usage = `Usage:
  bun check-diagnostic-rules.ts --input <diagnostic_rules.json> [options]

Options:
  --input <path>              Canonical top-level DiagnosticRule array.
  --repo <path>               ContextDiagnoser root. Auto-detected by default.
  --data-dir <path>           Directory containing run_description.json,
                              operations.json, and context_states.json.
  --catalog-manifest <path>   Optional source-aware dataset manifest. Requires
                              --data-dir and verifies its guide fingerprint/path
                              plus captured-run prompt authority.
  --diagnosis-manifest <path> Optional diagnosis sidecar manifest. Requires
                              --data-dir and --catalog-manifest.
  --help                      Show this help.

Exit codes: 0 valid, 1 invalid rule output, 2 usage or setup error.`;

class CliError extends Error {}

const parseArgs = (args: readonly string[]): Options => {
  const options: Options = { help: false };
  const valueOptions = new Map<string, keyof Omit<Options, "help">>([
    ["--input", "input"],
    ["--repo", "repo"],
    ["--data-dir", "dataDir"],
    ["--catalog-manifest", "catalogManifest"],
    ["--diagnosis-manifest", "diagnosisManifest"],
  ]);
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--help" || argument === "-h") {
      options.help = true;
      continue;
    }
    const field = valueOptions.get(argument);
    if (!field) throw new CliError(`unknown option ${argument}`);
    const value = args[index + 1];
    if (!value || value.startsWith("--")) {
      throw new CliError(`${argument} requires a path`);
    }
    if (options[field] !== undefined) {
      throw new CliError(`${argument} may be provided only once`);
    }
    options[field] = value;
    index += 1;
  }
  if (!options.help && !options.input) throw new CliError("--input is required");
  if (options.catalogManifest && !options.dataDir) {
    throw new CliError("--catalog-manifest requires --data-dir");
  }
  if (
    options.diagnosisManifest &&
    (!options.dataDir || !options.catalogManifest)
  ) {
    throw new CliError(
      "--diagnosis-manifest requires --data-dir and --catalog-manifest",
    );
  }
  return options;
};

const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const objectAt = (
  value: unknown,
  path: string,
  errors: string[],
): JsonObject | undefined => {
  if (!isObject(value)) {
    errors.push(`${path} must be an object`);
    return undefined;
  }
  return value;
};

const exactKeys = (
  object: JsonObject,
  path: string,
  required: readonly string[],
  optional: readonly string[],
  errors: string[],
) => {
  const allowed = new Set([...required, ...optional]);
  for (const key of required) {
    if (!(key in object)) errors.push(`${path}.${key} is required`);
  }
  for (const key of Object.keys(object)) {
    if (!allowed.has(key)) errors.push(`${path}.${key} is not allowed`);
  }
};

const fileExists = async (path: string) => {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
};

const readJson = async (path: string, label: string): Promise<unknown> => {
  let source: string;
  try {
    source = await readFile(path, "utf8");
  } catch (error) {
    throw new CliError(
      `cannot read ${label} ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  try {
    return JSON.parse(source) as unknown;
  } catch (error) {
    throw new CliError(
      `${label} ${path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
};

const parseErrors = (error: unknown): string[] => {
  if (
    error &&
    typeof error === "object" &&
    "issues" in error &&
    Array.isArray(error.issues)
  ) {
    return error.issues.map((issue: unknown) => {
      if (!issue || typeof issue !== "object") return String(issue);
      const candidate = issue as { path?: unknown; message?: unknown };
      const path = Array.isArray(candidate.path) && candidate.path.length > 0
        ? candidate.path.map(String).join(".")
        : "$";
      return `${path}: ${String(candidate.message ?? "invalid value")}`;
    });
  }
  return [error instanceof Error ? error.message : String(error)];
};

const findRepositoryRoot = async (start: string): Promise<string | undefined> => {
  let candidate = resolve(start);
  while (true) {
    if (await fileExists(join(candidate, "frontend/src/diagnosisWireSchemas.ts"))) {
      return candidate;
    }
    const parent = dirname(candidate);
    if (parent === candidate) return undefined;
    candidate = parent;
  }
};

const normalizedProse = (value: string) =>
  value
    .replace(/<[^>]+>/g, " ")
    .replace(/[`*_~#[\]()>]/g, " ")
    .replace(/(^|\s)[-+]\s+/g, "$1")
    .replace(/[^\p{L}\p{N}_/:+-]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleLowerCase("en-US");

const excerptTokenSupport = (excerpt: string, source: string) => {
  const excerptTokens = normalizedProse(excerpt).split(" ").filter(Boolean);
  const sourceTokens = normalizedProse(source).split(" ").filter(Boolean);
  if (excerptTokens.length === 0) {
    return { complete: false, coverage: 0 };
  }
  let excerptIndex = 0;
  for (const token of sourceTokens) {
    if (token === excerptTokens[excerptIndex]) excerptIndex += 1;
    if (excerptIndex === excerptTokens.length) break;
  }
  const sourceTokenSet = new Set(sourceTokens);
  return {
    complete: excerptTokens.every((token) => sourceTokenSet.has(token)),
    coverage: excerptIndex / excerptTokens.length,
  };
};

const isJsonSubset = (subset: unknown, value: unknown): boolean => {
  if (Array.isArray(subset)) {
    return Array.isArray(value) &&
      subset.length <= value.length &&
      subset.every((entry, index) => isJsonSubset(entry, value[index]));
  }
  if (isObject(subset)) {
    return isObject(value) && Object.entries(subset).every(
      ([key, entry]) => key in value && isJsonSubset(entry, value[key]),
    );
  }
  return Object.is(subset, value);
};

const stableValue = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!isObject(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .filter((key) => key !== "ruleId")
      .map((key) => [key, stableValue(value[key])]),
  );
};

type DatasetIndex = {
  sourceFormat: "codex" | "hyperagent";
  runId: string;
  sourceFingerprint: string;
  inventoryFingerprint: string;
  sourceInventory: unknown;
  provenance: unknown;
  description: JsonObject;
  agents: Set<string>;
  agentIds: string[];
  rootAgentIds: string[];
  operations: Set<string>;
  operationRecords: Array<{
    operationId: string;
    operationIndex: number;
    operationType: string;
    actorAgentId: string;
    scopeId: string | null;
    sourceContents: unknown;
  }>;
  units: Map<string, JsonObject[]>;
};

type CatalogValidationResult = {
  errors: string[];
  promptPath?: string;
  promptContent?: string;
};

const loadDataset = async (
  dataDir: string,
  normalizeProvenanceDocuments: (documents: never) => unknown,
): Promise<DatasetIndex> => {
  const directory = resolve(dataDir);
  const descriptionValue = await readJson(
    join(directory, "run_description.json"),
    "run description",
  );
  const operationsValue = await readJson(
    join(directory, "operations.json"),
    "operations",
  );
  const statesValue = await readJson(
    join(directory, "context_states.json"),
    "context states",
  );
  if (!isObject(descriptionValue)) {
    throw new CliError("run_description.json must contain an object");
  }
  if (!Array.isArray(operationsValue)) {
    throw new CliError("operations.json must contain an array");
  }
  if (!Array.isArray(statesValue)) {
    throw new CliError("context_states.json must contain an array");
  }
  const qualityValue = await readJson(
    join(directory, "quality_report.json"),
    "quality report",
  );
  const pipelineValue = await readJson(
    join(directory, "pipeline_manifest.json"),
    "pipeline manifest",
  );
  const sourceInventory = await readJson(join(directory, "source_inventory.json"), "source inventory");
  if (!isObject(qualityValue) || qualityValue.passed !== true) {
    throw new CliError("quality_report.json must report passed=true");
  }
  if (!isObject(pipelineValue) || pipelineValue.quality_passed !== true) {
    throw new CliError("pipeline_manifest.json must report quality_passed=true");
  }
  if (pipelineValue.source_format !== "codex" && pipelineValue.source_format !== "hyperagent") {
    throw new CliError("pipeline_manifest.json source_format must be codex or hyperagent");
  }
  if (typeof descriptionValue.run_id !== "string" || typeof pipelineValue.source_fingerprint !== "string" ||
    typeof pipelineValue.inventory_fingerprint !== "string") {
    throw new CliError("Guide run identity and pipeline source/inventory fingerprints are required");
  }
  const agentValues = descriptionValue.agents;
  if (!Array.isArray(agentValues)) {
    throw new CliError("run_description.json agents must be an array");
  }
  const agents = new Set<string>();
  const rootAgentIds: string[] = [];
  agentValues.forEach((value, index) => {
    if (!isObject(value) || typeof value.agent_id !== "string" || !AGENT_ID.test(value.agent_id)) {
      throw new CliError(`run_description.json agents[${index}] has invalid agent_id`);
    }
    agents.add(value.agent_id);
    if (value.parent_agent_id === null) rootAgentIds.push(value.agent_id);
  });
  const operations = new Set<string>();
  const operationRecords: DatasetIndex["operationRecords"] = [];
  operationsValue.forEach((value, index) => {
    if (
      !isObject(value) ||
      typeof value.operation_id !== "string" ||
      !/^O\d+$/.test(value.operation_id)
    ) {
      throw new CliError(`operations.json[${index}] has invalid operation_id`);
    }
    operations.add(value.operation_id);
    if (
      typeof value.operation_index === "number" &&
      Number.isInteger(value.operation_index) &&
      typeof value.operation_type === "string" &&
      typeof value.actor_agent_id === "string"
    ) {
      operationRecords.push({
        operationId: value.operation_id,
        operationIndex: value.operation_index,
        operationType: value.operation_type,
        actorAgentId: value.actor_agent_id,
        scopeId: isObject(value.conversation_scope) && typeof value.conversation_scope.scope_id === "string"
          ? value.conversation_scope.scope_id : null,
        sourceContents: isObject(value.input) ? value.input.source_contents : undefined,
      });
    }
  });
  if (operations.size !== operationsValue.length) {
    throw new CliError("operations.json contains duplicate operation IDs");
  }
  if (
    descriptionValue.operation_count !== operationsValue.length ||
    descriptionValue.state_count !== statesValue.length
  ) {
    throw new CliError(
      "run_description.json operation/state counts do not match canonical files",
    );
  }
  const pipelineCounts = isObject(pipelineValue.counts)
    ? pipelineValue.counts
    : undefined;
  if (
    !pipelineCounts ||
    pipelineCounts.operation_count !== operationsValue.length ||
    pipelineCounts.state_count !== statesValue.length ||
    pipelineCounts.agent_count !== agents.size
  ) {
    throw new CliError(
      "pipeline_manifest.json operation/state/agent counts do not match canonical files",
    );
  }
  const units = new Map<string, JsonObject[]>();
  statesValue.forEach((stateValue) => {
    if (!isObject(stateValue) || !Array.isArray(stateValue.agents)) return;
    stateValue.agents.forEach((agentValue) => {
      if (!isObject(agentValue) || typeof agentValue.agent_id !== "string") return;
      const candidates = [
        ...(Array.isArray(agentValue.snapshot_units) ? agentValue.snapshot_units : []),
        ...(Array.isArray(agentValue.units) ? agentValue.units : []),
      ];
      candidates.forEach((unitValue) => {
        if (!isObject(unitValue) || typeof unitValue.unit_id !== "string") return;
        const stableId = unitValue.unit_id.replace(/^S\d+(?=A\d+U\d+$)/, "");
        const key = `${agentValue.agent_id}:${stableId}`;
        const versions = units.get(key) ?? [];
        versions.push(unitValue);
        units.set(key, versions);
      });
    });
  });
  return {
    sourceFormat: pipelineValue.source_format,
    runId: descriptionValue.run_id,
    sourceFingerprint: pipelineValue.source_fingerprint,
    inventoryFingerprint: pipelineValue.inventory_fingerprint,
    sourceInventory,
    provenance: normalizeProvenanceDocuments({
      description: descriptionValue,
      operations: operationsValue,
      states: statesValue,
    } as never),
    description: descriptionValue,
    agents,
    agentIds: [...agents],
    rootAgentIds,
    operations,
    operationRecords,
    units,
  };
};

const checkLocalReference = async (
  reference: string,
  content: string,
  path: string,
  repositoryRoot: string,
  errors: string[],
  warnings: string[],
) => {
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(reference)) return;
  if (/^chat-session:[0-9a-f-]+:message:[0-9a-f-]+$/i.test(reference)) return;
  const fileReference = reference.split("#", 1)[0];
  if (isAbsolute(fileReference)) {
    errors.push(`${path}.reference must be repository-relative or a URL`);
    return;
  }
  const resolvedPath = resolve(repositoryRoot, fileReference);
  const relativePath = relative(repositoryRoot, resolvedPath);
  if (relativePath.startsWith("..") || isAbsolute(relativePath)) {
    errors.push(`${path}.reference escapes the repository`);
    return;
  }
  if (!(await fileExists(resolvedPath))) {
    errors.push(`${path}.reference does not exist: ${fileReference}`);
    return;
  }
  let sourceText: string;
  try {
    sourceText = await readFile(resolvedPath, "utf8");
  } catch (error) {
    errors.push(
      `${path}.reference cannot be read: ${error instanceof Error ? error.message : String(error)}`,
    );
    return;
  }
  const normalizedSource = normalizedProse(sourceText);
  const normalizedContent = normalizedProse(content);
  try {
    if (isJsonSubset(JSON.parse(content), JSON.parse(sourceText))) return;
  } catch {
    // Prose references are checked below.
  }
  const lineAnchor = reference.match(/#L(\d+)(?:-L(\d+))?$/);
  if (lineAnchor) {
    const start = Number(lineAnchor[1]);
    const end = Number(lineAnchor[2] ?? lineAnchor[1]);
    const lines = sourceText.split(/\r?\n/);
    if (start < 1 || end < start || end > lines.length) {
      errors.push(`${path}.reference has an invalid line range`);
      return;
    }
    const referencedText = lines.slice(start - 1, end).join("\n");
    if (normalizedProse(referencedText).includes(normalizedContent)) return;
    const support = excerptTokenSupport(content, referencedText);
    if (support.complete && support.coverage >= 0.9) {
      warnings.push(
        `${path}.content is a non-contiguous normalized excerpt of the referenced line range; prefer an exact contiguous excerpt`,
      );
      return;
    }
    errors.push(`${path}.content is not supported by the referenced line range`);
    return;
  }
  if (normalizedSource.includes(normalizedContent)) return;
  const support = excerptTokenSupport(content, sourceText);
  if (support.complete && support.coverage >= 0.9) {
    warnings.push(
      `${path}.content is a non-contiguous normalized excerpt of ${fileReference}; prefer an exact contiguous excerpt or add a precise line range`,
    );
    return;
  }
  errors.push(`${path}.content is not supported by ${fileReference}`);
};

const checkDatasetReferences = async (
  rules: readonly unknown[],
  dataset: DatasetIndex,
  repositoryRoot: string,
): Promise<{ errors: string[]; warnings: string[] }> => {
  const errors: string[] = [];
  const warnings: string[] = [];
  for (let index = 0; index < rules.length; index += 1) {
    const rule = rules[index] as JsonObject;
    const path = `$[${index}]`;
    const scopes = rule.locationScopes as JsonObject[];
    scopes.forEach((scope, scopeIndex) => {
      if (scope.type !== "agent_information_pools") return;
      (scope.agentIds as string[]).forEach((agentId, agentIndex) => {
        if (!dataset.agents.has(agentId)) {
          errors.push(
            `${path}.locationScopes[${scopeIndex}].agentIds[${agentIndex}] references unknown agent ${agentId}`,
          );
        }
      });
    });
    const source = rule.source as JsonObject;
    if (source.type === "context_unit") {
      const ownerAgentId = source.ownerAgentId as string;
      const unitId = source.unitId as string;
      if (!dataset.agents.has(ownerAgentId)) {
        errors.push(`${path}.source.ownerAgentId references unknown agent ${ownerAgentId}`);
        continue;
      }
      if (!unitId.startsWith(`${ownerAgentId}U`)) {
        errors.push(`${path}.source.unitId ${unitId} does not belong to ${ownerAgentId}`);
      }
      const versions = dataset.units.get(`${ownerAgentId}:${unitId}`) ?? [];
      if (versions.length === 0) {
        errors.push(`${path}.source.unitId ${unitId} is absent from ${ownerAgentId}'s states`);
        continue;
      }
      for (const error of checkContextUnitAuthority(source, versions, dataset)) {
        errors.push(`${path}.source ${error}`);
      }
    } else if (source.type === "document") {
      await checkLocalReference(
        source.reference as string,
        source.content as string,
        `${path}.source`,
        repositoryRoot,
        errors,
        warnings,
      );
    } else if (source.type === "analyst" && typeof source.reference === "string") {
      await checkLocalReference(
        source.reference,
        source.content as string,
        `${path}.source`,
        repositoryRoot,
        errors,
        warnings,
      );
    }
    const temporal = rule.temporalScope as JsonObject;
    const queries = temporal.type === "point"
      ? [temporal.query]
      : [
          temporal.startQuery,
          temporal.checkpointQuery,
          isObject(temporal.end) && temporal.end.type === "boundary"
            ? temporal.end.query
            : undefined,
        ];
    queries.forEach((query) => {
      if (typeof query !== "string") return;
      for (const match of query.matchAll(/\bO\d+\b/g)) {
        if (!dataset.operations.has(match[0])) {
          errors.push(
            `${path}.temporalScope references unknown operation ${match[0]}`,
          );
        }
      }
    });
  }
  return { errors, warnings };
};

const validateCatalogManifest = async (
  manifestPath: string,
  dataDir: string,
  dataset: DatasetIndex,
  repositoryRoot: string,
): Promise<CatalogValidationResult> => {
  const errors: string[] = [];
  const value = await readJson(resolve(manifestPath), "catalog manifest");
  if (!isObject(value)) return { errors: ["catalog manifest must be an object"] };
  if (value.source_format !== dataset.sourceFormat) {
    errors.push("catalog manifest source_format does not match pipeline_manifest.json");
  }
  const guide = isObject(value.guide) ? value.guide : undefined;
  if (!guide) return { errors: ["catalog manifest guide must be an object"] };
  if (typeof guide.path !== "string") {
    errors.push("catalog manifest guide.path must be a string");
  } else if (resolve(repositoryRoot, guide.path) !== resolve(dataDir)) {
    errors.push("catalog manifest guide.path does not resolve to --data-dir");
  }
  const fingerprint = dataset.description.data_fingerprint;
  if (typeof fingerprint !== "string" || fingerprint.length === 0) {
    errors.push("run_description.json has no data_fingerprint");
  } else if (guide.frontend_data_fingerprint !== fingerprint) {
    errors.push("catalog manifest guide fingerprint does not match run_description.json");
  }

  let promptPath: string | undefined;
  let promptContent: string | undefined;
  if (typeof value.scenario_path !== "string" || value.scenario_path.trim().length === 0) {
    errors.push("catalog manifest scenario_path must be a non-empty string");
  } else if (typeof value.prompt !== "string" || value.prompt.trim().length === 0) {
    errors.push("catalog manifest prompt must be a non-empty string");
  } else if (isAbsolute(value.scenario_path) || isAbsolute(value.prompt)) {
    errors.push("catalog manifest scenario_path and prompt must be repository-relative");
  } else {
    const scenarioPath = resolve(repositoryRoot, value.scenario_path);
    const scenarioRelativePath = relative(repositoryRoot, scenarioPath);
    if (scenarioRelativePath.startsWith("..") || isAbsolute(scenarioRelativePath)) {
      errors.push("catalog manifest scenario_path escapes the repository");
      return { errors };
    }
    promptPath = resolve(scenarioPath, value.prompt);
    const promptRelativePath = relative(repositoryRoot, promptPath);
    if (promptRelativePath.startsWith("..") || isAbsolute(promptRelativePath)) {
      errors.push("catalog manifest selected prompt escapes the repository");
      promptPath = undefined;
    } else if (
      relative(scenarioPath, promptPath).startsWith("..") ||
      isAbsolute(relative(scenarioPath, promptPath))
    ) {
      errors.push("catalog manifest prompt escapes scenario_path");
      promptPath = undefined;
    } else if (!(await fileExists(promptPath))) {
      errors.push("catalog manifest selected prompt does not exist");
      promptPath = undefined;
    } else {
      try {
        promptContent = await readFile(promptPath, "utf8");
      } catch (error) {
        errors.push(
          `catalog manifest selected prompt cannot be read: ${error instanceof Error ? error.message : String(error)}`,
        );
        promptPath = undefined;
      }
    }
  }
  return { errors, promptPath, promptContent };
};

const validateDiagnosisManifest = async (
  manifestPath: string,
  inputPath: string,
  dataDir: string,
  catalogManifestPath: string,
  dataset: DatasetIndex,
  repositoryRoot: string,
): Promise<string[]> => {
  const errors: string[] = [];
  const manifestValue = await readJson(
    resolve(manifestPath),
    "diagnosis manifest",
  );
  const catalogValue = await readJson(
    resolve(catalogManifestPath),
    "catalog manifest",
  );
  if (!isObject(manifestValue)) return ["diagnosis manifest must be an object"];
  if (!isObject(catalogValue)) return ["catalog manifest must be an object"];
  exactKeys(
    manifestValue,
    "diagnosis_manifest",
    [
      "schema_version",
      "dataset_id",
      "catalog_scenario_id",
      "run_scenario_id",
      "run_id",
      "data_fingerprint",
      "guide_path",
      "artifacts",
    ],
    [],
    errors,
  );
  if (manifestValue.schema_version !== "diagnosis-sidecar-v0.1") {
    errors.push(
      "diagnosis_manifest.schema_version must be diagnosis-sidecar-v0.1",
    );
  }
  const expectedValues: Array<[string, unknown]> = [
    ["dataset_id", catalogValue.dataset_id],
    ["catalog_scenario_id", catalogValue.scenario_id],
    ["run_scenario_id", dataset.description.scenario_id],
    ["run_id", dataset.description.run_id],
    ["data_fingerprint", dataset.description.data_fingerprint],
  ];
  expectedValues.forEach(([field, expected]) => {
    if (manifestValue[field] !== expected) {
      errors.push(`diagnosis_manifest.${field} does not match the selected dataset`);
    }
  });
  if (
    typeof manifestValue.guide_path !== "string" ||
    resolve(repositoryRoot, manifestValue.guide_path) !== resolve(dataDir)
  ) {
    errors.push("diagnosis_manifest.guide_path does not resolve to --data-dir");
  }
  const artifacts = objectAt(
    manifestValue.artifacts,
    "diagnosis_manifest.artifacts",
    errors,
  );
  if (artifacts) {
    exactKeys(
      artifacts,
      "diagnosis_manifest.artifacts",
      ["diagnostic_rules", "diagnostic_evaluations"],
      [],
      errors,
    );
    if (artifacts.diagnostic_rules !== "diagnostic_rules.json") {
      errors.push(
        "diagnosis_manifest.artifacts.diagnostic_rules must be diagnostic_rules.json",
      );
    }
    if (artifacts.diagnostic_evaluations !== "diagnostic_evaluations.json") {
      errors.push(
        "diagnosis_manifest.artifacts.diagnostic_evaluations must be diagnostic_evaluations.json",
      );
    }
    if (
      typeof artifacts.diagnostic_rules === "string" &&
      resolve(dirname(resolve(manifestPath)), artifacts.diagnostic_rules) !==
        resolve(inputPath)
    ) {
      errors.push(
        "diagnosis_manifest.artifacts.diagnostic_rules does not resolve to --input",
      );
    }
  }
  return errors;
};

const printErrors = (title: string, errors: readonly string[]) => {
  console.error(title);
  errors.forEach((error) => console.error(`- ${error}`));
};

const printWarnings = (warnings: readonly string[]) => {
  if (warnings.length === 0) return;
  console.warn("Diagnostic rule reference warnings");
  warnings.forEach((warning) => console.warn(`- ${warning}`));
};

const main = async (): Promise<number> => {
  let options: Options;
  try {
    options = parseArgs(Bun.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error(usage);
    return 2;
  }
  if (options.help) {
    console.log(usage);
    return 0;
  }

  const repositoryRoot = options.repo
    ? resolve(options.repo)
    : await findRepositoryRoot(process.cwd());
  if (!repositoryRoot) {
    console.error("cannot locate ContextDiagnoser; run inside the repository or pass --repo");
    return 2;
  }

  let ruleModule: {
    parseDiagnosticRules: (value: unknown) => readonly unknown[];
    validateDiagnosticRule: (rule: never) => string[];
    validateDiagnosticRuleReferences: (rule: never, dataset: never) => string[];
    normalizeProvenanceDocuments: (documents: never) => unknown;
  };
  try {
    const [wire, domain, provenance] = await Promise.all([
      import(pathToFileURL(join(repositoryRoot, "frontend/src/diagnosisWireSchemas.ts")).href),
      import(pathToFileURL(join(repositoryRoot, "frontend/src/diagnosisTypes.ts")).href),
      import(pathToFileURL(join(repositoryRoot, "frontend/src/provenanceDataLoader.ts")).href),
    ]);
    ruleModule = {
      parseDiagnosticRules: wire.parseDiagnosticRules,
      validateDiagnosticRule: domain.validateDiagnosticRule,
      validateDiagnosticRuleReferences: domain.validateDiagnosticRuleReferences,
      normalizeProvenanceDocuments: provenance.normalizeProvenanceDocuments,
    };
  } catch (error) {
    console.error(
      `cannot load canonical rule schemas and validators: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 2;
  }

  let rules: readonly unknown[];
  try {
    rules = ruleModule.parseDiagnosticRules(
      await readJson(resolve(options.input!), "rule input"),
    );
  } catch (error) {
    printErrors("Invalid diagnostic rule JSON shape", parseErrors(error));
    return 1;
  }
  if (rules.length === 0) {
    printErrors("Invalid diagnostic rule JSON shape", [
      "$ must contain at least one rule",
    ]);
    return 1;
  }
  const paths = rules.map((_, index) => `$[${index}]`);

  const ruleErrors = rules.flatMap((rule, index) =>
    ruleModule.validateDiagnosticRule(rule as never).map(
      (error) => `${paths[index]}: ${error}`,
    )
  );
  const ids = new Map<string, number>();
  const signatures = new Map<string, number>();
  rules.forEach((value, index) => {
    const rule = value as JsonObject;
    const ruleId = rule.ruleId as string;
    const firstIdIndex = ids.get(ruleId);
    if (firstIdIndex !== undefined) {
      ruleErrors.push(`${paths[index]}.ruleId duplicates ${paths[firstIdIndex]}.ruleId`);
    } else {
      ids.set(ruleId, index);
    }
    const signature = JSON.stringify(stableValue(rule));
    const firstSignatureIndex = signatures.get(signature);
    if (firstSignatureIndex !== undefined) {
      ruleErrors.push(
        `${paths[index]} duplicates the semantic rule at ${paths[firstSignatureIndex]} except for ruleId`,
      );
    } else {
      signatures.set(signature, index);
    }
  });
  if (
    !rules.some(
      (value) => (value as JsonObject).source &&
        ((value as JsonObject).source as JsonObject).type !== "built_in",
    )
  ) {
    ruleErrors.push(
      "rules must contain at least one non-built-in authoritative rule",
    );
  }
  if (ruleErrors.length > 0) {
    printErrors("Invalid diagnostic rules", ruleErrors);
    return 1;
  }

  let dataset: DatasetIndex | undefined;
  if (options.dataDir) {
    try {
      dataset = await loadDataset(
        options.dataDir,
        ruleModule.normalizeProvenanceDocuments,
      );
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      return 2;
    }
    const referenceResult = await checkDatasetReferences(
      rules,
      dataset,
      repositoryRoot,
    );
    const referenceErrors = referenceResult.errors;
    rules.forEach((rule, index) => {
      referenceErrors.push(
        ...ruleModule
          .validateDiagnosticRuleReferences(
            rule as never,
            dataset?.provenance as never,
          )
          .map((error) => `${paths[index]}: ${error}`),
      );
    });
    if (options.catalogManifest) {
      try {
        const catalogResult = await validateCatalogManifest(
          options.catalogManifest,
          options.dataDir,
          dataset,
          repositoryRoot,
        );
        referenceErrors.push(...catalogResult.errors);
        if (
          catalogResult.promptPath &&
          catalogResult.promptContent !== undefined
        ) {
          referenceErrors.push(
            ...checkCatalogPromptAuthority(
              rules,
              dataset,
              catalogResult.promptPath,
              catalogResult.promptContent,
              repositoryRoot,
            ),
          );
        }
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        return 2;
      }
    }
    if (options.diagnosisManifest && options.catalogManifest) {
      try {
        referenceErrors.push(
          ...(await validateDiagnosisManifest(
            options.diagnosisManifest,
            options.input!,
            options.dataDir,
            options.catalogManifest,
            dataset,
            repositoryRoot,
          )),
        );
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        return 2;
      }
    }
    if (referenceErrors.length > 0) {
      printErrors("Invalid diagnostic rule references", referenceErrors);
      return 1;
    }
    printWarnings(referenceResult.warnings);
  }

  console.log(
    `OK: ${rules.length} diagnostic rule${rules.length === 1 ? "" : "s"} passed structural${dataset ? " and reference" : ""} validation.`,
  );
  return 0;
};

process.exitCode = await main();
