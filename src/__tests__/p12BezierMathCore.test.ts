import assert from "node:assert/strict";
import test from "node:test";
import {
  evaluateCubicBezierAtX,
  solveCubicBezierParamAtX,
  splitCubicBezier1D,
} from "../shared/easing.js";
import {
  resolveKeyframeTangentHandles,
  resolveSegmentBezierControls,
  sampleTrackAtFrame,
} from "../shared/kinematics.js";
import type { BezierHandle2D, Keyframe } from "../shared/types.js";

function evalSplitPiecewise(
  x0: number,
  y0: number,
  outHandle: BezierHandle2D,
  inHandle: BezierHandle2D,
  x3: number,
  y3: number,
  xSplit: number,
  x: number
): { yOrig: number; ySplit: number } {
  const split = splitCubicBezier1D(x0, y0, outHandle, inHandle, x3, y3, xSplit);
  const yOrig = evaluateCubicBezierAtX(
    x0,
    y0,
    x0 + outHandle.dt,
    y0 + outHandle.dv,
    x3 + inHandle.dt,
    y3 + inHandle.dv,
    x3,
    y3,
    x
  );
  const ySplit =
    x <= split.x
      ? evaluateCubicBezierAtX(
          x0,
          y0,
          x0 + split.leftOut.dt,
          y0 + split.leftOut.dv,
          split.x + split.midIn.dt,
          split.y + split.midIn.dv,
          split.x,
          split.y,
          x
        )
      : evaluateCubicBezierAtX(
          split.x,
          split.y,
          split.x + split.midOut.dt,
          split.y + split.midOut.dv,
          x3 + split.rightIn.dt,
          y3 + split.rightIn.dv,
          x3,
          y3,
          x
        );
  return { yOrig, ySplit };
}

function measureMaxSplitError(
  x0: number,
  y0: number,
  outHandle: BezierHandle2D,
  inHandle: BezierHandle2D,
  x3: number,
  y3: number,
  xSplit: number,
  samples = 240
): number {
  let maxErr = 0;
  for (let i = 0; i <= samples; i++) {
    const x = x0 + ((x3 - x0) * i) / samples;
    const { yOrig, ySplit } = evalSplitPiecewise(x0, y0, outHandle, inHandle, x3, y3, xSplit, x);
    const err = Math.abs(ySplit - yOrig);
    if (err > maxErr) maxErr = err;
  }
  return maxErr;
}

function referenceBisectionSolveU(
  x0: number,
  x1Raw: number,
  x2Raw: number,
  x3: number,
  xTarget: number
): number {
  const x1 = Math.max(x0, Math.min(x3, x1Raw));
  const x2 = Math.max(x0, Math.min(x3, x2Raw));
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 64; i++) {
    const u = 0.5 * (lo + hi);
    const m = 1 - u;
    const xu = m * m * m * x0 + 3 * m * m * u * x1 + 3 * m * u * u * x2 + u * u * u * x3;
    if (xu === xTarget) return u;
    if (xu < xTarget) lo = u;
    else hi = u;
  }
  return 0.5 * (lo + hi);
}

test("1. Symmetric Bezier curve split at 25%, 50%, and 75% preserves geometry exactly", () => {
  const outH: BezierHandle2D = { dt: 4, dv: 30 };
  const inH: BezierHandle2D = { dt: -4, dv: -30 };
  for (const frac of [0.25, 0.5, 0.75]) {
    const xSplit = 12 * frac;
    const split = splitCubicBezier1D(0, 0, outH, inH, 12, 90, xSplit);
    assert.ok(Math.abs(split.u - frac) < 1e-11, `Symmetric linear X(u) expected u=${frac}, got ${split.u}`);
    assert.equal(split.isMidTangentCollinear, true);
    assert.ok(split.midSlope !== null && Number.isFinite(split.midSlope));
    const maxErr = measureMaxSplitError(0, 0, outH, inH, 12, 90, xSplit);
    assert.ok(maxErr < 1e-10, `Expected max geometric error < 1e-10 at frac=${frac}, got ${maxErr}`);
  }
});

