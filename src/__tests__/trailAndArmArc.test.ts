import assert from "node:assert/strict";
import test from "node:test";
import { evaluateCubicBezierAtX } from "../shared/easing.js";
import {
  evaluateClipPose,
  evaluateFK,
  resolveSegmentBezierControls,
  sampleTrackAtFrame,
  unwrapEulerNear,
} from "../shared/kinematics.js";
import { eulerXYZDegFromQuat, quatFromEulerXYZDeg } from "../shared/math3d.js";
import type { Keyframe, RigClip, Vec3 } from "../shared/types.js";

test("wide authored arm swing (>180 deg) passes smoothly through forward/low arc without overhead flip", () => {
  const clip: RigClip = {
    version: 1,
    name: "inline-wide-arm-swing",
    rig: "R6",
    fps: 60,
    durationFrames: 24,
    loop: false,
    tracks: {
      Torso: [
        { frame: 0, pos: [0, -0.477, 0.19], rotDeg: [-41.7, 2.1, 0], easing: "Sine", direction: "InOut" },
        { frame: 24, pos: [0, -0.477, 0.19], rotDeg: [-41.7, 2.1, 0], easing: "Sine", direction: "InOut" },
      ],
      "Right Arm": [
        { frame: 0, rotDeg: [-50.3, 0.1, 13.9], easing: "Sine", direction: "InOut" },
        { frame: 12, rotDeg: [139.2, 16.8, -13.5], easing: "Sine", direction: "InOut" },
      ],
    },
  };

  for (let f = 1; f <= 11; f++) {
    const pose = evaluateClipPose(clip, f);
    const fk = evaluateFK(pose);
    // Previously shortest-path SLERP flipped Right Arm straight overhead (tipWorld.y = 4.69!)
    assert.ok(
      fk["Right Arm"].tipWorld[1] < 3.6,
      `Expected arm tip to swing low/forward at f=${f}, got y=${fk["Right Arm"].tipWorld[1].toFixed(2)}`
    );
  }

  const midPose = evaluateClipPose(clip, 6);
  assert.ok(
    midPose["Right Arm"].rotDeg[0] > 20 && midPose["Right Arm"].rotDeg[0] < 70,
    `Expected f6 Right Arm X near +44 deg, got ${midPose["Right Arm"].rotDeg[0].toFixed(1)}`
  );
});

test("normal <180 deg rotation and >270 deg wrap seam preserve shortest-path quaternion SLERP", () => {
  const normalKeys: Keyframe[] = [
    { frame: 0, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
    { frame: 10, rotDeg: [120, 0, 0], easing: "Linear", direction: "Out" },
  ];
  const midNormal = sampleTrackAtFrame(normalKeys, 5, 10, false);
  assert.ok(Math.abs(midNormal.rotDeg[0] - 60) < 1e-2);

  const wrapSeamKeys: Keyframe[] = [
    { frame: 0, rotDeg: [-170, 0, 0], easing: "Linear", direction: "Out" },
    { frame: 10, rotDeg: [170, 0, 0], easing: "Linear", direction: "Out" },
  ];
  const midWrap = sampleTrackAtFrame(wrapSeamKeys, 5, 10, false);
  const absX = Math.abs(midWrap.rotDeg[0]);
  assert.ok(absX > 175 && absX <= 185, `Expected short wrap seam near +/-180 deg, got ${midWrap.rotDeg[0]}`);
});

test("continuous unwrapEulerNear prevents +/-180 and gimbal dual jumps during drag across +-180 deg", () => {
  const angles = [-50, -15, 20, 60, 100, 140, 175, 190, 210];
  let prevRef: Vec3 = [-50, 10, 5];
  for (const a of angles) {
    const q = quatFromEulerXYZDeg([a, 10, 5]);
    const raw = eulerXYZDegFromQuat(q);
    const unwrapped = unwrapEulerNear(raw, prevRef);
    const jump = Math.max(
      Math.abs(unwrapped[0] - prevRef[0]),
      Math.abs(unwrapped[1] - prevRef[1]),
      Math.abs(unwrapped[2] - prevRef[2])
    );
    assert.ok(jump <= 45, `Unexpected Euler jump ${jump.toFixed(1)} at angle=${a}`);
    prevRef = unwrapped;
  }
  assert.ok(Math.abs(prevRef[0] - 210) < 0.1, `Expected continuous angle near 210, got ${prevRef[0]}`);
});

test("inserting keyframe inside Bezier span prevents temporal crossing without altering authored dv", () => {
  const keys: Keyframe[] = [
    {
      frame: 0,
      rotDeg: [0, 0, 0],
      easing: "Bezier",
      direction: "Out",
      rotTangents: { mode: "free", out: [{ dt: 16, dv: 160 }, { dt: 16, dv: 0 }, { dt: 16, dv: 0 }] },
    },
    { frame: 6, rotDeg: [45, 0, 0], easing: "Bezier", direction: "Out" },
    { frame: 24, rotDeg: [90, 0, 0], easing: "Bezier", direction: "Out" },
  ];
  const seg = resolveSegmentBezierControls(keys, 0, 1, "rot", 0, false, 24);
  assert.ok(seg.outHandle.dt + Math.abs(seg.inHandle.dt) <= 6 + 1e-6, "Time handles must not cross (x1 <= x2)");
  assert.equal(seg.outHandle.dv, 160, "Temporal overlap resolution must preserve authored outHandle.dv");
  const mid = sampleTrackAtFrame(keys, 3, 24, false);
  const graphMid = evaluateCubicBezierAtX(
    0,
    0,
    0 + seg.outHandle.dt,
    0 + seg.outHandle.dv,
    6 + seg.inHandle.dt,
    45 + seg.inHandle.dv,
    6,
    45,
    3
  );
  assert.ok(Number.isFinite(mid.rotDeg[0]));
  assert.ok(Math.abs(mid.rotDeg[0] - graphMid) < 1e-6, `Expected parity with resolved Bezier controls: ${mid.rotDeg[0]} vs ${graphMid}`);
});

test("looping clip sample right before durationFrames stays near end pose instead of snapping to f0", () => {
  const keys: Keyframe[] = [
    { frame: 0, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
    { frame: 24, rotDeg: [90, 0, 0], easing: "Linear", direction: "Out" },
  ];
  const endSample = sampleTrackAtFrame(keys, 24 - 1e-4, 24, true);
  assert.ok(endSample.rotDeg[0] > 89, `Expected end sample near 90 deg, got ${endSample.rotDeg[0]}`);
});
