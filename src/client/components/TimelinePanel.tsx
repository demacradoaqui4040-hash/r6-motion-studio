import {
  Activity,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Diamond,
  Eye,
  EyeOff,
  Layers,
  Lock,
  Maximize2,
  Pause,
  Play,
  Plus,
  Repeat,
  SkipBack,
  SkipForward,
  Trash2,
  Unlock,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  getKeyframeEffectiveAxisMode,
  getTrackBezierHandleVisibility,
  moveTrackKeyframes,
  retimeTrackKeyframes,
} from "../../shared/keyframeOps.js";
import {
  cloneTracksFast,
  resolveSegmentBezierControls,
  sampleTrackAtFrame,
} from "../../shared/kinematics.js";
import { R6_HIERARCHY_ORDER } from "../../shared/rigSchema.js";
import type { BezierHandle2D, JointName, Keyframe, TangentMode } from "../../shared/types.js";
import { formatJointLabel, getStrings } from "../state/i18n.js";
import type { KeyRef, StudioStore } from "../state/useStudioStore.js";

const ROW_HEIGHT = 22;
const RULER_HEIGHT = 38;
const TRANSPORT_HEIGHT = 40;
const LEFT_PAD = 28;
const DEFAULT_CURVE_HEIGHT = 196;
const SPEED_OPTIONS = [0.25, 0.5, 1, 1.5];
const AXIS_COLORS = ["#E05252", "#52C168", "#4B8FD4"] as const;
const AXIS_LABELS = ["X", "Y", "Z"] as const;

interface RulerTagItem {
  id: string;
  frame: number;
  label: string;
  lane: number;
  origIndex: number;
}

/**
 * Greedy interval-packing layout so dense Combat / Roblox marker tags never collide horizontally.
 */
function packRulerLanes(
  markers: Array<{ frame: number; label: string }>,
  pxPerFrame: number
): RulerTagItem[] {
  const combined: Array<Omit<RulerTagItem, "lane">> = markers
    .map((m, idx) => ({
      id: `m-${idx}-${m.frame}`,
      frame: m.frame,
      label: m.label,
      origIndex: idx,
    }))
    .sort((a, b) => a.frame - b.frame);

  const laneRightEdge = [-Infinity, -Infinity, -Infinity];
  return combined.map((item) => {
    const xStart = item.frame * pxPerFrame;
    const estWidth = Math.max(46, item.label.length * 6.0 + 12);
    let assigned = 0;
    for (let l = 0; l < laneRightEdge.length; l++) {
      if (xStart >= laneRightEdge[l] + 4) {
        assigned = l;
        break;
      }
      if (l === laneRightEdge.length - 1) {
        assigned = laneRightEdge.indexOf(Math.min(...laneRightEdge));
      }
    }
    laneRightEdge[assigned] = Math.max(laneRightEdge[assigned], xStart + estWidth);
    return { ...item, lane: assigned };
  });
}

function DurationScrubControl({
  duration,
  label,
  title,
  onCommit,
}: {
  duration: number;
  label: string;
  title: string;
  onCommit: (nextDuration: number, proportional?: boolean) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [previewVal, setPreviewVal] = useState<number | null>(null);
  const activeRef = useRef(false);
  const movedRef = useRef(false);
  const startXRef = useRef(0);
  const startValRef = useRef(duration);
  const latestRef = useRef(duration);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      if (!activeRef.current) return;
      const dx = e.clientX - startXRef.current;
      if (Math.abs(dx) > 2) movedRef.current = true;
      const next = Math.max(6, Math.min(600, Math.round(startValRef.current + dx * 0.35)));
      latestRef.current = next;
      setPreviewVal(next);
    };
    const onUp = (e: PointerEvent) => {
      if (!activeRef.current) return;
      activeRef.current = false;
      document.body.style.cursor = "";
      setPreviewVal(null);
      if (movedRef.current) {
        onCommit(latestRef.current, e.shiftKey);
      } else {
        setDraft(String(startValRef.current));
        setEditing(true);
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [onCommit]);

  const finishEdit = () => {
    setEditing(false);
    const parsed = Number(draft);
    if (Number.isFinite(parsed)) {
      onCommit(Math.max(6, Math.min(600, Math.round(parsed))));
    }
  };

  if (editing) {
    return (
      <div className="flex items-center gap-1">
        <span>{label}</span>
        <input
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={finishEdit}
          onKeyDown={(e) => {
            if (e.key === "Enter") finishEdit();
            if (e.key === "Escape") setEditing(false);
          }}
          className="w-11 h-5 bg-[#111214] border border-[#D93842]/70 rounded px-1.5 text-[10px] font-mono-tabular text-[#F2F3F5] outline-none"
        />
      </div>
    );
  }

  return (
    <button
      type="button"
      title={title}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        activeRef.current = true;
        movedRef.current = false;
        startXRef.current = e.clientX;
        startValRef.current = duration;
        latestRef.current = duration;
        document.body.style.cursor = "ew-resize";
      }}
      className="h-5 px-2 rounded bg-[#111214] hover:bg-[#222328] border border-white/[0.06] flex items-center gap-1 font-mono-tabular text-[10px] text-[#A0A4AE] hover:text-[#F2F3F5] cursor-ew-resize transition-colors"
    >
      <span className="text-[#6E737F]">{label}</span>
      <span className="text-[#F2F3F5]">{previewVal ?? duration}f</span>
    </button>
  );
}

