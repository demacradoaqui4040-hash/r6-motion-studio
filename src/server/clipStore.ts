import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { fromMotor6DTransform, parseRbxmxToClip, quatFromMotorMatrix } from "../shared/exporters.js";
import { analyzeClipTelemetry } from "../shared/telemetry.js";
import type {
  ClipHistoryOverview,
  ClipVersionEntry,
  ClipVersionKind,
  ClipVersionMeta,
  EasingDirection,
  EasingStyle,
  JointName,
  Keyframe,
  ProjectMeta,
  ProjectSummary,
  RigClip,
  StudioProject,
} from "../shared/types.js";

function findStudioRoot(startDir: string): string {
  let dir = startDir;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, "package.json"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(startDir, "..", "..");
}

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const STUDIO_ROOT = findStudioRoot(THIS_DIR);
export const CLIPS_DIR = path.join(STUDIO_ROOT, "clips");
export const HISTORY_DIR = path.join(CLIPS_DIR, ".history");
export const PROJECTS_DIR = path.join(STUDIO_ROOT, "projects");
export const WORKSPACE_STATE_PATH = path.join(PROJECTS_DIR, ".local", "workspace.json");

export function getProjectsDir(): string {
  const override = process.env.ANIM_STUDIO_PROJECTS_DIR?.trim();
  return override ? path.resolve(override) : PROJECTS_DIR;
}

export function getWorkspaceStatePath(): string {
  return path.join(getProjectsDir(), ".local", "workspace.json");
}

export interface ProjectFocusState {
  clip: string;
  frame: number;
  joint?: JointName;
}

interface WorkspaceLocalState {
  activeProject: string;
  focusByProject: Record<string, ProjectFocusState>;
}

interface ClipBranchState {
  activeBranch: string;
  branches: Record<string, { clip: RigClip; updatedAt: string }>;
}

export function sanitizeClipName(raw: string): string {
  const clean = raw.replace(/[^a-zA-Z0-9_-]/g, "_").replace(/^_+|_+$/g, "");
  return clean || "untitled";
}

export function sanitizeProjectId(raw: string): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return clean || "mi-proyecto";
}

