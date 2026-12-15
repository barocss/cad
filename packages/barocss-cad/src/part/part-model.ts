import { cadPartDimParameters, isCadPartDimExpr, isCadPartDimLinear, resolveCadPartDim } from './part-dim.js';
import {
  equationCurveParameters,
  evaluateEquationCurve,
  type EquationCurveCloseMode,
  type EquationCurveRangeUnit,
} from '../sketch/equation-curve.js';
import { evaluateNurbs2, nurbs2Domain } from '../nurbs/curves/nurbs-subcurve-2d.js';
// The B-rep part model (brep-core step 6): an authored feature list evaluated entirely on the shared
// B-rep. Every output is one B-rep with persistent face and edge names; there are no per-family body
// types and no fixed node, Boolean or finishing-operation counts.
//
//   representation   a body stays a Z-prismatic solid (lines, arcs; Booleans slab-wise, curved walls)
//                    while every operation keeps it upright; otherwise it is a general B-rep. Its
//                    Booleans are the exact planar-polyhedron Booleans for planar bodies, and the
//                    analytic Booleans otherwise: planes and cylinders of any axis exactly, and any
//                    other surface (revolved tori and cones) by intersection curves traced onto both
//                    surfaces; configurations they cannot represent (inputs touching along an edge or
//                    at a point, profiles touching the revolve axis) are refused with the reason
//   names            features have stable ids; faces are named `<feature>.<role>` (`e1.side0`,
//                    `e1.top`, `h2.side0`, `c3.face`), kept through every later feature, `#k` when one
//                    name is split; copies are `@k` (patterns) and `@m` (kept mirrors); an edge is named
//                    by its two faces. Chamfers and fillets select edges by these names, so a selection
//                    survives parameter edits that keep the topology.
//   references       `id` (all parts of a feature) or `id/k` (part k: the sides of a split)
import { BrepError, checkBrep, isFacetFace, type Brep, type BrepCheckReport, type BrepFace } from '../brep/brep-core.js';
import { geometryScaleMM } from '../numeric-policy.js';
import { LINEAGE_PART_FEATURE_KINDS, PATTERN_PART_FEATURE_KINDS, resolvePartBrepLineage } from '../brep/brep-lineage.js';
import { brepFromPrismatic, prismaticFromProfile, isPrismaticSolidError, type PrismaticSolid } from '../features/prismatic-solid.js';
import { unitNamedField } from '../document/unit-named.js';
import { sampleRing, isCurvedArrangementError, type CurveSegment2, type XY } from '../brep/curved-arrangement.js';
import { booleanAnalyticBatch, faceGeometry, splitFaceAlongCurve, splitFaceAlongIsocline } from '../brep/analytic-boolean.js';
import { retainSweepCircularJoinBindings } from '../brep/sweep-circular-join-bindings.js';
import { cylindricalWrapFeature } from '../features/cylindrical-wrap-feature.js';
import { transformOperation } from './part-transform.js';
import { priorCutRectangle, type PriorRectangularCut } from './part-prior-rectangular-cut.js';
import type { PriorCircularCut, PriorCircularPattern } from './part-prior-circular-cut.js';
import { blindDrillHoleOperation } from './part-blind-drill-hole.js';
import { prismaticDetailOperation } from './part-prismatic-detail.js';
import { enclosureOperation } from './part-enclosure.js';
import { cellGridPartOperation } from './part-cell-grid.js';
import { profileSolidOperation } from './part-profile-solid.js';
import { faceFinishOperation } from './part-face-finish.js';
import type { RotatedPivotStock } from './part-rotated-polygon-draft.js';
import { isMeshBrepError } from '../mesh/mesh-brep.js';
import { exactSweep, offsetExactPairedElbowOutletIfAdmitted, offsetExactPerpendicularAnnularInletIfAdmitted, offsetExactPerpendicularAnnularOutletIfAdmitted, replaceExactPairedSweepEndIfAdmitted, replaceExactPairedSweepEndAfterOppositeIfAdmitted } from '../brep/exact-sweep.js';
import { sweepSolid } from '../brep/sweep-solid.js';
import { trySmoothSweepSolid } from '../features/smooth-sweep-solid.js';
import { carveSolidFromViews, type SilhouetteViewInput } from '../features/silhouette-carve.js';
import {
  offsetToolBodyForCut,
  validateCombineCutClearanceOptions,
  type CombineCutClearanceOptions,
  type CombineCutOffsetEdges,
  type CombineCutOffsetFaces,
} from '../features/combine-cut-offset.js';
import { curveDomain, evaluateCurve, validateCurve } from '../core/math.js';
import { evaluatePlaneAlongPath, PlaneAlongPathError } from '../nurbs/curves/plane-along-path.js';
import { fitCurvesToMeshSection, type MeshSectionPlaneInput } from '../mesh/mesh-section-fit.js';
import type { MeshToCadInput } from '../mesh/mesh-to-cad.js';
import {
  ConstructionPlaneError,
  evaluateMidplane,
  evaluateOffsetPlane,
  evaluatePlaneAtAngle,
  evaluateTangentPlane,
  evaluateThreePointPlane,
  extractAxisLineFromEdge,
  extractCurvedSurfaceCarrier,
  extractPlanarSupport,
  resolveBrepEdgeByName,
  resolveBrepVertexById,
  type AxisLine,
  type PlanarSupport,
} from '../features/construction-planes.js';

import { SIDE_TAG, type SideTags } from '../document/side-names.js';

import { revolveProfile } from '../features/revolve.js';
import { transformBrep, type BrepAffine } from '../brep/brep-transform.js';
import { planar, tessellateBrep } from '../brep/brep-tessellate.js';
import { rayHit, triangleBvh } from '../mesh/triangle-bvh.js';
import { bindAuthoredPrismaticHole } from '../brep/authored-circle-nominal.js';
import { isThinExtrudeError, type ThinChainSegmentInput } from '../features/thin-extrude.js';
import { prismaticMassProperties, brepMassProperties, brepSurfaceArea, isSolidMassError, type MassProperties } from '../brep/solid-mass.js';

import type { FlatPattern } from './part-sheet-types.js';
import { isExtrudedProfileError, buildProfileLoop, type ProfileSegmentInput } from '../features/extruded-profile-solid.js';

import type { Curve, Point, Surface } from '../types.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import { encodeBinaryStl, encodeNamedFaceAsciiStl, transformStlPositions } from '../io/stl.js';
import { finishOperation } from './part-finish.js';
import { getFrameEndpointBeadHooks, getKernelPartOperation, getPartOperation, getSheetFlatPatternProvider, type EndpointBeadFeature, type PartOperationContext } from './part-registry.js';
import { meshOperation } from './part-mesh.js';
import { shellOperation, brepBodies } from './part-shell.js';
import { bandOperation } from './part-band.js';
import { projectCurveOperation } from './part-project-curve.js';
import { surfaceEmbossPartOperation } from './part-surface-emboss.js';
import {
  blendSurfaceOperation, boundaryFillOperation, capSurfaceOperation, extendSurfaceOperation, networkSurfaceOperation, offsetSurfaceOperation, reverseSurfaceOperation, ruledSurfaceOperation,
  surfaceExtrudeOperation, surfaceLoftOperation, surfacePatchOperation, surfaceRevolveOperation, railRevolveOperation, surfaceSweepOperation, trimSurfaceOperation, unstitchSurfaceOperation, untrimSurfaceOperation,
} from './part-freeform-surface.js';
import { defeatureBrep, type DefeatureOptions } from '../features/defeature.js';
import { applySplitLine, buildDomeOnFace, type SplitLineFrame } from '../features/feature-expressiveness.js';
import { faceFilletOperation } from './part-face-fillet.js';
import { deleteFaceOperation } from './part-delete-face.js';
import { transformFaceOperation } from './part-transform-face.js';
import { transformFaceBrep } from '../features/transform-face.js';
import { exactBoreOffsetRefusal, exactCylinderBorePlan, offsetBoredExactCylinder } from './part-exact-cylinder-bore.js';
import { checkExpected, expectOf } from './part-expect.js';
import { kernelDiagnosticOf, type KernelDiagnostic } from '../core/barocss-error.js';
import { isAbortError, reportStageProgress, runCancelableStepsAsync, throwIfCancelled, withOperationCancel } from '../core/cancel.js';
import { boxFaceReplacementFrame, offsetBoxCapIfAdmitted, offsetBoxWallIfAdmitted, offsetBoxWallAfterOffsetIfAdmitted, offsetDraftedFace, replaceRectangularSolidFace } from '../features/drafted-cap-offset.js';
import { offsetExactSemicylinderCapIfAdmitted, offsetExactSemicylinderWallIfAdmitted, offsetExactSemicylinderSecondWallIfAdmitted, offsetExactSemicylinderMixedOffsetIfAdmitted, offsetExactSemicylinderWallAfterReplacementIfAdmitted, replaceExactSemicylinderCapIfAdmitted, replaceExactSemicylinderCapAfterWallIfAdmitted } from '../features/exact-cylinder-cap-offset.js';
import { offsetPrismWallIfAdmitted, replacePrismCapIfAdmitted, replacePrismWallIfAdmitted } from '../features/prism-wall-offset.js';
import { annularCapReplacementFrame, offsetBoredCapIfAdmitted, offsetBoredPlateWallIfAdmitted, offsetBoreWallIfAdmitted, offsetCircularWallIfAdmitted,
  replaceAnnularCapIfAdmitted, replaceBoredCapIfAdmitted, replaceCircularCapIfAdmitted } from '../features/bored-cap-offset.js';
import {
  analyzeHoleExitAcrossTargets,
  buildHoleSeatCutter,
  buildPlaneHalfSpaceSolid,
  isPointInsideBrep,
  resolveHoleBoundaryAlongAxis,
  resolveOriginPlane,
  validateHoleSeatSpec,
  type ActiveSolidCandidate,
  type HoleBoundarySpec,
  type HoleSeatSpec,
  type OriginPlaneName,
} from '../features/termination-helpers.js';
import { boundaryBindingRefusal } from './part-boundary-refusal-internal.js';
import {
  CadPartError, CadPartLimits, stepSizeProblem, isRecord, isMeshArray, meshArrayOk, resolvedDefinition, resolvedDefinitionTracked,
  splitBodies, empty, lineOnly, planarBrep, FACET_EXPLODE_TRIANGLES,
  facetLimit, setFacetLimit, profiling, setProfiling, rawBrepOf, brepOf, exactVolume, faceVertices,
  exactObliqueHalf, facetBody, facetTriangles, splitFacets, booleanImpl, setBooleanDispatcher,
  unionAll, volumeOfSolid, affine, moveAll, rotation, rotate, sweepBrep,
} from './part-runtime.js';

export {
  CadPartError, CadPartLimits, stepSizeProblem, isRecord, resolvedDefinition,
  splitBodies, empty, planarBrep, FACET_EXPLODE_TRIANGLES, FACET_PREVIEW_TRIANGLES,
  profiling, brepOf, exactVolume, faceVertices, obliqueHalf, facetTriangles,
  planarBoolean, volumeOfSolid, affine, moveAll, movedMass, sweepBrep,
} from './part-runtime.js';
export type { CadPartDim, CadPartAxis, CadPartPoint2, CadPartPoint3, CadPartLoopSegment, CadPartPathSegment, CadPartSketchPlane, CadPartPlaneAlongPathSource, CadPartCurvedFaceTarget, CadPartPlanarTarget, CadPartAxisSource, CadPartPointSource, CadPartSideTags, CadPartFeature, CadPartSheetK, CadPartDocument, CadPartLoftSection, CadPartSweepStep, CadPartFrameCorners, CadPartFrameNotch, CadPartFrameTrim, CadPartFrameOverride, CadPartFrameSegment, CadPartSection, CadPartErrorCode, CadPartBeadSharing, CadPartOutput, CadPartOutputDiagnostic, CadPartCurveOutput, CadPartSnapshot, Solid, Finish, Part, RackPlacement, GearPlacement, WormPlacement, BevelGearPlacement, SweepStep, Result, CadPartEvaluationOptions, CadPartProfileCalls, CadPartFeatureProfile } from './part-types.js';
export type { Frame };
import type { CadPartDim, CadPartAxis, CadPartPoint2, CadPartPoint3, CadPartLoopSegment, CadPartSketchPlane, CadPartFeature, CadPartDocument, CadPartErrorCode, CadPartOutput, CadPartOutputDiagnostic, CadPartCurveOutput, CadPartSnapshot, Solid, Part, PatternStep, HoleAxisSpec, Result, Frame, CadPartEvaluationOptions, CadPartFeatureProfile } from './part-types.js';
import type { RawNurbsSurface } from '../types.js';

// ---- representation ------------------------------------------------------------------------------

const representation = (s: Solid): CadPartOutput['representation'] => s.kind === 'upright' ? 'upright' : s.brep.faces.some(isFacetFace) ? 'faceted' : planarBrep(s.brep) ? 'planar' : 'curved';
function baseFaceName(name: string | undefined): string {
  return (name ?? '').split('#')[0];
}

function faceMatchesCosmeticName(faceName: string | undefined, targetFace: string): boolean {
  if (!faceName) return false;
  if (faceName === targetFace) return true;
  const fb = baseFaceName(faceName);
  const tb = baseFaceName(targetFace);
  return Boolean(fb) && fb === tb;
}

function transformAxisDirectionForFeature(
  dir: readonly [number, number, number],
  f: CadPartFeature & Record<string, unknown>,
): Point {
  if (f.kind === 'rotate' && typeof f.angle === 'number' && Number.isFinite(f.angle)) {
    const rawAxis: unknown = f.axis;
    const ax: Point = rawAxis === 'x'
      ? [1, 0, 0]
      : rawAxis === 'y'
        ? [0, 1, 0]
        : rawAxis === 'z'
          ? [0, 0, 1]
          : Array.isArray(rawAxis) && rawAxis.length === 3 && rawAxis.every((v: unknown) => typeof v === 'number' && Number.isFinite(v))
            ? unit(rawAxis as Point)
            : [0, 0, 1];
    const rad = (f.angle * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    const v: Point = [dir[0], dir[1], dir[2]];
    const kCrossV = cross(ax, v);
    const kDotV = dot(ax, v);
    return unit([
      v[0] * c + kCrossV[0] * s + ax[0] * kDotV * (1 - c),
      v[1] * c + kCrossV[1] * s + ax[1] * kDotV * (1 - c),
      v[2] * c + kCrossV[2] * s + ax[2] * kDotV * (1 - c),
    ]);
  }
  if (f.kind === 'mirror' && f.keep !== true) {
    if (f.plane === 'xy') return [dir[0], dir[1], -dir[2]];
    if (f.plane === 'xz') return [dir[0], -dir[1], dir[2]];
    if (f.plane === 'yz') return [-dir[0], dir[1], dir[2]];
  }
  return [dir[0], dir[1], dir[2]];
}

function rebindCosmeticThreadOnBrep(
  ct: NonNullable<Part['cosmeticThreads']>[number],
  brep: Brep,
  f: CadPartFeature & Record<string, unknown>,
): NonNullable<Part['cosmeticThreads']>[number] | null {
  const exactMatches = brep.faces.filter(face => face.name === ct.face);
  const matched = exactMatches.length > 0
    ? exactMatches
    : brep.faces.filter(face => faceMatchesCosmeticName(face.name, ct.face));
  if (!matched.length) return null;

  const nextFace = exactMatches.length > 0
    ? ct.face
    : matched.length === 1 && matched[0].name
      ? matched[0].name
      : baseFaceName(ct.face) || ct.face;

  const matchedGeos = matched.map(face => faceGeometry(face));
  if (matchedGeos.some(geo => geo.kind !== 'cylinder')) {
    // Non-cylindrical deformation (e.g. anisotropic scale into elliptical face) invalidates cylindrical thread binding.
    return null;
  }
  const g = matchedGeos[0];
  if (g.kind !== 'cylinder') return null;

  const expectedDir = transformAxisDirectionForFeature(ct.axisDirection, f);
  const gUnit = unit(g.a);
  const a: Point = dot(gUnit, expectedDir) >= 0 ? gUnit : scale(gUnit, -1);

  const matchedIds = new Set(matched.map(face => face.id));
  const loopIds = new Set(brep.loops.filter(l => matchedIds.has(l.face)).map(l => l.id));
  const vertexById = new Map(brep.vertices.map(v => [v.id, v.point]));
  const edgeById = new Map(brep.edges.map(e => [e.id, e]));
  let t0 = Infinity;
  let t1 = -Infinity;
  for (const ce of brep.coedges) {
    if (!loopIds.has(ce.loop)) continue;
    const edge = edgeById.get(ce.edge);
    if (!edge) continue;
    for (const vid of edge.vertices) {
      const pt = vertexById.get(vid);
      if (!pt) continue;
      const proj = dot(sub(pt, g.c), a);
      if (proj < t0) t0 = proj;
      if (proj > t1) t1 = proj;
    }
  }
  if (!Number.isFinite(t0) || !Number.isFinite(t1) || !(t1 - t0 > 1e-9)) {
    return nextFace === ct.face ? ct : Object.freeze({ ...ct, face: nextFace });
  }

  const L = t1 - t0;
  let axialScale = 1;
  if (f.kind === 'scale') {
    const k = typeof f.factor === 'number' && Number.isFinite(f.factor) ? f.factor : 1;
    const kx = typeof f.scaleX === 'number' && Number.isFinite(f.scaleX) ? f.scaleX : k;
    const ky = typeof f.scaleY === 'number' && Number.isFinite(f.scaleY) ? f.scaleY : k;
    const kz = typeof f.scaleZ === 'number' && Number.isFinite(f.scaleZ) ? f.scaleZ : k;
    axialScale = Math.hypot(ct.axisDirection[0] * kx, ct.axisDirection[1] * ky, ct.axisDirection[2] * kz) || 1;
  }

  const startOff = Math.min(Math.max(0, ct.startOffsetMM * axialScale), L);
  const avail = Math.max(0, L - startOff);
  const eff = ct.fullLength ? avail : Math.min(ct.effectiveDepthMM * axialScale, avail);
  if (eff < ct.pitchMM - 1e-6) {
    // Downstream trim/scale shrunk thread span below one pitch; prune to stay consistent with viewport & kernel guards.
    return null;
  }
  const r0 = ct.end === '+' ? t1 - startOff - eff : t0 + startOff;
  const r1 = r0 + eff;
  const fullLength = Math.abs(eff - L) <= 1e-4 && startOff <= 1e-4;
  const measuredDiameterMM = Math.round(2 * g.r * 1e6) / 1e6;
  const effectiveDepthMM = Math.round(eff * 1e6) / 1e6;
  const startOffsetMM = Math.round(startOff * 1e6) / 1e6;

  return Object.freeze({
    ...ct,
    face: nextFace,
    measuredDiameterMM,
    effectiveDepthMM,
    startOffsetMM,
    fullLength,
    axisOrigin: Object.freeze([g.c[0], g.c[1], g.c[2]]) as Point,
    axisDirection: Object.freeze([a[0], a[1], a[2]]) as Point,
    tStart: r0,
    tEnd: r1,
  });
}

function propagateCosmeticThreads(
  f: CadPartFeature & Record<string, unknown>,
  deps: readonly string[],
  results: ReadonlyMap<string, Result>,
  result: Result,
): Result {
  if (result.kind !== 'solid' || !result.parts.length || f.kind === 'face-thread') return result;
  const inherited: NonNullable<Part['cosmeticThreads']>[number][] = [];
  const seen = new Set<string>();
  const collectFrom = (refVal: unknown) => {
    if (typeof refVal !== 'string') return;
    const [rid, partIdx] = refVal.split('/');
    const r = results.get(rid);
    if (!r || r.kind !== 'solid') return;
    const parts = partIdx !== undefined ? [r.parts[Number(partIdx)]].filter(Boolean) : r.parts;
    for (const p of parts) {
      for (const ct of p.cosmeticThreads ?? []) {
        if (!seen.has(ct.face)) { seen.add(ct.face); inherited.push(ct); }
      }
    }
  };
  collectFrom(f.target);
  collectFrom(f.tool);
  if (!inherited.length) {
    for (const d of new Set(deps)) collectFrom(d);
  }
  if (!inherited.length) return result;
  return {
    kind: 'solid',
    parts: result.parts.map((p, idx) => {
      if (p.cosmeticThreads?.length) return p;
      const brep = brepOf(p, `${f.id}_${idx}`);
      const kept: NonNullable<Part['cosmeticThreads']>[number][] = [];
      for (const ct of inherited) {
        const rebound = rebindCosmeticThreadOnBrep(ct, brep, f);
        if (rebound) kept.push(rebound);
      }
      return kept.length ? { ...p, cosmeticThreads: Object.freeze(kept) } : p;
    }),
  };
}

function attachPartLineageSpec(f: CadPartFeature & Record<string, unknown>, deps: readonly string[], results: ReadonlyMap<string, Result>, result: Result): Result {
  const isMirror = f.kind === 'mirror';
  if (result.kind !== 'solid' || !result.parts.length || (!isMirror && !LINEAGE_PART_FEATURE_KINDS.has(f.kind))) return result;
  const pickRef = (refVal: unknown): Part[] => {
    if (typeof refVal !== 'string') return [];
    const [rid, partIdx] = refVal.split('/');
    const r = results.get(rid);
    if (!r || r.kind !== 'solid') return [];
    if (partIdx !== undefined) { const p = r.parts[Number(partIdx)]; return p && !empty(p.solid) ? [p] : []; }
    return r.parts.filter(p => !empty(p.solid));
  };
  const explicit = [...pickRef(f.target), ...pickRef(f.tool)];
  const inputs = explicit.length ? explicit : [...new Set(deps)].flatMap(d => { const r = results.get(d); return r?.kind === 'solid' ? r.parts.filter(p => !empty(p.solid)) : []; });
  if (!inputs.length) return result;
  const generatedSourceEdges = (f.kind === 'fillet' || f.kind === 'chamfer') && Array.isArray(f.edges) ? f.edges.filter((e): e is string => typeof e === 'string') : undefined;
  const pattern = isMirror || PATTERN_PART_FEATURE_KINDS.has(f.kind) || undefined;
  const spec = { opId: f.id, opKind: f.kind, inputs, ...(generatedSourceEdges?.length ? { generatedSourceEdges } : {}), ...(pattern ? { pattern } : {}) };
  return { kind: 'solid', parts: result.parts.map(p => ({ ...p, lineageOp: spec })) };
}
function partOutputId(feature: CadPartFeature, count: number, part: Part, index: number): string {
  if (feature.kind === 'frame' && feature.bends !== undefined) return `${feature.id}/${part.member?.frame?.member ?? index}`;
  return count === 1 ? feature.id : `${feature.id}/${index}`;
}

function namedFaceTargetBrep(t: Tools, target: unknown, part: Part): Brep {
  if (part.solid.kind !== 'upright') return brepOf(part, part.solid.brep.source.id);
  const { result, author } = t.ref(target, 'target');
  if (result.kind !== 'solid' || !author) return t.fail('REFERENCE', 'A named face needs a solid target.');
  const id = partOutputId(author, result.parts.length, part, result.parts.indexOf(part)).replace('/', '_');
  // Another consumer may already have converted this upright part under its own id.
  return part.brep?.source.id === id ? part.brep : resolvePartBrepLineage(part, rawBrepOf(part, id), id, rawBrepOf);
}

/** A feature run after its stored names are checked on each target part (O19, D277). */
function expectedThen(f: CadPartFeature & Record<string, unknown>, t: Tools, expect: ReturnType<typeof expectOf> & object, run: () => Result): () => Result {
  const parts = t.solids(f.target, 'target'), edges = f.kind === 'fillet' || f.kind === 'chamfer';
  return () => {
    for (const p of parts) {
      const brep = f.kind === 'offset-face' || f.kind === 'replace-face' || f.kind === 'delete-face' || f.kind === 'transform-face' ? namedFaceTargetBrep(t, f.target, p) : brepOf(p, t.at);
      checkExpected(brep, expect, edges, f.kind, t.fail);
    }
    return run();
  };
}

/** Free space closer than this above a hole's face (mm) refuses it (D148b): the cutter has no room to stop short of it. */
const OBSTRUCTION_MM = 1e-3;
/** Unit vectors of the two coordinates a hole's `center` is in, for axis k: z → (x, y), x → (y, z), y → (x, z). */
const HOLE_PLANE_AXES: readonly (readonly [number, number])[] = [[1, 2], [0, 2], [0, 1]];
/** Normalise a direction vector and snap components within rounding of 0 or ±1 so cardinal axes stay exact. */
function snapUnit(v: Point): Point {
  const u = unit(v);
  return u.map(c => Math.abs(c) < 1e-12 ? 0 : Math.abs(Math.abs(c) - 1) < 1e-12 ? Math.sign(c) : c) as Point;
}
/**
 * The free space above a hole's planar face along its outward normal (D148b): rays from the face's plane, out along
 * `dir`, from the hole's centre and 16 points on its rim and 8 at half its radius, against the body's tessellation
 * (K2's tree); the least hit, or Infinity when nothing is above.
 */
function clearanceAboveFrame(brep: Brep, origin: Point, uAxis: Point, vAxis: Point, dir: Point, c: XY, r: number): number {
  if (profiling) profiling.tessellations++;
  const mesh = tessellateBrep(brep, { segmentsPerQuarter: 8 }), bvh = triangleBvh(mesh.positions, mesh.indices);
  let least = Infinity;
  for (let s = 0; s < 25; s++) {
    const rad = s === 0 ? 0 : s <= 16 ? r : r / 2, ang = s === 0 ? 0 : s <= 16 ? 2 * Math.PI * (s - 1) / 16 : 2 * Math.PI * (s - 17) / 8;
    const u = c[0] + rad * Math.cos(ang), v = c[1] + rad * Math.sin(ang);
    const o: Point = [
      origin[0] + uAxis[0] * u + vAxis[0] * v,
      origin[1] + uAxis[1] * u + vAxis[1] * v,
      origin[2] + uAxis[2] * u + vAxis[2] * v,
    ];
    least = Math.min(least, rayHit(bvh, o, dir, 1e-9));
  }
  return least;
}
function clearanceAbove(brep: Brep, k: number, dir: 1 | -1, face: number, c: XY, r: number): number {
  const [a, b] = HOLE_PLANE_AXES[k];
  const origin: Point = [0, 0, 0], uAxis: Point = [0, 0, 0], vAxis: Point = [0, 0, 0], n: Point = [0, 0, 0];
  origin[k] = face; uAxis[a] = 1; vAxis[b] = 1; n[k] = dir;
  return clearanceAboveFrame(brep, origin, uAxis, vAxis, n, c, r);
}
type HoleStart =
  | { readonly kind: 'cardinal'; readonly axis: CadPartAxis; readonly k: number; readonly at: number; readonly side: 'min' | 'max' }
  | { readonly kind: 'oblique'; readonly origin: Point; readonly uAxis: Point; readonly vAxis: Point; readonly normal: Point; readonly planeDist: number };
function holeFaceGeometry(face: BrepFace) {
  const scaleMM = face.surface.kind === 'surface' ? Math.max(1, geometryScaleMM(...face.surface.controlPoints)) : 1;
  return faceGeometry(face, scaleMM);
}
/**
 * Resolve a named planar face of a body for a hole (D148, #1168).
 * When `explicitAxis` is provided, the face must be planar and square to that coordinate axis.
 * When `explicitAxis` is omitted, the drilling direction is derived from the face's outward normal:
 * cardinal normals (±X, ±Y, ±Z) resolve to the corresponding coordinate axis and side; arbitrary oblique
 * planar faces resolve to a canonical right-handed plane frame (horizontal uAxis, up-slope vAxis, outward normal).
 */
function resolveHoleFace(brep: Brep, name: string, explicitAxis: CadPartAxis | null, fail: (code: CadPartErrorCode, detail: string) => never): HoleStart {
  const exact = brep.faces.filter(x => x.name === name);
  const matched = exact.length ? exact : brep.faces.filter(x => (x.name ?? '').split('#')[0] === name);
  if (!matched.length) return fail('REFERENCE', `no face ${name} on the target`);
  let baseOrigin: Point | null = null, baseNormal: Point | null = null;
  for (const face of matched) {
    const g = holeFaceGeometry(face);
    if (g.kind !== 'plane') {
      return fail('SELECTION', explicitAxis !== null ? `${name} is not a flat face square to the hole's axis` : `${name} is not a flat face`);
    }
    if (!g.o.every(Number.isFinite) || !g.n.every(Number.isFinite) || !(len(g.n) > 1e-12)) {
      return fail('SELECTION', `${name} does not have a valid planar normal`);
    }
    const n = snapUnit(g.n);
    if (!baseNormal || !baseOrigin) {
      baseNormal = n; baseOrigin = g.o;
    } else if (dot(n, baseNormal) < 1 - 1e-6 || Math.abs(dot(sub(g.o, baseOrigin), baseNormal)) > 1e-5) {
      return fail('SELECTION', `${name} is ambiguous: matched faces do not share one plane`);
    }
  }
  const n = baseNormal!, o = baseOrigin!;
  if (explicitAxis !== null) {
    const k = 'xyz'.indexOf(explicitAxis);
    if (Math.abs(Math.abs(n[k]) - 1) > 1e-9) return fail('SELECTION', `${name} is not a flat face square to the hole's axis`);
    return { kind: 'cardinal', axis: explicitAxis, k, at: o[k], side: n[k] > 0 ? 'max' : 'min' };
  }
  const k = [0, 1, 2].find(i => Math.abs(Math.abs(n[i]) - 1) <= 1e-9);
  if (k !== undefined) {
    return { kind: 'cardinal', axis: (['x', 'y', 'z'] as const)[k], k, at: o[k], side: n[k] > 0 ? 'max' : 'min' };
  }
  const h = Math.hypot(n[0], n[1]);
  const uAxis = snapUnit([-n[1] / h, n[0] / h, 0]);
  const vAxis = snapUnit(cross(n, uAxis));
  const planeDist = dot(o, n);
  const origin: Point = [n[0] * planeDist, n[1] * planeDist, n[2] * planeDist];
  return { kind: 'oblique', origin, uAxis, vAxis, normal: n, planeDist };
}
function bounds(s: Solid): { min: Point; max: Point } {
  const min: Point = [Infinity, Infinity, Infinity], max: Point = [-Infinity, -Infinity, -Infinity];
  const take = (p: readonly number[]) => { for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], p[k]); max[k] = Math.max(max[k], p[k]); } };
  if (s.kind === 'upright') for (const slab of s.solid.slabs) for (const r of slab.regions) for (const p of sampleRing(r.outer, Math.PI / 64)) { take([p[0], p[1], slab.z0]); take([p[0], p[1], slab.z1]); }
  else {
    for (const v of s.brep.vertices) take(v.point); for (const e of s.brep.edges) for (const p of e.curve.controlPoints) take(p);
    // (A facet face can reach past its boundary's points: its patch's box; a curved NURBS surface can bulge
    // past its boundary curves' control points, so include its interior control hull — skip planar bilinear
    // support planes whose padded corners can extend past their trim loops.)
    for (const f of s.brep.faces) {
      if (f.surface.kind === 'facets') { const b = f.surface.bounds; take([b[0], b[1], b[2]]); take([b[3], b[4], b[5]]); }
      else if (!planar(f.surface)) for (const row of f.surface.controlPoints) for (const p of row) take(p);
    }
  }
  return { min, max };
}

