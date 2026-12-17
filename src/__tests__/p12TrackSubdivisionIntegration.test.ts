import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { editClipKeyframes } from "../server/clipOps.js";
import { readClip, writeClip } from "../server/clipStore.js";
import { upsertClipPose } from "../shared/exporters.js";
import { mutateJointKeyframe } from "../shared/keyframeOps.js";
import {
  clipsStructurallyEqual,
  createRestPose,
  evaluateClipPose,
  evaluateFK,
  sampleTrackAtFrame,
  sculptClipTrajectory,
} from "../shared/kinematics.js";
import type { JointName, Keyframe, RigClip, Vec3 } from "../shared/types.js";

function makeClip(
  tracks: Partial<Record<JointName, Keyframe[]>>,
  durationFrames = 12,
  loop = false
): RigClip {
  return {
    version: 1,
    name: "p12-int-test",
    rig: "R6",
    fps: 30,
    durationFrames,
    loop,
    tracks,
  };
}

function measureTrackError(
  origClip: RigClip,
  nextClip: RigClip,
  joint: JointName,
  startFrame = 0,
  endFrame = origClip.durationFrames,
  subSteps = 10
): { maxRotErr: number; maxPosErr: number; maxTipErr: number } {
  let maxRotErr = 0;
  let maxPosErr = 0;
  let maxTipErr = 0;
  const total = Math.round((endFrame - startFrame) * subSteps);
  for (let i = 0; i <= total; i++) {
    const rawF = startFrame + i / subSteps;
    const f =
      i === total && origClip.loop && endFrame === origClip.durationFrames
        ? Math.max(0, origClip.durationFrames - 1e-4)
        : rawF;
    const p0 = evaluateClipPose(origClip, f);
    const p1 = evaluateClipPose(nextClip, f);
    for (let ax = 0; ax < 3; ax++) {
      maxRotErr = Math.max(maxRotErr, Math.abs(p1[joint].rotDeg[ax] - p0[joint].rotDeg[ax]));
      maxPosErr = Math.max(maxPosErr, Math.abs(p1[joint].pos[ax] - p0[joint].pos[ax]));
    }
    const fk0 = evaluateFK(p0)[joint].tipWorld;
    const fk1 = evaluateFK(p1)[joint].tipWorld;
    maxTipErr = Math.max(
      maxTipErr,
      Math.hypot(fk1[0] - fk0[0], fk1[1] - fk0[1], fk1[2] - fk0[2])
    );
  }
  return { maxRotErr, maxPosErr, maxTipErr };
}

