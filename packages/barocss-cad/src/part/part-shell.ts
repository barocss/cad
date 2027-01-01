// R5.3 (D225): the part model's shell and thicken features, moved out of part-model.ts's operation() as they were
// there. Since D361 the shell helpers (`shellOf` and the rest) live here too and reach part-model.ts's values through a
// function-level import. The dispatcher calls `shellOperation` for those kinds.
import { BrepError, buildBrep, isFacetFace, mergeBreps, nurbsOf, type AnalyticSurfaceDescriptor, type Brep, type BrepFaceInput, isLineCurve, brepEdgeMaps, flipSense, isSingleClosedSolid, senseSign, isForward, checkBrepStrict, brepInnerLoop, brepSolidBody } from '../brep/brep-core.js';
import { flipAnalyticDescriptor as flipAnalytic } from '../brep/analytic-descriptor.js';
import { buildBrokenReferenceDiagnostic, type BrokenReferenceExpectedHint } from '../brep/tnp-reference-diagnostics.js';
import { attachOperationLineage } from '../brep/brep-lineage.js';
import { normalizeBrepEdgeNames } from '../brep/freeform-surface-utils.js';
import { draftedExtrusion } from '../features/drafted-extrusion.js';
import { kernelDiagnosticOf, MESH_FACE_CONVERT_DIAGNOSTIC, makeDiagnostic } from '../core/barocss-error.js';
import { isMeshBrepError } from '../mesh/mesh-brep.js';
import { booleanPrismatic, brepFromPrismatic, prismaticExtrude, prismaticFromProfile, type PrismaticSolid } from '../features/prismatic-solid.js';
import { erodeSection } from '../features/section-offset.js';
import { booleanCurveRegions, curveTolerance, regionMoments, segReverse, type CurveRegion2, type CurveSegment2, type XY } from '../brep/curved-arrangement.js';
import { booleanAnalytic, faceGeometry } from '../brep/analytic-boolean.js';
import { circleOf } from '../brep/brep-tessellate.js';
import { facetBrepFromTriangles } from '../mesh/facet-brep.js';
import { buildProfileLoop, ExtrudedProfileLimits, type ProfileSegmentInput } from '../features/extruded-profile-solid.js';
import { revolveProfile, revolveMassProperties, type RevolveInput } from '../features/revolve.js';
import { transformBrep } from '../brep/brep-transform.js';
import { unsupportedSIInertia } from '../brep/mass-si.js';
import { withCavities } from '../brep/brep-glue.js';
import { generalShell, parsePlanarRing2D } from '../blend/general-shell.js';
import { closedLShellWallLimit } from '../features/closed-l-shell-profile.js';
import { closedBoxShellWithWalls, threeOrFourOpeningBoxShellWithWalls, twoOpeningBoxShellWithWalls, boxShellWallLimit, boxShellWithWalls } from './part-box-shell.js';
import { originalCylinderCaps, closedCylinderCaps, topOpenCylinderFloor, bottomOpenCylinderCeiling } from './part-cylinder-shell-caps.js';
import { isCanonicalCapsuleRevolve, openRevolvedCapsuleShell } from './part-capsule-shell.js';
import { shellRevolvedNurbs } from './part-revolve-nurbs-shell.js';
import { perFaceShellOperation } from './part-per-face-shell.js';
import { offsetCavity, offsetShell, retrimIsoBoxNurbsFaces, smoothOffsetBody, type OffsetCavityReport } from '../blend/offset-cavity.js';
import { regionShellWithReport } from '../blend/region-shell.js';
import { tryStackedLoftShell } from '../blend/stacked-loft-shell.js';
import { meshInnerOffset } from '../mesh/mesh-offset.js';
import { brepMassProperties, type MassProperties } from '../brep/solid-mass.js';
import { cross, dot, len, scale, sub, unit, addScaled, dotSub, clamp, dir3, neg, triCross, unitCross, sub2, dot2, lineSeg2 } from '../core/vec3.js';
import { type Point } from '../types.js';
import { thickenSheetBrep, thickenSolid, type ThickenBoundaryPlane } from '../brep/thicken-solid.js';
import { thickenSheetExact } from '../features/offset-surface-sheet.js';
import { isThickenPlanarError, thickenPlanarSolid } from '../brep/thicken-planar.js';
import { isThickenCylinderError, thickenCylinderSolid } from '../brep/thicken-cylinder.js';
import { evaluateSurface, validateSurface, makeSurface } from '../core/math.js';
import type { CadPartDim, Solid, CadPartFeature, Result, Tools, PartHelpers, Part, Finish, SweepStep } from './part-model.js';
import { CadPartError, CadPartLimits, affine, boolean, brepOf, facetTriangles, movedMass, profiling, sweepBrep } from './part-runtime.js';
import { finishEdges } from './part-finish.js';
import { checkExpected, expectOf } from './part-expect.js';
import { indexById, appendToMapArray, addToMapSet } from '../core/kernel-ssot-utils.js';

const erodeOrCapability = <T>(fn: () => T, fail: Tools['fail']): T => {
  try { return fn(); }
  catch (cause) { if (cause instanceof Error && /only straight walls/.test(cause.message)) fail('CAPABILITY', cause.message); throw cause; }
};
const IDENTITY_MATRIX_3X3 = Object.freeze([1, 0, 0, 0, 1, 0, 0, 0, 1] as const);
const MAX_SHELL_OPEN_FACES = 512;
const SKIP_OPEN_SHEET_FALLBACK_RE = /\[(?:OFFSET_FOLDS|WALL_TOO_THIN|WALL_NEAR_RADIUS|APPROX_TOLERANCE_NOT_MET|SHELL_FACE_KIND)\]/;

function visitBrepControlPoints(brep: Brep, take: (p: readonly number[]) => void): void {
  for (const v of brep.vertices) take(v.point);
  for (const e of brep.edges) for (const cp of e.curve.controlPoints) take(cp);
  for (const f of brep.faces) {
    if (f.surface.kind === 'facets') {
      const b = f.surface.bounds;
      take([b[0], b[1], b[2]]);
      take([b[3], b[4], b[5]]);
    } else {
      for (const row of f.surface.controlPoints) for (const cp of row) take(cp);
    }
  }
}

