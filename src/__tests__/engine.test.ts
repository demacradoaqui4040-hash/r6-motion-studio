import assert from "node:assert/strict";
import test from "node:test";
import zlib from "node:zlib";
import { evaluateAnimeFxAtFrame } from "../shared/animeFx.js";
import { buildRbxanimJson, exportClipToLuau, exportClipToRbxmx, parseRbxmxToClip } from "../shared/exporters.js";
import {
  applyIkPoseRequest,
  applyWaistPivotCompensation,
  createRestPose,
  evaluateClipPose,
  evaluateFK,
  mirrorPoseLR,
  solveKneeBentFoot,
  solveLimbAim,
  solvePinFeet,
  solvePlantFeet,
} from "../shared/kinematics.js";
import { dist3, quatFromEulerXYZDeg, quatRotateVec3 } from "../shared/math3d.js";
import { getR6PlaybookText } from "../shared/r6Playbook.js";
import { analyzeClipTelemetry, analyzePoseTelemetry, detectSelfCollisions, formatTelemetryForAI } from "../shared/telemetry.js";
import { editClipKeyframes, editClipMeta } from "../server/clipOps.js";
import { deleteClip, importRbxanimBuffer, importRbxmxBuffer, readClip, writeClip } from "../server/clipStore.js";
import type { AnimeFxCue, JointName, Keyframe, PoseValues, RigClip } from "../shared/types.js";

test("R6 FK rest pose matches canonical Roblox stud proportions", () => {
  const fk = evaluateFK(createRestPose());
  assert.deepEqual(fk.Head.center, [0, 4.5, 0]);
  assert.deepEqual(fk.Torso.center, [0, 3, 0]);
  assert.deepEqual(fk["Left Arm"].center, [-1.5, 3, 0]);
  assert.deepEqual(fk["Right Arm"].center, [1.5, 3, 0]);
  assert.deepEqual(fk["Left Leg"].center, [-0.5, 1, 0]);
  assert.deepEqual(fk["Right Leg"].center, [0.5, 1, 0]);
  assert.equal(Math.round(fk["Left Leg"].minY * 1000) / 1000, 0);
  assert.equal(detectSelfCollisions(fk).length, 0);
});

test("Analytical IK aims Right Arm forward toward target point cleanly", () => {
  const pose = createRestPose();
  const target: [number, number, number] = [1.5, 3.5, -2.0];
  pose["Right Arm"].rotDeg = solveLimbAim(pose, "Right Arm", target);
  const fk = evaluateFK(pose);
  // Hand tip should point almost straight forward (-Z) and reach near Z = -1.45
  assert.ok(fk["Right Arm"].tipWorld[2] < -1.35, `Expected negative Z reach, got ${fk["Right Arm"].tipWorld[2]}`);
  assert.ok(dist3(fk["Right Arm"].tipWorld, target) < 0.7, "Hand should aim straight along reach vector");
});

test("solvePlantFeet eliminates ground sink after crouching and leg tilt", () => {
  const pose = createRestPose();
  pose.HumanoidRootPart.pos = [0, -0.5, 0];
  pose["Left Leg"].rotDeg = [30, 0, 0];
  const before = evaluateFK(pose);
  assert.ok(before["Left Leg"].minY < -0.1, "Expected ground penetration before plantFeet");

  const planted = solvePlantFeet(pose, "lowest", 0);
  const after = evaluateFK(planted);
  const minFoot = Math.min(after["Left Leg"].minY, after["Right Leg"].minY);
  assert.ok(Math.abs(minFoot) < 0.005, `Expected grounded foot ~0.0, got ${minFoot}`);
});

test("OBB SAT detector flags deliberate limb self-collision into Torso", () => {
  const pose = createRestPose();
  // Swing Right Arm straight inward (-Z=0, +Z roll=-75) straight through Torso
  pose["Right Arm"].rotDeg = [0, 0, -75];
  const fk = evaluateFK(pose);
  const hits = detectSelfCollisions(fk);
  assert.ok(hits.some((h) => h.partA === "Right Arm" && h.partB === "Torso"), "Expected Right Arm <-> Torso OBB hit");
});

test("Mirror L <-> R swaps shoulder/hip rotations and flips yaw/roll", () => {
  const pose = createRestPose();
  pose.Torso.rotDeg = [-10, 35, 8];
  pose["Right Arm"].rotDeg = [95, -20, 12];
  const mirrored = mirrorPoseLR(pose);
  assert.deepEqual(mirrored.Torso.rotDeg, [-10, -35, -8]);
  assert.deepEqual(mirrored["Left Arm"].rotDeg, [95, 20, -12]);
});

test("Starter clips pass kinematic sanity & compile to valid Luau, rbxanim, and rbxmx", () => {
  for (const name of ["jab-right", "baki-torso-slip"]) {
    const clip = readClip(name, "sumo-combat");
    assert.ok(clip, `Starter clip ${name} must exist`);
    const report = analyzeClipTelemetry(clip!, 1);
    const digest = formatTelemetryForAI(report, 10);
    assert.ok(digest.includes("CLIP "), "Digest must contain summary header");

    // Verify zero self-collision and zero telemetry warnings on cleaned starter clips
    const clipHits = report.frames.filter((f) => f.selfCollisions.length > 0);
    assert.equal(clipHits.length, 0, `Clip ${name} has self collisions: ${JSON.stringify(clipHits[0]?.selfCollisions)}`);
    assert.equal(report.warnings.length, 0, `Clip ${name} had warnings: ${report.warnings.join(" | ")}`);

    const luau = exportClipToLuau(clip!);
    const safeIdent = name.replace(/[^a-zA-Z0-9_]/g, "_");
    assert.ok(
      luau.includes("--!strict") &&
        luau.includes('["Right Arm"]') &&
        luau.includes(`function ${safeIdent}.Sample(`) &&
        luau.includes(`function ${safeIdent}.ApplyToR6(`),
      "Valid self-contained Luau module with Sample/ApplyToR6 expected"
    );

    const rbxanimObj = buildRbxanimJson(clip!);
    const deflated = zlib.deflateSync(Buffer.from(JSON.stringify(rbxanimObj), "utf8"));
    const restored = JSON.parse(zlib.inflateSync(deflated).toString("utf8")) as typeof rbxanimObj;
    assert.ok(restored.kfs.length >= 4 && restored.kfs[0].kf["Right Arm"][0].length === 12);

    const xml = exportClipToRbxmx(clip!);
    assert.ok(xml.includes('<Item class="KeyframeSequence"') && xml.includes('<string name="Name">Torso</string>'));
  }
});