// ---- document admission ----------------------------------------------------------------------------
const ID = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
function admit(input: unknown): CadPartDocument {
  const fail = (detail: string, feature: string | null = null): never => { throw new CadPartError('FORMAT', feature, detail); };
  if (!isRecord(input) || input.format !== 'barocss-cad-part' || input.version !== 1 || input.units !== 'mm') fail('a barocss-cad-part version 1 document in mm is required');
  const doc = input as unknown as CadPartDocument;
  if (!isRecord(doc.parameters) || Object.keys(doc.parameters).length > CadPartLimits.parameters) fail('parameters must be an object of at most 256 entries');
  for (const [k, v] of Object.entries(doc.parameters)) if (!ID.test(k) || typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > CadPartLimits.length) fail(`parameter ${k} must be a finite number within ±10000`);
  if (!Array.isArray(doc.features) || doc.features.length > CadPartLimits.features) fail(`features must be an array of at most ${CadPartLimits.features} features`);
  const seen = new Set<string>();
  for (const f of doc.features) {
    if (!isRecord(f) || typeof f.id !== 'string' || !ID.test(f.id)) fail('every feature needs an id (a letter, then letters, digits, _ or -)');
    if (seen.has(f.id)) fail('duplicate feature id', f.id);
    seen.add(f.id);
    const named = admittedFrozen.has(f) ? null : unitNamedField(f);
    if (named) fail(`${named.path} is not a field: a length, angle or force carries no unit in its name (R7.7b, D281) — it is ${named.field}`, f.id);
  }
  return copyDocument(doc) as CadPartDocument;
}
/** A deep copy of the document's JSON values; a mesh's typed arrays shared as they are (they are never changed). */
function copyDocument(v: unknown): unknown {
  if (isMeshArray(v) || (v !== null && typeof v === 'object' && admittedFrozen.has(v))) return v;
  if (Array.isArray(v)) return v.map(copyDocument);
  if (v && typeof v === 'object') { const out: Record<string, unknown> = {}; for (const [k, x] of Object.entries(v)) if (x !== undefined) out[k] = copyDocument(x); return out; }
  if (typeof v === 'number' && !Number.isFinite(v)) return null;
  return v;
}

// ---- evaluation --------------------------------------------------------------------------------------
/**
 * Results by their feature's resolved definition, each with the inputs it was made from: a feature is
 * reused when its definition is the same and every input is the very result (===) it was made from —
 * reused inputs stay the same objects, so a key never has to spell out what is upstream of it.
 */
type Cache = Map<string, { deps: readonly Result[]; result: Result }[]>;

function withPartRuntime<T>(options: CadPartEvaluationOptions, fn: () => T): T {
  const was = facetLimit, wasProfiling = profiling;
  setFacetLimit(Math.min(FACET_EXPLODE_TRIANGLES, options.facetExplodeTriangles ?? FACET_EXPLODE_TRIANGLES));
  try { return fn(); } finally { setFacetLimit(was); setProfiling(wasProfiling); }
}

export function evaluateCadPart(input: CadPartDocument, previous?: Cache, options: CadPartEvaluationOptions = {}): CadPartSnapshot {
  return withPartRuntime(options, () =>
    withOperationCancel({ signal: options.signal, onProgress: options.onProgress }, () => {
      const steps = evaluateWithSteps(input, previous, options);
      let step = steps.next();
      while (!step.done) step = steps.next();
      return step.value;
    }),
  );
}

/**
 * Evaluate a part document asynchronously by yielding between feature steps so worker message loops
 * can process mid-flight cancellation without duplicating feature evaluation logic.
 */
export function evaluateCadPartAsync(
  input: CadPartDocument,
  previous?: Cache,
  options: CadPartEvaluationOptions = {},
  yieldTick: () => Promise<void> = () => Promise.resolve(),
): Promise<CadPartSnapshot> {
  return runCancelableStepsAsync(
    { signal: options.signal, onProgress: options.onProgress },
    () => evaluateWithSteps(input, previous, options),
    yieldTick,
    fn => withPartRuntime(options, fn),
  );
}

const FEATURE_STAGE_LABEL: Readonly<Record<string, string>> = {
  fillet: 'Fillet',
  'face-fillet': 'Fillet',
  chamfer: 'Chamfer',
  subd: 'SubD',
  union: 'Boolean',
  difference: 'Boolean',
  intersection: 'Boolean',
  shell: 'Shell',
  'shell-walls': 'Shell',
  thicken: 'Shell',
};
const featureStageLabel = (kind: string): string => FEATURE_STAGE_LABEL[kind] ?? kind;
const MIN_BATCH_BOOLEAN_CHAIN = 3;

interface PlannedBooleanBatchNode {
  readonly chainId: string;
  readonly op: 'union' | 'difference';
  readonly index: number;
  readonly length: number;
}

interface ActiveBooleanBatchChain {
  readonly op: 'union' | 'difference';
  readonly basePart: Part;
  readonly baseBrep: Brep;
  readonly toolParts: Part[];
  readonly toolBreps: Brep[];
  lastStepId: string;
  aborted: boolean;
}

const hasSpecialPartMetadata = (p: Part): boolean =>
  !!(p.sheet || p.gear || p.gearPlace || p.internalGear || p.internalPlace);

/**
 * Detect pure linear single-consumer `union`/`difference` chains (length >= 3) that can be
 * evaluated in conflict-free batches via `booleanAnalyticBatch` without altering observable
 * feature outputs, persistent face names, or dependencies.
 */
function planBooleanBatchChains(features: readonly CadPartFeature[]): Map<string, PlannedBooleanBatchNode> | null {
  if (features.length < MIN_BATCH_BOOLEAN_CHAIN + 2) return null;
  if (features.some(feat => feat.kind === 'extrude' && feat.to === 'next')) return null;
  const idSet = new Set<string>();
  for (let i = 0; i < features.length; i++) idSet.add(features[i].id);
  const refCount = new Map<string, number>();
  const patternReferenced = new Set<string>();
  const scanRefs = (val: unknown, isPatternFeature: boolean): void => {
    if (typeof val === 'string') {
      const base = val.includes('/') ? val.slice(0, val.indexOf('/')) : val;
      if (idSet.has(base)) {
        refCount.set(base, (refCount.get(base) ?? 0) + 1);
        if (isPatternFeature) patternReferenced.add(base);
      }
      return;
    }
    if (Array.isArray(val)) {
      for (let i = 0; i < val.length; i++) scanRefs(val[i], isPatternFeature);
      return;
    }
    if (val && typeof val === 'object' && !ArrayBuffer.isView(val)) {
      for (const [k, v] of Object.entries(val)) {
        if (k === 'id') continue;
        scanRefs(v, isPatternFeature);
      }
    }
  };
  for (let i = 0; i < features.length; i++) {
    const feat = features[i];
    const isPattern = PATTERN_PART_FEATURE_KINDS.has(feat.kind) || feat.kind === 'mirror';
    scanRefs(feat, isPattern);
  }
  const isEligibleBool = (feat: CadPartFeature): feat is (CadPartFeature & { kind: 'union' | 'difference'; target: string; tool: string }) => {
    if (feat.kind !== 'union' && feat.kind !== 'difference') return false;
    const rec = feat as unknown as Record<string, unknown>;
    if (typeof rec.target !== 'string' || rec.target.includes('/')) return false;
    if (typeof rec.tool !== 'string' || rec.tool.includes('/')) return false;
    if (rec.expect !== undefined) return false;
    if (rec.keepTool !== undefined && rec.keepTool !== false) return false;
    if (rec.suppressed === true) return false;
    return true;
  };
  // Map predecessor id -> unique successor chain node for same-op eligible Booleans.
  const nextByTarget = new Map<string, { id: string; op: 'union' | 'difference' }>();
  const eligible = new Map<string, { id: string; op: 'union' | 'difference'; target: string }>();
  for (let i = 0; i < features.length; i++) {
    const feat = features[i];
    if (!isEligibleBool(feat)) continue;
    eligible.set(feat.id, { id: feat.id, op: feat.kind, target: feat.target });
    if (!nextByTarget.has(feat.target)) nextByTarget.set(feat.target, { id: feat.id, op: feat.kind });
  }
  const planned = new Map<string, PlannedBooleanBatchNode>();
  const visited = new Set<string>();
  for (let i = 0; i < features.length; i++) {
    const feat = features[i];
    const start = eligible.get(feat.id);
    if (!start || visited.has(start.id)) continue;
    // Start only at chain heads (where target is not a single-consumer same-op eligible predecessor).
    const pred = eligible.get(start.target);
    if (pred && pred.op === start.op && refCount.get(pred.id) === 1) continue;
    const chain: string[] = [start.id];
    visited.add(start.id);
    let cur = start.id;
    while (refCount.get(cur) === 1 && !patternReferenced.has(cur)) {
      const nxt = nextByTarget.get(cur);
      if (!nxt || nxt.op !== start.op || visited.has(nxt.id)) break;
      chain.push(nxt.id);
      visited.add(nxt.id);
      cur = nxt.id;
    }
    if (chain.length < MIN_BATCH_BOOLEAN_CHAIN) continue;
    if (patternReferenced.has(chain[chain.length - 1])) continue;
    for (let j = 0; j < chain.length; j++) {
      planned.set(chain[j], { chainId: chain[0], op: start.op, index: j, length: chain.length });
    }
  }
  return planned.size > 0 ? planned : null;
}

