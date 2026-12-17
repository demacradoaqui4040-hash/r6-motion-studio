import {
  evaluateClipPose,
  findTrackSegmentAtFrame,
  resolveKeyframeTangentHandles,
  subdivideTrackBezierAtFrame,
} from "./kinematics.js";
import { R6_HIERARCHY_ORDER } from "./rigSchema.js";
import {
  cloneChannelTangents,
  cloneKeyframe,
  compactChannelTangents,
  getKeyframeEffectiveAxisMode,
  getTrackBezierHandleVisibility,
  pruneLostBezierSegmentTangents,
  reconcileClipTopologyChange,
  reconcileMovedEntriesTangents,
  resizeClipDuration,
  resolveKeyframeTangentRetention,
  retainChannelTangentsForKeyframe,
  sanitizeAlignedMissingSide,
  setClipLoop,
  sortKeyframes,
  usesBezierSegment,
} from "./tangentReconcile.js";
import type {
  ArcDirection,
  BezierHandle2D,
  BezierHandleTuple,
  ChannelTangents,
  EasingDirection,
  EasingStyle,
  JointName,
  Keyframe,
  PathMode,
  RigClip,
  TangentMode,
  Vec3,
} from "./types.js";

export {
  cloneChannelTangents,
  cloneKeyframe,
  getKeyframeEffectiveAxisMode,
  getTrackBezierHandleVisibility,
  pruneLostBezierSegmentTangents,
  reconcileClipTopologyChange,
  reconcileMovedEntriesTangents,
  resizeClipDuration,
  resolveKeyframeTangentRetention,
  retainChannelTangentsForKeyframe,
  sanitizeAlignedMissingSide,
  setClipLoop,
};

export interface JointKeyframePatch {
  pos?: Vec3;
  rotDeg?: Vec3;
  easing?: EasingStyle;
  direction?: EasingDirection;
  pathMode?: PathMode;
  arcDirection?: ArcDirection;
  arcAmount?: number;
}

export interface KeyRef {
  joint: JointName;
  frame: number;
}

