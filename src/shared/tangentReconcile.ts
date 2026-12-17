import { R6_HIERARCHY_ORDER } from "./rigSchema.js";
import type {
  AxisTangentModes,
  BezierHandle2D,
  BezierHandleTuple,
  ChannelTangents,
  EasingStyle,
  JointName,
  Keyframe,
  RigClip,
  TangentMode,
} from "./types.js";

/** Returns a new sorted copy of `kfs` ordered by ascending `frame`. */
export function sortKeyframes(kfs: Keyframe[]): Keyframe[] {
  return [...kfs].sort((a, b) => a.frame - b.frame);
}

/** Destination-keyframe ownership rule: segment `[a..b]` uses Bezier iff `b.easing === "Bezier"`. */
export function usesBezierSegment(_a: Keyframe, b: Keyframe): boolean {
  return b.easing === "Bezier";
}

/** Returns a finite copy of `h`, or `null` if missing or non-finite (`NaN` / `±Infinity`). */
export function cloneFiniteHandle(h?: BezierHandle2D | null): BezierHandle2D | null {
  if (!h) return null;
  if (typeof h.dt !== "number" || typeof h.dv !== "number") return null;
  if (!Number.isFinite(h.dt) || !Number.isFinite(h.dv)) return null;
  return { dt: h.dt, dv: h.dv };
}

/** Deep-clones a ChannelTangents block, preserving axisModes and nullable finite per-axis handles. */
export function cloneChannelTangents(tangents?: ChannelTangents): ChannelTangents | undefined {
  if (!tangents) return undefined;
  const cloneTuple = (arr?: BezierHandleTuple): BezierHandleTuple | undefined => {
    if (!arr) return undefined;
    const next: BezierHandleTuple = [
      cloneFiniteHandle(arr[0]),
      cloneFiniteHandle(arr[1]),
      cloneFiniteHandle(arr[2]),
    ];
    return next[0] || next[1] || next[2] ? next : undefined;
  };
  const nextIn = cloneTuple(tangents.in);
  const nextOut = cloneTuple(tangents.out);
  return {
    mode: tangents.mode,
    ...(tangents.axisModes ? { axisModes: [...tangents.axisModes] as AxisTangentModes } : {}),
    ...(nextIn ? { in: nextIn } : {}),
    ...(nextOut ? { out: nextOut } : {}),
  };
}

/** Deep-clones a Keyframe including position, rotation, path metadata, and tangents. */
export function cloneKeyframe(kf: Keyframe, frameOverride?: number): Keyframe {
  const rotTangents = cloneChannelTangents(kf.rotTangents);
  const posTangents = cloneChannelTangents(kf.posTangents);
  return {
    frame: frameOverride ?? kf.frame,
    ...(kf.pos ? { pos: [kf.pos[0], kf.pos[1], kf.pos[2]] as [number, number, number] } : {}),
    rotDeg: [kf.rotDeg[0], kf.rotDeg[1], kf.rotDeg[2]],
    easing: kf.easing,
    direction: kf.direction,
    ...(kf.pathMode ? { pathMode: kf.pathMode } : {}),
    ...(kf.arcDirection ? { arcDirection: kf.arcDirection } : {}),
    ...(typeof kf.arcAmount === "number" ? { arcAmount: kf.arcAmount } : {}),
    ...(rotTangents ? { rotTangents } : {}),
    ...(posTangents ? { posTangents } : {}),
  };
}

/** Returns the effective tangent mode for a single axis, honoring per-axis overrides. */
export function getKeyframeEffectiveAxisMode(
  kf: Keyframe | undefined,
  channel: "rot" | "pos",
  axis: 0 | 1 | 2
): TangentMode {
  const chan = channel === "rot" ? kf?.rotTangents : kf?.posTangents;
  return chan?.axisModes?.[axis] ?? chan?.mode ?? "auto_clamped";
}

/**
 * Matches sampleTrackAtFrame & resolveKeyframeTangentHandles segment ownership so UI handle visibility
 * agrees 100% with the evaluator.
 */
