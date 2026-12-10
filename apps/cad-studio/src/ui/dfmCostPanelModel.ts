import {
  brepMassProperties,
  brepSurfaceArea,
  tessellateBrep,
} from '@barocss/cad';
import {
  compareManufacturingProcesses,
  computeMultiProcessVolumeCurve,
  type DfmMaterialId,
  type ManufacturingProcessKind,
  type ProcessComparisonResult,
  type VolumePriceCurvePoint,
} from '@barocss/cad-cae/dfm';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { snapshotOf } from '@barocss/cad-model/engine';

export type DfmCostSourceId =
  | 'active-doc-solid'
  | 'cnc-bracket-preset'
  | 'enclosure-housing-preset'
  | 'sheet-chassis-preset';

export interface DfmCostPresetMeta {
  readonly id: DfmCostSourceId;
  readonly label: string;
  readonly bboxMM: readonly [number, number, number];
  readonly volumeMM3: number;
  readonly surfaceAreaMM2: number;
  readonly defaultMaterial: DfmMaterialId;
  readonly defaultQty: number;
}

export const DFM_COST_SOURCES: readonly DfmCostPresetMeta[] = [
  {
    id: 'active-doc-solid',
    label: 'Active Viewport Solid (Live B-Rep)',
    bboxMM: [64, 32, 8],
    volumeMM3: 16_000,
    surfaceAreaMM2: 5_600,
    defaultMaterial: 'aluminum-6061',
    defaultQty: 100,
  },
  {
    id: 'cnc-bracket-preset',
    label: 'Aerospace Mounting Bracket (80×50×24)',
    bboxMM: [80, 50, 24],
    volumeMM3: 32_500,
    surfaceAreaMM2: 14_200,
    defaultMaterial: 'aluminum-6061',
    defaultQty: 50,
  },
  {
    id: 'enclosure-housing-preset',
    label: 'Handheld Sensor Housing (95×60×22)',
    bboxMM: [95, 60, 22],
    volumeMM3: 24_800,
    surfaceAreaMM2: 22_600,
    defaultMaterial: 'abs',
    defaultQty: 500,
  },
  {
    id: 'sheet-chassis-preset',
    label: 'Sheet Control Panel (140×90×25)',
    bboxMM: [140, 90, 25],
    volumeMM3: 48_000,
    surfaceAreaMM2: 42_000,
    defaultMaterial: 'steel-1018',
    defaultQty: 250,
  },
];

export const DFM_MATERIAL_OPTIONS: readonly {
  readonly value: DfmMaterialId;
  readonly label: string;
}[] = [
  { value: 'aluminum-6061', label: 'Al 6061-T6' },
  { value: 'steel-1018', label: 'Mild Steel 1018' },
  { value: 'stainless-304', label: 'Stainless 304' },
  { value: 'titanium-ti6al4v', label: 'Ti-6Al-4V' },
  { value: 'abs', label: 'ABS Polymer' },
  { value: 'nylon-pa12', label: 'Nylon PA12' },
  { value: 'polycarbonate', label: 'Polycarbonate' },
];

export const PROCESS_SHORT_LABELS: Readonly<
  Record<ManufacturingProcessKind, string>
> = {
  'cnc-milling': 'CNC Mill',
  'sheet-metal': 'Sheet Metal',
  'injection-molding': 'Inj. Mold',
  'additive-fdm': 'FDM 3D',
  'additive-sla': 'SLA Resin',
  'additive-sls': 'SLS PA12',
  'additive-dmls': 'DMLS Metal',
};

export const PROCESS_STROKE_COLORS: Readonly<
  Record<ManufacturingProcessKind, string>
> = {
  'cnc-milling': '#3b82f6',
  'sheet-metal': '#38bdf8',
  'injection-molding': '#10b981',
  'additive-fdm': '#a855f7',
  'additive-sla': '#ec4899',
  'additive-sls': '#f59e0b',
  'additive-dmls': '#f97316',
};

const CURVE_QUANTITIES: readonly number[] = [1, 10, 50, 250, 1000, 5000, 10000];

const CURVE_PROCESS_DEFS: readonly {
  readonly process: ManufacturingProcessKind;
  readonly field: 'cncUnitUSD' | 'sheetMetalUnitUSD' | 'injectionUnitUSD' | 'additiveUnitUSD';
}[] = [
  { process: 'cnc-milling', field: 'cncUnitUSD' },
  { process: 'sheet-metal', field: 'sheetMetalUnitUSD' },
  { process: 'injection-molding', field: 'injectionUnitUSD' },
  { process: 'additive-sls', field: 'additiveUnitUSD' },
];

export interface DfmCostPanelInput {
  readonly sourceId: DfmCostSourceId;
  readonly material: DfmMaterialId;
  readonly quantity: number;
  readonly setupCount: number;
}

