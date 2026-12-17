"""
Pure 1:1 Roblox R6 FK Rig Builder for Blender 4.5 LTS / 5.x.

Self-contained bpy script that constructs an export-safe, zero-driver, zero-MCH
Roblox R6 rig aligned 1:1 with Roblox Motor6D pivots and blendImport.ts:
- Coordinate convention: +X = Character Right, -X = Left, +Y = Forward, +Z = Up
  (floor at Z = 0.0, 1 stud = 1.0 Blender unit, 60 FPS).
- Single Armature ("R6_Rig") with 2 native Blender 4.x/5.x Bone Collections:
  - DEF (hidden, use_deform=True exclusive): exact Motor6D hierarchy where
    HumanoidRootPart stays fixed in rest pose (no constraints) so CTRL_Root ->
    CTRL_Torso motion exports intact as relative RootJoint animation.
  - CTRL (visible, use_deform=False): direct 1:1 FK controls driving DEF via
    World->World COPY_TRANSFORMS.
- Explicit intrinsic Euler rotation orders (XYZ / YXZ / YZX) and cardinal-aligned
  Bone Rolls across every DEF and CTRL bone (zero QUATERNION).
- Wireframe WGT_* shapes stored in hidden "Widgets" collection with limb cuffs
  visually centered on the R6 blocks without altering Motor6D rotation pivots.
- 6 exact R6 meshes with Bevel (0.03, 2 segs), WeightedNormal, and Armature.
"""

import math
import bmesh
import bpy
from mathutils import Matrix, Vector


# ---------------------------------------------------------------------------
# Constants & Roblox R6 Spatial Conventions
# ---------------------------------------------------------------------------
ROOT_COLLECTION_NAME = "R6_Rig_System"
GEOM_COLLECTION_NAME = "R6_Geometry"
WIDGET_COLLECTION_NAME = "Widgets"
ARMATURE_OBJECT_NAME = "R6_Rig"
ARMATURE_DATA_NAME = "R6_Rig_Armature"

COL_DEF = "DEF"
COL_CTRL = "CTRL"

PALETTE_CENTER = "THEME09"  # Yellow
PALETTE_LEFT = "THEME04"    # Blue
PALETTE_RIGHT = "THEME01"   # Red
PALETTE_DEF = "THEME03"     # Green

# (name, parent, head, tail, roll_align_vec, rotation_mode)
DEF_BONE_SPECS = [
    ("HumanoidRootPart", None, (0.0, 0.0, 3.0), (0.0, 0.0, 4.0), (0.0, -1.0, 0.0), "YXZ"),
    ("Torso", "HumanoidRootPart", (0.0, 0.0, 3.0), (0.0, 0.0, 4.0), (0.0, -1.0, 0.0), "YXZ"),
    ("Head", "Torso", (0.0, 0.0, 4.0), (0.0, 0.0, 5.0), (0.0, -1.0, 0.0), "YXZ"),
    ("Left Arm", "Torso", (-1.0, 0.0, 3.5), (-1.0, 0.0, 2.0), (0.0, 1.0, 0.0), "YZX"),
    ("Right Arm", "Torso", (1.0, 0.0, 3.5), (1.0, 0.0, 2.0), (0.0, 1.0, 0.0), "YZX"),
    ("Left Leg", "Torso", (-1.0, 0.0, 2.0), (-1.0, 0.0, 0.0), (0.0, 1.0, 0.0), "YZX"),
    ("Right Leg", "Torso", (1.0, 0.0, 2.0), (1.0, 0.0, 0.0), (0.0, 1.0, 0.0), "YZX"),
]

