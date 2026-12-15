export type R6PlaybookTopic =
  | "all"
  | "fake_joints"
  | "timing"
  | "overlapping"
  | "combat_recipes"
  | "locomotion_and_juice"
  | "anime_fx"
  | "mcp_rules";

export const R6_MCP_COMPACT_INSTRUCTIONS = [
  "R6 Motion Studio — Creative Pro R6 & Anime FX Playbook:",
  "- Exact Axes & Rotation Signs: -Z=Forward, +Y=Up, +X=Right. Pitch: on Head/Torso (tip +Y), -X pitches FORWARD (chin DOWN) and +X leans BACK; on Arms/Legs (tip -Y), +X swings FORWARD (-Z) and -X swings BACK (+Z). Yaw: +Y turns LEFT, -Y turns RIGHT. Keep HumanoidRootPart at [0,0,0]; animate translation in Torso.",
  "- ANTI-PENDULUM & TORSO-BASE RULE (HOW PRO R6 LOOKS NATURAL): Never swing rigid R6 arms in a circular shoulder pendulum (-50deg -> 0deg -> +90deg like a dangling clock hand) or oscillate legs purely from one hip hinge! Exporters (.luau/.rbxanim/.rbxmx) compile BOTH pos AND rotDeg cleanly: (1) Aim the punching block forward like a forearm (+66..+92deg), pull Arm BACK (+Z) & LOW (-Y beside ribs, pos.x>=+0.10..+0.14 clearance) -> (2) Drop Torso low (+2..4f later) -> (3) Push Torso forward staying low -> (4) Fire strike STRAIGHT along -Z fastest in final stretch -> (5) Slight lift overshoot & curved guard return. Drive Walks/Runs from Torso Figure-8 first, and Jumps/Dashes from Squash -> Airborne Parabola -> Cushion Squash -> Rebound.",
  "- GAME ANIMATION != REAL LIFE (SAKURAI READABILITY RULE): Real punches are compact; 3D game cameras need exaggerated silhouettes, torso-first torque, weight drop onto the lead leg, bowstring off-hand pullback, FINAL-STRETCH WHIP (`Cubic/Quart In` on impact key so the last frames hit fastest!), and a SEPARATE relaxed recovery path.",
  "- JUMP-DASHES ARE REAL PARABOLIC LEAPS (ZERO LINEAR SLIDES / STIFF STRETCHED FEET): Crouch deep first -> push off into an unmistakable airborne parabola (`Out` up to apex, `In` falling down, BOTH knees tucked clean off the ground—never stretch one straight leg on the floor or hover flat!) -> ground touch -> deep landing squash (`amortiguacion`) -> upward elastic rebound -> settle.",
  "- SUBTLE HEAD & NECK REACTION (SMOOTHNESS SECRET): Head MUST follow strike momentum—never freeze at [0,0,0] or pitch chin-up (+X) at impact! Tuck chin subtly forward (-X: -4..-12deg relative) + tiny forward neck push (Head.pos.z: -0.04..-0.09 st) staggered +1..2f behind Torso, then rebound. NOTE: `style.torsoBend > 0` auto-tilts Head +13*b UP for sprint gaze, so manually pitch Head forward on strikes!",
  "- FULL CREATIVE FREEDOM (ZERO COOKIE-CUTTER POSES): Never reuse canned/static guards or fixed degree presets across clips. Choreograph bold, original, asymmetric silhouettes via direct FK (`pos`/`rotDeg`), optional `style` helpers (`leftKneeTuck`, `leftKneeBendDeg`/`rightKneeBendDeg`, `waistPivot`, `leftElbowFold`, `torsoSquash`, `contraTwist`, `torsoBend`, `shoulderClearance`), or `ik` (`preserveTorsoDrop: true` keeps crouch!).",
  "- NEVER leave robotic uniform speed or dead static holds: pair asymmetric 40/10/45 timing + `anim_edit_keyframes` (`insert_overshoot`, `insert_hitstop`, `moving_hold`, `stepped_bake` 'on 2s', `subdivide_keys`, `stagger`), plus 1-3f stylized broken-joint thrusts.",
  "- OPTIONAL ANIME IMPACT FRAMES & STAGE FX (`clip.fx`): When anime impact/VFX polish is requested, author `impact_flash`, `shockwave`, `smear_arc`, and `camera_punch` via `anim_batch_keyframes` or `anim_edit_clip_meta`.",
  "- Call `anim_playbook` anytime for deeper technique & FX schemas, and verify visually via `anim_inspect_telemetry(sampleStep:1)` + `anim_capture_strip`.",
].join("\n");

