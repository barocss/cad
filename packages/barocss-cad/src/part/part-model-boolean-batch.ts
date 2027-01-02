import { BrepError, type Brep, type BrepFace, brepEdgeMaps, isForward, checkBrepStrict } from '../brep/brep-core.js';
import { brepFromPrismatic, prismaticFromProfile } from '../features/prismatic-solid.js';
import type { ProfileSegmentInput } from '../features/extruded-profile-solid.js';
import type { XY } from '../brep/curved-arrangement.js';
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
import { buildCorrugatedSweepSolid } from '../features/corrugated-sweep-solid.js';
import { carveSolidFromViews, type SilhouetteViewInput } from '../features/silhouette-carve.js';
import { splitSolidWithCurve, splitSolidWithSheet, type SplitProfile2D, type SplitSketchPlane } from '../features/split-by-tool.js';
import { offsetToolBodyForCut, validateCombineCutClearanceOptions, type CombineCutClearanceOptions, type CombineCutOffsetEdges, type CombineCutOffsetFaces } from '../features/combine-cut-offset.js';
import { validateCurve, makeCurve, curveDomain, evaluateCurve } from '../core/math.js';
import { transformBrep, type BrepAffine } from '../brep/brep-transform.js';
import type { Curve, Point } from '../types.js';
import { cross, dot, len, scale, sub, unit, dotSub, unitCross } from '../core/vec3.js';
import { finishOperation } from './part-finish.js';
import { getKernelPartOperation, getPartOperation, type PartOperationContext } from './part-registry.js';
import { meshOperation } from './part-mesh.js';
import { shellOperation } from './part-shell.js';
import { bandOperation } from './part-band.js';
import { projectCurveOperation } from './part-project-curve.js';
import { surfaceEmbossPartOperation } from './part-surface-emboss.js';
import { blendSurfaceOperation, boundaryFillOperation, capSurfaceOperation, extendSurfaceOperation, networkSurfaceOperation, offsetSurfaceOperation, reverseSurfaceOperation, ruledSurfaceOperation, surfaceExtrudeOperation, surfaceLoftOperation, surfacePatchOperation, surfaceRevolveOperation, railRevolveOperation, surfaceSweepOperation, trimSurfaceOperation, unstitchSurfaceOperation, untrimSurfaceOperation } from './part-freeform-surface.js';
import { defeatureBrep, type DefeatureOptions } from '../features/defeature.js';
import { directMoveFacesWithAutoReblend } from '../features/direct-modeling.js';
import { applySplitLine, buildDomeOnFace, type SplitLineFrame } from '../features/feature-expressiveness.js';
import { faceFilletOperation } from './part-face-fillet.js';
import { deleteFaceOperation } from './part-delete-face.js';
import { transformFaceOperation } from './part-transform-face.js';
import { transformFaceBrep } from '../features/transform-face.js';
import { exactBoreOffsetRefusal, exactCylinderBorePlan, offsetBoredExactCylinder } from './part-exact-cylinder-bore.js';
import { kernelDiagnosticOf } from '../core/barocss-error.js';
import { offsetBoxCapIfAdmitted, offsetBoxWallIfAdmitted, offsetBoxWallAfterOffsetIfAdmitted, offsetDraftedFace, replaceRectangularSolidFace } from '../features/drafted-cap-offset.js';
import { replaceFaceWithSheet } from '../features/replace-face-sheet.js';
import { offsetExactSemicylinderCapIfAdmitted, offsetExactSemicylinderWallIfAdmitted, offsetExactSemicylinderSecondWallIfAdmitted, offsetExactSemicylinderMixedOffsetIfAdmitted, offsetExactSemicylinderWallAfterReplacementIfAdmitted, replaceExactSemicylinderCapIfAdmitted, replaceExactSemicylinderCapAfterWallIfAdmitted } from '../features/exact-cylinder-cap-offset.js';
import { offsetPrismWallIfAdmitted, replacePrismCapIfAdmitted, replacePrismWallIfAdmitted } from '../features/prism-wall-offset.js';
import { annularCapReplacementFrame, offsetBoredCapIfAdmitted, offsetBoredPlateWallIfAdmitted, offsetBoreWallIfAdmitted, offsetCircularWallIfAdmitted, replaceAnnularCapIfAdmitted, replaceBoredCapIfAdmitted, replaceCircularCapIfAdmitted } from '../features/bored-cap-offset.js';
import { CadPartLimits, isRecord, empty, profiling, brepOf, exactObliqueHalf, facetBody, splitBodies, splitFacets } from './part-runtime.js';
import type { CadPartDim, CadPartPoint3, CadPartFeature, Solid, Part, Result } from './part-types.js';
import { namedFaceTargetBrep, clearanceAboveFrame, clearanceAbove, bounds, rethrowBrepAsPartFail, type Tools } from './part-model-geometry-utils.js';
import { carrySheet, loopPoints, exactSweepFaceEditSource, originalRectangularPrism, originalPolygonPrism, boxSolid, boolean, HELPERS, TRANSFORM_HELPERS, PRISMATIC_DETAIL_HELPERS, ENCLOSURE_HELPERS, PROFILE_SOLID_HELPERS, FACE_FINISH_HELPERS, cloneSurface } from './part-model-threads-holes.js';

import { holePartOperation } from './part-model-hole-operation.js';
import { indexById, isFiniteNum, isPlainRecord } from '../core/kernel-ssot-utils.js';

