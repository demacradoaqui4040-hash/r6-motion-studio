import {
  Check,
  FileJson,
  FileUp,
  Folder,
  FolderOpen,
  FolderPlus,
  Pencil,
  Plus,
  Save,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { getStrings } from "../state/i18n.js";
import type { StudioStore } from "../state/useStudioStore.js";

interface ProjectModalProps {
  open: boolean;
  onClose: () => void;
  store: StudioStore;
}

const PROJECT_COLORS = ["#D93842", "#38D9FF", "#52C168", "#E0B454", "#BF5AF2"] as const;

export function ProjectModal({ open, onClose, store }: ProjectModalProps) {
  const [simplifyToBezier, setSimplifyToBezier] = useState(true);
  const [newClipName, setNewClipName] = useState("");
  const [clipQuery, setClipQuery] = useState("");
  const [folderFilter, setFolderFilter] = useState<string>("__all__");
  const [creatingProj, setCreatingProj] = useState(false);
  const [newProjName, setNewProjName] = useState("");
  const [newProjColor, setNewProjColor] = useState<string>(PROJECT_COLORS[0]);
  const [renamingProjId, setRenamingProjId] = useState<string | null>(null);
  const [renameProjDraft, setRenameProjDraft] = useState("");
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [renamingFolder, setRenamingFolder] = useState<string | null>(null);
  const [renameFolderDraft, setRenameFolderDraft] = useState("");
  const [renamingClip, setRenamingClip] = useState<string | null>(null);
  const [renameClipDraft, setRenameClipDraft] = useState("");
  const [busy, setBusy] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const projectInputRef = useRef<HTMLInputElement | null>(null);
  const t = getStrings(store.locale);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  const projectFolders = useMemo(() => {
    const set = new Set<string>(store.activeProject?.folders ?? []);
    for (const c of store.clipsList) {
      if (c.folder) set.add(c.folder);
    }
    return Array.from(set);
  }, [store.activeProject?.folders, store.clipsList]);

  useEffect(() => {
    if (
      folderFilter !== "__all__" &&
      folderFilter !== "__none__" &&
      !projectFolders.includes(folderFilter)
    ) {
      setFolderFilter("__all__");
    }
  }, [folderFilter, projectFolders]);

  const filteredClips = useMemo(() => {
    const q = clipQuery.trim().toLowerCase();
    return store.clipsList.filter((c) => {
      if (folderFilter === "__none__" && c.folder) return false;
      if (folderFilter !== "__all__" && folderFilter !== "__none__" && c.folder !== folderFilter) {
        return false;
      }
      if (q && !c.name.toLowerCase().includes(q) && !(c.folder ?? "").toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [clipQuery, folderFilter, store.clipsList]);

  const uncategorizedCount = useMemo(
    () => store.clipsList.filter((c) => !c.folder).length,
    [store.clipsList]
  );

  if (!open) return null;

  const activeTargetFolder =
    folderFilter !== "__all__" && folderFilter !== "__none__" ? folderFilter : undefined;

  const handleImportFile = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    try {
      const ok = await store.importExternalFile(file, simplifyToBezier, activeTargetFolder);
      if (ok && (file.name.toLowerCase().endsWith(".r6proj.json") || file.name.toLowerCase().endsWith(".blend"))) {
        setFolderFilter("__all__");
      }
    } finally {
      setBusy(false);
    }
  };

  const submitNewProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newProjName.trim()) return;
    const ok = await store.createProject({ name: newProjName.trim(), color: newProjColor });
    if (ok) {
      setNewProjName("");
      setCreatingProj(false);
      setFolderFilter("__all__");
    }
  };

  const commitProjRename = async (pid: string) => {
    const trimmed = renameProjDraft.trim();
    setRenamingProjId(null);
    if (!trimmed) return;
    await store.updateProject(pid, { name: trimmed });
  };

  const submitNewFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newFolderName.trim();
    if (!trimmed) return;
    const ok = await store.createFolder(trimmed);
    if (ok) {
      setNewFolderName("");
      setCreatingFolder(false);
      setFolderFilter(trimmed);
    }
  };

  const commitFolderRename = async (oldName: string) => {
    const trimmed = renameFolderDraft.trim();
    setRenamingFolder(null);
    if (!trimmed || trimmed === oldName) return;
    const ok = await store.renameFolder(oldName, trimmed);
    if (ok && folderFilter === oldName) setFolderFilter(trimmed);
  };

  const commitClipRename = async (oldName: string) => {
    const trimmed = renameClipDraft.trim();
    setRenamingClip(null);
    if (!trimmed || trimmed === oldName) return;
    await store.renameClip(oldName, trimmed);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t.projectModalTitle}
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-[3px] flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="studio-panel-in w-[840px] max-w-[95vw] h-[610px] max-h-[88vh] rounded-2xl bg-[#18191C] border border-white/[0.09] shadow-[0_28px_80px_rgba(0,0,0,0.75)] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="h-12 px-5 border-b border-white/[0.08] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-[#D93842]/18 flex items-center justify-center text-[#FF8F96]">
              <FolderOpen className="w-4 h-4" />
            </div>
            <div>
              <h2 className="font-display text-[14px] font-semibold text-[#F2F3F5]">
                {t.projectModalTitle}
              </h2>
              <p className="text-[11px] text-[#A0A4AE]">{t.projectModalSub}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.cancelBtn}
            className="w-8 h-8 rounded-lg hover:bg-white/[0.08] flex items-center justify-center text-[#A0A4AE] hover:text-[#F2F3F5]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 2-Column Organizer Body */}
        <div className="flex-1 min-h-0 flex flex-col sm:flex-row">
          {/* Left Column: Real Folder Projects */}
          <aside className="w-full sm:w-[244px] shrink-0 border-b sm:border-b-0 sm:border-r border-white/[0.08] bg-[#141518] flex flex-col">
            <div className="px-3.5 pt-3 pb-2 flex items-center justify-between">
              <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[#A0A4AE]">
                {t.projectsHeading} ({store.projects.length})
              </span>
              <button
                type="button"
                onClick={() => setCreatingProj((v) => !v)}
                className="pro-snap h-6 px-2 rounded-md bg-white/[0.06] hover:bg-white/[0.12] text-[10.5px] font-medium text-[#FF8F96] flex items-center gap-1"
              >
                <Plus className="w-3 h-3" />
                <span>{t.create}</span>
              </button>
            </div>

            {creatingProj && (
              <form
                onSubmit={(e) => void submitNewProject(e)}
                className="mx-3 mb-2 p-2.5 rounded-xl bg-[#18191C] border border-white/[0.09] space-y-2"
              >
                <input
                  autoFocus
                  value={newProjName}
                  onChange={(e) => setNewProjName(e.target.value)}
                  placeholder={t.newProjectPlaceholder}
                  className="w-full h-7 rounded-md bg-[#111214] border border-white/[0.12] focus:border-[#D93842] px-2 text-[11.5px] text-[#F2F3F5] outline-none"
                />
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    {PROJECT_COLORS.map((col) => (
                      <button
                        key={col}
                        type="button"
                        onClick={() => setNewProjColor(col)}
                        style={{ backgroundColor: col }}
                        className={`w-3.5 h-3.5 rounded-full transition-transform ${
                          newProjColor === col ? "scale-125 ring-2 ring-white/80" : "opacity-65 hover:opacity-100"
                        }`}
                      />
                    ))}
                  </div>
                  <button
                    type="submit"
                    className="pro-btn-crimson h-6 px-2.5 rounded-md text-[10.5px] font-medium text-white"
                  >
                    {t.create}
                  </button>
                </div>
              </form>
            )}

            <div className="flex-1 overflow-y-auto px-2 pb-2 space-y-0.5">
              {store.projects.map((p) => {
                const isActive = p.id === store.activeProject?.id;
                const isRenaming = renamingProjId === p.id;
                return (
                  <div
                    key={p.id}
                    className={`group rounded-lg px-2.5 py-2 flex items-center justify-between gap-1.5 transition-colors ${
                      isActive
                        ? "bg-[#222328] text-[#F2F3F5] border border-white/[0.08]"
                        : "text-[#A0A4AE] hover:bg-white/[0.04] hover:text-[#F2F3F5] border border-transparent"
                    }`}
                  >
                    {isRenaming ? (
                      <input
                        autoFocus
                        value={renameProjDraft}
                        onChange={(e) => setRenameProjDraft(e.target.value)}
                        onBlur={() => void commitProjRename(p.id)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") void commitProjRename(p.id);
                          if (e.key === "Escape") setRenamingProjId(null);
                        }}
                        className="flex-1 h-6 bg-[#111214] border border-[#D93842]/70 rounded px-1.5 text-[11.5px] text-[#F2F3F5] outline-none"
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setFolderFilter("__all__");
                          setClipQuery("");
                          void store.switchProject(p.id);
                        }}
                        className="flex-1 min-w-0 flex items-center gap-2 text-left"
                      >
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: p.color ?? "#D93842" }}
                        />
                        <span className="text-[12px] font-medium truncate">{p.name}</span>
                      </button>
                    )}

                    <div className="flex items-center gap-1 shrink-0">
                      <div className="hidden group-hover:flex items-center gap-0.5">
                        <button
                          type="button"
                          title={t.renameLabel}
                          onClick={() => {
                            setRenamingProjId(p.id);
                            setRenameProjDraft(p.name);
                          }}
                          className="p-1 rounded hover:bg-white/[0.08] text-[#A0A4AE] hover:text-[#F2F3F5]"
                        >
                          <Pencil className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          disabled={store.projects.length <= 1}
                          title={store.projects.length <= 1 ? t.cannotDeleteLastProject : t.deleteLabel}
                          onClick={() => {
                            if (window.confirm(`${t.confirmDeleteProject} "${p.name}"?`)) {
                              void store.deleteProject(p.id);
                            }
                          }}
                          className="p-1 rounded hover:bg-[#D93842]/20 text-[#A0A4AE] hover:text-[#FF8F96] disabled:opacity-30"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                      <span className="text-[10.5px] font-mono-tabular text-[#6E737F] min-w-[16px] text-right">
                        {p.clipCount}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Project Bundle Save / Open */}
            <div className="p-2.5 border-t border-white/[0.08] grid grid-cols-2 gap-1.5">
              <button
                type="button"
                title={t.saveProjectBtn}
                onClick={() => void store.saveProjectToDisk()}
                className="pro-btn-crimson h-8 px-2 rounded-lg text-white text-[11px] font-medium flex items-center justify-center gap-1.5"
              >
                <Save className="w-3.5 h-3.5 shrink-0" />
                <span>{store.locale === "es" ? "Guardar" : "Save"}</span>
              </button>
              <button
                type="button"
                title={t.openProjectBtn}
                onClick={() => projectInputRef.current?.click()}
                className="pro-btn-surface h-8 px-2 rounded-lg bg-[#222328] hover:bg-[#2D2F36] text-[#F2F3F5] text-[11px] font-medium flex items-center justify-center gap-1.5"
              >
                <FolderOpen className="w-3.5 h-3.5 text-[#A0A4AE] shrink-0" />
                <span>{store.locale === "es" ? "Abrir" : "Open"}</span>
              </button>
              <input
                ref={projectInputRef}
                type="file"
                accept=".json,.r6proj.json"
                className="hidden"
                onChange={(e) => {
                  void handleImportFile(e.target.files?.[0]);
                  e.currentTarget.value = "";
                }}
              />
            </div>
          </aside>

          {/* Right Column: Active Project Folders, Clips & Import */}
          <div className="flex-1 min-w-0 flex flex-col bg-[#18191C]">
            {/* Toolbar: Active Project + Search + New Clip */}
            <div className="px-4 py-3 border-b border-white/[0.08] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className="w-2.5 h-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: store.activeProject?.color ?? "#D93842" }}
                />
                <span className="font-display text-[13px] font-semibold text-[#F2F3F5] truncate">
                  {store.activeProject?.name ?? t.project}
                </span>
                <span className="text-[11px] font-mono-tabular text-[#6E737F]">
                  ({store.clipsList.length})
                </span>
              </div>

              <div className="flex items-center gap-2">
                <div className="h-7 w-40 rounded-lg bg-[#111214] border border-white/[0.09] px-2 flex items-center gap-1.5">
                  <Search className="w-3.5 h-3.5 text-[#6E737F] shrink-0" />
                  <input
                    value={clipQuery}
                    onChange={(e) => setClipQuery(e.target.value)}
                    placeholder={t.searchClipsPlaceholder}
                    className="flex-1 min-w-0 bg-transparent text-[11px] text-[#F2F3F5] placeholder-[#6E737F] outline-none"
                  />
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!newClipName.trim()) return;
                    void store.createNewClip(newClipName.trim(), activeTargetFolder);
                    setNewClipName("");
                  }}
                  className="flex items-center gap-1"
                >
                  <input
                    value={newClipName}
                    onChange={(e) => setNewClipName(e.target.value)}
                    placeholder={t.newClipPlaceholder}
                    className="h-7 w-32 rounded-lg bg-[#111214] border border-white/[0.09] focus:border-[#D93842]/70 px-2 text-[11px] text-[#F2F3F5] placeholder-[#6E737F] outline-none"
                  />
                  <button
                    type="submit"
                    className="pro-snap h-7 px-2.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.15] text-[11px] font-medium text-[#F2F3F5] flex items-center gap-1"
                  >
                    <Plus className="w-3 h-3" />
                    <span>{t.create}</span>
                  </button>
                </form>
              </div>
            </div>

            {/* In-Project Folders Pill Bar */}
            <div className="px-4 py-2 border-b border-white/[0.06] bg-[#141518]/60 flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => setFolderFilter("__all__")}
                className={`h-6 px-2.5 rounded-full text-[10.5px] font-medium transition-colors ${
                  folderFilter === "__all__"
                    ? "bg-[#2D2F36] text-[#F2F3F5]"
                    : "text-[#A0A4AE] hover:bg-white/[0.05] hover:text-[#F2F3F5]"
                }`}
              >
                {t.allClipsLabel} ({store.clipsList.length})
              </button>

              {projectFolders.map((folder) => {
                const active = folderFilter === folder;
                const count = store.clipsList.filter((c) => c.folder === folder).length;
                if (renamingFolder === folder) {
                  return (
                    <input
                      key={folder}
                      autoFocus
                      value={renameFolderDraft}
                      onChange={(e) => setRenameFolderDraft(e.target.value)}
                      onBlur={() => void commitFolderRename(folder)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void commitFolderRename(folder);
                        if (e.key === "Escape") setRenamingFolder(null);
                      }}
                      className="h-6 w-28 rounded-full bg-[#111214] border border-[#D93842]/70 px-2.5 text-[10.5px] text-[#F2F3F5] outline-none"
                    />
                  );
                }
                return (
                  <div
                    key={folder}
                    className={`group h-6 pl-2.5 pr-1.5 rounded-full flex items-center gap-1 text-[10.5px] font-medium transition-colors ${
                      active
                        ? "bg-[#D93842]/22 text-[#FF8F96] border border-[#D93842]/40"
                        : "bg-white/[0.04] text-[#A0A4AE] hover:bg-white/[0.08] hover:text-[#F2F3F5] border border-transparent"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setFolderFilter(folder)}
                      className="flex items-center gap-1"
                    >
                      <Folder className="w-3 h-3" />
                      <span>{folder}</span>
                      <span className="text-[9.5px] font-mono-tabular opacity-70">{count}</span>
                    </button>
                    <button
                      type="button"
                      title={t.renameLabel}
                      onClick={() => {
                        setRenamingFolder(folder);
                        setRenameFolderDraft(folder);
                      }}
                      className="hidden group-hover:inline-flex p-0.5 rounded hover:bg-white/[0.1]"
                    >
                      <Pencil className="w-2.5 h-2.5" />
                    </button>
                    <button
                      type="button"
                      title={t.deleteLabel}
                      onClick={() => void store.deleteFolder(folder)}
                      className="hidden group-hover:inline-flex p-0.5 rounded hover:bg-white/[0.1]"
                    >
                      <X className="w-2.5 h-2.5" />
                    </button>
                  </div>
                );
              })}

              {uncategorizedCount > 0 && projectFolders.length > 0 && (
                <button
                  type="button"
                  onClick={() => setFolderFilter("__none__")}
                  className={`h-6 px-2.5 rounded-full text-[10.5px] font-medium transition-colors ${
                    folderFilter === "__none__"
                      ? "bg-[#2D2F36] text-[#F2F3F5]"
                      : "text-[#6E737F] hover:bg-white/[0.05] hover:text-[#A0A4AE]"
                  }`}
                >
                  {t.noFolderLabel} ({uncategorizedCount})
                </button>
              )}

              {creatingFolder ? (
                <form onSubmit={(e) => void submitNewFolder(e)} className="flex items-center gap-1">
                  <input
                    autoFocus
                    value={newFolderName}
                    onChange={(e) => setNewFolderName(e.target.value)}
                    onBlur={() => !newFolderName && setCreatingFolder(false)}
                    placeholder={t.newFolderPlaceholder}
                    className="h-6 w-28 rounded-full bg-[#111214] border border-[#D93842]/70 px-2.5 text-[10.5px] text-[#F2F3F5] outline-none"
                  />
                  <button
                    type="submit"
                    className="h-6 px-2 rounded-full bg-[#D93842] text-white text-[10px] font-medium"
                  >
                    +
                  </button>
                </form>
              ) : (
                <button
                  type="button"
                  onClick={() => setCreatingFolder(true)}
                  className="h-6 px-2 rounded-full border border-dashed border-white/[0.14] hover:border-white/[0.28] text-[10.5px] text-[#A0A4AE] hover:text-[#F2F3F5] flex items-center gap-1"
                >
                  <FolderPlus className="w-3 h-3" />
                  <span>{t.newFolderBtn}</span>
                </button>
              )}
            </div>

            {/* Filtered Clips List with Folder Assign & Move-to-Project */}
            <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3">
              {filteredClips.length === 0 ? (
                <div className="h-full min-h-[120px] rounded-xl border border-dashed border-white/[0.08] bg-[#111214] flex items-center justify-center px-6 text-center text-[11.5px] text-[#6E737F]">
                  {t.emptyProjectHint}
                </div>
              ) : (
                <div className="rounded-xl border border-white/[0.08] bg-[#111214] divide-y divide-white/[0.06]">
                  {filteredClips.map((c) => {
                    const isActive = c.name === store.clip.name;
                    const isRenaming = renamingClip === c.name;
                    return (
                      <div
                        key={c.name}
                        className={`group px-3 py-2 flex items-center justify-between gap-2 transition-colors ${
                          isActive ? "bg-[#D93842]/14" : "hover:bg-white/[0.03]"
                        }`}
                      >
                        <div className="min-w-0 flex-1 flex items-center gap-2">
                          {isRenaming ? (
                            <input
                              autoFocus
                              value={renameClipDraft}
                              onChange={(e) => setRenameClipDraft(e.target.value)}
                              onBlur={() => void commitClipRename(c.name)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") void commitClipRename(c.name);
                                if (e.key === "Escape") setRenamingClip(null);
                              }}
                              className="h-6 w-48 rounded bg-[#18191C] border border-[#D93842]/70 px-2 text-xs text-[#F2F3F5] outline-none"
                            />
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                void store.fetchClip(c.name);
                                onClose();
                              }}
                              className="min-w-0 flex items-center gap-2 text-left"
                            >
                              <span
                                className={`text-xs font-medium truncate ${
                                  isActive ? "text-[#F2F3F5]" : "text-[#D4D7DF] hover:text-white"
                                }`}
                              >
                                {c.name}
                              </span>
                              {isActive && (
                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#D93842]/25 text-[#FF8F96] text-[10px] font-medium shrink-0">
                                  <Check className="w-2.5 h-2.5" /> {t.activeBadge}
                                </span>
                              )}
                            </button>
                          )}
                          <span className="hidden md:inline text-[10.5px] font-mono-tabular text-[#6E737F] shrink-0">
                            {c.durationFrames}f · {c.fps}fps{c.loop ? " · Loop" : ""}
                          </span>
                        </div>

                        {/* Folder + Move-to-Project + Rename/Delete */}
                        <div className="flex items-center gap-1.5 shrink-0">
                          <select
                            aria-label={t.moveToFolderLabel}
                            title={t.moveToFolderLabel}
                            value={c.folder ?? ""}
                            onChange={(e) =>
                              void store.setClipFolder(c.name, e.target.value ? e.target.value : undefined)
                            }
                            className="h-6 max-w-[116px] rounded-md bg-[#18191C] border border-white/[0.08] px-1.5 text-[10.5px] text-[#A0A4AE] hover:text-[#F2F3F5] outline-none cursor-pointer"
                          >
                            <option value="">{t.noFolderLabel}</option>
                            {projectFolders.map((f) => (
                              <option key={f} value={f}>
                                {f}
                              </option>
                            ))}
                          </select>

                          {store.projects.length > 1 && (
                            <select
                              aria-label={t.moveToProjectLabel}
                              title={t.moveToProjectLabel}
                              value={store.activeProject?.id ?? ""}
                              onChange={(e) => {
                                if (e.target.value && e.target.value !== store.activeProject?.id) {
                                  void store.moveClipToProject(c.name, e.target.value);
                                }
                              }}
                              className="h-6 max-w-[116px] rounded-md bg-[#18191C] border border-white/[0.08] px-1.5 text-[10.5px] text-[#A0A4AE] hover:text-[#F2F3F5] outline-none cursor-pointer"
                            >
                              {store.projects.map((proj) => (
                                <option key={proj.id} value={proj.id}>
                                  {proj.id === store.activeProject?.id ? proj.name : `→ ${proj.name}`}
                                </option>
                              ))}
                            </select>
                          )}

                          <button
                            type="button"
                            title={t.renameLabel}
                            onClick={() => {
                              setRenamingClip(c.name);
                              setRenameClipDraft(c.name);
                            }}
                            className="p-1 rounded hover:bg-white/[0.08] text-[#6E737F] hover:text-[#F2F3F5]"
                          >
                            <Pencil className="w-3 h-3" />
                          </button>

                          <button
                            type="button"
                            title={t.deleteLabel}
                            onClick={() => {
                              if (window.confirm(`${t.confirmDeleteClip} "${c.name}"?`)) {
                                void store.deleteClipByName(c.name);
                              }
                            }}
                            className="p-1 rounded hover:bg-[#D93842]/20 text-[#6E737F] hover:text-[#FF8F96]"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Compact Footer Import & Local Clip Export */}
            <div className="px-4 py-3 border-t border-white/[0.08] bg-[#141518] space-y-2 shrink-0">
              <div
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  void handleImportFile(e.dataTransfer?.files?.[0]);
                }}
                className="rounded-xl border border-dashed border-white/[0.16] bg-[#111214] hover:border-[#D93842]/60 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 transition-colors"
              >
                <div className="min-w-0">
                  <div className="text-[11.5px] font-medium text-[#F2F3F5]">
                    {busy ? t.processingFile : t.dropOrChooseFile}
                  </div>
                  <div className="text-[10px] font-mono-tabular text-[#6E737F]">
                    .blend · .rbxmx · .moonanim.json · .rbxanim.json · .glb
                  </div>
                </div>
                <div className="flex items-center gap-2.5 shrink-0">
                  <label className="flex items-center gap-1.5 text-[10.5px] text-[#A0A4AE] cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={simplifyToBezier}
                      onChange={(e) => setSimplifyToBezier(e.target.checked)}
                      className="accent-[#52C168] rounded"
                    />
                    <Sparkles className="w-3 h-3 text-[#52C168]" />
                    <span>{t.simplifyOnImport}</span>
                  </label>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => fileInputRef.current?.click()}
                    className="pro-snap h-7 px-2.5 rounded-lg bg-[#222328] hover:bg-[#2D2F36] border border-white/[0.08] text-[#F2F3F5] text-[11px] font-medium flex items-center gap-1.5 disabled:opacity-50"
                  >
                    <FileUp className="w-3.5 h-3.5 text-[#FF8F96]" />
                    <span>{busy ? t.importing : t.chooseFile}</span>
                  </button>
                  <button
                    type="button"
                    disabled={!store.clip.name}
                    onClick={() => void store.saveCurrentClipLocal()}
                    className="pro-snap h-7 px-2.5 rounded-lg bg-[#222328] hover:bg-[#2D2F36] border border-white/[0.08] text-[#F2F3F5] text-[11px] font-medium flex items-center gap-1.5 disabled:opacity-40"
                  >
                    <FileJson className="w-3.5 h-3.5 text-[#52C168]" />
                    <span>{t.saveClipLocalBtn}</span>
                  </button>
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".blend,.rbxmx,.json,.moonanim.json,.rbxanim.json,.glb,.gltf"
                  className="hidden"
                  onChange={(e) => {
                    void handleImportFile(e.target.files?.[0]);
                    e.currentTarget.value = "";
                  }}
                />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
