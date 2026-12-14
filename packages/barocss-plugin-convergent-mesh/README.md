# `@barocss/plugin-convergent-mesh`

Official BaroCSS CAD SPI v3 (`CadPluginV3`) extension package providing:

- **Convergent B-Rep × Mesh & Reverse Engineering (`@barocss/plugin-convergent-mesh/convergent`)**: Exact rational NURBS primitive fitting (`meshToBrep`) and direct precision convergent mesh operations (`applyConvergentMeshFeature`: datum-plane cut, mounting boss, cylindrical hole).
- **Point Cloud IO (`@barocss/plugin-convergent-mesh/point-cloud`)**: PLY (ASCII & binary LE/BE), XYZ/CSV, PTS, and ASTM E57 parsers/encoders & octree indexing (`readPointCloud`, `indexPointCloud`).
- **Unified SPI v3 Manifest (`@barocss/plugin-convergent-mesh/plugin`)**: `convergentMeshPlugin` (`id: 'barocss.plugin.convergent-mesh'`).
