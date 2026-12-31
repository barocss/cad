import type { BarocadFinishBrushDir, BarocadFinishMapping, BarocadMaterialDef, BarocadMaterialFinish } from '../types.js';
import { assertAllowedKvKeys, evalScalarExpr, parseColor, parseKvArgs } from './parseHelpers.js';

export type BarocadMaterialPreset = Readonly<Omit<BarocadMaterialDef, 'name'>>;

/**
 * Physically calibrated PBR material preset registry derived from measured optical data
 * and Apple Metal 3 studio-warm path-trace / realtime calibration.
 */
export const BAROCAD_MATERIAL_PRESETS = Object.freeze({
  // Metals
  titanium_satin: Object.freeze<BarocadMaterialPreset>({
    base: '#58554f',
    metalness: 0.84,
    roughness: 0.24,
    finish: 'brushed_metal',
    finishScale: 0.28,
    finishStrength: 0.48,
  }),
  stainless_brushed: Object.freeze<BarocadMaterialPreset>({
    base: '#b8b6b1',
    metalness: 0.86,
    roughness: 0.22,
    finish: 'brushed_metal',
    finishScale: 0.25,
    finishStrength: 0.45,
  }),
  aluminum_champagne: Object.freeze<BarocadMaterialPreset>({
    base: '#c4beb2',
    metalness: 0.76,
    roughness: 0.33,
    finish: 'bead_blasted',
    finishScale: 0.35,
    finishStrength: 0.28,
  }),
  aluminum_anodized_black: Object.freeze<BarocadMaterialPreset>({
    base: '#161618',
    metalness: 0.7,
    roughness: 0.32,
    finish: 'bead_blasted',
    finishScale: 0.35,
    finishStrength: 0.35,
  }),
  gunmetal_satin: Object.freeze<BarocadMaterialPreset>({
    base: '#454546',
    metalness: 0.72,
    roughness: 0.33,
    clearcoat: 0.12,
    finish: 'bead_blasted',
    finishScale: 0.35,
    finishStrength: 0.45,
  }),
  chrome_mirror: Object.freeze<BarocadMaterialPreset>({
    base: '#e4e6ea',
    metalness: 0.98,
    roughness: 0.05,
  }),
  brass_turned: Object.freeze<BarocadMaterialPreset>({
    base: '#a67f53',
    metalness: 0.88,
    roughness: 0.22,
    finish: 'turned',
    finishScale: 0.28,
    finishStrength: 0.55,
  }),
  brass_knurl: Object.freeze<BarocadMaterialPreset>({
    base: '#a67f53',
    metalness: 0.88,
    roughness: 0.22,
    finish: 'straight_knurl',
    finishScale: 1.4,
    finishStrength: 0.55,
  }),
  copper_turned: Object.freeze<BarocadMaterialPreset>({
    base: '#b87a52',
    metalness: 0.88,
    roughness: 0.21,
    finish: 'turned',
    finishScale: 0.28,
    finishStrength: 0.55,
  }),
  wire_mesh_steel: Object.freeze<BarocadMaterialPreset>({
    base: '#8c9096',
    metalness: 0.86,
    roughness: 0.26,
    finish: 'wire_mesh',
    finishScale: 1.8,
    finishStrength: 0.96,
  }),
  cast_iron: Object.freeze<BarocadMaterialPreset>({
    base: '#3a3d42',
    metalness: 0.78,
    roughness: 0.56,
    finish: 'cast_grain',
    finishScale: 1.1,
    finishStrength: 0.85,
  }),
  cast_aluminum: Object.freeze<BarocadMaterialPreset>({
    base: '#b8bcc2',
    metalness: 0.76,
    roughness: 0.42,
    finish: 'cast_grain',
    finishScale: 0.9,
    finishStrength: 0.6,
  }),
  // Organics, Composites & Ceramics
  walnut_oiled: Object.freeze<BarocadMaterialPreset>({
    base: '#381606',
    metalness: 0.0,
    roughness: 0.58,
    finish: 'wood_grain',
    finishScale: 1.5,
    finishStrength: 0.92,
  }),
  oak_natural: Object.freeze<BarocadMaterialPreset>({
    base: '#8c6239',
    metalness: 0.0,
    roughness: 0.6,
    finish: 'wood_grain',
    finishScale: 1.4,
    finishStrength: 0.85,
  }),
  carbon_twill_gloss: Object.freeze<BarocadMaterialPreset>({
    base: '#101215',
    metalness: 0.18,
    roughness: 0.12,
    clearcoat: 1.0,
    finish: 'carbon_weave',
    finishScale: 1.15,
    finishStrength: 0.95,
  }),
  leather_cognac: Object.freeze<BarocadMaterialPreset>({
    base: '#5a2a10',
    metalness: 0.0,
    roughness: 0.58,
    finish: 'leather_grain',
    finishScale: 0.42,
    finishStrength: 0.58,
  }),
  rubber_matte: Object.freeze<BarocadMaterialPreset>({
    base: '#080809',
    metalness: 0.0,
    roughness: 0.76,
    finish: 'bead_blasted',
    finishScale: 0.45,
    finishStrength: 0.38,
  }),
  ceramic_ivory: Object.freeze<BarocadMaterialPreset>({
    base: '#e8e4dc',
    metalness: 0.0,
    roughness: 0.04,
    clearcoat: 1.0,
  }),
  // Optics & Translucent
  borosilicate_glass: Object.freeze<BarocadMaterialPreset>({
    base: '#f7fcff',
    metalness: 0.0,
    roughness: 0.02,
    transmission: 0.98,
    ior: 1.48,
    opacity: 0.22,
    clearcoat: 1.0,
  }),
  sapphire_crystal: Object.freeze<BarocadMaterialPreset>({
    base: '#f6fbff',
    metalness: 0.0,
    roughness: 0.02,
    transmission: 0.98,
    ior: 1.77,
    opacity: 0.16,
    clearcoat: 1.0,
  }),
  acrylic_frosted: Object.freeze<BarocadMaterialPreset>({
    base: '#f4f1ea',
    metalness: 0.0,
    roughness: 0.3,
    transmission: 0.72,
    ior: 1.49,
    opacity: 0.68,
  }),
} as const);

