import type { StudioDoc } from '@barocss/cad-model/doc';
import type {
  BarocadAnchorSpec,
  BarocadCalloutSide,
  BarocadParam,
  BarocadRenderCamera,
  BarocadRenderFloorMode,
  BarocadRenderIsolateSpec,
  BarocadRenderSectionSpec,
  BarocadTourCalloutSpec,
  BarocadTourCameraSpec,
  BarocadTourSpec,
  BarocadTourStepSpec,
} from '../types.js';
import { evaluateBarocadExprDetailed, UNIT_SPECS } from '../expr.js';
import { resolvePointRefOrVec3, type AnchorLookupScope } from './anchorHelpers.js';
import {
  assertAllowedKvKeys,
  evalAngleExpr,
  evalLengthExpr,
  evalScalarExpr,
  parseColor,
  parseKvArgs,
  parseStrictBool,
  parseVec3,
} from './parseHelpers.js';
import { parseStatement, statementKvToStrings, valueExprToRaw } from '../parser/parse.js';
import {
  VALID_RENDER_CAMERAS,
  type BodyRecord,
  type SourceLine,
  type TourBlock,
} from './types.js';
import { fmtNum, fmtVec3 } from '../decompiler/transformFolding.js';

const VALID_TOUR_VIEW_KEYS: ReadonlySet<string> = new Set(['zoom', 'fov']);
const VALID_TOUR_CAMERA_KEYS: ReadonlySet<string> = new Set(['az', 'el', 'pos', 'target', 'fov', 'zoom']);
const VALID_TOUR_SECTION_KEYS: ReadonlySet<string> = new Set(['offset', 'flip', 'outline', 'outline_width']);
const VALID_TOUR_ISOLATE_KEYS: ReadonlySet<string> = new Set(['ghost_opacity']);
const VALID_TOUR_CALLOUT_KEYS: ReadonlySet<string> = new Set(['at', 'offset', 'side', 'color']);
const VALID_CALLOUT_SIDES: ReadonlySet<BarocadCalloutSide> = new Set(['left', 'right', 'top', 'bottom']);
const VALID_FLOOR_MODES: ReadonlySet<BarocadRenderFloorMode> = new Set(['solid', 'dots', 'none']);

function escapeQuoted(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function splitLeadingQuoted(raw: string): { text: string; rest: string } | null {
  const s = raw.trim();
  if (s.length < 2 || (s[0] !== '"' && s[0] !== "'")) return null;
  const quote = s[0];
  let out = '';
  for (let i = 1; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\' && i + 1 < s.length) {
      out += s[++i];
      continue;
    }
    if (ch === quote) {
      return { text: out, rest: s.slice(i + 1).trim() };
    }
    out += ch;
  }
  return null;
}

function matchesBodyOrPart(target: string, bodyIds: readonly string[], partSet: ReadonlySet<string>): boolean {
  if (partSet.has(target)) return true;
  return bodyIds.some((id) => id === target || id.startsWith(`${target}.`) || id.startsWith(`${target}_`));
}

function parseStepCamera(
  key: 'view' | 'camera',
  rawRest: string,
  env: Readonly<Record<string, number>>,
  anchorScope: AnchorLookupScope | undefined,
  lineNo: number,
): BarocadTourCameraSpec {
  const trimmed = rawRest.trim();
  if (!trimmed) throw new Error(`tour step ${key} requires a view preset or az=/el=/pos= options`);

  const stmt = parseStatement(`${key} ${trimmed}`, lineNo);
  if (stmt.hasBlockColon || stmt.hasTopLevelComma) {
    throw new Error(`Invalid tour step ${key} "${trimmed}"`);
  }
  const kv = statementKvToStrings(stmt);
  let view: BarocadRenderCamera | undefined;

  if (key === 'view') {
    if (stmt.positional.length !== 1) throw new Error(`Invalid tour step view "${trimmed}"`);
    const rawPreset = stmt.positional[0].kind === 'string' ? stmt.positional[0].value : valueExprToRaw(stmt.positional[0]);
    const cand = rawPreset.trim().toLowerCase() as BarocadRenderCamera;
    if (!VALID_RENDER_CAMERAS.has(cand)) {
      throw new Error(`Unknown tour step view "${rawPreset}" (expected iso | front | back | left | right | top | bottom | side | hero-low)`);
    }
    view = cand;
    assertAllowedKvKeys(kv, VALID_TOUR_VIEW_KEYS, 'tour step view');
    return buildValidatedCameraSpec(view, kv, env, anchorScope);
  }

  if (stmt.positional.length > 1) {
    throw new Error(`Unexpected token "${valueExprToRaw(stmt.positional[1])}" in tour step camera`);
  }
  if (stmt.positional.length === 1) {
    const rawPreset = stmt.positional[0].kind === 'string' ? stmt.positional[0].value : valueExprToRaw(stmt.positional[0]);
    const cand = rawPreset.trim().toLowerCase() as BarocadRenderCamera;
    if (!VALID_RENDER_CAMERAS.has(cand)) {
      throw new Error(`Unknown tour step camera preset "${rawPreset}" (expected iso | front | back | left | right | top | bottom | side | hero-low, or az=<deg> el=<deg>)`);
    }
    view = cand;
  }
  assertAllowedKvKeys(kv, VALID_TOUR_CAMERA_KEYS, 'tour step camera');
  if (!view && kv.az === undefined && kv.el === undefined && kv.pos === undefined) {
    throw new Error('tour step camera requires a preset name, az=/el=, or pos=');
  }
  return buildValidatedCameraSpec(view, kv, env, anchorScope);
}

