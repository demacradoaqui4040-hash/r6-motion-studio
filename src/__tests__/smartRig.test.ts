import assert from "node:assert/strict";
import test from "node:test";
import {
  buildRbxanimJson,
  exportClipToLuau,
  exportClipToRbxmx,
} from "../shared/exporters.js";
import {
  applyAutoShouldersToClip,
  applyHeadLookAtToClip,
  applyOverlapStagger,
  applySoftArmClearance,
  centerAndPlantFeet,
  completeMirrorCycleLR,
  computeCenterOfMass,
  createRestPose,
  delayArmsBehindShoulders,
  detectSelfCollisions,
  evaluateClipPose,
  evaluateFK,
  findAdjacentClipKeyframes,
  hasDetachedLimbSockets,
  mirrorPoseLR,
  polishAnimeClip,
  reattachLimbSockets,
  resolveKeyframeTangentHandles,
  scaleClipDuration,
  solveHeadLookAt,
  solveInteractiveFloorConstraint,
  solveShoulderTwist,
  solveSmartHeadStabilize,
  stabilizeHeadAcrossClip,
  type FloorConstraintAnchors,
} from "../shared/kinematics.js";
import { eulerXYZDegFromQuat, quatFromEulerXYZDeg } from "../shared/math3d.js";
import type { RigClip } from "../shared/types.js";

test("Smart Follow moves feet naturally with Torso without detaching from hips", () => {
  const rest = createRestPose();
  const crouched = solveInteractiveFloorConstraint(
    rest,
    "Torso",
    { pos: [0, -0.35, 0] },
    undefined,
    { floorY: 0, pinFeet: false, stabilizeHead: true }
  );
  const crouchFk = evaluateFK(crouched);
  const anchors: FloorConstraintAnchors = {
    leftTip: crouchFk["Left Leg"].tipWorld,
    rightTip: crouchFk["Right Leg"].tipWorld,
    leftYawDeg: 0,
    rightYawDeg: 0,
  };

  const shifted = solveInteractiveFloorConstraint(
    crouched,
    "Torso",
    { pos: [2.2, -0.35, -1.8] },
    anchors,
    { floorY: 0, pinFeet: false, stabilizeHead: true }
  );
  const fk = evaluateFK(shifted);

  assert.ok(fk["Left Leg"].minY >= -0.003, `Expected Left Leg minY >= 0, got ${fk["Left Leg"].minY}`);
  assert.ok(fk["Right Leg"].minY >= -0.003, `Expected Right Leg minY >= 0, got ${fk["Right Leg"].minY}`);
  assert.ok(Math.abs(fk["Left Leg"].tipWorld[0] - fk.Torso.center[0]) < 1.2);
  assert.ok(Math.abs(fk["Left Leg"].tipWorld[2] - fk.Torso.center[2]) < 1.0);
  assert.ok(Math.abs(shifted["Left Leg"].pos[0]) <= 0.381);
  assert.ok(Math.abs(shifted["Left Leg"].pos[2]) <= 0.381);
  assert.ok(Math.abs(shifted["Right Leg"].pos[0]) <= 0.381);
  assert.ok(Math.abs(shifted["Right Leg"].pos[2]) <= 0.381);
});

test("Pin Feet holds small moves planted and triggers auto-step reach clamp on large Torso moves", () => {
  const rest = createRestPose();
  const restFk = evaluateFK(rest);
  const anchors: FloorConstraintAnchors = {
    leftTip: restFk["Left Leg"].tipWorld,
    rightTip: restFk["Right Leg"].tipWorld,
    leftYawDeg: 0,
    rightYawDeg: 0,
  };

  // Small move (0.35 st): feet stay anchored near original X/Z
  const smallStep = solveInteractiveFloorConstraint(
    rest,
    "Torso",
    { pos: [0.35, 0, 0] },
    anchors,
    { floorY: 0, pinFeet: true }
  );
  const smallFk = evaluateFK(smallStep);
  assert.ok(Math.abs(smallFk["Left Leg"].tipWorld[0] - restFk["Left Leg"].tipWorld[0]) < 0.25);
  assert.ok(smallFk["Left Leg"].minY >= -0.003);

  // Large move (3.0 st): auto-step prevents leg detachment (horizontal pos <= 0.38)
  const bigStep = solveInteractiveFloorConstraint(
    rest,
    "Torso",
    { pos: [3.0, 0, 0] },
    anchors,
    { floorY: 0, pinFeet: true }
  );
  const bigFk = evaluateFK(bigStep);
  assert.ok(bigFk["Left Leg"].minY >= -0.003);
  assert.ok(bigFk["Right Leg"].minY >= -0.003);
  assert.ok(Math.abs(bigStep["Left Leg"].pos[0]) <= 0.381);
  assert.ok(Math.abs(bigStep["Right Leg"].pos[0]) <= 0.381);
  assert.ok(bigFk["Left Leg"].tipWorld[0] > 1.5, "Expected feet to auto-step forward with Torso");
});

test("Standing Torso rotation counter-rotates grounded legs and stabilizes Head horizon", () => {
  const rest = createRestPose();
  const restFk = evaluateFK(rest);
  const turned = solveInteractiveFloorConstraint(
    rest,
    "Torso",
    { rotDeg: [-22, 35, 0] },
    undefined,
    { floorY: 0, pinFeet: false, stabilizeHead: true }
  );
  const turnedFk = evaluateFK(turned);

  assert.ok(turnedFk["Left Leg"].minY >= -0.003, `Left leg clipped: ${turnedFk["Left Leg"].minY}`);
  assert.ok(turnedFk["Right Leg"].minY >= -0.003, `Right leg clipped: ${turnedFk["Right Leg"].minY}`);
  // Legs should counter-rotate opposite to Torso's twist/pitch rather than staying at [0,0,0]
  assert.ok(
    Math.abs(turned["Left Leg"].rotDeg[1]) > 15,
    `Expected leg counter-rotation, got ${turned["Left Leg"].rotDeg}`
  );
  // Head horizon stabilization resists >40% of Torso's world yaw turn
  const headFwdDotRest =
    turnedFk.Head.forward[0] * restFk.Head.forward[0] +
    turnedFk.Head.forward[1] * restFk.Head.forward[1] +
    turnedFk.Head.forward[2] * restFk.Head.forward[2];
  const torsoFwdDotRest =
    turnedFk.Torso.forward[0] * restFk.Torso.forward[0] +
    turnedFk.Torso.forward[1] * restFk.Torso.forward[1] +
    turnedFk.Torso.forward[2] * restFk.Torso.forward[2];
  assert.ok(
    headFwdDotRest > torsoFwdDotRest,
    `Expected stabilized Head to stay closer to horizon than Torso (headDot=${headFwdDotRest}, torsoDot=${torsoFwdDotRest})`
  );
});

test("Locked joints are respected by Smart Rig solver and centerAndPlantFeet snaps legs back cleanly", () => {
  const pose = createRestPose();
  pose["Left Leg"].pos = [0.9, 0.2, -0.7];
  pose["Left Leg"].rotDeg = [14, 0, 0];
  pose["Right Leg"].pos = [-0.6, 0, 0.4];

  // Lock Left Leg so Torso crouch leaves Left Leg completely untouched
  const lockedRun = solveInteractiveFloorConstraint(
    pose,
    "Torso",
    { pos: [0, -0.25, 0] },
    undefined,
    { floorY: 0, lockedJoints: { "Left Leg": true } }
  );
  assert.deepEqual(lockedRun["Left Leg"], pose["Left Leg"]);

  // centerAndPlantFeet clears drifted horizontal leg offsets and seats sole on floorY = 0
  const centered = centerAndPlantFeet(pose, 0);
  const fk = evaluateFK(centered);
  assert.deepEqual(centered["Left Leg"].pos, [0, 0, 0]);
  assert.deepEqual(centered["Right Leg"].pos, [0, 0, 0]);
  const minY = Math.min(fk["Left Leg"].minY, fk["Right Leg"].minY);
  assert.ok(Math.abs(minY) < 0.01, `Expected lowest sole at Y=0, got ${minY}`);
});

