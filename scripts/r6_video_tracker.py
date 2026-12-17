#!/usr/bin/env python3
"""
Local R6 Video Rotoscope Tracker & Multi-Cue 3D Per-Bone Pose Solver.
Runs 100% locally on CPU using OpenCV + NumPy + SciPy (+ FFmpeg when available).
Uses 11-joint R6-aligned bone detection, learned Lab part colors, internal Canny
part-boundary edges, DIS dense optical flow, Z-buffered 6-part rendering,
bidirectional hand-blob matching, height-calibrated camera distance, and exact
15-axis SAT 3D OBB self-collision avoidance.
Outputs strictly UTF-8 JSON to stdout; diagnostics go to stderr.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import shutil
import subprocess
import sys
import warnings
from typing import Any, Dict, List, Optional, Tuple

import cv2
import numpy as np
from scipy.optimize import minimize
from scipy.signal import savgol_filter

warnings.filterwarnings("ignore")
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8")


# Exact Roblox R6 joint schema matching tools/anim-studio/src/shared/rigSchema.ts
JOINTS: Dict[str, Dict[str, Any]] = {
    "Torso": {
        "parent": None,
        "size": np.array([2.0, 2.0, 1.0], dtype=np.float32),
        "p0": np.array([0.0, 0.0, 0.0], dtype=np.float32),
        "p1": np.array([0.0, 0.0, 0.0], dtype=np.float32),
        "tip": np.array([0.0, 1.0, 0.0], dtype=np.float32),
        "base": np.array([0.0, -1.0, 0.0], dtype=np.float32),
    },
    "Head": {
        "parent": "Torso",
        "size": np.array([1.2, 1.2, 1.2], dtype=np.float32),
        "p0": np.array([0.0, 1.0, 0.0], dtype=np.float32),
        "p1": np.array([0.0, -0.5, 0.0], dtype=np.float32),
        "tip": np.array([0.0, 0.6, 0.0], dtype=np.float32),
        "base": np.array([0.0, -0.5, 0.0], dtype=np.float32),
    },
    "Left Arm": {
        "parent": "Torso",
        "size": np.array([1.0, 2.0, 1.0], dtype=np.float32),
        "p0": np.array([-1.0, 0.5, 0.0], dtype=np.float32),
        "p1": np.array([0.5, 0.5, 0.0], dtype=np.float32),
        "tip": np.array([0.0, -0.95, 0.0], dtype=np.float32),
        "base": np.array([0.0, 0.5, 0.0], dtype=np.float32),
    },
    "Right Arm": {
        "parent": "Torso",
        "size": np.array([1.0, 2.0, 1.0], dtype=np.float32),
        "p0": np.array([1.0, 0.5, 0.0], dtype=np.float32),
        "p1": np.array([-0.5, 0.5, 0.0], dtype=np.float32),
        "tip": np.array([0.0, -0.95, 0.0], dtype=np.float32),
        "base": np.array([0.0, 0.5, 0.0], dtype=np.float32),
    },
    "Left Leg": {
        "parent": "Torso",
        "size": np.array([1.0, 2.0, 1.0], dtype=np.float32),
        "p0": np.array([-1.0, -1.0, 0.0], dtype=np.float32),
        "p1": np.array([-0.5, 1.0, 0.0], dtype=np.float32),
        "tip": np.array([0.0, -1.0, 0.0], dtype=np.float32),
        "base": np.array([0.0, 1.0, 0.0], dtype=np.float32),
    },
    "Right Leg": {
        "parent": "Torso",
        "size": np.array([1.0, 2.0, 1.0], dtype=np.float32),
        "p0": np.array([1.0, -1.0, 0.0], dtype=np.float32),
        "p1": np.array([0.5, 1.0, 0.0], dtype=np.float32),
        "tip": np.array([0.0, -1.0, 0.0], dtype=np.float32),
        "base": np.array([0.0, 1.0, 0.0], dtype=np.float32),
    },
}

PART_ID: Dict[str, int] = {
    "Torso": 1,
    "Head": 2,
    "Left Arm": 3,
    "Right Arm": 4,
    "Left Leg": 5,
    "Right Leg": 6,
}

BOX_UNIT = np.array(
    [[sx, sy, sz] for sx in (-0.5, 0.5) for sy in (-0.5, 0.5) for sz in (-0.5, 0.5)],
    dtype=np.float32,
)
LIMB_PARTS = ["Head", "Left Arm", "Right Arm", "Left Leg", "Right Leg"]
LANDMARK_KEYS = [
    "head",
    "neck",
    "torso",
    "leftShoulder",
    "rightShoulder",
    "leftHand",
    "rightHand",
    "leftHip",
    "rightHip",
    "leftFoot",
    "rightFoot",
]
COLLISION_PAIRS: List[Tuple[str, str]] = [
    ("Left Arm", "Torso"),
    ("Right Arm", "Torso"),
    ("Left Arm", "Head"),
    ("Right Arm", "Head"),
    ("Left Arm", "Right Arm"),
    ("Left Arm", "Left Leg"),
    ("Right Arm", "Right Leg"),
    ("Left Leg", "Right Leg"),
]
REST_ROOT_Y = 3.0
NUM_DOFS = 19


def clamp(v: float, lo: float, hi: float) -> float:
    return lo if v < lo else hi if v > hi else v


def rot_xyz_deg(deg: Tuple[float, float, float] | List[float] | np.ndarray) -> np.ndarray:
    rx, ry, rz = math.radians(deg[0]), math.radians(deg[1]), math.radians(deg[2])
    cx, sx = math.cos(rx), math.sin(rx)
    cy, sy = math.cos(ry), math.sin(ry)
    cz, sz = math.cos(rz), math.sin(rz)
    return np.array(
        [
            [cy * cz, -cy * sz, sy],
            [sx * sy * cz + cx * sz, -sx * sy * sz + cx * cz, -sx * cy],
            [-cx * sy * cz + sx * sz, cx * sy * sz + sx * cz, cx * cy],
        ],
        dtype=np.float32,
    )


def compute_clavicle_offset(arm: str, rot_deg: Tuple[float, float, float]) -> List[float]:
    side_sign = -1.0 if arm == "Left Arm" else 1.0
    pitch = float(rot_deg[0])
    roll = float(rot_deg[2])
    sin_p = math.sin(math.radians(clamp(pitch, -90.0, 115.0)))
    dz = -sin_p * 0.2 * 0.55
    high_raise = clamp((pitch - 35.0) / 115.0, 0.0, 1.0)
    out_lift = clamp((side_sign * roll - 18.0) / 80.0, 0.0, 1.0)
    back_lift = clamp((-pitch - 25.0) / 65.0, 0.0, 1.0)
    dy = clamp((high_raise * high_raise * 0.2 + out_lift * 0.14 + back_lift * 0.05) * 0.55, 0.0, 0.12)
    dx = side_sign * min(0.06, abs(sin_p) * 0.045)
    return [round(clamp(dx, -0.06, 0.06), 3), round(dy, 3), round(clamp(dz, -0.12, 0.12), 3)]


def compute_fake_knee_offset(rot_x_deg: float) -> List[float]:
    fwd = clamp(rot_x_deg / 85.0, 0.0, 1.0)
    back = clamp(-rot_x_deg / 85.0, 0.0, 1.0)
    pos_y = round(0.28 * (fwd ** 1.2) - 0.06 * back, 3)
    pos_z = round(-0.22 * fwd + 0.05 * back, 3)
    return [0.0, clamp(pos_y, -0.12, 0.35), clamp(pos_z, -0.32, 0.15)]


def eval_fk_from_dof(
    dof: np.ndarray,
    with_offsets: bool = False,
) -> Dict[str, Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]]:
    """
    dof[0..18]:
      0: torso posY
      1,2,3: torso rotX, rotY, rotZ
      4,5: head rotX, rotY
      6,7,8: leftArm rotX, rotY, rotZ
      9,10,11: rightArm rotX, rotY, rotZ
      12,13: leftLeg rotX, rotZ
      14,15: rightLeg rotX, rotZ
      16: camYawOffset
      17,18: crop uShift, vShift
    Returns { name: (center, R, anchorWorld, tipWorld, baseWorld) }.
    """
    t_pos = np.array([0.0, REST_ROOT_Y + float(dof[0]), 0.0], dtype=np.float32)
    t_R = rot_xyz_deg((dof[1], dof[2], dof[3]))
    torso_tip = t_pos + t_R @ JOINTS["Torso"]["tip"]
    torso_base = t_pos + t_R @ JOINTS["Torso"]["base"]
    out: Dict[str, Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]] = {
        "Torso": (t_pos, t_R, t_pos, torso_tip, torso_base)
    }

    configs = {
        "Head": ([float(dof[4]), float(dof[5]), 0.0], [0.0, 0.0, 0.0]),
        "Left Arm": (
            [float(dof[6]), float(dof[7]), float(dof[8])],
            compute_clavicle_offset("Left Arm", (float(dof[6]), float(dof[7]), float(dof[8])))
            if with_offsets
            else [0.0, 0.0, 0.0],
        ),
        "Right Arm": (
            [float(dof[9]), float(dof[10]), float(dof[11])],
            compute_clavicle_offset("Right Arm", (float(dof[9]), float(dof[10]), float(dof[11])))
            if with_offsets
            else [0.0, 0.0, 0.0],
        ),
        "Left Leg": (
            [float(dof[12]), 0.0, float(dof[13])],
            compute_fake_knee_offset(float(dof[12])) if with_offsets else [0.0, 0.0, 0.0],
        ),
        "Right Leg": (
            [float(dof[14]), 0.0, float(dof[15])],
            compute_fake_knee_offset(float(dof[14])) if with_offsets else [0.0, 0.0, 0.0],
        ),
    }

    for name in LIMB_PARTS:
        rdeg, pos_off = configs[name]
        d = JOINTS[name]
        R = t_R @ rot_xyz_deg(rdeg)
        p0_off = d["p0"] + np.array(pos_off, dtype=np.float32)
        anchor = t_pos + t_R @ p0_off
        center = anchor - R @ d["p1"]
        tip_w = center + R @ d["tip"]
        base_w = center + R @ d["base"]
        out[name] = (center, R, anchor, tip_w, base_w)

    return out


def obb_overlap_depth(
    cA: np.ndarray,
    RA: np.ndarray,
    hA: np.ndarray,
    cB: np.ndarray,
    RB: np.ndarray,
    hB: np.ndarray,
) -> float:
    """Exact 15-axis Separating Axis Theorem (SAT) OBB overlap depth matching kinematics.ts."""
    T = cB - cA
    axesA = (RA[:, 0], RA[:, 1], RA[:, 2])
    axesB = (RB[:, 0], RB[:, 1], RB[:, 2])
    min_ov = 1e9

    for ax in axesA + axesB:
        projA = (
            abs(float(np.dot(axesA[0], ax))) * float(hA[0])
            + abs(float(np.dot(axesA[1], ax))) * float(hA[1])
            + abs(float(np.dot(axesA[2], ax))) * float(hA[2])
        )
        projB = (
            abs(float(np.dot(axesB[0], ax))) * float(hB[0])
            + abs(float(np.dot(axesB[1], ax))) * float(hB[1])
            + abs(float(np.dot(axesB[2], ax))) * float(hB[2])
        )
        ov = projA + projB - abs(float(np.dot(T, ax)))
        if ov <= 0.0:
            return 0.0
        if ov < min_ov:
            min_ov = ov

    for a in axesA:
        for b in axesB:
            ax = np.cross(a, b)
            n = float(np.linalg.norm(ax))
            if n < 1e-4:
                continue
            ax = ax / n
            projA = (
                abs(float(np.dot(axesA[0], ax))) * float(hA[0])
                + abs(float(np.dot(axesA[1], ax))) * float(hA[1])
                + abs(float(np.dot(axesA[2], ax))) * float(hA[2])
            )
            projB = (
                abs(float(np.dot(axesB[0], ax))) * float(hB[0])
                + abs(float(np.dot(axesB[1], ax))) * float(hB[1])
                + abs(float(np.dot(axesB[2], ax))) * float(hB[2])
            )
            ov = projA + projB - abs(float(np.dot(T, ax)))
            if ov <= 0.0:
                return 0.0
            if ov < min_ov:
                min_ov = ov

    return float(min_ov)


def self_collision_hits(
    fk: Dict[str, Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]],
    margin: float = 0.04,
) -> List[Tuple[str, str, float]]:
    hits: List[Tuple[str, str, float]] = []
    for aName, bName in COLLISION_PAIRS:
        cA, RA = fk[aName][0], fk[aName][1]
        cB, RB = fk[bName][0], fk[bName][1]
        m_pair = 0.0 if bName == "Head" else margin
        hA = np.maximum(0.05, JOINTS[aName]["size"] * 0.5 - m_pair)
        hB = np.maximum(0.05, JOINTS[bName]["size"] * 0.5 - m_pair)
        if bName == "Torso" and "Arm" in aName:
            cA = cA - RA[:, 1] * 0.30
            hA[1] = 0.65
        d = obb_overlap_depth(cA, RA, hA, cB, RB, hB)
        if d > 0.015:
            hits.append((aName, bName, d))
    return hits


def self_collision_penalty(
    fk: Dict[str, Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]],
    margin: float = 0.025,
) -> float:
    pen = 0.0
    for aName, bName in COLLISION_PAIRS:
        cA, RA = fk[aName][0], fk[aName][1]
        cB, RB = fk[bName][0], fk[bName][1]
        m_pair = -0.04 if bName == "Head" else margin
        hA = np.maximum(0.05, JOINTS[aName]["size"] * 0.5 - m_pair)
        hB = np.maximum(0.05, JOINTS[bName]["size"] * 0.5 - m_pair)
        if bName == "Torso" and "Arm" in aName:
            cA = cA - RA[:, 1] * 0.30
            hA[1] = 0.65
        d = obb_overlap_depth(cA, RA, hA, cB, RB, hB)
        if d > 0.005:
            pen += d * d * 45.0 + d * 3.5
    return pen


def parse_camera_spec(cam_cfg: Dict[str, Any]) -> Tuple[float, float, float, float, float]:
    fov_deg = float(cam_cfg.get("fovDeg") or cam_cfg.get("fov") or 42.0)
    if "position" in cam_cfg and "target" in cam_cfg:
        pos = np.array(cam_cfg["position"], dtype=np.float32)
        tgt = np.array(cam_cfg["target"], dtype=np.float32)
        rel = pos - tgt
        dist = float(np.linalg.norm(rel)) or 8.2
        horiz = math.hypot(float(rel[0]), float(rel[2]))
        pitch_deg = math.degrees(math.atan2(float(rel[1]), max(1e-5, horiz)))
        yaw_deg = math.degrees(math.atan2(float(rel[0]), -float(rel[2])))
        target_y = float(tgt[1])
        return yaw_deg, pitch_deg, dist, target_y, fov_deg
    yaw_deg = float(cam_cfg.get("yawDeg", 145.0))
    pitch_deg = float(cam_cfg.get("pitchDeg", 22.0))
    dist = float(cam_cfg.get("dist", 8.2))
    target_y = float(cam_cfg.get("targetY", 2.55))
    return yaw_deg, pitch_deg, dist, target_y, fov_deg


def build_camera_basis(
    yaw_deg: float,
    pitch_deg: float,
    dist: float,
    target_y: float,
    fov_deg: float,
    res: int,
    u_shift: float = 0.0,
    v_shift: float = 0.0,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, float, int, float, float]:
    y = math.radians(yaw_deg)
    p = math.radians(clamp(pitch_deg, -10.0, 75.0))
    tgt = np.array([0.0, target_y, 0.0], dtype=np.float32)
    pos = tgt + np.array(
        [dist * math.cos(p) * math.sin(y), dist * math.sin(p), -dist * math.cos(p) * math.cos(y)],
        dtype=np.float32,
    )
    fwd = tgt - pos
    fwd /= np.linalg.norm(fwd) + 1e-8
    right = np.cross(fwd, np.array([0.0, 1.0, 0.0], dtype=np.float32))
    if np.linalg.norm(right) < 1e-5:
        right = np.array([1.0, 0.0, 0.0], dtype=np.float32)
    else:
        right /= np.linalg.norm(right)
    up = np.cross(right, fwd)
    f = (res * 0.5) / math.tan(math.radians(fov_deg) * 0.5)
    return pos, right, up, fwd, f, res, u_shift, v_shift


def project_point(
    pt3: np.ndarray,
    cam: Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, float, int, float, float],
) -> Optional[Tuple[float, float]]:
    pos, right, up, fwd, f, res, us, vs = cam
    rel = pt3 - pos
    z = float(np.dot(rel, fwd))
    if z < 0.2:
        return None
    u = float(np.dot(rel, right)) * (f / z) + res * 0.5 + us
    v = -float(np.dot(rel, up)) * (f / z) + res * 0.5 + vs
    return u, v


def render_part_id_map(
    fk: Dict[str, Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]],
    cam: Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, float, int, float, float],
) -> np.ndarray:
    """Painter's Z-buffered 6-part ID rasterizer (0=bg, 1..6=R6 part IDs)."""
    pos, right, up, fwd, f, res, us, vs = cam
    pmap = np.zeros((res, res), dtype=np.uint8)
    order = sorted(
        ((float(np.dot(tup[0] - pos, fwd)), name, tup[0], tup[1]) for name, tup in fk.items()),
        key=lambda t: -t[0],
    )
    for _, name, center, R in order:
        pts3 = center + (BOX_UNIT * JOINTS[name]["size"]) @ R.T
        rel = pts3 - pos
        z = rel @ fwd
        if np.any(z < 0.2):
            continue
        u = (rel @ right) * (f / z) + res * 0.5 + us
        v = -(rel @ up) * (f / z) + res * 0.5 + vs
        hull = cv2.convexHull(np.stack([u, v], axis=1).astype(np.int32))
        cv2.fillConvexPoly(pmap, hull, PART_ID[name])
    return pmap


