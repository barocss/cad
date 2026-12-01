"""Independent ISO 10303-21 STEP assembly graph, transform and validation-property checker.
Python stdlib only — zero kernel or product imports.
Usage: python3 -I step-assembly-independent-check.py file.step expected.json
"""
import collections
import json
import math
import re
import sys
from pathlib import Path

TOKEN = re.compile(
    r"(?P<space>\s+)|"
    r"(?P<comment>/\*.*?\*/)|"
    r"(?P<string>'(?:[^']|'')*')|"
    r"(?P<ref>#[1-9]\d*)|"
    r"(?P<enum>\.[A-Z0-9_]+\.)|"
    r"(?P<number>[+-]?(?:\d+\.?\d*|\.\d+)(?:[Ee][+-]?\d+)?)|"
    r"(?P<word>[A-Z_][A-Z0-9_-]*)|"
    r"(?P<punct>[(),;=$*])",
    re.S,
)


def tokenize(source: str):
    out = []
    at = 0
    while at < len(source):
        m = TOKEN.match(source, at)
        if not m:
            raise ValueError(f"unexpected token at offset {at}: {source[at:at+20]!r}")
        kind = m.lastgroup
        if kind not in ("space", "comment"):
            out.append((kind, m.group()))
        at = m.end()
    return out


def decode_step_string(tok: str) -> str:
    raw = tok[1:-1].replace("''", "'")
    # Decode \X4\...\X0\ and \\ escapes
    out = []
    i = 0
    while i < len(raw):
        if raw[i] == "\\" and i + 1 < len(raw):
            if raw[i + 1] == "\\":
                out.append("\\")
                i += 2
                continue
            if raw.startswith("\\X4\\", i):
                end = raw.find("\\X0\\", i + 4)
                if end > i + 4 and (end - (i + 4)) % 8 == 0:
                    for j in range(i + 4, end, 8):
                        out.append(chr(int(raw[j:j + 8], 16)))
                    i = end + 4
                    continue
        out.append(raw[i])
        i += 1
    return "".join(out)


def parse_value(toks, pos):
    kind, val = toks[pos]
    if kind == "punct" and val == "(":
        pos += 1
        items = []
        if toks[pos] == ("punct", ")"):
            return items, pos + 1
        while True:
            item, pos = parse_value(toks, pos)
            items.append(item)
            if toks[pos] == ("punct", ","):
                pos += 1
                continue
            if toks[pos] == ("punct", ")"):
                return items, pos + 1
            raise ValueError(f"bad list at {toks[pos]}")
    if kind == "string":
        return decode_step_string(val), pos + 1
    if kind == "ref":
        return ("ref", int(val[1:])), pos + 1
    if kind == "enum":
        return ("enum", val[1:-1]), pos + 1
    if kind == "number":
        return float(val), pos + 1
    if kind == "punct" and val == "$":
        return None, pos + 1
    if kind == "punct" and val == "*":
        return ("derived",), pos + 1
    if kind == "word":
        args, pos = parse_value(toks, pos + 1)
        return ("typed", val, args), pos
    raise ValueError(f"unexpected value token {toks[pos]}")


def parse_step(source: str):
    toks = tokenize(source)
    stmts = []
    cur = []
    for t in toks:
        if t == ("punct", ";"):
            stmts.append(cur)
            cur = []
        else:
            cur.append(t)
    if cur:
        raise ValueError("unterminated statement")

    in_data = False
    schema = []
    entities = collections.OrderedDict()
    raw_refs = {}
    for stmt in stmts:
        if stmt == [("word", "DATA")]:
            in_data = True
            continue
        if stmt == [("word", "ENDSEC")]:
            in_data = False
            continue
        if not in_data:
            if stmt and stmt[0] == ("word", "FILE_SCHEMA"):
                schema = [decode_step_string(v) for k, v in stmt if k == "string"]
            continue
        if len(stmt) < 4 or stmt[0][0] != "ref" or stmt[1] != ("punct", "="):
            raise ValueError(f"invalid DATA record: {stmt[:4]}")
        eid = int(stmt[0][1][1:])
        if eid in entities:
            raise ValueError(f"duplicate entity #{eid}")
        body = stmt[2:]
        raw_refs[eid] = [int(v[1:]) for k, v in body if k == "ref"]
        if body[0] == ("punct", "("):
            parts = []
            pos = 1
            while pos < len(body) and body[pos] != ("punct", ")"):
                if body[pos][0] != "word":
                    raise ValueError(f"bad complex part in #{eid}")
                pname = body[pos][1]
                pargs, pos = parse_value(body, pos + 1)
                parts.append((pname, pargs))
            if pos != len(body) - 1 or body[pos] != ("punct", ")"):
                raise ValueError(f"unbalanced complex entity #{eid}")
            entities[eid] = ("COMPLEX", parts)
        else:
            ename = body[0][1]
            eargs, pos = parse_value(body, 1)
            if pos != len(body):
                raise ValueError(f"trailing tokens in #{eid}")
            entities[eid] = (ename, eargs)
    if not entities or not schema:
        raise ValueError("missing DATA records or FILE_SCHEMA")
    for eid, refs in raw_refs.items():
        for target in refs:
            if target not in entities:
                raise ValueError(f"dangling reference #{target} from #{eid}")
    return entities, schema


