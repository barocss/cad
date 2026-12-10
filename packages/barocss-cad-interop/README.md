# @barocss/cad-interop

> **3D Engine Adapters (Three.js, Babylon.js, Pixi3D), Binary GLB/Packet Transport, KiCad PCB Import, Point Clouds & STEP Healing for BaroCSS CAD**

`@barocss/cad-interop` bridges the pure `@barocss/cad` geometric kernel with real-time 3D rendering engines, binary serialization formats, ECAD PCB layouts, scanned point clouds, and associative engineering drawings—keeping engine-specific peer dependencies (`three`, `@babylonjs/core`, `pixi3d`) completely outside the core CAD kernel.

---

## Why a Separate Package?

`@barocss/cad` is zero-dependency pure TypeScript that runs identically in Node, browsers, Web Workers, and headless pipelines. Rendering adapters (Three.js, Babylon.js, Pixi3D), glTF/GLB binary transport codecs, KiCad S-expression PCB parsers, and reverse-engineering point-cloud/STEP-healing pipelines have heavy external ecosystem concerns. Isolating them in `@barocss/cad-interop` keeps `@barocss/cad` clean and lets each consumer import only the exact adapter or format subpath it needs.

---

## What This Package Does

| Subpath / Area | Capabilities | Key Modules |
| --- | --- | --- |
| **Root (`.`) & Native Transport** | Engine-agnostic geometry packets, qualified body boundary meshes, curve-picking metadata, binary GLB export for documents & Boolean extrusions, and lossless worker/network transport codecs | `native.ts`, `packet.ts`, `transport.ts`, `glb.ts`, `document-glb.ts`, `qualified-body.ts`, `curve-pick.ts` |
| **`./three`** (Three.js Adapter) | Converts `@barocss/cad` documents, assemblies, Boolean meshes, uniform curves, and qualified bodies into Three.js `BufferGeometry`, `Mesh`, `LineSegments`, and `Group` hierarchies with face/edge picking metadata | `three.ts`, `three-document.ts`, `three-assembly.ts`, `three-boolean-mesh.ts`, `three-uniform-curve.ts` |
| **`./babylon`** (Babylon.js Adapter) | Converts `@barocss/cad` documents, assemblies, Boolean meshes, and curves into Babylon.js `Mesh`, `VertexData`, and `TransformNode` trees | `babylon.ts`, `babylon-document.ts`, `babylon-assembly.ts`, `babylon-boolean-mesh.ts` |
| **`./pixi3d`** (Pixi3D Adapter) | Converts `@barocss/cad` documents, assemblies, and qualified boundary meshes into Pixi3D renderable meshes | `pixi3d.ts`, `pixi3d-document.ts`, `pixi3d-assembly.ts`, `pixi3d-boolean-mesh.ts` |
| **`./kicad-pcb`** (ECAD KiCad PCB Import) | Parses `.kicad_pcb` S-expressions, board outlines, drill holes, copper/silkscreen layers, stroke fonts, and VRML 3D component models into exact `@barocss/cad` assemblies for MCAD enclosure design | `kicad-pcb-entry.ts`, `kicad-pcb-parse.ts`, `kicad-pcb-import.ts`, `kicad-sexpr.ts`, `kicad-vrml.ts`, `kicad-font.ts` |
| **`./point-cloud`** (Scan & Point-Cloud I/O) | Parses and processes 3D scanned point clouds (`PLY`, `XYZ`, etc.), spatial subsampling, normal estimation, and hybrid scan-to-CAD reverse-engineering utilities | `point-cloud.ts`, `hybrid-reverse-engineering.ts` |
| **`./step-healing`** (STEP Healing & Diagnostics) | Audits and heals imported STEP assemblies—detecting open shells, sliver faces, tolerance gaps, and producing structured interchange quality reports | `step-healing.ts`, `interchange-report.ts` |
| **`./associative-drawing`** (Associative 2D Drawings) | Maintains bidirectional links between 3D `@barocss/cad` B-rep models and projected 2D technical drawing views, updating dimensions/annotations when model parameters change | `associative-drawing.ts` |

---

## Installation

```bash
pnpm add @barocss/cad @barocss/cad-interop
```

Install only the optional 3D engine peer dependency you use (none are required if you only use native packets, GLB, KiCad PCB, point clouds, or STEP healing):

```bash
# Example: Three.js consumer
pnpm add three
```

---

## Quick Start

### 1. Render a `@barocss/cad` Document in Three.js

```ts
import { evaluateCadPart } from '@barocss/cad';
import * as threeInterop from '@barocss/cad-interop/three';

// Convert evaluated CAD geometry or documents into Three.js meshes
// using the @barocss/cad-interop/three subpath (no Babylon/Pixi3D bundled).
```

### 2. Import a KiCad PCB Layout for Enclosure Design

```ts
import { parseKicadPcb, importKicadPcb } from '@barocss/cad-interop/kicad-pcb';

const parsed = parseKicadPcb(kicadPcbFileText);
const boardAssembly = importKicadPcb(parsed);
```

### 3. Heal Imported STEP Geometry or Read Point Clouds

```ts
import * as stepHealing from '@barocss/cad-interop/step-healing';
import * as pointCloud from '@barocss/cad-interop/point-cloud';
```

---

## Package Architecture

```
@barocss/cad               (Core B-rep / NURBS / STEP / Tessellation kernel)
   ▲
   │  depends on
   │
@barocss/cad-interop       (Three / Babylon / Pixi3D adapters, GLB, KiCad PCB, Point Clouds, STEP Healing)
   ▲
   │  optional peer deps: three | @babylonjs/core | pixi.js + pixi3d
```

- **Optional peer dependencies**: Installing `@barocss/cad-interop` never forces unused 3D engines into your application bundle.
- **Deterministic binary codecs**: Packet and world-point JSON/binary codecs include preflight and round-trip verification suites.

---

## Scripts

```bash
pnpm --filter @barocss/cad-interop test           # Build + run interop, point-cloud, IO & codec contract tests
pnpm --filter @barocss/cad-interop test:native    # Run native loader tests
pnpm --filter @barocss/cad-interop type-check     # TypeScript strict check
pnpm --filter @barocss/cad-interop lint           # ESLint on src/
pnpm --filter @barocss/cad-interop build:library  # Emit dist/ ESM + .d.ts declarations
```