function* evaluateWithSteps(input: CadPartDocument, previous: Cache | undefined, options: CadPartEvaluationOptions): Generator<void, CadPartSnapshot, void> {
  const doc = admit(input), cache: Cache = new Map(), results = new Map<string, Result>(), pendingMemos: PendingFeatureMemo[] = [];
  const featureRecords = new Map<string, { readonly memoKey: string; readonly inputDeps: readonly string[]; readonly result: Result }>();
  let currentMemoKey: string | null = null;
  let currentInputDeps: readonly string[] = [];
  const lookup = (key: string, deps: readonly Result[]) => previous?.get(key)?.find(e => e.deps.length === deps.length && e.deps.every((d, i) => d === deps[i]))?.result;
  const remember = (key: string, deps: readonly Result[], result: Result) => {
    currentMemoKey = key;
    const list = cache.get(key); if (list) list.push({ deps, result }); else cache.set(key, [{ deps, result }]);
  };
  const featureKinds = new Map<string, CadPartFeature['kind']>(doc.features.map(feature => [feature.id, feature.kind]));
  const featureKind: Tools['featureKind'] = id => featureKinds.get(id);
  const consumed = new Map<string, Set<number> | 'all'>(), features: { id: string; kind: CadPartFeature['kind']; dependencies: string[] }[] = [];
  const evaluated: string[] = [], reusedIds: string[] = [], profile: Record<string, CadPartFeatureProfile> | null = options.profile === true ? {} : null;
  const plannedBatchChains = !previous && !profile ? planBooleanBatchChains(doc.features) : null;
  const activeBatchChains = plannedBatchChains ? new Map<string, ActiveBooleanBatchChain>() : null;
  // One frame plan per evaluation. A participant cannot escape a peer's refusal through the result cache.
  const beadPlans = new Map<string, Map<string, Result | CadPartError>>();
  const endpointBead: Tools['endpointBead'] = (f, byMember, frame) => {
    const hooks = getFrameEndpointBeadHooks();
    if (!hooks) {
      throw new CadPartError('CAPABILITY', f.id, 'frame weld-bead evaluation requires @barocss/cad-frames (call registerCadFramesOperations())');
    }
    let plan = beadPlans.get(frame);
    if (!plan) { plan = hooks.planEndpointBeads(doc.features, byMember, frame, doc.parameters); beadPlans.set(frame, plan); }
    const entry = plan.get(f.id)!;
    if (entry instanceof CadPartError) throw entry;
    return entry;
  };
  const totalFeatures = Math.max(1, doc.features.length);
  for (let featureIndex = 0; featureIndex < doc.features.length; featureIndex++) {
    const feature = doc.features[featureIndex];
    throwIfCancelled(options.signal);
    reportStageProgress(featureStageLabel(feature.kind), featureIndex, totalFeatures, feature.id, feature.id);
    yield;
    throwIfCancelled(options.signal);
    const at = feature.id, deps: string[] = [];
    currentMemoKey = null;
    currentInputDeps = deps;
    let started = 0;
    if (profile) { setProfiling({ booleans: 0, planarBooleans: 0, tessellations: 0, sweeps: 0, shells: 0, finishes: 0 }); started = performance.now(); }
    const fail = (code: CadPartErrorCode, detail: string, diagnostic?: KernelDiagnostic): never => { throw new CadPartError(code, at, detail, undefined, diagnostic); };
    const dim = (v: CadPartDim | undefined, what: string, positive = false): number => {
      let x: unknown = v;
      if (isRecord(v)) {
        if (isCadPartDimLinear(v)) {
          if (!Object.hasOwn(doc.parameters, v.parameter)) fail('PARAMETER', `${what}: unknown parameter ${v.parameter}`);
          x = resolveCadPartDim(v, doc.parameters);
        } else if (isCadPartDimExpr(v)) {
          const missing = cadPartDimParameters(v).find(name => !Object.hasOwn(doc.parameters, name));
          if (missing) fail('PARAMETER', `${what}: unknown parameter ${missing}`);
          x = resolveCadPartDim(v, doc.parameters);
        } else {
          const name = (v as { parameter: unknown }).parameter;
          fail('PARAMETER', `${what}: unknown parameter ${String(name)}`);
        }
      }
      if (typeof x !== 'number' || !Number.isFinite(x) || Math.abs(x) > CadPartLimits.length) fail('PARAMETER', `${what} must be a finite length within ±10000 mm`);
      if (positive && !((x as number) > 0)) fail('PARAMETER', `${what} must be positive`);
      return x as number;
    };
    const xy = (p: CadPartPoint2 | undefined, what: string): XY => { if (!Array.isArray(p) || p.length !== 2) fail('INPUT', `${what} must be [x, y]`); return [dim(p![0], what), dim(p![1], what)]; };
    const xyz = (p: CadPartPoint3 | undefined, what: string): Point => { if (!Array.isArray(p) || p.length !== 3) fail('INPUT', `${what} must be [x, y, z]`); return [dim(p![0], what), dim(p![1], what), dim(p![2], what)]; };
    const integer = (v: unknown, what: string, lo: number, hi: number): number => { if (!Number.isInteger(v) || (v as number) < lo || (v as number) > hi) fail('INPUT', `${what} must be an integer from ${lo} to ${hi}`); return v as number; };
    const axisOf = (v: unknown): CadPartAxis => { if (v !== 'x' && v !== 'y' && v !== 'z') fail('INPUT', 'axis must be x, y or z'); return v as CadPartAxis; };
    const ref: Tools['ref'] = (r, what) => {
      if (typeof r !== 'string') fail('REFERENCE', `${what} must name an earlier feature`);
      const [id, k, extra] = (r as string).split('/');
      const result = results.get(id); if (!result || extra !== undefined) fail('REFERENCE', `${what}: no earlier feature ${r}`);
      deps.push(id);
      let part = k === undefined ? null : Number(k);
      const author = doc.features.find(f => f.id === id);
      if (part !== null && author?.kind === 'frame' && author.bends !== undefined && result!.kind === 'solid') part = result!.parts.findIndex(p => p.member?.frame?.member === part);

      if (part !== null && !(Number.isInteger(part) && part >= 0 && ((result!.kind === 'solid' && part < result!.parts.length) || (result!.kind === 'curve' && part < result!.curves.length)))) fail('REFERENCE', `${what}: ${r} is not a part`);
      return { id, part, result: result!, author };
    };
    const solids = (r: unknown, what: string, allowEmpty = false): Part[] => {
      const { id, part, result } = ref(r, what);
      if (result.kind !== 'solid') fail('REFERENCE', `${what}: ${id} is a ${result.kind}, not a solid`);
      const parts = (result as Extract<Result, { kind: 'solid' }>).parts, picked = part === null ? parts : [parts[part]];
      if (!allowEmpty && picked.every(p => empty(p.solid))) fail('SELECTION', `${what}: ${r} is empty`);
      const used = consumed.get(id); if (part === null) consumed.set(id, 'all'); else if (used !== 'all') consumed.set(id, (used ?? new Set()).add(part));
      return picked.filter(p => !empty(p.solid));
    };
    const activeSolids: Tools['activeSolids'] = () => {
      const active: ActiveSolidCandidate[] = [];
      for (let i = 0; i < featureIndex; i++) {
        const fid = doc.features[i].id;
        const r = results.get(fid);
        if (!r || r.kind !== 'solid') continue;
        const used = consumed.get(fid);
        if (used === 'all') continue;
        let pushedAny = false;
        r.parts.forEach((part, k) => {
          if (used?.has(k) || empty(part.solid)) return;
          active.push({ id: fid, partIndex: k, part });
          pushedAny = true;
        });
        if (pushedAny) deps.push(fid);
      }
      return active;
    };
    const consumePart: Tools['consumePart'] = (id, partIndex) => {
      const r = results.get(id);
      if (!r || r.kind !== 'solid') return;
      const used = consumed.get(id);
      if (used === 'all') return;
      const next = used ?? new Set<number>();
      next.add(partIndex);
      if (next.size >= r.parts.length) consumed.set(id, 'all');
      else consumed.set(id, next);
    };
    const cutSource: Tools['cutSource'] = (r, source, pattern = 'rectangular') => {
      const selected = ref(r, 'target'), author = doc.features.find(f => f.id === selected.id);
      if (!author || !ADMITTED_PATTERN_TARGET_KINDS.has(author.kind)) return fail('REFERENCE', 'feature pattern target must be a difference, union, hole, or detail feature');
      if ('suppressed' in author && author.suppressed) {
        return fail('REFERENCE', author.kind === 'difference' ? 'feature pattern target must be an unsuppressed difference' : `feature pattern target must be an unsuppressed ${author.kind}`);
      }
      const used = consumed.get(selected.id);
      if (used === 'all' || used?.has(0)) return fail('REFERENCE', 'feature pattern target must still be active');
      if (selected.result.kind !== 'solid' || selected.result.parts.length !== 1 || empty(selected.result.parts[0].solid)) return fail('REFERENCE', 'feature pattern target must be one nonempty solid');
      // One Part may hold several B-rep bodies; count the existing representation without mutating the cached Part.
      const selectedBrep = brepOf({ solid: selected.result.parts[0].solid }, selected.id);
      if (selectedBrep.bodies.length !== 1 || selectedBrep.bodies[0].kind !== 'solid') return fail('REFERENCE', 'feature pattern target must be one nonempty solid');
      if (source !== undefined) {
        const label = `${pattern} feature pattern source`;
        const previous = ref(source, label), prototype = previous.author;
        const invalidChain = () => fail('REFERENCE', `${label} must be an earlier unsuppressed difference in the current target's direct Difference chain`);
        if (selected.part !== null || previous.part !== null || source !== previous.id || selected.id === previous.id
          || author.kind !== 'difference' || prototype?.kind !== 'difference' || ('suppressed' in prototype && prototype.suppressed)) return invalidChain();
        const original = (reference: unknown, what: string): Part => {
          const producer = ref(reference, what);
          if (producer.part !== null || producer.author?.kind !== 'extrude' || ('suppressed' in producer.author && producer.author.suppressed))
            return fail('CAPABILITY', `${label} needs original rectangular extrusions for the stock and every cutter`);
          const sketch = ref(producer.author.sketch, `${what} sketch`).author;
          if (sketch?.kind !== 'sketch' || sketch.profile !== 'rectangle' || ('suppressed' in sketch && sketch.suppressed) || sketch.holes?.length || sketch.regions?.length)
            return fail('CAPABILITY', `${label} needs original rectangular extrusions for the stock and every cutter`);
          if (producer.result.kind !== 'solid' || producer.result.parts.length !== 1 || empty(producer.result.parts[0].solid))
            return fail('REFERENCE', `${what} must be one nonempty solid`);
          return producer.result.parts[0];
        };
        const links: { result: Part; cutterRef: string }[] = [], seen = new Set<string>();
        for (let link = selected; ; ) {
          const cut = link.author;
          if (link.part !== null || seen.has(link.id) || cut?.kind !== 'difference' || ('suppressed' in cut && cut.suppressed)
            || link.result.kind !== 'solid' || link.result.parts.length !== 1 || empty(link.result.parts[0].solid)) return invalidChain();
          seen.add(link.id);
          links.push({ result: link.result.parts[0], cutterRef: cut.tool });
          if (link.id === previous.id) break;
          const parent = ref(cut.target, `${label} parent`);
          if (cut.target !== parent.id) return invalidChain();
          link = parent;
        }
        links.reverse();
        if (pattern === 'linear' || pattern === 'rectangular' || pattern === 'fill' || pattern === 'path') {
          const sourceTool = ref(prototype.tool, `${label} original cutter`);
          const sourceSketch = sourceTool.author?.kind === 'extrude' ? ref(sourceTool.author.sketch, `${label} original sketch`).author : undefined;
          if (sourceSketch?.kind === 'sketch' && sourceSketch.profile === 'circle') {
            const requirement = `${label} needs one original circular extrusion followed by original rectangular or circular extrusions on upright rectangular stock`;
            if (links.length < 2) return fail('CAPABILITY', requirement);
            const exactOriginal = (reference: unknown, profiles: readonly ('circle' | 'rectangle')[], what: string): Part => {
              const producer = ref(reference, what);
              if (reference !== producer.id || producer.part !== null || producer.author?.kind !== 'extrude' || ('suppressed' in producer.author && producer.author.suppressed)
                || (producer.author.draft !== undefined && producer.author.draft !== 0)) return fail('CAPABILITY', requirement);
              const sketch = ref(producer.author.sketch, `${what} sketch`).author;
              if (sketch?.kind !== 'sketch' || !profiles.some(profile => sketch.profile === profile) || ('suppressed' in sketch && sketch.suppressed)
                || sketch.holes?.length || sketch.regions?.length) return fail('CAPABILITY', requirement);
              if (producer.result.kind !== 'solid' || producer.result.parts.length !== 1 || empty(producer.result.parts[0].solid))
                return fail('REFERENCE', `${what} must be one nonempty solid`);
              return producer.result.parts[0];
            };
            const stock = exactOriginal(prototype.target, ['rectangle'], 'source stock');
            const first = { result: links[0].result, cutter: exactOriginal(links[0].cutterRef, ['circle'], 'source circular cutter') };
            const later = links.slice(1).map((link, i) => ({ result: link.result, cutter: exactOriginal(link.cutterRef, ['rectangle', 'circle'], `source later cutter ${i + 1}`) }));
            return { seed: solids(r, 'target')[0], resolveSteps: () => [{ op: 'difference', solid: first.cutter.solid }], priorCircular: { stock, first, later } };
          }
        }
        const stock = original(prototype.target, 'source stock');
        const stages = links.map((link, i) => ({ result: link.result, cutter: original(link.cutterRef, `source chain cutter ${i + 1}`) }));
        return { seed: solids(r, 'target')[0], resolveSteps: () => [{ op: 'difference', solid: stages[0].cutter.solid }], prior: { stock, stages } };
      }
      if (author.kind === 'difference' || author.kind === 'union') {
        // Resolve the original operands as dependencies; never replace or truncate their history.
        const base = solids(author.target, `${author.kind} target`, true), tool = solids(author.tool, `${author.kind} tool`, true);
        if (base.length !== 1) return fail('REFERENCE', `feature pattern ${author.kind} must have one base solid`);
        const op: PatternStep['op'] = author.kind === 'union' ? 'union' : 'difference';
        return {
          seed: solids(r, 'target')[0],
          resolveSteps: (id: string) => tool.length ? [{ op, solid: unionAll(tool.map(p => p.solid), id) }] : [],
        };
      }
      const seed = solids(r, 'target')[0];
      if (!seed.patternSteps) return fail('REFERENCE', `feature pattern target ${author.kind} has no patternable feature operation`);
      const steps = seed.patternSteps;
      return { seed, resolveSteps: () => steps };
    };

    let result: Result;
    const f = feature as CadPartFeature & Record<string, unknown>;
    // A feature whose resolved definition and inputs are unchanged is reused.
    try {
      if (f.kind === 'plane-along-path') {
        const rawPath = f.path;
        if (!isRecord(rawPath)) fail('INPUT', 'path must be a NURBS curve or { target, edge }');
        const hasT = f.t !== undefined;
        const hasDist = f.distance !== undefined || f.distanceMm !== undefined;
        if (f.distance !== undefined && f.distanceMm !== undefined) fail('INPUT', 'specify at most one of distance or distanceMm');
        if (hasT === hasDist) fail('INPUT', 'specify exactly one of t or distanceMm');
        const tVal = hasT ? f.t : undefined;
        if (tVal !== undefined && (typeof tVal !== 'number' || !Number.isFinite(tVal) || tVal < 0 || tVal > 1)) {
          fail('PARAMETER', 't must be a finite number in [0, 1]');
        }
        const distDim = f.distanceMm !== undefined ? f.distanceMm : f.distance;
        const distVal = distDim !== undefined ? dim(distDim as CadPartDim, 'distance', false) : undefined;
        if (distVal !== undefined && distVal < 0) fail('PARAMETER', 'distance must be non-negative');
        const fromEnd = f.fromEnd === undefined ? false : f.fromEnd;
        const flip = f.flip === undefined ? false : f.flip;
        if (typeof fromEnd !== 'boolean') fail('INPUT', 'fromEnd must be a boolean');
        if (typeof flip !== 'boolean') fail('INPUT', 'flip must be a boolean');

        let curve: Curve;
        const pathObj = rawPath as Record<string, unknown>;
        if ('target' in pathObj || 'edge' in pathObj) {
          if (typeof pathObj.target !== 'string' || typeof pathObj.edge !== 'string' || !pathObj.edge) {
            fail('INPUT', 'edge path must be { target, edge }');
          }
          const targetId = pathObj.target as string;
          const edgeName = pathObj.edge as string;
          const owner = ref(targetId, 'path target');
          if (owner.result.kind !== 'solid') fail('REFERENCE', `path target: ${owner.id} is a ${owner.result.kind}, not a solid`);
          const solidResult = owner.result as Extract<Result, { kind: 'solid' }>;
          const parts = owner.part === null ? solidResult.parts : [solidResult.parts[owner.part]];
          if (parts.length !== 1 || empty(parts[0].solid)) fail('SELECTION', `path target: ${targetId} must resolve to one nonempty solid`);
          const targetBrep = brepOf(parts[0], owner.id);
          let matches = targetBrep.edges.filter(e => e.name === edgeName || e.id === edgeName);
          if (!matches.length) matches = targetBrep.edges.filter(e => e.name !== undefined && e.name.split('#')[0] === edgeName);
          if (matches.length !== 1) fail('REFERENCE', matches.length ? `edge ${edgeName} is ambiguous on ${targetId}` : `no edge ${edgeName} on ${targetId}`);
          curve = matches[0].curve;
        } else {
          curve = {
            kind: 'curve',
            id: `${at}_path`,
            degree: pathObj.degree as number,
            knots: pathObj.knots as number[],
            controlPoints: pathObj.controlPoints as Point[],
            weights: pathObj.weights as number[],
          };
          try { validateCurve(curve); } catch (cause) { fail('INPUT', `path: ${cause instanceof Error ? cause.message : String(cause)}`); }
        }

        const key = featureMemoKey(at, f, doc, pendingMemos);
        const inputs = deps.map(d => results.get(d)!);
        const reused = lookup(key, inputs);
        if (reused) {
          result = reused;
          reusedIds.push(at);
        } else {
          let evaluatedPlane: ReturnType<typeof evaluatePlaneAlongPath>;
          try {
            evaluatedPlane = evaluatePlaneAlongPath(curve, {
              ...(tVal !== undefined ? { t: tVal } : {}),
              ...(distVal !== undefined ? { distanceMm: distVal } : {}),
              fromEnd,
              flip,
            });
          } catch (cause) {
            if (cause instanceof PlaneAlongPathError) {
              fail(cause.code === 'RANGE' ? 'PARAMETER' : cause.code === 'INPUT' ? 'INPUT' : 'GEOMETRY', cause.message.replace(/^Plane along path:\s*/, ''));
            }
            throw cause;
          }
          const plane: CadPartSketchPlane = {
            origin: evaluatedPlane.origin,
            normal: evaluatedPlane.normal,
            xAxis: evaluatedPlane.xAxis,
          };
          result = {
            kind: 'plane',
            plane,
            frame: frameOf(plane, xyz, fail),
            parameter: evaluatedPlane.parameter,
            arcLength: evaluatedPlane.arcLength,
            totalLength: evaluatedPlane.totalLength,
            ratio: evaluatedPlane.ratio,
          };
          evaluated.push(at);
        }
        remember(key, inputs, result);
      } else if (f.kind === 'fit-mesh-section') {
        const hasTarget = f.target !== undefined;
        const hasArrays = f.positions !== undefined || f.indices !== undefined;
        if (hasTarget === hasArrays) fail('INPUT', 'fit-mesh-section requires either target OR positions/indices');
        if (f.plane !== undefined && f.planeRef !== undefined) fail('INPUT', 'fit-mesh-section cannot specify both plane and planeRef');
        let sectionMesh: MeshToCadInput;
        if (hasTarget) {
          const targetRef = ref(f.target, 'target');
          if (targetRef.result.kind !== 'solid') fail('REFERENCE', `target: ${targetRef.id} is not a solid`);
          const solidResult = targetRef.result as Extract<Result, { kind: 'solid' }>;
          const picked = targetRef.part === null ? solidResult.parts : [solidResult.parts[targetRef.part]];
          if (picked.length !== 1 || empty(picked[0].solid)) fail('REFERENCE', 'fit-mesh-section expects one nonempty target part');
          const s = picked[0].solid;
          if (s.kind === 'brep' && s.brep.faces.every(isFacetFace)) {
            const tri = facetTriangles(s.brep);
            sectionMesh = { positions: tri.positions, indices: tri.indices };
          } else {
            sectionMesh = brepOf(picked[0], at);
          }
        } else {
          const P = f.positions as unknown, I = f.indices as unknown;
          if (!meshArrayOk(P, 'positions')) fail('INPUT', 'positions must be x, y, z numbers within ±10000 mm');
          const nv = (P as ArrayLike<number>).length / 3;
          if (I !== undefined && !meshArrayOk(I, 'indices', nv)) fail('INPUT', `indices must be three vertex numbers a triangle, at most ${CadPartLimits.meshTriangles} triangles`);
          sectionMesh = { positions: P as ArrayLike<number>, ...(I !== undefined ? { indices: I as ArrayLike<number> } : {}) };
        }
        let planeInput: MeshSectionPlaneInput | undefined;
        if (f.planeRef !== undefined) {
          const planeOwner = ref(f.planeRef, 'planeRef');
          if (planeOwner.part !== null || planeOwner.result.kind !== 'plane') fail('REFERENCE', `planeRef: ${String(f.planeRef)} is not a construction plane`);
          const pr = planeOwner.result as Extract<Result, { kind: 'plane' }>;
          planeInput = { origin: pr.frame.o, normal: pr.plane.normal, xAxis: pr.plane.xAxis };
        } else if (f.plane !== undefined) {
          const rp = f.plane;
          if (rp === 'xy' || rp === 'xz' || rp === 'yz') planeInput = rp;
          else if (isRecord(rp)) {
            planeInput = {
              origin: xyz(rp.origin as CadPartPoint3, 'plane origin'),
              normal: xyz(rp.normal as CadPartPoint3, 'plane normal'),
              xAxis: xyz(rp.xAxis as CadPartPoint3, 'plane xAxis'),
            };
          } else fail('INPUT', 'plane must be xy, xz, yz, or { origin, normal, xAxis }');
        }
        const offsetVal = f.offset === undefined ? 0 : dim(f.offset as CadPartDim, 'offset', false);
        try {
          const fitted = fitCurvesToMeshSection(sectionMesh, {
            ...(planeInput ? { plane: planeInput } : {}),
            offset: offsetVal,
            ...(typeof f.lineTolerance === 'number' ? { lineToleranceMM: f.lineTolerance } : {}),
            ...(typeof f.arcTolerance === 'number' ? { arcToleranceMM: f.arcTolerance } : {}),
            ...(typeof f.minCircleVertices === 'number' ? { minCircleVertices: f.minCircleVertices } : {}),
          });
          const p = fitted.plane;
          const isDefaultXY = Math.hypot(p.origin[0] as number, p.origin[1] as number, p.origin[2] as number) <= 1e-12
            && Math.abs((p.normal[2] as number) - 1) <= 1e-12 && Math.abs((p.xAxis[0] as number) - 1) <= 1e-12;
          const frame = isDefaultXY ? undefined : frameOf(p, xyz, fail);
          const circleLoop = fitted.sketch.profile === 'circle'
            ? { center: fitted.sketch.center as [number, number], radius: fitted.sketch.radius }
            : undefined;
          const res: Result = {
            kind: 'sketch',
            outer: fitted.outer,
            ...(fitted.holes.length ? { holes: fitted.holes } : {}),
            ...(frame ? { frame } : {}),
            ...(circleLoop ? { authoredCircle: circleLoop } : {}),
          };
          const inputs = deps.map(d => results.get(d)!);
          const key = `fit-mesh-section:${featureMemoKey(at, f, doc, pendingMemos)}`;
          result = lookup(key, inputs) ?? res;
          remember(key, inputs, result);
        } catch (cause) {
          if (isMeshBrepError(cause)) fail('GEOMETRY', cause.message);
          throw cause;
        }
      } else if (f.kind === 'tangent-plane' || f.kind === 'plane-at-angle' || f.kind === 'three-point-plane' || f.kind === 'midplane' || f.kind === 'offset-plane') {
        const resolveSolidBrep = (targetId: string, role: string): Brep => {
          const owner = ref(targetId, role);
          if (owner.result.kind !== 'solid') fail('REFERENCE', `${role}: ${owner.id} is a ${owner.result.kind}, not a solid`);
          const solidResult = owner.result as Extract<Result, { kind: 'solid' }>;
          const parts = owner.part === null ? solidResult.parts : [solidResult.parts[owner.part]];
          if (parts.length !== 1 || empty(parts[0].solid)) fail('SELECTION', `${role}: ${targetId} must resolve to one nonempty solid`);
          return brepOf(parts[0], owner.id);
        };
        const frameToPlanar = (fr: Frame): PlanarSupport => ({
          origin: fr.o,
          normal: [fr.m[2], fr.m[5], fr.m[8]],
          xAxis: [fr.m[0], fr.m[3], fr.m[6]],
        });
        const resolvePlanarTarget = (raw: unknown, role: string): PlanarSupport => {
          if (!isRecord(raw)) fail('INPUT', `${role} must be a planar target`);
          const obj = raw as Record<string, unknown>;
          if ('planeRef' in obj) {
            if (typeof obj.planeRef !== 'string' || !obj.planeRef) fail('INPUT', `${role}.planeRef must be a string`);
            const owner = ref(obj.planeRef, role);
            if (owner.part !== null || owner.result.kind !== 'plane') fail('REFERENCE', `${role}: ${obj.planeRef} is not a construction plane`);
            return frameToPlanar((owner.result as Extract<Result, { kind: 'plane' }>).frame);
          }
          if ('plane' in obj) {
            return frameToPlanar(frameOf(obj.plane as CadPartSketchPlane, xyz, fail));
          }
          if (typeof obj.target !== 'string' || !Array.isArray(obj.faces)) fail('INPUT', `${role} must be { target, faces }, { plane }, or { planeRef }`);
          const brep = resolveSolidBrep(obj.target as string, role);
          return extractPlanarSupport(brep, obj.faces as string[]);
        };
        const resolvePointSource = (raw: unknown, role: string): Point => {
          if (Array.isArray(raw)) return xyz(raw as [CadPartDim, CadPartDim, CadPartDim], role);
          if (!isRecord(raw)) fail('INPUT', `${role} must be [x, y, z], { target, vertex }, or { target, edge }`);
          const obj = raw as Record<string, unknown>;
          if (typeof obj.target !== 'string') fail('INPUT', `${role} must be [x, y, z], { target, vertex }, or { target, edge }`);
          const brep = resolveSolidBrep(obj.target as string, role);
          if ('vertex' in obj && obj.vertex !== undefined) {
            return resolveBrepVertexById(brep, obj.vertex as string, role).point;
          }
          if ('edge' in obj && obj.edge !== undefined) {
            const edge = resolveBrepEdgeByName(brep, obj.edge as string, role);
            const [t0, t1] = curveDomain(edge.curve);
            const end = obj.end === undefined ? 'start' : obj.end;
            if (end !== 'start' && end !== 'end' && end !== 'mid') fail('INPUT', `${role}.end must be start, end, or mid`);
            const t = end === 'start' ? t0 : end === 'end' ? t1 : 0.5 * (t0 + t1);
            return evaluateCurve(edge.curve, t);
          }
          return fail('INPUT', `${role} must specify vertex or edge`);
        };
        const resolveAxisSource = (raw: unknown, role: string): AxisLine => {
          if (raw === 'x' || raw === 'y' || raw === 'z') {
            return { origin: [0, 0, 0], direction: raw === 'x' ? [1, 0, 0] : raw === 'y' ? [0, 1, 0] : [0, 0, 1] };
          }
          if (!isRecord(raw)) fail('INPUT', `${role} must be 'x' | 'y' | 'z', { target, edge }, or { origin, direction }`);
          const obj = raw as Record<string, unknown>;
          if ('edge' in obj || 'target' in obj) {
            if (typeof obj.target !== 'string' || typeof obj.edge !== 'string') fail('INPUT', `${role} edge axis must be { target, edge }`);
            const brep = resolveSolidBrep(obj.target as string, role);
            return extractAxisLineFromEdge(resolveBrepEdgeByName(brep, obj.edge as string, role));
          }
          if ('origin' in obj && 'direction' in obj) {
            return {
              origin: xyz(obj.origin as [CadPartDim, CadPartDim, CadPartDim], `${role}.origin`),
              direction: xyz(obj.direction as [CadPartDim, CadPartDim, CadPartDim], `${role}.direction`),
            };
          }
          return fail('INPUT', `${role} must be a valid axis source`);
        };

        const flip = f.flip === undefined ? false : f.flip;
        if (typeof flip !== 'boolean') fail('INPUT', 'flip must be a boolean');

        let computePlane: () => {
          plane: CadPartSketchPlane;
          contactPoint?: Point;
          angle?: number;
          parallel?: boolean;
        };

        try {
          if (f.kind === 'tangent-plane') {
            const rawSrc = (f as { source?: unknown }).source;
            if (!isRecord(rawSrc)) fail('INPUT', 'tangent-plane source must be { target, faces }');
            const srcObj = rawSrc as Record<string, unknown>;
            if (typeof srcObj.target !== 'string' || !Array.isArray(srcObj.faces)) {
              fail('INPUT', 'tangent-plane source must be { target, faces }');
            }
            const brep = resolveSolidBrep(srcObj.target as string, 'tangent-plane source');
            const carrier = extractCurvedSurfaceCarrier(brep, srcObj.faces as string[]);
            const angle = f.angle !== undefined ? dim(f.angle as CadPartDim, 'angle', false) : undefined;
            const elevation = (f as { elevation?: CadPartDim }).elevation !== undefined
              ? dim((f as { elevation?: CadPartDim }).elevation, 'elevation', false)
              : undefined;
            const rawRefPt = (f as { referencePoint?: unknown }).referencePoint;
            const rawParallel = (f as { parallelPlane?: unknown }).parallelPlane;
            const referencePoint = rawRefPt !== undefined ? resolvePointSource(rawRefPt, 'referencePoint') : undefined;
            const parallelPlane = rawParallel !== undefined ? resolvePlanarTarget(rawParallel, 'parallelPlane') : undefined;
            computePlane = () => evaluateTangentPlane(carrier, { angle, elevation, referencePoint, parallelPlane, flip });
          } else if (f.kind === 'plane-at-angle') {
            const axis = resolveAxisSource((f as { axis?: unknown }).axis, 'plane-at-angle axis');
            const angle = dim(f.angle as CadPartDim, 'angle', false);
            const rawRef = (f as { referencePlane?: unknown }).referencePlane;
            const referencePlane = rawRef !== undefined ? resolvePlanarTarget(rawRef, 'referencePlane') : undefined;
            computePlane = () => evaluatePlaneAtAngle({ axis, angle, referencePlane, flip });
          } else if (f.kind === 'three-point-plane') {
            const rawPts = (f as { points?: unknown }).points;
            if (!Array.isArray(rawPts) || rawPts.length !== 3) fail('INPUT', 'three-point-plane points must have length 3');
            const ptArr = rawPts as unknown[];
            const points: [Point, Point, Point] = [
              resolvePointSource(ptArr[0], 'points[0]'),
              resolvePointSource(ptArr[1], 'points[1]'),
              resolvePointSource(ptArr[2], 'points[2]'),
            ];
            computePlane = () => evaluateThreePointPlane({ points, flip });
          } else if (f.kind === 'offset-plane') {
            const source = resolvePlanarTarget((f as { source?: unknown }).source, 'offset-plane source');
            const offset = dim(f.offset as CadPartDim, 'offset', false);
            computePlane = () => evaluateOffsetPlane({ source, offset, flip });
          } else {
            const a = resolvePlanarTarget((f as { a?: unknown }).a, 'midplane a');
            const b = resolvePlanarTarget((f as { b?: unknown }).b, 'midplane b');
            const alternate = (f as { alternate?: unknown }).alternate === undefined ? false : (f as { alternate?: boolean }).alternate;
            if (typeof alternate !== 'boolean') fail('INPUT', 'alternate must be a boolean');
            computePlane = () => evaluateMidplane({ a, b, alternate, flip });
          }
        } catch (cause) {
          if (cause instanceof ConstructionPlaneError) fail('GEOMETRY', cause.message);
          throw cause;
        }

        const key = featureMemoKey(at, f, doc, pendingMemos);
        const inputs = deps.map(d => results.get(d)!);
        const reused = lookup(key, inputs);
        if (reused) {
          result = reused;
          reusedIds.push(at);
        } else {
          let evaluatedPlane: ReturnType<typeof computePlane>;
          try {
            evaluatedPlane = computePlane();
          } catch (cause) {
            if (cause instanceof ConstructionPlaneError) fail('GEOMETRY', cause.message);
            throw cause;
          }
          const plane: CadPartSketchPlane = evaluatedPlane.plane;
          result = {
            kind: 'plane',
            plane,
            frame: frameOf(plane, xyz, fail),
            ...(evaluatedPlane.contactPoint !== undefined ? { contactPoint: evaluatedPlane.contactPoint } : {}),
            ...(evaluatedPlane.angle !== undefined ? { angle: evaluatedPlane.angle } : {}),
            ...(evaluatedPlane.parallel !== undefined ? { parallel: evaluatedPlane.parallel } : {}),
          };
          evaluated.push(at);
        }
        remember(key, inputs, result);
      } else if (f.kind === 'sketch') {
        const cached = f.planeRef === undefined && admittedFrozen.has(f) ? lookupSketchMemo(f, doc.parameters) : undefined;
        if (cached) { result = lookup(cached.key, []) ?? cached.sketch; remember(cached.key, [], result); } else {
          const usedParams = new Map<string, number>();
          const dimTrack: Tools['dim'] = (v, what, positive) => { const x = dim(v, what, positive); if (isRecord(v) && typeof (v as { parameter?: unknown }).parameter === 'string') usedParams.set((v as { parameter: string }).parameter, x); return x; };
          const xyTrack: Tools['xy'] = (p, what) => { if (!Array.isArray(p) || p.length !== 2) fail('INPUT', `${what} must be [x, y]`); return [dimTrack(p![0], what), dimTrack(p![1], what)]; };
          const xyzTrack: Tools['xyz'] = (p, what) => { if (!Array.isArray(p) || p.length !== 3) fail('INPUT', `${what} must be [x, y, z]`); return [dimTrack(p![0], what), dimTrack(p![1], what), dimTrack(p![2], what)]; };
          if (f.plane !== undefined && f.planeRef !== undefined) fail('INPUT', 'sketch cannot specify both plane and planeRef');
          let frame: Frame | undefined;
          if (f.planeRef !== undefined) {
            const planeOwner = ref(f.planeRef, 'planeRef');
            if (planeOwner.part !== null || planeOwner.result.kind !== 'plane') fail('REFERENCE', `planeRef: ${String(f.planeRef)} is not a construction plane`);
            frame = (planeOwner.result as Extract<Result, { kind: 'plane' }>).frame;
          } else if (f.plane !== undefined) {
            frame = frameOf(f.plane as CadPartSketchPlane, xyzTrack, fail);
          }
          const loops = (key: 'regions' | 'holes') => {
            const list = f[key] as unknown;
            if (list === undefined) return {};
            if (!Array.isArray(list) || list.length > CadPartLimits.edges) fail('INPUT', `${key} must list up to 64 loops`);
            return { [key]: (list as unknown[]).map((segments, i) => sketchOuter({ profile: 'loop', segments }, xyTrack, (code, detail) => fail(code, `${key}[${i}]: ${detail}`))) };
          };
          const isExplicitOpen = (f.profile === 'polygon' || f.profile === 'loop') && f.closed === false;
          let sketch: Result;
          if (f.profile === 'curve') {
            if (f.regions !== undefined || f.holes !== undefined) fail('INPUT', 'curve sketches cannot specify regions or holes');
            const rawCurves = f.curves as unknown;
            if (!Array.isArray(rawCurves) || !rawCurves.length || rawCurves.length > CadPartLimits.edges) fail('INPUT', 'curve sketch needs 1 to 64 NURBS curves');
            const curves = (rawCurves as Record<string, unknown>[]).map((c, idx) => {
              if (!isRecord(c) || !Array.isArray(c.knots) || !Array.isArray(c.controlPoints) || !Array.isArray(c.weights) || typeof c.degree !== 'number') {
                fail('INPUT', `curves[${idx}] must be a NURBS curve`);
              }
              const curve: Curve = {
                kind: 'curve',
                id: `${at}_c${idx}`,
                degree: c.degree as number,
                knots: [...(c.knots as number[])],
                controlPoints: (c.controlPoints as unknown[]).map(p => xyzTrack(p as [CadPartDim, CadPartDim, CadPartDim], `curves[${idx}].controlPoints`)),
                weights: [...(c.weights as number[])],
              };
              try { validateCurve(curve); } catch (cause) { fail('INPUT', `curves[${idx}]: ${cause instanceof Error ? cause.message : String(cause)}`); }
              return curve;
            });
            sketch = {
              kind: 'sketch',
              outer: [],
              ...(f.closed === true ? {} : { open: true }),
              openCurves: curves,
              ...(frame ? { frame } : {}),
            };
          } else if (isExplicitOpen) {
            if (f.regions !== undefined || f.holes !== undefined) fail('INPUT', 'open sketches cannot specify regions or holes');
            let openChain: ThinChainSegmentInput[];
            if (f.profile === 'polygon') {
              if (!Array.isArray(f.points) || f.points.length < 2 || f.points.length > CadPartLimits.points) fail('INPUT', 'an open polygon needs 2 to 1024 points');
              const pts = (f.points as CadPartPoint2[]).map((p, i) => xyTrack(p, `point ${i}`));
              openChain = pts.slice(0, -1).map((start, i) => ({ kind: 'line', start, end: pts[i + 1] }));
            } else {
              if (!Array.isArray(f.segments) || !f.segments.length || f.segments.length > CadPartLimits.points) fail('INPUT', 'an open loop needs 1 to 1024 segments');
              const endPt = f.end === undefined ? undefined : xyTrack(f.end as CadPartPoint2, 'end');
              const rawSegs = f.segments as CadPartLoopSegment[];
              openChain = rawSegs.map((s, i): ThinChainSegmentInput => {
                if (!isRecord(s) || (s.kind !== 'line' && s.kind !== 'arc')) {
                  return fail('INPUT', `segment ${i} must be a line or an arc with direction ccw or cw`);
                }
                const segEnd = s.end !== undefined ? xyTrack(s.end, `segment ${i} end`)
                  : i < rawSegs.length - 1 ? xyTrack(rawSegs[i + 1].start, `segment ${i + 1} start`)
                  : endPt ?? fail('INPUT', `open loop segment ${i} requires an end point`);
                if (s.kind === 'line') return { kind: 'line', start: xyTrack(s.start, `segment ${i} start`), end: segEnd };
                if (s.direction === 'ccw' || s.direction === 'cw') {
                  return { kind: 'arc', start: xyTrack(s.start, `segment ${i} start`), end: segEnd, center: xyTrack(s.center, `segment ${i} center`), direction: s.direction };
                }
                return fail('INPUT', `segment ${i} must be a line or an arc with direction ccw or cw`);
              });
            }
            const tags = f.sideTags === undefined ? undefined : sideTagsOf(f.sideTags, { outer: openChain }, fail);
            sketch = { kind: 'sketch', outer: [], open: true, openChain, ...(frame ? { frame } : {}), ...(tags ? { tags } : {}) };
          } else {
            if (f.closed !== undefined && typeof f.closed !== 'boolean') fail('INPUT', 'closed must be a boolean');
            const authoredCircle = f.profile === 'circle' ? { center: xyTrack(f.center as CadPartPoint2, 'center'), radius: dimTrack(f.radius as CadPartDim, 'radius', true) } : undefined;
            const outer: ProfileSegmentInput[] = authoredCircle
              ? [{ kind: 'arc', start: [authoredCircle.center[0] + authoredCircle.radius, authoredCircle.center[1]], center: authoredCircle.center, direction: 'ccw' }]
              : f.profile === 'equation-curve'
                ? equationCurveOuter(f, dimTrack, doc.parameters, usedParams, fail)
                : sketchOuter(f, xyTrack, fail);
            const drawn = { outer, ...loops('regions'), ...loops('holes') } as { outer: ProfileSegmentInput[]; regions?: ProfileSegmentInput[][]; holes?: ProfileSegmentInput[][] };
            const tags = f.sideTags === undefined ? undefined : sideTagsOf(f.sideTags, drawn, fail);
            sketch = { kind: 'sketch', ...drawn, ...(frame ? { frame } : {}), ...(tags ? { tags } : {}), ...(authoredCircle ? { authoredCircle } : {}) };
          }
          const inputs = deps.map(d => results.get(d)!);
          const key = 'sketch:' + JSON.stringify(sketch); result = lookup(key, inputs) ?? sketch; remember(key, inputs, result);
          if (f.planeRef === undefined) pendingMemos.push({ kind: 'sketch', feature: f, params: [...usedParams], key, sketch: result }); }
      } else {
        const batchNode = plannedBatchChains?.get(at);
        let batchedResult: Result | undefined;
        if (batchNode && activeBatchChains) {
          const isHead = batchNode.index === 0;
          const isTail = batchNode.index === batchNode.length - 1;
          const existingChain = activeBatchChains.get(batchNode.chainId);
          if (isHead) {
            const targetRef = ref(f.target, 'target');
            const targetParts = solids(f.target, 'target', true);
            const toolParts = solids(f.tool, 'tool', true);
            if (targetParts.length === 1 && targetParts[0].solid.kind === 'brep'
              && !hasSpecialPartMetadata(targetParts[0])
              && targetRef.author?.kind !== 'sweep-curve'
              && toolParts.length <= 1
              && (!toolParts.length || !hasSpecialPartMetadata(toolParts[0]))) {
              const chain: ActiveBooleanBatchChain = {
                op: batchNode.op,
                basePart: targetParts[0],
                baseBrep: targetParts[0].solid.brep,
                toolParts: toolParts.length ? [toolParts[0]] : [],
                toolBreps: toolParts.length ? [brepOf(toolParts[0], at)] : [],
                lastStepId: at,
                aborted: false,
              };
              activeBatchChains.set(batchNode.chainId, chain);
              batchedResult = { kind: 'solid', parts: [targetParts[0]] };
              evaluated.push(at);
            }
          } else if (existingChain && !existingChain.aborted) {
            solids(f.target, 'target', true);
            const toolParts = solids(f.tool, 'tool', true);
            const toolOk = toolParts.length <= 1 && (!toolParts.length || !hasSpecialPartMetadata(toolParts[0]));
            if (toolOk) {
              if (toolParts.length === 1) {
                existingChain.toolParts.push(toolParts[0]);
                existingChain.toolBreps.push(brepOf(toolParts[0], at));
              }
              existingChain.lastStepId = at;
              if (!isTail) {
                batchedResult = { kind: 'solid', parts: [existingChain.basePart] };
                evaluated.push(at);
              } else {
                activeBatchChains.delete(batchNode.chainId);
                const finalBrep = existingChain.toolBreps.length
                  ? booleanAnalyticBatch(existingChain.baseBrep, existingChain.toolBreps, existingChain.op, { id: at })
                  : existingChain.baseBrep;
                const finalPart: Part = {
                  solid: { kind: 'brep', brep: finalBrep },
                  lineageOp: { opId: at, opKind: f.kind, inputs: [existingChain.basePart, ...existingChain.toolParts] },
                };
                batchedResult = { kind: 'solid', parts: [finalPart] };
                evaluated.push(at);
              }
            } else {
              // Flush accumulated tools cleanly onto the previous step before running this step normally.
              existingChain.aborted = true;
              activeBatchChains.delete(batchNode.chainId);
              const flushedBrep = existingChain.toolBreps.length
                ? booleanAnalyticBatch(existingChain.baseBrep, existingChain.toolBreps, existingChain.op, { id: existingChain.lastStepId })
                : existingChain.baseBrep;
              results.set(existingChain.lastStepId, {
                kind: 'solid',
                parts: [{ solid: { kind: 'brep', brep: flushedBrep } }],
              });
            }
          }
        }
        if (batchedResult !== undefined) {
          result = batchedResult;
        } else {
          const tools = { dim, xy, xyz, integer, axisOf, solids, ref, featureKind, cutSource, activeSolids, consumePart, fail, at, endpointBead }, run = operation(f, tools);
          // (O19: stored names checked against what they named before the feature builds on them, D277.)
          const shellChecksOwnReferences = f.kind === 'shell' || (f.kind === 'shell-walls' && Array.isArray(f.open));
          const expect = shellChecksOwnReferences ? null : expectOf(f, fail), compute = expect && f.kind !== 'band-surface' && f.kind !== 'blend-surface' && f.kind !== 'project-curve' && f.kind !== 'surface-patch' && f.kind !== 'ruled-surface' && f.kind !== 'offset-surface' ? expectedThen(f, tools, expect, run) : run;
          // Named results belong to their feature: equal geometry under another id has different persistent names.
          const key = featureMemoKey(at, f, doc, pendingMemos), inputs = deps.map(d => results.get(d)!);
          const reused = lookup(key, inputs);
          result = reused ?? propagateCosmeticThreads(f, deps, results, attachPartLineageSpec(f, deps, results, compute()));
          (reused ? reusedIds : evaluated).push(at);
          remember(key, inputs, result);
        }
      }
    } catch (cause) {
      if (isAbortError(cause)) throw cause;
      if (cause instanceof CadPartError) throw cause;
      const binding = boundaryBindingRefusal(cause);
      if (binding) throw new CadPartError(binding.code, at, binding.message);
      // Kernel refusals keep their own reason; anything else is reported, never swallowed.
      const known = cause instanceof BrepError || isPrismaticSolidError(cause) || isCurvedArrangementError(cause) || isExtrudedProfileError(cause) || isThinExtrudeError(cause) || isSolidMassError(cause);
      throw new CadPartError('GEOMETRY', at, known ? (cause as Error).message : `unexpected kernel failure: ${cause instanceof Error ? cause.message : String(cause)}`, undefined, kernelDiagnosticOf(cause));
    }
    results.set(at, result); features.push({ id: at, kind: f.kind, dependencies: [...new Set(deps)] });
    const recKey = currentMemoKey ?? featureMemoKey(at, f, doc, pendingMemos);
    featureRecords.set(at, { memoKey: recKey, inputDeps: [...currentInputDeps], result });
    if (profile) { profile[at] = Object.freeze({ wallTime: (performance.now() - started) / 1000, calls: Object.freeze(profiling!) }); setProfiling(null); }
  }
  // Outputs: parts not consumed by a later feature, plus first-class 3D curve outputs.
  yield;
  throwIfCancelled(options.signal);
  if (doc.features.length > 0) reportStageProgress('Complete', doc.features.length, doc.features.length);
  const outputs: CadPartOutput[] = [];
  const curveOutputs: CadPartCurveOutput[] = [];
  for (const feature of doc.features) {
    const result = results.get(feature.id)!, used = consumed.get(feature.id);
    if (result.kind === 'curve') {
      curveOutputs.push(Object.freeze({ id: feature.id, feature: feature.id, curves: Object.freeze([...result.curves]), report: result.report }));
      continue;
    }
    if (result.kind !== 'solid' || used === 'all') continue;
    result.parts.forEach((part, k) => {
      if (used?.has(k) || empty(part.solid)) return;
      outputs.push(makeOutput(partOutputId(feature, result.parts.length, part, k), feature, part));
    });
  }
  const snapshot: CadPartSnapshot = {
    document: commitFrozenDocument(doc, pendingMemos), outputs: Object.freeze(outputs),
    ...(curveOutputs.length ? { curves: Object.freeze(curveOutputs) } : {}),
    features: deepFreeze(features), recomputation: deepFreeze({ evaluated, reused: reusedIds }),
    ...(profile ? { profile: Object.freeze(profile) } : undefined),
  };
  snapshotState.set(snapshot, { cache, featureRecords, consumed, ...(options ? { options } : {}) });
  return Object.freeze(snapshot);
}

/** Result of checking whether a B-Rep is strictly exact and adoptable in the trusted geometry cache (#3869). */
export interface ExactBrepCheckResult {
  readonly exact: boolean;
  readonly reason?: string;
}

/** Verify that a B-Rep holds exact analytic/NURBS geometry (zero FacetPatch approximations, strict-valid). */
export function isExactAdoptableBrep(brep: unknown): ExactBrepCheckResult {
  if (!brep || typeof brep !== 'object' || Array.isArray(brep)) {
    return { exact: false, reason: 'not-a-brep-object' };
  }
  const b = brep as Brep;
  if (b.format !== 'barocss-brep' || b.version !== 0 || b.lengthUnit !== 'mm') {
    return { exact: false, reason: 'unsupported-brep-header' };
  }
  if (!Array.isArray(b.bodies) || !Array.isArray(b.shells) || !Array.isArray(b.faces) || !Array.isArray(b.vertices)) {
    return { exact: false, reason: 'malformed-brep-arrays' };
  }
  const family = b.source?.family;
  if (family === 'mesh' || family === 'facet' || family === 'cylindrical-wrap-assembly') {
    return { exact: false, reason: `non-exact-family:${family}` };
  }
  for (let i = 0; i < b.faces.length; i++) {
    if (isFacetFace(b.faces[i])) {
      return { exact: false, reason: 'lossy-facet-surface' };
    }
  }
  for (let i = 0; i < b.vertices.length; i++) {
    const pt = b.vertices[i]?.point;
    if (!Array.isArray(pt) || pt.length !== 3 || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1]) || !Number.isFinite(pt[2])) {
      return { exact: false, reason: 'non-finite-vertex' };
    }
  }
  try {
    const report = checkBrep(b, { strict: true });
    if (!report.valid) {
      return { exact: false, reason: `invalid-brep:${report.issues[0] ?? 'check-failed'}` };
    }
  } catch (err) {
    return { exact: false, reason: `invalid-brep:${err instanceof Error ? err.message : String(err)}` };
  }
  return { exact: true };
}

export interface PartTrustedCheckpointPart {
  readonly brep: Brep;
  readonly cosmeticThreads?: Part['cosmeticThreads'];
}

export interface PartTrustedCheckpoint {
  readonly featureId: string;
  readonly kind: CadPartFeature['kind'];
  readonly dependencies: readonly string[];
  readonly inputDeps: readonly string[];
  readonly memoKey: string;
  readonly resultKind: Result['kind'];
  readonly adoptable: boolean;
  readonly nonAdoptableReason?: string;
  readonly parts?: readonly PartTrustedCheckpointPart[];
  readonly sketch?: Extract<Result, { kind: 'sketch' }>;
  readonly plane?: Extract<Result, { kind: 'plane' }>;
  readonly curve?: Extract<Result, { kind: 'curve' }>;
}

export interface PartTrustedCheckpointExport {
  readonly adoptable: boolean;
  readonly nonAdoptableReason?: string;
  readonly checkpoints: readonly PartTrustedCheckpoint[];
  readonly consumed: Readonly<Record<string, 'all' | readonly number[]>>;
}

export type HydrateCadPartFromCheckpointsResult =
  | { readonly ok: true; readonly snapshot: CadPartSnapshot }
  | { readonly ok: false; readonly reason: string };

/**
 * Extract exact, deterministic per-feature checkpoints from an evaluated `CadPartSnapshot` for
 * trusted warm geometry caching (#3869). Any lossy/facet/non-exact body marks its checkpoint
 * `adoptable: false` so approximate shapes are never adopted.
 */
