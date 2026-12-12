// Smoke test for the panel outside Premiere.
// Loads plugin/index.html in Chromium with fake `premierepro` and `uxp`
// modules and a fake Messages API, then checks one full tool round:
// user message -> tool_use(add_markers) -> Premiere transaction -> final text.
//
// Run: node tests/panel-smoke.mjs   (needs the `playwright` package)
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import assert from "node:assert/strict";

// require() so a globally installed playwright works too (NODE_PATH).
const { chromium } = createRequire(import.meta.url)("playwright");
const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function fakeModules() {
  const applied = [];
  const requests = [];
  const markerList = [];
  const tick = (s) => ({ seconds: s, ticks: String(s * 254016000000) });
  const clips = [
    { name: "Intro", start: 0, end: 5 },
    { name: "Talk", start: 5, end: 20 },
  ].map((c) => ({
    getName: async () => c.name,
    getStartTime: async () => tick(c.start),
    getEndTime: async () => tick(c.end),
    getInPoint: async () => tick(0),
    getOutPoint: async () => tick(c.end - c.start),
    isDisabled: async () => false,
    getProjectItem: async () => ({ getId: () => "item-" + c.name }),
  }));
  const track = (name) => ({ name, isMuted: async () => false, getTrackItems: () => clips });
  const sequence = {
    name: "Seq 1",
    getVideoTrackCount: async () => 1,
    getAudioTrackCount: async () => 1,
    getVideoTrack: async () => track("V1"),
    getAudioTrack: async () => track("A1"),
    getEndTime: async () => tick(20),
    getPlayerPosition: async () => tick(3),
    getInPoint: async () => tick(0),
    getOutPoint: async () => tick(20),
    getSettings: async () => ({ getVideoFrameRate: () => ({ value: 25 }) }),
  };
  const project = {
    name: "Demo",
    path: "C:/demo.prproj",
    getActiveSequence: async () => sequence,
    getSequences: async () => [sequence],
    lockedAccess(cb) {
      cb();
    },
    executeTransaction(cb, label) {
      const actions = [];
      cb({ addAction: (a) => (actions.push(a), true) });
      applied.push({ label, actions });
      return true;
    },
  };
  const ppro = {
    Project: { getActiveProject: async () => project },
    TickTime: { createWithSeconds: tick },
    Marker: { MARKER_TYPE_COMMENT: "Comment" },
    Markers: {
      getMarkers: async () => ({
        createAddMarkerAction: (name, type, start, dur, comment) => {
          markerList.push({ name, start, dur, comment });
          return { kind: "addMarker", name, start: start.seconds, comment };
        },
        getMarkers: () =>
          markerList.map((m) => ({
            getName: () => m.name,
            getStart: () => m.start,
            createSetColorByIndexAction: (i) => ({ kind: "color", i }),
          })),
      }),
    },
    SequenceEditor: { getEditor: () => ({}) },
    Constants: {
      TrackItemType: { CLIP: 1 },
      MediaType: { VIDEO: 2, AUDIO: 3 },
      MarkerColor: { GREEN: 0, RED: 1, MAGNETA: 2, MAGENTA: 3, ORANGE: 4, YELLOW: 5, BLUE: 6, CYAN: 7 },
      ContentType: { ANY: 0, SEQUENCE: 1, MEDIA: 2 },
    },
  };
  const secrets = { "pcp.apiKey": "sk-test" };
  const uxp = {
    host: { uiLocale: "tr_TR" },
    storage: {
      secureStorage: {
        getItem: async (k) => (secrets[k] ? new TextEncoder().encode(secrets[k]) : null),
        setItem: async (k, v) => (secrets[k] = v),
        removeItem: async (k) => delete secrets[k],
      },
    },
  };
  let call = 0;
  window.fetch = async (url, init) => {
    requests.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    call++;
    const reply =
      call === 1
        ? {
            stop_reason: "tool_use",
            content: [
              { type: "text", text: "Marker ekliyorum." },
              { type: "tool_use", id: "toolu_1", name: "add_markers", input: { markers: [{ timeSeconds: 5, name: "Cut", comment: "", durationSeconds: 0, color: "red" }] } },
            ],
          }
        : { stop_reason: "end_turn", content: [{ type: "text", text: "Tamam, 5. saniyeye marker koydum." }] };
    return { ok: true, status: 200, text: async () => JSON.stringify(reply) };
  };
  window.require = (name) => ({ premierepro: ppro, uxp }[name]);
  window.__test = { applied, requests };
}

