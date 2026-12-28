import type { DocPlane, LoftSection, SweepCurvePath } from '@barocss/cad-model/doc';
import {
  cloneEnvWithSymbols,
  combineAdditiveDim,
  evaluateBarocadExprDetailed,
  getOrAttachEnvSymbols,
} from '../expr.js';
import type { BarocadAnchorSpec, BarocadCheckResult, BarocadFlexPipeSpec, BarocadMaterialDef, BarocadParam } from '../types.js';
import { resolvePointRefOrVec3, tryEmitAnchorStatement } from './anchorHelpers.js';
import { containsAssemblyQuery, type DeferredAssemblyCheckSpec } from '../assemblyClearance.js';
import { emitScopedBodyWithMirror } from './placeTransforms.js';
import { tryEmitBodyModifierStatement } from './featureModifiers.js';
import { tryEmitFlexPipeStatement } from './flexPipeBuilders.js';
import { tryEmitGearOrRackStatement } from './gearAndRackBuilders.js';
import { tryEmitMechanicalElementStatement, type BarocadBearingRow } from './mechanicalElementBuilders.js';
import { tryEmitDriveOrSpringStatement, type BarocadDriveRow } from './driveHardwareBuilders.js';
import { tryEmitLinkageOrSealStatement, type BarocadOringRow } from './linkageHardwareBuilders.js';
import { tryEmitWave7bMechanicalStatement, type BarocadRingRow } from './wave7bMechanicalBuilders.js';
import { tryEmitEnclosureJoineryStatement, type BarocadConnectorRow } from './enclosureJoineryBuilders.js';
import { tryEmitSheetAndFrameExtStatement } from './sheetAndFrameExtBuilders.js';
import { tryEmitDirectShapingStatement } from './directShapingBuilders.js';
import { tryEmitPlasticFeatureStatement } from './plasticFeatureBuilders.js';
import { tryEmitSheetMetalStatement } from './sheetMetalBuilders.js';
import { tryEmitFrameStatement } from './frameBuilders.js';
import { tryEmitClassASurfacingStatement } from './classASurfacingBuilders.js';
import { tryEmitWave7AStatement } from './wave7aSurfacingBuilders.js';
import { tryEmitSubdSculptStatement } from './subdSculptBuilders.js';
import { tryEmitSurfaceOrSubdStatement } from './surfaceAndSubdBuilders.js';
import { pushSketchNodeForRef, resolveSketchPlaneTarget, tryEmitWave7dStatement } from './wave7dPatternsPlanesBuilders.js';
import {
  elevateStraightPathForSectionLaw,
  parseLoftGuideOption,
  parseLoftGuidesOption,
  parseSweepSectionLaw,
} from './sculptingHelpers.js';
import { splitTopLevelComparison, tryEmitParamLetOrFnDeclaration } from './paramAndFormulaDeclarations.js';
import {
  assertAllowedKvKeys,
  buildSketchPlane,
  cross3,
  diagnoseStatementIdentifierError,
  dot3,
  evalAngleExpr,
  evalLengthExpr,
  evalScalarExpr,
  parseAngleVec3,
  parseColor,
  parseIdent,
  parseKvArgs,
  parseStrictBool,
  parseVec3,
  planeFor,
} from './parseHelpers.js';
import {
  buildFilletedPolylineSweepCurvePath,
  buildPolylineSweepCurvePath,
  buildSmoothSweepCurvePath,
  parsePathSpec,
} from './pathAndSweepBuilders.js';
import { tryEmitPrimitiveOrPipeDomeStrut } from './pipeDomeStrutBuilders.js';
import { tryEmitScaleTicksStatement } from './scaleTicksBuilder.js';
import {
  buildEllipseSketchNode,
  buildPolygonSketchNode,
  buildSlotSketchNode,
  buildSplineSketchSpec,
  computeProfileRadialExtent,
  offsetSketchToXYPlane,
  validateAndBuildRectSketch,
} from './sketchBuilders.js';
import { applyCurveChainCommand, flushCurveChainSketch, isCurveChainSketchCommand, type SketchCurveChainState } from './sketchCurveChain.js';
import type {
  AnalyticSectionSpec,
  BodyRecord,
  GeometryScopeSpec,
  LoftShellMeta,
  PendingGearPrim,
  PendingRackPrim,
  PlaneRecord,
  SketchRecord,
  SliceEvaluatorContext,
  SourceLine,
} from './types.js';

export const MAX_TOTAL_DOC_NODES = 16384;

const VALID_MATERIAL_KEYS: ReadonlySet<string> = new Set([
  'base', 'color', 'metalness', 'metallic', 'roughness', 'opacity', 'clearcoat', 'emissive', 'emissive_strength',
  'finish', 'finish_scale', 'finish_strength', 'finish_axis',
  'transmission', 'ior', 'film',
]);
const VALID_MATERIAL_FINISHES: ReadonlySet<string> = new Set([
  'none', 'carbon_weave', 'brushed_metal', 'cast_grain', 'knurled', 'leather_grain',
  'bead_blasted', 'straight_knurl', 'wire_mesh', 'wood_grain',
  'cast', 'sand-cast', 'machined', 'turned', 'brushed', 'blasted',
]);
const VALID_SKETCH_KEYS: ReadonlySet<string> = new Set(['at', 'rot', 'tilt']);
const VALID_RECT_KEYS: ReadonlySet<string> = new Set(['w', 'width', 'h', 'height', 'cx', 'cy', 'r']);
const VALID_RECT_SLOT_KEYS: ReadonlySet<string> = new Set(['w', 'width', 'h', 'height', 'cx', 'cy']);
const VALID_CIRCLE_KEYS: ReadonlySet<string> = new Set(['r', 'radius', 'd', 'cx', 'cy']);
const VALID_ELLIPSE_KEYS: ReadonlySet<string> = new Set(['rx', 'a', 'ry', 'b', 'cx', 'cy']);
const VALID_EXTRUDE_KEYS: ReadonlySet<string> = new Set([
  'depth', 'h', 'height', 'symmetric', 'at', 'rot', 'color', 'material',
]);
const VALID_REVOLVE_KEYS: ReadonlySet<string> = new Set([
  'axis', 'angle', 'at', 'rot', 'color', 'material',
]);
const VALID_LOFT_KEYS: ReadonlySet<string> = new Set([
  'smooth', 'guide', 'guides', 'at', 'rot', 'color', 'material',
]);
const VALID_SWEEP_KEYS: ReadonlySet<string> = new Set([
  'profile', 'path', 'smooth', 'twist', 'scale', 'at', 'rot', 'color', 'material',
]);

