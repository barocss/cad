# @barocss/cad-cae

> **Engineering Simulation (CAE), Multiphysics Analysis, CAM Toolpaths, DFM/Cost & Manufacturing Suite for BaroCSS CAD**

`@barocss/cad-cae` provides the complete downstream engineering analysis, multiphysics simulation, CNC/5-axis CAM toolpath generation, injection-mold tooling, DFM/cost estimation, tolerance stackup, and robotics kinematics suite built directly on top of `@barocss/cad`.

---

## Why a Separate Package?

`@barocss/cad` is focused on deterministic B-rep / NURBS geometry authoring. Engineering analysis solvers (FEM/FEA, thermal-CFD, NVH acoustics, spectral optics, FDTD EMI, multibody dynamics), CAM toolpath planners, mold-design automation, and manufacturing cost/inspection workflows have distinct computational models and larger code footprints. Separating them into `@barocss/cad-cae` keeps the core CAD kernel small and fast for pure modeling apps while offering tree-shakeable entrypoints for simulation and manufacturing apps.

---

## What This Package Does

### Subpath Entrypoints & Analysis Modules

| Subpath | Module | Capabilities |
| --- | --- | --- |
| **`./fea`** | `analysis/structural-fea.ts` | Linear static structural FEA on tetrahedral/surface meshes: stiffness matrix assembly, boundary conditions, Von Mises stress, nodal displacement, and safety-factor fields |
| **`./thermal`** | `analysis/thermal-cfd.ts` | Steady-state / transient heat conduction, convective boundary transfer, and simplified thermal-CFD temperature/flux field evaluation |
| **`./cam`** | `cam/cam-toolpath.ts` | 2.5D / 3-axis CNC machining toolpath planning (facing, pocketing, contouring, drilling), stepover/stepdown calculation, and G-code emission |
| **`./five-axis-cam`** | `analysis/five-axis-cam.ts` | Multi-axis / 5-axis simultaneous tool-axis orientation planning, collision-aware tilt vectors, and rotary-table kinematics |
| **`./dfm`** | `analysis/dfm-cost-estimator.ts` | Design-for-Manufacturing checks (thin walls, deep pockets, sharp internal corners, draft angles) and process-aware unit/batch manufacturing cost estimation |
| **`./mold`** | `analysis/mold-design.ts` | Injection-mold parting-line detection, undercut classification, core/cavity split synthesis, runner/gate layout, and cooling-channel checks |
| **`./tolerance`** | `analysis/tolerance-stackup.ts` | 1D/3D worst-case, RSS, and Monte Carlo tolerance stackup analysis with Cp/Cpk yield prediction |
| **`./robotics`** | `analysis/robotics-urdf-ik.ts` | Kinematic chain extraction, URDF robot description export, forward/inverse kinematics (IK), and workspace reachability checks |
| **`./geometry-cam`** | `geometry-cam/*` (26 modules) | Class-A surfacing, Gordon blend & biarc fairing, assembly clearance, wall-thickness field, mold tooling, CNC machinability, S-curve motion planning, 2D sheet nesting, tube/wire-harness routing, conformal unwrap, geodesics, SDF, ICP, and OBB/Delaunay/medial-axis geometry |
| **`./mechanical`** | `mechanical/*` (33 modules) | Mechanical Design Accelerator: bolted/flange/adhesive/key-spline joints, ball-screws, cycloidal/harmonic/planetary/worm ratings, bearings (journal, hydrostatic, tapered, active magnetic), brakes/clutches, face seals, press-fit vessels, flywheels, linkages, snap-fits, and GD&T |
| **`./structural`** | `structural/*` (20 modules) | Column buckling, CLT composites, COPV filament winding, sandwich panels, crane girders, fracture/fatigue, curved beams/plates, random vibration (Miles), shock response spectrum, 3D space-frame DSM, AISC/AISI/AA structural steel & aluminum checks, thin-walled torsion, rotor balancing, and VIV |
| **`./manufacturing`** | `manufacturing/*` (15 modules) | LPBF metal additive DfAM, casting solidification, wire/sinker EDM, machining physics, turning economics, sheet-metal forming, polymer extrusion/WLF viscoelasticity, induction heating, laser-cutting optics, wire drawing, hardenability, ultrasonic horn/NDT, and sustainability LCA |
| **`./multiphysics`** | `multiphysics/*` (30 modules) | Thermal/fluid/ECAD/EM/optics multiphysics: heat exchangers, heat pipes, heatsinks, Peltier TEC, battery-pack cooling, HVAC/psychrometrics, pumps/orifice/relief valves, actuators/accumulators, airfoils/supersonic shocks, acoustics, EMI shielding, PCB ampacity, RF microstrip, induction motors, MOSFET losses, piezos, vacuum conductance, and paraxial/thin-film optics |

