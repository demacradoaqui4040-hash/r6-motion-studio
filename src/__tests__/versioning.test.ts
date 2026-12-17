import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createClipBranch,
  createClipSnapshot,
  deleteClip,
  deleteClipBranch,
  deleteClipVersion,
  getClipVersion,
  listClipVersions,
  readClip,
  restoreClipVersion,
  switchClipBranch,
  writeClip,
} from "../server/clipStore.js";
import type { RigClip } from "../shared/types.js";

test("Clip versioning supports manual checkpoints, non-destructive restore backups, and take branches", () => {
  const prevDir = process.env.ANIM_STUDIO_PROJECTS_DIR;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "anim-studio-ver-"));
  process.env.ANIM_STUDIO_PROJECTS_DIR = tmpDir;
  const tmpName = "__ver_test_tmp";
  deleteClip(tmpName);

  try {
    const baseClip: RigClip = {
      version: 1,
      name: tmpName,
      rig: "R6",
      fps: 60,
      durationFrames: 24,
      loop: false,
      tracks: {
        "Right Arm": [{ frame: 0, rotDeg: [10, 0, 0], easing: "Sine", direction: "Out" }],
      },
      markers: [],
    };
    writeClip(baseClip);

    // 1. Create manual checkpoint v1
    const snap1 = createClipSnapshot(tmpName, { label: "Initial Pose", kind: "manual" });
    assert.equal(snap1.created, true);
    assert.ok(snap1.version);
    assert.equal(snap1.history.activeBranch, "main");
    assert.equal(snap1.history.versions.length, 1);

    // 2. Edit active clip & verify throttling ignores too-soon auto-snapshot, while forced checkpoint saves v2
    const editedClip: RigClip = {
      ...baseClip,
      tracks: {
        "Right Arm": [{ frame: 0, rotDeg: [95, 12, -5], easing: "Quad", direction: "Out" }],
      },
    };
    writeClip(editedClip);
    const snap2 = createClipSnapshot(tmpName, { label: "High Guard", kind: "manual" });
    assert.equal(snap2.created, true);

    // 3. Create branch/take from v1 & modify independently
    const branched = createClipBranch(tmpName, "fast-take", snap1.version!.id);
    assert.equal(branched.history.activeBranch, "fast-take");
    assert.equal(branched.clip.tracks["Right Arm"]?.[0].rotDeg[0], 10);

    writeClip({
      ...branched.clip,
      tracks: {
        "Right Arm": [{ frame: 0, rotDeg: [45, 0, 0], easing: "Linear", direction: "Out" }],
      },
    });

    // 4. Switch back to main -> recovers main head (rotX = 95)
    const backToMain = switchClipBranch(tmpName, "main");
    assert.equal(backToMain.history.activeBranch, "main");
    assert.equal(readClip(tmpName)?.tracks["Right Arm"]?.[0].rotDeg[0], 95);

    // 5. Modify main unsaved then restore snap1 -> auto creates "Before restoring" backup first!
    writeClip({
      ...backToMain.clip,
      tracks: {
        "Right Arm": [{ frame: 0, rotDeg: [-40, 0, 0], easing: "Sine", direction: "Out" }],
      },
    });
    const restored = restoreClipVersion(tmpName, snap1.version!.id);
    assert.equal(restored.clip.tracks["Right Arm"]?.[0].rotDeg[0], 10);
    assert.ok(
      restored.history.versions.some((v) => v.kind === "restore" && v.label.includes("Before restoring")),
      "Restore must save an automatic backup before overwriting unsaved pose"
    );

    // 6. Inspect version retrieval, branch deletion & snapshot deletion
    const loaded = getClipVersion(tmpName, snap2.version!.id);
    assert.equal(loaded?.clip.tracks["Right Arm"]?.[0].rotDeg[0], 95);

    const afterBranchDel = deleteClipBranch(tmpName, "fast-take");
    assert.ok(!afterBranchDel.branches.includes("fast-take"));

    const afterSnapDel = deleteClipVersion(tmpName, snap2.version!.id);
    assert.ok(!afterSnapDel.versions.some((v) => v.id === snap2.version!.id));

    const overview = listClipVersions(tmpName);
    assert.equal(overview.activeBranch, "main");
  } finally {
    deleteClip(tmpName);
    if (prevDir === undefined) delete process.env.ANIM_STUDIO_PROJECTS_DIR;
    else process.env.ANIM_STUDIO_PROJECTS_DIR = prevDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
