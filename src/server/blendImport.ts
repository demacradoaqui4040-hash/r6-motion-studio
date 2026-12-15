import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { simplifyTrackToBezier } from "../shared/kinematics.js";
import { R6_HIERARCHY_ORDER } from "../shared/rigSchema.js";
import type { RigClip } from "../shared/types.js";
import { sanitizeClipName } from "./clipStore.js";

const execFileAsync = promisify(execFile);

function findBlenderExecutable(): string {
  const candidates = [
    process.env.BLENDER_PATH,
    "C:\\Program Files\\Blender Foundation\\Blender 5.1\\blender.exe",
    "C:\\Program Files\\Blender Foundation\\Blender 5.0\\blender.exe",
    "C:\\Program Files\\Blender Foundation\\Blender 4.2\\blender.exe",
    "blender",
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidates) {
    if (candidate === "blender" || fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return "blender";
}

const BLENDER_EXTRACT_PY = `
import json, math, sys, bpy
from mathutils import Matrix, Vector

out_json_path = sys.argv[-1]

PARTS_CANDIDATES = [
    ("Torso", ["Torso_MBlocky", "Torso_M2016", "Torso_M2012", "Torso_FBlocky", "Torso"], Vector((0.0, 0.0, 3.0))),
    ("Head", ["Head_MBlocky", "Head_M2016", "Head_M2012", "Head_FBlocky", "Head"], Vector((0.0, 0.0, 4.5))),
    ("Left Arm", ["Left Arm_MBlocky", "Left Arm_M2016", "Left Arm_M2012", "Left Arm_FBlocky", "Left Arm"], Vector((-1.5, 0.0, 3.0))),
    ("Right Arm", ["Right Arm_MBlocky", "Right Arm_M2016", "Right Arm_M2012", "Right Arm_FBlocky", "Right Arm"], Vector((1.5, 0.0, 3.0))),
    ("Left Leg", ["Left Leg_MBlocky", "Left Leg_M2016", "Left Leg_M2012", "Left Leg_FBlocky", "Left Leg"], Vector((-0.5, 0.0, 1.0))),
    ("Right Leg", ["Right Leg_MBlocky", "Right Leg_M2016", "Right Leg_M2012", "Right Leg_FBlocky", "Right Leg"], Vector((0.5, 0.0, 1.0))),
]

P0 = {
    "Torso": Vector((0.0, 0.0, 0.0)),
    "Head": Vector((0.0, 1.0, 0.0)),
    "Left Arm": Vector((-1.0, 0.5, 0.0)),
    "Right Arm": Vector((1.0, 0.5, 0.0)),
    "Left Leg": Vector((-1.0, -1.0, 0.0)),
    "Right Leg": Vector((1.0, -1.0, 0.0)),
}

P1 = {
    "Torso": Vector((0.0, 0.0, 0.0)),
    "Head": Vector((0.0, -0.5, 0.0)),
    "Left Arm": Vector((0.5, 0.5, 0.0)),
    "Right Arm": Vector((-0.5, 0.5, 0.0)),
    "Left Leg": Vector((-0.5, 1.0, 0.0)),
    "Right Leg": Vector((0.5, 1.0, 0.0)),
}

S = Matrix(((1.0, 0.0, 0.0), (0.0, 0.0, 1.0), (0.0, -1.0, 0.0)))

def euler_xyz_deg_from_rotmat(R):
    m11, m12, m13 = R[0][0], R[0][1], R[0][2]
    m22, m23 = R[1][1], R[1][2]
    m32, m33 = R[2][1], R[2][2]
    clamped = max(-1.0, min(1.0, m13))
    ey = math.asin(clamped)
    if abs(clamped) < 0.9999999:
        ex = math.atan2(-m23, m33)
        ez = math.atan2(-m12, m11)
    else:
        ex = math.atan2(m32, m22)
        ez = 0.0
    return [math.degrees(ex), math.degrees(ey), math.degrees(ez)]

def rotmat_from_euler_xyz_deg(deg):
    return Matrix.Rotation(math.radians(deg[0]), 3, "X") @ Matrix.Rotation(math.radians(deg[1]), 3, "Y") @ Matrix.Rotation(math.radians(deg[2]), 3, "Z")

def unwrap_euler(raw, prev):
    if prev is None:
        return list(raw)
    out = []
    for r, p in zip(raw, prev):
        delta = ((r - p + 180.0) % 360.0) - 180.0
        out.append(p + delta)
    return out

def rot_err_deg(R1, R2):
    rel = R1.transposed() @ R2
    tr = max(-1.0, min(3.0, rel[0][0] + rel[1][1] + rel[2][2]))
    return math.degrees(math.acos(max(-1.0, min(1.0, 0.5 * (tr - 1.0)))))

def resolve_part_objects():
    resolved = []
    ia = bpy.data.objects.get("InternalArmature")
    for joint_name, candidates, rest_center in PARTS_CANDIDATES:
        picked = None
        for cname in candidates:
            obj = bpy.data.objects.get(cname)
            if obj and obj.type == "MESH":
                picked = obj
                break
        if picked is None and ia is not None and joint_name in ia.pose.bones:
            picked = ("BONE", ia, joint_name)
        if picked is None:
            raise RuntimeError(f"Could not find R6 part or bone for {joint_name}")
        resolved.append((joint_name, picked, rest_center))
    return resolved

def get_world_matrix(source, dg):
    if isinstance(source, tuple) and source[0] == "BONE":
        _, arm_obj, bone_name = source
        ev_arm = arm_obj.evaluated_get(dg)
        return ev_arm.matrix_world @ ev_arm.pose.bones[bone_name].matrix
    ev = source.evaluated_get(dg)
    return ev.matrix_world.copy()

def detect_frame_range():
    start_f = bpy.context.scene.frame_start
    end_f = bpy.context.scene.frame_end
    source_keys = 0
    for act in bpy.data.actions:
        if act.name == "_Shape_Nothing.001Action":
            continue
        fcurves = []
        if hasattr(act, "fcurves") and len(act.fcurves) > 0:
            fcurves = list(act.fcurves)
        elif hasattr(act, "layers"):
            for layer in act.layers:
                for strip in layer.strips:
                    if hasattr(strip, "channelbags"):
                        for cb in strip.channelbags:
                            fcurves.extend(cb.fcurves)
        if len(fcurves) > 0:
            kf_set = set()
            for fc in fcurves:
                for kp in fc.keyframe_points:
                    kf_set.add(round(kp.co.x))
            if kf_set:
                start_f = min(kf_set)
                end_f = max(kf_set)
                source_keys = len(kf_set)
                break
    return int(start_f), int(max(start_f + 1, end_f)), source_keys

def main():
    scene = bpy.context.scene
    resolved = resolve_part_objects()
    arms = [o for o in bpy.data.objects if o.type == "ARMATURE"]
    for a in arms:
        a.data.pose_position = "REST"
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()

    local_ref = {}
    for joint_name, src, rest_center in resolved:
        mw_rest = get_world_matrix(src, dg)
        local_ref[joint_name] = mw_rest.inverted() @ rest_center

    for a in arms:
        a.data.pose_position = "POSE"
    bpy.context.view_layer.update()

    start_f, end_f, source_keys = detect_frame_range()
    tracks = {"HumanoidRootPart": [{"frame": 0, "rotDeg": [0, 0, 0], "easing": "Linear", "direction": "Out"}]}
    for j, _, _ in resolved:
        tracks[j] = []

    prev_euler = {j: None for j, _, _ in resolved}
    max_pos_err = 0.0
    max_rot_err = 0.0

    for idx, f in enumerate(range(start_f, end_f + 1)):
        scene.frame_set(f)
        bpy.context.view_layer.update()
        dg = bpy.context.evaluated_depsgraph_get()

        c_studio = {}
        R_studio = {}
        for j, src, _ in resolved:
            mw = get_world_matrix(src, dg)
            c_studio[j] = S @ (mw @ local_ref[j])
            R_studio[j] = S @ mw.to_3x3().normalized()

        R_torso = R_studio["Torso"]
        pos_torso = c_studio["Torso"] - Vector((0.0, 3.0, 0.0))
        eul_torso = unwrap_euler(euler_xyz_deg_from_rotmat(R_torso), prev_euler["Torso"])
        prev_euler["Torso"] = eul_torso
        kf_t = {"frame": idx, "rotDeg": [round(v, 2) for v in eul_torso], "easing": "Linear", "direction": "Out"}
        if max(abs(pos_torso.x), abs(pos_torso.y), abs(pos_torso.z)) >= 0.001:
            kf_t["pos"] = [round(pos_torso.x, 4), round(pos_torso.y, 4), round(pos_torso.z, 4)]
        tracks["Torso"].append(kf_t)

        for j in ["Head", "Left Arm", "Right Arm", "Left Leg", "Right Leg"]:
            R_local = R_torso.transposed() @ R_studio[j]
            world_anchor = c_studio[j] + R_studio[j] @ P1[j]
            pos_local = R_torso.transposed() @ (world_anchor - c_studio["Torso"]) - P0[j]
            eul = unwrap_euler(euler_xyz_deg_from_rotmat(R_local), prev_euler[j])
            prev_euler[j] = eul
            kf = {"frame": idx, "rotDeg": [round(v, 2) for v in eul], "easing": "Linear", "direction": "Out"}
            if max(abs(pos_local.x), abs(pos_local.y), abs(pos_local.z)) >= 0.001:
                kf["pos"] = [round(pos_local.x, 4), round(pos_local.y, 4), round(pos_local.z, 4)]
            tracks[j].append(kf)

        # Round-trip check on current frame
        c_fk = {"Torso": Vector((0.0, 3.0, 0.0)) + Vector(kf_t.get("pos", [0.0, 0.0, 0.0]))}
        R_fk = {"Torso": rotmat_from_euler_xyz_deg(kf_t["rotDeg"])}
        for j in ["Head", "Left Arm", "Right Arm", "Left Leg", "Right Leg"]:
            k = tracks[j][-1]
            R_fk[j] = R_fk["Torso"] @ rotmat_from_euler_xyz_deg(k["rotDeg"])
            c_fk[j] = c_fk["Torso"] + R_fk["Torso"] @ (P0[j] + Vector(k.get("pos", [0.0, 0.0, 0.0]))) - R_fk[j] @ P1[j]
        for j, _, _ in resolved:
            max_pos_err = max(max_pos_err, (c_fk[j] - c_studio[j]).length)
            max_rot_err = max(max_rot_err, rot_err_deg(R_fk[j], R_studio[j]))

    payload = {
        "fps": int(round(scene.render.fps or 60)),
        "durationFrames": max(1, end_f - start_f),
        "sourceKeyframes": source_keys or (end_f - start_f + 1),
        "maxPosErr": round(max_pos_err, 6),
        "maxRotErr": round(max_rot_err, 4),
        "tracks": tracks,
    }
    with open(out_json_path, "w", encoding="utf-8") as fh:
        json.dump(payload, fh)

main()
`;

export async function importBlendBufferToClip(
  buffer: Buffer,
  fileName: string,
  simplifyToBezier = false
): Promise<{ clip: RigClip; maxPosErr: number; maxRotErr: number; sourceKeyframes: number }> {
  const blenderExe = findBlenderExecutable();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "r6studio-blend-"));
  const blendPath = path.join(tempDir, "input.blend");
  const scriptPath = path.join(tempDir, "extract.py");
  const outJsonPath = path.join(tempDir, "output.json");

  try {
    fs.writeFileSync(blendPath, buffer);
    fs.writeFileSync(scriptPath, BLENDER_EXTRACT_PY, "utf8");

    await execFileAsync(blenderExe, ["-b", blendPath, "--python", scriptPath, "--", outJsonPath], {
      timeout: 45_000,
      maxBuffer: 8 * 1024 * 1024,
    });

    if (!fs.existsSync(outJsonPath)) {
      throw new Error("Blender finished without generating output JSON");
    }
    const parsed = JSON.parse(fs.readFileSync(outJsonPath, "utf8")) as {
      fps: number;
      durationFrames: number;
      sourceKeyframes: number;
      maxPosErr: number;
      maxRotErr: number;
      tracks: RigClip["tracks"];
    };

    const tracks = { ...parsed.tracks };
    if (simplifyToBezier) {
      for (const j of R6_HIERARCHY_ORDER) {
        const list = tracks[j];
        if (list && list.length > 2) {
          tracks[j] = simplifyTrackToBezier(list, 2.2, 0.025);
        }
      }
    }

    const baseName = sanitizeClipName(fileName.replace(/\.blend$/i, ""));
    const clip: RigClip = {
      version: 1,
      name: baseName,
      rig: "R6",
      fps: parsed.fps || 60,
      durationFrames: Math.max(1, parsed.durationFrames || 30),
      loop: false,
      tracks,
      markers: [],
    };
    return {
      clip,
      maxPosErr: parsed.maxPosErr,
      maxRotErr: parsed.maxRotErr,
      sourceKeyframes: parsed.sourceKeyframes,
    };
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}
