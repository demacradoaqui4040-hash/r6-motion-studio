import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { WebSocket, WebSocketServer } from "ws";
import { analyzeClipTelemetry, formatTelemetryForAI } from "../shared/telemetry.js";
import type { ClipVersionKind, IkPoseRequest, JointName, RigClip, StudioProject } from "../shared/types.js";
import { importBlendBufferToClip } from "./blendImport.js";
import {
  applyPoseToStoredClip,
  batchUpdateStoredClip,
  deleteStoredClip,
  duplicateStoredClip,
  editClipKeyframes,
  editClipMeta,
  exportStoredClip,
  getOrCreateClip,
  inspectStoredClip,
  listClips,
  mirrorStoredClip,
  pinClipFeet,
  readClip,
  renameStoredClip,
  writeClip,
  type BatchClipRequest,
  type ClipMetaPatch,
  type KeyframeEditOp,
  type PinFeetRequest,
} from "./clipOps.js";
import {
  STUDIO_ROOT,
  createClipBranch,
  createClipSnapshot,
  createProject,
  createProjectFolder,
  deleteClipBranch,
  deleteClipVersion,
  deleteProject,
  deleteProjectFolder,
  ensureProjectsInitialized,
  exportProjectBundle,
  getActiveProjectId,
  getClipVersion,
  getProjectFocus,
  importProjectBundle,
  importRbxanimBuffer,
  importRbxmxBuffer,
  listClipVersions,
  listProjects,
  moveClipToProject,
  readProjectMeta,
  renameProjectFolder,
  restoreClipVersion,
  sanitizeClipName,
  setActiveProjectId,
  setClipFolder,
  setProjectFocus,
  switchClipBranch,
  updateProjectMeta,
} from "./clipStore.js";
import {
  extractRotoscopeSession,
  getRotoscopeFramePath,
  getRotoscopeSession,
  listWorkspaceVideoPresets,
  solveRotoscopeSession,
  type RotoscopeSolveRequest,
} from "./rotoscope.js";
import { captureMultiAngleStrip } from "./snapshot.js";

const PORT = Number(process.env.ANIM_STUDIO_PORT ?? 4177);

interface FocusState {
  clip: string;
  frame: number;
  joint?: JointName;
  play?: boolean;
}

ensureProjectsInitialized();

const clients = new Set<WebSocket>();
let transientPlay: boolean | undefined;

function getValidFocusState(projectId?: string, clipsInput = listClips(projectId)): FocusState {
  const pid = projectId ?? getActiveProjectId();
  const saved = getProjectFocus(pid);
  if (saved && clipsInput.some((c) => c.name === saved.clip)) {
    return { ...saved, ...(transientPlay !== undefined ? { play: transientPlay } : {}) };
  }
  const fallbackClip = clipsInput[0]?.name ?? "";
  const next: FocusState = {
    clip: fallbackClip,
    frame: 0,
    joint: saved?.joint ?? "Right Arm",
  };
  if (fallbackClip) {
    setProjectFocus(pid, next);
  }
  return next;
}

function updateFocusForClip(
  clipName: string,
  opts?: { frame?: number; joint?: JointName; play?: boolean; projectId?: string }
): FocusState {
  const pid = opts?.projectId ?? getActiveProjectId();
  const prev = getProjectFocus(pid);
  const next: FocusState = {
    clip: clipName,
    frame: opts?.frame !== undefined ? opts.frame : prev?.clip === clipName ? prev.frame : 0,
    joint: opts?.joint ?? prev?.joint ?? "Right Arm",
  };
  transientPlay = opts?.play;
  setProjectFocus(pid, next);
  return { ...next, ...(transientPlay !== undefined ? { play: transientPlay } : {}) };
}

function buildProjectStatePayload(projectId?: string) {
  const pid = projectId ?? getActiveProjectId();
  const project = readProjectMeta(pid);
  const projects = listProjects();
  const clips = listClips(pid);
  const focus = getValidFocusState(pid, clips);
  return { project, projects, clips, focus };
}

function broadcast(payload: unknown): void {
  const msg = JSON.stringify(payload);
  for (const ws of clients) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(msg);
    }
  }
}

const MAX_JSON_BODY_BYTES = 64 * 1024 * 1024;

