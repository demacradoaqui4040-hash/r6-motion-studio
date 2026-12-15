import { detectSelfCollisions, evaluateClipPose, evaluateFK } from "./kinematics.js";
import { add3, dist3, len3, round3, scale3, sub3 } from "./math3d.js";
import { R6_HIERARCHY_ORDER, R6_JOINTS } from "./rigSchema.js";
import type {
  ClipTelemetry,
  EvaluatedPart,
  FrameTelemetry,
  JointName,
  PeakMotionMetric,
  PoseValues,
  RigClip,
  Vec3,
} from "./types.js";

export { detectSelfCollisions };

function distancePointToSegmentXZ(p: Vec3, a: Vec3, b: Vec3): number {
  const abx = b[0] - a[0];
  const abz = b[2] - a[2];
  const apx = p[0] - a[0];
  const apz = p[2] - a[2];
  const abLenSq = abx * abx + abz * abz;
  if (abLenSq < 1e-6) return Math.hypot(apx, apz);
  const t = Math.max(0, Math.min(1, (apx * abx + apz * abz) / abLenSq));
  const cx = a[0] + abx * t;
  const cz = a[2] + abz * t;
  return Math.hypot(p[0] - cx, p[2] - cz);
}

export function analyzePoseTelemetry(pose: PoseValues, frame: number, fps: number): FrameTelemetry {
  const fk = evaluateFK(pose);

  let com: Vec3 = [0, 0, 0];
  let totalMass = 0;
  for (const name of R6_HIERARCHY_ORDER) {
    const w = R6_JOINTS[name].massWeight;
    if (w > 0) {
      com = add3(com, scale3(fk[name].center, w));
      totalMass += w;
    }
  }
  if (totalMass > 0) com = scale3(com, 1 / totalMass);

  const leftFootY = Math.round(fk["Left Leg"].minY * 1000) / 1000;
  const rightFootY = Math.round(fk["Right Leg"].minY * 1000) / 1000;
  const minFootY = Math.min(leftFootY, rightFootY);

  let floorStatus: FrameTelemetry["floorStatus"] = "grounded";
  if (minFootY < -0.05) floorStatus = "clipping";
  else if (minFootY > 0.14) floorStatus = "airborne";

  const balanceOffsetXZ =
    Math.round(distancePointToSegmentXZ(com, fk["Left Leg"].tipWorld, fk["Right Leg"].tipWorld) * 1000) /
    1000;
  let balanceStatus: FrameTelemetry["balanceStatus"] = "balanced";
  if (balanceOffsetXZ > 1.25) balanceStatus = "overextended";
  else if (balanceOffsetXZ > 0.65) balanceStatus = "dynamic_lean";

  return {
    frame,
    timeSec: Math.round((frame / Math.max(1, fps)) * 1000) / 1000,
    rootPos: round3(fk.HumanoidRootPart.center, 2),
    com: round3(com, 2),
    torsoY: Math.round(fk.Torso.center[1] * 1000) / 1000,
    torsoRollDeg: Math.round((pose.Torso.rotDeg[2] + pose.HumanoidRootPart.rotDeg[2]) * 10) / 10,
    leftKneeFwdZ: Math.round((fk["Left Leg"].tipWorld[2] - fk["Left Leg"].baseWorld[2]) * 100) / 100,
    rightKneeFwdZ: Math.round((fk["Right Leg"].tipWorld[2] - fk["Right Leg"].baseWorld[2]) * 100) / 100,
    minFootY,
    leftFootY,
    rightFootY,
    leftFootSkate: 0,
    rightFootSkate: 0,
    maxFootSkate: 0,
    floorStatus,
    balanceStatus,
    balanceOffsetXZ,
    torsoFacing: round3(fk.Torso.forward, 2),
    headLook: round3(fk.Head.forward, 2),
    leftHand: round3(fk["Left Arm"].tipWorld, 2),
    rightHand: round3(fk["Right Arm"].tipWorld, 2),
    leftFoot: round3(fk["Left Leg"].tipWorld, 2),
    rightFoot: round3(fk["Right Leg"].tipWorld, 2),
    selfCollisions: detectSelfCollisions(fk),
  };
}

