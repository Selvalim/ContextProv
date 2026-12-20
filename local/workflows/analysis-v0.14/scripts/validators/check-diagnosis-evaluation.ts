#!/usr/bin/env bun

import { access, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

type Options = {
  input?: string;
  repo?: string;
  rules?: string;
  dataDir?: string;
  dataset?: string;
  help: boolean;
};

type CanonicalModules = {
  parseDiagnosticEvaluations: (value: unknown) => readonly unknown[];
  parseDiagnosticRules: (value: unknown) => readonly unknown[];
  validateDiagnosticEvaluation: (evaluation: never) => string[];
  validateDiagnosticEvaluationReferences: (
    evaluations: readonly never[],
    rules: readonly never[],
    dataset: never,
  ) => string[];
  validateDiagnosticRule: (rule: never) => string[];
  validateDiagnosticRuleReferences: (rule: never, dataset: never) => string[];
  normalizeProvenanceDocuments: (documents: never) => unknown;
};

const usage = `Usage:
  bun check-diagnosis-evaluation.ts --input <evaluations.json> [options]

Options:
  --input <path>       Canonical top-level DiagnosticEvaluation array.
  --repo <path>        ContextDiagnoser root. Auto-detected from the current directory.
  --rules <path>       Canonical top-level DiagnosticRule array.
  --data-dir <path>    Directory with run_description.json, operations.json, and context_states.json.
  --dataset <path>     Combined object with description, operations, and states.
  --help               Show this help.

Use --rules with exactly one of --data-dir or --dataset to enable provenance-reference validation.
Occurrence evidence requires both input.source_contents and input.input_occurrences in that dataset.
Structural-only success does not verify source content, physical input positions, or membership.
Exit codes: 0 valid, 1 invalid evaluation output, 2 usage or setup error.`;

class CliError extends Error {}

const parseArgs = (args: readonly string[]): Options => {
  const options: Options = { help: false };
  const valueOptions = new Map<string, keyof Omit<Options, "help">>([
    ["--input", "input"],
    ["--repo", "repo"],
    ["--rules", "rules"],
    ["--data-dir", "dataDir"],
    ["--dataset", "dataset"],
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
  if (options.dataDir && options.dataset) {
    throw new CliError("--data-dir and --dataset are mutually exclusive");
  }
  if (Boolean(options.rules) !== Boolean(options.dataDir || options.dataset)) {
    throw new CliError(
      "reference validation requires --rules and exactly one of --data-dir or --dataset",
    );
  }
  return options;
};

const fileExists = async (path: string) => {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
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
    throw new SyntaxError(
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

const loadModules = async (repositoryRoot: string): Promise<CanonicalModules> => {
  try {
    const [wire, evaluation, rule, provenance] = await Promise.all([
      import(pathToFileURL(join(repositoryRoot, "frontend/src/diagnosisWireSchemas.ts")).href),
      import(pathToFileURL(join(repositoryRoot, "frontend/src/diagnosisEvaluationTypes.ts")).href),
      import(pathToFileURL(join(repositoryRoot, "frontend/src/diagnosisTypes.ts")).href),
      import(pathToFileURL(join(repositoryRoot, "frontend/src/provenanceDataLoader.ts")).href),
    ]);
    return {
      parseDiagnosticEvaluations: wire.parseDiagnosticEvaluations,
      parseDiagnosticRules: wire.parseDiagnosticRules,
      validateDiagnosticEvaluation: evaluation.validateDiagnosticEvaluation,
      validateDiagnosticEvaluationReferences:
        evaluation.validateDiagnosticEvaluationReferences,
      validateDiagnosticRule: rule.validateDiagnosticRule,
      validateDiagnosticRuleReferences: rule.validateDiagnosticRuleReferences,
      normalizeProvenanceDocuments: provenance.normalizeProvenanceDocuments,
    };
  } catch (error) {
    throw new CliError(
      `cannot load canonical runtime schemas and validators: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
};

const loadDataset = async (
  options: Options,
  modules: CanonicalModules,
): Promise<unknown | undefined> => {
  if (options.dataset) {
    const raw = await readJson(resolve(options.dataset), "dataset");
    return modules.normalizeProvenanceDocuments(raw as never);
  }
  if (!options.dataDir) return undefined;
  const directory = resolve(options.dataDir);
  const actionsPath = join(directory, "actions.provenance.json");
  const documents = {
    description: await readJson(join(directory, "run_description.json"), "run description"),
    operations: await readJson(join(directory, "operations.json"), "operations"),
    states: await readJson(join(directory, "context_states.json"), "context states"),
    ...(await fileExists(actionsPath)
      ? { actions: await readJson(actionsPath, "actions") }
      : {}),
  };
  return modules.normalizeProvenanceDocuments(documents as never);
};

const printErrors = (heading: string, errors: readonly string[]) => {
  console.error(`${heading} (${errors.length} error${errors.length === 1 ? "" : "s"}):`);
  errors.forEach((error) => console.error(`- ${error}`));
};

const main = async (): Promise<number> => {
  let options: Options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error(`\n${usage}`);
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

  let modules: CanonicalModules;
  try {
    modules = await loadModules(repositoryRoot);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 2;
  }

  let evaluations: readonly unknown[];
  try {
    evaluations = modules.parseDiagnosticEvaluations(
      await readJson(resolve(options.input as string), "evaluation output"),
    );
  } catch (error) {
    printErrors("Invalid diagnostic evaluation JSON shape", parseErrors(error));
    return 1;
  }
  if (evaluations.length === 0) {
    printErrors("Invalid diagnostic evaluation JSON shape", [
      "$ must contain at least one evaluation",
    ]);
    return 1;
  }

  const structuralErrors = evaluations.flatMap((evaluation, index) =>
    modules.validateDiagnosticEvaluation(evaluation as never).map(
      (error) => `$[${index}]: ${error}`,
    ),
  );
  if (structuralErrors.length > 0) {
    printErrors("Invalid diagnostic evaluation", structuralErrors);
    return 1;
  }

  if (!options.rules) {
    console.log(
      `OK: ${evaluations.length} diagnostic evaluation${evaluations.length === 1 ? "" : "s"} passed structural validation.`,
    );
    return 0;
  }

  let rules: readonly unknown[];
  let dataset: unknown;
  try {
    rules = modules.parseDiagnosticRules(
      await readJson(resolve(options.rules), "rules"),
    );
    dataset = await loadDataset(options, modules);
  } catch (error) {
    console.error(`invalid validation input: ${parseErrors(error).join("; ")}`);
    return 2;
  }
  if (!dataset) {
    console.error("reference validation requires a canonical dataset");
    return 2;
  }

  const ruleErrors = rules.flatMap((rule, index) => [
    ...modules.validateDiagnosticRule(rule as never),
    ...modules.validateDiagnosticRuleReferences(rule as never, dataset as never),
  ].map((error) => `rules[${index}]: ${error}`));
  if (ruleErrors.length > 0) {
    printErrors("Invalid diagnostic rule input", ruleErrors);
    return 2;
  }

  // Shared runtime validation resolves canonical occurrences and their physical
  // input positions. Keep source lookup and overlap checks out of this CLI.
  const referenceErrors = modules.validateDiagnosticEvaluationReferences(
    evaluations as readonly never[],
    rules as readonly never[],
    dataset as never,
  );
  if (referenceErrors.length > 0) {
    printErrors("Invalid diagnostic evaluation references", referenceErrors);
    return 1;
  }

  console.log(
    `OK: ${evaluations.length} diagnostic evaluation${evaluations.length === 1 ? "" : "s"} passed structural and reference validation.`,
  );
  return 0;
};

process.exitCode = await main();
