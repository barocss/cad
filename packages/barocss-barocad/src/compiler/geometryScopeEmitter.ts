import type { DocPlane, LoftSection, SweepCurvePath } from '@barocss/cad-model/doc';
import { evaluateBarocadExpr } from '../expr.js';
import type { BarocadCheckResult, BarocadMaterialDef, BarocadParam } from '../types.js';
import { tryEmitBodyModifierStatement } from './featureModifiers.js';
import { tryEmitGearOrRackStatement } from './gearAndRackBuilders.js';
import {
  buildSketchPlane,
  clamp,
  cross3,
  dot3,
  parseColor,
  parseIdent,
  parseKvArgs,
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

export function emitGeometryLines(
  lines: readonly SourceLine[],
  scope: GeometryScopeSpec,
  state: GeometryEmitterState,
): void {
  const { sliceCtx } = state;
  const env: Record<string, number> = scope.isPartScope ? { ...state.topEnv } : state.topEnv;
  const declaredVars: Set<string> = scope.isPartScope ? new Set(state.declaredTopVars) : state.declaredTopVars;
  const sketches = new Map<string, SketchRecord>();
  const localBodies = new Map<string, BodyRecord>();
  let activeSketch: {
    id: string;
    planeName: 'xy' | 'xz' | 'yz';
    origin: [number, number, number];
    rot: [number, number, number];
    tilt: number;
    plane: DocPlane;
    indent: number;
  } | null = null;

  for (const { lineNo, indent, text } of lines) {
    try {
      if (activeSketch && indent > activeSketch.indent) {
        const plane = activeSketch.plane;
        if (/^rect\b/i.test(text)) {
          const kv = parseKvArgs(text.replace(/^rect\b/i, ''));
          const w = evaluateBarocadExpr(kv.w ?? kv.width ?? '', env);
          const h = evaluateBarocadExpr(kv.h ?? kv.height ?? '', env);
          const cx = kv.cx ? evaluateBarocadExpr(kv.cx, env) : 0;
          const cy = kv.cy ? evaluateBarocadExpr(kv.cy, env) : 0;
          if (w <= 0 || h <= 0) throw new Error('rect requires positive w and h');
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
          const w = evaluateBarocadExpr(kv.w ?? kv.width ?? '', env);
          const h = evaluateBarocadExpr(kv.h ?? kv.height ?? '', env);
          const cx = kv.cx ? evaluateBarocadExpr(kv.cx, env) : 0;
          const cy = kv.cy ? evaluateBarocadExpr(kv.cy, env) : 0;
          if (w <= 0 || h <= 0) throw new Error('slot requires positive w and h');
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
          const rx = evaluateBarocadExpr(kv.rx ?? kv.a ?? '', env);
          const ry = evaluateBarocadExpr(kv.ry ?? kv.b ?? '', env);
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
        continue;
      }
      activeSketch = null;

      if (/^param\b/i.test(text)) {
        const paramMatch = text.match(/^param\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/i);
        if (!paramMatch) {
          throw new Error(`Invalid param syntax "${text}" (expected param <name> = <expr>)`);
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
        const rangeMatch = rhsRaw.match(/\[\s*([+-]?[0-9.]+)\s*\.\.\s*([+-]?[0-9.]+)\s*\]\s*$/);
        const exprStr = (rangeMatch ? rhsRaw.slice(0, rangeMatch.index) : rhsRaw).trim();
        const value = evaluateBarocadExpr(exprStr, env);
        declaredVars.add(name);
        env[name] = value;
        state.paramEnv[name] = value;
        state.params.push({
          name,
          value,
          expr: exprStr,
          ...(rangeMatch ? { min: Number(rangeMatch[1]), max: Number(rangeMatch[2]) } : {}),
        });
        continue;
      }

      if (/^let\b/i.test(text)) {
        const letMatch = text.match(/^let\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/i);
        if (!letMatch) {
          throw new Error(`Invalid let syntax "${text}" (expected let <name> = <expr>)`);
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
        const base = parseColor(kv.base ?? kv.color);
        if (!base) throw new Error(`material "${name}" requires base="#hex"`);
        const metalnessRaw = kv.metalness ?? kv.metallic;
        const roughnessRaw = kv.roughness;
        const opacityRaw = kv.opacity;
        const clearcoatRaw = kv.clearcoat;
        const emissiveRaw = kv.emissive;
        let clearcoat: number | undefined;
        if (clearcoatRaw !== undefined) {
          const cc = evaluateBarocadExpr(clearcoatRaw, env);
          if (!Number.isFinite(cc) || cc < 0 || cc > 1) {
            throw new Error(`Invalid material clearcoat "${clearcoatRaw}" (expected 0..1)`);
          }
          clearcoat = cc;
        }
        let emissive: string | undefined;
        if (emissiveRaw !== undefined) {
          emissive = parseColor(emissiveRaw);
          if (!emissive) {
            throw new Error(`Invalid material emissive "${emissiveRaw}" (expected #hex)`);
          }
        }
        const mat: BarocadMaterialDef = {
          name,
          base,
          ...(metalnessRaw !== undefined ? { metalness: clamp(evaluateBarocadExpr(metalnessRaw, env), 0, 1) } : {}),
          ...(roughnessRaw !== undefined ? { roughness: clamp(evaluateBarocadExpr(roughnessRaw, env), 0.02, 1) } : {}),
          ...(opacityRaw !== undefined ? { opacity: clamp(evaluateBarocadExpr(opacityRaw, env), 0.05, 1) } : {}),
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
        const kv = parseKvArgs(restRaw.replace(/:$/, ''));
        const planeName = planeRaw.toLowerCase() as 'xy' | 'xz' | 'yz';
        const origin = parseVec3(kv.at, env, [0, 0, 0]);
        const rot = parseVec3(kv.rot, env, [0, 0, 0]);
        const tilt = kv.tilt !== undefined ? evaluateBarocadExpr(kv.tilt, env) : 0;
        if (!Number.isFinite(tilt)) throw new Error(`Invalid sketch tilt "${kv.tilt}"`);
        const plane = buildSketchPlane(planeName, origin, rot, tilt);
        activeSketch = { id, planeName, origin, rot, tilt, plane, indent };
        continue;
      }

      const extrudeMatch = text.match(/^extrude\s+([A-Za-z_][A-Za-z0-9_]*)\s+from\s+([A-Za-z_][A-Za-z0-9_]*)\b(.*)$/i);
      if (extrudeMatch) {
        const [, id, sketchId, rest] = extrudeMatch;
        const sk = sketches.get(sketchId);
        if (!sk) throw new Error(`Unknown sketch "${sketchId}"`);
        if (sk.isPath) throw new Error(`Cannot extrude open path sketch "${sketchId}"`);
        const kv = parseKvArgs(rest);
        const depth = evaluateBarocadExpr(kv.depth ?? kv.h ?? kv.height ?? '', env);
        if (depth <= 0) throw new Error('extrude requires positive depth');
        const basePlane = sk.profileNode.plane ?? planeFor(sk.planeName, sk.origin);
        const plane: DocPlane = kv.symmetric === 'true'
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
        const sk = sketches.get(sketchId);
        if (!sk) throw new Error(`Unknown sketch "${sketchId}"`);
        if (sk.isPath) throw new Error(`Cannot revolve open path sketch "${sketchId}"`);
        const kv = parseKvArgs(rest);
        const axis: 'x' | 'y' = kv.axis?.toLowerCase() === 'x' ? 'x' : 'y';
        const angle = kv.angle ? evaluateBarocadExpr(kv.angle, env) : 360;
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
        const sketchIds = listRaw
          .split(/[,\s]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        if (sketchIds.length < 2) throw new Error('loft requires at least 2 sketch IDs');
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
        const kv = parseKvArgs(rest);
        const smooth = kv.smooth !== 'false';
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
        const kv = parseKvArgs(rest);
        const profileId = parseIdent(kv.profile);
        const pathId = parseIdent(kv.path);
        if (!profileId || !pathId) {
          throw new Error('sweep requires profile=<sketchId> and path=<pathSketchId>');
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
          if (kv.smooth === 'true') {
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
          const useSmoothPath = Boolean(pathSk.pathSmooth) || kv.smooth === 'true';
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
        continue;
      }

      throw new Error(`Unrecognized statement "${text}"`);
    } catch (err) {
      state.errors.push(`Line ${lineNo}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  for (const [childId, rec] of localBodies) {
    if (rec.consumed) continue;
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
  }
}