const browser = await chromium.launch();
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.addInitScript(fakeModules);
await page.goto(pathToFileURL(join(root, "plugin/index.html")).href);
await page.waitForSelector(".msg-system");

// Turkish UI is picked from the host locale.
assert.equal(await page.textContent("#btnSend"), "Gönder");
assert.match(await page.textContent("#capNote"), /27\.1/);

await page.fill("#input", "5. saniyeye kırmızı marker koy");
await page.click("#btnSend");
await page.waitForFunction(() => document.querySelectorAll(".msg-assistant").length >= 2);

const result = await page.evaluate(() => window.__test);
assert.equal(result.requests.length, 2);
const first = result.requests[0];
assert.equal(first.url, "https://api.anthropic.com/v1/messages");
assert.equal(first.headers["x-api-key"], "sk-test");
assert.equal(first.body.model, "claude-opus-5-5");
assert.equal(first.body.tool_choice.type, "auto");
assert.ok(first.body.tools.every((t) => t.strict === true));
assert.ok(!first.body.tools.some((t) => t.name === "razor_at"), "razor hidden without the API");
const second = result.requests[1].body.messages;
assert.equal(second.length, 3);
assert.equal(second[2].content[0].type, "tool_result");
assert.equal(second[2].content[0].is_error, false);
assert.equal(result.applied[0].label, "Add markers");
assert.equal(result.applied[0].actions[0].start, 5);
assert.equal(result.applied[1].actions[0].kind, "color");
assert.equal(result.applied[1].actions[0].i, 1);
assert.match(await page.textContent(".msg-tool"), /add_markers/);
assert.deepEqual(errors, []);

// Subscription mode: the panel pairs with a real helper process.
const { spawn } = await import("node:child_process");
const { mkdtempSync, readFileSync } = await import("node:fs");
const { tmpdir } = await import("node:os");
const home = mkdtempSync(join(tmpdir(), "pcp-smoke-"));
const port = 20000 + Math.floor(Math.random() * 20000);
const helper = spawn(process.execPath, [join(root, "helper/src/index.js")], {
  env: { ...process.env, HOME: home, USERPROFILE: home, PCP_PORT: String(port) },
  stdio: ["ignore", "pipe", "inherit"],
});
await new Promise((resolve) => helper.stdout.on("data", (d) => String(d).includes("Pairing token") && resolve()));
try {
  const token = JSON.parse(readFileSync(join(home, ".premiere-claude-panel/helper.json"), "utf8")).token;
  const page2 = await browser.newPage();
  await page2.addInitScript(fakeModules);
  await page2.addInitScript(
    ([token, port]) => {
      localStorage.setItem("pcp.settings", JSON.stringify({ mode: "subscription", port }));
      const uxp = window.require("uxp");
      uxp.storage.secureStorage.setItem("pcp.helperToken", token);
    },
    [token, port]
  );
  await page2.goto(pathToFileURL(join(root, "plugin/index.html")).href);
  await page2.waitForFunction(() => document.getElementById("status").classList.contains("status-ok"), null, { timeout: 5000 });
  assert.equal(await page2.textContent("#status"), "Yardımcı program bağlı");
} finally {
  helper.kill();
}

await browser.close();
console.log("panel smoke test passed");
