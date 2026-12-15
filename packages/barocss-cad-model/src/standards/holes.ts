// Standard Hole Preset Catalog (#3858): Clearance (Close/Normal/Loose), Counterbore, Countersink & Tapped holes.
// Layer 2 (standards/): pure SSOT lookup tables backed by ISO 273 / ISO 4762 / ISO 10642 / ASME B18.2.8 & THREAD_CATALOG.
import {
  THREAD_CATALOG,
  formatThreadCallout,
  lookupThreadCatalog,
  parseThreadDesignation,
  type ThreadCalloutStandard,
  type ThreadStandardSeries,
} from './threads';
import type { StdSource } from './provenance';

export type HolePresetKind = 'clearance' | 'counterbore' | 'countersink' | 'tapped';
export type HoleClearanceFit = 'close' | 'normal' | 'loose';
export type HolePresetSystem = 'iso' | 'ansi';

export interface ClearanceHolePreset {
  readonly id: string;
  readonly kind: 'clearance';
  readonly system: HolePresetSystem;
  readonly size: string;
  readonly standardRef: string;
  readonly nominalDiameterMM: number;
  readonly closeDiameterMM: number;
  readonly normalDiameterMM: number;
  readonly looseDiameterMM: number;
}

export interface CounterboreHolePreset {
  readonly id: string;
  readonly kind: 'counterbore';
  readonly system: HolePresetSystem;
  readonly size: string;
  readonly standardRef: string;
  readonly nominalDiameterMM: number;
  readonly throughDiameterMM: number;
  readonly counterboreDiameterMM: number;
  readonly counterboreDepthMM: number;
}

export interface CountersinkHolePreset {
  readonly id: string;
  readonly kind: 'countersink';
  readonly system: HolePresetSystem;
  readonly size: string;
  readonly standardRef: string;
  readonly nominalDiameterMM: number;
  readonly throughDiameterMM: number;
  readonly countersinkDiameterMM: number;
  readonly countersinkAngleDeg: number;
}

export interface TappedHolePreset {
  readonly id: string;
  readonly kind: 'tapped';
  readonly system: HolePresetSystem;
  readonly series: ThreadStandardSeries;
  readonly size: string;
  readonly designation: string;
  readonly standardRef: string;
  readonly majorDiameterMM: number;
  readonly pitchMM: number;
  readonly tapDrillMM: number;
  readonly minorDiameterMM: number;
  readonly recommendedThreadDepthMM: number;
  readonly recommendedDrillDepthMM: number;
}

export type HolePresetEntry =
  | ClearanceHolePreset
  | CounterboreHolePreset
  | CountersinkHolePreset
  | TappedHolePreset;

export interface HolePresetQuery {
  readonly kind: HolePresetKind;
  /** Nominal fastener/thread size or full designation (e.g. "M6", "M8x1.25-6H", "1/4", "1/4-20 UNC-2B", "G1/4"). */
  readonly size: string;
  /** Fit grade for `kind: 'clearance'` (default `'normal'`). */
  readonly fit?: HoleClearanceFit;
  /** Optional explicit thread depth in mm for `kind: 'tapped'` (omit for through or recommended depth). */
  readonly depthMM?: number;
  /** True for through hole callouts (default false when `depthMM` is set, true otherwise for clearance/cbore/csk). */
  readonly through?: boolean;
  /** Drawing callout formatting standard (defaults to `'ANSI'` for inch series, `'ISO'` for metric/BSP). */
  readonly calloutStandard?: ThreadCalloutStandard;
}

export interface ResolvedHolePreset {
  readonly kind: HolePresetKind;
  readonly size: string;
  readonly standardRef: string;
  /** Ready-to-use `HoleNode.radius` in mm (`diameter / 2`). */
  readonly radius: number;
  readonly diameterMM: number;
  readonly counterbore?: { readonly diameter: number; readonly depth: number };
  readonly countersink?: number;
  readonly countersinkAngle?: number;
  readonly thread?: string;
  readonly recommendedThreadDepthMM?: number;
  readonly recommendedDrillDepthMM?: number;
  readonly callout: string;
}

const r3 = (n: number): number => Math.round(n * 1000) / 1000;

