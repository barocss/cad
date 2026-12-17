// Connects declared KiCad PCB component thermal dissipation specs (`KicadPcbComponentState.thermal`)
// to enclosure thermal heat sources and per-component junction temperature margin reporting (#4479).
import { analyzePcbThermalPath } from '@barocss/cad-cae';
import type {
  KicadPcbComponentState,
  KicadPcbComponentThermalSpec,
  KicadPcbDocState,
  KicadPcbThermalProvenance,
} from '../doc/kicadPcbTypes';

const VALID_PROVENANCE = new Set<KicadPcbThermalProvenance>(['manual', 'datasheet', 'estimated']);
const DEFAULT_MAX_JUNCTION_TEMP_C = 105;
const DEFAULT_AMBIENT_TEMP_C = 25;
const DEFAULT_FOOTPRINT_SIZE_MM: readonly [number, number] = [6, 6];
const DEFAULT_CASE_TO_AMBIENT_SPREAD_C_PER_W = 1.5;

const round = (value: number, digits = 3): number => {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
};

export interface PcbThermalHeatSource {
  readonly id: string;
  readonly refdes: string;
  readonly side: KicadPcbComponentState['side'];
  readonly minMM: readonly [number, number, number];
  readonly maxMM: readonly [number, number, number];
  readonly centerMM: readonly [number, number, number];
  readonly powerW: number;
  readonly volumetricHeatWPerM3: number;
  readonly source: KicadPcbThermalProvenance;
  readonly sourceNote?: string;
}

export interface PcbUninspectedComponent {
  readonly id: string;
  readonly refdes: string;
  readonly value: string;
  readonly footprint: string;
  readonly status: 'uninspected';
  readonly reason: 'no_thermal_declaration';
}

export type PcbThermalModelKind = 'declared-theta-ja' | 'declared-theta-jc' | 'via-path';

export interface PcbComponentThermalResult {
  readonly id: string;
  readonly refdes: string;
  readonly powerW: number;
  readonly rThermalCPerW: number;
  readonly thermalModel: PcbThermalModelKind;
  readonly estimatedJunctionTempC: number;
  readonly maxJunctionTempC: number;
  readonly marginC: number;
  readonly pass: boolean;
  readonly source: KicadPcbThermalProvenance;
  readonly sourceNote?: string;
  readonly heatSource?: PcbThermalHeatSource;
}

export interface PcbThermalAnalysisOptions {
  readonly ambientTempC?: number;
  readonly viaCount?: number;
  readonly pcbThicknessMM?: number;
  readonly timThicknessMM?: number;
  readonly timConductivityWPerMK?: number;
  /** Optional per-refdes footprint XY dimensions in mm for heat-source box placement. */
  readonly footprintSizesMM?: Readonly<Record<string, readonly [number, number]>>;
  /** Optional default footprint XY dimensions in mm (default: [6, 6]). */
  readonly defaultFootprintSizeMM?: readonly [number, number];
  /** Optional case-to-ambient spreading resistance when only thetaJcCPerW is declared (default: 1.5 C/W). */
  readonly caseToAmbientSpreadCPerW?: number;
}

export interface PcbThermalReport {
  readonly schema: 'barocss-pcb-thermal';
  readonly version: 1;
  readonly ambientTempC: number;
  readonly totalPowerW: number;
  readonly heatSources: readonly PcbThermalHeatSource[];
  readonly results: readonly PcbComponentThermalResult[];
  readonly uninspected: readonly PcbUninspectedComponent[];
  readonly summary: {
    readonly totalComponents: number;
    readonly declaredCount: number;
    readonly heatSourceCount: number;
    readonly zeroPowerCount: number;
    readonly uninspectedCount: number;
    readonly failingCount: number;
    readonly minMarginC: number | null;
    readonly ok: boolean;
    readonly complete: boolean;
  };
}