test("applyIkPoseRequest solves combined IK + lookAt + plantFeet + torsoFollow cleanly", () => {
  const solved = applyIkPoseRequest(createRestPose(), {
    frame: 10,
    fk: { Torso: { rotDeg: [-10, 0, 0] } },
    ik: {
      rightHandTarget: [0.3, 3.6, -2.2],
      rightArmPole: [1, 0, 0],
      torsoFollow: 0.65,
      lookAt: [0, 4.5, -6],
      plantFeet: "both",
      plantTarget: "Torso",
    },
  });
  const ft = analyzePoseTelemetry(solved, 10, 60);
  assert.equal(ft.floorStatus, "grounded");
  assert.ok(Math.abs(solved.Torso.rotDeg[1]) > 4, "Expected torsoFollow yaw toward cross-body reach target");
});

test("Constant hitstop holds exact pose and Spline yields continuous smooth transition", () => {
  const clip: RigClip = {
    version: 1,
    name: "test-curves",
    rig: "R6",
    fps: 60,
    durationFrames: 30,
    loop: false,
    markers: [{ frame: 20, kind: "hit", label: "Impact" }],
    tracks: {
      "Right Arm": [
        { frame: 0, rotDeg: [0, 0, 0], easing: "Spline", direction: "InOut" },
        { frame: 10, rotDeg: [60, 0, 0], easing: "Spline", direction: "InOut" },
        { frame: 20, rotDeg: [110, 0, 0], easing: "Spline", direction: "InOut" },
        { frame: 25, rotDeg: [40, 0, 0], easing: "Constant", direction: "Out" },
        { frame: 30, rotDeg: [0, 0, 0], easing: "Sine", direction: "Out" },
      ],
    },
  };

  // Constant on dest keyframe f25 holds f20 pose [110,0,0] cleanly across f22..f24 until f25 snaps
  const hold22 = evaluateClipPose(clip, 22)["Right Arm"].rotDeg;
  const hold24 = evaluateClipPose(clip, 24)["Right Arm"].rotDeg;
  const snap25 = evaluateClipPose(clip, 25)["Right Arm"].rotDeg;
  assert.ok(Math.abs(hold22[0] - 110) < 0.01 && Math.abs(hold24[0] - 110) < 0.01, `Constant hold drifted: ${hold22[0]}, ${hold24[0]}`);
  assert.ok(Math.abs(snap25[0] - 40) < 0.01, `Expected snap to 40 at f25, got ${snap25[0]}`);

  // Spline across f9..f10..f11 should have smooth monotonic progression without velocity jump
  const p9 = evaluateClipPose(clip, 9)["Right Arm"].rotDeg[0];
  const p10 = evaluateClipPose(clip, 10)["Right Arm"].rotDeg[0];
  const p11 = evaluateClipPose(clip, 11)["Right Arm"].rotDeg[0];
  const dIn = p10 - p9;
  const dOut = p11 - p10;
  assert.ok(dIn > 2 && dOut > 2 && Math.abs(dIn - dOut) < 2.5, `Spline C1 continuity broke across f10: dIn=${dIn}, dOut=${dOut}`);

  // rbxmx preserves outgoing Constant PoseEasingStyle (1) leaving f20, bakes non-native Sine/Spline spans, and emits KeyframeMarker
  const xml = exportClipToRbxmx(clip);
  assert.ok(xml.includes('<Item class="KeyframeMarker"') && xml.includes("Impact"), "Expected KeyframeMarker Impact in .rbxmx");
  assert.ok(xml.includes('<token name="EasingStyle">1</token>'), "Expected Constant PoseEasingStyle (1) in .rbxmx");
  assert.ok(xml.includes('Name">KF_26</string>'), "Expected Sine segment f25->f30 baked into intermediate pose frames");
});

