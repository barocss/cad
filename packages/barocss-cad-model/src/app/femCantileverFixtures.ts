// FEM-00 Cantilever B-Rep Studio fixture & native-vs-FEA volumetric parity bridge.
// Keeps CAD B-Rep geometry authority separate from the finite-element solver while proving
// exact geometric volume parity (40,000 mm^3 = 4e-5 m^3) and visual-vs-quantitative separation.

import {
  FEM_CANTILEVER_BENCHMARK_SPEC,
  computeCantileverAnalyticSummary,
  runFemCantileverValidationSuite,
  solveCantileverFem,
  type FemCantileverElementFormulation,
  type FemCantileverSolveResult,
  type FemCantileverValidationReport,
  type FemGridKey,
} from '@barocss/cad-cae';
import { emptyDoc, type StudioDoc } from '../doc/types';
import { evaluateDoc } from '../engine/evaluate';

export type FemDisplayScaleMode = 'true-1x' | 'exaggerated-10x';

export interface FemCantileverStudioState {
  readonly hasCantileverBeam: boolean;
  readonly nativeBeamVolumeMM3: number;
  readonly expectedBeamVolumeMM3: number;
  readonly volumeParityRelError: number;
  readonly solidCount: number;
  readonly totalFaceCount: number;
  readonly displayScaleMode: FemDisplayScaleMode;
  readonly displayScaleLabel: string;
}

function buildBoxPartDoc(xMin: number, yMin: number, w: number, d: number, height: number): StudioDoc {
  return {
    format: 'barocss-cad-model',
    schema: 3,
    nextId: 2,
    units: 'mm',
    parameters: {},
    nodes: [
      {
        kind: 'sketch',
        id: 'n0',
        profile: 'rectangle',
        min: [xMin, yMin],
        max: [xMin + w, yMin + d],
        sideTags: { outer: ['e1', 'e2', 'e3', 'e4'] },
      },
      { kind: 'extrude', id: 'n1', sketch: 0, height },
    ],
    outputs: { b1: { node: 1, side: 'solid' } },
  };
}

function buildClampedRootBlockDoc(): StudioDoc {
  // 28 x 36 x 30 mm rigid clamp block with two through bolt bores
  return {
    format: 'barocss-cad-model',
    schema: 3,
    nextId: 4,
    units: 'mm',
    parameters: {},
    nodes: [
      {
        kind: 'sketch',
        id: 'n0',
        profile: 'rectangle',
        min: [0, 0],
        max: [28, 36],
        sideTags: { outer: ['e1', 'e2', 'e3', 'e4'] },
      },
      { kind: 'extrude', id: 'n1', sketch: 0, height: 30 },
      { kind: 'hole', id: 'n2', parent: { node: 1, side: 'solid' }, center: [14, 9], radius: 3, axis: 'z' },
      { kind: 'hole', id: 'n3', parent: { node: 2, side: 'solid' }, center: [14, 27], radius: 3, axis: 'z' },
    ],
    outputs: { b1: { node: 3, side: 'solid' } },
  };
}

/**
 * Builds a real native `@barocss/cad` B-Rep assembly for the FEM-00 educational cantilever:
 *  - `beam`: exact 200 x 20 x 10 mm solid (X in [0, 200], Y in [-10, 10], Z in [0, 10], volume = 40,000 mm^3)
 *  - `clamp`: solid fixed mounting block at X in [-28, 0] with 2 mounting bolt bores anchoring the clamped root
 *  - `load-tip`: end traction pad at X in [200, 204] indicating the distributed Fy = -0.001 N tip load
 *  - `deflected-envelope`: visual-only displacement envelope shifted by 1x (-1.59 mm) or 10x (-15.86 mm)
 */
