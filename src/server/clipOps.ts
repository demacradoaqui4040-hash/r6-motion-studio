import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { buildRbxanimJson, exportClipToLuau, exportClipToRbxmx, upsertClipPose } from "../shared/exporters.js";
import {
  cloneChannelTangents,
  cloneKeyframe,
  pruneLostBezierSegmentTangents,
  resolveKeyframeTangentRetention,
  retainChannelTangentsForKeyframe,
  sanitizeAlignedMissingSide,
} from "../shared/keyframeOps.js";
import {
  applyIkPoseRequest,
  evaluateClipPose,
  evaluateFK,
  mirrorClipLR,
  solvePinFeet,
  subdivideTrackBezierAtFrame,
  usesBezierSegment,
} from "../shared/kinematics.js";
import { R6_HIERARCHY_ORDER } from "../shared/rigSchema.js";
import { analyzeClipTelemetry, analyzePoseTelemetry, formatTelemetryForAI } from "../shared/telemetry.js";
import type {
  AnimeFxCue,
  CombatMarker,
  EasingDirection,
  EasingStyle,
  IkPoseRequest,
  JointName,
  Keyframe,
  PoseValues,
  RigClip,
  Vec3,
} from "../shared/types.js";
import {
  STUDIO_ROOT,
  deleteClip,
  importRbxanimBuffer,
  importRbxmxBuffer,
  listClips,
  readClip,
  renameClip,
  sanitizeClipName,
  writeClip,
} from "./clipStore.js";

function summarizeClipResult(saved: RigClip, maxRows = 16) {
  const telemetry = analyzeClipTelemetry(saved, 1);
  return {
    clip: saved,
    telemetry,
    warnings: telemetry.warnings,
    summaryText: formatTelemetryForAI(telemetry, maxRows),
  };
}

export function getOrCreateClip(
  name: string,
  defaults?: { fps?: number; durationFrames?: number; loop?: boolean; folder?: string }
): RigClip {
  const existing = readClip(name);
  if (existing) return existing;
  return writeClip({
    version: 1,
    name: sanitizeClipName(name),
    ...(defaults?.folder ? { folder: defaults.folder } : {}),
    rig: "R6",
    fps: defaults?.fps ?? 60,
    durationFrames: defaults?.durationFrames ?? 30,
    loop: defaults?.loop ?? false,
    tracks: {},
    markers: [],
  });
}

export function deleteStoredClip(name: string): { deleted: boolean; name: string } {
  const clean = sanitizeClipName(name);
  const ok = deleteClip(clean);
  if (!ok) throw new Error(`Clip not found: ${name}`);
  return { deleted: true, name: clean };
}

export function duplicateStoredClip(name: string, saveAs: string) {
  const src = readClip(name);
  if (!src) throw new Error(`Clip not found: ${name}`);
  const cloned: RigClip = JSON.parse(JSON.stringify(src)) as RigClip;
  cloned.name = sanitizeClipName(saveAs);
  const saved = writeClip(cloned);
  return summarizeClipResult(saved, 12);
}

export function renameStoredClip(name: string, newName: string) {
  const saved = renameClip(name, newName);
  return summarizeClipResult(saved, 12);
}

export interface ClipMetaPatch {
  fps?: number;
  durationFrames?: number;
  loop?: boolean;
  markers?: CombatMarker[];
  addMarkers?: CombatMarker[];
  removeMarkerFrames?: number[];
  fx?: AnimeFxCue[];
  addFx?: AnimeFxCue[];
  removeFxFrames?: number[];
}

export function editClipMeta(name: string, patch: ClipMetaPatch) {
  const existing = readClip(name);
  if (!existing) throw new Error(`Clip not found: ${name}`);
  let nextMarkers = patch.markers ? [...patch.markers] : [...(existing.markers ?? [])];
  if (patch.removeMarkerFrames && patch.removeMarkerFrames.length > 0) {
    const rm = new Set(patch.removeMarkerFrames);
    nextMarkers = nextMarkers.filter((m) => !rm.has(m.frame));
  }
  if (patch.addMarkers && patch.addMarkers.length > 0) {
    for (const m of patch.addMarkers) {
      nextMarkers = nextMarkers.filter((x) => !(x.frame === m.frame && x.label === m.label));
      nextMarkers.push(m);
    }
  }
  nextMarkers.sort((a, b) => a.frame - b.frame);

  let nextFx: AnimeFxCue[] | undefined = existing.fx ? [...existing.fx] : undefined;
  if (patch.fx !== undefined) {
    nextFx = [...patch.fx];
  }
  if (patch.removeFxFrames && patch.removeFxFrames.length > 0) {
    const drop = new Set(patch.removeFxFrames);
    nextFx = (nextFx ?? []).filter((cue) => !drop.has(cue.frame));
  }
  if (patch.addFx && patch.addFx.length > 0) {
    nextFx = [...(nextFx ?? []), ...patch.addFx].sort((a, b) => a.frame - b.frame);
  }

  const saved = writeClip({
    ...existing,
    fps: patch.fps ?? existing.fps,
    durationFrames: patch.durationFrames ?? existing.durationFrames,
    loop: patch.loop ?? existing.loop,
    markers: nextMarkers,
    ...(nextFx !== undefined ? { fx: nextFx } : {}),
  });
  return summarizeClipResult(saved, 14);
}

export type KeyframeEditOp =
  | { action: "delete"; joints?: JointName[]; frames?: number[]; startFrame?: number; endFrame?: number }
  | { action: "move"; joints?: JointName[]; startFrame: number; endFrame: number; deltaFrames: number }
  | { action: "scale_timing"; joints?: JointName[]; startFrame: number; endFrame: number; scale: number }
  | {
      action: "copy_pose";
      fromFrame: number;
      toFrames: number[];
      joints?: JointName[];
      easing?: EasingStyle;
      direction?: EasingDirection;
      clearMarginFrames?: number;
    }
  | {
      action: "set_easing";
      joints?: JointName[];
      startFrame: number;
      endFrame: number;
      easing: EasingStyle;
      direction?: EasingDirection;
    }
  | { action: "normalize_root_joint" }
  | { action: "ground_clamp"; floorY?: number }
  | {
      action: "copy_from_clip";
      sourceClip: string;
      fromFrame: number;
      toFrames: number[];
      joints?: JointName[];
      easing?: EasingStyle;
      direction?: EasingDirection;
      clearMarginFrames?: number;
    }
  | {
      action: "stagger";
      offsets: Partial<Record<JointName, number>>;
      joints?: JointName[];
      startFrame?: number;
      endFrame?: number;
    }
  | {
      action: "insert_hitstop";
      frame: number;
      holdFrames?: number;
      shiftTail?: boolean;
      driftForward?: number;
      joltDeg?: number;
      joints?: JointName[];
      markerLabel?: string;
    }
  | {
      action: "insert_overshoot";
      frame: number;
      overshootFrames?: number;
      settleFrames?: number;
      overshootRatio?: number;
      shiftTail?: boolean;
      joints?: JointName[];
    }
  | {
      action: "moving_hold";
      startFrame: number;
      endFrame: number;
      mode?: "breath" | "weight_shift" | "tremble";
      amplitude?: number;
      stepFrames?: number;
      cycles?: number;
      joints?: JointName[];
    }
  | {
      action: "stepped_bake";
      startFrame: number;
      endFrame: number;
      stepFrames?: number;
      joints?: JointName[];
    }
  | {
      action: "subdivide_keys";
      startFrame: number;
      endFrame: number;
      subdivisions?: number;
      easing?: EasingStyle;
      direction?: EasingDirection;
      joints?: JointName[];
    };

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function wrapDegDelta(d: number): number {
  let x = ((d + 180) % 360 + 360) % 360 - 180;
  return x < -180 ? x + 360 : x;
}