/** Validates a component thermal declaration before persisting it on a PCB component. */
export function validatePcbComponentThermalSpec(
  spec: KicadPcbComponentThermalSpec,
): { readonly ok: true; readonly spec: KicadPcbComponentThermalSpec } | { readonly ok: false; readonly error: string } {
  if (!spec || typeof spec !== 'object') {
    return { ok: false, error: 'Thermal specification must be an object.' };
  }
  if (typeof spec.powerW !== 'number' || !Number.isFinite(spec.powerW) || spec.powerW < 0) {
    return { ok: false, error: `Invalid powerW "${String(spec.powerW)}". Expected a finite number >= 0.` };
  }
  if (spec.thetaJaCPerW !== undefined) {
    if (typeof spec.thetaJaCPerW !== 'number' || !Number.isFinite(spec.thetaJaCPerW) || !(spec.thetaJaCPerW > 0)) {
      return { ok: false, error: `Invalid thetaJaCPerW "${String(spec.thetaJaCPerW)}". Expected a finite number > 0.` };
    }
  }
  if (spec.thetaJcCPerW !== undefined) {
    if (typeof spec.thetaJcCPerW !== 'number' || !Number.isFinite(spec.thetaJcCPerW) || !(spec.thetaJcCPerW > 0)) {
      return { ok: false, error: `Invalid thetaJcCPerW "${String(spec.thetaJcCPerW)}". Expected a finite number > 0.` };
    }
  }
  if (spec.maxJunctionTempC !== undefined) {
    if (typeof spec.maxJunctionTempC !== 'number' || !Number.isFinite(spec.maxJunctionTempC)) {
      return { ok: false, error: `Invalid maxJunctionTempC "${String(spec.maxJunctionTempC)}". Expected a finite number.` };
    }
  }
  if (!VALID_PROVENANCE.has(spec.source)) {
    return { ok: false, error: `Invalid thermal provenance "${String(spec.source)}". Expected manual, datasheet, or estimated.` };
  }
  return {
    ok: true,
    spec: {
      powerW: spec.powerW,
      ...(spec.thetaJaCPerW !== undefined ? { thetaJaCPerW: spec.thetaJaCPerW } : {}),
      ...(spec.thetaJcCPerW !== undefined ? { thetaJcCPerW: spec.thetaJcCPerW } : {}),
      ...(spec.maxJunctionTempC !== undefined ? { maxJunctionTempC: spec.maxJunctionTempC } : {}),
      source: spec.source,
      ...(spec.sourceNote !== undefined ? { sourceNote: spec.sourceNote } : {}),
      ...(spec.declaredAt !== undefined ? { declaredAt: spec.declaredAt } : {}),
    },
  };
}

/** Immutably records or updates a thermal declaration on a PCB component by `refdes` or `id`. */
export function setPcbComponentThermal(
  pcb: KicadPcbDocState,
  refdesOrId: string,
  spec: KicadPcbComponentThermalSpec,
): { readonly ok: true; readonly pcb: KicadPcbDocState; readonly component: KicadPcbComponentState } | { readonly ok: false; readonly error: string } {
  const validated = validatePcbComponentThermalSpec(spec);
  if (!validated.ok) return validated;
  const idx = pcb.components.findIndex(c => c.refdes === refdesOrId || c.id === refdesOrId);
  if (idx < 0) {
    return { ok: false, error: `PCB component "${refdesOrId}" not found.` };
  }
  const updated: KicadPcbComponentState = {
    ...pcb.components[idx],
    thermal: validated.spec,
  };
  const components = pcb.components.slice();
  components[idx] = updated;
  return {
    ok: true,
    pcb: { ...pcb, components },
    component: updated,
  };
}

function buildHeatSourceBox(
  comp: KicadPcbComponentState,
  thermal: KicadPcbComponentThermalSpec,
  options: PcbThermalAnalysisOptions,
): PcbThermalHeatSource {
  const sizeXY = options.footprintSizesMM?.[comp.refdes] ?? options.defaultFootprintSizeMM ?? DEFAULT_FOOTPRINT_SIZE_MM;
  const halfX = Math.max(0.5, sizeXY[0]) * 0.5;
  const halfY = Math.max(0.5, sizeXY[1]) * 0.5;
  const heightMM = Math.max(0.2, comp.heightMM);
  const [px, py, pz] = comp.positionMM;
  const zMin = comp.side === 'B.Cu' ? pz - heightMM : pz;
  const zMax = comp.side === 'B.Cu' ? pz : pz + heightMM;

  const minMM: readonly [number, number, number] = [round(px - halfX, 4), round(py - halfY, 4), round(zMin, 4)];
  const maxMM: readonly [number, number, number] = [round(px + halfX, 4), round(py + halfY, 4), round(zMax, 4)];
  const centerMM: readonly [number, number, number] = [round(px, 4), round(py, 4), round(0.5 * (zMin + zMax), 4)];

  const volumeM3 = Math.max(1e-12, (maxMM[0] - minMM[0]) * (maxMM[1] - minMM[1]) * (maxMM[2] - minMM[2]) * 1e-9);
  const volumetricHeatWPerM3 = round(thermal.powerW / volumeM3, 2);

  return {
    id: comp.id,
    refdes: comp.refdes,
    side: comp.side,
    minMM,
    maxMM,
    centerMM,
    powerW: thermal.powerW,
    volumetricHeatWPerM3,
    source: thermal.source,
    ...(thermal.sourceNote !== undefined ? { sourceNote: thermal.sourceNote } : {}),
  };
}

