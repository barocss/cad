import { checkBrep, evaluateCadPart, massPropertiesOf, outputOf } from '@barocss/cad';
import { dxfToSketchCurves, exportStep, parseDxf, type DxfSketchSegment } from '@barocss/cad/io';
import { projectFourViews, renderSvg } from '@barocss/cad-projection';
import type { Brep } from '@barocss/cad';

export type MaterialId = 'al6061' | 'steel304' | 'brass360';

export interface MaterialSpec {
  readonly id: MaterialId;
  readonly label: string;
  readonly densityGCm3: number;
  readonly rawCostUsdPerKg: number;
  readonly cuttingRateUsdPerMm: number;
  readonly setupFeeUsd: number;
}

export const MATERIALS: Readonly<Record<MaterialId, MaterialSpec>> = Object.freeze({
  al6061: Object.freeze({
    id: 'al6061',
    label: 'Aluminum 6061-T6',
    densityGCm3: 2.7,
    rawCostUsdPerKg: 9.5,
    cuttingRateUsdPerMm: 0.018,
    setupFeeUsd: 14.0,
  }),
  steel304: Object.freeze({
    id: 'steel304',
    label: 'Stainless Steel 304',
    densityGCm3: 8.0,
    rawCostUsdPerKg: 14.0,
    cuttingRateUsdPerMm: 0.032,
    setupFeeUsd: 18.0,
  }),
  brass360: Object.freeze({
    id: 'brass360',
    label: 'Free-Machining Brass C360',
    densityGCm3: 8.5,
    rawCostUsdPerKg: 18.5,
    cuttingRateUsdPerMm: 0.022,
    setupFeeUsd: 15.0,
  }),
});

export interface DxfQuoteOptions {
  readonly thicknessMm: number;
  readonly material?: MaterialId;
  readonly quantity?: number;
  readonly partName?: string;
}

export interface DxfDfmCheck {
  readonly code: string;
  readonly ok: boolean;
  readonly detail: string;
}

export interface DxfQuoteResult {
  readonly partName: string;
  readonly material: MaterialSpec;
  readonly thicknessMm: number;
  readonly quantity: number;
  readonly stockSizeMm: readonly [number, number, number];
  readonly holeCount: number;
  readonly cutPerimeterMm: number;
  readonly netAreaMm2: number;
  readonly volumeMm3: number;
  readonly massGrams: number;
  readonly stockRemovalRatio: number;
  readonly unitPriceUsd: number;
  readonly totalPriceUsd: number;
  readonly brepValid: boolean;
  readonly dfmChecks: readonly DxfDfmCheck[];
  readonly brep: Brep;
  readonly step: string;
  readonly svg: string;
  readonly elapsedMs: number;
}

function segmentLength(seg: DxfSketchSegment): number {
  if (seg.kind === 'line') {
    return Math.hypot(seg.end[0] - seg.start[0], seg.end[1] - seg.start[1]);
  }
  if (seg.kind === 'arc') {
    const r = Math.hypot(seg.start[0] - seg.center[0], seg.start[1] - seg.center[1]);
    const a0 = Math.atan2(seg.start[1] - seg.center[1], seg.start[0] - seg.center[0]);
    const a1 = Math.atan2(seg.end[1] - seg.center[1], seg.end[0] - seg.center[0]);
    let delta = seg.direction === 'ccw' ? a1 - a0 : a0 - a1;
    while (delta <= 1e-9) delta += Math.PI * 2;
    return r * delta;
  }
  let len = 0;
  for (let i = 1; i < seg.controlPoints.length; i += 1) {
    const p0 = seg.controlPoints[i - 1];
    const p1 = seg.controlPoints[i];
    len += Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
  }
  return len;
}

function loopLength(segments: readonly DxfSketchSegment[]): number {
  return segments.reduce((sum, seg) => sum + segmentLength(seg), 0);
}

/**
 * Parses an ASCII DXF R12/2000+ profile, extrudes a watertight B-Rep 3D solid, runs DFM & mass checks,
 * estimates CNC unit cost, and generates STEP AP242 + 4-view HLR SVG drawing.
 */