function buildValidatedCameraSpec(
  view: BarocadRenderCamera | undefined,
  kv: Record<string, string>,
  env: Readonly<Record<string, number>>,
  anchorScope: AnchorLookupScope | undefined,
): BarocadTourCameraSpec {
  let az: number | undefined;
  let el: number | undefined;
  let pos: readonly [number, number, number] | undefined;
  let target: readonly [number, number, number] | undefined;
  let fov: number | undefined;
  let zoom: number | undefined;

  if (kv.az !== undefined) {
    const v = evalAngleExpr(kv.az, env, 'tour camera az');
    if (!Number.isFinite(v) || v < -360 || v > 360) {
      throw new Error(`Invalid tour camera az "${kv.az}" (expected -360..360 deg)`);
    }
    az = v;
  }
  if (kv.el !== undefined) {
    const v = evalAngleExpr(kv.el, env, 'tour camera el');
    if (!Number.isFinite(v) || v < -89 || v > 89) {
      throw new Error(`Invalid tour camera el "${kv.el}" (expected -89..89 deg)`);
    }
    el = v;
  }
  if (kv.pos !== undefined) {
    pos = resolvePointRefOrVec3(kv.pos, env, [0, 0, 0], 'length', 'tour camera pos', anchorScope);
  }
  if (kv.target !== undefined) {
    target = resolvePointRefOrVec3(kv.target, env, [0, 0, 0], 'length', 'tour camera target', anchorScope);
  }
  if (kv.fov !== undefined) {
    const v = evalAngleExpr(kv.fov, env, 'tour camera fov');
    if (!Number.isFinite(v) || v < 10 || v > 120) {
      throw new Error(`Invalid tour camera fov "${kv.fov}" (expected 10..120)`);
    }
    fov = v;
  }
  if (kv.zoom !== undefined) {
    const v = evalScalarExpr(kv.zoom, env, 'tour camera zoom');
    if (!Number.isFinite(v) || v < 0.25 || v > 4) {
      throw new Error(`Invalid tour camera zoom "${kv.zoom}" (expected 0.25..4)`);
    }
    zoom = v;
  }
  return {
    ...(view ? { view } : {}),
    ...(az !== undefined ? { az } : {}),
    ...(el !== undefined ? { el } : {}),
    ...(pos ? { pos } : {}),
    ...(target ? { target } : {}),
    ...(fov !== undefined ? { fov } : {}),
    ...(zoom !== undefined ? { zoom } : {}),
  };
}

