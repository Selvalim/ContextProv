import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright";

test("local rollout to an offline, linked ContextProv report", async t => {
  const temp = mkdtempSync(join(tmpdir(), "ContextProv test "));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const fixture = join(temp, "fixture");
  const report = join(temp, "report.html");
  for (const [file, ...args] of [["guide_integration.py",fixture],["flow.py",fixture,report]]) {
    execFileSync("uv", ["run","--no-project","--with","ijson>=3.5,<4","python","-B","test/"+file,...args], {stdio:"inherit"});
  }
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1600,height:1050},offline:true});
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("request", request => { if (/^https?:/.test(request.url())) errors.push(request.url()); });
  await page.goto(pathToFileURL(report).href);
  await page.locator(".context-provenance-card svg").first().waitFor({timeout:10000})
    .catch(async e => {throw Error([e.message, await page.locator("body").innerText(),...errors].join("\n").slice(0,900))});
  assert.equal(await page.locator(".diagnosis-rule-row").count(),3);
  await page.locator(".diagnosis-rule-row").last().click();
  assert.match(await page.locator(".diagnosis-observations").innerText(), /Reviewed recorded context/);
  assert.match(await page.locator(".diagnosis-rule-kind").innerText(), /Reconstructed local context/);
  await page.locator(".diagnosis-rule-row").first().click({timeout:5000});
  await page.getByRole("button", {name:"O1",exact:true}).first().click({timeout:5000});
  await page.locator(".radial-snapshot-local-units").first().waitFor({state:"attached",timeout:5000});
  await page.getByRole("button",{name:"Zoom in provenance"}).click();
  assert.equal(await page.getByRole("button",{name:"Reset provenance zoom to 100%"}).textContent(),"110%");
  await page.getByRole("button",{name:"Show all visible actions as unit details"}).click();
  await page.getByRole("button",{name:"Show all visible actions as cards"}).waitFor({timeout:5000});
  assert.deepEqual(errors,[]);
});
