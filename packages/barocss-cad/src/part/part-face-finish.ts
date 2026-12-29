// Native-face finishing cases moved unchanged from part-model.ts. Runtime helpers stay with their original owner.
import { type Brep, coedgeStartVertex, isNurbsFace, checkBrepStrict } from '../brep/brep-core.js';
import { kernelDiagnosticOf, makeDiagnostic } from '../core/barocss-error.js';
import { rejectFacetedSolid } from './part-model-geometry-utils.js';
import { faceGeometry } from '../brep/analytic-boolean.js';
import { prismaticFromProfile, type PrismaticSolid } from '../features/prismatic-solid.js';
import { isMeshBrepError } from '../mesh/mesh-brep.js';
function rethrowThreadError(cause: unknown, fail: Tools['fail']): never {
  if (cause instanceof RangeError || isMeshBrepError(cause)) fail('PARAMETER', cause.message);
  throw cause;
}
function checkFlankAngle(flankAngle: number, fail: Tools['fail']): void {
  if (!Number.isFinite(flankAngle) || flankAngle <= 0 || flankAngle >= 180) {
    fail('PARAMETER', `[THREAD_FLANK_ANGLE] flankAngle must lie strictly between 0 and 180 degrees`);
  }
}
import { threadSolid, parseThreadToleranceClass, threadFundamentalHeight } from '../features/thread-solid.js';
import {
  checkCosmeticThreadDiameter,
  compute60DegExternalMinorDiameterMM,
  compute60DegInternalMinorDiameterMM,
  compute60DegPitchDiameterMM,
  parseThreadDesignation,
  type CadPartCosmeticThread,
  type ParsedThreadDesignation,
  type ThreadMode,
} from '../features/thread-standards.js';
import {
  buildKnurlSleeveBrep, FaceKnurlError,
  type KnurlMode, type KnurlPattern,
} from '../features/face-knurl.js';
import {
  buildFaceDomeSolid, extractPlanarFaceNurbsRim2D, extractPlanarFacesLoop2D, FaceDomeError,
  type FaceDomeDirection, type FaceDomeShape,
} from '../features/face-dome.js';
import { extractPlanarFaceRegion2D } from '../features/cell-grid-custom.js';
import {
  buildSingleCrushRibBrep, CrushRibError,
  type CrushRibProfile,
} from '../features/crush-rib.js';
import { add, cross, dot, len, scale, sub, unit, dist, dotSub, neg, unitCross, div3, clone3 } from '../core/vec3.js';
import { transformBrep, type BrepAffine } from '../brep/brep-transform.js';
import type { XY } from '../brep/curved-arrangement.js';
import type { Point } from '../types.js';
import type { ProfileSegmentInput } from '../features/extruded-profile-solid.js';
import type { CadPartDim, CadPartFeature, CadPartPoint2, Part, Result, Solid } from './part-types.js';
import { isRecord } from './part-runtime.js';
import type { Tools } from './part-model.js';
import { draftBoxCorner, draftBoxHinge } from './part-box-draft.js';
import { draftOriginalHexagonWalls } from '../features/hexagon-draft.js';
import { draftPlanarWallGroup } from '../features/planar-group-draft.js';
import { draftOpenShelledPrism } from '../features/shelled-prism-draft.js';
import { draftTangentCurvedWallGroup } from '../features/tangent-curved-draft.js';
import { draftTwoSidedPartingPlane } from '../features/parting-draft.js';
import { draftRotatedBoxHinge } from './part-rotated-box-draft.js';
import { draftRotatedPolygonHinge, type RotatedPivotStock } from './part-rotated-polygon-draft.js';
import { pivotPrismWall } from '../features/prism-wall-offset.js';
import { draftAnnularBoreWallIfAdmitted, draftAnnularOuterWallIfAdmitted, draftAnnularWallsIfAdmitted, draftCircularWallIfAdmitted } from '../features/bored-cap-offset.js';
import { indexById, indexFieldById, isFiniteNum, incMapCount } from '../core/kernel-ssot-utils.js';

// Private structural contract. Original functions retain their caches, profiling and closure state.
interface FaceFinishHelpers {
  readonly CadPartLimits: { readonly edges: number };
  readonly brepOf: (part: Part, id: string) => Brep;
  readonly namedFaceTargetBrep: (t: Tools, target: unknown, part: Part) => Brep;
  readonly originalRectangularPrism: (target: unknown, part: Part, t: Tools, label: string) => boolean;
  readonly originalPolygonPrism: (target: unknown, part: Part, t: Tools, label: string) => boolean;
  readonly rotatedOriginalPrism: (target: unknown, part: Part, t: Tools, label: string) => RotatedPivotStock | undefined;
  readonly bounds: (solid: Solid) => { min: Point; max: Point };
  readonly boxSolid: (min: Point, max: Point, tag: string) => Solid;
  readonly boolean: (a: Solid, b: Solid, op: 'union' | 'difference' | 'intersection', at: string, edgeFitTolerance?: number) => Solid;
  readonly empty: (solid: Solid) => boolean;
  readonly exactVolume: (solid: Solid) => number;
  readonly faceVertices: (brep: Brep, face: string) => Point[];
  readonly affine: (solid: Solid, matrix: BrepAffine['matrix'], origin: readonly number[], rename?: ((name: string) => string) | string) => Solid;
  readonly draftWedge: (prism: PrismaticSolid, u0: number, u1: number, v0: number, v1: number, neutral: number,
    angle: number, frame: BrepAffine['matrix'], origin: Point, tag: string) => Solid;
}
const parseOptionalThreadToleranceClass = (raw: unknown, fail: Tools['fail']): string | undefined => {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || !parseThreadToleranceClass(raw)) {
    fail('PARAMETER', `[THREAD_TOLERANCE_CLASS] invalid ISO metric tolerance class ${JSON.stringify(raw)}`);
  }
  return raw.trim();
};
const one = (s: Solid): Result => ({ kind: 'solid', parts: [{ solid: s }] });

function resolveCylinderFinishFace(
  brep: Brep,
  name: string,
  expectedOut: 1 | -1,
  codePrefix: '[FACE_KNURL_FACE]' | '[CRUSH_RIB_FACE]',
  kindLabel: string,
  fail: Tools['fail'],
) {
  const group = brep.faces.filter(x => x.name === name || (x.name ?? '').split('#')[0] === name);
  if (!group.length) return fail('REFERENCE', `no face ${name} on the target`);
  const g = faceGeometry(group[0]);
  if (g.kind !== 'cylinder') return fail('CAPABILITY', `${codePrefix} ${name} is not a cylindrical face`);
  if (g.out !== expectedOut) {
    return fail(
      'CAPABILITY',
      expectedOut === 1
        ? `${codePrefix} ${kindLabel} requires an external cylindrical face, not an internal bore`
        : `${codePrefix} ${kindLabel} require an internal cylindrical bore face, not an external shaft`,
    );
  }
  for (const x of group.slice(1)) {
    const h = faceGeometry(x);
    if (h.kind !== 'cylinder' || Math.abs(h.r - g.r) > 1e-9 * Math.max(1, g.r) || Math.abs(Math.abs(dot(unit(h.a), unit(g.a))) - 1) > 1e-12 || len(cross(sub(h.c, g.c), unit(g.a))) > 1e-9 * Math.max(1, g.r) || h.out !== g.out) {
      fail('CAPABILITY', `${codePrefix} the faces named ${name} are not one cylinder`);
    }
  }
  const loops = new Set(group.flatMap(x => x.loops));
  const k0 = [0, 1, 2].reduce((m, k) => (Math.abs(g.a[k]) > Math.abs(g.a[m]) ? k : m), 0);
  const a = unit(g.a[k0] < 0 ? neg(g.a) : g.a);
  const R = g.r;
  const points = indexFieldById(brep.vertices, 'point');
  const edges = indexById(brep.edges);
  const own = brep.coedges.filter(c => loops.has(c.loop));
  const tOf = (q: Point) => dotSub(q, g.c, a);
  const ts = own.flatMap(c => edges.get(c.edge)!.vertices.map(v => tOf(points.get(v)!)));
  const t0 = Math.min(...ts), t1 = Math.max(...ts), L = t1 - t0;
  const tol = 1e-7 * Math.max(1, R, L);
  const e1 = Math.abs(a[2] - 1) <= 1e-15
    ? [1, 0, 0] as Point
    : unitCross(Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], a);
  const e2 = cross(a, e1);
  const m: BrepAffine['matrix'] = [e1[0], e2[0], a[0], e1[1], e2[1], a[1], e1[2], e2[2], a[2]];
  const o: Point = [g.c[0], g.c[1], g.c[2]];
  return { g, a, R, t0, t1, L, tol, m, o };
}

function buildFacesByEdgeMap(
  worldBrep: Brep,
  worldLoops: ReadonlyMap<string, Brep['loops'][number]>,
  worldCoedges: ReadonlyMap<string, Brep['coedges'][number]>,
): Map<string, Brep['faces'][number][]> {
  const facesByEdge = new Map<string, Brep['faces'][number][]>();
  for (const face of worldBrep.faces) {
    for (const lid of face.loops) {
      for (const cid of worldLoops.get(lid)!.coedges) {
        const eid = worldCoedges.get(cid)!.edge;
        const arr = facesByEdge.get(eid) ?? [];
        arr.push(face);
        facesByEdge.set(eid, arr);
      }
    }
  }
  return facesByEdge;
}

function originalExtrudeDraftAuthor(reference: unknown, part: Part, t: Tools, label: string) {
  const owner = t.ref(reference, label), author = owner.author;
  if (author?.kind !== 'extrude' || owner.result.kind !== 'solid' || owner.result.parts.length !== 1 || owner.result.parts[0] !== part
    || (author.draft !== undefined && author.draft !== 0)) return undefined;
  return author;
}

function originalCircularDraftStock(reference: unknown, part: Part, t: Tools): boolean {
  const author = originalExtrudeDraftAuthor(reference, part, t, 'Circular Draft stock');
  if (!author || part.solid.kind !== 'upright') return false;
  const sketch = t.ref(author.sketch, 'Circular Draft sketch'), source = sketch.author;
  if (source?.kind !== 'sketch' || source.profile !== 'circle' || source.plane !== undefined || source.holes?.length || source.regions?.length
    || sketch.result.kind !== 'sketch' || sketch.result.frame || sketch.result.holes?.length || sketch.result.regions?.length) return false;
  const slabs = part.solid.solid.slabs;
  return slabs.length === 1 && slabs[0].regions.length === 1 && slabs[0].regions[0].holes.length === 0;
}

/** The literal original recipe shared by unplaced and explicitly proved XY annular Draft. */
function originalAnnularDraftSource(reference: unknown, part: Part, t: Tools) {
  const author = originalExtrudeDraftAuthor(reference, part, t, 'Inner circular Draft stock');
  if (!author
    || typeof author.height !== 'number' || !Number.isFinite(author.height) || author.height <= 0
    || (author.from !== undefined && (typeof author.from !== 'number' || !Number.isFinite(author.from)))) return undefined;
  const sketch = t.ref(author.sketch, 'Inner circular Draft sketch'), source = sketch.author;
  if (source?.kind !== 'sketch' || source.profile !== 'circle' || source.regions?.length
    || typeof source.radius !== 'number' || !Number.isFinite(source.radius) || !(source.radius > 0)
    || !Array.isArray(source.center) || source.center.length !== 2 || source.center.some(value => typeof value !== 'number' || !Number.isFinite(value))
    || source.holes?.length !== 1 || source.holes[0].length !== 1 || sketch.result.kind !== 'sketch'
    || sketch.result.regions?.length || sketch.result.holes?.length !== 1) return undefined;
  const hole = source.holes[0][0];
  if (hole.kind !== 'arc' || !hole.center.every((value, axis) => isFiniteNum(value) && value === source.center[axis])
    || !hole.start.every(value => isFiniteNum(value))) return undefined;
  return { height: author.height, from: author.from ?? 0, source, sketch: sketch.result };
}

/** One literal unplaced circle with one intrinsic coaxial full-circle hole; native charts are proved separately. */
function originalAnnularDraftStock(reference: unknown, part: Part, t: Tools): boolean {
  if (part.solid.kind !== 'upright') return false;
  const original = originalAnnularDraftSource(reference, part, t);
  if (!original || original.source.plane !== undefined || original.sketch.frame) return false;
  const { height, from } = original, slabs = part.solid.solid.slabs, slab = slabs[0];
  return slabs.length === 1 && slab.z0 === from && slab.z1 === from + height
    && slab.regions.length === 1 && slab.regions[0].holes.length === 1;
}

