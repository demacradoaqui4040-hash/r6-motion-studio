# R6 Motion Studio — Manual Completo de UI, Motores de Fluidez, Props, Trayectorias 3D y API

Documentación técnica y de interfaz elemento por elemento de **R6 Motion Studio V2** (`tools/anim-studio`).

---

## 1. Arquitectura General y Tokens Visuales (`src/client/index.css`)

La interfaz sigue las guías **Material 3 Expressive (2025–2026)** y **Web / Chrome Modern Guidance**:

- **Paleta y Contraste APCA ($L_c \ge 60$)**:
  - Escenario radial 3D: `--bg-stage-center: #1a1c22` → `--bg-stage-edge: #0c0d10`.
  - Paneles y barras: `--bg-panel: #16171b`, `--bg-panel-deep: #111216`, `--bg-elevated: #202229`.
  - Líneas separadoras (`hairlines`): `--hairline: rgba(255, 255, 255, 0.09)`, `--hairline-strong: rgba(255, 255, 255, 0.16)`.
  - Texto primario `#eceef2`, secundario `#a4aab8`, atenuado `#767d8d`.
  - Acentos de eje: X `#ff453a` (rojo), Y `#32d74b` (verde), Z `#0a84ff` (azul); acento principal `#e5484d`; Bézier activo `#30d158`; foco accesible `:focus-visible` `#38d9ff` (2px).
- **Física de Movimiento (M3 Expressive Motion)**:
  - `--motion-spatial-fast: 190ms cubic-bezier(0.38, 1.21, 0.22, 1)` (micro-respuesta `.studio-spring-fast` con `scale(0.97)` al presionar).
  - `--motion-spatial-default: 340ms cubic-bezier(0.42, 1.67, 0.21, 0.9)`.
  - `--motion-effects-fast: 140ms cubic-bezier(0.2, 0, 0, 1)`.
  - Respeto estricto a `@media (prefers-reduced-motion: reduce)` anulando duraciones de transición/animación.
- **Recuperación ante fallos (`StudioErrorBoundary.tsx`)**:
  - Envuelve tanto toda la app como de forma aislada el `<ViewportStage>` WebGL.
  - Si Three.js o un render falla, muestra diálogo con botón **Reintentar** (`RotateCcw`) y **Descargar Backup JSON** (`Download`) para exportar el `RigClip` actual sin perder trabajo.

---

## 2. Barra Superior de Comandos (`TopCommandBar.tsx`)

Altura fija `48px` (`h-12`), fondo `#16171B`, borde inferior `1px` `border-white/[0.09]`. Se organiza en **4 grupos** funcionales separados por líneas verticales (`border-white/[0.08]` / `w-px h-5`):

### Grupo 1 — Proyecto, Clip Activo e Historial (izquierda)
1. **Emblema y Título**: Cuadrado redondeado `#E5484D/18` con núcleo rojo + texto `R6 Motion Studio` (visible en `xl`).
2. **Botón `Proyecto`** (`FolderOpen` cian `#7BD8FF`, `h-8`, atajo `Ctrl+O`): Abre el modal `ProjectModal` para guardar/abrir `.r6proj.json`, importar `.blend`/`.rbxmx`/`.glb` o cambiar de clip.
3. **Línea divisoria vertical**: `w-px h-5 bg-white/[0.09]`.
4. **Selector de Clip Activo**: Menú `<select>` (`bg-[#202229]`, flecha `ChevronDown`) que carga cualquiera de los clips almacenados en `clips/`.
5. **Botón Nuevo Clip (`+`)**: Ícono `Plus` (`32×32px`); abre un campo rápido inline para crear un clip vacío de 30f @ 60fps.
6. **Píldora de Historial / Takes**: Íconos `GitBranch` + nombre de rama activa (p. ej. `main`) + `History` + contador de snapshots (`Ctrl+H`); abre el cajón lateral `VersionDrawer`.
7. **Botón Snapshot Rápido**: Ícono `Camera` (`Ctrl+S`); abre el diálogo de checkpoint etiquetado sin interrumpir la sesión.

