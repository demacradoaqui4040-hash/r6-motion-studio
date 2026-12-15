import assert from "node:assert/strict";
import test from "node:test";
import {
  applyAutoSmartMotion,
  clipsStructurallyEqual,
  cloneTracksFast,
  computeBreakdownPose,
  createRestPose,
  evaluateClipPose,
  evaluateFK,
  resolveKeyframeTangentHandles,
  sculptClipTrajectory,
  simplifyTrackToBezier,
  solveLimbIkTarget,
} from "../shared/kinematics.js";
import type { Keyframe, RigClip, Vec3 } from "../shared/types.js";

function buildDenseArmFixture(): RigClip {
  const rightArm: Keyframe[] = [];
  const leftArm: Keyframe[] = [];
  for (let f = 0; f <= 37; f++) {
    const t = f / 37;
    rightArm.push({
      frame: f,
      rotDeg: [
        Number((-25 + 145 * Math.sin(t * Math.PI)).toFixed(2)),
        Number((12 * Math.cos(t * Math.PI * 2)).toFixed(2)),
        Number((-8 + 18 * Math.sin(t * Math.PI * 2)).toFixed(2)),
      ],
      easing: "Linear",
      direction: "Out",
    });
    // Crosses +180° continuously (170 -> 178 -> 186 -> 194) to verify Euler unwrapping without +/-360° spikes
    const wrapDeg = 162 + (f - 15) * 8;
    leftArm.push({
      frame: f,
      rotDeg: [wrapDeg, 10, -14],
      easing: "Linear",
      direction: "Out",
    });
  }
  return {
    version: 1,
    name: "dense-arm-fixture",
    rig: "R6",
    fps: 60,
    durationFrames: 37,
    loop: false,
    tracks: {
      "Right Arm": rightArm,
      "Left Arm": leftArm,
    },
    markers: [],
  };
}

test("Bezier auto_clamped produces zero overshoot on flat holds and smooth transition", () => {
  const clip: RigClip = {
    version: 1,
    name: "hold-test",
    rig: "R6",
    fps: 60,
    durationFrames: 30,
    loop: false,
    tracks: {
      "Right Arm": [
        { frame: 0, rotDeg: [0, 0, 0], easing: "Bezier", direction: "Out", rotTangents: { mode: "auto_clamped" } },
        { frame: 10, rotDeg: [0, 0, 0], easing: "Bezier", direction: "Out", rotTangents: { mode: "auto_clamped" } },
        { frame: 20, rotDeg: [90, 0, 0], easing: "Bezier", direction: "Out", rotTangents: { mode: "auto_clamped" } },
        { frame: 30, rotDeg: [90, 0, 0], easing: "Bezier", direction: "Out", rotTangents: { mode: "auto_clamped" } },
      ],
    },
  };

  for (let f = 0; f <= 10; f++) {
    const pose = evaluateClipPose(clip, f);
    assert.ok(Math.abs(pose["Right Arm"].rotDeg[0]) < 1e-4, `Hold 0..10 overshot at f${f}: ${pose["Right Arm"].rotDeg[0]}`);
  }
  for (let f = 20; f <= 30; f++) {
    const pose = evaluateClipPose(clip, f);
    assert.ok(Math.abs(pose["Right Arm"].rotDeg[0] - 90) < 1e-4, `Hold 20..30 overshot at f${f}: ${pose["Right Arm"].rotDeg[0]}`);
  }
  const mid = evaluateClipPose(clip, 15)["Right Arm"].rotDeg[0];
  assert.ok(mid > 35 && mid < 55, `Mid transition should be ~45°, got ${mid}`);
});

test("Bezier aligned, vector, and free tangent handles shape curve independently", () => {
  const mkClip = (mode: "aligned" | "vector" | "free", outDv: number): RigClip => ({
    version: 1,
    name: "tangent-modes",
    rig: "R6",
    fps: 60,
    durationFrames: 20,
    loop: false,
    tracks: {
      "Right Arm": [
        {
          frame: 0,
          rotDeg: [0, 0, 0],
          easing: "Bezier",
          direction: "Out",
          rotTangents: {
            mode,
            out: [
              { dt: 6, dv: outDv },
              { dt: 6, dv: 0 },
              { dt: 6, dv: 0 },
            ],
          },
        },
        { frame: 20, rotDeg: [80, 0, 0], easing: "Bezier", direction: "Out", rotTangents: { mode } },
      ],
    },
  });

  const fastStart = evaluateClipPose(mkClip("free", 70), 6)["Right Arm"].rotDeg[0];
  const linearLike = evaluateClipPose(mkClip("vector", 0), 6)["Right Arm"].rotDeg[0];
  const alignedZero = evaluateClipPose(mkClip("aligned", 0), 6)["Right Arm"].rotDeg[0];

  assert.ok(fastStart > linearLike + 12, `Expected free fast tangent (${fastStart}) > vector (${linearLike})`);
  assert.ok(alignedZero < linearLike, `Expected zero-slope aligned (${alignedZero}) < vector (${linearLike})`);
});

