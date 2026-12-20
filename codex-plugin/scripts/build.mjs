import { build } from "esbuild";
import { mkdir, rm, writeFile, readFile, readdir } from "node:fs/promises";
import { z } from "zod";

await rm("dist", { recursive: true, force: true });
await mkdir("dist");
const opts = { bundle: true, metafile: true, minify: true, target: "es2022", legalComments: "inline" };
const viewer = await build({ ...opts, entryPoints: ["viewer/main.tsx"], outfile: "dist/viewer.js",
  jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' } });
const validator = await build({ ...opts, platform: "node", format: "esm", entryPoints: ["src/validate.mjs"], outfile: "dist/validate.mjs" });
const { outputFiles } = await build({ ...opts, entryPoints: ["viewer/diagnosisWireSchemas.ts"],
  format: "esm", platform: "node", write: false });
const schema = await import("data:text/javascript;base64,"+Buffer.from(outputFiles[0].contents).toString("base64"));
const wire = z.object({ rules: schema.diagnosticRuleArraySchema, evaluations: schema.diagnosticEvaluationArraySchema });
await writeFile("dist/diagnosis.schema.json", JSON.stringify(z.toJSONSchema(wire, { io:"input", reused:"ref" }), null, 2));

// Include the notices for dependencies actually linked into the two bundles.
const packages = new Set();
for (const { metafile } of [viewer, validator]) {
  for (const output of Object.values(metafile.outputs)) {
    for (const [file, info] of Object.entries(output.inputs)) {
      const dir = file.match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+/);
      if (dir && info.bytesInOutput) packages.add(dir[0]);
    }
  }
}
let notices = "";
for (const root of [...packages].sort()) {
  const pkg = JSON.parse(await readFile(root + "/package.json", "utf8"));
  const files = (await readdir(root)).filter(f => /^(licen[sc]e|copying|notice)([.-].*)?$/i.test(f));
  // These two packages publish the notice in a sibling package or the README.
  if (!files.length && pkg.name === "@ant-design/icons-svg") files.push("../icons/LICENSE");
  if (!files.length && pkg.name === "is-mobile") files.push("README.md");
  if (!files.length) throw Error("Check the license for " + pkg.name);
  notices += pkg.name + " " + pkg.version + " (" + pkg.license + ")\n";
  for (const file of files) notices += (await readFile(root + "/" + file, "utf8")).split("## License").at(-1).trim() + "\n\n";
}
await writeFile("dist/THIRD_PARTY_NOTICES.txt", notices);