export function exportPartTrustedCheckpoints(snapshot: CadPartSnapshot): PartTrustedCheckpointExport {
  const st = snapshotState.get(snapshot);
  if (!st?.featureRecords) {
    return { adoptable: false, nonAdoptableReason: 'snapshot-missing-records', checkpoints: [], consumed: {} };
  }
  const checkpoints: PartTrustedCheckpoint[] = [];
  let allAdoptable = true;
  let firstReason: string | undefined;

  for (let i = 0; i < snapshot.features.length; i++) {
    const feat = snapshot.features[i];
    const rec = st.featureRecords.get(feat.id);
    if (!rec) {
      allAdoptable = false;
      firstReason ??= `missing-feature-record:${feat.id}`;
      checkpoints.push({
        featureId: feat.id,
        kind: feat.kind,
        dependencies: [...feat.dependencies],
        inputDeps: [],
        memoKey: '',
        resultKind: 'solid',
        adoptable: false,
        nonAdoptableReason: 'missing-feature-record',
      });
      continue;
    }

    const res = rec.result;
    if (res.kind === 'sketch') {
      checkpoints.push({
        featureId: feat.id,
        kind: feat.kind,
        dependencies: [...feat.dependencies],
        inputDeps: [...rec.inputDeps],
        memoKey: rec.memoKey,
        resultKind: 'sketch',
        adoptable: true,
        sketch: res,
      });
      continue;
    }
    if (res.kind === 'plane') {
      checkpoints.push({
        featureId: feat.id,
        kind: feat.kind,
        dependencies: [...feat.dependencies],
        inputDeps: [...rec.inputDeps],
        memoKey: rec.memoKey,
        resultKind: 'plane',
        adoptable: true,
        plane: res,
      });
      continue;
    }
    if (res.kind === 'curve') {
      checkpoints.push({
        featureId: feat.id,
        kind: feat.kind,
        dependencies: [...feat.dependencies],
        inputDeps: [...rec.inputDeps],
        memoKey: rec.memoKey,
        resultKind: 'curve',
        adoptable: true,
        curve: res,
      });
      continue;
    }

    // res.kind === 'solid'
    let cpAdoptable = true;
    let cpReason: string | undefined;
    const partsOut: PartTrustedCheckpointPart[] = [];
    for (let k = 0; k < res.parts.length; k++) {
      const part = res.parts[k];
      if (part.cylindricalWrap || part.sheet || part.gear || part.internalGear || part.bevelGear || part.worm || part.wormWheel || part.rack) {
        cpAdoptable = false;
        cpReason = 'non-serializable-domain-metadata';
        break;
      }
      if (empty(part.solid)) {
        cpAdoptable = false;
        cpReason = 'empty-solid';
        break;
      }
      let brep: Brep;
      try {
        brep = brepOf(part, `${feat.id}_${k}`);
      } catch (err) {
        cpAdoptable = false;
        cpReason = `brep-conversion-failed:${err instanceof Error ? err.message : String(err)}`;
        break;
      }
      const exact = isExactAdoptableBrep(brep);
      if (!exact.exact) {
        cpAdoptable = false;
        cpReason = exact.reason ?? 'non-exact-brep';
        break;
      }
      partsOut.push({
        brep,
        ...(part.cosmeticThreads?.length ? { cosmeticThreads: part.cosmeticThreads } : {}),
      });
    }

    if (!cpAdoptable) {
      allAdoptable = false;
      firstReason ??= cpReason;
    }
    checkpoints.push({
      featureId: feat.id,
      kind: feat.kind,
      dependencies: [...feat.dependencies],
      inputDeps: [...rec.inputDeps],
      memoKey: rec.memoKey,
      resultKind: 'solid',
      adoptable: cpAdoptable,
      ...(cpReason ? { nonAdoptableReason: cpReason } : {}),
      ...(cpAdoptable ? { parts: partsOut } : {}),
    });
  }

  const consumedOut: Record<string, 'all' | number[]> = {};
  if (st.consumed) {
    for (const [fid, used] of st.consumed.entries()) {
      consumedOut[fid] = used === 'all' ? 'all' : [...used].sort((a, b) => a - b);
    }
  }
  return {
    adoptable: allAdoptable,
    ...(firstReason ? { nonAdoptableReason: firstReason } : {}),
    checkpoints,
    consumed: consumedOut,
  };
}

function canonicalJsonString(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map(canonicalJsonString).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter(k => o[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${canonicalJsonString(o[k])}`).join(',')}}`;
}

/**
 * Hydrate a warm, frozen `CadPartSnapshot` (with populated incremental `reevaluate` cache) directly
 * from verified exact checkpoints — zero timeline re-evaluation and zero STEP re-parsing (#3869).
 * Refuses adoption cleanly (`ok: false`) if any feature, memo key, or B-Rep exactness check mismatches.
 */
function resolveSketchResult(
  f: CadPartFeature & Record<string, unknown>,
  at: string,
  doc: ReturnType<typeof admit>,
  dimTrack: Tools['dim'],
  xyTrack: Tools['xy'],
  xyzTrack: Tools['xyz'],
  resolvePlaneFrame: (planeRef: unknown) => Frame,
  fail: (code: CadPartErrorCode, detail: string, diagnostic?: KernelDiagnostic) => never,
): Extract<Result, { kind: 'sketch' }> {
  if (f.plane !== undefined && f.planeRef !== undefined) fail('INPUT', 'sketch cannot specify both plane and planeRef');
  let frame: Frame | undefined;
  if (f.planeRef !== undefined) {
    frame = resolvePlaneFrame(f.planeRef);
  } else if (f.plane !== undefined) {
    frame = frameOf(f.plane as CadPartSketchPlane, xyzTrack, fail);
  }
  const loops = (key: 'regions' | 'holes') => {
    const list = f[key] as unknown;
    if (list === undefined) return {};
    if (!Array.isArray(list) || list.length > CadPartLimits.edges) fail('INPUT', `${key} must list up to 64 loops`);
    return { [key]: (list as unknown[]).map((segments, i) => sketchOuter({ profile: 'loop', segments }, xyTrack, (code, detail) => fail(code, `${key}[${i}]: ${detail}`))) };
  };
  const isExplicitOpen = (f.profile === 'polygon' || f.profile === 'loop') && f.closed === false;
  if (f.profile === 'curve') {
    if (f.regions !== undefined || f.holes !== undefined) fail('INPUT', 'curve sketches cannot specify regions or holes');
    const rawCurves = f.curves as unknown;
    if (!Array.isArray(rawCurves) || !rawCurves.length || rawCurves.length > CadPartLimits.edges) fail('INPUT', 'curve sketch needs 1 to 64 NURBS curves');
    const curves = (rawCurves as Record<string, unknown>[]).map((c, idx) => {
      if (!isRecord(c) || !Array.isArray(c.knots) || !Array.isArray(c.controlPoints) || !Array.isArray(c.weights) || typeof c.degree !== 'number') {
        fail('INPUT', `curves[${idx}] must be a NURBS curve`);
      }
      const curve: Curve = {
        kind: 'curve',
        id: `${at}_c${idx}`,
        degree: c.degree as number,
        knots: [...(c.knots as number[])],
        controlPoints: (c.controlPoints as unknown[]).map(p => xyzTrack(p as [CadPartDim, CadPartDim, CadPartDim], `curves[${idx}].controlPoints`)),
        weights: [...(c.weights as number[])],
      };
      try { validateCurve(curve); } catch (cause) { fail('INPUT', `curves[${idx}]: ${cause instanceof Error ? cause.message : String(cause)}`); }
      return curve;
    });
    return {
      kind: 'sketch',
      outer: [],
      ...(f.closed === true ? {} : { open: true }),
      openCurves: curves,
      ...(frame ? { frame } : {}),
    };
  }
  if (isExplicitOpen) {
    if (f.regions !== undefined || f.holes !== undefined) fail('INPUT', 'open sketches cannot specify regions or holes');
    let openChain: ThinChainSegmentInput[];
    if (f.profile === 'polygon') {
      if (!Array.isArray(f.points) || f.points.length < 2 || f.points.length > CadPartLimits.points) fail('INPUT', 'an open polygon needs 2 to 1024 points');
      const pts = (f.points as CadPartPoint2[]).map((p, i) => xyTrack(p, `point ${i}`));
      openChain = pts.slice(0, -1).map((start, i) => ({ kind: 'line', start, end: pts[i + 1] }));
    } else {
      if (!Array.isArray(f.segments) || !f.segments.length || f.segments.length > CadPartLimits.points) fail('INPUT', 'an open loop needs 1 to 1024 segments');
      const endPt = f.end === undefined ? undefined : xyTrack(f.end as CadPartPoint2, 'end');
      const rawSegs = f.segments as CadPartLoopSegment[];
      openChain = rawSegs.map((s, i): ThinChainSegmentInput => {
        if (!isRecord(s) || (s.kind !== 'line' && s.kind !== 'arc')) {
          return fail('INPUT', `segment ${i} must be a line or an arc with direction ccw or cw`);
        }
        const segEnd = s.end !== undefined ? xyTrack(s.end, `segment ${i} end`)
          : i < rawSegs.length - 1 ? xyTrack(rawSegs[i + 1].start, `segment ${i + 1} start`)
          : endPt ?? fail('INPUT', `open loop segment ${i} requires an end point`);
        if (s.kind === 'line') return { kind: 'line', start: xyTrack(s.start, `segment ${i} start`), end: segEnd };
        if (s.direction === 'ccw' || s.direction === 'cw') {
          return { kind: 'arc', start: xyTrack(s.start, `segment ${i} start`), end: segEnd, center: xyTrack(s.center, `segment ${i} center`), direction: s.direction };
        }
        return fail('INPUT', `segment ${i} must be a line or an arc with direction ccw or cw`);
      });
    }
    const tags = f.sideTags === undefined ? undefined : sideTagsOf(f.sideTags, { outer: openChain }, fail);
    return { kind: 'sketch', outer: [], open: true, openChain, ...(frame ? { frame } : {}), ...(tags ? { tags } : {}) };
  }
  if (f.closed !== undefined && typeof f.closed !== 'boolean') fail('INPUT', 'closed must be a boolean');
  const authoredCircle = f.profile === 'circle' ? { center: xyTrack(f.center as CadPartPoint2, 'center'), radius: dimTrack(f.radius as CadPartDim, 'radius', true) } : undefined;
  const outer: ProfileSegmentInput[] = authoredCircle
    ? [{ kind: 'arc', start: [authoredCircle.center[0] + authoredCircle.radius, authoredCircle.center[1]], center: authoredCircle.center, direction: 'ccw' }]
    : f.profile === 'equation-curve'
      ? equationCurveOuter(f, dimTrack, doc.parameters, new Map(), fail)
      : sketchOuter(f, xyTrack, fail);
  const drawn = { outer, ...loops('regions'), ...loops('holes') } as { outer: ProfileSegmentInput[]; regions?: ProfileSegmentInput[][]; holes?: ProfileSegmentInput[][] };
  const tags = f.sideTags === undefined ? undefined : sideTagsOf(f.sideTags, drawn, fail);
  return { kind: 'sketch', ...drawn, ...(frame ? { frame } : {}), ...(tags ? { tags } : {}), ...(authoredCircle ? { authoredCircle } : {}) };
}

function resolveDocDimForHydrate(
  v: CadPartDim | undefined,
  what: string,
  parameters: Record<string, number>,
  fail: (code: CadPartErrorCode, detail: string) => never,
  positive = false,
): number {
  let x: unknown = v;
  if (isRecord(v)) {
    if (isCadPartDimLinear(v)) {
      if (!Object.hasOwn(parameters, v.parameter)) fail('PARAMETER', `${what}: unknown parameter ${v.parameter}`);
      x = resolveCadPartDim(v, parameters);
    } else if (isCadPartDimExpr(v)) {
      const missing = cadPartDimParameters(v).find(name => !Object.hasOwn(parameters, name));
      if (missing) fail('PARAMETER', `${what}: unknown parameter ${missing}`);
      x = resolveCadPartDim(v, parameters);
    } else {
      const name = (v as { parameter: unknown }).parameter;
      fail('PARAMETER', `${what}: unknown parameter ${String(name)}`);
    }
  }
  if (typeof x !== 'number' || !Number.isFinite(x) || Math.abs(x) > CadPartLimits.length) fail('PARAMETER', `${what} must be a finite length within ±10000 mm`);
  if (positive && !((x as number) > 0)) fail('PARAMETER', `${what} must be positive`);
  return x as number;
}

export function hydrateCadPartFromCheckpoints(
  input: CadPartDocument,
  exported: PartTrustedCheckpointExport,
  options: CadPartEvaluationOptions = {},
): HydrateCadPartFromCheckpointsResult {
  if (!exported || !exported.adoptable || !Array.isArray(exported.checkpoints)) {
    return { ok: false, reason: exported?.nonAdoptableReason ?? 'checkpoints-not-adoptable' };
  }
  let doc: CadPartDocument;
  try {
    doc = admit(input);
  } catch (err) {
    return { ok: false, reason: `document-admit-failed:${err instanceof Error ? err.message : String(err)}` };
  }
  if (exported.checkpoints.length !== doc.features.length) {
    return { ok: false, reason: 'feature-count-mismatch' };
  }

  const cache: Cache = new Map();
  const results = new Map<string, Result>();
  const featureRecords = new Map<string, { readonly memoKey: string; readonly inputDeps: readonly string[]; readonly result: Result }>();
  const pendingMemos: PendingFeatureMemo[] = [];
  const features: { id: string; kind: CadPartFeature['kind']; dependencies: string[] }[] = [];
  const reusedIds: string[] = [];

  for (let i = 0; i < doc.features.length; i++) {
    const f = doc.features[i] as CadPartFeature & Record<string, unknown>;
    const cp = exported.checkpoints[i];
    if (!cp || !cp.adoptable || cp.featureId !== f.id || cp.kind !== f.kind) {
      return { ok: false, reason: `checkpoint-mismatch:${f.id}` };
    }

    // Verify exact feature memo key for non-sketch features so any 1-byte parameter/STEP mismatch is rejected.
    if (f.kind !== 'sketch') {
      const expectedKey = featureMemoKey(f.id, f, doc, pendingMemos);
      if (cp.memoKey !== expectedKey) {
        return { ok: false, reason: `feature-memo-key-mismatch:${f.id}` };
      }
    }

    const depResults: Result[] = [];
    for (let d = 0; d < cp.inputDeps.length; d++) {
      const depRes = results.get(cp.inputDeps[d]);
      if (!depRes) return { ok: false, reason: `missing-dependency-result:${f.id}->${cp.inputDeps[d]}` };
      depResults.push(depRes);
    }

    let hydratedResult: Result;
    if (cp.resultKind === 'sketch') {
      if (!cp.sketch || cp.sketch.kind !== 'sketch') return { ok: false, reason: `missing-sketch-payload:${f.id}` };
      if (!cp.memoKey.startsWith('sketch:')) return { ok: false, reason: `sketch-memo-key-mismatch:${f.id}` };
      try {
        const parsedMemo = JSON.parse(cp.memoKey.slice('sketch:'.length));
        const cpCanonical = canonicalJsonString(cp.sketch);
        if (canonicalJsonString(parsedMemo) !== cpCanonical) {
          return { ok: false, reason: `sketch-memo-key-mismatch:${f.id}` };
        }
        // Validate directly against doc.features[i] so direct callers cannot adopt stale sketch geometry!
        const failHydrate = (code: CadPartErrorCode, detail: string): never => {
          throw new CadPartError(code, f.id, detail);
        };
        const dimH: Tools['dim'] = (v, what, positive) => resolveDocDimForHydrate(v, what, doc.parameters, failHydrate, positive);
        const xyH: Tools['xy'] = (p, what) => {
          if (!Array.isArray(p) || p.length !== 2) failHydrate('INPUT', `${what} must be [x, y]`);
          return [dimH(p![0], what), dimH(p![1], what)];
        };
        const xyzH: Tools['xyz'] = (p, what) => {
          if (!Array.isArray(p) || p.length !== 3) failHydrate('INPUT', `${what} must be [x, y, z]`);
          return [dimH(p![0], what), dimH(p![1], what), dimH(p![2], what)];
        };
        const expectedSketch = resolveSketchResult(
          f,
          f.id,
          doc,
          dimH,
          xyH,
          xyzH,
          (planeRef) => {
            if (typeof planeRef !== 'string') return failHydrate('REFERENCE', 'planeRef must name an earlier feature');
            const planeRes = results.get(planeRef);
            if (!planeRes || planeRes.kind !== 'plane') return failHydrate('REFERENCE', `planeRef: ${planeRef} is not a construction plane`);
            return planeRes.frame;
          },
          failHydrate,
        );
        if (canonicalJsonString(expectedSketch) !== cpCanonical) {
          return { ok: false, reason: `sketch-doc-mismatch:${f.id}` };
        }
      } catch {
        return { ok: false, reason: `sketch-memo-key-mismatch:${f.id}` };
      }
      hydratedResult = cp.sketch;
    } else if (cp.resultKind === 'plane') {
      if (!cp.plane || cp.plane.kind !== 'plane') return { ok: false, reason: `missing-plane-payload:${f.id}` };
      hydratedResult = cp.plane;
    } else if (cp.resultKind === 'curve') {
      if (!cp.curve || cp.curve.kind !== 'curve') return { ok: false, reason: `missing-curve-payload:${f.id}` };
      hydratedResult = cp.curve;
    } else {
      if (!Array.isArray(cp.parts)) return { ok: false, reason: `missing-solid-parts:${f.id}` };
      const hydratedParts: Part[] = [];
      for (let k = 0; k < cp.parts.length; k++) {
        const p = cp.parts[k];
        const exact = isExactAdoptableBrep(p?.brep);
        if (!exact.exact) return { ok: false, reason: `non-exact-hydrated-brep:${f.id}:${exact.reason ?? 'invalid'}` };
        hydratedParts.push({
          solid: { kind: 'brep', brep: p.brep },
          brep: p.brep,
          ...(p.cosmeticThreads?.length ? { cosmeticThreads: p.cosmeticThreads } : {}),
        });
      }
      hydratedResult = { kind: 'solid', parts: hydratedParts };
    }

    results.set(f.id, hydratedResult);
    features.push({ id: f.id, kind: f.kind, dependencies: [...cp.dependencies] });
    if (f.kind !== 'sketch') reusedIds.push(f.id);
    const list = cache.get(cp.memoKey);
    if (list) list.push({ deps: depResults, result: hydratedResult });
    else cache.set(cp.memoKey, [{ deps: depResults, result: hydratedResult }]);
    featureRecords.set(f.id, { memoKey: cp.memoKey, inputDeps: [...cp.inputDeps], result: hydratedResult });
  }

  const consumed = new Map<string, Set<number> | 'all'>();
  for (const [fid, used] of Object.entries(exported.consumed ?? {})) {
    consumed.set(fid, used === 'all' ? 'all' : new Set(used));
  }

  const outputs: CadPartOutput[] = [];
  const curveOutputs: CadPartCurveOutput[] = [];
  for (const feature of doc.features) {
    const result = results.get(feature.id)!;
    const used = consumed.get(feature.id);
    if (result.kind === 'curve') {
      curveOutputs.push(Object.freeze({ id: feature.id, feature: feature.id, curves: Object.freeze([...result.curves]), report: result.report }));
      continue;
    }
    if (result.kind !== 'solid' || used === 'all') continue;
    result.parts.forEach((part, k) => {
      if (used?.has(k) || empty(part.solid)) return;
      outputs.push(makeOutput(partOutputId(feature, result.parts.length, part, k), feature, part));
    });
  }

  const snapshot: CadPartSnapshot = {
    document: commitFrozenDocument(doc, pendingMemos),
    outputs: Object.freeze(outputs),
    ...(curveOutputs.length ? { curves: Object.freeze(curveOutputs) } : {}),
    features: deepFreeze(features),
    recomputation: deepFreeze({ evaluated: [], reused: reusedIds }),
  };
  snapshotState.set(snapshot, { cache, featureRecords, consumed, ...(options ? { options } : {}) });
  return { ok: true, snapshot: Object.freeze(snapshot) };
}

/** A snapshot's evaluation cache and options, so a re-evaluation reuses what it can (R7.3b). */
const snapshotState = new WeakMap<CadPartSnapshot, {
  readonly cache: Cache | undefined;
  readonly featureRecords?: ReadonlyMap<string, { readonly memoKey: string; readonly inputDeps: readonly string[]; readonly result: Result }>;
  readonly consumed?: ReadonlyMap<string, Set<number> | 'all'>;
  readonly options?: CadPartEvaluationOptions;
}>();
/** Internal read receipts require an actual evaluated snapshot, including one opened from a saved document. */
export function assertEvaluatedSnapshot(snapshot: CadPartSnapshot): void {
  if (!snapshotState.has(snapshot)) throw new CadPartError('INPUT', null, 'The read receipt needs a snapshot from evaluateCadPart, reevaluate or loadCadPart.');
}
/** The output of a snapshot by id; refused, REFERENCE, when there is none. */
export function outputOf(snapshot: CadPartSnapshot, id: string): CadPartOutput {
  const o = snapshot.outputs.find(x => x.id === id); if (!o) throw new CadPartError('REFERENCE', null, `no output ${id}`); return o;
}
function reevaluateTarget(
  snapshot: CadPartSnapshot,
  change: { readonly parameters: Readonly<Record<string, number>> } | { readonly document: CadPartDocument },
  options?: CadPartEvaluationOptions,
): { doc: CadPartDocument; cache: Cache | undefined; merged: CadPartEvaluationOptions | undefined } {
  const st = snapshotState.get(snapshot), doc = snapshot.document;
  const merged = options ? { ...st?.options, ...options } : st?.options;
  if ('document' in change) return { doc: change.document, cache: st?.cache, merged };
  const parameters = { ...doc.parameters };
  for (const [k, v] of Object.entries(change.parameters)) { if (!Object.hasOwn(parameters, k)) throw new CadPartError('PARAMETER', null, `unknown parameter ${k}`); parameters[k] = v; }
  return { doc: { ...doc, parameters }, cache: st?.cache, merged };
}

/**
 * A snapshot evaluated again: with new parameter values (`parameters`, each one the document declares), or another
 * document (`document`); every feature whose resolved definition is unchanged is reused.
 */
export function reevaluate(snapshot: CadPartSnapshot, change: { readonly parameters: Readonly<Record<string, number>> } | { readonly document: CadPartDocument }, options?: CadPartEvaluationOptions): CadPartSnapshot {
  const target = reevaluateTarget(snapshot, change, options);
  return evaluateCadPart(target.doc, target.cache, target.merged);
}

/**
 * Asynchronous counterpart to `reevaluate` that yields between feature steps via `yieldTick`.
 */
export function reevaluateAsync(
  snapshot: CadPartSnapshot,
  change: { readonly parameters: Readonly<Record<string, number>> } | { readonly document: CadPartDocument },
  options?: CadPartEvaluationOptions,
  yieldTick?: () => Promise<void>,
): Promise<CadPartSnapshot> {
  const target = reevaluateTarget(snapshot, change, options);
  return evaluateCadPartAsync(target.doc, target.cache, target.merged, yieldTick);
}
/** A snapshot's document as saved text (a mesh's typed arrays written as plain arrays). */
export const saveCadPart = (snapshot: CadPartSnapshot): string => JSON.stringify(snapshot.document, (_, v) => isMeshArray(v) ? Array.from(v) : v) + '\n';

/** Parses and evaluates a saved part document. */
export function loadCadPart(text: string): CadPartSnapshot {
  if (typeof text !== 'string' || text.length > CadPartLimits.fileBytes) throw new CadPartError('FORMAT', null, 'a part document of at most 4 MiB is required');
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw new CadPartError('FORMAT', null, 'malformed JSON'); }
  return evaluateCadPart(parsed as CadPartDocument);
}
export const emptyCadPart = (): CadPartDocument => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [] });

function deepFreeze<T>(v: T): T { if (v && typeof v === 'object' && !ArrayBuffer.isView(v) && !Object.isFrozen(v)) { Object.freeze(v); for (const x of Object.values(v)) deepFreeze(x); } return v; }

export type Tools = {
  dim: (v: CadPartDim | undefined, what: string, positive?: boolean) => number; xy: (p: CadPartPoint2 | undefined, what: string) => XY; xyz: (p: CadPartPoint3 | undefined, what: string) => Point;
  integer: (v: unknown, what: string, lo: number, hi: number) => number; axisOf: (v: unknown) => CadPartAxis; solids: (r: unknown, what: string, allowEmpty?: boolean) => Part[];
  ref: (r: unknown, what: string) => { id: string; part: number | null; result: Result; author?: CadPartFeature };
  featureKind: (id: string) => CadPartFeature['kind'] | undefined;
  cutSource: (r: unknown, source?: unknown, pattern?: PriorCircularPattern) => { seed: Part; resolveSteps: (at: string) => readonly PatternStep[]; prior?: PriorRectangularCut; priorCircular?: PriorCircularCut };
  activeSolids: () => readonly ActiveSolidCandidate[];
  consumePart: (id: string, partIndex: number) => void;
  fail: (code: CadPartErrorCode, detail: string, diagnostic?: KernelDiagnostic) => never; at: string;
  endpointBead: (f: EndpointBeadFeature, byMember: ReadonlyMap<number, Part>, frame: string) => Result;
};

function frameOf(plane: CadPartSketchPlane, xyz: Tools['xyz'], fail: Tools['fail']): Frame {
  if (!isRecord(plane)) fail('INPUT', 'plane must be { origin, normal, xAxis }');
  const direction = (v: unknown, what: string): Point => {
    if (!Array.isArray(v) || v.length !== 3 || !v.every(c => typeof c === 'number' && Number.isFinite(c))) fail('INPUT', `plane ${what} must be [x, y, z]`);
    const l = Math.hypot(...(v as number[]));
    if (!(l > 1e-12)) fail('INPUT', `plane ${what} must not be zero`);
    return (v as number[]).map(c => c / l) as unknown as Point;
  };
  // Zero rounding noise (< 1e-12) and renormalize so axis-aligned planes stay exact without flattening shallow tilts.
  const snap = (v: Point): Point => {
    const zeroed = v.map(c => (Math.abs(c) < 1e-12 ? 0 : c)) as Point;
    const l = Math.hypot(zeroed[0], zeroed[1], zeroed[2]);
    return (l > 0 ? zeroed.map(c => (c / l === 0 ? 0 : c / l)) : zeroed) as Point;
  };
  const n = snap(direction(plane.normal, 'normal')), x0 = direction(plane.xAxis, 'xAxis');
  if (Math.abs(dot(x0, n)) > 1e-9) fail('INPUT', 'plane xAxis must be perpendicular to its normal');
  const x = snap(unit(sub(x0, scale(n, dot(x0, n))))), y = snap(cross(n, x));
  return { m: [x[0], y[0], n[0], x[1], y[1], n[1], x[2], y[2], n[2]], o: xyz(plane.origin, 'plane origin') };
}
/** A point of a sketch's own XYZ in the part. */
const framed = (frame: Frame | undefined, p: Point): Point => !frame ? p : [frame.m[0] * p[0] + frame.m[1] * p[1] + frame.m[2] * p[2] + frame.o[0], frame.m[3] * p[0] + frame.m[4] * p[1] + frame.m[5] * p[2] + frame.o[1], frame.m[6] * p[0] + frame.m[7] * p[1] + frame.m[8] * p[2] + frame.o[2]];
const ADMITTED_PATTERN_TARGET_KINDS: ReadonlySet<CadPartFeature['kind']> = new Set([
  'difference', 'union', 'hole', 'blind-drill-hole', 'rib', 'rectangular-relief', 'mounting-boss', 'lip-groove', 'snap-fit', 'snap-groove', 'keyhole-slot', 'captive-nut-slot', 'panel-cutout', 'cable-grommet', 'vent', 'web', 'plastic-rest', 'living-hinge', 'cell-grid',
]);

function coaxialHoleAxes(a: HoleAxisSpec | undefined, b: HoleAxisSpec): boolean {
  if (!a) return false;
  const d = dot(a.dir, b.dir);
  if (Math.abs(Math.abs(d) - 1) > 1e-6) return false;
  const delta = sub(b.origin, a.origin);
  const proj = dot(delta, b.dir);
  return dot(delta, delta) - proj * proj <= 1e-10;
}

function buildHolePart(
  parent: Part,
  solid: Solid,
  ownSteps: readonly PatternStep[],
  holeAxis: HoleAxisSpec,
  at: string,
  parentMeta: { id: string; author?: CadPartFeature } | null,
): Part {
  const baseAt = at.replace(/_p\d+$/, '');
  const sameInlineHolePattern = parentMeta !== null && parentMeta.id.startsWith(`${baseAt}_p`);
  const coaxialCounterbore = parentMeta !== null
    && (parentMeta.author?.kind === 'hole' || parentMeta.author?.kind === 'blind-drill-hole')
    && coaxialHoleAxes(parent.holeAxis, holeAxis);
  const inherited = (sameInlineHolePattern || coaxialCounterbore) && parent.patternSteps?.length ? parent.patternSteps : [];
  return { solid, patternSteps: [...inherited, ...ownSteps], holeAxis };
}

/** Parts made from sheets or gears (holes, cuts, single-gear unions) carrying their sheet/gear metadata forward (#1066). */
const carryMetadataFrom = (q: Part, from: Part | undefined): Part => {
  if (!from) return q;
  const hasGear = from.gear || from.gearPlace || from.internalGear || from.internalPlace;
  if (!from.sheet && !hasGear) return q;
  return {
    ...q,
    ...(from.sheet && !q.sheet ? { sheet: from.sheet } : {}),
    ...(from.gear && !q.gear ? { gear: from.gear } : {}),
    ...(from.gearPlace && !q.gearPlace ? { gearPlace: from.gearPlace } : {}),
    ...(from.internalGear && !q.internalGear ? { internalGear: from.internalGear } : {}),
    ...(from.internalPlace && !q.internalPlace ? { internalPlace: from.internalPlace } : {}),
  };
};
const carrySheet = (r: Result, from: readonly Part[]): Result =>
  r.kind === 'solid' && from.some(p => p.sheet || p.gear || p.gearPlace || p.internalGear || p.internalPlace)
    ? { kind: 'solid', parts: r.parts.map((q, i) => carryMetadataFrom(q, from[i])) }
    : r;
/** A result built on a sketch's own XY, moved onto its plane. */
/** A guide given in world coordinates, into a sketch frame's (z along its normal); left as given when it is not well formed (the loft refuses it). */
function guideInFrame(g: Record<string, unknown>, frame: Frame | undefined): Record<string, unknown> {
  const P = g.controlPoints;
  if (!frame || !Array.isArray(P) || !P.every(q => Array.isArray(q) && q.length === 3 && q.every(x => typeof x === 'number' && Number.isFinite(x)))) return g;
  const m = frame.m, o = frame.o;
  return { ...g, controlPoints: (P as number[][]).map(q => { const d = [q[0] - o[0], q[1] - o[1], q[2] - o[2]]; return [0, 1, 2].map(k => m[k] * d[0] + m[3 + k] * d[1] + m[6 + k] * d[2]); }) };
}
const placed = (frame: Frame | undefined, compute: () => Result): (() => Result) =>
  !frame ? compute : () => { const r = compute(); return r.kind === 'solid' ? moveAll(r.parts, frame.m, frame.o) : r; };

