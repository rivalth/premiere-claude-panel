#!/usr/bin/env node
// Subscription mode helper.
//
// Runs the Claude Agent SDK with the Claude login on this computer and exposes
// the Premiere tools to it as an in-process MCP server. The tools themselves
// run in the Premiere panel: each tool call is forwarded to the panel over a
// WebSocket on 127.0.0.1 and the panel's result is returned to Claude.
//
// PERSONAL USE ONLY. Using a Claude subscription through the Agent SDK is
// meant for your own use on your own computer. Products or services built on
// this project must use API key mode. See the README.

import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { timingSafeEqual, randomUUID } from "node:crypto";
import { WebSocketServer } from "ws";
import { query, tool, createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { loadConfig, CONFIG_DIR, CONFIG_FILE, WORK_DIR } from "./config.js";
import { toZodShape } from "./schema.js";
import { Media } from "./media.js";

const require = createRequire(import.meta.url);
const TOOLS = require("../../plugin/src/tools.js");
const pkg = require("../package.json");

const PROTOCOL_VERSION = 1;
// Transcription and ffmpeg jobs on long clips can take minutes.
const TOOL_TIMEOUT_MS = 15 * 60 * 1000;
const HELLO_TIMEOUT_MS = 5_000;
const SERVER_NAME = "premiere";

const argv = process.argv.slice(2);
const args = new Set(argv);

// --log-file <path>: append output to a file (used when started at login
// without a console window by the installer).
const logFileIndex = argv.indexOf("--log-file");
if (logFileIndex !== -1 && argv[logFileIndex + 1]) {
  const { createWriteStream } = await import("node:fs");
  const stream = createWriteStream(argv[logFileIndex + 1], { flags: "a" });
  const write = (...parts) => stream.write(parts.map(String).join(" ") + "\n");
  console.log = write;
  console.error = write;
}
const config = loadConfig({ rotateToken: args.has("--rotate-token") });

if (args.has("--print-token")) {
  console.log(config.token);
  process.exit(0);
}

// A default title template ships in helper/templates/ once one has been made in Premiere.
const DEFAULT_TEMPLATE = fileURLToPath(new URL("../templates/default-title.mogrt", import.meta.url));
const media = new Media({ ...config, titlesDir: WORK_DIR, configDir: CONFIG_DIR, defaultTemplate: DEFAULT_TEMPLATE });
if (args.has("--check")) {
  console.log(JSON.stringify({ ffmpeg: media.ffmpeg, whisper: media.whisper, whisperModel: media.whisperModel }, null, 2));
  process.exit(0);
}

function log(...parts) {
  console.log(new Date().toLocaleTimeString(), ...parts);
}

function tokensMatch(given) {
  if (typeof given !== "string") return false;
  const a = Buffer.from(given);
  const b = Buffer.from(config.token);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Converts panel tool output into MCP CallToolResult content. */
function toMcpContent(content) {
  if (!Array.isArray(content)) return [{ type: "text", text: String(content ?? "") }];
  return content.map((part) =>
    part.type === "image"
      ? { type: "image", data: part.data, mimeType: part.mediaType || "image/jpeg" }
      : { type: "text", text: String(part.text ?? "") }
  );
}

// The environment for the Claude Code process. ANTHROPIC_API_KEY is removed so
// the Agent SDK uses the subscription login instead of billing an API key.
function childEnv() {
  const env = { ...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: `premiere-claude-panel-helper/${pkg.version}` };
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  return env;
}

class PanelConnection {
  constructor(ws) {
    this.ws = ws;
    this.authed = false;
    this.pending = new Map(); // callId -> { resolve, timer }
    this.sessionId = null; // main conversation, resumed across messages
    this.running = null; // { abort: AbortController }
  }

  send(obj) {
    if (this.ws.readyState === this.ws.OPEN) this.ws.send(JSON.stringify(obj));
  }

  /** Forwards a tool call to the panel and waits for its result. */
  callPanel(name, input) {
    const callId = randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(callId);
        resolve({ content: "The Premiere panel did not answer in time.", isError: true });
      }, TOOL_TIMEOUT_MS);
      this.pending.set(callId, { resolve, timer });
      this.send({ type: "tool_call", callId, name, input });
    });
  }

  buildServer(capabilities, readOnly) {
    const defs = TOOLS.getTools(capabilities, { readOnly });
    const tools = defs.map((def) =>
      tool(def.name, def.description, toZodShape(def.input_schema), async (input) => {
        const out = await this.callPanel(def.name, input);
        return { content: toMcpContent(out.content), isError: !!out.isError };
      })
    );
    return {
      server: createSdkMcpServer({ name: SERVER_NAME, version: pkg.version, tools, alwaysLoad: true, timeout: TOOL_TIMEOUT_MS }),
      allowed: defs.map((d) => `mcp__${SERVER_NAME}__${d.name}`),
    };
  }

  async runChat(msg) {
    if (this.running) {
      this.send({ type: "error", message: "A request is already running." });
      return;
    }
    const readOnly = !!msg.readOnly;
    const capabilities = msg.capabilities || {};
    const { server, allowed } = this.buildServer(capabilities, readOnly);
    const abort = new AbortController();
    this.running = { abort };

    const options = {
      abortController: abort,
      cwd: WORK_DIR,
      env: childEnv(),
      model: typeof msg.model === "string" ? msg.model : undefined,
      effort: ["low", "medium", "high"].includes(msg.effort) ? msg.effort : "medium",
      systemPrompt: TOOLS.buildSystemPrompt(capabilities),
      tools: [], // no built-in tools (no shell, no file access)
      mcpServers: { [SERVER_NAME]: server },
      allowedTools: allowed,
      permissionMode: "dontAsk",
      settingSources: [],
      maxTurns: 30,
    };
    if (readOnly) {
      options.persistSession = false; // suggestions stay out of the main conversation
    } else if (this.sessionId) {
      options.resume = this.sessionId;
    }

    log(readOnly ? "suggestion request" : "chat request");
    try {
      for await (const m of query({ prompt: String(msg.text || ""), options })) {
        if (m.type === "system" && m.subtype === "init" && !readOnly) {
          this.sessionId = m.session_id;
        } else if (m.type === "assistant") {
          for (const block of m.message?.content || []) {
            if (block.type === "text" && block.text) this.send({ type: "text", text: block.text });
          }
        } else if (m.type === "result") {
          if (!readOnly && m.session_id) this.sessionId = m.session_id;
          if (m.subtype !== "success") {
            const detail = Array.isArray(m.errors) && m.errors.length ? m.errors.join("; ") : m.subtype;
            this.send({ type: "error", message: `Claude stopped: ${detail}` });
            return;
          }
        }
      }
      this.send({ type: "done" });
    } catch (err) {
      if (abort.signal.aborted) {
        this.send({ type: "done" });
      } else {
        log("error:", err?.message || err);
        this.send({ type: "error", message: explainError(err) });
      }
    } finally {
      this.running = null;
    }
  }

  /** ffmpeg / whisper jobs requested by the panel, in both connection modes. */
  async runMedia(msg) {
    const abort = new AbortController();
    this.mediaAbort = abort;
    log(`media: ${msg.op}`);
    try {
      const result = await media.run(msg.op, msg.args || {}, abort.signal);
      this.send({ type: "media_result", callId: msg.callId, ok: true, result });
    } catch (err) {
      this.send({ type: "media_result", callId: msg.callId, ok: false, error: String(err?.message || err) });
    } finally {
      if (this.mediaAbort === abort) this.mediaAbort = null;
    }
  }

  handle(raw) {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (!this.authed) {
      if (msg.type === "hello" && tokensMatch(msg.token)) {
        this.authed = true;
        clearTimeout(this.helloTimer);
        if (msg.version !== PROTOCOL_VERSION) log(`warning: panel protocol ${msg.version}, helper ${PROTOCOL_VERSION}`);
        this.send({ type: "ready", info: `helper ${pkg.version}`, media: media.info() });
        log("panel connected");
      } else {
        log("rejected a connection with a wrong token");
        this.ws.close(4001, "bad token");
      }
      return;
    }
    switch (msg.type) {
      case "chat":
        this.runChat(msg);
        break;
      case "tool_result": {
        const entry = this.pending.get(msg.callId);
        if (entry) {
          clearTimeout(entry.timer);
          this.pending.delete(msg.callId);
          entry.resolve({ content: msg.content, isError: !!msg.isError });
        }
        break;
      }
      case "media":
        this.runMedia(msg);
        break;
      case "cancel":
        this.running?.abort.abort();
        this.mediaAbort?.abort();
        break;
      case "reset":
        this.sessionId = null;
        break;
    }
  }

  close() {
    this.running?.abort.abort();
    this.mediaAbort?.abort();
    for (const { resolve, timer } of this.pending.values()) {
      clearTimeout(timer);
      resolve({ content: "The panel disconnected.", isError: true });
    }
    this.pending.clear();
  }
}

