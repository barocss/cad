/**
 * Studio Exact Thicken & Public `offsetSurface` Qualification Fixtures (#11).
 *
 * Interactive 3D `StudioDoc` scenes:
 * - `cylinder-r20-inward`: Exact 6-face quarter-cylinder sector (R=20, 90°, H=30, t=2 inward -> 570π = 1790.7078 mm³, area 2030.09 mm²)
 * - `cylinder-box-boolean`: Downstream exact Boolean (`difference`) cutting a box notch out of the exact 6-face thickened cylinder sector
 * - `planar-trapezoid`: Exact 6-face tilted non-affine planar trapezoid (t=4 symmetric -> 4200.00 mm³)
 * Plus live `offsetSurface` analytic (`plane`, `cylinder`, `sphere`, `torus`) & NURBS curvature-fold verification.
 */
import {
  brepMassProperties,
  brepSurfaceArea,
  buildInterpolatingSurface,
  checkBrep,
  isOffsetSurfaceError,
  makeExactSphereCapSurface,
  makeExactTorusPatchSurface,
  offsetSurface,
  type Point,
  type Surface,
} from '@barocss/cad';
import type { BodyRef, StudioDoc } from '../doc/types';
import { partBreps } from '../engine/evaluate';
import { canonicalOf } from '../util/revision';

export type ExactThickenSceneKind = 'cylinder-r20-inward' | 'cylinder-box-boolean' | 'planar-trapezoid';

export interface StudioExactThickenConfig {
  readonly scene: ExactThickenSceneKind;
  readonly thicknessMM: number;
}

export interface StudioExactThickenReadout {
  readonly config: StudioExactThickenConfig;
  readonly label: string;
  readonly strictValid: boolean;
  readonly faceCount: number;
  readonly measuredVolumeMM3: number;
  readonly expectedVolumeMM3: number | null;
  readonly volumeRelError: number | null;
  readonly measuredNativeAreaMM2: number;
  readonly expectedAreaMM2: number | null;
  readonly offsetSurfaceSummary: {
    readonly planeExact: boolean;
    readonly cylinderExact: boolean;
    readonly sphereExact: boolean;
    readonly torusExact: boolean;
    readonly nurbsDeviationMM: number;
    readonly nurbsLabeledExact: boolean;
  };
  readonly qualified: boolean;
}

export interface StudioExactThickenRefusalAudit {
  readonly cylinderFoldRefused: boolean;
  readonly nurbsFoldRefused: boolean;
  readonly docPreserved: boolean;
  readonly summary: string;
}

const ref = (node: number): BodyRef => ({ node, side: 'solid' });
const W = Math.SQRT1_2;

function quarterCylinderR20H30Surface(): {
  degreeU: number;
  degreeV: number;
  knotsU: number[];
  knotsV: number[];
  controlPoints: [number, number, number][][];
  weights: number[][];
} {
  return {
    degreeU: 2,
    degreeV: 1,
    knotsU: [0, 0, 0, 1, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [[20, 0, 0], [20, 0, 30]],
      [[20, 20, 0], [20, 20, 30]],
      [[0, 20, 0], [0, 20, 30]],
    ],
    weights: [[1, 1], [W, W], [1, 1]],
  };
}

function tiltedTrapezoidSurface(): {
  degreeU: number;
  degreeV: number;
  knotsU: number[];
  knotsV: number[];
  controlPoints: [number, number, number][][];
  weights: number[][];
} {
  return {
    degreeU: 1,
    degreeV: 1,
    knotsU: [-2, -2, 6, 6],
    knotsV: [1, 1, 7, 7],
    controlPoints: [
      [[10, -6, 3], [16, 24, 11]],
      [[34, -6, 35], [34, 24, 35]],
    ],
    weights: [[2, 2], [2, 2]],
  };
}