function roundScalar(n: number, decimals: number): number {
  const f = Math.pow(10, decimals);
  return Math.round(n * f) / f;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Deletes target keyframes from `curr` and prunes any adjacent Bezier handles whose
 * owning segment was removed by the deletion (including >=2 -> 1 reductions).
 */
export function deleteTrackKeyframes(curr: RigClip, targets: KeyRef[]): RigClip {
  if (targets.length === 0) return curr;
  const byJoint = new Map<JointName, Set<number>>();
  for (const ref of targets) {
    if (!byJoint.has(ref.joint)) byJoint.set(ref.joint, new Set());
    byJoint.get(ref.joint)!.add(ref.frame);
  }

  let changed = false;
  const nextTracks: Partial<Record<JointName, Keyframe[]>> = { ...curr.tracks };
  for (const [joint, framesToDelete] of byJoint.entries()) {
    const origList = curr.tracks[joint] ?? [];
    if (origList.length === 0) continue;
    const filtered = origList.filter((k) => !framesToDelete.has(k.frame));
    if (filtered.length === origList.length) continue;
    changed = true;
    nextTracks[joint] = pruneLostBezierSegmentTangents(
      origList,
      filtered,
      curr.loop,
      curr.durationFrames,
      curr.loop,
      curr.durationFrames
    );
  }

  return changed ? { ...curr, tracks: nextTracks } : curr;
}

/** Inserts or updates a single joint keyframe non-destructively, preserving unrelated metadata & tangents. */
export function mutateJointKeyframe(
  curr: RigClip,
  joint: JointName,
  targetFrame: number,
  patch: JointKeyframePatch
): RigClip {
  const cleanFrame = Math.max(0, Math.min(curr.durationFrames, Math.round(targetFrame)));
  const origList = curr.tracks[joint] ?? [];
  const list = [...origList];
  const idx = list.findIndex((k) => k.frame === cleanFrame);
  const prevKf = idx >= 0 ? list[idx] : undefined;

  const sortedOrig = sortKeyframes(origList);
  const seg = !prevKf
    ? findTrackSegmentAtFrame(sortedOrig, cleanFrame, curr.loop, curr.durationFrames)
    : null;

  const nearestPrev = [...list]
    .filter((k) => k.frame < cleanFrame)
    .sort((a, b) => b.frame - a.frame)[0];

  const nextEasing = patch.easing ?? prevKf?.easing ?? seg?.owner.easing ?? nearestPrev?.easing ?? "Linear";
  const nextDirection = patch.direction ?? prevKf?.direction ?? seg?.owner.direction ?? nearestPrev?.direction ?? "Out";

  if (
    !prevKf &&
    seg &&
    usesBezierSegment(sortedOrig[seg.idxA], sortedOrig[seg.idxB]) &&
    nextEasing === "Bezier"
  ) {
    const sub = subdivideTrackBezierAtFrame(origList, cleanFrame, curr.loop, curr.durationFrames, {
      overridePos: patch.pos,
      overrideRotDeg: patch.rotDeg,
      explicitEasing: patch.easing,
      explicitDirection: patch.direction,
      pathMode: patch.pathMode,
      arcDirection: patch.arcDirection,
      arcAmount: patch.arcAmount,
    });
    if (sub.didSubdivide) {
      const prunedList = pruneLostBezierSegmentTangents(
        origList,
        sub.track,
        curr.loop,
        curr.durationFrames,
        curr.loop,
        curr.durationFrames
      );
      return { ...curr, tracks: { ...curr.tracks, [joint]: prunedList } };
    }
  }

  const needBasePose =
    !prevKf ||
    (patch.rotDeg === undefined && !prevKf.rotDeg) ||
    (patch.pos === undefined && !prevKf.pos);
  const basePose = needBasePose ? evaluateClipPose(curr, cleanFrame) : null;

  const nextPathMode = patch.pathMode ?? prevKf?.pathMode;
  const nextArcDir = patch.arcDirection ?? prevKf?.arcDirection;
  const nextArcAmount = patch.arcAmount ?? prevKf?.arcAmount;

  let nextPos: Vec3 | undefined;
  if (patch.pos) {
    nextPos = [patch.pos[0], patch.pos[1], patch.pos[2]];
  } else if (prevKf?.pos) {
    nextPos = [prevKf.pos[0], prevKf.pos[1], prevKf.pos[2]];
  } else if (basePose && basePose[joint].pos.some((v) => Math.abs(v) > 1e-4)) {
    nextPos = [
      roundScalar(basePose[joint].pos[0], 3),
      roundScalar(basePose[joint].pos[1], 3),
      roundScalar(basePose[joint].pos[2], 3),
    ];
  }

  let nextRot: Vec3;
  if (patch.rotDeg) {
    nextRot = [patch.rotDeg[0], patch.rotDeg[1], patch.rotDeg[2]];
  } else if (prevKf?.rotDeg) {
    nextRot = [prevKf.rotDeg[0], prevKf.rotDeg[1], prevKf.rotDeg[2]];
  } else {
    const rawRot = basePose![joint].rotDeg;
    nextRot = [roundScalar(rawRot[0], 2), roundScalar(rawRot[1], 2), roundScalar(rawRot[2], 2)];
  }

  let prevRotTangents: ChannelTangents | undefined;
  let prevPosTangents: ChannelTangents | undefined;
  if (!patch.easing) {
    prevRotTangents = cloneChannelTangents(prevKf?.rotTangents);
    prevPosTangents = cloneChannelTangents(prevKf?.posTangents);
  } else if (nextEasing === "Bezier") {
    if (prevKf && prevKf.easing !== "Bezier") {
      prevRotTangents = sanitizeAlignedMissingSide(prevKf.rotTangents, "in");
      prevPosTangents = sanitizeAlignedMissingSide(prevKf.posTangents, "in");
    } else {
      prevRotTangents = cloneChannelTangents(prevKf?.rotTangents);
      prevPosTangents = cloneChannelTangents(prevKf?.posTangents);
    }
  } else {
    const retention = resolveKeyframeTangentRetention(list, cleanFrame, nextEasing, curr.loop, curr.durationFrames);
    prevRotTangents = retainChannelTangentsForKeyframe(prevKf?.rotTangents, retention);
    prevPosTangents = retainChannelTangentsForKeyframe(prevKf?.posTangents, retention);
  }

  const initRotTangents: ChannelTangents | undefined = prevRotTangents
    ? prevRotTangents
    : !prevKf && nextEasing === "Bezier"
      ? { mode: "auto_clamped" }
      : undefined;
  const initPosTangents: ChannelTangents | undefined = prevPosTangents
    ? prevPosTangents
    : !prevKf && nextEasing === "Bezier" && nextPos
      ? { mode: "auto_clamped" }
      : undefined;

  const entry: Keyframe = {
    frame: cleanFrame,
    pos: nextPos,
    rotDeg: nextRot,
    easing: nextEasing,
    direction: nextDirection,
    ...(nextPathMode && nextPathMode !== "auto" ? { pathMode: nextPathMode } : {}),
    ...(nextPathMode === "curved" && nextArcDir && nextArcDir !== "auto"
      ? { arcDirection: nextArcDir }
      : nextPathMode === undefined && nextArcDir && nextArcDir !== "auto"
        ? { arcDirection: nextArcDir }
        : {}),
    ...(nextPathMode === "curved" && typeof nextArcAmount === "number"
      ? { arcAmount: round2(nextArcAmount) }
      : nextPathMode === undefined && typeof nextArcAmount === "number"
        ? { arcAmount: round2(nextArcAmount) }
        : {}),
    ...(initRotTangents ? { rotTangents: initRotTangents } : {}),
    ...(initPosTangents ? { posTangents: initPosTangents } : {}),
  };

  if (idx >= 0) list[idx] = entry;
  else list.push(entry);

  // Auto-sync loop closure endpoints f0 <-> f[dur] when editing a looping clip
  if (
    curr.loop &&
    curr.durationFrames > 0 &&
    (cleanFrame === 0 || cleanFrame === curr.durationFrames) &&
    (patch.pos !== undefined || patch.rotDeg !== undefined)
  ) {
    const oppFrame = cleanFrame === 0 ? curr.durationFrames : 0;
    const oppIdx = list.findIndex((k) => Math.round(k.frame) === oppFrame);
    if (oppIdx >= 0) {
      const clonedOpp = cloneKeyframe(list[oppIdx]);
      list[oppIdx] = {
        ...clonedOpp,
        pos: entry.pos ? [...entry.pos] : undefined,
        rotDeg: [...entry.rotDeg],
      };
    }
  }

  list.sort((a, b) => a.frame - b.frame);
  const prunedList = pruneLostBezierSegmentTangents(
    origList,
    list,
    curr.loop,
    curr.durationFrames,
    curr.loop,
    curr.durationFrames
  );
  return { ...curr, tracks: { ...curr.tracks, [joint]: prunedList } };
}

/**
 * Sets tangent mode on `axes` (or all 3 axes if omitted) without freezing or altering untouched sibling axes,
 * and without clobbering non-Bezier easing on incoming segments when an outgoing Bezier segment owns the curve.
 */
export function setTrackKeyframeTangentMode(
  curr: RigClip,
  joint: JointName,
  targetFrame: number,
  channel: "rot" | "pos",
  mode: TangentMode,
  axes?: Array<0 | 1 | 2>
): RigClip {
  const rawList = curr.tracks[joint];
  if (!rawList || rawList.length === 0) return curr;
  const list = sortKeyframes(rawList).map((k) => cloneKeyframe(k));
  const idx = list.findIndex((k) => k.frame === targetFrame);
  if (idx < 0) return curr;
  const vis = getTrackBezierHandleVisibility(list, idx, curr.loop, curr.durationFrames);
  if (!vis.showIn && !vis.showOut) return curr;
  const effectiveMode: TangentMode = mode === "aligned" && !(vis.showIn && vis.showOut) ? "free" : mode;

  const prev = list[idx];
  const chanKey = channel === "rot" ? "rotTangents" : "posTangents";
  const oldChan = prev[chanKey];
  const targetAxes = new Set<0 | 1 | 2>(axes && axes.length > 0 ? axes : [0, 1, 2]);

  const axisModes: [TangentMode, TangentMode, TangentMode] = [
    getKeyframeEffectiveAxisMode(prev, channel, 0),
    getKeyframeEffectiveAxisMode(prev, channel, 1),
    getKeyframeEffectiveAxisMode(prev, channel, 2),
  ];
  const inArr: BezierHandleTuple = [
    oldChan?.in?.[0] ? { ...oldChan.in[0] } : null,
    oldChan?.in?.[1] ? { ...oldChan.in[1] } : null,
    oldChan?.in?.[2] ? { ...oldChan.in[2] } : null,
  ];
  const outArr: BezierHandleTuple = [
    oldChan?.out?.[0] ? { ...oldChan.out[0] } : null,
    oldChan?.out?.[1] ? { ...oldChan.out[1] } : null,
    oldChan?.out?.[2] ? { ...oldChan.out[2] } : null,
  ];

  for (const ax of [0, 1, 2] as const) {
    if (!targetAxes.has(ax)) continue;
    axisModes[ax] = effectiveMode;
    if (effectiveMode === "auto_clamped" || effectiveMode === "vector") {
      inArr[ax] = null;
      outArr[ax] = null;
    } else {
      const resolved = resolveKeyframeTangentHandles(list, idx, channel, ax, curr.loop, curr.durationFrames);
      if (vis.showIn && !inArr[ax]) inArr[ax] = { ...resolved.inHandle };
      if (vis.showOut && !outArr[ax]) outArr[ax] = { ...resolved.outHandle };
    }
  }

  list[idx] = {
    ...prev,
    easing: prev.easing,
    [chanKey]: compactChannelTangents(oldChan?.mode ?? "auto_clamped", axisModes, inArr, outArr),
  };
  return { ...curr, tracks: { ...curr.tracks, [joint]: list } };
}

/**
 * Updates ONLY a single stored local `[channel][axis]` scalar value on an existing keyframe
 * (never calling evaluateClipPose or touching sibling axes, other channels, or metadata/tangents).
 * For closed looping endpoints (f0 <-> f[dur]) that matched on that axis, syncs only that axis.
 */
export function updateTrackCurveKeyValue(
  curr: RigClip,
  joint: JointName,
  targetFrame: number,
  channel: "rot" | "pos",
  axis: 0 | 1 | 2,
  nextValue: number
): RigClip {
  if (!Number.isFinite(nextValue)) return curr;
  const rawList = curr.tracks[joint];
  if (!rawList || rawList.length === 0) return curr;
  const cleanFrame = Math.max(0, Math.min(curr.durationFrames, Math.round(targetFrame)));
  const list = rawList.map((k) => cloneKeyframe(k));
  const idx = list.findIndex((k) => k.frame === cleanFrame);
  if (idx < 0) return curr;

  const target = list[idx];
  const oldCurVal = channel === "rot" ? target.rotDeg[axis] : (target.pos?.[axis] ?? 0);
  const clamped =
    channel === "rot"
      ? round2(Math.max(-360, Math.min(360, nextValue)))
      : roundScalar(Math.max(-8, Math.min(8, nextValue)), 3);

  if (channel === "rot") {
    target.rotDeg[axis] = clamped;
  } else {
    target.pos = target.pos ? [target.pos[0], target.pos[1], target.pos[2]] : [0, 0, 0];
    target.pos[axis] = clamped;
  }

  if (
    curr.loop &&
    curr.durationFrames > 0 &&
    (cleanFrame === 0 || cleanFrame === curr.durationFrames)
  ) {
    const oppFrame = cleanFrame === 0 ? curr.durationFrames : 0;
    const oppIdx = list.findIndex((k) => Math.round(k.frame) === oppFrame);
    if (oppIdx >= 0) {
      const opp = list[oppIdx];
      const oldOppVal = channel === "rot" ? opp.rotDeg[axis] : (opp.pos?.[axis] ?? 0);
      if (Math.abs(oldOppVal - oldCurVal) < 1e-4) {
        if (channel === "rot") {
          opp.rotDeg[axis] = clamped;
        } else {
          opp.pos = opp.pos ? [opp.pos[0], opp.pos[1], opp.pos[2]] : [0, 0, 0];
          opp.pos[axis] = clamped;
        }
      }
    }
  }

  return { ...curr, tracks: { ...curr.tracks, [joint]: list } };
}

/**
 * Updates a single axis handle (`in` or `out`) on a keyframe without mutating sibling axes
 * and without overwriting incoming non-Bezier easing or collapsing opposite `dt` across units.
 */
export function setTrackKeyframeTangentHandle(
  curr: RigClip,
  joint: JointName,
  targetFrame: number,
  channel: "rot" | "pos",
  axis: 0 | 1 | 2,
  side: "in" | "out",
  handle: BezierHandle2D
): RigClip {
  if (!Number.isFinite(handle.dt) || !Number.isFinite(handle.dv)) return curr;
  const rawList = curr.tracks[joint];
  if (!rawList || rawList.length === 0) return curr;
  const list = sortKeyframes(rawList).map((k) => cloneKeyframe(k));
  const idx = list.findIndex((k) => k.frame === targetFrame);
  if (idx < 0) return curr;
  const vis = getTrackBezierHandleVisibility(list, idx, curr.loop, curr.durationFrames);
  if ((side === "in" && !vis.showIn) || (side === "out" && !vis.showOut)) {
    return curr;
  }

  const prev = list[idx];
  const chanKey = channel === "rot" ? "rotTangents" : "posTangents";
  const oldChan = prev[chanKey];

  const oldAxisMode = getKeyframeEffectiveAxisMode(prev, channel, axis);
  const bothSidesBezier = vis.showIn && vis.showOut;
  const nextAxisMode: TangentMode = oldAxisMode === "free" || !bothSidesBezier ? "free" : "aligned";

  const axisModes: [TangentMode, TangentMode, TangentMode] = [
    getKeyframeEffectiveAxisMode(prev, channel, 0),
    getKeyframeEffectiveAxisMode(prev, channel, 1),
    getKeyframeEffectiveAxisMode(prev, channel, 2),
  ];
  axisModes[axis] = nextAxisMode;

  const inArr: BezierHandleTuple = [
    oldChan?.in?.[0] ? { ...oldChan.in[0] } : null,
    oldChan?.in?.[1] ? { ...oldChan.in[1] } : null,
    oldChan?.in?.[2] ? { ...oldChan.in[2] } : null,
  ];
  const outArr: BezierHandleTuple = [
    oldChan?.out?.[0] ? { ...oldChan.out[0] } : null,
    oldChan?.out?.[1] ? { ...oldChan.out[1] } : null,
    oldChan?.out?.[2] ? { ...oldChan.out[2] } : null,
  ];

  const resolvedAxis = resolveKeyframeTangentHandles(list, idx, channel, axis, curr.loop, curr.durationFrames);

  if (side === "in") {
    const clampedDt = Math.min(-0.05, handle.dt);
    const nextIn: BezierHandle2D = { dt: round2(clampedDt), dv: round2(handle.dv) };
    inArr[axis] = nextIn;
    if (nextAxisMode === "aligned" && vis.showOut) {
      const oppBase = outArr[axis] ?? resolvedAxis.outHandle;
      const oppDt = Math.max(0.05, oppBase.dt);
      const slope = nextIn.dv / nextIn.dt;
      outArr[axis] = { dt: round2(oppDt), dv: round2(slope * oppDt) };
    } else if (vis.showOut && !outArr[axis]) {
      outArr[axis] = { ...resolvedAxis.outHandle };
    }
  } else {
    const clampedDt = Math.max(0.05, handle.dt);
    const nextOut: BezierHandle2D = { dt: round2(clampedDt), dv: round2(handle.dv) };
    outArr[axis] = nextOut;
    if (nextAxisMode === "aligned" && vis.showIn) {
      const oppBase = inArr[axis] ?? resolvedAxis.inHandle;
      const oppDt = Math.min(-0.05, oppBase.dt);
      const slope = nextOut.dv / nextOut.dt;
      inArr[axis] = { dt: round2(oppDt), dv: round2(slope * oppDt) };
    } else if (vis.showIn && !inArr[axis]) {
      inArr[axis] = { ...resolvedAxis.inHandle };
    }
  }

  list[idx] = {
    ...prev,
    [chanKey]: compactChannelTangents(oldChan?.mode ?? "auto_clamped", axisModes, inArr, outArr),
  };
  return { ...curr, tracks: { ...curr.tracks, [joint]: list } };
}

function scaleHandleDt(h: BezierHandle2D | null | undefined, ratio: number, side: "in" | "out"): BezierHandle2D | null {
  if (!h) return null;
  const scaled = h.dt * ratio;
  const clamped = side === "in" ? Math.min(-0.05, scaled) : Math.max(0.05, scaled);
  return { dt: round2(clamped), dv: h.dv };
}

function scaleSideCustomDt(kf: Keyframe, side: "in" | "out", ratio: number): void {
  for (const chan of [kf.rotTangents, kf.posTangents]) {
    if (!chan) continue;
    const arr = side === "in" ? chan.in : chan.out;
    if (!arr) continue;
    for (const ax of [0, 1, 2] as const) {
      if (arr[ax]) arr[ax] = scaleHandleDt(arr[ax], ratio, side);
    }
  }
}

function applySpanRescaleAfterOrderPreservingEdit(
  origSorted: Keyframe[],
  nextEntries: Array<{ origIdx: number; kf: Keyframe }>
): Array<{ origIdx: number; kf: Keyframe }> {
  const sorted = [...nextEntries].sort((a, b) => a.kf.frame - b.kf.frame);
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    // Rescale handles only across directly adjacent pairs whose original keyframe order stayed intact
    if (a.origIdx + 1 !== b.origIdx) continue;
    const oldSpan = origSorted[b.origIdx].frame - origSorted[a.origIdx].frame;
    const newSpan = b.kf.frame - a.kf.frame;
    if (oldSpan <= 0 || newSpan <= 0 || oldSpan === newSpan) continue;
    const ratio = newSpan / oldSpan;
    scaleSideCustomDt(a.kf, "out", ratio);
    scaleSideCustomDt(b.kf, "in", ratio);
  }
  return sorted;
}

