import type { DocPlane, LoftSection, SweepCurvePath } from '@barocss/cad-model/doc';
import { evaluateBarocadExpr } from '../expr.js';
import type { BarocadCheckResult, BarocadMaterialDef, BarocadParam } from '../types.js';
import { tryEmitBodyModifierStatement } from './featureModifiers.js';
import { tryEmitGearOrRackStatement } from './gearAndRackBuilders.js';
import {
  assertAllowedKvKeys,
  buildSketchPlane,
  cross3,
  diagnoseStatementIdentifierError,
  dot3,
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
import {
  buildEllipseSketchNode,
  buildPolygonSketchNode,
  buildSlotSketchNode,
  buildSplineSketchSpec,
  computeProfileRadialExtent,
  offsetSketchToXYPlane,
} from './sketchBuilders.js';
import type {
  AnalyticSectionSpec,
  BodyRecord,
  GeometryScopeSpec,
  LoftShellMeta,
  PendingGearPrim,
  PendingRackPrim,
  SketchRecord,
  SliceEvaluatorContext,
  SourceLine,
} from './types.js';

export const MAX_TOTAL_DOC_NODES = 4096;

const VALID_MATERIAL_KEYS: ReadonlySet<string> = new Set([
  'base', 'color', 'metalness', 'metallic', 'roughness', 'opacity', 'clearcoat', 'emissive',
]);
const VALID_SKETCH_KEYS: ReadonlySet<string> = new Set(['at', 'rot', 'tilt']);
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
  'smooth', 'at', 'rot', 'color', 'material',
]);
const VALID_SWEEP_KEYS: ReadonlySet<string> = new Set([
  'profile', 'path', 'smooth', 'at', 'rot', 'color', 'material',
]);

export interface GeometryEmitterState {
  readonly topEnv: Record<string, number>;
  readonly paramEnv: Record<string, number>;
  readonly declaredTopVars: Set<string>;
  readonly params: BarocadParam[];
  readonly checks: BarocadCheckResult[];
  readonly materialsMap: Map<string, BarocadMaterialDef>;
  readonly materialsList: BarocadMaterialDef[];
  readonly emittedBodies: Map<string, BodyRecord>;
  readonly pendingGearsByExtrudeIdx: Map<number, PendingGearPrim>;
  readonly pendingRacksByExtrudeIdx: Map<number, PendingRackPrim>;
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