### Grupo 2 — Transporte y Tiempo (centro, delimitado por `border-x`)
1. **`SkipBack`** (`←`): Retrocede 1 frame y pausa la reproducción.
2. **`Play` / `Pause`** (`Space`): Reproduce/pausa en tiempo real a FPS del clip; resalta en rojo `#E5484D` con brillo al reproducir.
3. **`SkipForward`** (`→`): Avanza 1 frame y pausa.
4. **`Repeat`** (`Shift+L`): Alterna reproducción en bucle (`clip.loop`), tintado en verde `#32D74B` cuando está activo.
5. **Selector de Velocidad**: `<select>` con `0.25x`, `0.5x`, `1x`, `1.5x` en fuente tabular.
6. **Lectura Temporal (`font-mono-tabular`)**: Muestra `fXX / duración` + tiempo exacto en segundos (`0.30s`).

### Grupo 3 — Edición Rápida
1. **`Undo2` (`Ctrl+Z`)** y **`Redo2` (`Ctrl+Y` / `Ctrl+Shift+Z`)**: Deshacen o rehacen transacciones completas (incluyendo gestos continuos de gizmo, trayectoria 3D o handles Bézier). Tooltip indica la etiqueta exacta de la acción.
2. **Botón Paleta (`Command` + `Ctrl+K`)**: Abre `CommandPalette` para buscar huesos, clips, takes, props, exportación y curvas por texto.
3. **Ciclo de Skin**: Alterna `Skin: Mannequin` → `Skin: Clean` → `Skin: Sumo` → `Skin: UV`.
4. **Espejar Pose (`FlipHorizontal2`)**: Invierte simétricamente `Left <-> Right` en el frame actual.
5. **Píldora de Prop Activo (`Sword`)**: Muestra el nombre del prop equipado (`Palo / Bo Staff`, `Katana`, etc. o `Sin Prop`) y alterna su visibilidad rápida (`P`).

### Grupo 4 — Estado, Vistas y Exportar (derecha)
1. **Indicador Live Sync / Guardado**:
   - Punto `#32D74B` (`Saved`): sincronizado con el daemon (`127.0.0.1:4177`).
   - Punto `#FF9F0A` (`Saving...`): escritura debounced en vuelo.
   - Pulso rojo (`AI Sync`): cambio recibido vía WebSocket desde CLI / MCP / importación.
   - `WifiOff` (`Offline`): modo sin conexión al daemon.
2. **Toggle Timeline (`PanelBottom`, `T`)** y **Toggle Inspector (`PanelRight`, `I`)**.
3. **Menú `Exportar`** (botón rojo `#E5484D` con `Download` + `ChevronDown`):
   - Se abre/cierra por clic, tecla `Escape` o clic fuera (`mousedown` global; **sin** `onMouseLeave` accidental).
   - Opciones separadas en 3 bloques por líneas `border-t border-white/[0.08]`:
     - **Proyecto Completo (`.r6proj.json`)** — descarga paquete multi-clip + props + ajustes de vista.
     - **Guardar Clip Local (`.moonanim`)** — File System Access API (`showSaveFilePicker`) o descarga directa.
     - **Luau Pose Module (`.luau`)** — módulo Luau con keyframes listos para Roblox.
     - **Roblox Studio XML (`.rbxmx`)** — `KeyframeSequence` importable en Explorer.
     - **Roblox RbxAnim JSON (`.rbxanim`)** — secuencia serializada en disco + copia descargable.
     - **Auto-Clean → Bézier (`Sparkles`)** — comprime todas las pistas a curvas Bézier editables (Ramer-Douglas-Peucker).

---

## 3. Escenario 3D Interactivo (`ViewportStage.tsx` + `src/client/viewport/`)

Motor Three.js dividido en módulos especializados:
- `PropFactory.ts`: constructores procedurales de props, presets de agarre y cómputo de punta de arma.
- `VfxRenderer.ts`: shaders GLSL de slash anime, anillos de choque y rayas cinéticas 2D.
- `RigStageHelpers.ts`: iluminación de estudio 3 puntos, piso radial de arena, materiales del rig, deformación FK e impulso/shake de cámara.