function withIsolatedProjectsDir<T>(fn: () => T): T {
  const prevDir = process.env.ANIM_STUDIO_PROJECTS_DIR;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "anim-studio-p12-int-"));
  process.env.ANIM_STUDIO_PROJECTS_DIR = tmpDir;
  try {
    return fn();
  } finally {
    if (prevDir === undefined) delete process.env.ANIM_STUDIO_PROJECTS_DIR;
    else process.env.ANIM_STUDIO_PROJECTS_DIR = prevDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

test("A. Basic insertion at 25%, 50%, 75% across all 4 routes preserves symmetric & asymmetric Bezier", () => {
  const symClip = makeClip({
    "Right Arm": [
      { frame: 0, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
      { frame: 12, rotDeg: [90, 0, 0], easing: "Bezier", direction: "Out" },
    ],
  });
  const asymClip = makeClip({
    "Right Arm": [
      {
        frame: 0,
        rotDeg: [-60, 0, 10],
        easing: "Linear",
        direction: "Out",
        rotTangents: {
          mode: "free",
          axisModes: ["free", "aligned", "vector"],
          out: [{ dt: 1.5, dv: 140 }, { dt: 2, dv: 25 }, null],
        },
      },
      {
        frame: 12,
        rotDeg: [60, 30, -10],
        easing: "Bezier",
        direction: "Out",
        rotTangents: {
          mode: "free",
          axisModes: ["free", "aligned", "vector"],
          in: [{ dt: -10.0, dv: -5 }, { dt: -3, dv: -12 }, null],
        },
      },
    ],
  });

  for (const base of [symClip, asymClip]) {
    for (const f of [3, 6, 9]) {
      // 1) mutateJointKeyframe (no pose override)
      const mClip = mutateJointKeyframe(base, "Right Arm", f, {});
      const mErr = measureTrackError(base, mClip, "Right Arm");
      assert.ok(mErr.maxRotErr < 1e-9, `mutateJointKeyframe @f${f}: rotErr=${mErr.maxRotErr}`);
      assert.ok(mErr.maxPosErr < 1e-9, `mutateJointKeyframe @f${f}: posErr=${mErr.maxPosErr}`);

      // 2) upsertClipPose with evaluated pose (same as pressing K)
      const evalPose = evaluateClipPose(base, f);
      const uClip = upsertClipPose(base, f, evalPose, undefined, undefined, ["Right Arm"]);
      const uErr = measureTrackError(base, uClip, "Right Arm");
      assert.ok(uErr.maxRotErr < 1e-9, `upsertClipPose @f${f}: rotErr=${uErr.maxRotErr}`);

      // 3) sculptClipTrajectory with zero delta on exact world tip (Case A sculpt)
      const exactTip = evaluateFK(evalPose)["Right Arm"].tipWorld;
      const sClip = sculptClipTrajectory(base, "Right Arm", f, exactTip);
      const sErr = measureTrackError(base, sClip, "Right Arm");
      assert.ok(sErr.maxRotErr < 1e-9, `sculptClipTrajectory @f${f}: rotErr=${sErr.maxRotErr}`);
    }
  }

  // 4) editClipKeyframes("subdivide_keys") with 1 subdivision (50%) and 3 subdivisions (25%/50%/75%)
  withIsolatedProjectsDir(() => {
    for (const subs of [1, 3]) {
      const name = `asym-sub-${subs}`;
      writeClip({ ...asymClip, name });
      const res = editClipKeyframes(name, {
        action: "subdivide_keys",
        startFrame: 0,
        endFrame: 12,
        subdivisions: subs,
        joints: ["Right Arm"],
      });
      const expectedCount = subs === 1 ? 3 : 5;
      assert.equal(res.clip.tracks["Right Arm"]?.length, expectedCount);
      const reloaded = readClip(name)!;
      const err = measureTrackError(asymClip, reloaded, "Right Arm");
      assert.ok(err.maxRotErr < 1e-9, `subdivide_keys(${subs}) disk round-trip rotErr=${err.maxRotErr}`);
    }
  });
});

test("B. Artistic curves: S-curve overshoot, extreme angular whip, overlapping handles & JSON round-trip", () => {
  const sCurve = makeClip({
    "Right Arm": [
      {
        frame: 0,
        rotDeg: [0, 0, 0],
        easing: "Linear",
        direction: "Out",
        rotTangents: { mode: "free", out: [{ dt: 4.5, dv: -75 }, null, null] },
      },
      {
        frame: 12,
        rotDeg: [60, 0, 0],
        easing: "Bezier",
        direction: "Out",
        rotTangents: { mode: "free", in: [{ dt: -4.5, dv: 75 }, null, null] },
      },
    ],
  });

  // Prior to P1.2 Step 2 this produced 14.94 deg error; now must be < 1e-9 deg across all routes!
  const mS = mutateJointKeyframe(sCurve, "Right Arm", 6, {});
  const uS = upsertClipPose(sCurve, 6, evaluateClipPose(sCurve, 6));
  const scS = sculptClipTrajectory(
    sCurve,
    "Right Arm",
    6,
    evaluateFK(evaluateClipPose(sCurve, 6))["Right Arm"].tipWorld
  );
  for (const cand of [mS, uS, scS, JSON.parse(JSON.stringify(mS)) as RigClip]) {
    const err = measureTrackError(sCurve, cand, "Right Arm");
    assert.ok(err.maxRotErr < 1e-9, `S-curve split error too high: ${err.maxRotErr}`);
    assert.ok(err.maxTipErr < 1e-9, `S-curve tip error too high: ${err.maxTipErr}`);
  }

  // Extreme whip (legal 0.05 dt, 160 dv on [0..30] split at f1)
  const whip = makeClip(
    {
      "Right Arm": [
        {
          frame: 0,
          rotDeg: [0, 0, 0],
          easing: "Linear",
          direction: "Out",
          rotTangents: { mode: "free", out: [{ dt: 0.05, dv: 160 }, null, null] },
        },
        {
          frame: 30,
          rotDeg: [90, 0, 0],
          easing: "Bezier",
          direction: "Out",
          rotTangents: { mode: "free", in: [{ dt: -1, dv: 0 }, null, null] },
        },
      ],
    },
    30
  );
  const whipSplit = JSON.parse(
    JSON.stringify(mutateJointKeyframe(whip, "Right Arm", 1, {}))
  ) as RigClip;
  const whipErr = measureTrackError(whip, whipSplit, "Right Arm", 0, 30, 20);
  assert.ok(whipErr.maxRotErr < 1e-9, `Extreme whip JSON error too high: ${whipErr.maxRotErr}`);

  // Overlapping handles (out.dt=8, in.dt=-6 on [0..10])
  const overlap = makeClip(
    {
      "Right Arm": [
        {
          frame: 0,
          rotDeg: [-30, 0, 0],
          easing: "Linear",
          direction: "Out",
          rotTangents: { mode: "free", out: [{ dt: 8, dv: 120 }, null, null] },
        },
        {
          frame: 10,
          rotDeg: [50, 0, 0],
          easing: "Bezier",
          direction: "Out",
          rotTangents: { mode: "free", in: [{ dt: -6, dv: -90 }, null, null] },
        },
      ],
    },
    10
  );
  const overlapSplit = mutateJointKeyframe(overlap, "Right Arm", 4, {});
  const ovErr = measureTrackError(overlap, overlapSplit, "Right Arm", 0, 10);
  assert.ok(ovErr.maxRotErr < 1e-9, `Overlapping split error: ${ovErr.maxRotErr}`);
});

test("C. Position-only, rotation-only, and combined multi-axis independence with mixed modes", () => {
  // Position-only Torso clip: rotation is flat 0 -> rotTangents must stay undefined on split
  const posOnly = makeClip({
    Torso: [
      {
        frame: 0,
        pos: [0, 0, 0],
        rotDeg: [0, 0, 0],
        easing: "Linear",
        direction: "Out",
        posTangents: {
          mode: "free",
          axisModes: ["free", "aligned", null],
          out: [{ dt: 2, dv: 1.5 }, { dt: 4, dv: -0.8 }, null],
        },
      },
      {
        frame: 12,
        pos: [1.0, 0.5, -0.4],
        rotDeg: [0, 0, 0],
        easing: "Bezier",
        direction: "Out",
        posTangents: {
          mode: "free",
          axisModes: ["free", "aligned", null],
          in: [{ dt: -3, dv: 0.9 }, { dt: -4, dv: 0.2 }, null],
        },
      },
    ],
  });
  const posSplit = mutateJointKeyframe(posOnly, "Torso", 5, {});
  const k5Pos = posSplit.tracks.Torso!.find((k) => k.frame === 5)!;
  assert.equal(k5Pos.rotTangents, undefined, "Flat rotation must not materialize rotTangents");
  assert.ok(k5Pos.posTangents?.in?.[0] && k5Pos.posTangents?.out?.[0]);
  const posErr = measureTrackError(posOnly, posSplit, "Torso");
  assert.ok(posErr.maxPosErr < 1e-9 && posErr.maxRotErr === 0);

  // Rotation-only Right Arm: pos is flat 0 -> posTangents and pos must stay undefined on split
  const rotOnly = makeClip({
    "Right Arm": [
      {
        frame: 0,
        rotDeg: [0, -20, 15],
        easing: "Linear",
        direction: "Out",
        rotTangents: { mode: "free", out: [{ dt: 2, dv: 90 }, null, { dt: 5, dv: -40 }] },
      },
      {
        frame: 12,
        rotDeg: [80, 40, -30],
        easing: "Bezier",
        direction: "Out",
        rotTangents: { mode: "free", in: [{ dt: -8, dv: -20 }, null, { dt: -2, dv: 35 }] },
      },
    ],
  });
  const rotSplit = upsertClipPose(rotOnly, 4, evaluateClipPose(rotOnly, 4), undefined, undefined, [
    "Right Arm",
  ]);
  const k4Rot = rotSplit.tracks["Right Arm"]!.find((k) => k.frame === 4)!;
  assert.equal(k4Rot.pos, undefined);
  assert.equal(k4Rot.posTangents, undefined, "Flat pos must not materialize posTangents");
  assert.equal(measureTrackError(rotOnly, rotSplit, "Right Arm").maxRotErr < 1e-9, true);

  // Combined position + rotation with all 3 axes active and independent modes
  const combined = makeClip({
    Torso: [
      {
        frame: 0,
        pos: [-0.2, 0.1, 0.3],
        rotDeg: [-15, 25, -10],
        easing: "Linear",
        direction: "Out",
        rotTangents: {
          mode: "auto_clamped",
          axisModes: ["free", "vector", null],
          out: [{ dt: 2.5, dv: 65 }, null, null],
        },
        posTangents: {
          mode: "free",
          axisModes: ["free", "auto_clamped", "vector"],
          out: [{ dt: 3, dv: 0.7 }, null, null],
        },
      },
      {
        frame: 12,
        pos: [0.6, -0.4, 0.9],
        rotDeg: [45, -35, 50],
        easing: "Bezier",
        direction: "InOut",
        rotTangents: {
          mode: "auto_clamped",
          axisModes: ["free", "vector", null],
          in: [{ dt: -6, dv: -35 }, null, null],
        },
        posTangents: {
          mode: "free",
          axisModes: ["free", "auto_clamped", "vector"],
          in: [{ dt: -5, dv: -0.5 }, null, null],
        },
      },
    ],
  });
  const combSplit = mutateJointKeyframe(combined, "Torso", 7, {});
  const combErr = measureTrackError(combined, combSplit, "Torso");
  assert.ok(combErr.maxRotErr < 1e-9 && combErr.maxPosErr < 1e-9);
});

test("D. Ownership preservation, explicit easing overrides, and Case B artistic modifications", () => {
  // 1) [f0 (Linear) -> f12 (Bezier)]: f12 owns Bezier! Omitting easing on mutate/upsert MUST stay Bezier
  const destOwned = makeClip({
    "Right Arm": [
      {
        frame: 0,
        rotDeg: [0, 0, 0],
        easing: "Linear",
        direction: "Out",
        rotTangents: { mode: "free", out: [{ dt: 2, dv: 100 }, null, null] },
      },
      {
        frame: 12,
        rotDeg: [60, 0, 0],
        easing: "Bezier",
        direction: "InOut",
        rotTangents: { mode: "free", in: [{ dt: -6, dv: -25 }, null, null] },
      },
    ],
  });

  const mutOmitted = mutateJointKeyframe(destOwned, "Right Arm", 6, {});
  const mutK6 = mutOmitted.tracks["Right Arm"]!.find((k) => k.frame === 6)!;
  assert.equal(mutK6.easing, "Bezier", "Must inherit destination owner f12.easing, never f0's Linear");
  assert.equal(mutK6.direction, "InOut");
  assert.ok(mutOmitted.tracks["Right Arm"]![0].rotTangents?.out?.[0], "f0.out must be subdivided, not pruned");
  assert.ok(measureTrackError(destOwned, mutOmitted, "Right Arm").maxRotErr < 1e-9);

  const upsertOmitted = upsertClipPose(destOwned, 6, evaluateClipPose(destOwned, 6));
  const upK6 = upsertOmitted.tracks["Right Arm"]!.find((k) => k.frame === 6)!;
  assert.equal(upK6.easing, "Bezier", "upsertClipPose must NOT inject default 'Sine' inside Bezier segment");
  assert.equal(upK6.direction, "InOut");
  assert.ok(measureTrackError(destOwned, upsertOmitted, "Right Arm").maxRotErr < 1e-9);

  // 2) [f0 (Bezier) -> f12 (Linear)]: f12 owns Linear! Omitting easing must NOT inherit f0's Bezier
  const linearOwned = makeClip({
    "Right Arm": [
      { frame: 0, rotDeg: [0, 0, 0], easing: "Bezier", direction: "Out" },
      { frame: 12, rotDeg: [60, 0, 0], easing: "Linear", direction: "Out" },
    ],
  });
  const mutLin = mutateJointKeyframe(linearOwned, "Right Arm", 6, {});
  assert.equal(mutLin.tracks["Right Arm"]!.find((k) => k.frame === 6)!.easing, "Linear");
  assert.equal(mutLin.tracks["Right Arm"]!.find((k) => k.frame === 6)!.rotTangents, undefined);

  // 3) Explicit non-Bezier easing disables subdivision and prunes lost handles
  const explicitLin = mutateJointKeyframe(destOwned, "Right Arm", 6, { easing: "Linear" });
  assert.equal(explicitLin.tracks["Right Arm"]!.find((k) => k.frame === 6)!.easing, "Linear");
  assert.equal(explicitLin.tracks["Right Arm"]![0].rotTangents, undefined);

  // 4) Case B artistic pose override on rot.X only: preserves outer segments, untouched Y/Z, and new X value
  const fourKey = makeClip(
    {
      "Right Arm": [
        { frame: 0, rotDeg: [-40, 10, 0], easing: "Linear", direction: "Out" },
        {
          frame: 6,
          rotDeg: [0, 20, 0],
          easing: "Bezier",
          direction: "Out",
          rotTangents: { mode: "auto_clamped" },
        },
        {
          frame: 18,
          rotDeg: [80, 60, 0],
          easing: "Bezier",
          direction: "Out",
          rotTangents: { mode: "free", in: [{ dt: -4, dv: -30 }, null, null] },
        },
        { frame: 24, rotDeg: [30, 20, 0], easing: "Bezier", direction: "Out" },
      ],
    },
    24
  );
  const eval12 = evaluateClipPose(fourKey, 12)["Right Arm"].rotDeg;
  const caseB = mutateJointKeyframe(fourKey, "Right Arm", 12, {
    rotDeg: [110, eval12[1], eval12[2]],
  });
  const k12B = caseB.tracks["Right Arm"]!.find((k) => k.frame === 12)!;
  assert.equal(k12B.rotDeg[0], 110, "Explicit Case B rot.X value must be applied");
  // Untouched rot.Y and outer segments [0..6] and [18..24] must stay invariant!
  for (const [fA, fB] of [
    [0, 6],
    [18, 24],
  ] as const) {
    const outerErr = measureTrackError(fourKey, caseB, "Right Arm", fA, fB);
    assert.ok(outerErr.maxRotErr < 1e-9, `Outer segment [${fA}..${fB}] drifted by ${outerErr.maxRotErr}`);
  }
  for (let f = 0; f <= 24; f += 0.5) {
    const y0 = sampleTrackAtFrame(fourKey.tracks["Right Arm"], f, 24, false).rotDeg[1];
    const y1 = sampleTrackAtFrame(caseB.tracks["Right Arm"], f, 24, false).rotDeg[1];
    assert.ok(Math.abs(y1 - y0) < 1e-9, `Untouched sibling rot.Y drifted at f${f}: ${Math.abs(y1 - y0)}`);
  }

  // 5) Real 3D drag via sculptClipTrajectory modifies target pose without hurting unrelated bones
  const tip12 = evaluateFK(evaluateClipPose(fourKey, 12))["Right Arm"].tipWorld;
  const sculpted = sculptClipTrajectory(fourKey, "Right Arm", 12, [
    tip12[0] + 0.5,
    tip12[1] + 0.4,
    tip12[2] - 0.3,
  ]);
  const scTip12 = evaluateFK(evaluateClipPose(sculpted, 12))["Right Arm"].tipWorld;
  assert.ok(Math.hypot(scTip12[0] - (tip12[0] + 0.5), scTip12[1] - (tip12[1] + 0.4), scTip12[2] - (tip12[2] - 0.3)) < 0.05);
  assert.equal(sculpted.tracks.Torso, undefined);
});

test("E. Replacing existing keyframe never subdivides and preserves untouched axes & handles", () => {
  const clip = makeClip({
    "Right Arm": [
      { frame: 0, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
      {
        frame: 6,
        rotDeg: [35, -15, 20],
        easing: "Bezier",
        direction: "Out",
        rotTangents: {
          mode: "free",
          in: [{ dt: -2, dv: -20 }, { dt: -3, dv: 10 }, null],
          out: [{ dt: 2, dv: 25 }, { dt: 3, dv: -8 }, null],
        },
      },
      { frame: 12, rotDeg: [90, 30, -10], easing: "Bezier", direction: "Out" },
    ],
  });

  const mutReplaced = mutateJointKeyframe(clip, "Right Arm", 6, { rotDeg: [50, -15, 20] });
  const k6Mut = mutReplaced.tracks["Right Arm"]![1];
  assert.equal(mutReplaced.tracks["Right Arm"]!.length, 3);
  assert.deepEqual(k6Mut.rotTangents?.in?.[1], { dt: -3, dv: 10 });
  assert.deepEqual(k6Mut.rotTangents?.out?.[0], { dt: 2, dv: 25 });

  const poseReplace = createRestPose();
  poseReplace["Right Arm"].rotDeg = [55, -10, 15];
  const upReplaced = upsertClipPose(clip, 6, poseReplace, undefined, undefined, ["Right Arm"]);
  assert.deepEqual(upReplaced.tracks["Right Arm"]![1].rotTangents, clip.tracks["Right Arm"]![1].rotTangents);
});

test("F. Multiple insertions into the same segment are order-independent & leave outside segments untouched", () => {
  const clip = makeClip(
    {
      "Right Arm": [
        { frame: 0, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        {
          frame: 6,
          rotDeg: [10, 0, 0],
          easing: "Bezier",
          direction: "Out",
          rotTangents: {
            mode: "free",
            out: [{ dt: 4.5, dv: -75 }, null, null],
          },
        },
        {
          frame: 18,
          rotDeg: [70, 0, 0],
          easing: "Bezier",
          direction: "Out",
          rotTangents: {
            mode: "free",
            in: [{ dt: -4.5, dv: 75 }, null, null],
            out: [{ dt: 2, dv: 10 }, null, null],
          },
        },
        { frame: 24, rotDeg: [20, 0, 0], easing: "Bezier", direction: "Out" },
      ],
    },
    24
  );

  const insertSequence = (frames: number[]) => {
    let cur = clip;
    for (const f of frames) cur = mutateJointKeyframe(cur, "Right Arm", f, {});
    return cur;
  };
  const asc = insertSequence([9, 12, 15]);
  const desc = insertSequence([15, 12, 9]);
  const midFirst = insertSequence([12, 9, 15]);

  for (const res of [asc, desc, midFirst]) {
    assert.equal(res.tracks["Right Arm"]!.length, 7);
    const err = measureTrackError(clip, res, "Right Arm", 0, 24);
    assert.ok(err.maxRotErr < 1e-9, `Multi-split drift: ${err.maxRotErr}`);
    // Outside [0..6] and [18..24] untouched
    assert.deepEqual(res.tracks["Right Arm"]![0], clip.tracks["Right Arm"]![0]);
    assert.deepEqual(res.tracks["Right Arm"]![6], clip.tracks["Right Arm"]![3]);
  }
  const diffAscDesc = measureTrackError(asc, desc, "Right Arm", 0, 24);
  const diffAscMid = measureTrackError(asc, midFirst, "Right Arm", 0, 24);
  assert.ok(diffAscDesc.maxRotErr < 1e-10 && diffAscMid.maxRotErr < 1e-10);
});

test("G. Non-Bezier segments stay unchanged & open-loop wrap Bezier subdivides accurately", () => {
  // Linear, Constant, Sine, Spline keep existing behavior
  const nonBez = makeClip(
    {
      "Right Arm": [
        { frame: 0, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 6, rotDeg: [30, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 12, rotDeg: [90, 0, 0], easing: "Constant", direction: "Out" },
        { frame: 18, rotDeg: [40, 0, 0], easing: "Sine", direction: "InOut" },
      ],
    },
    18
  );
  const mLin = mutateJointKeyframe(nonBez, "Right Arm", 3, {});
  assert.equal(mLin.tracks["Right Arm"]!.find((k) => k.frame === 3)!.easing, "Linear");
  assert.equal(mLin.tracks["Right Arm"]!.find((k) => k.frame === 3)!.rotTangents, undefined);
  assert.ok(measureTrackError(nonBez, mLin, "Right Arm", 0, 6).maxRotErr < 1e-9);

  const mConst = mutateJointKeyframe(nonBez, "Right Arm", 9, {});
  assert.equal(mConst.tracks["Right Arm"]!.find((k) => k.frame === 9)!.easing, "Constant");

  const uSine = upsertClipPose(nonBez, 15, evaluateClipPose(nonBez, 15));
  assert.equal(uSine.tracks["Right Arm"]!.find((k) => k.frame === 15)!.easing, "Sine");

  // Open-loop wrap Bezier [f16 -> f4] (dur=20, loop=true): split at f18, then f2
  const openLoop = makeClip(
    {
      "Right Arm": [
        {
          frame: 4,
          rotDeg: [20, 0, 0],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: {
            mode: "free",
            in: [{ dt: -2.5, dv: -45 }, null, null],
            out: [{ dt: 3, dv: 15 }, null, null],
          },
        },
        { frame: 12, rotDeg: [80, 0, 0], easing: "Linear", direction: "Out" },
        {
          frame: 16,
          rotDeg: [70, 0, 0],
          easing: "Linear",
          direction: "Out",
          rotTangents: { mode: "free", out: [{ dt: 2, dv: -35 }, null, null] },
        },
      ],
    },
    20,
    true
  );

  const wrap18 = mutateJointKeyframe(openLoop, "Right Arm", 18, {});
  const wrap18Then2 = mutateJointKeyframe(wrap18, "Right Arm", 2, {});
  const wrapErr = measureTrackError(openLoop, wrap18Then2, "Right Arm", 0, 20);
  assert.ok(wrapErr.maxRotErr < 1e-9, `Open-loop wrap subdivision error: ${wrapErr.maxRotErr}`);
});

test("H. No hidden handles, no dormant handle revival, and undo-snapshot immutability", () => {
  // One-sided segment [f0 (Linear) -> f10 (Bezier)]: f0 has no incoming Bezier, f10 has no outgoing Bezier
  const oneSided = makeClip(
    {
      "Right Arm": [
        {
          frame: 0,
          rotDeg: [0, 0, 0],
          easing: "Linear",
          direction: "Out",
          rotTangents: { mode: "free", out: [{ dt: 2, dv: 40 }, null, null] },
        },
        {
          frame: 10,
          rotDeg: [60, 0, 0],
          easing: "Bezier",
          direction: "Out",
          rotTangents: { mode: "free", in: [{ dt: -3, dv: -20 }, null, null] },
        },
        { frame: 20, rotDeg: [20, 0, 0], easing: "Linear", direction: "Out" },
      ],
    },
    20
  );

  const beforeSnap = JSON.stringify(oneSided);
  const afterSplit = mutateJointKeyframe(oneSided, "Right Arm", 5, {});
  // Original snapshot used by undo stack must remain 100% immutable
  assert.equal(JSON.stringify(oneSided), beforeSnap);
  assert.equal(clipsStructurallyEqual(oneSided, afterSplit), false);

  const f0 = afterSplit.tracks["Right Arm"]![0];
  const f10 = afterSplit.tracks["Right Arm"]![2];
  assert.equal(f0.rotTangents?.in, undefined, "Must NOT synthesize hidden f0.in on non-Bezier side");
  assert.equal(f10.rotTangents?.out, undefined, "Must NOT synthesize hidden f10.out on Linear outgoing side");
  assert.ok(measureTrackError(oneSided, afterSplit, "Right Arm", 0, 20).maxRotErr < 1e-9);
});