def ref_id(v):
    return v[1] if isinstance(v, tuple) and v[0] == "ref" else None


def unit(v):
    n = math.sqrt(sum(c * c for c in v))
    if n == 0:
        raise ValueError("zero direction vector")
    return [c / n for c in v]


def cross(a, b):
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]


def dot(a, b):
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def read_frame(entities, v):
    eid = ref_id(v)
    ename, args = entities[eid]
    if ename != "AXIS2_PLACEMENT_3D":
        raise ValueError(f"expected AXIS2_PLACEMENT_3D, got {ename}")
    _, pt_args = entities[ref_id(args[1])]
    o = [float(x) for x in pt_args[1]]
    if args[2] is None:
        z = [0.0, 0.0, 1.0]
    else:
        _, z_args = entities[ref_id(args[2])]
        z = unit([float(x) for x in z_args[1]])
    if args[3] is None:
        x = [1.0, 0.0, 0.0] if abs(z[0]) < 0.9 else [0.0, 1.0, 0.0]
    else:
        _, x_args = entities[ref_id(args[3])]
        x = unit([float(x) for x in x_args[1]])
    d = dot(x, z)
    x = unit([x[i] - d * z[i] for i in range(3)])
    y = cross(z, x)
    return o, x, y, z


def transform_from_frames(f1, f2):
    o1, x1, y1, z1 = f1
    o2, x2, y2, z2 = f2
    m = [0.0] * 9
    for i in range(3):
        for j in range(3):
            m[3 * i + j] = x2[i] * x1[j] + y2[i] * y1[j] + z2[i] * z1[j]
    t = [
        o2[0] - (m[0] * o1[0] + m[1] * o1[1] + m[2] * o1[2]),
        o2[1] - (m[3] * o1[0] + m[4] * o1[1] + m[5] * o1[2]),
        o2[2] - (m[6] * o1[0] + m[7] * o1[1] + m[8] * o1[2]),
    ]
    return m, t


def compose(p, c):
    a, tp = p
    b, tc = c
    m = [0.0] * 9
    for i in range(3):
        for j in range(3):
            m[3 * i + j] = a[3 * i] * b[j] + a[3 * i + 1] * b[3 + j] + a[3 * i + 2] * b[6 + j]
    t = [
        a[0] * tc[0] + a[1] * tc[1] + a[2] * tc[2] + tp[0],
        a[3] * tc[0] + a[4] * tc[1] + a[5] * tc[2] + tp[1],
        a[6] * tc[0] + a[7] * tc[1] + a[8] * tc[2] + tp[2],
    ]
    return m, t