/** Provenance metadata for the standard hole preset catalog. */
export const HOLE_PRESET_SOURCES: readonly StdSource[] = Object.freeze([
  { id: 'STD-ISO-273', kind: 'standard', where: 'ISO 273 clearance hole diameters (fine/close H12, medium/normal H13, coarse/loose H14)', licence: 'facts' },
  { id: 'STD-ISO-4762', kind: 'standard', where: 'ISO 4762 hexagon socket head cap screw counterbore seats', licence: 'facts' },
  { id: 'STD-ISO-10642', kind: 'standard', where: 'ISO 10642 90-degree countersunk flat head screw seats', licence: 'facts' },
  { id: 'STD-ASME-B18.2.8', kind: 'standard', where: 'ASME B18.2.8 unified clearance, socket counterbore, and 82-degree countersink hole sizes converted at 25.4 mm/in', licence: 'facts' },
]);

const mkClr = (system: HolePresetSystem, size: string, standardRef: string, nom: number, close: number, normal: number, loose: number): ClearanceHolePreset =>
  Object.freeze({ id: `clearance:${size}`, kind: 'clearance', system, size, standardRef, nominalDiameterMM: nom, closeDiameterMM: close, normalDiameterMM: normal, looseDiameterMM: loose });

export const CLEARANCE_HOLE_PRESETS: readonly ClearanceHolePreset[] = Object.freeze([
  // ISO 273 Metric
  mkClr('iso', 'M2', 'ISO 273', 2, 2.2, 2.4, 2.6),
  mkClr('iso', 'M2.5', 'ISO 273', 2.5, 2.7, 2.9, 3.1),
  mkClr('iso', 'M3', 'ISO 273', 3, 3.2, 3.4, 3.6),
  mkClr('iso', 'M4', 'ISO 273', 4, 4.3, 4.5, 4.8),
  mkClr('iso', 'M5', 'ISO 273', 5, 5.3, 5.5, 5.8),
  mkClr('iso', 'M6', 'ISO 273', 6, 6.4, 6.6, 7.0),
  mkClr('iso', 'M8', 'ISO 273', 8, 8.4, 9.0, 10.0),
  mkClr('iso', 'M10', 'ISO 273', 10, 10.5, 11.0, 12.0),
  mkClr('iso', 'M12', 'ISO 273', 12, 13.0, 13.5, 14.5),
  mkClr('iso', 'M14', 'ISO 273', 14, 15.0, 15.5, 16.5),
  mkClr('iso', 'M16', 'ISO 273', 16, 17.0, 17.5, 18.5),
  mkClr('iso', 'M20', 'ISO 273', 20, 21.0, 22.0, 24.0),
  mkClr('iso', 'M24', 'ISO 273', 24, 25.0, 26.0, 28.0),
  // ASME B18.2.8 Unified
  mkClr('ansi', '#4', 'ASME B18.2.8', 2.845, 3.048, 3.264, 3.454),
  mkClr('ansi', '#6', 'ASME B18.2.8', 3.505, 3.658, 3.797, 3.988),
  mkClr('ansi', '#8', 'ASME B18.2.8', 4.166, 4.305, 4.496, 4.699),
  mkClr('ansi', '#10', 'ASME B18.2.8', 4.826, 4.978, 5.105, 5.41),
  mkClr('ansi', '1/4', 'ASME B18.2.8', 6.35, 6.528, 6.756, 7.137),
  mkClr('ansi', '5/16', 'ASME B18.2.8', 7.938, 8.179, 8.433, 8.738),
  mkClr('ansi', '3/8', 'ASME B18.2.8', 9.525, 9.804, 10.084, 10.312),
  mkClr('ansi', '1/2', 'ASME B18.2.8', 12.7, 13.03, 13.487, 14.275),
  mkClr('ansi', '5/8', 'ASME B18.2.8', 15.875, 16.256, 16.662, 17.45),
  mkClr('ansi', '3/4', 'ASME B18.2.8', 19.05, 19.431, 19.837, 20.625),
]);

const mkCbore = (system: HolePresetSystem, size: string, standardRef: string, nom: number, thru: number, cbDia: number, cbDepth: number): CounterboreHolePreset =>
  Object.freeze({ id: `counterbore:${size}`, kind: 'counterbore', system, size, standardRef, nominalDiameterMM: nom, throughDiameterMM: thru, counterboreDiameterMM: cbDia, counterboreDepthMM: cbDepth });