function brepControlBounds(brep: Brep): { min: Point; max: Point; scale: number } {
  const min: Point = [Infinity, Infinity, Infinity];
  const max: Point = [-Infinity, -Infinity, -Infinity];
  visitBrepControlPoints(brep, p => {
    for (let k = 0; k < 3; k++) {
      if (p[k] < min[k]) min[k] = p[k];
      if (p[k] > max[k]) max[k] = p[k];
    }
  });
  const scaleMM = Math.max(1, max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  return { min, max, scale: scaleMM };
}

/**
 * Remove `openSet` faces from a closed solid B-Rep and partition the surviving faces into
 * edge-connected sheet shells (preserving all inner hole loops and pruning orphaned topology).
 */
function extractOpenSheetComponents(body: Brep, openSet: ReadonlySet<string>, id: string): Brep[] {
  const survivors = body.faces.filter(f => !(f.name && openSet.has(f.name)));
  if (!survivors.length) return [];

  const { loops, coedges, edges } = brepEdgeMaps(body);
  const vertexById = indexById(body.vertices);
  const faceEdges = new Map<string, string[]>();
  const edgeFaces = new Map<string, string[]>();
  const survivorById = indexById(survivors);

  for (const f of survivors) {
    const eIds: string[] = [];
    for (const lid of f.loops) {
      const lp = loops.get(lid);
      if (!lp) continue;
      for (const cid of lp.coedges) {
        const ce = coedges.get(cid);
        if (!ce) continue;
        eIds.push(ce.edge);
        appendToMapArray(edgeFaces, ce.edge, f.id);
      }
    }
    faceEdges.set(f.id, eIds);
  }

  const visited = new Set<string>();
  const components: Brep[] = [];
  for (const seed of survivors) {
    if (visited.has(seed.id)) continue;
    const queue = [seed.id];
    visited.add(seed.id);
    const compFaces: Brep['faces'][number][] = [];
    while (queue.length) {
      const fid = queue.shift()!;
      compFaces.push(survivorById.get(fid)!);
      for (const eid of faceEdges.get(fid) ?? []) {
        for (const nb of edgeFaces.get(eid) ?? []) {
          if (!visited.has(nb)) {
            visited.add(nb);
            queue.push(nb);
          }
        }
      }
    }

    const usedLoops = new Set<string>(), usedCoedges = new Set<string>(), usedEdges = new Set<string>(), usedVerts = new Set<string>();
    const edgeUseCount = new Map<string, number>();
    for (const f of compFaces) for (const lid of f.loops) {
      usedLoops.add(lid);
      for (const cid of loops.get(lid)?.coedges ?? []) {
        usedCoedges.add(cid);
        const ce = coedges.get(cid);
        if (!ce) continue;
        usedEdges.add(ce.edge);
        edgeUseCount.set(ce.edge, (edgeUseCount.get(ce.edge) ?? 0) + 1);
        const e = edges.get(ce.edge);
        if (e) { usedVerts.add(e.vertices[0]); usedVerts.add(e.vertices[1]); }
      }
    }
    const closed = [...usedEdges].every(eid => edgeUseCount.get(eid) === 2);
    const shellId = `${id}_open_sh${components.length}`, bodyId = `${id}_open_bd${components.length}`;
    components.push({
      format: 'barocss-brep', version: body.version, lengthUnit: body.lengthUnit, source: { family: 'shell', id: shellId },
      bodies: [{ id: bodyId, kind: 'sheet', shells: [shellId] }],
      shells: [{ id: shellId, body: bodyId, faces: compFaces.map(f => f.id), closed }],
      faces: compFaces.map(f => ({ ...f, shell: shellId })),
      loops: [...usedLoops].map(lid => loops.get(lid)!),
      coedges: [...usedCoedges].map(cid => { const ce = coedges.get(cid)!; return ce.twin && !usedCoedges.has(ce.twin) ? { ...ce, twin: null } : ce; }),
      edges: [...usedEdges].map(eid => edges.get(eid)!),
      vertices: [...usedVerts].map(vid => vertexById.get(vid)!),
    });
  }
  return components;
}

/**
 * Fallback shell for solids whose opened faces include double-curved surfaces (sphere, torus,
 * hemisphere, dome, capsule, or partial revolved walls) that analytic slab / revolve erosion
 * cannot open directly. Removes `open` faces to form connected survivor sheet(s) and thickens
 * inward (`side: 'reverse'`), verifying strict B-Rep validity, positive enclosed volume strictly
 * smaller than the source, and bounding containment (refusing over-thick walls cleanly).
 */
function shellOpenDoubleCurvedSheet(
  body: Brep,
  t: number,
  open: readonly string[],
  at: string,
  fail: Tools['fail'],
  onInvalidWall?: () => never,
): Brep {
  const names = new Set(body.faces.map(f => f.name ?? ''));
  const expandedOpen = new Set<string>();
  for (const n of open) {
    if (names.has(n)) {
      expandedOpen.add(n);
      continue;
    }
    const prefix = `${n}#`;
    const parts = body.faces.map(f => f.name ?? '').filter(fn => fn.startsWith(prefix));
    if (parts.length > 0) {
      for (const p of parts) expandedOpen.add(p);
    } else {
      fail('SELECTION', `no face named ${n} to open; faces: ${[...names].slice(0, 12).join(', ')}`, buildBrokenReferenceDiagnostic(body, 'face', n, { featureKind: 'shell' }));
    }
  }
  const offsetFoldFail = (detail: string): never =>
    fail('GEOMETRY', `[OFFSET_FOLDS] ${detail}`, makeDiagnostic('OFFSET_FOLDS', [...open], 'Reduce Wall thickness below the tightest inward curvature radius.', t, undefined, 'mm'));
  const noHollowFail = (detail: string, hint: string, limit?: number): never =>
    fail('PARAMETER', `[SHELL_NO_HOLLOW] ${detail}`, makeDiagnostic('SHELL_NO_HOLLOW', [...open], hint, t, limit, 'mm'));
  const components = extractOpenSheetComponents(body, expandedOpen, at);
  if (!components.length) {
    fail('PARAMETER', '[SHELL_NO_HOLLOW] opening every face leaves no wall to shell; keep at least one face closed',
      makeDiagnostic('SHELL_NO_HOLLOW', [...open], 'Keep at least one face closed to form the shell wall.', open.length, Math.max(0, body.faces.length - 1), 'count'));
  }

  const origBounds = brepControlBounds(body);
  const origVol = brepMassVolumeSafe(body);
  const singlePlanarSurvivor = components.length === 1 && components[0].faces.every(f => {
    try { return faceGeometry(f, origBounds.scale).kind === 'plane'; } catch { return false; }
  });
  if (singlePlanarSurvivor) {
    let pNorm: Point | null = null;
    let samePlane = true;
    for (const f of components[0].faces) {
      const g = faceGeometry(f, origBounds.scale);
      if (g.kind !== 'plane') { samePlane = false; break; }
      const n = unit(g.n);
      if (!pNorm) pNorm = n;
      else if (dot(n, pNorm) < 1 - 1e-6) { samePlane = false; break; }
    }
    if (samePlane && pNorm) {
      let lo = Infinity, hi = -Infinity;
      visitBrepControlPoints(body, pt => {
        const s = dot(pt, pNorm!);
        if (s < lo) lo = s;
        if (s > hi) hi = s;
      });
      const span = hi - lo;
      if (Number.isFinite(span) && span > 1e-6 && t >= span - 1e-6) {
        noHollowFail(`a wall of ${t} mm leaves no hollow inside this body (available depth ${span.toFixed(3)} mm)`, `Enter Wall less than ${span.toFixed(3)} mm.`, span);
      }
    }
  }

  const boundaryPlanes: ThickenBoundaryPlane[] = [];
  const capTol = Math.max(1e-4, 1e-4 * origBounds.scale);
  for (const f of body.faces) {
    if (!expandedOpen.has(f.name ?? '')) continue;
    try {
      const g = faceGeometry(f, origBounds.scale);
      if (g.kind === 'plane') {
        const n = unit(g.n);
        if (!boundaryPlanes.some(bp => Math.abs(dot(bp.normal, n)) > 0.999 && Math.abs(dot(sub(bp.origin, g.o), n)) <= capTol)) {
          boundaryPlanes.push({ origin: g.o, normal: n, tolerance: capTol });
        }
      }
    } catch { /* non-planar open face */ }
  }

  const thickened: Brep[] = [];
  for (let i = 0; i < components.length; i++) {
    const compId = components.length === 1 ? at : `${at}_c${i}`;
    try {
      const piece = thickenSheetBrep({
        id: compId,
        brep: components[i],
        thickness: t,
        side: 'reverse',
        ...(boundaryPlanes.length ? { boundaryPlanes } : {}),
      });
      const rep = checkBrepStrict(piece);
      if (!rep.valid) {
        if (onInvalidWall) onInvalidWall();
        offsetFoldFail(`shell produced an invalid wall: ${rep.issues[0] ?? 'topology check failed'}`);
      }
      thickened.push(piece);
    } catch (cause) {
      if (cause instanceof CadPartError) throw cause;
      const msg = cause instanceof Error ? cause.message : String(cause);
      if (/\[OFFSET_FOLDS\]|folds|inverts|non-positive volume|curvature|radius/i.test(msg)) {
        offsetFoldFail(msg.replace(/^B-rep:\s*(?:CAPABILITY:\s*(?:thicken|shell):\s*)?/, '').replace(/^\[OFFSET_FOLDS\]\s*/, ''));
      }
      if (cause instanceof RangeError || isMeshBrepError(cause)) offsetFoldFail(msg);
      throw cause;
    }
  }

  const out = thickened.length === 1 ? thickened[0] : mergeBreps(thickened, { family: 'shell', id: at });
  const outBounds = brepControlBounds(out);
  const pad = Math.max(0.25, 0.05 * origBounds.scale);
  if ([0, 1, 2].some(c => outBounds.min[c] < origBounds.min[c] - pad || outBounds.max[c] > origBounds.max[c] + pad)) {
    noHollowFail(`a wall of ${t} mm extends outside this body`, 'Reduce Wall thickness so the shell stays inside the body.');
  }
  const outVol = brepMassVolumeSafe(out);
  if (!(outVol > 1e-9) || (origVol > 1e-9 && outVol >= origVol * 1.005)) {
    noHollowFail(`a wall of ${t} mm leaves no valid hollow inside this body`, 'Reduce Wall thickness below the body thickness.');
  }
  return out;
}

function brepMassVolumeSafe(brep: Brep): number {
  try {
    const v = brepMassProperties(brep, 1).volume;
    return Number.isFinite(v) ? v : 0;
  } catch {
    return 0;
  }
}

/** A shell or thicken feature's evaluation (part-model.ts's operation() for these kinds). */
export function shellOperation(f: CadPartFeature & Record<string, unknown>, t: Tools, k: PartHelpers): () => Result {
  const { dim, solids, fail, at } = t;
  const { isRecord } = k;
  const one = (s: Solid): Result => ({ kind: 'solid', parts: [{ solid: s }] });
  switch (f.kind) {
    case 'thicken': {
      const thickness = dim(f.thickness as CadPartDim, 'thickness', true), side = f.side ?? 'normal', mode = f.mode === undefined ? 'sampled' : f.mode;
      if (side !== 'normal' && side !== 'reverse' && side !== 'both') fail('INPUT', 'side must be normal, reverse or both');
      if (typeof f.target === 'string' && f.surface === undefined) {
        const picked = solids(f.target, 'target');
        if (picked.length !== 1) fail('REFERENCE', 'thicken one sheet body at a time (name it as id/k)');
        const targetBrep = brepOf(picked[0], at);
        return () => {
          try {
            const sideVal = side as 'normal' | 'reverse' | 'both';
            const exact = thickenSheetExact({ id: at, brep: targetBrep, thickness, side: sideVal });
            const brep = exact ?? thickenSheetBrep({ id: at, brep: targetBrep, thickness, side: sideVal });
            return one({ kind: 'brep', brep });
          } catch (cause) {
            const m = cause instanceof BrepError ? /CAPABILITY: thicken: (.*)$/s.exec(cause.message) : null;
            if (m) fail('CAPABILITY', m[1]);
            if (cause instanceof RangeError || isMeshBrepError(cause)) fail('GEOMETRY', cause.message);
            throw cause;
          }
        };
      }
      const g = f.surface as Record<string, unknown>;
      if (!isRecord(g)) fail('INPUT', 'surface must be a NURBS surface { degreeU, degreeV, knotsU, knotsV, controlPoints, weights }');
      if (mode !== 'sampled' && mode !== 'exact-planar' && mode !== 'exact-cylinder') fail('INPUT', 'Thicken mode must be sampled, exact-planar or exact-cylinder');
      const surface = makeSurface('surface', g.degreeU as number, g.degreeV as number, g.knotsU as number[], g.knotsV as number[], g.controlPoints as Point[][], g.weights as number[][]);
      try { validateSurface(surface); } catch (cause) { fail('INPUT', `surface: ${cause instanceof Error ? cause.message : String(cause)}`); }
      return () => {
        try {
          const request = { id: at, surface, thickness, side: side as 'normal' | 'reverse' | 'both' };
          const brep = mode === 'exact-cylinder' ? thickenCylinderSolid(request) : mode === 'exact-planar' ? thickenPlanarSolid(request) : thickenSolid(request);
          return one({ kind: 'brep', brep });
        }
        catch (cause) {
          if (isThickenPlanarError(cause)) fail('CAPABILITY', cause.message);
          if (isThickenCylinderError(cause)) fail('CAPABILITY', cause.message);
          const m = cause instanceof BrepError ? /CAPABILITY: shell: (.*)$/s.exec(cause.message) : null;
          if (m) fail('CAPABILITY', m[1]);
          if (cause instanceof RangeError || isMeshBrepError(cause)) fail('GEOMETRY', cause.message);
          throw cause;
        }
      };
    }
    case 'shell': {
      const target = solids(f.target, 'target'), thickness = dim(f.thickness as CadPartDim, 'thickness', true);
      if (thickness < 1e-6) fail('PARAMETER', `shell thickness must be at least 1e-6 mm (got ${thickness})`);
      const open = f.open === undefined ? [] : f.open as unknown;
      if (!Array.isArray(open) || open.length > MAX_SHELL_OPEN_FACES || !open.every(x => typeof x === 'string')) fail('INPUT', `open must list up to ${MAX_SHELL_OPEN_FACES} face names`);
      if (target.length !== 1) fail('REFERENCE', 'shell one part at a time (name it as id/k)');
      const names = open as string[], part = target[0], expect = expectOf(f, fail);
      const join = f.join;
      if (join !== undefined && join !== 'sharp' && join !== 'arc') fail('INPUT', 'Shell join must be sharp or arc.');
      const floorThickness = f.floorThickness, ceilingThickness = f.ceilingThickness;
      for (const [val, lbl] of [[floorThickness, 'floor'], [ceilingThickness, 'ceiling']] as const) {
        if (val !== undefined && (typeof val !== 'number' || !Number.isFinite(val) || val < ExtrudedProfileLimits.minimumLengthMM))
          fail('PARAMETER', `Shell ${lbl} thickness must be at least ${ExtrudedProfileLimits.minimumLengthMM} mm.`);
      }
      const pairedCaps = floorThickness !== undefined && ceilingThickness !== undefined;
      if (pairedCaps && names.length)
        fail('INPUT', 'Independent Shell floor and ceiling thicknesses need a closed body with no openings.');
      const capThickness = floorThickness ?? ceilingThickness, capLabel = floorThickness !== undefined ? 'floor' : 'ceiling';
      const limit = join === undefined && capThickness === undefined ? undefined : originalClosedLShellLimit(f.target, part, t);
      const cylinder = capThickness !== undefined ? originalCylinderCaps(f.target, part, t) : undefined;
      if (cylinder && join !== undefined)
        fail('CAPABILITY', 'Independent cylindrical Shell caps do not support an explicit join.');
      const [targetId, output] = f.target.split('/'), capPrefix = `${targetId}.cut.`;
      const capOpening = names.length === 1 && (names[0] === `${targetId}.top` || names[0] === `${targetId}.bottom`);
      const openingSign = names[0] === `${targetId}.bottom` ? -1 : 1;
      if (pairedCaps && limit === undefined && cylinder === undefined)
        fail('CAPABILITY', 'Independent closed Shell caps need one original zero-draft upright orthogonal L extrusion.');
      if (!pairedCaps && capThickness !== undefined && (limit === undefined && cylinder === undefined || names.length !== 1 || names[0] !== `${targetId}.${floorThickness !== undefined ? 'top' : 'bottom'}`))
        fail('CAPABILITY', `Independent Shell ${capLabel} needs one original zero-draft upright orthogonal L or literal unplaced XY solid-circle extrusion with only its exact ${floorThickness !== undefined ? 'top' : 'bottom'} cap opened.`);
      if (join !== undefined && (names.length > 0 && !capOpening || limit === undefined))
        fail('CAPABILITY', 'Explicit Shell join needs one original closed zero-draft upright orthogonal L extrusion, or its single exact original top cap or bottom cap.');
      if (capThickness !== undefined && limit !== undefined
        && (thickness < ExtrudedProfileLimits.minimumLengthMM || 2 * (limit - thickness) < ExtrudedProfileLimits.minimumLengthMM))
        fail('PARAMETER', 'The Shell side thickness leaves no supported L cavity.', makeDiagnostic('SHELL_L_NO_CAVITY', undefined, 'Choose a Wall thickness that leaves both arms open.', thickness, Math.max(0, limit - ExtrudedProfileLimits.minimumLengthMM / 2), 'mm'));
      if (limit !== undefined && thickness >= limit)
        fail('PARAMETER', `Shell join wall thickness must be less than ${limit} mm to keep both L arms and the closed height.`, makeDiagnostic('SHELL_JOIN_WALL_LIMIT', undefined, `Enter Wall less than ${limit} mm to keep the cavity open inside the L shape.`, thickness, limit, 'mm'));
      const caps = names.length && output !== undefined && t.featureKind(targetId) === 'split'
        ? names.filter(name => name.startsWith(capPrefix) && /^(?:side[0-3]|top|bottom)$/.test(name.slice(capPrefix.length))) : [];
      return () => {
        if (caps.length || expect) {
          // Inspect the chosen Split output before a base tag can open several native faces.
          const brep = caps.length ? part.brep ?? brepOf({ solid: part.solid }, targetId) : brepOf(part, at);
          for (const cap of caps) {
            const count = brep.faces.filter(face => !isFacetFace(face) && face.name?.replace(/#\d+$/, '') === cap).length;
            if (count > 1) fail('REFERENCE', `Split cap "${cap}" is ambiguous on this output (${count} native faces).`);
          }
          if (expect) checkExpected(brep, expect, false, 'shell', fail);
        }
        const isStrictOriginalL = (orig: Brep) =>
          checkBrepStrict(orig).valid && isSingleClosedSolid(orig) && orig.faces.length === 8 && new Set(orig.faces.map(face => face.name)).size === 8;
        if (floorThickness !== undefined && ceilingThickness !== undefined) {
          if (cylinder) return { kind: 'solid', parts: [closedCylinderCaps(part, cylinder, thickness, floorThickness, ceilingThickness, at, fail)] };
          const original = brepOf(part, f.target);
          const stock = part.solid.kind === 'upright' ? part.solid.solid : fail('CAPABILITY', 'Independent closed Shell caps need original upright stock.');
          if (!isStrictOriginalL(original)) fail('REFERENCE', 'Independent closed Shell caps need one strict original L prism.');
          const slab = stock.slabs[0], height = slab.z1 - slab.z0, z0 = slab.z0 + floorThickness, z1 = slab.z1 - ceilingThickness;
          if (!(height - floorThickness - ceilingThickness >= ExtrudedProfileLimits.minimumLengthMM
            && z1 - z0 >= ExtrudedProfileLimits.minimumLengthMM && z0 > slab.z0 && z1 < slab.z1))
            fail('PARAMETER', 'The Shell floor and ceiling thicknesses leave no supported cavity height.', makeDiagnostic('SHELL_CAPS_NO_CAVITY', undefined, 'Reduce Floor thickness or Ceiling thickness.', floorThickness + ceilingThickness, Math.max(0, height - ExtrudedProfileLimits.minimumLengthMM), 'mm'));
          const sharp = join === 'sharp', hollow = independentLCapHollow(stock, thickness, z0, z1, sharp, at, fail);
          const result: Part = { solid: { kind: 'upright', solid: booleanPrismatic(stock, hollow, 'difference') } };
          const brep = brepOf(result, at), report = checkBrepStrict(brep);
          if (!report.valid || brep.bodies.length !== 1 || brep.bodies[0].kind !== 'solid' || brep.bodies[0].shells.length !== 2
            || brep.shells.length !== 2 || !brep.shells.every(shell => shell.closed) || report.topology[0]?.genus !== 0
            || report.counts.faces !== (sharp ? 16 : 17) || report.counts.loops !== (sharp ? 16 : 17)
            || report.counts.coedges !== (sharp ? 72 : 78) || report.counts.edges !== (sharp ? 36 : 39) || report.counts.vertices !== (sharp ? 24 : 26)
            || !brep.coedges.every(use => !!use.pcurve) || !closedLCapCavity(brep, original, stock, z0, z1, at)
            || !lWallSupports(brep, original, stock, thickness, at, sharp))
            fail('GEOMETRY', '[SHELL_NOT_CLOSED] independent closed L caps could not retain one strict cavity and the original outer supports.');
          return { kind: 'solid', parts: [{ ...result, brep }] };
        }
        const checkOriginalCap = (orig: Brep) => {
          const cs = orig.faces.filter(face => face.name === names[0]), sp = cs[0] && faceGeometry(cs[0]);
          const st = (openingSign === 1 ? Math.max : Math.min)(...orig.vertices.map(v => v.point[2]));
          return cs.length === 1 && cs[0].loops.length === 1 && sp?.kind === 'plane' && sp.n[2] === openingSign && sp.o[2] === st;
        };
        if (capThickness !== undefined) {
          if (cylinder) return { kind: 'solid', parts: [floorThickness !== undefined
            ? topOpenCylinderFloor(part, cylinder, thickness, floorThickness, names[0], at, fail)
            : bottomOpenCylinderCeiling(part, cylinder, thickness, capThickness, names[0], at, fail)] };
          const original = brepOf(part, f.target), capName = openingSign === 1 ? 'top' : 'bottom';
          if (!isStrictOriginalL(original) || !checkOriginalCap(original))
            fail('REFERENCE', `Independent Shell ${capLabel} needs one strict original L prism and its unambiguous exact ${capName} cap.`);
          const stock = part.solid.kind === 'upright' ? part.solid.solid : fail('CAPABILITY', `Independent Shell ${capLabel} needs original upright stock.`);
          const slab = stock.slabs[0], height = slab.z1 - slab.z0;
          if (!(height - capThickness >= ExtrudedProfileLimits.minimumLengthMM))
            fail('PARAMETER', `The Shell ${capLabel} thickness leaves no cavity height.`, makeDiagnostic(floorThickness !== undefined ? 'SHELL_FLOOR_NO_CAVITY' : 'SHELL_CEILING_NO_CAVITY', [names[0]], floorThickness !== undefined ? 'Reduce Floor thickness to leave room below the opening.' : 'Reduce Ceiling thickness to leave room above the opening.', capThickness, Math.max(0, height - ExtrudedProfileLimits.minimumLengthMM), 'mm'));
          const sharp = join === 'sharp', hollow = floorThickness !== undefined && !sharp
            ? hollowOf(stock, thickness, names, at, fail, floorThickness).hollow
            : independentLCapHollow(stock, thickness, openingSign === 1 ? slab.z0 + capThickness : slab.z0 - 1,
              openingSign === 1 ? slab.z1 + 1 : slab.z1 - capThickness, sharp, at, fail);
          const result: Part = { solid: { kind: 'upright', solid: booleanPrismatic(stock, hollow, 'difference') } };
          const brep = brepOf(result, at), report = checkBrepStrict(brep);
          if (!report.valid || !isSingleClosedSolid(brep) || report.topology[0]?.genus !== 0 || report.counts.faces !== (sharp ? 15 : 16)
            || report.counts.loops !== (sharp ? 16 : 17) || report.counts.edges !== (sharp ? 36 : 39) || report.counts.vertices !== (sharp ? 24 : 26)
            || !brep.coedges.every(use => !!use.pcurve) || !singleLCapOpening(brep, original, names[0], capThickness, openingSign)
            || !lWallSupports(brep, original, stock, thickness, at, sharp)
            || !matchesOriginalPlanes(brep.faces, original.faces, false))
            fail('GEOMETRY', `[SHELL_NOT_CLOSED] independent L ${capLabel} could not retain one strict ${sharp ? 'Sharp' : 'Round'} ${capName} opening and its original outer supports.`);
          return { kind: 'solid', parts: [{ ...result, brep }] };
        }
        if (join !== undefined) {
          const original = brepOf(part, f.target);
          if (!checkBrepStrict(original).valid || original.bodies.length !== 1 || original.shells.length !== 1 || original.faces.length !== 8)
            fail('CAPABILITY', 'Explicit Shell join needs one strict original L prism.');
          if (capOpening && !checkOriginalCap(original))
            fail('REFERENCE', `Explicit Shell join needs one unambiguous original ${openingSign === 1 ? 'top' : 'bottom'} cap.`);
          try {
            const brep = generalShell(original, thickness, new Set(names), at, join), report = checkBrepStrict(brep);
            if (!report.valid || brep.bodies.length !== 1 || brep.shells.length !== (capOpening ? 1 : 2)
              || capOpening && (brep.bodies[0].kind !== 'solid' || !brep.shells[0].closed || report.topology[0]?.genus !== 0 || !singleLCapOpening(brep, original, names[0], thickness, openingSign)))
              fail('CAPABILITY', `[SHELL_NOT_CLOSED] the explicit L join did not produce one strict body with ${capOpening ? `one connected ${openingSign === 1 ? 'top' : 'bottom'} opening` : 'one cavity'}: ${report.issues[0] ?? 'unexpected topology'}`);
            return one({ kind: 'brep', brep });
          } catch (cause) {
            const message = cause instanceof BrepError ? /CAPABILITY: shell: (.*)$/s.exec(cause.message) : null;
            if (message) fail('CAPABILITY', message[1]);
            throw cause;
          }
        }
        const shelled = shellOf(part, thickness, names, at, fail, expect);
        const isEmpty = shelled.solid.kind === 'upright' ? shelled.solid.solid.slabs.length === 0 : shelled.solid.brep.bodies.length === 0;
        if (isEmpty) fail('PARAMETER', 'shell opening leaves no solid body');
        const shelledBrep = brepOf({ solid: shelled.solid }, at);
        const shelledCheck = checkBrepStrict(shelledBrep);
        if (!shelledCheck.valid) {
          const selfTouchOrSliver = shelledCheck.issues.find(issue => /self-touches|loops cross|sliver/i.test(issue));
          if (selfTouchOrSliver) {
            fail('GEOMETRY', `shell produced a non-manifold or degenerate solid: ${selfTouchOrSliver}`);
          }
        }
        return { kind: 'solid', parts: [shelled] };
      };
    }
    case 'shell-walls': {
      const target = solids(f.target, 'target'), part = target[0];
      if (target.length !== 1) return fail('REFERENCE', 'Per-face Shell needs one target body (name it as id/k).');
      if (f.open !== undefined || f.join !== undefined) {
        return perFaceShellOperation(part, f as Extract<CadPartFeature, { kind: 'shell-walls' }>, t, (tUniform, openNames, exp) => ({
          kind: 'solid',
          parts: [shellOf(part, tUniform, openNames, at, fail, exp)],
        }));
      }
      if (t.featureKind(f.target) !== 'extrude' || part.solid.kind !== 'upright')
        return fail('CAPABILITY', 'Per-face Shell needs one original upright box extrusion.');
      const { opening, secondOpening, thirdOpening, fourthOpening, walls } = f;
      if ((opening !== null && (typeof opening !== 'string' || !opening)) || !isRecord(walls))
        return fail('INPUT', 'Per-face Shell needs an opening name or an explicit closed mode and a map of wall thicknesses.');
      const extras = [secondOpening, thirdOpening, fourthOpening];
      const labels = ['two', 'three', 'four'];
      const seenOpen = new Set<string>(opening ? [opening] : []);
      for (let ei = 0; ei < extras.length; ei++) {
        const cur = extras[ei];
        if (cur === undefined) continue;
        if (opening === null || (ei > 0 && extras[ei - 1] === undefined) || typeof cur !== 'string' || !cur || seenOpen.has(cur))
          return fail('INPUT', `Per-face Shell needs ${labels[ei]} distinct original opening names${ei === 0 ? ' for two openings' : ''}.`);
        seenOpen.add(cur);
      }
      if (opening === null || secondOpening !== undefined) {
        const parent = t.ref(f.target, 'Per-face Shell stock').author;
        const sketch = parent?.kind === 'extrude' ? t.ref(parent.sketch, 'Per-face Shell sketch') : undefined;
        if (parent?.kind !== 'extrude' || (parent.draft !== undefined && parent.draft !== 0)
          || sketch?.author?.kind !== 'sketch' || sketch.author.profile !== 'rectangle'
          || sketch.result.kind !== 'sketch' || sketch.result.holes?.length || sketch.result.regions?.length) {
          const kindLabel = opening === null ? 'Closed' : thirdOpening === undefined ? 'Two-opening' : fourthOpening === undefined ? 'Three-opening' : 'Four-opening';
          return fail('CAPABILITY', `${kindLabel} per-face Shell needs one original zero-draft rectangular extrusion.`);
        }
      }
      const stock = part.solid.solid, expect = expectOf(f, fail);
      return () => {
        const original = brepOf(part, f.target);
        if (expect) {
          if (expect.size !== 6) fail('REFERENCE', 'Per-face Shell needs all six original face signatures.');
          checkExpected(original, expect, false, 'shell-walls', fail);
        }
        const { solid, brep } = opening === null ? closedBoxShellWithWalls(stock, original, walls, at, fail)
          : secondOpening === undefined ? boxShellWithWalls(stock, original, opening, walls, at, fail)
            : thirdOpening === undefined ? twoOpeningBoxShellWithWalls(stock, original, [opening, secondOpening], walls, at, fail)
              : threeOrFourOpeningBoxShellWithWalls(stock, original,
                fourthOpening === undefined ? [opening, secondOpening, thirdOpening] : [opening, secondOpening, thirdOpening, fourthOpening], walls, at, fail);
        return { kind: 'solid', parts: [{ solid: { kind: 'upright', solid }, brep }] };
      };
    }
  }
  throw new Error(`shellOperation: ${f.kind} is not one of its features`);
}

const loopEdgesSatisfyZ = (brep: Brep, loopIds: readonly string[], pred: (z: number) => boolean): boolean => {
  const { loops, coedges, edges } = brepEdgeMaps(brep);
  return loopIds.every(lid => {
    const lp = loops.get(lid);
    return !!lp && lp.coedges.every(cid => {
      const ed = edges.get(coedges.get(cid)?.edge ?? '');
      return !!ed && ed.curve.controlPoints.every(pt => pred(pt[2]));
    });
  });
};

/** An opened L has one cap annulus, an intact opposite cap, and a cavity floor/ceiling at the wall depth. */
function singleLCapOpening(brep: Brep, original: Brep, capName: string, thickness: number, sign: 1 | -1): boolean {
  const levels = [...new Set(original.vertices.map(v => v.point[2]))].sort((a, b) => a - b), [lo, hi] = levels;
  if (levels.length !== 2) return false;
  const roundoff = 128 * Number.EPSILON * Math.max(1, Math.abs(lo), Math.abs(hi), thickness);
  const horizontal = brep.faces.map(face => ({ face, support: faceGeometry(face) })).filter(item => item.support.kind === 'plane' && Math.abs(item.support.n[2]) === 1);
  const at = (z: number, s: number) => horizontal.filter(item => item.support.kind === 'plane' && item.support.n[2] === s && Math.abs(item.support.o[2] - z) <= roundoff);
  const rimStation = sign === 1 ? hi : lo, retainedStation = sign === 1 ? lo : hi;
  const rim = at(rimStation, sign), retained = at(retainedStation, -sign), cavity = at(retainedStation + sign * thickness, sign), cap = rim[0]?.face;
  if (horizontal.length !== 3 || rim.length !== 1 || retained.length !== 1 || cavity.length !== 1 || cap?.name !== capName
    || retained[0].face.loops.length !== 1 || cavity[0].face.loops.length !== 1 || cap.loops.length !== 2) return false;
  const loops = cap.loops.map(id => brep.loops.find(loop => loop.id === id));
  return loops.filter(l => l?.kind === 'outer').length === 1 && loops.filter(l => l?.kind === 'inner').length === 1
    && loopEdgesSatisfyZ(brep, cap.loops, z => Math.abs(z - rimStation) <= roundoff);
}

/** The named inner planes and optional Round chart belong to the certified original side supports. */
function lWallSupports(brep: Brep, original: Brep, stock: PrismaticSolid, thickness: number, id: string, sharp: boolean): boolean {
  const roundoff = 128 * Number.EPSILON * Math.max(1, thickness, ...original.vertices.flatMap(vertex => vertex.point.map(Math.abs)));
  for (const face of original.faces) {
    const source = faceGeometry(face);
    if (source.kind !== 'plane' || source.n[2] !== 0) continue;
    const inner = brep.faces.filter(candidate => candidate.name?.replace(/#\d+$/, '') === `${id}.in.${face.name}`)
      .map(candidate => faceGeometry(candidate)).filter(geometry => geometry.kind === 'plane');
    const plane = inner[0];
    if (inner.length !== 1 || plane?.kind !== 'plane' || !source.n.every((value, axis) => Math.abs(value + plane.n[axis]) <= roundoff)
      || Math.abs(dot(source.n, sub(plane.o, source.o)) + thickness) > roundoff) return false;
  }
  const ring = stock.slabs[0].regions[0].outer;
  const reflex = ring.filter((segment, i) => {
    const previous = ring[(i + ring.length - 1) % ring.length];
    return segment.kind === 'line' && previous.kind === 'line'
      && (previous.b[0] - previous.a[0]) * (segment.b[1] - segment.a[1]) - (previous.b[1] - previous.a[1]) * (segment.b[0] - segment.a[0]) < 0;
  });
  const cylinders = brep.faces.map(face => faceGeometry(face)).filter(geometry => geometry.kind === 'cylinder'), corner = reflex[0];
  if (sharp) return reflex.length === 1 && cylinders.length === 0 && brep.faces.every(face => faceGeometry(face).kind === 'plane');
  const cylinder = cylinders[0];
  return reflex.length === 1 && corner?.kind === 'line' && cylinders.length === 1 && cylinder?.kind === 'cylinder'
    && Math.abs(cylinder.r - thickness) <= roundoff && Math.abs(cylinder.c[0] - corner.a[0]) <= roundoff
    && Math.abs(cylinder.c[1] - corner.a[1]) <= roundoff && cylinder.out === 1
    && Math.abs(cylinder.a[2]) === 1;
}

/** A certified cardinal L retains its side inset and uses the caller's exact cavity stations. */
function independentLCapHollow(stock: PrismaticSolid, thickness: number, z0: number, z1: number, sharp: boolean, id: string, fail: Tools['fail']): PrismaticSolid {
  const slab = stock.slabs[0], ring = slab.regions[0].outer;
  const lines = ring.filter((segment): segment is Extract<CurveSegment2, { kind: 'line' }> => segment.kind === 'line');
  if (stock.slabs.length !== 1 || slab.regions.length !== 1 || slab.regions[0].holes.length || lines.length !== 6 || ring.length !== 6)
    return fail('CAPABILITY', 'Independent Shell cap needs one certified original L section.');
  let inner: CurveRegion2[];
  if (sharp) {
    const normals = lines.map(segment => [-Math.sign(segment.b[1] - segment.a[1]), Math.sign(segment.b[0] - segment.a[0])] as XY);
    if (normals.some((normal, i) => {
      const previous = normals[(i + 5) % 6];
      return Math.abs(normal[0]) + Math.abs(normal[1]) !== 1 || dot2(normal, previous) !== 0;
    })) return fail('CAPABILITY', 'Independent Sharp Shell cap needs exact orthogonal side supports.');
    const points = lines.map((segment, i): XY => {
      const normal = normals[i], previous = normals[(i + 5) % 6];
      return [segment.a[0] + thickness * (previous[0] + normal[0]), segment.a[1] + thickness * (previous[1] + normal[1])];
    });
    const outer = lines.map((segment, i): CurveSegment2 => ({ kind: 'line', a: points[i], b: points[(i + 1) % 6], tag: `${id}.in.${segment.tag ?? 'wall'}` }));
    if (points.some(point => point.some(value => !Number.isFinite(value))) || lines.some((segment, i) => {
      const a = points[i], b = points[(i + 1) % 6];
      return (b[0] - a[0]) * Math.sign(segment.b[0] - segment.a[0])
        + (b[1] - a[1]) * Math.sign(segment.b[1] - segment.a[1]) < ExtrudedProfileLimits.minimumLengthMM;
    })) return fail('PARAMETER', 'The Shell side thickness leaves no supported Sharp L cavity.', makeDiagnostic('SHELL_L_NO_CAVITY', undefined, 'Choose a Wall thickness that leaves both arms open.', thickness, undefined, 'mm'));
    inner = [{ outer, holes: [] }];
  } else inner = erodeSection(slab.regions, thickness, () => false, tag => `${id}.in.${tag ?? 'wall'}`, curveTolerance([ring]));
  const hollow = prismaticExtrude(inner.flatMap(region => [region.outer, ...region.holes]), z0, z1), cavity = hollow.slabs[0];
  if (hollow.slabs.length !== 1 || !cavity || cavity.regions.length !== 1 || cavity.regions[0].holes.length
    || cavity.regions[0].outer.length !== (sharp ? 6 : 7)
    || cavity.regions[0].outer.filter(segment => segment.kind === 'line').length !== 6
    || cavity.regions[0].outer.filter(segment => segment.kind === 'arc').length !== (sharp ? 0 : 1))
    return fail('GEOMETRY', 'Independent Shell cap could not retain one exact L cavity with its chosen corner.');
  const regions = cavity.regions;
  return { ...hollow, caps: [{ z: z0, regions, tag: `${id}.floor` }, { z: z1, regions, tag: `${id}.ceiling` }] };
}

const matchesOriginalPlanes = (candFaces: readonly Brep['faces'][number][], origFaces: readonly Brep['faces'][number][], singleLoop: boolean): boolean =>
  origFaces.every(face => {
    const m = candFaces.filter(c => c.name === face.name), old = faceGeometry(face), cur = m[0] && faceGeometry(m[0]);
    return m.length === 1 && (!singleLoop || m[0].loops.length === 1) && old.kind === 'plane' && cur?.kind === 'plane'
      && old.n.every((v, axis) => v === cur.n[axis]) && dot(old.n, sub(cur.o, old.o)) === 0;
  });

/** The eight original faces enclose one internal shell whose floor and ceiling oppose each other. */
function closedLCapCavity(brep: Brep, original: Brep, stock: PrismaticSolid, z0: number, z1: number, id: string): boolean {
  const [outer, cavity] = brep.bodies[0].shells;
  const originalNames = new Set(original.faces.map(face => face.name)), outerFaces = brep.faces.filter(face => face.shell === outer);
  const innerFaces = brep.faces.filter(face => face.shell === cavity);
  if (outer === cavity || outerFaces.length !== 8 || outerFaces.some(face => !originalNames.has(face.name))
    || innerFaces.length !== brep.faces.length - 8 || new Set(brep.faces.map(face => face.name)).size !== brep.faces.length) return false;
  if (!matchesOriginalPlanes(outerFaces, original.faces, true)) return false;
  const horizontal = brep.faces.filter(face => { const support = faceGeometry(face); return support.kind === 'plane' && Math.abs(support.n[2]) === 1; });
  const roundoff = 128 * Number.EPSILON * Math.max(1, Math.abs(z0), Math.abs(z1), ...original.vertices.flatMap(vertex => vertex.point.map(Math.abs)));
  const capAt = (name: string, shell: string, z: number, normal: number) => {
    const matches = horizontal.filter(face => face.name === name), face = matches[0], support = face && faceGeometry(face);
    return matches.length === 1 && face.shell === shell && face.loops.length === 1 && support?.kind === 'plane'
      && support.n[2] === normal && Math.abs(support.o[2] - z) <= roundoff;
  };
  const slab = stock.slabs[0];
  const originals = horizontal.filter(face => originalNames.has(face.name));
  if (horizontal.length !== 4 || originals.length !== 2
    || !originals.every(face => { const support = faceGeometry(face); return support.kind === 'plane'
      && (support.n[2] === -1 && Math.abs(support.o[2] - slab.z0) <= roundoff || support.n[2] === 1 && Math.abs(support.o[2] - slab.z1) <= roundoff); })
    || !capAt(`${id}.floor`, cavity, z0, 1) || !capAt(`${id}.ceiling`, cavity, z1, -1)) return false;
  return innerFaces.every(face => face.loops.length === 1 && loopEdgesSatisfyZ(brep, face.loops, z => z >= z0 - roundoff && z <= z1 + roundoff));
}

/** Authored ownership and the evaluated straight section must describe the same unplaced original L. */
function originalClosedLShellLimit(reference: string, part: Part, t: Tools): number | undefined {
  const owner = t.ref(reference, 'Shell join stock'), author = owner.author;
  if (author?.kind !== 'extrude' || owner.result.kind !== 'solid' || owner.result.parts.length !== 1 || owner.result.parts[0] !== part
    || (author.draft !== undefined && author.draft !== 0) || part.solid.kind !== 'upright') return undefined;
  const sketch = t.ref(author.sketch, 'Shell join sketch'), source = sketch.author;
  if (source?.kind !== 'sketch' || (source.profile !== 'polygon' && source.profile !== 'loop') || source.plane !== undefined
    || source.holes?.length || source.regions?.length || sketch.result.kind !== 'sketch' || sketch.result.frame
    || sketch.result.holes?.length || sketch.result.regions?.length) return undefined;
  const raw = source.profile === 'polygon' ? source.points : source.segments.every(s => s.kind === 'line') ? source.segments.map(s => s.start) : [];
  if (raw.some(p => p.some(v => typeof v !== 'number'))) return undefined;
  const points = raw.map(p => [p[0] as number, p[1] as number] as XY), height = t.dim(author.height, 'Shell join stock height'), from = t.dim(author.from ?? 0, 'Shell join stock from');
  const limit = closedLShellWallLimit(points, height), slabs = part.solid.solid.slabs, slab = slabs[0];
  if (limit === undefined || slabs.length !== 1 || slab.z0 !== from || slab.z1 !== from + height
    || slab.regions.length !== 1 || slab.regions[0].holes.length) return undefined;
  const outer = slab.regions[0].outer;
  const lines = outer.filter((g): g is Extract<CurveSegment2, { kind: 'line' }> => g.kind === 'line');
  if (lines.length !== outer.length || closedLShellWallLimit(lines.map(g => g.a), height) !== limit) return undefined;
  if (!lines.every((g, i) => points.some(p => p[0] === g.a[0] && p[1] === g.a[1])
    && g.b[0] === lines[(i + 1) % lines.length].a[0] && g.b[1] === lines[(i + 1) % lines.length].a[1])) return undefined;
  return limit;
}

// Shell helpers moved from part-model.ts (3b, D361).
// ---- shell -----------------------------------------------------------------------------------------------
/**
 * An upright body of one section, hollowed: the section eroded by the thickness (exact for lines and
 * arcs), extruded from the thickness above the bottom to below the top (or through an open top or
 * bottom), and taken away; open side walls let the hollow run through them.
 */
/** The shell of a part, by how it was made (its mass exact when that can be). */
export function shellOf(part: Part, t: number, open: string[], at: string, fail: Tools['fail'], expect?: ReadonlyMap<string, BrokenReferenceExpectedHint> | null): Part {
  if (profiling) profiling.shells++;
  // A mesh body (facet faces): its cavity its triangles offset in, the wall it achieves measured (R11.3, D114).
  const s = part.solid;
  if (s.kind === 'brep' && s.brep.bodies.some(b => b.kind === 'sheet')) {
    if (s.brep.faces.length && s.brep.faces.every(isFacetFace)) {
      fail('CAPABILITY', 'a mesh sheet encloses nothing to shell: thicken it instead');
    }
    fail(
      'CAPABILITY',
      '[SHELL_REQUIRES_SOLID] Shell requires a solid body, not a sheet.',
      makeDiagnostic('SHELL_REQUIRES_SOLID', undefined, 'Change Cap to Solid or use Thicken.'),
    );
  }
  if (s.kind === 'brep' && s.brep.faces.length && s.brep.faces.every(isFacetFace)) {
    if (open.length) fail('CAPABILITY', `opening a face of a mesh body (${open.join(', ')}) is not supported yet: shell it closed`, MESH_FACE_CONVERT_DIAGNOSTIC);
    const mesh = facetTriangles(s.brep);
    try {
      const r = meshInnerOffset(mesh.positions, mesh.indices, t);
      const cavity = facetBrepFromTriangles(r.positions, mesh.indices, { id: `${at}_in`, maximumTriangles: CadPartLimits.meshTriangles, groups: mesh.groups, groupName: g => `${at}.in.${mesh.names[g]}`, crease: 180 });
      return { solid: { kind: 'brep', brep: withCavities(s.brep, cavity, { family: 'shell', id: at }) }, shell: r.report };
    } catch (cause) {
      const m = cause instanceof BrepError ? /CAPABILITY: (.*)$/s.exec(cause.message) : null;
      if (m) fail('CAPABILITY', m[1]);
      if (isMeshBrepError(cause)) fail('GEOMETRY', cause.message);
      throw cause;
    }
  }
  if (part.solid.kind !== 'upright') {
    if (part.revolved) return shellRevolved(part, part.revolved, t, open, at, fail);
    if (part.swept) return shellSwept(part, part.swept, t, open, at, fail);
    // A moved copy: the original's shell, moved (a scaled copy's with the wall scaled back).
    if (!part.history && part.moved) {
      const { from, m, o } = part.moved, k = Math.cbrt(Math.abs(m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6])));
      const inner = shellOf(from, t / k, open, at, fail);
      return {
        solid: affine(inner.solid, m, o),
        ...(inner.mass ? { mass: (d: number) => movedMass(inner.mass!(d), m, o) } : {}),
        ...(inner.revolved || inner.moved ? { moved: { from: inner, m, o } } : {}),
      };
    }
  }
  const made = shellPart(part, t, open, at, fail, expect);
  return { solid: made.solid, ...(made.shellOffset ? { shellOffset: made.shellOffset } : {}) };
}

const PRISMATIC_X_AXIS: Point = [1, 0, 0];
const PRISMATIC_Y_AXIS: Point = [0, 1, 0];

const regionArea2D = (rs: readonly CurveRegion2[]): number => rs.reduce((a, r) => a + regionMoments(r)[0], 0);
const orientRing2D = (ring: readonly CurveSegment2[], wantCCW = true): CurveSegment2[] =>
  (wantCCW ? regionArea2D([{ outer: ring, holes: [] }]) < 0 : regionArea2D([{ outer: ring, holes: [] }]) > 0)
    ? [...ring].reverse().map(segReverse)
    : [...ring];

function extractOrientedCapLoops2D(
  body: Brep, capFace: Brep['faces'][number], origin: Point, e1: Point, e2: Point, u: Point, axisTol: number,
  edgeTag?: (edgeId: string) => string | undefined,
): { readonly outerRing: CurveSegment2[]; readonly orientedHoles: CurveSegment2[][]; readonly loops: Map<string, Brep['loops'][number]>; readonly coedges: Map<string, Brep['coedges'][number]> } | null {
  const proj2 = (p: Point): XY => { const d = sub(p, origin); return [dot(d, e1), dot(d, e2)]; };
  const { loops, coedges, edges } = brepEdgeMaps(body);
  const size = Math.max(1, ...body.vertices.flatMap(v => v.point.map(Math.abs)));
  let outerRing: CurveSegment2[] | null = null;
  const holeRings: CurveSegment2[][] = [];
  for (const lid of capFace.loops) {
    const lp = loops.get(lid)!;
    const uses = lp.coedges.map(cid => {
      const ce = coedges.get(cid)!, e = edges.get(ce.edge)!;
      if (!isLineCurve(e.curve)) {
        const circ = circleOf(e.curve);
        if (!circ || Math.abs(Math.abs(dot(unitCross(circ.e1, circ.e2), u)) - 1) > axisTol) return null;
      }
      return { edge: e.id, curve: e.curve, forward: isForward(ce) };
    });
    if (uses.some(x => x === null)) return null;
    const raw = parsePlanarRing2D(uses as { edge: string; curve: Brep['edges'][number]['curve']; forward: boolean }[], proj2, size, false);
    if (!raw?.length) return null;
    const segs = raw.map(s => { const t = edgeTag?.(s.tag!); return t ? { ...s, tag: t } : { ...s, tag: undefined }; });
    if (lp.kind === 'outer') outerRing = segs;
    else holeRings.push(segs);
  }
  return outerRing ? { outerRing: orientRing2D(outerRing, true), orientedHoles: holeRings.map(h => orientRing2D(h, false)), loops, coedges } : null;
}

/**
 * Exact 2D-offset prismatic shell for curved/biarc extrusions stored as general B-Reps on arbitrary
 * 3D planes (e.g. non-XY extruded ellipse, closed spline, equation curve, or thin-extruded Bezier).
 * Extracts the exact 2D cap loops perpendicular to the extrusion axis, runs fast 2D erosion (`hollowOf`),
 * subtracts the inner prism, and transforms back to the source 3D frame.
 */
type PlanarCapRec = { face: Brep['faces'][number]; n: Point; o: Point };
function findOppositeCapFrame<M>(
  planes: readonly PlanarCapRec[],
  tol: number,
  check: (lo: PlanarCapRec, hi: PlanarCapRec, axis: Point) => M | null,
): { capLo: PlanarCapRec; capHi: PlanarCapRec; u: Point; zLo: number; zHi: number; e1: Point; e2: Point; origin: Point; meta: M } | null {
  for (let i = 0; i < planes.length; i++) {
    for (let j = i + 1; j < planes.length; j++) {
      const a = planes[i], b = planes[j];
      if (dot(a.n, b.n) > -1 + 1e-6) continue;
      const za = dot(a.o, a.n), zb = dot(b.o, a.n);
      if (Math.abs(za - zb) <= tol) continue;
      const hi = za > zb ? a : b, lo = za > zb ? b : a, u = hi.n;
      const zLo = dot(lo.o, u), zHi = dot(hi.o, u);
      if (!(zHi > zLo + tol)) continue;
      const meta = check(lo, hi, u);
      if (meta === null) continue;
      const e1 = unitCross(u, Math.abs(dot(u, PRISMATIC_X_AXIS)) < 0.9 ? PRISMATIC_X_AXIS : PRISMATIC_Y_AXIS);
      return { capLo: lo, capHi: hi, u, zLo, zHi, e1, e2: cross(u, e1), origin: scale(u, zLo), meta };
    }
  }
  return null;
}

function tryPrismaticBrepShell(body: Brep, t: number, open: string[], at: string, fail: Tools['fail']): Brep | null {
  if (body.bodies.length !== 1 || body.shells.length !== 1 || !body.shells[0].closed || body.faces.length < 4) return null;
  const size = Math.max(1, ...body.vertices.flatMap(v => v.point.map(Math.abs))), tol = 1e-6 * size;
  const geoms = new Map<string, ReturnType<typeof faceGeometry>>(), planes: PlanarCapRec[] = [];
  let hasCylinder = false;
  for (const f of body.faces) {
    if (isFacetFace(f)) return null;
    let g: ReturnType<typeof faceGeometry>;
    try { g = faceGeometry(f, size); } catch { return null; }
    if (g.kind === 'plane') planes.push({ face: f, n: unit(g.n), o: g.o });
    else if (g.kind === 'cylinder') hasCylinder = true;
    else return null;
    geoms.set(f.id, g);
  }
  if (!hasCylinder || planes.length < 2) return null;
  const frame = findOppositeCapFrame(planes, tol, (lo, hi, axis) => {
    for (const f of body.faces) {
      if (f === hi.face || f === lo.face) continue;
      const g = geoms.get(f.id)!;
      if (g.kind === 'plane' ? Math.abs(dot(unit(g.n), axis)) > 1e-5 : g.kind === 'cylinder' && len(cross(unit(g.a), axis)) > 1e-5) return null;
    }
    return true;
  });
  if (!frame) return null;
  const { capLo, capHi, u, zLo, zHi, e1, e2, origin } = frame;

  const { loops, coedges } = brepEdgeMaps(body), facesOfEdge = new Map<string, Brep['faces'][number][]>();
  for (const f of body.faces) for (const lid of f.loops) for (const cid of loops.get(lid)!.coedges) appendToMapArray(facesOfEdge, coedges.get(cid)!.edge, f);
  const capLoops = extractOrientedCapLoops2D(
    body,
    capHi.face,
    origin,
    e1,
    e2,
    u,
    1e-5,
    eid => facesOfEdge.get(eid)?.find(f => f !== capHi!.face)?.name?.replace(/#\d+$/, ''),
  );
  if (!capLoops) return null;
  const { outerRing, orientedHoles } = capLoops;

  const height = zHi - zLo;
  const region: CurveRegion2 = { outer: outerRing, holes: orientedHoles };
  const prism: PrismaticSolid = {
    kind: 'prismatic-solid',
    slabs: [{ z0: 0, z1: height, regions: [region] }],
    caps: [
      { z: height, regions: [region], tag: capHi.face.name ?? `${at}.top` },
      { z: 0, regions: [region], tag: capLo.face.name ?? `${at}.bottom` },
    ],
  };

  try {
    const h = hollowOf(prism, t, open, at, fail);
    const diff = booleanPrismatic(prism, h.hollow, 'difference');
    const localBrep = brepFromPrismatic(diff, { id: at });
    const worldBrep = transformBrep(localBrep, {
      matrix: [e1[0], e2[0], u[0], e1[1], e2[1], u[1], e1[2], e2[2], u[2]],
      offset: origin,
    });
    const report = checkBrepStrict(worldBrep);
    if (!report.valid || worldBrep.bodies.length !== 1) return null;
    return worldBrep;
  } catch (cause) {
    if (cause instanceof CadPartError && (cause.code === 'CAPABILITY' || cause.code === 'SELECTION')) return null;
    throw cause;
  }
}

const flipAnalyticDescriptor = (a: AnalyticSurfaceDescriptor | undefined): AnalyticSurfaceDescriptor | undefined => a ? flipAnalytic(a) : undefined;

function ringToProfileInputs(ring: readonly CurveSegment2[]): ProfileSegmentInput[] | null {
  try { return profileOfRingImpl(ring, true); } catch { return null; }
}

/**
 * Exact 2D-offset drafted extrusion shell for uniformly drafted curved/biarc/polygonal extrusions
 * (e.g. `Ellipse -> Extrude -> Draft(3°) -> Shell(t=2)` with 193+ conical/planar wall slabs).
 * Extracts the exact 2D cap loops perpendicular to the draft pull axis, erodes the base loop by
 * `zInLo * tan(α) + t / cos(α)`, builds the exact inner drafted cavity via `draftedExtrusion`,
 * and stitches the outer body, reversed inner cavity, and planar rim cap(s) directly with zero 3D Booleans.
 */
function tryDraftedBrepShell(body: Brep, t: number, open: string[], at: string): Brep | null {
  if (body.bodies.length !== 1 || body.shells.length !== 1 || !body.shells[0].closed || body.faces.length < 4) return null;
  const size = Math.max(1, ...body.vertices.flatMap(v => v.point.map(Math.abs))), tol = 1e-6 * size;
  const planes: PlanarCapRec[] = [];
  for (const f of body.faces) {
    if (isFacetFace(f)) return null;
    try { const g = faceGeometry(f, size); if (g.kind === 'plane') planes.push({ face: f, n: unit(g.n), o: g.o }); } catch { /* non-planar */ }
  }
  if (planes.length < 2) return null;
  const faceNormalAt = (f: Brep['faces'][number], fu: number, fv: number): Point | null => {
    const S = nurbsOf(f), u0 = S.knotsU[0], u1 = S.knotsU[S.knotsU.length - 1], v0 = S.knotsV[0], v1 = S.knotsV[S.knotsV.length - 1];
    const um = u0 + fu * (u1 - u0), vm = v0 + fv * (v1 - v0);
    const raw = triCross(evaluateSurface(S, um, vm), evaluateSurface(S, Math.min(u1, um + Math.max(1e-6 * (u1 - u0), 1e-9)), vm), evaluateSurface(S, um, Math.min(v1, vm + Math.max(1e-6 * (v1 - v0), 1e-9))));
    return len(raw) > 1e-12 ? unit(scale(raw, senseSign(f.sense))) : null;
  };
  const frame = findOppositeCapFrame(planes, tol, (lo, hi, axis) => {
    let refSin: number | null = null;
    for (const f of body.faces) {
      if (f === hi.face || f === lo.face) continue;
      const S = nurbsOf(f);
      if (S.degreeU > 1 && S.degreeV > 1) return null;
      for (const fv of [0.2, 0.5, 0.8]) {
        const nf = faceNormalAt(f, 0.5, fv);
        if (!nf) return null;
        const s = dot(nf, axis);
        if (!(Math.abs(s) > 1e-4 && Math.abs(s) < 0.98) || (refSin !== null && Math.abs(s - refSin) > 2e-3)) return null;
        refSin ??= s;
      }
    }
    return refSin;
  });
  if (!frame) return null;
  const { capLo, capHi, u, zLo, zHi, e1, e2, origin, meta: sinAlpha } = frame;

  const openSet = new Set(open), capLoName = capLo.face.name ?? capLo.face.id, capHiName = capHi.face.name ?? capHi.face.id;
  if ([...openSet].some(nm => nm !== capLoName && nm !== capHiName)) return null;
  const openTop = openSet.has(capHiName), openBot = openSet.has(capLoName);
  const height = zHi - zLo, zInLo = openBot ? 0 : t, zInHi = openTop ? height : height - t;
  if (!(zInHi > zInLo + 1e-3)) return null;
  const alpha = Math.asin(sinAlpha), draftDeg = (alpha * 180) / Math.PI, dInLo = zInLo * Math.tan(alpha) + t / Math.cos(alpha);
  if (!(Math.abs(draftDeg) < 88) || !(dInLo > 1e-6)) return null;

  const capLoops = extractOrientedCapLoops2D(body, capLo.face, origin, e1, e2, u, 1e-4);
  if (!capLoops) return null;
  const { outerRing, orientedHoles, loops, coedges } = capLoops;

  let eroded: CurveRegion2[];
  try {
    eroded = erodeSection(
      [{ outer: outerRing, holes: orientedHoles }],
      dInLo,
      () => false,
      tag => `${at}.in.${tag ?? 'wall'}`,
      curveTolerance([outerRing, ...orientedHoles]),
    );
  } catch {
    return null;
  }
  if (!eroded.length) return null;

  const worldMat: [number, number, number, number, number, number, number, number, number] = [
    e1[0], e2[0], u[0],
    e1[1], e2[1], u[1],
    e1[2], e2[2], u[2],
  ];
  const innerWorldBreps: Brep[] = [];
  for (let ri = 0; ri < eroded.length; ri++) {
    const reg = eroded[ri];
    if (reg.holes.length > 0 && (openTop || openBot)) return null;
    const prof = ringToProfileInputs(reg.outer);
    if (!prof) return null;
    const holesProf: ProfileSegmentInput[][] = [];
    for (const h of reg.holes) {
      const hp = ringToProfileInputs(h);
      if (!hp) return null;
      holesProf.push(hp);
    }
    try {
      const localInner = draftedExtrusion({
        profile: prof,
        ...(holesProf.length ? { holes: holesProf } : {}),
        z0: zInLo,
        z1: zInHi,
        draft: draftDeg,
        tag: eroded.length === 1 ? `${at}.in` : `${at}.in${ri}`,
        id: `${at}_in_${ri}`,
      });
      innerWorldBreps.push(transformBrep(localInner, { matrix: worldMat, offset: origin }));
    } catch {
      return null;
    }
  }

  // Closed drafted shell: nest inner cavity(s) cleanly without modifying outer faces.
  if (!openTop && !openBot) {
    let cur = body;
    for (const inn of innerWorldBreps) {
      cur = withCavities(cur, inn, { family: 'shell', id: at });
    }
    const report = checkBrepStrict(cur);
    if (!report.valid || cur.bodies.length !== 1) return null;
    return attachOperationLineage(cur, [body], at, 'shell');
  }

  // Open-cap drafted shell: directly assemble outer faces (minus opened cap), reversed inner faces
  // (minus opened cap), and exact planar rim cap(s) with outer loop from `body` and hole loop(s) from `inner`.
  const vertices: { id: string; point: Point; tolerance?: number }[] = [];
  const edgesOut: { id: string; name?: string; curve: Brep['edges'][number]['curve']; vertices: [string, string]; tolerance?: number }[] = [];
  const pushTopo = (src: Brep, pfx: string) => {
    for (const v of src.vertices) vertices.push({ id: `${pfx}${v.id}`, point: v.point, tolerance: v.tolerance });
    for (const e of src.edges) edgesOut.push({ id: `${pfx}${e.id}`, name: e.name, curve: e.curve, vertices: [`${pfx}${e.vertices[0]}`, `${pfx}${e.vertices[1]}`], tolerance: e.tolerance });
  };
  pushTopo(body, 'o_');
  const facesOut: BrepFaceInput[] = [];
  const outerLoopUses = (f: Brep['faces'][number]) => f.loops.map((lid, li) => ({
    kind: li === 0 ? ('outer' as const) : ('inner' as const),
    uses: loops.get(lid)!.coedges.map(cid => { const ce = coedges.get(cid)!; return { edge: `o_${ce.edge}`, sense: ce.sense }; }),
  }));
  const pushOuterFace = (f: Brep['faces'][number], fallbackName?: string, extra?: { kind: 'inner'; uses: { edge: string; sense: 'forward' | 'reversed' }[] }[]) =>
    facesOut.push({ id: `o_${f.id}`, name: f.name ?? fallbackName, surface: nurbsOf(f), sense: f.sense, ...(f.analytic ? { analytic: f.analytic } : {}), loops: extra ? [...outerLoopUses(f), ...extra] : outerLoopUses(f) });

  for (const f of body.faces) if (!((openTop && f.id === capHi.face.id) || (openBot && f.id === capLo.face.id))) pushOuterFace(f);
  const topRimHoles: { kind: 'inner'; uses: { edge: string; sense: 'forward' | 'reversed' }[] }[] = [];
  const botRimHoles: { kind: 'inner'; uses: { edge: string; sense: 'forward' | 'reversed' }[] }[] = [];

  for (let ri = 0; ri < innerWorldBreps.length; ri++) {
    const inn = innerWorldBreps[ri], pfx = `i${ri}_`, iLoops = indexById(inn.loops), iCoedges = indexById(inn.coedges);
    pushTopo(inn, pfx);
    const innTop = inn.faces.find(f => f.name?.endsWith('.top')), innBot = inn.faces.find(f => f.name?.endsWith('.bottom'));
    if ((openTop && !innTop) || (openBot && !innBot)) return null;
    const revUses = (lid: string) => [...iLoops.get(lid)!.coedges].reverse().map(cid => { const ce = iCoedges.get(cid)!; return { edge: `${pfx}${ce.edge}`, sense: flipSense(ce.sense) }; });
    for (const f of inn.faces) {
      if (openTop && innTop && f.id === innTop.id) { if (f.loops.length !== 1) return null; topRimHoles.push(brepInnerLoop(revUses(f.loops[0]))); continue; }
      if (openBot && innBot && f.id === innBot.id) { if (f.loops.length !== 1) return null; botRimHoles.push(brepInnerLoop(revUses(f.loops[0]))); continue; }
      facesOut.push({ id: `${pfx}${f.id}`, name: f.name, surface: nurbsOf(f), sense: flipSense(f.sense), ...(f.analytic ? { analytic: flipAnalyticDescriptor(f.analytic) } : {}), loops: f.loops.map((lid, li) => ({ kind: li === 0 ? ('outer' as const) : ('inner' as const), uses: revUses(lid) })) });
    }
  }
  if (openTop) pushOuterFace(capHi.face, `${at}.rim.top`, topRimHoles);
  if (openBot) pushOuterFace(capLo.face, `${at}.rim.bottom`, botRimHoles);

  try {
    const built = buildBrep({
      source: { family: 'shell', id: at },
      vertices,
      edges: edgesOut,
      bodies: [brepSolidBody(`${at}_body`, [{ id: `${at}_shell`, closed: true, faces: facesOut }])],
    });
    normalizeBrepEdgeNames(built);
    const report = checkBrepStrict(built);
    if (!report.valid || built.bodies.length !== 1) return null;
    return attachOperationLineage(built, [body], at, 'shell');
  } catch {
    return null;
  }
}

/** The slab route's refusals of a face's kind or trim, which the offset route may take instead (other refusals stand). */
const OFFSET_ROUTE = /freeform faces joined to others|trimmed by a curve other than its rulings and circles|bounded by a curve that is not a line or an arc/;
/** General B-Rep shell pipeline: slab-based generalShell, then smooth offsetShell/offsetCavity, then regionShell. */
function hasNonPerpendicularPlanarOpening(body: Brep, openSet: ReadonlySet<string>): boolean {
  if (!openSet.size) return false;
  const { loops, coedges } = brepEdgeMaps(body);
  const edgeFaces = new Map<string, Brep['faces'][number][]>();
  for (const f of body.faces) {
    for (const lid of f.loops) {
      const lp = loops.get(lid);
      if (!lp) continue;
      for (const cid of lp.coedges) {
        const ce = coedges.get(cid);
        if (ce) appendToMapArray(edgeFaces, ce.edge, f);
      }
    }
  }
  const faceCenterNormal = (f: Brep['faces'][number]): Point | null => {
    try {
      const g = faceGeometry(f);
      if (g.kind === 'plane') return unit(g.n);
    } catch { /* freeform */ }
    if (f.surface.kind === 'facets') return null;
    const S = nurbsOf(f);
    const u0 = S.knotsU[0], u1 = S.knotsU[S.knotsU.length - 1];
    const v0 = S.knotsV[0], v1 = S.knotsV[S.knotsV.length - 1];
    const du = Math.max(1e-6 * (u1 - u0), 1e-9), dv = Math.max(1e-6 * (v1 - v0), 1e-9);
    for (const [fu, fv] of [[0.5, 0.05], [0.5, 0.5], [0.5, 0.95]] as const) {
      const um = u0 + fu * (u1 - u0), vm = v0 + fv * (v1 - v0);
      const raw = triCross(
        evaluateSurface(S, um, vm),
        evaluateSurface(S, Math.min(u1, um + du), vm),
        evaluateSurface(S, um, Math.min(v1, vm + dv)),
      );
      if (len(raw) > 1e-12) return unit(scale(raw, senseSign(f.sense)));
    }
    return null;
  };
  for (const fOpen of body.faces) {
    if (!fOpen.name || !openSet.has(fOpen.name)) continue;
    let nOpen: Point | null = null;
    try {
      const g = faceGeometry(fOpen);
      if (g.kind === 'plane') nOpen = unit(g.n);
    } catch { /* non-planar */ }
    if (!nOpen) continue;
    for (const lid of fOpen.loops) {
      const lp = loops.get(lid);
      if (!lp) continue;
      for (const cid of lp.coedges) {
        const ce = coedges.get(cid);
        const inc = ce ? edgeFaces.get(ce.edge) : undefined;
        if (!inc) continue;
        for (const fWall of inc) {
          if (fWall.id === fOpen.id || (fWall.name && openSet.has(fWall.name))) continue;
          const nWall = faceCenterNormal(fWall);
          if (nWall && Math.abs(dot(nWall, nOpen)) > 1e-4) return true;
        }
      }
    }
  }
  return false;
}

function shellGeneralBrep(part: Part, t: number, open: string[], at: string, fail: Tools['fail'], expect?: ReadonlyMap<string, BrokenReferenceExpectedHint> | null): { solid: Solid; shellOffset?: OffsetCavityReport } {
  const body = brepOf(part, 'target'), names = new Set(body.faces.map(f => f.name ?? ''));
  const expandedOpenList: string[] = [];
  for (const n of open) {
    if (names.has(n)) {
      if (!expandedOpenList.includes(n)) expandedOpenList.push(n);
      continue;
    }
    const prefix = `${n}#`;
    const parts = body.faces.map(f => f.name ?? '').filter(fn => fn.startsWith(prefix));
    if (parts.length > 0) {
      for (const p of parts) if (!expandedOpenList.includes(p)) expandedOpenList.push(p);
    } else {
      fail('SELECTION', `no face named ${n} to open; faces: ${[...names].slice(0, 12).join(', ')}`, buildBrokenReferenceDiagnostic(body, 'face', n, { expected: expect?.get(n), featureKind: 'shell' }));
    }
  }
  const openings = new Set(expandedOpenList);
  const limit = openings.size === 1 ? boxShellWallLimit(body, expandedOpenList[0]) : undefined;
  if (limit !== undefined && t >= limit)
    fail('PARAMETER', `a wall of ${t} mm leaves no hollow at ${expandedOpenList[0]}; use a wall less than ${limit} mm`, makeDiagnostic('SHELL_OPENING_WALL_LIMIT', [expandedOpenList[0]], `Enter Wall less than ${limit} mm to keep the selected face open.`, t, limit, 'mm'));
  if (body.faces.length > 64) {
    const prismaticBrep = tryPrismaticBrepShell(body, t, expandedOpenList, at, fail);
    if (prismaticBrep) return { solid: { kind: 'brep', brep: prismaticBrep } };
  }
  const draftedBrep = tryDraftedBrepShell(body, t, expandedOpenList, at);
  if (draftedBrep) return { solid: { kind: 'brep', brep: draftedBrep } };
  try { return { solid: { kind: 'brep', brep: generalShell(body, t, openings, at) } }; }
  catch (cause) {
    const fallbackOrFail = (err: BrepError, msg: string): { solid: Solid; shellOffset?: OffsetCavityReport } => {
      if (expandedOpenList.length && !SKIP_OPEN_SHEET_FALLBACK_RE.test(err.message)) {
        return { solid: { kind: 'brep', brep: shellOpenDoubleCurvedSheet(body, t, expandedOpenList, at, fail, () => fail('CAPABILITY', msg, kernelDiagnosticOf(err))) } };
      }
      return fail('CAPABILITY', msg, kernelDiagnosticOf(err));
    };
    const handleInner = (inner: unknown): { solid: Solid; shellOffset?: OffsetCavityReport } => {
      const pmInner = inner instanceof BrepError ? /PARAMETER:\s*(?:shell:\s*)?(.*)$/s.exec(inner.message) : null;
      if (pmInner) fail('PARAMETER', pmInner[1], kernelDiagnosticOf(inner as BrepError));
      const m = inner instanceof BrepError ? /CAPABILITY: (.*)$/s.exec(inner.message) : null;
      if (m) return fallbackOrFail(inner as BrepError, m[1]);
      throw inner;
    };
    if (cause instanceof BrepError && !/\[WALL_NEAR_RADIUS\]/.test(cause.message)) {
      const prismaticFallback = tryPrismaticBrepShell(body, t, expandedOpenList, at, fail);
      if (prismaticFallback) return { solid: { kind: 'brep', brep: prismaticFallback } };
    }
    // A closed body of freeform faces meeting smoothly (a SubD body): its cavity, its faces offset (R11.2a, D110); kept
    // faces trimmed planes and cylinders too, offset exactly, where the opening leaves no sharp edge (R11.2c-1, D112).
    if (cause instanceof BrepError && OFFSET_ROUTE.test(cause.message)) {
      const offsetBody = retrimIsoBoxNurbsFaces(body);
      if (smoothOffsetBody(offsetBody, openings)) {
        // Opened faces (R11.2b, D111): the kept faces, their offset and the wall's end at the opening's edges.
        // #6481: When an opened planar cap meets smooth tapered/lofted side walls non-perpendicularly, normal-ruled
        // offsetShell protrudes past the cap plane; solve planar-clipped stacked loft shell first so rims stay flush.
        try {
          if (expandedOpenList.length) {
            if (hasNonPerpendicularPlanarOpening(offsetBody, openings)) {
              const stacked = tryStackedLoftShell(offsetBody, t, openings, at, true);
              if (stacked) return { solid: { kind: 'brep', brep: stacked.brep }, shellOffset: stacked.report };
            }
            const built = offsetShell(offsetBody, t, openings, at, at);
            return { solid: { kind: 'brep', brep: built.shell }, shellOffset: built.report };
          }
          const built = offsetCavity(offsetBody, t, `${at}_in`, at);
          return { solid: { kind: 'brep', brep: withCavities(offsetBody, built.cavity, { family: 'shell', id: at }) }, shellOffset: built.report };
        }
        catch (inner) { return handleInner(inner); }
      }
      // Sharp edges between such faces' smooth regions and the planes that bound the body: bands and regions' slabs (R11.2c-2, D113).
      try {
        const built = regionShellWithReport(offsetBody, t, openings, at);
        return { solid: { kind: 'brep', brep: built.brep }, shellOffset: built.report };
      }
      catch (inner) { return handleInner(inner); }
    }
    const pm = cause instanceof BrepError ? /PARAMETER: shell: (.*)$/s.exec(cause.message) : null;
    if (pm) fail('PARAMETER', pm[1], kernelDiagnosticOf(cause));
    const m = cause instanceof BrepError ? /CAPABILITY: (.*)$/s.exec(cause.message) : null;
    if (m) return fallbackOrFail(cause as BrepError, m[1]);
    if (cause instanceof BrepError && /not supported yet/.test(cause.message)) {
      return fallbackOrFail(cause, cause.message.replace(/^B-rep: (analytic Boolean: )?/, ''));
    }
    throw cause;
  }
}

/** Try the general B-Rep shell pipeline as a fallback when a specialized fast-path refuses with CAPABILITY. */
function tryShellGeneral(part: Part, t: number, open: string[], at: string, fail: Tools['fail'], expect?: ReadonlyMap<string, BrokenReferenceExpectedHint> | null): { solid: Solid; shellOffset?: OffsetCavityReport } | null {
  try {
    const res = shellGeneralBrep(part, t, open, at, fail, expect);
    if (res.solid.kind === 'brep' && !checkBrepStrict(res.solid.brep).valid) return null;
    return res;
  } catch (cause) {
    if (cause instanceof CadPartError && cause.code === 'CAPABILITY') return null;
    throw cause;
  }
}

function shellPart(part: Part, t: number, open: string[], at: string, fail: Tools['fail'], expect?: ReadonlyMap<string, BrokenReferenceExpectedHint> | null): { solid: Solid; shellOffset?: OffsetCavityReport } {
  if (part.solid.kind === 'upright') {
    try {
      const h = hollowOf(part.solid.solid, t, open, at, fail);
      return { solid: { kind: 'upright', solid: booleanPrismatic(part.solid.solid, h.hollow, 'difference') } };
    } catch (cause) {
      if (cause instanceof CadPartError && (cause.code === 'CAPABILITY' || cause.code === 'SELECTION')) {
        const fallback = tryShellGeneral(part, t, open, at, fail, expect);
        if (fallback) return fallback;
      }
      throw cause;
    }
  }
  if (!part.history) return shellGeneralBrep(part, t, open, at, fail, expect);
  // A finished body: its hollow is the base's hollow with the same finishes, offset by the wall — a
  // rolling ball of radius r less the wall rounds the offset of a convex edge rounded r (sharp when r
  // is not more than the wall); an equal chamfer d on a corner of angle α becomes d + t(1 − 1/sin(α/2))/cos(α/2).
  try {
    const { base, finishes } = part.history!;
    if (base.slabs.length !== 1) fail('CAPABILITY', 'shell after finishing edges works on bodies extruded from one section yet');
    const h = hollowOf(base, t, open, at, fail);
    // Walls split in parts (a full circle's halves) keep their `#k` inside.
    const face = (n: string) => { const w = n.replace(/#\d+$/, ''); return h.sides.has(w) ? `${at}.in.${n}` : h.tops.has(n) ? `${at}.ceiling` : h.bottoms.has(n) ? `${at}.floor` : null; };
    const outer = brepOf(part, 'target'), faces = new Map(outer.faces.map(f => [f.name, f]));
    let hollow: Part = { solid: { kind: 'upright', solid: h.hollow } };
    for (const fin of finishes) {
      if (fin.radii) { hollow = varyingHollow(hollow, fin, base, face, t, open, at, fail); continue; }
      // Edges by their offset size (a chamfer's depends on each corner's angle).
      const jobs = new Map<number, string[]>();
      for (const name of fin.edges) {
        let size = fin.size - t;
        const parts = name.split('|');
        if (parts.some(n => open.includes(n))) fail('CAPABILITY', `${name} borders an open face: finish the opening's edges after the shell`);
        const mapped = parts.map(face);
        if (mapped.some(n => n === null)) fail('CAPABILITY', `${fin.id} finishes ${name}, an edge made by an earlier finish: shell before that finish`);
        if (fin.kind === 'chamfer') {
          // The corner's angle from the faces' normals there (a cap meets a wall square).
          const g = parts.map(n => { try { return faces.has(n) ? faceGeometry(faces.get(n)!) : { kind: 'other' as const }; } catch { return { kind: 'other' as const }; } });
          const alpha = g[0].kind === 'plane' && g[1].kind === 'plane' ? Math.PI - Math.acos(clamp(dot(g[0].n, g[1].n), -1, 1)) : Math.PI / 2;
          size = fin.size + t * (1 - 1 / Math.sin(alpha / 2)) / Math.cos(alpha / 2);
        }
        if (!(size > 1e-9)) continue;
        const key = Math.round(size * 1e9) / 1e9;
        jobs.set(key, [...(jobs.get(key) ?? []), (mapped as string[]).sort().join('|')]);
      }
      [...jobs].forEach(([size, edges], k) => {
        const known = new Set(brepOf(hollow, `${at}_hollow`).edges.map(e => e.name)), missing = edges.find(e => !known.has(e));
        if (missing) fail('CAPABILITY', `the wall rounds the inside corner of ${missing} already: shell inside corners finished by ${fin.id} is not supported yet`);
        hollow = { solid: finishEdges(hollow, edges, size, fin.kind, `${at}_in_${fin.id}${k ? `_${k}` : ''}`, fail) };
      });
    }
    // (Ids are identifiers; the hollow's finished faces are named `${at}.in.${finish}.…`.)
    const inner = hollow.solid.kind === 'brep' ? { kind: 'brep' as const, brep: renamed(hollow.solid.brep, `${at}_in_`, `${at}.in.`) } : hollow.solid;
    return { solid: boolean(part.solid, inner, 'difference', at) };
  } catch (cause) {
    if (cause instanceof CadPartError && (cause.code === 'CAPABILITY' || cause.code === 'SELECTION')) {
      const fallback = tryShellGeneral(part, t, open, at, fail, expect);
      if (fallback) return fallback;
    }
    throw cause;
  }
}

/**
 * The hollow rounded after a variable-radius fillet (D108): the ball's spine is the outer fillet's, its radius the outer
 * one less the wall — exact for a straight chain with its radius linear along it (two points): the radius at the hollow
 * chain's ends from the outer law. Sharp where the wall reaches the radius all along; refused where it does partway, and
 * for a curved chain or more points (their law along the hollow's chain is not the outer one's).
 */
function varyingHollow(hollow: Part, fin: Finish, base: PrismaticSolid, face: (n: string) => string | null, t: number, open: readonly string[], at: string, fail: Tools['fail']): Part {
  const radii = fin.radii!, outer = brepOf({ solid: { kind: 'upright', solid: base } }, 'base');
  const lines = fin.edges.map(name => {
    if (name.split('|').some(n => open.includes(n))) fail('CAPABILITY', `${name} borders an open face: finish the opening's edges after the shell`);
    const e = outer.edges.find(x => x.name === name || x.name === name.split('|').reverse().join('|'));
    if (!e) return fail('CAPABILITY', `${fin.id} rounds ${name}, an edge made by an earlier finish: shell before that finish`);
    if (!(isLineCurve(e.curve))) return fail('CAPABILITY', `[SHELL_VARIABLE_RADIUS] ${fin.id} varies its radius along a curved edge (${name}): its hollow's radius along the chain is not the outer one's less the wall; not supported yet`);
    return e.curve.controlPoints as Point[];
  });
  if (radii.length !== 2) fail('CAPABILITY', `[SHELL_VARIABLE_RADIUS] ${fin.id} gives ${radii.length} radii: shell after a variable radius takes two (linear along a straight chain) yet`);
  const p0 = radii[0].at, u = dir3(lines[0][1], lines[0][0]);
  for (const [a, b] of lines) if (len(cross(sub(b, a), u)) > 1e-9 * Math.max(1, len(b)) || len(cross(sub(a, p0), u)) > 1e-6 * Math.max(1, len(a))) fail('CAPABILITY', `[SHELL_VARIABLE_RADIUS] ${fin.id}'s edges do not lie on one line: shell after a variable radius takes a straight chain yet`);
  const s1 = dotSub(radii[1].at, p0, u), r = (p: Point) => radii[0].radius + (radii[1].radius - radii[0].radius) * dotSub(p, p0, u) / s1;
  const names = fin.edges.map(name => { const m = name.split('|').map(face); if (m.some(n => n === null)) fail('CAPABILITY', `${fin.id} rounds ${name}, an edge made by an earlier finish: shell before that finish`); return (m as string[]).sort().join('|'); });
  const inner = brepOf(hollow, `${at}_hollow`), ends = names.flatMap(n => { const e = inner.edges.find(x => x.name === n); if (!e) return fail('CAPABILITY', `the wall rounds the inside corner of ${n} already: shell inside corners finished by ${fin.id} is not supported yet`); return e.curve.controlPoints as Point[]; });
  const along = ends.map(p => dotSub(p, p0, u)), lo = ends[along.indexOf(Math.min(...along))], hi = ends[along.indexOf(Math.max(...along))];
  const rLo = r(lo) - t, rHi = r(hi) - t;
  if (!(rLo > 1e-9) && !(rHi > 1e-9)) return hollow;
  if (!(rLo > 1e-9) || !(rHi > 1e-9)) fail('CAPABILITY', `[SHELL_VARIABLE_RADIUS] ${fin.id}'s radius falls to the wall (${t} mm) partway along: the hollow's round would run out there; not supported yet`);
  return { solid: finishEdges(hollow, names, Math.max(rLo, rHi), 'fillet', `${at}_in_${fin.id}`, fail, undefined, [{ at: lo, radius: rLo }, { at: hi, radius: rHi }]) };
}

/** A body less hollows inside it: masses and moments subtracted (inertia via the origin; mm and g). */
function massLess(outer: MassProperties, inner: readonly MassProperties[]): MassProperties {
  const about = (p: MassProperties) => { const c = p.centroid, cc = c[0] ** 2 + c[1] ** 2 + c[2] ** 2; return p.inertia.map((row, i) => row.map((v, j) => v + p.mass * ((i === j ? cc : 0) - c[i] * c[j]))); };
  const m = outer.mass - inner.reduce((a, p) => a + p.mass, 0), V = outer.volume - inner.reduce((a, p) => a + p.volume, 0);
  const c = [0, 1, 2].map(i => (outer.mass * outer.centroid[i] - inner.reduce((a, p) => a + p.mass * p.centroid[i], 0)) / m) as Point;
  const T = about(outer); for (const p of inner) about(p).forEach((row, i) => row.forEach((v, j) => { T[i][j] -= v; }));
  const cc = c[0] ** 2 + c[1] ** 2 + c[2] ** 2;
  const I = T.map((row, i) => row.map((v, j) => v - m * ((i === j ? cc : 0) - c[i] * c[j]))) as [[number, number, number], [number, number, number], [number, number, number]];
  return { volume: V, mass: m, centroid: c, inertia: I, method: outer.method, siInertia: unsupportedSIInertia('difference') };
}
/** A ring of section segments as profile segments (each from its start, splitting full-turn arcs when requested). */
const profileOfRingImpl = (ring: readonly CurveSegment2[], splitFullArc: boolean): ProfileSegmentInput[] => {
  const out: ProfileSegmentInput[] = [];
  for (const g of ring) {
    if (g.kind === 'line') out.push({ kind: 'line', start: [g.a[0], g.a[1]] });
    else if (g.kind === 'arc') {
      const dir: 'ccw' | 'cw' = g.sweep > 0 ? 'ccw' : 'cw', pt = (a: number): XY => [g.c[0] + g.r * Math.cos(a), g.c[1] + g.r * Math.sin(a)];
      out.push({ kind: 'arc', start: pt(g.t0), center: [g.c[0], g.c[1]], direction: dir });
      if (splitFullArc && Math.abs(g.sweep) >= 2 * Math.PI - 1e-6) out.push({ kind: 'arc', start: pt(g.t0 + g.sweep * 0.5), center: [g.c[0], g.c[1]], direction: dir });
    } else throw new CadPartError('CAPABILITY', 'shell', 'a section with curves other than lines and arcs');
  }
  if (splitFullArc && !out.length) throw new CadPartError('CAPABILITY', 'shell', 'empty ring');
  return out;
};
const profileOfRing = (ring: readonly CurveSegment2[]): ProfileSegmentInput[] => profileOfRingImpl(ring, false);
/** A profile's segments as a tagged section ring (`side<i>`, as the body's faces are named), and the loop. */
type LineArc = Extract<CurveSegment2, { kind: 'line' } | { kind: 'arc' }>;
function sectionRing(profile: readonly ProfileSegmentInput[], sideTags?: readonly string[]): LineArc[] {
  const loop0 = buildProfileLoop(profile, { maximumSegments: 1024 }), built = loop0.segments;
  // (Tagged: `side[t]`, by the authored segment, as revolve names them; a circle's halves both its one tag.)
  const tagOf = (i: number) => sideTags ? `side[${sideTags[built.length > 1 ? (loop0.reversed ? built.length - 1 - i : i) : 0]}]` : `side${i}`;
  // A single circle is two halves (side0, side1), as the revolved body has it.
  const loop = built.length > 1 ? built : (() => { const a = built[0] as Extract<typeof built[number], { kind: 'arc' }>; return [{ ...a, sweep: a.sweep / 2 }, { ...a, startAngle: a.startAngle + a.sweep / 2, sweep: a.sweep / 2 }]; })();
  return loop.map((g, i): LineArc => {
    if (g.kind === 'line') return { kind: 'line', a: g.start, b: g.end, tag: tagOf(i) };
    if (g.kind === 'arc') return { kind: 'arc', c: g.center, r: g.radius, t0: g.startAngle, sweep: g.sweep, tag: tagOf(i) };
    throw new CadPartError('CAPABILITY', 'shell', 'a section with curves other than lines and arcs');
  });
}
const ringsOfRegions = (rs: readonly CurveRegion2[]) => rs.flatMap(r => [r.outer, ...r.holes]);
/** Each body of a B-rep on its own: its shells, faces, loops, coedges, edges and vertices. */
export function brepBodies(b: Brep): Brep[] {
  return b.bodies.map(body => {
    const shells = new Set(body.shells), faces = b.faces.filter(x => shells.has(x.shell)), faceIds = new Set(faces.map(x => x.id));
    const loops = b.loops.filter(l => faceIds.has(l.face)), loopIds = new Set(loops.map(l => l.id));
    const coedges = b.coedges.filter(c => loopIds.has(c.loop)), edgeIds = new Set(coedges.map(c => c.edge));
    const edges = b.edges.filter(e => edgeIds.has(e.id)), vertexIds = new Set(edges.flatMap(e => e.vertices));
    return { ...b, bodies: [body], shells: b.shells.filter(x => shells.has(x.id)), faces, loops, coedges, edges, vertices: b.vertices.filter(v => vertexIds.has(v.id)) };
  });
}
const renamed = (b: Brep, from: string, to: string) => transformBrep(b, { matrix: [...IDENTITY_MATRIX_3X3], offset: [0, 0, 0] }, n => n.split(from).join(to));
const holeRingsOf = (holes: readonly (readonly ProfileSegmentInput[])[] | undefined, holeTags?: readonly (readonly string[])[]): LineArc[][] =>
  (holes ?? []).map((h, i) => sectionRing(h, holeTags?.[i]).map(g => ({ ...g, tag: `hole${i}.${g.tag}` })));
const revolveInputsOf = (regions: readonly CurveRegion2[], prefix: string, axis: RevolveInput['axis'], angle: number, startAngle?: number): RevolveInput[] =>
  regions.map((r, k) => ({ id: `${prefix}${k}`, profile: profileOfRing(r.outer), ...(r.holes.length ? { holes: r.holes.map(profileOfRing) } : {}), axis, ...(startAngle !== undefined ? { startAngle } : {}), angle }));

/** Signed radial bounds [minRho, maxRho] and axial bounds [minH, maxH] of a 2D section ring relative to a revolve axis. */
function meridianRingBounds(
  ring: readonly CurveSegment2[],
  origin: XY,
  dir: XY,
  radial: XY,
): { minH: number; maxH: number; minRho: number; maxRho: number } {
  let minH = Infinity, maxH = -Infinity, minRho = Infinity, maxRho = -Infinity;
  const take = (px: number, py: number) => {
    const dx = px - origin[0], dy = py - origin[1];
    const h = dx * dir[0] + dy * dir[1];
    const r = dx * radial[0] + dy * radial[1];
    if (h < minH) minH = h;
    if (h > maxH) maxH = h;
    if (r < minRho) minRho = r;
    if (r > maxRho) maxRho = r;
  };
  for (let i = 0; i < ring.length; i++) {
    const g = ring[i];
    if (g.kind === 'line') {
      take(g.a[0], g.a[1]);
      take(g.b[0], g.b[1]);
    } else if (g.kind === 'arc') {
      const steps = Math.max(8, Math.ceil((Math.abs(g.sweep) / (Math.PI / 8))));
      for (let k = 0; k <= steps; k++) {
        const a = g.t0 + (g.sweep * k) / steps;
        take(g.c[0] + g.r * Math.cos(a), g.c[1] + g.r * Math.sin(a));
      }
    }
  }
  return { minH, maxH, minRho, maxRho };
}

/** Local half-slab box trimming a partial-turn revolved cavity back by perpendicular wall thickness `t` from one meridian end cap. */
function makeMeridianEndTrimBox(
  origin: Point,
  D: Point,
  R: Point,
  N: Point,
  hMin: number,
  hMax: number,
  rMax: number,
  t: number,
  outwardExtent: number,
  margin: number,
  id: string,
): Brep {
  const rh = dot(cross(D, R), N) >= 0;
  const yAxis = rh ? R : neg(R);
  const y0 = rh ? 0 : -(rMax + margin);
  const y1 = rh ? rMax + margin : 0;
  const prism = prismaticFromProfile({
    outer: [
      { kind: 'line', start: [hMin - margin, y0] },
      { kind: 'line', start: [hMax + margin, y0] },
      { kind: 'line', start: [hMax + margin, y1] },
      { kind: 'line', start: [hMin - margin, y1] },
    ],
    from: -t,
    height: t + outwardExtent,
    tag: id,
  });
  return transformBrep(brepFromPrismatic(prism, { id }), {
    matrix: [
      D[0], yAxis[0], N[0],
      D[1], yAxis[1], N[1],
      D[2], yAxis[2], N[2],
    ],
    offset: origin,
  });
}

/**
 * Off-axis partial-turn revolved body (`0 < angle < 360`, lines/arcs/holes) hollowed:
 * the meridian cross-section is eroded by `t` (pushing any opened revolved side walls outward),
 * revolved over the angular sweep (extended past opened `start`/`end` meridian caps), and trimmed
 * back by exact perpendicular planar slabs of thickness `t` at closed `start`/`end` caps.
 */
function failNoHollow(fail: Tools['fail'], t: number, where = 'inside this body', limit?: number): never {
  return fail('PARAMETER', `a wall of ${t} mm leaves no hollow ${where}`, {
    diagnosticCode: 'SHELL_NO_HOLLOW',
    measured: t,
    ...(limit !== undefined ? { limit } : {}),
    unit: 'mm',
    recoveryHint: 'Use a thinner wall: it must leave room inside the body.',
  });
}

const revolveAxisSide = (ring: readonly LineArc[], axis: RevolveInput['axis']) => {
  const [dx, dy] = axis.direction, dl = Math.hypot(dx, dy), d: XY = [dx / dl, dy / dl], A = axis.origin, nrm: XY = [-d[1], d[0]];
  const side = Math.sign(ring.reduce((acc, g) => {
    const p = g.kind === 'line' ? g.a : [g.c[0] + g.r * Math.cos(g.t0 + g.sweep / 2), g.c[1] + g.r * Math.sin(g.t0 + g.sweep / 2)];
    return acc + (p[0] - A[0]) * nrm[0] + (p[1] - A[1]) * nrm[1];
  }, 0)) || 1;
  return { d, A, nrm, side };
};

function shellPartialRevolved(part: Part, input: RevolveInput, t: number, open: string[], at: string, fail: Tools['fail']): Part | null {
  const id = input.id!;
  const ring = sectionRing(input.profile, input.sideTags);
  const holeRings = holeRingsOf(input.holes, input.holeTags);
  const tol = curveTolerance([ring, ...holeRings]);
  const { d: d0, A, nrm: s0, side: sideSign } = revolveAxisSide(ring, input.axis);
  const D2: XY = sideSign > 0 ? d0 : [-d0[0], -d0[1]], S2: XY = sideSign > 0 ? s0 : [-s0[0], -s0[1]];
  const outerBounds = meridianRingBounds(ring, A, D2, S2);
  // Axis-touching partial-turn profiles (e.g. half-capsule poles) remain on the full-turn refusal path.
  if (!(outerBounds.minRho > tol)) return null;

  const sideTags = new Set<string>([...ring, ...holeRings.flat()].map(g => g.tag!));
  const startName = `${id}.start`, endName = `${id}.end`;
  let openStart = false, openEnd = false;
  const openSideTags = new Set<string>();
  for (const n of open) {
    if (n === startName) { openStart = true; continue; }
    if (n === endName) { openEnd = true; continue; }
    const tag = n.startsWith(id + '.') ? n.slice(id.length + 1).replace(/#\d+$/, '') : '';
    if (sideTags.has(tag)) { openSideTags.add(tag); continue; }
    fail('SELECTION', `no face named ${n} to open; faces: ${[startName, endName, ...[...sideTags].map(x => `${id}.${x}`)].slice(0, 12).join(', ')}`, buildBrokenReferenceDiagnostic(brepOf(part, 'target'), 'face', n, { featureKind: 'shell' }));
  }

  const baseRegions: CurveRegion2[] = holeRings.length
    ? booleanCurveRegions([orientRing2D(ring)], holeRings.map(r => orientRing2D(r)), 'difference', tol)
    : [{ outer: orientRing2D(ring), holes: [] }];

  let inner = erodeOrCapability(() => erodeSection(baseRegions, t, tag => !!tag && openSideTags.has(tag), () => 'wall', tol, false), fail);

  // Clip eroded hollow strictly to the profile half-plane (rho >= tol) so opened inner-radius walls never cross the axis.
  if (!inner.length || regionArea2D(inner) <= tol * tol) failNoHollow(fail, t);
  if (openSideTags.size) {
    const insidePartial = booleanCurveRegions(ringsOfRegions(inner), ringsOfRegions(baseRegions), 'intersection', tol);
    if (!insidePartial.length || regionArea2D(insidePartial) <= tol * tol) failNoHollow(fail, t);
  }
  const innerAllBounds = inner.map(r => meridianRingBounds(r.outer, A, D2, S2));
  const innerMinRho = Math.min(...innerAllBounds.map(b => b.minRho));
  const innerMaxRho = Math.max(...innerAllBounds.map(b => b.maxRho));
  const innerMinH = Math.min(...innerAllBounds.map(b => b.minH));
  const innerMaxH = Math.max(...innerAllBounds.map(b => b.maxH));
  if (!(innerMinRho > tol)) {
    // Clamp inward protrusion if an opened inner wall reached or crossed the revolve axis.
    const L = 4 * Math.max(1, outerBounds.maxRho, Math.abs(outerBounds.minH), Math.abs(outerBounds.maxH));
    const at2 = (h: number, r: number): XY => [A[0] + h * D2[0] + r * S2[0], A[1] + h * D2[1] + r * S2[1]];
    const safeMin = Math.max(tol * 10, outerBounds.minRho * 0.25);
    const corners = [at2(-L, safeMin), at2(L, safeMin), at2(L, L), at2(-L, L)];
    const safePlane: CurveSegment2[] = corners.map((p, k) => (lineSeg2(p, corners[(k + 1) % 4])));
    inner = booleanCurveRegions(ringsOfRegions(inner), [orientRing2D(safePlane)], 'intersection', tol);
    if (!inner.length || regionArea2D(inner) <= tol * tol) failNoHollow(fail, t);
  }

  const theta = input.angle;
  const startDeg = input.startAngle ?? 0;
  const padDeg = Math.min(6, (360 - theta) / 3);
  const hollowStartDeg = openStart ? startDeg - padDeg : startDeg;
  const hollowEndDeg = openEnd ? startDeg + theta + padDeg : startDeg + theta;
  const hollowSweepDeg = hollowEndDeg - hollowStartDeg;

  const pieces = revolveInputsOf(inner, `${at}_in`, input.axis, hollowSweepDeg, hollowStartDeg);
  let hollow = mergeBreps(pieces.map(pc => renamed(revolveProfile(pc), `${at}_in`, `${at}.in`)), { family: 'revolve', id: `${at}_hollow` });

  // Trim closed meridian end caps back by exact perpendicular wall thickness `t`.
  if (!openStart || !openEnd) {
    const A0: Point = [A[0], A[1], 0];
    const D3: Point = [D2[0], D2[1], 0];
    const S3: Point = [S2[0], S2[1], 0];
    const Z3: Point = [0, 0, 1];
    const startPhi = (startDeg * Math.PI) / 180;
    const endPhi = ((startDeg + theta) * Math.PI) / 180;
    const margin = Math.max(2, t * 2, (outerBounds.maxRho - outerBounds.minRho) * 0.25);
    const gapDeg = 360 - theta;
    const safeMinR = clamp(innerMinRho, tol * 10, outerBounds.minRho);
    const maxSafeOut = theta > 180
      ? clamp(0.25 * safeMinR * Math.sin((Math.min(85, gapDeg) * Math.PI) / 180), tol * 100, t + 1)
      : t + 1;
    const hMin = Math.min(outerBounds.minH, innerMinH);
    const hMax = Math.max(outerBounds.maxH, innerMaxH);
    const rMax = Math.max(outerBounds.maxRho, innerMaxRho);
    if (!openStart) {
      const R_start = addScaled(scale(S3, Math.cos(startPhi)), Z3, Math.sin(startPhi));
      const N_start = neg(addScaled(scale(S3, -Math.sin(startPhi)), Z3, Math.cos(startPhi)));
      const trimStart = makeMeridianEndTrimBox(A0, D3, R_start, N_start, hMin, hMax, rMax, t, maxSafeOut, margin, `${at}_trim_s`);
      hollow = booleanAnalytic(hollow, trimStart, 'difference', { id: `${at}_hs` });
    }
    if (!openEnd && hollow.bodies.length) {
      const R_end = addScaled(scale(S3, Math.cos(endPhi)), Z3, Math.sin(endPhi));
      const N_end = addScaled(scale(S3, -Math.sin(endPhi)), Z3, Math.cos(endPhi));
      const trimEnd = makeMeridianEndTrimBox(A0, D3, R_end, N_end, hMin, hMax, rMax, t, maxSafeOut, margin, `${at}_trim_e`);
      hollow = booleanAnalytic(hollow, trimEnd, 'difference', { id: `${at}_he` });
    }
    if (!hollow.bodies.length) failNoHollow(fail, t);
  }

  if (open.length === 0) {
    return { solid: { kind: 'brep', brep: withCavities(brepOf(part, 'target'), hollow, { family: 'shell', id: at }) } };
  }
  const solid: Solid = boolean(part.solid, { kind: 'brep', brep: hollow }, 'difference', at);
  if (openStart && openEnd && openSideTags.size === 0) {
    const insidePieces = revolveInputsOf(inner, `${at}_m`, input.axis, theta, startDeg);
    return { solid, mass: d => massLess(revolveMassProperties(input, d), insidePieces.map(pc => revolveMassProperties(pc, d))) };
  }
  return { solid };
}

/**
 * A body turned a full turn, hollowed: every point's nearest wall lies in its own meridian plane, so
 * the hollow is the meridian section (with its mirror across the axis) eroded, turned again — exact,
 * its mass the body's less the hollow's part inside it (also turned: closed form).
 */
function shellRevolved(part: Part, input: RevolveInput, t: number, open: string[], at: string, fail: Tools['fail']): Part {
  const tryOpenSheetFallback = (onInvalidWall?: () => never): Part => ({
    solid: { kind: 'brep', brep: shellOpenDoubleCurvedSheet(brepOf(part, 'target'), t, open, at, fail, onInvalidWall) },
  });
  const capOrFallback = (msg: string, allowFallback = open.length > 0): Part =>
    allowFallback ? tryOpenSheetFallback(() => fail('CAPABILITY', msg)) : fail('CAPABILITY', msg);
  if (input.angle !== 360) {
    if (input.profile.every(seg => seg.kind === 'line')) {
      const fallback = tryShellGeneral(part, t, open, at, fail);
      if (fallback) return { solid: fallback.solid, ...(fallback.shellOffset ? { shellOffset: fallback.shellOffset } : {}) };
    }
    const partial = shellPartialRevolved(part, input, t, open, at, fail);
    if (partial) return partial;
    return capOrFallback('shell works on bodies turned a full turn yet (this one stops at its start and end faces)');
  }
  const capsule = openRevolvedCapsuleShell(input, t, open, at, fail);
  if (capsule) return capsule;
  if (input.profile.some(seg => seg.kind === 'nurbs')) {
    const nurbsShelled = shellRevolvedNurbs(part, input, t, open, at, fail);
    if (nurbsShelled) return nurbsShelled;
    return capOrFallback('a section with curves other than lines and arcs');
  }
  const canonicalCapsule = isCanonicalCapsuleRevolve(input);
  const hasNonLineArc = input.profile.some(seg => seg.kind !== 'line' && seg.kind !== 'arc')
    || (input.holes ?? []).some(h => h.some(seg => seg.kind !== 'line' && seg.kind !== 'arc'));
  if (hasNonLineArc) return capOrFallback('a section with curves other than lines and arcs');
  const id = input.id!, ring = sectionRing(input.profile, input.sideTags), tags = new Set(ring.map(g => g.tag!)), tol = curveTolerance([ring]);
  const chartHalves = new Map<string, Set<string>>();
  const openTags = new Set(open.map(n => {
    const raw = n.startsWith(id + '.') ? n.slice(id.length + 1) : '';
    const m = /^(.*)#(\d+)$/.exec(raw);
    const tag = m ? m[1] : raw;
    if (!tags.has(tag)) fail('SELECTION', `no face named ${n} to open; faces: ${[...tags].map(x => `${id}.${x}`).slice(0, 12).join(', ')}`);
    addToMapSet(chartHalves, tag, m ? `#${m[2]}` : '*');
    return tag;
  }));
  for (const [tag, set] of chartHalves) {
    if (!set.has('*') && !(set.size === 2 && set.has('#1') && set.has('#2'))) {
      return capOrFallback(`only whole turned walls can be left open (${id}.${tag})`, !canonicalCapsule);
    }
  }
  // The axis, its side the profile is on, and the mirror across it.
  const { d, A, nrm, side } = revolveAxisSide(ring, input.axis);
  const refl = (p: readonly number[]): XY => { const v = sub2(p, A), u = dot2(v, d); return [A[0] + 2 * u * d[0] - v[0], A[1] + 2 * u * d[1] - v[1]]; };
  const phi = Math.atan2(d[1], d[0]);
  const mirrorOf = (r: readonly LineArc[]): LineArc[] => [...r].reverse().map((g): LineArc => g.kind === 'line' ? { kind: 'line', a: refl(g.b), b: refl(g.a), tag: g.tag } : { kind: 'arc', c: refl(g.c), r: g.r, t0: 2 * phi - g.t0 - g.sweep, sweep: g.sweep, tag: g.tag });
  const mirror = mirrorOf(ring);
  let whole = booleanCurveRegions([ring], [mirror], 'union', tol);
  const holeRings = holeRingsOf(input.holes, input.holeTags);
  if (holeRings.length) whole = booleanCurveRegions(ringsOfRegions(whole), [...holeRings, ...holeRings.map(mirrorOf)], 'difference', tol);
  let inner: CurveRegion2[] = [];
  try { inner = erodeSection(whole, t, tag => !!tag && openTags.has(tag), () => 'wall', tol, false); }
  catch (cause) {
    if (cause instanceof Error && /only straight walls/.test(cause.message)) {
      return capOrFallback(cause.message, open.length > 0 && !canonicalCapsule);
    }
    throw cause;
  }
  // The profile's half of it.
  const L = 4 * Math.max(1, ...ring.flatMap(g => g.kind === 'line' ? [...g.a, ...g.b].map(Math.abs) : [Math.abs(g.c[0]) + g.r, Math.abs(g.c[1]) + g.r]), Math.abs(A[0]), Math.abs(A[1]));
  const at2 = (u: number, w: number): XY => [A[0] + u * d[0] + w * side * nrm[0], A[1] + u * d[1] + w * side * nrm[1]];
  const corners = [at2(-L, 0), at2(L, 0), at2(L, L), at2(-L, L)], halfPlane: CurveSegment2[] = corners.map((p, k) => (lineSeg2(p, corners[(k + 1) % 4])));
  const half = booleanCurveRegions(ringsOfRegions(inner), [orientRing2D(halfPlane)], 'intersection', tol);
  if (!half.length || regionArea2D(half) <= tol * tol) failNoHollow(fail, t);
  const baseProfileRings = holeRings.length ? [orientRing2D(ring), ...holeRings.map(h => orientRing2D(h, false))] : [orientRing2D(ring)];
  const insideRegions = booleanCurveRegions(ringsOfRegions(half), baseProfileRings, 'intersection', tol);
  if (!insideRegions.length || regionArea2D(insideRegions) <= tol * tol) failNoHollow(fail, t);
  const pieces = revolveInputsOf(half, `${at}_in`, input.axis, 360);
  const hollow = mergeBreps(pieces.map(pc => renamed(revolveProfile(pc), `${at}_in`, `${at}.in`)), { family: 'revolve', id: `${at}_hollow` });
  const inside = revolveInputsOf(insideRegions, `${at}_m`, input.axis, 360);
  // Nothing opened: the hollow lies inside, apart from the walls — a cavity, no Boolean needed.
  const solid: Solid = openTags.size ? boolean(part.solid, { kind: 'brep', brep: hollow }, 'difference', at) : { kind: 'brep', brep: withCavities(brepOf(part, 'target'), hollow, { family: 'shell', id: at }) };
  return { solid, mass: d => massLess(revolveMassProperties(input, d), inside.map(pc => revolveMassProperties(pc, d))) };
}

/**
 * A swept body hollowed: its walls' normals lie in the path's cross-sections, so the hollow is the
 * section eroded, swept along the same path (through the same point) — run out past an open end,
 * started a wall's thickness into a closed one (on a straight run); exact, mass included.
 */
function shellSwept(part: Part, swept: NonNullable<Part['swept']>, t: number, open: string[], at: string, fail: Tools['fail']): Part {
  const tryFallback = () => {
    const fb = tryShellGeneral(part, t, open, at, fail);
    return fb ? { solid: fb.solid, ...(fb.shellOffset ? { shellOffset: fb.shellOffset } : {}) } : null;
  };
  const steps = [...swept.steps], last = steps.length - 1, brep = brepOf(part, 'target');
  const names = new Set(brep.faces.map(f => f.name ?? '')), startName = [...names].find(n => /\.s0\.(bottom|start)$/.test(n)), endName = [...names].find(n => new RegExp(`\\.s${last}\\.(top|end)$`).test(n));
  for (const n of open) if (n !== startName && n !== endName) {
    if (names.has(n)) {
      const fb = tryFallback();
      if (fb) return fb;
      fail('CAPABILITY', `only a swept body's end faces can be opened yet (${startName}, ${endName})`);
    }
    fail('SELECTION', `no face named ${n} to open; faces: ${[startName, endName].join(', ')}`, buildBrokenReferenceDiagnostic(brep, 'face', n, { featureKind: 'shell' }));
  }
  // Purely straight planar sweeps with polygonal holes prefer sharp mitered planar offsets via generalShell when available.
  if (swept.holes?.length && steps.every(s => s.kind === 'straight')
      && swept.profile.every(g => g.kind === 'line')
      && swept.holes.every(h => h.every(g => g.kind === 'line'))) {
    const fb = tryFallback();
    if (fb) return fb;
  }
  const openStart = !!startName && open.includes(startName), openEnd = !!endName && open.includes(endName);
  const ring = sectionRing(swept.profile, swept.sideTags);
  const holeRings = holeRingsOf(swept.holes, swept.holeTags);
  const tol = curveTolerance([ring, ...holeRings]), centre = buildProfileLoop(swept.profile, { maximumSegments: 1024 }).centroid;
  const sectionRegions: CurveRegion2[] = holeRings.length
    ? booleanCurveRegions([ring], holeRings, 'difference', tol)
    : [{ outer: ring, holes: [] }];
  const inner = erodeOrCapability(() => erodeSection(sectionRegions, t, () => false, () => 'wall', tol), fail);
  if (!inner.length || regionArea2D(inner) <= tol * tol) failNoHollow(fail, t, 'inside this section');
  // Its ends: a closed end on a straight run starts the hollow a wall into it.
  const trim = (k: number) => { const st = steps[k]; if (st.kind !== 'straight' || !(st.length > t)) fail('CAPABILITY', 'a closed end of a swept body must be a straight run longer than the wall yet (open it, or start with a run)'); return st.length - t; };
  const inside = steps.map(s => ({ ...s }));
  let lift = 0;
  if (!openStart) { inside[0] = { kind: 'straight', length: trim(0) }; lift = t; }
  if (!openEnd) { const k = last; const base = inside[k] as SweepStep; if (k === 0 && !openStart) { if (!(base.kind === 'straight' && base.length > t)) fail('CAPABILITY', 'the run is too short for both closed ends'); inside[0] = { kind: 'straight', length: (base as { length: number }).length - t }; } else inside[k] = { kind: 'straight', length: trim(k) }; }
  const run = 1 + t, path: SweepStep[] = [...(openStart ? [{ kind: 'straight' as const, length: run }] : []), ...inside, ...(openEnd ? [{ kind: 'straight' as const, length: run }] : [])];
  const shift = openStart ? -run : lift;
  const hollowPieces = inner.map((r, k) => {
    const suffix = inner.length === 1 ? '' : `${k}`;
    const tag = `${at}_in${suffix}`;
    const holes = r.holes.length ? r.holes.map(profileOfRing) : undefined;
    const made = sweepBrep(profileOfRing(r.outer), path, tag, fail, centre, undefined, holes);
    return transformBrep(renamed(made.brep, tag, `${at}.in${suffix}`), { matrix: [...IDENTITY_MATRIX_3X3], offset: [0, 0, shift] });
  });
  const hollow = hollowPieces.length === 1 ? hollowPieces[0] : mergeBreps(hollowPieces, { family: 'sweep', id: `${at}_hollow` });
  const withins = inner.map((r, k) => {
    const holes = r.holes.length ? r.holes.map(profileOfRing) : undefined;
    return sweepBrep(profileOfRing(r.outer), inside, `${at}_m${k}`, fail, centre, undefined, holes);
  });
  const solid: Solid = openStart || openEnd ? boolean(part.solid, { kind: 'brep', brep: hollow }, 'difference', at) : { kind: 'brep', brep: withCavities(brep, hollow, { family: 'shell', id: at }) };
  return {
    solid,
    mass: d => massLess(part.mass!(d), withins.map(w => movedMass(w.mass(d), IDENTITY_MATRIX_3X3, [0, 0, lift]))),
  };
}

/**
 * The hollow of an upright body (one section, or sections stacked): a point is hollow when it is at
 * least the wall from every wall at its height and at the heights within the wall above and below it
 * — the section at z is the intersection of the sections over [z − t, z + t], eroded (exact for lines
 * and arcs); offset walls and ledges meet sharply, as offset faces do. It runs on through open faces.
 */
function hollowOf(solid: PrismaticSolid, t: number, open: string[], at: string, fail: Tools['fail'], floorThickness?: number): { hollow: PrismaticSolid; sides: Set<string>; tops: Set<string>; bottoms: Set<string> } {
  const slabs = [...solid.slabs].sort((a, b) => a.z0 - b.z0), rings = slabs.flatMap(s => s.regions.flatMap(r => [r.outer, ...r.holes])), tol = curveTolerance(rings);
  for (let k = 1; k < slabs.length; k++) if (slabs[k].z0 > slabs[k - 1].z1 + tol) fail('CAPABILITY', 'shell works on one body at a time (this one has pieces apart along its height)');
  const zmin = slabs[0].z0, zmax = slabs[slabs.length - 1].z1;
  const sides = new Set(rings.flatMap(r => r.map(g => g.tag).filter((x): x is string => !!x)));
  const capAt = (z: number) => (solid.caps ?? []).filter(c => Math.abs(c.z - z) <= tol).map(c => c.tag);
  const tops = new Set(capAt(zmax)), bottoms = new Set(capAt(zmin)), ledges = new Set((solid.caps ?? []).map(c => c.tag).filter(x => !tops.has(x) && !bottoms.has(x)));
  for (const name of open) {
    if (ledges.has(name)) fail('CAPABILITY', `${name} is a step between sections: only the top, the bottom and sides can be opened yet`);
    if (!sides.has(name) && !tops.has(name) && !bottoms.has(name)) fail('SELECTION', `no face named ${name} to open; faces: ${[...tops, ...bottoms, ...sides].slice(0, 12).join(', ')}`);
  }
  const openTop = open.some(n => tops.has(n)), openBottom = open.some(n => bottoms.has(n)), openSides = new Set(open.filter(n => sides.has(n)));
  const openPad = Math.min(1, Math.max(tol * 10, t * 0.5));
  const lo = openBottom ? zmin - openPad : zmin + (floorThickness ?? t), hi = openTop ? zmax + openPad : zmax - t;
  if (!(hi > lo + tol)) failNoHollow(fail, t, 'between the top and the bottom', openTop || openBottom ? zmax - zmin : (zmax - zmin) / 2);
  // Heights where the window [z − t, z + t] takes in another section.
  const cuts = [...new Set([lo, hi, ...slabs.slice(1).flatMap(s => [s.z0 - t, s.z0 + t])].filter(z => z >= lo - tol && z <= hi + tol))].sort((a, b) => a - b);
  const pieces: { z0: number; z1: number; regions: CurveRegion2[] }[] = [];
  for (let k = 0; k + 1 < cuts.length; k++) {
    const z0 = cuts[k], z1 = cuts[k + 1]; if (z1 - z0 <= tol) continue;
    const m = (z0 + z1) / 2, inWindow = slabs.filter(s => s.z0 < m + t - tol && s.z1 > m - t + tol);
    if (!inWindow.length) continue;
    let section: CurveRegion2[] = inWindow[0].regions as CurveRegion2[];
    for (const s of inWindow.slice(1)) section = booleanCurveRegions(ringsOfRegions(section), ringsOfRegions(s.regions), 'intersection', tol);
    let inner = erodeOrCapability(() => section.length ? erodeSection(section, t, tag => !!tag && openSides.has(tag), tag => `${at}.in.${tag ?? 'wall'}`, tol) : [], fail);
    if (inner.length && openSides.size) {
      const insideSection = booleanCurveRegions(ringsOfRegions(inner), ringsOfRegions(section), 'intersection', tol);
      if (!insideSection.length || regionArea2D(insideSection) <= tol * tol) inner = [];
    }
    if (inner.length) pieces.push({ z0, z1, regions: inner });
  }
  if (!pieces.length) failNoHollow(fail, t);
  let hollow = prismaticExtrude(ringsOfRegions(pieces[0].regions), pieces[0].z0, pieces[0].z1);
  for (const p of pieces.slice(1)) hollow = booleanPrismatic(hollow, prismaticExtrude(ringsOfRegions(p.regions), p.z0, p.z1), 'union');
  // Its floor and ceiling, and the steps between (the offset ledges), are named after the shell.
  const levels = [...new Set(hollow.slabs.flatMap(s => [s.z0, s.z1]))].sort((a, b) => a - b), all = pieces.flatMap(p => p.regions);
  const caps = levels.map((z, k) => ({ z, regions: all, tag: k === 0 ? `${at}.floor` : k === levels.length - 1 ? `${at}.ceiling` : `${at}.step${k}` }));
  return { hollow: { ...hollow, caps }, sides, tops, bottoms };
}
