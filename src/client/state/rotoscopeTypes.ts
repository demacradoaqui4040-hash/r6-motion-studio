export type RotoscopeLandmarkKey =
  | "head"
  | "neck"
  | "torso"
  | "leftShoulder"
  | "rightShoulder"
  | "leftHand"
  | "rightHand"
  | "leftHip"
  | "rightHip"
  | "leftFoot"
  | "rightFoot";

export type RotoscopeCameraChoice =
  | "viewport"
  | "side_right"
  | "side_left"
  | "back"
  | "three_quarter_back"
  | "front";

export interface RotoscopePreset {
  id: string;
  label: string;
  videoPath: string;
  startSec: number;
  durationSec: number;
  fps: number;
  suggestedClip?: string;
  defaultCamera?: RotoscopeCameraChoice;
}

export interface RotoscopeFrameData {
  index: number;
  file: string;
  url: string;
  bbox: [number, number, number, number];
  contour: Array<[number, number]>;
  landmarks2d: Record<RotoscopeLandmarkKey, [number, number]>;
  confidences?: Partial<Record<RotoscopeLandmarkKey, number>>;
  handBlobs?: Array<[number, number, number]>;
}

export interface RotoscopeSessionData {
  id: string;
  fps: number;
  startSec: number;
  durationSec: number;
  frameCount: number;
  width: number;
  height: number;
  videoLabel: string;
  detectorSummary?: {
    hasHeadColor: boolean;
    hasHandColor: boolean;
    clipSpanPx: number;
  };
  frames: RotoscopeFrameData[];
}

export interface RotoscopeSolvedFrameData {
  frame: number;
  iou: number;
  camYawDeg: number;
  selfCollisions?: number;
  landmarks2d: Record<RotoscopeLandmarkKey, [number, number]>;
  projected2d: Record<RotoscopeLandmarkKey, [number, number]>;
}

export type RotoscopePinsMap = Record<number, Partial<Record<RotoscopeLandmarkKey, [number, number]>>>;

export interface RotoscopeState {
  session: RotoscopeSessionData | null;
  visible: boolean;
  layerMode: "behind" | "xray";
  opacity: number;
  scale: number;
  offsetX: number;
  offsetY: number;
  flipX: boolean;
  frameOffset: number;
  showSkeleton: boolean;
  pinMode: boolean;
  pinsByFrame: RotoscopePinsMap;
  solvedFrames: Record<number, RotoscopeSolvedFrameData>;
  lastAvgIou: number | null;
  lastSelfCollisions: number | null;
}

export const DEFAULT_ROTOSCOPE_STATE: RotoscopeState = {
  session: null,
  visible: true,
  layerMode: "behind",
  opacity: 0.65,
  scale: 1.0,
  offsetX: 0,
  offsetY: 0,
  flipX: false,
  frameOffset: 0,
  showSkeleton: true,
  pinMode: false,
  pinsByFrame: {},
  solvedFrames: {},
  lastAvgIou: null,
  lastSelfCollisions: null,
};
