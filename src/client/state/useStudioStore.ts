import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { exportClipToLuau, exportClipToRbxmx, upsertClipPose } from "../../shared/exporters.js";
import {
  cloneKeyframe,
  deleteTrackKeyframes,
  duplicateTrackKeyframes,
  moveTrackKeyframes,
  mutateJointKeyframe,
  pasteTrackKeyframes,
  reconcileClipTopologyChange,
  resizeClipDuration,
  setClipLoop,
  setTrackKeyframeTangentHandle,
  setTrackKeyframeTangentMode,
  updateTrackCurveKeyValue,
} from "../../shared/keyframeOps.js";
import {
  type FloorConstraintAnchors,
  type MirrorScope,
  type PolishPreset,
  applyAutoShouldersToClip,
  applyHeadLookAtToClip,
  applyOverlapStagger,
  centerAndPlantFeet,
  clipsStructurallyEqual,
  completeMirrorCycleLR,
  computeBreakdownPose,
  createRestPose,
  delayArmsBehindShoulders,
  evaluateClipPose,
  evaluateFK,
  getNeckEyeOrigin,
  mirrorClipLR,
  mirrorPoseLR,
  polishAnimeClip,
  reattachLimbSockets,
  scaleClipDuration,
  sculptClipTrajectory,
  simplifyTrackToBezier,
  solveHeadLookAt,
  solveInteractiveFloorConstraint,
  solvePlantFeet,
  solveShoulderTwist,
  solveSmartHeadStabilize,
  stabilizeHeadAcrossClip,
  unwrapEulerNear,
} from "../../shared/kinematics.js";
import { round3 } from "../../shared/math3d.js";
import { advancePlaybackFrame, resolvePlayStartFrame } from "../../shared/playback.js";
import { R6_HIERARCHY_ORDER } from "../../shared/rigSchema.js";
import type {
  ArcDirection,
  BezierHandle2D,
  ClipHistoryOverview,
  ClipVersionEntry,
  EasingDirection,
  EasingStyle,
  JointName,
  Keyframe,
  PathMode,
  PoseValues,
  ProjectMeta,
  ProjectSummary,
  PropConfig,
  PropPresetId,
  RigClip,
  StudioProject,
  TangentMode,
  Vec3,
} from "../../shared/types.js";
import { createDefaultProp } from "../viewport/PropFactory.js";
import type { StudioLocale } from "./i18n.js";
import {
  type CameraSnapshot,
  type GizmoMode,
  type GizmoSpace,
  type PoseCompareMode,
  type SkinPreset,
  type StageOverlays,
  type UndoEntry,
  isSnapshotRoute,
  loadClipUndoHistory,
  loadStudioSession,
  saveClipUndoHistory,
  saveStudioSessionPatch,
} from "./sessionStorage.js";

export type { CameraSnapshot, GizmoMode, GizmoSpace, PoseCompareMode, SkinPreset, StageOverlays, UndoEntry };
export type CameraPreset = "threeQuarter" | "front" | "side" | "top" | "focus";

export interface ClipSummary {
  name: string;
  folder?: string;
  fps: number;
  durationFrames: number;
  loop: boolean;
  updatedAt?: string;
}

export interface KeyRef {
  joint: JointName;
  frame: number;
}

export interface ToastItem {
  id: string;
  message: string;
  tone?: "neutral" | "success" | "warn";
  actionLabel?: string;
  onAction?: () => void;
}

interface ClipboardData {
  kind: "keys" | "pose";
  anchorFrame: number;
  keys?: Array<{ joint: JointName; dt: number; kf: Keyframe }>;
  pose?: PoseValues;
}

function sameClipKeysSignature(a: RigClip, b: RigClip): boolean {
  return clipsStructurallyEqual(a, b);
}

