import assert from "node:assert/strict";
import test from "node:test";
import {
  centerAndPlantFeet,
  completeMirrorCycleLR,
  createRestPose,
  evaluateClipPose,
  evaluateFK,
  mirrorPoseLR,
  solveInteractiveFloorConstraint,
  type FloorConstraintAnchors,
} from "../shared/kinematics.js";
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
