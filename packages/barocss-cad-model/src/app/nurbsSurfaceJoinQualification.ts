/**
 * Studio Native NURBS Construction & Rectangular-Trim Sew Qualification (#838).
 *
 * Builds real trimmed rational NURBS quarter-cylinder housing solids sewn into strict closed
 * B-Rep solids (`kind: 'sew'`), qualifies native `brepSurfaceArea`, analytic volume, paired
 * opposite-sense coedges, and exposes non-mutating refusal probes for:
 * - missing face, 0.001 mm seam gap, triangular trim, and outside trim
 * - SURF-03/04/07 native NURBS construction & SURF-09 complete seam coverage / unit-normal G1 audit
 */
import {
  brepMassProperties,
  brepSurfaceArea,
  checkBrep,
  evaluateSurface,
  runNurbsConstructionAndJoinQualification,
  type NurbsSurfaceJoinQualificationReport,
} from '@barocss/cad';
import { emptyDoc, type StudioDoc } from '../doc/types';
import { surfacesSource } from '../engine/curveSource';
import { loadDirect } from '../engine/directModule';
import { partBreps } from '../engine/evaluate';
import { sewNode, sewSnapshot } from '../engine/sew';
import { canonicalOf } from '../util/revision';

export interface StudioSewHousingPreset {
  readonly preset: 'quarter-r5-h8' | 'quarter-r8-h12';
  readonly radiusMM: number;
  readonly heightMM: number;
  readonly toleranceMM: number;
}

export interface StudioNurbsSewReadout {
  readonly preset: StudioSewHousingPreset;
  readonly strictValid: boolean;
  readonly isClosedSolid: boolean;
  readonly faceCount: number;
  readonly pairedOppositeCoedges: boolean;
  readonly maxWallRadiusErrorMM: number;
  readonly measuredVolumeMM3: number;
  readonly expectedVolumeMM3: number;
  readonly measuredNativeAreaMM2: number;
  readonly expectedAreaMM2: number;
  readonly qualified: boolean;
  readonly kernelReport: NurbsSurfaceJoinQualificationReport;
}

export interface StudioNurbsSewRefusalAudit {
  readonly missingFaceRefused: boolean;
  readonly gap001Refused: boolean;
  readonly triangularTrimRefused: boolean;
  readonly outsideTrimRefused: boolean;
  readonly docPreserved: boolean;
  readonly summary: string;
}

type P3 = [number, number, number];

