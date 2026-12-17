# Mixed-Dimension V-E-F-B Cell Model & Operator Algebra (#3593)

## 1. Boundary Decision: Layer 0 (`@barocss/cad`) vs. `@barocss/cad-model`

| Cell Dimension | Canonical Kind | Primary Layer | Storage Representation |
| --- | --- | --- | --- |
| `0D` | `point` (V) | Layer 0 (`@barocss/cad`) | Topological vertex / construction point record with persistent ID |
| `1D` | `wire` (E) | Layer 0 (`@barocss/cad`) | Ordered curve/edge chain (open or closed) with persistent edge IDs |
| `2D` | `sheet` (F) | Layer 0 (`@barocss/cad`) | Open shell / trimmed surface faces with orientation & boundary loops |
| `3D` | `solid` (B) | Layer 0 (`@barocss/cad`) | Closed manifold shell enclosing finite positive volume |

- **Layer 0 (`@barocss/cad`)** owns cell topology, dimensional validity rules, and the pure operator algebra (`promote`, `extract`, `reverseEdit`, `heal`).
- **`@barocss/cad-model`** owns selection-first commands, feature graph history, UI chips, and calls into the Layer 0 operator interface instead of scattering ad-hoc conversions.

## 2. Named Operator Algebra

1. **`promote`**: strictly raises cell dimension (`point -> wire -> sheet -> solid`) and records `sourceIds` lineage. Rejects same-or-lower target dimension (`INVALID_DIMENSION_TRANSITION`).
2. **`extract`**: strictly lowers cell dimension (`solid -> sheet -> wire -> point`) and records `sourceIds` lineage. Rejects same-or-higher target dimension (`INVALID_DIMENSION_TRANSITION`).
3. **`reverseEdit`**: wraps an edit descriptor with an invertible inverse-operation tag and lineage reference so selection-first actions route through a uniform undo/replay contract.
4. **`heal`**: repairs tolerance gaps, orientation flips, and non-manifold references on any cell dimension without changing its target dimension, reporting explicit `actions` taken.

## 3. Verification, Tessellation & STEP Round-Trip Policy

| Cell Kind | `checkBrep` | Tessellation | STEP Round-Trip |
| --- | --- | --- | --- |
| `point` | Finite coordinates & unique ID | Point glyph / omitted from triangle mesh | `CARTESIAN_POINT` / `VERTEX_POINT` |
| `wire` | Finite endpoints, non-zero arc length, loop closure flag | Polyline segments (`lines`), zero triangles | `WIRE_SHELL` / `EDGE_CURVE` |
| `sheet` | Consistent face normals, valid trim loops, open boundary allowed | Triangle mesh (`open-shell`), watertight check skipped | `SHELL_BASED_SURFACE_MODEL` / `OPEN_SHELL` |
| `solid` | Closed watertight manifold, positive signed volume, Euler check | Watertight triangle mesh (`closed-manifold`) | `MANIFOLD_SOLID_BREP` / `CLOSED_SHELL` |