### A. Píldoras Flotantes Arriba a la Izquierda (`glass-pill`, `h-8`)
1. **Caja de Gizmo FK**:
   - `Rotar` (`RotateCw`, `E`): rotación local/mundo libre de gimbal sobre el pivote exacto Motor6D (`p0 + pos`).
   - `Mover` (`Move`, `W`): traslación de `HumanoidRootPart` o desplazamiento (`smear/offset`) relativo al padre.
   - `LCL` / `WLD` (`Q`): espacio local del hueso vs ejes globales.
   - *Mantener `Shift` durante cualquier arrastre reduce la sensibilidad a `0.2x`; clic derecho o `Escape` cancela la transacción sin ensuciar el Undo.*
2. **Caja de Cámaras Rápidas**: `3/4` (`1`), `Front` (`2`), `Side` (`3`), `Top` (`4`) con interpolación cúbica suave de `220ms` (`F` enfoca el hueso seleccionado).
3. **`Floor Lock` / `Floor Free`** (`Lock`/`Unlock`, `L`): impide que `FootY` baje de `0` y flexiona rodillas hacia adelante al agachar el `Torso`.
4. **`Auto-Key` / `Scratch (K)`** (`A`): en modo `Auto-Key` (punto verde) cada movimiento crea/actualiza keyframe automáticamente; en `Scratch` (punto naranja) podés probar poses libres y presionar `K` cuando quieras grabarlas.
5. **`IK Pins`** (`Anchor`, `Shift+I`): activa **4 pines IK esféricos cian con halo** en `Left Arm`, `Right Arm`, `Left Leg` y `Right Leg`. Al hacer clic en un pin, `TransformControls` se acopla en modo traslación mundial y apunta la extremidad mediante `solveLimbIkTarget`.
6. **Píldora de Comparación de Versión (`Ghost` esmeralda)**: aparece solo cuando se activa *Compare Ghost* en `VersionDrawer`, con botón `×` para ocultarlo.

### B. Píldora Flotante Arriba a la Derecha (`glass-pill`, `h-8`)
1. **`Trails`** (`Spline`) + **`1 Punto` / `Suave ±2f` / `Suave ±4f`**:
   - Dibuja la trayectoria 3D únicamente del **hueso seleccionado** (su punta o centro en `Torso` / `HRP`) coloreada por velocidad instantánea: cian lento (`#38D9FF`) → dorado medio (`#FFD60A`) → coral rápido (`#FF453A`), más el arco visual del arma equipada.
   - **Edición en Tiempo Real Aislada (solo keyframes reales, 1 punto por defecto)**:
     - **Únicamente los keyframes reales** muestran rombos/nodos interactivos sobre la línea (sin bolitas intermedias entre keyframes; presioná `K` si querés agregar un nuevo punto controlable en otro frame).
     - Al pasar el cursor sobre un keyframe se muestra arriba el cartel `Keyframe fXX · <Hueso> · Solo este keyframe`.
     - **Arrastre directo**: clic izquierdo + arrastrar sobre un nodo mueve estrictamente ese único frame sobre el plano de cámara (`solveJointTrajectoryTarget` + `sculptClipTrajectory` con `falloffFrames = 0`), sin arrastrar frames vecinos ni otros huesos.
     - **Gizmo X/Y/Z por nodo**: un clic limpio fija los ejes mundiales `X/Y/Z` sobre ese keyframe (`trailProxy`) para mover únicamente ese punto en el eje elegido.
     - **`1 Punto` → `Suave ±2f` → `Suave ±4f`**: por defecto inicia en **`1 Punto`**; si querés editar un tramo entero con caída coseno opt-in, podés ciclar a `Suave ±2f` o `Suave ±4f`.
2. **`Ghost`** (`Ghost`, `G`): Onion Skinning de frames vecinos (`t-4`, `t-2` en azul; `t+2`, `t+4` en rojo).
3. **`CoM`** (`Activity`, `H`): plomada vertical naranja desde el Centro de Masa al piso + anillos en pies (verde = apoyado, gris = en el aire, rojo = penetrando suelo `FootY < -0.05`).
4. **Prop Rápido** (`Sword`, `P`): muestra el prop activo o equipa/alterna `Palo / Bo Staff`.
5. **`FX`** (`Zap`, `X`): habilita slashes esculpidos, impact frames de alto contraste y líneas de velocidad radiales.
6. **`Grid3x3`**: muestra u oculta la grilla radial de suelo.