/**
 * Moves or copy-duplicates keyframes across tracks, always deep-cloning keyframes and proportionally
 * rescaling custom `dt` handles on resized spans when moving without reordering/overwriting keys.
 */
export function moveTrackKeyframes(
  baseTracks: Partial<Record<JointName, Keyframe[]>>,
  targets: KeyRef[],
  deltaFrames: number,
  durationFrames: number,
  copy = false,
  loop = false
): { tracks: Partial<Record<JointName, Keyframe[]>>; selected: KeyRef[] } {
  const nextTracks: Partial<Record<JointName, Keyframe[]>> = {};
  for (const joint of R6_HIERARCHY_ORDER) {
    const list = baseTracks[joint];
    if (list) nextTracks[joint] = list.map((k) => cloneKeyframe(k));
  }

  const movedByJoint = new Map<JointName, Set<number>>();
  for (const ref of targets) {
    if (!movedByJoint.has(ref.joint)) movedByJoint.set(ref.joint, new Set());
    movedByJoint.get(ref.joint)!.add(ref.frame);
  }

  const selected: KeyRef[] = [];
  for (const [joint, origFrames] of movedByJoint.entries()) {
    const origSorted = sortKeyframes(baseTracks[joint] ?? []);
    const byFrame = new Map<number, { origIdx: number; kf: Keyframe }>();

    origSorted.forEach((k, origIdx) => {
      if (copy || !origFrames.has(k.frame)) {
        byFrame.set(k.frame, { origIdx, kf: cloneKeyframe(k) });
      }
    });

    origSorted.forEach((src, origIdx) => {
      if (!origFrames.has(src.frame)) return;
      const f1 = Math.max(0, Math.min(durationFrames, src.frame + deltaFrames));
      byFrame.set(f1, {
        origIdx,
        kf: cloneKeyframe(src, f1),
      });
      selected.push({ joint, frame: f1 });
    });

    if (copy) {
      const sortedEntries = [...byFrame.values()].sort((a, b) => a.kf.frame - b.kf.frame);
      nextTracks[joint] = reconcileMovedEntriesTangents(origSorted, sortedEntries, loop, durationFrames);
    } else {
      const sortedEntries = applySpanRescaleAfterOrderPreservingEdit(origSorted, [...byFrame.values()]);
      nextTracks[joint] = reconcileMovedEntriesTangents(origSorted, sortedEntries, loop, durationFrames);
    }
  }

  return { tracks: nextTracks, selected };
}

