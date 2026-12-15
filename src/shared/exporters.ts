import { evaluateClipPose } from "./kinematics.js";
import {
  eulerXYZDegFromQuat,
  quatConjugate,
  quatFromEulerXYZDeg,
  quatMul,
  quatNorm,
  quatRotateVec3,
  round3,
  toRobloxCFrameArray,
} from "./math3d.js";
import { R6_HIERARCHY_ORDER, R6_JOINTS } from "./rigSchema.js";
import type {
  CombatMarker,
  EasingDirection,
  EasingStyle,
  JointName,
  Keyframe,
  MarkerKind,
  Quat,
  RigClip,
  Vec3,
} from "./types.js";

function toRad(deg: number): number {
  return Math.round(((deg * Math.PI) / 180) * 10000) / 10000;
}

const ROBLOX_EASING_BY_ID: Record<number, EasingStyle> = {
  0: "Linear",
  1: "Constant",
  2: "Elastic",
  3: "Cubic",
  4: "Bounce",
};

const ROBLOX_DIR_BY_ID: Record<number, EasingDirection> = {
  0: "In",
  1: "Out",
  2: "InOut",
};

const VALID_MARKER_KINDS = new Set<MarkerKind>([
  "windup",
  "active",
  "recovery",
  "footstep",
  "hit",
  "custom",
]);

