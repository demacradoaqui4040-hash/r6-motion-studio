import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { upsertClipPose } from "../shared/exporters.js";
import {
  completeMirrorCycleLR,
  detectSelfCollisions,
  evaluateClipPose,
  evaluateFK,
  simplifyTrackToBezier,
  stabilizeHeadAcrossClip,
} from "../shared/kinematics.js";
import { R6_HIERARCHY_ORDER } from "../shared/rigSchema.js";
import { analyzeClipTelemetry, formatTelemetryForAI } from "../shared/telemetry.js";
import type { JointName, Keyframe, PoseValues, RigClip, Vec3 } from "../shared/types.js";
import {
  PROJECTS_DIR,
  STUDIO_ROOT,
  createClipSnapshot,
  getActiveProjectId,
  readClip,
  sanitizeClipName,
  writeClip,
} from "./clipStore.js";

const execFileAsync = promisify(execFile);

const REPO_ROOT = path.resolve(STUDIO_ROOT, "..", "..");
const REFERENCES_DIR = path.join(REPO_ROOT, "references");
const TRACKER_SCRIPT = path.join(STUDIO_ROOT, "scripts", "r6_video_tracker.py");
const ROTOSCOPE_DIR = path.join(PROJECTS_DIR, ".local", "rotoscope");

export type RotoscopeCameraPresetChoice =
  | "viewport"
  | "side_right"
  | "side_left"
  | "back"
  | "three_quarter_back"
  | "front";

export interface VideoPresetItem {
  id: string;
  label: string;
  videoPath: string;
  startSec: number;
  durationSec: number;
  fps: number;
  suggestedClip?: string;
  defaultCamera?: RotoscopeCameraPresetChoice;
}

export type LandmarkKey =
  | "head"
  | "neck"
  | "torso"
  | "leftShoulder"
  | "rightShoulder"
  | "leftHand"
  | "rightHand"
  | "leftHip"
  | "rightHip"
  | "leftFoot"
  | "rightFoot";

export interface RotoscopeFrameMeta {
  index: number;
  file: string;
  url: string;
  bbox: [number, number, number, number];
  contour: Array<[number, number]>;
  landmarks2d: Record<LandmarkKey, [number, number]>;
  confidences?: Partial<Record<LandmarkKey, number>>;
  handBlobs?: Array<[number, number, number]>;
}

export interface RotoscopeSession {
  id: string;
  fps: number;
  startSec: number;
  durationSec: number;
  frameCount: number;
  width: number;
  height: number;
  videoLabel: string;
  detectorSummary?: {
    hasHeadColor: boolean;
    hasHandColor: boolean;
    clipSpanPx: number;
  };
  frames: RotoscopeFrameMeta[];
}

export interface RotoscopeCameraSpec {
  position?: Vec3;
  target?: Vec3;
  fov?: number;
  yawDeg?: number;
  pitchDeg?: number;
  dist?: number;
  targetY?: number;
  fovDeg?: number;
}

export interface RotoscopeSolveRequest {
  camera?: RotoscopeCameraSpec;
  autoCamYaw?: boolean;
  pinsByFrame?: Record<string, Partial<Record<LandmarkKey, [number, number]>>>;
  propagatePins?: boolean;
  step?: number;
  solveFrames?: number[];
  targetClipName?: string;
  applyToClip?: boolean;
  isCycle?: boolean;
  groundClamp?: boolean;
  stabilizeHead?: boolean;
  simplifyTolDeg?: number;
  projectId?: string;
}

export interface RotoscopeSolvedFrame {
  frame: number;
  iou: number;
  camYawDeg: number;
  selfCollisions?: number;
  landmarks2d: Record<LandmarkKey, [number, number]>;
  projected2d: Record<LandmarkKey, [number, number]>;
  pose: PoseValues;
}

function sanitizeId(raw: string): string {
  const clean = raw.replace(/[^a-zA-Z0-9_-]/g, "");
  if (!clean) throw new Error("Invalid session id");
  return clean;
}

function resolveSessionDir(sessionId: string): string {
  const clean = sanitizeId(sessionId);
  const dir = path.resolve(ROTOSCOPE_DIR, clean);
  if (!dir.startsWith(path.resolve(ROTOSCOPE_DIR))) {
    throw new Error("Invalid session directory");
  }
  return dir;
}