# (ctrl_name, def_target, parent, head, tail, roll_vec, rot_mode, palette, lock_loc, widget, shape_tr)
CTRL_BONE_SPECS = [
    ("CTRL_Root", None, None, (0.0, 0.0, 0.0), (0.0, 1.5, 0.0), (0.0, 0.0, 1.0), "XYZ", PALETTE_CENTER, False, "WGT_Root", (0.0, 0.0, 0.0)),
    ("CTRL_Torso", "Torso", "CTRL_Root", (0.0, 0.0, 3.0), (0.0, 0.0, 4.0), (0.0, -1.0, 0.0), "YXZ", PALETTE_CENTER, False, "WGT_Torso", (0.0, 0.0, 0.0)),
    ("CTRL_Head", "Head", "CTRL_Torso", (0.0, 0.0, 4.0), (0.0, 0.0, 5.0), (0.0, -1.0, 0.0), "YXZ", PALETTE_CENTER, True, "WGT_Head", (0.0, 0.0, 0.0)),
    ("CTRL_Arm_L", "Left Arm", "CTRL_Torso", (-1.0, 0.0, 3.5), (-1.0, 0.0, 2.0), (0.0, 1.0, 0.0), "YZX", PALETTE_LEFT, True, "WGT_Arm", (-0.5, 0.5, 0.0)),
    ("CTRL_Arm_R", "Right Arm", "CTRL_Torso", (1.0, 0.0, 3.5), (1.0, 0.0, 2.0), (0.0, 1.0, 0.0), "YZX", PALETTE_RIGHT, True, "WGT_Arm", (0.5, 0.5, 0.0)),
    ("CTRL_Leg_L", "Left Leg", "CTRL_Torso", (-1.0, 0.0, 2.0), (-1.0, 0.0, 0.0), (0.0, 1.0, 0.0), "YZX", PALETTE_LEFT, True, "WGT_Leg", (0.5, 1.0, 0.0)),
    ("CTRL_Leg_R", "Right Leg", "CTRL_Torso", (1.0, 0.0, 2.0), (1.0, 0.0, 0.0), (0.0, 1.0, 0.0), "YZX", PALETTE_RIGHT, True, "WGT_Leg", (-0.5, 1.0, 0.0)),
]

# R6 Geometry specs: (name, kind, params, center_world, rgba)
R6_MESH_SPECS = [
    ("Head", "CYLINDER", (0.6, 1.2, 24), (0.0, 0.0, 4.5), (0.95, 0.80, 0.25, 1.0)),
    ("Torso", "BOX", (2.0, 1.0, 2.0), (0.0, 0.0, 3.0), (0.15, 0.45, 0.78, 1.0)),
    ("Left Arm", "BOX", (1.0, 1.0, 2.0), (-1.5, 0.0, 3.0), (0.95, 0.80, 0.25, 1.0)),
    ("Right Arm", "BOX", (1.0, 1.0, 2.0), (1.5, 0.0, 3.0), (0.95, 0.80, 0.25, 1.0)),
    ("Left Leg", "BOX", (1.0, 1.0, 2.0), (-0.5, 0.0, 1.0), (0.45, 0.65, 0.28, 1.0)),
    ("Right Leg", "BOX", (1.0, 1.0, 2.0), (0.5, 0.0, 1.0), (0.45, 0.65, 0.28, 1.0)),
]


# ---------------------------------------------------------------------------
# Cleanup & Scene Setup
# ---------------------------------------------------------------------------
def _ensure_object_mode():
    """Return to OBJECT mode safely if another mode is currently active."""
    active = bpy.context.active_object
    if active is not None and active.mode != "OBJECT":
        bpy.ops.object.mode_set(mode="OBJECT")


