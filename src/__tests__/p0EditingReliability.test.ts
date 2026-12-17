import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { batchUpdateStoredClip } from "../server/clipOps.js";
import { evaluateCubicBezierAtX } from "../shared/easing.js";
import { exportClipToLuau, upsertClipPose } from "../shared/exporters.js";
import {
  cloneKeyframe,
  duplicateTrackKeyframes,
  getKeyframeEffectiveAxisMode,
  getTrackBezierHandleVisibility,
  moveTrackKeyframes,
  mutateJointKeyframe,
  retimeTrackKeyframes,
  setTrackKeyframeTangentHandle,
  setTrackKeyframeTangentMode,
} from "../shared/keyframeOps.js";
import {
  clipsStructurallyEqual,
  createRestPose,
  evaluateClipPose,
  evaluateFK,
  resolveSegmentBezierControls,
  sampleTrackAtFrame,
} from "../shared/kinematics.js";
import type { Keyframe, RigClip } from "../shared/types.js";

function makeClip(tracks: RigClip["tracks"], durationFrames = 24, loop = false): RigClip {
  return {
    version: 1,
    name: "p0-test-clip",
    rig: "R6",
    fps: 60,
    durationFrames,
    loop,
    tracks,
    markers: [],
  };
}

test("P0-1: CROSS_AXIS_FREEZE — editing one Bezier axis never freezes or contaminates sibling axes", () => {
  const clip = makeClip(
    {
      "Right Arm": [
        { frame: 0, rotDeg: [0, 0, 0], easing: "Bezier", direction: "InOut", rotTangents: { mode: "auto_clamped" } },
        { frame: 10, rotDeg: [40, 0, 40], easing: "Bezier", direction: "InOut", rotTangents: { mode: "auto_clamped" } },
        { frame: 20, rotDeg: [80, 0, 80], easing: "Bezier", direction: "InOut", rotTangents: { mode: "auto_clamped" } },
      ],
    },
    20
  );

  // Drag ONLY X out-handle on f10 -> Y and Z must remain live auto_clamped
  const editedX = setTrackKeyframeTangentHandle(clip, "Right Arm", 10, "rot", 0, "out", { dt: 4, dv: 22 });
  const f10 = editedX.tracks["Right Arm"]![1];
  assert.equal(getKeyframeEffectiveAxisMode(f10, "rot", 0), "aligned");
  assert.equal(getKeyframeEffectiveAxisMode(f10, "rot", 1), "auto_clamped");
  assert.equal(getKeyframeEffectiveAxisMode(f10, "rot", 2), "auto_clamped");
  assert.equal(f10.rotTangents?.in?.[2] ?? null, null);
  assert.equal(f10.rotTangents?.out?.[2] ?? null, null);

  // Now move f20 -> f13 and set Rot.Z = 45 (small 5 deg step); Rot.Z must NOT overshoot 45 deg
  const retimed = moveTrackKeyframes(editedX.tracks, [{ joint: "Right Arm", frame: 20 }], -7, 20, false);
  const editedClip = mutateJointKeyframe({ ...editedX, tracks: retimed.tracks }, "Right Arm", 13, {
    rotDeg: [80, 0, 45],
  });
  for (let s = 40; s <= 52; s++) {
    const rotZ = evaluateClipPose(editedClip, s / 4)["Right Arm"].rotDeg[2];
    assert.ok(rotZ >= 39.999 && rotZ <= 45.001, `Rot.Z should stay monotonic [40..45], got ${rotZ} @ f${s / 4}`);
  }

  // Selective axis mode switch & JSON round-trip equality
  const toggledY = setTrackKeyframeTangentMode(editedX, "Right Arm", 10, "rot", "vector", [1]);
  const f10Y = toggledY.tracks["Right Arm"]![1];
  assert.equal(getKeyframeEffectiveAxisMode(f10Y, "rot", 0), "aligned");
  assert.equal(getKeyframeEffectiveAxisMode(f10Y, "rot", 1), "vector");
  assert.equal(getKeyframeEffectiveAxisMode(f10Y, "rot", 2), "auto_clamped");

  const roundTripped = JSON.parse(JSON.stringify(toggledY)) as RigClip;
  assert.equal(clipsStructurallyEqual(toggledY, roundTripped), true);
});