test("Sprint Torso rotation decouples grounded & airborne legs without squat overwrite and keeps Head horizon", () => {
  const sprint = createRestPose();
  sprint.Torso = { pos: [0, -0.477, 0.19], rotDeg: [-41.7, 0, 0] };
  sprint.Head = { pos: [0, 0, 0], rotDeg: [20, 0, 0] };
  sprint["Right Leg"] = { pos: [0, 0, 0], rotDeg: [62, 0, 0] }; // forward stride grounded
  sprint["Left Leg"] = { pos: [0, 0, 0], rotDeg: [-42, 0, 0] }; // swung back airborne
  sprint["Right Arm"] = { pos: [0, 0, 0], rotDeg: [-50, 0, 12] };
  sprint["Left Arm"] = { pos: [0, 0, 0], rotDeg: [85, 0, -10] };

  const baseFk = evaluateFK(sprint);
  const turned = solveInteractiveFloorConstraint(
    sprint,
    "Torso",
    { rotDeg: [-41.7, 28, 8] },
    undefined,
    { floorY: 0, pinFeet: false, stabilizeHead: true, hipPivot: true }
  );
  const afterFk = evaluateFK(turned);

  const dot3Vec = (a: [number, number, number], b: [number, number, number]) =>
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

  // Both grounded Right Leg and airborne Left Leg must preserve their world orientation
  assert.ok(dot3Vec(afterFk["Right Leg"].up, baseFk["Right Leg"].up) > 0.99, "Grounded Right Leg twisted with Torso");
  assert.ok(dot3Vec(afterFk["Left Leg"].up, baseFk["Left Leg"].up) > 0.99, "Airborne Left Leg twisted with Torso");
  assert.ok(afterFk["Right Leg"].minY >= -0.003);
  // Waist/pelvis baseWorld must remain tightly anchored
  const pelvisDrift = Math.hypot(
    afterFk.Torso.baseWorld[0] - baseFk.Torso.baseWorld[0],
    afterFk.Torso.baseWorld[1] - baseFk.Torso.baseWorld[1],
    afterFk.Torso.baseWorld[2] - baseFk.Torso.baseWorld[2]
  );
  assert.ok(pelvisDrift < 0.03, `Expected hipPivot waist drift < 0.03, got ${pelvisDrift}`);
  // Head must resist most of Torso's world yaw turn
  assert.ok(dot3Vec(afterFk.Head.forward, baseFk.Head.forward) > 0.96, "Head did not stabilize against Torso twist");
});

test("isolateArms keeps both arms steady in world space during Torso twist", () => {
  const pose = createRestPose();
  pose["Left Arm"].rotDeg = [40, 10, -15];
  pose["Right Arm"].rotDeg = [-60, -5, 18];
  const baseFk = evaluateFK(pose);

  const twisted = solveInteractiveFloorConstraint(
    pose,
    "Torso",
    { rotDeg: [-15, 38, 12] },
    undefined,
    { floorY: 0, hipPivot: true, isolateArms: true }
  );
  const afterFk = evaluateFK(twisted);
  const dot = (a: [number, number, number], b: [number, number, number]) =>
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

  assert.ok(dot(afterFk["Left Arm"].up, baseFk["Left Arm"].up) > 0.99, "Left Arm rotated with Torso");
  assert.ok(dot(afterFk["Right Arm"].up, baseFk["Right Arm"].up) > 0.99, "Right Arm rotated with Torso");
  assert.ok(dot(afterFk["Left Arm"].forward, baseFk["Left Arm"].forward) > 0.99);
  assert.ok(dot(afterFk["Right Arm"].forward, baseFk["Right Arm"].forward) > 0.99);
});

test("hipPivot keeps pelvis world baseWorld anchored during deep forward lean", () => {
  const rest = createRestPose();
  const baseFk = evaluateFK(rest);
  const leaned = solveInteractiveFloorConstraint(
    rest,
    "Torso",
    { rotDeg: [-40, 0, 0] },
    undefined,
    { floorY: 0, hipPivot: true }
  );
  const afterFk = evaluateFK(leaned);
  const drift = Math.hypot(
    afterFk.Torso.baseWorld[0] - baseFk.Torso.baseWorld[0],
    afterFk.Torso.baseWorld[1] - baseFk.Torso.baseWorld[1],
    afterFk.Torso.baseWorld[2] - baseFk.Torso.baseWorld[2]
  );
  assert.ok(drift < 0.02, `Expected pelvis world baseWorld drift < 0.02, got ${drift}`);
  assert.ok(Math.min(afterFk["Left Leg"].minY, afterFk["Right Leg"].minY) >= -0.003);
});

test("completeMirrorCycleLR generates mirrored second half and seamless loop from half-stride keys", () => {
  const halfStride: RigClip = {
    version: 1,
    name: "half-sprint",
    rig: "R6",
    fps: 60,
    durationFrames: 24,
    loop: false,
    tracks: {
      Torso: [
        { frame: 0, pos: [0, -0.4, 0.1], rotDeg: [-35, 12, 0], easing: "Sine", direction: "InOut" },
        { frame: 6, pos: [0, -0.15, 0], rotDeg: [-35, 0, 0], easing: "Sine", direction: "InOut" },
      ],
      "Right Arm": [
        { frame: 0, rotDeg: [-50, 5, 14], easing: "Sine", direction: "InOut" },
        { frame: 6, rotDeg: [20, 0, 8], easing: "Sine", direction: "InOut" },
      ],
      "Left Arm": [
        { frame: 0, rotDeg: [110, -8, -16], easing: "Sine", direction: "InOut" },
        { frame: 6, rotDeg: [15, 0, -8], easing: "Sine", direction: "InOut" },
      ],
      "Right Leg": [{ frame: 0, rotDeg: [55, 0, 0], easing: "Sine", direction: "InOut" }],
      "Left Leg": [{ frame: 0, rotDeg: [-45, 0, 0], easing: "Sine", direction: "InOut" }],
    },
    markers: [],
  };

  const full = completeMirrorCycleLR(halfStride);
  assert.equal(full.loop, true);

  const pose0 = evaluateClipPose(full, 0);
  const pose6 = evaluateClipPose(full, 6);
  const pose12 = evaluateClipPose(full, 12);
  const pose18 = evaluateClipPose(full, 18);
  const pose24 = evaluateClipPose(full, 24);

  assert.deepEqual(pose12["Left Arm"].rotDeg, mirrorPoseLR(pose0)["Left Arm"].rotDeg);
  assert.deepEqual(pose12["Right Arm"].rotDeg, mirrorPoseLR(pose0)["Right Arm"].rotDeg);
  assert.deepEqual(pose12["Left Leg"].rotDeg, mirrorPoseLR(pose0)["Left Leg"].rotDeg);
  assert.deepEqual(pose18.Torso.rotDeg, mirrorPoseLR(pose6).Torso.rotDeg);
  assert.deepEqual(pose24["Right Arm"].rotDeg, pose0["Right Arm"].rotDeg);
});

test("Case B preserves wide running stride when lowering Torso and never drops feet underground", () => {
  const runPose = createRestPose();
  runPose["Left Leg"] = { pos: [0, 0, 0], rotDeg: [55, 0, 0] };
  runPose["Right Leg"] = { pos: [0, 0, 0], rotDeg: [-50, 0, 0] };
  const groundedRun = solveInteractiveFloorConstraint(runPose, "HumanoidRootPart", { pos: [0, 0, 0] }, undefined, 0);
  const baseFk = evaluateFK(groundedRun);

  // Lower Torso downward during stride; legs must keep their stride scissoring rather than resetting into a vertical squat
  const dropped = solveInteractiveFloorConstraint(
    groundedRun,
    "Torso",
    { pos: [0, groundedRun.Torso.pos[1] - 0.35, 0] },
    undefined,
    { floorY: 0, pinFeet: false, stabilizeHead: true }
  );
  const afterFk = evaluateFK(dropped);
  const dot = (a: [number, number, number], b: [number, number, number]) =>
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

  assert.ok(afterFk["Left Leg"].minY >= -0.003, `Left Leg clipped floor: ${afterFk["Left Leg"].minY}`);
  assert.ok(afterFk["Right Leg"].minY >= -0.003, `Right Leg clipped floor: ${afterFk["Right Leg"].minY}`);
  assert.ok(
    dot(afterFk["Left Leg"].up, baseFk["Left Leg"].up) > 0.99,
    "Lowering Torso in a wide stride overwrote Left Leg stride angle"
  );
  assert.ok(
    dot(afterFk["Right Leg"].up, baseFk["Right Leg"].up) > 0.99,
    "Lowering Torso in a wide stride overwrote Right Leg stride angle"
  );
});

