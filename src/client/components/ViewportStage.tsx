import {
  Bone,
  Layers,
  Lock,
  Move,
  Pin,
  RotateCw,
  Spline,
  Unlock,
  Upload,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import {
  computeCenterOfMass,
  evaluateClipPose,
  evaluateFK,
  findAdjacentClipKeyframes,
  getNeckEyeOrigin,
  unwrapEulerNear,
} from "../../shared/kinematics.js";
import { add3, eulerXYZDegFromQuat, quatConjugate, quatMul, quatRotateVec3, sub3 } from "../../shared/math3d.js";
import { R6_JOINTS } from "../../shared/rigSchema.js";
import type { EvaluatedPart, JointName, Keyframe, PropConfig, PropPresetId, Quat, Vec3 } from "../../shared/types.js";
import { formatJointLabel, getStrings } from "../state/i18n.js";
import type { RotoscopeLandmarkKey, RotoscopeState } from "../state/rotoscopeTypes.js";
import { isSnapshotRoute } from "../state/sessionStorage.js";
import type { CameraPreset, StudioStore } from "../state/useStudioStore.js";
import { ProTooltip } from "./ProTooltip.js";
import {
  PROP_PRESET_META,
  applyPropTransform,
  buildPropObject,
  getPrimaryWeaponTipWorld,
} from "../viewport/PropFactory.js";
import {
  BODY_MESH_NAMES,
  BASE_CAMERA_FOV,
  applyRigMaterials,
  createMinimalStudioFaceTexture,
  createRadialArenaFloorTexture,
  disposeObject3DGroup,
  syncRigMeshesFromFK,
} from "../viewport/RigStageHelpers.js";
import {
  type RigBoneSkeletonVisual,
  createRigBoneSkeleton,
  disposeRigBoneSkeleton,
  syncRigBoneSkeletonFromFK,
} from "../viewport/RigBoneSkeleton.js";

type StudioClip = Parameters<typeof evaluateClipPose>[0];

declare global {
  interface Window {
    __RENDER_SNAPSHOT_STRIP__?: (clip: StudioClip, frames: number[]) => Promise<string>;
  }
}

function clearTrailGroup(group: THREE.Group, sharedGeos: Set<THREE.BufferGeometry>): void {
  group.traverse((child) => {
    if ("geometry" in child && child.geometry instanceof THREE.BufferGeometry) {
      if (!sharedGeos.has(child.geometry)) {
        child.geometry.dispose();
      }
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

function getSpeedColor(normSpeed: number, outColor: THREE.Color): THREE.Color {
  // M3 Expressive velocity heatmap: Cool Cyan (#38d9ff) -> Gold (#ffd60a) -> Hot Coral (#ff453a)
  if (normSpeed < 0.5) {
    const t = normSpeed * 2;
    outColor.setRGB(
      THREE.MathUtils.lerp(0.22, 1.0, t),
      THREE.MathUtils.lerp(0.85, 0.84, t),
      THREE.MathUtils.lerp(1.0, 0.04, t)
    );
  } else {
    const t = (normSpeed - 0.5) * 2;
    outColor.setRGB(
      1.0,
      THREE.MathUtils.lerp(0.84, 0.27, t),
      THREE.MathUtils.lerp(0.04, 0.23, t)
    );
  }
  return outColor;
}

const ROTO_PIN_STYLE: Record<RotoscopeLandmarkKey, { color: string; label: string; primary?: boolean }> = {
  head: { color: "#FFD60A", label: "H", primary: true },
  neck: { color: "#FFE57F", label: "N" },
  torso: { color: "#F2F3F5", label: "T", primary: true },
  leftShoulder: { color: "#7AD7F0", label: "SI" },
  rightShoulder: { color: "#FF9BA1", label: "SD" },
  leftHand: { color: "#38D9FF", label: "LI", primary: true },
  rightHand: { color: "#FF6B74", label: "LD", primary: true },
  leftHip: { color: "#8DE09D", label: "CI" },
  rightHip: { color: "#FFC066", label: "CD" },
  leftFoot: { color: "#52C168", label: "PI", primary: true },
  rightFoot: { color: "#FF9F0A", label: "PD", primary: true },
};

const ROTO_BONE_LINKS: Array<[RotoscopeLandmarkKey, RotoscopeLandmarkKey, string]> = [
  ["torso", "neck", "#F2F3F5"],
  ["neck", "head", "#FFD60A"],
  ["neck", "leftShoulder", "#7AD7F0"],
  ["neck", "rightShoulder", "#FF9BA1"],
  ["leftShoulder", "leftHand", "#38D9FF"],
  ["rightShoulder", "rightHand", "#FF6B74"],
  ["torso", "leftHip", "#8DE09D"],
  ["torso", "rightHip", "#FFC066"],
  ["leftHip", "leftFoot", "#52C168"],
  ["rightHip", "rightFoot", "#FF9F0A"],
];

export function ViewportStage({
  store,
  rotoscope,
  onUpdatePin,
}: {
  store: StudioStore;
  rotoscope?: RotoscopeState;
  onUpdatePin?: (videoFrame: number, key: RotoscopeLandmarkKey, pt: [number, number]) => void;
}) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const stageMainRef = useRef<HTMLElement | null>(null);
  const rotoSvgRef = useRef<SVGSVGElement | null>(null);
  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 1280, h: 720 });
  const [draggingPin, setDraggingPin] = useState<RotoscopeLandmarkKey | null>(null);
  const storeRef = useRef<StudioStore>(store);
  storeRef.current = store;

  useEffect(() => {
    const el = stageMainRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 0 && rect.height > 0) {
        setStageSize({ w: rect.width, h: rect.height });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const hoveredJointRef = useRef<JointName | null>(null);
  const [hoveredJoint, setHoveredJoint] = useState<JointName | null>(null);
  const [hoveredTrailKey, setHoveredTrailKey] = useState<string | null>(null);
  const hoveredTrailKeyRef = useRef<string | null>(null);
  hoveredTrailKeyRef.current = hoveredTrailKey;
  const [hoveredTrailInfo, setHoveredTrailInfo] = useState<{
    joint: JointName;
    frame: number;
    isKey: boolean;
  } | null>(null);
  const [activeTrailNode, setActiveTrailNode] = useState<{ joint: JointName; frame: number } | null>(null);
  const activeTrailNodeRef = useRef<{ joint: JointName; frame: number } | null>(null);
  activeTrailNodeRef.current = activeTrailNode;

  const [activeLookAtGizmo, setActiveLookAtGizmo] = useState(false);
  const activeLookAtGizmoRef = useRef(false);
  activeLookAtGizmoRef.current = activeLookAtGizmo;

  const directLookAtDragRef = useRef<{
    plane: THREE.Plane;
    prevHit: THREE.Vector3;
    accumWorld: THREE.Vector3;
    downXY: [number, number];
    moved: boolean;
  } | null>(null);

  const directTrailDragRef = useRef<{
    joint: JointName;
    frame: number;
    plane: THREE.Plane;
    prevHit: THREE.Vector3;
    accumWorld: THREE.Vector3;
    downXY: [number, number];
    moved: boolean;
  } | null>(null);

  const [dragEndSeq, setDragEndSeq] = useState(0);
  const [dragOverFile, setDragOverFile] = useState(false);
  const [dragReadout, setDragReadout] = useState<{
    label: string;
    detail: string;
    precision: boolean;
  } | null>(null);

  const dragCanceledRef = useRef(false);
  const shiftHeldRef = useRef(false);
  const altHeldRef = useRef(false);
  const camGlideRef = useRef<{
    startPos: THREE.Vector3;
    endPos: THREE.Vector3;
    startTarget: THREE.Vector3;
    endTarget: THREE.Vector3;
    startedAt: number;
    durationMs: number;
  } | null>(null);

  const gizmoDragRef = useRef<{
    kind: "fk" | "trail" | "shoulders" | "lookat";
    trailNode?: { joint: JointName; frame: number };
    mode: "rotate" | "translate";
    prevRawQuat: THREE.Quaternion;
    accumQuat: THREE.Quaternion;
    startQuat: THREE.Quaternion;
    prevRawPos: THREE.Vector3;
    accumPos: THREE.Vector3;
    startPos: THREE.Vector3;
    lastLocalRotDeg?: Vec3;
  } | null>(null);

  const propEntriesRef = useRef<
    Map<string, { preset: PropPresetId; glbUrl?: string; glbLoaded: boolean; group: THREE.Group }>
  >(new Map());
  const glbSceneCacheRef = useRef<Map<string, THREE.Group>>(new Map());
  const glbLoadingRef = useRef<Set<string>>(new Set());

  const sceneRefs = useRef<{
    scene?: THREE.Scene;
    renderer?: THREE.WebGLRenderer;
    camera?: THREE.PerspectiveCamera;
    orbit?: OrbitControls;
    transform?: TransformControls;
    pivotProxy?: THREE.Object3D;
    trailProxy?: THREE.Object3D;
    lookAtProxy?: THREE.Object3D;
    shoulderBar?: {
      group: THREE.Group;
      hitTargets: THREE.Mesh[];
      mat: THREE.MeshBasicMaterial;
    };
    lookAtVisual?: {
      group: THREE.Group;
      targetGroup: THREE.Group;
      hitTarget: THREE.Mesh;
      mat: THREE.MeshBasicMaterial;
      sightLine: THREE.Line;
    };
    pinHandRings?: {
      left: THREE.Mesh;
      right: THREE.Mesh;
    };
    comVisual?: {
      group: THREE.Group;
      discMat: THREE.MeshBasicMaterial;
      ringMat: THREE.MeshBasicMaterial;
      plumbLine: THREE.Line;
      lineMat: THREE.LineBasicMaterial;
    };
    rigMeshes: Partial<Record<JointName, THREE.Mesh>>;
    materials: Partial<Record<JointName, THREE.MeshPhysicalMaterial>>;
    trailNodeMeshes: THREE.Mesh[];
    trailSharedGeos?: {
      focus: THREE.OctahedronGeometry;
      key: THREE.OctahedronGeometry;
      dot: THREE.SphereGeometry;
      all: Set<THREE.BufferGeometry>;
    };
    worldPropsGroup?: THREE.Group;
    faceCanvasTexture?: THREE.CanvasTexture;
    compareRigs: Array<{
      root: THREE.Group;
      solids: THREE.Group;
      edges: THREE.Group;
      ring: THREE.Mesh;
      edgeMat: THREE.LineBasicMaterial;
    }>;
    compareGhostGroup?: THREE.Group;
    trailGroup?: THREE.Group;
    rigBones?: RigBoneSkeletonVisual;
    gridMesh?: THREE.Mesh;
    isDraggingGizmo: boolean;
    rigLoaded: boolean;
  }>({
    rigMeshes: {},
    materials: {},
    trailNodeMeshes: [],
    compareRigs: [],
    isDraggingGizmo: false,
    rigLoaded: false,
  });

  const [glbReadySeq, setGlbReadySeq] = useState(0);
  const lastTrailClipRef = useRef<StudioClip | null>(null);
  const lastTrailMetaRef = useRef<string>("");

  // Sync props cleanly across scenes & snapshots
  const syncPropsToScene = (effProps: PropConfig[], glbUrls: Record<string, string>): THREE.Object3D[] => {
    const refs = sceneRefs.current;
    const map = propEntriesRef.current;
    const activeIds = new Set(effProps.map((p) => p.id));

    for (const [id, entry] of map.entries()) {
      if (!activeIds.has(id)) {
        entry.group.parent?.remove(entry.group);
        disposeObject3DGroup(entry.group);
        map.delete(id);
      }
    }

    const roots: THREE.Object3D[] = [];
    for (const prop of effProps) {
      if (prop.preset === "none") continue;
      const glbUrl = glbUrls[prop.id];
      const cachedScene = glbUrl ? glbSceneCacheRef.current.get(glbUrl) : undefined;
      if (prop.preset === "custom_glb" && glbUrl && !cachedScene && !glbLoadingRef.current.has(glbUrl)) {
        glbLoadingRef.current.add(glbUrl);
        new GLTFLoader().load(
          glbUrl,
          (gltf) => {
            glbLoadingRef.current.delete(glbUrl);
            glbSceneCacheRef.current.set(glbUrl, gltf.scene);
            setGlbReadySeq((n) => n + 1);
          },
          undefined,
          () => {
            glbLoadingRef.current.delete(glbUrl);
          }
        );
      }

      let entry = map.get(prop.id);
      const needsRebuild =
        !entry ||
        entry.preset !== prop.preset ||
        entry.glbUrl !== glbUrl ||
        (prop.preset === "custom_glb" && Boolean(cachedScene) && !entry.glbLoaded);

      let resolved = entry;
      if (needsRebuild || !resolved) {
        if (resolved) {
          resolved.group.parent?.remove(resolved.group);
          disposeObject3DGroup(resolved.group);
        }
        const group = buildPropObject(prop, cachedScene);
        resolved = {
          preset: prop.preset,
          glbUrl,
          glbLoaded: Boolean(cachedScene),
          group,
        };
        map.set(prop.id, resolved);
      }

      const targetParent =
        prop.socket === "World"
          ? refs.worldPropsGroup
          : refs.rigMeshes[prop.socket] ?? refs.worldPropsGroup;
      if (targetParent && resolved.group.parent !== targetParent) {
        targetParent.add(resolved.group);
      }
      applyPropTransform(resolved.group, prop);
      roots.push(resolved.group);
    }

    return roots;
  };

  // Boot Three.js stage once
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;
    let disposed = false;
    sceneRefs.current.rigMeshes = {};
    sceneRefs.current.materials = {};
    sceneRefs.current.trailNodeMeshes = [];
    sceneRefs.current.rigLoaded = false;
    lastTrailClipRef.current = null;
    lastTrailMetaRef.current = "";

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(
      BASE_CAMERA_FOV,
      Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight),
      0.03,
      120
    );
    const savedCam = !isSnapshotRoute() ? storeRef.current.cameraSnapshot : null;
    if (savedCam) {
      camera.position.set(savedCam.position[0], savedCam.position[1], savedCam.position[2]);
    } else {
      camera.position.set(5.4, 4.4, -7.2);
    }

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true,
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(renderer.domElement);

    const orbit = new OrbitControls(camera, renderer.domElement);
    orbit.enableDamping = true;
    orbit.dampingFactor = 0.08;
    if (savedCam) {
      orbit.target.set(savedCam.target[0], savedCam.target[1], savedCam.target[2]);
    } else {
      orbit.target.set(0, 2.55, 0);
    }
    orbit.minDistance = 0.55;
    orbit.maxDistance = 24;
    orbit.enablePan = true;
    orbit.screenSpacePanning = true;
    orbit.zoomSpeed = 0.9;
    orbit.panSpeed = 0.85;
    orbit.addEventListener("start", () => {
      camGlideRef.current = null;
    });
    orbit.maxPolarAngle = Math.PI * 0.495;
    orbit.update();

    const onOrbitEnd = () => {
      if (isSnapshotRoute() || sceneRefs.current.isDraggingGizmo) return;
      storeRef.current.saveCameraSnapshot({
        position: [
          Math.round(camera.position.x * 1000) / 1000,
          Math.round(camera.position.y * 1000) / 1000,
          Math.round(camera.position.z * 1000) / 1000,
        ],
        target: [
          Math.round(orbit.target.x * 1000) / 1000,
          Math.round(orbit.target.y * 1000) / 1000,
          Math.round(orbit.target.z * 1000) / 1000,
        ],
      });
    };
    orbit.addEventListener("end", onOrbitEnd);

    // 3-Point Neutral Studio Lighting
    const hemi = new THREE.HemisphereLight(0xeef3ff, 0x16181f, 0.72);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfff8f0, 2.25);
    keyLight.position.set(5.5, 9.0, -6.0);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(2048, 2048);
    keyLight.shadow.camera.near = 1;
    keyLight.shadow.camera.far = 25;
    keyLight.shadow.camera.left = -5;
    keyLight.shadow.camera.right = 5;
    keyLight.shadow.camera.top = 6;
    keyLight.shadow.camera.bottom = -4;
    keyLight.shadow.bias = -0.0005;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0xa8ccff, 1.85);
    rimLight.position.set(-5.0, 6.0, 7.0);
    scene.add(rimLight);

    const fillLight = new THREE.DirectionalLight(0xffd7db, 0.56);
    fillLight.position.set(-5.0, 2.5, -4.0);
    scene.add(fillLight);

    // Subtle low studio bounce separates dark R6 legs cleanly from the dark arena floor
    const floorBounceLight = new THREE.DirectionalLight(0x6c7ea6, 0.55);
    floorBounceLight.position.set(3.5, 1.5, 5.2);
    scene.add(floorBounceLight);

    const shadowFloor = new THREE.Mesh(
      new THREE.CircleGeometry(12, 64),
      new THREE.ShadowMaterial({ opacity: 0.42 })
    );
    shadowFloor.rotation.x = -Math.PI / 2;
    shadowFloor.receiveShadow = true;
    scene.add(shadowFloor);

    const gridMat = new THREE.MeshBasicMaterial({
      map: createRadialArenaFloorTexture(),
      transparent: true,
      depthWrite: false,
    });
    const gridMesh = new THREE.Mesh(new THREE.PlaneGeometry(18, 18), gridMat);
    gridMesh.rotation.x = -Math.PI / 2;
    gridMesh.position.y = -0.002;
    scene.add(gridMesh);

    const rigRoot = new THREE.Group();
    scene.add(rigRoot);
    const worldPropsGroup = new THREE.Group();
    scene.add(worldPropsGroup);
    const trailGroup = new THREE.Group();
    trailGroup.frustumCulled = false;
    scene.add(trailGroup);
    const trailSharedGeos = {
      focus: new THREE.OctahedronGeometry(0.088, 0),
      key: new THREE.OctahedronGeometry(0.072, 0),
      dot: new THREE.SphereGeometry(0.024, 10, 8),
      all: new Set<THREE.BufferGeometry>(),
    };
    trailSharedGeos.all.add(trailSharedGeos.focus);
    trailSharedGeos.all.add(trailSharedGeos.key);
    trailSharedGeos.all.add(trailSharedGeos.dot);
    sceneRefs.current.trailSharedGeos = trailSharedGeos;

    // Keyframe Pose Comparator (2 shaded/contour slots: Prev/Pinned cyan, Next coral) + Version Compare ghost
    const compareRigs: Array<{
      root: THREE.Group;
      solids: THREE.Group;
      edges: THREE.Group;
      ring: THREE.Mesh;
      edgeMat: THREE.LineBasicMaterial;
    }> = [];
    for (let i = 0; i < 2; i++) {
      const root = new THREE.Group();
      root.visible = false;
      const solids = new THREE.Group();
      const edges = new THREE.Group();
      root.add(solids);
      root.add(edges);
      scene.add(root);

      const accent = i === 0 ? 0x38d9ff : 0xff6b74;
      const ringGeo = new THREE.RingGeometry(1.06, 1.15, 42);
      ringGeo.rotateX(-Math.PI / 2);
      const ringMat = new THREE.MeshBasicMaterial({
        color: accent,
        transparent: true,
        opacity: 0.36,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.position.set(i === 0 ? -3.4 : 3.4, 0.008, 0);
      ring.visible = false;
      scene.add(ring);

      const edgeMat = new THREE.LineBasicMaterial({
        color: accent,
        transparent: true,
        opacity: 0.78,
        depthWrite: false,
      });
      compareRigs.push({ root, solids, edges, ring, edgeMat });
    }
    const compareGhostGroup = new THREE.Group();
    compareGhostGroup.visible = false;
    scene.add(compareGhostGroup);

    const pivotProxy = new THREE.Object3D();
    scene.add(pivotProxy);
    const trailProxy = new THREE.Object3D();
    scene.add(trailProxy);
    const lookAtProxy = new THREE.Object3D();
    scene.add(lookAtProxy);

    // Pro Rig 2-Part Shoulder Bar Handle ("Hombros" selector on upper Torso)
    const shoulderGroup = new THREE.Group();
    shoulderGroup.visible = false;
    const shoulderMat = new THREE.MeshBasicMaterial({
      color: 0x38d9ff,
      transparent: true,
      opacity: 0.45,
      depthTest: false,
    });
    const shoulderRodGeo = new THREE.BoxGeometry(2.35, 0.065, 0.065);
    const shoulderKnobGeo = new THREE.SphereGeometry(0.11, 14, 10);
    const shoulderRod = new THREE.Mesh(shoulderRodGeo, shoulderMat);
    const shoulderKnobL = new THREE.Mesh(shoulderKnobGeo, shoulderMat);
    shoulderKnobL.position.set(-1.18, 0, 0);
    const shoulderKnobR = new THREE.Mesh(shoulderKnobGeo, shoulderMat);
    shoulderKnobR.position.set(1.18, 0, 0);
    shoulderRod.renderOrder = 9;
    shoulderKnobL.renderOrder = 9;
    shoulderKnobR.renderOrder = 9;
    shoulderGroup.add(shoulderRod, shoulderKnobL, shoulderKnobR);
    scene.add(shoulderGroup);
    const shoulderBar = {
      group: shoulderGroup,
      hitTargets: [shoulderRod, shoulderKnobL, shoulderKnobR],
      mat: shoulderMat,
    };

    // Head Look-At Target Reticle + Outer Torus + Generous Hitbox + Sightline
    const lookAtGroup = new THREE.Group();
    lookAtGroup.visible = false;
    const lookAtTargetGroup = new THREE.Group();
    const lookAtGeo = new THREE.OctahedronGeometry(0.18, 0);
    const lookAtMat = new THREE.MeshBasicMaterial({
      color: 0x38d9ff,
      transparent: true,
      opacity: 0.92,
      depthTest: false,
    });
    const lookAtCoreMesh = new THREE.Mesh(lookAtGeo, lookAtMat);
    lookAtCoreMesh.renderOrder = 10;
    const lookAtRingGeo = new THREE.TorusGeometry(0.28, 0.018, 8, 28);
    const lookAtRingMesh = new THREE.Mesh(lookAtRingGeo, lookAtMat);
    lookAtRingMesh.renderOrder = 10;
    const lookAtHitGeo = new THREE.SphereGeometry(0.42, 12, 10);
    const lookAtHitMat = new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    const lookAtHitTarget = new THREE.Mesh(lookAtHitGeo, lookAtHitMat);
    lookAtHitTarget.renderOrder = 10;
    lookAtTargetGroup.add(lookAtCoreMesh, lookAtRingMesh, lookAtHitTarget);
    const sightGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 4.5, 0),
      new THREE.Vector3(0, 4.4, -4.5),
    ]);
    const sightMat = new THREE.LineBasicMaterial({
      color: 0x38d9ff,
      transparent: true,
      opacity: 0.36,
      depthWrite: false,
    });
    const sightLine = new THREE.Line(sightGeo, sightMat);
    sightLine.frustumCulled = false;
    lookAtGroup.add(lookAtTargetGroup, sightLine);
    scene.add(lookAtGroup);
    const lookAtVisual = {
      group: lookAtGroup,
      targetGroup: lookAtTargetGroup,
      hitTarget: lookAtHitTarget,
      mat: lookAtMat,
      sightLine,
    };

    // Pinned Hand Floor/Wrist Indicators
    const pinHandGeo = new THREE.RingGeometry(0.14, 0.19, 24);
    pinHandGeo.rotateX(-Math.PI / 2);
    const pinHandMat = new THREE.MeshBasicMaterial({
      color: 0x52c168,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
      depthTest: false,
    });
    const pinLeftMesh = new THREE.Mesh(pinHandGeo, pinHandMat);
    const pinRightMesh = new THREE.Mesh(pinHandGeo, pinHandMat);
    pinLeftMesh.visible = false;
    pinRightMesh.visible = false;
    pinLeftMesh.renderOrder = 8;
    pinRightMesh.renderOrder = 8;
    scene.add(pinLeftMesh, pinRightMesh);
    const pinHandRings = { left: pinLeftMesh, right: pinRightMesh };

    // Center of Mass Floor Projection Indicator
    const comGroup = new THREE.Group();
    comGroup.visible = false;
    const comDiscGeo = new THREE.CircleGeometry(0.085, 24);
    comDiscGeo.rotateX(-Math.PI / 2);
    const comRingGeo = new THREE.RingGeometry(0.14, 0.19, 32);
    comRingGeo.rotateX(-Math.PI / 2);
    const comDiscMat = new THREE.MeshBasicMaterial({
      color: 0x52c168,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const comRingMat = new THREE.MeshBasicMaterial({
      color: 0x52c168,
      transparent: true,
      opacity: 0.45,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const comDisc = new THREE.Mesh(comDiscGeo, comDiscMat);
    const comRing = new THREE.Mesh(comRingGeo, comRingMat);
    const comLineGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 2.5, 0),
    ]);
    const comLineMat = new THREE.LineBasicMaterial({
      color: 0x52c168,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
    });
    const comPlumbLine = new THREE.Line(comLineGeo, comLineMat);
    comGroup.add(comDisc, comRing, comPlumbLine);
    scene.add(comGroup);
    const comVisual = { group: comGroup, discMat: comDiscMat, ringMat: comRingMat, plumbLine: comPlumbLine, lineMat: comLineMat };

    const rigBones = createRigBoneSkeleton();
    scene.add(rigBones.group);

    const transform = new TransformControls(camera, renderer.domElement);
    transform.setSize(0.68);
    transform.setSpace("local");
    transform.setMode("rotate");
    transform.attach(pivotProxy);
    scene.add(transform.getHelper());

    const faceTex = createMinimalStudioFaceTexture();
    sceneRefs.current = {
      ...sceneRefs.current,
      scene,
      renderer,
      camera,
      orbit,
      transform,
      pivotProxy,
      trailProxy,
      lookAtProxy,
      shoulderBar,
      lookAtVisual,
      pinHandRings,
      comVisual,
      worldPropsGroup,
      compareRigs,
      compareGhostGroup,
      trailGroup,
      rigBones,
      gridMesh,
      faceCanvasTexture: faceTex,
    };

    transform.addEventListener("dragging-changed", (ev) => {
      const dragging = Boolean(ev.value);
      const st = storeRef.current;
      sceneRefs.current.isDraggingGizmo = dragging;
      orbit.enabled = !dragging;
      if (dragging) {
        dragCanceledRef.current = false;
        const trailNow = activeTrailNodeRef.current;
        if (activeLookAtGizmoRef.current && st.headLookAtEnabled) {
          const p = lookAtProxy;
          gizmoDragRef.current = {
            kind: "lookat",
            mode: "translate",
            prevRawQuat: p.quaternion.clone(),
            accumQuat: p.quaternion.clone(),
            startQuat: p.quaternion.clone(),
            prevRawPos: p.position.clone(),
            accumPos: p.position.clone(),
            startPos: p.position.clone(),
          };
          st.beginTransaction("Move Head Look-At Target");
        } else if (trailNow && st.overlays.trails) {
          const p = trailProxy;
          gizmoDragRef.current = {
            kind: "trail",
            trailNode: trailNow,
            mode: "translate",
            prevRawQuat: p.quaternion.clone(),
            accumQuat: p.quaternion.clone(),
            startQuat: p.quaternion.clone(),
            prevRawPos: p.position.clone(),
            accumPos: p.position.clone(),
            startPos: p.position.clone(),
          };
          st.beginTransaction(`Sculpt Path ${trailNow.joint} @ f${trailNow.frame}`);
        } else if (st.selectedJoint === "Torso" && st.torsoControlPart === "shoulders") {
          const p = pivotProxy;
          gizmoDragRef.current = {
            kind: "shoulders",
            mode: "rotate",
            prevRawQuat: p.quaternion.clone(),
            accumQuat: p.quaternion.clone(),
            startQuat: p.quaternion.clone(),
            prevRawPos: p.position.clone(),
            accumPos: p.position.clone(),
            startPos: p.position.clone(),
          };
          st.beginTransaction("Twist Shoulders");
        } else {
          const p = pivotProxy;
          const startPoseJoint = st.getLatestPose()[st.selectedJoint];
          gizmoDragRef.current = {
            kind: "fk",
            mode: st.gizmoMode,
            prevRawQuat: p.quaternion.clone(),
            accumQuat: p.quaternion.clone(),
            startQuat: p.quaternion.clone(),
            prevRawPos: p.position.clone(),
            accumPos: p.position.clone(),
            startPos: p.position.clone(),
            lastLocalRotDeg: [...startPoseJoint.rotDeg],
          };
          st.beginTransaction(`${st.gizmoMode === "translate" ? "Move" : "Rotate"} ${st.selectedJoint}`);
        }
      } else {
        gizmoDragRef.current = null;
        setDragReadout(null);
        if (dragCanceledRef.current) {
          dragCanceledRef.current = false;
        } else {
          st.commitTransaction();
        }
        setDragEndSeq((n) => n + 1);
      }
    });

    transform.addEventListener("objectChange", () => {
      if (!sceneRefs.current.isDraggingGizmo) return;
      const st = storeRef.current;
      const dragState = gizmoDragRef.current;
      const shift = shiftHeldRef.current;

      // Live Head Look-At Target Reticle Drag
      if (dragState?.kind === "lookat") {
        const curPos = lookAtProxy.position.clone();
        const scale = shift ? 0.2 : 1.0;
        const step = curPos.clone().sub(dragState.prevRawPos).multiplyScalar(scale);
        dragState.prevRawPos.copy(curPos);
        dragState.accumPos.add(step);
        if (shift) lookAtProxy.position.copy(dragState.accumPos);
        const targetVec: Vec3 = [
          Math.round(dragState.accumPos.x * 100) / 100,
          Math.round(dragState.accumPos.y * 100) / 100,
          Math.round(dragState.accumPos.z * 100) / 100,
        ];
        st.updateHeadLookAtTarget(targetVec, true);
        const fkLookAfter = evaluateFK(st.getLatestPose());
        syncRigMeshesFromFK(sceneRefs.current.rigMeshes, fkLookAfter);
        lookAtTargetGroup.position.set(targetVec[0], targetVec[1], targetVec[2]);
        const headEye = getNeckEyeOrigin(fkLookAfter.Torso);
        const linePos = sightLine.geometry.attributes.position as THREE.BufferAttribute;
        linePos.setXYZ(0, headEye[0], headEye[1], headEye[2]);
        linePos.setXYZ(1, targetVec[0], targetVec[1], targetVec[2]);
        linePos.needsUpdate = true;
        setDragReadout({
          label: getStrings(st.locale).lookAtTargetReadout,
          detail: `(${targetVec[0].toFixed(1)}, ${targetVec[1].toFixed(1)}, ${targetVec[2].toFixed(1)})`,
          precision: shift,
        });
        return;
      }

      // Live 3D Trajectory Node Gizmo Drag
      if (dragState?.kind === "trail" && dragState.trailNode) {
        const curPos = trailProxy.position.clone();
        const scale = shift ? 0.2 : 1.0;
        const step = curPos.clone().sub(dragState.prevRawPos).multiplyScalar(scale);
        dragState.prevRawPos.copy(curPos);
        dragState.accumPos.add(step);
        if (shift) trailProxy.position.copy(dragState.accumPos);

        const targetVec: Vec3 = [
          Math.round(dragState.accumPos.x * 1000) / 1000,
          Math.round(dragState.accumPos.y * 1000) / 1000,
          Math.round(dragState.accumPos.z * 1000) / 1000,
        ];
        st.previewTrajectoryNode(dragState.trailNode.joint, dragState.trailNode.frame, targetVec, true);
        syncRigMeshesFromFK(sceneRefs.current.rigMeshes, evaluateFK(st.getLatestPose()));
        setDragReadout({
          label: `Arco 3D · ${dragState.trailNode.joint} f${dragState.trailNode.frame}`,
          detail: `(${targetVec[0].toFixed(2)}, ${targetVec[1].toFixed(2)}, ${targetVec[2].toFixed(2)}) · ±${st.trailFalloff}f`,
          precision: shift,
        });
        return;
      }

      const axisName = transform.axis ?? "Free";

      // Live 2-Part Shoulder Bar Drag ("Hombros")
      if (dragState?.kind === "shoulders") {
        const curRawQuat = pivotProxy.quaternion.clone();
        const invPrev = dragState.prevRawQuat.clone().invert();
        const stepWorld = curRawQuat.clone().multiply(invPrev).normalize();
        if (stepWorld.w < 0) stepWorld.set(-stepWorld.x, -stepWorld.y, -stepWorld.z, -stepWorld.w);
        if (shift) {
          const damped = new THREE.Quaternion();
          damped.slerp(stepWorld, 0.2);
          stepWorld.copy(damped).normalize();
        }
        dragState.prevRawQuat.copy(curRawQuat);
        dragState.accumQuat.premultiply(stepWorld).normalize();
        pivotProxy.quaternion.copy(dragState.accumQuat);

        const deltaLocalQ = dragState.startQuat.clone().invert().multiply(dragState.accumQuat).normalize();
        const deltaDeg = eulerXYZDegFromQuat([deltaLocalQ.x, deltaLocalQ.y, deltaLocalQ.z, deltaLocalQ.w]);
        st.previewShoulderTwist(
          [
            Math.round(deltaDeg[0] * 10) / 10,
            Math.round(deltaDeg[1] * 10) / 10,
            Math.round(deltaDeg[2] * 10) / 10,
          ],
          true,
          altHeldRef.current ? { isolateArms: true } : undefined
        );
        const fkAfter = evaluateFK(st.getLatestPose());
        syncRigMeshesFromFK(sceneRefs.current.rigMeshes, fkAfter);
        const shPos = add3(fkAfter.Torso.center, quatRotateVec3(fkAfter.Torso.rotationQuat, [0, 0.72, 0]));
        shoulderGroup.position.set(shPos[0], shPos[1], shPos[2]);
        shoulderGroup.quaternion.set(
          fkAfter.Torso.rotationQuat[0],
          fkAfter.Torso.rotationQuat[1],
          fkAfter.Torso.rotationQuat[2],
          fkAfter.Torso.rotationQuat[3]
        );
        pivotProxy.position.set(shPos[0], shPos[1], shPos[2]);
        setDragReadout({
          label: `${getStrings(st.locale).shoulderReadoutPrefix}${altHeldRef.current ? ` · ${getStrings(st.locale).altArmsHint}` : ""}`,
          detail: `${axisName} (${deltaDeg[0].toFixed(1)}°, ${deltaDeg[1].toFixed(1)}°, ${deltaDeg[2].toFixed(1)}°)`,
          precision: shift,
        });
        return;
      }

      const joint = st.selectedJoint;
      const desc = R6_JOINTS[joint];
      const fk = evaluateFK(st.getLatestPose());

      if (st.gizmoMode === "translate") {
        const curRawPos = pivotProxy.position.clone();
        if (dragState && dragState.mode === "translate") {
          const scale = shift ? 0.2 : 1.0;
          const step = curRawPos.clone().sub(dragState.prevRawPos).multiplyScalar(scale);
          dragState.prevRawPos.copy(curRawPos);
          dragState.accumPos.add(step);
        }
        const effectivePos = dragState?.accumPos ?? curRawPos;
        const deltaPos = dragState ? effectivePos.clone().sub(dragState.startPos) : new THREE.Vector3();

        if (joint === "HumanoidRootPart") {
          st.previewJointAtCurrentFrame("HumanoidRootPart", {
            pos: [
              Math.round(effectivePos.x * 1000) / 1000,
              Math.round((effectivePos.y - 3.0) * 1000) / 1000,
              Math.round(effectivePos.z * 1000) / 1000,
            ],
          });
        } else if (desc.parent) {
          const parent = fk[desc.parent];
          const baseAnchor = add3(parent.center, quatRotateVec3(parent.rotationQuat, desc.p0));
          const worldDelta = sub3([effectivePos.x, effectivePos.y, effectivePos.z], baseAnchor);
          const localDelta = quatRotateVec3(quatConjugate(parent.rotationQuat), worldDelta);
          st.previewJointAtCurrentFrame(joint, {
            pos: [
              Math.round(localDelta[0] * 1000) / 1000,
              Math.round(localDelta[1] * 1000) / 1000,
              Math.round(localDelta[2] * 1000) / 1000,
            ],
          });
        }

        const fkAfter = evaluateFK(st.getLatestPose());
        syncRigMeshesFromFK(sceneRefs.current.rigMeshes, fkAfter);
        if (joint === "HumanoidRootPart") {
          const c = fkAfter.HumanoidRootPart.center;
          pivotProxy.position.set(c[0], c[1], c[2]);
        } else if (desc.parent) {
          const parentAfter = fkAfter[desc.parent];
          const clampedPivot = add3(
            parentAfter.center,
            quatRotateVec3(parentAfter.rotationQuat, add3(desc.p0, st.getLatestPose()[joint].pos))
          );
          pivotProxy.position.set(clampedPivot[0], clampedPivot[1], clampedPivot[2]);
        }
        // Keep accumPos / prevRawPos synced to post-clamp pivot so floor limits never accumulate virtual drift
        if (dragState && dragState.mode === "translate") {
          dragState.accumPos.copy(pivotProxy.position);
          dragState.prevRawPos.copy(pivotProxy.position);
        }
        setDragReadout({
          label: joint,
          detail: `Move ${deltaPos.x >= 0 ? "+" : ""}${deltaPos.x.toFixed(2)}, ${deltaPos.y >= 0 ? "+" : ""}${deltaPos.y.toFixed(2)}, ${deltaPos.z >= 0 ? "+" : ""}${deltaPos.z.toFixed(2)} st`,
          precision: shift,
        });
        return;
      }

      const curRawQuat = pivotProxy.quaternion.clone();
      if (dragState && dragState.mode === "rotate") {
        const invPrev = dragState.prevRawQuat.clone().invert();
        const stepWorld = curRawQuat.clone().multiply(invPrev).normalize();
        if (stepWorld.w < 0) stepWorld.set(-stepWorld.x, -stepWorld.y, -stepWorld.z, -stepWorld.w);
        if (shift) {
          const damped = new THREE.Quaternion();
          damped.slerp(stepWorld, 0.2);
          stepWorld.copy(damped).normalize();
        }
        dragState.prevRawQuat.copy(curRawQuat);
        dragState.accumQuat.premultiply(stepWorld).normalize();
        pivotProxy.quaternion.copy(dragState.accumQuat);
      }

      const pq = dragState?.accumQuat ?? curRawQuat;
      const worldQuat: Quat = [pq.x, pq.y, pq.z, pq.w];
      let localQuat: Quat = worldQuat;
      if (desc.parent) {
        const parentPart = fk[desc.parent];
        localQuat = quatMul(quatConjugate(parentPart.rotationQuat), worldQuat);
      }
      const rawRotDeg = eulerXYZDegFromQuat(localQuat);
      const rotDeg = dragState?.lastLocalRotDeg
        ? unwrapEulerNear(rawRotDeg, dragState.lastLocalRotDeg)
        : rawRotDeg;
      if (dragState) {
        dragState.lastLocalRotDeg = [...rotDeg];
      }
      st.previewJointAtCurrentFrame(
        joint,
        {
          rotDeg: [
            Math.round(rotDeg[0] * 10) / 10,
            Math.round(rotDeg[1] * 10) / 10,
            Math.round(rotDeg[2] * 10) / 10,
          ],
        },
        joint === "Torso" && altHeldRef.current ? { isolateArms: true } : undefined
      );
      const fkAfter = evaluateFK(st.getLatestPose());
      syncRigMeshesFromFK(sceneRefs.current.rigMeshes, fkAfter);
      if (joint === "Torso" && st.floorLock && st.hipPivot) {
        pivotProxy.position.set(fkAfter.Torso.baseWorld[0], fkAfter.Torso.baseWorld[1], fkAfter.Torso.baseWorld[2]);
      }

      let deltaText = `${axisName}`;
      if (dragState) {
        const netQ = dragState.accumQuat.clone().multiply(dragState.startQuat.clone().invert()).normalize();
        if (netQ.w < 0) netQ.set(-netQ.x, -netQ.y, -netQ.z, -netQ.w);
        const angleRad = 2 * Math.acos(Math.min(1, Math.max(-1, netQ.w)));
        const angleDeg = THREE.MathUtils.radToDeg(angleRad);
        const axisVec = new THREE.Vector3(netQ.x, netQ.y, netQ.z);
        const axLen = axisVec.length();
        let sign = 1;
        if (axLen > 1e-4 && (axisName === "X" || axisName === "Y" || axisName === "Z")) {
          axisVec.divideScalar(axLen);
          const refAxis =
            axisName === "X"
              ? new THREE.Vector3(1, 0, 0)
              : axisName === "Y"
                ? new THREE.Vector3(0, 1, 0)
                : new THREE.Vector3(0, 0, 1);
          if (st.gizmoSpace === "local") refAxis.applyQuaternion(dragState.startQuat);
          sign = axisVec.dot(refAxis) >= 0 ? 1 : -1;
        }
        deltaText = `${axisName} ${sign >= 0 ? "+" : "-"}${angleDeg.toFixed(1)}°`;
        if (joint === "Torso" && (altHeldRef.current || st.isolateArms)) {
          deltaText += ` · ${getStrings(st.locale).altArmsHint}`;
        }
      }
      setDragReadout({
        label: joint,
        detail: deltaText,
        precision: shift,
      });
    });

    let lastCancelAt = 0;
    const cancelActiveGizmoDrag = () => {
      if (directLookAtDragRef.current) {
        lastCancelAt = performance.now();
        directLookAtDragRef.current = null;
        setDragReadout(null);
        storeRef.current.cancelTransaction();
        orbit.enabled = true;
        renderer.domElement.style.cursor = "";
        syncRigMeshesFromFK(sceneRefs.current.rigMeshes, evaluateFK(storeRef.current.getLatestPose()));
        setDragEndSeq((n) => n + 1);
        return;
      }
      if (directTrailDragRef.current) {
        lastCancelAt = performance.now();
        directTrailDragRef.current = null;
        setDragReadout(null);
        storeRef.current.cancelTransaction();
        orbit.enabled = true;
        renderer.domElement.style.cursor = "";
        syncRigMeshesFromFK(sceneRefs.current.rigMeshes, evaluateFK(storeRef.current.getLatestPose()));
        setDragEndSeq((n) => n + 1);
        return;
      }
      if (!sceneRefs.current.isDraggingGizmo) return;
      lastCancelAt = performance.now();
      dragCanceledRef.current = true;
      gizmoDragRef.current = null;
      setDragReadout(null);
      storeRef.current.cancelTransaction();
      sceneRefs.current.isDraggingGizmo = false;
      orbit.enabled = true;
      syncRigMeshesFromFK(sceneRefs.current.rigMeshes, evaluateFK(storeRef.current.getLatestPose()));
      setDragEndSeq((n) => n + 1);
      (transform as unknown as { pointerUp: (p: PointerEvent | null) => void }).pointerUp(null);
    };

    const onKeyChange = (e: KeyboardEvent) => {
      shiftHeldRef.current = e.shiftKey;
      altHeldRef.current = e.altKey;
      if (
        e.type === "keydown" &&
        e.key === "Escape" &&
        (sceneRefs.current.isDraggingGizmo || Boolean(directTrailDragRef.current) || Boolean(directLookAtDragRef.current))
      ) {
        e.preventDefault();
        e.stopPropagation();
        cancelActiveGizmoDrag();
      }
    };
    const onWindowBlur = () => {
      shiftHeldRef.current = false;
      altHeldRef.current = false;
    };
    window.addEventListener("keydown", onKeyChange, true);
    window.addEventListener("keyup", onKeyChange, true);
    window.addEventListener("blur", onWindowBlur);

    // Click-to-select + Direct 3D Motion Path Sculpting
    const raycaster = new THREE.Raycaster();
    const planeHitVec = new THREE.Vector3();
    let pointerDownXY: [number, number] | null = null;
    let rightDownXY: [number, number] | null = null;
    const updateHovered = (
      next: JointName | null,
      nextTrail: string | null = null,
      trailInfo: { joint: JointName; frame: number; isKey: boolean } | null = null
    ) => {
      renderer.domElement.style.cursor = nextTrail && !transform.axis ? "grab" : next && !transform.axis ? "pointer" : "";
      if (hoveredJointRef.current !== next) {
        hoveredJointRef.current = next;
        setHoveredJoint(next);
      }
      if (hoveredTrailKeyRef.current !== nextTrail) {
        hoveredTrailKeyRef.current = nextTrail;
        setHoveredTrailKey(nextTrail);
        setHoveredTrailInfo(trailInfo);
      }
    };
    const getNdc = (clientX: number, clientY: number) => {
      const rect = renderer.domElement.getBoundingClientRect();
      return new THREE.Vector2(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        -((clientY - rect.top) / rect.height) * 2 + 1
      );
    };

    const onMouseDownCancel = (e: MouseEvent) => {
      if (
        e.button === 2 &&
        (sceneRefs.current.isDraggingGizmo || Boolean(directTrailDragRef.current) || Boolean(directLookAtDragRef.current))
      ) {
        e.preventDefault();
        e.stopPropagation();
        cancelActiveGizmoDrag();
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      if (e.button === 2) {
        if (
          sceneRefs.current.isDraggingGizmo ||
          Boolean(directTrailDragRef.current) ||
          Boolean(directLookAtDragRef.current)
        ) {
          e.preventDefault();
          e.stopPropagation();
          cancelActiveGizmoDrag();
          rightDownXY = null;
          return;
        }
        rightDownXY = [e.clientX, e.clientY];
        return;
      }
      if (e.button !== 0) return;

      // Priority 0: Direct 1-motion click-and-drag on Head Look-At 3D target reticle
      if (!transform.axis && storeRef.current.headLookAtEnabled) {
        raycaster.setFromCamera(getNdc(e.clientX, e.clientY), camera);
        const lookHits = raycaster.intersectObject(lookAtVisual.hitTarget, false);
        if (lookHits.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          const camNormal = camera.getWorldDirection(new THREE.Vector3()).negate();
          const worldPos = lookAtVisual.targetGroup.position.clone();
          const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(camNormal, worldPos);
          directLookAtDragRef.current = {
            plane,
            prevHit: worldPos.clone(),
            accumWorld: worldPos.clone(),
            downXY: [e.clientX, e.clientY],
            moved: false,
          };
          orbit.enabled = false;
          renderer.domElement.style.cursor = "grabbing";
          setActiveTrailNode(null);
          storeRef.current.beginTransaction("Move Head Look-At Target");
          return;
        }
      }

      // Priority 1: Direct click-and-drag on any 3D Motion Path node (never hijack active node's TransformControls axes)
      if (!transform.axis && storeRef.current.overlays.trails && sceneRefs.current.trailNodeMeshes.length > 0) {
        raycaster.setFromCamera(getNdc(e.clientX, e.clientY), camera);
        const trailHits = raycaster.intersectObjects(sceneRefs.current.trailNodeMeshes, false);
        if (trailHits.length > 0) {
          const hitObj = trailHits[0].object;
          const info = hitObj.userData.trailNode as { joint: JointName; frame: number; isKey: boolean } | undefined;
          const isCurrentActiveNode =
            Boolean(activeTrailNodeRef.current) &&
            info?.joint === activeTrailNodeRef.current?.joint &&
            info?.frame === activeTrailNodeRef.current?.frame;
          if (info && !isCurrentActiveNode) {
            e.preventDefault();
            e.stopPropagation();
            const camNormal = camera.getWorldDirection(new THREE.Vector3()).negate();
            const worldPos = hitObj.position.clone();
            const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(camNormal, worldPos);
            directTrailDragRef.current = {
              joint: info.joint,
              frame: info.frame,
              plane,
              prevHit: worldPos.clone(),
              accumWorld: worldPos.clone(),
              downXY: [e.clientX, e.clientY],
              moved: false,
            };
            orbit.enabled = false;
            renderer.domElement.style.cursor = "grabbing";
            storeRef.current.setSelectedJoint(info.joint);
            storeRef.current.setFrame(info.frame);
            storeRef.current.beginTransaction(`Sculpt Path ${info.joint} @ f${info.frame}`);
            return;
          }
        }
      }

      pointerDownXY = [e.clientX, e.clientY];
    };
    const onContextMenu = (e: MouseEvent) => {
      if (
        sceneRefs.current.isDraggingGizmo ||
        Boolean(directTrailDragRef.current) ||
        Boolean(directLookAtDragRef.current) ||
        performance.now() - lastCancelAt < 400
      ) {
        e.preventDefault();
        e.stopPropagation();
        rightDownXY = null;
        return;
      }
      const movedRight = rightDownXY ? Math.hypot(e.clientX - rightDownXY[0], e.clientY - rightDownXY[1]) : 0;
      rightDownXY = null;
      const targetNode = e.target as Node | null;
      const insideCanvas = targetNode !== null && renderer.domElement.contains(targetNode);
      if (
        insideCanvas &&
        movedRight < 5 &&
        storeRef.current.overlays.trails &&
        sceneRefs.current.trailNodeMeshes.length > 0
      ) {
        raycaster.setFromCamera(getNdc(e.clientX, e.clientY), camera);
        const trailHits = raycaster.intersectObjects(sceneRefs.current.trailNodeMeshes, false);
        if (trailHits.length > 0) {
          const info = trailHits[0].object.userData.trailNode as
            | { joint: JointName; frame: number; isKey: boolean }
            | undefined;
          if (info?.isKey) {
            e.preventDefault();
            e.stopPropagation();
            if (
              activeTrailNodeRef.current?.joint === info.joint &&
              activeTrailNodeRef.current?.frame === info.frame
            ) {
              setActiveTrailNode(null);
            }
            setHoveredTrailKey(null);
            setHoveredTrailInfo(null);
            storeRef.current.deleteKeyframeAt(info.joint, info.frame);
          }
        }
      }
    };
    window.addEventListener("mousedown", onMouseDownCancel, true);
    window.addEventListener("contextmenu", onContextMenu, true);

    const onWindowTrailMove = (e: PointerEvent) => {
      const lookDrag = directLookAtDragRef.current;
      if (lookDrag) {
        if (Math.hypot(e.clientX - lookDrag.downXY[0], e.clientY - lookDrag.downXY[1]) > 4) {
          lookDrag.moved = true;
        }
        raycaster.setFromCamera(getNdc(e.clientX, e.clientY), camera);
        if (!raycaster.ray.intersectPlane(lookDrag.plane, planeHitVec)) return;
        const scale = shiftHeldRef.current ? 0.25 : 1.0;
        const step = planeHitVec.clone().sub(lookDrag.prevHit).multiplyScalar(scale);
        lookDrag.prevHit.copy(planeHitVec);
        lookDrag.accumWorld.add(step);

        const targetVec: Vec3 = [
          Math.round(lookDrag.accumWorld.x * 100) / 100,
          Math.round(lookDrag.accumWorld.y * 100) / 100,
          Math.round(lookDrag.accumWorld.z * 100) / 100,
        ];
        const st = storeRef.current;
        st.updateHeadLookAtTarget(targetVec, true);
        const fkAfter = evaluateFK(st.getLatestPose());
        syncRigMeshesFromFK(sceneRefs.current.rigMeshes, fkAfter);
        lookAtTargetGroup.position.set(targetVec[0], targetVec[1], targetVec[2]);
        const headEye = getNeckEyeOrigin(fkAfter.Torso);
        const linePos = sightLine.geometry.attributes.position as THREE.BufferAttribute;
        linePos.setXYZ(0, headEye[0], headEye[1], headEye[2]);
        linePos.setXYZ(1, targetVec[0], targetVec[1], targetVec[2]);
        linePos.needsUpdate = true;
        setDragReadout({
          label: getStrings(st.locale).lookAtTargetReadout,
          detail: `(${targetVec[0].toFixed(1)}, ${targetVec[1].toFixed(1)}, ${targetVec[2].toFixed(1)})`,
          precision: shiftHeldRef.current,
        });
        return;
      }

      const drag = directTrailDragRef.current;
      if (!drag) return;
      if (Math.hypot(e.clientX - drag.downXY[0], e.clientY - drag.downXY[1]) > 4) {
        drag.moved = true;
      }
      raycaster.setFromCamera(getNdc(e.clientX, e.clientY), camera);
      if (!raycaster.ray.intersectPlane(drag.plane, planeHitVec)) return;
      const scale = shiftHeldRef.current ? 0.25 : 1.0;
      const step = planeHitVec.clone().sub(drag.prevHit).multiplyScalar(scale);
      drag.prevHit.copy(planeHitVec);
      drag.accumWorld.add(step);

      const targetVec: Vec3 = [
        Math.round(drag.accumWorld.x * 1000) / 1000,
        Math.round(drag.accumWorld.y * 1000) / 1000,
        Math.round(drag.accumWorld.z * 1000) / 1000,
      ];
      storeRef.current.previewTrajectoryNode(drag.joint, drag.frame, targetVec, true);
      syncRigMeshesFromFK(sceneRefs.current.rigMeshes, evaluateFK(storeRef.current.getLatestPose()));
      setDragReadout({
        label: `Arco 3D · ${drag.joint} f${drag.frame}`,
        detail: `(${targetVec[0].toFixed(2)}, ${targetVec[1].toFixed(2)}, ${targetVec[2].toFixed(2)}) · ±${storeRef.current.trailFalloff}f`,
        precision: shiftHeldRef.current,
      });
    };

    const onWindowTrailUp = () => {
      const lookDrag = directLookAtDragRef.current;
      if (lookDrag) {
        directLookAtDragRef.current = null;
        orbit.enabled = true;
        renderer.domElement.style.cursor = "";
        setDragReadout(null);
        if (lookDrag.moved) {
          storeRef.current.commitTransaction();
          setActiveLookAtGizmo(true);
          setDragEndSeq((n) => n + 1);
        } else {
          storeRef.current.cancelTransaction();
          setActiveLookAtGizmo(true);
        }
        return;
      }

      const drag = directTrailDragRef.current;
      if (!drag) return;
      directTrailDragRef.current = null;
      orbit.enabled = true;
      renderer.domElement.style.cursor = "";
      setDragReadout(null);
      if (drag.moved) {
        storeRef.current.commitTransaction();
        setActiveTrailNode({ joint: drag.joint, frame: drag.frame });
        setDragEndSeq((n) => n + 1);
      } else {
        storeRef.current.cancelTransaction();
        setActiveTrailNode({ joint: drag.joint, frame: drag.frame });
      }
    };
    window.addEventListener("pointermove", onWindowTrailMove);
    window.addEventListener("pointerup", onWindowTrailUp);

    const setLookAtHoverStyle = (hovered: boolean) => {
      lookAtVisual.targetGroup.scale.setScalar(hovered ? 1.18 : 1.0);
      lookAtVisual.mat.color.setHex(hovered ? 0x7ae7ff : 0x38d9ff);
    };

    const setShoulderHoverStyle = (hovered: boolean) => {
      const isActive = storeRef.current.torsoControlPart === "shoulders";
      shoulderBar.mat.opacity = isActive ? 0.92 : hovered ? 0.85 : 0.42;
    };

    const onPointerMove = (e: PointerEvent) => {
      if (directTrailDragRef.current || directLookAtDragRef.current) return;
      if (sceneRefs.current.isDraggingGizmo || e.buttons !== 0 || transform.axis) {
        setLookAtHoverStyle(false);
        setShoulderHoverStyle(false);
        updateHovered(null, null);
        return;
      }
      raycaster.setFromCamera(getNdc(e.clientX, e.clientY), camera);
      if (storeRef.current.headLookAtEnabled) {
        const lookHits = raycaster.intersectObject(lookAtVisual.hitTarget, false);
        if (lookHits.length > 0) {
          setLookAtHoverStyle(true);
          setShoulderHoverStyle(false);
          updateHovered(null, null);
          renderer.domElement.style.cursor = "grab";
          return;
        }
      }
      setLookAtHoverStyle(false);

      if (storeRef.current.selectedJoint === "Torso") {
        const shHits = raycaster.intersectObjects(shoulderBar.hitTargets, false);
        if (shHits.length > 0) {
          setShoulderHoverStyle(true);
          updateHovered("Torso", null);
          renderer.domElement.style.cursor = "pointer";
          return;
        }
      }
      setShoulderHoverStyle(false);

      if (storeRef.current.overlays.trails && sceneRefs.current.trailNodeMeshes.length > 0) {
        const trailHits = raycaster.intersectObjects(sceneRefs.current.trailNodeMeshes, false);
        if (trailHits.length > 0) {
          const info = trailHits[0].object.userData.trailNode as
            | { joint: JointName; frame: number; isKey: boolean }
            | undefined;
          if (info) {
            updateHovered(null, `${info.joint}:${info.frame}`, info);
            return;
          }
        }
      }
      if (storeRef.current.overlays.bones && sceneRefs.current.rigBones) {
        const boneHits = raycaster.intersectObjects(sceneRefs.current.rigBones.pickTargets, false);
        if (boneHits.length > 0) {
          const bName = boneHits[0].object.userData.jointName as JointName | undefined;
          if (bName) {
            updateHovered(bName, null);
            return;
          }
        }
      }
      const meshesMove = Object.values(sceneRefs.current.rigMeshes).filter(Boolean) as THREE.Mesh[];
      const hitsMove = raycaster.intersectObjects(meshesMove, false);
      const hitName = hitsMove.length > 0 ? ((hitsMove[0].object.userData.jointName as JointName | undefined) ?? null) : null;
      updateHovered(hitName, null);
    };
    const onPointerLeave = () => {
      setLookAtHoverStyle(false);
      setShoulderHoverStyle(false);
      updateHovered(null, null);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (
        !pointerDownXY ||
        e.button !== 0 ||
        sceneRefs.current.isDraggingGizmo ||
        directTrailDragRef.current ||
        directLookAtDragRef.current
      ) {
        return;
      }
      const moved = Math.hypot(e.clientX - pointerDownXY[0], e.clientY - pointerDownXY[1]);
      pointerDownXY = null;
      if (moved > 4) return;
      raycaster.setFromCamera(getNdc(e.clientX, e.clientY), camera);
      if (storeRef.current.headLookAtEnabled) {
        const lookHits = raycaster.intersectObject(lookAtVisual.hitTarget, false);
        if (lookHits.length > 0) {
          setActiveTrailNode(null);
          setActiveLookAtGizmo(true);
          return;
        }
      }
      if (storeRef.current.selectedJoint === "Torso") {
        const shHits = raycaster.intersectObjects(shoulderBar.hitTargets, false);
        if (shHits.length > 0) {
          setActiveTrailNode(null);
          setActiveLookAtGizmo(false);
          storeRef.current.setTorsoControlPart("shoulders");
          return;
        }
      }
      if (storeRef.current.overlays.bones && sceneRefs.current.rigBones) {
        const boneHits = raycaster.intersectObjects(sceneRefs.current.rigBones.pickTargets, false);
        if (boneHits.length > 0) {
          const bName = boneHits[0].object.userData.jointName as JointName | undefined;
          if (bName) {
            setActiveTrailNode(null);
            setActiveLookAtGizmo(false);
            if (bName === "Torso" && storeRef.current.torsoControlPart === "shoulders") {
              storeRef.current.setTorsoControlPart("torso");
            }
            storeRef.current.setSelectedJoint(bName);
            return;
          }
        }
      }
      const meshesUp = Object.values(sceneRefs.current.rigMeshes).filter(Boolean) as THREE.Mesh[];
      const hitsUp = raycaster.intersectObjects(meshesUp, false);
      if (hitsUp.length > 0) {
        const hitName = hitsUp[0].object.userData.jointName as JointName | undefined;
        if (hitName) {
          setActiveTrailNode(null);
          setActiveLookAtGizmo(false);
          if (hitName === "Torso" && storeRef.current.torsoControlPart === "shoulders") {
            storeRef.current.setTorsoControlPart("torso");
          }
          storeRef.current.setSelectedJoint(hitName);
        }
      }
    };
    renderer.domElement.addEventListener("pointerdown", onPointerDown, true);
    renderer.domElement.addEventListener("contextmenu", onContextMenu, true);
    renderer.domElement.addEventListener("pointermove", onPointerMove);
    renderer.domElement.addEventListener("pointerleave", onPointerLeave);
    renderer.domElement.addEventListener("pointerup", onPointerUp);

    // Load R6 Pro GLB with fallback procedural R6 blocks
    const setupBodyPart = (obj: THREE.Mesh, cleanName: JointName) => {
      const baseColor =
        cleanName === "Torso"
          ? 0x2b303a
          : cleanName === "Left Leg" || cleanName === "Right Leg"
            ? 0x1f232b
            : 0xdce0e7;
      const mat = new THREE.MeshPhysicalMaterial({
        color: baseColor,
        roughness: 0.44,
        metalness: 0.06,
        clearcoat: 0.08,
        clearcoatRoughness: 0.35,
      });
      obj.material = mat;
      obj.castShadow = true;
      obj.receiveShadow = true;
      obj.userData.jointName = cleanName;
      rigRoot.add(obj);

      if (cleanName === "Head" && !obj.getObjectByName("MinimalEyes")) {
        const eyeGroup = new THREE.Group();
        eyeGroup.name = "MinimalEyes";
        const eyeMat = new THREE.MeshPhysicalMaterial({ color: 0x16181e, roughness: 0.28, clearcoat: 0.25 });
        const eyeGeo = new THREE.CapsuleGeometry(0.052, 0.085, 6, 12);
        const leftEye = new THREE.Mesh(eyeGeo, eyeMat);
        leftEye.scale.set(0.92, 1.0, 0.32);
        leftEye.position.set(-0.165, 0.045, -0.582);
        const rightEye = new THREE.Mesh(eyeGeo, eyeMat);
        rightEye.scale.set(0.92, 1.0, 0.32);
        rightEye.position.set(0.165, 0.045, -0.582);
        eyeGroup.add(leftEye, rightEye);
        obj.add(eyeGroup);
      }

      sceneRefs.current.rigMeshes[cleanName] = obj;
      sceneRefs.current.materials[cleanName] = mat;

      const sharedEdgeGeo = new THREE.EdgesGeometry(obj.geometry, 24);
      compareRigs.forEach((slot, idx) => {
        const isPrev = idx === 0;
        const solidColor =
          cleanName === "Torso"
            ? isPrev
              ? 0x36526b
              : 0x6a3d47
            : isPrev
              ? 0x5c84a8
              : 0x995e6a;
        const solidMat = new THREE.MeshStandardMaterial({
          color: solidColor,
          roughness: 0.72,
          metalness: 0.05,
        });
        const solidMesh = new THREE.Mesh(obj.geometry, solidMat);
        solidMesh.castShadow = true;
        solidMesh.receiveShadow = true;
        solidMesh.userData.jointName = cleanName;
        slot.solids.add(solidMesh);

        const edgeLine = new THREE.LineSegments(sharedEdgeGeo, slot.edgeMat);
        edgeLine.userData.jointName = cleanName;
        slot.edges.add(edgeLine);
      });
      const cmpMesh = new THREE.Mesh(
        obj.geometry,
        new THREE.MeshBasicMaterial({ color: 0x30d158, transparent: true, opacity: 0.24, depthWrite: false })
      );
      cmpMesh.userData.jointName = cleanName;
      compareGhostGroup.add(cmpMesh);
    };

    new GLTFLoader().load(
      "/models/r6-pro.glb",
      (gltf) => {
        if (disposed) {
          gltf.scene.traverse((obj) => {
            if (obj instanceof THREE.Mesh) {
              obj.geometry?.dispose();
              const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
              for (const m of mats) m?.dispose?.();
            }
          });
          return;
        }
        const loadedMeshes: THREE.Mesh[] = [];
        gltf.scene.traverse((obj) => {
          if (obj instanceof THREE.Mesh) loadedMeshes.push(obj);
        });
        for (const obj of loadedMeshes) {
          const cleanName = obj.name.replace(/\.\d+$/, "").replace(/_/g, " ").replace(/ Mesh$/, "") as JointName;
          if (!BODY_MESH_NAMES.includes(cleanName)) continue;
          setupBodyPart(obj, cleanName);
        }
        sceneRefs.current.rigLoaded = true;
        setGlbReadySeq((n) => n + 1);
        syncRigMeshesFromFK(sceneRefs.current.rigMeshes, evaluateFK(storeRef.current.currentPose));
      },
      undefined,
      () => {
        if (disposed) return;
        const dims: Record<string, [number, number, number]> = {
          Head: [1.15, 1.15, 1.15],
          Torso: [2, 2, 1],
          "Left Arm": [1, 2, 1],
          "Right Arm": [1, 2, 1],
          "Left Leg": [1, 2, 1],
          "Right Leg": [1, 2, 1],
        };
        for (const cleanName of BODY_MESH_NAMES) {
          const d = dims[cleanName] ?? [1, 2, 1];
          const obj = new THREE.Mesh(
            new THREE.BoxGeometry(d[0], d[1], d[2]),
            new THREE.MeshPhysicalMaterial()
          );
          setupBodyPart(obj, cleanName);
        }
        sceneRefs.current.rigLoaded = true;
        setGlbReadySeq((n) => n + 1);
        syncRigMeshesFromFK(sceneRefs.current.rigMeshes, evaluateFK(storeRef.current.currentPose));
      }
    );

    const onResize = () => {
      if (!container) return;
      camera.aspect = Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight);
      camera.updateProjectionMatrix();
      renderer.setSize(container.clientWidth, container.clientHeight);
    };
    const ro = new ResizeObserver(onResize);
    ro.observe(container);

    // Contact-sheet snapshot API (4 camera views x N frames)
    window.__RENDER_SNAPSHOT_STRIP__ = async (clip: StudioClip, frames: number[]) => {
      const safeFrames = frames.length > 0 ? frames : [0];
      const tileW = 320;
      const tileH = 240;
      const outCanvas = document.createElement("canvas");
      outCanvas.width = tileW * 4;
      outCanvas.height = tileH * safeFrames.length;
      const ctx = outCanvas.getContext("2d")!;

      const prevRatio = renderer.getPixelRatio();
      const prevCamPos = camera.position.clone();
      const prevCamFov = camera.fov;
      const prevTarget = orbit.target.clone();
      const prevAspect = camera.aspect;
      const prevBg = scene.background;
      const prevGrid = gridMesh.visible;
      const prevTransformVis = transform.getHelper().visible;
      const prevTrailVis = trailGroup.visible;
      const prevGhosts = compareRigs.map((c) => c.root.visible);
      const prevRings = compareRigs.map((c) => c.ring.visible);
      const prevCompareVis = compareGhostGroup.visible;
      const prevShoulderVis = shoulderGroup.visible;
      const prevLookAtVis = lookAtGroup.visible;
      const prevComVis = comGroup.visible;
      const prevPinLVis = pinLeftMesh.visible;
      const prevPinRVis = pinRightMesh.visible;
      const prevBonesVis = rigBones.group.visible;

      transform.getHelper().visible = false;
      trailGroup.visible = false;
      compareGhostGroup.visible = false;
      shoulderGroup.visible = false;
      lookAtGroup.visible = false;
      comGroup.visible = false;
      pinLeftMesh.visible = false;
      pinRightMesh.visible = false;
      rigBones.group.visible = false;
      compareRigs.forEach((c) => {
        c.root.visible = false;
        c.ring.visible = false;
      });
      renderer.setPixelRatio(1);
      renderer.setSize(tileW, tileH, false);
      camera.aspect = tileW / tileH;
      camera.fov = BASE_CAMERA_FOV;
      camera.updateProjectionMatrix();

      const views: Array<{ label: string; pos: Vec3 }> = [
        { label: "3/4", pos: [5.8, 4.4, -7.4] },
        { label: "Front", pos: [0, 3.0, -8.8] },
        { label: "Side", pos: [8.8, 3.0, 0] },
        { label: "Top", pos: [0, 11.5, 0.001] },
      ];
      ctx.font = "600 12px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textBaseline = "middle";

      const propRoots = syncPropsToScene(clip.props ?? [], storeRef.current.customGlbUrls);

      for (let row = 0; row < safeFrames.length; row++) {
        const f = safeFrames[row];
        const fkFrame = evaluateFK(evaluateClipPose(clip, f));
        syncRigMeshesFromFK(sceneRefs.current.rigMeshes, fkFrame);
        const tc = fkFrame.Torso.center;
        const focusX = tc[0] * 0.85;
        const focusY = Math.max(2.55, tc[1] - 0.35);
        const focusZ = tc[2] * 0.85;
        scene.background = null;
        gridMesh.visible = true;
        applyRigMaterials(
          sceneRefs.current.rigMeshes,
          sceneRefs.current.materials,
          storeRef.current.skin,
          storeRef.current.selectedJoint,
          null,
          propRoots,
          false
        );

        for (let col = 0; col < views.length; col++) {
          const v = views[col];
          camera.position.set(v.pos[0] + focusX, v.pos[1] + (focusY - 2.55), v.pos[2] + focusZ);
          camera.lookAt(focusX, focusY, focusZ);
          renderer.render(scene, camera);

          const x = col * tileW;
          const y = row * tileH;
          ctx.fillStyle = "#12151d";
          ctx.fillRect(x, y, tileW, tileH);
          ctx.drawImage(renderer.domElement, x, y, tileW, tileH);

          ctx.strokeStyle = "#242936";
          ctx.lineWidth = 1;
          ctx.strokeRect(x + 0.5, y + 0.5, tileW - 1, tileH - 1);

          const tag = `f${f} · ${v.label}`;
          const tw = ctx.measureText(tag).width + 14;
          ctx.fillStyle = "rgba(18, 21, 29, 0.82)";
          ctx.fillRect(x + 8, y + 8, tw, 20);
          ctx.fillStyle = "#ECEEF2";
          ctx.fillText(tag, x + 15, y + 18);
        }
      }

      // Restore stage state
      scene.background = prevBg;
      renderer.setPixelRatio(prevRatio);
      camera.aspect = prevAspect;
      camera.fov = prevCamFov;
      camera.position.copy(prevCamPos);
      camera.updateProjectionMatrix();
      orbit.target.copy(prevTarget);
      orbit.update();
      onResize();
      gridMesh.visible = prevGrid;
      transform.getHelper().visible = prevTransformVis;
      trailGroup.visible = prevTrailVis;
      compareGhostGroup.visible = prevCompareVis;
      shoulderGroup.visible = prevShoulderVis;
      lookAtGroup.visible = prevLookAtVis;
      comGroup.visible = prevComVis;
      pinLeftMesh.visible = prevPinLVis;
      pinRightMesh.visible = prevPinRVis;
      rigBones.group.visible = prevBonesVis;
      compareRigs.forEach((c, idx) => {
        c.root.visible = prevGhosts[idx];
        c.ring.visible = prevRings[idx];
      });
      return outCanvas.toDataURL("image/png");
    };

    let raf = 0;
    const tmpViewDir = new THREE.Vector3();
    const tmpAxisVec = new THREE.Vector3();
    const axisBases: Record<"X" | "Y" | "Z", THREE.Vector3> = {
      X: new THREE.Vector3(1, 0, 0),
      Y: new THREE.Vector3(0, 1, 0),
      Z: new THREE.Vector3(0, 0, 1),
    };
    const helperRoot = transform.getHelper();
    const animate = () => {
      const glide = camGlideRef.current;
      if (glide) {
        const t = Math.min(1, (performance.now() - glide.startedAt) / glide.durationMs);
        const ease = 1 - Math.pow(1 - t, 3);
        camera.position.lerpVectors(glide.startPos, glide.endPos, ease);
        orbit.target.lerpVectors(glide.startTarget, glide.endTarget, ease);
        if (t >= 1) camGlideRef.current = null;
      }
      if (helperRoot.visible) {
        const refObj = transform.object ?? pivotProxy;
        tmpViewDir.copy(camera.position).sub(refObj.position).normalize();
        const mode = transform.getMode();
        const space = transform.space;
        const activeAxis = transform.axis;
        helperRoot.traverse((child) => {
          if (child.name !== "X" && child.name !== "Y" && child.name !== "Z") return;
          const mesh = child as THREE.Mesh;
          const mat = mesh.material;
          if (!(mat instanceof THREE.Material) || !mat.transparent) return;
          if (mat.userData.baseOpacity === undefined) mat.userData.baseOpacity = mat.opacity;
          const baseOp: number = mat.userData.baseOpacity;
          if (baseOp <= 0.05) return;
          if (sceneRefs.current.isDraggingGizmo && activeAxis?.includes(child.name)) {
            mat.opacity = baseOp;
            return;
          }
          tmpAxisVec.copy(axisBases[child.name]);
          if (space === "local") tmpAxisVec.applyQuaternion(refObj.quaternion);
          const dot = Math.abs(tmpAxisVec.dot(tmpViewDir));
          const fade =
            mode === "rotate"
              ? dot < 0.16
                ? 0.25 + (dot / 0.16) * 0.75
                : 1
              : dot > 0.9
                ? Math.max(0.25, 1 - (dot - 0.9) / 0.1)
                : 1;
          mat.opacity = baseOp * fade;
        });
      }
      orbit.update();
      renderer.render(scene, camera);
      raf = requestAnimationFrame(animate);
    };
    raf = requestAnimationFrame(animate);

    return () => {
      disposed = true;
      delete window.__RENDER_SNAPSHOT_STRIP__;
      cancelAnimationFrame(raf);
      ro.disconnect();
      for (const entry of propEntriesRef.current.values()) {
        entry.group.parent?.remove(entry.group);
        disposeObject3DGroup(entry.group);
      }
      propEntriesRef.current.clear();
      disposeObject3DGroup(rigRoot);
      disposeObject3DGroup(worldPropsGroup);
      clearTrailGroup(trailGroup, trailSharedGeos.all);
      for (const geo of trailSharedGeos.all) geo.dispose();
      trailSharedGeos.all.clear();
      sceneRefs.current.trailSharedGeos = undefined;
      sceneRefs.current.trailNodeMeshes = [];
      lastTrailClipRef.current = null;
      lastTrailMetaRef.current = "";
      disposeObject3DGroup(compareGhostGroup);
      disposeObject3DGroup(shoulderGroup);
      disposeObject3DGroup(lookAtGroup);
      disposeObject3DGroup(comGroup);
      disposeRigBoneSkeleton(rigBones);
      pinHandGeo.dispose();
      pinHandMat.dispose();
      compareRigs.forEach((c) => {
        disposeObject3DGroup(c.root);
        c.ring.geometry.dispose();
        (c.ring.material as THREE.Material).dispose();
        c.edgeMat.dispose();
      });
      sceneRefs.current.compareRigs = [];
      sceneRefs.current.rigMeshes = {};
      sceneRefs.current.materials = {};
      sceneRefs.current.rigLoaded = false;
      window.removeEventListener("keydown", onKeyChange, true);
      window.removeEventListener("keyup", onKeyChange, true);
      window.removeEventListener("blur", onWindowBlur);
      window.removeEventListener("mousedown", onMouseDownCancel, true);
      window.removeEventListener("contextmenu", onContextMenu, true);
      window.removeEventListener("pointermove", onWindowTrailMove);
      window.removeEventListener("pointerup", onWindowTrailUp);
      renderer.domElement.removeEventListener("pointerdown", onPointerDown, true);
      renderer.domElement.removeEventListener("contextmenu", onContextMenu, true);
      renderer.domElement.removeEventListener("pointermove", onPointerMove);
      renderer.domElement.removeEventListener("pointerleave", onPointerLeave);
      renderer.domElement.removeEventListener("pointerup", onPointerUp);
      orbit.removeEventListener("end", onOrbitEnd);
      orbit.dispose();
      transform.dispose();
      renderer.dispose();
      faceTex.dispose();
      gridMat.map?.dispose();
      gridMat.dispose();
      renderer.domElement.remove();
    };
  }, []);

  // Synchronize rig, props, ghosts & speed-colored motion paths
  useEffect(() => {
    const refs = sceneRefs.current;
    const fk = store.currentFK;
    syncRigMeshesFromFK(refs.rigMeshes, fk);
    for (const partName of BODY_MESH_NAMES) {
      const m = refs.rigMeshes[partName];
      if (m) m.visible = !store.hiddenJoints[partName];
    }

    if (refs.scene) {
      refs.scene.background = null;
    }

    const propRoots = syncPropsToScene(store.activeProps, store.customGlbUrls);

    applyRigMaterials(
      refs.rigMeshes,
      refs.materials,
      store.skin,
      store.selectedJoint,
      hoveredJoint,
      propRoots,
      store.overlays.xrayRig && !isSnapshotRoute()
    );

    if (refs.rigBones) {
      const showBones = store.overlays.bones && !isSnapshotRoute();
      refs.rigBones.group.visible = showBones;
      if (showBones) {
        syncRigBoneSkeletonFromFK(refs.rigBones, fk, store.currentPose, store.selectedJoint, hoveredJoint);
      }
    }

    const useLookAtGizmo = Boolean(activeLookAtGizmo && store.headLookAtEnabled && refs.lookAtProxy);
    const trailNodeStillExists = Boolean(
      activeTrailNode &&
        (store.clip.tracks[activeTrailNode.joint] ?? []).some((k) => k.frame === activeTrailNode.frame)
    );
    const useTrailGizmo = Boolean(!useLookAtGizmo && trailNodeStillExists && store.overlays.trails && refs.trailProxy);
    const isSelectedLocked = Boolean(store.lockedJoints[store.selectedJoint]);
    if (refs.transform && !refs.isDraggingGizmo) {
      const isSnap = isSnapshotRoute();
      const hideFkGizmo = !useLookAtGizmo && !useTrailGizmo && isSelectedLocked;
      refs.transform.getHelper().visible = !isSnap && !hideFkGizmo;

      if (useLookAtGizmo && refs.lookAtProxy) {
        const lt = store.headLookAtTarget;
        refs.lookAtProxy.position.set(lt[0], lt[1], lt[2]);
        refs.lookAtProxy.quaternion.identity();
        if (refs.transform.object !== refs.lookAtProxy) refs.transform.attach(refs.lookAtProxy);
        refs.transform.setMode("translate");
        refs.transform.setSpace("world");
      } else if (useTrailGizmo && refs.trailProxy && activeTrailNode) {
        const fkNode = evaluateFK(evaluateClipPose(store.clip, activeTrailNode.frame));
        const pt =
          activeTrailNode.joint === "Torso" || activeTrailNode.joint === "HumanoidRootPart"
            ? fkNode[activeTrailNode.joint].center
            : fkNode[activeTrailNode.joint].tipWorld;
        refs.trailProxy.position.set(pt[0], pt[1], pt[2]);
        refs.trailProxy.quaternion.identity();
        if (refs.transform.object !== refs.trailProxy) refs.transform.attach(refs.trailProxy);
        refs.transform.setMode("translate");
        refs.transform.setSpace("world");
      } else if (refs.pivotProxy) {
        if (refs.transform.object !== refs.pivotProxy) refs.transform.attach(refs.pivotProxy);
        const joint = store.selectedJoint;
        const desc = R6_JOINTS[joint];
        const part = fk[joint];
        const isShouldersMode = joint === "Torso" && store.torsoControlPart === "shoulders";
        if (joint === "HumanoidRootPart") {
          refs.pivotProxy.position.set(part.center[0], part.center[1], part.center[2]);
        } else if (isShouldersMode) {
          const shPos = add3(part.center, quatRotateVec3(part.rotationQuat, [0, 0.72, 0]));
          refs.pivotProxy.position.set(shPos[0], shPos[1], shPos[2]);
        } else if (joint === "Torso" && store.gizmoMode === "rotate" && store.floorLock && store.hipPivot) {
          refs.pivotProxy.position.set(part.baseWorld[0], part.baseWorld[1], part.baseWorld[2]);
        } else {
          const parentPart = fk[desc.parent!];
          const anchor = add3(
            parentPart.center,
            quatRotateVec3(parentPart.rotationQuat, add3(desc.p0, store.currentPose[joint].pos))
          );
          refs.pivotProxy.position.set(anchor[0], anchor[1], anchor[2]);
        }
        refs.pivotProxy.quaternion.set(
          part.rotationQuat[0],
          part.rotationQuat[1],
          part.rotationQuat[2],
          part.rotationQuat[3]
        );
        refs.transform.setMode(isShouldersMode ? "rotate" : store.gizmoMode);
        refs.transform.setSpace(isShouldersMode ? "local" : store.gizmoSpace);
      }
    }

    // Sync 3D Shoulder Bar, Head Look-At Reticle, Pinned Hand Rings, and Center of Mass Floor Dot
    if (refs.shoulderBar && !refs.isDraggingGizmo) {
      const showBar = store.selectedJoint === "Torso" && !isSnapshotRoute();
      refs.shoulderBar.group.visible = showBar;
      if (showBar) {
        const shPos = add3(fk.Torso.center, quatRotateVec3(fk.Torso.rotationQuat, [0, 0.72, 0]));
        refs.shoulderBar.group.position.set(shPos[0], shPos[1], shPos[2]);
        refs.shoulderBar.group.quaternion.set(
          fk.Torso.rotationQuat[0],
          fk.Torso.rotationQuat[1],
          fk.Torso.rotationQuat[2],
          fk.Torso.rotationQuat[3]
        );
        refs.shoulderBar.mat.opacity = store.torsoControlPart === "shoulders" ? 0.92 : 0.42;
      }
    }
    if (refs.lookAtVisual && !refs.isDraggingGizmo && !directLookAtDragRef.current) {
      const showLook = store.headLookAtEnabled && !isSnapshotRoute();
      refs.lookAtVisual.group.visible = showLook;
      if (showLook) {
        const lt = store.headLookAtTarget;
        const headEye = getNeckEyeOrigin(fk.Torso);
        refs.lookAtVisual.targetGroup.position.set(lt[0], lt[1], lt[2]);
        const posAttr = refs.lookAtVisual.sightLine.geometry.attributes.position as THREE.BufferAttribute;
        posAttr.setXYZ(0, headEye[0], headEye[1], headEye[2]);
        posAttr.setXYZ(1, lt[0], lt[1], lt[2]);
        posAttr.needsUpdate = true;
      }
    }
    if (refs.pinHandRings) {
      const lTip = fk["Left Arm"].tipWorld;
      const rTip = fk["Right Arm"].tipWorld;
      refs.pinHandRings.left.visible = store.pinLeftHand && !isSnapshotRoute();
      refs.pinHandRings.right.visible = store.pinRightHand && !isSnapshotRoute();
      refs.pinHandRings.left.position.set(lTip[0], Math.max(0.014, lTip[1]), lTip[2]);
      refs.pinHandRings.right.position.set(rTip[0], Math.max(0.014, rTip[1]), rTip[2]);
    }
    if (refs.comVisual) {
      const showCom = store.overlays.com && !isSnapshotRoute();
      refs.comVisual.group.visible = showCom;
      if (showCom) {
        const rep = computeCenterOfMass(fk);
        const colHex =
          rep.balanceStatus === "overextended"
            ? 0xff6b74
            : rep.balanceStatus === "dynamic_lean"
              ? 0xe0b454
              : 0x52c168;
        refs.comVisual.discMat.color.setHex(colHex);
        refs.comVisual.ringMat.color.setHex(colHex);
        refs.comVisual.lineMat.color.setHex(colHex);
        refs.comVisual.group.position.set(rep.com[0], 0.012, rep.com[2]);
        const pAttr = refs.comVisual.plumbLine.geometry.attributes.position as THREE.BufferAttribute;
        pAttr.setXYZ(0, 0, 0, 0);
        pAttr.setXYZ(1, 0, Math.max(0.2, rep.com[1]), 0);
        pAttr.needsUpdate = true;
      }
    }

    if (refs.gridMesh) refs.gridMesh.visible = store.overlays.grid;

    // Keyframe Pose Comparator (Side-by-side shaded figures OR razor-sharp 3D Contour edges)
    const adjCompare = findAdjacentClipKeyframes(store.clip, store.frame);
    const compareFrames: [number | null, number | null] =
      store.pinnedCompareFrame !== null
        ? [Math.min(store.clip.durationFrames, store.pinnedCompareFrame), null]
        : [adjCompare.prevFrame, adjCompare.nextFrame];
    const compareMode = store.poseCompareMode;

    refs.compareRigs.forEach((slot, idx) => {
      const targetFrame = compareFrames[idx];
      const visible = store.overlays.ghosts && targetFrame !== null && !isSnapshotRoute();
      slot.root.visible = visible;
      if (!visible || targetFrame === null) {
        slot.ring.visible = false;
        return;
      }

      const gFk = evaluateFK(evaluateClipPose(store.clip, targetFrame));
      const isSide = compareMode === "side";
      slot.solids.visible = isSide;
      slot.edges.visible = true;
      slot.edgeMat.opacity = isSide ? 0.24 : 0.82;
      slot.ring.visible = isSide;

      const stageOffsetX = isSide ? (idx === 0 ? -3.4 : 3.4) : 0;
      const deltaX = isSide
        ? stageOffsetX + (fk.HumanoidRootPart.center[0] - gFk.HumanoidRootPart.center[0])
        : 0;
      if (isSide) {
        slot.ring.position.set(fk.HumanoidRootPart.center[0] + stageOffsetX, 0.008, gFk.HumanoidRootPart.center[2]);
      }

      slot.solids.children.forEach((child) => {
        const jName = child.userData.jointName as JointName;
        const p = gFk[jName];
        if (!p) return;
        child.position.set(p.center[0] + deltaX, p.center[1], p.center[2]);
        child.quaternion.set(p.rotationQuat[0], p.rotationQuat[1], p.rotationQuat[2], p.rotationQuat[3]);
      });
      slot.edges.children.forEach((child) => {
        const jName = child.userData.jointName as JointName;
        const p = gFk[jName];
        if (!p) return;
        child.position.set(p.center[0] + deltaX, p.center[1], p.center[2]);
        child.quaternion.set(p.rotationQuat[0], p.rotationQuat[1], p.rotationQuat[2], p.rotationQuat[3]);
      });
    });

    // Emerald Version Compare Ghost
    if (refs.compareGhostGroup) {
      const cmp = store.compareVersion;
      const showCompare = Boolean(cmp) && !isSnapshotRoute();
      refs.compareGhostGroup.visible = showCompare;
      if (showCompare && cmp) {
        const cFk = evaluateFK(evaluateClipPose(cmp.clip, store.frame));
        refs.compareGhostGroup.children.forEach((child) => {
          const jName = child.userData.jointName as JointName;
          const p = cFk[jName];
          if (!p) return;
          child.position.set(p.center[0], p.center[1], p.center[2]);
          child.quaternion.set(p.rotationQuat[0], p.rotationQuat[1], p.rotationQuat[2], p.rotationQuat[3]);
        });
      }
    }

    // Real-Time Editable Speed-Colored 3D Motion Paths + Active Weapon Tip Ribbon
    if (refs.trailGroup && refs.trailSharedGeos) {
      refs.trailGroup.visible = store.overlays.trails;
      const primaryJoint = store.selectedJoint;
      const primaryKeys = store.clip.tracks[primaryJoint] ?? [];
      const playheadKeyMarker = primaryKeys.some((k) => Math.round(k.frame) === store.frame) ? store.frame : "";
      const scratchEntries = store.scratchPose
        ? (Object.entries(store.scratchPose).filter(([, val]) => Boolean(val)) as Array<
            [JointName, NonNullable<NonNullable<typeof store.scratchPose>[JointName]>]
          >)
        : [];
      const scratchSig =
        scratchEntries.length > 0
          ? `${store.frame}:` +
            scratchEntries
              .map(
                ([j, val]) =>
                  `${j}=${val.pos.map((n) => n.toFixed(3)).join(",")}|${val.rotDeg.map((n) => n.toFixed(1)).join(",")}`
              )
              .join(";")
          : "";
      const isSculptingTrail =
        Boolean(directTrailDragRef.current) || gizmoDragRef.current?.kind === "trail";
      const isInteractiveDrag = refs.isDraggingGizmo || Boolean(directTrailDragRef.current);
      const trailMetaSig = `${store.clip.name}:${store.clip.durationFrames}:${store.clip.loop ? 1 : 0}:${primaryJoint}:${playheadKeyMarker}:${dragEndSeq}:${
        isInteractiveDrag ? "d" : "r"
      }:${scratchSig}:${
        activeTrailNode ? `${activeTrailNode.joint}:${activeTrailNode.frame}` : ""
      }:${hoveredTrailKey ?? ""}:${store.activeProps.map((p) => `${p.preset}:${p.visible}:${p.socket}:${p.scale}`).join(",")}`;
      const shouldRedrawTrail =
        store.overlays.trails &&
        (refs.trailGroup.children.length === 0 ||
          lastTrailClipRef.current !== store.clip ||
          lastTrailMetaRef.current !== trailMetaSig ||
          isSculptingTrail);

      if (shouldRedrawTrail) {
        lastTrailClipRef.current = store.clip;
        lastTrailMetaRef.current = trailMetaSig;
        clearTrailGroup(refs.trailGroup, refs.trailSharedGeos.all);
        refs.trailNodeMeshes = [];

        let effectiveTrailClip = store.clip;
        if (scratchEntries.length > 0) {
          const previewTracks = { ...store.clip.tracks };
          for (const [sJoint, sVal] of scratchEntries) {
            const baseList = [...(previewTracks[sJoint] ?? [])];
            const idx = baseList.findIndex((k) => k.frame === store.frame);
            const existing = idx >= 0 ? baseList[idx] : undefined;
            const nearestPrev = [...baseList]
              .filter((k) => k.frame < store.frame)
              .sort((a, b) => b.frame - a.frame)[0];
            const previewKf: Keyframe = {
              frame: store.frame,
              pos: sVal.pos.some((v) => Math.abs(v) > 1e-4) ? [...sVal.pos] : undefined,
              rotDeg: [...sVal.rotDeg],
              easing: existing?.easing ?? nearestPrev?.easing ?? "Linear",
              direction: existing?.direction ?? nearestPrev?.direction ?? "Out",
              ...(existing?.rotTangents ? { rotTangents: existing.rotTangents } : {}),
              ...(existing?.posTangents ? { posTangents: existing.posTangents } : {}),
            };
            if (idx >= 0) baseList[idx] = previewKf;
            else {
              baseList.push(previewKf);
              baseList.sort((a, b) => a.frame - b.frame);
            }
            previewTracks[sJoint] = baseList;
          }
          effectiveTrailClip = { ...store.clip, tracks: previewTracks };
        }

        const contextRefs: JointName[] =
          primaryJoint === "Torso" || primaryJoint === "HumanoidRootPart" || primaryJoint === "Head"
            ? ["Right Arm", "Left Arm"]
            : [];
        const partsToTrail: JointName[] = [primaryJoint, ...contextRefs];

        const tmpColor = new THREE.Color();
        const { focus: focusNodeGeo, key: sparseKeyGeo, dot: dotNodeGeo } = refs.trailSharedGeos;
        const subSteps = isInteractiveDrag ? 2 : 4; // 0.25-frame at rest; 0.5-frame live during gizmo drag

        for (const jName of partsToTrail) {
          const isPrimary = jName === primaryJoint;
          const pts: THREE.Vector3[] = [];
          const totalSamples = effectiveTrailClip.durationFrames * subSteps;
          for (let s = 0; s <= totalSamples; s++) {
            const sf =
              s === totalSamples && effectiveTrailClip.loop
                ? Math.max(0, effectiveTrailClip.durationFrames - 1e-4)
                : s / subSteps;
            const fkSample = evaluateFK(evaluateClipPose(effectiveTrailClip, sf));
            const p =
              jName === "Torso" || jName === "HumanoidRootPart"
                ? fkSample[jName].center
                : fkSample[jName].tipWorld;
            pts.push(new THREE.Vector3(p[0], p[1], p[2]));
          }
          if (pts.length > 1) {
            const speeds: number[] = [0];
            let maxSpeed = 0.001;
            for (let i = 1; i < pts.length; i++) {
              const s = pts[i].distanceTo(pts[i - 1]);
              speeds.push(s);
              if (s > maxSpeed) maxSpeed = s;
            }
            const lineColors = new Float32Array(pts.length * 3);
            for (let i = 0; i < pts.length; i++) {
              const norm = Math.min(1, speeds[i] / maxSpeed);
              getSpeedColor(norm, tmpColor);
              lineColors[i * 3] = tmpColor.r;
              lineColors[i * 3 + 1] = tmpColor.g;
              lineColors[i * 3 + 2] = tmpColor.b;
            }
            const lineGeo = new THREE.BufferGeometry().setFromPoints(pts);
            lineGeo.setAttribute("color", new THREE.BufferAttribute(lineColors, 3));
            lineGeo.computeBoundingSphere();

            const mainLine = new THREE.Line(
              lineGeo,
              new THREE.LineBasicMaterial({
                vertexColors: true,
                transparent: true,
                opacity: isPrimary ? 0.95 : 0.34,
                depthWrite: false,
              })
            );
            mainLine.frustumCulled = false;
            mainLine.renderOrder = isPrimary ? 6 : 3;
            refs.trailGroup.add(mainLine);

            if (isPrimary) {
              // Subtle X-ray pass keeps the selected bone arc visible even behind body parts
              const xrayLine = new THREE.Line(
                lineGeo,
                new THREE.LineBasicMaterial({
                  vertexColors: true,
                  transparent: true,
                  opacity: 0.24,
                  depthTest: false,
                  depthWrite: false,
                })
              );
              xrayLine.frustumCulled = false;
              xrayLine.renderOrder = 4;
              refs.trailGroup.add(xrayLine);

              // Render 100% of REAL keyframes on the selected bone (plus scratch playhead preview if active)
              const realKeyFrames = new Set((store.clip.tracks[jName] ?? []).map((k) => Math.round(k.frame)));
              const trackKeys = [...(effectiveTrailClip.tracks[jName] ?? [])].sort((a, b) => a.frame - b.frame);
              const denseKeys = trackKeys.length > 20;
              for (let kIdx = 0; kIdx < trackKeys.length; kIdx++) {
                const f = Math.max(0, Math.min(effectiveTrailClip.durationFrames, Math.round(trackKeys[kIdx].frame)));
                // Avoid drawing a duplicate overlapping node on closed loops at f[dur] == f0
                if (
                  effectiveTrailClip.loop &&
                  f === effectiveTrailClip.durationFrames &&
                  f > 0 &&
                  Math.round(trackKeys[0]?.frame ?? -1) === 0 &&
                  store.frame !== f &&
                  pts[pts.length - 1].distanceTo(pts[0]) < 0.03
                ) {
                  continue;
                }
                const isRealKey = realKeyFrames.has(f);
                const isSelNode = activeTrailNode?.joint === jName && activeTrailNode.frame === f;
                const isHovNode = hoveredTrailKey === `${jName}:${f}`;
                const isPlayhead = f === store.frame;

                const useFocusGeo = isSelNode || isHovNode || isPlayhead;
                const geom = denseKeys ? (useFocusGeo ? focusNodeGeo : dotNodeGeo) : sparseKeyGeo;
                const colorHex = isSelNode
                  ? 0xffffff
                  : isHovNode
                    ? 0x63e686
                    : isPlayhead
                      ? 0x38d9ff
                      : 0xffb340;
                const nodeMat = new THREE.MeshBasicMaterial({
                  color: colorHex,
                  transparent: true,
                  opacity: denseKeys && !useFocusGeo ? 0.42 : isRealKey ? 0.96 : 0.65,
                  depthTest: !isSelNode && !isHovNode && !isPlayhead,
                });
                const nodeMesh = new THREE.Mesh(geom, nodeMat);
                nodeMesh.frustumCulled = false;
                nodeMesh.position.copy(pts[Math.min(pts.length - 1, f * subSteps)]);
                const scaleFactor = isSelNode ? 1.35 : isHovNode ? 1.25 : 1.0;
                nodeMesh.scale.setScalar(scaleFactor);
                nodeMesh.userData.trailNode = { joint: jName, frame: f, isKey: isRealKey };
                if (isSelNode || isHovNode || isPlayhead) nodeMesh.renderOrder = 11;
                refs.trailGroup.add(nodeMesh);
                refs.trailNodeMeshes.push(nodeMesh);
              }
            }
          }
        }

        // Held weapon tip arc (0.5f substeps, visual ribbon only)
        const weaponPts: THREE.Vector3[] = [];
        let weaponColor = 0x38d9ff;
        const wSub = 2;
        const wTotal = effectiveTrailClip.durationFrames * wSub;
        for (let s = 0; s <= wTotal; s++) {
          const sf =
            s === wTotal && effectiveTrailClip.loop
              ? Math.max(0, effectiveTrailClip.durationFrames - 1e-4)
              : s / wSub;
          const fkSample = evaluateFK(evaluateClipPose(effectiveTrailClip, sf));
          const wt = getPrimaryWeaponTipWorld(fkSample, store.activeProps);
          if (!wt) break;
          weaponColor = wt.color;
          weaponPts.push(new THREE.Vector3(wt.tip[0], wt.tip[1], wt.tip[2]));
        }
        if (weaponPts.length > 1) {
          const lineGeo = new THREE.BufferGeometry().setFromPoints(weaponPts);
          lineGeo.computeBoundingSphere();
          const wLine = new THREE.Line(
            lineGeo,
            new THREE.LineBasicMaterial({ color: weaponColor, transparent: true, opacity: 0.45, depthWrite: false })
          );
          wLine.frustumCulled = false;
          wLine.renderOrder = 5;
          refs.trailGroup.add(wLine);
        }
      }
    }

  }, [
    store.currentFK,
    store.currentPose,
    store.scratchPose,
    store.selectedJoint,
    store.skin,
    store.gizmoMode,
    store.gizmoSpace,
    store.overlays,
    store.frame,
    store.clip,
    store.activeProps,
    store.customGlbUrls,
    store.compareVersion,
    activeTrailNode,
    hoveredTrailKey,
    glbReadySeq,
    hoveredJoint,
    dragEndSeq,
    store.lockedJoints,
    store.hiddenJoints,
    store.floorLock,
    store.hipPivot,
    store.poseCompareMode,
    store.pinnedCompareFrame,
    store.torsoControlPart,
    store.headLookAtEnabled,
    store.headLookAtTarget,
    store.pinLeftHand,
    store.pinRightHand,
    activeLookAtGizmo,
  ]);

  useEffect(() => {
    if (!store.headLookAtEnabled && activeLookAtGizmo) {
      setActiveLookAtGizmo(false);
    }
  }, [store.headLookAtEnabled, activeLookAtGizmo]);

  // Clear stale 3D trail node selection/hover when its keyframe is deleted or trails are hidden
  useEffect(() => {
    if (!activeTrailNode) return;
    const stillExists =
      store.overlays.trails &&
      (store.clip.tracks[activeTrailNode.joint] ?? []).some((k) => Math.round(k.frame) === activeTrailNode.frame);
    if (!stillExists) {
      setActiveTrailNode(null);
      setHoveredTrailKey(null);
      setHoveredTrailInfo(null);
    }
  }, [activeTrailNode, store.clip.tracks, store.overlays.trails]);

  // Camera Presets with smooth cubic glide
  useEffect(() => {
    const { camera, orbit } = sceneRefs.current;
    if (!camera || !orbit || store.cameraPreset.seq === 0) return;

    let endTarget: Vec3 = [0, 2.55, 0];
    let endPos: Vec3;
    if (store.cameraPreset.preset === "focus") {
      const offset = camera.position.clone().sub(orbit.target);
      const len = offset.length();
      if (len < 1.2) offset.set(3.2, 1.35, -4.4);
      else if (len > 6.5) offset.setLength(4.6);
      endTarget =
        evaluateFK(storeRef.current.getLatestPose())[storeRef.current.selectedJoint]?.center ?? [0, 2.55, 0];
      endPos = [endTarget[0] + offset.x, endTarget[1] + offset.y, endTarget[2] + offset.z];
    } else {
      const map: Record<Exclude<CameraPreset, "focus">, Vec3> = {
        threeQuarter: [5.4, 4.4, -7.2],
        front: [0, 3.0, -8.2],
        side: [8.2, 3.0, 0],
        top: [0, 10.5, 0.001],
      };
      endPos = map[store.cameraPreset.preset];
    }

    if (isSnapshotRoute()) {
      camGlideRef.current = null;
      orbit.target.set(endTarget[0], endTarget[1], endTarget[2]);
      camera.position.set(endPos[0], endPos[1], endPos[2]);
      orbit.update();
    } else {
      camGlideRef.current = {
        startPos: camera.position.clone(),
        endPos: new THREE.Vector3(endPos[0], endPos[1], endPos[2]),
        startTarget: orbit.target.clone(),
        endTarget: new THREE.Vector3(endTarget[0], endTarget[1], endTarget[2]),
        startedAt: performance.now(),
        durationMs: 220,
      };
    }
    storeRef.current.saveCameraSnapshot({ position: endPos, target: endTarget });
  }, [store.cameraPreset]);

  const isJointLocked = Boolean(store.lockedJoints[store.selectedJoint]);
  const t = getStrings(store.locale);
  const adjacentCompare = findAdjacentClipKeyframes(store.clip, store.frame);
  const nowBarText =
    activeLookAtGizmo && store.headLookAtEnabled
      ? t.nowBarLookAt
      : store.selectedJoint === "Torso"
        ? store.torsoControlPart === "shoulders"
          ? t.nowBarShoulders
          : t.nowBarTorso
        : store.selectedJoint === "Left Arm" || store.selectedJoint === "Right Arm"
          ? t.nowBarArm
          : store.selectedJoint === "Left Leg" || store.selectedJoint === "Right Leg"
            ? t.nowBarLeg
            : store.selectedJoint === "Head"
              ? store.headLookAtEnabled
                ? t.nowBarHeadTarget
                : store.stabilizeHead
                  ? t.nowBarHeadHorizon
                  : t.nowBarHeadFree
              : t.nowBarRoot;

  const rotoSession = !isSnapshotRoute() ? rotoscope?.session ?? null : null;
  const rotoVisible = Boolean(rotoSession && rotoscope?.visible);
  const rotoFrameIdx = rotoSession
    ? Math.max(0, Math.min(rotoSession.frameCount - 1, Math.round(store.frame + (rotoscope?.frameOffset ?? 0))))
    : 0;
  const rotoFrameData = rotoSession?.frames[rotoFrameIdx] ?? null;
  const rotoSolvedData = rotoscope?.solvedFrames?.[rotoFrameIdx] ?? null;

  const rotoBox = (() => {
    if (!rotoSession || rotoSession.width <= 0 || rotoSession.height <= 0) return { w: 640, h: 360 };
    const vidAspect = rotoSession.width / rotoSession.height;
    const stageAspect = stageSize.w / Math.max(1, stageSize.h);
    if (stageAspect > vidAspect) {
      return { w: stageSize.h * vidAspect, h: stageSize.h };
    }
    return { w: stageSize.w, h: stageSize.w / vidAspect };
  })();

  const effectiveLandmarks = (() => {
    if (!rotoFrameData) return null;
    const base = { ...rotoFrameData.landmarks2d };
    const manual = rotoscope?.pinsByFrame?.[rotoFrameIdx];
    if (manual) {
      for (const k of Object.keys(manual) as RotoscopeLandmarkKey[]) {
        const pt = manual[k];
        if (pt) base[k] = pt;
      }
    }
    return base;
  })();

  const handlePinPointer = (clientX: number, clientY: number, key: RotoscopeLandmarkKey) => {
    const svg = rotoSvgRef.current;
    if (!svg || !onUpdatePin) return;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 1 || rect.height <= 1) return;
    const uVis = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const v = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    const u = rotoscope?.flipX ? 1 - uVis : uVis;
    onUpdatePin(rotoFrameIdx, key, [Math.round(u * 10000) / 10000, Math.round(v * 10000) / 10000]);
  };

  return (
    <main
      ref={stageMainRef}
      className="flex-1 relative min-w-0 min-h-0 studio-stage-bg select-none overflow-hidden"
      onPointerMove={(e) => {
        if (draggingPin) handlePinPointer(e.clientX, e.clientY, draggingPin);
      }}
      onPointerUp={() => {
        if (draggingPin) setDraggingPin(null);
      }}
      onPointerCancel={() => {
        if (draggingPin) setDraggingPin(null);
      }}
      onDragOver={(e) => {
        if (e.dataTransfer?.types.includes("Files")) {
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
          if (!dragOverFile) setDragOverFile(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragOverFile(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOverFile(false);
        const file = e.dataTransfer?.files?.[0];
        if (file) void store.importExternalFile(file, false);
      }}
    >
      {/* Rotoscope Reference Frame Layer (Behind or X-Ray) */}
      {rotoVisible && rotoFrameData && rotoscope && (
        <div
          className={`absolute inset-0 flex items-center justify-center pointer-events-none ${
            rotoscope.layerMode === "xray" ? "z-[2]" : "z-0"
          }`}
        >
          <div
            style={{
              width: `${rotoBox.w}px`,
              height: `${rotoBox.h}px`,
              opacity: rotoscope.opacity,
              transform: `translate(${rotoscope.offsetX}%, ${rotoscope.offsetY}%) scale(${rotoscope.scale}) scaleX(${rotoscope.flipX ? -1 : 1})`,
              transformOrigin: "center center",
            }}
            className="relative"
          >
            <img
              src={rotoFrameData.url}
              alt={`Rotoscope f${rotoFrameIdx}`}
              draggable={false}
              className="w-full h-full object-fill rounded-sm"
            />
          </div>
        </div>
      )}

      <div ref={mountRef} className="w-full h-full relative z-[1]" />

      {/* Rotoscope Silhouette + 2D Bone / Interactive Pin Overlay */}
      {rotoVisible && rotoFrameData && rotoscope && (rotoscope.showSkeleton || rotoscope.pinMode) && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-[3]">
          <div
            style={{
              width: `${rotoBox.w}px`,
              height: `${rotoBox.h}px`,
              transform: `translate(${rotoscope.offsetX}%, ${rotoscope.offsetY}%) scale(${rotoscope.scale}) scaleX(${rotoscope.flipX ? -1 : 1})`,
              transformOrigin: "center center",
            }}
            className="relative"
          >
            <svg
              ref={rotoSvgRef}
              viewBox="0 0 1000 1000"
              preserveAspectRatio="none"
              className="w-full h-full overflow-visible"
            >
              {rotoFrameData.contour.length >= 3 && (
                <polygon
                  points={rotoFrameData.contour.map(([u, v]) => `${u * 1000},${v * 1000}`).join(" ")}
                  fill="rgba(56, 217, 255, 0.08)"
                  stroke="#38D9FF"
                  strokeWidth={2}
                  strokeDasharray="6 4"
                />
              )}

              {/* Projected 3D solved points (ghost reference if solved) */}
              {rotoSolvedData &&
                ROTO_BONE_LINKS.map(([a, b]) => {
                  const pa = rotoSolvedData.projected2d[a];
                  const pb = rotoSolvedData.projected2d[b];
                  if (!pa || !pb) return null;
                  return (
                    <line
                      key={`proj-${a}-${b}`}
                      x1={pa[0] * 1000}
                      y1={pa[1] * 1000}
                      x2={pb[0] * 1000}
                      y2={pb[1] * 1000}
                      stroke="rgba(255,255,255,0.45)"
                      strokeWidth={2}
                      strokeDasharray="3 3"
                    />
                  );
                })}

              {/* Detected / Pinned 2D Bones */}
              {effectiveLandmarks &&
                ROTO_BONE_LINKS.map(([a, b, color]) => {
                  const pa = effectiveLandmarks[a];
                  const pb = effectiveLandmarks[b];
                  if (!pa || !pb) return null;
                  return (
                    <line
                      key={`bone-${a}-${b}`}
                      x1={pa[0] * 1000}
                      y1={pa[1] * 1000}
                      x2={pb[0] * 1000}
                      y2={pb[1] * 1000}
                      stroke={color}
                      strokeOpacity={0.85}
                      strokeWidth={3}
                    />
                  );
                })}

              {effectiveLandmarks &&
                (Object.keys(ROTO_PIN_STYLE) as RotoscopeLandmarkKey[]).map((key) => {
                  const pt = effectiveLandmarks[key];
                  if (!pt) return null;
                  const meta = ROTO_PIN_STYLE[key];
                  const isPinned = Boolean(rotoscope.pinsByFrame?.[rotoFrameIdx]?.[key]);
                  const conf = rotoFrameData.confidences?.[key] ?? 1.0;
                  const radius = rotoscope.pinMode ? (meta.primary ? 12 : 8.5) : meta.primary ? 7 : 4.5;
                  return (
                    <g
                      key={key}
                      transform={`translate(${pt[0] * 1000}, ${pt[1] * 1000})`}
                      className={rotoscope.pinMode ? "pointer-events-auto cursor-grab active:cursor-grabbing" : ""}
                      onPointerDown={(e) => {
                        if (!rotoscope.pinMode) return;
                        e.stopPropagation();
                        e.preventDefault();
                        setDraggingPin(key);
                      }}
                    >
                      <circle
                        r={radius}
                        fill={meta.color}
                        fillOpacity={isPinned ? 0.96 : conf >= 0.55 ? 0.78 : 0.45}
                        stroke={isPinned ? "#FFFFFF" : "#111214"}
                        strokeWidth={isPinned ? 3 : 1.8}
                        strokeDasharray={!isPinned && conf < 0.55 ? "3 2" : undefined}
                      />
                      {rotoscope.pinMode && (
                        <text
                          y={3.5}
                          textAnchor="middle"
                          fontSize={meta.primary ? 9.5 : 7.5}
                          fontWeight="700"
                          fill="#111214"
                          style={{
                            transform: rotoscope.flipX ? "scaleX(-1)" : undefined,
                            pointerEvents: "none",
                          }}
                        >
                          {meta.label}
                        </text>
                      )}
                    </g>
                  );
                })}
            </svg>
          </div>
        </div>
      )}

      {/* Drag & Drop External Asset / Project / .blend Overlay */}
      {dragOverFile && (
        <div className="absolute inset-3 z-40 rounded-2xl border-2 border-dashed border-[#D93842] bg-[#111214]/88 backdrop-blur-md flex flex-col items-center justify-center gap-2 pointer-events-none">
          <Upload className="w-8 h-8 text-[#D93842]" />
          <div className="font-display text-sm font-semibold text-[#F2F3F5]">
            {t.dropToImport}
          </div>
          <div className="text-[11px] font-mono-tabular text-[#A0A4AE]">
            .r6proj.json · .blend (Blender) · .rbxmx / .rbxanim · .moonanim.json · .glb (Prop)
          </div>
        </div>
      )}

      {/* Top-Left Compact Liquid Glass Capsule (Transform Only — clears R6 Head) */}
      <div className="absolute top-3.5 left-3.5 flex items-center gap-2 z-10">
        <div className="pro-glass-capsule p-1 rounded-full flex items-center gap-0.5">
          <ProTooltip label={t.rotateTool.replace(/\s*\([^)]*\)/, "")} shortcut="E" align="left">
            <button
              type="button"
              onClick={() => {
                setActiveTrailNode(null);
                store.setGizmoMode("rotate");
              }}
              aria-label={t.rotateTool}
              className={`pro-snap w-8 h-8 rounded-full flex items-center justify-center ${
                store.gizmoMode === "rotate" && !activeTrailNode
                  ? "bg-[#2D2F36] text-[#F2F3F5]"
                  : "text-[#6E737F] hover:text-[#F2F3F5]"
              }`}
            >
              <RotateCw className="w-4 h-4" strokeWidth={1.8} />
            </button>
          </ProTooltip>
          <ProTooltip label={t.moveTool.replace(/\s*\([^)]*\)/, "")} shortcut="W">
            <button
              type="button"
              onClick={() => {
                setActiveTrailNode(null);
                store.setGizmoMode("translate");
              }}
              aria-label={t.moveTool}
              className={`pro-snap w-8 h-8 rounded-full flex items-center justify-center ${
                store.gizmoMode === "translate" && !activeTrailNode
                  ? "bg-[#2D2F36] text-[#F2F3F5]"
                  : "text-[#6E737F] hover:text-[#F2F3F5]"
              }`}
            >
              <Move className="w-4 h-4" strokeWidth={1.8} />
            </button>
          </ProTooltip>
          <ProTooltip label={t.spaceToggleTitle.replace(/\s*\([^)]*\)/, "")} shortcut="Q">
            <button
              type="button"
              onClick={() => store.setGizmoSpace(store.gizmoSpace === "local" ? "world" : "local")}
              className="pro-snap h-7 px-2.5 rounded-full text-[10px] font-mono-tabular text-[#A0A4AE] hover:text-[#F2F3F5] hover:bg-white/[0.06]"
            >
              {store.gizmoSpace === "local" ? "LCL" : "WLD"}
            </button>
          </ProTooltip>
        </div>
      </div>

      {/* Bottom-Left 1-Click Camera Angles & Compare Ghost Pill */}
      <div className="absolute bottom-3.5 left-3.5 flex flex-wrap items-center gap-2 z-10">
        <div className="pro-glass-capsule p-1 rounded-full flex items-center gap-0.5 font-mono-tabular text-[11px]">
          {(
            [
              ["threeQuarter", t.camThreeQuarter, "1"],
              ["front", t.camFront, "2"],
              ["side", t.camSide, "3"],
              ["top", t.camTop, "4"],
            ] as Array<[CameraPreset, string, string]>
          ).map(([preset, label, keyHint]) => {
            const isActivePreset = store.cameraPreset.preset === preset;
            return (
              <button
                key={preset}
                type="button"
                title={`${t.camPrefix} ${label} (${keyHint})`}
                onClick={() => store.triggerCameraPreset(preset)}
                className={`pro-snap h-7 px-2.5 rounded-full ${
                  isActivePreset
                    ? "bg-[#2D2F36] text-[#F2F3F5]"
                    : "text-[#A0A4AE] hover:text-[#F2F3F5] hover:bg-white/[0.05]"
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>

        {store.compareVersion && (
          <button
            type="button"
            onClick={() => void store.toggleCompareVersion(null)}
            title={t.hideCompareGhost}
            className="pro-glass-capsule pro-snap h-9 px-3 rounded-full flex items-center gap-1.5 text-[11px] font-medium text-[#52C168]"
          >
            <Layers className="w-3.5 h-3.5" />
            <span className="max-w-[110px] truncate">{store.compareVersion.label}</span>
            <span className="opacity-70">×</span>
          </button>
        )}
      </div>

      {/* Top-Right Compact Liquid Glass Capsule (Fixed 3 Viewport Icons — Never Clips Under Popovers) */}
      <div className="absolute top-3.5 right-3.5 pro-glass-capsule p-1 rounded-full flex items-center gap-0.5 z-10">
        <ProTooltip label={t.smartRigLabel} shortcut="L">
          <button
            type="button"
            onClick={() => store.setFloorLock((v) => !v)}
            aria-label={t.floorLockTitle}
            className={`pro-snap w-8 h-8 rounded-full flex items-center justify-center relative ${
              store.floorLock ? "bg-[#2D2F36] text-[#F2F3F5]" : "text-[#6E737F] hover:text-[#F2F3F5]"
            }`}
          >
            {store.floorLock ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
            {store.floorLock && <span className="absolute bottom-1 w-1 h-1 rounded-full bg-[#52C168]" />}
          </button>
        </ProTooltip>

        <ProTooltip label={t.onionSkinTitle.replace(/\s*\([^)]*\)/, "")} shortcut="G">
          <button
            type="button"
            onClick={() => store.setOverlays((o) => ({ ...o, ghosts: !o.ghosts }))}
            aria-label={t.onionSkinTitle}
            className={`pro-snap w-8 h-8 rounded-full flex items-center justify-center ${
              store.overlays.ghosts ? "bg-[#2D2F36] text-[#F2F3F5]" : "text-[#6E737F] hover:text-[#F2F3F5]"
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
          </button>
        </ProTooltip>

        <ProTooltip label={t.bonesTitle.replace(/\s*\([^)]*\)/, "")} shortcut="B">
          <button
            type="button"
            onClick={() => store.setOverlays((o) => ({ ...o, bones: !o.bones }))}
            aria-label={t.bonesTitle}
            className={`pro-snap w-8 h-8 rounded-full flex items-center justify-center relative ${
              store.overlays.bones ? "bg-[#2D2F36] text-[#38D9FF]" : "text-[#6E737F] hover:text-[#F2F3F5]"
            }`}
          >
            <Bone className="w-3.5 h-3.5" />
            {store.overlays.bones && <span className="absolute bottom-1 w-1 h-1 rounded-full bg-[#38D9FF]" />}
          </button>
        </ProTooltip>

        <ProTooltip label={t.trailsTitle} align="right">
          <button
            type="button"
            onClick={() => store.setOverlays((o) => ({ ...o, trails: !o.trails }))}
            aria-label={t.trailsTitle}
            className={`pro-snap w-8 h-8 rounded-full flex items-center justify-center ${
              store.overlays.trails ? "bg-[#2D2F36] text-[#F2F3F5]" : "text-[#6E737F] hover:text-[#F2F3F5]"
            }`}
          >
            <Spline className="w-3.5 h-3.5" />
          </button>
        </ProTooltip>
      </div>

      {/* Contextual Trail Sculpt Pill (appears ONLY when sculpting a 3D Trail node) */}
      {!dragReadout && activeTrailNode && store.overlays.trails && (
        <div className="pro-glass-capsule absolute top-3.5 left-1/2 -translate-x-1/2 h-8 pl-3 pr-1.5 rounded-full flex items-center gap-2 text-[11px] font-mono-tabular z-20">
          <span className="text-[#7EE787] font-semibold">
            f{activeTrailNode.frame} · {formatJointLabel(activeTrailNode.joint, store.locale)}
          </span>
          <button
            type="button"
            onClick={() =>
              store.setTrailFalloff(store.trailFalloff === 0 ? 2 : store.trailFalloff === 2 ? 4 : 0)
            }
            title={t.trailScopeTitle}
            className={`pro-snap h-6 px-2.5 rounded-full font-sans text-[10px] font-medium ${
              store.trailFalloff === 0
                ? "bg-[#2D2F36] text-[#F2F3F5]"
                : "bg-[#E0B454]/18 text-[#E0B454]"
            }`}
          >
            {store.trailFalloff === 0 ? t.onlyOneKey : `${t.smoothPrefix} ±${store.trailFalloff}f`}
          </button>
        </div>
      )}

      {!dragReadout && hoveredTrailInfo && (
        <div
          className={`pro-glass-capsule absolute ${
            activeTrailNode ? "top-13" : "top-3.5"
          } left-1/2 -translate-x-1/2 h-8 px-3.5 rounded-full flex items-center gap-2 text-[11px] font-mono-tabular pointer-events-none z-20`}
        >
          <span className="text-[#7EE787] font-semibold">
            f{hoveredTrailInfo.frame} · {formatJointLabel(hoveredTrailInfo.joint, store.locale)}
          </span>
          <span className="text-[#F2F3F5]">
            {store.trailFalloff === 0 ? t.onlyOneKey : `${t.smoothPrefix} ±${store.trailFalloff}f`}
          </span>
          <span className="text-[10px] text-[#A0A4AE] hidden sm:inline">
            {t.dragOrClickNode}
          </span>
        </div>
      )}

      {/* Contextual Keyframe Pose Comparator Pill (only when Pose Compare G is ON) */}
      {store.overlays.ghosts && !dragReadout && !activeTrailNode && !hoveredTrailInfo && !isSnapshotRoute() && (
        <div className="pro-glass-capsule absolute top-14 lg:top-3.5 left-1/2 -translate-x-1/2 h-8 px-1.5 rounded-full flex items-center gap-1 text-[11px] whitespace-nowrap max-w-[calc(100%-24px)] z-20">
          <div
            title={t.compareModeTitle}
            className="bg-[#111214]/80 p-[2px] rounded-full flex items-center gap-0.5 shrink-0"
          >
            {(
              [
                ["side", t.compareSideLabel],
                ["contour", t.compareContourLabel],
              ] as const
            ).map(([modeId, modeLabel]) => (
              <button
                key={modeId}
                type="button"
                onClick={() => store.setPoseCompareMode(modeId)}
                className={`pro-snap h-6 px-2 rounded-full text-[10px] font-medium whitespace-nowrap ${
                  store.poseCompareMode === modeId
                    ? "bg-[#2D2F36] text-[#F2F3F5]"
                    : "text-[#6E737F] hover:text-[#A0A4AE]"
                }`}
              >
                {modeLabel}
              </button>
            ))}
          </div>

          <span className="w-px h-3.5 bg-white/[0.12] shrink-0" />

          {store.pinnedCompareFrame !== null ? (
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => store.setFrame(store.pinnedCompareFrame!)}
                className="pro-snap h-6 px-2 rounded-full bg-[#38D9FF]/15 text-[#38D9FF] font-mono-tabular text-[10px] font-medium flex items-center gap-1 whitespace-nowrap"
              >
                <span className="w-1.5 h-1.5 rounded-full bg-[#38D9FF]" />
                <span>
                  {t.compareRefPrefix} f{store.pinnedCompareFrame}
                </span>
              </button>
              <button
                type="button"
                onClick={() => store.setPinnedCompareFrame(null)}
                title={t.compareUnpinTitle}
                aria-label={t.compareUnpinTitle}
                className="pro-snap w-5 h-5 rounded-full hover:bg-white/[0.1] text-[#A0A4AE] hover:text-[#F2F3F5] flex items-center justify-center"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-1 font-mono-tabular text-[10px] shrink-0">
              {adjacentCompare.prevFrame !== null && (
                <button
                  type="button"
                  onClick={() => store.setFrame(adjacentCompare.prevFrame!)}
                  className="pro-snap h-6 px-1.5 rounded-full bg-[#38D9FF]/12 hover:bg-[#38D9FF]/22 text-[#7AE7FF] flex items-center gap-1 whitespace-nowrap"
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-[#38D9FF]" />
                  <span>← f{adjacentCompare.prevFrame}</span>
                </button>
              )}
              {adjacentCompare.nextFrame !== null && (
                <button
                  type="button"
                  onClick={() => store.setFrame(adjacentCompare.nextFrame!)}
                  className="pro-snap h-6 px-1.5 rounded-full bg-[#FF6B74]/12 hover:bg-[#FF6B74]/22 text-[#FF9BA1] flex items-center gap-1 whitespace-nowrap"
                >
                  <span>f{adjacentCompare.nextFrame} →</span>
                  <span className="w-1.5 h-1.5 rounded-full bg-[#FF6B74]" />
                </button>
              )}
              {adjacentCompare.prevFrame === null && adjacentCompare.nextFrame === null && (
                <span className="px-1.5 font-sans text-[#6E737F] whitespace-nowrap">{t.compareNoKeysHint}</span>
              )}
              <button
                type="button"
                onClick={() => store.setPinnedCompareFrame(store.frame)}
                className="pro-snap h-6 px-2 rounded-full bg-[#222328] hover:bg-[#2D2F36] text-[#A0A4AE] hover:text-[#F2F3F5] flex items-center gap-1 font-sans whitespace-nowrap"
              >
                <Pin className="w-2.5 h-2.5" />
                <span>
                  {t.comparePinLabel} f{store.frame}
                </span>
              </button>
            </div>
          )}
        </div>
      )}

      {dragReadout && (
        <div className="pro-glass-capsule absolute top-3.5 left-1/2 -translate-x-1/2 h-8 px-3.5 rounded-full flex items-center gap-2 text-[11px] font-mono-tabular pointer-events-none z-20">
          <span className="text-[#F2F3F5] font-medium">{dragReadout.label}</span>
          <span className="text-[#52C168]">{dragReadout.detail}</span>
          {dragReadout.precision && (
            <span className="px-1.5 py-0.5 rounded-full bg-[#4B8FD4]/20 text-[#8EC5FF] text-[10px]">
              {t.precisionLabel}
            </span>
          )}
          <span className="text-[10px] text-[#6E737F] hidden sm:inline">{t.cancelDragHint}</span>
        </div>
      )}

      {/* Samsung One UI 7/8 Contextual "Now Bar" (Contextual Guidance Strip) */}
      {!dragReadout && !activeTrailNode && !isSnapshotRoute() && (
        <div
          data-now-bar="1"
          className="pro-glass-capsule absolute bottom-14 left-3.5 max-w-[calc(100%-28px)] h-6 px-2.5 rounded-full flex items-center gap-1.5 text-[10px] text-[#A0A4AE] pointer-events-none z-10"
        >
          <span
            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
              activeLookAtGizmo || (store.selectedJoint === "Torso" && store.torsoControlPart === "shoulders")
                ? "bg-[#38D9FF]"
                : "bg-[#52C168]"
            }`}
          />
          <span className="truncate">{nowBarText}</span>
        </div>
      )}

      {/* Bottom-Right Actionable Whisper Only (Zero Debug Noise) */}
      {(isJointLocked || store.scratchPose) && (
        <div className="absolute bottom-3.5 right-3.5 flex items-center gap-2 text-[11px] font-mono-tabular pointer-events-none">
          {isJointLocked && (
            <span className="pro-glass-capsule px-2.5 py-1 rounded-full text-[#FF8F96] text-[10px] font-medium">
              {t.lockedBadge} · {formatJointLabel(store.selectedJoint, store.locale)}
            </span>
          )}
          {store.scratchPose && (
            <span className="pro-glass-capsule px-2.5 py-1 rounded-full text-[#E0B454] text-[10px] font-medium">
              {t.unkeyedBadge}
            </span>
          )}
        </div>
      )}
    </main>
  );
}
