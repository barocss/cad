// Material, appearance, parameters, stock, frame section, and weld chat tool handlers.
import type { StudioDoc } from '../../doc/types';
import { loadPersonRows } from '../rows';
import { ROWS_NOT_FROM_PERSON } from '../../engine/rowFiles';
import type { RowKind } from '../../engine/rowDefinitions';
import { lookKeyChain, lookOf, withLook } from '../../app/bodies';
import { APPEARANCES, FINISH_KINDS, defaultRender, type Appearance, type AppearanceFinish, type FinishKind, type Hex } from '../../engine/render';
import { MATERIALS } from '../../library/materials';
import { rematchNames } from '../../engine/rematch';
import { editSections } from '../../frames/sections';
import { weldList, type WeldRecord } from '../../frames/welds';
import { beadOwnershipError, type BeadOwnership } from '../../frames/beadOwnership';
import { type ChatState, type Evaluate, type ToolOutcome, type CallOptions, json, accept, fail, strings, list, inRange } from '../toolKit';
import { isObj, isVec3 } from '../../util/guards';
import { isRefusal } from '../../engine/refusal';
import { addParameters, bindParameter, parameterUses, PARAMETER_CODES, removeParameter, renameParameter, withParameters, type Binding } from '../../engine/parameters';


/**
 * The person-row actions' first steps (set_stock, set_frame_stock, set_frame_sections; R3b): rows written by the agent
 * refused (rows rule b); something to do — a file, ids to remove, or the action's own setting (`other`) — else said.
 */
function rowsAsked(args: Record<string, unknown>, other: string | null): { remove: string[] } | { error: string } {
  if (args.rows !== undefined) return { error: ROWS_NOT_FROM_PERSON };
  const remove = strings(args.remove);
  if (args.file === undefined && (other === null || args[other] === undefined) && !remove.length) return { error: other ? `Give file, remove, ${other} or any of them.` : 'Give file, remove or both.' };
  return { remove };
}
/** The document with the person's file of rows loaded, when the call gives one (as it is, when not). */
const fileRows = (state: ChatState, args: Record<string, unknown>, kind: RowKind): { doc: StudioDoc } | { error: string } =>
  args.file === undefined ? { doc: state.doc } : loadPersonRows(state.doc, kind, args.file, undefined, state.rowFiles);
/** The rows less the named ids; an id the list does not have is refused with the list (O155). */
function removeRows<T extends { id: string }>(rows: readonly T[] | undefined, remove: readonly string[], code: string): { rows: T[] } | { error: string } {
  const was = rows ?? [], unknown = remove.filter(id => !was.some(r => r.id === id));
  if (unknown.length) return { error: `[${code}] no row ${unknown.map(x => `"${x}"`).join(', ')} to remove (rows: ${was.map(r => r.id).join(', ') || 'none'}).` };
  return { rows: was.filter(r => !remove.includes(r.id)) };
}


const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

function normalizeHexColor(raw: string): string | null {
  const t = raw.trim();
  if (!HEX_COLOR_RE.test(t)) return null;
  if (t.length === 4) {
    return `#${t[1]}${t[1]}${t[2]}${t[2]}${t[3]}${t[3]}`.toLowerCase();
  }
  return t.toLowerCase();
}

const DEFAULT_FINISH_SPEC: Readonly<Record<FinishKind, AppearanceFinish>> = {
  cast: { kind: 'cast', scale: 0.6, strength: 0.7 },
  'sand-cast': { kind: 'sand-cast', scale: 1.2, strength: 0.8 },
  machined: { kind: 'machined', scale: 0.4, strength: 0.6, axis: [1, 0, 0] },
  turned: { kind: 'turned', scale: 0.3, strength: 0.6, axis: [0, 0, 1] },
  brushed: { kind: 'brushed', scale: 0.15, strength: 0.7, axis: [1, 0, 0] },
  knurled: { kind: 'knurled', scale: 1.2, strength: 0.8, axis: [0, 0, 1] },
  blasted: { kind: 'blasted', scale: 0.2, strength: 0.7 },
  carbon_weave: { kind: 'carbon_weave', scale: 2.0, strength: 0.85 },
  brushed_metal: { kind: 'brushed_metal', scale: 0.32, strength: 0.72 },
  cast_grain: { kind: 'cast_grain', scale: 0.9, strength: 0.68 },
  leather_grain: { kind: 'leather_grain', scale: 0.54, strength: 0.52 },
  bead_blasted: { kind: 'bead_blasted', scale: 0.22, strength: 0.42 },
  straight_knurl: { kind: 'straight_knurl', scale: 0.95, strength: 0.78 },
  wire_mesh: { kind: 'wire_mesh', scale: 1.0, strength: 0.78 },
  wood_grain: { kind: 'wood_grain', scale: 0.8, strength: 0.75 },
};