export function getTrackBezierHandleVisibility(
  sorted: Keyframe[],
  idx: number,
  loop: boolean,
  durationFrames: number
): { showIn: boolean; showOut: boolean; prevIdx: number; nextIdx: number } {
  const n = sorted.length;
  if (idx < 0 || idx >= n || n < 2) {
    return { showIn: false, showOut: false, prevIdx: -1, nextIdx: -1 };
  }
  const hasDuplicateLoopSeam =
    loop &&
    n >= 3 &&
    Math.round(sorted[0].frame) === 0 &&
    Math.round(sorted[n - 1].frame) === Math.round(durationFrames);

  let prevIdx = -1;
  let nextIdx = -1;

  if (hasDuplicateLoopSeam) {
    // At duplicated seam f0 / f[dur], f0 owns outgoing [f0..next] and f[dur] owns incoming [prev..f[dur]]
    prevIdx = idx > 0 ? idx - 1 : -1;
    nextIdx = idx + 1 < n ? idx + 1 : -1;
  } else if (loop && durationFrames > sorted[n - 1].frame) {
    prevIdx = (idx - 1 + n) % n;
    nextIdx = (idx + 1) % n;
  } else {
    prevIdx = idx > 0 ? idx - 1 : -1;
    nextIdx = idx + 1 < n ? idx + 1 : -1;
  }

  const showIn = prevIdx >= 0 && usesBezierSegment(sorted[prevIdx], sorted[idx]);
  const showOut = nextIdx >= 0 && usesBezierSegment(sorted[idx], sorted[nextIdx]);
  return { showIn, showOut, prevIdx, nextIdx };
}

/** Packs per-axis tangent modes and non-empty `in`/`out` tuples into a minimal `ChannelTangents`. */
export function compactChannelTangents(
  fallbackMode: TangentMode,
  axisModes: [TangentMode, TangentMode, TangentMode],
  inArr: BezierHandleTuple,
  outArr: BezierHandleTuple
): ChannelTangents {
  const inHasAny = Boolean(inArr[0] || inArr[1] || inArr[2]);
  const outHasAny = Boolean(outArr[0] || outArr[1] || outArr[2]);
  const allSameMode = axisModes[0] === axisModes[1] && axisModes[1] === axisModes[2];
  const baseMode = allSameMode ? axisModes[0] : fallbackMode;

  if (allSameMode && !inHasAny && !outHasAny) {
    return { mode: baseMode };
  }

  const packedModes: AxisTangentModes | undefined = allSameMode
    ? undefined
    : [
        axisModes[0] === baseMode ? null : axisModes[0],
        axisModes[1] === baseMode ? null : axisModes[1],
        axisModes[2] === baseMode ? null : axisModes[2],
      ];

  return {
    mode: baseMode,
    ...(packedModes ? { axisModes: packedModes } : {}),
    ...(inHasAny ? { in: inArr } : {}),
    ...(outHasAny ? { out: outArr } : {}),
  };
}

/**
 * Retains only the channel tangent handles still needed by adjacent Bezier segments
 * (`keepIn` for incoming `[prev..cur]` and `keepOut` for outgoing `[cur..next]`).
 */
export function retainChannelTangentsForKeyframe(
  tangents: ChannelTangents | undefined,
  opts: { keepIn: boolean; keepOut: boolean }
): ChannelTangents | undefined {
  if (!tangents) return undefined;
  if (opts.keepIn && opts.keepOut) return cloneChannelTangents(tangents);
  if (!opts.keepIn && !opts.keepOut) return undefined;

  const cloned = cloneChannelTangents(tangents)!;
  const inArr: BezierHandleTuple = opts.keepIn && cloned.in ? cloned.in : [null, null, null];
  const outArr: BezierHandleTuple = opts.keepOut && cloned.out ? cloned.out : [null, null, null];
  const axisModes: [TangentMode, TangentMode, TangentMode] = [
    cloned.axisModes?.[0] ?? cloned.mode,
    cloned.axisModes?.[1] ?? cloned.mode,
    cloned.axisModes?.[2] ?? cloned.mode,
  ];

  for (const ax of [0, 1, 2] as const) {
    const hasRemaining = Boolean(inArr[ax] || outArr[ax]);
    if (axisModes[ax] === "aligned") {
      axisModes[ax] = hasRemaining ? "free" : "auto_clamped";
    } else if (axisModes[ax] === "free" && !hasRemaining) {
      axisModes[ax] = "auto_clamped";
    }
  }

  const hasAnyHandle = Boolean(
    inArr[0] || inArr[1] || inArr[2] || outArr[0] || outArr[1] || outArr[2]
  );
  const fallbackMode: TangentMode =
    cloned.mode === "aligned" || (cloned.mode === "free" && !hasAnyHandle)
      ? "auto_clamped"
      : cloned.mode;

  return compactChannelTangents(fallbackMode, axisModes, inArr, outArr);
}