async function readJsonBody<T>(req: http.IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const c of req) {
    const buf = c as Buffer;
    total += buf.length;
    if (total > MAX_JSON_BODY_BYTES) {
      throw new Error("Request body exceeds 64MB limit");
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? (JSON.parse(raw) as T) : ({} as T);
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  });
  res.end(JSON.stringify(body));
}

const distClientDir = path.join(STUDIO_ROOT, "dist", "client");
const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".glb": "model/gltf-binary",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".json": "application/json",
};

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    sendJson(res, 204, {});
    return;
  }

  const parsed = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);
  const pathname = parsed.pathname;

  try {
    if (pathname === "/api/health" && req.method === "GET") {
      const state = buildProjectStatePayload();
      sendJson(res, 200, {
        ok: true,
        clients: clients.size,
        activeProject: state.project?.id ?? getActiveProjectId(),
        projects: state.projects.map((p) => p.id),
        focus: state.focus,
        clips: state.clips.map((c) => c.name),
      });
      return;
    }

    // --- Projects & Folders API ---
    if (pathname === "/api/projects" && req.method === "GET") {
      const state = buildProjectStatePayload();
      sendJson(res, 200, {
        projects: state.projects,
        activeProject: state.project,
        clips: state.clips,
        focus: state.focus,
      });
      return;
    }

    if (pathname === "/api/projects" && req.method === "POST") {
      const body = await readJsonBody<{
        name: string;
        description?: string;
        color?: string;
        folders?: string[];
        switchTo?: boolean;
      }>(req);
      if (!body.name?.trim()) {
        sendJson(res, 400, { error: "Project name is required" });
        return;
      }
      const created = createProject({
        name: body.name,
        description: body.description,
        color: body.color,
        folders: body.folders,
      });
      if (body.switchTo !== false) {
        setActiveProjectId(created.id);
      }
      const state = buildProjectStatePayload(getActiveProjectId());
      broadcast({ type: "project_changed", ...state, source: "ui" });
      sendJson(res, 200, {
        project: created,
        projects: state.projects,
        activeProject: state.project,
        clips: state.clips,
        focus: state.focus,
      });
      return;
    }

    if (pathname === "/api/projects/active" && req.method === "POST") {
      const body = await readJsonBody<{ projectId: string }>(req);
      if (!body.projectId) {
        sendJson(res, 400, { error: "projectId is required" });
        return;
      }
      const activeProject = setActiveProjectId(body.projectId);
      const state = buildProjectStatePayload(activeProject.id);
      broadcast({ type: "project_changed", ...state, source: "ui" });
      sendJson(res, 200, {
        activeProject,
        projects: state.projects,
        clips: state.clips,
        focus: state.focus,
      });
      return;
    }

    const matchProjectFolders = pathname.match(/^\/api\/projects\/([^/]+)\/folders$/);
    if (matchProjectFolders && req.method === "POST") {
      const projectId = decodeURIComponent(matchProjectFolders[1]);
      const body = await readJsonBody<{
        action: "create" | "rename" | "delete";
        name: string;
        newName?: string;
      }>(req);
      let updated;
      if (body.action === "create") {
        updated = createProjectFolder(projectId, body.name);
      } else if (body.action === "rename") {
        updated = renameProjectFolder(projectId, body.name, body.newName ?? "");
      } else if (body.action === "delete") {
        updated = deleteProjectFolder(projectId, body.name);
      } else {
        sendJson(res, 400, { error: "Invalid folder action" });
        return;
      }
      const state = buildProjectStatePayload(getActiveProjectId());
      broadcast({ type: "project_changed", ...state, source: "ui" });
      sendJson(res, 200, {
        project: updated,
        projects: state.projects,
        clips: state.clips,
      });
      return;
    }

    const matchProjectItem = pathname.match(/^\/api\/projects\/([^/]+)$/);
    if (matchProjectItem) {
      const projectId = decodeURIComponent(matchProjectItem[1]);
      if (req.method === "PATCH") {
        const body = await readJsonBody<{
          name?: string;
          description?: string;
          color?: string;
          folders?: string[];
        }>(req);
        const updated = updateProjectMeta(projectId, body);
        const state = buildProjectStatePayload(getActiveProjectId());
        broadcast({ type: "project_changed", ...state, source: "ui" });
        sendJson(res, 200, {
          project: updated,
          projects: state.projects,
          activeProject: state.project,
        });
        return;
      }
      if (req.method === "DELETE") {
        const result = deleteProject(projectId);
        const state = buildProjectStatePayload(result.nextActiveProjectId);
        broadcast({ type: "project_changed", ...state, source: "ui" });
        sendJson(res, 200, {
          deleted: true,
          activeProject: state.project,
          projects: state.projects,
          clips: state.clips,
          focus: state.focus,
        });
        return;
      }
    }

    // --- Clips & Focus API (scoped to active project by default) ---
    if (pathname === "/api/clips" && req.method === "GET") {
      const pid = parsed.searchParams.get("projectId") || getActiveProjectId();
      const state = buildProjectStatePayload(pid);
      sendJson(res, 200, {
        project: state.project,
        projects: state.projects,
        clips: state.clips,
        focus: state.focus,
      });
      return;
    }

    if (pathname === "/api/focus" && req.method === "POST") {
      const body = await readJsonBody<Partial<FocusState> & { silent?: boolean; projectId?: string }>(req);
      const pid = body.projectId || getActiveProjectId();
      const prev = getProjectFocus(pid);
      const next = updateFocusForClip(body.clip ?? prev?.clip ?? "", {
        frame: body.frame ?? prev?.frame ?? 0,
        joint: body.joint ?? prev?.joint ?? "Right Arm",
        play: body.play,
        projectId: pid,
      });
      if (!body.silent) {
        broadcast({ type: "focus", ...next });
      }
      sendJson(res, 200, { ok: true, focus: next });
      return;
    }

    if (pathname === "/api/import/blend" && req.method === "POST") {
      const body = await readJsonBody<{ fileName: string; dataBase64: string; simplify?: boolean; folder?: string }>(req);
      if (!body.dataBase64 || !body.fileName) {
        sendJson(res, 400, { error: "Missing fileName or dataBase64" });
        return;
      }
      const buf = Buffer.from(body.dataBase64, "base64");
      const imported = await importBlendBufferToClip(buf, body.fileName, Boolean(body.simplify));
      const saved = writeClip(body.folder ? { ...imported.clip, folder: body.folder } : imported.clip);
      updateFocusForClip(saved.name, { frame: 0 });
      const clips = listClips();
      broadcast({ type: "clip_list_changed", clips, projects: listProjects(), clip: saved, source: "import" });
      broadcast({ type: "clip_updated", clip: saved, focusFrame: 0, source: "import" });
      sendJson(res, 200, {
        clip: saved,
        maxPosErr: imported.maxPosErr,
        maxRotErr: imported.maxRotErr,
        sourceKeyframes: imported.sourceKeyframes,
      });
      return;
    }

    if (pathname === "/api/import/clip" && req.method === "POST") {
      const body = await readJsonBody<{ fileName: string; dataBase64?: string; text?: string; folder?: string }>(req);
      const fname = (body.fileName || "imported").trim();
      const baseName = sanitizeClipName(
        fname.replace(/\.(moonanim\.json|rbxmx|rbxanim|json)$/i, "")
      );
      let saved: RigClip;
      if (/\.rbxanim$/i.test(fname)) {
        const buf = body.dataBase64 ? Buffer.from(body.dataBase64, "base64") : Buffer.from(body.text ?? "", "utf8");
        saved = importRbxanimBuffer(baseName, buf, undefined, body.folder);
      } else if (/\.rbxmx$/i.test(fname)) {
        const buf = body.text ? Buffer.from(body.text, "utf8") : Buffer.from(body.dataBase64 ?? "", "base64");
        saved = importRbxmxBuffer(baseName, buf, undefined, body.folder);
      } else {
        const rawText = body.text ?? Buffer.from(body.dataBase64 ?? "", "base64").toString("utf8");
        const parsedClip = JSON.parse(rawText) as RigClip;
        saved = writeClip({
          ...parsedClip,
          ...(body.folder && !parsedClip.folder ? { folder: body.folder } : {}),
          name: sanitizeClipName(parsedClip.name || baseName),
        });
      }
      updateFocusForClip(saved.name, { frame: 0 });
      const clips = listClips();
      broadcast({ type: "clip_list_changed", clips, projects: listProjects(), clip: saved, source: "import" });
      broadcast({ type: "clip_updated", clip: saved, focusFrame: 0, source: "import" });
      sendJson(res, 200, { clip: saved });
      return;
    }

    if (pathname === "/api/project/export" && req.method === "GET") {
      const pid = parsed.searchParams.get("projectId") || getActiveProjectId();
      const project = exportProjectBundle(pid);
      sendJson(res, 200, project);
      return;
    }

    if (pathname === "/api/project/import" && req.method === "POST") {
      const incoming = await readJsonBody<StudioProject & { intoActiveProject?: boolean }>(req);
      if (!incoming || incoming.format !== "r6-motion-project" || !Array.isArray(incoming.clips)) {
        sendJson(res, 400, { error: "Invalid .r6proj.json project format" });
        return;
      }
      const imported = importProjectBundle(incoming, { intoActiveProject: Boolean(incoming.intoActiveProject) });
      const state = buildProjectStatePayload(imported.project.id);
      broadcast({ type: "project_changed", ...state, source: "import" });
      sendJson(res, 200, {
        project: imported.project,
        projects: state.projects,
        importedCount: imported.importedCount,
        activeClip: imported.activeClip,
        clips: state.clips,
      });
      return;
    }

    const matchClipMove = pathname.match(/^\/api\/clips\/([^/]+)\/move$/);
    if (matchClipMove && req.method === "POST") {
      const name = decodeURIComponent(matchClipMove[1]);
      const body = await readJsonBody<{
        fromProjectId?: string;
        toProjectId?: string;
        folder?: string | null;
      }>(req);
      const activePid = body.fromProjectId || getActiveProjectId();
      const targetPid = body.toProjectId || activePid;
      const folderArg = body.folder === null ? undefined : body.folder;
      const result =
        targetPid === activePid
          ? { clip: setClipFolder(name, folderArg, activePid), fromProjectId: activePid, toProjectId: activePid }
          : moveClipToProject(name, activePid, targetPid, folderArg);
      const state = buildProjectStatePayload(getActiveProjectId());
      broadcast({ type: "project_changed", ...state, source: "ui" });
      sendJson(res, 200, {
        clip: result.clip,
        movedToProjectId: result.toProjectId,
        activeProject: state.project,
        projects: state.projects,
        clips: state.clips,
        focus: state.focus,
      });
      return;
    }

    const matchClip = pathname.match(/^\/api\/clips\/([^/]+)$/);
    if (matchClip) {
      const name = decodeURIComponent(matchClip[1]);
      if (req.method === "GET") {
        const pid = parsed.searchParams.get("projectId") || undefined;
        const clip = readClip(name, pid);
        if (!clip) {
          sendJson(res, 404, { error: `Clip "${name}" not found` });
          return;
        }
        const includeTelemetry = parsed.searchParams.get("telemetry") === "1";
        if (includeTelemetry) {
          const telemetry = analyzeClipTelemetry(clip, 1);
          sendJson(res, 200, { clip, telemetry, text: formatTelemetryForAI(telemetry, 16) });
        } else {
          sendJson(res, 200, { clip });
        }
        return;
      }
      if (req.method === "PUT") {
        const incoming = await readJsonBody<
          RigClip & { focusFrame?: number; focusJoint?: JointName; source?: string; skipFocusBroadcast?: boolean }
        >(req);
        const saved = writeClip({ ...incoming, name });
        updateFocusForClip(saved.name, {
          frame: typeof incoming.focusFrame === "number" ? incoming.focusFrame : undefined,
          joint: incoming.focusJoint,
        });

        let autoVersionCreated = false;
        try {
          const autoSnap = createClipSnapshot(saved.name, {
            kind: "auto",
            clipOverride: saved,
            minIntervalMs: 45_000,
          });
          autoVersionCreated = autoSnap.created;
        } catch {
          // Never fail interactive save if auto-snapshot fails
        }

        broadcast({
          type: "clip_updated",
          clip: saved,
          focusFrame: incoming.skipFocusBroadcast ? undefined : incoming.focusFrame,
          source: incoming.source ?? "api",
        });
        const telemetry = analyzeClipTelemetry(saved, 1);
        sendJson(res, 200, {
          clip: saved,
          warnings: telemetry.warnings,
          text: formatTelemetryForAI(telemetry, 12),
          autoVersionCreated,
        });
        return;
      }
      if (req.method === "DELETE") {
        const result = deleteStoredClip(name);
        const pid = getActiveProjectId();
        const clips = listClips(pid);
        const focus = getValidFocusState(pid, clips);
        const projects = listProjects();
        broadcast({ type: "clip_list_changed", clips, projects, focus, deleted: result.name, source: "ui" });
        sendJson(res, 200, { ...result, clips, projects, focus });
        return;
      }
    }

    const matchVersionRestore = pathname.match(/^\/api\/clips\/([^/]+)\/versions\/([^/]+)\/restore$/);
    if (matchVersionRestore && req.method === "POST") {
      const name = decodeURIComponent(matchVersionRestore[1]);
      const versionId = decodeURIComponent(matchVersionRestore[2]);
      const result = restoreClipVersion(name, versionId);
      updateFocusForClip(result.clip.name);
      broadcast({ type: "clip_updated", clip: result.clip, source: "version_restore" });
      sendJson(res, 200, result);
      return;
    }

    const matchVersionItem = pathname.match(/^\/api\/clips\/([^/]+)\/versions\/([^/]+)$/);
    if (matchVersionItem) {
      const name = decodeURIComponent(matchVersionItem[1]);
      const versionId = decodeURIComponent(matchVersionItem[2]);
      if (req.method === "GET") {
        const version = getClipVersion(name, versionId);
        if (!version) {
          sendJson(res, 404, { error: `Version "${versionId}" not found` });
          return;
        }
        sendJson(res, 200, { version });
        return;
      }
      if (req.method === "DELETE") {
        const history = deleteClipVersion(name, versionId);
        sendJson(res, 200, { history });
        return;
      }
    }

    const matchVersions = pathname.match(/^\/api\/clips\/([^/]+)\/versions$/);
    if (matchVersions) {
      const name = decodeURIComponent(matchVersions[1]);
      if (req.method === "GET") {
        sendJson(res, 200, listClipVersions(name));
        return;
      }
      if (req.method === "POST") {
        const body = await readJsonBody<{ label?: string; kind?: ClipVersionKind }>(req);
        const result = createClipSnapshot(name, { label: body.label, kind: body.kind ?? "manual" });
        sendJson(res, 200, result);
        return;
      }
    }

    const matchBranches = pathname.match(/^\/api\/clips\/([^/]+)\/branches$/);
    if (matchBranches && req.method === "POST") {
      const name = decodeURIComponent(matchBranches[1]);
      const body = await readJsonBody<{ action: "create" | "switch" | "delete"; branch: string; fromVersionId?: string }>(req);
      if (body.action === "create") {
        const result = createClipBranch(name, body.branch, body.fromVersionId);
        updateFocusForClip(result.clip.name);
        broadcast({ type: "clip_updated", clip: result.clip, source: "branch_switch" });
        sendJson(res, 200, result);
        return;
      }
      if (body.action === "switch") {
        const result = switchClipBranch(name, body.branch);
        updateFocusForClip(result.clip.name);
        broadcast({ type: "clip_updated", clip: result.clip, source: "branch_switch" });
        sendJson(res, 200, result);
        return;
      }
      if (body.action === "delete") {
        const history = deleteClipBranch(name, body.branch);
        sendJson(res, 200, { history });
        return;
      }
    }

    const matchSub = pathname.match(
      /^\/api\/clips\/([^/]+)\/(pose|batch|mirror|telemetry|export|snapshot|new|duplicate|rename|meta|keyframes|pin-feet)$/
    );
    if (matchSub) {
      const name = decodeURIComponent(matchSub[1]);
      const op = matchSub[2];

      if (op === "duplicate" && req.method === "POST") {
        const body = await readJsonBody<{ saveAs: string }>(req);
        const result = duplicateStoredClip(name, body.saveAs);
        updateFocusForClip(result.clip.name);
        broadcast({ type: "clip_list_changed", clips: listClips(), projects: listProjects(), clip: result.clip, source: "ui" });
        broadcast({ type: "clip_updated", clip: result.clip, source: "ui" });
        sendJson(res, 200, result);
        return;
      }

      if (op === "rename" && req.method === "POST") {
        const body = await readJsonBody<{ newName: string }>(req);
        const result = renameStoredClip(name, body.newName);
        updateFocusForClip(result.clip.name);
        const clips = listClips();
        const projects = listProjects();
        broadcast({ type: "clip_list_changed", clips, projects, clip: result.clip, source: "ui" });
        sendJson(res, 200, { ...result, clips, projects });
        return;
      }

      if (op === "meta" && req.method === "POST") {
        const body = await readJsonBody<ClipMetaPatch>(req);
        const result = editClipMeta(name, body);
        updateFocusForClip(result.clip.name);
        broadcast({ type: "clip_updated", clip: result.clip, source: "mcp" });
        sendJson(res, 200, result);
        return;
      }

      if (op === "keyframes" && req.method === "POST") {
        const body = await readJsonBody<KeyframeEditOp>(req);
        const result = editClipKeyframes(name, body);
        updateFocusForClip(result.clip.name);
        broadcast({ type: "clip_updated", clip: result.clip, source: "mcp" });
        sendJson(res, 200, result);
        return;
      }

      if (op === "pin-feet" && req.method === "POST") {
        const body = await readJsonBody<PinFeetRequest>(req);
        const result = pinClipFeet(name, body);
        updateFocusForClip(result.clip.name);
        broadcast({ type: "clip_updated", clip: result.clip, source: "mcp" });
        sendJson(res, 200, result);
        return;
      }

      if (op === "new" && req.method === "POST") {
        const body = await readJsonBody<{ fps?: number; durationFrames?: number; loop?: boolean; folder?: string }>(req);
        const clip = getOrCreateClip(name, body);
        updateFocusForClip(clip.name, { frame: 0 });
        broadcast({ type: "clip_list_changed", clips: listClips(), projects: listProjects(), clip, source: "ui" });
        broadcast({ type: "clip_updated", clip, focusFrame: 0, source: "ui" });
        sendJson(res, 200, { clip });
        return;
      }

      if (op === "pose" && req.method === "POST") {
        const body = await readJsonBody<IkPoseRequest & { focusInStudio?: boolean }>(req);
        const result = applyPoseToStoredClip(name, body);
        updateFocusForClip(result.clip.name, { frame: body.frame });
        broadcast({
          type: "clip_updated",
          clip: result.clip,
          focusFrame: body.focusInStudio === false ? undefined : body.frame,
          source: "mcp",
        });
        sendJson(res, 200, result);
        return;
      }

      if (op === "batch" && req.method === "POST") {
        const body = await readJsonBody<BatchClipRequest & { focusFrame?: number }>(req);
        const result = batchUpdateStoredClip(name, body);
        updateFocusForClip(result.clip.name, { frame: body.focusFrame });
        broadcast({
          type: "clip_updated",
          clip: result.clip,
          focusFrame: body.focusFrame,
          source: "mcp",
        });
        sendJson(res, 200, result);
        return;
      }

      if (op === "mirror" && req.method === "POST") {
        const body = await readJsonBody<{ saveAs?: string }>(req);
        const result = mirrorStoredClip(name, body.saveAs);
        broadcast({ type: "clip_updated", clip: result.clip, source: "mcp" });
        sendJson(res, 200, result);
        return;
      }

      if (op === "telemetry" && req.method === "GET") {
        const step = Number(parsed.searchParams.get("step") ?? 1);
        const result = inspectStoredClip(name, step);
        sendJson(res, 200, result);
        return;
      }

      if (op === "export" && req.method === "POST") {
        const body = await readJsonBody<{ format: "luau" | "rbxanim" | "rbxmx"; outPath?: string }>(req);
        const result = exportStoredClip(name, body.format ?? "luau", body.outPath);
        sendJson(res, 200, result);
        return;
      }

      if (op === "snapshot" && req.method === "POST") {
        const body = await readJsonBody<{ frames?: number[]; outPath?: string; studioUrl?: string }>(req);
        const frames = body.frames && body.frames.length > 0 ? body.frames : [0, 10, 20];
        const result = await captureMultiAngleStrip({
          clipName: name,
          frames,
          outPath: body.outPath,
          studioUrl: body.studioUrl,
        });
        sendJson(res, 200, result);
        return;
      }
    }

    // --- Video Rotoscope & R6 Auto-Tracker API ---
    if (pathname === "/api/rotoscope/presets" && req.method === "GET") {
      sendJson(res, 200, { presets: listWorkspaceVideoPresets() });
      return;
    }

    if (pathname === "/api/rotoscope/extract" && req.method === "POST") {
      const body = await readJsonBody<{
        videoPath?: string;
        fileName?: string;
        dataBase64?: string;
        startSec?: number;
        durationSec?: number;
        fps?: number;
        maxFrames?: number;
        roi?: [number, number, number, number];
      }>(req);
      const session = await extractRotoscopeSession(body);
      sendJson(res, 200, { session });
      return;
    }

    const matchRotoFrame = pathname.match(/^\/api\/rotoscope\/sessions\/([^/]+)\/frames\/([^/]+)$/);
    if (matchRotoFrame && req.method === "GET") {
      const sid = decodeURIComponent(matchRotoFrame[1]);
      const fname = decodeURIComponent(matchRotoFrame[2]);
      const absPath = getRotoscopeFramePath(sid, fname);
      if (!absPath) {
        sendJson(res, 404, { error: "Rotoscope frame not found" });
        return;
      }
      const ext = path.extname(absPath).toLowerCase();
      res.writeHead(200, { "Content-Type": ext === ".png" ? "image/png" : "image/jpeg" });
      fs.createReadStream(absPath).pipe(res);
      return;
    }

    const matchRotoSolve = pathname.match(/^\/api\/rotoscope\/sessions\/([^/]+)\/solve$/);
    if (matchRotoSolve && req.method === "POST") {
      const sid = decodeURIComponent(matchRotoSolve[1]);
      const body = await readJsonBody<RotoscopeSolveRequest>(req);
      const result = await solveRotoscopeSession(sid, body);
      if (result.clip && body.applyToClip !== false) {
        const focusFrame = body.solveFrames && body.solveFrames.length === 1 ? body.solveFrames[0] : 0;
        updateFocusForClip(result.clip.name, { frame: focusFrame, projectId: body.projectId });
        broadcast({
          type: "clip_list_changed",
          clips: listClips(body.projectId),
          projects: listProjects(),
          clip: result.clip,
          source: "rotoscope",
        });
        broadcast({
          type: "clip_updated",
          clip: result.clip,
          focusFrame,
          source: "rotoscope",
        });
      }
      sendJson(res, 200, result);
      return;
    }

    const matchRotoSession = pathname.match(/^\/api\/rotoscope\/sessions\/([^/]+)$/);
    if (matchRotoSession && req.method === "GET") {
      const sid = decodeURIComponent(matchRotoSession[1]);
      const session = getRotoscopeSession(sid);
      if (!session) {
        sendJson(res, 404, { error: "Rotoscope session not found" });
        return;
      }
      sendJson(res, 200, { session });
      return;
    }

    // Optional built client fallback when running headless without Vite
    if (fs.existsSync(distClientDir) && !pathname.startsWith("/api")) {
      const rel = pathname === "/" ? "index.html" : pathname.slice(1);
      const target = path.join(distClientDir, rel);
      if (fs.existsSync(target) && fs.statSync(target).isFile()) {
        const ext = path.extname(target);
        res.writeHead(200, { "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream" });
        fs.createReadStream(target).pipe(res);
        return;
      }
    }

    sendJson(res, 404, { error: "Not found" });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    sendJson(res, 500, { error: message });
  }
});

const wss = new WebSocketServer({ server, path: "/ws" });
wss.on("connection", (ws) => {
  clients.add(ws);
  const state = buildProjectStatePayload();
  ws.send(
    JSON.stringify({
      type: "hello",
      activeProject: state.project,
      projects: state.projects,
      focus: state.focus,
      clips: state.clips.map((c) => c.name),
    })
  );
  ws.on("close", () => {
    clients.delete(ws);
  });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[anim-studio] daemon + WS live sync listening on http://127.0.0.1:${PORT}`);
});