export type BarocadMaterialPresetId = keyof typeof BAROCAD_MATERIAL_PRESETS;

export interface BarocadMaterialPresetFinish {
  readonly finish: Exclude<BarocadMaterialFinish, 'none'>;
  readonly finishScale?: number;
  readonly finishStrength?: number;
  readonly finishAxis?: readonly [number, number, number];
  readonly brushDir?: BarocadFinishBrushDir;
  readonly mapping?: BarocadFinishMapping;
}

/**
 * Single source of truth for material presets that implicitly inject a procedural
 * surface finish (bump/normal map), derived directly from {@link BAROCAD_MATERIAL_PRESETS}.
 */
export const BAROCAD_MATERIAL_PRESET_FINISHES: Readonly<
  Partial<Record<BarocadMaterialPresetId, BarocadMaterialPresetFinish>>
> = Object.freeze(
  Object.fromEntries(
    (Object.entries(BAROCAD_MATERIAL_PRESETS) as [BarocadMaterialPresetId, BarocadMaterialPreset][])
      .filter(([, p]) => p.finish !== undefined && p.finish !== 'none')
      .map(([id, p]) => [
        id,
        Object.freeze<BarocadMaterialPresetFinish>({
          finish: p.finish as Exclude<BarocadMaterialFinish, 'none'>,
          ...(p.finishScale !== undefined ? { finishScale: p.finishScale } : {}),
          ...(p.finishStrength !== undefined ? { finishStrength: p.finishStrength } : {}),
          ...(p.finishAxis !== undefined ? { finishAxis: p.finishAxis } : {}),
          ...(p.brushDir !== undefined ? { brushDir: p.brushDir } : {}),
          ...(p.mapping !== undefined ? { mapping: p.mapping } : {}),
        }),
      ]),
  ) as Partial<Record<BarocadMaterialPresetId, BarocadMaterialPresetFinish>>,
);

/**
 * Returns the implied procedural finish metadata for a material preset name
 * (case-insensitive), or `undefined` if the preset is unknown or finish-free.
 */
