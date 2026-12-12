/*
 * Effect Controls tools: read and set component parameters (Motion, Opacity,
 * Volume, added effects), keyframes, adding/removing effects, transitions,
 * clip volume and an experimental nest.
 *
 * Keyframe positions in Premiere are in the clip's media time, not sequence
 * time, so every time goes through toSrc()/toSeq() (see analysis.js).
 *
 * Adds its tools to PCP_PREMIERE through registerHandlers().
 */
(function (root) {
  "use strict";

  const P = root.PCP_PREMIERE;
  const U = P.util;
  const ppro = U.ppro;
  const round = U.round;

  const MAX_PARAMS = 60;
  const BUILT_IN = ["motion", "opacity", "volume", "channel volume", "panner", "time remapping", "audio clip mixer"];

  // ---------- clip and component lookup ----------

  async function resolveClip(sequence, ref) {
    const track = await U.getTrack(sequence, ref.trackType, ref.trackIndex);
    const clips = U.trackClips(track);
    const clip = clips[ref.clipIndex];
    if (!clip) throw new Error("No clip " + ref.clipIndex + " on " + ref.trackType + " track " + ref.trackIndex + " (it has " + clips.length + ").");
    const start = (await clip.getStartTime()).seconds;
    const end = (await clip.getEndTime()).seconds;
    const inPoint = (await clip.getInPoint()).seconds;
    let speed = 1;
    try {
      speed = Math.abs(await clip.getSpeed()) || 1;
    } catch (e) {
      speed = 1;
    }
    return {
      ref: ref,
      clip: clip,
      name: await clip.getName(),
      start: start,
      end: end,
      chain: await clip.getComponentChain(),
      toSrc: function (seq) {
        return inPoint + (seq - start) * speed;
      },
      toSeq: function (src) {
        return start + (src - inPoint) / speed;
      },
    };
  }

  async function resolveClips(sequence, refs) {
    if (!refs || !refs.length) throw new Error("No clips given.");
    const out = [];
    for (const ref of refs) out.push(await resolveClip(sequence, ref));
    return out;
  }

  async function components(chain) {
    const out = [];
    const count = chain.getComponentCount();
    for (let i = 0; i < count; i++) {
      const c = chain.getComponentAtIndex(i);
      let name = "";
      let matchName = "";
      try {
        name = await c.getDisplayName();
      } catch (e) {
        name = "";
      }
      try {
        matchName = await c.getMatchName();
      } catch (e) {
        matchName = "";
      }
      out.push({ index: i, component: c, name: name, matchName: matchName });
    }
    return out;
  }

  async function findComponent(chain, wanted) {
    const key = String(wanted || "").toLowerCase();
    const list = await components(chain);
    const hit =
      list.find(function (c) {
        return c.name.toLowerCase() === key || c.matchName.toLowerCase() === key;
      }) ||
      list.find(function (c) {
        return c.name.toLowerCase().indexOf(key) !== -1 || c.matchName.toLowerCase().indexOf(key) !== -1;
      });
    if (!hit) {
      throw new Error(
        "No component '" + wanted + "' on this clip. It has: " + list.map(function (c) {
          return c.name;
        }).join(", ")
      );
    }
    return hit;
  }

  function params(component) {
    const out = [];
    const count = component.getParamCount();
    for (let i = 0; i < count; i++) {
      const p = component.getParam(i);
      out.push({ index: i, param: p, name: String(p.displayName || "") });
    }
    return out;
  }

  function findParam(component, wanted) {
    const key = String(wanted || "").toLowerCase();
    const list = params(component).filter(function (p) {
      return p.name;
    });
    const hit =
      list.find(function (p) {
        return p.name.toLowerCase() === key;
      }) ||
      list.find(function (p) {
        return p.name.toLowerCase().indexOf(key) !== -1;
      });
    if (!hit) {
      throw new Error(
        "No parameter '" + wanted + "'. Parameters: " + list.map(function (p) {
          return p.name;
        }).join(", ")
      );
    }
    return hit.param;
  }

  // ---------- values ----------

  /** Plain JSON for a Keyframe / PointKeyframe / Color / MogrtText value. */
  function plain(v) {
    if (v === null || v === undefined) return null;
    if (typeof v === "number") return round(v);
    if (typeof v === "string" || typeof v === "boolean") return v;
    if (Array.isArray(v)) return v.map(plain);
    if (typeof v.red === "number" && typeof v.green === "number") {
      const hex = function (x) {
        return ("0" + Math.round(Math.max(0, Math.min(1, x)) * 255).toString(16)).slice(-2);
      };
      return "#" + hex(v.red) + hex(v.green) + hex(v.blue);
    }
    if (typeof v.x === "number" && typeof v.y === "number") return [round(v.x), round(v.y)];
    if (v.value !== undefined) return plain(v.value);
    if (typeof v.getText === "function") {
      try {
        return v.getText();
      } catch (e) {
        return "(text)";
      }
    }
    return String(v);
  }

  /** Parses the text value Claude sends into what createKeyframe expects. */
  function parseValue(text) {
    const s = String(text).trim();
    if (/^(true|false)$/i.test(s)) return s.toLowerCase() === "true";
    const hex = /^#?([0-9a-f]{6})$/i.exec(s);
    if (hex && s.charAt(0) === "#") {
      const n = parseInt(hex[1], 16);
      return new ppro.Color(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, 1);
    }
    const point = /^\[?\s*(-?[\d.]+)\s*[,;]\s*(-?[\d.]+)\s*\]?$/.exec(s);
    if (point) return new ppro.PointF(Number(point[1]), Number(point[2]));
    if (s !== "" && isFinite(Number(s))) return Number(s);
    return s;
  }

  const INTERPOLATION = {
    linear: function () {
      return ppro.Keyframe.INTERPOLATION_MODE_LINEAR;
    },
    bezier: function () {
      return ppro.Keyframe.INTERPOLATION_MODE_BEZIER;
    },
    hold: function () {
      return ppro.Keyframe.INTERPOLATION_MODE_HOLD;
    },
  };

  async function readParam(p, info) {
    const out = { name: p.name };
    const param = p.param;
    try {
      out.value = plain(await param.getStartValue());
    } catch (e) {
      out.value = null;
    }
    let timeVarying = false;
    try {
      timeVarying = !!param.isTimeVarying();
    } catch (e) {
      timeVarying = false;
    }
    if (timeVarying) {
      try {
        const times = param.getKeyframeListAsTickTimes() || [];
        out.keyframes = [];
        for (const t of times.slice(0, 50)) {
          let value = null;
          try {
            value = plain(param.getKeyframePtr(t).value);
          } catch (e) {
            value = null;
          }
          out.keyframes.push({ atSeconds: round(info.toSeq(t.seconds)), value: value });
        }
      } catch (e) {
        out.keyframes = [];
      }
    }
    return out;
  }

  // ---------- handlers ----------

  async function getClipEffects(input) {
    const project = await U.getProject();
    const sequence = await U.getSequence(project);
    const info = await resolveClip(sequence, input);
    const list = await components(info.chain);
    const out = [];
    for (const c of list) {
      const entry = { componentIndex: c.index, name: c.name, matchName: c.matchName, params: [] };
      for (const p of params(c.component).slice(0, MAX_PARAMS)) {
        if (!p.name) continue; // group headers and hidden params
        entry.params.push(await readParam(p, info));
      }
      out.push(entry);
    }
    return { clip: info.name, startSeconds: round(info.start), endSeconds: round(info.end), components: out };
  }

  /**
   * Turns keyframing on or off for params where it has to change. Premiere
   * needs this as its own step before keyframes are added.
   */
  function setTimeVarying(project, jobs, wanted) {
    const need = jobs.filter(function (j) {
      try {
        return !!j.param.isTimeVarying() !== wanted;
      } catch (e) {
        return true;
      }
    });
    if (!need.length) return 0;
    U.runTransaction(project, wanted ? "Enable keyframes" : "Remove keyframes", function () {
      return need.map(function (j) {
        return j.param.createSetTimeVaryingAction(wanted);
      });
    });
    return need.length;
  }

  async function applyParamChanges(project, info, component, changes, interpolation, label) {
    const fixed = [];
    const keyed = [];
    changes.forEach(function (ch) {
      const param = findParam(component, ch.param);
      const job = { param: param, value: parseValue(ch.value), at: Number(ch.atSeconds), name: ch.param };
      if (job.at >= 0) {
        if (job.at < info.start - 0.001 || job.at > info.end + 0.001) {
          throw new Error("Keyframe time " + job.at + "s is outside clip " + info.name + " (" + round(info.start) + "-" + round(info.end) + "s).");
        }
        keyed.push(job);
      } else {
        fixed.push(job);
      }
    });
    let cleared = 0;
    if (fixed.length) cleared = setTimeVarying(project, fixed, false);
    if (keyed.length) {
      const unsupported = [];
      for (const j of keyed) {
        let ok = true;
        try {
          ok = await j.param.areKeyframesSupported();
        } catch (e) {
          ok = true;
        }
        if (!ok) unsupported.push(j.name);
      }
      if (unsupported.length) throw new Error("These parameters cannot have keyframes: " + unsupported.join(", "));
      setTimeVarying(project, keyed, true);
    }
    U.runTransaction(project, label, function () {
      const actions = [];
      fixed.forEach(function (j) {
        actions.push(j.param.createSetValueAction(j.param.createKeyframe(j.value), true));
      });
      keyed.forEach(function (j) {
        const kf = j.param.createKeyframe(j.value);
        j.time = U.ticks(Math.max(0, info.toSrc(j.at)));
        kf.position = j.time;
        actions.push(j.param.createAddKeyframeAction(kf));
      });
      return actions;
    });
    const mode = INTERPOLATION[interpolation] ? INTERPOLATION[interpolation]() : null;
    if (keyed.length && typeof mode === "number" && interpolation !== "linear") {
      U.runTransaction(project, "Keyframe interpolation", function () {
        return keyed.map(function (j) {
          return j.param.createSetInterpolationAtKeyframeAction(j.time, mode, true);
        });
      });
    }
    return { fixed: fixed.length, keyframes: keyed.length, keyframesCleared: cleared };
  }

  async function setEffectParams(input) {
    const project = await U.getProject();
    const sequence = await U.getSequence(project);
    const clips = await resolveClips(sequence, input.clips);
    const changes = input.changes || [];
    if (!changes.length) throw new Error("No changes given.");
    const results = [];
    for (const info of clips) {
      const comp = await findComponent(info.chain, input.component);
      const r = await applyParamChanges(project, info, comp.component, changes, input.interpolation, "Set " + comp.name);
      results.push(Object.assign({ clip: info.name, component: comp.name }, r));
    }
    return { changed: results };
  }

  async function listAvailableEffects(input) {
    const needle = String(input.search || "").toLowerCase();
    let names = [];
    let matchNames = [];
    if (input.kind === "audio") {
      names = await ppro.AudioFilterFactory.getDisplayNames();
    } else if (input.kind === "transition") {
      matchNames = await ppro.TransitionFactory.getVideoTransitionMatchNames();
    } else {
      names = await ppro.VideoFilterFactory.getDisplayNames();
      matchNames = await ppro.VideoFilterFactory.getMatchNames();
    }
    const rows = [];
    const total = Math.max(names.length, matchNames.length);
    for (let i = 0; i < total; i++) {
      const row = {};
      if (names[i]) row.name = names[i];
      if (matchNames[i]) row.matchName = matchNames[i];
      const hay = ((row.name || "") + " " + (row.matchName || "")).toLowerCase();
      if (!needle || hay.indexOf(needle) !== -1) rows.push(row);
    }
    return { kind: input.kind, total: rows.length, effects: rows.slice(0, 200) };
  }

  async function videoMatchName(wanted) {
    const key = String(wanted || "").toLowerCase();
    const matchNames = await ppro.VideoFilterFactory.getMatchNames();
    let hit = matchNames.find(function (m) {
      return m.toLowerCase() === key;
    });
    if (hit) return hit;
    const names = await ppro.VideoFilterFactory.getDisplayNames();
    if (names.length === matchNames.length) {
      const i = names.findIndex(function (n) {
        return n.toLowerCase() === key;
      });
      if (i !== -1) return matchNames[i];
    }
    hit = matchNames.find(function (m) {
      return m.toLowerCase().indexOf(key) !== -1;
    });
    if (hit) return hit;
    throw new Error("No video effect named '" + wanted + "'. Use list_available_effects.");
  }

  async function audioDisplayName(wanted) {
    const key = String(wanted || "").toLowerCase();
    const names = await ppro.AudioFilterFactory.getDisplayNames();
    const hit =
      names.find(function (n) {
        return n.toLowerCase() === key;
      }) ||
      names.find(function (n) {
        return n.toLowerCase().indexOf(key) !== -1;
      });
    if (!hit) throw new Error("No audio effect named '" + wanted + "'. Use list_available_effects.");
    return hit;
  }

  async function addEffect(input) {
    const project = await U.getProject();
    const sequence = await U.getSequence(project);
    const clips = await resolveClips(sequence, input.clips);
    const jobs = [];
    let videoName = null;
    let audioName = null;
    for (const info of clips) {
      let component;
      if (info.ref.trackType === "audio") {
        audioName = audioName || (await audioDisplayName(input.effect));
        component = await ppro.AudioFilterFactory.createComponentByDisplayName(audioName, info.clip);
      } else {
        videoName = videoName || (await videoMatchName(input.effect));
        component = await ppro.VideoFilterFactory.createComponent(videoName);
      }
      jobs.push({ chain: info.chain, component: component });
    }
    U.chunk(jobs, U.MAX_ACTIONS).forEach(function (part) {
      U.runTransaction(project, "Add effect " + (videoName || audioName), function () {
        return part.map(function (j) {
          return j.chain.createAppendComponentAction(j.component);
        });
      });
    });
    return { added: videoName || audioName, clips: clips.length };
  }

  async function removeEffect(input) {
    const project = await U.getProject();
    const sequence = await U.getSequence(project);
    const info = await resolveClip(sequence, input);
    const list = await components(info.chain);
    const target = list[input.componentIndex];
    if (!target) throw new Error("No component " + input.componentIndex + " on this clip.");
    if (BUILT_IN.indexOf(target.name.toLowerCase()) !== -1) throw new Error(target.name + " is built into every clip and cannot be removed.");
    U.runTransaction(project, "Remove effect " + target.name, function () {
      return [info.chain.createRemoveComponentAction(target.component)];
    });
    return { removed: target.name, clip: info.name };
  }

  // Premiere stores Volume > Level as a linear value with a +15 dB offset.
  function dbToLevel(db) {
    return Math.pow(10, (db - 15) / 20);
  }

  function levelToDb(level) {
    return level > 0 ? round(20 * Math.log10(level) + 15) : null;
  }

  async function setClipVolume(input) {
    const project = await U.getProject();
    const sequence = await U.getSequence(project);
    const clips = await resolveClips(sequence, input.clips);
    const points = input.points || [];
    if (!points.length) throw new Error("No levels given.");
    points.forEach(function (p) {
      if (!(p.db <= 15)) throw new Error("Premiere allows at most +15 dB on a clip's volume.");
    });
    const results = [];
    for (const info of clips) {
      if (info.ref.trackType !== "audio") throw new Error("set_clip_volume works on audio clips; " + info.name + " is on a video track.");
      const comp = await findComponent(info.chain, "Volume");
      const changes = points.map(function (p) {
        return { param: "Level", value: String(dbToLevel(p.db)), atSeconds: p.atSeconds };
      });
      const r = await applyParamChanges(project, info, comp.component, changes, "linear", "Set volume");
      let readBack = null;
      try {
        const level = plain(await findParam(comp.component, "Level").getStartValue());
        readBack = typeof level === "number" ? levelToDb(level) : null;
      } catch (e) {
        readBack = null;
      }
      results.push(Object.assign({ clip: info.name, levelDbNow: readBack }, r));
    }
    return { changed: results };
  }

  async function findTransition(wanted) {
    const key = String(wanted || "cross dissolve").toLowerCase().replace(/\s+/g, "");
    const names = await ppro.TransitionFactory.getVideoTransitionMatchNames();
    const flat = function (n) {
      return n.toLowerCase().replace(/\s+/g, "");
    };
    const hit =
      names.find(function (n) {
        return flat(n) === key;
      }) ||
      names.find(function (n) {
        return flat(n).indexOf(key) !== -1;
      });
    if (!hit) throw new Error("No transition matching '" + wanted + "'. Use list_available_effects with kind 'transition'.");
    return hit;
  }

  async function addTransition(input) {
    const project = await U.getProject();
    const sequence = await U.getSequence(project);
    const clips = await resolveClips(sequence, input.clips);
    const matchName = await findTransition(input.transition);
    const duration = Number(input.durationSeconds) > 0 ? Number(input.durationSeconds) : 1;
    const jobs = clips.map(function (info) {
      if (info.ref.trackType !== "video") throw new Error("Transitions can be added to video clips only.");
      const options = new ppro.AddTransitionOptions();
      options.setApplyToStart(input.position === "start");
      options.setDuration(U.ticks(duration));
      return { clip: info.clip, transition: ppro.TransitionFactory.createVideoTransition(matchName), options: options };
    });
    U.chunk(jobs, U.MAX_ACTIONS).forEach(function (part) {
      U.runTransaction(project, "Add transition", function () {
        return part.map(function (j) {
          return j.clip.createAddVideoTransitionAction(j.transition, j.options);
        });
      });
    });
    return { transition: matchName, clips: clips.length, durationSeconds: duration, position: input.position };
  }

  /**
   * Nest, built from what the API offers: make a subsequence of the range,
   * remove the clips, and place the subsequence where they were.
   */
  async function nestClips(input) {
    const from = Number(input.startSeconds);
    const to = Number(input.endSeconds);
    if (!(from >= 0 && to > from)) throw new Error("Give a range with 0 <= startSeconds < endSeconds.");
    const project = await U.getProject();
    const sequence = await U.getSequence(project);
    if (typeof sequence.createSubsequence !== "function") throw new Error("This Premiere version cannot make subsequences.");

    const inside = [];
    let lowestVideo = null;
    let lowestAudio = null;
    const scan = async function (type, count) {
      for (let i = 0; i < count; i++) {
        const track = type === "video" ? await sequence.getVideoTrack(i) : await sequence.getAudioTrack(i);
        for (const clip of U.trackClips(track)) {
          const st = (await clip.getStartTime()).seconds;
          const en = (await clip.getEndTime()).seconds;
          if (en <= from + 0.001 || st >= to - 0.001) continue;
          if (st < from - 0.001 || en > to + 0.001) {
            throw new Error("Clip '" + (await clip.getName()) + "' on " + (type === "video" ? "V" : "A") + (i + 1) + " crosses the range edge (" + round(st) + "-" + round(en) + "s). Cut it at the range edges first.");
          }
          inside.push({ clip: clip, type: type });
          if (type === "video" && lowestVideo === null) lowestVideo = i;
          if (type === "audio" && lowestAudio === null) lowestAudio = i;
        }
      }
    };
    await scan("video", await sequence.getVideoTrackCount());
    await scan("audio", await sequence.getAudioTrackCount());
    if (!inside.length) throw new Error("There are no clips in that range.");

    // The subsequence follows the sequence in/out points; restore them afterwards.
    let oldIn = null;
    let oldOut = null;
    try {
      oldIn = await sequence.getInPoint();
      oldOut = await sequence.getOutPoint();
    } catch (e) {
      oldIn = null;
    }
    U.runTransaction(project, "Set range for nest", function () {
      return [sequence.createSetInPointAction(U.ticks(from)), sequence.createSetOutPointAction(U.ticks(to))];
    });
    let sub;
    try {
      sub = await sequence.createSubsequence(true);
    } finally {
      if (oldIn && oldOut) {
        try {
          U.runTransaction(project, "Restore in/out", function () {
            return [sequence.createSetInPointAction(oldIn), sequence.createSetOutPointAction(oldOut)];
          });
        } catch (e) {
          /* the user can reset in/out by hand */
        }
      }
    }
    if (!sub) throw new Error("Premiere did not create the nested sequence.");
    const subItem = await sub.getProjectItem();
    if (input.name) {
      try {
        U.runTransaction(project, "Name nested sequence", function () {
          return [subItem.createSetNameAction(input.name)];
        });
      } catch (e) {
        /* keep Premiere's name */
      }
    }

    const editor = ppro.SequenceEditor.getEditor(sequence);
    const videoItems = inside.filter(function (x) {
      return x.type === "video";
    }).map(function (x) {
      return x.clip;
    });
    const audioItems = inside.filter(function (x) {
      return x.type === "audio";
    }).map(function (x) {
      return x.clip;
    });
    if (videoItems.length) {
      const sel = await U.makeSelection(sequence, videoItems);
      U.runTransaction(project, "Nest: remove video", function () {
        return [editor.createRemoveItemsAction(sel, false, ppro.Constants.MediaType.VIDEO)];
      });
    }
    if (audioItems.length) {
      const sel = await U.makeSelection(sequence, audioItems);
      U.runTransaction(project, "Nest: remove audio", function () {
        return [editor.createRemoveItemsAction(sel, false, ppro.Constants.MediaType.AUDIO)];
      });
    }
    U.runTransaction(project, "Nest: place nested sequence", function () {
      return [editor.createOverwriteItemAction(subItem, U.ticks(from), lowestVideo === null ? 0 : lowestVideo, lowestAudio === null ? 0 : lowestAudio)];
    });
    return { nested: input.name || sub.name, clips: inside.length, startSeconds: from, endSeconds: to, undoSteps: "several (undo until the clips are back)" };
  }


  // ---------- titles ----------

  function projectTitlesDir(project) {
    const path = String(project.path || "");
    const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
    if (cut <= 0) return "";
    const sep = path.indexOf("\\") !== -1 ? "\\" : "/";
    return path.slice(0, cut) + sep + "Titles";
  }

  /**
   * Titles: Premiere's API cannot create text layers, so the helper draws the
   * title as a transparent PNG the size of the frame, and it is placed on a
   * video track like any other still.
   */
  /** Identifies the open project for the template library: GUID and path. */
  async function projectRef() {
    const project = await U.getProject();
    let guid = "";
    try {
      guid = project.guid ? String(project.guid.toString()) : "";
    } catch (e) {
      guid = "";
    }
    if (guid.indexOf("[object") === 0) guid = "";
    return { guid: guid, path: String(project.path || ""), name: String(project.name || "") };
  }

  /** Imports a title image and overwrites it onto the track; returns the new clip or null. */
  async function placeImageTitle(project, sequence, path, start, trackIndex) {
    const imported = await P.executeTool("import_media", { paths: [path], binName: "Titles" });
    if (!imported.imported || !imported.imported.length) throw new Error("Premiere did not import the title image " + path);
    const itemId = imported.imported[0].id;
    let item = null;
    const rootItem = await project.getRootItem();
    const stack = [rootItem];
    while (stack.length && !item) {
      const folder = stack.pop();
      for (const child of await folder.getItems()) {
        if (child.getId && child.getId() === itemId) {
          item = child;
          break;
        }
        const sub = ppro.FolderItem.cast(child);
        if (sub && !ppro.ClipProjectItem.cast(child)) stack.push(sub);
      }
    }
    if (!item) throw new Error("Imported title not found in the project.");
    const editor = ppro.SequenceEditor.getEditor(sequence);
    U.runTransaction(project, "Add title", function () {
      return [editor.createOverwriteItemAction(item, U.ticks(start), trackIndex, 0)];
    });
    if (trackIndex >= (await sequence.getVideoTrackCount())) return null;
    const track = await sequence.getVideoTrack(trackIndex);
    for (const clip of U.trackClips(track)) {
      const st = (await clip.getStartTime()).seconds;
      if (Math.abs(st - start) > 0.05) continue;
      const pi = await clip.getProjectItem();
      if (pi && pi.getId() === itemId) return clip;
    }
    return null;
  }

  /**
   * Inserts a .mogrt title. insertMogrtFromPath makes an insert (ripple) edit,
   * so the title goes in at the end of the sequence, where nothing moves, and
   * is then moved to its place.
   */
  async function placeTemplateTitle(project, sequence, path, start, trackIndex) {
    const editor = ppro.SequenceEditor.getEditor(sequence);
    if (typeof editor.insertMogrtFromPath !== "function") throw new Error("This Premiere version cannot insert templates.");
    const end = (await sequence.getEndTime()).seconds;
    let items = null;
    project.lockedAccess(function () {
      items = editor.insertMogrtFromPath(path, U.ticks(end), trackIndex, 0);
    });
    if (items && typeof items.then === "function") items = await items;
    if (!items || !items.length) throw new Error("Premiere did not insert the template.");
    const shift = ppro.TickTime.createWithSeconds(start - end);
    U.runTransaction(project, "Move title into place", function () {
      return items.map(function (it) {
        return it.createMoveAction(shift);
      });
    });
    return items[0];
  }

  async function addTitle(input) {
    if (typeof root.PCP_MEDIA !== "function") throw new Error("Titles need the helper program. Start it and check Settings.");
    const project = await U.getProject();
    const sequence = await U.getSequence(project);
    const start = Number(input.startSeconds);
    const duration = Number(input.durationSeconds) > 0 ? Number(input.durationSeconds) : 4;
    if (!(start >= 0)) throw new Error("startSeconds must be >= 0.");
    let width = 1920;
    let height = 1080;
    try {
      const size = await sequence.getFrameSize();
      if (size && size.width && size.height) {
        width = Math.round(size.width);
        height = Math.round(size.height);
      }
    } catch (e) {
      /* keep 1080p */
    }
    const vCount = await sequence.getVideoTrackCount();
    const trackIndex = Number.isInteger(input.videoTrackIndex) && input.videoTrackIndex >= 0 ? input.videoTrackIndex : vCount;
    const notes = [];
    let placed = null;
    let file = null;
    let kind = "image";

    // Editable text from the user's own .mogrt template, when there is one.
    // The project's template from Settings, else the default template, else an image.
    const info = root.PCP_MEDIA_INFO || {};
    let templateName = "";
    if (info.templates) {
      try {
        const made = await root.PCP_MEDIA("mogrt_title", {
          project: await projectRef(),
          text: input.text,
          subtitle: input.subtitle || "",
          dir: projectTitlesDir(project),
        });
        if (made.path) {
          file = made.path;
          templateName = made.template || "";
          placed = await placeTemplateTitle(project, sequence, made.path, start, trackIndex);
          kind = "text";
        }
      } catch (e) {
        notes.push("Template title failed, used an image instead: " + (e && e.message ? e.message : e));
        placed = null;
        file = null;
      }
    }

    if (!file) {
      const rendered = await root.PCP_MEDIA("title", {
        text: input.text,
        subtitle: input.subtitle || "",
        style: input.style,
        position: input.position,
        fontSize: Number(input.fontSize) > 0 ? Number(input.fontSize) : 0,
        color: input.color || "",
        background: input.background || "",
        width: width,
        height: height,
        dir: projectTitlesDir(project),
      });
      file = rendered.path;
      placed = await placeImageTitle(project, sequence, rendered.path, start, trackIndex);
    }

    if (!placed) {
      notes.push("The title was placed but could not be found again to set its length and fades.");
    } else {
      try {
        U.runTransaction(project, "Set title length", function () {
          return [placed.createSetEndAction(U.ticks(start + duration))];
        });
      } catch (e) {
        notes.push("Length not set: " + (e && e.message ? e.message : e));
      }
      const fade = Math.min(Number(input.fadeSeconds) || 0, duration / 2);
      if (fade > 0) {
        try {
          // Find the clip by its start time; track item objects are not reused.
          const trackItems = U.trackClips(await sequence.getVideoTrack(trackIndex));
          let clipIndex = -1;
          for (let i = 0; i < trackItems.length && clipIndex === -1; i++) {
            if (Math.abs((await trackItems[i].getStartTime()).seconds - start) < 0.05) clipIndex = i;
          }
          if (clipIndex === -1) throw new Error("title clip not found on the track");
          const info = await resolveClip(sequence, { trackType: "video", trackIndex: trackIndex, clipIndex: clipIndex });
          const comp = await findComponent(info.chain, "Opacity");
          const end = start + duration;
          await applyParamChanges(project, info, comp.component, [
            { param: "Opacity", value: "0", atSeconds: start },
            { param: "Opacity", value: "100", atSeconds: start + fade },
            { param: "Opacity", value: "100", atSeconds: end - fade },
            { param: "Opacity", value: "0", atSeconds: Math.max(start, end - 0.001) },
          ], "linear", "Title fade");
        } catch (e) {
          notes.push("Fade not set: " + (e && e.message ? e.message : e));
        }
      }
    }
    return {
      title: input.text,
      kind: kind === "text" ? "editable text (template)" : "image",
      template: templateName || undefined,
      file: file,
      videoTrack: "V" + (trackIndex + 1),
      startSeconds: start,
      endSeconds: start + duration,
      notes: notes,
    };
  }

  P.registerHandlers({
    add_title: addTitle,
    get_clip_effects: getClipEffects,
    set_effect_params: setEffectParams,
    list_available_effects: listAvailableEffects,
    add_effect: addEffect,
    remove_effect: removeEffect,
    set_clip_volume: setClipVolume,
    add_transition: addTransition,
    nest_clips: nestClips,
  });

  root.PCP_EFFECTS = { projectRef: projectRef, parseValue: parseValue, plain: plain, dbToLevel: dbToLevel, levelToDb: levelToDb };
})(globalThis);