### C. HUD Central, Drag & Drop y Telemetría Inferior
- **Cartel Central de Arrastre (`dragReadout`)**: aparece centrado arriba durante cualquier manipulación 3D mostrando hueso/modo, delta/coordenadas, indicador `0.2x` (`Shift`) y ayuda `RMB / Esc cancela`.
- **Zona Drag & Drop**: al arrastrar un archivo `.r6proj.json`, `.blend`, `.rbxmx`, `.rbxanim`, `.moonanim.json` o `.glb` sobre el visor, aparece un overlay cian (`Upload`) que lo importa automáticamente al soltar.
- **Barra de Telemetría Inferior Izquierda**: muestra hueso activo (`Box` rojo), ángulos `Rotación XYZ°`, `FootY` (`#32D74B` o `#FF453A`), balance (`Compass` + `balanceStatus`), píldora `IK PIN · <limb>` si hay pin activo, aviso `UNKEYED · Presioná K` en modo Scratch, o alerta `OBB` si dos partes del cuerpo se intersectan.

---

## 4. Panel Inspector Derecho (`InspectorPanel.tsx`, `278px`)

Dividido en **7 bloques verticales** separados por `border-b border-white/[0.08]`:

1. **Encabezado de Foco**: Nombre del hueso, nombre Roblox Motor6D (`RootJoint`, `Right Shoulder`, etc., o `WorldRoot`) y botón `Reset` (`RotateCcw`).
2. **Selector Silueta R6**: Esquema clicable con `Head`, fila `R Arm` / `Torso` / `L Arm`, fila `R Leg` / `L Leg` y píldora `Root (HRP)`.
3. **Rotación (`XYZ °`) & Offset (`Studs`/`Anchor`)**: Tres cajas `ScrubNumber` por bloque codificadas en X rojo `#FF453A`, Y verde `#32D74B` y Z azul `#0A84FF`. Arrastre horizontal para ajustar (`Shift` = `0.25x`), doble clic para escribir número exacto.
4. **Timing & Bézier**:
   - Muestra frame actual (`fXX`) e indicador `KEYED` si existe keyframe.
   - Select de **Easing**: `Linear`, `Constant`, `Sine`, `Quad`, `Cubic`, `Quart`, `Back`, `Elastic`, `Bounce`, `Spline` (Monotonic Fritsch-Carlson sin overshoot) y `Bezier` (cúbica con tangentes 2D reales).
   - Selector de dirección: `Out`, `In`, `InOut`.
   - **Modos de Tangente Bézier**:
     - `Auto` (`auto_clamped`): calcula pendientes monótonas libres de rebote.
     - `Aligned`: tangentes de entrada y salida colineales (giros suaves).
     - `Vector`: tangentes lineales apuntando al vecino.
     - `Free`: esquina rota independiente entre entrada y salida.
   - **Forma del Tramo 3D (`Auto` | `Recto` | `Curvo`)**:
     - `Auto`: interpolación natural Slerp / Bézier sin forzar cuerda ni arco extra.
     - `Recto`: fuerza la punta (o centro en `Torso`/`HRP`) a viajar en **línea recta real 3D** hasta el keyframe seleccionado.
     - `Curvo`: despliega selector de **Dirección del Arco** (`Auto`, `↑ Arriba`, `↓ Abajo`, `← Izq`, `→ Der`, `↗ Fuera`, `↙ Dentro`) y slider de **Amplitud** (`0.10..2.00` studs) para curvar el arco exactamente hacia donde elijas.
   - Vista SVG previa + botones **`Auto`** (`Wand2`, `Auto Inteligente` que asigna *holds*, golpes rectos `Quad In` y frenados `Cubic Out`) y **`Clean`** (`Sparkles`, `Auto-Clean → Bézier`).
