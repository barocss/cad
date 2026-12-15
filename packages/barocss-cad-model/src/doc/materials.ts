// R6b.7 (D67): the material library and the process profiles, as data. A material carries density, elastic modulus,
// yield, allowable strain (a snap-fit's), shrink and a wall range per process; a profile (injection, FDM, SLA) carries
// its rules' thresholds. Every value names its source id; ours are estimates, said. Library checks read them through
// their context: `material.<field>` from the body a part goes on (its material set — an assumed one is no value),
// `profile.<threshold>` from the document's process.
import materialsJson from '../library/builtin/materials.json';

/** A casting alloy's family (IM8a, O106): which of a casting process's limits apply. */
export type CastFamily = 'zinc' | 'aluminium' | 'magnesium' | 'copper' | 'steel' | 'iron';
export const CAST_FAMILIES: readonly CastFamily[] = ['zinc', 'aluminium', 'magnesium', 'copper', 'steel', 'iron'];
/** A machining allowance's metal class (IM8b, O108): cast iron, cast steel, the non-ferrous metals. */
export type MachiningClass = 'iron' | 'steel' | 'nonferrous';
export const machiningClassOf = (f: CastFamily): MachiningClass => f === 'iron' || f === 'steel' ? f : 'nonferrous';
/**
 * A casting process's allowances (IM8b, O108), as a page prints them: shrinkage in inches per foot by the pattern
 * dimension's band in feet (`upToFt` null: over the last), machining in inches by the dimension's band in inches.
 */
export interface CastingAllowances {
  readonly shrink: readonly { readonly family: CastFamily; readonly label: string; readonly bands: readonly { readonly upToFt: number | null; readonly inPerFt: number }[]; readonly page: WebSource }[];
  readonly machining: readonly { readonly class: MachiningClass; readonly label: string; readonly bands: readonly { readonly upToIn: number; readonly in: number }[]; readonly page: WebSource }[];
}
export interface MaterialData {
  readonly id: string; readonly label: string; readonly family: 'metal' | 'polymer';
  /** A casting alloy's family (IM8a); none for a material not cast here (a wrought alloy, a polymer). */
  readonly castFamily?: CastFamily;
  /** Density in g/cm³; elastic modulus and yield stress in MPa. */
  readonly density: number; readonly elasticModulus: number; readonly yieldStress: number; readonly allowableStrain: number; readonly shrink: number;
  /** Its coefficient of friction against itself (a snap-fit's push-on and pull-off forces). */
  readonly friction: number;
  /** How prone it is to warp as it cools, 0–1 (printing; AM1). */
  readonly warpRisk?: number;
  /** A living-hinge material's (polypropylene's) allowable strain and thickness range; others have none. */
  readonly livingHingeStrain?: number; readonly livingHingeTMin?: number; readonly livingHingeTMax?: number;
  readonly wall?: Readonly<Record<string, readonly [number, number]>>; readonly processes: readonly string[];
  /** Its moulding shrink (mm/mm) where a page gives it (IM1, O77); the generic `shrink` stays the family's estimate. */
  readonly mouldShrink?: number;
  readonly estimate: boolean;
  /** Each field's source id; a per-process wall range as `wall.<process>`, before `wall`. */
  readonly sources: Readonly<Record<string, string>>;
  /** The page each W-WEB value is from (IM1, O77): by its field's key, as in `sources`. */
  readonly pages?: Readonly<Record<string, WebSource>>;
}
/** A value read from a public page (IM1, O77): its URL, the date read and the page's own label for it; `note` ours (how it is applied: a family row for a grade, O78). */
export interface WebSource { readonly url: string; readonly read: string; readonly label: string; readonly note?: string }
export interface ProcessThreshold { readonly value: number; readonly unit: string; readonly source: string; readonly description: string; readonly page?: WebSource }
/** A moulded surface finish (IM1, O77): the least draft it takes, and the recommended. */
export interface MouldFinish { readonly id: string; readonly label: string; readonly draftMin: number; readonly draftRecommended?: number; readonly source: string; readonly page?: WebSource }
/** A process: its rules' thresholds; `additive` for the printing processes (AM1: overhang, bridge, hole, gap, escape holes); a moulding process's finishes. */
/** A machining process's general tolerance classes by material family (CNC1, O84): named, their values not copied. */
export interface ToleranceClasses { readonly metal: string; readonly plastic: string; readonly page: WebSource }
export interface ProcessProfile { readonly id: string; readonly label: string; readonly thresholds: Readonly<Record<string, ProcessThreshold>>; readonly allowances?: CastingAllowances; readonly additive?: boolean; readonly finishes?: readonly MouldFinish[]; readonly toleranceClasses?: ToleranceClasses }
/** A printer (AM1, D72): its process, build volume (X, Y, Z mm), layer, nozzle and bed — a generic one of its class, or the user's. */
export interface PrinterProfile { readonly id: string; readonly label: string; readonly process: string; readonly buildVolume: readonly [number, number, number]; readonly layerHeight: number; readonly nozzleDiameter?: number; readonly heatedBed?: boolean; readonly source: string }
export interface MaterialsData { readonly format: 'barocss-materials'; readonly version: 1; readonly libraryVersion: string; readonly license: string; readonly provenance: string; readonly sources: Readonly<Record<string, string>>; readonly materials: readonly MaterialData[]; readonly profiles: readonly ProcessProfile[]; readonly printers: readonly PrinterProfile[] }