function resolveAppearancePreset(raw: string): (typeof APPEARANCES)[number] | undefined {
  const key = raw.trim().toLowerCase();
  return APPEARANCES.find(a => a.id === key || a.id === `look-${key}` || a.label.toLowerCase() === key);
}

function parseFinishArg(raw: unknown): AppearanceFinish | null | { error: string } {
  if (raw === null || raw === '' || raw === 'none') return null;
  if (typeof raw === 'string') {
    const k = raw.trim().toLowerCase() as FinishKind;
    if ((FINISH_KINDS as readonly string[]).includes(k)) return { ...DEFAULT_FINISH_SPEC[k] };
    return { error: `[BAD_FINISH] "${raw}" is not a finish kind; use none or one of: ${FINISH_KINDS.join(', ')}.` };
  }
  if (isObj(raw) && typeof raw.kind === 'string') {
    const k = raw.kind.trim().toLowerCase() as FinishKind;
    if (!(FINISH_KINDS as readonly string[]).includes(k)) {
      return { error: `[BAD_FINISH] "${raw.kind}" is not a finish kind; use one of: ${FINISH_KINDS.join(', ')}.` };
    }
    const base = DEFAULT_FINISH_SPEC[k];
    const scale = raw.scale === undefined ? base.scale : Number(raw.scale);
    const strength = raw.strength === undefined ? base.strength : Number(raw.strength);
    if (!Number.isFinite(scale) || scale <= 0 || scale > 10) return { error: '[BAD_FINISH] finish.scale must be a number in (0, 10].' };
    if (!Number.isFinite(strength) || strength < 0 || strength > 1) return { error: '[BAD_FINISH] finish.strength must be a number in [0, 1].' };
    const axis = raw.axis !== undefined && isVec3(raw.axis) ? raw.axis as [number, number, number] : base.axis;
    return { kind: k, scale, strength, ...(axis ? { axis } : {}) };
  }
  return { error: `[BAD_FINISH] "finish" must be none, a finish kind (${FINISH_KINDS.join(', ')}), or {kind, scale?, strength?, axis?}.` };
}

