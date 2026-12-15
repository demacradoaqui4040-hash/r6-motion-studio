import * as THREE from "three";
import { add3, quatRotateVec3 } from "../../shared/math3d.js";
import type { EvaluatedPart, JointName, PropConfig, PropPresetId, PropSocket, Vec3 } from "../../shared/types.js";
import type { StudioLocale } from "../state/i18n.js";

export interface PropPresetMeta {
  id: PropPresetId;
  label: string;
  shortLabel: string;
  defaultSocket: PropSocket;
  tipLocal?: Vec3;
}

export const PROP_PRESET_META: PropPresetMeta[] = [
  { id: "none", label: "Ninguno", shortLabel: "Ninguno", defaultSocket: "Right Arm" },
  {
    id: "bo_staff",
    label: "Palo / Bo Staff",
    shortLabel: "Palo (Bo)",
    defaultSocket: "Right Arm",
    tipLocal: [0, -0.92, -3.0],
  },
  {
    id: "katana",
    label: "Katana",
    shortLabel: "Katana",
    defaultSocket: "Right Arm",
    tipLocal: [0, -0.76, -3.75],
  },
  {
    id: "bat",
    label: "Bate / Kanabo",
    shortLabel: "Bate",
    defaultSocket: "Right Arm",
    tipLocal: [0, -0.92, -3.15],
  },
  {
    id: "shield",
    label: "Escudo",
    shortLabel: "Escudo",
    defaultSocket: "Left Arm",
  },
  {
    id: "dummy_rival",
    label: "Dummy Rival",
    shortLabel: "Dummy",
    defaultSocket: "World",
  },
];

export const KATANA_TIP_LOCAL: Vec3 = [0, -0.76, -3.75];

export interface PropGripPreset {
  label: string;
  socket: PropSocket;
  offset: Vec3;
  rotDeg: Vec3;
}

export function getPropGripPresets(preset: PropPresetId, locale: StudioLocale = "es"): PropGripPreset[] {
  const es = locale === "es";
  if (preset === "bo_staff") {
    return [
      { label: es ? "Centro (Guardia)" : "Center (Guard)", socket: "Right Arm", offset: [0, 0, 0], rotDeg: [0, 0, 0] },
      { label: es ? "Punta Larga" : "Long Tip", socket: "Right Arm", offset: [0, 0, -1.35], rotDeg: [0, 0, 0] },
      { label: "Horizontal", socket: "Right Arm", offset: [0, 0, 0], rotDeg: [0, 90, 0] },
      { label: es ? "En Espalda" : "On Back", socket: "Torso", offset: [0, 0.9, 0.72], rotDeg: [0, 0, 38] },
    ];
  }
  if (preset === "katana" || preset === "bat") {
    return [
      { label: es ? "Mano Derecha" : "Right Hand", socket: "Right Arm", offset: [0, 0, 0], rotDeg: [0, 0, 0] },
      { label: es ? "Mano Izquierda" : "Left Hand", socket: "Left Arm", offset: [0, 0, 0], rotDeg: [0, 0, 0] },
      { label: es ? "En Espalda" : "On Back", socket: "Torso", offset: [0, 1.0, 0.68], rotDeg: [-45, 0, -35] },
    ];
  }
  if (preset === "shield") {
    return [
      { label: es ? "Brazo Izquierdo" : "Left Arm", socket: "Left Arm", offset: [-0.55, -0.25, -0.1], rotDeg: [0, 0, 0] },
      { label: es ? "Brazo Derecho" : "Right Arm", socket: "Right Arm", offset: [0.55, -0.25, -0.1], rotDeg: [0, 180, 0] },
      { label: es ? "En Espalda" : "On Back", socket: "Torso", offset: [0, 0.2, 0.72], rotDeg: [0, 90, 0] },
    ];
  }
  if (preset === "dummy_rival") {
    return [
      { label: es ? "Distancia Jab" : "Jab Distance", socket: "World", offset: [0, 0, -3.5], rotDeg: [0, 180, 0] },
      { label: es ? "Cuerpo a Cuerpo" : "Close Range", socket: "World", offset: [0, 0, -2.2], rotDeg: [0, 180, 0] },
      { label: es ? "Alcance Largo" : "Long Reach", socket: "World", offset: [0, 0, -4.8], rotDeg: [0, 180, 0] },
    ];
  }
  return [];
}