const WEB = 'W-WEB', DERIVED = 'W-DERIVED';
const pageOk = (w: WebSource | undefined) => !!w && /^https:\/\/[^\s]+$/.test(w.url) && /^\d{4}-\d{2}-\d{2}$/.test(w.read) && w.label.trim().length > 0;
const NUMERIC = ['density', 'elasticModulus', 'yieldStress', 'allowableStrain', 'shrink', 'friction'] as const;
/** The data checked: every number finite and not negative (density, modulus and yield above 0), every source id known. */
export function checkMaterials(d: MaterialsData): string[] {
  const problems: string[] = [];
  if (d.format !== 'barocss-materials' || d.version !== 1) problems.push('not barocss-materials version 1');
  const ids = new Set<string>();
  for (const m of d.materials) {
    if (ids.has(m.id)) problems.push(`${m.id} twice`); ids.add(m.id);
    for (const k of NUMERIC) { const v = m[k]; if (!(Number.isFinite(v) && v >= 0) || (k !== 'shrink' && k !== 'allowableStrain' && k !== 'friction' && !(v > 0))) problems.push(`${m.id}.${k}: ${v}`); }
    for (const [field, s] of Object.entries(m.sources)) if (!(s in d.sources)) problems.push(`${m.id}.${field}: unknown source ${s}`);
    for (const k of NUMERIC) if (!(k in m.sources)) problems.push(`${m.id}.${k}: no source`);
    for (const [p, [lo, hi]] of Object.entries(m.wall ?? {})) if (!(lo > 0 && hi > lo)) problems.push(`${m.id}.wall.${p}: ${lo}–${hi}`);
    if (m.castFamily !== undefined && (!CAST_FAMILIES.includes(m.castFamily) || m.family !== 'metal')) problems.push(`${m.id}.castFamily: ${m.castFamily}`);
  }
  // (Printing processes carry every printing threshold; printers name a known process, a positive build volume and layer.)
  const AM = ['minWallUnsupported', 'maxOverhangDeg', 'maxBridgeMM', 'minHoleMM', 'fitGap', 'escapeHoleMM', 'escapeHoles', 'horizontalHoleMM', 'warpLrefMM'];
  for (const p of d.profiles) if (p.additive) for (const k of AM) if (!p.thresholds[k]) problems.push(`${p.id}: no ${k}`);
  const pids = new Set(d.profiles.map(p => p.id)), prn = new Set<string>();
  for (const pr of d.printers ?? []) {
    if (prn.has(pr.id)) problems.push(`printer ${pr.id} twice`); prn.add(pr.id);
    if (!pids.has(pr.process) || !d.profiles.find(p => p.id === pr.process)!.additive) problems.push(`printer ${pr.id}: ${pr.process} is not a printing process`);
    if (!(pr.buildVolume.length === 3 && pr.buildVolume.every(v => v > 0) && pr.layerHeight > 0)) problems.push(`printer ${pr.id}: its build volume or layer`);
    if (!(pr.source in d.sources)) problems.push(`printer ${pr.id}: unknown source ${pr.source}`);
  }
  for (const p of d.profiles) for (const [k, t] of Object.entries(p.thresholds)) {
    if (!t) continue;
    if (!Number.isFinite(t.value)) problems.push(`${p.id}.${k}: ${t.value}`);
    if (!(t.source in d.sources)) problems.push(`${p.id}.${k}: unknown source ${t.source}`);
    if (t.source === WEB && !pageOk(t.page)) problems.push(`${p.id}.${k}: a web value needs its page (url, read, label)`);
    // (CNC3, O86: a value derived from a page names the page and, in its note, the rule — not passed off as printed.)
    if (t.source === DERIVED && !(pageOk(t.page) && (t.page!.note ?? '').trim().length > 0)) problems.push(`${p.id}.${k}: a derived value needs its page and its rule (the page's note)`);
  }
  // (IM1: a web value names its page; a finish its least draft.)
  for (const p of d.profiles) for (const f of p.finishes ?? []) {
    if (!(f.draftMin >= 0 && f.draftMin < 45) || (f.draftRecommended !== undefined && !(f.draftRecommended >= f.draftMin))) problems.push(`${p.id}.finish ${f.id}: its draft`);
    if (!(f.source in d.sources) || (f.source === WEB && !pageOk(f.page))) problems.push(`${p.id}.finish ${f.id}: its source`);
  }
  for (const m of d.materials) for (const [k, src] of Object.entries(m.sources)) if (src === WEB && !pageOk(m.pages?.[k])) problems.push(`${m.id}.${k}: a web value needs its page (url, read, label)`);
  for (const p of d.profiles) if (p.toleranceClasses && !pageOk(p.toleranceClasses.page)) problems.push(`${p.id}.toleranceClasses: their page (url, read, label)`);
  // (IM8b: an allowance table names its page and its unit rule; its bands rise, the last of the shrink's open; values positive.)
  for (const p of d.profiles) if (p.allowances) {
    for (const s of p.allowances.shrink) {
      const ends = s.bands.map(b => b.upToFt);
      if (!(pageOk(s.page) && (s.page.note ?? '').trim()) || !s.bands.length || ends.at(-1) !== null || ends.slice(0, -1).some((e, k) => e === null || (k > 0 && !(e > ends[k - 1]!))) || s.bands.some(b => !(b.inPerFt > 0))) problems.push(`${p.id}.allowances.shrink ${s.family}`);
      if (!CAST_FAMILIES.includes(s.family)) problems.push(`${p.id}.allowances.shrink: ${s.family}`);
    }
    for (const m of p.allowances.machining) if (!(pageOk(m.page) && (m.page.note ?? '').trim()) || !m.bands.length || m.bands.some((b, k) => !(b.in > 0) || !(b.upToIn > (k ? m.bands[k - 1].upToIn : 0)))) problems.push(`${p.id}.allowances.machining ${m.class}`);
  }
  return problems;
}
export const MATERIALS_DATA = materialsJson as unknown as MaterialsData;
/** The materials a body can be made of (a body's look names one; the part has a default), by density for mass. */
export const MATERIALS = MATERIALS_DATA.materials.map(m => ({ id: m.id, label: m.label, density: m.density }));
/** A material by id (the first, aluminium, for none or an unknown one). */
export const materialOf = (id: string | undefined) => MATERIALS.find(m => m.id === id) ?? MATERIALS[0];
export const materialData = (id: string | undefined): MaterialData | undefined => MATERIALS_DATA.materials.find(m => m.id === id);
export const processProfile = (id: string | undefined): ProcessProfile | undefined => MATERIALS_DATA.profiles.find(p => p.id === id);
export const printerProfile = (
  id: string | undefined,
  customPrinters: readonly PrinterProfile[] = [],
): PrinterProfile | undefined => MATERIALS_DATA.printers.find(p => p.id === id) ?? customPrinters.find(p => p.id === id);