/** Extracts placed 3D enclosure heat sources from declared PCB components, separating undeclared parts. */
export function buildPcbThermalHeatSources(
  pcb: KicadPcbDocState,
  options: PcbThermalAnalysisOptions = {},
): {
  readonly heatSources: readonly PcbThermalHeatSource[];
  readonly zeroPower: readonly KicadPcbComponentState[];
  readonly uninspected: readonly PcbUninspectedComponent[];
} {
  const heatSources: PcbThermalHeatSource[] = [];
  const zeroPower: KicadPcbComponentState[] = [];
  const uninspected: PcbUninspectedComponent[] = [];

  for (const comp of pcb.components) {
    if (!comp.thermal) {
      uninspected.push({
        id: comp.id,
        refdes: comp.refdes,
        value: comp.value,
        footprint: comp.footprint,
        status: 'uninspected',
        reason: 'no_thermal_declaration',
      });
      continue;
    }
    if (comp.thermal.powerW <= 0) {
      zeroPower.push(comp);
      continue;
    }
    heatSources.push(buildHeatSourceBox(comp, comp.thermal, options));
  }

  return { heatSources, zeroPower, uninspected };
}

/**
 * Evaluates junction temperature and thermal margin for every declared dissipating PCB component,
 * auto-placing 3D enclosure heat sources and separating undeclared components as `uninspected`.
 */
export function analyzePcbComponentsThermal(
  pcb: KicadPcbDocState,
  options: PcbThermalAnalysisOptions = {},
): PcbThermalReport {
  const ambientTempC = options.ambientTempC ?? DEFAULT_AMBIENT_TEMP_C;
  const spreadR = options.caseToAmbientSpreadCPerW ?? DEFAULT_CASE_TO_AMBIENT_SPREAD_C_PER_W;
  const { heatSources, zeroPower, uninspected } = buildPcbThermalHeatSources(pcb, options);
  const heatSourceById = new Map(heatSources.map(hs => [hs.id, hs]));

  const results: PcbComponentThermalResult[] = [];
  let totalPowerW = 0;
  let declaredCount = 0;

  for (const comp of pcb.components) {
    const thermal = comp.thermal;
    if (!thermal) continue;
    declaredCount += 1;
    totalPowerW += thermal.powerW;
    if (thermal.powerW <= 0) continue;

    const heatSource = heatSourceById.get(comp.id)!;
    const maxJunctionTempC = thermal.maxJunctionTempC ?? DEFAULT_MAX_JUNCTION_TEMP_C;

    let rThermalCPerW: number;
    let estimatedJunctionTempC: number;
    let thermalModel: PcbThermalModelKind;

    if (thermal.thetaJaCPerW !== undefined) {
      thermalModel = 'declared-theta-ja';
      rThermalCPerW = round(thermal.thetaJaCPerW, 3);
      estimatedJunctionTempC = round(ambientTempC + thermal.powerW * thermal.thetaJaCPerW, 2);
    } else if (thermal.thetaJcCPerW !== undefined) {
      thermalModel = 'declared-theta-jc';
      rThermalCPerW = round(thermal.thetaJcCPerW + spreadR, 3);
      estimatedJunctionTempC = round(ambientTempC + thermal.powerW * (thermal.thetaJcCPerW + spreadR), 2);
    } else {
      thermalModel = 'via-path';
      const via = analyzePcbThermalPath(
        {
          refDes: comp.refdes,
          minMM: heatSource.minMM,
          maxMM: heatSource.maxMM,
          powerW: thermal.powerW,
          maxJunctionTempC,
        },
        {
          ambientTempC,
          viaCount: options.viaCount,
          pcbThicknessMM: options.pcbThicknessMM ?? pcb.thicknessMM,
          timThicknessMM: options.timThicknessMM,
          timConductivityWPerMK: options.timConductivityWPerMK,
        },
      );
      rThermalCPerW = via.rThermalCPerW;
      estimatedJunctionTempC = via.estimatedTempC;
    }

    const marginC = round(maxJunctionTempC - estimatedJunctionTempC, 2);
    results.push({
      id: comp.id,
      refdes: comp.refdes,
      powerW: thermal.powerW,
      rThermalCPerW,
      thermalModel,
      estimatedJunctionTempC,
      maxJunctionTempC,
      marginC,
      pass: marginC >= 0,
      source: thermal.source,
      ...(thermal.sourceNote !== undefined ? { sourceNote: thermal.sourceNote } : {}),
      heatSource,
    });
  }

  const failingCount = results.filter(r => !r.pass).length;
  const minMarginC = results.length > 0 ? Math.min(...results.map(r => r.marginC)) : null;

  return {
    schema: 'barocss-pcb-thermal',
    version: 1,
    ambientTempC,
    totalPowerW: round(totalPowerW, 4),
    heatSources,
    results,
    uninspected,
    summary: {
      totalComponents: pcb.components.length,
      declaredCount,
      heatSourceCount: heatSources.length,
      zeroPowerCount: zeroPower.length,
      uninspectedCount: uninspected.length,
      failingCount,
      minMarginC,
      ok: failingCount === 0,
      complete: uninspected.length === 0,
    },
  };
}
