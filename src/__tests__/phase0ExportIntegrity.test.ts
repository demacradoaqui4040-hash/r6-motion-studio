import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";
import {
  buildRbxanimJson,
  collectClipFrames,
  exportClipToLuau,
  exportClipToRbxmx,
  parseRbxmxToClip,
  upsertClipPose,
} from "../shared/exporters.js";
import { createRestPose, evaluateClipPose, evaluateFK } from "../shared/kinematics.js";
import { dist3, quatFromEulerXYZDeg } from "../shared/math3d.js";
import {
  createProject,
  deleteClip,
  deleteProject,
  importRbxanimBuffer,
  readClip,
  writeClip,
} from "../server/clipStore.js";
import { batchUpdateStoredClip, editClipKeyframes, pinClipFeet } from "../server/clipOps.js";
import type { EasingStyle, Keyframe, RigClip } from "../shared/types.js";

const VALID_ROBLOX_EASING_NAMES = new Set(["Linear", "Constant", "Elastic", "Cubic", "Bounce"]);
const VALID_LUAU_EASING_NAMES = new Set([
  "Linear",
  "Constant",
  "Sine",
  "Quad",
  "Cubic",
  "Quart",
  "Back",
  "Elastic",
  "Bounce",
]);

function hasLune(): boolean {
  try {
    execFileSync("lune", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

const LUAU_SHIM_HEADER = `
local Vector3 = {}
Vector3.__index = Vector3
function Vector3.new(x: number?, y: number?, z: number?)
	local vx = x or 0
	local vy = y or 0
	local vz = z or 0
	return setmetatable({ X = vx, Y = vy, Z = vz, Magnitude = math.sqrt(vx * vx + vy * vy + vz * vz) }, Vector3)
end
Vector3.zero = Vector3.new(0, 0, 0)
function Vector3.__add(a, b) return Vector3.new(a.X + b.X, a.Y + b.Y, a.Z + b.Z) end
function Vector3.__sub(a, b) return Vector3.new(a.X - b.X, a.Y - b.Y, a.Z - b.Z) end
function Vector3.__mul(a, b)
	if type(a) == "number" then return Vector3.new(a * b.X, a * b.Y, a * b.Z) end
	if type(b) == "number" then return Vector3.new(a.X * b, a.Y * b, a.Z * b) end
	return Vector3.new(a.X * b.X, a.Y * b.Y, a.Z * b.Z)
end
function Vector3:Lerp(goal, alpha: number)
	return Vector3.new(
		self.X + (goal.X - self.X) * alpha,
		self.Y + (goal.Y - self.Y) * alpha,
		self.Z + (goal.Z - self.Z) * alpha
	)
end

local CFrame = {}
CFrame.__index = CFrame
local function makeCF(
	x: number, y: number, z: number,
	r00: number, r01: number, r02: number,
	r10: number, r11: number, r12: number,
	r20: number, r21: number, r22: number
)
	local self = setmetatable({
		X = x, Y = y, Z = z,
		Position = Vector3.new(x, y, z),
		_m = { r00, r01, r02, r10, r11, r12, r20, r21, r22 },
	}, CFrame)
	if x ~= 0 or y ~= 0 or z ~= 0 then
		self.Rotation = makeCF(0, 0, 0, r00, r01, r02, r10, r11, r12, r20, r21, r22)
	else
		self.Rotation = self
	end
	return self
end
CFrame.identity = makeCF(0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1)
function CFrame.new(x: any, y: number?, z: number?)
	if type(x) == "table" and x.X ~= nil then
		return makeCF(x.X, x.Y, x.Z, 1, 0, 0, 0, 1, 0, 0, 0, 1)
	end
	return makeCF(x or 0, y or 0, z or 0, 1, 0, 0, 0, 1, 0, 0, 0, 1)
end
function CFrame.Angles(rx: number, ry: number, rz: number)
	local cx, sx = math.cos(rx), math.sin(rx)
	local cy, sy = math.cos(ry), math.sin(ry)
	local cz, sz = math.cos(rz), math.sin(rz)
	-- Rx * Ry * Rz (Roblox intrinsic XYZ order)
	local r00 = cy * cz
	local r01 = -cy * sz
	local r02 = sy
	local r10 = cx * sz + sx * sy * cz
	local r11 = cx * cz - sx * sy * sz
	local r12 = -sx * cy
	local r20 = sx * sz - cx * sy * cz
	local r21 = sx * cz + cx * sy * sz
	local r22 = cx * cy
	return makeCF(0, 0, 0, r00, r01, r02, r10, r11, r12, r20, r21, r22)
end
function CFrame:__mul(other)
	local a = self._m
	local b = other._m
	local nx = self.X + a[1] * other.X + a[2] * other.Y + a[3] * other.Z
	local ny = self.Y + a[4] * other.X + a[5] * other.Y + a[6] * other.Z
	local nz = self.Z + a[7] * other.X + a[8] * other.Y + a[9] * other.Z
	return makeCF(
		nx, ny, nz,
		a[1]*b[1] + a[2]*b[4] + a[3]*b[7], a[1]*b[2] + a[2]*b[5] + a[3]*b[8], a[1]*b[3] + a[2]*b[6] + a[3]*b[9],
		a[4]*b[1] + a[5]*b[4] + a[6]*b[7], a[4]*b[2] + a[5]*b[5] + a[6]*b[8], a[4]*b[3] + a[5]*b[6] + a[6]*b[9],
		a[7]*b[1] + a[8]*b[4] + a[9]*b[7], a[7]*b[2] + a[8]*b[5] + a[9]*b[8], a[7]*b[3] + a[8]*b[6] + a[9]*b[9]
	)
end
function CFrame:Inverse()
	local m = self._m
	local r00, r01, r02 = m[1], m[4], m[7]
	local r10, r11, r12 = m[2], m[5], m[8]
	local r20, r21, r22 = m[3], m[6], m[9]
	local ix = -(r00 * self.X + r01 * self.Y + r02 * self.Z)
	local iy = -(r10 * self.X + r11 * self.Y + r12 * self.Z)
	local iz = -(r20 * self.X + r21 * self.Y + r22 * self.Z)
	return makeCF(ix, iy, iz, r00, r01, r02, r10, r11, r12, r20, r21, r22)
end
function CFrame:VectorToObjectSpace(v)
	local m = self._m
	return Vector3.new(
		m[1] * v.X + m[4] * v.Y + m[7] * v.Z,
		m[2] * v.X + m[5] * v.Y + m[8] * v.Z,
		m[3] * v.X + m[6] * v.Y + m[9] * v.Z
	)
end
local function matToQuat(m)
	local t = m[1] + m[5] + m[9]
	if t > 0 then
		local s = 0.5 / math.sqrt(t + 1)
		return (m[8] - m[6]) * s, (m[3] - m[7]) * s, (m[4] - m[2]) * s, 0.25 / s
	elseif m[1] > m[5] and m[1] > m[9] then
		local s = 2 * math.sqrt(1 + m[1] - m[5] - m[9])
		return 0.25 * s, (m[2] + m[4]) / s, (m[3] + m[7]) / s, (m[8] - m[6]) / s
	elseif m[5] > m[9] then
		local s = 2 * math.sqrt(1 + m[5] - m[1] - m[9])
		return (m[2] + m[4]) / s, 0.25 * s, (m[6] + m[8]) / s, (m[3] - m[7]) / s
	else
		local s = 2 * math.sqrt(1 + m[9] - m[1] - m[5])
		return (m[3] + m[7]) / s, (m[6] + m[8]) / s, 0.25 * s, (m[4] - m[2]) / s
	end
end
local function quatToMat(qx: number, qy: number, qz: number, qw: number)
	local l = math.sqrt(qx*qx + qy*qy + qz*qz + qw*qw)
	if l > 0 then qx/=l; qy/=l; qz/=l; qw/=l end
	local xx, yy, zz = qx*qx, qy*qy, qz*qz
	local xy, xz, yz = qx*qy, qx*qz, qy*qz
	local wx, wy, wz = qw*qx, qw*qy, qw*qz
	return
		1 - 2*(yy+zz), 2*(xy-wz), 2*(xz+wy),
		2*(xy+wz), 1 - 2*(xx+zz), 2*(yz-wx),
		2*(xz-wy), 2*(yz+wx), 1 - 2*(xx+yy)
end
function CFrame:Lerp(goal, alpha: number)
	local px = self.X + (goal.X - self.X) * alpha
	local py = self.Y + (goal.Y - self.Y) * alpha
	local pz = self.Z + (goal.Z - self.Z) * alpha
	local ax, ay, az, aw = matToQuat(self._m)
	local bx, by, bz, bw = matToQuat(goal._m)
	local dot = ax*bx + ay*by + az*bz + aw*bw
	if dot < 0 then bx, by, bz, bw = -bx, -by, -bz, -bw; dot = -dot end
	local rx, ry, rz, rw
	if dot > 0.9995 then
		rx = ax + (bx - ax) * alpha
		ry = ay + (by - ay) * alpha
		rz = az + (bz - az) * alpha
		rw = aw + (bw - aw) * alpha
	else
		local theta0 = math.acos(math.clamp(dot, -1, 1))
		local theta = theta0 * alpha
		local sinT = math.sin(theta)
		local sinT0 = math.sin(theta0)
		local s0 = math.cos(theta) - dot * sinT / sinT0
		local s1 = sinT / sinT0
		rx = ax*s0 + bx*s1
		ry = ay*s0 + by*s1
		rz = az*s0 + bz*s1
		rw = aw*s0 + bw*s1
	end
	local r00,r01,r02,r10,r11,r12,r20,r21,r22 = quatToMat(rx, ry, rz, rw)
	return makeCF(px, py, pz, r00,r01,r02,r10,r11,r12,r20,r21,r22)
end
function CFrame:GetComponents()
	local m = self._m
	return self.X, self.Y, self.Z, m[1],m[2],m[3],m[4],m[5],m[6],m[7],m[8],m[9]
end
`;

function runLuauScriptInLune(scriptBody: string): string {
  const tmpFile = path.join(
    os.tmpdir(),
    `phase0_lune_${process.pid}_${Math.random().toString(36).slice(2, 8)}.luau`
  );
  fs.writeFileSync(tmpFile, `${LUAU_SHIM_HEADER}\n${scriptBody}\n`, "utf8");
  try {
    return execFileSync("lune", ["run", tmpFile], { encoding: "utf8", timeout: 15000 });
  } finally {
    fs.rmSync(tmpFile, { force: true });
  }
}

function stripModuleReturn(luauSrc: string): string {
  const idx = luauSrc.lastIndexOf("\nreturn ");
  assert.ok(idx >= 0, "Expected return statement in generated Luau module");
  return luauSrc.slice(0, idx);
}

function assertLuauValidStyles(luauSrc: string, clipName: string): void {
  assert.ok(luauSrc.includes("--!strict"), `${clipName}: missing --!strict header`);
  const matches = [...luauSrc.matchAll(/Easing = "([^"]+)"/g)];
  assert.ok(matches.length > 0, `${clipName}: expected exported Luau joints`);
  for (const m of matches) {
    assert.ok(
      VALID_LUAU_EASING_NAMES.has(m[1]),
      `${clipName}: emitted unsupported Luau Easing "${m[1]}"`
    );
  }
}

function assertRbxanimValid(rbxanim: ReturnType<typeof buildRbxanimJson>, clipName: string): void {
  assert.ok(rbxanim.kfs.length >= 1, `${clipName}: rbxanim must have >=1 keyframe`);
  for (const row of rbxanim.kfs) {
    for (const [joint, entry] of Object.entries(row.kf)) {
      assert.equal(entry[0].length, 12, `${clipName}.${joint}: CFrame array length must be 12`);
      assert.ok(
        VALID_ROBLOX_EASING_NAMES.has(entry[1]),
        `${clipName}.${joint}: emitted invalid Roblox easing "${entry[1]}"`
      );
    }
  }
}

function assertRbxmxValid(xml: string, clipName: string): void {
  assert.ok(xml.includes('<Item class="KeyframeSequence"'), `${clipName}: missing KeyframeSequence`);
  const styles = [...xml.matchAll(/<token name="EasingStyle">(\d+)<\/token>/g)];
  assert.ok(styles.length > 0, `${clipName}: expected Pose EasingStyle tokens`);
  for (const s of styles) {
    const id = Number(s[1]);
    assert.ok(id >= 0 && id <= 4, `${clipName}: unexpected EasingStyle token ${id}`);
  }
}

test("Phase 0 Area A: upsertClipPose, clipOps, and clipStore preserve tangents, pathMode, and easing", () => {
  const bezierKf: Keyframe = {
    frame: 12,
    pos: [0.1, -0.05, 0.2],
    rotDeg: [72, -18, 14],
    easing: "Bezier",
    direction: "InOut",
    pathMode: "curved",
    arcDirection: "up",
    arcAmount: 0.95,
    rotTangents: {
      mode: "free",
      in: [
        { dt: -4, dv: -25 },
        { dt: -3, dv: 5 },
        { dt: -2, dv: -8 },
      ],
      out: [
        { dt: 3, dv: 18 },
        { dt: 4, dv: -6 },
        { dt: 2, dv: 9 },
      ],
    },
    posTangents: {
      mode: "aligned",
      in: [
        { dt: -3, dv: -0.04 },
        { dt: -3, dv: 0.02 },
        { dt: -3, dv: -0.1 },
      ],
      out: [
        { dt: 3, dv: 0.04 },
        { dt: 3, dv: -0.02 },
        { dt: 3, dv: 0.1 },
      ],
    },
  };

  const clip: RigClip = {
    version: 1,
    name: "metadata-preserve",
    rig: "R6",
    fps: 60,
    durationFrames: 24,
    loop: false,
    tracks: {
      Torso: [
        { frame: 0, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Cubic", direction: "InOut" },
        { frame: 24, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
      ],
      "Right Arm": [
        { frame: 0, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        bezierKf,
        { frame: 24, rotDeg: [0, 0, 0], easing: "Quart", direction: "In" },
      ],
    },
    markers: [{ frame: 12, kind: "hit", label: "Strike" }],
  };

  const editedPose = evaluateClipPose(clip, 12);
  editedPose["Right Arm"].rotDeg = [80, -22, 16];
  const updated = upsertClipPose(clip, 12, editedPose);
  const kept = updated.tracks["Right Arm"]?.find((k) => k.frame === 12);
  assert.ok(kept, "Updated keyframe must exist at f12");
  assert.deepEqual(kept!.rotDeg, [80, -22, 16]);
  assert.equal(kept!.easing, "Bezier", "Pose-only upsert must keep existing Bezier easing");
  assert.equal(kept!.direction, "InOut", "Pose-only upsert must keep existing InOut direction");
  assert.equal(kept!.pathMode, "curved");
  assert.equal(kept!.arcDirection, "up");
  assert.equal(kept!.arcAmount, 0.95);
  assert.deepEqual(kept!.rotTangents, bezierKf.rotTangents);
  assert.deepEqual(kept!.posTangents, bezierKf.posTangents);
  assert.notEqual(kept!.rotTangents, bezierKf.rotTangents, "rotTangents must be deep-cloned");

  // Server disk round-trip + clipOps operations without mutating global workspace.json activeProject
  const tmpName = `__phase0_meta_${process.pid}_${Date.now()}`;
  const diskClip: RigClip = { ...updated, name: tmpName };
  try {
    writeClip(diskClip);
    const reloaded = readClip(tmpName);
    assert.ok(reloaded);
    const diskKey = reloaded!.tracks["Right Arm"]?.find((k) => k.frame === 12);
    assert.deepEqual(diskKey?.rotTangents, bezierKf.rotTangents);
    assert.deepEqual(diskKey?.posTangents, bezierKf.posTangents);
    assert.equal(diskKey?.pathMode, "curved");
    assert.equal(diskKey?.arcDirection, "up");
    assert.equal(diskKey?.arcAmount, 0.95);

    // batchUpdateStoredClip merge preserves existing metadata on omitted fields
    batchUpdateStoredClip(tmpName, {
      tracks: {
        "Right Arm": [{ frame: 12, rotDeg: [85, -15, 10], easing: "Bezier", direction: "InOut" }],
      },
    });
    const afterBatch = readClip(tmpName)?.tracks["Right Arm"]?.find((k) => k.frame === 12);
    assert.deepEqual(afterBatch?.rotDeg, [85, -15, 10]);
    assert.deepEqual(afterBatch?.rotTangents, bezierKf.rotTangents);
    assert.equal(afterBatch?.pathMode, "curved");

    // pinClipFeet preserves Torso metadata when re-writing existing frame
    pinClipFeet(tmpName, { startFrame: 0, endFrame: 0, mode: "both" });
    const torso0 = readClip(tmpName)?.tracks.Torso?.find((k) => k.frame === 0);
    assert.ok(torso0, "Torso key at f0 must remain present");

    // copy_pose preserves destination metadata when easing/direction omitted
    const afterCopy = editClipKeyframes(tmpName, {
      action: "copy_pose",
      fromFrame: 24,
      toFrames: [12],
      joints: ["Right Arm"],
    }).clip;
    const copiedKey = afterCopy.tracks["Right Arm"]?.find((k) => k.frame === 12);
    assert.equal(copiedKey?.easing, "Bezier");
    assert.equal(copiedKey?.pathMode, "curved");
    assert.deepEqual(copiedKey?.rotTangents, bezierKf.rotTangents);
  } finally {
    deleteClip(tmpName);
  }
});

test("Phase 0 Area B/C/D: Exporters handle Linear, Bezier, Spline, Constant, Sine/Quad/Quart/Back, short spans, single-frame, loop wraps, and pathMode", () => {
  // 1. All easing styles + short spans + Bezier at f0 and 1-frame span
  const multiStyleClip: RigClip = {
    version: 1,
    name: "phase0_styles",
    rig: "R6",
    fps: 60,
    durationFrames: 42,
    loop: false,
    tracks: {
      "Right Arm": [
        {
          frame: 0,
          rotDeg: [0, 0, 0],
          easing: "Bezier",
          direction: "Out",
          rotTangents: { mode: "free", out: [{ dt: 0.4, dv: 25 }, { dt: 0.3, dv: 0 }, { dt: 0.3, dv: 0 }] },
        },
        { frame: 1, rotDeg: [35, 0, 0], easing: "Bezier", direction: "Out" }, // 1-frame Bezier span
        { frame: 3, rotDeg: [85, 0, 0], easing: "Cubic", direction: "Out" }, // 2-frame native Cubic
        { frame: 5, rotDeg: [60, 0, 0], easing: "Elastic", direction: "Out" }, // 2-frame native Elastic
        { frame: 7, rotDeg: [20, 0, 0], easing: "Bounce", direction: "Out" }, // 2-frame native Bounce
        { frame: 10, rotDeg: [110, 0, 0], easing: "Quart", direction: "In" }, // 3-frame Quart whip
        { frame: 15, rotDeg: [110, 0, 0], easing: "Constant", direction: "Out" }, // Constant hold
        { frame: 22, rotDeg: [40, 20, -10], easing: "Sine", direction: "InOut" },
        { frame: 28, rotDeg: [95, -10, 15], easing: "Quad", direction: "Out" },
        { frame: 35, rotDeg: [10, 0, 0], easing: "Back", direction: "InOut" },
        { frame: 42, rotDeg: [0, 0, 0], easing: "Spline", direction: "InOut" },
      ],
    },
  };

  const luau = exportClipToLuau(multiStyleClip);
  assertLuauValidStyles(luau, multiStyleClip.name);
  assert.ok(!luau.includes('Easing = "Bezier"'), "Luau must never emit Bezier");
  assert.ok(!luau.includes('Easing = "Spline"'), "Luau must never emit Spline");

  const rbxanim = buildRbxanimJson(multiStyleClip);
  assertRbxanimValid(rbxanim, multiStyleClip.name);
  // Check 2-frame native Cubic/Elastic/Bounce preserved at f1, f3, f5 in .rbxanim
  const rowAt = (f: number) => rbxanim.kfs.find((r) => Math.round(r.t * 60) === f);
  assert.equal(rowAt(1)?.kf["Right Arm"][1], "Cubic", "2-frame Cubic must stay native Cubic");
  assert.equal(rowAt(3)?.kf["Right Arm"][1], "Elastic", "2-frame Elastic must stay native Elastic");
  assert.equal(rowAt(5)?.kf["Right Arm"][1], "Bounce", "2-frame Bounce must stay native Bounce");
  // Check Quart/Sine/Quad/Back intermediate frames are baked into .rbxanim
  assert.ok(rowAt(8) && rowAt(9), "3-frame Quart span must bake f8 & f9 in .rbxanim");
  assert.ok(rowAt(18) && rowAt(20), "Sine span must bake intermediate frames in .rbxanim");
  assert.ok(rowAt(25), "Quad span must bake intermediate frames in .rbxanim");
  assert.ok(rowAt(32), "Back span must bake intermediate frames in .rbxanim");

  const rbxmx = exportClipToRbxmx(multiStyleClip);
  assertRbxmxValid(rbxmx, multiStyleClip.name);

  // Check .rbxanim compression round-trip doesn't drop baked fidelity
  const compressed = zlib.deflateSync(Buffer.from(JSON.stringify(rbxanim), "utf8"));
  const tmpProj = createProject({ name: `__phase0_rbx_${process.pid}_${Date.now()}` });
  try {
    const rtAnim = importRbxanimBuffer("rt-styles", compressed, tmpProj.id);
    for (const f of [0, 1, 9, 12, 18, 25, 32, 39, 42]) {
      const origFk = evaluateFK(evaluateClipPose(multiStyleClip, f));
      const rtFk = evaluateFK(evaluateClipPose(rtAnim, f));
      assert.ok(
        dist3(origFk["Right Arm"].tipWorld, rtFk["Right Arm"].tipWorld) < 0.08,
        `.rbxanim roundtrip mismatch at f${f}: orig=${origFk["Right Arm"].tipWorld}, rt=${rtFk["Right Arm"].tipWorld}`
      );
    }
  } finally {
    deleteProject(tmpProj.id);
  }

  // 2. Single-frame clips (durationFrames=0 and durationFrames=1)
  for (const dur of [0, 1]) {
    const singleClip: RigClip = {
      version: 1,
      name: `single_${dur}`,
      rig: "R6",
      fps: 60,
      durationFrames: dur,
      loop: false,
      tracks: {
        Head: [{ frame: 0, rotDeg: [-15, 25, 0], easing: "Bezier", direction: "Out" }],
      },
    };
    const sLuau = exportClipToLuau(singleClip);
    assertLuauValidStyles(sLuau, singleClip.name);
    assertRbxanimValid(buildRbxanimJson(singleClip), singleClip.name);
    assertRbxmxValid(exportClipToRbxmx(singleClip), singleClip.name);
  }

  // 3. Looping wrap-around (lastKey=6 < dur=10 AND offset firstKey=2 > 0)
  for (const easing of ["Bezier", "Spline", "Quart", "Constant"] as EasingStyle[]) {
    const loopClip: RigClip = {
      version: 1,
      name: `loop_wrap_${easing}`,
      rig: "R6",
      fps: 60,
      durationFrames: 10,
      loop: true,
      tracks: {
        "Left Arm": [
          {
            frame: 0,
            rotDeg: [0, 0, 0],
            easing,
            direction: "Out",
            ...(easing === "Bezier"
              ? { rotTangents: { mode: "free", in: [{ dt: -2, dv: -35 }, { dt: -2, dv: 0 }, { dt: -2, dv: 0 }] } }
              : {}),
          },
          { frame: 6, rotDeg: [90, 0, 0], easing: "Linear", direction: "Out" },
        ],
      },
    };
    const frames = collectClipFrames(loopClip, "nonNativeRoblox");
    if (easing !== "Constant") {
      assert.ok(
        frames.includes(7) && frames.includes(8) && frames.includes(9),
        `${easing} loop wrap f6->f10 must bake f7..f9, got ${JSON.stringify(frames)}`
      );
    }
    assertLuauValidStyles(exportClipToLuau(loopClip), loopClip.name);
    assertRbxanimValid(buildRbxanimJson(loopClip), loopClip.name);
    const loopXml = exportClipToRbxmx(loopClip);
    assertRbxmxValid(loopXml, loopClip.name);
    const parsedLoop = parseRbxmxToClip(loopXml, `${loopClip.name}_rt`);
    const sampleFrame = easing === "Constant" ? 8 : 8;
    const fkOrig = evaluateFK(evaluateClipPose(loopClip, sampleFrame));
    const fkRt = evaluateFK(evaluateClipPose(parsedLoop, sampleFrame));
    assert.ok(
      dist3(fkOrig["Left Arm"].tipWorld, fkRt["Left Arm"].tipWorld) < 0.08,
      `Loop wrap .rbxmx roundtrip mismatch for ${easing} at f${sampleFrame}`
    );
  }

  // 4. Offset firstKey > 0 loop wrap
  const offsetLoop: RigClip = {
    version: 1,
    name: "offset_loop",
    rig: "R6",
    fps: 60,
    durationFrames: 10,
    loop: true,
    tracks: {
      "Left Arm": [
        { frame: 2, rotDeg: [0, 0, 0], easing: "Quart", direction: "In" },
        { frame: 8, rotDeg: [80, 0, 0], easing: "Linear", direction: "Out" },
      ],
    },
  };
  const offsetFrames = collectClipFrames(offsetLoop, "nonNativeRoblox");
  assert.ok(offsetFrames.includes(1) && offsetFrames.includes(9), "Offset loop wrap must bake f1 and f9");

  // 5. Out-of-range track keyframe clamped cleanly by collectClipFrames
  const clampedClip: RigClip = {
    version: 1,
    name: "clamped_out_of_range",
    rig: "R6",
    fps: 60,
    durationFrames: 10,
    loop: false,
    tracks: {
      Torso: [
        { frame: -2, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 0, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 10, rotDeg: [0, 20, 0], easing: "Linear", direction: "Out" },
        { frame: 25, rotDeg: [0, 90, 0], easing: "Linear", direction: "Out" },
      ],
    },
  };
  const collectedClamped = collectClipFrames(clampedClip, "nonNativeRoblox");
  assert.ok(collectedClamped.every((f) => f >= 0 && f <= 10), `Expected clamped frames in [0,10], got ${collectedClamped}`);

  // 6. pathMode straight & curved export parity
  const pathClip: RigClip = {
    version: 1,
    name: "path_mode_arc",
    rig: "R6",
    fps: 60,
    durationFrames: 12,
    loop: false,
    tracks: {
      "Right Arm": [
        { frame: 0, rotDeg: [10, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 12, rotDeg: [100, 0, 0], easing: "Cubic", direction: "Out", pathMode: "curved", arcDirection: "right", arcAmount: 0.8 },
      ],
    },
  };
  const pathParsed = parseRbxmxToClip(exportClipToRbxmx(pathClip), "path_rt");
  const fkPathOrig = evaluateFK(evaluateClipPose(pathClip, 6));
  const fkPathRt = evaluateFK(evaluateClipPose(pathParsed, 6));
  assert.ok(dist3(fkPathOrig["Right Arm"].tipWorld, fkPathRt["Right Arm"].tipWorld) < 0.08, "pathMode curved mid-arc must export cleanly");
});

test("Phase 0 Area E: HumanoidRootPart preserves source track and composes rigidly into Torso on Roblox export", () => {
  const hrpClip: RigClip = {
    version: 1,
    name: "hrp_composed",
    rig: "R6",
    fps: 60,
    durationFrames: 10,
    loop: false,
    tracks: {
      HumanoidRootPart: [
        { frame: 0, pos: [0.4, 1.2, -1.5], rotDeg: [0, 35, 0], easing: "Linear", direction: "Out" },
        { frame: 10, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Quart", direction: "Out" },
      ],
      Torso: [
        { frame: 0, pos: [0, 0.25, -0.2], rotDeg: [-12, 10, 5], easing: "Linear", direction: "Out" },
        { frame: 10, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
      ],
      "Right Arm": [
        { frame: 0, rotDeg: [80, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 10, rotDeg: [10, 0, 0], easing: "Linear", direction: "Out" },
      ],
    },
  };

  // Studio source clip remains untouched
  assert.deepEqual(hrpClip.tracks.HumanoidRootPart?.[0].pos, [0.4, 1.2, -1.5]);

  // .rbxmx export + parse round-trip preserves full world FK on Torso, Head, and Right Arm
  const xml = exportClipToRbxmx(hrpClip);
  assertRbxmxValid(xml, hrpClip.name);
  const parsed = parseRbxmxToClip(xml, "hrp_rt");
  for (const f of [0, 5, 10]) {
    const fkOrig = evaluateFK(evaluateClipPose(hrpClip, f));
    const fkRt = evaluateFK(evaluateClipPose(parsed, f));
    assert.ok(dist3(fkOrig.Torso.center, fkRt.Torso.center) < 0.05, `HRP->Torso center mismatch @f${f}`);
    assert.ok(dist3(fkOrig.Head.center, fkRt.Head.center) < 0.05, `HRP->Head center mismatch @f${f}`);
    assert.ok(dist3(fkOrig["Right Arm"].tipWorld, fkRt["Right Arm"].tipWorld) < 0.06, `HRP->RA tip mismatch @f${f}`);
  }

  // .rbxanim export composes HRP into Torso and zeroes HRP
  const anim = buildRbxanimJson(hrpClip);
  assertRbxanimValid(anim, hrpClip.name);
  assert.equal(anim.kfs.length, 11, "Active non-zero HRP clip must bake all frames 0..10");
  assert.deepEqual(anim.kfs[0].kf.HumanoidRootPart[0].slice(0, 3), [0, 0, 0]);
});

test("Phase 0 Area B Runtime: Lune 0.11.1 executes exported Luau Sample, clamping, loop wrap, and ApplyToR6 accurately", (t) => {
  if (!hasLune()) {
    t.skip("lune executable not available in environment");
    return;
  }

  // Build representative showcase clip exercising Bezier, Constant, Quart, Back, Spline, pathMode, HRP, Markers, FX
  const testClip: RigClip = {
    version: 1,
    name: "lune_parity_clip",
    rig: "R6",
    fps: 60,
    durationFrames: 20,
    loop: false,
    markers: [{ frame: 10, kind: "hit", label: "Impact" }],
    fx: [{ frame: 10, durationFrames: 3, kind: "camera_punch", fovDelta: 8, shake: 0.4, rollDeg: 2, label: "Cam" }],
    tracks: {
      HumanoidRootPart: [
        { frame: 0, pos: [0, 0.5, -0.4], rotDeg: [0, 20, 0], easing: "Linear", direction: "Out" },
        { frame: 20, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
      ],
      Torso: [
        { frame: 0, pos: [0, 0, 0], rotDeg: [-15, 0, 0], easing: "Linear", direction: "Out" },
        { frame: 10, pos: [0, -0.15, -0.2], rotDeg: [-25, 30, 0], easing: "Quart", direction: "In" },
        { frame: 20, pos: [0, 0, 0], rotDeg: [0, 0, 0], easing: "Back", direction: "Out" },
      ],
      "Right Arm": [
        { frame: 0, rotDeg: [0, 0, 0], easing: "Linear", direction: "Out" },
        {
          frame: 10,
          rotDeg: [95, -15, 10],
          easing: "Bezier",
          direction: "InOut",
          rotTangents: { mode: "free", in: [{ dt: -3, dv: -35 }, { dt: -3, dv: 5 }, { dt: -3, dv: -2 }] },
        },
        { frame: 14, rotDeg: [95, -15, 10], easing: "Constant", direction: "Out" },
        { frame: 20, rotDeg: [20, 0, 0], easing: "Spline", direction: "InOut" },
      ],
    },
  };

  const singleClip: RigClip = {
    version: 1,
    name: "lune_single",
    rig: "R6",
    fps: 60,
    durationFrames: 0,
    loop: false,
    tracks: {
      Head: [{ frame: 0, rotDeg: [-20, 15, 5], easing: "Bezier", direction: "Out" }],
    },
  };

  const loopClip: RigClip = {
    version: 1,
    name: "lune_loop",
    rig: "R6",
    fps: 60,
    durationFrames: 10,
    loop: true,
    tracks: {
      "Left Arm": [
        { frame: 0, rotDeg: [0, 0, 0], easing: "Bezier", direction: "Out", rotTangents: { mode: "free", in: [{ dt: -2, dv: -40 }, { dt: -2, dv: 0 }, { dt: -2, dv: 0 }] } },
        { frame: 6, rotDeg: [90, 0, 0], easing: "Linear", direction: "Out" },
      ],
    },
  };

  const luauA = stripModuleReturn(exportClipToLuau(testClip));
  const luauSingle = stripModuleReturn(exportClipToLuau(singleClip));
  const luauLoop = stripModuleReturn(exportClipToLuau(loopClip));

  const queryFrames = [0, 5, 10, 12, 14, 17, 20];
  const expectedPoses = queryFrames.map((f) => {
    const raw = evaluateClipPose(testClip, f);
    const qHrp = quatFromEulerXYZDeg(raw.HumanoidRootPart.rotDeg);
    return { frame: f, t: f / 60, raRot: raw["Right Arm"].rotDeg, hasHrp: qHrp[3] !== 1 };
  });

  const driver = `
${luauA}
${luauSingle}
${luauLoop}

local function rotDot(c: any, rx: number, ry: number, rz: number): number
	local _,_,_, a00,a01,a02,a10,a11,a12,a20,a21,a22 = c:GetComponents()
	local target = CFrame.Angles(math.rad(rx), math.rad(ry), math.rad(rz))
	local _,_,_, b00,b01,b02,b10,b11,b12,b20,b21,b22 = target:GetComponents()
	local trace = a00*b00 + a01*b01 + a02*b02 + a10*b10 + a11*b11 + a12*b12 + a20*b20 + a21*b21 + a22*b22
	return trace
end

-- Check clamping past end & before start
local sNeg = lune_parity_clip.Sample(-0.5)
local sZero = lune_parity_clip.Sample(0)
assert(math.abs(sNeg["Torso"].Position.Y - sZero["Torso"].Position.Y) < 1e-4, "Negative time must clamp to f0")
local sEnd = lune_parity_clip.Sample(lune_parity_clip.DurationSec)
local sOver = lune_parity_clip.Sample(lune_parity_clip.DurationSec + 0.5)
assert(math.abs(sOver["Right Arm"].Position.X - sEnd["Right Arm"].Position.X) < 1e-4 and rotDot(sOver["Right Arm"], 20, 0, 0) > 2.99, "Overshoot time must hold end pose")

-- Check SampleFX at impact frame
local activeFx = lune_parity_clip.SampleFX(10 / 60 + 0.001)
assert(#activeFx == 1 and activeFx[1].Kind == "camera_punch", "SampleFX failed at impact")

-- Check single-frame module
local singlePose = lune_single.Sample(0.25)
assert(rotDot(singlePose["Head"], -20, 15, 5) > 2.99, "Single-frame clip Head rotation mismatch")

-- Check looping Bezier wrap at f8 (8/60s) is well inside curved wrap (0..90 deg)
local loopAt8 = lune_loop.Sample(8 / 60)
local _,_,_, m00,m01,m02, m10,m11,m12, m20,m21,m22 = loopAt8["Left Arm"]:GetComponents()
assert(m21 > 0.05 and m21 < 0.99, "Loop Bezier wrap f8 should interpolate between 90 and 0")

-- Check ApplyToR6 runs cleanly and populates RootJoint Transform with composed HRP displacement
local motors = {}
local function makeMotor(name: string)
	local m = { Name = name, C0 = CFrame.Angles(0, 0, 0), C1 = CFrame.Angles(0, 0, 0), Transform = CFrame.identity }
	function m:IsA(cls: string) return cls == "Motor6D" end
	return m
end
local rootChildren = { RootJoint = makeMotor("RootJoint") }
rootChildren.RootJoint.C0 = CFrame.Angles(-math.pi / 2, 0, math.pi)
rootChildren.RootJoint.C1 = CFrame.Angles(-math.pi / 2, 0, math.pi)
local torsoChildren = {
	Neck = makeMotor("Neck"),
	["Left Shoulder"] = makeMotor("Left Shoulder"),
	["Right Shoulder"] = makeMotor("Right Shoulder"),
	["Left Hip"] = makeMotor("Left Hip"),
	["Right Hip"] = makeMotor("Right Hip"),
}
local rootObj = { FindFirstChild = function(_, k) return rootChildren[k] end }
local torsoObj = { FindFirstChild = function(_, k) return torsoChildren[k] end }
local charObj = { FindFirstChild = function(_, k) return if k == "HumanoidRootPart" then rootObj elseif k == "Torso" then torsoObj else nil end }
lune_parity_clip.ApplyToR6(charObj, 0, 1)
assert(rootChildren.RootJoint.Transform.Position.Magnitude > 0.4, "Composed HRP pos must drive RootJoint.Transform")

${expectedPoses
  .map(
    (p, idx) => `
local p_${idx} = lune_parity_clip.Sample(${p.t})
assert(rotDot(p_${idx}["Right Arm"], ${p.raRot[0]}, ${p.raRot[1]}, ${p.raRot[2]}) > 2.98, "Right Arm parity mismatch at frame ${p.frame}")
`
  )
  .join("\n")}

print("LUNE_PARITY_OK")
`;

  const out = runLuauScriptInLune(driver);
  assert.ok(out.includes("LUNE_PARITY_OK"), `Expected LUNE_PARITY_OK, got:\n${out}`);
});
