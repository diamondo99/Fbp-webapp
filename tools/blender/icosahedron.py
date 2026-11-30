import bpy
import bmesh
import math
import json
import os
from mathutils import Vector, Matrix

# ==========================================
# USER CONFIGURATION
# ==========================================
EDGE_LENGTH_MM = 40.0        # Icosahedron edge length. 24 mm gives only ~4 mm markers, 40+ is recommended
WALL_THICKNESS_MM = 2.0      # Wall thickness (measured perpendicular to each face)
OPENING_RIM_MM = 2.0         # Width of the flat rim left around the open face
EDGE_CLEARANCE_MM = 1.0      # Minimum flat material between marker trench and triangle edge
MARKER_SIZE_MM = None        # None = auto-fit the largest marker that fits; or give a number in mm
QUIET_MARGIN_MM = 1.0        # Flush white border between ArUco black border and trench
TRENCH_WIDTH_MM = 1.0        # Width of the recessed trench around the marker zone
TRENCH_DEPTH_MM = 0.9       # Depth of the trench
BLACK_DEPTH_MM = 0.9         # Depth of the recessed black ArUco cells
NUM_MARKERS = 19             # IDs 0..18 on faces 0..18, face 19 is left open
OUTPUT_JSON_PATH = os.path.expanduser("~/icosahedron_aruco_corners.json")

# Fallback bit patterns (1 = white, 0 = black) used only if OpenCV is not importable in
# Blender's Python. IDs 11-18 are NOT included: install opencv-contrib-python into Blender's
# Python (see notes) or paste the patterns here. With OpenCV present this table is ignored.
ARUCO_4X4_FALLBACK = {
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
    11: "0001000110100111",
    12: "0000111010110111",
    13: "0010101000001111",
    14: "0010010010110001",
    15: "0010011000111110",
    16: "0100011001100101",
    17: "0110011000000000",
    18: "0110110001011110",
}


def get_aruco_bits(marker_id):
    """Returns the 16 inner bits (row-major, '1' = white, '0' = black) of DICT_4X4_50."""
    try:
        import cv2
        aruco = cv2.aruco
        dictionary = aruco.getPredefinedDictionary(aruco.DICT_4X4_50)
        if hasattr(aruco, "generateImageMarker"):
            img = aruco.generateImageMarker(dictionary, marker_id, 6, borderBits=1)
        else:
            img = aruco.drawMarker(dictionary, marker_id, 6, borderBits=1)
        inner = img[1:5, 1:5]
        return "".join("1" if inner[r][c] > 127 else "0" for r in range(4) for c in range(4))
    except ImportError:
        bits = ARUCO_4X4_FALLBACK.get(marker_id)
        if bits is None:
            raise RuntimeError(
                f"No bit pattern for marker {marker_id}: OpenCV (cv2) is not available in "
                f"Blender's Python and the fallback table only has IDs 0-10."
            )
        return bits


