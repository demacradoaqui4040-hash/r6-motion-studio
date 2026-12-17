import * as THREE from "three";
import { add3, quatRotateVec3 } from "../../shared/math3d.js";
import { R6_JOINTS } from "../../shared/rigSchema.js";
import type { EvaluatedPart, JointName, PoseValues, Vec3 } from "../../shared/types.js";

const UP_AXIS = new THREE.Vector3(0, 1, 0);

interface BoneVisualEntry {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  edgeMat: THREE.LineBasicMaterial;
  jointName: JointName;
  baseColor: number;
  width: number;
}

interface JointNodeEntry {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  jointName: JointName;
  baseColor: number;
  baseScale: number;
}

export interface RigBoneSkeletonVisual {
  group: THREE.Group;
  bones: Record<
    | "spine"
    | "head"
    | "leftClavicle"
    | "rightClavicle"
    | "leftArm"
    | "rightArm"
    | "leftPelvis"
    | "rightPelvis"
    | "leftLeg"
    | "rightLeg",
    BoneVisualEntry
  >;
  joints: Record<
    | "pelvis"
    | "neck"
    | "headTip"
    | "leftShoulder"
    | "rightShoulder"
    | "leftHand"
    | "rightHand"
    | "leftHip"
    | "rightHip"
    | "leftFoot"
    | "rightFoot",
    JointNodeEntry
  >;
  pickTargets: THREE.Mesh[];
  sharedBoneGeo: THREE.BufferGeometry;
  sharedBoneEdgeGeo: THREE.EdgesGeometry;
  sharedJointGeo: THREE.SphereGeometry;
}

