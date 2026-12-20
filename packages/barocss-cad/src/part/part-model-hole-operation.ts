import { BrepError, checkBrep, type Brep } from '../brep/brep-core.js';
import { brepFromPrismatic, prismaticFromProfile } from '../features/prismatic-solid.js';
import { locateInRegion, segDistance, type XY } from '../brep/curved-arrangement.js';
import { faceGeometry, splitFaceAlongCurve, splitFaceAlongIsocline } from '../brep/analytic-boolean.js';
import { retainSweepCircularJoinBindings } from '../brep/sweep-circular-join-bindings.js';
import { cylindricalWrapFeature } from '../features/cylindrical-wrap-feature.js';
import { transformOperation } from './part-transform.js';
import { blindDrillHoleOperation } from './part-blind-drill-hole.js';
import { prismaticDetailOperation } from './part-prismatic-detail.js';
import { enclosureOperation } from './part-enclosure.js';
import { cellGridPartOperation } from './part-cell-grid.js';
import { profileSolidOperation } from './part-profile-solid.js';
import { faceFinishOperation } from './part-face-finish.js';
import { isMeshBrepError } from '../mesh/mesh-brep.js';
import { exactSweep, offsetExactPairedElbowOutletIfAdmitted, offsetExactPerpendicularAnnularInletIfAdmitted, offsetExactPerpendicularAnnularOutletIfAdmitted, replaceExactPairedSweepEndIfAdmitted, replaceExactPairedSweepEndAfterOppositeIfAdmitted } from '../brep/exact-sweep.js';
import { sweepSolid } from '../brep/sweep-solid.js';
import { trySmoothSweepSolid } from '../features/smooth-sweep-solid.js';
import { carveSolidFromViews, type SilhouetteViewInput } from '../features/silhouette-carve.js';
import { offsetToolBodyForCut, validateCombineCutClearanceOptions, type CombineCutClearanceOptions, type CombineCutOffsetEdges, type CombineCutOffsetFaces } from '../features/combine-cut-offset.js';
import { validateCurve } from '../core/math.js';
import { transformBrep, type BrepAffine } from '../brep/brep-transform.js';
import { bindAuthoredPrismaticHole } from '../brep/authored-circle-nominal.js';
import type { Curve, Point } from '../types.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import { finishOperation } from './part-finish.js';
import { getKernelPartOperation, getPartOperation, type PartOperationContext } from './part-registry.js';
import { meshOperation } from './part-mesh.js';
import { shellOperation } from './part-shell.js';
import { bandOperation } from './part-band.js';
import { projectCurveOperation } from './part-project-curve.js';
import { surfaceEmbossPartOperation } from './part-surface-emboss.js';
import { blendSurfaceOperation, boundaryFillOperation, capSurfaceOperation, extendSurfaceOperation, networkSurfaceOperation, offsetSurfaceOperation, reverseSurfaceOperation, ruledSurfaceOperation, surfaceExtrudeOperation, surfaceLoftOperation, surfacePatchOperation, surfaceRevolveOperation, railRevolveOperation, surfaceSweepOperation, trimSurfaceOperation, unstitchSurfaceOperation, untrimSurfaceOperation } from './part-freeform-surface.js';
import { defeatureBrep, type DefeatureOptions } from '../features/defeature.js';
import { applySplitLine, buildDomeOnFace, type SplitLineFrame } from '../features/feature-expressiveness.js';
import { faceFilletOperation } from './part-face-fillet.js';
import { deleteFaceOperation } from './part-delete-face.js';
import { transformFaceOperation } from './part-transform-face.js';
import { transformFaceBrep } from '../features/transform-face.js';
import { exactBoreOffsetRefusal, exactCylinderBorePlan, offsetBoredExactCylinder } from './part-exact-cylinder-bore.js';
import { kernelDiagnosticOf } from '../core/barocss-error.js';
import { offsetBoxCapIfAdmitted, offsetBoxWallIfAdmitted, offsetBoxWallAfterOffsetIfAdmitted, offsetDraftedFace, replaceRectangularSolidFace } from '../features/drafted-cap-offset.js';
import { offsetExactSemicylinderCapIfAdmitted, offsetExactSemicylinderWallIfAdmitted, offsetExactSemicylinderSecondWallIfAdmitted, offsetExactSemicylinderMixedOffsetIfAdmitted, offsetExactSemicylinderWallAfterReplacementIfAdmitted, replaceExactSemicylinderCapIfAdmitted, replaceExactSemicylinderCapAfterWallIfAdmitted } from '../features/exact-cylinder-cap-offset.js';
import { offsetPrismWallIfAdmitted, replacePrismCapIfAdmitted, replacePrismWallIfAdmitted } from '../features/prism-wall-offset.js';
import { annularCapReplacementFrame, offsetBoredCapIfAdmitted, offsetBoredPlateWallIfAdmitted, offsetBoreWallIfAdmitted, offsetCircularWallIfAdmitted, replaceAnnularCapIfAdmitted, replaceBoredCapIfAdmitted, replaceCircularCapIfAdmitted } from '../features/bored-cap-offset.js';
import { analyzeHoleExitAcrossTargets, buildHoleSeatCutter, buildPlaneHalfSpaceSolid, isPointInsideBrep, resolveHoleBoundaryAlongAxis, resolveOriginPlane, validateHoleSeatSpec, type HoleBoundarySpec, type HoleSeatSpec, type OriginPlaneName } from '../features/termination-helpers.js';
import { CadPartLimits, isRecord, empty, profiling, brepOf, exactObliqueHalf, facetBody, splitFacets, volumeOfSolid } from './part-runtime.js';
import type { CadPartDim, CadPartPoint2, CadPartPoint3, CadPartSketchPlane, CadPartFeature, Solid, Part, PatternStep, HoleAxisSpec, Result, Frame } from './part-types.js';
import { namedFaceTargetBrep, OBSTRUCTION_MM, clearanceAboveFrame, clearanceAbove, holeFaceGeometry, resolveHoleFace, bounds, type Tools, frameOf } from './part-model-geometry-utils.js';
import { buildHolePart, mulMat3, finishCountersinkHole, carrySheet, loopPoints, exactSweepFaceEditSource, originalRectangularPrism, originalPolygonPrism, boxSolid, boolean, HELPERS, TRANSFORM_HELPERS, PRISMATIC_DETAIL_HELPERS, ENCLOSURE_HELPERS, PROFILE_SOLID_HELPERS, FACE_FINISH_HELPERS, cloneSurface } from './part-model-threads-holes.js';