# ==========================================
# MANIFOLD CUTTER GEOMETRY
# ==========================================
def build_watertight_grid(bm, x_map, y_map, cell_map, z_top, z_bot, eps=0.01):
    """
    Builds a closed 2-manifold solid from a 2D cell map (row index grows toward -Y).

    Neighbouring active cells share lattice vertices, so there are no T-junctions and no
    internal faces. The only non-manifold situation a cell map can produce is two cells that
    touch diagonally at a single corner (checkerboard pattern): four side faces would share one
    vertical edge. At exactly those corners each of the two cells gets its own vertex, nudged
    by eps toward its own interior, so the cutter stays a valid manifold.
    """
    def active(r, c):
        return cell_map.get((r, c), False)

    cache = {}

    def vert(ri, ci, z, owner, dx, dy):
        key = (ri, ci, z, owner)
        if key not in cache:
            x = x_map[ci] + (dx * eps if owner else 0.0)
            y = y_map[ri] + (dy * eps if owner else 0.0)
            cache[key] = bm.verts.new((x, y, z))
        return cache[key]

    for (r, c), is_on in list(cell_map.items()):
        if not is_on:
            continue

        # corner name: (corner row, corner col, dx, dy, diagonal cell, side cell A, side cell B)
        corners = {
            "nw": (r,     c,     +1, -1, (r - 1, c - 1), (r - 1, c), (r, c - 1)),
            "ne": (r,     c + 1, -1, -1, (r - 1, c + 1), (r - 1, c), (r, c + 1)),
            "se": (r + 1, c + 1, -1, +1, (r + 1, c + 1), (r + 1, c), (r, c + 1)),
            "sw": (r + 1, c,     +1, +1, (r + 1, c - 1), (r + 1, c), (r, c - 1)),
        }

        def corner(name, z):
            ri, ci, dx, dy, diag, sa, sb = corners[name]
            bowtie = active(*diag) and not active(*sa) and not active(*sb)
            return vert(ri, ci, z, (r, c) if bowtie else None, dx, dy)

        t = {n: corner(n, z_top) for n in corners}
        b = {n: corner(n, z_bot) for n in corners}

        bm.faces.new((t["nw"], t["sw"], t["se"], t["ne"]))      # top
        bm.faces.new((b["nw"], b["ne"], b["se"], b["sw"]))      # bottom

        if not active(r - 1, c):
            bm.faces.new((t["nw"], t["ne"], b["ne"], b["nw"]))  # north wall
        if not active(r, c + 1):
            bm.faces.new((t["ne"], t["se"], b["se"], b["ne"]))  # east wall
        if not active(r + 1, c):
            bm.faces.new((t["se"], t["sw"], b["sw"], b["se"]))  # south wall
        if not active(r, c - 1):
            bm.faces.new((t["sw"], t["nw"], b["nw"], b["sw"]))  # west wall

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)


# ==========================================
# ICOSAHEDRON
# ==========================================
def build_icosahedron(edge_len):
    """
    Returns (verts, faces, inradius). The 20 faces are CCW seen from outside. The last face
    (index 19) is rotated to point straight up (+Z); its antipodal face lies flat on Z = 0.
    """
    phi = (1.0 + math.sqrt(5.0)) / 2.0
    raw = []
    for a in (-1.0, 1.0):
        for b in (-phi, phi):
            raw += [(0.0, a, b), (a, b, 0.0), (b, 0.0, a)]
    scale = edge_len / 2.0
    verts = [Vector(v) * scale for v in raw]

    faces = []
    n = len(verts)
    for i in range(n):
        for j in range(i + 1, n):
            if abs((verts[i] - verts[j]).length - edge_len) > 1e-6:
                continue
            for k in range(j + 1, n):
                if (abs((verts[i] - verts[k]).length - edge_len) < 1e-6 and
                        abs((verts[j] - verts[k]).length - edge_len) < 1e-6):
                    cen = (verts[i] + verts[j] + verts[k]) / 3.0
                    nrm = (verts[j] - verts[i]).cross(verts[k] - verts[i])
                    faces.append((i, j, k) if nrm.dot(cen) > 0 else (i, k, j))
    assert len(faces) == 20, f"expected 20 faces, found {len(faces)}"

    def face_center(f):
        return (verts[f[0]] + verts[f[1]] + verts[f[2]]) / 3.0

    inradius = face_center(faces[0]).length

    top_normal = face_center(faces[-1]).normalized()
    rot = top_normal.rotation_difference(Vector((0.0, 0.0, 1.0))).to_matrix()
    lift = Vector((0.0, 0.0, inradius))
    verts = [rot @ v + lift for v in verts]
    return verts, faces, inradius


def mesh_object_from(name, verts, faces):
    bm = bmesh.new()
    bv = [bm.verts.new(v) for v in verts]
    for f in faces:
        bm.faces.new([bv[i] for i in f])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name + "_Mesh")
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    return obj