export const COUNTERBORE_HOLE_PRESETS: readonly CounterboreHolePreset[] = Object.freeze([
  // ISO 4762 SHCS
  mkCbore('iso', 'M2', 'ISO 4762', 2, 2.4, 4.4, 2.2),
  mkCbore('iso', 'M2.5', 'ISO 4762', 2.5, 2.9, 5.4, 2.7),
  mkCbore('iso', 'M3', 'ISO 4762', 3, 3.4, 6.5, 3.4),
  mkCbore('iso', 'M4', 'ISO 4762', 4, 4.5, 8.0, 4.4),
  mkCbore('iso', 'M5', 'ISO 4762', 5, 5.5, 10.0, 5.4),
  mkCbore('iso', 'M6', 'ISO 4762', 6, 6.6, 11.0, 6.4),
  mkCbore('iso', 'M8', 'ISO 4762', 8, 9.0, 15.0, 8.6),
  mkCbore('iso', 'M10', 'ISO 4762', 10, 11.0, 18.0, 10.6),
  mkCbore('iso', 'M12', 'ISO 4762', 12, 13.5, 20.0, 12.6),
  mkCbore('iso', 'M16', 'ISO 4762', 16, 17.5, 26.0, 16.6),
  mkCbore('iso', 'M20', 'ISO 4762', 20, 22.0, 33.0, 20.6),
  mkCbore('iso', 'M24', 'ISO 4762', 24, 26.0, 40.0, 24.6),
  // ASME SHCS
  mkCbore('ansi', '#4', 'ASME B18.3', 2.845, 3.264, 5.563, 3.048),
  mkCbore('ansi', '#6', 'ASME B18.3', 3.505, 3.797, 6.35, 3.708),
  mkCbore('ansi', '#8', 'ASME B18.3', 4.166, 4.496, 7.544, 4.369),
  mkCbore('ansi', '#10', 'ASME B18.3', 4.826, 5.105, 8.738, 5.029),
  mkCbore('ansi', '1/4', 'ASME B18.3', 6.35, 6.756, 10.312, 6.604),
  mkCbore('ansi', '5/16', 'ASME B18.3', 7.938, 8.433, 12.7, 8.179),
  mkCbore('ansi', '3/8', 'ASME B18.3', 9.525, 10.084, 15.088, 9.779),
  mkCbore('ansi', '1/2', 'ASME B18.3', 12.7, 13.487, 19.837, 12.954),
]);

const mkCsk = (system: HolePresetSystem, size: string, standardRef: string, nom: number, thru: number, cskDia: number, cskAngleDeg: number): CountersinkHolePreset =>
  Object.freeze({ id: `countersink:${size}`, kind: 'countersink', system, size, standardRef, nominalDiameterMM: nom, throughDiameterMM: thru, countersinkDiameterMM: cskDia, countersinkAngleDeg: cskAngleDeg });

export const COUNTERSINK_HOLE_PRESETS: readonly CountersinkHolePreset[] = Object.freeze([
  // ISO 10642 (90°)
  mkCsk('iso', 'M2', 'ISO 10642', 2, 2.4, 4.4, 90),
  mkCsk('iso', 'M2.5', 'ISO 10642', 2.5, 2.9, 5.5, 90),
  mkCsk('iso', 'M3', 'ISO 10642', 3, 3.4, 6.6, 90),
  mkCsk('iso', 'M4', 'ISO 10642', 4, 4.5, 8.8, 90),
  mkCsk('iso', 'M5', 'ISO 10642', 5, 5.5, 11.0, 90),
  mkCsk('iso', 'M6', 'ISO 10642', 6, 6.6, 13.2, 90),
  mkCsk('iso', 'M8', 'ISO 10642', 8, 9.0, 17.6, 90),
  mkCsk('iso', 'M10', 'ISO 10642', 10, 11.0, 22.0, 90),
  mkCsk('iso', 'M12', 'ISO 10642', 12, 13.5, 26.4, 90),
  mkCsk('iso', 'M16', 'ISO 10642', 16, 17.5, 33.0, 90),
  mkCsk('iso', 'M20', 'ISO 10642', 20, 22.0, 40.0, 90),
  // ASME 82° Flat Head
  mkCsk('ansi', '#4', 'ASME B18.6.3', 2.845, 3.264, 5.969, 82),
  mkCsk('ansi', '#6', 'ASME B18.6.3', 3.505, 3.797, 7.366, 82),
  mkCsk('ansi', '#8', 'ASME B18.6.3', 4.166, 4.496, 8.738, 82),
  mkCsk('ansi', '#10', 'ASME B18.6.3', 4.826, 5.105, 10.135, 82),
  mkCsk('ansi', '1/4', 'ASME B18.6.3', 6.35, 6.756, 13.487, 82),
  mkCsk('ansi', '5/16', 'ASME B18.6.3', 7.938, 8.433, 16.662, 82),
  mkCsk('ansi', '3/8', 'ASME B18.6.3', 9.525, 10.084, 19.837, 82),
  mkCsk('ansi', '1/2', 'ASME B18.6.3', 12.7, 13.487, 26.187, 82),
]);