void BrepError; void faceGeometry; void splitFaceAlongCurve; void splitFaceAlongIsocline; void retainSweepCircularJoinBindings;
void cylindricalWrapFeature; void transformOperation; void blindDrillHoleOperation; void prismaticDetailOperation; void enclosureOperation;
void cellGridPartOperation; void profileSolidOperation; void faceFinishOperation; void isMeshBrepError; void exactSweep;
void offsetExactPairedElbowOutletIfAdmitted; void offsetExactPerpendicularAnnularInletIfAdmitted; void offsetExactPerpendicularAnnularOutletIfAdmitted;
void replaceExactPairedSweepEndIfAdmitted; void replaceExactPairedSweepEndAfterOppositeIfAdmitted; void sweepSolid; void trySmoothSweepSolid;
void carveSolidFromViews; void offsetToolBodyForCut; void validateCombineCutClearanceOptions; void validateCurve; void finishOperation;
void getKernelPartOperation; void getPartOperation; void meshOperation; void shellOperation; void bandOperation; void projectCurveOperation;
void surfaceEmbossPartOperation; void blendSurfaceOperation; void boundaryFillOperation; void capSurfaceOperation; void extendSurfaceOperation;
void networkSurfaceOperation; void offsetSurfaceOperation; void reverseSurfaceOperation; void ruledSurfaceOperation; void surfaceExtrudeOperation;
void surfaceLoftOperation; void surfacePatchOperation; void surfaceRevolveOperation; void railRevolveOperation; void surfaceSweepOperation;
void trimSurfaceOperation; void unstitchSurfaceOperation; void untrimSurfaceOperation; void defeatureBrep; void applySplitLine;
void buildDomeOnFace; void faceFilletOperation; void deleteFaceOperation; void transformFaceOperation; void transformFaceBrep;
void exactBoreOffsetRefusal; void exactCylinderBorePlan; void offsetBoredExactCylinder; void kernelDiagnosticOf; void offsetBoxCapIfAdmitted;
void offsetBoxWallIfAdmitted; void offsetBoxWallAfterOffsetIfAdmitted; void offsetDraftedFace; void replaceRectangularSolidFace;
void offsetExactSemicylinderCapIfAdmitted; void offsetExactSemicylinderWallIfAdmitted; void offsetExactSemicylinderSecondWallIfAdmitted;
void offsetExactSemicylinderMixedOffsetIfAdmitted; void offsetExactSemicylinderWallAfterReplacementIfAdmitted; void replaceExactSemicylinderCapIfAdmitted;
void replaceExactSemicylinderCapAfterWallIfAdmitted; void offsetPrismWallIfAdmitted; void replacePrismCapIfAdmitted; void replacePrismWallIfAdmitted;
void annularCapReplacementFrame; void offsetBoredCapIfAdmitted; void offsetBoredPlateWallIfAdmitted; void offsetBoreWallIfAdmitted;
void offsetCircularWallIfAdmitted; void replaceAnnularCapIfAdmitted; void replaceBoredCapIfAdmitted; void replaceCircularCapIfAdmitted;
void CadPartLimits; void profiling; void exactObliqueHalf; void facetBody; void splitFacets; void namedFaceTargetBrep; void loopPoints;
void exactSweepFaceEditSource; void originalRectangularPrism; void originalPolygonPrism; void boxSolid; void HELPERS; void TRANSFORM_HELPERS;
void PRISMATIC_DETAIL_HELPERS; void ENCLOSURE_HELPERS; void PROFILE_SOLID_HELPERS; void FACE_FINISH_HELPERS; void cloneSurface;
export type { Brep, SilhouetteViewInput, CombineCutClearanceOptions, CombineCutOffsetEdges, CombineCutOffsetFaces, Curve, PartOperationContext, DefeatureOptions, SplitLineFrame };