/** A profile loop's points: its lines' starts, sampled arcs, and sampled NURBS curves. */
function loopPoints(loop: readonly ProfileSegmentInput[]): [number, number][] {
  const out: [number, number][] = [];
  loop.forEach((s, i) => {
    out.push([s.start[0], s.start[1]]);
    if (s.kind === 'arc') {
      const end = loop[(i + 1) % loop.length].start, c = s.center, r = Math.hypot(s.start[0] - c[0], s.start[1] - c[1]);
      const a0 = Math.atan2(s.start[1] - c[1], s.start[0] - c[0]), a1 = Math.atan2(end[1] - c[1], end[0] - c[0]);
      let sweep = s.direction === 'ccw' ? a1 - a0 : a0 - a1; if (sweep <= 1e-12) sweep += 2 * Math.PI;
      const n = Math.max(2, Math.ceil(sweep / (Math.PI / 16)));
      for (let k = 1; k < n; k++) { const a = a0 + (s.direction === 'ccw' ? 1 : -1) * sweep * k / n; out.push([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]); }
      return;
    }
    if (s.kind === 'nurbs') {
      const [u0, u1] = nurbs2Domain(s);
      const n = Math.max(8, s.controlPoints.length * 3);
      for (let k = 1; k < n; k++) {
        const pt = evaluateNurbs2(s, u0 + ((u1 - u0) * k) / n);
        out.push([pt[0], pt[1]]);
      }
    }
  });
  return out;
}

function equationCurveOuter(
  f: Record<string, unknown>,
  dimTrack: Tools['dim'],
  parameters: Readonly<Record<string, number>>,
  usedParams: Map<string, number>,
  fail: Tools['fail'],
): ProfileSegmentInput[] {
  const mode = f.mode;
  if (mode !== 'parametric' && mode !== 'explicit') {
    fail('INPUT', 'equation-curve mode must be "parametric" or "explicit"');
  }
  if (typeof f.yExpr !== 'string' || !f.yExpr.trim()) {
    fail('INPUT', 'equation-curve yExpr must be a non-empty formula string');
  }
  const xExpr = mode === 'parametric'
    ? (typeof f.xExpr === 'string' && f.xExpr.trim() ? f.xExpr : fail('INPUT', 'parametric equation-curve requires xExpr'))
    : undefined;
  for (const name of equationCurveParameters({ mode: mode as 'parametric' | 'explicit', xExpr, yExpr: f.yExpr }, parameters)) {
    if (!Object.hasOwn(parameters, name)) fail('PARAMETER', `equation-curve: unknown parameter ${name}`);
    usedParams.set(name, parameters[name]);
  }
  const tMin = mode === 'parametric' ? dimTrack(f.tMin as CadPartDim, 'tMin', false) : undefined;
  const tMax = mode === 'parametric' ? dimTrack(f.tMax as CadPartDim, 'tMax', false) : undefined;
  const xMin = mode === 'explicit' ? dimTrack(f.xMin as CadPartDim, 'xMin', false) : undefined;
  const xMax = mode === 'explicit' ? dimTrack(f.xMax as CadPartDim, 'xMax', false) : undefined;
  const res = evaluateEquationCurve({
    mode: mode as 'parametric' | 'explicit',
    xExpr,
    yExpr: f.yExpr,
    tMin,
    tMax,
    xMin,
    xMax,
    rangeUnit: f.rangeUnit as EquationCurveRangeUnit | undefined,
    samples: typeof f.samples === 'number' ? f.samples : undefined,
    close: f.close as EquationCurveCloseMode | undefined,
  }, parameters);
  if (!res.ok) fail('GEOMETRY', res.error, res.diagnostic);
  if (!res.result.closedProfile) {
    fail('INPUT', 'equation-curve sketch requires a closed profile (set close or matching endpoints)');
  }
  return res.result.segments.map((s): ProfileSegmentInput => s.kind === 'line'
    ? { kind: 'line', start: [s.start[0], s.start[1]] }
    : {
        kind: 'nurbs',
        start: [s.start[0], s.start[1]],
        degree: s.degree,
        knots: [...s.knots],
        controlPoints: s.controlPoints.map(p => [p[0], p[1]] as XY),
        weights: [...s.weights],
      });
}

function sketchOuter(f: Record<string, unknown>, xy: Tools['xy'], fail: Tools['fail']): ProfileSegmentInput[] {
  if (f.profile === 'rectangle') {
    const a = xy(f.min as CadPartPoint2, 'min'), b = xy(f.max as CadPartPoint2, 'max');
    if (!(a[0] < b[0] && a[1] < b[1])) fail('PARAMETER', 'rectangle min must be below max on both axes');
    return [[a[0], a[1]], [b[0], a[1]], [b[0], b[1]], [a[0], b[1]]].map(start => ({ kind: 'line', start: start as XY }));
  }
  if (f.profile === 'polygon') {
    if (!Array.isArray(f.points) || f.points.length < 3 || f.points.length > CadPartLimits.points) fail('INPUT', 'a polygon needs 3 to 1024 points');
    return (f.points as CadPartPoint2[]).map((p, i) => ({ kind: 'line', start: xy(p, `point ${i}`) }));
  }
  if (f.profile === 'loop') {
    if (!Array.isArray(f.segments) || !f.segments.length || f.segments.length > CadPartLimits.points) fail('INPUT', 'a loop needs 1 to 1024 segments');
    return (f.segments as CadPartLoopSegment[]).map((s, i): ProfileSegmentInput => {
      if (!isRecord(s)) fail('INPUT', `segment ${i} must be an object`);
      if (s.kind === 'line') return { kind: 'line', start: xy(s.start, `segment ${i} start`) };
      if (s.kind === 'arc' && (s.direction === 'ccw' || s.direction === 'cw')) return { kind: 'arc', start: xy(s.start, `segment ${i} start`), center: xy(s.center, `segment ${i} center`), direction: s.direction };
      if (s.kind === 'nurbs') {
        const start = xy(s.start, `segment ${i} start`);
        if (typeof s.degree !== 'number' || !Number.isInteger(s.degree) || s.degree < 1 || s.degree > 5) fail('INPUT', `segment ${i} degree must be 1..5`);
        if (!Array.isArray(s.controlPoints) || s.controlPoints.length < 2) fail('INPUT', `segment ${i} needs controlPoints`);
        const controlPoints = s.controlPoints.map((p, k) => xy(p, `segment ${i} controlPoints[${k}]`));
        if (!Array.isArray(s.knots) || s.knots.some(k => typeof k !== 'number' || !Number.isFinite(k))) fail('INPUT', `segment ${i} knots must be finite numbers`);
        const weights = s.weights === undefined ? undefined : (
          Array.isArray(s.weights) && s.weights.every(w => typeof w === 'number' && Number.isFinite(w) && w > 0)
            ? [...s.weights]
            : fail('INPUT', `segment ${i} weights must be positive finite numbers`)
        );
        return { kind: 'nurbs', start, degree: s.degree, knots: [...s.knots], controlPoints, ...(weights ? { weights } : {}) };
      }
      return fail('INPUT', `segment ${i} must be a line, an arc with direction ccw or cw, or a nurbs curve`);
    });
  }
  return fail('INPUT', 'sketch profile must be rectangle, circle, polygon, loop, or equation-curve');
}

/** A sketch's `sideTags` checked against its loops: one tag a side, each a name, none twice (R10a, D86). */
function sideTagsOf(v: unknown, drawn: { outer: readonly unknown[]; regions?: readonly (readonly unknown[])[]; holes?: readonly (readonly unknown[])[] }, fail: Tools['fail']): SideTags {
  if (!isRecord(v)) return fail('INPUT', 'sideTags must be { outer, regions?, holes? }');
  const seen = new Set<string>();
  const list = (x: unknown, n: number, what: string): string[] => {
    if (!Array.isArray(x) || x.length !== n) fail('INPUT', `sideTags.${what} must give ${n} tag${n === 1 ? '' : 's'}, one a side`);
    for (const t of x as unknown[]) {
      if (typeof t !== 'string' || !SIDE_TAG.test(t)) fail('INPUT', `sideTags.${what}: ${JSON.stringify(t)} is not a tag (letters, digits, _ or -, 1 to 32)`);
      if (seen.has(t as string)) fail('INPUT', `sideTags: ${t as string} is given twice`);
      seen.add(t as string);
    }
    return [...x as string[]];
  };
  const lists = (key: 'regions' | 'holes') => {
    const loops = drawn[key] ?? [], x = v[key];
    if (x === undefined) { if (loops.length) fail('INPUT', `sideTags.${key} must tag the ${loops.length} ${key === 'regions' ? 'region' : 'hole'} loop${loops.length === 1 ? '' : 's'}`); return {}; }
    if (!Array.isArray(x) || x.length !== loops.length) fail('INPUT', `sideTags.${key} must give one list a loop (${loops.length})`);
    return { [key]: loops.map((l, i) => list((x as unknown[])[i], l.length, `${key}[${i}]`)) };
  };
  return { outer: list(v.outer, drawn.outer.length, 'outer'), ...lists('regions'), ...lists('holes') };
}

function exactSweepFaceEditSource(author: CadPartFeature | undefined, ref: Tools['ref']) {
  if (author?.kind !== 'sweep-curve' || author.mode !== 'exact' || !author.path) return;
  const sketch = ref(author.sketch, 'face edit sweep sketch').result;
  if (sketch.kind !== 'sketch' || sketch.regions?.length) return;
  const frame = sketch.frame?.m ?? [1, 0, 0, 0, 1, 0, 0, 0, 1];
  return {
    id: author.id, mode: 'exact' as const, outer: sketch.outer, holes: sketch.holes, sideTags: sketch.tags,
    path: cloneCurve(author.path, 'path'),
    xAxis: [frame[0], frame[3], frame[6]] as Point,
    yAxis: [frame[1], frame[4], frame[7]] as Point,
  };
}

/** One original zero-draft rectangular prism, with only single-part translation wrappers. */
function originalRectangularPrism(reference: unknown, part: Part, t: Tools, label: string): boolean {
  let current = t.ref(reference, label), owner = part;
  const seen = new Set<string>();
  for (;;) {
    if (seen.has(current.id) || current.result.kind !== 'solid' || current.result.parts.length !== 1
      || current.result.parts[0] !== owner) return false;
    seen.add(current.id);
    if (current.author?.kind !== 'translate') break;
    const parent = t.ref(current.author.target, `${label} parent`);
    if (parent.result.kind !== 'solid' || parent.result.parts.length !== 1 || owner.moved?.from !== parent.result.parts[0]) return false;
    current = parent; owner = parent.result.parts[0];
  }
  if (current.author?.kind !== 'extrude' || (current.author.draft !== undefined && current.author.draft !== 0)) return false;
  const sketch = t.ref(current.author.sketch, `${label} sketch`);
  if (sketch.author?.kind !== 'sketch' || sketch.result.kind !== 'sketch' || sketch.result.regions?.length
    || sketch.result.holes?.length) return false;
  // The evaluated native section, rather than a feature label, proves the primitive's four sides.
  const { segments } = buildProfileLoop(sketch.result.outer);
  if (segments.some(segment => segment.kind !== 'line')
    || !priorCutRectangle(segments.map(segment => ({ kind: 'line' as const, a: segment.start, b: segment.end })))) return false;
  if (part.solid.kind === 'upright') {
    const slabs = part.solid.solid.slabs;
    return slabs.length === 1 && Number.isFinite(slabs[0].z0) && Number.isFinite(slabs[0].z1) && slabs[0].z0 < slabs[0].z1
      && slabs[0].regions.length === 1 && slabs[0].regions[0].holes.length === 0 && !!priorCutRectangle(slabs[0].regions[0].outer);
  }
  const brep = part.solid.brep, name = brep.faces[0]?.name;
  return name !== undefined && !!boxFaceReplacementFrame(brep, name);
}

/** An authored straight polygon, with only owned single-part Move wrappers. Native admission proves convexity. */
function originalPolygonPrism(reference: unknown, part: Part, t: Tools, label: string): boolean {
  let current = t.ref(reference, label), owner = part;
  const seen = new Set<string>();
  for (;;) {
    if (seen.has(current.id) || current.result.kind !== 'solid' || current.result.parts.length !== 1
      || current.result.parts[0] !== owner) return false;
    seen.add(current.id);
    if (current.author?.kind !== 'translate') break;
    const parent = t.ref(current.author.target, `${label} parent`);
    if (parent.result.kind !== 'solid' || parent.result.parts.length !== 1 || owner.moved?.from !== parent.result.parts[0]) return false;
    current = parent; owner = parent.result.parts[0];
  }
  if (current.author?.kind !== 'extrude' || (current.author.draft !== undefined && current.author.draft !== 0)) return false;
  const sketch = t.ref(current.author.sketch, `${label} sketch`);
  if (sketch.author?.kind !== 'sketch' || sketch.author.profile !== 'polygon'
    || sketch.author.points.length < 3 || sketch.author.points.length > CadPartLimits.points
    || sketch.result.kind !== 'sketch' || sketch.result.regions?.length || sketch.result.holes?.length) return false;
  if (part.solid.kind !== 'upright') return false;
  const slabs = part.solid.solid.slabs, section = slabs[0]?.regions[0];
  return slabs.length === 1 && slabs[0].regions.length === 1 && !!section && section.holes.length === 0
    && section.outer.length === sketch.author.points.length && section.outer.every(segment => segment.kind === 'line');
}

/** The original stock and its authored rigid placements, not an inverse-transformed approximation. */
function rotatedOriginalPrism(reference: unknown, part: Part, t: Tools, label: string): RotatedPivotStock | undefined {
  let current = t.ref(reference, label), owner = part, rotated = false;
  const seen = new Set<string>(), placements: BrepAffine[] = [];
  for (;;) {
    if (seen.has(current.id) || current.result.kind !== 'solid' || current.result.parts.length !== 1
      || current.result.parts[0] !== owner) return;
    seen.add(current.id);
    if (current.author?.kind !== 'translate' && current.author?.kind !== 'rotate') break;
    const parent = t.ref(current.author.target, `${label} parent`), move = owner.moved;
    if (parent.result.kind !== 'solid' || parent.result.parts.length !== 1 || move?.from !== parent.result.parts[0]) return;
    rotated ||= current.author.kind === 'rotate';
    placements.unshift({ matrix: move.m, offset: move.o });
    current = parent; owner = parent.result.parts[0];
  }
  if (!rotated) return;
  const kind = originalRectangularPrism(current.id, owner, t, label) ? 'box'
    : originalPolygonPrism(current.id, owner, t, label) ? 'polygon' : undefined;
  return kind && { brep: namedFaceTargetBrep(t, current.id, owner), placements, kind };
}

