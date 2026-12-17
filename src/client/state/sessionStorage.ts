import type { JointName, RigClip, Vec3 } from "../../shared/types.js";
import type { StudioLocale } from "./i18n.js";

export type SkinPreset = "clean-r6" | "mannequin" | "sumo";
export type GizmoMode = "rotate" | "translate";
export type GizmoSpace = "local" | "world";
export type PoseCompareMode = "side" | "contour";

export interface StageOverlays {
  trails: boolean;
  ghosts: boolean;
  grid: boolean;
  com: boolean;
  bones: boolean;
  xrayRig: boolean;
}

export interface CameraSnapshot {
  position: Vec3;
  target: Vec3;
}

export interface UndoEntry {
  clip: RigClip;
  label: string;
  frame: number;
  selectedJoint: JointName;
  timestamp: number;
}

export interface StudioSessionSnapshot {
  locale: StudioLocale;
  activeProject?: string;
  activeClip?: string;
  frameByClip: Record<string, number>;
  selectedJoint: JointName;
  gizmoMode: GizmoMode;
  gizmoSpace: GizmoSpace;
  skin: SkinPreset;
  playbackSpeed: number;
  overlays: StageOverlays;
  poseCompareMode: PoseCompareMode;
  autoKey: boolean;
  floorLock: boolean;
  pinFeet: boolean;
  stabilizeHead: boolean;
  hipPivot: boolean;
  isolateArms: boolean;
  counterBalance: boolean;
  autoShoulder: boolean;
  showInspector: boolean;
  showTimeline: boolean;
  timelineMode: "dope" | "curve";
  curveChannel: "rot" | "pos";
  pxPerFrame: number;
  camera: CameraSnapshot | null;
  compareVersionByClip: Record<string, string | null>;
}

const LEGACY_SESSION_KEY = "r6_motion_studio_session_v1";
const SESSION_KEY = "r6_motion_studio_session_v2";
const DB_NAME = "r6_motion_studio_db_v1";
const STORE_NAME = "clip_undo_history";
const MAX_UNDO_ENTRIES = 60;

export const DEFAULT_STAGE_OVERLAYS: StageOverlays = {
  trails: true,
  ghosts: false,
  grid: true,
  com: true,
  bones: false,
  xrayRig: false,
};

export const DEFAULT_STUDIO_SESSION: StudioSessionSnapshot = {
  locale: "es",
  frameByClip: {},
  selectedJoint: "Right Arm",
  gizmoMode: "rotate",
  gizmoSpace: "local",
  skin: "clean-r6",
  playbackSpeed: 1,
  overlays: { ...DEFAULT_STAGE_OVERLAYS },
  poseCompareMode: "side",
  autoKey: true,
  floorLock: true,
  pinFeet: false,
  stabilizeHead: true,
  hipPivot: true,
  isolateArms: false,
  counterBalance: false,
  autoShoulder: true,
  showInspector: true,
  showTimeline: true,
  timelineMode: "dope",
  curveChannel: "rot",
  pxPerFrame: 20,
  camera: null,
  compareVersionByClip: {},
};

export function isSnapshotRoute(): boolean {
  try {
    return new URLSearchParams(window.location.search).get("snapshot") === "1";
  } catch {
    return false;
  }
}

