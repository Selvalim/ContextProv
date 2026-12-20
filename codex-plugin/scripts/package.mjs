import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rename, rm, lstat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";

const release = resolve("release");
await mkdir(release, { recursive: true });
const tmp = await mkdtemp(join(release, ".bundle-"));
const version = JSON.parse(await readFile("package.json")).version;
const manifest = JSON.parse(await readFile("plugin/.codex-plugin/plugin.json"));
if (version !== manifest.version) throw Error("Plugin and package versions must agree");

async function copy(target, paths, prefix = "") {
  for (const path of paths) {
    await cp(join(prefix, path), join(target, path), {
      recursive: true,
      filter: async file => {
        const stat = await lstat(file);
        if (stat.isSymbolicLink()) throw Error("Unexpected link " + file);
        const name = basename(file);
        if (stat.isDirectory()) return !["__pycache__", "node_modules"].includes(name);
        return /\.(md|py|css|tsx?|mjs|txt)$/.test(name) ||
          ["plugin.json","marketplace.json","diagnosis.schema.json","viewer.js","package.json",
           "package-lock.json","tsconfig.json",".gitignore"].includes(name);
      }
    });
  }
}

try {
  const plugin = join(tmp, "ContextProv");
  await copy(plugin, ["README.md"]);
  await copy(plugin, [".agents/plugins/marketplace.json"], "plugin");
  const app = join(plugin, "contextprov");
  await copy(app, [".codex-plugin/plugin.json", "skills/contextprov/SKILL.md"], "plugin");
  await copy(app, ["guide", "run.py", "src/__init__.py", "src/capture.py", "src/report.py", "src/live.py", "src/diagnose.py", "src/redundancy.py", "dist"]);
  await copy(join(tmp, "ContextProv-source"), ["README.md", ".gitignore", "package.json",
    "package-lock.json", "tsconfig.json", "run.py", "scripts", "src", "viewer", "guide", "plugin", "test"]);
  for (const name of ["ContextProv", "ContextProv-source"]) {
    const archive = name + "-" + version + ".zip";
    execFileSync("zip", ["-Xqr", archive, name], { cwd: tmp, env: { ...process.env, COPYFILE_DISABLE: "1" } });
    await rename(join(tmp, archive), join(release, archive));
    console.log(join(release, archive));
  }
} finally {
  await rm(tmp, { recursive: true, force: true });
}