function makeKeyframe(
  frame: number,
  val: { pos: Vec3; rotDeg: Vec3 },
  easing: EasingStyle,
  direction: EasingDirection
): Keyframe {
  const cleanPos: Vec3 = [round3(val.pos[0]), round3(val.pos[1]), round3(val.pos[2])];
  const hasPos = Math.abs(cleanPos[0]) > 1e-4 || Math.abs(cleanPos[1]) > 1e-4 || Math.abs(cleanPos[2]) > 1e-4;
  return {
    frame: Math.max(0, Math.round(frame)),
    ...(hasPos ? { pos: cleanPos } : {}),
    rotDeg: [round2(val.rotDeg[0]), round2(val.rotDeg[1]), round2(val.rotDeg[2])],
    easing,
    direction,
  };
}

interface TangentRetentionContext {
  track: Keyframe[];
  loop: boolean;
  durationFrames: number;
}

function preserveKeyframeMetadata(
  existing: Keyframe | undefined,
  incoming: Keyframe,
  context?: TangentRetentionContext
): Keyframe {
  const pathMode = incoming.pathMode ?? existing?.pathMode;
  const arcDirection = incoming.arcDirection ?? existing?.arcDirection;
  const arcAmount = typeof incoming.arcAmount === "number" ? incoming.arcAmount : existing?.arcAmount;

  const resolveTangents = (
    incomingTan: Keyframe["rotTangents"],
    existingTan: Keyframe["rotTangents"]
  ) => {
    if (incomingTan) return cloneChannelTangents(incomingTan);
    if (!existingTan) return undefined;
    if (incoming.easing === "Bezier") {
      if (existing && existing.easing !== "Bezier") {
        return sanitizeAlignedMissingSide(existingTan, "in");
      }
      return cloneChannelTangents(existingTan);
    }
    if (incoming.easing === existing?.easing) {
      return cloneChannelTangents(existingTan);
    }
    if (context) {
      const retention = resolveKeyframeTangentRetention(
        context.track,
        incoming.frame,
        incoming.easing,
        context.loop,
        context.durationFrames
      );
      return retainChannelTangentsForKeyframe(existingTan, retention);
    }
    return cloneChannelTangents(existingTan);
  };

  const rotTangents = resolveTangents(incoming.rotTangents, existing?.rotTangents);
  const posTangents = resolveTangents(incoming.posTangents, existing?.posTangents);
  const { rotTangents: _inRot, posTangents: _inPos, ...incomingBase } = incoming;
  return {
    ...incomingBase,
    ...(pathMode ? { pathMode } : {}),
    ...(arcDirection ? { arcDirection } : {}),
    ...(typeof arcAmount === "number" ? { arcAmount } : {}),
    ...(rotTangents ? { rotTangents } : {}),
    ...(posTangents ? { posTangents } : {}),
  };
}

function upsertTrackKey(
  list: Keyframe[] | undefined,
  kf: Keyframe,
  loop = false,
  durationFrames = 0
): Keyframe[] {
  const next = [...(list ?? [])];
  const idx = next.findIndex((k) => k.frame === kf.frame);
  const context: TangentRetentionContext = {
    track: next,
    loop,
    durationFrames: Math.max(durationFrames, kf.frame),
  };
  if (idx >= 0) next[idx] = preserveKeyframeMetadata(next[idx], kf, context);
  else next.push(preserveKeyframeMetadata(undefined, kf, context));
  next.sort((a, b) => a.frame - b.frame);
  return next;
}

function activeClipJoints(clip: RigClip, requested?: JointName[], includeHrp = false): JointName[] {
  if (requested && requested.length > 0) return requested;
  const active = R6_HIERARCHY_ORDER.filter(
    (j) => (includeHrp || j !== "HumanoidRootPart") && (clip.tracks[j]?.length ?? 0) > 0
  );
  return active.length > 0 ? active : ["Torso", "Head", "Left Arm", "Right Arm", "Left Leg", "Right Leg"];
}

function shiftFxAfter(
  fx: AnimeFxCue[] | undefined,
  afterFrame: number,
  deltaFrames: number
): AnimeFxCue[] | undefined {
  if (!fx) return undefined;
  return fx.map((cue) =>
    cue.frame > afterFrame ? { ...cue, frame: Math.max(0, cue.frame + deltaFrames) } : cue
  );
}

function shiftTailAfter(
  tracks: Partial<Record<JointName, Keyframe[]>>,
  markers: CombatMarker[],
  afterFrame: number,
  deltaFrames: number
): CombatMarker[] {
  if (deltaFrames === 0) return markers;
  for (const j of R6_HIERARCHY_ORDER) {
    const list = tracks[j];
    if (!list) continue;
    const shifted = list.map((k) =>
      k.frame > afterFrame ? { ...k, frame: Math.max(0, k.frame + deltaFrames) } : k
    );
    const dedup = new Map<number, Keyframe>();
    for (const k of shifted) dedup.set(k.frame, k);
    tracks[j] = [...dedup.values()].sort((a, b) => a.frame - b.frame);
  }
  return markers.map((m) =>
    m.frame > afterFrame ? { ...m, frame: Math.max(0, m.frame + deltaFrames) } : m
  );
}

function applyPoseToFramesWithMargin(
  working: RigClip,
  srcPose: PoseValues,
  toFrames: number[],
  targetJoints: JointName[],
  easing?: EasingStyle,
  direction?: EasingDirection,
  clearMarginFrames = 0
): RigClip {
  const margin = Math.max(0, Math.round(clearMarginFrames));
  let cur = working;
  for (const dstFrame of toFrames) {
    const cleanFrame = Math.max(0, Math.round(dstFrame));
    if (margin > 0) {
      const nextTracks = { ...cur.tracks };
      for (const j of targetJoints) {
        const list = nextTracks[j];
        if (!list) continue;
        nextTracks[j] = list.filter(
          (k) => k.frame === cleanFrame || Math.abs(k.frame - cleanFrame) > margin
        );
      }
      cur = { ...cur, tracks: nextTracks };
    }
    cur = upsertClipPose(cur, cleanFrame, srcPose, easing, direction, targetJoints);
  }
  return cur;
}

