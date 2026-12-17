import type { BezierHandle2D, EasingDirection, EasingStyle } from "./types.js";

function easeIn(style: EasingStyle, t: number): number {
  switch (style) {
    case "Linear":
      return t;
    case "Constant":
      return t >= 1 ? 1 : 0;
    case "Spline":
      return t * t * (3 - 2 * t);
    case "Sine":
      return 1 - Math.cos((t * Math.PI) / 2);
    case "Quad":
      return t * t;
    case "Cubic":
      return t * t * t;
    case "Quart":
      return t * t * t * t;
    case "Back": {
      const c1 = 1.70158;
      const c3 = c1 + 1;
      return c3 * t * t * t - c1 * t * t;
    }
    case "Elastic": {
      if (t <= 0) return 0;
      if (t >= 1) return 1;
      const c4 = (2 * Math.PI) / 3;
      return -Math.pow(2, 10 * t - 10) * Math.sin((t * 10 - 10.75) * c4);
    }
    case "Bounce":
      return 1 - bounceOut(1 - t);
    case "Bezier":
      return t * t * (3 - 2 * t);
  }
}

function bounceOut(t: number): number {
  const n1 = 7.5625;
  const d1 = 2.75;
  if (t < 1 / d1) {
    return n1 * t * t;
  } else if (t < 2 / d1) {
    const x = t - 1.5 / d1;
    return n1 * x * x + 0.75;
  } else if (t < 2.5 / d1) {
    const x = t - 2.25 / d1;
    return n1 * x * x + 0.9375;
  } else {
    const x = t - 2.625 / d1;
    return n1 * x * x + 0.984375;
  }
}

/** Exact Roblox-compatible normalized easing evaluator in [0..1] (may overshoot on Back/Elastic). */
export function evaluateEasing(style: EasingStyle, dir: EasingDirection, alpha: number): number {
  const t = Math.max(0, Math.min(1, alpha));
  if (style === "Linear") return t;
  if (style === "Constant") return t >= 1 ? 1 : 0;
  if (style === "Spline" || style === "Bezier") return t * t * (3 - 2 * t);
  if (dir === "In") return easeIn(style, t);
  if (dir === "Out") return 1 - easeIn(style, 1 - t);
  // InOut
  if (t < 0.5) {
    return 0.5 * easeIn(style, t * 2);
  }
  return 1 - 0.5 * easeIn(style, 2 - t * 2);
}

export interface SplitCubicBezier1DResult {
  /** Exact Bezier parameter u in [0, 1] satisfying X(u) = xSplit */
  u: number;
  /** Split point time coordinate */
  x: number;
  /** Split point value Y(u) */
  y: number;
  /** Outgoing handle for left segment [P0..M], relative to P0 = (x0, y0) */
  leftOut: BezierHandle2D;
  /** Incoming handle for left segment [P0..M], relative to M = (x, y) */
  midIn: BezierHandle2D;
  /** Outgoing handle for right segment [M..P3], relative to M = (x, y) */
  midOut: BezierHandle2D;
  /** Incoming handle for right segment [M..P3], relative to P3 = (x3, y3) */
  rightIn: BezierHandle2D;
  /** True iff u is strictly interior and both split handles at M have finite non-degenerate slope */
  isMidTangentCollinear: boolean;
  /** Common finite slope dy/dx at M when collinear, else null */
  midSlope: number | null;
}

/**
 * Solves X(u) = xTarget for u in [0, 1] on a time-clamped monotonic cubic Bezier X(u),
 * using safeguarded Newton-Raphson with bracketed bisection fallback.
 */
