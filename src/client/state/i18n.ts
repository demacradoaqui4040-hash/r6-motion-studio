import type { JointName } from "../../shared/types.js";

export type StudioLocale = "es" | "en";

export interface StudioStrings {
  // Header & Popovers
  project: string;
  projectTitle: string;
  propsBtn: string;
  propsTitle: string;
  clipsHeading: string;
  newClip: string;
  newClipPlaceholder: string;
  create: string;
  duplicateClip: string;
  snapshotsTitle: string;
  saveCheckpoint: string;
  undoNothing: string;
  undoPrefix: string;
  redoNothing: string;
  redoPrefix: string;
  toggleTimeline: string;
  toggleInspector: string;
  preferencesTitle: string;
  languageLabel: string;
  langEs: string;
  langEn: string;
  grid3DLabel: string;
  bonesOverlayLabel: string;
  bonesTitle: string;
  xrayRigLabel: string;
  exportLabel: string;
  exportLuau: string;
  exportRbxmx: string;
  syncSaving: string;
  syncAi: string;
  syncOffline: string;

  // Snapshots Drawer
  snapshotPlaceholder: string;
  saveSnapshotShort: string;
  comparingBanner: string;
  hideLabel: string;
  emptySnapshotsHint: string;
  compareBtn: string;
  comparingBtn: string;
  restoreBtn: string;
  deleteSnapshotTitle: string;
  kindManual: string;
  kindAuto: string;
  kindRestore: string;

  // Viewport
  rotateTool: string;
  moveTool: string;
  spaceToggleTitle: string;
  camThreeQuarter: string;
  camFront: string;
  camSide: string;
  camTop: string;
  camPrefix: string;
  floorLockTitle: string;
  onionSkinTitle: string;
  compareSideLabel: string;
  compareContourLabel: string;
  comparePinLabel: string;
  compareRefPrefix: string;
  compareUnpinTitle: string;
  compareModeTitle: string;
  compareNoKeysHint: string;
  trailsTitle: string;
  onlyOneKey: string;
  smoothPrefix: string;
  trailScopeTitle: string;
  dropToImport: string;
  hideCompareGhost: string;
  lockedBadge: string;
  unkeyedBadge: string;
  cancelDragHint: string;
  dragOrClickNode: string;
  precisionLabel: string;
  trailScopeShort: string;

  // Inspector
  keyedBadge: string;
  resetLabel: string;
  resetTitle: string;
  tabPose: string;
  tabCurve: string;
  rotationLabel: string;
  offsetLabel: string;
  anchorUnit: string;
  studsUnit: string;
  smartRigLabel: string;
  activateFloorLock: string;
  smartRigOn: string;
  smartRigOff: string;
  smartRigToggleTitle: string;
  smartRigTorsoHint: string;
  editTorsoBtn: string;
  reattachSocketsLabel: string;
  reattachSocketsTitle: string;
  modePinFeet: string;
  modeFollow: string;
  modeFree: string;
  pinFeetLabel: string;
  pinFeetTitle: string;
  autoHeadLabel: string;
  autoHeadTitle: string;
  hipPivotLabel: string;
  hipPivotTitle: string;
  isolateArmsLabel: string;
  isolateArmsTitle: string;
  torsoPartHip: string;
  torsoPartShoulders: string;
  torsoPartTitle: string;
  headLookAtLabel: string;
  headLookAtTitle: string;
  applyLookAtClip: string;
  headModeFree: string;
  headModeHorizon: string;
  headModeTarget: string;
  stabilizeHeadClipBtn: string;
  recenterLookAtBtn: string;
  autoShoulderLabel: string;
  autoShoulderTitle: string;
  coupleShouldersClipBtn: string;
  shouldersTrackLabel: string;
  shouldersTrackTitle: string;
  keyShouldersTitle: string;
  tempoLabel: string;
  tempoSlower: string;
  tempoFaster: string;
  loopShortLabel: string;
  shiftDurHint: string;
  armLagLabel: string;
  armLagTitle: string;
  pinHandLabel: string;
  pinHandTitle: string;
  counterBalanceLabel: string;
  counterBalanceTitle: string;
  staggerOverlapLabel: string;
  comOverlayLabel: string;
  shoulderReadoutPrefix: string;
  lookAtTargetReadout: string;
  completeCycleLabel: string;
  altArmsHint: string;
  plantCenterFeet: string;
  plantCenterTitle: string;
  breakdownerLabel: string;
  scopeBone: string;
  scopeRig: string;
  scopeClip: string;
  easingStyleLabel: string;
  bezierTangentsLabel: string;
  noKeyLabel: string;
  trajectory3DPrefix: string;
  pathAuto: string;
  pathStraight: string;
  pathCurved: string;
  arcDirAuto: string;
  arcDirUp: string;
  arcDirDown: string;
  arcDirLeft: string;
  arcDirRight: string;
  arcDirOut: string;
  arcDirIn: string;
  amplitudeLabel: string;
  simplifyBezierBtn: string;
  simplifyBezierTitle: string;
  poseActionsLabel: string;
  propsKitLabel: string;
  attachGlbTitle: string;
  socketPrefix: string;
  worldSocket: string;
  showProp: string;
  hideProp: string;
  removeProp: string;
  scaleLabel: string;
  rigAppearanceLabel: string;
  clipActionsLabel: string;
  mirrorWholeClip: string;
  restPoseAtFrame: string;
  keyBoneLabel: string;
  keyBoneTitle: string;
  keyAllLabel: string;
  keyAllTitle: string;
  copyLabel: string;
  copyTitle: string;
  pasteLabel: string;
  pasteTitle: string;
  mirrorLabel: string;
  mirrorTitle: string;
  mirrorAll: string;
  mirrorArms: string;
  mirrorLegs: string;
  propNone: string;
  propBoStaff: string;
  propKatana: string;
  propBat: string;
  propShield: string;
  propDummy: string;