/** All built-in and custom additive printers, optionally filtered to a manufacturing process. */
export function allPrinterProfiles(
  customPrinters: readonly PrinterProfile[] = [],
  process?: string,
): PrinterProfile[] {
  const merged = [...MATERIALS_DATA.printers];
  const seen = new Set(merged.map(p => p.id));
  for (const printer of customPrinters) {
    if (!printer?.id || seen.has(printer.id)) continue;
    seen.add(printer.id);
    merged.push(printer);
  }
  return process ? merged.filter(p => p.process === process) : merged;
}

const DEFAULT_CUSTOM_LAYER_MM: Readonly<Record<string, number>> = {
  fdm: 0.2,
  sla: 0.05,
  sls: 0.1,
  mjf: 0.08,
};

export interface CustomPrinterInput {
  readonly id?: string;
  readonly label: string;
  readonly process: string;
  readonly buildVolume: readonly [number, number, number];
  readonly layerHeight?: number;
  readonly nozzleDiameter?: number;
  readonly heatedBed?: boolean;
}

/** Validate and normalize a user-defined printer profile without mutating built-in materials data. */
export function createCustomPrinterProfile(
  input: CustomPrinterInput,
  existing: readonly PrinterProfile[] = [],
): PrinterProfile {
  const label = input.label.trim();
  if (!label) throw new RangeError('Printer name cannot be empty.');
  const profile = processProfile(input.process);
  if (!profile?.additive) throw new RangeError(`Process "${input.process}" is not an additive printing process.`);
  if (!Array.isArray(input.buildVolume) || input.buildVolume.length !== 3 || !input.buildVolume.every(v => typeof v === 'number' && Number.isFinite(v) && v > 0)) {
    throw new RangeError('Printer build volume (X, Y, Z) must be three positive finite numbers in mm.');
  }
  const layerHeight = input.layerHeight ?? DEFAULT_CUSTOM_LAYER_MM[input.process] ?? 0.2;
  if (typeof layerHeight !== 'number' || !Number.isFinite(layerHeight) || layerHeight <= 0) {
    throw new RangeError('Printer layer height must be a positive finite number in mm.');
  }
  if (input.nozzleDiameter !== undefined && (typeof input.nozzleDiameter !== 'number' || !Number.isFinite(input.nozzleDiameter) || input.nozzleDiameter <= 0)) {
    throw new RangeError('Printer nozzle diameter must be a positive finite number in mm.');
  }

  const taken = new Set([...MATERIALS_DATA.printers.map(p => p.id), ...existing.map(p => p.id)]);
  const rawSlug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'printer';
  const requestedId = input.id?.trim();
  const baseId = requestedId || `custom-${rawSlug}`;
  let id = baseId;
  for (let suffix = 2; taken.has(id); suffix++) id = `${baseId}-${suffix}`;

  return {
    id,
    label,
    process: input.process,
    buildVolume: [input.buildVolume[0], input.buildVolume[1], input.buildVolume[2]],
    layerHeight,
    ...(input.nozzleDiameter !== undefined ? { nozzleDiameter: input.nozzleDiameter } : {}),
    ...(input.heatedBed !== undefined ? { heatedBed: input.heatedBed } : {}),
    source: 'user',
  };
}