def create_marker_cutter(marker_id, bits_str, marker_size, transform_matrix):
    bm = bmesh.new()

    inner_half = (marker_size / 2.0) + QUIET_MARGIN_MM
    outer_half = inner_half + TRENCH_WIDTH_MM
    trench_x = {0: -outer_half, 1: -inner_half, 2: inner_half, 3: outer_half}
    trench_y = {0: outer_half, 1: inner_half, 2: -inner_half, 3: -outer_half}
    trench_cells = {(r, c): not (r == 1 and c == 1) for r in range(3) for c in range(3)}
    build_watertight_grid(bm, trench_x, trench_y, trench_cells, 0.8, -TRENCH_DEPTH_MM)

    cell = marker_size / 6.0
    off = marker_size / 2.0
    ax = {c: -off + c * cell for c in range(7)}
    ay = {r: off - r * cell for r in range(7)}
    bit_iter = iter(bits_str)
    cells = {}
    for r in range(6):
        for c in range(6):
            if r in (0, 5) or c in (0, 5):
                cells[(r, c)] = True
            else:
                cells[(r, c)] = (next(bit_iter) == "0")
    build_watertight_grid(bm, ax, ay, cells, 0.8, -BLACK_DEPTH_MM)

    mesh = bpy.data.meshes.new(f"Cutter_{marker_id}")
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(f"Cutter_{marker_id}", mesh)
    obj.matrix_world = transform_matrix
    bpy.context.collection.objects.link(obj)
    return obj


