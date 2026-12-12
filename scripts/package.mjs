#!/usr/bin/env node
// Builds the release files into dist/:
//   premiere-claude-panel.ccx          the UXP plugin (a zip with the manifest at its root)
//   premiere-claude-panel-helper.zip   the subscription-mode helper (installed with npm on the target)
//   install.ps1 / install.sh           one-line installers for Windows / macOS
//   SHA256SUMS.txt
// Usage: node scripts/package.mjs <version>
// Needs the `zip` command (preinstalled on GitHub's Ubuntu and macOS runners).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const version = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(version || "")) {
  console.error("Usage: node scripts/package.mjs <major.minor.patch>");
  process.exit(1);
}

const dist = join(root, "dist");
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
const stage = join(tmpdir(), `pcp-stage-${Date.now()}`);

function setJsonVersion(file, update) {
  const data = JSON.parse(readFileSync(file, "utf8"));
  update(data);
  writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
}

function zip(cwd, outFile, entries) {
  execFileSync("zip", ["-r", "-X", "-q", outFile, ...entries], { cwd, stdio: "inherit" });
}

// 1. Plugin (.ccx)
const pluginStage = join(stage, "plugin");
cpSync(join(root, "plugin"), pluginStage, { recursive: true });
setJsonVersion(join(pluginStage, "manifest.json"), (m) => (m.version = version));
zip(pluginStage, join(dist, "premiere-claude-panel.ccx"), readdirSync(pluginStage));

// 2. Helper (keeps the repo layout so helper/src can require ../../plugin/src/tools.js)
const helperRoot = join(stage, "helper-pkg", "premiere-claude-panel");
mkdirSync(join(helperRoot, "plugin", "src"), { recursive: true });
for (const item of ["src", "templates", "package.json", "package-lock.json"]) {
  if (existsSync(join(root, "helper", item))) cpSync(join(root, "helper", item), join(helperRoot, "helper", item), { recursive: true });
}
cpSync(join(root, "plugin", "src", "tools.js"), join(helperRoot, "plugin", "src", "tools.js"));
setJsonVersion(join(helperRoot, "helper", "package.json"), (p) => (p.version = version));
setJsonVersion(join(helperRoot, "helper", "package-lock.json"), (l) => {
  l.version = version;
  if (l.packages && l.packages[""]) l.packages[""].version = version;
});
cpSync(join(root, "LICENSE"), join(helperRoot, "LICENSE"));
zip(join(stage, "helper-pkg"), join(dist, "premiere-claude-panel-helper.zip"), ["premiere-claude-panel"]);

// 3. Installers
for (const name of ["install.ps1", "install.sh"]) {
  cpSync(join(root, "installer", name), join(dist, name));
}

// 4. Checksums
const sums = readdirSync(dist)
  .sort()
  .map((name) => `${createHash("sha256").update(readFileSync(join(dist, name))).digest("hex")}  ${name}`);
writeFileSync(join(dist, "SHA256SUMS.txt"), sums.join("\n") + "\n");

rmSync(stage, { recursive: true, force: true });
console.log(`Packaged ${version}:`);
console.log(sums.map((l) => "  " + l.split("  ")[1]).join("\n"));