export async function setMaterialTool(state: ChatState, args: Record<string, unknown>): Promise<ToolOutcome> {
  // (O73 + #1863 + #1879: a body's engineering material, display look on StudioDoc.bodies,
  // and Render PBR appearance on StudioDoc.render.appearances — works on base-part and placed-part bodies.)
  const hasMaterial = args.material !== undefined;
  const hasColor = args.color !== undefined;
  const hasOpacity = args.opacity !== undefined;
  const hasName = args.name !== undefined;
  const hasGroup = args.group !== undefined;
  const hasAppearance = args.appearance !== undefined;
  const hasMetallic = args.metallic !== undefined;
  const hasRoughness = args.roughness !== undefined;
  const hasClearcoat = args.clearcoat !== undefined;
  const hasFilm = args.film !== undefined;
  const hasFinish = args.finish !== undefined;
  const hasPbr = hasAppearance || hasMetallic || hasRoughness || hasClearcoat || hasFilm || hasFinish;

  if (!hasMaterial && !hasColor && !hasOpacity && !hasName && !hasGroup && !hasPbr) {
    return fail(state, '[MATERIAL_UNKNOWN] Pass "material", "color", "opacity", "name", "group", or Render PBR ("appearance", "metallic", "roughness", "clearcoat", "film", "finish").');
  }

  const patch: Record<string, unknown> = {};
  let materialId: string | undefined;
  if (hasMaterial) {
    const id = typeof args.material === 'string' ? args.material : '';
    if (!MATERIALS.some(m => m.id === id)) {
      return fail(state, `[MATERIAL_UNKNOWN] "${id}" is not a material here; materials: ${MATERIALS.map(m => m.id).join(', ')}.`);
    }
    materialId = id;
    patch.material = id;
  }

  let normalizedColor: string | null | undefined;
  if (hasColor) {
    if (args.color === null || args.color === '') {
      normalizedColor = null;
      patch.color = undefined;
    } else if (typeof args.color === 'string') {
      const hex = normalizeHexColor(args.color);
      if (!hex) return fail(state, `[BAD_COLOR] "${args.color}" is not a valid hex colour (use "#RRGGBB" such as "#d9534f", or null to reset).`);
      normalizedColor = hex;
      patch.color = hex;
    } else {
      return fail(state, '[BAD_COLOR] "color" must be a hex string such as "#d9534f" or null to reset.');
    }
  }

  const coerceFinite = (raw: unknown): number | undefined => {
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
    if (typeof raw === 'string' && raw.trim() !== '') {
      const n = Number(raw);
      if (Number.isFinite(n)) return n;
    }
    return undefined;
  };

  let normalizedOpacity: number | undefined;
  if (hasOpacity) {
    const numOpacity = coerceFinite(args.opacity);
    if (args.opacity === null) {
      normalizedOpacity = 1;
      patch.opacity = 1;
    } else if (numOpacity !== undefined && numOpacity >= 0.1 && numOpacity <= 1) {
      normalizedOpacity = numOpacity;
      patch.opacity = numOpacity;
    } else {
      return fail(state, '[BAD_OPACITY] "opacity" must be a number between 0.1 and 1.');
    }
  }

  let normalizedName: string | null | undefined;
  if (hasName) {
    if (args.name === null || args.name === '') {
      normalizedName = null;
      patch.name = undefined;
    } else if (typeof args.name === 'string') {
      normalizedName = args.name.trim().slice(0, 80);
      patch.name = normalizedName || undefined;
    } else {
      return fail(state, '[BAD_NAME] "name" must be a string or null to clear.');
    }
  }

  let normalizedGroup: string | null | undefined;
  if (hasGroup) {
    if (args.group === null || args.group === '') {
      normalizedGroup = null;
      patch.group = undefined;
    } else if (typeof args.group === 'string') {
      normalizedGroup = args.group.trim().slice(0, 60);
      patch.group = normalizedGroup || undefined;
    } else {
      return fail(state, '[BAD_GROUP] "group" must be a string or null to ungroup.');
    }
  }

  let appearancePreset: (typeof APPEARANCES)[number] | null | undefined;
  if (hasAppearance) {
    if (args.appearance === null || args.appearance === '') {
      appearancePreset = null;
    } else if (typeof args.appearance === 'string') {
      const preset = resolveAppearancePreset(args.appearance);
      if (!preset) {
        return fail(state, `[BAD_APPEARANCE] "${args.appearance}" is not a render appearance preset; presets: ${APPEARANCES.map(a => a.id).join(', ')}.`);
      }
      appearancePreset = preset;
      if (!hasColor) patch.color = preset.appearance.color;
    } else {
      return fail(state, `[BAD_APPEARANCE] "appearance" must be a preset id (${APPEARANCES.map(a => a.id).join(', ')}) or null to reset.`);
    }
  }

  const parseUnit = (raw: unknown, field: string): number | null | undefined | { error: string } => {
    if (raw === undefined) return undefined;
    if (raw === null) return null;
    const n = coerceFinite(raw);
    if (n !== undefined && n >= 0 && n <= 1) return n;
    return { error: `[BAD_PBR] "${field}" must be a number between 0 and 1.` };
  };
  const metallicVal = parseUnit(args.metallic, 'metallic');
  if (isObj(metallicVal) && 'error' in metallicVal) return fail(state, metallicVal.error);
  const roughnessVal = parseUnit(args.roughness, 'roughness');
  if (isObj(roughnessVal) && 'error' in roughnessVal) return fail(state, roughnessVal.error);
  const clearcoatVal = parseUnit(args.clearcoat, 'clearcoat');
  if (isObj(clearcoatVal) && 'error' in clearcoatVal) return fail(state, clearcoatVal.error);
  const filmVal = parseUnit(args.film, 'film');
  if (isObj(filmVal) && 'error' in filmVal) return fail(state, filmVal.error);

  let finishVal: AppearanceFinish | null | undefined;
  if (hasFinish) {
    const parsed = parseFinishArg(args.finish);
    if (parsed && 'error' in parsed) return fail(state, parsed.error);
    finishVal = parsed;
  }

  const keys = strings(args.bodies);
  const matchesBody = (b: ChatState['bodies'][number], k: string) =>
    b.key === k || (b.ref !== undefined && `n${b.ref.node}` === k);
  const picked = keys.length
    ? state.bodies.filter(b => keys.some(k => matchesBody(b, k)))
    : state.bodies;
  const unmatched = keys.filter(k => !state.bodies.some(b => matchesBody(b, k)));
  if (!picked.length || unmatched.length) {
    return fail(state, `No body ${unmatched.join(', ') || 'to set'} (bodies: ${state.bodies.map(b => b.key).join(', ') || 'none'}).`);
  }

  let doc = state.doc;
  if (Object.keys(patch).length > 0) {
    for (const b of picked) doc = withLook(doc, b, patch);
  }

  // Update Render PBR appearances (doc.render.appearances) when PBR fields are given,
  // or keep existing explicit Render appearances in sync when color/opacity changes.
  const clearOnly = appearancePreset === null && !hasMetallic && !hasRoughness && !hasClearcoat && !hasFilm && !hasFinish;
  const needsRenderUpdate = hasPbr || ((hasColor || hasOpacity) && picked.some(b => {
    const chain = lookKeyChain(doc.nodes, b);
    return !!(doc.render?.appearances?.[b.key] || chain.some(k => !!doc.render?.appearances?.[k]));
  }));
  if (needsRenderUpdate) {
    const baseRender = doc.render ?? defaultRender();
    const nextAppearances: Record<string, Appearance> = { ...baseRender.appearances };
    for (const b of picked) {
      const chain = lookKeyChain(doc.nodes, b);
      const targetKey = chain[0];
      if (clearOnly) {
        delete nextAppearances[b.key];
        delete nextAppearances[targetKey];
        // If a forked sibling still inherits an ancestor Render appearance, pin this branch back
        // to the default appearance without wiping the shared ancestor key for its siblings.
        const hasAncestorAppearance = chain.length > 1 && chain.slice(1).some(k => !!nextAppearances[k]);
        if (hasAncestorAppearance) nextAppearances[targetKey] = { ...baseRender.defaultAppearance };
        continue;
      }
      const existingRender = nextAppearances[b.key] ?? chain.map(k => nextAppearances[k]).find((a): a is Appearance => !!a);
      const existingDesignColor = lookOf(doc, b).color;
      const start: Appearance = appearancePreset
        ? { ...appearancePreset.appearance }
        : existingRender
          ? { ...existingRender }
          : {
              ...baseRender.defaultAppearance,
              ...(existingDesignColor ? { color: existingDesignColor as Hex } : {}),
            };
      if (typeof normalizedColor === 'string') start.color = normalizedColor as Hex;
      else if (normalizedColor === null && !appearancePreset) start.color = baseRender.defaultAppearance.color;
      if (normalizedOpacity !== undefined) start.opacity = normalizedOpacity;
      if (metallicVal !== undefined) start.metallic = metallicVal === null ? baseRender.defaultAppearance.metallic : metallicVal;
      if (roughnessVal !== undefined) start.roughness = roughnessVal === null ? baseRender.defaultAppearance.roughness : roughnessVal;
      if (clearcoatVal !== undefined) {
        if (clearcoatVal !== null && clearcoatVal > 0) start.clearcoat = clearcoatVal;
        else delete start.clearcoat;
      }
      if (filmVal !== undefined) {
        if (filmVal !== null && filmVal > 0) start.film = filmVal;
        else delete start.film;
      }
      if (finishVal !== undefined) {
        if (finishVal === null) delete start.finish;
        else start.finish = finishVal;
      }
      // Store under the fork-safe lineage key (ownLookKey) so downstream linear Booleans preserve
      // Render PBR while forked siblings (e.g. Subtract + Intersect from the same solid) stay independent.
      nextAppearances[targetKey] = start;
      if (b.key !== targetKey) delete nextAppearances[b.key];
    }
    doc = { ...doc, render: { ...baseRender, appearances: nextAppearances } };
  }

  const bodyKeys = picked.map(b => b.key);
  const parts: string[] = [];
  if (materialId !== undefined) parts.push(materialId);
  if (appearancePreset) parts.push(appearancePreset.id);
  else if (appearancePreset === null) parts.push('reset appearance');
  if (normalizedColor !== undefined) parts.push(normalizedColor ?? 'default color');
  if (normalizedOpacity !== undefined) parts.push(`opacity ${normalizedOpacity}`);
  if (metallicVal !== undefined) parts.push(`metallic ${metallicVal}`);
  if (roughnessVal !== undefined) parts.push(`roughness ${roughnessVal}`);
  if (clearcoatVal !== undefined) parts.push(`clearcoat ${clearcoatVal}`);
  if (filmVal !== undefined) parts.push(`film ${filmVal}`);
  if (finishVal !== undefined) parts.push(finishVal ? `finish ${finishVal.kind}` : 'no finish');
  if (normalizedName !== undefined) parts.push(normalizedName ? `"${normalizedName}"` : 'cleared name');
  if (normalizedGroup !== undefined) parts.push(normalizedGroup ? `group "${normalizedGroup}"` : 'ungrouped');
  return {
    state: { ...state, doc },
    content: json({
      ok: true,
      bodies: bodyKeys,
      ...(materialId !== undefined ? { material: materialId } : {}),
      ...(appearancePreset !== undefined ? { appearance: appearancePreset ? appearancePreset.id : null } : {}),
      ...(normalizedColor !== undefined ? { color: normalizedColor } : {}),
      ...(normalizedOpacity !== undefined ? { opacity: normalizedOpacity } : {}),
      ...(metallicVal !== undefined ? { metallic: metallicVal } : {}),
      ...(roughnessVal !== undefined ? { roughness: roughnessVal } : {}),
      ...(clearcoatVal !== undefined ? { clearcoat: clearcoatVal } : {}),
      ...(filmVal !== undefined ? { film: filmVal } : {}),
      ...(finishVal !== undefined ? { finish: finishVal ? finishVal.kind : null } : {}),
      ...(normalizedName !== undefined ? { name: normalizedName } : {}),
      ...(normalizedGroup !== undefined ? { group: normalizedGroup } : {}),
    }),
    isError: false,
    changed: true,
    summary: `${bodyKeys.join(', ')}: ${parts.join(', ')}`,
  };
}
export async function loadRowsTool(state: ChatState, args: Record<string, unknown>, evaluate: Evaluate, options: CallOptions): Promise<ToolOutcome> {
  const loaded = loadPersonRows(state.doc, args.kind, args.file, args.feature, state.rowFiles);
  return 'error' in loaded ? fail(state, loaded.error) : accept(state, loaded.doc, evaluate, options, `Loaded ${loaded.rows} ${String(args.kind)} rows`, { source: loaded.source });
}
export async function setStockTool(state: ChatState, args: Record<string, unknown>, evaluate: Evaluate, options: CallOptions): Promise<ToolOutcome> {
  const asked = rowsAsked(args, 'allowance');
  if ('error' in asked) return fail(state, asked.error);
  const { remove } = asked;
  if (args.allowance !== undefined && !inRange(args.allowance, 0, 100)) return fail(state, '[STOCK_ALLOWANCE] allowance is mm a face, 0 to 100.');
  const loaded = fileRows(state, args, 'stock');
  if ('error' in loaded) return fail(state, loaded.error);
  // (O155: rows merge by id (O150), so a row leaves only by name; an id not on the list is refused, listing the list.)
  const kept = removeRows(loaded.doc.machining?.stock, remove, 'STOCK_ROW_UNKNOWN');
  if ('error' in kept) return fail(state, kept.error);
  const machining = { ...loaded.doc.machining, version: 1 as const, ...(remove.length ? { stock: kept.rows } : {}), ...(args.allowance !== undefined ? { allowance: args.allowance as number } : {}) };
  const doc = args.allowance === undefined && !remove.length ? loaded.doc : { ...loaded.doc, machining };
  return accept(state, doc, evaluate, options, 'Stock and machining allowance');
}
export async function setCastingTool(state: ChatState, args: Record<string, unknown>): Promise<ToolOutcome> {
  // (IM8b, O108: the casting pattern's — the faces machined after casting, by name, and the user's own allowance and shrinkage.)
  const machined = args.machined, allowance = args.allowance, shrink = args.shrink, gate = args.gate;
  if (machined === undefined && allowance === undefined && shrink === undefined && gate === undefined) return fail(state, 'Give machined, allowance, shrink, gate or any of them.');
  if (gate !== undefined && !isVec3(gate)) return fail(state, '[CASTING_GATE] gate is a point [x, y, z] (mm) on the part, where the metal comes in.');
  if (machined !== undefined && !(Array.isArray(machined) && machined.every(x => typeof x === 'string' && x))) return fail(state, '[CASTING_FACE] machined is a list of face names ("n1.top").');
  const faces = new Set(state.bodies.flatMap(b => b.mesh.faces.map(f => f.name))), missing = ((machined ?? []) as string[]).filter(n => !faces.has(n));
  if (missing.length) return fail(state, `[CASTING_FACE] not a face of the part: ${missing.join(', ')}. Use the names from the last result or query.summary.`);
  if (allowance !== undefined && !inRange(allowance, 0, 100)) return fail(state, `[CASTING_ALLOWANCE] allowance is mm a machined face, 0 to 100: ${JSON.stringify(allowance)}.`);
  if (shrink !== undefined && !inRange(shrink, 0, 0.1)) return fail(state, `[CASTING_SHRINK] shrink is a ratio (mm/mm), 0 to 0.1 (0.013 is 1.3 %): ${JSON.stringify(shrink)}.`);
  const was = state.doc.casting ?? { version: 1 as const }, casting = { ...was, version: 1 as const, ...(machined !== undefined ? { machined: [...new Set(machined as string[])] } : {}), ...(allowance !== undefined ? { machiningAllowance: allowance as number } : {}), ...(shrink !== undefined ? { shrink: shrink as number } : {}), ...(gate !== undefined ? { gate: [...(gate as number[])] as [number, number, number] } : {}) };
  const doc = { ...state.doc, casting };
  return { state: { ...state, doc }, content: json({ ok: true, machined: casting.machined ?? [], allowance: casting.machiningAllowance ?? null, shrink: casting.shrink ?? null, gate: casting.gate ?? null }), isError: false, changed: true, summary: `casting: ${casting.machined?.length ?? 0} machined face${casting.machined?.length === 1 ? '' : 's'}` };
}
/**
 * O21: the part's named parameters, all or nothing — added, given values, renamed, bound to a feature's value, removed
 * (engine/parameters.ts, in that order) — then evaluated: a value that does not build is refused, the part unchanged.
 */
