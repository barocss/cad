"""#793: measure the two convex, planar prisms in the approved Studio download."""
import json
import runpy
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[3]
parser = runpy.run_path(str(root / "packages/barocss-cad/test/step-assembly-independent-check.py"))
entities, _ = parser["parse_step"](Path(sys.argv[1]).read_text())


def read(ref, kind):
    name, args = entities[parser["ref_id"](ref)]
    assert name == kind, (name, kind)
    return args


def corners(face):
    _, bounds, support, _ = read(face, "ADVANCED_FACE")
    read(support, "PLANE")
    outer, = bounds
    _, loop, _ = read(outer, "FACE_OUTER_BOUND")
    edges = []
    for ref in read(loop, "EDGE_LOOP")[1]:
        _, _, _, curve, sense = read(ref, "ORIENTED_EDGE")
        _, start, end, geometry, _ = read(curve, "EDGE_CURVE")
        read(geometry, "LINE")
        edges.append((start, end) if sense == ("enum", "T") else (end, start))
    assert len(edges) == 4
    assert all(end == edges[(i + 1) % len(edges)][0] for i, (_, end) in enumerate(edges))
    return [read(read(start, "VERTEX_POINT")[1], "CARTESIAN_POINT")[1] for start, _ in edges]


def subtract(a, b):
    return [x - y for x, y in zip(a, b)]


def measure(solid):
    shell = read(solid, "MANIFOLD_SOLID_BREP")[1]
    polygons = [corners(face) for face in read(shell, "CLOSED_SHELL")[1]]
    points = {tuple(p) for polygon in polygons for p in polygon}
    assert len(polygons) == 6 and len(points) == 8
    center = [sum(axis) / len(points) for axis in zip(*points)]
    # Fan each planar face into triangles. Join each triangle to the interior point.
    volume = 0
    for polygon in polygons:
        a, *fan = [subtract(p, center) for p in polygon]
        for b, c in zip(fan, fan[1:]):
            volume += abs(parser["dot"](a, parser["cross"](b, c))) / 6
    return {"bounds": [[f(axis) for axis in zip(*points)] for f in (min, max)],
            "volumeMm3": volume}


results = {}
for name, args in entities.values():
    if name != "SHAPE_DEFINITION_REPRESENTATION":
        continue
    rep_name, rep = entities[parser["ref_id"](args[1])]
    if rep_name != "ADVANCED_BREP_SHAPE_REPRESENTATION":
        continue
    shape = read(args[0], "PRODUCT_DEFINITION_SHAPE")
    definition = read(shape[2], "PRODUCT_DEFINITION")
    formation = read(definition[2], "PRODUCT_DEFINITION_FORMATION")
    product_id, product_name, *_ = read(formation[2], "PRODUCT")
    solid, = [ref for ref in rep[1] if entities[parser["ref_id"](ref)][0] == "MANIFOLD_SOLID_BREP"]
    assert product_id not in results
    results[product_id] = {"name": product_name, **measure(solid)}
# Use D406's existing absolute volume tolerance for prismatic solids.
tolerance = runpy.run_path(str(Path(__file__).with_name("qualify-step-native.py")))["VOLUME_TOL"]
assert set(results) == {"p1", "p2"}
for part, expected in (("p1", 2352), ("p2", 288)):
    assert abs(results[part]["volumeMm3"] - expected) <= tolerance, results[part]
print(json.dumps(results, indent=2))