test("mirrorPoseLR supports selective arms and legs scopes without flipping Torso or Head", () => {
  const pose = createRestPose();
  pose.Torso.rotDeg = [-12, 24, 6];
  pose.Head.rotDeg = [5, -18, 2];
  pose["Right Arm"] = { pos: [0.1, 0, -0.2], rotDeg: [70, 20, 15] };
  pose["Left Arm"] = { pos: [0, 0, 0], rotDeg: [-15, -5, -8] };
  pose["Right Leg"] = { pos: [0, 0, 0], rotDeg: [40, 12, 0] };
  pose["Left Leg"] = { pos: [0, 0, 0], rotDeg: [-30, 0, 0] };

  const armsOnly = mirrorPoseLR(pose, "arms");
  assert.deepEqual(armsOnly.Torso, pose.Torso);
  assert.deepEqual(armsOnly.Head, pose.Head);
  assert.deepEqual(armsOnly["Left Leg"], pose["Left Leg"]);
  assert.deepEqual(armsOnly["Right Leg"], pose["Right Leg"]);
  assert.deepEqual(armsOnly["Left Arm"], { pos: [-0.1, 0, -0.2], rotDeg: [70, -20, -15] });
  assert.deepEqual(armsOnly["Right Arm"], { pos: [-0, 0, 0], rotDeg: [-15, 5, 8] });

  const legsOnly = mirrorPoseLR(pose, "legs");
  assert.deepEqual(legsOnly.Torso, pose.Torso);
  assert.deepEqual(legsOnly.Head, pose.Head);
  assert.deepEqual(legsOnly["Left Arm"], pose["Left Arm"]);
  assert.deepEqual(legsOnly["Right Arm"], pose["Right Arm"]);
  assert.deepEqual(legsOnly["Left Leg"], { pos: [-0, 0, 0], rotDeg: [40, -12, -0] });
  assert.deepEqual(legsOnly["Right Leg"], { pos: [-0, 0, 0], rotDeg: [-30, -0, -0] });
});

test("reattachLimbSockets zeroes limb & head offsets while preserving rotations and Torso/HRP", () => {
  const pose = createRestPose();
  pose.HumanoidRootPart.pos = [1.5, 0.4, -0.5];
  pose.Torso.pos = [0, -0.2, 0.1];
  assert.equal(hasDetachedLimbSockets(pose), false);

  pose["Right Arm"].pos = [0.25, 0.15, -0.3];
  pose["Right Arm"].rotDeg = [45, 10, 0];
  pose.Head.pos = [0, 0.12, 0];
  assert.equal(hasDetachedLimbSockets(pose), true);

  const reattached = reattachLimbSockets(pose);
  assert.equal(hasDetachedLimbSockets(reattached), false);
  assert.deepEqual(reattached["Right Arm"], { pos: [0, 0, 0], rotDeg: [45, 10, 0] });
  assert.deepEqual(reattached.Head.pos, [0, 0, 0]);
  assert.deepEqual(reattached.HumanoidRootPart.pos, [1.5, 0.4, -0.5]);
  assert.deepEqual(reattached.Torso.pos, [0, -0.2, 0.1]);
});

test("findAdjacentClipKeyframes returns exact prev & next keyframes across all tracks", () => {
  const clip: RigClip = {
    version: 1,
    name: "adj-test",
    rig: "R6",
    fps: 60,
    durationFrames: 24,
    loop: false,
    tracks: {
      Torso: [
        { frame: 0, rotDeg: [0, 0, 0], easing: "Sine", direction: "Out" },
        { frame: 18, rotDeg: [10, 0, 0], easing: "Sine", direction: "Out" },
      ],
      "Right Arm": [
        { frame: 6, rotDeg: [40, 0, 0], easing: "Sine", direction: "Out" },
        { frame: 12, rotDeg: [80, 0, 0], easing: "Sine", direction: "Out" },
      ],
    },
  };

  assert.deepEqual(findAdjacentClipKeyframes(clip, 0), { prevFrame: null, nextFrame: 6 });
  assert.deepEqual(findAdjacentClipKeyframes(clip, 6), { prevFrame: 0, nextFrame: 12 });
  assert.deepEqual(findAdjacentClipKeyframes(clip, 10), { prevFrame: 6, nextFrame: 12 });
  assert.deepEqual(findAdjacentClipKeyframes(clip, 18), { prevFrame: 12, nextFrame: null });
});

test("Pure Torso rotation locks BOTH legs completely motionless in world space (standing & running stride)", () => {
  const dot = (a: [number, number, number], b: [number, number, number]) =>
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const dist3 = (a: [number, number, number], b: [number, number, number]) =>
    Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

  // 1) Standing rest pose + combined Pitch/Yaw/Roll twist, then back to [0,0,0]
  const rest = createRestPose();
  const restFk = evaluateFK(rest);
  const twistedRest = solveInteractiveFloorConstraint(
    rest,
    "Torso",
    { rotDeg: [-25, 65, 18] },
    undefined,
    { floorY: 0, pinFeet: false, hipPivot: true }
  );
  const twistedFk = evaluateFK(twistedRest);

  for (const leg of ["Left Leg", "Right Leg"] as const) {
    assert.ok(
      dist3(twistedFk[leg].center, restFk[leg].center) < 0.005,
      `Standing ${leg} center moved: ${dist3(twistedFk[leg].center, restFk[leg].center)}`
    );
    assert.ok(
      dist3(twistedFk[leg].tipWorld, restFk[leg].tipWorld) < 0.005,
      `Standing ${leg} tip moved: ${dist3(twistedFk[leg].tipWorld, restFk[leg].tipWorld)}`
    );
    assert.ok(dot(twistedFk[leg].up, restFk[leg].up) > 0.999);
    assert.ok(dot(twistedFk[leg].forward, restFk[leg].forward) > 0.999);
  }

  const returnedRest = solveInteractiveFloorConstraint(
    twistedRest,
    "Torso",
    { rotDeg: [0, 0, 0] },
    undefined,
    { floorY: 0, pinFeet: false, hipPivot: true }
  );
  for (const leg of ["Left Leg", "Right Leg"] as const) {
    assert.ok(
      Math.hypot(returnedRest[leg].pos[0], returnedRest[leg].pos[1], returnedRest[leg].pos[2]) < 0.005,
      `Expected ${leg}.pos back near [0,0,0], got ${returnedRest[leg].pos}`
    );
  }

  // 2) Running stride (one grounded leg + one airborne leg) + combined Pitch/Yaw/Roll twist
  const stride = createRestPose();
  stride["Left Leg"] = { pos: [0, 0, 0], rotDeg: [55, 0, 0] };
  stride["Right Leg"] = { pos: [0, 0, 0], rotDeg: [-48, 0, 0] };
  const groundedStride = solveInteractiveFloorConstraint(stride, "HumanoidRootPart", { pos: [0, 0, 0] }, undefined, 0);
  const strideFk = evaluateFK(groundedStride);

  const twistedStride = solveInteractiveFloorConstraint(
    groundedStride,
    "Torso",
    { rotDeg: [-25, 65, 18] },
    undefined,
    { floorY: 0, pinFeet: false, hipPivot: true }
  );
  const twistedStrideFk = evaluateFK(twistedStride);
  for (const leg of ["Left Leg", "Right Leg"] as const) {
    assert.ok(
      dist3(twistedStrideFk[leg].center, strideFk[leg].center) < 0.005,
      `Stride ${leg} center moved: ${dist3(twistedStrideFk[leg].center, strideFk[leg].center)}`
    );
    assert.ok(
      dist3(twistedStrideFk[leg].tipWorld, strideFk[leg].tipWorld) < 0.005,
      `Stride ${leg} tip moved: ${dist3(twistedStrideFk[leg].tipWorld, strideFk[leg].tipWorld)}`
    );
    assert.ok(dot(twistedStrideFk[leg].up, strideFk[leg].up) > 0.999);
    assert.ok(dot(twistedStrideFk[leg].forward, strideFk[leg].forward) > 0.999);
  }
});

