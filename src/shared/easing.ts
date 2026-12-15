import type { EasingDirection, EasingStyle } from "./types.js";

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
  if (span <= 1e-6) return y0;
  if (xTarget <= x0) return y0;
  if (xTarget >= x3) return y3;

  const x1 = Math.max(x0, Math.min(x3, x1Raw));
  const x2 = Math.max(x0, Math.min(x3, x2Raw));

  const sampleX = (u: number): number => {
    const mu = 1 - u;
    return mu * mu * mu * x0 + 3 * mu * mu * u * x1 + 3 * mu * u * u * x2 + u * u * u * x3;
  };
  const sampleDX = (u: number): number => {
    const mu = 1 - u;
    return 3 * mu * mu * (x1 - x0) + 6 * mu * u * (x2 - x1) + 3 * u * u * (x3 - x2);
  };
  const sampleY = (u: number): number => {
    const mu = 1 - u;
    return mu * mu * mu * y0 + 3 * mu * mu * u * y1 + 3 * mu * u * u * y2 + u * u * u * y3;
  };

  let lo = 0;
  let hi = 1;
  let u = (xTarget - x0) / span;

  for (let i = 0; i < 8; i++) {
    const err = sampleX(u) - xTarget;
    if (Math.abs(err) < 1e-6) return sampleY(u);
    if (err < 0) lo = Math.max(lo, u);
    else hi = Math.min(hi, u);
    const dx = sampleDX(u);
    if (Math.abs(dx) > 1e-6) {
      const next = u - err / dx;
      u = next > lo && next < hi ? next : 0.5 * (lo + hi);
    } else {
      u = 0.5 * (lo + hi);
    }
  }

  for (let i = 0; i < 16; i++) {
    const err = sampleX(u) - xTarget;
    if (Math.abs(err) < 1e-6) break;
    if (err < 0) lo = u;
    else hi = u;
    u = 0.5 * (lo + hi);
  }
  return sampleY(u);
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