/** Both walls only: fresh world-upright charts under one exact authored unit XY frame, never a moved derivative. */
function originalPlacedXYAnnularDraftStock(reference: unknown, part: Part, t: Tools): boolean {
  const original = originalAnnularDraftSource(reference, part, t);
  const plane = original?.source.plane;
  if (!original || !plane) return false;
  const { height, from, sketch } = original, frame = sketch.frame, placement = part.moved;
  const reject = (): never => t.fail('CAPABILITY', 'Both circular wall Draft needs an original exact unit cardinal XY sketch frame.');
  const n = cardinalDirection(plane.normal), x = cardinalDirection(plane.xAxis);
  if (!n || !x || Math.abs(n[2]) !== 1 || x[2] !== 0 || !plane.normal.every((value, axis) => value === n[axis])
    || !plane.xAxis.every((value, axis) => value === x[axis])
    || !plane.origin.every(value => isFiniteNum(value))) return reject();
  const y = cross(n, x), expected = [x[0], y[0], n[0], x[1], y[1], n[1], x[2], y[2], n[2]];
  if (part.solid.kind !== 'upright' || !frame || !placement || placement.from.solid.kind !== 'upright' || placement.from.history || placement.from.moved
    || !frame.m.every((value, axis) => value === expected[axis] && value === placement.m[axis])
    || !frame.o.every((value, axis) => value === plane.origin[axis] && value === placement.o[axis])) return reject();
  const local = placement.from.solid.solid.slabs, world = part.solid.solid.slabs;
  const a = frame.o[2] + n[2] * from, b = frame.o[2] + n[2] * (from + height);
  if (local.length !== 1 || local[0].z0 !== from || local[0].z1 !== from + height
    || local[0].regions.length !== 1 || local[0].regions[0].holes.length !== 1
    || world.length !== 1 || world[0].z0 !== Math.min(a, b) || world[0].z1 !== Math.max(a, b)
    || world[0].regions.length !== 1 || world[0].regions[0].holes.length !== 1) return reject();
  return true;
}

interface CardinalCircularStock { readonly matrix: BrepAffine['matrix']; readonly axis: 0 | 1 | 2; readonly sign: 1 | -1; readonly retainedCardinalTrims: boolean }

/** Read raw authored directions before frameOf's normalization and near-axis snapping. */
function cardinalDirection(vector: readonly number[]): Point | undefined {
  if (vector.length !== 3 || vector.some(value => !Number.isFinite(value)) || vector.filter(value => value !== 0).length !== 1) return undefined;
  const axis = vector.findIndex(value => value !== 0);
  if (!(Math.abs(vector[axis]) > 1e-12)) return undefined;
  return vector.map(value => value === 0 ? 0 : Math.sign(value)) as Point;
}

/** Prove the authored cardinal placement, including its raw axes before frameOf's near-axis snapping. */
function cardinalCircularDraftStock(reference: unknown, part: Part, t: Tools): CardinalCircularStock | undefined {
  const owner = t.ref(reference, 'Cardinal circular Draft stock'), author = owner.author;
  if (author?.kind !== 'extrude' || (author.op !== undefined && author.op !== 'new') || owner.result.kind !== 'solid' || owner.result.parts.length !== 1 || owner.result.parts[0] !== part
    || (author.draft !== undefined && author.draft !== 0)) return undefined;
  const sketch = t.ref(author.sketch, 'Cardinal circular Draft sketch'), source = sketch.author;
  if (source?.kind !== 'sketch' || source.profile !== 'circle' || source.plane === undefined || source.holes?.length || source.regions?.length
    || sketch.result.kind !== 'sketch' || !sketch.result.frame || sketch.result.holes?.length || sketch.result.regions?.length) return undefined;
  const frame = sketch.result.frame;
  const xy = frame.m[8] === 1 || frame.m[8] === -1;
  const reject = (): never => t.fail('CAPABILITY', `Circular wall Draft needs an original exact cardinal ${xy ? 'XY' : 'non-XY'} sketch frame.`);
  const n = cardinalDirection(source.plane.normal), x = cardinalDirection(source.plane.xAxis);
  if (!n || !x || dot(n, x) !== 0) return reject();
  const y = cross(n, x), expected = [x[0], y[0], n[0], x[1], y[1], n[1], x[2], y[2], n[2]];
  const placement = part.moved;
  if (part.solid.kind !== (xy ? 'upright' : 'brep') || !placement || placement.from.solid.kind !== 'upright' || placement.from.history || placement.from.moved
    || !frame.m.every((v, i) => v === expected[i] && v === placement.m[i]) || !frame.o.every((v, i) => v === placement.o[i])) return reject();
  const slabs = placement.from.solid.solid.slabs;
  if (slabs.length !== 1 || slabs[0].regions.length !== 1 || slabs[0].regions[0].holes.length) return reject();
  // XY placements remain upright and materialize native charts in world Z, independently of the
  // authored in-plane basis or normal sign. Their fresh trims keep the incumbent exact comparison.
  if (xy) return { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], axis: 2, sign: 1, retainedCardinalTrims: false };
  const axis = n[0] !== 0 ? 0 : 1;
  return { matrix: frame.m, axis, sign: n[axis] as 1 | -1, retainedCardinalTrims: true };
}