test("solvePinFeet anchors stance feet XZ under Torso weave and .rbxanim round-trips cleanly", () => {
  const restFk = evaluateFK(createRestPose());
  const anchors = { left: restFk["Left Leg"].tipWorld, right: restFk["Right Leg"].tipWorld };
  const woven = createRestPose();
  woven.Torso.pos = [0.3, 0.15, -0.25];
  woven.Torso.rotDeg = [-18, -32, -12];

  const pinned = solvePinFeet(woven, "both", anchors, 0, "Torso");
  const fkAfter = evaluateFK(pinned);
  assert.deepEqual(pinned.HumanoidRootPart.pos, [0, 0, 0]);
  assert.ok(
    Math.hypot(fkAfter["Left Leg"].tipWorld[0] - anchors.left[0], fkAfter["Left Leg"].tipWorld[2] - anchors.left[2]) < 0.08,
    "Left foot should remain pinned near XZ anchor"
  );
  assert.ok(Math.abs(Math.min(fkAfter["Left Leg"].minY, fkAfter["Right Leg"].minY)) < 0.01, "Grounded foot minY expected near 0");

  // Pole parameter changes roll alignment around limb aim vector cleanly
  const pA = solveLimbAim(createRestPose(), "Right Arm", [1.5, 3.5, -2.0], 0, [0, 1, 0]);
  const pB = solveLimbAim(createRestPose(), "Right Arm", [1.5, 3.5, -2.0], 0, [1, 0, 0]);
  assert.ok(Math.abs(pA[1] - pB[1]) > 10 || Math.abs(pA[2] - pB[2]) > 10, "Different pole vectors should orient arm roll differently");

  // .rbxanim deflate -> inflate round-trip preserves rotations accurately
  const clip: RigClip = {
    version: 1,
    name: "roundtrip",
    rig: "R6",
    fps: 60,
    durationFrames: 10,
    loop: false,
    tracks: {
      Torso: [
        { frame: 0, pos: [0, 0.1, -0.2], rotDeg: [-15, 35, 10], easing: "Sine", direction: "Out" },
        { frame: 10, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
      ],
      "Right Arm": [
        { frame: 0, rotDeg: [85, -18, 22], easing: "Sine", direction: "Out" },
        { frame: 10, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
      ],
    },
  };
  const buf = zlib.deflateSync(Buffer.from(JSON.stringify(buildRbxanimJson(clip)), "utf8"));
  try {
    const imported = importRbxanimBuffer("roundtrip", buf);
    const f0Orig = evaluateFK(evaluateClipPose(clip, 0));
    const f0Imp = evaluateFK(evaluateClipPose(imported, 0));
    assert.ok(dist3(f0Orig["Right Arm"].tipWorld, f0Imp["Right Arm"].tipWorld) < 0.12, "Right Arm tip mismatch after .rbxanim round-trip");
    assert.ok(dist3(f0Orig.Torso.center, f0Imp.Torso.center) < 0.05, "Torso offset mismatch after .rbxanim round-trip");
  } finally {
    deleteClip("roundtrip");
  }
});

test("R6 style helpers fake knee tuck, elbow chamber/smear, torsoSquash, and shoulderClearance", () => {
  const tucked = applyIkPoseRequest(createRestPose(), {
    frame: 6,
    fk: { "Left Leg": { rotDeg: [25, 0, 0] } },
    style: { leftKneeTuck: 0.8, rightElbowFold: 0.75 },
  });
  assert.ok(tucked["Left Leg"].pos[1] > 0.3 && tucked["Left Leg"].pos[2] < -0.1, "Knee tuck must lift and advance thigh offset");
  assert.ok(tucked["Left Leg"].rotDeg[0] > 35, "Knee tuck should emphasize forward knee lift angle");
  assert.ok(tucked["Right Arm"].pos[1] > 0.2 && tucked["Right Arm"].pos[2] > 0.1, "Positive elbowFold should chamber arm upward/back");

  const smear = applyIkPoseRequest(createRestPose(), {
    frame: 12,
    fk: { "Right Arm": { rotDeg: [90, 0, 0] } },
    style: { rightElbowFold: -0.9 },
  });
  assert.ok(smear["Right Arm"].pos[2] < -0.45, "Negative elbowFold must drive forward piston punch reach");

  const squashed = applyIkPoseRequest(createRestPose(), {
    frame: 3,
    style: { torsoSquash: 0.7 },
    ik: { pinFeet: "both", floorY: 0 },
  });
  assert.equal(analyzePoseTelemetry(squashed, 3, 60).floorStatus, "grounded");
  assert.ok(squashed["Left Leg"].pos[1] > 0.2, "Squash must counter-tuck legs while keeping feet planted on floor");

  const clippingPose = createRestPose();
  clippingPose["Left Arm"].rotDeg = [70, 0, 28];
  assert.ok(detectSelfCollisions(evaluateFK(clippingPose)).length > 0, "Expected deliberately crossed Left Arm to intersect Torso");
  const cleared = applyIkPoseRequest(createRestPose(), {
    frame: 4,
    fk: { "Left Arm": { rotDeg: [70, 0, 28] } },
    style: { shoulderClearance: true },
  });
  assert.equal(
    detectSelfCollisions(evaluateFK(cleared)).filter((h) => h.partA === "Left Arm" && h.partB === "Torso").length,
    0,
    "shoulderClearance should push Left Arm clear of Torso"
  );
});

test("Playbook covers R6 techniques, stagger preserves f0, clearMarginFrames cleans orphans, and staggered curves bake cleanly", () => {
  const guide = getR6PlaybookText("all");
  assert.ok(
    guide.includes("Fake Knee Bend") &&
      guide.includes("Fake Elbow Bend") &&
      guide.includes("Hitstop") &&
      guide.includes("OVERLAPPING ACTION"),
    "Playbook must cover core stylized R6 techniques"
  );

  const tmpName = "__unit_stagger_export";
  writeClip({
    version: 1,
    name: tmpName,
    rig: "R6",
    fps: 60,
    durationFrames: 20,
    loop: false,
    tracks: {
      Torso: [
        { frame: 0, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Sine", direction: "InOut" },
        { frame: 1, pos: [0, 0, 0], rotDeg: [0, 4, 0], easing: "Linear", direction: "Out" },
        { frame: 2, pos: [0, 0, 0], rotDeg: [0, 8, 0], easing: "Linear", direction: "Out" },
        { frame: 10, pos: [0, 0, -0.2], rotDeg: [-15, 25, 0], easing: "Cubic", direction: "Out" },
        { frame: 20, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Sine", direction: "Out" },
      ],
      Head: [
        { frame: 0, rotDeg: [0, 0, 0], easing: "Sine", direction: "InOut" },
        { frame: 10, rotDeg: [10, -15, 0], easing: "Cubic", direction: "Out" },
        { frame: 20, rotDeg: [0, 0, 0], easing: "Sine", direction: "Out" },
      ],
      "Right Arm": [
        { frame: 0, rotDeg: [20, 0, 12], easing: "Sine", direction: "InOut" },
        { frame: 10, rotDeg: [95, 0, 18], easing: "Cubic", direction: "Out" },
        { frame: 20, rotDeg: [20, 0, 12], easing: "Sine", direction: "Out" },
      ],
    },
  });

  try {
    const cleaned = editClipKeyframes(tmpName, {
      action: "copy_pose",
      fromFrame: 0,
      toFrames: [0],
      joints: ["Torso"],
      clearMarginFrames: 2,
    });
    assert.deepEqual(
      cleaned.clip.tracks.Torso?.map((k) => k.frame),
      [0, 10, 20],
      "clearMarginFrames: 2 should sweep stale f1/f2 keys near f0"
    );

    const staggered = editClipKeyframes(tmpName, {
      action: "stagger",
      offsets: { Torso: 0, Head: 1, "Right Arm": 2 },
      startFrame: 1,
    });
    assert.deepEqual(staggered.clip.tracks.Torso?.map((k) => k.frame), [0, 10, 20]);
    assert.deepEqual(staggered.clip.tracks.Head?.map((k) => k.frame), [0, 11, 21]);
    assert.deepEqual(staggered.clip.tracks["Right Arm"]?.map((k) => k.frame), [0, 12, 22]);

    const luau = exportClipToLuau(staggered.clip);
    assert.ok(luau.includes("Frame = 1,"), "Staggered non-Linear spans should bake intermediate 60Hz frames into Luau");
    const rbxmx = exportClipToRbxmx(staggered.clip);
    assert.ok(rbxmx.includes('Name">KF_1</string>'), "Staggered non-Linear spans should bake intermediate frames into .rbxmx");
  } finally {
    deleteClip(tmpName);
  }
});

test("Pro R6 style & keyframe ops: contraTwist, torsoBend, insert_overshoot, insert_hitstop, moving_hold, stepped_bake, subdivide_keys", () => {
  const fullGuide = getR6PlaybookText("all");
  assert.ok(
    fullGuide.includes("Contrapposto") &&
      fullGuide.includes("Sakurai Hitstop") &&
      fullGuide.includes("KeyframeMarker") &&
      fullGuide.includes("Sumo Push") &&
      fullGuide.includes("Subtle Head & Neck Secondary Reaction") &&
      fullGuide.includes("Anti-Piston Rule") &&
      fullGuide.includes("Bowstring Off-Hand Counterbalance") &&
      fullGuide.includes("5-Beat Structural Lens"),
    "Expanded playbook must document contrapposto, Sakurai hitstop, KeyframeMarker rule, Sumo moves, subtle head whip, anti-piston arcs, off-hand counterbalance, and 5-beat lens"
  );

  const contra = applyIkPoseRequest(createRestPose(), {
    frame: 1,
    style: { contraTwist: 0.8, torsoBend: 0.6 },
    ik: { pinFeet: "both", floorY: 0 },
  });
  assert.ok(contra.Torso.rotDeg[1] > 18 && contra.Head.rotDeg[1] < -12, "contraTwist must counter-rotate Torso yaw and Head eye-line");
  assert.ok(contra["Left Leg"].rotDeg[0] > contra["Right Leg"].rotDeg[0], "contraTwist must break leg symmetry");
  assert.ok(contra.Torso.rotDeg[0] < -8 && contra.Head.rotDeg[0] > 5, "torsoBend > 0 must lean chest forward while keeping gaze lifted");
  assert.equal(analyzePoseTelemetry(contra, 1, 60).floorStatus, "grounded");

  const guardPose = applyIkPoseRequest(createRestPose(), {
    frame: 0,
    style: { leftKneeTuck: 0.25, rightKneeTuck: 0.25, leftElbowFold: 0.45, rightElbowFold: 0.55, shoulderClearance: true },
    ik: { pinFeet: "both", floorY: 0 },
  });
  const coilPose = applyIkPoseRequest(guardPose, {
    frame: 10,
    fk: { "Right Arm": { rotDeg: [-42, -10, 18] } },
    style: { contraTwist: -0.65, torsoSquash: 0.25, shoulderClearance: true },
    ik: { pinFeet: "both", floorY: 0 },
  });
  const strikePose = applyIkPoseRequest(guardPose, {
    frame: 13,
    fk: { "Right Arm": { rotDeg: [92, 0, 12] } },
    style: { contraTwist: 0.75, torsoBend: 0.35, rightElbowFold: -0.75, shoulderClearance: true },
    ik: { pinFeet: "both", floorY: 0 },
  });

  const poseToKf = (frame: number, j: JointName, p: PoseValues, easing: Keyframe["easing"], direction: Keyframe["direction"]): Keyframe => ({
    frame,
    pos: [...p[j].pos],
    rotDeg: [...p[j].rotDeg],
    easing,
    direction,
  });

  const tmpName = "__unit_pro_ops";
  const joints: JointName[] = ["Torso", "Head", "Left Arm", "Right Arm", "Left Leg", "Right Leg"];
  const tracks: Partial<Record<JointName, Keyframe[]>> = {};
  for (const j of joints) {
    tracks[j] = [
      poseToKf(0, j, guardPose, "Sine", "InOut"),
      poseToKf(10, j, coilPose, "Quad", "InOut"),
      poseToKf(13, j, strikePose, "Quart", "Out"),
      poseToKf(26, j, guardPose, "Sine", "Out"),
      poseToKf(36, j, guardPose, "Sine", "InOut"),
    ];
  }

  writeClip({
    version: 1,
    name: tmpName,
    rig: "R6",
    fps: 60,
    durationFrames: 36,
    loop: false,
    markers: [{ frame: 30, label: "Recovery", kind: "recovery" }],
    tracks,
  });

  try {
    // 1. Overshoot pushes past strike at f13 -> peak f15 -> settled f18, shifts recovery + markers by +5
    const over = editClipKeyframes(tmpName, {
      action: "insert_overshoot",
      frame: 13,
      overshootFrames: 2,
      settleFrames: 3,
      overshootRatio: 0.2,
    });
    const overArm15 = over.clip.tracks["Right Arm"]?.find((k) => k.frame === 15);
    const overArm18 = over.clip.tracks["Right Arm"]?.find((k) => k.frame === 18);
    assert.ok(overArm15 && overArm15.rotDeg[0] > 95, "Overshoot peak at f15 must push past 92deg impact");
    assert.ok(overArm18 && Math.abs(overArm18.rotDeg[0] - strikePose["Right Arm"].rotDeg[0]) < 0.2, "Overshoot settle at f18 must return cleanly to strike pose");
    assert.ok((over.clip.markers ?? []).some((m) => m.frame === 35 && m.label === "Recovery"), "Overshoot must shift downstream markers");

    // 2. Hitstop at f13 with 3f freeze, micro-drift, jolt & HitFrame marker
    const hs = editClipKeyframes(tmpName, {
      action: "insert_hitstop",
      frame: 13,
      holdFrames: 3,
      driftForward: 0.03,
      joltDeg: 1.5,
      markerLabel: "HitFrame",
    });
    const hsTorso16 = hs.clip.tracks.Torso?.find((k) => k.frame === 16);
    assert.ok(
      hsTorso16 && hsTorso16.pos && hsTorso16.pos[2] < strikePose.Torso.pos[2] - 0.02,
      "Hitstop must add subtle forward micro-drift across hold"
    );
    assert.ok((hs.clip.markers ?? []).some((m) => m.frame === 13 && m.label === "HitFrame"), "Hitstop must attach HitFrame marker");
    assert.ok((hs.clip.markers ?? []).some((m) => m.frame === 38 && m.label === "Recovery"), "Hitstop must shift recovery markers cleanly");

    // 3. Moving hold breathing over tail hold (30..42) without floor clip
    const mh = editClipKeyframes(tmpName, {
      action: "moving_hold",
      startFrame: 30,
      endFrame: 42,
      mode: "breath",
      stepFrames: 4,
      amplitude: 1.0,
    });
    const midHoldTorso = mh.clip.tracks.Torso?.find((k) => k.frame === 34);
    assert.ok(
      midHoldTorso && midHoldTorso.pos && midHoldTorso.pos[1] > guardPose.Torso.pos[1],
      "Breath moving_hold must subtly lift Torso without floor dip"
    );

    // 4. Stepped 'On 2s' bake across strike recovery span (20..28)
    const stepped = editClipKeyframes(tmpName, {
      action: "stepped_bake",
      startFrame: 20,
      endFrame: 28,
      stepFrames: 2,
      joints: ["Right Arm"],
    });
    const steppedFrames = (stepped.clip.tracks["Right Arm"] ?? []).filter((k) => k.frame >= 22 && k.frame <= 28);
    assert.ok(steppedFrames.length === 4 && steppedFrames.every((k) => k.easing === "Constant"), "stepped_bake must sample every 2f with Constant easing");

    // 5. Subdivide (Moon M-key) splits f0..f10 and stays warning-free
    const sub = editClipKeyframes(tmpName, {
      action: "subdivide_keys",
      startFrame: 0,
      endFrame: 10,
      subdivisions: 1,
      joints: ["Right Arm"],
    });
    assert.ok(sub.clip.tracks["Right Arm"]?.some((k) => k.frame === 5), "subdivide_keys must insert midpoint key at f5");
    assert.equal(sub.warnings.length, 0, `Pro ops sequence must stay warning-free, got: ${sub.warnings.join(" | ")}`);
  } finally {
    deleteClip(tmpName);
  }
});

test("Anime FX evaluator supports bw_invert impact strobe, shockwaves, limb smears, and camera punch", () => {
  const rest = createRestPose();
  rest["Right Arm"].rotDeg = [-90, 0, 0];
  const fk = evaluateFK(rest);

  const fx: AnimeFxCue[] = [
    {
      kind: "impact_flash",
      frame: 10,
      durationFrames: 3,
      flashMode: "bw_invert",
      speedLines: true,
      label: "ImpactFlash",
    },
    {
      kind: "shockwave",
      frame: 10,
      durationFrames: 6,
      joint: "Right Arm",
      radius: 4.0,
      rotDeg: [0, 0, 0],
    },
    {
      kind: "smear_arc",
      frame: 9,
      durationFrames: 4,
      joint: "Right Arm",
      arcDeg: 160,
      radius: 2.2,
    },
    {
      kind: "camera_punch",
      frame: 10,
      durationFrames: 6,
      fovDelta: 10,
      shake: 0.4,
      rollDeg: 4,
    },
  ];

  const clip: RigClip = {
    version: 1,
    name: "_test_anime_fx_eval",
    rig: "R6",
    fps: 60,
    durationFrames: 24,
    loop: false,
    tracks: {
      Torso: [{ frame: 0, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" }],
      "Right Arm": [{ frame: 0, pos: [0, 0, 0], rotDeg: [-90, 0, 0], easing: "Linear", direction: "Out" }],
    },
    markers: [],
    fx,
  };

  const at9 = evaluateAnimeFxAtFrame(clip, 9, fk);
  assert.equal(at9.flash, null);
  assert.equal(at9.smears.length, 1);
  assert.equal(at9.smears[0].arcDeg, 160);

  const at10 = evaluateAnimeFxAtFrame(clip, 10, fk);
  assert.ok(at10.flash !== null);
  assert.equal(at10.flash.bgHex, "#F4F6FA");
  assert.equal(at10.flash.rigHex, "#040507");
  assert.equal(at10.shockwaves.length, 1);
  assert.equal(at10.cameraImpulse.fovOffset, 10);

  const at11 = evaluateAnimeFxAtFrame(clip, 11, fk);
  assert.ok(at11.flash !== null);
  assert.equal(at11.flash.bgHex, "#07080C");
  assert.equal(at11.flash.rigHex, "#F4F6FA");
  assert.ok(at11.shockwaves[0].radius > at10.shockwaves[0].radius, "Shockwave must expand over duration");
  assert.ok(at11.cameraImpulse.fovOffset < 10 && at11.cameraImpulse.fovOffset > 0);

  const at16 = evaluateAnimeFxAtFrame(clip, 16, fk);
  assert.equal(at16.flash, null);
  assert.equal(at16.shockwaves.length, 0);
  assert.equal(at16.smears.length, 0);
  assert.equal(at16.cameraImpulse.fovOffset, 0);
});

test("Creative freedom telemetry allows brief 1-2f stylized twists and tight overlaps while flagging sustained flaws", () => {
  const rest = createRestPose();
  const makeTrack = (keys: Keyframe[]) => keys;

  // Brief 2-frame stylized broken-joint snap twist at 150deg (<= 165deg)
  const stylizedClip: RigClip = {
    version: 1,
    name: "_test_freedom_ok",
    rig: "R6",
    fps: 60,
    durationFrames: 16,
    loop: false,
    tracks: {
      Torso: makeTrack([{ frame: 0, pos: rest.Torso.pos, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" }]),
      "Right Arm": makeTrack([
        { frame: 0, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Constant", direction: "Out" },
        { frame: 8, pos: [0, 0, -0.35], rotDeg: [-85, 150, 0], easing: "Constant", direction: "Out" },
        { frame: 10, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Constant", direction: "Out" },
      ]),
    },
    markers: [],
  };
  const briefTel = analyzeClipTelemetry(stylizedClip, 1);
  assert.ok(
    !briefTel.warnings.some((w) => w.includes("EXTREME_TWIST")),
    `Expected brief 2f 150deg snap to be allowed, got: ${briefTel.warnings.join(" | ")}`
  );

  // Sustained extreme twist >= 170deg across many frames must still flag
  const sustainedClip: RigClip = {
    ...stylizedClip,
    name: "_test_freedom_sustained",
    tracks: {
      Torso: stylizedClip.tracks.Torso,
      "Right Arm": makeTrack([
        { frame: 0, pos: [0, 0, 0], rotDeg: [0, 175, 0], easing: "Linear", direction: "Out" },
        { frame: 10, pos: [0, 0, 0], rotDeg: [0, 175, 0], easing: "Linear", direction: "Out" },
      ]),
    },
  };
  const sustainedTel = analyzeClipTelemetry(sustainedClip, 1);
  assert.ok(
    sustainedTel.warnings.some((w) => w.includes("EXTREME_TWIST")),
    "Sustained >165deg twist must still be flagged"
  );
});

test("Anime FX cues stay synced across hitstop shifts and export cleanly to .luau & .rbxmx", () => {
  const tmpName = "_test_fx_export_sync";
  const clip: RigClip = {
    version: 1,
    name: tmpName,
    rig: "R6",
    fps: 60,
    durationFrames: 24,
    loop: false,
    tracks: {
      Torso: [
        { frame: 0, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Sine", direction: "Out" },
        { frame: 10, pos: [0, -0.1, -0.4], rotDeg: [-8, 22, 0], easing: "Quad", direction: "Out" },
        { frame: 24, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Sine", direction: "Out" },
      ],
    },
    markers: [{ frame: 24, label: "End", kind: "recovery" }],
    fx: [{ kind: "impact_flash", frame: 10, durationFrames: 2, flashMode: "bw_invert", label: "ImpactFlash" }],
  };
  writeClip(clip);

  try {
    const edited = editClipMeta(tmpName, {
      addFx: [{ kind: "shockwave", frame: 14, durationFrames: 5, radius: 3.5, label: "BurstWave" }],
    });
    assert.equal(edited.clip.fx?.length, 2);

    const hs = editClipKeyframes(tmpName, {
      action: "insert_hitstop",
      frame: 10,
      holdFrames: 3,
      markerLabel: "HitFrame",
    });
    const shiftedWave = (hs.clip.fx ?? []).find((c) => c.label === "BurstWave");
    assert.equal(shiftedWave?.frame, 17, "Hitstop at f10 (+3f) must shift downstream FX cues from f14 -> f17");

    const luau = exportClipToLuau(hs.clip);
    assert.ok(luau.includes("FX = {") && luau.includes("SampleFX("), "Luau export must emit FX table and SampleFX helper");
    assert.ok(luau.includes('"impact_flash"') && luau.includes('"BurstWave"'));

    const rbxmx = exportClipToRbxmx(hs.clip);
    assert.ok(rbxmx.includes("KeyframeMarker") && rbxmx.includes("ImpactFlash"), ".rbxmx must export KeyframeMarker for FX cues");
    assert.ok(getR6PlaybookText("anime_fx").includes("impact_flash"), "Playbook anime_fx section must document impact_flash");
  } finally {
    deleteClip(tmpName);
  }
});

test("Knee-forward crouch, preserveTorsoDrop, and waistPivot keep Torso drop with bent knees and anchored hips", () => {
  const dropped = applyIkPoseRequest(createRestPose(), {
    frame: 4,
    fk: {
      Torso: { pos: [0, -0.3, 0], rotDeg: [-15, 0, 14] },
    },
    style: { waistPivot: true, leftKneeBendDeg: 22, rightKneeBendDeg: 18 },
    ik: { pinFeet: "both", preserveTorsoDrop: true, floorY: 0 },
  });
  const fk = evaluateFK(dropped);
  assert.ok(fk.Torso.center[1] < 2.75, `Expected lowered Torso center < 2.75, got ${fk.Torso.center[1]}`);
  assert.ok(
    fk["Left Leg"].baseWorld[2] < fk["Left Leg"].tipWorld[2] - 0.25,
    "Expected Left thigh baseWorld (-Z) ahead of foot tipWorld"
  );
  assert.ok(
    fk["Right Leg"].baseWorld[2] < fk["Right Leg"].tipWorld[2] - 0.25,
    "Expected Right thigh baseWorld (-Z) ahead of foot tipWorld"
  );
  const tel = analyzePoseTelemetry(dropped, 4, 60);
  assert.equal(tel.floorStatus, "grounded");
  assert.ok(Math.abs(tel.minFootY) <= 0.02, `Expected flush floor minFootY near 0, got ${tel.minFootY}`);
  assert.equal(tel.selfCollisions.length, 0, "Zero self-collisions on waist-pivoted forward-knee crouch");

  const waistWorld = [
    fk.Torso.center[0] + quatRotateVec3(fk.Torso.rotationQuat, [0, -1, 0])[0],
    fk.Torso.center[1] + quatRotateVec3(fk.Torso.rotationQuat, [0, -1, 0])[1],
    fk.Torso.center[2] + quatRotateVec3(fk.Torso.rotationQuat, [0, -1, 0])[2],
  ];
  assert.ok(Math.abs(waistWorld[0]) < 0.02 && Math.abs(waistWorld[2]) < 0.02, "waistPivot must keep pelvis XZ anchored at [0,0]");

  const pivotedOnly = applyWaistPivotCompensation({
    ...createRestPose(),
    Torso: { pos: [0, -0.2, 0], rotDeg: [-12, 0, -14] },
  });
  const pFk = evaluateFK(pivotedOnly);
  const pWaist = quatRotateVec3(quatFromEulerXYZDeg(pivotedOnly.Torso.rotDeg), [0, -1, 0]);
  assert.ok(
    Math.abs(pFk.Torso.center[0] + pWaist[0]) < 0.01 && Math.abs(pFk.Torso.center[2] + pWaist[2]) < 0.01,
    "applyWaistPivotCompensation must center waist over rest origin"
  );

  const customKnee = solveKneeBentFoot(
    { ...createRestPose(), Torso: { pos: [0, -0.25, 0], rotDeg: [0, 0, 0] } },
    "Left Leg",
    [-0.54, 0, 0.2],
    24,
    0,
    10
  );
  const cFk = evaluateFK(customKnee);
  assert.ok(cFk["Left Leg"].minY > -0.02 && cFk["Left Leg"].baseWorld[2] < cFk["Left Leg"].tipWorld[2] - 0.5);
});

test("Biomechanical telemetry flags STRAIGHT_KNEE_ON_DROP & STIFF_TORSO_BOB while clean clips stay warning-free", () => {
  const stiffCrouch: RigClip = {
    version: 1,
    name: "_test_straight_drop",
    rig: "R6",
    fps: 60,
    durationFrames: 12,
    loop: true,
    tracks: {
      Torso: [
        { frame: 0, pos: [0, -0.25, 0], rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 6, pos: [0, -0.25, 0], rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 12, pos: [0, -0.25, 0], rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
      ],
      "Left Leg": [
        { frame: 0, pos: [0, 0.25, 0], rotDeg: [24, 0, 0], easing: "Sine", direction: "InOut" },
        { frame: 6, pos: [0, 0.25, 0], rotDeg: [-20, 0, 0], easing: "Sine", direction: "InOut" },
        { frame: 12, pos: [0, 0.25, 0], rotDeg: [24, 0, 0], easing: "Sine", direction: "InOut" },
      ],
      "Right Leg": [
        { frame: 0, pos: [0, 0.25, 0], rotDeg: [-20, 0, 0], easing: "Sine", direction: "InOut" },
        { frame: 6, pos: [0, 0.25, 0], rotDeg: [24, 0, 0], easing: "Sine", direction: "InOut" },
        { frame: 12, pos: [0, 0.25, 0], rotDeg: [-20, 0, 0], easing: "Sine", direction: "InOut" },
      ],
    },
  };
  const dropReport = analyzeClipTelemetry(stiffCrouch, 1);
  assert.ok(
    dropReport.warnings.some((w) => w.includes("STRAIGHT_KNEE_ON_DROP")),
    `Expected STRAIGHT_KNEE_ON_DROP warning, got: ${dropReport.warnings.join(" | ")}`
  );
  assert.ok(
    dropReport.warnings.some((w) => w.includes("STIFF_TORSO_BOB")),
    `Expected STIFF_TORSO_BOB warning on flat stride loop, got: ${dropReport.warnings.join(" | ")}`
  );
  const formatted = formatTelemetryForAI(dropReport, 8);
  assert.ok(formatted.includes("torsoY/roll") && formatted.includes("kneeFwdZ(L,R)"));

  const flawedWalk: RigClip = {
    version: 1,
    name: "_test_flawed_walk",
    rig: "R6",
    fps: 60,
    durationFrames: 12,
    loop: true,
    tracks: {
      Torso: [
        { frame: 0, pos: [0, -0.22, 0], rotDeg: [0, 0, 12], easing: "Sine", direction: "InOut" },
        { frame: 6, pos: [0, -0.06, 0], rotDeg: [0, 0, 12], easing: "Sine", direction: "InOut" },
        { frame: 12, pos: [0, -0.22, 0], rotDeg: [0, 0, 12], easing: "Sine", direction: "InOut" },
      ],
      "Left Leg": [
        { frame: 0, pos: [0.1, 0.12, -0.62], rotDeg: [-22, 0, -22], easing: "Sine", direction: "InOut" },
        { frame: 6, pos: [-0.35, 0.05, 0.15], rotDeg: [24, 0, -12], easing: "Sine", direction: "InOut" },
        { frame: 12, pos: [0.1, 0.12, -0.62], rotDeg: [-22, 0, -22], easing: "Sine", direction: "InOut" },
      ],
      "Right Leg": [
        { frame: 0, pos: [-0.35, 0.05, 0.15], rotDeg: [24, 0, -12], easing: "Sine", direction: "InOut" },
        { frame: 6, pos: [0.1, 0.12, -0.62], rotDeg: [-22, 0, -22], easing: "Sine", direction: "InOut" },
        { frame: 12, pos: [-0.35, 0.05, 0.15], rotDeg: [24, 0, -12], easing: "Sine", direction: "InOut" },
      ],
    },
  };
  const walkFlawReport = analyzeClipTelemetry(flawedWalk, 1);
  assert.ok(
    walkFlawReport.warnings.some((w) => w.includes("WALK_TILTED_ANKLE")),
    `Expected WALK_TILTED_ANKLE warning, got: ${walkFlawReport.warnings.join(" | ")}`
  );
  assert.ok(
    walkFlawReport.warnings.some((w) => w.includes("WALK_OVER_TUCKED_THIGH")),
    `Expected WALK_OVER_TUCKED_THIGH warning, got: ${walkFlawReport.warnings.join(" | ")}`
  );

  for (const cleanName of [
    "jab-right",
    "baki-torso-slip",
    "walk-left",
    "arczi-idle",
    "arczi-walk",
    "arczi-run",
    "arczi-jump",
    "arczi-fall",
    "arczi-land",
    "block-idle",
    "block-hit",
  ]) {
    const clip = readClip(cleanName);
    if (!clip) continue;
    const report = analyzeClipTelemetry(clip, 1);
    assert.equal(report.warnings.length, 0, `${cleanName} must stay warning-free, got: ${report.warnings.join(" | ")}`);
  }
});

test("parseRbxmxToClip and importRbxmxBuffer round-trip Motor6D CFrames, Constant easing, Loop, and KeyframeMarkers", () => {
  const srcClip: RigClip = {
    version: 1,
    name: "rbxmx-src",
    rig: "R6",
    fps: 60,
    durationFrames: 30,
    loop: true,
    markers: [{ frame: 20, kind: "hit", label: "Impact" }],
    tracks: {
      Torso: [
        { frame: 0, pos: [0.05, -0.18, -0.1], rotDeg: [-12, 24, -6], easing: "Linear", direction: "Out" },
        { frame: 10, pos: [0, 0.1, 0.05], rotDeg: [8, -15, 4], easing: "Linear", direction: "InOut" },
        { frame: 30, pos: [0.05, -0.18, -0.1], rotDeg: [-12, 24, -6], easing: "Linear", direction: "Out" },
      ],
      "Right Arm": [
        { frame: 0, pos: [0.1, 0, -0.1], rotDeg: [45, -18, 12], easing: "Linear", direction: "Out" },
        { frame: 20, pos: [0.15, 0.08, -0.2], rotDeg: [95, -25, 16], easing: "Cubic", direction: "Out" },
        { frame: 25, pos: [0, 0, 0], rotDeg: [20, 0, 0], easing: "Constant", direction: "Out" },
        { frame: 30, pos: [0.1, 0, -0.1], rotDeg: [45, -18, 12], easing: "Linear", direction: "Out" },
      ],
      "Left Leg": [
        { frame: 0, pos: [-0.08, 0.04, -0.22], rotDeg: [22, -6, 4], easing: "Linear", direction: "Out" },
        { frame: 10, pos: [0, 0, 0.18], rotDeg: [-18, 3, -2], easing: "Linear", direction: "InOut" },
        { frame: 30, pos: [-0.08, 0.04, -0.22], rotDeg: [22, -6, 4], easing: "Linear", direction: "Out" },
      ],
    },
  };

  const xml = exportClipToRbxmx(srcClip);
  const parsed = parseRbxmxToClip(xml, "roundtrip-rbxmx");
  assert.equal(parsed.loop, true);
  assert.equal(parsed.durationFrames, 30);
  assert.ok(
    parsed.markers?.some((m) => m.frame === 20 && m.label === "Impact" && m.kind === "hit"),
    `Expected Impact hit marker at frame 20, got ${JSON.stringify(parsed.markers)}`
  );

  for (const checkFrame of [0, 10]) {
    const fkOrig = evaluateFK(evaluateClipPose(srcClip, checkFrame));
    const fkParsed = evaluateFK(evaluateClipPose(parsed, checkFrame));
    assert.ok(dist3(fkOrig.Torso.center, fkParsed.Torso.center) < 0.03, `Torso mismatch @f${checkFrame}`);
    assert.ok(dist3(fkOrig["Right Arm"].tipWorld, fkParsed["Right Arm"].tipWorld) < 0.05, `RA mismatch @f${checkFrame}`);
    assert.ok(dist3(fkOrig["Left Leg"].tipWorld, fkParsed["Left Leg"].tipWorld) < 0.05, `LL mismatch @f${checkFrame}`);
  }

  const hold22 = evaluateClipPose(parsed, 22)["Right Arm"].rotDeg[0];
  assert.ok(Math.abs(hold22 - 95) < 0.5, `Expected Constant hold leaving f20 to preserve 95deg @f22, got ${hold22}`);
  const f25Key = parsed.tracks["Right Arm"]?.find((k) => k.frame === 25);
  assert.equal(f25Key?.easing, "Constant", "Expected Constant curve preserved on destination f25 keyframe");

  // Also check Weight=0 Pose exclusion and clipStore disk roundtrip
  const zeroWeightXml = `<roblox version="4"><Item class="KeyframeSequence"><Properties><string name="Name">zw</string><bool name="Loop">false</bool></Properties><Item class="Keyframe"><Properties><float name="Time">0</float></Properties><Item class="Pose"><Properties><string name="Name">Head</string><CoordinateFrame name="CFrame"><X>0</X><Y>3</Y><Z>0</Z><R00>1</R00><R01>0</R01><R02>0</R02><R10>0</R10><R11>1</R11><R12>0</R12><R20>0</R20><R21>0</R21><R22>1</R22></CoordinateFrame><float name="Weight">0</float></Properties></Item></Item></Item></roblox>`;
  const parsedZero = parseRbxmxToClip(zeroWeightXml, "zero-w");
  assert.ok(!parsedZero.tracks.Head || parsedZero.tracks.Head.length === 0, "Weight=0 Pose should be excluded");
  try {
    const saved = importRbxmxBuffer("roundtrip-rbxmx", Buffer.from(xml, "utf8"));
    const reloaded = readClip("roundtrip-rbxmx");
    assert.equal(saved.name, "roundtrip-rbxmx");
    assert.ok(reloaded && reloaded.tracks.Torso && reloaded.tracks.Torso.length >= 3);
  } finally {
    deleteClip("roundtrip-rbxmx");
  }
});
