// Media helper: ffmpeg and whisper.cpp jobs requested by the Premiere panel.
//
// The panel cannot start programs (UXP has no process API), so it asks the
// helper to analyse source media files. All times here are in seconds of the
// SOURCE file; the panel converts them to sequence time.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { renderTitle } from "./titles.js";
import { TemplateLibrary } from "./mogrt.js";

const JOB_TIMEOUT_MS = 10 * 60 * 1000;

/** Finds a program: an explicit path from the config, else the first name on PATH that runs. */
export function findProgram(configured, names, versionArg = "-version") {
  const candidates = configured ? [configured, ...names] : names;
  for (const name of candidates) {
    try {
      const r = spawnSync(name, [versionArg], { stdio: "ignore", timeout: 10_000, windowsHide: true });
      if (r.error) continue;
      if (r.status === 0 || r.status === 1) return name;
    } catch {
      /* try the next one */
    }
  }
  return null;
}

/** Runs a program and resolves with { code, stdout, stderr }. */
function run(program, args, { timeoutMs = JOB_TIMEOUT_MS, signal } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`${program} took longer than ${Math.round(timeoutMs / 1000)} s`));
    }, timeoutMs);
    const onAbort = () => child.kill();
    signal?.addEventListener("abort", onAbort);
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve({ code, stdout, stderr });
    });
  });
}

function checkRange(from, to) {
  if (!(Number.isFinite(from) && Number.isFinite(to) && from >= 0 && to > from)) {
    throw new Error(`Invalid source range ${from}..${to}`);
  }
}

function checkFile(path) {
  if (typeof path !== "string" || !path) throw new Error("No media path given.");
  if (!existsSync(path)) throw new Error(`Media file not found: ${path}`);
}

const round = (n) => Math.round(n * 1000) / 1000;

export class Media {
  constructor(config = {}) {
    this.config = config;
    this.ffmpeg = findProgram(config.ffmpegPath, ["ffmpeg"]);
    this.whisper = findProgram(config.whisperPath, ["whisper-cli", "whisper-cpp"], "--help");
    this.whisperModel = config.whisperModel && existsSync(config.whisperModel) ? config.whisperModel : null;
    this.templates = config.configDir ? new TemplateLibrary(config.configDir, config.defaultTemplate) : null;
  }

  requireTemplates() {
    if (!this.templates) throw new Error("Template library is not available.");
    return this.templates;
  }

  info() {
    return {
      ffmpeg: !!this.ffmpeg,
      whisper: !!(this.ffmpeg && this.whisper && this.whisperModel),
      titles: true,
      templates: !!this.templates,
    };
  }

  requireFfmpeg() {
    if (!this.ffmpeg) throw new Error("ffmpeg is not installed on this computer. Run the installer again and choose to install ffmpeg.");
  }

  /** Scene changes in [from, to): returns { cuts: [seconds] } in source time. */
  async scenes({ path, from, to, threshold = 0.3 }, signal) {
    this.requireFfmpeg();
    checkFile(path);
    checkRange(from, to);
    const t = Math.min(0.9, Math.max(0.05, Number(threshold) || 0.3));
    const args = ["-hide_banner", "-nostats", "-ss", String(from), "-t", String(round(to - from)), "-i", path, "-an", "-sn",
      "-vf", `scale=320:-2,select='gt(scene,${t})',showinfo`, "-f", "null", "-"];
    const { code, stderr } = await run(this.ffmpeg, args, { signal });
    if (code !== 0) throw new Error("ffmpeg scene detection failed: " + stderr.split("\n").slice(-4).join(" "));
    const cuts = [];
    for (const m of stderr.matchAll(/pts_time:([0-9.]+)/g)) cuts.push(round(from + parseFloat(m[1])));
    return { cuts };
  }

  /** Silent parts in [from, to): returns { silences: [{ start, end }] } in source time. */
  async silences({ path, from, to, thresholdDb = -35, minDuration = 0.5 }, signal) {
    this.requireFfmpeg();
    checkFile(path);
    checkRange(from, to);
    const args = ["-hide_banner", "-nostats", "-ss", String(from), "-t", String(round(to - from)), "-i", path, "-vn", "-sn",
      "-af", `silencedetect=noise=${Number(thresholdDb)}dB:d=${Math.max(0.05, Number(minDuration) || 0.5)}`, "-f", "null", "-"];
    const { code, stderr } = await run(this.ffmpeg, args, { signal });
    if (code !== 0) throw new Error("ffmpeg silence detection failed: " + stderr.split("\n").slice(-4).join(" "));
    const silences = [];
    let start = null;
    for (const line of stderr.split("\n")) {
      const s = line.match(/silence_start: (-?[0-9.]+)/);
      if (s) start = Math.max(0, parseFloat(s[1]));
      const e = line.match(/silence_end: ([0-9.]+)/);
      if (e && start !== null) {
        silences.push({ start: round(from + start), end: round(from + parseFloat(e[1])) });
        start = null;
      }
    }
    // Silence that runs to the end of the range has no silence_end line.
    if (start !== null) silences.push({ start: round(from + start), end: round(to) });
    return { silences };
  }