test("solveShoulderTwist splits rotation across Shoulders + soft Torso, locks legs, and avoids rib clipping", () => {
  const rest = createRestPose();
  const restFk = evaluateFK(rest);

  const twisted = solveShoulderTwist(
    rest,
    [0, 45, 0],
    undefined,
    { floorY: 0, hipPivot: true, stabilizeHead: true, autoArmClearance: true }
  );
  const fk = evaluateFK(twisted);

  // Soft Torso rotation (~48% of 45 = ~21.6°)
  assert.ok(twisted.Torso.rotDeg[1] > 18 && twisted.Torso.rotDeg[1] < 25, `Torso yaw was ${twisted.Torso.rotDeg[1]}`);
  // Opposing shoulder push/pull on Left & Right Arm pos.z
  assert.ok(twisted["Left Arm"].pos[2] > 0.2, `Expected Left Arm +Z pull back, got ${twisted["Left Arm"].pos[2]}`);
  assert.ok(twisted["Right Arm"].pos[2] < -0.2, `Expected Right Arm -Z reach forward, got ${twisted["Right Arm"].pos[2]}`);

  // Legs completely locked in world space
  for (const leg of ["Left Leg", "Right Leg"] as const) {
    const d = Math.hypot(
      fk[leg].tipWorld[0] - restFk[leg].tipWorld[0],
      fk[leg].tipWorld[1] - restFk[leg].tipWorld[1],
      fk[leg].tipWorld[2] - restFk[leg].tipWorld[2]
    );
    assert.ok(d < 0.005, `Expected ${leg} locked in world space, moved ${d}`);
  }

  // Head keeps near-100% forward gaze
  const headDot =
    fk.Head.forward[0] * restFk.Head.forward[0] +
    fk.Head.forward[1] * restFk.Head.forward[1] +
    fk.Head.forward[2] * restFk.Head.forward[2];
  assert.ok(headDot > 0.998, `Expected Head gaze steady (~1.0), got ${headDot}`);

  // Zero Arm vs Torso/Head self-collisions
  const armHits = detectSelfCollisions(fk).filter(
    (h) => (h.partA === "Left Arm" || h.partA === "Right Arm") && (h.partB === "Torso" || h.partB === "Head")
  );
  assert.equal(armHits.length, 0);
});

test("Head Look-At & applyHeadLookAtToClip keep gaze fixed on world target across Torso twists", () => {
  const rest = createRestPose();
  const target: [number, number, number] = [3.5, 5.2, -9.0];
  const turned = solveInteractiveFloorConstraint(
    rest,
    "Torso",
    { rotDeg: [-20, -40, 10] },
    undefined,
    { floorY: 0, hipPivot: true, headLookAtTarget: target }
  );
  const fk = evaluateFK(turned);
  const dirToTarget = [
    target[0] - fk.Head.center[0],
    target[1] - fk.Head.center[1],
    target[2] - fk.Head.center[2],
  ];
  const len = Math.hypot(dirToTarget[0], dirToTarget[1], dirToTarget[2]);
  const gazeDot =
    (fk.Head.forward[0] * dirToTarget[0] +
      fk.Head.forward[1] * dirToTarget[1] +
      fk.Head.forward[2] * dirToTarget[2]) /
    len;
  assert.ok(gazeDot > 0.995, `Expected Head pointed directly at target, dot=${gazeDot}`);

  const clip: RigClip = {
    version: 1,
    name: "look-clip",
    rig: "R6",
    fps: 60,
    durationFrames: 12,
    loop: false,
    tracks: {
      Torso: [
        { frame: 0, rotDeg: [0, 0, 0], easing: "Sine", direction: "InOut" },
        { frame: 12, rotDeg: [-25, 45, 0], easing: "Sine", direction: "InOut" },
      ],
    },
  };
  const looked = applyHeadLookAtToClip(clip, target);
  assert.ok((looked.tracks.Head?.length ?? 0) >= 2 && (looked.tracks.Head?.length ?? 0) <= 5);
  const fk6 = evaluateFK(evaluateClipPose(looked, 6));
  const dx6 = target[0] - fk6.Head.center[0];
  const dy6 = target[1] - fk6.Head.center[1];
  const dz6 = target[2] - fk6.Head.center[2];
  const dLen6 = Math.hypot(dx6, dy6, dz6);
  const dot6 = (fk6.Head.forward[0] * dx6 + fk6.Head.forward[1] * dy6 + fk6.Head.forward[2] * dz6) / dLen6;
  assert.ok(dot6 > 0.995, `Expected clip mid-arc f6 Head pointed at target, dot=${dot6}`);
  const fk12 = evaluateFK(evaluateClipPose(looked, 12));
  const dx = target[0] - fk12.Head.center[0];
  const dy = target[1] - fk12.Head.center[1];
  const dz = target[2] - fk12.Head.center[2];
  const dLen = Math.hypot(dx, dy, dz);
  const dot12 = (fk12.Head.forward[0] * dx + fk12.Head.forward[1] * dy + fk12.Head.forward[2] * dz) / dLen;
  assert.ok(dot12 > 0.995, `Expected clip end Head pointed at target, dot=${dot12}`);
});

test("pinRightHand & applySoftArmClearance anchor hand tip and prevent ribcage clipping", () => {
  const pose = createRestPose();
  pose["Right Arm"] = { pos: [0, 0, 0], rotDeg: [50, 0, 0] };
  const startFk = evaluateFK(pose);
  const anchors: FloorConstraintAnchors = {
    rightHandTip: [...startFk["Right Arm"].tipWorld],
  };

  const twisted = solveInteractiveFloorConstraint(
    pose,
    "Torso",
    { rotDeg: [0, 32, 0] },
    anchors,
    { floorY: 0, hipPivot: true, pinRightHand: true }
  );
  const afterFk = evaluateFK(twisted);
  const tipDrift = Math.hypot(
    afterFk["Right Arm"].tipWorld[0] - startFk["Right Arm"].tipWorld[0],
    afterFk["Right Arm"].tipWorld[1] - startFk["Right Arm"].tipWorld[1],
    afterFk["Right Arm"].tipWorld[2] - startFk["Right Arm"].tipWorld[2]
  );
  assert.ok(tipDrift < 0.25, `Expected pinned Right Hand tip drift < 0.25, got ${tipDrift}`);

  // Deliberate arm penetration into Torso
  const clipped = createRestPose();
  clipped["Left Arm"] = { pos: [0.35, 0, 0], rotDeg: [0, 0, 0] };
  const preHits = detectSelfCollisions(evaluateFK(clipped));
  assert.ok(preHits.length > 0);
  const cleared = applySoftArmClearance(clipped);
  assert.ok(cleared["Left Arm"].pos[0] < clipped["Left Arm"].pos[0], "Expected soft clearance push outward");
});