function ensureInsideRepo(filePath: string): string {
  const abs = path.resolve(filePath);
  const rootAbs = path.resolve(REPO_ROOT);
  const rel = path.relative(rootAbs, abs);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error("Video path must reside inside workspace repository");
  }
  if (!fs.existsSync(abs)) {
    throw new Error(`Video file not found: ${filePath}`);
  }
  return abs;
}

function parseTimestampSec(ts?: string): number | null {
  if (!ts) return null;
  const parts = ts.split(":").map(Number);
  if (parts.some((n) => Number.isNaN(n))) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

export function listWorkspaceVideoPresets(): VideoPresetItem[] {
  const presets: VideoPresetItem[] = [];
  if (!fs.existsSync(REFERENCES_DIR)) return presets;

  const videoExts = new Set([".mp4", ".webm", ".mov", ".mkv"]);
  const walk = (dir: string) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else if (ent.isFile() && ent.name === "manifest.json") {
        try {
          const manifest = JSON.parse(fs.readFileSync(full, "utf8")) as {
            videoPath?: string;
            actionsFound?: Array<{
              slug?: string;
              title?: string;
              egoClipMatch?: string;
              fps?: number;
              durationFrames?: number;
              startTimestamp?: string;
              endTimestamp?: string;
            }>;
          };
          const fallbackVid = path.join(dir, "video.mp4");
          const vidPath = manifest.videoPath && fs.existsSync(manifest.videoPath)
            ? manifest.videoPath
            : fs.existsSync(fallbackVid)
              ? fallbackVid
              : null;
          if (!vidPath) continue;

          // Highlight direct side-view & back-view sprint PoC presets first
          const sprintAction = manifest.actionsFound?.find((a) => a.slug === "03_sprint");
          if (sprintAction) {
            presets.push({
              id: "sprint-perfil-poc",
              label: "03 · Sprint Rápido (Vista Perfil/Órbita)",
              videoPath: path.resolve(vidPath),
              startSec: 147.65,
              durationSec: 0.6,
              fps: 60,
              suggestedClip: "ego-sprint-roto",
              defaultCamera: "three_quarter_back",
            });
            presets.push({
              id: "sprint-espalda-poc",
              label: "03 · Sprint Rápido (Vista Espalda)",
              videoPath: path.resolve(vidPath),
              startSec: 147.15,
              durationSec: 0.6,
              fps: 60,
              suggestedClip: "ego-sprint-roto",
              defaultCamera: "back",
            });
          }

          for (const act of manifest.actionsFound ?? []) {
            const s = parseTimestampSec(act.startTimestamp);
            const e = parseTimestampSec(act.endTimestamp);
            if (s === null) continue;
            const dur = e !== null && e > s ? Math.min(1.5, Math.round((e - s) * 100) / 100) : 0.75;
            presets.push({
              id: act.slug || `${s}`,
              label: act.title || act.slug || `Clip ${act.startTimestamp}`,
              videoPath: path.resolve(vidPath),
              startSec: s,
              durationSec: dur,
              fps: act.fps || 60,
              suggestedClip: act.egoClipMatch ? `${act.egoClipMatch.split("/")[0].trim()}-roto` : undefined,
            });
          }
        } catch {
          // Ignore malformed manifest
        }
      } else if (ent.isFile() && videoExts.has(path.extname(ent.name).toLowerCase())) {
        const rel = path.relative(REFERENCES_DIR, full).replace(/\\/g, "/");
        if (!presets.some((p) => path.resolve(p.videoPath) === path.resolve(full))) {
          presets.push({
            id: `file-${rel}`,
            label: rel,
            videoPath: path.resolve(full),
            startSec: 0,
            durationSec: 0.6,
            fps: 60,
          });
        }
      }
    }
  };
  walk(REFERENCES_DIR);
  return presets;
}

