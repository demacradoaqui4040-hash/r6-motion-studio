import { computeAutoClampedSlope, evaluateCubicBezierAtX, evaluateEasing } from "./easing.js";
import {
  add3,
  cross3,
  dot3,
  eulerXYZDegFromQuat,
  len3,
  lerp3,
  norm3,
  obbOverlapDepth,
  quatConjugate,
  quatFromAxisAngle,
  quatFromEulerXYZDeg,
  quatFromUnitVectors,
  quatMul,
  quatNorm,
  quatRotateVec3,
  round3,
  scale3,
  sub3,
} from "./math3d.js";
import { R6_HIERARCHY_ORDER, R6_JOINTS, R6_REST_ROOT_Y, R6_SELF_COLLISION_PAIRS } from "./rigSchema.js";
import type {
  BezierHandle2D,
  ChannelTangents,
  EasingStyle,
  EvaluatedPart,
  IkPoseRequest,
  JointName,
  JointTransformValue,
  Keyframe,
  LimbJoint,
  PoseValues,
  Quat,
  RigClip,
  SelfCollisionHit,
  StyleHelperRequest,
  TangentMode,
  Vec3,
} from "./types.js";

const DEG2RAD = Math.PI / 180;

export function createRestPose(): PoseValues {
  return {
    HumanoidRootPart: { pos: [0, 0, 0], rotDeg: [0, 0, 0] },
    Torso: { pos: [0, 0, 0], rotDeg: [0, 0, 0] },
    Head: { pos: [0, 0, 0], rotDeg: [0, 0, 0] },
    "Left Arm": { pos: [0, 0, 0], rotDeg: [0, 0, 0] },
    "Right Arm": { pos: [0, 0, 0], rotDeg: [0, 0, 0] },
    "Left Leg": { pos: [0, 0, 0], rotDeg: [0, 0, 0] },
    "Right Leg": { pos: [0, 0, 0], rotDeg: [0, 0, 0] },
  };
}

export function clonePose(pose: PoseValues): PoseValues {
  const out = {} as PoseValues;
  for (const name of R6_HIERARCHY_ORDER) {
    out[name] = {
      pos: [...pose[name].pos],
      rotDeg: [...pose[name].rotDeg],
    };
  }
  return out;
}

export function sortKeyframes(kfs: Keyframe[]): Keyframe[] {
  return [...kfs].sort((a, b) => a.frame - b.frame);
}

function alignQuatHemisphere(ref: Quat, q: Quat): Quat {
  const dot = ref[0] * q[0] + ref[1] * q[1] + ref[2] * q[2] + ref[3] * q[3];
  return dot < 0 ? [-q[0], -q[1], -q[2], -q[3]] : q;
}

function hermiteVec3(p1: Vec3, m1: Vec3, p2: Vec3, m2: Vec3, t: number): Vec3 {
  const t2 = t * t;
  const t3 = t2 * t;
  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;
  return [
    h00 * p1[0] + h10 * m1[0] + h01 * p2[0] + h11 * m2[0],
    h00 * p1[1] + h10 * m1[1] + h01 * p2[1] + h11 * m2[1],
    h00 * p1[2] + h10 * m1[2] + h01 * p2[2] + h11 * m2[2],
  ];
}

function hermiteQuat(q1: Quat, m1: Quat, q2: Quat, m2: Quat, t: number): Quat {
  const t2 = t * t;
  const t3 = t2 * t;
  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;
  const rx = h00 * q1[0] + h10 * m1[0] + h01 * q2[0] + h11 * m2[0];
  const ry = h00 * q1[1] + h10 * m1[1] + h01 * q2[1] + h11 * m2[1];
  const rz = h00 * q1[2] + h10 * m1[2] + h01 * q2[2] + h11 * m2[2];
  const rw = h00 * q1[3] + h10 * m1[3] + h01 * q2[3] + h11 * m2[3];
  const l = Math.hypot(rx, ry, rz, rw) || 1;
  return [rx / l, ry / l, rz / l, rw / l];
}

function sampleSplineSegment(sorted: Keyframe[], idxA: number, t: number, loop: boolean, durationFrames: number): JointTransformValue {
  const n = sorted.length;
  const a = sorted[idxA];
  const b = sorted[(idxA + 1) % n];

  const hasPrev = loop || idxA > 0;
  const hasNext = loop || idxA + 2 < n;
  const prev = hasPrev ? sorted[(idxA - 1 + n) % n] : a;
  const next = hasNext ? sorted[(idxA + 2) % n] : b;

  const dt1 = Math.max(1e-4, b.frame > a.frame ? b.frame - a.frame : durationFrames - a.frame + b.frame);
  const dt0 = hasPrev ? Math.max(1e-4, a.frame >= prev.frame ? a.frame - prev.frame : durationFrames - prev.frame + a.frame) : dt1;
  const dt2 = hasNext ? Math.max(1e-4, next.frame >= b.frame ? next.frame - b.frame : durationFrames - b.frame + next.frame) : dt1;

  const p0 = prev.pos ?? [0, 0, 0];
  const p1 = a.pos ?? [0, 0, 0];
  const p2 = b.pos ?? [0, 0, 0];
  const p3 = next.pos ?? [0, 0, 0];

  const clampedPosTan = (left: Vec3, mid: Vec3, right: Vec3, dl: number, dr: number, hasL: boolean, hasR: boolean): Vec3 => {
    if (!hasL || !hasR) return [0, 0, 0];
    return [
      computeAutoClampedSlope(-dl, left[0], 0, mid[0], dr, right[0]) * dt1,
      computeAutoClampedSlope(-dl, left[1], 0, mid[1], dr, right[1]) * dt1,
      computeAutoClampedSlope(-dl, left[2], 0, mid[2], dr, right[2]) * dt1,
    ];
  };

  const mp1 = clampedPosTan(p0, p1, p2, dt0, dt1, hasPrev, true);
  const mp2 = clampedPosTan(p1, p2, p3, dt1, dt2, true, hasNext);
  const pos = hermiteVec3(p1, mp1, p2, mp2, t);

  const q1Raw = quatFromEulerXYZDeg(a.rotDeg);
  const q0 = alignQuatHemisphere(q1Raw, quatFromEulerXYZDeg(prev.rotDeg));
  const q1 = q1Raw;
  const q2 = alignQuatHemisphere(q1, quatFromEulerXYZDeg(b.rotDeg));
  const q3 = alignQuatHemisphere(q2, quatFromEulerXYZDeg(next.rotDeg));

  const clampedQuatTan = (left: Quat, mid: Quat, right: Quat, dl: number, dr: number, hasL: boolean, hasR: boolean): Quat => {
    if (!hasL || !hasR) return [0, 0, 0, 0];
    return [
      computeAutoClampedSlope(-dl, left[0], 0, mid[0], dr, right[0]) * dt1,
      computeAutoClampedSlope(-dl, left[1], 0, mid[1], dr, right[1]) * dt1,
      computeAutoClampedSlope(-dl, left[2], 0, mid[2], dr, right[2]) * dt1,
      computeAutoClampedSlope(-dl, left[3], 0, mid[3], dr, right[3]) * dt1,
    ];
  };

  const mq1 = clampedQuatTan(q0, q1, q2, dt0, dt1, hasPrev, true);
  const mq2 = clampedQuatTan(q1, q2, q3, dt1, dt2, true, hasNext);
  const rotDeg = eulerXYZDegFromQuat(hermiteQuat(q1, mq1, q2, mq2, t));
  return { pos, rotDeg };
}

/**
 * Resolves effective In and Out 2D Bezier handles for a single keyframe & axis.
 * Used identically by both runtime kinematic sampling and the Graph Editor UI.
 */
export function resolveKeyframeTangentHandles(
  sorted: Keyframe[],
  idx: number,
  channel: "rot" | "pos",
  axisIdx: 0 | 1 | 2,
  loop: boolean,
  durationFrames: number
): { inHandle: BezierHandle2D; outHandle: BezierHandle2D; mode: TangentMode } {
  const n = sorted.length;
  const cur = sorted[idx];
  const hasDuplicateLoopSeam =
    loop &&
    n >= 3 &&
    Math.round(sorted[0].frame) === 0 &&
    Math.round(sorted[n - 1].frame) === Math.round(durationFrames);
  const hasPrev = loop || idx > 0;
  const hasNext = loop || idx + 1 < n;
  const prev = !hasPrev
    ? cur
    : hasDuplicateLoopSeam && idx === 0
      ? sorted[n - 2]
      : sorted[(idx - 1 + n) % n];
  const next = !hasNext
    ? cur
    : hasDuplicateLoopSeam && idx === n - 1
      ? sorted[1]
      : sorted[(idx + 1) % n];

  const dtPrev = hasPrev
    ? Math.max(1e-3, cur.frame >= prev.frame ? cur.frame - prev.frame : durationFrames - prev.frame + cur.frame)
    : 6;
  const dtNext = hasNext
    ? Math.max(1e-3, next.frame >= cur.frame ? next.frame - cur.frame : durationFrames - cur.frame + next.frame)
    : 6;

  const readVal = (k: Keyframe): number => (channel === "rot" ? k.rotDeg[axisIdx] : (k.pos?.[axisIdx] ?? 0));
  const vPrev = readVal(prev);
  const vCur = readVal(cur);
  const vNext = readVal(next);

  const tanCfg: ChannelTangents | undefined = channel === "rot" ? cur.rotTangents : cur.posTangents;
  const mode: TangentMode = tanCfg?.mode ?? "auto_clamped";

  const customIn = tanCfg?.in?.[axisIdx];
  const customOut = tanCfg?.out?.[axisIdx];

  if (mode === "vector") {
    return {
      mode,
      inHandle: { dt: -dtPrev / 3, dv: hasPrev ? (vPrev - vCur) / 3 : 0 },
      outHandle: { dt: dtNext / 3, dv: hasNext ? (vNext - vCur) / 3 : 0 },
    };
  }

  if (mode === "auto_clamped" || (!customIn && !customOut && mode !== "free" && mode !== "aligned")) {
    const slope = hasPrev && hasNext ? computeAutoClampedSlope(-dtPrev, vPrev, 0, vCur, dtNext, vNext) : 0;
    return {
      mode,
      inHandle: { dt: -dtPrev / 3, dv: slope * (-dtPrev / 3) },
      outHandle: { dt: dtNext / 3, dv: slope * (dtNext / 3) },
    };
  }

  // aligned / free: honor authored handles and auto-fill missing opposite side cleanly,
  // clamping custom dt within 90% of neighboring span so inserting mid-span keys never shoots wild arcs
  const defaultSlope = hasPrev && hasNext ? computeAutoClampedSlope(-dtPrev, vPrev, 0, vCur, dtNext, vNext) : 0;
  let inH: BezierHandle2D;
  if (customIn) {
    const origDt = Math.min(-0.01, customIn.dt);
    const clampedDt = hasPrev ? Math.max(-dtPrev * 0.9, origDt) : origDt;
    const clampedDv = Math.abs(origDt - clampedDt) > 1e-6 ? customIn.dv * (clampedDt / origDt) : customIn.dv;
    inH = { dt: clampedDt, dv: clampedDv };
  } else {
    inH = { dt: -dtPrev / 3, dv: defaultSlope * (-dtPrev / 3) };
  }

  let outH: BezierHandle2D;
  if (customOut) {
    const origDt = Math.max(0.01, customOut.dt);
    const clampedDt = hasNext ? Math.min(dtNext * 0.9, origDt) : origDt;
    const clampedDv = Math.abs(origDt - clampedDt) > 1e-6 ? customOut.dv * (clampedDt / origDt) : customOut.dv;
    outH = { dt: clampedDt, dv: clampedDv };
  } else {
    outH = { dt: dtNext / 3, dv: defaultSlope * (dtNext / 3) };
  }

  if (mode === "aligned") {
    if (customOut && !customIn) {
      const slope = outH.dv / Math.max(0.01, outH.dt);
      inH = { dt: -dtPrev / 3, dv: slope * (-dtPrev / 3) };
    } else if (customIn && !customOut) {
      const slope = inH.dv / Math.min(-0.01, inH.dt);
      outH = { dt: dtNext / 3, dv: slope * (dtNext / 3) };
    }
  }

  return { mode, inHandle: inH, outHandle: outH };
}

function sampleBezierSegment(
  sorted: Keyframe[],
  idxA: number,
  idxB: number,
  x0: number,
  x3: number,
  xTarget: number,
  loop: boolean,
  durationFrames: number
): JointTransformValue {
  const a = sorted[idxA];
  const b = sorted[idxB];
  const pos: Vec3 = [0, 0, 0];
  const rotDeg: Vec3 = [0, 0, 0];

  const aPos = a.pos ?? [0, 0, 0];
  const bPos = b.pos ?? [0, 0, 0];
  const maxAxisDelta = Math.max(
    Math.abs(b.rotDeg[0] - a.rotDeg[0]),
    Math.abs(b.rotDeg[1] - a.rotDeg[1]),
    Math.abs(b.rotDeg[2] - a.rotDeg[2])
  );
  const bRotSafe: Vec3 = maxAxisDelta > 270 ? unwrapEulerNear(b.rotDeg, a.rotDeg) : b.rotDeg;

  for (let axis = 0 as 0 | 1 | 2; axis < 3; axis = (axis + 1) as 0 | 1 | 2) {
    const tARot = resolveKeyframeTangentHandles(sorted, idxA, "rot", axis, loop, durationFrames);
    const tBRot = resolveKeyframeTangentHandles(sorted, idxB, "rot", axis, loop, durationFrames);
    rotDeg[axis] = evaluateCubicBezierAtX(
      x0,
      a.rotDeg[axis],
      x0 + tARot.outHandle.dt,
      a.rotDeg[axis] + tARot.outHandle.dv,
      x3 + tBRot.inHandle.dt,
      bRotSafe[axis] + tBRot.inHandle.dv,
      x3,
      bRotSafe[axis],
      xTarget
    );

    const tAPos = resolveKeyframeTangentHandles(sorted, idxA, "pos", axis, loop, durationFrames);
    const tBPos = resolveKeyframeTangentHandles(sorted, idxB, "pos", axis, loop, durationFrames);
    pos[axis] = evaluateCubicBezierAtX(
      x0,
      aPos[axis],
      x0 + tAPos.outHandle.dt,
      aPos[axis] + tAPos.outHandle.dv,
      x3 + tBPos.inHandle.dt,
      bPos[axis] + tBPos.inHandle.dv,
      x3,
      bPos[axis],
      xTarget
    );
  }

  return { pos, rotDeg };
}

function usesBezierSegment(_a: Keyframe, b: Keyframe): boolean {
  return b.easing === "Bezier";
}

