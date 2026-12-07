# Engineering WebGPU SDK & Hybrid Reverse Engineering

BaroCSS provides two dedicated engineering pipelines that go far beyond a generic 3D scene graph:

1. **Standalone Engineering WebGPU SDK (`@barocss/gpu/api`)** — A Three.js-ergonomic, CAD/Robotics/Digital-Twin-native WebGPU stage (`createEngineeringStage`) built directly on `@barocss/gpu`, with physically calibrated engineering PBR materials, studio lighting rigs, live solid-capped section planes, FEA/CFD/EMI scalar vertex heatmaps, and exact B-rep topology picking.
2. **Hybrid Scan-Mesh & SubD-to-Brep Reverse Engineering (`@barocss/cad/mesh`)** — A pure TypeScript, zero-WASM scan-to-CAD reconstruction pipeline (`reverseEngineerMeshToCad`, `extractLoftSectionsFromMesh`) that repairs broken STL/OBJ scans, applies feature-preserving QEM decimation, recognizes analytic primitives (planes, cylinders, cones, spheres), audits Hausdorff/RMS deviation, applies precision Boolean mounting features, and exports ISO 10303 STEP AP214.

![Live WebGPU EngineeringStage showing Hybrid Reverse-Engineered Mount, Scalar Heatmap with Section Cap, and Multi-Material Assembly](/shots/guide/engineering-webgpu-sdk-live.png)

---

## Why `@barocss/gpu` Instead of Generic Three.js for Engineering Apps

Generic WebGL/WebGPU scene graphs optimize for games and marketing scenes. Engineering applications (CAD viewers, robotics digital twins, CAM/DFM inspection tools, multiphysics post-processors) hit immediate walls with triangle-only engines.

| Capability | Generic 3D Engine (Three.js / Babylon) | BaroCSS Engineering WebGPU SDK (`@barocss/gpu/api`) |
| --- | --- | --- |
| **Coordinate system** | Y-up default (requires axis swizzling for CAD/URDF) | Native **Z-up millimetres** — `@barocss/cad` meshes pass through zero-copy |
| **Topology picking** | Triangle index only; no CAD face/edge/instance identity | Exact **B-rep Face ID + Part ID + Instance Index + World XYZ** (`pickTopologyAt`) |
| **Solid section cuts** | Open hollow shells on clipping planes unless custom stencil passes are written | Native **live section plane with solid cap fill & ISO 128 hatch** (`setSectionPlane`) |
| **Engineering materials** | Manual PBR metalness/roughness guessing | 10 calibrated presets (`aluminum-6061`, `titanium-ti6al4v`, `brass-c360`, `polycarbonate-clear`, etc.) |
| **Multiphysics overlays** | Custom shader / vertex color boilerplate | 1-line **scalar colormap overlays** (`turbo`, `viridis`, `coolwarm`) via `setScalarOverlay` |
| **Large assemblies** | Per-mesh draw-call bottlenecks at 1,000+ parts | GPU-driven frustum + Hi-Z culling, instanced batching, and memory telemetry (`getStats`) |
| **Edge display** | Crease-angle guessing (`EdgesGeometry`) misses tangent CAD seams | Exact **B-rep boundary polylines** rendered as crisp screen-space lines |

---

## Part 1 — Standalone Engineering WebGPU SDK (`@barocss/gpu/api`)

### Quick Start: Mount an Engineering Stage in 15 Lines

```ts
import { part } from '@barocss/cad/api';
import { createViewer } from '@barocss/gpu/viewer';
import { createEngineeringStage } from '@barocss/gpu/api';

// 1. Build or import any B-rep CAD part (Z-up, mm)
const bracket = part('bracket')
  .box({ w: 80, d: 40, h: 12 })
  .hole(b => b.faces().facing('+z'), { d: 10, x: 40, y: 20 });

// 2. Create a calibrated WebGPU stage
const stage = createEngineeringStage({
  lightingPreset: 'studio-3point',
  view: 'iso',
  projection: 'perspective',
})
  .addPart('bracket_housing', bracket.meshes()[0], {
    material: 'aluminum-6061',
    showEdges: true,
  })
  .setSectionPlane({ axis: 'z', offset: 6, capColor: '#f5b938' });

// 3. Mount onto a live WebGPU canvas Viewer
const viewer = await createViewer(canvas, { grid: true });
stage.mount(viewer);

// 4. Query exact B-rep topology on pointer click
canvas.addEventListener('pointerdown', async (ev) => {
  const hit = await stage.pickTopologyAt(viewer, ev.offsetX, ev.offsetY);
  console.log(hit); // { partId: 'bracket_housing', faceId: 3, instanceIndex: 0, worldPoint: [...] }
});
```

### Calibrated Engineering Material Presets (`ENGINEERING_MATERIALS`)

Every preset encodes physically grounded sRGB albedo, metallic factor, roughness, and optional optical transmittance:

| Material ID | Albedo | Metallic | Roughness | Opacity | Typical Use |
| --- | --- | --- | --- | --- | --- |
| `aluminum-6061` | `#cfd6de` | `0.92` | `0.28` | `1.0` | CNC housings, plates, robot links |
| `stainless-304` | `#dce2e8` | `0.95` | `0.22` | `1.0` | Shafts, fasteners, manifolds |
| `titanium-ti6al4v` | `#9ea5ae` | `0.88` | `0.34` | `1.0` | Aerospace brackets, actuators |
| `anodized-black` | `#242933` | `0.82` | `0.32` | `1.0` | Optical mounts, chassis frames |
| `brass-c360` | `#d4af5a` | `0.94` | `0.26` | `1.0` | Bushings, valves, worm gears |
| `copper-c110` | `#d27c54` | `0.95` | `0.24` | `1.0` | Busbars, thermal cold plates |
| `abs-dark` | `#2c323d` | `0.04` | `0.56` | `1.0` | Injection-molded enclosures |
| `polycarbonate-clear` | `#e6f2fa` | `0.00` | `0.08` | `0.36` | Safety covers, inspection windows |
| `carbon-weave` | `#1f232a` | `0.22` | `0.38` | `1.0` | Drone frames, lightweight booms |
| `rubber-epdm` | `#1b1d22` | `0.00` | `0.84` | `1.0` | O-rings, gaskets, bumpers |

### Studio Lighting Rigs (`STUDIO_LIGHTING_PRESETS`)

| Preset ID | Background | Lighting Strategy | Best For |
| --- | --- | --- | --- |
| `studio-3point` | Deep navy gradient (`#181d27` → `#0f131a`) | Warm key + cool fill + amber rim | Product review & marketing renders |
| `technical-high-key` | Light drafting gradient (`#eef2f7` → `#d8e0eb`) | Dual high-key white directional | Technical specs & print documentation |
| `dark-showcase` | Pitch slate (`#12151e` → `#080a0f`) | High-contrast hero key + steel blue rim | Hardware showcase & dark-mode dashboards |
| `inspection-flat` | Neutral charcoal (`#1c2028`) | Symmetrical overhead fill | Surface deviation, FEA & DFM inspection |

### 1-Line FEA / Thermal / CFD / EMI Scalar Overlays

Attach any per-vertex engineering scalar array (Von Mises stress, temperature, velocity magnitude, acoustic SPL, or scan-to-CAD deviation) using `setScalarOverlay`:

```ts
import { createEngineeringStage, buildScalarVertexColors } from '@barocss/gpu/api';

const mesh = bracket.meshes()[0];
const vertexCount = mesh.positions.length / 3;
const vonMisesMPa = new Float32Array(vertexCount);
for (let i = 0; i < vertexCount; i++) {
  const x = mesh.positions[i * 3];
  vonMisesMPa[i] = Math.abs(x - 40) * 4.2;
}

stage
  .setLightingPreset('inspection-flat')
  .setScalarOverlay('bracket_housing', vonMisesMPa, {
    colormap: 'turbo', // 'turbo' | 'viridis' | 'coolwarm'
    min: 0,
    max: 180,
  })
  .mount(viewer);

// Remove overlay to return to calibrated PBR metal shading
stage.clearScalarOverlay('bracket_housing').mount(viewer);
```

### Live Memory & Geometry Budget Telemetry (`getStats`)

Monitor scene complexity before uploading massive assemblies or running in constrained browser tabs:

```ts
const stats = stage.getStats();
console.log(stats);
// {
//   partCount: 3,
//   totalInstances: 12,
//   totalVertices: 18420,
//   totalTriangles: 34112,
//   estimatedGpuMB: 0.914,
//   lightingPreset: 'studio-3point',
//   sectionActive: true,
//   scalarOverlayParts: 1
// }
```

---

## Part 2 — Hybrid Scan-Mesh & SubD-to-Brep Reverse Engineering (`@barocss/cad/mesh`)

3D scanners, photogrammetry tools, and sculpt/SubD modelers produce dense, noisy, often broken triangle meshes (holes, flipped normals, non-manifold fins). Manufacturing requires watertight **exact analytic B-rep solids** with precision datum features and ISO 10303 **STEP AP214** output.

`reverseEngineerMeshToCad` executes the full 6-stage reconstruction pipeline in pure TypeScript:

```txt
Input (STL / OBJ / Triangle Soup)
  │
  ├─ 1. Diagnose       (diagnoseMesh: open holes, non-manifold edges, winding defects)
  ├─ 2. Auto-Repair    (repairMesh: weld seams, orient outward, fill scan holes, remove fins)
  ├─ 3. QEM Decimate   (decimateMesh: feature-preserving quadric error simplification)
  ├─ 4. Recognize      (convertMeshToCad: plane, cylinder, cone, sphere + adaptive Hausdorff tolerance)
  ├─ 5. Deviation Audit(meshDistance: max Hausdorff & RMS error between scan and reconstructed B-rep)
  ├─ 6. Hybrid Boolean (booleanAnalytic with automatic facetBoolean fallback for precision datum features)
  └─ 7. STEP Export    (exportStep: ISO 10303-21 AP214 MANIFOLD_SOLID_BREP)
```

### Example: Damaged Scan Mesh → Precision Machined Part → STEP AP214

