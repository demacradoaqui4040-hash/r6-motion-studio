import {
  Activity,
  Anchor,
  ArrowDownToLine,
  ChevronDown,
  ClipboardCopy,
  ClipboardPaste,
  Crosshair,
  FlipHorizontal2,
  KeyRound,
  Link2,
  Lock,
  Pin,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { EASING_DIRECTIONS } from "../../shared/easing.js";
import { hasDetachedLimbSockets, type MirrorScope } from "../../shared/kinematics.js";
import type {
  ArcDirection,
  EasingDirection,
  EasingStyle,
  PathMode,
  TangentMode,
  Vec3,
} from "../../shared/types.js";
import { formatJointLabel, getStrings } from "../state/i18n.js";
import type { StudioStore } from "../state/useStudioStore.js";

function ScrubNumber({
  axis,
  color,
  value,
  step = 1,
  sensitivity = 0.35,
  unit = "°",
  onBeginDrag,
  onPreview,
  onCommitDrag,
  onCancelDrag,
  onCommitValue,
}: {
  axis: string;
  color: string;
  value: number;
  step?: number;
  sensitivity?: number;
  unit?: string;
  onBeginDrag: () => void;
  onPreview: (v: number) => void;
  onCommitDrag: () => void;
  onCancelDrag: () => void;
  onCommitValue: (v: number) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const startX = useRef(0);
  const startVal = useRef(0);
  const moved = useRef(false);
  const active = useRef(false);
  const latest = useRef(value);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      if (!active.current) return;
      const dx = e.clientX - startX.current;
      if (Math.abs(dx) > 2) moved.current = true;
      const mult = e.shiftKey ? 0.25 : 1;
      const next = Math.round((startVal.current + dx * sensitivity * mult) / step) * step;
      const clean = Math.round(next * 1000) / 1000;
      latest.current = clean;
      onPreview(clean);
    };
    const onUp = () => {
      if (!active.current) return;
      active.current = false;
      document.body.style.cursor = "";
      if (moved.current) onCommitDrag();
      else onCancelDrag();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [onCancelDrag, onCommitDrag, onPreview, sensitivity, step]);

  const finishEdit = () => {
    setEditing(false);
    const parsed = Number(draft);
    if (Number.isFinite(parsed)) onCommitValue(Math.round(parsed * 1000) / 1000);
  };

  if (editing) {
    return (
      <input
        autoFocus
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={finishEdit}
        onKeyDown={(e) => {
          if (e.key === "Enter") finishEdit();
          if (e.key === "Escape") setEditing(false);
        }}
        className="w-full h-7 bg-[#111214] border border-[#D93842]/70 rounded-[6px] px-2 font-mono-tabular text-[11px] text-[#F2F3F5] outline-none"
      />
    );
  }

  return (
    <div
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        active.current = true;
        moved.current = false;
        startX.current = e.clientX;
        startVal.current = value;
        latest.current = value;
        document.body.style.cursor = "ew-resize";
        onBeginDrag();
      }}
      onDoubleClick={() => {
        setDraft(String(Number(value.toFixed(2))));
        setEditing(true);
      }}
      className="h-7 pl-0 pr-1.5 rounded-[6px] bg-[#111214] hover:bg-[#141519] flex items-center justify-between gap-1 cursor-ew-resize select-none transition-colors overflow-hidden"
    >
      <div className="flex items-center gap-1.5 h-full shrink-0">
        <span className="w-0.5 h-full shrink-0" style={{ backgroundColor: color }} />
        <span className="font-mono-tabular text-[10px] font-medium text-[#A0A4AE]">{axis}</span>
      </div>
      <span className="font-mono-tabular text-[10.5px] text-[#F2F3F5] whitespace-nowrap">
        {Number(value.toFixed(step < 1 ? 2 : 1))}
        {unit}
      </span>
    </div>
  );
}

type InspectorTab = "pose" | "curve";

const PRIMARY_EASINGS: EasingStyle[] = ["Bezier", "Linear", "Constant", "Cubic", "Back", "Bounce"];

const TANGENT_MODES: Array<{ id: TangentMode; label: string }> = [
  { id: "auto_clamped", label: "Auto" },
  { id: "aligned", label: "Aligned" },
  { id: "vector", label: "Vector" },
  { id: "free", label: "Free" },
];

