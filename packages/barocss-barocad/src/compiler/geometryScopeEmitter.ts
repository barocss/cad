import type { DocPlane, LoftSection, SweepCurvePath } from '@barocss/cad-model/doc';
import { cloneEnvWithSymbols, combineAdditiveDim, evaluateBarocadComparison, evaluateBarocadExprDetailed, getOrAttachEnvSymbols } from '../expr.js';
import type { BarocadAnchorSpec, BarocadCalloutSpec, BarocadCheckResult, BarocadFlexPipeSpec, BarocadMaterialDef, BarocadParam } from '../types.js';
import { resolvePointRefOrVec3, tryEmitAnchorStatement, tryEmitCalloutStatement } from './anchorHelpers.js';
import { applySketchOpTransform } from './sketchPivotTransform.js';
import { containsAssemblyQuery, type DeferredAssemblyCheckSpec } from '../assemblyClearance.js';
import { emitScopedBodyWithMirror } from './placeTransforms.js';
import { tryEmitBodyModifierStatement } from './featureModifiers.js';
import { tryEmitEdgeSetLetDeclaration, type EdgeSetBinding } from './precisionEdgeSelectors.js';
import { tryEmitFlexPipeStatement } from './flexPipeBuilders.js';
import { tryEmitGearOrRackStatement } from './gearAndRackBuilders.js';
import { tryEmitMechanicalElementStatement, type BarocadBearingRow } from './mechanicalElementBuilders.js';
import { tryEmitDriveOrSpringStatement, type BarocadDriveRow } from './driveHardwareBuilders.js';
import { tryEmitLinkageOrSealStatement, type BarocadOringRow } from './linkageHardwareBuilders.js';
import { tryEmitRetainingHardwareStatement, type BarocadRingRow } from './retainingHardwareBuilders.js';
import { tryEmitEnclosureJoineryStatement, type BarocadConnectorRow } from './enclosureJoineryBuilders.js';
import { tryEmitSheetAndFrameExtStatement } from './sheetAndFrameExtBuilders.js';
import { parseCommandHead, parseFromBracketListTail, parseHyphenatedIdHead, parsePrepositionIdTail } from './astDispatch.js';
import { tryEmitDirectShapingStatement } from './directShapingBuilders.js';
import { tryEmitSplitLineModifier } from './splitLineBuilder.js';
import { tryEmitPlasticFeatureStatement } from './plasticFeatureBuilders.js';
import { tryEmitSheetMetalStatement } from './sheetMetalBuilders.js';
import { tryEmitFrameStatement } from './frameBuilders.js';
import { parseBarocadMaterialDef } from './materialPresets.js';
import { tryEmitClassASurfacingStatement } from './classASurfacingBuilders.js';
import { tryEmitAdvancedSurfacingStatement } from './advancedSurfacingBuilders.js';
import { tryEmitSubdSculptStatement } from './subdSculptBuilders.js';
import { tryEmitSubpartImportStatement, type SubpartImportSession } from './subpartImport.js';
import { tryEmitSurfaceOrSubdStatement } from './surfaceAndSubdBuilders.js';
import { pushSketchNodeForRef, resolveSketchPlaneTarget, tryEmitFeaturePatternPlaneStatement } from './featurePatternPlaneBuilders.js';
import {
  classifyParallelLoftFrame,
  elevateStraightPathForSectionLaw,
  parseCurveSpec3D,
  parseLoftContinuityOption,
  parseLoftGuideOption,
  parseLoftGuidesOption,
  parseSweepSectionLaw,
  projectParallelLoftSection,
} from './sculptingHelpers.js';
import { splitTopLevelComparison } from '../sharedHelpers.js';
import { tryEmitParamLetOrFnDeclaration } from './paramAndFormulaDeclarations.js';
import {
  assertAllowedKvKeys,
  buildSketchPlane,
  cross3,
  diagnoseStatementIdentifierError,
  dot3,
  evalAngleExpr,
  evalLengthExpr,
  mat3ToEulerXYZ,
  parseAngleVec3,
  parseIdent,
  parseKvArgs,
  parseStrictBool,
  parseVec3,
  planeFor,
} from './parseHelpers.js';
import {
  buildExactOrGuidedSweepPaths,
  parsePathSpec,
} from './pathAndSweepBuilders.js';
import { computeMaxSweepBendExtent } from './sweepBendClearance.js';
import { tryEmitPrimitiveOrPipeDomeStrut } from './pipeDomeStrutBuilders.js';
import { tryEmitScaleTicksStatement } from './scaleTicksBuilder.js';
import { buildAxisAwareRevolveSplineProfile, splinePointsCrossRevolveAxis } from './revolveSplineProfile.js';
import { buildPolygonSketchNode, buildSplineSketchSpec, computeProfileRadialExtent, offsetSketchToXYPlane } from './sketchBuilders.js';
import { applyCurveChainCommand, flushCurveChainSketch, isCurveChainSketchCommand } from './sketchCurveChain.js';
import { applyGcsSketchCommand, flushGcsSketch, isGcsSketchCommand } from './sketchGcsSolver.js';
import { flushPendingRegionChain, tryHandleSketchRegionStatement } from './sketchRegionHelpers.js';
import { formatOpenSketchProfileError, resolveClosedPathSketchForRevolve, validateClosedSketchProfileForSolidOp } from './sketchLoopDiagnostics.js';
import { buildEllipseSketchRecord, buildRectSketchRecord, buildSlotSketchRecord, coalesceMultilineSketchLines, flushPendingHoleChain, tryHandleSketchShapeStatement, type ActiveSketchHost } from './sketchCurveHelpers.js';
import type { AnalyticSectionSpec, BodyRecord, GeometryScopeSpec, LoftShellMeta, PendingGearPrim, PendingRackPrim, PlaneRecord, SketchRecord, SliceEvaluatorContext, SourceLine } from './types.js';