def _cleanup_previous_rig():
    """Remove any previously generated R6 rig, collections, and datablocks."""
    _ensure_object_mode()

    target_cols = [ROOT_COLLECTION_NAME, GEOM_COLLECTION_NAME, WIDGET_COLLECTION_NAME]
    managed_obj_names = {ARMATURE_OBJECT_NAME} | {spec[0] for spec in R6_MESH_SPECS}

    for col_name in target_cols:
        col = bpy.data.collections.get(col_name)
        if col is None:
            continue
        for obj in list(col.all_objects):
            bpy.data.objects.remove(obj, do_unlink=True)

    for col_name in reversed(target_cols):
        col = bpy.data.collections.get(col_name)
        if col is not None:
            bpy.data.collections.remove(col)

    for obj in list(bpy.data.objects):
        if obj.name in managed_obj_names or obj.name.startswith("WGT_"):
            bpy.data.objects.remove(obj, do_unlink=True)

    for arm in list(bpy.data.armatures):
        if arm.name == ARMATURE_DATA_NAME and arm.users == 0:
            bpy.data.armatures.remove(arm)

    for mesh in list(bpy.data.meshes):
        is_managed = mesh.name.startswith("WGT_") or mesh.name.startswith("R6_")
        if is_managed and mesh.users == 0:
            bpy.data.meshes.remove(mesh)

    for mat in list(bpy.data.materials):
        if mat.name.startswith("MAT_R6_") and mat.users == 0:
            bpy.data.materials.remove(mat)


def _setup_scene_units():
    """Configure scene units to 1 stud = 1.0 Blender unit at 60 FPS."""
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0
    scene.render.fps = 60
    return scene


def _create_collections(scene):
    """Create the R6_Rig_System hierarchy and hidden Widgets collection."""
    root_col = bpy.data.collections.new(ROOT_COLLECTION_NAME)
    scene.collection.children.link(root_col)

    geom_col = bpy.data.collections.new(GEOM_COLLECTION_NAME)
    root_col.children.link(geom_col)

    wgt_col = bpy.data.collections.new(WIDGET_COLLECTION_NAME)
    wgt_col.hide_viewport = True
    wgt_col.hide_render = True
    root_col.children.link(wgt_col)

    return root_col, geom_col, wgt_col


# ---------------------------------------------------------------------------
# Custom Wireframe Widgets (WGT_*)
# ---------------------------------------------------------------------------
def _make_wire_object(name, verts, edges, wgt_col):
    """Create a wireframe-only mesh object inside the hidden Widgets collection."""
    mesh = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bm_verts = [bm.verts.new(v) for v in verts]
    for i0, i1 in edges:
        bm.edges.new((bm_verts[i0], bm_verts[i1]))
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()

    obj = bpy.data.objects.new(name, mesh)
    obj.display_type = "WIRE"
    obj.hide_render = True
    wgt_col.objects.link(obj)
    return obj


def _circle_loop(radius, segments, plane="XY", offset=(0.0, 0.0, 0.0)):
    """Return vertices and closed-loop edges for a circle in a bone-local plane."""
    verts = []
    edges = []
    ox, oy, oz = offset
    for i in range(segments):
        ang = (2.0 * math.pi * i) / segments
        c = math.cos(ang) * radius
        s = math.sin(ang) * radius
        if plane == "XY":
            verts.append((ox + c, oy + s, oz))
        elif plane == "XZ":
            verts.append((ox + c, oy, oz + s))
        else:
            raise ValueError(f"Unsupported plane: {plane}")
        edges.append((i, (i + 1) % segments))
    return verts, edges


def _rounded_rect_xz(hx, hz, y=0.0, corner=0.14):
    """Return vertices and closed-loop edges for a chamfered rectangle in XZ."""
    pts = [
        (-hx + corner, y, -hz),
        (hx - corner, y, -hz),
        (hx, y, -hz + corner),
        (hx, y, hz - corner),
        (hx - corner, y, hz),
        (-hx + corner, y, hz),
        (-hx, y, hz - corner),
        (-hx, y, -hz + corner),
    ]
    edges = [(i, (i + 1) % len(pts)) for i in range(len(pts))]
    return pts, edges


def _append_geometry(dst_verts, dst_edges, src_verts, src_edges):
    """Append vertices and edges into a combined list with index offsetting."""
    base = len(dst_verts)
    dst_verts.extend(src_verts)
    dst_edges.extend((base + a, base + b) for a, b in src_edges)