export async function setParametersTool(state: ChatState, args: Record<string, unknown>, evaluate: Evaluate, options: CallOptions): Promise<ToolOutcome> {
  const { add, set, rename, bind, remove } = args;
  if (add === undefined && set === undefined && rename === undefined && bind === undefined && remove === undefined) return fail(state, 'Give add, set, rename, bind, remove or any of them.');
  const numbers = (v: unknown): v is Record<string, number> => isObj(v) && Object.values(v).every(x => typeof x === 'number');
  if ((add !== undefined && !numbers(add)) || (set !== undefined && !numbers(set))) return fail(state, '[VALUE] add and set are {name: value} with numbers.');
  if (rename !== undefined && !(isObj(rename) && Object.values(rename).every(x => typeof x === 'string'))) return fail(state, '[VALUE] rename is {from: to}.');
  if (remove !== undefined && !(Array.isArray(remove) && remove.every(x => typeof x === 'string'))) return fail(state, '[VALUE] remove is a list of names.');
  if (bind !== undefined && !(Array.isArray(bind) && bind.every(b => isObj(b) && (typeof b.feature === 'number' || typeof b.feature === 'string') && typeof b.value === 'string' && typeof b.parameter === 'string'))) return fail(state, '[VALUE] bind is [{feature: index or id, value: the value\'s key as edit_feature names it, parameter}].');
  let doc = state.doc;
  try {
    if (add) doc = addParameters(doc, add as Record<string, number>);
    if (set) doc = withParameters(doc, set as Record<string, number>);
    for (const [from, to] of Object.entries((rename ?? {}) as Record<string, string>)) doc = renameParameter(doc, from, to);
    for (const b of (bind ?? []) as Binding[]) doc = bindParameter(doc, b);
    for (const name of (remove ?? []) as string[]) doc = removeParameter(doc, name);
  } catch (e) { if (isRefusal(e, ...PARAMETER_CODES)) return fail(state, e.message, { kept: 'the part is unchanged' }); throw e; }
  const parameters = Object.entries(doc.parameters).map(([name, value]) => ({ name, value, uses: parameterUses(doc.nodes, name) }));
  let candidate = doc;
  let extra: Record<string, unknown> = { parameters };
  let refresh = false;
  if (set || bind) {
    const rm = await rematchNames(state.doc, doc, d => evaluate(d));
    if ('error' in rm) return fail(state, rm.error, { kept: 'the part is unchanged' });
    candidate = rm.doc;
    refresh = true;
    if (rm.changes.length) {
      extra = {
        ...extra,
        rematched: rm.changes.map(c => ({ feature: c.node, was: c.from, now: c.to })),
        note_rematched: 'these stored names were updated from topology lineage or geometry after the parameter change; check them',
      };
    }
  }
  return accept(state, candidate, evaluate, options, `parameters: ${[add && `${Object.keys(add).length} added`, set && `${Object.keys(set).length} set`, rename && `${Object.keys(rename).length} renamed`, bind && `${(bind as unknown[]).length} bound`, remove && `${(remove as unknown[]).length} removed`].filter(Boolean).join(', ')}`, extra, refresh);
}
export async function setFrameStockTool(state: ChatState, args: Record<string, unknown>, evaluate: Evaluate, options: CallOptions): Promise<ToolOutcome> {
  const asked = rowsAsked(args, 'kerf');
  if ('error' in asked) return fail(state, asked.error);
  const { remove } = asked;
  if (args.kerf !== undefined && !inRange(args.kerf, 0, 20)) return fail(state, '[FRAME_KERF] kerf is mm, 0 to 20.');
  const loaded = fileRows(state, args, 'frame-stock');
  if ('error' in loaded) return fail(state, loaded.error);
  const kept = removeRows(loaded.doc.frames?.stock, remove, 'FRAME_STOCK_UNKNOWN');
  if ('error' in kept) return fail(state, kept.error);
  const frames = { ...loaded.doc.frames, version: 1 as const, ...(remove.length ? { stock: kept.rows } : {}), ...(args.kerf !== undefined ? { kerf: args.kerf as number } : {}) };
  const doc = args.kerf === undefined && !remove.length ? loaded.doc : { ...loaded.doc, frames };
  return accept(state, doc, evaluate, options, 'Frame stock and saw kerf');
}
export async function setFrameSectionsTool(state: ChatState, args: Record<string, unknown>, evaluate: Evaluate, options: CallOptions): Promise<ToolOutcome> {
  const asked = rowsAsked(args, null);
  if ('error' in asked) return fail(state, asked.error);
  const { remove } = asked;
  const loaded = fileRows(state, args, 'sections');
  if ('error' in loaded) return fail(state, loaded.error);
  const result = editSections(loaded.doc, [], remove);
  if ('error' in result) return fail(state, result.error);
  // (FRc, O117: the report names the rows the file added or replaced, and the ids removed.)
  const was = new Map((state.doc.frames?.sections ?? []).map(r => [r.id, r])), now = result.doc.frames?.sections ?? [];
  const added = now.filter(r => !was.has(r.id)).map(r => r.id), replaced = now.filter(r => was.has(r.id) && was.get(r.id) !== r).map(r => r.id);
  return accept(state, result.doc, evaluate, options, `section library: ${[added.length ? `added ${added.join(', ')}` : '', replaced.length ? `changed ${replaced.join(', ')}` : '', result.removed.length ? `removed ${result.removed.join(', ')}` : ''].filter(Boolean).join('; ')}`,
    { added, replaced, removed: result.removed, rows: now.map(x => ({ id: x.id, ...(x.name ? { name: x.name } : {}), section: x.section, ...(x.source ? { source: x.source } : { estimate: true }) })) });
}
export async function setWeldsTool(state: ChatState, args: Record<string, unknown>, evaluate: Evaluate, options: CallOptions): Promise<ToolOutcome> {
  // (FRd1, O118: the person's welds by joint — kind, size, all round, notes — over the rule's; a joint the part does not have refused, listing them.)
  const given = Array.isArray(args.welds) ? args.welds : [], remove = strings(args.remove);
  const policyEdit = Object.hasOwn(args, 'beadOwnership');
  if (!given.length && !remove.length && !policyEdit) return fail(state, 'Give welds, remove or beadOwnership.');
  if (policyEdit && args.beadOwnership === undefined) return fail(state, '[BEAD_SHARED_CONTEXT] frames.beadOwnership: expected {version:1, policy:"equal-length"} or null to remove it');
  const ownershipError = args.beadOwnership === null ? null : beadOwnershipError(args.beadOwnership);
  if (ownershipError) return fail(state, ownershipError);
  const joints = weldList(state.doc, state.bodies).joints, ids = new Set(joints.map(j => j.id)), was = state.doc.frames?.welds ?? [];
  if (!joints.length && (given.length || remove.length)) return fail(state, '[WELD_NO_JOINTS] the part has no weld joints: frame members meeting at a corner, a butt or a face.');
  const good: WeldRecord[] = [];
  for (const [k, w] of given.entries()) {
    const o = (isObj(w) ? w : {}) as Record<string, unknown>, joint = typeof o.joint === 'string' ? o.joint : '';
    if (!ids.has(joint)) return fail(state, `[WELD_JOINT_UNKNOWN] weld ${k}: no joint "${joint}" (joints: ${[...ids].join(', ')}). Use weld_list's ids.`);
    const extra = Object.keys(o).find(x => !['joint', 'kind', 'size', 'allRound', 'inner', 'notes'].includes(x));
    if (extra) return fail(state, `[WELD_FIELD] weld ${k} (${joint}): no field "${extra}" (joint, kind, size, allRound, inner, notes).`);
    if (o.inner !== undefined && typeof o.inner !== 'boolean') return fail(state, `[WELD_FIELD] weld ${k} (${joint}): inner (whether the end's inner loop, a tube's bore, is welded) is true or false.`);
    if (o.kind !== undefined && o.kind !== 'fillet' && o.kind !== 'butt') return fail(state, `[WELD_FIELD] weld ${k} (${joint}): kind is fillet or butt.`);
    if (o.size !== undefined && !inRange(o.size, 0, 50, true)) return fail(state, `[WELD_FIELD] weld ${k} (${joint}): size is mm, above 0 and below 50.`);
    if (o.allRound !== undefined && typeof o.allRound !== 'boolean') return fail(state, `[WELD_FIELD] weld ${k} (${joint}): allRound is true or false.`);
    if (o.notes !== undefined && typeof o.notes !== 'string') return fail(state, `[WELD_FIELD] weld ${k} (${joint}): notes is text.`);
    good.push({ joint, ...(o.kind ? { kind: o.kind as WeldRecord['kind'] } : {}), ...(o.size !== undefined ? { size: o.size as number } : {}), ...(o.allRound !== undefined ? { allRound: o.allRound as boolean } : {}), ...(o.inner !== undefined ? { inner: o.inner as boolean } : {}), ...(typeof o.notes === 'string' && o.notes.trim() ? { notes: o.notes.trim() } : {}) });
  }
  if (new Set(good.map(r => r.joint)).size !== good.length) return fail(state, '[WELD_FIELD] two welds for one joint.');
  const welds = [...was.filter(r => !remove.includes(r.joint) && !good.some(g => g.joint === r.joint)), ...good];
  const frames = { version: 1 as const, ...state.doc.frames, ...(given.length || remove.length ? { welds } : {}) };
  if (policyEdit) {
    if (args.beadOwnership === null) delete frames.beadOwnership;
    else if (args.beadOwnership !== undefined) frames.beadOwnership = args.beadOwnership as BeadOwnership;
  }
  const doc = { ...state.doc, frames };
  // (FRk2: a record is a bead — the part built again, so the bodies and the weld list show the beads, or why not.)
  return accept(state, doc, evaluate, options, `welds: ${good.length} set${remove.length ? `, ${remove.length} removed` : ''}${policyEdit ? ', ownership policy edited' : ''}`, { set: good.map(r => r.joint), removed: remove.filter(id => was.some(r => r.joint === id)), welds: welds.length, beadOwnership: frames.beadOwnership ?? null });
}