/**
 * Determines which tangent sides (`keepIn` / `keepOut`) remain active when a keyframe at
 * `targetFrame` takes `nextEasing` under destination-keyframe Bezier segment ownership.
 */
export function resolveKeyframeTangentRetention(
  track: Keyframe[] | undefined,
  targetFrame: number,
  nextEasing: EasingStyle,
  loop: boolean,
  durationFrames: number
): { keepIn: boolean; keepOut: boolean } {
  const cleanFrame = Math.round(targetFrame);
  const candidate = sortKeyframes(track ?? []).map((k) => ({ ...k }));
  let idx = candidate.findIndex((k) => Math.round(k.frame) === cleanFrame);
  if (idx >= 0) {
    candidate[idx] = { ...candidate[idx], easing: nextEasing };
  } else {
    candidate.push({
      frame: cleanFrame,
      rotDeg: [0, 0, 0],
      easing: nextEasing,
      direction: "Out",
    });
    candidate.sort((a, b) => a.frame - b.frame);
    idx = candidate.findIndex((k) => Math.round(k.frame) === cleanFrame);
  }
  const vis = getTrackBezierHandleVisibility(candidate, idx, loop, durationFrames);
  return { keepIn: vis.showIn, keepOut: vis.showOut };
}

/**
 * Downgrades any `aligned` axis missing the `missingSide` handle to `free` so converting
 * a non-Bezier side to Bezier later cannot synthesize an unwanted opposite handle.
 */
export function sanitizeAlignedMissingSide(
  tangents: ChannelTangents | undefined,
  missingSide: "in" | "out"
): ChannelTangents | undefined {
  if (!tangents) return undefined;
  const cloned = cloneChannelTangents(tangents)!;
  const axisModes: [TangentMode, TangentMode, TangentMode] = [
    cloned.axisModes?.[0] ?? cloned.mode,
    cloned.axisModes?.[1] ?? cloned.mode,
    cloned.axisModes?.[2] ?? cloned.mode,
  ];
  const inArr: BezierHandleTuple = cloned.in
    ? [cloned.in[0], cloned.in[1], cloned.in[2]]
    : [null, null, null];
  const outArr: BezierHandleTuple = cloned.out
    ? [cloned.out[0], cloned.out[1], cloned.out[2]]
    : [null, null, null];

  let changed = false;
  for (const ax of [0, 1, 2] as const) {
    if (axisModes[ax] !== "aligned") continue;
    const missing = missingSide === "in" ? !inArr[ax] : !outArr[ax];
    const hasOpposite = missingSide === "in" ? Boolean(outArr[ax]) : Boolean(inArr[ax]);
    if (missing && hasOpposite) {
      axisModes[ax] = "free";
      changed = true;
    }
  }
  if (!changed) return cloned;
  return compactChannelTangents(
    cloned.mode === "aligned" ? "auto_clamped" : cloned.mode,
    axisModes,
    inArr,
    outArr
  );
}

/**
 * Prunes dormant Bezier tangents on any keyframe whose incoming or outgoing Bezier segment
 * ceased to use Bezier interpolation between `prevTrack` and `nextTrack`.
 */
export function pruneLostBezierSegmentTangents(
  prevTrack: Keyframe[] | undefined,
  nextTrack: Keyframe[],
  prevLoop: boolean,
  prevDuration: number,
  nextLoop: boolean,
  nextDuration: number,
  forceCheckFrames?: Set<number>
): Keyframe[] {
  const prevSorted = sortKeyframes(prevTrack ?? []);
  const nextSorted = sortKeyframes(nextTrack);
  if (nextSorted.length === 0) return nextSorted;
  if (
    prevSorted.length < 2 &&
    nextSorted.length < 2 &&
    (!forceCheckFrames || forceCheckFrames.size === 0)
  ) {
    return nextSorted;
  }

  const prevVisByFrame = new Map<number, { showIn: boolean; showOut: boolean }>();
  for (let i = 0; i < prevSorted.length; i++) {
    const v = getTrackBezierHandleVisibility(prevSorted, i, prevLoop, prevDuration);
    prevVisByFrame.set(Math.round(prevSorted[i].frame), { showIn: v.showIn, showOut: v.showOut });
  }

  return nextSorted.map((kf, i) => {
    if (!kf.rotTangents && !kf.posTangents) return kf;
    const f = Math.round(kf.frame);
    const prevV = prevVisByFrame.get(f);
    const nextV = getTrackBezierHandleVisibility(nextSorted, i, nextLoop, nextDuration);
    const lostIn = Boolean(prevV?.showIn && !nextV.showIn);
    const lostOut = Boolean(prevV?.showOut && !nextV.showOut);
    const gainedIn = Boolean(prevV && !prevV.showIn && nextV.showIn);
    const gainedOut = Boolean(prevV && !prevV.showOut && nextV.showOut);
    const forced = Boolean(forceCheckFrames?.has(f));
    if (!lostIn && !lostOut && !gainedIn && !gainedOut && !forced) return kf;

    const reconcileChannel = (tan: ChannelTangents | undefined): ChannelTangents | undefined => {
      if (!tan) return undefined;
      let cur: ChannelTangents | undefined = tan;
      if (lostIn || lostOut || forced) {
        cur = retainChannelTangentsForKeyframe(cur, {
          keepIn: nextV.showIn,
          keepOut: nextV.showOut,
        });
      }
      if (gainedIn || (forced && nextV.showIn)) cur = sanitizeAlignedMissingSide(cur, "in");
      if (gainedOut || (forced && nextV.showOut)) cur = sanitizeAlignedMissingSide(cur, "out");
      return cur;
    };

    const nextRotTangents = reconcileChannel(kf.rotTangents);
    const nextPosTangents = reconcileChannel(kf.posTangents);
    const copy = cloneKeyframe(kf);
    if (nextRotTangents) copy.rotTangents = nextRotTangents;
    else delete copy.rotTangents;
    if (nextPosTangents) copy.posTangents = nextPosTangents;
    else delete copy.posTangents;
    return copy;
  });
}