def _build_widgets(wgt_col):
    """Generate clean wireframe control shapes aligned to bone-local spaces."""
    widgets = {}

    # 1. WGT_Root: lies on ground XY plane (CTRL_Root points +Y -> local XY = World XY)
    rv, re = _circle_loop(2.05, 32, plane="XY", offset=(0.0, 0.0, 0.02))
    arrow_verts = [
        (0.0, 2.55, 0.02), (-0.30, 2.15, 0.02), (0.30, 2.15, 0.02),
        (0.0, -2.35, 0.02), (-0.18, -2.10, 0.02), (0.18, -2.10, 0.02),
        (-2.35, 0.0, 0.02), (-2.10, 0.18, 0.02), (-2.10, -0.18, 0.02),
        (2.35, 0.0, 0.02), (2.10, 0.18, 0.02), (2.10, -0.18, 0.02),
    ]
    arrow_edges = [
        (0, 1), (1, 2), (2, 0),
        (3, 4), (4, 5), (5, 3),
        (6, 7), (7, 8), (8, 6),
        (9, 10), (10, 11), (11, 9),
    ]
    _append_geometry(rv, re, arrow_verts, arrow_edges)
    widgets["WGT_Root"] = _make_wire_object("WGT_Root", rv, re, wgt_col)

    # 2. WGT_Torso: vertical +Z bone -> local XZ = World X / -Y (front is -Z)
    tv, te = _rounded_rect_xz(1.32, 0.76, y=0.0, corner=0.18)
    _append_geometry(
        tv,
        te,
        [(-0.24, 0.0, -0.76), (0.0, 0.0, -1.08), (0.24, 0.0, -0.76)],
        [(0, 1), (1, 2), (2, 0)],
    )
    widgets["WGT_Torso"] = _make_wire_object("WGT_Torso", tv, te, wgt_col)

    # 3. WGT_Head: vertical +Z bone -> local +Y = World +Z, local -Z = World +Y
    hv, he = _circle_loop(0.82, 28, plane="XZ", offset=(0.0, 0.50, 0.0))
    _append_geometry(
        hv,
        he,
        [(-0.22, 0.50, -0.82), (0.0, 0.50, -1.24), (0.22, 0.50, -0.82)],
        [(0, 1), (1, 2), (2, 0)],
    )
    widgets["WGT_Head"] = _make_wire_object("WGT_Head", hv, he, wgt_col)

    # 4. WGT_Arm: downward -Z bone -> local XZ = World X / +Y; symmetric cuff + inner front chevron
    av, ae = _rounded_rect_xz(0.64, 0.64, y=0.0, corner=0.14)
    _append_geometry(
        av,
        ae,
        [(-0.18, 0.0, 0.44), (0.0, 0.0, 0.64), (0.18, 0.0, 0.44)],
        [(0, 1), (1, 2)],
    )
    widgets["WGT_Arm"] = _make_wire_object("WGT_Arm", av, ae, wgt_col)

    # 5. WGT_Leg: downward -Z bone -> local XZ = World X / +Y; symmetric cuff + inner front chevron
    lv, le = _rounded_rect_xz(0.56, 0.56, y=0.0, corner=0.12)
    _append_geometry(
        lv,
        le,
        [(-0.16, 0.0, 0.38), (0.0, 0.0, 0.56), (0.16, 0.0, 0.38)],
        [(0, 1), (1, 2)],
    )
    widgets["WGT_Leg"] = _make_wire_object("WGT_Leg", lv, le, wgt_col)

    return widgets


# ---------------------------------------------------------------------------
# Armature Construction (DEF & CTRL 1:1 FK)
# ---------------------------------------------------------------------------
def _add_edit_bone(arm, name, head, tail, roll_vec, parent_name, use_deform, collection, palette):
    """Create an EditBone with aligned roll, deformation flag, collection, and color."""
    eb = arm.edit_bones.new(name)
    eb.head = Vector(head)
    eb.tail = Vector(tail)
    eb.align_roll(Vector(roll_vec))
    eb.use_connect = False
    eb.use_deform = use_deform
    eb.use_inherit_rotation = True
    eb.inherit_scale = "FULL"
    eb.use_local_location = True
    if parent_name is not None:
        eb.parent = arm.edit_bones[parent_name]
    eb.color.palette = palette
    collection.assign(eb)
    return eb