export function holePartOperation(f: Extract<CadPartFeature, { kind: 'hole' }> & Record<string, unknown>, t: Tools): () => Result {
  const { dim, xy, xyz, axisOf, solids, ref, fail, at } = t;
  void ((s: Solid): Result => ({ kind: 'solid', parts: [{ solid: s }] }));
  void ((parts: Solid[]): Result => ({ kind: 'solid', parts: parts.map(solid => ({ solid })) }));
      const target = solids(f.target, 'target'), c = xy(f.center as CadPartPoint2, 'center'), r = dim(f.radius as CadPartDim, 'radius', true);
      const isCertifiedInteriorUprightThroughHole = (src: Part, out: Solid): boolean => {
        if (
          r < 1e-2
          || src.solid.kind !== 'upright'
          || out.kind !== 'upright'
          || f.depth !== undefined
          || f.countersink !== undefined
          || f.counterbore !== undefined
          || f.far !== undefined
          || f.plane !== undefined
          || f.planeRef !== undefined
          || f.axis !== undefined
          || f.face !== undefined
          || f.fromObject !== undefined
          || (f.to !== undefined && f.to !== 'through')
        ) {
          return false;
        }
        const sSlabs = src.solid.solid.slabs, oSlabs = out.solid.slabs;
        if (sSlabs.length !== 1 || oSlabs.length !== 1) return false;
        const sRegs = sSlabs[0].regions, oRegs = oSlabs[0].regions;
        if (sRegs.length !== oRegs.length) return false;
        let sHoles = 0, oHoles = 0;
        for (let i = 0; i < sRegs.length; i++) {
          sHoles += sRegs[i].holes.length;
          oHoles += oRegs[i].holes.length;
        }
        if (oHoles !== sHoles + 1) return false;
        const minClear = r + 1e-2;
        let insideCount = 0;
        for (let ri = 0; ri < sRegs.length; ri++) {
          const reg = sRegs[ri];
          if (locateInRegion(c, reg, 1e-6) === 'in') insideCount++;
          for (let si = 0; si < reg.outer.length; si++) {
            if (segDistance(reg.outer[si], c) <= minClear) return false;
          }
          for (let hi = 0; hi < reg.holes.length; hi++) {
            const hRing = reg.holes[hi];
            for (let si = 0; si < hRing.length; si++) {
              if (segDistance(hRing[si], c) <= minClear) return false;
            }
          }
        }
        return insideCount === 1;
      };
      const checkHoleBody = (src: Part, out: Solid): void => {
        if (empty(out)) fail('PARAMETER', '[HOLE_SIZE] the hole removes the entire solid body');
        if (isCertifiedInteriorUprightThroughHole(src, out)) return;
        const ob = brepOf({ solid: out }, at);
        if (ob.bodies.length > brepOf(src, at).bodies.length) {
          fail('PARAMETER', `[HOLE_SIZE] the hole splits the solid into ${ob.bodies.length} disconnected pieces`);
        }
        const rep = checkBrep(ob, { strict: true });
        if (!rep.valid) {
          const fatal = rep.issues.find(issue => /self-touches|loops cross|sliver/i.test(issue));
          if (fatal) fail('GEOMETRY', `hole produced an invalid solid: ${fatal}`);
        }
      };
      const checkHoleCut = (src: Part, out: Solid, where: string): void => {
        const missed = out.kind === 'brep' && out.brep.faces.some(x => x.name?.startsWith(`${at}.`)) ? false : volumeOfSolid(src.solid) - volumeOfSolid(out) <= 1e-6 * volumeOfSolid(src.solid);
        if (missed) fail('SELECTION', `the hole at (${c[0]}, ${c[1]}) ${where} misses the target`);
        checkHoleBody(src, out);
      };

      const targetMeta = target.length === 1 ? ref(f.target, 'target') : null;
      const depth = f.depth === undefined ? null : dim(f.depth as CadPartDim, 'depth', true);
      if (depth !== null && depth < 1e-3) {
        fail('PARAMETER', `hole depth must be at least 1e-3 mm (got ${depth} mm)`);
      }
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
            checkHoleBody(p, cur);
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
          checkHoleCut(p, out, 'on plane');
          const P = pf.m as unknown as number[];
          const localCenter: Point = [c[0], c[1], face];
          const worldOffset: Point = [
            P[0] * localCenter[0] + P[1] * localCenter[1] + P[2] * localCenter[2] + o[0],
            P[3] * localCenter[0] + P[4] * localCenter[1] + P[5] * localCenter[2] + o[1],
            P[6] * localCenter[0] + P[7] * localCenter[1] + P[8] * localCenter[2] + o[2],
          ];
          const holeAxis: HoleAxisSpec = { origin: worldOffset, dir: side === 'max' ? scale(n, -1) : n };
          if (csk === null) return buildHolePart(p, out, [{ op: 'difference', solid: toolSolid }], holeAxis, at, targetMeta);
          const R = csk / 2, e = Math.min(0.5, R), down = side === 'max' ? -1 : 1;
          return finishCountersinkHole(p, out, toolSolid, holeAxis, R, e, cskDepth, cskTanHalf, r, mulMat3(P, [1, 0, 0, 0, 0, -down, 0, down, 0]), worldOffset, at, targetMeta);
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
          checkHoleCut(p, out, `normal to ${named}`);
          const coneOffset: Point = [
            origin[0] + uAxis[0] * c[0] + vAxis[0] * c[1],
            origin[1] + uAxis[1] * c[0] + vAxis[1] * c[1],
            origin[2] + uAxis[2] * c[0] + vAxis[2] * c[1],
          ];
          const holeAxis: HoleAxisSpec = { origin: coneOffset, dir: scale(normal, -1) };
          if (csk === null) return buildHolePart(p, out, [{ op: 'difference', solid: tool }], holeAxis, at, targetMeta);
          const R = csk / 2, e = freeAbove === null ? Math.min(0.5, R) : Math.min(0.5, R, freeAbove / 2);
          const coneMatrix: BrepAffine['matrix'] = [
            uAxis[0], -normal[0], vAxis[0],
            uAxis[1], -normal[1], vAxis[1],
            uAxis[2], -normal[2], vAxis[2],
          ];
          return finishCountersinkHole(p, out, tool, holeAxis, R, e, cskDepth, cskTanHalf, r, coneMatrix, coneOffset, at, targetMeta);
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
        checkHoleCut(p, out, `along ${axis}`);
        const P = axis === 'z' ? [1, 0, 0, 0, 1, 0, 0, 0, 1] : axis === 'x' ? [0, 0, 1, 1, 0, 0, 0, 1, 0] : [0, 1, 0, 0, 0, 1, 1, 0, 0];
        const o: Point = [local[0], local[1], face], offset = [0, 1, 2].map(i => P[3 * i] * o[0] + P[3 * i + 1] * o[1] + P[3 * i + 2] * o[2]) as Point;
        const drillDir: Point = [0, 0, 0]; drillDir[k] = side === 'max' ? -1 : 1;
        const holeAxis: HoleAxisSpec = { origin: offset, dir: drillDir };
        if (csk === null) {
          if (depth === null && axis === 'z' && target.length === 1 && p.solid.kind === 'upright' && out.kind === 'upright')
            bindAuthoredPrismaticHole(p.solid.solid, out.solid, { center: c, radius: r });
          return buildHolePart(p, out, [{ op: 'difference', solid: tool }], holeAxis, at, targetMeta);
        }
        const R = csk / 2, e = freeAbove === null ? Math.min(0.5, R) : Math.min(0.5, R, freeAbove / 2), down = side === 'max' ? -1 : 1;
        return finishCountersinkHole(p, out, tool, holeAxis, R, e, cskDepth, cskTanHalf, r, mulMat3(P, [1, 0, 0, 0, 0, -down, 0, down, 0]), offset, at, targetMeta);
      }) }, target);
}