export function analyzeClipTelemetry(clip: RigClip, sampleStep = 1): ClipTelemetry {
  const step = Math.max(1, Math.floor(sampleStep));
  const frames: FrameTelemetry[] = [];
  const allPoses: Array<{ frame: number; pose: PoseValues; fk: Record<JointName, EvaluatedPart> }> = [];

  for (let f = 0; f <= clip.durationFrames; f += step) {
    const pose = evaluateClipPose(clip, f);
    allPoses.push({ frame: f, pose, fk: evaluateFK(pose) });
    frames.push(analyzePoseTelemetry(pose, f, clip.fps));
  }

  // Ensure exact final frame is sampled if step skipped it
  if (frames.length === 0 || frames[frames.length - 1].frame !== clip.durationFrames) {
    const f = clip.durationFrames;
    const pose = evaluateClipPose(clip, f);
    allPoses.push({ frame: f, pose, fk: evaluateFK(pose) });
    frames.push(analyzePoseTelemetry(pose, f, clip.fps));
  }

  // Foot skate XZ tracking (per-step slide when foot stays planted <= 0.10 studs)
  let maxFootSkateStuds = 0;
  let worstSkateFrame = 0;
  let worstSkateFoot = "Left Leg";
  for (let i = 1; i < frames.length; i++) {
    const prev = frames[i - 1];
    const curr = frames[i];
    const dtFrames = Math.max(1, curr.frame - prev.frame);
    const lGrounded = prev.leftFootY <= 0.1 && curr.leftFootY <= 0.1;
    const rGrounded = prev.rightFootY <= 0.1 && curr.rightFootY <= 0.1;

    const lDist = lGrounded
      ? Math.hypot(curr.leftFoot[0] - prev.leftFoot[0], curr.leftFoot[2] - prev.leftFoot[2]) / dtFrames
      : 0;
    const rDist = rGrounded
      ? Math.hypot(curr.rightFoot[0] - prev.rightFoot[0], curr.rightFoot[2] - prev.rightFoot[2]) / dtFrames
      : 0;
    curr.leftFootSkate = Math.round(lDist * 1000) / 1000;
    curr.rightFootSkate = Math.round(rDist * 1000) / 1000;
    curr.maxFootSkate = Math.max(curr.leftFootSkate, curr.rightFootSkate);

    if (curr.maxFootSkate > maxFootSkateStuds) {
      maxFootSkateStuds = curr.maxFootSkate;
      worstSkateFrame = curr.frame;
      worstSkateFoot = curr.leftFootSkate >= curr.rightFootSkate ? "Left Leg" : "Right Leg";
    }
  }

  // Peak tip velocity, forward (-Z) reach, and jerk smoothness per active limb
  const trackedParts: JointName[] = ["Left Arm", "Right Arm", "Left Leg", "Right Leg", "Torso", "Head"];
  let peakJerk = 0;
  const arcKinks: string[] = [];

  const peaks: PeakMotionMetric[] = trackedParts.map((part) => {
    let peakSpeed = 0;
    let peakFrame = 0;
    let maxFwd = -Infinity;
    const velocities: Vec3[] = [];
    const speeds: number[] = [];

    for (let i = 0; i < allPoses.length; i++) {
      const tip = allPoses[i].fk[part].tipWorld;
      const fwdReach = -tip[2]; // Roblox forward is -Z
      if (fwdReach > maxFwd) maxFwd = fwdReach;

      if (i > 0) {
        const dt = (allPoses[i].frame - allPoses[i - 1].frame) / Math.max(1, clip.fps);
        if (dt > 0) {
          const prevTip = allPoses[i - 1].fk[part].tipWorld;
          const v: Vec3 = [(tip[0] - prevTip[0]) / dt, (tip[1] - prevTip[1]) / dt, (tip[2] - prevTip[2]) / dt];
          const speed = len3(v);
          velocities.push(v);
          speeds.push(speed);
          if (speed > peakSpeed) {
            peakSpeed = speed;
            peakFrame = allPoses[i].frame;
          }
        }
      }
    }

    // Track smoothness (acceleration spikes / sudden unkeyframed direction reversals)
    for (let i = 1; i < velocities.length; i++) {
      const dt = (allPoses[i + 1].frame - allPoses[i].frame) / Math.max(1, clip.fps);
      const dv = len3(sub3(velocities[i], velocities[i - 1]));
      const accel = dt > 0 ? dv / dt : 0;
      if (accel > peakJerk) peakJerk = accel;

      if (speeds[i - 1] > 4 && speeds[i] > 4) {
        const dot =
          (velocities[i - 1][0] * velocities[i][0] +
            velocities[i - 1][1] * velocities[i][1] +
            velocities[i - 1][2] * velocities[i][2]) /
          (speeds[i - 1] * speeds[i]);
        const f = allPoses[i].frame;
        const pivotKf = (clip.tracks[part] ?? []).find((k) => Math.abs(k.frame - f) <= 1);
        const isConstantHold = pivotKf?.easing === "Constant";
        // Intentional keyframed anticipations/turnarounds with decelerating exit (Out/InOut/Spline) are valid;
        // only flag unkeyframed snaps or hard In-acceleration reversals that bounce in a sharp V.
        const isIntentionalTurnaround =
          Boolean(pivotKf) && (pivotKf!.direction !== "In" || dot >= -0.5);
        if (dot < -0.25 && !isConstantHold && !isIntentionalTurnaround) {
          arcKinks.push(`${part}@f${f}`);
        }
      }
    }

    return {
      part,
      peakSpeedStudsPerSec: Math.round(peakSpeed * 100) / 100,
      peakFrame,
      maxForwardReachZ: Math.round(maxFwd * 100) / 100,
    };
  });

  const warnings: string[] = [];
  const clippingFrames = frames.filter((fr) => fr.floorStatus === "clipping");
  if (clippingFrames.length > 0) {
    const worst = clippingFrames.reduce((a, b) => (a.minFootY < b.minFootY ? a : b));
    warnings.push(
      `FLOOR_CLIP on ${clippingFrames.length} sampled frame(s), worst minFootY=${worst.minFootY} st at frame ${worst.frame}`
    );
  }

  const selfHits = frames.filter((fr) => fr.selfCollisions.length > 0);
  const deepOrSustainedSelfHits = selfHits.filter(
    (fr) => fr.selfCollisions.some((h) => h.depthStuds >= 0.08) || selfHits.length >= 3
  );
  if (deepOrSustainedSelfHits.length > 0) {
    const worstFrame = deepOrSustainedSelfHits[0];
    const h = worstFrame.selfCollisions[0];
    const armTip =
      (h.partA.includes("Arm") || h.partB.includes("Arm")) && (h.partA === "Torso" || h.partB === "Torso")
        ? " — tip: widen Z roll (-16deg Left / +16deg Right) or pull shoulder forward (pos.z ~ -0.2) to clear Torso"
        : "";
    warnings.push(
      `SELF_COLLISION (${h.partA} <-> ${h.partB}, depth=${h.depthStuds} st) at frame ${worstFrame.frame} (+${deepOrSustainedSelfHits.length - 1} other frames)${armTip}`
    );
  }

  if (maxFootSkateStuds > 0.16) {
    warnings.push(
      `FOOT_SKATE (${worstSkateFoot} slid ${maxFootSkateStuds.toFixed(3)} st/f while grounded at f${worstSkateFrame}; use anim_pin_feet)`
    );
  }

  // Flag legacy HumanoidRootPart translation instead of Roblox-native Torso (RootJoint)
  const hrpKeysWithPos = (clip.tracks.HumanoidRootPart ?? []).filter(
    (k) => k.pos && (Math.abs(k.pos[0]) > 1e-3 || Math.abs(k.pos[1]) > 1e-3 || Math.abs(k.pos[2]) > 1e-3)
  );
  if (hrpKeysWithPos.length > 0) {
    warnings.push(
      `HRP_OFFSET_WARNING: ${hrpKeysWithPos.length} keyframe(s) translate HumanoidRootPart; move root translations to Torso (RootJoint) for native Roblox compatibility.`
    );
  }

  // Allow short 1-3f stylized anime "broken-joint" axial snaps up to 165 deg; flag severe (>165 deg) or sustained (>135 deg for >=4f) twists
  const extremeTwists: string[] = [];
  const severeTwists: string[] = [];
  for (const sample of allPoses) {
    for (const limb of ["Left Arm", "Right Arm", "Left Leg", "Right Leg"] as JointName[]) {
      const ay = Math.abs(sample.pose[limb].rotDeg[1]);
      if (ay > 165) {
        severeTwists.push(`${limb}@f${sample.frame}(yaw=${sample.pose[limb].rotDeg[1].toFixed(0)}°)`);
        break;
      } else if (ay > 135) {
        extremeTwists.push(`${limb}@f${sample.frame}(yaw=${sample.pose[limb].rotDeg[1].toFixed(0)}°)`);
        break;
      }
    }
  }
  if (severeTwists.length > 0 || extremeTwists.length >= 4) {
    const shown = severeTwists.length > 0 ? severeTwists : extremeTwists;
    warnings.push(`EXTREME_TWIST: ${shown.slice(0, 3).join(", ")}`);
  }

  if (arcKinks.length > 0) {
    warnings.push(`ARC_KINK: sharp direction snap without Constant/Spline on ${arcKinks.slice(0, 3).join(", ")}`);
  }

  // Flag suspicious linear-only clips (>6 keyframes total and every single one is Linear)
  let totalKf = 0;
  let linearKf = 0;
  for (const list of Object.values(clip.tracks)) {
    if (!list) continue;
    for (const kf of list) {
      totalKf++;
      if (kf.easing === "Linear") linearKf++;
    }
  }
  if (totalKf > 6 && linearKf === totalKf) {
    warnings.push("EASING_FLAT: All keyframes use Linear easing; add Sine/Quad/Back/Spline curves for snap and weight.");
  }

  const rightHandPeak = peaks.find((p) => p.part === "Right Arm");
  const torsoPeak = peaks.find((p) => p.part === "Torso");
  if (
    rightHandPeak &&
    torsoPeak &&
    len3(sub3(frames[0].rightHand, frames[Math.floor(frames.length / 2)]?.rightHand ?? frames[0].rightHand)) < 0.05 &&
    torsoPeak.peakSpeedStudsPerSec < 0.05
  ) {
    warnings.push("LOW_MOTION: Minimal limb excursion detected across clip.");
  }

  if (clip.loop && frames.length >= 2) {
    const minTorsoY = Math.min(...frames.map((f) => f.torsoY));
    const maxTorsoY = Math.max(...frames.map((f) => f.torsoY));
    const torsoYRange = maxTorsoY - minTorsoY;
    const spanXZ = (pts: Vec3[]): number => {
      const xs = pts.map((p) => p[0]);
      const zs = pts.map((p) => p[2]);
      return Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs));
    };
    const footSpan = Math.max(
      spanXZ(frames.map((f) => f.leftFoot)),
      spanXZ(frames.map((f) => f.rightFoot))
    );
    if (footSpan > 0.35 && torsoYRange < 0.09) {
      warnings.push(
        `STIFF_TORSO_BOB: moving loop has ${torsoYRange.toFixed(2)}st torso Y bob (< 0.09st) across ${footSpan.toFixed(2)}st stride; add crouch/weight transfer.`
      );
    }
    if (footSpan > 0.35) {
      const tiltedAnkles: string[] = [];
      const overTuckedThighs: string[] = [];
      for (const sample of allPoses) {
        for (const leg of ["Left Leg", "Right Leg"] as JointName[]) {
          if (sample.fk[leg].minY > 0.14) continue;
          const lateralTilt = Math.abs(sample.fk[leg].right[1]);
          if (lateralTilt > 0.12 && tiltedAnkles.length < 3) {
            tiltedAnkles.push(`${leg}@f${sample.frame}(${(Math.asin(Math.min(1, lateralTilt)) * 180 / Math.PI).toFixed(0)}°)`);
          }
          const p = sample.pose[leg].pos;
          if ((p[1] > 0.45 || Math.abs(p[2]) > 0.55) && overTuckedThighs.length < 3) {
            overTuckedThighs.push(`${leg}@f${sample.frame}(y=${p[1].toFixed(2)},z=${p[2].toFixed(2)})`);
          }
        }
      }
      if (tiltedAnkles.length > 0) {
        warnings.push(
          `WALK_TILTED_ANKLE: grounded walk foot tilts sideways (${tiltedAnkles.join(", ")}); keep world ankle roll ~0deg using solveKneeBentFoot.`
        );
      }
      if (overTuckedThighs.length > 0) {
        warnings.push(
          `WALK_OVER_TUCKED_THIGH: grounded thigh pos exceeds R6 block proportion (${overTuckedThighs.join(", ")}); keep bend ~10-15deg (pos.y<=0.45, |pos.z|<=0.55).`
        );
      }
    }
  }

  const straightDropFrames = frames.filter(
    (f) => f.torsoY <= 2.83 && f.minFootY <= 0.12 && Math.max(f.leftKneeFwdZ, f.rightKneeFwdZ) < 0.14
  );
  if (straightDropFrames.length >= 2) {
    warnings.push(
      `STRAIGHT_KNEE_ON_DROP: ${straightDropFrames.length} lowered grounded frame(s) (torsoY<=2.83) lack forward knee bend (-X tilt; maxKneeFwdZ < 0.14st). Use solveKneeBentFoot / preserveTorsoDrop.`
    );
  }

  return {
    name: clip.name,
    fps: clip.fps,
    durationFrames: clip.durationFrames,
    durationSec: Math.round((clip.durationFrames / Math.max(1, clip.fps)) * 1000) / 1000,
    maxFootSkateStuds: Math.round(maxFootSkateStuds * 1000) / 1000,
    peakJerk: Math.round(peakJerk * 10) / 10,
    warnings,
    peaks,
    frames,
  };
}