test("applyOverlapStagger delays Head & Arms by +1f while preserving looping & f0", () => {
  const nonLoop: RigClip = {
    version: 1,
    name: "nonloop-overlap",
    rig: "R6",
    fps: 60,
    durationFrames: 16,
    loop: false,
    tracks: {
      Torso: [
        { frame: 0, rotDeg: [0, 0, 0], easing: "Sine", direction: "Out" },
        { frame: 6, rotDeg: [0, 30, 0], easing: "Sine", direction: "Out" },
      ],
      Head: [
        { frame: 0, rotDeg: [0, 0, 0], easing: "Sine", direction: "Out" },
        { frame: 6, rotDeg: [0, -20, 0], easing: "Sine", direction: "Out" },
      ],
      "Right Arm": [
        { frame: 0, rotDeg: [0, 0, 0], easing: "Sine", direction: "Out" },
        { frame: 6, rotDeg: [60, 0, 0], easing: "Sine", direction: "Out" },
      ],
    },
  };
  const staggered = applyOverlapStagger(nonLoop, 1);
  assert.deepEqual(staggered.tracks.Torso?.map((k) => k.frame), [0, 6]);
  assert.deepEqual(staggered.tracks.Head?.map((k) => k.frame), [0, 7]);
  assert.deepEqual(staggered.tracks["Right Arm"]?.map((k) => k.frame), [0, 7]);

  const loopClip: RigClip = {
    ...nonLoop,
    loop: true,
    durationFrames: 12,
    tracks: {
      Head: [
        { frame: 0, rotDeg: [0, 0, 0], easing: "Sine", direction: "InOut" },
        { frame: 6, rotDeg: [15, 0, 0], easing: "Sine", direction: "InOut" },
        { frame: 12, rotDeg: [0, 0, 0], easing: "Sine", direction: "InOut" },
      ],
    },
  };
  const loopStaggered = applyOverlapStagger(loopClip, 1);
  const p0 = evaluateClipPose(loopStaggered, 0).Head.rotDeg;
  const pEnd = evaluateClipPose(loopStaggered, 12).Head.rotDeg;
  assert.deepEqual(p0, pEnd);
  assert.ok(loopStaggered.tracks.Head?.some((k) => k.frame === 7));
});

test("computeCenterOfMass reports rest CoM balanced and large lean dynamic/overextended", () => {
  const restRep = computeCenterOfMass(evaluateFK(createRestPose()));
  assert.equal(restRep.balanceStatus, "balanced");
  assert.ok(restRep.offsetXZ < 0.1);

  const leaned = solveInteractiveFloorConstraint(
    createRestPose(),
    "Torso",
    { rotDeg: [-55, 0, 0] },
    undefined,
    { floorY: 0, hipPivot: true }
  );
  leaned["Right Arm"].rotDeg = [80, 0, 0];
  leaned["Left Arm"].rotDeg = [80, 0, 0];
  const leanRep = computeCenterOfMass(evaluateFK(leaned));
  assert.ok(leanRep.offsetXZ > 0.65, `Expected offsetXZ > 0.65 on deep forward lean, got ${leanRep.offsetXZ}`);
  assert.notEqual(leanRep.balanceStatus, "balanced");
});

test("counterBalance swings opposite arm & chest softly when advancing a leg", () => {
  const rest = createRestPose();
  const stride = solveInteractiveFloorConstraint(
    rest,
    "Left Leg",
    { rotDeg: [45, 0, 0] },
    undefined,
    { floorY: 0, counterBalance: true, stabilizeHead: true }
  );
  assert.ok(stride["Right Arm"].rotDeg[0] > 20, `Expected Right Arm counter-swing, got ${stride["Right Arm"].rotDeg[0]}`);
  assert.ok(stride["Left Arm"].rotDeg[0] < -14, `Expected Left Arm back-swing, got ${stride["Left Arm"].rotDeg[0]}`);
  assert.ok(Math.abs(stride.Torso.rotDeg[1]) > 4, `Expected subtle Torso counter-twist, got ${stride.Torso.rotDeg[1]}`);
});

test("Cyclic C1 loop tangents compute matching non-zero periodic slopes across f0 <-> fEnd seam", () => {
  const keys = [
    { frame: 0, rotDeg: [0, 0, 0] as [number, number, number], easing: "Bezier" as const, direction: "InOut" as const },
    { frame: 6, rotDeg: [45, 0, 0] as [number, number, number], easing: "Bezier" as const, direction: "InOut" as const },
    { frame: 18, rotDeg: [-45, 0, 0] as [number, number, number], easing: "Bezier" as const, direction: "InOut" as const },
    { frame: 24, rotDeg: [0, 0, 0] as [number, number, number], easing: "Bezier" as const, direction: "InOut" as const },
  ];
  const h0 = resolveKeyframeTangentHandles(keys, 0, "rot", 0, true, 24);
  const hEnd = resolveKeyframeTangentHandles(keys, 3, "rot", 0, true, 24);
  assert.ok(h0.outHandle.dv > 10, `Expected positive periodic velocity at f0, got dv=${h0.outHandle.dv}`);
  assert.ok(Math.abs(h0.outHandle.dv - hEnd.outHandle.dv) < 0.05);
  assert.ok(Math.abs(h0.inHandle.dv - hEnd.inHandle.dv) < 0.05);
});