test("computeBreakdownPose supports favor blending and overshoot", () => {
  const clip: RigClip = {
    version: 1,
    name: "breakdown",
    rig: "R6",
    fps: 60,
    durationFrames: 20,
    loop: false,
    tracks: {
      "Right Arm": [
        { frame: 0, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 20, rotDeg: [100, 0, 0], easing: "Linear", direction: "Out" },
      ],
    },
  };

  const quarter = computeBreakdownPose(clip, 10, 0.25, "Right Arm")["Right Arm"].rotDeg[0];
  const threeQuarter = computeBreakdownPose(clip, 10, 0.75, "Right Arm")["Right Arm"].rotDeg[0];
  const overshoot = computeBreakdownPose(clip, 10, 1.15, "Right Arm")["Right Arm"].rotDeg[0];

  assert.ok(Math.abs(quarter - 25) < 0.5, `Expected ~25°, got ${quarter}`);
  assert.ok(Math.abs(threeQuarter - 75) < 0.5, `Expected ~75°, got ${threeQuarter}`);
  assert.ok(overshoot > 110, `Expected overshoot > 110°, got ${overshoot}`);
});

test("simplifyTrackToBezier compresses m1v7-reference Right Arm into sparse Bezier keys faithfully", () => {
  // Deterministic 38-keyframe (f0..f37) combat swing: anticipation -> strike -> overshoot -> settle
  const anchorKeys = [
    { frame: 0, rot: [0, 0, 0] as Vec3 },
    { frame: 8, rot: [-38, -14, -10] as Vec3 },
    { frame: 14, rot: [96, 18, 8] as Vec3 },
    { frame: 18, rot: [108, 22, 10] as Vec3 },
    { frame: 28, rot: [32, 6, 3] as Vec3 },
    { frame: 37, rot: [0, 0, 0] as Vec3 },
  ];
  const sampleSmoothAxis = (f: number, axis: 0 | 1 | 2): number => {
    for (let i = 0; i < anchorKeys.length - 1; i++) {
      const a = anchorKeys[i];
      const b = anchorKeys[i + 1];
      if (f <= b.frame) {
        const u = Math.max(0, Math.min(1, (f - a.frame) / Math.max(1, b.frame - a.frame)));
        const s = u * u * (3 - 2 * u);
        return Math.round((a.rot[axis] + (b.rot[axis] - a.rot[axis]) * s) * 100) / 100;
      }
    }
    return 0;
  };
  const origTrack = Array.from({ length: 38 }, (_, f) => ({
    frame: f,
    rotDeg: [sampleSmoothAxis(f, 0), sampleSmoothAxis(f, 1), sampleSmoothAxis(f, 2)] as Vec3,
    easing: "Linear" as const,
    direction: "Out" as const,
  }));
  const clip: RigClip = {
    version: 1,
    name: "dense-combat-swing-fixture",
    rig: "R6",
    fps: 60,
    durationFrames: 37,
    loop: false,
    tracks: { "Right Arm": origTrack },
  };
  assert.equal(origTrack.length, 38);

  const simplified = simplifyTrackToBezier(origTrack, 2.2, 0.025);
  assert.ok(simplified.length <= 16, `Expected <= 16 sparse keys, got ${simplified.length}`);
  assert.equal(simplified[0].easing, "Bezier");
  assert.equal(simplified[0].rotTangents?.mode, "auto_clamped");

  const simplifiedClip: RigClip = {
    ...clip,
    tracks: { ...clip.tracks, "Right Arm": simplified },
  };
  let maxErr = 0;
  for (let f = 0; f <= clip.durationFrames; f++) {
    const a = evaluateClipPose(clip, f)["Right Arm"].rotDeg;
    const b = evaluateClipPose(simplifiedClip, f)["Right Arm"].rotDeg;
    for (let i = 0; i < 3; i++) {
      maxErr = Math.max(maxErr, Math.abs(a[i] - b[i]));
    }
  }
  assert.ok(maxErr < 4.5, `Expected simplified curve max error < 4.5°, got ${maxErr.toFixed(2)}°`);
});

