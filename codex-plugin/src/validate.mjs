import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { parseSession } from "../viewer/session";
import { parseDiagnosticRules, parseDiagnosticEvaluations } from "../viewer/diagnosisWireSchemas";
import { validateDiagnosticRule, validateDiagnosticRuleReferences } from "../viewer/diagnosisTypes";
import { validateDiagnosticDatasetSidecar } from "../viewer/diagnosisDataLoader";

try {
  if (process.argv[2] === "--rules") {
    const {rules, description, operations} = JSON.parse(readFileSync(0));
    // Extracted rules only cite analyst excerpts. Exact quotes are checked by the runner.
    for (const rule of parseDiagnosticRules(rules)) {
      if (rule.source.type !== "analyst") throw Error("Expected analyst attribution");
      const errors = [...validateDiagnosticRule(rule),
        ...validateDiagnosticRuleReferences(rule, {description, operations})];
      if (errors.length) throw Error(rule.ruleId + " " + errors.join(", "));
    }
  } else if (process.argv[2] === "--recover") {
    // Isolate malformed evaluations after a failed retry, expanding the large
    // dataset just once. The runner revalidates the complete repaired report.
    const doc = JSON.parse(gunzipSync(readFileSync(process.argv[3])));
    const {provenanceData} = parseSession({...doc, diagnosis: undefined});
    const valid = [];
    const ids = new Set();
    for (const rule of parseDiagnosticRules(doc.diagnosis.rules)) {
      const entries = doc.diagnosis.evaluations.filter(e => e?.ruleId === rule.ruleId);
      if (entries.length !== 1 || ids.has(entries[0].evaluationId)) continue;
      try {
        const evaluations = parseDiagnosticEvaluations(entries);
        validateDiagnosticDatasetSidecar({rules:[rule], evaluations}, provenanceData);
        ids.add(entries[0].evaluationId);
        valid.push(rule.ruleId);
      } catch { /* An unverified rule stays unknown. */ }
    }
    console.log(JSON.stringify(valid));
  } else {
    parseSession(JSON.parse(gunzipSync(readFileSync(process.argv[2]))));
  }
} catch (error) {
  console.error(error.message.slice(0, 2000));
  process.exitCode = 1;
}