function buildUntrimmedQuarterHousingSourceDoc(radius: number, height: number): StudioDoc {
  const arc: [number, number][] = [
    [radius, 0],
    [radius, radius],
    [0, radius],
  ];
  const weights = [
    [1, 1],
    [Math.SQRT1_2, Math.SQRT1_2],
    [1, 1],
  ];
  const patch = (points: P3[][], rational = false) => ({
    points,
    degreeU: rational ? 2 : 1,
    degreeV: 1,
    knotsU: rational ? [0, 0, 0, 1, 1, 1] : [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    weights: rational ? weights : [[1, 1], [1, 1]],
  });
  // Support extends 0.5*height below z=0 and 0.5*height above z=height (total span = 2*height)
  // Rectangular inside trim [0.25, 0.75] extracts exact wall z in [0, height].
  const zLow = -0.5 * height;
  const zHigh = 1.5 * height;
  const wall = patch(arc.map(([x, y]): P3[] => [[x, y, zLow], [x, y, zHigh]]), true);
  const cap = (z: number) => patch(arc.map(([x, y]): P3[] => [[0, 0, z], [x, y, z]]), true);
  const radial = (x: number, y: number) =>
    patch([
      [[0, 0, 0], [0, 0, height]],
      [[x, y, 0], [x, y, height]],
    ]);
  const sources = {
    housing: surfacesSource('Quarter NURBS Housing', [
      wall,
      cap(0),
      cap(height),
      radial(radius, 0),
      radial(0, radius),
    ]),
  };
  const objects = ['Radius wall', 'Bottom cap', 'Top cap', 'X wall', 'Y wall'].map((name, i) => ({
    id: `face${i}`,
    name,
    source: 'housing',
    geometry: `s${i + 1}`,
    ...(i === 0
      ? {
          trims: [
            {
              keep: 'inside' as const,
              uv: [
                [1, 0.75],
                [1, 0.25],
                [0, 0.25],
                [0, 0.75],
              ] as [number, number][],
            },
          ],
        }
      : {}),
  }));
  return { ...emptyDoc(), direct: { sources, objects } };
}

/**
 * Builds a live 3D `StudioDoc` containing the sewn closed quarter-cylinder NURBS solid
 * (`kind: 'sew'`, trimmed from a 2H support down to exact H wall with native rational wall).
 * Purely synchronous so it can initialize Studio immediately before lazy direct tools load.
 */
export function buildNurbsSewDemoDoc(
  preset: 'quarter-r5-h8' | 'quarter-r8-h12' = 'quarter-r5-h8',
  toleranceMM = 0.00001,
): StudioDoc {
  const radius = preset === 'quarter-r8-h12' ? 8 : 5;
  const height = preset === 'quarter-r8-h12' ? 12 : 8;
  const arc: [number, number][] = [
    [radius, 0],
    [radius, radius],
    [0, radius],
  ];
  const rationalWeights = [
    [1, 1],
    [Math.SQRT1_2, Math.SQRT1_2],
    [1, 1],
  ];
  // Exact rectangular inside-trimmed rational wall (`v in [0.25, 0.75]` on 2H support -> z in [0, H])
  const trimmedWall = {
    degreeU: 2,
    degreeV: 1,
    knotsU: [0, 0, 0, 1, 1, 1],
    knotsV: [0.25, 0.25, 0.75, 0.75],
    controlPoints: arc.map(([x, y]): P3[] => [[x, y, 0], [x, y, height]]),
    weights: rationalWeights,
  };
  const cap = (z: number) => ({
    degreeU: 2,
    degreeV: 1,
    knotsU: [0, 0, 0, 1, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: arc.map(([x, y]): P3[] => [[0, 0, z], [x, y, z]]),
    weights: rationalWeights,
  });
  const radial = (x: number, y: number) => ({
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [[0, 0, 0], [0, 0, height]],
      [[x, y, 0], [x, y, height]],
    ] as P3[][],
    weights: [[1, 1], [1, 1]],
  });

  return {
    format: 'barocss-cad-model',
    schema: 3,
    nextId: 1,
    units: 'mm',
    parameters: {
      nurbsJoinDemo: 1,
      nurbsJoinPreset: preset === 'quarter-r8-h12' ? 1 : 0,
      nurbsJoinRadius: radius,
      nurbsJoinHeight: height,
      nurbsJoinTol: toleranceMM,
    },
    nodes: [
      {
        id: 'n0',
        kind: 'sew',
        names: ['Radius wall', 'Bottom cap', 'Top cap', 'X wall', 'Y wall'],
        surfaces: [trimmedWall, cap(0), cap(height), radial(radius, 0), radial(0, radius)],
        tolerance: toleranceMM,
      },
    ],
    outputs: { b0: { node: 0, side: 'solid' } },
  };
}

/** Reads the `#838` demo preset config from `doc.parameters`, or null if not enabled. */
export function readNurbsSewDemoPreset(doc: StudioDoc): StudioSewHousingPreset | null {
  if (doc.parameters.nurbsJoinDemo !== 1) return null;
  const preset = doc.parameters.nurbsJoinPreset === 1 ? 'quarter-r8-h12' : 'quarter-r5-h8';
  const radiusMM = doc.parameters.nurbsJoinRadius ?? (preset === 'quarter-r8-h12' ? 8 : 5);
  const heightMM = doc.parameters.nurbsJoinHeight ?? (preset === 'quarter-r8-h12' ? 12 : 8);
  const toleranceMM = doc.parameters.nurbsJoinTol ?? 0.00001;
  return { preset, radiusMM, heightMM, toleranceMM };
}

/**
 * Qualifies the active sewn NURBS solid using native B-Rep checks (`checkBrep({ strict: true })`,
 * `brepSurfaceArea`, `evaluateSurface` radius oracle, paired opposite-sense coedges) alongside
 * the full `#838` kernel SURF-03/04/07/09 qualification report.
 */
export function qualifyStudioNurbsSewDoc(doc: StudioDoc): StudioNurbsSewReadout | null {
  const preset = readNurbsSewDemoPreset(doc);
  if (!preset) return null;

  const kernelReport = runNurbsConstructionAndJoinQualification();
  const R = preset.radiusMM;
  const H = preset.heightMM;
  // Independent analytic oracles for a quarter cylinder of radius R and height H:
  // Volume = (1/4) * pi * R^2 * H
  // Area = 2*(R*H) [radial walls] + 2*((1/4)*pi*R^2) [caps] + (1/4)*(2*pi*R)*H [curved wall]
  //      = 2*R*H + 0.5*pi*R*(R + H)
  const expectedVolumeMM3 = 0.25 * Math.PI * R * R * H;
  const expectedAreaMM2 = 2 * R * H + 0.5 * Math.PI * R * (R + H);

  const brepEntries = partBreps(doc);
  const brep = brepEntries[0]?.brep;
  if (!brep) {
    return {
      preset,
      strictValid: false,
      isClosedSolid: false,
      faceCount: 0,
      pairedOppositeCoedges: false,
      maxWallRadiusErrorMM: Infinity,
      measuredVolumeMM3: 0,
      expectedVolumeMM3,
      measuredNativeAreaMM2: 0,
      expectedAreaMM2,
      qualified: false,
      kernelReport,
    };
  }

  const check = checkBrep(brep, { strict: true });
  const isClosedSolid = brep.bodies[0]?.kind === 'solid' && brep.shells[0]?.closed === true;
  let pairedOppositeCoedges = brep.edges.length > 0;
  for (const edge of brep.edges) {
    const uses = brep.coedges.filter(c => c.edge === edge.id);
    if (
      uses.length !== 2 ||
      uses[0].sense === uses[1].sense ||
      uses[0].loop === uses[1].loop ||
      uses[0].twin !== uses[1].id
    ) {
      pairedOppositeCoedges = false;
      break;
    }
  }

  // Independent radial deviation oracle on the native rational wall surface
  let maxWallRadiusErrorMM = 0;
  const wallFace = brep.faces[0];
  if (wallFace?.surface.kind === 'surface') {
    const surf = wallFace.surface;
    const v0 = surf.knotsV[surf.degreeV];
    const v1 = surf.knotsV[surf.knotsV.length - 1 - surf.degreeV];
    for (const v of [v0, 0.5 * (v0 + v1), v1]) {
      for (let i = 0; i <= 24; i++) {
        const [x, y] = evaluateSurface(surf, i / 24, v);
        const err = Math.abs(Math.hypot(x, y) - R);
        if (err > maxWallRadiusErrorMM) maxWallRadiusErrorMM = err;
      }
    }
  } else {
    maxWallRadiusErrorMM = Infinity;
  }

  const measuredNativeAreaMM2 = brepSurfaceArea(brep);
  const measuredVolumeMM3 = brepMassProperties(brep, 1).volume;

  const qualified =
    check.valid &&
    isClosedSolid &&
    brep.faces.length === 5 &&
    pairedOppositeCoedges &&
    maxWallRadiusErrorMM < 1e-7 &&
    Math.abs(measuredVolumeMM3 - expectedVolumeMM3) < 0.05 &&
    Math.abs(measuredNativeAreaMM2 - expectedAreaMM2) < 0.15 &&
    kernelReport.qualified;

  return {
    preset,
    strictValid: check.valid,
    isClosedSolid,
    faceCount: brep.faces.length,
    pairedOppositeCoedges,
    maxWallRadiusErrorMM,
    measuredVolumeMM3,
    expectedVolumeMM3,
    measuredNativeAreaMM2,
    expectedAreaMM2,
    qualified,
    kernelReport,
  };
}

/**
 * Runs all four `#838` Sew negative/refusal controls (missing face, 0.001 mm seam gap,
 * triangular trim, outside trim) via the real `sewSnapshot` trim path without mutating `activeDoc`.
 */
export async function runStudioNurbsSewRefusalAudit(activeDoc: StudioDoc): Promise<StudioNurbsSewRefusalAudit> {
  await loadDirect();
  const before = canonicalOf(activeDoc);
  const base = buildUntrimmedQuarterHousingSourceDoc(5, 8);
  const direct = base.direct!.objects.map(o => o.id);
  const snap = sewSnapshot({ doc: base, direct });

  const throwsOnSew = (surfaces: typeof snap.surfaces): boolean => {
    try {
      const testDoc: StudioDoc = {
        ...emptyDoc(),
        nodes: [{ ...sewNode({ ...snap, surfaces }, 0.00001), id: 'n0' }],
        outputs: { b0: { node: 0, side: 'solid' } },
      };
      const out = partBreps(testDoc);
      return out.length === 0;
    } catch {
      return true;
    }
  };

  // 1. Missing face (4 of 5 surfaces)
  const missingFaceRefused = throwsOnSew(snap.surfaces.slice(0, 4));

  // 2. 0.001 mm seam gap on trimmed wall
  const gapDoc = JSON.parse(JSON.stringify(base)) as StudioDoc;
  for (const p of gapDoc.direct!.objects[0].trims![0].uv) {
    if (p[1] === 0.75) p[1] -= 0.001 / 16;
  }
  const gapSnap = sewSnapshot({ doc: gapDoc, direct });
  const gap001Refused = throwsOnSew(gapSnap.surfaces);

  // 3. Triangular trim refusal
  const triDoc = JSON.parse(JSON.stringify(base)) as StudioDoc;
  triDoc.direct!.objects[0].trims![0].uv.pop();
  let triangularTrimRefused = false;
  try {
    sewSnapshot({ doc: triDoc, direct });
  } catch (err) {
    triangularTrimRefused = /single rectangular inside trims/i.test(String(err));
  }

  // 4. Outside trim refusal
  const outDoc = JSON.parse(JSON.stringify(base)) as StudioDoc;
  outDoc.direct!.objects[0].trims![0].keep = 'outside';
  let outsideTrimRefused = false;
  try {
    sewSnapshot({ doc: outDoc, direct });
  } catch (err) {
    outsideTrimRefused = /single rectangular inside trims/i.test(String(err));
  }

  const docPreserved = canonicalOf(activeDoc) === before;
  const passedCount = [missingFaceRefused, gap001Refused, triangularTrimRefused, outsideTrimRefused].filter(Boolean).length;

  return {
    missingFaceRefused,
    gap001Refused,
    triangularTrimRefused,
    outsideTrimRefused,
    docPreserved,
    summary: `Sew refusals ${passedCount}/4 PASS (missing, 0.001mm gap, triangle, outside) · Doc intact: ${docPreserved ? 'YES' : 'NO'}`,
  };
}
