import os
import bpy
from mathutils import Vector, Matrix

SOURCE_BLEND = r"C:\Users\J2025\Downloads\Blender R6 (1).blend"
OUT_GLB = os.path.abspath(
    os.path.join(os.path.dirname(__file__), "..", "public", "models", "r6-pro.glb")
)

PARTS = [
    ("Head_MBlocky", "Head", Vector((0.0, 0.0, 4.5))),
    ("Torso_MBlocky", "Torso", Vector((0.0, 0.0, 3.0))),
    ("Left Arm_MBlocky", "Left Arm", Vector((-1.5, 0.0, 3.0))),
    ("Right Arm_MBlocky", "Right Arm", Vector((1.5, 0.0, 3.0))),
    ("Left Leg_MBlocky", "Left Leg", Vector((-0.5, 0.0, 1.0))),
    ("Right Leg_MBlocky", "Right Leg", Vector((0.5, 0.0, 1.0))),
]


def main():
    os.makedirs(os.path.dirname(OUT_GLB), exist_ok=True)
    bpy.ops.wm.open_mainfile(filepath=SOURCE_BLEND)

    # Copy geometry & clean object names so glTF node names match Roblox exact names
    created = []
    depsgraph = bpy.context.evaluated_depsgraph_get()

    for src_name, clean_name, target_center in PARTS:
        src_obj = bpy.data.objects[src_name]
        eval_obj = src_obj.evaluated_get(depsgraph)
        world_mat = eval_obj.matrix_world.copy()

        mesh_copy = src_obj.data.copy()
        mesh_copy.transform(Matrix.Translation(-target_center) @ world_mat)

        # Snap tiny sub-millimeter offset on asymmetrical meshes (e.g., Left Arm -0.004)
        xs = [v.co.x for v in mesh_copy.vertices]
        ys = [v.co.y for v in mesh_copy.vertices]
        zs = [v.co.z for v in mesh_copy.vertices]
        cx = 0.5 * (min(xs) + max(xs))
        cy = 0.5 * (min(ys) + max(ys))
        cz = 0.5 * (min(zs) + max(zs))
        mesh_copy.transform(Matrix.Translation(Vector((-cx, -cy, -cz))))
        mesh_copy.update()

        if clean_name == "Head":
            for poly in mesh_copy.polygons:
                poly.use_smooth = True
        else:
            for poly in mesh_copy.polygons:
                poly.use_smooth = False

        created.append((clean_name, target_center, mesh_copy))

    # Clear existing scene objects so exported node names have zero ".001" collisions
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)

    exported_objects = []
    for clean_name, target_center, mesh_copy in created:
        mesh_copy.name = f"{clean_name}_Mesh"
        new_obj = bpy.data.objects.new(clean_name, mesh_copy)
        bpy.context.scene.collection.objects.link(new_obj)
        new_obj.matrix_world = Matrix.Translation(target_center)
        exported_objects.append(new_obj)

    bpy.ops.object.select_all(action="DESELECT")
    for obj in exported_objects:
        obj.select_set(True)

    bpy.ops.export_scene.gltf(
        filepath=OUT_GLB,
        use_selection=True,
        export_format="GLB",
        export_apply=False,
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
        export_image_format="AUTO",
    )
    print(f"Exported clean R6 studio rig to: {OUT_GLB}")


if __name__ == "__main__":
    main()