function applyGroundModeToClip(clip: RigClip, mode: "clamp" | "plant", floorY = 0): RigClip {
  const working: RigClip = {
    ...clip,
    tracks: { ...clip.tracks },
  };
  const torsoKeys: Keyframe[] = [...(working.tracks.Torso ?? [])].map((k) => ({
    ...k,
    rotDeg: [...k.rotDeg],
    pos: k.pos ? [...k.pos] : undefined,
  }));

  const keyFramesSet = new Set<number>([0, working.durationFrames]);
  for (const j of ["Torso", "Left Leg", "Right Leg"] as JointName[]) {
    for (const k of working.tracks[j] ?? []) keyFramesSet.add(k.frame);
  }

  const ensureTorsoY = (frame: number, onlyLift: boolean, minThreshold = 1e-4) => {
    const pose = evaluateClipPose(working, frame);
    const fk = evaluateFK(pose);
    const minFootY = Math.min(fk["Left Leg"].minY, fk["Right Leg"].minY);
    const deltaY = floorY - minFootY;
    if (onlyLift ? deltaY <= minThreshold : Math.abs(deltaY) <= minThreshold) return;

    const idx = torsoKeys.findIndex((k) => k.frame === frame);
    if (idx >= 0) {
      const prevPos: Vec3 = torsoKeys[idx].pos ?? [...pose.Torso.pos];
      torsoKeys[idx] = {
        ...torsoKeys[idx],
        pos: [
          Math.round(prevPos[0] * 1000) / 1000,
          Math.round((prevPos[1] + deltaY) * 1000) / 1000,
          Math.round(prevPos[2] * 1000) / 1000,
        ],
      };
    } else {
      const sorted = [...torsoKeys].sort((a, b) => a.frame - b.frame);
      const next = sorted.find((k) => k.frame > frame);
      torsoKeys.push({
        frame,
        pos: [
          Math.round(pose.Torso.pos[0] * 1000) / 1000,
          Math.round((pose.Torso.pos[1] + deltaY) * 1000) / 1000,
          Math.round(pose.Torso.pos[2] * 1000) / 1000,
        ],
        rotDeg: [...pose.Torso.rotDeg],
        easing: next?.easing ?? "Sine",
        direction: next?.direction ?? "Out",
      });
    }
    torsoKeys.sort((a, b) => a.frame - b.frame);
    working.tracks.Torso = torsoKeys;
  };

  for (const f of [...keyFramesSet].sort((a, b) => a - b)) {
    ensureTorsoY(f, mode === "clamp");
  }
  if (mode === "clamp") {
    for (let f = 0; f <= working.durationFrames; f++) {
      ensureTorsoY(f, true, 0.01);
    }
  }
  return working;
}