def check(source: str, expected: dict):
    entities, schema = parse_step(source)
    counts = collections.Counter(ename for ename, _ in entities.values())

    # Schema check
    expected_schema = expected["schema"]
    if expected_schema == "AP214":
        if not schema[0].startswith("AUTOMOTIVE_DESIGN"):
            raise ValueError(f"expected AP214 schema, got {schema}")
    elif expected_schema == "AP242":
        if not schema[0].startswith("AP242_"):
            raise ValueError(f"expected AP242 schema, got {schema}")
    else:
        raise ValueError(f"unsupported expected schema {expected_schema}")

    # Millimetre unit check
    mm_units = [
        eid for eid, (ename, body) in entities.items()
        if ename == "COMPLEX"
        and any(p == "LENGTH_UNIT" for p, _ in body)
        and any(p == "SI_UNIT" and a == [("enum", "MILLI"), ("enum", "METRE")] for p, a in body)
    ]
    if len(mm_units) != 1:
        raise ValueError(f"expected 1 millimetre LENGTH_UNIT, found {len(mm_units)}")

    # Entity counts
    for key, want in expected["counts"].items():
        if counts[key] != want:
            raise ValueError(f"entity count mismatch for {key}: got {counts[key]}, expected {want}")

    # Products & Product Definitions
    pd_info = {}
    pds_to_def = {}
    pd_reps = collections.defaultdict(set)
    for eid, (ename, args) in entities.items():
        if ename == "PRODUCT_DEFINITION":
            _, f_args = entities[ref_id(args[2])]
            _, p_args = entities[ref_id(f_args[2])]
            pd_info[eid] = {"id": p_args[0], "name": p_args[1], "revision": f_args[0]}
        elif ename == "PRODUCT_DEFINITION_SHAPE":
            pds_to_def[eid] = ref_id(args[2])

    for eid, (ename, args) in entities.items():
        if ename == "SHAPE_DEFINITION_REPRESENTATION":
            def_ref = pds_to_def.get(ref_id(args[0]))
            if def_ref in pd_info:
                pd_reps[def_ref].add(ref_id(args[1]))

    # CDSR -> NAUO
    cdsr_by_nauo = {}
    for eid, (ename, args) in entities.items():
        if ename != "CONTEXT_DEPENDENT_SHAPE_REPRESENTATION":
            continue
        nauo_ref = pds_to_def.get(ref_id(args[1]))
        rel_ename, rel_body = entities[ref_id(args[0])]
        if rel_ename == "COMPLEX":
            rr = next(a for p, a in rel_body if p == "REPRESENTATION_RELATIONSHIP")
            rrwt = next(a for p, a in rel_body if p == "REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION")
            rep1, rep2, idt_ref = ref_id(rr[2]), ref_id(rr[3]), ref_id(rrwt[0])
        else:
            rep1, rep2, idt_ref = ref_id(rel_body[2]), ref_id(rel_body[3]), ref_id(rel_body[4])
        cdsr_by_nauo[nauo_ref] = (rep1, rep2, idt_ref)

    # Ordered occurrences per parent PRODUCT_DEFINITION
    occurrences_by_parent = collections.defaultdict(list)
    children_set = set()
    for eid, (ename, args) in entities.items():
        if ename != "NEXT_ASSEMBLY_USAGE_OCCURRENCE":
            continue
        parent_ref, child_ref = ref_id(args[3]), ref_id(args[4])
        children_set.add(child_ref)
        rep1, rep2, idt_ref = cdsr_by_nauo[eid]
        idt_name, idt_args = entities[idt_ref]
        if idt_name != "ITEM_DEFINED_TRANSFORMATION":
            raise ValueError(f"expected ITEM_DEFINED_TRANSFORMATION, got {idt_name}")
        f1 = read_frame(entities, idt_args[2])
        f2 = read_frame(entities, idt_args[3])
        if rep1 in pd_reps[child_ref] and rep2 in pd_reps[parent_ref]:
            placement = transform_from_frames(f1, f2)
        elif rep1 in pd_reps[parent_ref] and rep2 in pd_reps[child_ref]:
            placement = transform_from_frames(f2, f1)
        else:
            raise ValueError(f"CDSR rep mismatch for NAUO #{eid}")
        occurrences_by_parent[parent_ref].append({
            "id": args[0],
            "name": args[1],
            "childRef": child_ref,
            "childId": pd_info[child_ref]["id"],
            "childName": pd_info[child_ref]["name"],
            "placement": placement,
        })

    roots = [pd for pd in pd_info if pd not in children_set]
    if len(roots) != 1:
        raise ValueError(f"expected 1 root PRODUCT_DEFINITION, found {len(roots)}")
    root_ref = roots[0]

    # Verify ordered tree + world transforms within 1e-9
    tol = expected.get("tolerance", 1e-9)
    max_mat_err = 0.0
    max_off_err = 0.0
    leaves = []

    def walk(pd_ref, world, path):
        nonlocal max_mat_err, max_off_err
        occs = occurrences_by_parent.get(pd_ref, [])
        if not occs:
            leaves.append({
                "path": "/".join(path),
                "productId": pd_info[pd_ref]["id"],
                "productName": pd_info[pd_ref]["name"],
                "revision": pd_info[pd_ref]["revision"],
                "matrix": world[0],
                "offset": world[1],
            })
            return
        for occ in occs:
            next_world = compose(world, occ["placement"])
            walk(occ["childRef"], next_world, path + [occ["id"]])

    walk(root_ref, ([1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0], [0.0, 0.0, 0.0]), [])

    if pd_info[root_ref]["id"] != expected["rootId"]:
        raise ValueError(f"root id mismatch: {pd_info[root_ref]['id']} vs {expected['rootId']}")
    if len(leaves) != len(expected["leaves"]):
        raise ValueError(f"leaf count mismatch: {len(leaves)} vs {len(expected['leaves'])}")

    for actual, want in zip(leaves, expected["leaves"]):
        if actual["path"] != want["path"]:
            raise ValueError(f"ordered path mismatch: {actual['path']} vs {want['path']}")
        if actual["productId"] != want["productId"]:
            raise ValueError(f"shared product id mismatch at {actual['path']}: {actual['productId']} vs {want['productId']}")
        if "revision" in want and actual["revision"] != want["revision"]:
            raise ValueError(f"revision mismatch at {actual['path']}: {actual['revision']} vs {want['revision']}")
        for a, w in zip(actual["matrix"], want["matrix"]):
            err = abs(a - w)
            max_mat_err = max(max_mat_err, err)
            if err > tol:
                raise ValueError(f"matrix error {err} > {tol} at {actual['path']}")
        for a, w in zip(actual["offset"], want["offset"]):
            err = abs(a - w)
            max_off_err = max(max_off_err, err)
            if err > tol:
                raise ValueError(f"offset error {err} > {tol} at {actual['path']}")

    # Verify CAx-IF geometric validation property volume on root
    gvp_volumes = []
    for eid, (ename, args) in entities.items():
        if ename != "PROPERTY_DEFINITION_REPRESENTATION":
            continue
        p_name, p_args = entities[ref_id(args[0])]
        if p_name != "PROPERTY_DEFINITION" or p_args[0] != "geometric validation property":
            continue
        r_name, r_args = entities[ref_id(args[1])]
        if r_name == "REPRESENTATION" and r_args[0] == "volume":
            m_name, m_args = entities[ref_id(r_args[1][0])]
            if m_name == "MEASURE_REPRESENTATION_ITEM" and isinstance(m_args[1], tuple) and m_args[1][0] == "typed":
                gvp_volumes.append((pds_to_def.get(ref_id(p_args[2])), float(m_args[1][2][0])))

    root_vol = next((v for owner, v in reversed(gvp_volumes) if owner == root_ref), None)
    vol_rel_err = None
    if "totalVolume" in expected:
        if root_vol is None:
            raise ValueError("missing root geometric validation property volume")
        vol_rel_err = abs(root_vol - expected["totalVolume"]) / abs(expected["totalVolume"])
        if vol_rel_err > tol:
            raise ValueError(f"root GVP volume relative error {vol_rel_err} > {tol}")

    return {
        "status": "PASS",
        "schema": schema[0],
        "rootId": pd_info[root_ref]["id"],
        "entityCounts": {k: counts[k] for k in sorted(expected["counts"])},
        "leafOrder": [l["path"] for l in leaves],
        "sharedProductIds": sorted({l["productId"] for l in leaves}),
        "maxMatrixError": max_mat_err,
        "maxOffsetError": max_off_err,
        "rootValidationVolume": root_vol,
        "volumeRelativeError": vol_rel_err,
    }


def main():
    if len(sys.argv) != 3:
        raise SystemExit("Usage: python3 -I step-assembly-independent-check.py file.step expected.json")
    source = Path(sys.argv[1]).read_text("utf-8")
    expected = json.loads(Path(sys.argv[2]).read_text("utf-8"))
    result = check(source, expected)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
