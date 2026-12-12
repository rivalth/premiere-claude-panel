/*
 * Premiere adapter: every call into the Premiere UXP API lives here.
 *
 * Rules followed (Premiere 26.3+):
 * - Actions are created inside project.lockedAccess() and applied with
 *   project.executeTransaction(), so each edit is one undo step.
 * - Large batches are split into chunks of MAX_ACTIONS to avoid freezing Premiere.
 *
 * Exposes globalThis.PCP_PREMIERE = { executeTool, getCapabilities }.
 */
(function (root) {
  "use strict";

  const ppro = require("premierepro");

  const MAX_ACTIONS = 50;
  const MAX_LIST = 500;

  // ---------- small helpers ----------

  function round(n) {
    return Math.round(n * 1000) / 1000;
  }

  function secs(tickTime) {
    return tickTime ? round(tickTime.seconds) : null;
  }

  function ticks(seconds) {
    if (typeof seconds !== "number" || !isFinite(seconds) || seconds < 0) {
      throw new Error("Time must be a number of seconds >= 0, got: " + seconds);
    }
    return ppro.TickTime.createWithSeconds(seconds);
  }

  function chunk(list, size) {
    const out = [];
    for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
    return out;
  }

  async function getProject() {
    const project = await ppro.Project.getActiveProject();
    if (!project) throw new Error("No project is open in Premiere.");
    return project;
  }

  async function getSequence(project) {
    const sequence = await project.getActiveSequence();
    if (!sequence) throw new Error("No active sequence. Open a sequence in the timeline first.");
    return sequence;
  }

  /**
   * Runs one undoable transaction. `makeActions` is called inside lockedAccess
   * and must synchronously return an array of Action objects.
   */
  function runTransaction(project, label, makeActions) {
    let ok = false;
    let count = 0;
    project.lockedAccess(function () {
      const actions = makeActions().filter(Boolean);
      count = actions.length;
      if (count === 0) return;
      ok = project.executeTransaction(function (compound) {
        actions.forEach(function (a) {
          compound.addAction(a);
        });
      }, label);
    });
    if (count > 0 && !ok) throw new Error("Premiere rejected the edit: " + label);
    return count;
  }

  function mediaTypeOf(trackType) {
    return trackType === "audio" ? ppro.Constants.MediaType.AUDIO : ppro.Constants.MediaType.VIDEO;
  }

  async function getTrack(sequence, trackType, trackIndex) {
    const count = trackType === "audio" ? await sequence.getAudioTrackCount() : await sequence.getVideoTrackCount();
    if (!Number.isInteger(trackIndex) || trackIndex < 0 || trackIndex >= count) {
      throw new Error("No " + trackType + " track with index " + trackIndex + " (this sequence has " + count + ").");
    }
    return trackType === "audio" ? sequence.getAudioTrack(trackIndex) : sequence.getVideoTrack(trackIndex);
  }

  function trackClips(track) {
    return track.getTrackItems(ppro.Constants.TrackItemType.CLIP, false) || [];
  }

  function markerColorNames() {
    const names = {};
    const enumObj = (ppro.Constants && ppro.Constants.MarkerColor) || {};
    Object.keys(enumObj).forEach(function (key) {
      const value = enumObj[key];
      if (typeof value === "number" && key !== "MAGNETA") names[value] = key.toLowerCase();
    });
    return names;
  }

  function markerColorIndex(name) {
    const enumObj = (ppro.Constants && ppro.Constants.MarkerColor) || {};
    const value = enumObj[String(name).toUpperCase()];
    return typeof value === "number" ? value : null;
  }

  function normalizePath(p) {
    let s = String(p || "").replace(/\\/g, "/");
    // Windows paths are case-insensitive.
    if (/^[a-zA-Z]:\//.test(s)) s = s.toLowerCase();
    return s;
  }

  /** Builds a TrackItemSelection holding the given track items. */
  async function makeSelection(sequence, items) {
    const TIS = ppro.TrackItemSelection;
    if (TIS && typeof TIS.createWithTrackItems === "function") {
      return TIS.createWithTrackItems(items);
    }
    if (TIS && typeof TIS.createEmptySelection === "function") {
      let selection = null;
      TIS.createEmptySelection(function (s) {
        selection = s;
      });
      if (selection) {
        items.forEach(function (item) {
          selection.addItem(item, true);
        });
        return selection;
      }
    }
    // Last resort: reuse the sequence's selection object, emptied first so the
    // user's own selection is never removed by accident.
    const selection = await sequence.getSelection();
    if (selection) {
      const current = await selection.getTrackItems();
      current.forEach(function (item) {
        selection.removeItem(item);
      });
      items.forEach(function (item) {
        selection.addItem(item, true);
      });
      if ((await selection.getTrackItems()).length === items.length) return selection;
    }
    throw new Error("This Premiere version cannot build a clip selection from the panel.");
  }

  // ---------- project items ----------

  /** Walks all bins. Calls visit(item, info) for every non-bin item. */
  async function walkProjectItems(project, visit) {
    const rootItem = await project.getRootItem();
    const queue = [{ folder: rootItem, path: "" }];
    while (queue.length) {
      const entry = queue.shift();
      const items = await entry.folder.getItems();
      for (const item of items) {
        const clip = ppro.ClipProjectItem.cast(item);
        if (clip) {
          let kind = "media";
          let mediaPath = "";
          try {
            const contentType = await clip.getContentType();
            if (contentType === ppro.Constants.ContentType.SEQUENCE) kind = "sequence";
          } catch (e) {
            /* older builds: keep "media" */
          }
          if (kind === "media") {
            try {
              mediaPath = await clip.getMediaFilePath();
            } catch (e) {
              mediaPath = "";
            }
          }
          const stop = await visit(item, { id: item.getId(), name: item.name, bin: entry.path || "/", kind: kind, mediaPath: mediaPath });
          if (stop === true) return;
          continue;
        }
        const folder = ppro.FolderItem.cast(item);
        if (folder) queue.push({ folder: folder, path: entry.path + "/" + item.name });
      }
    }
  }

  async function findProjectItem(project, id) {
    let found = null;
    await walkProjectItems(project, function (item, info) {
      if (info.id === id) {
        found = item;
        return true;
      }
      return false;
    });
    if (!found) throw new Error("No project item with id " + id + ". Call list_project_items to get current ids.");
    return found;
  }

  async function findOrCreateBin(project, name) {
    const rootItem = await project.getRootItem();
    const findBin = async function () {
      const items = await rootItem.getItems();
      for (const item of items) {
        if (item.name === name && !ppro.ClipProjectItem.cast(item)) {
          const folder = ppro.FolderItem.cast(item);
          if (folder) return folder;
        }
      }
      return null;
    };
    let bin = await findBin();
    if (bin) return bin;
    runTransaction(project, "Create bin " + name, function () {
      return [rootItem.createBinAction(name, false)];
    });
    bin = await findBin();
    if (!bin) throw new Error("Could not create bin " + name);
    return bin;
  }

  function base64FromBytes(bytes) {
    const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let out = "";
    let i = 0;
    for (; i + 2 < bytes.length; i += 3) {
      const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
      out += chars[(n >> 18) & 63] + chars[(n >> 12) & 63] + chars[(n >> 6) & 63] + chars[n & 63];
    }
    if (i < bytes.length) {
      const rest = bytes.length - i;
      const n = (bytes[i] << 16) | (rest > 1 ? bytes[i + 1] << 8 : 0);
      out += chars[(n >> 18) & 63] + chars[(n >> 12) & 63] + (rest > 1 ? chars[(n >> 6) & 63] : "=") + "=";
    }
    return out;
  }

  function sleep(ms) {
    return new Promise(function (r) {
      setTimeout(r, ms);
    });
  }

  /**
   * Exports one sequence frame as JPEG into the plugin's temp folder.
   * Returns the UXP file entry and its native path; the caller deletes it.
   */
  async function exportFrameFile(sequence, seconds, width, height) {
    const uxpStorage = require("uxp").storage;
    const tmp = await uxpStorage.localFileSystem.getTemporaryFolder();
    let dir = tmp.nativePath;
    const sep = dir.indexOf("\\") !== -1 ? "\\" : "/";
    if (dir.charAt(dir.length - 1) !== sep) dir += sep;
    const name = "pcp-frame-" + Date.now() + "-" + Math.round(seconds * 1000) + ".jpg";
    const ok = await ppro.Exporter.exportSequenceFrame(sequence, ticks(seconds), name, dir, width, height);
    if (!ok) throw new Error("Premiere could not export the frame at " + seconds + "s.");
    // Find the file; some builds append an extra extension, so match by prefix.
    const base = name.replace(/\.jpg$/, "");
    let entry = null;
    for (let attempt = 0; attempt < 30 && !entry; attempt++) {
      try {
        const entries = await tmp.getEntries();
        entry = entries.find(function (e) {
          return e.isFile && e.name.indexOf(base) === 0;
        }) || null;
      } catch (e) {
        entry = null;
      }
      if (!entry) await sleep(100);
    }
    if (!entry) throw new Error("The exported frame did not appear on disk.");
    return { entry: entry, nativePath: entry.nativePath || dir + entry.name };
  }

  async function deleteEntry(entry) {
    try {
      await entry.delete();
    } catch (e) {
      /* temp folder is cleaned by UXP anyway */
    }
  }

  /** Exports one sequence frame as JPEG and returns it as base64. */
  async function exportFrameBase64(sequence, seconds, width, height) {
    const uxpStorage = require("uxp").storage;
    const file = await exportFrameFile(sequence, seconds, width, height);
    const data = await file.entry.read({ format: uxpStorage.formats.binary });
    await deleteEntry(file.entry);
    return base64FromBytes(new Uint8Array(data));
  }

  /** Frame size scaled so the long side is at most maxSide pixels. */
  async function scaledFrameSize(sequence, maxSide) {
    let width = maxSide;
    let height = Math.round((maxSide * 9) / 16);
    try {
      const size = await sequence.getFrameSize();
      if (size && size.width && size.height) {
        const scale = Math.min(1, maxSide / Math.max(size.width, size.height));
        width = Math.round(size.width * scale);
        height = Math.round(size.height * scale);
      }
    } catch (e) {
      /* keep default size */
    }
    return { width: width, height: height };
  }

  /**
   * A cheap description of the timeline used by suggestion mode to notice
   * manual edits. Returns { key, tracks: { "V1": {clips, span} ... }, markers }.
   */
  async function getTimelineFingerprint() {
    const project = await ppro.Project.getActiveProject();
    const sequence = project ? await project.getActiveSequence() : null;
    if (!sequence) return null;
    const tracks = {};
    let budget = 400; // detailed timing for at most this many clips per poll
    const scan = async function (label, track) {
      const clips = trackClips(track);
      let sig = 0;
      if (clips.length <= budget) {
        for (const c of clips) {
          const st = await c.getStartTime();
          const en = await c.getEndTime();
          sig = (sig * 31 + Math.round(st.seconds * 100) * 7 + Math.round(en.seconds * 100)) % 2147483647;
        }
        budget -= clips.length;
      }
      tracks[label] = { clips: clips.length, sig: sig };
    };
    const vCount = await sequence.getVideoTrackCount();
    for (let i = 0; i < vCount; i++) await scan("V" + (i + 1), await sequence.getVideoTrack(i));
    const aCount = await sequence.getAudioTrackCount();
    for (let i = 0; i < aCount; i++) await scan("A" + (i + 1), await sequence.getAudioTrack(i));
    let markers = 0;
    try {
      markers = (await ppro.Markers.getMarkers(sequence)).getMarkers().length;
    } catch (e) {
      markers = 0;
    }
    return { sequence: sequence.name, key: sequence.name + "|" + JSON.stringify(tracks) + "|" + markers, tracks: tracks, markers: markers };
  }

  /** Human-readable difference between two fingerprints, for the suggestion prompt. */
  function describeChange(before, after) {
    if (!before || before.sequence !== after.sequence) return "switched to sequence " + after.sequence;
    const parts = [];
    Object.keys(after.tracks).forEach(function (label) {
      const a = after.tracks[label];
      const b = before.tracks[label];
      if (!b) parts.push(label + " added");
      else if (a.clips !== b.clips) parts.push(label + ": " + b.clips + " -> " + a.clips + " clips");
      else if (a.sig !== b.sig) parts.push(label + ": clips moved or trimmed");
    });
    Object.keys(before.tracks).forEach(function (label) {
      if (!after.tracks[label]) parts.push(label + " removed");
    });
    if (before.markers !== after.markers) parts.push("markers: " + before.markers + " -> " + after.markers);
    return parts.length ? parts.join("; ") : "small change";
  }

  // ---------- capabilities ----------

  async function getCapabilities() {
    const caps = {
      razor: false,
      frames: !!(ppro.Exporter && typeof ppro.Exporter.exportSequenceFrame === "function"),
      transcript: !!(ppro.Transcript && typeof ppro.Transcript.exportToJSON === "function"),
      effects: !!(ppro.VideoFilterFactory && ppro.ComponentParam !== undefined),
      transitions: !!(ppro.TransitionFactory && typeof ppro.TransitionFactory.createVideoTransition === "function"),
    };
    try {
      const project = await ppro.Project.getActiveProject();
      const sequence = project ? await project.getActiveSequence() : null;
      if (sequence) {
        const editor = ppro.SequenceEditor.getEditor(sequence);
        caps.razor = typeof editor.createRazorTrackAction === "function";
      }
    } catch (e) {
      /* no project open yet */
    }
    return caps;
  }

  // ---------- tools ----------

  const handlers = {
    async get_project_info() {
      const project = await getProject();
      const sequences = await project.getSequences();
      const active = await project.getActiveSequence();
      return {
        name: project.name,
        path: project.path,
        activeSequence: active ? active.name : null,
        sequences: sequences.map(function (s) {
          return s.name;
        }),
      };
    },

    async get_active_sequence() {
      const project = await getProject();
      const sequence = await getSequence(project);
      let fps = null;
      try {
        const settings = await sequence.getSettings();
        const rate = settings.getVideoFrameRate();
        fps = rate && rate.value ? round(rate.value) : null;
      } catch (e) {
        fps = null;
      }
      const info = {
        name: sequence.name,
        fps: fps,
        durationSeconds: secs(await sequence.getEndTime()),
        playheadSeconds: secs(await sequence.getPlayerPosition()),
        videoTracks: await sequence.getVideoTrackCount(),
        audioTracks: await sequence.getAudioTrackCount(),
      };
      try {
        info.inPointSeconds = secs(await sequence.getInPoint());
        info.outPointSeconds = secs(await sequence.getOutPoint());
      } catch (e) {
        /* optional */
      }
      return info;
    },

    async list_tracks() {
      const project = await getProject();
      const sequence = await getSequence(project);
      const out = { video: [], audio: [] };
      const vCount = await sequence.getVideoTrackCount();
      for (let i = 0; i < vCount; i++) {
        const t = await sequence.getVideoTrack(i);
        out.video.push({ index: i, label: "V" + (i + 1), name: t.name, muted: await t.isMuted(), clips: trackClips(t).length });
      }
      const aCount = await sequence.getAudioTrackCount();
      for (let i = 0; i < aCount; i++) {
        const t = await sequence.getAudioTrack(i);
        out.audio.push({ index: i, label: "A" + (i + 1), name: t.name, muted: await t.isMuted(), clips: trackClips(t).length });
      }
      return out;
    },

    async list_clips(input) {
      const project = await getProject();
      const sequence = await getSequence(project);
      const track = await getTrack(sequence, input.trackType, input.trackIndex);
      const clips = trackClips(track);
      const out = [];
      for (let i = 0; i < clips.length && i < MAX_LIST; i++) {
        const c = clips[i];
        let projectItemId = null;
        try {
          const pi = await c.getProjectItem();
          projectItemId = pi ? pi.getId() : null;
        } catch (e) {
          projectItemId = null;
        }
        out.push({
          clipIndex: i,
          name: await c.getName(),
          startSeconds: secs(await c.getStartTime()),
          endSeconds: secs(await c.getEndTime()),
          inPointSeconds: secs(await c.getInPoint()),
          outPointSeconds: secs(await c.getOutPoint()),
          disabled: await c.isDisabled(),
          projectItemId: projectItemId,
        });
      }
      return { trackType: input.trackType, trackIndex: input.trackIndex, total: clips.length, clips: out };
    },

    async list_markers() {
      const project = await getProject();
      const sequence = await getSequence(project);
      const owner = await ppro.Markers.getMarkers(sequence);
      const colors = markerColorNames();
      const markers = owner.getMarkers();
      return {
        total: markers.length,
        markers: markers.slice(0, MAX_LIST).map(function (m, i) {
          return {
            index: i,
            name: m.getName(),
            startSeconds: secs(m.getStart()),
            durationSeconds: secs(m.getDuration()),
            comment: m.getComments(),
            type: m.getType(),
            color: colors[m.getColorIndex()] || m.getColorIndex(),
          };
        }),
      };
    },

    async list_project_items(input) {
      const project = await getProject();
      const needle = String((input && input.search) || "").toLowerCase();
      const items = [];
      let total = 0;
      await walkProjectItems(project, function (item, info) {
        if (needle && info.name.toLowerCase().indexOf(needle) === -1) return false;
        total++;
        if (items.length < MAX_LIST) items.push(info);
        return false;
      });
      return { total: total, items: items };
    },

    async look_at_frames(input) {
      const project = await getProject();
      const sequence = await getSequence(project);
      const times = (input.timesSeconds || []).slice(0, 6);
      if (!times.length) throw new Error("No times given.");
      // 768 px on the long side keeps each image around 450 input tokens.
      const size = await scaledFrameSize(sequence, 768);
      const width = size.width;
      const height = size.height;
      const content = [];
      for (const t of times) {
        content.push({ type: "text", text: "Frame at " + round(t) + "s (sequence time):" });
        content.push({ type: "image", mediaType: "image/jpeg", data: await exportFrameBase64(sequence, t, width, height) });
      }
      // Special shape: main.js passes __content through as rich tool output.
      return { __content: content };
    },

    async add_markers(input) {
      const project = await getProject();
      const sequence = await getSequence(project);
      const list = input.markers || [];
      if (!list.length) throw new Error("No markers given.");
      const times = list.map(function (m) {
        return { m: m, start: ticks(m.timeSeconds), duration: ticks(m.durationSeconds || 0) };
      });
      const owner = await ppro.Markers.getMarkers(sequence);
      const commentType = ppro.Marker.MARKER_TYPE_COMMENT;
      chunk(times, MAX_ACTIONS).forEach(function (part, n) {
        runTransaction(project, "Add markers" + (n ? " (" + (n + 1) + ")" : ""), function () {
          return part.map(function (t) {
            return owner.createAddMarkerAction(t.m.name || "", commentType, t.start, t.duration, t.m.comment || "");
          });
        });
      });

      // Colors are set on the new marker objects in a follow-up step.
      const colored = list.filter(function (m) {
        return m.color && markerColorIndex(m.color) !== null;
      });
      if (colored.length) {
        const fresh = (await ppro.Markers.getMarkers(sequence)).getMarkers();
        const pairs = [];
        colored.forEach(function (m) {
          const match = fresh.find(function (fm) {
            return Math.abs(fm.getStart().seconds - m.timeSeconds) < 0.001 && fm.getName() === (m.name || "");
          });
          if (match) pairs.push({ marker: match, color: markerColorIndex(m.color) });
        });
        chunk(pairs, MAX_ACTIONS).forEach(function (part) {
          runTransaction(project, "Set marker colors", function () {
            return part.map(function (p) {
              return p.marker.createSetColorByIndexAction(p.color);
            });
          });
        });
      }
      return { added: list.length };
    },

    async delete_markers(input) {
      const project = await getProject();
      const sequence = await getSequence(project);
      const owner = await ppro.Markers.getMarkers(sequence);
      const markers = owner.getMarkers();
      const targets = [];
      (input.indices || []).forEach(function (i) {
        if (!markers[i]) throw new Error("No marker with index " + i + " (there are " + markers.length + ").");
        targets.push(markers[i]);
      });
      if (!targets.length) throw new Error("No marker indexes given.");
      chunk(targets, MAX_ACTIONS).forEach(function (part) {
        runTransaction(project, "Delete markers", function () {
          return part.map(function (m) {
            return owner.createRemoveMarkerAction(m);
          });
        });
      });
      return { deleted: targets.length };
    },

    async import_media(input) {
      const project = await getProject();
      const paths = (input.paths || []).filter(Boolean);
      if (!paths.length) throw new Error("No file paths given.");
      const targetBin = input.binName ? await findOrCreateBin(project, input.binName) : null;
      const ok = await project.importFiles(paths, true, targetBin, false);
      if (!ok) throw new Error("Premiere could not import the files. Check that the paths exist and the format is supported.");

      // Import can report success before items appear; poll briefly.
      const wanted = paths.map(normalizePath);
      let imported = [];
      for (let attempt = 0; attempt < 10; attempt++) {
        imported = [];
        await walkProjectItems(project, function (item, info) {
          if (info.mediaPath && wanted.indexOf(normalizePath(info.mediaPath)) !== -1) imported.push(info);
          return false;
        });
        if (imported.length >= wanted.length) break;
        await new Promise(function (r) {
          setTimeout(r, 300);
        });
      }
      const foundPaths = imported.map(function (i) {
        return normalizePath(i.mediaPath);
      });
      return {
        imported: imported,
        missing: paths.filter(function (p) {
          return foundPaths.indexOf(normalizePath(p)) === -1;
        }),
      };
    },

    async insert_clip(input) {
      return placeClip(input, true);
    },

    async overwrite_clip(input) {
      return placeClip(input, false);
    },

    async remove_clips(input) {
      const project = await getProject();
      const sequence = await getSequence(project);
      const items = [];
      const described = [];
      for (const ref of input.clips || []) {
        const track = await getTrack(sequence, ref.trackType, ref.trackIndex);
        const clips = trackClips(track);
        const clip = clips[ref.clipIndex];
        if (!clip) throw new Error("No clip " + ref.clipIndex + " on " + ref.trackType + " track " + ref.trackIndex + " (it has " + clips.length + ").");
        items.push(clip);
        described.push({ trackType: ref.trackType, trackIndex: ref.trackIndex, clipIndex: ref.clipIndex, name: await clip.getName() });
      }
      if (!items.length) throw new Error("No clips given.");
      const selection = await makeSelection(sequence, items);
      const editor = ppro.SequenceEditor.getEditor(sequence);
      runTransaction(project, input.ripple ? "Ripple delete clips" : "Remove clips", function () {
        return [editor.createRemoveItemsAction(selection, !!input.ripple, ppro.Constants.MediaType.VIDEO)];
      });
      return { removed: described, ripple: !!input.ripple };
    },

    async move_playhead(input) {
      const project = await getProject();
      const sequence = await getSequence(project);
      const ok = await sequence.setPlayerPosition(ticks(input.timeSeconds));
      if (!ok) throw new Error("Premiere did not move the playhead.");
      return { playheadSeconds: secs(await sequence.getPlayerPosition()) };
    },

    async razor_at(input) {
      const project = await getProject();
      const sequence = await getSequence(project);
      const editor = ppro.SequenceEditor.getEditor(sequence);
      if (typeof editor.createRazorTrackAction !== "function") {
        throw new Error("Razor is not available in this Premiere version (needs 27.1 or later).");
      }
      const scope = input.scope || "all";
      const vCount = scope === "audio" ? 0 : await sequence.getVideoTrackCount();
      const aCount = scope === "video" ? 0 : await sequence.getAudioTrackCount();
      const jobs = [];
      (input.timesSeconds || []).forEach(function (t) {
        const time = ticks(t);
        for (let i = 0; i < vCount; i++) jobs.push({ type: ppro.Constants.MediaType.VIDEO, index: i, time: time });
        for (let i = 0; i < aCount; i++) jobs.push({ type: ppro.Constants.MediaType.AUDIO, index: i, time: time });
      });
      if (!jobs.length) throw new Error("Nothing to cut.");
      const parts = chunk(jobs, MAX_ACTIONS);
      parts.forEach(function (part, n) {
        runTransaction(project, "Razor" + (parts.length > 1 ? " (" + (n + 1) + "/" + parts.length + ")" : ""), function () {
          return part.map(function (j) {
            return editor.createRazorTrackAction(j.type, j.index, j.time, true, ppro.Constants.MediaType.VIDEO);
          });
        });
      });
      return { cuts: (input.timesSeconds || []).length, undoSteps: parts.length };
    },
  };

  async function placeClip(input, isInsert) {
    const project = await getProject();
    const sequence = await getSequence(project);
    const item = await findProjectItem(project, input.projectItemId);
    const time = ticks(input.timeSeconds);
    const v = input.videoTrackIndex;
    const a = input.audioTrackIndex;
    if (!Number.isInteger(v) || v < 0 || !Number.isInteger(a) || a < 0) throw new Error("Track indexes must be integers >= 0.");
    const editor = ppro.SequenceEditor.getEditor(sequence);
    runTransaction(project, isInsert ? "Insert clip" : "Overwrite clip", function () {
      return [
        isInsert
          ? editor.createInsertProjectItemAction(item, time, v, a, false)
          : editor.createOverwriteItemAction(item, time, v, a),
      ];
    });
    return { placed: item.name, mode: isInsert ? "insert" : "overwrite", timeSeconds: input.timeSeconds, videoTrackIndex: v, audioTrackIndex: a };
  }

  /** Lets the other adapter files (analysis.js, effects.js) add tools. */
  function registerHandlers(more) {
    Object.keys(more).forEach(function (key) {
      handlers[key] = more[key];
    });
  }

  async function executeTool(name, input) {
    const handler = handlers[name];
    if (!handler) throw new Error("Unknown tool: " + name);
    return handler(input || {});
  }

  root.PCP_PREMIERE = {
    executeTool: executeTool,
    getCapabilities: getCapabilities,
    getTimelineFingerprint: getTimelineFingerprint,
    describeChange: describeChange,
    registerHandlers: registerHandlers,
    // Shared helpers for analysis.js and effects.js.
    util: {
      ppro: ppro,
      MAX_ACTIONS: MAX_ACTIONS,
      round: round,
      secs: secs,
      ticks: ticks,
      chunk: chunk,
      sleep: sleep,
      getProject: getProject,
      getSequence: getSequence,
      getTrack: getTrack,
      trackClips: trackClips,
      runTransaction: runTransaction,
      makeSelection: makeSelection,
      exportFrameFile: exportFrameFile,
      deleteEntry: deleteEntry,
      scaledFrameSize: scaledFrameSize,
    },
  };
})(globalThis);