export function editClipKeyframes(name: string, op: KeyframeEditOp) {
  const existing = readClip(name);
  if (!existing) throw new Error(`Clip not found: ${name}`);

  const nextTracks: Partial<Record<JointName, Keyframe[]>> = {};
  for (const j of R6_HIERARCHY_ORDER) {
    if (existing.tracks[j]) {
      nextTracks[j] = existing.tracks[j]!.map((k) =>
        preserveKeyframeMetadata(undefined, {
          ...k,
          rotDeg: [...k.rotDeg],
          pos: k.pos ? [...k.pos] : undefined,
        })
      );
    }
  }

  let nextDuration = existing.durationFrames;
  let nextMarkers = [...(existing.markers ?? [])];
  let nextFx = existing.fx ? [...existing.fx] : undefined;

  if (op.action === "normalize_root_joint") {
    const hrpKeys = nextTracks.HumanoidRootPart ?? [];
    const allPosFrames = hrpKeys.filter(
      (k) => k.pos && (Math.abs(k.pos[0]) > 1e-4 || Math.abs(k.pos[1]) > 1e-4 || Math.abs(k.pos[2]) > 1e-4)
    );
    if (allPosFrames.length > 0) {
      const torsoKeys = [...(nextTracks.Torso ?? [])];
      for (const hk of allPosFrames) {
        const poseAtF = evaluateClipPose(existing, hk.frame);
        const combinedPos: Vec3 = [
          Math.round((poseAtF.Torso.pos[0] + (hk.pos?.[0] ?? 0)) * 1000) / 1000,
          Math.round((poseAtF.Torso.pos[1] + (hk.pos?.[1] ?? 0)) * 1000) / 1000,
          Math.round((poseAtF.Torso.pos[2] + (hk.pos?.[2] ?? 0)) * 1000) / 1000,
        ];
        const tIdx = torsoKeys.findIndex((t) => t.frame === hk.frame);
        if (tIdx >= 0) {
          torsoKeys[tIdx] = { ...torsoKeys[tIdx], pos: combinedPos };
        } else {
          torsoKeys.push({
            frame: hk.frame,
            pos: combinedPos,
            rotDeg: [...poseAtF.Torso.rotDeg],
            easing: hk.easing,
            direction: hk.direction,
          });
        }
        hk.pos = undefined;
      }
      torsoKeys.sort((a, b) => a.frame - b.frame);
      nextTracks.Torso = torsoKeys;
      nextTracks.HumanoidRootPart = hrpKeys.filter(
        (k) => Math.abs(k.rotDeg[0]) > 1e-4 || Math.abs(k.rotDeg[1]) > 1e-4 || Math.abs(k.rotDeg[2]) > 1e-4 || k.frame === 0
      );
      if (nextTracks.HumanoidRootPart.length === 0) delete nextTracks.HumanoidRootPart;
    }
  } else if (op.action === "ground_clamp") {
    const adjusted = applyGroundModeToClip(
      { ...existing, durationFrames: nextDuration, tracks: nextTracks, markers: nextMarkers },
      "clamp",
      op.floorY ?? 0
    );
    Object.assign(nextTracks, adjusted.tracks);
  } else if (op.action === "copy_from_clip") {
    const srcClip = readClip(op.sourceClip);
    if (!srcClip) throw new Error(`Source clip not found: ${op.sourceClip}`);
    const srcPose = evaluateClipPose(srcClip, op.fromFrame);
    const targetJoints = op.joints && op.joints.length > 0 ? op.joints : R6_HIERARCHY_ORDER;
    const working = applyPoseToFramesWithMargin(
      { ...existing, tracks: nextTracks, durationFrames: nextDuration, markers: nextMarkers },
      srcPose,
      op.toFrames,
      targetJoints,
      op.easing,
      op.direction,
      op.clearMarginFrames ?? 0
    );
    Object.assign(nextTracks, working.tracks);
    nextDuration = working.durationFrames;
  } else if (op.action === "stagger") {
    const start = Math.max(0, Math.round(op.startFrame ?? 1));
    const end = Math.round(op.endFrame ?? existing.durationFrames);
    const filterSet = op.joints && op.joints.length > 0 ? new Set(op.joints) : null;
    for (const joint of Object.keys(op.offsets) as JointName[]) {
      if (filterSet && !filterSet.has(joint)) continue;
      const delta = Math.round(op.offsets[joint] ?? 0);
      if (delta === 0) continue;
      const list = nextTracks[joint];
      if (!list) continue;
      const dedup = new Map<number, Keyframe>();
      for (const k of list) {
        if (k.frame < start || k.frame > end) dedup.set(k.frame, k);
      }
      for (const k of list) {
        if (k.frame >= start && k.frame <= end) {
          const movedFrame = Math.max(0, k.frame + delta);
          dedup.set(movedFrame, { ...k, frame: movedFrame });
        }
      }
      nextTracks[joint] = [...dedup.values()].sort((a, b) => a.frame - b.frame);
    }
  } else {
    const targetJoints = op.joints && op.joints.length > 0 ? op.joints : R6_HIERARCHY_ORDER;

    if (op.action === "delete") {
      const frameSet = op.frames ? new Set(op.frames) : null;
      for (const j of targetJoints) {
        const list = nextTracks[j];
        if (!list) continue;
        nextTracks[j] = list.filter((k) => {
          if (frameSet && frameSet.has(k.frame)) return false;
          if (op.startFrame !== undefined && op.endFrame !== undefined && k.frame >= op.startFrame && k.frame <= op.endFrame) {
            return false;
          }
          return true;
        });
      }
    } else if (op.action === "move") {
      for (const j of targetJoints) {
        const list = nextTracks[j];
        if (!list) continue;
        const shifted = list.map((k) =>
          k.frame >= op.startFrame && k.frame <= op.endFrame
            ? { ...k, frame: Math.max(0, Math.round(k.frame + op.deltaFrames)) }
            : k
        );
        const dedup = new Map<number, Keyframe>();
        for (const k of shifted) dedup.set(k.frame, k);
        nextTracks[j] = [...dedup.values()].sort((a, b) => a.frame - b.frame);
      }
      nextMarkers = nextMarkers.map((m) =>
        m.frame >= op.startFrame && m.frame <= op.endFrame
          ? { ...m, frame: Math.max(0, Math.round(m.frame + op.deltaFrames)) }
          : m
      );
      if (nextFx) {
        nextFx = nextFx.map((cue) =>
          cue.frame >= op.startFrame && cue.frame <= op.endFrame
            ? { ...cue, frame: Math.max(0, Math.round(cue.frame + op.deltaFrames)) }
            : cue
        );
      }
    } else if (op.action === "scale_timing") {
      const scale = Math.max(0.1, Math.min(10, op.scale));
      const oldSpan = op.endFrame - op.startFrame;
      const newSpan = Math.round(oldSpan * scale);
      const shiftTail = newSpan - oldSpan;
      const remapFrame = (f: number): number => {
        if (f < op.startFrame) return f;
        if (f <= op.endFrame) return Math.max(0, Math.round(op.startFrame + (f - op.startFrame) * scale));
        return Math.max(0, Math.round(f + shiftTail));
      };
      for (const j of targetJoints) {
        const list = nextTracks[j];
        if (!list) continue;
        const dedup = new Map<number, Keyframe>();
        for (const k of list) dedup.set(remapFrame(k.frame), { ...k, frame: remapFrame(k.frame) });
        nextTracks[j] = [...dedup.values()].sort((a, b) => a.frame - b.frame);
      }
      nextMarkers = nextMarkers.map((m) => ({ ...m, frame: remapFrame(m.frame) }));
      if (nextFx) {
        nextFx = nextFx.map((cue) => ({ ...cue, frame: remapFrame(cue.frame) }));
      }
      nextDuration = Math.max(1, remapFrame(existing.durationFrames));
    } else if (op.action === "copy_pose") {
      const srcPose = evaluateClipPose(existing, op.fromFrame);
      const working = applyPoseToFramesWithMargin(
        { ...existing, tracks: nextTracks, durationFrames: nextDuration, markers: nextMarkers },
        srcPose,
        op.toFrames,
        targetJoints,
        op.easing,
        op.direction,
        op.clearMarginFrames ?? 0
      );
      Object.assign(nextTracks, working.tracks);
      nextDuration = working.durationFrames;
    } else if (op.action === "set_easing") {
      for (const j of targetJoints) {
        const list = nextTracks[j];
        if (!list) continue;
        nextTracks[j] = list.map((k) =>
          k.frame >= op.startFrame && k.frame <= op.endFrame
            ? { ...k, easing: op.easing, direction: op.direction ?? k.direction }
            : k
        );
      }
    } else if (op.action === "insert_hitstop") {
      const atFrame = Math.max(0, Math.round(op.frame));
      const hold = Math.max(1, Math.min(15, Math.round(op.holdFrames ?? 3)));
      const drift = Math.max(-0.5, Math.min(0.5, op.driftForward ?? 0.025));
      const jolt = Math.max(0, Math.min(15, op.joltDeg ?? 1.5));
      const basePose = evaluateClipPose(existing, atFrame);
      const jointsToFreeze = activeClipJoints(existing, op.joints);

      if (op.shiftTail !== false) {
        nextMarkers = shiftTailAfter(nextTracks, nextMarkers, atFrame, hold);
        nextFx = shiftFxAfter(nextFx, atFrame, hold);
        nextDuration = Math.max(nextDuration, atFrame) + hold;
      }

      const midFrame = atFrame + Math.floor(hold / 2);
      const endHold = atFrame + hold;
      const hasDrift = Math.abs(drift) > 1e-4;

      for (const j of jointsToFreeze) {
        const origTrack = nextTracks[j] ?? [];
        const existingAtF = origTrack.find((k) => k.frame === atFrame);
        nextTracks[j] = upsertTrackKey(
          origTrack,
          makeKeyframe(
            atFrame,
            basePose[j],
            existingAtF?.easing ?? "Quart",
            existingAtF?.direction ?? "Out"
          ),
          existing.loop,
          nextDuration
        );

        if (hold >= 2 && jolt > 0 && (j === "Head" || j === "Torso")) {
          const midVal = {
            pos: [...basePose[j].pos] as Vec3,
            rotDeg: [
              basePose[j].rotDeg[0] + (j === "Head" ? jolt * 0.7 : 0),
              basePose[j].rotDeg[1],
              basePose[j].rotDeg[2] + (j === "Head" ? -jolt : jolt * 0.6),
            ] as Vec3,
          };
          nextTracks[j] = upsertTrackKey(
            nextTracks[j],
            makeKeyframe(midFrame, midVal, hasDrift ? "Linear" : "Constant", "Out"),
            existing.loop,
            nextDuration
          );
        }

        const exitVal = {
          pos: [
            basePose[j].pos[0],
            basePose[j].pos[1],
            basePose[j].pos[2] - (j === "Torso" && hasDrift ? drift : 0),
          ] as Vec3,
          rotDeg: [...basePose[j].rotDeg] as Vec3,
        };
        nextTracks[j] = upsertTrackKey(
          nextTracks[j],
          makeKeyframe(endHold, exitVal, hasDrift ? "Linear" : "Constant", "Out"),
          existing.loop,
          nextDuration
        );
        nextTracks[j] = pruneLostBezierSegmentTangents(
          origTrack,
          nextTracks[j]!,
          existing.loop,
          nextDuration,
          existing.loop,
          nextDuration
        );
      }

      if (op.markerLabel) {
        nextMarkers = nextMarkers.filter((m) => !(m.frame === atFrame && m.label === op.markerLabel));
        nextMarkers.push({ frame: atFrame, label: op.markerLabel, kind: "hit" });
        nextMarkers.sort((a, b) => a.frame - b.frame);
      }
    } else if (op.action === "insert_overshoot") {
      const atFrame = Math.max(0, Math.round(op.frame));
      const overF = Math.max(1, Math.min(8, Math.round(op.overshootFrames ?? 2)));
      const settleF = Math.max(1, Math.min(12, Math.round(op.settleFrames ?? 3)));
      const ratio = Math.max(0.05, Math.min(0.8, op.overshootRatio ?? 0.2));
      const defaultUpper: JointName[] = ["Torso", "Head", "Left Arm", "Right Arm"];
      const activeUpper = defaultUpper.filter((j) => (existing.tracks[j]?.length ?? 0) > 0);
      const jointsToPush =
        op.joints && op.joints.length > 0
          ? op.joints
          : activeUpper.length > 0
          ? activeUpper
          : defaultUpper;

      let prevFrame = Math.max(0, atFrame - 4);
      let latestEarlier = -1;
      for (const j of jointsToPush) {
        for (const k of existing.tracks[j] ?? []) {
          if (k.frame < atFrame && k.frame > latestEarlier) latestEarlier = k.frame;
        }
      }
      if (latestEarlier >= 0) prevFrame = latestEarlier;

      const prevPose = evaluateClipPose(existing, prevFrame);
      const targetPose = evaluateClipPose(existing, atFrame);
      const targetFk = evaluateFK(targetPose);
      const lGrounded = targetFk["Left Leg"].minY <= 0.14;
      const rGrounded = targetFk["Right Leg"].minY <= 0.14;
      const targetGrounded = lGrounded || rGrounded;

      const peakFrame = atFrame + overF;
      const settleFrame = peakFrame + settleF;
      if (op.shiftTail !== false) {
        nextMarkers = shiftTailAfter(nextTracks, nextMarkers, atFrame, overF + settleF);
        nextFx = shiftFxAfter(nextFx, atFrame, overF + settleF);
        nextDuration = Math.max(nextDuration, atFrame) + overF + settleF;
      }

      let peakPose: PoseValues = JSON.parse(JSON.stringify(targetPose)) as PoseValues;
      for (const j of jointsToPush) {
        const dpY = targetPose[j].pos[1] - prevPose[j].pos[1];
        peakPose[j] = {
          pos: [
            targetPose[j].pos[0] + (targetPose[j].pos[0] - prevPose[j].pos[0]) * ratio,
            targetPose[j].pos[1] + (j === "Torso" && targetGrounded && dpY < 0 ? 0 : dpY * ratio),
            targetPose[j].pos[2] + (targetPose[j].pos[2] - prevPose[j].pos[2]) * ratio,
          ],
          rotDeg: [
            targetPose[j].rotDeg[0] + wrapDegDelta(targetPose[j].rotDeg[0] - prevPose[j].rotDeg[0]) * ratio,
            targetPose[j].rotDeg[1] + wrapDegDelta(targetPose[j].rotDeg[1] - prevPose[j].rotDeg[1]) * ratio,
            targetPose[j].rotDeg[2] + wrapDegDelta(targetPose[j].rotDeg[2] - prevPose[j].rotDeg[2]) * ratio,
          ],
        };
      }

      const jointsToWrite: JointName[] = [...jointsToPush];
      if (!op.joints && targetGrounded) {
        const pinMode = lGrounded && rGrounded ? "both" : lGrounded ? "left" : "right";
        peakPose = solvePinFeet(
          peakPose,
          pinMode,
          { left: targetFk["Left Leg"].tipWorld, right: targetFk["Right Leg"].tipWorld },
          0,
          "Torso"
        );
        if (lGrounded && !jointsToWrite.includes("Left Leg")) jointsToWrite.push("Left Leg");
        if (rGrounded && !jointsToWrite.includes("Right Leg")) jointsToWrite.push("Right Leg");
      }

      for (const j of jointsToWrite) {
        const origTrack = nextTracks[j] ?? [];
        const existingAtF = origTrack.find((k) => k.frame === atFrame);
        nextTracks[j] = upsertTrackKey(
          origTrack,
          makeKeyframe(
            atFrame,
            targetPose[j],
            existingAtF?.easing ?? "Quart",
            existingAtF?.direction ?? "Out"
          ),
          existing.loop,
          nextDuration
        );
        nextTracks[j] = upsertTrackKey(
          nextTracks[j],
          makeKeyframe(peakFrame, peakPose[j], "Quart", "Out"),
          existing.loop,
          nextDuration
        );
        nextTracks[j] = upsertTrackKey(
          nextTracks[j],
          makeKeyframe(settleFrame, targetPose[j], "Sine", "Out"),
          existing.loop,
          nextDuration
        );
        nextTracks[j] = pruneLostBezierSegmentTangents(
          origTrack,
          nextTracks[j]!,
          existing.loop,
          nextDuration,
          existing.loop,
          nextDuration
        );
      }
    } else if (op.action === "moving_hold") {
      const sF = Math.max(0, Math.round(op.startFrame));
      const eF = Math.max(sF + 2, Math.round(op.endFrame));
      const mode = op.mode ?? "breath";
      const amp = Math.max(0.1, Math.min(3, op.amplitude ?? 1));
      const defaultStep = mode === "tremble" ? 2 : 4;
      const step = Math.max(1, Math.min(12, Math.round(op.stepFrames ?? defaultStep)));
      const cycles = Math.max(0.5, Math.min(8, op.cycles ?? 1));
      const holdJoints: JointName[] =
        op.joints && op.joints.length > 0 ? op.joints : ["Torso", "Head", "Left Arm", "Right Arm"];

      const startPose = evaluateClipPose(existing, sF);
      const endPose = evaluateClipPose(existing, eF);
      const span = Math.max(1, eF - sF);
      const sampleFrames: number[] = [];
      for (let f = sF + step; f < eF; f += step) sampleFrames.push(f);
      const sampledPoses = sampleFrames.map((f) => ({ f, pose: evaluateClipPose(existing, f) }));

      for (const j of holdJoints) {
        const origTrack = nextTracks[j] ?? [];
        const startKf = origTrack.find((k) => k.frame === sF);
        const endKf = origTrack.find((k) => k.frame === eF);
        let list = origTrack.filter((k) => k.frame <= sF || k.frame >= eF);
        list = upsertTrackKey(
          list,
          makeKeyframe(sF, startPose[j], startKf?.easing ?? "Sine", startKf?.direction ?? "InOut"),
          existing.loop,
          nextDuration
        );
        list = upsertTrackKey(
          list,
          makeKeyframe(eF, endPose[j], endKf?.easing ?? "Sine", endKf?.direction ?? "InOut"),
          existing.loop,
          nextDuration
        );

        sampledPoses.forEach(({ f, pose }, idx) => {
          const u = (f - sF) / span;
          const env = Math.sin(Math.PI * u);
          const cur = {
            pos: [...pose[j].pos] as Vec3,
            rotDeg: [...pose[j].rotDeg] as Vec3,
          };
          if (mode === "breath") {
            const w = (1 - Math.cos(2 * Math.PI * cycles * u)) * 0.5;
            if (j === "Torso") {
              cur.pos[1] += 0.03 * amp * w;
              cur.rotDeg[0] += 1.8 * amp * w;
            } else if (j === "Head") {
              cur.rotDeg[0] -= 1.2 * amp * w;
            } else if (j === "Left Arm") {
              cur.rotDeg[2] -= 1.8 * amp * w;
            } else if (j === "Right Arm") {
              cur.rotDeg[2] += 1.8 * amp * w;
            }
          } else if (mode === "weight_shift") {
            const w = Math.sin(2 * Math.PI * cycles * u) * env;
            if (j === "Torso") {
              cur.pos[0] += 0.08 * amp * w;
              cur.rotDeg[2] += 2.4 * amp * w;
            } else if (j === "Head") {
              cur.rotDeg[2] -= 1.8 * amp * w;
            } else if (j === "Left Arm" || j === "Right Arm") {
              cur.rotDeg[2] -= 1.5 * amp * w;
            }
          } else {
            const sign = idx % 2 === 0 ? 1 : -1;
            const envelope = (0.45 + 0.55 * env) * amp * sign;
            if (j === "Torso") {
              cur.pos[0] += 0.025 * envelope;
              cur.rotDeg[1] += 1.6 * envelope;
            } else if (j === "Head") {
              cur.rotDeg[0] -= 1.4 * envelope;
            } else if (j === "Left Arm") {
              cur.rotDeg[0] += 2.2 * envelope;
            } else if (j === "Right Arm") {
              cur.rotDeg[0] -= 2.2 * envelope;
            }
          }
          list = upsertTrackKey(
            list,
            makeKeyframe(f, cur, "Sine", "InOut"),
            existing.loop,
            nextDuration
          );
        });
        nextTracks[j] = pruneLostBezierSegmentTangents(
          origTrack,
          list,
          existing.loop,
          existing.durationFrames,
          existing.loop,
          nextDuration
        );
      }
    } else if (op.action === "stepped_bake") {
      const sF = Math.max(0, Math.round(op.startFrame));
      const eF = Math.max(sF + 1, Math.round(op.endFrame));
      const step = Math.max(2, Math.min(6, Math.round(op.stepFrames ?? 2)));
      const stepJoints = activeClipJoints(existing, op.joints);
      const stepFrames: number[] = [sF];
      for (let f = sF + step; f < eF; f += step) stepFrames.push(f);
      if (stepFrames[stepFrames.length - 1] !== eF) stepFrames.push(eF);
      const bakedPoses = stepFrames.map((f) => ({ f, pose: evaluateClipPose(existing, f) }));

      for (const j of stepJoints) {
        const origTrack = nextTracks[j] ?? [];
        const startKf = origTrack.find((k) => k.frame === sF);
        let list = origTrack.filter((k) => k.frame <= sF || k.frame >= eF);
        for (const { f, pose } of bakedPoses) {
          const isStart = f === sF;
          list = upsertTrackKey(
            list,
            makeKeyframe(
              f,
              pose[j],
              isStart ? startKf?.easing ?? "Constant" : "Constant",
              isStart ? startKf?.direction ?? "Out" : "Out"
            ),
            existing.loop,
            nextDuration
          );
        }
        nextTracks[j] = pruneLostBezierSegmentTangents(
          origTrack,
          list,
          existing.loop,
          existing.durationFrames,
          existing.loop,
          nextDuration,
          new Set([sF, eF])
        );
      }
    } else if (op.action === "subdivide_keys") {
      const sF = Math.max(0, Math.round(op.startFrame));
      const eF = Math.max(sF + 2, Math.round(op.endFrame));
      const subs = Math.max(1, Math.min(4, Math.round(op.subdivisions ?? 1)));
      const subJoints = activeClipJoints(existing, op.joints);

      for (const j of subJoints) {
        const origTrack = nextTracks[j] ?? [];
        const list = [...origTrack].sort((a, b) => a.frame - b.frame);
        const bezierMidFrames: number[] = [];
        const fallbackInserts: Keyframe[] = [];
        const seenFrames = new Set(list.map((k) => k.frame));

        for (let i = 0; i < list.length - 1; i++) {
          const kA = list[i];
          const kB = list[i + 1];
          if (kA.frame < sF || kB.frame > eF) continue;
          const gap = kB.frame - kA.frame;
          if (gap < subs + 1) continue;
          const targetEasing = op.easing ?? kB.easing;
          const splitAsBezier = usesBezierSegment(kA, kB) && targetEasing === "Bezier";

          for (let s = 1; s <= subs; s++) {
            const midF = Math.round(kA.frame + (gap * s) / (subs + 1));
            if (midF <= kA.frame || midF >= kB.frame || seenFrames.has(midF)) continue;
            seenFrames.add(midF);
            if (splitAsBezier) {
              bezierMidFrames.push(midF);
            } else {
              const poseAtMid = evaluateClipPose(existing, midF);
              fallbackInserts.push(
                makeKeyframe(
                  midF,
                  poseAtMid[j],
                  targetEasing,
                  op.direction ?? kB.direction
                )
              );
            }
          }
        }

        let updatedList = list.map((k) => cloneKeyframe(k));
        for (const midF of bezierMidFrames) {
          const sub = subdivideTrackBezierAtFrame(updatedList, midF, existing.loop, nextDuration, {
            explicitEasing: op.easing,
            explicitDirection: op.direction,
          });
          if (sub.didSubdivide) {
            updatedList = sub.track;
          }
        }
        for (const ins of fallbackInserts) {
          updatedList = upsertTrackKey(updatedList, ins, existing.loop, nextDuration);
        }
        nextTracks[j] = pruneLostBezierSegmentTangents(
          origTrack,
          updatedList,
          existing.loop,
          existing.durationFrames,
          existing.loop,
          nextDuration
        );
      }
    }
  }

  for (const list of Object.values(nextTracks)) {
    if (!list) continue;
    for (const k of list) {
      if (k.frame > nextDuration) nextDuration = k.frame;
    }
  }

  const saved = writeClip({
    ...existing,
    durationFrames: nextDuration,
    tracks: nextTracks,
    markers: nextMarkers,
    ...(nextFx !== undefined ? { fx: nextFx } : {}),
  });
  return summarizeClipResult(saved, 16);
}