```ts
import { reverseEngineerMeshToCad } from '@barocss/cad/mesh';
import { brepFromPrismatic, prismaticFromProfile } from '@barocss/cad';

// Precision machined bore tool (exact analytic cylinder B-rep)
const boreTool = brepFromPrismatic(
  prismaticFromProfile({
    outer: [
      { kind: 'arc', start: [46, 24], center: [36, 24], direction: 'ccw' },
      { kind: 'arc', start: [26, 24], center: [36, 24], direction: 'ccw' },
    ],
    height: 30,
    from: -4,
    tag: 'bore',
  }),
  { id: 'bore' },
);

// Reconstruct damaged STL/OBJ scan and apply precision Boolean cut
const result = reverseEngineerMeshToCad(
  { kind: 'stl', data: scannedStlBytes },
  {
    id: 'hybrid_mount',
    autoRepair: true,
    maxTriangles: 5000,
    featureAngleDeg: 35,
    precisionOps: [
      { kind: 'difference', tool: boreTool, id: 'datum_bore' },
    ],
    exportStep: true,
    stepName: 'HybridScannedMount',
  },
);

console.log({
  repaired: result.report.repairReport?.closed,
  holesFilled: result.report.repairReport?.holesFilled,
  analyticFaces: result.report.recognition.analyticFaces,
  maxDeviationMM: result.report.maxDeviationMM,
  rmsDeviationMM: result.report.rmsDeviationMM,
  usedFacetFallback: result.report.usedFacetBooleanFallback,
  stepBytes: result.report.stepBytes,
});
```

### Multi-Slice Parametric Cross-Section Extraction (`extractLoftSectionsFromMesh`)

For organic scans, ducts, blades, or ergonomic grips that should be rebuilt as parametric **Loft** or **Revolve** features, slice the mesh across multiple Z planes to fit exact closed 2D sketch profiles (lines, circular arcs, full circles):

```ts
import { extractLoftSectionsFromMesh } from '@barocss/cad/mesh';

const extracted = extractLoftSectionsFromMesh(positions, indices, [10, 30, 50]);
for (const slice of extracted.slices) {
  console.log(`z=${slice.z}mm: ok=${slice.ok}, loops=${slice.loopCount}, lines=${slice.lineCount}, circles=${slice.circleCount}`);
}
```

### Verified 5-Scenario Reverse Engineering Suite (`runHybridReverseEngineeringSuite`)

The kernel ships with a built-in deterministic 5-scenario stress test verifying every stage end-to-end:

| Scenario | Input | Pipeline Result | Deviation | STEP AP214 |
| --- | --- | --- | --- | --- |
| `damaged-scan-block-repair-to-brep` | Broken box scan (missing top tri + inverted winding) | `holesFilled=1`, 6 analytic planes | `0.000 mm` | `6.8 KB` |
| `scanned-cylinder-analytic-recognition` | 188-tri cylindrical roller mesh | 2 half-cylinders + 2 planar end caps | `0.000 mm` | `8.7 KB` |
| `dense-sphere-decimate-to-analytic` | 1,472-tri UV sphere scan | QEM `1472 → 480` tris → 2 analytic hemispheres | `0.441 mm` | `9.8 KB` |
| `hybrid-scan-precision-bore-mount` | Broken scan block + Ø20mm precision bore cut | Exact analytic Boolean (`facetFallback=false`), 8 faces | `0.000 mm` | `11.4 KB` |
| `multi-slice-section-curve-fitting` | 188-tri cylinder sliced at `z = 10, 30, 50 mm` | `3/3` closed exact circle loops fitted | `0.000 mm` | Ready for loft |

---

## Combining Both Pipelines: Scan-to-WebGPU Inspection App

Combine `@barocss/cad/mesh` and `@barocss/gpu/api` to build a browser-native reverse-engineering inspection station with zero server backend:

```ts
import { reverseEngineerMeshToCad } from '@barocss/cad/mesh';
import { tessellateBrep } from '@barocss/cad/brep';
import { createViewer } from '@barocss/gpu/viewer';
import { createEngineeringStage } from '@barocss/gpu/api';

const re = reverseEngineerMeshToCad({ kind: 'obj', text: objText });
const mesh = tessellateBrep(re.brep, { segmentsPerQuarter: 16 });

const stage = createEngineeringStage({ lightingPreset: 'dark-showcase', view: 'iso' })
  .addPart('reconstructed_part', {
    positions: new Float32Array(mesh.positions),
    normals: new Float32Array(mesh.normals),
    indices: mesh.indices,
  }, { material: 'titanium-ti6al4v', showEdges: true })
  .setSectionPlane({ axis: 'y', offset: 0, capColor: '#38bdf8' });

const viewer = await createViewer(canvas, { grid: true });
stage.mount(viewer);
```

## Related Guides

- [`@barocss/gpu` Package Reference](/packages/gpu/)
- [Embedding & Self-Hosting](/guide/embedding)
- [Mesh Processing: Simplify, Repair & Offset](/how/mesh-processing)
- [Claude Code, Codex & Live MCP](/guide/claude-codex-mcp)