export function InspectorPanel({ store }: { store: StudioStore }) {
  const [tab, setTab] = useState<InspectorTab>("pose");
  const [bdScope, setBdScope] = useState<"selected" | "all">("all");
  const [bdValue, setBdValue] = useState(50);
  const [autoScope, setAutoScope] = useState<"bone" | "clip">("bone");
  const [mirrorScope, setMirrorScope] = useState<MirrorScope>("all");
  const [showTorsoRigOnLimb, setShowTorsoRigOnLimb] = useState(false);
  const [showFineRig, setShowFineRig] = useState(false);
  const bdDragging = useRef(false);
  const arcAmpDragging = useRef(false);
  const shoulderStartRotRef = useRef<Vec3>([0, 0, 0]);

  const t = getStrings(store.locale);
  const joint = store.selectedJoint;
  const val = store.currentPose[joint];
  const kf = store.currentKeyframe;
  const isLocked = Boolean(store.lockedJoints[joint]);

  const activeEasing: EasingStyle = kf?.easing ?? "Sine";
  const activeDir: EasingDirection = kf?.direction ?? "Out";
  const activeTangentMode: TangentMode = kf?.rotTangents?.mode ?? "auto_clamped";
  const activePathMode: PathMode = kf?.pathMode ?? "auto";
  const activeArcDir: ArcDirection = kf?.arcDirection ?? "auto";
  const activeArcAmount: number = kf?.arcAmount ?? 0.75;
  const dirDisabled = activeEasing === "Linear" || activeEasing === "Constant";
  const isLegacyEasing = !PRIMARY_EASINGS.includes(activeEasing);
  const needsManualKeyHighlight = !store.autoKey || Boolean(store.scratchPose);

  // R6 limbs only expose Offset XYZ when Torso/HRP, in Translate mode, or already non-zero
  const isArm = joint === "Left Arm" || joint === "Right Arm";
  const isLeg = joint === "Left Leg" || joint === "Right Leg";
  const isHead = joint === "Head";
  const isShouldersMode = joint === "Torso" && store.torsoControlPart === "shoulders";
  const anyDetachedSockets = hasDetachedLimbSockets(store.currentPose);
  const headMode: "free" | "horizon" | "target" = store.headLookAtEnabled
    ? "target"
    : store.stabilizeHead
      ? "horizon"
      : "free";
  const showOffset =
    joint === "HumanoidRootPart" ||
    joint === "Torso" ||
    store.gizmoMode === "translate" ||
    val.pos.some((v) => Math.abs(v) > 1e-4);

  const previewRotAxis = (idx: 0 | 1 | 2, nextVal: number) => {
    if (isShouldersMode) {
      const delta: Vec3 = [0, 0, 0];
      delta[idx] = nextVal - shoulderStartRotRef.current[idx];
      store.previewShoulderTwist(delta, true);
      return;
    }
    const rot: Vec3 = [...store.getLatestPose()[joint].rotDeg];
    rot[idx] = nextVal;
    store.previewJointAtCurrentFrame(joint, { rotDeg: rot });
  };

  const commitRotAxis = (idx: 0 | 1 | 2, nextVal: number) => {
    if (isShouldersMode) {
      const cur = store.getLatestPose().Torso.rotDeg[idx];
      const delta: Vec3 = [0, 0, 0];
      delta[idx] = nextVal - cur;
      store.beginTransaction(`Twist Shoulders ${["X", "Y", "Z"][idx]}`);
      store.previewShoulderTwist(delta, false);
      store.commitTransaction();
      return;
    }
    const rot: Vec3 = [...store.getLatestPose()[joint].rotDeg];
    rot[idx] = nextVal;
    store.updateJointAtCurrentFrame(joint, { rotDeg: rot }, `Rotate ${joint} ${["X", "Y", "Z"][idx]}`);
  };

  const previewPosAxis = (idx: 0 | 1 | 2, nextVal: number) => {
    const pos: Vec3 = [...store.getLatestPose()[joint].pos];
    pos[idx] = nextVal;
    store.previewJointAtCurrentFrame(joint, { pos });
  };

  const commitPosAxis = (idx: 0 | 1 | 2, nextVal: number) => {
    const pos: Vec3 = [...store.getLatestPose()[joint].pos];
    pos[idx] = nextVal;
    store.updateJointAtCurrentFrame(joint, { pos }, `Offset ${joint} ${["X", "Y", "Z"][idx]}`);
  };

  const pathModes: Array<{ id: PathMode; label: string }> = [
    { id: "auto", label: t.pathAuto },
    { id: "straight", label: t.pathStraight },
    { id: "curved", label: t.pathCurved },
  ];

  const arcDirs: Array<{ id: ArcDirection; label: string }> = [
    { id: "auto", label: t.arcDirAuto },
    { id: "up", label: t.arcDirUp },
    { id: "down", label: t.arcDirDown },
    { id: "left", label: t.arcDirLeft },
    { id: "right", label: t.arcDirRight },
    { id: "out", label: t.arcDirOut },
    { id: "in", label: t.arcDirIn },
  ];

  const bdPct = ((bdValue - -20) / (120 - -20)) * 100;
  const ampPct = ((activeArcAmount - 0.1) / (2.0 - 0.1)) * 100;

  const fineModified = store.pinFeet || store.counterBalance || !store.hipPivot;

  return (
    <aside
      aria-label={t.tabPose}
      className="w-[288px] shrink-0 bg-[#18191C] border-l border-white/[0.08] flex flex-col justify-between select-none"
    >
      {/* Clean Top Bone Header + 2-Tab Segmented Switch (Pose | Curve) */}
      <div className="shrink-0 px-3.5 pt-3 pb-2.5 border-b border-white/[0.08] space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0 flex items-center gap-1.5">
            <span className="font-display text-[13px] font-semibold text-[#F2F3F5] truncate">
              {formatJointLabel(joint, store.locale)}
            </span>
            {kf && (
              <span className="px-1.5 py-0.5 rounded-full bg-[#D93842]/18 text-[#FF8F96] font-mono-tabular text-[9px] font-medium shrink-0">
                {t.keyedBadge}
              </span>
            )}
            {isLocked && (
              <span className="px-1.5 py-0.5 rounded-full bg-[#E0B454]/18 text-[#E0B454] font-mono-tabular text-[9px] font-medium flex items-center gap-0.5 shrink-0">
                <Lock className="w-2.5 h-2.5" />
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={store.resetJointAtCurrentFrame}
            title={t.resetTitle}
            className="pro-snap h-7 px-2.5 rounded-[6px] bg-[#222328] hover:bg-[#2D2F36] text-[11px] text-[#A0A4AE] hover:text-[#F2F3F5] flex items-center gap-1 shrink-0"
          >
            <RotateCcw className="w-3 h-3" strokeWidth={1.75} />
            <span>{t.resetLabel}</span>
          </button>
        </div>

        {/* 2 Concentric Contextual Tabs: Pose | Curve */}
        <div
          role="tablist"
          className="h-7 bg-[#111214] p-[2px] rounded-[8px] grid grid-cols-2 gap-0.5"
        >
          {(
            [
              ["pose", t.tabPose],
              ["curve", t.tabCurve],
            ] as Array<[InspectorTab, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`pro-snap rounded-[6px] text-[11px] font-medium ${
                tab === id
                  ? "bg-[#2D2F36] text-[#F2F3F5]"
                  : "text-[#6E737F] hover:text-[#A0A4AE]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Scrollable Contextual Tab Content (2026 Focus Cards + Concentricity) */}
      <div className="flex-1 overflow-y-auto px-3 py-2.5 space-y-2.5">
        {tab === "pose" && (
          <>
            {/* Focus Card 1: Transform (Rotation + Contextual Offset) */}
            <div className="rounded-[12px] bg-[#1D1F24]/75 border border-white/[0.06] p-2.5 space-y-2.5">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <h2 className="text-[11px] font-medium text-[#F2F3F5]">{t.rotationLabel}</h2>
                  <span className="text-[10px] font-mono-tabular text-[#6E737F]">XYZ °</span>
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {(["X", "Y", "Z"] as const).map((axis, idx) => (
                    <ScrubNumber
                      key={axis}
                      axis={axis}
                      color={["#E05252", "#52C168", "#4B8FD4"][idx]}
                      value={val.rotDeg[idx]}
                      onBeginDrag={() => {
                        shoulderStartRotRef.current = [...store.getLatestPose().Torso.rotDeg];
                        store.beginTransaction(
                          isShouldersMode ? `Twist Shoulders ${axis}` : `Rotate ${joint} ${axis}`
                        );
                      }}
                      onPreview={(n) => previewRotAxis(idx as 0 | 1 | 2, n)}
                      onCommitDrag={() => store.commitTransaction()}
                      onCancelDrag={() => store.cancelTransaction()}
                      onCommitValue={(n) => commitRotAxis(idx as 0 | 1 | 2, n)}
                    />
                  ))}
                </div>
              </div>

              {showOffset && (
                <div className="space-y-1.5 pt-2 border-t border-white/[0.06]">
                  <div className="flex items-center justify-between">
                    <h2 className="text-[11px] font-medium text-[#F2F3F5]">{t.offsetLabel}</h2>
                    <div className="flex items-center gap-1.5">
                      {anyDetachedSockets && (
                        <button
                          type="button"
                          onClick={store.reattachSocketsAtCurrentFrame}
                          title={t.reattachSocketsTitle}
                          className="pro-snap h-5 px-1.5 rounded-[5px] bg-[#E0B454]/15 hover:bg-[#E0B454]/25 text-[10px] font-medium text-[#E0B454] flex items-center gap-1"
                        >
                          <Link2 className="w-2.5 h-2.5" />
                          <span>{t.reattachSocketsLabel}</span>
                        </button>
                      )}
                      <span className="text-[10px] font-mono-tabular text-[#6E737F]">
                        {joint === "HumanoidRootPart" ? t.anchorUnit : t.studsUnit}
                      </span>
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(["X", "Y", "Z"] as const).map((axis, idx) => (
                      <ScrubNumber
                        key={axis}
                        axis={axis}
                        color={["#E05252", "#52C168", "#4B8FD4"][idx]}
                        value={val.pos[idx]}
                        step={0.05}
                        sensitivity={0.015}
                        unit=""
                        onBeginDrag={() => store.beginTransaction(`Offset ${joint} ${axis}`)}
                        onPreview={(n) => previewPosAxis(idx as 0 | 1 | 2, n)}
                        onCommitDrag={() => store.commitTransaction()}
                        onCancelDrag={() => store.cancelTransaction()}
                        onCommitValue={(n) => commitPosAxis(idx as 0 | 1 | 2, n)}
                      />
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Focus Card 2: Smart R6 Rig (2-Level Progressive Disclosure) */}
            <div className="rounded-[12px] bg-[#1D1F24]/75 border border-white/[0.06] p-2.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <h2 className="text-[11px] font-medium text-[#F2F3F5]">{t.smartRigLabel}</h2>
                  {(isArm || isHead) && (
                    <button
                      type="button"
                      onClick={() => setShowTorsoRigOnLimb((v) => !v)}
                      title={t.smartRigTorsoHint}
                      className="pro-snap h-5 px-1.5 rounded-[5px] bg-[#111214] hover:bg-[#222328] text-[9px] text-[#6E737F] hover:text-[#A0A4AE] flex items-center gap-0.5"
                    >
                      <span>{t.smartRigTorsoHint}</span>
                      <ChevronDown className={`w-2.5 h-2.5 transition-transform ${showTorsoRigOnLimb ? "rotate-180" : ""}`} />
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => store.setFloorLock((v) => !v)}
                  title={t.smartRigToggleTitle}
                  aria-pressed={store.floorLock}
                  className={`pro-snap h-5 px-2 rounded-full text-[10px] font-mono-tabular font-medium flex items-center gap-1 ${
                    store.floorLock
                      ? "bg-[#52C168]/15 text-[#52C168] border border-[#52C168]/30"
                      : "bg-[#222328] text-[#6E737F] hover:text-[#A0A4AE]"
                  }`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${store.floorLock ? "bg-[#52C168]" : "bg-[#6E737F]"}`} />
                  <span>{store.floorLock ? t.smartRigOn : t.smartRigOff}</span>
                </button>
              </div>

              {isHead && !showTorsoRigOnLimb ? (
                <div className="space-y-2">
                  <div
                    role="group"
                    aria-label={t.autoHeadLabel}
                    className="h-7 bg-[#111214] p-[2px] rounded-[8px] grid grid-cols-3 gap-0.5"
                  >
                    {(
                      [
                        ["free", t.headModeFree],
                        ["horizon", t.headModeHorizon],
                        ["target", t.headModeTarget],
                      ] as const
                    ).map(([mId, mLabel]) => (
                      <button
                        key={mId}
                        type="button"
                        onClick={() => {
                          if (mId === "free") {
                            store.setStabilizeHead(false);
                            store.setHeadLookAtEnabled(false);
                          } else if (mId === "horizon") {
                            store.setStabilizeHead(true);
                            store.setHeadLookAtEnabled(false);
                          } else {
                            store.setHeadLookAtEnabled(true);
                          }
                        }}
                        className={`pro-snap rounded-[6px] text-[10.5px] font-medium ${
                          headMode === mId
                            ? mId === "target"
                              ? "bg-[#2D2F36] text-[#38D9FF]"
                              : "bg-[#2D2F36] text-[#F2F3F5]"
                            : "text-[#6E737F] hover:text-[#A0A4AE]"
                        }`}
                      >
                        {mLabel}
                      </button>
                    ))}
                  </div>

                  {headMode === "horizon" && (
                    <button
                      type="button"
                      onClick={store.stabilizeHeadInClip}
                      className="pro-snap w-full h-7 px-2.5 rounded-[6px] bg-[#222328] hover:bg-[#2D2F36] border border-white/[0.08] text-[11px] font-medium text-[#F2F3F5] flex items-center justify-center gap-1.5"
                    >
                      <Sparkles className="w-3 h-3 text-[#52C168]" />
                      <span>{t.stabilizeHeadClipBtn}</span>
                    </button>
                  )}

                  {headMode === "target" && (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={store.applyHeadLookAtAcrossClip}
                        className="pro-snap flex-1 h-7 px-2 rounded-[6px] bg-[#38D9FF]/14 hover:bg-[#38D9FF]/22 border border-[#38D9FF]/30 text-[10.5px] font-medium text-[#7AE7FF] flex items-center justify-center gap-1.5"
                      >
                        <Crosshair className="w-3 h-3 shrink-0" />
                        <span className="truncate">{t.applyLookAtClip}</span>
                      </button>
                      <button
                        type="button"
                        onClick={store.resetHeadLookAtTarget}
                        className="pro-snap h-7 px-2.5 rounded-[6px] bg-[#222328] hover:bg-[#2D2F36] text-[10.5px] text-[#A0A4AE] hover:text-[#F2F3F5] shrink-0"
                      >
                        {t.recenterLookAtBtn}
                      </button>
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-1.5">
                    <button
                      type="button"
                      onClick={() => store.setSelectedJoint("Torso")}
                      className="pro-snap h-6 px-2 rounded-[6px] bg-[#222328] hover:bg-[#2D2F36] text-[10px] text-[#A0A4AE] hover:text-[#F2F3F5]"
                    >
                      {t.editTorsoBtn}
                    </button>
                    <div className="flex items-center gap-1">
                      {!showOffset && anyDetachedSockets && (
                        <button
                          type="button"
                          onClick={store.reattachSocketsAtCurrentFrame}
                          title={t.reattachSocketsTitle}
                          className="pro-snap h-6 px-2 rounded-[6px] bg-[#E0B454]/15 hover:bg-[#E0B454]/25 text-[10px] font-medium text-[#E0B454] flex items-center gap-1"
                        >
                          <Link2 className="w-3 h-3" />
                          <span>{t.reattachSocketsLabel}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={store.centerAndPlantFeetAtCurrentFrame}
                        title={t.plantCenterTitle}
                        className="pro-snap h-6 px-2 rounded-[6px] bg-[#222328] hover:bg-[#2D2F36] text-[10px] text-[#A0A4AE] hover:text-[#F2F3F5] flex items-center gap-1"
                      >
                        <ArrowDownToLine className="w-3 h-3" />
                        <span>{t.plantCenterFeet}</span>
                      </button>
                    </div>
                  </div>
                </div>
              ) : isArm && !showTorsoRigOnLimb ? (
                <div className="space-y-2">
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => store.setAutoShoulder((v) => !v)}
                      title={t.autoShoulderTitle}
                      className={`pro-snap h-7 px-2 rounded-[6px] text-[10.5px] font-medium flex items-center justify-center gap-1 ${
                        store.autoShoulder
                          ? "bg-[#2D2F36] text-[#38D9FF] border border-[#38D9FF]/40"
                          : "bg-[#111214] text-[#6E737F] hover:text-[#A0A4AE]"
                      }`}
                    >
                      <Sparkles className="w-3 h-3 shrink-0" />
                      <span className="truncate">{t.autoShoulderLabel}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        joint === "Left Arm"
                          ? store.setPinLeftHand((v) => !v)
                          : store.setPinRightHand((v) => !v)
                      }
                      title={t.pinHandTitle}
                      className={`pro-snap h-7 px-2 rounded-[6px] text-[10.5px] font-medium flex items-center justify-center gap-1 ${
                        (joint === "Left Arm" ? store.pinLeftHand : store.pinRightHand)
                          ? "bg-[#52C168]/18 text-[#52C168] border border-[#52C168]/40"
                          : "bg-[#111214] text-[#A0A4AE] hover:text-[#F2F3F5]"
                      }`}
                    >
                      <Pin className="w-2.5 h-2.5 shrink-0" />
                      <span className="truncate">{t.pinHandLabel}</span>
                    </button>
                  </div>

                  {store.autoShoulder && (
                    <button
                      type="button"
                      onClick={store.applyAutoShouldersInClip}
                      className="pro-snap w-full h-7 px-2.5 rounded-[6px] bg-[#38D9FF]/14 hover:bg-[#38D9FF]/22 border border-[#38D9FF]/30 text-[10.5px] font-medium text-[#7AE7FF] flex items-center justify-center gap-1.5"
                    >
                      <Sparkles className="w-3 h-3 shrink-0" />
                      <span>{t.coupleShouldersClipBtn}</span>
                    </button>
                  )}

                  <div className="flex items-center justify-between gap-1.5" title={t.armLagTitle}>
                    <span className="text-[10px] font-medium text-[#A1A7B5] truncate">{t.armLagLabel}</span>
                    <div className="flex items-center gap-1">
                      {([-1, 1, 2] as const).map((lag) => (
                        <button
                          key={lag}
                          type="button"
                          onClick={() => store.delayArmsFollow(lag)}
                          title={t.armLagTitle}
                          className={`pro-snap h-6 px-2 rounded-[5px] border text-[10px] font-mono font-medium transition-colors ${
                            lag > 0
                              ? "bg-[#38D9FF]/12 hover:bg-[#38D9FF]/22 border-[#38D9FF]/30 text-[#7AE7FF]"
                              : "bg-[#222328] hover:bg-[#2D2F36] border-white/10 text-[#C8CDD8]"
                          }`}
                        >
                          {lag > 0 ? `+${lag}f` : `${lag}f`}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-1.5">
                    <button
                      type="button"
                      onClick={() => store.setSelectedJoint("Torso")}
                      className="pro-snap h-6 px-2 rounded-[6px] bg-[#222328] hover:bg-[#2D2F36] text-[10px] text-[#A0A4AE] hover:text-[#F2F3F5] whitespace-nowrap"
                    >
                      {t.editTorsoBtn}
                    </button>
                    <div className="flex items-center gap-1">
                      {!showOffset && anyDetachedSockets && (
                        <button
                          type="button"
                          onClick={store.reattachSocketsAtCurrentFrame}
                          title={t.reattachSocketsTitle}
                          className="pro-snap h-6 px-2 rounded-[6px] bg-[#E0B454]/15 hover:bg-[#E0B454]/25 text-[10px] font-medium text-[#E0B454] flex items-center gap-1 whitespace-nowrap"
                        >
                          <Link2 className="w-3 h-3" />
                          <span>{t.reattachSocketsLabel}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={store.centerAndPlantFeetAtCurrentFrame}
                        title={t.plantCenterTitle}
                        className="pro-snap h-6 px-2 rounded-[6px] bg-[#222328] hover:bg-[#2D2F36] text-[10px] text-[#A0A4AE] hover:text-[#F2F3F5] flex items-center gap-1 whitespace-nowrap"
                      >
                        <ArrowDownToLine className="w-3 h-3" />
                        <span>{t.plantCenterFeet}</span>
                      </button>
                    </div>
                  </div>
                </div>
              ) : isLeg && !showTorsoRigOnLimb ? (
                <div className="space-y-1.5">
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      disabled={!store.floorLock}
                      onClick={() => store.setCounterBalance((v) => !v)}
                      title={t.counterBalanceTitle}
                      className={`pro-snap h-7 px-2 rounded-[6px] text-[11px] font-medium flex items-center justify-center gap-1 disabled:opacity-35 ${
                        store.counterBalance && store.floorLock
                          ? "bg-[#2D2F36] text-[#52C168] border border-[#52C168]/40"
                          : "bg-[#111214] text-[#6E737F] hover:text-[#A0A4AE]"
                      }`}
                    >
                      <Activity className="w-3 h-3 shrink-0" />
                      <span className="truncate">{t.counterBalanceLabel}</span>
                    </button>
                    <button
                      type="button"
                      disabled={!store.floorLock}
                      onClick={() => store.setPinFeet((v) => !v)}
                      title={t.pinFeetTitle}
                      className={`pro-snap h-7 px-2 rounded-[6px] text-[11px] font-medium flex items-center justify-center gap-1 disabled:opacity-35 ${
                        store.pinFeet && store.floorLock
                          ? "bg-[#2D2F36] text-[#FF8F96] border border-[#D93842]/40"
                          : "bg-[#111214] text-[#A0A4AE] hover:text-[#F2F3F5]"
                      }`}
                    >
                      <Anchor className="w-3 h-3 shrink-0" />
                      <span className="truncate">{t.pinFeetLabel}</span>
                    </button>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={store.centerAndPlantFeetAtCurrentFrame}
                      title={t.plantCenterTitle}
                      className="pro-snap flex-1 h-7 px-2.5 rounded-[6px] bg-[#222328] hover:bg-[#2D2F36] text-[11px] font-medium text-[#F2F3F5] flex items-center justify-center gap-1.5"
                    >
                      <ArrowDownToLine className="w-3.5 h-3.5 text-[#A0A4AE]" />
                      <span className="truncate">{t.plantCenterFeet}</span>
                    </button>
                    {!showOffset && anyDetachedSockets && (
                      <button
                        type="button"
                        onClick={store.reattachSocketsAtCurrentFrame}
                        title={t.reattachSocketsTitle}
                        className="pro-snap h-7 px-2.5 rounded-[6px] bg-[#E0B454]/15 hover:bg-[#E0B454]/25 text-[11px] font-medium text-[#E0B454] flex items-center justify-center gap-1 shrink-0"
                      >
                        <Link2 className="w-3.5 h-3.5" />
                        <span>{t.reattachSocketsLabel}</span>
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <>
                  {joint === "Torso" && (
                    <div
                      title={t.torsoPartTitle}
                      className="h-7 bg-[#111214] p-[2px] rounded-[8px] grid grid-cols-2 gap-0.5"
                    >
                      {(
                        [
                          ["torso", t.torsoPartHip],
                          ["shoulders", t.torsoPartShoulders],
                        ] as const
                      ).map(([partId, partLabel]) => (
                        <button
                          key={partId}
                          type="button"
                          onClick={() => store.setTorsoControlPart(partId)}
                          className={`pro-snap rounded-[6px] text-[11px] font-medium ${
                            store.torsoControlPart === partId
                              ? partId === "shoulders"
                                ? "bg-[#2D2F36] text-[#38D9FF]"
                                : "bg-[#2D2F36] text-[#F2F3F5]"
                              : "text-[#6E737F] hover:text-[#A0A4AE]"
                          }`}
                        >
                          {partLabel}
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Level 1: 3 Core Everyday Rig Toggles */}
                  <div className="grid grid-cols-3 gap-1">
                    <button
                      type="button"
                      onClick={() => store.setHeadLookAtEnabled((v) => !v)}
                      title={t.headLookAtTitle}
                      className={`pro-snap h-7 px-1.5 rounded-[6px] text-[10px] font-medium flex items-center justify-center gap-1 ${
                        store.headLookAtEnabled
                          ? "bg-[#2D2F36] text-[#38D9FF] border border-[#38D9FF]/40"
                          : "bg-[#111214] text-[#6E737F] hover:text-[#A0A4AE]"
                      }`}
                    >
                      <Crosshair className="w-3 h-3 shrink-0" />
                      <span className="truncate">{t.headLookAtLabel}</span>
                    </button>
                    <button
                      type="button"
                      disabled={!store.floorLock}
                      onClick={() => store.setIsolateArms((v) => !v)}
                      title={t.isolateArmsTitle}
                      className={`pro-snap h-7 px-1.5 rounded-[6px] text-[10px] font-medium flex items-center justify-center gap-1 disabled:opacity-35 ${
                        store.isolateArms && store.floorLock
                          ? "bg-[#2D2F36] text-[#38D9FF] border border-[#38D9FF]/40"
                          : "bg-[#111214] text-[#6E737F] hover:text-[#A0A4AE]"
                      }`}
                    >
                      <span className="truncate">{t.isolateArmsLabel}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (store.headLookAtEnabled) {
                          store.setHeadLookAtEnabled(false);
                          store.setStabilizeHead(true);
                        } else {
                          store.setStabilizeHead((v) => !v);
                        }
                      }}
                      title={t.autoHeadTitle}
                      className={`pro-snap h-7 px-1.5 rounded-[6px] text-[10px] font-medium flex items-center justify-center gap-1 ${
                        store.stabilizeHead && !store.headLookAtEnabled
                          ? "bg-[#2D2F36] text-[#F2F3F5] border border-white/[0.12]"
                          : "bg-[#111214] text-[#6E737F] hover:text-[#A0A4AE]"
                      }`}
                    >
                      <span className="truncate">{t.autoHeadLabel}</span>
                    </button>
                  </div>

                  {store.headLookAtEnabled ? (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={store.applyHeadLookAtAcrossClip}
                        className="pro-snap flex-1 h-6 px-2 rounded-[6px] bg-[#38D9FF]/14 hover:bg-[#38D9FF]/22 border border-[#38D9FF]/30 text-[10px] font-medium text-[#7AE7FF] flex items-center justify-center gap-1.5"
                      >
                        <Crosshair className="w-3 h-3 shrink-0" />
                        <span className="truncate">{t.applyLookAtClip}</span>
                      </button>
                      <button
                        type="button"
                        onClick={store.resetHeadLookAtTarget}
                        className="pro-snap h-6 px-2 rounded-[6px] bg-[#222328] hover:bg-[#2D2F36] text-[10px] text-[#A0A4AE] hover:text-[#F2F3F5] shrink-0"
                      >
                        {t.recenterLookAtBtn}
                      </button>
                    </div>
                  ) : store.stabilizeHead ? (
                    <button
                      type="button"
                      onClick={store.stabilizeHeadInClip}
                      className="pro-snap w-full h-6 px-2.5 rounded-[6px] bg-[#222328] hover:bg-[#2D2F36] border border-white/[0.08] text-[10px] font-medium text-[#F2F3F5] flex items-center justify-center gap-1.5"
                    >
                      <Sparkles className="w-3 h-3 text-[#52C168]" />
                      <span>{t.stabilizeHeadClipBtn}</span>
                    </button>
                  ) : null}

                  {/* Primary Action Row + Collapsible Level 2 Fine Controls */}
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={store.centerAndPlantFeetAtCurrentFrame}
                      title={t.plantCenterTitle}
                      className="pro-snap flex-1 h-7 px-2.5 rounded-[6px] bg-[#222328] hover:bg-[#2D2F36] text-[11px] font-medium text-[#F2F3F5] flex items-center justify-center gap-1.5"
                    >
                      <ArrowDownToLine className="w-3.5 h-3.5 text-[#A0A4AE]" />
                      <span className="truncate">{t.plantCenterFeet}</span>
                    </button>
                    {!showOffset && anyDetachedSockets && (
                      <button
                        type="button"
                        onClick={store.reattachSocketsAtCurrentFrame}
                        title={t.reattachSocketsTitle}
                        className="pro-snap h-7 px-2 rounded-[6px] bg-[#E0B454]/15 hover:bg-[#E0B454]/25 text-[10.5px] font-medium text-[#E0B454] flex items-center justify-center gap-1 shrink-0"
                      >
                        <Link2 className="w-3 h-3" />
                        <span>{t.reattachSocketsLabel}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setShowFineRig((v) => !v)}
                      aria-expanded={showFineRig}
                      className="pro-snap h-7 px-2 rounded-[6px] bg-[#111214] hover:bg-[#222328] text-[10px] text-[#A0A4AE] flex items-center gap-1 shrink-0"
                    >
                      {fineModified && <span className="w-1.5 h-1.5 rounded-full bg-[#38D9FF]" />}
                      <span>{t.advancedRigLabel}</span>
                      <ChevronDown className={`w-3 h-3 transition-transform ${showFineRig ? "rotate-180" : ""}`} />
                    </button>
                  </div>

                  {showFineRig && (
                    <div className="grid grid-cols-3 gap-1 pt-1.5 border-t border-white/[0.06]">
                      <button
                        type="button"
                        disabled={!store.floorLock}
                        onClick={() => store.setHipPivot((v) => !v)}
                        title={t.hipPivotTitle}
                        className={`pro-snap h-7 px-1.5 rounded-[6px] text-[10px] font-medium flex items-center justify-center disabled:opacity-35 ${
                          store.hipPivot && store.floorLock
                            ? "bg-[#2D2F36] text-[#F2F3F5] border border-white/[0.12]"
                            : "bg-[#111214] text-[#6E737F] hover:text-[#A0A4AE]"
                        }`}
                      >
                        <span className="truncate">{t.hipPivotLabel}</span>
                      </button>
                      <button
                        type="button"
                        disabled={!store.floorLock}
                        onClick={() => store.setPinFeet((v) => !v)}
                        title={t.pinFeetTitle}
                        className={`pro-snap h-7 px-1.5 rounded-[6px] text-[10px] font-medium flex items-center justify-center gap-1 disabled:opacity-35 ${
                          store.pinFeet && store.floorLock
                            ? "bg-[#2D2F36] text-[#FF8F96] border border-[#D93842]/40"
                            : "bg-[#111214] text-[#A0A4AE] hover:text-[#F2F3F5]"
                        }`}
                      >
                        <Anchor className="w-2.5 h-2.5 shrink-0" />
                        <span className="truncate">{t.pinFeetLabel}</span>
                      </button>
                      <button
                        type="button"
                        disabled={!store.floorLock}
                        onClick={() => store.setCounterBalance((v) => !v)}
                        title={t.counterBalanceTitle}
                        className={`pro-snap h-7 px-1.5 rounded-[6px] text-[10px] font-medium flex items-center justify-center gap-1 disabled:opacity-35 ${
                          store.counterBalance && store.floorLock
                            ? "bg-[#2D2F36] text-[#52C168] border border-[#52C168]/40"
                            : "bg-[#111214] text-[#6E737F] hover:text-[#A0A4AE]"
                        }`}
                      >
                        <Activity className="w-2.5 h-2.5 shrink-0" />
                        <span className="truncate">{t.counterBalanceLabel}</span>
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Focus Card 3: Compact Breakdowner */}
            <div className="rounded-[12px] bg-[#1D1F24]/75 border border-white/[0.06] p-2.5 space-y-1.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#F2F3F5]">
                  <SlidersHorizontal className="w-3 h-3 text-[#A0A4AE]" />
                  <span>{t.breakdownerLabel}</span>
                </div>
                <div className="bg-[#111214] rounded-[8px] p-[2px] flex items-center gap-0.5">
                  {(
                    [
                      ["selected", t.scopeBone],
                      ["all", t.scopeRig],
                    ] as const
                  ).map(([sc, lbl]) => (
                    <button
                      key={sc}
                      type="button"
                      onClick={() => setBdScope(sc)}
                      className={`px-2 h-5 rounded-[6px] text-[10px] font-medium ${
                        bdScope === sc ? "bg-[#2D2F36] text-[#F2F3F5]" : "text-[#6E737F] hover:text-[#A0A4AE]"
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-2">
                <div className="relative flex-1 flex items-center">
                  <span
                    aria-hidden="true"
                    className="absolute left-1/2 top-1/2 -translate-y-1/2 -translate-x-1/2 w-px h-2.5 bg-white/[0.28] pointer-events-none"
                  />
                  <input
                    type="range"
                    min={-20}
                    max={120}
                    step={5}
                    value={bdValue}
                    style={{ "--pct": `${bdPct}%` } as React.CSSProperties}
                    onDoubleClick={() => {
                      setBdValue(50);
                      store.previewBreakdown(0.5, bdScope, false);
                    }}
                    onPointerDown={() => {
                      bdDragging.current = true;
                      store.beginTransaction(`Breakdown (${bdScope})`);
                    }}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      setBdValue(v);
                      store.previewBreakdown(v / 100, bdScope, true);
                    }}
                    onPointerUp={() => {
                      if (bdDragging.current) {
                        bdDragging.current = false;
                        store.commitTransaction();
                      }
                    }}
                    className="pro-slider w-full relative z-[1]"
                  />
                </div>
                <span className="w-9 text-right font-mono-tabular text-[11px] text-[#F2F3F5]">
                  {bdValue}%
                </span>
              </div>

              <div className="flex items-center justify-between pr-11 text-[10px] font-mono-tabular">
                {[-10, 50, 110].map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    onClick={() => {
                      setBdValue(pct);
                      store.previewBreakdown(pct / 100, bdScope, false);
                    }}
                    className={`px-1 py-0.5 rounded-[4px] transition-colors ${
                      bdValue === pct
                        ? "text-[#F2F3F5] font-semibold"
                        : "text-[#6E737F] hover:text-[#A0A4AE]"
                    }`}
                  >
                    {pct}%
                  </button>
                ))}
              </div>
            </div>

            {/* Focus Card 4: Pose Clipboard & Selective Symmetry */}
            <div className="rounded-[12px] bg-[#1D1F24]/75 border border-white/[0.06] p-2.5 space-y-1.5">
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-[10px] font-medium text-[#A0A4AE]">{t.poseActionsLabel}</span>
                <div className="bg-[#111214] rounded-[7px] p-[2px] flex items-center gap-0.5">
                  {(
                    [
                      ["all", t.mirrorAll],
                      ["arms", t.mirrorArms],
                      ["legs", t.mirrorLegs],
                    ] as const
                  ).map(([sc, lbl]) => (
                    <button
                      key={sc}
                      type="button"
                      onClick={() => setMirrorScope(sc)}
                      className={`px-1.5 h-4 rounded-[5px] text-[9px] font-medium ${
                        mirrorScope === sc ? "bg-[#2D2F36] text-[#F2F3F5]" : "text-[#6E737F] hover:text-[#A0A4AE]"
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                <button
                  type="button"
                  onClick={() => store.copyPoseOrKeys(true)}
                  title={t.copyTitle}
                  className="pro-snap h-7 px-2 rounded-[6px] bg-[#222328] hover:bg-[#2D2F36] text-[10px] font-medium text-[#A0A4AE] hover:text-[#F2F3F5] flex items-center justify-center gap-1"
                >
                  <ClipboardCopy className="w-3 h-3" />
                  <span>{t.copyLabel}</span>
                </button>
                <button
                  type="button"
                  onClick={store.pastePoseOrKeys}
                  title={t.pasteTitle}
                  className="pro-snap h-7 px-2 rounded-[6px] bg-[#222328] hover:bg-[#2D2F36] text-[10px] font-medium text-[#A0A4AE] hover:text-[#F2F3F5] flex items-center justify-center gap-1"
                >
                  <ClipboardPaste className="w-3 h-3" />
                  <span>{t.pasteLabel}</span>
                </button>
                <button
                  type="button"
                  onClick={() => store.mirrorCurrentPose(mirrorScope)}
                  title={t.mirrorTitle}
                  className="pro-snap h-7 px-2 rounded-[6px] bg-[#222328] hover:bg-[#2D2F36] text-[10px] font-medium text-[#A0A4AE] hover:text-[#F2F3F5] flex items-center justify-center gap-1"
                >
                  <FlipHorizontal2 className="w-3 h-3" />
                  <span>{t.mirrorLabel}</span>
                </button>
              </div>
            </div>
          </>
        )}

        {tab === "curve" && (
          <>
            {/* Focused 6-Style Easing Grid */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h2 className="text-[11px] font-medium text-[#F2F3F5]">{t.easingStyleLabel}</h2>
                {isLegacyEasing && (
                  <span className="px-1.5 py-0.5 rounded-[5px] bg-white/[0.06] text-[10px] font-mono-tabular text-[#A0A4AE]">
                    {activeEasing}
                  </span>
                )}
              </div>

              <div className="bg-[#111214] p-[3px] rounded-[8px] grid grid-cols-3 gap-1">
                {PRIMARY_EASINGS.map((st) => {
                  const active = activeEasing === st;
                  const fineModified = store.pinFeet || store.counterBalance || !store.hipPivot;

  return (
                    <button
                      key={st}
                      type="button"
                      onClick={() =>
                        store.updateJointAtCurrentFrame(joint, { easing: st }, `Easing ${joint} -> ${st}`)
                      }
                      className={`pro-snap h-6 px-1.5 rounded-[6px] text-[11px] font-medium truncate ${
                        active
                          ? st === "Bezier"
                            ? "bg-[#D93842]/24 text-[#FF8F96]"
                            : "bg-[#2D2F36] text-[#F2F3F5]"
                          : "text-[#A0A4AE] hover:bg-white/[0.05] hover:text-[#F2F3F5]"
                      }`}
                    >
                      {st}
                    </button>
                  );
                })}
              </div>

              <div
                className={`h-7 bg-[#111214] rounded-[8px] p-[2px] grid grid-cols-3 gap-0.5 transition-opacity ${
                  dirDisabled ? "opacity-40 pointer-events-none" : ""
                }`}
              >
                {EASING_DIRECTIONS.map((dir) => (
                  <button
                    key={dir}
                    type="button"
                    onClick={() =>
                      store.updateJointAtCurrentFrame(joint, { direction: dir }, `Direction ${joint} -> ${dir}`)
                    }
                    className={`pro-snap rounded-[6px] text-[10px] font-medium ${
                      activeDir === dir ? "bg-[#2D2F36] text-[#F2F3F5]" : "text-[#6E737F] hover:text-[#A0A4AE]"
                    }`}
                  >
                    {dir}
                  </button>
                ))}
              </div>
            </div>

            {/* Progressive Disclosure: Bezier Tangents ONLY when Bezier is active */}
            {activeEasing === "Bezier" && (
              <div className="space-y-1.5 pt-3 border-t border-white/[0.07]">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-[#F2F3F5]">{t.bezierTangentsLabel}</span>
                  <span className="text-[10px] font-mono-tabular text-[#6E737F]">
                    {kf ? activeTangentMode : t.noKeyLabel}
                  </span>
                </div>
                <div className="h-7 bg-[#111214] rounded-[8px] p-[2px] grid grid-cols-4 gap-0.5">
                  {TANGENT_MODES.map((tm) => (
                    <button
                      key={tm.id}
                      type="button"
                      disabled={!kf}
                      onClick={() => store.setKeyframeTangentMode(joint, store.frame, "rot", tm.id)}
                      className={`pro-snap rounded-[6px] text-[10px] font-medium disabled:opacity-35 ${
                        kf && activeTangentMode === tm.id
                          ? "bg-[#2D2F36] text-[#FF8F96]"
                          : "text-[#A0A4AE] hover:text-[#F2F3F5]"
                      }`}
                    >
                      {tm.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* 3D Trajectory Mode + Arc Direction */}
            <div className="space-y-2 pt-3 border-t border-white/[0.07]">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-[#F2F3F5]">
                  {t.trajectory3DPrefix} f{String(store.frame).padStart(2, "0")})
                </span>
                <span className="text-[10px] font-mono-tabular text-[#A0A4AE]">
                  {activePathMode === "straight"
                    ? t.pathStraight
                    : activePathMode === "curved"
                      ? t.pathCurved
                      : t.pathAuto}
                </span>
              </div>

              <div className="h-7 bg-[#111214] rounded-[8px] p-[2px] grid grid-cols-3 gap-0.5">
                {pathModes.map((pm) => (
                  <button
                    key={pm.id}
                    type="button"
                    onClick={() =>
                      store.updateJointAtCurrentFrame(
                        joint,
                        pm.id === "curved"
                          ? { pathMode: "curved", arcDirection: activeArcDir, arcAmount: activeArcAmount }
                          : { pathMode: pm.id },
                        `Path ${joint} -> ${pm.label}`
                      )
                    }
                    className={`pro-snap rounded-[6px] text-[10px] font-medium ${
                      activePathMode === pm.id
                        ? pm.id === "curved"
                          ? "bg-[#D93842]/24 text-[#FF8F96]"
                          : "bg-[#2D2F36] text-[#F2F3F5]"
                        : "text-[#6E737F] hover:text-[#A0A4AE]"
                    }`}
                  >
                    {pm.label}
                  </button>
                ))}
              </div>

              {activePathMode === "curved" && (
                <div className="rounded-[8px] bg-[#111214] p-2 space-y-2">
                  <div className="grid grid-cols-4 gap-1">
                    {arcDirs.map((dir) => (
                      <button
                        key={dir.id}
                        type="button"
                        onClick={() =>
                          store.updateJointAtCurrentFrame(
                            joint,
                            { pathMode: "curved", arcDirection: dir.id, arcAmount: activeArcAmount },
                            `Arc ${joint} -> ${dir.label}`
                          )
                        }
                        className={`h-6 rounded-[6px] text-[9px] font-medium truncate px-1 transition-colors ${
                          activeArcDir === dir.id
                            ? "bg-[#D93842]/28 text-[#FF8F96]"
                            : "bg-[#222328] hover:bg-[#2D2F36] text-[#A0A4AE]"
                        }`}
                      >
                        {dir.label}
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-2 text-[10px] text-[#A0A4AE]">
                    <span className="w-14">{t.amplitudeLabel}</span>
                    <input
                      type="range"
                      min={0.1}
                      max={2.0}
                      step={0.05}
                      value={activeArcAmount}
                      style={{ "--pct": `${ampPct}%` } as React.CSSProperties}
                      onPointerDown={() => {
                        arcAmpDragging.current = true;
                        store.beginTransaction(`Arc Amplitude ${joint}`);
                      }}
                      onChange={(e) => {
                        const nextAmp = Number(e.target.value);
                        store.previewJointAtCurrentFrame(joint, {
                          pathMode: "curved",
                          arcDirection: activeArcDir,
                          arcAmount: nextAmp,
                        });
                      }}
                      onPointerUp={() => {
                        if (arcAmpDragging.current) {
                          arcAmpDragging.current = false;
                          store.commitTransaction();
                        }
                      }}
                      className="pro-slider flex-1"
                    />
                    <span className="w-9 text-right font-mono-tabular text-[#F2F3F5]">
                      {activeArcAmount.toFixed(2)}
                    </span>
                  </div>
                </div>
              )}
            </div>

            {/* Direct Non-Destructive Keyframe Simplification */}
            <div className="space-y-2 pt-3 border-t border-white/[0.07]">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-[#F2F3F5]">{t.simplifyBezierBtn}</span>
                <div className="bg-[#111214] rounded-[8px] p-[2px] flex items-center gap-0.5">
                  {(
                    [
                      ["bone", t.scopeBone],
                      ["clip", t.scopeClip],
                    ] as const
                  ).map(([sc, lbl]) => (
                    <button
                      key={sc}
                      type="button"
                      onClick={() => setAutoScope(sc)}
                      className={`px-2 h-5 rounded-[6px] text-[10px] font-medium ${
                        autoScope === sc ? "bg-[#2D2F36] text-[#F2F3F5]" : "text-[#6E737F] hover:text-[#A0A4AE]"
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                onClick={() => store.simplifyClipToBezier(autoScope === "bone" ? joint : undefined)}
                title={t.simplifyBezierTitle}
                className="pro-snap w-full h-7 px-3 rounded-[6px] bg-[#222328] hover:bg-[#2D2F36] text-[#F2F3F5] text-[11px] font-medium flex items-center justify-center gap-1.5"
              >
                <Sparkles className="w-3.5 h-3.5 text-[#52C168] shrink-0" />
                <span>{t.simplifyBezierBtn}</span>
              </button>
            </div>
          </>
        )}
      </div>

      {/* Compact Adaptive Keying Footer */}
      <div
        className={`shrink-0 border-t border-white/[0.08] bg-[#18191C] ${
          needsManualKeyHighlight ? "p-3" : "px-3 py-2"
        }`}
      >
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() => store.keyCurrentPose(false)}
            title={t.keyBoneTitle}
            className={`px-3 rounded-[8px] text-[11px] font-medium flex items-center justify-center gap-1.5 ${
              needsManualKeyHighlight
                ? "pro-btn-crimson h-8 text-white"
                : "pro-snap h-7 bg-[#222328] hover:bg-[#2D2F36] text-[#A0A4AE] hover:text-[#F2F3F5]"
            }`}
          >
            <KeyRound className="w-3.5 h-3.5" />
            <span>{t.keyBoneLabel}</span>
          </button>
          <button
            type="button"
            onClick={() => store.keyCurrentPose(true)}
            title={t.keyAllTitle}
            className={`pro-snap px-3 rounded-[8px] bg-[#222328] hover:bg-[#2D2F36] text-[11px] font-medium flex items-center justify-center ${
              needsManualKeyHighlight ? "h-8 text-[#F2F3F5]" : "h-7 text-[#A0A4AE] hover:text-[#F2F3F5]"
            }`}
          >
            <span>{t.keyAllLabel}</span>
          </button>
        </div>
      </div>
    </aside>
  );
}