/** Deserialize persisted custom printers, dropping malformed or non-additive entries safely. */
export function readCustomPrinters(raw: unknown): PrinterProfile[] {
  if (!Array.isArray(raw)) return [];
  const out: PrinterProfile[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const candidate = item as Record<string, unknown>;
    if (typeof candidate.label !== 'string' || typeof candidate.process !== 'string') continue;
    try {
      const created = createCustomPrinterProfile({
        ...(typeof candidate.id === 'string' && candidate.id.trim() ? { id: candidate.id } : {}),
        label: candidate.label,
        process: candidate.process,
        buildVolume: candidate.buildVolume as readonly [number, number, number],
        ...(typeof candidate.layerHeight === 'number' ? { layerHeight: candidate.layerHeight } : {}),
        ...(typeof candidate.nozzleDiameter === 'number' ? { nozzleDiameter: candidate.nozzleDiameter } : {}),
        ...(typeof candidate.heatedBed === 'boolean' ? { heatedBed: candidate.heatedBed } : {}),
      }, out);
      out.push(created);
    } catch {
      // Skip invalid stored custom printer records.
    }
  }
  return out;
}

/**
 * A context input's value from a material and a process: `material.<field>` (a number field, or `wallMin`/`wallMax` for
 * the process's wall range), `profile.<threshold>`; or why there is none.
 */