export const DFM_COST_DEFAULTS: DfmCostPanelInput = {
  sourceId: 'active-doc-solid',
  material: 'aluminum-6061',
  quantity: 100,
  setupCount: 2,
};

export interface DfmCostCurveSeries {
  readonly process: ManufacturingProcessKind;
  readonly label: string;
  readonly color: string;
  readonly unitCosts: readonly number[];
}

export interface DfmCostPanelResult {
  readonly valid: boolean;
  readonly error: string | null;
  readonly sourceLabel: string;
  readonly bboxMM: readonly [number, number, number];
  readonly volumeCM3: number;
  readonly comparison: ProcessComparisonResult | null;
  readonly curveQuantities: readonly number[];
  readonly curveSeries: readonly DfmCostCurveSeries[];
  readonly maxCurveUnitUSD: number;
}

function readActiveDocGeometry(doc: StudioDoc): {
  readonly bboxMM: readonly [number, number, number];
  readonly volumeMM3: number;
  readonly surfaceAreaMM2: number;
} | null {
  try {
    const snap = snapshotOf(doc);
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    let totalVol = 0;
    let totalArea = 0;
    let found = false;

    for (const out of Object.values(snap.outputs)) {
      if (!out.brep || out.brep.faces.length === 0) continue;
      found = true;
      totalVol += Math.abs(brepMassProperties(out.brep, 1).volume);
      totalArea += Math.abs(brepSurfaceArea(out.brep));
      const tess = tessellateBrep(out.brep, { segmentsPerQuarter: 6 });
      for (let i = 0; i < tess.positions.length; i += 3) {
        const x = tess.positions[i];
        const y = tess.positions[i + 1];
        const z = tess.positions[i + 2];
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
      }
    }
    if (!found || !Number.isFinite(minX) || totalVol <= 1) return null;
    return {
      bboxMM: [
        Math.max(2, maxX - minX),
        Math.max(2, maxY - minY),
        Math.max(1, maxZ - minZ),
      ],
      volumeMM3: totalVol,
      surfaceAreaMM2: Math.max(10, totalArea),
    };
  } catch {
    return null;
  }
}

export function getDfmCostSource(id: DfmCostSourceId): DfmCostPresetMeta {
  return DFM_COST_SOURCES.find((s) => s.id === id) ?? DFM_COST_SOURCES[0];
}

export function evaluateDfmCostPanel(
  doc: StudioDoc,
  input: DfmCostPanelInput,
): DfmCostPanelResult {
  const meta = getDfmCostSource(input.sourceId);
  const liveGeom =
    input.sourceId === 'active-doc-solid' ? readActiveDocGeometry(doc) : null;
  const bboxMM = liveGeom?.bboxMM ?? meta.bboxMM;
  const volumeMM3 = liveGeom?.volumeMM3 ?? meta.volumeMM3;
  const surfaceAreaMM2 = liveGeom?.surfaceAreaMM2 ?? meta.surfaceAreaMM2;
  const qty = Math.max(1, Math.min(100_000, Math.round(input.quantity)));

  try {
    const baseInput = {
      boundingBoxMM: bboxMM,
      partVolumeMM3: volumeMM3,
      surfaceAreaMM2,
      quantity: qty,
      material: input.material,
      cnc: { setupCount: Math.max(1, Math.min(6, Math.round(input.setupCount))) },
      sheetMetal: { sheetThicknessMM: Math.min(4, Math.max(0.8, Math.min(...bboxMM) * 0.25)) },
    };

    const comparison = compareManufacturingProcesses(baseInput);
    const curvePoints: readonly VolumePriceCurvePoint[] =
      computeMultiProcessVolumeCurve(baseInput, CURVE_QUANTITIES);

    let maxCurveUnitUSD = 1;
    const curveSeries: DfmCostCurveSeries[] = CURVE_PROCESS_DEFS.map(({ process: proc, field }) => {
      const unitCosts = curvePoints.map((pt) => {
        const val = pt[field];
        if (val > maxCurveUnitUSD) maxCurveUnitUSD = val;
        return val;
      });
      return {
        process: proc,
        label: PROCESS_SHORT_LABELS[proc] ?? proc,
        color: PROCESS_STROKE_COLORS[proc] ?? '#60a5fa',
        unitCosts,
      };
    });

    return {
      valid: true,
      error: null,
      sourceLabel: liveGeom ? 'Active Viewport Solid' : meta.label,
      bboxMM,
      volumeCM3: volumeMM3 / 1000,
      comparison,
      curveQuantities: CURVE_QUANTITIES,
      curveSeries,
      maxCurveUnitUSD,
    };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : String(err),
      sourceLabel: meta.label,
      bboxMM,
      volumeCM3: volumeMM3 / 1000,
      comparison: null,
      curveQuantities: CURVE_QUANTITIES,
      curveSeries: [],
      maxCurveUnitUSD: 1,
    };
  }
}