def fk_to_landmarks_3d(
    fk: Dict[str, Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]]
) -> Dict[str, np.ndarray]:
    return {
        "head": fk["Head"][3],
        "neck": fk["Torso"][3],
        "torso": fk["Torso"][0],
        "leftShoulder": fk["Left Arm"][2],
        "rightShoulder": fk["Right Arm"][2],
        "leftHand": fk["Left Arm"][3],
        "rightHand": fk["Right Arm"][3],
        "leftHip": fk["Left Leg"][2],
        "rightHip": fk["Right Leg"][2],
        "leftFoot": fk["Left Leg"][3],
        "rightFoot": fk["Right Leg"][3],
    }


def extract_frames_with_ffmpeg(
    video_path: str,
    start_sec: float,
    duration_sec: float,
    fps: int,
    max_frames: int,
    out_dir: str,
) -> List[str]:
    os.makedirs(out_dir, exist_ok=True)
    for f in os.listdir(out_dir):
        if (f.startswith("frame_") and f.endswith(".jpg")) or (f.startswith("mask_") and f.endswith(".png")):
            os.remove(os.path.join(out_dir, f))

    ffmpeg_bin = shutil.which("ffmpeg")
    if ffmpeg_bin:
        pattern = os.path.join(out_dir, "frame_%04d.jpg")
        cmd = [
            ffmpeg_bin,
            "-y",
            "-ss",
            f"{start_sec:.3f}",
            "-t",
            f"{duration_sec:.3f}",
            "-i",
            video_path,
            "-vf",
            f"fps={fps}",
            "-frames:v",
            str(max_frames),
            "-q:v",
            "3",
            "-start_number",
            "0",
            pattern,
        ]
        proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        files = sorted(f for f in os.listdir(out_dir) if f.startswith("frame_") and f.endswith(".jpg"))
        if proc.returncode == 0 and len(files) > 0:
            return files

    cap = cv2.VideoCapture(video_path)
    if not cap.isOpened():
        raise RuntimeError(f"Could not open video: {video_path}")
    src_fps = cap.get(cv2.CAP_PROP_FPS) or 60.0
    total_target = min(max_frames, max(1, int(round(duration_sec * fps))))
    files = []
    for idx in range(total_target):
        t_sec = start_sec + idx / max(1, fps)
        src_idx = int(round(t_sec * src_fps))
        cap.set(cv2.CAP_PROP_POS_FRAMES, src_idx)
        ok, frame = cap.read()
        if not ok:
            break
        fname = f"frame_{idx:04d}.jpg"
        cv2.imwrite(os.path.join(out_dir, fname), frame, [int(cv2.IMWRITE_JPEG_QUALITY), 92])
        files.append(fname)
    cap.release()
    if not files:
        raise RuntimeError(f"No frames extracted from {video_path} at {start_sec}s")
    return files