/** Builds an interactive `#11` Exact Thicken 3D `StudioDoc`. */
export function buildExactThickenDemoDoc(
  config: StudioExactThickenConfig = { scene: 'cylinder-r20-inward', thicknessMM: 2 },
): StudioDoc {
  const sceneIdx =
    config.scene === 'cylinder-box-boolean' ? 1 : config.scene === 'planar-trapezoid' ? 2 : 0;
  const params: Record<string, number> = {
    exactThickenDemo: 1,
    exactThickenScene: sceneIdx,
    exactThickenT: config.thicknessMM,
  };

  if (config.scene === 'planar-trapezoid') {
    return {
      format: 'barocss-cad-model',
      schema: 3,
      nextId: 1,
      units: 'mm',
      parameters: params,
      nodes: [
        {
          id: 'n0',
          kind: 'thicken',
          name: 'Tilted Trapezoid Exact Planar',
          surface: tiltedTrapezoidSurface(),
          thickness: config.thicknessMM,
          side: 'both',
          mode: 'exact-planar',
        },
      ],
      outputs: { b0: ref(0) },
    };
  }

  if (config.scene === 'cylinder-box-boolean') {
    return {
      format: 'barocss-cad-model',
      schema: 3,
      nextId: 4,
      units: 'mm',
      parameters: params,
      nodes: [
        {
          id: 'n0',
          kind: 'thicken',
          name: 'Cylinder Sector R20×H30',
          surface: quarterCylinderR20H30Surface(),
          thickness: config.thicknessMM,
          side: 'reverse',
          mode: 'exact-cylinder',
        },
        { id: 'n1', kind: 'sketch', profile: 'rectangle', min: [10, -2], max: [25, 10] },
        { id: 'n2', kind: 'extrude', sketch: 1, from: 10, height: 10 },
        { id: 'n3', kind: 'difference', parent: ref(0), tool: ref(2) },
      ],
      outputs: { b3: ref(3) },
    };
  }

  return {
    format: 'barocss-cad-model',
    schema: 3,
    nextId: 1,
    units: 'mm',
    parameters: params,
    nodes: [
      {
        id: 'n0',
        kind: 'thicken',
        name: 'Cylinder Sector R20×H30',
        surface: quarterCylinderR20H30Surface(),
        thickness: config.thicknessMM,
        side: 'reverse',
        mode: 'exact-cylinder',
      },
    ],
    outputs: { b0: ref(0) },
  };
}

/** Reads the `#11` demo config from `doc.parameters`, or null if not enabled. */
export function readExactThickenDemoConfig(doc: StudioDoc): StudioExactThickenConfig | null {
  if (doc.parameters.exactThickenDemo !== 1) return null;
  const idx = doc.parameters.exactThickenScene ?? 0;
  const scene: ExactThickenSceneKind =
    idx === 1 ? 'cylinder-box-boolean' : idx === 2 ? 'planar-trapezoid' : 'cylinder-r20-inward';
  return { scene, thicknessMM: doc.parameters.exactThickenT ?? 2 };
}

function makeNurbsDomeSurface(): Surface {
  const uVals = [0, 3, 7, 10];
  const vVals = [0, 3, 7, 10];
  const grid: Point[][] = uVals.map(x => vVals.map(y => [x, y, -0.02 * ((x - 5) ** 2 + (y - 5) ** 2) + 4]));
  return buildInterpolatingSurface(uVals, vVals, grid, {
    surfaceId: 'studio_nurbs_dome',
    degreeU: 3,
    degreeV: 3,
    maximumBasisEvaluations: 4096,
    maximumEliminationSteps: 2048,
    maximumSurfaceEvaluations: 128,
  }).surface;
}

