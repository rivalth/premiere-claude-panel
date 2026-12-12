// Renders titles as transparent PNG files the size of the sequence frame.
//
// Premiere's scripting API cannot create text layers or edit the text of a
// Motion Graphics template reliably, so the panel imports these images and
// places them on a video track instead. Text is laid out as SVG and drawn by
// resvg with the system fonts.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { Resvg } from "@resvg/resvg-js";

export const STYLES = ["plain", "lower_third", "boxed", "subtitle", "center_card"];
export const POSITIONS = ["top", "center", "bottom", "lower_left", "lower_right"];

function esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function color(value, fallback) {
  const s = String(value || "").trim();
  return /^#[0-9a-fA-F]{6}$/.test(s) ? s : fallback;
}

/** Greedy word wrap using an average glyph width; good enough for titles. */
export function wrap(text, fontSize, maxWidth) {
  const perChar = fontSize * 0.56;
  const maxChars = Math.max(4, Math.floor(maxWidth / perChar));
  const lines = [];
  for (const paragraph of String(text).split(/\r?\n/)) {
    let line = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const next = line ? line + " " + word : word;
      if (next.length > maxChars && line) {
        lines.push(line);
        line = word;
      } else {
        line = next;
      }
    }
    lines.push(line);
  }
  return lines;
}

function textWidth(line, fontSize) {
  return line.length * fontSize * 0.56;
}

/**
 * Builds the SVG for a title.
 * @returns {string}
 */
export function titleSvg(opts) {
  const width = Math.max(64, Math.round(opts.width || 1920));
  const height = Math.max(64, Math.round(opts.height || 1080));
  const style = STYLES.includes(opts.style) ? opts.style : "plain";
  const unit = height / 1080;
  const defaultSize = { plain: 72, lower_third: 54, boxed: 64, subtitle: 46, center_card: 96 }[style];
  const fontSize = Math.round((opts.fontSize > 0 ? opts.fontSize : defaultSize) * unit);
  const subSize = Math.round(fontSize * 0.6);
  const font = esc(opts.font || "Arial, Helvetica, sans-serif");
  const fg = color(opts.color, "#FFFFFF");
  const bg = color(opts.background, style === "lower_third" ? "#1E1E1E" : "#000000");
  const bgOpacity = Math.min(1, Math.max(0, opts.backgroundOpacity == null ? (style === "plain" ? 0 : 0.75) : opts.backgroundOpacity));
  let position = POSITIONS.includes(opts.position) ? opts.position : null;
  if (!position) position = { plain: "center", lower_third: "lower_left", boxed: "bottom", subtitle: "bottom", center_card: "center" }[style];

  const margin = Math.round(80 * unit);
  const maxText = width - margin * 2 - Math.round(48 * unit);
  const lines = wrap(opts.text || "", fontSize, maxText);
  const subLines = opts.subtitle ? wrap(opts.subtitle, subSize, maxText) : [];
  const lineGap = Math.round(fontSize * 1.2);
  const subGap = Math.round(subSize * 1.25);
  const pad = Math.round(fontSize * 0.45);
  const blockW = Math.min(
    width - margin * 2,
    Math.max(...lines.map((l) => textWidth(l, fontSize)), ...subLines.map((l) => textWidth(l, subSize)), 10) + pad * 2
  );
  const blockH = lines.length * lineGap + subLines.length * subGap + pad * 2 - Math.round(fontSize * 0.2);

  let x;
  let anchor;
  if (position === "lower_left") {
    x = margin;
    anchor = "start";
  } else if (position === "lower_right") {
    x = width - margin - blockW;
    anchor = "end";
  } else {
    x = (width - blockW) / 2;
    anchor = "middle";
  }
  let y;
  if (position === "top") y = margin;
  else if (position === "center") y = (height - blockH) / 2;
  else if (position === "bottom") y = height - margin - blockH;
  else y = height - Math.round(height * 0.12) - blockH; // lower thirds

  const tx = anchor === "start" ? x + pad : anchor === "end" ? x + blockW - pad : x + blockW / 2;
  const parts = [];
  if (style === "center_card") {
    parts.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="${bg}" fill-opacity="${bgOpacity}"/>`);
  } else if (bgOpacity > 0) {
    const r = style === "boxed" || style === "subtitle" ? Math.round(10 * unit) : 0;
    parts.push(`<rect x="${x}" y="${y}" width="${blockW}" height="${blockH}" rx="${r}" fill="${bg}" fill-opacity="${bgOpacity}"/>`);
  }
  if (style === "lower_third") {
    const accent = color(opts.accentColor, "#E8A33D");
    const ax = anchor === "end" ? x + blockW : x - Math.round(8 * unit);
    parts.push(`<rect x="${ax}" y="${y}" width="${Math.round(8 * unit)}" height="${blockH}" fill="${accent}"/>`);
  }
  const shadow = bgOpacity < 0.3 ? ` filter="url(#s)"` : "";
  let cy = y + pad + fontSize * 0.85;
  for (const line of lines) {
    parts.push(`<text x="${tx}" y="${cy}" font-family="${font}" font-size="${fontSize}" font-weight="700" fill="${fg}" text-anchor="${anchor}"${shadow}>${esc(line)}</text>`);
    cy += lineGap;
  }
  cy += subGap - lineGap + Math.round(subSize * 0.15);
  for (const line of subLines) {
    parts.push(`<text x="${tx}" y="${cy}" font-family="${font}" font-size="${subSize}" fill="${fg}" fill-opacity="0.85" text-anchor="${anchor}"${shadow}>${esc(line)}</text>`);
    cy += subGap;
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<defs><filter id="s" x="-10%" y="-10%" width="120%" height="130%"><feDropShadow dx="0" dy="${Math.round(3 * unit)}" stdDeviation="${Math.round(4 * unit)}" flood-color="#000" flood-opacity="0.8"/></filter></defs>` +
    parts.join("") +
    `</svg>`
  );
}

/** Renders a title to <dir>/title-<id>.png and returns { path, width, height }. */
export function renderTitle(opts, dir) {
  if (!String(opts.text || "").trim()) throw new Error("The title has no text.");
  mkdirSync(dir, { recursive: true });
  const svg = titleSvg(opts);
  const png = new Resvg(svg, { font: { loadSystemFonts: true, defaultFontFamily: "Arial" }, background: "rgba(0,0,0,0)" }).render().asPng();
  const slug = String(opts.text).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || "title";
  const path = join(dir, `title-${slug}-${randomBytes(3).toString("hex")}.png`);
  writeFileSync(path, png);
  return { path, width: Math.round(opts.width || 1920), height: Math.round(opts.height || 1080) };
}