export function sanitizeFolderName(raw?: string): string | undefined {
  if (!raw) return undefined;
  const clean = raw.trim().replace(/[\\/:*?"<>|]/g, "-").slice(0, 40).trim();
  return clean || undefined;
}

function sanitizeBranchName(raw: string): string {
  const clean = raw.replace(/[^a-zA-Z0-9_-]/g, "-").replace(/^-+|-+$/g, "");
  return clean || "take";
}

export function getProjectDir(projectId: string): string {
  return path.join(getProjectsDir(), sanitizeProjectId(projectId));
}

export function getProjectMetaPath(projectId: string): string {
  return path.join(getProjectDir(projectId), "project.json");
}

export function getProjectClipsDir(projectId: string): string {
  return path.join(getProjectDir(projectId), "clips");
}

export function getProjectHistoryDir(projectId: string): string {
  return path.join(getProjectDir(projectId), ".history");
}

function atomicWriteText(targetPath: string, text: string): void {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmp = `${targetPath}.${process.pid}.${Math.random().toString(36).slice(2, 7)}.tmp`;
  fs.writeFileSync(tmp, text, "utf8");
  try {
    fs.renameSync(tmp, targetPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "EPERM" || code === "EBUSY" || code === "EACCES") {
      fs.writeFileSync(targetPath, text, "utf8");
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        // Ignore cleanup failure for temp file
      }
    } else {
      throw err;
    }
  }
}

function readProjectMetaRaw(projectId: string): ProjectMeta | null {
  const p = getProjectMetaPath(projectId);
  if (!fs.existsSync(p)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(p, "utf8")) as Partial<ProjectMeta>;
    const id = sanitizeProjectId(parsed.id || projectId);
    const folders = Array.isArray(parsed.folders)
      ? Array.from(new Set(parsed.folders.map((f) => sanitizeFolderName(f)).filter((f): f is string => Boolean(f))))
      : [];
    return {
      version: 1,
      id,
      name: (parsed.name || id).trim() || id,
      ...(parsed.description ? { description: parsed.description } : {}),
      ...(parsed.color ? { color: parsed.color } : {}),
      folders,
      createdAt: parsed.createdAt ?? new Date().toISOString(),
      updatedAt: parsed.updatedAt ?? new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

function writeProjectMetaRaw(meta: ProjectMeta): ProjectMeta {
  const cleanFolders = Array.from(
    new Set(meta.folders.map((f) => sanitizeFolderName(f)).filter((f): f is string => Boolean(f)))
  );
  const clean: ProjectMeta = {
    version: 1,
    id: sanitizeProjectId(meta.id),
    name: meta.name.trim() || meta.id,
    ...(meta.description?.trim() ? { description: meta.description.trim() } : {}),
    ...(meta.color ? { color: meta.color } : {}),
    folders: cleanFolders,
    createdAt: meta.createdAt || new Date().toISOString(),
    updatedAt: meta.updatedAt || new Date().toISOString(),
  };
  fs.mkdirSync(getProjectClipsDir(clean.id), { recursive: true });
  atomicWriteText(getProjectMetaPath(clean.id), JSON.stringify(clean, null, 2));
  return clean;
}

function listProjectIdsRaw(): string[] {
  const projectsDir = getProjectsDir();
  if (!fs.existsSync(projectsDir)) return [];
  const entries = fs.readdirSync(projectsDir, { withFileTypes: true });
  const ids: string[] = [];
  for (const ent of entries) {
    if (!ent.isDirectory() || ent.name.startsWith(".")) continue;
    if (fs.existsSync(path.join(projectsDir, ent.name, "project.json"))) {
      ids.push(ent.name);
    }
  }
  return ids;
}

function classifyLegacyClip(clipName: string): { projectId: string; folder?: string } {
  const n = clipName.toLowerCase();
  if (n.startsWith("ego-")) {
    if (
      ["ego-idle", "ego-walk", "ego-sprint", "ego-jump", "ego-fall", "ego-land", "ego-def-step"].includes(n)
    ) {
      return { projectId: "ego", folder: "Locomoción" };
    }
    if (["ego-ankle-broken", "ego-stagger"].includes(n)) {
      return { projectId: "ego", folder: "Reacciones" };
    }
    return { projectId: "ego", folder: "Acciones" };
  }
  if (n.startsWith("arczi-")) {
    return { projectId: "arczi", folder: "Locomoción" };
  }
  if (n.startsWith("azure-")) {
    return { projectId: "azure", folder: "Combos" };
  }
  if (n === "jab-right") {
    return { projectId: "sumo-combat", folder: "Ataques" };
  }
  if (n.startsWith("dash-")) {
    return { projectId: "sumo-combat", folder: "Desplazamiento" };
  }
  if (n.startsWith("block-") || n === "hit-react" || n === "baki-torso-slip") {
    return { projectId: "sumo-combat", folder: "Defensa" };
  }
  if (n.includes("reference")) {
    return { projectId: "sumo-combat", folder: "Referencias" };
  }
  return { projectId: "sumo-combat" };
}

function readWorkspaceStateRaw(): WorkspaceLocalState {
  const wsPath = getWorkspaceStatePath();
  try {
    if (fs.existsSync(wsPath)) {
      const parsed = JSON.parse(fs.readFileSync(wsPath, "utf8")) as Partial<WorkspaceLocalState>;
      if (parsed && typeof parsed.activeProject === "string") {
        return {
          activeProject: parsed.activeProject,
          focusByProject: parsed.focusByProject ?? {},
        };
      }
    }
  } catch {
    // Rebuild cleanly below
  }
  return { activeProject: "", focusByProject: {} };
}

function writeWorkspaceStateRaw(state: WorkspaceLocalState): void {
  atomicWriteText(getWorkspaceStatePath(), JSON.stringify(state, null, 2));
}

const LEGACY_PROJECT_SEEDS: Record<
  string,
  { name: string; color: string; description: string; folders: string[] }
> = {
  ego: {
    name: "Ego",
    color: "#38D9FF",
    description: "Locomoción, acciones con balón y reacciones",
    folders: ["Locomoción", "Acciones", "Reacciones"],
  },
  "sumo-combat": {
    name: "Sumo Combat",
    color: "#D93842",
    description: "Golpes, dashes, defensa y referencias de combate",
    folders: ["Ataques", "Desplazamiento", "Defensa", "Referencias"],
  },
  arczi: {
    name: "Arczi",
    color: "#52C168",
    description: "Set base de locomoción R6",
    folders: ["Locomoción"],
  },
  azure: {
    name: "Azure",
    color: "#E0B454",
    description: "Combo encadenado de 6 golpes",
    folders: ["Combos"],
  },
};

export function ensureProjectsInitialized(): void {
  const existingIds = listProjectIdsRaw();
  if (existingIds.length > 0) return;

  fs.mkdirSync(getProjectsDir(), { recursive: true });
  const legacyFiles =
    !process.env.ANIM_STUDIO_PROJECTS_DIR?.trim() && fs.existsSync(CLIPS_DIR)
      ? fs.readdirSync(CLIPS_DIR).filter((f) => f.endsWith(".moonanim.json"))
      : [];

  if (legacyFiles.length === 0) {
    const now = new Date().toISOString();
    writeProjectMetaRaw({
      version: 1,
      id: "mi-proyecto",
      name: "Mi Proyecto",
      color: "#D93842",
      folders: [],
      createdAt: now,
      updatedAt: now,
    });
    const starterClip: RigClip = {
      version: 1,
      name: "mi-animacion",
      rig: "R6",
      fps: 60,
      durationFrames: 30,
      loop: false,
      tracks: {
        Torso: [{ frame: 0, rotDeg: [0, 0, 0], easing: "Sine", direction: "Out" }],
      },
      markers: [],
      updatedAt: now,
    };
    atomicWriteText(
      path.join(getProjectClipsDir("mi-proyecto"), "mi-animacion.moonanim.json"),
      JSON.stringify(starterClip, null, 2)
    );
    writeWorkspaceStateRaw({
      activeProject: "mi-proyecto",
      focusByProject: { "mi-proyecto": { clip: "mi-animacion", frame: 0, joint: "Right Arm" } },
    });
    return;
  }

  const now = new Date().toISOString();
  const createdProjects = new Set<string>();
  let legacyFocusClip: string | undefined;
  try {
    const oldFocusPath = path.join(HISTORY_DIR, "_focus.json");
    if (fs.existsSync(oldFocusPath)) {
      const oldFocus = JSON.parse(fs.readFileSync(oldFocusPath, "utf8")) as { clip?: string };
      legacyFocusClip = oldFocus.clip;
    }
  } catch {
    // Ignore malformed legacy focus
  }

  for (const file of legacyFiles) {
    const srcPath = path.join(CLIPS_DIR, file);
    try {
      const rawText = fs.readFileSync(srcPath, "utf8");
      const parsed = JSON.parse(rawText) as RigClip;
      const cleanName = sanitizeClipName(parsed.name || file.replace(/\.moonanim\.json$/, ""));
      const target = classifyLegacyClip(cleanName);
      if (!createdProjects.has(target.projectId)) {
        const seed = LEGACY_PROJECT_SEEDS[target.projectId];
        writeProjectMetaRaw({
          version: 1,
          id: target.projectId,
          name: seed?.name ?? target.projectId,
          color: seed?.color ?? "#D93842",
          description: seed?.description,
          folders: seed?.folders ?? [],
          createdAt: now,
          updatedAt: now,
        });
        createdProjects.add(target.projectId);
      }

      const migratedClip: RigClip = normalizeClipShape({
        ...parsed,
        name: cleanName,
        ...(target.folder ? { folder: target.folder } : {}),
        updatedAt: parsed.updatedAt ?? fs.statSync(srcPath).mtime.toISOString(),
      });
      const destClipPath = path.join(getProjectClipsDir(target.projectId), `${cleanName}.moonanim.json`);
      atomicWriteText(destClipPath, JSON.stringify(migratedClip, null, 2));

      const oldHistDir = path.join(HISTORY_DIR, cleanName);
      const newHistDir = path.join(getProjectHistoryDir(target.projectId), cleanName);
      if (fs.existsSync(oldHistDir) && !fs.existsSync(newHistDir)) {
        fs.mkdirSync(path.dirname(newHistDir), { recursive: true });
        try {
          fs.renameSync(oldHistDir, newHistDir);
        } catch {
          fs.cpSync(oldHistDir, newHistDir, { recursive: true });
          fs.rmSync(oldHistDir, { recursive: true, force: true });
        }
      }

      if (fs.existsSync(destClipPath)) {
        fs.unlinkSync(srcPath);
      }
    } catch {
      // Never delete unreadable legacy file if migration failed
    }
  }

  if (createdProjects.size === 0) {
    writeProjectMetaRaw({
      version: 1,
      id: "mi-proyecto",
      name: "Mi Proyecto",
      color: "#D93842",
      folders: [],
      createdAt: now,
      updatedAt: now,
    });
    createdProjects.add("mi-proyecto");
  }

  let initialActive = createdProjects.has("ego")
    ? "ego"
    : Array.from(createdProjects).sort()[0];
  const focusByProject: Record<string, ProjectFocusState> = {};
  if (legacyFocusClip) {
    const classified = classifyLegacyClip(legacyFocusClip);
    if (createdProjects.has(classified.projectId)) {
      initialActive = classified.projectId;
      focusByProject[initialActive] = { clip: sanitizeClipName(legacyFocusClip), frame: 0, joint: "Right Arm" };
    }
  }
  if (!focusByProject["ego"] && createdProjects.has("ego")) {
    const egoClips = fs.readdirSync(getProjectClipsDir("ego")).filter((f) => f.endsWith(".moonanim.json"));
    if (egoClips.includes("ego-sprint.moonanim.json")) {
      focusByProject["ego"] = { clip: "ego-sprint", frame: 0, joint: "Right Arm" };
    }
  }
  writeWorkspaceStateRaw({ activeProject: initialActive, focusByProject });
}

export function listProjects(): ProjectSummary[] {
  ensureProjectsInitialized();
  const ids = listProjectIdsRaw();
  const list: ProjectSummary[] = [];
  for (const id of ids) {
    const meta = readProjectMetaRaw(id);
    if (!meta) continue;
    const clipsDir = getProjectClipsDir(id);
    const clipCount = fs.existsSync(clipsDir)
      ? fs.readdirSync(clipsDir).filter((f) => f.endsWith(".moonanim.json")).length
      : 0;
    list.push({ ...meta, clipCount });
  }
  return list.sort((a, b) => a.name.localeCompare(b.name));
}

export function readProjectMeta(projectId: string): ProjectMeta | null {
  ensureProjectsInitialized();
  return readProjectMetaRaw(sanitizeProjectId(projectId));
}

export function getActiveProjectId(): string {
  ensureProjectsInitialized();
  const ws = readWorkspaceStateRaw();
  const ids = listProjectIdsRaw();
  if (ws.activeProject && ids.includes(ws.activeProject)) {
    return ws.activeProject;
  }
  const fallback = ids.sort()[0] || "mi-proyecto";
  ws.activeProject = fallback;
  writeWorkspaceStateRaw(ws);
  return fallback;
}

export function setActiveProjectId(projectId: string): ProjectMeta {
  ensureProjectsInitialized();
  const cleanId = sanitizeProjectId(projectId);
  const meta = readProjectMetaRaw(cleanId);
  if (!meta) throw new Error(`Project not found: ${projectId}`);
  const ws = readWorkspaceStateRaw();
  ws.activeProject = cleanId;
  writeWorkspaceStateRaw(ws);
  return meta;
}

export function getProjectFocus(projectId?: string): ProjectFocusState | null {
  ensureProjectsInitialized();
  const pid = sanitizeProjectId(projectId ?? getActiveProjectId());
  const ws = readWorkspaceStateRaw();
  return ws.focusByProject[pid] ?? null;
}

export function setProjectFocus(projectId: string, focus: ProjectFocusState): void {
  ensureProjectsInitialized();
  const pid = sanitizeProjectId(projectId);
  const ws = readWorkspaceStateRaw();
  ws.focusByProject[pid] = {
    clip: focus.clip,
    frame: Math.max(0, Math.round(focus.frame || 0)),
    joint: focus.joint ?? "Right Arm",
  };
  writeWorkspaceStateRaw(ws);
}

export function createProject(input: {
  name: string;
  description?: string;
  color?: string;
  folders?: string[];
}): ProjectMeta {
  ensureProjectsInitialized();
  const baseId = sanitizeProjectId(input.name);
  let candidate = baseId;
  let n = 2;
  while (fs.existsSync(getProjectMetaPath(candidate))) {
    candidate = `${baseId}-${n++}`;
  }
  const now = new Date().toISOString();
  return writeProjectMetaRaw({
    version: 1,
    id: candidate,
    name: input.name.trim() || candidate,
    description: input.description,
    color: input.color || "#D93842",
    folders: input.folders ?? [],
    createdAt: now,
    updatedAt: now,
  });
}

export function updateProjectMeta(
  projectId: string,
  patch: { name?: string; description?: string; color?: string; folders?: string[] }
): ProjectMeta {
  ensureProjectsInitialized();
  const cleanId = sanitizeProjectId(projectId);
  const existing = readProjectMetaRaw(cleanId);
  if (!existing) throw new Error(`Project not found: ${projectId}`);
  return writeProjectMetaRaw({
    ...existing,
    name: patch.name?.trim() || existing.name,
    description: patch.description !== undefined ? patch.description : existing.description,
    color: patch.color !== undefined ? patch.color : existing.color,
    folders: patch.folders !== undefined ? patch.folders : existing.folders,
    updatedAt: new Date().toISOString(),
  });
}

export function deleteProject(projectId: string): { deleted: boolean; nextActiveProjectId: string } {
  ensureProjectsInitialized();
  const cleanId = sanitizeProjectId(projectId);
  const ids = listProjectIdsRaw();
  if (!ids.includes(cleanId)) throw new Error(`Project not found: ${projectId}`);
  if (ids.length <= 1) throw new Error("Cannot delete the last project");

  fs.rmSync(getProjectDir(cleanId), { recursive: true, force: true });
  const ws = readWorkspaceStateRaw();
  const hadFocus = cleanId in ws.focusByProject;
  delete ws.focusByProject[cleanId];
  const remaining = listProjectIdsRaw().sort();
  const needActiveSwitch = ws.activeProject === cleanId || !remaining.includes(ws.activeProject);
  if (needActiveSwitch) {
    ws.activeProject = remaining[0];
  }
  if (hadFocus || needActiveSwitch) {
    writeWorkspaceStateRaw(ws);
  }
  return { deleted: true, nextActiveProjectId: ws.activeProject };
}

export function createProjectFolder(projectId: string, folderName: string): ProjectMeta {
  ensureProjectsInitialized();
  const cleanFolder = sanitizeFolderName(folderName);
  if (!cleanFolder) throw new Error("Folder name cannot be empty");
  const meta = readProjectMeta(projectId);
  if (!meta) throw new Error(`Project not found: ${projectId}`);
  if (!meta.folders.includes(cleanFolder)) {
    return updateProjectMeta(meta.id, { folders: [...meta.folders, cleanFolder] });
  }
  return meta;
}

export function renameProjectFolder(projectId: string, oldFolder: string, newFolder: string): ProjectMeta {
  ensureProjectsInitialized();
  const cleanId = sanitizeProjectId(projectId);
  const meta = readProjectMeta(cleanId);
  if (!meta) throw new Error(`Project not found: ${projectId}`);
  const cleanOld = sanitizeFolderName(oldFolder);
  const cleanNew = sanitizeFolderName(newFolder);
  if (!cleanOld || !cleanNew) throw new Error("Invalid folder name");

  const clips = listClips(cleanId);
  for (const summary of clips) {
    if (summary.folder === cleanOld) {
      const full = readClip(summary.name, cleanId);
      if (full) {
        writeClip({ ...full, folder: cleanNew }, cleanId);
      }
    }
  }
  const nextFolders = meta.folders.map((f) => (f === cleanOld ? cleanNew : f));
  if (!nextFolders.includes(cleanNew)) nextFolders.push(cleanNew);
  return updateProjectMeta(cleanId, { folders: nextFolders });
}

export function deleteProjectFolder(projectId: string, folderName: string): ProjectMeta {
  ensureProjectsInitialized();
  const cleanId = sanitizeProjectId(projectId);
  const meta = readProjectMeta(cleanId);
  if (!meta) throw new Error(`Project not found: ${projectId}`);
  const cleanTarget = sanitizeFolderName(folderName);
  if (!cleanTarget) return meta;

  const clips = listClips(cleanId);
  for (const summary of clips) {
    if (summary.folder === cleanTarget) {
      const full = readClip(summary.name, cleanId);
      if (full) {
        writeClip({ ...full, folder: undefined }, cleanId);
      }
    }
  }
  return updateProjectMeta(cleanId, {
    folders: meta.folders.filter((f) => f !== cleanTarget),
  });
}

export function setClipFolder(clipName: string, folder: string | undefined, projectId?: string): RigClip {
  const pid = sanitizeProjectId(projectId ?? getActiveProjectId());
  const existing = readClip(clipName, pid);
  if (!existing) throw new Error(`Clip not found: ${clipName}`);
  const cleanFolder = sanitizeFolderName(folder);
  const saved = writeClip({ ...existing, folder: cleanFolder }, pid);
  if (cleanFolder) {
    const meta = readProjectMeta(pid);
    if (meta && !meta.folders.includes(cleanFolder)) {
      updateProjectMeta(pid, { folders: [...meta.folders, cleanFolder] });
    }
  }
  return saved;
}

export function moveClipToProject(
  clipName: string,
  fromProjectId: string,
  toProjectId: string,
  targetFolder?: string
): { clip: RigClip; fromProjectId: string; toProjectId: string } {
  ensureProjectsInitialized();
  const srcPid = sanitizeProjectId(fromProjectId);
  const dstPid = sanitizeProjectId(toProjectId);
  if (!readProjectMetaRaw(srcPid)) throw new Error(`Source project not found: ${fromProjectId}`);
  if (!readProjectMetaRaw(dstPid)) throw new Error(`Target project not found: ${toProjectId}`);

  const srcClip = readClip(clipName, srcPid);
  if (!srcClip) throw new Error(`Clip "${clipName}" not found in project "${srcPid}"`);

  const cleanFolder = sanitizeFolderName(targetFolder);
  if (srcPid === dstPid) {
    const saved = setClipFolder(clipName, cleanFolder, srcPid);
    return { clip: saved, fromProjectId: srcPid, toProjectId: dstPid };
  }

  let destName = srcClip.name;
  let suffix = 2;
  while (fs.existsSync(getClipPath(destName, dstPid))) {
    destName = `${srcClip.name}_${suffix++}`;
  }

  const saved = writeClip(
    {
      ...srcClip,
      name: destName,
      folder: cleanFolder,
    },
    dstPid
  );
  if (cleanFolder) {
    const meta = readProjectMetaRaw(dstPid);
    if (meta && !meta.folders.includes(cleanFolder)) {
      updateProjectMeta(dstPid, { folders: [...meta.folders, cleanFolder] });
    }
  }

  const srcHist = getClipHistoryDir(srcClip.name, srcPid);
  const dstHist = getClipHistoryDir(destName, dstPid);
  if (fs.existsSync(srcHist) && !fs.existsSync(dstHist)) {
    fs.mkdirSync(path.dirname(dstHist), { recursive: true });
    try {
      fs.renameSync(srcHist, dstHist);
    } catch {
      fs.cpSync(srcHist, dstHist, { recursive: true });
    }
  }

  deleteClip(srcClip.name, srcPid);
  return { clip: saved, fromProjectId: srcPid, toProjectId: dstPid };
}

export function getClipHistoryDir(name: string, projectId?: string): string {
  const pid = sanitizeProjectId(projectId ?? getActiveProjectId());
  return path.join(getProjectHistoryDir(pid), sanitizeClipName(name));
}

function normalizeClipShape(clip: RigClip): RigClip {
  const cleanFolder = sanitizeFolderName(clip.folder);
  return {
    version: 1,
    name: sanitizeClipName(clip.name),
    ...(cleanFolder ? { folder: cleanFolder } : {}),
    rig: "R6",
    fps: Math.max(1, Math.round(clip.fps || 60)),
    durationFrames: Math.max(1, Math.round(clip.durationFrames || 30)),
    loop: Boolean(clip.loop),
    tracks: clip.tracks ?? {},
    markers: clip.markers ?? [],
    fx: clip.fx ?? [],
    props: Array.isArray(clip.props) && clip.props.length > 0 ? clip.props : undefined,
    updatedAt: clip.updatedAt ?? new Date().toISOString(),
  };
}

function countClipKeyframes(clip: RigClip): number {
  let total = 0;
  for (const list of Object.values(clip.tracks ?? {})) {
    total += list?.length ?? 0;
  }
  return total;
}

function clipContentSignature(clip: RigClip): string {
  return JSON.stringify({
    fps: clip.fps,
    durationFrames: clip.durationFrames,
    loop: clip.loop,
    tracks: clip.tracks ?? {},
    markers: clip.markers ?? [],
    fx: clip.fx ?? [],
    props: clip.props ?? [],
  });
}

function resolveProjectId(projectId?: string): string {
  ensureProjectsInitialized();
  return sanitizeProjectId(projectId ?? getActiveProjectId());
}

export function getClipPath(name: string, projectId?: string): string {
  const pid = resolveProjectId(projectId);
  return path.join(getProjectClipsDir(pid), `${sanitizeClipName(name)}.moonanim.json`);
}

export function listClips(
  projectId?: string
): Array<{ name: string; folder?: string; fps: number; durationFrames: number; loop: boolean; updatedAt?: string }> {
  const pid = resolveProjectId(projectId);
  const clipsDir = getProjectClipsDir(pid);
  fs.mkdirSync(clipsDir, { recursive: true });
  const files = fs.readdirSync(clipsDir).filter((f) => f.endsWith(".moonanim.json"));
  const items: Array<{
    name: string;
    folder?: string;
    fps: number;
    durationFrames: number;
    loop: boolean;
    updatedAt?: string;
  }> = [];
  for (const file of files) {
    try {
      const raw = fs.readFileSync(path.join(clipsDir, file), "utf8");
      const clip = JSON.parse(raw) as RigClip;
      const folder = sanitizeFolderName(clip.folder);
      items.push({
        name: clip.name || file.replace(/\.moonanim\.json$/, ""),
        ...(folder ? { folder } : {}),
        fps: clip.fps ?? 60,
        durationFrames: clip.durationFrames ?? 30,
        loop: Boolean(clip.loop),
        updatedAt: clip.updatedAt,
      });
    } catch {
      // Skip malformed external file gracefully
    }
  }
  return items.sort((a, b) => a.name.localeCompare(b.name));
}

export function readClip(name: string, projectId?: string): RigClip | null {
  const pid = resolveProjectId(projectId);
  const p = getClipPath(name, pid);
  if (!fs.existsSync(p)) return null;
  const clip = JSON.parse(fs.readFileSync(p, "utf8")) as RigClip;
  clip.name = sanitizeClipName(clip.name || name);
  const cleanFolder = sanitizeFolderName(clip.folder);
  if (cleanFolder) clip.folder = cleanFolder;
  else delete clip.folder;
  return clip;
}

export function writeClip(clip: RigClip, projectId?: string): RigClip {
  const pid = resolveProjectId(projectId);
  fs.mkdirSync(getProjectClipsDir(pid), { recursive: true });
  const normalized = normalizeClipShape({
    ...clip,
    updatedAt: new Date().toISOString(),
  });
  const p = getClipPath(normalized.name, pid);
  atomicWriteText(p, JSON.stringify(normalized, null, 2));
  syncClipBranchHeadIfInitialized(normalized, pid);
  if (normalized.folder) {
    const meta = readProjectMetaRaw(pid);
    if (meta && !meta.folders.includes(normalized.folder)) {
      writeProjectMetaRaw({
        ...meta,
        folders: [...meta.folders, normalized.folder],
        updatedAt: new Date().toISOString(),
      });
    }
  }
  return normalized;
}

export function deleteClip(name: string, projectId?: string): boolean {
  const pid = resolveProjectId(projectId);
  const p = getClipPath(name, pid);
  if (!fs.existsSync(p)) return false;
  fs.unlinkSync(p);
  const histDir = getClipHistoryDir(name, pid);
  if (fs.existsSync(histDir)) {
    fs.rmSync(histDir, { recursive: true, force: true });
  }
  return true;
}

export function renameClip(oldName: string, newName: string, projectId?: string): RigClip {
  const pid = resolveProjectId(projectId);
  const existing = readClip(oldName, pid);
  if (!existing) throw new Error(`Clip not found: ${oldName}`);
  const oldClean = existing.name;
  const cleanTarget = sanitizeClipName(newName);
  const oldPath = getClipPath(oldClean, pid);
  const saved = writeClip({ ...existing, name: cleanTarget }, pid);
  const newPath = getClipPath(saved.name, pid);
  if (oldPath !== newPath && fs.existsSync(oldPath)) {
    fs.unlinkSync(oldPath);
    const oldHist = getClipHistoryDir(oldClean, pid);
    const newHist = getClipHistoryDir(saved.name, pid);
    if (fs.existsSync(oldHist) && !fs.existsSync(newHist)) {
      fs.mkdirSync(path.dirname(newHist), { recursive: true });
      fs.renameSync(oldHist, newHist);
    }
  }
  return saved;
}

export function exportProjectBundle(projectId?: string): StudioProject {
  const pid = resolveProjectId(projectId);
  const meta = readProjectMetaRaw(pid) ?? {
    version: 1 as const,
    id: pid,
    name: pid,
    folders: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  const summaries = listClips(pid);
  const clips: RigClip[] = [];
  for (const s of summaries) {
    const full = readClip(s.name, pid);
    if (full) clips.push(full);
  }
  const focus = getProjectFocus(pid);
  const validActive =
    (focus?.clip && clips.some((c) => c.name === focus.clip) ? focus.clip : clips[0]?.name) ?? "";
  const activeClip = clips.find((c) => c.name === validActive);
  return {
    version: 1,
    format: "r6-motion-project",
    name: meta.name,
    ...(meta.description ? { description: meta.description } : {}),
    ...(meta.color ? { color: meta.color } : {}),
    folders: meta.folders,
    updatedAt: new Date().toISOString(),
    activeClip: validActive,
    props: activeClip?.props ?? [],
    clips,
  };
}

export function importProjectBundle(
  project: StudioProject,
  opts?: { intoActiveProject?: boolean; switchTo?: boolean }
): { project: ProjectMeta; importedCount: number; activeClip: string } {
  ensureProjectsInitialized();
  let targetMeta: ProjectMeta;
  if (opts?.intoActiveProject) {
    const pid = getActiveProjectId();
    targetMeta = readProjectMetaRaw(pid) ?? createProject({ name: project.name || pid });
  } else {
    targetMeta = createProject({
      name: project.name?.trim() || "Proyecto Importado",
      description: project.description,
      color: project.color || "#38D9FF",
      folders: project.folders ?? [],
    });
  }

  let importedCount = 0;
  let firstClip: RigClip | null = null;
  let targetClip: RigClip | null = null;
  const wantActive = sanitizeClipName(project.activeClip || "");
  for (const c of project.clips) {
    const saved = writeClip(c, targetMeta.id);
    importedCount += 1;
    if (!firstClip) firstClip = saved;
    if (project.activeClip && saved.name === wantActive) {
      targetClip = saved;
    }
  }
  const chosenClip = targetClip ?? firstClip;
  if (opts?.switchTo !== false) {
    setActiveProjectId(targetMeta.id);
    if (chosenClip) {
      setProjectFocus(targetMeta.id, { clip: chosenClip.name, frame: 0, joint: "Right Arm" });
    }
  }
  const refreshed = readProjectMetaRaw(targetMeta.id) ?? targetMeta;
  return {
    project: refreshed,
    importedCount,
    activeClip: chosenClip?.name ?? "",
  };
}

function readHistoryState(name: string, fallbackClip?: RigClip, projectId?: string): ClipBranchState {
  const pid = resolveProjectId(projectId);
  const cleanName = sanitizeClipName(name);
  const statePath = path.join(getClipHistoryDir(cleanName, pid), "state.json");
  if (fs.existsSync(statePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(statePath, "utf8")) as ClipBranchState;
      if (parsed && parsed.activeBranch && parsed.branches) return parsed;
    } catch {
      // Rebuild cleanly below if corrupted
    }
  }
  const active = fallbackClip ?? readClip(cleanName, pid);
  const baseClip = active
    ? normalizeClipShape(active)
    : normalizeClipShape({
        version: 1,
        name: cleanName,
        rig: "R6",
        fps: 60,
        durationFrames: 30,
        loop: false,
        tracks: {},
        markers: [],
      });
  return {
    activeBranch: "main",
    branches: {
      main: { clip: baseClip, updatedAt: baseClip.updatedAt ?? new Date().toISOString() },
    },
  };
}

function writeHistoryState(name: string, state: ClipBranchState, projectId?: string): void {
  const pid = resolveProjectId(projectId);
  const statePath = path.join(getClipHistoryDir(name, pid), "state.json");
  atomicWriteText(statePath, JSON.stringify(state, null, 2));
}

function syncClipBranchHeadIfInitialized(clip: RigClip, projectId?: string): void {
  const pid = resolveProjectId(projectId);
  const histDir = getClipHistoryDir(clip.name, pid);
  const statePath = path.join(histDir, "state.json");
  if (!fs.existsSync(statePath)) return;
  const state = readHistoryState(clip.name, clip, pid);
  state.branches[state.activeBranch] = {
    clip,
    updatedAt: clip.updatedAt ?? new Date().toISOString(),
  };
  writeHistoryState(clip.name, state, pid);
}

function readVersionsIndex(name: string, projectId?: string): ClipVersionMeta[] {
  const pid = resolveProjectId(projectId);
  const idxPath = path.join(getClipHistoryDir(name, pid), "versions.json");
  if (!fs.existsSync(idxPath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(idxPath, "utf8")) as ClipVersionMeta[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeVersionsIndex(name: string, versions: ClipVersionMeta[], projectId?: string): void {
  const pid = resolveProjectId(projectId);
  const idxPath = path.join(getClipHistoryDir(name, pid), "versions.json");
  atomicWriteText(idxPath, JSON.stringify(versions, null, 2));
}

function writeVersionSnapshotFile(name: string, id: string, clip: RigClip, projectId?: string): void {
  const pid = resolveProjectId(projectId);
  const snapPath = path.join(getClipHistoryDir(name, pid), "snapshots", `${id}.json`);
  atomicWriteText(snapPath, JSON.stringify(clip, null, 2));
}

function readVersionSnapshotFile(name: string, id: string, projectId?: string): RigClip | null {
  const pid = resolveProjectId(projectId);
  const snapPath = path.join(getClipHistoryDir(name, pid), "snapshots", `${id}.json`);
  if (!fs.existsSync(snapPath)) return null;
  try {
    return normalizeClipShape(JSON.parse(fs.readFileSync(snapPath, "utf8")) as RigClip);
  } catch {
    return null;
  }
}

/** Lists active take/branch and immutable snapshot history for a clip. */
export function listClipVersions(name: string, projectId?: string): ClipHistoryOverview {
  const pid = resolveProjectId(projectId);
  const cleanName = sanitizeClipName(name);
  const state = readHistoryState(cleanName, undefined, pid);
  const versions = readVersionsIndex(cleanName, pid);
  const branches = Object.keys(state.branches).sort((a, b) =>
    a === "main" ? -1 : b === "main" ? 1 : a.localeCompare(b)
  );
  return {
    clipName: cleanName,
    activeBranch: state.activeBranch,
    branches: branches.length > 0 ? branches : ["main"],
    versions,
  };
}

/** Creates an immutable version checkpoint (manual, auto, or pre-restore) on the clip's history store. */
export function createClipSnapshot(
  name: string,
  opts?: { label?: string; kind?: ClipVersionKind; clipOverride?: RigClip; minIntervalMs?: number; projectId?: string }
): { created: boolean; version?: ClipVersionEntry; history: ClipHistoryOverview } {
  const pid = resolveProjectId(opts?.projectId);
  const cleanName = sanitizeClipName(name);
  const sourceClip = opts?.clipOverride ?? readClip(cleanName, pid);
  if (!sourceClip) throw new Error(`Clip not found: ${name}`);

  const normalized = normalizeClipShape({ ...sourceClip, name: cleanName });
  const state = readHistoryState(cleanName, normalized, pid);
  const branch = state.activeBranch;
  state.branches[branch] = {
    clip: normalized,
    updatedAt: new Date().toISOString(),
  };

  let versions = readVersionsIndex(cleanName, pid);
  const kind: ClipVersionKind = opts?.kind ?? "manual";
  if (opts?.minIntervalMs && opts.minIntervalMs > 0) {
    const latestOnBranch = versions.find((v) => v.branch === branch);
    if (latestOnBranch) {
      const elapsed = Date.now() - Date.parse(latestOnBranch.createdAt);
      const latestClip = readVersionSnapshotFile(cleanName, latestOnBranch.id, pid);
      if (
        elapsed < opts.minIntervalMs ||
        (latestClip && clipContentSignature(latestClip) === clipContentSignature(normalized))
      ) {
        writeHistoryState(cleanName, state, pid);
        return { created: false, history: listClipVersions(cleanName, pid) };
      }
    }
  }

  const manualCount = versions.filter((v) => v.kind === "manual").length + 1;
  const label =
    opts?.label?.trim() ||
    (kind === "auto" ? "Auto-backup" : kind === "restore" ? "Pre-restore backup" : `Checkpoint v${manualCount}`);
  const id = `v_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const meta: ClipVersionMeta = {
    id,
    clipName: cleanName,
    branch,
    label,
    kind,
    createdAt: new Date().toISOString(),
    fps: normalized.fps,
    durationFrames: normalized.durationFrames,
    keyframeCount: countClipKeyframes(normalized),
  };

  writeVersionSnapshotFile(cleanName, id, normalized, pid);
  versions = [meta, ...versions];

  // Keep unlimited manual/restore checkpoints; cap rolling auto-backups cleanly at 25.
  let autoSeen = 0;
  const pruned: ClipVersionMeta[] = [];
  for (const v of versions) {
    if (v.kind === "auto") {
      autoSeen++;
      if (autoSeen > 25) {
        const snapPath = path.join(getClipHistoryDir(cleanName, pid), "snapshots", `${v.id}.json`);
        if (fs.existsSync(snapPath)) fs.unlinkSync(snapPath);
        continue;
      }
    }
    pruned.push(v);
  }

  writeHistoryState(cleanName, state, pid);
  writeVersionsIndex(cleanName, pruned, pid);
  return {
    created: true,
    version: { ...meta, clip: normalized },
    history: {
      clipName: cleanName,
      activeBranch: state.activeBranch,
      branches: Object.keys(state.branches).sort((a, b) =>
        a === "main" ? -1 : b === "main" ? 1 : a.localeCompare(b)
      ),
      versions: pruned,
    },
  };
}

/** Loads a full version snapshot entry including its pose/keyframe data for comparison or restore. */
export function getClipVersion(name: string, versionId: string, projectId?: string): ClipVersionEntry | null {
  const pid = resolveProjectId(projectId);
  const cleanName = sanitizeClipName(name);
  const versions = readVersionsIndex(cleanName, pid);
  const meta = versions.find((v) => v.id === versionId);
  if (!meta) return null;
  const clip = readVersionSnapshotFile(cleanName, versionId, pid);
  if (!clip) return null;
  return { ...meta, clip };
}

/** Non-destructively restores a version checkpoint after backing up any unsnapshotted active state. */
export function restoreClipVersion(
  name: string,
  versionId: string,
  projectId?: string
): { clip: RigClip; restoredFrom: ClipVersionMeta; history: ClipHistoryOverview } {
  const pid = resolveProjectId(projectId);
  const cleanName = sanitizeClipName(name);
  const entry = getClipVersion(cleanName, versionId, pid);
  if (!entry) throw new Error(`Version "${versionId}" not found for clip "${cleanName}"`);

  const current = readClip(cleanName, pid);
  if (current) {
    const latest = readVersionsIndex(cleanName, pid)[0];
    const latestClip = latest ? readVersionSnapshotFile(cleanName, latest.id, pid) : null;
    if (!latestClip || clipContentSignature(latestClip) !== clipContentSignature(current)) {
      createClipSnapshot(cleanName, {
        label: `Before restoring "${entry.label}"`,
        kind: "restore",
        clipOverride: current,
        projectId: pid,
      });
    }
  }

  const restored = writeClip({ ...entry.clip, name: cleanName }, pid);
  const state = readHistoryState(cleanName, restored, pid);
  state.branches[state.activeBranch] = {
    clip: restored,
    updatedAt: restored.updatedAt ?? new Date().toISOString(),
  };
  writeHistoryState(cleanName, state, pid);
  return { clip: restored, restoredFrom: entry, history: listClipVersions(cleanName, pid) };
}

/** Removes an explicit version snapshot from disk. */
export function deleteClipVersion(name: string, versionId: string, projectId?: string): ClipHistoryOverview {
  const pid = resolveProjectId(projectId);
  const cleanName = sanitizeClipName(name);
  const versions = readVersionsIndex(cleanName, pid).filter((v) => v.id !== versionId);
  const snapPath = path.join(getClipHistoryDir(cleanName, pid), "snapshots", `${versionId}.json`);
  if (fs.existsSync(snapPath)) fs.unlinkSync(snapPath);
  writeVersionsIndex(cleanName, versions, pid);
  return listClipVersions(cleanName, pid);
}

/** Creates and switches to an isolated take/branch forked from current clip state or a version snapshot. */
export function createClipBranch(
  name: string,
  branchName: string,
  fromVersionId?: string,
  projectId?: string
): { clip: RigClip; history: ClipHistoryOverview } {
  const pid = resolveProjectId(projectId);
  const cleanName = sanitizeClipName(name);
  const cleanBranch = sanitizeBranchName(branchName);
  const current = readClip(cleanName, pid);
  if (!current) throw new Error(`Clip not found: ${name}`);

  const state = readHistoryState(cleanName, current, pid);
  state.branches[state.activeBranch] = {
    clip: normalizeClipShape(current),
    updatedAt: new Date().toISOString(),
  };

  if (state.branches[cleanBranch]) {
    throw new Error(`Take "${cleanBranch}" already exists`);
  }

  let seedClip = normalizeClipShape(current);
  if (fromVersionId) {
    const snap = getClipVersion(cleanName, fromVersionId, pid);
    if (!snap) throw new Error(`Seed version "${fromVersionId}" not found`);
    seedClip = normalizeClipShape({ ...snap.clip, name: cleanName });
  }

  state.activeBranch = cleanBranch;
  state.branches[cleanBranch] = {
    clip: seedClip,
    updatedAt: new Date().toISOString(),
  };
  writeHistoryState(cleanName, state, pid);
  const saved = writeClip(seedClip, pid);
  createClipSnapshot(cleanName, {
    label: `Branched take "${cleanBranch}"`,
    kind: "manual",
    clipOverride: saved,
    projectId: pid,
  });
  return { clip: saved, history: listClipVersions(cleanName, pid) };
}

/** Switches active working file to another take/branch after preserving current branch edits. */
export function switchClipBranch(
  name: string,
  branchName: string,
  projectId?: string
): { clip: RigClip; history: ClipHistoryOverview } {
  const pid = resolveProjectId(projectId);
  const cleanName = sanitizeClipName(name);
  const cleanBranch = sanitizeBranchName(branchName);
  const current = readClip(cleanName, pid);
  if (!current) throw new Error(`Clip not found: ${name}`);

  const state = readHistoryState(cleanName, current, pid);
  const target = state.branches[cleanBranch];
  if (!target) throw new Error(`Take "${cleanBranch}" not found`);

  state.branches[state.activeBranch] = {
    clip: normalizeClipShape(current),
    updatedAt: new Date().toISOString(),
  };
  state.activeBranch = cleanBranch;
  writeHistoryState(cleanName, state, pid);
  const saved = writeClip({ ...target.clip, name: cleanName }, pid);
  return { clip: saved, history: listClipVersions(cleanName, pid) };
}

/** Deletes a non-active, non-main take/branch. */
export function deleteClipBranch(name: string, branchName: string, projectId?: string): ClipHistoryOverview {
  const pid = resolveProjectId(projectId);
  const cleanName = sanitizeClipName(name);
  const cleanBranch = sanitizeBranchName(branchName);
  const state = readHistoryState(cleanName, undefined, pid);
  if (cleanBranch === "main") throw new Error("Cannot delete main branch");
  if (cleanBranch === state.activeBranch) throw new Error("Switch away from take before deleting it");
  delete state.branches[cleanBranch];
  writeHistoryState(cleanName, state, pid);
  return listClipVersions(cleanName, pid);
}

/** Imports a Roblox XML `.rbxmx` KeyframeSequence buffer cleanly into RigClip tracks. */
export function importRbxmxBuffer(name: string, buf: Buffer, projectId?: string, folder?: string): RigClip {
  const cleanName = sanitizeClipName(name);
  const clip = parseRbxmxToClip(buf.toString("utf8"), cleanName);
  clip.name = cleanName;
  if (folder) clip.folder = sanitizeFolderName(folder);
  return writeClip(clip, projectId);
}

/** Imports a compressed RBX Animations `.rbxanim` buffer cleanly into RigClip tracks. */
export function importRbxanimBuffer(name: string, buf: Buffer, projectId?: string, folder?: string): RigClip {
  const jsonText = zlib.inflateSync(buf).toString("utf8");
  const data = JSON.parse(jsonText) as {
    t: number;
    kfs: Array<{ t: number; kf: Record<string, [number[], string?, string?]> }>;
  };
  const fps = 60;
  const durationFrames = Math.max(1, Math.round((data.t || 1) * fps));
  const tracks: Partial<Record<JointName, Keyframe[]>> = {};

  for (const row of data.kfs ?? []) {
    const frame = Math.max(0, Math.round((row.t || 0) * fps));
    for (const [joint, arr] of Object.entries(row.kf ?? {})) {
      const m = arr[0];
      if (!m || m.length < 12) continue;
      const jName = joint as JointName;
      const qJoint = quatFromMotorMatrix(m, 3);
      const { pos, rotDeg } = fromMotor6DTransform(jName, [m[0], m[1], m[2]], qJoint);
      const list = (tracks[jName] ??= []);
      list.push({
        frame,
        pos,
        rotDeg,
        easing: (arr[1] as EasingStyle) || "Linear",
        direction: (arr[2] as EasingDirection) || "Out",
      });
    }
  }

  return writeClip(
    {
      version: 1,
      name: sanitizeClipName(name),
      ...(folder ? { folder: sanitizeFolderName(folder) } : {}),
      rig: "R6",
      fps,
      durationFrames,
      loop: false,
      tracks,
      markers: [],
    },
    projectId
  );
}

export function getTelemetryDigest(clip: RigClip, step = 1) {
  return analyzeClipTelemetry(clip, step);
}
