import bpy
import bmesh
import math
import json
import os
from mathutils import Vector, Matrix

# ==========================================
# USER CONFIGURATION
# ==========================================
EDGE_LENGTH_MM = 24.0       # Edge length of the dodecahedron in mm
MARKER_RATIO = 0.56         # Black ArUco width relative to pentagon incircle diameter
QUIET_MARGIN_MM = 1.0       # Flush white border between ArUco black border and trench
TRENCH_WIDTH_MM = 1.0       # Width of the recessed trench moat around the marker zone
TRENCH_DEPTH_MM = 0.4       # Depth of the 1 mm trench moat
BLACK_DEPTH_MM = 0.5        # Depth of the recessed black ArUco squares
CUBE_CUTOUT_MM = 25.0       # 25.0 x 25.0 x 25.0 mm cube cutout on the top blank face
OUTPUT_JSON_PATH = os.path.expanduser("~/dodecahedron_aruco_corners.json")

# Standard OpenCV DICT_4X4_50 bit patterns (IDs 0 to 10, 1 = white, 0 = black)
ARUCO_4X4_STRINGS = {
    0:  "1011010100110010",
    1:  "0000111110011010",
    2:  "0011001100101101",
    3:  "1001100101000110",
    4:  "0101010010011110",
    5:  "0111100111001101",
    6:  "1001111000101110",
    7:  "1100010011110010",
    8:  "1111111011011010",
    9:  "1100111101010110",
    10: "1111100110010001",
}

def is_cell_active(cell_map, r, c):
    return cell_map.get((r, c), False)

def build_watertight_grid(bm, x_map, y_map, cell_map, rows, cols, z_top, z_bot):
    """
    Constructs a strictly watertight, T-junction-free manifold solid from a 2D cell map.
    """
    eps = 0.003
    for r in range(rows):
        for c in range(cols):
            if not is_cell_active(cell_map, r, c):
                continue

            n_act = is_cell_active(cell_map, r - 1, c)
            s_act = is_cell_active(cell_map, r + 1, c)
            w_act = is_cell_active(cell_map, r, c - 1)
            e_act = is_cell_active(cell_map, r, c + 1)

            x0 = x_map.get(c)     + (eps if not w_act else 0.0)
            x1 = x_map.get(c + 1) - (eps if not e_act else 0.0)
            y0 = y_map.get(r)     - (eps if not n_act else 0.0)
            y1 = y_map.get(r + 1) + (eps if not s_act else 0.0)

            v1 = bm.verts.new((x0, y0, z_top))
            v2 = bm.verts.new((x1, y0, z_top))
            v3 = bm.verts.new((x1, y1, z_top))
            v4 = bm.verts.new((x0, y1, z_top))

            v5 = bm.verts.new((x0, y0, z_bot))
            v6 = bm.verts.new((x1, y0, z_bot))
            v7 = bm.verts.new((x1, y1, z_bot))
            v8 = bm.verts.new((x0, y1, z_bot))

            bm.faces.new((v1, v4, v3, v2))
            bm.faces.new((v5, v6, v7, v8))

            if not n_act:
                bm.faces.new((v1, v2, v6, v5))
            if not e_act:
                bm.faces.new((v2, v3, v7, v6))
            if not s_act:
                bm.faces.new((v3, v4, v8, v7))
            if not w_act:
                bm.faces.new((v4, v1, v5, v8))

    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.0001)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)