test("2. Asymmetric temporal handles solve true u* (never normalized X) and match curve", () => {
  const outH: BezierHandle2D = { dt: 1.5, dv: 140 };
  const inH: BezierHandle2D = { dt: -10.0, dv: -5 };
  for (const [frac, expectedU] of [
    [0.25, 0.519476],
    [0.5, 0.743335],
    [0.75, 0.888718],
  ] as const) {
    const xSplit = 12 * frac;
    const split = splitCubicBezier1D(0, -60, outH, inH, 12, 60, xSplit);
    assert.ok(
      Math.abs(split.u - frac) > 0.13,
      `Expected u* to differ strongly from normalized frame ratio ${frac}, got u=${split.u}`
    );
    assert.ok(Math.abs(split.u - expectedU) < 1e-5, `Expected u~${expectedU}, got ${split.u}`);
    assert.equal(split.isMidTangentCollinear, true);
    const maxErr = measureMaxSplitError(0, -60, outH, inH, 12, 60, xSplit);
    assert.ok(maxErr < 1e-10, `Asymmetric split maxErr=${maxErr} at frac=${frac}`);

    // Contrast against naive u = frac, which severely misplaces the split value
    const m = 1 - frac;
    const naiveY =
      m * m * m * -60 +
      3 * m * m * frac * (-60 + outH.dv) +
      3 * m * frac * frac * (60 + inH.dv) +
      frac * frac * frac * 60;
    const minNaiveDiff = frac === 0.25 ? 20 : frac === 0.5 ? 5 : 0.2;
    assert.ok(
      Math.abs(naiveY - split.y) > minNaiveDiff,
      `Expected naive Y=${naiveY} to diverge >${minNaiveDiff} deg from ${split.y} at frac=${frac}`
    );
  }
});

test("3. S-curve with artistic overshoot preserves extrema and dv without clamping", () => {
  const outH: BezierHandle2D = { dt: 4.5, dv: -75 };
  const inH: BezierHandle2D = { dt: -4.5, dv: 75 };
  const split = splitCubicBezier1D(0, 0, outH, inH, 12, 60, 6);
  assert.ok(Math.abs(split.y - 30) < 1e-10, `Expected antisymmetric S-curve midpoint 30, got ${split.y}`);
  assert.equal(split.isMidTangentCollinear, true);

  let minVal = Infinity;
  let maxVal = -Infinity;
  let maxErr = 0;
  for (let i = 0; i <= 240; i++) {
    const x = (12 * i) / 240;
    const { yOrig, ySplit } = evalSplitPiecewise(0, 0, outH, inH, 12, 60, 6, x);
    minVal = Math.min(minVal, ySplit);
    maxVal = Math.max(maxVal, ySplit);
    maxErr = Math.max(maxErr, Math.abs(ySplit - yOrig));
  }
  assert.ok(minVal < -15 && maxVal > 75, `Artistic overshoot clipped: min=${minVal}, max=${maxVal}`);
  assert.ok(maxErr < 1e-10, `S-curve split maxErr=${maxErr}`);
});

