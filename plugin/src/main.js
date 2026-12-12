/*
 * Panel UI: chat, settings and the glue between the two connection modes and
 * the Premiere adapter.
 */
(function () {
  "use strict";

  const TOOLS = globalThis.PCP_TOOLS;
  const PREMIERE = globalThis.PCP_PREMIERE;
  const I18N = globalThis.PCP_I18N;
  const t = I18N.t;

  const $ = function (id) {
    return document.getElementById(id);
  };

  const KEY_SECRET_API = "pcp.apiKey";
  const KEY_SECRET_TOKEN = "pcp.helperToken";
  const KEY_SETTINGS = "pcp.settings";

  const DEFAULTS = { mode: "api", model: "claude-opus-5-5", effort: "medium", port: 8765, suggest: false };

  // Suggestion mode timing.
  const POLL_MS = 4000; // how often the timeline is checked
  const SETTLE_MS = 8000; // wait until the user has stopped editing
  const MIN_GAP_MS = 90000; // at most one suggestion per this interval

  const state = {
    settings: Object.assign({}, DEFAULTS),
    apiKey: "",
    token: "",
    apiSession: null,
    bridge: null,
    busy: false,
    capabilities: { razor: false, frames: false },
    suggest: { baseline: null, lastKey: null, changedAt: 0, lastRun: 0, timer: null },
  };

  // ---------- storage ----------

  function secureStorage() {
    try {
      return require("uxp").storage.secureStorage;
    } catch (e) {
      return null;
    }
  }

  function bytesToString(value) {
    if (!value) return "";
    if (typeof value === "string") return value;
    const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
    let s = "";
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return s;
  }

  async function readSecret(key) {
    const store = secureStorage();
    if (!store) return localStorage.getItem(key) || "";
    try {
      return bytesToString(await store.getItem(key));
    } catch (e) {
      return "";
    }
  }

  async function writeSecret(key, value) {
    const store = secureStorage();
    if (!store) {
      localStorage.setItem(key, value);
      return;
    }
    if (value) await store.setItem(key, value);
    else await store.removeItem(key);
  }

  /**
   * Reads the pairing token and port the helper saved in the user's home
   * folder, so the user does not have to copy the token by hand.
   * Needs localFileSystem "fullAccess"; returns null when not possible.
   */
  async function readHelperConfig() {
    try {
      const home = require("os").homedir();
      if (!home) return null;
      const sep = home.indexOf("\\") !== -1 ? "\\" : "/";
      const path = home + sep + ".premiere-claude-panel" + sep + "helper.json";
      const text = await require("fs").readFile(path, { encoding: "utf-8" });
      const config = JSON.parse(text);
      return config && config.token ? config : null;
    } catch (e) {
      return null;
    }
  }

  async function autoFillToken() {
    const config = await readHelperConfig();
    if (!config) {
      $("saveNote").textContent = t("settings.tokenNotFound");
      return false;
    }
    $("token").value = config.token;
    if (config.port) $("port").value = String(config.port);
    $("saveNote").textContent = t("settings.tokenFound");
    return true;
  }

  function loadSettings() {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY_SETTINGS) || "{}");
      state.settings = Object.assign({}, DEFAULTS, saved);
    } catch (e) {
      state.settings = Object.assign({}, DEFAULTS);
    }
  }

  // ---------- chat rendering ----------

  function scrollDown() {
    const chat = $("chat");
    chat.scrollTop = chat.scrollHeight;
  }

  function addBubble(kind, text) {
    const el = document.createElement("div");
    el.className = "msg msg-" + kind;
    el.textContent = text;
    $("chat").appendChild(el);
    scrollDown();
    return el;
  }

  function addToolLine(name, input) {
    const el = document.createElement("div");
    el.className = "msg msg-tool";
    const summary = summarizeInput(input);
    el.textContent = (TOOLS.WRITE_TOOLS.indexOf(name) !== -1 ? "✎ " : "• ") + name + (summary ? "  " + summary : "");
    $("chat").appendChild(el);
    scrollDown();
    return el;
  }

  function summarizeInput(input) {
    try {
      const s = JSON.stringify(input);
      if (!s || s === "{}") return "";
      return s.length > 140 ? s.slice(0, 137) + "..." : s;
    } catch (e) {
      return "";
    }
  }

  function askConfirm(toolName, input) {
    return new Promise(function (resolve) {
      const card = document.createElement("div");
      card.className = "msg msg-confirm";
      const p = document.createElement("div");
      p.textContent = t("msg.confirm", { tool: toolName });
      const detail = document.createElement("div");
      detail.className = "hint";
      detail.textContent = summarizeInput(input);
      const row = document.createElement("div");
      row.className = "row";
      const yes = document.createElement("button");
      yes.className = "primary";
      yes.textContent = t("btn.confirm");
      const no = document.createElement("button");
      no.className = "ghost";
      no.textContent = t("btn.cancel");
      const done = function (answer) {
        yes.disabled = true;
        no.disabled = true;
        card.classList.add(answer ? "confirmed" : "declined");
        resolve(answer);
      };
      yes.addEventListener("click", function () {
        done(true);
      });
      no.addEventListener("click", function () {
        done(false);
      });
      row.appendChild(yes);
      row.appendChild(no);
      card.appendChild(p);
      card.appendChild(detail);
      card.appendChild(row);
      $("chat").appendChild(card);
      scrollDown();
    });
  }

  function setStatus(kind, text) {
    const el = $("status");
    el.className = "status status-" + kind;
    el.textContent = text;
  }

  function setBusy(busy) {
    state.busy = busy;
    $("btnSend").disabled = busy;
    $("btnStop").classList.toggle("hidden", !busy);
    if (busy) setStatus("working", t("status.working"));
    else refreshStatus();
  }

  function refreshStatus() {
    if (state.settings.mode === "subscription") {
      if (state.bridge && state.bridge.ready) setStatus("ok", t("status.connected"));
      else setStatus("idle", t("status.disconnected"));
    } else {
      setStatus("idle", t("status.idle"));
    }
  }

  // ---------- tools ----------

  /** Runs one tool call from Claude and returns { content, isError }. */
  async function runTool(name, input) {
    const line = addToolLine(name, input);
    if (TOOLS.CONFIRM_TOOLS.indexOf(name) !== -1) {
      const ok = await askConfirm(name, input);
      if (!ok) {
        line.classList.add("tool-error");
        return { content: "The user declined this edit. Do not retry it unless they ask.", isError: true };
      }
    }
    try {
      const result = await PREMIERE.executeTool(name, input);
      line.classList.add("tool-ok");
      if (result && Array.isArray(result.__content)) return { content: result.__content, isError: false };
      return { content: JSON.stringify(result), isError: false };
    } catch (e) {
      const message = e && e.message ? e.message : String(e);
      line.classList.add("tool-error");
      line.textContent += "  ⚠ " + message;
      return { content: "Error: " + message, isError: true };
    }
  }

  /** Premiere's own features plus what the connected helper offers. */
  function helperMedia() {
    return state.bridge && state.bridge.ready && state.bridge.media ? state.bridge.media : {};
  }

  async function refreshCapabilities() {
    const caps = await PREMIERE.getCapabilities();
    const m = helperMedia();
    caps.media = !!m.ffmpeg;
    caps.whisper = !!m.whisper;
    caps.titles = !!m.titles;
    caps.sheet = !!(caps.frames && m.ffmpeg);
    state.capabilities = caps;
    const notes = [caps.razor ? t("cap.razor.on") : t("cap.razor.off")];
    notes.push(caps.media ? t("cap.media.on") : t("cap.media.off"));
    notes.push(caps.whisper ? t("cap.whisper.on") : t("cap.whisper.off"));
    $("capNote").textContent = notes.join(" ");
  }

  // ---------- connection modes ----------

  function ensureApiSession() {
    if (!state.apiSession) {
      state.apiSession = new globalThis.PCP_API.ApiSession({
        apiKey: state.apiKey,
        model: state.settings.model,
        effort: state.settings.effort,
      });
    }
    state.apiSession.apiKey = state.apiKey;
    state.apiSession.model = state.settings.model;
    state.apiSession.effort = state.settings.effort;
    return state.apiSession;
  }

  /**
   * The helper is used in both modes: for chat in subscription mode, and for
   * ffmpeg / Whisper / titles in API key mode when it is running.
   */
  function connectBridge() {
    if (state.bridge) state.bridge.close();
    state.bridge = null;
    globalThis.PCP_MEDIA = null;
    globalThis.PCP_MEDIA_INFO = null;
    if (!state.token) {
      refreshStatus();
      return;
    }
    const subscription = state.settings.mode === "subscription";
    const bridge = new globalThis.PCP_BRIDGE.HelperBridge({
      port: Number(state.settings.port) || DEFAULTS.port,
      token: state.token,
      onStatus: function (status, detail) {
        if (status === "connected") {
          globalThis.PCP_MEDIA = function (op, args) {
            return bridge.mediaRequest(op, args);
          };
          globalThis.PCP_MEDIA_INFO = bridge.media || {};
          if (!$("settings").classList.contains("hidden")) refreshTemplates();
        } else if (status !== "connecting") {
          globalThis.PCP_MEDIA = null;
          globalThis.PCP_MEDIA_INFO = null;
        }
        refreshCapabilities().catch(function () {});
        // In API key mode the helper is optional; its state shows in Settings only.
        if (state.busy || !subscription) return;
        if (status === "connected") setStatus("ok", t("status.connected"));
        else if (status === "connecting") setStatus("idle", t("status.connecting"));
        else if (status === "error") setStatus("error", detail || t("status.error"));
        else setStatus("idle", t("status.disconnected"));
      },
    });
    state.bridge = bridge;
    bridge.connect(state.capabilities);
  }

  async function send() {
    const text = $("input").value.trim();
    if (!text || state.busy) return;

    if (state.settings.mode === "api" && !state.apiKey) {
      addBubble("system", t("msg.needKey"));
      toggleSettings(true);
      return;
    }
    if (state.settings.mode === "subscription" && !state.token) {
      addBubble("system", t("msg.needToken"));
      toggleSettings(true);
      return;
    }

    $("input").value = "";
    addBubble("user", text);
    setBusy(true);
    await refreshCapabilities();

    const env = {
      system: TOOLS.buildSystemPrompt(state.capabilities),
      tools: TOOLS.getApiTools(state.capabilities),
      capabilities: state.capabilities,
      model: state.settings.model,
      effort: state.settings.effort,
      onText: function (chunk) {
        addBubble("assistant", chunk);
      },
      runTool: runTool,
    };

    try {
      if (state.settings.mode === "subscription") {
        if (!state.bridge) connectBridge();
        await state.bridge.sendChat(text, env);
      } else {
        await ensureApiSession().send(text, env);
      }
    } catch (e) {
      addBubble("error", e && e.message ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  // ---------- suggestion mode ----------

  async function snapshotTimeline() {
    try {
      const fp = await PREMIERE.getTimelineFingerprint();
      state.suggest.baseline = fp;
      state.suggest.lastKey = fp ? fp.key : null;
      state.suggest.changedAt = 0;
    } catch (e) {
      /* no project open */
    }
  }

  async function pollTimeline() {
    const sg = state.suggest;
    if (!state.settings.suggest || state.busy) return;
    let fp;
    try {
      fp = await PREMIERE.getTimelineFingerprint();
    } catch (e) {
      return;
    }
    if (!fp) return;
    if (!sg.baseline) {
      sg.baseline = fp;
      sg.lastKey = fp.key;
      return;
    }
    if (fp.key !== sg.lastKey) {
      sg.lastKey = fp.key;
      sg.changedAt = Date.now();
      return;
    }
    const settled = sg.changedAt && Date.now() - sg.changedAt >= SETTLE_MS;
    if (settled && fp.key !== sg.baseline.key && Date.now() - sg.lastRun >= MIN_GAP_MS) {
      const summary = PREMIERE.describeChange(sg.baseline, fp);
      sg.baseline = fp;
      sg.changedAt = 0;
      sg.lastRun = Date.now();
      await runSuggestion(summary);
    }
  }

  async function runSuggestion(summary) {
    if (state.busy) return;
    if (state.settings.mode === "api" && !state.apiKey) return;
    if (state.settings.mode === "subscription" && !(state.bridge && state.bridge.ready)) return;
    setBusy(true);
    const texts = [];
    let failed = false;
    try {
      await refreshCapabilities();
      const env = {
        system: TOOLS.buildSystemPrompt(state.capabilities),
        tools: TOOLS.getApiTools(state.capabilities, { readOnly: true }),
        capabilities: state.capabilities,
        model: state.settings.model,
        effort: "low",
        readOnly: true,
        onText: function (chunk) {
          texts.push(chunk);
        },
        runTool: runSilentTool,
      };
      const prompt = TOOLS.buildSuggestionPrompt(summary);
      if (state.settings.mode === "subscription") {
        await state.bridge.sendChat(prompt, env);
      } else {
        // One-shot session: suggestions do not enter the main chat history.
        const session = new globalThis.PCP_API.ApiSession({ apiKey: state.apiKey, model: state.settings.model, effort: "low" });
        await session.send(prompt, env);
      }
    } catch (e) {
      failed = true;
      addBubble("error", (e && e.message ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
    if (failed) return;
    // Nothing found is the normal case: no chat bubble, just a quiet status note.
    const text = texts.join("\n").trim();
    if (!text || text.indexOf(TOOLS.NO_SUGGESTION) !== -1) {
      setStatus("ok", t("status.looksFine"));
    } else {
      addBubble("suggestion", "💡 " + text);
    }
  }

  /** Read tools for suggestion mode run without lines in the chat. */
  async function runSilentTool(name, input) {
    try {
      const result = await PREMIERE.executeTool(name, input);
      if (result && Array.isArray(result.__content)) return { content: result.__content, isError: false };
      return { content: JSON.stringify(result), isError: false };
    } catch (e) {
      return { content: "Error: " + (e && e.message ? e.message : String(e)), isError: true };
    }
  }

  function startSuggestionLoop() {
    clearInterval(state.suggest.timer);
    state.suggest.timer = null;
    $("suggestToggle").checked = !!state.settings.suggest;
    if (!state.settings.suggest) return;
    snapshotTimeline();
    state.suggest.timer = setInterval(function () {
      pollTimeline();
    }, POLL_MS);
  }

  function stop() {
    if (state.settings.mode === "subscription") {
      if (state.bridge) state.bridge.cancel();
    } else if (state.apiSession) {
      state.apiSession.cancel();
    }
  }

  function newChat() {
    if (state.busy) return;
    if (state.apiSession) state.apiSession.reset();
    if (state.bridge) state.bridge.reset();
    $("chat").innerHTML = "";
    addBubble("system", t("msg.newChat"));
  }

  // ---------- settings ----------

  function toggleSettings(force) {
    const panel = $("settings");
    const show = typeof force === "boolean" ? force : panel.classList.contains("hidden");
    panel.classList.toggle("hidden", !show);
    if (show) refreshTemplates();
  }

  // ---------- title templates ----------

  async function currentProjectRef() {
    try {
      return await globalThis.PCP_EFFECTS.projectRef();
    } catch (e) {
      return null;
    }
  }

  function templateNote(text) {
    $("templateNote").textContent = text || "";
  }

  async function refreshTemplates() {
    const select = $("templateSelect");
    const enabled = typeof globalThis.PCP_MEDIA === "function" && globalThis.PCP_MEDIA_INFO && globalThis.PCP_MEDIA_INFO.templates;
    select.disabled = !enabled;
    $("btnAddTemplate").disabled = !enabled;
    $("btnRemoveTemplate").disabled = !enabled;
    if (!enabled) {
      select.innerHTML = "";
      templateNote(t("templates.needHelper"));
      return;
    }
    const project = await currentProjectRef();
    try {
      const res = await globalThis.PCP_MEDIA("template_list", { project: project || {} });
      select.innerHTML = "";
      const first = document.createElement("option");
      first.value = "";
      first.textContent = res.defaultTemplate ? t("templates.default") : t("templates.none");
      select.appendChild(first);
      res.templates.forEach(function (tpl) {
        const opt = document.createElement("option");
        opt.value = tpl.id;
        opt.textContent = tpl.name;
        select.appendChild(opt);
      });
      select.value = res.selected || "";
      templateNote(project ? t("templates.hint") : t("templates.noProject"));
    } catch (e) {
      templateNote(e && e.message ? e.message : String(e));
    }
  }

  async function assignTemplate() {
    const project = await currentProjectRef();
    if (!project) return templateNote(t("templates.noProject"));
    try {
      await globalThis.PCP_MEDIA("template_assign", { project: project, id: $("templateSelect").value || null });
      templateNote(t("templates.saved"));
    } catch (e) {
      templateNote(e && e.message ? e.message : String(e));
    }
  }

  async function addTemplate() {
    const project = await currentProjectRef();
    if (!project) return templateNote(t("templates.noProject"));
    let file = null;
    try {
      file = await require("uxp").storage.localFileSystem.getFileForOpening({ types: ["mogrt"] });
    } catch (e) {
      file = null;
    }
    if (!file) return;
    try {
      const added = await globalThis.PCP_MEDIA("template_add", { path: file.nativePath, name: $("templateName").value.trim() });
      await globalThis.PCP_MEDIA("template_assign", { project: project, id: added.id });
      $("templateName").value = "";
      await refreshTemplates();
      templateNote(t("templates.added") + added.textFields.join(", "));
    } catch (e) {
      // e.g. a template without an editable text field
      templateNote("⚠ " + (e && e.message ? e.message : String(e)));
    }
  }

  async function removeTemplate() {
    const id = $("templateSelect").value;
    if (!id) return;
    try {
      await globalThis.PCP_MEDIA("template_remove", { id: id });
      await refreshTemplates();
      templateNote(t("templates.removed"));
    } catch (e) {
      templateNote(e && e.message ? e.message : String(e));
    }
  }

  function showModeFields() {
    const sub = $("mode").value === "subscription";
    $("apiFields").classList.toggle("hidden", sub);
    $("subHint").classList.toggle("hidden", !sub);
    $("apiHelperHint").classList.toggle("hidden", sub);
  }

  function fillSettingsForm() {
    $("mode").value = state.settings.mode;
    $("model").value = state.settings.model;
    $("effort").value = state.settings.effort;
    $("port").value = String(state.settings.port);
    $("apiKey").value = state.apiKey;
    $("token").value = state.token;
    showModeFields();
  }

  async function saveSettings() {
    const previousMode = state.settings.mode;
    state.settings = {
      mode: $("mode").value,
      model: $("model").value,
      effort: $("effort").value,
      port: parseInt($("port").value, 10) || DEFAULTS.port,
      suggest: !!state.settings.suggest,
    };
    localStorage.setItem(KEY_SETTINGS, JSON.stringify(state.settings));
    state.apiKey = $("apiKey").value.trim();
    state.token = $("token").value.trim();
    await writeSecret(KEY_SECRET_API, state.apiKey);
    await writeSecret(KEY_SECRET_TOKEN, state.token);
    if (previousMode !== state.settings.mode && state.apiSession) state.apiSession.reset();
    connectBridge();
    $("saveNote").textContent = t("settings.saved");
    setTimeout(function () {
      $("saveNote").textContent = "";
    }, 2000);
  }

  // ---------- startup ----------

  async function init() {
    I18N.apply(document);
    loadSettings();
    state.apiKey = await readSecret(KEY_SECRET_API);
    state.token = await readSecret(KEY_SECRET_TOKEN);
    if (!state.token) {
      const config = await readHelperConfig();
      if (config) {
        state.token = config.token;
        if (config.port) state.settings.port = config.port;
        await writeSecret(KEY_SECRET_TOKEN, state.token);
      }
    }
    fillSettingsForm();
    await refreshCapabilities();

    $("btnSend").addEventListener("click", send);
    $("btnStop").addEventListener("click", stop);
    $("btnNew").addEventListener("click", newChat);
    $("btnSettings").addEventListener("click", function () {
      toggleSettings();
    });
    $("btnSave").addEventListener("click", saveSettings);
    $("mode").addEventListener("change", showModeFields);
    $("btnFindToken").addEventListener("click", autoFillToken);
    $("templateSelect").addEventListener("change", assignTemplate);
    $("btnAddTemplate").addEventListener("click", addTemplate);
    $("btnRemoveTemplate").addEventListener("click", removeTemplate);
    $("suggestToggle").addEventListener("change", function () {
      state.settings.suggest = $("suggestToggle").checked;
      localStorage.setItem(KEY_SETTINGS, JSON.stringify(state.settings));
      addBubble("system", state.settings.suggest ? t("msg.suggestOn") : t("msg.suggestOff"));
      startSuggestionLoop();
    });
    $("input").addEventListener("keydown", function (e) {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        send();
      }
    });

    addBubble("system", t("msg.welcome"));
    if (state.settings.mode === "api" && !state.apiKey) toggleSettings(true);
    if (state.settings.mode === "subscription" && !state.token) toggleSettings(true);
    connectBridge();
    refreshStatus();
    startSuggestionLoop();
  }

  init().catch(function (e) {
    addBubble("error", "Startup failed: " + (e && e.message ? e.message : e));
  });
})();