/** Tapped hole presets derived directly from `THREAD_CATALOG` SSOT (recommended thread depth 2d, drill depth 2d + 3P). */
export const TAPPED_HOLE_PRESETS: readonly TappedHolePreset[] = Object.freeze(
  THREAD_CATALOG.map(entry => Object.freeze({
    id: `tapped:${entry.designation}`,
    kind: 'tapped' as const,
    system: entry.series === 'unc' || entry.series === 'unf' || entry.series === 'npt' ? 'ansi' as const : 'iso' as const,
    series: entry.series,
    size: entry.sizeLabel,
    designation: entry.designation,
    standardRef: entry.standardRef,
    majorDiameterMM: entry.majorDiameterMM,
    pitchMM: entry.pitchMM,
    tapDrillMM: entry.tapDrillMM,
    minorDiameterMM: entry.minorDiameterMM,
    recommendedThreadDepthMM: r3(entry.majorDiameterMM * 2),
    recommendedDrillDepthMM: r3(entry.majorDiameterMM * 2 + entry.pitchMM * 3),
  })),
);

const CLR_BY_SIZE = new Map(CLEARANCE_HOLE_PRESETS.map(p => [p.size.toUpperCase(), p]));
const CBORE_BY_SIZE = new Map(COUNTERBORE_HOLE_PRESETS.map(p => [p.size.toUpperCase(), p]));
const CSK_BY_SIZE = new Map(COUNTERSINK_HOLE_PRESETS.map(p => [p.size.toUpperCase(), p]));

/** List standard hole presets, optionally filtered by kind (`clearance` | `counterbore` | `countersink` | `tapped`). */
export function listHolePresets(kind?: HolePresetKind): readonly HolePresetEntry[] {
  if (kind === 'clearance') return CLEARANCE_HOLE_PRESETS;
  if (kind === 'counterbore') return COUNTERBORE_HOLE_PRESETS;
  if (kind === 'countersink') return COUNTERSINK_HOLE_PRESETS;
  if (kind === 'tapped') return TAPPED_HOLE_PRESETS;
  return [
    ...CLEARANCE_HOLE_PRESETS,
    ...COUNTERBORE_HOLE_PRESETS,
    ...COUNTERSINK_HOLE_PRESETS,
    ...TAPPED_HOLE_PRESETS,
  ];
}