export function TimelinePanel({ store }: { store: StudioStore }) {
  const leftBodyRef = useRef<HTMLDivElement | null>(null);
  const trackScrollRef = useRef<HTMLDivElement | null>(null);
  const rightAreaRef = useRef<HTMLDivElement | null>(null);
  const curveSvgRef = useRef<SVGSVGElement | null>(null);
  const speedWrapRef = useRef<HTMLDivElement | null>(null);

  const [newMarkerLabel, setNewMarkerLabel] = useState("");
  const [addingMarker, setAddingMarker] = useState(false);
  const [speedOpen, setSpeedOpen] = useState(false);
  const [axisMask, setAxisMask] = useState<[boolean, boolean, boolean]>([true, true, true]);
  const [normalizeCurves, setNormalizeCurves] = useState(false);
  const [marquee, setMarquee] = useState<{
    x0: number;
    y0: number;
    x1: number;
    y1: number;
  } | null>(null);

  const t = getStrings(store.locale);

  const dragStateRef = useRef<
    | { kind: "scrub" }
    | {
        kind: "keys";
        startX: number;
        copy: boolean;
        baseTracks: Partial<Record<JointName, Keyframe[]>>;
        targets: KeyRef[];
        duration: number;
        loop: boolean;
      }
    | {
        kind: "retime";
        edge: "left" | "right";
        startX: number;
        minF: number;
        maxF: number;
        baseTracks: Partial<Record<JointName, Keyframe[]>>;
        targets: KeyRef[];
        duration: number;
        loop: boolean;
      }
    | {
        kind: "curveKey";
        kfFrame: number;
        axis: 0 | 1 | 2;
        startY: number;
        startVal: number;
        yScale: number;
      }
    | {
        kind: "bezierHandle";
        kfFrame: number;
        axis: 0 | 1 | 2;
        side: "in" | "out";
        startX: number;
        startY: number;
        startHandle: BezierHandle2D;
        yScale: number;
      }
    | {
        kind: "marquee";
        rect: DOMRect;
        startX: number;
        startY: number;
        additive: boolean;
      }
    | null
  >(null);

  useEffect(() => {
    if (!speedOpen) return;
    const onDown = (e: MouseEvent) => {
      if (speedWrapRef.current && !speedWrapRef.current.contains(e.target as Node)) {
        setSpeedOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSpeedOpen(false);
    };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [speedOpen]);

  const pxPerFrame = store.pxPerFrame;
  const duration = store.clip.durationFrames;
  const totalWidth = Math.max(760, (duration + 6) * pxPerFrame + LEFT_PAD + 34);
  const sec = (store.frame / store.clip.fps).toFixed(2);
  const majorStep = pxPerFrame >= 34 ? 2 : pxPerFrame >= 10 ? 5 : pxPerFrame >= 5 ? 10 : 20;
  const lastMajorFrame = Math.floor(duration / majorStep) * majorStep;
  const showEndTickLabel =
    duration > 0 && duration % majorStep !== 0 && (duration - lastMajorFrame) * pxPerFrame >= 24;
  const guideFrames = useMemo(() => {
    const out: number[] = [0];
    for (let f = majorStep; f < duration; f += majorStep) out.push(f);
    if (duration > 0) out.push(duration);
    return out;
  }, [duration, majorStep]);

  const fitTimelineToClip = useCallback(() => {
    const sc = trackScrollRef.current;
    const usable = Math.max(240, (sc?.clientWidth ?? 800) - LEFT_PAD - 36);
    const nextPx = Math.max(4, Math.min(48, Math.floor(usable / Math.max(1, duration))));
    store.setPxPerFrame(nextPx);
    if (sc) sc.scrollLeft = 0;
  }, [duration, store]);

  useEffect(() => {
    const onFit = () => fitTimelineToClip();
    window.addEventListener("r6studio:fit-timeline", onFit);
    return () => window.removeEventListener("r6studio:fit-timeline", onFit);
  }, [fitTimelineToClip]);

  // Auto-scroll timeline to keep playhead visible (skipped while scrubbing)
  useEffect(() => {
    if (dragStateRef.current?.kind === "scrub") return;
    const sc = trackScrollRef.current;
    if (!sc) return;
    const playheadX = LEFT_PAD + store.frame * pxPerFrame;
    if (playheadX < sc.scrollLeft + 24 || playheadX > sc.scrollLeft + sc.clientWidth - 36) {
      sc.scrollLeft = Math.max(
        0,
        store.playing ? playheadX - sc.clientWidth * 0.25 : playheadX - sc.clientWidth * 0.5
      );
    }
  }, [store.frame, store.playing, pxPerFrame, store.timelineMode]);

  const frameFromClientX = (clientX: number): number => {
    const sc = trackScrollRef.current;
    if (!sc) return 0;
    const rect = sc.getBoundingClientRect();
    const x = clientX - rect.left + sc.scrollLeft - LEFT_PAD;
    return Math.max(0, Math.min(duration, Math.round(x / pxPerFrame)));
  };

  // Global drag handler for Scrub, Keyframe Move/Alt-Copy, Retime, Curve Key, Bezier Tangents & Marquee
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const ds = dragStateRef.current;
      if (!ds) return;

      if (ds.kind === "scrub") {
        store.setFrame(frameFromClientX(e.clientX));
        return;
      }

      if (ds.kind === "keys") {
        const deltaFrames = Math.round((e.clientX - ds.startX) / pxPerFrame);
        const moved = moveTrackKeyframes(ds.baseTracks, ds.targets, deltaFrames, ds.duration, ds.copy, ds.loop);
        store.setSelectedKeys(moved.selected);
        store.applyTrackOverride(
          moved.tracks,
          ds.copy ? `Duplicate ${moved.selected.length} key(s)` : `Move ${moved.selected.length} key(s)`,
          true
        );
        return;
      }

      if (ds.kind === "retime") {
        const pointerF = frameFromClientX(e.clientX);
        const newMin = ds.edge === "left" ? Math.min(ds.maxF - 1, Math.max(0, pointerF)) : ds.minF;
        const newMax =
          ds.edge === "right" ? Math.max(ds.minF + 1, Math.min(ds.duration, pointerF)) : ds.maxF;
        const retimed = retimeTrackKeyframes(
          ds.baseTracks,
          ds.targets,
          ds.minF,
          ds.maxF,
          newMin,
          newMax,
          ds.duration,
          ds.loop
        );
        store.setSelectedKeys(retimed.selected);
        store.applyTrackOverride(retimed.tracks, "Retime Selection", true);
        return;
      }

      if (ds.kind === "curveKey") {
        const dy = e.clientY - ds.startY;
        const rawVal = ds.startVal - dy / ds.yScale;
        const nextVal =
          store.curveChannel === "rot"
            ? Math.round(rawVal * 100) / 100
            : Math.round(rawVal * 1000) / 1000;
        store.updateCurveKeyValue(
          store.selectedJoint,
          ds.kfFrame,
          store.curveChannel,
          ds.axis,
          nextVal,
          `Curve ${store.selectedJoint}`,
          true
        );
        return;
      }

      if (ds.kind === "bezierHandle") {
        const dx = e.clientX - ds.startX;
        const dy = e.clientY - ds.startY;
        const dt = ds.startHandle.dt + dx / pxPerFrame;
        const dv = ds.startHandle.dv - dy / ds.yScale;
        store.setKeyframeTangentHandle(
          store.selectedJoint,
          ds.kfFrame,
          store.curveChannel,
          ds.axis,
          ds.side,
          { dt, dv },
          true
        );
        return;
      }

      if (ds.kind === "marquee") {
        setMarquee({
          x0: ds.startX,
          y0: ds.startY,
          x1: e.clientX - ds.rect.left,
          y1: e.clientY - ds.rect.top,
        });
      }
    };

    const onUp = (e: PointerEvent) => {
      const ds = dragStateRef.current;
      if (!ds) return;
      dragStateRef.current = null;
      if (
        ds.kind === "keys" ||
        ds.kind === "retime" ||
        ds.kind === "curveKey" ||
        ds.kind === "bezierHandle"
      ) {
        store.commitTransaction();
      } else if (ds.kind === "marquee") {
        const x1 = e.clientX - ds.rect.left;
        const y1 = e.clientY - ds.rect.top;
        const minX = Math.min(ds.startX, x1);
        const maxX = Math.max(ds.startX, x1);
        const minY = Math.min(ds.startY, y1);
        const maxY = Math.max(ds.startY, y1);
        setMarquee(null);

        if (maxX - minX > 4 || maxY - minY > 4) {
          const sc = trackScrollRef.current;
          const scrollL = sc?.scrollLeft ?? 0;
          const scrollT = sc?.scrollTop ?? 0;
          const hits: KeyRef[] = [];
          R6_HIERARCHY_ORDER.forEach((joint, rIdx) => {
            const visualRowIdx = rIdx >= 2 ? rIdx + 2 : rIdx + 1;
            const ry =
              visualRowIdx * ROW_HEIGHT + ROW_HEIGHT / 2 + TRANSPORT_HEIGHT + RULER_HEIGHT + 4 - scrollT;
            if (ry < minY || ry > maxY) return;
            for (const k of store.clip.tracks[joint] ?? []) {
              const kx = LEFT_PAD + k.frame * pxPerFrame - scrollL;
              if (kx >= minX && kx <= maxX) {
                hits.push({ joint, frame: k.frame });
              }
            }
          });
          if (ds.additive) {
            const existing = new Set(store.selectedKeys.map((r) => `${r.joint}:${r.frame}`));
            const merged = [...store.selectedKeys];
            for (const h of hits) {
              if (!existing.has(`${h.joint}:${h.frame}`)) merged.push(h);
            }
            store.setSelectedKeys(merged);
          } else {
            store.setSelectedKeys(hits);
          }
        }
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [duration, pxPerFrame, store]);

  const startDragKeyframe = (e: React.PointerEvent, ref: KeyRef) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const keyId = `${ref.joint}:${ref.frame}`;
    const alreadySelected = store.selectedKeys.some((k) => `${k.joint}:${k.frame}` === keyId);
    let targets = store.selectedKeys;

    if (e.shiftKey) {
      targets = alreadySelected
        ? targets.filter((k) => `${k.joint}:${k.frame}` !== keyId)
        : [...targets, ref];
      store.setSelectedKeys(targets);
    } else if (!alreadySelected) {
      targets = [ref];
      store.setSelectedKeys(targets);
    }
    store.setSelectedJoint(ref.joint);
    store.setFrame(ref.frame);

    const copy = e.altKey;
    store.beginTransaction(
      copy
        ? `Duplicate ${targets.length} key(s)`
        : `Move ${targets.length} keyframe${targets.length > 1 ? "s" : ""}`
    );
    dragStateRef.current = {
      kind: "keys",
      startX: e.clientX,
      copy,
      baseTracks: cloneTracksFast(store.clip.tracks),
      targets,
      duration,
      loop: store.clip.loop,
    };
  };

  const startDragMasterPose = (e: React.PointerEvent, targetFrame: number, groupRefs: KeyRef[]) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    if (groupRefs.length === 0) return;
    let targets = groupRefs;
    if (e.shiftKey) {
      const existing = new Set(store.selectedKeys.map((k) => `${k.joint}:${k.frame}`));
      const merged = [...store.selectedKeys];
      for (const r of groupRefs) {
        if (!existing.has(`${r.joint}:${r.frame}`)) merged.push(r);
      }
      targets = merged;
    }
    store.setSelectedKeys(targets);
    store.setFrame(targetFrame);

    const copy = e.altKey;
    store.beginTransaction(
      copy ? `Duplicate Pose @ f${targetFrame}` : `Move Pose @ f${targetFrame}`
    );
    dragStateRef.current = {
      kind: "keys",
      startX: e.clientX,
      copy,
      baseTracks: cloneTracksFast(store.clip.tracks),
      targets,
      duration,
      loop: store.clip.loop,
    };
  };

  const startRetimeDrag = (e: React.PointerEvent, edge: "left" | "right", minF: number, maxF: number) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    store.beginTransaction("Retime Selected Keys");
    dragStateRef.current = {
      kind: "retime",
      edge,
      startX: e.clientX,
      minF,
      maxF,
      baseTracks: cloneTracksFast(store.clip.tracks),
      targets: [...store.selectedKeys],
      duration,
      loop: store.clip.loop,
    };
  };

  const addMarkerHere = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMarkerLabel.trim()) return;
    const prev = store.clip.markers ?? [];
    const next = [...prev, { frame: store.frame, label: newMarkerLabel.trim(), kind: "custom" as const }].sort(
      (a, b) => a.frame - b.frame
    );
    store.setClip({ ...store.clip, markers: next }, `Marker "${newMarkerLabel.trim()}" @ f${store.frame}`);
    setNewMarkerLabel("");
    setAddingMarker(false);
  };

  const removeMarker = (idx: number) => {
    const prev = [...(store.clip.markers ?? [])];
    const removed = prev[idx];
    prev.splice(idx, 1);
    store.setClip({ ...store.clip, markers: prev }, `Remove Marker ${removed?.label ?? ""}`);
  };

  const rulerTicks = useMemo(() => {
    const out: number[] = [];
    for (let f = 0; f <= duration; f++) out.push(f);
    return out;
  }, [duration]);

  const packedTags = useMemo(
    () => packRulerLanes(store.clip.markers ?? [], pxPerFrame),
    [store.clip.markers, pxPerFrame]
  );

  // Master Pose Summary map across all 7 bones + Shoulders track (Torso + clavicle Arm keys)
  const { summaryFrames, summaryPoseMap, shoulderFrames, shoulderPoseMap } = useMemo(() => {
    const map = new Map<number, KeyRef[]>();
    for (const joint of R6_HIERARCHY_ORDER) {
      for (const k of store.clip.tracks[joint] ?? []) {
        const list = map.get(k.frame);
        if (list) list.push({ joint, frame: k.frame });
        else map.set(k.frame, [{ joint, frame: k.frame }]);
      }
    }
    const shMap = new Map<number, KeyRef[]>();
    const shFrameSet = new Set<number>();
    for (const k of store.clip.tracks.Torso ?? []) shFrameSet.add(k.frame);
    for (const arm of ["Left Arm", "Right Arm"] as const) {
      for (const k of store.clip.tracks[arm] ?? []) {
        if (k.pos && k.pos.some((v) => Math.abs(v) > 1e-4)) shFrameSet.add(k.frame);
      }
    }
    for (const f of shFrameSet) {
      const refs: KeyRef[] = [];
      for (const j of ["Torso", "Left Arm", "Right Arm"] as const) {
        if ((store.clip.tracks[j] ?? []).some((k) => k.frame === f)) {
          refs.push({ joint: j, frame: f });
        }
      }
      if (refs.length > 0) shMap.set(f, refs);
    }
    return {
      summaryFrames: [...map.keys()].sort((a, b) => a - b),
      summaryPoseMap: map,
      shoulderFrames: [...shMap.keys()].sort((a, b) => a - b),
      shoulderPoseMap: shMap,
    };
  }, [store.clip.tracks]);

  const selectedTrackKeys = useMemo(
    () => [...(store.clip.tracks[store.selectedJoint] ?? [])].sort((a, b) => a.frame - b.frame),
    [store.clip.tracks, store.selectedJoint]
  );

  const curveData = useMemo(() => {
    const tracks = store.clip.tracks[store.selectedJoint] ?? [];
    const subSteps = 4;
    const totalSamples = duration * subSteps;
    const series: [
      Array<{ f: number; v: number }>,
      Array<{ f: number; v: number }>,
      Array<{ f: number; v: number }>,
    ] = [[], [], []];

    const axisMin = [Infinity, Infinity, Infinity];
    const axisMax = [-Infinity, -Infinity, -Infinity];
    let globalMin = store.curveChannel === "rot" ? -45 : -0.5;
    let globalMax = store.curveChannel === "rot" ? 45 : 0.5;

    for (let s = 0; s <= totalSamples; s++) {
      const f =
        s === totalSamples && store.clip.loop
          ? Math.max(0, duration - 1e-4)
          : s / subSteps;
      const sample = sampleTrackAtFrame(tracks, f, duration, store.clip.loop);
      const vec = store.curveChannel === "rot" ? sample.rotDeg : sample.pos;
      for (let i = 0; i < 3; i++) {
        series[i].push({ f, v: vec[i] });
        if (vec[i] < axisMin[i]) axisMin[i] = vec[i];
        if (vec[i] > axisMax[i]) axisMax[i] = vec[i];
        if (axisMask[i]) {
          if (vec[i] < globalMin) globalMin = vec[i];
          if (vec[i] > globalMax) globalMax = vec[i];
        }
      }
    }

    const padMinMax = (lo: number, hi: number): [number, number] => {
      if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [-10, 10];
      const minSpan = store.curveChannel === "rot" ? 12 : 0.4;
      const span = Math.max(minSpan, hi - lo);
      const mid = (lo + hi) * 0.5;
      return [mid - span * 0.6, mid + span * 0.6];
    };

    const gRange = padMinMax(globalMin, globalMax);
    const axisRanges: Array<[number, number]> = [0, 1, 2].map((i) =>
      normalizeCurves ? padMinMax(axisMin[i], axisMax[i]) : gRange
    );

    const valToY = (axis: 0 | 1 | 2, val: number) => {
      const [lo, hi] = axisRanges[axis];
      const span = Math.max(1e-5, hi - lo);
      return 12 + (1 - (val - lo) / span) * (DEFAULT_CURVE_HEIGHT - 24);
    };

    const yScales: [number, number, number] = [0, 1, 2].map((i) => {
      const [lo, hi] = axisRanges[i];
      return (DEFAULT_CURVE_HEIGHT - 24) / Math.max(1e-5, hi - lo);
    }) as [number, number, number];

    const refIdx = axisMask.findIndex(Boolean);
    const refRange = axisRanges[refIdx >= 0 ? refIdx : 0];

    return { series, axisRanges, valToY, yScales, refRange };
  }, [store.clip.tracks, store.clip.loop, store.selectedJoint, duration, store.curveChannel, axisMask, normalizeCurves]);

  const activeAxes = useMemo(
    () => ([0, 1, 2] as const).filter((ax) => axisMask[ax]),
    [axisMask]
  );
  const activeTangentMode: TangentMode = getKeyframeEffectiveAxisMode(
    store.currentKeyframe ?? undefined,
    store.curveChannel,
    activeAxes[0] ?? 0
  );
  const currentKeyHasBezier = useMemo(() => {
    const idx = selectedTrackKeys.findIndex((k) => k.frame === store.frame);
    if (idx < 0) return false;
    const vis = getTrackBezierHandleVisibility(selectedTrackKeys, idx, store.clip.loop, duration);
    return vis.showIn || vis.showOut;
  }, [selectedTrackKeys, store.frame, store.clip.loop, duration]);

  const selectedFrames = store.selectedKeys.map((k) => k.frame);
  const hasRetimeSpan = store.selectedKeys.length >= 2 && new Set(selectedFrames).size >= 2;
  const retimeMin = hasRetimeSpan ? Math.min(...selectedFrames) : 0;
  const retimeMax = hasRetimeSpan ? Math.max(...selectedFrames) : 0;

  return (
    <section
      aria-label={t.dopeLabel}
      className={`${
        store.timelineMode === "dope" ? "h-[286px]" : "h-[276px]"
      } shrink-0 bg-[#18191C] border-t border-white/[0.08] flex select-none`}
    >
      {/* Left Hierarchy / Graph Controls Column */}
      <div className="w-[232px] shrink-0 border-r border-white/[0.08] flex flex-col">
        <div className="h-10 px-3 border-b border-white/[0.08] flex items-center shrink-0">
          <div className="w-full grid grid-cols-2 items-center bg-[#111214] rounded-[8px] p-[2px] text-[10px]">
            <button
              type="button"
              onClick={() => store.setTimelineMode("dope")}
              className={`pro-snap h-6 rounded-[6px] font-medium ${
                store.timelineMode === "dope"
                  ? "bg-[#2D2F36] text-[#F2F3F5]"
                  : "text-[#6E737F] hover:text-[#A0A4AE]"
              }`}
            >
              {t.dopeLabel}
            </button>
            <button
              type="button"
              onClick={() => store.setTimelineMode("curve")}
              className={`pro-snap h-6 rounded-[6px] flex items-center justify-center gap-1 font-medium ${
                store.timelineMode === "curve"
                  ? "bg-[#2D2F36] text-[#FF8F96]"
                  : "text-[#6E737F] hover:text-[#A0A4AE]"
              }`}
            >
              <Activity className="w-2.5 h-2.5" />
              <span>{t.curveLabel}</span>
            </button>
          </div>
        </div>

        {/* Band 2: Synchronized Ruler-Height Strip (Duration, Selection & Zoom) */}
        <div
          style={{ height: RULER_HEIGHT }}
          className="px-2.5 border-b border-white/[0.08] bg-[#141518] flex items-center justify-between gap-1 text-[10px] font-mono-tabular text-[#6E737F] shrink-0"
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <DurationScrubControl
              duration={duration}
              label={t.durLabel}
              title={`${t.durTitle} · ${t.shiftDurHint}`}
              onCommit={(v, proportional) => {
                if (proportional) store.retimeClipDuration(v);
                else store.resizeClipDuration(v);
              }}
            />
            {store.selectedKeys.length > 0 && (
              <span className="text-[#FF8F96] text-[9px] truncate">
                {store.selectedKeys.length} {t.selectedShort}
              </span>
            )}
          </div>
          <div className="flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={fitTimelineToClip}
              title={t.fitTimelineTitle}
              className="pro-snap h-5 px-1.5 rounded-[5px] hover:bg-white/[0.08] text-[#A0A4AE] hover:text-[#F2F3F5] flex items-center gap-1 text-[9px] font-sans font-medium"
            >
              <Maximize2 className="w-2.5 h-2.5" />
              <span>{t.fitLabel}</span>
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => store.setPxPerFrame((z) => z - 3)}
              title={t.zoomOut}
              className="w-5 h-5 rounded hover:bg-white/[0.08] flex items-center justify-center text-[#A0A4AE]"
            >
              <ZoomOut className="w-3 h-3" />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => store.setPxPerFrame((z) => z + 3)}
              title={t.zoomIn}
              className="w-5 h-5 rounded hover:bg-white/[0.08] flex items-center justify-center text-[#A0A4AE]"
            >
              <ZoomIn className="w-3 h-3" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div
          ref={leftBodyRef}
          onScroll={(e) => {
            if (store.timelineMode === "dope" && trackScrollRef.current) {
              const st = e.currentTarget.scrollTop;
              if (Math.abs(trackScrollRef.current.scrollTop - st) > 1) {
                trackScrollRef.current.scrollTop = st;
              }
            }
          }}
          className="flex-1 overflow-y-auto py-1"
        >
          {store.timelineMode === "dope" ? (
            <>
              {/* Master Pose Summary Row */}
              <div
                onClick={() => {
                  const refs = summaryPoseMap.get(store.frame) ?? [];
                  if (refs.length > 0) store.setSelectedKeys(refs);
                }}
                style={{ height: ROW_HEIGHT }}
                title={t.fullRigTitle}
                className="box-border border-b border-white/[0.08] bg-[#202227] hover:bg-[#272A31] px-2.5 flex items-center justify-between cursor-pointer text-[#F2F3F5]"
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <Layers className="w-3 h-3 text-[#D93842] shrink-0" />
                  <span className="text-[11px] font-semibold truncate">{t.fullRigLabel}</span>
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    store.keyCurrentPose(true);
                  }}
                  title={t.keyFullRigTitle}
                  className="p-0.5 hover:scale-125 transition-transform"
                >
                  <Diamond
                    className={`w-2.5 h-2.5 ${
                      summaryPoseMap.has(store.frame)
                        ? "fill-[#F2F3F5] text-[#F2F3F5]"
                        : "text-[#6E737F] hover:text-[#F2F3F5]"
                    }`}
                  />
                </button>
              </div>

              {/* 7 R6 Bone Rows (+ Shoulders sub-track directly beneath Torso) */}
              {store.hierarchy.map((joint, rIdx) => {
                const selected =
                  store.selectedJoint === joint && (joint !== "Torso" || store.torsoControlPart === "torso");
                const shouldersSelected =
                  store.selectedJoint === "Torso" && store.torsoControlPart === "shoulders";
                const keys = store.clip.tracks[joint] ?? [];
                const hasKeyAtCurrent = keys.some((k) => k.frame === store.frame);
                const isLocked = Boolean(store.lockedJoints[joint]);
                const isHidden = Boolean(store.hiddenJoints[joint]);
                const canHide = joint !== "HumanoidRootPart";
                const boneLabel = formatJointLabel(joint, store.locale);

                return (
                  <div key={joint}>
                    <div
                      onClick={() => {
                        if (joint === "Torso") store.setTorsoControlPart("torso");
                        store.setSelectedJoint(joint);
                      }}
                      style={{ height: ROW_HEIGHT }}
                      className={`group box-border border-b border-white/[0.04] px-2.5 flex items-center justify-between cursor-pointer transition-colors ${
                        selected
                          ? "bg-[#222328] text-[#F2F3F5]"
                          : rIdx % 2 === 1
                            ? "bg-[#18191C]/35 text-[#A0A4AE] hover:bg-white/[0.04] hover:text-[#F2F3F5]"
                            : "text-[#A0A4AE] hover:bg-white/[0.04] hover:text-[#F2F3F5]"
                      }`}
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                            selected ? "bg-[#D93842]" : "bg-transparent"
                          }`}
                          aria-hidden="true"
                        />
                        <span
                          className={`text-[11px] font-medium truncate ${isHidden ? "opacity-45 line-through" : ""}`}
                        >
                          {boneLabel}
                        </span>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        {canHide && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              store.toggleJointHidden(joint);
                            }}
                            title={isHidden ? `${t.showBone} ${boneLabel}` : `${t.hideBone} ${boneLabel}`}
                            aria-label={isHidden ? `${t.showBone} ${boneLabel}` : `${t.hideBone} ${boneLabel}`}
                            className={`p-0.5 rounded hover:bg-white/[0.08] transition-opacity ${
                              isHidden
                                ? "opacity-100 text-[#A0A4AE]"
                                : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 text-[#6E737F] hover:text-[#F2F3F5]"
                            }`}
                          >
                            {isHidden ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            store.toggleJointLock(joint);
                          }}
                          title={isLocked ? `${t.unlockBone} ${boneLabel}` : `${t.lockBone} ${boneLabel}`}
                          aria-label={isLocked ? `${t.unlockBone} ${boneLabel}` : `${t.lockBone} ${boneLabel}`}
                          className={`p-0.5 rounded hover:bg-white/[0.08] transition-opacity ${
                            isLocked
                              ? "opacity-100 text-[#FF8F96]"
                              : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 text-[#6E737F] hover:text-[#F2F3F5]"
                          }`}
                        >
                          {isLocked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (joint === "Torso") store.setTorsoControlPart("torso");
                            store.setSelectedJoint(joint);
                            if (hasKeyAtCurrent) store.deleteKeyframeAt(joint, store.frame);
                            else store.keyCurrentPose(false, store.frame, joint);
                          }}
                          title={hasKeyAtCurrent ? t.deleteKeyHere : t.insertKeyHere}
                          className="p-0.5 hover:scale-125 transition-transform"
                        >
                          <Diamond
                            className={`w-2.5 h-2.5 ${
                              hasKeyAtCurrent
                                ? "fill-[#E0B454] text-[#E0B454]"
                                : "text-[#6E737F] hover:text-[#F2F3F5]"
                            }`}
                          />
                        </button>
                      </div>
                    </div>

                    {joint === "Torso" && (
                      <div
                        onClick={() => store.setTorsoControlPart("shoulders")}
                        style={{ height: ROW_HEIGHT }}
                        title={t.shouldersTrackTitle}
                        className={`group box-border border-b border-white/[0.06] pl-4 pr-2.5 flex items-center justify-between cursor-pointer transition-colors ${
                          shouldersSelected
                            ? "bg-[#222328] text-[#7AE7FF]"
                            : "bg-[#14171D]/60 text-[#86A7B8] hover:bg-white/[0.04] hover:text-[#7AE7FF]"
                        }`}
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                              shouldersSelected ? "bg-[#38D9FF]" : "bg-[#38D9FF]/35"
                            }`}
                            aria-hidden="true"
                          />
                          <span className="text-[10.5px] font-medium truncate">{t.shouldersTrackLabel}</span>
                        </div>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            store.setTorsoControlPart("shoulders");
                            store.keyShouldersAtCurrentFrame();
                          }}
                          title={t.keyShouldersTitle}
                          className="p-0.5 hover:scale-125 transition-transform"
                        >
                          <Diamond
                            className={`w-2.5 h-2.5 ${
                              shoulderPoseMap.has(store.frame)
                                ? "fill-[#38D9FF] text-[#38D9FF]"
                                : "text-[#6E737F] hover:text-[#38D9FF]"
                            }`}
                          />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </>
          ) : (
            <div className="px-3 py-2 space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="text-[11px] font-semibold text-[#F2F3F5] truncate">
                  {formatJointLabel(store.selectedJoint, store.locale)}
                </div>
                <span className="text-[10px] font-mono-tabular text-[#6E737F]">
                  {store.clip.fps} FPS
                </span>
              </div>

              <div className="grid grid-cols-2 gap-1 bg-[#111214] border border-white/[0.06] p-0.5 rounded-lg">
                {(["rot", "pos"] as const).map((ch) => (
                  <button
                    key={ch}
                    type="button"
                    onClick={() => store.setCurveChannel(ch)}
                    className={`h-6 rounded-md text-[10px] font-medium ${
                      store.curveChannel === ch
                        ? "bg-[#2D2F36] text-[#F2F3F5]"
                        : "text-[#6E737F] hover:text-[#A0A4AE]"
                    }`}
                  >
                    {ch === "rot" ? t.rotDegLabel : t.offsetLabel}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-3 gap-1">
                {AXIS_LABELS.map((ax, idx) => (
                  <button
                    key={ax}
                    type="button"
                    onClick={() =>
                      setAxisMask((prev) => {
                        const next = [...prev] as [boolean, boolean, boolean];
                        next[idx] = !next[idx];
                        return next;
                      })
                    }
                    className={`h-6 rounded-md text-[10px] font-mono-tabular font-bold border transition-colors ${
                      axisMask[idx] ? "bg-[#222328] border-white/[0.14]" : "opacity-35 border-transparent"
                    }`}
                    style={{ color: AXIS_COLORS[idx] }}
                  >
                    {ax}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => setNormalizeCurves((v) => !v)}
                title={t.normalizeTitle}
                className={`w-full h-6 rounded-md text-[10px] font-medium border ${
                  normalizeCurves
                    ? "bg-[#2D2F36] border-white/[0.16] text-[#F2F3F5]"
                    : "bg-[#111214] border-white/[0.06] text-[#A0A4AE]"
                }`}
              >
                {normalizeCurves ? t.normalizedOn : t.normalizeAxes}
              </button>

              <div className="grid grid-cols-4 gap-0.5 bg-[#111214] border border-white/[0.06] p-0.5 rounded-md">
                {(
                  [
                    ["auto_clamped", "Auto"],
                    ["aligned", "Algn"],
                    ["vector", "Vec"],
                    ["free", "Free"],
                  ] as Array<[TangentMode, string]>
                ).map(([m, lbl]) => (
                  <button
                    key={m}
                    type="button"
                    disabled={!store.currentKeyframe || !currentKeyHasBezier}
                    onClick={() =>
                      store.setKeyframeTangentMode(
                        store.selectedJoint,
                        store.frame,
                        store.curveChannel,
                        m,
                        activeAxes.length > 0 ? activeAxes : undefined
                      )
                    }
                    className={`h-5 rounded text-[9px] font-medium disabled:opacity-35 ${
                      store.currentKeyframe && currentKeyHasBezier && activeTangentMode === m
                        ? "bg-[#2D2F36] text-[#FF8F96]"
                        : "text-[#A0A4AE] hover:text-[#F2F3F5]"
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Right Timeline Canvas */}
      <div ref={rightAreaRef} className="flex-1 flex flex-col min-w-0 bg-[#111214] relative">
        {/* Integrated Transport, Auto-Key, Custom Speed Popover & Marker Strip */}
        <div className="h-10 px-3 border-b border-white/[0.08] bg-[#18191C] flex items-center justify-between gap-3 text-[11px] shrink-0">
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.currentTarget.blur();
                store.setPlaying(false);
                store.setFrame(0);
              }}
              title={t.firstFrame}
              aria-label={t.firstFrame}
              className="pro-snap w-7 h-7 rounded-full flex items-center justify-center text-[#A0A4AE] hover:bg-[#222328] hover:text-[#F2F3F5]"
            >
              <SkipBack className="w-3.5 h-3.5" strokeWidth={1.8} />
            </button>

            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.currentTarget.blur();
                store.setPlaying(false);
                store.setFrame((f) => f - 1);
              }}
              title={t.prevFrame}
              aria-label={t.prevFrame}
              className="pro-snap w-7 h-7 rounded-full flex items-center justify-center text-[#A0A4AE] hover:bg-[#222328] hover:text-[#F2F3F5]"
            >
              <ChevronLeft className="w-4 h-4" strokeWidth={1.8} />
            </button>

            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.currentTarget.blur();
                store.togglePlayback();
              }}
              title={store.playing ? t.pauseAnim : t.playAnim}
              aria-label={store.playing ? t.pauseAnim : t.playAnim}
              className={`pro-snap w-7 h-7 rounded-full flex items-center justify-center ${
                store.playing
                  ? "pro-btn-crimson text-white"
                  : "bg-[#2D2F36] hover:bg-[#D93842] text-[#F2F3F5] hover:text-white"
              }`}
            >
              {store.playing ? (
                <Pause className="w-3.5 h-3.5" strokeWidth={2} />
              ) : (
                <Play className="w-3.5 h-3.5 ml-0.5" strokeWidth={2} />
              )}
            </button>

            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.currentTarget.blur();
                store.setPlaying(false);
                store.setFrame((f) => f + 1);
              }}
              title={t.nextFrame}
              aria-label={t.nextFrame}
              className="pro-snap w-7 h-7 rounded-full flex items-center justify-center text-[#A0A4AE] hover:bg-[#222328] hover:text-[#F2F3F5]"
            >
              <ChevronRight className="w-4 h-4" strokeWidth={1.8} />
            </button>

            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.currentTarget.blur();
                store.setPlaying(false);
                store.setFrame(duration);
              }}
              title={t.lastFrame}
              aria-label={t.lastFrame}
              className="pro-snap w-7 h-7 rounded-full flex items-center justify-center text-[#A0A4AE] hover:bg-[#222328] hover:text-[#F2F3F5]"
            >
              <SkipForward className="w-3.5 h-3.5" strokeWidth={1.8} />
            </button>

            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.currentTarget.blur();
                store.toggleClipLoop();
              }}
              title={t.loopLabel}
              aria-label={t.loopLabel}
              aria-pressed={store.clip.loop}
              className={`pro-snap h-6 px-2.5 rounded-full flex items-center gap-1.5 text-[10.5px] font-medium ${
                store.clip.loop
                  ? "bg-[#38D9FF]/16 text-[#7AE7FF] border border-[#38D9FF]/40"
                  : "bg-[#222328]/70 text-[#6E737F] hover:bg-[#222328] hover:text-[#A0A4AE]"
              }`}
            >
              <Repeat className="w-3 h-3" strokeWidth={2} />
              <span>{t.loopShortLabel}</span>
            </button>

            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.currentTarget.blur();
                store.setAutoKey((v) => !v);
              }}
              title={store.autoKey ? t.autoKeyOnTitle : t.autoKeyOffTitle}
              aria-label="Auto-Key"
              className={`pro-snap h-6 px-2 rounded-full flex items-center gap-1.5 text-[10px] font-medium ml-0.5 ${
                store.autoKey
                  ? "bg-[#222328] hover:bg-[#2D2F36] text-[#F2F3F5]"
                  : "text-[#6E737F] hover:bg-[#222328] hover:text-[#A0A4AE]"
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  store.autoKey ? "bg-[#D93842]" : "bg-[#6E737F]"
                }`}
              />
              <span>{t.autoKeyShort}</span>
            </button>

            <span className="h-4 w-px bg-white/[0.08] mx-1.5" aria-hidden="true" />

            <div className="flex items-center gap-1.5 font-mono-tabular text-[11px]">
              <span className="text-[#F2F3F5]">
                f{String(store.frame).padStart(2, "0")} / {duration}
              </span>
              <span className="text-[#6E737F]" aria-hidden="true">
                ·
              </span>
              <span className="text-[#A0A4AE]">{sec}s</span>

              {/* Custom Speed Popover Pill (replaces native browser select) */}
              <div className="relative ml-1" ref={speedWrapRef}>
                <button
                  type="button"
                  aria-haspopup="menu"
                  aria-expanded={speedOpen}
                  title={t.speedTitle}
                  onClick={() => setSpeedOpen((v) => !v)}
                  className="pro-snap h-6 px-2.5 rounded-full bg-[#222328] hover:bg-[#2D2F36] border border-white/[0.07] text-[#F2F3F5] text-[10px] font-mono-tabular flex items-center gap-1"
                >
                  <span>{store.playbackSpeed}x</span>
                  <ChevronDown className="w-2.5 h-2.5 text-[#A0A4AE]" />
                </button>
                {speedOpen && (
                  <div
                    role="menu"
                    className="studio-panel-in absolute left-0 bottom-7 w-20 py-1 rounded-lg bg-[#18191C] border border-white/[0.12] shadow-2xl z-40"
                  >
                    {SPEED_OPTIONS.map((sp) => (
                      <button
                        key={sp}
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          store.setPlaybackSpeed(sp);
                          setSpeedOpen(false);
                        }}
                        className={`w-full px-2.5 py-1 text-left font-mono-tabular text-[10px] hover:bg-white/[0.06] ${
                          store.playbackSpeed === sp ? "text-[#FF8F96] font-semibold" : "text-[#F2F3F5]"
                        }`}
                      >
                        {sp}x
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {store.selectedKeys.length > 0 && (
              <button
                type="button"
                onClick={store.deleteSelectedKeys}
                className="pro-snap flex items-center gap-1 px-2.5 h-6 rounded-full bg-[#D93842]/18 text-[#FF8F96] hover:bg-[#D93842]/28 text-[10px] font-medium"
              >
                <Trash2 className="w-3 h-3" />
                <span>
                  {t.deleteSelected} ({store.selectedKeys.length})
                </span>
              </button>
            )}

            {addingMarker ? (
              <form onSubmit={addMarkerHere} className="flex items-center gap-1">
                <input
                  autoFocus
                  value={newMarkerLabel}
                  onChange={(e) => setNewMarkerLabel(e.target.value)}
                  onBlur={() => !newMarkerLabel && setAddingMarker(false)}
                  placeholder={t.markerPlaceholder}
                  className="h-6 w-36 bg-[#111214] border border-[#D93842]/60 rounded-full px-2.5 text-[10px] text-[#F2F3F5] outline-none"
                />
                <button type="submit" className="pro-btn-crimson px-2.5 h-6 rounded-full text-white text-[10px] font-medium">
                  {t.addBtn}
                </button>
              </form>
            ) : (
              <button
                type="button"
                onClick={() => setAddingMarker(true)}
                className="pro-snap h-6 px-2.5 rounded-full bg-[#222328] hover:bg-[#2D2F36] border border-white/[0.06] flex items-center gap-1 text-[10px] font-medium text-[#A0A4AE] hover:text-[#F2F3F5] whitespace-nowrap"
              >
                <Plus className="w-3 h-3" />
                <span>{t.markerBtn}</span>
              </button>
            )}
          </div>
        </div>

        {/* Scrollable Ruler + Dope Sheet / Bezier Curve SVG */}
        <div
          ref={trackScrollRef}
          onScroll={(e) => {
            if (store.timelineMode === "dope" && leftBodyRef.current) {
              const st = e.currentTarget.scrollTop;
              if (Math.abs(leftBodyRef.current.scrollTop - st) > 1) {
                leftBodyRef.current.scrollTop = st;
              }
            }
          }}
          className="flex-1 overflow-x-auto overflow-y-auto relative"
          onWheel={(e) => {
            if (e.ctrlKey || e.metaKey) {
              e.preventDefault();
              store.setPxPerFrame((z) => z + (e.deltaY < 0 ? 2 : -2));
            }
          }}
        >
          <div style={{ width: totalWidth }} className="relative min-h-full">
            {/* Marker & Frame Ruler: markers at top (y=2..12), centered frame numbers (y=15..25), ticks below */}
            <div
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                store.setPlaying(false);
                store.setFrame(frameFromClientX(e.clientX));
                dragStateRef.current = { kind: "scrub" };
              }}
              style={{ height: RULER_HEIGHT }}
              className="border-b border-white/[0.08] bg-[#141518] sticky top-0 z-10 cursor-ew-resize"
            >
              {packedTags.map((tag) => {
                const topPx = 2 + Math.min(tag.lane, 1) * 10;
                const isAtPlayhead = tag.frame === store.frame;
                const rawLeft = LEFT_PAD + tag.frame * pxPerFrame;
                const nearLeftEdge = tag.frame <= 1;
                const posStyle = nearLeftEdge
                  ? { left: Math.max(6, rawLeft - 10), top: topPx }
                  : { left: rawLeft, top: topPx };
                const alignClass = nearLeftEdge ? "" : "-translate-x-1/2";

                return (
                  <div
                    key={tag.id}
                    style={posStyle}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      store.setPlaying(false);
                      store.setFrame(tag.frame);
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      removeMarker(tag.origIndex);
                    }}
                    title={`${tag.label} @ f${tag.frame}`}
                    className={`absolute ${alignClass} h-[10px] px-1.5 rounded-full text-[8px] leading-[9px] font-medium cursor-pointer whitespace-nowrap z-10 inline-flex items-center gap-1 transition-colors ${
                      isAtPlayhead
                        ? "bg-[#2D2F36] text-[#F2F3F5] border border-white/[0.14]"
                        : "bg-[#222328] hover:bg-[#2D2F36] text-[#A0A4AE] hover:text-[#F2F3F5] border border-white/[0.07]"
                    }`}
                  >
                    {isAtPlayhead && <span className="w-1 h-1 rounded-full bg-[#D93842]" />}
                    <span>{tag.label}</span>
                  </div>
                );
              })}

              {hasRetimeSpan && (
                <div
                  style={{
                    left: LEFT_PAD + retimeMin * pxPerFrame,
                    width: Math.max(8, (retimeMax - retimeMin) * pxPerFrame),
                  }}
                  className="absolute bottom-[1px] h-[7px] rounded-sm bg-[#E0B454]/22 border border-[#E0B454]/60 z-20"
                >
                  <div
                    onPointerDown={(e) => startRetimeDrag(e, "left", retimeMin, retimeMax)}
                    title={t.retimeStart}
                    className="absolute -left-1.5 top-[-1px] w-2.5 h-2.5 rounded-sm bg-[#E0B454] cursor-ew-resize"
                  />
                  <div
                    onPointerDown={(e) => startRetimeDrag(e, "right", retimeMin, retimeMax)}
                    title={t.retimeEnd}
                    className="absolute -right-1.5 top-[-1px] w-2.5 h-2.5 rounded-sm bg-[#E0B454] cursor-ew-resize"
                  />
                </div>
              )}

              {rulerTicks.map((f) => {
                const major = f % majorStep === 0;
                const isEnd = f === duration;
                const showLabel = major || (isEnd && showEndTickLabel);
                const isCurrent = f === store.frame;
                return (
                  <div
                    key={f}
                    style={{ left: LEFT_PAD + f * pxPerFrame }}
                    className="absolute bottom-0 -translate-x-1/2 flex flex-col items-center pointer-events-none"
                  >
                    {showLabel && (
                      <span
                        className={`text-[10px] leading-none font-mono-tabular mb-1 ${
                          isCurrent
                            ? "text-[#F2F3F5] font-semibold"
                            : isEnd && !major
                              ? "text-[#A0A4AE]"
                              : "text-[#8B909C]"
                        }`}
                      >
                        {f}
                      </span>
                    )}
                    <div
                      className={`w-px ${
                        major || isEnd ? "h-2 bg-white/[0.24]" : "h-1 bg-white/[0.09]"
                      }`}
                    />
                  </div>
                );
              })}
            </div>

            {store.timelineMode === "dope" ? (
              <div
                className="relative py-1"
                onPointerDown={(e) => {
                  if (e.button !== 0 || e.target !== e.currentTarget) return;
                  const rect = rightAreaRef.current?.getBoundingClientRect();
                  if (!rect) return;
                  const x = e.clientX - rect.left;
                  const y = e.clientY - rect.top;
                  if (!e.shiftKey) store.setSelectedKeys([]);
                  setMarquee({ x0: x, y0: y, x1: x, y1: y });
                  dragStateRef.current = {
                    kind: "marquee",
                    rect,
                    startX: x,
                    startY: y,
                    additive: e.shiftKey,
                  };
                }}
              >
                {/* Inactive tail shading beyond clip duration */}
                <div
                  style={{ left: LEFT_PAD + duration * pxPerFrame }}
                  className="absolute top-0 bottom-0 right-0 bg-black/25 pointer-events-none"
                />
                {/* Centered vertical frame guidelines aligned with major ruler ticks & clip bounds */}
                {guideFrames.map((f) => (
                  <span
                    key={`guide-${f}`}
                    style={{ left: LEFT_PAD + f * pxPerFrame }}
                    className={`absolute top-0 bottom-0 -translate-x-1/2 w-px pointer-events-none ${
                      f === 0 || f === duration ? "bg-white/[0.08]" : "bg-white/[0.04]"
                    }`}
                  />
                ))}
                {/* Row 0: Master Pose Summary Lane */}
                <div
                  style={{ height: ROW_HEIGHT }}
                  onDoubleClick={(e) => {
                    const f = frameFromClientX(e.clientX);
                    store.setFrame(f);
                    store.keyCurrentPose(true, f);
                  }}
                  className="relative box-border border-b border-white/[0.08] bg-[#202227]/65"
                >
                  {summaryFrames.length > 1 && (
                    <span
                      style={{
                        left: LEFT_PAD + summaryFrames[0] * pxPerFrame,
                        width: Math.max(0, (summaryFrames[summaryFrames.length - 1] - summaryFrames[0]) * pxPerFrame),
                      }}
                      className="absolute top-1/2 -translate-y-1/2 h-[3px] rounded-full bg-[#3A3D46] pointer-events-none"
                    />
                  )}
                  {summaryFrames.map((f) => {
                    const groupRefs = summaryPoseMap.get(f) ?? [];
                    const allSel =
                      groupRefs.length > 0 &&
                      groupRefs.every((r) =>
                        store.selectedKeys.some((s) => s.joint === r.joint && s.frame === r.frame)
                      );
                    return (
                      <button
                        key={`sum-${f}`}
                        type="button"
                        onPointerDown={(e) => startDragMasterPose(e, f, groupRefs)}
                        title={`${t.fullRigLabel} @ f${f}`}
                        style={{ left: LEFT_PAD + f * pxPerFrame }}
                        className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 p-1 cursor-ew-resize group z-[2]"
                      >
                        <span
                          style={{
                            backgroundColor: allSel ? "#E0B454" : "#F2F3F5",
                            boxShadow: allSel ? "0 0 0 2px rgba(224,180,84,0.4)" : undefined,
                          }}
                          className="block w-2.5 h-2.5 rotate-45 rounded-[1px] group-hover:scale-125 transition-transform"
                        />
                      </button>
                    );
                  })}
                </div>

                {/* Rows 1..8: Individual R6 Bones + Shoulders Sub-Lane */}
                {store.hierarchy.map((joint, rIdx) => {
                  const keys = [...(store.clip.tracks[joint] ?? [])].sort((a, b) => a.frame - b.frame);
                  const rowSelected =
                    store.selectedJoint === joint && (joint !== "Torso" || store.torsoControlPart === "torso");
                  const shouldersSelected =
                    store.selectedJoint === "Torso" && store.torsoControlPart === "shoulders";
                  return (
                    <div key={joint}>
                      <div
                        style={{ height: ROW_HEIGHT }}
                        onDoubleClick={(e) => {
                          const f = frameFromClientX(e.clientX);
                          if (joint === "Torso") store.setTorsoControlPart("torso");
                          store.setSelectedJoint(joint);
                          store.setFrame(f);
                          store.keyCurrentPose(false, f, joint);
                        }}
                        className={`relative box-border border-b border-white/[0.04] ${
                          rowSelected
                            ? "bg-[#222328]"
                            : rIdx % 2 === 1
                              ? "bg-[#18191C]/35"
                              : ""
                        }`}
                      >
                        {keys.length > 1 &&
                          keys.slice(0, -1).map((k, idx) => {
                            const nextK = keys[idx + 1];
                            const x0 = LEFT_PAD + k.frame * pxPerFrame;
                            const w = Math.max(0, (nextK.frame - k.frame) * pxPerFrame);
                            if (w <= 4) return null;
                            return (
                              <span
                                key={`bar-${k.frame}-${nextK.frame}`}
                                style={{ left: x0, width: w }}
                                className={`absolute top-1/2 -translate-y-1/2 h-[3px] rounded-full pointer-events-none ${
                                  rowSelected ? "bg-[#5E2026]" : "bg-[#2D2F36]"
                                }`}
                              />
                            );
                          })}

                        {keys.map((k) => {
                          const isSel = store.selectedKeys.some(
                            (s) => s.joint === joint && s.frame === k.frame
                          );
                          const hasCustomPath = k.pathMode && k.pathMode !== "auto";
                          const bgColor = isSel
                            ? "#E0B454"
                            : rowSelected
                              ? "#FF8F96"
                              : "#F2F3F5";
                          return (
                            <button
                              key={k.frame}
                              type="button"
                              onPointerDown={(e) => startDragKeyframe(e, { joint, frame: k.frame })}
                              onContextMenu={(e) => {
                                e.preventDefault();
                                store.deleteKeyframeAt(joint, k.frame);
                              }}
                              title={`${formatJointLabel(joint, store.locale)} @ f${k.frame} · ${k.easing} ${k.direction}`}
                              style={{ left: LEFT_PAD + k.frame * pxPerFrame }}
                              className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 p-1 cursor-ew-resize group z-[2]"
                            >
                              <span
                                style={{
                                  backgroundColor: bgColor,
                                  boxShadow: isSel
                                    ? "0 0 0 2px rgba(224,180,84,0.38)"
                                    : hasCustomPath
                                      ? "0 0 0 1.5px rgba(217,56,66,0.75)"
                                      : undefined,
                                }}
                                className="block w-2 h-2 rotate-45 rounded-[1px] group-hover:scale-125 transition-transform"
                              />
                            </button>
                          );
                        })}
                      </div>

                      {joint === "Torso" && (
                        <div
                          style={{ height: ROW_HEIGHT }}
                          onDoubleClick={(e) => {
                            const f = frameFromClientX(e.clientX);
                            store.setTorsoControlPart("shoulders");
                            store.setFrame(f);
                            store.keyShouldersAtCurrentFrame(f);
                          }}
                          className={`relative box-border border-b border-white/[0.06] ${
                            shouldersSelected ? "bg-[#222328]" : "bg-[#14171D]/60"
                          }`}
                        >
                          {shoulderFrames.length > 1 && (
                            <span
                              style={{
                                left: LEFT_PAD + shoulderFrames[0] * pxPerFrame,
                                width: Math.max(
                                  0,
                                  (shoulderFrames[shoulderFrames.length - 1] - shoulderFrames[0]) * pxPerFrame
                                ),
                              }}
                              className={`absolute top-1/2 -translate-y-1/2 h-[3px] rounded-full pointer-events-none ${
                                shouldersSelected ? "bg-[#38D9FF]/45" : "bg-[#38D9FF]/22"
                              }`}
                            />
                          )}
                          {shoulderFrames.map((f) => {
                            const groupRefs = shoulderPoseMap.get(f) ?? [];
                            const allSel =
                              groupRefs.length > 0 &&
                              groupRefs.every((r) =>
                                store.selectedKeys.some((s) => s.joint === r.joint && s.frame === r.frame)
                              );
                            return (
                              <button
                                key={`sh-${f}`}
                                type="button"
                                onPointerDown={(e) => {
                                  store.setTorsoControlPart("shoulders");
                                  startDragMasterPose(e, f, groupRefs);
                                }}
                                title={`${t.shouldersTrackLabel} @ f${f}`}
                                style={{ left: LEFT_PAD + f * pxPerFrame }}
                                className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 p-1 cursor-ew-resize group z-[2]"
                              >
                                <span
                                  style={{
                                    backgroundColor: allSel ? "#E0B454" : "#38D9FF",
                                    boxShadow: allSel
                                      ? "0 0 0 2px rgba(224,180,84,0.4)"
                                      : "0 0 0 1px rgba(56,217,255,0.28)",
                                  }}
                                  className="block w-2 h-2 rotate-45 rounded-[1px] group-hover:scale-125 transition-transform"
                                />
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              /* Interactive Bezier & Graph Curve Editor with Y-Axis Numeric Scale */
              <svg
                ref={curveSvgRef}
                width={totalWidth}
                height={DEFAULT_CURVE_HEIGHT}
                className="block bg-[#111214]"
              >
                {guideFrames.map((f) => (
                  <line
                    key={`cguide-${f}`}
                    x1={LEFT_PAD + f * pxPerFrame}
                    x2={LEFT_PAD + f * pxPerFrame}
                    y1={0}
                    y2={DEFAULT_CURVE_HEIGHT}
                    stroke={f === 0 || f === duration ? "rgba(255,255,255,0.09)" : "rgba(255,255,255,0.04)"}
                  />
                ))}
                {[0.15, 0.5, 0.85].map((pct) => {
                  const y = DEFAULT_CURVE_HEIGHT * pct;
                  const [lo, hi] = curveData.refRange;
                  const val = hi - (hi - lo) * ((y - 12) / (DEFAULT_CURVE_HEIGHT - 24));
                  const label =
                    store.curveChannel === "rot"
                      ? `${Math.round(val)}°`
                      : val.toFixed(2);
                  const txt = pct === 0.15 && normalizeCurves ? `${label} (norm)` : label;
                  const bgW = Math.max(24, txt.length * 5.6 + 8);
                  return (
                    <g key={pct}>
                      <line
                        x1={0}
                        x2={totalWidth}
                        y1={y}
                        y2={y}
                        stroke="rgba(255,255,255,0.06)"
                        strokeDasharray="3 3"
                      />
                      <rect
                        x={2}
                        y={y - 13}
                        width={bgW}
                        height={12}
                        rx={3}
                        fill="rgba(17,18,20,0.85)"
                      />
                      <text
                        x={6}
                        y={y - 4}
                        fill="#8B909C"
                        fontSize={9}
                        fontFamily="JetBrains Mono, ui-monospace, monospace"
                      >
                        {txt}
                      </text>
                    </g>
                  );
                })}

                {[0, 1, 2].map((axis) => {
                  if (!axisMask[axis]) return null;
                  const ax = axis as 0 | 1 | 2;
                  const pts = curveData.series[ax]
                    .map((p) => `${(LEFT_PAD + p.f * pxPerFrame).toFixed(1)},${curveData.valToY(ax, p.v).toFixed(1)}`)
                    .join(" ");
                  return (
                    <polyline
                      key={axis}
                      fill="none"
                      stroke={AXIS_COLORS[ax]}
                      strokeWidth={2}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      opacity={0.92}
                      points={pts}
                    />
                  );
                })}

                {selectedTrackKeys.map((k, kIdx) => {
                  const vec = store.curveChannel === "rot" ? k.rotDeg : k.pos ?? [0, 0, 0];
                  const kx = LEFT_PAD + k.frame * pxPerFrame;
                  const vis = getTrackBezierHandleVisibility(
                    selectedTrackKeys,
                    kIdx,
                    store.clip.loop,
                    duration
                  );

                  return [0, 1, 2].map((axis) => {
                    if (!axisMask[axis]) return null;
                    const ax = axis as 0 | 1 | 2;
                    const ky = curveData.valToY(ax, vec[ax]);
                    const inHandle = vis.showIn
                      ? resolveSegmentBezierControls(
                          selectedTrackKeys,
                          vis.prevIdx,
                          kIdx,
                          store.curveChannel,
                          ax,
                          store.clip.loop,
                          duration
                        ).inHandle
                      : null;
                    const outHandle = vis.showOut
                      ? resolveSegmentBezierControls(
                          selectedTrackKeys,
                          kIdx,
                          vis.nextIdx,
                          store.curveChannel,
                          ax,
                          store.clip.loop,
                          duration
                        ).outHandle
                      : null;
                    const inHx = inHandle ? LEFT_PAD + (k.frame + inHandle.dt) * pxPerFrame : kx;
                    const inHy = inHandle ? curveData.valToY(ax, vec[ax] + inHandle.dv) : ky;
                    const outHx = outHandle ? LEFT_PAD + (k.frame + outHandle.dt) * pxPerFrame : kx;
                    const outHy = outHandle ? curveData.valToY(ax, vec[ax] + outHandle.dv) : ky;

                    return (
                      <g key={`${k.frame}-${ax}`}>
                        {vis.showIn && inHandle && (
                          <>
                            <line
                              x1={kx}
                              y1={ky}
                              x2={inHx}
                              y2={inHy}
                              stroke={AXIS_COLORS[ax]}
                              strokeOpacity={0.55}
                              strokeDasharray="2 2"
                            />
                            <circle
                              cx={inHx}
                              cy={inHy}
                              r={4}
                              fill="#18191C"
                              stroke="#52C168"
                              strokeWidth={1.6}
                              className="cursor-grab"
                              onPointerDown={(e) => {
                                if (e.button !== 0) return;
                                e.stopPropagation();
                                store.beginTransaction(`Edit Bezier In Handle ${store.selectedJoint}`);
                                dragStateRef.current = {
                                  kind: "bezierHandle",
                                  kfFrame: k.frame,
                                  axis: ax,
                                  side: "in",
                                  startX: e.clientX,
                                  startY: e.clientY,
                                  startHandle: { ...inHandle },
                                  yScale: curveData.yScales[ax],
                                };
                              }}
                            />
                          </>
                        )}
                        {vis.showOut && outHandle && (
                          <>
                            <line
                              x1={kx}
                              y1={ky}
                              x2={outHx}
                              y2={outHy}
                              stroke={AXIS_COLORS[ax]}
                              strokeOpacity={0.55}
                              strokeDasharray="2 2"
                            />
                            <circle
                              cx={outHx}
                              cy={outHy}
                              r={4}
                              fill="#18191C"
                              stroke="#FF8F96"
                              strokeWidth={1.6}
                              className="cursor-grab"
                              onPointerDown={(e) => {
                                if (e.button !== 0) return;
                                e.stopPropagation();
                                store.beginTransaction(`Edit Bezier Out Handle ${store.selectedJoint}`);
                                dragStateRef.current = {
                                  kind: "bezierHandle",
                                  kfFrame: k.frame,
                                  axis: ax,
                                  side: "out",
                                  startX: e.clientX,
                                  startY: e.clientY,
                                  startHandle: { ...outHandle },
                                  yScale: curveData.yScales[ax],
                                };
                              }}
                            />
                          </>
                        )}

                        <circle
                          cx={kx}
                          cy={ky}
                          r={4.5}
                          fill={k.frame === store.frame ? "#FFFFFF" : AXIS_COLORS[ax]}
                          stroke="#111214"
                          strokeWidth={1.6}
                          className="cursor-ns-resize"
                          onPointerDown={(e) => {
                            if (e.button !== 0) return;
                            e.stopPropagation();
                            store.setFrame(k.frame);
                            store.beginTransaction(`Adjust Curve ${store.selectedJoint} @ f${k.frame}`);
                            dragStateRef.current = {
                              kind: "curveKey",
                              kfFrame: k.frame,
                              axis: ax,
                              startY: e.clientY,
                              startVal: vec[ax],
                              yScale: curveData.yScales[ax],
                            };
                          }}
                        />
                      </g>
                    );
                  });
                })}
              </svg>
            )}

            {/* Precision Crimson Playhead Needle starts inside tick strip below frame numbers */}
            <div
              style={{ left: LEFT_PAD + store.frame * pxPerFrame, top: RULER_HEIGHT - 9 }}
              className="absolute bottom-0 -translate-x-1/2 w-px bg-[#D93842] shadow-[0_0_8px_rgba(217,56,66,0.55)] pointer-events-none z-20"
            >
              <div className="absolute top-0 left-1/2 -translate-x-1/2 w-2.5 h-2.5 bg-[#D93842] rounded-t-[2px] rounded-b-full shadow-md border-t border-white/30" />
            </div>
          </div>
        </div>

        {/* Marquee Selection Box */}
        {marquee && (
          <div
            style={{
              left: Math.min(marquee.x0, marquee.x1),
              top: Math.min(marquee.y0, marquee.y1),
              width: Math.abs(marquee.x1 - marquee.x0),
              height: Math.abs(marquee.y1 - marquee.y0),
            }}
            className="absolute border border-[#D93842] bg-[#D93842]/15 pointer-events-none z-30 rounded-[2px]"
          />
        )}
      </div>
    </section>
  );
}