  const env: Record<string, number> = scope.isPartScope ? { ...state.topEnv } : state.topEnv;
  const declaredVars: Set<string> = scope.isPartScope ? new Set(state.declaredTopVars) : state.declaredTopVars;
  const sketches = new Map<string, SketchRecord>();
  const failedSketches = new Set<string>();
  const localBodies = new Map<string, BodyRecord>();
  let activeSketch: {
    id: string;
    planeName: 'xy' | 'xz' | 'yz';
    origin: [number, number, number];
    rot: [number, number, number];
    tilt: number;
    plane: DocPlane;
    indent: number;
    failed?: boolean;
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
          if (/^rect\b/i.test(text)) {
            const kv = parseKvArgs(text.replace(/^rect\b/i, ''));
            assertAllowedKvKeys(kv, VALID_RECT_SLOT_KEYS, 'rect');
            const wRaw = kv.w ?? kv.width;
            const hRaw = kv.h ?? kv.height;
            if (wRaw === undefined || hRaw === undefined) throw new Error('rect requires w=<mm> and h=<mm>');
            const w = evaluateBarocadExpr(wRaw, env);
            const h = evaluateBarocadExpr(hRaw, env);
            const cx = kv.cx ? evaluateBarocadExpr(kv.cx, env) : 0;
            const cy = kv.cy ? evaluateBarocadExpr(kv.cy, env) : 0;
            if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
              throw new Error('rect requires positive w and h');
            }
            sketches.set(activeSketch.id, {
              planeName: activeSketch.planeName,
              origin: activeSketch.origin,
              rot: activeSketch.rot,
              tilt: activeSketch.tilt,
              plane,
              analyticSpec: { kind: 'rect', w, h, cx, cy },
              profileNode: {
                kind: 'sketch',
                profile: 'rectangle',
                min: [cx - w / 2, cy - h / 2],
                max: [cx + w / 2, cy + h / 2],
                plane,
              },
            });
          } else if (/^circle\b/i.test(text)) {
            const kv = parseKvArgs(text.replace(/^circle\b/i, ''));
            assertAllowedKvKeys(kv, VALID_CIRCLE_KEYS, 'circle');
            const r = kv.r ?? kv.radius
              ? evaluateBarocadExpr(kv.r ?? kv.radius, env)
              : kv.d
                ? evaluateBarocadExpr(kv.d, env) / 2
                : NaN;
            const cx = kv.cx ? evaluateBarocadExpr(kv.cx, env) : 0;
            const cy = kv.cy ? evaluateBarocadExpr(kv.cy, env) : 0;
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
            const w = evaluateBarocadExpr(wRaw, env);
            const h = evaluateBarocadExpr(hRaw, env);
            const cx = kv.cx ? evaluateBarocadExpr(kv.cx, env) : 0;
            const cy = kv.cy ? evaluateBarocadExpr(kv.cy, env) : 0;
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
            const rx = evaluateBarocadExpr(rxRaw, env);
            const ry = evaluateBarocadExpr(ryRaw, env);
            const cx = kv.cx ? evaluateBarocadExpr(kv.cx, env) : 0;
            const cy = kv.cy ? evaluateBarocadExpr(kv.cy, env) : 0;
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
        } catch (sketchErr) {
          failedSketches.add(activeSketch.id);
          sketches.delete(activeSketch.id);
          throw sketchErr;
        }
        continue;
      }
      activeSketch = null;

      if (/^param\b/i.test(text)) {
        const paramMatch = text.match(/^param\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/i);
        if (!paramMatch) {
          const idErr = diagnoseStatementIdentifierError(text);
          throw new Error(idErr ?? `Invalid param syntax "${text}" (expected param <name> = <expr>)`);
        }
        if (scope.isPartScope) {
          throw new Error(`param "${paramMatch[1]}" must be declared at top-level (use let inside part blocks)`);
        }
        const [, name, rhsRaw] = paramMatch;
        if (name.toLowerCase() === 'pi') {
          throw new Error(`Cannot declare parameter "${name}" (PI is a reserved math constant)`);
        }
        if (declaredVars.has(name)) {
          throw new Error(`Duplicate parameter or let name "${name}"`);
        }
        const rangeMatch = rhsRaw.match(/\[\s*([^\]]*?)\s*\.\.\s*([^\]]+?)\s*\]\s*$/);
        const exprStr = (rangeMatch ? rhsRaw.slice(0, rangeMatch.index) : rhsRaw).trim();
        const value = evaluateBarocadExpr(exprStr, env);
        let minVal: number | undefined;
        let maxVal: number | undefined;
        if (rangeMatch) {
          minVal = evaluateBarocadExpr(rangeMatch[1].trim(), env);
          maxVal = evaluateBarocadExpr(rangeMatch[2].trim(), env);
          if (!Number.isFinite(minVal) || !Number.isFinite(maxVal) || minVal > maxVal) {
            throw new Error(
              `Invalid range [${rangeMatch[1].trim()}..${rangeMatch[2].trim()}] for parameter "${name}" (expected finite min <= max)`,
            );
          }
          if (value < minVal - 1e-9 || value > maxVal + 1e-9) {
            throw new Error(
              `Parameter "${name}" value ${value} is outside declared range [${minVal}..${maxVal}]`,
            );
          }
        }
        declaredVars.add(name);
        env[name] = value;
        state.paramEnv[name] = value;
        state.params.push({
          name,
          value,
          expr: exprStr,
          ...(minVal !== undefined && maxVal !== undefined ? { min: minVal, max: maxVal } : {}),
        });
        continue;
      }

      if (/^let\b/i.test(text)) {
        const letMatch = text.match(/^let\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/i);
        if (!letMatch) {
          const idErr = diagnoseStatementIdentifierError(text);
          throw new Error(idErr ?? `Invalid let syntax "${text}" (expected let <name> = <expr>)`);
        }
        const [, name, rhsRaw] = letMatch;
        if (name.toLowerCase() === 'pi') {
          throw new Error(`Cannot declare let "${name}" (PI is a reserved math constant)`);
        }
        if (declaredVars.has(name)) {
          throw new Error(`Duplicate let or parameter name "${name}"`);
        }
        const value = evaluateBarocadExpr(rhsRaw.trim(), env);
        declaredVars.add(name);
        env[name] = value;
        continue;
      }

      const matMatch = text.match(/^material\s+([A-Za-z_][A-Za-z0-9_-]*)\b(.*)$/i);
      if (matMatch) {
        const [, name, rest] = matMatch;
        const kv = parseKvArgs(rest);
        assertAllowedKvKeys(kv, VALID_MATERIAL_KEYS, 'material');
        const baseRaw = kv.base ?? kv.color;
        if (baseRaw === undefined) throw new Error(`material "${name}" requires base="#hex"`);
        const base = parseColor(baseRaw)!;
        const metalnessRaw = kv.metalness ?? kv.metallic;
        const roughnessRaw = kv.roughness;
        const opacityRaw = kv.opacity;
        const clearcoatRaw = kv.clearcoat;
        const emissiveRaw = kv.emissive;

        let metalness: number | undefined;
        if (metalnessRaw !== undefined) {
          const mVal = evaluateBarocadExpr(metalnessRaw, env);
          if (!Number.isFinite(mVal) || mVal < 0 || mVal > 1) {
            throw new Error(`Invalid material metalness "${metalnessRaw}" (expected 0..1)`);
          }
          metalness = mVal;
        }
        let roughness: number | undefined;
        if (roughnessRaw !== undefined) {
          const rVal = evaluateBarocadExpr(roughnessRaw, env);
          if (!Number.isFinite(rVal) || rVal < 0.02 || rVal > 1) {
            throw new Error(`Invalid material roughness "${roughnessRaw}" (expected 0.02..1)`);
          }
          roughness = rVal;
        }
        let opacity: number | undefined;
        if (opacityRaw !== undefined) {
          const oVal = evaluateBarocadExpr(opacityRaw, env);
          if (!Number.isFinite(oVal) || oVal < 0.05 || oVal > 1) {
            throw new Error(`Invalid material opacity "${opacityRaw}" (expected 0.05..1)`);
          }
          opacity = oVal;
        }
        let clearcoat: number | undefined;
        if (clearcoatRaw !== undefined) {
          const cc = evaluateBarocadExpr(clearcoatRaw, env);
          if (!Number.isFinite(cc) || cc < 0 || cc > 1) {
            throw new Error(`Invalid material clearcoat "${clearcoatRaw}" (expected 0..1)`);
          }
          clearcoat = cc;
        }
        const emissive = emissiveRaw !== undefined ? parseColor(emissiveRaw) : undefined;
        const mat: BarocadMaterialDef = {
          name,
          base,
          ...(metalness !== undefined ? { metalness } : {}),
          ...(roughness !== undefined ? { roughness } : {}),
          ...(opacity !== undefined ? { opacity } : {}),
          ...(clearcoat !== undefined ? { clearcoat } : {}),
          ...(emissive !== undefined ? { emissive } : {}),
        };
        state.materialsMap.set(name, mat);
        const existingIdx = state.materialsList.findIndex((m) => m.name === name);
        if (existingIdx >= 0) state.materialsList[existingIdx] = mat;
        else state.materialsList.push(mat);
        continue;
      }

      const checkMatch = text.match(/^check\s+(.+?)\s*(<=|>=|==|!=|<|>)\s*(.+)$/i);
      if (checkMatch) {
        const [, lhsRaw, op, rhsRaw] = checkMatch;
        const lhs = evaluateBarocadExpr(lhsRaw, env);
        const rhs = evaluateBarocadExpr(rhsRaw, env);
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
        state.checks.push({ expr: `${lhsRaw.trim()} ${op} ${rhsRaw.trim()}`, passed, lhs, rhs });
        continue;
      }

      const sketchMatch = text.match(/^sketch\s+([A-Za-z_][A-Za-z0-9_]*)\s+on\s+(xy|xz|yz)\b(.*)$/i);
      if (sketchMatch) {
        const [, id, planeRaw, restRaw] = sketchMatch;
        const planeName = planeRaw.toLowerCase() as 'xy' | 'xz' | 'yz';
        try {
          const kv = parseKvArgs(restRaw.replace(/:\s*$/, ''));
          assertAllowedKvKeys(kv, VALID_SKETCH_KEYS, 'sketch');
          const origin = parseVec3(kv.at, env, [0, 0, 0]);
          const rot = parseVec3(kv.rot, env, [0, 0, 0]);
          const tilt = kv.tilt !== undefined ? evaluateBarocadExpr(kv.tilt, env) : 0;
          if (!Number.isFinite(tilt)) throw new Error(`Invalid sketch tilt "${kv.tilt}"`);
          const plane = buildSketchPlane(planeName, origin, rot, tilt);
          activeSketch = { id, planeName, origin, rot, tilt, plane, indent };
        } catch (hdrErr) {
          failedSketches.add(id);
          activeSketch = {
            id,
            planeName,
            origin: [0, 0, 0],
            rot: [0, 0, 0],
            tilt: 0,
            plane: planeFor(planeName),
            indent,
            failed: true,
          };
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
        const depth = evaluateBarocadExpr(depthRaw, env);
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
        const skIdx = sliceCtx.pushNode({ ...sk.profileNode, plane });
        const extIdx = sliceCtx.pushNode({ kind: 'extrude', sketch: skIdx, height: depth });
        const finalIdx = sliceCtx.applyTransforms(extIdx, parseVec3(kv.rot, env, [0, 0, 0]), parseVec3(kv.at, env, [0, 0, 0]));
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
        const angle = kv.angle !== undefined ? evaluateBarocadExpr(kv.angle, env) : 360;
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
        const skIdx = sliceCtx.pushNode(sk.profileNode);
        const revIdx = sliceCtx.pushNode({ kind: 'revolve', sketch: skIdx, axis, angle });
        const finalIdx = sliceCtx.applyTransforms(revIdx, parseVec3(kv.rot, env, [0, 0, 0]), parseVec3(kv.at, env, [0, 0, 0]));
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
        const smooth = parseStrictBool(kv.smooth, 'smooth', true);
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
        const loftIdx = sliceCtx.pushNode({ kind: 'loft', sections, ...(smooth ? { smooth: true } : {}) });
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
        const loftRot = parseVec3(kv.rot, env, [0, 0, 0]);
        const loftAt = parseVec3(kv.at, env, [0, 0, 0]);
        const finalIdx = sliceCtx.applyTransforms(orientedIdx, loftRot, loftAt);
        const look = sliceCtx.resolveAppearance(kv, scope);
        const loftMeta: LoftShellMeta | undefined = allAnalytic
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
        const skIdx = sliceCtx.pushNode(profileSk.profileNode);
        const sweepIdx = sliceCtx.pushNode({
          kind: 'sweep-curve',
          sketch: skIdx,
          name: id,
          path: curvePath,
        });
        const finalIdx = sliceCtx.applyTransforms(sweepIdx, parseVec3(kv.rot, env, [0, 0, 0]), parseVec3(kv.at, env, [0, 0, 0]));
        const look = sliceCtx.resolveAppearance(kv, scope);
        localBodies.set(id, { nodeIdx: finalIdx, rootIdx: sweepIdx, color: look.color, material: look.material });
        continue;
      }

      if (tryEmitPrimitiveOrPipeDomeStrut(text, env, scope, sliceCtx, localBodies)) {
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

  const tailLineNo = lines.length > 0 ? lines[lines.length - 1].lineNo : undefined;
  for (const [childId, rec] of localBodies) {
    if (rec.consumed) continue;
    if (sliceCtx.nodes.length > MAX_TOTAL_DOC_NODES) {
      recordNodeBudgetError(state.errors, tailLineNo);
      return;
    }
    const finalIdx = rec.instanceTransformed
      ? rec.nodeIdx
      : sliceCtx.applyTransforms(rec.nodeIdx, scope.instanceRot, scope.instanceAt);
    const fullName = scope.prefix ? `${scope.prefix}.${childId}` : childId;
    state.emittedBodies.set(fullName, {
      nodeIdx: finalIdx,
      rootIdx: rec.rootIdx,
      color: rec.color,
      material: rec.material,
      ...(rec.partCount ? { partCount: rec.partCount } : {}),
    });
    if (sliceCtx.nodes.length > MAX_TOTAL_DOC_NODES) {
      recordNodeBudgetError(state.errors, tailLineNo);
      return;
    }
  }
}