export function sampleTrackAtFrame(
  keyframes: Keyframe[] | undefined,
  frame: number,
  durationFrames: number,
  loop: boolean
): JointTransformValue {
  if (!keyframes || keyframes.length === 0) {
    return { pos: [0, 0, 0], rotDeg: [0, 0, 0] };
  }
  const sorted = sortKeyframes(keyframes);
  let f = frame;
  if (loop && durationFrames > 0) {
    f = ((frame % durationFrames) + durationFrames) % durationFrames;
  } else {
    f = Math.max(0, Math.min(durationFrames, frame));
  }

  if (sorted.length === 1) {
    const k = sorted[0];
    return { pos: k.pos ? [...k.pos] : [0, 0, 0], rotDeg: [...k.rotDeg] };
  }

  const lastIdx = sorted.length - 1;
  const last = sorted[lastIdx];

  if (f < sorted[0].frame) {
    if (loop && durationFrames > last.frame) {
      const span = durationFrames - last.frame + sorted[0].frame;
      if (span > 0) {
        const rawAlpha = (f + durationFrames - last.frame) / span;
        if (usesBezierSegment(last, sorted[0])) {
          return sampleBezierSegment(sorted, lastIdx, 0, 0, span, f + durationFrames - last.frame, true, durationFrames);
        }
        if (sorted[0].easing === "Spline") {
          return sampleSplineSegment(sorted, lastIdx, rawAlpha, true, durationFrames);
        }
        const alpha = evaluateEasing(sorted[0].easing, sorted[0].direction, rawAlpha);
        const pos = lerp3(last.pos ?? [0, 0, 0], sorted[0].pos ?? [0, 0, 0], alpha);
        const rotDeg = interpolateSegmentRotDeg(last.rotDeg, sorted[0].rotDeg, alpha);
        return { pos, rotDeg };
      }
    }
    const k = sorted[0];
    return { pos: k.pos ? [...k.pos] : [0, 0, 0], rotDeg: [...k.rotDeg] };
  }

  if (f >= last.frame) {
    if (loop && durationFrames > last.frame && sorted[0].frame < last.frame) {
      // Smoothly loop from last keyframe across boundary to sorted[0]
      const span = durationFrames - last.frame + sorted[0].frame;
      if (span > 0) {
        const rawAlpha = (f - last.frame) / span;
        if (usesBezierSegment(last, sorted[0])) {
          return sampleBezierSegment(sorted, lastIdx, 0, last.frame, last.frame + span, f, true, durationFrames);
        }
        if (sorted[0].easing === "Spline") {
          return sampleSplineSegment(sorted, lastIdx, rawAlpha, true, durationFrames);
        }
        const alpha = evaluateEasing(sorted[0].easing, sorted[0].direction, rawAlpha);
        const pos = lerp3(last.pos ?? [0, 0, 0], sorted[0].pos ?? [0, 0, 0], alpha);
        const rotDeg = interpolateSegmentRotDeg(last.rotDeg, sorted[0].rotDeg, alpha);
        return { pos, rotDeg };
      }
    }
    return { pos: last.pos ? [...last.pos] : [0, 0, 0], rotDeg: [...last.rotDeg] };
  }

  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (f >= a.frame && f <= b.frame) {
      const span = b.frame - a.frame;
      if (span <= 1e-6 || f === b.frame) {
        return { pos: b.pos ? [...b.pos] : [0, 0, 0], rotDeg: [...b.rotDeg] };
      }
      if (f === a.frame) {
        return { pos: a.pos ? [...a.pos] : [0, 0, 0], rotDeg: [...a.rotDeg] };
      }
      const rawAlpha = (f - a.frame) / span;
      if (usesBezierSegment(a, b)) {
        return sampleBezierSegment(sorted, i, i + 1, a.frame, b.frame, f, loop, durationFrames);
      }
      if (b.easing === "Spline") {
        return sampleSplineSegment(sorted, i, rawAlpha, loop, durationFrames);
      }
      const alpha = evaluateEasing(b.easing, b.direction, rawAlpha);
      const pos = lerp3(a.pos ?? [0, 0, 0], b.pos ?? [0, 0, 0], alpha);
      const rotDeg = interpolateSegmentRotDeg(a.rotDeg, b.rotDeg, alpha);
      return { pos, rotDeg };
    }
  }
  return { pos: last.pos ? [...last.pos] : [0, 0, 0], rotDeg: [...last.rotDeg] };
}

function wrapAngleNear(angleDeg: number, refDeg: number): number {
  const diff = ((((angleDeg - refDeg + 180) % 360) + 360) % 360) - 180;
  return refDeg + diff;
}

/**
 * Unwraps intrinsic XYZ Euler degrees onto the branch closest to `refDeg` (checking
 * both direct 360° wrapping and the exact XYZ gimbal dual `(x+180, 180-y, z+180)`),
 * eliminating +/-360° sawtooth jumps between keyframes in Curve Editor and samplers.
 */
export function unwrapEulerNear(rawDeg: Vec3, refDeg: Vec3): Vec3 {
  const candA: Vec3 = [
    wrapAngleNear(rawDeg[0], refDeg[0]),
    wrapAngleNear(rawDeg[1], refDeg[1]),
    wrapAngleNear(rawDeg[2], refDeg[2]),
  ];
  const candB: Vec3 = [
    wrapAngleNear(rawDeg[0] + 180, refDeg[0]),
    wrapAngleNear(180 - rawDeg[1], refDeg[1]),
    wrapAngleNear(rawDeg[2] + 180, refDeg[2]),
  ];
  const distSqA =
    (candA[0] - refDeg[0]) ** 2 + (candA[1] - refDeg[1]) ** 2 + (candA[2] - refDeg[2]) ** 2;
  const distSqB =
    (candB[0] - refDeg[0]) ** 2 + (candB[1] - refDeg[1]) ** 2 + (candB[2] - refDeg[2]) ** 2;
  return distSqB < distSqA ? candB : candA;
}

/**
 * Interpolates a rotation segment cleanly: honors shortest-path quaternion SLERP for normal
 * rotations (<= 175° per axis) and legacy wrap seams (> 270°), while routing intentional
 * wide swings (e.g. -50° -> +139° arm sweeps) smoothly via two-half SLERP through the
 * authored Euler midpoint instead of flipping backward over the character's head.
 */
function interpolateSegmentRotDeg(aRot: Vec3, bRot: Vec3, alpha: number): Vec3 {
  const qa = quatFromEulerXYZDeg(aRot);
  const qb = quatFromEulerXYZDeg(bRot);
  const eulerTarget = lerp3(aRot, bRot, alpha);
  const maxAxisDelta = Math.max(
    Math.abs(bRot[0] - aRot[0]),
    Math.abs(bRot[1] - aRot[1]),
    Math.abs(bRot[2] - aRot[2])
  );

  if (maxAxisDelta > 175 && maxAxisDelta <= 270) {
    const qMidShort = quatSlerpSafe(qa, qb, 0.5);
    const qMidEuler = quatFromEulerXYZDeg(lerp3(aRot, bRot, 0.5));
    const midDot = Math.abs(
      qMidShort[0] * qMidEuler[0] +
        qMidShort[1] * qMidEuler[1] +
        qMidShort[2] * qMidEuler[2] +
        qMidShort[3] * qMidEuler[3]
    );
    if (midDot < 0.5) {
      const clampedA = Math.max(0, Math.min(1, alpha));
      const q =
        clampedA <= 0.5
          ? quatSlerpSafe(qa, qMidEuler, clampedA * 2)
          : quatSlerpSafe(qMidEuler, qb, (clampedA - 0.5) * 2);
      return unwrapEulerNear(eulerXYZDegFromQuat(q), eulerTarget);
    }
  }

  return unwrapEulerNear(eulerXYZDegFromQuat(quatSlerpSafe(qa, qb, alpha)), eulerTarget);
}

function quatSlerpSafe(a: Quat, b: Quat, t: number): Quat {
  // Handle overshoot smoothly when Back/Elastic pushes t < 0 or t > 1
  if (t >= 0 && t <= 1) {
    let [bx, by, bz, bw] = b;
    let cos = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
    if (cos < 0) {
      cos = -cos;
      bx = -bx;
      by = -by;
      bz = -bz;
      bw = -bw;
    }
    if (cos > 0.9995) {
      const rx = a[0] + (bx - a[0]) * t;
      const ry = a[1] + (by - a[1]) * t;
      const rz = a[2] + (bz - a[2]) * t;
      const rw = a[3] + (bw - a[3]) * t;
      const l = Math.hypot(rx, ry, rz, rw) || 1;
      return [rx / l, ry / l, rz / l, rw / l];
    }
    const theta0 = Math.acos(Math.max(-1, Math.min(1, cos)));
    const theta = theta0 * t;
    const sinTheta = Math.sin(theta);
    const sinTheta0 = Math.sin(theta0);
    const s0 = Math.cos(theta) - (cos * sinTheta) / sinTheta0;
    const s1 = sinTheta / sinTheta0;
    return [a[0] * s0 + bx * s1, a[1] * s0 + by * s1, a[2] * s0 + bz * s1, a[3] * s0 + bw * s1];
  }
  // Extrapolated slerp for Back/Elastic overshoot
  let [bx, by, bz, bw] = b;
  let cos = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
  if (cos < 0) {
    cos = -cos;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }
  const theta0 = Math.acos(Math.max(-1, Math.min(1, cos)));
  if (theta0 < 1e-4) return b;
  const theta = theta0 * t;
  const s0 = Math.sin(theta0 - theta) / Math.sin(theta0);
  const s1 = Math.sin(theta) / Math.sin(theta0);
  const rx = a[0] * s0 + bx * s1;
  const ry = a[1] * s0 + by * s1;
  const rz = a[2] * s0 + bz * s1;
  const rw = a[3] * s0 + bw * s1;
  const l = Math.hypot(rx, ry, rz, rw) || 1;
  return [rx / l, ry / l, rz / l, rw / l];
}

function evaluateRawClipPose(clip: RigClip, frame: number): PoseValues {
  const pose = createRestPose();
  for (const name of R6_HIERARCHY_ORDER) {
    const kfs = clip.tracks[name];
    if (kfs && kfs.length > 0) {
      pose[name] = sampleTrackAtFrame(kfs, frame, clip.durationFrames, clip.loop);
    }
  }
  return pose;
}

export function evaluateClipPose(clip: RigClip, frame: number): PoseValues {
  let pose = evaluateRawClipPose(clip, frame);
  const f =
    clip.loop && clip.durationFrames > 0
      ? ((frame % clip.durationFrames) + clip.durationFrames) % clip.durationFrames
      : Math.max(0, Math.min(clip.durationFrames, frame));

  for (const j of R6_HIERARCHY_ORDER) {
    const kfs = clip.tracks[j];
    if (!kfs || kfs.length < 2) continue;
    const sorted = sortKeyframes(kfs);
    let segA: Keyframe | null = null;
    let segB: Keyframe | null = null;
    for (let i = 0; i < sorted.length - 1; i++) {
      if (f > sorted[i].frame && f < sorted[i + 1].frame) {
        segA = sorted[i];
        segB = sorted[i + 1];
        break;
      }
    }
    if (!segA || !segB) continue;
    if (segB.pathMode !== "straight" && segB.pathMode !== "curved") continue;

    const rawAlpha = (f - segA.frame) / Math.max(1e-5, segB.frame - segA.frame);
    const curveStyle = segB.easing === "Bezier" || segB.easing === "Spline" ? "Cubic" : segB.easing;
    const alpha = evaluateEasing(curveStyle, segB.direction, rawAlpha);

    const fkA = evaluateFK(evaluateRawClipPose(clip, segA.frame));
    const fkB = evaluateFK(evaluateRawClipPose(clip, segB.frame));
    const ptA = j === "Torso" || j === "HumanoidRootPart" ? fkA[j].center : fkA[j].tipWorld;
    const ptB = j === "Torso" || j === "HumanoidRootPart" ? fkB[j].center : fkB[j].tipWorld;
    const straightPt = lerp3(ptA, ptB, alpha);

    let desiredWorld = straightPt;
    if (segB.pathMode === "curved") {
      const fkNow = evaluateFK(pose);
      const torsoRight = norm3(quatRotateVec3(fkNow.Torso.rotationQuat, [1, 0, 0]));
      const torsoFwd = fkNow.Torso.forward;
      const dir = segB.arcDirection ?? "auto";
      let bendDir: Vec3;
      switch (dir) {
        case "up":
          bendDir = [0, 1, 0];
          break;
        case "down":
          bendDir = [0, -1, 0];
          break;
        case "right":
          bendDir = torsoRight;
          break;
        case "left":
          bendDir = scale3(torsoRight, -1);
          break;
        case "out":
          bendDir = torsoFwd;
          break;
        case "in":
          bendDir = scale3(torsoFwd, -1);
          break;
        default:
          bendDir =
            j === "Right Arm"
              ? norm3(add3(torsoRight, [0, 0.55, 0]))
              : j === "Left Arm"
                ? norm3(add3(scale3(torsoRight, -1), [0, 0.55, 0]))
                : [0, 1, 0];
          break;
      }
      const arcWeight = Math.sin(Math.PI * Math.max(0, Math.min(1, alpha)));
      const amp = Math.max(0.05, Math.min(2.5, segB.arcAmount ?? 0.75));
      desiredWorld = add3(straightPt, scale3(bendDir, amp * arcWeight));
    }

    pose = solveJointTrajectoryTarget(pose, j, desiredWorld, { floorLock: false, maxLimbStretch: 1.45 });
  }
  return pose;
}

/** Exact Roblox R6 Motor6D Forward Kinematics matching CharacterRig.luau and AnimationController.luau */
export function evaluateFK(pose: PoseValues): Record<JointName, EvaluatedPart> {
  const out = {} as Record<JointName, EvaluatedPart>;

  const rootVal = pose.HumanoidRootPart;
  const rootPos: Vec3 = [rootVal.pos[0], R6_REST_ROOT_Y + rootVal.pos[1], rootVal.pos[2]];
  const rootQuat = quatFromEulerXYZDeg(rootVal.rotDeg);
  out.HumanoidRootPart = buildPart("HumanoidRootPart", rootPos, rootQuat);

  for (const name of R6_HIERARCHY_ORDER) {
    if (name === "HumanoidRootPart") continue;
    const desc = R6_JOINTS[name];
    const parent = out[desc.parent!];
    const jVal = pose[name];
    const localRot = quatFromEulerXYZDeg(jVal.rotDeg);
    const partRot = quatMul(parent.rotationQuat, localRot);
    const p0WithOffset = add3(desc.p0, jVal.pos);
    const worldAnchor = add3(parent.center, quatRotateVec3(parent.rotationQuat, p0WithOffset));
    const partCenter = sub3(worldAnchor, quatRotateVec3(partRot, desc.p1));
    out[name] = buildPart(name, partCenter, partRot);
  }

  return out;
}

function buildPart(name: JointName, center: Vec3, rotationQuat: Quat): EvaluatedPart {
  const desc = R6_JOINTS[name];
  const right = quatRotateVec3(rotationQuat, [1, 0, 0]);
  const up = quatRotateVec3(rotationQuat, [0, 1, 0]);
  const forward = quatRotateVec3(rotationQuat, [0, 0, -1]);
  const baseWorld = add3(center, quatRotateVec3(rotationQuat, desc.baseOffsetLocal));
  const tipWorld = add3(center, quatRotateVec3(rotationQuat, desc.tipOffsetLocal));
  const hx = desc.size[0] * 0.5;
  const hy = desc.size[1] * 0.5;
  const hz = desc.size[2] * 0.5;
  const extentY = Math.abs(right[1]) * hx + Math.abs(up[1]) * hy + Math.abs(forward[1]) * hz;

  return {
    name,
    parent: desc.parent,
    motorName: desc.motorName,
    center,
    rotationQuat,
    forward,
    up,
    right,
    baseWorld,
    tipWorld,
    size: desc.size,
    minY: center[1] - extentY,
    maxY: center[1] + extentY,
  };
}

function quatFromBasis(right: Vec3, up: Vec3, back: Vec3): Quat {
  const m00 = right[0], m01 = up[0], m02 = back[0];
  const m10 = right[1], m11 = up[1], m12 = back[1];
  const m20 = right[2], m21 = up[2], m22 = back[2];
  const trace = m00 + m11 + m22;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1);
    return quatNorm([(m21 - m12) * s, (m02 - m20) * s, (m10 - m01) * s, 0.25 / s]);
  }
  if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    return quatNorm([0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s]);
  }
  if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    return quatNorm([(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s]);
  }
  const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
  return quatNorm([(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s]);
}