function parseStepSection(
  rawRest: string,
  env: Readonly<Record<string, number>>,
  lineNo: number,
): BarocadRenderSectionSpec | 'none' {
  const trimmed = rawRest.trim();
  if (trimmed.toLowerCase() === 'none') return 'none';
  const stmt = parseStatement(`section ${trimmed}`, lineNo);
  if (stmt.hasBlockColon || stmt.hasTopLevelComma || stmt.positional.length !== 1) {
    throw new Error(`Invalid tour step section "${trimmed}" (expected section <x|y|z> offset=<mm> | none)`);
  }
  const rawAxis = valueExprToRaw(stmt.positional[0]);
  const axis = rawAxis.toLowerCase() as 'x' | 'y' | 'z';
  if (axis !== 'x' && axis !== 'y' && axis !== 'z') {
    throw new Error(`Invalid tour step section axis "${rawAxis}" (expected x | y | z | none)`);
  }
  const kv = statementKvToStrings(stmt);
  assertAllowedKvKeys(kv, VALID_TOUR_SECTION_KEYS, 'tour step section');
  if (kv.offset === undefined) throw new Error('tour step section requires offset=<mm>');
  const offset = evalLengthExpr(kv.offset, env, 'tour step section offset');
  if (!Number.isFinite(offset)) throw new Error(`Invalid tour step section offset "${kv.offset}"`);
  const flip = kv.flip !== undefined ? parseStrictBool(kv.flip, 'tour step section flip', false) : undefined;
  let outline: string | undefined;
  if (kv.outline !== undefined) {
    outline = parseColor(kv.outline.replace(/^["']|["']$/g, '').trim());
    if (!outline) throw new Error(`Invalid tour step section outline "${kv.outline}" (expected #hex)`);
  }
  let outlineWidth: number | undefined;
  if (kv.outline_width !== undefined) {
    const ow = evalScalarExpr(kv.outline_width, env, 'tour step section outline_width');
    if (!Number.isFinite(ow) || ow < 0.5 || ow > 8) {
      throw new Error(`Invalid tour step section outline_width "${kv.outline_width}" (expected 0.5..8)`);
    }
    outlineWidth = ow;
  }
  return {
    axis,
    offset,
    ...(flip ? { flip: true } : {}),
    ...(outline ? { outline } : {}),
    ...(outlineWidth !== undefined ? { outlineWidth } : {}),
  };
}

function parseStepIsolate(
  rawRest: string,
  env: Readonly<Record<string, number>>,
  bodyIds: readonly string[],
  partSet: ReadonlySet<string>,
  stepTitle: string,
): BarocadRenderIsolateSpec | 'none' {
  const trimmed = rawRest.trim();
  if (trimmed.toLowerCase() === 'none') return 'none';
  let targets: string[] = [];
  let tail = '';
  const listMatch = trimmed.match(/^\[([^\]]*)\](.*)$/);
  if (listMatch) {
    targets = listMatch[1].split(',').map((s) => s.replace(/^["']|["']$/g, '').trim()).filter(Boolean);
    tail = listMatch[2];
  } else {
    const singleMatch = trimmed.match(/^([^\s]+)(.*)$/);
    if (singleMatch) {
      targets = [singleMatch[1].replace(/^["']|["']$/g, '').trim()].filter(Boolean);
      tail = singleMatch[2];
    }
  }
  if (targets.length === 0 || targets.some((t) => !/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(t))) {
    throw new Error(`Invalid tour step isolate "${trimmed}" (expected isolate <id | [a, b] | none> [ghost_opacity=<0.02..0.6>])`);
  }
  const resolvedTargets: string[] = [];
  for (const t of targets) {
    if (matchesBodyOrPart(t, bodyIds, partSet)) {
      if (!resolvedTargets.includes(t)) resolvedTargets.push(t);
      continue;
    }
    if (!t.includes('.')) {
      const suffixHits = [...bodyIds].filter((id) => id.endsWith(`.${t}`));
      if (suffixHits.length === 1) {
        if (!resolvedTargets.includes(suffixHits[0])) resolvedTargets.push(suffixHits[0]);
        continue;
      }
      if (suffixHits.length > 1) {
        throw new Error(
          `Unknown isolate target "${t}" in tour step "${stepTitle}" (ambiguous across multiple parts; candidates: ${suffixHits.slice(0, 8).join(', ')})`,
        );
      }
    }
    const cands = [...new Set([...bodyIds, ...partSet])].slice(0, 8);
    const candSuffix = cands.length > 0 ? ` (candidates: ${cands.join(', ')})` : '';
    throw new Error(`Unknown isolate target "${t}" in tour step "${stepTitle}"${candSuffix}`);
  }
  const kv = parseKvArgs(tail);
  assertAllowedKvKeys(kv, VALID_TOUR_ISOLATE_KEYS, 'tour step isolate');
  let ghostOpacity: number | undefined;
  if (kv.ghost_opacity !== undefined) {
    const go = evalScalarExpr(kv.ghost_opacity, env, 'tour step isolate ghost_opacity');
    if (!Number.isFinite(go) || go < 0.02 || go > 0.6) {
      throw new Error(`Invalid tour step isolate ghost_opacity "${kv.ghost_opacity}" (expected 0.02..0.6)`);
    }
    ghostOpacity = go;
  }
  return { targets: resolvedTargets, ...(ghostOpacity !== undefined ? { ghostOpacity } : {}) };
}

function parseStepCallout(
  rawRest: string,
  env: Readonly<Record<string, number>>,
  anchorScope: AnchorLookupScope | undefined,
  lineNo: number,
): BarocadTourCalloutSpec {
  const stmt = parseStatement(`callout ${rawRest.trim()}`, lineNo);
  if (
    stmt.hasBlockColon ||
    stmt.hasTopLevelComma ||
    stmt.positional.length !== 1 ||
    stmt.positional[0].kind !== 'string' ||
    stmt.positional[0].value.trim().length === 0
  ) {
    throw new Error('tour step callout requires a non-empty quoted label (callout "<text>" at=<anchor|[x,y,z]>)');
  }
  const label = stmt.positional[0].value.trim();
  const kv = statementKvToStrings(stmt);
  assertAllowedKvKeys(kv, VALID_TOUR_CALLOUT_KEYS, 'tour step callout');
  if (kv.at === undefined) throw new Error('tour step callout requires at=<anchor|[x,y,z]>');
  const at = resolvePointRefOrVec3(kv.at, env, [0, 0, 0], 'length', 'tour callout at', anchorScope);
  const offset = kv.offset !== undefined
    ? parseVec3(kv.offset, env, [0, 0, 0], 'length', 'tour callout offset')
    : undefined;
  let side: BarocadCalloutSide | undefined;
  if (kv.side !== undefined) {
    const s = kv.side.replace(/^["']|["']$/g, '').trim().toLowerCase() as BarocadCalloutSide;
    if (!VALID_CALLOUT_SIDES.has(s)) {
      throw new Error(`Invalid tour callout side "${kv.side}" (expected left | right | top | bottom)`);
    }
    side = s;
  }
  let color: string | undefined;
  if (kv.color !== undefined) {
    color = parseColor(kv.color.replace(/^["']|["']$/g, '').trim());
    if (!color) throw new Error(`Invalid tour callout color "${kv.color}" (expected #hex)`);
  }
  return {
    label,
    at,
    ...(offset ? { offset } : {}),
    ...(side ? { side } : {}),
    ...(color ? { color } : {}),
  };
}

export function parseTourSpecs(
  tourBlocks: readonly TourBlock[],
  env: Readonly<Record<string, number>>,
  declaredParams: readonly BarocadParam[],
  emittedBodies: ReadonlyMap<string, BodyRecord>,
  partsList: readonly string[],
  anchors: ReadonlyMap<string, BarocadAnchorSpec>,
  errors: string[],
): BarocadTourSpec[] {
  if (tourBlocks.length === 0) return [];
  const tours: BarocadTourSpec[] = [];
  const seenTourNames = new Set<string>();
  const paramByName = new Map(declaredParams.map((p) => [p.name, p]));
  const bodyIds = [...emittedBodies.keys()];
  const partSet = new Set(partsList);
  const anchorScope: AnchorLookupScope | undefined = anchors.size > 0 ? { anchors } : undefined;

  for (const block of tourBlocks) {
    if (seenTourNames.has(block.name)) {
      errors.push(`Line ${block.lineNo}: Duplicate tour "${block.name}"`);
      continue;
    }
    seenTourNames.add(block.name);

    const rawSteps: { title: string; lineNo: number; indent: number; lines: SourceLine[] }[] = [];
    let currentStep: { title: string; lineNo: number; indent: number; lines: SourceLine[] } | null = null;
    const seenStepTitles = new Set<string>();

    for (const line of block.bodyLines) {
      if (currentStep && line.indent > currentStep.indent) {
        currentStep.lines.push(line);
        continue;
      }
      currentStep = null;

      if (/^step\b/i.test(line.text)) {
        const stepRest = line.text.replace(/^step\s*/i, '').trim();
        const quotedTitle = splitLeadingQuoted(stepRest);
        if (!quotedTitle) {
          if (!stepRest.includes(':')) {
            errors.push(`Line ${line.lineNo}: Invalid tour step header "${line.text}" (expected step "<title>":)`);
          } else {
            errors.push(`Line ${line.lineNo}: tour step requires a non-empty quoted title (step "<title>":)`);
          }
          continue;
        }
        const afterTitle = quotedTitle.rest.trimStart();
        if (!afterTitle.startsWith(':')) {
          errors.push(`Line ${line.lineNo}: Invalid tour step header "${line.text}" (expected step "<title>":)`);
          continue;
        }
        if (quotedTitle.text.trim().length === 0) {
          errors.push(`Line ${line.lineNo}: tour step requires a non-empty quoted title (step "<title>":)`);
          continue;
        }
        const trimmedTitle = quotedTitle.text.trim();
        if (seenStepTitles.has(trimmedTitle)) {
          errors.push(`Line ${line.lineNo}: Duplicate step title "${trimmedTitle}" in tour "${block.name}"`);
          continue;
        }
        seenStepTitles.add(trimmedTitle);
        const inlineTail = afterTitle.slice(1).trim();
        const inlineLines: SourceLine[] = [];
        if (inlineTail.length > 0) {
          let quoteCh = '';
          let depth = 0;
          let segStart = 0;
          for (let ci = 0; ci < inlineTail.length; ci++) {
            const ch = inlineTail[ci];
            if (quoteCh) {
              if (ch === '\\') { ci++; continue; }
              if (ch === quoteCh) quoteCh = '';
              continue;
            }
            if (ch === '"' || ch === "'") { quoteCh = ch; continue; }
            if (ch === '[' || ch === '(' || ch === '{') { depth++; continue; }
            if (ch === ']' || ch === ')' || ch === '}') { if (depth > 0) depth--; continue; }
            if (ch === '|' && depth === 0) {
              const seg = inlineTail.slice(segStart, ci).trim();
              if (seg.length > 0) {
                inlineLines.push({ lineNo: line.lineNo, indent: line.indent + 2, text: seg });
              }
              segStart = ci + 1;
            }
          }
          const lastSeg = inlineTail.slice(segStart).trim();
          if (lastSeg.length > 0) {
            inlineLines.push({ lineNo: line.lineNo, indent: line.indent + 2, text: lastSeg });
          }
        }
        currentStep = { title: trimmedTitle, lineNo: line.lineNo, indent: line.indent, lines: inlineLines };
        rawSteps.push(currentStep);
        continue;
      }

      errors.push(`Line ${line.lineNo}: Unexpected statement "${line.text}" inside tour "${block.name}" (expected step "<title>":)`);
    }

    if (rawSteps.length === 0) {
      errors.push(`Line ${block.lineNo}: tour "${block.name}" requires at least one step "<title>": block`);
      continue;
    }

    const steps: BarocadTourStepSpec[] = [];
    for (const st of rawSteps) {
      let caption: string | undefined;
      let duration: number | undefined;
      let camera: BarocadTourCameraSpec | undefined;
      let section: BarocadRenderSectionSpec | 'none' | undefined;
      let isolate: BarocadRenderIsolateSpec | 'none' | undefined;
      let floor: BarocadRenderFloorMode | undefined;
      const callouts: BarocadTourCalloutSpec[] = [];
      const paramOverrides: Record<string, number> = {};

      for (const { lineNo, text } of st.lines) {
        try {
          const headMatch = text.match(/^([A-Za-z_][A-Za-z0-9_]*)(?:\s*=\s*|\s+)(.+)$/);
          if (!headMatch) {
            throw new Error(`Invalid tour step directive "${text}"`);
          }
          const key = headMatch[1].toLowerCase();
          const rest = headMatch[2].trim();

          if (key === 'view' || key === 'camera') {
            camera = parseStepCamera(key, rest, env, anchorScope, lineNo);
          } else if (key === 'section') {
            section = parseStepSection(rest, env, lineNo);
          } else if (key === 'isolate') {
            isolate = parseStepIsolate(rest, env, bodyIds, partSet, st.title);
          } else if (key === 'floor' || key === 'grid') {
            const mode = rest.replace(/^["']|["']$/g, '').trim().toLowerCase() as BarocadRenderFloorMode;
            if (!VALID_FLOOR_MODES.has(mode)) {
              throw new Error(`Invalid tour step ${key} "${rest}" (expected solid | dots | none)`);
            }
            floor = mode;
          } else if (key === 'callout') {
            callouts.push(parseStepCallout(rest, env, anchorScope, lineNo));
          } else if (key === 'param' || key === 'set') {
            const pm = rest.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/);
            if (!pm) throw new Error(`Invalid tour step ${key} "${rest}" (expected ${key} <name>=<expr>)`);
            const pName = pm[1];
            const pDef = paramByName.get(pName);
            if (!pDef) {
              throw new Error(`Unknown param "${pName}" in tour step "${st.title}"`);
            }
            const det = evaluateBarocadExprDetailed(pm[2], env);
            if (pDef.dimensionType === 'angle' && det.dim !== 'scalar' && det.dim !== 'angle') {
              throw new Error(`Dimension mismatch for angle param "${pName}" in tour step "${st.title}"`);
            }
            if (pDef.dimensionType === 'length' && det.dim !== 'scalar' && det.dim !== 'length') {
              throw new Error(`Dimension mismatch for length param "${pName}" in tour step "${st.title}"`);
            }
            const unitScale = pDef.unit ? (UNIT_SPECS.get(pDef.unit)?.scale ?? 1) : 1;
            const pVal = det.dim === 'scalar' && pDef.unit ? det.value * unitScale : det.value;
            if (!Number.isFinite(pVal)) {
              throw new Error(`Non-finite value for param "${pName}" in tour step "${st.title}"`);
            }
            paramOverrides[pName] = pVal;
          } else if (key === 'caption') {
            const parsedCap = splitLeadingQuoted(rest);
            if (!parsedCap || parsedCap.rest.length > 0) {
              throw new Error(`Invalid tour step caption "${rest}" (expected quoted string)`);
            }
            caption = parsedCap.text;
          } else if (key === 'duration') {
            const d = evalScalarExpr(rest.replace(/s$/i, '').trim(), env, 'tour step duration');
            if (!Number.isFinite(d) || d < 0.5 || d > 30) {
              throw new Error(`Invalid tour step duration "${rest}" (expected 0.5..30 seconds)`);
            }
            duration = d;
          } else {
            throw new Error(`Unknown tour step directive "${key}"`);
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          errors.push(/^Line \d+/i.test(msg) ? msg : `Line ${lineNo}: ${msg}`);
        }
      }

      steps.push({
        title: st.title,
        ...(caption !== undefined ? { caption } : {}),
        ...(duration !== undefined ? { duration } : {}),
        ...(camera ? { camera } : {}),
        ...(section !== undefined ? { section } : {}),
        ...(isolate !== undefined ? { isolate } : {}),
        ...(floor ? { floor } : {}),
        ...(callouts.length > 0 ? { callouts } : {}),
        ...(Object.keys(paramOverrides).length > 0 ? { params: paramOverrides } : {}),
      });
    }

    tours.push({ name: block.name, steps });
  }

  return tours;
}

export function attachToursToDoc(doc: StudioDoc, toursList: readonly BarocadTourSpec[]): void {
  if (toursList.length === 0) return;
  const render = doc.render ?? (doc.render = {
    version: 1,
    appearances: {},
    defaultAppearance: { color: '#94a3b8', metallic: 0.15, roughness: 0.45, opacity: 1 },
    environment: {
      top: '#1e293b',
      bottom: '#0f172a',
      ambient: 0.4,
      exposure: 1,
      toneMapping: 'aces',
      occlusion: true,
      ground: true,
      grid: false,
      edges: false,
    },
    lights: [],
    camera: null,
    materials: { 'barocad:syntheticRender': 'true' },
    scene: 'studio',
    sceneScale: 1,
    animation: { duration: 1, tracks: {}, turntable: false },
  });
  render.materials = {
    ...(render.materials ?? {}),
    'barocad:tours': JSON.stringify(toursList),
  };
}

export function emitDecompiledTours(
  matMeta: Readonly<Record<string, string>>,
  lines: string[],
  parameterMeta?: StudioDoc['parameterMeta'],
  remapIsolateTarget?: (target: string) => readonly string[],
): void {
  const raw = matMeta['barocad:tours'];
  if (typeof raw !== 'string') return;
  let list: unknown;
  try {
    list = JSON.parse(raw);
  } catch {
    // Intentional fallback: match emitCalloutsFromMeta by skipping malformed barocad:tours metadata JSON during decompile.
    return;
  }
  if (!Array.isArray(list) || list.length === 0) return;

  for (const tourObj of list) {
    if (!tourObj || typeof tourObj !== 'object') continue;
    const tour = tourObj as BarocadTourSpec;
    if (typeof tour.name !== 'string' || !Array.isArray(tour.steps) || tour.steps.length === 0) continue;
    lines.push(tour.name === 'default' ? 'tour:' : `tour ${tour.name}:`);
    for (const step of tour.steps) {
      if (!step || typeof step.title !== 'string') continue;
      lines.push(`  step "${escapeQuoted(step.title)}":`);
      if (step.camera) {
        const parts = ['    camera'];
        if (step.camera.view) parts.push(step.camera.view);
        if (typeof step.camera.az === 'number' && Number.isFinite(step.camera.az)) parts.push(`az=${fmtNum(step.camera.az)}`);
        if (typeof step.camera.el === 'number' && Number.isFinite(step.camera.el)) parts.push(`el=${fmtNum(step.camera.el)}`);
        if (step.camera.pos) parts.push(`pos=${fmtVec3([step.camera.pos[0], step.camera.pos[1], step.camera.pos[2]])}`);
        if (step.camera.target) parts.push(`target=${fmtVec3([step.camera.target[0], step.camera.target[1], step.camera.target[2]])}`);
        if (typeof step.camera.fov === 'number' && Number.isFinite(step.camera.fov)) parts.push(`fov=${fmtNum(step.camera.fov)}`);
        if (typeof step.camera.zoom === 'number' && Number.isFinite(step.camera.zoom)) parts.push(`zoom=${fmtNum(step.camera.zoom)}`);
        lines.push(parts.join(' '));
      }
      if (step.section === 'none') {
        lines.push('    section none');
      } else if (step.section) {
        const flipArg = step.section.flip ? ' flip=true' : '';
        const outArg = step.section.outline ? ` outline="${step.section.outline}"` : '';
        const outWArg = step.section.outlineWidth !== undefined ? ` outline_width=${fmtNum(step.section.outlineWidth)}` : '';
        lines.push(`    section ${step.section.axis} offset=${fmtNum(step.section.offset)}${flipArg}${outArg}${outWArg}`);
      }
      if (step.isolate === 'none') {
        lines.push('    isolate none');
      } else if (step.isolate && step.isolate.targets.length > 0) {
        const mappedTargets = remapIsolateTarget
          ? [...new Set(step.isolate.targets.flatMap((t: string) => remapIsolateTarget(t)))]
          : step.isolate.targets;
        const tgtArg = mappedTargets.length === 1 ? mappedTargets[0] : `[${mappedTargets.join(', ')}]`;
        const goArg = step.isolate.ghostOpacity !== undefined ? ` ghost_opacity=${fmtNum(step.isolate.ghostOpacity)}` : '';
        lines.push(`    isolate ${tgtArg}${goArg}`);
      }
      if (step.floor) {
        lines.push(`    floor ${step.floor}`);
      }
      if (Array.isArray(step.callouts)) {
        for (const c of step.callouts) {
          const parts = [`    callout "${escapeQuoted(c.label)}" at=${fmtVec3([c.at[0], c.at[1], c.at[2]])}`];
          if (c.offset) parts.push(`offset=${fmtVec3([c.offset[0], c.offset[1], c.offset[2]])}`);
          if (c.side) parts.push(`side=${c.side}`);
          if (c.color) parts.push(`color="${c.color}"`);
          lines.push(parts.join(' '));
        }
      }
      if (step.params) {
        for (const [k, v] of Object.entries(step.params)) {
          if (typeof v === 'number' && Number.isFinite(v)) {
            const pUnit = parameterMeta?.[k]?.unit;
            const unitScale = pUnit ? (UNIT_SPECS.get(pUnit)?.scale ?? 1) : 1;
            lines.push(`    param ${k}=${fmtNum(v / unitScale)}`);
          }
        }
      }
      if (typeof step.caption === 'string') {
        lines.push(`    caption "${escapeQuoted(step.caption)}"`);
      }
      if (typeof step.duration === 'number' && Number.isFinite(step.duration)) {
        lines.push(`    duration=${fmtNum(step.duration)}`);
      }
    }
    lines.push('');
  }
}
