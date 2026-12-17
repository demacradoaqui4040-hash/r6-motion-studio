import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { batchUpdateStoredClip, editClipKeyframes, pinClipFeet } from "../server/clipOps.js";
import { readClip, writeClip } from "../server/clipStore.js";
import { evaluateCubicBezierAtX } from "../shared/easing.js";
import { upsertClipPose } from "../shared/exporters.js";
import {
  deleteTrackKeyframes,
  getKeyframeEffectiveAxisMode,
  getTrackBezierHandleVisibility,
  moveTrackKeyframes,
  mutateJointKeyframe,
  pasteTrackKeyframes,
  pruneLostBezierSegmentTangents,
  resizeClipDuration,
  retimeTrackKeyframes,
  setClipLoop,
  setTrackKeyframeTangentHandle,
  setTrackKeyframeTangentMode,
  updateTrackCurveKeyValue,
} from "../shared/keyframeOps.js";
import {
  applyAutoShouldersToClip,
  applyHeadLookAtToClip,
  applyOverlapStagger,
  completeMirrorCycleLR,
  delayArmsBehindShoulders,
  evaluateClipPose,
  evaluateFK,
  mirrorClipLR,
  mirrorPoseLR,
  polishAnimeClip,
  resolveKeyframeTangentHandles,
  resolveSegmentBezierControls,
  sampleTrackAtFrame,
  scaleClipDuration,
  sculptClipTrajectory,
  simplifyTrackToBezier,
  stabilizeHeadAcrossClip,
} from "../shared/kinematics.js";
import type { Keyframe, RigClip } from "../shared/types.js";

function makeClip(tracks: RigClip["tracks"], durationFrames = 24, loop = false): RigClip {
  return {
    version: 1,
    name: "p0a-test-clip",
    rig: "R6",
    fps: 60,
    durationFrames,
    loop,
    tracks,
    markers: [],
  };
}

test("P0-A Problem A (1-4): Per-axis tangent isolation, untouched automatic siblings, preserved manual siblings & oppositeDv = slope * oppDt", () => {
  const clip = makeClip(
    {
      "Right Arm": [
        {
          frame: 0,
          pos: [0, 0, 0],
          rotDeg: [0, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "auto_clamped" },
          posTangents: { mode: "auto_clamped" },
        },
        {
          frame: 10,
          pos: [0.2, 0.4, 0.6],
          rotDeg: [40, 20, 40],
          easing: "Bezier",
          direction: "InOut",
          // Z rot and X pos already carry manually authored handles that must stay untouched
          rotTangents: {
            mode: "auto_clamped",
            axisModes: [null, null, "free"],
            in: [null, null, { dt: -3, dv: -12 }],
            out: [null, null, { dt: 4, dv: 18 }],
          },
          posTangents: {
            mode: "auto_clamped",
            axisModes: ["free", null, null],
            in: [{ dt: -2, dv: -0.04 }, null, null],
            out: [{ dt: 3, dv: 0.09 }, null, null],
          },
        },
        {
          frame: 20,
          pos: [0.4, 0.8, 1.2],
          rotDeg: [80, 40, 80],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "auto_clamped" },
          posTangents: { mode: "auto_clamped" },
        },
      ],
    },
    20
  );

  // 1) Edit Rot.X handle -> Rot.Y remains automatic and Rot.Z manual handle stays bit-for-bit intact
  const afterRotX = setTrackKeyframeTangentHandle(clip, "Right Arm", 10, "rot", 0, "out", { dt: 4, dv: 60 });
  const k10Rot = afterRotX.tracks["Right Arm"]![1];
  assert.equal(getKeyframeEffectiveAxisMode(k10Rot, "rot", 0), "aligned");
  assert.equal(getKeyframeEffectiveAxisMode(k10Rot, "rot", 1), "auto_clamped");
  assert.equal(getKeyframeEffectiveAxisMode(k10Rot, "rot", 2), "free");
  assert.equal(k10Rot.rotTangents?.in?.[1] ?? null, null);
  assert.equal(k10Rot.rotTangents?.out?.[1] ?? null, null);
  assert.deepEqual(k10Rot.rotTangents?.in?.[2], { dt: -3, dv: -12 });
  assert.deepEqual(k10Rot.rotTangents?.out?.[2], { dt: 4, dv: 18 });
  assert.deepEqual(k10Rot.posTangents, clip.tracks["Right Arm"]![1].posTangents);

  // Verify oppositeDt preserved (not collapsed by Math.hypot(dt, dv)) and oppositeDv = slope * oppDt
  const rotIn0 = k10Rot.rotTangents!.in![0]!;
  const rotOut0 = k10Rot.rotTangents!.out![0]!;
  assert.ok(Math.abs(rotIn0.dt - (-10 / 3)) < 0.05, `Expected oppDt ~ -3.33, got ${rotIn0.dt}`);
  assert.ok(Math.abs(rotIn0.dv / rotIn0.dt - rotOut0.dv / rotOut0.dt) < 0.05);

  // 2) Edit Pos.Y handle -> Pos.X manual handle untouched and Pos.Z stays auto_clamped
  const afterPosY = setTrackKeyframeTangentHandle(afterRotX, "Right Arm", 10, "pos", 1, "in", { dt: -3, dv: -0.06 });
  const k10Pos = afterPosY.tracks["Right Arm"]![1];
  assert.equal(getKeyframeEffectiveAxisMode(k10Pos, "pos", 0), "free");
  assert.equal(getKeyframeEffectiveAxisMode(k10Pos, "pos", 1), "aligned");
  assert.equal(getKeyframeEffectiveAxisMode(k10Pos, "pos", 2), "auto_clamped");
  assert.deepEqual(k10Pos.posTangents?.in?.[0], { dt: -2, dv: -0.04 });
  assert.deepEqual(k10Pos.posTangents?.out?.[0], { dt: 3, dv: 0.09 });
  assert.equal(k10Pos.posTangents?.in?.[2] ?? null, null);

  // 3 & 4) Sibling automatic axis Rot.Y continues recalculating cleanly when f20 changes
  const movedF20 = moveTrackKeyframes(afterPosY.tracks, [{ joint: "Right Arm", frame: 20 }], -7, 20, false);
  const editedSibling = mutateJointKeyframe({ ...afterPosY, tracks: movedF20.tracks }, "Right Arm", 13, {
    rotDeg: [80, 22, 80],
  });
  for (let s = 40; s <= 52; s++) {
    const rotY = evaluateClipPose(editedSibling, s / 4)["Right Arm"].rotDeg[1];
    assert.ok(rotY >= 19.999 && rotY <= 22.001, `Automatic Rot.Y overshot at f${s / 4}: ${rotY}`);
  }
});