/** Analytical R6 aim solver: points a limb's centerline (-Y) cleanly toward `worldTarget`, with optional pole forward hint and axial twist. */
export function solveLimbAim(
  pose: PoseValues,
  limb: LimbJoint,
  worldTarget: Vec3,
  twistDeg = 0,
  poleForwardWorld?: Vec3
): Vec3 {
  const fk = evaluateFK(pose);
  const torso = fk.Torso;
  const desc = R6_JOINTS[limb];
  // Limb top-center aligned with shoulder/hip height rather than inner torso edge for natural reach
  const limbPivotLocalInTorso = add3(desc.p0, [-desc.p1[0], 0, -desc.p1[2]]);
  const pivotWorld = add3(torso.center, quatRotateVec3(torso.rotationQuat, limbPivotLocalInTorso));
  const dirWorld = norm3(sub3(worldTarget, pivotWorld));

  let worldRot: Quat;
  if (poleForwardWorld) {
    const up = scale3(dirWorld, -1);
    let orthoFwd = sub3(poleForwardWorld, scale3(up, dot3(poleForwardWorld, up)));
    if (len3(orthoFwd) < 1e-4) {
      const fallback: Vec3 = Math.abs(up[2]) < 0.9 ? [0, 0, -1] : [0, 1, 0];
      orthoFwd = sub3(fallback, scale3(up, dot3(fallback, up)));
    }
    const fwd = norm3(orthoFwd);
    const back = scale3(fwd, -1);
    const right = norm3(cross3(up, back));
    worldRot = quatFromBasis(right, up, back);
  } else {
    worldRot = quatFromUnitVectors([0, -1, 0], dirWorld);
  }

  if (Math.abs(twistDeg) > 1e-4) {
    worldRot = quatMul(quatFromAxisAngle(dirWorld, twistDeg * DEG2RAD), worldRot);
  }
  const localRot = quatMul(quatConjugate(torso.rotationQuat), worldRot);
  return round3(eulerXYZDegFromQuat(localRot), 2);
}

/** Rotates Neck so Head points forward (-Z) toward `worldTarget`. */
export function solveHeadLookAt(pose: PoseValues, worldTarget: Vec3): Vec3 {
  const fk = evaluateFK(pose);
  const torso = fk.Torso;
  const head = fk.Head;
  const dir = norm3(sub3(worldTarget, head.center));
  const yawWorld = Math.atan2(-dir[0], -dir[2]);
  const horiz = Math.hypot(dir[0], dir[2]);
  const pitchWorld = Math.atan2(dir[1], Math.max(1e-5, horiz));
  const desiredWorld = quatFromEulerXYZDeg([(pitchWorld * 180) / Math.PI, (yawWorld * 180) / Math.PI, 0]);
  const localRot = quatMul(quatConjugate(torso.rotationQuat), desiredWorld);
  return round3(eulerXYZDegFromQuat(localRot), 2);
}

/** Shifts Torso (RootJoint, Roblox-native) or HumanoidRootPart Y so the chosen stance foot sits cleanly at floorY. */
export function solvePlantFeet(
  pose: PoseValues,
  mode: "none" | "lowest" | "left" | "right" | "both",
  floorY = 0,
  plantTarget: "Torso" | "HumanoidRootPart" = "Torso"
): PoseValues {
  if (mode === "none") return pose;
  const next = clonePose(pose);
  const fk = evaluateFK(next);
  let footY: number;
  if (mode === "left") {
    footY = fk["Left Leg"].minY;
  } else if (mode === "right") {
    footY = fk["Right Leg"].minY;
  } else {
    footY = Math.min(fk["Left Leg"].minY, fk["Right Leg"].minY);
  }
  const deltaY = floorY - footY;
  next[plantTarget].pos[1] = Math.round((next[plantTarget].pos[1] + deltaY) * 1000) / 1000;
  return next;
}

function roundScalar(n: number, decimals = 3): number {
  const f = Math.pow(10, decimals);
  return Math.round(n * f) / f;
}

function safeRestSpreadX(footX: number, leg: "Left Leg" | "Right Leg", torsoCenterX: number): number {
  const side = leg === "Left Leg" ? -1 : 1;
  const rel = side * (footX - torsoCenterX);
  return rel > 0.42 && rel < 0.54 ? torsoCenterX + side * 0.54 : footX;
}

/** Shifts Torso local XZ so torso tilt/roll pivots around the waist [0, -1, 0] instead of torso center. */
export function applyWaistPivotCompensation(pose: PoseValues): PoseValues {
  const next = clonePose(pose);
  const torsoQuat = quatFromEulerXYZDeg(next.Torso.rotDeg);
  const pelvisOffset = quatRotateVec3(torsoQuat, [0, -1, 0]);
  next.Torso.pos[0] = roundScalar(next.Torso.pos[0] - pelvisOffset[0], 3);
  next.Torso.pos[2] = roundScalar(next.Torso.pos[2] - pelvisOffset[2], 3);
  return next;
}

/**
 * Simulates a bent R6 knee on a solid leg block by tilting the thigh forward (-X world)
 * while aligning the foot sole/heel minY onto floorY (or footWorld[1]) without raising Torso.
 */
export function solveKneeBentFoot(
  pose: PoseValues,
  leg: "Left Leg" | "Right Leg",
  footWorld: Vec3,
  kneeBendDeg: number,
  floorY?: number,
  yawDeg = 0
): PoseValues {
  const next = clonePose(pose);
  const fkTorso = evaluateFK(next).Torso;
  const targetSurfaceY = floorY ?? footWorld[1];

  const bend = clampRange(kneeBendDeg, -45, 65);
  const worldYawQuat = quatFromEulerXYZDeg([0, yawDeg, 0]);
  const worldPitchQuat = quatFromEulerXYZDeg([-bend, 0, 0]);
  const legWorldQuat = quatNorm(quatMul(worldYawQuat, worldPitchQuat));
  const legLocalQuat = quatNorm(quatMul(quatConjugate(fkTorso.rotationQuat), legWorldQuat));

  next[leg].rotDeg = eulerXYZDegFromQuat(legLocalQuat).map((v) => roundScalar(v, 2)) as Vec3;
  next[leg].pos = [0, 0, 0];

  const baseEval = evaluateFK(next)[leg];
  const baseTip = baseEval.tipWorld;
  const heelOverhangY = baseTip[1] - baseEval.minY;
  const targetFoot: Vec3 = [footWorld[0], targetSurfaceY + heelOverhangY, footWorld[2]];

  const probe = (axis: 0 | 1 | 2): Vec3 => {
    const p = clonePose(next);
    p[leg].pos = [axis === 0 ? 1 : 0, axis === 1 ? 1 : 0, axis === 2 ? 1 : 0];
    return sub3(evaluateFK(p)[leg].tipWorld, baseTip);
  };

  const colX = probe(0);
  const colY = probe(1);
  const colZ = probe(2);
  const delta = sub3(targetFoot, baseTip);

  next[leg].pos = [
    roundScalar(dot3(delta, colX), 3),
    roundScalar(dot3(delta, colY), 3),
    roundScalar(dot3(delta, colZ), 3),
  ];
  return next;
}

/** Counter-rotates hips so selected stance foot soles lock onto target XZ ground anchors without skating. */
export function solvePinFeet(
  pose: PoseValues,
  mode: "none" | "left" | "right" | "both",
  anchors: { left?: Vec3; right?: Vec3 },
  floorY = 0,
  plantTarget: "Torso" | "HumanoidRootPart" = "Torso",
  options?: {
    preserveTorsoDrop?: boolean;
    leftKneeBendDeg?: number;
    rightKneeBendDeg?: number;
  }
): PoseValues {
  if (mode === "none") return pose;
  let next = clonePose(pose);
  const fk = evaluateFK(next);

  const hasCustomKnee =
    Boolean(options?.preserveTorsoDrop) ||
    typeof options?.leftKneeBendDeg === "number" ||
    typeof options?.rightKneeBendDeg === "number";

  if (hasCustomKnee) {
    const torsoDrop = Math.max(0, 3 - (fk.Torso.center[1] - floorY));
    const autoBend = torsoDrop > 0.04 ? clampRange(torsoDrop * 65, 8, 28) : 0;
    const leftBend = typeof options?.leftKneeBendDeg === "number" ? options.leftKneeBendDeg : autoBend;
    const rightBend = typeof options?.rightKneeBendDeg === "number" ? options.rightKneeBendDeg : autoBend;

    if (mode === "left" || mode === "both") {
      const a = anchors.left ?? fk["Left Leg"].tipWorld;
      const safeX = anchors.left ? a[0] : safeRestSpreadX(a[0], "Left Leg", fk.Torso.center[0]);
      next = solveKneeBentFoot(next, "Left Leg", [safeX, floorY, a[2]], leftBend, floorY);
    }
    if (mode === "right" || mode === "both") {
      const a = anchors.right ?? fk["Right Leg"].tipWorld;
      const safeX = anchors.right ? a[0] : safeRestSpreadX(a[0], "Right Leg", fk.Torso.center[0]);
      next = solveKneeBentFoot(next, "Right Leg", [safeX, floorY, a[2]], rightBend, floorY);
    }
    return next;
  }

  const kneePole = fk.Torso.forward;

  if (mode === "left" || mode === "both") {
    const a = anchors.left ?? fk["Left Leg"].tipWorld;
    next["Left Leg"].rotDeg = solveLimbAim(next, "Left Leg", [a[0], floorY, a[2]], 0, kneePole);
  }
  if (mode === "right" || mode === "both") {
    const a = anchors.right ?? fk["Right Leg"].tipWorld;
    next["Right Leg"].rotDeg = solveLimbAim(next, "Right Leg", [a[0], floorY, a[2]], 0, kneePole);
  }
  return solvePlantFeet(next, mode, floorY, plantTarget);
}

export type MirrorScope = "all" | "arms" | "legs";

/** Mirrors a Pose Left <-> Right cleanly while preserving anatomical yaw/roll handedness. */
export function mirrorPoseLR(pose: PoseValues, scope: MirrorScope = "all"): PoseValues {
  const m = clonePose(pose);
  const mirrorVec = (v: Vec3): Vec3 => [-v[0], v[1], v[2]];
  const mirrorRot = (r: Vec3): Vec3 => [r[0], -r[1], -r[2]];

  if (scope === "all") {
    m.HumanoidRootPart.pos = mirrorVec(pose.HumanoidRootPart.pos);
    m.HumanoidRootPart.rotDeg = mirrorRot(pose.HumanoidRootPart.rotDeg);
    m.Torso.pos = mirrorVec(pose.Torso.pos);
    m.Torso.rotDeg = mirrorRot(pose.Torso.rotDeg);
    m.Head.pos = mirrorVec(pose.Head.pos);
    m.Head.rotDeg = mirrorRot(pose.Head.rotDeg);
  }
  if (scope === "all" || scope === "arms") {
    m["Left Arm"] = { pos: mirrorVec(pose["Right Arm"].pos), rotDeg: mirrorRot(pose["Right Arm"].rotDeg) };
    m["Right Arm"] = { pos: mirrorVec(pose["Left Arm"].pos), rotDeg: mirrorRot(pose["Left Arm"].rotDeg) };
  }
  if (scope === "all" || scope === "legs") {
    m["Left Leg"] = { pos: mirrorVec(pose["Right Leg"].pos), rotDeg: mirrorRot(pose["Right Leg"].rotDeg) };
    m["Right Leg"] = { pos: mirrorVec(pose["Left Leg"].pos), rotDeg: mirrorRot(pose["Left Leg"].rotDeg) };
  }
  return m;
}

const SOCKETED_R6_PARTS: JointName[] = ["Head", "Left Arm", "Right Arm", "Left Leg", "Right Leg"];

/** Resets drifted limb & head socket translation offsets back to [0, 0, 0] while keeping rotations. */
export function reattachLimbSockets(pose: PoseValues): PoseValues {
  const next = clonePose(pose);
  for (const joint of SOCKETED_R6_PARTS) {
    next[joint].pos = [0, 0, 0];
  }
  return next;
}

/** Returns true if Head, Arms, or Legs have detached non-zero socket offsets. */
export function hasDetachedLimbSockets(pose: PoseValues, eps = 1e-3): boolean {
  return SOCKETED_R6_PARTS.some((joint) => pose[joint].pos.some((v) => Math.abs(v) > eps));
}

/** Returns the closest keyframe strictly before and strictly after `frame` across the entire clip. */
export function findAdjacentClipKeyframes(
  clip: RigClip,
  frame: number
): { prevFrame: number | null; nextFrame: number | null } {
  const frames = new Set<number>();
  for (const joint of R6_HIERARCHY_ORDER) {
    const kfs = clip.tracks[joint];
    if (!kfs) continue;
    for (const k of kfs) {
      frames.add(Math.round(k.frame));
    }
  }
  const sorted = [...frames].sort((a, b) => a - b);
  let prevFrame: number | null = null;
  let nextFrame: number | null = null;
  for (const f of sorted) {
    if (f < frame) prevFrame = f;
    else if (f > frame) {
      nextFrame = f;
      break;
    }
  }
  return { prevFrame, nextFrame };
}

export function mirrorClipLR(clip: RigClip): RigClip {
  const mirrorPos = (v?: Vec3): Vec3 | undefined => (v ? [-v[0], v[1], v[2]] : undefined);
  const mirrorRot = (r: Vec3): Vec3 => [r[0], -r[1], -r[2]];
  const mapList = (kfs?: Keyframe[]): Keyframe[] | undefined =>
    kfs?.map((k) => ({ ...k, pos: mirrorPos(k.pos), rotDeg: mirrorRot(k.rotDeg) }));

  return {
    ...clip,
    tracks: {
      HumanoidRootPart: mapList(clip.tracks.HumanoidRootPart),
      Torso: mapList(clip.tracks.Torso),
      Head: mapList(clip.tracks.Head),
      "Left Arm": mapList(clip.tracks["Right Arm"]),
      "Right Arm": mapList(clip.tracks["Left Arm"]),
      "Left Leg": mapList(clip.tracks["Right Leg"]),
      "Right Leg": mapList(clip.tracks["Left Leg"]),
    },
    updatedAt: new Date().toISOString(),
  };
}