/**
 * Proportionally retimes selected keyframes to `[newMin, newMax]`, deep-cloning keyframes and rescaling
 * custom Bezier `dt` handles across resized spans without mutating unrelated spans.
 */
export function retimeTrackKeyframes(
  baseTracks: Partial<Record<JointName, Keyframe[]>>,
  targets: KeyRef[],
  minF: number,
  maxF: number,
  newMin: number,
  newMax: number,
  durationFrames: number,
  loop = false
): { tracks: Partial<Record<JointName, Keyframe[]>>; selected: KeyRef[] } {
  const nextTracks: Partial<Record<JointName, Keyframe[]>> = {};
  for (const joint of R6_HIERARCHY_ORDER) {
    const list = baseTracks[joint];
    if (list) nextTracks[joint] = list.map((k) => cloneKeyframe(k));
  }

  const grouped = new Map<JointName, Set<number>>();
  for (const ref of targets) {
    if (!grouped.has(ref.joint)) grouped.set(ref.joint, new Set());
    grouped.get(ref.joint)!.add(ref.frame);
  }

  const span = Math.max(1, maxF - minF);
  const selected: KeyRef[] = [];

  for (const [joint, frames] of grouped.entries()) {
    const origSorted = sortKeyframes(baseTracks[joint] ?? []);
    const byFrame = new Map<number, { origIdx: number; kf: Keyframe }>();

    origSorted.forEach((k, origIdx) => {
      if (!frames.has(k.frame)) {
        byFrame.set(k.frame, { origIdx, kf: cloneKeyframe(k) });
      }
    });

    origSorted.forEach((src, origIdx) => {
      if (!frames.has(src.frame)) return;
      const u = (src.frame - minF) / span;
      const f1 = Math.max(0, Math.min(durationFrames, Math.round(newMin + u * (newMax - newMin))));
      byFrame.set(f1, { origIdx, kf: cloneKeyframe(src, f1) });
      selected.push({ joint, frame: f1 });
    });

    const sortedEntries = applySpanRescaleAfterOrderPreservingEdit(origSorted, [...byFrame.values()]);
    nextTracks[joint] = reconcileMovedEntriesTangents(origSorted, sortedEntries, loop, durationFrames);
  }

  return { tracks: nextTracks, selected };
}