function normalizeSizeLookupKey(size: string): string {
  const trimmed = size.trim().toUpperCase();
  // Strip pitch/class suffix for clearance/counterbore/countersink lookup (e.g. "M6x1.0-6H" -> "M6", "1/4-20 UNC" -> "1/4")
  const mIso = trimmed.match(/^(M\d+(?:\.\d+)?)/);
  if (mIso) return mIso[1];
  const mUn = trimmed.match(/^(#\d+|\d+\/\d+|\d+)(?:-\d+)?/);
  if (mUn) return mUn[1];
  return trimmed;
}

/**
 * Resolves a standard hole preset into ready-to-use `HoleNode` geometric parameters and ISO/ANSI callout string.
 * Returns `undefined` when the size/designation is not recognized.
 */
export function resolveHolePreset(query: HolePresetQuery): ResolvedHolePreset | undefined {
  if (!query || typeof query.size !== 'string' || !query.size.trim()) return undefined;
  if (query.depthMM !== undefined && !(typeof query.depthMM === 'number' && Number.isFinite(query.depthMM) && query.depthMM > 0)) {
    return undefined;
  }
  const key = normalizeSizeLookupKey(query.size);

  if (query.kind === 'clearance') {
    const p = CLR_BY_SIZE.get(key);
    if (!p) return undefined;
    const fit: HoleClearanceFit = query.fit ?? 'normal';
    const d = fit === 'close' ? p.closeDiameterMM : fit === 'loose' ? p.looseDiameterMM : p.normalDiameterMM;
    const std = query.calloutStandard ?? (p.system === 'ansi' ? 'ANSI' : 'ISO');
    const hasDepth = query.depthMM !== undefined;
    const thru = query.through ?? !hasDepth;
    const callout = thru
      ? `Ø${d} THRU (${p.size} ${fit.toUpperCase()} CLEARANCE)`
      : hasDepth
        ? std === 'ISO'
          ? `Ø${d} ↧ ${r3(query.depthMM!)} (${p.size} ${fit.toUpperCase()} CLEARANCE)`
          : `Ø${d} DEPTH ${r3(query.depthMM!)} mm (${p.size} ${fit.toUpperCase()} CLEARANCE)`
        : `Ø${d} (${p.size} ${fit.toUpperCase()} CLEARANCE)`;
    return Object.freeze({
      kind: 'clearance',
      size: p.size,
      standardRef: p.standardRef,
      radius: r3(d / 2),
      diameterMM: d,
      callout,
    });
  }

  if (query.kind === 'counterbore') {
    const p = CBORE_BY_SIZE.get(key);
    if (!p) return undefined;
    const std = query.calloutStandard ?? (p.system === 'ansi' ? 'ANSI' : 'ISO');
    const callout = std === 'ISO'
      ? `Ø${p.throughDiameterMM} THRU ⌴ Ø${p.counterboreDiameterMM} ↧ ${p.counterboreDepthMM}`
      : `Ø${p.throughDiameterMM} THRU CBORE Ø${p.counterboreDiameterMM} x ${p.counterboreDepthMM} DEEP`;
    return Object.freeze({
      kind: 'counterbore',
      size: p.size,
      standardRef: p.standardRef,
      radius: r3(p.throughDiameterMM / 2),
      diameterMM: p.throughDiameterMM,
      counterbore: Object.freeze({ diameter: p.counterboreDiameterMM, depth: p.counterboreDepthMM }),
      callout,
    });
  }

  if (query.kind === 'countersink') {
    const p = CSK_BY_SIZE.get(key);
    if (!p) return undefined;
    const std = query.calloutStandard ?? (p.system === 'ansi' ? 'ANSI' : 'ISO');
    const callout = std === 'ISO'
      ? `Ø${p.throughDiameterMM} THRU ⌵ Ø${p.countersinkDiameterMM} × ${p.countersinkAngleDeg}°`
      : `Ø${p.throughDiameterMM} THRU CSK Ø${p.countersinkDiameterMM} x ${p.countersinkAngleDeg}°`;
    return Object.freeze({
      kind: 'countersink',
      size: p.size,
      standardRef: p.standardRef,
      radius: r3(p.throughDiameterMM / 2),
      diameterMM: p.throughDiameterMM,
      countersink: p.countersinkDiameterMM,
      countersinkAngle: p.countersinkAngleDeg,
      callout,
    });
  }

  if (query.kind === 'tapped') {
    const parsed = parseThreadDesignation(query.size);
    const spec = parsed.ok ? parsed.spec : undefined;
    const cat = spec ? lookupThreadCatalog(spec.designation) : undefined;
    if (!spec) return undefined;
    const std = query.calloutStandard ?? (spec.series === 'unc' || spec.series === 'unf' || spec.series === 'npt' ? 'ANSI' : 'ISO');
    const recThreadDepth = r3(spec.majorDiameterMM * 2);
    const recDrillDepth = r3(spec.majorDiameterMM * 2 + spec.pitchMM * 3);
    const effectiveDepth = query.through ? undefined : (query.depthMM ?? recThreadDepth);
    const callout = formatThreadCallout(
      {
        designation: spec.designation,
        effectiveDepthMM: effectiveDepth,
        fullLength: query.through === true,
        hand: spec.hand,
        series: spec.series,
      },
      std,
    );
    return Object.freeze({
      kind: 'tapped',
      size: spec.sizeLabel,
      standardRef: cat?.standardRef ?? spec.standardRef,
      radius: r3(spec.tapDrillMM / 2),
      diameterMM: spec.tapDrillMM,
      thread: spec.designation,
      recommendedThreadDepthMM: recThreadDepth,
      recommendedDrillDepthMM: recDrillDepth,
      callout,
    });
  }

  return undefined;
}