export function createDefaultProp(preset: PropPresetId, customGlbName?: string): PropConfig {
  const id = `${preset}-${Date.now().toString(36).slice(-4)}`;
  if (preset === "bo_staff") {
    return {
      id,
      preset,
      label: "Palo / Bo Staff",
      socket: "Right Arm",
      offset: [0, 0, 0],
      rotDeg: [0, 0, 0],
      scale: 1,
      visible: true,
    };
  }
  if (preset === "katana") {
    return {
      id,
      preset,
      label: "Katana",
      socket: "Right Arm",
      offset: [0, 0, 0],
      rotDeg: [0, 0, 0],
      scale: 1,
      visible: true,
    };
  }
  if (preset === "bat") {
    return {
      id,
      preset,
      label: "Bate / Kanabo",
      socket: "Right Arm",
      offset: [0, 0, 0],
      rotDeg: [0, 0, 0],
      scale: 1,
      visible: true,
    };
  }
  if (preset === "shield") {
    return {
      id,
      preset,
      label: "Escudo",
      socket: "Left Arm",
      offset: [-0.55, -0.25, -0.1],
      rotDeg: [0, 0, 0],
      scale: 1,
      visible: true,
    };
  }
  if (preset === "dummy_rival") {
    return {
      id,
      preset,
      label: "Dummy Rival",
      socket: "World",
      offset: [0, 0, -3.5],
      rotDeg: [0, 180, 0],
      scale: 1,
      visible: true,
    };
  }
  return {
    id,
    preset: customGlbName ? "custom_glb" : "none",
    label: customGlbName ? customGlbName.replace(/\.glb$/i, "") : "Custom GLB",
    socket: "Right Arm",
    offset: [0, -0.9, 0],
    rotDeg: [0, 0, 0],
    scale: 1,
    visible: true,
    customGlbName,
  };
}

function registerBaseMatColors(
  mat: THREE.MeshPhysicalMaterial,
  colorHex: number,
  emissiveHex = 0x000000,
  emissiveIntensity = 0
): THREE.MeshPhysicalMaterial {
  mat.userData.baseColorHex = colorHex;
  mat.userData.baseEmissiveHex = emissiveHex;
  mat.userData.baseEmissiveIntensity = emissiveIntensity;
  return mat;
}

export function createBoStaffGroup(): THREE.Group {
  const group = new THREE.Group();
  group.name = "Prop_bo_staff";

  const woodMat = registerBaseMatColors(
    new THREE.MeshPhysicalMaterial({ color: 0x8b5a2b, roughness: 0.62, metalness: 0.05, clearcoat: 0.12 }),
    0x8b5a2b
  );
  const gripMat = registerBaseMatColors(
    new THREE.MeshPhysicalMaterial({ color: 0x1a1d24, roughness: 0.85, metalness: 0.05 }),
    0x1a1d24
  );
  const ferruleMat = registerBaseMatColors(
    new THREE.MeshPhysicalMaterial({ color: 0xc8d2e0, roughness: 0.25, metalness: 0.88 }),
    0xc8d2e0
  );

  // 6.0-stud hardwood staff oriented along -Z..+Z centered in the fist [0, -0.92, 0]
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.085, 6.0, 16), woodMat);
  shaft.rotation.x = Math.PI / 2;
  shaft.position.set(0, -0.92, 0);
  shaft.castShadow = true;
  group.add(shaft);

  const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.098, 0.098, 1.15, 16), gripMat);
  grip.rotation.x = Math.PI / 2;
  grip.position.set(0, -0.92, 0);
  group.add(grip);

  for (const zPos of [-2.96, 2.96]) {
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.095, 0.22, 16), ferruleMat);
    cap.rotation.x = Math.PI / 2;
    cap.position.set(0, -0.92, zPos);
    cap.castShadow = true;
    group.add(cap);
  }
  return group;
}

export function createKatanaPropGroup(): THREE.Group {
  const group = new THREE.Group();
  group.name = "Prop_katana";

  const handleMat = registerBaseMatColors(
    new THREE.MeshPhysicalMaterial({ color: 0x16181e, roughness: 0.72, metalness: 0.1 }),
    0x16181e
  );
  const tsubaMat = registerBaseMatColors(
    new THREE.MeshPhysicalMaterial({ color: 0xd4af37, roughness: 0.28, metalness: 0.85 }),
    0xd4af37
  );
  const bladeMat = registerBaseMatColors(
    new THREE.MeshPhysicalMaterial({
      color: 0x7bd8ff,
      emissive: 0x1b6d96,
      emissiveIntensity: 0.28,
      roughness: 0.18,
      metalness: 0.82,
      clearcoat: 0.5,
    }),
    0x7bd8ff,
    0x1b6d96,
    0.28
  );

  const handleMesh = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.14, 0.86), handleMat);
  handleMesh.position.set(0, -0.92, 0.08);
  group.add(handleMesh);

  const tsubaMesh = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.36, 0.06), tsubaMat);
  tsubaMesh.position.set(0, -0.92, -0.37);
  group.add(tsubaMesh);

  const segs = 10;
  const positions: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i <= segs; i++) {
    const s = i / segs;
    const z = THREE.MathUtils.lerp(-0.4, KATANA_TIP_LOCAL[2], s);
    const y = THREE.MathUtils.lerp(-0.92, KATANA_TIP_LOCAL[1], s * s);
    const hx = 0.036 * (1 - 0.72 * s) + 0.005;
    const hy = 0.125 * (1 - 0.78 * s) + 0.008;
    positions.push(0, y + hy, z, hx, y, z, 0, y - hy, z, -hx, y, z);
    if (i < segs) {
      const a = i * 4;
      const b = (i + 1) * 4;
      for (let k = 0; k < 4; k++) {
        const kn = (k + 1) % 4;
        indices.push(a + k, a + kn, b + kn, a + k, b + kn, b + k);
      }
    }
  }
  const bladeGeo = new THREE.BufferGeometry();
  bladeGeo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  bladeGeo.setIndex(indices);
  bladeGeo.computeVertexNormals();
  const bladeMesh = new THREE.Mesh(bladeGeo, bladeMat);
  bladeMesh.castShadow = true;
  group.add(bladeMesh);
  return group;
}

