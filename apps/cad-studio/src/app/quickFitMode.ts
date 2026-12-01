import { emptyDoc, prefixDoc, type StudioDoc } from '@barocss/cad-model/doc';
import { nema17BracketDoc, sensorEnclosureDoc } from './quickstartTemplates';

export type QuickFitPresetId = 'enclosure' | 'nema17' | 'adapter' | 'current';
export type NamedQuickFitPresetId = Exclude<QuickFitPresetId, 'current'>;

export interface QuickFitPreset {
  readonly id: NamedQuickFitPresetId;
  readonly title: string;
  readonly subtitle: string;
  readonly fileName: string;
  readonly build: () => StudioDoc;
}

/**
 * Cable Guide Adapter parametric starter (absorbing `casual-studio`'s signature dual-hole adapter plate
 * into BaroCSS CAD Studio backed by `@barocss/cad-worker`).
 */
export function cableAdapterDoc(): StudioDoc {
  const doc = emptyDoc();
  doc.parameters = {
    plate_width: 72,
    plate_depth: 32,
    thickness: 6,
    hole_a_radius: 4,
    hole_b_radius: 5,
  };
  doc.nodes = [
    {
      kind: 'sketch',
      profile: 'rectangle',
      min: [0, 0],
      max: [{ parameter: 'plate_width' }, { parameter: 'plate_depth' }],
    },
    { kind: 'extrude', sketch: 0, height: { parameter: 'thickness' } },
    { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [18, 16], radius: { parameter: 'hole_a_radius' } },
    { kind: 'hole', parent: { node: 2, side: 'solid' }, center: [54, 16], radius: { parameter: 'hole_b_radius' } },
  ];
  return prefixDoc(doc, doc.nodes.length);
}

export const QUICK_FIT_PRESETS: readonly QuickFitPreset[] = [
  {
    id: 'enclosure',
    title: 'Sensor Enclosure',
    subtitle: 'Fit board width, depth, height & wall',
    fileName: 'Sensor-Enclosure',
    build: sensorEnclosureDoc,
  },
  {
    id: 'nema17',
    title: 'NEMA-17 Bracket',
    subtitle: 'Fit plate, pilot bore & M3 mount pattern',
    fileName: 'NEMA-17-Bracket',
    build: nema17BracketDoc,
  },
  {
    id: 'adapter',
    title: 'Cable Guide Adapter',
    subtitle: 'Fit dual mount holes & plate thickness',
    fileName: 'Cable-Guide-Adapter',
    build: cableAdapterDoc,
  },
];

export interface ParsedQuickFitUrl {
  readonly active: boolean;
  readonly preset: Exclude<QuickFitPresetId, 'current'> | null;
  readonly paramOverrides: Record<string, number>;
}

const VALID_PRESETS = new Set<string>(QUICK_FIT_PRESETS.map(p => p.id));

/** Returns true only when `preset` identifies a built-in named Quick-Fit preset that can be shared by URL. */
export function isNamedQuickFitPreset(
  preset: QuickFitPresetId | null | undefined,
): preset is NamedQuickFitPresetId {
  return typeof preset === 'string' && VALID_PRESETS.has(preset);
}

/**
 * Parses URL search parameters for Quick-Fit Configure mode:
 * - `?mode=quickfit` or `?mode=configure`
 * - `&preset=enclosure|nema17|adapter`
 * - `&p.<name>=<number>` for shareable parameter overrides
 */
export function parseQuickFitUrl(search: string): ParsedQuickFitUrl {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const mode = params.get('mode')?.trim().toLowerCase();
  const active = mode === 'quickfit' || mode === 'configure';
  const rawPreset = params.get('preset')?.trim().toLowerCase() ?? '';
  const preset = VALID_PRESETS.has(rawPreset)
    ? (rawPreset as Exclude<QuickFitPresetId, 'current'>)
    : null;
  const paramOverrides: Record<string, number> = {};
  for (const [key, value] of params.entries()) {
    if (!key.startsWith('p.')) continue;
    const name = key.slice(2).trim();
    const rawValue = value.trim();
    if (!name || !rawValue) continue;
    const num = Number(rawValue);
    if (Number.isFinite(num)) paramOverrides[name] = num;
  }
  return { active, preset, paramOverrides };
}

/**
 * Serializes a finite numeric Quick-Fit parameter override to an exact, round-trippable
 * URL query value (`Number(serialized) === value`). Returns `null` for non-numeric or
 * non-finite values so callers never emit NaN/Infinity or rounded approximations.
 */
export function serializeQuickFitParamValue(value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Object.is(value, -0) ? '0' : String(value);
}

/** Appends exact finite numeric `p.<name>` overrides onto URLSearchParams without rounding. */
export function appendQuickFitParamOverrides(
  params: URLSearchParams,
  parameters: Readonly<Record<string, number>>,
): void {
  for (const [rawName, value] of Object.entries(parameters)) {
    const name = rawName.trim();
    if (!name) continue;
    const serialized = serializeQuickFitParamValue(value);
    if (serialized !== null) {
      params.set(`p.${name}`, serialized);
    }
  }
}

/** Applies numeric URL parameter overrides onto matching keys of a StudioDoc safely. */
export function applyQuickFitOverrides(
  doc: StudioDoc,
  overrides: Readonly<Record<string, number>>,
): StudioDoc {
  const patch: Record<string, number> = {};
  for (const [name, value] of Object.entries(overrides)) {
    if (name in doc.parameters && typeof value === 'number' && Number.isFinite(value)) {
      patch[name] = value;
    }
  }
  if (!Object.keys(patch).length) return doc;
  return { ...doc, parameters: { ...doc.parameters, ...patch } };
}

/**
 * Builds a shareable `?mode=quickfit` URL preserving a built-in named preset and its exact numeric parameters.
 * Returns `null` when no shareable named preset is active (e.g. `preset === 'current'` or `null`), because
 * local Studio parts have no shareable preset reference and omitting `preset` would open the default enclosure.
 */
export function buildQuickFitShareUrl(
  baseHref: string,
  preset: QuickFitPresetId | null,
  parameters: Readonly<Record<string, number>>,
): string | null {
  if (!isNamedQuickFitPreset(preset)) return null;
  const [originPath] = baseHref.split(/[?#]/);
  const params = new URLSearchParams();
  params.set('mode', 'quickfit');
  params.set('preset', preset);
  appendQuickFitParamOverrides(params, parameters);
  return `${originPath}?${params.toString()}`;
}

export function quickFitPresetById(id: Exclude<QuickFitPresetId, 'current'>): QuickFitPreset {
  return QUICK_FIT_PRESETS.find(p => p.id === id) ?? QUICK_FIT_PRESETS[0];
}