/**
 * Reconciles tangent handle visibility across moved/collided/reordered keyframe entries
 * from `(prevLoop, prevDurationFrames)` into `(nextLoop, nextDurationFrames)`.
 */
export function reconcileMovedEntriesTangents(
  origSorted: Keyframe[],
  sortedEntries: Array<{ origIdx: number; kf: Keyframe }>,
  prevLoop: boolean,
  prevDurationFrames: number,
  nextLoop = prevLoop,
  nextDurationFrames = prevDurationFrames
): Keyframe[] {
  const nextSorted = sortedEntries.map((e) => e.kf);
  if (origSorted.length < 2 && nextSorted.length < 2) return nextSorted;

  const prevVisByOrigIdx = origSorted.map((_, i) =>
    getTrackBezierHandleVisibility(origSorted, i, prevLoop, prevDurationFrames)
  );

  return sortedEntries.map((entry, i) => {
    const kf = entry.kf;
    if (!kf.rotTangents && !kf.posTangents) return kf;
    const prevV = entry.origIdx >= 0 ? prevVisByOrigIdx[entry.origIdx] : undefined;
    const nextV = getTrackBezierHandleVisibility(nextSorted, i, nextLoop, nextDurationFrames);
    const lostIn = Boolean(prevV ? prevV.showIn && !nextV.showIn : !nextV.showIn);
    const lostOut = Boolean(prevV ? prevV.showOut && !nextV.showOut : !nextV.showOut);
    const gainedIn = Boolean(prevV && !prevV.showIn && nextV.showIn);
    const gainedOut = Boolean(prevV && !prevV.showOut && nextV.showOut);
    if (!lostIn && !lostOut && !gainedIn && !gainedOut) return kf;

    const reconcileChannel = (tan: ChannelTangents | undefined): ChannelTangents | undefined => {
      if (!tan) return undefined;
      let cur: ChannelTangents | undefined = tan;
      if (lostIn || lostOut) {
        cur = retainChannelTangentsForKeyframe(cur, {
          keepIn: nextV.showIn,
          keepOut: nextV.showOut,
        });
      }
      if (gainedIn) cur = sanitizeAlignedMissingSide(cur, "in");
      if (gainedOut) cur = sanitizeAlignedMissingSide(cur, "out");
      return cur;
    };

    const nextRotTangents = reconcileChannel(kf.rotTangents);
    const nextPosTangents = reconcileChannel(kf.posTangents);
    const copy = cloneKeyframe(kf);
    if (nextRotTangents) copy.rotTangents = nextRotTangents;
    else delete copy.rotTangents;
    if (nextPosTangents) copy.posTangents = nextPosTangents;
    else delete copy.posTangents;
    return copy;
  });
}

/**
 * Reconciles tangent ownership across every track when clip-wide `loop` or `durationFrames`
 * changes non-proportionally, preserving unaffected interior Bezier curves.
 */