test("solveLimbIkTarget aims limbs cleanly and cloneTracksFast/clipsStructurallyEqual stay accurate", () => {
  const base = createRestPose();
  const aimed = solveLimbIkTarget(base, "Right Arm", [1.5, 3.5, -2.2]);
  const fk = evaluateFK(aimed);
  assert.ok(fk["Right Arm"].tipWorld[2] < -1.0, `Expected Right Arm extended forward, z=${fk["Right Arm"].tipWorld[2]}`);

  const clipA: RigClip = {
    version: 1,
    name: "eq-test",
    rig: "R6",
    fps: 60,
    durationFrames: 20,
    loop: false,
    tracks: {
      "Right Arm": [{ frame: 0, rotDeg: [10, 20, 30], easing: "Bezier", direction: "Out" }],
    },
    props: [{ id: "p1", preset: "bo_staff", socket: "Right Arm", offset: [0, 0, 0], rotDeg: [0, 0, 0], scale: 1, visible: true }],
  };
  const clipB: RigClip = { ...clipA, tracks: cloneTracksFast(clipA.tracks) };
  assert.equal(clipsStructurallyEqual(clipA, clipB), true);
  clipB.tracks["Right Arm"]![0].rotDeg[0] = 11;
  assert.equal(clipsStructurallyEqual(clipA, clipB), false);
});

test("sculptClipTrajectory isolates single-point edits by default and supports opt-in cosine falloff", () => {
  // 1) 0-key empty track anchors f0 & f20 automatically so only f10 moves
  const emptyTrack: RigClip = {
    version: 1,
    name: "empty-arc",
    rig: "R6",
    fps: 60,
    durationFrames: 20,
    loop: false,
    tracks: {},
  };
  const emptySculpted = sculptClipTrajectory(emptyTrack, "Right Arm", 10, [1.85, 3.6, -2.1]);
  assert.equal(emptySculpted.tracks["Right Arm"]?.length, 3);
  const f0Rot = evaluateClipPose(emptySculpted, 0)["Right Arm"].rotDeg;
  const f20Rot = evaluateClipPose(emptySculpted, 20)["Right Arm"].rotDeg;
  assert.equal(f0Rot[0], 0);
  assert.equal(f20Rot[0], 0);

  // 2) Sparse track moves within < 0.05 st without touching other bones
  const sparse: RigClip = {
    version: 1,
    name: "sparse-arc",
    rig: "R6",
    fps: 60,
    durationFrames: 20,
    loop: false,
    tracks: {
      "Right Arm": [
        { frame: 0, rotDeg: [0, 0, 0], easing: "Bezier", direction: "Out" },
        { frame: 10, rotDeg: [70, 0, 0], easing: "Bezier", direction: "Out" },
        { frame: 20, rotDeg: [0, 0, 0], easing: "Bezier", direction: "Out" },
      ],
    },
  };
  const targetArm: Vec3 = [1.85, 3.6, -2.1];
  const sculptedSparse = sculptClipTrajectory(sparse, "Right Arm", 10, targetArm);
  assert.equal(sculptedSparse.tracks["Right Arm"]?.length, 3);
  assert.equal(sculptedSparse.tracks.Torso, undefined);
  const fkSparse = evaluateFK(evaluateClipPose(sculptedSparse, 10));
  const errSparse = Math.hypot(
    fkSparse["Right Arm"].tipWorld[0] - targetArm[0],
    fkSparse["Right Arm"].tipWorld[1] - targetArm[1],
    fkSparse["Right Arm"].tipWorld[2] - targetArm[2]
  );
  assert.ok(errSparse < 0.05, `Expected arm tip within 0.05 st of target, got ${errSparse.toFixed(4)}`);

  // 3) Dense track with default falloffFrames = 0 mutates ONLY frame 18 (zero neighbor leak)
  const denseFixture = buildDenseArmFixture();
  const orig17 = evaluateFK(evaluateClipPose(denseFixture, 17))["Right Arm"].tipWorld;
  const orig18 = evaluateFK(evaluateClipPose(denseFixture, 18))["Right Arm"].tipWorld;
  const orig19 = evaluateFK(evaluateClipPose(denseFixture, 19))["Right Arm"].tipWorld;
  const orig20 = evaluateFK(evaluateClipPose(denseFixture, 20))["Right Arm"].tipWorld;
  const shifted18: Vec3 = [orig18[0] + 0.6, orig18[1] + 0.4, orig18[2] - 0.3];

  const isolatedDense = sculptClipTrajectory(denseFixture, "Right Arm", 18, shifted18);
  const iso17 = evaluateFK(evaluateClipPose(isolatedDense, 17))["Right Arm"].tipWorld;
  const iso18 = evaluateFK(evaluateClipPose(isolatedDense, 18))["Right Arm"].tipWorld;
  const iso19 = evaluateFK(evaluateClipPose(isolatedDense, 19))["Right Arm"].tipWorld;
  assert.ok(Math.hypot(iso17[0] - orig17[0], iso17[1] - orig17[1], iso17[2] - orig17[2]) < 1e-4);
  assert.ok(Math.hypot(iso19[0] - orig19[0], iso19[1] - orig19[1], iso19[2] - orig19[2]) < 1e-4);
  assert.ok(Math.hypot(iso18[0] - orig18[0], iso18[1] - orig18[1], iso18[2] - orig18[2]) > 0.4);
  assert.ok(
    clipsStructurallyEqual(
      { ...denseFixture, tracks: { "Left Arm": isolatedDense.tracks["Left Arm"] } },
      { ...denseFixture, tracks: { "Left Arm": denseFixture.tracks["Left Arm"] } }
    )
  );

  // 4) Explicit falloffFrames = 3 applies smooth cosine fade across neighbors
  const sculptedDense = sculptClipTrajectory(denseFixture, "Right Arm", 18, shifted18, { falloffFrames: 3 });
  const new19 = evaluateFK(evaluateClipPose(sculptedDense, 19))["Right Arm"].tipWorld;
  const new20 = evaluateFK(evaluateClipPose(sculptedDense, 20))["Right Arm"].tipWorld;
  const move19 = Math.hypot(new19[0] - orig19[0], new19[1] - orig19[1], new19[2] - orig19[2]);
  const move20 = Math.hypot(new20[0] - orig20[0], new20[1] - orig20[1], new20[2] - orig20[2]);
  assert.ok(move19 > move20 && move20 > 0.05, `Expected cosine falloff move19=${move19} > move20=${move20} > 0`);

  const crouchClip: RigClip = {
    version: 1,
    name: "torso-arc",
    rig: "R6",
    fps: 60,
    durationFrames: 10,
    loop: false,
    tracks: {
      Torso: [{ frame: 5, rotDeg: [0, 0, 0], pos: [0, 0, 0], easing: "Sine", direction: "Out" }],
    },
  };
  const torsoSculpted = sculptClipTrajectory(crouchClip, "Torso", 5, [0.4, 2.55, -0.2], {
    falloffFrames: 0,
    floorLock: true,
  });
  const torsoFk = evaluateFK(evaluateClipPose(torsoSculpted, 5));
  const minFootY = Math.min(torsoFk["Left Leg"].minY, torsoFk["Right Leg"].minY);
  assert.ok(minFootY >= -0.02, `Expected floorLock feet >= -0.02, got ${minFootY}`);
});