export function quoteDxfPart(dxfText: string, options: DxfQuoteOptions): DxfQuoteResult {
  const t0 = performance.now();
  const thicknessMm = options.thicknessMm;
  if (!Number.isFinite(thicknessMm) || thicknessMm <= 0) {
    throw new Error(`thicknessMm must be a positive finite number, got ${thicknessMm}`);
  }
  const material = MATERIALS[options.material ?? 'al6061'];
  const quantity = Math.max(1, Math.floor(options.quantity ?? 1));
  const partName = options.partName ?? 'DxfPlate';

  const parsed = parseDxf(dxfText);
  const sketch = dxfToSketchCurves(parsed.document);
  if (sketch.profiles.length === 0) {
    throw new Error('DXF contains no closed outer profile loop suitable for 3D extrusion.');
  }

  // Select the largest closed profile as the primary plate boundary.
  const profile = [...sketch.profiles].sort((a, b) => b.netArea - a.netArea)[0];
  const snapshot = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: { thickness: thicknessMm },
    features: [
      {
        id: 'sk',
        kind: 'sketch',
        profile: 'loop',
        segments: profile.outer,
        holes: profile.holes,
      },
      { id: 'plate', kind: 'extrude', sketch: 'sk', height: { parameter: 'thickness' } },
    ],
  });

  const solid = outputOf(snapshot, 'plate');
  const audit = checkBrep(solid.brep, { strict: true });
  const mass = massPropertiesOf(solid, material.densityGCm3);

  const stockW = profile.bounds.max[0] - profile.bounds.min[0];
  const stockH = profile.bounds.max[1] - profile.bounds.min[1];
  const stockVolumeMm3 = stockW * stockH * thicknessMm;
  const stockMassKg = (stockVolumeMm3 / 1000) * material.densityGCm3 / 1000;
  const stockRemovalRatio = Math.max(0, 1 - mass.volume / Math.max(stockVolumeMm3, 1e-6));

  const cutPerimeterMm =
    loopLength(profile.outer) + profile.holes.reduce((sum, hole) => sum + loopLength(hole), 0);

  // DFM checks for sheet/CNC plate fabrication.
  const dfmChecks: readonly DxfDfmCheck[] = [
    {
      code: 'BREP_WATERTIGHT',
      ok: audit.valid,
      detail: audit.valid ? 'Strict B-Rep topology & watertight check passed' : 'B-Rep check failed',
    },
    {
      code: 'THICKNESS_RANGE',
      ok: thicknessMm >= 1 && thicknessMm <= 50,
      detail: `Plate thickness ${thicknessMm.toFixed(1)} mm (standard CNC/laser range 1–50 mm)`,
    },
    {
      code: 'STOCK_ENVELOPE',
      ok: stockW <= 1200 && stockH <= 1200,
      detail: `Blank envelope ${stockW.toFixed(1)} × ${stockH.toFixed(1)} × ${thicknessMm.toFixed(1)} mm`,
    },
    {
      code: 'HOLE_FEATURE_COUNT',
      ok: true,
      detail: `${profile.holes.length} internal through-feature(s) detected from DXF`,
    },
  ];

  // Cost model: amortized setup + raw billet + linear profile cutting + per-hole pierce.
  const materialCost = stockMassKg * material.rawCostUsdPerKg * 1.35;
  const cuttingCost = cutPerimeterMm * material.cuttingRateUsdPerMm * (1 + thicknessMm / 16);
  const holeCost = profile.holes.length * 0.65;
  const amortizedSetup = material.setupFeeUsd / quantity;
  const unitPriceUsd = Number((amortizedSetup + materialCost + cuttingCost + holeCost).toFixed(2));
  const totalPriceUsd = Number((unitPriceUsd * quantity).toFixed(2));

  const step = exportStep(solid.brep, { name: partName, schema: 'AP242' });
  const drawing = projectFourViews([solid.brep], { hidden: true });
  const svg = renderSvg(drawing, { width: 720, height: 480, hidden: true });

  return {
    partName,
    material,
    thicknessMm,
    quantity,
    stockSizeMm: [Number(stockW.toFixed(2)), Number(stockH.toFixed(2)), thicknessMm],
    holeCount: profile.holes.length,
    cutPerimeterMm: Number(cutPerimeterMm.toFixed(2)),
    netAreaMm2: Number(profile.netArea.toFixed(2)),
    volumeMm3: Number(mass.volume.toFixed(2)),
    massGrams: Number(mass.mass.toFixed(2)),
    stockRemovalRatio: Number(stockRemovalRatio.toFixed(4)),
    unitPriceUsd,
    totalPriceUsd,
    brepValid: audit.valid,
    dfmChecks,
    brep: solid.brep,
    step,
    svg,
    elapsedMs: Number((performance.now() - t0).toFixed(2)),
  };
}
