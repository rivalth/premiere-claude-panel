/*
 * Tool definitions shared by both connection modes.
 *
 * - API key mode: the panel sends these to the Messages API as client tools.
 * - Subscription mode: the Node helper turns the same definitions into an
 *   in-process MCP server for the Agent SDK.
 *
 * The file is loaded as a plain <script> in the UXP panel (sets
 * globalThis.PCP_TOOLS) and with require() in Node (module.exports).
 */
(function (root) {
  "use strict";

  const TRACK_TYPE = {
    type: "string",
    enum: ["video", "audio"],
    description: "Track type.",
  };

  const CLIP_REFS = {
    type: "array",
    description: "Clips to change, from list_clips.",
    items: {
      type: "object",
      properties: {
        trackType: TRACK_TYPE,
        trackIndex: { type: "integer", description: "Track index." },
        clipIndex: { type: "integer", description: "Clip index from list_clips." },
      },
      required: ["trackType", "trackIndex", "clipIndex"],
      additionalProperties: false,
    },
  };

  const MARKER_COLORS = ["green", "red", "magenta", "orange", "yellow", "blue", "cyan"];

  function obj(properties, required) {
    return {
      type: "object",
      properties: properties,
      required: required || Object.keys(properties),
      additionalProperties: false,
    };
  }

  const TOOLS = [
    {
      name: "get_project_info",
      description:
        "Returns the open project's name and path, its sequences, and which sequence is active. Call this first when you need an overview.",
      input_schema: obj({}),
    },
    {
      name: "get_active_sequence",
      description:
        "Returns the active sequence: name, frame rate, duration in seconds, in/out points, playhead position, and track counts.",
      input_schema: obj({}),
    },
    {
      name: "list_tracks",
      description: "Lists the video and audio tracks of the active sequence with their index, name, mute state and clip count. Track indexes start at 0 (V1 = video 0, A1 = audio 0).",
      input_schema: obj({}),
    },
    {
      name: "list_clips",
      description:
        "Lists the clips on one track of the active sequence. Each clip has a clipIndex (its position on that track, starting at 0), name, start/end in seconds on the timeline, in/out points in the source, and its projectItemId.",
      input_schema: obj({
        trackType: TRACK_TYPE,
        trackIndex: { type: "integer", description: "Track index, starting at 0." },
      }),
    },
    {
      name: "list_markers",
      description: "Lists the markers of the active sequence with index, name, start, duration, comment, type and color.",
      input_schema: obj({}),
    },
    {
      name: "list_project_items",
      description:
        "Lists media items and sequences in the project's bins (recursively). Use the returned id as projectItemId for insert_clip / overwrite_clip. Pass an empty string as search to list everything, or part of a name to filter.",
      input_schema: obj({
        search: { type: "string", description: "Case-insensitive name filter. Empty string lists all items." },
      }),
    },
    {
      name: "look_at_frames",
      requires: "frames",
      description:
        "Exports still frames of the active sequence at the given times and returns them as images, so you can see what is on screen (framing, content, text, color). Use it sparingly: at most 6 times per call. Times are in seconds on the sequence.",
      input_schema: obj({
        timesSeconds: { type: "array", items: { type: "number" }, description: "Up to 6 times in seconds." },
      }),
    },
    {
      name: "get_transcript",
      requires: "transcript",
      description:
        "Returns what is said in a time range of the active sequence, in sequence time. Source 'premiere' uses Premiere's own transcripts of the clips (create them with transcribe_clips if missing). Source 'whisper' transcribes the audio locally with Whisper when the helper has it installed. Use detail 'segments' for an overview and 'words' for exact cut points (each word has start/end; filler words are flagged).",
      input_schema: obj({
        startSeconds: { type: "number", description: "Range start on the sequence, in seconds." },
        endSeconds: { type: "number", description: "Range end on the sequence, in seconds." },
        audioTrackIndex: { type: "integer", description: "Audio track index (0 = A1), or -1 for all audio tracks." },
        detail: { type: "string", enum: ["segments", "words"], description: "Sentences with times, or every word with times." },
        source: { type: "string", enum: ["premiere", "whisper"], description: "Transcript source. Prefer 'premiere'." },
      }),
    },
    {
      name: "transcribe_clips",
      requires: "transcript",
      description:
        "Starts Premiere's speech-to-text for clips in a range that have no transcript yet. Can take minutes. The user is asked to confirm first.",
      input_schema: obj({
        startSeconds: { type: "number", description: "Range start on the sequence, in seconds." },
        endSeconds: { type: "number", description: "Range end on the sequence, in seconds." },
        audioTrackIndex: { type: "integer", description: "Audio track index (0 = A1), or -1 for all audio tracks." },
        language: { type: "string", description: "Language code such as 'tr-TR' or 'en-US'. Empty string uses Premiere's preference." },
      }),
    },
    {
      name: "detect_shots",
      description:
        "Finds shot boundaries on a video track in a range: edit points between clips, plus camera/scene changes inside clips when the media helper (ffmpeg) is available. Returns times in sequence seconds; pair with look_at_frames to see each shot.",
      input_schema: obj({
        startSeconds: { type: "number", description: "Range start on the sequence, in seconds." },
        endSeconds: { type: "number", description: "Range end on the sequence, in seconds." },
        videoTrackIndex: { type: "integer", description: "Video track index (0 = V1)." },
        sensitivity: { type: "string", enum: ["low", "medium", "high"], description: "How small a visual change counts as a new shot." },
      }),
    },
    {
      name: "find_silences",
      requires: "media",
      description:
        "Finds silent stretches on an audio track in a range using ffmpeg (media helper). Also reports gaps where the track has no clip. Times are sequence seconds. More precise than the transcript for 'remove the pauses'.",
      input_schema: obj({
        startSeconds: { type: "number", description: "Range start on the sequence, in seconds." },
        endSeconds: { type: "number", description: "Range end on the sequence, in seconds." },
        audioTrackIndex: { type: "integer", description: "Audio track index (0 = A1)." },
        minDurationSeconds: { type: "number", description: "Shortest pause to report, e.g. 0.7." },
        thresholdDb: { type: "number", description: "Level counted as silence, e.g. -35 (lower = stricter)." },
      }),
    },
    {
      name: "contact_sheet",
      requires: "sheet",
      description:
        "Returns one image with a grid of frames spread evenly across a range of the sequence: the cheapest way to scan a long section. Up to 6 columns x 6 rows. The reply lists the time of each cell, left to right, top to bottom.",
      input_schema: obj({
        startSeconds: { type: "number", description: "Range start on the sequence, in seconds." },
        endSeconds: { type: "number", description: "Range end on the sequence, in seconds." },
        columns: { type: "integer", description: "Columns, 1 to 6." },
        rows: { type: "integer", description: "Rows, 1 to 6." },
      }),
    },
    {
      name: "add_markers",
      description:
        "Adds one or more markers to the active sequence in a single undo step. Use this to mark points of interest, or to mark cut points when razor cutting is not available.",
      input_schema: obj({
        markers: {
          type: "array",
          description: "Markers to add.",
          items: obj({
            timeSeconds: { type: "number", description: "Marker start time on the sequence, in seconds." },
            name: { type: "string", description: "Marker name. May be empty." },
            comment: { type: "string", description: "Marker comment. May be empty." },
            durationSeconds: { type: "number", description: "Marker duration in seconds. 0 for a point marker." },
            color: { type: "string", enum: MARKER_COLORS, description: "Marker color." },
          }),
        },
      }),
    },
    {
      name: "delete_markers",
      description: "Deletes markers of the active sequence by their index from list_markers, in a single undo step.",
      input_schema: obj({
        indices: { type: "array", items: { type: "integer" }, description: "Marker indexes from list_markers." },
      }),
    },
    {
      name: "import_media",
      description:
        "Imports media files into the project by absolute file path (Windows: C:\\\\folder\\\\file.mp4, macOS: /Users/name/file.mp4). Optionally into a bin, which is created at the project root if it does not exist. Returns the imported project items with their ids.",
      input_schema: obj({
        paths: { type: "array", items: { type: "string" }, description: "Absolute file paths." },
        binName: { type: "string", description: "Target bin name at the project root. Empty string imports into the root." },
      }),
    },
    {
      name: "insert_clip",
      description:
        "Inserts a project item into the active sequence at a time. Insert pushes later clips to the right (ripple). Use list_project_items to get the projectItemId.",
      input_schema: obj({
        projectItemId: { type: "string", description: "Project item id from list_project_items." },
        timeSeconds: { type: "number", description: "Timeline position in seconds." },
        videoTrackIndex: { type: "integer", description: "Video track index (0 = V1)." },
        audioTrackIndex: { type: "integer", description: "Audio track index (0 = A1)." },
      }),
    },
    {
      name: "overwrite_clip",
      description:
        "Places a project item into the active sequence at a time, overwriting whatever is there without moving other clips.",
      input_schema: obj({
        projectItemId: { type: "string", description: "Project item id from list_project_items." },
        timeSeconds: { type: "number", description: "Timeline position in seconds." },
        videoTrackIndex: { type: "integer", description: "Video track index (0 = V1)." },
        audioTrackIndex: { type: "integer", description: "Audio track index (0 = A1)." },
      }),
    },
    {
      name: "remove_clips",
      description:
        "Removes clips from the active sequence in a single undo step. With ripple=true the gap is closed. The user is asked to confirm before anything is removed. Always call list_clips first to get current clip indexes.",
      input_schema: obj({
        clips: {
          type: "array",
          items: obj({
            trackType: TRACK_TYPE,
            trackIndex: { type: "integer", description: "Track index." },
            clipIndex: { type: "integer", description: "Clip index from list_clips." },
          }),
        },
        ripple: { type: "boolean", description: "Close the gap left by removed clips." },
      }),
    },
    {
      name: "get_clip_effects",
      requires: "effects",
      description:
        "Lists the effects (components) on one clip, as shown in Effect Controls: Motion (Position, Scale, Rotation, Anchor Point), Opacity, Volume, and any added effects, with each parameter's current value and keyframes. Keyframe times are sequence seconds. Read this before changing parameters to learn exact names and value formats.",
      input_schema: obj({
        trackType: TRACK_TYPE,
        trackIndex: { type: "integer", description: "Track index." },
        clipIndex: { type: "integer", description: "Clip index from list_clips." },
      }),
    },
    {
      name: "set_effect_params",
      requires: "effects",
      description:
        "Sets effect parameters on one or more clips in a single undo step, either as a fixed value (atSeconds = -1) or as keyframes at sequence times. Use the component and parameter names from get_clip_effects. Values are strings: a number ('50'), 'true'/'false', a point 'x,y' in the same units get_clip_effects shows (Motion Position is usually normalized 0..1 of the frame), or a color '#RRGGBB'. Setting a fixed value on a parameter that has keyframes removes its keyframes.",
      input_schema: obj({
        clips: CLIP_REFS,
        component: { type: "string", description: "Component display name or match name, e.g. 'Motion', 'Opacity', 'Crop'." },
        changes: {
          type: "array",
          items: obj({
            param: { type: "string", description: "Parameter display name, e.g. 'Scale', 'Position', 'Rotation', 'Opacity'." },
            value: { type: "string", description: "New value as text, see the tool description." },
            atSeconds: { type: "number", description: "Sequence time for a keyframe, or -1 for a fixed value." },
          }),
        },
        interpolation: { type: "string", enum: ["linear", "bezier", "hold"], description: "Keyframe interpolation (ignored for fixed values)." },
      }),
    },
    {
      name: "list_available_effects",
      requires: "effects",
      description: "Searches the video effects, audio effects or video transitions installed in Premiere. Returns names to use with add_effect or add_transition.",
      input_schema: obj({
        kind: { type: "string", enum: ["video", "audio", "transition"], description: "Which list to search." },
        search: { type: "string", description: "Case-insensitive part of the name, or empty for all (long)." },
      }),
    },
    {
      name: "add_effect",
      requires: "effects",
      description:
        "Adds an effect to one or more clips in a single undo step (video effects to video clips, audio effects to audio clips). Use a name from list_available_effects. Then set its parameters with set_effect_params.",
      input_schema: obj({
        clips: CLIP_REFS,
        effect: { type: "string", description: "Effect match name or display name, e.g. 'AE.ADBE Crop' or 'Crop'." },
      }),
    },
    {
      name: "remove_effect",
      requires: "effects",
      description: "Removes an added effect from a clip. Built-in components (Motion, Opacity, Volume, Panner) cannot be removed. The user is asked to confirm.",
      input_schema: obj({
        trackType: TRACK_TYPE,
        trackIndex: { type: "integer", description: "Track index." },
        clipIndex: { type: "integer", description: "Clip index from list_clips." },
        componentIndex: { type: "integer", description: "Component index from get_clip_effects." },
      }),
    },
    {
      name: "set_clip_volume",
      requires: "effects",
      description:
        "Sets the Volume > Level of audio clips in dB (0 = unchanged, -6 = quieter, +6 = louder; Premiere allows up to +15 dB), fixed or as keyframes at sequence times for fades and ducking. Experimental: the result is read back and reported.",
      input_schema: obj({
        clips: CLIP_REFS,
        points: {
          type: "array",
          items: obj({
            db: { type: "number", description: "Level in dB." },
            atSeconds: { type: "number", description: "Sequence time for a keyframe, or -1 for a fixed level." },
          }),
        },
      }),
    },
    {
      name: "add_transition",
      requires: "transitions",
      description: "Adds a video transition at the start or end of video clips in a single undo step (between two adjacent clips it becomes a two-sided transition).",
      input_schema: obj({
        clips: CLIP_REFS,
        transition: { type: "string", description: "Transition match name or part of it, e.g. 'Cross Dissolve'. Use list_available_effects with kind 'transition'." },
        position: { type: "string", enum: ["start", "end"], description: "Clip edge to put it on." },
        durationSeconds: { type: "number", description: "Length, e.g. 1." },
      }),
    },
    {
      name: "nest_clips",
      requires: "effects",
      description:
        "Experimental. Replaces everything between startSeconds and endSeconds on all tracks with a nested sequence that holds those clips (like Premiere's Nest). Clips must not cross the range edges; cut them first. The user is asked to confirm.",
      input_schema: obj({
        startSeconds: { type: "number", description: "Range start on the sequence, in seconds." },
        endSeconds: { type: "number", description: "Range end on the sequence, in seconds." },
        name: { type: "string", description: "Name for the nested sequence." },
      }),
    },
    {
      name: "add_title",
      requires: "titles",
      description:
        "Adds a title (text on screen) to the sequence on a video track. If the project has a title template (picked in Settings) or a default template exists, the title is editable text from that template (style, position, size and colors then come from the template). Otherwise the helper draws it as a transparent image the size of the frame; styles: plain (shadowed text), lower_third (name + subtitle bar), boxed, subtitle, center_card (full-frame card). The result says which kind was used. To change an image title, remove its clip and add it again.",
      input_schema: obj({
        text: { type: "string", description: "Main text. Use \\n for a line break." },
        subtitle: { type: "string", description: "Second, smaller line (e.g. job title in a lower third), or empty." },
        style: { type: "string", enum: ["plain", "lower_third", "boxed", "subtitle", "center_card"], description: "Look of the title." },
        position: { type: "string", enum: ["top", "center", "bottom", "lower_left", "lower_right"], description: "Where on the frame." },
        startSeconds: { type: "number", description: "Sequence time where the title starts." },
        durationSeconds: { type: "number", description: "How long it stays, e.g. 4." },
        videoTrackIndex: { type: "integer", description: "Video track (0 = V1), or -1 for a new track above the others." },
        fontSize: { type: "number", description: "Font size in pixels at 1080p, or 0 for the style's default." },
        color: { type: "string", description: "Text color '#RRGGBB', or empty for white." },
        background: { type: "string", description: "Background color '#RRGGBB', or empty for the style's default." },
        fadeSeconds: { type: "number", description: "Fade in and out length, or 0 for none." },
      }),
    },
    {
      name: "move_playhead",
      description: "Moves the playhead of the active sequence to a time in seconds.",
      input_schema: obj({
        timeSeconds: { type: "number", description: "Time in seconds." },
      }),
    },
    {
      name: "razor_at",
      requires: "razor",
      description:
        "Cuts (razor) clips at one or more times, in a single undo step. scope 'all' cuts every video and audio track; 'video' or 'audio' cuts only tracks of that type. Linked clips are cut together.",
      input_schema: obj({
        timesSeconds: { type: "array", items: { type: "number" }, description: "Cut times in seconds." },
        scope: { type: "string", enum: ["all", "video", "audio"], description: "Which tracks to cut." },
      }),
    },
  ];

  /** Tools that change the project and are shown as edits in the chat. */
  const WRITE_TOOLS = [
    "add_markers",
    "delete_markers",
    "import_media",
    "insert_clip",
    "overwrite_clip",
    "remove_clips",
    "razor_at",
    "transcribe_clips",
    "set_effect_params",
    "add_effect",
    "remove_effect",
    "set_clip_volume",
    "add_transition",
    "nest_clips",
    "add_title",
  ];

  /** Tools that only read; the suggestion mode is limited to these. */
  const READ_TOOLS = [
    "get_project_info",
    "get_active_sequence",
    "list_tracks",
    "list_clips",
    "list_markers",
    "list_project_items",
    "look_at_frames",
    "get_transcript",
    "detect_shots",
    "find_silences",
    "contact_sheet",
    "get_clip_effects",
    "list_available_effects",
  ];

  /** Tools that need the user's confirmation before they run. */
  const CONFIRM_TOOLS = ["remove_clips", "delete_markers", "transcribe_clips", "remove_effect", "nest_clips"];

  /**
   * Returns the tool list for the given capabilities, e.g. { razor: false }.
   * With options.readOnly only the read tools are returned.
   * Tools with a `requires` key are only included when that capability is true.
   * The internal `requires` key is removed from the result.
   */
  function getTools(capabilities, options) {
    const caps = capabilities || {};
    const readOnly = !!(options && options.readOnly);
    return TOOLS.filter(function (t) {
      if (readOnly && READ_TOOLS.indexOf(t.name) === -1) return false;
      return !t.requires || caps[t.requires];
    }).map(function (t) {
      return { name: t.name, description: t.description, input_schema: t.input_schema };
    });
  }

  function buildSystemPrompt(capabilities) {
    const caps = capabilities || {};
    const lines = [
      "You are an editing assistant running inside an Adobe Premiere Pro panel. The user writes in plain language; you inspect and change their project with the tools provided.",
      "",
      "How to work:",
      "- Read before you write: use get_active_sequence, list_tracks, list_clips, list_markers or list_project_items to see the current state before editing.",
      "- All times are in seconds on the sequence timeline. Track indexes start at 0 (V1 = video track 0, A1 = audio track 0).",
      "- Clip indexes change after edits; list clips again before a second edit on the same track.",
      "- Each tool call that edits the project is one undo step in Premiere (Ctrl+Z / Cmd+Z).",
      "- If a tool returns an error, explain it briefly and try a different approach or ask the user.",
      "- Keep replies short. Reply in the user's language.",
    ];
    if (caps.frames) {
      lines.push("- You can see the picture with look_at_frames" + (caps.sheet ? " and scan long ranges cheaply with contact_sheet" : "") + ". Use them when the request depends on what is on screen.");
    }
    if (caps.transcript) {
      lines.push("- For anything about speech (what is said, filler words, cutting on sentences), read get_transcript first and cut on word boundaries.");
    }
    if (caps.media) {
      lines.push("- find_silences and detect_shots use ffmpeg on the source media; prefer find_silences for removing pauses.");
    }
    if (caps.effects) {
      lines.push(
        "- Effect Controls: read get_clip_effects, then change Motion (Position, Scale, Rotation, Anchor Point), Opacity or any effect with set_effect_params; keyframes are set with atSeconds. For a crop, add_effect 'Crop' and set Left/Top/Right/Bottom (percent). For audio level use set_clip_volume.",
        "- Not possible through Premiere's API: changing clip speed or duration (Speed/Duration, Time Remapping), Essential Sound, and Audio Gain. Say so, and offer markers so the user can do it by hand (Speed/Duration is Ctrl+R / Cmd+R)."
      );
    }
    if (caps.titles) {
      lines.push("- Titles and lower thirds: add_title. Premiere's API cannot create native text layers; titles come from the user's template when there is one (editable text), otherwise they are images.");
    }
    if (caps.razor) {
      lines.push("- Cutting is available with razor_at.");
    } else {
      lines.push(
        "- This Premiere version has no razor (cut) API. When the user asks for cuts, add markers at the cut points with add_markers (name them 'Cut'), and tell the user they can cut at those markers with Premiere's Add Edit shortcut (Ctrl+K on Windows, Cmd+K on macOS)."
      );
    }
    return lines.join("\n");
  }

  /**
   * Prompt for suggestion mode: the user edited the timeline by hand and wants
   * short, unprompted advice. Only read tools are available in this mode.
   */
  /** Exact reply that means "nothing worth saying"; the panel hides it. */
  const NO_SUGGESTION = "NO_SUGGESTION";

  function buildSuggestionPrompt(changeSummary) {
    return [
      "[Suggestion mode] The user just changed the active sequence by hand. Detected change: " + changeSummary,
      "Check the part that changed with the read tools (and look_at_frames if the picture matters).",
      "Saying nothing is the normal, expected outcome. Most edits are fine and need no comment.",
      "Only point something out if you observed a concrete problem in the timeline data or the frames, for example a gap, a flash frame, a clip that ends mid-word in the transcript, a duplicated clip, a disabled clip, a jump in framing you actually saw. Name the time and track.",
      "Do not give generic advice, matters of taste, or suggestions you are unsure about. Never invent issues to have something to say.",
      "If there is no such problem, or you are not sure, reply with exactly " + NO_SUGGESTION + " and nothing else.",
      "Otherwise give only the problems you found (usually one), one short sentence each. You cannot edit in this mode.",
    ].join("\n");
  }

  /**
   * Tool list for the Messages API. The API allows at most 20 strict tools per
   * request, so strict schema checking is kept for the tools that edit the
   * project; read-only tools are sent without it.
   */
  const MAX_STRICT = 20;
  function getApiTools(capabilities, options) {
    let strictLeft = MAX_STRICT;
    return getTools(capabilities, options).map(function (tool) {
      const strict = WRITE_TOOLS.indexOf(tool.name) !== -1 && strictLeft > 0;
      if (strict) strictLeft--;
      return strict ? Object.assign({}, tool, { strict: true }) : tool;
    });
  }

  const api = {
    TOOLS: TOOLS,
    getApiTools: getApiTools,
    MAX_STRICT: MAX_STRICT,
    WRITE_TOOLS: WRITE_TOOLS,
    READ_TOOLS: READ_TOOLS,
    CONFIRM_TOOLS: CONFIRM_TOOLS,
    MARKER_COLORS: MARKER_COLORS,
    getTools: getTools,
    buildSystemPrompt: buildSystemPrompt,
    buildSuggestionPrompt: buildSuggestionPrompt,
    NO_SUGGESTION: NO_SUGGESTION,
  };

  if (typeof module === "object" && module && module.exports) {
    module.exports = api;
  }
  root.PCP_TOOLS = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
