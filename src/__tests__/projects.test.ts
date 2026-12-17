import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createProject,
  createProjectFolder,
  deleteProject,
  deleteProjectFolder,
  ensureProjectsInitialized,
  exportProjectBundle,
  getActiveProjectId,
  importProjectBundle,
  listClips,
  listProjects,
  moveClipToProject,
  readClip,
  renameProjectFolder,
  setClipFolder,
  writeClip,
} from "../server/clipStore.js";

test("ensureProjectsInitialized guarantees valid folder-based workspace projects", () => {
  const prevDir = process.env.ANIM_STUDIO_PROJECTS_DIR;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "anim-studio-proj-init-"));
  process.env.ANIM_STUDIO_PROJECTS_DIR = tmpDir;
  try {
    ensureProjectsInitialized();
    const projects = listProjects();
    assert.ok(projects.length >= 1, "Expected at least one workspace project");
    for (const proj of projects) {
      assert.ok(proj.id.length > 0);
      assert.ok(proj.name.length > 0);
      assert.ok(Array.isArray(proj.folders));
      assert.ok(proj.clipCount >= 0);
    }
    const activeId = getActiveProjectId();
    assert.ok(projects.some((p) => p.id === activeId), "Active project must exist in workspace");
  } finally {
    if (prevDir === undefined) delete process.env.ANIM_STUDIO_PROJECTS_DIR;
    else process.env.ANIM_STUDIO_PROJECTS_DIR = prevDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("project CRUD, folder lifecycle, moveClipToProject, and export/import bundle work cleanly", () => {
  const prevDir = process.env.ANIM_STUDIO_PROJECTS_DIR;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "anim-studio-proj-crud-"));
  process.env.ANIM_STUDIO_PROJECTS_DIR = tmpDir;
  const projA = createProject({ name: `__tmp_proj_a_${Date.now()}`, color: "#38D9FF" });
  const projB = createProject({ name: `__tmp_proj_b_${Date.now()}`, color: "#52C168" });
  let importedId: string | null = null;

  try {
    createProjectFolder(projA.id, "Combos");
    writeClip(
      {
        version: 1,
        name: "combo-slash",
        folder: "Combos",
        rig: "R6",
        fps: 60,
        durationFrames: 20,
        loop: false,
        tracks: {
          "Right Arm": [{ frame: 0, rotDeg: [-45, 0, 0], easing: "Sine", direction: "Out" }],
        },
        markers: [],
      },
      projA.id
    );

    renameProjectFolder(projA.id, "Combos", "Ataques");
    assert.equal(readClip("combo-slash", projA.id)?.folder, "Ataques");

    deleteProjectFolder(projA.id, "Ataques");
    assert.equal(readClip("combo-slash", projA.id)?.folder, undefined);

    setClipFolder("combo-slash", "Guardia", projA.id);
    assert.equal(readClip("combo-slash", projA.id)?.folder, "Guardia");

    // Export projA bundle: must carry real project name and ONLY projA clips (never hardcoded)
    const bundle = exportProjectBundle(projA.id);
    assert.equal(bundle.name, projA.name);
    assert.equal(bundle.clips.length, 1);
    assert.equal(bundle.clips[0].name, "combo-slash");

    // Move clip from projA -> projB cleanly
    const moved = moveClipToProject("combo-slash", projA.id, projB.id, "Especiales");
    assert.equal(readClip("combo-slash", projA.id), null);
    assert.equal(moved.clip.folder, "Especiales");
    assert.equal(listClips(projB.id).length, 1);

    // Import bundle creates a separate clean project
    const imported = importProjectBundle(
      {
        ...bundle,
        name: `${projA.name}-import`,
      },
      { switchTo: false }
    );
    importedId = imported.project.id;
    assert.equal(imported.importedCount, 1);
    assert.equal(readClip("combo-slash", imported.project.id)?.folder, "Guardia");
  } finally {
    try {
      deleteProject(projA.id);
    } catch {
      // Ignore
    }
    try {
      deleteProject(projB.id);
    } catch {
      // Ignore
    }
    if (importedId) {
      try {
        deleteProject(importedId);
      } catch {
        // Ignore
      }
    }
    if (prevDir === undefined) delete process.env.ANIM_STUDIO_PROJECTS_DIR;
    else process.env.ANIM_STUDIO_PROJECTS_DIR = prevDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