test("sampleTrackAtFrame unwraps continuous Euler XYZ angles without 360-degree spikes", () => {
  const denseFixture = buildDenseArmFixture();
  const leftTrack = denseFixture.tracks["Left Arm"] ?? [];

  let prevRot = evaluateClipPose(denseFixture, 17)["Left Arm"].rotDeg;
  for (let s = 17 * 4 + 1; s <= 19 * 4; s++) {
    const f = s / 4;
    const sample = evaluateClipPose(denseFixture, f)["Left Arm"].rotDeg;
    for (let ax = 0; ax < 3; ax++) {
      const step = Math.abs(sample[ax] - prevRot[ax]);
      assert.ok(
        step < 25,
        `Expected continuous subframe Euler without 360° wrap spike on Left Arm axis ${ax} @ f${f}: ${prevRot[ax]} -> ${sample[ax]}`
      );
    }
    prevRot = sample;
  }
  assert.ok(leftTrack.length > 0);
});

test("pathMode straight/curved shapes 3D arcs accurately without Bezier contagion", () => {
  // 1) Zero Bezier contagion: f0=Bezier -> f10=Linear must evaluate strictly linearly at f5
  const noContagion: RigClip = {
    version: 1,
    name: "no-contagion",
    rig: "R6",
    fps: 60,
    durationFrames: 10,
    loop: false,
    tracks: {
      "Right Arm": [
        { frame: 0, rotDeg: [0, 0, 0], easing: "Bezier", direction: "Out", rotTangents: { mode: "free", out: [{ dt: 5, dv: 70 }, { dt: 5, dv: 0 }, { dt: 5, dv: 0 }] } },
        { frame: 10, rotDeg: [90, 0, 0], easing: "Linear", direction: "Out" },
      ],
    },
  };
  const midLinearRot = evaluateClipPose(noContagion, 5)["Right Arm"].rotDeg[0];
  assert.ok(Math.abs(midLinearRot - 45) < 0.25, `Expected strict Linear 45°, got ${midLinearRot}`);

  // 2) Straight vs Up/Down/Right/Left directional 3D arc shaping
  const makeSpanClip = (
    pathMode: "straight" | "curved",
    arcDirection: "auto" | "up" | "down" | "left" | "right" = "auto"
  ): RigClip => ({
    version: 1,
    name: `path-${pathMode}-${arcDirection}`,
    rig: "R6",
    fps: 60,
    durationFrames: 20,
    loop: false,
    tracks: {
      "Right Arm": [
        { frame: 0, rotDeg: [45, -30, 0], easing: "Linear", direction: "Out" },
        {
          frame: 20,
          rotDeg: [90, 30, 0],
          easing: "Linear",
          direction: "Out",
          pathMode,
          arcDirection,
          arcAmount: 0.9,
        },
      ],
    },
  });

  const straightClip = makeSpanClip("straight");
  const fk0 = evaluateFK(evaluateClipPose(straightClip, 0))["Right Arm"].tipWorld;
  const fk20 = evaluateFK(evaluateClipPose(straightClip, 20))["Right Arm"].tipWorld;
  const fkMidStraight = evaluateFK(evaluateClipPose(straightClip, 10))["Right Arm"].tipWorld;
  const chordMid = [(fk0[0] + fk20[0]) * 0.5, (fk0[1] + fk20[1]) * 0.5, (fk0[2] + fk20[2]) * 0.5];
  const straightErr = Math.hypot(
    fkMidStraight[0] - chordMid[0],
    fkMidStraight[1] - chordMid[1],
    fkMidStraight[2] - chordMid[2]
  );
  assert.ok(straightErr < 0.1, `Expected straight 3D path collinearity < 0.1 st, got ${straightErr.toFixed(4)}`);

  const fkUp = evaluateFK(evaluateClipPose(makeSpanClip("curved", "up"), 10))["Right Arm"].tipWorld;
  const fkDown = evaluateFK(evaluateClipPose(makeSpanClip("curved", "down"), 10))["Right Arm"].tipWorld;
  const fkRight = evaluateFK(evaluateClipPose(makeSpanClip("curved", "right"), 10))["Right Arm"].tipWorld;
  const fkLeft = evaluateFK(evaluateClipPose(makeSpanClip("curved", "left"), 10))["Right Arm"].tipWorld;
  assert.ok(fkUp[1] - fkMidStraight[1] > 0.35, `Expected up arc Y lift > 0.35, got ${fkUp[1] - fkMidStraight[1]}`);
  assert.ok(fkMidStraight[1] - fkDown[1] > 0.35, `Expected down arc Y drop > 0.35, got ${fkMidStraight[1] - fkDown[1]}`);
  assert.ok(fkRight[0] - fkMidStraight[0] > 0.35, `Expected right arc +X > 0.35, got ${fkRight[0] - fkMidStraight[0]}`);
  assert.ok(fkMidStraight[0] - fkLeft[0] > 0.35, `Expected left arc -X > 0.35, got ${fkMidStraight[0] - fkLeft[0]}`);

  // 3) Automated smart timing classifier
  const combo: RigClip = {
    version: 1,
    name: "smart-combo",
    rig: "R6",
    fps: 60,
    durationFrames: 30,
    loop: false,
    markers: [{ frame: 14, label: "Strike Snap", kind: "active" }],
    tracks: {
      "Right Arm": [
        { frame: 0, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 10, rotDeg: [15, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 14, rotDeg: [110, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 24, rotDeg: [20, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 30, rotDeg: [20, 0, 0], easing: "Linear", direction: "Out" },
      ],
    },
  };
  const smart = applyAutoSmartMotion(combo, "Right Arm");
  const k = smart.tracks["Right Arm"]!;
  assert.equal(k[2].easing, "Quad");
  assert.equal(k[2].direction, "In");
  assert.equal(k[2].pathMode, "straight");
  assert.equal(k[3].easing, "Cubic");
  assert.equal(k[3].direction, "Out");
  assert.equal(k[4].easing, "Linear");
});
