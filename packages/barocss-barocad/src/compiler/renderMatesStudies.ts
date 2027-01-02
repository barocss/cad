import { attachMatesAndRobotToDoc } from './robotMateLowering.js';
import {
  bodyKey,
  type Hex,
  type RenderSettings,
  type SectionView,
  type Side,
  type SimulationForceLoad,
  type SimulationLoadDirection,
  type SimulationMaterialId,
  type StudioDoc,
  type StudioDocParameterMeta,
} from '@barocss/cad-model/doc';
import type {
  BarocadAnchorSpec,
  BarocadBodyAppearanceSpec,
  BarocadCalloutSpec,
  BarocadCheckResult,
  BarocadFaceDirection,
  BarocadMaterialDef,
  BarocadMateKind,
  BarocadMateSpec,
  BarocadParam,
  BarocadRenderCamera,
  BarocadRenderFloorMode,
  BarocadRenderFormat,
  BarocadRenderIsolateSpec,
  BarocadRenderLook,
  BarocadRenderOutputSpec,
  BarocadRenderResolution,
  BarocadRenderSectionSpec,
  BarocadRenderSpec,
  BarocadRenderTurntableSpec,
  BarocadStudyLoadSpec,
  BarocadStudyMaterial,
  BarocadStudySpec,
} from '../types.js';
import { assertCommandSpecKeys } from './commandSpec.js';
import { parseStatement, statementKvToStrings, valueExprToRaw } from '../parser/parse.js';
import { ANCHOR_REF_RE, resolvePointRefOrVec3, type AnchorLookupScope } from './anchorHelpers.js';
import type { SolvedGearRackNetwork } from './gearRackPhaseSolver.js';
import {
  assertAllowedKvKeys,
  dot3,
  evalAngleExpr,
  evalLengthExpr,
  evalScalarExpr,
  parseAngleVec2,
  parseColor,
  parseScalarVec3,
  parseStrictBool,
  parseVec2,
  parseVec3,
  rotateEulerXYZ,
  rotatePrincipalAxis,
} from './parseHelpers.js';
import {
  VALID_FACE_DIRECTIONS,
  VALID_MATE_KINDS,
  VALID_RENDER_CAMERAS,
  VALID_RENDER_FORMATS,
  VALID_RENDER_LOOKS,
  VALID_RENDER_RESOLUTIONS,
  VALID_STUDY_LOAD_KEYS,
  VALID_STUDY_MATERIALS,
  type BodyRecord,
  type ScopedMateLine,
  type SourceLine,
  type StudyBlock,
} from './types.js';

const VALID_RENDER_CAMERA_KEYS: ReadonlySet<string> = new Set(['pos', 'target']);
const VALID_RENDER_SECTION_KEYS: ReadonlySet<string> = new Set(['offset', 'flip', 'outline', 'outline_width']);
const VALID_RENDER_ISOLATE_KEYS: ReadonlySet<string> = new Set(['ghost_opacity']);
const VALID_RENDER_FLOORS: ReadonlySet<BarocadRenderFloorMode> = new Set(['solid', 'dots', 'none']);
const VALID_RENDER_TURNTABLE_KEYS: ReadonlySet<string> = new Set(['seconds']);
const FINISH_PRESET_DEFAULTS: Readonly<Record<string, { scale: number; strength: number }>> = {
  carbon_weave: { scale: 2.0, strength: 0.85 },
  brushed_metal: { scale: 0.32, strength: 0.72 },
  cast_grain: { scale: 0.9, strength: 0.68 },
  knurled: { scale: 1.7, strength: 0.85 },
  leather_grain: { scale: 0.54, strength: 0.52 },
  bead_blasted: { scale: 0.22, strength: 0.42 },
  straight_knurl: { scale: 0.95, strength: 0.78 },
  wire_mesh: { scale: 1.0, strength: 0.78 },
  wood_grain: { scale: 0.8, strength: 0.75 },
  cast: { scale: 0.6, strength: 0.7 },
  'sand-cast': { scale: 1.2, strength: 0.8 },
  machined: { scale: 0.4, strength: 0.6 },
  turned: { scale: 0.3, strength: 0.6 },
  brushed: { scale: 0.15, strength: 0.7 },
  blasted: { scale: 0.2, strength: 0.7 },
};
const VALID_RENDER_OUTPUT_KEYS: ReadonlySet<string> = new Set(['format']);