export function materialContext(path: string, material: MaterialData | undefined, profile: ProcessProfile | undefined): { value: number; source: string } | { unknown: string } {
  const [scope, field] = path.split('.');
  if (scope === 'material') {
    if (!material) return { unknown: 'the body\'s material is not set' };
    if (field === 'wallMin' || field === 'wallMax') {
      if (!profile) return { unknown: 'no process is chosen' };
      const w = material.wall?.[profile.id];
      return w ? { value: w[field === 'wallMin' ? 0 : 1], source: material.sources[`wall.${profile.id}`] ?? material.sources.wall } : { unknown: `${material.label} has no wall range for ${profile.label}` };
    }
    const v = (material as unknown as Record<string, unknown>)[field];
    if (typeof v === 'number') return { value: v, source: material.sources[field] ?? '?' };
    return { unknown: field.startsWith('livingHinge') ? `${material.label} is not a living-hinge material` : `materials have no ${field}` };
  }
  // (How the part lies in the printer arrives with AM2/AM4: until then, unknown.)
  if (scope === 'print') return { unknown: 'the print orientation is not known yet (it arrives with AM2/AM4)' };
  if (scope === 'profile') {
    if (!profile) return { unknown: 'no process is chosen' };
    const t = profile.thresholds[field];
    return t ? { value: t.value, source: t.source } : { unknown: `${profile.label} has no ${field}` };
  }
  return { unknown: `${path} is not a material or process value` };
}

/** Whether a material id exists in the shipped material library. */
export const isLibraryMaterial = (id: string) => MATERIALS_DATA.materials.some(m => m.id === id);

/** The brief's stated library material id, if any (A6.1). */
export function briefMaterial(doc: { readonly brief?: { readonly material?: { readonly value: string; readonly basis: string } } }): string | undefined {
  const f = doc.brief?.material;
  return f && f.basis === 'stated' && isLibraryMaterial(f.value) ? f.value : undefined;
}

export {
  COLLISION_PROXY_MODES,
  PHYSICAL_PROVENANCES,
  cloneCollisionOverride,
  clonePhysicalOverride,
  normalizeInertiaTensorLocal,
  validateCollisionOverride,
  validatePhysicalOverride,
  type CollisionOverride,
  type CollisionProxyMode,
  type InertiaTensor6,
  type InertiaTensorInput,
  type Mat3Tuple,
  type NormalizedInertiaTensor,
  type PhysicalOverride,
  type PhysicalProvenance,
  type PhysicalValidationIssue,
  type PhysicalValidationIssueCode,
  type PrincipalInertiaSpec,
} from './physicalOverride';