export function createBatPropGroup(): THREE.Group {
  const group = new THREE.Group();
  group.name = "Prop_bat";

  const gripMat = registerBaseMatColors(
    new THREE.MeshPhysicalMaterial({ color: 0x1e2028, roughness: 0.8 }),
    0x1e2028
  );
  const bodyMat = registerBaseMatColors(
    new THREE.MeshPhysicalMaterial({ color: 0x9b6b3e, roughness: 0.45, metalness: 0.12, clearcoat: 0.2 }),
    0x9b6b3e
  );
  const ironMat = registerBaseMatColors(
    new THREE.MeshPhysicalMaterial({ color: 0x565f70, roughness: 0.3, metalness: 0.86 }),
    0x565f70
  );

  const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.095, 0.9, 14), gripMat);
  grip.rotation.x = Math.PI / 2;
  grip.position.set(0, -0.92, 0.05);
  group.add(grip);

  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.09, 2.75, 16), bodyMat);
  barrel.rotation.x = Math.PI / 2;
  barrel.position.set(0, -0.92, -1.75);
  barrel.castShadow = true;
  group.add(barrel);

  const band = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.215, 0.18, 16), ironMat);
  band.rotation.x = Math.PI / 2;
  band.position.set(0, -0.92, -2.85);
  group.add(band);
  return group;
}

export function createShieldPropGroup(): THREE.Group {
  const group = new THREE.Group();
  group.name = "Prop_shield";

  const faceMat = registerBaseMatColors(
    new THREE.MeshPhysicalMaterial({ color: 0x2a3345, roughness: 0.4, metalness: 0.45 }),
    0x2a3345
  );
  const rimMat = registerBaseMatColors(
    new THREE.MeshPhysicalMaterial({ color: 0xd8a84a, roughness: 0.28, metalness: 0.82 }),
    0xd8a84a
  );

  const disc = new THREE.Mesh(new THREE.CylinderGeometry(1.05, 1.05, 0.12, 24), faceMat);
  disc.rotation.z = Math.PI / 2;
  disc.castShadow = true;
  group.add(disc);

  const rim = new THREE.Mesh(new THREE.TorusGeometry(1.05, 0.075, 10, 28), rimMat);
  rim.rotation.y = Math.PI / 2;
  group.add(rim);

  const boss = new THREE.Mesh(new THREE.SphereGeometry(0.24, 16, 12), rimMat);
  boss.scale.set(0.55, 1, 1);
  group.add(boss);
  return group;
}