export interface PinFeetRequest {
  startFrame: number;
  endFrame: number;
  mode: "left" | "right" | "both";
  anchorFrame?: number;
  leftFootPos?: Vec3;
  rightFootPos?: Vec3;
  floorY?: number;
  step?: number;
  plantTarget?: "Torso" | "HumanoidRootPart";
  preserveTorsoDrop?: boolean;
  leftKneeBendDeg?: number;
  rightKneeBendDeg?: number;
}

export function pinClipFeet(name: string, req: PinFeetRequest) {
  const existing = readClip(name);
  if (!existing) throw new Error(`Clip not found: ${name}`);

  const fStart = Math.max(0, Math.min(existing.durationFrames, Math.round(req.startFrame)));
  const fEnd = Math.max(fStart, Math.min(existing.durationFrames, Math.round(req.endFrame)));
  const anchorF = req.anchorFrame ?? fStart;
  const anchorFk = evaluateFK(evaluateClipPose(existing, anchorF));
  const floorY = req.floorY ?? 0;
  const plantTarget = req.plantTarget ?? "Torso";
  const kneeOptions = {
    preserveTorsoDrop: req.preserveTorsoDrop,
    leftKneeBendDeg: req.leftKneeBendDeg,
    rightKneeBendDeg: req.rightKneeBendDeg,
  };
  const hasCustomKnee =
    Boolean(kneeOptions.preserveTorsoDrop) ||
    typeof kneeOptions.leftKneeBendDeg === "number" ||
    typeof kneeOptions.rightKneeBendDeg === "number";

  const anchors = {
    left: req.leftFootPos ?? anchorFk["Left Leg"].tipWorld,
    right: req.rightFootPos ?? anchorFk["Right Leg"].tipWorld,
  };

  const sampleFrames = new Set<number>([fStart, fEnd]);
  const step = Math.max(1, Math.round(req.step ?? 1));
  for (let f = fStart; f <= fEnd; f += step) sampleFrames.add(f);
  for (const j of ["Torso", "HumanoidRootPart", "Left Leg", "Right Leg"] as JointName[]) {
    for (const k of existing.tracks[j] ?? []) {
      if (k.frame >= fStart && k.frame <= fEnd) sampleFrames.add(k.frame);
    }
  }

  const sortedFrames = [...sampleFrames].sort((a, b) => a - b);
  const solvedPairs = sortedFrames.map((f) => {
    const rawPose = evaluateClipPose(existing, f);
    const pinned = solvePinFeet(rawPose, req.mode, anchors, floorY, plantTarget, kneeOptions);
    return { f, pinned };
  });

  const nextTracks: Partial<Record<JointName, Keyframe[]>> = { ...existing.tracks };
  const affectedJoints: JointName[] = hasCustomKnee ? [] : [plantTarget];
  if (req.mode === "left" || req.mode === "both") affectedJoints.push("Left Leg");
  if (req.mode === "right" || req.mode === "both") affectedJoints.push("Right Leg");

  for (const joint of affectedJoints) {
    const existingList = nextTracks[joint] ?? [];
    const outside = existingList.filter((k) => k.frame < fStart || k.frame > fEnd);
    const inside = solvedPairs.map(({ f, pinned }) => {
      const origKf = existingList.find((k) => k.frame === f);
      const val = pinned[joint];
      const isInterior = f > fStart && f < fEnd;
      const isBakedEnd = f === fEnd && fEnd > fStart && step === 1;
      const bakedLinear = isInterior && step === 1;
      return preserveKeyframeMetadata(
        bakedLinear ? undefined : origKf,
        {
          frame: f,
          pos: val.pos[0] !== 0 || val.pos[1] !== 0 || val.pos[2] !== 0 ? [...val.pos] : undefined,
          rotDeg: [...val.rotDeg],
          easing: (bakedLinear || isBakedEnd ? "Linear" : origKf?.easing ?? "Linear") as EasingStyle,
          direction: origKf?.direction ?? ("Out" as EasingDirection),
        },
        {
          track: existingList,
          loop: existing.loop,
          durationFrames: existing.durationFrames,
        }
      );
    });
    const merged = [...outside, ...inside].sort((a, b) => a.frame - b.frame);
    nextTracks[joint] = pruneLostBezierSegmentTangents(
      existingList,
      merged,
      existing.loop,
      existing.durationFrames,
      existing.loop,
      existing.durationFrames,
      step === 1 && fEnd > fStart ? new Set([fStart, fEnd]) : undefined
    );
  }

  const saved = writeClip({ ...existing, tracks: nextTracks });
  return summarizeClipResult(saved, 16);
}

