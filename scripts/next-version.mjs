#!/usr/bin/env node
// Prints the next release version.
//
// Base: the newest vX.Y.Z tag, or the version in plugin/manifest.json when
// there is no tag yet (the first release then uses that version as is).
// Bump, from the commit messages since that tag, unless BUMP=major|minor|patch:
//   "BREAKING CHANGE" or "#major"  -> major
//   "feat:" / "feat(...):" or "#minor" -> minor
//   anything else                  -> patch
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const git = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

function latestTag() {
  try {
    return git("describe", "--tags", "--abbrev=0", "--match", "v[0-9]*.[0-9]*.[0-9]*");
  } catch {
    return null;
  }
}

const parse = (v) => v.replace(/^v/, "").split(".").map((n) => parseInt(n, 10));

const tag = latestTag();
if (!tag) {
  const manifest = JSON.parse(readFileSync(new URL("../plugin/manifest.json", import.meta.url), "utf8"));
  console.log(manifest.version);
  process.exit(0);
}

let bump = (process.env.BUMP || "").toLowerCase();
if (!["major", "minor", "patch"].includes(bump)) {
  const log = git("log", `${tag}..HEAD`, "--format=%B%x00");
  if (/BREAKING CHANGE|#major/.test(log)) bump = "major";
  else if (/^feat(\(.+\))?!?:|#minor/m.test(log)) bump = "minor";
  else bump = "patch";
}

let [major, minor, patch] = parse(tag);
if (bump === "major") [major, minor, patch] = [major + 1, 0, 0];
else if (bump === "minor") [minor, patch] = [minor + 1, 0];
else patch += 1;
console.log(`${major}.${minor}.${patch}`);