export const MAX_TOTAL_DOC_NODES = 16384;

const VALID_SKETCH_KEYS: ReadonlySet<string> = new Set(['at', 'rot', 'tilt']);
const VALID_CIRCLE_KEYS: ReadonlySet<string> = new Set(['r', 'radius', 'd', 'cx', 'cy']);
const VALID_EXTRUDE_KEYS: ReadonlySet<string> = new Set(['depth', 'h', 'height', 'symmetric', 'draft', 'at', 'rot', 'pivot', 'color', 'material']);
const VALID_REVOLVE_KEYS: ReadonlySet<string> = new Set(['axis', 'angle', 'at', 'rot', 'pivot', 'color', 'material']);
const VALID_LOFT_KEYS: ReadonlySet<string> = new Set(['smooth', 'closed', 'guide', 'guides', 'start_continuity', 'end_continuity', 'at', 'rot', 'color', 'material']);
const VALID_SWEEP_KEYS: ReadonlySet<string> = new Set(['profile', 'path', 'guide', 'smooth', 'twist', 'scale', 'at', 'rot', 'color', 'material']);

export interface GeometryEmitterState {
  readonly topEnv: Record<string, number>;
  readonly paramEnv: Record<string, number>;
  readonly declaredTopVars: Set<string>;
  readonly topEdgeSets?: Map<string, EdgeSetBinding>;
  readonly topSketches?: Map<string, SketchRecord>;
  readonly topFailedSketches?: Set<string>;
  readonly topPlanes?: Map<string, PlaneRecord>;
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
  readonly calloutsList?: BarocadCalloutSpec[];
  hoistedParamLines?: ReadonlySet<number>;
  readonly errors: string[];
  readonly sliceCtx: SliceEvaluatorContext;
  readonly importSession?: SubpartImportSession;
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

function recordNodeBudgetError(errors: string[], lineNo?: number, currentCount?: number): void {
  if (errors.some((e) => e.includes(`maximum limit of ${MAX_TOTAL_DOC_NODES} geometry nodes`))) {
    return;
  }
  const prefix = lineNo !== undefined ? `Line ${lineNo}: ` : '';
  const countNote = currentCount !== undefined ? ` (requested ${currentCount}, limit ${MAX_TOTAL_DOC_NODES}; split into smaller parts or reduce pattern counts)` : '';
  errors.push(`${prefix}Model exceeded maximum limit of ${MAX_TOTAL_DOC_NODES} geometry nodes${countNote}`);
}

export function emitGeometryLines(
  lines: readonly SourceLine[],
  scope: GeometryScopeSpec,
  state: GeometryEmitterState,
): void {
  const { sliceCtx } = state;
  if (sliceCtx.nodes.length > MAX_TOTAL_DOC_NODES) {
    recordNodeBudgetError(state.errors, lines[0]?.lineNo, sliceCtx.nodes.length);
    return;
  }

  getOrAttachEnvSymbols(state.topEnv);
  const env: Record<string, number> = scope.isPartScope
    ? cloneEnvWithSymbols(state.topEnv)
    : state.topEnv;
  const declaredVars: Set<string> = scope.isPartScope ? new Set(state.declaredTopVars) : state.declaredTopVars;
  const topEdgeSets = state.topEdgeSets ?? new Map<string, EdgeSetBinding>();
  const edgeSetBindings: Map<string, EdgeSetBinding> = scope.isPartScope ? new Map(topEdgeSets) : topEdgeSets;
  const topSketches = state.topSketches ?? new Map<string, SketchRecord>();
  const sketches: Map<string, SketchRecord> = scope.isPartScope ? new Map(topSketches) : topSketches;
  const topFailedSketches = state.topFailedSketches ?? new Set<string>();
  const failedSketches: Set<string> = scope.isPartScope ? new Set(topFailedSketches) : topFailedSketches;
  const topPlanes = state.topPlanes ?? new Map<string, PlaneRecord>();
  const planes: Map<string, PlaneRecord> = scope.isPartScope ? new Map(topPlanes) : topPlanes;
  const localBodies = new Map<string, BodyRecord>();
  const localAnchors = new Map<string, BarocadAnchorSpec>();
  const anchorScope: GeometryScopeSpec = {
    ...scope,
    anchors: state.anchorsMap,
    localAnchors,
  };
  let activeSketch: ActiveSketchHost | null = null;

  for (const { lineNo, indent, text } of coalesceMultilineSketchLines(lines)) {
    const head = parseCommandHead(text);
    const stmtCmd = head.verb || undefined;
    const stmtBodyId = head.id
      ? (scope.prefix ? `${scope.prefix}.${head.id}` : head.id)
      : undefined;
    sliceCtx.setCurrentOrigin?.(
      stmtCmd ? { lineNo, command: stmtCmd, ...(stmtBodyId ? { bodyId: stmtBodyId } : {}) } : undefined,
    );
    try {
      if (sliceCtx.nodes.length > MAX_TOTAL_DOC_NODES) {
        recordNodeBudgetError(state.errors, lineNo, sliceCtx.nodes.length);
        return;
      }

      if (activeSketch && indent > activeSketch.indent) {
        if (activeSketch.failed) {
          continue;
        }
        const plane = activeSketch.plane;
        try {
          if (
            tryHandleSketchRegionStatement(
              text,
              indent,
              env,
              activeSketch,
              sketches,
              failedSketches,
              state.errors,
              sliceCtx,
              localBodies,
              state.emittedBodies,
              scope,
            )
          ) {
            // handled by sketch region helper (region:, smooth_corners, fillet/chamfer v=, project, union_2d/subtract_2d, text, svg_path)
          } else if (
            tryHandleSketchShapeStatement(
              text,
              indent,
              env,
              state.paramEnv,
              activeSketch,
              sketches,
              failedSketches,
              state.errors,
            )
          ) {
            // handled by sketch shape helper (ngon, equation_curve, offset, mirror, hole, hole_pattern)
          } else if (isGcsSketchCommand(text)) {
            applyGcsSketchCommand(text, env, activeSketch, sketches);
          } else if (isCurveChainSketchCommand(text)) {
            applyCurveChainCommand(text, env, activeSketch, sketches);
          } else if (activeSketch.curveChain) {
            throw new Error('Cannot mix single-primitive sketch statements with curve chain commands');
          } else if (/^rect\b/i.test(text)) {
            sketches.set(activeSketch.id, buildRectSketchRecord(text.replace(/^rect\b/i, ''), env, activeSketch));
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
            sketches.set(activeSketch.id, buildSlotSketchRecord(text.replace(/^slot\b/i, ''), env, activeSketch));
          } else if (/^ellipse\b/i.test(text)) {
            sketches.set(activeSketch.id, buildEllipseSketchRecord(text.replace(/^ellipse\b/i, ''), env, activeSketch));
          } else if (/^path\b/i.test(text)) {
            const pathRest = text.replace(/^path\b\s*/i, '');
            if (/^nurbs\(/i.test(pathRest.trim())) {
              const nurbsPath = parseCurveSpec3D(pathRest, env, sketches, failedSketches, 'path');
              if (nurbsPath !== 'skip') {
                sketches.set(activeSketch.id, {
                  planeName: activeSketch.planeName,
                  origin: activeSketch.origin,
                  rot: activeSketch.rot,
                  tilt: activeSketch.tilt,
                  plane,
                  profileNode: { kind: 'sketch', profile: 'curve', curves: [nurbsPath], closed: false, plane },
                  isPath: true,
                  pathPoints3D: nurbsPath.controlPoints.map((p) => [p[0], p[1], p[2]] as [number, number, number]),
                  pathSmooth: true,
                  splineSweepPath: nurbsPath,
                });
              }
            } else {
              const parsedPath = parsePathSpec(pathRest, env, plane, activeSketch.rot);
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
            }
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
              splinePoints: built.points,
              splineClosedExplicit: built.closedExplicit,
              splineEndpointsCoincident: built.endpointsCoincident,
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
      flushPendingHoleChain(activeSketch, sketches, failedSketches, state.errors, state.paramEnv);
      flushPendingRegionChain(activeSketch, sketches, failedSketches, state.errors);
      flushCurveChainSketch(activeSketch, sketches, failedSketches, state.errors);
      flushGcsSketch(activeSketch, sketches, failedSketches, state.errors);
      activeSketch = null;

      if (!scope.isPartScope && state.hoistedParamLines?.has(lineNo)) {
        continue;
      }
      if (/^version\b/i.test(text)) {
        throw new Error('version header must be declared at top-level (not inside a part block)');
      }
      if (
        tryEmitEdgeSetLetDeclaration(
          text,
          lineNo,
          indent,
          env,
          declaredVars,
          edgeSetBindings,
        )
      ) {
        continue;
      }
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
      if (tryEmitCalloutStatement(text, env, localAnchors, state.anchorsMap, anchorScope, state.calloutsList)) {
        continue;
      }

      const matHead = head.verb === 'material' ? parseHyphenatedIdHead(head.rest) : null;
      if (matHead) {
        const { name, rest } = matHead;
        if (state.materialsMap.has(name) && !(scope.isPartScope && state.materialLineByName.get(name) === lineNo)) {
          throw new Error(`Duplicate material name "${name}"`);
        }
        const mat = parseBarocadMaterialDef(name, rest, env);
        state.materialsMap.set(name, mat);
        state.materialLineByName.set(name, lineNo);
        const existingIdx = state.materialsList.findIndex((m) => m.name === name);
        if (existingIdx >= 0) state.materialsList[existingIdx] = mat;
        else state.materialsList.push(mat);
        continue;
      }

      const checkRest = head.verb === 'check' && head.rest ? head.rest : null;
      const checkParts = checkRest ? splitTopLevelComparison(checkRest) : null;
      if (checkRest && !checkParts && containsAssemblyQuery(checkRest)) {
        throw new Error(`Malformed or unterminated assembly query in check "${checkRest}"`);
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
        const passed = evaluateBarocadComparison(lhs, op, rhs);
        state.checks.push({ expr: `${lhsRaw} ${op} ${rhsRaw}`, passed, lhs, rhs });
        continue;
      }

      const sketchTail = head.verb === 'sketch' && head.id !== undefined ? parsePrepositionIdTail(head.afterId ?? '', 'on') : null;
      if (sketchTail && head.id !== undefined) {
        const id = head.id;
        const planeRaw = sketchTail.refId;
        const restRaw = sketchTail.rest;
        if (scope.isPartScope) { sketches.delete(id); failedSketches.delete(id); }
        const lowerPlane = planeRaw.toLowerCase();
        const fallbackPlane: 'xy' | 'xz' | 'yz' = lowerPlane === 'xz' || lowerPlane === 'yz' ? lowerPlane : 'xy';
        try {
          const kv = parseKvArgs(restRaw.replace(/:\s*$/, ''));
          assertAllowedKvKeys(kv, VALID_SKETCH_KEYS, 'sketch');
          const cPlane = resolveSketchPlaneTarget(planeRaw, planes, kv, env);
          if (cPlane) {
            activeSketch = {
              id,
              planeName: cPlane.planeName,
              origin: [cPlane.plane.origin[0], cPlane.plane.origin[1], cPlane.plane.origin[2]],
              rot: [0, 0, 0],
              tilt: 0,
              plane: cPlane.plane,
              ...(cPlane.planeRef !== undefined ? { planeRef: cPlane.planeRef } : {}),
              indent,
            };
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

      const extrudeTail = head.verb === 'extrude' && head.id !== undefined ? parsePrepositionIdTail(head.afterId ?? '', 'from') : null;
      if (extrudeTail && head.id !== undefined) {
        const id = head.id;
        const sketchId = extrudeTail.refId;
        const rest = extrudeTail.rest;
        if (localBodies.has(id)) {
          throw new Error(`Duplicate body identifier "${id}" in the same scope`);
        }
        const kv = parseKvArgs(rest);
        assertAllowedKvKeys(kv, VALID_EXTRUDE_KEYS, 'extrude');
        const symmetric = parseStrictBool(kv.symmetric, 'symmetric', false);
        const depthRaw = kv.depth ?? kv.h ?? kv.height;
        if (depthRaw === undefined) throw new Error('extrude requires depth=<mm>');
        const depth = evalLengthExpr(depthRaw, env, 'extrude depth');
        if (!Number.isFinite(depth) || depth <= 0) throw new Error('extrude requires positive finite depth');
        const draft = kv.draft !== undefined ? evalAngleExpr(kv.draft, env, 'extrude draft') : 0;
        if (!Number.isFinite(draft) || Math.abs(draft) >= 89) throw new Error('extrude draft must be a finite angle strictly between -89 and 89 degrees');
        const sk = sketches.get(sketchId);
        if (!sk) {
          if (failedSketches.has(sketchId)) continue;
          throw new Error(`Unknown sketch "${sketchId}"`);
        }
        if (sk.isPath) throw new Error(formatOpenSketchProfileError('extrude', sketchId, sk));
        validateClosedSketchProfileForSolidOp(sketchId, sk, 'extrude');
        const basePlane = sk.planeRef !== undefined
          ? sk.plane
          : (sk.profileNode.plane ?? planeFor(sk.planeName, sk.origin));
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
        const skIdx = pushSketchNodeForRef(sliceCtx, sk, sk.planeRef === undefined ? plane : undefined);
        let extIdx = sliceCtx.pushNode({ kind: 'extrude', sketch: skIdx, height: depth, ...(Math.abs(draft) > 1e-12 ? { draft } : {}) });
        if (sk.planeRef !== undefined && symmetric) {
          const nLen = Math.hypot(basePlane.normal[0], basePlane.normal[1], basePlane.normal[2]) || 1;
          const half = depth * 0.5;
          extIdx = sliceCtx.pushNode({
            kind: 'translate',
            parent: { node: extIdx, side: 'solid' },
            offset: [
              (-basePlane.normal[0] / nLen) * half || 0,
              (-basePlane.normal[1] / nLen) * half || 0,
              (-basePlane.normal[2] / nLen) * half || 0,
            ],
          });
        }
        const finalIdx = applySketchOpTransform(sliceCtx, 'extrude', id, extIdx, kv, sk.origin, env, anchorScope);
        const look = sliceCtx.resolveAppearance(kv, scope);
        localBodies.set(id, { nodeIdx: finalIdx, rootIdx: extIdx, color: look.color, material: look.material });
        continue;
      }

      const revolveTail = head.verb === 'revolve' && head.id !== undefined ? parsePrepositionIdTail(head.afterId ?? '', 'from') : null;
      if (revolveTail && head.id !== undefined) {
        const id = head.id;
        const sketchId = revolveTail.refId;
        const rest = revolveTail.rest;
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
        const effSk = sk.isPath && !sk.splinePoints ? (resolveClosedPathSketchForRevolve(sk) ?? sk) : sk;
        if (effSk.isPath && !effSk.splinePoints) throw new Error(formatOpenSketchProfileError('revolve', sketchId, effSk));
        if (!effSk.isPath) validateClosedSketchProfileForSolidOp(sketchId, effSk, 'revolve');
        const axis = resolveRevolveAxisForSketch(kv.axis, effSk);
        if (effSk.splinePoints && splinePointsCrossRevolveAxis(effSk.splinePoints, axis)) {
          throw new Error('B-rep: revolve: the profile crosses the axis');
        }
        const revProfile = effSk.splinePoints ? buildAxisAwareRevolveSplineProfile(effSk.splinePoints, !effSk.isPath, axis, effSk.plane) : null;
        const skIdx = revProfile ? pushSketchNodeForRef(sliceCtx, { ...effSk, profileNode: revProfile }) : pushSketchNodeForRef(sliceCtx, effSk);
        const revIdx = sliceCtx.pushNode({ kind: 'revolve', sketch: skIdx, axis, angle });
        const finalIdx = applySketchOpTransform(sliceCtx, 'revolve', id, revIdx, kv, sk.origin, env, anchorScope);
        const look = sliceCtx.resolveAppearance(kv, scope);
        localBodies.set(id, { nodeIdx: finalIdx, rootIdx: revIdx, color: look.color, material: look.material });
        continue;
      }

      const loftTail = head.verb === 'loft' && head.id !== undefined ? parseFromBracketListTail(head.afterId ?? '') : null;
      if (loftTail && head.id !== undefined) {
        const id = head.id;
        const listRaw = loftTail.listText;
        const rest = loftTail.rest;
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
        const closed = parseStrictBool(kv.closed, 'closed', false);
        const startCont = parseLoftContinuityOption(kv.start_continuity, 'start_continuity');
        const endCont = parseLoftContinuityOption(kv.end_continuity, 'end_continuity');
        if (closed && hasGuide) throw new Error('loft: closed=true cannot be combined with guide/guides');
        if ((startCont || endCont) && (closed || hasGuide)) throw new Error('loft: start_continuity/end_continuity cannot be combined with closed or guide/guides');
        const sketchIds = listRaw
          .split(/[,\s]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        if (sketchIds.length < 2) throw new Error('loft requires at least 2 sketch IDs');
        if (closed && sketchIds.length < 3) throw new Error('loft closed=true requires at least 3 sketch IDs');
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
          if (rec.isPath) throw new Error(formatOpenSketchProfileError('loft', sid, rec));
          validateClosedSketchProfileForSolidOp(sid, rec, 'loft');
          return rec;
        });
        const planeName = records[0].planeName;
        const baseRot = records[0].rot;
        const baseTilt = records[0].tilt;
        const loftFrame = classifyParallelLoftFrame(records);
        const { refPlane, refN, refX, refYAxis, isTilted, useGeneralCPlaneFrame } = loftFrame;
        if (!loftFrame.canUseParallelLoft && hasGuide) {
          throw new Error('loft: guide/guides require parallel section planes on the same orientation');
        }
        const hasNurbsSection = records.some(
          (rec) => rec.profileNode.profile === 'loop' && rec.profileNode.segments.some((s) => s.kind === 'nurbs'),
        );
        const useWorldSkinLoft =
          !loftFrame.canUseParallelLoft ||
          closed ||
          (hasGuide && (smooth || hasNurbsSection));
        if (useWorldSkinLoft) {
          if (startCont || endCont) throw new Error('loft: start_continuity/end_continuity require parallel section planes');
          if (records.some((rec) => Array.isArray(rec.profileNode.holes) && rec.profileNode.holes.length > 0)) {
            throw new Error('loft: sections with holes require parallel section planes on the same orientation without guide curves');
          }
          let worldGuide: Exclude<ReturnType<typeof parseLoftGuideOption>, 'skip'> | undefined;
          let worldGuides: Exclude<ReturnType<typeof parseLoftGuidesOption>, 'skip'> | undefined;
          if (kv.guide !== undefined) {
            const parsed = parseLoftGuideOption(kv.guide, env, sketches, failedSketches, refPlane, refYAxis, records.length, true);
            if (parsed === 'skip') continue;
            worldGuide = parsed;
          } else if (kv.guides !== undefined) {
            const parsed = parseLoftGuidesOption(kv.guides, env, sketches, failedSketches, refPlane, refYAxis, true, true);
            if (parsed === 'skip') continue;
            worldGuides = parsed;
          }
          const loftSections: LoftSection[] = records.map((rec) => ({
            sketch: pushSketchNodeForRef(sliceCtx, rec),
          }));
          const loftIdx = sliceCtx.pushNode({
            kind: 'loft',
            sections: loftSections,
            ...(hasGuide ? (kv.smooth !== undefined ? { smooth } : {}) : (smooth ? { smooth: true } : {})),
            ...(closed ? { closed: true } : {}),
            ...(worldGuide !== undefined ? { guide: worldGuide } : {}),
            ...(worldGuides !== undefined ? { guides: worldGuides } : {}),
          });
          const loftRot = parseAngleVec3(kv.rot, env, [0, 0, 0], 'loft rot');
          const loftAt = resolvePointRefOrVec3(kv.at, env, [0, 0, 0], 'length', 'loft at', anchorScope);
          const finalIdx = sliceCtx.applyTransforms(loftIdx, loftRot, loftAt);
          const look = sliceCtx.resolveAppearance(kv, scope);
          localBodies.set(id, {
            nodeIdx: finalIdx,
            rootIdx: loftIdx,
            color: look.color,
            material: look.material,
          });
          continue;
        }
        const sections: LoftSection[] = [];
        const analyticSections: (AnalyticSectionSpec & { readonly z: number })[] = [];
        let allAnalytic = !isTilted && !useGeneralCPlaneFrame;
        const seenZ: number[] = [];
        for (const rec of records) {
          const { dx, dy, zHeight, basis2D } = projectParallelLoftSection(rec, planeName, loftFrame);
          if (seenZ.some((prev) => Math.abs(prev - zHeight) < 1e-4)) {
            throw new Error('loft sections must be placed at distinct offsets along the loft axis');
          }
          seenZ.push(zHeight);
          const skIdx = sliceCtx.pushNode(offsetSketchToXYPlane(rec.profileNode, dx, dy, true, basis2D));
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
        if (planeName === 'xz' && !isTilted && seenZ.length >= 2 && seenZ.every((z, idx) => idx === 0 || z < seenZ[idx - 1])) {
          sections.reverse();
          analyticSections.reverse();
          seenZ.reverse();
          records.reverse();
        }
        for (let si = 1; si < seenZ.length; si++) {
          if (!(seenZ[si] > seenZ[si - 1])) {
            const axisLabel = isTilted ? 'offset' : planeName === 'yz' ? 'x' : planeName === 'xz' ? 'y' : 'z';
            const detail = planeName === 'xz' && !isTilted
              ? `y ${records[si].origin[1]} breaks monotonic order after y ${records[si - 1].origin[1]}`
              : `${axisLabel} ${seenZ[si]} ≤ ${seenZ[si - 1]}`;
            const orderNote = planeName === 'xz' && !isTilted ? 'strictly monotonic y (ascending or descending)' : `ascending ${axisLabel}`;
            throw new Error(`sections[${si}] must lie above sections[${si - 1}] (${detail}); reorder loft sections in ${orderNote} order`);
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
          ...(startCont ? { startContinuity: startCont } : {}),
          ...(endCont ? { endContinuity: endCont } : {}),
        });
        let orientedIdx = loftIdx;
        if (useGeneralCPlaneFrame) {
          const frameRot = mat3ToEulerXYZ([
            refX[0], refYAxis[0], refN[0],
            refX[1], refYAxis[1], refN[1],
            refX[2], refYAxis[2], refN[2],
          ]);
          orientedIdx = sliceCtx.applyTransforms(
            loftIdx,
            frameRot,
            [refPlane.origin[0], refPlane.origin[1], refPlane.origin[2]],
          );
        } else {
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

      if (head.verb === 'sweep' && head.id !== undefined) {
        const id = head.id;
        const rest = head.afterId ?? '';
        if (localBodies.has(id)) {
          throw new Error(`Duplicate body identifier "${id}" in the same scope`);
        }
        const kv = parseKvArgs(rest);
        assertAllowedKvKeys(kv, VALID_SWEEP_KEYS, 'sweep');
        const explicitSmooth = parseStrictBool(kv.smooth, 'smooth', false);
        const sectionLaw = parseSweepSectionLaw(kv.twist, kv.scale, env);
        const profileId = parseIdent(kv.profile);
        const pathId = parseIdent(kv.path);
        const guideId = kv.guide !== undefined ? parseIdent(kv.guide) : null;
        if (kv.guide !== undefined && !guideId) throw new Error('sweep guide must be a sketch identifier (guide=<guideSketchId>)');
        if (!profileId || !pathId) throw new Error('sweep requires profile=<sketchId> and path=<pathSketchId>');
        if ((!sketches.has(profileId) && failedSketches.has(profileId)) || (!sketches.has(pathId) && failedSketches.has(pathId)) || (guideId && !sketches.has(guideId) && failedSketches.has(guideId))) continue;
        const profileSk = sketches.get(profileId);
        if (!profileSk) throw new Error(`Unknown profile sketch "${profileId}" in sweep`);
        if (profileSk.isPath) throw new Error(`sweep profile "${profileId}" must be a closed sketch, not an open path`);
        const pathSk = sketches.get(pathId);
        if (!pathSk) throw new Error(`Unknown path sketch "${pathId}" in sweep`);
        const guideSk = guideId ? sketches.get(guideId) : undefined;
        if (guideId && !guideSk) throw new Error(`Unknown guide sketch "${guideId}" in sweep`);
        const builtSweepPaths = buildExactOrGuidedSweepPaths(
          pathSk,
          pathId,
          guideSk,
          guideId,
          Boolean(sectionLaw),
          () => computeProfileRadialExtent(profileSk),
          explicitSmooth,
          (pts3D) => computeMaxSweepBendExtent(profileSk, pts3D),
        );
        let curvePath: SweepCurvePath = builtSweepPaths.curvePath;
        const guidePath = builtSweepPaths.guidePath;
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
          ...(sectionLaw || guidePath ? { mode: 'exact' as const } : {}),
          ...(sectionLaw ? { sectionLaw } : {}),
          ...(guideId && guidePath ? { guide: { name: guideId, path: guidePath } } : {}),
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

      if (tryEmitFlexPipeStatement(text, env, anchorScope, sliceCtx, localBodies, state.flexPipesList, head)) {
        continue;
      }
      if (tryEmitPrimitiveOrPipeDomeStrut(text, env, anchorScope, sliceCtx, localBodies, sketches, head)) {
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
          head,
        )
      ) {
        continue;
      }
      if (tryEmitMechanicalElementStatement(text, env, anchorScope, sliceCtx, localBodies, state.bearingRowsMap, head)) {
        continue;
      }
      if (tryEmitDriveOrSpringStatement(text, env, scope, sliceCtx, localBodies, state.driveRowsMap, head)) {
        continue;
      }
      if (tryEmitLinkageOrSealStatement(text, env, anchorScope, sliceCtx, localBodies, state.oringRowsMap, head)) {
        continue;
      }
      if (tryEmitRetainingHardwareStatement(text, env, scope, sliceCtx, localBodies, state.ringRowsMap, head)) {
        continue;
      }
      if (tryEmitEnclosureJoineryStatement(text, env, scope, sliceCtx, localBodies, state.connectorRowsMap, head)) {
        continue;
      }
      if (tryEmitSheetAndFrameExtStatement(text, env, scope, sliceCtx, localBodies, sketches, head)) {
        continue;
      }
      if (head.verb === 'split_line' && tryEmitSplitLineModifier(lineNo, text, env, scope, sliceCtx, localBodies, sketches, failedSketches)) {
        continue;
      }
      if (tryEmitDirectShapingStatement(text, env, sliceCtx, localBodies, sketches, failedSketches, planes, head)) {
        continue;
      }
      if (tryEmitPlasticFeatureStatement(text, env, sliceCtx, localBodies, scope, head)) {
        continue;
      }
      if (tryEmitSheetMetalStatement(text, env, scope, sliceCtx, localBodies, sketches, head)) {
        continue;
      }
      if (tryEmitClassASurfacingStatement(text, env, scope, sliceCtx, localBodies, sketches, failedSketches, head)) {
        continue;
      }
      if (tryEmitAdvancedSurfacingStatement(text, env, scope, sliceCtx, localBodies, sketches, failedSketches, head)) {
        continue;
      }
      if (tryEmitSubdSculptStatement(text, env, anchorScope, sliceCtx, localBodies, head)) {
        continue;
      }
      if (tryEmitSurfaceOrSubdStatement(text, env, scope, sliceCtx, localBodies, sketches, failedSketches, head)) {
        continue;
      }
      if (tryEmitSubpartImportStatement(text, env, scope, sliceCtx, localBodies, state.importSession, state)) {
        continue;
      }
      if (tryEmitFeaturePatternPlaneStatement(text, env, sliceCtx, localBodies, sketches, planes, head)) {
        continue;
      }
      if (tryEmitScaleTicksStatement(text, env, scope, sliceCtx, localBodies, head)) {
        continue;
      }
      if (tryEmitFrameStatement(text, env, anchorScope, sliceCtx, localBodies, head)) {
        continue;
      }
      if (tryEmitBodyModifierStatement(lineNo, text, env, scope, sliceCtx, localBodies, indent, edgeSetBindings, head)) {
        if (head.verb === 'shell' && head.id !== undefined && /\bopen\s*=\s*(?:["']?\s*\[\s*\]\s*["']?)/i.test(text)) {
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
      const msg = err instanceof Error ? err.message : String(err);
      pushUniqueStateError(
        state.errors,
        /^Line \d+/i.test(msg) ? msg : `Line ${lineNo}: ${msg}`,
      );
    } finally {
      sliceCtx.setCurrentOrigin?.(undefined);
    }
  }

  flushPendingHoleChain(activeSketch, sketches, failedSketches, state.errors);
  flushPendingRegionChain(activeSketch, sketches, failedSketches, state.errors);
  flushCurveChainSketch(activeSketch, sketches, failedSketches, state.errors);
  flushGcsSketch(activeSketch, sketches, failedSketches, state.errors);
  const tailLineNo = lines.length > 0 ? lines[lines.length - 1].lineNo : undefined;
  const emittedNames: string[] = [];
  for (const [childId, rec] of localBodies) {
    if (rec.consumed) continue;
    if (sliceCtx.nodes.length > MAX_TOTAL_DOC_NODES) {
      recordNodeBudgetError(state.errors, tailLineNo);
      return;
    }
    const fullName = scope.prefix ? `${scope.prefix}.${childId}` : childId;
    emitScopedBodyWithMirror(fullName, rec, scope, sliceCtx, state.emittedBodies);
    emittedNames.push(fullName);
    if (sliceCtx.nodes.length > MAX_TOTAL_DOC_NODES) {
      recordNodeBudgetError(state.errors, tailLineNo);
      return;
    }
  }
  for (const fullName of emittedNames) {
    const em = state.emittedBodies.get(fullName);
    if (em?.decalOf) {
      const host = state.emittedBodies.get(em.decalOf);
      if (host && em.decalTargetNodeIdx !== host.nodeIdx) {
        em.decalTargetNodeIdx = host.nodeIdx;
      }
    }
  }
}