/** Evaluates the active `#11` exact-thicken solid and public `offsetSurface` analytic/NURBS checks. */
export function qualifyStudioExactThickenDoc(doc: StudioDoc): StudioExactThickenReadout | null {
  const config = readExactThickenDemoConfig(doc);
  if (!config) return null;

  const t = config.thicknessMM;
  const label =
    config.scene === 'cylinder-box-boolean'
      ? `Cylinder R20×90°×H30 (t=${t}) − Box Notch`
      : config.scene === 'planar-trapezoid'
        ? `Tilted Trapezoid Exact Planar (t=${t})`
        : `Cylinder R20×90°×H30 Exact 6-Face (t=${t} Inward)`;

  // Run public offsetSurface verification across plane, cylinder, sphere, torus, and freeform NURBS
  const flatSurf: Surface = {
    kind: 'surface',
    id: 'flat',
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [[[0, 0, 0], [0, 10, 0]], [[20, 0, 0], [20, 10, 0]]],
    weights: [[1, 1], [1, 1]],
  };
  const cylSurf: Surface = { kind: 'surface', id: 'cyl', ...quarterCylinderR20H30Surface() };
  const sphSurf = makeExactSphereCapSurface('sph', 20, 20, 70, 90);
  const torSurf = makeExactTorusPatchSurface('tor', 30, 10, 90, -45, 45);
  const nurbsDome = makeNurbsDomeSurface();

  const offFlat = offsetSurface(flatSurf, 2);
  const offCyl = offsetSurface(cylSurf, -2);
  const offSph = offsetSurface(sphSurf, 2);
  const offTor = offsetSurface(torSurf, 2);
  const offNurbs = offsetSurface(nurbsDome, -1.5, { poleCount: 12 });

  const offsetSurfaceSummary = {
    planeExact: offFlat.exact && offFlat.deviationMM === 0,
    cylinderExact: offCyl.exact && offCyl.deviationMM === 0,
    sphereExact: offSph.exact && offSph.deviationMM === 0,
    torusExact: offTor.exact && offTor.deviationMM === 0,
    nurbsDeviationMM: offNurbs.deviationMM,
    nurbsLabeledExact: offNurbs.exact,
  };

  const brepEntries = partBreps(doc);
  const brep = brepEntries[0]?.brep;
  if (!brep) {
    return {
      config,
      label,
      strictValid: false,
      faceCount: 0,
      measuredVolumeMM3: 0,
      expectedVolumeMM3: null,
      volumeRelError: null,
      measuredNativeAreaMM2: 0,
      expectedAreaMM2: null,
      offsetSurfaceSummary,
      qualified: false,
    };
  }

  const chk = checkBrep(brep, { strict: true });
  const measuredVolumeMM3 = brepMassProperties(brep, 1).volume;
  const measuredNativeAreaMM2 = brepSurfaceArea(brep);

  let expectedVolumeMM3: number | null = null;
  let expectedAreaMM2: number | null = null;
  if (config.scene === 'cylinder-r20-inward') {
    const rIn = 20 - t;
    expectedVolumeMM3 = (Math.PI / 4) * (400 - rIn * rIn) * 30;
    expectedAreaMM2 = 2 * ((Math.PI / 4) * (400 - rIn * rIn)) + (Math.PI / 2) * (20 + rIn) * 30 + 2 * (t * 30);
  } else if (config.scene === 'planar-trapezoid') {
    expectedVolumeMM3 = 1050 * t;
  }

  const volumeRelError =
    expectedVolumeMM3 !== null ? Math.abs(measuredVolumeMM3 - expectedVolumeMM3) / expectedVolumeMM3 : null;
  const volOk = volumeRelError === null ? measuredVolumeMM3 > 100 : volumeRelError < 1e-7;
  const areaOk =
    expectedAreaMM2 === null ? true : Math.abs(measuredNativeAreaMM2 - expectedAreaMM2) / expectedAreaMM2 < 1e-4;
  const facesOk = config.scene === 'cylinder-box-boolean' ? brep.faces.length > 6 : brep.faces.length === 6;

  return {
    config,
    label,
    strictValid: chk.valid,
    faceCount: brep.faces.length,
    measuredVolumeMM3,
    expectedVolumeMM3,
    volumeRelError,
    measuredNativeAreaMM2,
    expectedAreaMM2,
    offsetSurfaceSummary,
    qualified:
      chk.valid &&
      volOk &&
      areaOk &&
      facesOk &&
      offsetSurfaceSummary.planeExact &&
      offsetSurfaceSummary.cylinderExact &&
      offsetSurfaceSummary.sphereExact &&
      offsetSurfaceSummary.torusExact &&
      !offsetSurfaceSummary.nurbsLabeledExact,
  };
}

/** Runs non-mutating `OFFSET_FOLDS` curvature refusal probes on cylinder and freeform NURBS surfaces. */
export function runStudioOffsetFoldAudit(activeDoc: StudioDoc): StudioExactThickenRefusalAudit {
  const before = canonicalOf(activeDoc);
  const cylSurf: Surface = { kind: 'surface', id: 'cyl', ...quarterCylinderR20H30Surface() };
  let cylinderFoldRefused = false;
  try {
    offsetSurface(cylSurf, -20.0001);
  } catch (err) {
    cylinderFoldRefused = isOffsetSurfaceError(err) && err.code === 'OFFSET_FOLDS';
  }

  const dome = makeNurbsDomeSurface();
  const rMin = offsetSurface(dome, -1.0, { poleCount: 10 }).minCurvatureRadiusMM;
  let nurbsFoldRefused = false;
  try {
    offsetSurface(dome, -(rMin + 1e-6));
  } catch (err) {
    nurbsFoldRefused = isOffsetSurfaceError(err) && err.code === 'OFFSET_FOLDS';
  }

  const docPreserved = canonicalOf(activeDoc) === before;
  return {
    cylinderFoldRefused,
    nurbsFoldRefused,
    docPreserved,
    summary: `OFFSET_FOLDS refused (cyl: ${cylinderFoldRefused ? 'YES' : 'NO'}, NURBS 1/κ+1e-6: ${nurbsFoldRefused ? 'YES' : 'NO'}) · Doc intact: ${docPreserved ? 'YES' : 'NO'}`,
  };
}
