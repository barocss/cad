import type { StudioDoc } from '@barocss/cad-model/doc';
import { snapshotOf } from '@barocss/cad-model/engine';
import type { ManufacturingProcessKind } from '@barocss/cad-cae';
import {
  analyzeBrepSustainabilityLca,
  compareEcoDesignAlternatives,
  type BrepSustainabilityLcaResult,
  type EcoDesignAlternative,
  type EcoDesignComparisonReport,
  type LcaManufacturingRegion,
  type LcaMaterialId,
} from '@barocss/cad-cae/manufacturing';

export interface LcaSelectOption<T extends string> {
  readonly value: T;
  readonly label: string;
}

export interface LcaPhaseBarItem {
  readonly id: 'material' | 'manufacturing' | 'transportation' | 'endOfLife';
  readonly label: string;
  readonly kgCo2e: number;
  readonly sharePct: number;
}

export interface StudioSustainabilityReport {
  readonly lca: BrepSustainabilityLcaResult;
  readonly phases: readonly LcaPhaseBarItem[];
  readonly ecoComparison: EcoDesignComparisonReport;
}

export const LCA_MATERIAL_OPTIONS: readonly LcaSelectOption<LcaMaterialId>[] = [
  { value: 'aluminum-6061', label: 'Aluminum 6061-T6 (Primary)' },
  { value: 'aluminum-6061-recycled', label: 'Aluminum 6061-T6 (Recycled)' },
  { value: 'steel-1018', label: 'Mild Steel 1018' },
  { value: 'stainless-304', label: 'Stainless Steel 304' },
  { value: 'titanium-ti6al4v', label: 'Titanium Ti-6Al-4V' },
  { value: 'abs', label: 'ABS Thermoplastic' },
  { value: 'nylon-pa12', label: 'Nylon PA12' },
  { value: 'bio-pa11', label: 'Bio-Polyamide PA11 (Castor)' },
] as const;

export const LCA_REGION_OPTIONS: readonly LcaSelectOption<LcaManufacturingRegion>[] = [
  { value: 'global-avg', label: 'Global Grid Average' },
  { value: 'north-america', label: 'North America Grid' },
  { value: 'europe', label: 'Europe Grid' },
  { value: 'nordic-hydro', label: 'Nordic Hydro (Low-Carbon)' },
  { value: 'asia', label: 'Asia Grid' },
] as const;

export const LCA_PROCESS_OPTIONS: readonly LcaSelectOption<ManufacturingProcessKind>[] = [
  { value: 'cnc-milling', label: 'CNC Milling' },
  { value: 'sheet-metal', label: 'Sheet Metal' },
  { value: 'injection-molding', label: 'Injection Molding' },
  { value: 'additive-fdm', label: '3D Print FDM' },
  { value: 'additive-sls', label: '3D Print SLS' },
  { value: 'additive-dmls', label: 'Metal DMLS' },
] as const;

const ECO_ALTERNATIVE_CANDIDATES: readonly {
  readonly id: string;
  readonly label: string;
  readonly material: LcaMaterialId;
  readonly process: ManufacturingProcessKind;
  readonly region: LcaManufacturingRegion;
}[] = [
  {
    id: 'recycled-al-nordic',
    label: 'Recycled Al 6061 · Nordic Hydro',
    material: 'aluminum-6061-recycled',
    process: 'cnc-milling',
    region: 'nordic-hydro',
  },
  {
    id: 'bio-pa11-sls',
    label: 'Bio-PA11 · SLS Additive',
    material: 'bio-pa11',
    process: 'additive-sls',
    region: 'europe',
  },
  {
    id: 'steel-1018-cnc',
    label: 'Mild Steel 1018 · CNC',
    material: 'steel-1018',
    process: 'cnc-milling',
    region: 'global-avg',
  },
] as const;

/** Evaluate live ISO 14040 Sustainability LCA & Eco-Design Pareto comparison on the active StudioDoc solid. */
export function evaluateStudioSustainabilityLca(
  doc: StudioDoc,
  input: {
    readonly material: LcaMaterialId;
    readonly process: ManufacturingProcessKind;
    readonly region: LcaManufacturingRegion;
    readonly quantity: number;
  },
): StudioSustainabilityReport | null {
  try {
    const snap = snapshotOf(doc);
    const brep = snap.outputs.find((o) => o.brep)?.brep;
    if (!brep) return null;

    const quantity = Math.max(1, Math.round(input.quantity));
    const baseOpts = {
      material: input.material,
      process: input.process,
      region: input.region,
      quantity,
    };
    const lca = analyzeBrepSustainabilityLca(brep, baseOpts);

    const rawPhases: readonly {
      readonly id: LcaPhaseBarItem['id'];
      readonly label: string;
      readonly kgCo2e: number;
    }[] = [
      { id: 'material', label: 'Material', kgCo2e: lca.phases.material.carbonFootprintKgCO2e },
      { id: 'manufacturing', label: 'Manufacturing', kgCo2e: lca.phases.manufacturing.carbonFootprintKgCO2e },
      { id: 'transportation', label: 'Transport', kgCo2e: lca.phases.transportation.carbonFootprintKgCO2e },
      { id: 'endOfLife', label: 'End-of-Life', kgCo2e: lca.phases.endOfLife.carbonFootprintKgCO2e },
    ];
    const absSum = Math.max(1e-9, rawPhases.reduce((acc, p) => acc + Math.abs(p.kgCo2e), 0));
    const phases: LcaPhaseBarItem[] = rawPhases.map((p) => ({
      ...p,
      sharePct: (Math.abs(p.kgCo2e) / absSum) * 100,
    }));

    const baselineAlt: EcoDesignAlternative = {
      id: 'baseline',
      label: 'Current Selection',
      options: baseOpts,
    };
    const alternatives: EcoDesignAlternative[] = ECO_ALTERNATIVE_CANDIDATES.filter(
      (c) => !(c.material === input.material && c.process === input.process && c.region === input.region),
    ).map((c) => ({
      id: c.id,
      label: c.label,
      options: {
        material: c.material,
        process: c.process,
        region: c.region,
        quantity,
      },
    }));

    const ecoComparison = compareEcoDesignAlternatives(brep, baselineAlt, alternatives);
    return { lca, phases, ecoComparison };
  } catch {
    return null;
  }
}

/** Format signed percentage delta like `-48.2%` or `+12.0%`. */
export function formatLcaPctDelta(pct: number): string {
  const sign = pct > 0 ? '+' : '';
  return `${sign}${pct.toFixed(1)}%`;
}