/** Deep-clones and duplicates target keyframes offset by `offsetFrames`. */
export function duplicateTrackKeyframes(
  curr: RigClip,
  targets: KeyRef[],
  offsetFrames = 2
): { clip: RigClip; selected: KeyRef[]; maxTargetFrame: number } {
  const result = moveTrackKeyframes(curr.tracks, targets, offsetFrames, curr.durationFrames, true, curr.loop);
  let maxTargetFrame = 0;
  for (const ref of result.selected) {
    if (ref.frame > maxTargetFrame) maxTargetFrame = ref.frame;
  }
  return {
    clip: { ...curr, tracks: result.tracks },
    selected: result.selected,
    maxTargetFrame,
  };
}

export interface CopiedKeyItem {
  joint: JointName;
  dt: number;
  kf: Keyframe;
}

/**
 * Pastes copied keyframes into `curr` anchored at `destAnchor`, cloning all keys and
 * reconciling Bezier tangent ownership for pasted keys and affected neighbors without
 * modifying unaffected custom Bezier handles.
 */
export function pasteTrackKeyframes(
  curr: RigClip,
  items: CopiedKeyItem[],
  destAnchor: number
): { clip: RigClip; selected: KeyRef[] } {
  if (items.length === 0) return { clip: curr, selected: [] };

  const byJoint = new Map<JointName, CopiedKeyItem[]>();
  for (const item of items) {
    if (!byJoint.has(item.joint)) byJoint.set(item.joint, []);
    byJoint.get(item.joint)!.push(item);
  }

  const nextTracks: Partial<Record<JointName, Keyframe[]>> = { ...curr.tracks };
  const selected: KeyRef[] = [];
  const selectedSeen = new Set<string>();

  for (const [joint, jointItems] of byJoint.entries()) {
    const origList = curr.tracks[joint] ?? [];
    const byFrame = new Map<number, Keyframe>();
    for (const k of origList) {
      byFrame.set(Math.round(k.frame), cloneKeyframe(k));
    }

    const pastedFrames = new Set<number>();
    for (const item of jointItems) {
      const destFrame = Math.max(0, Math.min(curr.durationFrames, Math.round(destAnchor + item.dt)));
      byFrame.set(destFrame, cloneKeyframe(item.kf, destFrame));
      pastedFrames.add(destFrame);
      const refKey = `${joint}:${destFrame}`;
      if (!selectedSeen.has(refKey)) {
        selectedSeen.add(refKey);
        selected.push({ joint, frame: destFrame });
      }
    }

    const nextList = sortKeyframes([...byFrame.values()]);
    nextTracks[joint] = pruneLostBezierSegmentTangents(
      origList,
      nextList,
      curr.loop,
      curr.durationFrames,
      curr.loop,
      curr.durationFrames,
      pastedFrames
    );
  }

  return {
    clip: { ...curr, tracks: nextTracks },
    selected,
  };
}