export interface GeometryEmitterState {
  readonly topEnv: Record<string, number>;
  readonly paramEnv: Record<string, number>;
  readonly declaredTopVars: Set<string>;
  readonly params: BarocadParam[];
  readonly checks: BarocadCheckResult[];
  readonly deferredAssemblyChecks?: DeferredAssemblyCheckSpec[];
  readonly materialsMap: Map<string, BarocadMaterialDef>;
  readonly materialLineByName: Map<string, number>;
  readonly materialsList: BarocadMaterialDef[];
  readonly emittedBodies: Map<string, BodyRecord>;
  readonly pendingGearsByExtrudeIdx: Map<number, PendingGearPrim>;
  readonly pendingRacksByExtrudeIdx: Map<number, PendingRackPrim>;
  readonly bearingRowsMap: Map<string, BarocadBearingRow>;
  readonly driveRowsMap: Map<string, BarocadDriveRow>;
  readonly oringRowsMap: Map<string, BarocadOringRow>;
  readonly ringRowsMap: Map<string, BarocadRingRow>;
  readonly connectorRowsMap: Map<string, BarocadConnectorRow>;
  readonly flexPipesList: BarocadFlexPipeSpec[];
  readonly anchorsMap?: Map<string, BarocadAnchorSpec>;
  readonly errors: string[];
  readonly sliceCtx: SliceEvaluatorContext;
}

function pushUniqueStateError(errors: string[], msg: string): void {
  if (!errors.includes(msg)) {
    errors.push(msg);
  }
}