5. **Breakdowner (Tween Machine)**:
   - Toggle de alcance: `Hueso` (solo hueso activo) o `Rig` (todo el personaje).
   - Slider `-20% .. 120%` en transacción única (`beginTransaction` → `previewBreakdown` → `commitTransaction`), soportando anticipación negativa (`< 0%`) y overshoot (`> 100%`).
   - Presets instantáneos de 1 clic: `-10%`, `25%`, `50%`, `75%`, `110%`.
6. **Kit de Assets & Props (`Sword` + `+.GLB`)**:
   - Selector de 6 presets: `Ninguno`, `Palo (Bo)` (`bo_staff`), `Katana`, `Bate` (`bat`), `Escudo` (`shield`), `Dummy` (`dummy_rival`), más carga de cualquier `.glb`/`.gltf` externo.
   - Tarjeta de prop activo: selector de Socket (`Right Arm`, `Left Arm`, `Torso`, `World`), visibilidad (`Eye`/`EyeOff`), eliminar (`Trash2`), **Grips preconfigurados** (p. ej. `Centro (Guardia)`, `Punta Larga`, `Horizontal`, `En Espalda` para Bo Staff) y slider de `Escala` (`0.30x..2.20x`).
7. **Acciones de Pose & Pro Helpers**:
   - `Key Bone` (`K`), `Key All` (`Shift+K`), `Plant Pies` (`ArrowDownToLine`), `Espejar` (`FlipHorizontal2`).
   - Botones de flujo clip completo: `Auto-Clean Clip` (`Sparkles`) y `Auto Inteligente` (`Wand2`).
   - Desplegable `Pro Helpers & IK Presets`: `Plant Keep Drop`, `Drop + Knees`, `Waist Pivot`, `IK Jab Reach`, `Espejar Clip Completo`, `Rest Pose en Frame Actual`.

---

## 5. Línea de Tiempo y Editor de Curvas Bézier (`TimelinePanel.tsx`, `260px`)

### Columna Izquierda (`206px`)
- **Encabezado (`h-[52px]`)**: Título `R6 Hierarchy`, selector `Dope` / `Curve` (`C`), FPS y conteo de claves seleccionadas.
- **Modo `Dope`**: Lista de los 7 huesos con flecha activa (`ChevronRight`), contador de keyframes y botón diamante (`Diamond`, relleno `#FF9F0A` cuando existe clave en el frame actual).
- **Modo `Curve`**: Controles de curva para el hueso seleccionado:
  - Toggle `Rot °` / `Offset`.
  - Filtros `X`, `Y`, `Z` con colores de eje.
  - **`Normalize`**: reescala verticalmente cada eje activo a su propio rango min/max para editar detalles finos sin que un eje grande aplaste a los demás.
  - **`Auto-Clean`**: simplifica la pista seleccionada a curvas `Bezier` espaciadas.
  - Barra rápida de tangentes `Auto` / `Algn` / `Vec` / `Free`.
- **Pie (`h-7`)**: Input `Dur` (`6..600` frames) y botones `ZoomOut` / `ZoomIn`.

### Lienzo Derecho
- **Barra de Marcadores (`h-7`)**: Botón `+ Marker @ fXX`, botón `Borrar (N)` cuando hay claves seleccionadas, e indicación contextual de controles.
- **Regla Escalonada sin Solapamiento (`h-[52px]`)**:
  - `packRulerLanes` distribuye etiquetas de combate azules y cues `FX` dorados (`Flame`) en hasta 3 carriles verticales sin superponerse jamás.
  - Clic izquierdo o arrastre en regla mueve el playhead rojo (`#E5484D`); clic derecho en marcador lo elimina.
  - Al seleccionar ≥ 2 frames distintos aparece la barra naranja de **Retime** con manijas laterales para estirar o comprimir tiempos proporcionalmente.
- **Vista `Dope Sheet`**: Rombos coloreados según `EASING_BADGE_COLORS` (`Bezier` = verde `#30D158`). `Shift+Clic` suma selección, `Alt+Drag` duplica claves, arrastre en fondo vacío abre caja **Marquee**.
- **Vista `Curve Editor (Bézier)`**:
  - Muestreo en subframes cada `0.25` frames (`sampleTrackAtFrame`).
  - Nodos circulares arrastrables verticalmente.
  - **Manejadores de Tangente 2D Interactivos**: líneas punteadas con nodo **In** (anillo verde `#30D158`) y nodo **Out** (anillo cian `#38D9FF`) editables en tiempo real con Respuesta `Aligned` / `Free` dentro de 1 sola entrada de Undo.