def create_dodecahedron_and_transforms(edge_len):
    """
    Constructs a mathematically exact, convex regular dodecahedron by grouping the
    20 vertices around the 12 icosahedron-dual face normals and sorting each pentagon's
    5 vertices in strict counter-clockwise order.
    """
    phi = (1.0 + math.sqrt(5.0)) / 2.0
    raw_verts = (
        ( 1,  1,  1), ( 1,  1, -1), ( 1, -1,  1), ( 1, -1, -1),
        (-1,  1,  1), (-1,  1, -1), (-1, -1,  1), (-1, -1, -1),
        (0,  phi,  1/phi), (0,  phi, -1/phi), (0, -phi,  1/phi), (0, -phi, -1/phi),
        ( 1/phi, 0,  phi), (-1/phi, 0,  phi), ( 1/phi, 0, -phi), (-1/phi, 0, -phi),
        ( phi,  1/phi, 0), ( phi, -1/phi, 0), (-phi,  1/phi, 0), (-phi, -1/phi, 0)
    )
    scale = edge_len / (2.0 / phi)
    verts = tuple(Vector(v) * scale for v in raw_verts)

    # 12 outward face normal directions (vertices of a regular icosahedron)
    face_dirs = (
        Vector(( 0,  1,  phi)).normalized(),
        Vector(( 0, -1,  phi)).normalized(),
        Vector(( 0,  1, -phi)).normalized(),
        Vector(( 0, -1, -phi)).normalized(),
        Vector(( 1,  phi,  0)).normalized(),
        Vector((-1,  phi,  0)).normalized(),
        Vector(( 1, -phi,  0)).normalized(),
        Vector((-1, -phi,  0)).normalized(),
        Vector(( phi,  0,  1)).normalized(),
        Vector((-phi,  0,  1)).normalized(),
        Vector(( phi,  0, -1)).normalized(),
        Vector((-phi,  0, -1)).normalized(),
    )

    # Rotate so the 12th face (index 11) points straight up (+Z) and bottom sits at Z = 0
    rot_quat = face_dirs[-1].rotation_difference(Vector((0.0, 0.0, 1.0)))
    rot_mat_init = rot_quat.to_matrix()

    rotated_verts = tuple(rot_mat_init @ v for v in verts)
    min_z = min(v.z for v in rotated_verts)
    final_verts = tuple(Vector((v.x, v.y, v.z - min_z)) for v in rotated_verts)
    rotated_dirs = tuple((rot_mat_init @ d).normalized() for d in face_dirs)

    bm = bmesh.new()
    bm_verts = tuple(bm.verts.new(v) for v in final_verts)

    face_transforms = []
    top_center = Vector((0.0, 0.0, 0.0))
    top_edge_dir = Vector((1.0, 0.0, 0.0))

    for face_idx, normal in enumerate(rotated_dirs):
        # Find the 5 vertices with maximum dot product along this face normal
        scored = sorted(
            enumerate(final_verts),
            key=lambda item: item[1].dot(normal),
            reverse=True
        )
        pent_indices = [idx for idx, _ in scored[:5]]
        pent_coords = [final_verts[idx] for idx in pent_indices]
        center = sum(pent_coords, Vector()) / 5.0

        # Build local 2D axes on the pentagon plane to sort vertices counter-clockwise
        ref_x = (pent_coords[0] - center).normalized()
        ref_y = normal.cross(ref_x).normalized()

        pent_indices.sort(
            key=lambda idx: math.atan2(
                (final_verts[idx] - center).dot(ref_y),
                (final_verts[idx] - center).dot(ref_x)
            )
        )

        bm.faces.new(tuple(bm_verts[idx] for idx in pent_indices))

        sorted_coords = tuple(final_verts[idx] for idx in pent_indices)
        v_iter = iter(sorted_coords)
        v0 = next(v_iter)
        v1 = next(v_iter)

        if face_idx < 11:
            y_axis = (v0 - center)
            y_axis -= y_axis.dot(normal) * normal
            y_axis.normalize()
            x_axis = y_axis.cross(normal).normalized()

            rot_mat = Matrix((
                (x_axis.x, y_axis.x, normal.x, center.x),
                (x_axis.y, y_axis.y, normal.y, center.y),
                (x_axis.z, y_axis.z, normal.z, center.z),
                (0.0,      0.0,      0.0,      1.0)
            ))
            face_transforms.append((face_idx, rot_mat))
        else:
            # Top face (index 11): capture center and exact edge direction (v0 -> v1)
            top_center = center
            top_edge_dir = (v1 - v0).normalized()

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)

    mesh = bpy.data.meshes.new("Dodecahedron_Mesh")
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()

    obj = bpy.data.objects.new("Dodecahedron", mesh)
    bpy.context.collection.objects.link(obj)
    return obj, face_transforms, top_center, top_edge_dir
def create_trench_and_marker_cutter(
    marker_id, bits_str, marker_size, quiet_margin,
    trench_width, trench_depth, black_depth, transform_matrix
):
    bm = bmesh.new()

    inner_half = (marker_size / 2.0) + quiet_margin
    outer_half = inner_half + trench_width
    trench_x_map = {0: -outer_half, 1: -inner_half, 2: inner_half, 3: outer_half}
    trench_y_map = {0: outer_half, 1: inner_half, 2: -inner_half, 3: -outer_half}
    trench_cells = {
        (0, 0): True, (0, 1): True,  (0, 2): True,
        (1, 0): True, (1, 1): False, (1, 2): True,
        (2, 0): True, (2, 1): True,  (2, 2): True,
    }
    build_watertight_grid(bm, trench_x_map, trench_y_map, trench_cells, 3, 3, z_top=0.8, z_bot=-trench_depth)

    cell_size = marker_size / 6.0
    offset = marker_size / 2.0
    aruco_x_map = {c: -offset + c * cell_size for c in range(7)}
    aruco_y_map = {r: offset - r * cell_size for r in range(7)}

    bit_iter = iter(bits_str)
    aruco_cells = {}
    for r in range(6):
        for c in range(6):
            if r == 0 or r == 5 or c == 0 or c == 5:
                aruco_cells[(r, c)] = True
            else:
                aruco_cells[(r, c)] = (next(bit_iter) == "0")

    build_watertight_grid(bm, aruco_x_map, aruco_y_map, aruco_cells, 6, 6, z_top=0.8, z_bot=-black_depth)

    mesh = bpy.data.meshes.new(f"Cutter_{marker_id}")
    bm.to_mesh(mesh)
    bm.free()

    cutter_obj = bpy.data.objects.new(f"Cutter_{marker_id}", mesh)
    cutter_obj.matrix_world = transform_matrix
    bpy.context.collection.objects.link(cutter_obj)
    return cutter_obj

