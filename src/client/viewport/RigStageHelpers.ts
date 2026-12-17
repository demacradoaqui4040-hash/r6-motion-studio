import * as THREE from "three";
import type { EvaluatedPart, JointName } from "../../shared/types.js";
import type { SkinPreset } from "../state/useStudioStore.js";

export const BODY_MESH_NAMES: JointName[] = [
  "Head",
  "Torso",
  "Left Arm",
  "Right Arm",
  "Left Leg",
  "Right Leg",
];

export const BASE_CAMERA_FOV = 38;

export function disposeObject3DGroup(group: THREE.Group): void {
  group.traverse((child) => {
    if ("geometry" in child && child.geometry instanceof THREE.BufferGeometry) {
      child.geometry.dispose();
    }
    if ("material" in child && child.material) {
      const mats = Array.isArray(child.material) ? child.material : [child.material];
      for (const m of mats) {
        if (m instanceof THREE.Material) m.dispose();
      }
    }
  });
  group.clear();
}

export function syncRigMeshesFromFK(
  rigMeshes: Partial<Record<JointName, THREE.Mesh>>,
  fk: Record<JointName, EvaluatedPart>
): void {
  for (const partName of BODY_MESH_NAMES) {
    const mesh = rigMeshes[partName];
    const part = fk[partName];
    if (!mesh || !part) continue;
    mesh.position.set(part.center[0], part.center[1], part.center[2]);
    mesh.quaternion.set(part.rotationQuat[0], part.rotationQuat[1], part.rotationQuat[2], part.rotationQuat[3]);
  }
}

export function applyRigMaterials(
  rigMeshes: Partial<Record<JointName, THREE.Mesh>>,
  materials: Partial<Record<JointName, THREE.MeshPhysicalMaterial>>,
  skin: SkinPreset,
  selectedJoint: JointName,
  hoveredJoint: JointName | null = null,
  propRoots: THREE.Object3D[] = [],
  xrayRig = false
): void {
  for (const partName of BODY_MESH_NAMES) {
    const mat = materials[partName];
    if (!mat) continue;

    mat.roughness = 0.44;
    mat.metalness = 0.06;
    mat.clearcoat = 0.08;
    mat.map = null;

    if (skin === "clean-r6") {
      if (partName === "Head") mat.color.setHex(0xf0f3f8);
      else if (partName === "Torso") mat.color.setHex(0x465269);
      else if (partName === "Right Arm") mat.color.setHex(0xe8edf5);
      else if (partName === "Left Arm") mat.color.setHex(0xcfd7e6);
      else if (partName === "Right Leg") mat.color.setHex(0x3c475e);
      else mat.color.setHex(0x323b4f);
    } else if (skin === "sumo") {
      if (partName === "Torso") mat.color.setHex(0x2d3548);
      else if (partName === "Left Leg" || partName === "Right Leg") mat.color.setHex(0x242b3b);
      else mat.color.setHex(0xdcb08a);
    } else {
      if (partName === "Torso") mat.color.setHex(0x393f4c);
      else if (partName === "Left Leg" || partName === "Right Leg") mat.color.setHex(0x2e3442);
      else mat.color.setHex(0xe2e6ed);
    }

    if (selectedJoint === partName) {
      mat.emissive.setHex(0xd93842);
      mat.emissiveIntensity = 0.08;
    } else if (hoveredJoint === partName) {
      mat.emissive.setHex(0x88b8ff);
      mat.emissiveIntensity = 0.05;
    } else {
      mat.emissive.setHex(0x000000);
      mat.emissiveIntensity = 0;
    }
    mat.transparent = xrayRig;
    mat.opacity = xrayRig ? 0.34 : 1.0;
    mat.depthWrite = !xrayRig;
    mat.needsUpdate = true;
  }

  const headMesh = rigMeshes.Head;
  const eyes = headMesh?.getObjectByName("MinimalEyes");
  if (eyes) {
    eyes.visible = true;
    eyes.children.forEach((child) => {
      if (child instanceof THREE.Mesh && child.material instanceof THREE.MeshPhysicalMaterial) {
        child.material.color.setHex(0x16181e);
        child.material.transparent = xrayRig;
        child.material.opacity = xrayRig ? 0.45 : 1.0;
        child.material.depthWrite = !xrayRig;
        child.material.needsUpdate = true;
      }
    });
  }

  for (const propRoot of propRoots) {
    propRoot.traverse((child) => {
      if (child instanceof THREE.Mesh && child.material instanceof THREE.MeshPhysicalMaterial) {
        const m = child.material;
        m.color.setHex((m.userData.baseColorHex as number | undefined) ?? 0x7bd8ff);
        m.emissive.setHex((m.userData.baseEmissiveHex as number | undefined) ?? 0x000000);
        m.emissiveIntensity = (m.userData.baseEmissiveIntensity as number | undefined) ?? 0;
        m.needsUpdate = true;
      }
    });
  }
}

export function createRadialArenaFloorTexture(): THREE.CanvasTexture {
  const size = 1024;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.clearRect(0, 0, size, size);

  const half = size / 2;
  const spanStuds = 18;
  const pxPerStud = size / spanStuds;

  ctx.save();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
  ctx.lineWidth = 1;
  for (let s = -9; s <= 9; s++) {
    const p = half + s * pxPerStud;
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, size);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
    ctx.stroke();
  }

  ctx.strokeStyle = "rgba(255, 255, 255, 0.24)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(half, half, 2.5 * pxPerStud, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = "rgba(229, 72, 77, 0.35)";
  ctx.beginPath();
  ctx.arc(half, half, 6 * pxPerStud, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = "rgba(229, 72, 77, 0.72)";
  ctx.beginPath();
  ctx.moveTo(half, half - 2.95 * pxPerStud);
  ctx.lineTo(half - 8, half - 2.68 * pxPerStud);
  ctx.lineTo(half + 8, half - 2.68 * pxPerStud);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  ctx.globalCompositeOperation = "destination-in";
  const grad = ctx.createRadialGradient(half, half, size * 0.14, half, half, size * 0.48);
  grad.addColorStop(0, "rgba(0,0,0,1)");
  grad.addColorStop(0.65, "rgba(0,0,0,0.6)");
  grad.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.anisotropy = 8;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createMinimalStudioFaceTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#DCE0E7";
  ctx.fillRect(0, 0, 512, 512);
  ctx.fillStyle = "#1E222B";
  ctx.beginPath();
  ctx.roundRect(198, 224, 24, 42, 12);
  ctx.roundRect(290, 224, 24, 42, 12);
  ctx.fill();
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