test("4. Extreme slope with very short temporal handles preserves sub-0.01 dt through kinematics resolution", () => {
  const outH: BezierHandle2D = { dt: 0.05, dv: 160 };
  const inH: BezierHandle2D = { dt: -1, dv: 0 };
  const split = splitCubicBezier1D(0, 0, outH, inH, 30, 90, 1);

  assert.ok(
    split.leftOut.dt > 1e-4 && split.leftOut.dt < 0.01,
    `Expected sub-0.01 leftOut.dt from legal 0.05 handle split, got ${split.leftOut.dt}`
  );
  const pureErr = measureMaxSplitError(0, 0, outH, inH, 30, 90, 1, 400);
  assert.ok(pureErr < 1e-10, `Pure split error too high: ${pureErr}`);

  // Round-trip through Keyframe + resolveKeyframeTangentHandles + sampleTrackAtFrame
  const origTrack: Keyframe[] = [
    {
      frame: 0,
      rotDeg: [0, 0, 0],
      easing: "Linear",
      direction: "Out",
      rotTangents: { mode: "free", out: [outH, null, null] },
    },
    {
      frame: 30,
      rotDeg: [90, 0, 0],
      easing: "Bezier",
      direction: "Out",
      rotTangents: { mode: "free", in: [inH, null, null] },
    },
  ];
  const splitTrack: Keyframe[] = [
    {
      frame: 0,
      rotDeg: [0, 0, 0],
      easing: "Linear",
      direction: "Out",
      rotTangents: { mode: "free", out: [split.leftOut, null, null] },
    },
    {
      frame: 1,
      rotDeg: [split.y, 0, 0],
      easing: "Bezier",
      direction: "Out",
      rotTangents: { mode: "free", in: [split.midIn, null, null], out: [split.midOut, null, null] },
    },
    {
      frame: 30,
      rotDeg: [90, 0, 0],
      easing: "Bezier",
      direction: "Out",
      rotTangents: { mode: "free", in: [split.rightIn, null, null] },
    },
  ];

  const resolvedLeft = resolveKeyframeTangentHandles(splitTrack, 0, "rot", 0, false, 30);
  assert.ok(
    Math.abs(resolvedLeft.outHandle.dt - split.leftOut.dt) < 1e-12,
    `resolveKeyframeTangentHandles clamped short split dt: ${resolvedLeft.outHandle.dt} vs ${split.leftOut.dt}`
  );

  let maxTrackErr = 0;
  for (let i = 0; i <= 300; i++) {
    const f = i / 10;
    const v0 = sampleTrackAtFrame(origTrack, f, 30, false).rotDeg[0];
    const v1 = sampleTrackAtFrame(splitTrack, f, 30, false).rotDeg[0];
    maxTrackErr = Math.max(maxTrackErr, Math.abs(v1 - v0));
  }
  assert.ok(maxTrackErr < 1e-9, `Expected track round-trip maxErr < 1e-9, got ${maxTrackErr}`);
});

test("5. Overlapping temporal handles resolved via resolveSegmentBezierControls split cleanly", () => {
  const keys: Keyframe[] = [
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
  ];
  const resolved = resolveSegmentBezierControls(keys, 0, 1, "rot", 0, false, 10);
  assert.ok(resolved.outHandle.dt + Math.abs(resolved.inHandle.dt) <= 10 + 1e-9);
  assert.equal(resolved.outHandle.dv, 120);
  assert.equal(resolved.inHandle.dv, -90);

  const split = splitCubicBezier1D(0, -30, resolved.outHandle, resolved.inHandle, 10, 50, 4);
  assert.ok(split.leftOut.dt + -split.midIn.dt <= 4 + 1e-9);
  assert.ok(split.midOut.dt + -split.rightIn.dt <= 6 + 1e-9);

  const splitKeys: Keyframe[] = [
    {
      frame: 0,
      rotDeg: [-30, 0, 0],
      easing: "Linear",
      direction: "Out",
      rotTangents: { mode: "free", out: [split.leftOut, null, null] },
    },
    {
      frame: 4,
      rotDeg: [split.y, 0, 0],
      easing: "Bezier",
      direction: "Out",
      rotTangents: { mode: "free", in: [split.midIn, null, null], out: [split.midOut, null, null] },
    },
    {
      frame: 10,
      rotDeg: [50, 0, 0],
      easing: "Bezier",
      direction: "Out",
      rotTangents: { mode: "free", in: [split.rightIn, null, null] },
    },
  ];

  let maxErr = 0;
  for (let i = 0; i <= 200; i++) {
    const f = i / 20;
    const orig = sampleTrackAtFrame(keys, f, 10, false).rotDeg[0];
    const post = sampleTrackAtFrame(splitKeys, f, 10, false).rotDeg[0];
    maxErr = Math.max(maxErr, Math.abs(post - orig));
  }
  assert.ok(maxErr < 1e-10, `Overlapping handle split maxErr=${maxErr}`);
});

test("6. Very short span [0..2] with interior integer frame f1 preserves exact geometry", () => {
  const outH: BezierHandle2D = { dt: 0.05, dv: 80 };
  const inH: BezierHandle2D = { dt: -1.8, dv: -30 };
  const maxErr = measureMaxSplitError(0, 0, outH, inH, 2, 45, 1, 200);
  assert.ok(maxErr < 1e-10, `Short span maxErr=${maxErr}`);
});

