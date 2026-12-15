import assert from "node:assert/strict";
import test from "node:test";
import {
  createRestPose,
  evaluateFK,
  solveInteractiveFloorConstraint,
  type FloorConstraintAnchors,
} from "../shared/kinematics.js";

test("Floor lock bends knees naturally when lowering Torso and never drops feet underground", () => {
  const rest = createRestPose();
  const restFk = evaluateFK(rest);
  const anchors: FloorConstraintAnchors = {
    leftTip: restFk["Left Leg"].tipWorld,
    rightTip: restFk["Right Leg"].tipWorld,
    leftYawDeg: 0,
    rightYawDeg: 0,
  };

  // Lower Torso by -0.35 studs
  const crouched = solveInteractiveFloorConstraint(rest, "Torso", { pos: [0, -0.35, 0] }, anchors, 0);
  const crouchFk = evaluateFK(crouched);

  assert.ok(crouchFk["Left Leg"].minY >= -0.003, `Expected Left Leg minY >= 0, got ${crouchFk["Left Leg"].minY}`);
  assert.ok(crouchFk["Right Leg"].minY >= -0.003, `Expected Right Leg minY >= 0, got ${crouchFk["Right Leg"].minY}`);
  assert.ok(crouched.Torso.pos[1] <= -0.34, "Expected Torso to stay lowered during crouch");
  assert.ok(
    Math.abs(crouched["Left Leg"].rotDeg[0]) > 10 && Math.abs(crouched["Right Leg"].rotDeg[0]) > 10,
    `Expected knees to bend visibly on crouch, got L=${crouched["Left Leg"].rotDeg[0]}, R=${crouched["Right Leg"].rotDeg[0]}`
  );

  // Reverse crouch back up to 0 -> legs should smoothly return toward straight rest alignment
  const stoodUp = solveInteractiveFloorConstraint(crouched, "Torso", { pos: [0, 0, 0] }, anchors, 0);
  const stoodFk = evaluateFK(stoodUp);
  assert.ok(stoodFk["Left Leg"].minY >= -0.003);
  assert.ok(stoodFk["Right Leg"].minY >= -0.003);
  assert.ok(
    Math.abs(stoodUp["Left Leg"].rotDeg[0]) < 3 && Math.abs(stoodUp["Right Leg"].rotDeg[0]) < 3,
    `Expected knees to straighten on stand-up, got L=${stoodUp["Left Leg"].rotDeg[0]}, R=${stoodUp["Right Leg"].rotDeg[0]}`
  );
});

test("Floor lock preserves asymmetrical combat stance and enforces Torso pelvis floor cap", () => {
  const base = createRestPose();
  base["Right Leg"].rotDeg = [20, -12, 0];
  base["Left Leg"].rotDeg = [-16, 8, 0];
  // First ground asymmetrical pose slightly or drop directly via solver
  const groundedBase = solveInteractiveFloorConstraint(base, "HumanoidRootPart", { pos: [0, 0, 0] }, undefined, 0);
  const baseFk = evaluateFK(groundedBase);
  const anchors: FloorConstraintAnchors = {
    leftTip: baseFk["Left Leg"].tipWorld,
    rightTip: baseFk["Right Leg"].tipWorld,
    leftYawDeg: 8,
    rightYawDeg: -12,
  };

  // Push Torso far down (-4.0) to hit pelvis floor cap
  const slammed = solveInteractiveFloorConstraint(groundedBase, "Torso", { pos: [0, -4.0, 0] }, anchors, 0);
  const slammedFk = evaluateFK(slammed);

  assert.ok(slammedFk.Torso.minY >= 0.54, `Expected Torso minY >= 0.55 cap, got ${slammedFk.Torso.minY}`);
  assert.ok(slammedFk["Left Leg"].minY >= -0.003);
  assert.ok(slammedFk["Right Leg"].minY >= -0.003);
});

test("Floor lock allows jumping above ground without spurious crouch, and clamps Root & Legs >= 0", () => {
  const rest = createRestPose();
  const jump = solveInteractiveFloorConstraint(rest, "Torso", { pos: [0, 0.9, 0] }, undefined, 0);
  const jumpFk = evaluateFK(jump);
  assert.ok(jumpFk["Left Leg"].minY > 0.75, `Expected legs airborne on jump, got ${jumpFk["Left Leg"].minY}`);
  assert.ok(Math.abs(jump["Left Leg"].rotDeg[0]) < 1, "Expected no fake crouch when jumping upward from rest");

  // HumanoidRootPart drop below 0 clamps feet to floor
  const rootDrop = solveInteractiveFloorConstraint(rest, "HumanoidRootPart", { pos: [0, -1.2, 0] }, undefined, 0);
  const rootFk = evaluateFK(rootDrop);
  assert.ok(Math.min(rootFk["Left Leg"].minY, rootFk["Right Leg"].minY) >= -0.003);

  // Direct leg tilt & drop below 0 lifts sole back above y >= 0
  const legDrop = solveInteractiveFloorConstraint(rest, "Left Leg", { rotDeg: [35, 0, 0], pos: [0, -0.6, 0] }, undefined, 0);
  const legFk = evaluateFK(legDrop);
  assert.ok(legFk["Left Leg"].minY >= -0.003, `Expected Left Leg minY >= 0, got ${legFk["Left Leg"].minY}`);
});
