import {
  Bone,
  Crosshair,
  Eye,
  EyeOff,
  Film,
  FlipHorizontal2,
  Layers,
  Loader2,
  Pin,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type {
  RotoscopeCameraChoice,
  RotoscopePreset,
  RotoscopeSessionData,
  RotoscopeSolvedFrameData,
  RotoscopeState,
} from "../state/rotoscopeTypes.js";
import type { StudioStore } from "../state/useStudioStore.js";

interface Props {
  open: boolean;
  onClose: () => void;
  store: StudioStore;
  rotoscope: RotoscopeState;
  setRotoscope: React.Dispatch<React.SetStateAction<RotoscopeState>>;
}

export function RotoscopeDrawer({ open, onClose, store, rotoscope, setRotoscope }: Props) {
  const [presets, setPresets] = useState<RotoscopePreset[]>([]);
  const [selectedPresetId, setSelectedPresetId] = useState<string>("");
  const [startSec, setStartSec] = useState<number>(147.65);
  const [durationSec, setDurationSec] = useState<number>(0.6);
  const [fps, setFps] = useState<number>(60);
  const [uploadedFile, setUploadedFile] = useState<{ fileName: string; dataBase64: string } | null>(null);
  const [extracting, setExtracting] = useState(false);
  const [solving, setSolving] = useState(false);

  const [camChoice, setCamChoice] = useState<RotoscopeCameraChoice>("three_quarter_back");
  const [autoCamYaw, setAutoCamYaw] = useState(true);
  const [simplify, setSimplify] = useState(true);
  const [groundClamp, setGroundClamp] = useState(true);
  const [stabilizeHead, setStabilizeHead] = useState(true);
  const [isCycle, setIsCycle] = useState(false);
  const [targetClipName, setTargetClipName] = useState("ego-sprint-roto");
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const es = store.locale === "es";

  useEffect(() => {
    if (!open) return;
    fetch("/api/rotoscope/presets")
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { presets?: RotoscopePreset[] } | null) => {
        if (!data?.presets) return;
        setPresets(data.presets);
        if (!selectedPresetId && data.presets.length > 0) {
          const first = data.presets[0];
          setSelectedPresetId(first.id);
          setStartSec(first.startSec);
          setDurationSec(first.durationSec);
          setFps(first.fps);
          if (first.suggestedClip) setTargetClipName(first.suggestedClip);
          if (first.defaultCamera) setCamChoice(first.defaultCamera);
        }
      })
      .catch(() => undefined);
  }, [open, selectedPresetId]);

  useEffect(() => {
    if (!rotoscope.session && store.clip.name && !selectedPresetId) {
      setTargetClipName(`${store.clip.name}-roto`);
    }
  }, [store.clip.name, rotoscope.session, selectedPresetId]);

  if (!open) return null;

  const activePreset = presets.find((p) => p.id === selectedPresetId) ?? null;
  const activeVideoFrame = rotoscope.session
    ? Math.max(
        0,
        Math.min(rotoscope.session.frameCount - 1, Math.round(store.frame + rotoscope.frameOffset))
      )
    : 0;
  const currentPinsCount = Object.keys(rotoscope.pinsByFrame[activeVideoFrame] ?? {}).length;

  const handleFileUpload = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const b64 = result.includes(",") ? result.split(",")[1] : result;
      setUploadedFile({ fileName: file.name, dataBase64: b64 });
      const cleanBase = file.name.replace(/\.[^.]+$/, "").replace(/[^a-zA-Z0-9_-]/g, "-");
      if (cleanBase) setTargetClipName(`${cleanBase}-roto`);
      store.pushToast(es ? `Video listo: ${file.name}` : `Video ready: ${file.name}`, "neutral");
    };
    reader.readAsDataURL(file);
  };

  const runExtract = async () => {
    if (!uploadedFile && !activePreset) {
      store.pushToast(es ? "Elige un preset o sube un video MP4/WebM" : "Pick a preset or upload MP4/WebM", "warn");
      return;
    }
    setExtracting(true);
    try {
      const res = await fetch("/api/rotoscope/extract", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          uploadedFile
            ? {
                fileName: uploadedFile.fileName,
                dataBase64: uploadedFile.dataBase64,
                startSec,
                durationSec,
                fps,
                maxFrames: 60,
              }
            : {
                videoPath: activePreset!.videoPath,
                startSec,
                durationSec,
                fps,
                maxFrames: 60,
              }
        ),
      });
      const data = (await res.json()) as { session?: RotoscopeSessionData; error?: string };
      if (!res.ok || !data.session) {
        throw new Error(data.error || "Error extrayendo frames");
      }
      setRotoscope((prev) => ({
        ...prev,
        session: data.session!,
        visible: true,
        showSkeleton: true,
        pinsByFrame: {},
        solvedFrames: {},
        lastAvgIou: null,
        lastSelfCollisions: null,
      }));
      store.setOverlays((o) => ({ ...o, bones: true, xrayRig: true }));
      store.pushToast(
        es
          ? `Rotoscopia lista: ${data.session.frameCount} frames · 11 huesos detectados`
          : `Rotoscope ready: ${data.session.frameCount} frames · 11 bones tracked`,
        "success"
      );
    } catch (err) {
      store.pushToast(err instanceof Error ? err.message : String(err), "warn");
    } finally {
      setExtracting(false);
    }
  };

  const resolveCameraPayload = () => {
    if (camChoice === "viewport" && store.cameraSnapshot) {
      return {
        position: store.cameraSnapshot.position,
        target: store.cameraSnapshot.target,
        fovDeg: 42,
      };
    }
    const map: Record<Exclude<RotoscopeCameraChoice, "viewport">, { yawDeg: number; pitchDeg: number; dist: number; fovDeg: number }> = {
      side_right: { yawDeg: 105, pitchDeg: 22, dist: 8.2, fovDeg: 44 },
      side_left: { yawDeg: -105, pitchDeg: 22, dist: 8.2, fovDeg: 44 },
      back: { yawDeg: 180, pitchDeg: 22, dist: 8.2, fovDeg: 44 },
      three_quarter_back: { yawDeg: 145, pitchDeg: 22, dist: 8.2, fovDeg: 44 },
      front: { yawDeg: 0, pitchDeg: 20, dist: 8.2, fovDeg: 44 },
    };
    return camChoice === "viewport" ? map.side_right : map[camChoice];
  };

  const runSolve = async (singleFrameOnly: boolean) => {
    if (!rotoscope.session) return;
    setSolving(true);
    try {
      const cleanName = targetClipName.trim() || "roto-clip";
      const res = await fetch(`/api/rotoscope/sessions/${encodeURIComponent(rotoscope.session.id)}/solve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          camera: resolveCameraPayload(),
          autoCamYaw,
          pinsByFrame: rotoscope.pinsByFrame,
          propagatePins: true,
          step: singleFrameOnly ? 1 : 2,
          ...(singleFrameOnly ? { solveFrames: [activeVideoFrame] } : {}),
          targetClipName: cleanName,
          applyToClip: true,
          isCycle: !singleFrameOnly && isCycle,
          groundClamp,
          stabilizeHead,
          simplifyTolDeg: simplify ? 3.5 : 0,
        }),
      });
      const data = (await res.json()) as {
        avgIou?: number;
        selfCollisionFrames?: number;
        keyframeCount?: number;
        frames?: RotoscopeSolvedFrameData[];
        clip?: { name: string };
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || "Solve failed");

      const nextSolved: Record<number, RotoscopeSolvedFrameData> = singleFrameOnly
        ? { ...rotoscope.solvedFrames }
        : {};
      for (const sf of data.frames ?? []) {
        nextSolved[sf.frame] = sf;
      }
      setRotoscope((prev) => ({
        ...prev,
        solvedFrames: nextSolved,
        lastAvgIou: data.avgIou ?? prev.lastAvgIou,
        lastSelfCollisions: data.selfCollisionFrames ?? prev.lastSelfCollisions,
      }));

      if (data.clip?.name) {
        await store.fetchClip(data.clip.name);
        if (singleFrameOnly) {
          store.setFrame(activeVideoFrame);
        } else {
          store.setFrame(0);
        }
      }

      const iouPct = Math.round((data.avgIou ?? 0) * 100);
      store.pushToast(
        singleFrameOnly
          ? es
            ? `Frame ${activeVideoFrame} ajustado (${iouPct}% silueta)`
            : `Frame ${activeVideoFrame} fitted (${iouPct}% IoU)`
          : es
            ? `Huesos detectados: ${data.clip?.name ?? cleanName} (${iouPct}% silueta, ${data.keyframeCount ?? 0} keys)`
            : `Tracked ${data.clip?.name ?? cleanName} (${iouPct}% IoU, ${data.keyframeCount ?? 0} keys)`,
        "success"
      );
    } catch (err) {
      store.pushToast(err instanceof Error ? err.message : String(err), "warn");
    } finally {
      setSolving(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-label={es ? "Rotoscopia 3D y Auto-Huesos" : "3D Rotoscope & Bone Tracker"}
      className="studio-panel-in fixed top-12 right-3.5 z-40 w-[344px] max-h-[calc(100vh-92px)] rounded-[14px] bg-[#18191C]/96 backdrop-blur-xl border border-white/[0.1] shadow-[0_24px_64px_rgba(0,0,0,0.68)] flex flex-col overflow-hidden select-none"
    >
      {/* Header */}
      <div className="px-3.5 py-2.5 border-b border-white/[0.08] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Film className="w-3.5 h-3.5 text-[#38D9FF]" />
          <span className="font-display text-[12px] font-semibold text-[#F2F3F5]">
            {es ? "Rotoscopia + Huesos R6" : "Rotoscope + R6 Tracker"}
          </span>
          {rotoscope.session && (
            <span className="text-[10px] font-mono-tabular px-1.5 py-0.5 rounded bg-[#38D9FF]/15 text-[#7AE7FF]">
              {rotoscope.session.frameCount}f
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={es ? "Cerrar" : "Close"}
          className="h-6 w-6 rounded hover:bg-white/[0.08] text-[#A0A4AE] hover:text-[#F2F3F5] flex items-center justify-center"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5 text-[11px]">
        {/* Section 1: Video Source & Extraction */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-[#8E939E]">
              {es ? "1. Video de referencia" : "1. Reference Video"}
            </span>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="h-6 px-2 rounded-[6px] bg-[#222328] hover:bg-[#2D2F36] text-[10px] text-[#F2F3F5] flex items-center gap-1"
            >
              <Upload className="w-3 h-3 text-[#38D9FF]" />
              <span>{es ? "Subir MP4/WebM" : "Upload MP4/WebM"}</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleFileUpload(f);
                e.currentTarget.value = "";
              }}
            />
          </div>

          {uploadedFile ? (
            <div className="px-2.5 py-1.5 rounded-[8px] bg-[#38D9FF]/10 border border-[#38D9FF]/30 flex items-center justify-between text-[11px]">
              <span className="truncate text-[#7AE7FF]">{uploadedFile.fileName}</span>
              <button
                type="button"
                onClick={() => setUploadedFile(null)}
                className="text-[10px] text-[#A0A4AE] hover:text-white ml-2"
              >
                ×
              </button>
            </div>
          ) : (
            <select
              value={selectedPresetId}
              onChange={(e) => {
                const id = e.target.value;
                setSelectedPresetId(id);
                const found = presets.find((p) => p.id === id);
                if (found) {
                  setStartSec(found.startSec);
                  setDurationSec(found.durationSec);
                  setFps(found.fps);
                  if (found.suggestedClip) setTargetClipName(found.suggestedClip);
                  if (found.defaultCamera) setCamChoice(found.defaultCamera);
                }
              }}
              className="w-full h-8 px-2.5 rounded-[8px] bg-[#111214] border border-white/[0.1] text-[11px] text-[#F2F3F5] outline-none focus:border-[#38D9FF]"
            >
              {presets.length === 0 ? (
                <option value="">{es ? "Sube un video o coloca MP4 en references/" : "Upload a video"}</option>
              ) : (
                presets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label} ({p.startSec}s)
                  </option>
                ))
              )}
            </select>
          )}

          <div className="grid grid-cols-3 gap-1.5">
            <label className="space-y-0.5">
              <span className="text-[10px] text-[#6E737F]">{es ? "Inicio (s)" : "Start (s)"}</span>
              <input
                type="number"
                step="0.05"
                min={0}
                value={startSec}
                onChange={(e) => setStartSec(Math.max(0, Number(e.target.value)))}
                className="w-full h-7 px-2 rounded-[7px] bg-[#111214] border border-white/[0.08] font-mono-tabular text-[11px] text-[#F2F3F5] outline-none focus:border-[#38D9FF]"
              />
            </label>
            <label className="space-y-0.5">
              <span className="text-[10px] text-[#6E737F]">{es ? "Duración (s)" : "Length (s)"}</span>
              <input
                type="number"
                step="0.05"
                min={0.1}
                max={3}
                value={durationSec}
                onChange={(e) => setDurationSec(Math.max(0.1, Math.min(3, Number(e.target.value))))}
                className="w-full h-7 px-2 rounded-[7px] bg-[#111214] border border-white/[0.08] font-mono-tabular text-[11px] text-[#F2F3F5] outline-none focus:border-[#38D9FF]"
              />
            </label>
            <label className="space-y-0.5">
              <span className="text-[10px] text-[#6E737F]">FPS</span>
              <input
                type="number"
                step="1"
                min={12}
                max={60}
                value={fps}
                onChange={(e) => setFps(Math.max(12, Math.min(60, Math.round(Number(e.target.value)))))}
                className="w-full h-7 px-2 rounded-[7px] bg-[#111214] border border-white/[0.08] font-mono-tabular text-[11px] text-[#F2F3F5] outline-none focus:border-[#38D9FF]"
              />
            </label>
          </div>

          <button
            type="button"
            disabled={extracting || (!uploadedFile && !activePreset)}
            onClick={() => void runExtract()}
            className="w-full h-8 rounded-[8px] bg-[#222328] hover:bg-[#2D2F36] border border-[#38D9FF]/35 text-[#7AE7FF] font-medium flex items-center justify-center gap-1.5 disabled:opacity-40"
          >
            {extracting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Film className="w-3.5 h-3.5" />}
            <span>
              {extracting
                ? es
                  ? "Extrayendo y detectando..."
                  : "Extracting & tracking..."
                : es
                  ? "Extraer Frames + Detectar Silueta"
                  : "Extract Frames + Detect Silhouette"}
            </span>
          </button>
        </div>

        {/* Section 2: Visual Rotoscope Layer */}
        {rotoscope.session && (
          <div className="pt-3 border-t border-white/[0.08] space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-[#8E939E]">
                {es ? "2. Visor Rotoscopia" : "2. Rotoscope Overlay"}
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setRotoscope((p) => ({ ...p, visible: !p.visible }))}
                  className={`h-6 px-2 rounded-[6px] text-[10px] flex items-center gap-1 ${
                    rotoscope.visible
                      ? "bg-[#38D9FF]/18 text-[#7AE7FF] border border-[#38D9FF]/35"
                      : "bg-[#222328] text-[#A0A4AE]"
                  }`}
                >
                  {rotoscope.visible ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
                  <span>{rotoscope.visible ? "ON" : "OFF"}</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setRotoscope((p) => ({ ...p, layerMode: p.layerMode === "behind" ? "xray" : "behind" }))
                  }
                  className="h-6 px-2 rounded-[6px] bg-[#222328] hover:bg-[#2D2F36] text-[10px] text-[#F2F3F5]"
                >
                  {rotoscope.layerMode === "behind" ? (es ? "Detrás" : "Behind") : "X-Ray"}
                </button>
                <button
                  type="button"
                  onClick={() => setRotoscope((p) => ({ ...p, flipX: !p.flipX }))}
                  title={es ? "Voltear horizontal" : "Flip horizontal"}
                  className={`h-6 w-6 rounded-[6px] flex items-center justify-center ${
                    rotoscope.flipX ? "bg-[#38D9FF]/20 text-[#7AE7FF]" : "bg-[#222328] text-[#A0A4AE]"
                  }`}
                >
                  <FlipHorizontal2 className="w-3 h-3" />
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              {(
                [
                  [es ? "Opacidad" : "Opacity", rotoscope.opacity, 0.1, 1, 0.05, (v: number) => ({ opacity: v }), `${Math.round(rotoscope.opacity * 100)}%`],
                  [es ? "Escala" : "Scale", rotoscope.scale, 0.5, 2.5, 0.05, (v: number) => ({ scale: v }), `${rotoscope.scale.toFixed(2)}x`],
                  ["Offset X", rotoscope.offsetX, -40, 40, 1, (v: number) => ({ offsetX: v }), `${rotoscope.offsetX}%`],
                  ["Offset Y", rotoscope.offsetY, -40, 40, 1, (v: number) => ({ offsetY: v }), `${rotoscope.offsetY}%`],
                  [es ? "Desfase f" : "Frame +/-", rotoscope.frameOffset, -20, 20, 1, (v: number) => ({ frameOffset: v }), `${rotoscope.frameOffset >= 0 ? "+" : ""}${rotoscope.frameOffset}f`],
                ] as const
              ).map(([label, val, min, max, step, patchFn, display]) => (
                <div key={label} className="flex items-center gap-2 text-[10px] text-[#A0A4AE]">
                  <span className="w-16 shrink-0">{label}</span>
                  <input
                    type="range"
                    min={min}
                    max={max}
                    step={step}
                    value={val}
                    style={{ "--pct": `${((val - min) / (max - min)) * 100}%` } as React.CSSProperties}
                    onChange={(e) => {
                      const num = Number(e.target.value);
                      setRotoscope((p) => ({ ...p, ...patchFn(num) }));
                    }}
                    className="pro-slider flex-1"
                  />
                  <span className="w-10 text-right font-mono-tabular text-[#F2F3F5]">{display}</span>
                </div>
              ))}
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setRotoscope((p) => ({ ...p, showSkeleton: !p.showSkeleton }))}
                className={`flex-1 h-7 px-2 rounded-[7px] text-[10px] font-medium flex items-center justify-center gap-1 border ${
                  rotoscope.showSkeleton
                    ? "bg-[#52C168]/16 border-[#52C168]/40 text-[#7EE787]"
                    : "bg-[#222328] border-white/[0.06] text-[#A0A4AE]"
                }`}
              >
                <Crosshair className="w-3 h-3" />
                <span>{es ? "Silueta + Huesos" : "Silhouette + Bones"}</span>
              </button>
              <button
                type="button"
                onClick={() => setRotoscope((p) => ({ ...p, pinMode: !p.pinMode, showSkeleton: true }))}
                className={`flex-1 h-7 px-2 rounded-[7px] text-[10px] font-medium flex items-center justify-center gap-1 border ${
                  rotoscope.pinMode
                    ? "bg-[#E0B454]/20 border-[#E0B454]/50 text-[#FFD67A]"
                    : "bg-[#222328] border-white/[0.06] text-[#A0A4AE]"
                }`}
              >
                <Pin className="w-3 h-3" />
                <span>{es ? "Mover Pines 2D" : "Drag 2D Pins"}</span>
              </button>
              {currentPinsCount > 0 && (
                <button
                  type="button"
                  title={es ? "Limpiar pines de este frame" : "Clear pins on frame"}
                  onClick={() =>
                    setRotoscope((p) => {
                      const next = { ...p.pinsByFrame };
                      delete next[activeVideoFrame];
                      return { ...p, pinsByFrame: next };
                    })
                  }
                  className="h-7 w-7 rounded-[7px] bg-[#222328] hover:bg-[#D93842]/20 text-[#A0A4AE] hover:text-[#FF8F96] flex items-center justify-center"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => store.setOverlays((o) => ({ ...o, bones: !o.bones }))}
                className={`flex-1 h-7 px-2 rounded-[7px] text-[10px] font-medium flex items-center justify-center gap-1 border ${
                  store.overlays.bones
                    ? "bg-[#38D9FF]/16 border-[#38D9FF]/45 text-[#7AE7FF]"
                    : "bg-[#222328] border-white/[0.06] text-[#A0A4AE]"
                }`}
              >
                <Bone className="w-3 h-3" />
                <span>{es ? "Huesos 3D del Rig" : "3D Rig Bones"}</span>
              </button>
              <button
                type="button"
                onClick={() => store.setOverlays((o) => ({ ...o, xrayRig: !o.xrayRig }))}
                className={`flex-1 h-7 px-2 rounded-[7px] text-[10px] font-medium flex items-center justify-center gap-1 border ${
                  store.overlays.xrayRig
                    ? "bg-[#38D9FF]/16 border-[#38D9FF]/45 text-[#7AE7FF]"
                    : "bg-[#222328] border-white/[0.06] text-[#A0A4AE]"
                }`}
              >
                <Layers className="w-3 h-3" />
                <span>{es ? "Rig X-Ray" : "Rig X-Ray"}</span>
              </button>
            </div>
          </div>
        )}

        {/* Section 3: Auto-Detect R6 Bones */}
        {rotoscope.session && (
          <div className="pt-3 border-t border-white/[0.08] space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-[#8E939E]">
                {es ? "3. Auto-Detectar Huesos R6" : "3. Auto-Track R6 Bones"}
              </span>
              <div className="flex items-center gap-1.5">
                {rotoscope.lastAvgIou !== null && (
                  <span className="text-[10px] font-mono-tabular text-[#7EE787]">
                    IoU {Math.round(rotoscope.lastAvgIou * 100)}%
                  </span>
                )}
                {rotoscope.lastSelfCollisions !== null && (
                  <span
                    className={`text-[10px] font-mono-tabular px-1.5 py-0.5 rounded ${
                      rotoscope.lastSelfCollisions === 0
                        ? "bg-[#52C168]/15 text-[#7EE787]"
                        : "bg-[#E0B454]/15 text-[#FFD67A]"
                    }`}
                  >
                    {rotoscope.lastSelfCollisions} col
                  </span>
                )}
              </div>
            </div>

            <label className="block space-y-1">
              <span className="text-[10px] text-[#6E737F]">
                {es ? "Ángulo de cámara del video" : "Video camera angle"}
              </span>
              <select
                value={camChoice}
                onChange={(e) => setCamChoice(e.target.value as RotoscopeCameraChoice)}
                className="w-full h-7 px-2 rounded-[7px] bg-[#111214] border border-white/[0.1] text-[11px] text-[#F2F3F5] outline-none focus:border-[#38D9FF]"
              >
                <option value="side_right">{es ? "Perfil Derecho (105°)" : "Right Side (105°)"}</option>
                <option value="side_left">{es ? "Perfil Izquierdo (-105°)" : "Left Side (-105°)"}</option>
                <option value="back">{es ? "Espalda (180°)" : "Back (180°)"}</option>
                <option value="three_quarter_back">{es ? "3/4 Espalda (145°)" : "3/4 Back (145°)"}</option>
                <option value="front">{es ? "Frente (0°)" : "Front (0°)"}</option>
                <option value="viewport">{es ? "Cámara actual del Viewport" : "Current Viewport Camera"}</option>
              </select>
            </label>

            <div className="grid grid-cols-2 gap-1.5 text-[10px] text-[#C8CDD8]">
              {(
                [
                  [autoCamYaw, setAutoCamYaw, es ? "Seguir cámara" : "Track cam yaw"],
                  [simplify, setSimplify, es ? "Simplificar Bezier" : "Simplify Bezier"],
                  [groundClamp, setGroundClamp, es ? "Piso seguro (>=0)" : "Floor clamp"],
                  [stabilizeHead, setStabilizeHead, es ? "Estabilizar cabeza" : "Stabilize head"],
                  [isCycle, setIsCycle, es ? "Ciclo espejo L/R" : "Mirror cycle"],
                ] as const
              ).map(([checked, setter, label]) => (
                <label key={label} className="flex items-center gap-1.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) => setter(e.target.checked)}
                    className="accent-[#38D9FF] rounded"
                  />
                  <span className="truncate">{label}</span>
                </label>
              ))}
            </div>

            <label className="block space-y-1">
              <span className="text-[10px] text-[#6E737F]">{es ? "Guardar como clip" : "Target clip name"}</span>
              <input
                value={targetClipName}
                onChange={(e) => setTargetClipName(e.target.value)}
                className="w-full h-7 px-2.5 rounded-[7px] bg-[#111214] border border-white/[0.1] text-[11px] font-mono-tabular text-[#F2F3F5] outline-none focus:border-[#38D9FF]"
              />
            </label>

            <div className="space-y-1.5 pt-0.5">
              <button
                type="button"
                disabled={solving}
                onClick={() => void runSolve(false)}
                className="pro-btn-crimson w-full h-8 rounded-[9px] text-[11.5px] font-medium text-white flex items-center justify-center gap-1.5 disabled:opacity-40"
              >
                {solving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                <span>
                  {solving
                    ? es
                      ? "Calculando huesos 3D..."
                      : "Solving 3D bones..."
                    : es
                      ? "Auto-Detectar Huesos (Clip completo)"
                      : "Auto-Track Bones (Full Clip)"}
                </span>
              </button>

              <button
                type="button"
                disabled={solving}
                onClick={() => void runSolve(true)}
                className="w-full h-7 rounded-[8px] bg-[#222328] hover:bg-[#2D2F36] border border-white/[0.08] text-[10.5px] text-[#F2F3F5] flex items-center justify-center gap-1.5 disabled:opacity-40"
              >
                <Pin className="w-3 h-3 text-[#FFD67A]" />
                <span>
                  {es
                    ? `Ajustar Frame ${activeVideoFrame} desde Pines`
                    : `Fit Frame ${activeVideoFrame} from Pins`}
                </span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
