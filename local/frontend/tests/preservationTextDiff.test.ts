import assert from "node:assert/strict";
import { test } from "node:test";
import { preservationTextDiff } from "../src/preservationTextDiff";

test("highlights changed words while retaining unchanged evidence and exact whitespace", () => {
  const before = "Road is safe.\nStaffing unknown.";
  const after = "Road is safe.\nStaffing fully confirmed.";
  const result = preservationTextDiff(before, after);
  assert.equal(result.before.map(p => p.text).join(""), before);
  assert.equal(result.after.map(p => p.text).join(""), after);
  assert.equal(result.before.filter(p => p.changed).map(p => p.text).join(""), "unknown");
  assert.equal(result.after.filter(p => p.changed).map(p => p.text).join(""), "fully confirmed");
});
test("handles identical, empty, Unicode and long contents", () => {
  assert.equal(preservationTextDiff("same", "same").before.some(p => p.changed), false);
  assert.deepEqual(preservationTextDiff("", "added").after, [{ text: "added", changed: true }]);
  assert.deepEqual(preservationTextDiff("removed", "").before, [{ text: "removed", changed: true }]);
  const result = preservationTextDiff("道路未知🧪", "道路安全🧪");
  assert.equal(result.after.filter(p => p.changed).map(p => p.text).join(""), "安全");
  const long = preservationTextDiff("a ".repeat(2000), "b ".repeat(2000));
  assert.equal(long.coarse, true);
  assert.equal(long.before.map(p => p.text).join(""), "a ".repeat(2000));
});