def create_opening_cutter(top_tri, rim, wall):
    """
    Triangular prism that opens the top face. The triangle is the top face shrunk so a flat
    rim of width `rim` remains, extruded from inside the cavity to above the top face.
    """
    center = sum(top_tri, Vector()) / 3.0
    r_face = ((top_tri[0] + top_tri[1]) / 2.0 - center).length
    k = max(r_face - rim, 0.1) / r_face
    tri = [center + k * (v - center) for v in top_tri]

    z_low = center.z - wall - 0.5
    z_high = center.z + 1.0
    bm = bmesh.new()
    low = [bm.verts.new((v.x, v.y, z_low)) for v in tri]
    high = [bm.verts.new((v.x, v.y, z_high)) for v in tri]
    bm.faces.new((low[0], low[2], low[1]))
    bm.faces.new((high[0], high[1], high[2]))
    for i in range(3):
        j = (i + 1) % 3
        bm.faces.new((low[i], low[j], high[j], high[i]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new("Opening_Cutter")
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new("Opening_Cutter", mesh)
    bpy.context.collection.objects.link(obj)
    return obj


def apply_boolean_cut(target_obj, cutter_obj, mod_name):
    bpy.context.view_layer.objects.active = target_obj
    target_obj.select_set(True)
    mod = target_obj.modifiers.new(name=mod_name, type='BOOLEAN')
    mod.operation = 'DIFFERENCE'
    mod.solver = 'EXACT'
    if hasattr(mod, "use_self"):
        mod.use_self = False
    mod.object = cutter_obj
    bpy.ops.object.modifier_apply(modifier=mod.name)
    mesh = cutter_obj.data
    bpy.data.objects.remove(cutter_obj, do_unlink=True)
    bpy.data.meshes.remove(mesh)


def cleanup_and_report(obj):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.0005)
    bmesh.ops.dissolve_degenerate(bm, dist=0.0005, edges=bm.edges)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bad = [e for e in bm.edges if not e.is_manifold]
    print(f"Final mesh: {len(bm.verts)} verts, {len(bm.faces)} faces, "
          f"{len(bad)} non-manifold edges")
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()


def main():
    assert WALL_THICKNESS_MM > max(TRENCH_DEPTH_MM, BLACK_DEPTH_MM) + 0.8, \
        "Wall too thin for the marker recess depth"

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

    verts, faces, inradius = build_icosahedron(EDGE_LENGTH_MM)
    solid_center = Vector((0.0, 0.0, inradius))

    # Marker size: the outer trench square must stay inside the triangle's incircle
    face_incircle = EDGE_LENGTH_MM / (2.0 * math.sqrt(3.0))
    avail = face_incircle - EDGE_CLEARANCE_MM
    auto_size = 2.0 * (avail / math.sqrt(2.0) - QUIET_MARGIN_MM - TRENCH_WIDTH_MM)
    marker_size = MARKER_SIZE_MM if MARKER_SIZE_MM else auto_size
    if marker_size <= 0:
        raise RuntimeError("Edge length too small for the marker layout, increase EDGE_LENGTH_MM")
    if marker_size / 6.0 < 0.8:
        print(f"WARNING: ArUco cells are only {marker_size / 6.0:.2f} mm, hard to print/detect. "
              f"Increase EDGE_LENGTH_MM.")
    print(f"Marker size: {marker_size:.2f} mm")
    half = marker_size / 2.0

    # --- hollow body with one open face ---
    outer = mesh_object_from("Icosahedron", verts, faces)

    s = (inradius - WALL_THICKNESS_MM) / inradius
    inner_verts = [solid_center + s * (v - solid_center) for v in verts]
    cavity = mesh_object_from("Cavity", inner_verts, faces)
    apply_boolean_cut(outer, cavity, "Cut_Cavity")

    top_face = faces[-1]
    top_tri = [verts[i] for i in top_face]
    opening = create_opening_cutter(top_tri, OPENING_RIM_MM, WALL_THICKNESS_MM)
    apply_boolean_cut(outer, opening, "Cut_Opening")

    # --- markers on faces 0..18 ---
    local_corners = (
        Vector((-half,  half, 0.0)),
        Vector(( half,  half, 0.0)),
        Vector(( half, -half, 0.0)),
        Vector((-half, -half, 0.0)),
    )
    export = {
        "dictionary": "DICT_4X4_50",
        "edge_length_mm": EDGE_LENGTH_MM,
        "wall_thickness_mm": WALL_THICKNESS_MM,
        "marker_size_mm": round(marker_size, 4),
        "quiet_margin_mm": QUIET_MARGIN_MM,
        "trench_width_mm": TRENCH_WIDTH_MM,
        "total_markers": NUM_MARKERS,
        "origin": "bottom face plane at Z=0, solid centre at (0, 0, %.4f)" % inradius,
        "markers": {},
    }

    for marker_id in range(NUM_MARKERS):
        f = faces[marker_id]
        tri = [verts[i] for i in f]
        center = sum(tri, Vector()) / 3.0
        normal = (tri[1] - tri[0]).cross(tri[2] - tri[0]).normalized()

        y_axis = tri[0] - center
        y_axis -= y_axis.dot(normal) * normal
        y_axis.normalize()
        x_axis = y_axis.cross(normal).normalized()
        mat = Matrix((
            (x_axis.x, y_axis.x, normal.x, center.x),
            (x_axis.y, y_axis.y, normal.y, center.y),
            (x_axis.z, y_axis.z, normal.z, center.z),
            (0.0, 0.0, 0.0, 1.0),
        ))

        export["markers"][str(marker_id)] = [
            [round(v.x, 4), round(v.y, 4), round(v.z, 4)]
            for v in (mat @ c for c in local_corners)
        ]

        cutter = create_marker_cutter(marker_id, get_aruco_bits(marker_id), marker_size, mat)
        apply_boolean_cut(outer, cutter, f"Cut_{marker_id}")

    cleanup_and_report(outer)

    with open(OUTPUT_JSON_PATH, "w") as fh:
        json.dump(export, fh, indent=2)
    print(f"Done: hollow icosahedron, {NUM_MARKERS} markers, 1 open face. JSON: {OUTPUT_JSON_PATH}")


if __name__ == "__main__":
    main()