// ---- operations ---------------------------------------------------------------------------------------
function operation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
  const { dim, xy, xyz, axisOf, solids, ref, fail, at } = t;
  const one = (s: Solid): Result => ({ kind: 'solid', parts: [{ solid: s }] });
  const many = (parts: Solid[]): Result => ({ kind: 'solid', parts: parts.map(solid => ({ solid })) });
  switch (f.kind) {
    case 'extrude': case 'thin-extrude': case 'revolve': case 'sweep': case 'loft': return profileSolidOperation(f, t, PROFILE_SOLID_HELPERS);
    case 'union': case 'difference': case 'intersect': {
      // (An operand may be empty — an intersection that met nothing, as agents' trees do: the Booleans' algebra holds,
      // A ∪ ∅ = A, A − ∅ = A, ∅ − B = A ∩ ∅ = ∅, where it was refused. L4 fuzz, D190.)
      if (f.keepTool !== undefined && typeof f.keepTool !== 'boolean') fail('INPUT', 'keepTool must be true or false');
      const hasClearanceFields = f.offset !== undefined || f.offsetFaces !== undefined || f.facesToOffset !== undefined || f.offsetEdges !== undefined || f.roundRadius !== undefined;
      if (hasClearanceFields && f.kind !== 'difference') {
        fail('INPUT', 'Combine Cut clearance offset options apply only to difference operations');
      }
      let clearanceOpts: CombineCutClearanceOptions | undefined;
      if (f.kind === 'difference' && hasClearanceFields) {
        const rawOffset = f.offset !== undefined ? dim(f.offset as CadPartDim, 'offset', false) : 0;
        const rawRoundRadius = f.roundRadius !== undefined ? dim(f.roundRadius as CadPartDim, 'roundRadius', true) : undefined;
        try {
          clearanceOpts = validateCombineCutClearanceOptions({
            offset: rawOffset,
            offsetFaces: f.offsetFaces as CombineCutOffsetFaces | undefined,
            facesToOffset: f.facesToOffset as readonly string[] | undefined,
            offsetEdges: f.offsetEdges as CombineCutOffsetEdges | undefined,
            roundRadius: rawRoundRadius,
          });
        } catch (cause) {
          if (cause instanceof BrepError) {
            return fail(cause.code === 'INPUT' ? 'INPUT' : 'PARAMETER', cause.message.replace(/^B-rep:\s*/, ''), kernelDiagnosticOf(cause));
          }
          throw cause;
        }
      }
      const keepTool = f.keepTool === true && (f.kind === 'difference' || f.kind === 'intersect');
      const target = solids(f.target, 'target', true);
      let tool: readonly Part[];
      if (keepTool) {
        const rec = ref(f.tool, 'tool');
        const res = rec.result;
        if (res.kind !== 'solid') return fail('REFERENCE', `tool: ${rec.id} is a sketch, not a body`);
        tool = rec.part === null ? res.parts : [res.parts[rec.part]];
      } else {
        tool = solids(f.tool, 'tool', true);
      }
      const op = f.kind === 'intersect' ? 'intersection' : f.kind;
      const source = op === 'difference' && target.length === 1 && tool.length === 1 ? ref(f.target, 'circular join source') : undefined;
      const retainCircular = !clearanceOpts?.offset && source?.author?.kind === 'sweep-curve' && source.author.mode === 'exact'
        && source.result.kind === 'solid' && source.result.parts.length === 1 && source.result.parts[0] === target[0]
        && target[0].solid.kind === 'brep' && target[0].solid.brep.source.family === 'sweep-curve'
        && target[0].solid.brep.source.id === source.author.id && originalRectangularPrism(f.tool, tool[0], t, 'circular join cutter');
      return () => {
        if (!tool.length || !target.length) {
          const left = target.length ? target : tool;
          if (op === 'intersection' || !left.length || (op === 'difference' && !target.length)) return many([]);
          if (op === 'union') return one(left.slice(1).reduce<Solid>((acc, p) => boolean(acc, p.solid, 'union', at), left[0].solid));
          return { kind: 'solid', parts: target };
        }
        if (op === 'difference' && clearanceOpts?.offset) {
          const offsetToolSolids: Solid[] = tool.map((tp, idx) => {
            const toolBrep = brepOf(tp, at);
            try {
              const prepared = offsetToolBodyForCut(toolBrep, clearanceOpts!, tool.length === 1 ? `${at}_offset` : `${at}_offset_${idx}`);
              return { kind: 'brep', brep: prepared.brep };
            } catch (cause) {
              if (cause instanceof BrepError) {
                const msg = cause.message.replace(/^B-rep:\s*/, '');
                const code = cause.code === 'INPUT' ? 'INPUT'
                  : msg.startsWith('PARAMETER:') ? 'PARAMETER'
                  : msg.startsWith('CAPABILITY:') ? 'CAPABILITY'
                  : 'GEOMETRY';
                return fail(code, msg.replace(/^(PARAMETER|CAPABILITY|GEOMETRY):\s*/, ''), kernelDiagnosticOf(cause));
              }
              throw cause;
            }
          });
          const out = many(target.map((p): Solid =>
            offsetToolSolids.reduce<Solid>((acc, cutter) => boolean(acc, cutter, 'difference', at), p.solid),
          ));
          return carrySheet(out, target);
        }
        // (The tool's parts joined from the first over the rest: over all of them, every such feature began with
        // tool[0] ∪ tool[0], a Boolean of a body with itself, D260/D268.)
        const joined = tool.slice(1).reduce<Solid>((acc, p) => boolean(acc, p.solid, 'union', at), tool[0].solid);
        // Unions merge every target part into one; difference and intersection act on each part.
        if (op === 'union') {
          const merged = one(target.reduce<Solid>((acc, p) => boolean(acc, p.solid, 'union', at), joined));
          // Preserve gear placement metadata when unioning a hub/flange onto a single gear body (#1066).
          const gearSources = [...target, ...tool].filter(p => p.gearPlace || p.internalPlace);
          return gearSources.length === 1 ? carrySheet(merged, gearSources) : merged;
        }
        // (A sheet's holes and cuts: still the sheet, its rules carried on; R12.2, D117.)
        const out = many(target.map((p): Solid => {
          const solid = boolean(p.solid, joined, op, at);
          return retainCircular && p.solid.kind === 'brep' && solid.kind === 'brep'
            ? { kind: 'brep', brep: retainSweepCircularJoinBindings(p.solid.brep, solid.brep) } : solid;
        }));
        return op === 'difference' ? carrySheet(out, target) : out;
      };
    }
    case 'rib': case 'profile-relief': case 'rectangular-relief': return prismaticDetailOperation(f, t, PRISMATIC_DETAIL_HELPERS);
    case 'mounting-boss': case 'lip-groove': case 'snap-fit': case 'snap-groove': case 'keyhole-slot': case 'captive-nut-slot': case 'panel-cutout': case 'cable-grommet': case 'vent': case 'web': case 'plastic-rest': case 'living-hinge': return enclosureOperation(f, t, ENCLOSURE_HELPERS);
    case 'cell-grid': return cellGridPartOperation(f, t);
    case 'cylindrical-wrap': {
      const target = solids(f.target, 'target'), selected = f.faces, rectangle = f.rectangle as { u?: unknown; v?: unknown } | undefined;
      if (target.length !== 1) fail('REFERENCE', 'cylindrical wrap target must be one nonempty solid');
      if (!Array.isArray(selected) || selected.length !== 1 || typeof selected[0] !== 'string' || !selected[0] || selected[0].includes('+')) fail('INPUT', 'cylindrical wrap faces must contain one exact native wall name');
      if (!rectangle || typeof rectangle !== 'object' || Array.isArray(rectangle) || Object.keys(rectangle).some(k => k !== 'u' && k !== 'v')) fail('INPUT', 'cylindrical wrap rectangle must contain original native u and v intervals');
      const u = rectangle!.u, v = rectangle!.v;
      if (!Array.isArray(u) || !Array.isArray(v) || u.length !== 2 || v.length !== 2 || ![...u, ...v].every(x => typeof x === 'number' && Number.isFinite(x))) fail('INPUT', 'cylindrical wrap intervals must each contain two finite Numbers');
      const U = u as [number, number], V = v as [number, number];
      if (!(0 < U[0] && U[0] < U[1] && U[1] < 0.5 && 0 < V[0] && V[0] < V[1] && V[1] < 1)) fail('PARAMETER', 'cylindrical wrap needs 0 < u0 < u1 < 0.5 and 0 < v0 < v1 < 1');
      const height = dim(f.height as CadPartDim, 'height', true), source = target[0], brep = brepOf(source, at);
      if (!brep.faces.some(face => face.name === selected[0])) fail('REFERENCE', 'cylindrical wrap selected wall name is missing from its target');
      const owned = { solid: source.solid, brep }, bounds = { u: [...U] as [number, number], v: [...V] as [number, number] }, face = selected[0] as string;
      return () => ({ kind: 'solid', parts: [cylindricalWrapFeature(owned, face, bounds, height, at, fail)] });
    }
    case 'full-round': case 'face-thread': case 'face-dome': case 'crush-rib': case 'face-knurl': case 'draft': case 'thread': return faceFinishOperation(f, t, FACE_FINISH_HELPERS);
    case 'offset-face': {
      const target = solids(f.target, 'target'), face = f.face, distance = f.distance;
      if (target.length !== 1) return fail('REFERENCE', 'Offset face takes one closed solid.');
      if (typeof face !== 'string' || !face.trim() || face.includes('+'))
        return fail('INPUT', 'Offset face needs one exact native face name.');
      if (typeof distance !== 'number' || !Number.isFinite(distance) || distance === 0 || Math.abs(distance) > CadPartLimits.length)
        return fail('PARAMETER', 'Offset face needs a nonzero signed distance within the modeling range.');
      // Register authored dependencies before the evaluator captures cache inputs.
      const hole = ref(f.target, 'target').author;
      // (A helical thread flank is one turn of a continuous helicoid: moving that piece alone would step the flank.
      // Said so, instead of falling through to an unrelated planar-cap refusal. SolidCraft #30690.)
      if (hole?.kind === 'thread' && face.startsWith(`${hole.id}.thread`))
        return fail('CAPABILITY', `[OFFSET_FACE_THREAD_FLANK] Offset face cannot move one piece of a helical thread flank (${face}). Change the thread's clearance to move every flank, or offset a planar or cylindrical face.`);
      let baseCursor = hole;
      const baseSeen = new Set<string>();
      while (baseCursor?.kind === 'offset-face' && !baseSeen.has(baseCursor.id)) {
        baseSeen.add(baseCursor.id);
        baseCursor = ref(baseCursor.target, 'base-feature offset parent').author;
      }
      const baseFeatureBacked = baseCursor?.kind === 'base-feature';
      const polygonOffset = (hole?.kind === 'extrude' || hole?.kind === 'translate') && target[0].solid.kind === 'upright'
        && target[0].solid.solid.slabs[0]?.regions[0]?.outer.length !== 6
        && originalPolygonPrism(f.target, target[0], t, 'Offset polygon stock');
      const boxWallSketch = hole?.kind === 'extrude' && target[0].solid.kind === 'upright'
        && target[0].solid.solid.slabs[0]?.regions[0]?.outer.length === 4 ? ref(hole.sketch, 'Offset box wall sketch').author : undefined;
      const boxWallOffset = boxWallSketch?.kind === 'sketch' && boxWallSketch.profile === 'rectangle'
        && originalRectangularPrism(f.target, target[0], t, 'Offset box wall stock');
      const borePlan = hole?.kind === 'difference' ? exactCylinderBorePlan(t, f.target, exactBoreOffsetRefusal) : undefined;
      const exactBore = borePlan && { ...borePlan, thickness: dim(borePlan.source.thickness, 'Thicken thickness', true) };
      const stock = hole?.kind === 'hole' ? ref(hole.target, 'tube stock').author : undefined;
      const circle = stock?.kind === 'extrude' ? ref(stock.sketch, 'tube sketch').author : undefined;
      const exactCylinder = hole?.kind === 'thicken' && hole.mode === 'exact-cylinder' && hole.surface ? {
        id: hole.id, surface: cloneSurface(hole.surface, 'surface'),
        thickness: dim(hole.thickness, 'Thicken thickness', true), side: hole.side,
      } : undefined;
      const pairedElbow = exactSweepFaceEditSource(hole, ref);
      const firstOffset = hole?.kind === 'offset-face' ? hole : undefined;
      const firstOffsetSource = firstOffset ? ref(firstOffset.target, 'first Offset source') : undefined;
      const original = firstOffsetSource?.author;
      const secondBoxWallPart = firstOffset && f.target === firstOffset.id && firstOffset.face === face
        && original?.kind === 'extrude' && firstOffsetSource?.part === null && firstOffsetSource.result.kind === 'solid'
        && firstOffsetSource.result.parts.length === 1 ? firstOffsetSource.result.parts[0] : undefined;
      const secondBoxWallSketch = secondBoxWallPart?.solid.kind === 'upright' && original?.kind === 'extrude'
        ? ref(original.sketch, 'second box wall Offset sketch').author : undefined;
      const secondBoxWall = secondBoxWallPart && secondBoxWallSketch?.kind === 'sketch' && secondBoxWallSketch.profile === 'rectangle'
        && originalRectangularPrism(firstOffset!.target, secondBoxWallPart, t, 'second box wall Offset stock');
      const secondCylinder = original?.kind === 'thicken' && original.mode === 'exact-cylinder' && original.surface ? {
        id: original.id, surface: cloneSurface(original.surface, 'surface'),
        thickness: dim(original.thickness, 'Thicken thickness', true), side: original.side,
      } : undefined;
      const firstReplacement = hole?.kind === 'replace-face' ? hole : undefined;
      const replacementSource = firstReplacement ? ref(firstReplacement.target, 'original replacement source').author : undefined;
      const replacementCylinder = replacementSource?.kind === 'thicken' && replacementSource.mode === 'exact-cylinder' && replacementSource.surface ? {
        id: replacementSource.id, surface: cloneSurface(replacementSource.surface, 'surface'),
        thickness: dim(replacementSource.thickness, 'Thicken thickness', true), side: replacementSource.side,
      } : undefined;
      return () => {
        const brep = namedFaceTargetBrep(t, f.target, target[0]);
        if (pairedElbow) {
          const circular = offsetExactPerpendicularAnnularInletIfAdmitted(brep, face, pairedElbow, distance);
          if (circular) return one({ kind: 'brep', brep: circular });
          const circularOutlet = offsetExactPerpendicularAnnularOutletIfAdmitted(brep, face, pairedElbow, distance);
          if (circularOutlet) return one({ kind: 'brep', brep: circularOutlet });
          const offset = offsetExactPairedElbowOutletIfAdmitted(brep, face, pairedElbow, distance);
          if (offset) return one({ kind: 'brep', brep: offset });
        }
        if (exactBore) {
          const recut = (stock: Brep, tool: Brep, id: string) => {
            // The certified operands both use the analytic B-rep Difference path.
            const result = boolean({ kind: 'brep', brep: stock }, { kind: 'brep', brep: tool }, 'difference', id);
            return result.kind === 'brep' ? result.brep : fail('GEOMETRY', 'Offset face: the radial bore did not produce a native solid.');
          };
          return one({ kind: 'brep', brep: offsetBoredExactCylinder(t, brep, face, distance, exactBore, recut) });
        }
        if (exactCylinder) {
          const offset = offsetExactSemicylinderCapIfAdmitted(brep, face, exactCylinder, distance)
            ?? offsetExactSemicylinderWallIfAdmitted(brep, face, exactCylinder, distance);
          if (!offset) return fail('CAPABILITY', 'Offset face needs an original axial cap or physical skin of one clean two-quarter Exact cylinder Thicken.');
          return one({ kind: 'brep', brep: offset });
        }
        if (secondCylinder && firstOffset) {
          const offset = offsetExactSemicylinderSecondWallIfAdmitted(brep, face, secondCylinder,
            { face: firstOffset.face, distance: firstOffset.distance }, distance)
            ?? offsetExactSemicylinderMixedOffsetIfAdmitted(brep, face, secondCylinder,
              { face: firstOffset.face, distance: firstOffset.distance }, distance);
          if (!offset) return fail('CAPABILITY', 'Second Offset needs the other original physical wall or one radial wall with the original upper cap of an Exact semicylinder.');
          return one({ kind: 'brep', brep: offset });
        }
        if (replacementCylinder && firstReplacement) {
          const offset = offsetExactSemicylinderWallAfterReplacementIfAdmitted(brep, face, replacementCylinder,
            { face: firstReplacement.face, plane: firstReplacement.plane }, distance);
          if (!offset) return fail('CAPABILITY', 'Offset needs an original radial wall after exactly one original upper-cap replacement of an Exact semicylinder.');
          return one({ kind: 'brep', brep: offset });
        }
        if (annularCapReplacementFrame(brep, face)) {
          if (hole?.kind !== 'hole' || (hole.axis !== undefined && hole.axis !== 'z') || hole.depth !== undefined || hole.countersink !== undefined)
            return fail('CAPABILITY', 'Annular cap offset needs one original through Hole in a forward circular Extrude.');
          if (stock?.kind !== 'extrude' || stock.draft || dim(stock.height, 'tube height') <= 0
            || (face !== `${stock.id}.top` && face !== `${stock.id}.bottom`)
            || (hole.face !== undefined && hole.face !== `${stock.id}.top`))
            return fail('CAPABILITY', 'Annular cap offset needs an original cap of a forward circular Extrude.');
          if (circle?.kind !== 'sketch' || circle.profile !== 'circle' || circle.plane !== undefined || circle.holes !== undefined || circle.regions !== undefined
            || !xy(hole.center, 'bore centre').every((value, axis) => value === xy(circle.center, 'tube centre')[axis]))
            return fail('CAPABILITY', 'Annular cap offset needs one upright coaxial circular stock and bore.');
        }
        if (secondBoxWall && firstOffset) {
          const source = namedFaceTargetBrep(t, firstOffset.target, secondBoxWallPart!);
          const offset = offsetBoxWallAfterOffsetIfAdmitted(brep, source, face, firstOffset.distance, distance);
          if (offset) return one({ kind: 'brep', brep: offset });
        }
        let offset = offsetBoredCapIfAdmitted(brep, face, distance) ?? offsetBoredPlateWallIfAdmitted(brep, face, distance)
          ?? offsetCircularWallIfAdmitted(brep, face, distance)
          ?? offsetBoreWallIfAdmitted(brep, face, distance)
          ?? offsetPrismWallIfAdmitted(brep, face, distance, polygonOffset)
          ?? (boxWallOffset || baseFeatureBacked ? offsetBoxWallIfAdmitted(brep, face, distance) : undefined)
          ?? offsetBoxCapIfAdmitted(brep, face, distance);
        if (!offset && baseFeatureBacked) {
          try {
            offset = offsetDraftedFace(brep, face, distance);
          } catch {
            offset = undefined;
          }
          if (!offset) {
            const matches = brep.faces.filter(candidate => candidate.name === face);
            if (matches.length !== 1) return fail('REFERENCE', `Offset face: face ${face} is missing or ambiguous on the base feature.`);
            const geo = faceGeometry(matches[0]);
            if (geo.kind !== 'plane') return fail('CAPABILITY', `Offset face: only planar or admitted cylindrical faces on a base feature can be offset directly.`);
            try {
              offset = transformFaceBrep(brep, { faces: [face], mode: 'translate', offset: scale(geo.n, distance) }, at);
            } catch (cause) {
              if (cause instanceof BrepError) {
                const msg = cause.message.replace(/^B-rep: /, '');
                const code = cause.code === 'INPUT' ? 'INPUT'
                  : msg.startsWith('SELECTION:') ? 'SELECTION'
                  : msg.startsWith('CAPABILITY:') ? 'CAPABILITY'
                  : 'GEOMETRY';
                return fail(code, msg.replace(/^(SELECTION|CAPABILITY|PARAMETER|GEOMETRY):\s*/, ''), kernelDiagnosticOf(cause));
              }
              throw cause;
            }
          }
        } else if (!offset) {
          offset = offsetDraftedFace(brep, face, distance);
        }
        return one({ kind: 'brep', brep: offset });
      };
    }
    case 'replace-face': {
      const target = solids(f.target, 'target'), face = f.face, plane = f.plane;
      if (target.length !== 1) return fail('REFERENCE', 'Replace face needs one closed solid.');
      if (typeof face !== 'string' || !face.trim() || /[+\0]/.test(face)) return fail('INPUT', 'Replace face needs one exact native face name.');
      const author = ref(f.target, 'target').author;
      const sweep = exactSweepFaceEditSource(author, ref);
      const firstReplacement = author?.kind === 'replace-face' ? author : undefined;
      const replacedSweep = firstReplacement ? exactSweepFaceEditSource(ref(firstReplacement.target, 'original sweep source').author, ref) : undefined;
      const exactCylinder = author?.kind === 'thicken' && author.mode === 'exact-cylinder' && author.surface ? {
        id: author.id, surface: cloneSurface(author.surface, 'surface'),
        thickness: dim(author.thickness, 'Thicken thickness', true), side: author.side,
      } : undefined;
      const firstOffset = author?.kind === 'offset-face' ? author : undefined;
      const original = firstOffset ? ref(firstOffset.target, 'original radial source').author : undefined;
      const radialCylinder = original?.kind === 'thicken' && original.mode === 'exact-cylinder' && original.surface ? {
        id: original.id, surface: cloneSurface(original.surface, 'surface'),
        thickness: dim(original.thickness, 'Thicken thickness', true), side: original.side,
      } : undefined;
      return () => {
        const brep = namedFaceTargetBrep(t, f.target, target[0]);
        if (brep.faces.filter(candidate => candidate.name === face).length !== 1)
          return fail('REFERENCE', 'Replace face: the selected native face is missing or ambiguous.');
        try {
          if (exactCylinder) {
            const replaced = replaceExactSemicylinderCapIfAdmitted(brep, face, exactCylinder, plane);
            if (!replaced) return fail('CAPABILITY', 'Replace face needs the original upper cap of one clean two-quarter Exact cylinder Thicken.');
            return one({ kind: 'brep', brep: replaced });
          }
          if (radialCylinder && firstOffset) {
            const replaced = replaceExactSemicylinderCapAfterWallIfAdmitted(brep, face, radialCylinder,
              { face: firstOffset.face, distance: firstOffset.distance }, plane);
            if (!replaced) return fail('CAPABILITY', 'Replace face needs the original upper cap after exactly one signed radial Offset of an Exact semicylinder.');
            return one({ kind: 'brep', brep: replaced });
          }
          if (sweep?.path.controlPoints.length === 11) {
            const replaced = replaceExactPairedSweepEndIfAdmitted(brep, face, sweep, plane);
            if (!replaced) return fail('CAPABILITY', 'Replace face needs the original straight inlet or outlet of one exact five-span sweep with two rectangular passages.');
            return one({ kind: 'brep', brep: replaced });
          }
          if (firstReplacement && replacedSweep?.path.controlPoints.length === 11) {
            const replaced = replaceExactPairedSweepEndAfterOppositeIfAdmitted(brep, face, replacedSweep,
              { face: firstReplacement.face, plane: firstReplacement.plane }, plane);
            if (!replaced) return fail('CAPABILITY', 'Replace face needs the other original cap after exactly one inward tilted replacement on the paired sweep.');
            return one({ kind: 'brep', brep: replaced });
          }
          const replaced = replaceBoredCapIfAdmitted(brep, face, plane) ?? replaceCircularCapIfAdmitted(brep, face, plane)
            ?? replaceAnnularCapIfAdmitted(brep, face, plane) ?? replacePrismCapIfAdmitted(brep, face, plane)
            ?? replacePrismWallIfAdmitted(brep, face, plane)
            ?? replaceRectangularSolidFace(brep, face, plane);
          return one({ kind: 'brep', brep: replaced });
        } catch (cause) {
          if (cause instanceof BrepError) return fail(cause.code === 'INPUT' ? 'INPUT' : 'GEOMETRY', cause.message.replace(/^B-rep: /, ''), kernelDiagnosticOf(cause));
          throw cause;
        }
      };
    }
    case 'delete-face': return deleteFaceOperation(f, t, { namedFaceTargetBrep, one });
    case 'transform-face': return transformFaceOperation(f, t, { namedFaceTargetBrep, one });

    case 'face-fillet': return faceFilletOperation(f, t);
    case 'blind-drill-hole': return blindDrillHoleOperation(f, t, { brepOf, boolean, bounds, clearanceAbove });
    case 'hole': {
      const target = solids(f.target, 'target'), c = xy(f.center as CadPartPoint2, 'center'), r = dim(f.radius as CadPartDim, 'radius', true);
      const targetMeta = target.length === 1 ? ref(f.target, 'target') : null;
      const depth = f.depth === undefined ? null : dim(f.depth as CadPartDim, 'depth', true);
      const explicitAxis = f.axis === undefined ? null : axisOf(f.axis);
      const named = f.face === undefined ? null : f.face;
      if (named !== null && (typeof named !== 'string' || !named)) fail('INPUT', 'face must be a face name');
      const given = f.side;
      if (given !== undefined && given !== 'min' && given !== 'max') fail('INPUT', 'side must be min or max');
      const csk = f.countersink === undefined ? null : dim(f.countersink as CadPartDim, 'countersink', true);
      const cskAngle = f.countersinkAngle === undefined ? 90 : dim(f.countersinkAngle as CadPartDim, 'countersinkAngle', true);
      if (f.countersinkAngle !== undefined && !(cskAngle > 0 && cskAngle < 180)) {
        fail('INPUT', 'countersinkAngle must be strictly between 0 and 180 degrees');
      }
      const cskTanHalf = Math.tan((cskAngle * Math.PI) / 360);
      const cskDepth = csk === null ? 0 : (csk / 2 - r) / cskTanHalf;
      if (csk !== null && !(csk / 2 > r)) fail('INPUT', 'a countersink must be wider than the hole');
      if (csk !== null && depth !== null && !(depth > cskDepth))
        fail('PARAMETER', `blind hole depth (${depth} mm) must exceed the ${cskAngle}° countersink depth (${cskAngle === 90 ? csk / 2 - r : Number(cskDepth.toFixed(4))} mm)`);

      let nearCounterbore: { diameter: number; depth: number } | null = null;
      if (f.counterbore !== undefined) {
        if (!isRecord(f.counterbore)) fail('INPUT', 'hole.counterbore must be { diameter, depth }');
        if (csk !== null) fail('INPUT', 'hole cannot specify both counterbore and countersink on the near side');
        const cbDiam = dim(f.counterbore.diameter as CadPartDim, 'counterbore.diameter', true);
        const cbDepth = dim(f.counterbore.depth as CadPartDim, 'counterbore.depth', true);
        validateHoleSeatSpec({ type: 'counterbore', diameter: cbDiam, depth: cbDepth }, r, 'Near-side', fail);
        if (depth !== null && !(depth > cbDepth)) {
          fail('PARAMETER', `blind hole depth (${depth} mm) must exceed the counterbore depth (${cbDepth} mm)`);
        }
        nearCounterbore = { diameter: cbDiam, depth: cbDepth };
      }

      const nearSeat: HoleSeatSpec | null = nearCounterbore
        ? { type: 'counterbore', diameter: nearCounterbore.diameter, depth: nearCounterbore.depth }
        : csk !== null
          ? { type: 'countersink', diameter: csk, angle: cskAngle }
          : null;

      const parseHoleBoundary = (raw: unknown, role: string): HoleBoundarySpec => {
        if (!isRecord(raw)) return fail('INPUT', `${role} must be { plane }, { planeRef }, or { constructPoint }`);
        const obj = raw as Record<string, unknown>;
        if ('constructPoint' in obj && obj.constructPoint !== undefined) {
          return { kind: 'point', point: xyz(obj.constructPoint as CadPartPoint3, `${role}.constructPoint`) };
        }
        if ('planeRef' in obj && obj.planeRef !== undefined) {
          if (typeof obj.planeRef !== 'string' || !obj.planeRef) return fail('INPUT', `${role}.planeRef must be a feature id`);
          const owner = ref(obj.planeRef, `${role}.planeRef`);
          if (owner.part !== null || owner.result.kind !== 'plane') return fail('REFERENCE', `${role}.planeRef: ${obj.planeRef} is not a construction plane`);
          const pf = (owner.result as Extract<Result, { kind: 'plane' }>).frame;
          return { kind: 'plane', plane: { point: pf.o, normal: [pf.m[2], pf.m[5], pf.m[8]], xAxis: [pf.m[0], pf.m[3], pf.m[6]] } };
        }
        if ('plane' in obj && obj.plane !== undefined) {
          const pl = obj.plane;
          if (pl === 'xy' || pl === 'xz' || pl === 'yz') return { kind: 'plane', plane: resolveOriginPlane(pl as OriginPlaneName) };
          const pf = frameOf(pl as CadPartSketchPlane, xyz, fail);
          return { kind: 'plane', plane: { point: pf.o, normal: [pf.m[2], pf.m[5], pf.m[8]], xAxis: [pf.m[0], pf.m[3], pf.m[6]] } };
        }
        return fail('INPUT', `${role} must specify plane, planeRef, or constructPoint`);
      };

      const fromBoundary: HoleBoundarySpec | null = f.fromObject === undefined ? null : parseHoleBoundary(f.fromObject, 'hole.fromObject');
      let toThrough = false;
      let toBoundary: HoleBoundarySpec | null = null;
      if (f.to !== undefined) {
        if (f.to === 'through') {
          if (depth !== null) fail('INPUT', 'hole cannot specify both depth and to: "through"');
          toThrough = true;
        } else {
          if (depth !== null) fail('INPUT', 'hole cannot specify both depth and to');
          toBoundary = parseHoleBoundary(f.to, 'hole.to');
        }
      }

      let farSeat: HoleSeatSpec | null = null;
      if (f.far !== undefined) {
        if (f.far === 'same') {
          if (!nearSeat) {
            fail('INPUT', '[HOLE_FAR_SAME_WITHOUT_NEAR] far: "same" requires a near-side counterbore or countersink');
          }
          farSeat = nearSeat;
        } else if (isRecord(f.far)) {
          if (f.far.type === 'counterbore') {
            const fd = dim(f.far.diameter as CadPartDim, 'far.diameter', true);
            const fdep = dim(f.far.depth as CadPartDim, 'far.depth', true);
            farSeat = { type: 'counterbore', diameter: fd, depth: fdep };
          } else if (f.far.type === 'countersink') {
            const fd = dim(f.far.diameter as CadPartDim, 'far.diameter', true);
            const fa = f.far.angle === undefined ? 90 : dim(f.far.angle as CadPartDim, 'far.angle', true);
            farSeat = { type: 'countersink', diameter: fd, angle: fa };
          } else {
            return fail('INPUT', 'hole.far must be "same", { type: "counterbore", diameter, depth }, or { type: "countersink", diameter, angle? }');
          }
          validateHoleSeatSpec(farSeat, r, 'Far-side', fail);
        } else {
          fail('INPUT', 'hole.far must be "same" or a counterbore/countersink specification');
        }
      }

      if (f.plane !== undefined && f.planeRef !== undefined) fail('INPUT', 'hole cannot specify both plane and planeRef');
      let holePlaneFrame: Frame | null = null;
      if (f.planeRef !== undefined) {
        const planeOwner = ref(f.planeRef, 'planeRef');
        if (planeOwner.part !== null || planeOwner.result.kind !== 'plane') fail('REFERENCE', `planeRef: ${String(f.planeRef)} is not a construction plane`);
        holePlaneFrame = (planeOwner.result as Extract<Result, { kind: 'plane' }>).frame;
      } else if (f.plane !== undefined) {
        holePlaneFrame = frameOf(f.plane as CadPartSketchPlane, xyz, fail);
      }

      const hasExtendedHole = nearCounterbore !== null || fromBoundary !== null || toBoundary !== null || toThrough || farSeat !== null;
      if (hasExtendedHole) {
        return () => {
          const targetBreps = target.map((p, idx) => brepOf(p, `${at}_t${idx}`));

          // Establish canonical 3D hole axis (axisOrigin, drillDir) and local 2D/3D frame across all target parts.
          let axisOrigin: Point;
          let drillDir: Point;
          let uAxis: Point;
          let sFaceStart: number | null = null;

          if (holePlaneFrame) {
            const pf = holePlaneFrame;
            const n = unit([pf.m[2], pf.m[5], pf.m[8]] as Point);
            const xA = unit([pf.m[0], pf.m[3], pf.m[6]] as Point);
            const yA = unit([pf.m[1], pf.m[4], pf.m[7]] as Point);
            let faceSide: 'min' | 'max' | null = null;
            let faceAt: number | null = null;
            if (named !== null) {
              const match = targetBreps[0].faces.find(x => x.name === named || (x.name ?? '').split('#')[0] === named);
              if (!match) return fail('REFERENCE', `no face ${named} on the target`);
              const g = holeFaceGeometry(match);
              if (g.kind !== 'plane' || Math.abs(Math.abs(dot(g.n, n)) - 1) > 1e-6) return fail('SELECTION', `${named} is not parallel to the hole plane`);
              faceAt = dot(sub(g.o, pf.o), n);
              faceSide = dot(g.n, n) > 0 ? 'max' : 'min';
              if (given !== undefined && given !== faceSide) return fail('INPUT', `side ${given} does not match ${named}`);
            }
            const side = faceSide ?? given ?? 'max';
            drillDir = side === 'max' ? scale(n, -1) : n;
            uAxis = xA;
            axisOrigin = [
              pf.o[0] + xA[0] * c[0] + yA[0] * c[1],
              pf.o[1] + xA[1] * c[0] + yA[1] * c[1],
              pf.o[2] + xA[2] * c[0] + yA[2] * c[1],
            ];
            if (faceAt !== null) {
              sFaceStart = side === 'max' ? -faceAt : faceAt;
            }
          } else {
            const start = named === null ? null : resolveHoleFace(targetBreps[0], named, explicitAxis, fail);
            if (start?.kind === 'oblique') {
              if (given !== undefined) fail('INPUT', `side ${given} cannot be used with oblique face ${named}, which drills inward along its normal`);
              drillDir = scale(start.normal, -1);
              uAxis = start.uAxis;
              axisOrigin = [
                start.origin[0] + start.uAxis[0] * c[0] + start.vAxis[0] * c[1],
                start.origin[1] + start.uAxis[1] * c[0] + start.vAxis[1] * c[1],
                start.origin[2] + start.uAxis[2] * c[0] + start.vAxis[2] * c[1],
              ];
              sFaceStart = 0;
            } else {
              const axis = start ? start.axis : explicitAxis ?? 'z';
              const k = start ? start.k : 'xyz'.indexOf(axis);
              const side = start ? start.side : given ?? 'max';
              if (start && given !== undefined && given !== start.side) {
                fail('INPUT', `side ${given} does not match ${named}, which faces ${start.side === 'max' ? '+' : '-'}${axis}`);
              }
              const local: XY = axis === 'y' ? [c[1], c[0]] : c;
              const P = axis === 'z' ? [1, 0, 0, 0, 1, 0, 0, 0, 1] : axis === 'x' ? [0, 0, 1, 1, 0, 0, 0, 1, 0] : [0, 1, 0, 0, 0, 1, 1, 0, 0];
              axisOrigin = [
                P[0] * local[0] + P[1] * local[1],
                P[3] * local[0] + P[4] * local[1],
                P[6] * local[0] + P[7] * local[1],
              ];
              drillDir = [0, 0, 0];
              drillDir[k] = side === 'max' ? -1 : 1;
              uAxis = [P[0], P[3], P[6]];
              if (start) {
                sFaceStart = side === 'max' ? -start.at : start.at;
              }
            }
          }

          // Compute global extent of all target parts along drillDir
          const computeSpan = (dir: Point) => {
            let lo = Infinity, hi = -Infinity;
            for (const b of targetBreps) {
              for (const v of b.vertices) {
                const s = dot(sub(v.point, axisOrigin), dir);
                if (s < lo) lo = s;
                if (s > hi) hi = s;
              }
              for (const e of b.edges) {
                for (const cp of e.curve.controlPoints) {
                  const s = dot(sub(cp, axisOrigin), dir);
                  if (s < lo) lo = s;
                  if (s > hi) hi = s;
                }
              }
            }
            return { lo, hi };
          };

          // Auto-orient drillDir from `fromBoundary` toward `toBoundary` if user omitted explicit `side` & `face`
          if (given === undefined && named === null && fromBoundary && toBoundary) {
            const sF = resolveHoleBoundaryAlongAxis(fromBoundary, axisOrigin, drillDir, 'start', fail).s;
            const sT = resolveHoleBoundaryAlongAxis(toBoundary, axisOrigin, drillDir, 'termination', fail).s;
            if (sT < sF - 1e-6) {
              drillDir = scale(drillDir, -1);
            }
          }

          const { lo: sMinAll, hi: sMaxAll } = computeSpan(drillDir);
          if (!Number.isFinite(sMinAll) || !Number.isFinite(sMaxAll)) {
            fail('GEOMETRY', 'target has no finite extent along the hole axis');
          }

          // Resolve start & end coordinates along drillDir
          let sStart: number;
          let tiltedStartPlane: { readonly point: Point; readonly normal: Point } | undefined;
          if (fromBoundary) {
            const res = resolveHoleBoundaryAlongAxis(fromBoundary, axisOrigin, drillDir, 'start', fail);
            sStart = res.s;
            tiltedStartPlane = res.tiltedPlane;
          } else {
            sStart = sFaceStart !== null ? sFaceStart : sMinAll;
          }

          let sEnd: number | null = null;
          let tiltedEndPlane: { readonly point: Point; readonly normal: Point } | undefined;
          if (toBoundary) {
            const res = resolveHoleBoundaryAlongAxis(toBoundary, axisOrigin, drillDir, 'termination', fail);
            sEnd = res.s;
            tiltedEndPlane = res.tiltedPlane;
            if (!(sEnd > sStart + 1e-6)) {
              fail('PARAMETER', '[HOLE_ZERO_EXTENT] Hole termination target does not lie ahead of the start plane along the drill axis');
            }
          } else if (depth !== null) {
            sEnd = sStart + depth;
          }

          // Analyze exit face across ALL target parts (single plate, stepped plate, or 2 spaced plates)
          const exitInfo = analyzeHoleExitAcrossTargets(targetBreps, axisOrigin, drillDir, r, sStart, sEnd);
          if (farSeat) {
            if (exitInfo.stopsBlindInside || !exitInfo.finalExit) {
              fail('PARAMETER', '[HOLE_FAR_SEAT_BLIND] Far-side seat requires a through hole reaching the exit face');
            }
          }

          // Build exact bore cutter along drillDir
          const isThrough = sEnd === null;
          const drillSpan = Math.max(10, sMaxAll - sMinAll);
          const pad = Math.max(2, 0.1 * drillSpan);
          // Ensure right-handed orthonormal frame (uAxis, wAxis, drillDir)
          const wAxis = unit(cross(drillDir, uAxis));
          const uOrtho = unit(cross(wAxis, drillDir));
          // For flat fromObject, only add a 0.5 mm coplanar-clearing lead-in when behind sStart is outside all target solids;
          // if fromObject sits inside solid material, start strictly at sStart to avoid a 0.5 mm overcut (#3984).
          let flatFromBackPad = 0.5;
          if (fromBoundary && !tiltedStartPlane) {
            const probeS = sStart - 1e-3;
            const probeCenter = add(axisOrigin, scale(drillDir, probeS));
            const rProbe = r * 0.9;
            const behindProbes: Point[] = [
              probeCenter,
              add(probeCenter, scale(uOrtho, rProbe)),
              add(probeCenter, scale(uOrtho, -rProbe)),
              add(probeCenter, scale(wAxis, rProbe)),
              add(probeCenter, scale(wAxis, -rProbe)),
            ];
            if (targetBreps.some(tb => behindProbes.some(pt => isPointInsideBrep(pt, tb)))) {
              flatFromBackPad = 0;
            }
          }
          const sCutter0 = isThrough && !fromBoundary
            ? sMinAll - 1
            : tiltedStartPlane
              ? Math.min(sStart, sMinAll) - pad
              : sStart - (fromBoundary ? flatFromBackPad : Math.min(1, sEnd !== null ? 0.01 * (sEnd - sStart) : 1));
          const sCutter1 = isThrough
            ? sMaxAll + 1
            : tiltedEndPlane
              ? Math.max(sEnd!, sMaxAll) + pad
              : sEnd! + (exitInfo.finalExit && !exitInfo.stopsBlindInside && Math.abs(sEnd! - exitInfo.finalExit.exitS) <= 1e-3 ? 0.5 : 0);

          const rawCyl = prismaticFromProfile({
            outer: [{ kind: 'arc', start: [r, 0], center: [0, 0], direction: 'ccw' }],
            from: sCutter0,
            height: Math.max(1e-4, sCutter1 - sCutter0),
            tag: at,
          });
          const cylMatrix: BrepAffine['matrix'] = [
            uOrtho[0], wAxis[0], drillDir[0],
            uOrtho[1], wAxis[1], drillDir[1],
            uOrtho[2], wAxis[2], drillDir[2],
          ];
          let toolSolid: Solid = { kind: 'brep', brep: transformBrep(brepFromPrismatic(rawCyl, { id: `${at}_tool` }), { matrix: cylMatrix, offset: axisOrigin }) };

          if (tiltedStartPlane || tiltedEndPlane) {
            const toolBox = bounds(toolSolid);
            if (tiltedStartPlane) {
              const keepN = dot(tiltedStartPlane.normal, drillDir) >= 0 ? tiltedStartPlane.normal : scale(tiltedStartPlane.normal, -1);
              const hs = buildPlaneHalfSpaceSolid(tiltedStartPlane.point, keepN, toolBox, `${at}_hs_start`);
              toolSolid = boolean(toolSolid, hs, 'intersection', `${at}_tool_cs`);
            }
            if (tiltedEndPlane) {
              const keepN = dot(tiltedEndPlane.normal, drillDir) >= 0 ? scale(tiltedEndPlane.normal, -1) : tiltedEndPlane.normal;
              const hs = buildPlaneHalfSpaceSolid(tiltedEndPlane.point, keepN, toolBox, `${at}_hs_end`);
              toolSolid = boolean(toolSolid, hs, 'intersection', `${at}_tool_ce`);
            }
          }

          // Determine near-side entry part & origin (use local first entry hit when no explicit from/face was specified,
          // so patterned holes on stepped tops cut their near-side seat at each copy's own entry elevation).
          const effectiveNearS = (fromBoundary === null && sFaceStart === null && exitInfo.firstEntry)
            ? exitInfo.firstEntry.entryS
            : sStart;
          const nearOrigin: Point = add(axisOrigin, scale(drillDir, effectiveNearS));
          const nearPartIndex = exitInfo.firstEntry ? exitInfo.firstEntry.partIndex : 0;

          const nearSeatSolid = nearSeat
            ? buildHoleSeatCutter(nearSeat, r, nearOrigin, drillDir, `${at}_near_seat`, `${at}.`)
            : null;
          const farSeatSolid = farSeat && exitInfo.finalExit
            ? buildHoleSeatCutter(farSeat, r, exitInfo.finalExit.exitPoint, scale(drillDir, -1), `${at}_far_seat`, `${at}.far-`)
            : null;

          const holeAxis: HoleAxisSpec = { origin: nearOrigin, dir: drillDir };
          let anyHit = false;
          const outParts: Part[] = target.map((p, pi) => {
            const beforeVol = volumeOfSolid(p.solid);
            let cur = boolean(p.solid, toolSolid, 'difference', target.length === 1 ? at : `${at}_${pi}`);
            const afterVol = volumeOfSolid(cur);
            const hitThis = (cur.kind === 'brep' && cur.brep.faces.some(x => x.name?.startsWith(`${at}.`)))
              || beforeVol - afterVol > 1e-6 * beforeVol;
            if (!hitThis) {
              if (target.length === 1) fail('SELECTION', `the hole at (${c[0]}, ${c[1]}) misses the target`);
              return p;
            }
            anyHit = true;
            const steps: PatternStep[] = [{ op: 'difference', solid: toolSolid }];
            if (nearSeatSolid && (target.length === 1 || pi === nearPartIndex)) {
              cur = boolean(cur, nearSeatSolid, 'difference', `${at}_ns_${pi}`);
              steps.push({ op: 'difference', solid: nearSeatSolid });
            }
            if (farSeatSolid && exitInfo.finalExit && pi === exitInfo.finalExit.partIndex) {
              const beforeFar = volumeOfSolid(cur);
              cur = boolean(cur, farSeatSolid, 'difference', `${at}_fs_${pi}`);
              const afterFar = volumeOfSolid(cur);
              if (beforeFar - afterFar <= 1e-7 * Math.max(1, beforeFar)) {
                fail('GEOMETRY', '[HOLE_FAR_SEAT_NO_MATERIAL] Far-side seat did not remove material at the exit face');
              }
              steps.push({ op: 'difference', solid: farSeatSolid });
            }
            const curBrep = cur.kind === 'brep' ? cur.brep : brepOf({ solid: cur }, `${at}_chk_${pi}`);
            const rep = checkBrep(curBrep, { strict: true });
            if (!rep.valid) fail('GEOMETRY', `hole produced an invalid solid: ${rep.issues[0] ?? 'checkBrep failed'}`);
            return buildHolePart(p, cur, steps, holeAxis, at, targetMeta);
          });
          if (!anyHit) fail('SELECTION', `the hole at (${c[0]}, ${c[1]}) misses all target parts`);
          return carrySheet({ kind: 'solid', parts: outParts }, target);
        };
      }
      if (holePlaneFrame) {
        const pf = holePlaneFrame;
        const n = unit([pf.m[2], pf.m[5], pf.m[8]] as Point);
        const o = pf.o;
        return () => carrySheet({ kind: 'solid', parts: target.map(p => {
          const targetBrep = brepOf(p, at);
          let lo = Infinity, hi = -Infinity;
          const takePt = (pt: readonly number[]) => {
            const proj = dot(sub(pt, o), n);
            if (proj < lo) lo = proj;
            if (proj > hi) hi = proj;
          };
          for (const v of targetBrep.vertices) takePt(v.point);
          for (const e of targetBrep.edges) for (const pt of e.curve.controlPoints) takePt(pt);
          if (!Number.isFinite(lo) || !Number.isFinite(hi)) fail('GEOMETRY', 'target has no finite extent along the hole plane normal');
          let faceAt: number | null = null;
          let faceSide: 'min' | 'max' | null = null;
          if (named !== null) {
            const match = targetBrep.faces.find(x => x.name === named || (x.name ?? '').split('#')[0] === named);
            if (!match) return fail('REFERENCE', `no face ${named} on the target`);
            const g = holeFaceGeometry(match);
            if (g.kind !== 'plane' || Math.abs(Math.abs(dot(g.n, n)) - 1) > 1e-6) return fail('SELECTION', `${named} is not parallel to the hole plane`);
            faceAt = dot(sub(g.o, o), n);
            faceSide = dot(g.n, n) > 0 ? 'max' : 'min';
            if (given !== undefined && given !== faceSide) return fail('INPUT', `side ${given} does not match ${named}`);
          }
          const side = faceSide ?? given ?? 'max';
          const face = faceAt !== null ? faceAt : side === 'max' ? hi : lo;
          const over = depth !== null ? Math.min(1, 0.01 * depth) : 1;
          const [h0, h1] = depth === null ? [lo - 1, hi + 1] : side === 'max' ? [face - depth, face + over] : [face - over, face + depth];
          const cylinder = prismaticFromProfile({ outer: [{ kind: 'arc', start: [c[0] + r, c[1]], center: c, direction: 'ccw' }], height: h1 - h0, from: h0, tag: at });
          const toolBrep = transformBrep(brepFromPrismatic(cylinder, { id: at + '_tool' }), { matrix: pf.m, offset: o });
          const toolSolid: Solid = { kind: 'brep', brep: toolBrep };
          const out = boolean(p.solid, toolSolid, 'difference', at);
          const missed = out.kind === 'brep' && out.brep.faces.some(x => x.name?.startsWith(`${at}.`)) ? false : volumeOfSolid(p.solid) - volumeOfSolid(out) <= 1e-6 * volumeOfSolid(p.solid);
          if (missed) fail('SELECTION', `the hole at (${c[0]}, ${c[1]}) on plane misses the target`);
          const P = pf.m as unknown as number[];
          const localCenter: Point = [c[0], c[1], face];
          const worldOffset: Point = [
            P[0] * localCenter[0] + P[1] * localCenter[1] + P[2] * localCenter[2] + o[0],
            P[3] * localCenter[0] + P[4] * localCenter[1] + P[5] * localCenter[2] + o[1],
            P[6] * localCenter[0] + P[7] * localCenter[1] + P[8] * localCenter[2] + o[2],
          ];
          const holeAxis: HoleAxisSpec = { origin: worldOffset, dir: side === 'max' ? scale(n, -1) : n };
          if (csk === null) return buildHolePart(p, out, [{ op: 'difference', solid: toolSolid }], holeAxis, at, targetMeta);
          const R = csk / 2, e = Math.min(0.5, R), tVal = cskDepth, down = side === 'max' ? -1 : 1;
          const cone = revolveProfile({ id: `${at}_csk`, profile: [{ kind: 'line', start: [0, -e] }, { kind: 'line', start: [R + e * cskTanHalf, -e] }, { kind: 'line', start: [r, tVal] }, { kind: 'line', start: [0, tVal] }], axis: { origin: [0, 0], direction: [0, 1] }, angle: 360 });
          const M = [1, 0, 0, 0, 0, -down, 0, down, 0];
          const mul = (A: readonly number[], B: readonly number[]) => [0, 1, 2].flatMap(i => [0, 1, 2].map(j => A[3 * i] * B[j] + A[3 * i + 1] * B[3 + j] + A[3 * i + 2] * B[6 + j]));
          const placedCone = transformBrep(cone, { matrix: mul(P, M) as unknown as BrepAffine['matrix'], offset: worldOffset }, name => name.split('|').map(q => q.replace(`${at}_csk.`, `${at}.countersink-`)).join('|'));
          const coneSolid: Solid = { kind: 'brep', brep: placedCone };
          return buildHolePart(p, boolean(out, coneSolid, 'difference', at), [{ op: 'difference', solid: toolSolid }, { op: 'difference', solid: coneSolid }], holeAxis, at, targetMeta);
        }) }, target);
      }
      return () => carrySheet({ kind: 'solid', parts: target.map(p => {
        const box = bounds(p.solid);
        // (The face drilled into: when `face` is named and `axis` is omitted, derive the drilling direction from the
        // face's outward normal — cardinal ±X/±Y/±Z or any oblique planar face (#1168). From a named face the tool
        // reaches past it by 1 % of the depth, at most 1 mm, and at most half the free space above the face over the
        // hole (D148b: a lip or an overhang there stays whole); from the extreme, 1 mm as before.)
        const start = named === null ? null : resolveHoleFace(brepOf(p, at), named, explicitAxis, fail);
        if (start?.kind === 'oblique') {
          if (given !== undefined) fail('INPUT', `side ${given} cannot be used with oblique face ${named}, which drills inward along its normal`);
          const { origin, uAxis, vAxis, normal, planeDist } = start;
          let loRel = Infinity, hiRel = -Infinity;
          for (let i = 0; i < 8; i++) {
            const corner: Point = [i & 1 ? box.max[0] : box.min[0], i & 2 ? box.max[1] : box.min[1], i & 4 ? box.max[2] : box.min[2]];
            const proj = dot(corner, normal) - planeDist;
            if (proj < loRel) loRel = proj;
            if (proj > hiRel) hiRel = proj;
          }
          let over = 1, freeAbove: number | null = null;
          if (depth !== null) {
            let free = clearanceAboveFrame(brepOf(p, at), origin, uAxis, vAxis, normal, c, r);
            if (csk !== null) free = Math.min(free, clearanceAboveFrame(brepOf(p, at), origin, uAxis, vAxis, normal, c, csk / 2));
            if (free < OBSTRUCTION_MM) fail('GEOMETRY', `[OBSTRUCTED_ABOVE] material ${+free.toPrecision(3)} mm above ${named} over the hole at (${c[0]}, ${c[1]}): a blind hole from that face would cut it`);
            freeAbove = free;
            over = Math.min(1, 0.01 * depth, free / 2);
          }
          const [h0, h1] = depth === null ? [loRel - 1, hiRel + 1] : [-depth, over];
          const cylinder = prismaticFromProfile({ outer: [{ kind: 'arc', start: [c[0] + r, c[1]], center: c, direction: 'ccw' }], height: h1 - h0, from: h0, tag: at });
          const frameMatrix: BrepAffine['matrix'] = [
            uAxis[0], vAxis[0], normal[0],
            uAxis[1], vAxis[1], normal[1],
            uAxis[2], vAxis[2], normal[2],
          ];
          const tool: Solid = { kind: 'brep', brep: transformBrep(brepFromPrismatic(cylinder, { id: at + '_tool' }), { matrix: frameMatrix, offset: origin }) };
          const out = boolean(p.solid, tool, 'difference', at);
          const missed = out.kind === 'brep' && out.brep.faces.some(x => x.name?.startsWith(`${at}.`)) ? false : volumeOfSolid(p.solid) - volumeOfSolid(out) <= 1e-6 * volumeOfSolid(p.solid);
          if (missed) fail('SELECTION', `the hole at (${c[0]}, ${c[1]}) normal to ${named} misses the target`);
          const coneOffset: Point = [
            origin[0] + uAxis[0] * c[0] + vAxis[0] * c[1],
            origin[1] + uAxis[1] * c[0] + vAxis[1] * c[1],
            origin[2] + uAxis[2] * c[0] + vAxis[2] * c[1],
          ];
          const holeAxis: HoleAxisSpec = { origin: coneOffset, dir: scale(normal, -1) };
          if (csk === null) return buildHolePart(p, out, [{ op: 'difference', solid: tool }], holeAxis, at, targetMeta);
          // Countersink cone aligned to the oblique face: cone local (x, y, z) -> (uAxis, -normal, vAxis), det = +1.
          const R = csk / 2, e = freeAbove === null ? Math.min(0.5, R) : Math.min(0.5, R, freeAbove / 2), t = cskDepth;
          const cone = revolveProfile({ id: `${at}_csk`, profile: [{ kind: 'line', start: [0, -e] }, { kind: 'line', start: [R + e * cskTanHalf, -e] }, { kind: 'line', start: [r, t] }, { kind: 'line', start: [0, t] }], axis: { origin: [0, 0], direction: [0, 1] }, angle: 360 });
          const coneMatrix: BrepAffine['matrix'] = [
            uAxis[0], -normal[0], vAxis[0],
            uAxis[1], -normal[1], vAxis[1],
            uAxis[2], -normal[2], vAxis[2],
          ];
          const placedCone = transformBrep(cone, { matrix: coneMatrix, offset: coneOffset }, n => n.split('|').map(q => q.replace(`${at}_csk.`, `${at}.countersink-`)).join('|'));
          const coneSolid: Solid = { kind: 'brep', brep: placedCone };
          return buildHolePart(p, boolean(out, coneSolid, 'difference', at), [{ op: 'difference', solid: tool }, { op: 'difference', solid: coneSolid }], holeAxis, at, targetMeta);
        }
        // The tool: a cylinder along local z over [h0, h1], centred at local (c1, c2), turned onto the axis
        // by a cyclic permutation (x: local x, y, z → world y, z, x; y: → world z, x, y).
        const axis = start ? start.axis : explicitAxis ?? 'z', k = start ? start.k : 'xyz'.indexOf(axis), hi = box.max[k], lo = box.min[k];
        const side = start ? start.side : given ?? 'max';
        if (start && given !== undefined && given !== start.side) fail('INPUT', `side ${given} does not match ${named}, which faces ${start.side === 'max' ? '+' : '-'}${axis}`);
        const face = start ? start.at : side === 'max' ? hi : lo;
        let over = 1, freeAbove: number | null = null;
        if (start && depth !== null) {
          let free = clearanceAbove(brepOf(p, at), k, side === 'max' ? 1 : -1, face, c, r);
          if (csk !== null) free = Math.min(free, clearanceAbove(brepOf(p, at), k, side === 'max' ? 1 : -1, face, c, csk / 2));
          if (free < OBSTRUCTION_MM) fail('GEOMETRY', `[OBSTRUCTED_ABOVE] material ${+free.toPrecision(3)} mm above ${named} over the hole at (${c[0]}, ${c[1]}): a blind hole from that face would cut it`);
          freeAbove = free;
          over = Math.min(1, 0.01 * depth, free / 2);
        }
        const [h0, h1] = depth === null ? [lo - 1, hi + 1] : side === 'max' ? [face - depth, face + over] : [face - over, face + depth];
        const local: XY = axis === 'y' ? [c[1], c[0]] : c;
        const cylinder = prismaticFromProfile({ outer: [{ kind: 'arc', start: [local[0] + r, local[1]], center: local, direction: 'ccw' }], height: h1 - h0, from: h0, tag: at });
        const tool: Solid = axis === 'z' ? { kind: 'upright', solid: cylinder }
          : { kind: 'brep', brep: transformBrep(brepFromPrismatic(cylinder, { id: at + '_tool' }), { matrix: axis === 'x' ? [0, 0, 1, 1, 0, 0, 0, 1, 0] : [0, 1, 0, 0, 0, 1, 1, 0, 0] }) };
        const out = boolean(p.solid, tool, 'difference', at);
        // A miss: no volume taken. A B-rep result with some of the tool's faces took some (measuring the
        // volumes tessellates the whole body twice per hole); without them (off the body, or inside a hole
        // already there) the volumes decide, as before.
        const missed = out.kind === 'brep' && out.brep.faces.some(x => x.name?.startsWith(`${at}.`)) ? false : volumeOfSolid(p.solid) - volumeOfSolid(out) <= 1e-6 * volumeOfSolid(p.solid);
        if (missed) fail('SELECTION', `the hole at (${c[0]}, ${c[1]}) along ${axis} misses the target`);
        const P = axis === 'z' ? [1, 0, 0, 0, 1, 0, 0, 0, 1] : axis === 'x' ? [0, 0, 1, 1, 0, 0, 0, 1, 0] : [0, 1, 0, 0, 0, 1, 1, 0, 0];
        const o: Point = [local[0], local[1], face], offset = [0, 1, 2].map(i => P[3 * i] * o[0] + P[3 * i + 1] * o[1] + P[3 * i + 2] * o[2]) as Point;
        const drillDir: Point = [0, 0, 0]; drillDir[k] = side === 'max' ? -1 : 1;
        const holeAxis: HoleAxisSpec = { origin: offset, dir: drillDir };
        if (csk === null) {
          if (depth === null && axis === 'z' && target.length === 1 && p.solid.kind === 'upright' && out.kind === 'upright')
            bindAuthoredPrismaticHole(p.solid.solid, out.solid, { center: c, radius: r });
          return buildHolePart(p, out, [{ op: 'difference', solid: tool }], holeAxis, at, targetMeta);
        }
        // The countersink: a cone (default 90°) from Ø csk at the face down to the hole, its rim a little above the
        // face (so no face of it lies on the face). Revolved about its profile's Y (depth into the
        // material), then carried to the hole: s along local x, depth down local z from the face, the
        // revolve's z along ±local y (the map turning, not mirroring), then the hole's axis permutation.
        const R = csk / 2, e = freeAbove === null ? Math.min(0.5, R) : Math.min(0.5, R, freeAbove / 2), t = cskDepth, down = side === 'max' ? -1 : 1;
        const cone = revolveProfile({ id: `${at}_csk`, profile: [{ kind: 'line', start: [0, -e] }, { kind: 'line', start: [R + e * cskTanHalf, -e] }, { kind: 'line', start: [r, t] }, { kind: 'line', start: [0, t] }], axis: { origin: [0, 0], direction: [0, 1] }, angle: 360 });
        const M = [1, 0, 0, 0, 0, -down, 0, down, 0];
        const mul = (A: number[], B: number[]) => [0, 1, 2].flatMap(i => [0, 1, 2].map(j => A[3 * i] * B[j] + A[3 * i + 1] * B[3 + j] + A[3 * i + 2] * B[6 + j]));
        const placedCone = transformBrep(cone, { matrix: mul(P, M) as unknown as BrepAffine['matrix'], offset }, n => n.split('|').map(q => q.replace(`${at}_csk.`, `${at}.countersink-`)).join('|'));
        const coneSolid: Solid = { kind: 'brep', brep: placedCone };
        return buildHolePart(p, boolean(out, coneSolid, 'difference', at), [{ op: 'difference', solid: tool }, { op: 'difference', solid: coneSolid }], holeAxis, at, targetMeta);
      }) }, target);
    }
    case 'translate': case 'rotate': case 'mirror': case 'scale': case 'linear-pattern': case 'linear-feature-pattern': case 'rectangular-feature-pattern': case 'fill-feature-pattern': case 'curve-feature-pattern': case 'curve-body-pattern': case 'circular-pattern': return transformOperation(f, t, TRANSFORM_HELPERS);
    case 'defeature': {
      const target = solids(f.target, 'target');
      if (target.length !== 1) fail('SELECTION', 'defeature takes one solid body');
      const opts: DefeatureOptions = {
        id: at,
        ...(f.removeHoles !== undefined ? { removeHoles: f.removeHoles as DefeatureOptions['removeHoles'] } : {}),
        ...(f.removeFillets !== undefined ? { removeFillets: f.removeFillets as DefeatureOptions['removeFillets'] } : {}),
        ...(f.removeChamfers !== undefined ? { removeChamfers: f.removeChamfers as DefeatureOptions['removeChamfers'] } : {}),
        ...(f.removePockets !== undefined ? { removePockets: f.removePockets as DefeatureOptions['removePockets'] } : {}),
        ...(f.removeBosses !== undefined ? { removeBosses: f.removeBosses as DefeatureOptions['removeBosses'] } : {}),
        ...(Array.isArray(f.keepFaces) ? { keepFaces: f.keepFaces as string[] } : {}),
      };
      return () => {
        const res = defeatureBrep(brepOf(target[0], `${at}_src`), opts);
        return one({ kind: 'brep', brep: res.brep });
      };
    }
    case 'dome': {
      const target = solids(f.target, 'target');
      if (target.length !== 1) fail('SELECTION', 'dome takes one solid body');
      if (typeof f.face !== 'string' || !f.face) fail('INPUT', 'dome requires a target planar face name');
      const h = dim(f.height as CadPartDim, 'height', true);
      const shape = (f.shape ?? 'spherical') as 'spherical' | 'elliptical';
      if (shape !== 'spherical' && shape !== 'elliptical') fail('INPUT', 'dome shape must be spherical or elliptical');
      const direction = (f.direction ?? 'convex') as 'convex' | 'concave';
      if (direction !== 'convex' && direction !== 'concave') fail('INPUT', 'dome direction must be convex or concave');
      return () => {
        const res = buildDomeOnFace({ id: at, brep: brepOf(target[0], `${at}_src`), face: f.face as string, height: h, shape, direction });
        return one({ kind: 'brep', brep: res.brep });
      };
    }
    case 'split-line': {
      const target = solids(f.target, 'target');
      if (target.length !== 1) fail('SELECTION', 'split-line takes one solid body');
      if (!Array.isArray(f.faces) || !f.faces.length || !f.faces.every(x => typeof x === 'string')) {
        fail('INPUT', 'split-line requires a non-empty faces list');
      }
      const mode = f.mode as 'projection' | 'intersection' | 'silhouette';
      if (mode !== 'projection' && mode !== 'intersection' && mode !== 'silhouette') {
        fail('INPUT', 'split-line mode must be projection, intersection, or silhouette');
      }
      if (mode === 'silhouette') {
        const pull = xyz(f.pull as CadPartPoint3, 'pull');
        return () => {
          const res = applySplitLine(brepOf(target[0], `${at}_src`), { mode: 'silhouette', faces: f.faces as string[], pullDirection: pull }, at);
          return one({ kind: 'brep', brep: res.brep });
        };
      }
      if (mode === 'intersection') {
        const pl = f.plane as { origin: CadPartPoint3; normal: CadPartPoint3 } | undefined;
        if (!pl) return fail('INPUT', 'split-line intersection mode requires plane: { origin, normal }');
        const origin = xyz(pl.origin, 'plane.origin');
        const normal = xyz(pl.normal, 'plane.normal');
        return () => {
          const res = applySplitLine(brepOf(target[0], `${at}_src`), { mode: 'intersection', faces: f.faces as string[], plane: { origin, normal } }, at);
          return one({ kind: 'brep', brep: res.brep });
        };
      }
      if (typeof f.sketch !== 'string') fail('INPUT', 'split-line projection mode requires a sketch id');
      const skRes = ref(f.sketch, 'sketch').result;
      if (skRes.kind !== 'sketch') fail('REFERENCE', `${f.sketch} is not a sketch`);
      const sk = skRes as Extract<Result, { kind: 'sketch' }>;
      const frame: SplitLineFrame | undefined = sk.frame
        ? {
          origin: sk.frame.o,
          xAxis: [sk.frame.m[0], sk.frame.m[3], sk.frame.m[6]],
          yAxis: [sk.frame.m[1], sk.frame.m[4], sk.frame.m[7]],
          normal: [sk.frame.m[2], sk.frame.m[5], sk.frame.m[8]],
        }
        : undefined;
      const direction = f.direction === undefined ? undefined : xyz(f.direction as CadPartPoint3, 'direction');
      return () => {
        const res = applySplitLine(brepOf(target[0], `${at}_src`), {
          mode: 'projection',
          faces: f.faces as string[],
          segments: sk.outer,
          closed: !sk.open,
          ...(frame ? { frame } : {}),
          ...(direction ? { direction } : {}),
        }, at);
        return one({ kind: 'brep', brep: res.brep });
      };
    }
    case 'import': case 'base-feature': case 'subd': case 'sew': case 'mesh': case 'decimate': case 'separate': case 'convert-mesh-to-cad': return meshOperation(f, t, HELPERS);

    case 'split-face': {
      const target = solids(f.target, 'target'), face = f.face, given = f.curves as unknown, projRef = f.projectedCurve as unknown, names = f.names as unknown;
      if (typeof face !== 'string' || !face) fail('INPUT', 'face must be a face name');
      const sourceCount = (given !== undefined ? 1 : 0) + (projRef !== undefined ? 1 : 0) + (f.pull !== undefined ? 1 : 0);
      if (sourceCount !== 1) fail('INPUT', 'give curves, projectedCurve, or pull for the isocline (one of them)');
      if (target.length !== 1) fail('REFERENCE', 'split one part at a time (name it as id/k)');
      if (names !== undefined && (!Array.isArray(names) || !names.every(n => typeof n === 'string'))) fail('INPUT', 'names must list the pieces\' names');
      const pull = f.pull === undefined ? null : xyz(f.pull as CadPartPoint3, 'pull');
      let curves: Curve[] | null = null;
      if (projRef !== undefined) {
        const picked = ref(projRef, 'projectedCurve');
        if (picked.result.kind !== 'curve') return fail('REFERENCE', `projectedCurve: ${picked.id} is not a curve feature`);
        const curveRes = picked.result as Extract<Result, { kind: 'curve' }>;
        curves = picked.part === null ? [...curveRes.curves] : [curveRes.curves[picked.part]];
      } else if (given !== undefined) {
        if (!Array.isArray(given) || !given.length || given.length > CadPartLimits.edges) fail('INPUT', 'curves must list 1 to 64 NURBS curves');
        curves = (given as Record<string, unknown>[]).map((c, i) => {
          if (!isRecord(c)) fail('INPUT', `curves[${i}] must be a NURBS curve { degree, knots, controlPoints, weights }`);
          const curve = { kind: 'curve' as const, id: `split_curve${i}`, degree: c.degree as number, knots: c.knots as number[], controlPoints: c.controlPoints as Point[], weights: c.weights as number[] };
          try { validateCurve(curve); } catch (cause) { fail('INPUT', `curves[${i}]: ${cause instanceof Error ? cause.message : String(cause)}`); }
          return curve;
        });
      }
      return () => {
        const brep = brepOf(target[0], at), options = { id: at, ...(names === undefined ? {} : { names: names as string[] }) };
        try { return one({ kind: 'brep', brep: (curves ? splitFaceAlongCurve(brep, face as string, curves, options) : splitFaceAlongIsocline(brep, face as string, pull!, options)).brep }); }
        catch (cause) {
          if (cause instanceof BrepError) fail(/not supported yet/.test(cause.message) ? 'CAPABILITY' : /\[(NO_FACE|AMBIGUOUS)\]/.test(cause.message) ? 'REFERENCE' : cause.code === 'INPUT' ? 'INPUT' : 'GEOMETRY', cause.message.replace(/^B-rep: /, ''), kernelDiagnosticOf(cause));
          throw cause;
        }
      };
    }
    case 'shell': case 'shell-walls': case 'thicken': return shellOperation(f, t, HELPERS);
    case 'band-surface': return bandOperation(f, t);
    case 'blend-surface': return blendSurfaceOperation(f, t);
    case 'network-surface': return networkSurfaceOperation(f, t);
    case 'project-curve': return projectCurveOperation(f, t);
    case 'surface-emboss': return surfaceEmbossPartOperation(f, t);
    case 'surface-patch': return surfacePatchOperation(f, t);
    case 'surface-extrude': return surfaceExtrudeOperation(f, t);
    case 'surface-revolve': return surfaceRevolveOperation(f, t);
    case 'rail-revolve': return railRevolveOperation(f, t);
    case 'surface-loft': return surfaceLoftOperation(f, t);
    case 'surface-sweep': return surfaceSweepOperation(f, t);
    case 'cap-surface': return capSurfaceOperation(f, t);
    case 'reverse-surface': return reverseSurfaceOperation(f, t);
    case 'unstitch-surface': return unstitchSurfaceOperation(f, t);
    case 'untrim-surface': return untrimSurfaceOperation(f, t);
    case 'offset-surface': return offsetSurfaceOperation(f, t);
    case 'ruled-surface': return ruledSurfaceOperation(f, t);
    case 'trim-surface': return trimSurfaceOperation(f, t);
    case 'extend-surface': return extendSurfaceOperation(f, t);
    case 'boundary-fill': return boundaryFillOperation(f, t);
    case 'sweep-curve': {
      const sketch = ref(f.sketch, 'sketch').result;
      if (sketch.kind !== 'sketch') fail('REFERENCE', `${f.sketch} is not a sketch`);
      const sk = sketch as Extract<Result, { kind: 'sketch' }>;
      let curve: Curve;
      if (f.pathCurve !== undefined) {
        const picked = ref(f.pathCurve, 'pathCurve');
        if (picked.result.kind !== 'curve' || picked.result.curves.length === 0) {
          return fail('REFERENCE', `pathCurve: ${picked.id} is not a curve feature`);
        }
        const curveRes = picked.result as Extract<Result, { kind: 'curve' }>;
        const chosen = picked.part === null ? curveRes.curves[0] : curveRes.curves[picked.part];
        curve = { kind: 'curve', id: 'path', degree: chosen.degree, knots: [...chosen.knots], controlPoints: chosen.controlPoints.map(p => [...p] as Point), weights: [...chosen.weights] };
      } else {
        const path = f.path as Record<string, unknown>;
        if (!isRecord(path)) fail('INPUT', 'path must be a NURBS curve { degree, knots, controlPoints, weights }');
        curve = { kind: 'curve' as const, id: 'path', degree: path.degree as number, knots: path.knots as number[], controlPoints: path.controlPoints as Point[], weights: path.weights as number[] };
      }
      try { validateCurve(curve); } catch (cause) { fail('INPUT', `path: ${cause instanceof Error ? cause.message : String(cause)}`); }
      const mode = f.mode;
      if (mode !== undefined && mode !== 'exact' && mode !== 'exact-straight') fail('INPUT', 'sweep mode must be "exact" or "exact-straight" when provided');
      let guide: typeof curve | undefined;
      if (f.guide !== undefined) {
        if (mode !== 'exact') fail('CAPABILITY', '[SWEEP_GUIDE] A Sweep guide needs a fitted closed cubic rail.');
        const input = f.guide as Record<string, unknown>;
        if (!isRecord(input)) fail('INPUT', '[SWEEP_GUIDE] The guide must be a NURBS curve.');
        guide = { kind: 'curve', id: 'guide', degree: input.degree as number, knots: input.knots as number[],
          controlPoints: input.controlPoints as Point[], weights: input.weights as number[] };
        try { validateCurve(guide); } catch (cause) { fail('INPUT', `[SWEEP_GUIDE] ${cause instanceof Error ? cause.message : String(cause)}`); }
      }
      const frameLaw = f.frameLaw;
      if (frameLaw === 'frenet' && mode !== 'exact')
        fail('INPUT', '[SWEEP_FRENET] Frenet needs a fitted closed cubic rail in exact mode.');
      if (frameLaw === 'binormal' && mode !== 'exact')
        fail('INPUT', '[SWEEP_BINORMAL] Binormal needs a fitted closed cubic rail in exact mode.');
      if (frameLaw !== undefined && frameLaw !== 'frenet' && frameLaw !== 'binormal' && (mode !== 'exact' || !isRecord(frameLaw)
        || frameLaw.kind !== 'fixed' || !Array.isArray(frameLaw.direction) || frameLaw.direction.length !== 3))
        fail('INPUT', '[SWEEP_FIXED_FRAME] Use a fixed direction with three finite components and an exact closed cubic Sweep.');
      const sectionLaw = f.sectionLaw;
      if (sectionLaw !== undefined && (!isRecord(sectionLaw) || mode !== 'exact'))
        fail('INPUT', '[SWEEP_SECTION_LAW] Twist and scale need a fitted closed cubic rail and a section law record.');
      const m = sk.frame?.m ?? [1, 0, 0, 0, 1, 0, 0, 0, 1];
      const xAxis: Point = [m[0], m[3], m[6]], yAxis: Point = [m[1], m[4], m[7]];
      if (mode === 'exact' || mode === 'exact-straight') {
        if (sk.regions?.length) fail('CAPABILITY', mode === 'exact-straight'
          ? 'Exact straight sweep needs one outer profile without separate regions.'
          : 'Exact circular-arc sweep needs one outer profile without separate regions.');
        return () => {
          if (profiling) profiling.sweeps++;
          const { brep, mass, sweepFit } = exactSweep({ id: at, mode, outer: sk.outer, holes: sk.holes, path: curve, guide, sectionLaw, frameLaw, xAxis, yAxis, sideTags: sk.tags }, fail);
          return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep }, mass, ...(sweepFit ? { sweepFit } : {}) }] };
        };
      }
      if (sk.regions?.length) fail('CAPABILITY', 'a sweep takes one shape (holes allowed, no separate regions) yet');
      return () => {
        try {
          if (profiling) profiling.sweeps++;
          const smooth = trySmoothSweepSolid({ id: at, outer: sk.outer, holes: sk.holes, xAxis, yAxis, path: curve, sideTags: sk.tags });
          const brep = smooth ?? sweepSolid({ id: at, outer: loopPoints(sk.outer), holes: (sk.holes ?? []).map(loopPoints), xAxis, yAxis, path: curve });
          return one({ kind: 'brep', brep });
        } catch (cause) { if (cause instanceof RangeError || isMeshBrepError(cause)) fail('GEOMETRY', cause.message); throw cause; }
      };
    }
    case 'carve-views': {
      if (!Array.isArray(f.views) || f.views.length < 2 || f.views.length > 3) {
        fail('INPUT', 'carve-views requires 2 or 3 sketch view references');
      }
      if (f.autoAlignCenters !== undefined && typeof f.autoAlignCenters !== 'boolean') {
        fail('INPUT', 'carve-views autoAlignCenters must be true or false');
      }
      const extrusionMarginMM = f.extrusionMarginMM !== undefined
        ? dim(f.extrusionMarginMM as CadPartDim, 'extrusionMarginMM', true)
        : undefined;
      const softFilletRadius = f.softFilletRadius !== undefined
        ? dim(f.softFilletRadius as CadPartDim, 'softFilletRadius', false)
        : undefined;
      if (softFilletRadius !== undefined && softFilletRadius < 0) {
        fail('PARAMETER', 'carve-views softFilletRadius must be >= 0');
      }
      const viewInputs: SilhouetteViewInput[] = [];
      for (let vi = 0; vi < f.views.length; vi++) {
        const viewRefId = f.views[vi];
        if (typeof viewRefId !== 'string' || !viewRefId) {
          fail('INPUT', `carve-views views[${vi}] must be a sketch feature id`);
        }
        const rec = ref(viewRefId, `carve-views views[${vi}]`);
        if (rec.result.kind !== 'sketch') {
          return fail('REFERENCE', `carve-views views[${vi}] (${viewRefId}) must reference a sketch feature`);
        }
        const sk = rec.result;
        if (sk.open) {
          return fail('INPUT', `carve-views views[${vi}] (${viewRefId}) must be a closed sketch profile`);
        }
        const fr = sk.frame;
        const plane = fr
          ? {
              origin: [fr.o[0], fr.o[1], fr.o[2]] as Point,
              xAxis: [fr.m[0], fr.m[3], fr.m[6]] as Point,
              normal: [fr.m[2], fr.m[5], fr.m[8]] as Point,
            }
          : ('xy' as const);
        viewInputs.push({
          id: viewRefId,
          plane,
          outer: sk.outer,
          ...(sk.holes?.length ? { holes: sk.holes } : {}),
          ...(sk.tags ? { sideTags: sk.tags } : {}),
        });
      }
      const autoAlignCenters = f.autoAlignCenters === true;
      return () => {
        const carved = carveSolidFromViews(viewInputs, {
          id: at,
          autoAlignCenters,
          ...(extrusionMarginMM !== undefined ? { extrusionMarginMM } : {}),
          ...(softFilletRadius !== undefined && softFilletRadius > 0 ? { softFilletRadius } : {}),
        });
        return one({ kind: 'brep', brep: carved.brep });
      };
    }
    case 'split': {
      const target = solids(f.target, 'target'), level = dim(f.at as CadPartDim, 'at');
      if (target.length !== 1) fail('REFERENCE', 'split one part at a time (name it as id/k)');
      const side = f.outputSide ?? 'both';
      if (side !== 'both' && side !== 'negative' && side !== 'positive') fail('INPUT', 'split outputSide must be both, negative or positive');
      const wantNeg = side === 'both' || side === 'negative', wantPos = side === 'both' || side === 'positive';
      const emptySolid: Solid = { kind: 'upright', solid: { kind: 'prismatic-solid', slabs: [] } };
      const normal = f.normal === undefined ? null : xyz(f.normal as CadPartPoint3, 'normal');
      if (normal && !(len(normal) > 1e-12)) fail('INPUT', 'the split normal must not be zero');
      const along = normal ? [0, 1, 2].filter(k => normal[k] !== 0) : [];
      const validateSplitPieces = (pieces: Solid[]): Solid[] => {
        if (pieces.some(empty)) fail('SELECTION', 'the split plane does not cross the target');
        for (const piece of pieces) {
          const pieceBrep = piece.kind === 'brep' ? piece.brep : brepOf({ solid: piece }, at);
          const report = checkBrep(pieceBrep, { strict: true });
          if (!report.valid) {
            if (report.issues.some(issue => /sliver|loops cross or touch/i.test(issue)))
              fail('SELECTION', 'the split plane grazes the target without producing two valid closed solids');
            fail('GEOMETRY', `split produced an invalid solid: ${report.issues[0]}`);
          }
        }
        return pieces;
      };
      const propagateSplitAppearance = (srcPart: Part, piece: Solid): Solid => {
        if (empty(piece)) return piece;
        const srcBrep = srcPart.solid.kind === 'brep' ? srcPart.solid.brep : srcPart.brep;
        if (!srcBrep) return piece;
        const bodyColor = srcBrep.bodies[0]?.color;
        const faceColorByName = new Map<string, string>();
        const faceColorByBase = new Map<string, string>();
        const coloredPlanes: { readonly n: Point; readonly d: number; readonly color: string }[] = [];
        for (const sf of srcBrep.faces) {
          if (!sf.color) continue;
          if (sf.name) {
            faceColorByName.set(sf.name, sf.color);
            const base = sf.name.split('#')[0];
            if (!faceColorByBase.has(base)) faceColorByBase.set(base, sf.color);
          }
          try {
            const sg = faceGeometry(sf);
            if (sg.kind === 'plane') {
              const sn = unit(sg.n);
              coloredPlanes.push({ n: sn, d: dot(sn, sg.o), color: sf.color });
            }
          } catch { /* ignore non-analytic */ }
        }
        if (!bodyColor && faceColorByName.size === 0 && coloredPlanes.length === 0) return piece;
        const pieceBrep = piece.kind === 'brep' ? piece.brep : brepOf({ solid: piece }, at);
        const coloredBrep: Brep = {
          ...pieceBrep,
          bodies: bodyColor
            ? pieceBrep.bodies.map(b => (b.color ? b : { ...b, color: bodyColor }))
            : pieceBrep.bodies,
          faces: (faceColorByName.size > 0 || coloredPlanes.length > 0)
            ? pieceBrep.faces.map(pf => {
                if (pf.color) return pf;
                let c = pf.name ? (faceColorByName.get(pf.name) ?? faceColorByBase.get(pf.name.split('#')[0])) : undefined;
                if (!c && coloredPlanes.length > 0) {
                  try {
                    const pg = faceGeometry(pf);
                    if (pg.kind === 'plane') {
                      const pn = unit(pg.n);
                      const pd = dot(pn, pg.o);
                      const match = coloredPlanes.find(cp => dot(cp.n, pn) > 1 - 1e-6 && Math.abs(cp.d - pd) < 1e-4);
                      if (match) c = match.color;
                    }
                  } catch { /* ignore */ }
                }
                return c ? { ...pf, color: c } : pf;
              })
            : pieceBrep.faces,
        };
        return { kind: 'brep', brep: coloredBrep };
      };
      const wrapSplitPieces = (pieces: Solid[]): Result => many(pieces.map(p => propagateSplitAppearance(target[0], p)));
      if (!normal || along.length === 1) {
        // Across a coordinate plane (a normal along one axis is that axis, below and above as its sign says).
        const a = normal ? along[0] : 'xyz'.indexOf(axisOf(f.axis)), axis = 'xyz'[a], cut = normal ? level / normal[a] : level, flip = !!normal && normal[a] < 0;
        const needLo = flip ? wantPos : wantNeg, needHi = flip ? wantNeg : wantPos;
        return () => {
          const s = target[0].solid, box = bounds(s);
          if (!(cut > box.min[a] && cut < box.max[a])) fail('SELECTION', `the split plane ${axis} = ${cut} does not cross the target (${box.min[a]} to ${box.max[a]})`);
          if (facetBody(s)) { const e: Point = [0, 0, 0]; e[a] = 1; const pieces = splitFacets(s, e, cut, at); const ordered = flip ? pieces.reverse() : pieces; return wrapSplitPieces([wantNeg ? ordered[0] : emptySolid, wantPos ? ordered[1] : emptySolid]); }
          const half = (lo: boolean) => { const min = box.min.map(v => v - 1) as Point, max = box.max.map(v => v + 1) as Point; if (lo) max[a] = cut; else min[a] = cut; return boxSolid(min, max, `${at}.cut`); };
          const needed: Solid[] = [];
          const loPiece = needLo ? boolean(s, half(true), 'intersection', at) : emptySolid;
          const hiPiece = needHi ? boolean(s, half(false), 'intersection', at) : emptySolid;
          if (needLo) needed.push(loPiece);
          if (needHi) needed.push(hiPiece);
          validateSplitPieces(needed);
          return wrapSplitPieces(flip ? [hiPiece, loPiece] : [loPiece, hiPiece]);
        };
      }
      return () => {
        // An oblique plane: each side an exact tetrahedron standing on normal · p = level round the target.
        const s = target[0].solid, box = bounds(s), n = unit(normal), d = level / len(normal);
        if (facetBody(s)) { const pieces = splitFacets(s, n, d, at); return wrapSplitPieces([wantNeg ? pieces[0] : emptySolid, wantPos ? pieces[1] : emptySolid]); }
        const corners = [0, 1, 2, 3, 4, 5, 6, 7].map(i => [i & 1 ? box.max[0] : box.min[0], i & 2 ? box.max[1] : box.min[1], i & 4 ? box.max[2] : box.min[2]] as Point).map(c => dot(n, c));
        if (!(d > Math.min(...corners) && d < Math.max(...corners))) fail('SELECTION', 'the split plane does not cross the target');
        const needed: Solid[] = [];
        const belowPiece = wantNeg ? boolean(s, exactObliqueHalf(normal, level, box, true, at), 'intersection', at) : emptySolid;
        const abovePiece = wantPos ? boolean(s, exactObliqueHalf(normal, level, box, false, at), 'intersection', at) : emptySolid;
        if (wantNeg) needed.push(belowPiece);
        if (wantPos) needed.push(abovePiece);
        validateSplitPieces(needed);
        return wrapSplitPieces([belowPiece, abovePiece]);
      };
    }
    case 'chamfer': case 'fillet': return finishOperation(f, t, HELPERS);
  }
  const kind = String((f as { kind?: unknown }).kind);
  const kernelOp = getKernelPartOperation(kind);
  if (kernelOp) return kernelOp(f, t, HELPERS);
  const registered = getPartOperation(kind);
  if (registered) {
    const ctx: PartOperationContext = {
      id: f.id,
      at,
      dim,
      xy,
      xyz,
      targetBreps: (refValue, name) => solids(refValue, name).map(p => brepOf(p, at)),
      referencedBreps: (refValue, name) => {
        const looked = ref(refValue, name);
        if (looked.result.kind !== 'solid') {
          return fail('REFERENCE', `${name}: ${looked.id} is a ${looked.result.kind}, not a solid`);
        }
        const parts = looked.part === null ? looked.result.parts : [looked.result.parts[looked.part]];
        return parts.filter(p => !empty(p.solid)).map(p => brepOf(p, at));
      },
      isRecord,
      fail,
    };
    const run = registered.handler(f, ctx);
    return () => {
      const produced = run();
      const breps = 'breps' in produced ? produced.breps : [produced.brep];
      if (!breps.length) {
        return fail('GEOMETRY', `registered feature ${kind} produced no solid bodies`);
      }
      return { kind: 'solid', parts: breps.map(brep => ({ solid: { kind: 'brep' as const, brep } })) };
    };
  }
  return fail('INPUT', `unknown feature kind ${kind}`);
}

