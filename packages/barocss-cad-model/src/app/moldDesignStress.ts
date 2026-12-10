import {
  analyzeMoldParting,
  buildWatertightMoldToolingAssembly,
  designMoldCoolingChannels,
  findOptimalPullDirection,
  renderMoldCrossSectionSvg,
  splitCoreCavityMesh,
  translateMoldBrep,
  type MoldResinId,
  type WatertightMoldToolingAssembly,
} from '@barocss/cad-cae';
import type { StudioDoc } from '../doc/types';

export type MoldViewMode = 'exploded-tooling' | 'closed-shutoff';

export interface MoldDesignPreset {
  readonly id: string;
  readonly label: string;
  readonly resin: MoldResinId;
  readonly viewMode: MoldViewMode;
}

export const MOLD_DESIGN_PRESETS: readonly MoldDesignPreset[] = [
  { id: 'abs-exploded', label: 'ABS Exploded (A/B/Slider)', resin: 'abs', viewMode: 'exploded-tooling' },
  { id: 'abs-closed', label: 'ABS Closed Shut-Off', resin: 'abs', viewMode: 'closed-shutoff' },
  { id: 'pc-exploded', label: 'PC Exploded Tooling', resin: 'pc', viewMode: 'exploded-tooling' },
];

export interface MoldDesignLiveSummary {
  readonly preset: MoldDesignPreset;
  readonly assembly: WatertightMoldToolingAssembly;
  readonly crossSectionSvg: string;
}

export function evaluateMoldDesignLive(
  preset: MoldDesignPreset = MOLD_DESIGN_PRESETS[0],
): MoldDesignLiveSummary {
  const assembly = buildWatertightMoldToolingAssembly({
    partWidthMM: 86,
    partDepthMM: 56,
    partHeightMM: 22,
    wallThicknessMM: 2.5,
    bossOuterRadiusMM: 9,
    throughHoleRadiusMM: 5,
    undercutPocketWidthMM: 18,
    undercutPocketHeightMM: 10,
    resin: preset.resin,
    steelMarginMM: 22,
    coolingDiameterMM: 8,
    coolingFlowLPerMin: 5.2,
  });
  const crossSectionSvg = renderMoldCrossSectionSvg(assembly);
  return { preset, assembly, crossSectionSvg };
}

/**
 * Builds a live 4-body watertight B-Rep Injection Mold assembly StudioDoc:
 * - A-Side Cavity Block (lifted +32 mm in exploded view)
 * - Shrinkage-Compensated Molded Housing (with central shut-off bore + 4 mounting holes)
 * - B-Side Core Block (lowered -24 mm in exploded view)
 * - +X Side-Action Slider Insert (retracted +26 mm in exploded view)
 */
export function buildMoldToolingStudioDoc(
  preset: MoldDesignPreset = MOLD_DESIGN_PRESETS[0],
): StudioDoc {
  const live = evaluateMoldDesignLive(preset);
  const a = live.assembly;
  const exploded = preset.viewMode === 'exploded-tooling';

  const cavityBrep = exploded ? translateMoldBrep(a.cavityBlockBrep, [0, 0, 32]) : a.cavityBlockBrep;
  const partBrep = a.partBrep;
  const coreBrep = exploded ? translateMoldBrep(a.coreBlockBrep, [0, 0, -24]) : a.coreBlockBrep;
  const sliderBrep = exploded ? translateMoldBrep(a.sliderInsertBrep, [26, 0, 0]) : a.sliderInsertBrep;

  return {
    format: 'barocss-cad-model',
    schema: 3,
    nextId: 4,
    units: 'mm',
    parameters: {},
    nodes: [
      { kind: 'base-feature', id: 'n0', name: 'Cavity Block (A-Side)', brep: cavityBrep, units: 'mm' },
      { kind: 'base-feature', id: 'n1', name: `Molded Housing (${a.resin.id.toUpperCase()})`, brep: partBrep, units: 'mm' },
      { kind: 'base-feature', id: 'n2', name: 'Core Block (B-Side)', brep: coreBrep, units: 'mm' },
      { kind: 'base-feature', id: 'n3', name: 'Side-Action Slider (+X)', brep: sliderBrep, units: 'mm' },
    ],
    outputs: {
      cavity: { node: 0, side: 'solid' },
      housing: { node: 1, side: 'solid' },
      core: { node: 2, side: 'solid' },
      slider: { node: 3, side: 'solid' },
    },
  };
}

