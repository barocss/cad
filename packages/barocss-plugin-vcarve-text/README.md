# `@barocss/plugin-vcarve-text`

Official BaroCSS CAD **SPI v3** vertical plugin (`barocss.plugin.vcarve-text`) for **parametric equation-driven 3D bicubic NURBS surfaces**, **true 3D medial-axis V-carve engraving**, and **exploded 2D/3D glyph contour arrangement & extrusion**.

---

## 1. Overview & Architecture

`@barocss/plugin-vcarve-text` provides safe mathematical surface synthesis, Constrained-Delaunay medial-axis CNC V-bit carving, and curved-arrangement glyph solid extrusion on top of `@barocss/cad` and `@barocss/cad/plugin` (**SPI v3**), with zero reverse dependency from the core microkernel (`pnpm check:microkernel === 0`).

1. **Parametric Equation-Driven 3D NURBS Surfaces (`./equation-vcarve`)** — Parses math expressions via a dedicated deterministic recursive-descent AST evaluator (zero `eval` or `Function()` code execution) across `explicit`, `parametric`, `cylindrical`, and `spherical` coordinate systems, adaptively fitting $C^2$ bicubic NURBS patches until midpoint deviation satisfies `toleranceMM`, and welding periodic seams and polar degeneracies via 4-corner union-find into strict-valid sheet B-Reps.
2. **True 3D Medial-Axis V-Carve Engraving (`./equation-vcarve`)** — Computes a hole-aware 2D Constrained Delaunay Triangulation inside outer + inner glyph contours, refines medial-axis ridge peaks via golden-section search, generates sharp chiseled corner ramps (`isSharpCornerTip`), optionally caps flat-bottom pocket depth (`maxDepthMM`), and maps the 3D V-trough onto planar or curved NURBS target faces.
3. **Exploded Text Contour Arrangement & Solid Extrusion (`./explode-text`)** — Converts raw glyph outlines (`line`, circular `arc`, and `cubic` Bezier segments) into non-overlapping planar curved arrangements (automatically uniting overlapping cursive/CJK strokes while preserving counter holes in `O`, `A`, `B`, `8`) and extrudes them into strict manifold 3D prismatic B-Reps.

```mermaid
flowchart LR
  Eq["Math AST (explicit / parametric / cylindrical / spherical)"] --> Fit["Adaptive Bicubic NURBS Fit + Seam/Pole Weld"]
  Glyph["2D Glyph Contours (Outer + Counter Holes)"] --> Arrange["explodeTextContours (Boolean Curved Arrangement)"]
  Arrange --> Extrude["extrudeExplodedText (3D Prismatic Solid B-Rep)"]
  Fit --> Target["Planar or Curved NURBS Target Surface"]
  Glyph --> CDT["Constrained Delaunay + Medial-Axis Spine"]
  Target --> VCarve["buildMedialAxisVCarve (3D Chiseled V-Trough B-Rep)"]
  CDT --> VCarve
```

---

## 2. Installation & Requirements

- **Runtime**: Node.js `>= 22.19.0`, modern browsers, or Web Workers (pure ESM, `"type": "module"`, `"sideEffects": false`).
- **Peer / Workspace Dependency**: `@barocss/cad` (`0.5.38`).
- **License**: MIT.

### Install from GitHub Release Tarballs

```json
{
  "dependencies": {
    "@barocss/cad": "https://github.com/barocss/cad/releases/download/v0.5.38/barocss-cad-0.5.38.tgz",
    "@barocss/plugin-vcarve-text": "https://github.com/barocss/cad/releases/download/v0.5.38/barocss-plugin-vcarve-text-0.5.38.tgz"
  }
}
```

### Subpath Exports

| Import Path | Contents |
| :--- | :--- |
| `@barocss/plugin-vcarve-text` | Full barrel (Equation Surface 3D + Medial-Axis V-Carve + Explode Text + SPI v3 manifest) |
| `@barocss/plugin-vcarve-text/equation-vcarve` | `buildEquationSurface3D`, `buildMedialAxisVCarve`, request/result & target types |
| `@barocss/plugin-vcarve-text/explode-text` | `explodeTextContours`, `extrudeExplodedText`, `ringToPrimitives`, contour/solid types |
| `@barocss/plugin-vcarve-text/plugin` | `vcarveTextPlugin`, `createVcarveTextPlugin`, `VCARVE_TEXT_PLUGIN_ID`, `VCARVE_TEXT_ACTION_IDS`, `VCARVE_TEXT_VIEW_IDS` |

---

## 3. Quick Start (Runnable TypeScript Examples)

### Example 1: Adaptive Bicubic NURBS Equation Surface (`explicit` & `spherical`)