def create_aligned_top_cube_cutter(top_center, top_edge_dir, edge_len, cube_size):
    """
    Creates a 25x25x25 mm cube cutter aligned with one edge of the top pentagon
    and shifted inward toward the opposite vertex so all 4 corners stay completely
    inside the top pentagon.
    """
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)

    # X axis parallel to the chosen pentagon edge; Y axis pointing inward toward opposite vertex
    x_dir = Vector((top_edge_dir.x, top_edge_dir.y, 0.0)).normalized()
    y_dir = Vector((-x_dir.y, x_dir.x, 0.0)).normalized()

    # Optimal inward shift (2.0 mm for 24 mm edge & 25 mm cube) centers the cube's clearance
    inradius = (edge_len / 2.0) / math.tan(math.pi / 5.0)
    circumradius = (edge_len / 2.0) / math.sin(math.pi / 5.0)
    # Place the aligned edge 2.0 mm inside the pentagon edge
    edge_clearance = 2.0
    shift_inward = (cube_size / 2.0) - (inradius - edge_clearance)

    center_xy = Vector((top_center.x, top_center.y, 0.0)) + y_dir * shift_inward

    for v in bm.verts:
        lx = v.co.x * cube_size
        ly = v.co.y * cube_size
        lz = (top_center.z + 0.5 - (cube_size / 2.0)) + v.co.z * (cube_size + 1.0)

        world_xy = center_xy + x_dir * lx + y_dir * ly
        v.co.x = world_xy.x
        v.co.y = world_xy.y
        v.co.z = lz

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new("Top_Cube_Cutter")
    bm.to_mesh(mesh)
    bm.free()

    cutter_obj = bpy.data.objects.new("Top_Cube_Cutter", mesh)
    bpy.context.collection.objects.link(cutter_obj)
    return cutter_obj

def apply_boolean_cut(target_obj, cutter_obj, mod_name):
    mod = target_obj.modifiers.new(name=mod_name, type='BOOLEAN')
    mod.operation = 'DIFFERENCE'
    mod.solver = 'EXACT'
    if hasattr(mod, "use_self"):
        mod.use_self = False
    if hasattr(mod, "use_hole_tolerant"):
        mod.use_hole_tolerant = True
    mod.object = cutter_obj
    bpy.ops.object.modifier_apply(modifier=mod.name)
    bpy.data.objects.remove(cutter_obj, do_unlink=True)

def main():
    if bpy.context.mode != 'OBJECT':
        bpy.ops.object.mode_set(mode='OBJECT')
    for obj in tuple(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)
    for mesh in tuple(bpy.data.meshes):
        if mesh.users == 0:
            bpy.data.meshes.remove(mesh)

    bpy.context.scene.unit_settings.system = 'METRIC'
    bpy.context.scene.unit_settings.scale_length = 0.001
    bpy.context.scene.unit_settings.length_unit = 'MILLIMETERS'

    dodec, face_transforms, top_center, top_edge_dir = create_dodecahedron_and_transforms(EDGE_LENGTH_MM)

    inradius = (EDGE_LENGTH_MM / 2.0) / math.tan(math.pi / 5.0)
    marker_size = (inradius * 2.0) * MARKER_RATIO
    half = marker_size / 2.0

    local_corners = (
        Vector((-half,  half, 0.0)),
        Vector(( half,  half, 0.0)),
        Vector(( half, -half, 0.0)),
        Vector((-half, -half, 0.0))
    )

    export_data = {
        "dictionary": "DICT_4X4_50",
        "edge_length_mm": EDGE_LENGTH_MM,
        "marker_size_mm": round(marker_size, 4),
        "quiet_margin_mm": QUIET_MARGIN_MM,
        "trench_width_mm": TRENCH_WIDTH_MM,
        "top_cube_cutout_mm": CUBE_CUTOUT_MM,
        "total_markers": 11,
        "markers": {}
    }

    bpy.context.view_layer.objects.active = dodec
    dodec.select_set(True)

    for marker_id, rot_mat in face_transforms:
        world_corners = tuple(rot_mat @ c for c in local_corners)
        export_data["markers"][str(marker_id)] = [
            [round(v.x, 4), round(v.y, 4), round(v.z, 4)] for v in world_corners
        ]

        cutter = create_trench_and_marker_cutter(
            marker_id, ARUCO_4X4_STRINGS.get(marker_id),
            marker_size, QUIET_MARGIN_MM, TRENCH_WIDTH_MM,
            TRENCH_DEPTH_MM, BLACK_DEPTH_MM, rot_mat
        )
        apply_boolean_cut(dodec, cutter, f"Cut_{marker_id}")

    cube_cutter = create_aligned_top_cube_cutter(top_center, top_edge_dir, EDGE_LENGTH_MM, CUBE_CUTOUT_MM)
    apply_boolean_cut(dodec, cube_cutter, "Cut_Top_Cube")

    with open(OUTPUT_JSON_PATH, "w") as f:
        json.dump(export_data, f, indent=2)

    print(f"Success! All 11 planar faces + edge-aligned 25mm top cube cutout complete. JSON saved to: {OUTPUT_JSON_PATH}")

if __name__ == "__main__":
    main()
