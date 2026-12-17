import {
  Camera,
  Check,
  ChevronDown,
  Copy,
  Download,
  Eye,
  EyeOff,
  Film,
  FlipHorizontal2,
  Folder,
  FolderOpen,
  HelpCircle,
  History,
  PanelBottom,
  PanelRight,
  Plus,
  Redo2,
  Repeat,
  RotateCcw,
  Search,
  Settings,
  Sparkles,
  Sword,
  Trash2,
  Undo2,
  Upload,
  WifiOff,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { PolishPreset } from "../../shared/kinematics.js";
import type { PropPresetId, PropSocket } from "../../shared/types.js";
import { getStrings } from "../state/i18n.js";
import type { SkinPreset, StudioStore } from "../state/useStudioStore.js";
import { PROP_PRESET_META, getPropGripPresets } from "../viewport/PropFactory.js";

interface TopCommandBarProps {
  store: StudioStore;
  onOpenVersions: () => void;
  onOpenProject: () => void;
  onOpenRotoscope: () => void;
  versionsOpen: boolean;
  rotoscopeOpen: boolean;
  rotoscopeActive: boolean;
}

const PREF_SKINS: Array<{ id: SkinPreset; label: string }> = [
  { id: "clean-r6", label: "Clean R6" },
  { id: "mannequin", label: "Mannequin" },
  { id: "sumo", label: "Sumo" },
];

export function TopCommandBar({
  store,
  onOpenVersions,
  onOpenProject,
  onOpenRotoscope,
  versionsOpen,
  rotoscopeOpen,
  rotoscopeActive,
}: TopCommandBarProps) {
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [creatingProject, setCreatingProject] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [clipMenuOpen, setClipMenuOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [clipQuery, setClipQuery] = useState("");
  const [propsOpen, setPropsOpen] = useState(false);
  const [polishOpen, setPolishOpen] = useState(false);
  const [polishPreset, setPolishPreset] = useState<PolishPreset>("anime");
  const [polishIntensity, setPolishIntensity] = useState<number>(75);
  const [exportOpen, setExportOpen] = useState(false);
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [aiGlow, setAiGlow] = useState(false);
  const projectWrapRef = useRef<HTMLDivElement | null>(null);
  const clipWrapRef = useRef<HTMLDivElement | null>(null);
  const propsWrapRef = useRef<HTMLDivElement | null>(null);
  const polishWrapRef = useRef<HTMLDivElement | null>(null);
  const exportWrapRef = useRef<HTMLDivElement | null>(null);
  const prefsWrapRef = useRef<HTMLDivElement | null>(null);
  const shortcutsWrapRef = useRef<HTMLDivElement | null>(null);
  const glbInputRef = useRef<HTMLInputElement | null>(null);

  const t = getStrings(store.locale);
  const activeProp = store.activeProps[0];
  const activePropPreset: PropPresetId = activeProp?.preset ?? "none";
  const hasEquippedProp = Boolean(activeProp && activeProp.preset !== "none" && activeProp.visible);
  const gripPresets = getPropGripPresets(activePropPreset, store.locale);
  const scalePct = activeProp ? ((activeProp.scale - 0.3) / (2.2 - 0.3)) * 100 : 50;

  const propDisplayLabel = (id: PropPresetId): string => {
    switch (id) {
      case "none":
        return t.propNone;
      case "bo_staff":
        return t.propBoStaff;
      case "katana":
        return t.propKatana;
      case "bat":
        return t.propBat;
      case "shield":
        return t.propShield;
      case "dummy_rival":
        return t.propDummy;
      default:
        return id;
    }
  };

  useEffect(() => {
    if (!store.aiFlashAt) return;
    setAiGlow(true);
    const id = window.setTimeout(() => setAiGlow(false), 1200);
    return () => window.clearTimeout(id);
  }, [store.aiFlashAt]);

  useEffect(() => {
    if (!exportOpen && !clipMenuOpen && !projectMenuOpen && !prefsOpen && !propsOpen && !polishOpen && !shortcutsOpen) {
      return;
    }
    const onPointerDown = (e: MouseEvent) => {
      if (exportOpen && exportWrapRef.current && !exportWrapRef.current.contains(e.target as Node)) {
        setExportOpen(false);
      }
      if (projectMenuOpen && projectWrapRef.current && !projectWrapRef.current.contains(e.target as Node)) {
        setProjectMenuOpen(false);
        setCreatingProject(false);
      }
      if (clipMenuOpen && clipWrapRef.current && !clipWrapRef.current.contains(e.target as Node)) {
        setClipMenuOpen(false);
        setCreating(false);
        setClipQuery("");
      }
      if (propsOpen && propsWrapRef.current && !propsWrapRef.current.contains(e.target as Node)) {
        setPropsOpen(false);
      }
      if (polishOpen && polishWrapRef.current && !polishWrapRef.current.contains(e.target as Node)) {
        setPolishOpen(false);
      }
      if (prefsOpen && prefsWrapRef.current && !prefsWrapRef.current.contains(e.target as Node)) {
        setPrefsOpen(false);
      }
      if (shortcutsOpen && shortcutsWrapRef.current && !shortcutsWrapRef.current.contains(e.target as Node)) {
        setShortcutsOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setExportOpen(false);
        setProjectMenuOpen(false);
        setClipMenuOpen(false);
        setPropsOpen(false);
        setPolishOpen(false);
        setPrefsOpen(false);
        setShortcutsOpen(false);
        setCreating(false);
        setCreatingProject(false);
        setClipQuery("");
      }
    };
    window.addEventListener("mousedown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("mousedown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [clipMenuOpen, exportOpen, polishOpen, prefsOpen, projectMenuOpen, propsOpen, shortcutsOpen]);

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    void store.createNewClip(newName);
    setNewName("");
    setCreating(false);
    setClipMenuOpen(false);
  };

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newProjectName.trim()) return;
    const ok = await store.createProject({ name: newProjectName.trim() });
    if (ok) {
      setNewProjectName("");
      setCreatingProject(false);
      setProjectMenuOpen(false);
    }
  };

  const groupedClips = useMemo(() => {
    const q = clipQuery.trim().toLowerCase();
    const filtered = q
      ? store.clipsList.filter(
          (c) => c.name.toLowerCase().includes(q) || (c.folder ?? "").toLowerCase().includes(q)
        )
      : store.clipsList;
    const groups = new Map<string, typeof filtered>();
    for (const f of store.activeProject?.folders ?? []) {
      groups.set(f, []);
    }
    const ungrouped: typeof filtered = [];
    for (const c of filtered) {
      if (c.folder) {
        const list = groups.get(c.folder);
        if (list) list.push(c);
        else groups.set(c.folder, [c]);
      } else {
        ungrouped.push(c);
      }
    }
    const result: Array<{ folder: string | null; clips: typeof filtered }> = [];
    for (const [folder, clips] of groups.entries()) {
      if (clips.length > 0) result.push({ folder, clips });
    }
    if (ungrouped.length > 0) result.push({ folder: null, clips: ungrouped });
    return result;
  }, [clipQuery, store.activeProject?.folders, store.clipsList]);

  const showSyncPill = aiGlow || store.saveStatus === "saving" || (store.wsEverConnected && !store.wsConnected);

  return (
    <header className="h-11 shrink-0 bg-[#18191C]/92 backdrop-blur-md border-b border-white/[0.08] px-3.5 flex items-center justify-between gap-3 select-none z-20">
      {/* Left: Neutral R6 Monogram + Project / Clip Breadcrumb + Organizer + Props Popover */}
      <div className="flex items-center gap-1.5 shrink-0">
        <div
          className="h-6 px-1.5 rounded-[6px] bg-white/[0.05] border border-white/[0.08] flex items-center justify-center shrink-0 text-[10px] font-mono-tabular font-semibold text-[#A0A4AE] tracking-tight"
          title="R6 Motion Studio"
        >
          R6
        </div>

        {/* Project Switcher Pill */}
        <div className="relative" ref={projectWrapRef}>
          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={projectMenuOpen}
            title={t.switchProjectTitle}
            onClick={() => {
              setClipMenuOpen(false);
              setPropsOpen(false);
              setProjectMenuOpen((v) => !v);
            }}
            className="pro-btn-surface h-7 px-2.5 rounded-full bg-[#222328] hover:bg-[#2D2F36] flex items-center gap-1.5 text-[11px] font-medium text-[#F2F3F5]"
          >
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{ backgroundColor: store.activeProject?.color ?? "#D93842" }}
            />
            <span className="max-w-[130px] truncate">{store.activeProject?.name ?? t.project}</span>
            <ChevronDown className="w-3 h-3 text-[#A0A4AE]" />
          </button>

          {projectMenuOpen && (
            <div
              role="menu"
              className="studio-panel-in fixed left-3.5 top-12 w-64 p-1.5 rounded-[14px] bg-[#18191C] border border-white/[0.1] shadow-[0_24px_64px_rgba(0,0,0,0.68)] z-50"
            >
              <div className="px-2 py-1 flex items-center justify-between text-[10px] font-medium text-[#6E737F] uppercase tracking-wider">
                <span>
                  {t.projectsHeading} ({store.projects.length})
                </span>
                <button
                  type="button"
                  onClick={() => setCreatingProject((v) => !v)}
                  className="text-[#FF8F96] hover:text-white flex items-center gap-0.5 normal-case tracking-normal"
                >
                  <Plus className="w-3 h-3" />
                  <span>{t.newProjectBtn}</span>
                </button>
              </div>

              {creatingProject && (
                <form onSubmit={(e) => void handleCreateProject(e)} className="px-1.5 pb-1.5 flex items-center gap-1">
                  <input
                    autoFocus
                    value={newProjectName}
                    onChange={(e) => setNewProjectName(e.target.value)}
                    placeholder={t.newProjectPlaceholder}
                    className="h-7 flex-1 bg-[#111214] border border-white/[0.12] focus:border-[#D93842] rounded-[8px] px-2 text-[11px] text-[#F2F3F5] outline-none"
                  />
                  <button
                    type="submit"
                    className="pro-btn-crimson h-7 px-2.5 rounded-[8px] text-[11px] font-medium text-white"
                  >
                    {t.create}
                  </button>
                </form>
              )}

              <div className="max-h-48 overflow-y-auto space-y-0.5">
                {store.projects.map((p) => {
                  const active = p.id === store.activeProject?.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        void store.switchProject(p.id);
                        setProjectMenuOpen(false);
                      }}
                      className={`w-full px-2.5 py-1.5 rounded-[8px] text-left text-[12px] flex items-center justify-between transition-colors ${
                        active
                          ? "bg-[#2D2F36] text-[#F2F3F5]"
                          : "text-[#A0A4AE] hover:bg-white/[0.05] hover:text-[#F2F3F5]"
                      }`}
                    >
                      <span className="truncate flex items-center gap-2">
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: p.color ?? "#D93842" }}
                        />
                        <span className="truncate">{p.name}</span>
                      </span>
                      <span className="text-[10px] font-mono-tabular text-[#6E737F] shrink-0">
                        {p.clipCount}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="my-1 border-t border-white/[0.08]" />

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setProjectMenuOpen(false);
                  onOpenProject();
                }}
                className="w-full px-2.5 py-1.5 rounded-[8px] text-left text-[11.5px] text-[#F2F3F5] hover:bg-white/[0.05] flex items-center gap-2"
              >
                <FolderOpen className="w-3.5 h-3.5 text-[#A0A4AE]" />
                <span>{t.manageProjectsItem}</span>
              </button>
            </div>
          )}
        </div>

        <span className="text-[#6E737F]/70 text-[12px] font-light" aria-hidden="true">
          /
        </span>

        {/* Folder-Grouped Clip Selector Pill */}
        <div className="relative" ref={clipWrapRef}>
          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={clipMenuOpen}
            onClick={() => {
              setProjectMenuOpen(false);
              setPropsOpen(false);
              setClipMenuOpen((v) => !v);
            }}
            className="pro-btn-surface h-7 px-3 rounded-full bg-[#222328] hover:bg-[#2D2F36] flex items-center gap-2 text-[12px] font-medium text-[#F2F3F5]"
          >
            <span className="max-w-[160px] truncate">{store.clip.name || t.emptyProjectHint.slice(0, 18)}</span>
            <ChevronDown className="w-3.5 h-3.5 text-[#A0A4AE]" />
          </button>

          {clipMenuOpen && (
            <div
              role="menu"
              className="studio-panel-in fixed left-32 top-12 w-72 p-1.5 rounded-[14px] bg-[#18191C] border border-white/[0.1] shadow-[0_24px_64px_rgba(0,0,0,0.68)] z-50"
            >
              <div className="px-2 py-1 flex items-center justify-between text-[10px] font-medium text-[#6E737F] uppercase tracking-wider">
                <span>
                  {t.clipsHeading} ({store.clipsList.length})
                </span>
                <button
                  type="button"
                  onClick={() => setCreating((v) => !v)}
                  className="text-[#FF8F96] hover:text-white flex items-center gap-0.5 normal-case tracking-normal"
                >
                  <Plus className="w-3 h-3" />
                  <span>{t.newClip}</span>
                </button>
              </div>

              {creating && (
                <form onSubmit={handleCreate} className="px-1.5 pb-1.5 flex items-center gap-1">
                  <input
                    autoFocus
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder={t.newClipPlaceholder}
                    className="h-7 flex-1 bg-[#111214] border border-white/[0.12] focus:border-[#D93842] rounded-[8px] px-2 text-[11px] text-[#F2F3F5] outline-none"
                  />
                  <button
                    type="submit"
                    className="pro-btn-crimson h-7 px-2.5 rounded-[8px] text-[11px] font-medium text-white"
                  >
                    {t.create}
                  </button>
                </form>
              )}

              {store.clipsList.length > 6 && (
                <div className="px-1.5 pb-1.5">
                  <div className="h-7 rounded-[8px] bg-[#111214] border border-white/[0.08] px-2 flex items-center gap-1.5">
                    <Search className="w-3 h-3 text-[#6E737F] shrink-0" />
                    <input
                      value={clipQuery}
                      onChange={(e) => setClipQuery(e.target.value)}
                      placeholder={t.searchClipsPlaceholder}
                      className="flex-1 bg-transparent text-[11px] text-[#F2F3F5] placeholder-[#6E737F] outline-none"
                    />
                  </div>
                </div>
              )}

              <div className="max-h-56 overflow-y-auto space-y-1">
                {groupedClips.length === 0 ? (
                  <div className="px-2.5 py-3 text-[11px] text-[#6E737F] text-center">
                    {t.emptyProjectHint}
                  </div>
                ) : (
                  groupedClips.map((grp) => (
                    <div key={grp.folder ?? "__root__"} className="space-y-0.5">
                      {(grp.folder || groupedClips.length > 1) && (
                        <div className="px-2 pt-1 pb-0.5 flex items-center gap-1 text-[9.5px] font-semibold uppercase tracking-wider text-[#6E737F]">
                          <Folder className="w-2.5 h-2.5" />
                          <span className="truncate">{grp.folder ?? t.noFolderLabel}</span>
                        </div>
                      )}
                      {grp.clips.map((c) => {
                        const active = c.name === store.clip.name;
                        return (
                          <button
                            key={c.name}
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              void store.fetchClip(c.name);
                              setClipMenuOpen(false);
                              setClipQuery("");
                            }}
                            className={`w-full px-2.5 py-1.5 rounded-[8px] text-left text-[12px] flex items-center justify-between transition-colors ${
                              active
                                ? "bg-[#2D2F36] text-[#F2F3F5]"
                                : "text-[#A0A4AE] hover:bg-white/[0.05] hover:text-[#F2F3F5]"
                            }`}
                          >
                            <span className="truncate flex items-center gap-1.5">
                              {active && <Check className="w-3 h-3 text-[#D93842] shrink-0" />}
                              <span className="truncate">{c.name}</span>
                            </span>
                            <span className="text-[10px] font-mono-tabular text-[#6E737F] shrink-0">
                              {c.durationFrames}f
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  ))
                )}
              </div>

              <div className="my-1 border-t border-white/[0.08]" />

              <button
                type="button"
                role="menuitem"
                disabled={!store.clip.name}
                onClick={() => {
                  void store.duplicateCurrentClip();
                  setClipMenuOpen(false);
                }}
                className="w-full px-2.5 py-1.5 rounded-[8px] text-left text-[12px] text-[#F2F3F5] hover:bg-white/[0.05] flex items-center gap-2 disabled:opacity-40"
              >
                <Copy className="w-3.5 h-3.5 text-[#A0A4AE]" />
                <span>{t.duplicateClip}</span>
              </button>

              <button
                type="button"
                role="menuitem"
                disabled={!store.clip.name}
                onClick={() => {
                  store.mirrorWholeClip();
                  setClipMenuOpen(false);
                }}
                className="w-full px-2.5 py-1.5 rounded-[8px] text-left text-[12px] text-[#F2F3F5] hover:bg-white/[0.05] flex items-center gap-2 disabled:opacity-40"
              >
                <FlipHorizontal2 className="w-3.5 h-3.5 text-[#A0A4AE]" />
                <span>{t.mirrorWholeClip}</span>
              </button>

              <button
                type="button"
                role="menuitem"
                disabled={!store.clip.name}
                onClick={() => {
                  store.resetClipToRest();
                  setClipMenuOpen(false);
                }}
                className="w-full px-2.5 py-1.5 rounded-[8px] text-left text-[12px] text-[#A0A4AE] hover:text-[#FF8F96] hover:bg-white/[0.05] flex items-center gap-2 disabled:opacity-40"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>{t.restPoseAtFrame}</span>
              </button>

              <div className="my-1 border-t border-white/[0.08]" />

              <button
                type="button"
                role="menuitem"
                disabled={!store.clip.name}
                onClick={() => {
                  onOpenVersions();
                  setClipMenuOpen(false);
                }}
                className={`w-full px-2.5 py-1.5 rounded-[8px] text-left text-[12px] flex items-center justify-between hover:bg-white/[0.05] disabled:opacity-40 ${
                  versionsOpen ? "text-[#FF8F96]" : "text-[#F2F3F5]"
                }`}
              >
                <span className="flex items-center gap-2">
                  <History className="w-3.5 h-3.5 text-[#A0A4AE]" />
                  <span>{t.snapshotsTitle}</span>
                </span>
                <span className="text-[10px] font-mono-tabular text-[#6E737F]">
                  {store.historyOverview?.versions.length ?? 0}
                </span>
              </button>

              <button
                type="button"
                role="menuitem"
                disabled={!store.clip.name}
                onClick={() => {
                  void store.createCheckpoint();
                  setClipMenuOpen(false);
                }}
                className="w-full px-2.5 py-1.5 rounded-[8px] text-left text-[12px] text-[#F2F3F5] hover:bg-white/[0.05] flex items-center justify-between disabled:opacity-40"
              >
                <span className="flex items-center gap-2">
                  <Camera className="w-3.5 h-3.5 text-[#52C168]" />
                  <span>{t.saveCheckpoint}</span>
                </span>
                <span className="text-[10px] font-mono-tabular text-[#6E737F]">Ctrl+S</span>
              </button>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => {
            setProjectMenuOpen(false);
            setClipMenuOpen(false);
            setPropsOpen(false);
            onOpenProject();
          }}
          title={t.projectTitle}
          className="pro-snap h-7 px-2.5 rounded-full bg-white/[0.04] hover:bg-white/[0.09] border border-white/[0.06] flex items-center gap-1.5 text-[11px] font-medium text-[#A0A4AE] hover:text-[#F2F3F5]"
        >
          <FolderOpen className="w-3.5 h-3.5" strokeWidth={1.7} />
          <span className="hidden md:inline">{t.project}</span>
        </button>

        {/* Contextual Props Popover (keeps Props always accessible without stealing a full Inspector tab) */}
        <div className="relative" ref={propsWrapRef}>
          <button
            type="button"
            aria-haspopup="dialog"
            aria-expanded={propsOpen}
            onClick={() => {
              setProjectMenuOpen(false);
              setClipMenuOpen(false);
              setPolishOpen(false);
              setPropsOpen((v) => !v);
            }}
            title={t.propsTitle}
            className={`pro-snap h-7 px-2.5 rounded-full border flex items-center gap-1.5 text-[11px] font-medium ${
              propsOpen || hasEquippedProp
                ? "bg-[#222328] border-white/[0.12] text-[#F2F3F5]"
                : "bg-white/[0.04] hover:bg-white/[0.09] border-white/[0.06] text-[#A0A4AE] hover:text-[#F2F3F5]"
            }`}
          >
            <Sword className="w-3.5 h-3.5" strokeWidth={1.7} />
            <span className="hidden md:inline">{t.propsBtn}</span>
            {hasEquippedProp && <span className="w-1.5 h-1.5 rounded-full bg-[#D93842]" />}
          </button>

          {propsOpen && (
            <div
              role="dialog"
              aria-label={t.propsKitLabel}
              className="studio-panel-in fixed left-44 top-12 w-72 p-3.5 rounded-[14px] bg-[#18191C] border border-white/[0.1] shadow-[0_24px_64px_rgba(0,0,0,0.72)] z-50 space-y-3"
            >
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-[#F2F3F5]">{t.propsKitLabel}</span>
                <button
                  type="button"
                  onClick={() => glbInputRef.current?.click()}
                  title={t.attachGlbTitle}
                  className="pro-snap h-6 px-2 rounded-[6px] bg-[#222328] hover:bg-[#2D2F36] text-[10px] text-[#F2F3F5] flex items-center gap-1"
                >
                  <Upload className="w-2.5 h-2.5" />
                  <span>+.GLB</span>
                </button>
                <input
                  ref={glbInputRef}
                  type="file"
                  accept=".glb,.gltf"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) store.loadCustomGlbFile(f);
                    e.currentTarget.value = "";
                  }}
                />
              </div>

              <div className="grid grid-cols-3 gap-1 bg-[#111214] p-[3px] rounded-[8px]">
                {PROP_PRESET_META.filter((m) => m.id !== "custom_glb").map((meta) => {
                  const selected = activePropPreset === meta.id;
                  return (
                    <button
                      key={meta.id}
                      type="button"
                      onClick={() => store.selectQuickProp(meta.id)}
                      className={`pro-snap h-6 px-1.5 rounded-[6px] text-[10px] font-medium truncate ${
                        selected
                          ? "bg-[#2D2F36] text-[#FF8F96]"
                          : "text-[#A0A4AE] hover:bg-white/[0.05] hover:text-[#F2F3F5]"
                      }`}
                    >
                      {propDisplayLabel(meta.id)}
                    </button>
                  );
                })}
              </div>

              {activeProp && activeProp.preset !== "none" && (
                <div className="rounded-[10px] bg-[#111214] p-2.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="grid grid-cols-4 gap-0.5 flex-1 bg-[#18191C] p-[2px] rounded-[8px]">
                      {(
                        [
                          ["Right Arm", store.locale === "es" ? "Der" : "R"],
                          ["Left Arm", store.locale === "es" ? "Izq" : "L"],
                          ["Torso", "Torso"],
                          ["World", t.worldSocket],
                        ] as Array<[PropSocket, string]>
                      ).map(([sk, shortLbl]) => (
                        <button
                          key={sk}
                          type="button"
                          onClick={() => store.updateProp(activeProp.id, { socket: sk }, "Prop Socket")}
                          title={`${t.socketPrefix}: ${sk}`}
                          className={`h-5 rounded-[6px] text-[9px] font-medium truncate px-1 ${
                            activeProp.socket === sk
                              ? "bg-[#2D2F36] text-[#F2F3F5]"
                              : "text-[#6E737F] hover:text-[#A0A4AE]"
                          }`}
                        >
                          {shortLbl}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={() => store.updateProp(activeProp.id, { visible: !activeProp.visible })}
                      title={activeProp.visible ? t.hideProp : t.showProp}
                      className="w-6 h-6 rounded-[6px] hover:bg-white/[0.08] flex items-center justify-center text-[#A0A4AE] shrink-0"
                    >
                      {activeProp.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => store.removeProp(activeProp.id)}
                      title={t.removeProp}
                      className="w-6 h-6 rounded-[6px] hover:bg-[#D93842]/20 flex items-center justify-center text-[#E05252] shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {gripPresets.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {gripPresets.map((gp) => (
                        <button
                          key={gp.label}
                          type="button"
                          onClick={() =>
                            store.updateProp(
                              activeProp.id,
                              {
                                socket: gp.socket,
                                offset: [...gp.offset],
                                rotDeg: [...gp.rotDeg],
                              },
                              `Grip: ${gp.label}`
                            )
                          }
                          className="h-6 px-2 rounded-[6px] bg-[#222328] hover:bg-[#2D2F36] text-[10px] text-[#F2F3F5]"
                        >
                          {gp.label}
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="flex items-center gap-2 text-[10px] text-[#A0A4AE]">
                    <span className="w-10">{t.scaleLabel}</span>
                    <input
                      type="range"
                      min={0.3}
                      max={2.2}
                      step={0.05}
                      value={activeProp.scale}
                      style={{ "--pct": `${scalePct}%` } as React.CSSProperties}
                      onChange={(e) => store.updateProp(activeProp.id, { scale: Number(e.target.value) })}
                      className="pro-slider flex-1"
                    />
                    <span className="w-9 text-right font-mono-tabular text-[#F2F3F5]">
                      {activeProp.scale.toFixed(2)}x
                    </span>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Anime Fluency Polish & Cycle/Overlap Popover ("Pulir") */}
        <div className="relative" ref={polishWrapRef}>
          <button
            type="button"
            disabled={!store.clip.name}
            aria-haspopup="dialog"
            aria-expanded={polishOpen}
            onClick={() => {
              setProjectMenuOpen(false);
              setClipMenuOpen(false);
              setPropsOpen(false);
              setPrefsOpen(false);
              setShortcutsOpen(false);
              setPolishOpen((v) => !v);
            }}
            title={t.polishTitle}
            className={`pro-snap h-7 px-2.5 rounded-full border flex items-center gap-1.5 text-[11px] font-medium disabled:opacity-40 ${
              polishOpen
                ? "bg-[#222328] border-[#38D9FF]/40 text-[#7AE7FF]"
                : "bg-white/[0.04] hover:bg-white/[0.09] border-white/[0.06] text-[#F2F3F5]"
            }`}
          >
            <Sparkles className="w-3.5 h-3.5 text-[#38D9FF]" strokeWidth={1.8} />
            <span>{t.polishBtn}</span>
          </button>

          {polishOpen && (
            <div
              role="dialog"
              aria-label={t.polishBtn}
              className="studio-panel-in fixed left-44 top-12 w-76 p-3.5 rounded-[14px] bg-[#18191C] border border-white/[0.1] shadow-[0_24px_64px_rgba(0,0,0,0.72)] z-50 space-y-3"
            >
              <div className="text-[11px] font-semibold text-[#F2F3F5]">{t.polishTitle}</div>

              <div className="space-y-1.5">
                {(
                  [
                    ["anime", t.polishAnime, t.polishAnimeDesc],
                    ["flow", t.polishFlow, t.polishFlowDesc],
                    ["clean", t.polishClean, t.polishCleanDesc],
                  ] as const
                ).map(([id, title, desc]) => {
                  const active = polishPreset === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setPolishPreset(id)}
                      className={`pro-snap w-full px-2.5 py-2 rounded-[10px] text-left border transition-colors ${
                        active
                          ? "bg-[#222328] border-[#38D9FF]/45"
                          : "bg-[#111214] border-white/[0.06] hover:border-white/[0.12]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className={`text-[11px] font-semibold ${active ? "text-[#F2F3F5]" : "text-[#A0A4AE]"}`}>
                          {title}
                        </span>
                        {active && <span className="w-1.5 h-1.5 rounded-full bg-[#38D9FF]" />}
                      </div>
                      <div className="mt-0.5 text-[10px] leading-snug text-[#6E737F]">{desc}</div>
                    </button>
                  );
                })}
              </div>

              {polishPreset !== "clean" && (
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[10px] text-[#A0A4AE]">
                    <span>{t.polishIntensity}</span>
                    <span className="font-mono-tabular text-[#F2F3F5]">{polishIntensity}%</span>
                  </div>
                  <input
                    type="range"
                    min={25}
                    max={100}
                    step={5}
                    value={polishIntensity}
                    style={{ "--pct": `${((polishIntensity - 25) / 75) * 100}%` } as React.CSSProperties}
                    onChange={(e) => setPolishIntensity(Number(e.target.value))}
                    className="pro-slider w-full"
                  />
                </div>
              )}

              <button
                type="button"
                onClick={() => {
                  store.polishCurrentClip(polishPreset, polishIntensity / 100);
                  setPolishOpen(false);
                }}
                className="pro-btn-crimson w-full h-8 rounded-[9px] text-[11.5px] font-medium text-white flex items-center justify-center gap-1.5"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{t.applyPolishBtn}</span>
              </button>

              <div className="pt-2 border-t border-white/[0.08] space-y-2">
                <div className="text-[10px] font-medium text-[#6E737F]">{t.clipUtilitiesLabel}</div>
                <div className="grid grid-cols-1 gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      store.applyAutoShouldersInClip();
                      setPolishOpen(false);
                    }}
                    className="pro-snap h-7 px-2.5 rounded-[7px] bg-[#222328] hover:bg-[#2D2F36] text-[11px] text-[#F2F3F5] flex items-center gap-2"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-[#38D9FF]" />
                    <span>{t.coupleShouldersClipBtn}</span>
                  </button>
                  <div
                    className="h-7 px-2 rounded-[7px] bg-[#222328] border border-white/[0.06] flex items-center justify-between gap-1.5"
                    title={t.armLagTitle}
                  >
                    <span className="text-[11px] text-[#E2E4EB] truncate">{t.armLagLabel}</span>
                    <div className="flex items-center gap-1">
                      {([-1, 1, 2] as const).map((lag) => (
                        <button
                          key={lag}
                          type="button"
                          onClick={() => store.delayArmsFollow(lag)}
                          title={t.armLagTitle}
                          className={`pro-snap h-5 px-1.5 rounded-[5px] border text-[10px] font-mono font-medium transition-colors ${
                            lag > 0
                              ? "bg-[#38D9FF]/14 hover:bg-[#38D9FF]/24 border-[#38D9FF]/30 text-[#7AE7FF]"
                              : "bg-[#1A1C21] hover:bg-[#2D2F36] border-white/10 text-[#C8CDD8]"
                          }`}
                        >
                          {lag > 0 ? `+${lag}f` : `${lag}f`}
                        </button>
                      ))}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      store.completeMirrorCycle();
                      setPolishOpen(false);
                    }}
                    className="pro-snap h-7 px-2.5 rounded-[7px] bg-[#222328] hover:bg-[#2D2F36] text-[11px] text-[#F2F3F5] flex items-center gap-2"
                  >
                    <Repeat className="w-3.5 h-3.5 text-[#38D9FF]" />
                    <span>{t.completeCycleLabel}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      store.applyOverlapInertia(1);
                      setPolishOpen(false);
                    }}
                    className="pro-snap h-7 px-2.5 rounded-[7px] bg-[#222328] hover:bg-[#2D2F36] text-[11px] text-[#F2F3F5] flex items-center gap-2"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-[#52C168]" />
                    <span>{t.staggerOverlapLabel}</span>
                  </button>
                </div>

                <div className="pt-1 border-t border-white/[0.06] space-y-1">
                  <div className="flex items-center justify-between text-[10px] text-[#6E737F]">
                    <span>{t.tempoLabel}</span>
                    <span className="font-mono-tabular text-[#A0A4AE]">
                      {store.clip.durationFrames}f · {(store.clip.durationFrames / Math.max(1, store.clip.fps)).toFixed(2)}s
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => store.retimeClipDuration(Math.round(store.clip.durationFrames * 1.2))}
                      className="pro-snap h-6 px-2 rounded-[6px] bg-[#111214] hover:bg-[#222328] text-[10.5px] font-medium text-[#A0A4AE] hover:text-[#F2F3F5]"
                    >
                      {t.tempoSlower}
                    </button>
                    <button
                      type="button"
                      onClick={() => store.retimeClipDuration(Math.round(store.clip.durationFrames / 1.2))}
                      className="pro-snap h-6 px-2 rounded-[6px] bg-[#111214] hover:bg-[#222328] text-[10.5px] font-medium text-[#A0A4AE] hover:text-[#F2F3F5]"
                    >
                      {t.tempoFaster}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => {
            setProjectMenuOpen(false);
            setClipMenuOpen(false);
            setPropsOpen(false);
            setPolishOpen(false);
            setPrefsOpen(false);
            setShortcutsOpen(false);
            onOpenRotoscope();
          }}
          title={store.locale === "es" ? "Rotoscopia 3D y Auto-Detectar Huesos desde Video" : "3D Rotoscope & Auto-Track Bones from Video"}
          className={`pro-snap h-7 px-2.5 rounded-full border flex items-center gap-1.5 text-[11px] font-medium ${
            rotoscopeOpen || rotoscopeActive
              ? "bg-[#222328] border-[#38D9FF]/45 text-[#7AE7FF]"
              : "bg-white/[0.04] hover:bg-white/[0.09] border-white/[0.06] text-[#A0A4AE] hover:text-[#F2F3F5]"
          }`}
        >
          <Film className="w-3.5 h-3.5 text-[#38D9FF]" strokeWidth={1.75} />
          <span className="hidden md:inline">{store.locale === "es" ? "Rotoscopia" : "Rotoscope"}</span>
          {rotoscopeActive && <span className="w-1.5 h-1.5 rounded-full bg-[#38D9FF]" />}
        </button>
      </div>

      {/* Center: Show sync pill only when actively saving, syncing, or disconnected after active session */}
      <div className="flex items-center justify-center">
        {showSyncPill && (
          <div
            className={`h-6 px-2.5 rounded-full flex items-center gap-1.5 text-[11px] font-medium transition-colors ${
              aiGlow
                ? "bg-[#D93842]/18 text-[#FF8F96]"
                : store.wsConnected
                  ? "bg-white/[0.04] text-[#A0A4AE]"
                  : "bg-[#E0B454]/14 text-[#E0B454]"
            }`}
          >
            {store.wsConnected ? (
              <>
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    aiGlow ? "bg-[#D93842] animate-ping" : "bg-[#E0B454]"
                  }`}
                />
                <span className="hidden sm:inline">{aiGlow ? t.syncAi : t.syncSaving}</span>
              </>
            ) : (
              <>
                <WifiOff className="w-3 h-3" />
                <span className="hidden sm:inline">{t.syncOffline}</span>
              </>
            )}
          </div>
        )}
      </div>

      {/* Right: Undo/Redo, Panel Toggles, Preferences Popover & Focused Crimson Export */}
      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          disabled={!store.canUndo}
          onClick={store.undo}
          title={store.undoLabel ? `${t.undoPrefix}: ${store.undoLabel} (Ctrl+Z)` : t.undoNothing}
          className="pro-snap w-7 h-7 rounded-full hover:bg-white/[0.08] flex items-center justify-center text-[#A0A4AE] hover:text-[#F2F3F5] disabled:opacity-30 disabled:pointer-events-none"
        >
          <Undo2 className="w-3.5 h-3.5" strokeWidth={1.75} />
        </button>

        <button
          type="button"
          disabled={!store.canRedo}
          onClick={store.redo}
          title={store.redoLabel ? `${t.redoPrefix}: ${store.redoLabel} (Ctrl+Y)` : t.redoNothing}
          className="pro-snap w-7 h-7 rounded-full hover:bg-white/[0.08] flex items-center justify-center text-[#A0A4AE] hover:text-[#F2F3F5] disabled:opacity-30 disabled:pointer-events-none"
        >
          <Redo2 className="w-3.5 h-3.5" strokeWidth={1.75} />
        </button>

        <span className="w-px h-4 bg-white/[0.08] mx-1" aria-hidden="true" />

        <button
          type="button"
          onClick={() => store.setShowTimeline((v) => !v)}
          title={t.toggleTimeline}
          className={`pro-snap w-7 h-7 rounded-full flex items-center justify-center ${
            store.showTimeline ? "bg-[#222328] text-[#F2F3F5]" : "text-[#6E737F] hover:text-[#A0A4AE]"
          }`}
        >
          <PanelBottom className="w-3.5 h-3.5" strokeWidth={1.75} />
        </button>

        <button
          type="button"
          onClick={() => store.setShowInspector((v) => !v)}
          title={t.toggleInspector}
          className={`pro-snap w-7 h-7 rounded-full flex items-center justify-center ${
            store.showInspector ? "bg-[#222328] text-[#F2F3F5]" : "text-[#6E737F] hover:text-[#A0A4AE]"
          }`}
        >
          <PanelRight className="w-3.5 h-3.5" strokeWidth={1.75} />
        </button>

        {/* Quick Shortcuts Cheat Sheet (?) */}
        <div className="relative" ref={shortcutsWrapRef}>
          <button
            type="button"
            aria-haspopup="dialog"
            aria-expanded={shortcutsOpen}
            aria-label={t.shortcutsBtnTitle}
            title={t.shortcutsBtnTitle}
            onClick={() => {
              setPrefsOpen(false);
              setPolishOpen(false);
              setPropsOpen(false);
              setClipMenuOpen(false);
              setProjectMenuOpen(false);
              setShortcutsOpen((v) => !v);
            }}
            className={`pro-snap w-7 h-7 rounded-full flex items-center justify-center ${
              shortcutsOpen ? "bg-[#2D2F36] text-[#F2F3F5]" : "text-[#A0A4AE] hover:bg-white/[0.08] hover:text-[#F2F3F5]"
            }`}
          >
            <HelpCircle className="w-3.5 h-3.5" strokeWidth={1.75} />
          </button>

          {shortcutsOpen && (
            <div
              role="dialog"
              aria-label={t.shortcutsModalTitle}
              className="studio-panel-in fixed right-28 top-12 w-72 p-3.5 rounded-[14px] bg-[#18191C] border border-white/[0.1] shadow-[0_24px_64px_rgba(0,0,0,0.72)] z-50 space-y-2.5"
            >
              <div className="text-[11px] font-semibold text-[#F2F3F5]">{t.shortcutsModalTitle}</div>

              {[
                {
                  title: t.shortcutCatTransform,
                  items: [
                    ["E / W", `${t.rotateTool.replace(/\s*\([^)]*\)/, "")} / ${t.moveTool.replace(/\s*\([^)]*\)/, "")}`],
                    ["Q", t.spaceToggleTitle.replace(/\s*\([^)]*\)/, "")],
                    ["Alt", t.altArmsHint],
                    ["Shift", "0.2x precision"],
                  ],
                },
                {
                  title: t.shortcutCatView,
                  items: [
                    ["B / Shift+B", `${t.bonesOverlayLabel} / ${t.xrayRigLabel}`],
                    ["G", t.onionSkinTitle.replace(/\s*\([^)]*\)/, "")],
                    ["L", t.smartRigLabel],
                    ["1–4 / F", "3/4 · Frente · Lado · Focus"],
                  ],
                },
                {
                  title: t.shortcutCatTime,
                  items: [
                    ["Space", "Play / Pause"],
                    ["K / A", "Key / Auto-Key"],
                    ["← / →", "Frame -1 / +1"],
                    ["Ctrl+Z / Y", "Undo / Redo"],
                  ],
                },
              ].map((grp) => (
                <div key={grp.title} className="pt-2 border-t border-white/[0.07] space-y-1">
                  <div className="text-[9.5px] font-semibold uppercase tracking-wider text-[#6E737F]">
                    {grp.title}
                  </div>
                  {grp.items.map(([k, desc]) => (
                    <div key={k} className="flex items-center justify-between gap-2 text-[10.5px]">
                      <span className="text-[#A0A4AE] truncate">{desc}</span>
                      <kbd className="px-1.5 py-0.5 rounded-[5px] bg-[#222328] border border-white/[0.08] font-mono-tabular text-[9.5px] text-[#F2F3F5] shrink-0">
                        {k}
                      </kbd>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Clean Global Preferences Popover (Concentric 14px -> 8px -> 6px) */}
        <div className="relative" ref={prefsWrapRef}>
          <button
            type="button"
            aria-haspopup="dialog"
            aria-expanded={prefsOpen}
            aria-label={t.preferencesTitle}
            title={t.preferencesTitle}
            onClick={() => setPrefsOpen((v) => !v)}
            className={`pro-snap w-7 h-7 rounded-full flex items-center justify-center ${
              prefsOpen ? "bg-[#2D2F36] text-[#F2F3F5]" : "text-[#A0A4AE] hover:bg-white/[0.08] hover:text-[#F2F3F5]"
            }`}
          >
            <Settings className="w-3.5 h-3.5" strokeWidth={1.75} />
          </button>

          {prefsOpen && (
            <div
              role="dialog"
              aria-label={t.preferencesTitle}
              className="studio-panel-in fixed right-24 top-12 w-72 p-3.5 rounded-[14px] bg-[#18191C] border border-white/[0.1] shadow-[0_24px_64px_rgba(0,0,0,0.72)] z-50 space-y-3"
            >
              <div className="text-[11px] font-semibold text-[#F2F3F5]">{t.preferencesTitle}</div>

              {/* Language Switcher ES | EN */}
              <div className="space-y-1">
                <div className="text-[10px] font-medium text-[#A0A4AE]">{t.languageLabel}</div>
                <div className="h-7 bg-[#111214] rounded-[8px] p-[2px] grid grid-cols-2 gap-0.5">
                  <button
                    type="button"
                    onClick={() => store.setLocale("es")}
                    className={`pro-snap rounded-[6px] text-[11px] font-medium ${
                      store.locale === "es"
                        ? "bg-[#2D2F36] text-[#F2F3F5]"
                        : "text-[#6E737F] hover:text-[#A0A4AE]"
                    }`}
                  >
                    {t.langEs}
                  </button>
                  <button
                    type="button"
                    onClick={() => store.setLocale("en")}
                    className={`pro-snap rounded-[6px] text-[11px] font-medium ${
                      store.locale === "en"
                        ? "bg-[#2D2F36] text-[#F2F3F5]"
                        : "text-[#6E737F] hover:text-[#A0A4AE]"
                    }`}
                  >
                    {t.langEn}
                  </button>
                </div>
              </div>

              {/* Rig Appearance */}
              <div className="space-y-1 pt-2 border-t border-white/[0.07]">
                <div className="text-[10px] font-medium text-[#A0A4AE]">{t.rigAppearanceLabel}</div>
                <div className="bg-[#111214] rounded-[8px] p-[2px] grid grid-cols-3 gap-0.5">
                  {PREF_SKINS.map((sk) => (
                    <button
                      key={sk.id}
                      type="button"
                      onClick={() => store.setSkin(sk.id)}
                      className={`pro-snap h-6 px-2 rounded-[6px] text-[10px] font-medium whitespace-nowrap ${
                        store.skin === sk.id
                          ? "bg-[#2D2F36] text-[#F2F3F5]"
                          : "text-[#A0A4AE] hover:text-[#F2F3F5]"
                      }`}
                    >
                      {sk.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Concentric 3D Grid Switch */}
              <div className="pt-2 border-t border-white/[0.07] flex items-center justify-between">
                <span className="text-[11px] font-medium text-[#A0A4AE]">{t.grid3DLabel}</span>
                <div
                  role="switch"
                  aria-checked={store.overlays.grid}
                  className="bg-[#111214] rounded-[8px] p-[2px] grid grid-cols-2 gap-0.5 w-24 h-6"
                >
                  <button
                    type="button"
                    onClick={() => store.setOverlays((o) => ({ ...o, grid: false }))}
                    className={`pro-snap rounded-[6px] text-[10px] font-medium ${
                      !store.overlays.grid ? "bg-[#2D2F36] text-[#F2F3F5]" : "text-[#6E737F] hover:text-[#A0A4AE]"
                    }`}
                  >
                    OFF
                  </button>
                  <button
                    type="button"
                    onClick={() => store.setOverlays((o) => ({ ...o, grid: true }))}
                    className={`pro-snap rounded-[6px] text-[10px] font-medium ${
                      store.overlays.grid ? "bg-[#2D2F36] text-[#F2F3F5]" : "text-[#6E737F] hover:text-[#A0A4AE]"
                    }`}
                  >
                    ON
                  </button>
                </div>
              </div>

              {/* 3D Rig Bones & X-Ray Switches */}
              <div className="pt-2 border-t border-white/[0.07] flex items-center justify-between">
                <span className="text-[11px] font-medium text-[#A0A4AE]">{t.bonesOverlayLabel}</span>
                <div
                  role="switch"
                  aria-checked={store.overlays.bones}
                  className="bg-[#111214] rounded-[8px] p-[2px] grid grid-cols-2 gap-0.5 w-24 h-6"
                >
                  <button
                    type="button"
                    onClick={() => store.setOverlays((o) => ({ ...o, bones: false }))}
                    className={`pro-snap rounded-[6px] text-[10px] font-medium ${
                      !store.overlays.bones ? "bg-[#2D2F36] text-[#F2F3F5]" : "text-[#6E737F] hover:text-[#A0A4AE]"
                    }`}
                  >
                    OFF
                  </button>
                  <button
                    type="button"
                    onClick={() => store.setOverlays((o) => ({ ...o, bones: true }))}
                    className={`pro-snap rounded-[6px] text-[10px] font-medium ${
                      store.overlays.bones ? "bg-[#2D2F36] text-[#38D9FF]" : "text-[#6E737F] hover:text-[#A0A4AE]"
                    }`}
                  >
                    ON
                  </button>
                </div>
              </div>

              <div className="pt-2 border-t border-white/[0.07] flex items-center justify-between">
                <span className="text-[11px] font-medium text-[#A0A4AE]">{t.xrayRigLabel}</span>
                <div
                  role="switch"
                  aria-checked={store.overlays.xrayRig}
                  className="bg-[#111214] rounded-[8px] p-[2px] grid grid-cols-2 gap-0.5 w-24 h-6"
                >
                  <button
                    type="button"
                    onClick={() => store.setOverlays((o) => ({ ...o, xrayRig: false }))}
                    className={`pro-snap rounded-[6px] text-[10px] font-medium ${
                      !store.overlays.xrayRig ? "bg-[#2D2F36] text-[#F2F3F5]" : "text-[#6E737F] hover:text-[#A0A4AE]"
                    }`}
                  >
                    OFF
                  </button>
                  <button
                    type="button"
                    onClick={() => store.setOverlays((o) => ({ ...o, xrayRig: true }))}
                    className={`pro-snap rounded-[6px] text-[10px] font-medium ${
                      store.overlays.xrayRig ? "bg-[#2D2F36] text-[#38D9FF]" : "text-[#6E737F] hover:text-[#A0A4AE]"
                    }`}
                  >
                    ON
                  </button>
                </div>
              </div>

              {/* Center of Mass Floor Projection Switch */}
              <div className="pt-2 border-t border-white/[0.07] flex items-center justify-between">
                <span className="text-[11px] font-medium text-[#A0A4AE]">{t.comOverlayLabel}</span>
                <div
                  role="switch"
                  aria-checked={store.overlays.com}
                  className="bg-[#111214] rounded-[8px] p-[2px] grid grid-cols-2 gap-0.5 w-24 h-6"
                >
                  <button
                    type="button"
                    onClick={() => store.setOverlays((o) => ({ ...o, com: false }))}
                    className={`pro-snap rounded-[6px] text-[10px] font-medium ${
                      !store.overlays.com ? "bg-[#2D2F36] text-[#F2F3F5]" : "text-[#6E737F] hover:text-[#A0A4AE]"
                    }`}
                  >
                    OFF
                  </button>
                  <button
                    type="button"
                    onClick={() => store.setOverlays((o) => ({ ...o, com: true }))}
                    className={`pro-snap rounded-[6px] text-[10px] font-medium ${
                      store.overlays.com ? "bg-[#2D2F36] text-[#F2F3F5]" : "text-[#6E737F] hover:text-[#A0A4AE]"
                    }`}
                  >
                    ON
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Focused 2-Item Roblox Export Menu (.rbxmx & .luau) */}
        <div className="relative ml-1.5" ref={exportWrapRef}>
          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={exportOpen}
            onClick={() => setExportOpen((v) => !v)}
            className="pro-btn-crimson h-7 px-3.5 rounded-full flex items-center gap-1.5 text-[12px] font-medium text-white"
          >
            <Download className="w-3.5 h-3.5" strokeWidth={1.9} />
            <span>{t.exportLabel}</span>
            <ChevronDown className="w-3.5 h-3.5 opacity-90" />
          </button>

          {exportOpen && (
            <div
              role="menu"
              className="studio-panel-in fixed right-3.5 top-12 w-56 p-1.5 rounded-[14px] bg-[#18191C] border border-white/[0.1] shadow-[0_24px_64px_rgba(0,0,0,0.68)] z-50 space-y-0.5"
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  void store.downloadExport("rbxmx");
                  setExportOpen(false);
                }}
                className="w-full px-3 py-2 rounded-[8px] text-left text-[12px] text-[#F2F3F5] hover:bg-white/[0.06] flex items-center justify-between"
              >
                <span>{t.exportRbxmx}</span>
                <span className="text-[10px] font-mono-tabular text-[#6E737F]">.rbxmx</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  void store.downloadExport("luau");
                  setExportOpen(false);
                }}
                className="w-full px-3 py-2 rounded-[8px] text-left text-[12px] text-[#F2F3F5] hover:bg-white/[0.06] flex items-center justify-between"
              >
                <span>{t.exportLuau}</span>
                <span className="text-[10px] font-mono-tabular text-[#6E737F]">.luau</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