  // Timeline
  dopeLabel: string;
  curveLabel: string;
  fullRigLabel: string;
  fullRigTitle: string;
  keyFullRigTitle: string;
  showBone: string;
  hideBone: string;
  lockBone: string;
  unlockBone: string;
  deleteKeyHere: string;
  insertKeyHere: string;
  rotDegLabel: string;
  normalizeAxes: string;
  normalizedOn: string;
  normalizeTitle: string;
  durLabel: string;
  durTitle: string;
  selectedShort: string;
  fitLabel: string;
  fitTimelineTitle: string;
  zoomIn: string;
  zoomOut: string;
  firstFrame: string;
  prevFrame: string;
  playAnim: string;
  pauseAnim: string;
  nextFrame: string;
  lastFrame: string;
  loopLabel: string;
  autoKeyShort: string;
  autoKeyOnTitle: string;
  autoKeyOffTitle: string;
  speedTitle: string;
  deleteSelected: string;
  markerBtn: string;
  markerPlaceholder: string;
  addBtn: string;
  retimeStart: string;
  retimeEnd: string;

  // Modals & Checkpoints
  projectModalTitle: string;
  projectModalSub: string;
  projectSec1: string;
  clipsInWorkspace: string;
  saveProjectBtn: string;
  openProjectBtn: string;
  saveClipLocalBtn: string;
  projectSec2: string;
  simplifyOnImport: string;
  dropOrChooseFile: string;
  processingFile: string;
  chooseFile: string;
  importing: string;
  projectSec3: string;
  activeBadge: string;
  checkpointTitle: string;
  checkpointPlaceholder: string;
  cancelBtn: string;
  saveSnapshotBtn: string;

  // Multi-Project & Folders Organizer
  projectsHeading: string;
  newProjectBtn: string;
  newProjectPlaceholder: string;
  switchProjectTitle: string;
  manageProjectsItem: string;
  renameLabel: string;
  deleteLabel: string;
  foldersLabel: string;
  allClipsLabel: string;
  noFolderLabel: string;
  newFolderBtn: string;
  newFolderPlaceholder: string;
  searchClipsPlaceholder: string;
  moveToProjectLabel: string;
  moveToFolderLabel: string;
  emptyProjectHint: string;
  cannotDeleteLastProject: string;
  confirmDeleteClip: string;
  confirmDeleteProject: string;

  // Polish Engine, UX 2026 & Now Bar
  polishBtn: string;
  polishTitle: string;
  polishAnime: string;
  polishAnimeDesc: string;
  polishFlow: string;
  polishFlowDesc: string;
  polishClean: string;
  polishCleanDesc: string;
  polishIntensity: string;
  applyPolishBtn: string;
  clipUtilitiesLabel: string;
  advancedRigLabel: string;
  shortcutsBtnTitle: string;
  shortcutsModalTitle: string;
  nowBarShoulders: string;
  nowBarTorso: string;
  nowBarArm: string;
  nowBarLeg: string;
  nowBarHead: string;
  nowBarHeadHorizon: string;
  nowBarHeadTarget: string;
  nowBarHeadFree: string;
  nowBarRoot: string;
  nowBarLookAt: string;
  shortcutCatTransform: string;
  shortcutCatView: string;
  shortcutCatTime: string;
}