export function solveCubicBezierParamAtX(
  x0: number,
  x1Raw: number,
  x2Raw: number,
  x3: number,
  xTarget: number
): number {
  const span = x3 - x0;
  if (
    !Number.isFinite(x0) ||
    !Number.isFinite(x3) ||
    !Number.isFinite(span) ||
    span <= 1e-9 ||
    !Number.isFinite(xTarget) ||
    xTarget <= x0
  ) {
    return 0;
  }
  if (xTarget >= x3) return 1;

  const x1 = Math.max(x0, Math.min(x3, Number.isFinite(x1Raw) ? x1Raw : x0));
  const x2 = Math.max(x0, Math.min(x3, Number.isFinite(x2Raw) ? x2Raw : x3));

  const sampleX = (u: number): number => {
    const mu = 1 - u;
    return mu * mu * mu * x0 + 3 * mu * mu * u * x1 + 3 * mu * u * u * x2 + u * u * u * x3;
  };
  const sampleDX = (u: number): number => {
    const mu = 1 - u;
    return 3 * mu * mu * (x1 - x0) + 6 * mu * u * (x2 - x1) + 3 * u * u * (x3 - x2);
  };

  const xTol = 1e-14 * Math.max(1, span);
  const uTol = 1e-14;
  let lo = 0;
  let hi = 1;
  let u = (xTarget - x0) / span;

  for (let i = 0; i < 12; i++) {
    const err = sampleX(u) - xTarget;
    if (err === 0) return u;
    const dx = sampleDX(u);
    if (Math.abs(err) <= xTol && (Math.abs(dx) > 1e-6 || hi - lo <= uTol)) {
      return u;
    }
    if (err < 0) lo = Math.max(lo, u);
    else hi = Math.min(hi, u);
    if (hi - lo <= uTol) return 0.5 * (lo + hi);

    if (Math.abs(dx) > 1e-12) {
      const next = u - err / dx;
      u = next > lo && next < hi ? next : 0.5 * (lo + hi);
    } else {
      u = 0.5 * (lo + hi);
    }
  }

  for (let i = 0; i < 52; i++) {
    const err = sampleX(u) - xTarget;
    if (err === 0) return u;
    if (hi - lo <= uTol || (Math.abs(err) <= xTol && Math.abs(sampleDX(u)) > 1e-6)) {
      break;
    }
    if (err < 0) lo = u;
    else hi = u;
    u = 0.5 * (lo + hi);
  }

  return Math.max(0, Math.min(1, u));
}

/**
 * Evaluates a 2D cubic Bézier curve P(u) = (X(u), Y(u)) at horizontal coordinate `xTarget`.
 * Clamps control handles horizontally within [x0, x3] to guarantee single-valued monotonic time.
 */
export function evaluateCubicBezierAtX(
  x0: number,
  y0: number,
  x1Raw: number,
  y1: number,
  x2Raw: number,
  y2: number,
  x3: number,
  y3: number,
  xTarget: number
): number {
  const span = x3 - x0;
  if (!Number.isFinite(span) || span <= 1e-6) return y0;
  if (!Number.isFinite(xTarget) || xTarget <= x0) return y0;
  if (xTarget >= x3) return y3;

  const u = solveCubicBezierParamAtX(x0, x1Raw, x2Raw, x3, xTarget);
  const mu = 1 - u;
  return mu * mu * mu * y0 + 3 * mu * mu * u * y1 + 3 * mu * u * u * y2 + u * u * u * y3;
}

/**
 * Splits a 2D parametric cubic Bézier curve P(u) = (X(u), Y(u)) at time coordinate `xSplit`
 * using exact De Casteljau subdivision at u* solving X(u*) = xSplit.
 */