---

## 6. Gestor de Proyectos, Blender Import y API Backend

### Modal `ProjectModal.tsx` (`Ctrl+O`)
1. **Proyecto Completo (`.r6proj.json`) & Clip Local**:
   - `Guardar Proyecto` / `Abrir .r6proj.json` / `Guardar Clip Local`.
2. **Importar Animación o Prop 3D**:
   - Dropzone / selector compatible con `.blend`, `.rbxmx`, `.rbxanim`, `.moonanim.json`, `.glb`/`.gltf` y toggle `"Simplificar keyframes a Bézier limpio"`.
3. **Clips en Workspace**:
   - Buscador/selector directo con estado Activo, frames, FPS, loop y creación rápida de nuevo clip.

### Rutas del Daemon (`src/server/daemon.ts` · `127.0.0.1:4177`, límite body `64MB`)
| Método | Endpoint | Función |
| --- | --- | --- |
| `POST` | `/api/import/blend` | Extrae acción R6 desde Blender headless (`src/server/blendImport.ts`) usando Euler intrínseco XYZ con validación round-trip y simplificación Bézier opcional. |
| `POST` | `/api/import/clip` | Importa buffers/texto `.rbxmx`, `.rbxanim` o `.moonanim.json` al workspace y emite sync WebSocket. |
| `GET` | `/api/project/export` | Empaqueta todos los clips del workspace, props y foco activo en `StudioProject` (`format: "r6-motion-project"`). |
| `POST` | `/api/project/import` | Restaura todos los clips de un `.r6proj.json`, activa el clip principal y actualiza clientes por WebSocket. |
| `GET/PUT/DELETE` | `/api/clips/:name` | Lectura (con `?telemetry=1`), guardado con `props` + tangentes Bézier y auto-versionado. |
| `GET/POST` | `/api/clips/:name/versions` | Historial de checkpoints manuales/automáticos y restauración no destructiva (`/versions/:id/restore`). |
| `POST` | `/api/clips/:name/branches` | Creación, cambio y borrado de Takes / ramas (`branches`). |

---

## 7. Guía Rápida de Atajos de Teclado (`src/client/App.tsx`)

| Atajo | Acción | Atajo | Acción |
| --- | --- | --- | --- |
| `Space` | Play / Pausa | `Ctrl+O` | Abrir `ProjectModal` |
| `←` / `→` | Frame -1 / +1 (`Shift` ±5f) | `Ctrl+Alt+S` | Guardar Proyecto (`.r6proj.json`) |
| `[` / `]` | Saltar a keyframe anterior / siguiente | `Ctrl+S` | Crear Snapshot / Checkpoint |
| `K` / `Shift+K` | Keyframe hueso actual / todos (7 huesos) | `Ctrl+H` | Abrir Historial y Takes |
| `A` | Alternar `Auto-Key` / `Scratch` | `Ctrl+K` | Paleta de Comandos |
| `L` | Alternar `Floor Lock` | `Ctrl+Z` / `Ctrl+Y` | Deshacer / Rehacer |
| `Shift+I` | Mostrar / ocultar `IK Pins` 3D | `Ctrl+C` / `Ctrl+V` | Copiar / Pegar pose o keyframes |
| `E` / `W` / `Q` | Rotar / Mover / Local-World | `Shift+D` | Duplicar claves seleccionadas (+2f) |
| `G` / `H` / `X` | Ghosts / CoM / Anime FX | `C` | Alternar Timeline `Dope` ↔ `Curve` |
| `P` | Alternar visibilidad de Prop rápido | `I` / `T` | Mostrar / ocultar Inspector / Timeline |
| `1` `2` `3` `4` | Cámaras `3/4`, `Front`, `Side`, `Top` | `F` | Enfocar cámara en hueso activo |
| `Tab` | Ciclar entre los 7 huesos R6 | `Delete` | Borrar keyframes seleccionados |