```ts
import { buildEquationSurface3D } from '@barocss/plugin-vcarve-text/equation-vcarve';

// Damped radial ripple surface z(u, v) over [-20, 20] x [-20, 20] mm
const ripple = buildEquationSurface3D({
  id: 'acoustic_lens',
  coordSystem: 'explicit',
  zExpr: 'amp * cos(freq * hypot(u, v)) * exp(-0.02 * hypot(u, v))',
  uRange: [-20, 20],
  vRange: [-20, 20],
  parameters: { amp: 3.5, freq: 0.45 },
  toleranceMM: 0.02,
  initialSamplesU: 11,
  initialSamplesV: 11,
  maxSamples: 49,
});

console.log({
  valid: ripple.valid, // true (strict checkBrep)
  samples: [ripple.samplesU, ripple.samplesV],
  maxDeviationMM: ripple.maxDeviationMM,
});
```

### Example 2: 3D Medial-Axis V-Carve Engraving onto a Curved NURBS Surface

```ts
import {
  buildEquationSurface3D,
  buildMedialAxisVCarve,
} from '@barocss/plugin-vcarve-text/equation-vcarve';

// Build a gentle cylindrical-arch carrier surface
const arch = buildEquationSurface3D({
  id: 'arch_carrier',
  coordSystem: 'explicit',
  zExpr: '6 * cos(u / 25)',
  uRange: [-30, 30],
  vRange: [-15, 15],
  toleranceMM: 0.01,
});

// Carve an 'O'-like hollow rectangular frame with a 90-degree V-bit onto the NURBS surface
const outer = [[0, 0], [24, 0], [24, 16], [0, 16]] as const;
const innerHole = [[5, 4], [5, 12], [19, 12], [19, 4]] as const;

const carved = buildMedialAxisVCarve({
  id: 'engraved_badge',
  contours: [outer, innerHole],
  vBitAngleDeg: 90,
  maxDepthMM: 2.2,
  sharpCornerAngleDeg: 155,
  targetSurface: {
    kind: 'nurbs',
    surface: arch.surface,
    flipNormal: false,
  },
});

console.log({
  valid: carved.valid,
  sharpCornerCount: carved.sharpCornerCount,
  maxCarveDepthMM: carved.maxCarveDepthMM,
  removedVolumeEstimateMM3: carved.removedVolumeEstimateMM3,
});
```

### Example 3: Exploding & Extruding Overlapping 2D Text Glyph Contours

```ts
import {
  explodeTextContours,
  extrudeExplodedText,
} from '@barocss/plugin-vcarve-text/explode-text';

// Two overlapping rectangular strokes forming a '+' cross glyph
const verticalBar = [
  { x: 8, y: 0 }, { x: 14, y: 0 }, { x: 14, y: 22 }, { x: 8, y: 22 },
];
const horizontalBar = [
  { x: 0, y: 8 }, { x: 22, y: 8 }, { x: 22, y: 14 }, { x: 0, y: 14 },
];

const exploded = explodeTextContours([verticalBar, horizontalBar], {
  scale: 1.0,
  origin: [0, 0],
  angleDeg: 0,
  tolerance: 1e-3,
});

// Overlapping strokes are boolean-united into 1 clean outer component!
const extruded = extrudeExplodedText(exploded.components, {
  id: 'plus_glyph_3d',
  from: 0,
  height: 4.0,
});

console.log({
  componentCount: exploded.components.length, // 1
  strictValid: extruded.check.valid, // true
});
```

---

## 4. Complete Public API Reference

### 4.1 Equation-Driven 3D NURBS Surface (`./equation-vcarve`)

| Function | Request / Signature | Return Type |
| :--- | :--- | :--- |
| `buildEquationSurface3D(req)` | `req: EquationSurface3DRequest` | `EquationSurface3DResult` (`brep`, `surface`, `coordSystem`, `samplesU`, `samplesV`, `refinementPasses`, `maxDeviationMM`, `rmsDeviationMM`, `valid`, `checkReport`) |

#### `EquationSurface3DRequest` Options & Bounds