const SECTIONS: Record<Exclude<R6PlaybookTopic, "all">, string> = {
  fake_joints: `## 1. FAKING KNEES, ELBOWS, NECK WHIP, CONTRAPPOSTO & WEIGHT ON BLOCKY R6
R6 limbs are rigid 1x2x1 boxes with single sockets. Real-life tight form disappears on a 3D game camera ("Too Much Is Just Right") — sculpt readable silhouettes and subtle physical follow-through:
- **Fake Knee Bend & Knee-Forward on Crouch (\`-X\` rotDeg + \`solveKneeBentFoot\` + \`preserveTorsoDrop\`)**: On Arms/Legs (\`tip -Y\`), **\`+X\` swings the FOOT forward (\`-Z\`)** and pushes the top of the thigh *back*, whereas **\`-X\` (\`rotDeg[0] = -12..-28deg\`) projects the top of the thigh ("knee") FORWARD (\`-Z\`)** ahead of the torso while local \`Leg.pos\` locks the foot sole onto \`floorY = 0\`! Whenever dropping \`Torso.pos.y\` (\`<= -0.17\` / \`torsoY <= 2.83\`), NEVER leave legs vertical or compensate by letting \`anim_pin_feet\` raise \`Torso\` back up: pass \`style.leftKneeBendDeg / rightKneeBendDeg\`, \`style.torsoSquash\`, or \`ik.preserveTorsoDrop: true\` / \`anim_pin_feet(preserveTorsoDrop: true)\` so knees project forward naturally (\`kneeFwdZ > 0.14st\`) and \`Torso\` keeps its crouch depth. Reserve \`rotDeg[0] > 12deg\` \`+18deg\` tucks for airborne kicks/leaps.
- **Waist-Pivot Tilt/Roll (\`style.waistPivot: true\`)**: Rotating \`Torso\` around its belly center \`[0,0,0]\` pushes hips sideways/back opposite the lean! Pass \`style.waistPivot: true\` (or call \`applyWaistPivotCompensation\`) so \`Torso.rotDeg[0]\`/\`[2]\` pivots cleanly around the waist \`[0, -1, 0]\` over the feet with \`±0.54\` thigh clearance.
- **Fake Elbow Bend (Guard & Forearm-Forward Posture)**: Never dangle a punching R6 arm through vertical \`0deg\` or swing \`-50deg\` upward like a clock pendulum! Orient the punching block tip forward (\`Arm.rotDeg[0] ~ +66..+92deg\`) like a bent forearm; raise/shield \`Arm.pos.y (+0.18..+0.35)\` in guard or tuck **back & low beside the ribs** (\`Arm.pos.z: +0.35..+0.50\`, \`Arm.pos.y: -0.18..-0.24\`, lateral \`pos.x: +/-0.10..0.14\` rib clearance) during punch windup so \`Arm <-> Torso\` stays collision-free. Helper: \`style.leftElbowFold / rightElbowFold > 0\`.
- **Forward-Aimed Piston / "Broken Joint" Smear Punch Thrust**: All three exporters (\`.luau\`, \`.rbxanim\`, \`.rbxmx\`) encode full \`pos\` + \`rotDeg\` on \`Motor6D.Transform\`. Pull the forward-aimed forearm block back & low beside ribs first, drop & drive \`Torso\` forward low, then slide \`Arm.pos.z\` forward (\`-0.35..-0.65 st\`) fastest on impact alongside torso yaw (\`+/-25..45deg\`), lift lightly, and return along a separate guard curve. Helper: \`style.rightElbowFold < 0\` (down to \`-1\`).
- **Subtle Head & Neck Secondary Reaction (\`Head.rotX < 0\` + \`Head.pos.z < 0\`)**:
  - **Rotation sign trap**: In R6 FK, \`Head.rotDeg[0] < 0\` (\`-X\`) pitches the chin **DOWN / forward**; \`+X\` pitches chin **UP / back**. Furthermore, \`style.torsoBend > 0\` auto-adds \`Head.rotX += 13*b\` to preserve forward sprint gaze!
  - On jabs, crosses, and slams, **override** that lift: lag \`Head\` by \`+1..2f\` via \`stagger\` and add a subtle forward chin-tuck (\`-4..-12deg\` shift on \`rotDeg[0]\`), slight cheek tilt toward the striking shoulder (\`rotDeg[2]\`), and micro neck push (\`Head.pos.z: -0.04..-0.09 st\`, \`pos.y: -0.03..-0.06 st\`) as momentum transfers through the shoulders—never freeze Head at \`[0,0,0]\` or tilt it backward at impact.
- **Bowstring Off-Hand Counterbalance & Ground Weight Shift**: Punching is whole-body torque, not a solo arm! Shift \`Torso.pos.x\` toward the planted lead foot while twisting hips first; as the striking arm shoots \`-Z\`, pull the non-striking guard arm back/in (\`+Z\`) like drawing a bowstring so opposing shoulders balance mass.
- **Contrapposto (\`contraTwist\`), S-Curve Line of Action (\`torsoBend\`) & Anti-Twinning**: NEVER pose left and right limbs symmetrically! Twist chest \`Torso.rotY\` opposite leg stride/hip angle, tilt shoulders counter to hips, keep visible negative space around arms. Helpers: \`style.contraTwist (-1..1)\`, \`style.torsoBend (-1..1)\`, \`style.torsoSquash (0..1)\`.`,

  timing: `## 2. ASYMMETRIC TIMING, CURVED ARCS, HITSTOP, OVERSHOOT & MOVING HOLDS
Robotic R6 clips space keys uniformly, punch straight forward-and-back along the same Z line, and drop floaty easings on every bone. Apply proven game-combat physics:
- **Curved Attack Arcs & Separate Recovery Paths (Anti-Piston Rule)**:
  - NEVER snap \`Chamber -> Impact -> Guard\` along an identical straight vector!
  - Insert a 1-2 frame mid-swing steering key (or use \`subdivide_keys\`) so the elbow flares/lifts diagonally into the snap, and bring the arm + torso back along a **distinct lower, wider recovery arc** as tension drains.
- **40 / 10 / 45 Staccato Ratio** (e.g. 24-32f @ 60fps): Slow readable telegraph/coil (~40%) -> 1-3f explosive snap (~10-15%) -> impact cushion -> heavy follow-through & relaxed recovery (~45%). Heavy finishers stretch telegraph/recovery even further so players can read and react.
- **Final-Stretch Whip & Gravity Acceleration (\`In\` vs \`Out\` Curve Rule)**: Destination keyframe **B** owns easing of segment **A -> B**. For punches and gravity drops, putting \`Out\` on impact wastes velocity right out of coil and coasts slowly at the end—making strikes look floaty! Instead put **\`Cubic In\` or \`Quart In\`** on impact / ground-touch keys so **the final stretch right before collision is the FASTEST**; reserve \`Quad/Quart Out\` for initial jump push-off, overshoot/recoil cushions, and upward rebound. Avoid mushy \`Cubic\`/\`Bounce\` on sustained \`Torso\` idles; use \`subdivide_keys\` mid-arc for sculpting.
- **Sakurai Hitstop (\`action: "insert_hitstop"\`)**: Freeze impact 2-4 frames (\`holdFrames\`). Pure zero-motion freezes can feel like framerate lag — keep default micro-drift (\`driftForward: 0.025 st\`) and \`joltDeg: 1.5\` tremor on \`Head\`/\`Torso\` to sell crashing mass.
- **Explicit 2-Key Overshoot (\`action: "insert_overshoot"\`)**: Push striking arm/torso **15-20% past target** (\`Quart Out\`) for 1-2 frames, then settle cleanly (\`Sine Out\`) back to target so inertia reads physically.
- **Moving Holds / Wiggler (\`action: "moving_hold"\`)**: NEVER leave dead identical poses during idles, guards, or charge holds. Use \`mode: "breath"\` (chest rise without dipping feet < 0), \`"weight_shift"\`, or \`"tremble"\` (tension shiver).
- **Stepped "On 2s" Anime Crunch (\`action: "stepped_bake"\`)**: Quantize rapid combo/smear spans every 2 frames (\`Constant\`) and contrast with smooth \`Sine/Quad\` recovery.`,

  overlapping: `## 3. OVERLAPPING ACTION, TORSO-FIRST KINETIC CHAIN & MIRRORING
A smooth jab or heavy strike NEVER moves Torso, Head, and Fist rigidly together on one clock tick—energy chains cleanly across beats:
- **Punch Kinetic Chain vs General Chain (at 60fps)**:
  - *Forward-Aimed Strike Chain*: (1) Striking \`Arm\` pulls **back (\`+Z\`) & low (\`-Y\`)** beside the ribs first while pointing forward (\`+74..+80deg\`) -> (2) \`Torso\` + bent knees **drop low** (\`+2..4f\` staggered after arm windup) -> (3) \`Torso\` & planted leg **push forward low (\`-Z\`)** before fist leaves hip -> (4) \`Arm\` shoots **straight (\`recto\`)** at peak final-stretch speed with \`+1..2f\` staggered chin-tuck \`Head\` -> (5) Slight upward rise (\`+Y/+X\`) & curved return keeping forearm forward.
  - *General Locomotion / Heavy Recovery Chain*:
  1. \`Torso\` (Figure-8 weight drop, lateral shift, yaw twist) initiates weight transfer FIRST (\`+0f\`).
  2. \`Left/Right Leg\` planted foot lock & translated \`pos\` knee tuck drive ground propulsion (\`+0..1f\`).
  3. \`Head\` & counterbalance guard \`Arm\` drag behind torso turn (\`+1..2f\`) — Head snaps chin-forward/down (\`-X\`) + micro-neck thrust (\`-Z\`) right after impact and settles last.
  4. Striking \`Arm\` trails whip inertia through impact overshoot and exhales down into guard (\`+2..3f\` follow-through lag).
- **One-Call Execution**: Author clean structural beats in \`anim_batch_keyframes\`, then run \`anim_edit_keyframes(action: "stagger", offsets: { Torso: 0, Head: 1, "Left Arm": 1, "Right Arm": 2 }, startFrame: 1)\` (\`startFrame: 1\` locks \`f0\`!).
- **Mirroring (Moon \`Ctrl+R\`)**: Use \`anim_mirror_clip\` to build left/right symmetrical strikes or mirror walk half-cycles without re-authoring poses manually.`,

  combat_recipes: `## 4. CREATIVE FREEDOM & 5-BEAT STRUCTURAL LENS (ZERO FIXED POSES!)
**CRITICAL ARTISTIC RULE**: Do NOT repeat identical stock stances, predictable guard angles, or boilerplate keyframe numbers across clips. Follow this flexible **5-Beat Structural Lens** while inventing bold, original silhouettes every time:
1. **Grounded Setup**: Asymmetric weight bias, fake knee/elbow depth, soft \`moving_hold\` life—never robotic T-pose or hanging vertical arm stiffness.
2. **Telegraph & Staggered Torso Coil**: On straight punches/jabs, pull the forward-aimed punching forearm **back (\`+Z\`) & low (\`-Y\`) beside ribs** (\`pos.x >= +0.10..+0.14\` clearance, tip \`+74..+80deg\` — NEVER swing \`-50deg\` upward behind shoulder!), THEN (\`+2..4f\` later) drop \`Torso\` & knees deep into crouch compression while drawing the off-hand back/forward for balance.
3. **Torso-Led Low Push -> Straight Whip Snap**: Push \`Torso\` forward (\`-Z\`) and twist hips **while staying crouched low** (no premature upward pop!), then fire the punching block straight along \`-Z\` fastest in the final frames (\`p = s^2.3..2.6\`), flaring ribs/head (\`-X\` chin tuck + \`-Z\` neck push \`+1..2f\` later). Vary angles/heights across attacks!
4. **Impact Cushion (Subtle Lift / Overshoot / Hitstop)**: Let the jab lift lightly upward (\`+pos.y\`, \`+96..+100deg\`) into 2-4f Sakurai Hitstop or overshoot 15-20% before settling. Add \`clip.fx\` only when VFX/anime styling is desired.
5. **Separate-Arc Guard Return**: Exhale back to a forward-bent guard along a **different, relaxed curve** without ever swinging the arm downward through \`0deg\` like a pendulum.
- **Kinetic Dash Principles (Parabolic Jump -> Amortiguación Squash -> Rebound)**: NEVER slide linearly along the floor, hold a flat midair height shelf, or stretch one rigid foot to touch the ground! Build a genuine athletic hop: (1) **Squat Coil** (\`Torso.pos.y\` drops down, deep fake knees, lean toward takeoff) -> (2) **Parabolic Airborne Leap** (\`Quad/Cubic Out\` up into apex, \`Quad/Cubic In\` falling down under gravity, BOTH knees tucked clean off the ground \`minFootY >= 0.35 st\` with banking torso & counterweight arms) -> (3) **Landing Touch** -> (4) **Deep Cushion Squash (\`amortiguacion\`)** (\`Torso.pos.y\` absorbs deeper than crouch, knees tuck, subtle \`Head\` chin-dip) -> (5) **Upward Elastic Rebound** (\`Torso\` springs lightly above rest height) -> (6) **Balanced Settle**.
- **Heavy Smash / Slam Principles**: Multi-part upward gather -> 2-4f near-weightless **apex hang-time** -> accelerating drop (\`Quad/Cubic In\`) -> compressed ground impact + delayed \`Head\` forward whip (\`-X\`) & shoulder bounce -> weighty rise.`,

  locomotion_and_juice: `## 5. LOCOMOTION CYCLES, WEIGHT TRANSFER & ROBLOX EXPORT JUICE
- **Living Idle Loops**: Avoid lifeless frozen guards. Keep feet grounded (\`anim_pin_feet\` when stationary) and layer staggered breathing, weight sway, subtle chin balance, or tense combat shivers (\`moving_hold\`).
- **Walk / Sprint Cycles & Lateral Sidesteps (R6 Block Minimalism + Torso Weight)**: NEVER oscillate R6 legs like a single-hinge metronome pendulum or animate every joint like a 30-bone rig! On slow/natural walks: (1) Keep rigid \`1x2x1\` **arms calm & relaxed** close to ribs (\`~±4..6deg\` gravity hang, only \`~2..4deg\` passive drag—avoid rigid flared wings or windmill arms); (2) Keep **grounded soles flat (\`WALK_TILTED_ANKLE\` = 0deg world roll via \`solveKneeBentFoot\`)**, never tilted diagonally on an edge; (3) Keep thigh offsets within **R6 block proportions (\`~10..15deg\` forward knee bend, \`pos.y <= 0.35st\`, \`|pos.z| <= 0.45st\`)** so thighs don't swallow inside the torso or poke off the front chest (\`WALK_OVER_TUCKED_THIGH\`); (4) Drive weight clearly with \`Torso\` bob (\`>= 0.12st\`), real horizontal weight transfer over the planted leg, waist-pivoted \`rotDeg[2]\` lean, and compact steps where BOTH lead and trail feet move cleanly (\`anim_mirror_clip\` for opposite side).
- **Jump Principles (Squash -> Launch Stretch -> Apex Hang -> Crush Land & Rebound)**: Compress low (\`Torso.pos.y\` down + tucked knees, \`3-5f\`) -> snap legs down into explosive \`Quad/Cubic Out\` launch -> \`1-2f\` near-weightless apex hang-time -> accelerate downward (\`Quad/Cubic In\`) with tucked descent legs -> deep landing absorption crush where \`Torso\` drops below idle while \`Head\` & arms lag \`1-2f\` downward -> upward elastic rebound -> settled idle.
- **Sumo Push / Grab Mechanics**: Drive power from grounded legs -> upward hip/chest wave -> staggered double-palm or reaching forearm burst with bowstring hip twist, elbow depth, and delayed chin-tuck neck snap on contact (rarely stiff flat pegs).
- **Roblox \`KeyframeSequence\` Export Limit & Client Markers**:
  Native Roblox \`KeyframeSequence\` (\`Pose.CFrame\`) exports **ONLY Position + Rotation and strips \`Part.Size\`**. Both \`.rbxmx\` (\`KeyframeMarker\`) and \`.luau\` (\`FX\` table + \`SampleFX(timeSec)\`) carry your timing triggers for client SFX/camera/VFX hooks (\`HitFrame\`, \`Hitstop\`, \`CameraShake\`, \`FOVKick\`, \`SmearStart\`, \`SmearEnd\`, \`Footstep\`, and all \`FX:*\` markers).`,

  anime_fx: `## 6. ANIME IMPACT FRAMES, SHOCKWAVES, SMEARS & CAMERA PUNCH (RigClip.fx)
Stage anime juice directly inside \`anim_batch_keyframes(fx: [...])\` or \`anim_edit_clip_meta(fx / addFx / removeFxFrames)\`. \`anim_edit_keyframes\` keeps \`fx\` frames synced automatically when shifting or inserting hitstop/overshoot:
- **\`impact_flash\` (Manga B&W Strobe / Darkroom Flash)**:
  - \`kind: "impact_flash"\`, \`frame\`, \`durationFrames: 1..4\`, \`flashMode: "bw_invert"\` (even subframes flash blinding white sky + black ink rig silhouette; odd subframes invert to obsidian sky + white silhouette + red/white rim!), or \`"crimson"\`, or \`"custom"\` (\`primaryColor\`, \`secondaryColor\`), plus \`speedLines: true\` for tapered radial speedlines and \`intensity: 1..1.5\`.
  - Renders LIVE in Viewport AND bakes directly into \`anim_capture_strip\` PNG sheets!
- **\`shockwave\` (3D Burst Rings + Radial Spikes)**:
  - \`kind: "shockwave"\`, \`frame\`, \`durationFrames: 4..10\`, optional \`joint\` anchor + \`offset: [x,y,z]\`, \`rotDeg\` (\`[0,0,0]\` faces Z vertical for forward strikes/pushes; \`[90,0,0]\` lies flat on floor for slams/stomps), \`radius\`, \`thickness\`, \`primaryColor\`, \`secondaryColor\`.
- **\`smear_arc\` (3D Limb/Slash Swipe Arcs)**:
  - \`kind: "smear_arc"\`, \`frame\`, \`durationFrames: 2..6\`, \`joint\` (tracks moving bone center + orientation!), \`offset\`, \`rotDeg\`, \`arcDeg\` (default ~145°), \`radius\`, \`thickness\`, \`primaryColor\`, \`secondaryColor\`.
- **\`camera_punch\` (FOV Kick + Damped Shake + Dutch Roll)**:
  - \`kind: "camera_punch"\`, \`frame\`, \`durationFrames: 4..12\`, \`fovDelta\` (\`+6..+14\` punch or negative pull-in), \`shake\` (\`0.15..0.6\`), \`rollDeg\` (\`-6..6\`).
- **Luau Runtime**: \`module.SampleFX(timeSec)\` returns active FX cues with \`progress\` (0..1) so Roblox game scripts trigger client Flash/Camera/Trail parity automatically.`,

  mcp_rules: `## 7. STUDIO & TELEMETRY RULES (AVOIDING COMMON TRAPS)
- **Root Motion vs World Lock**: Put local bob, lunge, and crouch translation on \`Torso\` (\`RootJoint\`), keeping \`HumanoidRootPart\` at \`[0,0,0]\` (\`normalize_root_joint\` auto-migrates it if needed).
- **Avoid Stale Baked-Key Snaps & Accidental Torso Lift**: \`anim_pin_feet\` writes dense 1f keys and, by default, shifts \`Torso.pos.y\` upward to plant straight legs—pass \`preserveTorsoDrop: true\` during crouched poses so knees bend forward instead of lifting \`Torso\`. If splicing poses with \`copy_pose\` / \`copy_from_clip\` onto \`f0\` or end frames, pass \`clearMarginFrames: 2..3\` so orphaned \`f1/f2\` keys don't cause 1-frame whips.
- **Creative Freedom Over Micro-Nits**: Brief 1-3f stylized smear overlaps or extreme limb twists are allowed without telemetry errors; \`style.shoulderClearance: true\` helps on sustained arm tucks, and keep \`minFootY >= 0\` when grounded.
- **Visual Check Loop**: Always finish with \`anim_inspect_telemetry(sampleStep: 1)\` AND inspect \`anim_capture_strip\` PNGs (which show both pose silhouettes AND live anime \`impact_flash\`/\`shockwave\`/\`smear_arc\` timing).`,
};

export function getR6PlaybookText(topic: R6PlaybookTopic = "all"): string {
  if (topic === "all") {
    return [
      "# R6 MOTION STUDIO — CREATIVE PRO ANIMATION & ANIME FX PLAYBOOK",
      "",
      SECTIONS.fake_joints,
      "",
      SECTIONS.timing,
      "",
      SECTIONS.overlapping,
      "",
      SECTIONS.combat_recipes,
      "",
      SECTIONS.locomotion_and_juice,
      "",
      SECTIONS.anime_fx,
      "",
      SECTIONS.mcp_rules,
    ].join("\n");
  }
  return SECTIONS[topic];
}