export function applyPoseToStoredClip(name: string, req: IkPoseRequest) {
  const clip = getOrCreateClip(name, { durationFrames: Math.max(30, req.frame) });
  const basePose = evaluateClipPose(clip, req.frame);
  const solvedPose = applyIkPoseRequest(basePose, req);
  const updated = upsertClipPose(
    clip,
    req.frame,
    solvedPose,
    req.easing,
    req.direction
  );
  const saved = writeClip(updated);
  const frameTelemetry = analyzePoseTelemetry(solvedPose, req.frame, saved.fps);
  const clipTelemetry = analyzeClipTelemetry(saved, Math.max(1, Math.floor(saved.durationFrames / 12)));
  return {
    clip: saved,
    solvedPose,
    frameTelemetry,
    warnings: clipTelemetry.warnings,
    summaryText: formatTelemetryForAI(clipTelemetry, 12),
  };
}

export interface BatchClipRequest {
  durationFrames?: number;
  fps?: number;
  loop?: boolean;
  replaceTracks?: boolean;
  groundMode?: "none" | "clamp" | "plant";
  floorY?: number;
  tracks?: Partial<Record<JointName, Keyframe[]>>;
  markers?: CombatMarker[];
  fx?: AnimeFxCue[];
}

export function batchUpdateStoredClip(name: string, req: BatchClipRequest) {
  const existing = getOrCreateClip(name, {
    fps: req.fps ?? 60,
    durationFrames: req.durationFrames ?? 30,
    loop: req.loop ?? false,
  });

  const mergedTracks: Partial<Record<JointName, Keyframe[]>> = req.replaceTracks ? {} : { ...existing.tracks };
  const nextLoop = req.loop ?? existing.loop;
  let finalDuration = req.durationFrames ?? existing.durationFrames;
  if (!req.replaceTracks) {
    for (const list of Object.values(existing.tracks)) {
      if (!list) continue;
      for (const k of list) {
        if (k.frame > finalDuration) finalDuration = k.frame;
      }
    }
  }
  if (req.tracks) {
    for (const kfs of Object.values(req.tracks)) {
      if (!kfs) continue;
      for (const incoming of kfs) {
        const targetFrame = Math.max(0, Math.round(incoming.frame));
        if (targetFrame > finalDuration) finalDuration = targetFrame;
      }
    }
  }

  const updatedJoints = new Set<JointName>();
  if (req.tracks) {
    for (const [joint, kfs] of Object.entries(req.tracks) as Array<[JointName, Keyframe[] | undefined]>) {
      if (!kfs) continue;
      updatedJoints.add(joint);
      if (req.replaceTracks) {
        mergedTracks[joint] = kfs
          .map((k) => cloneKeyframe(k, Math.max(0, Math.round(k.frame))))
          .sort((a, b) => a.frame - b.frame);
      } else {
        const origTrack = mergedTracks[joint] ?? [];
        const current = origTrack.map((k) => cloneKeyframe(k));
        const previewByFrame = new Map<number, Keyframe>();
        for (const k of current) {
          previewByFrame.set(Math.round(k.frame), { ...k });
        }
        for (const incoming of kfs) {
          const targetFrame = Math.max(0, Math.round(incoming.frame));
          const existingKf = previewByFrame.get(targetFrame);
          previewByFrame.set(targetFrame, {
            frame: targetFrame,
            rotDeg: [...incoming.rotDeg],
            easing: (incoming.easing ?? existingKf?.easing ?? "Sine") as EasingStyle,
            direction: (incoming.direction ?? existingKf?.direction ?? "Out") as EasingDirection,
          });
        }
        const previewTrack = [...previewByFrame.values()].sort((a, b) => a.frame - b.frame);
        const batchContext: TangentRetentionContext = {
          track: previewTrack,
          loop: nextLoop,
          durationFrames: finalDuration,
        };

        for (const incoming of kfs) {
          const targetFrame = Math.max(0, Math.round(incoming.frame));
          const idx = current.findIndex((c) => Math.round(c.frame) === targetFrame);
          const existingKf = idx >= 0 ? current[idx] : undefined;
          const clean: Keyframe = preserveKeyframeMetadata(
            existingKf,
            {
              frame: targetFrame,
              pos: incoming.pos ? [...incoming.pos] : undefined,
              rotDeg: [...incoming.rotDeg],
              easing: (incoming.easing ?? existingKf?.easing ?? "Sine") as EasingStyle,
              direction: (incoming.direction ?? existingKf?.direction ?? "Out") as EasingDirection,
              ...(incoming.pathMode ? { pathMode: incoming.pathMode } : {}),
              ...(incoming.arcDirection ? { arcDirection: incoming.arcDirection } : {}),
              ...(typeof incoming.arcAmount === "number" ? { arcAmount: incoming.arcAmount } : {}),
              ...(incoming.rotTangents ? { rotTangents: incoming.rotTangents } : {}),
              ...(incoming.posTangents ? { posTangents: incoming.posTangents } : {}),
            },
            batchContext
          );
          if (idx >= 0) current[idx] = clean;
          else current.push(clean);
        }
        current.sort((a, b) => a.frame - b.frame);
        mergedTracks[joint] = pruneLostBezierSegmentTangents(
          origTrack,
          current,
          existing.loop,
          existing.durationFrames,
          nextLoop,
          finalDuration
        );
      }
    }
  }

  if (!req.replaceTracks && (nextLoop !== existing.loop || finalDuration !== existing.durationFrames)) {
    for (const joint of R6_HIERARCHY_ORDER) {
      if (updatedJoints.has(joint)) continue;
      const origTrack = existing.tracks[joint];
      if (!origTrack || origTrack.length === 0) continue;
      mergedTracks[joint] = pruneLostBezierSegmentTangents(
        origTrack,
        origTrack.map((k) => cloneKeyframe(k)),
        existing.loop,
        existing.durationFrames,
        nextLoop,
        finalDuration
      );
    }
  }

  let maxFrame = finalDuration;
  for (const list of Object.values(mergedTracks)) {
    if (!list) continue;
    for (const k of list) {
      if (k.frame > maxFrame) maxFrame = k.frame;
    }
  }

  let nextClip: RigClip = {
    ...existing,
    fps: req.fps ?? existing.fps,
    durationFrames: maxFrame,
    loop: req.loop ?? existing.loop,
    tracks: mergedTracks,
    markers: req.markers ?? existing.markers,
    ...(req.fx !== undefined
      ? { fx: req.fx }
      : existing.fx !== undefined
        ? { fx: existing.fx }
        : {}),
  };
  if (req.groundMode && req.groundMode !== "none") {
    nextClip = applyGroundModeToClip(nextClip, req.groundMode, req.floorY ?? 0);
  }
  const saved = writeClip(nextClip);

  return summarizeClipResult(saved, 16);
}

