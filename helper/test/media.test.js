// Media helper tests. The ffmpeg tests run only where ffmpeg is installed
// (CI installs it on every runner).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { Media, parseWhisperJson, findProgram } from "../src/media.js";
import { renderTitle, titleSvg, wrap } from "../src/titles.js";

const require = createRequire(import.meta.url);
const TOOLS = require("../../plugin/src/tools.js");

const ffmpeg = findProgram(null, ["ffmpeg"]);
const work = mkdtempSync(join(tmpdir(), "pcp-media-test-"));
process.on("exit", () => rmSync(work, { recursive: true, force: true }));

// 6 s test clip: red for 3 s then blue; tone 0-2 s, silence 2-4 s, tone 4-6 s.
function makeClip() {
  const path = join(work, "clip.mp4");
  if (existsSync(path)) return path;
  const r = spawnSync(ffmpeg, [
    "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "color=c=red:s=320x180:d=3:r=25",
    "-f", "lavfi", "-i", "color=c=blue:s=320x180:d=3:r=25",
    "-f", "lavfi", "-i", "sine=f=440:d=2",
    "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono:d=2",
    "-f", "lavfi", "-i", "sine=f=440:d=2",
    "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0[v];[2:a][3:a][4:a]concat=n=3:v=0:a=1[a]",
    "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-y", path,
  ]);
  assert.equal(r.status, 0, String(r.stderr));
  return path;
}

test("scene changes are found in source time", { skip: !ffmpeg && "ffmpeg not installed" }, async () => {
  const media = new Media({});
  const clip = makeClip();
  const all = await media.scenes({ path: clip, from: 0, to: 6, threshold: 0.3 });
  assert.equal(all.cuts.length, 1);
  assert.ok(Math.abs(all.cuts[0] - 3) < 0.1, `cut at ${all.cuts[0]}`);
  const part = await media.scenes({ path: clip, from: 1, to: 6, threshold: 0.3 });
  assert.ok(Math.abs(part.cuts[0] - 3) < 0.1, "offset by range start");
});

test("silences are found in source time", { skip: !ffmpeg && "ffmpeg not installed" }, async () => {
  const media = new Media({});
  const { silences } = await media.silences({ path: makeClip(), from: 0, to: 6, thresholdDb: -35, minDuration: 0.5 });
  assert.equal(silences.length, 1);
  assert.ok(Math.abs(silences[0].start - 2) < 0.15 && Math.abs(silences[0].end - 4) < 0.15, JSON.stringify(silences));
});

test("contact sheet is a JPEG", { skip: !ffmpeg && "ffmpeg not installed" }, async () => {
  const media = new Media({});
  const frames = [];
  for (const [i, t] of [0.5, 2, 4].entries()) {
    const f = join(work, `f${i}.jpg`);
    spawnSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-ss", String(t), "-i", makeClip(), "-frames:v", "1", "-y", f]);
    frames.push(f);
  }
  const { image } = await media.contactSheet({ frames, columns: 2, rows: 2, width: 640 });
  const bytes = Buffer.from(image, "base64");
  assert.equal(bytes[0], 0xff);
  assert.equal(bytes[1], 0xd8);
});

test("missing files and bad ranges are reported", async () => {
  const media = new Media({});
  if (!media.ffmpeg) return;
  await assert.rejects(media.scenes({ path: join(work, "nope.mp4"), from: 0, to: 1 }), /not found/);
  await assert.rejects(media.silences({ path: makeClip(), from: 3, to: 1 }), /Invalid source range/);
});

test("whisper.cpp JSON is parsed with an offset and blanks skipped", () => {
  const json = JSON.stringify({
    transcription: [
      { text: " Merhaba", offsets: { from: 0, to: 480 } },
      { text: "[BLANK_AUDIO]", offsets: { from: 480, to: 900 } },
      { text: " dünya.", offsets: { from: 900, to: 1400 } },
    ],
  });
  assert.deepEqual(parseWhisperJson(json, 10), [
    { text: "Merhaba", start: 10, end: 10.48 },
    { text: "dünya.", start: 10.9, end: 11.4 },
  ]);
});

test("whisper without a model gives a clear error", async () => {
  const media = new Media({ whisperModel: join(work, "missing.bin") });
  assert.equal(media.info().whisper, false);
  await assert.rejects(media.run("whisper", { path: "x", from: 0, to: 1 }), /ffmpeg is not installed|Whisper is not set up/);
});

test("titles wrap and render to a transparent PNG", () => {
  assert.deepEqual(wrap("bir iki üç dört beş", 100, 600), ["bir iki üç", "dört beş"]);
  const svg = titleSvg({ text: "A < B & C", style: "lower_third", subtitle: "x", width: 1920, height: 1080 });
  assert.ok(svg.includes("A &lt; B &amp; C"));
  const out = renderTitle({ text: "Başlık", style: "boxed", width: 640, height: 360 }, join(work, "titles"));
  const png = readFileSync(out.path);
  assert.equal(png.toString("ascii", 1, 4), "PNG");
  assert.equal(png.readUInt32BE(16), 640);
  assert.equal(png.readUInt32BE(20), 360);
  assert.throws(() => renderTitle({ text: "  " }, work), /no text/);
});

test("media tools need the helper; at most 20 strict tools go to the API", () => {
  const names = (caps, opts) => TOOLS.getTools(caps, opts).map((t) => t.name);
  assert.ok(!names({}).includes("find_silences"));
  assert.ok(names({ media: true }).includes("find_silences"));
  assert.ok(!names({ frames: true }).includes("contact_sheet"));
  assert.ok(names({ sheet: true }).includes("contact_sheet"));
  assert.ok(names({}).includes("detect_shots"), "shot detection falls back to edit points");
  assert.ok(!names({ effects: true }).includes("add_title"));
  assert.ok(names({ titles: true }).includes("add_title"));
  const all = { razor: true, frames: true, transcript: true, media: true, whisper: true, sheet: true, effects: true, transitions: true, titles: true };
  const api = TOOLS.getApiTools(all);
  assert.ok(api.filter((t) => t.strict).length <= 20);
  for (const t of api) assert.equal(!!t.strict, TOOLS.WRITE_TOOLS.includes(t.name), t.name);
  const readOnly = names(all, { readOnly: true });
  for (const n of readOnly) assert.ok(!TOOLS.WRITE_TOOLS.includes(n), `${n} must not be offered in suggestion mode`);
  for (const n of TOOLS.TOOLS.map((t) => t.name)) {
    assert.ok(TOOLS.WRITE_TOOLS.includes(n) || TOOLS.READ_TOOLS.includes(n) || n === "move_playhead", `${n} is neither read nor write`);
  }
});