test("7. Endpoint, out-of-range, and zero-span targets return finite safe boundary results", () => {
  const outH: BezierHandle2D = { dt: 2, dv: 50 };
  const inH: BezierHandle2D = { dt: -4, dv: -20 };

  for (const xTarget of [0, -3]) {
    const sp = splitCubicBezier1D(0, 10, outH, inH, 10, 70, xTarget);
    assert.equal(sp.u, 0);
    assert.equal(sp.x, 0);
    assert.equal(sp.y, 10);
    assert.equal(sp.isMidTangentCollinear, false);
    assert.equal(sp.midSlope, null);
  }
  for (const xTarget of [10, 15]) {
    const sp = splitCubicBezier1D(0, 10, outH, inH, 10, 70, xTarget);
    assert.equal(sp.u, 1);
    assert.equal(sp.x, 10);
    assert.equal(sp.y, 70);
    assert.equal(sp.isMidTangentCollinear, false);
    assert.equal(sp.midSlope, null);
  }

  const degen = splitCubicBezier1D(5, 25, outH, inH, 5, 80, 5);
  assert.equal(degen.u, 0);
  assert.equal(degen.x, 5);
  assert.equal(degen.y, 25);
  assert.equal(degen.isMidTangentCollinear, false);
  assert.equal(degen.midSlope, null);
});

test("8. Nearly vertical and exact vertical tangents stay finite and geometrically equivalent", () => {
  const nearVert = measureMaxSplitError(0, 0, { dt: 1e-6, dv: 120 }, { dt: -6, dv: 0 }, 10, 90, 2, 200);
  assert.ok(nearVert < 1e-9, `Near-vertical tangent split maxErr=${nearVert}`);

  const exactVertOut = measureMaxSplitError(0, 0, { dt: 0, dv: 120 }, { dt: -5, dv: -20 }, 10, 90, 2, 200);
  assert.ok(exactVertOut < 1e-9, `Vertical start tangent split maxErr=${exactVertOut}`);

  const exactVertIn = measureMaxSplitError(0, 0, { dt: 5, dv: 20 }, { dt: 0, dv: -120 }, 10, 90, 8, 200);
  assert.ok(exactVertIn < 1e-9, `Vertical end tangent split maxErr=${exactVertIn}`);
});

test("9. Degenerate derivatives (triple root and flat smoothstep time) converge safely", () => {
  // Triple root X'(0.5) = 0 when x1 = x3 = 10, x2 = x0 = 0
  const uMid = solveCubicBezierParamAtX(0, 10, 0, 10, 5);
  assert.equal(uMid, 0.5);
  const splitTripleMid = splitCubicBezier1D(0, 0, { dt: 10, dv: 60 }, { dt: -10, dv: -60 }, 10, 100, 5);
  assert.equal(splitTripleMid.isMidTangentCollinear, false);
  assert.equal(splitTripleMid.midSlope, null);

  for (const xt of [5 - 1e-7, 5 + 1e-7, 2.5, 7.5]) {
    const u = solveCubicBezierParamAtX(0, 10, 0, 10, xt);
    const m = 1 - u;
    const xu = m * m * m * 0 + 3 * m * m * u * 10 + 3 * m * u * u * 0 + u * u * u * 10;
    assert.ok(Math.abs(xu - xt) < 1e-11, `Triple-root neighborhood failed at x=${xt}: err=${Math.abs(xu - xt)}`);
  }

  // Zero initial & terminal horizontal derivative: x1 = x0, x2 = x3 (smoothstep time curve)
  const smoothMaxErr = measureMaxSplitError(0, -40, { dt: 0, dv: 50 }, { dt: 0, dv: -50 }, 12, 80, 4, 200);
  assert.ok(smoothMaxErr < 1e-9, `Smoothstep-time split maxErr=${smoothMaxErr}`);

  // Non-finite target / handle safety
  assert.equal(solveCubicBezierParamAtX(0, Number.NaN, 5, 10, 4), solveCubicBezierParamAtX(0, 0, 5, 10, 4));
  assert.equal(solveCubicBezierParamAtX(0, 3, 7, 10, Number.NaN), 0);
});

