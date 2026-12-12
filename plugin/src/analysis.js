/*
 * Analysis tools: transcripts, shot changes, silences and contact sheets.
 *
 * Premiere works in sequence time; media files work in source time. For a clip
 * placed at `start` with in point `in` and speed `speed`:
 *   sequence = start + (source - in) / speed
 *   source   = in + (sequence - start) * speed
 *
 * ffmpeg and Whisper run in the local helper. main.js sets
 * globalThis.PCP_MEDIA = async (op, args) => result when the helper is
 * connected; without it those tools are not offered to Claude.
 *
 * Adds its tools to PCP_PREMIERE through registerHandlers().
 */
(function (root) {
  "use strict";

  const P = root.PCP_PREMIERE;
  const U = P.util;
  const ppro = U.ppro;
  const round = U.round;

  const MAX_WORDS = 3000;
  const MAX_SEGMENTS = 600;
  const SENSITIVITY = { low: 0.45, medium: 0.3, high: 0.2 };

  function media(op, args) {
    if (typeof root.PCP_MEDIA !== "function") {
      throw new Error("The media helper is not connected. Start the helper (it needs ffmpeg) and check Settings.");
    }
    return root.PCP_MEDIA(op, args);
  }

  function checkRange(input) {
    const from = Number(input.startSeconds);
    const to = Number(input.endSeconds);
    if (!isFinite(from) || !isFinite(to) || from < 0 || to <= from) {
      throw new Error("Give a range with 0 <= startSeconds < endSeconds.");
    }
    return { from: from, to: to };
  }

  /** Timing and media info for one track item. */
  async function clipInfo(clip, trackLabel) {
    const start = (await clip.getStartTime()).seconds;
    const end = (await clip.getEndTime()).seconds;
    const inPoint = (await clip.getInPoint()).seconds;
    let speed = 1;
    try {
      speed = Math.abs(await clip.getSpeed()) || 1;
    } catch (e) {
      speed = 1;
    }
    let reversed = false;
    try {
      reversed = !!(await clip.isSpeedReversed());
    } catch (e) {
      reversed = false;
    }
    let projectItem = null;
    let clipItem = null;
    let mediaPath = "";
    let id = "";
    try {
      projectItem = await clip.getProjectItem();
      clipItem = projectItem ? ppro.ClipProjectItem.cast(projectItem) : null;
      id = projectItem ? projectItem.getId() : "";
      if (clipItem) mediaPath = await clipItem.getMediaFilePath();
    } catch (e) {
      mediaPath = mediaPath || "";
    }
    return {
      clip: clip,
      track: trackLabel,
      name: await clip.getName(),
      start: start,
      end: end,
      inPoint: inPoint,
      speed: speed,
      reversed: reversed,
      clipItem: clipItem,
      projectItemId: id,
      mediaPath: mediaPath,
      toSeq: function (src) {
        return start + (src - inPoint) / speed;
      },
      toSrc: function (seq) {
        return inPoint + (seq - start) * speed;
      },
    };
  }

  /** Clips on the chosen tracks that overlap [from, to], ordered by start time. */
  async function clipsInRange(sequence, trackType, trackIndex, from, to) {
    const count = trackType === "audio" ? await sequence.getAudioTrackCount() : await sequence.getVideoTrackCount();
    const indexes = [];
    if (trackIndex === -1) {
      for (let i = 0; i < count; i++) indexes.push(i);
    } else {
      await U.getTrack(sequence, trackType, trackIndex);
      indexes.push(trackIndex);
    }
    const out = [];
    for (const i of indexes) {
      const track = trackType === "audio" ? await sequence.getAudioTrack(i) : await sequence.getVideoTrack(i);
      const label = (trackType === "audio" ? "A" : "V") + (i + 1);
      for (const clip of U.trackClips(track)) {
        const st = (await clip.getStartTime()).seconds;
        const en = (await clip.getEndTime()).seconds;
        if (en > from && st < to) out.push(await clipInfo(clip, label));
      }
    }
    out.sort(function (a, b) {
      return a.start - b.start;
    });
    return out;
  }

  /** The same source placed at the same time on several tracks counts once. */
  function dedupe(clips) {
    const seen = {};
    return clips.filter(function (c) {
      const key = (c.projectItemId || c.mediaPath || c.name) + "@" + round(c.start) + "@" + round(c.inPoint);
      if (seen[key]) return false;
      seen[key] = true;
      return true;
    });
  }

  // ---------- transcripts ----------

  /** Premiere transcript JSON -> [{start, end, text, filler, speaker}] in source seconds. */
  function premiereWords(json) {
    const data = typeof json === "string" ? JSON.parse(json) : json;
    const speakers = {};
    (data.speakers || []).forEach(function (s) {
      speakers[s.id] = s.name;
    });
    const words = [];
    (data.segments || []).forEach(function (seg, segIndex) {
      (seg.words || []).forEach(function (w) {
        const start = Number(w.start);
        const dur = Number(w.duration) || 0;
        if (!isFinite(start)) return;
        words.push({
          start: start,
          end: start + dur,
          text: String(w.text || ""),
          punctuation: w.type === "punctuation",
          filler: Array.isArray(w.tags) && w.tags.indexOf("filler") !== -1,
          speaker: speakers[seg.speaker] || "",
          segment: segIndex,
          eos: !!w.eos,
        });
      });
    });
    return words;
  }

  const whisperCache = {};

  async function whisperWords(info, language) {
    // Transcribe only the used part of the source, with a little margin.
    const from = Math.max(0, info.inPoint - 0.5);
    const to = info.toSrc(info.end) + 0.5;
    const key = info.mediaPath + "|" + round(from) + "|" + round(to) + "|" + language;
    if (!whisperCache[key]) {
      const result = await media("whisper", { path: info.mediaPath, from: from, to: to, language: language || "auto" });
      // whisper.cpp gives one word per item; start a new segment after a
      // sentence end or a pause longer than 0.8 s.
      let segment = 0;
      let prevEnd = null;
      let prevText = "";
      whisperCache[key] = (result.words || []).map(function (w) {
        if (prevEnd !== null && (/[.!?]$/.test(prevText) || w.start - prevEnd > 0.8)) segment++;
        prevEnd = w.end;
        prevText = w.text;
        return { start: w.start, end: w.end, text: w.text, punctuation: false, filler: false, speaker: "", segment: segment, eos: false };
      });
    }
    return whisperCache[key];
  }

  function joinWords(words) {
    let text = "";
    words.forEach(function (w) {
      if (w.punctuation || !text) text += w.text;
      else text += (/^\s/.test(w.text) ? "" : " ") + w.text;
    });
    return text.trim();
  }

  async function getTranscript(input) {
    const range = checkRange(input);
    const source = input.source === "whisper" ? "whisper" : "premiere";
    const detail = input.detail === "words" ? "words" : "segments";
    const project = await U.getProject();
    const sequence = await U.getSequence(project);
    const trackIndex = Number.isInteger(input.audioTrackIndex) ? input.audioTrackIndex : -1;
    const clips = dedupe(await clipsInRange(sequence, "audio", trackIndex, range.from, range.to));

    const notes = [];
    const words = [];
    for (const info of clips) {
      if (info.reversed) {
        notes.push(info.name + " (" + info.track + "): reversed clip skipped.");
        continue;
      }
      let srcWords = null;
      if (source === "premiere") {
        if (!info.clipItem) {
          notes.push(info.name + " (" + info.track + "): not a media clip, no transcript.");
          continue;
        }
        let has = true;
        try {
          if (typeof ppro.Transcript.hasTranscript === "function") has = ppro.Transcript.hasTranscript(info.clipItem);
        } catch (e) {
          has = true;
        }
        let json = "";
        if (has) {
          try {
            json = await ppro.Transcript.exportToJSON(info.clipItem);
          } catch (e) {
            json = "";
          }
        }
        if (!json) {
          notes.push(info.name + " (" + info.track + "): no Premiere transcript yet (use transcribe_clips" + (typeof root.PCP_MEDIA === "function" ? " or source 'whisper'" : "") + ").");
          continue;
        }
        srcWords = premiereWords(json);
      } else {
        if (!info.mediaPath) {
          notes.push(info.name + " (" + info.track + "): no media file, cannot run Whisper.");
          continue;
        }
        srcWords = await whisperWords(info, "");
      }
      const outPoint = info.toSrc(info.end);
      srcWords.forEach(function (w) {
        // Keep words whose middle is inside the used part of the clip.
        const mid = (w.start + w.end) / 2;
        if (mid < info.inPoint || mid > outPoint) return;
        const s = info.toSeq(w.start);
        const e = info.toSeq(w.end);
        if (e <= range.from || s >= range.to) return;
        words.push({
          start: s,
          end: e,
          text: w.text,
          punctuation: w.punctuation,
          filler: w.filler,
          speaker: w.speaker,
          group: info.track + "#" + round(info.start) + "#" + w.segment,
          eos: w.eos,
          track: info.track,
        });
      });
    }
    words.sort(function (a, b) {
      return a.start - b.start;
    });

    const result = { source: source, rangeSeconds: [range.from, range.to], timesAre: "sequence seconds", notes: notes };
    if (detail === "words") {
      const list = words.filter(function (w) {
        return !w.punctuation;
      });
      result.totalWords = list.length;
      result.truncated = list.length > MAX_WORDS;
      result.words = list.slice(0, MAX_WORDS).map(function (w) {
        const o = { s: round(w.start), e: round(w.end), w: w.text.trim() };
        if (w.filler) o.filler = true;
        return o;
      });
      if (result.truncated) notes.push("Only the first " + MAX_WORDS + " words are listed; ask for a shorter range.");
    } else {
      const segments = [];
      let current = null;
      words.forEach(function (w) {
        if (!current || current.group !== w.group) {
          current = { group: w.group, words: [], speaker: w.speaker, track: w.track };
          segments.push(current);
        }
        current.words.push(w);
      });
      result.totalSegments = segments.length;
      result.segments = segments.slice(0, MAX_SEGMENTS).map(function (seg) {
        const first = seg.words[0];
        const last = seg.words[seg.words.length - 1];
        const o = { start: round(first.start), end: round(last.end), text: joinWords(seg.words) };
        if (seg.speaker) o.speaker = seg.speaker;
        const fillers = seg.words.filter(function (w) {
          return w.filler;
        }).length;
        if (fillers) o.fillerWords = fillers;
        return o;
      });
      if (segments.length > MAX_SEGMENTS) notes.push("Only the first " + MAX_SEGMENTS + " segments are listed.");
    }
    return result;
  }

  async function transcribeClips(input) {
    const range = checkRange(input);
    const project = await U.getProject();
    const sequence = await U.getSequence(project);
    const trackIndex = Number.isInteger(input.audioTrackIndex) ? input.audioTrackIndex : -1;
    const clips = dedupe(await clipsInRange(sequence, "audio", trackIndex, range.from, range.to));
    const seenItems = {};
    const done = [];
    const skipped = [];
    const failed = [];
    const options = {};
    if (input.language) options.language = input.language;
    for (const info of clips) {
      if (!info.clipItem) continue;
      if (seenItems[info.projectItemId]) continue;
      seenItems[info.projectItemId] = true;
      let has = false;
      try {
        has = typeof ppro.Transcript.hasTranscript === "function" && ppro.Transcript.hasTranscript(info.clipItem);
      } catch (e) {
        has = false;
      }
      if (has) {
        skipped.push(info.name);
        continue;
      }
      try {
        const ok = await ppro.Transcript.transcribeClipProjectItem(info.clipItem, options);
        (ok ? done : failed).push(info.name);
      } catch (e) {
        failed.push(info.name + ": " + (e && e.message ? e.message : e));
      }
    }
    return { transcribed: done, alreadyHadTranscript: skipped, failed: failed };
  }

  // ---------- shots ----------

  async function detectShots(input) {
    const range = checkRange(input);
    const project = await U.getProject();
    const sequence = await U.getSequence(project);
    const trackIndex = Number.isInteger(input.videoTrackIndex) ? input.videoTrackIndex : 0;
    const clips = await clipsInRange(sequence, "video", trackIndex, range.from, range.to);
    const threshold = SENSITIVITY[input.sensitivity] || SENSITIVITY.medium;
    const useMedia = typeof root.PCP_MEDIA === "function";
    const boundaries = [];
    const notes = [];
    for (const info of clips) {
      if (info.start > range.from && info.start < range.to) boundaries.push({ t: info.start, kind: "edit" });
      if (!useMedia || !info.mediaPath || info.reversed) continue;
      const from = Math.max(range.from, info.start);
      const to = Math.min(range.to, info.end);
      try {
        const result = await media("scenes", { path: info.mediaPath, from: info.toSrc(from), to: info.toSrc(to), threshold: threshold });
        (result.cuts || []).forEach(function (src) {
          const t = info.toSeq(src);
          if (t > from + 0.05 && t < to - 0.05) boundaries.push({ t: t, kind: "camera" });
        });
      } catch (e) {
        notes.push(info.name + ": " + (e && e.message ? e.message : e));
      }
    }
    boundaries.sort(function (a, b) {
      return a.t - b.t;
    });
    const merged = [];
    boundaries.forEach(function (b) {
      const last = merged[merged.length - 1];
      if (last && Math.abs(last.t - b.t) < 0.1) return;
      merged.push(b);
    });
    if (!useMedia) notes.push("Only edit points are listed; camera changes inside clips need the media helper with ffmpeg.");
    const shots = [];
    let prev = range.from;
    merged.concat([{ t: range.to }]).forEach(function (b) {
      if (b.t - prev > 0.04) shots.push({ start: round(prev), end: round(b.t) });
      prev = b.t;
    });
    return {
      timesAre: "sequence seconds",
      boundaries: merged.map(function (b) {
        return { t: round(b.t), kind: b.kind };
      }),
      shots: shots,
      notes: notes,
    };
  }

  // ---------- silences ----------

  async function findSilences(input) {
    const range = checkRange(input);
    const project = await U.getProject();
    const sequence = await U.getSequence(project);
    const trackIndex = Number.isInteger(input.audioTrackIndex) ? input.audioTrackIndex : 0;
    const minDuration = Number(input.minDurationSeconds) > 0 ? Number(input.minDurationSeconds) : 0.5;
    const thresholdDb = isFinite(Number(input.thresholdDb)) && Number(input.thresholdDb) < 0 ? Number(input.thresholdDb) : -35;
    const clips = await clipsInRange(sequence, "audio", trackIndex, range.from, range.to);
    const found = [];
    const notes = [];
    let cursor = range.from;
    for (const info of clips) {
      const from = Math.max(range.from, info.start);
      const to = Math.min(range.to, info.end);
      if (from - cursor >= minDuration) found.push({ start: cursor, end: from, kind: "gap" });
      cursor = Math.max(cursor, to);
      if (!info.mediaPath || info.reversed) continue;
      try {
        const result = await media("silences", {
          path: info.mediaPath,
          from: info.toSrc(from),
          to: info.toSrc(to),
          thresholdDb: thresholdDb,
          minDuration: minDuration * info.speed,
        });
        (result.silences || []).forEach(function (s) {
          found.push({ start: Math.max(from, info.toSeq(s.start)), end: Math.min(to, info.toSeq(s.end)), kind: "silence" });
        });
      } catch (e) {
        notes.push(info.name + ": " + (e && e.message ? e.message : e));
      }
    }
    if (range.to - cursor >= minDuration) found.push({ start: cursor, end: range.to, kind: "gap" });
    found.sort(function (a, b) {
      return a.start - b.start;
    });
    return {
      timesAre: "sequence seconds",
      thresholdDb: thresholdDb,
      minDurationSeconds: minDuration,
      silences: found
        .filter(function (s) {
          return s.end - s.start >= minDuration - 0.01;
        })
        .map(function (s) {
          return { start: round(s.start), end: round(s.end), duration: round(s.end - s.start), kind: s.kind };
        }),
      notes: notes,
    };
  }

  // ---------- contact sheet ----------

  async function contactSheet(input) {
    const range = checkRange(input);
    const columns = Math.min(6, Math.max(1, Math.round(input.columns || 4)));
    const rows = Math.min(6, Math.max(1, Math.round(input.rows || 3)));
    const count = columns * rows;
    const project = await U.getProject();
    const sequence = await U.getSequence(project);
    const size = await U.scaledFrameSize(sequence, 480);
    const times = [];
    const step = (range.to - range.from) / count;
    for (let i = 0; i < count; i++) times.push(round(range.from + step * (i + 0.5)));
    const files = [];
    try {
      for (const t of times) files.push(await U.exportFrameFile(sequence, t, size.width, size.height));
      const result = await media("contact_sheet", {
        frames: files.map(function (f) {
          return f.nativePath;
        }),
        columns: columns,
        rows: rows,
        width: 1280,
      });
      return {
        __content: [
          {
            type: "text",
            text:
              "Contact sheet, " + columns + " x " + rows + ", left to right then top to bottom. Cell times (sequence seconds): " + times.join(", "),
          },
          { type: "image", mediaType: "image/jpeg", data: result.image },
        ],
      };
    } finally {
      for (const f of files) await U.deleteEntry(f.entry);
    }
  }

  P.registerHandlers({
    get_transcript: getTranscript,
    transcribe_clips: transcribeClips,
    detect_shots: detectShots,
    find_silences: findSilences,
    contact_sheet: contactSheet,
  });

  root.PCP_ANALYSIS = { premiereWords: premiereWords, joinWords: joinWords };
})(globalThis);
