// Editable titles from a Motion Graphics template (.mogrt).
//
// Writing text into a placed template through Premiere's API breaks the clip
// (open Premiere bug in 27.0), so the text is changed in the template file
// itself instead: a .mogrt is a zip, and its definition.json holds the default
// value of each text control. We write a copy with the new defaults and the
// panel inserts that copy. The result stays editable as text in Premiere.
//
// Templates live in a small library in ~/.premiere-claude-panel/templates/
// (added from the panel's Settings). Each Premiere project can pick one; a
// project without a pick gets PNG titles.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { unzipSync, zipSync, strToU8, strFromU8 } from "fflate";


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
function openTemplate(template) {
  let files;
  try {
    files = unzipSync(new Uint8Array(readFileSync(template)));
  } catch {
    throw new Error("This file is not a Motion Graphics template (.mogrt).");
  }
  const defName = Object.keys(files).find((n) => /(^|\/)definition\.json$/i.test(n));
  if (!defName) throw new Error("This .mogrt has no definition.json; export the template again from Premiere or After Effects.");
  const def = JSON.parse(strFromU8(files[defName]));
  return { files, defName, def, slots: textSlots(def) };
}

/** Names of the text fields a template has, in order. */
export function inspectTemplate(template) {
  return openTemplate(template).slots.map((s) => s.name);
}

export function makeTitleMogrt(template, { text, subtitle = "" }, outDir) {
  if (!String(text || "").trim()) throw new Error("The title has no text.");
  const { files, defName, def, slots } = openTemplate(template);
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

/**
 * The user's title templates and which project uses which.
 * index.json: { templates: [{ id, name, file, textFields, addedAt }], projects: { key: id } }
 * Projects are keyed by Premiere's project GUID, and by path as a fallback.
 */
export class TemplateLibrary {
  /**
   * @param {string} configDir  ~/.premiere-claude-panel
   * @param {string} [defaultTemplate]  template shipped with the helper, used
   *   by projects without a pick (helper/templates/default-title.mogrt)
   */
  constructor(configDir, defaultTemplate) {
    this.dir = join(configDir, "templates");
    this.indexFile = join(this.dir, "index.json");
    this.defaultTemplate = defaultTemplate && existsSync(defaultTemplate) ? defaultTemplate : null;
  }

  load() {
    try {
      const data = JSON.parse(readFileSync(this.indexFile, "utf8"));
      return { templates: Array.isArray(data.templates) ? data.templates : [], projects: data.projects || {} };
    } catch {
      return { templates: [], projects: {} };
    }
  }

  save(data) {
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(this.indexFile, JSON.stringify(data, null, 2));
  }

  keys(project = {}) {
    return [project.guid && `guid:${project.guid}`, project.path && `path:${String(project.path).toLowerCase()}`].filter(Boolean);
  }

  /** { templates, selected } for the panel's Settings. */
  list(project) {
    const data = this.load();
    const selected = this.selectedId(data, project);
    return {
      templates: data.templates.map(({ id, name, textFields }) => ({ id, name, textFields })),
      selected,
      defaultTemplate: !!this.defaultTemplate,
    };
  }

  selectedId(data, project) {
    for (const key of this.keys(project)) {
      const id = data.projects[key];
      if (id && data.templates.some((t) => t.id === id)) return id;
    }
    return null;
  }

  /** Copies a .mogrt into the library after checking it has a text field. */
  add({ path, name }) {
    if (typeof path !== "string" || !existsSync(path)) throw new Error("Template file not found.");
    if (extname(path).toLowerCase() !== ".mogrt") throw new Error("Choose a .mogrt file (Motion Graphics template).");
    const textFields = inspectTemplate(path);
    if (!textFields.length) {
      throw new Error("No text field was found in this template, so the panel could not put titles into it. Export a template that has an editable text field.");
    }
    const data = this.load();
    const id = randomBytes(4).toString("hex");
    const file = `${id}.mogrt`;
    mkdirSync(this.dir, { recursive: true });
    copyFileSync(path, join(this.dir, file));
    const entry = { id, name: String(name || "").trim() || basename(path, extname(path)), file, textFields, addedAt: new Date().toISOString() };
    data.templates.push(entry);
    this.save(data);
    return { id: entry.id, name: entry.name, textFields };
  }

  remove(id) {
    const data = this.load();
    const entry = data.templates.find((t) => t.id === id);
    if (!entry) throw new Error("No such template.");
    rmSync(join(this.dir, entry.file), { force: true });
    data.templates = data.templates.filter((t) => t.id !== id);
    for (const key of Object.keys(data.projects)) if (data.projects[key] === id) delete data.projects[key];
    this.save(data);
    return { removed: entry.name };
  }

  /** Sets (or clears, with id null) the template a project uses. */
  assign(project, id) {
    const data = this.load();
    if (id && !data.templates.some((t) => t.id === id)) throw new Error("No such template.");
    const keys = this.keys(project);
    if (!keys.length) throw new Error("No project is open.");
    for (const key of keys) {
      if (id) data.projects[key] = id;
      else delete data.projects[key];
    }
    this.save(data);
    return this.list(project);
  }

  /** Writes a title from the project's template; { path: null } when it has none. */
  makeTitle(project, args, outDir) {
    const data = this.load();
    const id = this.selectedId(data, project);
    if (!id) {
      if (!this.defaultTemplate) return { path: null };
      return { ...makeTitleMogrt(this.defaultTemplate, args, outDir), template: "default" };
    }
    const entry = data.templates.find((t) => t.id === id);
    const made = makeTitleMogrt(join(this.dir, entry.file), args, outDir);
    return { ...made, template: entry.name };
  }
}