/** Offset one partial cylindrical sub-face (e.g. from silhouette or axial plane split-line) by an exact annular sector (#5455). */
function offsetPartialCylinderFace(brep: Brep, targetFace: BrepFace, distance: number, at: string): Brep | undefined {
  const geo = faceGeometry(targetFace);
  if (geo.kind !== 'cylinder' || !Number.isFinite(distance) || distance === 0) return undefined;
  if (targetFace.loops.length !== 1) return undefined;

  const R = geo.r, out = geo.out, rNew = R + out * distance;
  let scaleMM = Math.max(1, R);
  for (const v of brep.vertices) for (const x of v.point) scaleMM = Math.max(scaleMM, Math.abs(x));
  const tol = Math.max(1e-5, 1e-6 * scaleMM);
  if (!(rNew > tol)) {
    throw new BrepError('GEOMETRY', 'Offset face: partial cylinder offset reaches or crosses the cylinder axis.');
  }

  const e1 = unit(Math.abs(geo.a[0]) < 0.9 ? cross([1, 0, 0], geo.a) : cross([0, 1, 0], geo.a));
  const e2 = unitCross(geo.a, e1);
  const { loops: lMap, coedges: cMap, edges: eMap } = brepEdgeMaps(brep);
  const lp = lMap.get(targetFace.loops[0]);
  if (!lp || lp.coedges.length < 4) return undefined;

  const axialAngles: number[] = [];
  const arcMidAngles: number[] = [];
  const zVals: number[] = [];
  const rTol = Math.max(1e-3, R * 1e-4);

  for (const cid of lp.coedges) {
    const co = cMap.get(cid);
    const ed = co && eMap.get(co.edge);
    if (!ed) return undefined;
    const [u0, u1] = curveDomain(ed.curve);
    const p0 = evaluateCurve(ed.curve, u0);
    const pm = evaluateCurve(ed.curve, (u0 + u1) * 0.5);
    const p1 = evaluateCurve(ed.curve, u1);
    const x0 = dotSub(p0, geo.c, e1), y0 = dotSub(p0, geo.c, e2), z0 = dotSub(p0, geo.c, geo.a);
    const xm = dotSub(pm, geo.c, e1), ym = dotSub(pm, geo.c, e2), zm = dotSub(pm, geo.c, geo.a);
    const x1 = dotSub(p1, geo.c, e1), y1 = dotSub(p1, geo.c, e2), z1 = dotSub(p1, geo.c, geo.a);
    if (Math.abs(Math.hypot(x0, y0) - R) > rTol || Math.abs(Math.hypot(xm, ym) - R) > rTol || Math.abs(Math.hypot(x1, y1) - R) > rTol) {
      return undefined;
    }
    if (ed.curve.degree === 1 && Math.hypot(x1 - x0, y1 - y0) <= 1e-3 && Math.abs(z1 - z0) > tol) {
      axialAngles.push(Math.atan2(y0, x0));
      zVals.push(z0, z1);
    } else if (Math.abs(z1 - z0) <= 1e-3 && Math.abs(zm - z0) <= 1e-3) {
      arcMidAngles.push(Math.atan2(ym, xm));
      zVals.push((z0 + z1) * 0.5);
    } else {
      return undefined;
    }
  }

  if (zVals.length < 4 || arcMidAngles.length < 2) return undefined;
  let zMin = Infinity, zMax = -Infinity;
  for (const z of zVals) { if (z < zMin) zMin = z; if (z > zMax) zMax = z; }
  if (!(zMax - zMin > tol)) return undefined;
  if (!zVals.every(z => Math.abs(z - zMin) <= 1e-3 || Math.abs(z - zMax) <= 1e-3)) return undefined;

  const twoPi = 2 * Math.PI;
  const mod2Pi = (a: number) => ((a % twoPi) + twoPi) % twoPi;
  const distinctAngles: number[] = [];
  for (const raw of axialAngles) {
    const a = mod2Pi(raw);
    if (!distinctAngles.some(prev => {
      const diff = Math.abs(a - prev);
      return Math.min(diff, twoPi - diff) <= 1e-4;
    })) {
      distinctAngles.push(a);
    }
  }
  if (distinctAngles.length !== 2) return undefined;
  const [thetaA, thetaB] = distinctAngles;
  const dAB = mod2Pi(thetaB - thetaA);
  const dMid0 = mod2Pi(arcMidAngles[0] - thetaA);
  let theta0: number, sweep: number;
  if (dMid0 > 1e-4 && dMid0 < dAB - 1e-4) {
    theta0 = thetaA;
    sweep = dAB;
  } else {
    theta0 = thetaB;
    sweep = twoPi - dAB;
  }
  if (!(sweep > 1e-4 && sweep < twoPi - 1e-4)) return undefined;
  if (!arcMidAngles.every(m => {
    const dm = mod2Pi(m - theta0);
    return dm > 1e-4 && dm < sweep - 1e-4;
  })) return undefined;

  const rLo = Math.min(R, rNew);
  const rHi = Math.max(R, rNew);
  const pad = distance < 0 ? Math.min(0.5, Math.abs(distance) * 0.25) : 0;
  const rLoTool = distance < 0 && out === -1 ? Math.max(tol, rLo - pad) : rLo;
  const rHiTool = distance < 0 && out === 1 ? rHi + pad : rHi;
  if (!(rHiTool - rLoTool > tol)) return undefined;

  const pt = (r: number, a: number): XY => [r * Math.cos(a), r * Math.sin(a)];
  const theta1 = theta0 + sweep;
  const outer: ProfileSegmentInput[] = sweep > Math.PI * 0.9
    ? [
      { kind: 'line', start: pt(rLoTool, theta0) },
      { kind: 'arc', start: pt(rHiTool, theta0), center: [0, 0], direction: 'ccw' },
      { kind: 'arc', start: pt(rHiTool, theta0 + sweep * 0.5), center: [0, 0], direction: 'ccw' },
      { kind: 'line', start: pt(rHiTool, theta1) },
      { kind: 'arc', start: pt(rLoTool, theta1), center: [0, 0], direction: 'cw' },
      { kind: 'arc', start: pt(rLoTool, theta0 + sweep * 0.5), center: [0, 0], direction: 'cw' },
    ]
    : [
      { kind: 'line', start: pt(rLoTool, theta0) },
      { kind: 'arc', start: pt(rHiTool, theta0), center: [0, 0], direction: 'ccw' },
      { kind: 'line', start: pt(rHiTool, theta1) },
      { kind: 'arc', start: pt(rLoTool, theta1), center: [0, 0], direction: 'cw' },
    ];

  const prism = prismaticFromProfile({
    outer,
    from: zMin,
    height: zMax - zMin,
    tag: `${at}_cyl_step`,
  });
  const sectorWorld = transformBrep(brepFromPrismatic(prism, { id: `${at}_cyl_step` }), {
    matrix: [
      e1[0], e2[0], geo.a[0],
      e1[1], e2[1], geo.a[1],
      e1[2], e2[2], geo.a[2],
    ],
    offset: geo.c,
  });
  const steppedSolid = boolean({ kind: 'brep', brep }, { kind: 'brep', brep: sectorWorld }, distance > 0 ? 'union' : 'difference', at);
  const steppedBrep = brepOf({ solid: steppedSolid }, at);
  if (steppedBrep.bodies.length > 0 && checkBrepStrict(steppedBrep).valid) {
    return steppedBrep;
  }
  return undefined;
}
// ---- operations ---------------------------------------------------------------------------------------
export function operation(f: CadPartFeature & Record<string, unknown>, t: Tools): () => Result {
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
        } catch (cause) { rethrowBrepAsPartFail(cause, fail); }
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
            } catch (cause) { rethrowBrepAsPartFail(cause, fail); }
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
          const mergedSolid = target.reduce<Solid>((acc, p) => boolean(acc, p.solid, 'union', at), joined);
          // Optional disjoint-lump guard (#5450): refuse or split disconnected multi-body union results.
          const disjointPolicy = f.kind === 'union' ? f.disjointPolicy : undefined;
          if (disjointPolicy === 'split' || disjointPolicy === 'refuse') {
            const mergedBrep = mergedSolid.kind === 'brep' ? mergedSolid.brep : brepOf({ solid: mergedSolid }, at);
            if (mergedBrep.bodies.length > 1) {
              if (disjointPolicy === 'refuse') {
                return fail('GEOMETRY', `[UNION_DISCONNECTED] Union operands are disjoint and produce ${mergedBrep.bodies.length} disconnected pieces.`);
              }
              return many(splitBodies(mergedBrep).map(brep => ({ kind: 'brep', brep } as Solid)));
            }
          }
          const merged = one(mergedSolid);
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
      if (!isPlainRecord(rectangle) || Object.keys(rectangle).some(k => k !== 'u' && k !== 'v')) fail('INPUT', 'cylindrical wrap rectangle must contain original native u and v intervals');
      const u = rectangle!.u, v = rectangle!.v;
      if (!Array.isArray(u) || !Array.isArray(v) || u.length !== 2 || v.length !== 2 || ![...u, ...v].every(x => isFiniteNum(x))) fail('INPUT', 'cylindrical wrap intervals must each contain two finite Numbers');
      const U = u as [number, number], V = v as [number, number];
      if (!(0 < U[0] && U[0] < U[1] && U[1] < 1 && 0 < V[0] && V[0] < V[1] && V[1] < 1)) fail('PARAMETER', 'cylindrical wrap needs 0 < u0 < u1 < 1 and 0 < v0 < v1 < 1');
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
      // Unwrap rigid translate/rotate wrappers (including chained distance offset-face nodes over a moved solid)
      // so offset admission and exact vertex checks run in the unrotated local frame with zero inverse roundoff.
      const unwrapRigidOffsetChain = () => {
        const placements: BrepAffine[] = [];
        const priorOffsets: { id: string; face: string; distance: number }[] = [];
        const seen = new Set<string>();
        let curRef = ref(f.target, 'target');
        let curPart = target[0];
        let sawRigid = false;
        while (curRef.author && !seen.has(curRef.id)) {
          seen.add(curRef.id);
          const kind = curRef.author.kind;
          if (kind === 'translate' || kind === 'rotate') {
            if (curRef.result.kind !== 'solid' || curRef.result.parts.length !== 1 || curRef.result.parts[0] !== curPart || !curPart.moved) {
              return undefined;
            }
            const parentRef = ref(curRef.author.target, 'offset-face transform parent');
            if (parentRef.result.kind !== 'solid' || parentRef.result.parts.length !== 1 || curPart.moved.from !== parentRef.result.parts[0]) {
              return undefined;
            }
            sawRigid = true;
            placements.unshift({ matrix: curPart.moved.m, offset: curPart.moved.o });
            curRef = parentRef;
            curPart = parentRef.result.parts[0];
            continue;
          }
          if (kind === 'offset-face' && typeof curRef.author.distance === 'number' && Number.isFinite(curRef.author.distance)) {
            const parentRef = ref(curRef.author.target, 'offset-face chain parent');
            if (parentRef.result.kind !== 'solid' || parentRef.result.parts.length !== 1) return undefined;
            priorOffsets.unshift({ id: curRef.author.id, face: curRef.author.face, distance: curRef.author.distance });
            curRef = parentRef;
            curPart = parentRef.result.parts[0];
            continue;
          }
          break;
        }
        return sawRigid ? { baseRef: curRef, basePart: curPart, placements, priorOffsets } : undefined;
      };
      const rigidChain = (hole?.kind === 'translate' || hole?.kind === 'rotate' || hole?.kind === 'offset-face')
        ? unwrapRigidOffsetChain()
        : undefined;
      if (rigidChain) {
        const baseAuthor = rigidChain.baseRef.author;
        if (baseAuthor?.kind === 'thread' && face.startsWith(`${baseAuthor.id}.thread`))
          return fail('CAPABILITY', `[OFFSET_FACE_THREAD_FLANK] Offset face cannot move one piece of a helical thread flank (${face}). Change the thread's clearance to move every flank, or offset a planar or cylindrical face.`);
        const baseFeatureBacked = baseAuthor?.kind === 'base-feature';
        const filletedBacked = baseAuthor?.kind === 'fillet';
        const derivedBacked = baseAuthor?.kind === 'split' || baseAuthor?.kind === 'split-line'
          || baseAuthor?.kind === 'split-face' || baseAuthor?.kind === 'shell' || baseAuthor?.kind === 'delete-face'
          || baseAuthor?.kind === 'difference' || baseAuthor?.kind === 'union' || baseAuthor?.kind === 'intersect';
        const basePolygonOffset = baseAuthor?.kind === 'extrude' && rigidChain.basePart.solid.kind === 'upright'
          && rigidChain.basePart.solid.solid.slabs[0]?.regions[0]?.outer.length !== 6
          && originalPolygonPrism(rigidChain.baseRef.id, rigidChain.basePart, t, 'Offset polygon stock');
        const baseBoxSketch = baseAuthor?.kind === 'extrude' && rigidChain.basePart.solid.kind === 'upright'
          && rigidChain.basePart.solid.solid.slabs[0]?.regions[0]?.outer.length === 4
          ? ref(baseAuthor.sketch, 'Offset box wall sketch').author
          : undefined;
        const baseBoxWallOffset = baseBoxSketch?.kind === 'sketch' && baseBoxSketch.profile === 'rectangle'
          && originalRectangularPrism(rigidChain.baseRef.id, rigidChain.basePart, t, 'Offset box wall stock');
        const applyLocalStep = (
          curBrep: Brep,
          stepFace: string,
          stepDist: number,
          stepId: string,
          prevStep: { id: string; face: string; distance: number; source: Brep } | undefined,
        ): Brep => {
          if (baseBoxWallOffset && prevStep && prevStep.face === stepFace) {
            const chained = offsetBoxWallAfterOffsetIfAdmitted(curBrep, prevStep.source, stepFace, prevStep.distance, stepDist);
            if (chained) return chained;
          }
          let stepOut = offsetBoredCapIfAdmitted(curBrep, stepFace, stepDist)
            ?? offsetBoredPlateWallIfAdmitted(curBrep, stepFace, stepDist)
            ?? offsetCircularWallIfAdmitted(curBrep, stepFace, stepDist)
            ?? offsetBoreWallIfAdmitted(curBrep, stepFace, stepDist)
            ?? offsetPrismWallIfAdmitted(curBrep, stepFace, stepDist, basePolygonOffset)
            ?? (baseBoxWallOffset || baseFeatureBacked ? offsetBoxWallIfAdmitted(curBrep, stepFace, stepDist) : undefined)
            ?? offsetBoxCapIfAdmitted(curBrep, stepFace, stepDist);
          if (!stepOut) {
            let draftedErr: unknown;
            try {
              stepOut = offsetDraftedFace(curBrep, stepFace, stepDist);
            } catch (cause) {
              draftedErr = cause;
              stepOut = undefined;
            }
            if (!stepOut) {
              const exactMatches = curBrep.faces.filter(candidate => candidate.name === stepFace);
              const baseMatches = exactMatches.length === 0 && derivedBacked
                ? curBrep.faces.filter(candidate => candidate.name !== undefined && candidate.name.replace(/(?:#\d+)+$/, '') === stepFace)
                : [];
              const matches = exactMatches.length === 1 ? exactMatches : baseMatches;
              if (matches.length >= 1) {
                const targetFace = matches[0];
                const geo = faceGeometry(targetFace);
                const allCoplanar = geo.kind === 'plane' && matches.every(m => {
                  const mg = faceGeometry(m);
                  return mg.kind === 'plane'
                    && dot(mg.n, geo.n) > 1 - 1e-4
                    && Math.abs(dotSub(mg.o, geo.o, geo.n)) <= 1e-3;
                });
                const allowFallback = (baseFeatureBacked || derivedBacked || filletedBacked) && allCoplanar;
                if (allowFallback && geo.kind === 'plane') {
                  try {
                    stepOut = transformFaceBrep(curBrep, { faces: matches.map(m => m.name!), mode: 'translate', offset: scale(geo.n, stepDist) }, stepId);
                  } catch (cause) { rethrowBrepAsPartFail(cause, fail); }
                } else if (matches.length === 1 && geo.kind === 'cylinder' && (derivedBacked || baseFeatureBacked)) {
                  stepOut = offsetPartialCylinderFace(curBrep, targetFace, stepDist, stepId);
                }
              }
              if (!stepOut) {
                if (draftedErr !== undefined) throw draftedErr;
                return fail('GEOMETRY', `Offset face: face ${stepFace} could not be offset.`);
              }
            }
          }
          return stepOut;
        };
        return () => {
          let localBrep = namedFaceTargetBrep(t, rigidChain.baseRef.id, rigidChain.basePart);
          let prev: { id: string; face: string; distance: number; source: Brep } | undefined;
          for (const step of rigidChain.priorOffsets) {
            const source = localBrep;
            localBrep = applyLocalStep(source, step.face, step.distance, step.id, prev);
            prev = { id: step.id, face: step.face, distance: step.distance, source };
          }
          localBrep = applyLocalStep(localBrep, face, distance, at, prev);
          let placed = localBrep;
          for (const placement of rigidChain.placements) {
            placed = transformBrep(placed, placement);
          }
          return one({ kind: 'brep', brep: placed });
        };
      }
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
      const filletedBacked = baseCursor?.kind === 'fillet';
      const derivedBacked = baseCursor?.kind === 'split' || baseCursor?.kind === 'split-line'
        || baseCursor?.kind === 'split-face' || baseCursor?.kind === 'shell' || baseCursor?.kind === 'delete-face'
        || baseCursor?.kind === 'difference' || baseCursor?.kind === 'union' || baseCursor?.kind === 'intersect';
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
      const exactCylSpec = (src: CadPartFeature | undefined) =>
        src?.kind === 'thicken' && src.mode === 'exact-cylinder' && src.surface
          ? { id: src.id, surface: cloneSurface(src.surface, 'surface'), thickness: dim(src.thickness, 'Thicken thickness', true), side: src.side }
          : undefined;
      const exactCylinder = exactCylSpec(hole);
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
      const secondCylinder = exactCylSpec(original);
      const firstReplacement = hole?.kind === 'replace-face' && hole.plane ? hole : undefined;
      const replacementSource = firstReplacement ? ref(firstReplacement.target, 'original replacement source') : undefined;
      const replacementCylinder = exactCylSpec(replacementSource?.author);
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
        if (!offset) {
          let draftedErr: unknown;
          try {
            offset = offsetDraftedFace(brep, face, distance);
          } catch (cause) {
            draftedErr = cause;
            offset = undefined;
          }
          if (!offset) {
            const exactMatches = brep.faces.filter(candidate => candidate.name === face);
            const baseMatches = exactMatches.length === 0 && derivedBacked
              ? brep.faces.filter(candidate => candidate.name !== undefined && candidate.name.replace(/(?:#\d+)+$/, '') === face)
              : [];
            const matches = exactMatches.length === 1 ? exactMatches : baseMatches;
            if (matches.length >= 1) {
              const targetFace = matches[0];
              const geo = faceGeometry(targetFace);
              const allCoplanar = geo.kind === 'plane' && matches.every(m => {
                const mg = faceGeometry(m);
                return mg.kind === 'plane'
                  && dot(mg.n, geo.n) > 1 - 1e-4
                  && Math.abs(dotSub(mg.o, geo.o, geo.n)) <= 1e-3;
              });
              // Support direct planar cap/wall offset on base-feature solids, split/shell/boolean derived solids
              // (#5276/#5278/#5348), AND vertically filleted/extruded solids whose adjacent faces are perpendicular planes
              // or parallel-axis cylinders (#4349).
              let allowTransformFallback = (baseFeatureBacked || derivedBacked) && allCoplanar;
              if (!allowTransformFallback && matches.length === 1 && filletedBacked && geo.kind === 'plane') {
                const loopById = indexById(brep.loops);
                const coedgeById = indexById(brep.coedges);
                const targetEdgeIds = new Set<string>();
                for (const lid of targetFace.loops) {
                  for (const cid of loopById.get(lid)?.coedges ?? []) {
                    const ce = coedgeById.get(cid);
                    if (ce) targetEdgeIds.add(ce.edge);
                  }
                }
                const adjFaces = brep.faces.filter(cand => {
                  if (cand.id === targetFace.id) return false;
                  for (const lid of cand.loops) {
                    for (const cid of loopById.get(lid)?.coedges ?? []) {
                      const ce = coedgeById.get(cid);
                      if (ce && targetEdgeIds.has(ce.edge)) return true;
                    }
                  }
                  return false;
                });
                const isNotDraftedMismatch = draftedErr instanceof BrepError
                  && /tapered|pick a Z-facing cap|drafted cap offset/i.test(draftedErr.message);
                if (isNotDraftedMismatch && adjFaces.length > 0) {
                  let hasAdjacentPlane = false;
                  let hasAdjacentCylinder = false;
                  allowTransformFallback = adjFaces.every(af => {
                    const ag = faceGeometry(af);
                    if (ag.kind === 'plane') {
                      hasAdjacentPlane = true;
                      return Math.abs(dot(ag.n, geo.n)) < 1e-4;
                    }
                    if (ag.kind === 'cylinder') {
                      hasAdjacentCylinder = true;
                      return Math.abs(Math.abs(dot(ag.a, geo.n)) - 1) < 1e-4;
                    }
                    return false;
                  }) && hasAdjacentPlane && hasAdjacentCylinder;
                }
              }
              if (allowTransformFallback && geo.kind === 'plane') {
                const targetNames = matches.map(m => m.name!);
                try {
                  offset = transformFaceBrep(brep, { faces: targetNames, mode: 'translate', offset: scale(geo.n, distance) }, at);
                } catch (cause) {
                  // Stepped local patch extrusion when offsetting a coplanar split-line / split-face patch (#5365).
                  if (derivedBacked && matches.length === 1 && cause instanceof BrepError && cause.message.includes('TRANSFORM_FACE_PARALLEL')) {
                    const xAxis = unit(Math.abs(geo.n[0]) < 0.9 ? cross([1, 0, 0], geo.n) : cross([0, 1, 0], geo.n));
                    const yAxis = unitCross(geo.n, xAxis);
                    const to2D = (pt: Point): XY => {
                      const d = sub(pt, geo.o);
                      return [dot(d, xAxis), dot(d, yAxis)];
                    };
                    const { loops: lMap, coedges: cMap, edges: eMap } = brepEdgeMaps(brep);
                    let outerSegs: { kind: 'line'; start: XY }[] | null = null;
                    const holeSegs: { kind: 'line'; start: XY }[][] = [];
                    let okLoop = true;
                    for (const lid of targetFace.loops) {
                      const lp = lMap.get(lid);
                      if (!lp || lp.coedges.length < 3) { okLoop = false; break; }
                      const segs: { kind: 'line'; start: XY }[] = [];
                      for (const cid of lp.coedges) {
                        const co = cMap.get(cid);
                        const ed = co && eMap.get(co.edge);
                        if (!ed || ed.curve.degree !== 1 || ed.curve.controlPoints.length !== 2) { okLoop = false; break; }
                        segs.push({ kind: 'line', start: to2D(isForward(co) ? ed.curve.controlPoints[0] : ed.curve.controlPoints[1]) });
                      }
                      if (!okLoop) break;
                      if (lp.kind === 'outer') outerSegs = segs;
                      else holeSegs.push(segs);
                    }
                    if (okLoop && outerSegs) {
                      try {
                        const pad = distance < 0 ? Math.min(1, Math.abs(distance) * 0.1) : 0;
                        const prism = prismaticFromProfile({
                          outer: outerSegs,
                          ...(holeSegs.length ? { holes: holeSegs } : {}),
                          from: distance > 0 ? 0 : distance,
                          height: Math.abs(distance) + pad,
                          tag: `${at}_step`,
                        });
                        const stepWorld = transformBrep(brepFromPrismatic(prism, { id: `${at}_step` }), {
                          matrix: [
                            xAxis[0], yAxis[0], geo.n[0],
                            xAxis[1], yAxis[1], geo.n[1],
                            xAxis[2], yAxis[2], geo.n[2],
                          ],
                          offset: geo.o,
                        });
                        const steppedSolid = boolean({ kind: 'brep', brep }, { kind: 'brep', brep: stepWorld }, distance > 0 ? 'union' : 'difference', at);
                        const steppedBrep = brepOf({ solid: steppedSolid }, at);
                        if (steppedBrep.bodies.length === 1 && checkBrepStrict(steppedBrep).valid) {
                          offset = steppedBrep;
                        }
                      } catch { /* fall through to existing fallback / refusal */ }
                    }
                  }
                  // When a planar cut/bounding face on a derived solid (e.g. Union -> Split) borders curved walls,
                  // direct vertex-sliding fails; an inward offset of a bounding plane is exact intersection with the shifted half-space (#5348).
                  if (!offset && derivedBacked && allCoplanar && distance < 0) {
                    let minProj = Infinity, maxProj = -Infinity;
                    const planeD = dot(geo.o, geo.n);
                    for (const v of brep.vertices) {
                      const p = dot(v.point, geo.n);
                      if (p < minProj) minProj = p;
                      if (p > maxProj) maxProj = p;
                    }
                    const targetD = planeD + distance;
                    if (maxProj - planeD <= 1e-3 && targetD > minProj + 1e-3) {
                      const half = exactObliqueHalf(geo.n, targetD, bounds(target[0].solid), true, at, face);
                      const cutSolid = boolean({ kind: 'brep', brep }, half, 'intersection', at);
                      const cutBrep = brepOf({ solid: cutSolid }, at);
                      if (cutBrep.bodies.length === 1 && checkBrepStrict(cutBrep).valid) {
                        offset = cutBrep;
                      }
                    }
                  }
                  if (!offset) {
                    // Auto-reblend fallback for planar faces adjacent to tangent fillets/chamfers
                    // on history-free base-feature, filleted, or derived solids (#5450): Un-fillet -> Offset -> Re-fillet.
                    try {
                      const reblended = directMoveFacesWithAutoReblend(
                        brep,
                        { faces: targetNames, mode: 'offset', distanceMM: distance },
                        { id: at },
                      );
                      if (reblended.unblendedBlends.length > 0 && reblended.brep.bodies.length === 1 && checkBrepStrict(reblended.brep).valid) {
                        offset = reblended.brep;
                      }
                    } catch { /* fall through to original error */ }
                  }
                  if (!offset) rethrowBrepAsPartFail(cause, fail);
                }
              } else if (matches.length === 1 && geo.kind === 'cylinder' && (derivedBacked || baseFeatureBacked)) {
                offset = offsetPartialCylinderFace(brep, targetFace, distance, at);
              } else if (baseFeatureBacked) {
                return fail('CAPABILITY', `Offset face: only planar or admitted cylindrical faces on a base feature can be offset directly.`);
              }
            } else if (baseFeatureBacked) {
              return fail('REFERENCE', `Offset face: face ${face} is missing or ambiguous on the base feature.`);
            }
          }
          if (!offset) {
            if (draftedErr !== undefined) throw draftedErr;
            return fail('GEOMETRY', `Offset face: face ${face} could not be offset.`);
          }
        }
        return one({ kind: 'brep', brep: offset });
      };
    }
    case 'replace-face': {
      const target = solids(f.target, 'target'), face = f.face;
      if (target.length !== 1) return fail('REFERENCE', 'Replace face needs one closed solid.');
      if (typeof face !== 'string' || !face.trim() || /[+\0]/.test(face)) return fail('INPUT', 'Replace face needs one exact native face name.');
      const checkSingleFace = (brep: Brep) => {
        if (brep.faces.filter(candidate => candidate.name === face).length !== 1)
          return fail('REFERENCE', 'Replace face: the selected native face is missing or ambiguous.');
      };
      if (f.sheet !== undefined) {
        if (typeof f.sheet !== 'string' || !f.sheet.trim()) return fail('INPUT', 'Replace face sheet must name an open surface sheet feature.');
        if (f.consume !== undefined && typeof f.consume !== 'boolean') return fail('INPUT', 'Replace face consume must be a boolean.');
        const sheetRef = ref(f.sheet, 'target sheet');
        if (sheetRef.result.kind !== 'solid') return fail('REFERENCE', 'Replace face sheet target must resolve to an open surface sheet.');
        const sheetParts = sheetRef.part === null ? sheetRef.result.parts : [sheetRef.result.parts[sheetRef.part]];
        if (sheetParts.length !== 1 || !sheetParts[0]) return fail('REFERENCE', 'Replace face sheet target must resolve to one open surface sheet.');
        if (f.consume === true) {
          t.consumePart(sheetRef.id, sheetRef.part ?? 0);
        }
        return () => {
          const brep = namedFaceTargetBrep(t, f.target, target[0]);
          checkSingleFace(brep);
          const sheetBrep = brepOf(sheetParts[0], `${at}_sheet`);
          if (sheetBrep.bodies.length !== 1 || sheetBrep.bodies[0].kind !== 'sheet')
            return fail('REFERENCE', 'Replace face sheet target must be an open surface sheet (kind: "sheet").');
          try { return one({ kind: 'brep', brep: replaceFaceWithSheet(brep, face, sheetBrep, { id: at }) }); }
          catch (cause) { rethrowBrepAsPartFail(cause, fail); }
        };
      }
      if ((f as { readonly consume?: unknown }).consume !== undefined) {
        return fail('INPUT', 'Replace face consume is only supported with an open surface sheet target.');
      }
      const plane = f.plane;
      const author = ref(f.target, 'target').author;
      const sweep = exactSweepFaceEditSource(author, ref);
      const firstReplacement = author?.kind === 'replace-face' && author.plane ? author : undefined;
      const replacedSweep = firstReplacement ? exactSweepFaceEditSource(ref(firstReplacement.target, 'original sweep source').author, ref) : undefined;
      const exactCylOf = (a: typeof author) => a?.kind === 'thicken' && a.mode === 'exact-cylinder' && a.surface ? {
        id: a.id, surface: cloneSurface(a.surface, 'surface'),
        thickness: dim(a.thickness, 'Thicken thickness', true), side: a.side,
      } : undefined;
      const exactCylinder = exactCylOf(author);
      const firstOffset = author?.kind === 'offset-face' ? author : undefined;
      const radialCylinder = exactCylOf(firstOffset ? ref(firstOffset.target, 'original radial source').author : undefined);
      return () => {
        const brep = namedFaceTargetBrep(t, f.target, target[0]);
        checkSingleFace(brep);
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
        } catch (cause) { rethrowBrepAsPartFail(cause, fail); }
      };
    }
    case 'delete-face': return deleteFaceOperation(f, t, { namedFaceTargetBrep, one });
    case 'transform-face': return transformFaceOperation(f, t, { namedFaceTargetBrep, one });

    case 'face-fillet': return faceFilletOperation(f, t);
    case 'blind-drill-hole': return blindDrillHoleOperation(f, t, { brepOf, boolean, bounds, clearanceAbove, clearanceAboveFrame });
    case 'hole': return holePartOperation(f, t);
    case 'translate': case 'rotate': case 'mirror': case 'scale': case 'linear-pattern': case 'linear-feature-pattern': case 'circular-feature-pattern': case 'rectangular-feature-pattern': case 'fill-feature-pattern': case 'curve-feature-pattern': case 'curve-body-pattern': case 'circular-pattern': return transformOperation(f, t, TRANSFORM_HELPERS);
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
        if (!Array.isArray(given) || !given.length || given.length > CadPartLimits.edges) fail('INPUT', `curves must list 1 to ${CadPartLimits.edges} NURBS curves`);
        curves = (given as Record<string, unknown>[]).map((c, i) => {
          if (!isRecord(c)) fail('INPUT', `curves[${i}] must be a NURBS curve { degree, knots, controlPoints, weights }`);
          const curve = makeCurve(`split_curve${i}`, c.degree as number, c.knots as number[], c.controlPoints as Point[], c.weights as number[]);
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
        curve = makeCurve('path', chosen.degree, [...chosen.knots], chosen.controlPoints.map(p => [...p] as Point), [...chosen.weights]);
      } else {
        const path = f.path as Record<string, unknown>;
        if (!isRecord(path)) fail('INPUT', 'path must be a NURBS curve { degree, knots, controlPoints, weights }');
        curve = makeCurve('path', path.degree as number, path.knots as number[], path.controlPoints as Point[], path.weights as number[]);
      }
      try { validateCurve(curve); } catch (cause) { fail('INPUT', `path: ${cause instanceof Error ? cause.message : String(cause)}`); }
      const mode = f.mode;
      if (mode !== undefined && mode !== 'exact' && mode !== 'exact-straight') fail('INPUT', 'sweep mode must be "exact" or "exact-straight" when provided');
      let guide: typeof curve | undefined;
      if (f.guide !== undefined) {
        if (mode !== 'exact') fail('CAPABILITY', '[SWEEP_GUIDE] A Sweep guide needs a fitted closed cubic rail.');
        const input = f.guide as Record<string, unknown>;
        if (!isRecord(input)) fail('INPUT', '[SWEEP_GUIDE] The guide must be a NURBS curve.');
        guide = makeCurve('guide', input.degree as number, input.knots as number[], input.controlPoints as Point[], input.weights as number[]);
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
      const corrugation = f.corrugation;
      if (corrugation !== undefined) {
        return () => {
          try {
            if (profiling) profiling.sweeps++;
            const brep = buildCorrugatedSweepSolid({ id: at, path: curve, corrugation, xAxis, yAxis });
            return one({ kind: 'brep', brep });
          } catch (cause) { if (cause instanceof RangeError || isMeshBrepError(cause)) fail('GEOMETRY', cause.message); throw cause; }
        };
      }
      return () => {
        try {
          if (profiling) profiling.sweeps++;
          const profileOrigin = sk.frame?.o;
          const smooth = trySmoothSweepSolid({ id: at, outer: sk.outer, holes: sk.holes, xAxis, yAxis, profileOrigin, path: curve, sideTags: sk.tags });
          const brep = smooth ?? sweepSolid({ id: at, outer: loopPoints(sk.outer), holes: (sk.holes ?? []).map(loopPoints), xAxis, yAxis, profileOrigin, path: curve });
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
      const target = solids(f.target, 'target');
      if (target.length !== 1) fail('REFERENCE', 'split one part at a time (name it as id/k)');
      const side = f.outputSide ?? 'both';
      if (side !== 'both' && side !== 'negative' && side !== 'positive') fail('INPUT', 'split outputSide must be both, negative or positive');
      const wantNeg = side === 'both' || side === 'negative', wantPos = side === 'both' || side === 'positive';
      const emptySolid: Solid = { kind: 'upright', solid: { kind: 'prismatic-solid', slabs: [] } };
      const toolKind = (f.toolKind ?? (f.toolSketch !== undefined ? 'sketch' : f.toolSurface !== undefined ? 'surface' : 'plane')) as 'plane' | 'sketch' | 'surface';
      if (toolKind !== 'plane' && toolKind !== 'sketch' && toolKind !== 'surface') {
        fail('INPUT', 'split toolKind must be plane, sketch, or surface');
      }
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
      if (toolKind === 'sketch') {
        if (typeof f.toolSketch !== 'string' || !f.toolSketch) {
          return fail('INPUT', 'split with toolKind "sketch" requires a toolSketch id');
        }
        const skRec = ref(f.toolSketch, 'toolSketch');
        if (skRec.result.kind !== 'sketch') {
          return fail('REFERENCE', `toolSketch: ${skRec.id} is not a sketch`);
        }
        const sk = skRec.result;
        const fr = sk.frame;
        const plane: SplitSketchPlane = fr
          ? {
              origin: [fr.o[0], fr.o[1], fr.o[2]],
              u: [fr.m[0], fr.m[3], fr.m[6]],
              v: [fr.m[1], fr.m[4], fr.m[7]],
              normal: [fr.m[2], fr.m[5], fr.m[8]],
            }
          : { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0], normal: [0, 0, 1] };
        let profile2D: SplitProfile2D;
        if (sk.open && sk.openChain?.length) {
          profile2D = { segments: sk.openChain, closed: false };
        } else if (sk.open && sk.openCurves?.length) {
          profile2D = { segments: sk.openCurves.map(curve => ({ kind: 'spline' as const, curve })), closed: false };
        } else if (sk.outer.length > 0) {
          profile2D = { segments: sk.outer, closed: !sk.open };
        } else {
          return fail('INPUT', `toolSketch ${skRec.id} has no curve or profile segments`);
        }
        const finishSplitResult = (run: () => { negative?: Brep | null; positive?: Brep | null }) => {
          try {
            const res = run();
            return wrapSplitPieces([res.negative ? { kind: 'brep', brep: res.negative } : emptySolid, res.positive ? { kind: 'brep', brep: res.positive } : emptySolid]);
          } catch (cause) { rethrowBrepAsPartFail(cause, fail); }
        };
        return () => finishSplitResult(() => splitSolidWithCurve(brepOf(target[0], `${at}_src`), profile2D, plane, { id: at, outputSide: side }));
      }
      if (toolKind === 'surface') {
        if (typeof f.toolSurface !== 'string' || !f.toolSurface) {
          return fail('INPUT', 'split with toolKind "surface" requires a toolSurface body reference');
        }
        const surfRec = ref(f.toolSurface, 'toolSurface');
        if (surfRec.result.kind !== 'solid') {
          return fail('REFERENCE', `toolSurface: ${surfRec.id} is not a surface/body feature`);
        }
        const surfParts = surfRec.part === null ? surfRec.result.parts : [surfRec.result.parts[surfRec.part]];
        if (surfParts.length !== 1 || empty(surfParts[0].solid)) {
          return fail('REFERENCE', `toolSurface: ${surfRec.id} must resolve to a single non-empty surface body`);
        }
        const surfPart = surfParts[0];
        return () => {
          const targetBrep = brepOf(target[0], `${at}_src`);
          const sheetBrep = brepOf(surfPart, `${at}_sheet`);
          try {
            const res = splitSolidWithSheet(targetBrep, sheetBrep, { id: at, outputSide: side });
            return wrapSplitPieces([res.negative ? { kind: 'brep', brep: res.negative } : emptySolid, res.positive ? { kind: 'brep', brep: res.positive } : emptySolid]);
          } catch (cause) { rethrowBrepAsPartFail(cause, fail); }
        };
      }
      const level = dim(f.at as CadPartDim, 'at');
      const normal = f.normal === undefined ? null : xyz(f.normal as CadPartPoint3, 'normal');
      if (normal && !(len(normal) > 1e-12)) fail('INPUT', 'the split normal must not be zero');
      const along = normal ? [0, 1, 2].filter(k => normal[k] !== 0) : [];
      const validateSplitPieces = (pieces: Solid[]): Solid[] => {
        if (pieces.some(empty)) fail('SELECTION', 'the split plane does not cross the target');
        for (const piece of pieces) {
          const pieceBrep = piece.kind === 'brep' ? piece.brep : brepOf({ solid: piece }, at);
          const report = checkBrepStrict(pieceBrep);
          if (!report.valid) {
            if (report.issues.some(issue => /sliver|loops cross or touch/i.test(issue)))
              fail('SELECTION', 'the split plane grazes the target without producing two valid closed solids');
            fail('GEOMETRY', `split produced an invalid solid: ${report.issues[0]}`);
          }
        }
        return pieces;
      };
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