const ES: StudioStrings = {
  project: "Proyecto",
  projectTitle: "Abrir Proyecto, Guardar .r6proj.json o Importar .blend/.rbxmx (Ctrl+O)",
  propsBtn: "Props",
  propsTitle: "Kit de Props y armas 3D",
  clipsHeading: "Clips",
  newClip: "Nuevo clip",
  newClipPlaceholder: "nombre-del-clip",
  create: "Crear",
  duplicateClip: "Duplicar clip",
  snapshotsTitle: "Copias y Comparación",
  saveCheckpoint: "Guardar Captura",
  undoNothing: "Nada para deshacer",
  undoPrefix: "Deshacer",
  redoNothing: "Nada para rehacer",
  redoPrefix: "Rehacer",
  toggleTimeline: "Mostrar/ocultar Línea de Tiempo (T)",
  toggleInspector: "Mostrar/ocultar Inspector (I)",
  preferencesTitle: "Preferencias de Estudio",
  languageLabel: "Idioma",
  langEs: "Español",
  langEn: "English",
  grid3DLabel: "Grilla 3D",
  bonesOverlayLabel: "Huesos 3D",
  bonesTitle: "Huesos 3D del Rig (B)",
  xrayRigLabel: "Rig X-Ray",
  exportLabel: "Exportar",
  exportLuau: "Módulo Luau de Poses",
  exportRbxmx: "Roblox Studio XML",
  syncSaving: "Guardando...",
  syncAi: "Sincronizado",
  syncOffline: "Sin conexión",

  snapshotPlaceholder: "Nombre de la copia (opcional)...",
  saveSnapshotShort: "Guardar",
  comparingBanner: "Comparando silueta:",
  hideLabel: "Ocultar",
  emptySnapshotsHint: "Todavía no hay copias guardadas. Pulsá Ctrl+S para guardar tu primera captura.",
  compareBtn: "Comparar",
  comparingBtn: "Comparando",
  restoreBtn: "Restaurar",
  deleteSnapshotTitle: "Borrar copia",
  kindManual: "Manual",
  kindAuto: "Auto",
  kindRestore: "Respaldo",

  rotateTool: "Rotar hueso (E)",
  moveTool: "Mover hueso (W)",
  spaceToggleTitle: "Espacio Local / Mundo (Q)",
  camThreeQuarter: "3/4",
  camFront: "Frente",
  camSide: "Lado",
  camTop: "Arriba",
  camPrefix: "Cámara",
  floorLockTitle: "Piso Fijo y Rig Inteligente (L): pies siguen al torso o quedan plantados",
  onionSkinTitle: "Comparar poses (G)",
  compareSideLabel: "Lado a lado",
  compareContourLabel: "Contorno",
  comparePinLabel: "Fijar",
  compareRefPrefix: "Ref",
  compareUnpinTitle: "Soltar referencia fijada",
  compareModeTitle: "Cambiar modo de comparación",
  compareNoKeysHint: "Sin keyframes adyacentes",
  trailsTitle: "Trayectorias 3D editables",
  onlyOneKey: "Solo 1 clave",
  smoothPrefix: "Suave",
  trailScopeTitle: "Alcance al editar el arco 3D: Solo 1 clave, Suave ±2f, Suave ±4f",
  dropToImport: "Soltá para importar al Estudio",
  hideCompareGhost: "Ocultar silueta de comparación",
  lockedBadge: "Bloqueado",
  unkeyedBadge: "Sin guardar · Pulsa K",
  cancelDragHint: "Clic derecho / Esc cancela",
  dragOrClickNode: "Arrastrá o clic para ejes X/Y/Z",
  precisionLabel: "0.2x",
  trailScopeShort: "Alcance",

  keyedBadge: "Con clave",
  resetLabel: "Reiniciar",
  resetTitle: "Reiniciar hueso en este frame (Alt+R)",
  tabPose: "Pose",
  tabCurve: "Curva",
  rotationLabel: "Rotación",
  offsetLabel: "Desplazamiento",
  anchorUnit: "Ancla",
  studsUnit: "Studs",
  smartRigLabel: "Rig Inteligente",
  activateFloorLock: "Activar Piso Fijo",
  smartRigOn: "ON",
  smartRigOff: "OFF",
  smartRigToggleTitle: "Activar o apagar Piso Fijo y Rig Inteligente (L)",
  smartRigTorsoHint: "Opciones de Torso",
  editTorsoBtn: "Ir al Torso",
  reattachSocketsLabel: "Reacoplar",
  reattachSocketsTitle: "Volver extremidades y cabeza a su socket R6 (pos 0,0,0)",
  modePinFeet: "Pies Fijos",
  modeFollow: "Seguir",
  modeFree: "Libre",
  pinFeetLabel: "Fijar Pies",
  pinFeetTitle: "OFF: pies siguen al Torso · ON: pies clavados al piso con auto-paso",
  autoHeadLabel: "Auto-Cabeza",
  autoHeadTitle: "Estabiliza la cabeza hacia el horizonte al inclinar o girar el Torso",
  hipPivotLabel: "Pivote Cadera",
  hipPivotTitle: "Rota el Torso apoyado en la cintura/pelvis sin desenganchar las piernas",
  isolateArmsLabel: "Aislar Brazos",
  isolateArmsTitle: "Mantiene los brazos fijos en el espacio al girar el Torso (también manteniendo Alt)",
  torsoPartHip: "Cadera",
  torsoPartShoulders: "Hombros",
  torsoPartTitle: "Elegí controlar Cadera/Torso o solo Hombros suaves",
  headLookAtLabel: "Mirada Fija",
  headLookAtTitle: "Clava la vista de la cabeza en un punto 3D arrastrable",
  applyLookAtClip: "Aplicar al Clip",
  headModeFree: "Libre",
  headModeHorizon: "Horizonte",
  headModeTarget: "Objetivo",
  stabilizeHeadClipBtn: "Estabilizar Cabeza en Clip",
  recenterLookAtBtn: "Centrar",
  autoShoulderLabel: "Auto-Hombro",
  autoShoulderTitle: "Acompaña cada giro de brazo con la clavícula y suave seguimiento de pecho",
  coupleShouldersClipBtn: "Acoplar Hombros al Clip",
  shouldersTrackLabel: "Hombros",
  shouldersTrackTitle: "Pista de Hombros (Torso + clavículas): clic para editar hombros suaves",
  keyShouldersTitle: "Guardar clave de Hombros (Torso + Brazos) aquí",
  tempoLabel: "Ritmo del Clip",
  tempoSlower: "-20% Lento",
  tempoFaster: "+20% Rápido",
  loopShortLabel: "Bucle",
  shiftDurHint: "Shift+Arrastrar escala claves al nuevo tiempo",
  armLagLabel: "Retraso de Brazo",
  armLagTitle: "Desfasá el brazo 1 o 2 fotogramas detrás del hombro y torso para un movimiento más orgánico (mantiene el hombro adelantado)",
  pinHandLabel: "Fijar Mano",
  pinHandTitle: "Mantiene esta mano clavada en el espacio al mover Torso u Hombros",
  counterBalanceLabel: "Contra-Balanceo",
  counterBalanceTitle: "Al mover una pierna, acompaña brazos y hombros en contrapeso",
  staggerOverlapLabel: "Desfasar Inercia (+1f)",
  comOverlayLabel: "Centro de Masa",
  shoulderReadoutPrefix: "Hombros",
  lookAtTargetReadout: "Punto de Mirada",
  completeCycleLabel: "Completar Ciclo L↔R",
  altArmsHint: "Alt: Brazos fijos",
  plantCenterFeet: "Plantar y Centrar Pies",
  plantCenterTitle: "Recentra las piernas bajo la cadera y planta la suela en Y = 0",
  breakdownerLabel: "Intermedio",
  scopeBone: "Hueso",
  scopeRig: "Rig",
  scopeClip: "Clip",
  easingStyleLabel: "Estilo de Curva",
  bezierTangentsLabel: "Tangentes Bézier",
  noKeyLabel: "Sin clave",
  trajectory3DPrefix: "Trayectoria 3D (hacia",
  pathAuto: "Auto",
  pathStraight: "Recto",
  pathCurved: "Curvo",
  arcDirAuto: "Auto",
  arcDirUp: "↑ Arriba",
  arcDirDown: "↓ Abajo",
  arcDirLeft: "← Izq",
  arcDirRight: "→ Der",
  arcDirOut: "↗ Fuera",
  arcDirIn: "↙ Dentro",
  amplitudeLabel: "Amplitud",
  simplifyBezierBtn: "Reducir a Bézier",
  simplifyBezierTitle: "Reduce claves densas a curvas Bézier limpias y editables",
  poseActionsLabel: "Acciones de Pose",
  propsKitLabel: "Kit de Props",
  attachGlbTitle: "Adjuntar modelo .glb personalizado",
  socketPrefix: "Anclaje",
  worldSocket: "Mundo",
  showProp: "Mostrar prop",
  hideProp: "Ocultar prop",
  removeProp: "Quitar prop",
  scaleLabel: "Escala",
  rigAppearanceLabel: "Apariencia del Rig",
  clipActionsLabel: "Acciones de Clip",
  mirrorWholeClip: "Espejar Clip Completo",
  restPoseAtFrame: "Pose Neutral en Frame",
  keyBoneLabel: "Clave Hueso",
  keyBoneTitle: "Guardar clave del hueso seleccionado (K)",
  keyAllLabel: "Clave Todo",
  keyAllTitle: "Guardar clave de los 7 huesos (Shift+K)",
  copyLabel: "Copiar",
  copyTitle: "Copiar pose completa (Ctrl+C)",
  pasteLabel: "Pegar",
  pasteTitle: "Pegar pose (Ctrl+V)",
  mirrorLabel: "Espejar",
  mirrorTitle: "Espejar pose Izquierda ↔ Derecha",
  mirrorAll: "Todo",
  mirrorArms: "Brazos",
  mirrorLegs: "Piernas",
  propNone: "Ninguno",
  propBoStaff: "Palo / Bastón",
  propKatana: "Katana",
  propBat: "Bate / Kanabo",
  propShield: "Escudo",
  propDummy: "Rival Dummy",

  dopeLabel: "Hojas",
  curveLabel: "Curvas",
  fullRigLabel: "Todo el Rig",
  fullRigTitle: "Fila maestra: arrastrá un diamante para mover los 7 huesos juntos",
  keyFullRigTitle: "Guardar pose completa de los 7 huesos aquí (Shift+K)",
  showBone: "Mostrar",
  hideBone: "Ocultar",
  lockBone: "Bloquear",
  unlockBone: "Desbloquear",
  deleteKeyHere: "Borrar clave en este frame",
  insertKeyHere: "Insertar clave aquí",
  rotDegLabel: "Rot °",
  normalizeAxes: "Normalizar Ejes",
  normalizedOn: "Escala Normalizada",
  normalizeTitle: "Escala cada eje independientemente para inspeccionar detalles finos",
  durLabel: "Dur",
  durTitle: "Clic para editar duración o arrastrar para ajustar",
  selectedShort: "sel",
  fitLabel: "Ajustar",
  fitTimelineTitle: "Encuadrar todo el clip en pantalla (Shift+Z)",
  zoomIn: "Acercar",
  zoomOut: "Alejar",
  firstFrame: "Ir al inicio (Home)",
  prevFrame: "Frame anterior (←)",
  playAnim: "Reproducir (Espacio)",
  pauseAnim: "Pausar (Espacio)",
  nextFrame: "Frame siguiente (→)",
  lastFrame: "Ir al final (End)",
  loopLabel: "Bucle (Shift+L)",
  autoKeyShort: "Auto",
  autoKeyOnTitle: "Auto-Clave ON (A): guarda cambios automáticamente",
  autoKeyOffTitle: "Auto-Clave OFF (A): modo borrador, pulsa K para guardar",
  speedTitle: "Velocidad de reproducción",
  deleteSelected: "Borrar",
  markerBtn: "Marcador",
  markerPlaceholder: "Golpe / Inicio",
  addBtn: "Añadir",
  retimeStart: "Escalar inicio",
  retimeEnd: "Escalar fin",

  projectModalTitle: "Proyecto y Archivos Externos",
  projectModalSub: "Abrí o guardá proyectos .r6proj.json, o importá desde Blender y Roblox Studio",
  projectSec1: "1 · Proyecto Completo (.r6proj.json) y Clip Local",
  clipsInWorkspace: "clips en espacio de trabajo",
  saveProjectBtn: "Guardar Proyecto",
  openProjectBtn: "Abrir .r6proj.json",
  saveClipLocalBtn: "Guardar Clip Local",
  projectSec2: "2 · Importar Animación o Prop 3D",
  simplifyOnImport: "Simplificar claves a Bézier limpio",
  dropOrChooseFile: "Arrastrá o elegí un archivo compatible",
  processingFile: "Procesando archivo...",
  chooseFile: "Elegir Archivo",
  importing: "Importando...",
  projectSec3: "3 · Clips en Espacio de Trabajo",
  activeBadge: "Activo",
  checkpointTitle: "Guardar Captura",
  checkpointPlaceholder: "Ej: Preparación limpia antes de impacto",
  cancelBtn: "Cancelar",
  saveSnapshotBtn: "Guardar Captura",

  projectsHeading: "Proyectos",
  newProjectBtn: "Nuevo proyecto",
  newProjectPlaceholder: "Nombre del proyecto...",
  switchProjectTitle: "Cambiar proyecto o crear uno nuevo",
  manageProjectsItem: "Organizar proyectos y carpetas...",
  renameLabel: "Renombrar",
  deleteLabel: "Borrar",
  foldersLabel: "Carpetas",
  allClipsLabel: "Todas",
  noFolderLabel: "Sin carpeta",
  newFolderBtn: "Carpeta",
  newFolderPlaceholder: "Nueva carpeta...",
  searchClipsPlaceholder: "Buscar clip...",
  moveToProjectLabel: "Mover a proyecto",
  moveToFolderLabel: "Carpeta",
  emptyProjectHint: "Este proyecto todavía no tiene clips. Creá uno arriba o importá un .blend / .rbxmx.",
  cannotDeleteLastProject: "No podés borrar el último proyecto",
  confirmDeleteClip: "¿Borrar clip",
  confirmDeleteProject: "¿Borrar proyecto completo",

  polishBtn: "Pulir",
  polishTitle: "Pulir fluidez estilo anime sin deformar bloques ni romper Roblox",
  polishAnime: "Anime Snappy",
  polishAnimeDesc: "Contraste explosivo + micro-asentamiento, sin blur ni gelatina",
  polishFlow: "Corrida Fluida C1",
  polishFlowDesc: "Loop continuo sin tirón + inercia + seguro de piso Roblox",
  polishClean: "Curvas Limpias",
  polishCleanDesc: "Solo suaviza curvas y wraps; tus poses quedan 100% intactas",
  polishIntensity: "Intensidad",
  applyPolishBtn: "Aplicar Pulido",
  clipUtilitiesLabel: "Utilidades de Ciclo e Inercia",
  advancedRigLabel: "Ajustes finos",
  shortcutsBtnTitle: "Guía rápida de atajos (?)",
  shortcutsModalTitle: "Atajos y Controles Rápidos",
  nowBarShoulders: "Hombros · Giro suave de pecho · Alt brazos fijos · Shift 0.2x",
  nowBarTorso: "Torso · Arrastrá para mover/girar · Alt brazos fijos · Piernas quietas",
  nowBarArm: "Brazo · Rotá en hombro · Fijar Mano clava en 3D · W offset libre",
  nowBarLeg: "Pierna · Rotá en cadera · Contra-Balanceo acompaña brazos",
  nowBarHead: "Cabeza · Rotá cuello · Mirada Fija clava ojos a un punto 3D",
  nowBarHeadHorizon: "Cabeza · Horizonte activo · Mantiene la vista estable al girar",
  nowBarHeadTarget: "Cabeza · Objetivo activo · Arrastrá la mira cian en el 3D",
  nowBarHeadFree: "Cabeza · Modo Libre · Rotá cuello o activá Horizonte / Objetivo",
  nowBarRoot: "Raíz (HRP) · Desplaza el personaje entero en la arena",
  nowBarLookAt: "Punto de Mirada · Arrastrá la cruz cian para apuntar los ojos",
  shortcutCatTransform: "Transformación",
  shortcutCatView: "Vista y Rig",
  shortcutCatTime: "Tiempo",
};