function createOctahedralBoneGeometry(): THREE.BufferGeometry {
  // Unit bone along +Y from (0,0,0) to (0,1,0), widest diamond waist at y = 0.18 with radius = 1.
  const wy = 0.18;
  const positions = new Float32Array([
    // Lower pyramid (4 triangles, base -> waist)
    0, 0, 0, -1, wy, 0, 0, wy, 1,
    0, 0, 0, 0, wy, 1, 1, wy, 0,
    0, 0, 0, 1, wy, 0, 0, wy, -1,
    0, 0, 0, 0, wy, -1, -1, wy, 0,
    // Upper pyramid (4 triangles, waist -> tip)
    0, 1, 0, 0, wy, 1, -1, wy, 0,
    0, 1, 0, 1, wy, 0, 0, wy, 1,
    0, 1, 0, 0, wy, -1, 1, wy, 0,
    0, 1, 0, -1, wy, 0, 0, wy, -1,
  ]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  return geo;
}

export function createRigBoneSkeleton(): RigBoneSkeletonVisual {
  const group = new THREE.Group();
  group.name = "RigBoneSkeleton";
  group.visible = false;

  const sharedBoneGeo = createOctahedralBoneGeometry();
  const sharedBoneEdgeGeo = new THREE.EdgesGeometry(sharedBoneGeo, 10);
  const sharedJointGeo = new THREE.SphereGeometry(0.105, 14, 10);
  const pickTargets: THREE.Mesh[] = [];

  const makeBone = (jointName: JointName, baseColor: number, width: number): BoneVisualEntry => {
    const mat = new THREE.MeshBasicMaterial({
      color: baseColor,
      transparent: true,
      opacity: 0.72,
      depthTest: false,
      depthWrite: false,
    });
    const edgeMat = new THREE.LineBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.38,
      depthTest: false,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(sharedBoneGeo, mat);
    mesh.renderOrder = 12;
    mesh.userData.jointName = jointName;
    const edgeLines = new THREE.LineSegments(sharedBoneEdgeGeo, edgeMat);
    edgeLines.renderOrder = 13;
    mesh.add(edgeLines);
    group.add(mesh);
    pickTargets.push(mesh);
    return { mesh, mat, edgeMat, jointName, baseColor, width };
  };

  const makeJoint = (jointName: JointName, baseColor: number, baseScale: number): JointNodeEntry => {
    const mat = new THREE.MeshBasicMaterial({
      color: baseColor,
      transparent: true,
      opacity: 0.92,
      depthTest: false,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(sharedJointGeo, mat);
    mesh.scale.setScalar(baseScale);
    mesh.renderOrder = 14;
    mesh.userData.jointName = jointName;
    group.add(mesh);
    pickTargets.push(mesh);
    return { mesh, mat, jointName, baseColor, baseScale };
  };

  const bones = {
    spine: makeBone("Torso", 0xf2f3f5, 0.145),
    head: makeBone("Head", 0xffd60a, 0.13),
    leftClavicle: makeBone("Torso", 0x7ad7f0, 0.068),
    rightClavicle: makeBone("Torso", 0xff9ba1, 0.068),
    leftArm: makeBone("Left Arm", 0x38d9ff, 0.125),
    rightArm: makeBone("Right Arm", 0xff6b74, 0.125),
    leftPelvis: makeBone("Torso", 0x8de09d, 0.068),
    rightPelvis: makeBone("Torso", 0xffc066, 0.068),
    leftLeg: makeBone("Left Leg", 0x52c168, 0.13),
    rightLeg: makeBone("Right Leg", 0xff9f0a, 0.13),
  };

  const joints = {
    pelvis: makeJoint("Torso", 0xffffff, 1.15),
    neck: makeJoint("Head", 0xffd60a, 1.0),
    headTip: makeJoint("Head", 0xffe666, 0.68),
    leftShoulder: makeJoint("Left Arm", 0x38d9ff, 1.05),
    rightShoulder: makeJoint("Right Arm", 0xff6b74, 1.05),
    leftHand: makeJoint("Left Arm", 0x80e8ff, 0.72),
    rightHand: makeJoint("Right Arm", 0xff9ca2, 0.72),
    leftHip: makeJoint("Left Leg", 0x52c168, 1.05),
    rightHip: makeJoint("Right Leg", 0xff9f0a, 1.05),
    leftFoot: makeJoint("Left Leg", 0x7ee787, 0.72),
    rightFoot: makeJoint("Right Leg", 0xffbe5c, 0.72),
  };

  return {
    group,
    bones,
    joints,
    pickTargets,
    sharedBoneGeo,
    sharedBoneEdgeGeo,
    sharedJointGeo,
  };
}

const tmpStart = new THREE.Vector3();
const tmpEnd = new THREE.Vector3();
const tmpDir = new THREE.Vector3();
const tmpQuat = new THREE.Quaternion();

function computeJointAnchor(
  fk: Record<JointName, EvaluatedPart>,
  pose: PoseValues,
  jointName: JointName
): Vec3 {
  const desc = R6_JOINTS[jointName];
  if (!desc.parent) return fk[jointName].center;
  const parentPart = fk[desc.parent];
  return add3(parentPart.center, quatRotateVec3(parentPart.rotationQuat, add3(desc.p0, pose[jointName].pos)));
}

function orientBone(entry: BoneVisualEntry, a: Vec3, b: Vec3, selectedJoint: JointName, hoveredJoint: JointName | null): void {
  tmpStart.set(a[0], a[1], a[2]);
  tmpEnd.set(b[0], b[1], b[2]);
  tmpDir.subVectors(tmpEnd, tmpStart);
  const len = tmpDir.length();
  if (len < 1e-4) {
    entry.mesh.visible = false;
    return;
  }
  entry.mesh.visible = true;
  tmpDir.divideScalar(len);
  tmpQuat.setFromUnitVectors(UP_AXIS, tmpDir);
  entry.mesh.position.copy(tmpStart);
  entry.mesh.quaternion.copy(tmpQuat);
  const isSel = selectedJoint === entry.jointName;
  const isHov = hoveredJoint === entry.jointName;
  const wMul = isSel ? 1.14 : isHov ? 1.06 : 1.0;
  entry.mesh.scale.set(entry.width * wMul, len, entry.width * wMul);
  entry.mat.color.setHex(entry.baseColor);
  entry.mat.opacity = isSel ? 0.92 : isHov ? 0.84 : 0.72;
  entry.edgeMat.color.setHex(isSel ? 0xffffff : entry.baseColor);
  entry.edgeMat.opacity = isSel ? 0.88 : isHov ? 0.65 : 0.42;
}

function syncJointNode(
  node: JointNodeEntry,
  pos: Vec3,
  selectedJoint: JointName,
  hoveredJoint: JointName | null
): void {
  node.mesh.position.set(pos[0], pos[1], pos[2]);
  const isSel = selectedJoint === node.jointName;
  const isHov = hoveredJoint === node.jointName;
  node.mesh.scale.setScalar(node.baseScale * (isSel ? 1.24 : isHov ? 1.12 : 1.0));
  node.mat.color.setHex(isSel ? 0xffffff : node.baseColor);
  node.mat.opacity = isSel ? 1.0 : 0.92;
}

export function syncRigBoneSkeletonFromFK(
  skel: RigBoneSkeletonVisual,
  fk: Record<JointName, EvaluatedPart>,
  pose: PoseValues,
  selectedJoint: JointName,
  hoveredJoint: JointName | null
): void {
  const pelvis = fk.Torso.baseWorld;
  const chest = add3(fk.Torso.center, quatRotateVec3(fk.Torso.rotationQuat, [0, 0.55, 0]));
  const neck = computeJointAnchor(fk, pose, "Head");
  const headTip = fk.Head.tipWorld;
  const lSho = computeJointAnchor(fk, pose, "Left Arm");
  const rSho = computeJointAnchor(fk, pose, "Right Arm");
  const lHand = fk["Left Arm"].tipWorld;
  const rHand = fk["Right Arm"].tipWorld;
  const lHip = computeJointAnchor(fk, pose, "Left Leg");
  const rHip = computeJointAnchor(fk, pose, "Right Leg");
  const lFoot = fk["Left Leg"].tipWorld;
  const rFoot = fk["Right Leg"].tipWorld;

  orientBone(skel.bones.spine, pelvis, neck, selectedJoint, hoveredJoint);
  orientBone(skel.bones.head, neck, headTip, selectedJoint, hoveredJoint);
  orientBone(skel.bones.leftClavicle, chest, lSho, selectedJoint, hoveredJoint);
  orientBone(skel.bones.rightClavicle, chest, rSho, selectedJoint, hoveredJoint);
  orientBone(skel.bones.leftArm, lSho, lHand, selectedJoint, hoveredJoint);
  orientBone(skel.bones.rightArm, rSho, rHand, selectedJoint, hoveredJoint);
  orientBone(skel.bones.leftPelvis, pelvis, lHip, selectedJoint, hoveredJoint);
  orientBone(skel.bones.rightPelvis, pelvis, rHip, selectedJoint, hoveredJoint);
  orientBone(skel.bones.leftLeg, lHip, lFoot, selectedJoint, hoveredJoint);
  orientBone(skel.bones.rightLeg, rHip, rFoot, selectedJoint, hoveredJoint);

  syncJointNode(skel.joints.pelvis, pelvis, selectedJoint, hoveredJoint);
  syncJointNode(skel.joints.neck, neck, selectedJoint, hoveredJoint);
  syncJointNode(skel.joints.headTip, headTip, selectedJoint, hoveredJoint);
  syncJointNode(skel.joints.leftShoulder, lSho, selectedJoint, hoveredJoint);
  syncJointNode(skel.joints.rightShoulder, rSho, selectedJoint, hoveredJoint);
  syncJointNode(skel.joints.leftHand, lHand, selectedJoint, hoveredJoint);
  syncJointNode(skel.joints.rightHand, rHand, selectedJoint, hoveredJoint);
  syncJointNode(skel.joints.leftHip, lHip, selectedJoint, hoveredJoint);
  syncJointNode(skel.joints.rightHip, rHip, selectedJoint, hoveredJoint);
  syncJointNode(skel.joints.leftFoot, lFoot, selectedJoint, hoveredJoint);
  syncJointNode(skel.joints.rightFoot, rFoot, selectedJoint, hoveredJoint);
}

export function disposeRigBoneSkeleton(skel: RigBoneSkeletonVisual): void {
  skel.group.parent?.remove(skel.group);
  for (const b of Object.values(skel.bones)) {
    b.mat.dispose();
    b.edgeMat.dispose();
  }
  for (const j of Object.values(skel.joints)) {
    j.mat.dispose();
  }
  skel.sharedBoneGeo.dispose();
  skel.sharedBoneEdgeGeo.dispose();
  skel.sharedJointGeo.dispose();
  skel.group.clear();
}
