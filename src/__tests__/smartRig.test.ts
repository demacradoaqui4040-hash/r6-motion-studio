import assert from "node:assert/strict";
import test from "node:test";
import {
  centerAndPlantFeet,
  createRestPose,
  evaluateFK,
  solveInteractiveFloorConstraint,
  type FloorConstraintAnchors,
} from "../shared/kinematics.js";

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