function explainError(err) {
  const text = String(err?.message || err);
  if (/login|auth|credential|401|unauthori/i.test(text)) {
    return "Claude is not signed in on this computer. Run `claude` in a terminal once and sign in with your Claude account, then try again.";
  }
  return text;
}

const wss = new WebSocketServer({ host: "127.0.0.1", port: config.port, maxPayload: 50 * 1024 * 1024 });
let current = null;

wss.on("connection", (ws) => {
  const conn = new PanelConnection(ws);
  conn.helloTimer = setTimeout(() => {
    if (!conn.authed) ws.close(4001, "no hello");
  }, HELLO_TIMEOUT_MS);
  ws.on("message", (data) => {
    const wasAuthed = conn.authed;
    conn.handle(data);
    if (!wasAuthed && conn.authed) {
      // One panel at a time: a new authenticated panel replaces the old one.
      if (current && current !== conn) current.ws.close(1000, "replaced");
      current = conn;
    }
  });
  ws.on("close", () => {
    clearTimeout(conn.helloTimer);
    conn.close();
    if (current === conn) current = null;
  });
});

wss.on("listening", () => {
  console.log("");
  console.log("  Premiere Claude Panel helper " + pkg.version);
  console.log("  Listening on ws://127.0.0.1:" + config.port);
  console.log("  Pairing token: " + config.token);
  console.log("  (Paste the token into the panel: Settings > Subscription > Pairing token)");
  console.log("  Settings file: " + CONFIG_FILE);
  const m = media.info();
  console.log("  Media tools: ffmpeg " + (m.ffmpeg ? "found" : "not found") + ", Whisper " + (m.whisper ? "ready" : "not set up"));
  console.log("");
  console.log("  Personal use only: this mode uses your own Claude subscription.");
  console.log("  Leave this window open while you use the panel. Ctrl+C to stop.");
  console.log("");
  if (process.env.ANTHROPIC_API_KEY) {
    console.log("  Note: ANTHROPIC_API_KEY is set but ignored here; the helper uses your Claude login.");
  }
});

wss.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(`Port ${config.port} is already in use. Is the helper already running? Set another port with PCP_PORT or in ${CONFIG_FILE}.`);
  } else {
    console.error(err);
  }
  process.exit(1);
});