function draftSectionEdge(outer: CurveSegment2[], a: XY, b: XY, tag: string): void {
  if (a[0] !== b[0] || a[1] !== b[1]) outer.push({ kind: 'line', a, b, tag });
}

/** The validated Draft prism clipped by its nominal plane in the existing face frame. */
function draftWedge(prism: PrismaticSolid, u0: number, u1: number, v0: number, v1: number, neutral: number,
  angle: number, frame: BrepAffine['matrix'], origin: Point, tag: string): Solid {
  const slab = prism.slabs[0], none: Solid = { kind: 'upright', solid: { kind: 'prismatic-solid', slabs: [] } };
  if (!slab) return none;
  const slope = Math.tan(Math.abs(angle)), bottom = slab.z0, depth = slab.z1;
  const lowerCross = slope === 0 ? -Infinity : neutral + bottom / slope;
  const lo = Math.max(v0, lowerCross), high = Math.min(depth, slope * (v1 - neutral));
  if (!(v1 > lo && high > bottom)) return none;
  // Copy a known clipping coordinate exactly; do not recover the neutral line from remote corners.
  const low = lo === lowerCross ? bottom : Math.max(bottom, Math.min(depth, slope * (lo - neutral)));
  const upperCross = slope === 0 ? Infinity : neutral + depth / slope, capped = slope * (v1 - neutral) > depth;
  const a: XY = [lo, bottom], b: XY = [v1, bottom], c: XY = [v1, high], d: XY = [lo, low], outer: CurveSegment2[] = [];
  draftSectionEdge(outer, a, b, `${tag}.overlap`);
  draftSectionEdge(outer, b, c, `${tag}.side2`);
  if (capped && upperCross > lo) {
    const cap: XY = [upperCross, depth];
    draftSectionEdge(outer, c, cap, `${tag}.top`);
    draftSectionEdge(outer, cap, d, `${tag}.bottom`);
  } else draftSectionEdge(outer, c, d, capped ? `${tag}.top` : `${tag}.bottom`);
  draftSectionEdge(outer, d, a, `${tag}.side0`);
  let twiceArea = 0;
  for (const edge of outer) if (edge.kind === 'line') twiceArea += (edge.a[0] - lo) * (edge.b[1] - bottom) - (edge.b[0] - lo) * (edge.a[1] - bottom);
  if (!(twiceArea > 0)) return none;
  // This convex section is derived geometry, not a new sketch: retain internal short cap edges.
  const regions = [{ outer, holes: [] }], section: PrismaticSolid = { kind: 'prismatic-solid',
    slabs: [{ z0: u0, z1: u1, regions }], caps: [{ z: u0, regions, tag: `${tag}.side3` }, { z: u1, regions, tag: `${tag}.side1` }] };
  // (faceY, normal, faceX) is a cyclic permutation of the original proper face frame.
  const matrix: BrepAffine['matrix'] = [frame[1], frame[2], frame[0], frame[4], frame[5], frame[3], frame[7], frame[8], frame[6]];
  return affine({ kind: 'upright', solid: section }, matrix, origin);
}

