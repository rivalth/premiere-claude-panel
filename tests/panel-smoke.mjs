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
  const inserted = [];
  const tick = (s) => ({ seconds: s, ticks: String(s * 254016000000) });
  const chainFor = () => {
    let timeVarying = false;
    const param = {
      displayName: "Opacity",
      isTimeVarying: () => timeVarying,
      areKeyframesSupported: async () => true,
      createSetTimeVaryingAction: (v) => ((timeVarying = v), { kind: "timeVarying", v }),
      createKeyframe: (value) => ({ value }),
      createAddKeyframeAction: (kf) => ({ kind: "addKeyframe", at: kf.position.seconds, value: kf.value }),
      createSetValueAction: (kf) => ({ kind: "setValue", value: kf.value }),
      createSetInterpolationAtKeyframeAction: (t, mode) => ({ kind: "interp", mode }),
      getStartValue: async () => ({ value: { value: 100 } }),
      getKeyframeListAsTickTimes: () => [],
    };
    const comp = { getDisplayName: async () => "Opacity", getMatchName: async () => "AE.ADBE Opacity", getParamCount: () => 1, getParam: () => param };
    return { getComponentCount: () => 1, getComponentAtIndex: () => comp };
  };
  // Talk uses source 10-25 s of its media, placed at 5-20 s on the timeline.
  const clips = [
    { name: "Intro", start: 0, end: 5, in: 0 },
    { name: "Talk", start: 5, end: 20, in: 10 },
  ].map((c) => {
    const chain = chainFor();
    const item = { isClip: true, name: c.name, getId: () => "item-" + c.name, getMediaFilePath: async () => (c.name === "Intro" ? window.__mediaPath || "" : "") };
    return {
      getName: async () => c.name,
      getStartTime: async () => tick(c.start),
      getEndTime: async () => tick(c.end),
      getInPoint: async () => tick(c.in),
      getOutPoint: async () => tick(c.in + c.end - c.start),
      getSpeed: async () => 1,
      isSpeedReversed: async () => 0,
      isDisabled: async () => false,
      getProjectItem: async () => item,
      getComponentChain: async () => chain,
    };
  });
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
    getFrameSize: async () => ({ width: 1280, height: 720 }),
  };
  const binItems = [];
  const rootItem = {
    getItems: async () => binItems,
    createBinAction: (name) => (binItems.push({ isFolder: true, name, children: [], getItems: async function () { return this.children; } }), { kind: "bin" }),
  };
  const project = {
    name: "Demo",
    guid: { toString: () => "guid-demo" },
    get path() {
      return window.__projectPath || "C:/demo.prproj";
    },
    getActiveSequence: async () => sequence,
    getSequences: async () => [sequence],
    getRootItem: async () => rootItem,
    importFiles: async (paths, quiet, bin) => {
      for (const p of paths) {
        const item = { isClip: true, name: p.split(/[\\/]/).pop(), getId: () => "imp-" + p, getMediaFilePath: async () => p, getContentType: async () => 2 };
        (bin ? bin.children : binItems).push(item);
      }
      return true;
    },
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
    SequenceEditor: {
      getEditor: () => ({
        createOverwriteItemAction: (item, t, v, a) => ({ kind: "overwrite", name: item.name, at: t.seconds, v }),
        insertMogrtFromPath: (path, t, v, a) => {
          inserted.push({ path, at: t.seconds, v });
          return [{ createMoveAction: (by) => ({ kind: "move", by: by.seconds }), createSetEndAction: (e) => ({ kind: "end", at: e.seconds }) }];
        },
      }),
    },
    ClipProjectItem: { cast: (x) => (x && x.isClip ? x : null) },
    FolderItem: { cast: (x) => (x && x.isFolder ? x : null) },
    Keyframe: { INTERPOLATION_MODE_LINEAR: 0, INTERPOLATION_MODE_BEZIER: 1, INTERPOLATION_MODE_HOLD: 2 },
    VideoFilterFactory: {},
    ComponentParam: {},
    Transcript: {
      // Words in source seconds; "merhaba" at 12 s of Talk's media = 7 s on the timeline.
      exportToJSON: async (item) =>
        item.name === "Talk"
          ? JSON.stringify({
              language: "tr-tr",
              segments: [{ start: 12, duration: 1.2, speaker: "s1", words: [
                { start: 12, duration: 0.5, text: "merhaba", type: "word", tags: [] },
                { start: 12.6, duration: 0.4, text: "ee", type: "word", tags: ["filler"] },
                { start: 13, duration: 0, text: ".", type: "punctuation", tags: [] },
              ] }],
              speakers: [{ id: "s1", name: "Mahir" }],
            })
          : "",
    },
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
  window.__test = { applied, requests, inserted };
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
for (const t of first.body.tools) assert.equal(!!t.strict, ["add_markers", "delete_markers", "import_media", "insert_clip", "overwrite_clip", "remove_clips", "set_effect_params", "add_effect", "remove_effect", "set_clip_volume", "transcribe_clips", "add_transition", "nest_clips"].includes(t.name), t.name);
assert.ok(first.body.tools.filter((t) => t.strict).length <= 20);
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

// Transcript and keyframe times are mapped from source time to sequence time.
const transcript = await page.evaluate(() =>
  window.PCP_PREMIERE.executeTool("get_transcript", { startSeconds: 0, endSeconds: 20, audioTrackIndex: -1, detail: "words", source: "premiere" })
);
assert.deepEqual(transcript.words, [{ s: 7, e: 7.5, w: "merhaba" }, { s: 7.6, e: 8, w: "ee", filler: true }]);
assert.match(transcript.notes.join(" "), /Intro.*no Premiere transcript/);
const segments = await page.evaluate(() =>
  window.PCP_PREMIERE.executeTool("get_transcript", { startSeconds: 0, endSeconds: 20, audioTrackIndex: 0, detail: "segments", source: "premiere" })
);
assert.deepEqual(segments.segments, [{ start: 7, end: 8, text: "merhaba ee.", speaker: "Mahir", fillerWords: 1 }]);
const before = (await page.evaluate(() => window.__test.applied.length));
await page.evaluate(() =>
  window.PCP_PREMIERE.executeTool("set_effect_params", {
    clips: [{ trackType: "video", trackIndex: 0, clipIndex: 1 }],
    component: "opacity",
    changes: [{ param: "Opacity", value: "50", atSeconds: 7 }],
    interpolation: "linear",
  })
);
const fx = (await page.evaluate(() => window.__test.applied)).slice(before);
assert.equal(fx[0].actions[0].kind, "timeVarying");
assert.deepEqual(fx[1].actions[0], { kind: "addKeyframe", at: 12, value: 50 });
const effects = await page.evaluate(() => window.PCP_PREMIERE.executeTool("get_clip_effects", { trackType: "video", trackIndex: 0, clipIndex: 1 }));
assert.equal(effects.components[0].params[0].value, 100);
const shots = await page.evaluate(() => window.PCP_PREMIERE.executeTool("detect_shots", { startSeconds: 0, endSeconds: 20, videoTrackIndex: 0, sensitivity: "medium" }));
assert.deepEqual(shots.boundaries, [{ t: 5, kind: "edit" }]);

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

  // API key mode still uses the helper for ffmpeg jobs and titles.
  const { spawnSync } = await import("node:child_process");
  const mediaPath = join(home, "clip.mp4");
  const made = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=f=440:d=2", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono:d=2",
    "-f", "lavfi", "-i", "sine=f=440:d=2", "-filter_complex", "[0:a][1:a][2:a]concat=n=3:v=0:a=1[a]", "-map", "[a]", "-y", mediaPath]);
  const page3 = await browser.newPage();
  await page3.addInitScript(fakeModules);
  await page3.addInitScript(
    ([token, port, mediaPath]) => {
      window.__mediaPath = mediaPath;
      window.__projectPath = mediaPath.replace(/clip\.mp4$/, "demo.prproj");
      localStorage.setItem("pcp.settings", JSON.stringify({ mode: "api", port }));
      window.require("uxp").storage.secureStorage.setItem("pcp.helperToken", token);
    },
    [token, port, mediaPath]
  );
  await page3.goto(pathToFileURL(join(root, "plugin/index.html")).href);
  await page3.waitForFunction(() => typeof window.PCP_MEDIA === "function", null, { timeout: 5000 });
  assert.equal(await page3.textContent("#status"), "Hazır", "API mode status is not taken over by the helper");
  assert.match(await page3.textContent("#capNote"), /Yardımcı program bağlı/);
  if (made.status === 0) {
    const silences = await page3.evaluate(() =>
      window.PCP_PREMIERE.executeTool("find_silences", { startSeconds: 0, endSeconds: 5, audioTrackIndex: 0, minDurationSeconds: 0.5, thresholdDb: -35 })
    );
    const s = silences.silences.find((x) => x.kind === "silence");
    assert.ok(s && Math.abs(s.start - 2) < 0.15 && Math.abs(s.end - 4) < 0.15, JSON.stringify(silences));
  } else {
    console.log("ffmpeg not found: silence check skipped");
  }
  const title = await page3.evaluate(() =>
    window.PCP_PREMIERE.executeTool("add_title", {
      text: "Merhaba", subtitle: "", style: "lower_third", position: "lower_left", startSeconds: 2, durationSeconds: 3,
      videoTrackIndex: -1, fontSize: 0, color: "", background: "", fadeSeconds: 0,
    })
  );
  assert.match(title.file.replace(/\\/g, "/"), /\/Titles\/title-merhaba-[0-9a-f]+\.png$/);
  assert.ok(readFileSync(title.file).toString("ascii", 1, 4) === "PNG");
  const placed = (await page3.evaluate(() => window.__test.applied)).find((a) => a.label === "Add title");
  assert.equal(placed.actions[0].at, 2);
  assert.equal(placed.actions[0].v, 1, "new track above V1");
  assert.equal(title.kind, "image", "no template: image title");

  // With the user's own template, titles become editable text from a .mogrt copy.
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const { zipSync, strToU8 } = createRequire(join(root, "helper/package.json"))("fflate");
  const tplPath = join(home, "My lower third.mogrt");
  const def = { clientControls: [{ id: "t", uiName: { strDB: [{ str: "Title" }] }, value: { strDB: [{ str: "Title" }] } }] };
  writeFileSync(tplPath, zipSync({ "definition.json": strToU8(JSON.stringify(def)) }));
  await page3.evaluate((tplPath) => {
    // The file picker returns this file; the rest is the real Settings flow.
    window.require("uxp").storage.localFileSystem = { getFileForOpening: async () => ({ nativePath: tplPath }) };
  }, tplPath);
  await page3.click("#btnSettings");
  await page3.fill("#templateName", "Alt yazı");
  await page3.click("#btnAddTemplate");
  await page3.waitForFunction(() => document.getElementById("templateNote").textContent.includes("Title"), null, { timeout: 5000 });
  assert.match(await page3.textContent("#templateNote"), /bu proje için seçildi/);
  assert.equal(await page3.$eval("#templateSelect", (el) => el.options[el.selectedIndex].textContent), "Alt yazı");
  const editable = await page3.evaluate(() =>
    window.PCP_PREMIERE.executeTool("add_title", {
      text: "Merhaba", subtitle: "", style: "plain", position: "center", startSeconds: 2, durationSeconds: 3,
      videoTrackIndex: -1, fontSize: 0, color: "", background: "", fadeSeconds: 0,
    })
  );
  assert.equal(editable.kind, "editable text (template)", JSON.stringify(editable));
  assert.equal(editable.template, "Alt yazı");
  assert.match(editable.file, /\.mogrt$/);
  const t3 = await page3.evaluate(() => window.__test);
  assert.deepEqual(t3.inserted[0].at, 20, "inserted at the sequence end first");
  assert.equal(t3.applied.find((a) => a.label === "Move title into place").actions[0].by, -18);
  assert.equal(t3.applied.find((a) => a.label === "Set title length").actions[0].at, 5);
} finally {
  helper.kill();
}

await browser.close();
console.log("panel smoke test passed");