const EN: StudioStrings = {
  project: "Project",
  projectTitle: "Open Project, Save .r6proj.json or Import .blend/.rbxmx (Ctrl+O)",
  propsBtn: "Props",
  propsTitle: "3D Props & weapons kit",
  clipsHeading: "Clips",
  newClip: "New clip",
  newClipPlaceholder: "new-clip-name",
  create: "Create",
  duplicateClip: "Duplicate clip",
  snapshotsTitle: "Snapshots & Compare",
  saveCheckpoint: "Save Snapshot",
  undoNothing: "Nothing to undo",
  undoPrefix: "Undo",
  redoNothing: "Nothing to redo",
  redoPrefix: "Redo",
  toggleTimeline: "Toggle Timeline (T)",
  toggleInspector: "Toggle Inspector (I)",
  preferencesTitle: "Studio Preferences",
  languageLabel: "Language",
  langEs: "Español",
  langEn: "English",
  grid3DLabel: "3D Grid",
  bonesOverlayLabel: "3D Rig Bones",
  bonesTitle: "3D Rig Bones (B)",
  xrayRigLabel: "Rig X-Ray",
  exportLabel: "Export",
  exportLuau: "Luau Pose Module",
  exportRbxmx: "Roblox Studio XML",
  syncSaving: "Saving...",
  syncAi: "Synced",
  syncOffline: "Offline",

  snapshotPlaceholder: "Snapshot label (optional)...",
  saveSnapshotShort: "Save",
  comparingBanner: "Comparing ghost:",
  hideLabel: "Hide",
  emptySnapshotsHint: "No snapshots saved yet. Press Ctrl+S to save your first snapshot.",
  compareBtn: "Compare",
  comparingBtn: "Comparing",
  restoreBtn: "Restore",
  deleteSnapshotTitle: "Delete snapshot",
  kindManual: "Manual",
  kindAuto: "Auto",
  kindRestore: "Backup",

  rotateTool: "Rotate bone (E)",
  moveTool: "Move bone (W)",
  spaceToggleTitle: "Local / World Space (Q)",
  camThreeQuarter: "3/4",
  camFront: "Front",
  camSide: "Side",
  camTop: "Top",
  camPrefix: "Camera",
  floorLockTitle: "Floor Lock & Smart Rig (L): feet follow Torso or stay planted above Y=0",
  onionSkinTitle: "Compare poses (G)",
  compareSideLabel: "Side-by-side",
  compareContourLabel: "Contour",
  comparePinLabel: "Pin",
  compareRefPrefix: "Ref",
  compareUnpinTitle: "Unpin reference frame",
  compareModeTitle: "Switch pose compare mode",
  compareNoKeysHint: "No adjacent keyframes",
  trailsTitle: "Editable 3D Motion Trails",
  onlyOneKey: "1 Key Only",
  smoothPrefix: "Smooth",
  trailScopeTitle: "3D Arc edit scope: 1 Key Only, Smooth ±2f, Smooth ±4f",
  dropToImport: "Drop to import into Studio",
  hideCompareGhost: "Hide comparison ghost",
  lockedBadge: "Locked",
  unkeyedBadge: "Unkeyed · Press K",
  cancelDragHint: "Right-click / Esc cancels",
  dragOrClickNode: "Drag or click for X/Y/Z axes",
  precisionLabel: "0.2x",
  trailScopeShort: "Scope",

  keyedBadge: "Keyed",
  resetLabel: "Reset",
  resetTitle: "Reset bone at current frame (Alt+R)",
  tabPose: "Pose",
  tabCurve: "Curve",
  rotationLabel: "Rotation",
  offsetLabel: "Offset",
  anchorUnit: "Anchor",
  studsUnit: "Studs",
  smartRigLabel: "Smart Rig",
  activateFloorLock: "Enable Floor Lock",
  smartRigOn: "ON",
  smartRigOff: "OFF",
  smartRigToggleTitle: "Toggle Floor Lock & Smart Rig (L)",
  smartRigTorsoHint: "Torso options",
  editTorsoBtn: "Select Torso",
  reattachSocketsLabel: "Reattach",
  reattachSocketsTitle: "Snap limb & head sockets back to (0,0,0)",
  modePinFeet: "Pin Feet",
  modeFollow: "Follow",
  modeFree: "Free",
  pinFeetLabel: "Pin Feet",
  pinFeetTitle: "OFF: feet follow Torso · ON: feet pin to floor with auto-step",
  autoHeadLabel: "Auto-Head",
  autoHeadTitle: "Stabilizes Head toward horizon while tilting or twisting Torso",
  hipPivotLabel: "Hip Pivot",
  hipPivotTitle: "Pivots Torso rotation around the waist/pelvis so hips stay grounded",
  isolateArmsLabel: "Isolate Arms",
  isolateArmsTitle: "Keeps arms steady in world space while twisting Torso (or hold Alt)",
  torsoPartHip: "Hips",
  torsoPartShoulders: "Shoulders",
  torsoPartTitle: "Switch between Hips/Torso or smooth Shoulders control",
  headLookAtLabel: "Look-At",
  headLookAtTitle: "Lock Head gaze onto a draggable 3D world target",
  applyLookAtClip: "Apply to Clip",
  headModeFree: "Free",
  headModeHorizon: "Horizon",
  headModeTarget: "Target",
  stabilizeHeadClipBtn: "Stabilize Head in Clip",
  recenterLookAtBtn: "Center",
  autoShoulderLabel: "Auto-Shoulder",
  autoShoulderTitle: "Couples arm swings with natural clavicle push/pull and subtle chest twist",
  coupleShouldersClipBtn: "Couple Shoulders to Clip",
  shouldersTrackLabel: "Shoulders",
  shouldersTrackTitle: "Shoulders track (Torso + clavicles): click to pose upper chest smoothly",
  keyShouldersTitle: "Save Shoulders keyframe (Torso + Arms) here",
  tempoLabel: "Clip Tempo",
  tempoSlower: "-20% Slower",
  tempoFaster: "+20% Faster",
  loopShortLabel: "Loop",
  shiftDurHint: "Shift+Drag scales all keyframes proportionally",
  armLagLabel: "Arm Follow Lag",
  armLagTitle: "Delay arm swing 1 or 2 frames behind shoulder & torso lead for organic follow-through",
  pinHandLabel: "Pin Hand",
  pinHandTitle: "Anchors this hand in world space while moving Torso or Shoulders",
  counterBalanceLabel: "Counter-Swing",
  counterBalanceTitle: "Moving a leg swings opposite arm & shoulders automatically",
  staggerOverlapLabel: "Overlap Inertia (+1f)",
  comOverlayLabel: "Center of Mass",
  shoulderReadoutPrefix: "Shoulders",
  lookAtTargetReadout: "Look-At Target",
  completeCycleLabel: "Complete Cycle L↔R",
  altArmsHint: "Alt: Arms isolated",
  plantCenterFeet: "Plant & Center Feet",
  plantCenterTitle: "Re-centers legs beneath hips and plants sole at Y = 0",
  breakdownerLabel: "Breakdowner",
  scopeBone: "Bone",
  scopeRig: "Rig",
  scopeClip: "Clip",
  easingStyleLabel: "Easing Style",
  bezierTangentsLabel: "Bezier Tangents",
  noKeyLabel: "Unkeyed",
  trajectory3DPrefix: "3D Trajectory (to",
  pathAuto: "Auto",
  pathStraight: "Straight",
  pathCurved: "Curved",
  arcDirAuto: "Auto",
  arcDirUp: "↑ Up",
  arcDirDown: "↓ Down",
  arcDirLeft: "← Left",
  arcDirRight: "→ Right",
  arcDirOut: "↗ Out",
  arcDirIn: "↙ In",
  amplitudeLabel: "Amplitude",
  simplifyBezierBtn: "Simplify Bezier",
  simplifyBezierTitle: "Simplifies dense keyframes into clean editable Bezier curves",
  poseActionsLabel: "Pose Actions",
  propsKitLabel: "Props Kit",
  attachGlbTitle: "Attach custom .glb 3D model",
  socketPrefix: "Socket",
  worldSocket: "World",
  showProp: "Show prop",
  hideProp: "Hide prop",
  removeProp: "Remove prop",
  scaleLabel: "Scale",
  rigAppearanceLabel: "Rig Appearance",
  clipActionsLabel: "Clip Actions",
  mirrorWholeClip: "Mirror Whole Clip",
  restPoseAtFrame: "Rest Pose at Frame",
  keyBoneLabel: "Key Bone",
  keyBoneTitle: "Save keyframe for selected bone (K)",
  keyAllLabel: "Key All",
  keyAllTitle: "Save keyframes for all 7 bones (Shift+K)",
  copyLabel: "Copy",
  copyTitle: "Copy full pose (Ctrl+C)",
  pasteLabel: "Paste",
  pasteTitle: "Paste pose (Ctrl+V)",
  mirrorLabel: "Mirror",
  mirrorTitle: "Mirror Left ↔ Right pose",
  mirrorAll: "All",
  mirrorArms: "Arms",
  mirrorLegs: "Legs",
  propNone: "None",
  propBoStaff: "Bo Staff",
  propKatana: "Katana",
  propBat: "Bat / Kanabo",
  propShield: "Shield",
  propDummy: "Dummy Rival",

  dopeLabel: "Dope",
  curveLabel: "Curve",
  fullRigLabel: "Full Rig",
  fullRigTitle: "Master summary row: drag any diamond to move all 7 bones together",
  keyFullRigTitle: "Save full 7-bone pose here (Shift+K)",
  showBone: "Show",
  hideBone: "Hide",
  lockBone: "Lock",
  unlockBone: "Unlock",
  deleteKeyHere: "Delete keyframe here",
  insertKeyHere: "Insert keyframe here",
  rotDegLabel: "Rot °",
  normalizeAxes: "Normalize Axes",
  normalizedOn: "Normalized Scale",
  normalizeTitle: "Independently scale each axis to inspect subtle motion",
  durLabel: "Dur",
  durTitle: "Click to edit duration or drag to scrub",
  selectedShort: "sel",
  fitLabel: "Fit",
  fitTimelineTitle: "Fit entire clip in view (Shift+Z)",
  zoomIn: "Zoom In",
  zoomOut: "Zoom Out",
  firstFrame: "First frame (Home)",
  prevFrame: "Previous frame (←)",
  playAnim: "Play (Space)",
  pauseAnim: "Pause (Space)",
  nextFrame: "Next frame (→)",
  lastFrame: "Last frame (End)",
  loopLabel: "Loop (Shift+L)",
  autoKeyShort: "Auto",
  autoKeyOnTitle: "Auto-Key ON (A): records keyframes automatically",
  autoKeyOffTitle: "Auto-Key OFF (A): scratch mode, press K to key",
  speedTitle: "Playback speed",
  deleteSelected: "Delete",
  markerBtn: "Marker",
  markerPlaceholder: "Strike / Windup",
  addBtn: "Add",
  retimeStart: "Retime start",
  retimeEnd: "Retime end",

  projectModalTitle: "Project & External Files",
  projectModalSub: "Open or save .r6proj.json projects, or import from Blender and Roblox Studio",
  projectSec1: "1 · Full Project (.r6proj.json) & Local Clip",
  clipsInWorkspace: "clips in workspace",
  saveProjectBtn: "Save Project",
  openProjectBtn: "Open .r6proj.json",
  saveClipLocalBtn: "Save Local Clip",
  projectSec2: "2 · Import Animation or 3D Prop",
  simplifyOnImport: "Simplify keys to clean Bezier",
  dropOrChooseFile: "Drag & drop or choose a compatible file",
  processingFile: "Processing file...",
  chooseFile: "Choose File",
  importing: "Importing...",
  projectSec3: "3 · Workspace Clips",
  activeBadge: "Active",
  checkpointTitle: "Save Checkpoint",
  checkpointPlaceholder: "e.g. Clean windup before strike",
  cancelBtn: "Cancel",
  saveSnapshotBtn: "Save Snapshot",

  projectsHeading: "Projects",
  newProjectBtn: "New project",
  newProjectPlaceholder: "Project name...",
  switchProjectTitle: "Switch project or create new",
  manageProjectsItem: "Organize projects & folders...",
  renameLabel: "Rename",
  deleteLabel: "Delete",
  foldersLabel: "Folders",
  allClipsLabel: "All",
  noFolderLabel: "Uncategorized",
  newFolderBtn: "Folder",
  newFolderPlaceholder: "New folder...",
  searchClipsPlaceholder: "Search clip...",
  moveToProjectLabel: "Move to project",
  moveToFolderLabel: "Folder",
  emptyProjectHint: "This project has no clips yet. Create one above or import a .blend / .rbxmx file.",
  cannotDeleteLastProject: "Cannot delete the last remaining project",
  confirmDeleteClip: "Delete clip",
  confirmDeleteProject: "Delete entire project",

  polishBtn: "Polish",
  polishTitle: "Anime fluidity polish without rubber distortion (Roblox-safe)",
  polishAnime: "Anime Snappy",
  polishAnimeDesc: "Explosive snap spacing + crisp micro-settle, zero blur",
  polishFlow: "Fluid Loop C1",
  polishFlowDesc: "Seamless C1 loop + overlap inertia + Roblox floor safety",
  polishClean: "Clean Curves",
  polishCleanDesc: "Smooths curves & Euler wraps only; poses stay 100% intact",
  polishIntensity: "Intensity",
  applyPolishBtn: "Apply Polish",
  clipUtilitiesLabel: "Cycle & Inertia Tools",
  advancedRigLabel: "Fine controls",
  shortcutsBtnTitle: "Quick shortcuts guide (?)",
  shortcutsModalTitle: "Quick Shortcuts & Controls",
  nowBarShoulders: "Shoulders · Smooth chest twist · Alt isolate arms · Shift 0.2x",
  nowBarTorso: "Torso · Drag to pose · Alt isolate arms · Legs stay locked",
  nowBarArm: "Arm · Rotate shoulder · Pin Hand locks in 3D · W free offset",
  nowBarLeg: "Leg · Rotate hip · Counter-Swing moves opposite arm",
  nowBarHead: "Head · Rotate neck · Look-At locks gaze onto 3D target",
  nowBarHeadHorizon: "Head · Horizon Lock ON · Keeps gaze steady during twists",
  nowBarHeadTarget: "Head · Target Lock ON · Drag the cyan reticle in 3D",
  nowBarHeadFree: "Head · Free mode · Rotate neck or enable Horizon / Target",
  nowBarRoot: "Root (HRP) · Translates full character across the stage",
  nowBarLookAt: "Look-At Target · Drag cyan crosshair to aim character gaze",
  shortcutCatTransform: "Transform",
  shortcutCatView: "View & Rig",
  shortcutCatTime: "Timeline",
};

