import type { JointName, Vec3 } from "./types.js";

export interface JointDescriptor {
  name: JointName;
  parent: JointName | null;
  motorName: string | null;
  size: Vec3;
  /** C0 translation on Part0 */
  p0: Vec3;
  /** C1 translation on Part1 */
  p1: Vec3;
  /** Offset inside Part1 to tip (hand bottom, foot sole, head top, chest center) */
  tipOffsetLocal: Vec3;
  /** Offset inside Part1 to joint pivot base */
  baseOffsetLocal: Vec3;
  /** Mass share for Center of Mass estimation */
  massWeight: number;
  /** Roblox Motor6D C0/C1 rotation convention from CharacterRig.luau */
  motorRotConvention: "root" | "left" | "right" | "none";
}

export const R6_HIERARCHY_ORDER: JointName[] = [
  "HumanoidRootPart",
  "Torso",
  "Head",
  "Left Arm",
  "Right Arm",
  "Left Leg",
  "Right Leg",
];

export const R6_REST_ROOT_Y = 3.0;

export const R6_JOINTS: Record<JointName, JointDescriptor> = {
  HumanoidRootPart: {
    name: "HumanoidRootPart",
    parent: null,
    motorName: null,
    size: [2, 2, 1],
    p0: [0, 3, 0],
    p1: [0, 0, 0],
    tipOffsetLocal: [0, 0, 0],
    baseOffsetLocal: [0, 0, 0],
    massWeight: 0,
    motorRotConvention: "none",
  },
  Torso: {
    name: "Torso",
    parent: "HumanoidRootPart",
    motorName: "RootJoint",
    size: [2, 2, 1],
    p0: [0, 0, 0],
    p1: [0, 0, 0],
    tipOffsetLocal: [0, 1, 0],
    baseOffsetLocal: [0, -1, 0],
    massWeight: 0.42,
    motorRotConvention: "root",
  },
  Head: {
    name: "Head",
    parent: "Torso",
    motorName: "Neck",
    size: [1.2, 1.2, 1.2],
    p0: [0, 1, 0],
    p1: [0, -0.5, 0],
    tipOffsetLocal: [0, 0.6, 0],
    baseOffsetLocal: [0, -0.5, 0],
    massWeight: 0.14,
    motorRotConvention: "root",
  },
  "Left Arm": {
    name: "Left Arm",
    parent: "Torso",
    motorName: "Left Shoulder",
    size: [1, 2, 1],
    p0: [-1, 0.5, 0],
    p1: [0.5, 0.5, 0],
    tipOffsetLocal: [0, -0.95, 0],
    baseOffsetLocal: [0, 0.5, 0],
    massWeight: 0.1,
    motorRotConvention: "left",
  },
  "Right Arm": {
    name: "Right Arm",
    parent: "Torso",
    motorName: "Right Shoulder",
    size: [1, 2, 1],
    p0: [1, 0.5, 0],
    p1: [-0.5, 0.5, 0],
    tipOffsetLocal: [0, -0.95, 0],
    baseOffsetLocal: [0, 0.5, 0],
    massWeight: 0.1,
    motorRotConvention: "right",
  },
  "Left Leg": {
    name: "Left Leg",
    parent: "Torso",
    motorName: "Left Hip",
    size: [1, 2, 1],
    p0: [-1, -1, 0],
    p1: [-0.5, 1, 0],
    tipOffsetLocal: [0, -1.0, 0],
    baseOffsetLocal: [0, 1.0, 0],
    massWeight: 0.12,
    motorRotConvention: "left",
  },
  "Right Leg": {
    name: "Right Leg",
    parent: "Torso",
    motorName: "Right Hip",
    size: [1, 2, 1],
    p0: [1, -1, 0],
    p1: [0.5, 1, 0],
    tipOffsetLocal: [0, -1.0, 0],
    baseOffsetLocal: [0, 1.0, 0],
    massWeight: 0.12,
    motorRotConvention: "right",
  },
};

export const R6_SELF_COLLISION_PAIRS: Array<[JointName, JointName]> = [
  ["Left Arm", "Torso"],
  ["Right Arm", "Torso"],
  ["Left Arm", "Head"],
  ["Right Arm", "Head"],
  ["Left Arm", "Right Arm"],
  ["Left Arm", "Left Leg"],
  ["Right Arm", "Right Leg"],
  ["Left Leg", "Right Leg"],
];
