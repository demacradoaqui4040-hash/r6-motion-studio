import type { Quat, Vec3 } from "./types.js";

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export function vec3(x = 0, y = 0, z = 0): Vec3 {
  return [x, y, z];
}

export function add3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function sub3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function scale3(v: Vec3, s: number): Vec3 {
  return [v[0] * s, v[1] * s, v[2] * s];
}

export function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross3(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

export function len3(v: Vec3): number {
  return Math.hypot(v[0], v[1], v[2]);
}

export function dist3(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

export function norm3(v: Vec3): Vec3 {
  const l = len3(v);
  return l > 1e-8 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, -1];
}

export function lerp3(a: Vec3, b: Vec3, t: number): Vec3 {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

export function round3(v: Vec3, digits = 3): Vec3 {
  const m = 10 ** digits;
  return [Math.round(v[0] * m) / m, Math.round(v[1] * m) / m, Math.round(v[2] * m) / m];
}

export const QUAT_IDENTITY: Quat = [0, 0, 0, 1];

/** Intrinsic Euler XYZ -> Quaternion (matches Roblox CFrame.Angles(x, y, z) and Three.js Euler('XYZ')) */
export function quatFromEulerXYZDeg(deg: Vec3): Quat {
  const hx = deg[0] * DEG2RAD * 0.5;
  const hy = deg[1] * DEG2RAD * 0.5;
  const hz = deg[2] * DEG2RAD * 0.5;
  const cx = Math.cos(hx);
  const sx = Math.sin(hx);
  const cy = Math.cos(hy);
  const sy = Math.sin(hy);
  const cz = Math.cos(hz);
  const sz = Math.sin(hz);

  return [
    sx * cy * cz + cx * sy * sz,
    cx * sy * cz - sx * cy * sz,
    cx * cy * sz + sx * sy * cz,
    cx * cy * cz - sx * sy * sz,
  ];
}

/** Quaternion -> Intrinsic Euler XYZ degrees */
export function eulerXYZDegFromQuat(q: Quat): Vec3 {
  const [x, y, z, w] = q;
  // Rotation matrix elements matching Three.js Matrix4.makeRotationFromQuaternion + Euler XYZ
  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;
  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;

  const m11 = 1 - (yy + zz);
  const m12 = xy - wz;
  const m13 = xz + wy;
  const m22 = 1 - (xx + zz);
  const m23 = yz - wx;
  const m32 = yz + wx;
  const m33 = 1 - (xx + yy);

  const clamped = Math.max(-1, Math.min(1, m13));
  const ey = Math.asin(clamped);
  let ex: number;
  let ez: number;
  if (Math.abs(clamped) < 0.9999999) {
    ex = Math.atan2(-m23, m33);
    ez = Math.atan2(-m12, m11);
  } else {
    ex = Math.atan2(m32, m22);
    ez = 0;
  }
  return [ex * RAD2DEG, ey * RAD2DEG, ez * RAD2DEG];
}

export function quatMul(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

export function quatConjugate(q: Quat): Quat {
  return [-q[0], -q[1], -q[2], q[3]];
}

export function quatNorm(q: Quat): Quat {
  const l = Math.hypot(q[0], q[1], q[2], q[3]);
  return l > 1e-8 ? [q[0] / l, q[1] / l, q[2] / l, q[3] / l] : [0, 0, 0, 1];
}

export function quatSlerp(a: Quat, b: Quat, t: number): Quat {
  let [bx, by, bz, bw] = b;
  let cos = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
  if (cos < 0) {
    cos = -cos;
    bx = -bx;
    by = -by;
    bz = -bz;
    bw = -bw;
  }
  if (cos > 0.9995) {
    return quatNorm([
      a[0] + (bx - a[0]) * t,
      a[1] + (by - a[1]) * t,
      a[2] + (bz - a[2]) * t,
      a[3] + (bw - a[3]) * t,
    ]);
  }
  const theta0 = Math.acos(Math.max(-1, Math.min(1, cos)));
  const theta = theta0 * t;
  const sinTheta = Math.sin(theta);
  const sinTheta0 = Math.sin(theta0);
  const s0 = Math.cos(theta) - (cos * sinTheta) / sinTheta0;
  const s1 = sinTheta / sinTheta0;
  return [
    a[0] * s0 + bx * s1,
    a[1] * s0 + by * s1,
    a[2] * s0 + bz * s1,
    a[3] * s0 + bw * s1,
  ];
}

export function quatRotateVec3(q: Quat, v: Vec3): Vec3 {
  const [qx, qy, qz, qw] = q;
  const [vx, vy, vz] = v;
  const ix = qw * vx + qy * vz - qz * vy;
  const iy = qw * vy + qz * vx - qx * vz;
  const iz = qw * vz + qx * vy - qy * vx;
  const iw = -qx * vx - qy * vy - qz * vz;
  return [
    ix * qw + iw * -qx + iy * -qz - iz * -qy,
    iy * qw + iw * -qy + iz * -qx - ix * -qz,
    iz * qw + iw * -qz + ix * -qy - iy * -qx,
  ];
}

/** Shortest-arc rotation mapping unit vector `from` to unit vector `to` */
export function quatFromUnitVectors(from: Vec3, to: Vec3): Quat {
  const r = dot3(from, to) + 1;
  if (r < 1e-6) {
    const ortho = Math.abs(from[0]) > Math.abs(from[2])
      ? norm3([-from[1], from[0], 0])
      : norm3([0, -from[2], from[1]]);
    return [ortho[0], ortho[1], ortho[2], 0];
  }
  const c = cross3(from, to);
  return quatNorm([c[0], c[1], c[2], r]);
}

/** Rotate vector around unit axis `axis` by radians */
export function quatFromAxisAngle(axis: Vec3, rad: number): Quat {
  const half = rad * 0.5;
  const s = Math.sin(half);
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(half)];
}

/** 12-component Roblox CFrame row-major matrix [px, py, pz, r00, r01, r02, r10, r11, r12, r20, r21, r22] */
export function toRobloxCFrameArray(pos: Vec3, q: Quat): number[] {
  const [x, y, z, w] = q;
  const xx = x * x, yy = y * y, zz = z * z;
  const xy = x * y, xz = x * z, yz = y * z;
  const wx = w * x, wy = w * y, wz = w * z;
  return [
    pos[0], pos[1], pos[2],
    1 - 2 * (yy + zz), 2 * (xy - wz), 2 * (xz + wy),
    2 * (xy + wz), 1 - 2 * (xx + zz), 2 * (yz - wx),
    2 * (xz - wy), 2 * (yz + wx), 1 - 2 * (xx + yy),
  ];
}

export interface OBB {
  center: Vec3;
  axes: [Vec3, Vec3, Vec3];
  half: Vec3;
}

/** Exact 15-axis Separating Axis Theorem OBB intersection returning penetration depth (>0 if overlapping). */
export function obbOverlapDepth(a: OBB, b: OBB): number {
  const tVec = sub3(b.center, a.center);
  let minOverlap = Infinity;

  const testAxis = (axisRaw: Vec3): boolean => {
    const l = len3(axisRaw);
    if (l < 1e-6) return true;
    const axis: Vec3 = [axisRaw[0] / l, axisRaw[1] / l, axisRaw[2] / l];
    const dist = Math.abs(dot3(tVec, axis));
    const ra =
      a.half[0] * Math.abs(dot3(a.axes[0], axis)) +
      a.half[1] * Math.abs(dot3(a.axes[1], axis)) +
      a.half[2] * Math.abs(dot3(a.axes[2], axis));
    const rb =
      b.half[0] * Math.abs(dot3(b.axes[0], axis)) +
      b.half[1] * Math.abs(dot3(b.axes[1], axis)) +
      b.half[2] * Math.abs(dot3(b.axes[2], axis));
    const overlap = ra + rb - dist;
    if (overlap <= 0) return false;
    if (overlap < minOverlap) minOverlap = overlap;
    return true;
  };

  for (let i = 0; i < 3; i++) {
    if (!testAxis(a.axes[i])) return 0;
  }
  for (let j = 0; j < 3; j++) {
    if (!testAxis(b.axes[j])) return 0;
  }
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      if (!testAxis(cross3(a.axes[i], b.axes[j]))) return 0;
    }
  }
  return Number.isFinite(minOverlap) ? minOverlap : 0;
}