export function mirrorStoredClip(name: string, saveAs?: string) {
  const clip = readClip(name);
  if (!clip) throw new Error(`Clip not found: ${name}`);
  const mirrored = mirrorClipLR(clip);
  if (saveAs) mirrored.name = sanitizeClipName(saveAs);
  const saved = writeClip(mirrored);
  return summarizeClipResult(saved, 12);
}

export function exportStoredClip(
  name: string,
  format: "luau" | "rbxanim" | "rbxmx",
  outPath?: string
): { format: string; outPath: string; bytes: number; preview: string } {
  const clip = readClip(name);
  if (!clip) throw new Error(`Clip not found: ${name}`);

  const ext = format === "luau" ? "luau" : format === "rbxanim" ? "rbxanim" : "rbxmx";
  const targetPath = outPath
    ? path.resolve(outPath)
    : path.join(STUDIO_ROOT, "exports", `${clip.name}.${ext}`);
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });

  if (format === "luau") {
    const code = exportClipToLuau(clip);
    fs.writeFileSync(targetPath, code, "utf8");
    return { format, outPath: targetPath, bytes: Buffer.byteLength(code, "utf8"), preview: code.slice(0, 800) };
  }
  if (format === "rbxanim") {
    const jsonObj = buildRbxanimJson(clip);
    const compressed = zlib.deflateSync(Buffer.from(JSON.stringify(jsonObj), "utf8"), { level: 9 });
    fs.writeFileSync(targetPath, compressed);
    return {
      format,
      outPath: targetPath,
      bytes: compressed.length,
      preview: JSON.stringify(jsonObj).slice(0, 400),
    };
  }
  const xml = exportClipToRbxmx(clip);
  fs.writeFileSync(targetPath, xml, "utf8");
  return { format, outPath: targetPath, bytes: Buffer.byteLength(xml, "utf8"), preview: xml.slice(0, 600) };
}

export function inspectStoredClip(name: string, sampleStep = 1) {
  const clip = readClip(name);
  if (!clip) throw new Error(`Clip not found: ${name}`);
  const telemetry = analyzeClipTelemetry(clip, sampleStep);
  return {
    clip,
    telemetry,
    text: formatTelemetryForAI(telemetry, 24),
  };
}

export { importRbxanimBuffer, importRbxmxBuffer, listClips, readClip, writeClip };
