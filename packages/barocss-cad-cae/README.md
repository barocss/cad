# @barocss/cad-cae

Engineering CAE, multiphysics simulation, CAM toolpaths, DFM/cost estimation, mold design, tolerance stackup, robotics URDF/IK, and domain manufacturing analysis built cleanly on top of `@barocss/cad`.

## Modules

- **Structural & Multiphysics Simulation**: `structural-fea`, `fem-cantilever-validation`, `thermal-cfd`, `spectral-optics`, `fdtd-emi-antenna`, `nvh-modal-acoustics`, `multibody-dynamics`
- **CAM & Manufacturing**: `cam-toolpath` (2.5D/3-axis), `five-axis-cam`, `workholding-fixture`, `cmm-dmis-fai`, `composite-ply-draping`, `dfm-cost-estimator`, `mold-design`, `tolerance-stackup`
- **Robotics, Systems & Digital Twin**: `robotics-urdf-ik`, `ergonomics-manikin`, `ecad-mcad-harness`, `piping-hvac-routing`, `bim-ifc43`, `reverse-engineering`, `digital-twin-iot`, `webxr-spatial-review`

## Usage

```ts
import { FEA_MATERIALS, solveStructuralFea3D } from '@barocss/cad-cae';
import { generateProfileToolpath2D, emitGCode } from '@barocss/cad-cae/cam';
```

## Architecture Boundary

`@barocss/cad-cae` depends strictly one-way on `@barocss/cad`. The core B-Rep/NURBS kernel (`@barocss/cad`) does not import `@barocss/cad-cae`.
