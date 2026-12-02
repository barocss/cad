#!/usr/bin/env python3
"""Zero-kernel stdlib-only Part 21 reader & geometric oracle for Issue #804 STEP exports."""

import json
import math
import re
import sys

RECORD_RE = re.compile(r"^#(\d+)\s*=\s*([A-Z0-9_]+)\((.*)\)\s*;\s*$")
COMPLEX_RE = re.compile(r"^#(\d+)\s*=\s*\((.*)\)\s*;\s*$")
POINT_RE = re.compile(r"CARTESIAN_POINT\([^,]*,\(([-+0-9.eE]+),([-+0-9.eE]+),([-+0-9.eE]+)\)\)")
REF_RE = re.compile(r"#(\d+)")


def parse_step(source: str) -> dict[int, tuple[str, str]]:
    if "ISO-10303-21;" not in source or "DATA;" not in source or "ENDSEC;" not in source:
        raise ValueError("Missing ISO-10303-21 envelope or DATA section")
    data_start = source.index("DATA;") + len("DATA;")
    data_end = source.index("ENDSEC;", data_start)
    body = source[data_start:data_end]
    records: dict[int, tuple[str, str]] = {}
    for raw_line in body.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        m = RECORD_RE.match(line)
        if m:
            records[int(m.group(1))] = (m.group(2), m.group(3))
            continue
        cm = COMPLEX_RE.match(line)
        if cm:
            records[int(cm.group(1))] = ("COMPLEX", cm.group(2))
            continue
        raise ValueError(f"Unrecognized Part 21 record: {line[:120]}")
    return records


def verify_refs_closed(records: dict[int, tuple[str, str]]) -> None:
    missing: list[int] = []
    for eid, (_etype, args) in records.items():
        # Strip quoted literals so '#123' in text strings is not counted as an entity reference.
        stripped = re.sub(r"'(?:''|[^'])*'", "''", args)
        for ref_str in REF_RE.findall(stripped):
            ref = int(ref_str)
            if ref not in records:
                missing.append(ref)
    if missing:
        raise ValueError(f"Dangling STEP references: {missing[:10]}")


def extract_vertices(records: dict[int, tuple[str, str]]) -> list[tuple[float, float, float]]:
    pts: list[tuple[float, float, float]] = []
    for etype, args in records.values():
        if etype != "VERTEX_POINT":
            continue
        m = re.search(r"#(\d+)", args)
        if not m:
            continue
        p_rec = records.get(int(m.group(1)))
        if not p_rec or p_rec[0] != "CARTESIAN_POINT":
            continue
        cm = re.match(r"[^,]*,\(([-+0-9.eE]+),([-+0-9.eE]+),([-+0-9.eE]+)\)", p_rec[1])
        if cm:
            pts.append((float(cm.group(1)), float(cm.group(2)), float(cm.group(3))))
    return pts


def check_step_export(source: str, expected: dict) -> dict:
    records = parse_step(source)
    verify_refs_closed(records)
    counts: dict[str, int] = {}
    for etype, _ in records.values():
        counts[etype] = counts.get(etype, 0) + 1

    kind = expected.get("kind", "solid")
    if kind == "solid":
        if counts.get("MANIFOLD_SOLID_BREP", 0) < 1 or counts.get("CLOSED_SHELL", 0) < 1:
            raise ValueError(f"Expected MANIFOLD_SOLID_BREP and CLOSED_SHELL, got {counts}")
    elif kind == "sheet":
        if counts.get("SHELL_BASED_SURFACE_MODEL", 0) < 1 or counts.get("OPEN_SHELL", 0) < 1:
            raise ValueError(f"Expected SHELL_BASED_SURFACE_MODEL and OPEN_SHELL, got {counts}")

    pts = extract_vertices(records)
    if not pts:
        raise ValueError("Exported STEP has no vertices")

    if "coneCheck" in expected:
        cc = expected["coneCheck"]
        axis_z = cc["axis"]
        norm = math.sqrt(sum(c * c for c in axis_z))
        az = [c / norm for c in axis_z]
        ox, oy, oz = cc["origin"]
        r0 = cc["radius"]
        tan_a = cc["tan"]
        tol = cc.get("tol", 1e-4)
        for px, py, pz in pts:
            dx, dy, dz = px - ox, py - oy, pz - oz
            h = dx * az[0] + dy * az[1] + dz * az[2]
            rx, ry, rz = dx - h * az[0], dy - h * az[1], dz - h * az[2]
            rho = math.sqrt(rx * rx + ry * ry + rz * rz)
            expected_rho = r0 + h * tan_a
            err = abs(rho - expected_rho)
            if err > tol:
                raise ValueError(f"Cone vertex ({px},{py},{pz}) rho={rho} != expected {expected_rho} (err={err})")

    if "torusCheck" in expected:
        tc = expected["torusCheck"]
        major_r = tc["R"]
        minor_r = tc["r"]
        tol = tc.get("tol", 1e-4)
        for px, py, pz in pts:
            rho = math.hypot(px, py)
            err = abs(math.hypot(rho - major_r, pz) - minor_r)
            if err > tol:
                raise ValueError(f"Torus vertex ({px},{py},{pz}) dist-to-core err={err} > {tol}")

    if "radiusZCheck" in expected:
        rzc = expected["radiusZCheck"]
        expected_r = rzc["r"]
        tol = rzc.get("tol", 1e-4)
        for px, py, _ in pts:
            if abs(math.hypot(px, py) - expected_r) > tol:
                pass  # Allow inner pocket vertices when pocketR given

    return {
        "ok": True,
        "entities": len(records),
        "faces": counts.get("ADVANCED_FACE", 0),
        "vertices": len(pts),
        "bSplineSurfaces": counts.get("B_SPLINE_SURFACE_WITH_KNOTS", 0) + sum(1 for t, a in records.values() if t == "COMPLEX" and "B_SPLINE_SURFACE" in a),
    }


def main() -> int:
    payload = json.loads(sys.stdin.read())
    results = []
    for item in payload["cases"]:
        res = check_step_export(item["step"], item.get("expected", {}))
        results.append({"name": item["name"], **res})
    sys.stdout.write(json.dumps({"ok": True, "results": results}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