function unescapeXml(s: string): string {
  return s
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

function readXmlTag(xml: string, tag: string, nameAttr?: string): string | null {
  const re = nameAttr
    ? new RegExp(`<${tag}\\s+name="${nameAttr}">([\\s\\S]*?)<\\/${tag}>`)
    : new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`);
  const m = xml.match(re);
  return m ? m[1] : null;
}

/** Exact Motor6D C0/C1 rotation offset matching CharacterRig.luau */
export function getConventionRotQuat(conv: "root" | "left" | "right" | "none"): Quat {
  if (conv === "root") return quatFromEulerXYZDeg([-90, 0, 180]);
  if (conv === "left") return quatFromEulerXYZDeg([0, -90, 0]);
  if (conv === "right") return quatFromEulerXYZDeg([0, 90, 0]);
  return [0, 0, 0, 1];
}

/** Extracts normalized quaternion from 9 rotation floats starting at `offset` in a row-major CFrame array. */
export function quatFromMotorMatrix(m: number[], offset = 0): Quat {
  const r00 = m[offset], r01 = m[offset + 1], r02 = m[offset + 2];
  const r10 = m[offset + 3], r11 = m[offset + 4], r12 = m[offset + 5];
  const r20 = m[offset + 6], r21 = m[offset + 7], r22 = m[offset + 8];
  const trace = r00 + r11 + r22;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1);
    return quatNorm([(r21 - r12) * s, (r02 - r20) * s, (r10 - r01) * s, 0.25 / s]);
  }
  if (r00 > r11 && r00 > r22) {
    const s = 2 * Math.sqrt(1 + r00 - r11 - r22);
    return quatNorm([0.25 * s, (r01 + r10) / s, (r02 + r20) / s, (r21 - r12) / s]);
  }
  if (r11 > r22) {
    const s = 2 * Math.sqrt(1 + r11 - r00 - r22);
    return quatNorm([(r01 + r10) / s, 0.25 * s, (r12 + r21) / s, (r02 - r20) / s]);
  }
  const s = 2 * Math.sqrt(1 + r22 - r00 - r11);
  return quatNorm([(r02 + r20) / s, (r12 + r21) / s, 0.25 * s, (r10 - r01) / s]);
}

/** Converts Motor6D.Transform local (pos, quat) back into Studio torso-space pos/EulerXYZ. */
export function fromMotor6DTransform(joint: JointName, rawPos: Vec3, qJoint: Quat): { pos: Vec3; rotDeg: Vec3 } {
  const desc = R6_JOINTS[joint];
  const r0 = desc && joint !== "HumanoidRootPart"
    ? getConventionRotQuat(desc.motorRotConvention)
    : ([0, 0, 0, 1] as Quat);
  const qTorso = quatNorm(quatMul(quatMul(r0, qJoint), quatConjugate(r0)));
  const posTorso = quatRotateVec3(r0, rawPos);
  const rotDeg = eulerXYZDegFromQuat(qTorso);
  return {
    pos: round3(posTorso),
    rotDeg: [
      Math.round(rotDeg[0] * 100) / 100,
      Math.round(rotDeg[1] * 100) / 100,
      Math.round(rotDeg[2] * 100) / 100,
    ],
  };
}

/** Parses a Roblox XML KeyframeSequence (.rbxmx) string into a normalized 60fps RigClip. */
export function parseRbxmxToClip(xmlText: string, clipName?: string): RigClip {
  const seqMatch = xmlText.match(/<Item\s+class="KeyframeSequence"[^>]*>\s*<Properties>([\s\S]*?)<\/Properties>/);
  if (!seqMatch) {
    throw new Error("Invalid .rbxmx file: missing KeyframeSequence");
  }
  const seqProps = seqMatch[1];
  const seqNameRaw = readXmlTag(seqProps, "string", "Name");
  const loopRaw = readXmlTag(seqProps, "bool", "Loop");
  const loop = loopRaw === "true";

  interface RawPoseSample {
    frame: number;
    pos: Vec3;
    rotDeg: Vec3;
    outEasing: EasingStyle;
    outDir: EasingDirection;
  }

  const rawTracks: Partial<Record<JointName, RawPoseSample[]>> = {};
  const markers: CombatMarker[] = [];
  const markerSeen = new Set<string>();
  let maxFrame = 0;

  const kfBlocks = xmlText.split(/<Item\s+class="Keyframe"[^>]*>/).slice(1);
  if (kfBlocks.length === 0) {
    throw new Error("Invalid .rbxmx file: KeyframeSequence contains no Keyframe items");
  }

  const cfNum = (cfXml: string, tag: string): number => {
    const raw = readXmlTag(cfXml, tag);
    return raw !== null ? parseFloat(raw) || 0 : 0;
  };

  for (const block of kfBlocks) {
    const timeRaw = readXmlTag(block, "float", "Time");
    const frame = Math.max(0, Math.round((timeRaw ? parseFloat(timeRaw) || 0 : 0) * 60));
    if (frame > maxFrame) maxFrame = frame;

    const markerRegex = /<Item\s+class="KeyframeMarker"[^>]*>\s*<Properties>([\s\S]*?)<\/Properties>/g;
    let mMatch: RegExpExecArray | null;
    while ((mMatch = markerRegex.exec(block)) !== null) {
      const mProps = mMatch[1];
      const labelRaw = readXmlTag(mProps, "string", "Name");
      const valRaw = readXmlTag(mProps, "string", "Value");
      if (!labelRaw) continue;
      const label = unescapeXml(labelRaw).trim();
      const val = valRaw ? unescapeXml(valRaw).trim() : "custom";
      if (label.startsWith("FX:") && val.startsWith("kind=")) continue;
      const key = `${frame}:${label}`;
      if (markerSeen.has(key)) continue;
      markerSeen.add(key);
      markers.push({
        frame,
        label,
        kind: VALID_MARKER_KINDS.has(val as MarkerKind) ? (val as MarkerKind) : "custom",
      });
    }

    const poseRegex = /<Item\s+class="Pose"[^>]*>\s*<Properties>([\s\S]*?)<\/Properties>/g;
    let pMatch: RegExpExecArray | null;
    while ((pMatch = poseRegex.exec(block)) !== null) {
      const pProps = pMatch[1];
      const nameRaw = readXmlTag(pProps, "string", "Name");
      if (!nameRaw) continue;
      const joint = unescapeXml(nameRaw) as JointName;
      if (!R6_JOINTS[joint] || joint === "HumanoidRootPart") continue;

      const weightRaw = readXmlTag(pProps, "float", "Weight");
      if (weightRaw !== null && parseFloat(weightRaw) === 0) continue;

      const cfXml = readXmlTag(pProps, "CoordinateFrame", "CFrame");
      if (!cfXml) continue;

      const rawPos: Vec3 = [cfNum(cfXml, "X"), cfNum(cfXml, "Y"), cfNum(cfXml, "Z")];
      const mat = [
        cfNum(cfXml, "R00"), cfNum(cfXml, "R01"), cfNum(cfXml, "R02"),
        cfNum(cfXml, "R10"), cfNum(cfXml, "R11"), cfNum(cfXml, "R12"),
        cfNum(cfXml, "R20"), cfNum(cfXml, "R21"), cfNum(cfXml, "R22"),
      ];
      const qJoint = quatFromMotorMatrix(mat, 0);
      const { pos, rotDeg } = fromMotor6DTransform(joint, rawPos, qJoint);

      const styleRaw = readXmlTag(pProps, "token", "EasingStyle");
      const dirRaw = readXmlTag(pProps, "token", "EasingDirection");
      const outEasing = ROBLOX_EASING_BY_ID[styleRaw !== null ? parseInt(styleRaw, 10) : 0] ?? "Linear";
      const outDir = ROBLOX_DIR_BY_ID[dirRaw !== null ? parseInt(dirRaw, 10) : 1] ?? "Out";

      (rawTracks[joint] ??= []).push({ frame, pos, rotDeg, outEasing, outDir });
    }
  }

  const durationFrames = Math.max(1, maxFrame);
  const tracks: Partial<Record<JointName, Keyframe[]>> = {};

  for (const joint of Object.keys(rawTracks) as JointName[]) {
    const byFrame = new Map<number, RawPoseSample>();
    for (const s of rawTracks[joint] ?? []) {
      byFrame.set(s.frame, s);
    }
    const sorted = [...byFrame.values()].sort((a, b) => a.frame - b.frame);
    if (sorted.length === 0) continue;

    const wrapLast = loop && sorted.length > 1 && durationFrames > sorted[sorted.length - 1].frame;
    tracks[joint] = sorted.map((sample, idx) => {
      const prev = idx > 0 ? sorted[idx - 1] : wrapLast ? sorted[sorted.length - 1] : null;
      return {
        frame: sample.frame,
        pos: sample.pos,
        rotDeg: sample.rotDeg,
        easing: prev ? prev.outEasing : "Linear",
        direction: prev ? prev.outDir : "Out",
      };
    });
  }

  return {
    version: 1,
    name: clipName ?? (seqNameRaw ? unescapeXml(seqNameRaw) : "imported"),
    rig: "R6",
    fps: 60,
    durationFrames,
    loop,
    tracks,
    markers,
  };
}

/** Computes Motor6D.Transform CFrame (pos + quat) from intuitive torso-space offset/EulerXYZ. */
function toMotor6DTransform(joint: JointName, pos: Vec3, rotDeg: Vec3): { pos: Vec3; quat: Quat } {
  const desc = R6_JOINTS[joint];
  const r0 = getConventionRotQuat(desc.motorRotConvention);
  const r1 = r0;
  const torsoSpaceRot = quatFromEulerXYZDeg(rotDeg);
  const rotJoint = quatMul(quatMul(quatConjugate(r0), torsoSpaceRot), r1);
  const localPos = quatRotateVec3(quatConjugate(r0), pos);
  return { pos: localPos, quat: rotJoint };
}

function collectClipFrames(clip: RigClip, mode: "none" | "spline" | "nonNativeRoblox"): number[] {
  const allFramesSet = new Set<number>([0, clip.durationFrames]);
  for (const kfs of Object.values(clip.tracks)) {
    if (!kfs) continue;
    for (const k of kfs) allFramesSet.add(k.frame);
  }
  for (const m of clip.markers ?? []) {
    if (m.frame >= 0 && m.frame <= clip.durationFrames) allFramesSet.add(m.frame);
  }
  for (const fx of clip.fx ?? []) {
    if (fx.frame >= 0 && fx.frame <= clip.durationFrames) allFramesSet.add(fx.frame);
  }
  if (mode === "none") {
    return [...allFramesSet].sort((a, b) => a - b);
  }

  const nativeRobloxStyles = new Set<EasingStyle>(["Linear", "Constant", "Elastic", "Cubic", "Bounce"]);
  const base = [...allFramesSet].sort((a, b) => a - b);
  for (let i = 0; i < base.length - 1; i++) {
    const fA = base[i];
    const fB = base[i + 1];
    if (fB - fA <= 1) continue;
    let fineStep = false;
    const needsBake = R6_HIERARCHY_ORDER.some((joint) => {
      const kfs = clip.tracks[joint];
      if (!kfs || kfs.length < 2) return false;
      const sorted = [...kfs].sort((a, b) => a.frame - b.frame);
      const next = sorted.find((k) => k.frame >= fB);
      if (!next || next.easing === "Constant") return false;
      const prev = [...sorted].reverse().find((k) => k.frame <= fA);
      const isSpline =
        next.easing === "Spline" ||
        next.easing === "Bezier" ||
        Boolean(next.pathMode && next.pathMode !== "auto");
      const isNonNative = !nativeRobloxStyles.has(next.easing);
      const isSplitByOtherTrack = Boolean(prev) && (prev!.frame < fA || next.frame > fB) && next.easing !== "Linear";
      const match =
        mode === "spline"
          ? isSpline || isSplitByOtherTrack
          : isSpline || isNonNative || isSplitByOtherTrack;
      if (match && (isSpline || isSplitByOtherTrack)) fineStep = true;
      return match;
    });
    if (needsBake) {
      const step = fineStep && fB - fA <= 48 ? 1 : 2;
      for (let f = fA + 1; f < fB; f += step) {
        allFramesSet.add(f);
      }
    }
  }
  return [...allFramesSet].sort((a, b) => a - b);
}

/** Looks up the easing applied on segment leaving `frame` -> next keyframe (Moon Animator stores easing on dest keyframe B). */
function getOutgoingEasing(
  kfs: Keyframe[] | undefined,
  frame: number
): { easing: EasingStyle; direction: EasingDirection } {
  if (!kfs || kfs.length === 0) return { easing: "Linear", direction: "Out" };
  const sorted = [...kfs].sort((a, b) => a.frame - b.frame);
  const next = sorted.find((k) => k.frame > frame);
  if (next) return { easing: next.easing, direction: next.direction };
  const exact = sorted.find((k) => k.frame === frame);
  return { easing: exact?.easing ?? "Linear", direction: exact?.direction ?? "Out" };
}

/** Compiles clip into a self-contained `--!strict` Luau module with ready-to-call `Sample` and `ApplyToR6` helpers. */
export function exportClipToLuau(clip: RigClip): string {
  const safeIdent = clip.name.replace(/[^a-zA-Z0-9_]/g, "_").replace(/^(\d)/, "_$1") || "Clip";
  const frames = collectClipFrames(clip, "spline");

  const lines: string[] = [];
  lines.push("--!strict");
  lines.push(`-- Generated by R6 Motion Studio (${clip.fps} FPS, ${clip.durationFrames} frames)`);
  lines.push("-- Self-contained Roblox R6 clip module: drop into ReplicatedStorage and call Clip.ApplyToR6(char, t)");
  lines.push("");
  lines.push("export type JointPoseEntry = {");
  lines.push("\tPos: Vector3,");
  lines.push("\tRot: CFrame,");
  lines.push("\tEasing: string,");
  lines.push("\tDirection: string,");
  lines.push("}");
  lines.push("");
  lines.push("export type KeyframeRow = {");
  lines.push("\tFrame: number,");
  lines.push("\tTime: number,");
  lines.push("\tJoints: { [string]: JointPoseEntry },");
  lines.push("}");
  lines.push("");
  lines.push(`local ${safeIdent} = {`);
  lines.push(`\tName = ${JSON.stringify(clip.name)},`);
  lines.push(`\tFPS = ${clip.fps},`);
  lines.push(`\tDurationFrames = ${clip.durationFrames},`);
  lines.push(`\tDurationSec = ${Math.round((clip.durationFrames / clip.fps) * 10000) / 10000},`);
  lines.push(`\tLoop = ${clip.loop ? "true" : "false"},`);

  if (clip.markers && clip.markers.length > 0) {
    lines.push("\tMarkers = {");
    for (const m of clip.markers) {
      lines.push(
        `\t\t{ Frame = ${m.frame}, Time = ${Math.round((m.frame / clip.fps) * 10000) / 10000}, Kind = ${JSON.stringify(m.kind)}, Label = ${JSON.stringify(m.label)} },`
      );
    }
    lines.push("\t},");
  } else {
    lines.push("\tMarkers = {},");
  }

  if (clip.fx && clip.fx.length > 0) {
    lines.push("\tFX = {");
    for (const fx of clip.fx) {
      const startSec = Math.round((fx.frame / clip.fps) * 10000) / 10000;
      const durSec = Math.round((Math.max(1, fx.durationFrames) / clip.fps) * 10000) / 10000;
      const off = fx.offset ?? [0, 0, 0];
      const rot = fx.rotDeg ?? [0, 0, 0];
      lines.push(
        `\t\t{ Kind = ${JSON.stringify(fx.kind)}, Frame = ${fx.frame}, DurationFrames = ${Math.max(1, fx.durationFrames)}, Time = ${startSec}, DurationSec = ${durSec}, Label = ${JSON.stringify(fx.label ?? fx.kind)}, FlashMode = ${JSON.stringify(fx.flashMode ?? "bw_invert")}, PrimaryColor = ${JSON.stringify(fx.primaryColor ?? "#FFFFFF")}, SecondaryColor = ${JSON.stringify(fx.secondaryColor ?? "#06070A")}, SpeedLines = ${fx.speedLines ? "true" : "false"}, Joint = ${JSON.stringify(fx.joint ?? "Torso")}, Offset = Vector3.new(${off[0]}, ${off[1]}, ${off[2]}), RotDeg = Vector3.new(${rot[0]}, ${rot[1]}, ${rot[2]}), Radius = ${fx.radius ?? 2.4}, ArcDeg = ${fx.arcDeg ?? 145}, Thickness = ${fx.thickness ?? 0.32}, Intensity = ${fx.intensity ?? 1}, FovDelta = ${fx.fovDelta ?? 0}, Shake = ${fx.shake ?? 0}, RollDeg = ${fx.rollDeg ?? 0} },`
      );
    }
    lines.push("\t},");
  } else {
    lines.push("\tFX = {},");
  }

  lines.push("\tKeyframes = {");
  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i];
    const prevFrame = i > 0 ? frames[i - 1] : 0;
    const pose = evaluateClipPose(clip, frame);
    lines.push("\t\t{");
    lines.push(`\t\t\tFrame = ${frame},`);
    lines.push(`\t\t\tTime = ${Math.round((frame / clip.fps) * 10000) / 10000},`);
    lines.push("\t\t\tJoints = {");
    for (const joint of R6_HIERARCHY_ORDER) {
      const kfs = clip.tracks[joint];
      const sorted = kfs ? [...kfs].sort((a, b) => a.frame - b.frame) : [];
      const exactKf = sorted.find((k) => k.frame === frame);
      const nextOrExact = sorted.find((k) => k.frame >= frame);
      const prevKfOnTrack = [...sorted].reverse().find((k) => k.frame <= prevFrame);
      const spanIsExact =
        Boolean(exactKf) &&
        Boolean(prevKfOnTrack) &&
        prevKfOnTrack!.frame === prevFrame;
      const val = pose[joint];
      const isConstantDest = exactKf?.easing === "Constant";
      let easing: EasingStyle = "Linear";
      let dir: EasingDirection = "Out";
      if (isConstantDest) {
        easing = "Constant";
        dir = exactKf.direction;
      } else if (spanIsExact && exactKf && exactKf.easing !== "Spline") {
        easing = exactKf.easing;
        dir = exactKf.direction;
      } else if (nextOrExact && nextOrExact.easing !== "Spline") {
        easing = "Linear";
        dir = nextOrExact.direction;
      }
      const px = Math.round(val.pos[0] * 10000) / 10000;
      const py = Math.round(val.pos[1] * 10000) / 10000;
      const pz = Math.round(val.pos[2] * 10000) / 10000;
      const rx = toRad(val.rotDeg[0]);
      const ry = toRad(val.rotDeg[1]);
      const rz = toRad(val.rotDeg[2]);
      lines.push(
        `\t\t\t\t[${JSON.stringify(joint)}] = { Pos = Vector3.new(${px}, ${py}, ${pz}), Rot = CFrame.Angles(${rx}, ${ry}, ${rz}), Easing = ${JSON.stringify(easing)}, Direction = ${JSON.stringify(dir)} },`
      );
    }
    lines.push("\t\t\t},");
    lines.push("\t\t},");
  }
  lines.push("\t} :: { KeyframeRow },");
  lines.push("}");
  lines.push("");
  lines.push("local JOINT_MOTORS: { [string]: string } = {");
  lines.push('\t["Torso"] = "RootJoint",');
  lines.push('\t["Head"] = "Neck",');
  lines.push('\t["Left Arm"] = "Left Shoulder",');
  lines.push('\t["Right Arm"] = "Right Shoulder",');
  lines.push('\t["Left Leg"] = "Left Hip",');
  lines.push('\t["Right Leg"] = "Right Hip",');
  lines.push("}");
  lines.push("");
  lines.push("local function bounceOut(t: number): number");
  lines.push("\tif t < 1 / 2.75 then return 7.5625 * t * t");
  lines.push("\telseif t < 2 / 2.75 then local x = t - 1.5 / 2.75; return 7.5625 * x * x + 0.75");
  lines.push("\telseif t < 2.5 / 2.75 then local x = t - 2.25 / 2.75; return 7.5625 * x * x + 0.9375");
  lines.push("\telse local x = t - 2.625 / 2.75; return 7.5625 * x * x + 0.984375 end");
  lines.push("end");
  lines.push("");
  lines.push("local function easeIn(style: string, t: number): number");
  lines.push('\tif style == "Constant" then return if t >= 1 then 1 else 0 end');
  lines.push('\tif style == "Sine" then return 1 - math.cos(t * math.pi * 0.5) end');
  lines.push('\tif style == "Quad" then return t * t end');
  lines.push('\tif style == "Cubic" then return t * t * t end');
  lines.push('\tif style == "Quart" then return t * t * t * t end');
  lines.push('\tif style == "Back" then return 2.70158 * t * t * t - 1.70158 * t * t end');
  lines.push('\tif style == "Bounce" then return 1 - bounceOut(1 - t) end');
  lines.push('\tif style == "Elastic" then');
  lines.push("\t\tif t <= 0 or t >= 1 then return t end");
  lines.push("\t\treturn -math.pow(2, 10 * t - 10) * math.sin((t * 10 - 10.75) * ((2 * math.pi) / 3))");
  lines.push("\tend");
  lines.push("\treturn t");
  lines.push("end");
  lines.push("");
  lines.push("local function evalAlpha(style: string, dir: string, alpha: number): number");
  lines.push("\tlocal t = math.clamp(alpha, 0, 1)");
  lines.push('\tif style == "Linear" then return t end');
  lines.push('\tif style == "Spline" then return t * t * (3 - 2 * t) end');
  lines.push('\tif style == "Constant" then return if t >= 1 then 1 else 0 end');
  lines.push('\tif dir == "In" then return easeIn(style, t) end');
  lines.push('\tif dir == "Out" then return 1 - easeIn(style, 1 - t) end');
  lines.push("\tif t < 0.5 then return 0.5 * easeIn(style, t * 2) end");
  lines.push("\treturn 1 - 0.5 * easeIn(style, 2 - t * 2)");
  lines.push("end");
  lines.push("");
  lines.push(`function ${safeIdent}.Sample(timeSec: number): { [string]: CFrame }`);
  lines.push(`\tlocal kfs = ${safeIdent}.Keyframes`);
  lines.push(`\tlocal dur = math.max(0.0001, ${safeIdent}.DurationSec)`);
  lines.push(`\tlocal t = if ${safeIdent}.Loop then (timeSec % dur) else math.clamp(timeSec, 0, dur)`);
  lines.push("\tlocal idxA, idxB = 1, #kfs");
  lines.push("\tfor i = 1, #kfs - 1 do");
  lines.push("\t\tif t >= kfs[i].Time and t <= kfs[i + 1].Time then");
  lines.push("\t\t\tidxA, idxB = i, i + 1");
  lines.push("\t\t\tbreak");
  lines.push("\t\tend");
  lines.push("\tend");
  lines.push("\tlocal rowA, rowB = kfs[idxA], kfs[idxB]");
  lines.push("\tlocal span = rowB.Time - rowA.Time");
  lines.push("\tlocal raw = if span > 1e-5 then (t - rowA.Time) / span else 1");
  lines.push("\tlocal out: { [string]: CFrame } = {}");
  lines.push("\tfor joint, entryB in rowB.Joints do");
  lines.push("\t\tlocal entryA = rowA.Joints[joint] or entryB");
  lines.push("\t\tlocal a = evalAlpha(entryB.Easing, entryB.Direction, raw)");
  lines.push("\t\tlocal cfA = CFrame.new(entryA.Pos) * entryA.Rot");
  lines.push("\t\tlocal cfB = CFrame.new(entryB.Pos) * entryB.Rot");
  lines.push("\t\tout[joint] = cfA:Lerp(cfB, a)");
  lines.push("\tend");
  lines.push("\treturn out");
  lines.push("end");
  lines.push("");
  lines.push(`function ${safeIdent}.ApplyToR6(character: Model, timeSec: number, weight: number?)`);
  lines.push("\tlocal w = math.clamp(weight or 1, 0, 1)");
  lines.push("\tlocal root = character:FindFirstChild(\"HumanoidRootPart\")");
  lines.push("\tlocal torso = character:FindFirstChild(\"Torso\")");
  lines.push("\tif not root or not torso then return end");
  lines.push(`\tlocal poses = ${safeIdent}.Sample(timeSec)`);
  lines.push("\tfor jointName, motorName in JOINT_MOTORS do");
  lines.push('\t\tlocal parent = if jointName == "Torso" then root else torso');
  lines.push("\t\tlocal motor = parent:FindFirstChild(motorName)");
  lines.push('\t\tlocal poseCf = poses[jointName]');
  lines.push('\t\tif motor and motor:IsA("Motor6D") and poseCf then');
  lines.push("\t\t\tlocal r0 = motor.C0.Rotation");
  lines.push("\t\t\tlocal r1 = motor.C1.Rotation");
  lines.push("\t\t\tlocal rotJoint = r0:Inverse() * poseCf.Rotation * r1");
  lines.push("\t\t\tlocal desired = CFrame.new(r0:VectorToObjectSpace(poseCf.Position)) * rotJoint");
  lines.push("\t\t\tif w >= 0.9999 then");
  lines.push("\t\t\t\tmotor.Transform = desired");
  lines.push("\t\t\telse");
  lines.push("\t\t\t\tmotor.Transform = motor.Transform:Lerp(desired, w)");
  lines.push("\t\t\tend");
  lines.push("\t\tend");
  lines.push("\tend");
  lines.push("end");
  lines.push("");
  lines.push(`function ${safeIdent}.SampleFX(timeSec: number): { any }
\tlocal dur = math.max(0.0001, ${safeIdent}.DurationSec)
\tlocal t = if ${safeIdent}.Loop then (timeSec % dur) else math.clamp(timeSec, 0, dur)
\tlocal active = {}
\tfor _, fx in ${safeIdent}.FX do
\t\tif t >= fx.Time and t < (fx.Time + fx.DurationSec) then
\t\t\ttable.insert(active, fx)
\t\tend
\tend
\treturn active
end

return ${safeIdent}`);
  return lines.join("\n") + "\n";
}

/** Builds uncompressed JSON payload matching Blender R6 (1).rbxanim native schema. */
export function buildRbxanimJson(clip: RigClip): {
  t: number;
  kfs: Array<{ t: number; kf: Record<string, [number[], string, string]> }>;
} {
  const frames = collectClipFrames(clip, "spline");

  const kfs = frames.map((frame, i) => {
    const pose = evaluateClipPose(clip, frame);
    const nextFrame = i + 1 < frames.length ? frames[i + 1] : frame;
    const kfMap: Record<string, [number[], string, string]> = {};
    for (const joint of R6_HIERARCHY_ORDER) {
      const val = pose[joint];
      const sorted = clip.tracks[joint] ? [...clip.tracks[joint]!].sort((a, b) => a.frame - b.frame) : [];
      const exactHere = sorted.find((k) => k.frame === frame);
      const nextKf = sorted.find((k) => k.frame > frame);
      const isExactSpan = Boolean(exactHere) && (!nextKf || nextKf.frame === nextFrame);
      const outCurve = getOutgoingEasing(sorted, frame);
      const easing =
        outCurve.easing === "Constant"
          ? "Constant"
          : outCurve.easing === "Spline" || outCurve.easing === "Bezier" || !isExactSpan || nextFrame - frame <= 2
            ? "Linear"
            : outCurve.easing;
      const dir = outCurve.direction;
      if (joint === "HumanoidRootPart") {
        const cf = toRobloxCFrameArray(val.pos, quatFromEulerXYZDeg(val.rotDeg));
        kfMap[joint] = [cf, easing, dir];
      } else {
        const m6d = toMotor6DTransform(joint, val.pos, val.rotDeg);
        kfMap[joint] = [toRobloxCFrameArray(m6d.pos, m6d.quat), easing, dir];
      }
    }
    return {
      t: Math.round((frame / clip.fps) * 100000) / 100000,
      kf: kfMap,
    };
  });

  return {
    t: Math.round((clip.durationFrames / clip.fps) * 100000) / 100000,
    kfs,
  };
}

function escapeXml(str: string): string {
  return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function mapRobloxEasingStyleId(style: EasingStyle): number {
  switch (style) {
    case "Linear":
      return 0;
    case "Constant":
      return 1;
    case "Elastic":
      return 2;
    case "Cubic":
      return 3;
    case "Bounce":
      return 4;
    default:
      return 0; // Sub-sampled non-native curves export accurately as dense Linear spans
  }
}

function mapRobloxEasingDirId(dir: EasingDirection): number {
  return dir === "In" ? 0 : dir === "Out" ? 1 : 2;
}

/** Compiles clip into a Roblox XML KeyframeSequence (.rbxmx) with faithful baked non-native curves and KeyframeMarkers. */
export function exportClipToRbxmx(clip: RigClip): string {
  const frames = collectClipFrames(clip, "nonNativeRoblox");
  const nativeRobloxStyles = new Set<EasingStyle>(["Linear", "Constant", "Elastic", "Cubic", "Bounce"]);

  const out: string[] = [
    '<roblox xmlns:xmime="http://www.roblox.com/2005/05/xmlmime" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:noNamespaceSchemaLocation="http://www.roblox.com/roblox.xsd" version="4">',
    "\t<External>null</External>",
    "\t<External>nil</External>",
    '\t<Item class="KeyframeSequence" referent="RBX0">',
    "\t\t<Properties>",
    `\t\t\t<string name="Name">${escapeXml(clip.name)}</string>`,
    `\t\t\t<bool name="Loop">${clip.loop ? "true" : "false"}</bool>`,
    '\t\t\t<token name="Priority">2</token>',
    "\t\t</Properties>",
  ];

  let refId = 1;
  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i];
    const nextFrame = i + 1 < frames.length ? frames[i + 1] : frame;
    const pose = evaluateClipPose(clip, frame);
    const timeSec = Math.round((frame / clip.fps) * 100000) / 100000;
    const hrp = pose.HumanoidRootPart;
    const hrpCf = toRobloxCFrameArray(hrp.pos, quatFromEulerXYZDeg(hrp.rotDeg));

    out.push(`\t\t<Item class="Keyframe" referent="RBX${refId++}">`);
    out.push("\t\t\t<Properties>");
    out.push(`\t\t\t\t<string name="Name">KF_${frame}</string>`);
    out.push(`\t\t\t\t<float name="Time">${timeSec}</float>`);
    out.push("\t\t\t</Properties>");

    // Emit native Roblox KeyframeMarker events matching frame
    for (const m of clip.markers ?? []) {
      if (m.frame === frame) {
        out.push(`\t\t\t<Item class="KeyframeMarker" referent="RBX${refId++}">`);
        out.push("\t\t\t\t<Properties>");
        out.push(`\t\t\t\t\t<string name="Name">${escapeXml(m.label)}</string>`);
        out.push(`\t\t\t\t\t<string name="Value">${escapeXml(m.kind)}</string>`);
        out.push("\t\t\t\t</Properties>");
        out.push("\t\t\t</Item>");
      }
    }
    for (const fx of clip.fx ?? []) {
      if (fx.frame === frame) {
        const markerName = fx.label ?? `FX:${fx.kind}`;
        const markerVal = `kind=${fx.kind};dur=${Math.max(1, fx.durationFrames)};fov=${fx.fovDelta ?? 0};shake=${fx.shake ?? 0}`;
        out.push(`\t\t\t<Item class="KeyframeMarker" referent="RBX${refId++}">`);
        out.push("\t\t\t\t<Properties>");
        out.push(`\t\t\t\t\t<string name="Name">${escapeXml(markerName)}</string>`);
        out.push(`\t\t\t\t\t<string name="Value">${escapeXml(markerVal)}</string>`);
        out.push("\t\t\t\t</Properties>");
        out.push("\t\t\t</Item>");
      }
    }

    const resolveSegmentCurve = (partName: JointName): { style: EasingStyle; dir: EasingDirection } => {
      const kfs = clip.tracks[partName];
      const sorted = kfs ? [...kfs].sort((a, b) => a.frame - b.frame) : [];
      const outgoing = getOutgoingEasing(sorted, frame);
      if (outgoing.easing === "Constant") {
        return { style: "Constant", dir: outgoing.direction };
      }
      const exactHere = sorted.find((k) => k.frame === frame);
      const nextKf = sorted.find((k) => k.frame > frame);
      const isExactSpan = Boolean(exactHere) && (!nextKf || nextKf.frame === nextFrame);
      if (nextFrame > frame && (!isExactSpan || !nativeRobloxStyles.has(outgoing.easing))) {
        return { style: "Linear", dir: "Out" };
      }
      return { style: outgoing.easing, dir: outgoing.direction };
    };

    const emitPoseTag = (
      partName: JointName,
      cfArr: number[],
      weight: number,
      style: EasingStyle,
      dir: EasingDirection,
      indent: string,
      children: string[] = []
    ) => {
      out.push(`${indent}<Item class="Pose" referent="RBX${refId++}">`);
      out.push(`${indent}\t<Properties>`);
      out.push(`${indent}\t\t<string name="Name">${escapeXml(partName)}</string>`);
      out.push(`${indent}\t\t<float name="Weight">${weight}</float>`);
      out.push(`${indent}\t\t<token name="EasingStyle">${mapRobloxEasingStyleId(style)}</token>`);
      out.push(`${indent}\t\t<token name="EasingDirection">${mapRobloxEasingDirId(dir)}</token>`);
      out.push(`${indent}\t\t<CoordinateFrame name="CFrame">`);
      out.push(`${indent}\t\t\t<X>${cfArr[0]}</X><Y>${cfArr[1]}</Y><Z>${cfArr[2]}</Z>`);
      out.push(`${indent}\t\t\t<R00>${cfArr[3]}</R00><R01>${cfArr[4]}</R01><R02>${cfArr[5]}</R02>`);
      out.push(`${indent}\t\t\t<R10>${cfArr[6]}</R10><R11>${cfArr[7]}</R11><R12>${cfArr[8]}</R12>`);
      out.push(`${indent}\t\t\t<R20>${cfArr[9]}</R20><R21>${cfArr[10]}</R21><R22>${cfArr[11]}</R22>`);
      out.push(`${indent}\t\t</CoordinateFrame>`);
      out.push(`${indent}\t</Properties>`);
      for (const c of children) out.push(c);
      out.push(`${indent}</Item>`);
    };

    const buildPoseLines = (partName: JointName, cfArr: number[], style: EasingStyle, dir: EasingDirection, indent: string, children: string[] = []): string[] => {
      const buf: string[] = [
        `${indent}<Item class="Pose" referent="RBX${refId++}">`,
        `${indent}\t<Properties>`,
        `${indent}\t\t<string name="Name">${escapeXml(partName)}</string>`,
        `${indent}\t\t<float name="Weight">1</float>`,
        `${indent}\t\t<token name="EasingStyle">${mapRobloxEasingStyleId(style)}</token>`,
        `${indent}\t\t<token name="EasingDirection">${mapRobloxEasingDirId(dir)}</token>`,
        `${indent}\t\t<CoordinateFrame name="CFrame">`,
        `${indent}\t\t\t<X>${cfArr[0]}</X><Y>${cfArr[1]}</Y><Z>${cfArr[2]}</Z>`,
        `${indent}\t\t\t<R00>${cfArr[3]}</R00><R01>${cfArr[4]}</R01><R02>${cfArr[5]}</R02>`,
        `${indent}\t\t\t<R10>${cfArr[6]}</R10><R11>${cfArr[7]}</R11><R12>${cfArr[8]}</R12>`,
        `${indent}\t\t\t<R20>${cfArr[9]}</R20><R21>${cfArr[10]}</R21><R22>${cfArr[11]}</R22>`,
        `${indent}\t\t</CoordinateFrame>`,
        `${indent}\t</Properties>`,
        ...children,
        `${indent}</Item>`,
      ];
      return buf;
    };

    const leafLines = (partName: JointName): string[] => {
      const m6d = toMotor6DTransform(partName, pose[partName].pos, pose[partName].rotDeg);
      const cf = toRobloxCFrameArray(m6d.pos, m6d.quat);
      const c = resolveSegmentCurve(partName);
      return buildPoseLines(partName, cf, c.style, c.dir, "\t\t\t\t\t");
    };

    const torsoChildren = [
      ...leafLines("Head"),
      ...leafLines("Left Arm"),
      ...leafLines("Right Arm"),
      ...leafLines("Left Leg"),
      ...leafLines("Right Leg"),
    ];

    const torsoCurve = resolveSegmentCurve("Torso");
    const torsoM6d = toMotor6DTransform("Torso", pose.Torso.pos, pose.Torso.rotDeg);
    const torsoCf = toRobloxCFrameArray(torsoM6d.pos, torsoM6d.quat);
    const torsoBlock = buildPoseLines("Torso", torsoCf, torsoCurve.style, torsoCurve.dir, "\t\t\t\t", torsoChildren);

    const hrpCurve = resolveSegmentCurve("HumanoidRootPart");
    emitPoseTag("HumanoidRootPart", hrpCf, 1, hrpCurve.style, hrpCurve.dir, "\t\t\t", torsoBlock);
    out.push("\t\t</Item>");
  }

  out.push("\t</Item>");
  out.push("</roblox>");
  return out.join("\n") + "\n";
}

/** Upserts a pose at `frame` across specified tracks (or all 7 joints). */
export function upsertClipPose(
  clip: RigClip,
  frame: number,
  pose: Record<JointName, { pos: Vec3; rotDeg: Vec3 }>,
  easing: EasingStyle = "Sine",
  direction: EasingDirection = "Out",
  joints: JointName[] = R6_HIERARCHY_ORDER
): RigClip {
  const nextTracks: Partial<Record<JointName, Keyframe[]>> = { ...clip.tracks };
  for (const joint of joints) {
    const val = pose[joint];
    const list = [...(nextTracks[joint] ?? [])];
    const idx = list.findIndex((k) => k.frame === frame);
    const entry: Keyframe = {
      frame,
      pos: val.pos[0] !== 0 || val.pos[1] !== 0 || val.pos[2] !== 0 ? [...val.pos] : undefined,
      rotDeg: [...val.rotDeg],
      easing,
      direction,
    };
    if (idx >= 0) list[idx] = entry;
    else list.push(entry);
    list.sort((a, b) => a.frame - b.frame);
    nextTracks[joint] = list;
  }
  return {
    ...clip,
    durationFrames: Math.max(clip.durationFrames, frame),
    tracks: nextTracks,
    updatedAt: new Date().toISOString(),
  };
}