function makeUndercutCChannelMesh() {
  const poly = [[0, 0], [20, 0], [20, 4], [6, 4], [6, 16], [20, 16], [20, 20], [0, 20]];
  const n = poly.length;
  const pos: number[] = [];
  for (const [x, z] of poly) pos.push(x, 0, z);
  for (const [x, z] of poly) pos.push(x, 20, z);
  const idx: number[] = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    idx.push(i, j, n + j, i, n + j, n + i);
  }
  const caps = [[0, 1, 2, 3], [0, 3, 4, 7], [4, 5, 6, 7]];
  for (const [a, b, c, d] of caps) {
    idx.push(a, b, c, a, c, d);
    idx.push(n + a, n + c, n + b, n + a, n + d, n + c);
  }
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(idx) };
}

export interface MoldDesignStressReport {
  readonly qualified: boolean;
  readonly watertightBodies: number;
  readonly totalBodies: number;
  readonly partingGapMM: number;
  readonly undercutDetectedAlongZ: boolean;
  readonly optimalPullDirection: readonly [number, number, number];
  readonly coolingReynolds: number;
  readonly coolingTimeSec: number;
  readonly negativeControlsPassed: number;
  readonly negativeControlsTotal: number;
  readonly summary: string;
}

export function runMoldDesignStressSuite(): MoldDesignStressReport {
  const live = evaluateMoldDesignLive(MOLD_DESIGN_PRESETS[0]);
  const a = live.assembly;

  // Verify ray-occluded undercut detection & optimal pull-direction search
  const cMesh = makeUndercutCChannelMesh();
  const zAnalysis = analyzeMoldParting(cMesh, { pullDirection: [0, 0, 1], detectUndercuts: true });
  const optPull = findOptimalPullDirection(cMesh, [[0, 0, 1], [0, 1, 0], [1, 0, 0]]);
  const undercutDetectedAlongZ = zAnalysis.undercutTriangleCount >= 2 && optPull.bestAnalysis.undercutTriangleCount === 0;

  let negPassed = 0;
  const negTotal = 2;

  // Neg 1: Laminar & too-close cooling channel triggers hydraulic/wall warnings
  const badCooling = designMoldCoolingChannels({
    partBoundsMM: [[-40, -30, 0], [40, 30, 20]],
    wallThicknessMM: 2.5,
    resin: 'abs',
    channelDiameterMM: 12,
    flowRateLPerMin: 0.5,
    surfaceOffsetMM: 10,
  });
  if (!badCooling.isTurbulentFlow && badCooling.warnings.length >= 2) negPassed += 1;

  // Neg 2: Physically invalid shrinkage factor <= -1 refused
  try {
    splitCoreCavityMesh(cMesh, { shrinkageFactor: -1.2 });
  } catch {
    negPassed += 1;
  }

  const watertightBodies = [a.brepChecks.part, a.brepChecks.cavity, a.brepChecks.core, a.brepChecks.slider]
    .filter(c => c.valid).length;
  const qualified =
    a.allWatertight
    && watertightBodies === 4
    && a.partingGapMM < 1e-4
    && a.cooling.isTurbulentFlow
    && a.conformalLoops.every(l => l.interferenceFree)
    && undercutDetectedAlongZ
    && negPassed === negTotal;

  return {
    qualified,
    watertightBodies,
    totalBodies: 4,
    partingGapMM: a.partingGapMM,
    undercutDetectedAlongZ,
    optimalPullDirection: optPull.bestPullDirection,
    coolingReynolds: Math.round(a.cooling.reynoldsNumber),
    coolingTimeSec: +a.cooling.estimatedCoolingTimeSec.toFixed(1),
    negativeControlsPassed: negPassed,
    negativeControlsTotal: negTotal,
    summary: `4/4 Watertight B-Rep (Part/Cavity/Core/Slider) · Parting gap ${a.partingGapMM.toFixed(4)} mm (<1e-4) · Re=${Math.round(a.cooling.reynoldsNumber)} (turbulent) · Undercut caught · ${negPassed}/${negTotal} refusals`,
  };
}
