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
import { generalShell } from '../blend/general-shell.js';
import { closedLShellWallLimit } from '../features/closed-l-shell-profile.js';
import { closedBoxShellWithWalls, threeOrFourOpeningBoxShellWithWalls, twoOpeningBoxShellWithWalls, boxShellWallLimit, boxShellWithWalls } from './part-box-shell.js';
import { originalCylinderCaps, closedCylinderCaps, topOpenCylinderFloor, bottomOpenCylinderCeiling } from './part-cylinder-shell-caps.js';
import { isCanonicalCapsuleRevolve, openRevolvedCapsuleShell } from './part-capsule-shell.js';
import { perFaceShellOperation } from './part-per-face-shell.js';
import { offsetCavity, offsetShell, smoothOffsetBody, type OffsetCavityReport } from '../blend/offset-cavity.js';
import { regionShellWithReport } from '../blend/region-shell.js';
import { meshInnerOffset } from '../mesh/mesh-offset.js';
import { brepMassProperties, type MassProperties } from '../brep/solid-mass.js';
import { cross, dot, len, scale, sub, unit, addScaled, dotSub, clamp, dir3, neg, triCross, unitCross, sub2, dot2, lineSeg2 } from '../core/vec3.js';
import { type Point } from '../types.js';
import { thickenSheetBrep, thickenSolid } from '../brep/thicken-solid.js';
import { thickenSheetExact } from '../features/offset-surface-sheet.js';
import { isThickenPlanarError, thickenPlanarSolid } from '../brep/thicken-planar.js';
import { isThickenCylinderError, thickenCylinderSolid } from '../brep/thicken-cylinder.js';
import { curveDomain, evaluateCurve, evaluateSurface, validateSurface, makeSurface } from '../core/math.js';
import type { CadPartDim, Solid, CadPartFeature, Result, Tools, PartHelpers, Part, Finish, SweepStep } from './part-model.js';
import { CadPartError, CadPartLimits, affine, boolean, brepOf, facetTriangles, movedMass, profiling, sweepBrep } from './part-runtime.js';
import { finishEdges } from './part-finish.js';
import { checkExpected, expectOf } from './part-expect.js';
import { indexById, appendToMapArray, addToMapSet } from '../core/kernel-ssot-utils.js';

const IDENTITY_MATRIX_3X3 = Object.freeze([1, 0, 0, 0, 1, 0, 0, 0, 1] as const);
const MAX_SHELL_OPEN_FACES = 512;
const SKIP_OPEN_SHEET_FALLBACK_RE = /\[(?:OFFSET_FOLDS|WALL_TOO_THIN|WALL_NEAR_RADIUS|APPROX_TOLERANCE_NOT_MET|SHELL_FACE_KIND)\]/;