function boxSolid(min: Point, max: Point, tag: string): Solid {
  const ring: ProfileSegmentInput[] = [[min[0], min[1]], [max[0], min[1]], [max[0], max[1]], [min[0], max[1]]].map(start => ({ kind: 'line', start: start as XY }));
  return { kind: 'upright', solid: prismaticFromProfile({ outer: ring, height: max[2] - min[2], from: min[2], tag }) };
}

/** Upright Booleans stay upright; otherwise both bodies must be planar for the exact polyhedral Boolean. */
export function boolean(a: Solid, b: Solid, op: 'union' | 'difference' | 'intersection', at: string, edgeFitTolerance?: number): Solid {
  throwIfCancelled();
  return booleanImpl(a, b, op, at, edgeFitTolerance);
}
setBooleanDispatcher(boolean);

// ---- outputs --------------------------------------------------------------------------------------------
/** What an output's functions need beyond its data: the part it was made from, and its worked-out values. */
interface OutputState { readonly part: Part; validated?: BrepCheckReport; area?: number; readonly flats: Map<string, FlatPattern> }
const outputState = new WeakMap<CadPartOutput, OutputState>();
function patternDiagnosticsFor(source: CadPartFeature, part: Part, brep: Brep): readonly CadPartOutputDiagnostic[] | undefined {
  const existing = part.diagnostics ? [...part.diagnostics] : [];
  const audit = part.patternAudit;
  if (audit && audit.featureId === source.id) {
    const bodiesAfter = brep.bodies.length;
    const isEmpty = empty(part.solid) || bodiesAfter === 0;
    const volumeAfter = isEmpty ? 0 : exactVolume(part.solid);
    const tol = 1e-6 * Math.max(1, Math.abs(audit.volumeBefore));
    if (!isEmpty && bodiesAfter === audit.bodiesBefore && Math.abs(volumeAfter - audit.volumeBefore) <= tol) {
      existing.push({
        code: 'FEATURE_PATTERN_NO_EFFECT',
        message: `Feature pattern (${audit.featureId}) added ${audit.copyCount} ${audit.copyCount === 1 ? 'copy' : 'copies'} with zero volume change (${+audit.volumeBefore.toPrecision(6)} mm³); copies miss or do not modify the target solid.`,
        warning: true,
      });
    } else if (bodiesAfter > audit.bodiesBefore && audit.hasUnion) {
      existing.push({
        code: 'FEATURE_PATTERN_DISJOINT_COPIES',
        message: `Additive feature pattern (${audit.featureId}) produced ${bodiesAfter} disconnected bodies instead of ${audit.bodiesBefore}; check the pattern axis and spacing against the target body.`,
        warning: true,
      });
    }
  }
  return existing.length ? Object.freeze(existing) : undefined;
}

function makeOutput(id: string, source: CadPartFeature, part: Part): CadPartOutput {
  const brep = brepOf(part, id.replace('/', '_'));
  const diagnostics = patternDiagnosticsFor(source, part, brep);
  const survivingCosmeticThreads = part.cosmeticThreads?.length
    ? part.cosmeticThreads.filter(ct => brep.faces.some(face => faceMatchesCosmeticName(face.name, ct.face)))
    : undefined;
  const output: CadPartOutput = Object.freeze({
    id, feature: source.id, representation: representation(part.solid), brep, bodyCount: brep.bodies.length,
    ...(brep.lineage ? { lineage: brep.lineage } : {}),
    ...(part.sweepFit ? { sweepFit: part.sweepFit } : {}), ...(part.cylindricalWrap ? { cylindricalWrap: part.cylindricalWrap } : {}), ...(part.gear ? { gear: part.gear } : {}), ...(part.gearPlace ? { gearPlacement: part.gearPlace } : {}), ...(part.rack ? { rack: part.rack } : {}), ...(part.rackPlace ? { rackPlacement: part.rackPlace } : {}), ...(part.internalGear ? { internalGear: part.internalGear } : {}), ...(part.internalPlace ? { internalGearPlacement: part.internalPlace } : {}), ...(part.bevelGear ? { bevelGear: part.bevelGear } : {}), ...(part.bevelPlace ? { bevelGearPlacement: part.bevelPlace } : {}), ...(part.worm ? { worm: part.worm } : {}), ...(part.wormPlace ? { wormPlacement: part.wormPlace } : {}), ...(part.wormWheel ? { wormWheel: part.wormWheel } : {}), ...(part.wormWheelPlace ? { wormWheelPlacement: part.wormWheelPlace } : {}), ...(part.spring ? { spring: part.spring } : {}), ...(part.cam ? { cam: part.cam } : {}), ...(part.sprocket ? { sprocket: part.sprocket } : {}), ...(part.pulley ? { pulley: part.pulley } : {}), ...(part.belt ? { belt: part.belt } : {}), ...(part.coupling ? { coupling: part.coupling } : {}), ...(part.connector ? { connector: part.connector } : {}), ...(part.connectorBody ? { connectorBody: part.connectorBody } : {}), ...(part.shaft ? { shaft: part.shaft } : {}), ...(part.key ? { key: part.key } : {}), ...(part.keyway ? { keyway: part.keyway } : {}), ...(part.ring ? { ring: part.ring } : {}), ...(part.pin ? { pin: part.pin } : {}), ...(part.bearing ? { bearing: part.bearing } : {}), ...(part.gland ? { gland: part.gland } : {}), ...(part.oring ? { oring: part.oring } : {}), ...(part.subd ? { subd: part.subd } : {}), ...(part.band ? { band: part.band } : {}), ...(part.surfaceEmboss ? { surfaceEmboss: part.surfaceEmboss } : {}), ...(part.surfacePatch ? { surfacePatch: part.surfacePatch } : {}), ...(part.surfaceExtrude ? { surfaceExtrude: part.surfaceExtrude } : {}), ...(part.surfaceRevolve ? { surfaceRevolve: part.surfaceRevolve } : {}), ...(part.railRevolve ? { railRevolve: part.railRevolve } : {}), ...(part.surfaceLoft ? { surfaceLoft: part.surfaceLoft } : {}), ...(part.surfaceSweep ? { surfaceSweep: part.surfaceSweep } : {}), ...(part.capSurface ? { capSurface: part.capSurface } : {}), ...(part.reverseSurface ? { reverseSurface: part.reverseSurface } : {}), ...(part.unstitchSurface ? { unstitchSurface: part.unstitchSurface } : {}), ...(part.untrimSurface ? { untrimSurface: part.untrimSurface } : {}), ...(part.blendSurface ? { blendSurface: part.blendSurface } : {}), ...(part.networkSurface ? { networkSurface: part.networkSurface } : {}), ...(part.offsetSurface ? { offsetSurface: part.offsetSurface } : {}), ...(part.ruledSurface ? { ruledSurface: part.ruledSurface } : {}), ...(part.trimSurface ? { trimSurface: part.trimSurface } : {}), ...(part.extendSurface ? { extendSurface: part.extendSurface } : {}), ...(part.boundaryFill ? { boundaryFill: part.boundaryFill } : {}), ...(part.decimate ? { decimate: part.decimate } : {}), ...(part.recognition ? { recognition: part.recognition } : {}), ...(part.fillet ? { fillet: part.fillet } : {}), ...(source.kind === 'fillet' && part.filletTargets ? { filletTargets: Object.freeze([...part.filletTargets]) } : {}), ...(source.kind === 'chamfer' && part.chamferTargets ? { chamferTargets: Object.freeze([...part.chamferTargets]) } : {}), ...(part.shell ? { shell: part.shell } : {}), ...(part.shellOffset ? { shellOffset: Object.freeze({ ...part.shellOffset }) } : {}), ...(part.sheet ? { sheet: part.sheet } : {}), ...(part.member ? { member: part.member } : {}), ...(part.gusset ? { gusset: part.gusset } : {}), ...(part.endCap ? { endCap: part.endCap } : {}), ...(part.bead ? { bead: part.bead } : {}), ...(part.thread ? { thread: Object.freeze({ ...part.thread }) } : {}), ...(survivingCosmeticThreads?.length ? { cosmeticThreads: Object.freeze(survivingCosmeticThreads) } : {}), ...(part.dome ? { dome: Object.freeze({ ...part.dome }) } : {}), ...(part.crushRib ? { crushRib: Object.freeze({ ...part.crushRib }) } : {}), ...(part.knurl ? { knurl: Object.freeze({ ...part.knurl }) } : {}),
    ...(diagnostics ? { diagnostics } : {}),
  });
  outputState.set(output, { part, flats: new Map() });
  return output;
}
/** An output not made by evaluateCadPart (a copy, a deserialised one): its state from its B-rep alone. */
const stateOf = (o: CadPartOutput): OutputState => { let st = outputState.get(o); if (!st) { st = { part: { solid: { kind: 'brep', brep: o.brep }, brep: o.brep }, flats: new Map() }; outputState.set(o, st); } return st; };

/**
 * An output's mass properties (R7.3b, MMGS): `density` in g/cm³ (1 by default); volume mm³, mass g, centroid mm,
 * inertia g·mm² about the centroid. An open mesh (a sheet) encloses nothing: refused.
 */
export function massPropertiesOf(output: CadPartOutput, density = 1): MassProperties {
  const { part } = stateOf(output), brep = output.brep;
  if ((output.cylindricalWrap || brep.source?.family === 'cylindrical-wrap-assembly') && !part.mass) throw new CadPartError('CAPABILITY', output.id, 'cylindrical wrap mass requires a live evaluated provider; load and evaluate the saved document recipe');
  if (brep.bodies.some(b => b.kind === 'sheet')) throw new CadPartError('GEOMETRY', output.id, 'an open mesh (a sheet) encloses no volume: it has no mass');
  return part.mass ? part.mass(density) : part.solid.kind === 'upright' ? prismaticMassProperties(part.solid.solid, density) : brepMassProperties(brep, density, { segmentsPerQuarter: 32 });
}
/** An output's surface area (mm²) over its exact surfaces (brepSurfaceArea), worked out once. */
export function surfaceAreaOf(output: CadPartOutput): number { const st = stateOf(output); return st.area ??= brepSurfaceArea(output.brep); }
/**
 * An output's L0 validation (checkBrep with `strict`): topology, edges on their surfaces, loops that do not cross, no
 * slivers, tolerances under the cap. Worked out once; an imported STEP body is reported here rather than refused.
 */
export function checkOutput(output: CadPartOutput): BrepCheckReport { const st = stateOf(output); return st.validated ??= checkBrep(output.brep, { strict: true }); }
/** Binary or named-face ASCII STL of an output's display tessellation. */
export function exportStl(
  output: CadPartOutput,
  options: {
    readonly segmentsPerQuarter?: number;
    readonly format?: 'binary' | 'ascii-named-faces';
    readonly unitScale?: number;
    readonly transform?: readonly number[];
  } = {},
): Uint8Array {
  return stl(output.brep, options.segmentsPerQuarter ?? 16, options);
}
/** A sheet-metal output's flat pattern: its fixed face and K-factor as made unless given, else its bend table bend by bend. */
export function flatPatternOf(output: CadPartOutput, options: { readonly fixedFace?: string; readonly kFactor?: number } = {}): FlatPattern {
  const st = stateOf(output), s = st.part.sheet, id = output.id;
  if (!s) throw new CadPartError('CAPABILITY', id, 'not made as sheet metal: give its thickness and K-factor to the kernel\'s flatPattern');
  const provider = getSheetFlatPatternProvider();
  if (!provider) {
    throw new CadPartError('CAPABILITY', id, 'sheet-metal flat-pattern evaluation requires @barocss/cad-sheet (call registerCadSheetOperations())');
  }
  const k = options.kFactor ?? s.kFactor, key = `${options.fixedFace ?? s.fixedFace}|${k ?? 'table'}|${s.din6935RollCorrection ? `din:${s.din6935RollThreshold ?? 5}` : 'std'}`;
  const hit = st.flats.get(key); if (hit) return hit;
  try {
    const flat = provider.flatPattern(output.brep, {
      thickness: s.thickness,
      ...(k !== undefined ? { kFactor: k } : { bendTable: s.bendTable! }),
      ...(s.din6935RollCorrection ? { din6935RollCorrection: true } : {}),
      ...(s.din6935RollThreshold !== undefined ? { din6935RollThreshold: s.din6935RollThreshold } : {}),
      fixedFace: options.fixedFace ?? s.fixedFace,
      bendNames: s.bends.map(b => ({ name: b.name, faces: [b.inner, b.outer] })),
      bends: s.bends,
      ...(s.curvedBends?.length ? { curvedBends: s.curvedBends } : {}),
      ...(s.forms?.length ? { forms: s.forms } : {}),
    });
    st.flats.set(key, flat); return flat;
  } catch (cause) {
    if (provider.isFlatPatternError(cause)) throw new CadPartError(cause.code === 'CUT_ACROSS_BEND' ? 'CAPABILITY' : 'GEOMETRY', id, cause.message);
    throw cause;
  }
}
function stl(
  brep: Brep,
  segmentsPerQuarter: number,
  options: { readonly format?: 'binary' | 'ascii-named-faces'; readonly unitScale?: number; readonly transform?: readonly number[] } = {},
): Uint8Array {
  const mesh = tessellateBrep(brep, { segmentsPerQuarter });
  if (options.format === 'ascii-named-faces') {
    const faceNames = new Map(brep.faces.map(f => [f.id, f.name ?? f.id]));
    const groups = mesh.faces.map(f => ({
      name: faceNames.get(f.faceId) ?? f.faceId,
      indices: mesh.indices.subarray(f.indexOffset, f.indexOffset + f.indexCount),
    }));
    return encodeNamedFaceAsciiStl(mesh.positions, groups, { unitScale: options.unitScale, transform: options.transform });
  }
  const positions = options.transform || (options.unitScale !== undefined && options.unitScale !== 1)
    ? transformStlPositions(mesh.positions, options.transform, options.unitScale ?? 1)
    : mesh.positions;
  return encodeBinaryStl(positions, mesh.indices, 'barocss part (mm)');
}

/**
 * The part model's own helpers a feature family's module uses: passed in, never imported (they share this module's state,
 * the facet limit; `boolean` stays here). Frozen, so no family can swap one (R5.3, D221).
 */
const HELPERS = Object.freeze({ isRecord, brepOf, CadPartLimits, stepSizeProblem, splitBodies, meshArrayOk, facetBody, facetTriangles, brepBodies, frameOf, framed, placed });
export type PartHelpers = typeof HELPERS;

// Captured only after this module's constants initialize; original functions retain their shared runtime state.
const TRANSFORM_HELPERS = Object.freeze({ boolean, affine, rotation, moveAll, brepOf, unionAll, rotate, empty, exactVolume, CadPartLimits });

// Captured only after this module's constants initialize; original functions retain their shared runtime state.
const PRISMATIC_DETAIL_HELPERS = Object.freeze({ CadPartLimits, lineOnly, brepOf, boxSolid, boolean, empty, exactVolume });

// Captured only after this module's constants initialize; original functions retain their shared runtime state.
const ENCLOSURE_HELPERS = Object.freeze({ brepOf, boolean, empty, exactVolume });

// Captured only after this module's constants initialize; original functions retain their shared runtime state.
const PROFILE_SOLID_HELPERS = Object.freeze({ isRecord, CadPartLimits, placed, sweepBrep, guideInFrame, frameOf, empty });

// Captured only after this module's constants initialize; original functions retain their shared runtime state.
const FACE_FINISH_HELPERS = Object.freeze({ CadPartLimits, brepOf, namedFaceTargetBrep, originalRectangularPrism, originalPolygonPrism, rotatedOriginalPrism, bounds, boxSolid, boolean, empty, exactVolume, faceVertices, affine, draftWedge });

// ---- fast NURBS cloning & feature memo caches -----------------------------------------------------------
type RawNurbsCurve = { readonly degree: number; readonly knots: readonly number[]; readonly controlPoints: readonly (readonly [number, number, number])[]; readonly weights: readonly number[] };

/** Deep-copy a NURBS curve's numeric arrays and 3D control points without structuredClone overhead. */
export function cloneCurve(raw: RawNurbsCurve, id = 'path'): Curve {
  const srcPoints = raw.controlPoints, n = srcPoints.length;
  const controlPoints: Point[] = new Array(n);
  for (let i = 0; i < n; i++) { const p = srcPoints[i]; controlPoints[i] = [p[0], p[1], p[2]]; }
  return { kind: 'curve', id, degree: raw.degree, knots: raw.knots.slice(), controlPoints, weights: raw.weights.slice() };
}

/** Deep-copy a NURBS surface's numeric knot vectors, control point grid, and weight grid without structuredClone overhead. */
export function cloneSurface(raw: RawNurbsSurface, id = 'surface'): Surface {
  const srcGrid = raw.controlPoints, nu = srcGrid.length;
  const controlPoints: Point[][] = new Array(nu);
  for (let i = 0; i < nu; i++) {
    const srcRow = srcGrid[i], nv = srcRow.length, row: Point[] = new Array(nv);
    for (let j = 0; j < nv; j++) { const p = srcRow[j]; row[j] = [p[0], p[1], p[2]]; }
    controlPoints[i] = row;
  }
  const srcWeights = raw.weights, nw = srcWeights.length;
  const weights: number[][] = new Array(nw);
  for (let i = 0; i < nw; i++) weights[i] = srcWeights[i].slice();
  return { kind: 'surface', id, degreeU: raw.degreeU, degreeV: raw.degreeV, knotsU: raw.knotsU.slice(), knotsV: raw.knotsV.slice(), controlPoints, weights };
}

type SketchMemo = { readonly params: readonly [string, number][]; readonly key: string; readonly sketch: Result };
type FeatureKeyMemo = { readonly at: string; readonly params: readonly [string, number | undefined][]; readonly key: string };
type PendingFeatureMemo =
  | { readonly kind: 'sketch'; readonly feature: CadPartFeature; readonly params: readonly [string, number][]; readonly key: string; readonly sketch: Result }
  | { readonly kind: 'feature'; readonly feature: CadPartFeature; readonly at: string; readonly params: readonly [string, number | undefined][]; readonly key: string };

const admittedFrozen = new WeakSet<object>();
const sketchMemos = new WeakMap<object, SketchMemo>();
const featureKeyMemos = new WeakMap<object, FeatureKeyMemo>();

function paramsMatch(params: readonly [string, number | undefined][], current: Readonly<Record<string, number>>): boolean {
  for (let i = 0; i < params.length; i++) {
    const [name, prev] = params[i];
    const cur = Object.hasOwn(current, name) ? current[name] : undefined;
    if (!Object.is(cur, prev)) return false;
  }
  return true;
}

function lookupSketchMemo(feature: object, parameters: Readonly<Record<string, number>>): SketchMemo | undefined {
  const hit = sketchMemos.get(feature);
  return hit && paramsMatch(hit.params, parameters) ? hit : undefined;
}

function featureMemoKey(at: string, f: CadPartFeature & Record<string, unknown>, doc: CadPartDocument, pendingMemos: PendingFeatureMemo[]): string {
  const beadHooks = getFrameEndpointBeadHooks();
  if (beadHooks?.isEndpointBead(f)) return JSON.stringify([at, f.kind, resolvedDefinition(f, doc.parameters), beadHooks.endpointContext(doc.features, f.frame, doc.parameters)]);
  if (admittedFrozen.has(f)) {
    const hit = featureKeyMemos.get(f);
    if (hit && hit.at === at && paramsMatch(hit.params, doc.parameters)) return hit.key;
  }
  const usedParams = new Map<string, number | undefined>();
  const key = JSON.stringify([at, f.kind, resolvedDefinitionTracked(f, doc.parameters, usedParams)]);
  pendingMemos.push({ kind: 'feature', feature: f, at, params: [...usedParams], key });
  return key;
}

function commitFrozenDocument(doc: CadPartDocument, pendingMemos: readonly PendingFeatureMemo[]): CadPartDocument {
  deepFreeze(doc);
  for (const f of doc.features) admittedFrozen.add(f);
  for (const m of pendingMemos) {
    if (m.kind === 'sketch') sketchMemos.set(m.feature, { params: m.params, key: m.key, sketch: m.sketch });
    else featureKeyMemos.set(m.feature, { at: m.at, params: m.params, key: m.key });
  }
  return doc;
}