export function completeMirrorCycleLR(clip: RigClip): RigClip {
  if (clip.durationFrames < 2) return clip;
  const dur = clip.durationFrames;
  const half = dur / 2;

  const flipChan = (
    chan: ChannelTangents | undefined,
    flipAxes: [boolean, boolean, boolean]
  ): ChannelTangents | undefined => {
    if (!chan) return undefined;
    const mapTriple = (
      arr?: [BezierHandle2D, BezierHandle2D, BezierHandle2D]
    ): [BezierHandle2D, BezierHandle2D, BezierHandle2D] | undefined => {
      if (!arr) return undefined;
      return [
        flipAxes[0] ? { dt: arr[0].dt, dv: -arr[0].dv } : { ...arr[0] },
        flipAxes[1] ? { dt: arr[1].dt, dv: -arr[1].dv } : { ...arr[1] },
        flipAxes[2] ? { dt: arr[2].dt, dv: -arr[2].dv } : { ...arr[2] },
      ];
    };
    return {
      mode: chan.mode,
      ...(chan.in ? { in: mapTriple(chan.in) } : {}),
      ...(chan.out ? { out: mapTriple(chan.out) } : {}),
    };
  };

  const cloneKf = (k: Keyframe, frame: number, mirror: boolean): Keyframe => {
    const cleanPos: Vec3 | undefined = k.pos
      ? mirror
        ? [-k.pos[0], k.pos[1], k.pos[2]]
        : [...k.pos]
      : undefined;
    const cleanRot: Vec3 = mirror ? [k.rotDeg[0], -k.rotDeg[1], -k.rotDeg[2]] : [...k.rotDeg];
    const nextArcDir =
      mirror && k.arcDirection === "left"
        ? "right"
        : mirror && k.arcDirection === "right"
          ? "left"
          : k.arcDirection;
    return {
      ...k,
      frame,
      ...(cleanPos ? { pos: cleanPos } : { pos: undefined }),
      rotDeg: cleanRot,
      ...(nextArcDir ? { arcDirection: nextArcDir } : {}),
      ...(k.rotTangents
        ? { rotTangents: mirror ? flipChan(k.rotTangents, [false, true, true]) : k.rotTangents }
        : {}),
      ...(k.posTangents
        ? { posTangents: mirror ? flipChan(k.posTangents, [true, false, false]) : k.posTangents }
        : {}),
    };
  };

  const buildTrack = (firstHalfSrc?: Keyframe[], secondHalfSrc?: Keyframe[]): Keyframe[] | undefined => {
    const h1 = sortKeyframes(firstHalfSrc ?? []).filter((k) => k.frame >= 0 && k.frame < half);
    const h2Src = sortKeyframes(secondHalfSrc ?? []).filter((k) => k.frame >= 0 && k.frame < half);
    if (h1.length === 0 && h2Src.length === 0) return undefined;

    const byFrame = new Map<number, Keyframe>();
    for (const k of h1) {
      byFrame.set(Math.round(k.frame), cloneKf(k, Math.round(k.frame), false));
    }
    for (const k of h2Src) {
      const f2 = Math.min(dur, Math.round(k.frame + half));
      byFrame.set(f2, cloneKf(k, f2, true));
    }
    const zeroKey = h1.find((k) => Math.round(k.frame) === 0);
    if (zeroKey) {
      byFrame.set(dur, cloneKf(zeroKey, dur, false));
    }
    return Array.from(byFrame.values()).sort((a, b) => a.frame - b.frame);
  };

  return {
    ...clip,
    loop: true,
    tracks: {
      HumanoidRootPart: buildTrack(clip.tracks.HumanoidRootPart, clip.tracks.HumanoidRootPart),
      Torso: buildTrack(clip.tracks.Torso, clip.tracks.Torso),
      Head: buildTrack(clip.tracks.Head, clip.tracks.Head),
      "Left Arm": buildTrack(clip.tracks["Left Arm"], clip.tracks["Right Arm"]),
      "Right Arm": buildTrack(clip.tracks["Right Arm"], clip.tracks["Left Arm"]),
      "Left Leg": buildTrack(clip.tracks["Left Leg"], clip.tracks["Right Leg"]),
      "Right Leg": buildTrack(clip.tracks["Right Leg"], clip.tracks["Left Leg"]),
    },
    updatedAt: new Date().toISOString(),
  };
}

/** Detects pairwise OBB overlap depth across R6 limbs, Torso, and Head (excluding upper shoulder ball-joint cap). */
export function detectSelfCollisions(
  fk: Record<JointName, EvaluatedPart>,
  marginInset = 0.04
): SelfCollisionHit[] {
  const hits: SelfCollisionHit[] = [];
  for (const [aName, bName] of R6_SELF_COLLISION_PAIRS) {
    const a = fk[aName];
    const b = fk[bName];

    let aCenter = a.center;
    let aHalfY = Math.max(0.05, a.size[1] * 0.5 - marginInset);
    if (bName === "Torso" && (aName === "Left Arm" || aName === "Right Arm")) {
      aCenter = add3(a.center, scale3(a.up, -0.3));
      aHalfY = 0.65;
    }

    const depth = obbOverlapDepth(
      {
        center: aCenter,
        axes: [a.right, a.up, a.forward],
        half: [
          Math.max(0.05, a.size[0] * 0.5 - marginInset),
          aHalfY,
          Math.max(0.05, a.size[2] * 0.5 - marginInset),
        ],
      },
      {
        center: b.center,
        axes: [b.right, b.up, b.forward],
        half: [
          Math.max(0.05, b.size[0] * 0.5 - marginInset),
          Math.max(0.05, b.size[1] * 0.5 - marginInset),
          Math.max(0.05, b.size[2] * 0.5 - marginInset),
        ],
      }
    );
    if (depth > 0.02) {
      hits.push({
        partA: aName,
        partB: bName,
        depthStuds: Math.round(depth * 1000) / 1000,
      });
    }
  }
  return hits;
}