function brepControlBounds(brep: Brep): { min: Point; max: Point; scale: number } {
  const min: Point = [Infinity, Infinity, Infinity];
  const max: Point = [-Infinity, -Infinity, -Infinity];
  const take = (p: readonly number[]) => {
    for (let k = 0; k < 3; k++) {
      if (p[k] < min[k]) min[k] = p[k];
      if (p[k] > max[k]) max[k] = p[k];
    }
  };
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

    const usedLoopIds = new Set<string>();
    const usedCoedgeIds = new Set<string>();
    const usedEdgeIds = new Set<string>();
    const usedVertexIds = new Set<string>();
    const edgeUseCount = new Map<string, number>();

    for (const f of compFaces) {
      for (const lid of f.loops) {
        usedLoopIds.add(lid);
        const lp = loops.get(lid);
        if (!lp) continue;
        for (const cid of lp.coedges) {
          usedCoedgeIds.add(cid);
          const ce = coedges.get(cid);
          if (!ce) continue;
          usedEdgeIds.add(ce.edge);
          edgeUseCount.set(ce.edge, (edgeUseCount.get(ce.edge) ?? 0) + 1);
          const e = edges.get(ce.edge);
          if (e) {
            usedVertexIds.add(e.vertices[0]);
            usedVertexIds.add(e.vertices[1]);
          }
        }
      }
    }

    const closed = [...usedEdgeIds].every(eid => (edgeUseCount.get(eid) ?? 0) === 2);
    const shellId = `${id}_open_sh${components.length}`;
    const bodyId = `${id}_open_bd${components.length}`;
    const compBrep: Brep = {
      format: 'barocss-brep',
      version: body.version,
      lengthUnit: body.lengthUnit,
      source: { family: 'shell', id: shellId },
      bodies: [{ id: bodyId, kind: 'sheet', shells: [shellId] }],
      shells: [{ id: shellId, body: bodyId, faces: compFaces.map(f => f.id), closed }],
      faces: compFaces.map(f => ({ ...f, shell: shellId })),
      loops: [...usedLoopIds].map(lid => loops.get(lid)!),
      coedges: [...usedCoedgeIds].map(cid => {
        const ce = coedges.get(cid)!;
        return ce.twin && !usedCoedgeIds.has(ce.twin) ? { ...ce, twin: null } : ce;
      }),
      edges: [...usedEdgeIds].map(eid => edges.get(eid)!),
      vertices: [...usedVertexIds].map(vid => vertexById.get(vid)!),
    };
    components.push(compBrep);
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
  const components = extractOpenSheetComponents(body, expandedOpen, at);
  if (!components.length) {
    fail(
      'PARAMETER',
      '[SHELL_NO_HOLLOW] opening every face leaves no wall to shell; keep at least one face closed',
      makeDiagnostic('SHELL_NO_HOLLOW', [...open], 'Keep at least one face closed to form the shell wall.', open.length, Math.max(0, body.faces.length - 1), 'count'),
    );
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
      const takeProj = (pt: readonly number[]) => {
        const s = dot(pt, pNorm!);
        if (s < lo) lo = s;
        if (s > hi) hi = s;
      };
      for (const v of body.vertices) takeProj(v.point);
      for (const e of body.edges) for (const cp of e.curve.controlPoints) takeProj(cp);
      for (const f of body.faces) {
        if (f.surface.kind === 'facets') {
          const b = f.surface.bounds;
          takeProj([b[0], b[1], b[2]]);
          takeProj([b[3], b[4], b[5]]);
        } else {
          for (const row of f.surface.controlPoints) for (const cp of row) takeProj(cp);
        }
      }
      const span = hi - lo;
      if (Number.isFinite(span) && span > 1e-6 && t >= span - 1e-6) {
        fail(
          'PARAMETER',
          `[SHELL_NO_HOLLOW] a wall of ${t} mm leaves no hollow inside this body (available depth ${span.toFixed(3)} mm)`,
          makeDiagnostic('SHELL_NO_HOLLOW', [...open], `Enter Wall less than ${span.toFixed(3)} mm.`, t, span, 'mm'),
        );
      }
    }
  }

  const thickened: Brep[] = [];
  for (let i = 0; i < components.length; i++) {
    const compId = components.length === 1 ? at : `${at}_c${i}`;
    try {
      const piece = thickenSheetBrep({ id: compId, brep: components[i], thickness: t, side: 'reverse' });
      const rep = checkBrepStrict(piece);
      if (!rep.valid) {
        if (onInvalidWall) onInvalidWall();
        fail(
          'GEOMETRY',
          `[OFFSET_FOLDS] shell produced an invalid wall: ${rep.issues[0] ?? 'topology check failed'}`,
          makeDiagnostic('OFFSET_FOLDS', [...open], 'Reduce Wall thickness below the tightest inward curvature radius.', t, undefined, 'mm'),
        );
      }
      thickened.push(piece);
    } catch (cause) {
      if (cause instanceof CadPartError) throw cause;
      const msg = cause instanceof Error ? cause.message : String(cause);
      if (/\[OFFSET_FOLDS\]|folds|inverts|non-positive volume|curvature|radius/i.test(msg)) {
        const clean = msg.replace(/^B-rep:\s*(?:CAPABILITY:\s*(?:thicken|shell):\s*)?/, '').replace(/^\[OFFSET_FOLDS\]\s*/, '');
        fail(
          'GEOMETRY',
          `[OFFSET_FOLDS] ${clean}`,
          makeDiagnostic('OFFSET_FOLDS', [...open], 'Reduce Wall thickness below the tightest inward curvature radius.', t, undefined, 'mm'),
        );
      }
      if (cause instanceof RangeError || isMeshBrepError(cause)) {
        fail('GEOMETRY', `[OFFSET_FOLDS] ${msg}`, makeDiagnostic('OFFSET_FOLDS', [...open], 'Reduce Wall thickness below the tightest inward curvature radius.', t, undefined, 'mm'));
      }
      throw cause;
    }
  }

  const out = thickened.length === 1 ? thickened[0] : mergeBreps(thickened, { family: 'shell', id: at });
  const outBounds = brepControlBounds(out);
  const pad = Math.max(0.25, 0.05 * origBounds.scale);
  if (
    outBounds.min[0] < origBounds.min[0] - pad || outBounds.max[0] > origBounds.max[0] + pad
    || outBounds.min[1] < origBounds.min[1] - pad || outBounds.max[1] > origBounds.max[1] + pad
    || outBounds.min[2] < origBounds.min[2] - pad || outBounds.max[2] > origBounds.max[2] + pad
  ) {
    fail(
      'PARAMETER',
      `[SHELL_NO_HOLLOW] a wall of ${t} mm extends outside this body`,
      makeDiagnostic('SHELL_NO_HOLLOW', [...open], 'Reduce Wall thickness so the shell stays inside the body.', t, undefined, 'mm'),
    );
  }
  const outVol = brepMassVolumeSafe(out);
  if (!(outVol > 1e-9) || (origVol > 1e-9 && outVol >= origVol * 1.005)) {
    fail(
      'PARAMETER',
      `[SHELL_NO_HOLLOW] a wall of ${t} mm leaves no valid hollow inside this body`,
      makeDiagnostic('SHELL_NO_HOLLOW', [...open], 'Reduce Wall thickness below the body thickness.', t, undefined, 'mm'),
    );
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
      const floorThickness = f.floorThickness;
      if (floorThickness !== undefined && (typeof floorThickness !== 'number' || !Number.isFinite(floorThickness) || floorThickness < ExtrudedProfileLimits.minimumLengthMM))
        fail('PARAMETER', `Shell floor thickness must be at least ${ExtrudedProfileLimits.minimumLengthMM} mm.`);
      const ceilingThickness = f.ceilingThickness;
      if (ceilingThickness !== undefined && (typeof ceilingThickness !== 'number' || !Number.isFinite(ceilingThickness) || ceilingThickness < ExtrudedProfileLimits.minimumLengthMM))
        fail('PARAMETER', `Shell ceiling thickness must be at least ${ExtrudedProfileLimits.minimumLengthMM} mm.`);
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
      if (!pairedCaps && floorThickness !== undefined && (limit === undefined && cylinder === undefined || names.length !== 1 || names[0] !== `${targetId}.top`))
        fail('CAPABILITY', 'Independent Shell floor needs one original zero-draft upright orthogonal L or literal unplaced XY solid-circle extrusion with only its exact top cap opened.');
      if (!pairedCaps && ceilingThickness !== undefined && (limit === undefined && cylinder === undefined || names.length !== 1 || names[0] !== `${targetId}.bottom`))
        fail('CAPABILITY', 'Independent Shell ceiling needs one original zero-draft upright orthogonal L or literal unplaced XY solid-circle extrusion with only its exact bottom cap opened.');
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
        if (floorThickness !== undefined && ceilingThickness !== undefined) {
          if (cylinder) return { kind: 'solid', parts: [closedCylinderCaps(part, cylinder, thickness, floorThickness, ceilingThickness, at, fail)] };
          const original = brepOf(part, f.target), input = checkBrepStrict(original);
          const stock = part.solid.kind === 'upright' ? part.solid.solid : fail('CAPABILITY', 'Independent closed Shell caps need original upright stock.');
          if (!input.valid || !isSingleClosedSolid(original) || original.faces.length !== 8 || new Set(original.faces.map(face => face.name)).size !== 8)
            fail('REFERENCE', 'Independent closed Shell caps need one strict original L prism.');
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
        if (capThickness !== undefined) {
          if (cylinder) return { kind: 'solid', parts: [floorThickness !== undefined
            ? topOpenCylinderFloor(part, cylinder, thickness, floorThickness, names[0], at, fail)
            : bottomOpenCylinderCeiling(part, cylinder, thickness, capThickness, names[0], at, fail)] };
          const original = brepOf(part, f.target), input = checkBrepStrict(original);
          const caps = original.faces.filter(face => face.name === names[0]), support = caps[0] && faceGeometry(caps[0]);
          const capName = openingSign === 1 ? 'top' : 'bottom', station = (openingSign === 1 ? Math.max : Math.min)(...original.vertices.map(vertex => vertex.point[2]));
          if (!input.valid || original.bodies.length !== 1 || original.shells.length !== 1 || original.faces.length !== 8
            || new Set(original.faces.map(face => face.name)).size !== 8 || caps.length !== 1 || caps[0].loops.length !== 1
            || support?.kind !== 'plane' || support.n[2] !== openingSign || support.o[2] !== station)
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
            || !original.faces.every(face => {
              const matches = brep.faces.filter(candidate => candidate.name === face.name), old = faceGeometry(face);
              const current = matches[0] && faceGeometry(matches[0]);
              return matches.length === 1 && old.kind === 'plane' && current?.kind === 'plane'
                && old.n.every((value, axis) => value === current.n[axis]) && dot(old.n, sub(current.o, old.o)) === 0;
            }))
            fail('GEOMETRY', `[SHELL_NOT_CLOSED] independent L ${capLabel} could not retain one strict ${sharp ? 'Sharp' : 'Round'} ${capName} opening and its original outer supports.`);
          return { kind: 'solid', parts: [{ ...result, brep }] };
        }
        if (join !== undefined) {
          const original = brepOf(part, f.target), input = checkBrepStrict(original);
          if (!input.valid || original.bodies.length !== 1 || original.shells.length !== 1 || original.faces.length !== 8)
            fail('CAPABILITY', 'Explicit Shell join needs one strict original L prism.');
          if (capOpening) {
            const caps = original.faces.filter(face => face.name === names[0]), cap = caps[0], support = cap && faceGeometry(cap);
            const station = (openingSign === 1 ? Math.max : Math.min)(...original.vertices.map(vertex => vertex.point[2]));
            if (caps.length !== 1 || cap.loops.length !== 1 || support?.kind !== 'plane' || support.n[2] !== openingSign || support.o[2] !== station)
              fail('REFERENCE', `Explicit Shell join needs one unambiguous original ${openingSign === 1 ? 'top' : 'bottom'} cap.`);
          }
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
        return perFaceShellOperation(part, f as Extract<CadPartFeature, { kind: 'shell-walls' }>, t);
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

/** An opened L has one cap annulus, an intact opposite cap, and a cavity floor/ceiling at the wall depth. */
function singleLCapOpening(brep: Brep, original: Brep, capName: string, thickness: number, sign: 1 | -1): boolean {
  const levels = [...new Set(original.vertices.map(v => v.point[2]))].sort((a, b) => a - b), [lo, hi] = levels;
  if (levels.length !== 2) return false;
  const roundoff = 128 * Number.EPSILON * Math.max(1, Math.abs(lo), Math.abs(hi), thickness);
  const horizontal = brep.faces.map(face => ({ face, support: faceGeometry(face) })).filter(item => item.support.kind === 'plane' && Math.abs(item.support.n[2]) === 1);
  const at = (z: number, sign: number) => horizontal.filter(item => item.support.kind === 'plane' && item.support.n[2] === sign && Math.abs(item.support.o[2] - z) <= roundoff);
  const rimStation = sign === 1 ? hi : lo, retainedStation = sign === 1 ? lo : hi;
  const rim = at(rimStation, sign), retained = at(retainedStation, -sign), cavity = at(retainedStation + sign * thickness, sign), cap = rim[0]?.face;
  if (horizontal.length !== 3 || rim.length !== 1 || retained.length !== 1 || cavity.length !== 1 || cap?.name !== capName
    || retained[0].face.loops.length !== 1 || cavity[0].face.loops.length !== 1 || cap.loops.length !== 2) return false;
  const loops = cap.loops.map(id => brep.loops.find(loop => loop.id === id));
  if (loops.filter(loop => loop?.kind === 'outer').length !== 1 || loops.filter(loop => loop?.kind === 'inner').length !== 1) return false;
  const coedges = indexById(brep.coedges), edges = indexById(brep.edges);
  return loops.every(loop => loop && loop.coedges.every(id => {
    const use = coedges.get(id), edge = use && edges.get(use.edge);
    return edge && edge.curve.controlPoints.every(point => Math.abs(point[2] - rimStation) <= roundoff);
  }));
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

/** The eight original faces enclose one internal shell whose floor and ceiling oppose each other. */
function closedLCapCavity(brep: Brep, original: Brep, stock: PrismaticSolid, z0: number, z1: number, id: string): boolean {
  const [outer, cavity] = brep.bodies[0].shells;
  const originalNames = new Set(original.faces.map(face => face.name)), outerFaces = brep.faces.filter(face => face.shell === outer);
  const innerFaces = brep.faces.filter(face => face.shell === cavity);
  if (outer === cavity || outerFaces.length !== 8 || outerFaces.some(face => !originalNames.has(face.name))
    || innerFaces.length !== brep.faces.length - 8 || new Set(brep.faces.map(face => face.name)).size !== brep.faces.length) return false;
  if (!original.faces.every(face => {
    const matches = outerFaces.filter(candidate => candidate.name === face.name), old = faceGeometry(face), current = matches[0] && faceGeometry(matches[0]);
    return matches.length === 1 && matches[0].loops.length === 1 && old.kind === 'plane' && current?.kind === 'plane'
      && old.n.every((value, axis) => value === current.n[axis]) && dot(old.n, sub(current.o, old.o)) === 0;
  })) return false;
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
  const loops = indexById(brep.loops), uses = indexById(brep.coedges), edges = indexById(brep.edges);
  return innerFaces.every(face => face.loops.length === 1 && face.loops.every(loopId => {
    const loop = loops.get(loopId);
    return loop?.coedges.every(useId => {
      const use = uses.get(useId), edge = use && edges.get(use.edge);
      return edge && edge.curve.controlPoints.every(point => point[2] >= z0 - roundoff && point[2] <= z1 + roundoff);
    });
  }));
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
      return { solid: affine(inner.solid, m, o), ...(inner.mass ? { mass: (d: number) => movedMass(inner.mass!(d), m, o) } : {}) };
    }
  }
  const made = shellPart(part, t, open, at, fail, expect);
  return { solid: made.solid, ...(made.shellOffset ? { shellOffset: made.shellOffset } : {}) };
}

const PRISMATIC_X_AXIS: Point = [1, 0, 0];
const PRISMATIC_Y_AXIS: Point = [0, 1, 0];

function extractOrientedCapLoops2D(
  body: Brep,
  capFace: Brep['faces'][number],
  origin: Point,
  e1: Point,
  e2: Point,
  u: Point,
  axisTol: number,
  edgeTag?: (edgeId: string) => string | undefined,
): {
  readonly outerRing: CurveSegment2[];
  readonly orientedHoles: CurveSegment2[][];
  readonly loops: Map<string, Brep['loops'][number]>;
  readonly coedges: Map<string, Brep['coedges'][number]>;
} | null {
  const proj2 = (p: Point): XY => {
    const d = sub(p, origin);
    return [dot(d, e1), dot(d, e2)];
  };
  const { loops, coedges, edges } = brepEdgeMaps(body);
  const TAU2 = 2 * Math.PI;
  const wrap2 = (a: number): number => ((a % TAU2) + TAU2) % TAU2;

  let outerRing: CurveSegment2[] | null = null;
  const holeRings: CurveSegment2[][] = [];
  for (const lid of capFace.loops) {
    const lp = loops.get(lid)!;
    const segs: CurveSegment2[] = [];
    for (const cid of lp.coedges) {
      const ce = coedges.get(cid)!;
      const e = edges.get(ce.edge)!;
      const tag = edgeTag?.(e.id);
      const c = e.curve;
      const [t0, t1] = curveDomain(c);
      const pStart = evaluateCurve(c, isForward(ce) ? t0 : t1);
      const pEnd = evaluateCurve(c, isForward(ce) ? t1 : t0);
      if (isLineCurve(c)) {
        segs.push({ kind: 'line', a: proj2(pStart), b: proj2(pEnd), ...(tag ? { tag } : {}) });
      } else {
        const circ = circleOf(c);
        if (!circ) return null;
        const cn = unitCross(circ.e1, circ.e2);
        if (Math.abs(Math.abs(dot(cn, u)) - 1) > axisTol) return null;
        const c2 = proj2(circ.c);
        const pMid = evaluateCurve(c, 0.5 * (t0 + t1));
        const ang2 = (pt: Point): number => {
          const q = proj2(pt);
          return Math.atan2(q[1] - c2[1], q[0] - c2[0]);
        };
        const aStart = ang2(pStart), aMid = ang2(pMid), aEnd = ang2(pEnd);
        const ccw = wrap2(aEnd - aStart) || TAU2;
        const viaM = wrap2(aMid - aStart);
        const sweep = viaM < ccw ? ccw : ccw - TAU2;
        segs.push({ kind: 'arc', c: c2, r: circ.r, t0: aStart, sweep, ...(tag ? { tag } : {}) });
      }
    }
    if (!segs.length) return null;
    if (lp.kind === 'outer') outerRing = segs;
    else holeRings.push(segs);
  }
  if (!outerRing) return null;
  const orientLoop = (ring: CurveSegment2[], wantCCW: boolean): CurveSegment2[] => {
    const area = regionMoments({ outer: ring, holes: [] })[0];
    return (wantCCW ? area < 0 : area > 0) ? [...ring].reverse().map(segReverse) : ring;
  };
  return {
    outerRing: orientLoop(outerRing, true),
    orientedHoles: holeRings.map(h => orientLoop(h, false)),
    loops,
    coedges,
  };
}

/**
 * Exact 2D-offset prismatic shell for curved/biarc extrusions stored as general B-Reps on arbitrary
 * 3D planes (e.g. non-XY extruded ellipse, closed spline, equation curve, or thin-extruded Bezier).
 * Extracts the exact 2D cap loops perpendicular to the extrusion axis, runs fast 2D erosion (`hollowOf`),
 * subtracts the inner prism, and transforms back to the source 3D frame.
 */
function tryPrismaticBrepShell(body: Brep, t: number, open: string[], at: string, fail: Tools['fail']): Brep | null {
  if (body.bodies.length !== 1 || body.shells.length !== 1 || !body.shells[0].closed || body.faces.length < 4) return null;
  const size = Math.max(1, ...body.vertices.flatMap(v => v.point.map(Math.abs)));
  const tol = 1e-6 * size;
  const geoms = new Map<string, ReturnType<typeof faceGeometry>>();
  const planes: { face: Brep['faces'][number]; n: Point; o: Point }[] = [];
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

  // Find two opposite parallel cap planes perpendicular to every side face's rulings.
  let capLo: (typeof planes)[number] | null = null;
  let capHi: (typeof planes)[number] | null = null;
  let u: Point | null = null;
  let zLo = 0, zHi = 0;
  for (let i = 0; i < planes.length && !u; i++) {
    for (let j = i + 1; j < planes.length; j++) {
      const a = planes[i], b = planes[j];
      if (dot(a.n, b.n) > -1 + 1e-6) continue;
      const cand = a.n;
      const za = dot(a.o, cand), zb = dot(b.o, cand);
      if (Math.abs(za - zb) <= tol) continue;
      const hi = za > zb ? a : b;
      const lo = za > zb ? b : a;
      const axis = hi.n;
      let ok = true;
      for (const f of body.faces) {
        if (f === hi.face || f === lo.face) continue;
        const g = geoms.get(f.id)!;
        if (g.kind === 'plane') {
          if (Math.abs(dot(unit(g.n), axis)) > 1e-5) { ok = false; break; }
        } else if (g.kind === 'cylinder') {
          if (len(cross(unit(g.a), axis)) > 1e-5) { ok = false; break; }
        }
      }
      if (ok) {
        capHi = hi;
        capLo = lo;
        u = axis;
        zLo = dot(lo.o, axis);
        zHi = dot(hi.o, axis);
        break;
      }
    }
  }
  if (!u || !capLo || !capHi || !(zHi > zLo + tol)) return null;

  const e1 = unitCross(u, Math.abs(dot(u, PRISMATIC_X_AXIS)) < 0.9 ? PRISMATIC_X_AXIS : PRISMATIC_Y_AXIS);
  const e2 = cross(u, e1);
  const origin = scale(u, zLo);

  const facesOfEdge = new Map<string, Brep['faces'][number][]>();
  const loops = indexById(body.loops);
  const coedges = indexById(body.coedges);
  for (const f of body.faces) {
    for (const lid of f.loops) {
      for (const cid of loops.get(lid)!.coedges) {
        const eid = coedges.get(cid)!.edge;
        appendToMapArray(facesOfEdge, eid, f);
      }
    }
  }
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
  const TAU2 = 2 * Math.PI;
  const out: ProfileSegmentInput[] = [];
  for (const s of ring) {
    if (s.kind === 'line') {
      out.push({ kind: 'line', start: s.a });
    } else if (s.kind === 'arc') {
      const dir = s.sweep >= 0 ? ('ccw' as const) : ('cw' as const);
      const absSweep = Math.abs(s.sweep);
      if (absSweep >= TAU2 - 1e-6) {
        const aMid = s.t0 + s.sweep * 0.5;
        out.push(
          { kind: 'arc', start: [s.c[0] + s.r * Math.cos(s.t0), s.c[1] + s.r * Math.sin(s.t0)], center: s.c, direction: dir },
          { kind: 'arc', start: [s.c[0] + s.r * Math.cos(aMid), s.c[1] + s.r * Math.sin(aMid)], center: s.c, direction: dir },
        );
      } else {
        out.push({
          kind: 'arc',
          start: [s.c[0] + s.r * Math.cos(s.t0), s.c[1] + s.r * Math.sin(s.t0)],
          center: s.c,
          direction: dir,
        });
      }
    } else {
      return null;
    }
  }
  return out.length ? out : null;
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
  const size = Math.max(1, ...body.vertices.flatMap(v => v.point.map(Math.abs)));
  const tol = 1e-6 * size;
  const planes: { face: Brep['faces'][number]; n: Point; o: Point }[] = [];
  for (const f of body.faces) {
    if (isFacetFace(f)) return null;
    let g: ReturnType<typeof faceGeometry>;
    try { g = faceGeometry(f, size); } catch { g = { kind: 'other' }; }
    if (g.kind === 'plane') planes.push({ face: f, n: unit(g.n), o: g.o });
  }
  if (planes.length < 2) return null;

  // Locate two opposite parallel planar caps such that every remaining face has uniform non-zero draft slope along `u`.
  let capLo: (typeof planes)[number] | null = null;
  let capHi: (typeof planes)[number] | null = null;
  let u: Point | null = null;
  let zLo = 0, zHi = 0;
  let sinAlpha = 0;

  const faceNormalAt = (f: Brep['faces'][number], fu: number, fv: number): Point | null => {
    const S = nurbsOf(f);
    const u0 = S.knotsU[0], u1 = S.knotsU[S.knotsU.length - 1];
    const v0 = S.knotsV[0], v1 = S.knotsV[S.knotsV.length - 1];
    const um = u0 + fu * (u1 - u0), vm = v0 + fv * (v1 - v0);
    const du = Math.max(1e-6 * (u1 - u0), 1e-9), dv = Math.max(1e-6 * (v1 - v0), 1e-9);
    const P0 = evaluateSurface(S, um, vm);
    const Pu = evaluateSurface(S, Math.min(u1, um + du), vm);
    const Pv = evaluateSurface(S, um, Math.min(v1, vm + dv));
    const raw = triCross(P0, Pu, Pv);
    if (!(len(raw) > 1e-12)) return null;
    return unit(scale(raw, senseSign(f.sense)));
  };

  for (let i = 0; i < planes.length && !u; i++) {
    for (let j = i + 1; j < planes.length; j++) {
      const a = planes[i], b = planes[j];
      if (dot(a.n, b.n) > -1 + 1e-6) continue;
      const cand = a.n;
      const za = dot(a.o, cand), zb = dot(b.o, cand);
      if (Math.abs(za - zb) <= tol) continue;
      const hi = za > zb ? a : b;
      const lo = za > zb ? b : a;
      const axis = hi.n;
      let refSin: number | null = null;
      let ok = true;
      for (const f of body.faces) {
        if (f === hi.face || f === lo.face) continue;
        // A drafted extrusion side wall is ruled (linear in at least one surface parameter) and has uniform draft angle.
        const S = nurbsOf(f);
        if (S.degreeU > 1 && S.degreeV > 1) { ok = false; break; }
        for (const fv of [0.2, 0.5, 0.8]) {
          const nf = faceNormalAt(f, 0.5, fv);
          if (!nf) { ok = false; break; }
          const s = dot(nf, axis);
          if (!(Math.abs(s) > 1e-4 && Math.abs(s) < 0.98)) { ok = false; break; }
          if (refSin === null) refSin = s;
          else if (Math.abs(s - refSin) > 2e-3) { ok = false; break; }
        }
        if (!ok) break;
      }
      if (ok && refSin !== null) {
        capHi = hi;
        capLo = lo;
        u = axis;
        zLo = dot(lo.o, axis);
        zHi = dot(hi.o, axis);
        sinAlpha = refSin;
        break;
      }
    }
  }
  if (!u || !capLo || !capHi || !(zHi > zLo + tol)) return null;

  const openSet = new Set(open);
  const capLoName = capLo.face.name ?? capLo.face.id;
  const capHiName = capHi.face.name ?? capHi.face.id;
  for (const nm of openSet) {
    if (nm !== capLoName && nm !== capHiName) return null;
  }
  const openTop = openSet.has(capHiName);
  const openBot = openSet.has(capLoName);

  const height = zHi - zLo;
  const zInLo = openBot ? 0 : t;
  const zInHi = openTop ? height : height - t;
  if (!(zInHi > zInLo + 1e-3)) return null;

  const alpha = Math.asin(sinAlpha);
  const draftDeg = (alpha * 180) / Math.PI;
  if (!(Math.abs(draftDeg) < 88)) return null;
  const dInLo = zInLo * Math.tan(alpha) + t / Math.cos(alpha);
  if (!(dInLo > 1e-6)) return null;

  const e1 = unitCross(u, Math.abs(dot(u, PRISMATIC_X_AXIS)) < 0.9 ? PRISMATIC_X_AXIS : PRISMATIC_Y_AXIS);
  const e2 = cross(u, e1);
  const origin = scale(u, zLo);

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
  const vertices: { id: string; point: Point; tolerance?: number }[] = body.vertices.map(v => ({
    id: `o_${v.id}`,
    point: v.point,
    tolerance: v.tolerance,
  }));
  const edgesOut: { id: string; name?: string; curve: Brep['edges'][number]['curve']; vertices: [string, string]; tolerance?: number }[] = body.edges.map(e => ({
    id: `o_${e.id}`,
    name: e.name,
    curve: e.curve,
    vertices: [`o_${e.vertices[0]}`, `o_${e.vertices[1]}`],
    tolerance: e.tolerance,
  }));

  const facesOut: BrepFaceInput[] = [];
  const outerLoopUses = (f: Brep['faces'][number]) => f.loops.map((lid, li) => {
    const lp = loops.get(lid)!;
    return {
      kind: li === 0 ? ('outer' as const) : ('inner' as const),
      uses: lp.coedges.map(cid => {
        const ce = coedges.get(cid)!;
        return { edge: `o_${ce.edge}`, sense: ce.sense };
      }),
    };
  });

  for (const f of body.faces) {
    if ((openTop && f.id === capHi.face.id) || (openBot && f.id === capLo.face.id)) continue;
    facesOut.push({
      id: `o_${f.id}`,
      name: f.name,
      surface: nurbsOf(f),
      sense: f.sense,
      ...(f.analytic ? { analytic: f.analytic } : {}),
      loops: outerLoopUses(f),
    });
  }

  const topRimHoles: { kind: 'inner'; uses: { edge: string; sense: 'forward' | 'reversed' }[] }[] = [];
  const botRimHoles: { kind: 'inner'; uses: { edge: string; sense: 'forward' | 'reversed' }[] }[] = [];

  for (let ri = 0; ri < innerWorldBreps.length; ri++) {
    const inn = innerWorldBreps[ri];
    const pfx = `i${ri}_`;
    const iLoops = indexById(inn.loops);
    const iCoedges = indexById(inn.coedges);
    for (const v of inn.vertices) {
      vertices.push({ id: `${pfx}${v.id}`, point: v.point, tolerance: v.tolerance });
    }
    for (const e of inn.edges) {
      edgesOut.push({
        id: `${pfx}${e.id}`,
        name: e.name,
        curve: e.curve,
        vertices: [`${pfx}${e.vertices[0]}`, `${pfx}${e.vertices[1]}`],
        tolerance: e.tolerance,
      });
    }
    const innTop = inn.faces.find(f => f.name?.endsWith('.top'));
    const innBot = inn.faces.find(f => f.name?.endsWith('.bottom'));
    if ((openTop && !innTop) || (openBot && !innBot)) return null;

    const reversedUses = (lid: string): { edge: string; sense: 'forward' | 'reversed' }[] => {
      const lp = iLoops.get(lid)!;
      return [...lp.coedges].reverse().map(cid => {
        const ce = iCoedges.get(cid)!;
        return { edge: `${pfx}${ce.edge}`, sense: flipSense(ce.sense) };
      });
    };

    for (const f of inn.faces) {
      if (openTop && innTop && f.id === innTop.id) {
        if (f.loops.length !== 1) return null;
        topRimHoles.push(brepInnerLoop(reversedUses(f.loops[0])));
        continue;
      }
      if (openBot && innBot && f.id === innBot.id) {
        if (f.loops.length !== 1) return null;
        botRimHoles.push(brepInnerLoop(reversedUses(f.loops[0])));
        continue;
      }
      facesOut.push({
        id: `${pfx}${f.id}`,
        name: f.name,
        surface: nurbsOf(f),
        sense: flipSense(f.sense),
        ...(f.analytic ? { analytic: flipAnalyticDescriptor(f.analytic) } : {}),
        loops: f.loops.map((lid, li) => ({
          kind: li === 0 ? ('outer' as const) : ('inner' as const),
          uses: reversedUses(lid),
        })),
      });
    }
  }

  if (openTop) {
    facesOut.push({
      id: `o_${capHi.face.id}`,
      name: capHi.face.name ?? `${at}.rim.top`,
      surface: nurbsOf(capHi.face),
      sense: capHi.face.sense,
      ...(capHi.face.analytic ? { analytic: capHi.face.analytic } : {}),
      loops: [...outerLoopUses(capHi.face), ...topRimHoles],
    });
  }
  if (openBot) {
    facesOut.push({
      id: `o_${capLo.face.id}`,
      name: capLo.face.name ?? `${at}.rim.bottom`,
      surface: nurbsOf(capLo.face),
      sense: capLo.face.sense,
      ...(capLo.face.analytic ? { analytic: capLo.face.analytic } : {}),
      loops: [...outerLoopUses(capLo.face), ...botRimHoles],
    });
  }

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
function shellGeneralBrep(part: Part, t: number, open: string[], at: string, fail: Tools['fail'], expect?: ReadonlyMap<string, BrokenReferenceExpectedHint> | null): { solid: Solid; shellOffset?: OffsetCavityReport } {
  const body = brepOf(part, 'target'), names = new Set(body.faces.map(f => f.name ?? ''));
  for (const n of open) if (!names.has(n)) fail('SELECTION', `no face named ${n} to open; faces: ${[...names].slice(0, 12).join(', ')}`, buildBrokenReferenceDiagnostic(body, 'face', n, { expected: expect?.get(n), featureKind: 'shell' }));
  const openings = new Set(open);
  const limit = openings.size === 1 ? boxShellWallLimit(body, open[0]) : undefined;
  if (limit !== undefined && t >= limit)
    fail('PARAMETER', `a wall of ${t} mm leaves no hollow at ${open[0]}; use a wall less than ${limit} mm`, makeDiagnostic('SHELL_OPENING_WALL_LIMIT', [open[0]], `Enter Wall less than ${limit} mm to keep the selected face open.`, t, limit, 'mm'));
  if (body.faces.length > 64) {
    const prismaticBrep = tryPrismaticBrepShell(body, t, open, at, fail);
    if (prismaticBrep) return { solid: { kind: 'brep', brep: prismaticBrep } };
  }
  const draftedBrep = tryDraftedBrepShell(body, t, open, at);
  if (draftedBrep) return { solid: { kind: 'brep', brep: draftedBrep } };
  try { return { solid: { kind: 'brep', brep: generalShell(body, t, openings, at) } }; }
  catch (cause) {
    if (cause instanceof BrepError && !/\[WALL_NEAR_RADIUS\]/.test(cause.message)) {
      const prismaticFallback = tryPrismaticBrepShell(body, t, open, at, fail);
      if (prismaticFallback) return { solid: { kind: 'brep', brep: prismaticFallback } };
    }
    // A closed body of freeform faces meeting smoothly (a SubD body): its cavity, its faces offset (R11.2a, D110); kept
    // faces trimmed planes and cylinders too, offset exactly, where the opening leaves no sharp edge (R11.2c-1, D112).
    if (cause instanceof BrepError && OFFSET_ROUTE.test(cause.message) && smoothOffsetBody(body, new Set(open))) {
      // Opened faces (R11.2b, D111): the kept faces, their offset and the wall's end at the opening's edges.
      try {
        if (open.length) {
          const built = offsetShell(body, t, new Set(open), at, at);
          return { solid: { kind: 'brep', brep: built.shell }, shellOffset: built.report };
        }
        const built = offsetCavity(body, t, `${at}_in`, at);
        return { solid: { kind: 'brep', brep: withCavities(body, built.cavity, { family: 'shell', id: at }) }, shellOffset: built.report };
      }
      catch (inner) {
        const msg = inner instanceof BrepError ? inner.message : '';
        const m = inner instanceof BrepError ? /CAPABILITY: (.*)$/s.exec(msg) : null;
        if (m && open.length && !SKIP_OPEN_SHEET_FALLBACK_RE.test(msg)) {
          return {
            solid: {
              kind: 'brep',
              brep: shellOpenDoubleCurvedSheet(body, t, open, at, fail, () => fail('CAPABILITY', m[1], kernelDiagnosticOf(inner))),
            },
          };
        }
        if (m) fail('CAPABILITY', m[1], kernelDiagnosticOf(inner));
        throw inner;
      }
    }
    // Sharp edges between such faces' smooth regions and the planes that bound the body: bands and regions' slabs (R11.2c-2, D113).
    if (cause instanceof BrepError && OFFSET_ROUTE.test(cause.message)) {
      try {
        const built = regionShellWithReport(body, t, new Set(open), at);
        return { solid: { kind: 'brep', brep: built.brep }, shellOffset: built.report };
      }
      catch (inner) {
        const msg = inner instanceof BrepError ? inner.message : '';
        const m = inner instanceof BrepError ? /CAPABILITY: (.*)$/s.exec(msg) : null;
        if (m && open.length && !SKIP_OPEN_SHEET_FALLBACK_RE.test(msg)) {
          return {
            solid: {
              kind: 'brep',
              brep: shellOpenDoubleCurvedSheet(body, t, open, at, fail, () => fail('CAPABILITY', m[1], kernelDiagnosticOf(inner))),
            },
          };
        }
        if (m) fail('CAPABILITY', m[1], kernelDiagnosticOf(inner));
        throw inner;
      }
    }
    const pm = cause instanceof BrepError ? /PARAMETER: shell: (.*)$/s.exec(cause.message) : null;
    if (pm) fail('PARAMETER', pm[1], kernelDiagnosticOf(cause));
    const m = cause instanceof BrepError ? /CAPABILITY: (.*)$/s.exec(cause.message) : null;
    if (m) {
      const msg = cause instanceof BrepError ? cause.message : '';
      if (open.length && !SKIP_OPEN_SHEET_FALLBACK_RE.test(msg)) {
        return {
          solid: {
            kind: 'brep',
            brep: shellOpenDoubleCurvedSheet(body, t, open, at, fail, () => fail('CAPABILITY', m[1], kernelDiagnosticOf(cause))),
          },
        };
      }
      fail('CAPABILITY', m[1], kernelDiagnosticOf(cause));
    }
    if (cause instanceof BrepError && /not supported yet/.test(cause.message)) {
      if (open.length && !SKIP_OPEN_SHEET_FALLBACK_RE.test(cause.message)) {
        const fallbackMsg = cause.message.replace(/^B-rep: (analytic Boolean: )?/, '');
        return {
          solid: {
            kind: 'brep',
            brep: shellOpenDoubleCurvedSheet(body, t, open, at, fail, () => fail('CAPABILITY', fallbackMsg, kernelDiagnosticOf(cause))),
          },
        };
      }
      fail('CAPABILITY', cause.message.replace(/^B-rep: (analytic Boolean: )?/, ''), kernelDiagnosticOf(cause));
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
    const inner = hollow.solid.kind === 'brep' ? { kind: 'brep' as const, brep: transformBrep(hollow.solid.brep, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, 0] }, n => n.split(`${at}_in_`).join(`${at}.in.`)) } : hollow.solid;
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
/** A ring of section segments as profile segments (each from its start). */
const profileOfRing = (ring: readonly CurveSegment2[]): ProfileSegmentInput[] => ring.map(g => {
  if (g.kind === 'line') return { kind: 'line', start: [g.a[0], g.a[1]] };
  if (g.kind === 'arc') return { kind: 'arc', start: [g.c[0] + g.r * Math.cos(g.t0), g.c[1] + g.r * Math.sin(g.t0)], center: [g.c[0], g.c[1]], direction: g.sweep > 0 ? 'ccw' : 'cw' };
  throw new CadPartError('CAPABILITY', 'shell', 'a section with curves other than lines and arcs');
});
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
const renamed = (b: Brep, from: string, to: string) => transformBrep(b, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, 0] }, n => n.split(from).join(to));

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

function shellPartialRevolved(part: Part, input: RevolveInput, t: number, open: string[], at: string, fail: Tools['fail']): Part | null {
  const id = input.id!;
  const ring = sectionRing(input.profile, input.sideTags);
  const holeRings = (input.holes ?? []).map((h, i) => sectionRing(h, input.holeTags?.[i]).map(g => ({ ...g, tag: `hole${i}.${g.tag}` })));
  const tol = curveTolerance([ring, ...holeRings]);
  const [dx, dy] = input.axis.direction, dl = Math.hypot(dx, dy);
  const d0: XY = [dx / dl, dy / dl], A = input.axis.origin, s0: XY = [-d0[1], d0[0]];
  const sideSign = Math.sign(ring.reduce((acc, g) => {
    const p = g.kind === 'line' ? g.a : [g.c[0] + g.r * Math.cos(g.t0 + g.sweep / 2), g.c[1] + g.r * Math.sin(g.t0 + g.sweep / 2)];
    return acc + (p[0] - A[0]) * s0[0] + (p[1] - A[1]) * s0[1];
  }, 0)) || 1;
  // Match revolve.ts orientation: D, S keep rho > 0 while turning toward +Z.
  const D2: XY = sideSign > 0 ? d0 : [-d0[0], -d0[1]];
  const S2: XY = sideSign > 0 ? s0 : [-s0[0], -s0[1]];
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

  const area = (rs: readonly CurveRegion2[]) => rs.reduce((a, r) => a + regionMoments(r)[0], 0);
  const orient = (r: readonly CurveSegment2[]): CurveSegment2[] => area([{ outer: r, holes: [] }]) < 0 ? [...r].reverse().map(segReverse) : [...r];
  const baseRegions: CurveRegion2[] = holeRings.length
    ? booleanCurveRegions([orient(ring)], holeRings.map(orient), 'difference', tol)
    : [{ outer: orient(ring), holes: [] }];

  let inner: CurveRegion2[] = [];
  try { inner = erodeSection(baseRegions, t, tag => !!tag && openSideTags.has(tag), () => 'wall', tol, false); }
  catch (cause) { if (cause instanceof Error && /only straight walls/.test(cause.message)) fail('CAPABILITY', cause.message); throw cause; }

  // Clip eroded hollow strictly to the profile half-plane (rho >= tol) so opened inner-radius walls never cross the axis.
  if (!inner.length || area(inner) <= tol * tol) failNoHollow(fail, t);
  if (openSideTags.size) {
    const insidePartial = booleanCurveRegions(ringsOfRegions(inner), ringsOfRegions(baseRegions), 'intersection', tol);
    if (!insidePartial.length || area(insidePartial) <= tol * tol) failNoHollow(fail, t);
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
    inner = booleanCurveRegions(ringsOfRegions(inner), [orient(safePlane)], 'intersection', tol);
    if (!inner.length || area(inner) <= tol * tol) failNoHollow(fail, t);
  }

  const theta = input.angle;
  const startDeg = input.startAngle ?? 0;
  const padDeg = Math.min(6, (360 - theta) / 3);
  const hollowStartDeg = openStart ? startDeg - padDeg : startDeg;
  const hollowEndDeg = openEnd ? startDeg + theta + padDeg : startDeg + theta;
  const hollowSweepDeg = hollowEndDeg - hollowStartDeg;

  const pieces = inner.map((r, k): RevolveInput => ({
    id: `${at}_in${k}`,
    profile: profileOfRing(r.outer),
    ...(r.holes.length ? { holes: r.holes.map(profileOfRing) } : {}),
    axis: input.axis,
    startAngle: hollowStartDeg,
    angle: hollowSweepDeg,
  }));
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
    const insidePieces = inner.map((r, k): RevolveInput => ({
      id: `${at}_m${k}`,
      profile: profileOfRing(r.outer),
      ...(r.holes.length ? { holes: r.holes.map(profileOfRing) } : {}),
      axis: input.axis,
      startAngle: startDeg,
      angle: theta,
    }));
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
  if (input.angle !== 360) {
    if (input.profile.every(seg => seg.kind === 'line')) {
      const fallback = tryShellGeneral(part, t, open, at, fail);
      if (fallback) return { solid: fallback.solid, ...(fallback.shellOffset ? { shellOffset: fallback.shellOffset } : {}) };
    }
    const partial = shellPartialRevolved(part, input, t, open, at, fail);
    if (partial) return partial;
    if (open.length) {
      return tryOpenSheetFallback(() => fail('CAPABILITY', 'shell works on bodies turned a full turn yet (this one stops at its start and end faces)'));
    }
    fail('CAPABILITY', 'shell works on bodies turned a full turn yet (this one stops at its start and end faces)');
  }
  const capsule = openRevolvedCapsuleShell(input, t, open, at, fail);
  if (capsule) return capsule;
  const canonicalCapsule = isCanonicalCapsuleRevolve(input);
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
      if (canonicalCapsule) fail('CAPABILITY', `only whole turned walls can be left open (${id}.${tag})`);
      return tryOpenSheetFallback(() => fail('CAPABILITY', `only whole turned walls can be left open (${id}.${tag})`));
    }
  }
  // The axis, its side the profile is on, and the mirror across it.
  const [dx, dy] = input.axis.direction, dl = Math.hypot(dx, dy), d: XY = [dx / dl, dy / dl], A = input.axis.origin, nrm: XY = [-d[1], d[0]];
  const side = Math.sign(ring.reduce((acc, g) => { const p = g.kind === 'line' ? g.a : [g.c[0] + g.r * Math.cos(g.t0 + g.sweep / 2), g.c[1] + g.r * Math.sin(g.t0 + g.sweep / 2)]; return acc + (p[0] - A[0]) * nrm[0] + (p[1] - A[1]) * nrm[1]; }, 0)) || 1;
  const refl = (p: readonly number[]): XY => { const v = sub2(p, A), u = dot2(v, d); return [A[0] + 2 * u * d[0] - v[0], A[1] + 2 * u * d[1] - v[1]]; };
  const phi = Math.atan2(d[1], d[0]);
  const mirrorOf = (r: readonly LineArc[]): LineArc[] => [...r].reverse().map((g): LineArc => g.kind === 'line' ? { kind: 'line', a: refl(g.b), b: refl(g.a), tag: g.tag } : { kind: 'arc', c: refl(g.c), r: g.r, t0: 2 * phi - g.t0 - g.sweep, sweep: g.sweep, tag: g.tag });
  const mirror = mirrorOf(ring);
  let whole = booleanCurveRegions([ring], [mirror], 'union', tol);
  const holeRings = (input.holes ?? []).map((h, i) => sectionRing(h, input.holeTags?.[i]).map(g => ({ ...g, tag: `hole${i}.${g.tag}` })));
  if (holeRings.length) {
    const holeMirrors = holeRings.map(mirrorOf);
    whole = booleanCurveRegions(ringsOfRegions(whole), [...holeRings, ...holeMirrors], 'difference', tol);
  }
  let inner: CurveRegion2[] = [];
  try { inner = erodeSection(whole, t, tag => !!tag && openTags.has(tag), () => 'wall', tol, false); }
  catch (cause) {
    if (cause instanceof Error && /only straight walls/.test(cause.message)) {
      const msg = cause.message;
      if (open.length && !canonicalCapsule) return tryOpenSheetFallback(() => fail('CAPABILITY', msg));
      fail('CAPABILITY', msg);
    }
    throw cause;
  }
  // The profile's half of it.
  const L = 4 * Math.max(1, ...ring.flatMap(g => g.kind === 'line' ? [...g.a, ...g.b].map(Math.abs) : [Math.abs(g.c[0]) + g.r, Math.abs(g.c[1]) + g.r]), Math.abs(A[0]), Math.abs(A[1]));
  const at2 = (u: number, w: number): XY => [A[0] + u * d[0] + w * side * nrm[0], A[1] + u * d[1] + w * side * nrm[1]];
  const corners = [at2(-L, 0), at2(L, 0), at2(L, L), at2(-L, L)], halfPlane: CurveSegment2[] = corners.map((p, k) => (lineSeg2(p, corners[(k + 1) % 4])));
  const area = (rs: CurveRegion2[]) => rs.reduce((a, r) => a + regionMoments(r)[0], 0);
  const orient = (r: readonly CurveSegment2[]): CurveSegment2[] => area([{ outer: r, holes: [] }]) < 0 ? [...r].reverse().map(segReverse) : [...r];
  const half = booleanCurveRegions(ringsOfRegions(inner), [orient(halfPlane)], 'intersection', tol);
  if (!half.length || area(half) <= tol * tol) failNoHollow(fail, t);
  // The hollow inside the body: the eroded half within the profile (an opening runs out past it).
  // When an opened face's outward extension (+t) leaves `half` non-empty strictly outside the solid,
  // `insideRegions` is empty — refuse instead of silently returning the unchanged body (#4189).
  const baseProfileRings = holeRings.length ? [orient(ring), ...holeRings.map(h => [...orient(h)].reverse().map(segReverse))] : [orient(ring)];
  const insideRegions = booleanCurveRegions(ringsOfRegions(half), baseProfileRings, 'intersection', tol);
  if (!insideRegions.length || area(insideRegions) <= tol * tol) failNoHollow(fail, t);
  const pieces = half.map((r, k) => ({ id: `${at}_in${k}`, profile: profileOfRing(r.outer), ...(r.holes.length ? { holes: r.holes.map(profileOfRing) } : {}), axis: input.axis, angle: 360 }));
  const hollow = mergeBreps(pieces.map(pc => renamed(revolveProfile(pc), `${at}_in`, `${at}.in`)), { family: 'revolve', id: `${at}_hollow` });
  const inside = insideRegions.map((r, k) => ({ id: `${at}_m${k}`, profile: profileOfRing(r.outer), ...(r.holes.length ? { holes: r.holes.map(profileOfRing) } : {}), axis: input.axis, angle: 360 }));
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
  const holeRings = (swept.holes ?? []).map((h, i) => sectionRing(h, swept.holeTags?.[i]).map(g => ({ ...g, tag: `hole${i}.${g.tag}` })));
  const tol = curveTolerance([ring, ...holeRings]), centre = buildProfileLoop(swept.profile, { maximumSegments: 1024 }).centroid;
  const sectionRegions: CurveRegion2[] = holeRings.length
    ? booleanCurveRegions([ring], holeRings, 'difference', tol)
    : [{ outer: ring, holes: [] }];
  let inner: CurveRegion2[] = [];
  try { inner = erodeSection(sectionRegions, t, () => false, () => 'wall', tol); }
  catch (cause) { if (cause instanceof Error && /only straight walls/.test(cause.message)) fail('CAPABILITY', cause.message); throw cause; }
  const area = (rs: readonly CurveRegion2[]) => rs.reduce((a, r) => a + regionMoments(r)[0], 0);
  if (!inner.length || area(inner) <= tol * tol) failNoHollow(fail, t, 'inside this section');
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
    for (const s of inWindow.slice(1)) section = booleanCurveRegions(section.flatMap(r => [r.outer, ...r.holes]), s.regions.flatMap(r => [r.outer, ...r.holes]), 'intersection', tol);
    let inner: CurveRegion2[] = [];
    try { inner = section.length ? erodeSection(section, t, tag => !!tag && openSides.has(tag), tag => `${at}.in.${tag ?? 'wall'}`, tol) : []; }
    catch (cause) { if (cause instanceof Error && /only straight walls/.test(cause.message)) fail('CAPABILITY', cause.message); throw cause; }
    if (inner.length && openSides.size) {
      const insideSection = booleanCurveRegions(ringsOfRegions(inner), ringsOfRegions(section), 'intersection', tol);
      if (!insideSection.length || insideSection.reduce((a, r) => a + regionMoments(r)[0], 0) <= tol * tol) inner = [];
    }
    if (inner.length) pieces.push({ z0, z1, regions: inner });
  }
  if (!pieces.length) failNoHollow(fail, t);
  let hollow = prismaticExtrude(pieces[0].regions.flatMap(r => [r.outer, ...r.holes]), pieces[0].z0, pieces[0].z1);
  for (const p of pieces.slice(1)) hollow = booleanPrismatic(hollow, prismaticExtrude(p.regions.flatMap(r => [r.outer, ...r.holes]), p.z0, p.z1), 'union');
  // Its floor and ceiling, and the steps between (the offset ledges), are named after the shell.
  const levels = [...new Set(hollow.slabs.flatMap(s => [s.z0, s.z1]))].sort((a, b) => a - b), all = pieces.flatMap(p => p.regions);
  const caps = levels.map((z, k) => ({ z, regions: all, tag: k === 0 ? `${at}.floor` : k === levels.length - 1 ? `${at}.ceiling` : `${at}.step${k}` }));
  return { hollow: { ...hollow, caps }, sides, tops, bottoms };
}