/** Formats telemetry into a compact, readable text digest optimized for fast LLM spatial comprehension. */
export function formatTelemetryForAI(report: ClipTelemetry, maxFrameRows = 16): string {
  const lines: string[] = [];
  lines.push(
    `CLIP "${report.name}" | ${report.durationFrames}f @ ${report.fps}fps (${report.durationSec}s) | Roblox Axes: -Z=Fwd, +Y=Up, +X=Right, -X=Left`
  );
  if (report.warnings.length > 0) {
    lines.push(`WARNINGS: ${report.warnings.join(" | ")}`);
  } else {
    lines.push("WARNINGS: NONE (clean floor contact, grounded stance, smooth arcs, zero self-collision)");
  }

  lines.push(
    `QUALITY: maxFootSkate=${report.maxFootSkateStuds.toFixed(3)}st/f | peakAccelStep=${report.peakJerk.toFixed(0)}st/s2`
  );

  const peakSummary = report.peaks
    .map((p) => `${p.part}: ${p.peakSpeedStudsPerSec}st/s@f${p.peakFrame} (fwdMax=${p.maxForwardReachZ})`)
    .join(" ; ");
  lines.push(`PEAKS: ${peakSummary}`);

  const stride = Math.max(1, Math.ceil(report.frames.length / maxFrameRows));
  lines.push("FRAMES (f | time | torsoY/roll | kneeFwdZ(L,R) | minFootY/floor | skate(L,R) | balXZ | RHspd | CoM | LHand | RHand | TorsoFwd | SelfClip):");
  for (let i = 0; i < report.frames.length; i += stride) {
    const fr = report.frames[i];
    const prev = i > 0 ? report.frames[i - 1] : null;
    const dt = prev ? (fr.timeSec - prev.timeSec) : 0;
    const rhSpd = prev && dt > 0 ? dist3(fr.rightHand, prev.rightHand) / dt : 0;
    const col =
      fr.selfCollisions.length > 0
        ? fr.selfCollisions.map((c) => `${c.partA}/${c.partB}:${c.depthStuds}`).join(",")
        : "-";
    lines.push(
      `  f${String(fr.frame).padStart(2, "0")} | ${fr.timeSec.toFixed(3)}s | ${fr.torsoY.toFixed(2)}/${fr.torsoRollDeg.toFixed(1)}° | ${fr.leftKneeFwdZ.toFixed(2)},${fr.rightKneeFwdZ.toFixed(2)} | ${fr.minFootY.toFixed(2)}(${fr.floorStatus}) | ${fr.leftFootSkate.toFixed(2)},${fr.rightFootSkate.toFixed(2)} | ${fr.balanceOffsetXZ.toFixed(2)}(${fr.balanceStatus}) | ${rhSpd.toFixed(1)}st/s | CoM(${fr.com.join(",")}) | LH(${fr.leftHand.join(",")}) | RH(${fr.rightHand.join(",")}) | Fwd(${fr.torsoFacing.join(",")}) | ${col}`
    );
  }
  return lines.join("\n");
}