export function parseRenderSpec(
  renderLines: readonly SourceLine[],
  env: Readonly<Record<string, number>>,
  warnings: string[],
  errors: string[],
): BarocadRenderSpec | undefined {
  if (renderLines.length === 0) return undefined;
  let look: BarocadRenderLook | undefined;
  let exposure: number | undefined;
  let rim: number | undefined;
  let roughness: number | undefined;
  let edgeBevelMm: number | undefined;
  let camera: BarocadRenderCamera | undefined;
  let cameraPos: readonly [number, number, number] | undefined;
  let cameraTarget: readonly [number, number, number] | undefined;
  let background: string | undefined;
  let fov: number | undefined;
  let groundShadow: boolean | undefined;
  let section: BarocadRenderSectionSpec | undefined;
  let isolate: BarocadRenderIsolateSpec | undefined;
  let floor: BarocadRenderFloorMode | undefined;
  let turntable: BarocadRenderTurntableSpec | undefined;
  let output: BarocadRenderOutputSpec | undefined;

  for (const { lineNo, text } of renderLines) {
    try {
      const normalized = text.replace(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*/, '$1 ');
      const stmt = parseStatement(normalized, lineNo);
      if (stmt.hasBlockColon || stmt.hasTopLevelComma || (stmt.positional.length === 0 && Object.keys(stmt.kv).length === 0)) {
        throw new Error(`Invalid render directive "${text}"`);
      }
      const key = stmt.command.toLowerCase();
      const kv = statementKvToStrings(stmt);
      const kvCount = Object.keys(kv).length;
      const singleVal = (): string => {
        if (stmt.positional.length !== 1 || kvCount > 0) throw new Error(`Invalid render ${key} "${text}"`);
        const p = stmt.positional[0];
        return (p.kind === 'string' ? p.value : valueExprToRaw(p)).trim();
      };
      if (key === 'look') {
        const rawVal = singleVal();
        const cand = rawVal.toLowerCase() as BarocadRenderLook;
        if (!VALID_RENDER_LOOKS.has(cand)) {
          throw new Error(`Unknown render look "${rawVal}" (expected dark-rim | studio-white | matte-black | warm-hero | cad-clay)`);
        }
        look = cand;
      } else if (key === 'exposure') {
        const rawVal = singleVal();
        const val = evalScalarExpr(rawVal, env, 'render exposure');
        if (!Number.isFinite(val) || val < 0.3 || val > 2.5) throw new Error(`Invalid render exposure "${rawVal}" (expected 0.3..2.5)`);
        exposure = val;
      } else if (key === 'rim') {
        const rawVal = singleVal();
        const val = evalScalarExpr(rawVal, env, 'render rim');
        if (!Number.isFinite(val) || val < 0 || val > 3) throw new Error(`Invalid render rim "${rawVal}" (expected 0..3)`);
        rim = val;
      } else if (key === 'roughness') {
        const rawVal = singleVal();
        const val = evalScalarExpr(rawVal, env, 'render roughness');
        if (!Number.isFinite(val) || val < 0.02 || val > 1) throw new Error(`Invalid render roughness "${rawVal}" (expected 0.02..1)`);
        roughness = val;
      } else if (key === 'edge_bevel' || key === 'edgebevel') {
        const rawVal = singleVal();
        const val = evalLengthExpr(rawVal, env, 'render edge_bevel');
        if (!Number.isFinite(val) || val < 0 || val > 1.5) throw new Error(`Invalid render edge_bevel "${rawVal}" (expected 0..1.5 mm)`);
        edgeBevelMm = val;
      } else if (key === 'camera') {
        if (stmt.positional.length !== 1) throw new Error(`Invalid render camera "${text}"`);
        const rawCam = stmt.positional[0].kind === 'string' ? stmt.positional[0].value : valueExprToRaw(stmt.positional[0]);
        const cand = rawCam.trim().toLowerCase() as BarocadRenderCamera;
        if (!VALID_RENDER_CAMERAS.has(cand)) {
          throw new Error(`Unknown render camera "${rawCam}" (expected iso | front | back | left | right | top | bottom | side | hero-low)`);
        }
        camera = cand;
        assertAllowedKvKeys(kv, VALID_RENDER_CAMERA_KEYS, 'render camera');
        if (kv.pos !== undefined) cameraPos = parseVec3(kv.pos, env, [0, 0, 0], 'length', 'render camera pos');
        if (kv.target !== undefined) cameraTarget = parseVec3(kv.target, env, [0, 0, 0], 'length', 'render camera target');
      } else if (key === 'background') {
        const rawVal = singleVal();
        const hex = parseColor(rawVal);
        if (!hex) throw new Error(`Invalid render background "${rawVal}" (expected #hex)`);
        background = hex;
      } else if (key === 'fov') {
        const rawVal = singleVal();
        const val = evalAngleExpr(rawVal, env, 'render fov');
        if (!Number.isFinite(val) || val < 10 || val > 120) throw new Error(`Invalid render fov "${rawVal}" (expected 10..120)`);
        fov = val;
      } else if (key === 'ground_shadow' || key === 'groundshadow') {
        groundShadow = parseStrictBool(singleVal(), 'render ground_shadow', true);
      } else if (key === 'section') {
        if (stmt.positional.length !== 1) throw new Error(`Invalid render section "${text}" (expected section <x|y|z> offset=<mm>)`);
        const rawAxis = valueExprToRaw(stmt.positional[0]);
        const axis = rawAxis.toLowerCase() as 'x' | 'y' | 'z';
        if (axis !== 'x' && axis !== 'y' && axis !== 'z') throw new Error(`Invalid render section axis "${rawAxis}" (expected x | y | z)`);
        assertAllowedKvKeys(kv, VALID_RENDER_SECTION_KEYS, 'render section');
        if (kv.offset === undefined) throw new Error('render section requires offset=<mm>');
        const offset = evalLengthExpr(kv.offset, env, 'render section offset');
        if (!Number.isFinite(offset)) throw new Error(`Invalid render section offset "${kv.offset}"`);
        const flip = kv.flip !== undefined ? parseStrictBool(kv.flip, 'render section flip', false) : undefined;
        let outline: string | undefined;
        if (kv.outline !== undefined) {
          outline = parseColor(kv.outline.replace(/^["']|["']$/g, '').trim());
          if (!outline) throw new Error(`Invalid render section outline "${kv.outline}" (expected #hex)`);
        }
        let outlineWidth: number | undefined;
        if (kv.outline_width !== undefined) {
          const ow = evalScalarExpr(kv.outline_width, env, 'render section outline_width');
          if (!Number.isFinite(ow) || ow < 0.5 || ow > 8) throw new Error(`Invalid render section outline_width "${kv.outline_width}" (expected 0.5..8)`);
          outlineWidth = ow;
        }
        section = { axis, offset, ...(flip ? { flip: true } : {}), ...(outline ? { outline } : {}), ...(outlineWidth !== undefined ? { outlineWidth } : {}) };
      } else if (key === 'isolate') {
        if (stmt.positional.length !== 1) throw new Error(`Invalid render isolate target "${text}" (expected isolate <id | [a, b]> [ghost_opacity=<0.02..0.6>])`);
        const p0 = stmt.positional[0];
        const targets = p0.kind === 'array'
          ? p0.items.map((it) => (it.kind === 'string' ? it.value : valueExprToRaw(it)).trim()).filter(Boolean)
          : [(p0.kind === 'string' ? p0.value : valueExprToRaw(p0)).trim()].filter(Boolean);
        if (targets.length === 0 || targets.some((t) => !/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(t))) {
          throw new Error(`Invalid render isolate target "${text}" (expected isolate <id | [a, b]> [ghost_opacity=<0.02..0.6>])`);
        }
        assertAllowedKvKeys(kv, VALID_RENDER_ISOLATE_KEYS, 'render isolate');
        let ghostOpacity: number | undefined;
        if (kv.ghost_opacity !== undefined) {
          const go = evalScalarExpr(kv.ghost_opacity, env, 'render isolate ghost_opacity');
          if (!Number.isFinite(go) || go < 0.02 || go > 0.6) throw new Error(`Invalid render isolate ghost_opacity "${kv.ghost_opacity}" (expected 0.02..0.6)`);
          ghostOpacity = go;
        }
        isolate = { targets, ...(ghostOpacity !== undefined ? { ghostOpacity } : {}) };
      } else if (key === 'floor' || key === 'grid') {
        const rawVal = singleVal();
        const cand = rawVal.toLowerCase() as BarocadRenderFloorMode;
        if (!VALID_RENDER_FLOORS.has(cand)) throw new Error(`Invalid render ${key} "${rawVal}" (expected solid | dots | none)`);
        floor = cand;
      } else if (key === 'turntable') {
        if (stmt.positional.length !== 1) throw new Error(`Invalid render turntable "${text}" (expected true | false [seconds=<1..60>])`);
        const enabled = parseStrictBool(valueExprToRaw(stmt.positional[0]), 'render turntable', false);
        assertAllowedKvKeys(kv, VALID_RENDER_TURNTABLE_KEYS, 'render turntable');
        let seconds: number | undefined;
        if (kv.seconds !== undefined) {
          const s = evalScalarExpr(kv.seconds, env, 'render turntable seconds');
          if (!Number.isFinite(s) || s < 1 || s > 60) throw new Error(`Invalid render turntable seconds "${kv.seconds}" (expected 1..60)`);
          seconds = s;
        }
        turntable = { enabled, ...(seconds !== undefined ? { seconds } : {}) };
      } else if (key === 'output') {
        if (stmt.positional.length !== 1) throw new Error(`Invalid render output "${text}" (expected 1k | 2k | 4k [format=png|webp|mp4])`);
        const rawRes = valueExprToRaw(stmt.positional[0]);
        const res = rawRes.toLowerCase() as BarocadRenderResolution;
        if (!VALID_RENDER_RESOLUTIONS.has(res)) throw new Error(`Invalid render output resolution "${rawRes}" (expected 1k | 2k | 4k)`);
        assertAllowedKvKeys(kv, VALID_RENDER_OUTPUT_KEYS, 'render output');
        let format: BarocadRenderFormat | undefined;
        if (kv.format !== undefined) {
          const fmt = kv.format.replace(/^["']|["']$/g, '').trim().toLowerCase() as BarocadRenderFormat;
          if (!VALID_RENDER_FORMATS.has(fmt)) throw new Error(`Invalid render output format "${kv.format}" (expected png | webp | mp4)`);
          format = fmt;
        }
        output = { resolution: res, ...(format ? { format } : {}) };
      } else {
        warnings.push(`Line ${lineNo}: ignored unknown render property "${key}"`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(/^Line \d+/i.test(msg) ? msg : `Line ${lineNo}: ${msg}`);
    }
  }

  return {
    ...(look ? { look } : {}),
    ...(exposure !== undefined ? { exposure } : {}),
    ...(rim !== undefined ? { rim } : {}),
    ...(roughness !== undefined ? { roughness } : {}),
    ...(edgeBevelMm !== undefined ? { edgeBevelMm } : {}),
    ...(camera ? { camera } : {}),
    ...(cameraPos ? { cameraPos } : {}),
    ...(cameraTarget ? { cameraTarget } : {}),
    ...(background ? { background } : {}),
    ...(fov !== undefined ? { fov } : {}),
    ...(groundShadow !== undefined ? { groundShadow } : {}),
    ...(section ? { section } : {}),
    ...(isolate ? { isolate } : {}),
    ...(floor ? { floor } : {}),
    ...(turntable ? { turntable } : {}),
    ...(output ? { output } : {}),
  };
}

export function parseMateSpecs(
  rawMateLines: readonly ScopedMateLine[],
  partsList: readonly string[],
  emittedBodies: ReadonlyMap<string, BodyRecord>,
  gearNetwork: SolvedGearRackNetwork,
  env: Readonly<Record<string, number>>,
  errors: string[],
  warnings: string[] = [],
  anchors?: ReadonlyMap<string, BarocadAnchorSpec>,
): BarocadMateSpec[] {
  const matesList: BarocadMateSpec[] = [];
  const mateAnchorScope: AnchorLookupScope | undefined = anchors && anchors.size > 0 ? { anchors } : undefined;
  const validPartRefs = new Set<string>([
    ...partsList,
    ...emittedBodies.keys(),
    ...gearNetwork.resolvedGears.map((g) => g.id),
    ...gearNetwork.resolvedRacks.map((r) => r.id),
  ]);

  for (const { lineNo, text, prefix, parentRot, parentAt } of rawMateLines) {
    try {
      const stmt = parseStatement(text, lineNo);
      if (stmt.hasBlockColon || stmt.hasTopLevelComma || stmt.command.toLowerCase() !== 'mate' || stmt.positional.length !== 4) {
        throw new Error('Invalid mate syntax (expected mate <id> <fastened|revolute|slider|cylindrical|gear> <partA> <partB> [ratio=<expr>] [axis=x|y|z] [at=[x,y,z]] [limits=[min,max]])');
      }
      const rawId = valueExprToRaw(stmt.positional[0]);
      const kindRaw = valueExprToRaw(stmt.positional[1]);
      const rawPartA = valueExprToRaw(stmt.positional[2]);
      const rawPartB = valueExprToRaw(stmt.positional[3]);
      if (
        !/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(rawId) ||
        !/^[A-Za-z_][A-Za-z0-9_-]*$/.test(kindRaw) ||
        !/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(rawPartA) ||
        !/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(rawPartB)
      ) {
        throw new Error('Invalid mate syntax (expected mate <id> <fastened|revolute|slider|cylindrical|gear> <partA> <partB> [ratio=<expr>] [axis=x|y|z] [at=[x,y,z]] [limits=[min,max]])');
      }
      const id = prefix ? `${prefix}.${rawId}` : rawId;
      const partA = prefix ? `${prefix}.${rawPartA}` : rawPartA;
      const partB = prefix ? `${prefix}.${rawPartB}` : rawPartB;
      const kind = kindRaw.toLowerCase() as BarocadMateKind;
      if (!VALID_MATE_KINDS.has(kind)) {
        throw new Error(`Invalid mate kind "${kindRaw}" (expected fastened | revolute | slider | cylindrical | gear)`);
      }
      if (!validPartRefs.has(partA)) {
        throw new Error(`Unknown part "${partA}" in mate "${id}"`);
      }
      if (!validPartRefs.has(partB)) {
        throw new Error(`Unknown part "${partB}" in mate "${id}"`);
      }
      if (partA === partB) {
        throw new Error(`mate "${id}" cannot connect part "${partA}" to itself`);
      }
      const kv = statementKvToStrings(stmt);
      assertCommandSpecKeys(kv, 'mate');
      let axis: 'x' | 'y' | 'z' | undefined;
      if (kv.axis !== undefined) {
        const a = kv.axis.replace(/^["']|["']$/g, '').trim().toLowerCase();
        if (a !== 'x' && a !== 'y' && a !== 'z') {
          throw new Error(`Invalid mate axis "${kv.axis}" (expected x | y | z)`);
        }
        axis = parentRot ? rotatePrincipalAxis(a, parentRot) : a;
      }
      let at: [number, number, number] | undefined;
      if (kv.at !== undefined) {
        const trimmedAt = kv.at.trim();
        const scopedRef = prefix && ANCHOR_REF_RE.test(trimmedAt) && (
          anchors?.has(`${prefix}.${trimmedAt}`)
          || (trimmedAt.includes('.') && !anchors?.has(trimmedAt))
        )
          ? `${prefix}.${trimmedAt}`
          : trimmedAt;
        const resolvedFromAnchor = ANCHOR_REF_RE.test(scopedRef)
          && (scopedRef.includes('.') || Boolean(anchors?.has(scopedRef)));
        at = resolvePointRefOrVec3(scopedRef, env, [0, 0, 0], 'length', 'mate at', mateAnchorScope);
        if (!resolvedFromAnchor && parentRot && parentAt) {
          const rotatedAt = rotateEulerXYZ(at, parentRot);
          at = [rotatedAt[0] + parentAt[0], rotatedAt[1] + parentAt[1], rotatedAt[2] + parentAt[2]];
        }
      }
      let limits: readonly [number, number] | undefined;
      if (kv.limits !== undefined) {
        if (kind === 'gear') {
          throw new Error('gear mate does not support limits=[min,max]');
        }
        const [minVal, maxVal] = kind === 'revolute'
          ? parseAngleVec2(kv.limits, env, 'mate limits')
          : parseVec2(kv.limits, env, 'length', 'mate limits');
        if (!Number.isFinite(minVal) || !Number.isFinite(maxVal) || !(minVal < maxVal)) {
          throw new Error(`Invalid mate limits "${kv.limits}" (expected [min, max] with min < max)`);
        }
        limits = [minVal, maxVal];
      }
      let ratio: number | undefined;
      if (kv.ratio !== undefined) {
        if (kind !== 'gear') {
          throw new Error(`Option "ratio" is only valid on gear mates (got "${kind}")`);
        }
        const rVal = evalScalarExpr(kv.ratio, env, 'mate ratio');
        if (!Number.isFinite(rVal) || Math.abs(rVal) <= 1e-9) {
          throw new Error(`Invalid gear mate ratio "${kv.ratio}" (expected non-zero finite number)`);
        }
        ratio = rVal;
      }
      if (kind === 'gear') {
        const gA = gearNetwork.findGearForPartRef(partA);
        const gB = gearNetwork.findGearForPartRef(partB);
        const rkA = gearNetwork.findRackForPartRef(partA);
        const rkB = gearNetwork.findRackForPartRef(partB);
        const elemA = gA ?? rkA;
        const elemB = gB ?? rkB;
        if (elemA && elemB) {
          const isRackPair = Boolean(rkA || rkB);
          const pairLabel = isRackPair ? 'Gear-rack' : 'Gear';
          const matchesPairWarning = (w: string): boolean =>
            (w.includes(`"${elemA.id}"`) || w.includes(`"${elemA.partName}"`) || w.includes(`"${partA}"`)) &&
            (w.includes(`"${elemB.id}"`) || w.includes(`"${elemB.partName}"`) || w.includes(`"${partB}"`));

          if (Math.abs(elemA.module - elemB.module) > 1e-3 * Math.max(1, elemA.module, elemB.module)) {
            if (!warnings.some((w) => /module mismatch/i.test(w) && matchesPairWarning(w))) {
              warnings.push(
                `Line ${lineNo}: ${pairLabel} module mismatch in mate "${id}" between "${partA}" (module=${elemA.module}) and "${partB}" (module=${elemB.module}).`,
              );
            }
          }
          if (Math.abs(elemA.prim.pressureAngle - elemB.prim.pressureAngle) > 0.1) {
            if (!warnings.some((w) => /pressure_angle mismatch/i.test(w) && matchesPairWarning(w))) {
              warnings.push(
                `Line ${lineNo}: ${pairLabel} pressure_angle mismatch in mate "${id}" between "${partA}" (pressure_angle=${elemA.prim.pressureAngle}°) and "${partB}" (pressure_angle=${elemB.prim.pressureAngle}°).`,
              );
            }
          }
        }
        if (ratio === undefined) {
          if (gA && gB) {
            if (Math.abs(dot3(gA.axis, gB.axis)) < 1 - 1e-4) {
              warnings.push(
                `Line ${lineNo}: gear mate "${id}" connects non-parallel gears "${partA}" and "${partB}" without explicit ratio=.`,
              );
            }
            const axisSign = dot3(gA.axis, gB.axis) >= 0 ? 1 : -1;
            const senseSign = gA.internal !== gB.internal ? 1 : -1;
            ratio = senseSign * axisSign * (gA.teeth / gB.teeth);
          } else if ((gA && rkB) || (rkA && gB)) {
            const g = gA ?? gB!;
            const rk = rkB ?? rkA!;
            if (Math.abs(dot3(g.axis, rk.axis)) < 1 - 1e-4) {
              warnings.push(
                `Line ${lineNo}: gear mate "${id}" connects non-parallel gear/rack "${partA}" and "${partB}" without explicit ratio=.`,
              );
            }
            const tA = gA ? gA.teeth : rkA!.teeth;
            const tB = gB ? gB.teeth : rkB!.teeth;
            ratio = -(tA / tB);
          } else {
            const nonGearPart = !gA && !rkA ? partA : partB;
            warnings.push(
              `Line ${lineNo}: gear mate "${id}" references non-gear part "${nonGearPart}" without explicit ratio=; defaulting to ratio=-1.`,
            );
            ratio = -1;
          }
        }
      }
      if (kind === 'gear' && ratio !== undefined && (Math.abs(ratio) > 1000 || Math.abs(ratio) < 1e-3)) {
        warnings.push(
          `Line ${lineNo}: gear mate "${id}" has extreme ratio ${ratio} (expected magnitude within [0.001, 1000]).`,
        );
      }
      let effort: number | undefined;
      if (kv.effort !== undefined) {
        if (kind === 'fastened' || kind === 'gear') {
          throw new Error(`Option "effort" is not valid on "${kind}" mates`);
        }
        const eVal = evalScalarExpr(kv.effort, env, 'mate effort');
        if (!Number.isFinite(eVal) || eVal <= 0) {
          throw new Error(`Invalid mate effort "${kv.effort}" (expected positive finite number)`);
        }
        effort = eVal;
      }
      let velocity: number | undefined;
      if (kv.velocity !== undefined) {
        if (kind === 'fastened' || kind === 'gear') {
          throw new Error(`Option "velocity" is not valid on "${kind}" mates`);
        }
        const vVal = evalScalarExpr(kv.velocity, env, 'mate velocity');
        if (!Number.isFinite(vVal) || vVal <= 0) {
          throw new Error(`Invalid mate velocity "${kv.velocity}" (expected positive finite number)`);
        }
        velocity = vVal;
      }
      let damping: number | undefined;
      if (kv.damping !== undefined) {
        if (kind === 'fastened' || kind === 'gear') {
          throw new Error(`Option "damping" is not valid on "${kind}" mates`);
        }
        const dVal = evalScalarExpr(kv.damping, env, 'mate damping');
        if (!Number.isFinite(dVal) || dVal < 0) {
          throw new Error(`Invalid mate damping "${kv.damping}" (expected non-negative finite number)`);
        }
        damping = dVal;
      }
      matesList.push({
        id,
        kind,
        partA,
        partB,
        ...(axis ? { axis } : {}),
        ...(at ? { at } : {}),
        ...(limits ? { limits } : {}),
        ...(ratio !== undefined ? { ratio } : {}),
        ...(effort !== undefined ? { effort } : {}),
        ...(velocity !== undefined ? { velocity } : {}),
        ...(damping !== undefined ? { damping } : {}),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(/^Line \d+/i.test(msg) ? msg : `Line ${lineNo}: ${msg}`);
    }
  }
  return matesList;
}

export function parseStudySpecs(
  studyBlocks: readonly StudyBlock[],
  env: Readonly<Record<string, number>>,
  errors: string[],
): BarocadStudySpec[] {
  const studiesList: BarocadStudySpec[] = [];
  const seenStudyNames = new Set<string>();
  for (const sb of studyBlocks) {
    if (seenStudyNames.has(sb.name)) {
      errors.push(`Line ${sb.lineNo}: Duplicate study name "${sb.name}"`);
      continue;
    }
    seenStudyNames.add(sb.name);
    let material: BarocadStudyMaterial | undefined;
    const fixes: BarocadFaceDirection[] = [];
    const loads: BarocadStudyLoadSpec[] = [];
    const errCountBefore = errors.length;
    for (const { lineNo, text } of sb.bodyLines) {
      try {
        const stmt = parseStatement(text, lineNo);
        if (stmt.hasBlockColon || stmt.hasTopLevelComma) throw new Error(`Unrecognized study statement "${text}"`);
        const cmd = stmt.command.toLowerCase();
        const kv = statementKvToStrings(stmt);
        const kvCount = Object.keys(kv).length;
        if (cmd === 'material' && stmt.positional.length === 1 && kvCount === 0) {
          const rawMat = valueExprToRaw(stmt.positional[0]);
          const cand = rawMat.toLowerCase() as BarocadStudyMaterial;
          if (!VALID_STUDY_MATERIALS.has(cand)) throw new Error(`Invalid study material "${rawMat}" (expected steel | aluminum | pla | abs | titanium | carbon)`);
          material = cand;
          continue;
        }
        if (cmd === 'fix' && stmt.positional.length === 1 && kvCount === 0) {
          const rawFace = valueExprToRaw(stmt.positional[0]);
          const face = rawFace.toLowerCase() as BarocadFaceDirection;
          if (!VALID_FACE_DIRECTIONS.has(face)) throw new Error(`Invalid study fix face "${rawFace}" (expected top | bottom | front | back | left | right)`);
          if (loads.some((ld) => ld.on === face)) throw new Error(`study "${sb.name}" cannot apply both fix and load on face "${face}"`);
          if (!fixes.includes(face)) fixes.push(face);
          continue;
        }
        if (cmd === 'load' && stmt.positional.length === 3 && stmt.positional[1].kind === 'ident' && stmt.positional[1].name.toLowerCase() === 'on') {
          const forceRaw = valueExprToRaw(stmt.positional[0]);
          const faceRaw = valueExprToRaw(stmt.positional[2]);
          const forceN = evalScalarExpr(forceRaw, env, 'study load force');
          if (!Number.isFinite(forceN) || forceN <= 0) throw new Error(`study load requires positive finite forceN, got "${forceRaw}"`);
          const on = faceRaw.toLowerCase() as BarocadFaceDirection;
          if (!VALID_FACE_DIRECTIONS.has(on)) throw new Error(`Invalid study load face "${faceRaw}" (expected top | bottom | front | back | left | right)`);
          if (fixes.includes(on)) throw new Error(`study "${sb.name}" cannot apply both fix and load on face "${on}"`);
          assertAllowedKvKeys(kv, VALID_STUDY_LOAD_KEYS, 'study load');
          let dir: readonly [number, number, number] | undefined;
          if (kv.dir !== undefined) {
            const v = parseScalarVec3(kv.dir, env, [0, 0, 0], 'study load dir');
            if (Math.hypot(v[0], v[1], v[2]) <= 1e-9) throw new Error('study load dir=[dx,dy,dz] must be non-zero');
            dir = v;
          }
          loads.push({ forceN, on, ...(dir ? { dir } : {}) });
          continue;
        }
        throw new Error(`Unrecognized study statement "${text}"`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        errors.push(/^Line \d+/i.test(msg) ? msg : `Line ${lineNo}: ${msg}`);
      }
    }
    if (errors.length === errCountBefore && fixes.length === 0 && loads.length === 0) {
      errors.push(`Line ${sb.lineNo}: study "${sb.name}" must declare at least one fix or load`);
      continue;
    }
    studiesList.push({
      name: sb.name,
      ...(material ? { material } : {}),
      fixes,
      loads,
    });
  }
  return studiesList;
}

export function attachBodiesRenderAndMatesToDoc(
  doc: StudioDoc,
  emittedBodies: ReadonlyMap<string, BodyRecord>,
  initialRenderSpec: BarocadRenderSpec | undefined,
  matesList: readonly BarocadMateSpec[],
  checksList: readonly BarocadCheckResult[] = [],
  paramsList: readonly BarocadParam[] = [],
  materialsMap?: ReadonlyMap<string, BarocadMaterialDef>,
  calloutsList: readonly BarocadCalloutSpec[] = [],
  warningsOut?: string[],
): { expectedBodyCount: number; renderSpec: BarocadRenderSpec | undefined } {
  const paramMetaEntries: Record<string, StudioDocParameterMeta> = {};
  for (const p of paramsList) {
    if (
      p.min !== undefined ||
      p.max !== undefined ||
      p.dimensionType !== undefined ||
      p.unit !== undefined ||
      p.label !== undefined
    ) {
      paramMetaEntries[p.name] = {
        ...(p.min !== undefined ? { min: p.min } : {}),
        ...(p.max !== undefined ? { max: p.max } : {}),
        ...(p.dimensionType ? { dimensionType: p.dimensionType } : {}),
        ...(p.unit ? { unit: p.unit } : {}),
        ...(p.label ? { label: p.label } : {}),
      };
    }
  }
  if (Object.keys(paramMetaEntries).length > 0) {
    doc.parameterMeta = paramMetaEntries;
  }
  if (checksList.length > 0) {
    doc.checks = checksList.map((c) => ({
      expr: c.expr,
      passed: c.passed,
      lhs: c.lhs,
      rhs: c.rhs,
    }));
  }
  const bodyLooks: Record<string, { name: string; color?: string; faces?: Record<string, string> }> = {};
  const bodyAppearances: Record<string, BarocadBodyAppearanceSpec> = {};
  const faceMaterialMeta: Record<string, string> = {};
  const faceMatDefMeta: Record<string, string> = {};
  let expectedBodyCount = 0;

  for (const [id, rec] of emittedBodies) {
    const sides: readonly Side[] = rec.side && rec.side !== 'solid'
      ? [rec.side]
      : rec.partCount && rec.partCount > 1
        ? Array.from({ length: rec.partCount }, (_, k) => `part${k}` as const)
        : ['solid'];
    expectedBodyCount += sides.length;
    for (let k = 0; k < sides.length; k++) {
      const side = sides[k];
      const key = bodyKey({ node: rec.nodeIdx, side }, doc.nodes);
      const label = sides.length > 1 ? `${id}_${k + 1}` : id;
      const hasFaceColors = sides.length === 1 && rec.faceColors && Object.keys(rec.faceColors).length > 0;
      bodyLooks[key] = {
        name: label,
        ...(rec.color ? { color: rec.color } : {}),
        ...(hasFaceColors ? { faces: { ...rec.faceColors } } : {}),
      };
      if (sides.length === 1 && (rec.decalOf || rec.decalTargetNodeIdx !== undefined)) {
        const hostRec = rec.decalOf ? emittedBodies.get(rec.decalOf) : undefined;
        const hostKey = hostRec
          ? bodyKey({ node: hostRec.nodeIdx, side: hostRec.side ?? 'solid' }, doc.nodes)
          : rec.decalTargetNodeIdx !== undefined
            ? bodyKey({ node: rec.decalTargetNodeIdx, side: 'solid' }, doc.nodes)
            : undefined;
        if (hostKey) {
          faceMaterialMeta[`barocad:decal:${key}`] = hostKey;
          if (rec.decalScaleTicks) {
            faceMaterialMeta[`barocad:scaleTicks:${key}`] = JSON.stringify({
              targetKey: hostKey,
              ...rec.decalScaleTicks,
            });
          }
          if (rec.decalText) {
            faceMaterialMeta[`barocad:textDecal:${key}`] = JSON.stringify({
              targetKey: hostKey,
              ...rec.decalText,
            });
          }
        }
      }
      if (sides.length === 1 && rec.faceMaterials) {
        for (const [faceName, matName] of Object.entries(rec.faceMaterials)) {
          faceMaterialMeta[`barocad:faceMaterial:${key}:${faceName}`] = matName;
          const matDef = materialsMap?.get(matName);
          if (matDef && !faceMatDefMeta[`barocad:faceMatDef:${matName}`]) {
            faceMatDefMeta[`barocad:faceMatDef:${matName}`] = JSON.stringify({
              base: matDef.base,
              ...(matDef.metalness !== undefined ? { metalness: matDef.metalness } : {}),
              ...(matDef.roughness !== undefined ? { roughness: matDef.roughness } : {}),
              ...(matDef.opacity !== undefined ? { opacity: matDef.opacity } : {}),
              ...(matDef.clearcoat !== undefined ? { clearcoat: matDef.clearcoat } : {}),
              ...(matDef.clearcoatRoughness !== undefined ? { clearcoat_roughness: matDef.clearcoatRoughness } : {}),
              ...(matDef.transmission !== undefined ? { transmission: matDef.transmission } : {}),
              ...(matDef.ior !== undefined ? { ior: matDef.ior } : {}),
              ...(matDef.film !== undefined ? { film: matDef.film } : {}),
              ...(matDef.emissive !== undefined ? { emissive: matDef.emissive } : {}),
              ...(matDef.emissiveStrength !== undefined ? { emissive_strength: matDef.emissiveStrength } : {}),
              ...(matDef.finish && matDef.finish !== 'none' ? {
                finish: matDef.finish,
                ...(matDef.finishScale !== undefined ? { finish_scale: matDef.finishScale } : {}),
                ...(matDef.finishStrength !== undefined ? { finish_strength: matDef.finishStrength } : {}),
                ...(matDef.finishAxis !== undefined ? { finish_axis: matDef.finishAxis[0] > 0.5 ? 'x' : matDef.finishAxis[1] > 0.5 ? 'y' : 'z' } : {}),
                ...(matDef.brushDir !== undefined ? { brush_dir: matDef.brushDir } : {}),
                ...(matDef.mapping !== undefined ? { mapping: matDef.mapping } : {}),
              } : {}),
              ...(matDef.alphaCutoff !== undefined && matDef.alphaCutoff > 0 ? { open_area: matDef.alphaCutoff } : {}),
            });
          }
        }
      }
      if (rec.material) {
        bodyAppearances[key] = {
          color: rec.color ?? rec.material.base,
          ...(rec.material.metalness !== undefined ? { metallic: rec.material.metalness } : {}),
          ...(rec.material.roughness !== undefined ? { roughness: rec.material.roughness } : {}),
          ...(rec.material.opacity !== undefined ? { opacity: rec.material.opacity } : {}),
          ...(rec.material.clearcoat !== undefined ? { clearcoat: rec.material.clearcoat } : {}),
          ...(rec.material.clearcoatRoughness !== undefined ? { clearcoatRoughness: rec.material.clearcoatRoughness } : {}),
          ...(rec.material.transmission !== undefined ? { transmission: rec.material.transmission } : {}),
          ...(rec.material.ior !== undefined ? { ior: rec.material.ior } : {}),
          ...(rec.material.film !== undefined ? { film: rec.material.film } : {}),
          ...(rec.material.emissive !== undefined ? { emissive: rec.material.emissive } : {}),
          ...(rec.material.emissiveStrength !== undefined ? { emissiveStrength: rec.material.emissiveStrength } : {}),
          ...(rec.material.finish && rec.material.finish !== 'none' ? {
            finish: rec.material.finish,
            ...(rec.material.finishScale !== undefined ? { finishScale: rec.material.finishScale } : {}),
            ...(rec.material.finishStrength !== undefined ? { finishStrength: rec.material.finishStrength } : {}),
            ...(rec.material.finishAxis !== undefined ? { finishAxis: rec.material.finishAxis } : {}),
            ...(rec.material.brushDir !== undefined ? { brushDir: rec.material.brushDir } : {}),
            ...(rec.material.mapping !== undefined ? { mapping: rec.material.mapping } : {}),
          } : {}),
          ...(rec.material.alphaCutoff !== undefined && rec.material.alphaCutoff > 0 ? { alphaCutoff: rec.material.alphaCutoff } : {}),
        };
      }
    }
  }
  if (Object.keys(bodyLooks).length > 0) doc.bodies = bodyLooks;

  let renderSpec = initialRenderSpec;
  if (renderSpec?.isolate && renderSpec.isolate.targets.length > 0) {
    const allBodyIds = Object.values(bodyLooks).map((b) => b.name);
    const resolvedTargets: string[] = [];
    for (const rawTarget of renderSpec.isolate.targets) {
      const exactOrPrefix = allBodyIds.some(
        (id) => id === rawTarget || id.startsWith(`${rawTarget}.`) || id.startsWith(`${rawTarget}_`),
      );
      if (exactOrPrefix) {
        if (!resolvedTargets.includes(rawTarget)) resolvedTargets.push(rawTarget);
        continue;
      }
      if (!rawTarget.includes('.')) {
        const suffixHits = allBodyIds.filter((id) => id.endsWith(`.${rawTarget}`));
        if (suffixHits.length === 1) {
          if (!resolvedTargets.includes(suffixHits[0])) resolvedTargets.push(suffixHits[0]);
          continue;
        }
        if (suffixHits.length > 1) {
          warningsOut?.push(
            `render: isolate target "${rawTarget}" is ambiguous across multiple parts (candidates: ${suffixHits.slice(0, 8).join(', ')}); use a qualified body ID`,
          );
          continue;
        }
      }
      const candStr = allBodyIds.length > 0 ? ` (candidates: ${allBodyIds.slice(0, 8).join(', ')})` : '';
      warningsOut?.push(`render: isolate target "${rawTarget}" matched no body in scene${candStr}`);
    }
    if (resolvedTargets.length > 0) {
      renderSpec = { ...renderSpec, isolate: { ...renderSpec.isolate, targets: resolvedTargets } };
    } else {
      const { isolate: _omitted, ...restRender } = renderSpec;
      void _omitted;
      renderSpec = Object.keys(restRender).length > 0 ? restRender : undefined;
    }
  }
  if (Object.keys(bodyAppearances).length > 0) {
    renderSpec = { ...(renderSpec ?? {}), bodyAppearances };
  }

  const hasFaceMatMeta = Object.keys(faceMaterialMeta).length > 0 || Object.keys(faceMatDefMeta).length > 0 || calloutsList.length > 0;
  if (renderSpec || hasFaceMatMeta) {
    const effRenderSpec = renderSpec ?? {};
    const renderMaterialsMeta: Record<string, string> = {
      ...faceMatDefMeta,
      ...faceMaterialMeta,
      ...(!renderSpec ? { 'barocad:syntheticRender': 'true' } : {}),
    };
    if (calloutsList.length > 0) {
      renderMaterialsMeta['barocad:callouts'] = JSON.stringify(calloutsList);
    }
    const appearances: RenderSettings['appearances'] = {};
    if (effRenderSpec.bodyAppearances) {
      for (const [bKey, app] of Object.entries(effRenderSpec.bodyAppearances)) {
        const preset = app.finish ? FINISH_PRESET_DEFAULTS[app.finish] : undefined;
        appearances[bKey] = {
          color: app.color as Hex,
          metallic: app.metallic ?? 0.1,
          roughness: app.roughness ?? 0.35,
          opacity: app.opacity ?? 1,
          ...(app.clearcoat !== undefined ? { clearcoat: app.clearcoat } : {}),
          ...(app.transmission !== undefined ? { transmission: app.transmission } : {}),
          ...(app.ior !== undefined ? { ior: app.ior } : {}),
          ...(app.film !== undefined ? { film: app.film } : {}),
          ...(app.finish && preset ? {
            finish: {
              kind: app.finish,
              scale: app.finishScale ?? preset.scale,
              strength: app.finishStrength ?? preset.strength,
              ...(app.finishAxis ? { axis: [app.finishAxis[0], app.finishAxis[1], app.finishAxis[2]] as [number, number, number] } : {}),
              ...(app.brushDir ? { brushDir: app.brushDir } : {}),
              ...(app.mapping ? { mapping: app.mapping } : {}),
            },
          } : {}),
        };
        if (app.clearcoatRoughness !== undefined) {
          renderMaterialsMeta[`barocad:clearcoatRoughness:${bKey}`] = String(app.clearcoatRoughness);
        }
        if (app.alphaCutoff !== undefined && app.alphaCutoff > 0) {
          renderMaterialsMeta[`barocad:alphaCutoff:${bKey}`] = String(app.alphaCutoff);
        }
        if (app.emissive) {
          renderMaterialsMeta[`barocad:emissive:${bKey}`] = app.emissive;
          if (app.emissiveStrength !== undefined) {
            renderMaterialsMeta[`barocad:emissiveStrength:${bKey}`] = String(app.emissiveStrength);
          }
        }
      }
    }
    if (effRenderSpec.look) renderMaterialsMeta['barocad:look'] = effRenderSpec.look;
    if (effRenderSpec.rim !== undefined) renderMaterialsMeta['barocad:rim'] = String(effRenderSpec.rim);
    if (effRenderSpec.edgeBevelMm !== undefined) renderMaterialsMeta['barocad:edgeBevelMm'] = String(effRenderSpec.edgeBevelMm);
    if (effRenderSpec.camera) renderMaterialsMeta['barocad:camera'] = effRenderSpec.camera;
    if (effRenderSpec.cameraPos) renderMaterialsMeta['barocad:cameraPos'] = effRenderSpec.cameraPos.join(',');
    if (effRenderSpec.cameraTarget) renderMaterialsMeta['barocad:cameraTarget'] = effRenderSpec.cameraTarget.join(',');
    if (effRenderSpec.isolate) renderMaterialsMeta['barocad:isolate'] = JSON.stringify(effRenderSpec.isolate);
    if (effRenderSpec.floor) renderMaterialsMeta['barocad:floor'] = effRenderSpec.floor;
    if (effRenderSpec.section?.flip) renderMaterialsMeta['barocad:sectionFlip'] = 'true';
    if (effRenderSpec.section?.outline) renderMaterialsMeta['barocad:sectionOutline'] = effRenderSpec.section.outline;
    if (effRenderSpec.section?.outlineWidth !== undefined) renderMaterialsMeta['barocad:sectionOutlineWidth'] = String(effRenderSpec.section.outlineWidth);
    if (effRenderSpec.turntable) {
      renderMaterialsMeta['barocad:turntable'] = effRenderSpec.turntable.enabled ? 'true' : 'false';
      if (effRenderSpec.turntable.seconds !== undefined) {
        renderMaterialsMeta['barocad:turntableSeconds'] = String(effRenderSpec.turntable.seconds);
      }
    }
    if (effRenderSpec.output) {
      renderMaterialsMeta['barocad:output'] = effRenderSpec.output.format
        ? `${effRenderSpec.output.resolution}:${effRenderSpec.output.format}`
        : effRenderSpec.output.resolution;
    }
    const bgHex = (effRenderSpec.background ?? '#0f172a') as Hex;
    doc.render = {
      version: 1,
      appearances,
      defaultAppearance: {
        color: '#94a3b8',
        metallic: 0.1,
        roughness: effRenderSpec.roughness ?? 0.35,
        opacity: 1,
      },
      lights: [],
      environment: {
        top: bgHex,
        bottom: '#0f172a',
        ambient: 0.4,
        exposure: effRenderSpec.exposure ?? 1.0,
        toneMapping: 'aces',
        occlusion: true,
        ground: effRenderSpec.groundShadow ?? true,
        grid: false,
        edges: false,
      },
      camera: effRenderSpec.fov !== undefined || effRenderSpec.cameraTarget !== undefined
        ? {
            target: effRenderSpec.cameraTarget
              ? [effRenderSpec.cameraTarget[0], effRenderSpec.cameraTarget[1], effRenderSpec.cameraTarget[2]]
              : [0, 0, 0],
            distance: 200,
            yaw: 45,
            pitch: 30,
            fovY: effRenderSpec.fov ?? 45,
            ortho: false,
          }
        : null,
      materials: renderMaterialsMeta,
      scene: effRenderSpec.look ?? 'studio',
      sceneScale: 1,
      animation: {
        duration: effRenderSpec.turntable?.seconds ?? 1,
        tracks: {},
        turntable: effRenderSpec.turntable?.enabled ?? false,
      },
    };
    if (effRenderSpec.section) {
      const secAxis = effRenderSpec.section.axis;
      const nSign = effRenderSpec.section.flip ? -1 : 1;
      const normal: [number, number, number] = secAxis === 'x' ? [nSign, 0, 0] : secAxis === 'y' ? [0, nSign, 0] : [0, 0, nSign];
      const sectionView: SectionView = {
        id: 'barocad-section',
        name: `Section ${secAxis.toUpperCase()}`,
        mode: 'plane',
        active: true,
        planes: [{ axis: secAxis, normal, offset: effRenderSpec.section.offset }],
      };
      doc.sectionViews = [sectionView];
    }
  }

  attachMatesAndRobotToDoc(doc, matesList);

  return { expectedBodyCount, renderSpec };
}

export function attachSimulationStudiesToDoc(
  doc: StudioDoc,
  studiesList: readonly BarocadStudySpec[],
  primaryBodyKey: string,
): void {
  if (studiesList.length === 0) return;
  doc.barocadStudies = studiesList.map((st) => ({
    name: st.name,
    ...(st.material ? { material: st.material } : {}),
    fixes: [...st.fixes],
    loads: st.loads.map((ld) => ({
      forceN: ld.forceN,
      on: ld.on,
      ...(ld.dir ? { dir: [ld.dir[0], ld.dir[1], ld.dir[2]] as const } : {}),
    })),
  }));
  const primaryStudy = studiesList[0];
  const simMaterialMap: Record<BarocadStudyMaterial, SimulationMaterialId> = {
    steel: 'steel-a36',
    aluminum: 'aluminum-6061',
    titanium: 'titanium-ti6al4v',
    abs: 'abs',
    pla: 'abs',
    carbon: 'abs',
  };
  const simDirOf = (dir?: readonly [number, number, number]): SimulationLoadDirection => {
    if (!dir) return 'normal';
    const [dx, dy, dz] = dir;
    const ax = Math.abs(dx);
    const ay = Math.abs(dy);
    const az = Math.abs(dz);
    if (ax >= ay && ax >= az) return dx >= 0 ? '+x' : '-x';
    if (ay >= az) return dy >= 0 ? '+y' : '-y';
    return dz >= 0 ? '+z' : '-z';
  };
  const simLoads: SimulationForceLoad[] = primaryStudy.loads.map((ld, idx) => ({
    id: `${primaryStudy.name}_load_${idx + 1}`,
    target: { bodyKey: primaryBodyKey, face: ld.on },
    magnitudeN: ld.forceN,
    direction: simDirOf(ld.dir),
  }));
  doc.simulation = {
    version: 1,
    material: primaryStudy.material ? simMaterialMap[primaryStudy.material] : 'steel-a36',
    fixedFaces: primaryStudy.fixes.map((face) => ({ bodyKey: primaryBodyKey, face })),
    loads: simLoads,
  };
}
