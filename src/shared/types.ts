export type JointName =
  | "HumanoidRootPart"
  | "Torso"
  | "Head"
  | "Left Arm"
  | "Right Arm"
  | "Left Leg"
  | "Right Leg";

export type LimbJoint = "Left Arm" | "Right Arm" | "Left Leg" | "Right Leg";

export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number]; // [x, y, z, w]

export type EasingStyle =
  | "Linear"
  | "Constant"
  | "Sine"
  | "Quad"
  | "Cubic"
  | "Quart"
  | "Back"
  | "Elastic"
  | "Bounce"
  | "Spline"
  | "Bezier";

export type EasingDirection = "In" | "Out" | "InOut";

export type PathMode = "auto" | "straight" | "curved";

export type ArcDirection = "auto" | "up" | "down" | "left" | "right" | "out" | "in";

export type TangentMode = "auto_clamped" | "aligned" | "vector" | "free";

export interface BezierHandle2D {
  /** Frame offset relative to keyframe (in <= 0, out >= 0) */
  dt: number;
  /** Value offset relative to keyframe (degrees for rot, studs for pos) */
  dv: number;
}

export type BezierHandleTuple = [BezierHandle2D | null, BezierHandle2D | null, BezierHandle2D | null];
export type AxisTangentModes = [TangentMode | null, TangentMode | null, TangentMode | null];

export interface ChannelTangents {
  mode: TangentMode;
  /** Optional per-axis tangent mode overrides so editing one axis never freezes untouched sibling axes */
  axisModes?: AxisTangentModes;
  in?: BezierHandleTuple;
  out?: BezierHandleTuple;
}

export interface Keyframe {
  frame: number;
  pos?: Vec3;
  rotDeg: Vec3;
  easing: EasingStyle;
  direction: EasingDirection;
  pathMode?: PathMode;
  arcDirection?: ArcDirection;
  arcAmount?: number;
  rotTangents?: ChannelTangents;
  posTangents?: ChannelTangents;
}

export type PropPresetId =
  | "none"
  | "bo_staff"
  | "katana"
  | "bat"
  | "shield"
  | "dummy_rival"
  | "custom_glb";

export type PropSocket = "Right Arm" | "Left Arm" | "Torso" | "World";

export interface PropConfig {
  id: string;
  preset: PropPresetId;
  label?: string;
  socket: PropSocket;
  offset: Vec3;
  rotDeg: Vec3;
  scale: number;
  visible: boolean;
  customGlbName?: string;
}