export function createDummyRivalGroup(): THREE.Group {
  const group = new THREE.Group();
  group.name = "Prop_dummy_rival";

  const woodMat = registerBaseMatColors(
    new THREE.MeshPhysicalMaterial({ color: 0x765a44, roughness: 0.55, metalness: 0.08 }),
    0x765a44
  );
  const darkMat = registerBaseMatColors(
    new THREE.MeshPhysicalMaterial({ color: 0x2b303a, roughness: 0.65 }),
    0x2b303a
  );
  const targetMat = registerBaseMatColors(
    new THREE.MeshPhysicalMaterial({ color: 0xe5484d, emissive: 0x611316, emissiveIntensity: 0.25, roughness: 0.4 }),
    0xe5484d,
    0x611316,
    0.25
  );

  // R6 scale sparring dummy resting cleanly on Y=0
  const baseDisc = new THREE.Mesh(new THREE.CylinderGeometry(1.05, 1.15, 0.12, 24), darkMat);
  baseDisc.position.set(0, 0.06, 0);
  baseDisc.receiveShadow = true;
  group.add(baseDisc);

  const lLeg = new THREE.Mesh(new THREE.BoxGeometry(0.95, 1.95, 0.95), darkMat);
  lLeg.position.set(-0.5, 1.02, 0);
  lLeg.castShadow = true;
  const rLeg = new THREE.Mesh(new THREE.BoxGeometry(0.95, 1.95, 0.95), darkMat);
  rLeg.position.set(0.5, 1.02, 0);
  rLeg.castShadow = true;

  const torso = new THREE.Mesh(new THREE.BoxGeometry(1.98, 1.98, 0.98), woodMat);
  torso.position.set(0, 3.0, 0);
  torso.castShadow = true;

  const chestPad = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.1, 0.08), targetMat);
  chestPad.position.set(0, 3.05, -0.52);

  const head = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 1.1, 16), woodMat);
  head.position.set(0, 4.55, 0);
  head.castShadow = true;

  const lArm = new THREE.Mesh(new THREE.BoxGeometry(0.92, 1.92, 0.92), woodMat);
  lArm.position.set(-1.5, 3.0, -0.15);
  lArm.rotation.x = 0.25;
  lArm.castShadow = true;

  const rArm = new THREE.Mesh(new THREE.BoxGeometry(0.92, 1.92, 0.92), woodMat);
  rArm.position.set(1.5, 3.0, -0.15);
  rArm.rotation.x = 0.25;
  rArm.castShadow = true;

  group.add(lLeg, rLeg, torso, chestPad, head, lArm, rArm);
  return group;
}

export function buildPropObject(
  prop: PropConfig,
  customGlbScene?: THREE.Group | null
): THREE.Group {
  let root: THREE.Group;
  switch (prop.preset) {
    case "bo_staff":
      root = createBoStaffGroup();
      break;
    case "katana":
      root = createKatanaPropGroup();
      break;
    case "bat":
      root = createBatPropGroup();
      break;
    case "shield":
      root = createShieldPropGroup();
      break;
    case "dummy_rival":
      root = createDummyRivalGroup();
      break;
    case "custom_glb": {
      root = new THREE.Group();
      root.name = "Prop_custom_glb";
      if (customGlbScene) {
        const clone = customGlbScene.clone(true);
        const box = new THREE.Box3().setFromObject(clone);
        const size = new THREE.Vector3();
        box.getSize(size);
        const maxDim = Math.max(0.01, size.x, size.y, size.z);
        if (maxDim > 8 || maxDim < 0.25) {
          const norm = 2.6 / maxDim;
          clone.scale.multiplyScalar(norm);
        }
        root.add(clone);
      } else {
        const fallback = new THREE.Mesh(
          new THREE.BoxGeometry(0.5, 0.5, 1.4),
          registerBaseMatColors(new THREE.MeshPhysicalMaterial({ color: 0x64d2ff, roughness: 0.4 }), 0x64d2ff)
        );
        root.add(fallback);
      }
      break;
    }
    default:
      root = new THREE.Group();
      root.name = "Prop_none";
      break;
  }
  return root;
}

export function applyPropTransform(group: THREE.Group, prop: PropConfig): void {
  group.visible = prop.visible && prop.preset !== "none";
  group.position.set(prop.offset[0], prop.offset[1], prop.offset[2]);
  group.rotation.set(
    THREE.MathUtils.degToRad(prop.rotDeg[0]),
    THREE.MathUtils.degToRad(prop.rotDeg[1]),
    THREE.MathUtils.degToRad(prop.rotDeg[2]),
    "XYZ"
  );
  const s = Math.max(0.1, Math.min(4, prop.scale || 1));
  group.scale.setScalar(s);
}

/** Computes world-space tip of the primary held weapon for motion trail arcs. */
export function getPrimaryWeaponTipWorld(
  fk: Record<JointName, EvaluatedPart>,
  props: PropConfig[]
): { tip: Vec3; color: number } | null {
  const active = props.find(
    (p) =>
      p.visible &&
      (p.preset === "bo_staff" || p.preset === "katana" || p.preset === "bat") &&
      (p.socket === "Right Arm" || p.socket === "Left Arm")
  );
  if (!active) return null;
  const part = fk[active.socket === "Left Arm" ? "Left Arm" : "Right Arm"];
  if (!part) return null;
  const meta = PROP_PRESET_META.find((m) => m.id === active.preset);
  const baseTip = meta?.tipLocal ?? KATANA_TIP_LOCAL;
  const localPos: Vec3 = [
    active.offset[0] + baseTip[0] * (active.scale || 1),
    active.offset[1] + baseTip[1] * (active.scale || 1),
    active.offset[2] + baseTip[2] * (active.scale || 1),
  ];
  return {
    tip: add3(part.center, quatRotateVec3(part.rotationQuat, localPos)),
    color: active.preset === "bo_staff" ? 0xffb340 : active.preset === "bat" ? 0xff6961 : 0x38d9ff,
  };
}
