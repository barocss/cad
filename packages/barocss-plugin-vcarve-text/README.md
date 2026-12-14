# `@barocss/plugin-vcarve-text`

Official BaroCSS CAD microkernel plugin (SPI v3) providing parametric equation-driven 3D NURBS surfaces, medial-axis V-carve engraving, and exploded 3D text contour extrusion.

## Features

- **Equation Surfaces & V-Carve (`@barocss/plugin-vcarve-text/equation-vcarve`)**: `buildEquationSurface3D` (Cartesian/cylindrical/spherical NURBS surface fitting from safe mathematical expressions) and `buildMedialAxisVCarve` (variable-depth V-bit trough & medial-axis engraving).
- **Exploded 3D Text (`@barocss/plugin-vcarve-text/explode-text`)**: `explodeTextContours` and `extrudeExplodedText` for robust multi-contour glyph extrusion into B-Rep solids.
- **SPI v3 Plugin Manifest (`@barocss/plugin-vcarve-text/plugin`)**: `vcarveTextPlugin` / `createVcarveTextPlugin()` ready for `CadPluginHostV3`.

## Architecture Boundary

This package depends strictly one-way on `@barocss/cad` public entry points (`@barocss/cad` and `@barocss/cad/plugin`). The core kernel never imports back from `@barocss/plugin-*`.
