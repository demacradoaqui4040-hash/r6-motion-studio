import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  applyPoseToStoredClip,
  batchUpdateStoredClip,
  deleteStoredClip,
  duplicateStoredClip,
  editClipKeyframes,
  editClipMeta,
  exportStoredClip,
  getOrCreateClip,
  inspectStoredClip,
  listClips,
  mirrorStoredClip,
  pinClipFeet,
  readClip,
  renameStoredClip,
  type KeyframeEditOp,
  type PinFeetRequest,
} from "../server/clipOps.js";
import { captureMultiAngleStrip } from "../server/snapshot.js";
import { R6_MCP_COMPACT_INSTRUCTIONS, getR6PlaybookText } from "../shared/r6Playbook.js";
import { analyzeClipTelemetry, formatTelemetryForAI } from "../shared/telemetry.js";
import type {
  AnimeFxCue,
  CombatMarker,
  JointName,
  Keyframe,
  StyleHelperRequest,
  Vec3,
} from "../shared/types.js";

const DAEMON_URL = process.env.ANIM_STUDIO_DAEMON_URL ?? "http://127.0.0.1:4177";

/** Fast path: forwards to live daemon (<10ms WS push to Studio UI) if online, null if offline. */
async function tryDaemon<T>(method: string, route: string, body?: unknown): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 350);
  try {
    const resp = await fetch(`${DAEMON_URL}${route}`, {
      method,
      headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    if (!resp.ok) {
      const errText = await resp.text();
      throw new Error(`Daemon HTTP ${resp.status}: ${errText}`);
    }
    return (await resp.json()) as T;
  } catch (err) {
    if (
      err instanceof Error &&
      (err.name === "AbortError" || err.message.includes("fetch failed") || err.message.includes("ECONNREFUSED"))
    ) {
      return null;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

const JointEnum = z.enum([
  "HumanoidRootPart",
  "Torso",
  "Head",
  "Left Arm",
  "Right Arm",
  "Left Leg",
  "Right Leg",
]);

const Vec3Schema = z.tuple([z.number(), z.number(), z.number()]);

const EasingStyleEnum = z.enum([
  "Linear",
  "Constant",
  "Sine",
  "Quad",
  "Cubic",
  "Quart",
  "Back",
  "Elastic",
  "Bounce",
  "Spline",
]);
const EasingDirEnum = z.enum(["In", "Out", "InOut"]);

const MarkerSchema = z.object({
  frame: z.number().int().min(0),
  label: z.string(),
  kind: z.enum(["windup", "active", "recovery", "footstep", "hit", "custom"]).optional().default("custom"),
});

const AnimeFxCueSchema = z.object({
  kind: z.enum(["impact_flash", "shockwave", "smear_arc", "camera_punch"]),
  frame: z.number().int().min(0),
  durationFrames: z.number().int().min(1).max(60),
  label: z.string().optional(),
  primaryColor: z.string().optional(),
  secondaryColor: z.string().optional(),
  flashMode: z.enum(["bw_invert", "crimson", "custom"]).optional(),
  speedLines: z.boolean().optional(),
  joint: JointEnum.optional(),
  offset: Vec3Schema.optional(),
  rotDeg: Vec3Schema.optional(),
  radius: z.number().min(0.1).max(20).optional(),
  arcDeg: z.number().min(15).max(360).optional(),
  thickness: z.number().min(0.02).max(2).optional(),
  intensity: z.number().min(0).max(3).optional(),
  fovDelta: z.number().min(-25).max(35).optional(),
  shake: z.number().min(0).max(2).optional(),
  rollDeg: z.number().min(-25).max(25).optional(),
});

const KeyframeSchema = z.object({
  frame: z.number().int().min(0),
  pos: Vec3Schema.optional(),
  rotDeg: Vec3Schema,
  easing: EasingStyleEnum.default("Sine"),
  direction: EasingDirEnum.default("Out"),
});

const server = new McpServer(
  {
    name: "r6-anim-studio",
    version: "1.2.0",
  },
  {
    instructions: R6_MCP_COMPACT_INSTRUCTIONS,
  }
);

server.resource(
  "r6-playbook",
  "r6://playbook",
  {
    description: "Complete Pro R6 / Moon Animator techniques playbook (fake knees, elbow folds, timing, overlapping action, MCP workflow)",
    mimeType: "text/markdown",
  },
  async (uri) => ({
    contents: [
      {
        uri: uri.href,
        mimeType: "text/markdown",
        text: getR6PlaybookText("all"),
      },
    ],
  })
);

server.tool(
  "anim_playbook",
  "Retrieve the Pro R6 / Moon Animator creative principles & anime FX playbook (fake knee/elbow clip-inside-torso, contrapposto S-curves, 40/10/45 asymmetric combat timing, Sakurai hitstop, overshoot, moving holds, stepped 'on 2s', creative freedom rules, and anime impact_flash / shockwave / smear_arc / camera_punch FX cues)",
  {
    topic: z
      .enum(["all", "fake_joints", "timing", "overlapping", "combat_recipes", "locomotion_and_juice", "anime_fx", "mcp_rules"])
      .optional()
      .default("all"),
  },
  async ({ topic }) => ({
    content: [{ type: "text", text: getR6PlaybookText(topic) }],
  })
);

server.tool("anim_list_clips", "List all saved R6 .moonanim.json clips with duration and FPS", {}, async () => {
  const live = await tryDaemon<{ clips: ReturnType<typeof listClips> }>("GET", "/api/clips");
  const clips = live ? live.clips : listClips();
  return { content: [{ type: "text", text: JSON.stringify({ liveSync: Boolean(live), clips }, null, 2) }] };
});

server.tool(
  "anim_get_clip",
  "Read a clip JSON and optionally include full spatial & smoothness telemetry text",
  {
    name: z.string(),
    includeTelemetry: z.boolean().optional().default(true),
  },
  async ({ name, includeTelemetry }) => {
    const live = await tryDaemon<{ clip: unknown; text?: string }>(
      "GET",
      `/api/clips/${encodeURIComponent(name)}?telemetry=${includeTelemetry ? 1 : 0}`
    );
    if (live) {
      return {
        content: [{ type: "text", text: `${live.text ?? ""}\n\nCLIP_JSON:\n${JSON.stringify(live.clip)}` }],
      };
    }
    const clip = readClip(name);
    if (!clip) {
      return { content: [{ type: "text", text: `Clip "${name}" not found.` }], isError: true };
    }
    const text = includeTelemetry ? formatTelemetryForAI(analyzeClipTelemetry(clip, 1), 20) : "";
    return {
      content: [{ type: "text", text: `${text}\n\nCLIP_JSON:\n${JSON.stringify(clip)}` }],
    };
  }
);

server.tool(
  "anim_new_clip",
  "Create or open an R6 animation clip (body translations should target Torso/RootJoint, keeping HumanoidRootPart at origin)",
  {
    name: z.string(),
    fps: z.number().int().min(1).max(240).optional().default(60),
    durationFrames: z.number().int().min(1).max(6000).optional().default(30),
    loop: z.boolean().optional().default(false),
  },
  async ({ name, fps, durationFrames, loop }) => {
    const live = await tryDaemon<{ clip: unknown }>(
      "POST",
      `/api/clips/${encodeURIComponent(name)}/new`,
      { fps, durationFrames, loop }
    );
    const clip = live ? live.clip : getOrCreateClip(name, { fps, durationFrames, loop });
    return {
      content: [{ type: "text", text: JSON.stringify({ liveSync: Boolean(live), clip }) }],
    };
  }
);

server.tool(
  "anim_duplicate_clip",
  "Duplicate an existing R6 clip cleanly under a new name (great for iterating variations or counter-moves)",
  {
    clip: z.string(),
    saveAs: z.string(),
  },
  async ({ clip, saveAs }) => {
    const live = await tryDaemon<{ summaryText: string }>(
      "POST",
      `/api/clips/${encodeURIComponent(clip)}/duplicate`,
      { saveAs }
    );
    const res = live ?? duplicateStoredClip(clip, saveAs);
    return { content: [{ type: "text", text: `[liveSync=${Boolean(live)}]\n${res.summaryText}` }] };
  }
);

server.tool(
  "anim_rename_clip",
  "Rename an existing R6 clip file cleanly",
  {
    clip: z.string(),
    newName: z.string(),
  },
  async ({ clip, newName }) => {
    const live = await tryDaemon<{ summaryText: string }>(
      "POST",
      `/api/clips/${encodeURIComponent(clip)}/rename`,
      { newName }
    );
    const res = live ?? renameStoredClip(clip, newName);
    return { content: [{ type: "text", text: `[liveSync=${Boolean(live)}]\n${res.summaryText}` }] };
  }
);

server.tool(
  "anim_delete_clip",
  "Delete a saved R6 clip from clips/",
  {
    clip: z.string(),
  },
  async ({ clip }) => {
    const live = await tryDaemon<{ deleted: boolean; name: string }>(
      "DELETE",
      `/api/clips/${encodeURIComponent(clip)}`
    );
    const res = live ?? deleteStoredClip(clip);
    return { content: [{ type: "text", text: JSON.stringify({ liveSync: Boolean(live), ...res }) }] };
  }
);

server.tool(
  "anim_edit_clip_meta",
  "Update clip FPS, durationFrames, loop flag, combat timing markers, or anime FX cues (impact_flash, shockwave, smear_arc, camera_punch)",
  {
    clip: z.string(),
    fps: z.number().int().min(1).max(240).optional(),
    durationFrames: z.number().int().min(1).max(6000).optional(),
    loop: z.boolean().optional(),
    markers: z.array(MarkerSchema).optional(),
    addMarkers: z.array(MarkerSchema).optional(),
    removeMarkerFrames: z.array(z.number().int().min(0)).optional(),
    fx: z.array(AnimeFxCueSchema).optional(),
    addFx: z.array(AnimeFxCueSchema).optional(),
    removeFxFrames: z.array(z.number().int().min(0)).optional(),
  },
  async ({ clip, ...patch }) => {
    const live = await tryDaemon<{ summaryText: string }>(
      "POST",
      `/api/clips/${encodeURIComponent(clip)}/meta`,
      patch
    );
    const res = live ?? editClipMeta(clip, patch);
    return { content: [{ type: "text", text: `[liveSync=${Boolean(live)}]\n${res.summaryText}` }] };
  }
);

server.tool(
  "anim_set_pose",
  "Set a keyframe pose at frame F using FK angles/offsets + analytical IK + stylized R6 fake-joint helpers (leftKneeTuck/rightKneeTuck, leftElbowFold/rightElbowFold, torsoSquash, shoulderClearance) + foot pinning/ground plant, and immediately return kinematic telemetry & live Studio update",
  {
    clip: z.string(),
    frame: z.number().int().min(0),
    easing: EasingStyleEnum.optional().default("Sine"),
    direction: EasingDirEnum.optional().default("Out"),
    fk: z
      .record(
        JointEnum,
        z.object({
          pos: Vec3Schema.optional(),
          rotDeg: Vec3Schema.optional(),
        })
      )
      .optional(),
    style: z
      .object({
        leftKneeTuck: z.number().min(0).max(1).optional(),
        rightKneeTuck: z.number().min(0).max(1).optional(),
        leftKneeBendDeg: z.number().min(-45).max(65).optional(),
        rightKneeBendDeg: z.number().min(-45).max(65).optional(),
        leftElbowFold: z.number().min(-1).max(1).optional(),
        rightElbowFold: z.number().min(-1).max(1).optional(),
        torsoSquash: z.number().min(0).max(1).optional(),
        contraTwist: z.number().min(-1).max(1).optional(),
        torsoBend: z.number().min(-1).max(1).optional(),
        waistPivot: z.boolean().optional(),
        shoulderClearance: z.boolean().optional(),
      })
      .optional(),
    ik: z
      .object({
        leftHandTarget: Vec3Schema.optional(),
        rightHandTarget: Vec3Schema.optional(),
        leftFootTarget: Vec3Schema.optional(),
        rightFootTarget: Vec3Schema.optional(),
        leftArmPole: Vec3Schema.optional(),
        rightArmPole: Vec3Schema.optional(),
        leftLegPole: Vec3Schema.optional(),
        rightLegPole: Vec3Schema.optional(),
        torsoFollow: z.number().min(0).max(1).optional(),
        lookAt: Vec3Schema.optional(),
        plantFeet: z.enum(["none", "lowest", "left", "right", "both"]).optional(),
        pinFeet: z.enum(["none", "left", "right", "both"]).optional(),
        leftFootPinPos: Vec3Schema.optional(),
        rightFootPinPos: Vec3Schema.optional(),
        plantTarget: z.enum(["Torso", "HumanoidRootPart"]).optional().default("Torso"),
        floorY: z.number().optional(),
        preserveTorsoDrop: z.boolean().optional(),
        leftKneeBendDeg: z.number().min(-45).max(65).optional(),
        rightKneeBendDeg: z.number().min(-45).max(65).optional(),
      })
      .optional(),
    focusInStudio: z.boolean().optional().default(true),
  },
  async ({ clip, frame, easing, direction, fk, style, ik, focusInStudio }) => {
    const payload = { frame, easing, direction, fk, style: style as StyleHelperRequest | undefined, ik, focusInStudio };
    const live = await tryDaemon<{
      frameTelemetry: unknown;
      warnings: string[];
      summaryText: string;
    }>("POST", `/api/clips/${encodeURIComponent(clip)}/pose`, payload);
    const res = live ?? applyPoseToStoredClip(clip, payload);
    return {
      content: [
        {
          type: "text",
          text: `[liveSync=${Boolean(live)}] Frame ${frame} applied.\nWARNINGS: ${res.warnings.join(" | ") || "NONE"}\nFRAME_TELEMETRY: ${JSON.stringify(res.frameTelemetry)}\n\n${res.summaryText}`,
        },
      ],
    };
  }
);

server.tool(
  "anim_batch_keyframes",
  "Atomically write/merge multiple bone tracks, combat markers, and anime FX cues (impact_flash, shockwave, smear_arc, camera_punch) in one fast call (supports Constant hitstop, Spline continuous curves, and automatic floor clamping/planting), pushing live to Studio UI and returning full spatial & smoothness telemetry",
  {
    clip: z.string(),
    durationFrames: z.number().int().min(1).optional(),
    fps: z.number().int().min(1).optional(),
    loop: z.boolean().optional(),
    replaceTracks: z.boolean().optional().default(false),
    groundMode: z.enum(["none", "clamp", "plant"]).optional().default("none"),
    floorY: z.number().optional().default(0),
    focusFrame: z.number().int().min(0).optional(),
    tracks: z.record(JointEnum, z.array(KeyframeSchema)).optional(),
    markers: z.array(MarkerSchema).optional(),
    fx: z.array(AnimeFxCueSchema).optional(),
  },
  async ({ clip, durationFrames, fps, loop, replaceTracks, groundMode, floorY, focusFrame, tracks, markers, fx }) => {
    const payload = {
      durationFrames,
      fps,
      loop,
      replaceTracks,
      groundMode,
      floorY,
      focusFrame,
      tracks: tracks as Partial<Record<JointName, Keyframe[]>> | undefined,
      markers: markers as CombatMarker[] | undefined,
      fx: fx as AnimeFxCue[] | undefined,
    };
    const live = await tryDaemon<{ summaryText: string }>(
      "POST",
      `/api/clips/${encodeURIComponent(clip)}/batch`,
      payload
    );
    const res = live ?? batchUpdateStoredClip(clip, payload);
    return {
      content: [{ type: "text", text: `[liveSync=${Boolean(live)}]\n${res.summaryText}` }],
    };
  }
);

server.tool(
  "anim_edit_keyframes",
  "Granular keyframe, polish & retiming operations: delete keys, shift frame ranges, stagger bone tracks (overlapping drag), insert_hitstop (Sakurai freeze + micro-drift/jolt), insert_overshoot (2-key rebound), moving_hold (breath/weight_shift/tremble living stillness), stepped_bake ('on 2s/3s' Constant anime crunch), subdivide_keys (Moon 'M'-key midpoint split), scale timing, copy poses (with optional clearMarginFrames cleanup), batch update easings, clamp floor penetration, or normalize HumanoidRootPart onto Torso RootJoint",
  {
    clip: z.string(),
    action: z.enum([
      "delete",
      "move",
      "stagger",
      "insert_hitstop",
      "insert_overshoot",
      "moving_hold",
      "stepped_bake",
      "subdivide_keys",
      "scale_timing",
      "copy_pose",
      "copy_from_clip",
      "set_easing",
      "ground_clamp",
      "normalize_root_joint",
    ]),
    joints: z.array(JointEnum).optional(),
    frame: z.number().int().min(0).optional(),
    frames: z.array(z.number().int().min(0)).optional(),
    startFrame: z.number().int().min(0).optional(),
    endFrame: z.number().int().min(0).optional(),
    deltaFrames: z.number().int().optional(),
    offsets: z.record(JointEnum, z.number().int()).optional(),
    holdFrames: z.number().int().min(1).max(15).optional(),
    shiftTail: z.boolean().optional(),
    driftForward: z.number().min(-0.5).max(0.5).optional(),
    joltDeg: z.number().min(0).max(15).optional(),
    markerLabel: z.string().optional(),
    overshootFrames: z.number().int().min(1).max(8).optional(),
    settleFrames: z.number().int().min(1).max(12).optional(),
    overshootRatio: z.number().min(0.05).max(0.8).optional(),
    mode: z.enum(["breath", "weight_shift", "tremble"]).optional(),
    amplitude: z.number().min(0.1).max(3).optional(),
    stepFrames: z.number().int().min(1).max(12).optional(),
    cycles: z.number().min(0.5).max(8).optional(),
    subdivisions: z.number().int().min(1).max(4).optional(),
    scale: z.number().min(0.1).max(10).optional(),
    sourceClip: z.string().optional(),
    fromFrame: z.number().int().min(0).optional(),
    toFrames: z.array(z.number().int().min(0)).optional(),
    clearMarginFrames: z.number().int().min(0).max(30).optional(),
    floorY: z.number().optional(),
    easing: EasingStyleEnum.optional(),
    direction: EasingDirEnum.optional(),
  },
  async ({ clip, ...rest }) => {
    const op = rest as unknown as KeyframeEditOp;
    const live = await tryDaemon<{ summaryText: string }>(
      "POST",
      `/api/clips/${encodeURIComponent(clip)}/keyframes`,
      op
    );
    const res = live ?? editClipKeyframes(clip, op);
    return { content: [{ type: "text", text: `[liveSync=${Boolean(live)}]\n${res.summaryText}` }] };
  }
);

server.tool(
  "anim_pin_feet",
  "Lock stance foot/feet onto fixed ground XZ coordinates across a frame range by counter-rotating Hips & settling Torso Y (or preserving torso crouch drop via forward knee bend when preserveTorsoDrop=true)",
  {
    clip: z.string(),
    startFrame: z.number().int().min(0),
    endFrame: z.number().int().min(0),
    mode: z.enum(["left", "right", "both"]),
    anchorFrame: z.number().int().min(0).optional(),
    leftFootPos: Vec3Schema.optional(),
    rightFootPos: Vec3Schema.optional(),
    floorY: z.number().optional().default(0),
    step: z.number().int().min(1).max(10).optional().default(2),
    plantTarget: z.enum(["Torso", "HumanoidRootPart"]).optional().default("Torso"),
    preserveTorsoDrop: z.boolean().optional().default(false),
    leftKneeBendDeg: z.number().min(-45).max(65).optional(),
    rightKneeBendDeg: z.number().min(-45).max(65).optional(),
  },
  async ({ clip, ...params }) => {
    const req: PinFeetRequest = {
      startFrame: params.startFrame,
      endFrame: params.endFrame,
      mode: params.mode,
      anchorFrame: params.anchorFrame,
      leftFootPos: params.leftFootPos as Vec3 | undefined,
      rightFootPos: params.rightFootPos as Vec3 | undefined,
      floorY: params.floorY,
      step: params.step,
      plantTarget: params.plantTarget,
      preserveTorsoDrop: params.preserveTorsoDrop,
      leftKneeBendDeg: params.leftKneeBendDeg,
      rightKneeBendDeg: params.rightKneeBendDeg,
    };
    const live = await tryDaemon<{ summaryText: string }>(
      "POST",
      `/api/clips/${encodeURIComponent(clip)}/pin-feet`,
      req
    );
    const res = live ?? pinClipFeet(clip, req);
    return { content: [{ type: "text", text: `[liveSync=${Boolean(live)}]\n${res.summaryText}` }] };
  }
);

server.tool(
  "anim_inspect_telemetry",
  "Analyze an R6 clip purely in text: limb positions, floor clipping, XZ foot skate, CoM balance, OBB self-collisions, jerk smoothness, and peak velocities",
  {
    clip: z.string(),
    sampleStep: z.number().int().min(1).max(30).optional().default(1),
  },
  async ({ clip, sampleStep }) => {
    const live = await tryDaemon<{ text: string }>(
      "GET",
      `/api/clips/${encodeURIComponent(clip)}/telemetry?step=${sampleStep}`
    );
    const res = live ?? inspectStoredClip(clip, sampleStep);
    return { content: [{ type: "text", text: res.text }] };
  }
);

server.tool(
  "anim_focus_frame",
  "Move the open Studio 3D viewport playhead immediately to a frame and optionally select a bone or toggle playback",
  {
    clip: z.string().optional(),
    frame: z.number().int().min(0),
    joint: JointEnum.optional(),
    play: z.boolean().optional(),
  },
  async ({ clip, frame, joint, play }) => {
    const live = await tryDaemon<{ ok: boolean; focus: unknown }>("POST", "/api/focus", {
      clip,
      frame,
      joint,
      play,
    });
    return {
      content: [
        {
          type: "text",
          text: live
            ? `Focused Studio live at frame ${frame}${joint ? ` (${joint})` : ""}`
            : `Studio UI daemon not running on ${DAEMON_URL}; no live window to scrub.`,
        },
      ],
    };
  }
);

server.tool(
  "anim_mirror_clip",
  "Mirror an R6 clip cleanly Left <-> Right",
  {
    clip: z.string(),
    saveAs: z.string().optional(),
  },
  async ({ clip, saveAs }) => {
    const live = await tryDaemon<{ summaryText: string }>(
      "POST",
      `/api/clips/${encodeURIComponent(clip)}/mirror`,
      { saveAs }
    );
    const res = live ?? mirrorStoredClip(clip, saveAs);
    return { content: [{ type: "text", text: res.summaryText }] };
  }
);

server.tool(
  "anim_export",
  "Export clip to game-ready self-contained .luau module (with Sample & ApplyToR6 helpers), compressed .rbxanim, or faithful Roblox Studio .rbxmx KeyframeSequence (with baked curves & KeyframeMarkers)",
  {
    clip: z.string(),
    format: z.enum(["luau", "rbxanim", "rbxmx"]),
    outPath: z.string().optional(),
  },
  async ({ clip, format, outPath }) => {
    const live = await tryDaemon<{ outPath: string; bytes: number; preview: string }>(
      "POST",
      `/api/clips/${encodeURIComponent(clip)}/export`,
      { format, outPath }
    );
    const res = live ?? exportStoredClip(clip, format, outPath);
    return {
      content: [
        {
          type: "text",
          text: `Exported ${format} -> ${res.outPath} (${res.bytes} bytes)\n\n${res.preview}`,
        },
      ],
    };
  }
);

server.tool(
  "anim_capture_strip",
  "Visual silhouette & anime FX check: capture a 4-angle PNG contact sheet (3/4, Front, Side, Top) for requested key frames via headless Chrome/Edge, rendering live impact_flash silhouettes, speedlines, shockwaves, smear_arcs, and camera_punch",
  {
    clip: z.string(),
    frames: z.array(z.number().int().min(0)).min(1).max(6),
    outPath: z.string().optional(),
  },
  async ({ clip, frames, outPath }) => {
    const live = await tryDaemon<{ path: string; bytes: number }>(
      "POST",
      `/api/clips/${encodeURIComponent(clip)}/snapshot`,
      { frames, outPath }
    );
    const res = live ?? (await captureMultiAngleStrip({ clipName: clip, frames, outPath }));
    return {
      content: [{ type: "text", text: `Captured 4-angle contact strip PNG -> ${res.path} (${res.bytes} bytes)` }],
    };
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("MCP server fatal error:", err);
  process.exit(1);
});