### Additional Multiphysics & Digital-Thread Modules (Root Entrypoint `@barocss/cad-cae`)

| Domain | Module | Capabilities |
| --- | --- | --- |
| **Multibody Dynamics (MBD)** | `analysis/multibody-dynamics.ts` | Rigid-body joint constraint solving, motion trajectories, and dynamic reaction loads |
| **NVH Modal & Acoustics** | `analysis/nvh-modal-acoustics.ts` | Natural frequency modal analysis, harmonic frequency response, and acoustic radiation metrics |
| **Spectral Optics** | `analysis/spectral-optics.ts` | Wavelength-dependent ray tracing, Snell refraction/reflection, and optical focal/aberration diagnostics |
| **FDTD EMI / Antenna** | `analysis/fdtd-emi-antenna.ts` | Electromagnetic wave propagation, shielding effectiveness, and antenna field diagnostics |
| **Composite Ply Draping** | `analysis/composite-ply-draping.ts` | Fiber-angle draping simulation over doubly curved B-rep surfaces and shear-angle wrinkling checks |
| **Workholding & Fixtures** | `analysis/workholding-fixture.ts` | 3-2-1 datum locating, clamping force equilibrium, and machining fixture collision checks |
| **CMM / DMIS / FAI** | `analysis/cmm-dmis-fai.ts` | Coordinate-measuring-machine probe path generation, DMIS inspection programs, and First Article Inspection (AS9102) reports |
| **ECAD / MCAD Harness** | `analysis/ecad-mcad-harness.ts` | 3D wire-harness routing, minimum bend-radius verification, and connector pinout mapping |
| **Piping & HVAC Routing** | `analysis/piping-hvac-routing.ts` | Obstacle-aware 3D pipe/duct routing, fitting insertion, and pressure-drop estimation |
| **BIM / IFC 4.3** | `analysis/bim-ifc43.ts` | Architectural/structural BIM semantic tagging and IFC 4.3 export structures |
| **Ergonomics Manikin** | `analysis/ergonomics-manikin.ts` | Anthropometric reach envelopes, sightlines, and posture comfort checks |
| **Reverse Engineering** | `analysis/reverse-engineering.ts` | Point-cloud / scan-mesh primitive fitting and deviation heatmaps against nominal B-rep |
| **Digital Twin & IoT** | `analysis/digital-twin-iot.ts` | Live telemetry binding from physical sensors onto CAD assemblies, threshold alerts, and state synchronization |
| **WebXR Spatial Review** | `analysis/webxr-spatial-review.ts` | Spatial annotation anchors, scale-1:1 review viewpoints, and immersive design-review packets |
| **FEM Validation** | `analysis/fem-cantilever-validation.ts` | Closed-form Euler–Bernoulli cantilever benchmark verification for FEA solver accuracy |

---

## Installation

```bash
pnpm add @barocss/cad @barocss/cad-cae
```

---

## Quick Start

```ts
// Import only the specific solver subpath you need for minimal bundle size
import * as fea from '@barocss/cad-cae/fea';
import * as dfm from '@barocss/cad-cae/dfm';
import * as cam from '@barocss/cad-cae/cam';
import * as tolerance from '@barocss/cad-cae/tolerance';

// Or import across multiphysics & digital-thread modules from the package root
import * as cae from '@barocss/cad-cae';
```

---

## Package Architecture

```
@barocss/cad        (Core B-rep / NURBS / Mesh / Mass-Properties kernel)
   ▲
   │  depends on
   │
@barocss/cad-cae    (FEA, Thermal/CFD, CAM, DFM, Mold, Tolerance, Robotics, Multiphysics)
```

- **Zero cross-domain coupling**: `@barocss/cad-cae` depends solely on `@barocss/cad` (no dependency on UI, viewer, frames, sheet, or parts packages).
- **Subpath-isolated**: Consumer bundles using `@barocss/cad-cae/fea` or `@barocss/cad-cae/dfm` avoid pulling unrelated physics or CAM solvers.

---

## Scripts

```bash
pnpm --filter @barocss/cad-cae test           # Run CAE & physics solver test suite
pnpm --filter @barocss/cad-cae type-check     # TypeScript strict check
pnpm --filter @barocss/cad-cae lint           # ESLint on src/ and test/
pnpm --filter @barocss/cad-cae build:library  # Emit dist/ ESM + .d.ts declarations
```