function clampRange(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function applyKneeTuckOffset(leg: JointTransformValue, amount: number) {
  const t = clampRange(amount, 0, 1);
  if (t <= 1e-4) return;
  if (leg.rotDeg[0] > 12) {
    leg.pos[1] = roundScalar(leg.pos[1] + 0.48 * t, 3);
    leg.pos[2] = roundScalar(leg.pos[2] - 0.22 * t, 3);
    leg.rotDeg[0] = roundScalar(leg.rotDeg[0] + 18 * t, 2);
  } else {
    leg.pos[1] = roundScalar(leg.pos[1] + 0.22 * t, 3);
    leg.pos[2] = roundScalar(leg.pos[2] + 0.12 * t, 3);
    leg.rotDeg[0] = roundScalar(leg.rotDeg[0] - 22 * t, 2);
  }
}

function applyElbowFoldOffset(arm: JointTransformValue, sideSign: -1 | 1, amount: number) {
  const v = clampRange(amount, -1, 1);
  if (Math.abs(v) <= 1e-4) return;
  if (v > 0) {
    arm.pos[1] = Math.round((arm.pos[1] + 0.30 * v) * 1000) / 1000;
    arm.pos[2] = Math.round((arm.pos[2] + 0.16 * v) * 1000) / 1000;
    arm.pos[0] = Math.round((arm.pos[0] + sideSign * 0.14 * v) * 1000) / 1000;
    arm.rotDeg[2] = Math.round((arm.rotDeg[2] + sideSign * 10 * v) * 100) / 100;
  } else {
    const mag = -v;
    arm.pos[2] = Math.round((arm.pos[2] - 0.55 * mag) * 1000) / 1000;
    arm.pos[0] = Math.round((arm.pos[0] - sideSign * 0.05 * mag) * 1000) / 1000;
  }
}

function resolveArmTorsoClearance(pose: PoseValues) {
  for (let iter = 0; iter < 10; iter++) {
    const hits = detectSelfCollisions(evaluateFK(pose)).filter(
      (h) => (h.partA === "Left Arm" || h.partA === "Right Arm") && (h.partB === "Torso" || h.partB === "Head")
    );
    if (hits.length === 0) break;
    for (const h of hits) {
      const arm = pose[h.partA];
      const sideSign = h.partA === "Left Arm" ? -1 : 1;
      arm.pos[0] = Math.round((arm.pos[0] + sideSign * 0.07) * 1000) / 1000;
      arm.pos[2] = Math.round((arm.pos[2] - 0.05) * 1000) / 1000;
      arm.rotDeg[2] = Math.round((arm.rotDeg[2] + sideSign * 4) * 100) / 100;
    }
  }
}

function applyContraTwistOffset(pose: PoseValues, amount: number) {
  const c = clampRange(amount, -1, 1);
  if (Math.abs(c) <= 1e-4) return;
  pose.Torso.rotDeg[1] = Math.round((pose.Torso.rotDeg[1] + 28 * c) * 100) / 100;
  pose.Torso.rotDeg[2] = Math.round((pose.Torso.rotDeg[2] - 6 * c) * 100) / 100;
  pose.Head.rotDeg[1] = Math.round((pose.Head.rotDeg[1] - 22 * c) * 100) / 100;
  pose.Head.rotDeg[2] = Math.round((pose.Head.rotDeg[2] + 5 * c) * 100) / 100;
  pose["Left Leg"].rotDeg[0] = Math.round((pose["Left Leg"].rotDeg[0] + 10 * c) * 100) / 100;
  pose["Right Leg"].rotDeg[0] = Math.round((pose["Right Leg"].rotDeg[0] - 10 * c) * 100) / 100;
  pose["Left Arm"].rotDeg[2] = Math.round((pose["Left Arm"].rotDeg[2] - 4 * c) * 100) / 100;
  pose["Right Arm"].rotDeg[2] = Math.round((pose["Right Arm"].rotDeg[2] - 4 * c) * 100) / 100;
}

function applyTorsoBendOffset(pose: PoseValues, amount: number, skipWaistShift = false) {
  const b = clampRange(amount, -1, 1);
  if (Math.abs(b) <= 1e-4) return;
  pose.Torso.rotDeg[0] = roundScalar(pose.Torso.rotDeg[0] - 18 * b, 2);
  pose.Head.rotDeg[0] = roundScalar(pose.Head.rotDeg[0] + 13 * b, 2);
  if (!skipWaistShift) {
    pose.Torso.pos[2] = roundScalar(pose.Torso.pos[2] - 0.14 * b, 3);
    if (b > 0) {
      pose.Torso.pos[1] = roundScalar(pose.Torso.pos[1] - 0.06 * b, 3);
      pose["Left Leg"].pos[1] = roundScalar(pose["Left Leg"].pos[1] + 0.05 * b, 3);
      pose["Right Leg"].pos[1] = roundScalar(pose["Right Leg"].pos[1] + 0.05 * b, 3);
    }
  }
}

/** Applies R6 stylization techniques (fake knee bend/tuck, elbow fold/piston smear, squash, contra twist, torso bend, waist pivot, shoulder clearance). */
export function applyR6StyleHelpers(basePose: PoseValues, style: StyleHelperRequest): PoseValues {
  let next = clonePose(basePose);
  const preStyleFk = evaluateFK(next);
  let squashKneeDeg: number | undefined;

  if (typeof style.torsoSquash === "number" && style.torsoSquash > 1e-4) {
    const s = clampRange(style.torsoSquash, 0, 1);
    next.Torso.pos[1] = roundScalar(next.Torso.pos[1] - 0.46 * s, 3);
    next.Torso.rotDeg[0] = roundScalar(next.Torso.rotDeg[0] - 10 * s, 2);
    squashKneeDeg = 24 * s;
  }
  if (typeof style.contraTwist === "number") applyContraTwistOffset(next, style.contraTwist);
  if (typeof style.torsoBend === "number") applyTorsoBendOffset(next, style.torsoBend, Boolean(style.waistPivot));
  if (style.waistPivot) next = applyWaistPivotCompensation(next);

  const leftBend = typeof style.leftKneeBendDeg === "number" ? style.leftKneeBendDeg : squashKneeDeg;
  const rightBend = typeof style.rightKneeBendDeg === "number" ? style.rightKneeBendDeg : squashKneeDeg;

  if (typeof leftBend === "number") {
    const basePart = preStyleFk["Left Leg"];
    const safeX = safeRestSpreadX(basePart.tipWorld[0], "Left Leg", preStyleFk.Torso.center[0]);
    next = solveKneeBentFoot(next, "Left Leg", [safeX, basePart.tipWorld[1], basePart.tipWorld[2]], leftBend, basePart.minY);
  } else if (typeof style.leftKneeTuck === "number") {
    applyKneeTuckOffset(next["Left Leg"], style.leftKneeTuck);
  }

  if (typeof rightBend === "number") {
    const basePart = preStyleFk["Right Leg"];
    const safeX = safeRestSpreadX(basePart.tipWorld[0], "Right Leg", preStyleFk.Torso.center[0]);
    next = solveKneeBentFoot(next, "Right Leg", [safeX, basePart.tipWorld[1], basePart.tipWorld[2]], rightBend, basePart.minY);
  } else if (typeof style.rightKneeTuck === "number") {
    applyKneeTuckOffset(next["Right Leg"], style.rightKneeTuck);
  }

  if (typeof style.leftElbowFold === "number") applyElbowFoldOffset(next["Left Arm"], -1, style.leftElbowFold);
  if (typeof style.rightElbowFold === "number") applyElbowFoldOffset(next["Right Arm"], 1, style.rightElbowFold);
  if (style.shoulderClearance) resolveArmTorsoClearance(next);
  return next;
}

/** Applies FK deltas + optional analytical IK constraints + R6 style helpers + foot pinning cleanly into a pose. */
export function applyIkPoseRequest(basePose: PoseValues, req: IkPoseRequest): PoseValues {
  let next = clonePose(basePose);
  const preFk = evaluateFK(basePose);
  if (req.fk) {
    for (const key of Object.keys(req.fk) as JointName[]) {
      const patch = req.fk[key];
      if (!patch) continue;
      if (patch.pos) next[key].pos = [...patch.pos];
      if (patch.rotDeg) next[key].rotDeg = [...patch.rotDeg];
    }
  }
  if (req.ik) {
    const follow = Math.max(0, Math.min(1, req.ik.torsoFollow ?? 0));
    if (follow > 1e-3 && (req.ik.rightHandTarget || req.ik.leftHandTarget)) {
      const isRight = Boolean(req.ik.rightHandTarget);
      const tgt = (req.ik.rightHandTarget ?? req.ik.leftHandTarget)!;
      const dx = tgt[0] - preFk.Torso.center[0];
      const dz = -(tgt[2] - preFk.Torso.center[2]);
      const dy = tgt[1] - preFk.Torso.center[1];
      const sideBiasYaw = isRight ? 28 : -28;
      const aimYaw = (Math.atan2(-dx, Math.max(0.25, dz)) * 180) / Math.PI;
      const targetYaw = Math.max(-45, Math.min(45, sideBiasYaw + aimYaw * 0.45));
      const targetPitch = Math.max(-20, Math.min(12, -8 + dy * 4));
      next.Torso.rotDeg = [
        Math.round((next.Torso.rotDeg[0] + (targetPitch - next.Torso.rotDeg[0]) * follow) * 100) / 100,
        Math.round((next.Torso.rotDeg[1] + (targetYaw - next.Torso.rotDeg[1]) * follow) * 100) / 100,
        next.Torso.rotDeg[2],
      ];
    }

    if (req.ik.leftHandTarget) {
      next["Left Arm"].rotDeg = solveLimbAim(next, "Left Arm", req.ik.leftHandTarget, 0, req.ik.leftArmPole);
    }
    if (req.ik.rightHandTarget) {
      next["Right Arm"].rotDeg = solveLimbAim(next, "Right Arm", req.ik.rightHandTarget, 0, req.ik.rightArmPole);
    }
    if (req.ik.leftFootTarget) {
      next["Left Leg"].rotDeg = solveLimbAim(next, "Left Leg", req.ik.leftFootTarget, 0, req.ik.leftLegPole ?? [0, 0, -1]);
    }
    if (req.ik.rightFootTarget) {
      next["Right Leg"].rotDeg = solveLimbAim(next, "Right Leg", req.ik.rightFootTarget, 0, req.ik.rightLegPole ?? [0, 0, -1]);
    }
    if (req.ik.lookAt) {
      next.Head.rotDeg = solveHeadLookAt(next, req.ik.lookAt);
    }
  }

  if (req.style) {
    next = applyR6StyleHelpers(next, req.style);
  }

  if (req.ik) {
    const plantTarget = req.ik.plantTarget ?? "Torso";
    const floorY = req.ik.floorY ?? 0;
    const squashBend =
      typeof req.style?.torsoSquash === "number" && req.style.torsoSquash > 1e-4
        ? 24 * clampRange(req.style.torsoSquash, 0, 1)
        : undefined;
    const leftBend = req.ik.leftKneeBendDeg ?? req.style?.leftKneeBendDeg ?? squashBend;
    const rightBend = req.ik.rightKneeBendDeg ?? req.style?.rightKneeBendDeg ?? squashBend;
    const hasStyleKnee =
      typeof req.style?.leftKneeBendDeg === "number" ||
      typeof req.style?.rightKneeBendDeg === "number" ||
      squashBend !== undefined;
    const kneeOptions = {
      preserveTorsoDrop: req.ik.preserveTorsoDrop ?? hasStyleKnee,
      leftKneeBendDeg: leftBend,
      rightKneeBendDeg: rightBend,
    };
    const hasCustomKnee =
      Boolean(kneeOptions.preserveTorsoDrop) ||
      typeof kneeOptions.leftKneeBendDeg === "number" ||
      typeof kneeOptions.rightKneeBendDeg === "number";

    if (req.ik.pinFeet && req.ik.pinFeet !== "none") {
      next = solvePinFeet(
        next,
        req.ik.pinFeet,
        {
          left: req.ik.leftFootPinPos ?? preFk["Left Leg"].tipWorld,
          right: req.ik.rightFootPinPos ?? preFk["Right Leg"].tipWorld,
        },
        floorY,
        plantTarget,
        kneeOptions
      );
    } else if (req.ik.plantFeet && req.ik.plantFeet !== "none") {
      if (hasCustomKnee) {
        let mode: "left" | "right" | "both";
        if (req.ik.plantFeet === "lowest") {
          const fkNow = evaluateFK(next);
          const yL = fkNow["Left Leg"].tipWorld[1];
          const yR = fkNow["Right Leg"].tipWorld[1];
          mode = Math.abs(yL - yR) <= 0.08 ? "both" : yL < yR ? "left" : "right";
        } else {
          mode = req.ik.plantFeet;
        }
        next = solvePinFeet(next, mode, {}, floorY, plantTarget, kneeOptions);
      } else {
        next = solvePlantFeet(next, req.ik.plantFeet, floorY, plantTarget);
      }
    }
  }
  return next;
}

export interface CenterOfMassReport {
  com: Vec3;
  offsetXZ: number;
  balanceStatus: "balanced" | "dynamic_lean" | "overextended";
}

function distToSegmentXZ(p: Vec3, a: Vec3, b: Vec3): number {
  const abx = b[0] - a[0];
  const abz = b[2] - a[2];
  const apx = p[0] - a[0];
  const apz = p[2] - a[2];
  const abLenSq = abx * abx + abz * abz;
  if (abLenSq < 1e-6) return Math.hypot(apx, apz);
  const t = clampRange((apx * abx + apz * abz) / abLenSq, 0, 1);
  return Math.hypot(p[0] - (a[0] + abx * t), p[2] - (a[2] + abz * t));
}

/** Computes mass-weighted R6 Center of Mass and floor balance status across feet support. */
export function computeCenterOfMass(fk: Record<JointName, EvaluatedPart>): CenterOfMassReport {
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
  const offsetXZ = roundScalar(distToSegmentXZ(com, fk["Left Leg"].tipWorld, fk["Right Leg"].tipWorld), 3);
  let balanceStatus: CenterOfMassReport["balanceStatus"] = "balanced";
  if (offsetXZ > 1.25) balanceStatus = "overextended";
  else if (offsetXZ > 0.65) balanceStatus = "dynamic_lean";
  return { com: [roundScalar(com[0], 3), roundScalar(com[1], 3), roundScalar(com[2], 3)], offsetXZ, balanceStatus };
}

/** Gently separates unlocked arms from Torso/Head when twisting causes ribcage OBB clipping. */
export function applySoftArmClearance(
  pose: PoseValues,
  lockedJoints?: Partial<Record<JointName, boolean>>,
  skipArms?: Partial<Record<"Left Arm" | "Right Arm", boolean>>
): PoseValues {
  const next = clonePose(pose);
  for (let iter = 0; iter < 6; iter++) {
    const hits = detectSelfCollisions(evaluateFK(next)).filter(
      (h) => (h.partA === "Left Arm" || h.partA === "Right Arm") && (h.partB === "Torso" || h.partB === "Head")
    );
    if (hits.length === 0) break;
    let moved = false;
    for (const h of hits) {
      const arm = h.partA as "Left Arm" | "Right Arm";
      if (lockedJoints?.[arm] || skipArms?.[arm]) continue;
      const sideSign = arm === "Left Arm" ? -1 : 1;
      next[arm].pos[0] = roundScalar(clampRange(next[arm].pos[0] + sideSign * 0.06, -0.45, 0.45), 3);
      next[arm].pos[2] = roundScalar(clampRange(next[arm].pos[2] - 0.025, -0.48, 0.48), 3);
      moved = true;
    }
    if (!moved) break;
  }
  return next;
}

export interface FloorConstraintAnchors {
  leftTip?: Vec3;
  rightTip?: Vec3;
  leftYawDeg?: number;
  rightYawDeg?: number;
  leftHandTip?: Vec3;
  rightHandTip?: Vec3;
}

export interface SmartRigOptions {
  floorY?: number;
  pinFeet?: boolean;
  stabilizeHead?: boolean;
  hipPivot?: boolean;
  isolateArms?: boolean;
  lockedJoints?: Partial<Record<JointName, boolean>>;
  headLookAtTarget?: Vec3 | null;
  pinLeftHand?: boolean;
  pinRightHand?: boolean;
  autoArmClearance?: boolean;
  counterBalance?: boolean;
}

function liftPartAboveFloor(
  next: PoseValues,
  leg: "Left Leg" | "Right Leg",
  parentQuat: Quat,
  minY: number,
  floorY: number
): void {
  if (minY >= floorY) return;
  const localLift = quatRotateVec3(quatConjugate(parentQuat), [0, floorY - minY, 0]);
  next[leg].pos = [
    roundScalar(next[leg].pos[0] + localLift[0], 3),
    roundScalar(next[leg].pos[1] + localLift[1], 3),
    roundScalar(next[leg].pos[2] + localLift[2], 3),
  ];
}

function clampLegAttachmentOffset(
  next: PoseValues,
  leg: "Left Leg" | "Right Leg",
  parentQuat: Quat,
  floorY: number
): void {
  next[leg].pos = [
    roundScalar(clampRange(next[leg].pos[0], -0.38, 0.38), 3),
    roundScalar(clampRange(next[leg].pos[1], -0.2, 1.85), 3),
    roundScalar(clampRange(next[leg].pos[2], -0.38, 0.38), 3),
  ];
  const fk = evaluateFK(next);
  liftPartAboveFloor(next, leg, parentQuat, fk[leg].minY, floorY);
}

function applyPinnedHandsHelper(
  next: PoseValues,
  basePose: PoseValues,
  anchors: FloorConstraintAnchors | undefined,
  opts: SmartRigOptions
): void {
  const locked = opts.lockedJoints ?? {};
  const fkNow = evaluateFK(next);
  for (const arm of ["Left Arm", "Right Arm"] as const) {
    const isPinned = arm === "Left Arm" ? Boolean(opts.pinLeftHand) : Boolean(opts.pinRightHand);
    const anchorTip = arm === "Left Arm" ? anchors?.leftHandTip : anchors?.rightHandTip;
    if (!isPinned || !anchorTip || locked[arm]) continue;
    next[arm].pos = [0, 0, 0];
    next[arm].rotDeg = unwrapEulerNear(solveLimbAim(next, arm, anchorTip, 0, [0, 1, 0]), basePose[arm].rotDeg).map(
      (v) => roundScalar(v, 2)
    ) as Vec3;
    const aimedFk = evaluateFK(next)[arm];
    const residual = sub3(anchorTip, aimedFk.tipWorld);
    const localShift = quatRotateVec3(quatConjugate(fkNow.Torso.rotationQuat), residual);
    next[arm].pos = [
      roundScalar(clampRange(localShift[0], -0.42, 0.42), 3),
      roundScalar(clampRange(localShift[1], -0.35, 0.35), 3),
      roundScalar(clampRange(localShift[2], -0.42, 0.42), 3),
    ];
  }
}

/**
 * Enforces ground plane contact (`minFootY >= floorY`), smart leg-follow & standing rotation
 * counter-balance, optional Pin Feet/Hands, Head Look-At / 100% stabilization, and arm clearance.
 */
export function solveInteractiveFloorConstraint(
  basePose: PoseValues,
  editedJoint: JointName,
  patch: { pos?: Vec3; rotDeg?: Vec3 },
  anchors?: FloorConstraintAnchors,
  floorYOrOpts: number | SmartRigOptions = 0
): PoseValues {
  const opts: SmartRigOptions =
    typeof floorYOrOpts === "number" ? { floorY: floorYOrOpts } : floorYOrOpts;
  const floorY = opts.floorY ?? 0;
  const pinFeet = Boolean(opts.pinFeet);
  const stabilizeHead = Boolean(opts.stabilizeHead);
  const hipPivot = Boolean(opts.hipPivot);
  const isolateArms = Boolean(opts.isolateArms);
  const lockedJoints = opts.lockedJoints ?? {};
  const posWasProvided = Boolean(patch.pos);

  const baseFk = evaluateFK(basePose);
  const next = clonePose(basePose);
  if (patch.pos) {
    next[editedJoint].pos = [roundScalar(patch.pos[0], 3), roundScalar(patch.pos[1], 3), roundScalar(patch.pos[2], 3)];
  }
  if (patch.rotDeg) {
    next[editedJoint].rotDeg = [
      roundScalar(patch.rotDeg[0], 2),
      roundScalar(patch.rotDeg[1], 2),
      roundScalar(patch.rotDeg[2], 2),
    ];
  }

  if (editedJoint === "HumanoidRootPart") {
    const candFk = evaluateFK(next);
    const minFoot = Math.min(candFk["Left Leg"].minY, candFk["Right Leg"].minY);
    if (minFoot < floorY) {
      next.HumanoidRootPart.pos[1] = roundScalar(next.HumanoidRootPart.pos[1] + (floorY - minFoot), 3);
    }
    if (opts.headLookAtTarget && !lockedJoints.Head) {
      next.Head.rotDeg = unwrapEulerNear(solveHeadLookAt(next, opts.headLookAtTarget), basePose.Head.rotDeg);
    }
    applyPinnedHandsHelper(next, basePose, anchors, opts);
    return next;
  }

  if (editedJoint === "Left Leg" || editedJoint === "Right Leg") {
    const candFk = evaluateFK(next);
    liftPartAboveFloor(next, editedJoint, candFk.Torso.rotationQuat, candFk[editedJoint].minY, floorY);

    if (opts.counterBalance && patch.rotDeg) {
      const dLegX = next[editedJoint].rotDeg[0] - basePose[editedJoint].rotDeg[0];
      if (Math.abs(dLegX) > 0.1) {
        const oppArm = editedJoint === "Left Leg" ? "Right Arm" : "Left Arm";
        const sameArm = editedJoint === "Left Leg" ? "Left Arm" : "Right Arm";
        const sideSign = editedJoint === "Left Leg" ? -1 : 1;

        if (!lockedJoints[oppArm] && !(oppArm === "Left Arm" ? opts.pinLeftHand : opts.pinRightHand)) {
          next[oppArm].rotDeg[0] = roundScalar(basePose[oppArm].rotDeg[0] + dLegX * 0.55, 2);
          next[oppArm].pos[2] = roundScalar(clampRange(basePose[oppArm].pos[2] - dLegX * 0.003, -0.35, 0.35), 3);
        }
        if (!lockedJoints[sameArm] && !(sameArm === "Left Arm" ? opts.pinLeftHand : opts.pinRightHand)) {
          next[sameArm].rotDeg[0] = roundScalar(basePose[sameArm].rotDeg[0] - dLegX * 0.4, 2);
          next[sameArm].pos[2] = roundScalar(clampRange(basePose[sameArm].pos[2] + dLegX * 0.003, -0.35, 0.35), 3);
        }
        if (!lockedJoints.Torso) {
          next.Torso.rotDeg[1] = roundScalar(basePose.Torso.rotDeg[1] + sideSign * dLegX * 0.16, 2);
        }
        if (!lockedJoints.Head) {
          if (opts.headLookAtTarget) {
            next.Head.rotDeg = unwrapEulerNear(solveHeadLookAt(next, opts.headLookAtTarget), basePose.Head.rotDeg);
          } else if (stabilizeHead) {
            next.Head.rotDeg[1] = roundScalar(basePose.Head.rotDeg[1] - sideSign * dLegX * 0.16, 2);
          }
        }
      }
    }
    return next;
  }

  if (editedJoint === "Torso") {
    const torsoRotChanged =
      Math.hypot(
        next.Torso.rotDeg[0] - basePose.Torso.rotDeg[0],
        next.Torso.rotDeg[1] - basePose.Torso.rotDeg[1],
        next.Torso.rotDeg[2] - basePose.Torso.rotDeg[2]
      ) > 0.05;
    const pureTorsoRotation = torsoRotChanged && !posWasProvided;

    // Hip Pivot: rotate Torso around pelvis baseWorld [0, -1, 0] instead of belly center
    if (hipPivot && pureTorsoRotation) {
      const pelvisWorld = baseFk.Torso.baseWorld;
      const hrp = baseFk.HumanoidRootPart;
      const newTorsoWorldQ = quatNorm(quatMul(hrp.rotationQuat, quatFromEulerXYZDeg(next.Torso.rotDeg)));
      const newCenterWorld = add3(pelvisWorld, quatRotateVec3(newTorsoWorldQ, [0, 1, 0]));
      const localCenter = quatRotateVec3(quatConjugate(hrp.rotationQuat), sub3(newCenterWorld, hrp.center));
      next.Torso.pos = [
        roundScalar(localCenter[0], 3),
        roundScalar(localCenter[1], 3),
        roundScalar(localCenter[2], 3),
      ];
    }

    let candFk = evaluateFK(next);
    // Prevent waist/lower pelvis from burrowing below the arena floor at any lean angle.
    const minPelvisY = floorY + 0.55;
    if (candFk.Torso.minY < minPelvisY) {
      next.Torso.pos[1] = roundScalar(next.Torso.pos[1] + (minPelvisY - candFk.Torso.minY), 3);
      candFk = evaluateFK(next);
    }

    const torsoDeltaXZ: [number, number] = [
      candFk.Torso.center[0] - baseFk.Torso.center[0],
      candFk.Torso.center[2] - baseFk.Torso.center[2],
    ];

    const baseDrop = Math.max(0, R6_REST_ROOT_Y - (baseFk.Torso.center[1] - floorY));
    const nowDrop = Math.max(0, R6_REST_ROOT_Y - (candFk.Torso.center[1] - floorY));
    const deltaBend = clampRange(nowDrop * 66, 0, 52) - clampRange(baseDrop * 66, 0, 52);
    const isAirborne = candFk.Torso.center[1] > R6_REST_ROOT_Y + floorY + 0.08;

    const computeLegYawDeg = (leg: "Left Leg" | "Right Leg", anchorYaw?: number): number => {
      const f = baseFk[leg].forward;
      return typeof anchorYaw === "number"
        ? anchorYaw
        : Math.hypot(f[0], f[2]) > 0.2
          ? (Math.atan2(-f[0], -f[2]) * 180) / Math.PI
          : 0;
    };
    const computeLegPitchDeg = (leg: "Left Leg" | "Right Leg", anchorYaw?: number): number => {
      const yaw = computeLegYawDeg(leg, anchorYaw);
      const downDir = quatRotateVec3(baseFk[leg].rotationQuat, [0, -1, 0]);
      const localBack = quatRotateVec3(quatFromEulerXYZDeg([0, yaw, 0]), [0, 0, 1]);
      const backwardComp = downDir[0] * localBack[0] + downDir[2] * localBack[2];
      return (Math.atan2(backwardComp, Math.max(0.15, -downDir[1])) * 180) / Math.PI;
    };
    const strideScissorDeg = Math.abs(
      computeLegPitchDeg("Left Leg", anchors?.leftYawDeg) - computeLegPitchDeg("Right Leg", anchors?.rightYawDeg)
    );

    const solveLeg = (leg: "Left Leg" | "Right Leg", anchorTip?: Vec3, anchorYaw?: number) => {
      if (lockedJoints[leg]) return;

      const legBase = baseFk[leg];
      const legNow = candFk[leg];
      const wasGrounded = legBase.minY <= floorY + 0.18;

      const legDesc = R6_JOINTS[leg];
      const hipLocalInTorso = add3(legDesc.p0, [-legDesc.p1[0], 0, -legDesc.p1[2]]);
      const hipWorldNew = add3(candFk.Torso.center, quatRotateVec3(candFk.Torso.rotationQuat, hipLocalInTorso));
      const baseTip = anchorTip ?? legBase.tipWorld;

      let goalX = baseTip[0];
      let goalZ = baseTip[2];
      if (!pinFeet) {
        // Smart Follow: feet track Torso's horizontal translation naturally
        goalX = baseTip[0] + torsoDeltaXZ[0];
        goalZ = baseTip[2] + torsoDeltaXZ[1];
      } else {
        // Pin Feet with Auto-Step: keep anchored unless Torso exceeds natural R6 stride reach (0.85 st)
        const dx = goalX - hipWorldNew[0];
        const dz = goalZ - hipWorldNew[2];
        const reach = Math.hypot(dx, dz);
        const maxStride = 0.85;
        if (reach > maxStride && reach > 1e-4) {
          const s = maxStride / reach;
          goalX = hipWorldNew[0] + dx * s;
          goalZ = hipWorldNew[2] + dz * s;
        }
      }

      const legYaw =
        typeof anchorYaw === "number"
          ? anchorYaw
          : Math.hypot(legBase.forward[0], legBase.forward[2]) > 0.2
            ? (Math.atan2(-legBase.forward[0], -legBase.forward[2]) * 180) / Math.PI
            : 0;

      // Pure Torso Rotation: keep BOTH legs 100% motionless in world space (center, tip, and orientation)
      // across Yaw/Pitch/Roll in ANY pose (standing, crouched, sprinting, airborne).
      if (pureTorsoRotation) {
        const legLocalQ = quatNorm(quatMul(quatConjugate(candFk.Torso.rotationQuat), legBase.rotationQuat));
        next[leg].rotDeg = unwrapEulerNear(eulerXYZDegFromQuat(legLocalQ), basePose[leg].rotDeg).map((v) =>
          roundScalar(v, 2)
        ) as Vec3;

        const desiredWorldAnchor = add3(legBase.center, quatRotateVec3(legBase.rotationQuat, legDesc.p1));
        const localAnchorInTorso = quatRotateVec3(
          quatConjugate(candFk.Torso.rotationQuat),
          sub3(desiredWorldAnchor, candFk.Torso.center)
        );
        const exactLocalPos = sub3(localAnchorInTorso, legDesc.p0);
        next[leg].pos = [
          roundScalar(exactLocalPos[0], 3),
          roundScalar(exactLocalPos[1], 3),
          roundScalar(exactLocalPos[2], 3),
        ];

        const afterRotFk = evaluateFK(next)[leg];
        liftPartAboveFloor(next, leg, candFk.Torso.rotationQuat, afterRotFk.minY, floorY);
        return;
      }

      // Case A: Jumping above rest height
      if (isAirborne) {
        if (baseDrop > 0.004) {
          const worldQuat = quatNorm(quatFromEulerXYZDeg([0, legYaw, 0]));
          const localQuat = quatNorm(quatMul(quatConjugate(candFk.Torso.rotationQuat), worldQuat));
          next[leg].rotDeg = eulerXYZDegFromQuat(localQuat).map((v) => roundScalar(v, 2)) as Vec3;
          next[leg].pos = [0, 0, 0];
        }
        const postJumpFk = evaluateFK(next)[leg];
        liftPartAboveFloor(next, leg, candFk.Torso.rotationQuat, postJumpFk.minY, floorY);
        return;
      }

      // Case B: Squatting / crouching downward while grounded (unless legs are already in a running/lunging stride)
      if (wasGrounded && (nowDrop > 0.004 || baseDrop > 0.004)) {
        const downDir = quatRotateVec3(legBase.rotationQuat, [0, -1, 0]);
        const localBack = quatRotateVec3(quatFromEulerXYZDeg([0, legYaw, 0]), [0, 0, 1]);
        const backwardComp = downDir[0] * localBack[0] + downDir[2] * localBack[2];
        const basePitch = (Math.atan2(backwardComp, Math.max(0.15, -downDir[1])) * 180) / Math.PI;

        if (strideScissorDeg > 30 || basePitch < -28) {
          const legLocalQ = quatNorm(quatMul(quatConjugate(candFk.Torso.rotationQuat), legBase.rotationQuat));
          next[leg].rotDeg = unwrapEulerNear(eulerXYZDegFromQuat(legLocalQ), basePose[leg].rotDeg).map((v) =>
            roundScalar(v, 2)
          ) as Vec3;
          next[leg].pos = [0, 0, 0];
          const afterStrideFk = evaluateFK(next)[leg];
          liftPartAboveFloor(next, leg, candFk.Torso.rotationQuat, afterStrideFk.minY, floorY);
          return;
        }

        const targetBend = clampRange(basePitch + deltaBend, -45, 62);

        const spreadBlend = Math.min(1, Math.abs(targetBend) / 10);
        const wideX = safeRestSpreadX(goalX, leg, candFk.Torso.center[0]);
        const finalGoalX = goalX + (wideX - goalX) * spreadBlend;

        if (candFk.Torso.center[1] <= R6_REST_ROOT_Y + floorY + 0.004) {
          const solved = solveKneeBentFoot(next, leg, [finalGoalX, floorY, goalZ], targetBend, floorY, legYaw);
          next[leg] = solved[leg];
          clampLegAttachmentOffset(next, leg, candFk.Torso.rotationQuat, floorY);
        } else {
          const worldQuat = quatNorm(
            quatMul(quatFromEulerXYZDeg([0, legYaw, 0]), quatFromEulerXYZDeg([-targetBend, 0, 0]))
          );
          const localQuat = quatNorm(quatMul(quatConjugate(candFk.Torso.rotationQuat), worldQuat));
          next[leg].rotDeg = eulerXYZDegFromQuat(localQuat).map((v) => roundScalar(v, 2)) as Vec3;
          next[leg].pos = [0, 0, 0];
        }
        return;
      }

      // Case C: Standing Torso rotation — counter-rotate grounded legs so feet stay planted & attached
      if (wasGrounded && torsoRotChanged && nowDrop <= 0.004) {
        const legLocalQ = quatNorm(quatMul(quatConjugate(candFk.Torso.rotationQuat), legBase.rotationQuat));
        next[leg].rotDeg = eulerXYZDegFromQuat(legLocalQ).map((v) => roundScalar(v, 2)) as Vec3;
        next[leg].pos = [0, 0, 0];

        if (pinFeet) {
          const afterRotFk = evaluateFK(next)[leg];
          const deltaTip = sub3([goalX, afterRotFk.tipWorld[1], goalZ], afterRotFk.tipWorld);
          const localPinShift = quatRotateVec3(quatConjugate(candFk.Torso.rotationQuat), deltaTip);
          next[leg].pos = [roundScalar(localPinShift[0], 3), 0, roundScalar(localPinShift[2], 3)];
          clampLegAttachmentOffset(next, leg, candFk.Torso.rotationQuat, floorY);
          return;
        }

        const afterRotFk = evaluateFK(next)[leg];
        liftPartAboveFloor(next, leg, candFk.Torso.rotationQuat, afterRotFk.minY, floorY);
        return;
      }

      // Case D: Standing translation — if Pin Feet active, aim/shift slightly within stride reach; else FK follows
      if (wasGrounded && pinFeet && Math.hypot(torsoDeltaXZ[0], torsoDeltaXZ[1]) > 0.004) {
        next[leg].rotDeg = solveLimbAim(next, leg, [goalX, floorY, goalZ], 0, candFk.Torso.forward);
        next[leg].pos = [0, 0, 0];
        const aimedFk = evaluateFK(next)[leg];
        const residual = sub3([goalX, aimedFk.tipWorld[1], goalZ], aimedFk.tipWorld);
        const localShift = quatRotateVec3(quatConjugate(candFk.Torso.rotationQuat), residual);
        next[leg].pos = [roundScalar(localShift[0], 3), 0, roundScalar(localShift[2], 3)];
        clampLegAttachmentOffset(next, leg, candFk.Torso.rotationQuat, floorY);
        return;
      }

      liftPartAboveFloor(next, leg, candFk.Torso.rotationQuat, legNow.minY, floorY);
    };

    solveLeg("Left Leg", anchors?.leftTip, anchors?.leftYawDeg);
    solveLeg("Right Leg", anchors?.rightTip, anchors?.rightYawDeg);

    // Optional Arm Isolation: keep unlocked/unpinned Left & Right Arms steady in world space
    if (isolateArms && torsoRotChanged) {
      for (const arm of ["Left Arm", "Right Arm"] as const) {
        const isPinned = arm === "Left Arm" ? Boolean(opts.pinLeftHand) : Boolean(opts.pinRightHand);
        if (lockedJoints[arm] || isPinned) continue;
        const armLocalQ = quatNorm(quatMul(quatConjugate(candFk.Torso.rotationQuat), baseFk[arm].rotationQuat));
        next[arm].rotDeg = unwrapEulerNear(eulerXYZDegFromQuat(armLocalQ), basePose[arm].rotDeg).map((v) =>
          roundScalar(v, 2)
        ) as Vec3;
      }
    }

    // Pinned Hands + Auto-Clearance against ribcage clipping
    applyPinnedHandsHelper(next, basePose, anchors, opts);

    // 100% Horizon Head Stabilization OR explicit 3D Look-At Gaze Target
    if (!lockedJoints.Head) {
      if (opts.headLookAtTarget) {
        next.Head.rotDeg = unwrapEulerNear(solveHeadLookAt(next, opts.headLookAtTarget), basePose.Head.rotDeg);
      } else if (stabilizeHead && torsoRotChanged) {
        const deltaTorso = quatNorm(quatMul(candFk.Torso.rotationQuat, quatConjugate(baseFk.Torso.rotationQuat)));
        const [dPitch] = eulerXYZDegFromQuat(deltaTorso);
        const partialTorso = quatFromEulerXYZDeg([dPitch * 0.08, 0, 0]);
        const desiredHeadWorld = quatNorm(quatMul(partialTorso, baseFk.Head.rotationQuat));
        const headLocal = quatNorm(quatMul(quatConjugate(candFk.Torso.rotationQuat), desiredHeadWorld));
        next.Head.rotDeg = unwrapEulerNear(eulerXYZDegFromQuat(headLocal), basePose.Head.rotDeg).map((v) =>
          roundScalar(v, 2)
        ) as Vec3;
      }
    }

    const finalFk = evaluateFK(next);
    const minFootAfter = Math.min(finalFk["Left Leg"].minY, finalFk["Right Leg"].minY);
    if (minFootAfter < floorY - 0.002) {
      next.Torso.pos[1] = roundScalar(next.Torso.pos[1] + (floorY - minFootAfter), 3);
    }

    if (opts.autoArmClearance !== false) {
      return applySoftArmClearance(next, lockedJoints, {
        "Left Arm": Boolean(opts.pinLeftHand),
        "Right Arm": Boolean(opts.pinRightHand),
      });
    }
    return next;
  }

  return next;
}

/**
 * Part 1/2 Two-Part Chest/Shoulder Control ("Hombros"):
 * Splits rotational delta organically across Left/Right Shoulder Motor6D sockets + soft ~48%
 * Torso rotation while keeping legs 100% locked in world space, Head gaze fixed, and zero rib clipping.
 */
export function solveShoulderTwist(
  basePose: PoseValues,
  deltaRotDeg: Vec3,
  anchors?: FloorConstraintAnchors,
  opts: SmartRigOptions = {}
): PoseValues {
  const [dPitch, dYaw, dRoll] = deltaRotDeg;
  const softTorsoRot: Vec3 = [
    roundScalar(basePose.Torso.rotDeg[0] + dPitch * 0.45, 2),
    roundScalar(basePose.Torso.rotDeg[1] + dYaw * 0.48, 2),
    roundScalar(basePose.Torso.rotDeg[2] + dRoll * 0.35, 2),
  ];

  const next = solveInteractiveFloorConstraint(
    basePose,
    "Torso",
    { rotDeg: softTorsoRot },
    anchors,
    { ...opts, hipPivot: opts.hipPivot ?? true, autoArmClearance: false }
  );

  const locked = opts.lockedJoints ?? {};
  const yawRad = (clampRange(dYaw, -75, 75) * Math.PI) / 180;
  const rollRad = (clampRange(dRoll, -45, 45) * Math.PI) / 180;
  const pitchRad = (clampRange(dPitch, -45, 45) * Math.PI) / 180;

  const dzYaw = Math.sin(yawRad) * 0.42;
  const dxClear = Math.abs(Math.sin(yawRad)) * 0.08;
  const dyShrug = Math.sin(rollRad) * 0.28;
  const dzPitch = Math.sin(pitchRad) * 0.22;

  if (!locked["Left Arm"] && !opts.pinLeftHand) {
    next["Left Arm"].pos = [
      roundScalar(clampRange(basePose["Left Arm"].pos[0] - dxClear, -0.45, 0.45), 3),
      roundScalar(clampRange(basePose["Left Arm"].pos[1] - dyShrug, -0.35, 0.35), 3),
      roundScalar(clampRange(basePose["Left Arm"].pos[2] + dzYaw - dzPitch, -0.48, 0.48), 3),
    ];
    if (!opts.isolateArms) {
      next["Left Arm"].rotDeg[1] = roundScalar(basePose["Left Arm"].rotDeg[1] - dYaw * 0.18, 2);
    }
  }
  if (!locked["Right Arm"] && !opts.pinRightHand) {
    next["Right Arm"].pos = [
      roundScalar(clampRange(basePose["Right Arm"].pos[0] + dxClear, -0.45, 0.45), 3),
      roundScalar(clampRange(basePose["Right Arm"].pos[1] + dyShrug, -0.35, 0.35), 3),
      roundScalar(clampRange(basePose["Right Arm"].pos[2] - dzYaw - dzPitch, -0.48, 0.48), 3),
    ];
    if (!opts.isolateArms) {
      next["Right Arm"].rotDeg[1] = roundScalar(basePose["Right Arm"].rotDeg[1] - dYaw * 0.18, 2);
    }
  }

  if (opts.autoArmClearance !== false) {
    return applySoftArmClearance(next, locked, {
      "Left Arm": Boolean(opts.pinLeftHand),
      "Right Arm": Boolean(opts.pinRightHand),
    });
  }
  return next;
}

/** Aims Head directly toward `worldTarget` across every beat of the clip seamlessly. */
export function applyHeadLookAtToClip(clip: RigClip, worldTarget: Vec3): RigClip {
  const frameSet = new Set<number>([0, clip.durationFrames]);
  for (const joint of R6_HIERARCHY_ORDER) {
    const kfs = clip.tracks[joint];
    if (!kfs) continue;
    for (const k of kfs) frameSet.add(Math.round(k.frame));
  }
  const frames = [...frameSet].sort((a, b) => a - b);
  const existingByFrame = new Map<number, Keyframe>();
  for (const k of clip.tracks.Head ?? []) existingByFrame.set(Math.round(k.frame), k);

  let prevRot: Vec3 | undefined;
  const newHeadTrack: Keyframe[] = [];
  for (const f of frames) {
    const pose = evaluateClipPose(clip, f);
    let rot = solveHeadLookAt(pose, worldTarget);
    if (prevRot) rot = unwrapEulerNear(rot, prevRot).map((v) => roundScalar(v, 2)) as Vec3;
    prevRot = rot;
    const prevKf = existingByFrame.get(f);
    newHeadTrack.push({
      frame: f,
      ...(prevKf?.pos ? { pos: prevKf.pos } : {}),
      rotDeg: rot,
      easing: prevKf?.easing ?? "Sine",
      direction: prevKf?.direction ?? "InOut",
    });
  }

  return {
    ...clip,
    tracks: {
      ...clip.tracks,
      Head: newHeadTrack,
    },
    updatedAt: new Date().toISOString(),
  };
}

/** Delays Head and Arms by `lagFrames` behind Torso/Legs for organic weight & follow-through. */
export function applyOverlapStagger(clip: RigClip, lagFrames = 1): RigClip {
  const lag = Math.round(lagFrames);
  if (lag === 0 || clip.durationFrames < 2) return clip;
  const dur = clip.durationFrames;
  const nextTracks = cloneTracksFast(clip.tracks);
  const targets: JointName[] = ["Head", "Left Arm", "Right Arm"];

  for (const joint of targets) {
    const src = nextTracks[joint];
    if (!src || src.length === 0) continue;
    const sorted = sortKeyframes(src);

    if (clip.loop) {
      const wrapped = new Map<number, Keyframe>();
      for (const k of sorted) {
        if (Math.round(k.frame) === dur) continue;
        const f = ((Math.round(k.frame) + lag) % dur + dur) % dur;
        wrapped.set(f, { ...k, frame: f });
      }
      const list = [...wrapped.values()].sort((a, b) => a.frame - b.frame);
      if (list.length > 0 && !wrapped.has(0)) {
        const srcFrame = ((-lag % dur) + dur) % dur;
        const p0 = evaluateClipPose(clip, srcFrame)[joint];
        wrapped.set(0, { frame: 0, rotDeg: p0.rotDeg, ...(p0.pos.some((v) => Math.abs(v) > 1e-4) ? { pos: p0.pos } : {}), easing: list[0].easing, direction: list[0].direction });
      }
      const zeroKf = wrapped.get(0);
      if (zeroKf) wrapped.set(dur, { ...zeroKf, frame: dur });
      nextTracks[joint] = [...wrapped.values()].sort((a, b) => a.frame - b.frame);
    } else {
      const shifted = new Map<number, Keyframe>();
      for (const k of sorted) {
        const fOrig = Math.round(k.frame);
        const f = fOrig === 0 ? 0 : Math.max(0, Math.min(dur, fOrig + lag));
        shifted.set(f, { ...k, frame: f });
      }
      nextTracks[joint] = [...shifted.values()].sort((a, b) => a.frame - b.frame);
    }
  }

  return {
    ...clip,
    tracks: nextTracks,
    updatedAt: new Date().toISOString(),
  };
}

export type PolishPreset = "anime" | "flow" | "clean";

export interface PolishOptions {
  preset: PolishPreset;
  intensity?: number;
  headLookAtTarget?: Vec3 | null;
}

/**
 * Biomechanical Anime & C1 Flow Polish Engine (100% deterministic, <15ms, Roblox-safe):
 * - Extreme Lock: preserves authored extreme poses & Constant hitstops (no jelly/blur)
 * - Cyclic C1 Loop Continuity + Euler unwrap (kills dead-stop loop stutters)
 * - Anime Snappy Velocity Contrast & clean Micro-Settle (on "anime")
 * - Staggered Kinetic Chain + Roblox Arm-Clearance & Floor Safety ("flow" & "anime")
 */
export function polishAnimeClip(clip: RigClip, opts: PolishOptions): RigClip {
  const preset = opts.preset;
  const intensity = clampRange(opts.intensity ?? 0.75, 0.15, 1.0);
  const dur = clip.durationFrames;
  let nextTracks = cloneTracksFast(clip.tracks);

  // Pass 1: Continuous Euler unwrapping + Extreme Lock + Cyclic C1 Bezier conversion
  for (const joint of R6_HIERARCHY_ORDER) {
    const raw = nextTracks[joint];
    if (!raw || raw.length === 0) continue;
    const sorted = sortKeyframes(raw);
    const cleaned: Keyframe[] = [];

    for (let i = 0; i < sorted.length; i++) {
      const k = sorted[i];
      const prev = i > 0 ? cleaned[i - 1] : undefined;
      const rot = prev
        ? (unwrapEulerNear(k.rotDeg, prev.rotDeg).map((v) => roundScalar(v, 2)) as Vec3)
        : ([roundScalar(k.rotDeg[0], 2), roundScalar(k.rotDeg[1], 2), roundScalar(k.rotDeg[2], 2)] as Vec3);

      const posDelta = prev
        ? Math.hypot(
            (k.pos?.[0] ?? 0) - (prev.pos?.[0] ?? 0),
            (k.pos?.[1] ?? 0) - (prev.pos?.[1] ?? 0),
            (k.pos?.[2] ?? 0) - (prev.pos?.[2] ?? 0)
          )
        : 1;
      const rotDelta = prev
        ? Math.hypot(rot[0] - prev.rotDeg[0], rot[1] - prev.rotDeg[1], rot[2] - prev.rotDeg[2])
        : 1;
      const isFlatHold = Boolean(prev) && rotDelta < 0.5 && posDelta < 0.01;

      if (k.easing === "Constant") {
        cleaned.push({ ...k, rotDeg: rot });
        continue;
      }

      const useBezier = !isFlatHold && (k.easing === "Linear" || k.easing === "Spline" || k.easing === "Sine" || k.easing === "Bezier");
      cleaned.push({
        ...k,
        rotDeg: rot,
        easing: isFlatHold ? "Linear" : useBezier ? "Bezier" : k.easing,
        direction: k.direction ?? "Out",
        ...(isFlatHold
          ? { rotTangents: undefined, posTangents: undefined }
          : useBezier
            ? {
                rotTangents: k.rotTangents ? k.rotTangents : { mode: "auto_clamped" },
                posTangents: k.pos ? (k.posTangents ? k.posTangents : { mode: "auto_clamped" }) : undefined,
              }
            : {}),
      });
    }

    if (clip.loop && dur > 0 && cleaned.length >= 2 && Math.round(cleaned[0].frame) === 0) {
      const last = cleaned[cleaned.length - 1];
      const zero = cleaned[0];
      if (Math.round(last.frame) === dur) {
        cleaned[cleaned.length - 1] = {
          ...last,
          pos: zero.pos ? [...zero.pos] : undefined,
          rotDeg: [...zero.rotDeg],
        };
      }
    }
    nextTracks[joint] = cleaned;
  }

  // Pass 2: Anime Snappy Spacing Contrast + Clean Micro-Settle Overshoot
  if (preset === "anime") {
    for (const joint of R6_HIERARCHY_ORDER) {
      const list = nextTracks[joint];
      if (!list || list.length < 2) continue;

      for (let i = 1; i < list.length; i++) {
        const prev = list[i - 1];
        const cur = list[i];
        if (prev.easing === "Constant" || cur.easing === "Constant" || cur.easing !== "Bezier") continue;
        const span = cur.frame - prev.frame;
        if (span < 3) continue;

        const dRot = [cur.rotDeg[0] - prev.rotDeg[0], cur.rotDeg[1] - prev.rotDeg[1], cur.rotDeg[2] - prev.rotDeg[2]];
        const angMag = Math.hypot(dRot[0], dRot[1], dRot[2]);
        const degPerFrame = angMag / span;
        if (degPerFrame < 5.5) continue;

        const prevH = [0, 1, 2].map((ax) =>
          resolveKeyframeTangentHandles(list, i - 1, "rot", ax as 0 | 1 | 2, clip.loop, dur)
        );
        const curH = [0, 1, 2].map((ax) =>
          resolveKeyframeTangentHandles(list, i, "rot", ax as 0 | 1 | 2, clip.loop, dur)
        );

        const prevOut: [BezierHandle2D, BezierHandle2D, BezierHandle2D] = [
          { ...prevH[0].outHandle },
          { ...prevH[1].outHandle },
          { ...prevH[2].outHandle },
        ];
        const curIn: [BezierHandle2D, BezierHandle2D, BezierHandle2D] = [
          { ...curH[0].inHandle },
          { ...curH[1].inHandle },
          { ...curH[2].inHandle },
        ];

        for (let ax = 0; ax < 3; ax++) {
          if (Math.abs(dRot[ax]) < 1.0) continue;
          prevOut[ax] = {
            dt: roundScalar(span * (0.28 + 0.14 * intensity), 2),
            dv: roundScalar(dRot[ax] * (0.14 - 0.06 * intensity), 2),
          };
          curIn[ax] = {
            dt: -roundScalar(span * (0.28 + 0.10 * intensity), 2),
            dv: -roundScalar(dRot[ax] * (0.10 - 0.04 * intensity), 2),
          };
        }

        prev.rotTangents = {
          mode: "free",
          in: prev.rotTangents?.in ?? [prevH[0].inHandle, prevH[1].inHandle, prevH[2].inHandle],
          out: prevOut,
        };
        cur.rotTangents = {
          mode: "free",
          in: curIn,
          out: cur.rotTangents?.out ?? [curH[0].outHandle, curH[1].outHandle, curH[2].outHandle],
        };
      }

      // Clean Micro-Settle Overshoot on hard stops into long holds (rotDeg only, zero socket detach)
      const extras: Keyframe[] = [];
      for (let i = 1; i < list.length - 1; i++) {
        const prev = list[i - 1];
        const cur = list[i];
        const next = list[i + 1];
        if (prev.easing === "Constant" || cur.easing === "Constant" || next.easing === "Constant") continue;
        const inSpan = cur.frame - prev.frame;
        const outSpan = next.frame - cur.frame;
        if (inSpan < 2 || outSpan < 6) continue;

        const inDelta: Vec3 = [
          cur.rotDeg[0] - prev.rotDeg[0],
          cur.rotDeg[1] - prev.rotDeg[1],
          cur.rotDeg[2] - prev.rotDeg[2],
        ];
        const inSpeed = Math.hypot(inDelta[0], inDelta[1], inDelta[2]) / inSpan;
        const nextMove = Math.hypot(
          next.rotDeg[0] - cur.rotDeg[0],
          next.rotDeg[1] - cur.rotDeg[1],
          next.rotDeg[2] - cur.rotDeg[2]
        );
        if (inSpeed < 8 || nextMove >= 2) continue;

        const settleFrame = Math.round(cur.frame + 2);
        if (list.some((k) => Math.abs(k.frame - settleFrame) <= 1)) continue;
        extras.push({
          frame: settleFrame,
          ...(cur.pos ? { pos: [...cur.pos] } : {}),
          rotDeg: [
            roundScalar(cur.rotDeg[0] + clampRange(inDelta[0] * 0.055 * intensity, -8, 8), 2),
            roundScalar(cur.rotDeg[1] + clampRange(inDelta[1] * 0.055 * intensity, -8, 8), 2),
            roundScalar(cur.rotDeg[2] + clampRange(inDelta[2] * 0.055 * intensity, -8, 8), 2),
          ],
          easing: "Bezier",
          direction: "Out",
          rotTangents: { mode: "auto_clamped" },
        });
      }
      if (extras.length > 0) {
        nextTracks[joint] = [...list, ...extras].sort((a, b) => a.frame - b.frame);
      }
    }
  }

  let workingClip: RigClip = {
    ...clip,
    tracks: nextTracks,
    updatedAt: new Date().toISOString(),
  };

  // Pass 3: Subtle staggered kinetic overlap on multi-beat clips (flow or high-intensity anime)
  if ((preset === "flow" || (preset === "anime" && intensity >= 0.55)) && (workingClip.tracks.Torso?.length ?? 0) >= 3 && dur >= 10) {
    workingClip = applyOverlapStagger(workingClip, 1);
  }

  // Pass 4: Roblox In-Game Safety Pass (arm clearance, Motor6D socket clamps, foot floor guard, optional Look-At)
  if (preset === "flow" || preset === "anime") {
    const safeTracks = cloneTracksFast(workingClip.tracks);
    const allKeyFrames = new Set<number>();
    for (const j of R6_HIERARCHY_ORDER) {
      for (const k of safeTracks[j] ?? []) allKeyFrames.add(Math.round(k.frame));
    }

    for (const f of [...allKeyFrames].sort((a, b) => a - b)) {
      let pose = evaluateClipPose({ ...workingClip, tracks: safeTracks }, f);
      pose = applySoftArmClearance(pose);

      for (const limb of SOCKETED_R6_PARTS) {
        pose[limb].pos = [
          roundScalar(clampRange(pose[limb].pos[0], -0.45, 0.45), 3),
          roundScalar(clampRange(pose[limb].pos[1], -0.35, 0.35), 3),
          roundScalar(clampRange(pose[limb].pos[2], -0.48, 0.48), 3),
        ];
      }

      const fk = evaluateFK(pose);
      const minFootY = Math.min(fk["Left Leg"].minY, fk["Right Leg"].minY);
      if (minFootY < -0.004) {
        pose.Torso.pos[1] = roundScalar(pose.Torso.pos[1] - minFootY, 3);
      }
      if (opts.headLookAtTarget) {
        pose.Head.rotDeg = unwrapEulerNear(solveHeadLookAt(pose, opts.headLookAtTarget), pose.Head.rotDeg);
      }

      for (const j of R6_HIERARCHY_ORDER) {
        const track = safeTracks[j];
        if (!track) continue;
        const idx = track.findIndex((k) => Math.round(k.frame) === f);
        if (idx >= 0) {
          const posNonZero = pose[j].pos.some((v) => Math.abs(v) > 1e-4);
          track[idx] = {
            ...track[idx],
            pos: posNonZero ? [...pose[j].pos] : undefined,
            rotDeg: [...pose[j].rotDeg],
          };
        }
      }
    }

    workingClip = { ...workingClip, tracks: safeTracks };
  }

  return workingClip;
}

/** Resets accumulated leg detachment offsets and plants the lowest sole cleanly onto floorY. */
export function centerAndPlantFeet(pose: PoseValues, floorY = 0): PoseValues {
  const next = clonePose(pose);
  for (const leg of ["Left Leg", "Right Leg"] as const) {
    next[leg].pos = [0, 0, 0];
    const fkTorso = evaluateFK(next).Torso;
    const fkLeg = evaluateFK(next)[leg];
    if (fkLeg.up[1] < 0.25) {
      next[leg].rotDeg = [0, 0, 0];
    } else {
      const localQ = quatNorm(quatMul(quatConjugate(fkTorso.rotationQuat), fkLeg.rotationQuat));
      next[leg].rotDeg = eulerXYZDegFromQuat(localQ).map((v) => roundScalar(v, 2)) as Vec3;
    }
  }
  return solvePlantFeet(next, "lowest", floorY, "Torso");
}

/**
 * Pose Breakdowner (Tween Machine): blends between the previous and next keyframe around `frame`
 * using `factor` in [-0.25 .. 1.25] (supports anticipation < 0 and overshoot > 1).
 */
export function computeBreakdownPose(
  clip: RigClip,
  frame: number,
  factor: number,
  targetJoint?: JointName
): PoseValues {
  const basePose = evaluateClipPose(clip, frame);
  const jointsToBlend = targetJoint ? [targetJoint] : R6_HIERARCHY_ORDER;

  for (const joint of jointsToBlend) {
    const kfs = sortKeyframes(clip.tracks[joint] ?? []);
    if (kfs.length < 2) continue;

    let prev = kfs[0];
    let next = kfs[kfs.length - 1];
    for (let i = 0; i < kfs.length; i++) {
      if (kfs[i].frame < frame) prev = kfs[i];
      if (kfs[i].frame > frame) {
        next = kfs[i];
        break;
      }
    }
    if (prev.frame === next.frame) continue;

    const pA = prev.pos ?? [0, 0, 0];
    const pB = next.pos ?? [0, 0, 0];
    const blendedPos = lerp3(pA, pB, factor).map((v) => roundScalar(v, 3)) as Vec3;
    const qa = quatFromEulerXYZDeg(prev.rotDeg);
    const qb = quatFromEulerXYZDeg(next.rotDeg);
    const blendedRot = eulerXYZDegFromQuat(quatSlerpSafe(qa, qb, factor)).map((v) => roundScalar(v, 2)) as Vec3;

    basePose[joint] = { pos: blendedPos, rotDeg: blendedRot };
  }
  return basePose;
}

/**
 * Ramer-Douglas-Peucker sparse curve reduction: converts dense baked 60fps keyframes
 * into editable sparse Bezier keyframes (`auto_clamped`) preserving peaks and timing.
 */
export function simplifyTrackToBezier(kfs: Keyframe[], rotTolDeg = 2.2, posTol = 0.025): Keyframe[] {
  const sorted = sortKeyframes(kfs);
  if (sorted.length <= 2) {
    return sorted.map((k) => ({
      ...k,
      easing: "Bezier",
      direction: "Out",
      rotTangents: { mode: "auto_clamped" },
      posTangents: k.pos ? { mode: "auto_clamped" } : undefined,
    }));
  }

  const pointLineErr = (a: Keyframe, b: Keyframe, p: Keyframe): number => {
    const span = Math.max(1e-5, b.frame - a.frame);
    const u = (p.frame - a.frame) / span;
    let maxRatio = 0;
    for (let i = 0; i < 3; i++) {
      const interpRot = a.rotDeg[i] + (b.rotDeg[i] - a.rotDeg[i]) * u;
      maxRatio = Math.max(maxRatio, Math.abs(p.rotDeg[i] - interpRot) / Math.max(0.1, rotTolDeg));
      const ap = a.pos?.[i] ?? 0;
      const bp = b.pos?.[i] ?? 0;
      const pp = p.pos?.[i] ?? 0;
      const interpPos = ap + (bp - ap) * u;
      maxRatio = Math.max(maxRatio, Math.abs(pp - interpPos) / Math.max(0.002, posTol));
    }
    return maxRatio;
  };

  const keep = new Array<boolean>(sorted.length).fill(false);
  keep[0] = true;
  keep[sorted.length - 1] = true;

  const recurse = (lo: number, hi: number) => {
    if (hi - lo <= 1) return;
    let bestIdx = -1;
    let bestErr = 1.0;
    for (let i = lo + 1; i < hi; i++) {
      const err = pointLineErr(sorted[lo], sorted[hi], sorted[i]);
      if (err > bestErr) {
        bestErr = err;
        bestIdx = i;
      }
    }
    if (bestIdx !== -1) {
      keep[bestIdx] = true;
      recurse(lo, bestIdx);
      recurse(bestIdx, hi);
    }
  };

  recurse(0, sorted.length - 1);

  return sorted
    .filter((_, idx) => keep[idx])
    .map((k) => ({
      frame: k.frame,
      pos: k.pos ? ([...k.pos] as Vec3) : undefined,
      rotDeg: [...k.rotDeg] as Vec3,
      easing: "Bezier",
      direction: "Out",
      rotTangents: { mode: "auto_clamped" },
      posTangents: k.pos ? { mode: "auto_clamped" } : undefined,
    }));
}

/**
 * Solves an arbitrary R6 joint toward a 3D world-space trajectory handle position.
 * Limbs aim toward the target and absorb small radial reach/smear deltas within `maxLimbStretch`.
 */
export function solveJointTrajectoryTarget(
  basePose: PoseValues,
  joint: JointName,
  worldTarget: Vec3,
  opts?: { floorLock?: boolean; maxLimbStretch?: number }
): PoseValues {
  const next = clonePose(basePose);
  const fk = evaluateFK(next);
  const maxStretch = opts?.maxLimbStretch ?? 1.2;
  const floorLock = Boolean(opts?.floorLock);

  if (joint === "Left Arm" || joint === "Right Arm" || joint === "Left Leg" || joint === "Right Leg") {
    const isLeg = joint === "Left Leg" || joint === "Right Leg";
    const pole: Vec3 = isLeg ? fk.Torso.forward : [0, 1, 0];
    next[joint].rotDeg = solveLimbAim(next, joint, worldTarget, 0, pole);

    const fkAfter = evaluateFK(next);
    const residualWorld = sub3(worldTarget, fkAfter[joint].tipWorld);
    const residualLocal = quatRotateVec3(quatConjugate(fkAfter.Torso.rotationQuat), residualWorld);
    let px = next[joint].pos[0] + residualLocal[0];
    let py = next[joint].pos[1] + residualLocal[1];
    let pz = next[joint].pos[2] + residualLocal[2];
    const mag = Math.hypot(px, py, pz);
    if (mag > maxStretch && mag > 1e-5) {
      const k = maxStretch / mag;
      px *= k;
      py *= k;
      pz *= k;
    }
    next[joint].pos = [roundScalar(px, 3), roundScalar(py, 3), roundScalar(pz, 3)];
    if (floorLock && isLeg) {
      return solveInteractiveFloorConstraint(basePose, joint, next[joint], undefined, 0);
    }
    return next;
  }

  if (joint === "Torso") {
    const delta = sub3(worldTarget, fk.Torso.center);
    const localDelta = quatRotateVec3(quatConjugate(fk.HumanoidRootPart.rotationQuat), delta);
    next.Torso.pos = [
      roundScalar(next.Torso.pos[0] + localDelta[0], 3),
      roundScalar(next.Torso.pos[1] + localDelta[1], 3),
      roundScalar(next.Torso.pos[2] + localDelta[2], 3),
    ];
    if (floorLock) {
      return solveInteractiveFloorConstraint(basePose, "Torso", next.Torso, undefined, 0);
    }
    return next;
  }

  if (joint === "HumanoidRootPart") {
    next.HumanoidRootPart.pos = [
      roundScalar(worldTarget[0], 3),
      roundScalar(worldTarget[1] - R6_REST_ROOT_Y, 3),
      roundScalar(worldTarget[2], 3),
    ];
    if (floorLock) {
      return solveInteractiveFloorConstraint(basePose, "HumanoidRootPart", next.HumanoidRootPart, undefined, 0);
    }
    return next;
  }

  next.Head.rotDeg = solveHeadLookAt(next, worldTarget);
  return next;
}

/**
 * Sculpts a 3D motion path arc in real time: by default (`falloffFrames = 0`) edits
 * strictly ONLY `targetFrame` on `joint`, anchoring endpoints if the track had < 2 keys
 * so the rest of the clip never shifts together. Opt-in `falloffFrames > 0` blends neighbors.
 */
export function sculptClipTrajectory(
  baseClip: RigClip,
  joint: JointName,
  targetFrame: number,
  worldTarget: Vec3,
  opts?: { falloffFrames?: number; floorLock?: boolean }
): RigClip {
  const cleanFrame = Math.max(0, Math.min(baseClip.durationFrames, Math.round(targetFrame)));
  const falloffFrames = Math.max(0, Math.round(opts?.falloffFrames ?? 0));
  const floorLock = Boolean(opts?.floorLock);

  const basePoseAtTarget = evaluateClipPose(baseClip, cleanFrame);
  const fkTarget = evaluateFK(basePoseAtTarget);
  const origPt =
    joint === "Torso" || joint === "HumanoidRootPart"
      ? fkTarget[joint].center
      : fkTarget[joint].tipWorld;
  const deltaWorld = sub3(worldTarget, origPt);

  const origJointKeys = baseClip.tracks[joint] ?? [];
  const defaultEasing: EasingStyle = origJointKeys.some((k) => k.easing === "Bezier") ? "Bezier" : "Sine";
  const nextTracks = cloneTracksFast(baseClip.tracks);

  const upsertJointVal = (j: JointName, frame: number, val: JointTransformValue) => {
    const list = [...(nextTracks[j] ?? [])];
    const idx = list.findIndex((k) => k.frame === frame);
    const prev = idx >= 0 ? list[idx] : undefined;
    const posNonZero = val.pos.some((v) => Math.abs(v) > 1e-4);
    const entry: Keyframe = {
      frame,
      pos: posNonZero ? [val.pos[0], val.pos[1], val.pos[2]] : undefined,
      rotDeg: [val.rotDeg[0], val.rotDeg[1], val.rotDeg[2]],
      easing: prev?.easing ?? defaultEasing,
      direction: prev?.direction ?? "Out",
      ...(prev?.rotTangents
        ? { rotTangents: prev.rotTangents }
        : !prev && defaultEasing === "Bezier"
          ? { rotTangents: { mode: "auto_clamped" } }
          : {}),
      ...(prev?.posTangents ? { posTangents: prev.posTangents } : {}),
    };
    if (idx >= 0) list[idx] = entry;
    else list.push(entry);
    list.sort((a, b) => a.frame - b.frame);
    nextTracks[j] = list;
  };

  // Prevent whole-clip shifting on 0-key / 1-key tracks by anchoring clip start/end first
  if (origJointKeys.length < 2) {
    if (cleanFrame > 0 && !origJointKeys.some((k) => k.frame === 0)) {
      upsertJointVal(joint, 0, evaluateClipPose(baseClip, 0)[joint]);
    }
    if (cleanFrame < baseClip.durationFrames && !origJointKeys.some((k) => k.frame === baseClip.durationFrames)) {
      upsertJointVal(joint, baseClip.durationFrames, evaluateClipPose(baseClip, baseClip.durationFrames)[joint]);
    }
  }

  const solvedTarget = solveJointTrajectoryTarget(basePoseAtTarget, joint, worldTarget, { floorLock });
  solvedTarget[joint] = {
    ...solvedTarget[joint],
    rotDeg: unwrapEulerNear(solvedTarget[joint].rotDeg, basePoseAtTarget[joint].rotDeg),
  };
  upsertJointVal(joint, cleanFrame, solvedTarget[joint]);
  if (joint === "Torso" && floorLock) {
    upsertJointVal("Left Leg", cleanFrame, solvedTarget["Left Leg"]);
    upsertJointVal("Right Leg", cleanFrame, solvedTarget["Right Leg"]);
  }

  if (falloffFrames > 0) {
    for (const k of origJointKeys) {
      const dist = Math.abs(k.frame - cleanFrame);
      if (dist === 0 || dist > falloffFrames) continue;
      const w = 0.5 * (1 + Math.cos((Math.PI * dist) / (falloffFrames + 1)));
      const poseK = evaluateClipPose(baseClip, k.frame);
      const fkK = evaluateFK(poseK);
      const origK =
        joint === "Torso" || joint === "HumanoidRootPart" ? fkK[joint].center : fkK[joint].tipWorld;
      const shiftedK: Vec3 = [
        origK[0] + deltaWorld[0] * w,
        origK[1] + deltaWorld[1] * w,
        origK[2] + deltaWorld[2] * w,
      ];
      const solvedK = solveJointTrajectoryTarget(poseK, joint, shiftedK, { floorLock });
      solvedK[joint] = {
        ...solvedK[joint],
        rotDeg: unwrapEulerNear(solvedK[joint].rotDeg, poseK[joint].rotDeg),
      };
      upsertJointVal(joint, k.frame, solvedK[joint]);
      if (joint === "Torso" && floorLock) {
        upsertJointVal("Left Leg", k.frame, solvedK["Left Leg"]);
        upsertJointVal("Right Leg", k.frame, solvedK["Right Leg"]);
      }
    }
  }

  return { ...baseClip, tracks: nextTracks };
}

/** Fast structural track clone (replaces slow JSON.parse(JSON.stringify(tracks)) in drag handlers). */
export function cloneTracksFast(
  tracks: Partial<Record<JointName, Keyframe[]>>
): Partial<Record<JointName, Keyframe[]>> {
  const out: Partial<Record<JointName, Keyframe[]>> = {};
  for (const joint of R6_HIERARCHY_ORDER) {
    const list = tracks[joint];
    if (!list) continue;
    out[joint] = list.map((k) => ({
      frame: k.frame,
      pos: k.pos ? [k.pos[0], k.pos[1], k.pos[2]] : undefined,
      rotDeg: [k.rotDeg[0], k.rotDeg[1], k.rotDeg[2]],
      easing: k.easing,
      direction: k.direction,
      ...(k.pathMode ? { pathMode: k.pathMode } : {}),
      ...(k.arcDirection ? { arcDirection: k.arcDirection } : {}),
      ...(typeof k.arcAmount === "number" ? { arcAmount: k.arcAmount } : {}),
      rotTangents: k.rotTangents
        ? {
            mode: k.rotTangents.mode,
            in: k.rotTangents.in?.map((h) => ({ ...h })) as ChannelTangents["in"],
            out: k.rotTangents.out?.map((h) => ({ ...h })) as ChannelTangents["out"],
          }
        : undefined,
      posTangents: k.posTangents
        ? {
            mode: k.posTangents.mode,
            in: k.posTangents.in?.map((h) => ({ ...h })) as ChannelTangents["in"],
            out: k.posTangents.out?.map((h) => ({ ...h })) as ChannelTangents["out"],
          }
        : undefined,
    }));
  }
  return out;
}

function sameVec3(a?: Vec3, b?: Vec3): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

function sameChannelTangents(a?: ChannelTangents, b?: ChannelTangents): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  if (a.mode !== b.mode) return false;
  for (let i = 0; i < 3; i++) {
    const ai = a.in?.[i];
    const bi = b.in?.[i];
    if ((ai?.dt ?? null) !== (bi?.dt ?? null) || (ai?.dv ?? null) !== (bi?.dv ?? null)) return false;
    const ao = a.out?.[i];
    const bo = b.out?.[i];
    if ((ao?.dt ?? null) !== (bo?.dt ?? null) || (ao?.dv ?? null) !== (bo?.dv ?? null)) return false;
  }
  return true;
}