export const TRANSLATIONS: Record<StudioLocale, StudioStrings> = { es: ES, en: EN };

export function getStrings(locale: StudioLocale): StudioStrings {
  return TRANSLATIONS[locale] ?? ES;
}

const JOINT_LABELS_ES: Record<JointName, string> = {
  HumanoidRootPart: "Raíz (HRP)",
  Torso: "Torso",
  Head: "Cabeza",
  "Left Arm": "Brazo Izq",
  "Right Arm": "Brazo Der",
  "Left Leg": "Pierna Izq",
  "Right Leg": "Pierna Der",
};

const JOINT_LABELS_EN: Record<JointName, string> = {
  HumanoidRootPart: "Root (HRP)",
  Torso: "Torso",
  Head: "Head",
  "Left Arm": "Left Arm",
  "Right Arm": "Right Arm",
  "Left Leg": "Left Leg",
  "Right Leg": "Right Leg",
};

export function formatJointLabel(joint: JointName, locale: StudioLocale): string {
  return locale === "en" ? JOINT_LABELS_EN[joint] : JOINT_LABELS_ES[joint];
}

export function formatRelativeTime(iso: string, locale: StudioLocale): string {
  const diffSec = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (diffSec < 60) return locale === "es" ? `hace ${diffSec}s` : `${diffSec}s ago`;
  const min = Math.floor(diffSec / 60);
  if (min < 60) return locale === "es" ? `hace ${min}m` : `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return locale === "es" ? `hace ${hr}h` : `${hr}h ago`;
  return new Date(iso).toLocaleDateString();
}