function hydrateSessionUrls(sessionId: string, raw: Omit<RotoscopeSession, "id" | "videoLabel"> & { videoLabel?: string }): RotoscopeSession {
  return {
    id: sessionId,
    fps: raw.fps,
    startSec: raw.startSec,
    durationSec: raw.durationSec,
    frameCount: raw.frameCount,
    width: raw.width,
    height: raw.height,
    videoLabel: raw.videoLabel || "video",
    ...(raw.detectorSummary ? { detectorSummary: raw.detectorSummary } : {}),
    frames: (raw.frames ?? []).map((f) => ({
      index: f.index,
      file: f.file,
      url: `/api/rotoscope/sessions/${encodeURIComponent(sessionId)}/frames/${encodeURIComponent(f.file)}`,
      bbox: f.bbox,
      contour: f.contour,
      landmarks2d: f.landmarks2d,
      ...(f.confidences ? { confidences: f.confidences } : {}),
      ...(f.handBlobs ? { handBlobs: f.handBlobs } : {}),
    })),
  };
}

export async function extractRotoscopeSession(input: {
  videoPath?: string;
  fileName?: string;
  dataBase64?: string;
  startSec?: number;
  durationSec?: number;
  fps?: number;
  maxFrames?: number;
  roi?: [number, number, number, number];
}): Promise<RotoscopeSession> {
  if (!fs.existsSync(TRACKER_SCRIPT)) {
    throw new Error(`Python tracker script not found: ${TRACKER_SCRIPT}`);
  }
  const sessionId = `roto_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
  const sessionDir = resolveSessionDir(sessionId);
  fs.mkdirSync(sessionDir, { recursive: true });

  let resolvedVideoPath: string;
  let videoLabel: string;
  if (input.dataBase64) {
    const ext = path.extname(input.fileName || "upload.mp4") || ".mp4";
    resolvedVideoPath = path.join(sessionDir, `source${ext}`);
    fs.writeFileSync(resolvedVideoPath, Buffer.from(input.dataBase64, "base64"));
    videoLabel = input.fileName || `source${ext}`;
  } else if (input.videoPath) {
    resolvedVideoPath = ensureInsideRepo(input.videoPath);
    videoLabel = path.basename(resolvedVideoPath);
  } else {
    throw new Error("Provide either videoPath or dataBase64");
  }

  const startSec = Math.max(0, Number(input.startSec ?? 0));
  const durationSec = Math.max(0.1, Math.min(3.0, Number(input.durationSec ?? 0.6)));
  const fps = Math.max(12, Math.min(60, Math.round(Number(input.fps ?? 60))));
  const maxFrames = Math.max(2, Math.min(90, Math.round(Number(input.maxFrames ?? 60))));

  const pyArgs = [
    TRACKER_SCRIPT,
    "extract",
    "--video",
    resolvedVideoPath,
    "--start-sec",
    String(startSec),
    "--duration-sec",
    String(durationSec),
    "--fps",
    String(fps),
    "--max-frames",
    String(maxFrames),
    "--out-dir",
    sessionDir,
  ];
  if (input.roi && input.roi.length === 4) {
    pyArgs.push("--roi", input.roi.join(","));
  }

  const { stdout } = await execFileAsync("python", pyArgs, {
    cwd: STUDIO_ROOT,
    maxBuffer: 16 * 1024 * 1024,
  });

  const parsed = JSON.parse(stdout.trim()) as Omit<RotoscopeSession, "id" | "videoLabel">;
  const storedMeta = { ...parsed, videoLabel };
  fs.writeFileSync(path.join(sessionDir, "session.json"), JSON.stringify(storedMeta), "utf8");
  return hydrateSessionUrls(sessionId, storedMeta);
}

export function getRotoscopeSession(sessionId: string): RotoscopeSession | null {
  const sessionDir = resolveSessionDir(sessionId);
  const p = path.join(sessionDir, "session.json");
  if (!fs.existsSync(p)) return null;
  const parsed = JSON.parse(fs.readFileSync(p, "utf8")) as Omit<RotoscopeSession, "id" | "videoLabel"> & {
    videoLabel?: string;
  };
  return hydrateSessionUrls(sanitizeId(sessionId), parsed);
}

export function getRotoscopeFramePath(sessionId: string, fileName: string): string | null {
  const sessionDir = resolveSessionDir(sessionId);
  const cleanFile = path.basename(fileName);
  if (!/^(frame|mask)_\d{4}\.(jpg|png)$/.test(cleanFile)) return null;
  const abs = path.resolve(sessionDir, cleanFile);
  if (!abs.startsWith(sessionDir) || !fs.existsSync(abs)) return null;
  return abs;
}

function buildDenseClipFromSolvedFrames(
  clipName: string,
  fps: number,
  solvedFrames: RotoscopeSolvedFrame[],
  existingFolder?: string
): RigClip {
  const dur = Math.max(1, solvedFrames.length - 1);
  const tracks: Partial<Record<JointName, Keyframe[]>> = {};

  for (const joint of R6_HIERARCHY_ORDER) {
    if (joint === "HumanoidRootPart") continue;
    tracks[joint] = solvedFrames.map((sf) => {
      const v = sf.pose[joint];
      const hasPos = v.pos.some((n) => Math.abs(n) > 1e-4);
      return {
        frame: sf.frame,
        ...(hasPos ? { pos: [...v.pos] as Vec3 } : {}),
        rotDeg: [...v.rotDeg] as Vec3,
        easing: "Bezier",
        direction: "InOut",
        rotTangents: { mode: "auto_clamped" },
        ...(hasPos ? { posTangents: { mode: "auto_clamped" } } : {}),
      };
    });
  }

  return {
    version: 1,
    name: sanitizeClipName(clipName),
    ...(existingFolder ? { folder: existingFolder } : {}),
    rig: "R6",
    fps,
    durationFrames: dur,
    loop: false,
    tracks,
    markers: [],
    fx: [],
    updatedAt: new Date().toISOString(),
  };
}

function groundClampClipFloor(clip: RigClip, floorY = 0): RigClip {
  const torsoTrack = [...(clip.tracks.Torso ?? [])].map((k) => ({
    ...k,
    pos: k.pos ? ([...k.pos] as Vec3) : ([0, 0, 0] as Vec3),
    rotDeg: [...k.rotDeg] as Vec3,
  }));
  if (torsoTrack.length === 0) return clip;

  for (const k of torsoTrack) {
    const pose = evaluateClipPose(clip, k.frame);
    const fk = evaluateFK(pose);
    const minFootY = Math.min(fk["Left Leg"].minY, fk["Right Leg"].minY);
    if (minFootY < floorY) {
      const p = k.pos ?? [0, 0, 0];
      k.pos = [
        Math.round(p[0] * 1000) / 1000,
        Math.round((p[1] + (floorY - minFootY)) * 1000) / 1000,
        Math.round(p[2] * 1000) / 1000,
      ];
    }
  }
  return { ...clip, tracks: { ...clip.tracks, Torso: torsoTrack } };
}

function simplifyClipTracks(clip: RigClip, rotTolDeg: number): RigClip {
  const nextTracks: Partial<Record<JointName, Keyframe[]>> = {};
  for (const joint of R6_HIERARCHY_ORDER) {
    const list = clip.tracks[joint];
    if (!list || list.length === 0) continue;
    nextTracks[joint] = list.length >= 4 ? simplifyTrackToBezier(list, rotTolDeg, 0.03) : list;
  }
  return { ...clip, tracks: nextTracks };
}

function clearClipSelfCollisions(clip: RigClip): RigClip {
  let current = clip;
  for (let pass = 0; pass < 4; pass++) {
    let adjusted = false;
    for (let f = 0; f <= current.durationFrames; f++) {
      const pose = evaluateClipPose(current, f);
      const hits = detectSelfCollisions(evaluateFK(pose));
      if (hits.length === 0) continue;
      for (const hit of hits) {
        const arm: JointName | null =
          hit.partA === "Left Arm" || hit.partB === "Left Arm"
            ? "Left Arm"
            : hit.partA === "Right Arm" || hit.partB === "Right Arm"
              ? "Right Arm"
              : null;
        if (!arm) continue;
        const sideSign = arm === "Left Arm" ? -1 : 1;
        const nextPose = {
          ...pose,
          [arm]: {
            pos: [...pose[arm].pos] as Vec3,
            rotDeg: [
              pose[arm].rotDeg[0],
              pose[arm].rotDeg[1],
              Math.max(-75, Math.min(75, Math.round((pose[arm].rotDeg[2] + sideSign * 6) * 100) / 100)),
            ] as Vec3,
          },
        };
        current = upsertClipPose(current, f, nextPose, "Bezier", "InOut", [arm]);
        adjusted = true;
      }
    }
    if (!adjusted) break;
  }
  return current;
}

function countAllKeys(clip: RigClip): number {
  return R6_HIERARCHY_ORDER.reduce((acc, j) => acc + (clip.tracks[j]?.length ?? 0), 0);
}

export async function solveRotoscopeSession(
  sessionId: string,
  req: RotoscopeSolveRequest
): Promise<{
  avgIou: number;
  selfCollisionFrames?: number;
  solvedFrameCount: number;
  frames: RotoscopeSolvedFrame[];
  clip?: RigClip;
  keyframeCount?: number;
  warnings?: string[];
  summaryText?: string;
}> {
  const sessionDir = resolveSessionDir(sessionId);
  const session = getRotoscopeSession(sessionId);
  if (!session) throw new Error(`Rotoscope session not found: ${sessionId}`);

  const pyArgs = [
    TRACKER_SCRIPT,
    "solve",
    "--session-dir",
    sessionDir,
    "--camera-json",
    JSON.stringify(req.camera ?? {}),
    "--pins-json",
    JSON.stringify(req.pinsByFrame ?? {}),
    "--step",
    String(Math.max(1, Math.min(8, Math.round(req.step ?? 2)))),
  ];
  if (req.autoCamYaw !== false) pyArgs.push("--auto-cam-yaw");
  if (req.propagatePins !== false) pyArgs.push("--propagate-pins");
  if (req.solveFrames && req.solveFrames.length > 0) {
    pyArgs.push("--frames", req.solveFrames.join(","));
  }

  const { stdout } = await execFileAsync("python", pyArgs, {
    cwd: STUDIO_ROOT,
    maxBuffer: 32 * 1024 * 1024,
    timeout: 120_000,
  });

  const solved = JSON.parse(stdout.trim()) as {
    avgIou: number;
    selfCollisionFrames?: number;
    solvedFrameCount: number;
    frames: RotoscopeSolvedFrame[];
  };

  if (req.applyToClip === false && !req.targetClipName) {
    return solved;
  }

  const pid = req.projectId || getActiveProjectId();
  const targetName = sanitizeClipName(req.targetClipName || "roto-clip");
  const existing = readClip(targetName, pid);

  let builtClip: RigClip;
  if (req.solveFrames && req.solveFrames.length === 1 && existing && solved.frames.length === 1) {
    // Fast single-frame pin refine directly into existing clip
    const sf = solved.frames[0];
    builtClip = upsertClipPose(existing, sf.frame, sf.pose, "Bezier", "InOut", [
      "Torso",
      "Head",
      "Left Arm",
      "Right Arm",
      "Left Leg",
      "Right Leg",
    ]);
  } else {
    builtClip = buildDenseClipFromSolvedFrames(targetName, session.fps, solved.frames, existing?.folder);
    if (req.groundClamp !== false) {
      builtClip = groundClampClipFloor(builtClip, 0);
    }
    if (req.stabilizeHead !== false) {
      builtClip = stabilizeHeadAcrossClip(builtClip, { mode: "horizon" });
    }
    if (req.isCycle) {
      builtClip = completeMirrorCycleLR(builtClip);
    }
    const tol = Number(req.simplifyTolDeg ?? 3.5);
    if (tol > 0) {
      builtClip = simplifyClipTracks(builtClip, tol);
    }
    builtClip = clearClipSelfCollisions(builtClip);
  }

  if (req.applyToClip !== false) {
    if (existing) {
      try {
        createClipSnapshot(existing.name, {
          label: "Backup antes de Rotoscopia",
          kind: "manual",
          projectId: pid,
        });
      } catch {
        // Continue cleanly even if snapshot fails
      }
    }
    const saved = writeClip(builtClip, pid);
    const telemetry = analyzeClipTelemetry(saved, 1);
    return {
      ...solved,
      clip: saved,
      keyframeCount: countAllKeys(saved),
      warnings: telemetry.warnings,
      summaryText: formatTelemetryForAI(telemetry, 16),
    };
  }

  const telemetry = analyzeClipTelemetry(builtClip, 1);
  return {
    ...solved,
    clip: builtClip,
    keyframeCount: countAllKeys(builtClip),
    warnings: telemetry.warnings,
    summaryText: formatTelemetryForAI(telemetry, 16),
  };
}