| Field | Type | Unit | Default | Valid Domain & Notes |
| :--- | :--- | :--- | :--- | :--- |
| `coordSystem` | `'explicit' \| 'parametric' \| 'cylindrical' \| 'spherical'` | — | *(required)* | `explicit`: `(u, v, zExpr)`; `parametric`: `(xExpr, yExpr, zExpr)`; `cylindrical`: `(rExpr*cos(u), rExpr*sin(u), zExpr)`; `spherical`: `(rExpr*sin(v)*cos(u), rExpr*sin(v)*sin(u), rExpr*cos(v))` |
| `zExpr`, `xExpr`, `yExpr`, `rExpr` | `string` | `mm` | mode-dependent | Safe math AST supporting `+ - * / ^`, `sin`, `cos`, `tan`, `asin`, `acos`, `atan`, `atan2`, `sinh`, `cosh`, `tanh`, `sqrt`, `abs`, `exp`, `log`, `min`, `max`, `hypot`, `pow`, constants `pi`, `tau`, `e`, variables `u`, `v` (and `x`, `y` in `explicit`, `r`, `theta` in `cylindrical`, `phi` in `spherical`) |
| `uRange`, `vRange` | `readonly [number, number]` | `mm` or `rad`/`deg` | *(required)* | Finite pairs with `uMax > uMin` and `vMax > vMin` |
| `angleUnit` | `'rad' \| 'deg'` | — | `'rad'` | Scales angular variables in `cylindrical` / `spherical` modes and trig helpers |
| `parameters` | `Readonly<Record<string, number>>` | user-defined | `{}` | Every parameter value must be a finite `number` |
| `toleranceMM` | `number` | `mm` | `0.05` | Strictly positive finite number (`> 0`) |
| `initialSamplesU`, `initialSamplesV` | `number` | grid points | `9` | Finite number `>= 2` (internally clamped to `[4, maxSamples]`) |
| `maxSamples` | `number` | grid points | `33` | Finite number `>= 5` (internally capped at `65` per axis to prevent memory explosion) |
| `maxRefinements` | `number` | passes | `3` | Finite number `>= 0` (internally capped at `4` adaptive subdivision passes) |

### 4.2 Medial-Axis V-Carve Engraving (`./equation-vcarve`)

| Function | Request / Signature | Return Type |
| :--- | :--- | :--- |
| `buildMedialAxisVCarve(req)` | `req: MedialAxisVCarveRequest` | `MedialAxisVCarveResult` (`brep`, `medialSpine`, `sharpCornerCount`, `maxCarveDepthMM`, `removedVolumeEstimateMM3`, `troughMesh`, `valid`, `checkReport`) |

#### `MedialAxisVCarveRequest` Options & Bounds

| Field | Type | Unit | Default | Valid Domain & Notes |
| :--- | :--- | :--- | :--- | :--- |
| `contours` | `readonly (readonly [number, number][])[]` | `mm` | *(required)* | Non-empty array of closed 2D rings; each ring must have `>= 3` distinct finite vertices |
| `vBitAngleDeg` | `number` | `deg` | *(required)* | Finite included cutter angle strictly in `(5, 175)` degrees (e.g., `60`, `90`, `120`) |
| `maxDepthMM` | `number` | `mm` | `Infinity` (uncapped V) | Optional finite positive flat-bottom pocket cap (`> 0`) |
| `targetSurface` | `VCarveSurfaceTarget` | — | `{ kind: 'planar', zOffsetMM: 0 }` | `{ kind: 'planar', zOffsetMM? }` (finite `zOffsetMM`) or `{ kind: 'nurbs', surface, uBounds?, vBounds?, flipNormal? }` (finite `[min, max]` bounds with `max > min` inside surface domain) |
| `medialStepMM` | `number` | `mm` | adaptive | Optional finite positive sampling spacing (`> 0`) |
| `sharpCornerAngleDeg` | `number` | `deg` | `155` | Finite interior convex angle threshold strictly in `(0, 180)` degrees |

### 4.3 Exploded Text Contours & Solid Extrusion (`./explode-text`)

| Function | Parameters & Units | Defaults & Valid Bounds | Returns |
| :--- | :--- | :--- | :--- |
| `explodeTextContours(contours, options?)` | `contours: readonly (readonly ExplodeTextPoint[])[]`, `options?: ExplodeTextContoursOptions` (`scale?`, `origin?: [number, number]`, `angleDeg?`, `curveMode?: 'arcs' \| 'cubic'`, `tolerance?`) | `contours` must be an array; `tolerance` finite `>= 1e-7 mm` (default `1e-3`); `scale > 0`, finite `origin` and `angleDeg` | `ExplodedTextContoursResult` (`components`, `cubicCurves`, `bounds`) |
| `extrudeExplodedText(components, options)` | `components: readonly ExplodedTextComponent[]`, `options: ExtrudeExplodedTextOptions` (`height: number`, `from?: number`, `id?`, `tag?`) | `components.length >= 1`; `height` finite in `(0, CadNumericPolicy.coordinateAbs]`; `from` (default `0`) finite with `\|from\| <= coordinateAbs` and `\|from + height\| <= coordinateAbs` | `ExtrudedExplodedTextResult` (`solid`, `brep`, `check`) |
| `ringToPrimitives(ring)` | `ring: readonly CurveSegment2[]` | Non-empty array of valid finite `line` (`a`, `b`) or `arc` (`c`, `r > 0`, finite `t0`, `sweep`) segments; filters slivers `< 1e-4 mm` | `ExplodedProfilePrimitive[]` |

---

## 5. Error Handling, Refusal Codes & Safety Limits