def _add_copy_transforms(pose_bone, arm_obj, subtarget_name):
    """Attach a World-to-World REPLACE Copy Transforms constraint."""
    con = pose_bone.constraints.new("COPY_TRANSFORMS")
    con.name = "Copy_Transforms"
    con.target = arm_obj
    con.subtarget = subtarget_name
    con.target_space = "WORLD"
    con.owner_space = "WORLD"
    con.mix_mode = "REPLACE"
    con.influence = 1.0
    return con


def _build_armature(root_col, widgets):
    """Build the pure-FK 1:1 R6_Rig armature with DEF and CTRL collections."""
    arm = bpy.data.armatures.new(ARMATURE_DATA_NAME)
    arm.display_type = "OCTAHEDRAL"

    arm_obj = bpy.data.objects.new(ARMATURE_OBJECT_NAME, arm)
    arm_obj.show_in_front = True
    root_col.objects.link(arm_obj)

    col_def = arm.collections.new(COL_DEF)
    col_ctrl = arm.collections.new(COL_CTRL)

    bpy.context.view_layer.objects.active = arm_obj
    bpy.ops.object.mode_set(mode="EDIT")

    # 1. Exact Roblox R6 DEF hierarchy (use_deform=True exclusive)
    for name, parent, head, tail, roll_vec, _ in DEF_BONE_SPECS:
        _add_edit_bone(arm, name, head, tail, roll_vec, parent, True, col_def, PALETTE_DEF)

    # 2. Pure 1:1 FK CTRL hierarchy (use_deform=False)
    for ctrl_name, _, parent, head, tail, roll_vec, _, palette, _, _, _ in CTRL_BONE_SPECS:
        _add_edit_bone(arm, ctrl_name, head, tail, roll_vec, parent, False, col_ctrl, palette)

    bpy.ops.object.mode_set(mode="POSE")
    pose_bones = arm_obj.pose.bones

    for name, _, _, _, _, rot_mode in DEF_BONE_SPECS:
        pose_bones[name].rotation_mode = rot_mode

    for ctrl_name, def_target, _, _, _, _, rot_mode, _, lock_loc, widget_name, shape_tr in CTRL_BONE_SPECS:
        pb = pose_bones[ctrl_name]
        pb.rotation_mode = rot_mode
        pb.lock_scale = (True, True, True)
        if lock_loc:
            pb.lock_location = (True, True, True)

        pb.custom_shape = widgets[widget_name]
        pb.use_custom_shape_bone_size = False
        pb.custom_shape_scale_xyz = (1.0, 1.0, 1.0)
        pb.custom_shape_translation = shape_tr
        if hasattr(pb, "custom_shape_wire_width"):
            pb.custom_shape_wire_width = 2.5 if ctrl_name == "CTRL_Root" else 2.0

        if def_target is not None:
            _add_copy_transforms(pose_bones[def_target], arm_obj, ctrl_name)

    return arm_obj


# ---------------------------------------------------------------------------
# R6 Procedural Geometry + Modifiers + Skinning
# ---------------------------------------------------------------------------
def _create_r6_material(part_name, rgba):
    """Create a clean viewport/Principled material without deprecated Blender 5.x calls."""
    mat = bpy.data.materials.new(f"MAT_R6_{part_name.replace(' ', '_')}")
    mat.diffuse_color = rgba
    if mat.node_tree is None and bpy.app.version < (5, 0, 0):
        mat.use_nodes = True
    if mat.node_tree is not None:
        bsdf = mat.node_tree.nodes.get("Principled BSDF")
        if bsdf is not None:
            bsdf.inputs["Base Color"].default_value = rgba
            bsdf.inputs["Roughness"].default_value = 0.45
    return mat