export function buildFemCantileverStudioDoc(options?: {
  readonly displayScale?: FemDisplayScaleMode;
  readonly tipDisplacementMM?: number;
}): StudioDoc {
  const displayScale: FemDisplayScaleMode = options?.displayScale ?? 'true-1x';
  const tipMM = options?.tipDisplacementMM ?? -1.5858;
  const scaleFactor = displayScale === 'exaggerated-10x' ? 10 : 1;
  const visualTipOffsetZ = tipMM * scaleFactor;

  const lengthMM = FEM_CANTILEVER_BENCHMARK_SPEC.lengthM * 1000; // 200 mm
  const widthMM = FEM_CANTILEVER_BENCHMARK_SPEC.widthM * 1000; // 20 mm
  const thicknessMM = FEM_CANTILEVER_BENCHMARK_SPEC.thicknessM * 1000; // 10 mm

  const beamDoc = buildBoxPartDoc(0, -widthMM / 2, lengthMM, widthMM, thicknessMM);
  const clampDoc = buildClampedRootBlockDoc();
  const loadPadDoc = buildBoxPartDoc(0, -widthMM / 2, 4, widthMM, thicknessMM);
  const envelopeDoc = buildBoxPartDoc(0, -(widthMM + 4) / 2, 12, widthMM + 4, 2.5);

  const envelopeName =
    displayScale === 'exaggerated-10x'
      ? 'Visual Tip Envelope (10× Exaggerated — Display Only)'
      : 'Visual Tip Envelope (1× True Scale)';

  return {
    ...emptyDoc(),
    instances: [
      { id: 'fem_beam', name: 'Cantilever Beam (200×20×10 mm)', position: [0, 0, 0], rotation: [0, 0, 0], doc: beamDoc },
      { id: 'fem_clamp', name: 'Fixed Root Clamp', position: [-28, -18, -10], rotation: [0, 0, 0], doc: clampDoc },
      { id: 'fem_load_pad', name: 'Tip Load Pad (Fy = -0.001 N)', position: [lengthMM, 0, 0], rotation: [0, 0, 0], doc: loadPadDoc },
      {
        id: 'fem_tip_envelope',
        name: envelopeName,
        position: [lengthMM - 6, 0, visualTipOffsetZ],
        rotation: [0, 0, 0],
        doc: envelopeDoc,
      },
    ],
  };
}

export function inspectFemCantileverStudioDoc(doc: StudioDoc): FemCantileverStudioState {
  const analytic = computeCantileverAnalyticSummary();
  const expectedBeamVolumeMM3 = analytic.volumeM3 * 1e9; // 40,000 mm^3
  const beamInst = doc.instances?.find(inst => inst.id === 'fem_beam');
  const envelopeInst = doc.instances?.find(inst => inst.id === 'fem_tip_envelope');
  const displayScaleMode: FemDisplayScaleMode =
    envelopeInst?.name.includes('10×') ? 'exaggerated-10x' : 'true-1x';
  const displayScaleLabel =
    displayScaleMode === 'exaggerated-10x'
      ? '10× Visual Exaggeration (Display Only)'
      : '1× True Physical Scale';

  if (!beamInst) {
    return {
      hasCantileverBeam: false,
      nativeBeamVolumeMM3: 0,
      expectedBeamVolumeMM3,
      volumeParityRelError: 1,
      solidCount: doc.instances?.length ?? 0,
      totalFaceCount: 0,
      displayScaleMode,
      displayScaleLabel,
    };
  }

  const evalResult = evaluateDoc(beamInst.doc, 1, 8, false);
  const bodies = evalResult.ok ? evalResult.bodies : [];
  const nativeBeamVolumeMM3 = bodies.reduce((sum, b) => sum + (b.volume ?? 0), 0);
  const totalFaceCount = bodies.reduce((sum, b) => sum + (b.mesh?.faces?.length ?? 0), 0);
  const volumeParityRelError =
    expectedBeamVolumeMM3 > 0
      ? Math.abs(nativeBeamVolumeMM3 - expectedBeamVolumeMM3) / expectedBeamVolumeMM3
      : 1;

  return {
    hasCantileverBeam: true,
    nativeBeamVolumeMM3,
    expectedBeamVolumeMM3,
    volumeParityRelError,
    solidCount: doc.instances?.length ?? bodies.length,
    totalFaceCount,
    displayScaleMode,
    displayScaleLabel,
  };
}

export function solveFemCantileverProfile(
  formulation: FemCantileverElementFormulation,
  grid: FemGridKey,
): FemCantileverSolveResult {
  return solveCantileverFem(formulation, grid);
}

export function runFemCantileverQualification(): FemCantileverValidationReport {
  return runFemCantileverValidationSuite();
}