| Error / Refusal Code | Thrown Class | Trigger Condition | Recovery Guidance |
| :--- | :--- | :--- | :--- |
| `INVALID_INPUT` (`[INVALID_INPUT] ...`) | `BarocssError` | Malformed or unsafe math expression syntax, unknown variable/function, non-finite expression evaluation (`NaN`/`Infinity` at sample `(u,v)`), invalid `uRange`/`vRange`, `vBitAngleDeg` outside `(5, 175)`, `< 3` distinct contour vertices, or invalid NURBS `uBounds`/`vBounds` | Check math formula domain (e.g. avoid division by zero or `sqrt` of negative numbers on `[uMin, uMax]`), keep `vBitAngleDeg` in `(5, 175)`, and ensure closed contours have `>= 3` distinct finite vertices. |
| `[EXPLODE_TEXT_INPUT]` | `KernelError` | Non-array `contours`, `tolerance < 1e-7` or non-finite, empty `components` passed to `extrudeExplodedText`, non-positive or out-of-policy `height` / `from` elevation, or non-finite `CurveSegment2` coordinates/arc radius in `ringToPrimitives` | Supply `tolerance >= 1e-7 mm`, positive `height`, finite `from` within `CadNumericPolicy.coordinateAbs` (`1e6 mm`), and non-empty `components`. |
| `[EXPLODE_TEXT_TOPOLOGY]` | `KernelError` | Degenerate self-overlapping glyph contour that collapses below `< 2` arranged boundary segments or triggers a curved-arrangement topology error | Increase glyph scale or chord/arc `tolerance` to remove sub-micron self-intersections in malformed font outlines. |
| `[EXPLODE_TEXT_GEOMETRY]` | `KernelError` | All exploded glyph components canceled to empty solid output | Verify outer contour winding and ensure inner holes do not completely consume outer strokes. |

### Built-In Memory & Loop Caps

- **Equation Surface Grid Cap**: `maxSamples` is clamped to `<= 65` per axis (`<= 4,225` evaluation points per pass) and `maxRefinements` is clamped to `<= 4`.
- **Medial-Axis Ridge March Cap**: Bisector peak search is bounded to `<= 160` steps + `16` golden-section polish iterations per convex vertex.

---

## 6. SPI v3 & Studio Integration

```ts
import { CadPluginHostV3 } from '@barocss/cad/plugin';
import {
  vcarveTextPlugin,
  VCARVE_TEXT_PLUGIN_ID,
  VCARVE_TEXT_ACTION_IDS,
  VCARVE_TEXT_VIEW_IDS,
} from '@barocss/plugin-vcarve-text/plugin';

const host = new CadPluginHostV3();
host.register(vcarveTextPlugin);

console.log(VCARVE_TEXT_PLUGIN_ID); // 'barocss.plugin.vcarve-text'
console.log(VCARVE_TEXT_ACTION_IDS); // equationSurface, medialAxisVCarve, explodeText
console.log(VCARVE_TEXT_VIEW_IDS); // equationVCarve, textExtrude
```

- **Declared Permissions**: `['brep:read']`.
- **Contributed Actions**: `barocss.vcarve-text.equation-surface`, `barocss.vcarve-text.medial-axis-vcarve`, `barocss.vcarve-text.explode-text`.
- **Contributed Views**: `barocss.vcarve-text.equation-vcarve-view` (`dock`), `barocss.vcarve-text.text-extrude-view` (`inspector`).

---

## 7. Geometry Invariants & Verification

1. **Periodic Seam & Polar Apex Topological Welding**: Full $360^\circ$ cylindrical/toroidal surfaces and spherical polar caps automatically merge coincident boundary corners and pair opposing seam coedges (`closed: allEdgesPaired`), passing `checkBrep(brep)`.
2. **Coherent Curved-Target V-Carve Normals**: When engraving onto a NURBS target surface (`targetSurface.kind === 'nurbs'`), local $\partial S/\partial u \times \partial S/\partial v$ normals are coherently oriented across the patch (with optional `flipNormal: true`) so V-bit troughs never invert mid-stroke.
3. **Boolean Stroke Union + Counter-Hole Parity**: `explodeTextContours` unites overlapping glyph strokes via exact 2D curved Boolean arrangement before classifying hole containment depth, guaranteeing manifold solids in `extrudeExplodedText` (`check.valid === true`).
4. **Automated Boundary Fuzz Suite**: `test/vcarve-text-boundary-fuzz-sweep-3952.test.mjs` probes `NaN`, `±Infinity`, `0`, `-1`, and out-of-policy coordinates across every public entry point.

### Verification Commands

```bash
pnpm --filter @barocss/plugin-vcarve-text build:library
pnpm --filter @barocss/plugin-vcarve-text type-check
pnpm --filter @barocss/plugin-vcarve-text lint
pnpm --filter @barocss/plugin-vcarve-text test
```