export function reconcileClipTopologyChange(
  curr: RigClip,
  nextLoop: boolean,
  nextDurationFrames: number
): RigClip {
  const cleanDur = Math.max(1, Math.round(nextDurationFrames));
  const cleanLoop = Boolean(nextLoop);
  if (cleanLoop === curr.loop && cleanDur === curr.durationFrames) return curr;

  const nextTracks: Partial<Record<JointName, Keyframe[]>> = { ...curr.tracks };
  for (const joint of R6_HIERARCHY_ORDER) {
    const origTrack = curr.tracks[joint];
    if (!origTrack || origTrack.length === 0) continue;
    nextTracks[joint] = pruneLostBezierSegmentTangents(
      origTrack,
      origTrack.map((k) => cloneKeyframe(k)),
      curr.loop,
      curr.durationFrames,
      cleanLoop,
      cleanDur
    );
  }
  return {
    ...curr,
    loop: cleanLoop,
    durationFrames: cleanDur,
    tracks: nextTracks,
  };
}

/** Non-proportionally resizes `curr.durationFrames` while reconciling tangent ownership across all tracks. */
export function resizeClipDuration(curr: RigClip, nextDurationFrames: number): RigClip {
  return reconcileClipTopologyChange(curr, curr.loop, nextDurationFrames);
}

/** Toggles `curr.loop` while reconciling loop-wrap & seam tangent ownership across all tracks. */
export function setClipLoop(curr: RigClip, nextLoop: boolean): RigClip {
  return reconcileClipTopologyChange(curr, Boolean(nextLoop), curr.durationFrames);
}

/**
 * Deep-clones a `ChannelTangents` block, negating `dv` on axes where `flipAxes[ax]` is true
 * while keeping `dt` unchanged (mirror across sagittal YZ plane preserves time direction and
 * C1 `aligned` collinearity: `(-dv_out)/dt_out === (-dv_in)/dt_in`).
 */
export function flipChannelTangentsAxes(
  tangents: ChannelTangents | undefined,
  flipAxes: [boolean, boolean, boolean]
): ChannelTangents | undefined {
  if (!tangents) return undefined;
  const mapTuple = (arr?: BezierHandleTuple): BezierHandleTuple | undefined => {
    if (!arr) return undefined;
    const next: BezierHandleTuple = [0, 1, 2].map((ax) => {
      const h = cloneFiniteHandle(arr[ax]);
      if (!h) return null;
      return flipAxes[ax] ? { dt: h.dt, dv: h.dv === 0 ? 0 : -h.dv } : h;
    }) as BezierHandleTuple;
    return next[0] || next[1] || next[2] ? next : undefined;
  };
  const nextIn = mapTuple(tangents.in);
  const nextOut = mapTuple(tangents.out);
  return {
    mode: tangents.mode,
    ...(tangents.axisModes ? { axisModes: [...tangents.axisModes] as AxisTangentModes } : {}),
    ...(nextIn ? { in: nextIn } : {}),
    ...(nextOut ? { out: nextOut } : {}),
  };
}

/**
 * Mirrors a single keyframe across the sagittal YZ plane (`x -> -x`):
 * - `pos`: `[-x, y, z]`, `posTangents`: negate `dv` on X (`[true, false, false]`)
 * - `rotDeg` (intrinsic XYZ): `[x, -y, -z]`, `rotTangents`: negate `dv` on Y & Z (`[false, true, true]`)
 * - `arcDirection`: swap `"left" <-> "right"`
 */
export function mirrorKeyframeLR(kf: Keyframe, frameOverride?: number): Keyframe {
  const rotTangents = flipChannelTangentsAxes(kf.rotTangents, [false, true, true]);
  const posTangents = flipChannelTangentsAxes(kf.posTangents, [true, false, false]);
  const nextArcDir =
    kf.arcDirection === "left"
      ? "right"
      : kf.arcDirection === "right"
        ? "left"
        : kf.arcDirection;
  return {
    frame: frameOverride ?? kf.frame,
    ...(kf.pos ? { pos: [-kf.pos[0], kf.pos[1], kf.pos[2]] as [number, number, number] } : {}),
    rotDeg: [kf.rotDeg[0], -kf.rotDeg[1], -kf.rotDeg[2]],
    easing: kf.easing,
    direction: kf.direction,
    ...(kf.pathMode ? { pathMode: kf.pathMode } : {}),
    ...(nextArcDir ? { arcDirection: nextArcDir } : {}),
    ...(typeof kf.arcAmount === "number" ? { arcAmount: kf.arcAmount } : {}),
    ...(rotTangents ? { rotTangents } : {}),
    ...(posTangents ? { posTangents } : {}),
  };
}