test("P0-A Problem B (5-8): Segment ownership — incoming Linear & Constant remain intact, Bezier affects only owned segment", () => {
  const clip = makeClip(
    {
      "Right Arm": [
        { frame: 0, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 10, rotDeg: [90, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 20, rotDeg: [10, 0, 0], easing: "Bezier", direction: "InOut" },
        { frame: 30, rotDeg: [50, 0, 0], easing: "Linear", direction: "Out" },
      ],
    },
    30
  );

  // 5-6) Edit incoming handle AND mode on key f10 whose previous segment [f0..f10] is Linear -> remains Linear
  const modIn = setTrackKeyframeTangentHandle(clip, "Right Arm", 10, "rot", 0, "in", { dt: -3, dv: 50 });
  const modOutAndMode = setTrackKeyframeTangentMode(modIn, "Right Arm", 10, "rot", "free", [0]);
  const modOutHandle = setTrackKeyframeTangentHandle(modOutAndMode, "Right Arm", 10, "rot", 0, "out", {
    dt: 4,
    dv: -60,
  });

  assert.equal(modOutHandle.tracks["Right Arm"]![1].easing, "Linear");
  assert.ok(Math.abs(evaluateClipPose(modOutHandle, 5)["Right Arm"].rotDeg[0] - 45) < 1e-6);
  // 8) Outgoing [f10..f20] Bezier responds to f10.out, while [f20..f30] remains strict Linear (30 deg @ f25)
  assert.ok(evaluateClipPose(modOutHandle, 14)["Right Arm"].rotDeg[0] < 45);
  assert.ok(Math.abs(evaluateClipPose(modOutHandle, 25)["Right Arm"].rotDeg[0] - 30) < 1e-6);

  // 7) Constant segment stays strictly Constant even when key ending the Constant hold owns an outgoing Bezier span
  const constClip = makeClip(
    {
      "Right Arm": [
        { frame: 0, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 10, rotDeg: [90, 0, 0], easing: "Constant", direction: "Out" },
        { frame: 20, rotDeg: [0, 0, 0], easing: "Bezier", direction: "InOut" },
      ],
    },
    20
  );
  const editedConst = setTrackKeyframeTangentHandle(constClip, "Right Arm", 10, "rot", 0, "out", { dt: 4, dv: -35 });
  assert.equal(editedConst.tracks["Right Arm"]![1].easing, "Constant");
  assert.equal(evaluateClipPose(editedConst, 5)["Right Arm"].rotDeg[0], 0);
  assert.equal(evaluateClipPose(editedConst, 9.75)["Right Arm"].rotDeg[0], 0);
  assert.equal(evaluateClipPose(editedConst, 10)["Right Arm"].rotDeg[0], 90);
});

test("P0-A Problem C (9-12): Graph Editor handle visibility, evaluator parity, temporal non-crossing (dv preserved) & artistic curves intact", () => {
  // 9) Non-Bezier visibility checks across standard and duplicate-seam loop tracks
  const mixed: Keyframe[] = [
    { frame: 0, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
    { frame: 10, rotDeg: [40, 0, 0], easing: "Constant", direction: "Out" },
    { frame: 20, rotDeg: [90, 0, 0], easing: "Bezier", direction: "Out" },
    { frame: 30, rotDeg: [20, 0, 0], easing: "Sine", direction: "InOut" },
  ];
  assert.deepEqual(getTrackBezierHandleVisibility(mixed, 0, false, 30), {
    showIn: false,
    showOut: false,
    prevIdx: -1,
    nextIdx: 1,
  });
  assert.deepEqual(getTrackBezierHandleVisibility(mixed, 1, false, 30), {
    showIn: false,
    showOut: true,
    prevIdx: 0,
    nextIdx: 2,
  });
  assert.deepEqual(getTrackBezierHandleVisibility(mixed, 2, false, 30), {
    showIn: true,
    showOut: false,
    prevIdx: 1,
    nextIdx: 3,
  });
  assert.deepEqual(getTrackBezierHandleVisibility(mixed, 3, false, 30), {
    showIn: false,
    showOut: false,
    prevIdx: 2,
    nextIdx: -1,
  });

  // Duplicate loop seam f0 / f30: f0 does not show spurious inHandle; f30 does not show spurious outHandle
  const loopDup: Keyframe[] = [
    { frame: 0, rotDeg: [0, 0, 0], easing: "Bezier", direction: "InOut" },
    { frame: 15, rotDeg: [60, 0, 0], easing: "Bezier", direction: "InOut" },
    { frame: 30, rotDeg: [0, 0, 0], easing: "Bezier", direction: "InOut" },
  ];
  assert.equal(getTrackBezierHandleVisibility(loopDup, 0, true, 30).showIn, false);
  assert.equal(getTrackBezierHandleVisibility(loopDup, 0, true, 30).showOut, true);
  assert.equal(getTrackBezierHandleVisibility(loopDup, 2, true, 30).showIn, true);
  assert.equal(getTrackBezierHandleVisibility(loopDup, 2, true, 30).showOut, false);

  // 11) Temporal overlap: outDt + |inDt| > span scales ONLY dt and leaves dv unmodified
  const overlapTrack: Keyframe[] = [
    {
      frame: 0,
      rotDeg: [0, 0, 0],
      easing: "Bezier",
      direction: "Out",
      rotTangents: { mode: "free", out: [{ dt: 8, dv: 55 }, { dt: 2, dv: 0 }, { dt: 2, dv: 0 }] },
    },
    {
      frame: 10,
      rotDeg: [90, 0, 0],
      easing: "Bezier",
      direction: "Out",
      rotTangents: { mode: "free", in: [{ dt: -8, dv: -35 }, { dt: -2, dv: 0 }, { dt: -2, dv: 0 }] },
    },
  ];
  const rawA = resolveKeyframeTangentHandles(overlapTrack, 0, "rot", 0, false, 10).outHandle;
  const rawB = resolveKeyframeTangentHandles(overlapTrack, 1, "rot", 0, false, 10).inHandle;
  assert.ok(rawA.dt + Math.abs(rawB.dt) > 10, "Precondition: handles overlap past span");
  const resolved = resolveSegmentBezierControls(overlapTrack, 0, 1, "rot", 0, false, 10);
  const expectedScale = 10 / (rawA.dt + Math.abs(rawB.dt));
  assert.ok(resolved.outHandle.dt + Math.abs(resolved.inHandle.dt) <= 10 + 1e-6, "x1 <= x2 must hold");
  assert.ok(Math.abs(resolved.outHandle.dt - rawA.dt * expectedScale) < 1e-6);
  assert.ok(Math.abs(resolved.inHandle.dt - rawB.dt * expectedScale) < 1e-6);
  assert.equal(resolved.outHandle.dv, rawA.dv, "Temporal correction must NOT alter outHandle.dv");
  assert.equal(resolved.inHandle.dv, rawB.dv, "Temporal correction must NOT alter inHandle.dv");

  // 10) Graph Editor controls match sampleTrackAtFrame exactly (< 1e-6)
  for (let s = 0; s <= 40; s++) {
    const f = s / 4;
    const evalVal = sampleTrackAtFrame(overlapTrack, f, 10, false).rotDeg[0];
    const graphVal = evaluateCubicBezierAtX(
      0,
      overlapTrack[0].rotDeg[0],
      0 + resolved.outHandle.dt,
      overlapTrack[0].rotDeg[0] + resolved.outHandle.dv,
      10 + resolved.inHandle.dt,
      overlapTrack[1].rotDeg[0] + resolved.inHandle.dv,
      10,
      overlapTrack[1].rotDeg[0],
      f
    );
    assert.ok(Math.abs(evalVal - graphVal) < 1e-6, `Mismatch at f${f}: ${evalVal} vs ${graphVal}`);
  }

  // 12) Valid non-crossing artistic handles remain completely unchanged (including steep overshoot)
  const artistic: Keyframe[] = [
    {
      frame: 0,
      rotDeg: [0, 0, 0],
      easing: "Bezier",
      direction: "Out",
      rotTangents: { mode: "free", out: [{ dt: 3.5, dv: 130 }, { dt: 2, dv: 0 }, { dt: 2, dv: 0 }] },
    },
    {
      frame: 12,
      rotDeg: [90, 0, 0],
      easing: "Bezier",
      direction: "Out",
      rotTangents: { mode: "free", in: [{ dt: -4.5, dv: 40 }, { dt: -2, dv: 0 }, { dt: -2, dv: 0 }] },
    },
  ];
  const resArt = resolveSegmentBezierControls(artistic, 0, 1, "rot", 0, false, 12);
  assert.equal(resArt.outHandle.dt, 3.5);
  assert.equal(resArt.outHandle.dv, 130);
  assert.equal(resArt.inHandle.dt, -4.5);
  assert.equal(resArt.inHandle.dv, 40);
});

test("P0-A Problem D (13-16): Safe curve-key dragging isolates local target channel, respects loops & pathMode, and preserves tangents", () => {
  // 13, 15, 16) Clip with pathMode="curved" (where evaluateClipPose diverges from stored local keys) + multi-axis tangents
  const clip = makeClip(
    {
      Torso: [
        { frame: 0, rotDeg: [0, 40, 0], easing: "Linear", direction: "Out" },
        { frame: 20, rotDeg: [0, -40, 0], easing: "Linear", direction: "Out" },
      ],
      "Right Arm": [
        {
          frame: 0,
          pos: [0.15, -0.25, 0.35],
          rotDeg: [10, 25, -30],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: {
            mode: "aligned",
            axisModes: [null, "free", null],
            in: [{ dt: -2, dv: -5 }, { dt: -3, dv: 10 }, { dt: -2, dv: 0 }],
            out: [{ dt: 2, dv: 5 }, { dt: 4, dv: 22 }, { dt: 2, dv: 0 }],
          },
          posTangents: { mode: "vector" },
        },
        {
          frame: 10,
          pos: [0.22, -0.11, 0.44],
          rotDeg: [55, -12, 18],
          easing: "Bezier",
          direction: "InOut",
          pathMode: "curved",
          arcDirection: "up",
          arcAmount: 1.15,
          rotTangents: {
            mode: "free",
            in: [{ dt: -3, dv: -14 }, { dt: -3, dv: 4 }, { dt: -3, dv: -6 }],
            out: [{ dt: 3, dv: 14 }, { dt: 3, dv: -4 }, { dt: 3, dv: 6 }],
          },
          posTangents: {
            mode: "free",
            in: [{ dt: -2, dv: -0.02 }, null, null],
            out: [{ dt: 2, dv: 0.02 }, null, null],
          },
        },
        {
          frame: 20,
          pos: [0.15, -0.25, 0.35],
          rotDeg: [10, 25, -30],
          easing: "Bezier",
          direction: "InOut",
          pathMode: "straight",
        },
      ],
    },
    20,
    true
  );

  // Drag ONLY Rot.X at f10 -> sibling Rot.Y, Rot.Z, Pos, pathMode, and tangents stay 100% unchanged
  const afterRotDrag = updateTrackCurveKeyValue(clip, "Right Arm", 10, "rot", 0, 72.34);
  const k10A = afterRotDrag.tracks["Right Arm"]![1];
  assert.equal(k10A.rotDeg[0], 72.34);
  assert.equal(k10A.rotDeg[1], -12);
  assert.equal(k10A.rotDeg[2], 18);
  assert.deepEqual(k10A.pos, [0.22, -0.11, 0.44]);
  assert.equal(k10A.pathMode, "curved");
  assert.equal(k10A.arcDirection, "up");
  assert.equal(k10A.arcAmount, 1.15);
  assert.deepEqual(k10A.rotTangents, clip.tracks["Right Arm"]![1].rotTangents);
  assert.deepEqual(k10A.posTangents, clip.tracks["Right Arm"]![1].posTangents);
  assert.notEqual(k10A.rotTangents, clip.tracks["Right Arm"]![1].rotTangents);

  // Drag ONLY Pos.Y at f10 -> Pos.X, Pos.Z, RotDeg, and tangents stay unchanged
  const afterPosDrag = updateTrackCurveKeyValue(afterRotDrag, "Right Arm", 10, "pos", 1, -0.375);
  const k10B = afterPosDrag.tracks["Right Arm"]![1];
  assert.deepEqual(k10B.pos, [0.22, -0.375, 0.44]);
  assert.deepEqual(k10B.rotDeg, [72.34, -12, 18]);
  assert.deepEqual(k10B.rotTangents, clip.tracks["Right Arm"]![1].rotTangents);
  assert.deepEqual(k10B.posTangents, clip.tracks["Right Arm"]![1].posTangents);

  // 14a) Closed loop seam (f20 matches f0): dragging Rot.X at f20 syncs ONLY Rot.X on f0 and leaves f20 pathMode & tangents intact
  const closedDrag = updateTrackCurveKeyValue(afterPosDrag, "Right Arm", 20, "rot", 0, 28.5);
  const f0Closed = closedDrag.tracks["Right Arm"]![0];
  const f20Closed = closedDrag.tracks["Right Arm"]![2];
  assert.equal(f20Closed.rotDeg[0], 28.5);
  assert.equal(f0Closed.rotDeg[0], 28.5);
  assert.deepEqual(f0Closed.rotDeg.slice(1), [25, -30]);
  assert.deepEqual(f0Closed.pos, [0.15, -0.25, 0.35]);
  assert.equal(f20Closed.pathMode, "straight");
  assert.deepEqual(f0Closed.rotTangents, clip.tracks["Right Arm"]![0].rotTangents);

  // 14b) Open loop seam (f0 != f20 on Rot.Y): dragging Rot.Y at f20 updates ONLY f20 without overwriting f0
  const openLoop = makeClip(
    {
      "Right Arm": [
        { frame: 0, rotDeg: [10, 5, 0], easing: "Bezier", direction: "InOut" },
        { frame: 20, rotDeg: [10, 45, 0], easing: "Bezier", direction: "InOut" },
      ],
    },
    20,
    true
  );
  const openDrag = updateTrackCurveKeyValue(openLoop, "Right Arm", 20, "rot", 1, 62.5);
  assert.equal(openDrag.tracks["Right Arm"]![0].rotDeg[1], 5);
  assert.equal(openDrag.tracks["Right Arm"]![1].rotDeg[1], 62.5);
});

test("P0-A Audit D6: Legacy 0.9*span clamp removed — valid artistic >0.9*span handles stay exact and overlap scales only dt", () => {
  // Valid non-crossing handle past 0.9*span (x1=9.5 <= x2=9.8 on span=10) MUST remain bit-for-bit untouched
  const validLongHandle: Keyframe[] = [
    {
      frame: 0,
      rotDeg: [0, 0, 0],
      easing: "Bezier",
      direction: "Out",
      rotTangents: { mode: "free", out: [{ dt: 9.5, dv: 55 }, null, null] },
    },
    {
      frame: 10,
      rotDeg: [90, 0, 0],
      easing: "Bezier",
      direction: "Out",
      rotTangents: { mode: "free", in: [{ dt: -0.2, dv: -5 }, null, null] },
    },
  ];
  const resValid = resolveSegmentBezierControls(validLongHandle, 0, 1, "rot", 0, false, 10);
  assert.deepEqual(resValid.outHandle, { dt: 9.5, dv: 55 });
  assert.deepEqual(resValid.inHandle, { dt: -0.2, dv: -5 });

  // Oversized overlapping handles (out.dt=12 > span=10, in.dt=-4 -> total=16): scale dt by 10/16=0.625, dv untouched
  const oversizedOverlap: Keyframe[] = [
    {
      frame: 0,
      rotDeg: [0, 0, 0],
      easing: "Bezier",
      direction: "Out",
      rotTangents: { mode: "free", out: [{ dt: 12, dv: 60 }, null, null] },
    },
    {
      frame: 10,
      rotDeg: [90, 0, 0],
      easing: "Bezier",
      direction: "Out",
      rotTangents: { mode: "free", in: [{ dt: -4, dv: -20 }, null, null] },
    },
  ];
  const resOverlap = resolveSegmentBezierControls(oversizedOverlap, 0, 1, "rot", 0, false, 10);
  assert.ok(Math.abs(resOverlap.outHandle.dt - 7.5) < 1e-6, `Expected outHandle.dt=7.5, got ${resOverlap.outHandle.dt}`);
  assert.ok(Math.abs(resOverlap.inHandle.dt - -2.5) < 1e-6, `Expected inHandle.dt=-2.5, got ${resOverlap.inHandle.dt}`);
  assert.equal(resOverlap.outHandle.dv, 60, "Overlap scaling must NEVER modify outHandle.dv");
  assert.equal(resOverlap.inHandle.dv, -20, "Overlap scaling must NEVER modify inHandle.dv");

  for (let s = 0; s <= 40; s++) {
    const f = s / 4;
    const evalVal = sampleTrackAtFrame(oversizedOverlap, f, 10, false).rotDeg[0];
    const graphVal = evaluateCubicBezierAtX(
      0,
      0,
      0 + resOverlap.outHandle.dt,
      0 + resOverlap.outHandle.dv,
      10 + resOverlap.inHandle.dt,
      90 + resOverlap.inHandle.dv,
      10,
      90,
      f
    );
    assert.ok(Math.abs(evalVal - graphVal) < 1e-6, `Parity mismatch at f${f}: ${evalVal} vs ${graphVal}`);
  }
});

test("P0-A Audit D3: Destination-owned tangent retention across mutateJointKeyframe, upsertClipPose & clipOps", () => {
  const base = makeClip(
    {
      "Right Arm": [
        { frame: 0, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 10, rotDeg: [90, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 20, rotDeg: [0, 0, 0], easing: "Bezier", direction: "InOut" },
      ],
    },
    20
  );
  const withOut = setTrackKeyframeTangentHandle(base, "Right Arm", 10, "rot", 0, "out", { dt: 4, dv: -60 });
  const expectedF14 = evaluateClipPose(withOut, 14)["Right Arm"].rotDeg[0];

  // 1) mutateJointKeyframe changing f10.easing Linear -> Constant preserves outgoing tangent for [f10..f20]
  const mutConst = mutateJointKeyframe(withOut, "Right Arm", 10, { easing: "Constant" });
  assert.deepEqual(mutConst.tracks["Right Arm"]![1].rotTangents?.out?.[0], { dt: 4, dv: -60 });
  assert.equal(evaluateClipPose(mutConst, 5)["Right Arm"].rotDeg[0], 0);
  assert.ok(Math.abs(evaluateClipPose(mutConst, 14)["Right Arm"].rotDeg[0] - expectedF14) < 1e-6);

  // 2) upsertClipPose with explicit Linear or Constant at f10 preserves outgoing tangent for [f10..f20]
  const poseAt10 = evaluateClipPose(withOut, 10);
  for (const nextEasing of ["Linear", "Constant"] as const) {
    const upserted = upsertClipPose(withOut, 10, poseAt10, nextEasing, "Out", ["Right Arm"]);
    assert.deepEqual(upserted.tracks["Right Arm"]![1].rotTangents?.out?.[0], { dt: 4, dv: -60 });
    assert.ok(Math.abs(evaluateClipPose(upserted, 14)["Right Arm"].rotDeg[0] - expectedF14) < 1e-6);
  }

  // 3) Switching Bezier -> Linear on middle key of all-Bezier [f0, f10, f20] prunes `in`, keeps `out`, downgrades aligned->free
  const allBez = makeClip(
    {
      "Right Arm": [
        { frame: 0, rotDeg: [0, 0, 0], easing: "Bezier", direction: "InOut" },
        {
          frame: 10,
          rotDeg: [90, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: {
            mode: "aligned",
            in: [{ dt: -3, dv: 45 }, null, null],
            out: [{ dt: 4, dv: -60 }, null, null],
          },
        },
        { frame: 20, rotDeg: [0, 0, 0], easing: "Bezier", direction: "InOut" },
      ],
    },
    20
  );
  const midToLinear = mutateJointKeyframe(allBez, "Right Arm", 10, { easing: "Linear" });
  const k10Mid = midToLinear.tracks["Right Arm"]![1];
  assert.equal(k10Mid.rotTangents?.in ?? undefined, undefined);
  assert.deepEqual(k10Mid.rotTangents?.out?.[0], { dt: 4, dv: -60 });
  assert.equal(getKeyframeEffectiveAxisMode(k10Mid, "rot", 0), "free");
  assert.ok(Math.abs(evaluateClipPose(midToLinear, 14)["Right Arm"].rotDeg[0] - expectedF14) < 1e-6);

  // 4) Non-duplicate loop [f4(Bezier), f16(Linear)] (dur=20, loop=true): f16 -> Constant retains f16.out for [f16..f4]
  const wrapClip = makeClip(
    {
      "Right Arm": [
        { frame: 4, rotDeg: [0, 0, 0], easing: "Bezier", direction: "InOut" },
        { frame: 16, rotDeg: [80, 0, 0], easing: "Linear", direction: "Out" },
      ],
    },
    20,
    true
  );
  const wrapWithOut = setTrackKeyframeTangentHandle(wrapClip, "Right Arm", 16, "rot", 0, "out", { dt: 3, dv: -30 });
  const expectedWrapF18 = evaluateClipPose(wrapWithOut, 18)["Right Arm"].rotDeg[0];
  const wrapToConst = mutateJointKeyframe(wrapWithOut, "Right Arm", 16, { easing: "Constant" });
  assert.deepEqual(wrapToConst.tracks["Right Arm"]![1].rotTangents?.out?.[0], { dt: 3, dv: -30 });
  assert.ok(Math.abs(evaluateClipPose(wrapToConst, 18)["Right Arm"].rotDeg[0] - expectedWrapF18) < 1e-6);

  // 5) Unused incoming Bezier tangents ARE cleared once neither side is Bezier
  const inOnlyBez = makeClip(
    {
      "Right Arm": [
        { frame: 0, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        {
          frame: 10,
          rotDeg: [90, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", in: [{ dt: -3, dv: 12 }, null, null] },
        },
        { frame: 20, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
      ],
    },
    20
  );
  const cleared = mutateJointKeyframe(inOnlyBez, "Right Arm", 10, { easing: "Linear" });
  assert.equal(cleared.tracks["Right Arm"]![1].rotTangents, undefined);

  // 6) Server clipOps.batchUpdateStoredClip retention & order-independence (isolated tmpdir)
  const prevDir = process.env.ANIM_STUDIO_PROJECTS_DIR;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "anim-studio-p0a-retention-"));
  process.env.ANIM_STUDIO_PROJECTS_DIR = tmpDir;
  try {
    writeClip({ ...withOut, name: "clipops-retention-test" });
    batchUpdateStoredClip("clipops-retention-test", {
      tracks: {
        "Right Arm": [{ frame: 10, rotDeg: [90, 0, 0], easing: "Constant", direction: "Out" }],
      },
    });
    const afterConst = readClip("clipops-retention-test")!;
    assert.deepEqual(afterConst.tracks["Right Arm"]![1].rotTangents?.out?.[0], { dt: 4, dv: -60 });
    assert.ok(Math.abs(evaluateClipPose(afterConst, 14)["Right Arm"].rotDeg[0] - expectedF14) < 1e-6);

    // Order-independent batch: switch f10 -> Constant AND f20 -> Bezier in one call (when f20 had been Linear)
    const noBezNext = makeClip(
      {
        "Right Arm": [
          { frame: 0, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
          {
            frame: 10,
            rotDeg: [90, 0, 0],
            easing: "Bezier",
            direction: "InOut",
            rotTangents: {
              mode: "free",
              in: [{ dt: -3, dv: 20 }, null, null],
              out: [{ dt: 4, dv: -60 }, null, null],
            },
          },
          { frame: 20, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        ],
      },
      20
    );
    writeClip({ ...noBezNext, name: "clipops-order-test" });
    batchUpdateStoredClip("clipops-order-test", {
      tracks: {
        "Right Arm": [
          { frame: 10, rotDeg: [90, 0, 0], easing: "Constant", direction: "Out" },
          { frame: 20, rotDeg: [0, 0, 0], easing: "Bezier", direction: "InOut" },
        ],
      },
    });
    const afterBatch = readClip("clipops-order-test")!;
    assert.equal(afterBatch.tracks["Right Arm"]![1].rotTangents?.in ?? undefined, undefined);
    assert.deepEqual(afterBatch.tracks["Right Arm"]![1].rotTangents?.out?.[0], { dt: 4, dv: -60 });
    assert.ok(Math.abs(evaluateClipPose(afterBatch, 14)["Right Arm"].rotDeg[0] - expectedF14) < 1e-6);
  } finally {
    if (prevDir === undefined) delete process.env.ANIM_STUDIO_PROJECTS_DIR;
    else process.env.ANIM_STUDIO_PROJECTS_DIR = prevDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("P0-A Audit D5: Never materialize hidden opposite handles on non-Bezier sides", () => {
  const oneSidedOutClip = makeClip(
    {
      "Right Arm": [
        { frame: 0, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 10, rotDeg: [90, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 20, rotDeg: [0, 0, 0], easing: "Bezier", direction: "InOut" },
      ],
    },
    20
  );

  // Editing visible f10.out must NOT materialize hidden f10.in (nor promote to aligned)
  const editedOut = setTrackKeyframeTangentHandle(oneSidedOutClip, "Right Arm", 10, "rot", 0, "out", {
    dt: 4,
    dv: -60,
  });
  const k10 = editedOut.tracks["Right Arm"]![1];
  assert.equal(k10.rotTangents?.in ?? undefined, undefined);
  assert.deepEqual(k10.rotTangents?.out?.[0], { dt: 4, dv: -60 });
  assert.equal(getKeyframeEffectiveAxisMode(k10, "rot", 0), "free");
  const expectedF14 = evaluateClipPose(editedOut, 14)["Right Arm"].rotDeg[0];

  // Later converting f10 Linear -> Bezier must evaluate [f0..f10] smoothly (~45 deg at f5, NOT 63.73 deg)
  const laterBez = mutateJointKeyframe(editedOut, "Right Arm", 10, { easing: "Bezier" });
  assert.equal(laterBez.tracks["Right Arm"]![1].rotTangents?.in ?? undefined, undefined);
  assert.ok(Math.abs(evaluateClipPose(laterBez, 5)["Right Arm"].rotDeg[0] - 45) < 1e-4);
  assert.ok(Math.abs(evaluateClipPose(laterBez, 14)["Right Arm"].rotDeg[0] - expectedF14) < 1e-6);

  // Direct call to edit hidden non-Bezier `in` side is ignored without mutating clip
  assert.equal(
    setTrackKeyframeTangentHandle(oneSidedOutClip, "Right Arm", 10, "rot", 0, "in", { dt: -3, dv: 50 }),
    oneSidedOutClip
  );

  // Switching mode on one-sided Bezier key materializes ONLY the active Bezier side (`out`), never `in`
  const modeFree = setTrackKeyframeTangentMode(oneSidedOutClip, "Right Arm", 10, "rot", "free", [0]);
  assert.equal(modeFree.tracks["Right Arm"]![1].rotTangents?.in ?? undefined, undefined);
  assert.ok(Boolean(modeFree.tracks["Right Arm"]![1].rotTangents?.out?.[0]));

  // Symmetric check: incoming-only Bezier key [f0(Linear), f10(Bezier), f20(Linear)] never materializes `out`
  const oneSidedInClip = makeClip(
    {
      "Right Arm": [
        { frame: 0, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 10, rotDeg: [90, 0, 0], easing: "Bezier", direction: "InOut" },
        { frame: 20, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
      ],
    },
    20
  );
  const editedIn = setTrackKeyframeTangentHandle(oneSidedInClip, "Right Arm", 10, "rot", 0, "in", {
    dt: -3,
    dv: 40,
  });
  assert.equal(editedIn.tracks["Right Arm"]![1].rotTangents?.out ?? undefined, undefined);
  assert.deepEqual(editedIn.tracks["Right Arm"]![1].rotTangents?.in?.[0], { dt: -3, dv: 40 });
  assert.equal(getKeyframeEffectiveAxisMode(editedIn.tracks["Right Arm"]![1], "rot", 0), "free");
});

test("P0-A Adversarial DEF-1: One-sided aligned mode and legacy aligned-without-in never synthesize hidden handles", () => {
  // 1) Runtime editing: setTrackKeyframeTangentMode('aligned') on one-sided key forces 'free' on both rot and pos
  const clip = makeClip(
    {
      "Right Arm": [
        { frame: 0, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 10, pos: [0, 1, 0], rotDeg: [90, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 20, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Bezier", direction: "InOut" },
      ],
    },
    20
  );
  const editedRot = setTrackKeyframeTangentHandle(clip, "Right Arm", 10, "rot", 0, "out", { dt: 4, dv: -60 });
  const editedBoth = setTrackKeyframeTangentHandle(editedRot, "Right Arm", 10, "pos", 1, "out", { dt: 4, dv: -0.7 });
  const alignedAttemptRot = setTrackKeyframeTangentMode(editedBoth, "Right Arm", 10, "rot", "aligned", [0]);
  const alignedAttempt = setTrackKeyframeTangentMode(alignedAttemptRot, "Right Arm", 10, "pos", "aligned", [1]);

  const k10 = alignedAttempt.tracks["Right Arm"]![1];
  assert.equal(getKeyframeEffectiveAxisMode(k10, "rot", 0), "free");
  assert.equal(getKeyframeEffectiveAxisMode(k10, "pos", 1), "free");
  assert.equal(k10.rotTangents?.in ?? undefined, undefined);
  assert.equal(k10.posTangents?.in ?? undefined, undefined);

  const expectedOutRot14 = evaluateClipPose(alignedAttempt, 14)["Right Arm"].rotDeg[0];
  const expectedOutPos14 = evaluateClipPose(alignedAttempt, 14)["Right Arm"].pos[1];

  const f10NowBez = mutateJointKeyframe(alignedAttempt, "Right Arm", 10, { easing: "Bezier" });
  const pose5 = evaluateClipPose(f10NowBez, 5)["Right Arm"];
  const pose14 = evaluateClipPose(f10NowBez, 14)["Right Arm"];
  assert.ok(Math.abs(pose5.rotDeg[0] - 45) < 1e-4, `Expected smooth 45 deg at f5, got ${pose5.rotDeg[0]}`);
  assert.ok(Math.abs(pose5.pos[1] - 0.5) < 1e-4, `Expected smooth 0.5 st at f5, got ${pose5.pos[1]}`);
  assert.ok(Math.abs(pose14.rotDeg[0] - expectedOutRot14) < 1e-6);
  assert.ok(Math.abs(pose14.pos[1] - expectedOutPos14) < 1e-6);

  // 2) Legacy hand-authored clip: mode='aligned' with missing `in` on a one-sided Bezier key
  const legacyAlignedClip = makeClip(
    {
      "Right Arm": [
        { frame: 0, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        {
          frame: 10,
          pos: [0, 1, 0],
          rotDeg: [90, 0, 0],
          easing: "Linear",
          direction: "Out",
          rotTangents: { mode: "aligned", out: [{ dt: 4, dv: -60 }, null, null] },
          posTangents: { mode: "aligned", out: [null, { dt: 4, dv: -0.7 }, null] },
        },
        { frame: 20, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Bezier", direction: "InOut" },
      ],
    },
    20
  );
  // While Linear, resolveKeyframeTangentHandles must not synthesize bent `in`
  const resolvedLegacyRot = resolveKeyframeTangentHandles(legacyAlignedClip.tracks["Right Arm"]!, 1, "rot", 0, false, 20);
  assert.ok(Math.abs(resolvedLegacyRot.inHandle.dv) < 1e-9);

  const legacyToBezMut = mutateJointKeyframe(legacyAlignedClip, "Right Arm", 10, { easing: "Bezier" });
  assert.equal(getKeyframeEffectiveAxisMode(legacyToBezMut.tracks["Right Arm"]![1], "rot", 0), "free");
  assert.equal(getKeyframeEffectiveAxisMode(legacyToBezMut.tracks["Right Arm"]![1], "pos", 1), "free");
  assert.ok(Math.abs(evaluateClipPose(legacyToBezMut, 5)["Right Arm"].rotDeg[0] - 45) < 1e-4);
  assert.ok(Math.abs(evaluateClipPose(legacyToBezMut, 5)["Right Arm"].pos[1] - 0.5) < 1e-4);
  assert.ok(Math.abs(evaluateClipPose(legacyToBezMut, 14)["Right Arm"].rotDeg[0] - expectedOutRot14) < 1e-6);

  const legacyToBezUpsert = upsertClipPose(
    legacyAlignedClip,
    10,
    evaluateClipPose(legacyAlignedClip, 10),
    "Bezier",
    "InOut",
    ["Right Arm"]
  );
  assert.ok(Math.abs(evaluateClipPose(legacyToBezUpsert, 5)["Right Arm"].rotDeg[0] - 45) < 1e-4);
  assert.ok(Math.abs(evaluateClipPose(legacyToBezUpsert, 14)["Right Arm"].rotDeg[0] - expectedOutRot14) < 1e-6);
});

test("P0-A Adversarial DEF-2: Dormant tangents are pruned on neighbor easing changes and same-easing batch updates (rot, pos & loop wrap)", () => {
  const freshBase = makeClip(
    {
      "Right Arm": [
        { frame: 0, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 10, pos: [0, 1, 0], rotDeg: [90, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 20, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Bezier", direction: "InOut" },
      ],
    },
    20
  );
  const freshAuto14 = evaluateClipPose(freshBase, 14)["Right Arm"];

  const withRot = setTrackKeyframeTangentHandle(freshBase, "Right Arm", 10, "rot", 0, "out", { dt: 4, dv: -60 });
  const withBoth = setTrackKeyframeTangentHandle(withRot, "Right Arm", 10, "pos", 1, "out", { dt: 4, dv: -0.7 });

  // 1) Switching f20 Bezier -> Linear via mutateJointKeyframe prunes dormant f10.out on rot & pos
  const f20LinearMut = mutateJointKeyframe(withBoth, "Right Arm", 20, { easing: "Linear" });
  assert.equal(f20LinearMut.tracks["Right Arm"]![1].rotTangents, undefined);
  assert.equal(f20LinearMut.tracks["Right Arm"]![1].posTangents, undefined);
  const f20BackMut = mutateJointKeyframe(f20LinearMut, "Right Arm", 20, { easing: "Bezier" });
  assert.ok(Math.abs(evaluateClipPose(f20BackMut, 14)["Right Arm"].rotDeg[0] - freshAuto14.rotDeg[0]) < 1e-6);
  assert.ok(Math.abs(evaluateClipPose(f20BackMut, 14)["Right Arm"].pos[1] - freshAuto14.pos[1]) < 1e-6);

  // 2) Switching f20 Bezier -> Linear via upsertClipPose also prunes dormant f10.out
  const f20LinearUpsert = upsertClipPose(withBoth, 20, evaluateClipPose(withBoth, 20), "Linear", "Out", ["Right Arm"]);
  assert.equal(f20LinearUpsert.tracks["Right Arm"]![1].rotTangents, undefined);
  assert.equal(f20LinearUpsert.tracks["Right Arm"]![1].posTangents, undefined);

  // 3) All-Bezier [f0, f10(aligned in+out), f20]: switching f20 -> Linear keeps f10.in, prunes f10.out, downgrades aligned->free
  const allBez = makeClip(
    {
      "Right Arm": [
        { frame: 0, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Bezier", direction: "InOut" },
        {
          frame: 10,
          pos: [0, 1, 0],
          rotDeg: [90, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "aligned", in: [{ dt: -3, dv: 45 }, null, null], out: [{ dt: 4, dv: -60 }, null, null] },
          posTangents: { mode: "aligned", in: [null, { dt: -3, dv: 0.525 }, null], out: [null, { dt: 4, dv: -0.7 }, null] },
        },
        { frame: 20, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Bezier", direction: "InOut" },
      ],
    },
    20
  );
  const expectedF5 = evaluateClipPose(allBez, 5)["Right Arm"];
  const afterAllEndLinear = mutateJointKeyframe(allBez, "Right Arm", 20, { easing: "Linear" });
  const k10All = afterAllEndLinear.tracks["Right Arm"]![1];
  assert.deepEqual(k10All.rotTangents?.in?.[0], { dt: -3, dv: 45 });
  assert.deepEqual(k10All.posTangents?.in?.[1], { dt: -3, dv: 0.525 });
  assert.equal(k10All.rotTangents?.out ?? undefined, undefined);
  assert.equal(k10All.posTangents?.out ?? undefined, undefined);
  assert.equal(getKeyframeEffectiveAxisMode(k10All, "rot", 0), "free");
  assert.equal(getKeyframeEffectiveAxisMode(k10All, "pos", 1), "free");
  assert.ok(Math.abs(evaluateClipPose(afterAllEndLinear, 5)["Right Arm"].rotDeg[0] - expectedF5.rotDeg[0]) < 1e-6);

  // 4) Non-duplicate loop wrap [f4(Bezier), f16(Linear, out)] (dur=20, loop=true): f4 -> Linear prunes f16.out
  const wrapClip = makeClip(
    {
      "Right Arm": [
        { frame: 4, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Bezier", direction: "InOut" },
        { frame: 16, pos: [0, 1, 0], rotDeg: [80, 0, 0], easing: "Linear", direction: "Out" },
      ],
    },
    20,
    true
  );
  const wrapRot = setTrackKeyframeTangentHandle(wrapClip, "Right Arm", 16, "rot", 0, "out", { dt: 3, dv: -30 });
  const wrapBoth = setTrackKeyframeTangentHandle(wrapRot, "Right Arm", 16, "pos", 1, "out", { dt: 3, dv: -0.4 });
  const wrapPruned = mutateJointKeyframe(wrapBoth, "Right Arm", 4, { easing: "Linear" });
  assert.equal(wrapPruned.tracks["Right Arm"]![1].rotTangents, undefined);
  assert.equal(wrapPruned.tracks["Right Arm"]![1].posTangents, undefined);

  // 5) batchUpdateStoredClip same-easing f10 while f20 switches Bezier -> Linear prunes dormant f10 handles
  const prevDir = process.env.ANIM_STUDIO_PROJECTS_DIR;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "anim-studio-p0a-dormant-"));
  process.env.ANIM_STUDIO_PROJECTS_DIR = tmpDir;
  try {
    writeClip({ ...withBoth, name: "same-easing-dormant-batch" });
    batchUpdateStoredClip("same-easing-dormant-batch", {
      tracks: {
        "Right Arm": [
          { frame: 10, pos: [0, 1, 0], rotDeg: [90, 0, 0], easing: "Linear", direction: "Out" },
          { frame: 20, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        ],
      },
    });
    const afterBatch = readClip("same-easing-dormant-batch")!;
    assert.equal(afterBatch.tracks["Right Arm"]![1].rotTangents, undefined);
    assert.equal(afterBatch.tracks["Right Arm"]![1].posTangents, undefined);
  } finally {
    if (prevDir === undefined) delete process.env.ANIM_STUDIO_PROJECTS_DIR;
    else process.env.ANIM_STUDIO_PROJECTS_DIR = prevDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("P0-A Adversarial DEF-3/4/5: stepped_bake, multi-joint batchUpdateStoredClip duration & order, and pinClipFeet boundary preservation", () => {
  const prevDir = process.env.ANIM_STUDIO_PROJECTS_DIR;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "anim-studio-p0a-server-"));
  process.env.ANIM_STUDIO_PROJECTS_DIR = tmpDir;
  try {
    // DEF-3: stepped_bake [6..14] preserves f6 incoming Bezier & f14 outgoing Bezier on rot & pos
    const stepClip = makeClip(
      {
        "Right Arm": [
          { frame: 0, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
          {
            frame: 6,
            pos: [0, 0.5, 0],
            rotDeg: [45, 0, 0],
            easing: "Bezier",
            direction: "InOut",
            rotTangents: { mode: "free", in: [{ dt: -2, dv: -15 }, null, null], out: [{ dt: 2, dv: 15 }, null, null] },
            posTangents: { mode: "free", in: [null, { dt: -2, dv: -0.2 }, null], out: [null, { dt: 2, dv: 0.2 }, null] },
          },
          {
            frame: 14,
            pos: [0, 1, 0],
            rotDeg: [90, 0, 0],
            easing: "Linear",
            direction: "Out",
            rotTangents: { mode: "free", out: [{ dt: 4, dv: -50 }, null, null] },
            posTangents: { mode: "free", out: [null, { dt: 4, dv: -0.6 }, null] },
          },
          { frame: 24, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Bezier", direction: "InOut" },
        ],
      },
      24
    );
    const expectF3 = evaluateClipPose(stepClip, 3)["Right Arm"];
    const expectF18 = evaluateClipPose(stepClip, 18)["Right Arm"];
    writeClip({ ...stepClip, name: "stepped-bake-boundaries" });
    editClipKeyframes("stepped-bake-boundaries", {
      action: "stepped_bake",
      startFrame: 6,
      endFrame: 14,
      stepFrames: 2,
      joints: ["Right Arm"],
    });
    const afterStep = readClip("stepped-bake-boundaries")!;
    const f6 = afterStep.tracks["Right Arm"]!.find((k) => k.frame === 6)!;
    const f14 = afterStep.tracks["Right Arm"]!.find((k) => k.frame === 14)!;
    assert.equal(f6.easing, "Bezier");
    assert.deepEqual(f6.rotTangents?.in?.[0], { dt: -2, dv: -15 });
    assert.deepEqual(f6.posTangents?.in?.[1], { dt: -2, dv: -0.2 });
    assert.equal(f6.rotTangents?.out ?? undefined, undefined);
    assert.equal(f6.posTangents?.out ?? undefined, undefined);
    assert.deepEqual(f14.rotTangents?.out?.[0], { dt: 4, dv: -50 });
    assert.deepEqual(f14.posTangents?.out?.[1], { dt: 4, dv: -0.6 });
    assert.ok(Math.abs(evaluateClipPose(afterStep, 3)["Right Arm"].rotDeg[0] - expectF3.rotDeg[0]) < 1e-4);
    assert.ok(Math.abs(evaluateClipPose(afterStep, 3)["Right Arm"].pos[1] - expectF3.pos[1]) < 1e-4);
    assert.ok(Math.abs(evaluateClipPose(afterStep, 18)["Right Arm"].rotDeg[0] - expectF18.rotDeg[0]) < 1e-4);
    assert.ok(Math.abs(evaluateClipPose(afterStep, 18)["Right Arm"].pos[1] - expectF18.pos[1]) < 1e-4);

    // DEF-4a: multi-joint batchUpdateStoredClip extends duration 20 -> 30 via Torso and preserves Right Arm loop-wrap [f20..f0]
    const multiLoop = makeClip(
      {
        Torso: [
          { frame: 0, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
          { frame: 20, rotDeg: [0, 10, 0], easing: "Linear", direction: "Out" },
        ],
        "Right Arm": [
          { frame: 0, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Bezier", direction: "InOut" },
          { frame: 10, pos: [0, 0.5, 0], rotDeg: [45, 0, 0], easing: "Linear", direction: "Out" },
          {
            frame: 20,
            pos: [0, 0, 0],
            rotDeg: [0, 0, 0],
            easing: "Bezier",
            direction: "InOut",
            rotTangents: { mode: "free", in: [{ dt: -3, dv: 10 }, null, null], out: [{ dt: 3, dv: -25 }, null, null] },
            posTangents: { mode: "free", in: [null, { dt: -3, dv: 0.1 }, null], out: [null, { dt: 3, dv: -0.25 }, null] },
          },
        ],
      },
      20,
      true
    );
    writeClip({ ...multiLoop, name: "multi-joint-dur-loop" });
    batchUpdateStoredClip("multi-joint-dur-loop", {
      tracks: {
        Torso: [{ frame: 30, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" }],
        "Right Arm": [{ frame: 20, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Constant", direction: "Out" }],
      },
    });
    const afterMulti = readClip("multi-joint-dur-loop")!;
    assert.equal(afterMulti.durationFrames, 30);
    const arm20 = afterMulti.tracks["Right Arm"]![2];
    assert.equal(arm20.rotTangents?.in ?? undefined, undefined);
    assert.deepEqual(arm20.rotTangents?.out?.[0], { dt: 3, dv: -25 });
    assert.equal(arm20.posTangents?.in ?? undefined, undefined);
    assert.deepEqual(arm20.posTangents?.out?.[1], { dt: 3, dv: -0.25 });

    // DEF-4b: Batch key order permutation [f10, f20] vs [f20, f10] produces identical tracks
    const permBase = makeClip(
      {
        "Right Arm": [
          { frame: 0, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
          {
            frame: 10,
            pos: [0, 1, 0],
            rotDeg: [90, 0, 0],
            easing: "Bezier",
            direction: "InOut",
            rotTangents: { mode: "aligned", in: [{ dt: -3, dv: 45 }, null, null], out: [{ dt: 4, dv: -60 }, null, null] },
            posTangents: { mode: "aligned", in: [null, { dt: -3, dv: 0.3 }, null], out: [null, { dt: 4, dv: -0.4 }, null] },
          },
          { frame: 20, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        ],
      },
      20
    );
    writeClip({ ...permBase, name: "perm-A" });
    writeClip({ ...permBase, name: "perm-B" });
    const kf10: Keyframe = { frame: 10, pos: [0, 1, 0], rotDeg: [90, 0, 0], easing: "Constant", direction: "Out" };
    const kf20: Keyframe = { frame: 20, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Bezier", direction: "InOut" };
    batchUpdateStoredClip("perm-A", { tracks: { "Right Arm": [kf10, kf20] } });
    batchUpdateStoredClip("perm-B", { tracks: { "Right Arm": [kf20, kf10] } });
    assert.deepEqual(readClip("perm-A")!.tracks["Right Arm"], readClip("perm-B")!.tracks["Right Arm"]);

    // DEF-5: pinClipFeet [0..10] step=1 preserves f0 incoming Bezier (loop wrap) & f10 outgoing Bezier
    const pinClip = makeClip(
      {
        Torso: [
          {
            frame: 0,
            pos: [0, 0, 0],
            rotDeg: [0, 0, 0],
            easing: "Bezier",
            direction: "InOut",
            rotTangents: { mode: "free", in: [{ dt: -2, dv: -10 }, null, null], out: [{ dt: 2, dv: 10 }, null, null] },
            posTangents: { mode: "free", in: [null, { dt: -2, dv: -0.1 }, null], out: [null, { dt: 2, dv: 0.1 }, null] },
          },
          {
            frame: 10,
            pos: [0, -0.2, 0],
            rotDeg: [10, 0, 0],
            easing: "Linear",
            direction: "Out",
            rotTangents: { mode: "free", out: [{ dt: 3, dv: -25 }, null, null] },
            posTangents: { mode: "free", out: [null, { dt: 3, dv: 0.15 }, null] },
          },
          { frame: 20, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Bezier", direction: "InOut" },
        ],
        "Left Leg": [
          { frame: 0, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
          {
            frame: 10,
            rotDeg: [20, 0, 0],
            easing: "Linear",
            direction: "Out",
            rotTangents: { mode: "free", out: [{ dt: 3, dv: -18 }, null, null] },
          },
          { frame: 20, rotDeg: [0, 0, 0], easing: "Bezier", direction: "InOut" },
        ],
        "Right Leg": [
          { frame: 0, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
          { frame: 10, rotDeg: [-20, 0, 0], easing: "Linear", direction: "Out" },
          { frame: 20, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        ],
      },
      24,
      true
    );
    writeClip({ ...pinClip, name: "pin-feet-boundaries" });
    pinClipFeet("pin-feet-boundaries", { startFrame: 0, endFrame: 10, mode: "both", anchorFrame: 0, step: 1 });
    const afterPin = readClip("pin-feet-boundaries")!;
    const torso0 = afterPin.tracks.Torso!.find((k) => k.frame === 0)!;
    const torso10 = afterPin.tracks.Torso!.find((k) => k.frame === 10)!;
    const leg10 = afterPin.tracks["Left Leg"]!.find((k) => k.frame === 10)!;
    assert.equal(torso0.easing, "Bezier");
    assert.deepEqual(torso0.rotTangents?.in?.[0], { dt: -2, dv: -10 });
    assert.deepEqual(torso0.posTangents?.in?.[1], { dt: -2, dv: -0.1 });
    assert.equal(torso0.rotTangents?.out ?? undefined, undefined);
    assert.deepEqual(torso10.rotTangents?.out?.[0], { dt: 3, dv: -25 });
    assert.deepEqual(torso10.posTangents?.out?.[1], { dt: 3, dv: 0.15 });
    assert.deepEqual(leg10.rotTangents?.out?.[0], { dt: 3, dv: -18 });
  } finally {
    if (prevDir === undefined) delete process.env.ANIM_STUDIO_PROJECTS_DIR;
    else process.env.ANIM_STUDIO_PROJECTS_DIR = prevDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("P0-A Adversarial: Non-finite tangent guards & temporal boundary edge cases", () => {
  // 1) NaN / Infinity handle in clip falls back safely without corrupting curve or producing NaN
  const corruptTrack: Keyframe[] = [
    {
      frame: 0,
      rotDeg: [0, 0, 0],
      easing: "Bezier",
      direction: "Out",
      rotTangents: { mode: "free", out: [{ dt: Number.NaN, dv: 20 }, { dt: 3, dv: Number.POSITIVE_INFINITY }, null] },
    },
    { frame: 10, rotDeg: [90, 60, 0], easing: "Bezier", direction: "Out" },
  ];
  const r0 = resolveSegmentBezierControls(corruptTrack, 0, 1, "rot", 0, false, 10);
  const r1 = resolveSegmentBezierControls(corruptTrack, 0, 1, "rot", 1, false, 10);
  assert.ok(Number.isFinite(r0.outHandle.dt) && Number.isFinite(r0.outHandle.dv));
  assert.ok(Number.isFinite(r1.outHandle.dt) && Number.isFinite(r1.outHandle.dv));
  const midCorrupt = sampleTrackAtFrame(corruptTrack, 5, 10, false).rotDeg;
  assert.ok(Math.abs(midCorrupt[0] - 45) < 1e-4, `Expected finite fallback ~45 deg, got ${midCorrupt[0]}`);
  assert.ok(Math.abs(midCorrupt[1] - 30) < 1e-4, `Expected finite fallback ~30 deg, got ${midCorrupt[1]}`);

  // 2) Mutator guards reject NaN / Infinity handles and scalar curve edits cleanly
  const cleanClip = makeClip(
    {
      "Right Arm": [
        { frame: 0, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 10, rotDeg: [45, 0, 0], easing: "Bezier", direction: "InOut" },
      ],
    },
    10
  );
  assert.equal(setTrackKeyframeTangentHandle(cleanClip, "Right Arm", 10, "rot", 0, "in", { dt: Number.NaN, dv: 10 }), cleanClip);
  assert.equal(updateTrackCurveKeyValue(cleanClip, "Right Arm", 10, "rot", 0, Number.NaN), cleanClip);

  // 3) Single oversized handle with no custom opposing handle & loop-wrap overlap preserve exact dv and monotonicity
  const singleOversized: Keyframe[] = [
    {
      frame: 0,
      rotDeg: [0, 0, 0],
      easing: "Bezier",
      direction: "Out",
      rotTangents: { mode: "free", out: [{ dt: 20, dv: 80 }, null, null] },
    },
    { frame: 10, rotDeg: [90, 0, 0], easing: "Bezier", direction: "Out" },
  ];
  const segSingle = resolveSegmentBezierControls(singleOversized, 0, 1, "rot", 0, false, 10);
  assert.equal(segSingle.outHandle.dv, 80);
  assert.ok(segSingle.outHandle.dt >= 0 && segSingle.outHandle.dt + Math.abs(segSingle.inHandle.dt) <= 10 + 1e-6);

  const loopWrap: Keyframe[] = [
    {
      frame: 4,
      rotDeg: [0, 0, 0],
      easing: "Bezier",
      direction: "InOut",
      rotTangents: { mode: "free", in: [{ dt: -6, dv: -15 }, null, null] },
    },
    {
      frame: 16,
      rotDeg: [80, 0, 0],
      easing: "Linear",
      direction: "Out",
      rotTangents: { mode: "free", out: [{ dt: 10, dv: -40 }, null, null] },
    },
  ];
  const segLoop = resolveSegmentBezierControls(loopWrap, 1, 0, "rot", 0, true, 20);
  assert.ok(Math.abs(segLoop.outHandle.dt - 5) < 1e-6);
  assert.ok(Math.abs(segLoop.inHandle.dt - -3) < 1e-6);
  assert.equal(segLoop.outHandle.dv, -40);
  assert.equal(segLoop.inHandle.dv, -15);
  for (let s = 0; s <= 32; s++) {
    const localX = s / 4;
    const ev = sampleTrackAtFrame(loopWrap, (16 + localX) % 20, 20, true).rotDeg[0];
    const gr = evaluateCubicBezierAtX(0, 80, segLoop.outHandle.dt, 80 + segLoop.outHandle.dv, 8 + segLoop.inHandle.dt, segLoop.inHandle.dv, 8, 0, localX);
    assert.ok(Math.abs(ev - gr) < 1e-6);
  }

  // Valid artistic handle paired against a NaN opposing handle keeps exact authored dt & dv
  const mixedArtisticNan: Keyframe[] = [
    {
      frame: 0,
      rotDeg: [0, 0, 0],
      easing: "Bezier",
      direction: "Out",
      rotTangents: { mode: "free", out: [{ dt: 3, dv: 55 }, null, null] },
    },
    {
      frame: 10,
      rotDeg: [90, 0, 0],
      easing: "Bezier",
      direction: "Out",
      rotTangents: { mode: "free", in: [{ dt: -3, dv: Number.NaN }, null, null] },
    },
  ];
  const segMixNan = resolveSegmentBezierControls(mixedArtisticNan, 0, 1, "rot", 0, false, 10);
  assert.deepEqual(segMixNan.outHandle, { dt: 3, dv: 55 });
  assert.ok(Number.isFinite(segMixNan.inHandle.dt) && Number.isFinite(segMixNan.inHandle.dv));
});

test("P0-A.5 (1): pinClipFeet makes [fEnd-1, fEnd] Linear (no f9.5 spike) while preserving exterior fEnd Bezier out-segment", () => {
  const prevDir = process.env.ANIM_STUDIO_PROJECTS_DIR;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "anim-studio-p0a5-pin-"));
  process.env.ANIM_STUDIO_PROJECTS_DIR = tmpDir;
  try {
    const clip = makeClip(
      {
        Torso: [
          { frame: 0, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
          {
            frame: 10,
            pos: [0, -0.2, 0],
            rotDeg: [10, 0, 0],
            easing: "Bezier",
            direction: "InOut",
            rotTangents: { mode: "free", in: [{ dt: -3, dv: 45 }, null, null], out: [{ dt: 3, dv: -25 }, null, null] },
            posTangents: { mode: "free", in: [null, { dt: -3, dv: 0.4 }, null], out: [null, { dt: 3, dv: -0.25 }, null] },
          },
          {
            frame: 20,
            pos: [0, 0, 0],
            rotDeg: [0, 0, 0],
            easing: "Bezier",
            direction: "InOut",
            pathMode: "curved",
            arcDirection: "up",
            arcAmount: 0.75,
          },
        ],
        "Left Leg": [
          { frame: 0, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
          { frame: 10, rotDeg: [10, 0, 0], easing: "Linear", direction: "Out" },
          { frame: 20, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        ],
        "Right Leg": [
          { frame: 0, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
          { frame: 10, rotDeg: [-10, 0, 0], easing: "Linear", direction: "Out" },
          { frame: 20, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        ],
      },
      20
    );
    writeClip({ ...clip, name: "pin-fend-bezier" });
    pinClipFeet("pin-fend-bezier", { startFrame: 0, endFrame: 10, mode: "both", anchorFrame: 0, step: 1 });
    const afterPin = readClip("pin-fend-bezier")!;
    const t9 = afterPin.tracks.Torso!.find((k) => k.frame === 9)!;
    const t10 = afterPin.tracks.Torso!.find((k) => k.frame === 10)!;
    const t20 = afterPin.tracks.Torso!.find((k) => k.frame === 20)!;

    assert.equal(t10.easing, "Linear");
    assert.equal(t20.pathMode, "curved");
    assert.equal(t20.arcDirection, "up");
    assert.equal(t20.arcAmount, 0.75);
    assert.equal(t10.rotTangents?.in ?? undefined, undefined);
    assert.equal(t10.posTangents?.in ?? undefined, undefined);
    assert.deepEqual(t10.rotTangents?.out?.[0], { dt: 3, dv: -25 });
    assert.deepEqual(t10.posTangents?.out?.[1], { dt: 3, dv: -0.25 });

    // Check interior baked segment [f9..f10] at subframe f9.5 has zero Bezier overshoot
    const mid95 = evaluateClipPose(afterPin, 9.5).Torso;
    const expectedRotMid = (t9.rotDeg[0] + t10.rotDeg[0]) * 0.5;
    const expectedPosMid = ((t9.pos?.[1] ?? 0) + (t10.pos?.[1] ?? 0)) * 0.5;
    assert.ok(Math.abs(mid95.rotDeg[0] - expectedRotMid) < 1e-4, `Expected linear midpoint ${expectedRotMid}, got ${mid95.rotDeg[0]}`);
    assert.ok(Math.abs(mid95.pos[1] - expectedPosMid) < 1e-4, `Expected linear midpoint ${expectedPosMid}, got ${mid95.pos[1]}`);

    // Verify exterior [f10..f20] still matches exact Bezier controls from t10.out
    const torsoSorted = afterPin.tracks.Torso!;
    const idx10 = torsoSorted.findIndex((k) => k.frame === 10);
    const segExt = resolveSegmentBezierControls(torsoSorted, idx10, idx10 + 1, "rot", 0, false, 20);
    const eval15 = evaluateClipPose(afterPin, 15).Torso.rotDeg[0];
    const graph15 = evaluateCubicBezierAtX(
      10,
      t10.rotDeg[0],
      10 + segExt.outHandle.dt,
      t10.rotDeg[0] + segExt.outHandle.dv,
      20 + segExt.inHandle.dt,
      t20.rotDeg[0] + segExt.inHandle.dv,
      20,
      t20.rotDeg[0],
      15
    );
    assert.ok(Math.abs(eval15 - graph15) < 1e-6);
  } finally {
    if (prevDir === undefined) delete process.env.ANIM_STUDIO_PROJECTS_DIR;
    else process.env.ANIM_STUDIO_PROJECTS_DIR = prevDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("P0-A.5 (2): Symmetric legacy aligned sanitization when next key gains Bezier ownership across all mutation paths", () => {
  const symLegacy = makeClip(
    {
      "Right Arm": [
        { frame: 0, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        {
          frame: 10,
          pos: [0, 1, 0],
          rotDeg: [90, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "aligned", in: [{ dt: -3, dv: 45 }, null, null] },
          posTangents: { mode: "aligned", in: [null, { dt: -3, dv: 0.45 }, null] },
        },
        { frame: 20, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
      ],
    },
    20
  );

  // 1) mutateJointKeyframe switching f20 Linear -> Bezier
  const afterMut = mutateJointKeyframe(symLegacy, "Right Arm", 20, { easing: "Bezier" });
  const k10Mut = afterMut.tracks["Right Arm"]![1];
  assert.deepEqual(k10Mut.rotTangents?.in?.[0], { dt: -3, dv: 45 });
  assert.deepEqual(k10Mut.posTangents?.in?.[1], { dt: -3, dv: 0.45 });
  assert.equal(getKeyframeEffectiveAxisMode(k10Mut, "rot", 0), "free");
  assert.equal(getKeyframeEffectiveAxisMode(k10Mut, "pos", 1), "free");
  assert.ok(Math.abs(evaluateClipPose(afterMut, 15)["Right Arm"].rotDeg[0] - 45) < 1e-4);
  assert.ok(Math.abs(evaluateClipPose(afterMut, 15)["Right Arm"].pos[1] - 0.5) < 1e-4);

  // 2) upsertClipPose switching f20 Linear -> Bezier
  const afterUpsert = upsertClipPose(symLegacy, 20, evaluateClipPose(symLegacy, 20), "Bezier", "InOut", ["Right Arm"]);
  const k10Up = afterUpsert.tracks["Right Arm"]![1];
  assert.equal(getKeyframeEffectiveAxisMode(k10Up, "rot", 0), "free");
  assert.equal(getKeyframeEffectiveAxisMode(k10Up, "pos", 1), "free");
  assert.ok(Math.abs(evaluateClipPose(afterUpsert, 15)["Right Arm"].rotDeg[0] - 45) < 1e-4);
  assert.ok(Math.abs(evaluateClipPose(afterUpsert, 15)["Right Arm"].pos[1] - 0.5) < 1e-4);

  // 3) batchUpdateStoredClip switching f20 Linear -> Bezier
  const prevDir = process.env.ANIM_STUDIO_PROJECTS_DIR;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "anim-studio-p0a5-sym-"));
  process.env.ANIM_STUDIO_PROJECTS_DIR = tmpDir;
  try {
    writeClip({ ...symLegacy, name: "sym-batch" });
    batchUpdateStoredClip("sym-batch", {
      tracks: {
        "Right Arm": [{ frame: 20, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Bezier", direction: "InOut" }],
      },
    });
    const afterBatch = readClip("sym-batch")!;
    const k10Batch = afterBatch.tracks["Right Arm"]![1];
    assert.deepEqual(k10Batch.rotTangents?.in?.[0], { dt: -3, dv: 45 });
    assert.deepEqual(k10Batch.posTangents?.in?.[1], { dt: -3, dv: 0.45 });
    assert.equal(getKeyframeEffectiveAxisMode(k10Batch, "rot", 0), "free");
    assert.equal(getKeyframeEffectiveAxisMode(k10Batch, "pos", 1), "free");
    assert.ok(Math.abs(evaluateClipPose(afterBatch, 15)["Right Arm"].rotDeg[0] - 45) < 1e-4);
    assert.ok(Math.abs(evaluateClipPose(afterBatch, 15)["Right Arm"].pos[1] - 0.5) < 1e-4);
  } finally {
    if (prevDir === undefined) delete process.env.ANIM_STUDIO_PROJECTS_DIR;
    else process.env.ANIM_STUDIO_PROJECTS_DIR = prevDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("P0-A.5 (3): Clip-wide batchUpdateStoredClip duration shrink & loop toggle prune untouched tracks without hurting active interior handles", () => {
  const prevDir = process.env.ANIM_STUDIO_PROJECTS_DIR;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "anim-studio-p0a5-clipwide-"));
  process.env.ANIM_STUDIO_PROJECTS_DIR = tmpDir;
  try {
    const base = makeClip(
      {
        Torso: [
          { frame: 0, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
          { frame: 20, rotDeg: [0, 10, 0], easing: "Linear", direction: "Out" },
        ],
        "Right Arm": [
          {
            frame: 0,
            pos: [0, 0, 0],
            rotDeg: [0, 0, 0],
            easing: "Bezier",
            direction: "InOut",
            rotTangents: { mode: "free", in: [{ dt: -2, dv: -15 }, null, null], out: [{ dt: 3, dv: 18 }, null, null] },
            posTangents: { mode: "free", in: [null, { dt: -2, dv: -0.15 }, null], out: [null, { dt: 3, dv: 0.18 }, null] },
          },
          {
            frame: 10,
            pos: [0, 0.5, 0],
            rotDeg: [45, 0, 0],
            easing: "Bezier",
            direction: "InOut",
            rotTangents: { mode: "free", in: [{ dt: -3, dv: -20 }, null, null] },
            posTangents: { mode: "free", in: [null, { dt: -3, dv: -0.2 }, null] },
          },
          {
            frame: 20,
            pos: [0, 0, 0],
            rotDeg: [0, 0, 0],
            easing: "Linear",
            direction: "Out",
            rotTangents: { mode: "free", out: [{ dt: 3, dv: -25 }, null, null] },
            posTangents: { mode: "free", out: [null, { dt: 3, dv: -0.25 }, null] },
          },
        ],
      },
      30,
      true
    );

    // Case A: Duration shrink 30 -> 20 with Right Arm untouched in req.tracks
    writeClip({ ...base, name: "clipwide-shrink" });
    batchUpdateStoredClip("clipwide-shrink", { durationFrames: 20 });
    const shrunk = readClip("clipwide-shrink")!;
    const armShrink = shrunk.tracks["Right Arm"]!;
    assert.equal(armShrink[0].rotTangents?.in ?? undefined, undefined);
    assert.equal(armShrink[0].posTangents?.in ?? undefined, undefined);
    assert.deepEqual(armShrink[0].rotTangents?.out?.[0], { dt: 3, dv: 18 });
    assert.deepEqual(armShrink[0].posTangents?.out?.[1], { dt: 3, dv: 0.18 });
    assert.deepEqual(armShrink[1].rotTangents?.in?.[0], { dt: -3, dv: -20 });
    assert.deepEqual(armShrink[1].posTangents?.in?.[1], { dt: -3, dv: -0.2 });
    assert.equal(armShrink[2].rotTangents, undefined);
    assert.equal(armShrink[2].posTangents, undefined);

    // Re-extending to 30 must evaluate clean auto_clamped on [f20..f0], NOT stale reactivated handles
    batchUpdateStoredClip("clipwide-shrink", { durationFrames: 30 });
    const reExtended = readClip("clipwide-shrink")!;
    const freshExpectedWrap = makeClip(
      {
        "Right Arm": [
          { frame: 0, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Bezier", direction: "InOut", rotTangents: { mode: "free", out: [{ dt: 3, dv: 18 }, null, null] }, posTangents: { mode: "free", out: [null, { dt: 3, dv: 0.18 }, null] } },
          { frame: 10, pos: [0, 0.5, 0], rotDeg: [45, 0, 0], easing: "Bezier", direction: "InOut", rotTangents: { mode: "free", in: [{ dt: -3, dv: -20 }, null, null] }, posTangents: { mode: "free", in: [null, { dt: -3, dv: -0.2 }, null] } },
          { frame: 20, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        ],
      },
      30,
      true
    );
    assert.ok(Math.abs(evaluateClipPose(reExtended, 25)["Right Arm"].rotDeg[0] - evaluateClipPose(freshExpectedWrap, 25)["Right Arm"].rotDeg[0]) < 1e-6);
    assert.ok(Math.abs(evaluateClipPose(reExtended, 25)["Right Arm"].pos[1] - evaluateClipPose(freshExpectedWrap, 25)["Right Arm"].pos[1]) < 1e-6);

    // Case B: Loop toggle true -> false with Right Arm untouched
    writeClip({ ...base, name: "clipwide-unloop" });
    batchUpdateStoredClip("clipwide-unloop", { loop: false });
    const unlooped = readClip("clipwide-unloop")!;
    const armUnloop = unlooped.tracks["Right Arm"]!;
    assert.equal(armUnloop[0].rotTangents?.in ?? undefined, undefined);
    assert.equal(armUnloop[0].posTangents?.in ?? undefined, undefined);
    assert.deepEqual(armUnloop[0].rotTangents?.out?.[0], { dt: 3, dv: 18 });
    assert.deepEqual(armUnloop[1].rotTangents?.in?.[0], { dt: -3, dv: -20 });
    assert.equal(armUnloop[2].rotTangents, undefined);
    assert.equal(armUnloop[2].posTangents, undefined);
  } finally {
    if (prevDir === undefined) delete process.env.ANIM_STUDIO_PROJECTS_DIR;
    else process.env.ANIM_STUDIO_PROJECTS_DIR = prevDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("P0-A.5 (4): subdivide_keys, deleteTrackKeyframes (2->1 & 4->3), and moveTrackKeyframes/retimeTrackKeyframes reordering", () => {
  const prevDir = process.env.ANIM_STUDIO_PROJECTS_DIR;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "anim-studio-p0a5-cleanup-"));
  process.env.ANIM_STUDIO_PROJECTS_DIR = tmpDir;
  try {
    // 1) subdivide_keys with explicit easing Linear vs inherited Bezier
    const subBase = makeClip(
      {
        "Right Arm": [
          { frame: 0, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
          {
            frame: 10,
            pos: [0, 1, 0],
            rotDeg: [90, 0, 0],
            easing: "Linear",
            direction: "Out",
            rotTangents: { mode: "free", out: [{ dt: 4, dv: -60 }, null, null] },
            posTangents: { mode: "free", out: [null, { dt: 4, dv: -0.7 }, null] },
          },
          { frame: 20, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Bezier", direction: "InOut" },
        ],
      },
      20
    );
    writeClip({ ...subBase, name: "sub-linear" });
    editClipKeyframes("sub-linear", {
      action: "subdivide_keys",
      startFrame: 10,
      endFrame: 20,
      subdivisions: 1,
      easing: "Linear",
      joints: ["Right Arm"],
    });
    const afterSubLin = readClip("sub-linear")!;
    assert.equal(afterSubLin.tracks["Right Arm"]!.find((k) => k.frame === 10)!.rotTangents, undefined);
    assert.equal(afterSubLin.tracks["Right Arm"]!.find((k) => k.frame === 10)!.posTangents, undefined);

    writeClip({ ...subBase, name: "sub-inherit-bez" });
    editClipKeyframes("sub-inherit-bez", {
      action: "subdivide_keys",
      startFrame: 10,
      endFrame: 20,
      subdivisions: 1,
      joints: ["Right Arm"],
    });
    const afterSubBez = readClip("sub-inherit-bez")!;
    const f10After = afterSubBez.tracks["Right Arm"]!.find((k) => k.frame === 10)!;
    const f10OutRot = f10After.rotTangents?.out?.[0];
    const f10OutPos = f10After.posTangents?.out?.[1];
    assert.ok(f10OutRot && f10OutRot.dt > 0 && f10OutRot.dt < 4);
    assert.ok(Math.abs(f10OutRot.dv / f10OutRot.dt - -15) < 1e-9, "subdivide_keys must preserve initial rot slope");
    assert.ok(f10OutPos && f10OutPos.dt > 0 && f10OutPos.dt < 4);
    assert.ok(Math.abs(f10OutPos.dv / f10OutPos.dt - -0.7 / 4) < 1e-9, "subdivide_keys must preserve initial pos slope");
    for (let f = 10; f <= 20; f += 0.25) {
      const origP = evaluateClipPose(subBase, f)["Right Arm"];
      const postP = evaluateClipPose(afterSubBez, f)["Right Arm"];
      assert.ok(Math.abs(postP.rotDeg[0] - origP.rotDeg[0]) < 1e-9);
      assert.ok(Math.abs(postP.pos[1] - origP.pos[1]) < 1e-9);
    }
  } finally {
    if (prevDir === undefined) delete process.env.ANIM_STUDIO_PROJECTS_DIR;
    else process.env.ANIM_STUDIO_PROJECTS_DIR = prevDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 2) pruneLostBezierSegmentTangents: 2->1 prunes dead handles; 0/1->1 preserves new auto_clamped tangents
  const twoKeys: Keyframe[] = [
    {
      frame: 0,
      pos: [0, 0, 0],
      rotDeg: [0, 0, 0],
      easing: "Linear",
      direction: "Out",
      rotTangents: { mode: "free", out: [{ dt: 4, dv: -60 }, null, null] },
      posTangents: { mode: "free", out: [null, { dt: 4, dv: -0.6 }, null] },
    },
    { frame: 10, pos: [0, 1, 0], rotDeg: [90, 0, 0], easing: "Bezier", direction: "InOut" },
  ];
  const reducedTo1 = pruneLostBezierSegmentTangents(twoKeys, [twoKeys[0]], false, 20, false, 20);
  assert.equal(reducedTo1[0].rotTangents, undefined);
  assert.equal(reducedTo1[0].posTangents, undefined);

  const brandNewSingle: Keyframe[] = [
    {
      frame: 0,
      pos: [0, 0, 0],
      rotDeg: [0, 0, 0],
      easing: "Bezier",
      direction: "InOut",
      rotTangents: { mode: "auto_clamped" },
      posTangents: { mode: "auto_clamped" },
    },
  ];
  assert.deepEqual(pruneLostBezierSegmentTangents([], brandNewSingle, false, 20, false, 20), brandNewSingle);
  assert.deepEqual(pruneLostBezierSegmentTangents(brandNewSingle, brandNewSingle, false, 20, false, 20), brandNewSingle);

  // 3) deleteTrackKeyframes 2->1 and 4->3 cleanup (cannot reactivate if a new Bezier key is added)
  const clip2To1 = makeClip({ "Right Arm": twoKeys }, 20);
  const deleted2To1 = deleteTrackKeyframes(clip2To1, [{ joint: "Right Arm", frame: 10 }]);
  assert.equal(deleted2To1.tracks["Right Arm"]![0].rotTangents, undefined);
  assert.equal(deleted2To1.tracks["Right Arm"]![0].posTangents, undefined);

  const clip4To3 = makeClip(
    {
      "Right Arm": [
        { frame: 0, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        {
          frame: 10,
          pos: [0, 0.5, 0],
          rotDeg: [90, 0, 0],
          easing: "Linear",
          direction: "Out",
          rotTangents: { mode: "free", out: [{ dt: 4, dv: -60 }, null, null] },
          posTangents: { mode: "free", out: [null, { dt: 4, dv: -0.5 }, null] },
        },
        { frame: 20, pos: [0, 1, 0], rotDeg: [0, 0, 0], easing: "Bezier", direction: "InOut" },
        { frame: 30, pos: [0, 0, 0], rotDeg: [10, 0, 0], easing: "Linear", direction: "Out" },
      ],
    },
    30
  );
  const deleted4To3 = deleteTrackKeyframes(clip4To3, [{ joint: "Right Arm", frame: 20 }]);
  assert.equal(deleted4To3.tracks["Right Arm"]![1].rotTangents, undefined);
  assert.equal(deleted4To3.tracks["Right Arm"]![1].posTangents, undefined);

  // 4) moveTrackKeyframes & retimeTrackKeyframes reordering + boundary dead-handle pruning
  const reorderBase = makeClip(
    {
      "Right Arm": [
        { frame: 0, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        {
          frame: 10,
          pos: [0, 0.5, 0],
          rotDeg: [90, 0, 0],
          easing: "Linear",
          direction: "Out",
          rotTangents: { mode: "free", out: [{ dt: 4, dv: -60 }, null, null] },
          posTangents: { mode: "free", out: [null, { dt: 4, dv: -0.5 }, null] },
        },
        {
          frame: 20,
          pos: [0, 1, 0],
          rotDeg: [0, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", in: [{ dt: -3, dv: 20 }, null, null] },
          posTangents: { mode: "free", in: [null, { dt: -3, dv: 0.2 }, null] },
        },
        { frame: 25, pos: [0, 0, 0], rotDeg: [10, 0, 0], easing: "Linear", direction: "Out" },
      ],
    },
    25
  );
  const reordered = moveTrackKeyframes(reorderBase.tracks, [{ joint: "Right Arm", frame: 20 }], -15, 25, false);
  const movedArm = reordered.tracks["Right Arm"]!;
  const kf5 = movedArm.find((k) => k.frame === 5)!;
  const kf10 = movedArm.find((k) => k.frame === 10)!;
  assert.equal(kf10.rotTangents, undefined);
  assert.equal(kf10.posTangents, undefined);
  assert.deepEqual(kf5.rotTangents?.in?.[0], { dt: -3, dv: 20 });
  assert.deepEqual(kf5.posTangents?.in?.[1], { dt: -3, dv: 0.2 });

  // Moving Bezier key with custom `in` to frame 0 (non-looping) prunes dead `in`
  const movedToZero = moveTrackKeyframes(reorderBase.tracks, [{ joint: "Right Arm", frame: 20 }], -20, 25, false);
  assert.equal(movedToZero.tracks["Right Arm"]![0].rotTangents, undefined);
  assert.equal(movedToZero.tracks["Right Arm"]![0].posTangents, undefined);

  // Order-preserving retime preserves valid authored dv while scaling dt proportionally
  const retimed = retimeTrackKeyframes(
    reorderBase.tracks,
    [{ joint: "Right Arm", frame: 20 }],
    10,
    20,
    10,
    15,
    25
  );
  const ret10 = retimed.tracks["Right Arm"]!.find((k) => k.frame === 10)!;
  const ret15 = retimed.tracks["Right Arm"]!.find((k) => k.frame === 15)!;
  assert.deepEqual(ret10.rotTangents?.out?.[0], { dt: 2, dv: -60 });
  assert.deepEqual(ret15.rotTangents?.in?.[0], { dt: -1.5, dv: 20 });
});

test("P0-A.6 (1): moveTrackKeyframes and retimeTrackKeyframes preserve loop-boundary ownership with loop: true", () => {
  const openLoopClip = makeClip(
    {
      "Right Arm": [
        {
          frame: 4,
          pos: [0, 0.2, 0],
          rotDeg: [10, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", in: [{ dt: -2, dv: 18 }, null, null] },
          posTangents: { mode: "free", in: [null, { dt: -2, dv: 0.25 }, null] },
        },
        {
          frame: 16,
          pos: [0, 0.8, 0],
          rotDeg: [80, 0, 0],
          easing: "Linear",
          direction: "Out",
          // Interior [4..16] is Linear (no f16.in/f4.out), while loop-wrap [16..4] is Bezier because f4.easing === "Bezier"
          rotTangents: { mode: "free", out: [{ dt: 3, dv: 35 }, null, null] },
          posTangents: { mode: "free", out: [null, { dt: 2.5, dv: -0.4 }, null] },
        },
      ],
    },
    20,
    true
  );

  // Moving f16 -> f18 with loop=true keeps open loop-wrap [18..4] Bezier so f18.out & f4.in stay active
  const movedOpenLoop = moveTrackKeyframes(
    openLoopClip.tracks,
    [{ joint: "Right Arm", frame: 16 }],
    2,
    openLoopClip.durationFrames,
    false,
    openLoopClip.loop
  );
  const movedTrackOpen = movedOpenLoop.tracks["Right Arm"]!;
  assert.deepEqual(movedTrackOpen[0].rotTangents?.in?.[0], { dt: -2, dv: 18 });
  assert.deepEqual(movedTrackOpen[0].posTangents?.in?.[1], { dt: -2, dv: 0.25 });
  assert.deepEqual(movedTrackOpen[1].rotTangents?.out?.[0], { dt: 3, dv: 35 });
  assert.deepEqual(movedTrackOpen[1].posTangents?.out?.[1], { dt: 2.5, dv: -0.4 });
  assert.equal(getTrackBezierHandleVisibility(movedTrackOpen, 0, true, 20).showIn, true);
  assert.equal(getTrackBezierHandleVisibility(movedTrackOpen, 1, true, 20).showOut, true);

  // Contrast with bug prior to P0-A.6: omitting loop (false) failed to prune newly dormant loop-wrap handles
  // when moving f16 -> f20 closes the open loop seam (whereas loop: true prunes both cleanly)
  const closedNoLoop = moveTrackKeyframes(
    openLoopClip.tracks,
    [{ joint: "Right Arm", frame: 16 }],
    4,
    openLoopClip.durationFrames,
    false,
    false
  );
  assert.deepEqual(closedNoLoop.tracks["Right Arm"]![0].rotTangents?.in?.[0], { dt: -2, dv: 18 });
  assert.deepEqual(closedNoLoop.tracks["Right Arm"]![1].rotTangents?.out?.[0], { dt: 3, dv: 35 });

  // Retiming [4..16] -> [4..18] with loop=true also preserves loop-wrap ownership and visibility
  const retimedOpenLoop = retimeTrackKeyframes(
    openLoopClip.tracks,
    [
      { joint: "Right Arm", frame: 4 },
      { joint: "Right Arm", frame: 16 },
    ],
    4,
    16,
    4,
    18,
    openLoopClip.durationFrames,
    openLoopClip.loop
  );
  const retOpenTrack = retimedOpenLoop.tracks["Right Arm"]!;
  assert.deepEqual(retOpenTrack[0].rotTangents?.in?.[0], { dt: -2, dv: 18 });
  assert.deepEqual(retOpenTrack[1].rotTangents?.out?.[0], { dt: 3, dv: 35 });
  assert.equal(getTrackBezierHandleVisibility(retOpenTrack, 0, true, 20).showIn, true);
  assert.equal(getTrackBezierHandleVisibility(retOpenTrack, 1, true, 20).showOut, true);

  // Moving/retiming f16 -> f20 closes the open loop seam (durationFrames === last.frame) -> wrap [20..4] stops existing,
  // so newly dormant f4.in and f20.out are pruned cleanly under loop=true
  const closedLoopMove = moveTrackKeyframes(
    openLoopClip.tracks,
    [{ joint: "Right Arm", frame: 16 }],
    4,
    openLoopClip.durationFrames,
    false,
    true
  );
  const closedTrack = closedLoopMove.tracks["Right Arm"]!;
  assert.equal(closedTrack[0].rotTangents, undefined);
  assert.equal(closedTrack[1].rotTangents, undefined);
  assert.equal(getTrackBezierHandleVisibility(closedTrack, 0, true, 20).showIn, false);
  assert.equal(getTrackBezierHandleVisibility(closedTrack, 1, true, 20).showOut, false);

  // Duplicated loop seam f20 moved inside (20 -> 18) under loop=true with legacy aligned in-only key gains wrap [18..0] Bezier
  const dupSeamClip = makeClip(
    {
      "Right Arm": [
        {
          frame: 0,
          rotDeg: [0, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", out: [{ dt: 2, dv: 15 }, null, null] },
        },
        {
          frame: 10,
          rotDeg: [60, 0, 0],
          easing: "Bezier",
          direction: "InOut",
        },
        {
          frame: 20,
          rotDeg: [0, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "aligned", in: [{ dt: -3, dv: 22 }, null, null] },
        },
      ],
    },
    20,
    true
  );
  const seamOpened = moveTrackKeyframes(
    dupSeamClip.tracks,
    [{ joint: "Right Arm", frame: 20 }],
    -2,
    dupSeamClip.durationFrames,
    false,
    dupSeamClip.loop
  );
  const seamF18 = seamOpened.tracks["Right Arm"]!.find((k) => k.frame === 18)!;
  assert.equal(getTrackBezierHandleVisibility(seamOpened.tracks["Right Arm"]!, 2, true, 20).showOut, true);
  assert.equal(getKeyframeEffectiveAxisMode(seamF18, "rot", 0), "free");
  assert.deepEqual(seamF18.rotTangents?.in?.[0], { dt: -2.4, dv: 22 });

  // Retiming duplicate seam clip inward [0..20] -> [0..18] keeps wrap ownership and f0.out untouched except dt rescale
  const seamRetimed = retimeTrackKeyframes(
    dupSeamClip.tracks,
    [
      { joint: "Right Arm", frame: 0 },
      { joint: "Right Arm", frame: 10 },
      { joint: "Right Arm", frame: 20 },
    ],
    0,
    20,
    0,
    18,
    dupSeamClip.durationFrames,
    dupSeamClip.loop
  );
  const retSeamF18 = seamRetimed.tracks["Right Arm"]!.find((k) => k.frame === 18)!;
  assert.equal(getKeyframeEffectiveAxisMode(retSeamF18, "rot", 0), "free");
  assert.deepEqual(retSeamF18.rotTangents?.in?.[0], { dt: -2.7, dv: 22 });
  assert.deepEqual(seamRetimed.tracks["Right Arm"]![0].rotTangents?.out?.[0], { dt: 1.8, dv: 15 });
});

test("P0-A.6 (2): pasteTrackKeyframes reconciles tangent ownership while preserving unaffected artistic handles", () => {
  const base = makeClip(
    {
      "Right Arm": [
        { frame: 0, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        {
          frame: 10,
          pos: [0, 1, 0],
          rotDeg: [90, 0, 0],
          easing: "Linear",
          direction: "Out",
          rotTangents: { mode: "free", out: [{ dt: 3, dv: -40 }, null, null] },
          posTangents: { mode: "free", out: [null, { dt: 3, dv: -0.45 }, null] },
        },
        {
          frame: 20,
          pos: [0, 0, 0],
          rotDeg: [10, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", in: [{ dt: -3, dv: 40 }, null, null], out: [{ dt: 2, dv: 15 }, null, null] },
        },
        {
          frame: 30,
          pos: [0, 0.5, 0],
          rotDeg: [45, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", in: [{ dt: -2, dv: -15 }, null, null] },
        },
      ],
    },
    30
  );

  // 1) Pasting a Linear key over f20(Bezier) breaks [10..20] Bezier ownership -> prunes f10.out, preserves unaffected f30.in
  const linearKey: Keyframe = { frame: 0, pos: [0, 0.2, 0], rotDeg: [20, 0, 0], easing: "Linear", direction: "Out" };
  const pastedLinear = pasteTrackKeyframes(base, [{ joint: "Right Arm", dt: 0, kf: linearKey }], 20);
  const armAfterLinear = pastedLinear.clip.tracks["Right Arm"]!;
  assert.equal(armAfterLinear[1].rotTangents, undefined);
  assert.equal(armAfterLinear[1].posTangents, undefined);
  assert.deepEqual(armAfterLinear[3].rotTangents?.in?.[0], { dt: -2, dv: -15 });

  // 2) Pasting a Linear key at f15 splits Bezier [10..20] into Linear [10..15] + Bezier [15..20] -> prunes f10.out, preserves f20.in
  const splitBezClip = makeClip(
    {
      "Right Arm": [
        {
          frame: 10,
          rotDeg: [0, 0, 0],
          easing: "Linear",
          direction: "Out",
          rotTangents: { mode: "free", out: [{ dt: 3, dv: 40 }, null, null] },
        },
        {
          frame: 20,
          rotDeg: [90, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", in: [{ dt: -3, dv: -40 }, null, null] },
        },
      ],
    },
    30
  );
  const pastedSplit = pasteTrackKeyframes(splitBezClip, [{ joint: "Right Arm", dt: 0, kf: linearKey }], 15);
  const splitTrack = pastedSplit.clip.tracks["Right Arm"]!;
  assert.equal(splitTrack[0].rotTangents, undefined);
  assert.deepEqual(splitTrack[2].rotTangents?.in?.[0], { dt: -3, dv: -40 });

  // 3) Pasting a Bezier key carrying both `in` and `out` onto f0 (non-looping) prunes dead `in`, keeps valid `out` + neighbor `in`
  const middleBezKey: Keyframe = {
    frame: 12,
    pos: [0, 0.3, 0],
    rotDeg: [30, 0, 0],
    easing: "Bezier",
    direction: "InOut",
    rotTangents: {
      mode: "aligned",
      in: [{ dt: -2, dv: -25 }, null, null],
      out: [{ dt: 3, dv: 25 }, null, null],
    },
    posTangents: {
      mode: "free",
      in: [null, { dt: -2, dv: -0.2 }, null],
      out: [null, { dt: 2, dv: 0.2 }, null],
    },
  };
  const pasteF0Target = makeClip(
    {
      "Right Arm": [
        { frame: 0, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        {
          frame: 10,
          rotDeg: [80, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", in: [{ dt: -3, dv: -18 }, null, null] },
        },
      ],
    },
    24
  );
  const pastedAtF0 = pasteTrackKeyframes(pasteF0Target, [{ joint: "Right Arm", dt: 0, kf: middleBezKey }], 0);
  const pastedF0 = pastedAtF0.clip.tracks["Right Arm"]![0];
  assert.equal(pastedF0.rotTangents?.in ?? undefined, undefined);
  assert.equal(pastedF0.posTangents?.in ?? undefined, undefined);
  assert.equal(getKeyframeEffectiveAxisMode(pastedF0, "rot", 0), "free");
  assert.deepEqual(pastedF0.rotTangents?.out?.[0], { dt: 3, dv: 25 });
  assert.deepEqual(pastedF0.posTangents?.out?.[1], { dt: 2, dv: 0.2 });
  assert.deepEqual(pastedAtF0.clip.tracks["Right Arm"]![1].rotTangents?.in?.[0], { dt: -3, dv: -18 });

  // 4) Pasting a Bezier key over f20(Linear) after legacy aligned in-only f10 downgrades f10 to free without altering f10.in,
  // and pasting a legacy aligned in-only key into interior [0..20] also downgrades it without altering its `in` handle.
  const alignedTarget = makeClip(
    {
      "Right Arm": [
        { frame: 0, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        {
          frame: 10,
          rotDeg: [50, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "aligned", in: [{ dt: -3, dv: 20 }, null, null] },
        },
        { frame: 20, rotDeg: [10, 0, 0], easing: "Linear", direction: "Out" },
      ],
    },
    24
  );
  const pastedBezOverF20 = pasteTrackKeyframes(
    alignedTarget,
    [{ joint: "Right Arm", dt: 0, kf: { frame: 5, rotDeg: [90, 0, 0], easing: "Bezier", direction: "InOut" } }],
    20
  );
  const sanitizedF10 = pastedBezOverF20.clip.tracks["Right Arm"]!.find((k) => k.frame === 10)!;
  assert.equal(getKeyframeEffectiveAxisMode(sanitizedF10, "rot", 0), "free");
  assert.deepEqual(sanitizedF10.rotTangents?.in?.[0], { dt: -3, dv: 20 });

  const interiorInsert = pasteTrackKeyframes(
    makeClip(
      {
        "Right Arm": [
          { frame: 0, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
          { frame: 20, rotDeg: [80, 0, 0], easing: "Bezier", direction: "InOut" },
        ],
      },
      24
    ),
    [
      {
        joint: "Right Arm",
        dt: 0,
        kf: {
          frame: 0,
          rotDeg: [40, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "aligned", in: [{ dt: -2, dv: 14 }, null, null] },
        },
      },
    ],
    10
  );
  const insertedF10 = interiorInsert.clip.tracks["Right Arm"]!.find((k) => k.frame === 10)!;
  assert.equal(getKeyframeEffectiveAxisMode(insertedF10, "rot", 0), "free");
  assert.deepEqual(insertedF10.rotTangents?.in?.[0], { dt: -2, dv: 14 });

  // 5) Pasting a Bezier key onto an interior frame between existing Bezier neighbors preserves all unaffected handles bit-for-bit
  const preserveTarget = makeClip(
    {
      "Right Arm": [
        {
          frame: 0,
          rotDeg: [0, 0, 0],
          easing: "Linear",
          direction: "Out",
          rotTangents: { mode: "free", out: [{ dt: 2, dv: 15 }, null, null] },
        },
        { frame: 10, rotDeg: [50, 0, 0], easing: "Bezier", direction: "InOut" },
        {
          frame: 20,
          rotDeg: [10, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", in: [{ dt: -3, dv: 30 }, null, null] },
        },
      ],
    },
    24
  );
  const pastedPreserve = pasteTrackKeyframes(preserveTarget, [{ joint: "Right Arm", dt: 0, kf: middleBezKey }], 10);
  const armPreserved = pastedPreserve.clip.tracks["Right Arm"]!;
  assert.deepEqual(armPreserved[0].rotTangents?.out?.[0], { dt: 2, dv: 15 });
  assert.deepEqual(armPreserved[1].rotTangents?.in?.[0], { dt: -2, dv: -25 });
  assert.deepEqual(armPreserved[1].rotTangents?.out?.[0], { dt: 3, dv: 25 });
  assert.deepEqual(armPreserved[2].rotTangents?.in?.[0], { dt: -3, dv: 30 });

  // 6) Pasting in a loop:true clip closes open wrap seam cleanly
  const loopPasteClip = makeClip(
    {
      "Right Arm": [
        {
          frame: 4,
          rotDeg: [10, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", in: [{ dt: -2, dv: 18 }, null, null] },
        },
        { frame: 16, rotDeg: [70, 0, 0], easing: "Linear", direction: "Out" },
      ],
    },
    20,
    true
  );
  const closedByPaste = pasteTrackKeyframes(
    loopPasteClip,
    [
      {
        joint: "Right Arm",
        dt: 0,
        kf: {
          frame: 0,
          rotDeg: [20, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", in: [{ dt: -2, dv: -12 }, null, null], out: [{ dt: 2, dv: 28 }, null, null] },
        },
      },
    ],
    20
  );
  const loopTrackAfterPaste = closedByPaste.clip.tracks["Right Arm"]!;
  assert.equal(loopTrackAfterPaste[0].rotTangents, undefined);
  assert.deepEqual(loopTrackAfterPaste[2].rotTangents?.in?.[0], { dt: -2, dv: -12 });
  assert.equal(loopTrackAfterPaste[2].rotTangents?.out ?? undefined, undefined);
});

test("P0-A.6 (3): batchUpdateStoredClip strips NaN/Infinity tangents while preserving finite handles across axes and segments", () => {
  const prevDir = process.env.ANIM_STUDIO_PROJECTS_DIR;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "anim-studio-p0a6-nonfinite-"));
  process.env.ANIM_STUDIO_PROJECTS_DIR = tmpDir;
  try {
    const clipName = "nonfinite-batch-clip";
    const baseClip = makeClip(
      {
        "Right Arm": [
          {
            frame: 0,
            pos: [0, 0, 0],
            rotDeg: [0, 0, 0],
            easing: "Linear",
            direction: "Out",
          },
          {
            frame: 10,
            pos: [0, 1, 0],
            rotDeg: [60, 20, -10],
            easing: "Bezier",
            direction: "InOut",
            rotTangents: { mode: "free", in: [{ dt: -3, dv: 20 }, null, null] },
            posTangents: { mode: "free", in: [{ dt: -2, dv: 0.3 }, null, null] },
          },
        ],
      },
      20
    );
    writeClip({ ...baseClip, name: clipName });

    // Merge update with NaN / +Infinity / -Infinity on some slots and valid finite handles on sibling axes
    batchUpdateStoredClip(clipName, {
      tracks: {
        "Right Arm": [
          {
            frame: 0,
            pos: [0, 0, 0],
            rotDeg: [0, 0, 0],
            easing: "Linear",
            direction: "Out",
            rotTangents: {
              mode: "free",
              out: [{ dt: Number.NaN, dv: 15 }, { dt: 4, dv: -25 }, { dt: 3, dv: Number.POSITIVE_INFINITY }],
            },
            posTangents: {
              mode: "free",
              out: [{ dt: 2, dv: Number.NEGATIVE_INFINITY }, { dt: 1.5, dv: 0.4 }, null],
            },
          },
        ],
      },
    });

    const merged = readClip(clipName)!;
    const arm0 = merged.tracks["Right Arm"]![0];
    const arm10 = merged.tracks["Right Arm"]![1];
    assert.equal(arm0.rotTangents?.out?.[0], null);
    assert.deepEqual(arm0.rotTangents?.out?.[1], { dt: 4, dv: -25 });
    assert.equal(arm0.rotTangents?.out?.[2], null);
    assert.equal(arm0.posTangents?.out?.[0], null);
    assert.deepEqual(arm0.posTangents?.out?.[1], { dt: 1.5, dv: 0.4 });
    assert.deepEqual(arm10.rotTangents?.in?.[0], { dt: -3, dv: 20 });
    assert.deepEqual(arm10.posTangents?.in?.[0], { dt: -2, dv: 0.3 });

    // All-invalid tuple omits the `out` property cleanly without writing `"dt": null` to disk JSON
    batchUpdateStoredClip(clipName, {
      tracks: {
        "Left Arm": [
          {
            frame: 0,
            rotDeg: [0, 0, 0],
            easing: "Linear",
            direction: "Out",
            rotTangents: { mode: "free", out: [{ dt: Number.NaN, dv: Number.POSITIVE_INFINITY }, null, null] },
          },
          { frame: 10, rotDeg: [45, 0, 0], easing: "Bezier", direction: "InOut" },
        ],
      },
    });
    const afterAllInvalid = readClip(clipName)!;
    assert.equal(afterAllInvalid.tracks["Left Arm"]![0].rotTangents?.out, undefined);

    // replaceTracks: true must also strip non-finite handles while keeping opposing-side & sibling finite handles intact
    batchUpdateStoredClip(clipName, {
      replaceTracks: true,
      tracks: {
        "Right Arm": [
          {
            frame: 0,
            pos: [0, 0, 0],
            rotDeg: [0, 0, 0],
            easing: "Linear",
            direction: "Out",
            rotTangents: { mode: "free", out: [{ dt: 3, dv: 22 }, null, null] },
          },
          {
            frame: 10,
            pos: [0, 1, 0],
            rotDeg: [60, 0, 0],
            easing: "Bezier",
            direction: "InOut",
            rotTangents: {
              mode: "free",
              in: [{ dt: -3, dv: 18 }, null, null],
              out: [{ dt: Number.NaN, dv: 12 }, { dt: 2, dv: -14 }, null],
            },
            posTangents: {
              mode: "free",
              in: [{ dt: -2, dv: 0.25 }, { dt: Number.NEGATIVE_INFINITY, dv: 0.1 }, null],
              out: [{ dt: 2, dv: 0.35 }, null, { dt: Number.NaN, dv: Number.NaN }],
            },
          },
          {
            frame: 20,
            pos: [0, 0, 0],
            rotDeg: [0, 0, 0],
            easing: "Bezier",
            direction: "InOut",
          },
        ],
      },
    });

    const replaced = readClip(clipName)!;
    const rep0 = replaced.tracks["Right Arm"]![0];
    const rep10 = replaced.tracks["Right Arm"]![1];
    assert.deepEqual(rep0.rotTangents?.out?.[0], { dt: 3, dv: 22 });
    assert.deepEqual(rep10.rotTangents?.in?.[0], { dt: -3, dv: 18 });
    assert.equal(rep10.rotTangents?.out?.[0], null);
    assert.deepEqual(rep10.rotTangents?.out?.[1], { dt: 2, dv: -14 });
    assert.deepEqual(rep10.posTangents?.in?.[0], { dt: -2, dv: 0.25 });
    assert.equal(rep10.posTangents?.in?.[1], null);
    assert.deepEqual(rep10.posTangents?.out?.[0], { dt: 2, dv: 0.35 });
    assert.equal(rep10.posTangents?.out?.[2], null);

    // Assert persisted disk JSON has zero NaN/Infinity/null dt/dv entries
    const findMoonFiles = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...findMoonFiles(full));
        else if (entry.name.endsWith(".moonanim.json")) out.push(full);
      }
      return out;
    };
    const rawDiskText = fs.readFileSync(findMoonFiles(tmpDir).find((f) => f.endsWith(`${clipName}.moonanim.json`))!, "utf8");
    const parsedDisk = JSON.parse(rawDiskText) as RigClip;
    for (const kf of parsedDisk.tracks["Right Arm"] ?? []) {
      for (const chan of [kf.rotTangents, kf.posTangents]) {
        if (!chan) continue;
        for (const tuple of [chan.in, chan.out]) {
          if (!tuple) continue;
          for (const h of tuple) {
            if (h !== null) {
              assert.ok(typeof h.dt === "number" && Number.isFinite(h.dt));
              assert.ok(typeof h.dv === "number" && Number.isFinite(h.dv));
            }
          }
        }
      }
    }
  } finally {
    if (prevDir === undefined) delete process.env.ANIM_STUDIO_PROJECTS_DIR;
    else process.env.ANIM_STUDIO_PROJECTS_DIR = prevDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("P0-A (Area 1): resizeClipDuration reconciles multi-track tangents on loop shrink, non-loop shrink, and re-extension without hurting interior curves", () => {
  const baseLoop = makeClip(
    {
      "Right Arm": [
        {
          frame: 0,
          pos: [0, 0, 0],
          rotDeg: [0, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: {
            mode: "free",
            in: [{ dt: -2, dv: -35 }, null, null],
            out: [{ dt: 3, dv: 24 }, null, null],
          },
          posTangents: {
            mode: "free",
            in: [null, { dt: -2, dv: -0.3 }, null],
            out: [null, { dt: 3, dv: 0.25 }, null],
          },
        },
        {
          frame: 10,
          pos: [0, 0.6, 0],
          rotDeg: [60, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: {
            mode: "free",
            in: [{ dt: -3, dv: -22 }, null, null],
            out: [{ dt: 3, dv: 18 }, null, null],
          },
          posTangents: {
            mode: "free",
            in: [null, { dt: -3, dv: -0.2 }, null],
            out: [null, { dt: 3, dv: 0.15 }, null],
          },
        },
        {
          frame: 20,
          pos: [0, 0.1, 0],
          rotDeg: [15, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          // At dur=30 loop wrap [20..0] is active (`out` belongs to wrap), while [10..20] uses `in`.
          rotTangents: {
            mode: "free",
            in: [{ dt: -2, dv: 12 }, null, null],
            out: [{ dt: 3, dv: -45 }, null, null],
          },
          posTangents: {
            mode: "free",
            in: [null, { dt: -2, dv: 0.12 }, null],
            out: [null, { dt: 3, dv: -0.35 }, null],
          },
        },
      ],
      "Left Arm": [
        {
          frame: 0,
          rotDeg: [5, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", in: [{ dt: -2, dv: 40 }, null, null], out: [{ dt: 2, dv: -12 }, null, null] },
        },
        {
          frame: 20,
          rotDeg: [-30, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", in: [{ dt: -3, dv: 10 }, null, null], out: [{ dt: 3, dv: -32 }, null, null] },
        },
      ],
    },
    30,
    true
  );

  // 1) Duration shrink 30 -> 20 with loop: true closes open wrap seam across every track
  const shrunkLoop = resizeClipDuration(baseLoop, 20);
  assert.equal(shrunkLoop.durationFrames, 20);
  const rShrunk = shrunkLoop.tracks["Right Arm"]!;
  const lShrunk = shrunkLoop.tracks["Left Arm"]!;
  // Dormant wrap handles pruned on both tracks
  assert.equal(rShrunk[0].rotTangents?.in ?? undefined, undefined);
  assert.equal(rShrunk[0].posTangents?.in ?? undefined, undefined);
  assert.equal(rShrunk[2].rotTangents?.out ?? undefined, undefined);
  assert.equal(rShrunk[2].posTangents?.out ?? undefined, undefined);
  assert.equal(lShrunk[0].rotTangents?.in ?? undefined, undefined);
  assert.equal(lShrunk[1].rotTangents?.out ?? undefined, undefined);
  // Interior Bezier handles & subframe evaluation remain identical
  assert.deepEqual(rShrunk[0].rotTangents?.out?.[0], { dt: 3, dv: 24 });
  assert.deepEqual(rShrunk[1].rotTangents?.in?.[0], { dt: -3, dv: -22 });
  assert.deepEqual(rShrunk[2].rotTangents?.in?.[0], { dt: -2, dv: 12 });
  for (const sf of [3.5, 5, 7.5, 13.5, 17.5]) {
    assert.ok(
      Math.abs(evaluateClipPose(shrunkLoop, sf)["Right Arm"].rotDeg[0] - evaluateClipPose(baseLoop, sf)["Right Arm"].rotDeg[0]) < 1e-6
    );
    assert.ok(
      Math.abs(evaluateClipPose(shrunkLoop, sf)["Right Arm"].pos[1] - evaluateClipPose(baseLoop, sf)["Right Arm"].pos[1]) < 1e-6
    );
  }

  // 2) Re-extending 20 -> 30 must evaluate clean auto_clamped on [20..0], NOT reactivate pruned wrap handles
  const reExtended = resizeClipDuration(shrunkLoop, 30);
  const cleanWrapRef = makeClip(
    {
      "Right Arm": [
        {
          frame: 0,
          pos: [0, 0, 0],
          rotDeg: [0, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", out: [{ dt: 3, dv: 24 }, null, null] },
          posTangents: { mode: "free", out: [null, { dt: 3, dv: 0.25 }, null] },
        },
        {
          frame: 10,
          pos: [0, 0.6, 0],
          rotDeg: [60, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", in: [{ dt: -3, dv: -22 }, null, null], out: [{ dt: 3, dv: 18 }, null, null] },
          posTangents: { mode: "free", in: [null, { dt: -3, dv: -0.2 }, null], out: [null, { dt: 3, dv: 0.15 }, null] },
        },
        {
          frame: 20,
          pos: [0, 0.1, 0],
          rotDeg: [15, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", in: [{ dt: -2, dv: 12 }, null, null] },
          posTangents: { mode: "free", in: [null, { dt: -2, dv: 0.12 }, null] },
        },
      ],
    },
    30,
    true
  );
  assert.ok(
    Math.abs(evaluateClipPose(reExtended, 25)["Right Arm"].rotDeg[0] - evaluateClipPose(cleanWrapRef, 25)["Right Arm"].rotDeg[0]) < 1e-6
  );
  assert.ok(
    Math.abs(evaluateClipPose(reExtended, 25)["Right Arm"].pos[1] - evaluateClipPose(cleanWrapRef, 25)["Right Arm"].pos[1]) < 1e-6
  );
  assert.notEqual(
    Math.abs(evaluateClipPose(reExtended, 25)["Right Arm"].rotDeg[0] - evaluateClipPose(baseLoop, 25)["Right Arm"].rotDeg[0]),
    0
  );

  // Legacy aligned out-only at f0 gaining wrap `in` when extending 20 -> 30 under loop:true downgrades to `free` without altering out
  const alignedClosed = makeClip(
    {
      "Right Arm": [
        {
          frame: 0,
          rotDeg: [0, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "aligned", out: [{ dt: 3, dv: 24 }, null, null] },
        },
        { frame: 20, rotDeg: [40, 0, 0], easing: "Bezier", direction: "InOut" },
      ],
    },
    20,
    true
  );
  const alignedExtended = resizeClipDuration(alignedClosed, 30);
  const armExt0 = alignedExtended.tracks["Right Arm"]![0];
  assert.equal(getKeyframeEffectiveAxisMode(armExt0, "rot", 0), "free");
  assert.deepEqual(armExt0.rotTangents?.out?.[0], { dt: 3, dv: 24 });

  // 3) Duration shrink with loop: false followed by extension preserves all interior Bezier curves & handles bit-for-bit
  const nonLoopBase = makeClip(
    {
      "Right Arm": [
        {
          frame: 0,
          pos: [0, 0, 0],
          rotDeg: [0, 0, 0],
          easing: "Linear",
          direction: "Out",
          rotTangents: { mode: "free", out: [{ dt: 3, dv: 28 }, null, null] },
          posTangents: { mode: "free", out: [null, { dt: 3, dv: 0.3 }, null] },
        },
        {
          frame: 10,
          pos: [0, 0.7, 0],
          rotDeg: [70, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", in: [{ dt: -3, dv: -25 }, null, null], out: [{ dt: 2, dv: 15 }, null, null] },
          posTangents: { mode: "free", in: [null, { dt: -3, dv: -0.25 }, null], out: [null, { dt: 2, dv: 0.1 }, null] },
        },
        {
          frame: 20,
          pos: [0, 0.2, 0],
          rotDeg: [20, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", in: [{ dt: -2, dv: 14 }, null, null] },
        },
      ],
    },
    30,
    false
  );
  const nonLoopShrunk = resizeClipDuration(nonLoopBase, 20);
  const nonLoopBack = resizeClipDuration(nonLoopShrunk, 30);
  assert.deepEqual(nonLoopShrunk.tracks["Right Arm"], nonLoopBase.tracks["Right Arm"]);
  assert.deepEqual(nonLoopBack.tracks["Right Arm"], nonLoopBase.tracks["Right Arm"]);
  for (const sf of [3.5, 12.5, 16.5]) {
    assert.ok(
      Math.abs(evaluateClipPose(nonLoopBack, sf)["Right Arm"].rotDeg[0] - evaluateClipPose(nonLoopBase, sf)["Right Arm"].rotDeg[0]) < 1e-6
    );
    assert.ok(
      Math.abs(evaluateClipPose(nonLoopBack, sf)["Right Arm"].pos[1] - evaluateClipPose(nonLoopBase, sf)["Right Arm"].pos[1]) < 1e-6
    );
  }
});

test("P0-A (Area 2): setClipLoop reconciles wrap tangents across deactivation, reactivation, legacy aligned, and duplicated endpoints", () => {
  // 1) Open loop clip [f4, f16] dur=20: loop deactivation true -> false prunes wrap handles while keeping interior [4..16] intact
  const openLoop = makeClip(
    {
      "Right Arm": [
        {
          frame: 4,
          pos: [0, 0.1, 0],
          rotDeg: [10, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: {
            mode: "free",
            in: [{ dt: -2, dv: -30 }, null, null],
            out: [{ dt: 3, dv: 22 }, null, null],
          },
          posTangents: {
            mode: "free",
            in: [null, { dt: -2, dv: -0.25 }, null],
            out: [null, { dt: 3, dv: 0.2 }, null],
          },
        },
        {
          frame: 16,
          pos: [0, 0.9, 0],
          rotDeg: [90, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: {
            mode: "free",
            in: [{ dt: -3, dv: -20 }, null, null],
            out: [{ dt: 3, dv: 40 }, null, null],
          },
          posTangents: {
            mode: "free",
            in: [null, { dt: -3, dv: -0.18 }, null],
            out: [null, { dt: 3, dv: 0.35 }, null],
          },
        },
      ],
    },
    20,
    true
  );

  const deactivated = setClipLoop(openLoop, false);
  const armOff = deactivated.tracks["Right Arm"]!;
  assert.equal(armOff[0].rotTangents?.in ?? undefined, undefined);
  assert.equal(armOff[0].posTangents?.in ?? undefined, undefined);
  assert.equal(armOff[1].rotTangents?.out ?? undefined, undefined);
  assert.equal(armOff[1].posTangents?.out ?? undefined, undefined);
  assert.deepEqual(armOff[0].rotTangents?.out?.[0], { dt: 3, dv: 22 });
  assert.deepEqual(armOff[1].rotTangents?.in?.[0], { dt: -3, dv: -20 });
  for (const sf of [6.5, 10, 13.5]) {
    assert.ok(
      Math.abs(evaluateClipPose(deactivated, sf)["Right Arm"].rotDeg[0] - evaluateClipPose(openLoop, sf)["Right Arm"].rotDeg[0]) < 1e-6
    );
    assert.ok(
      Math.abs(evaluateClipPose(deactivated, sf)["Right Arm"].pos[1] - evaluateClipPose(openLoop, sf)["Right Arm"].pos[1]) < 1e-6
    );
  }

  // Re-activating loop must evaluate clean auto_clamped on wrap [16..4], NOT resurrect stale wrap handles
  const reactivated = setClipLoop(deactivated, true);
  assert.notEqual(
    Math.abs(evaluateClipPose(reactivated, 18)["Right Arm"].rotDeg[0] - evaluateClipPose(openLoop, 18)["Right Arm"].rotDeg[0]),
    0
  );

  // 2) Loop activation false -> true on open-loop clip with legacy one-sided aligned keys downgrades cleanly
  const nonLoopAligned = makeClip(
    {
      "Right Arm": [
        {
          frame: 4,
          rotDeg: [10, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "aligned", out: [{ dt: 3, dv: 25 }, null, null] },
        },
        {
          frame: 16,
          rotDeg: [90, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "aligned", in: [{ dt: -3, dv: -25 }, null, null] },
        },
      ],
    },
    20,
    false
  );
  const activatedAligned = setClipLoop(nonLoopAligned, true);
  const actArm = activatedAligned.tracks["Right Arm"]!;
  assert.equal(getKeyframeEffectiveAxisMode(actArm[0], "rot", 0), "free");
  assert.equal(getKeyframeEffectiveAxisMode(actArm[1], "rot", 0), "free");
  assert.deepEqual(actArm[0].rotTangents?.out?.[0], { dt: 3, dv: 25 });
  assert.deepEqual(actArm[1].rotTangents?.in?.[0], { dt: -3, dv: -25 });
  for (const sf of [7.5, 12.5]) {
    assert.ok(
      Math.abs(evaluateClipPose(activatedAligned, sf)["Right Arm"].rotDeg[0] - evaluateClipPose(nonLoopAligned, sf)["Right Arm"].rotDeg[0]) < 1e-6
    );
  }

  // 3) Duplicated seam [f0, f10, f20] dur=20 preserves all authored handles across false -> true -> false
  const dupSeam = makeClip(
    {
      "Right Arm": [
        {
          frame: 0,
          rotDeg: [0, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", out: [{ dt: 2, dv: 16 }, null, null] },
        },
        {
          frame: 10,
          rotDeg: [60, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", in: [{ dt: -2, dv: -18 }, null, null], out: [{ dt: 2, dv: 18 }, null, null] },
        },
        {
          frame: 20,
          rotDeg: [0, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", in: [{ dt: -2, dv: -16 }, null, null] },
        },
      ],
    },
    20,
    false
  );
  const dupOn = setClipLoop(dupSeam, true);
  const dupOff = setClipLoop(dupOn, false);
  assert.deepEqual(dupOn.tracks["Right Arm"], dupSeam.tracks["Right Arm"]);
  assert.deepEqual(dupOff.tracks["Right Arm"], dupSeam.tracks["Right Arm"]);
  for (const sf of [3.5, 14.5]) {
    assert.ok(
      Math.abs(evaluateClipPose(dupOn, sf)["Right Arm"].rotDeg[0] - evaluateClipPose(dupSeam, sf)["Right Arm"].rotDeg[0]) < 1e-6
    );
  }
});

test("P0-A (Area 3): scaleClipDuration preserves normalized Bezier evaluation, prunes collisions & closed loops, and strips non-finite tangents", () => {
  // 1) Proportional scaling (20 -> 40) preserves custom rot + pos Bezier trajectory at identical normalized timestamps
  const artistClip = makeClip(
    {
      "Right Arm": [
        {
          frame: 0,
          pos: [0, 0, 0],
          rotDeg: [0, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: {
            mode: "free",
            out: [{ dt: 3, dv: 45 }, { dt: 2, dv: -15 }, null],
          },
          posTangents: {
            mode: "free",
            out: [null, { dt: 3, dv: 0.45 }, null],
          },
        },
        {
          frame: 20,
          pos: [0, 1, 0],
          rotDeg: [90, 30, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: {
            mode: "free",
            in: [{ dt: -4, dv: 25 }, { dt: -3, dv: 10 }, null],
          },
          posTangents: {
            mode: "free",
            in: [null, { dt: -4, dv: -0.2 }, null],
          },
        },
      ],
    },
    20,
    false
  );
  const doubled = scaleClipDuration(artistClip, 40);
  assert.equal(doubled.durationFrames, 40);
  assert.deepEqual(doubled.tracks["Right Arm"]![0].rotTangents?.out?.[0], { dt: 6, dv: 45 });
  assert.deepEqual(doubled.tracks["Right Arm"]![0].posTangents?.out?.[1], { dt: 6, dv: 0.45 });
  assert.deepEqual(doubled.tracks["Right Arm"]![1].rotTangents?.in?.[0], { dt: -8, dv: 25 });
  for (const u of [0.15, 0.35, 0.65, 0.85]) {
    const pOrig = evaluateClipPose(artistClip, u * 20)["Right Arm"];
    const pScaled = evaluateClipPose(doubled, u * 40)["Right Arm"];
    assert.ok(Math.abs(pScaled.rotDeg[0] - pOrig.rotDeg[0]) < 1e-3);
    assert.ok(Math.abs(pScaled.rotDeg[1] - pOrig.rotDeg[1]) < 1e-3);
    assert.ok(Math.abs(pScaled.pos[1] - pOrig.pos[1]) < 1e-4);
  }

  // 2) Collision shrink (30 -> 6): f2(Bezier) collides into f0(Linear, out) leaving f0 -> f1(Linear), so f0.out must be pruned
  const collisionClip = makeClip(
    {
      "Right Arm": [
        {
          frame: 0,
          pos: [0, 0, 0],
          rotDeg: [0, 0, 0],
          easing: "Linear",
          direction: "Out",
          rotTangents: { mode: "free", out: [{ dt: 1, dv: 35 }, null, null] },
          posTangents: { mode: "free", out: [null, { dt: 1, dv: 0.35 }, null] },
        },
        { frame: 2, pos: [0, 0.4, 0], rotDeg: [40, 0, 0], easing: "Bezier", direction: "InOut" },
        { frame: 6, pos: [0, 0.6, 0], rotDeg: [60, 0, 0], easing: "Linear", direction: "Out" },
      ],
    },
    30,
    false
  );
  const collided = scaleClipDuration(collisionClip, 6);
  const cArm = collided.tracks["Right Arm"]!;
  assert.deepEqual(cArm.map((k) => k.frame), [0, 1]);
  assert.equal(cArm[0].rotTangents, undefined);
  assert.equal(cArm[0].posTangents, undefined);

  // 3) 2 -> 1 frame-collision shrink prunes dead handle on the surviving key
  const twoToOneClip = makeClip(
    {
      "Right Arm": [
        {
          frame: 10,
          rotDeg: [10, 0, 0],
          easing: "Linear",
          direction: "Out",
          rotTangents: { mode: "free", out: [{ dt: 2, dv: 20 }, null, null] },
        },
        {
          frame: 11,
          rotDeg: [50, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", in: [{ dt: -2, dv: -20 }, null, null] },
        },
      ],
    },
    30,
    false
  );
  const collapsed = scaleClipDuration(twoToOneClip, 6);
  assert.equal(collapsed.tracks["Right Arm"]!.length, 1);
  assert.equal(collapsed.tracks["Right Arm"]![0].rotTangents, undefined);

  // 4) Open loop -> closed seam on shrink (20 -> 10) prunes f10.out and f1.in while preserving interior handles
  const loopShrinkClose = makeClip(
    {
      "Right Arm": [
        {
          frame: 1,
          rotDeg: [10, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: {
            mode: "free",
            in: [{ dt: -2, dv: -18 }, null, null],
            out: [{ dt: 3, dv: 20 }, null, null],
          },
        },
        {
          frame: 10,
          rotDeg: [60, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", in: [{ dt: -3, dv: -24 }, null, null] },
        },
        {
          frame: 19,
          rotDeg: [30, 0, 0],
          easing: "Linear",
          direction: "Out",
          rotTangents: { mode: "free", out: [{ dt: 2, dv: 15 }, null, null] },
        },
      ],
    },
    20,
    true
  );
  const scaledClosed = scaleClipDuration(loopShrinkClose, 10);
  const scArm = scaledClosed.tracks["Right Arm"]!;
  assert.deepEqual(scArm.map((k) => k.frame), [1, 5, 10]);
  assert.equal(scArm[0].rotTangents?.in ?? undefined, undefined);
  assert.deepEqual(scArm[0].rotTangents?.out?.[0], { dt: 1.5, dv: 20 });
  assert.deepEqual(scArm[1].rotTangents?.in?.[0], { dt: -1.5, dv: -24 });
  assert.equal(scArm[2].rotTangents, undefined);

  // 5) Non-finite handles stripped & tiny finite dt clamped to >= 0.01 (never 0)
  const nanTiny = makeClip(
    {
      "Right Arm": [
        {
          frame: 0,
          rotDeg: [0, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: {
            mode: "free",
            out: [{ dt: Number.NaN, dv: 10 }, { dt: 0.05, dv: 18 }, null],
          },
        },
        {
          frame: 60,
          rotDeg: [90, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: {
            mode: "free",
            in: [{ dt: -0.05, dv: -12 }, { dt: -2, dv: Number.POSITIVE_INFINITY }, null],
          },
        },
      ],
    },
    60,
    false
  );
  const tinyScaled = scaleClipDuration(nanTiny, 6);
  const tsArm = tinyScaled.tracks["Right Arm"]!;
  assert.equal(tsArm[0].rotTangents?.out?.[0], null);
  assert.deepEqual(tsArm[0].rotTangents?.out?.[1], { dt: 0.01, dv: 18 });
  assert.deepEqual(tsArm[1].rotTangents?.in?.[0], { dt: -0.01, dv: -12 });
  assert.equal(tsArm[1].rotTangents?.in?.[1], null);
});

test("P0-A (Area 4): simplifyTrackToBezier respects tolerance, preserves unrelated segments & custom handles, and honors open loops", () => {
  // 1) Dense 11-key linear ramp (0..100 deg, 0..1 posY) must stay within rotTolDeg=2.2 & posTol=0.025 at EVERY integer frame
  const denseLinear: Keyframe[] = Array.from({ length: 11 }, (_, f) => ({
    frame: f,
    pos: [0, f * 0.1, 0],
    rotDeg: [f * 10, 0, 0],
    easing: "Linear",
    direction: "Out",
  }));
  const denseSimplified = simplifyTrackToBezier(denseLinear, 2.2, 0.025);
  assert.ok(denseSimplified.length < denseLinear.length, `Expected compression < 11, got ${denseSimplified.length}`);
  for (let f = 0; f <= 10; f++) {
    const orig = sampleTrackAtFrame(denseLinear, f, 10, false);
    const simp = sampleTrackAtFrame(denseSimplified, f, 10, false);
    assert.ok(Math.abs(simp.rotDeg[0] - orig.rotDeg[0]) <= 2.2 + 1e-4, `rot error exceeded @ f${f}`);
    assert.ok(Math.abs(simp.pos[1] - orig.pos[1]) <= 0.025 + 1e-5, `pos error exceeded @ f${f}`);
  }

  // 2) Sparse 2-key linear ramp must NOT be degraded into an S-curve with 9.6 deg error
  const twoKeyLinear: Keyframe[] = [
    { frame: 0, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
    { frame: 10, pos: [0, 1, 0], rotDeg: [100, 0, 0], easing: "Linear", direction: "Out" },
  ];
  const twoSimp = simplifyTrackToBezier(twoKeyLinear, 2.2, 0.025);
  for (const sf of [2, 2.5, 5, 7.5, 8]) {
    assert.ok(Math.abs(sampleTrackAtFrame(twoSimp, sf, 10, false).rotDeg[0] - sf * 10) <= 2.2);
    assert.ok(Math.abs(sampleTrackAtFrame(twoSimp, sf, 10, false).pos[1] - sf * 0.1) <= 0.025);
  }

  // 3) Mixed track: custom Bezier [0..10], Constant hold [10..20], dense Linear [20..40], custom curved Bezier [40..50]
  const mixedOrig: Keyframe[] = [
    {
      frame: 0,
      pos: [0, 0, 0],
      rotDeg: [0, 0, 0],
      easing: "Bezier",
      direction: "InOut",
      rotTangents: { mode: "free", out: [{ dt: 4, dv: 55 }, null, null] },
    },
    {
      frame: 10,
      pos: [0, 0.5, 0],
      rotDeg: [70, 0, 0],
      easing: "Bezier",
      direction: "InOut",
      rotTangents: { mode: "free", in: [{ dt: -3, dv: 25 }, null, null] },
    },
    { frame: 20, pos: [0, 0.5, 0], rotDeg: [70, 0, 0], easing: "Constant", direction: "Out" },
    ...Array.from({ length: 19 }, (_, idx) => {
      const f = 21 + idx;
      const u = (f - 20) / 20;
      const s = u * u * (3 - 2 * u);
      return {
        frame: f,
        pos: [0, 0.5 + 0.5 * s, 0] as [number, number, number],
        rotDeg: [70 - 50 * s, 0, 0] as [number, number, number],
        easing: "Linear" as const,
        direction: "Out" as const,
      };
    }),
    {
      frame: 40,
      pos: [0, 1, 0],
      rotDeg: [20, 0, 0],
      easing: "Linear",
      direction: "Out",
      rotTangents: { mode: "free", out: [{ dt: 3, dv: -35 }, null, null] },
    },
    {
      frame: 50,
      pos: [0.3, 0.2, 0],
      rotDeg: [-40, 0, 0],
      easing: "Bezier",
      direction: "InOut",
      pathMode: "curved",
      rotTangents: { mode: "free", in: [{ dt: -3, dv: 40 }, null, null] },
    },
  ];
  const mixedSimp = simplifyTrackToBezier(mixedOrig, 2.2, 0.025);
  // Dense [20..40] compressed cleanly (orig had 25 keys total)
  assert.ok(mixedSimp.length < mixedOrig.length);
  // Unrelated segments [0..10], [10..20], and [40..50] match exact subframe evaluation (0.000 drift)
  for (const sf of [2.5, 5, 7.5, 12.5, 15, 19.5, 42.5, 45, 47.5]) {
    const a = sampleTrackAtFrame(mixedOrig, sf, 50, false);
    const b = sampleTrackAtFrame(mixedSimp, sf, 50, false);
    assert.ok(Math.abs(a.rotDeg[0] - b.rotDeg[0]) < 1e-6, `unrelated rot drift @ f${sf}`);
    assert.ok(Math.abs(a.pos[0] - b.pos[0]) < 1e-6 && Math.abs(a.pos[1] - b.pos[1]) < 1e-6);
  }
  const s0 = mixedSimp.find((k) => k.frame === 0)!;
  const s10 = mixedSimp.find((k) => k.frame === 10)!;
  const s20 = mixedSimp.find((k) => k.frame === 20)!;
  const s40 = mixedSimp.find((k) => k.frame === 40)!;
  const s50 = mixedSimp.find((k) => k.frame === 50)!;
  assert.deepEqual(s0.rotTangents?.out?.[0], { dt: 4, dv: 55 });
  assert.deepEqual(s10.rotTangents?.in?.[0], { dt: -3, dv: 25 });
  assert.equal(s20.easing, "Constant");
  assert.deepEqual(s40.rotTangents?.out?.[0], { dt: 3, dv: -35 });
  assert.equal(s50.pathMode, "curved");
  assert.deepEqual(s50.rotTangents?.in?.[0], { dt: -3, dv: 40 });
  // Simplified [20..40] respects tolerance at every frame
  for (let f = 20; f <= 40; f++) {
    const a = sampleTrackAtFrame(mixedOrig, f, 50, false);
    const b = sampleTrackAtFrame(mixedSimp, f, 50, false);
    assert.ok(Math.abs(a.rotDeg[0] - b.rotDeg[0]) <= 2.2 + 1e-4, `simplified run rot drift @ f${f}`);
    assert.ok(Math.abs(a.pos[1] - b.pos[1]) <= 0.025 + 1e-5, `simplified run pos drift @ f${f}`);
  }

  // 4) Open loop track preserves f0.easing so loop wrap [20..0] is NOT converted to Bezier
  const openLoopDense: Keyframe[] = Array.from({ length: 11 }, (_, idx) => ({
    frame: idx * 2,
    rotDeg: [Math.round(Math.sin((idx / 10) * Math.PI) * 50), 0, 0],
    easing: "Linear",
    direction: "Out",
  }));
  const openLoopSimp = simplifyTrackToBezier(openLoopDense, 2.2, 0.025, { loop: true, durationFrames: 30 });
  assert.equal(openLoopSimp[0].easing, "Linear");
  for (const sf of [22, 25, 28]) {
    assert.ok(
      Math.abs(
        sampleTrackAtFrame(openLoopSimp, sf, 30, true).rotDeg[0] -
          sampleTrackAtFrame(openLoopDense, sf, 30, true).rotDeg[0]
      ) < 1e-5
    );
  }

  // 5) Single-key deep-clone & 2-key custom Bezier preservation + +-180 wrap & pos-only consistency
  const singleKey: Keyframe[] = [{ frame: 5, pos: [0, 0.5, 0], rotDeg: [20, 0, 0], easing: "Linear", direction: "Out" }];
  const singleOut = simplifyTrackToBezier(singleKey);
  assert.equal(singleOut.length, 1);
  assert.equal(singleOut[0].rotTangents, undefined);
  assert.notEqual(singleOut[0].rotDeg, singleKey[0].rotDeg);

  const customPair: Keyframe[] = [
    {
      frame: 0,
      pos: [0, 0, 0],
      rotDeg: [0, 0, 0],
      easing: "Bezier",
      direction: "InOut",
      rotTangents: { mode: "free", out: [{ dt: 3, dv: 60 }, null, null] },
      posTangents: { mode: "free", out: [null, { dt: 3, dv: 0.6 }, null] },
    },
    {
      frame: 12,
      pos: [0, 1, 0],
      rotDeg: [80, 0, 0],
      easing: "Bezier",
      direction: "InOut",
      rotTangents: { mode: "free", in: [{ dt: -3, dv: -45 }, null, null] },
      posTangents: { mode: "free", in: [null, { dt: -3, dv: -0.4 }, null] },
    },
  ];
  const pairOut = simplifyTrackToBezier(customPair);
  assert.deepEqual(pairOut, customPair);

  const wrap180Track: Keyframe[] = Array.from({ length: 13 }, (_, f) => {
    const raw = 165 + f * 3;
    const wrapped = raw > 180 ? raw - 360 : raw;
    return { frame: f, rotDeg: [wrapped, 0, 0], easing: "Linear", direction: "Out" };
  });
  const wrapSimp = simplifyTrackToBezier(wrap180Track, 2.2, 0.025);
  for (let f = 0; f <= 12; f++) {
    const diff = (((sampleTrackAtFrame(wrapSimp, f, 12, false).rotDeg[0] - sampleTrackAtFrame(wrap180Track, f, 12, false).rotDeg[0] + 540) % 360) - 180);
    assert.ok(Math.abs(diff) <= 2.2 + 1e-4, `wrap180 error ${diff} @ f${f}`);
  }

  const posOnlyDense: Keyframe[] = Array.from({ length: 25 }, (_, f) => ({
    frame: f,
    pos: [0, Math.sin((f / 24) * Math.PI) * 0.8, 0],
    rotDeg: [0, 0, 0],
    easing: "Linear",
    direction: "Out",
  }));
  const posSimp = simplifyTrackToBezier(posOnlyDense, 2.2, 0.025);
  assert.ok(posSimp.length < posOnlyDense.length, `Expected compression < 25, got ${posSimp.length}`);
  assert.equal(posSimp[0].posTangents?.mode, "auto_clamped");
  for (let f = 0; f <= 24; f++) {
    assert.ok(
      Math.abs(sampleTrackAtFrame(posSimp, f, 24, false).pos[1] - sampleTrackAtFrame(posOnlyDense, f, 24, false).pos[1]) <=
        0.025 + 1e-5
    );
  }
});

test("P0-A.8 (1-2): mirrorClipLR & completeMirrorCycleLR transform YZ/X tangent derivatives accurately, preserve open loops & prune seams", () => {
  const asymClip = makeClip(
    {
      Torso: [
        {
          frame: 4,
          pos: [0.25, 0.1, -0.05],
          rotDeg: [10, 28, -14],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: {
            mode: "free",
            axisModes: ["free", "aligned", "auto_clamped"],
            in: [{ dt: -2, dv: 16 }, { dt: -2, dv: -20 }, null],
            out: [{ dt: 3, dv: -22 }, { dt: 3, dv: 30 }, { dt: 2, dv: Number.NaN }],
          },
          posTangents: {
            mode: "aligned",
            in: [{ dt: -2, dv: 0.24 }, { dt: -2, dv: 0.1 }, null],
            out: [{ dt: 3, dv: -0.36 }, { dt: 3, dv: -0.15 }, { dt: 2, dv: 0.08 }],
          },
        },
        {
          frame: 16,
          pos: [-0.3, 0.25, 0.1],
          rotDeg: [-15, -32, 18],
          easing: "Bezier",
          direction: "InOut",
          pathMode: "curved",
          arcDirection: "left",
          arcAmount: 0.4,
          rotTangents: {
            mode: "free",
            in: [{ dt: -3, dv: 18 }, { dt: -3, dv: 24 }, { dt: -3, dv: -12 }],
            out: [{ dt: 2, dv: -14 }, { dt: 2, dv: -18 }, { dt: 2, dv: 10 }],
          },
          posTangents: {
            mode: "free",
            in: [{ dt: -3, dv: -0.25 }, { dt: -3, dv: 0.12 }, null],
            out: [{ dt: 2, dv: 0.2 }, { dt: 2, dv: -0.08 }, null],
          },
        },
      ],
      "Right Arm": [
        {
          frame: 4,
          pos: [0.15, 0.05, 0.1],
          rotDeg: [-25, 18, 22],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: {
            mode: "free",
            out: [{ dt: 3, dv: -35 }, { dt: 3, dv: 28 }, { dt: 3, dv: -16 }],
          },
          posTangents: {
            mode: "free",
            out: [{ dt: 3, dv: 0.3 }, { dt: 3, dv: 0.15 }, null],
          },
        },
        {
          frame: 16,
          pos: [-0.2, 0.2, -0.05],
          rotDeg: [55, -24, -14],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: {
            mode: "free",
            in: [{ dt: -3, dv: 20 }, { dt: -3, dv: -19 }, { dt: -3, dv: 11 }],
          },
        },
      ],
      "Right Leg": [
        {
          frame: 4,
          rotDeg: [40, -12, 8],
          easing: "Linear",
          direction: "Out",
        },
        {
          frame: 16,
          rotDeg: [-30, 15, -10],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", in: [{ dt: -2, dv: -15 }, { dt: -2, dv: 14 }, { dt: -2, dv: -9 }] },
        },
      ],
    },
    24,
    true
  );

  const mirrored = mirrorClipLR(asymClip);
  // 1) Mathematical mirror parity across open-loop subframes & integer frames
  for (const sf of [2, 4, 7.5, 10, 13.5, 16, 20]) {
    const expected = mirrorPoseLR(evaluateClipPose(asymClip, sf));
    const actual = evaluateClipPose(mirrored, sf);
    for (const joint of ["Torso", "Left Arm", "Right Arm", "Left Leg", "Right Leg"] as const) {
      for (const ax of [0, 1, 2] as const) {
        assert.ok(
          Math.abs(actual[joint].rotDeg[ax] - expected[joint].rotDeg[ax]) < 1e-3,
          `mirror rot mismatch on ${joint}[${ax}] @ f${sf}: ${actual[joint].rotDeg[ax]} vs ${expected[joint].rotDeg[ax]}`
        );
        assert.ok(
          Math.abs(actual[joint].pos[ax] - expected[joint].pos[ax]) < 1e-4,
          `mirror pos mismatch on ${joint}[${ax}] @ f${sf}: ${actual[joint].pos[ax]} vs ${expected[joint].pos[ax]}`
        );
      }
    }
  }

  // Verify tangent derivative signs & per-axis metadata & non-finite cleanup & deep clone
  const mT0 = mirrored.tracks.Torso![0];
  const mT1 = mirrored.tracks.Torso![1];
  assert.deepEqual(mT0.rotTangents?.out?.[0], { dt: 3, dv: -22 }); // X rot dv unchanged
  assert.deepEqual(mT0.rotTangents?.out?.[1], { dt: 3, dv: -30 }); // Y rot dv negated
  assert.deepEqual(mT0.rotTangents?.in?.[1], { dt: -2, dv: 20 }); // aligned C1 slope preserved (-30/3 === 20/-2 = -10)
  assert.equal(mT0.rotTangents?.out?.[2], null); // NaN stripped cleanly
  assert.deepEqual(mT0.posTangents?.out?.[0], { dt: 3, dv: 0.36 }); // X pos dv negated
  assert.deepEqual(mT0.posTangents?.out?.[1], { dt: 3, dv: -0.15 }); // Y pos dv unchanged
  assert.equal(mT1.arcDirection, "right");
  assert.equal(mT1.pathMode, "curved");
  assert.equal(mT1.arcAmount, 0.4);
  assert.equal(getKeyframeEffectiveAxisMode(mT0, "rot", 1), "aligned");
  // Deep clone safety: mutating mirrored tangent does not touch source
  mT0.rotTangents!.out![0]!.dv = 999;
  assert.equal(asymClip.tracks.Torso![0].rotTangents?.out?.[0]?.dv, -22);

  // 2) completeMirrorCycleLR: half-cycle custom Bezier + Linear splice + seam pruning + NaN cleanup + open loop
  const halfStride = makeClip(
    {
      Torso: [
        {
          frame: 0,
          pos: [0.1, -0.2, 0.05],
          rotDeg: [-20, 12, -8],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: {
            mode: "free",
            in: [{ dt: -2, dv: 99 }, null, null], // dormant on f0
            out: [{ dt: 3, dv: -18 }, { dt: 3, dv: 22 }, { dt: 2, dv: -12 }],
          },
          posTangents: {
            mode: "free",
            out: [{ dt: 3, dv: 0.14 }, { dt: 3, dv: 0.25 }, null],
          },
        },
        {
          frame: 6,
          pos: [0.05, -0.1, 0],
          rotDeg: [-25, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: {
            mode: "free",
            in: [{ dt: -3, dv: 10 }, { dt: -3, dv: -14 }, { dt: -2, dv: Number.NaN }],
            out: [{ dt: 2, dv: 35 }, { dt: 2, dv: -15 }, null],
          },
        },
      ],
      "Right Arm": [
        {
          frame: 0,
          rotDeg: [-40, 10, 15],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", out: [{ dt: 3, dv: -25 }, { dt: 3, dv: 16 }, null] },
        },
        {
          frame: 6,
          rotDeg: [30, -6, 8],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: {
            mode: "free",
            in: [{ dt: -2, dv: 18 }, { dt: -2, dv: -10 }, null],
            out: [{ dt: 2, dv: 45 }, null, null], // becomes dormant if Left Arm f0 is Linear!
          },
        },
      ],
      "Left Arm": [
        { frame: 0, rotDeg: [20, 4, -6], easing: "Linear", direction: "Out" },
        { frame: 6, rotDeg: [-15, 0, -4], easing: "Linear", direction: "Out" },
      ],
    },
    24,
    false
  );

  const cycled = completeMirrorCycleLR(halfStride);
  assert.equal(cycled.loop, true);
  // Half-stride mirror parity at subframes [3.5 vs 15.5] on Torso
  const p35 = evaluateClipPose(cycled, 3.5);
  const p155 = evaluateClipPose(cycled, 15.5);
  const mirror35 = mirrorPoseLR(p35);
  for (const ax of [0, 1, 2] as const) {
    assert.ok(Math.abs(p155.Torso.rotDeg[ax] - mirror35.Torso.rotDeg[ax]) < 1e-3);
    assert.ok(Math.abs(p155.Torso.pos[ax] - mirror35.Torso.pos[ax]) < 1e-4);
  }
  assert.deepEqual(evaluateClipPose(cycled, 0), evaluateClipPose(cycled, 24));
  // Seam pruning: f0 keeps out / drops dormant in; f24 drops dormant out and does not inherit f0's dead in handle
  const cTorso = cycled.tracks.Torso!;
  assert.equal(cTorso[0].rotTangents?.in ?? undefined, undefined);
  assert.deepEqual(cTorso[0].rotTangents?.out?.[1], { dt: 3, dv: 22 });
  assert.equal(cTorso[cTorso.length - 1].rotTangents?.out ?? undefined, undefined);
  assert.equal(cTorso[cTorso.length - 1].rotTangents?.in ?? undefined, undefined);
  assert.deepEqual(cTorso[cTorso.length - 1].rotTangents, { mode: "auto_clamped" });
  // NaN on f6.in[2] stripped & Right Arm f6.out pruned because mirrored Left Arm f0 spliced at f12 is Linear
  const cF6Torso = cTorso.find((k) => k.frame === 6)!;
  assert.equal(cF6Torso.rotTangents?.in?.[2], null);
  const rArmF6 = cycled.tracks["Right Arm"]!.find((k) => k.frame === 6)!;
  assert.equal(rArmF6.rotTangents?.out ?? undefined, undefined);
  assert.deepEqual(rArmF6.rotTangents?.in?.[0], { dt: -2, dv: 18 });
});

test("P0-A.8 (3-4): stabilizeHeadAcrossClip & applyHeadLookAtToClip preserve unrelated tracks & Head.pos while maintaining loop continuity", () => {
  const headPosClip = makeClip(
    {
      Torso: [
        { frame: 0, pos: [0, -0.1, 0], rotDeg: [-15, 25, 0], easing: "Bezier", direction: "InOut" },
        { frame: 12, pos: [0, 0.05, 0], rotDeg: [-15, -25, 0], easing: "Bezier", direction: "InOut" },
        { frame: 24, pos: [0, -0.1, 0], rotDeg: [-15, 25, 0], easing: "Bezier", direction: "InOut" },
      ],
      Head: [
        { frame: 0, pos: [0, 0, 0], rotDeg: [0, -10, 0], easing: "Bezier", direction: "InOut" },
        { frame: 12, pos: [0, 0.28, -0.05], rotDeg: [0, 10, 0], easing: "Bezier", direction: "InOut" },
        { frame: 24, pos: [0, 0, 0], rotDeg: [0, -10, 0], easing: "Bezier", direction: "InOut" },
      ],
      "Right Arm": [
        {
          frame: 0,
          pos: [0, 0.1, 0],
          rotDeg: [-30, 12, 8],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", out: [{ dt: 4, dv: 40 }, null, null] },
          posTangents: { mode: "free", out: [null, { dt: 4, dv: 0.2 }, null] },
        },
        {
          frame: 24,
          pos: [0, 0.1, 0],
          rotDeg: [-30, 12, 8],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", in: [{ dt: -4, dv: -40 }, null, null] },
        },
      ],
    },
    24,
    true
  );

  for (const res of [
    stabilizeHeadAcrossClip(headPosClip, { mode: "horizon" }),
    applyHeadLookAtToClip(headPosClip, [0, 5, -6]),
  ]) {
    // Unrelated Right Arm track & subframe curve untouched
    assert.deepEqual(res.tracks["Right Arm"], headPosClip.tracks["Right Arm"]);
    assert.deepEqual(evaluateClipPose(res, 7.5)["Right Arm"], evaluateClipPose(headPosClip, 7.5)["Right Arm"]);
    // Authored Head.pos preserved at f0, f12, f24 & loop closure intact
    assert.deepEqual(evaluateClipPose(res, 12).Head.pos, [0, 0.28, -0.05]);
    assert.deepEqual(evaluateClipPose(res, 0).Head, evaluateClipPose(res, 24).Head);
    // Clean tangent ownership (no dormant f0.in or fEnd.out)
    const ht = res.tracks.Head!;
    assert.equal(ht[0].rotTangents?.in ?? undefined, undefined);
    assert.equal(ht[ht.length - 1].rotTangents?.out ?? undefined, undefined);
  }
});

test("P0-A.8 (5-6): applyOverlapStagger & delayArmsBehindShoulders decouple seam clones and reconcile dormant handles", () => {
  const overlapLoop = makeClip(
    {
      Torso: [
        {
          frame: 0,
          rotDeg: [0, 20, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", out: [null, { dt: 3, dv: -30 }, null] },
        },
        { frame: 6, rotDeg: [0, -20, 0], easing: "Bezier", direction: "InOut" },
        {
          frame: 12,
          rotDeg: [0, 20, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", in: [null, { dt: -3, dv: 30 }, null] },
        },
      ],
      "Right Arm": [
        {
          frame: 0,
          rotDeg: [0, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", out: [{ dt: 2, dv: 18 }, null, null] },
        },
        {
          frame: 6,
          rotDeg: [45, 0, 0],
          easing: "Bezier",
          direction: "InOut",
        },
        {
          frame: 11,
          rotDeg: [80, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          // At dur=12 lag=+1, f11 moves to f0 (cloned as f12 too)
          rotTangents: {
            mode: "free",
            in: [{ dt: -2, dv: 25 }, null, null],
            out: [{ dt: 2, dv: -35 }, null, null],
          },
        },
        { frame: 12, rotDeg: [0, 0, 0], easing: "Bezier", direction: "InOut" },
      ],
    },
    12,
    true
  );

  const staggeredLoop = applyOverlapStagger(overlapLoop, 1);
  // Unrelated Torso preserved bit-for-bit
  assert.deepEqual(staggeredLoop.tracks.Torso, overlapLoop.tracks.Torso);
  assert.deepEqual(evaluateClipPose(staggeredLoop, 4.5).Torso, evaluateClipPose(overlapLoop, 4.5).Torso);
  // f0 (shifted from f11) drops dead in & keeps out; f12 (cloned from f0) drops dead out & keeps in; never aliased
  const sArm = staggeredLoop.tracks["Right Arm"]!;
  assert.equal(sArm[0].rotTangents?.in ?? undefined, undefined);
  assert.deepEqual(sArm[0].rotTangents?.out?.[0], { dt: 2, dv: -35 });
  assert.equal(sArm[sArm.length - 1].rotTangents?.out ?? undefined, undefined);
  assert.deepEqual(sArm[sArm.length - 1].rotTangents?.in?.[0], { dt: -2, dv: 25 });
  assert.notEqual(sArm[0].rotTangents, sArm[sArm.length - 1].rotTangents);
  assert.deepEqual(evaluateClipPose(staggeredLoop, 0)["Right Arm"], evaluateClipPose(staggeredLoop, 12)["Right Arm"]);

  // Non-loop collision: f5(Bezier, out={2,35}) -> f6 after f11(Bezier) merges into f12(Linear) -> f6.out pruned
  const overlapNonLoop = makeClip(
    {
      "Right Arm": [
        { frame: 0, rotDeg: [0, 0, 0], easing: "Bezier", direction: "InOut" },
        {
          frame: 5,
          rotDeg: [50, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: {
            mode: "free",
            in: [{ dt: -2, dv: 15 }, null, null],
            out: [{ dt: 2, dv: 35 }, null, null],
          },
        },
        { frame: 11, rotDeg: [80, 0, 0], easing: "Bezier", direction: "InOut" },
        { frame: 12, rotDeg: [10, 0, 0], easing: "Linear", direction: "Out" },
      ],
    },
    12,
    false
  );
  const stNonLoop = applyOverlapStagger(overlapNonLoop, 1);
  const stF6 = stNonLoop.tracks["Right Arm"]!.find((k) => k.frame === 6)!;
  assert.deepEqual(stF6.rotTangents?.in?.[0], { dt: -2, dv: 15 });
  assert.equal(stF6.rotTangents?.out ?? undefined, undefined);

  // delayArmsBehindShoulders preserves custom handles, avoids seam aliasing, and prunes Linear collisions
  const delayClip = makeClip(
    {
      Torso: [
        { frame: 0, rotDeg: [0, 14, 0], easing: "Bezier", direction: "InOut", rotTangents: { mode: "free", out: [null, { dt: 4, dv: -20 }, null] } },
        { frame: 12, rotDeg: [0, -14, 0], easing: "Bezier", direction: "InOut" },
        { frame: 24, rotDeg: [0, 14, 0], easing: "Bezier", direction: "InOut" },
      ],
      "Right Arm": [
        {
          frame: 0,
          pos: [0, 0.08, 0.14],
          rotDeg: [-40, 0, 8],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", out: [{ dt: 3, dv: 30 }, null, null] },
        },
        {
          frame: 12,
          pos: [0, 0.08, -0.14],
          rotDeg: [50, 0, 8],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", in: [{ dt: -3, dv: 18 }, null, null], out: [{ dt: 3, dv: -18 }, null, null] },
        },
        {
          frame: 22,
          pos: [0, 0.08, 0.1],
          rotDeg: [-20, 0, 8],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: {
            mode: "free",
            in: [{ dt: -3, dv: -14 }, null, null],
            out: [{ dt: 2, dv: 24 }, null, null],
          },
        },
        { frame: 24, pos: [0, 0.08, 0.14], rotDeg: [-40, 0, 8], easing: "Bezier", direction: "InOut" },
      ],
    },
    24,
    true
  );
  const delayed = delayArmsBehindShoulders(delayClip, 2);
  assert.deepEqual(delayed.tracks.Torso, delayClip.tracks.Torso);
  const dArm = delayed.tracks["Right Arm"]!;
  assert.equal(dArm[0].rotTangents?.in ?? undefined, undefined);
  assert.equal(dArm[dArm.length - 1].rotTangents?.out ?? undefined, undefined);
  assert.notEqual(dArm[0].rotTangents, dArm[dArm.length - 1].rotTangents);
  assert.deepEqual(evaluateClipPose(delayed, 0), evaluateClipPose(delayed, 24));
});

test("P0-A.8 (7-9): polishAnimeClip, applyAutoShouldersToClip & sculptClipTrajectory preserve artistic curves and reconcile ownership", () => {
  // 7) polishAnimeClip: clean preserves flat-hold outgoing Bezier handle; anime avoids phantom in/out & C1 seam aliasing
  const polishSrc = makeClip(
    {
      Torso: [
        { frame: 0, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 12, rotDeg: [0, 20, 0], easing: "Linear", direction: "Out" },
      ],
      "Right Arm": [
        {
          frame: 0,
          rotDeg: [0, 0, 0],
          easing: "Linear",
          direction: "Out",
          rotTangents: { mode: "free", out: [{ dt: 2, dv: 15 }, null, null] }, // dormant before Linear f6
        },
        {
          frame: 6,
          rotDeg: [0, 0, 0], // flat hold vs f0, BUT owns custom outgoing Bezier to f16!
          easing: "Linear",
          direction: "Out",
          rotTangents: {
            mode: "free",
            in: [{ dt: -2, dv: -20 }, null, null], // dormant (incoming [0..6] stays Linear)
            out: [{ dt: 3, dv: 70 }, null, null], // active (outgoing [6..16] is Bezier)
          },
        },
        {
          frame: 16,
          rotDeg: [90, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", in: [{ dt: -3, dv: -20 }, null, null] },
        },
      ],
    },
    20,
    false
  );

  const cleaned = polishAnimeClip(polishSrc, { preset: "clean" });
  const cArm = cleaned.tracks["Right Arm"]!;
  assert.equal(cArm[0].rotTangents, undefined);
  assert.equal(cArm[1].easing, "Linear");
  assert.equal(cArm[1].rotTangents?.in ?? undefined, undefined);
  assert.deepEqual(cArm[1].rotTangents?.out?.[0], { dt: 3, dv: 70 });
  assert.ok(
    Math.abs(evaluateClipPose(cleaned, 9.5)["Right Arm"].rotDeg[0] - evaluateClipPose(polishSrc, 9.5)["Right Arm"].rotDeg[0]) < 1e-6
  );

  const animeOut = polishAnimeClip(
    makeClip(
      {
        Torso: [
          { frame: 0, rotDeg: [-20, 10, 0], easing: "Linear", direction: "Out" },
          { frame: 10, rotDeg: [-20, -10, 0], easing: "Linear", direction: "Out" },
          { frame: 20, rotDeg: [-20, 10, 0], easing: "Linear", direction: "Out" },
        ],
        "Right Arm": [
          { frame: 0, rotDeg: [-40, 0, 0], easing: "Bezier", direction: "InOut" },
          { frame: 10, rotDeg: [70, 0, 0], easing: "Bezier", direction: "InOut" },
          { frame: 20, rotDeg: [-40, 0, 0], easing: "Bezier", direction: "InOut" },
        ],
      },
      20,
      true
    ),
    { preset: "anime", intensity: 0.8 }
  );
  const aArm = animeOut.tracks["Right Arm"]!;
  assert.equal(aArm[0].rotTangents?.in ?? undefined, undefined);
  assert.equal(aArm[aArm.length - 1].rotTangents?.out ?? undefined, undefined);
  assert.notEqual(aArm[0].rotTangents, aArm[aArm.length - 1].rotTangents);

  // 8) applyAutoShouldersToClip: keeps custom arm rotTangents, prunes dormant posTangents on non-Bezier endpoints, protects custom Torso yaw bulge
  const shoulderSrc = makeClip(
    {
      Torso: [
        {
          frame: 0,
          rotDeg: [0, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", out: [null, { dt: 5, dv: 18 }, null] }, // flat endpoints but authored yaw bulge!
        },
        {
          frame: 30,
          rotDeg: [0, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", in: [null, { dt: -5, dv: -18 }, null] },
        },
      ],
      "Right Arm": [
        {
          frame: 0,
          rotDeg: [-40, 0, 6],
          easing: "Linear",
          direction: "Out",
          rotTangents: { mode: "free", out: [{ dt: 4, dv: 35 }, null, null] },
          posTangents: { mode: "free", out: [null, null, { dt: 4, dv: -1.5 }] },
        },
        {
          frame: 15,
          rotDeg: [55, 0, 6],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", in: [{ dt: -4, dv: -30 }, null, null] },
        },
        {
          frame: 30,
          rotDeg: [-40, 0, 6],
          easing: "Linear",
          direction: "Out",
          posTangents: { mode: "free", in: [null, null, { dt: -4, dv: 2.0 }] }, // non-Bezier f30 must NOT carry posTangents
        },
      ],
      "Left Leg": [
        {
          frame: 0,
          rotDeg: [25, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", out: [{ dt: 4, dv: -15 }, null, null] },
        },
        {
          frame: 30,
          rotDeg: [-25, 0, 0],
          easing: "Bezier",
          direction: "InOut",
        },
      ],
    },
    30,
    false
  );
  const coupled = applyAutoShouldersToClip(shoulderSrc, { strength: 1.0, leadFrames: 2 });
  assert.deepEqual(coupled.tracks["Left Leg"], shoulderSrc.tracks["Left Leg"]);
  assert.deepEqual(coupled.tracks.Torso, shoulderSrc.tracks.Torso);
  assert.deepEqual(coupled.tracks["Right Arm"]![0].rotTangents?.out?.[0], { dt: 4, dv: 35 });
  assert.deepEqual(coupled.tracks["Right Arm"]![1].rotTangents?.in?.[0], { dt: -4, dv: -30 });
  assert.deepEqual(coupled.tracks["Right Arm"]![0].posTangents, { mode: "auto_clamped" });
  assert.deepEqual(coupled.tracks["Right Arm"]![1].posTangents, { mode: "auto_clamped" });
  assert.equal(coupled.tracks["Right Arm"]![2].posTangents, undefined);

  // 9) sculptClipTrajectory: preserves pathMode & custom handles on existing keys, inherits segment easing (never hijacks Linear), closes open loops cleanly
  const sculptSrc = makeClip(
    {
      "Right Arm": [
        { frame: 0, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        {
          frame: 10,
          rotDeg: [40, 0, 0],
          easing: "Linear",
          direction: "Out",
          pathMode: "curved",
          arcDirection: "up",
          arcAmount: 0.45,
          rotTangents: { mode: "free", out: [{ dt: 3, dv: 30 }, null, null] },
        },
        {
          frame: 20,
          rotDeg: [80, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", in: [{ dt: -3, dv: -25 }, null, null] },
        },
      ],
    },
    20,
    false
  );
  const pt10 = evaluateFK(evaluateClipPose(sculptSrc, 10))["Right Arm"].tipWorld;
  const scExisting = sculptClipTrajectory(sculptSrc, "Right Arm", 10, [pt10[0] + 0.2, pt10[1] + 0.3, pt10[2]]);
  const scK10 = scExisting.tracks["Right Arm"]![1];
  assert.equal(scK10.pathMode, "curved");
  assert.equal(scK10.arcDirection, "up");
  assert.equal(scK10.arcAmount, 0.45);
  assert.deepEqual(scK10.rotTangents?.out?.[0], { dt: 3, dv: 30 });

  // Inserting at f5 inside Linear [0..10] keeps [0..5] Linear (not Bezier!) and attaches no spurious tangents
  const pt5 = evaluateFK(evaluateClipPose(sculptSrc, 5))["Right Arm"].tipWorld;
  const scMidLinear = sculptClipTrajectory(sculptSrc, "Right Arm", 5, [pt5[0] + 0.2, pt5[1] + 0.2, pt5[2]]);
  const scK5 = scMidLinear.tracks["Right Arm"]!.find((k) => k.frame === 5)!;
  assert.equal(scK5.easing, "Linear");
  assert.equal(scK5.rotTangents, undefined);

  // Sculpting open-loop end frame closes wrap cleanly, prunes dormant wrap handles (f4.in, f16.out), and keeps active interior f4.out
  const openLoopSculpt = makeClip(
    {
      "Right Arm": [
        {
          frame: 4,
          rotDeg: [10, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", in: [{ dt: -2, dv: 22 }, null, null], out: [{ dt: 3, dv: 15 }, null, null] },
        },
        {
          frame: 10,
          rotDeg: [45, 0, 0],
          easing: "Bezier",
          direction: "InOut",
        },
        {
          frame: 16,
          rotDeg: [70, 0, 0],
          easing: "Linear",
          direction: "Out",
          rotTangents: { mode: "free", out: [{ dt: 3, dv: -30 }, null, null] }, // valid wrap [16..4] since f4 is Bezier
        },
      ],
    },
    20,
    true
  );
  const pt20 = evaluateFK(evaluateClipPose(openLoopSculpt, 20))["Right Arm"].tipWorld;
  const closedBySculpt = sculptClipTrajectory(openLoopSculpt, "Right Arm", 20, [pt20[0] + 0.1, pt20[1] + 0.2, pt20[2]]);
  const csArm = closedBySculpt.tracks["Right Arm"]!;
  assert.equal(csArm[0].rotTangents?.in ?? undefined, undefined);
  assert.deepEqual(csArm[0].rotTangents?.out?.[0], { dt: 3, dv: 15 });
  assert.equal(csArm[2].rotTangents, undefined);
  assert.equal(csArm[3].rotTangents, undefined);
});