/** Permute the actual world stock without subtracting origin; transfer changed geometry by the original IDs. */
function draftCardinalCircularWalls(world: Brep, stock: CardinalCircularStock, names: readonly string[], angle: number,
  positivePull: boolean, neutral: number, fail: Tools['fail']): Brep {
  const m = stock.matrix, transpose: BrepAffine['matrix'] = [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
  const local = transformBrep(world, { matrix: transpose });
  const pull = (positivePull ? 1 : -1) * stock.sign === 1 ? 'z' : '-z';
  const made = draftCircularWallIfAdmitted(local, names, angle, pull, stock.sign * neutral, stock.retainedCardinalTrims);
  if (!made) return fail('CAPABILITY', 'Circular wall Draft needs both distinct original native halves with their complete cardinal-plane trims.');
  const placed = transformBrep(made, { matrix: m });
  // The producer preserves order and IDs. Return unchanged world records directly, including signed zeros.
  const result: Brep = { ...world,
    vertices: world.vertices.map((vertex, i) => made.vertices[i] === local.vertices[i] ? vertex : { ...vertex, point: placed.vertices[i].point }),
    edges: world.edges.map((edge, i) => made.edges[i] === local.edges[i] ? edge : { ...edge, curve: { ...edge.curve, controlPoints: placed.edges[i].curve.controlPoints } }),
    faces: world.faces.map((face, i) => {
      if (made.faces[i] === local.faces[i]) return face;
      const surface = placed.faces[i].surface;
      if (!isNurbsFace(face) || surface.kind !== 'surface') return fail('GEOMETRY', 'Circular wall Draft lost an original native surface.');
      return { ...face, surface: { ...face.surface, controlPoints: surface.controlPoints } };
    }),
  };
  const report = checkBrepStrict(result);
  if (!report.valid) return fail('GEOMETRY', `The cardinal circular Draft is invalid: ${report.issues[0]}`);
  return result;
}

/** Resolve the original inputs and return the original deferred finish closure. */
export function faceFinishOperation(f: CadPartFeature & Record<string, unknown>, t: Tools, k: FaceFinishHelpers): () => Result {
  const { dim, xy, solids, fail, at } = t;
  const { CadPartLimits, brepOf, bounds, boxSolid, boolean, empty, exactVolume, faceVertices, affine, draftWedge } = k;
  switch (f.kind) {
    case 'full-round': {
      const target = solids(f.target, 'target'), names = f.faces as unknown, along = f.along as unknown;
      if (!Array.isArray(names) || !names.length || names.length > CadPartLimits.edges || !names.every(x => typeof x === 'string') || new Set(names).size !== names.length) fail('INPUT', `faces must list 1 to ${CadPartLimits.edges} distinct face names`);
      if (along !== undefined && along !== 'x' && along !== 'y') fail('INPUT', 'along must be x or y');
      if (target.length !== 1) fail('REFERENCE', 'full round one part at a time (name it as id/k)');
      return () => {
        rejectFacetedSolid(target[0].solid, 'full round on mesh faces is not supported yet', fail);
        const brep = brepOf(target[0], at), edges = indexById(brep.edges), points = indexFieldById(brep.vertices, 'point'), coedges = indexById(brep.coedges);
        // Detect canonical 3-face full-round triplet [sideA, center, sideB] (in any order):
        // two opposing parallel side planes perpendicular & edge-adjacent to a single rectangular center face (#5945).
        let targetNames: string[] = names as string[];
        let tripletSideNormal: Point | null = null;
        if (targetNames.length === 3) {
          const tripletFaces = targetNames.map(nm => brep.faces.find(x => x.name === nm || (x.name ?? '').split('#')[0] === nm));
          if (tripletFaces.every(fc => fc !== undefined) && new Set(tripletFaces.map(fc => fc!.id)).size === 3) {
            const tripletGeoms = tripletFaces.map(fc => faceGeometry(fc!));
            if (tripletGeoms.every(g => g.kind === 'plane')) {
              const loopById = indexById(brep.loops);
              const edgeSetOf = (fc: typeof brep.faces[number]) => new Set(
                fc.loops.flatMap(lid => (loopById.get(lid)?.coedges ?? []).map(cid => coedges.get(cid)!.edge)),
              );
              const eSets = tripletFaces.map(fc => edgeSetOf(fc!));
              const sharesEdge = (i: number, j: number) => [...eSets[i]].some(eid => eSets[j].has(eid));
              const normals = tripletGeoms.map(g => unit((g as { n: Point }).n));
              for (let ci = 0; ci < 3; ci++) {
                const ai = (ci + 1) % 3, bi = (ci + 2) % 3;
                if (
                  dot(normals[ai], normals[bi]) <= -1 + 1e-5 &&
                  Math.abs(dot(normals[ai], normals[ci])) <= 1e-5 &&
                  Math.abs(dot(normals[bi], normals[ci])) <= 1e-5 &&
                  sharesEdge(ci, ai) &&
                  sharesEdge(ci, bi)
                ) {
                  targetNames = [targetNames[ci]];
                  tripletSideNormal = normals[ai];
                  break;
                }
              }
            }
          }
        }
        // Each face's rectangle, read from the body as it was (before any round) in its own right-handed
        // orthonormal frame (ex, ey, n) where n is the face's outward unit normal.
        const rounds = targetNames.map(name => {
          const face = brep.faces.find(x => x.name === name || (x.name ?? '').split('#')[0] === name);
          if (!face) return fail('REFERENCE', `no face ${name} on the target`);
          const g = faceGeometry(face);
          if (g.kind !== 'plane') return fail('CAPABILITY', `[FULL_ROUND_FACE] ${name} is not a planar face`);
          if (face.loops.length !== 1) fail('CAPABILITY', `[FULL_ROUND_FACE] ${name} has holes`);
          const loop = brep.loops.find(l => l.id === face.loops[0])!;
          const ring = loop.coedges.map(id => { const c = coedges.get(id)!, e = edges.get(c.edge)!; if (e.curve.degree !== 1 || e.curve.controlPoints.length !== 2) fail('CAPABILITY', `[FULL_ROUND_FACE] ${name} has a curved edge`); return points.get(coedgeStartVertex(c, e))!; });
          const n = unit(g.n);
          const tol = 1e-8 * Math.max(1, ...ring.flat().map(Math.abs));
          if (ring.length !== 4) fail('CAPABILITY', `[FULL_ROUND_FACE] ${name} is not a rectangle`);
          const e0 = sub(ring[1], ring[0]), e1 = sub(ring[2], ring[1]), e2 = sub(ring[3], ring[2]), e3 = sub(ring[0], ring[3]);
          const L0 = len(e0), L1 = len(e1);
          if (!(Number.isFinite(L0) && Number.isFinite(L1) && L0 > tol && L1 > tol)
            || len(add(e0, e2)) > tol || len(add(e1, e3)) > tol) {
            fail('CAPABILITY', `[FULL_ROUND_FACE] ${name} is not a rectangle`);
          }
          const u0 = scale(e0, 1 / L0), u1 = scale(e1, 1 / L1);
          if (Math.abs(dot(u0, u1)) > 1e-7 || Math.abs(dot(u0, n)) > 1e-7 || Math.abs(dot(u1, n)) > 1e-7
            || !ring.every(q => Math.abs(dotSub(q, ring[0], n)) <= tol)) {
            fail('CAPABILITY', `[FULL_ROUND_FACE] ${name} is not a rectangle`);
          }
          const pickEx = (a: Point, b: Point): Point => {
            const ax = Math.abs(a[0]), bx = Math.abs(b[0]);
            if (Math.abs(ax - bx) > 1e-9) return ax > bx ? a : b;
            const ay = Math.abs(a[1]), by = Math.abs(b[1]);
            if (Math.abs(ay - by) > 1e-9) return ay > by ? a : b;
            return a;
          };
          let ex = unit(sub(pickEx(u0, u1), scale(n, dot(pickEx(u0, u1), n))));
          const dom = Math.abs(ex[0]) >= Math.abs(ex[1]) && Math.abs(ex[0]) >= Math.abs(ex[2])
            ? 0 : (Math.abs(ex[1]) >= Math.abs(ex[2]) ? 1 : 2);
          if (ex[dom] < 0) ex = neg(ex);
          const ey = unitCross(n, ex);
          const xs = ring.map(q => dotSub(q, ring[0], ex)), ys = ring.map(q => dotSub(q, ring[0], ey));
          const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
          const Lx = x1 - x0, Ly = y1 - y0;
          const baseOrigin = add(add(ring[0], scale(ex, x0)), scale(ey, y0));
          let inferredAlong: 'x' | 'y' | undefined;
          if (tripletSideNormal) {
            inferredAlong = Math.abs(dot(ex, tripletSideNormal)) < Math.abs(dot(ey, tripletSideNormal)) ? 'x' : 'y';
            if (along !== undefined && along !== inferredAlong) {
              fail('CAPABILITY', `[FULL_ROUND_FACE] full_round along=${along} conflicts with side faces spanning across ${inferredAlong === 'x' ? 'y' : 'x'}`);
            }
          }
          const dir = along ?? inferredAlong ?? (Lx >= Ly ? 'x' : 'y');
          const alongAxis = dir === 'x' ? ex : ey;
          const acrossAxis = dir === 'x' ? ey : neg(ex);
          const startOrigin = dir === 'x' ? baseOrigin : add(baseOrigin, scale(ex, Lx));
          const L = dir === 'x' ? Lx : Ly;
          const W = dir === 'x' ? Ly : Lx;
          return { name, alongAxis, acrossAxis, n, startOrigin, L, W, r: W / 2 };
        });
        let out = target[0].solid;
        rounds.forEach((q, k) => {
          // The corner material above the round, in local (across, normal), extruded along the face:
          // up one side, over the top, down the other and back over the half circle.
          // Frame columns (acrossAxis, n, alongAxis) are a cyclic permutation of right-handed (alongAxis, acrossAxis, n), det = +1.
          const outer: ProfileSegmentInput[] = [
            { kind: 'line', start: [0, -q.r] },
            { kind: 'line', start: [0, q.r] },
            { kind: 'line', start: [q.W, q.r] },
            { kind: 'arc', start: [q.W, -q.r], center: [q.r, -q.r], direction: 'ccw' },
          ];
          const m: BrepAffine['matrix'] = [
            q.acrossAxis[0], q.n[0], q.alongAxis[0],
            q.acrossAxis[1], q.n[1], q.alongAxis[1],
            q.acrossAxis[2], q.n[2], q.alongAxis[2],
          ];
          const tool = affine(
            { kind: 'upright', solid: prismaticFromProfile({ outer, height: q.L, from: 0, tag: `${at}.round${k}` }) },
            m,
            q.startOrigin,
            nName => nName === `${at}.round${k}.side3` ? `${at}.round${k}` : nName,
          );
          // Open sides: no material just outside either side, a radius deep, from the round's foot to the top (a plate
          // under the face, or a neighbour within the radius, would be grooved by the cut).
          for (const [s0, s1] of [[-q.r, 0], [q.W, q.W + q.r]]) {
            const strip = affine(boxSolid([s0, -q.r, 0], [s1, 0, q.L], `${at}.clear${k}`), m, q.startOrigin);
            const beside = boolean(out, strip, 'intersection', at);
            if (!empty(beside) && exactVolume(beside) > 1e-9 * exactVolume(strip)) fail('GEOMETRY', `[FULL_ROUND_NOT_CLEAR] the full round of ${q.name} needs its sides open ${+q.r.toPrecision(9)} mm down from it: material stands beside it`);
          }
          const before = exactVolume(out), next = boolean(out, tool, 'difference', at), pieces = next.kind === 'brep' ? next.brep.bodies.length : 1;
          const took = before - (empty(next) ? 0 : exactVolume(next)), want = q.L * q.W ** 2 * (4 - Math.PI) / 8;
          if (pieces !== 1 || Math.abs(took - want) > 1e-8 * Math.max(want, before)) fail('GEOMETRY', `[FULL_ROUND_NOT_CLEAR] the full round of ${q.name} would take ${+took.toPrecision(9)} mm³, not the ${+want.toPrecision(9)} its top holds: its sides must drop at least ${+q.r.toPrecision(9)} mm and nothing may stand above it`);
          out = next;
        });
        return one(out);
      };
    }
    case 'face-thread': {
      const target = solids(f.target, 'target'), name = f.face;
      const mode: ThreadMode = f.mode === undefined ? 'modeled' : f.mode as ThreadMode;
      if (mode !== 'modeled' && mode !== 'cosmetic') {
        fail('INPUT', 'face-thread mode must be "cosmetic" or "modeled"');
      }
      let parsedDesig: ParsedThreadDesignation | null = null;
      if (f.designation !== undefined) {
        if (typeof f.designation !== 'string' || !f.designation.trim()) {
          fail('PARAMETER', `[THREAD_DESIGNATION_INVALID] designation must be a non-empty string`);
        }
        const parsed = parseThreadDesignation(f.designation);
        if (!parsed.ok) return fail('PARAMETER', `[THREAD_DESIGNATION_INVALID] ${parsed.message}`);
        parsedDesig = parsed.spec;
      }
      if (f.pitch === undefined && !parsedDesig) {
        fail('INPUT', 'face-thread requires either pitch or a standard designation');
      }
      const p = f.pitch !== undefined ? dim(f.pitch as CadPartDim, 'pitch', true) : parsedDesig!.pitchMM;
      const nominal = f.diameter !== undefined
        ? dim(f.diameter as CadPartDim, 'diameter', true)
        : (parsedDesig ? parsedDesig.majorDiameterMM : null);
      const want = f.length === undefined ? null : dim(f.length as CadPartDim, 'length', true);
      const end = f.end ?? '+', relief = f.relief === undefined ? p : dim(f.relief as CadPartDim, 'relief'), clearance = f.clearance === undefined ? null : dim(f.clearance as CadPartDim, 'clearance');
      const flankAngle = f.flankAngle !== undefined
        ? dim(f.flankAngle as CadPartDim, 'flankAngle')
        : (parsedDesig ? parsedDesig.flankAngleDeg : 60);
      const startOffset = f.startOffset === undefined ? 0 : dim(f.startOffset as CadPartDim, 'startOffset');
      const toleranceClass = parseOptionalThreadToleranceClass(f.toleranceClass, fail) ?? parsedDesig?.toleranceClass;
      if (f.flankAngle !== undefined) checkFlankAngle(flankAngle, fail);
      if (!(Number.isFinite(startOffset) && startOffset >= 0)) {
        fail('PARAMETER', `[THREAD_START_OFFSET] startOffset must be non-negative`);
      }
      if (typeof name !== 'string' || !name) fail('INPUT', 'face must name a cylindrical face');
      if (end !== '+' && end !== '-') fail('INPUT', "end must be '+' or '-'");
      const hand = f.hand ?? (parsedDesig?.hand ?? 'right');
      if (hand !== 'right' && hand !== 'left') fail('INPUT', 'hand must be right or left');
      if (!(relief >= 0)) fail('INPUT', 'relief must not be negative');
      if (clearance !== null && !(clearance >= 0 && clearance < p / 4)) fail('INPUT', 'clearance must be at least 0 and below a quarter of the pitch');
      if (target.length !== 1) fail('REFERENCE', 'thread one part at a time (name it as id/k)');
      return () => {
        const source = target[0].solid;
        rejectFacetedSolid(source, 'a thread on mesh faces is not supported yet', fail);
        // The face by its name: a whole cylinder is often kept as its halves (`#1`, `#2`), one surface between them.
        const brep = brepOf(target[0], at), group = brep.faces.filter(x => x.name === name || (x.name ?? '').split('#')[0] === name);
        if (!group.length) return fail('REFERENCE', `no face ${name} on the target`);
        const g = faceGeometry(group[0]);
        if (g.kind !== 'cylinder') return fail('CAPABILITY', `[FACE_THREAD_FACE] ${name} is not a cylindrical face`);
        for (const x of group.slice(1)) {
          const h = faceGeometry(x);
          if (h.kind !== 'cylinder' || Math.abs(h.r - g.r) > 1e-9 * Math.max(1, g.r) || Math.abs(Math.abs(dot(unit(h.a), unit(g.a))) - 1) > 1e-12 || len(cross(sub(h.c, g.c), unit(g.a))) > 1e-9 * Math.max(1, g.r) || h.out !== g.out) fail('CAPABILITY', `[FACE_THREAD_FACE] the faces named ${name} are not one cylinder`);
        }
        const inGroup = new Set(group.map(x => x.id)), loops = new Set(group.flatMap(x => x.loops));
        // The axis, its largest component positive; t: the distance along it from the face's axis point.
        const k0 = [0, 1, 2].reduce((m, k) => Math.abs(g.a[k]) > Math.abs(g.a[m]) ? k : m, 0), a = unit(g.a[k0] < 0 ? neg(g.a) : g.a), R = g.r;
        const points = indexFieldById(brep.vertices, 'point'), edges = indexById(brep.edges), loopFace = indexFieldById(brep.loops, 'face');
        const own = brep.coedges.filter(c => loops.has(c.loop)), uses = new Map<string, number>();
        for (const c of own) incMapCount(uses, c.edge);
        const tOf = (q: Point) => dotSub(q, g.c, a), radial = (q: Point) => dist(sub(q, g.c), scale(a, tOf(q)));
        const ts = own.flatMap(c => edges.get(c.edge)!.vertices.map(v => tOf(points.get(v)!))), t0 = Math.min(...ts), t1 = Math.max(...ts), L = t1 - t0, tol = 1e-7 * Math.max(1, R, L);
        // Whole round: every edge it does not share with itself (a seam) is a circle in one of its end planes.
        const boundary = [...uses].filter(([, n]) => n === 1).map(([id]) => edges.get(id)!);
        const atEnd = (t: number) => Math.abs(t - t0) <= tol ? 0 : Math.abs(t - t1) <= tol ? 1 : -1;
        if (!(L > tol) || boundary.some(e => { const [u, v] = e.vertices.map(id => atEnd(tOf(points.get(id)!))); return u < 0 || u !== v; })) fail('CAPABILITY', `[FACE_THREAD_FACE] ${name} is not a whole round face between two end circles`);
        if (startOffset > L + tol || L - startOffset < p - tol) {
          fail('PARAMETER', `[THREAD_START_OFFSET] startOffset ${+startOffset.toPrecision(9)} leaves less than one pitch on face length ${+L.toPrecision(9)}`);
        }
        const avail = L - startOffset;
        const span = want ?? avail;
        if (span < p - tol) fail('PARAMETER', `[FACE_THREAD_SIZE] thread length (${+span.toPrecision(9)}) must be at least one pitch (${+p.toPrecision(9)})`);
        if (startOffset + span > L + tol) fail('PARAMETER', `[FACE_THREAD_SIZE] startOffset (${+startOffset.toPrecision(9)}) + length (${+span.toPrecision(9)}) is longer than the face (${+L.toPrecision(9)})`);
        const r0 = end === '+' ? t1 - startOffset - span : t0 + startOffset, r1 = end === '+' ? t1 - startOffset : t0 + startOffset + span;
        const external = g.out === 1;
        const threadMeta = (diam: number) => ({
          diameter: diam,
          pitch: p,
          flankAngle,
          startOffset,
          ...(toleranceClass !== undefined ? { toleranceClass } : {}),
          hand: hand as 'right' | 'left',
          external,
        });

        // Cosmetic mode (#3858): zero B-Rep geometry mutation; attach validated thread metadata + mismatch warnings.
        if (mode === 'cosmetic') {
          const measuredDiam = 2 * R;
          const majorDiam = nominal ?? (external ? measuredDiam : measuredDiam + p);
          const effectiveSpec: ParsedThreadDesignation = parsedDesig ?? {
            raw: `M${+majorDiam.toPrecision(6)}x${+p.toPrecision(6)}`,
            designation: `M${+majorDiam.toPrecision(6)}x${Number.isInteger(p) ? `${p}.0` : String(p)}${toleranceClass ? `-${toleranceClass}` : ''}${hand === 'left' ? ' LH' : ''}`,
            series: 'iso-metric',
            standardRef: 'ISO 261',
            sizeLabel: `M${+majorDiam.toPrecision(6)}`,
            majorDiameterMM: majorDiam,
            pitchMM: p,
            pitchDiameterMM: compute60DegPitchDiameterMM(majorDiam, p),
            minorDiameterMM: compute60DegInternalMinorDiameterMM(majorDiam, p),
            externalMinorDiameterMM: compute60DegExternalMinorDiameterMM(majorDiam, p),
            tapDrillMM: Math.round((majorDiam - p) * 1000) / 1000,
            flankAngleDeg: flankAngle,
            tapered: false,
            hand,
            ...(toleranceClass ? { toleranceClass } : {}),
            fromCatalog: false,
          };
          const warnings = checkCosmeticThreadDiameter(effectiveSpec, measuredDiam, !external);
          const cosmeticEntry: CadPartCosmeticThread = Object.freeze({
            featureId: at,
            face: name,
            designation: effectiveSpec.designation,
            standard: effectiveSpec.series,
            majorDiameterMM: effectiveSpec.majorDiameterMM,
            pitchMM: p,
            pitchDiameterMM: effectiveSpec.pitchDiameterMM,
            minorDiameterMM: effectiveSpec.minorDiameterMM,
            externalMinorDiameterMM: effectiveSpec.externalMinorDiameterMM,
            tapDrillMM: effectiveSpec.tapDrillMM,
            flankAngleDeg: flankAngle,
            internal: !external,
            hand,
            tapered: effectiveSpec.tapered,
            ...(toleranceClass !== undefined ? { toleranceClass } : {}),
            effectiveDepthMM: Math.round(span * 1e6) / 1e6,
            startOffsetMM: Math.round(startOffset * 1e6) / 1e6,
            end,
            fullLength: want === null && startOffset <= tol,
            axisOrigin: [g.c[0], g.c[1], g.c[2]] as Point,
            axisDirection: clone3(a) as Point,
            measuredDiameterMM: Math.round(measuredDiam * 1e6) / 1e6,
            tStart: r0,
            tEnd: r1,
            warnings,
          });
          const inherited = (target[0].cosmeticThreads ?? []).filter(ct => ct.face !== name);
          const mergedCosmetic = Object.freeze([...inherited, cosmeticEntry]);
          const prevDiagnostics = target[0].diagnostics ?? [];
          const newDiagnostics = warnings.map(w => Object.freeze({ code: w.code, message: w.message, warning: true as const }));
          const mergedDiagnostics = prevDiagnostics.length || newDiagnostics.length
            ? Object.freeze([...prevDiagnostics, ...newDiagnostics])
            : undefined;
          return {
            kind: 'solid',
            parts: [{
              ...target[0],
              solid: source,
              thread: threadMeta(effectiveSpec.majorDiameterMM),
              cosmeticThreads: mergedCosmetic,
              ...(mergedDiagnostics ? { diagnostics: mergedDiagnostics } : {}),
            }],
          };
        }

        // Each end: what lies beyond it, from the faces met there — outward (a shoulder, the plate a hole opens in),
        // or not; flat: a plane square to the axis.
        const beyond = [0, 1].map(side => {
          const met = new Set(boundary.filter(e => atEnd(tOf(points.get(e.vertices[0])!)) === side).flatMap(e => brep.coedges.filter(c => c.edge === e.id).map(c => loopFace.get(c.loop)!)).filter(id => !inGroup.has(id)));
          const faces = brep.faces.filter(x => met.has(x.id)), corners = faces.flatMap(x => faceVertices(brep, x.id));
          const outward = corners.some(q => radial(q) > R + tol), flat = faces.length > 0 && faces.every(x => { const h = faceGeometry(x); return h.kind === 'plane' && Math.abs(Math.abs(dot(h.n, a)) - 1) <= 1e-9; });
          return { outward, flat };
        });
        // A range end on a face end takes that end's kind; one inside the face meets the face going on (outward-free, not flat).
        const kindAt = (t: number) => { const side = atEnd(t); return side < 0 ? { outward: false, flat: false } : beyond[side]; };
        const ends = [kindAt(r0), kindAt(r1)];
        // Local frame: Z along the axis from its point g.c (identity for +Z, to keep upright tools upright).
        const e1 = Math.abs(a[2] - 1) <= 1e-15 ? [1, 0, 0] as Point : unitCross(Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], a), e2 = cross(a, e1);
        const m: BrepAffine['matrix'] = [e1[0], e2[0], a[0], e1[1], e2[1], a[1], e1[2], e2[2], a[2]], o = [g.c[0], g.c[1], g.c[2]];
        const local = (s: Solid) => affine(s, m, o);
        const rod = (d: number, lo: number, hi: number, clear = 0, internalRod = false) => {
          if (!(hi - lo >= p - tol)) fail('PARAMETER', `[FACE_THREAD_SIZE] the thread would be ${+(hi - lo).toPrecision(9)} mm long: at least a pitch (${p}) is needed`);
          let made: Brep;
          try { made = threadSolid({ id: at, diameter: d, pitch: p, center: [0, 0], seat: hi, length: hi - lo, form: 'helical', clearance: clear, ...(internalRod ? { internal: true } : {}), flankAngleDeg: flankAngle }); }
          catch (cause) { rethrowThreadError(cause, fail); }
          // (A left-hand thread: the right-hand rod mirrored through a plane holding its axis.)
          const s = local(hand === 'left' ? affine({ kind: 'brep', brep: made! }, [-1, 0, 0, 0, 1, 0, 0, 0, 1], [0, 0, 0]) : { kind: 'brep', brep: made! });
          return { solid: s, area: exactVolume(s) / (hi - lo) };
        };
        const close = (got: number, expected: number, scaleOf: number) => Math.abs(got - expected) <= 1e-7 * Math.max(expected, scaleOf);
        const before = exactVolume(source);
        const ring = (outer: number, inner: number | null, lo: number, hi: number, tag: string) => local({ kind: 'upright', solid: prismaticFromProfile({ outer: [{ kind: 'arc', start: [outer, 0], center: [0, 0], direction: 'ccw' }], ...(inner !== null ? { holes: [[{ kind: 'arc', start: [inner, 0], center: [0, 0], direction: 'ccw' }]] } : {}), height: hi - lo, from: lo, tag }) });
        const keptCosmetic = (target[0].cosmeticThreads ?? []).filter(ct => ct.face !== name);
        const cosmeticProp = keptCosmetic.length ? { cosmeticThreads: Object.freeze(keptCosmetic) } : {};
        const findOpposingCylinderR = (outDir: 1 | -1, findMin: boolean): number => {
          let best = findMin ? Infinity : -Infinity;
          for (const other of brep.faces) {
            if (inGroup.has(other.id)) continue;
            const oh = faceGeometry(other);
            if (oh.kind !== 'cylinder' || oh.out !== outDir
              || Math.abs(Math.abs(dot(unit(oh.a), a)) - 1) > 1e-6
              || len(cross(sub(oh.c, g.c), a)) > 1e-4 * Math.max(1, R)) continue;
            const tsO = faceVertices(brep, other.id).map(tOf);
            if (Math.max(...tsO) > r0 + tol && Math.min(...tsO) < r1 - tol
              && (findMin ? oh.r > R + tol && oh.r < best : oh.r < R - tol && oh.r > best)) best = oh.r;
          }
          return best;
        };
        if (!external) {
          if (nominal === null) fail('INPUT', 'a thread in a hole needs its nominal diameter: the hole is its tap drill');
          const d = nominal!;
          if (!(d / 2 > R + tol)) fail('PARAMETER', `[FACE_THREAD_SIZE] an M${d} thread is no wider than the ${+(2 * R).toPrecision(9)} mm hole`);
          // #30943: Refuse internal threads whose groove penetrates an opposing outer wall (thin-walled boss/tube).
          const grooveOuterR = d / 2, minOuterWallR = findOpposingCylinderR(1, true);
          if (minOuterWallR <= grooveOuterR + tol) {
            const wallThickness = minOuterWallR - R;
            const grooveDepth = grooveOuterR - R;
            fail(
              'GEOMETRY',
              `[THREAD_WALL_BREAKTHROUGH] internal M${d} thread groove (depth ${+grooveDepth.toPrecision(6)} mm) breaks through the ${+wallThickness.toPrecision(6)} mm wall around ${name}`,
              makeDiagnostic('THREAD_WALL_BREAKTHROUGH', [name], 'Increase outer wall thickness or reduce thread nominal diameter/pitch so the internal thread does not break through the wall.', wallThickness, grooveDepth, 'mm'),
            );
          }
          // Fill the hole over the length (a plug a pitch wider, in the wall), then cut the thread.
          const filled = boolean(source, ring(d / 2 + p, null, r0, r1, `${at}.plug`), 'union', at), added = exactVolume(filled) - before;
          if (!close(added, Math.PI * R * R * span, before)) fail('GEOMETRY', `[FACE_THREAD_NOT_CLEAR] the wall round ${name} is thinner than the thread needs (${+(d / 2 + p - R).toPrecision(9)} mm past the hole)`);
          const tap = rod(d, r0 - (ends[0].outward ? p : 0), r1 + (ends[1].outward ? p : 0), clearance ?? 0.04, true);
          const out = boolean(filled, tap.solid, 'difference', at), taken = exactVolume(filled) - exactVolume(out), pieces = out.kind === 'brep' ? out.brep.bodies.length : 1;
          if (pieces !== 1 || !close(taken, tap.area * span, before)) fail('GEOMETRY', `[FACE_THREAD_NOT_CLEAR] the thread in ${name} would take ${+taken.toPrecision(9)} mm³, not the ${+(tap.area * span).toPrecision(9)} its length holds: something stands past the hole's ends`);
          return { kind: 'solid', parts: [{ solid: out, thread: threadMeta(d), ...cosmeticProp }] };
        }
        const shaftClear = clearance ?? 0;
        if (nominal !== null && Math.abs(nominal - 2 * R) > tol) fail('PARAMETER', `[FACE_THREAD_SIZE] a thread on a ${+(2 * R).toPrecision(9)} mm shaft is M${+(2 * R).toPrecision(9)}, not M${nominal}`);
        const H = threadFundamentalHeight(p, flankAngle), rMin = R - (5 * H) / 8 - shaftClear;
        const core = Math.min(R - 0.8 * p - shaftClear, rMin - 0.25 * p);
        if (!(core > 0)) fail('PARAMETER', `[FACE_THREAD_SIZE] a ${p} mm pitch is too coarse for a ${+(2 * R).toPrecision(9)} mm shaft`);
        // #30943: Refuse external threads on hollow tubes/sleeves whose helical groove cuts through into the inner bore.
        const maxInnerBoreR = findOpposingCylinderR(-1, false);
        if (maxInnerBoreR >= rMin - tol) {
          const wallThickness = R - maxInnerBoreR;
          const grooveDepth = R - rMin;
          fail(
            'GEOMETRY',
            `[THREAD_WALL_BREAKTHROUGH] external thread groove (depth ${+grooveDepth.toPrecision(6)} mm) breaks through the ${+wallThickness.toPrecision(6)} mm hollow wall of ${name} into its inner bore`,
            makeDiagnostic('THREAD_WALL_BREAKTHROUGH', [name], 'Increase tube wall thickness (reduce inner bore radius) or choose a finer thread pitch so the groove does not sever the wall into a detached spiral coil.', wallThickness, grooveDepth, 'mm'),
          );
        }
        // A flat free end takes the thread to it; any other end leaves a relief groove at the core.
        const free = ends.map(e => !e.outward && e.flat), w = free.map(x => x ? 0 : relief);
        if (w.some((x, i) => !free[i] && !(x > 0))) fail('CAPABILITY', `[FACE_THREAD_RELIEF] the thread on ${name} ends at a shoulder or inside the face: it needs a relief groove (relief > 0)`);
        const necked = boolean(source, ring(R + p, core, r0 - (free[0] ? p : 0), r1 + (free[1] ? p : 0), `${at}.neck`), 'difference', at), cut = before - exactVolume(necked);
        if (!close(cut, Math.PI * (R * R - core * core) * span, before)) fail('GEOMETRY', `[FACE_THREAD_NOT_CLEAR] material stands round ${name} within ${+p.toPrecision(9)} mm of it: the thread has no room`);
        const thread = rod(2 * R, r0 + w[0], r1 - w[1], shaftClear, false), length = r1 - w[1] - r0 - w[0];
        const out = boolean(necked, thread.solid, 'union', at), joined = exactVolume(out) - exactVolume(necked), pieces = out.kind === 'brep' ? out.brep.bodies.length : 1;
        if (pieces !== 1 || !close(joined, (thread.area - Math.PI * core * core) * length, before)) fail('GEOMETRY', `[FACE_THREAD_NOT_CLEAR] the thread on ${name} did not join the shaft's core as one body`);
        return { kind: 'solid', parts: [{ solid: out, thread: threadMeta(2 * R), ...cosmeticProp }] };
      };
    }
    case 'face-knurl': {
      const target = solids(f.target, 'target'), name = f.face;
      if (typeof name !== 'string' || !name) fail('INPUT', 'face must name an external cylindrical face');
      if (target.length !== 1) fail('REFERENCE', 'knurl one part at a time (name it as id/k)');
      const pattern = (f.pattern ?? 'diamond') as KnurlPattern;
      if (pattern !== 'diamond' && pattern !== 'straight' && pattern !== 'diagonal-right' && pattern !== 'diagonal-left') {
        fail('PARAMETER', 'knurl pattern must be diamond, straight, diagonal-right, or diagonal-left');
      }
      const mode = (f.mode ?? 'raised') as KnurlMode;
      if (mode !== 'raised' && mode !== 'cut') {
        fail('PARAMETER', 'knurl mode must be raised or cut');
      }
      const count = f.count === undefined ? 24 : Number(f.count);
      if (!Number.isInteger(count) || count < 8 || count > 180) {
        fail('PARAMETER', 'knurl tooth count must be an integer between 8 and 180');
      }
      const depth = f.depth === undefined ? 0.6 : dim(f.depth as CadPartDim, 'depth', true);
      const helixAngle = f.helixAngle === undefined ? 30 : Number(f.helixAngle);
      if (!Number.isFinite(helixAngle) || helixAngle < 15 || helixAngle > 45) {
        fail('PARAMETER', 'knurl helixAngle must be between 15 and 45 degrees');
      }
      const wantLen = f.length === undefined ? null : dim(f.length as CadPartDim, 'length', true);
      const startOffset = f.startOffset === undefined ? undefined : dim(f.startOffset as CadPartDim, 'startOffset');
      if (startOffset !== undefined && (!Number.isFinite(startOffset) || startOffset < 0)) {
        fail('PARAMETER', 'knurl startOffset must be non-negative');
      }
      const end = (f.end ?? '+') as '+' | '-';
      if (end !== '+' && end !== '-') fail('INPUT', "knurl end must be '+' or '-'");

      return () => {
        const source = target[0].solid;
        rejectFacetedSolid(source, 'knurling on faceted mesh faces is not supported yet', fail);
        const brep = brepOf(target[0], at);
        const { R, t0, t1, L, tol, m, o } = resolveCylinderFinishFace(brep, name, 1, '[FACE_KNURL_FACE]', 'knurling', fail);
        if (!(L > 1.2 + tol)) fail('PARAMETER', 'cylindrical face is too short to knurl (minimum 1.2 mm)');

        // Leave a clean small axial inset when user leaves full-length default so sleeve caps don't sit coplanar with cylinder ends.
        // Auto-scale default startOffset on thin cylinders (1.2 < L <= 3.05 mm) to match the documented L > 1.2 mm contract (#6091).
        const targetSpan = wantLen !== null ? Math.max(1.0, wantLen) : 1.05;
        const effOffset = startOffset !== undefined
          ? startOffset
          : Math.min(1.0, Math.max(0.08, (L - targetSpan) * 0.5));
        const maxAvail = L - effOffset;
        if (!(maxAvail >= 1.0)) fail('PARAMETER', `startOffset (${effOffset} mm) leaves less than 1.0 mm on face length ${+L.toFixed(2)} mm`);
        const span = wantLen !== null
          ? wantLen
          : startOffset === undefined
            ? Math.max(1.0, L - 2 * effOffset)
            : Math.max(1.0, maxAvail - (effOffset > 0 ? Math.min(effOffset, maxAvail * 0.25) : Math.min(0.25, Math.max(0.05, (maxAvail - 1.0) * 0.5))));
        if (effOffset + span > L + tol) {
          fail('PARAMETER', `knurl startOffset (${effOffset} mm) + length (${span} mm) exceeds face length (${+L.toFixed(2)} mm)`);
        }

        let r0 = end === '+' ? t1 - effOffset - span : t0 + effOffset;
        let r1 = end === '+' ? t1 - effOffset : t0 + effOffset + span;
        // Keep a tiny non-coplanar margin from exact cylinder ends when touching t0/t1
        const capEps = Math.min(0.05, (r1 - r0) * 0.02);
        if (Math.abs(r0 - t0) < capEps) r0 = t0 + capEps;
        if (Math.abs(t1 - r1) < capEps) r1 = t1 - capEps;
        if (!(r1 - r0 >= 1.0)) fail('PARAMETER', 'knurled span must be at least 1.0 mm');

        const local = (s: Solid) => affine(s, m, o);
        const ring = (outer: number, inner: number, lo: number, hi: number, tag: string) => local({
          kind: 'upright',
          solid: prismaticFromProfile({
            outer: [{ kind: 'arc', start: [outer, 0], center: [0, 0], direction: 'ccw' }],
            holes: [[{ kind: 'arc', start: [inner, 0], center: [0, 0], direction: 'ccw' }]],
            height: hi - lo,
            from: lo,
            tag,
          }),
        });

        const embed = Math.min(0.45, Math.max(0.18, depth * 0.45, R * 0.04));
        // For raised knurls, inset valleyR by a tiny clearance (adding the same inset to tooth height so crestR = R + depth
        // stays exact) so sleeve end-cap vertices sit strictly inside the recessed annulus instead of creating 2*N triple-
        // coincidence points on the circular (r = R, z = r0/r1) host-cylinder/recess-shelf seam (#5997).
        const valleyInset = mode === 'raised' ? Math.min(0.005, depth * 0.015, Math.max(0, R * 0.4 - depth) * 0.5) : 0;
        const valleyR = mode === 'cut' ? R - depth : R - valleyInset;
        // Polygonal valley ring chords dip inward to apothem = valleyR * cos(pi / ringVerts).
        // Pre-cutting a clean 3-face analytic annular recess strictly inside the valley apothem prevents
        // hundreds of spurious diamond-chord-vs-cylinder lens sliver intersections during the B-rep union (10x faster, #582).
        const ringVerts = pattern === 'diamond' ? count : count * 2;
        const valleyApothem = valleyR * Math.cos(Math.PI / ringVerts);
        const recessR = valleyApothem - 0.02;
        const innerR = Math.min(valleyR - embed, recessR - 0.12);
        if (!(innerR > 0.25)) {
          fail('PARAMETER', `knurl depth (${depth} mm) is too deep for a Ø${+(2 * R).toFixed(2)} mm cylinder`);
        }

        let sleeveBrep: Brep;
        try {
          sleeveBrep = buildKnurlSleeveBrep({
            id: at,
            valleyRadius: valleyR,
            innerRadius: innerR,
            depth: depth + valleyInset,
            z0: r0,
            z1: r1,
            count,
            pattern,
            helixAngleDeg: helixAngle,
          });
        } catch (cause) {
          if (cause instanceof FaceKnurlError) return fail(cause.refusal, cause.message);
          throw cause;
        }

        // Rotate sleeve azimuth by (5/16) of a vertex step in local (e1, e2) so no tooth valley or crest
        // ever aligns with the host/recess cylinder seam (0 deg) or cardinal/45-deg boolean ray axes (#5997).
        const phi = (Math.PI * 5) / (8 * ringVerts);
        const cp = Math.cos(phi), sp = Math.sin(phi);
        const mSleeve: BrepAffine['matrix'] = [
          m[0] * cp + m[1] * sp, -m[0] * sp + m[1] * cp, m[2],
          m[3] * cp + m[4] * sp, -m[3] * sp + m[4] * cp, m[5],
          m[6] * cp + m[7] * sp, -m[6] * sp + m[7] * cp, m[8],
        ];
        const sleeveSolid = affine({ kind: 'brep', brep: sleeveBrep }, mSleeve, o);
        const recessOuterR = mode === 'cut' ? R + Math.max(0.5, depth) : R + 0.05;
        const base = recessR > innerR + 0.02 && recessR < R
          ? boolean(source, ring(recessOuterR, recessR, r0, r1, `${at}.recess`), 'difference', at)
          : source;
        const out = boolean(base, sleeveSolid, 'union', at);

        return {
          kind: 'solid',
          parts: [{
            solid: out,
            knurl: {
              pattern,
              mode,
              count,
              depth,
              helixAngle,
              diameter: Number((2 * R).toFixed(4)),
              length: Number((r1 - r0).toFixed(4)),
              startOffset: effOffset,
              end,
            },
          }],
        };
      };
    }
    case 'face-dome': {
      const target = solids(f.target, 'target'), name = f.face;
      if (typeof name !== 'string' || !name) fail('INPUT', 'face must name a planar face');
      if (target.length !== 1) fail('REFERENCE', 'dome takes one body at a time (name it as id/k)');
      const height = f.height === undefined ? 6 : dim(f.height as CadPartDim, 'height', true);
      const shape = (f.shape ?? 'elliptical') as FaceDomeShape;
      if (shape !== 'elliptical' && shape !== 'spherical') {
        fail('PARAMETER', 'dome shape must be elliptical or spherical');
      }
      const direction = (f.direction ?? 'convex') as FaceDomeDirection;
      if (direction !== 'convex' && direction !== 'concave') {
        fail('PARAMETER', 'dome direction must be convex or concave');
      }
      const inset = f.inset === undefined ? 0 : dim(f.inset as CadPartDim, 'inset');
      if (!Number.isFinite(inset) || inset < 0) fail('PARAMETER', 'dome inset must be non-negative');
      const continuous = f.continuous !== false;

      return () => {
        const source = target[0].solid;
        rejectFacetedSolid(source, 'dome on faceted mesh faces is not supported yet', fail);
        const brep = brepOf(target[0], at);
        const baseFaceName = (faceName: string) => {
          const h = faceName.lastIndexOf('#');
          return h >= 0 && /^\d+$/.test(faceName.slice(h + 1)) ? faceName.slice(0, h) : faceName;
        };
        const exact = brep.faces.find(x => x.name === name || x.id === name);
        const wantBase = baseFaceName(name);
        const siblings = brep.faces.filter(x => x.name !== undefined && baseFaceName(x.name) === wantBase);
        const seed = exact ?? siblings[0];
        if (!seed) return fail('REFERENCE', `no face ${name} on the target`);
        const g = faceGeometry(seed);
        if (g.kind !== 'plane') return fail('CAPABILITY', `[FACE_DOME_FACE] ${name} is not a planar face`);

        const n = unit(g.n);
        // Merge topologically adjacent coplanar sibling halves (e.g. 360° Revolve circular cap #1/#2 sharing radial seam edges)
        const domeFaces = [seed];
        if (siblings.length > 1) {
          const loopMap = indexById(brep.loops);
          const coMap = indexById(brep.coedges);
          const faceEdges = (fc: typeof seed) => {
            const set = new Set<string>();
            for (const lid of fc.loops) {
              const lp = loopMap.get(lid);
              if (!lp) continue;
              for (const cid of lp.coedges) {
                const ce = coMap.get(cid);
                if (ce) set.add(ce.edge);
              }
            }
            return set;
          };
          const coplanarSiblings = siblings.filter(fc => {
            const fg = faceGeometry(fc);
            if (fg.kind !== 'plane') return false;
            const fn = unit(fg.n);
            return dot(fn, n) >= 1 - 1e-6 && Math.abs(dotSub(fg.o, g.o, n)) <= 1e-4;
          });
          const edgeSets = new Map(coplanarSiblings.map(fc => [fc.id, faceEdges(fc)]));
          const visited = new Set<string>([seed.id]);
          const queue = [seed];
          while (queue.length > 0) {
            const cur = queue.shift()!;
            const curEdges = edgeSets.get(cur.id);
            if (!curEdges) continue;
            for (const cand of coplanarSiblings) {
              if (visited.has(cand.id)) continue;
              const candEdges = edgeSets.get(cand.id);
              if (!candEdges) continue;
              let sharesEdge = false;
              for (const eid of curEdges) {
                if (candEdges.has(eid)) {
                  sharesEdge = true;
                  break;
                }
              }
              if (sharesEdge) {
                visited.add(cand.id);
                domeFaces.push(cand);
                queue.push(cand);
              }
            }
          }
        }
        const e1 = Math.abs(n[2] - 1) <= 1e-12
          ? [1, 0, 0] as Point
          : unitCross(Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], n);
        const e2 = unitCross(n, e1);
        const o: Point = [g.o[0], g.o[1], g.o[2]];
        const m: BrepAffine['matrix'] = [e1[0], e2[0], n[0], e1[1], e2[1], n[1], e1[2], e2[2], n[2]];

        let built: { brep: Brep; faceArea: number };
        try {
          const loop2D = extractPlanarFacesLoop2D(brep, domeFaces.map(fc => fc.id), o, e1, e2);
          const exactNurbsRim = domeFaces.length === 1
            ? extractPlanarFaceNurbsRim2D(brep, domeFaces[0].id, o, e1, e2)
            : null;
          // Only use extractPlanarFaceRegion2D when the face is pure Line+Arc (not spline/NURBS edges
          // which extractPlanarFaceRegion2D would polygonize into 24 segments per edge, #6129).
          const exactRegion = domeFaces.length === 1 && !exactNurbsRim
            ? extractPlanarFaceRegion2D(brep, domeFaces[0], { origin: o, e1, e2, n })
            : null;
          const exactLineArcs = exactRegion && exactRegion.holes.length === 0
            && exactRegion.outer.every(s => s.kind === 'line' || s.kind === 'arc')
            ? exactRegion.outer as readonly Extract<typeof exactRegion.outer[number], { kind: 'line' | 'arc' }>[]
            : undefined;
          built = buildFaceDomeSolid({
            id: at,
            boundary2D: loop2D,
            ...(exactLineArcs ? { boundarySegments2D: exactLineArcs } : {}),
            ...(exactNurbsRim ? { boundaryCurves2D: exactNurbsRim } : {}),
            height,
            shape,
            direction,
            continuous,
            inset,
          });
        } catch (cause) {
          if (cause instanceof FaceDomeError) return fail(cause.refusal, cause.message);
          throw cause;
        }

        const domeSolid = affine({ kind: 'brep', brep: built.brep }, m, o);
        const out = boolean(source, domeSolid, direction === 'convex' ? 'union' : 'difference', at);
        return {
          kind: 'solid',
          parts: [{
            solid: out,
            dome: {
              shape,
              direction,
              height,
              inset,
              continuous,
              faceArea: Number(built.faceArea.toFixed(3)),
            },
          }],
        };
      };
    }
    case 'crush-rib': {
      const target = solids(f.target, 'target'), name = f.face;
      if (typeof name !== 'string' || !name) fail('INPUT', 'face must name an internal cylindrical bore face');
      if (target.length !== 1) fail('REFERENCE', 'crush ribs take one body at a time (name it as id/k)');
      const count = f.count === undefined ? 3 : Number(f.count);
      if (!Number.isInteger(count) || count < 3 || count > 12) {
        fail('PARAMETER', 'crush rib count must be an integer between 3 and 12');
      }
      const profile = (f.profile ?? 'pointed') as CrushRibProfile;
      if (profile !== 'pointed' && profile !== 'flat') {
        fail('PARAMETER', 'crush rib profile must be pointed or flat');
      }
      const height = f.height === undefined ? 0.4 : dim(f.height as CadPartDim, 'height', true);
      const width = f.width === undefined ? Math.max(0.8, Number((height * 2.2).toFixed(3))) : dim(f.width as CadPartDim, 'width', true);
      const leadIn = f.leadIn === undefined ? 1.0 : dim(f.leadIn as CadPartDim, 'leadIn');
      if (!Number.isFinite(leadIn) || leadIn < 0) fail('PARAMETER', 'crush rib leadIn must be non-negative');
      const wantLen = f.length === undefined ? null : dim(f.length as CadPartDim, 'length', true);
      const startOffset = f.startOffset === undefined ? 0.5 : dim(f.startOffset as CadPartDim, 'startOffset');
      if (!Number.isFinite(startOffset) || startOffset < 0) fail('PARAMETER', 'crush rib startOffset must be non-negative');
      const angle = f.angle === undefined ? 0 : Number(f.angle);
      if (!Number.isFinite(angle)) fail('PARAMETER', 'crush rib angle must be finite');
      const end = (f.end ?? '+') as '+' | '-';
      if (end !== '+' && end !== '-') fail('INPUT', "crush rib end must be '+' or '-'");

      return () => {
        const source = target[0].solid;
        rejectFacetedSolid(source, 'crush ribs on faceted mesh faces is not supported yet', fail);
        const brep = brepOf(target[0], at);
        const { R, t0, t1, L, tol, m, o } = resolveCylinderFinishFace(brep, name, -1, '[CRUSH_RIB_FACE]', 'crush ribs', fail);
        if (!(L > 1.2)) fail('PARAMETER', 'bore is too short for crush ribs (minimum 1.2 mm)');

        const maxAvail = L - startOffset;
        if (!(maxAvail >= 1.0)) fail('PARAMETER', `startOffset (${startOffset} mm) leaves less than 1.0 mm on bore depth ${+L.toFixed(2)} mm`);
        const span = wantLen !== null ? wantLen : Math.max(1.0, maxAvail - (startOffset > 0 ? Math.min(0.25, maxAvail * 0.1) : 0.25));
        if (startOffset + span > L + tol) {
          fail('PARAMETER', `crush rib startOffset (${startOffset} mm) + length (${span} mm) exceeds bore depth (${+L.toFixed(2)} mm)`);
        }

        let r0 = end === '+' ? t1 - startOffset - span : t0 + startOffset;
        let r1 = end === '+' ? t1 - startOffset : t0 + startOffset + span;
        const capEps = Math.min(0.05, (r1 - r0) * 0.02);
        const minZ = t0 + capEps;
        const maxZ = t1 - capEps;
        if (r0 < minZ) {
          const shift = minZ - r0;
          r0 = minZ;
          r1 = Math.min(maxZ, r1 + shift);
        }
        if (r1 > maxZ) {
          const shift = r1 - maxZ;
          r1 = maxZ;
          r0 = Math.max(minZ, r0 - shift);
        }
        const actualLen = r1 - r0;
        if (!(actualLen >= 1.0 - tol)) {
          fail(
            'PARAMETER',
            `crush rib span after end-cap clearance (${+actualLen.toFixed(3)} mm) is below the 1.0 mm minimum on bore depth ${+L.toFixed(2)} mm`,
          );
        }
        const effLeadIn = Math.min(leadIn, actualLen * 0.45);
        const embed = Math.min(0.45, Math.max(0.15, height * 0.45, R * 0.04));

        // Guard circumferential overlap between adjacent ribs at both bore wall R and embedded backing rBack (#3739)
        const circumPitch = (2 * Math.PI * R) / count;
        const rBack = R + embed;
        const maxBackChord = 2 * rBack * Math.tan(Math.PI / count);
        if (width >= circumPitch * 0.85 || width >= maxBackChord * 0.9) {
          fail('PARAMETER', `crush rib width (${width} mm) × ${count} ribs overlaps around Ø${+(2 * R).toFixed(2)} mm bore`);
        }

        const local = (s: Solid) => affine(s, m, o);

        const baseRad = (angle * Math.PI) / 180;
        let cur: Solid = source;
        for (let k = 0; k < count; k++) {
          const theta = baseRad + (2 * Math.PI * k) / count;
          let ribBrep: Brep;
          try {
            ribBrep = buildSingleCrushRibBrep({
              id: `${at}_r${k}`,
              boreRadius: R,
              height,
              width,
              embed,
              z0: r0,
              z1: r1,
              leadIn: effLeadIn,
              end,
              profile,
              theta,
            });
          } catch (cause) {
            if (cause instanceof CrushRibError) return fail(cause.refusal, cause.message);
            throw cause;
          }
          cur = boolean(cur, local({ kind: 'brep', brep: ribBrep }), 'union', `${at}_r${k}`);
        }

        const boreDiameter = Number((2 * R).toFixed(4));
        const effectivePinDiameter = Number((2 * (R - height)).toFixed(4));
        return {
          kind: 'solid',
          parts: [{
            solid: cur,
            crushRib: {
              count,
              profile,
              height,
              width,
              leadIn: Number(effLeadIn.toFixed(4)),
              boreDiameter,
              effectivePinDiameter,
              length: Number(actualLen.toFixed(4)),
              startOffset,
              angle,
              end,
            },
          }],
        };
      };
    }
    case 'draft': {
      const target = solids(f.target, 'target'), requested = f.faces as unknown, angle = f.angle as unknown, angle2 = f.angle2 as unknown, hinge = f.hingeEdge;
      if (!Array.isArray(requested) || !requested.length || requested.length > CadPartLimits.edges || !requested.every(x => typeof x === 'string')) fail('INPUT', `faces must list 1 to ${CadPartLimits.edges} face names`);
      const names = requested as string[];
      if (typeof angle !== 'number' || !Number.isFinite(angle) || angle === 0 || Math.abs(angle) >= 45) fail('INPUT', 'angle must be a number of degrees, not 0, below 45 in size', {
        diagnosticCode: 'DRAFT_ANGLE_RANGE',
        entityIds: names,
        ...(isFiniteNum(angle) ? { measured: angle } : {}),
        limit: 45,
        unit: 'deg',
        recoveryHint: 'Enter a finite angle greater than −45° and less than 45°, excluding 0°. Use a positive or negative angle to choose the taper direction.',
      });
      if (angle2 !== undefined && (typeof angle2 !== 'number' || !Number.isFinite(angle2) || angle2 === 0 || Math.abs(angle2) >= 45)) {
        fail('INPUT', 'angle2 must be a number of degrees, not 0, below 45 in size');
      }
      if (angle2 !== undefined && hinge !== undefined) {
        fail('INPUT', 'Two-sided parting draft does not support hingeEdge');
      }
      if (target.length !== 1) fail('REFERENCE', 'draft one part at a time (name it as id/k)');
      let rotatedStock: RotatedPivotStock | undefined;
      let polygonStock = false;
      if (hinge !== undefined) {
        if (typeof hinge !== 'string' || hinge.length === 0 || names.length !== 1 || f.neutral !== undefined)
          fail('INPUT', 'Draft about an edge needs one edge name, one face name and an explicit pull from the edge.');
        if (f.pull === undefined) {
          rotatedStock = k.rotatedOriginalPrism(f.target, target[0], t, 'Draft edge target');
          if (!rotatedStock) fail('INPUT', 'Draft about an edge needs one edge name, one face name and an explicit pull from the edge.');
        } else if (!k.originalRectangularPrism(f.target, target[0], t, 'Draft edge target')) {
          polygonStock = k.originalPolygonPrism(f.target, target[0], t, 'Draft edge target');
          if (!polygonStock) fail('CAPABILITY', 'Draft about an edge needs an original rectangular extrusion. An original upright convex polygon extrusion also supports one side about its cap edge with signed Z pull.');
        }
      }
      const neutral = f.neutral === undefined ? undefined : dim(f.neutral as CadPartDim, 'neutral');
      const rawPull = f.pull === undefined ? 'z' : f.pull as unknown;
      const isCardinalPull = rawPull === 'x' || rawPull === 'y' || rawPull === 'z' || rawPull === '-x' || rawPull === '-y' || rawPull === '-z';
      let vectorPull: Point | undefined;
      if (!isCardinalPull) {
        if (Array.isArray(rawPull) && rawPull.length === 3 && rawPull.every(v => isFiniteNum(v))) {
          const mag = len(rawPull);
          if (mag > 1e-12) vectorPull = div3(rawPull, mag);
        }
        if (!vectorPull) fail('INPUT', 'pull must be x, y or z (a positive coordinate axis), -x, -y or -z, or a nonzero [dx, dy, dz] vector');
        if (hinge !== undefined) fail('INPUT', 'Draft about an edge needs one edge name, one face name and an explicit pull from the edge.');
      }
      const pull = (isCardinalPull ? rawPull : 'z') as 'x' | 'y' | 'z' | '-x' | '-y' | '-z';
      const circularStock = !vectorPull && hinge === undefined && originalCircularDraftStock(f.target, target[0], t);
      const annularStock = !vectorPull && hinge === undefined && !circularStock && originalAnnularDraftStock(f.target, target[0], t);
      const placedAnnularStock = !vectorPull && hinge === undefined && !circularStock && !annularStock && names.length === 4 && originalPlacedXYAnnularDraftStock(f.target, target[0], t);
      const cardinalCircle = !vectorPull && hinge === undefined && !circularStock && !annularStock && !placedAnnularStock ? cardinalCircularDraftStock(f.target, target[0], t) : undefined;
      return () => {
        rejectFacetedSolid(target[0].solid, 'draft on mesh faces is not supported yet (general draft and offset arrive with R11)', fail);
        if (angle2 !== undefined) {
          const original = k.namedFaceTargetBrep(t, f.target, target[0]);
          const pullVec: Point = vectorPull ?? (
            pull === 'x' ? [1, 0, 0] : pull === '-x' ? [-1, 0, 0]
              : pull === 'y' ? [0, 1, 0] : pull === '-y' ? [0, -1, 0]
                : pull === '-z' ? [0, 0, -1] : [0, 0, 1]
          );
          const partingCoord = neutral === undefined ? undefined : (
            !vectorPull && (pull === '-x' || pull === '-y' || pull === '-z') ? -neutral : neutral
          );
          const drafted = draftTwoSidedPartingPlane(
            original,
            names,
            pullVec,
            partingCoord,
            (angle as number) * Math.PI / 180,
            (angle2 as number) * Math.PI / 180,
            at,
            fail,
          );
          if (!drafted) return fail('CAPABILITY', 'Two-sided parting draft requires side faces perpendicular to the pull on a straight prism or cylinder.');
          return one({ kind: 'brep', brep: drafted });
        }
        if (vectorPull) {
          const original = k.namedFaceTargetBrep(t, f.target, target[0]);
          const origCoedges = indexById(original.coedges);
          const origLoops = indexById(original.loops);
          const facesByEdge = buildFacesByEdgeMap(original, origLoops, origCoedges);
          const selFaces = names.flatMap(nm => original.faces.filter(fc => fc.name === nm || (fc.name ?? '').split('#')[0] === nm));
          const selSet = new Set(selFaces.map(fc => fc.id));
          const hasCurved = selFaces.some(fc => faceGeometry(fc).kind !== 'plane') || selFaces.some(fc =>
            fc.loops.some(lid => origLoops.get(lid)!.coedges.some(cid =>
              (facesByEdge.get(origCoedges.get(cid)!.edge) ?? []).some(nbr => !selSet.has(nbr.id) && faceGeometry(nbr).kind !== 'plane'))));
          const drafted = (hasCurved
            ? draftTangentCurvedWallGroup(original, names, vectorPull, neutral, (angle as number) * Math.PI / 180, at, fail)
            : draftPlanarWallGroup(original, names, vectorPull, neutral, (angle as number) * Math.PI / 180, at, fail))
            ?? draftTangentCurvedWallGroup(original, names, vectorPull, neutral, (angle as number) * Math.PI / 180, at, fail);
          if (drafted) return one({ kind: 'brep', brep: drafted });
          return fail('CAPABILITY', 'Arbitrary-pull Draft requires side faces square to the pull on a straight prism.');
        }
        if (annularStock || placedAnnularStock) {
          const original = k.namedFaceTargetBrep(t, f.target, target[0]);
          const both = names.length === 4, outer = !both && names.every(name => original.faces.some(face => {
            if (face.name !== name) return false;
            const support = faceGeometry(face); return support.kind === 'cylinder' && support.out === 1;
          }));
          const role = both ? 'Both' : outer ? 'Outer' : 'Inner';
          if (pull !== 'z' && pull !== '-z') return fail('SELECTION', `${role} circular wall Draft needs a signed world Z pull.`);
          const box = bounds(target[0].solid), zN = neutral ?? (pull === 'z' ? box.min[2] : box.max[2]);
          if (zN < box.min[2] || zN > box.max[2]) fail('SELECTION', `${role} circular wall Draft neutral must lie within the original caps.`);
          const producer = both ? draftAnnularWallsIfAdmitted : outer ? draftAnnularOuterWallIfAdmitted : draftAnnularBoreWallIfAdmitted;
          const brep = producer(original, names, (angle as number) * Math.PI / 180, pull, zN);
          if (!brep) return fail('CAPABILITY', both
            ? 'Both circular wall Draft needs all four distinct original native halves of one original coaxial annular extrusion.'
            : `${role} circular wall Draft needs both distinct original native halves of one original coaxial annular extrusion.`);
          return one({ kind: 'brep', brep });
        }
        if (circularStock) {
          if (pull !== 'z' && pull !== '-z') return fail('SELECTION', 'Circular wall Draft needs a signed world Z pull.');
          const box = bounds(target[0].solid), zN = neutral ?? (pull === 'z' ? box.min[2] : box.max[2]);
          if (zN < box.min[2] || zN > box.max[2]) fail('SELECTION', 'Circular wall Draft neutral must lie within the original caps.');
          const brep = draftCircularWallIfAdmitted(k.namedFaceTargetBrep(t, f.target, target[0]), names, (angle as number) * Math.PI / 180, pull, zN);
          if (!brep) return fail('CAPABILITY', 'Circular wall Draft needs both distinct original native halves of one circular extrusion.');
          return one({ kind: 'brep', brep });
        }
        if (cardinalCircle) {
          const axisName = cardinalCircle.axis === 0 ? 'x' : cardinalCircle.axis === 1 ? 'y' : 'z';
          if (pull !== axisName && pull !== `-${axisName}`) return fail('SELECTION', `Circular wall Draft needs a signed world ${axisName.toUpperCase()} pull along the original cylinder.`);
          const box = bounds(target[0].solid), positive = pull === axisName;
          const station = neutral ?? (positive ? box.min[cardinalCircle.axis] : box.max[cardinalCircle.axis]);
          if (station < box.min[cardinalCircle.axis] || station > box.max[cardinalCircle.axis]) return fail('SELECTION', 'Circular wall Draft neutral must lie within the original caps.');
          return one({ kind: 'brep', brep: draftCardinalCircularWalls(k.namedFaceTargetBrep(t, f.target, target[0]), cardinalCircle,
            names, (angle as number) * Math.PI / 180, positive, station, fail) });
        }
        if (typeof hinge === 'string' && rotatedStock) {
          const original = k.namedFaceTargetBrep(t, f.target, target[0]), a = (angle as number) * Math.PI / 180;
          return one({ kind: 'brep', brep: rotatedStock.kind === 'box'
            ? draftRotatedBoxHinge(original, rotatedStock, names[0], hinge, a, at, fail)
            : draftRotatedPolygonHinge(original, rotatedStock, names[0], hinge, a, fail) });
        }
        if (typeof hinge === 'string' && polygonStock) {
          if (pull !== 'z' && pull !== '-z') return fail('SELECTION', 'Pivot face on a polygon extrusion needs a signed world Z pull.');
          return one({ kind: 'brep', brep: pivotPrismWall(k.namedFaceTargetBrep(t, f.target, target[0]), names[0], hinge,
            (angle as number) * Math.PI / 180, pull, fail) });
        }
        if (hinge === undefined && neutral !== undefined && names.length >= 2 && names.length <= 6 && (pull === 'z' || pull === '-z')) {
          const stock = k.originalPolygonPrism(f.target, target[0], t, 'Draft hexagon stock');
          const placed = !stock && names.length === 6 ? k.rotatedOriginalPrism(f.target, target[0], t, 'Draft hexagon stock') : undefined;
          const remainsUpright = placed?.kind === 'polygon' && placed.placements.every(({ matrix: m }) =>
            m[2] === 0 && m[5] === 0 && m[6] === 0 && m[7] === 0 && m[8] === 1);
          if (stock || remainsUpright) {
            const original = k.namedFaceTargetBrep(t, f.target, target[0]);
            const drafted = draftOriginalHexagonWalls(original, names, neutral, (angle as number) * Math.PI / 180, pull, at, fail);
            if (drafted) return one({ kind: 'brep', brep: drafted });
          }
        }
        // Signed permutations put the pull on local Z with determinant +1 and no trigonometric rotation.
        const negativePull = pull === '-x' || pull === '-y' || pull === '-z';
        const toZ: BrepAffine['matrix'] | null = pull === 'x' ? [0, 1, 0, 0, 0, 1, 1, 0, 0] : pull === 'y' ? [0, 0, 1, 1, 0, 0, 0, 1, 0] : pull === '-x' ? [0, 1, 0, 0, 0, -1, -1, 0, 0] : pull === '-y' ? [0, 0, 1, -1, 0, 0, 0, -1, 0] : pull === '-z' ? [1, 0, 0, 0, -1, 0, 0, 0, -1] : null;
        const fromZ: BrepAffine['matrix'] | null = toZ ? [toZ[0], toZ[3], toZ[6], toZ[1], toZ[4], toZ[7], toZ[2], toZ[5], toZ[8]] : null;
        const a = (angle as number) * Math.PI / 180;
        if (typeof hinge === 'string') {
          // Convert the original output first. Converting a local prismatic solid would assign new IDs.
          const original = k.namedFaceTargetBrep(t, f.target, target[0]);
          const local = toZ ? transformBrep(original, { matrix: toZ }) : original;
          const result = draftBoxHinge(local, names[0], hinge, a, at, fail);
          return one({ kind: 'brep', brep: fromZ ? transformBrep(result, { matrix: fromZ }) : result });
        }
        const localSolid = toZ ? affine(target[0].solid, toZ, [0, 0, 0]) : target[0].solid;
        const box = bounds(localSolid), zN = negativePull && neutral !== undefined ? -neutral : neutral ?? box.min[2];
        if (names.length === 2 || names.length === 3 || names.length === 4) {
          // Materialize upright input under this feature's id regardless of the source Part's cached B-rep.
          const corner = draftBoxCorner(brepOf({ solid: localSolid }, at), names, zN, a, at, fail);
          if (corner) {
            const result: Solid = { kind: 'brep', brep: corner };
            return one(fromZ ? affine(result, fromZ, [0, 0, 0]) : result);
          }
        }
        // Surface-turning planar wall group solver for adjacent planar walls, holed prisms,
        // N-sided/rotated upright polygons and interior neutral planes beyond box/hexagon fast paths,
        // plus tangent-chain and curved-face Draft solver (#803).
        if (new Set(names).size === names.length && zN >= box.min[2] - 1e-6 && zN <= box.max[2] + 1e-6) {
          const worldBrep = k.namedFaceTargetBrep(t, f.target, target[0]);
          const worldCoedges = indexById(worldBrep.coedges);
          const worldLoops = indexById(worldBrep.loops);
          const resolvedFaces = names.map(name => worldBrep.faces.find(x => x.name === name || (x.name ?? '').split('#')[0] === name));
          const allResolved = resolvedFaces.every(face => face !== undefined);
          const allPlanar = allResolved && resolvedFaces.every(face => face !== undefined && faceGeometry(face).kind === 'plane');
          const pullVec: Point = pull === 'x' ? [1, 0, 0] : pull === '-x' ? [-1, 0, 0]
            : pull === 'y' ? [0, 1, 0] : pull === '-y' ? [0, -1, 0]
              : pull === '-z' ? [0, 0, -1] : [0, 0, 1];
          if (allPlanar && zN < box.max[2] - 1e-6) {
            const selectedIds = new Set(resolvedFaces.filter((x): x is NonNullable<typeof x> => x !== undefined).map(x => x.id));
            const facesByEdge = buildFacesByEdgeMap(worldBrep, worldLoops, worldCoedges);
            const touchesCurvedWall = resolvedFaces.some(face => face?.loops.some(lid => worldLoops.get(lid)!.coedges.some(cid =>
              (facesByEdge.get(worldCoedges.get(cid)!.edge) ?? []).some(nbr => !selectedIds.has(nbr.id) && faceGeometry(nbr).kind !== 'plane'))));
            if (touchesCurvedWall) {
              try {
                const drafted = draftTangentCurvedWallGroup(worldBrep, names, pullVec, zN, a, at, fail);
                if (drafted) return one({ kind: 'brep', brep: drafted });
              } catch (cause) {
                if (kernelDiagnosticOf(cause)?.diagnosticCode !== 'DRAFT_INVALID_CHAIN_TRANSITION') {
                  throw cause;
                }
              }
            }
            const edgeSets = resolvedFaces.map(face => new Set(face!.loops.flatMap(lid => worldLoops.get(lid)!.coedges.map(cid => worldCoedges.get(cid)!.edge))));
            let hasAdjacent = false;
            for (let i = 0; i < edgeSets.length && !hasAdjacent; i++) {
              for (let j = i + 1; j < edgeSets.length && !hasAdjacent; j++) {
                if ([...edgeSets[i]].some(eid => edgeSets[j].has(eid))) hasAdjacent = true;
              }
            }
            if (hasAdjacent) {
              const drafted = draftPlanarWallGroup(worldBrep, names, pullVec, zN, a, at, fail);
              if (drafted) return one({ kind: 'brep', brep: drafted });
            } else if (a < 0 && names.length === 1) {
              // Outward (a < 0) single-wall draft via surface-turning preserves clean unfragmented neighbor faces
              // and exact TNP edge identity across +angle <-> -angle sign flips (#5347).
              let drafted: Brep | undefined;
              try {
                drafted = draftPlanarWallGroup(worldBrep, names, pullVec, zN, a, at, fail);
              } catch {
                drafted = undefined;
              }
              if (drafted) {
                const srcName = names[0];
                const dstName = `${at}.draft.bottom`;
                const faces = drafted.faces.map(fc =>
                  fc.name === srcName || (fc.name ?? '').split('#')[0] === srcName ? { ...fc, name: dstName } : fc,
                );
                const edges = drafted.edges.map(ed => {
                  if (!ed.name) return ed;
                  const parts = ed.name.split('|');
                  if (!parts.some(p => p === srcName || p.split('#')[0] === srcName)) return ed;
                  const mapped = parts.map(p => (p === srcName || p.split('#')[0] === srcName ? dstName : p)).sort();
                  return { ...ed, name: mapped.join('|') };
                });
                return one({ kind: 'brep', brep: { ...drafted, faces, edges } });
              }
            }
          } else if (allResolved && !allPlanar) {
            // Preserve legacy cardinal-pull refusals on translated/rotated/post-Hole/placed full-circle cylinder halves.
            const facesByEdge = buildFacesByEdgeMap(worldBrep, worldLoops, worldCoedges);
            const fullCylHalf = (face: typeof worldBrep.faces[number]): boolean => {
              const g = faceGeometry(face);
              if (g.kind !== 'cylinder') return false;
              const sideNeighbors = face.loops.flatMap(lid => worldLoops.get(lid)!.coedges.flatMap(cid => facesByEdge.get(worldCoedges.get(cid)!.edge) ?? []))
                .filter(nbr => nbr.id !== face.id);
              const coaxialSameCircle = sideNeighbors.filter(nbr => {
                const ng = faceGeometry(nbr);
                return ng.kind === 'cylinder' && Math.abs(ng.r - g.r) <= 1e-6 && len(cross(ng.a, g.a)) <= 1e-6;
              });
              // Coaxial half-cylinders touch at least 1 other half of the same cylinder and ZERO side planes along cap seams.
              return coaxialSameCircle.length >= 1 && !sideNeighbors.some(nbr => {
                const ng = faceGeometry(nbr);
                return ng.kind === 'plane' && Math.abs(dot(ng.n, g.a)) <= 1e-6;
              });
            };
            // Preserve legacy cardinal-pull refusals on translated/rotated/post-Hole/placed extruded full-circle cylinder halves,
            // while admitting 360° revolved cylinders/tubes (split coplanar half-disk caps, #6070).
            const isRevolvedSplitCap = worldBrep.source.family === 'revolve' || (() => {
              let capPlanesAtMin = 0, capPlanesAtMax = 0;
              const sVals = worldBrep.vertices.map(v => dot(v.point, pullVec));
              const sMinW = Math.min(...sVals), sMaxW = Math.max(...sVals), hW = sMaxW - sMinW;
              if (!(hW > 1e-7)) return false;
              const cTol = Math.max(1e-5 * hW, 1e-6);
              for (const fc of worldBrep.faces) {
                const g = faceGeometry(fc);
                if (g.kind !== 'plane' || Math.abs(dot(g.n, pullVec)) < 1 - 1e-6) continue;
                const sO = dot(g.o, pullVec);
                if (Math.abs(sO - sMinW) <= cTol) capPlanesAtMin++;
                else if (Math.abs(sO - sMaxW) <= cTol) capPlanesAtMax++;
              }
              return capPlanesAtMin >= 2 || capPlanesAtMax >= 2;
            })();
            const isFullCircleCylHold = !isRevolvedSplitCap && resolvedFaces.every(face => face !== undefined && fullCylHalf(face));
            if (!isFullCircleCylHold) {
              const drafted = draftTangentCurvedWallGroup(worldBrep, names, pullVec, zN, a, at, fail);
              if (drafted) return one({ kind: 'brep', brep: drafted });
            }
          }
        }
        const brep = brepOf(toZ ? { solid: localSolid } : target[0], at), R = dist(box.max, box.min) + 2;
        // Extend tool coverage beyond the face; keep the turn on the authored neutral plane.
        const lift = 1e-6 * R;
        const coedges = indexById(brep.coedges), edges = indexById(brep.edges), points = indexFieldById(brep.vertices, 'point');
        const facesByEdge = new Map<string, typeof brep.faces[number][]>();
        for (const fc of brep.faces) {
          for (const lid of fc.loops) {
            const lp = brep.loops.find(l => l.id === lid);
            if (!lp) continue;
            for (const cid of lp.coedges) {
              const eid = coedges.get(cid)!.edge;
              const arr = facesByEdge.get(eid) ?? [];
              arr.push(fc);
              facesByEdge.set(eid, arr);
            }
          }
        }
        const resolvedWedgeFaces = names.map(name => {
          const face = brep.faces.find(x => x.name === name || (x.name ?? '').split('#')[0] === name);
          if (!face) return fail('REFERENCE', `no face ${name} on the target`);
          return face;
        });
        const selectedWedgeIds = new Set(resolvedWedgeFaces.map(fc => fc.id));
        const allWedgePlanar = resolvedWedgeFaces.every(fc => faceGeometry(fc).kind === 'plane');
        // Each face's wedge, from the body as it was: the face pushed in (or out) as deep as the turn takes
        // its top, met with the half-space beyond its turned plane (through its line on the neutral plane).
        const wedges = names.map((name, idx) => {
          const face = resolvedWedgeFaces[idx];
          const loop = brep.loops.find(l => l.id === face.loops[0])!;
          const ring = loop.coedges.map(id => { const c = coedges.get(id)!, e = edges.get(c.edge)!; return points.get(coedgeStartVertex(c, e))!; });
          let nrm: Point = [0, 0, 0];
          ring.forEach((p, i) => { const q = ring[(i + 1) % ring.length]; nrm = add(nrm, [(p[1] - q[1]) * (p[2] + q[2]), (p[2] - q[2]) * (p[0] + q[0]), (p[0] - q[0]) * (p[1] + q[1])]); });
          const n = unit(nrm);
          if (Math.abs(n[2]) > 1e-9 || face.loops.length > 1) fail('CAPABILITY', `${name}: a draft takes side faces square to the pull (${pull === 'x' ? 'X' : pull === 'y' ? 'Y' : pull === '-x' ? '-X' : pull === '-y' ? '-Y' : pull === '-z' ? '-Z' : 'Z'}) without holes`);
          const zs = ring.map(p => p[2]), top = Math.max(...zs), height = top - zN;
          if (!(height > 0) || Math.min(...zs) < zN - 1e-6) fail('SELECTION', negativePull ? `${name}: the neutral plane ${pull.slice(1)} = ${-zN} must be at or above the face for pull ${pull}` : `${name}: the neutral plane ${pull} = ${zN} must be at or below the face`);
          // A frame on the face: X along it (level), Y up, Z into the body (draft in) or out of it (draft out).
          const along: Point = a > 0 ? neg(n) : n, x = unitCross([0, 0, 1], along), y = cross(along, x);
          const m: BrepAffine['matrix'] = [x[0], y[0], along[0], x[1], y[1], along[1], x[2], y[2], along[2]], o = ring[0];
          const uv = ring.map(p => { const d = sub(p, o); return [dot(d, x), dot(d, y)]; });
          // (A little wider and taller than the face on convex boundaries, so the wedge's ends do not lie on its
          // neighbours' planes; clamp to 0 on concave step-ledge boundaries with undrafted neighbours so the wedge
          // does not slice into adjacent walls, or extend by depth across drafted concave miters.)
          const e = 1e-3 * R, wide = a > 0 ? e : 0, depth = height * Math.tan(Math.abs(a)) + 1;
          const minU = Math.min(...uv.map(q => q[0])), maxU = Math.max(...uv.map(q => q[0]));
          const minV = Math.min(...uv.map(q => q[1])), maxV = Math.max(...uv.map(q => q[1]));
          let concaveMinU = false, concaveMaxU = false, concaveMinV = false, concaveMaxV = false;
          let draftedConcaveMinU = false, draftedConcaveMaxU = false;
          if (wide > 0) {
            for (const cid of loop.coedges) {
              const c = coedges.get(cid)!, ed = edges.get(c.edge)!;
              const p0 = points.get(ed.vertices[0])!, p1 = points.get(ed.vertices[1])!;
              const uA = dotSub(p0, o, x), uB = dotSub(p1, o, x);
              const vA = dotSub(p0, o, y), vB = dotSub(p1, o, y);
              const nbrs = (facesByEdge.get(c.edge) ?? []).filter(nbr => nbr.id !== face.id);
              for (const nbr of nbrs) {
                const ng = faceGeometry(nbr);
                if (ng.kind !== 'plane') continue;
                const nbrDrafted = selectedWedgeIds.has(nbr.id);
                if (Math.abs(uA - minU) < 1e-5 && Math.abs(uB - minU) < 1e-5 && dot(ng.n, neg(x)) < -1e-6) {
                  if (nbrDrafted) draftedConcaveMinU = true; else concaveMinU = true;
                }
                if (Math.abs(uA - maxU) < 1e-5 && Math.abs(uB - maxU) < 1e-5 && dot(ng.n, x) < -1e-6) {
                  if (nbrDrafted) draftedConcaveMaxU = true; else concaveMaxU = true;
                }
                if (Math.abs(vA - minV) < 1e-5 && Math.abs(vB - minV) < 1e-5 && dot(ng.n, y) > 1e-6) concaveMinV = true;
                if (Math.abs(vA - maxV) < 1e-5 && Math.abs(vB - maxV) < 1e-5 && dot(ng.n, y) < -1e-6) concaveMaxV = true;
              }
            }
          }
          const u0 = minU - (concaveMinU ? 0 : draftedConcaveMinU ? Math.max(wide, depth) : wide);
          const u1 = maxU + (concaveMaxU ? 0 : draftedConcaveMaxU ? Math.max(wide, depth) : wide);
          const v0 = minV - (a > 0 && !concaveMinV ? 2 * lift : 0), v1 = maxV + (concaveMaxV ? 0 : wide);
          // Preserve the original profile admission separately from the outward tool's exact extent.
          const outline: ProfileSegmentInput[] = [[u0, minV - 2 * lift], [u1, minV - 2 * lift], [u1, v1], [u0, v1]].map(start => ({ kind: 'line', start: start as XY }));
          const prism = prismaticFromProfile({ outer: outline, height: depth, from: a > 0 ? 0 : -1e-3, tag: `${at}.draft` });
          // Retain the former finite half-box's coordinate admission, not its rounded far-corner plane.
          boxSolid([-R, -R, 0], [R, R, R], `${at}.draft`);
          const wedge = draftWedge(prism, u0, u1, v0, v1, zN - o[2], a, m, o, `${at}.draft`);
          // Preserve neighbor face lineage across outward (a < 0) draft sign flips (#5347):
          // when unioning the outward wedge, coplanar side caps on the wedge belong to the parent's adjacent
          // faces (e.g. `n1.top`, `n1.side1`, `n1.side3`), so the drafted edge keeps its exact face-pair TNP name
          // (`n1.top|n2.draft.bottom`) identically for both +angle and -angle.
          if (a < 0 && wedge.kind === 'brep') {
            const adjPlanes: { name: string; o: Point; n: Point }[] = [];
            const seenNbr = new Set<string>();
            for (const cid of loop.coedges) {
              const c = coedges.get(cid)!;
              for (const nbr of facesByEdge.get(c.edge) ?? []) {
                if (nbr.id === face.id || !nbr.name || seenNbr.has(nbr.id)) continue;
                seenNbr.add(nbr.id);
                const ng = faceGeometry(nbr);
                if (ng.kind === 'plane') adjPlanes.push({ name: nbr.name, o: ng.o, n: ng.n });
              }
            }
            const sidePrefix = `${at}.draft.side`;
            const renameMap = new Map<string, string>();
            for (const wf of wedge.brep.faces) {
              if (!wf.name || !wf.name.startsWith(sidePrefix)) continue;
              const wg = faceGeometry(wf);
              if (wg.kind !== 'plane') continue;
              const match = adjPlanes.find(ap =>
                dot(ap.n, wg.n) > 1 - 1e-5 && Math.abs(dotSub(ap.o, wg.o, wg.n)) <= 1e-4,
              );
              if (match) renameMap.set(wf.name, match.name);
            }
            if (renameMap.size > 0) {
              return {
                kind: 'brep' as const,
                brep: {
                  ...wedge.brep,
                  faces: wedge.brep.faces.map(wf => wf.name && renameMap.has(wf.name) ? { ...wf, name: renameMap.get(wf.name)! } : wf),
                },
              };
            }
          }
          return wedge;
        });
        // Adjacent distinct planar walls under inward draft (a > 0) miter via sequential wedge subtraction (#5396);
        // duplicate faces, non-planar touching faces, and outward touching wedges stay refused.
        const sets = resolvedWedgeFaces.map(fc => new Set(fc.loops.flatMap(l => brep.loops.find(x => x.id === l)!.coedges.map(c => coedges.get(c)!.edge))));
        let hasAdjacentWedges = false;
        sets.forEach((x, i) => sets.forEach((y, j) => {
          if (j > i && [...x].some(e => y.has(e))) {
            if (resolvedWedgeFaces[i].id === resolvedWedgeFaces[j].id || !(a > 0 && allWedgePlanar && zN >= box.min[2] - 1e-6)) {
              fail('CAPABILITY', `${names[i]} and ${names[j]} meet along an edge: draft faces that do not touch (or every side of an extrusion with its draft)`);
            }
            hasAdjacentWedges = true;
          }
        }));
        const nonEmptyWedges = wedges.filter(w => !empty(w));
        if (hasAdjacentWedges && a > 0 && allWedgePlanar) {
          const shelled = draftOpenShelledPrism(brep, resolvedWedgeFaces, zN, a, at);
          if (shelled) {
            const result: Solid = { kind: 'brep', brep: shelled };
            return one(fromZ ? affine(result, fromZ, [0, 0, 0]) : result);
          }
        }
        const result = hasAdjacentWedges
          ? nonEmptyWedges.reduce<Solid>((cur, w) => boolean(cur, w, 'difference', at), localSolid)
          : (() => {
            const all = nonEmptyWedges.reduce<Solid | null>((u, w) => u ? boolean(u, w, 'union', at) : w, null);
            return all ? boolean(localSolid, all, a > 0 ? 'difference' : 'union', at) : localSolid;
          })();
        return one(fromZ ? affine(result, fromZ, [0, 0, 0]) : result);
      };
    }
    case 'thread': {
      const d = dim(f.diameter as CadPartDim, 'diameter', true), p = dim(f.pitch as CadPartDim, 'pitch', true), c = f.center === undefined ? [0, 0] as XY : xy(f.center as CadPartPoint2, 'center');
      const seat = f.seat === undefined ? 0 : dim(f.seat as CadPartDim, 'seat'), length = f.length === undefined ? undefined : dim(f.length as CadPartDim, 'length', true);
      const h = f.hex as Record<string, unknown> | undefined;
      if (h !== undefined && !isRecord(h)) fail('INPUT', 'hex must be { across, height, internal? }');
      const hex = h ? { across: dim(h.across as CadPartDim, 'hex.across', true), height: dim(h.height as CadPartDim, 'hex.height', true), internal: h.internal === true } : undefined;
      if (f.form !== undefined && f.form !== 'faceted' && f.form !== 'helical') fail('INPUT', "form must be 'helical' or 'faceted'");
      const flankAngle = f.flankAngle === undefined ? 60 : dim(f.flankAngle as CadPartDim, 'flankAngle');
      if (f.flankAngle !== undefined) checkFlankAngle(flankAngle, fail);
      const startOffset = f.startOffset === undefined ? 0 : dim(f.startOffset as CadPartDim, 'startOffset');
      if (!(Number.isFinite(startOffset) && startOffset >= 0)) fail('PARAMETER', '[THREAD_START_OFFSET] startOffset must be non-negative');
      const clearance = f.clearance === undefined ? undefined : dim(f.clearance as CadPartDim, 'clearance');
      if (clearance !== undefined && !(Number.isFinite(clearance) && clearance >= 0 && clearance < p / 4)) {
        fail('PARAMETER', 'clearance must be at least 0 and below a quarter of the pitch');
      }
      const toleranceClass = parseOptionalThreadToleranceClass(f.toleranceClass, fail);
      const form = (f.form as 'faceted' | 'helical' | undefined) ?? 'faceted';
      return () => {
        try {
          const brep = threadSolid({
            id: at, diameter: d, pitch: p, center: c, seat, form,
            ...(length === undefined ? {} : { length }),
            ...(hex ? { hex } : {}),
            ...(f.flankAngle !== undefined ? { flankAngleDeg: flankAngle } : {}),
            ...(toleranceClass !== undefined ? { toleranceClass } : {}),
            ...(startOffset > 0 ? { startOffset } : {}),
            ...(clearance === undefined ? {} : { clearance }),
          });
          return {
            kind: 'solid',
            parts: [{
              solid: { kind: 'brep', brep },
              thread: {
                diameter: d,
                pitch: p,
                flankAngle,
                startOffset,
                ...(toleranceClass !== undefined ? { toleranceClass } : {}),
                hand: 'right',
                external: !hex?.internal,
              },
            }],
          };
        }
        catch (cause) { rethrowThreadError(cause, fail); }
      };
    }
    default: return fail('INPUT', `unknown face finish kind ${f.kind}`);
  }
}
