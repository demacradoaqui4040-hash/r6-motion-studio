import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { R6_HIERARCHY_ORDER } from "../shared/rigSchema.js";
import { InspectorPanel } from "./components/InspectorPanel.js";
import { ProjectModal } from "./components/ProjectModal.js";
import { RotoscopeDrawer } from "./components/RotoscopeDrawer.js";
import { StudioErrorBoundary } from "./components/StudioErrorBoundary.js";
import { TimelinePanel } from "./components/TimelinePanel.js";
import { TopCommandBar } from "./components/TopCommandBar.js";
import { VersionDrawer } from "./components/VersionDrawer.js";
import { ViewportStage } from "./components/ViewportStage.js";
import { getStrings } from "./state/i18n.js";
import { DEFAULT_ROTOSCOPE_STATE, type RotoscopeLandmarkKey, type RotoscopeState } from "./state/rotoscopeTypes.js";
import { isSnapshotRoute } from "./state/sessionStorage.js";
import { useStudioStore } from "./state/useStudioStore.js";

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

export function App() {
  const store = useStudioStore();
  const storeRef = useRef(store);
  storeRef.current = store;

  const [versionsOpen, setVersionsOpen] = useState(false);
  const [rotoOpen, setRotoOpen] = useState(false);
  const [rotoscope, setRotoscope] = useState<RotoscopeState>(DEFAULT_ROTOSCOPE_STATE);
  const [projectOpen, setProjectOpen] = useState(false);
  const [saveDialogOpen, setSaveDialogOpen] = useState(false);
  const [checkpointLabel, setCheckpointLabel] = useState("");
  const snapshotMode = isSnapshotRoute();
  const t = getStrings(store.locale);

  useEffect(() => {
    const onOpenProject = () => setProjectOpen(true);
    window.addEventListener("r6studio:open-project", onOpenProject);
    return () => window.removeEventListener("r6studio:open-project", onOpenProject);
  }, []);

  useEffect(() => {
    if (snapshotMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const s = storeRef.current;
      const mod = e.ctrlKey || e.metaKey;

      if (mod && e.key.toLowerCase() === "o") {
        e.preventDefault();
        setProjectOpen(true);
        return;
      }
      if (mod && e.altKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void s.saveProjectToDisk();
        return;
      }
      if (mod && e.key.toLowerCase() === "z" && !e.shiftKey) {
        if (isTypingTarget(e.target)) return;
        e.preventDefault();
        s.undo();
        return;
      }
      if (mod && (e.key.toLowerCase() === "y" || (e.shiftKey && e.key.toLowerCase() === "z"))) {
        if (isTypingTarget(e.target)) return;
        e.preventDefault();
        s.redo();
        return;
      }
      if (mod && !e.altKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        setCheckpointLabel("");
        setSaveDialogOpen(true);
        return;
      }
      if (mod && e.key.toLowerCase() === "h") {
        e.preventDefault();
        setVersionsOpen((v) => !v);
        return;
      }
      if (mod && e.key.toLowerCase() === "c") {
        if (isTypingTarget(e.target)) return;
        e.preventDefault();
        s.copyPoseOrKeys(e.shiftKey);
        return;
      }
      if (mod && e.key.toLowerCase() === "v") {
        if (isTypingTarget(e.target)) return;
        e.preventDefault();
        s.pastePoseOrKeys();
        return;
      }

      if (isTypingTarget(e.target) || projectOpen || saveDialogOpen) return;

      if (e.key === "Escape" && s.playing) {
        e.preventDefault();
        s.setPlaying(false);
        return;
      }

      if (e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        s.keyCurrentPose(true);
        return;
      }
      if (e.shiftKey && e.key.toLowerCase() === "d") {
        e.preventDefault();
        s.duplicateSelectedKeys(2);
        return;
      }
      if (e.shiftKey && e.key.toLowerCase() === "l") {
        e.preventDefault();
        s.setClip({ ...s.clip, loop: !s.clip.loop }, "Toggle Loop");
        return;
      }
      if (!mod && e.shiftKey && e.key.toLowerCase() === "z") {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent("r6studio:fit-timeline"));
        return;
      }

      if (e.code === "Space") {
        e.preventDefault();
        if (e.repeat) return;
        s.togglePlayback();
      } else if (e.key === "Tab") {
        e.preventDefault();
        s.cycleJoint(e.shiftKey ? -1 : 1);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        s.setPlaying(false);
        s.setFrame((f) => f - (e.shiftKey ? 5 : 1));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        s.setPlaying(false);
        s.setFrame((f) => f + (e.shiftKey ? 5 : 1));
      } else if (e.key === "[") {
        e.preventDefault();
        s.jumpToAdjacentKeyframe(-1, e.shiftKey);
      } else if (e.key === "]") {
        e.preventDefault();
        s.jumpToAdjacentKeyframe(1, e.shiftKey);
      } else if (e.key === "Home") {
        e.preventDefault();
        s.setPlaying(false);
        s.setFrame(0);
      } else if (e.key === "End") {
        e.preventDefault();
        s.setPlaying(false);
        s.setFrame(s.clip.durationFrames);
      } else if (e.key === "w" || e.key === "W") {
        s.setGizmoMode("translate");
      } else if (e.key === "e" || e.key === "E") {
        s.setGizmoMode("rotate");
      } else if (e.key === "q" || e.key === "Q") {
        s.setGizmoSpace(s.gizmoSpace === "local" ? "world" : "local");
      } else if (e.key === "k" || e.key === "K") {
        e.preventDefault();
        s.keyCurrentPose(false);
      } else if (e.key === "a" || e.key === "A") {
        e.preventDefault();
        s.setAutoKey((v) => !v);
      } else if (e.key === "l" || e.key === "L") {
        e.preventDefault();
        s.setFloorLock((v) => !v);
      } else if ((e.key === "r" || e.key === "R") && e.altKey) {
        e.preventDefault();
        s.resetJointAtCurrentFrame();
      } else if ((e.key === "g" || e.key === "G") && !e.altKey) {
        e.preventDefault();
        s.setOverlays((o) => ({ ...o, ghosts: !o.ghosts }));
      } else if ((e.key === "b" || e.key === "B") && !e.altKey && !mod) {
        e.preventDefault();
        if (e.shiftKey) {
          s.setOverlays((o) => ({ ...o, xrayRig: !o.xrayRig }));
        } else {
          s.setOverlays((o) => ({ ...o, bones: !o.bones }));
        }
      } else if (e.key === "f" || e.key === "F") {
        e.preventDefault();
        s.triggerCameraPreset("focus");
      } else if (e.key === "c" || e.key === "C") {
        e.preventDefault();
        s.setTimelineMode(s.timelineMode === "dope" ? "curve" : "dope");
      } else if (e.key === "i" || e.key === "I") {
        e.preventDefault();
        s.setShowInspector((v) => !v);
      } else if (e.key === "t" || e.key === "T") {
        e.preventDefault();
        s.setShowTimeline((v) => !v);
      } else if (e.key === "1") {
        s.triggerCameraPreset("threeQuarter");
      } else if (e.key === "2") {
        s.triggerCameraPreset("front");
      } else if (e.key === "3") {
        s.triggerCameraPreset("side");
      } else if (e.key === "4") {
        s.triggerCameraPreset("top");
      } else if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        s.deleteSelectedKeys();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [projectOpen, saveDialogOpen, snapshotMode]);

  return (
    <StudioErrorBoundary scopeLabel="R6 Motion Studio" getBackupClip={store.getLatestClip}>
      <div
        className="w-screen h-screen flex flex-col bg-[#111214] text-[#F2F3F5] overflow-hidden"
        data-clip-loaded={store.clipLoaded ? "1" : "0"}
        data-active-clip={store.clip.name}
        data-key-count={R6_HIERARCHY_ORDER.reduce((acc, j) => acc + (store.clip.tracks[j]?.length ?? 0), 0)}
      >
        {!snapshotMode && (
          <TopCommandBar
            store={store}
            onOpenVersions={() => {
              setRotoOpen(false);
              setVersionsOpen((v) => !v);
            }}
            onOpenProject={() => setProjectOpen(true)}
            onOpenRotoscope={() => {
              setVersionsOpen(false);
              setRotoOpen((v) => !v);
            }}
            versionsOpen={versionsOpen}
            rotoscopeOpen={rotoOpen}
            rotoscopeActive={Boolean(rotoscope.session && rotoscope.visible)}
          />
        )}

        <div className="flex-1 flex min-h-0 min-w-0 relative">
          <StudioErrorBoundary scopeLabel="Viewport 3D" getBackupClip={store.getLatestClip}>
            <ViewportStage
              store={store}
              rotoscope={rotoscope}
              onUpdatePin={(videoFrame: number, key: RotoscopeLandmarkKey, pt: [number, number]) => {
                setRotoscope((prev) => ({
                  ...prev,
                  pinsByFrame: {
                    ...prev.pinsByFrame,
                    [videoFrame]: {
                      ...(prev.pinsByFrame[videoFrame] ?? {}),
                      [key]: pt,
                    },
                  },
                }));
              }}
            />
          </StudioErrorBoundary>
          {!snapshotMode && store.showInspector && <InspectorPanel store={store} />}
          {!snapshotMode && (
            <VersionDrawer
              open={versionsOpen}
              onClose={() => setVersionsOpen(false)}
              store={store}
            />
          )}
          {!snapshotMode && (
            <RotoscopeDrawer
              open={rotoOpen}
              onClose={() => setRotoOpen(false)}
              store={store}
              rotoscope={rotoscope}
              setRotoscope={setRotoscope}
            />
          )}
        </div>

        {!snapshotMode && store.showTimeline && <TimelinePanel store={store} />}

        <ProjectModal open={projectOpen} onClose={() => setProjectOpen(false)} store={store} />

        {/* Save Checkpoint Dialog */}
        {saveDialogOpen && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t.checkpointTitle}
            className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[2px] flex items-center justify-center"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setSaveDialogOpen(false);
            }}
          >
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void store.createCheckpoint(checkpointLabel.trim() || undefined);
                setSaveDialogOpen(false);
              }}
              className="studio-panel-in w-[380px] rounded-xl bg-[#18191C] border border-white/[0.1] shadow-2xl p-4 space-y-3"
            >
              <div className="text-[13px] font-semibold text-[#F2F3F5]">
                {t.checkpointTitle} — {store.clip.name}
              </div>
              <input
                autoFocus
                value={checkpointLabel}
                onChange={(e) => setCheckpointLabel(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") setSaveDialogOpen(false);
                }}
                placeholder={t.checkpointPlaceholder}
                className="w-full h-8 rounded-lg bg-[#111214] border border-white/[0.1] px-2.5 text-xs text-[#F2F3F5] placeholder-[#6E737F] outline-none focus:border-[#D93842]/70"
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setSaveDialogOpen(false)}
                  className="h-8 px-3 rounded-lg bg-[#222328] hover:bg-[#2D2F36] text-[11px] text-[#A0A4AE] hover:text-[#F2F3F5]"
                >
                  {t.cancelBtn}
                </button>
                <button
                  type="submit"
                  className="pro-btn-crimson h-8 px-3.5 rounded-lg text-[11px] font-medium text-white"
                >
                  {t.saveSnapshotBtn}
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Toast Stack */}
        {!snapshotMode && store.toasts.length > 0 && (
          <div className="fixed bottom-[284px] left-1/2 -translate-x-1/2 z-40 flex flex-col items-center gap-1.5 pointer-events-none">
            {store.toasts.map((toast) => (
              <div
                key={toast.id}
                className={`pro-glass-capsule pointer-events-auto h-8 px-3.5 rounded-full flex items-center gap-2 text-[11px] font-medium shadow-xl ${
                  toast.tone === "success"
                    ? "text-[#7EE787] border-[#52C168]/30"
                    : toast.tone === "warn"
                      ? "text-[#FF8F96] border-[#D93842]/35"
                      : "text-[#F2F3F5]"
                }`}
              >
                <span>{toast.message}</span>
                {toast.actionLabel && toast.onAction && (
                  <button
                    type="button"
                    onClick={() => {
                      toast.onAction?.();
                      store.dismissToast(toast.id);
                    }}
                    className="px-1.5 py-0.5 rounded bg-white/[0.12] hover:bg-white/[0.2] text-[10px]"
                  >
                    {toast.actionLabel}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => store.dismissToast(toast.id)}
                  className="text-[#767D8D] hover:text-[#ECEEF2]"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </StudioErrorBoundary>
  );
}
