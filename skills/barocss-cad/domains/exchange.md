# BaroCSS CAD — CAD File Exchange & Deterministic Replay Skill

Use this skill when importing or exporting neutral CAD formats (STEP, STL, GLB, DXF, SVG, PDF) or round-tripping parametric timeline scripts.

## Export Matrix
| Deliverable | MCP Tool / CLI | Notes |
|---|---|---|
| Exact NURBS B-Rep (CNC / CAD exchange) | `export_step` / `barocss-cad export --format step` | Deterministic ISO 10303-21 AP214/AP203; verify via `import_step` round-trip. |
| 3D Printing Mesh | `export_stl` / `barocss-cad export --format stl` | Watertight triangle mesh; confirm 0 open edges via `check`. |
| Web / 3D Viewer Asset | `export_asset` (`format: 'glb'`) | Binary glTF 2.0 with per-body materials & transforms. |
| 2D Drawings & Break Views | `export_drawing` / `export_asset` (`dxf` \| `svg` \| `pdf`) / `barocss-cad export --break-start ... --break-end ...` | Layered AC1015 DXF (`VISIBLE`, `HIDDEN`, `CENTER`, `DIM`, `BORDER`), Vector PDF 1.4, and SVG with optional curved-edge ISO Break Views (`breakView`). |
| Deterministic Geometry Snapshot | `export_snapshot` | Typed JSON with `volumeMm3`, `surfaceAreaMm2`, `bboxMm`, `snapshotSha256`, `sdkVersion`, and `disk` provenance. |
| Parametric Replay Script | `export_script` / `replay_script` | Reproduces parameters, sketches, features, and assemblies deterministically. |

## Best Practices
- Always run `check` (`exitCode === 0`) before exporting production STEP/STL/DXF artifacts.
- Inspect `bytes` and `sha256` in export receipts to verify reproducible builds in CI.
