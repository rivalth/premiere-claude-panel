/*
 * Subscription mode: WebSocket client for the local Node helper.
 *
 * Protocol (JSON messages):
 *   panel  -> helper  {type:"hello", token, capabilities, version}
 *   helper -> panel   {type:"ready", account?}            auth accepted
 *   panel  -> helper  {type:"chat", text, model, effort, capabilities, readOnly}
 *   helper -> panel   {type:"text", text}
 *   helper -> panel   {type:"tool_call", callId, name, input}
 *   panel  -> helper  {type:"tool_result", callId, content, isError}
 *   helper -> panel   {type:"done"} | {type:"error", message}
 *   panel  -> helper  {type:"reset"} | {type:"cancel"}
 *   panel  -> helper  {type:"media", callId, op, args}      ffmpeg / Whisper / titles
 *   helper -> panel   {type:"media_result", callId, ok, result | error}
 *
 * In API key mode the panel still connects (when a token is known) only for
 * the media jobs; chat then goes straight to the API.
 *
 * Exposes globalThis.PCP_BRIDGE = { HelperBridge }.
 */
(function (root) {
  "use strict";

  const PROTOCOL_VERSION = 1;

  class HelperBridge {
    /**
     * @param {object} opts
     * @param {number} opts.port
     * @param {string} opts.token
     * @param {(status:string, detail?:string)=>void} opts.onStatus
     */
    constructor(opts) {
      this.port = opts.port;
      this.token = opts.token;
      this.onStatus = opts.onStatus || function () {};
      this.ws = null;
      this.ready = false;
      this.turn = null; // { env, resolve, reject }
      this.closedByUser = false;
      this.retryTimer = null;
      this.capabilities = {};
      this.media = null; // { ffmpeg, whisper, titles } from the helper
      this.pending = {}; // media callId -> { resolve, reject, timer }
      this.nextId = 1;
    }

    connect(capabilities) {
      this.capabilities = capabilities || {};
      this.closedByUser = false;
      this.open();
    }

    open() {
      clearTimeout(this.retryTimer);
      this.ready = false;
      this.onStatus("connecting");
      let ws;
      try {
        ws = new WebSocket("ws://127.0.0.1:" + this.port);
      } catch (e) {
        this.onStatus("error", String(e && e.message ? e.message : e));
        this.scheduleRetry();
        return;
      }
      this.ws = ws;
      ws.onopen = () => {
        this.send({ type: "hello", token: this.token, capabilities: this.capabilities, version: PROTOCOL_VERSION });
      };
      ws.onmessage = (event) => {
        let msg;
        try {
          msg = JSON.parse(event.data);
        } catch (e) {
          return;
        }
        this.handle(msg);
      };
      ws.onerror = () => {
        /* onclose follows */
      };
      ws.onclose = (event) => {
        const wasReady = this.ready;
        this.ready = false;
        this.ws = null;
        this.media = null;
        if (this.turn) {
          this.turn.reject(new Error("The connection to the helper was lost."));
          this.turn = null;
        }
        Object.keys(this.pending).forEach((id) => {
          clearTimeout(this.pending[id].timer);
          this.pending[id].reject(new Error("The connection to the helper was lost."));
        });
        this.pending = {};
        if (event && event.code === 4001) {
          this.onStatus("error", "The helper rejected the pairing token. Copy the token the helper printed into Settings.");
          return;
        }
        if (this.closedByUser) {
          this.onStatus("disconnected");
          return;
        }
        this.onStatus("error", wasReady ? "Helper disconnected. Reconnecting..." : "Helper not reachable on port " + this.port + ". Is it running?");
        this.scheduleRetry();
      };
    }

    scheduleRetry() {
      clearTimeout(this.retryTimer);
      this.retryTimer = setTimeout(() => {
        if (!this.closedByUser) this.open();
      }, 3000);
    }

    close() {
      this.closedByUser = true;
      clearTimeout(this.retryTimer);
      if (this.ws) this.ws.close();
    }

    send(obj) {
      if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj));
    }

    async handle(msg) {
      switch (msg.type) {
        case "ready":
          this.ready = true;
          this.media = msg.media || null;
          this.onStatus("connected", msg.info || "");
          break;
        case "text":
          if (this.turn) this.turn.env.onText(msg.text);
          break;
        case "tool_call": {
          if (!this.turn) {
            this.send({ type: "tool_result", callId: msg.callId, content: "No active request in the panel.", isError: true });
            return;
          }
          let out;
          try {
            out = await this.turn.env.runTool(msg.name, msg.input || {});
          } catch (e) {
            out = { content: String(e && e.message ? e.message : e), isError: true };
          }
          this.send({ type: "tool_result", callId: msg.callId, content: out.content, isError: !!out.isError });
          break;
        }
        case "media_result": {
          const job = this.pending[msg.callId];
          if (!job) return;
          delete this.pending[msg.callId];
          clearTimeout(job.timer);
          if (msg.ok) job.resolve(msg.result);
          else job.reject(new Error(msg.error || "Media job failed"));
          break;
        }
        case "done":
          if (this.turn) {
            this.turn.resolve();
            this.turn = null;
          }
          break;
        case "error":
          if (this.turn) {
            this.turn.reject(new Error(msg.message || "Helper error"));
            this.turn = null;
          } else {
            this.onStatus("error", msg.message || "Helper error");
          }
          break;
      }
    }

    /** Same shape as ApiSession.send(): resolves when Claude is done. */
    sendChat(text, env) {
      if (!this.ready) return Promise.reject(new Error("Not connected to the helper. Start it and check Settings."));
      if (this.turn) return Promise.reject(new Error("A request is already running."));
      return new Promise((resolve, reject) => {
        this.turn = { env: env, resolve: resolve, reject: reject };
        this.send({
          type: "chat",
          text: text,
          model: env.model,
          effort: env.effort,
          capabilities: env.capabilities,
          // Suggestion mode: read-only tools, separate one-shot session.
          readOnly: !!env.readOnly,
        });
      });
    }

    /** Runs an ffmpeg / Whisper / title job in the helper. */
    mediaRequest(op, args, timeoutMs) {
      if (!this.ready) return Promise.reject(new Error("The helper is not connected."));
      const callId = "m" + this.nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          delete this.pending[callId];
          reject(new Error("The helper did not answer in time (" + op + ")."));
        }, timeoutMs || 15 * 60 * 1000);
        this.pending[callId] = { resolve: resolve, reject: reject, timer: timer };
        this.send({ type: "media", callId: callId, op: op, args: args || {} });
      });
    }

    reset() {
      this.send({ type: "reset" });
    }

    cancel() {
      this.send({ type: "cancel" });
    }
  }

  root.PCP_BRIDGE = { HelperBridge: HelperBridge };
})(globalThis);
