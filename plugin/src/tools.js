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
  const WRITE_TOOLS = ["add_markers", "delete_markers", "import_media", "insert_clip", "overwrite_clip", "remove_clips", "razor_at"];

  /** Tools that only read; the suggestion mode is limited to these. */
  const READ_TOOLS = ["get_project_info", "get_active_sequence", "list_tracks", "list_clips", "list_markers", "list_project_items", "look_at_frames"];

  /** Tools that need the user's confirmation before they run. */
  const CONFIRM_TOOLS = ["remove_clips", "delete_markers"];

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
      lines.push("- You can see the picture with look_at_frames. Use it when the request depends on what is on screen.");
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

  const api = {
    TOOLS: TOOLS,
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
