// Editable titles from a Motion Graphics template (.mogrt).
//
// Writing text into a placed template through Premiere's API breaks the clip
// (open Premiere bug in 27.0), so the text is changed in the template file
// itself instead: a .mogrt is a zip, and its definition.json holds the default
// value of each text control. We write a copy with the new defaults and the
// panel inserts that copy. The result stays editable as text in Premiere.
//
// Off until the user puts their own template at
//   ~/.premiere-claude-panel/templates/title.mogrt
// (or sets "titleTemplate" in helper.json). Without it, titles are PNG images.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { unzipSync, zipSync, strToU8, strFromU8 } from "fflate";

export function templatePath(config, configDir) {
  const candidates = [config.titleTemplate, join(configDir, "templates", "title.mogrt")].filter(Boolean);
  return candidates.find((p) => existsSync(p)) || null;
}

/** Premiere stores line breaks in title text as \r. */
function toMogrtText(s) {
  return String(s ?? "").replace(/\r?\n/g, "\r");
}

/**
 * Replaces the text in one text value. Plain strings are replaced; JSON
 * strings that carry the text in an "mText"-like field keep their styling.
 */
function replaceText(value, text) {
  if (typeof value !== "string") return { value, changed: false };
  const trimmed = value.trim();
  if (trimmed.startsWith("{")) {
    try {
      const obj = JSON.parse(trimmed);
      let changed = false;
      const walk = (o) => {
        if (!o || typeof o !== "object") return;
        for (const key of Object.keys(o)) {
          if (/^(mText|text|str)$/i.test(key) && typeof o[key] === "string") {
            o[key] = text;
            changed = true;
          } else {
            walk(o[key]);
          }
        }
      };
      walk(obj);
      return changed ? { value: JSON.stringify(obj), changed } : { value, changed: false };
    } catch {
      /* not JSON: treat as plain text */
    }
  }
  return { value: text, changed: true };
}

/**
 * Collects setters for every text control in definition.json, in template order.
 * After Effects templates: clientControls[].value.strDB[].str
 * Premiere templates: sourceInfoLocalized.<lang>.capsuleparams.capParams[] text params
 * (capPropDefault / textEditValue). The same control appears once per language.
 */
export function textSlots(def) {
  const slots = [];
  for (const control of def.clientControls || []) {
    const db = control?.value?.strDB;
    if (Array.isArray(db) && db.some((e) => typeof e?.str === "string")) {
      slots.push({
        name: control?.uiName?.strDB?.[0]?.str || control?.id || "text",
        set: (text) => db.forEach((e) => typeof e?.str === "string" && (e.str = text)),
      });
    }
  }
  if (slots.length) return slots;
  const perLanguage = Object.values(def.sourceInfoLocalized || {});
  const lists = perLanguage.map((info) => (info?.capsuleparams?.capParams || []).filter(isTextParam));
  const count = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < count; i++) {
    slots.push({
      name: lists[0]?.[i]?.capPropUIName || `text ${i + 1}`,
      set: (text) => {
        for (const list of lists) {
          const p = list[i];
          if (!p) continue;
          for (const key of ["capPropDefault", "textEditValue"]) {
            if (key in p) p[key] = replaceText(p[key], text).value;
          }
        }
      },
    });
  }
  return slots;
}

function isTextParam(p) {
  if (!p || typeof p !== "object") return false;
  const type = String(p.capPropType ?? p.type ?? "").toLowerCase();
  if (type.includes("text") || type === "6") return true;
  return typeof p.textEditValue === "string";
}

/**
 * Writes a copy of the template with `text` (and `subtitle`, if the template
 * has a second text control) as the default text. Returns { path, slots }.
 */
export function makeTitleMogrt(template, { text, subtitle = "" }, outDir) {
  if (!String(text || "").trim()) throw new Error("The title has no text.");
  const files = unzipSync(new Uint8Array(readFileSync(template)));
  const defName = Object.keys(files).find((n) => /(^|\/)definition\.json$/i.test(n));
  if (!defName) throw new Error("This .mogrt has no definition.json; export the template again from Premiere or After Effects.");
  const def = JSON.parse(strFromU8(files[defName]));
  const slots = textSlots(def);
  if (!slots.length) throw new Error("The title template has no text field.");
  slots[0].set(toMogrtText(text));
  if (slots[1]) slots[1].set(toMogrtText(subtitle));
  files[defName] = strToU8(JSON.stringify(def));
  mkdirSync(outDir, { recursive: true });
  const slug = String(text).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || "title";
  const path = join(outDir, `title-${slug}-${randomBytes(3).toString("hex")}.mogrt`);
  writeFileSync(path, zipSync(files));
  return { path, slots: slots.map((s) => s.name) };
}