export function loadStudioSession(): StudioSessionSnapshot {
  if (isSnapshotRoute()) {
    return {
      ...DEFAULT_STUDIO_SESSION,
      overlays: { ...DEFAULT_STAGE_OVERLAYS },
      frameByClip: {},
      compareVersionByClip: {},
    };
  }
  try {
    const raw = window.localStorage.getItem(SESSION_KEY);
    if (!raw) {
      // Carry over only active clip & frame positions from v1 so old noisy overlays reset cleanly
      const legacyRaw = window.localStorage.getItem(LEGACY_SESSION_KEY);
      let migratedClip: string | undefined;
      let migratedFrames: Record<string, number> = {};
      if (legacyRaw) {
        try {
          const legacyParsed = JSON.parse(legacyRaw) as Partial<StudioSessionSnapshot>;
          migratedClip = legacyParsed.activeClip;
          migratedFrames = { ...(legacyParsed.frameByClip ?? {}) };
        } catch {
          // Ignore malformed legacy session
        }
      }
      return {
        ...DEFAULT_STUDIO_SESSION,
        activeClip: migratedClip,
        overlays: { ...DEFAULT_STAGE_OVERLAYS },
        frameByClip: migratedFrames,
        compareVersionByClip: {},
      };
    }
    const parsed = JSON.parse(raw) as Partial<StudioSessionSnapshot> & {
      skin?: string;
      overlays?: Partial<StageOverlays>;
    };
    const rawSkin = parsed.skin;
    const safeSkin: SkinPreset =
      rawSkin === "clean-r6" || rawSkin === "mannequin" || rawSkin === "sumo"
        ? rawSkin
        : DEFAULT_STUDIO_SESSION.skin;
    return {
      ...DEFAULT_STUDIO_SESSION,
      ...parsed,
      skin: safeSkin,
      poseCompareMode: parsed.poseCompareMode === "contour" ? "contour" : "side",
      overlays: {
        trails: parsed.overlays?.trails ?? DEFAULT_STAGE_OVERLAYS.trails,
        ghosts: parsed.overlays?.ghosts ?? DEFAULT_STAGE_OVERLAYS.ghosts,
        grid: parsed.overlays?.grid ?? DEFAULT_STAGE_OVERLAYS.grid,
        com: parsed.overlays?.com ?? DEFAULT_STAGE_OVERLAYS.com,
        bones: parsed.overlays?.bones ?? DEFAULT_STAGE_OVERLAYS.bones,
        xrayRig: parsed.overlays?.xrayRig ?? DEFAULT_STAGE_OVERLAYS.xrayRig,
      },
      frameByClip: { ...(parsed.frameByClip ?? {}) },
      compareVersionByClip: { ...(parsed.compareVersionByClip ?? {}) },
    };
  } catch {
    return {
      ...DEFAULT_STUDIO_SESSION,
      overlays: { ...DEFAULT_STAGE_OVERLAYS },
      frameByClip: {},
      compareVersionByClip: {},
    };
  }
}

export function saveStudioSessionPatch(patch: Partial<StudioSessionSnapshot>): void {
  if (isSnapshotRoute()) return;
  try {
    const current = loadStudioSession();
    const next: StudioSessionSnapshot = {
      ...current,
      ...patch,
      overlays: patch.overlays ? { ...current.overlays, ...patch.overlays } : current.overlays,
      frameByClip: patch.frameByClip ? { ...current.frameByClip, ...patch.frameByClip } : current.frameByClip,
      compareVersionByClip: patch.compareVersionByClip
        ? { ...current.compareVersionByClip, ...patch.compareVersionByClip }
        : current.compareVersionByClip,
    };
    window.localStorage.setItem(SESSION_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota or private-mode errors gracefully
  }
}

const memoryUndoFallback = new Map<string, { undo: UndoEntry[]; redo: UndoEntry[] }>();

function openHistoryDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined" || isSnapshotRoute()) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "clipName" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function loadClipUndoHistory(clipName: string): Promise<{ undo: UndoEntry[]; redo: UndoEntry[] }> {
  const mem = memoryUndoFallback.get(clipName);
  const db = await openHistoryDb();
  if (!db) {
    return mem ? { undo: [...mem.undo], redo: [...mem.redo] } : { undo: [], redo: [] };
  }
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const getReq = store.get(clipName);
      getReq.onsuccess = () => {
        const row = getReq.result as { undo?: UndoEntry[]; redo?: UndoEntry[] } | undefined;
        resolve({
          undo: Array.isArray(row?.undo) ? row!.undo.slice(-MAX_UNDO_ENTRIES) : mem?.undo ?? [],
          redo: Array.isArray(row?.redo) ? row!.redo.slice(-MAX_UNDO_ENTRIES) : mem?.redo ?? [],
        });
      };
      getReq.onerror = () => resolve(mem ? { undo: [...mem.undo], redo: [...mem.redo] } : { undo: [], redo: [] });
    } catch {
      resolve(mem ? { undo: [...mem.undo], redo: [...mem.redo] } : { undo: [], redo: [] });
    }
  });
}

export async function saveClipUndoHistory(
  clipName: string,
  undo: UndoEntry[],
  redo: UndoEntry[]
): Promise<void> {
  const trimmedUndo = undo.slice(-MAX_UNDO_ENTRIES);
  const trimmedRedo = redo.slice(-MAX_UNDO_ENTRIES);
  memoryUndoFallback.set(clipName, { undo: trimmedUndo, redo: trimmedRedo });

  const db = await openHistoryDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put({
        clipName,
        undo: trimmedUndo,
        redo: trimmedRedo,
        updatedAt: Date.now(),
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}