  /** Tiles still images (paths exported by the panel) into one JPEG grid. Returns base64. */
  async contactSheet({ frames, columns, rows, width = 1280 }, signal) {
    this.requireFfmpeg();
    if (!Array.isArray(frames) || !frames.length) throw new Error("No frames given.");
    frames.forEach(checkFile);
    const cols = Math.max(1, Math.min(8, columns | 0));
    const rws = Math.max(1, Math.min(8, rows | 0));
    const dir = mkdtempSync(join(tmpdir(), "pcp-sheet-"));
    try {
      const list = join(dir, "frames.txt");
      writeFileSync(list, frames.map((f) => `file '${f.replace(/'/g, "'\\''")}'\nduration 1`).join("\n") + "\n");
      const out = join(dir, "sheet.jpg");
      const cell = Math.floor(width / cols);
      const args = ["-hide_banner", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", list,
        "-vf", `scale=${cell}:-2,tile=${cols}x${rws}:padding=4:color=black`, "-frames:v", "1", "-q:v", "4", "-y", out];
      const { code, stderr } = await run(this.ffmpeg, args, { signal });
      if (code !== 0 || !existsSync(out)) throw new Error("ffmpeg could not build the contact sheet: " + stderr.trim().slice(-300));
      return { image: readFileSync(out).toString("base64"), mediaType: "image/jpeg" };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  /**
   * Speech to text with whisper.cpp for [from, to) of a media file.
   * Returns { words: [{ text, start, end }] } in source time.
   */
  async whisperTranscribe({ path, from, to, language = "auto" }, signal) {
    this.requireFfmpeg();
    if (!this.whisper || !this.whisperModel) {
      throw new Error("Whisper is not set up. Run the installer again and choose to install Whisper, or use the Premiere transcript.");
    }
    checkFile(path);
    checkRange(from, to);
    const dir = mkdtempSync(join(tmpdir(), "pcp-whisper-"));
    try {
      const wav = join(dir, "audio.wav");
      const extract = await run(this.ffmpeg, ["-hide_banner", "-loglevel", "error", "-ss", String(from), "-t", String(round(to - from)), "-i", path,
        "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "-y", wav], { signal });
      if (extract.code !== 0) throw new Error("ffmpeg could not extract the audio: " + extract.stderr.trim().slice(-300));
      const base = join(dir, "out");
      const lang = /^[a-z]{2}$/.test(language) ? language : "auto";
      const res = await run(this.whisper, ["-m", this.whisperModel, "-f", wav, "-l", lang, "-ml", "1", "-sow", "-oj", "-of", base, "-np"], { signal });
      if (res.code !== 0 || !existsSync(base + ".json")) throw new Error("whisper failed: " + (res.stderr || res.stdout).trim().slice(-300));
      return { words: parseWhisperJson(readFileSync(base + ".json", "utf8"), from) };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  async run(op, args, signal) {
    switch (op) {
      case "info":
        return this.info();
      case "scenes":
        return this.scenes(args, signal);
      case "silences":
        return this.silences(args, signal);
      case "contact_sheet":
        return this.contactSheet(args, signal);
      case "whisper":
        return this.whisperTranscribe(args, signal);
      case "title": {
        // Titles are kept next to the project when the panel says where it is,
        // so the project still finds them after a move.
        const dir = typeof args.dir === "string" && isAbsolute(args.dir) ? args.dir : join(this.config.titlesDir || tmpdir(), "titles");
        return renderTitle(args, dir);
      }
      case "template_list":
        return this.requireTemplates().list(args.project);
      case "template_add":
        return this.requireTemplates().add(args);
      case "template_remove":
        return this.requireTemplates().remove(args.id);
      case "template_assign":
        return this.requireTemplates().assign(args.project, args.id || null);
      case "mogrt_title": {
        const dir = typeof args.dir === "string" && isAbsolute(args.dir) ? args.dir : join(this.config.titlesDir || tmpdir(), "titles");
        return this.requireTemplates().makeTitle(args.project, args, dir);
      }
      default:
        throw new Error(`Unknown media operation: ${op}`);
    }
  }
}

/** Parses whisper.cpp `-oj` output (with -ml 1) into words with source times. */
export function parseWhisperJson(text, offsetSeconds = 0) {
  const data = JSON.parse(text);
  const words = [];
  for (const item of data.transcription || []) {
    const word = String(item.text || "").trim();
    if (!word || /^\[.*\]$/.test(word)) continue; // skip [BLANK_AUDIO] and similar
    const off = item.offsets || {};
    words.push({ text: word, start: round(offsetSeconds + (off.from || 0) / 1000), end: round(offsetSeconds + (off.to || 0) / 1000) });
  }
  return words;
}