def segment_character_in_roi(
    img_bgr: np.ndarray,
    roi_norm: Tuple[float, float, float, float],
    prev_center_norm: Optional[Tuple[float, float]] = None,
) -> Tuple[np.ndarray, Tuple[int, int, int, int]]:
    """
    Returns (full_mask_u8, bbox_px_xyxy).
    Uses Lab border median/MAD background distance + center-weighted largest component,
    with Otsu fallback for textured backgrounds.
    """
    H, W = img_bgr.shape[:2]
    rx = clamp(roi_norm[0], 0.0, 0.9)
    ry = clamp(roi_norm[1], 0.0, 0.9)
    rw = clamp(roi_norm[2], 0.1, 1.0 - rx)
    rh = clamp(roi_norm[3], 0.1, 1.0 - ry)
    x0 = int(round(rx * W))
    y0 = int(round(ry * H))
    cw = max(32, int(round(rw * W)))
    ch = max(32, int(round(rh * H)))
    x1 = min(W, x0 + cw)
    y1 = min(H, y0 + ch)
    crop = img_bgr[y0:y1, x0:x1]
    ch_act, cw_act = crop.shape[:2]

    lab = cv2.cvtColor(crop, cv2.COLOR_BGR2LAB).astype(np.float32)
    border = np.concatenate([lab[0, :], lab[-1, :], lab[:, 0], lab[:, -1]], axis=0)
    bg_med = np.median(border, axis=0)
    bg_mad = np.maximum(np.median(np.abs(border - bg_med), axis=0), 6.5)
    dist = np.sqrt(np.sum(((lab - bg_med) / (bg_mad * 2.4)) ** 2, axis=2))

    fg = (dist > 2.25).astype(np.uint8) * 255
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    fg = cv2.morphologyEx(fg, cv2.MORPH_CLOSE, k, iterations=2)
    fg = cv2.morphologyEx(fg, cv2.MORPH_OPEN, k, iterations=1)

    target_cx = (prev_center_norm[0] * W - x0) if prev_center_norm else cw_act * 0.5
    target_cy = (prev_center_norm[1] * H - y0) if prev_center_norm else ch_act * 0.5

    def pick_best_component(bin_img: np.ndarray) -> Optional[np.ndarray]:
        num, labels, stats, centroids = cv2.connectedComponentsWithStats(bin_img)
        best_lbl = -1
        best_score = -1e9
        min_area = max(250, int(cw_act * ch_act * 0.008))
        max_area = int(cw_act * ch_act * 0.72)
        for lbl in range(1, num):
            area = int(stats[lbl, cv2.CC_STAT_AREA])
            if area < min_area or area > max_area:
                continue
            cx, cy = float(centroids[lbl][0]), float(centroids[lbl][1])
            d = math.hypot(cx - target_cx, cy - target_cy)
            score = area - d * 32.0
            if score > best_score:
                best_score = score
                best_lbl = lbl
        if best_lbl <= 0:
            return None
        return (labels == best_lbl).astype(np.uint8) * 255

    crop_mask = pick_best_component(fg)
    if crop_mask is None:
        dev = np.sqrt(np.sum((lab - bg_med) ** 2, axis=2)).astype(np.uint8)
        _, otsu = cv2.threshold(dev, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
        otsu = cv2.morphologyEx(otsu, cv2.MORPH_CLOSE, k, iterations=2)
        crop_mask = pick_best_component(otsu)

    if crop_mask is None:
        crop_mask = np.zeros((ch_act, cw_act), dtype=np.uint8)
        cv2.ellipse(crop_mask, (cw_act // 2, ch_act // 2), (cw_act // 5, ch_act // 3), 0, 0, 360, 255, -1)

    full_mask = np.zeros((H, W), dtype=np.uint8)
    full_mask[y0:y1, x0:x1] = crop_mask
    ys, xs = np.where(full_mask > 0)
    if len(xs) == 0:
        bx0, by0, bx1, by1 = int(0.4 * W), int(0.35 * H), int(0.6 * W), int(0.7 * H)
    else:
        bx0, bx1, by0, by1 = int(xs.min()), int(xs.max()), int(ys.min()), int(ys.max())
    return full_mask, (bx0, by0, bx1, by1)


def learn_clip_appearance(
    img_paths: List[str],
    masks: List[np.ndarray],
    bboxes_px: List[Tuple[int, int, int, int]],
    clip_med_bh: float,
) -> Dict[str, Any]:
    """Learns Head, Torso, and distinct Hand/Glove Lab color prototypes across all extracted frames."""
    head_labs: List[np.ndarray] = []
    torso_labs: List[np.ndarray] = []
    hand_labs: List[np.ndarray] = []

    for fpath, m, (bx0, by0, bx1, by1) in zip(img_paths, masks, bboxes_px):
        img = cv2.imread(fpath)
        if img is None:
            continue
        H, W = img.shape[:2]
        bh = max(1, by1 - by0)
        lab_img = cv2.cvtColor(img, cv2.COLOR_BGR2LAB).astype(np.float32)
        ys, xs = np.where(m > 0)
        if len(xs) < 20:
            continue

        hm = ys <= by0 + 0.18 * bh
        if np.sum(hm) > 20:
            head_labs.append(np.median(lab_img[ys[hm], xs[hm]], axis=0))

        dt = cv2.distanceTransform((m > 0).astype(np.uint8), cv2.DIST_L2, 5)
        dt_b = dt.copy()
        dt_b[: by0 + int(0.24 * bh), :] = 0
        dt_b[by0 + int(0.68 * bh) :, :] = 0
        _, mv, _, (cx, cy) = cv2.minMaxLoc(dt_b)
        r = max(6, int(mv * 0.45))
        y_a, y_b = max(0, cy - r), min(H, cy + r)
        x_a, x_b = max(0, cx - r), min(W, cx + r)
        pm = m[y_a:y_b, x_a:x_b] > 0
        if np.sum(pm) > 20:
            torso_labs.append(np.median(lab_img[y_a:y_b, x_a:x_b][pm], axis=0))

        mid = (ys >= by0 + 0.16 * bh) & (ys <= by0 + 0.62 * bh)
        if np.sum(mid) > 30:
            mxs, mys = xs[mid], ys[mid]
            for ei in (int(np.argmin(mxs)), int(np.argmax(mxs))):
                ex, ey = int(mxs[ei]), int(mys[ei])
                if abs(ex - cx) > 0.34 * clip_med_bh:
                    ha0, ha1 = max(0, ey - 8), min(H, ey + 8)
                    xa0, xa1 = max(0, ex - 8), min(W, ex + 8)
                    hm2 = m[ha0:ha1, xa0:xa1] > 0
                    if np.sum(hm2) > 10:
                        hand_labs.append(np.median(lab_img[ha0:ha1, xa0:xa1][hm2], axis=0))

    head_col = np.median(head_labs, axis=0) if head_labs else np.array([150.0, 128.0, 128.0], dtype=np.float32)
    torso_col = np.median(torso_labs, axis=0) if torso_labs else np.array([110.0, 128.0, 128.0], dtype=np.float32)
    hand_col = np.median(hand_labs, axis=0) if len(hand_labs) >= 3 else None
    use_hand = bool(hand_col is not None and float(np.linalg.norm(hand_col - torso_col)) > 22.0)

    return {
        "hasHeadColor": len(head_labs) > 0,
        "hasHandColor": use_hand,
        "headLab": [round(float(x), 2) for x in head_col],
        "torsoLab": [round(float(x), 2) for x in torso_col],
        "handLab": [round(float(x), 2) for x in hand_col] if hand_col is not None else None,
        "useHandColor": use_hand,
        "clipMedBh": round(clip_med_bh, 2),
        "clipSpanPx": round(max(64.0, clip_med_bh * 1.68), 2),
    }


def flow_predict_point(
    flow_full: Optional[np.ndarray],
    prev_crop_box: Optional[Tuple[int, int, int, int]],
    pt_norm: Optional[Tuple[float, float]],
    W: int,
    H: int,
) -> Optional[Tuple[float, float]]:
    if flow_full is None or prev_crop_box is None or pt_norm is None:
        return None
    x0, y0, x1, y1 = prev_crop_box
    cw = max(1, x1 - x0)
    ch = max(1, y1 - y0)
    fh, fw = flow_full.shape[:2]
    px = pt_norm[0] * W
    py = pt_norm[1] * H
    fx = int(clamp(round(((px - x0) / cw) * fw), 0, fw - 1))
    fy = int(clamp(round(((py - y0) / ch) * fh), 0, fh - 1))
    du = float(flow_full[fy, fx, 0]) * (cw / fw)
    dv = float(flow_full[fy, fx, 1]) * (ch / fh)
    return (clamp((px + du) / W, 0.0, 1.0), clamp((py + dv) / H, 0.0, 1.0))


def assign_two_points_temporally(
    cands: List[Tuple[float, float]],
    prev_a: Optional[Tuple[float, float]],
    prev_b: Optional[Tuple[float, float]],
    fallback_left_first: bool = True,
) -> Tuple[Tuple[float, float], Tuple[float, float], float]:
    """Returns (pt_a, pt_b, confidence)."""
    if len(cands) == 0:
        a = prev_a if prev_a else (0.45, 0.5)
        b = prev_b if prev_b else (0.55, 0.5)
        return a, b, 0.35
    if len(cands) == 1:
        p = cands[0]
        if prev_a and prev_b:
            da = math.hypot(p[0] - prev_a[0], p[1] - prev_a[1])
            db = math.hypot(p[0] - prev_b[0], p[1] - prev_b[1])
            if da <= db:
                return p, prev_b, 0.55
            return prev_a, p, 0.55
        return p, p, 0.45

    best_pair = (cands[0], cands[1])
    best_dist = -1.0
    for i in range(len(cands)):
        for j in range(i + 1, len(cands)):
            d = math.hypot(cands[i][0] - cands[j][0], cands[i][1] - cands[j][1])
            if d > best_dist:
                best_dist = d
                best_pair = (cands[i], cands[j])
    p0, p1 = best_pair
    if prev_a and prev_b:
        cost_keep = math.hypot(p0[0] - prev_a[0], p0[1] - prev_a[1]) + math.hypot(p1[0] - prev_b[0], p1[1] - prev_b[1])
        cost_swap = math.hypot(p1[0] - prev_a[0], p1[1] - prev_a[1]) + math.hypot(p0[0] - prev_b[0], p0[1] - prev_b[1])
        return (p0, p1, 0.88) if cost_keep <= cost_swap else (p1, p0, 0.88)
    if fallback_left_first:
        return (p0, p1, 0.85) if p0[0] <= p1[0] else (p1, p0, 0.85)
    return p0, p1, 0.85


def extract_11_bones_and_contour(
    img_bgr: np.ndarray,
    full_mask: np.ndarray,
    bbox_px: Tuple[int, int, int, int],
    appearance: Dict[str, Any],
    flow_crop: Optional[np.ndarray],
    prev_crop_box: Optional[Tuple[int, int, int, int]],
    prev_landmarks: Optional[Dict[str, Tuple[float, float]]],
) -> Tuple[List[float], List[List[float]], Dict[str, List[float]], Dict[str, float], List[List[float]]]:
    H, W = full_mask.shape[:2]
    bx0, by0, bx1, by1 = bbox_px
    bh = max(1, by1 - by0)
    bw = max(1, bx1 - bx0)
    med_bh = max(24.0, float(appearance.get("clipMedBh") or bh))
    bbox_norm = [round(bx0 / W, 4), round(by0 / H, 4), round(bx1 / W, 4), round(by1 / H, 4)]

    ys, xs = np.where(full_mask > 0)
    if len(xs) == 0:
        fallback = {
            "head": [0.5, 0.36],
            "neck": [0.5, 0.42],
            "torso": [0.5, 0.50],
            "leftShoulder": [0.46, 0.44],
            "rightShoulder": [0.54, 0.44],
            "leftHand": [0.43, 0.54],
            "rightHand": [0.57, 0.54],
            "leftHip": [0.47, 0.56],
            "rightHip": [0.53, 0.56],
            "leftFoot": [0.46, 0.68],
            "rightFoot": [0.54, 0.68],
        }
        return bbox_norm, [], fallback, {k: 0.25 for k in LANDMARK_KEYS}, []

    contours, _ = cv2.findContours(full_mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    contour_norm: List[List[float]] = []
    if contours:
        largest = max(contours, key=cv2.contourArea)
        eps = 0.015 * cv2.arcLength(largest, True)
        approx = cv2.approxPolyDP(largest, eps, True)
        contour_norm = [[round(float(p[0][0]) / W, 4), round(float(p[0][1]) / H, 4)] for p in approx[:36]]

    lab_full = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2LAB).astype(np.float32)
    head_col = np.array(appearance["headLab"], dtype=np.float32)
    torso_col = np.array(appearance["torsoLab"], dtype=np.float32)
    use_hand_col = bool(appearance.get("useHandColor") and appearance.get("handLab") is not None)
    hand_col = np.array(appearance["handLab"], dtype=np.float32) if use_hand_col else None

    # 1. Head color-locked cluster + Neck pivot
    dh = np.linalg.norm(lab_full - head_col, axis=2)
    head_region = (full_mask > 0) & (dh < 26.0)
    head_region[by0 + int(0.38 * bh) :, :] = False
    hys, hxs = np.where(head_region)
    if len(hxs) > 15:
        head_pt = (float(np.mean(hxs)) / W, float(np.mean(hys)) / H)
        head_bot_y = float(np.percentile(hys, 90)) / H
        head_conf = 0.94
    else:
        hm = ys <= by0 + 0.22 * bh
        if np.any(hm):
            head_pt = (float(np.mean(xs[hm])) / W, float(np.mean(ys[hm])) / H)
            head_bot_y = float(np.percentile(ys[hm], 90)) / H
        else:
            head_pt = (float(np.mean(xs)) / W, by0 / H)
            head_bot_y = (by0 + 0.16 * bh) / H
        head_conf = 0.72

    # 2. Torso core via distance transform peak inside mid vertical band
    dt = cv2.distanceTransform((full_mask > 0).astype(np.uint8), cv2.DIST_L2, 5)
    dt_band = dt.copy()
    dt_band[: by0 + int(0.24 * bh), :] = 0
    dt_band[by0 + int(0.70 * bh) :, :] = 0
    _, max_val, _, max_loc = cv2.minMaxLoc(dt_band)
    if max_val > 1.0:
        torso_pt = (max_loc[0] / W, max_loc[1] / H)
        torso_conf = 0.92
    else:
        torso_pt = (float(np.mean(xs)) / W, (by0 + 0.46 * bh) / H)
        torso_conf = 0.65

    neck_pt = (
        clamp(head_pt[0] * 0.65 + torso_pt[0] * 0.35, 0.0, 1.0),
        clamp(max(head_pt[1] + 0.03 * (med_bh / H), min(head_bot_y + 0.02 * (med_bh / H), torso_pt[1] - 0.06 * (med_bh / H))), 0.0, 1.0),
    )

    # Spine axis in normalized aspect-corrected pixels to place Shoulders & Hips cleanly
    sp_dx = (neck_pt[0] - torso_pt[0]) * W
    sp_dy = (neck_pt[1] - torso_pt[1]) * H
    sp_len = math.hypot(sp_dx, sp_dy)
    if sp_len < 4.0:
        sp_ux, sp_uy = 0.0, -1.0
    else:
        sp_ux, sp_uy = sp_dx / sp_len, sp_dy / sp_len
    # Perpendicular right vector in screen space
    perp_x, perp_y = -sp_uy, sp_ux

    # Estimate torso horizontal apparent width near torso row
    ty_px = int(clamp(round(torso_pt[1] * H), 0, H - 1))
    row_xs = np.where(full_mask[ty_px, :] > 0)[0]
    app_w = float(row_xs.max() - row_xs.min()) if len(row_xs) > 4 else med_bh * 0.28
    sho_half = clamp(app_w * 0.30, med_bh * 0.08, med_bh * 0.20)
    hip_half = clamp(sho_half * 0.78, med_bh * 0.06, med_bh * 0.16)

    chest_cx = torso_pt[0] * W + sp_ux * (0.14 * med_bh)
    chest_cy = torso_pt[1] * H + sp_uy * (0.14 * med_bh)
    pelvis_cx = torso_pt[0] * W - sp_ux * (0.16 * med_bh)
    pelvis_cy = torso_pt[1] * H - sp_uy * (0.16 * med_bh)

    l_sho = (clamp((chest_cx - perp_x * sho_half) / W, 0.0, 1.0), clamp((chest_cy - perp_y * sho_half) / H, 0.0, 1.0))
    r_sho = (clamp((chest_cx + perp_x * sho_half) / W, 0.0, 1.0), clamp((chest_cy + perp_y * sho_half) / H, 0.0, 1.0))
    l_hip = (clamp((pelvis_cx - perp_x * hip_half) / W, 0.0, 1.0), clamp((pelvis_cy - perp_y * hip_half) / H, 0.0, 1.0))
    r_hip = (clamp((pelvis_cx + perp_x * hip_half) / W, 0.0, 1.0), clamp((pelvis_cy + perp_y * hip_half) / H, 0.0, 1.0))

    # 3. Hand color blobs inside arm vertical band (eliminating head cluster & HUD dots above head!)
    hand_blobs_norm: List[List[float]] = []
    hand_cands: List[Tuple[float, float]] = []
    min_arm_y = max(by0 + int(0.22 * bh), int(head_pt[1] * H + 0.07 * med_bh))
    max_arm_y = by0 + int(0.64 * bh)

    if use_hand_col and hand_col is not None:
        d_ha = np.linalg.norm(lab_full - hand_col, axis=2)
        d_to = np.linalg.norm(lab_full - torso_col, axis=2)
        hm = ((full_mask > 0) & (~head_region) & (d_ha < 26.0) & (d_to > 25.0)).astype(np.uint8) * 255
        hm[:min_arm_y, :] = 0
        hm[max_arm_y:, :] = 0
        hm = cv2.morphologyEx(hm, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
        num, _, st, ct = cv2.connectedComponentsWithStats(hm)
        blobs: List[Tuple[int, float, float]] = []
        min_blob_area = max(35, int((med_bh / 200.0) ** 2 * 45))
        max_blob_area = max(900, int((med_bh / 200.0) ** 2 * 2200))
        for l in range(1, num):
            a = int(st[l, cv2.CC_STAT_AREA])
            if min_blob_area <= a <= max_blob_area:
                blobs.append((a, float(ct[l][0]) / W, float(ct[l][1]) / H))
        blobs.sort(key=lambda t: -t[0])
        for a, u, v in blobs[:2]:
            hand_blobs_norm.append([round(u, 4), round(v, 4), round(a / max(1.0, med_bh * med_bh), 5)])
            hand_cands.append((u, v))

    # Supplement hand candidates with lateral contour protrusions when <= 1 color blob is found
    if len(hand_cands) < 2:
        mid_band = (ys >= min_arm_y) & (ys <= max_arm_y)
        if np.any(mid_band):
            mxs = xs[mid_band]
            mys = ys[mid_band]
            i_l = int(np.argmin(mxs))
            i_r = int(np.argmax(mxs))
            for idx_e in (i_l, i_r):
                cand = (float(mxs[idx_e]) / W, float(mys[idx_e]) / H)
                if abs(cand[0] - torso_pt[0]) * W > med_bh * 0.20:
                    if all(math.hypot(cand[0] - c[0], cand[1] - c[1]) * W > 14.0 for c in hand_cands):
                        hand_cands.append(cand)
        for pt in contour_norm:
            if (min_arm_y / H) <= pt[1] <= (max_arm_y / H):
                if abs(pt[0] - torso_pt[0]) * W > bw * 0.22:
                    if all(math.hypot(pt[0] - c[0], pt[1] - c[1]) * W > 16.0 for c in hand_cands):
                        hand_cands.append((pt[0], pt[1]))

    pred_lh = flow_predict_point(flow_crop, prev_crop_box, prev_landmarks.get("leftHand") if prev_landmarks else None, W, H)
    pred_rh = flow_predict_point(flow_crop, prev_crop_box, prev_landmarks.get("rightHand") if prev_landmarks else None, W, H)
    lh_pt, rh_pt, hand_conf = assign_two_points_temporally(hand_cands, pred_lh, pred_rh, fallback_left_first=True)
    if len(hand_blobs_norm) == 2:
        hand_conf = 0.94

    # 4. Feet in lower 44%
    pred_lf = flow_predict_point(flow_crop, prev_crop_box, prev_landmarks.get("leftFoot") if prev_landmarks else None, W, H)
    pred_rf = flow_predict_point(flow_crop, prev_crop_box, prev_landmarks.get("rightFoot") if prev_landmarks else None, W, H)
    foot_cands: List[Tuple[float, float]] = []
    foot_min_y = by0 + 0.56 * bh
    foot_mask_sel = ys >= foot_min_y
    foot_ys = ys[foot_mask_sel]
    foot_xs = xs[foot_mask_sel]
    if len(foot_xs) > 10:
        for idx_c in (int(np.argmax(foot_ys)), int(np.argmin(foot_xs)), int(np.argmax(foot_xs))):
            foot_cands.append((float(foot_xs[idx_c]) / W, float(foot_ys[idx_c]) / H))
        for pt in contour_norm:
            if pt[1] >= foot_min_y / H:
                foot_cands.append((pt[0], pt[1]))
    lf_pt, rf_pt, foot_conf = assign_two_points_temporally(foot_cands, pred_lf, pred_rf, fallback_left_first=True)

    landmarks = {
        "head": [round(head_pt[0], 4), round(head_pt[1], 4)],
        "neck": [round(neck_pt[0], 4), round(neck_pt[1], 4)],
        "torso": [round(torso_pt[0], 4), round(torso_pt[1], 4)],
        "leftShoulder": [round(l_sho[0], 4), round(l_sho[1], 4)],
        "rightShoulder": [round(r_sho[0], 4), round(r_sho[1], 4)],
        "leftHand": [round(lh_pt[0], 4), round(lh_pt[1], 4)],
        "rightHand": [round(rh_pt[0], 4), round(rh_pt[1], 4)],
        "leftHip": [round(l_hip[0], 4), round(l_hip[1], 4)],
        "rightHip": [round(r_hip[0], 4), round(r_hip[1], 4)],
        "leftFoot": [round(lf_pt[0], 4), round(lf_pt[1], 4)],
        "rightFoot": [round(rf_pt[0], 4), round(rf_pt[1], 4)],
    }
    confidences = {
        "head": round(head_conf, 2),
        "neck": round((head_conf + torso_conf) * 0.5, 2),
        "torso": round(torso_conf, 2),
        "leftShoulder": round(torso_conf * 0.88, 2),
        "rightShoulder": round(torso_conf * 0.88, 2),
        "leftHand": round(hand_conf, 2),
        "rightHand": round(hand_conf, 2),
        "leftHip": round(torso_conf * 0.86, 2),
        "rightHip": round(torso_conf * 0.86, 2),
        "leftFoot": round(foot_conf, 2),
        "rightFoot": round(foot_conf, 2),
    }
    return bbox_norm, contour_norm, landmarks, confidences, hand_blobs_norm


def cmd_extract(args: argparse.Namespace) -> None:
    files = extract_frames_with_ffmpeg(args.video, args.start_sec, args.duration_sec, args.fps, args.max_frames, args.out_dir)

    roi_init: Tuple[float, float, float, float] = (0.25, 0.24, 0.50, 0.68)
    if args.roi:
        parts = [float(p) for p in args.roi.split(",")]
        if len(parts) == 4:
            roi_init = (parts[0], parts[1], parts[2], parts[3])

    # Pass 1: Segment foreground masks and track consistent clip scale
    img_paths: List[str] = []
    valid_files: List[str] = []
    masks: List[np.ndarray] = []
    bboxes_px: List[Tuple[int, int, int, int]] = []
    prev_center: Optional[Tuple[float, float]] = None
    img_w, img_h = 0, 0

    for idx, fname in enumerate(files):
        fpath = os.path.join(args.out_dir, fname)
        img = cv2.imread(fpath)
        if img is None:
            continue
        img_h, img_w = img.shape[:2]
        roi_use = roi_init
        if prev_center is not None and not args.roi:
            roi_use = (
                clamp(prev_center[0] - 0.24, 0.0, 0.52),
                clamp(prev_center[1] - 0.28, 0.0, 0.45),
                0.48,
                0.56,
            )
        full_mask, bbox_px = segment_character_in_roi(img, roi_use, prev_center)
        mask_name = f"mask_{len(valid_files):04d}.png"
        cv2.imwrite(os.path.join(args.out_dir, mask_name), full_mask)
        prev_center = ((bbox_px[0] + bbox_px[2]) * 0.5 / img_w, (bbox_px[1] + bbox_px[3]) * 0.5 / img_h)

        img_paths.append(fpath)
        valid_files.append(fname)
        masks.append(full_mask)
        bboxes_px.append(bbox_px)

    if not valid_files:
        raise RuntimeError("No readable frames extracted")

    clip_med_bh = float(np.median([max(1, b[3] - b[1]) for b in bboxes_px]))
    appearance = learn_clip_appearance(img_paths, masks, bboxes_px, clip_med_bh)

    # Pass 2: DIS dense optical flow + 11-bone landmark extraction
    dis = cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_MEDIUM)
    frames_meta: List[Dict[str, Any]] = []
    prev_crop_gray: Optional[np.ndarray] = None
    prev_crop_box: Optional[Tuple[int, int, int, int]] = None
    prev_landmarks: Optional[Dict[str, Tuple[float, float]]] = None

    for idx, (fname, fpath, full_mask, bbox_px) in enumerate(zip(valid_files, img_paths, masks, bboxes_px)):
        img = cv2.imread(fpath)
        gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
        cx_px = (bbox_px[0] + bbox_px[2]) * 0.5
        cy_px = (bbox_px[1] + bbox_px[3]) * 0.5
        half = max(32, int(round(clip_med_bh * 0.90)))
        cx0 = max(0, int(round(cx_px)) - half)
        cy0 = max(0, int(round(cy_px)) - half)
        cx1 = min(img_w, int(round(cx_px)) + half)
        cy1 = min(img_h, int(round(cy_px)) + half)
        crop_gray = cv2.resize(gray[cy0:cy1, cx0:cx1], (160, 160), interpolation=cv2.INTER_AREA)

        flow_crop = dis.calc(prev_crop_gray, crop_gray, None) if prev_crop_gray is not None else None
        bbox_norm, contour, landmarks, confidences, hand_blobs = extract_11_bones_and_contour(
            img, full_mask, bbox_px, appearance, flow_crop, prev_crop_box, prev_landmarks
        )

        prev_crop_gray = crop_gray
        prev_crop_box = (cx0, cy0, cx1, cy1)
        prev_landmarks = {k: (v[0], v[1]) for k, v in landmarks.items()}

        frames_meta.append({
            "index": idx,
            "file": fname,
            "maskFile": f"mask_{idx:04d}.png",
            "bbox": bbox_norm,
            "contour": contour,
            "landmarks2d": landmarks,
            "confidences": confidences,
            "handBlobs": hand_blobs,
        })

    session_data = {
        "fps": args.fps,
        "startSec": args.start_sec,
        "durationSec": args.duration_sec,
        "frameCount": len(frames_meta),
        "width": img_w,
        "height": img_h,
        "appearance": appearance,
        "detectorSummary": {
            "hasHeadColor": appearance["hasHeadColor"],
            "hasHandColor": appearance["hasHandColor"],
            "clipSpanPx": appearance["clipSpanPx"],
        },
        "frames": frames_meta,
    }
    with open(os.path.join(args.out_dir, "session.json"), "w", encoding="utf-8") as fh:
        json.dump(session_data, fh)
    print(json.dumps(session_data))


def prepare_patch(
    img_bgr: np.ndarray,
    full_mask: np.ndarray,
    bbox_norm: List[float],
    clip_span: float,
    appearance: Dict[str, Any],
    res: int = 72,
) -> Dict[str, Any]:
    """
    Centers the character bbox in a square clip-consistent crop with side `clip_span`
    and extracts multi-cue solver maps: mask, dt_out, dt_in, edge_dt, head_dt,
    hand_blobs (in 72x72 coords), crop_gray (for DIS flow), and crop_info.
    """
    H, W = full_mask.shape[:2]
    x0, y0, x1, y1 = bbox_norm[0] * W, bbox_norm[1] * H, bbox_norm[2] * W, bbox_norm[3] * H
    cx = (x0 + x1) * 0.5
    cy = (y0 + y1) * 0.5
    half = max(24, int(round(clip_span * 0.5)))
    pad = half + 8
    img_pad = np.pad(img_bgr, ((pad, pad), (pad, pad), (0, 0)), mode="edge")
    m_pad = np.pad(full_mask, ((pad, pad), (pad, pad)), mode="constant", constant_values=0)
    icx = int(round(cx)) + pad
    icy = int(round(cy)) + pad
    crop_bgr = img_pad[icy - half : icy + half, icx - half : icx + half]
    crop_m = m_pad[icy - half : icy + half, icx - half : icx + half]
    crop_info = (cx, cy, float(2 * half))

    if crop_m.size == 0:
        empty = np.zeros((res, res), dtype=np.uint8)
        return {
            "mask": empty,
            "dt_out": np.full((res, res), 8.0, dtype=np.float32),
            "dt_in": np.zeros((res, res), dtype=np.float32),
            "edge_dt": np.full((res, res), 8.0, dtype=np.float32),
            "head_dt": None,
            "hand_blobs": [],
            "crop_gray144": np.zeros((144, 144), dtype=np.uint8),
            "crop_info": crop_info,
        }

    c_bgr = cv2.resize(crop_bgr, (res, res), interpolation=cv2.INTER_AREA)
    c_m = (cv2.resize(crop_m, (res, res), interpolation=cv2.INTER_AREA) > 100).astype(np.uint8)
    dt_out = cv2.distanceTransform(1 - c_m, cv2.DIST_L2, 3)
    dt_in = cv2.distanceTransform(c_m, cv2.DIST_L2, 3)

    crop_gray = cv2.cvtColor(crop_bgr, cv2.COLOR_BGR2GRAY)
    edges_hi = cv2.Canny(crop_gray, 45, 130)
    int_edges_hi = cv2.bitwise_and(edges_hi, cv2.erode(crop_m, np.ones((7, 7), np.uint8)))
    int_edges = (cv2.resize(int_edges_hi, (res, res), interpolation=cv2.INTER_AREA) > 25).astype(np.uint8)
    edge_dt = (
        cv2.distanceTransform(1 - int_edges, cv2.DIST_L2, 3)
        if np.any(int_edges)
        else np.full((res, res), 8.0, dtype=np.float32)
    )

    c_lab = cv2.cvtColor(c_bgr, cv2.COLOR_BGR2LAB).astype(np.float32)
    head_col = np.array(appearance["headLab"], dtype=np.float32)
    dh = np.linalg.norm(c_lab - head_col, axis=2)
    ys_m = np.where(c_m > 0)[0]
    y_top = int(ys_m.min()) if len(ys_m) > 0 else 0
    y_bot = int(ys_m.max()) if len(ys_m) > 0 else res - 1
    bh_res = max(8, y_bot - y_top)

    head_map = ((c_m > 0) & (dh < 26.0)).astype(np.uint8)
    head_map[min(res, y_top + int(0.42 * bh_res)) :, :] = 0
    head_dt = cv2.distanceTransform(1 - head_map, cv2.DIST_L2, 3) if np.sum(head_map) > 5 else None

    hys_m = np.where(head_map > 0)[0]
    head_cy = float(np.mean(hys_m)) if len(hys_m) > 0 else y_top + 0.14 * bh_res
    arm_min_v = max(y_top + int(0.22 * bh_res), int(head_cy + 0.06 * bh_res))
    arm_max_v = min(res, y_top + int(0.64 * bh_res))

    hand_blobs: List[Tuple[float, float, int]] = []
    if appearance.get("useHandColor") and appearance.get("handLab") is not None:
        hand_col = np.array(appearance["handLab"], dtype=np.float32)
        torso_col = np.array(appearance["torsoLab"], dtype=np.float32)
        d_ha = np.linalg.norm(c_lab - hand_col, axis=2)
        d_to = np.linalg.norm(c_lab - torso_col, axis=2)
        hm = ((c_m > 0) & (head_map == 0) & (d_ha < 26.0) & (d_to > 25.0)).astype(np.uint8) * 255
        hm[:arm_min_v, :] = 0
        hm[arm_max_v:, :] = 0
        num, _, st, ct = cv2.connectedComponentsWithStats(hm)
        cands: List[Tuple[int, float, float]] = []
        for l in range(1, num):
            a = int(st[l, cv2.CC_STAT_AREA])
            if 5 <= a <= 170:
                cands.append((a, float(ct[l][0]), float(ct[l][1])))
        cands.sort(key=lambda t: -t[0])
        hand_blobs = [(u, v, a) for a, u, v in cands[:2]]

    return {
        "mask": c_m,
        "dt_out": dt_out,
        "dt_in": dt_in,
        "edge_dt": edge_dt,
        "head_dt": head_dt,
        "hand_blobs": hand_blobs,
        "crop_gray144": cv2.resize(crop_gray, (144, 144), interpolation=cv2.INTER_AREA),
        "crop_info": crop_info,
    }


def full_norm_to_patch(
    pt_norm: Tuple[float, float],
    W: int,
    H: int,
    crop_info: Tuple[float, float, float],
    res: int = 72,
) -> Tuple[float, float]:
    cx, cy, span = crop_info
    px = pt_norm[0] * W
    py = pt_norm[1] * H
    u = ((px - (cx - span * 0.5)) / max(1.0, span)) * res
    v = ((py - (cy - span * 0.5)) / max(1.0, span)) * res
    return u, v


def patch_to_full_norm(
    u: float,
    v: float,
    W: int,
    H: int,
    crop_info: Tuple[float, float, float],
    res: int = 72,
) -> List[float]:
    cx, cy, span = crop_info
    px = (u / res) * span + (cx - span * 0.5)
    py = (v / res) * span + (cy - span * 0.5)
    return [round(clamp(px / max(1, W), 0.0, 1.0), 4), round(clamp(py / max(1, H), 0.0, 1.0), 4)]


def propagate_neighbor_pins(
    session_dir: str,
    frames_meta: List[Dict[str, Any]],
    pins_by_frame: Dict[int, Dict[str, Tuple[float, float]]],
    target_idx: int,
    W: int,
    H: int,
) -> Dict[str, Tuple[Tuple[float, float], float]]:
    result: Dict[str, Tuple[Tuple[float, float], float]] = {}
    direct = pins_by_frame.get(target_idx)
    if direct:
        for k, pt in direct.items():
            result[k] = (pt, 1.0)

    missing = [k for k in LANDMARK_KEYS if k not in result]
    if not missing or not pins_by_frame:
        return result

    best_src: Optional[int] = None
    best_dist = 7
    for pf in pins_by_frame.keys():
        d = abs(pf - target_idx)
        if 0 < d < best_dist:
            best_dist = d
            best_src = pf
    if best_src is None:
        return result

    src_img = cv2.imread(os.path.join(session_dir, frames_meta[best_src]["file"]), cv2.IMREAD_GRAYSCALE)
    dst_img = cv2.imread(os.path.join(session_dir, frames_meta[target_idx]["file"]), cv2.IMREAD_GRAYSCALE)
    if src_img is None or dst_img is None:
        return result

    decay = max(0.35, 1.0 - 0.12 * best_dist)
    for k in missing:
        src_pt = pins_by_frame[best_src].get(k)
        if not src_pt:
            continue
        p0 = np.array([[[src_pt[0] * W, src_pt[1] * H]]], dtype=np.float32)
        p1, st, _ = cv2.calcOpticalFlowPyrLK(src_img, dst_img, p0, None, winSize=(21, 21), maxLevel=3)
        if p1 is not None and st is not None and st[0][0] == 1:
            result[k] = (
                (clamp(float(p1[0][0][0]) / W, 0.0, 1.0), clamp(float(p1[0][0][1]) / H, 0.0, 1.0)),
                decay,
            )
    return result


def build_pose_dict(dof: np.ndarray) -> Dict[str, Dict[str, List[float]]]:
    la_rot = [round(float(dof[6]), 2), round(float(dof[7]), 2), round(float(dof[8]), 2)]
    ra_rot = [round(float(dof[9]), 2), round(float(dof[10]), 2), round(float(dof[11]), 2)]
    ll_rot = [round(float(dof[12]), 2), 0.0, round(float(dof[13]), 2)]
    rl_rot = [round(float(dof[14]), 2), 0.0, round(float(dof[15]), 2)]
    return {
        "HumanoidRootPart": {"pos": [0.0, 0.0, 0.0], "rotDeg": [0.0, 0.0, 0.0]},
        "Torso": {
            "pos": [0.0, round(float(dof[0]), 3), 0.0],
            "rotDeg": [round(float(dof[1]), 2), round(float(dof[2]), 2), round(float(dof[3]), 2)],
        },
        "Head": {"pos": [0.0, 0.0, 0.0], "rotDeg": [round(float(dof[4]), 2), round(float(dof[5]), 2), 0.0]},
        "Left Arm": {"pos": compute_clavicle_offset("Left Arm", tuple(la_rot)), "rotDeg": la_rot},
        "Right Arm": {"pos": compute_clavicle_offset("Right Arm", tuple(ra_rot)), "rotDeg": ra_rot},
        "Left Leg": {"pos": compute_fake_knee_offset(ll_rot[0]), "rotDeg": ll_rot},
        "Right Leg": {"pos": compute_fake_knee_offset(rl_rot[0]), "rotDeg": rl_rot},
    }


def calibrate_camera_distance(
    patches: Dict[int, Dict[str, Any]],
    base_yaw: float,
    base_pitch: float,
    base_dist: float,
    base_tgt_y: float,
    base_fov: float,
    res: int,
) -> float:
    obs_heights = []
    for p in patches.values():
        ys = np.where(p["mask"] > 0)[0]
        if len(ys) > 10:
            obs_heights.append(int(ys.max() - ys.min()))
    if not obs_heights:
        return base_dist
    target_h = float(np.median(obs_heights))
    fk_ref = eval_fk_from_dof(
        np.array(
            [-0.2, -26.0, 0.0, 0.0, 20.0, 0.0, -45.0, 0.0, -16.0, 50.0, 0.0, 16.0, -45.0, -2.0, 45.0, 2.0, 0.0, 0.0, 0.0],
            dtype=np.float32,
        ),
        with_offsets=False,
    )
    best_dist = base_dist
    best_err = 1e9
    for d_cand in np.linspace(6.0, 14.5, 20):
        pm = render_part_id_map(
            fk_ref,
            build_camera_basis(base_yaw, base_pitch, float(d_cand), base_tgt_y, base_fov, res),
        )
        ys = np.where(pm > 0)[0]
        if len(ys) < 10:
            continue
        err = abs(float(ys.max() - ys.min()) - target_h)
        if err < best_err:
            best_err = err
            best_dist = float(d_cand)
    return best_dist


def resolve_post_smooth_collisions(dof: np.ndarray, bounds: List[Tuple[float, float]]) -> np.ndarray:
    """Nudges colliding limbs slightly outward along Z roll until 0 SAT collisions remain (checking with FK offsets)."""
    out = dof.copy()
    for _ in range(7):
        hits = self_collision_hits(eval_fk_from_dof(out, with_offsets=True), margin=0.04)
        if not hits:
            break
        changed = False
        for aName, bName, _ in hits:
            if aName == "Left Arm" or bName == "Left Arm":
                nv = clamp(float(out[8]) - 4.0, bounds[8][0], bounds[8][1])
                if nv != float(out[8]):
                    out[8] = nv
                    changed = True
            if aName == "Right Arm" or bName == "Right Arm":
                nv = clamp(float(out[11]) + 4.0, bounds[11][0], bounds[11][1])
                if nv != float(out[11]):
                    out[11] = nv
                    changed = True
            if {aName, bName} == {"Left Leg", "Right Leg"}:
                out[13] = clamp(float(out[13]) - 3.0, bounds[13][0], bounds[13][1])
                out[15] = clamp(float(out[15]) + 3.0, bounds[15][0], bounds[15][1])
                changed = True
        if not changed:
            break
    return out


def cmd_solve(args: argparse.Namespace) -> None:
    session_path = os.path.join(args.session_dir, "session.json")
    with open(session_path, "r", encoding="utf-8") as fh:
        session = json.load(fh)

    frames_meta: List[Dict[str, Any]] = session["frames"]
    n_frames = len(frames_meta)
    if n_frames == 0:
        raise RuntimeError("Empty rotoscope session")
    W, H = int(session["width"]), int(session["height"])

    cam_cfg = json.loads(args.camera_json) if args.camera_json else {}
    base_yaw, base_pitch, base_dist, base_tgt_y, base_fov = parse_camera_spec(cam_cfg)

    raw_pins = json.loads(args.pins_json) if args.pins_json else {}
    pins_by_frame: Dict[int, Dict[str, Tuple[float, float]]] = {}
    for k_f, pmap in raw_pins.items():
        try:
            fi = int(k_f)
        except ValueError:
            continue
        cleaned: Dict[str, Tuple[float, float]] = {}
        for lk, coords in pmap.items():
            if lk in LANDMARK_KEYS and isinstance(coords, (list, tuple)) and len(coords) >= 2:
                cleaned[lk] = (float(coords[0]), float(coords[1]))
        if cleaned:
            pins_by_frame[fi] = cleaned

    if args.frames:
        target_indices = sorted(
            set(max(0, min(n_frames - 1, int(x))) for x in args.frames.split(",") if x.strip())
        )
    else:
        step = max(1, int(args.step))
        target_indices = list(range(0, n_frames, step))
        if target_indices[-1] != n_frames - 1:
            target_indices.append(n_frames - 1)
        for pf in pins_by_frame.keys():
            if 0 <= pf < n_frames and pf not in target_indices:
                target_indices.append(pf)
        target_indices.sort()

    # Load / compute clip appearance & span if session was from an older extract
    appearance = session.get("appearance")
    if not appearance:
        bhs = []
        for fm in frames_meta:
            bb = fm.get("bbox", [0.4, 0.35, 0.6, 0.7])
            bhs.append(max(24.0, (bb[3] - bb[1]) * H))
        med_bh = float(np.median(bhs)) if bhs else H * 0.3
        appearance = {
            "hasHeadColor": False,
            "hasHandColor": False,
            "headLab": [150.0, 128.0, 128.0],
            "torsoLab": [110.0, 128.0, 128.0],
            "handLab": None,
            "useHandColor": False,
            "clipMedBh": med_bh,
            "clipSpanPx": max(64.0, med_bh * 1.68),
        }
    clip_span = float(appearance.get("clipSpanPx") or max(64.0, float(appearance.get("clipMedBh", H * 0.3)) * 1.68))

    res_px = 72
    patches: Dict[int, Dict[str, Any]] = {}
    for idx in range(n_frames):
        fm = frames_meta[idx]
        if args.frames and idx not in target_indices:
            continue
        img = cv2.imread(os.path.join(args.session_dir, fm["file"]))
        full_mask = cv2.imread(os.path.join(args.session_dir, fm["maskFile"]), cv2.IMREAD_GRAYSCALE)
        if img is None:
            img = np.zeros((H, W, 3), dtype=np.uint8)
        if full_mask is None:
            full_mask, _ = segment_character_in_roi(img, (0.2, 0.2, 0.6, 0.7))
        patches[idx] = prepare_patch(img, full_mask, fm["bbox"], clip_span, appearance, res=res_px)

    dis = cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_MEDIUM)
    eff_dist = calibrate_camera_distance(patches, base_yaw, base_pitch, base_dist, base_tgt_y, base_fov, res_px)

    yaw_bounds = (-85.0, 85.0) if args.auto_cam_yaw else (-0.01, 0.01)
    bounds: List[Tuple[float, float]] = [
        (-0.75, 0.35),   # 0: Torso posY
        (-48.0, 18.0),   # 1: Torso rotX
        (-35.0, 35.0),   # 2: Torso rotY
        (-22.0, 22.0),   # 3: Torso rotZ
        (-20.0, 45.0),   # 4: Head rotX
        (-35.0, 35.0),   # 5: Head rotY
        (-115.0, 115.0), # 6: Left Arm rotX
        (-45.0, 45.0),   # 7: Left Arm rotY
        (-68.0, 14.0),   # 8: Left Arm rotZ
        (-115.0, 115.0), # 9: Right Arm rotX
        (-45.0, 45.0),   # 10: Right Arm rotY
        (-14.0, 68.0),   # 11: Right Arm rotZ
        (-95.0, 95.0),   # 12: Left Leg rotX
        (-24.0, 16.0),   # 13: Left Leg rotZ
        (-95.0, 95.0),   # 14: Right Leg rotX
        (-16.0, 24.0),   # 15: Right Leg rotZ
        yaw_bounds,      # 16: camYawOffset
        (-10.0, 10.0),   # 17: uShift
        (-8.0, 8.0),     # 18: vShift
    ]

    solved_map: Dict[int, Tuple[np.ndarray, float, Tuple[float, float, float], Tuple[Any, ...], int]] = {}
    prev_dof: Optional[np.ndarray] = None
    prev_idx: Optional[int] = None
    prev_fk_pts: Optional[Dict[str, Optional[Tuple[float, float]]]] = None
    prev_iou: float = 1.0

    for idx in target_indices:
        fm = frames_meta[idx]
        p = patches[idx]
        crop_info = p["crop_info"]
        auto_lms = fm.get("landmarks2d", {})
        auto_confs = fm.get("confidences", {})

        active_pins: Dict[str, Tuple[Tuple[float, float], float]] = {}
        if args.propagate_pins:
            active_pins = propagate_neighbor_pins(args.session_dir, frames_meta, pins_by_frame, idx, W, H)
        elif idx in pins_by_frame:
            for lk, pt in pins_by_frame[idx].items():
                active_pins[lk] = (pt, 1.0)

        auto_pts_patch: Dict[str, Tuple[Tuple[float, float], float]] = {}
        for lk, coords in auto_lms.items():
            if lk in LANDMARK_KEYS:
                conf = float(auto_confs.get(lk, 0.75))
                auto_pts_patch[lk] = (full_norm_to_patch((float(coords[0]), float(coords[1])), W, H, crop_info, res_px), conf)

        pin_pts_patch: Dict[str, Tuple[Tuple[float, float], float]] = {}
        for lk, (pt_n, wt) in active_pins.items():
            pin_pts_patch[lk] = (full_norm_to_patch(pt_n, W, H, crop_info, res_px), wt)

        # Dense DIS flow from previously solved keyframe patch
        flow72: Optional[np.ndarray] = None
        if prev_idx is not None and prev_idx in patches:
            g_prev = patches[prev_idx]["crop_gray144"]
            g_cur = p["crop_gray144"]
            flow72 = cv2.resize(dis.calc(g_prev, g_cur, None), (res_px, res_px), interpolation=cv2.INTER_AREA) * (res_px / 144.0)

        tgt = p["mask"] > 0
        dt_out = p["dt_out"]
        dt_in = p["dt_in"]
        edge_dt = p["edge_dt"]
        head_dt = p["head_dt"]
        use_hand_blobs = p["hand_blobs"] if ("leftHand" not in pin_pts_patch and "rightHand" not in pin_pts_patch) else []

        def loss_fn(x: np.ndarray) -> float:
            yaw_use = base_yaw + (float(x[16]) if args.auto_cam_yaw else 0.0)
            cam = build_camera_basis(yaw_use, base_pitch, eff_dist, base_tgt_y, base_fov, res_px, float(x[17]), float(x[18]))
            fk = eval_fk_from_dof(x, with_offsets=False)
            pm = render_part_id_map(fk, cam)
            m_pos = pm > 0
            inter = float(np.sum(m_pos & tgt))
            union = float(np.sum(m_pos | tgt)) + 1e-6
            iou_loss = 1.0 - (inter / union)

            ch_out = float(np.mean(dt_out[m_pos])) * 0.036 if np.any(m_pos) else 2.0
            ch_in = float(np.mean(dt_in[tgt & (~m_pos)])) * 0.028 if np.any(tgt & (~m_pos)) else 0.0

            # Internal part-boundary edge alignment
            ed_h = (pm[:, 1:] != pm[:, :-1]) & (pm[:, 1:] > 0) & (pm[:, :-1] > 0)
            ed_v = (pm[1:, :] != pm[:-1, :]) & (pm[1:, :] > 0) & (pm[:-1, :] > 0)
            edge_loss = 0.0
            if np.any(ed_h) or np.any(ed_v):
                s_h = float(np.mean(edge_dt[:, 1:][ed_h])) if np.any(ed_h) else 0.0
                s_v = float(np.mean(edge_dt[1:, :][ed_v])) if np.any(ed_v) else 0.0
                edge_loss = (s_h + s_v) * 0.018

            # Head color lock & Bidirectional hand blob matching
            part_loss = 0.0
            if head_dt is not None:
                hp = project_point(fk["Head"][0], cam)
                if hp is not None:
                    hi = int(clamp(round(hp[1]), 0, res_px - 1))
                    hj = int(clamp(round(hp[0]), 0, res_px - 1))
                    part_loss += float(head_dt[hi, hj]) * 0.05

            if use_hand_blobs:
                pL = project_point(fk["Left Arm"][3], cam)
                pR = project_point(fk["Right Arm"][3], cam)
                if pL is not None and pR is not None:
                    if len(use_hand_blobs) == 2:
                        (u1, v1, _), (u2, v2, _) = use_hand_blobs[0], use_hand_blobs[1]
                        d_dir = (math.hypot(pL[0] - u1, pL[1] - v1) + math.hypot(pR[0] - u2, pR[1] - v2)) / res_px
                        d_swp = (math.hypot(pL[0] - u2, pL[1] - v2) + math.hypot(pR[0] - u1, pR[1] - v1)) / res_px
                        part_loss += min(d_dir, d_swp) * 1.15
                    else:
                        u1, v1, _ = use_hand_blobs[0]
                        d_min = min(math.hypot(pL[0] - u1, pL[1] - v1), math.hypot(pR[0] - u1, pR[1] - v1)) / res_px
                        part_loss += d_min * 0.85

            # Manual pins (strong) + confidence-weighted 11-joint landmarks (gentle tie-breaker)
            key_loss = 0.0
            pts3_map = fk_to_landmarks_3d(fk)
            for lk, p3 in pts3_map.items():
                p_pred = project_point(p3, cam)
                if p_pred is None:
                    key_loss += 0.2
                    continue
                if lk in pin_pts_patch:
                    (tu, tv), wt = pin_pts_patch[lk]
                    d_norm = math.hypot(p_pred[0] - tu, p_pred[1] - tv) / res_px
                    key_loss += (d_norm * d_norm) * 8.0 * wt
                elif lk in auto_pts_patch:
                    (tu, tv), conf = auto_pts_patch[lk]
                    d_norm = math.hypot(p_pred[0] - tu, p_pred[1] - tv) / res_px
                    base_w = 0.55 if lk in ("head", "neck", "torso") else 0.12
                    key_loss += (d_norm * d_norm) * base_w * conf

            # Dense DIS optical flow 3D velocity alignment
            flow_loss = 0.0
            if flow72 is not None and prev_fk_pts is not None:
                errs: List[float] = []
                for fk_k, pt3_cur in (
                    ("Torso", fk["Torso"][0]),
                    ("Head", fk["Head"][0]),
                    ("LA_tip", fk["Left Arm"][3]),
                    ("RA_tip", fk["Right Arm"][3]),
                    ("LL_tip", fk["Left Leg"][3]),
                    ("RL_tip", fk["Right Leg"][3]),
                ):
                    p_prev2 = prev_fk_pts.get(fk_k)
                    if p_prev2 is None:
                        continue
                    p_cur2 = project_point(pt3_cur, cam)
                    if p_cur2 is None:
                        continue
                    pi = int(clamp(round(p_prev2[1]), 0, res_px - 1))
                    pj = int(clamp(round(p_prev2[0]), 0, res_px - 1))
                    if p["mask"][pi, pj] == 0:
                        continue
                    obs_du, obs_dv = float(flow72[pi, pj, 0]), float(flow72[pi, pj, 1])
                    pred_du, pred_dv = p_cur2[0] - p_prev2[0], p_cur2[1] - p_prev2[1]
                    errs.append(((pred_du - obs_du) ** 2 + (pred_dv - obs_dv) ** 2) / (res_px * res_px))
                if errs:
                    flow_loss = float(np.mean(errs)) * 3.0

            col_loss = self_collision_penalty(fk)

            # Prevent both legs pitching back into horizontal Superman pose simultaneously
            stride_loss = 0.0
            low_leg_y = min(float(fk["Left Leg"][3][1]), float(fk["Right Leg"][3][1]))
            if low_leg_y > 0.65:
                stride_loss = (low_leg_y - 0.65) ** 2 * 0.35

            reg = 0.000012 * (float(x[7]) ** 2 + float(x[10]) ** 2)
            if prev_dof is not None:
                diff = x - prev_dof
                reg += (
                    0.000014 * float(np.sum(diff[1:16] ** 2))
                    + 0.025 * float(diff[0] ** 2)
                    + (0.00018 * float(diff[16] ** 2) if args.auto_cam_yaw else 0.0)
                    + 0.002 * float(diff[17] ** 2 + diff[18] ** 2)
                )

            return iou_loss + ch_out + ch_in + edge_loss + part_loss + key_loss + flow_loss + col_loss + stride_loss + reg

        # Multi-hypothesis global init / decoupled limb sweep before Powell polish
        if prev_dof is None:
            best_x = np.zeros(NUM_DOFS, dtype=np.float32)
            best_v = 1e9
            yaw_cands = (-55.0, -25.0, 0.0, 25.0, 55.0) if args.auto_cam_yaw else (0.0,)
            for yaw_off in yaw_cands:
                for phase in (-1.0, 1.0):
                    for arm_out in (18.0, 40.0):
                        cand = np.array(
                            [
                                -0.25, -26.0, 8.0 * phase, -4.0 * phase, 20.0, 0.0,
                                -55.0 * phase, 0.0, -arm_out, 55.0 * phase, 0.0, arm_out,
                                55.0 * phase, -3.0, -55.0 * phase, 3.0, yaw_off, 0.0, 0.0,
                            ],
                            dtype=np.float32,
                        )
                        v = loss_fn(cand)
                        if v < best_v:
                            best_v = v
                            best_x = cand
            x0 = best_x
        else:
            x0 = prev_dof.copy()
            cur_best = loss_fn(x0)
            if args.auto_cam_yaw:
                yaw_deltas = (-24.0, -12.0, 12.0, 24.0) if prev_iou >= 0.70 else (-50.0, -24.0, -12.0, 12.0, 24.0, 50.0)
                best_y_x = x0.copy()
                for yd in yaw_deltas:
                    cand = x0.copy()
                    cand[16] = clamp(float(cand[16]) + yd, bounds[16][0], bounds[16][1])
                    v = loss_fn(cand)
                    if v < cur_best:
                        cur_best = v
                        best_y_x = cand
                x0 = best_y_x

            arm_cands = [
                (x0[6] - 40.0, x0[9] + 40.0),
                (x0[6] + 40.0, x0[9] - 40.0),
                (-75.0, 60.0),
                (60.0, -75.0),
                (-60.0, -20.0),
                (-20.0, -60.0),
                (x0[6] - 25.0, x0[9]),
                (x0[6] + 25.0, x0[9]),
                (x0[6], x0[9] - 25.0),
                (x0[6], x0[9] + 25.0),
            ]
            best_arm_x = x0.copy()
            for la_rx, ra_rx in arm_cands:
                cand = x0.copy()
                cand[6] = clamp(float(la_rx), bounds[6][0], bounds[6][1])
                cand[9] = clamp(float(ra_rx), bounds[9][0], bounds[9][1])
                v = loss_fn(cand)
                if v < cur_best:
                    cur_best = v
                    best_arm_x = cand
            x0 = best_arm_x

            leg_cands = [
                (x0[12] - 30.0, x0[14] + 30.0),
                (x0[12] + 30.0, x0[14] - 30.0),
                (x0[12] - 18.0, x0[14]),
                (x0[12] + 18.0, x0[14]),
                (x0[12], x0[14] - 18.0),
                (x0[12], x0[14] + 18.0),
            ]
            best_leg_x = x0.copy()
            for ll_rx, rl_rx in leg_cands:
                cand = x0.copy()
                cand[12] = clamp(float(ll_rx), bounds[12][0], bounds[12][1])
                cand[14] = clamp(float(rl_rx), bounds[14][0], bounds[14][1])
                v = loss_fn(cand)
                if v < cur_best:
                    cur_best = v
                    best_leg_x = cand
            x0 = best_leg_x

        res_opt = minimize(loss_fn, x0, method="Powell", bounds=bounds, options={"maxiter": 2, "ftol": 1.5e-3})
        best_x = res_opt.x.astype(np.float32)
        best_x = resolve_post_smooth_collisions(best_x, bounds)

        yaw_fin = base_yaw + (float(best_x[16]) if args.auto_cam_yaw else 0.0)
        cam_fin = build_camera_basis(yaw_fin, base_pitch, eff_dist, base_tgt_y, base_fov, res_px, float(best_x[17]), float(best_x[18]))
        fk_fin = eval_fk_from_dof(best_x, with_offsets=False)
        pm_fin = render_part_id_map(fk_fin, cam_fin)
        iou_fin = float(np.sum((pm_fin > 0) & tgt)) / (float(np.sum((pm_fin > 0) | tgt)) + 1e-6)
        cols_fin = len(self_collision_hits(eval_fk_from_dof(best_x, with_offsets=True)))

        prev_fk_pts = {
            "Torso": project_point(fk_fin["Torso"][0], cam_fin),
            "Head": project_point(fk_fin["Head"][0], cam_fin),
            "LA_tip": project_point(fk_fin["Left Arm"][3], cam_fin),
            "RA_tip": project_point(fk_fin["Right Arm"][3], cam_fin),
            "LL_tip": project_point(fk_fin["Left Leg"][3], cam_fin),
            "RL_tip": project_point(fk_fin["Right Leg"][3], cam_fin),
        }
        prev_dof = best_x
        prev_idx = idx
        prev_iou = iou_fin
        solved_map[idx] = (best_x, iou_fin, crop_info, cam_fin, cols_fin)

    if args.frames:
        out_frames = []
        for idx in target_indices:
            best_x, iou_val, crop_info, cam_fin, cols_val = solved_map[idx]
            fk_fin = eval_fk_from_dof(best_x, with_offsets=False)
            proj_full: Dict[str, List[float]] = {}
            for lk, p3 in fk_to_landmarks_3d(fk_fin).items():
                p2 = project_point(p3, cam_fin)
                proj_full[lk] = patch_to_full_norm(p2[0], p2[1], W, H, crop_info, res_px) if p2 else [0.5, 0.5]
            out_frames.append({
                "frame": idx,
                "iou": round(iou_val, 3),
                "camYawDeg": round(base_yaw + (float(best_x[16]) if args.auto_cam_yaw else 0.0), 2),
                "selfCollisions": cols_val,
                "landmarks2d": frames_meta[idx]["landmarks2d"],
                "projected2d": proj_full,
                "pose": build_pose_dict(best_x),
            })
        avg_iou = sum(f["iou"] for f in out_frames) / max(1, len(out_frames))
        sc_frames = sum(1 for f in out_frames if f["selfCollisions"] > 0)
        print(json.dumps({
            "avgIou": round(avg_iou, 3),
            "selfCollisionFrames": sc_frames,
            "solvedFrameCount": len(out_frames),
            "frames": out_frames,
        }))
        return

    # Full-clip dense interpolation across all 0..n_frames-1
    solved_keys = sorted(solved_map.keys())
    dense_dof = np.zeros((n_frames, NUM_DOFS), dtype=np.float32)
    for d_i in range(NUM_DOFS):
        dense_dof[:, d_i] = np.interp(
            np.arange(n_frames, dtype=np.float32),
            np.array(solved_keys, dtype=np.float32),
            np.array([float(solved_map[k][0][d_i]) for k in solved_keys], dtype=np.float32),
        )

    if n_frames >= 5:
        win = min(7, n_frames if n_frames % 2 == 1 else n_frames - 1)
        if win >= 5:
            for d_i in range(NUM_DOFS):
                dense_dof[:, d_i] = savgol_filter(dense_dof[:, d_i], window_length=win, polyorder=2, mode="interp")

    for idx in range(n_frames):
        dense_dof[idx] = resolve_post_smooth_collisions(dense_dof[idx], bounds)

    out_frames = []
    for idx in range(n_frames):
        fm = frames_meta[idx]
        p = patches[idx]
        crop_info = p["crop_info"]
        yaw_i = base_yaw + (float(dense_dof[idx, 16]) if args.auto_cam_yaw else 0.0)
        cam_i = build_camera_basis(
            yaw_i,
            base_pitch,
            eff_dist,
            base_tgt_y,
            base_fov,
            res_px,
            float(dense_dof[idx, 17]),
            float(dense_dof[idx, 18]),
        )
        fk_i = eval_fk_from_dof(dense_dof[idx], with_offsets=False)
        pm_i = render_part_id_map(fk_i, cam_i)
        iou_val = float(np.sum((pm_i > 0) & (p["mask"] > 0))) / (float(np.sum((pm_i > 0) | (p["mask"] > 0))) + 1e-6)
        cols_i = len(self_collision_hits(eval_fk_from_dof(dense_dof[idx], with_offsets=True)))

        proj_full = {}
        for lk, p3 in fk_to_landmarks_3d(fk_i).items():
            p2 = project_point(p3, cam_i)
            proj_full[lk] = patch_to_full_norm(p2[0], p2[1], W, H, crop_info, res_px) if p2 else [0.5, 0.5]

        out_frames.append({
            "frame": idx,
            "iou": round(iou_val, 3),
            "camYawDeg": round(yaw_i, 2),
            "selfCollisions": cols_i,
            "landmarks2d": fm["landmarks2d"],
            "projected2d": proj_full,
            "pose": build_pose_dict(dense_dof[idx]),
        })

    avg_iou = sum(f["iou"] for f in out_frames) / max(1, len(out_frames))
    sc_frames = sum(1 for f in out_frames if f["selfCollisions"] > 0)
    print(json.dumps({
        "avgIou": round(avg_iou, 3),
        "selfCollisionFrames": sc_frames,
        "solvedFrameCount": len(solved_keys),
        "frames": out_frames,
    }))


def main() -> None:
    parser = argparse.ArgumentParser(description="R6 Video Rotoscope Tracker & Multi-Cue Per-Bone Solver")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_ext = sub.add_parser("extract")
    p_ext.add_argument("--video", required=True)
    p_ext.add_argument("--start-sec", type=float, default=0.0)
    p_ext.add_argument("--duration-sec", type=float, default=0.6)
    p_ext.add_argument("--fps", type=int, default=60)
    p_ext.add_argument("--max-frames", type=int, default=60)
    p_ext.add_argument("--out-dir", required=True)
    p_ext.add_argument("--roi", default="")

    p_sol = sub.add_parser("solve")
    p_sol.add_argument("--session-dir", required=True)
    p_sol.add_argument("--camera-json", default="{}")
    p_sol.add_argument("--auto-cam-yaw", action="store_true")
    p_sol.add_argument("--pins-json", default="{}")
    p_sol.add_argument("--propagate-pins", action="store_true")
    p_sol.add_argument("--step", type=int, default=2)
    p_sol.add_argument("--frames", default="")

    args = parser.parse_args()
    if args.cmd == "extract":
        cmd_extract(args)
    elif args.cmd == "solve":
        cmd_solve(args)


if __name__ == "__main__":
    main()
