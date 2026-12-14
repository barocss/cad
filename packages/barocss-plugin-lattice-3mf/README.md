# `@barocss/plugin-lattice-3mf`

Official BaroCSS CAD microkernel plugin (SPI v3) providing TPMS cellular lattices, additive manufacturing printability & 3MF packaging, voxel field / marching tetrahedra, and exact mesh-to-mesh clearance queries.

## Features

- **TPMS & Additive Manufacturing (`@barocss/plugin-lattice-3mf/tpms`)**: Implicit Gyroid/Schwarz-P/Diamond/Lidinoid/Split-P lattice generation (`evaluateTpmsField`, `generateTpmsLatticeMesh`), AM printability & tree support analysis (`analyzeAmPrintability`, `analyzeAmManifoldAndSupports`), 2D SIMP topology optimization (`runSimpTopologyOptimization2D`), and 3MF model/package writers (`build3mfModelXml`, `build3mfPackageFiles`).
- **Voxel Field & Marching Tetrahedra (`@barocss/plugin-lattice-3mf/voxel`)**: `voxelInsideFlags`, `voxelDepth`, `marchingTetrahedra`, `voxelNode`.
- **Exact Mesh Clearance (`@barocss/plugin-lattice-3mf/clearance`)**: `meshClearance` exact triangle-to-triangle distance & witness points.
- **SPI v3 Plugin Manifest (`@barocss/plugin-lattice-3mf/plugin`)**: `lattice3mfPlugin` / `createLattice3mfPlugin()` ready for `CadPluginHostV3`.

## Architecture Boundary

This package depends strictly one-way on `@barocss/cad` public entry points (`@barocss/cad` and `@barocss/cad/plugin`). The core kernel never imports back from `@barocss/plugin-*`.
