/*
 * API key mode: the panel talks to the Claude Messages API directly and runs
 * the tool loop itself.
 *
 * Raw fetch is used instead of the SDK because the UXP runtime is neither
 * Node nor a full browser; fetch is the one HTTP client it documents.
 *
 * Exposes globalThis.PCP_API = { ApiSession }.
 */
(function (root) {
  "use strict";

  const API_URL = "https://api.anthropic.com/v1/messages";
  const API_VERSION = "2026-10-21";
  const MAX_TOOL_ROUNDS = 25;

  /** Converts the panel's tool output into Messages API tool_result content. */
  function toApiContent(content) {
    if (!Array.isArray(content)) return String(content);
    return content.map(function (part) {
      if (part.type === "image") {
        return { type: "image", source: { type: "base64", media_type: part.mediaType, data: part.data } };
      }
      return { type: "text", text: String(part.text) };
    });
  }

  class ApiSession {
    /**
     * @param {object} opts
     * @param {string} opts.apiKey
     * @param {string} opts.model e.g. "claude-opus-5-5"
     * @param {string} opts.effort "low" | "medium" | "high"
     */
    constructor(opts) {
      this.apiKey = opts.apiKey;
      this.model = opts.model;
      this.effort = opts.effort || "medium";
      this.messages = [];
      this.cancelled = false;
    }

    reset() {
      this.messages = [];
    }

    cancel() {
      this.cancelled = true;
    }

    async request(system, tools) {
      const body = {
        model: this.model,
        max_tokens: 16000,
        system: system,
        tools: tools,
        tool_choice: { type: "auto" },
        thinking: { type: "adaptive" },
        output_config: { effort: this.effort },
        // Prompt caching for the stable prefix (tools + system + history).
        cache_control: { type: "ephemeral" },
        // On a policy decline, retry server-side on the recommended model.
        fallbacks: "default",
        messages: this.messages,
      };
      let res;
      try {
        res = await fetch(API_URL, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-api-key": this.apiKey,
            "anthropic-version": API_VERSION,
            "anthropic-beta": "server-side-fallback-2026-07-01",
            "anthropic-dangerous-direct-browser-access": "true",
          },
          body: JSON.stringify(body),
        });
      } catch (e) {
        throw new Error("Could not reach api.anthropic.com: " + (e && e.message ? e.message : e));
      }
      const text = await res.text();
      let data;
      try {
        data = JSON.parse(text);
      } catch (e) {
        throw new Error("Unexpected API response (" + res.status + "): " + text.slice(0, 300));
      }
      if (!res.ok) {
        const msg = data && data.error ? data.error.type + ": " + data.error.message : "HTTP " + res.status;
        if (res.status === 401) throw new Error("API key was rejected (" + msg + "). Check it in Settings.");
        if (res.status === 429) throw new Error("Rate limited, try again in a moment (" + msg + ").");
        throw new Error(msg);
      }
      return data;
    }

    /**
     * Sends a user message and runs the tool loop until Claude stops.
     * @param {string} userText
     * @param {object} env
     * @param {string} env.system
     * @param {Array} env.tools
     * @param {(text:string)=>void} env.onText
     * @param {(name:string, input:object)=>Promise<{content:string,isError:boolean}>} env.runTool
     */
    async send(userText, env) {
      this.cancelled = false;
      const startLength = this.messages.length;
      this.messages.push({ role: "user", content: [{ type: "text", text: userText }] });
      const system = [{ type: "text", text: env.system }];

      try {
        for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
          if (this.cancelled) throw new Error("Stopped.");
          const response = await this.request(system, env.tools);

          if (response.stop_reason === "refusal") {
            // Drop this exchange so the conversation can continue cleanly.
            this.messages.length = startLength;
            const why = response.stop_details && response.stop_details.explanation ? " " + response.stop_details.explanation : "";
            env.onText("The request was declined." + why);
            return;
          }

          // Keep the assistant content exactly as returned (thinking blocks included).
          this.messages.push({ role: "assistant", content: response.content });

          response.content.forEach(function (block) {
            if (block.type === "text" && block.text) env.onText(block.text);
          });

          const toolUses = response.content.filter(function (b) {
            return b.type === "tool_use";
          });

          if (response.stop_reason === "max_tokens" && toolUses.length) {
            // A tool call may be cut off; do not run it.
            this.messages.length = startLength;
            throw new Error("The reply was cut off before the edit was complete. Try a smaller request.");
          }
          if (response.stop_reason !== "tool_use" || !toolUses.length) return;

          // Run tools one after another: Premiere edits must not overlap.
          const results = [];
          for (const use of toolUses) {
            if (this.cancelled) {
              results.push({ type: "tool_result", tool_use_id: use.id, content: "Stopped by the user.", is_error: true });
              continue;
            }
            const out = await env.runTool(use.name, use.input || {});
            results.push({ type: "tool_result", tool_use_id: use.id, content: toApiContent(out.content), is_error: !!out.isError });
          }
          this.messages.push({ role: "user", content: results });
        }
        env.onText("Stopped after " + MAX_TOOL_ROUNDS + " tool rounds. Send another message to continue.");
      } catch (e) {
        // Roll back this exchange so the history never ends in an unanswered
        // tool call. Edits already applied in Premiere stay (undo with Ctrl/Cmd+Z).
        this.messages.length = startLength;
        throw e;
      }
    }
  }

  root.PCP_API = { ApiSession: ApiSession };
})(globalThis);
