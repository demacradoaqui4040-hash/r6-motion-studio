import assert from "node:assert/strict";
import test from "node:test";
import {
  buildRbxanimJson,
  exportClipToLuau,
  exportClipToRbxmx,
} from "../shared/exporters.js";
import {
  applyHeadLookAtToClip,
  applyOverlapStagger,
  applySoftArmClearance,
  centerAndPlantFeet,
  completeMirrorCycleLR,
  computeCenterOfMass,
  createRestPose,
  detectSelfCollisions,
  evaluateClipPose,
  evaluateFK,
  findAdjacentClipKeyframes,
  hasDetachedLimbSockets,
  mirrorPoseLR,
  polishAnimeClip,
  reattachLimbSockets,
  resolveKeyframeTangentHandles,
  solveInteractiveFloorConstraint,
  solveShoulderTwist,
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
  assert.equal(looked.tracks.Head?.length, 2);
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