export function splitCubicBezier1D(
  x0: number,
  y0: number,
  outHandle: BezierHandle2D,
  inHandle: BezierHandle2D,
  x3: number,
  y3: number,
  xSplit: number
): SplitCubicBezier1DResult {
  const span = x3 - x0;
  if (!Number.isFinite(x0) || !Number.isFinite(x3) || !Number.isFinite(span) || span <= 1e-9) {
    return {
      u: 0,
      x: x0,
      y: y0,
      leftOut: { dt: 0, dv: 0 },
      midIn: { dt: 0, dv: 0 },
      midOut: { dt: 0, dv: 0 },
      rightIn: { dt: 0, dv: 0 },
      isMidTangentCollinear: false,
      midSlope: null,
    };
  }

  const rawOutDt = Number.isFinite(outHandle.dt) ? outHandle.dt : 0;
  const rawOutDv = Number.isFinite(outHandle.dv) ? outHandle.dv : 0;
  const rawInDt = Number.isFinite(inHandle.dt) ? inHandle.dt : 0;
  const rawInDv = Number.isFinite(inHandle.dv) ? inHandle.dv : 0;

  const x1 = Math.max(x0, Math.min(x3, x0 + rawOutDt));
  const y1 = y0 + rawOutDv;
  const x2 = Math.max(x0, Math.min(x3, x3 + rawInDt));
  const y2 = y3 + rawInDv;

  const u = solveCubicBezierParamAtX(x0, x1, x2, x3, xSplit);
  const m = 1 - u;

  // Level 1 De Casteljau
  const q01x = m * x0 + u * x1;
  const q01y = m * y0 + u * y1;
  const q12x = m * x1 + u * x2;
  const q12y = m * y1 + u * y2;
  const q23x = m * x2 + u * x3;
  const q23y = m * y2 + u * y3;

  // Level 2 De Casteljau
  const r0x = m * q01x + u * q12x;
  const r0y = m * q01y + u * q12y;
  const r1x = m * q12x + u * q23x;
  const r1y = m * q12y + u * q23y;

  // Level 3 De Casteljau (split point M on curve)
  const mx = m * r0x + u * r1x;
  const my = m * r0y + u * r1y;

  const cleanZero = (v: number): number => (v === 0 ? 0 : v);
  const leftOut: BezierHandle2D = { dt: cleanZero(q01x - x0), dv: cleanZero(q01y - y0) };
  const midIn: BezierHandle2D = { dt: cleanZero(r0x - mx), dv: cleanZero(r0y - my) };
  const midOut: BezierHandle2D = { dt: cleanZero(r1x - mx), dv: cleanZero(r1y - my) };
  const rightIn: BezierHandle2D = { dt: cleanZero(q23x - x3), dv: cleanZero(q23y - y3) };

  const minTangentDt = 1e-7 * Math.max(1, span);
  const inMag = -midIn.dt;
  const outMag = midOut.dt;
  let isMidTangentCollinear = false;
  let midSlope: number | null = null;
  if (u > 0 && u < 1 && inMag > minTangentDt && outMag > minTangentDt) {
    const sIn = midIn.dv / midIn.dt;
    const sOut = midOut.dv / midOut.dt;
    const avg = 0.5 * (sIn + sOut);
    if (Number.isFinite(avg)) {
      isMidTangentCollinear = true;
      midSlope = avg;
    }
  }

  return {
    u,
    x: mx,
    y: my,
    leftOut,
    midIn,
    midOut,
    rightIn,
    isMidTangentCollinear,
    midSlope,
  };
}

/**
 * Blender AUTO_CLAMPED / Fritsch-Carlson monotonic tangent slope (units per frame).
 * Returns 0 at local extrema and flat holds so curves never overshoot into static plateaus.
 */
export function computeAutoClampedSlope(
  prevF: number,
  prevV: number,
  curF: number,
  curV: number,
  nextF: number,
  nextV: number
): number {
  const h0 = curF - prevF;
  const h1 = nextF - curF;
  if (h0 <= 1e-5 && h1 <= 1e-5) return 0;
  if (h0 <= 1e-5) return 0;
  if (h1 <= 1e-5) return 0;

  const d0 = (curV - prevV) / h0;
  const d1 = (nextV - curV) / h1;
  if (d0 * d1 <= 0) return 0;

  // Weighted harmonic mean + clamping within 3x min segment slope guarantees monotonicity
  const w0 = 2 * h1 + h0;
  const w1 = h1 + 2 * h0;
  const harmonic = (w0 + w1) / (w0 / d0 + w1 / d1);
  const maxMag = 3 * Math.min(Math.abs(d0), Math.abs(d1));
  return Math.max(-maxMag, Math.min(maxMag, harmonic));
}

export function sampleEasingCurve(style: EasingStyle, dir: EasingDirection, steps = 28): number[] {
  const out: number[] = [];
  for (let i = 0; i <= steps; i++) {
    out.push(evaluateEasing(style, dir, i / steps));
  }
  return out;
}

export const EASING_STYLES: EasingStyle[] = [
  "Linear",
  "Constant",
  "Sine",
  "Quad",
  "Cubic",
  "Quart",
  "Back",
  "Elastic",
  "Bounce",
  "Spline",
  "Bezier",
];

export const EASING_DIRECTIONS: EasingDirection[] = ["Out", "In", "InOut"];

export const EASING_BADGE_COLORS: Record<EasingStyle, string> = {
  Linear: "#8E939E",
  Constant: "#6E727D",
  Sine: "#32D74B",
  Quad: "#0A84FF",
  Cubic: "#64D2FF",
  Quart: "#BF5AF2",
  Back: "#FF9F0A",
  Elastic: "#E5484D",
  Bounce: "#FFD60A",
  Spline: "#5AC8FA",
  Bezier: "#30D158",
};
