import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { PROJECTS_DIR } from "../server/clipStore.js";
import {
  extractRotoscopeSession,
  getRotoscopeFramePath,
  getRotoscopeSession,
  listWorkspaceVideoPresets,
  solveRotoscopeSession,
} from "../server/rotoscope.js";

test("Rotoscope discovers workspace reference video presets and manifest sprint clips", () => {
  const presets = listWorkspaceVideoPresets();
  assert.ok(presets.length > 0, "Expected at least one reference video preset");
  const sprintSide = presets.find((p) => p.id === "sprint-perfil-poc");
  assert.ok(sprintSide, "Expected sprint-perfil-poc preset from references/fGBo6nqwoJY");
  assert.ok(fs.existsSync(sprintSide.videoPath), `Video should exist at ${sprintSide.videoPath}`);
});

test("Rotoscope extract + 3D R6 solver produces clean Bezier clip on reference sprint slice", async () => {
  const presets = listWorkspaceVideoPresets();
  const sprintSide = presets.find((p) => p.id === "sprint-perfil-poc");
  assert.ok(sprintSide);

  const session = await extractRotoscopeSession({
    videoPath: sprintSide.videoPath,
    startSec: 147.65,
    durationSec: 0.25,
    fps: 24,
    maxFrames: 6,
  });

  const sessionDir = path.join(PROJECTS_DIR, ".local", "rotoscope", session.id);
  try {
    assert.equal(session.frameCount, 6);
    assert.ok(session.width > 0 && session.height > 0);
    for (const f of session.frames) {
      assert.ok(f.contour.length >= 3, `Expected contour on frame ${f.index}`);
      for (const k of [
        "head",
        "neck",
        "torso",
        "leftShoulder",
        "rightShoulder",
        "leftHand",
        "rightHand",
        "leftHip",
        "rightHip",
        "leftFoot",
        "rightFoot",
      ] as const) {
        assert.ok(Array.isArray(f.landmarks2d[k]) && f.landmarks2d[k].length === 2, `Missing ${k} on f${f.index}`);
      }
      assert.ok(f.confidences && typeof f.confidences.head === "number", `Expected confidences on f${f.index}`);
      const framePath = getRotoscopeFramePath(session.id, f.file);
      assert.ok(framePath && fs.existsSync(framePath));
    }

    const reloaded = getRotoscopeSession(session.id);
    assert.ok(reloaded && reloaded.frameCount === 6);

    const solved = await solveRotoscopeSession(session.id, {
      camera: { yawDeg: 145, pitchDeg: 22, dist: 8.2, fovDeg: 44 },
      autoCamYaw: true,
      step: 2,
      targetClipName: "roto-test-tmp",
      applyToClip: false,
      groundClamp: true,
      stabilizeHead: true,
      simplifyTolDeg: 3.5,
    });

    assert.ok(solved.avgIou > 0.62, `Expected avgIou > 0.62, got ${solved.avgIou}`);
    assert.equal(solved.frames.length, 6);
    assert.equal(solved.selfCollisionFrames, 0, `Expected 0 solver self-collision frames, got ${solved.selfCollisionFrames}`);
    assert.ok(
      !(solved.warnings ?? []).some((w) => w.startsWith("SELF_COLLISION")),
      `Unexpected SELF_COLLISION warning: ${(solved.warnings ?? []).join("; ")}`
    );
    for (const sf of solved.frames) {
      assert.ok(sf.projected2d.leftShoulder && sf.projected2d.rightHip && sf.projected2d.neck);
    }
    assert.ok(solved.clip, "Expected solved RigClip preview");
    const torsoKeys = solved.clip.tracks.Torso ?? [];
    assert.ok(torsoKeys.length >= 2);
    for (const k of torsoKeys) {
      assert.equal(k.easing, "Bezier");
      for (const n of k.rotDeg) {
        assert.ok(Number.isFinite(n), "Expected finite rotDeg values");
      }
    }
  } finally {
    fs.rmSync(sessionDir, { recursive: true, force: true });
  }
});