export function useStudioStore() {
  const initialSession = useMemo(() => loadStudioSession(), []);

  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [activeProject, setActiveProject] = useState<ProjectMeta | null>(null);
  const activeProjectIdRef = useRef<string>("");
  const [clipsList, setClipsList] = useState<ClipSummary[]>([]);
  const [clip, setClip] = useState<RigClip>({
    version: 1,
    name: initialSession.activeClip || "",
    rig: "R6",
    fps: 60,
    durationFrames: 30,
    loop: false,
    tracks: {},
    markers: [],
  });
  const [frame, setFrameState] = useState<number>(0);
  const [playing, setPlayingState] = useState<boolean>(false);
  const [playbackSpeed, setPlaybackSpeedState] = useState<number>(initialSession.playbackSpeed);
  const [selectedJoint, setSelectedJointState] = useState<JointName>(initialSession.selectedJoint);
  const [gizmoMode, setGizmoModeState] = useState<GizmoMode>(initialSession.gizmoMode);
  const [gizmoSpace, setGizmoSpaceState] = useState<GizmoSpace>(initialSession.gizmoSpace);
  const [skin, setSkinState] = useState<SkinPreset>(initialSession.skin);
  const [overlays, setOverlaysState] = useState<StageOverlays>(initialSession.overlays);
  const [poseCompareMode, setPoseCompareModeState] = useState<PoseCompareMode>(initialSession.poseCompareMode);
  const [pinnedCompareFrame, setPinnedCompareFrame] = useState<number | null>(null);
  const [autoKey, setAutoKeyState] = useState<boolean>(initialSession.autoKey);
  const [floorLock, setFloorLockState] = useState<boolean>(initialSession.floorLock);
  const [pinFeet, setPinFeetState] = useState<boolean>(initialSession.pinFeet);
  const [stabilizeHead, setStabilizeHeadState] = useState<boolean>(initialSession.stabilizeHead);
  const [hipPivot, setHipPivotState] = useState<boolean>(initialSession.hipPivot);
  const [isolateArms, setIsolateArmsState] = useState<boolean>(initialSession.isolateArms);
  const [counterBalance, setCounterBalanceState] = useState<boolean>(initialSession.counterBalance);
  const [autoShoulder, setAutoShoulderState] = useState<boolean>(initialSession.autoShoulder);
  const [torsoControlPart, setTorsoControlPartState] = useState<"torso" | "shoulders">("torso");
  const [headLookAtEnabled, setHeadLookAtEnabledState] = useState<boolean>(false);
  const [headLookAtTarget, setHeadLookAtTargetState] = useState<Vec3>([0, 4.4, -4.5]);
  const [pinLeftHand, setPinLeftHandState] = useState<boolean>(false);
  const [pinRightHand, setPinRightHandState] = useState<boolean>(false);
  const [locale, setLocaleState] = useState<StudioLocale>(initialSession.locale);
  const [lockedJoints, setLockedJoints] = useState<Partial<Record<JointName, boolean>>>({});
  const [hiddenJoints, setHiddenJoints] = useState<Partial<Record<JointName, boolean>>>({});
  const [showInspector, setShowInspectorState] = useState<boolean>(initialSession.showInspector);
  const [showTimeline, setShowTimelineState] = useState<boolean>(initialSession.showTimeline);
  const [timelineMode, setTimelineModeState] = useState<"dope" | "curve">(initialSession.timelineMode);
  const [curveChannel, setCurveChannelState] = useState<"rot" | "pos">(initialSession.curveChannel);
  const [pxPerFrame, setPxPerFrameState] = useState<number>(initialSession.pxPerFrame);
  const [cameraSnapshot, setCameraSnapshotState] = useState<CameraSnapshot | null>(initialSession.camera);
  const [cameraPreset, setCameraPreset] = useState<{ preset: CameraPreset; seq: number }>({
    preset: "threeQuarter",
    seq: 0,
  });

  const [selectedKeys, setSelectedKeys] = useState<KeyRef[]>([]);
  const [scratchPose, setScratchPose] = useState<Partial<Record<JointName, { pos: Vec3; rotDeg: Vec3 }>> | null>(null);
  const [wsConnected, setWsConnected] = useState<boolean>(false);
  const [wsEverConnected, setWsEverConnected] = useState<boolean>(false);
  const [saveStatus, setSaveStatus] = useState<"saved" | "saving" | "offline">("saved");
  const [aiFlashAt, setAiFlashAt] = useState<number>(0);
  const [clipLoaded, setClipLoaded] = useState<boolean>(false);
  const [historySeq, setHistorySeq] = useState<number>(0);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const [historyOverview, setHistoryOverview] = useState<ClipHistoryOverview | null>(null);
  const [compareVersion, setCompareVersion] = useState<ClipVersionEntry | null>(null);
  const [customGlbUrls, setCustomGlbUrls] = useState<Record<string, string>>({});
  const [trailFalloff, setTrailFalloffState] = useState<number>(0);

  const undoStackRef = useRef<UndoEntry[]>([]);
  const redoStackRef = useRef<UndoEntry[]>([]);
  const clipboardRef = useRef<ClipboardData | null>(null);
  const txRef = useRef<{
    startEntry: UndoEntry;
    label: string;
    dirty: boolean;
    startPose: PoseValues;
    anchors: FloorConstraintAnchors;
    startScratch: Partial<Record<JointName, { pos: Vec3; rotDeg: Vec3 }>> | null;
  } | null>(null);
  const saveTimerRef = useRef<number | undefined>(undefined);
  const focusTimerRef = useRef<number | undefined>(undefined);
  const pendingSaveClipRef = useRef<RigClip | null>(null);
  const saveInFlightRef = useRef<boolean>(false);

  const clipRef = useRef<RigClip>(clip);
  const frameRef = useRef<number>(frame);
  const playingRef = useRef<boolean>(playing);
  const playbackSpeedRef = useRef<number>(playbackSpeed);
  const selectedJointRef = useRef<JointName>(selectedJoint);
  const gizmoModeRef = useRef<GizmoMode>(gizmoMode);
  const scratchPoseRef = useRef(scratchPose);
  const autoKeyRef = useRef<boolean>(autoKey);
  const floorLockRef = useRef<boolean>(floorLock);
  const pinFeetRef = useRef<boolean>(pinFeet);
  const stabilizeHeadRef = useRef<boolean>(stabilizeHead);
  const hipPivotRef = useRef<boolean>(hipPivot);
  const isolateArmsRef = useRef<boolean>(isolateArms);
  const counterBalanceRef = useRef<boolean>(counterBalance);
  const autoShoulderRef = useRef<boolean>(autoShoulder);
  const headLookAtEnabledRef = useRef<boolean>(headLookAtEnabled);
  const headLookAtTargetRef = useRef<Vec3>(headLookAtTarget);
  const pinLeftHandRef = useRef<boolean>(pinLeftHand);
  const pinRightHandRef = useRef<boolean>(pinRightHand);
  const lockedJointsRef = useRef<Partial<Record<JointName, boolean>>>(lockedJoints);
  const trailFalloffRef = useRef<number>(trailFalloff);

  clipRef.current = clip;
  gizmoModeRef.current = gizmoMode;
  frameRef.current = frame;
  playingRef.current = playing;
  playbackSpeedRef.current = playbackSpeed;
  selectedJointRef.current = selectedJoint;
  scratchPoseRef.current = scratchPose;
  autoKeyRef.current = autoKey;
  floorLockRef.current = floorLock;
  pinFeetRef.current = pinFeet;
  stabilizeHeadRef.current = stabilizeHead;
  hipPivotRef.current = hipPivot;
  isolateArmsRef.current = isolateArms;
  counterBalanceRef.current = counterBalance;
  autoShoulderRef.current = autoShoulder;
  headLookAtEnabledRef.current = headLookAtEnabled;
  headLookAtTargetRef.current = headLookAtTarget;
  pinLeftHandRef.current = pinLeftHand;
  pinRightHandRef.current = pinRightHand;
  lockedJointsRef.current = lockedJoints;
  trailFalloffRef.current = trailFalloff;

  const setTrailFalloff = useCallback((val: number) => {
    const clamped = Math.max(0, Math.min(8, Math.round(val)));
    trailFalloffRef.current = clamped;
    setTrailFalloffState(clamped);
  }, []);

  const pushToast = useCallback(
    (message: string, tone: ToastItem["tone"] = "neutral", action?: { label: string; onClick: () => void }) => {
      if (isSnapshotRoute()) return;
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setToasts((prev) => [
        ...prev.slice(-2),
        { id, message, tone, actionLabel: action?.label, onAction: action?.onClick },
      ]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 3200);
    },
    []
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  // Silent focus sync so daemon tracks active clip & frame across refreshes/restarts without flashing AI indicator
  const syncFocusToDaemon = useCallback((clipName: string, targetFrame: number, joint: JointName) => {
    if (isSnapshotRoute()) return;
    if (focusTimerRef.current) window.clearTimeout(focusTimerRef.current);
    focusTimerRef.current = window.setTimeout(() => {
      void fetch("/api/focus", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clip: clipName, frame: targetFrame, joint, silent: true }),
      }).catch(() => {});
    }, 180);
  }, []);

  // Persisted setters (keep synchronous refs up to date in the same event tick)
  const setFrameSilent = useCallback((clamped: number) => {
    const prev = frameRef.current;
    frameRef.current = clamped;
    if (clamped !== prev && scratchPoseRef.current !== null) {
      scratchPoseRef.current = null;
      setScratchPose(null);
    }
    setFrameState(clamped);
  }, []);

  const setFrame = useCallback(
    (nextOrUpdater: number | ((prev: number) => number)) => {
      const prev = frameRef.current;
      const raw = typeof nextOrUpdater === "function" ? nextOrUpdater(prev) : nextOrUpdater;
      const max = Math.max(0, clipRef.current.durationFrames);
      const clamped = Math.max(0, Math.min(max, Math.round(raw)));
      setFrameSilent(clamped);
      if (clamped !== prev) {
        const cname = clipRef.current.name;
        saveStudioSessionPatch({ frameByClip: { [cname]: clamped } });
        syncFocusToDaemon(cname, clamped, selectedJointRef.current);
      }
    },
    [setFrameSilent, syncFocusToDaemon]
  );

  const setPlaying = useCallback(
    (nextOrUpdater: boolean | ((prev: boolean) => boolean)) => {
      const target = typeof nextOrUpdater === "function" ? nextOrUpdater(playingRef.current) : nextOrUpdater;
      if (target) {
        const startFrame = resolvePlayStartFrame(
          frameRef.current,
          clipRef.current.durationFrames,
          playbackSpeedRef.current
        );
        if (startFrame === null) {
          playingRef.current = false;
          setPlayingState(false);
          return;
        }
        if (startFrame !== frameRef.current) {
          setFrameSilent(startFrame);
        }
        playingRef.current = true;
        setPlayingState(true);
      } else {
        const wasPlaying = playingRef.current;
        playingRef.current = false;
        setPlayingState(false);
        if (wasPlaying) {
          const cname = clipRef.current.name;
          const stoppedFrame = frameRef.current;
          saveStudioSessionPatch({ frameByClip: { [cname]: stoppedFrame } });
          syncFocusToDaemon(cname, stoppedFrame, selectedJointRef.current);
        }
      }
    },
    [setFrameSilent, syncFocusToDaemon]
  );

  const togglePlayback = useCallback(() => {
    setPlaying((p) => !p);
  }, [setPlaying]);

  const setSelectedJoint = useCallback(
    (joint: JointName) => {
      selectedJointRef.current = joint;
      setSelectedJointState(joint);
      if (joint !== "Torso") {
        setTorsoControlPartState("torso");
      }
      const isLimbOrHead = joint !== "HumanoidRootPart" && joint !== "Torso";
      if (isLimbOrHead && gizmoModeRef.current === "translate") {
        gizmoModeRef.current = "rotate";
        setGizmoModeState("rotate");
        saveStudioSessionPatch({ selectedJoint: joint, gizmoMode: "rotate" });
      } else {
        saveStudioSessionPatch({ selectedJoint: joint });
      }
      syncFocusToDaemon(clipRef.current.name, frameRef.current, joint);
    },
    [syncFocusToDaemon]
  );

  const setPlaybackSpeed = useCallback((speed: number) => {
    playbackSpeedRef.current = speed;
    setPlaybackSpeedState(speed);
    saveStudioSessionPatch({ playbackSpeed: speed });
  }, []);

  const setGizmoMode = useCallback((mode: GizmoMode) => {
    gizmoModeRef.current = mode;
    setGizmoModeState(mode);
    saveStudioSessionPatch({ gizmoMode: mode });
  }, []);

  const setGizmoSpace = useCallback((space: GizmoSpace) => {
    setGizmoSpaceState(space);
    saveStudioSessionPatch({ gizmoSpace: space });
  }, []);

  const setSkin = useCallback((nextSkin: SkinPreset) => {
    setSkinState(nextSkin);
    saveStudioSessionPatch({ skin: nextSkin });
  }, []);

  const setOverlays = useCallback((updater: StageOverlays | ((prev: StageOverlays) => StageOverlays)) => {
    setOverlaysState((prev) => {
      const next = typeof updater === "function" ? updater(prev) : updater;
      saveStudioSessionPatch({ overlays: next });
      return next;
    });
  }, []);

  const setPoseCompareMode = useCallback((mode: PoseCompareMode) => {
    setPoseCompareModeState(mode);
    saveStudioSessionPatch({ poseCompareMode: mode });
  }, []);

  const setAutoKey = useCallback((val: boolean | ((prev: boolean) => boolean)) => {
    setAutoKeyState((prev) => {
      const next = typeof val === "function" ? val(prev) : val;
      autoKeyRef.current = next;
      if (next) setScratchPose(null);
      saveStudioSessionPatch({ autoKey: next });
      return next;
    });
  }, []);

  const setFloorLock = useCallback((val: boolean | ((prev: boolean) => boolean)) => {
    setFloorLockState((prev) => {
      const next = typeof val === "function" ? val(prev) : val;
      floorLockRef.current = next;
      saveStudioSessionPatch({ floorLock: next });
      return next;
    });
  }, []);

  const setPinFeet = useCallback((val: boolean | ((prev: boolean) => boolean)) => {
    setPinFeetState((prev) => {
      const next = typeof val === "function" ? val(prev) : val;
      pinFeetRef.current = next;
      saveStudioSessionPatch({ pinFeet: next });
      return next;
    });
  }, []);

  const setStabilizeHead = useCallback((val: boolean | ((prev: boolean) => boolean)) => {
    setStabilizeHeadState((prev) => {
      const next = typeof val === "function" ? val(prev) : val;
      stabilizeHeadRef.current = next;
      saveStudioSessionPatch({ stabilizeHead: next });
      return next;
    });
  }, []);

  const setHipPivot = useCallback((val: boolean | ((prev: boolean) => boolean)) => {
    setHipPivotState((prev) => {
      const next = typeof val === "function" ? val(prev) : val;
      hipPivotRef.current = next;
      saveStudioSessionPatch({ hipPivot: next });
      return next;
    });
  }, []);

  const setIsolateArms = useCallback((val: boolean | ((prev: boolean) => boolean)) => {
    setIsolateArmsState((prev) => {
      const next = typeof val === "function" ? val(prev) : val;
      isolateArmsRef.current = next;
      saveStudioSessionPatch({ isolateArms: next });
      return next;
    });
  }, []);

  const setCounterBalance = useCallback((val: boolean | ((prev: boolean) => boolean)) => {
    setCounterBalanceState((prev) => {
      const next = typeof val === "function" ? val(prev) : val;
      counterBalanceRef.current = next;
      saveStudioSessionPatch({ counterBalance: next });
      return next;
    });
  }, []);

  const setAutoShoulder = useCallback((val: boolean | ((prev: boolean) => boolean)) => {
    setAutoShoulderState((prev) => {
      const next = typeof val === "function" ? val(prev) : val;
      autoShoulderRef.current = next;
      saveStudioSessionPatch({ autoShoulder: next });
      return next;
    });
  }, []);

  const setTorsoControlPart = useCallback((part: "torso" | "shoulders") => {
    setTorsoControlPartState(part);
    if (part === "shoulders") {
      selectedJointRef.current = "Torso";
      setSelectedJointState("Torso");
      gizmoModeRef.current = "rotate";
      setGizmoModeState("rotate");
      saveStudioSessionPatch({ selectedJoint: "Torso", gizmoMode: "rotate" });
    }
  }, []);

  const setPinLeftHand = useCallback((val: boolean | ((prev: boolean) => boolean)) => {
    setPinLeftHandState((prev) => {
      const next = typeof val === "function" ? val(prev) : val;
      pinLeftHandRef.current = next;
      return next;
    });
  }, []);

  const setPinRightHand = useCallback((val: boolean | ((prev: boolean) => boolean)) => {
    setPinRightHandState((prev) => {
      const next = typeof val === "function" ? val(prev) : val;
      pinRightHandRef.current = next;
      return next;
    });
  }, []);

  const setLocale = useCallback((nextLocale: StudioLocale) => {
    setLocaleState(nextLocale);
    saveStudioSessionPatch({ locale: nextLocale });
  }, []);

  const toggleJointLock = useCallback((joint: JointName) => {
    setLockedJoints((prev) => {
      const next = { ...prev, [joint]: !prev[joint] };
      lockedJointsRef.current = next;
      return next;
    });
  }, []);

  const toggleJointHidden = useCallback((joint: JointName) => {
    setHiddenJoints((prev) => ({ ...prev, [joint]: !prev[joint] }));
  }, []);

  const setShowInspector = useCallback((val: boolean | ((prev: boolean) => boolean)) => {
    setShowInspectorState((prev) => {
      const next = typeof val === "function" ? val(prev) : val;
      saveStudioSessionPatch({ showInspector: next });
      return next;
    });
  }, []);

  const setShowTimeline = useCallback((val: boolean | ((prev: boolean) => boolean)) => {
    setShowTimelineState((prev) => {
      const next = typeof val === "function" ? val(prev) : val;
      saveStudioSessionPatch({ showTimeline: next });
      return next;
    });
  }, []);

  const setTimelineMode = useCallback((mode: "dope" | "curve") => {
    setTimelineModeState(mode);
    saveStudioSessionPatch({ timelineMode: mode });
  }, []);

  const setCurveChannel = useCallback((channel: "rot" | "pos") => {
    setCurveChannelState(channel);
    saveStudioSessionPatch({ curveChannel: channel });
  }, []);

  const setPxPerFrame = useCallback((updater: number | ((prev: number) => number)) => {
    setPxPerFrameState((prev) => {
      const raw = typeof updater === "function" ? updater(prev) : updater;
      const clamped = Math.max(4, Math.min(48, Math.round(raw)));
      saveStudioSessionPatch({ pxPerFrame: clamped });
      return clamped;
    });
  }, []);

  const saveCameraSnapshot = useCallback((cam: CameraSnapshot) => {
    setCameraSnapshotState(cam);
    saveStudioSessionPatch({ camera: cam });
  }, []);

  const loadClipHistory = useCallback(async (clipName: string) => {
    if (isSnapshotRoute()) return;
    try {
      const res = await fetch(`/api/clips/${encodeURIComponent(clipName)}/versions`);
      if (!res.ok) return;
      const data = (await res.json()) as ClipHistoryOverview;
      setHistoryOverview(data);

      const session = loadStudioSession();
      const compareId = session.compareVersionByClip[clipName];
      if (compareId) {
        const vRes = await fetch(`/api/clips/${encodeURIComponent(clipName)}/versions/${encodeURIComponent(compareId)}`);
        if (vRes.ok) {
          const vData = (await vRes.json()) as { version: ClipVersionEntry };
          setCompareVersion(vData.version);
        } else {
          setCompareVersion(null);
        }
      } else {
        setCompareVersion(null);
      }
    } catch {
      // Offline mode gracefully skips version fetch
    }
  }, []);

  const fetchClip = useCallback(
    async (name: string, opts?: { preserveFrame?: number }): Promise<boolean> => {
      if (!name) {
        const empty: RigClip = {
          version: 1,
          name: "",
          rig: "R6",
          fps: 60,
          durationFrames: 30,
          loop: false,
          tracks: {},
          markers: [],
        };
        setPlaying(false);
        clipRef.current = empty;
        setClip(empty);
        setClipLoaded(true);
        setScratchPose(null);
        setSelectedKeys([]);
        setHistoryOverview(null);
        setCompareVersion(null);
        frameRef.current = 0;
        setFrameState(0);
        return true;
      }
      const res = await fetch(`/api/clips/${encodeURIComponent(name)}`);
      if (!res.ok) return false;
      const data = (await res.json()) as { clip: RigClip };
      setPlaying(false);
      clipRef.current = data.clip;
      setClip(data.clip);
      setClipLoaded(true);
      setScratchPose(null);
      setSelectedKeys([]);
      setPinnedCompareFrame(null);

      const session = loadStudioSession();
      const targetFrame =
        typeof opts?.preserveFrame === "number"
          ? opts.preserveFrame
          : session.frameByClip[data.clip.name] ?? 0;
      const clamped = Math.max(0, Math.min(data.clip.durationFrames, targetFrame));
      frameRef.current = clamped;
      setFrameState(clamped);

      saveStudioSessionPatch({
        activeProject: activeProjectIdRef.current || undefined,
        activeClip: data.clip.name,
        frameByClip: { [data.clip.name]: clamped },
      });
      syncFocusToDaemon(data.clip.name, clamped, selectedJointRef.current);

      const histKey = activeProjectIdRef.current ? `${activeProjectIdRef.current}::${data.clip.name}` : data.clip.name;
      const hist = await loadClipUndoHistory(histKey);
      undoStackRef.current = hist.undo;
      redoStackRef.current = hist.redo;
      setHistorySeq((n) => n + 1);

      void loadClipHistory(data.clip.name);
      return true;
    },
    [loadClipHistory, setPlaying, syncFocusToDaemon]
  );

  const refreshClipsList = useCallback(
    async (listOnly = false) => {
      const res = await fetch("/api/clips");
      if (!res.ok) return;
      let data = (await res.json()) as {
        project?: ProjectMeta | null;
        projects?: ProjectSummary[];
        clips: ClipSummary[];
        focus?: { clip?: string; frame?: number; joint?: JointName };
      };

      const urlClip = new URLSearchParams(window.location.search).get("clip");
      const urlProject = new URLSearchParams(window.location.search).get("project");
      const session = loadStudioSession();

      if (!listOnly && !urlClip) {
        const wantProject = urlProject || (!isSnapshotRoute() ? session.activeProject : undefined);
        if (
          wantProject &&
          data.projects?.some((p) => p.id === wantProject) &&
          data.project?.id !== wantProject
        ) {
          const swRes = await fetch("/api/projects/active", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ projectId: wantProject }),
          });
          if (swRes.ok) {
            const swData = (await swRes.json()) as {
              activeProject?: ProjectMeta;
              projects?: ProjectSummary[];
              clips: ClipSummary[];
              focus?: { clip?: string; frame?: number; joint?: JointName };
            };
            data = {
              project: swData.activeProject ?? data.project,
              projects: swData.projects ?? data.projects,
              clips: swData.clips,
              focus: swData.focus,
            };
          }
        }
      }

      if (data.projects) setProjects(data.projects);
      if (data.project) {
        setActiveProject(data.project);
        activeProjectIdRef.current = data.project.id;
        saveStudioSessionPatch({ activeProject: data.project.id });
      }
      setClipsList(data.clips);
      if (listOnly) return;

      const sessionClipValid =
        !isSnapshotRoute() &&
        session.activeClip &&
        data.clips.some((c) => c.name === session.activeClip)
          ? session.activeClip
          : undefined;
      const targetName = urlClip || sessionClipValid || data.focus?.clip || data.clips[0]?.name || "";

      let ok = false;
      if (targetName) {
        const preferredFrame = urlClip
          ? 0
          : session.frameByClip[targetName] ??
            (targetName === data.focus?.clip && typeof data.focus?.frame === "number" ? data.focus.frame : 0);
        ok = await fetchClip(targetName, { preserveFrame: preferredFrame });
      } else {
        await fetchClip("", { preserveFrame: 0 });
      }
      if (!ok && data.clips[0]?.name && data.clips[0].name !== targetName) {
        await fetchClip(data.clips[0].name, { preserveFrame: 0 });
      }
    },
    [fetchClip]
  );

  useEffect(() => {
    void refreshClipsList();
  }, [refreshClipsList]);

  // Real-time WebSocket live sync with MCP / CLI / Daemon
  useEffect(() => {
    let closed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | undefined;

    const connect = () => {
      if (closed) return;
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      const host = window.location.host;
      ws = new WebSocket(`${proto}//${host}/ws`);

      ws.onopen = () => {
        setWsConnected(true);
        setWsEverConnected(true);
      };
      ws.onclose = () => {
        setWsConnected(false);
        if (!closed) reconnectTimer = window.setTimeout(connect, 1500);
      };
      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(String(evt.data)) as {
            type: string;
            clip?: RigClip;
            focusFrame?: number;
            source?: string;
            frame?: number;
            joint?: JointName;
            play?: boolean;
          };
          if (msg.type === "clip_updated" && msg.clip) {
            if (msg.source !== "ui") {
              clipRef.current = msg.clip;
              setClip(msg.clip);
              setAiFlashAt(Date.now());
              setClipsList((prev) =>
                prev.some((c) => c.name === msg.clip!.name)
                  ? prev.map((c) =>
                      c.name === msg.clip!.name
                        ? {
                            name: msg.clip!.name,
                            folder: msg.clip!.folder,
                            fps: msg.clip!.fps,
                            durationFrames: msg.clip!.durationFrames,
                            loop: msg.clip!.loop,
                          }
                        : c
                    )
                  : [
                      ...prev,
                      {
                        name: msg.clip!.name,
                        folder: msg.clip!.folder,
                        fps: msg.clip!.fps,
                        durationFrames: msg.clip!.durationFrames,
                        loop: msg.clip!.loop,
                      },
                    ]
              );
              void loadClipHistory(msg.clip.name);
            }
            if (typeof msg.focusFrame === "number") {
              setPlaying(false);
              setFrame(msg.focusFrame);
            }
          } else if (msg.type === "clip_list_changed") {
            void refreshClipsList(true);
          } else if (msg.type === "project_changed") {
            const pMsg = msg as unknown as {
              project?: ProjectMeta | null;
              projects?: ProjectSummary[];
              clips?: ClipSummary[];
              focus?: { clip?: string; frame?: number };
            };
            if (pMsg.projects) setProjects(pMsg.projects);
            if (pMsg.project) {
              setActiveProject(pMsg.project);
              const changedProject = activeProjectIdRef.current && activeProjectIdRef.current !== pMsg.project.id;
              activeProjectIdRef.current = pMsg.project.id;
              saveStudioSessionPatch({ activeProject: pMsg.project.id });
              if (pMsg.clips) setClipsList(pMsg.clips);
              if (changedProject) {
                const target = pMsg.focus?.clip || pMsg.clips?.[0]?.name || "";
                void fetchClip(target, { preserveFrame: pMsg.focus?.frame ?? 0 });
              } else if (pMsg.clips && !pMsg.clips.some((c) => c.name === clipRef.current.name)) {
                const target = pMsg.focus?.clip || pMsg.clips[0]?.name || "";
                void fetchClip(target, { preserveFrame: 0 });
              }
            }
          } else if (msg.type === "focus") {
            if (typeof msg.frame === "number") setFrame(msg.frame);
            if (msg.joint) setSelectedJoint(msg.joint);
            if (typeof msg.play === "boolean") setPlaying(msg.play);
            setAiFlashAt(Date.now());
          }
        } catch {
          // Ignore invalid socket frame
        }
      };
    };

    connect();
    return () => {
      closed = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [loadClipHistory, refreshClipsList, setFrame, setPlaying, setSelectedJoint]);

  // Playback RAF loop locked to clip FPS (supports negative speed for reverse shuttle!)
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    let acc = 0;

    const tick = (now: number) => {
      if (!playingRef.current) return;
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const spd = playbackSpeedRef.current;
      const absSpeed = Math.max(0.1, Math.abs(spd));
      const dir = spd < 0 ? -1 : 1;
      const frameTime = 1 / Math.max(1, clipRef.current.fps * absSpeed);
      acc += dt;
      if (acc >= frameTime) {
        const steps = Math.floor(acc / frameTime) * dir;
        acc -= Math.abs(steps) * frameTime;
        const stepRes = advancePlaybackFrame(
          frameRef.current,
          steps,
          clipRef.current.durationFrames,
          clipRef.current.loop
        );
        setFrameSilent(stepRes.frame);
        if (stepRes.reachedEnd) {
          setPlaying(false);
          return;
        }
      }
      if (playingRef.current) {
        raf = requestAnimationFrame(tick);
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, setFrameSilent, setPlaying]);

  // Queued non-blocking background server persistence (zero mid-drag PUT flooding)
  const flushServerSave = useCallback(async (targetClip: RigClip) => {
    if (!targetClip.name) return;
    pendingSaveClipRef.current = targetClip;
    if (saveInFlightRef.current) return;
    saveInFlightRef.current = true;
    setSaveStatus("saving");
    try {
      while (pendingSaveClipRef.current) {
        const nextToWrite = pendingSaveClipRef.current;
        pendingSaveClipRef.current = null;
        try {
          const res = await fetch(`/api/clips/${encodeURIComponent(nextToWrite.name)}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              ...nextToWrite,
              focusFrame: frameRef.current,
              focusJoint: selectedJointRef.current,
              skipFocusBroadcast: true,
              source: "ui",
            }),
          });
          if (res.ok) {
            const payload = (await res.json()) as { autoVersionCreated?: boolean };
            setSaveStatus("saved");
            if (payload.autoVersionCreated) {
              void loadClipHistory(nextToWrite.name);
            }
          } else {
            setSaveStatus("offline");
          }
        } catch {
          setSaveStatus("offline");
        }
      }
    } finally {
      saveInFlightRef.current = false;
    }
  }, [loadClipHistory]);

  const scheduleServerSave = useCallback(
    (nextClip: RigClip, immediate = false) => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      if (immediate) {
        void flushServerSave(nextClip);
        return;
      }
      setSaveStatus("saving");
      saveTimerRef.current = window.setTimeout(() => {
        void flushServerSave(nextClip);
      }, 90);
    },
    [flushServerSave]
  );

  // Atomic commit (1 undo entry + IndexedDB persistence + queued background save)
  const commitClipChange = useCallback(
    (nextClip: RigClip, label = "Edit Pose", recordUndo = true) => {
      const prevClip = clipRef.current;
      if (recordUndo && !sameClipKeysSignature(prevClip, nextClip)) {
        const entry: UndoEntry = {
          clip: prevClip,
          label,
          frame: frameRef.current,
          selectedJoint: selectedJointRef.current,
          timestamp: Date.now(),
        };
        undoStackRef.current = [...undoStackRef.current.slice(-59), entry];
        redoStackRef.current = [];
        setHistorySeq((n) => n + 1);
        void saveClipUndoHistory(nextClip.name, undoStackRef.current, redoStackRef.current);
      }
      clipRef.current = nextClip;
      setClip(nextClip);
      scheduleServerSave(nextClip, true);
    },
    [scheduleServerSave]
  );

  // Transaction engine for continuous drags (Gizmo, ScrubNumber, Dope Sheet, Curve Editor)
  const beginTransaction = useCallback((label: string) => {
    if (txRef.current) return;
    const evalPose = evaluateClipPose(clipRef.current, frameRef.current);
    const scratchNow = scratchPoseRef.current;
    const startPose = { ...evalPose };
    if (scratchNow) {
      for (const j of R6_HIERARCHY_ORDER) {
        if (scratchNow[j]) startPose[j] = { pos: [...scratchNow[j]!.pos], rotDeg: [...scratchNow[j]!.rotDeg] };
      }
    }
    const startFk = evaluateFK(startPose);
    const yawOf = (leg: "Left Leg" | "Right Leg") => {
      const f = startFk[leg].forward;
      return Math.hypot(f[0], f[2]) > 0.2 ? (Math.atan2(-f[0], -f[2]) * 180) / Math.PI : 0;
    };
    txRef.current = {
      label,
      dirty: false,
      startPose,
      startScratch: scratchNow ? { ...scratchNow } : null,
      anchors: {
        leftTip: [...startFk["Left Leg"].tipWorld] as Vec3,
        rightTip: [...startFk["Right Leg"].tipWorld] as Vec3,
        leftYawDeg: yawOf("Left Leg"),
        rightYawDeg: yawOf("Right Leg"),
        leftHandTip: [...startFk["Left Arm"].tipWorld] as Vec3,
        rightHandTip: [...startFk["Right Arm"].tipWorld] as Vec3,
      },
      startEntry: {
        clip: clipRef.current,
        label,
        frame: frameRef.current,
        selectedJoint: selectedJointRef.current,
        timestamp: Date.now(),
      },
    };
  }, []);

  const previewClip = useCallback((nextClip: RigClip) => {
    if (txRef.current) {
      txRef.current.dirty = true;
    }
    clipRef.current = nextClip;
    setClip(nextClip);
  }, []);

  const commitTransaction = useCallback(
    (overrideLabel?: string) => {
      const tx = txRef.current;
      txRef.current = null;
      if (!tx || !tx.dirty) return;
      const latest = clipRef.current;
      if (sameClipKeysSignature(tx.startEntry.clip, latest)) return;

      const finalEntry: UndoEntry = {
        ...tx.startEntry,
        label: overrideLabel ?? tx.label,
      };
      undoStackRef.current = [...undoStackRef.current.slice(-59), finalEntry];
      redoStackRef.current = [];
      setHistorySeq((n) => n + 1);
      void saveClipUndoHistory(latest.name, undoStackRef.current, redoStackRef.current);
      scheduleServerSave(latest, false);
    },
    [scheduleServerSave]
  );

  const cancelTransaction = useCallback(() => {
    const tx = txRef.current;
    txRef.current = null;
    if (!tx) return;
    setScratchPose(tx.startScratch);
    scratchPoseRef.current = tx.startScratch;
    if (!tx.dirty) return;
    clipRef.current = tx.startEntry.clip;
    setClip(tx.startEntry.clip);
    setFrameState(tx.startEntry.frame);
    setSelectedJointState(tx.startEntry.selectedJoint);
  }, []);

  const getLatestClip = useCallback(() => clipRef.current, []);
  const getLatestFrame = useCallback(() => frameRef.current, []);
  const getLatestPose = useCallback((): PoseValues => {
    const evaluated = evaluateClipPose(clipRef.current, frameRef.current);
    const scratch = scratchPoseRef.current;
    if (!scratch) return evaluated;
    const merged = { ...evaluated };
    for (const j of R6_HIERARCHY_ORDER) {
      if (scratch[j]) merged[j] = { pos: [...scratch[j]!.pos], rotDeg: [...scratch[j]!.rotDeg] };
    }
    return merged;
  }, []);

  const currentPose = useMemo((): PoseValues => {
    const evaluated = evaluateClipPose(clip, frame);
    if (!scratchPose) return evaluated;
    const merged = { ...evaluated };
    for (const j of R6_HIERARCHY_ORDER) {
      if (scratchPose[j]) {
        merged[j] = { pos: [...scratchPose[j]!.pos], rotDeg: [...scratchPose[j]!.rotDeg] };
      }
    }
    return merged;
  }, [clip, frame, scratchPose]);

  const currentFK = useMemo(() => evaluateFK(currentPose), [currentPose]);

  const currentKeyframe = useMemo(() => {
    const list = clip.tracks[selectedJoint];
    return list?.find((k) => k.frame === frame) ?? null;
  }, [clip.tracks, selectedJoint, frame]);

  const mutateJointPatch = useCallback(
    (
      curr: RigClip,
      joint: JointName,
      targetFrame: number,
      patch: {
        pos?: Vec3;
        rotDeg?: Vec3;
        easing?: EasingStyle;
        direction?: EasingDirection;
        pathMode?: PathMode;
        arcDirection?: ArcDirection;
        arcAmount?: number;
      }
    ): RigClip => mutateJointKeyframe(curr, joint, targetFrame, patch),
    []
  );

  const applyConstrainedJointDelta = useCallback(
    (
      joint: JointName,
      patch: {
        pos?: Vec3;
        rotDeg?: Vec3;
        easing?: EasingStyle;
        direction?: EasingDirection;
        pathMode?: PathMode;
        arcDirection?: ArcDirection;
        arcAmount?: number;
      },
      previewOnly: boolean,
      label?: string,
      pushUndo = true,
      rigOpts?: { isolateArms?: boolean }
    ) => {
      const f = frameRef.current;
      const tx = txRef.current;
      if (lockedJointsRef.current[joint] && (patch.pos || patch.rotDeg)) {
        if (!previewOnly) pushToast(`${joint} está bloqueado`, "warn");
        return;
      }

      const isAutoShoulderEdit =
        (joint === "Left Arm" || joint === "Right Arm") &&
        autoShoulderRef.current &&
        Boolean(patch.rotDeg) &&
        !patch.pos;

      const isFloorAffected =
        isAutoShoulderEdit ||
        (floorLockRef.current &&
          Boolean(patch.pos || patch.rotDeg) &&
          (joint === "Torso" || joint === "HumanoidRootPart" || joint === "Left Leg" || joint === "Right Leg"));

      if (isFloorAffected) {
        const baseClip = tx && previewOnly ? tx.startEntry.clip : clipRef.current;
        const basePose = tx && previewOnly ? tx.startPose : getLatestPose();
        const mergedPatch = {
          ...(patch.pos !== undefined ? { pos: patch.pos } : {}),
          ...(patch.rotDeg !== undefined ? { rotDeg: patch.rotDeg } : {}),
        };
        const solvedPose = solveInteractiveFloorConstraint(basePose, joint, mergedPatch, tx?.anchors, {
          floorY: 0,
          pinFeet: pinFeetRef.current,
          stabilizeHead: stabilizeHeadRef.current,
          hipPivot: hipPivotRef.current,
          isolateArms: rigOpts?.isolateArms ?? isolateArmsRef.current,
          lockedJoints: lockedJointsRef.current,
          headLookAtTarget: headLookAtEnabledRef.current ? headLookAtTargetRef.current : null,
          pinLeftHand: pinLeftHandRef.current,
          pinRightHand: pinRightHandRef.current,
          counterBalance: counterBalanceRef.current,
          autoShoulder: autoShoulderRef.current,
          autoArmClearance: true,
        });
        const touched: JointName[] = [joint];
        for (const comp of R6_HIERARCHY_ORDER) {
          if (comp === joint || lockedJointsRef.current[comp]) continue;
          const changedPos = [0, 1, 2].some(
            (k) => Math.abs(solvedPose[comp].pos[k] - basePose[comp].pos[k]) > 1e-4
          );
          const changedRot = [0, 1, 2].some(
            (k) => Math.abs(solvedPose[comp].rotDeg[k] - basePose[comp].rotDeg[k]) > 1e-3
          );
          if (changedPos || changedRot) touched.push(comp);
        }

        const hasTimingOrPathPatch = Boolean(
          patch.easing || patch.direction || patch.pathMode || patch.arcDirection || patch.arcAmount !== undefined
        );
        const shouldWriteClip =
          autoKeyRef.current ||
          (baseClip.tracks[joint] ?? []).some((k) => k.frame === f) ||
          hasTimingOrPathPatch;

        if (!shouldWriteClip) {
          setScratchPose((prev) => {
            const next = { ...(tx && previewOnly ? tx.startScratch ?? {} : prev ?? {}) };
            for (const j of touched) {
              next[j] = { pos: [...solvedPose[j].pos], rotDeg: [...solvedPose[j].rotDeg] };
            }
            scratchPoseRef.current = next;
            return next;
          });
          return;
        }

        let nextClip = baseClip;
        for (const j of touched) {
          nextClip = mutateJointPatch(nextClip, j, f, {
            pos: [...solvedPose[j].pos],
            rotDeg: [...solvedPose[j].rotDeg],
            ...(j === joint && patch.easing ? { easing: patch.easing } : {}),
            ...(j === joint && patch.direction ? { direction: patch.direction } : {}),
            ...(j === joint && patch.pathMode ? { pathMode: patch.pathMode } : {}),
            ...(j === joint && patch.arcDirection ? { arcDirection: patch.arcDirection } : {}),
            ...(j === joint && patch.arcAmount !== undefined ? { arcAmount: patch.arcAmount } : {}),
          });
        }
        if (previewOnly || tx) {
          previewClip(nextClip);
        } else {
          commitClipChange(nextClip, label ?? `Edit ${joint} (Smart Rig)`, pushUndo);
        }
        return;
      }

      const curr = clipRef.current;
      const hasTimingOrPathPatch = Boolean(
        patch.easing || patch.direction || patch.pathMode || patch.arcDirection || patch.arcAmount !== undefined
      );
      const isSmartHeadDriven =
        !isFloorAffected &&
        (joint === "Torso" || joint === "HumanoidRootPart") &&
        Boolean(patch.pos || patch.rotDeg) &&
        !lockedJointsRef.current.Head &&
        (headLookAtEnabledRef.current || stabilizeHeadRef.current);

      if (isSmartHeadDriven) {
        const baseClip = tx && previewOnly ? tx.startEntry.clip : curr;
        const basePose = tx && previewOnly ? tx.startPose : getLatestPose();
        const baseFk = evaluateFK(basePose);
        const solvedPose = {
          ...basePose,
          [joint]: {
            pos: patch.pos ? [...patch.pos] : [...basePose[joint].pos],
            rotDeg: patch.rotDeg ? [...patch.rotDeg] : [...basePose[joint].rotDeg],
          },
        };
        if (headLookAtEnabledRef.current) {
          solvedPose.Head = {
            ...solvedPose.Head,
            rotDeg: round3(unwrapEulerNear(solveHeadLookAt(solvedPose, headLookAtTargetRef.current), basePose.Head.rotDeg), 2),
          };
        } else if (stabilizeHeadRef.current) {
          const afterFk = evaluateFK(solvedPose);
          solvedPose.Head = {
            ...solvedPose.Head,
            rotDeg: solveSmartHeadStabilize(
              baseFk.Head.rotationQuat,
              afterFk.Torso.rotationQuat,
              basePose.Head.rotDeg
            ),
          };
        }

        const shouldWriteClip =
          autoKeyRef.current || (baseClip.tracks[joint] ?? []).some((k) => k.frame === f) || hasTimingOrPathPatch;
        if (!shouldWriteClip) {
          setScratchPose((prev) => {
            const next = { ...(tx && previewOnly ? tx.startScratch ?? {} : prev ?? {}) };
            next[joint] = { pos: [...solvedPose[joint].pos], rotDeg: [...solvedPose[joint].rotDeg] };
            next.Head = { pos: [...solvedPose.Head.pos], rotDeg: [...solvedPose.Head.rotDeg] };
            scratchPoseRef.current = next;
            return next;
          });
          return;
        }

        let nextClip = mutateJointPatch(baseClip, joint, f, {
          pos: [...solvedPose[joint].pos],
          rotDeg: [...solvedPose[joint].rotDeg],
          ...(patch.easing ? { easing: patch.easing } : {}),
          ...(patch.direction ? { direction: patch.direction } : {}),
          ...(patch.pathMode ? { pathMode: patch.pathMode } : {}),
          ...(patch.arcDirection ? { arcDirection: patch.arcDirection } : {}),
          ...(patch.arcAmount !== undefined ? { arcAmount: patch.arcAmount } : {}),
        });
        nextClip = mutateJointPatch(nextClip, "Head", f, {
          pos: [...solvedPose.Head.pos],
          rotDeg: [...solvedPose.Head.rotDeg],
        });
        if (previewOnly || tx) previewClip(nextClip);
        else commitClipChange(nextClip, label ?? `Edit ${joint} (Smart Head)`, pushUndo);
        return;
      }

      const hasExisting = (curr.tracks[joint] ?? []).some((k) => k.frame === f);
      if (!autoKeyRef.current && !hasExisting && !hasTimingOrPathPatch && (patch.pos || patch.rotDeg)) {
        const base = evaluateClipPose(curr, f)[joint];
        setScratchPose((prev) => {
          const prevVal = prev?.[joint] ?? base;
          const next = {
            ...(prev ?? {}),
            [joint]: {
              pos: patch.pos ?? prevVal.pos,
              rotDeg: patch.rotDeg ?? prevVal.rotDeg,
            },
          };
          scratchPoseRef.current = next;
          return next;
        });
        return;
      }

      const nextClip = mutateJointPatch(curr, joint, f, patch);
      if (previewOnly || tx) {
        previewClip(nextClip);
      } else {
        commitClipChange(nextClip, label ?? `Edit ${joint}`, pushUndo);
      }
    },
    [commitClipChange, getLatestPose, mutateJointPatch, previewClip]
  );

  // Preview variant (used mid-drag inside an active transaction — zero Undo/HTTP spam!)
  const previewJointAtCurrentFrame = useCallback(
    (
      joint: JointName,
      patch: {
        pos?: Vec3;
        rotDeg?: Vec3;
        easing?: EasingStyle;
        direction?: EasingDirection;
        pathMode?: PathMode;
        arcDirection?: ArcDirection;
        arcAmount?: number;
      },
      rigOpts?: { isolateArms?: boolean }
    ) => {
      applyConstrainedJointDelta(joint, patch, true, undefined, true, rigOpts);
    },
    [applyConstrainedJointDelta]
  );

  const updateJointAtFrame = useCallback(
    (
      joint: JointName,
      targetFrame: number,
      patch: {
        pos?: Vec3;
        rotDeg?: Vec3;
        easing?: EasingStyle;
        direction?: EasingDirection;
        pathMode?: PathMode;
        arcDirection?: ArcDirection;
        arcAmount?: number;
      },
      label = `Edit ${joint}`,
      pushUndo = true
    ) => {
      const nextClip = mutateJointPatch(clipRef.current, joint, targetFrame, patch);
      if (txRef.current) {
        previewClip(nextClip);
        return;
      }
      commitClipChange(nextClip, label, pushUndo);
    },
    [commitClipChange, mutateJointPatch, previewClip]
  );

  const updateCurveKeyValue = useCallback(
    (
      joint: JointName,
      targetFrame: number,
      channel: "rot" | "pos",
      axis: 0 | 1 | 2,
      nextValue: number,
      label?: string,
      pushUndo = true
    ) => {
      const nextClip = updateTrackCurveKeyValue(clipRef.current, joint, targetFrame, channel, axis, nextValue);
      if (nextClip === clipRef.current) return;
      if (txRef.current) {
        previewClip(nextClip);
        return;
      }
      commitClipChange(nextClip, label ?? `Curve ${joint}`, pushUndo);
    },
    [commitClipChange, previewClip]
  );

  const updateJointAtCurrentFrame = useCallback(
    (
      joint: JointName,
      patch: {
        pos?: Vec3;
        rotDeg?: Vec3;
        easing?: EasingStyle;
        direction?: EasingDirection;
        pathMode?: PathMode;
        arcDirection?: ArcDirection;
        arcAmount?: number;
      },
      label?: string,
      pushUndo = true
    ) => {
      applyConstrainedJointDelta(joint, patch, false, label, pushUndo);
    },
    [applyConstrainedJointDelta]
  );

  const keyCurrentPose = useCallback(
    (allJoints: boolean, overrideFrame?: number, overrideJoint?: JointName) => {
      const curr = clipRef.current;
      const f =
        typeof overrideFrame === "number"
          ? Math.max(0, Math.min(curr.durationFrames, Math.round(overrideFrame)))
          : frameRef.current;
      const evaluated = evaluateClipPose(curr, f);
      const scratch = f === frameRef.current ? scratchPoseRef.current : null;
      const poseNow = { ...evaluated };
      if (scratch) {
        for (const jointName of R6_HIERARCHY_ORDER) {
          if (scratch[jointName]) {
            poseNow[jointName] = {
              pos: [...scratch[jointName]!.pos],
              rotDeg: [...scratch[jointName]!.rotDeg],
            };
          }
        }
      }

      if (allJoints) {
        scratchPoseRef.current = null;
        setScratchPose(null);
        commitClipChange(upsertClipPose(curr, f, poseNow), `Key All @ f${f}`);
        pushToast(`Keyed all 7 bones @ f${f}`, "success");
      } else {
        const j = overrideJoint ?? selectedJointRef.current;
        const jointsToKey: JointName[] = [j];
        if (
          (j === "Torso" || j === "Left Arm" || j === "Right Arm" || j === "Left Leg" || j === "Right Leg") &&
          scratch
        ) {
          for (const comp of ["Torso", "Left Leg", "Right Leg", "Head", "Left Arm", "Right Arm"] as const) {
            if (comp !== j && scratch[comp] && !lockedJointsRef.current[comp]) {
              jointsToKey.push(comp);
            }
          }
        }

        setScratchPose((prev) => {
          if (!prev) return null;
          const next = { ...prev };
          for (const keyed of jointsToKey) delete next[keyed];
          const cleaned = Object.keys(next).length > 0 ? next : null;
          scratchPoseRef.current = cleaned;
          return cleaned;
        });

        let nextClip = curr;
        for (const target of jointsToKey) {
          nextClip = mutateJointPatch(nextClip, target, f, {
            pos: [...poseNow[target].pos],
            rotDeg: [...poseNow[target].rotDeg],
          });
        }
        commitClipChange(nextClip, jointsToKey.length > 1 ? `Key ${j} + Rig @ f${f}` : `Key ${j} @ f${f}`);
        pushToast(jointsToKey.length > 1 ? `Keyed ${j} + Rig @ f${f}` : `Keyed ${j} @ f${f}`, "success");
      }
    },
    [commitClipChange, mutateJointPatch, pushToast]
  );

  const deleteKeyframeAt = useCallback(
    (joint: JointName, targetFrame: number) => {
      const curr = clipRef.current;
      const nextClip = deleteTrackKeyframes(curr, [{ joint, frame: targetFrame }]);
      if (nextClip === curr) return;
      setSelectedKeys((prev) => prev.filter((k) => !(k.joint === joint && k.frame === targetFrame)));
      if (targetFrame === frameRef.current && scratchPoseRef.current?.[joint]) {
        setScratchPose((prev) => {
          if (!prev?.[joint]) return prev;
          const next = { ...prev };
          delete next[joint];
          const cleaned = Object.keys(next).length > 0 ? next : null;
          scratchPoseRef.current = cleaned;
          return cleaned;
        });
      }
      commitClipChange(nextClip, `Delete ${joint} @ f${targetFrame}`);
    },
    [commitClipChange]
  );

  const deleteSelectedKeys = useCallback(() => {
    const curr = clipRef.current;
    const existingSelected = selectedKeys.filter((ref) =>
      (curr.tracks[ref.joint] ?? []).some((k) => k.frame === ref.frame)
    );
    if (existingSelected.length === 0) {
      if (selectedKeys.length > 0) setSelectedKeys([]);
      deleteKeyframeAt(selectedJointRef.current, frameRef.current);
      return;
    }
    const nextClip = deleteTrackKeyframes(curr, existingSelected);
    if (scratchPoseRef.current) {
      const deletingAtPlayhead = existingSelected.filter((r) => r.frame === frameRef.current);
      if (deletingAtPlayhead.length > 0) {
        setScratchPose((prev) => {
          if (!prev) return null;
          const next = { ...prev };
          for (const r of deletingAtPlayhead) delete next[r.joint];
          const cleaned = Object.keys(next).length > 0 ? next : null;
          scratchPoseRef.current = cleaned;
          return cleaned;
        });
      }
    }
    const count = existingSelected.length;
    setSelectedKeys([]);
    commitClipChange(nextClip, `Delete ${count} keyframe${count > 1 ? "s" : ""}`);
  }, [commitClipChange, deleteKeyframeAt, selectedKeys]);

  // Apply arbitrary keyframe replacements cleanly (supports single drag, multi-drag, copy-drag, proportional retime!)
  const applyTrackOverride = useCallback(
    (nextTracks: Partial<Record<JointName, Keyframe[]>>, label: string, previewOnly = false) => {
      const nextClip = { ...clipRef.current, tracks: nextTracks };
      if (previewOnly || txRef.current) {
        previewClip(nextClip);
      } else {
        commitClipChange(nextClip, label);
      }
    },
    [commitClipChange, previewClip]
  );

  const moveKeyframe = useCallback(
    (joint: JointName, fromFrame: number, toFrame: number, previewOnly = false) => {
      const clampedTo = Math.max(0, Math.min(clipRef.current.durationFrames, Math.round(toFrame)));
      if (clampedTo === fromFrame) return;
      const curr = clipRef.current;
      if (!(curr.tracks[joint] ?? []).some((k) => k.frame === fromFrame)) return;
      const moved = moveTrackKeyframes(
        curr.tracks,
        [{ joint, frame: fromFrame }],
        clampedTo - fromFrame,
        curr.durationFrames,
        false,
        curr.loop
      );
      applyTrackOverride(moved.tracks, `Move ${joint} f${fromFrame}->f${clampedTo}`, previewOnly);
      setFrame(clampedTo);
    },
    [applyTrackOverride, setFrame]
  );

  const duplicateSelectedKeys = useCallback(
    (offsetFrames = 2) => {
      const curr = clipRef.current;
      const targets: KeyRef[] =
        selectedKeys.length > 0
          ? selectedKeys
          : (curr.tracks[selectedJointRef.current] ?? []).some((k) => k.frame === frameRef.current)
            ? [{ joint: selectedJointRef.current, frame: frameRef.current }]
            : [];
      if (targets.length === 0) return;

      const res = duplicateTrackKeyframes(curr, targets, offsetFrames);
      if (res.selected.length === 0) return;
      setSelectedKeys(res.selected);
      commitClipChange(res.clip, `Duplicate ${res.selected.length} key(s)`);
      setFrame(res.maxTargetFrame);
      pushToast(`Duplicated ${res.selected.length} keyframe${res.selected.length > 1 ? "s" : ""}`);
    },
    [commitClipChange, pushToast, selectedKeys, setFrame]
  );

  const copyPoseOrKeys = useCallback(
    (forceFullPose = false) => {
      const curr = clipRef.current;
      if (!forceFullPose && selectedKeys.length > 0) {
        const anchor = Math.min(...selectedKeys.map((k) => k.frame));
        const copied: Array<{ joint: JointName; dt: number; kf: Keyframe }> = [];
        for (const ref of selectedKeys) {
          const kf = (curr.tracks[ref.joint] ?? []).find((k) => k.frame === ref.frame);
          if (kf) {
            copied.push({
              joint: ref.joint,
              dt: kf.frame - anchor,
              kf: cloneKeyframe(kf),
            });
          }
        }
        if (copied.length > 0) {
          clipboardRef.current = { kind: "keys", anchorFrame: anchor, keys: copied };
          pushToast(`Copied ${copied.length} keyframe${copied.length > 1 ? "s" : ""}`);
          return;
        }
      }
      clipboardRef.current = {
        kind: "pose",
        anchorFrame: frameRef.current,
        pose: getLatestPose(),
      };
      pushToast(`Copied 7-bone pose @ f${frameRef.current}`);
    },
    [getLatestPose, pushToast, selectedKeys]
  );

  const pastePoseOrKeys = useCallback(() => {
    const cb = clipboardRef.current;
    if (!cb) {
      pushToast("Clipboard empty — press Ctrl+C first", "warn");
      return;
    }
    const curr = clipRef.current;
    const destAnchor = frameRef.current;

    if (cb.kind === "pose" && cb.pose) {
      setScratchPose(null);
      commitClipChange(upsertClipPose(curr, destAnchor, cb.pose), `Paste Pose @ f${destAnchor}`);
      pushToast(`Pasted full pose @ f${destAnchor}`, "success");
      return;
    }

    if (cb.kind === "keys" && cb.keys && cb.keys.length > 0) {
      const pasted = pasteTrackKeyframes(curr, cb.keys, destAnchor);
      setSelectedKeys(pasted.selected);
      commitClipChange(pasted.clip, `Paste ${pasted.selected.length} key(s) @ f${destAnchor}`);
      pushToast(`Pasted ${pasted.selected.length} keyframe${pasted.selected.length > 1 ? "s" : ""}`, "success");
    }
  }, [commitClipChange, pushToast]);

  const jumpToAdjacentKeyframe = useCallback(
    (dir: -1 | 1, allJoints = false) => {
      const curr = clipRef.current;
      const now = frameRef.current;
      const pool = new Set<number>();
      const joints = allJoints ? R6_HIERARCHY_ORDER : [selectedJointRef.current];
      for (const j of joints) {
        for (const k of curr.tracks[j] ?? []) pool.add(k.frame);
      }
      const frames = Array.from(pool).sort((a, b) => a - b);
      if (dir < 0) {
        const prev = [...frames].reverse().find((f) => f < now);
        if (typeof prev === "number") {
          setPlaying(false);
          setFrame(prev);
        }
      } else {
        const next = frames.find((f) => f > now);
        if (typeof next === "number") {
          setPlaying(false);
          setFrame(next);
        }
      }
    },
    [setFrame, setPlaying]
  );

  const cycleJoint = useCallback(
    (dir: -1 | 1) => {
      const idx = R6_HIERARCHY_ORDER.indexOf(selectedJointRef.current);
      const next = (idx + dir + R6_HIERARCHY_ORDER.length) % R6_HIERARCHY_ORDER.length;
      setSelectedJoint(R6_HIERARCHY_ORDER[next]);
    },
    [setSelectedJoint]
  );

  const resetJointAtCurrentFrame = useCallback(() => {
    updateJointAtCurrentFrame(selectedJointRef.current, { pos: [0, 0, 0], rotDeg: [0, 0, 0] }, `Reset ${selectedJointRef.current}`);
  }, [updateJointAtCurrentFrame]);

  const plantFeetAtCurrentFrame = useCallback(() => {
    const poseNow = getLatestPose();
    const planted = solvePlantFeet(poseNow, "lowest", 0, "Torso");
    scratchPoseRef.current = null;
    setScratchPose(null);
    commitClipChange(upsertClipPose(clipRef.current, frameRef.current, planted), `Plant Feet @ f${frameRef.current}`);
  }, [commitClipChange, getLatestPose]);

  const centerAndPlantFeetAtCurrentFrame = useCallback(() => {
    const poseNow = getLatestPose();
    const fixed = centerAndPlantFeet(poseNow, 0);
    scratchPoseRef.current = null;
    setScratchPose(null);
    commitClipChange(
      upsertClipPose(clipRef.current, frameRef.current, fixed),
      `Center & Plant Feet @ f${frameRef.current}`
    );
    pushToast(`Pies centrados y plantados @ f${frameRef.current}`, "success");
  }, [commitClipChange, getLatestPose, pushToast]);

  const mirrorCurrentPose = useCallback(
    (scope: MirrorScope = "all") => {
      const mirrored = mirrorPoseLR(getLatestPose(), scope);
      setScratchPose(null);
      commitClipChange(
        upsertClipPose(clipRef.current, frameRef.current, mirrored),
        `Mirror Pose (${scope}) @ f${frameRef.current}`
      );
    },
    [commitClipChange, getLatestPose]
  );

  const reattachSocketsAtCurrentFrame = useCallback(() => {
    const poseNow = getLatestPose();
    const fixed = reattachLimbSockets(poseNow);
    scratchPoseRef.current = null;
    setScratchPose(null);
    commitClipChange(
      upsertClipPose(clipRef.current, frameRef.current, fixed),
      `Reattach Sockets @ f${frameRef.current}`
    );
    pushToast(
      locale === "es"
        ? `Extremidades reacopladas @ f${frameRef.current}`
        : `Limb sockets reattached @ f${frameRef.current}`,
      "success"
    );
  }, [commitClipChange, getLatestPose, locale, pushToast]);

  const mirrorWholeClip = useCallback(() => {
    setScratchPose(null);
    commitClipChange(mirrorClipLR(clipRef.current), "Mirror Whole Clip");
  }, [commitClipChange]);

  const completeMirrorCycle = useCallback(() => {
    if (!clipRef.current.name) return;
    scratchPoseRef.current = null;
    setScratchPose(null);
    commitClipChange(completeMirrorCycleLR(clipRef.current), "Complete Cycle L↔R");
    pushToast(
      locale === "es"
        ? "Ciclo simétrico L↔R completado (loop activado)"
        : "Symmetric L↔R cycle completed (loop enabled)",
      "success"
    );
  }, [commitClipChange, locale, pushToast]);

  const previewShoulderTwist = useCallback(
    (deltaRotDeg: Vec3, previewOnly: boolean, rigOpts?: { isolateArms?: boolean }) => {
      const f = frameRef.current;
      const tx = txRef.current;
      if (lockedJointsRef.current.Torso) return;
      const baseClip = tx && previewOnly ? tx.startEntry.clip : clipRef.current;
      const basePose = tx && previewOnly ? tx.startPose : getLatestPose();
      const solvedPose = solveShoulderTwist(basePose, deltaRotDeg, tx?.anchors, {
        floorY: 0,
        pinFeet: pinFeetRef.current,
        stabilizeHead: stabilizeHeadRef.current,
        hipPivot: hipPivotRef.current,
        isolateArms: rigOpts?.isolateArms ?? isolateArmsRef.current,
        lockedJoints: lockedJointsRef.current,
        headLookAtTarget: headLookAtEnabledRef.current ? headLookAtTargetRef.current : null,
        pinLeftHand: pinLeftHandRef.current,
        pinRightHand: pinRightHandRef.current,
        autoArmClearance: true,
      });

      const touched: JointName[] = [];
      for (const comp of R6_HIERARCHY_ORDER) {
        if (comp === "HumanoidRootPart" || lockedJointsRef.current[comp]) continue;
        const changedPos = [0, 1, 2].some(
          (k) => Math.abs(solvedPose[comp].pos[k] - basePose[comp].pos[k]) > 1e-4
        );
        const changedRot = [0, 1, 2].some(
          (k) => Math.abs(solvedPose[comp].rotDeg[k] - basePose[comp].rotDeg[k]) > 1e-3
        );
        if (changedPos || changedRot || comp === "Torso") touched.push(comp);
      }

      const shouldWriteClip = autoKeyRef.current || (baseClip.tracks.Torso ?? []).some((k) => k.frame === f);
      if (!shouldWriteClip) {
        setScratchPose((prev) => {
          const next = { ...(tx && previewOnly ? tx.startScratch ?? {} : prev ?? {}) };
          for (const j of touched) {
            next[j] = { pos: [...solvedPose[j].pos], rotDeg: [...solvedPose[j].rotDeg] };
          }
          scratchPoseRef.current = next;
          return next;
        });
        return;
      }

      let nextClip = baseClip;
      for (const j of touched) {
        nextClip = mutateJointPatch(nextClip, j, f, {
          pos: [...solvedPose[j].pos],
          rotDeg: [...solvedPose[j].rotDeg],
        });
      }
      if (previewOnly || tx) previewClip(nextClip);
      else commitClipChange(nextClip, `Twist Shoulders @ f${f}`);
    },
    [commitClipChange, getLatestPose, mutateJointPatch, previewClip]
  );

  const computeFrontLookAtTarget = useCallback((pose: PoseValues): Vec3 => {
    const fk = evaluateFK(pose);
    const eye = getNeckEyeOrigin(fk.Torso);
    const hasHoriz = Math.hypot(fk.Torso.forward[0], fk.Torso.forward[2]) > 0.15;
    const fx = hasHoriz ? fk.Torso.forward[0] : 0;
    const fz = hasHoriz ? fk.Torso.forward[2] : -1;
    const fLen = Math.hypot(fx, fz) || 1;
    return [
      Math.round((eye[0] + (fx / fLen) * 4.2) * 100) / 100,
      Math.round(eye[1] * 100) / 100,
      Math.round((eye[2] + (fz / fLen) * 4.2) * 100) / 100,
    ];
  }, []);

  const updateHeadLookAtTarget = useCallback(
    (worldTarget: Vec3, previewOnly = false) => {
      headLookAtTargetRef.current = worldTarget;
      setHeadLookAtTargetState(worldTarget);
      if (!headLookAtEnabledRef.current || lockedJointsRef.current.Head) return;
      const poseNow = getLatestPose();
      const rot = round3(unwrapEulerNear(solveHeadLookAt(poseNow, worldTarget), poseNow.Head.rotDeg), 2);
      if (previewOnly) {
        previewJointAtCurrentFrame("Head", { rotDeg: rot });
      } else {
        updateJointAtCurrentFrame("Head", { rotDeg: rot }, `Look-At @ f${frameRef.current}`);
      }
    },
    [getLatestPose, previewJointAtCurrentFrame, updateJointAtCurrentFrame]
  );

  const setHeadLookAtEnabled = useCallback(
    (val: boolean | ((prev: boolean) => boolean)) => {
      const next = typeof val === "function" ? val(headLookAtEnabledRef.current) : val;
      headLookAtEnabledRef.current = next;
      setHeadLookAtEnabledState(next);
      if (next) {
        const poseNow = getLatestPose();
        const fk = evaluateFK(poseNow);
        const eye = getNeckEyeOrigin(fk.Torso);
        const cur = headLookAtTargetRef.current;
        const toCur = [cur[0] - eye[0], cur[1] - eye[1], cur[2] - eye[2]];
        const dist = Math.hypot(toCur[0], toCur[1], toCur[2]);
        const fwdDot = toCur[0] * fk.Torso.forward[0] + toCur[2] * fk.Torso.forward[2];
        let target = cur;
        if (dist < 0.8 || dist > 7.5 || fwdDot < 0.25) {
          target = computeFrontLookAtTarget(poseNow);
          headLookAtTargetRef.current = target;
          setHeadLookAtTargetState(target);
        }
        if (!lockedJointsRef.current.Head) {
          const rot = round3(unwrapEulerNear(solveHeadLookAt(poseNow, target), poseNow.Head.rotDeg), 2);
          updateJointAtCurrentFrame("Head", { rotDeg: rot }, `Enable Look-At @ f${frameRef.current}`);
        }
      }
    },
    [computeFrontLookAtTarget, getLatestPose, updateJointAtCurrentFrame]
  );

  const resetHeadLookAtTarget = useCallback(() => {
    const poseNow = getLatestPose();
    const target = computeFrontLookAtTarget(poseNow);
    headLookAtTargetRef.current = target;
    setHeadLookAtTargetState(target);
    if (headLookAtEnabledRef.current && !lockedJointsRef.current.Head) {
      const rot = round3(unwrapEulerNear(solveHeadLookAt(poseNow, target), poseNow.Head.rotDeg), 2);
      updateJointAtCurrentFrame("Head", { rotDeg: rot }, `Center Look-At @ f${frameRef.current}`);
    }
  }, [computeFrontLookAtTarget, getLatestPose, updateJointAtCurrentFrame]);

  const applyHeadLookAtAcrossClip = useCallback(() => {
    if (!clipRef.current.name) return;
    scratchPoseRef.current = null;
    setScratchPose(null);
    commitClipChange(applyHeadLookAtToClip(clipRef.current, headLookAtTargetRef.current), "Apply Head Look-At to Clip");
    pushToast(
      locale === "es" ? "Mirada fija aplicada a todo el clip" : "Head Look-At applied across clip",
      "success"
    );
  }, [commitClipChange, locale, pushToast]);

  const stabilizeHeadInClip = useCallback(() => {
    if (!clipRef.current.name) return;
    scratchPoseRef.current = null;
    setScratchPose(null);
    commitClipChange(stabilizeHeadAcrossClip(clipRef.current, { mode: "horizon" }), "Stabilize Head (Horizon)");
    pushToast(
      locale === "es" ? "Cabeza estabilizada en todo el clip" : "Head stabilized across clip",
      "success"
    );
  }, [commitClipChange, locale, pushToast]);

  const applyAutoShouldersInClip = useCallback(() => {
    if (!clipRef.current.name) return;
    scratchPoseRef.current = null;
    setScratchPose(null);
    commitClipChange(applyAutoShouldersToClip(clipRef.current), "Auto-Shoulders Across Clip");
    pushToast(
      locale === "es" ? "Hombros acoplados al clip con fluidez" : "Shoulders coupled across clip",
      "success"
    );
  }, [commitClipChange, locale, pushToast]);

  const resizeClipDurationAction = useCallback(
    (nextDurationFrames: number) => {
      const curr = clipRef.current;
      const clamped = Math.max(1, Math.round(nextDurationFrames));
      if (clamped === curr.durationFrames) return;
      const next = resizeClipDuration(curr, clamped);
      scratchPoseRef.current = null;
      setScratchPose(null);
      commitClipChange(next, "Resize Duration");
      if (frameRef.current > next.durationFrames) {
        setFrame(next.durationFrames);
      }
    },
    [commitClipChange, setFrame]
  );

  const toggleClipLoop = useCallback(() => {
    const curr = clipRef.current;
    const next = setClipLoop(curr, !curr.loop);
    if (next === curr) return;
    scratchPoseRef.current = null;
    setScratchPose(null);
    commitClipChange(next, "Toggle Loop");
  }, [commitClipChange]);

  const retimeClipDuration = useCallback(
    (nextDurationFrames: number) => {
      const curr = clipRef.current;
      const oldDur = curr.durationFrames;
      const scaled = scaleClipDuration(curr, nextDurationFrames);
      if (scaled === curr) return;
      const clampedFrame = Math.min(
        scaled.durationFrames,
        Math.round((frameRef.current * scaled.durationFrames) / Math.max(1, oldDur))
      );
      scratchPoseRef.current = null;
      setScratchPose(null);
      commitClipChange(scaled, `Retime Clip (${oldDur}f -> ${scaled.durationFrames}f)`);
      setFrame(clampedFrame);
      pushToast(
        locale === "es"
          ? `Ritmo escalado: ${oldDur}f → ${scaled.durationFrames}f`
          : `Tempo scaled: ${oldDur}f → ${scaled.durationFrames}f`,
        "success"
      );
    },
    [commitClipChange, locale, pushToast, setFrame]
  );

  const keyShouldersAtCurrentFrame = useCallback(
    (overrideFrame?: number) => {
      const curr = clipRef.current;
      const f =
        typeof overrideFrame === "number"
          ? Math.max(0, Math.min(curr.durationFrames, Math.round(overrideFrame)))
          : frameRef.current;
      const evaluated = evaluateClipPose(curr, f);
      const scratch = f === frameRef.current ? scratchPoseRef.current : null;
      const shoulderJoints: JointName[] = ["Torso", "Left Arm", "Right Arm"];
      let nextClip = curr;
      for (const target of shoulderJoints) {
        const val = scratch?.[target] ?? evaluated[target];
        nextClip = mutateJointPatch(nextClip, target, f, {
          pos: [...val.pos],
          rotDeg: [...val.rotDeg],
        });
      }
      setScratchPose((prev) => {
        if (!prev) return null;
        const next = { ...prev };
        for (const target of shoulderJoints) delete next[target];
        const cleaned = Object.keys(next).length > 0 ? next : null;
        scratchPoseRef.current = cleaned;
        return cleaned;
      });
      commitClipChange(nextClip, `Key Shoulders @ f${f}`);
      pushToast(locale === "es" ? `Hombros guardados @ f${f}` : `Keyed Shoulders @ f${f}`, "success");
    },
    [commitClipChange, locale, mutateJointPatch, pushToast]
  );

  const applyOverlapInertia = useCallback(
    (lagFrames = 1) => {
      if (!clipRef.current.name) return;
      scratchPoseRef.current = null;
      setScratchPose(null);
      const skipHead = stabilizeHeadRef.current || headLookAtEnabledRef.current;
      commitClipChange(
        applyOverlapStagger(clipRef.current, lagFrames, { skipHead }),
        `Overlap Inertia (+${lagFrames}f)`
      );
      pushToast(
        locale === "es"
          ? skipHead
            ? `Inercia aplicada: Brazos +${lagFrames}f`
            : `Inercia aplicada: Cabeza y Brazos +${lagFrames}f`
          : skipHead
            ? `Overlap inertia applied: Arms +${lagFrames}f`
            : `Overlap inertia applied: Head & Arms +${lagFrames}f`,
        "success"
      );
    },
    [commitClipChange, locale, pushToast]
  );

  const delayArmsFollow = useCallback(
    (lagFrames = 1) => {
      if (!clipRef.current.name) return;
      const lag = Math.round(lagFrames);
      if (lag === 0) return;
      scratchPoseRef.current = null;
      setScratchPose(null);
      const sign = lag > 0 ? `+${lag}` : `${lag}`;
      commitClipChange(
        delayArmsBehindShoulders(clipRef.current, lag, { keepShoulderLead: true }),
        `Arm Follow Lag (${sign}f)`
      );
      pushToast(
        locale === "es"
          ? `Brazos desfasados ${sign}f tras hombros`
          : `Arms trailed ${sign}f behind shoulders`,
        "success"
      );
    },
    [commitClipChange, locale, pushToast]
  );

  const polishCurrentClip = useCallback(
    (preset: PolishPreset, intensity = 0.75) => {
      if (!clipRef.current.name) return;
      scratchPoseRef.current = null;
      setScratchPose(null);
      const next = polishAnimeClip(clipRef.current, {
        preset,
        intensity,
        headLookAtTarget: headLookAtEnabledRef.current ? headLookAtTargetRef.current : null,
        stabilizeHead: stabilizeHeadRef.current && !headLookAtEnabledRef.current,
      });
      const pct = Math.round(intensity * 100);
      commitClipChange(next, `Polish (${preset} ${pct}%)`);
      const presetText =
        preset === "anime"
          ? "Anime Snappy"
          : preset === "flow"
            ? locale === "es"
              ? "Corrida Fluida C1"
              : "Fluid Loop C1"
            : locale === "es"
              ? "Curvas Limpias"
              : "Clean Curves";
      pushToast(
        locale === "es" ? `Pulido aplicado: ${presetText} (${pct}%)` : `Polished: ${presetText} (${pct}%)`,
        "success"
      );
    },
    [commitClipChange, locale, pushToast]
  );

  const undo = useCallback(() => {
    const entry = undoStackRef.current.pop();
    if (!entry) return;
    redoStackRef.current.push({
      clip: clipRef.current,
      label: entry.label,
      frame: frameRef.current,
      selectedJoint: selectedJointRef.current,
      timestamp: Date.now(),
    });
    setHistorySeq((n) => n + 1);
    setScratchPose(null);
    setPlaying(false);
    clipRef.current = entry.clip;
    setClip(entry.clip);
    setFrame(entry.frame);
    setSelectedJoint(entry.selectedJoint);
    void saveClipUndoHistory(entry.clip.name, undoStackRef.current, redoStackRef.current);
    scheduleServerSave(entry.clip, true);
    pushToast(`Undid: ${entry.label}`);
  }, [pushToast, scheduleServerSave, setFrame, setPlaying, setSelectedJoint]);

  const redo = useCallback(() => {
    const entry = redoStackRef.current.pop();
    if (!entry) return;
    undoStackRef.current.push({
      clip: clipRef.current,
      label: entry.label,
      frame: frameRef.current,
      selectedJoint: selectedJointRef.current,
      timestamp: Date.now(),
    });
    setHistorySeq((n) => n + 1);
    setScratchPose(null);
    setPlaying(false);
    clipRef.current = entry.clip;
    setClip(entry.clip);
    setFrame(entry.frame);
    setSelectedJoint(entry.selectedJoint);
    void saveClipUndoHistory(entry.clip.name, undoStackRef.current, redoStackRef.current);
    scheduleServerSave(entry.clip, true);
    pushToast(`Redid: ${entry.label}`);
  }, [pushToast, scheduleServerSave, setFrame, setPlaying, setSelectedJoint]);

  // Version Control & Branches
  const createCheckpoint = useCallback(
    async (label?: string) => {
      const target = clipRef.current;
      await flushServerSave(target);
      const res = await fetch(`/api/clips/${encodeURIComponent(target.name)}/versions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label, kind: "manual" }),
      });
      if (!res.ok) {
        pushToast("Checkpoint save failed", "warn");
        return;
      }
      const data = (await res.json()) as { version?: ClipVersionEntry; history: ClipHistoryOverview };
      setHistoryOverview(data.history);
      pushToast(`Saved checkpoint: ${data.version?.label ?? "Snapshot"}`, "success");
    },
    [flushServerSave, pushToast]
  );

  const toggleCompareVersion = useCallback(
    async (versionId: string | null) => {
      const clipName = clipRef.current.name;
      if (!versionId || compareVersion?.id === versionId) {
        setCompareVersion(null);
        saveStudioSessionPatch({ compareVersionByClip: { [clipName]: null } });
        return;
      }
      const res = await fetch(`/api/clips/${encodeURIComponent(clipName)}/versions/${encodeURIComponent(versionId)}`);
      if (!res.ok) return;
      const data = (await res.json()) as { version: ClipVersionEntry };
      setCompareVersion(data.version);
      saveStudioSessionPatch({ compareVersionByClip: { [clipName]: versionId } });
      pushToast(`Compare Ghost: ${data.version.label}`);
    },
    [compareVersion?.id, pushToast]
  );

  const restoreVersion = useCallback(
    async (versionId: string) => {
      const clipName = clipRef.current.name;
      const res = await fetch(
        `/api/clips/${encodeURIComponent(clipName)}/versions/${encodeURIComponent(versionId)}/restore`,
        { method: "POST" }
      );
      if (!res.ok) {
        pushToast("Restore failed", "warn");
        return;
      }
      const data = (await res.json()) as {
        clip: RigClip;
        restoredFrom: { label: string };
        history: ClipHistoryOverview;
      };
      // Also record in Undo stack so even Restore can be undone instantly with Ctrl+Z!
      undoStackRef.current = [
        ...undoStackRef.current.slice(-59),
        {
          clip: clipRef.current,
          label: `Restore "${data.restoredFrom.label}"`,
          frame: frameRef.current,
          selectedJoint: selectedJointRef.current,
          timestamp: Date.now(),
        },
      ];
      redoStackRef.current = [];
      setHistorySeq((n) => n + 1);
      void saveClipUndoHistory(clipName, undoStackRef.current, redoStackRef.current);

      clipRef.current = data.clip;
      setClip(data.clip);
      setHistoryOverview(data.history);
      setScratchPose(null);
      pushToast(`Restored "${data.restoredFrom.label}" (backup created)`, "success");
    },
    [pushToast]
  );

  const deleteVersion = useCallback(async (versionId: string) => {
    const clipName = clipRef.current.name;
    const res = await fetch(
      `/api/clips/${encodeURIComponent(clipName)}/versions/${encodeURIComponent(versionId)}`,
      { method: "DELETE" }
    );
    if (!res.ok) return;
    const data = (await res.json()) as { history: ClipHistoryOverview };
    setHistoryOverview(data.history);
    if (compareVersion?.id === versionId) {
      setCompareVersion(null);
      saveStudioSessionPatch({ compareVersionByClip: { [clipName]: null } });
    }
  }, [compareVersion?.id]);

  const createNewClip = useCallback(
    async (name: string, folder?: string) => {
      const clean = name.trim().replace(/[^a-zA-Z0-9_-]/g, "_") || "new-clip";
      const fresh: RigClip = {
        version: 1,
        name: clean,
        ...(folder ? { folder } : {}),
        rig: "R6",
        fps: 60,
        durationFrames: 30,
        loop: false,
        tracks: {
          Torso: [{ frame: 0, rotDeg: [0, 0, 0], easing: "Sine", direction: "Out" }],
        },
        markers: [],
      };
      commitClipChange(fresh, "Create Clip", false);
      setFrame(0);
      await flushServerSave(fresh);
      await refreshClipsList(true);
      await fetchClip(clean, { preserveFrame: 0 });
    },
    [commitClipChange, fetchClip, flushServerSave, refreshClipsList, setFrame]
  );

  const switchProject = useCallback(
    async (projectId: string) => {
      if (clipRef.current.name) {
        await flushServerSave(clipRef.current);
      }
      const res = await fetch("/api/projects/active", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId }),
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        activeProject: ProjectMeta;
        projects: ProjectSummary[];
        clips: ClipSummary[];
        focus?: { clip?: string; frame?: number };
      };
      setProjects(data.projects);
      setActiveProject(data.activeProject);
      activeProjectIdRef.current = data.activeProject.id;
      setClipsList(data.clips);
      saveStudioSessionPatch({ activeProject: data.activeProject.id });

      const target = data.focus?.clip || data.clips[0]?.name || "";
      await fetchClip(target, { preserveFrame: data.focus?.frame ?? 0 });
    },
    [fetchClip, flushServerSave]
  );

  const createProjectAction = useCallback(
    async (input: { name: string; color?: string; description?: string }): Promise<boolean> => {
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...input, switchTo: true }),
      });
      if (!res.ok) return false;
      const data = (await res.json()) as {
        project: ProjectMeta;
        projects: ProjectSummary[];
        clips: ClipSummary[];
        focus?: { clip?: string; frame?: number };
      };
      setProjects(data.projects);
      setActiveProject(data.project);
      activeProjectIdRef.current = data.project.id;
      setClipsList(data.clips);
      saveStudioSessionPatch({ activeProject: data.project.id });
      await fetchClip(data.focus?.clip || data.clips[0]?.name || "", { preserveFrame: 0 });
      pushToast(
        locale === "es" ? `Proyecto creado: ${data.project.name}` : `Created project: ${data.project.name}`,
        "success"
      );
      return true;
    },
    [fetchClip, locale, pushToast]
  );

  const updateProjectAction = useCallback(
    async (projectId: string, patch: { name?: string; color?: string; description?: string }): Promise<boolean> => {
      const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (!res.ok) return false;
      const data = (await res.json()) as { projects: ProjectSummary[]; activeProject?: ProjectMeta };
      setProjects(data.projects);
      if (data.activeProject) setActiveProject(data.activeProject);
      return true;
    },
    []
  );

  const deleteProjectAction = useCallback(
    async (projectId: string): Promise<boolean> => {
      const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}`, { method: "DELETE" });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        pushToast(err.error ?? "Delete project failed", "warn");
        return false;
      }
      const data = (await res.json()) as {
        activeProject: ProjectMeta;
        projects: ProjectSummary[];
        clips: ClipSummary[];
        focus?: { clip?: string; frame?: number };
      };
      setProjects(data.projects);
      setActiveProject(data.activeProject);
      activeProjectIdRef.current = data.activeProject.id;
      setClipsList(data.clips);
      saveStudioSessionPatch({ activeProject: data.activeProject.id });
      await fetchClip(data.focus?.clip || data.clips[0]?.name || "", { preserveFrame: 0 });
      return true;
    },
    [fetchClip, pushToast]
  );

  const createFolderAction = useCallback(
    async (name: string): Promise<boolean> => {
      const pid = activeProjectIdRef.current;
      if (!pid || !name.trim()) return false;
      const res = await fetch(`/api/projects/${encodeURIComponent(pid)}/folders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "create", name: name.trim() }),
      });
      if (!res.ok) return false;
      const data = (await res.json()) as { project: ProjectMeta; projects: ProjectSummary[]; clips: ClipSummary[] };
      setActiveProject(data.project);
      setProjects(data.projects);
      setClipsList(data.clips);
      return true;
    },
    []
  );

  const renameFolderAction = useCallback(
    async (oldName: string, newName: string): Promise<boolean> => {
      const pid = activeProjectIdRef.current;
      if (!pid || !newName.trim()) return false;
      const res = await fetch(`/api/projects/${encodeURIComponent(pid)}/folders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "rename", name: oldName, newName: newName.trim() }),
      });
      if (!res.ok) return false;
      const data = (await res.json()) as { project: ProjectMeta; projects: ProjectSummary[]; clips: ClipSummary[] };
      setActiveProject(data.project);
      setProjects(data.projects);
      setClipsList(data.clips);
      if (clipRef.current.folder === oldName) {
        const updated = { ...clipRef.current, folder: newName.trim() };
        clipRef.current = updated;
        setClip(updated);
      }
      return true;
    },
    []
  );

  const deleteFolderAction = useCallback(
    async (name: string): Promise<boolean> => {
      const pid = activeProjectIdRef.current;
      if (!pid) return false;
      const res = await fetch(`/api/projects/${encodeURIComponent(pid)}/folders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete", name }),
      });
      if (!res.ok) return false;
      const data = (await res.json()) as { project: ProjectMeta; projects: ProjectSummary[]; clips: ClipSummary[] };
      setActiveProject(data.project);
      setProjects(data.projects);
      setClipsList(data.clips);
      if (clipRef.current.folder === name) {
        const updated = { ...clipRef.current };
        delete updated.folder;
        clipRef.current = updated;
        setClip(updated);
      }
      return true;
    },
    []
  );

  const setClipFolderAction = useCallback(
    async (clipName: string, folder: string | undefined): Promise<boolean> => {
      const res = await fetch(`/api/clips/${encodeURIComponent(clipName)}/move`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ folder: folder ?? null }),
      });
      if (!res.ok) return false;
      const data = (await res.json()) as {
        clip: RigClip;
        activeProject?: ProjectMeta;
        projects: ProjectSummary[];
        clips: ClipSummary[];
      };
      if (data.activeProject) setActiveProject(data.activeProject);
      setProjects(data.projects);
      setClipsList(data.clips);
      if (clipRef.current.name === clipName) {
        clipRef.current = data.clip;
        setClip(data.clip);
      }
      return true;
    },
    []
  );

  const moveClipToProjectAction = useCallback(
    async (clipName: string, toProjectId: string, targetFolder?: string): Promise<boolean> => {
      const res = await fetch(`/api/clips/${encodeURIComponent(clipName)}/move`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fromProjectId: activeProjectIdRef.current || undefined,
          toProjectId,
          folder: targetFolder ?? null,
        }),
      });
      if (!res.ok) return false;
      const data = (await res.json()) as {
        clip: RigClip;
        movedToProjectId: string;
        activeProject?: ProjectMeta;
        projects: ProjectSummary[];
        clips: ClipSummary[];
        focus?: { clip?: string; frame?: number };
      };
      if (data.activeProject) setActiveProject(data.activeProject);
      setProjects(data.projects);
      setClipsList(data.clips);
      if (clipRef.current.name === clipName && data.movedToProjectId !== activeProjectIdRef.current) {
        await fetchClip(data.focus?.clip || data.clips[0]?.name || "", { preserveFrame: 0 });
      }
      const dstName = data.projects.find((p) => p.id === toProjectId)?.name ?? toProjectId;
      pushToast(
        locale === "es" ? `Movido "${clipName}" -> ${dstName}` : `Moved "${clipName}" -> ${dstName}`,
        "success"
      );
      return true;
    },
    [fetchClip, locale, pushToast]
  );

  const renameClipAction = useCallback(
    async (oldName: string, newName: string): Promise<boolean> => {
      if (!newName.trim() || newName.trim() === oldName) return false;
      const res = await fetch(`/api/clips/${encodeURIComponent(oldName)}/rename`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ newName: newName.trim() }),
      });
      if (!res.ok) return false;
      const data = (await res.json()) as { clip: RigClip; clips: ClipSummary[]; projects: ProjectSummary[] };
      setClipsList(data.clips);
      setProjects(data.projects);
      if (clipRef.current.name === oldName) {
        await fetchClip(data.clip.name, { preserveFrame: frameRef.current });
      }
      return true;
    },
    [fetchClip]
  );

  const deleteClipByNameAction = useCallback(
    async (name: string): Promise<boolean> => {
      const res = await fetch(`/api/clips/${encodeURIComponent(name)}`, { method: "DELETE" });
      if (!res.ok) return false;
      const data = (await res.json()) as {
        clips: ClipSummary[];
        projects: ProjectSummary[];
        focus?: { clip?: string; frame?: number };
      };
      setClipsList(data.clips);
      setProjects(data.projects);
      if (clipRef.current.name === name) {
        await fetchClip(data.focus?.clip || data.clips[0]?.name || "", { preserveFrame: 0 });
      }
      return true;
    },
    [fetchClip]
  );

  const duplicateCurrentClip = useCallback(async () => {
    const curr = clipRef.current;
    const base = curr.name.replace(/_v\d+$/, "");
    const existing = new Set(clipsList.map((c) => c.name));
    let n = 2;
    let nextName = `${base}_v${n}`;
    while (existing.has(nextName)) {
      n += 1;
      nextName = `${base}_v${n}`;
    }
    const copy: RigClip = {
      ...(JSON.parse(JSON.stringify(curr)) as RigClip),
      name: nextName,
    };
    setPlaying(false);
    commitClipChange(copy, `Duplicate Clip -> ${nextName}`, false);
    await flushServerSave(copy);
    await refreshClipsList(true);
    await fetchClip(nextName, { preserveFrame: frameRef.current });
    pushToast(
      locale === "es" ? `Clip duplicado: ${nextName}` : `Duplicated clip: ${nextName}`,
      "success"
    );
  }, [clipsList, commitClipChange, fetchClip, flushServerSave, locale, pushToast, refreshClipsList, setPlaying]);

  const downloadExport = useCallback(
    async (format: "luau" | "rbxmx") => {
      const curr = clipRef.current;
      if (format === "luau") {
        const content = exportClipToLuau(curr);
        triggerBrowserDownload(`${curr.name}.luau`, content, "text/plain;charset=utf-8");
        pushToast(`Exported ${curr.name}.luau`, "success");
        return;
      }
      const xml = exportClipToRbxmx(curr);
      triggerBrowserDownload(`${curr.name}.rbxmx`, xml, "application/xml;charset=utf-8");
      pushToast(`Exported ${curr.name}.rbxmx`, "success");
    },
    [pushToast]
  );

  const resetClipToRest = useCallback(() => {
    setScratchPose(null);
    commitClipChange(upsertClipPose(clipRef.current, frameRef.current, createRestPose()), `Rest Pose @ f${frameRef.current}`);
  }, [commitClipChange]);

  // --- Bezier Tangents, Curve Simplification & Breakdowner ---
  const setKeyframeTangentMode = useCallback(
    (joint: JointName, targetFrame: number, channel: "rot" | "pos", mode: TangentMode, axes?: Array<0 | 1 | 2>) => {
      const curr = clipRef.current;
      const nextClip = setTrackKeyframeTangentMode(curr, joint, targetFrame, channel, mode, axes);
      if (nextClip === curr) return;
      commitClipChange(nextClip, `${joint} Tangents -> ${mode}`);
    },
    [commitClipChange]
  );

  const setKeyframeTangentHandle = useCallback(
    (
      joint: JointName,
      targetFrame: number,
      channel: "rot" | "pos",
      axis: 0 | 1 | 2,
      side: "in" | "out",
      handle: BezierHandle2D,
      previewOnly = false
    ) => {
      const curr = clipRef.current;
      const nextClip = setTrackKeyframeTangentHandle(curr, joint, targetFrame, channel, axis, side, handle);
      if (nextClip === curr) return;
      if (previewOnly || txRef.current) {
        previewClip(nextClip);
      } else {
        commitClipChange(nextClip, `Edit ${joint} Bezier Handle`);
      }
    },
    [commitClipChange, previewClip]
  );

  const simplifyClipToBezier = useCallback(
    (targetJoint?: JointName) => {
      const curr = clipRef.current;
      const joints = targetJoint ? [targetJoint] : R6_HIERARCHY_ORDER;
      const nextTracks = { ...curr.tracks };
      let beforeCount = 0;
      let afterCount = 0;
      for (const j of joints) {
        const list = curr.tracks[j] ?? [];
        if (list.length === 0) continue;
        beforeCount += list.length;
        const reduced = simplifyTrackToBezier(list, 2.2, 0.025, {
          loop: curr.loop,
          durationFrames: curr.durationFrames,
        });
        afterCount += reduced.length;
        nextTracks[j] = reduced;
      }
      if (beforeCount === 0) {
        pushToast("No keyframes to simplify", "warn");
        return;
      }
      commitClipChange(
        { ...curr, tracks: nextTracks },
        targetJoint ? `Simplify ${targetJoint} -> Bezier` : "Auto-Clean All Tracks -> Bezier"
      );
      pushToast(`Auto-Clean Bezier: ${beforeCount} -> ${afterCount} keys`, "success");
    },
    [commitClipChange, pushToast]
  );

  const previewBreakdown = useCallback(
    (factor: number, scope: "selected" | "all", previewOnly = true) => {
      const baseClip = txRef.current && previewOnly ? txRef.current.startEntry.clip : clipRef.current;
      const f = frameRef.current;
      const joint = selectedJointRef.current;
      const pose = computeBreakdownPose(baseClip, f, factor, scope === "selected" ? joint : undefined);
      setScratchPose(null);
      if (scope === "all") {
        const nextClip = upsertClipPose(baseClip, f, pose, "Bezier", "Out");
        if (previewOnly || txRef.current) previewClip(nextClip);
        else commitClipChange(nextClip, `Breakdown All (${Math.round(factor * 100)}%)`);
      } else {
        const nextClip = mutateJointPatch(baseClip, joint, f, {
          pos: [...pose[joint].pos],
          rotDeg: [...pose[joint].rotDeg],
          easing: "Bezier",
        });
        if (previewOnly || txRef.current) previewClip(nextClip);
        else commitClipChange(nextClip, `Breakdown ${joint} (${Math.round(factor * 100)}%)`);
      }
    },
    [commitClipChange, mutateJointPatch, previewClip]
  );

  const previewTrajectoryNode = useCallback(
    (joint: JointName, targetFrame: number, worldTarget: Vec3, previewOnly = true) => {
      const tx = txRef.current;
      const baseClip = tx && previewOnly ? tx.startEntry.clip : clipRef.current;
      const sculpted = sculptClipTrajectory(baseClip, joint, targetFrame, worldTarget, {
        falloffFrames: trailFalloffRef.current,
        floorLock: floorLockRef.current,
      });
      setScratchPose(null);
      if (previewOnly || tx) {
        previewClip(sculpted);
      } else {
        commitClipChange(sculpted, `Sculpt Path ${joint} @ f${targetFrame}`);
      }
    },
    [commitClipChange, previewClip]
  );

  // --- Props & Custom GLB Assets ---
  const activeProps: PropConfig[] = useMemo(() => clip.props ?? [], [clip.props]);

  const setClipProps = useCallback(
    (nextProps: PropConfig[], label = "Update Props") => {
      commitClipChange({ ...clipRef.current, props: nextProps }, label);
    },
    [commitClipChange]
  );

  const selectQuickProp = useCallback(
    (preset: PropPresetId | "none") => {
      const curr = clipRef.current;
      if (preset === "none") {
        setClipProps([], "Clear Props");
        return;
      }
      const prev = curr.props ?? [];
      const custom = prev.filter((p) => p.preset === "custom_glb");
      const created = createDefaultProp(preset);
      setClipProps([created, ...custom], `Equip Prop: ${created.label ?? created.preset}`);
    },
    [setClipProps]
  );

  const updateProp = useCallback(
    (id: string, patch: Partial<PropConfig>, label = "Adjust Prop") => {
      const prev = clipRef.current.props ?? [];
      const next = prev.map((p) => (p.id === id ? { ...p, ...patch } : p));
      setClipProps(next, label);
    },
    [setClipProps]
  );

  const removeProp = useCallback(
    (id: string) => {
      const prev = clipRef.current.props ?? [];
      setClipProps(
        prev.filter((p) => p.id !== id),
        "Remove Prop"
      );
    },
    [setClipProps]
  );

  const loadCustomGlbFile = useCallback(
    (file: File) => {
      const url = URL.createObjectURL(file);
      const prop = createDefaultProp("custom_glb", file.name);
      setCustomGlbUrls((prev) => ({ ...prev, [prop.id]: url }));
      const existing = (clipRef.current.props ?? []).filter((p) => p.preset !== "custom_glb");
      setClipProps([prop, ...existing], `Attach GLB Prop: ${file.name}`);
      pushToast(`Loaded custom prop: ${file.name}`, "success");
    },
    [pushToast, setClipProps]
  );

  // --- Projects & External File Importers (.r6proj.json / .blend / .rbxmx / .rbxanim / .moonanim / .glb) ---
  const saveProjectToDisk = useCallback(async () => {
    const curr = clipRef.current;
    if (curr.name) await flushServerSave(curr);
    const pid = activeProjectIdRef.current;
    const res = await fetch(`/api/project/export${pid ? `?projectId=${encodeURIComponent(pid)}` : ""}`);
    if (!res.ok) {
      pushToast("Project export failed", "warn");
      return;
    }
    const project = (await res.json()) as StudioProject;
    project.settings = {
      selectedJoint: selectedJointRef.current,
      floorLock: floorLockRef.current,
      overlays: { ...overlays },
    };
    const json = JSON.stringify(project, null, 2);
    const safeFileBase = (pid || project.name || "project").replace(/[^a-zA-Z0-9_-]+/g, "-");
    const filename = `${safeFileBase}.r6proj.json`;
    const w = window as Window & {
      showSaveFilePicker?: (opts: unknown) => Promise<{
        createWritable: () => Promise<{ write: (data: string) => Promise<void>; close: () => Promise<void> }>;
      }>;
    };
    if (typeof w.showSaveFilePicker === "function") {
      try {
        const handle = await w.showSaveFilePicker({
          suggestedName: filename,
          types: [{ description: "R6 Motion Studio Project", accept: { "application/json": [".json", ".r6proj.json"] } }],
        });
        const writable = await handle.createWritable();
        await writable.write(json);
        await writable.close();
        pushToast(`Saved project ${filename}`, "success");
        return;
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") return;
      }
    }
    triggerBrowserDownload(filename, json, "application/json;charset=utf-8");
    pushToast(`Downloaded project ${filename}`, "success");
  }, [flushServerSave, overlays, pushToast]);

  const saveCurrentClipLocal = useCallback(async () => {
    const curr = clipRef.current;
    const json = JSON.stringify(curr, null, 2);
    const filename = `${curr.name}.moonanim.json`;
    const w = window as Window & {
      showSaveFilePicker?: (opts: unknown) => Promise<{
        createWritable: () => Promise<{ write: (data: string) => Promise<void>; close: () => Promise<void> }>;
      }>;
    };
    if (typeof w.showSaveFilePicker === "function") {
      try {
        const handle = await w.showSaveFilePicker({
          suggestedName: filename,
          types: [{ description: "MoonAnim R6 Clip", accept: { "application/json": [".json"] } }],
        });
        const writable = await handle.createWritable();
        await writable.write(json);
        await writable.close();
        pushToast(`Saved clip ${filename}`, "success");
        return;
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") return;
      }
    }
    triggerBrowserDownload(filename, json, "application/json;charset=utf-8");
    pushToast(`Saved clip ${filename}`, "success");
  }, [pushToast]);

  const importExternalFile = useCallback(
    async (file: File, simplifyToBezier = false, targetFolder?: string): Promise<boolean> => {
      const lower = file.name.toLowerCase();
      if (lower.endsWith(".glb") || lower.endsWith(".gltf")) {
        loadCustomGlbFile(file);
        return true;
      }
      if (lower.endsWith(".blend")) {
        pushToast(`Extracting R6 rig from ${file.name}...`);
        const buf = new Uint8Array(await file.arrayBuffer());
        let binary = "";
        for (let i = 0; i < buf.length; i += 0x8000) {
          binary += String.fromCharCode(...buf.subarray(i, i + 0x8000));
        }
        const base64 = btoa(binary);
        const res = await fetch("/api/import/blend", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            fileName: file.name,
            dataBase64: base64,
            simplify: simplifyToBezier,
            ...(targetFolder ? { folder: targetFolder } : {}),
          }),
        });
        const data = (await res.json()) as { clip?: RigClip; error?: string };
        if (!res.ok || !data.clip) {
          pushToast(data.error ?? "Blender import failed", "warn");
          return false;
        }
        await refreshClipsList(true);
        await fetchClip(data.clip.name, { preserveFrame: 0 });
        pushToast(`Imported Blender clip: ${data.clip.name}`, "success");
        return true;
      }

      const text = await file.text();
      if (lower.endsWith(".r6proj.json") || text.includes('"r6-motion-project"')) {
        let project: StudioProject;
        try {
          project = JSON.parse(text) as StudioProject;
        } catch {
          pushToast("Invalid project JSON", "warn");
          return false;
        }
        const res = await fetch("/api/project/import", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(project),
        });
        const data = (await res.json()) as {
          project?: ProjectMeta;
          projects?: ProjectSummary[];
          clips?: ClipSummary[];
          importedCount?: number;
          activeClip?: string;
          error?: string;
        };
        if (!res.ok || !data.project) {
          pushToast(data.error ?? "Project import failed", "warn");
          return false;
        }
        if (project.settings?.overlays) {
          setOverlays((prev) => ({ ...prev, ...(project.settings!.overlays as Partial<StageOverlays>) }));
        }
        if (typeof project.settings?.floorLock === "boolean") setFloorLock(project.settings.floorLock);
        if (project.settings?.selectedJoint) setSelectedJoint(project.settings.selectedJoint);
        if (data.projects) setProjects(data.projects);
        setActiveProject(data.project);
        activeProjectIdRef.current = data.project.id;
        saveStudioSessionPatch({ activeProject: data.project.id });
        if (data.clips) setClipsList(data.clips);
        await fetchClip(data.activeClip || "", { preserveFrame: 0 });
        pushToast(`Opened project ${data.project.name} (${data.importedCount ?? 0} clips)`, "success");
        return true;
      }

      const res = await fetch("/api/import/clip", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fileName: file.name,
          text,
          ...(targetFolder ? { folder: targetFolder } : {}),
        }),
      });
      const data = (await res.json()) as { clip?: RigClip; error?: string };
      if (!res.ok || !data.clip) {
        pushToast(data.error ?? "Clip import failed", "warn");
        return false;
      }
      await refreshClipsList(true);
      await fetchClip(data.clip.name, { preserveFrame: 0 });
      pushToast(`Imported ${data.clip.name}`, "success");
      return true;
    },
    [fetchClip, loadCustomGlbFile, pushToast, refreshClipsList, setFloorLock, setOverlays, setSelectedJoint]
  );

  const canUndo = undoStackRef.current.length > 0;
  const canRedo = redoStackRef.current.length > 0;
  const undoLabel = undoStackRef.current[undoStackRef.current.length - 1]?.label ?? null;
  const redoLabel = redoStackRef.current[redoStackRef.current.length - 1]?.label ?? null;
  // Keep linter aware historySeq triggers re-evaluation cleanly
  void historySeq;

  return {
    projects,
    activeProject,
    switchProject,
    createProject: createProjectAction,
    updateProject: updateProjectAction,
    deleteProject: deleteProjectAction,
    createFolder: createFolderAction,
    renameFolder: renameFolderAction,
    deleteFolder: deleteFolderAction,
    setClipFolder: setClipFolderAction,
    moveClipToProject: moveClipToProjectAction,
    renameClip: renameClipAction,
    deleteClipByName: deleteClipByNameAction,
    clipsList,
    clip,
    setClip: (nextClip: RigClip, label = "Update Clip Meta") => {
      const curr = clipRef.current;
      const reconciled =
        nextClip.tracks === curr.tracks &&
        (nextClip.loop !== curr.loop || nextClip.durationFrames !== curr.durationFrames)
          ? {
              ...nextClip,
              tracks: reconcileClipTopologyChange(curr, nextClip.loop, nextClip.durationFrames).tracks,
            }
          : nextClip;
      commitClipChange(reconciled, label, true);
    },
    fetchClip,
    createNewClip,
    duplicateCurrentClip,
    frame,
    setFrame,
    playing,
    setPlaying,
    togglePlayback,
    playbackSpeed,
    setPlaybackSpeed,
    selectedJoint,
    setSelectedJoint,
    gizmoMode,
    setGizmoMode,
    gizmoSpace,
    setGizmoSpace,
    skin,
    setSkin,
    cameraPreset,
    triggerCameraPreset: (preset: CameraPreset) => setCameraPreset((p) => ({ preset, seq: p.seq + 1 })),
    cameraSnapshot,
    saveCameraSnapshot,
    overlays,
    setOverlays,
    poseCompareMode,
    setPoseCompareMode,
    pinnedCompareFrame,
    setPinnedCompareFrame,
    autoKey,
    setAutoKey,
    floorLock,
    setFloorLock,
    pinFeet,
    setPinFeet,
    stabilizeHead,
    setStabilizeHead,
    hipPivot,
    setHipPivot,
    isolateArms,
    setIsolateArms,
    counterBalance,
    setCounterBalance,
    autoShoulder,
    setAutoShoulder,
    torsoControlPart,
    setTorsoControlPart,
    headLookAtEnabled,
    setHeadLookAtEnabled,
    headLookAtTarget,
    updateHeadLookAtTarget,
    resetHeadLookAtTarget,
    applyHeadLookAtAcrossClip,
    stabilizeHeadInClip,
    applyAutoShouldersInClip,
    resizeClipDuration: resizeClipDurationAction,
    toggleClipLoop,
    retimeClipDuration,
    keyShouldersAtCurrentFrame,
    pinLeftHand,
    setPinLeftHand,
    pinRightHand,
    setPinRightHand,
    previewShoulderTwist,
    applyOverlapInertia,
    delayArmsFollow,
    polishCurrentClip,
    locale,
    setLocale,
    lockedJoints,
    hiddenJoints,
    toggleJointLock,
    toggleJointHidden,
    showInspector,
    setShowInspector,
    showTimeline,
    setShowTimeline,
    timelineMode,
    setTimelineMode,
    curveChannel,
    setCurveChannel,
    pxPerFrame,
    setPxPerFrame,
    selectedKeys,
    setSelectedKeys,
    scratchPose,
    wsConnected,
    wsEverConnected,
    saveStatus,
    aiFlashAt,
    clipLoaded,
    currentPose,
    currentFK,
    currentKeyframe,
    getLatestClip,
    getLatestFrame,
    getLatestPose,
    beginTransaction,
    previewClip,
    commitTransaction,
    cancelTransaction,
    previewJointAtCurrentFrame,
    updateJointAtFrame,
    updateCurveKeyValue,
    updateJointAtCurrentFrame,
    applyTrackOverride,
    keyCurrentPose,
    deleteKeyframeAt,
    deleteSelectedKeys,
    moveKeyframe,
    duplicateSelectedKeys,
    copyPoseOrKeys,
    pastePoseOrKeys,
    jumpToAdjacentKeyframe,
    cycleJoint,
    resetJointAtCurrentFrame,
    plantFeetAtCurrentFrame,
    centerAndPlantFeetAtCurrentFrame,
    reattachSocketsAtCurrentFrame,
    mirrorCurrentPose,
    mirrorWholeClip,
    completeMirrorCycle,
    resetClipToRest,
    setKeyframeTangentMode,
    setKeyframeTangentHandle,
    simplifyClipToBezier,
    previewBreakdown,
    trailFalloff,
    setTrailFalloff,
    previewTrajectoryNode,
    activeProps,
    customGlbUrls,
    setClipProps,
    selectQuickProp,
    updateProp,
    removeProp,
    loadCustomGlbFile,
    saveProjectToDisk,
    saveCurrentClipLocal,
    importExternalFile,
    downloadExport,
    undo,
    redo,
    canUndo,
    canRedo,
    undoLabel,
    redoLabel,
    historyOverview,
    compareVersion,
    createCheckpoint,
    toggleCompareVersion,
    restoreVersion,
    deleteVersion,
    toasts,
    pushToast,
    dismissToast,
    hierarchy: R6_HIERARCHY_ORDER,
  };
}

function triggerBrowserDownload(filename: string, text: string, mime: string) {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export type StudioStore = ReturnType<typeof useStudioStore>;