/** Fast structural clip comparison (replaces expensive JSON.stringify in commitClipChange). */
export function clipsStructurallyEqual(a: RigClip, b: RigClip): boolean {
  if (a === b) return true;
  if (a.durationFrames !== b.durationFrames || a.fps !== b.fps || a.loop !== b.loop) return false;
  for (const joint of R6_HIERARCHY_ORDER) {
    const la = a.tracks[joint] ?? [];
    const lb = b.tracks[joint] ?? [];
    if (la.length !== lb.length) return false;
    for (let i = 0; i < la.length; i++) {
      const ka = la[i];
      const kb = lb[i];
      if (
        ka.frame !== kb.frame ||
        ka.easing !== kb.easing ||
        ka.direction !== kb.direction ||
        (ka.pathMode ?? "auto") !== (kb.pathMode ?? "auto") ||
        (ka.arcDirection ?? "auto") !== (kb.arcDirection ?? "auto") ||
        (ka.arcAmount ?? null) !== (kb.arcAmount ?? null) ||
        !sameVec3(ka.pos, kb.pos) ||
        !sameVec3(ka.rotDeg, kb.rotDeg) ||
        !sameChannelTangents(ka.rotTangents, kb.rotTangents) ||
        !sameChannelTangents(ka.posTangents, kb.posTangents)
      ) {
        return false;
      }
    }
  }
  const ma = a.markers ?? [];
  const mb = b.markers ?? [];
  if (ma.length !== mb.length) return false;
  for (let i = 0; i < ma.length; i++) {
    if (ma[i].frame !== mb[i].frame || ma[i].label !== mb[i].label || ma[i].kind !== mb[i].kind) return false;
  }
  const fa = a.fx ?? [];
  const fb = b.fx ?? [];
  if (fa.length !== fb.length) return false;
  for (let i = 0; i < fa.length; i++) {
    if (fa[i].frame !== fb[i].frame || fa[i].kind !== fb[i].kind || fa[i].durationFrames !== fb[i].durationFrames) {
      return false;
    }
  }
  const pa = a.props ?? [];
  const pb = b.props ?? [];
  if (pa.length !== pb.length) return false;
  for (let i = 0; i < pa.length; i++) {
    if (
      pa[i].id !== pb[i].id ||
      pa[i].preset !== pb[i].preset ||
      pa[i].socket !== pb[i].socket ||
      pa[i].scale !== pb[i].scale ||
      pa[i].visible !== pb[i].visible ||
      !sameVec3(pa[i].offset, pb[i].offset) ||
      !sameVec3(pa[i].rotDeg, pb[i].rotDeg)
    ) {
      return false;
    }
  }
  return true;
}
