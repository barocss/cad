import { presetName, samePresetName } from './presetName';

export type BoxDimensions = { w: number; d: number; h: number };
export type BoxPreset = { name: string; dimensions: BoxDimensions };
type Store = Pick<Storage, 'getItem' | 'setItem'> | null;
type Result = { ok: true; presets: BoxPreset[] } | { ok: false; message: string };

export const BOX_PRESETS_KEY = 'barocss:cad:box-presets:v1';
const LIMIT = 24;
const unavailable = { ok: false, message: 'Box preset storage is unavailable.' } as const;
const malformed = { ok: false, message: 'Saved box presets could not be read.' } as const;
const presetsChanged = { ok: false, message: 'Box presets changed. Choose again.' } as const;
const presetLimitExceeded = { ok: false, message: 'Save up to 24 box presets.' } as const;
const presetSaveInvalid = { ok: false, message: 'The box preset could not be saved.' } as const;
const presetSaveFailed = { ok: false, message: 'Box preset changes could not be saved.' } as const;
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const length = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 1;

export function boxDimensions(values: Readonly<Record<string, unknown>>): BoxDimensions | null {
  const { w, d, h } = values;
  return length(w) && length(d) && length(h) ? { w, d, h } : null;
}

function decode(value: unknown): BoxPreset[] | null {
  if (!record(value) || Object.keys(value).length !== 2 || value.version !== 1 ||
      !Array.isArray(value.presets) || value.presets.length > LIMIT) return null;
  const presets: BoxPreset[] = [];
  for (const row of value.presets) {
    if (!record(row) || Object.keys(row).length !== 2 || typeof row.name !== 'string' || presetName(row.name) !== row.name ||
        !record(row.dimensions) || Object.keys(row.dimensions).length !== 3) return null;
    const { name } = row, dimensions = boxDimensions(row.dimensions);
    if (!dimensions || presets.some(p => samePresetName(p.name, name))) return null;
    presets.push({ name, dimensions });
  }
  return presets;
}

export function readBoxPresets(store: Store): Result {
  if (!store) return unavailable;
  let raw: string | null;
  try { raw = store.getItem(BOX_PRESETS_KEY); }
  catch { return unavailable; }
  if (raw === null) return { ok: true, presets: [] };
  try {
    const presets = raw.length <= 16384 ? decode(JSON.parse(raw)) : null;
    return presets ? { ok: true, presets } : malformed;
  } catch { return malformed; }
}

export function writeBoxPresets(store: Store, before: readonly BoxPreset[], next: readonly BoxPreset[]): Result {
  if (!store) return unavailable;
  const current = readBoxPresets(store);
  if (!current.ok) return current;
  if (JSON.stringify(current.presets) !== JSON.stringify(before)) return presetsChanged;
  if (next.length > LIMIT) return presetLimitExceeded;
  const presets = decode({ version: 1, presets: next });
  if (!presets) return presetSaveInvalid;
  try { store.setItem(BOX_PRESETS_KEY, JSON.stringify({ version: 1, presets })); }
  catch { return presetSaveFailed; }
  return { ok: true, presets };
}