test("polishAnimeClip preserves Extreme Lock poses & Constant hitstops while upgrading flow & C1 loops", () => {
  const strikeClip: RigClip = {
    version: 1,
    name: "strike-polish",
    rig: "R6",
    fps: 60,
    durationFrames: 26,
    loop: false,
    tracks: {
      Torso: [
        { frame: 0, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 8, rotDeg: [0, 42, 0], easing: "Linear", direction: "Out" },
        { frame: 10, rotDeg: [0, 42, 0], easing: "Constant", direction: "Out" },
        { frame: 20, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
      ],
      "Right Arm": [
        { frame: 0, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 4, rotDeg: [-40, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 8, rotDeg: [95, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 18, rotDeg: [95, 0, 0], easing: "Linear", direction: "Out" },
      ],
    },
  };

  // "clean" keeps poses verbatim and converts linear moves to Bezier
  const cleaned = polishAnimeClip(strikeClip, { preset: "clean" });
  assert.equal(cleaned.tracks.Torso?.find((k) => k.frame === 10)?.easing, "Constant");
  assert.equal(cleaned.tracks["Right Arm"]?.find((k) => k.frame === 8)?.easing, "Bezier");
  assert.deepEqual(cleaned.tracks["Right Arm"]?.find((k) => k.frame === 8)?.rotDeg, [95, 0, 0]);

  // "anime" keeps Extreme Lock poses, authors snappy asymmetric "free" Bezier, adds micro-settle, and exports cleanly
  const polished = polishAnimeClip(strikeClip, { preset: "anime", intensity: 0.8 });
  const armTrack = polished.tracks["Right Arm"] ?? [];
  const strikeKey = armTrack.find((k) => Math.round(k.frame) >= 8 && k.rotDeg[0] >= 94);
  assert.ok(strikeKey, "Expected extreme strike pose preserved");
  assert.equal(strikeKey!.rotDeg[0], 95, "Extreme strike pose must never be smoothed down");
  assert.equal(polished.tracks.Torso?.find((k) => k.frame === 10)?.easing, "Constant", "Hitstop must remain Constant");
  // Fast span f4->f8 receives free asymmetric Bezier
  const windupKey = armTrack.find((k) => Math.round(k.frame) >= 4 && k.rotDeg[0] <= -39);
  assert.equal(windupKey?.rotTangents?.mode, "free");

  // Roblox export fidelity: 0 raw "Bezier" strings in .rbxanim, valid .rbxmx & .luau, floor & arm-clearance safe
  const rbxanim = buildRbxanimJson(polished);
  const badEasing = rbxanim.kfs.some((row) => Object.values(row.kf).some(([, style]) => style === "Bezier"));
  assert.equal(badEasing, false, "buildRbxanimJson must never emit unmapped 'Bezier' string");
  assert.ok(exportClipToRbxmx(polished).includes('<Item class="KeyframeSequence"'));
  assert.ok(exportClipToLuau(polished).includes("--!strict"));

  for (let f = 0; f <= polished.durationFrames; f++) {
    const fk = evaluateFK(evaluateClipPose(polished, f));
    const minY = Math.min(fk["Left Leg"].minY, fk["Right Leg"].minY);
    assert.ok(minY >= -0.005, `Foot dipped below floor at f${f}: ${minY}`);
  }

  // "flow" on looping clip preserves loop equality Pose(0) === Pose(durationFrames) & 0 rib clipping
  const loopRun: RigClip = {
    version: 1,
    name: "loop-run-polish",
    rig: "R6",
    fps: 60,
    durationFrames: 24,
    loop: true,
    tracks: {
      Torso: [
        { frame: 0, rotDeg: [-30, 18, 0], easing: "Linear", direction: "Out" },
        { frame: 6, rotDeg: [-30, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 12, rotDeg: [-30, -18, 0], easing: "Linear", direction: "Out" },
        { frame: 18, rotDeg: [-30, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 24, rotDeg: [-30, 18, 0], easing: "Linear", direction: "Out" },
      ],
      "Right Arm": [
        { frame: 0, rotDeg: [-45, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 12, rotDeg: [75, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 24, rotDeg: [-45, 0, 0], easing: "Linear", direction: "Out" },
      ],
    },
  };
  const flowed = polishAnimeClip(loopRun, { preset: "flow", intensity: 0.75 });
  assert.deepEqual(evaluateClipPose(flowed, 0), evaluateClipPose(flowed, 24));
  const armHits = detectSelfCollisions(evaluateFK(evaluateClipPose(flowed, 6))).filter(
    (h) => (h.partA === "Left Arm" || h.partA === "Right Arm") && h.partB === "Torso"
  );
  assert.equal(armHits.length, 0);
});

test("Smart Head v2: Look-At is strictly idempotent, gimbal-roll-free, and 360-degree owl-neck safe", () => {
  // 1) Idempotency on a close target (zero forward/back feedback oscillation across 10 iterations)
  let pose = createRestPose();
  pose.Torso.rotDeg = [-28, 18, 6];
  const closeTarget: [number, number, number] = [0.6, 5.1, -1.8];
  const firstRot = solveHeadLookAt(pose, closeTarget);
  pose.Head.rotDeg = [...firstRot];
  for (let i = 0; i < 10; i++) {
    const nextRot = solveHeadLookAt(pose, closeTarget);
    assert.deepEqual(nextRot, firstRot, `Iteration ${i} oscillated: ${nextRot} vs ${firstRot}`);
    pose.Head.rotDeg = [...nextRot];
  }

  // 2) Elevated side target: accurate gaze dot + near-zero world horizon roll
  const sidePose = createRestPose();
  const sideTarget: [number, number, number] = [6, 7, -3];
  sidePose.Head.rotDeg = solveHeadLookAt(sidePose, sideTarget);
  const sideFk = evaluateFK(sidePose);
  const dx = sideTarget[0] - sideFk.Head.center[0];
  const dy = sideTarget[1] - sideFk.Head.center[1];
  const dz = sideTarget[2] - sideFk.Head.center[2];
  const len = Math.hypot(dx, dy, dz);
  const gazeDot = (sideFk.Head.forward[0] * dx + sideFk.Head.forward[1] * dy + sideFk.Head.forward[2] * dz) / len;
  assert.ok(gazeDot > 0.99, `Expected side gazeDot > 0.99, got ${gazeDot}`);
  assert.ok(Math.abs(sideFk.Head.right[1]) < 0.05, `Expected near-zero roll right[1], got ${sideFk.Head.right[1]}`);

  // 3) Full 360-degree sweep around character in 5-degree steps: C1 continuous, no owl neck, always upright
  const rest = createRestPose();
  let prevFwd: [number, number, number] | null = null;
  for (let deg = 0; deg <= 360; deg += 5) {
    const rad = (deg * Math.PI) / 180;
    const tgt: [number, number, number] = [Math.sin(rad) * 5, 4.5, -Math.cos(rad) * 5];
    const p = createRestPose();
    p.Head.rotDeg = solveHeadLookAt(p, tgt);
    const fk = evaluateFK(p);
    assert.ok(fk.Head.up[1] > 0.5, `Head flipped upside down at ${deg} deg (up[1]=${fk.Head.up[1]})`);
    const localYaw = Math.abs((Math.atan2(-fk.Head.forward[0], -fk.Head.forward[2]) * 180) / Math.PI);
    assert.ok(localYaw <= 85, `Owl-neck exceeded 85 deg at ${deg} deg (yaw=${localYaw})`);
    if (prevFwd) {
      const stepDot =
        prevFwd[0] * fk.Head.forward[0] + prevFwd[1] * fk.Head.forward[1] + prevFwd[2] * fk.Head.forward[2];
      const stepDeg = (Math.acos(Math.max(-1, Math.min(1, stepDot))) * 180) / Math.PI;
      assert.ok(stepDeg < 22, `Discontinuous head jump of ${stepDeg.toFixed(1)} deg at ${deg} deg`);
    }
    prevFwd = fk.Head.forward;
  }
});

test("Smart Head v2: Auto-Cabeza quaternion stabilization stays smooth through +-90 deg Torso yaw", () => {
  let prevRot: [number, number, number] = [0, 0, 0];
  let prevHeadFwd: [number, number, number] | null = null;
  let prevYaw: number | null = null;
  for (const yaw of [75, 85, 89, 90, 91, 95, 105]) {
    const baseHeadQ = quatFromEulerXYZDeg([0, 0, 0]);
    const candTorsoQ = quatFromEulerXYZDeg([-12, yaw, 4]);
    const rot = solveSmartHeadStabilize(baseHeadQ, candTorsoQ, prevRot, 0.06);
    const pose = createRestPose();
    pose.Torso.rotDeg = [-12, yaw, 4];
    pose.Head.rotDeg = rot;
    const fk = evaluateFK(pose);
    if (prevHeadFwd && prevYaw !== null) {
      const stepDot =
        prevHeadFwd[0] * fk.Head.forward[0] +
        prevHeadFwd[1] * fk.Head.forward[1] +
        prevHeadFwd[2] * fk.Head.forward[2];
      const stepDeg = (Math.acos(Math.max(-1, Math.min(1, stepDot))) * 180) / Math.PI;
      const dTorso = yaw - prevYaw;
      assert.ok(
        stepDeg <= dTorso + 1.5,
        `Gimbal spike ${stepDeg.toFixed(2)} deg for ${dTorso} deg Torso step at yaw=${yaw}`
      );
    }
    prevYaw = yaw;
    prevRot = rot;
    prevHeadFwd = fk.Head.forward;
  }
});

test("Smart Head v2: sprint with Constant key, floor dip, and noisy Head keys polishes & stabilizes with 0 flicker", () => {
  // Mirrors real ego-sprint failure conditions: -42 deg forward lean, Constant key at f30,
  // deep leg stride dipping below Y=0 between Torso keys, and 1-frame Head jitter spikes.
  const sprintClip: RigClip = {
    version: 1,
    name: "ego-sprint-flicker-repro",
    rig: "R6",
    fps: 60,
    durationFrames: 32,
    loop: true,
    tracks: {
      Torso: [
        { frame: 0, pos: [0, -0.48, 0.19], rotDeg: [-41.6, -5, -2], easing: "Bezier", direction: "InOut" },
        { frame: 8, pos: [0, -0.64, 0.18], rotDeg: [-41.8, 4.2, 1.8], easing: "Bezier", direction: "InOut" },
        { frame: 16, pos: [0, -0.48, 0.19], rotDeg: [-41.6, 7.7, 1.1], easing: "Bezier", direction: "InOut" },
        { frame: 24, pos: [0, -0.64, 0.18], rotDeg: [-41.8, -4.2, -1.8], easing: "Bezier", direction: "InOut" },
        { frame: 30, pos: [0, -0.48, 0.19], rotDeg: [-41.7, -2.2, -1.9], easing: "Constant", direction: "InOut" },
        { frame: 32, pos: [0, -0.48, 0.19], rotDeg: [-41.6, -5, -2], easing: "Bezier", direction: "InOut" },
      ],
      Head: [
        { frame: 0, rotDeg: [38.7, 5.6, -1.6], easing: "Bezier", direction: "Out" },
        { frame: 17, rotDeg: [36.0, -7.0, 3.2], easing: "Bezier", direction: "Out" },
        { frame: 18, rotDeg: [42.3, -6.3, 2.8], easing: "Bezier", direction: "Out" },
        { frame: 19, rotDeg: [36.3, -6.0, 0.8], easing: "Bezier", direction: "Out" },
        { frame: 26, rotDeg: [40.6, 4.6, -1.4], easing: "Bezier", direction: "Out" },
        { frame: 29, rotDeg: [36.0, 4.7, -1.0], easing: "Bezier", direction: "Out" },
        { frame: 32, rotDeg: [39.0, 5.6, -1.6], easing: "Bezier", direction: "Out" },
      ],
      "Left Leg": [
        { frame: 0, pos: [0, -0.52, 0], rotDeg: [-81, 0, 7], easing: "Bezier", direction: "InOut" },
        { frame: 13, pos: [0, 0.64, -0.38], rotDeg: [87, 0, 2], easing: "Bezier", direction: "InOut" },
        { frame: 18, pos: [0, -0.55, 0], rotDeg: [-30, 0, 5], easing: "Bezier", direction: "InOut" },
        { frame: 32, pos: [0, -0.52, 0], rotDeg: [-81, 0, 7], easing: "Bezier", direction: "InOut" },
      ],
      "Right Leg": [
        { frame: 0, pos: [0, 0.67, -0.5], rotDeg: [76, 5, -5], easing: "Bezier", direction: "InOut" },
        { frame: 16, pos: [0, -0.5, 0], rotDeg: [-81, 0, -9], easing: "Bezier", direction: "InOut" },
        { frame: 26, pos: [0, 0.9, -0.38], rotDeg: [45, 0, -2], easing: "Bezier", direction: "InOut" },
        { frame: 32, pos: [0, 0.67, -0.5], rotDeg: [76, 5, -5], easing: "Bezier", direction: "InOut" },
      ],
    },
  };

  const assertSmoothHead = (c: RigClip, label: string) => {
    let prevFwd: [number, number, number] | null = null;
    for (let f = 0; f <= c.durationFrames; f++) {
      const fk = evaluateFK(evaluateClipPose(c, f));
      if (prevFwd) {
        const dot =
          prevFwd[0] * fk.Head.forward[0] + prevFwd[1] * fk.Head.forward[1] + prevFwd[2] * fk.Head.forward[2];
        const stepDeg = (Math.acos(Math.max(-1, Math.min(1, dot))) * 180) / Math.PI;
        assert.ok(stepDeg < 2.5, `${label} flickered ${stepDeg.toFixed(2)} deg at f${f}`);
      }
      prevFwd = fk.Head.forward;
    }
    const p0 = evaluateClipPose(c, 0);
    const pEnd = evaluateClipPose(c, c.durationFrames);
    assert.deepEqual(pEnd.Head.rotDeg, p0.Head.rotDeg, `${label} loop seam Head mismatch`);
  };

  const stabilized = stabilizeHeadAcrossClip(sprintClip, { mode: "horizon" });
  assertSmoothHead(stabilized, "stabilizeHeadAcrossClip(horizon)");

  const flowLook = polishAnimeClip(sprintClip, {
    preset: "flow",
    intensity: 0.75,
    headLookAtTarget: [0, 4.4, -4.5],
  });
  assertSmoothHead(flowLook, "polishAnimeClip(flow + Look-At)");

  const animeHorizon = polishAnimeClip(sprintClip, {
    preset: "anime",
    intensity: 0.8,
    stabilizeHead: true,
  });
  assertSmoothHead(animeHorizon, "polishAnimeClip(anime + stabilizeHead)");
});

test("Auto-Hombro couples arm swing with clavicle push/shrug, chest follow, locked legs & clean return", () => {
  const rest = createRestPose();
  const restFk = evaluateFK(rest);

  const forwardArm = solveInteractiveFloorConstraint(
    rest,
    "Right Arm",
    { rotDeg: [65, 0, 8] },
    undefined,
    { floorY: 0, hipPivot: true, stabilizeHead: true, autoShoulder: true }
  );
  assert.ok(forwardArm["Right Arm"].pos[2] < -0.1, `Expected -Z clavicle protraction, got ${forwardArm["Right Arm"].pos[2]}`);
  assert.ok(forwardArm.Torso.rotDeg[1] > 4, `Expected gentle +Y chest follow, got ${forwardArm.Torso.rotDeg[1]}`);

  const overhead = solveInteractiveFloorConstraint(
    rest,
    "Right Arm",
    { rotDeg: [130, 0, 20] },
    undefined,
    { floorY: 0, hipPivot: true, stabilizeHead: true, autoShoulder: true }
  );
  assert.ok(overhead["Right Arm"].pos[1] > 0.08, `Expected overhead clavicle shrug +Y, got ${overhead["Right Arm"].pos[1]}`);

  // Legs must remain 100% locked in world space when chest follows
  const fwdFk = evaluateFK(forwardArm);
  for (const leg of ["Left Leg", "Right Leg"] as const) {
    const drift = Math.hypot(
      fwdFk[leg].tipWorld[0] - restFk[leg].tipWorld[0],
      fwdFk[leg].tipWorld[1] - restFk[leg].tipWorld[1],
      fwdFk[leg].tipWorld[2] - restFk[leg].tipWorld[2]
    );
    assert.ok(drift < 0.005, `Expected ${leg} locked in world space, moved ${drift}`);
  }

  // Returning to rest cleanly zeroes clavicle & chest
  const backToRest = solveInteractiveFloorConstraint(
    forwardArm,
    "Right Arm",
    { rotDeg: [0, 0, 0] },
    undefined,
    { floorY: 0, hipPivot: true, stabilizeHead: true, autoShoulder: true }
  );
  assert.ok(Math.abs(backToRest["Right Arm"].pos[2]) < 0.005);
  assert.ok(Math.abs(backToRest.Torso.rotDeg[1]) < 0.05);
});

test("applyAutoShouldersToClip & scaleClipDuration keep poses intact, zero clipping, and scale proportionally", () => {
  const walkClip: RigClip = {
    version: 1,
    name: "walk-cycle",
    rig: "R6",
    fps: 60,
    durationFrames: 30,
    loop: true,
    tracks: {
      Torso: [
        { frame: 0, pos: [0, -0.05, 0], rotDeg: [-6, 0, 0], easing: "Bezier", direction: "InOut" },
        { frame: 15, pos: [0, -0.05, 0], rotDeg: [-6, 0, 0], easing: "Bezier", direction: "InOut" },
        { frame: 30, pos: [0, -0.05, 0], rotDeg: [-6, 0, 0], easing: "Bezier", direction: "InOut" },
      ],
      "Right Arm": [
        { frame: 0, rotDeg: [42, 0, 5], easing: "Bezier", direction: "InOut", rotTangents: { mode: "free", in: [{ dt: -5, dv: 0 }, { dt: -5, dv: 0 }, { dt: -5, dv: 0 }], out: [{ dt: 5, dv: -20 }, { dt: 5, dv: 0 }, { dt: 5, dv: 0 }] } },
        { frame: 15, rotDeg: [-36, 0, 5], easing: "Bezier", direction: "InOut" },
        { frame: 30, rotDeg: [42, 0, 5], easing: "Bezier", direction: "InOut" },
      ],
      "Left Arm": [
        { frame: 0, rotDeg: [-36, 0, -5], easing: "Bezier", direction: "InOut" },
        { frame: 15, rotDeg: [42, 0, -5], easing: "Bezier", direction: "InOut" },
        { frame: 30, rotDeg: [-36, 0, -5], easing: "Bezier", direction: "InOut" },
      ],
    },
    markers: [{ frame: 15, label: "Step", kind: "footstep" }],
  };

  const coupled = applyAutoShouldersToClip(walkClip, { strength: 1.0, leadFrames: 2 });
  // Authored arm rotations remain untouched
  assert.deepEqual(coupled.tracks["Right Arm"]?.[0].rotDeg, [42, 0, 5]);
  assert.deepEqual(coupled.tracks["Right Arm"]?.[1].rotDeg, [-36, 0, 5]);
  // Clavicle offsets added smoothly & loop seam closed
  assert.ok((coupled.tracks["Right Arm"]?.[0].pos?.[2] ?? 0) < -0.08);
  assert.deepEqual(coupled.tracks["Right Arm"]?.[2].pos, coupled.tracks["Right Arm"]?.[0].pos);
  // Subtle chest follow generated on flat Torso
  assert.ok((coupled.tracks.Torso?.[0].rotDeg[1] ?? 0) > 3);
  assert.deepEqual(coupled.tracks.Torso?.[2], { ...coupled.tracks.Torso?.[2], rotDeg: coupled.tracks.Torso?.[0].rotDeg });
  // Zero arm-torso ribcage clipping
  const hits = detectSelfCollisions(evaluateFK(evaluateClipPose(coupled, 0))).filter(
    (h) => (h.partA === "Left Arm" || h.partA === "Right Arm") && h.partB === "Torso"
  );
  assert.equal(hits.length, 0);

  // Proportional tempo scale 30f -> 45f (1.5x slower)
  const slower = scaleClipDuration(coupled, 45);
  assert.equal(slower.durationFrames, 45);
  assert.deepEqual(slower.tracks["Right Arm"]?.map((k) => k.frame), [0, 23, 45]);
  assert.equal(slower.tracks["Right Arm"]?.[0].rotTangents?.out?.[0].dt, 7.5);
  assert.equal(slower.markers?.[0].frame, 23);
  assert.deepEqual(evaluateClipPose(slower, 0), evaluateClipPose(slower, 45));

  // Flow polish auto-enables loop + closes missing f[dur] endpoint cleanly
  const unclosedLoop: RigClip = {
    version: 1,
    name: "unclosed-flow",
    rig: "R6",
    fps: 60,
    durationFrames: 24,
    loop: false,
    tracks: {
      Torso: [
        { frame: 0, rotDeg: [-15, 10, 0], easing: "Linear", direction: "Out" },
        { frame: 12, rotDeg: [-15, -10, 0], easing: "Linear", direction: "Out" },
      ],
    },
  };
  const flowed = polishAnimeClip(unclosedLoop, { preset: "flow", intensity: 0.75 });
  assert.equal(flowed.loop, true);
  assert.equal(flowed.tracks.Torso?.[flowed.tracks.Torso.length - 1].frame, 24);
  assert.deepEqual(evaluateClipPose(flowed, 0), evaluateClipPose(flowed, 24));
});

test("delayArmsBehindShoulders lags arms behind leading shoulders cleanly on loop and non-loop clips", () => {
  const loopClip: RigClip = {
    name: "arm-lag-walk",
    fps: 30,
    durationFrames: 24,
    loop: true,
    priority: "Movement",
    updatedAt: new Date(0).toISOString(),
    tracks: {
      Torso: [
        { frame: 0, rotDeg: [0, 12, 0], easing: "Bezier", direction: "InOut", rotTangents: { mode: "auto_clamped" } },
        { frame: 12, rotDeg: [0, -12, 0], easing: "Bezier", direction: "InOut", rotTangents: { mode: "auto_clamped" } },
        { frame: 24, rotDeg: [0, 12, 0], easing: "Bezier", direction: "InOut", rotTangents: { mode: "auto_clamped" } },
      ],
      Head: [
        { frame: 0, rotDeg: [0, -8, 0], easing: "Cubic", direction: "InOut" },
        { frame: 24, rotDeg: [0, -8, 0], easing: "Cubic", direction: "InOut" },
      ],
      "Left Leg": [
        { frame: 0, rotDeg: [-30, 0, 0], easing: "Cubic", direction: "InOut" },
        { frame: 12, rotDeg: [30, 0, 0], easing: "Cubic", direction: "InOut" },
        { frame: 24, rotDeg: [-30, 0, 0], easing: "Cubic", direction: "InOut" },
      ],
      "Left Arm": [
        { frame: 0, pos: [0, 0.08, -0.14], rotDeg: [45, 0, -8], easing: "Bezier", direction: "InOut", rotTangents: { mode: "auto_clamped" } },
        { frame: 12, pos: [0, 0.08, 0.14], rotDeg: [-45, 0, -8], easing: "Bezier", direction: "InOut", rotTangents: { mode: "auto_clamped" } },
        { frame: 24, pos: [0, 0.08, -0.14], rotDeg: [45, 0, -8], easing: "Bezier", direction: "InOut", rotTangents: { mode: "auto_clamped" } },
      ],
      "Right Arm": [
        { frame: 0, pos: [0, 0.08, 0.14], rotDeg: [-45, 0, 8], easing: "Bezier", direction: "InOut", rotTangents: { mode: "auto_clamped" } },
        { frame: 12, pos: [0, 0.08, -0.14], rotDeg: [45, 0, 8], easing: "Bezier", direction: "InOut", rotTangents: { mode: "auto_clamped" } },
        { frame: 24, pos: [0, 0.08, 0.14], rotDeg: [-45, 0, 8], easing: "Bezier", direction: "InOut", rotTangents: { mode: "auto_clamped" } },
      ],
    },
  };

  const lagged = delayArmsBehindShoulders(loopClip, 2);
  const stripUndefined = (v: unknown) => JSON.parse(JSON.stringify(v));
  assert.deepEqual(stripUndefined(lagged.tracks.Torso), stripUndefined(loopClip.tracks.Torso));
  assert.deepEqual(stripUndefined(lagged.tracks.Head), stripUndefined(loopClip.tracks.Head));
  assert.deepEqual(stripUndefined(lagged.tracks["Left Leg"]), stripUndefined(loopClip.tracks["Left Leg"]));

  // Leading shoulder clavicle pos remains synced at f0 ahead of arm peak at f2
  const f0 = evaluateClipPose(lagged, 0)["Left Arm"];
  const f2 = evaluateClipPose(lagged, 2)["Left Arm"];
  assert.ok(Math.abs(f0.pos[2] - -0.14) < 0.01, `expected leading shoulder pos z ~ -0.14 at f0, got ${f0.pos[2]}`);
  assert.ok(f2.rotDeg[0] > 40 && f2.rotDeg[0] > f0.rotDeg[0], `expected delayed arm peak at f2 (${f2.rotDeg[0]}) > f0 (${f0.rotDeg[0]})`);

  // Seamless loop seam closure Pose(0) === Pose(24)
  assert.deepEqual(evaluateClipPose(lagged, 0), evaluateClipPose(lagged, 24));

  // No ribcage clipping on delayed frames
  for (const probeFrame of [0, 2, 12, 14]) {
    const collisions = detectSelfCollisions(evaluateFK(evaluateClipPose(lagged, probeFrame)));
    const torsoClip = collisions.some(
      (c) => (c.a === "Torso" && (c.b === "Left Arm" || c.b === "Right Arm")) ||
             (c.b === "Torso" && (c.a === "Left Arm" || c.a === "Right Arm"))
    );
    assert.equal(torsoClip, false, `unexpected torso-arm collision at frame ${probeFrame}`);
  }

  // Non-loop clip keeps f0 anchored while shifting subsequent peaks by +1f
  const nonLoopClip: RigClip = {
    name: "arm-lag-strike",
    fps: 30,
    durationFrames: 12,
    loop: false,
    priority: "Action",
    updatedAt: new Date(0).toISOString(),
    tracks: {
      "Right Arm": [
        { frame: 0, rotDeg: [0, 0, 8], easing: "Cubic", direction: "InOut" },
        { frame: 4, rotDeg: [70, 0, 8], easing: "Cubic", direction: "InOut" },
        { frame: 12, rotDeg: [0, 0, 8], easing: "Cubic", direction: "InOut" },
      ],
    },
  };
  const shiftedNonLoop = delayArmsBehindShoulders(nonLoopClip, 1);
  const keys = shiftedNonLoop.tracks["Right Arm"] ?? [];
  assert.equal(keys[0]?.frame, 0);
  const f4 = evaluateClipPose(shiftedNonLoop, 4)["Right Arm"];
  const f5 = evaluateClipPose(shiftedNonLoop, 5)["Right Arm"];
  assert.ok(f5.rotDeg[0] > 60 && f5.rotDeg[0] > f4.rotDeg[0], `expected delayed non-loop peak at f5 (${f5.rotDeg[0]}) > f4 (${f4.rotDeg[0]})`);
  assert.ok(f4.pos.some((v) => Math.abs(v) > 1e-3), "expected synthesized leading shoulder pos at original peak f4");
});