export interface ProjectMeta {
  version: 1;
  id: string;
  name: string;
  description?: string;
  color?: string;
  folders: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ProjectSummary extends ProjectMeta {
  clipCount: number;
}

export interface StudioProject {
  version: 1;
  format: "r6-motion-project";
  name: string;
  description?: string;
  color?: string;
  folders?: string[];
  updatedAt: string;
  activeClip: string;
  props: PropConfig[];
  clips: RigClip[];
  settings?: {
    selectedJoint?: JointName;
    floorLock?: boolean;
    overlays?: Record<string, boolean>;
  };
}

export type MarkerKind = "windup" | "active" | "recovery" | "footstep" | "hit" | "custom";

export interface CombatMarker {
  frame: number;
  label: string;
  kind: MarkerKind;
}

export type AnimeFxKind = "impact_flash" | "shockwave" | "smear_arc" | "camera_punch";

export interface AnimeFxCue {
  kind: AnimeFxKind;
  frame: number;
  durationFrames: number;
  label?: string;
  primaryColor?: string;
  secondaryColor?: string;
  flashMode?: "bw_invert" | "crimson" | "custom";
  speedLines?: boolean;
  joint?: JointName;
  offset?: Vec3;
  rotDeg?: Vec3;
  radius?: number;
  arcDeg?: number;
  thickness?: number;
  intensity?: number;
  fovDelta?: number;
  shake?: number;
  rollDeg?: number;
}

export interface RigClip {
  version: 1;
  name: string;
  folder?: string;
  rig: "R6";
  fps: number;
  durationFrames: number;
  loop: boolean;
  tracks: Partial<Record<JointName, Keyframe[]>>;
  markers?: CombatMarker[];
  fx?: AnimeFxCue[];
  props?: PropConfig[];
  updatedAt?: string;
}

export interface JointTransformValue {
  pos: Vec3;
  rotDeg: Vec3;
}

export type PoseValues = Record<JointName, JointTransformValue>;

export interface EvaluatedPart {
  name: JointName;
  parent: JointName | null;
  motorName: string | null;
  center: Vec3;
  rotationQuat: Quat;
  forward: Vec3; // Local -Z in world space
  up: Vec3;      // Local +Y in world space
  right: Vec3;   // Local +X in world space
  baseWorld: Vec3;
  tipWorld: Vec3;
  size: Vec3;
  minY: number;
  maxY: number;
}

export interface SelfCollisionHit {
  partA: JointName;
  partB: JointName;
  depthStuds: number;
}

export interface FrameTelemetry {
  frame: number;
  timeSec: number;
  rootPos: Vec3;
  com: Vec3;
  minFootY: number;
  leftFootY: number;
  rightFootY: number;
  leftFootSkate: number;
  rightFootSkate: number;
  maxFootSkate: number;
  floorStatus: "grounded" | "clipping" | "airborne";
  balanceStatus: "balanced" | "dynamic_lean" | "overextended";
  balanceOffsetXZ: number;
  torsoFacing: Vec3;
  headLook: Vec3;
  leftHand: Vec3;
  rightHand: Vec3;
  leftFoot: Vec3;
  rightFoot: Vec3;
  torsoY: number;
  torsoRollDeg: number;
  leftKneeFwdZ: number;
  rightKneeFwdZ: number;
  selfCollisions: SelfCollisionHit[];
}

export interface PeakMotionMetric {
  part: JointName;
  peakSpeedStudsPerSec: number;
  peakFrame: number;
  maxForwardReachZ: number; // max extent along -Z (forward)
}

export interface ClipTelemetry {
  name: string;
  fps: number;
  durationFrames: number;
  durationSec: number;
  maxFootSkateStuds: number;
  peakJerk: number;
  warnings: string[];
  peaks: PeakMotionMetric[];
  frames: FrameTelemetry[];
}

export interface StyleHelperRequest {
  /** 0..1: lift & tuck Left Leg into hip socket to fake bent knee */
  leftKneeTuck?: number;
  /** 0..1: lift & tuck Right Leg into hip socket to fake bent knee */
  rightKneeTuck?: number;
  /** -1..1: >0 chambered/bent elbow tuck; <0 forward piston punch / smear thrust */
  leftElbowFold?: number;
  /** -1..1: >0 chambered/bent elbow tuck; <0 forward piston punch / smear thrust */
  rightElbowFold?: number;
  /** 0..1: quick vertical hip drop + forward brace compression + leg counter-tuck */
  torsoSquash?: number;
  /** -1..1: Contrapposto S-curve yaw/roll + opposite leg spread + head eye-line lock */
  contraTwist?: number;
  /** -1..1: Line-of-Action torso lean (>0 aggressive forward lunge; <0 arched recoil) with head gaze lock */
  torsoBend?: number;
  /** Automatically ease Left/Right Arm clear of Torso/Head OBB intersections */
  shoulderClearance?: boolean;
  /** Pivot Torso around its pelvis/waist (-1 local Y) instead of belly center so leans keep hips grounded */
  waistPivot?: boolean;
  /** 0..45 deg: Bend Left Leg forward (-X world) projecting upper thigh ahead of Torso while planting foot */
  leftKneeBendDeg?: number;
  /** 0..45 deg: Bend Right Leg forward (-X world) projecting upper thigh ahead of Torso while planting foot */
  rightKneeBendDeg?: number;
}

export interface IkPoseRequest {
  frame: number;
  easing?: EasingStyle;
  direction?: EasingDirection;
  fk?: Partial<Record<JointName, { pos?: Vec3; rotDeg?: Vec3 }>>;
  style?: StyleHelperRequest;
  ik?: {
    leftHandTarget?: Vec3;
    rightHandTarget?: Vec3;
    leftFootTarget?: Vec3;
    rightFootTarget?: Vec3;
    leftArmPole?: Vec3;
    rightArmPole?: Vec3;
    leftLegPole?: Vec3;
    rightLegPole?: Vec3;
    torsoFollow?: number;
    lookAt?: Vec3;
    plantFeet?: "none" | "lowest" | "left" | "right" | "both";
    plantTarget?: "Torso" | "HumanoidRootPart";
    pinFeet?: "none" | "left" | "right" | "both";
    leftFootPinPos?: Vec3;
    rightFootPinPos?: Vec3;
    /** Keep current Torso Y crouch height by flexing knees forward when pinning/planting feet instead of lifting Torso up */
    preserveTorsoDrop?: boolean;
    leftKneeBendDeg?: number;
    rightKneeBendDeg?: number;
    floorY?: number;
  };
}

export type ClipVersionKind = "manual" | "auto" | "restore";

export interface ClipVersionMeta {
  id: string;
  clipName: string;
  branch: string;
  label: string;
  kind: ClipVersionKind;
  createdAt: string;
  fps: number;
  durationFrames: number;
  keyframeCount: number;
}

export interface ClipVersionEntry extends ClipVersionMeta {
  clip: RigClip;
}

export interface ClipHistoryOverview {
  clipName: string;
  activeBranch: string;
  branches: string[];
  versions: ClipVersionMeta[];
}