test("P0-1b: Mixed-unit aligned handle preserves opposite dt and exact C1 collinear slope", () => {
  const clip = makeClip(
    {
      "Right Arm": [
        { frame: 0, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Bezier", direction: "InOut" },
        { frame: 10, pos: [0.05, 0, 0], rotDeg: [45, 0, 0], easing: "Bezier", direction: "InOut" },
        { frame: 20, pos: [0.1, 0, 0], rotDeg: [90, 0, 0], easing: "Bezier", direction: "InOut" },
      ],
    },
    20
  );

  // Steep rot X handle (dv = +60 deg): opposite in.dt must NOT collapse to -0.05
  const rotEdited = setTrackKeyframeTangentHandle(clip, "Right Arm", 10, "rot", 0, "out", { dt: 4, dv: 60 });
  const rTan = rotEdited.tracks["Right Arm"]![1].rotTangents!;
  assert.ok(Math.abs((rTan.in?.[0]?.dt ?? 0) - (-10 / 3)) < 0.05, `Expected in.dt preserved near -3.33, got ${rTan.in?.[0]?.dt}`);
  const slopeInRot = rTan.in![0]!.dv / rTan.in![0]!.dt;
  const slopeOutRot = rTan.out![0]!.dv / rTan.out![0]!.dt;
  assert.ok(Math.abs(slopeInRot - slopeOutRot) < 0.05, `Expected C1 collinear slope (${slopeInRot} vs ${slopeOutRot})`);

  // Tiny pos X handle (dv = 0.05 st): exact slope symmetry without unit distortion
  const posEdited = setTrackKeyframeTangentHandle(clip, "Right Arm", 10, "pos", 0, "in", { dt: -3, dv: -0.05 });
  const pTan = posEdited.tracks["Right Arm"]![1].posTangents!;
  assert.ok((pTan.out?.[0]?.dt ?? 0) >= 3.0, `Expected out.dt preserved near 3.33, got ${pTan.out?.[0]?.dt}`);
  const slopeInPos = pTan.in![0]!.dv / pTan.in![0]!.dt;
  const slopeOutPos = pTan.out![0]!.dv / pTan.out![0]!.dt;
  assert.ok(Math.abs(slopeInPos - slopeOutPos) < 0.01, `Expected collinear pos slope (${slopeInPos} vs ${slopeOutPos})`);
});

test("P0-2: Segment ownership — editing handles preserves incoming Linear/Constant easing and matches UI visibility", () => {
  const clip = makeClip(
    {
      "Right Arm": [
        { frame: 0, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 10, rotDeg: [90, 0, 0], easing: "Constant", direction: "Out" },
        { frame: 20, rotDeg: [0, 0, 0], easing: "Bezier", direction: "InOut" },
      ],
    },
    20
  );

  // Key f10 ends a Constant segment [f0..f10] and starts a Bezier segment [f10..f20]
  const sorted = clip.tracks["Right Arm"]!;
  const vis0 = getTrackBezierHandleVisibility(sorted, 0, false, 20);
  const vis1 = getTrackBezierHandleVisibility(sorted, 1, false, 20);
  const vis2 = getTrackBezierHandleVisibility(sorted, 2, false, 20);
  assert.deepEqual({ showIn: vis0.showIn, showOut: vis0.showOut }, { showIn: false, showOut: false });
  assert.deepEqual({ showIn: vis1.showIn, showOut: vis1.showOut }, { showIn: false, showOut: true });
  assert.deepEqual({ showIn: vis2.showIn, showOut: vis2.showOut }, { showIn: true, showOut: false });

  // Edit outHandle and mode on Constant key f10 -> incoming [f0..f10] MUST stay Constant (0 deg at f5)
  const modHandle = setTrackKeyframeTangentHandle(clip, "Right Arm", 10, "rot", 0, "out", { dt: 4, dv: -20 });
  assert.equal(modHandle.tracks["Right Arm"]![1].easing, "Constant");
  assert.equal(evaluateClipPose(modHandle, 5)["Right Arm"].rotDeg[0], 0);

  const modMode = setTrackKeyframeTangentMode(modHandle, "Right Arm", 10, "rot", "free");
  assert.equal(modMode.tracks["Right Arm"]![1].easing, "Constant");
  assert.equal(evaluateClipPose(modMode, 5)["Right Arm"].rotDeg[0], 0);
});

test("P0-3: Non-crossing Bezier time handles stop crossed X curves while preserving intentional curves", () => {
  // Overlapping custom handles whose slopes match a monotonic [0 -> 0.9] transition over [f0..f4]
  // Previously 0.9*dt allowed x1=3.6 > x2=0.4 (crossed time handles causing velocity spikes);
  // resolveSegmentBezierControls scales ONLY dt proportionally so x1 <= x2 without altering dv.
  const overlappingClip = makeClip(
    {
      "Right Arm": [
        {
          frame: 0,
          pos: [0, 0, 0],
          rotDeg: [0, 0, 0],
          easing: "Bezier",
          direction: "Out",
          posTangents: { mode: "free", out: [{ dt: 6, dv: 0.45 }, { dt: 1, dv: 0 }, { dt: 1, dv: 0 }] },
        },
        {
          frame: 4,
          pos: [0.9, 0, 0],
          rotDeg: [0, 0, 0],
          easing: "Bezier",
          direction: "Out",
          posTangents: { mode: "free", in: [{ dt: -6, dv: -0.45 }, { dt: -1, dv: 0 }, { dt: -1, dv: 0 }] },
        },
      ],
    },
    4
  );

  // Controls must not cross in time: outDt + |inDt| <= span (4)
  const seg = resolveSegmentBezierControls(overlappingClip.tracks["Right Arm"]!, 0, 1, "pos", 0, false, 4);
  assert.ok(seg.outHandle.dt + Math.abs(seg.inHandle.dt) <= 4 + 1e-6);

  // Preserve monotonic forward progress with zero internal reversals
  let prevX = -Infinity;
  for (let s = 0; s <= 16; s++) {
    const x = evaluateClipPose(overlappingClip, s / 4)["Right Arm"].pos[0];
    assert.ok(x >= prevX - 1e-6, `Expected non-reversing progress on [f0..f4], got ${x} < ${prevX} at s=${s}`);
    prevX = x;
  }

  // Verify moving key f12 -> f4 in a [0..0.9] Bezier transition scales dt proportionally with zero S-wave
  const longClip = makeClip(
    {
      "Right Arm": [
        {
          frame: 0,
          pos: [0, 0, 0],
          rotDeg: [0, 0, 0],
          easing: "Bezier",
          direction: "Out",
          posTangents: { mode: "aligned", out: [{ dt: 4, dv: 0.3 }, { dt: 4, dv: 0 }, { dt: 4, dv: 0 }] },
        },
        {
          frame: 12,
          pos: [0.9, 0, 0],
          rotDeg: [0, 0, 0],
          easing: "Bezier",
          direction: "Out",
          posTangents: { mode: "aligned", in: [{ dt: -4, dv: -0.3 }, { dt: -4, dv: 0 }, { dt: -4, dv: 0 }] },
        },
      ],
    },
    12
  );
  const movedShort = moveTrackKeyframes(longClip.tracks, [{ joint: "Right Arm", frame: 12 }], -8, 12, false);
  const shortClip = { ...longClip, durationFrames: 4, tracks: movedShort.tracks };
  let prevShortX = -Infinity;
  for (let s = 0; s <= 16; s++) {
    const x = evaluateClipPose(shortClip, s / 4)["Right Arm"].pos[0];
    assert.ok(x >= prevShortX - 1e-6, `Expected monotonic moved clip at s=${s}, got ${x} < ${prevShortX}`);
    prevShortX = x;
  }

  // Intentional artistic fast-start + overshoot curve where handles do NOT cross (out.dt + |in.dt| <= span)
  const artisticClip = makeClip(
    {
      "Right Arm": [
        {
          frame: 0,
          rotDeg: [0, 0, 0],
          easing: "Bezier",
          direction: "Out",
          rotTangents: { mode: "free", out: [{ dt: 4, dv: 120 }, { dt: 4, dv: 0 }, { dt: 4, dv: 0 }] },
        },
        {
          frame: 12,
          rotDeg: [90, 0, 0],
          easing: "Bezier",
          direction: "Out",
          rotTangents: { mode: "free", in: [{ dt: -4, dv: 25 }, { dt: -4, dv: 0 }, { dt: -4, dv: 0 }] },
        },
      ],
    },
    12
  );
  const segArt = resolveSegmentBezierControls(artisticClip.tracks["Right Arm"]!, 0, 1, "rot", 0, false, 12);
  assert.equal(segArt.outHandle.dt, 4);
  assert.equal(segArt.outHandle.dv, 120);
  assert.equal(segArt.inHandle.dt, -4);
  assert.equal(segArt.inHandle.dv, 25);
  assert.ok(evaluateClipPose(artisticClip, 6)["Right Arm"].rotDeg[0] > 95, "Intentional overshoot curve must be preserved");
});

test("P0-3b: Moving & retiming keyframes proportionally scales custom dt and deep-clones all metadata", () => {
  const baseClip = makeClip(
    {
      "Right Arm": [
        {
          frame: 0,
          rotDeg: [0, 0, 0],
          easing: "Bezier",
          direction: "Out",
          rotTangents: { mode: "free", out: [{ dt: 3, dv: 40 }, { dt: 3, dv: 0 }, { dt: 3, dv: 0 }] },
        },
        {
          frame: 12,
          rotDeg: [80, 0, 0],
          easing: "Bezier",
          direction: "Out",
          rotTangents: {
            mode: "free",
            in: [{ dt: -4, dv: -20 }, { dt: -4, dv: 0 }, { dt: -4, dv: 0 }],
            out: [{ dt: 4, dv: -20 }, { dt: 4, dv: 0 }, { dt: 4, dv: 0 }],
          },
        },
        { frame: 24, rotDeg: [0, 0, 0], easing: "Bezier", direction: "Out", rotTangents: { mode: "auto_clamped" } },
      ],
    },
    24
  );

  // Move f12 -> f6: span [0..12] halves to [0..6], so u=0.5 sample (f3) must match original u=0.5 (f6)
  const origMid = evaluateClipPose(baseClip, 6)["Right Arm"].rotDeg[0];
  const moved = moveTrackKeyframes(baseClip.tracks, [{ joint: "Right Arm", frame: 12 }], -6, 24, false);
  const movedClip = { ...baseClip, tracks: moved.tracks };
  const movedMid = evaluateClipPose(movedClip, 3)["Right Arm"].rotDeg[0];
  assert.ok(Math.abs(origMid - movedMid) < 0.05, `Expected proportional curve preservation: ${origMid} vs ${movedMid}`);
  assert.equal(moved.tracks["Right Arm"]![0].rotTangents?.out?.[0]?.dt, 1.5);
  assert.equal(moved.tracks["Right Arm"]![1].rotTangents?.in?.[0]?.dt, -2);
  assert.equal(moved.tracks["Right Arm"]![1].rotTangents?.out?.[0]?.dt, 6);

  // Retime selection [12..24] -> [12..18] keeps f0->f12 intact and scales [12..24]
  const retimed = retimeTrackKeyframes(
    baseClip.tracks,
    [{ joint: "Right Arm", frame: 12 }, { joint: "Right Arm", frame: 24 }],
    12,
    24,
    12,
    18,
    24
  );
  assert.equal(retimed.tracks["Right Arm"]![0].rotTangents?.out?.[0]?.dt, 3);
  assert.equal(retimed.tracks["Right Arm"]![1].rotTangents?.out?.[0]?.dt, 2);

  // Deep clone checks on duplicateTrackKeyframes & cloneKeyframe
  const duped = duplicateTrackKeyframes(baseClip, [{ joint: "Right Arm", frame: 12 }], 4);
  const origTan = baseClip.tracks["Right Arm"]![1].rotTangents!;
  const dupTan = duped.clip.tracks["Right Arm"]!.find((k) => k.frame === 16)!.rotTangents!;
  assert.notEqual(dupTan, origTan);
  dupTan.in![0]!.dv = -99;
  assert.equal(origTan.in![0]!.dv, -20);
  const manualClone = cloneKeyframe(baseClip.tracks["Right Arm"]![1]);
  assert.notEqual(manualClone.rotTangents, origTan);
});

test("P0-4: OSC-02 gimbal dual & +-180 seam wraps smoothly without breaking wide >175 deg swings", () => {
  const mkGimbalClip = (easing: "Linear" | "Bezier", tangentMode?: "auto_clamped" | "vector"): RigClip =>
    makeClip(
      {
        "Right Arm": [
          {
            frame: 0,
            rotDeg: [10, 86, 10],
            easing,
            direction: "Out",
            ...(tangentMode ? { rotTangents: { mode: tangentMode } } : {}),
          },
          {
            frame: 6,
            rotDeg: [-170, 92, -170],
            easing,
            direction: "Out",
            ...(tangentMode ? { rotTangents: { mode: tangentMode } } : {}),
          },
        ],
      },
      6
    );

  for (const c of [mkGimbalClip("Linear"), mkGimbalClip("Bezier", "auto_clamped")]) {
    for (let s = 0; s <= 24; s++) {
      const tip = evaluateFK(evaluateClipPose(c, s / 4))["Right Arm"].tipWorld;
      assert.ok(tip[1] < 2.55, `Expected no 360 overhead flip on gimbal dual at f${s / 4}, got Y=${tip[1]}`);
    }
  }

  // +-180 seam under Bezier vector and auto_clamped
  for (const tm of ["vector", "auto_clamped"] as const) {
    const seamClip = makeClip(
      {
        "Right Arm": [
          { frame: 0, rotDeg: [-170, 0, 0], easing: "Bezier", direction: "Out", rotTangents: { mode: tm } },
          { frame: 6, rotDeg: [170, 0, 0], easing: "Bezier", direction: "Out", rotTangents: { mode: tm } },
        ],
      },
      6
    );
    for (let s = 0; s <= 24; s++) {
      const rx = evaluateClipPose(seamClip, s / 4)["Right Arm"].rotDeg[0];
      assert.ok(
        Math.abs(rx) >= 169 && Math.abs(rx) <= 191,
        `Expected continuous seam angle in [169..191] mod 360 (${tm}), got ${rx} at f${s / 4}`
      );
    }
  }

  // Intentional wide swing (-50.3 -> +139.2 deg) must keep low/forward arc (no regression)
  const wideSwing = makeClip(
    {
      Torso: [
        { frame: 0, pos: [0, -0.477, 0.19], rotDeg: [-41.7, 2.1, 0], easing: "Sine", direction: "InOut" },
        { frame: 12, pos: [0, -0.477, 0.19], rotDeg: [-41.7, 2.1, 0], easing: "Sine", direction: "InOut" },
      ],
      "Right Arm": [
        { frame: 0, rotDeg: [-50.3, 0.1, 13.9], easing: "Sine", direction: "InOut" },
        { frame: 12, rotDeg: [139.2, 16.8, -13.5], easing: "Sine", direction: "InOut" },
      ],
    },
    12
  );
  for (let f = 1; f <= 11; f++) {
    const y = evaluateFK(evaluateClipPose(wideSwing, f))["Right Arm"].tipWorld[1];
    assert.ok(y < 3.6, `Expected wide swing low arc at f${f}, got Y=${y}`);
  }
});

test("P0-5: Curve-key isolation, Bezier auto_clamped init, easing cleanup, batch round lookup & UI evaluator parity", () => {
  const clip = makeClip(
    {
      "Right Arm": [
        {
          frame: 0,
          pos: [0.1, 0.2, 0.3],
          rotDeg: [10, 20, 30],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", out: [{ dt: 3, dv: 15 }, null, null] },
          posTangents: { mode: "auto_clamped" },
        },
        { frame: 12, pos: [0.4, 0.5, 0.6], rotDeg: [70, 0, -20], easing: "Bezier", direction: "InOut" },
      ],
    },
    12
  );

  // Patching rotDeg preserves pos & posTangents & rotTangents; patching pos preserves rotDeg & rotTangents
  const rotPatched = mutateJointKeyframe(clip, "Right Arm", 0, { rotDeg: [18, 20, 30] });
  assert.deepEqual(rotPatched.tracks["Right Arm"]![0].pos, [0.1, 0.2, 0.3]);
  assert.deepEqual(rotPatched.tracks["Right Arm"]![0].posTangents, { mode: "auto_clamped" });
  assert.equal(rotPatched.tracks["Right Arm"]![0].rotTangents?.out?.[0]?.dv, 15);

  const posPatched = mutateJointKeyframe(clip, "Right Arm", 0, { pos: [0.25, 0.2, 0.3] });
  assert.deepEqual(posPatched.tracks["Right Arm"]![0].rotDeg, [10, 20, 30]);
  assert.equal(posPatched.tracks["Right Arm"]![0].rotTangents?.out?.[0]?.dv, 15);

  // New intermediate key on Bezier track performs exact De Casteljau subdivision preserving [0..12]
  const inserted = mutateJointKeyframe(clip, "Right Arm", 6, { pos: [0.25, 0.35, 0.45] });
  const k6 = inserted.tracks["Right Arm"]!.find((k) => k.frame === 6)!;
  assert.equal(k6.easing, "Bezier");
  assert.ok(k6.rotTangents?.in?.[0] && k6.rotTangents?.out?.[0], "Subdivided rotTangents must preserve curve");
  assert.ok(k6.posTangents?.in?.[0] && k6.posTangents?.out?.[0], "Subdivided posTangents must preserve curve");
  for (let s = 0; s <= 48; s++) {
    const f = s / 4;
    const orig = sampleTrackAtFrame(clip.tracks["Right Arm"]!, f, 12, false);
    const post = sampleTrackAtFrame(inserted.tracks["Right Arm"]!, f, 12, false);
    for (let ax = 0; ax < 3; ax++) {
      assert.ok(Math.abs(post.rotDeg[ax] - orig.rotDeg[ax]) < 1e-9);
      assert.ok(Math.abs(post.pos[ax] - orig.pos[ax]) < 1e-9);
    }
  }

  // Switching easing away from Bezier retains outgoing tangents needed by an adjacent Bezier segment,
  // and clears them once neither adjacent segment uses Bezier
  const toLinearMutate = mutateJointKeyframe(rotPatched, "Right Arm", 0, { easing: "Linear" });
  assert.deepEqual(toLinearMutate.tracks["Right Arm"]![0].rotTangents?.out?.[0], { dt: 3, dv: 15 });
  assert.deepEqual(toLinearMutate.tracks["Right Arm"]![0].posTangents, { mode: "auto_clamped" });

  const toLinearUpsert = upsertClipPose(rotPatched, 0, createRestPose(), "Linear", "Out", ["Right Arm"]);
  assert.deepEqual(toLinearUpsert.tracks["Right Arm"]![0].rotTangents?.out?.[0], { dt: 3, dv: 15 });
  assert.deepEqual(toLinearUpsert.tracks["Right Arm"]![0].posTangents, { mode: "auto_clamped" });

  const endLinear = mutateJointKeyframe(rotPatched, "Right Arm", 12, { easing: "Linear" });
  const bothLinearMutate = mutateJointKeyframe(endLinear, "Right Arm", 0, { easing: "Linear" });
  assert.equal(bothLinearMutate.tracks["Right Arm"]![0].rotTangents, undefined);
  assert.equal(bothLinearMutate.tracks["Right Arm"]![0].posTangents, undefined);

  const bothLinearUpsert = upsertClipPose(endLinear, 0, createRestPose(), "Linear", "Out", ["Right Arm"]);
  assert.equal(bothLinearUpsert.tracks["Right Arm"]![0].rotTangents, undefined);
  assert.equal(bothLinearUpsert.tracks["Right Arm"]![0].posTangents, undefined);

  // Graph Editor resolveSegmentBezierControls parity with sampleTrackAtFrame (< 1e-6)
  const keys = rotPatched.tracks["Right Arm"]!;
  for (let s = 0; s <= 48; s++) {
    const f = s / 4;
    const sampled = sampleTrackAtFrame(keys, f, 12, false).rotDeg[0];
    const seg = resolveSegmentBezierControls(keys, 0, 1, "rot", 0, false, 12);
    const uiVal = evaluateCubicBezierAtX(
      0,
      keys[0].rotDeg[0],
      0 + seg.outHandle.dt,
      keys[0].rotDeg[0] + seg.outHandle.dv,
      12 + seg.inHandle.dt,
      keys[1].rotDeg[0] + seg.inHandle.dv,
      12,
      keys[1].rotDeg[0],
      f
    );
    assert.ok(Math.abs(sampled - uiVal) < 1e-6, `Graph Editor UI vs evaluator mismatch at f${f}: ${sampled} vs ${uiVal}`);
  }

  // batchUpdateStoredClip rounds incoming.frame before matching (isolated temp workspace)
  const prevDir = process.env.ANIM_STUDIO_PROJECTS_DIR;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "anim-studio-p0-batch-"));
  process.env.ANIM_STUDIO_PROJECTS_DIR = tmpDir;
  try {
    const b1 = batchUpdateStoredClip("batch-round-test", {
      durationFrames: 12,
      tracks: {
        "Right Arm": [
          { frame: 0, rotDeg: [0, 0, 0], easing: "Bezier", direction: "Out" },
          { frame: 6, rotDeg: [45, 0, 0], easing: "Bezier", direction: "Out" },
        ],
      },
    });
    assert.equal(b1.clip.tracks["Right Arm"]?.length, 2);

    const b2 = batchUpdateStoredClip("batch-round-test", {
      tracks: {
        "Right Arm": [{ frame: 5.8, rotDeg: [60, 0, 0], easing: "Linear", direction: "Out" }],
      },
    });
    assert.equal(b2.clip.tracks["Right Arm"]?.length, 2, "Expected fractional f5.8 to match f6 instead of duplicating");
    assert.equal(b2.clip.tracks["Right Arm"]?.[1].rotDeg[0], 60);
    // Luau sanity check (never emits raw Bezier)
    const luau = exportClipToLuau(b2.clip);
    assert.ok(!luau.includes('Easing = "Bezier"'));
  } finally {
    if (prevDir === undefined) delete process.env.ANIM_STUDIO_PROJECTS_DIR;
    else process.env.ANIM_STUDIO_PROJECTS_DIR = prevDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