test("10. Multiple consecutive subdivisions (5 sequential splits) remain exact across 481 samples", () => {
  interface Seg {
    x0: number;
    y0: number;
    out: BezierHandle2D;
    inH: BezierHandle2D;
    x3: number;
    y3: number;
  }
  const origOut: BezierHandle2D = { dt: 4.5, dv: -75 };
  const origIn: BezierHandle2D = { dt: -4.5, dv: 75 };
  const segs: Seg[] = [{ x0: 0, y0: 0, out: origOut, inH: origIn, x3: 12, y3: 60 }];

  for (const xs of [6, 3, 9, 1, 11]) {
    const idx = segs.findIndex((s) => xs > s.x0 && xs < s.x3);
    assert.ok(idx >= 0, `Missing segment for split @ f${xs}`);
    const s = segs[idx];
    const sp = splitCubicBezier1D(s.x0, s.y0, s.out, s.inH, s.x3, s.y3, xs);
    segs.splice(
      idx,
      1,
      { x0: s.x0, y0: s.y0, out: sp.leftOut, inH: sp.midIn, x3: sp.x, y3: sp.y },
      { x0: sp.x, y0: sp.y, out: sp.midOut, inH: sp.rightIn, x3: s.x3, y3: s.y3 }
    );
  }
  assert.equal(segs.length, 6);

  let maxErr = 0;
  for (let i = 0; i <= 480; i++) {
    const x = (12 * i) / 480;
    const orig = evaluateCubicBezierAtX(0, 0, 4.5, -75, 7.5, 135, 12, 60, x);
    const s = segs.find((g) => x >= g.x0 && x <= g.x3) ?? segs[segs.length - 1];
    const sub = evaluateCubicBezierAtX(
      s.x0,
      s.y0,
      s.x0 + s.out.dt,
      s.y0 + s.out.dv,
      s.x3 + s.inH.dt,
      s.y3 + s.inH.dv,
      s.x3,
      s.y3,
      x
    );
    maxErr = Math.max(maxErr, Math.abs(sub - orig));
  }
  assert.ok(maxErr < 1e-10, `Expected 5-stage consecutive split error < 1e-10, got ${maxErr}`);
});

test("11. Refactored evaluateCubicBezierAtX matches independent high-precision reference across regimes", () => {
  const configs = [
    { x0: 0, y0: 0, outDt: 4, outDv: 30, inDt: -4, inDv: -30, x3: 12, y3: 90 },
    { x0: 0, y0: -60, outDt: 1.5, outDv: 140, inDt: -10, inDv: -5, x3: 12, y3: 60 },
    { x0: 2, y0: 15, outDt: 0.05, outDv: 160, inDt: -1, inDv: 0, x3: 32, y3: 105 },
    { x0: 0, y0: 0, outDt: 4.5, outDv: -75, inDt: -4.5, inDv: 75, x3: 12, y3: 60 },
    { x0: 0, y0: 0, outDt: 10, outDv: 50, inDt: -10, inDv: -50, x3: 10, y3: 80 },
  ];
  let worstErr = 0;
  for (const c of configs) {
    for (let i = 0; i <= 100; i++) {
      const x = c.x0 + ((c.x3 - c.x0) * i) / 100;
      const got = evaluateCubicBezierAtX(
        c.x0,
        c.y0,
        c.x0 + c.outDt,
        c.y0 + c.outDv,
        c.x3 + c.inDt,
        c.y3 + c.inDv,
        c.x3,
        c.y3,
        x
      );
      const uRef = referenceBisectionSolveU(c.x0, c.x0 + c.outDt, c.x3 + c.inDt, c.x3, x);
      const m = 1 - uRef;
      const yRef =
        m * m * m * c.y0 +
        3 * m * m * uRef * (c.y0 + c.outDv) +
        3 * m * uRef * uRef * (c.y3 + c.inDv) +
        uRef * uRef * uRef * c.y3;
      const err = Math.abs(got - yRef);
      if (err > worstErr) worstErr = err;
    }
  }
  assert.ok(worstErr < 1e-8, `Refactored evaluateCubicBezierAtX max deviation vs 64-bit bisection: ${worstErr}`);
});