def _build_part_mesh(name, kind, params, center):
    """Build exact R6 mesh data in world coordinates at origin."""
    mesh = bpy.data.meshes.new(f"R6_{name.replace(' ', '_')}_Mesh")
    bm = bmesh.new()

    if kind == "BOX":
        sx, sy, sz = params
        bmesh.ops.create_cube(bm, size=1.0)
        bmesh.ops.scale(bm, vec=(sx, sy, sz), verts=bm.verts)
    elif kind == "CYLINDER":
        radius, depth, segments = params
        bmesh.ops.create_cone(
            bm,
            cap_ends=True,
            cap_tris=False,
            segments=segments,
            radius1=radius,
            radius2=radius,
            depth=depth,
        )
    else:
        bm.free()
        raise ValueError(f"Unsupported R6 mesh kind: {kind}")

    bmesh.ops.translate(bm, vec=Vector(center), verts=bm.verts)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()

    if len(mesh.polygons) > 0:
        mesh.polygons.foreach_set("use_smooth", [True] * len(mesh.polygons))
    mesh.update()
    return mesh


def _build_r6_geometry(geom_col, arm_obj):
    """Generate the 6 R6 meshes with Bevel, WeightedNormal, and Armature skinning."""
    created = []
    for name, kind, params, center, rgba in R6_MESH_SPECS:
        mesh = _build_part_mesh(name, kind, params, center)
        obj = bpy.data.objects.new(name, mesh)
        geom_col.objects.link(obj)

        obj.parent = arm_obj
        obj.matrix_parent_inverse = Matrix.Identity(4)

        mat = _create_r6_material(name, rgba)
        obj.data.materials.append(mat)

        vg = obj.vertex_groups.new(name=name)
        vg.add(list(range(len(mesh.vertices))), 1.0, "REPLACE")

        bev = obj.modifiers.new(name="Bevel", type="BEVEL")
        bev.width = 0.03
        bev.segments = 2
        bev.limit_method = "ANGLE"
        bev.angle_limit = math.radians(30.0)
        bev.miter_outer = "MITER_ARC"
        bev.harden_normals = False

        wn = obj.modifiers.new(name="WeightedNormal", type="WEIGHTED_NORMAL")
        wn.mode = "FACE_AREA"
        wn.weight = 50
        wn.keep_sharp = True

        arm_mod = obj.modifiers.new(name="Armature", type="ARMATURE")
        arm_mod.object = arm_obj
        arm_mod.use_vertex_groups = True

        created.append(obj)
    return created


# ---------------------------------------------------------------------------
# Entry Point
# ---------------------------------------------------------------------------
def build_r6_rig():
    """Rebuild the pure FK 1:1 Roblox R6 rig and leave Blender in Pose Mode."""
    _cleanup_previous_rig()
    scene = _setup_scene_units()
    root_col, geom_col, wgt_col = _create_collections(scene)

    widgets = _build_widgets(wgt_col)
    arm_obj = _build_armature(root_col, widgets)
    _build_r6_geometry(geom_col, arm_obj)

    arm_cols = arm_obj.data.collections
    arm_cols[COL_DEF].is_visible = False
    arm_cols[COL_CTRL].is_visible = True

    wgt_col.hide_viewport = True
    wgt_col.hide_render = True

    _ensure_object_mode()
    bpy.ops.object.select_all(action="DESELECT")
    arm_obj.select_set(True)
    bpy.context.view_layer.objects.active = arm_obj
    bpy.ops.object.mode_set(mode="POSE")

    return arm_obj


if __name__ == "__main__":
    rig = build_r6_rig()
    print(f"[R6 Rig] Built '{rig.name}' pure FK 1:1 in Pose Mode (CTRL visible; DEF/Widgets hidden).")