function resolveRevolveAxisForSketch(
  axisRaw: string | undefined,
  sk: SketchRecord,
): 'x' | 'y' {
  if (axisRaw === undefined) return 'y';
  const cleaned = axisRaw.replace(/^["']|["']$/g, '').trim().toLowerCase();
  if (cleaned === 'x' || cleaned === 'y') return cleaned;
  if (cleaned === 'z') {
    const yAxis = cross3(sk.plane.normal, sk.plane.xAxis);
    const dx = dot3([0, 0, 1], sk.plane.xAxis);
    const dy = dot3([0, 0, 1], yAxis);
    if (Math.abs(dy) >= 1 - 1e-6) return 'y';
    if (Math.abs(dx) >= 1 - 1e-6) return 'x';
    throw new Error(
      `Invalid revolve axis "z" on ${sk.planeName} sketch (world Z axis does not align with sketch x or y axis; expected x | y)`,
    );
  }
  throw new Error(`Invalid revolve axis "${axisRaw}" (expected x | y | z)`);
}

function recordNodeBudgetError(errors: string[], lineNo?: number): void {
  if (errors.some((e) => e.includes(`maximum limit of ${MAX_TOTAL_DOC_NODES} geometry nodes`))) {
    return;
  }
  const prefix = lineNo !== undefined ? `Line ${lineNo}: ` : '';
  errors.push(`${prefix}Model exceeded maximum limit of ${MAX_TOTAL_DOC_NODES} geometry nodes`);
}

export function emitGeometryLines(
  lines: readonly SourceLine[],
  scope: GeometryScopeSpec,
  state: GeometryEmitterState,
): void {
  const { sliceCtx } = state;
  if (sliceCtx.nodes.length > MAX_TOTAL_DOC_NODES) {
    recordNodeBudgetError(state.errors, lines[0]?.lineNo);
    return;
  }

  getOrAttachEnvSymbols(state.topEnv);
  const env: Record<string, number> = scope.isPartScope
    ? cloneEnvWithSymbols(state.topEnv)
    : state.topEnv;
  const declaredVars: Set<string> = scope.isPartScope ? new Set(state.declaredTopVars) : state.declaredTopVars;
  const sketches = new Map<string, SketchRecord>();
  const planes = new Map<string, PlaneRecord>();
  const failedSketches = new Set<string>();
  const localBodies = new Map<string, BodyRecord>();
  const localAnchors = new Map<string, BarocadAnchorSpec>();
  const anchorScope: GeometryScopeSpec = {
    ...scope,
    anchors: state.anchorsMap,
    localAnchors,
  };
  let activeSketch: {
    id: string;
    planeName: 'xy' | 'xz' | 'yz';
    origin: [number, number, number];
    rot: [number, number, number];
    tilt: number;
    plane: DocPlane;
    planeRef?: number;
    indent: number;
    failed?: boolean;
    curveChain?: SketchCurveChainState;
  } | null = null;

  for (const { lineNo, indent, text } of lines) {
    try {
      if (sliceCtx.nodes.length > MAX_TOTAL_DOC_NODES) {
        recordNodeBudgetError(state.errors, lineNo);
        return;
      }

      if (activeSketch && indent > activeSketch.indent) {
        if (activeSketch.failed) {
          continue;
        }
        const plane = activeSketch.plane;
        try {
          if (isCurveChainSketchCommand(text)) {
            applyCurveChainCommand(text, env, activeSketch, sketches);
          } else if (activeSketch.curveChain) {
            throw new Error('Cannot mix single-primitive sketch statements with curve chain commands');
          } else if (/^rect\b/i.test(text)) {
            const kv = parseKvArgs(text.replace(/^rect\b/i, ''));
            assertAllowedKvKeys(kv, VALID_RECT_KEYS, 'rect');
            const wRaw = kv.w ?? kv.width;
            const hRaw = kv.h ?? kv.height;
            if (wRaw === undefined || hRaw === undefined) throw new Error('rect requires w=<mm> and h=<mm>');
            const w = evalLengthExpr(wRaw, env, 'rect w');
            const h = evalLengthExpr(hRaw, env, 'rect h');
            const r = kv.r !== undefined ? evalLengthExpr(kv.r, env, 'rect r') : 0;
            const cx = kv.cx ? evalLengthExpr(kv.cx, env, 'rect cx') : 0;
            const cy = kv.cy ? evalLengthExpr(kv.cy, env, 'rect cy') : 0;
            const built = validateAndBuildRectSketch(w, h, r, cx, cy, plane);
            sketches.set(activeSketch.id, {
              planeName: activeSketch.planeName,
              origin: activeSketch.origin,
              rot: activeSketch.rot,
              tilt: activeSketch.tilt,
              plane,
              ...built,
            });
          } else if (/^circle\b/i.test(text)) {
            const kv = parseKvArgs(text.replace(/^circle\b/i, ''));
            assertAllowedKvKeys(kv, VALID_CIRCLE_KEYS, 'circle');
            const r = kv.r ?? kv.radius
              ? evalLengthExpr((kv.r ?? kv.radius)!, env, 'circle r')
              : kv.d
                ? evalLengthExpr(kv.d, env, 'circle d') / 2
                : NaN;
            const cx = kv.cx ? evalLengthExpr(kv.cx, env, 'circle cx') : 0;
            const cy = kv.cy ? evalLengthExpr(kv.cy, env, 'circle cy') : 0;
            if (!Number.isFinite(r) || r <= 0) throw new Error('circle requires positive r');
            sketches.set(activeSketch.id, {
              planeName: activeSketch.planeName,
              origin: activeSketch.origin,
              rot: activeSketch.rot,
              tilt: activeSketch.tilt,
              plane,
              analyticSpec: { kind: 'circle', r, cx, cy },
              profileNode: { kind: 'sketch', profile: 'circle', center: [cx, cy], radius: r, plane },
            });
          } else if (/^slot\b/i.test(text)) {
            const kv = parseKvArgs(text.replace(/^slot\b/i, ''));
            assertAllowedKvKeys(kv, VALID_RECT_SLOT_KEYS, 'slot');
            const wRaw = kv.w ?? kv.width;
            const hRaw = kv.h ?? kv.height;
            if (wRaw === undefined || hRaw === undefined) throw new Error('slot requires w=<mm> and h=<mm>');
            const w = evalLengthExpr(wRaw, env, 'slot w');
            const h = evalLengthExpr(hRaw, env, 'slot h');
            const cx = kv.cx ? evalLengthExpr(kv.cx, env, 'slot cx') : 0;
            const cy = kv.cy ? evalLengthExpr(kv.cy, env, 'slot cy') : 0;
            if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
              throw new Error('slot requires positive w and h');
            }
            sketches.set(activeSketch.id, {
              planeName: activeSketch.planeName,
              origin: activeSketch.origin,
              rot: activeSketch.rot,
              tilt: activeSketch.tilt,
              plane,
              analyticSpec: { kind: 'slot', w, h, cx, cy },
              profileNode: buildSlotSketchNode(w, h, cx, cy, plane),
            });
          } else if (/^ellipse\b/i.test(text)) {
            const kv = parseKvArgs(text.replace(/^ellipse\b/i, ''));
            assertAllowedKvKeys(kv, VALID_ELLIPSE_KEYS, 'ellipse');
            const rxRaw = kv.rx ?? kv.a;
            const ryRaw = kv.ry ?? kv.b;
            if (rxRaw === undefined || ryRaw === undefined) throw new Error('ellipse requires rx=<mm> and ry=<mm>');
            const rx = evalLengthExpr(rxRaw, env, 'ellipse rx');
            const ry = evalLengthExpr(ryRaw, env, 'ellipse ry');
            const cx = kv.cx ? evalLengthExpr(kv.cx, env, 'ellipse cx') : 0;
            const cy = kv.cy ? evalLengthExpr(kv.cy, env, 'ellipse cy') : 0;
            if (!Number.isFinite(rx) || !Number.isFinite(ry) || rx <= 0 || ry <= 0) {
              throw new Error('ellipse requires positive rx and ry');
            }
            sketches.set(activeSketch.id, {
              planeName: activeSketch.planeName,
              origin: activeSketch.origin,
              rot: activeSketch.rot,
              tilt: activeSketch.tilt,
              plane,
              analyticSpec: { kind: 'ellipse', rx, ry, cx, cy },
              profileNode: buildEllipseSketchNode(rx, ry, cx, cy, plane),
            });
          } else if (/^path\b/i.test(text)) {
            const parsedPath = parsePathSpec(text.replace(/^path\b\s*/i, ''), env, plane, activeSketch.rot);
            sketches.set(activeSketch.id, {
              planeName: activeSketch.planeName,
              origin: activeSketch.origin,
              rot: activeSketch.rot,
              tilt: activeSketch.tilt,
              plane,
              profileNode: { kind: 'sketch', profile: 'polygon', points: parsedPath.points2D, closed: false, plane },
              isPath: true,
              pathPoints3D: parsedPath.points3D,
              pathSmooth: parsedPath.smooth,
              ...(parsedPath.cornerR !== undefined ? { pathCornerR: parsedPath.cornerR } : {}),
            });
          } else if (/^polygon\b/i.test(text)) {
            const profileNode = buildPolygonSketchNode(text.replace(/^polygon\b\s*/i, ''), env, plane);
            sketches.set(activeSketch.id, {
              planeName: activeSketch.planeName,
              origin: activeSketch.origin,
              rot: activeSketch.rot,
              tilt: activeSketch.tilt,
              plane,
              profileNode,
            });
          } else if (/^spline\b/i.test(text)) {
            const built = buildSplineSketchSpec(text.replace(/^spline\b\s*/i, ''), env, plane);
            sketches.set(activeSketch.id, {
              planeName: activeSketch.planeName,
              origin: activeSketch.origin,
              rot: activeSketch.rot,
              tilt: activeSketch.tilt,
              plane,
              profileNode: built.profileNode,
              ...(!built.closed
                ? {
                    isPath: true,
                    pathPoints3D: built.openPoints3D,
                    pathSmooth: true,
                    splineSweepPath: built.openSweepPath,
                  }
                : {}),
            });
          } else {
            throw new Error(`Unknown sketch primitive "${text}"`);
          }
          if (activeSketch.planeRef !== undefined && sketches.has(activeSketch.id)) sketches.get(activeSketch.id)!.planeRef = activeSketch.planeRef;
        } catch (sketchErr) {
          failedSketches.add(activeSketch.id);
          sketches.delete(activeSketch.id);
          throw sketchErr;
        }
        continue;
      }
      flushCurveChainSketch(activeSketch, sketches, failedSketches, state.errors);
      activeSketch = null;

      if (
        tryEmitParamLetOrFnDeclaration(
          text,
          scope.isPartScope,
          env,
          state.paramEnv,
          declaredVars,
          state.params,
        )
      ) {
        continue;
      }
      if (tryEmitAnchorStatement(text, env, localAnchors, state.anchorsMap, anchorScope)) {
        continue;
      }

      const matMatch = text.match(/^material\s+([A-Za-z_][A-Za-z0-9_-]*)\b(.*)$/i);
      if (matMatch) {
        const [, name, rest] = matMatch;
        if (state.materialsMap.has(name) && !(scope.isPartScope && state.materialLineByName.get(name) === lineNo)) {
          throw new Error(`Duplicate material name "${name}"`);
        }
        const kv = parseKvArgs(rest);
        assertAllowedKvKeys(kv, VALID_MATERIAL_KEYS, 'material');
        const baseRaw = kv.base ?? kv.color;
        if (baseRaw === undefined) throw new Error(`material "${name}" requires base="#hex"`);
        const base = parseColor(baseRaw)!;
        const readOptRange = (raw: string | undefined, label: string, min: number, max: number): number | undefined => {
          if (raw === undefined) return undefined;
          const v = evalScalarExpr(raw, env, `material ${label}`);
          if (!Number.isFinite(v) || v < min || v > max) {
            throw new Error(`Invalid material ${label} "${raw}" (expected ${min}..${max})`);
          }
          return v;
        };
        const metalness = readOptRange(kv.metalness ?? kv.metallic, 'metalness', 0, 1);
        const roughness = readOptRange(kv.roughness, 'roughness', 0.02, 1);
        const opacity = readOptRange(kv.opacity, 'opacity', 0.05, 1);
        const clearcoat = readOptRange(kv.clearcoat, 'clearcoat', 0, 1);
        const transmission = readOptRange(kv.transmission, 'transmission', 0, 1);
        const ior = readOptRange(kv.ior, 'ior', 1.0, 3.0);
        const film = readOptRange(kv.film, 'film', 0, 1);
        const emissive = kv.emissive !== undefined ? parseColor(kv.emissive) : undefined;
        const emissiveStrength = readOptRange(kv.emissive_strength, 'emissive_strength', 0, 20);
        if (emissiveStrength !== undefined && emissive === undefined) {
          throw new Error(`material "${name}": emissive_strength requires emissive="#hex"`);
        }
        let finish: BarocadMaterialDef['finish'];
        if (kv.finish !== undefined) {
          const cleanedFinish = kv.finish.replace(/^["']|["']$/g, '').trim().toLowerCase();
          if (!VALID_MATERIAL_FINISHES.has(cleanedFinish)) {
            throw new Error(`Invalid material finish "${kv.finish}" (expected ${Array.from(VALID_MATERIAL_FINISHES).join(', ')})`);
          }
          finish = cleanedFinish as BarocadMaterialDef['finish'];
        }
        let finishScale: number | undefined;
        if (kv.finish_scale !== undefined) {
          const sc = evalScalarExpr(kv.finish_scale, env, 'material finish_scale');
          if (!Number.isFinite(sc) || sc <= 0) {
            throw new Error(`Invalid material finish_scale "${kv.finish_scale}" (expected finite > 0)`);
          }
          finishScale = sc;
        }
        const finishStrength = readOptRange(kv.finish_strength, 'finish_strength', 0, 1);
        let finishAxis: readonly [number, number, number] | undefined;
        if (kv.finish_axis !== undefined) {
          const axTok = kv.finish_axis.replace(/^["']|["']$/g, '').trim().toLowerCase();
          if (axTok === 'x') finishAxis = [1, 0, 0];
          else if (axTok === 'y') finishAxis = [0, 1, 0];
          else if (axTok === 'z') finishAxis = [0, 0, 1];
          else throw new Error(`Invalid material finish_axis "${kv.finish_axis}" (expected x | y | z)`);
        }
        if ((finishScale !== undefined || finishStrength !== undefined || finishAxis !== undefined) && (!finish || finish === 'none')) {
          throw new Error(`material "${name}": finish_scale/finish_strength/finish_axis requires a non-"none" finish`);
        }
        const mat: BarocadMaterialDef = {
          name,
          base,
          ...(metalness !== undefined ? { metalness } : {}),
          ...(roughness !== undefined ? { roughness } : {}),
          ...(opacity !== undefined ? { opacity } : {}),
          ...(clearcoat !== undefined ? { clearcoat } : {}),
          ...(transmission !== undefined ? { transmission } : {}),
          ...(ior !== undefined ? { ior } : {}),
          ...(film !== undefined ? { film } : {}),
          ...(emissive !== undefined ? { emissive } : {}),
          ...(emissiveStrength !== undefined ? { emissiveStrength } : {}),
          ...(finish !== undefined ? { finish } : {}),
          ...(finishScale !== undefined ? { finishScale } : {}),
          ...(finishStrength !== undefined ? { finishStrength } : {}),
          ...(finishAxis !== undefined ? { finishAxis } : {}),
        };
        state.materialsMap.set(name, mat);
        state.materialLineByName.set(name, lineNo);
        const existingIdx = state.materialsList.findIndex((m) => m.name === name);
        if (existingIdx >= 0) state.materialsList[existingIdx] = mat;
        else state.materialsList.push(mat);
        continue;
      }

      const checkHeader = text.match(/^check\s+(.+)$/i);
      const checkParts = checkHeader ? splitTopLevelComparison(checkHeader[1]) : null;
      if (checkHeader && !checkParts && containsAssemblyQuery(checkHeader[1])) {
        throw new Error(`Malformed or unterminated assembly query in check "${checkHeader[1]}"`);
      }
      if (checkParts) {
        const [lhsRaw, op, rhsRaw] = checkParts;
        if (containsAssemblyQuery(lhsRaw) || containsAssemblyQuery(rhsRaw)) {
          state.deferredAssemblyChecks?.push({
            lineNo,
            expr: `${lhsRaw} ${op} ${rhsRaw}`,
            lhsRaw,
            op,
            rhsRaw,
            scopePrefix: scope.prefix,
            env: cloneEnvWithSymbols(env),
          });
          continue;
        }
        const lhsDet = evaluateBarocadExprDetailed(lhsRaw, env);
        const rhsDet = evaluateBarocadExprDetailed(rhsRaw, env);
        combineAdditiveDim(lhsDet.dim, rhsDet.dim, `check ${op}`);
        const lhs = lhsDet.value;
        const rhs = rhsDet.value;
        const passed = op === '<'
          ? lhs < rhs
          : op === '<='
            ? lhs <= rhs
            : op === '>'
              ? lhs > rhs
              : op === '>='
                ? lhs >= rhs
                : op === '=='
                  ? Math.abs(lhs - rhs) < 1e-6
                  : Math.abs(lhs - rhs) >= 1e-6;
        state.checks.push({ expr: `${lhsRaw} ${op} ${rhsRaw}`, passed, lhs, rhs });
        continue;
      }

      const sketchMatch = text.match(/^sketch\s+([A-Za-z_][A-Za-z0-9_]*)\s+on\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
      if (sketchMatch) {
        const [, id, planeRaw, restRaw] = sketchMatch;
        const lowerPlane = planeRaw.toLowerCase();
        const fallbackPlane: 'xy' | 'xz' | 'yz' = lowerPlane === 'xz' || lowerPlane === 'yz' ? lowerPlane : 'xy';
        try {
          const kv = parseKvArgs(restRaw.replace(/:\s*$/, ''));
          assertAllowedKvKeys(kv, VALID_SKETCH_KEYS, 'sketch');
          const cPlane = resolveSketchPlaneTarget(planeRaw, planes, kv);
          if (cPlane) {
            activeSketch = { id, planeName: cPlane.planeName, origin: [0, 0, 0], rot: [0, 0, 0], tilt: 0, plane: cPlane.plane, planeRef: cPlane.planeRef, indent };
          } else {
            const origin = parseVec3(kv.at, env, [0, 0, 0], 'length', 'sketch at');
            const rot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'sketch rot');
            const tilt = kv.tilt !== undefined ? evalAngleExpr(kv.tilt, env, 'sketch tilt') : 0;
            if (!Number.isFinite(tilt)) throw new Error(`Invalid sketch tilt "${kv.tilt}"`);
            activeSketch = { id, planeName: fallbackPlane, origin, rot, tilt, plane: buildSketchPlane(fallbackPlane, origin, rot, tilt), indent };
          }
        } catch (hdrErr) {
          failedSketches.add(id);
          activeSketch = { id, planeName: fallbackPlane, origin: [0, 0, 0], rot: [0, 0, 0], tilt: 0, plane: planeFor(fallbackPlane), indent, failed: true };
          throw hdrErr;
        }
        continue;
      }

      const extrudeMatch = text.match(/^extrude\s+([A-Za-z_][A-Za-z0-9_]*)\s+from\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
      if (extrudeMatch) {
        const [, id, sketchId, rest] = extrudeMatch;
        if (localBodies.has(id)) {
          throw new Error(`Duplicate body identifier "${id}" in the same scope`);
        }
        const kv = parseKvArgs(rest);
        assertAllowedKvKeys(kv, VALID_EXTRUDE_KEYS, 'extrude');
        const symmetric = parseStrictBool(kv.symmetric, 'symmetric', false);
        const depthRaw = kv.depth ?? kv.h ?? kv.height;
        if (depthRaw === undefined) {
          throw new Error('extrude requires depth=<mm>');
        }
        const depth = evalLengthExpr(depthRaw, env, 'extrude depth');
        if (!Number.isFinite(depth) || depth <= 0) {
          throw new Error('extrude requires positive finite depth');
        }
        const sk = sketches.get(sketchId);
        if (!sk) {
          if (failedSketches.has(sketchId)) continue;
          throw new Error(`Unknown sketch "${sketchId}"`);
        }
        if (sk.isPath) throw new Error(`Cannot extrude open path sketch "${sketchId}"`);
        const basePlane = sk.profileNode.plane ?? planeFor(sk.planeName, sk.origin);
        const plane: DocPlane = symmetric
          ? {
              ...basePlane,
              origin: [
                basePlane.origin[0] - basePlane.normal[0] * (depth / 2),
                basePlane.origin[1] - basePlane.normal[1] * (depth / 2),
                basePlane.origin[2] - basePlane.normal[2] * (depth / 2),
              ],
            }
          : basePlane;
        if (sk.planeRef !== undefined && symmetric) {
          throw new Error('extrude symmetric=true is not supported on a construction-plane sketch (use offset_plane instead)');
        }
        const skIdx = pushSketchNodeForRef(sliceCtx, sk, sk.planeRef === undefined ? plane : undefined);
        const extIdx = sliceCtx.pushNode({ kind: 'extrude', sketch: skIdx, height: depth });
        const finalIdx = sliceCtx.applyTransforms(
          extIdx,
          parseAngleVec3(kv.rot, env, [0, 0, 0], 'extrude rot'),
          resolvePointRefOrVec3(kv.at, env, [0, 0, 0], 'length', 'extrude at', anchorScope),
        );
        const look = sliceCtx.resolveAppearance(kv, scope);
        localBodies.set(id, { nodeIdx: finalIdx, rootIdx: extIdx, color: look.color, material: look.material });
        continue;
      }

      const revolveMatch = text.match(/^revolve\s+([A-Za-z_][A-Za-z0-9_]*)\s+from\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
      if (revolveMatch) {
        const [, id, sketchId, rest] = revolveMatch;
        if (localBodies.has(id)) {
          throw new Error(`Duplicate body identifier "${id}" in the same scope`);
        }
        const kv = parseKvArgs(rest);
        assertAllowedKvKeys(kv, VALID_REVOLVE_KEYS, 'revolve');
        const angle = kv.angle !== undefined ? evalAngleExpr(kv.angle, env, 'revolve angle') : 360;
        if (!Number.isFinite(angle) || angle <= 0 || angle > 360) {
          throw new Error(`revolve angle must be in (0, 360] degrees, got "${kv.angle}"`);
        }
        const sk = sketches.get(sketchId);
        if (!sk) {
          if (failedSketches.has(sketchId)) continue;
          throw new Error(`Unknown sketch "${sketchId}"`);
        }
        if (sk.isPath) throw new Error(`Cannot revolve open path sketch "${sketchId}"`);
        const axis = resolveRevolveAxisForSketch(kv.axis, sk);
        const skIdx = pushSketchNodeForRef(sliceCtx, sk);
        const revIdx = sliceCtx.pushNode({ kind: 'revolve', sketch: skIdx, axis, angle });
        const finalIdx = sliceCtx.applyTransforms(
          revIdx,
          parseAngleVec3(kv.rot, env, [0, 0, 0], 'revolve rot'),
          resolvePointRefOrVec3(kv.at, env, [0, 0, 0], 'length', 'revolve at', anchorScope),
        );
        const look = sliceCtx.resolveAppearance(kv, scope);
        localBodies.set(id, { nodeIdx: finalIdx, rootIdx: revIdx, color: look.color, material: look.material });
        continue;
      }

      const loftMatch = text.match(/^loft\s+([A-Za-z_][A-Za-z0-9_]*)\s+from\s+\[([^\]]+)\](.*)$/i);
      if (loftMatch) {
        const [, id, listRaw, rest] = loftMatch;
        if (localBodies.has(id)) {
          throw new Error(`Duplicate body identifier "${id}" in the same scope`);
        }
        const kv = parseKvArgs(rest);
        assertAllowedKvKeys(kv, VALID_LOFT_KEYS, 'loft');
        if (kv.guide !== undefined && kv.guides !== undefined) {
          throw new Error('loft: specify either guide or guides, not both');
        }
        const hasGuide = kv.guide !== undefined || kv.guides !== undefined;
        const smooth = parseStrictBool(kv.smooth, 'smooth', !hasGuide);
        if (kv.guides !== undefined && smooth) {
          throw new Error('loft: guides cannot be combined with smooth=true');
        }
        const sketchIds = listRaw
          .split(/[,\s]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        if (sketchIds.length < 2) throw new Error('loft requires at least 2 sketch IDs');
        for (const sid of sketchIds) {
          if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(sid)) {
            throw new Error(`Invalid identifier "${sid}" in loft (expected [A-Za-z_][A-Za-z0-9_]*)`);
          }
        }
        if (sketchIds.some((sid) => !sketches.has(sid) && failedSketches.has(sid))) {
          continue;
        }
        const records = sketchIds.map((sid) => {
          const rec = sketches.get(sid);
          if (!rec) throw new Error(`Unknown sketch "${sid}" in loft`);
          if (rec.isPath) throw new Error(`Cannot loft open path sketch "${sid}"`);
          return rec;
        });
        const planeName = records[0].planeName;
        const baseRot = records[0].rot;
        const baseTilt = records[0].tilt;
        const isTilted =
          Math.abs(baseTilt) > 1e-6 ||
          Math.abs(baseRot[0]) > 1e-6 ||
          Math.abs(baseRot[1]) > 1e-6 ||
          Math.abs(baseRot[2]) > 1e-6;
        for (const rec of records) {
          if (rec.planeName !== planeName) {
            throw new Error(`loft sketches must share the same plane (${planeName})`);
          }
          if (
            Math.abs(rec.tilt - baseTilt) > 1e-5 ||
            Math.abs(rec.rot[0] - baseRot[0]) > 1e-5 ||
            Math.abs(rec.rot[1] - baseRot[1]) > 1e-5 ||
            Math.abs(rec.rot[2] - baseRot[2]) > 1e-5
          ) {
            throw new Error('loft sketches must share the same orientation (rot/tilt)');
          }
        }
        const sections: LoftSection[] = [];
        const analyticSections: (AnalyticSectionSpec & { readonly z: number })[] = [];
        let allAnalytic = !isTilted;
        const seenZ: number[] = [];
        const refPlane = records[0].plane;
        const refYAxis = cross3(refPlane.normal, refPlane.xAxis);
        for (const rec of records) {
          let dx = 0;
          let dy = 0;
          let zHeight = 0;
          if (isTilted) {
            dx = dot3(rec.origin, refPlane.xAxis);
            dy = dot3(rec.origin, refYAxis);
            zHeight = dot3(rec.origin, refPlane.normal);
          } else if (planeName === 'xy') {
            dx = rec.origin[0];
            dy = rec.origin[1];
            zHeight = rec.origin[2];
          } else if (planeName === 'xz') {
            dx = rec.origin[0];
            dy = rec.origin[2];
            zHeight = -rec.origin[1];
          } else {
            dx = rec.origin[1];
            dy = rec.origin[2];
            zHeight = rec.origin[0];
          }
          if (seenZ.some((prev) => Math.abs(prev - zHeight) < 1e-4)) {
            throw new Error('loft sections must be placed at distinct offsets along the loft axis');
          }
          seenZ.push(zHeight);
          const skIdx = sliceCtx.pushNode(offsetSketchToXYPlane(rec.profileNode, dx, dy, true));
          sections.push({ sketch: skIdx, z: zHeight });
          if (allAnalytic && rec.analyticSpec) {
            analyticSections.push({
              ...rec.analyticSpec,
              cx: rec.analyticSpec.cx + dx,
              cy: rec.analyticSpec.cy + dy,
              z: zHeight,
            });
          } else {
            allAnalytic = false;
          }
        }
        let loftGuide: Exclude<ReturnType<typeof parseLoftGuideOption>, 'skip'> | undefined;
        let loftGuides: Exclude<ReturnType<typeof parseLoftGuidesOption>, 'skip'> | undefined;
        if (kv.guide !== undefined) {
          const parsedGuide = parseLoftGuideOption(
            kv.guide, env, sketches, failedSketches, refPlane, refYAxis, sections.length,
          );
          if (parsedGuide === 'skip') continue;
          loftGuide = parsedGuide;
        } else if (kv.guides !== undefined) {
          const parsedGuides = parseLoftGuidesOption(
            kv.guides, env, sketches, failedSketches, refPlane, refYAxis,
          );
          if (parsedGuides === 'skip') continue;
          loftGuides = parsedGuides;
        }
        const needsExplicitFrame =
          (loftGuide !== undefined && loftGuide.kind !== 'nurbs') ||
          (loftGuides !== undefined && loftGuides.length === 2);
        const loftSections: LoftSection[] = needsExplicitFrame
          ? sections.map((s) => ({
              sketch: s.sketch,
              frame: {
                origin: [0, 0, (s as { z: number }).z],
                xAxis: [1, 0, 0],
                yAxis: [0, 1, 0],
              },
            }))
          : sections;
        const loftIdx = sliceCtx.pushNode({
          kind: 'loft',
          sections: loftSections,
          ...(hasGuide ? (kv.smooth !== undefined ? { smooth } : {}) : (smooth ? { smooth: true } : {})),
          ...(loftGuide !== undefined ? { guide: loftGuide } : {}),
          ...(loftGuides !== undefined ? { guides: loftGuides } : {}),
        });
        let orientedIdx = loftIdx;
        if (planeName === 'xz') {
          orientedIdx = sliceCtx.applyTransforms(loftIdx, [90, 0, 0], [0, 0, 0]);
        } else if (planeName === 'yz') {
          orientedIdx = sliceCtx.applyTransforms(loftIdx, [90, 0, 90], [0, 0, 0]);
        }
        if (Math.abs(baseTilt) > 1e-6) {
          const tiltAxis: 'x' | 'y' = planeName === 'yz' ? 'y' : 'x';
          orientedIdx = sliceCtx.pushNode({
            kind: 'rotate',
            parent: { node: orientedIdx, side: 'solid' },
            axis: tiltAxis,
            angle: baseTilt,
            pivot: [0, 0, 0],
          });
        }
        if (Math.abs(baseRot[0]) > 1e-6 || Math.abs(baseRot[1]) > 1e-6 || Math.abs(baseRot[2]) > 1e-6) {
          orientedIdx = sliceCtx.applyTransforms(orientedIdx, baseRot, [0, 0, 0]);
        }
        const loftRot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'loft rot');
        const loftAt = resolvePointRefOrVec3(kv.at, env, [0, 0, 0], 'length', 'loft at', anchorScope);
        const finalIdx = sliceCtx.applyTransforms(orientedIdx, loftRot, loftAt);
        const look = sliceCtx.resolveAppearance(kv, scope);
        const loftMeta: LoftShellMeta | undefined = allAnalytic && !hasGuide
          ? {
              planeName,
              smooth,
              sections: analyticSections,
              transforms: [{ rot: loftRot, at: loftAt }],
            }
          : undefined;
        localBodies.set(id, {
          nodeIdx: finalIdx,
          rootIdx: loftIdx,
          color: look.color,
          material: look.material,
          ...(loftMeta ? { loftMeta } : {}),
        });
        continue;
      }

      const sweepMatch = text.match(/^sweep\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
      if (sweepMatch) {
        const [, id, rest] = sweepMatch;
        if (localBodies.has(id)) {
          throw new Error(`Duplicate body identifier "${id}" in the same scope`);
        }
        const kv = parseKvArgs(rest);
        assertAllowedKvKeys(kv, VALID_SWEEP_KEYS, 'sweep');
        const explicitSmooth = parseStrictBool(kv.smooth, 'smooth', false);
        const sectionLaw = parseSweepSectionLaw(kv.twist, kv.scale, env);
        const profileId = parseIdent(kv.profile);
        const pathId = parseIdent(kv.path);
        if (!profileId || !pathId) {
          throw new Error('sweep requires profile=<sketchId> and path=<pathSketchId>');
        }
        if (
          (!sketches.has(profileId) && failedSketches.has(profileId)) ||
          (!sketches.has(pathId) && failedSketches.has(pathId))
        ) {
          continue;
        }
        const profileSk = sketches.get(profileId);
        if (!profileSk) throw new Error(`Unknown profile sketch "${profileId}" in sweep`);
        if (profileSk.isPath) throw new Error(`sweep profile "${profileId}" must be a closed sketch, not an open path`);
        const pathSk = sketches.get(pathId);
        if (!pathSk) throw new Error(`Unknown path sketch "${pathId}" in sweep`);
        if (!pathSk.isPath || !pathSk.pathPoints3D || pathSk.pathPoints3D.length < 2) {
          throw new Error(`sweep path "${pathId}" must be a sketch containing a path [[x1,y1], ...]`);
        }
        let curvePath: SweepCurvePath;
        if (pathSk.splineSweepPath) {
          curvePath = pathSk.splineSweepPath;
        } else if (pathSk.pathCornerR !== undefined) {
          if (explicitSmooth) {
            throw new Error('sweep cannot combine smooth=true with a corner_r path');
          }
          const profileR = computeProfileRadialExtent(profileSk);
          if (pathSk.pathCornerR <= profileR + 1e-3) {
            throw new Error(
              `corner_r (${pathSk.pathCornerR} mm) must exceed profile radius (${profileR.toFixed(2)} mm) to prevent elbow self-intersection`,
            );
          }
          curvePath = buildFilletedPolylineSweepCurvePath(pathSk.pathPoints3D, pathSk.pathCornerR);
        } else {
          const useSmoothPath = Boolean(pathSk.pathSmooth) || explicitSmooth;
          curvePath = useSmoothPath
            ? buildSmoothSweepCurvePath(pathSk.pathPoints3D)
            : buildPolylineSweepCurvePath(pathSk.pathPoints3D);
        }
        if (sectionLaw) {
          curvePath = elevateStraightPathForSectionLaw(curvePath);
          if (curvePath.degree !== 3 && curvePath.degree !== 2) {
            throw new Error(
              'sweep twist/scale requires smooth=true, corner_r, a spline path, or a 2-point straight path',
            );
          }
        }
        const skIdx = pushSketchNodeForRef(sliceCtx, profileSk);
        const sweepIdx = sliceCtx.pushNode({
          kind: 'sweep-curve',
          sketch: skIdx,
          name: id,
          ...(sectionLaw ? { mode: 'exact' as const, sectionLaw } : {}),
          path: curvePath,
        });
        const finalIdx = sliceCtx.applyTransforms(
          sweepIdx,
          parseAngleVec3(kv.rot, env, [0, 0, 0], 'sweep rot'),
          resolvePointRefOrVec3(kv.at, env, [0, 0, 0], 'length', 'sweep at', anchorScope),
        );
        const look = sliceCtx.resolveAppearance(kv, scope);
        localBodies.set(id, { nodeIdx: finalIdx, rootIdx: sweepIdx, color: look.color, material: look.material });
        continue;
      }

      if (tryEmitFlexPipeStatement(text, env, anchorScope, sliceCtx, localBodies, state.flexPipesList)) {
        continue;
      }
      if (tryEmitPrimitiveOrPipeDomeStrut(text, env, anchorScope, sliceCtx, localBodies)) {
        continue;
      }
      if (
        tryEmitGearOrRackStatement(
          text,
          env,
          scope,
          sliceCtx,
          localBodies,
          state.pendingGearsByExtrudeIdx,
          state.pendingRacksByExtrudeIdx,
        )
      ) {
        continue;
      }
      if (tryEmitMechanicalElementStatement(text, env, scope, sliceCtx, localBodies, state.bearingRowsMap)) {
        continue;
      }
      if (tryEmitDriveOrSpringStatement(text, env, scope, sliceCtx, localBodies, state.driveRowsMap)) {
        continue;
      }
      if (tryEmitLinkageOrSealStatement(text, env, anchorScope, sliceCtx, localBodies, state.oringRowsMap)) {
        continue;
      }
      if (tryEmitWave7bMechanicalStatement(text, env, scope, sliceCtx, localBodies, state.ringRowsMap)) {
        continue;
      }
      if (tryEmitEnclosureJoineryStatement(text, env, scope, sliceCtx, localBodies, state.connectorRowsMap)) {
        continue;
      }
      if (tryEmitSheetAndFrameExtStatement(text, env, scope, sliceCtx, localBodies, sketches)) {
        continue;
      }
      if (tryEmitDirectShapingStatement(text, env, sliceCtx, localBodies, sketches, failedSketches)) {
        continue;
      }
      if (tryEmitPlasticFeatureStatement(text, env, sliceCtx, localBodies, scope)) {
        continue;
      }
      if (tryEmitSheetMetalStatement(text, env, scope, sliceCtx, localBodies, sketches)) {
        continue;
      }
      if (tryEmitClassASurfacingStatement(text, env, scope, sliceCtx, localBodies, sketches, failedSketches)) {
        continue;
      }
      if (tryEmitWave7AStatement(text, env, scope, sliceCtx, localBodies, sketches, failedSketches)) {
        continue;
      }
      if (tryEmitSubdSculptStatement(text, env, anchorScope, sliceCtx, localBodies)) {
        continue;
      }
      if (tryEmitSurfaceOrSubdStatement(text, env, scope, sliceCtx, localBodies, sketches, failedSketches)) {
        continue;
      }
      if (tryEmitWave7dStatement(text, env, sliceCtx, localBodies, sketches, planes)) {
        continue;
      }
      if (tryEmitScaleTicksStatement(text, env, scope, sliceCtx, localBodies)) {
        continue;
      }
      if (tryEmitFrameStatement(text, env, anchorScope, sliceCtx, localBodies)) {
        continue;
      }
      if (tryEmitBodyModifierStatement(lineNo, text, env, scope, sliceCtx, localBodies)) {
        if (/^shell\s+[A-Za-z_][A-Za-z0-9_]*\b/i.test(text) && /\bopen\s*=\s*(?:["']?\s*\[\s*\]\s*["']?)/i.test(text)) {
          const warnMsg = `Line ${lineNo}: Empty shell open list [] treated as open=none (use open=none for a closed hollow shell)`;
          if (!sliceCtx.warnings.some((w) => w.includes('Empty shell open list []'))) {
            sliceCtx.warnings.push(warnMsg);
          }
        }
        continue;
      }

      const idDiag = diagnoseStatementIdentifierError(text);
      if (idDiag) {
        throw new Error(idDiag);
      }
      throw new Error(`Unrecognized statement "${text}"`);
    } catch (err) {
      pushUniqueStateError(
        state.errors,
        `Line ${lineNo}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  flushCurveChainSketch(activeSketch, sketches, failedSketches, state.errors);
  const tailLineNo = lines.length > 0 ? lines[lines.length - 1].lineNo : undefined;
  for (const [childId, rec] of localBodies) {
    if (rec.consumed) continue;
    if (sliceCtx.nodes.length > MAX_TOTAL_DOC_NODES) {
      recordNodeBudgetError(state.errors, tailLineNo);
      return;
    }
    const fullName = scope.prefix ? `${scope.prefix}.${childId}` : childId;
    emitScopedBodyWithMirror(fullName, rec, scope, sliceCtx, state.emittedBodies);
    if (sliceCtx.nodes.length > MAX_TOTAL_DOC_NODES) {
      recordNodeBudgetError(state.errors, tailLineNo);
      return;
    }
  }
}
