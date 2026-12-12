import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { z } from "zod";
import WebSocket from "ws";
import { toZodShape } from "../src/schema.js";

const require = createRequire(import.meta.url);
const TOOLS = require("../../plugin/src/tools.js");
const here = dirname(fileURLToPath(import.meta.url));

function walk(schema, visit) {
  visit(schema);
  if (schema.type === "object") Object.values(schema.properties || {}).forEach((p) => walk(p, visit));
  if (schema.type === "array" && schema.items) walk(schema.items, visit);
}

test("every tool schema is strict-compatible", () => {
  for (const t of TOOLS.TOOLS) {
    walk(t.input_schema, (s) => {
      if (s.type === "object") {
        assert.equal(s.additionalProperties, false, `${t.name}: objects need additionalProperties false`);
        assert.deepEqual([...s.required].sort(), Object.keys(s.properties).sort(), `${t.name}: all properties required`);
      }
      for (const banned of ["minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems"]) {
        assert.ok(!(banned in s), `${t.name}: ${banned} is not supported in strict mode`);
      }
    });
  }
});

test("capability filtering", () => {
  const names = (caps, opts) => TOOLS.getTools(caps, opts).map((t) => t.name);
  assert.ok(!names({}).includes("razor_at"));
  assert.ok(names({ razor: true }).includes("razor_at"));
  assert.ok(!names({}).includes("look_at_frames"));
  const ro = names({ razor: true, frames: true }, { readOnly: true });
  assert.ok(ro.includes("look_at_frames"));
  assert.ok(ro.every((n) => TOOLS.READ_TOOLS.includes(n)));
  for (const t of TOOLS.getTools({ razor: true, frames: true })) assert.ok(!("requires" in t));
});

test("system prompt switches the cut strategy", () => {
  assert.match(TOOLS.buildSystemPrompt({ razor: false }), /add_markers/);
  assert.match(TOOLS.buildSystemPrompt({ razor: true }), /razor_at/);
});

test("suggestion prompt makes silence the default", () => {
  const prompt = TOOLS.buildSuggestionPrompt("V1: 3 -> 2 clips");
  assert.match(prompt, new RegExp(TOOLS.NO_SUGGESTION));
  assert.match(prompt, /Never invent issues/);
  assert.doesNotMatch(prompt, /at most 3/);
});

test("JSON schemas convert to zod and validate sample input", () => {
  const shape = toZodShape(TOOLS.TOOLS.find((t) => t.name === "add_markers").input_schema);
  const schema = z.object(shape).strict();
  assert.ok(schema.safeParse({ markers: [{ timeSeconds: 1.5, name: "Cut", comment: "", durationSeconds: 0, color: "red" }] }).success);
  assert.ok(!schema.safeParse({ markers: [{ timeSeconds: "x" }] }).success);
  const rm = z.object(toZodShape(TOOLS.TOOLS.find((t) => t.name === "remove_clips").input_schema));
  assert.ok(rm.safeParse({ clips: [{ trackType: "video", trackIndex: 0, clipIndex: 2 }], ripple: true }).success);
  assert.ok(!rm.safeParse({ clips: [{ trackType: "subtitle", trackIndex: 0, clipIndex: 2 }], ripple: true }).success);
  for (const t of TOOLS.TOOLS) toZodShape(t.input_schema);
});

function startHelper(port, home) {
  const child = spawn(process.execPath, [join(here, "../src/index.js")], {
    env: { ...process.env, HOME: home, USERPROFILE: home, PCP_PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  return new Promise((resolve, reject) => {
    let out = "";
    child.stdout.on("data", (d) => {
      out += d;
      if (out.includes("Pairing token")) resolve(child);
    });
    child.stderr.on("data", (d) => (out += d));
    child.on("exit", (code) => reject(new Error("helper exited " + code + ": " + out)));
  });
}

function connect(port) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    ws.once("open", () => resolve(ws));
    ws.once("error", reject);
  });
}

test("helper rejects a wrong token and accepts the right one", async () => {
  const home = mkdtempSync(join(tmpdir(), "pcp-"));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const child = await startHelper(port, home);
  try {
    const token = JSON.parse(readFileSync(join(home, ".premiere-claude-panel", "helper.json"), "utf8")).token;
    assert.match(token, /^[0-9a-f]{32}$/);

    const bad = await connect(port);
    const code = await new Promise((resolve) => {
      bad.once("close", (c) => resolve(c));
      bad.send(JSON.stringify({ type: "hello", token: "nope", version: 1 }));
    });
    assert.equal(code, 4001);

    const good = await connect(port);
    const reply = await new Promise((resolve) => {
      good.once("message", (d) => resolve(JSON.parse(d.toString())));
      good.send(JSON.stringify({ type: "hello", token, version: 1, capabilities: {} }));
    });
    assert.equal(reply.type, "ready");
    good.close();
  } finally {
    child.kill();
  }
});