export function getMaterialPresetImpliedFinish(
  presetName: string,
): BarocadMaterialPresetFinish | undefined {
  const id = presetName.replace(/^["']|["']$/g, '').trim().toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(BAROCAD_MATERIAL_PRESET_FINISHES, id)) {
    return undefined;
  }
  return BAROCAD_MATERIAL_PRESET_FINISHES[id as BarocadMaterialPresetId];
}

const PRESET_LIST = Object.keys(BAROCAD_MATERIAL_PRESETS).join(', ');

const VALID_MATERIAL_KEYS: ReadonlySet<string> = new Set([
  'preset', 'base', 'color', 'metalness', 'metallic', 'roughness', 'opacity', 'clearcoat', 'clearcoat_roughness',
  'emissive', 'emissive_strength', 'finish', 'finish_scale', 'finish_strength', 'finish_axis',
  'brush_dir', 'mapping',
  'transmission', 'ior', 'film', 'alpha_cutout', 'open_area',
]);

const VALID_MATERIAL_FINISHES: ReadonlySet<string> = new Set([
  'none', 'carbon_weave', 'brushed_metal', 'cast_grain', 'knurled', 'leather_grain',
  'bead_blasted', 'straight_knurl', 'wire_mesh', 'wood_grain',
  'cast', 'sand-cast', 'machined', 'turned', 'brushed', 'blasted',
]);

export function parseBarocadMaterialDef(
  name: string,
  rest: string,
  env: Readonly<Record<string, number>>,
): BarocadMaterialDef {
  const kv = parseKvArgs(rest);
  assertAllowedKvKeys(kv, VALID_MATERIAL_KEYS, 'material');

  let preset: BarocadMaterialPreset | undefined;
  if (kv.preset !== undefined) {
    const presetId = kv.preset.replace(/^["']|["']$/g, '').trim().toLowerCase();
    if (!Object.prototype.hasOwnProperty.call(BAROCAD_MATERIAL_PRESETS, presetId)) {
      throw new Error(`Unknown material preset "${kv.preset}" (expected one of: ${PRESET_LIST})`);
    }
    preset = BAROCAD_MATERIAL_PRESETS[presetId as BarocadMaterialPresetId];
  }

  const baseRaw = kv.base ?? kv.color;
  if (baseRaw === undefined && !preset) {
    throw new Error(`material "${name}" requires base="#hex" or preset=<name>`);
  }
  const base = baseRaw !== undefined ? parseColor(baseRaw)! : preset!.base;

  const readOptRange = (raw: string | undefined, label: string, min: number, max: number): number | undefined => {
    if (raw === undefined) return undefined;
    const v = evalScalarExpr(raw, env, `material ${label}`);
    if (!Number.isFinite(v) || v < min || v > max) {
      throw new Error(`Invalid material ${label} "${raw}" (expected ${min}..${max})`);
    }
    return v;
  };

  const metalness = readOptRange(kv.metalness ?? kv.metallic, 'metalness', 0, 1) ?? preset?.metalness;
  const roughness = readOptRange(kv.roughness, 'roughness', 0.02, 1) ?? preset?.roughness;
  const opacity = readOptRange(kv.opacity, 'opacity', 0.05, 1) ?? preset?.opacity;
  const clearcoat = readOptRange(kv.clearcoat, 'clearcoat', 0, 1) ?? preset?.clearcoat;
  const clearcoatRoughness = readOptRange(kv.clearcoat_roughness, 'clearcoat_roughness', 0.02, 1) ?? preset?.clearcoatRoughness;
  const transmission = readOptRange(kv.transmission, 'transmission', 0, 1) ?? preset?.transmission;
  const ior = readOptRange(kv.ior, 'ior', 1.0, 3.0) ?? preset?.ior;
  const film = readOptRange(kv.film, 'film', 0, 1) ?? preset?.film;
  const emissive = kv.emissive !== undefined ? parseColor(kv.emissive) : preset?.emissive;
  const emissiveStrength = readOptRange(kv.emissive_strength, 'emissive_strength', 0, 20) ?? preset?.emissiveStrength;
  if (emissiveStrength !== undefined && emissive === undefined) {
    throw new Error(`material "${name}": emissive_strength requires emissive="#hex"`);
  }

  let explicitFinish: BarocadMaterialFinish | undefined;
  if (kv.finish !== undefined) {
    const cleanedFinish = kv.finish.replace(/^["']|["']$/g, '').trim().toLowerCase();
    if (!VALID_MATERIAL_FINISHES.has(cleanedFinish)) {
      throw new Error(`Invalid material finish "${kv.finish}" (expected ${Array.from(VALID_MATERIAL_FINISHES).join(', ')})`);
    }
    explicitFinish = cleanedFinish as BarocadMaterialFinish;
  }
  let explicitFinishScale: number | undefined;
  if (kv.finish_scale !== undefined) {
    const sc = evalScalarExpr(kv.finish_scale, env, 'material finish_scale');
    if (!Number.isFinite(sc) || sc <= 0) {
      throw new Error(`Invalid material finish_scale "${kv.finish_scale}" (expected finite > 0)`);
    }
    explicitFinishScale = sc;
  }
  const explicitFinishStrength = readOptRange(kv.finish_strength, 'finish_strength', 0, 1);
  let explicitFinishAxis: readonly [number, number, number] | undefined;
  if (kv.finish_axis !== undefined) {
    const axTok = kv.finish_axis.replace(/^["']|["']$/g, '').trim().toLowerCase();
    if (axTok === 'x') explicitFinishAxis = [1, 0, 0];
    else if (axTok === 'y') explicitFinishAxis = [0, 1, 0];
    else if (axTok === 'z') explicitFinishAxis = [0, 0, 1];
    else throw new Error(`Invalid material finish_axis "${kv.finish_axis}" (expected x | y | z)`);
  }
  let explicitBrushDir: BarocadFinishBrushDir | undefined;
  if (kv.brush_dir !== undefined) {
    const bdTok = kv.brush_dir.replace(/^["']|["']$/g, '').trim().toLowerCase();
    if (bdTok === 'u' || bdTok === 'v') explicitBrushDir = bdTok;
    else throw new Error(`Invalid material brush_dir "${kv.brush_dir}" (expected u | v)`);
  }
  let explicitMapping: BarocadFinishMapping | undefined;
  if (kv.mapping !== undefined) {
    const mapTok = kv.mapping.replace(/^["']|["']$/g, '').trim().toLowerCase();
    if (mapTok === 'radial' || mapTok === 'triplanar' || mapTok === 'axis') explicitMapping = mapTok;
    else throw new Error(`Invalid material mapping "${kv.mapping}" (expected triplanar | radial | axis)`);
  }

  const finishChanged = explicitFinish !== undefined && explicitFinish !== preset?.finish;
  const finish = explicitFinish ?? preset?.finish;
  if (
    (explicitFinishScale !== undefined
      || explicitFinishStrength !== undefined
      || explicitFinishAxis !== undefined
      || explicitBrushDir !== undefined
      || explicitMapping !== undefined)
    && (!finish || finish === 'none')
  ) {
    throw new Error(`material "${name}": finish_scale/finish_strength/finish_axis/brush_dir/mapping requires a non-"none" finish`);
  }
  const keepPresetFinishParams = Boolean(finish && finish !== 'none' && !finishChanged);
  const finishScale = explicitFinishScale ?? (keepPresetFinishParams ? preset?.finishScale : undefined);
  const finishStrength = explicitFinishStrength ?? (keepPresetFinishParams ? preset?.finishStrength : undefined);
  const finishAxis = explicitFinishAxis ?? (keepPresetFinishParams ? preset?.finishAxis : undefined);
  const brushDir = explicitBrushDir ?? (keepPresetFinishParams ? preset?.brushDir : undefined);
  const mapping = explicitMapping ?? (keepPresetFinishParams ? preset?.mapping : undefined);

  let alphaCutoff: number | undefined;
  if (kv.alpha_cutout !== undefined) {
    const rawCut = kv.alpha_cutout.replace(/^["']|["']$/g, '').trim().toLowerCase();
    if (rawCut === 'true') {
      alphaCutoff = 0.48;
    } else if (rawCut === 'false') {
      alphaCutoff = 0;
    } else {
      alphaCutoff = readOptRange(kv.alpha_cutout, 'alpha_cutout', 0, 0.85);
    }
  }
  if (kv.open_area !== undefined) {
    alphaCutoff = readOptRange(kv.open_area, 'open_area', 0, 0.85);
  }
  if (alphaCutoff !== undefined && alphaCutoff > 0 && finish !== 'wire_mesh') {
    throw new Error(`material "${name}": open_area/alpha_cutout > 0 requires finish=wire_mesh`);
  }

  return {
    name,
    base,
    ...(metalness !== undefined ? { metalness } : {}),
    ...(roughness !== undefined ? { roughness } : {}),
    ...(opacity !== undefined ? { opacity } : {}),
    ...(clearcoat !== undefined ? { clearcoat } : {}),
    ...(clearcoatRoughness !== undefined ? { clearcoatRoughness } : {}),
    ...(transmission !== undefined ? { transmission } : {}),
    ...(ior !== undefined ? { ior } : {}),
    ...(film !== undefined ? { film } : {}),
    ...(emissive !== undefined ? { emissive } : {}),
    ...(emissiveStrength !== undefined ? { emissiveStrength } : {}),
    ...(finish !== undefined ? { finish } : {}),
    ...(finishScale !== undefined ? { finishScale } : {}),
    ...(finishStrength !== undefined ? { finishStrength } : {}),
    ...(finishAxis !== undefined ? { finishAxis } : {}),
    ...(brushDir !== undefined ? { brushDir } : {}),
    ...(mapping !== undefined ? { mapping } : {}),
    ...(alphaCutoff !== undefined && alphaCutoff > 0 ? { alphaCutoff } : {}),
  };
}
