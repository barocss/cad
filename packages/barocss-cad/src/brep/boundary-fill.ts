// Boundary Fill to Solid (layer 2 brep):
// Takes 2..N intersecting sheets, solids, and/or infinite planes; computes pairwise intersections;
// splits into elementary regions; builds a canonical 3D edge/vertex graph; peels open/dangling
// boundary fins; extracts all minimal enclosed 3D volume cells via dihedral wedge cycles around edges;
// and materializes user-selected cell(s) into a watertight `strict: true` B-rep solid.
import { KernelError } from '../core/barocss-error.js';
import { curveDomain, curveEvaluator } from '../core/math.js';
import { add, cross, dot, len, sub, unit } from '../core/vec3.js';
import { geometryScaleMM, linearToleranceMM } from '../numeric-policy.js';
import type { Point } from '../types.js';
import {
  buildBrep, checkBrep,
  type Brep, type BrepFaceInput, type BrepShellInput,
} from './brep-core.js';
import { triangulatePolygonWithHoles } from './brep-tessellate.js';
import { brepMassProperties, brepSurfaceArea } from './solid-mass.js';
import {
  boundedPlaneGFace, brepToGFaces, buildCanonicalTopology, buildFaceInput, curveTangentAt,
  fitSurfaceForPiece, intersectGFaces, normalizeBrepEdgeNames,
  subdivideGFaces, type BrepBodyInput, type BrepEdgeInput, type BrepVertexInput,
  type CanonicalTopology, type GFace, type P3, type SubdividedPiece,
} from './freeform-surface-utils.js';

function reverseArr<T>(arr: readonly T[]): T[] {
  const out = new Array<T>(arr.length);
  for (let i = 0; i < arr.length; i++) out[i] = arr[arr.length - 1 - i];
  return out;
}
import { locateInRegion, segAt as segAtAny, type CurveSegment2 } from './curved-arrangement.js';
import { to2, to3 } from './analytic-surface.js';

const ALT_AXIS_X: P3 = [1, 0, 0];
const ALT_AXIS_Y: P3 = [0, 1, 0];
const RAY_DIRS: readonly P3[] = [
  unit([0.371390676, 0.557086015, 0.742781353]),
  unit([0.742781353, -0.371390676, 0.557086015]),
  unit([-0.557086015, 0.742781353, 0.371390676]),
];

export type BoundaryFillInput =
  | { readonly kind: 'brep'; readonly id?: string; readonly brep: Brep }
  | { readonly kind: 'plane'; readonly id?: string; readonly origin: Point; readonly normal: Point };

export type BoundaryFillSelect =
  | 'largest'
  | 'all'
  | 'outer-added'
  | { readonly indices: readonly number[] }
  | { readonly seedPoints: readonly Point[] };

export interface BoundaryFillCellInfo {
  readonly index: number;
  readonly volume: number;
  readonly surfaceArea: number;
  readonly centroid: Point;
  readonly bounds: { readonly min: Point; readonly max: Point };
  readonly faceCount: number;
  readonly insideInputSolids: readonly number[];
}

export interface BoundaryFillOptions {
  readonly id?: string;
  readonly tolerance?: number;
}

export interface BoundaryFillResult {
  readonly brep: Brep;
  readonly selectedCellIndices: readonly number[];
  readonly cells: readonly BoundaryFillCellInfo[];
  readonly volume: number;
  readonly surfaceArea: number;
  readonly genus: number;
  readonly strictValid: boolean;
}

export class BoundaryFillError extends KernelError {
  constructor(readonly refusal: 'INPUT' | 'REFERENCE' | 'SELECTION' | 'GEOMETRY', detail: string) {
    super(`boundary fill: ${detail}`, { code: refusal });
    this.name = 'BoundaryFillError';
  }
}

interface HalfFaceCell {
  readonly halfFaces: readonly number[]; // indices in [0 .. 2 * pieces.length - 1], encoding (pieceIdx << 1) | (side < 0 ? 1 : 0)
  readonly volume: number;
  readonly surfaceArea: number;
  readonly centroid: Point;
  readonly bounds: { readonly min: Point; readonly max: Point };
  readonly faceCount: number;
  readonly insideInputSolids: readonly number[];
}

interface Arrangement {
  readonly id: string;
  readonly tol: number;
  readonly pieces: readonly SubdividedPiece[];
  readonly topo: CanonicalTopology;
  readonly cells: readonly HalfFaceCell[];
}

/** Triangulate a subdivided piece in UV (with 1-to-4 UV midpoint refinement for curved surfaces) and lift to 3D. */
function pieceTriangles3D(
  piece: SubdividedPiece,
  curveSamples: number,
  curvedSubdividePasses: number,
): { verts3: P3[]; tris: [number, number, number][]; flip: boolean } {
  const nonPlanar = piece.face.surf.kind !== 'plane';
  const sampleRing2 = (ring: readonly CurveSegment2[]): [number, number][] => {
    const out: [number, number][] = [];
    for (const seg of ring) {
      const n = !nonPlanar && seg.kind === 'line' ? 1 : seg.kind === 'line' ? Math.min(curveSamples, 6) : curveSamples;
      for (let k = 0; k < n; k++) out.push(segAtAny(seg, k / n));
    }
    return out;
  };
  let outer = sampleRing2(piece.region.outer);
  let holes = piece.region.holes.map(sampleRing2);
  let area2 = 0;
  for (let i = 0; i < outer.length; i++) {
    const p = outer[i], q = outer[(i + 1) % outer.length];
    area2 += p[0] * q[1] - q[0] * p[1];
  }
  const flip = area2 < 0;
  if (flip) {
    outer = reverseArr(outer);
    holes = holes.map(h => reverseArr(h));
  }
  const verts2: [number, number][] = outer.concat(holes.flat());
  let tris: [number, number, number][] = verts2.length >= 3 ? triangulatePolygonWithHoles(outer, holes) : [];
  if (nonPlanar && tris.length > 0 && curvedSubdividePasses > 0) {
    const midCache = new Map<string, number>();
    const midpoint = (i0: number, i1: number): number => {
      const key = i0 < i1 ? `${i0}|${i1}` : `${i1}|${i0}`;
      const hit = midCache.get(key);
      if (hit !== undefined) return hit;
      const a = verts2[i0], b = verts2[i1];
      const idx = verts2.length;
      verts2.push([(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5]);
      midCache.set(key, idx);
      return idx;
    };
    for (let pass = 0; pass < curvedSubdividePasses; pass++) {
      const next: [number, number, number][] = [];
      for (const [i0, i1, i2] of tris) {
        const m01 = midpoint(i0, i1);
        const m12 = midpoint(i1, i2);
        const m20 = midpoint(i2, i0);
        next.push([i0, m01, m20], [m01, i1, m12], [m20, m12, i2], [m01, m12, m20]);
      }
      tris = next;
    }
  }
  const verts3 = verts2.map(uv => to3(piece.face, uv));
  return { verts3, tris, flip };
}

/** Triangulate a single subdivided piece in UV and return its triangles in 3D for exact cell volume/area/centroid. */
function pieceMeshMoments(piece: SubdividedPiece): { signedVol: number; area: number; volMoment: P3; min: P3; max: P3 } {
  const { verts3, tris, flip } = pieceTriangles3D(piece, 12, 2);
  let signedVol = 0, area = 0;
  let vx = 0, vy = 0, vz = 0;
  let normDot = 0;
  const min: P3 = [Infinity, Infinity, Infinity];
  const max: P3 = [-Infinity, -Infinity, -Infinity];
  for (const p of verts3) {
    min[0] = Math.min(min[0], p[0]); min[1] = Math.min(min[1], p[1]); min[2] = Math.min(min[2], p[2]);
    max[0] = Math.max(max[0], p[0]); max[1] = Math.max(max[1], p[1]); max[2] = Math.max(max[2], p[2]);
  }
  for (const [i0, i1, i2] of tris) {
    const a = verts3[i0], b = verts3[i1], c = verts3[i2];
    const cr = cross(sub(b, a), sub(c, a));
    area += 0.5 * len(cr);
    normDot += dot(cr, piece.normal3);
    const tet6 = dot(a, cross(b, c));
    const signed = flip ? -tet6 / 6 : tet6 / 6;
    signedVol += signed;
    vx += signed * (a[0] + b[0] + c[0]) * 0.25;
    vy += signed * (a[1] + b[1] + c[1]) * 0.25;
    vz += signed * (a[2] + b[2] + c[2]) * 0.25;
  }
  // Ensure winding matches piece normal3 across the triangulated region.
  if (tris.length > 0 && Math.abs(signedVol) > 0 && (flip ? -1 : 1) * normDot < 0) {
    signedVol = -signedVol;
    vx = -vx; vy = -vy; vz = -vz;
  }
  return { signedVol, area, volMoment: [vx, vy, vz], min, max };
}

/** Triangulate faces once and classify point inside closed cell via majority vote across 3 non-collinear rays. */
function isPointInsideBrep(point: P3, faces: readonly SubdividedPiece[], tol: number): boolean {
  const faceTris: { face: GFace; verts3: P3[]; tris: readonly [number, number, number][] }[] = [];
  for (const p of faces) {
    const { verts3, tris } = pieceTriangles3D(p, 12, 2);
    if (tris.length) faceTris.push({ face: p.face, verts3, tris });
  }

  let insideVotes = 0;
  for (const dir of RAY_DIRS) {
    const triHits: number[] = [];
    for (const ft of faceTris) {
      const f = ft.face;
      if (point[0] < f.min[0] - tol || point[0] > f.max[0] + tol ||
          point[1] < f.min[1] - tol || point[1] > f.max[1] + tol ||
          point[2] < f.min[2] - tol || point[2] > f.max[2] + tol) {
        let tMax = Infinity;
        let tMin = 0;
        let miss = false;
        for (let k = 0; k < 3; k++) {
          const a = f.min[k] - tol, b = f.max[k] + tol;
          const t0 = (a - point[k]) / dir[k], t1 = (b - point[k]) / dir[k];
          tMin = Math.max(tMin, Math.min(t0, t1));
          tMax = Math.min(tMax, Math.max(t0, t1));
          if (tMin > tMax) { miss = true; break; }
        }
        if (miss) continue;
      }
      for (const [i0, i1, i2] of ft.tris) {
        const v0 = ft.verts3[i0], v1 = ft.verts3[i1], v2 = ft.verts3[i2];
        const e1 = sub(v1, v0), e2 = sub(v2, v0);
        const h = cross(dir, e2);
        const det = dot(e1, h);
        if (Math.abs(det) < 1e-14) continue;
        const inv = 1 / det;
        const s = sub(point, v0);
        const u = inv * dot(s, h);
        if (u < 0 || u > 1) continue;
        const q = cross(s, e1);
        const v = inv * dot(dir, q);
        if (v < 0 || u + v > 1) continue;
        const t = inv * dot(e2, q);
        if (t > 1e-9) triHits.push(t);
      }
    }
    triHits.sort((a, b) => a - b);
    let count = 0;
    for (let i = 0; i < triHits.length; i++) {
      if (i === 0 || triHits[i] - triHits[i - 1] > 1e-7) count++;
    }
    if ((count & 1) === 1) insideVotes++;
  }
  return insideVotes >= 2;
}

interface DihedralUse {
  readonly idx: number;
  readonly inward3: P3;
  readonly normal3: P3;
}

interface DihedralIncident {
  readonly idx: number;
  readonly theta: number;
  readonly incSign: 1 | -1; // half-face (+incSign) faces toward increasing theta (next in cyclic order)
}

/** Sort half-face uses around an edge in CCW radial dihedral order around edge tangent `Te`. */
function sortEdgeIncidents(
  eRec: CanonicalTopology['edges'][number],
  uses: readonly DihedralUse[],
): DihedralIncident[] {
  const [et0, et1] = curveDomain(eRec.curve);
  const Te = curveTangentAt(eRec.curve, (et0 + et1) * 0.5);
  const alt = Math.abs(Te[0]) < 0.8 ? ALT_AXIS_X : ALT_AXIS_Y;
  const U = unit(cross(alt, Te));
  const V = unit(cross(Te, U));
  const incidents: DihedralIncident[] = [];
  for (const u of uses) {
    const wProj = sub(u.inward3, scaleVec(Te, dot(u.inward3, Te)));
    const W = len(wProj) > 1e-12 ? unit(wProj) : U;
    const theta = Math.atan2(dot(W, V), dot(W, U));
    const cwTest = dot(u.normal3, cross(Te, W));
    incidents.push({ idx: u.idx, theta, incSign: cwTest >= 0 ? 1 : -1 });
  }
  incidents.sort((a, b) => a.theta - b.theta);
  return incidents;
}

/** Build full arrangement graph across inputs, peel open boundary fins, and extract all enclosed minimal 3D cells. */
function computeArrangement(inputs: readonly BoundaryFillInput[], options: BoundaryFillOptions): Arrangement {
  if (inputs.length < 2) throw new BoundaryFillError('INPUT', 'boundary fill requires at least 2 boundary tools (surfaces, planes, or solids)');
  const id = options.id ?? 'boundary_fill';

  // First pass: estimate geometric extent from B-rep inputs so infinite planes can be bounded tightly past everything.
  const bMin: P3 = [Infinity, Infinity, Infinity];
  const bMax: P3 = [-Infinity, -Infinity, -Infinity];
  const growPoint = (p: Point) => {
    if (p[0] < bMin[0]) bMin[0] = p[0]; if (p[0] > bMax[0]) bMax[0] = p[0];
    if (p[1] < bMin[1]) bMin[1] = p[1]; if (p[1] > bMax[1]) bMax[1] = p[1];
    if (p[2] < bMin[2]) bMin[2] = p[2]; if (p[2] > bMax[2]) bMax[2] = p[2];
  };
  const growBrep = (brep: Brep) => {
    for (const v of brep.vertices) growPoint(v.point);
    for (const e of brep.edges) for (const cp of e.curve.controlPoints) growPoint(cp);
  };
  let hasBrep = false;
  const planeInfos: { ti: number; id: string; o: Point; n: P3 }[] = [];
  for (let ti = 0; ti < inputs.length; ti++) {
    const inp = inputs[ti];
    if (inp.kind === 'brep') { growBrep(inp.brep); hasBrep = true; }
    else {
      const nLen = len(inp.normal);
      if (!(nLen > 1e-12)) throw new BoundaryFillError('INPUT', `plane #${ti} normal cannot be zero`);
      planeInfos.push({ ti, id: inp.id ?? `${id}_p${ti}`, o: inp.origin, n: scaleVec(inp.normal, 1 / nLen) });
    }
  }
  // Intersect triples of non-coplanar planes to locate pure-plane enclosed cells anywhere in space.
  let hasTriple = false;
  const maxPlaneTriples = Math.min(planeInfos.length, 32);
  for (let i = 0; i < maxPlaneTriples; i++) {
    const p1 = planeInfos[i], d1 = dot(p1.n, p1.o);
    for (let j = i + 1; j < maxPlaneTriples; j++) {
      const p2 = planeInfos[j], d2 = dot(p2.n, p2.o);
      const n23_base = cross(p1.n, p2.n);
      if (len(n23_base) <= 1e-6) continue;
      for (let k = j + 1; k < maxPlaneTriples; k++) {
        const p3 = planeInfos[k], d3 = dot(p3.n, p3.o);
        const n2x3 = cross(p2.n, p3.n);
        const det = dot(p1.n, n2x3);
        if (Math.abs(det) <= 1e-3) continue;
        const n3x1 = cross(p3.n, p1.n);
        const n1x2 = n23_base;
        growPoint([
          (d1 * n2x3[0] + d2 * n3x1[0] + d3 * n1x2[0]) / det,
          (d1 * n2x3[1] + d2 * n3x1[1] + d3 * n1x2[1]) / det,
          (d1 * n2x3[2] + d2 * n3x1[2] + d3 * n1x2[2]) / det,
        ]);
        hasTriple = true;
      }
    }
  }
  if (hasBrep && !hasTriple) {
    const brepCenter = scaleVec(add(bMin, bMax), 0.5);
    for (const p of planeInfos) {
      growPoint(sub(brepCenter, scaleVec(p.n, dot(sub(brepCenter, p.o), p.n))));
    }
  } else if (!hasBrep && !hasTriple) {
    for (const p of planeInfos) growPoint(p.o);
  }
  const hasBounds = bMin[0] <= bMax[0];
  const extentLen = hasBounds ? len(sub(bMax, bMin)) : 0;
  const coordScale = hasBounds ? Math.max(10, extentLen, geometryScaleMM([bMin, bMax])) : 200;
  const tol = Math.max(options.tolerance ?? 0, linearToleranceMM(coordScale));
  const span = Math.max(50, extentLen * 2.5);
  const center: P3 = hasBounds ? scaleVec(add(bMin, bMax), 0.5) : [0, 0, 0];

  const faceEntries: { face: GFace; tool: number }[] = [];
  const solidToolFaces = new Map<number, SubdividedPiece[]>();
  const solidToolIndices: number[] = [];

  for (let ti = 0; ti < inputs.length; ti++) {
    const inp = inputs[ti];
    if (inp.kind === 'brep') {
      const converted = brepToGFaces(inp.brep, ti, tol);
      if (!converted.length) throw new BoundaryFillError('REFERENCE', `boundary tool #${ti} contains no faces`);
      for (const c of converted) faceEntries.push({ face: c.face, tool: ti });
      if (inp.brep.bodies.some(b => b.kind === 'solid')) {
        solidToolIndices.push(ti);
        solidToolFaces.set(ti, subdivideGFaces(converted.map(c => ({ face: c.face, tool: ti })), tol));
      }
    }
  }
  for (const p of planeInfos) {
    // Center the bounded plane patch around the projection of `center` onto the plane so all solids/cells are covered.
    const projCenter = sub(center, scaleVec(p.n, dot(sub(center, p.o), p.n)));
    faceEntries.push({ face: boundedPlaneGFace(p.id, projCenter, p.n, span, p.ti), tool: p.ti });
  }

  // Pairwise surface-surface intersection between faces from distinct tools (and within same multi-sheet tool if separate faces).
  for (let i = 0; i < faceEntries.length; i++) {
    for (let j = i + 1; j < faceEntries.length; j++) {
      if (faceEntries[i].tool === faceEntries[j].tool) continue;
      intersectGFaces(faceEntries[i].face, faceEntries[j].face, tol, span);
    }
  }

  // Split every face into elementary trimmed regions.
  const rawPieces = subdivideGFaces(faceEntries, tol);
  if (!rawPieces.length) throw new BoundaryFillError('GEOMETRY', 'inputs do not intersect to form any valid surface regions');

  // Deduplicate coplanar/overlapping pieces with identical centroids & normals? Keep distinct until canonical topology checks.
  const topo0 = buildCanonicalTopology(id, rawPieces, tol);

  // Deduplicate duplicate/coincident pieces (e.g. coplanar box face and capping plane) that share identical edge sets.
  const sigMap = new Map<string, number[]>();
  const uniqueMask = new Array<boolean>(rawPieces.length).fill(true);
  const dupTol = Math.max(tol * 100, 1e-4);
  for (let pi = 0; pi < rawPieces.length; pi++) {
    const edgeSet = topo0.pieceLoops[pi].flat().map(u => u.edgeIdx).sort((a, b) => a - b).join(',');
    const cands = sigMap.get(edgeSet);
    let duplicate = false;
    if (cands) {
      for (const prevIdx of cands) {
        if (Math.abs(dot(rawPieces[pi].normal3, rawPieces[prevIdx].normal3)) <= 0.99) continue;
        const uv = to2(rawPieces[prevIdx].face, rawPieces[pi].point3);
        const proj = to3(rawPieces[prevIdx].face, uv);
        if (len(sub(proj, rawPieces[pi].point3)) <= dupTol && locateInRegion(uv, rawPieces[prevIdx].region, dupTol) !== 'out') {
          duplicate = true;
          break;
        }
      }
      if (duplicate) {
        uniqueMask[pi] = false;
        continue;
      }
      cands.push(pi);
    } else {
      sigMap.set(edgeSet, [pi]);
    }
  }
  const pieces = rawPieces.filter((_, i) => uniqueMask[i]);
  const topo = pieces.length === rawPieces.length ? topo0 : buildCanonicalTopology(id, pieces, tol);

  // Peeling step: any canonical edge with total incidence use count < 2 cannot belong to a closed solid shell!
  const activePiece = new Array<boolean>(pieces.length).fill(true);
  const edgePieces: number[][] = Array.from({ length: topo.edges.length }, (): number[] => []);
  const edgeUseCount = new Int32Array(topo.edges.length);
  for (let pi = 0; pi < pieces.length; pi++) {
    for (const r of topo.pieceLoops[pi]) for (const u of r) {
      edgeUseCount[u.edgeIdx]++;
      edgePieces[u.edgeIdx].push(pi);
    }
  }

  const peelQueue: number[] = [];
  for (let ei = 0; ei < topo.edges.length; ei++) {
    if (edgeUseCount[ei] === 1) {
      for (const cand of edgePieces[ei]) peelQueue.push(cand);
    }
  }
  while (peelQueue.length) {
    const pi = peelQueue.pop()!;
    if (!activePiece[pi]) continue;
    activePiece[pi] = false;
    for (const r of topo.pieceLoops[pi]) for (const u of r) {
      edgeUseCount[u.edgeIdx]--;
      if (edgeUseCount[u.edgeIdx] === 1) {
        for (const cand of edgePieces[u.edgeIdx]) {
          if (activePiece[cand]) peelQueue.push(cand);
        }
      }
    }
  }

  const numHF = pieces.length * 2;
  const hfActive = new Array<boolean>(numHF).fill(false);
  for (let pi = 0; pi < pieces.length; pi++) {
    if (activePiece[pi]) {
      hfActive[pi * 2] = true;
      hfActive[pi * 2 + 1] = true;
    }
  }

  // Dihedral radial sorting around each surviving edge to pair half-faces enclosing each minimal 3D wedge.
  const parent = new Int32Array(numHF);
  for (let i = 0; i < numHF; i++) parent[i] = i;
  const find = (x: number): number => {
    while (parent[x] !== x) x = parent[x] = parent[parent[x]];
    return x;
  };
  const unite = (a: number, b: number): void => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  for (let ei = 0; ei < topo.edges.length; ei++) {
    const eRec = topo.edges[ei];
    const usesAtEdge: DihedralUse[] = [];
    for (const pi of edgePieces[ei]) {
      if (!activePiece[pi]) continue;
      for (const r of topo.pieceLoops[pi]) for (const u of r) {
        if (u.edgeIdx === ei) usesAtEdge.push({ idx: pi, inward3: u.inward3, normal3: u.normal3 });
      }
    }
    if (usesAtEdge.length < 2) continue;
    const incidents = sortEdgeIncidents(eRec, usesAtEdge);
    const k = incidents.length;
    for (let idx = 0; idx < k; idx++) {
      const cur = incidents[idx];
      const nxt = incidents[(idx + 1) % k];
      const curHF = cur.idx * 2 + (cur.incSign > 0 ? 0 : 1);
      const nxtHF = nxt.idx * 2 + (-nxt.incSign > 0 ? 0 : 1);
      if (hfActive[curHF] && hfActive[nxtHF]) {
        unite(curHF, nxtHF);
      }
    }
  }

  // Group half-faces into connected shell components.
  const comps = new Map<number, number[]>();
  for (let hf = 0; hf < numHF; hf++) {
    if (!hfActive[hf]) continue;
    const r = find(hf);
    const arr = comps.get(r);
    if (arr) arr.push(hf);
    else comps.set(r, [hf]);
  }

  const pieceMoments = pieces.map((p, pi) => (activePiece[pi] ? pieceMeshMoments(p) : null));
  const rawCells: HalfFaceCell[] = [];

  for (const members of comps.values()) {
    // Reject degenerate self-connected baffle components where the same piece appears on BOTH +1 and -1 sides.
    const pieceUseSet = new Set<number>();
    let selfFolded = false;
    for (const hf of members) {
      const pi = hf >> 1;
      if (pieceUseSet.has(pi)) { selfFolded = true; break; }
      pieceUseSet.add(pi);
    }
    if (selfFolded || members.length < 2) continue;

    // Also verify every canonical edge within the component is used in balanced pairs inside this cell!
    const cellEdgeDeg = new Map<number, number>();
    for (const hf of members) {
      const pi = hf >> 1;
      for (const r of topo.pieceLoops[pi]) for (const u of r) {
        cellEdgeDeg.set(u.edgeIdx, (cellEdgeDeg.get(u.edgeIdx) ?? 0) + 1);
      }
    }
    let closedCell = true;
    for (const deg of cellEdgeDeg.values()) {
      if (deg % 2 !== 0) { closedCell = false; break; }
    }
    if (!closedCell) continue;

    let vol = 0, area = 0;
    let vx = 0, vy = 0, vz = 0;
    const min: P3 = [Infinity, Infinity, Infinity];
    const max: P3 = [-Infinity, -Infinity, -Infinity];
    for (const hf of members) {
      const pi = hf >> 1;
      const side = (hf & 1) === 0 ? 1 : -1;
      const m = pieceMoments[pi]!;
      vol += side * m.signedVol;
      vx += side * m.volMoment[0];
      vy += side * m.volMoment[1];
      vz += side * m.volMoment[2];
      area += m.area;
      min[0] = Math.min(min[0], m.min[0]); min[1] = Math.min(min[1], m.min[1]); min[2] = Math.min(min[2], m.min[2]);
      max[0] = Math.max(max[0], m.max[0]); max[1] = Math.max(max[1], m.max[1]); max[2] = Math.max(max[2], m.max[2]);
    }
    // Dihedral cycle pairs half-faces pointing INWARD into each bounded wedge;
    // therefore bounded interior cells have `vol < 0` (whereas the unbounded exterior void shell has `vol > 0`).
    // Flip each bounded cell's half-face sides so stored shells carry outward-pointing solid normals!
    if (vol >= -Math.max(tol * tol * tol, 1e-6)) continue;
    const cellVol = -vol;
    const centroid: Point = [-vx / cellVol, -vy / cellVol, -vz / cellVol];
    const outwardHalfFaces = members.map(hf => hf ^ 1);
    const insideInputSolids = solidToolIndices.filter(ti => {
      const faces = solidToolFaces.get(ti);
      return faces ? isPointInsideBrep(centroid, faces, tol) : false;
    });
    rawCells.push({
      halfFaces: outwardHalfFaces,
      volume: cellVol,
      surfaceArea: area,
      centroid,
      bounds: { min, max },
      faceCount: outwardHalfFaces.length,
      insideInputSolids,
    });
  }

  // Deterministic ordering: largest volume first (ties broken by centroid z, y, x).
  rawCells.sort((a, b) => {
    if (Math.abs(b.volume - a.volume) > 1e-6) return b.volume - a.volume;
    if (Math.abs(a.centroid[2] - b.centroid[2]) > 1e-5) return a.centroid[2] - b.centroid[2];
    if (Math.abs(a.centroid[1] - b.centroid[1]) > 1e-5) return a.centroid[1] - b.centroid[1];
    return a.centroid[0] - b.centroid[0];
  });

  if (!rawCells.length) {
    throw new BoundaryFillError('GEOMETRY', 'the boundary tools do not enclose any closed watertight volume cell');
  }

  return { id, tol, pieces, topo, cells: rawCells };
}

function scaleVec(v: Point, k: number): P3 {
  return [v[0] * k, v[1] * k, v[2] * k];
}

function resolveCellSelection(arr: Arrangement, select: BoundaryFillSelect): number[] {
  const cells = arr.cells;
  if (select === 'largest') return [0];
  if (select === 'all') return cells.map((_, i) => i);
  if (select === 'outer-added') {
    const added = cells.map((c, i) => (c.insideInputSolids.length === 0 ? i : -1)).filter(i => i >= 0);
    if (!added.length) throw new BoundaryFillError('GEOMETRY', 'no newly added enclosed cells outside input solids');
    return added;
  }
  if (!select || typeof select !== 'object') {
    throw new BoundaryFillError('INPUT', 'select must be "largest", "all", "outer-added", { indices }, or { seedPoints }');
  }
  if ('indices' in select) {
    if (!Array.isArray(select.indices) || !select.indices.length) throw new BoundaryFillError('INPUT', 'cellIndices cannot be empty');
    const uniq = [...new Set(select.indices)];
    for (const idx of uniq) {
      if (!Number.isInteger(idx) || idx < 0 || idx >= cells.length) {
        throw new BoundaryFillError('SELECTION', `cell index ${idx} out of range [0..${cells.length - 1}]`);
      }
    }
    return uniq;
  }
  if (!('seedPoints' in select) || !Array.isArray(select.seedPoints) || !select.seedPoints.length) {
    throw new BoundaryFillError('INPUT', 'seedPoints cannot be empty');
  }
  // Seed points: classify point against each cell's half-faces!
  const chosen = new Set<number>();
  for (const pt of select.seedPoints) {
    if (!Array.isArray(pt) || pt.length !== 3 || !pt.every(n => typeof n === 'number' && Number.isFinite(n))) {
      throw new BoundaryFillError('INPUT', 'each seedPoint must be a finite [x, y, z] point');
    }
    const seedPt: Point = [pt[0], pt[1], pt[2]];
    let matched = false;
    for (let ci = 0; ci < cells.length; ci++) {
      const c = cells[ci];
      if (
        seedPt[0] >= c.bounds.min[0] - arr.tol && seedPt[0] <= c.bounds.max[0] + arr.tol &&
        seedPt[1] >= c.bounds.min[1] - arr.tol && seedPt[1] <= c.bounds.max[1] + arr.tol &&
        seedPt[2] >= c.bounds.min[2] - arr.tol && seedPt[2] <= c.bounds.max[2] + arr.tol
      ) {
        const cellFaces = c.halfFaces.map(hf => arr.pieces[hf >> 1]);
        if (isPointInsideBrep(seedPt, cellFaces, arr.tol)) {
          chosen.add(ci);
          matched = true;
          break;
        }
      }
    }
    if (!matched) {
      throw new BoundaryFillError('SELECTION', `seed point (${seedPt.map(v => +v.toFixed(2)).join(', ')}) does not lie inside any enclosed cell`);
    }
  }
  return [...chosen];
}

/** Discover and inspect all minimal closed volume cells formed by the boundary tools without building the solid B-rep yet. */
export function inspectBoundaryFillCells(
  inputs: readonly BoundaryFillInput[],
  options: BoundaryFillOptions = {},
): readonly BoundaryFillCellInfo[] {
  const arr = computeArrangement(inputs, options);
  return arr.cells.map((c, index) => ({
    index,
    volume: c.volume,
    surfaceArea: c.surfaceArea,
    centroid: c.centroid,
    bounds: c.bounds,
    faceCount: c.faceCount,
    insideInputSolids: c.insideInputSolids,
  }));
}

/**
 * Materialize selected enclosed cell(s) from intersecting surfaces, planes, and solids
 * into a closed watertight `strict: true` solid B-rep.
 */
export function boundaryFillSolid(
  inputs: readonly BoundaryFillInput[],
  select: BoundaryFillSelect = 'largest',
  options: BoundaryFillOptions = {},
): BoundaryFillResult {
  const arr = computeArrangement(inputs, options);
  const selectedCellIndices = resolveCellSelection(arr, select);
  const cellInfos: BoundaryFillCellInfo[] = arr.cells.map((c, index) => ({
    index,
    volume: c.volume,
    surfaceArea: c.surfaceArea,
    centroid: c.centroid,
    bounds: c.bounds,
    faceCount: c.faceCount,
    insideInputSolids: c.insideInputSolids,
  }));

  // Union of selected cells: internal shared walls appear with BOTH (+1) and (-1) sides and cancel out!
  const pieceSides = new Map<number, Set<1 | -1>>();
  for (const ci of selectedCellIndices) {
    for (const hf of arr.cells[ci].halfFaces) {
      const pi = hf >> 1;
      const side: 1 | -1 = (hf & 1) === 0 ? 1 : -1;
      const cur = pieceSides.get(pi);
      if (cur) {
        if (cur.has(-side as 1 | -1)) cur.delete(-side as 1 | -1);
        else cur.add(side);
      } else {
        pieceSides.set(pi, new Set([side]));
      }
    }
  }

  const keptHalfFaces: { pieceIdx: number; side: 1 | -1 }[] = [];
  for (const [pieceIdx, sides] of pieceSides) {
    for (const side of sides) keptHalfFaces.push({ pieceIdx, side });
  }
  if (!keptHalfFaces.length) {
    throw new BoundaryFillError('GEOMETRY', 'selected cells cancelled out leaving zero boundary faces');
  }

  // Group kept half-faces into closed connected components (multiple shells or outer shell + cavity shell!).
  const edgeToKept = new Map<number, number[]>();
  const keptLoops = keptHalfFaces.map(({ pieceIdx, side }, ki) => {
    const baseRings = arr.topo.pieceLoops[pieceIdx];
    const oriented = baseRings.map(ring =>
      side > 0
        ? ring.map(u => ({ edgeIdx: u.edgeIdx, sense: u.sense, inward3: u.inward3, normal3: u.normal3 }))
        : reverseArr(ring).map(u => ({ edgeIdx: u.edgeIdx, sense: u.sense === 'forward' ? ('reversed' as const) : ('forward' as const), inward3: u.inward3, normal3: u.normal3 })),
    );
    for (const ring of oriented) for (const u of ring) {
      const list = edgeToKept.get(u.edgeIdx);
      if (list) list.push(ki);
      else edgeToKept.set(u.edgeIdx, [ki]);
    }
    return oriented;
  });

  // Connectivity via dihedral wedge pairing at non-manifold edges (e.g. diagonal checkerboard cells touching along an edge).
  const kRoot = Array.from({ length: keptHalfFaces.length }, (_, i) => i);
  const findShell = (x: number): number => {
    while (kRoot[x] !== x) x = kRoot[x] = kRoot[kRoot[x]];
    return x;
  };
  const uniteShell = (a: number, b: number): void => {
    const ra = findShell(a), rb = findShell(b);
    if (ra !== rb) kRoot[rb] = ra;
  };
  for (const [edgeIdx, inc] of edgeToKept) {
    if (inc.length === 2) {
      uniteShell(inc[0], inc[1]);
    } else if (inc.length > 2) {
      const uses: DihedralUse[] = [];
      for (const ki of inc) {
        for (const ring of keptLoops[ki]) for (const u of ring) {
          if (u.edgeIdx === edgeIdx) uses.push({ idx: ki, inward3: u.inward3, normal3: u.normal3 });
        }
      }
      const incidents = sortEdgeIncidents(arr.topo.edges[edgeIdx], uses);
      for (let i = 0; i < incidents.length; i++) {
        const cur = incidents[i];
        const nxt = incidents[(i + 1) % incidents.length];
        // Solid lies inside wedge (cur -> nxt) when cur faces -theta and nxt faces +theta.
        if (keptHalfFaces[cur.idx].side === -cur.incSign && keptHalfFaces[nxt.idx].side === nxt.incSign) {
          uniteShell(cur.idx, nxt.idx);
        }
      }
    }
  }
  const shellsByRoot = new Map<number, number[]>();
  for (let ki = 0; ki < keptHalfFaces.length; ki++) {
    const r = findShell(ki);
    const arrK = shellsByRoot.get(r);
    if (arrK) arrK.push(ki);
    else shellsByRoot.set(r, [ki]);
  }
  const shellIndexOfKept = new Int32Array(keptHalfFaces.length);
  const shellGroups = [...shellsByRoot.values()];
  for (let si = 0; si < shellGroups.length; si++) {
    for (const ki of shellGroups[si]) shellIndexOfKept[ki] = si;
  }

  // When distinct shells/bodies touch along a shared edge or vertex, clone per-shell edge/vertex records so every shell stays manifold.
  const edgeShellSets = new Map<number, Set<number>>();
  const vertShellSets = new Map<number, Set<number>>();
  for (let ki = 0; ki < keptHalfFaces.length; ki++) {
    const si = shellIndexOfKept[ki];
    for (const ring of keptLoops[ki]) for (const u of ring) {
      let es = edgeShellSets.get(u.edgeIdx);
      if (!es) { es = new Set(); edgeShellSets.set(u.edgeIdx, es); }
      es.add(si);
      const eRec = arr.topo.edges[u.edgeIdx];
      for (const vi of [eRec.v0, eRec.v1]) {
        let vs = vertShellSets.get(vi);
        if (!vs) { vs = new Set(); vertShellSets.set(vi, vs); }
        vs.add(si);
      }
    }
  }
  const vertexOutByKey = new Map<string, BrepVertexInput>();
  const vertIdFor = (vi: number, si: number): string => {
    const multi = (vertShellSets.get(vi)?.size ?? 0) > 1;
    const key = multi ? `${vi}@${si}` : `${vi}`;
    if (!vertexOutByKey.has(key)) {
      const base = arr.topo.vertices[vi];
      vertexOutByKey.set(key, {
        id: multi ? `${base.id}_s${si}` : base.id,
        point: base.point,
        tolerance: base.tolerance,
      });
    }
    return vertexOutByKey.get(key)!.id;
  };
  const edgeOutByKey = new Map<string, BrepEdgeInput>();
  const edgeIdFor = (ei: number, si: number): string => {
    const multi = (edgeShellSets.get(ei)?.size ?? 0) > 1;
    const key = multi ? `${ei}@${si}` : `${ei}`;
    if (!edgeOutByKey.has(key)) {
      const base = arr.topo.edges[ei];
      const eid = multi ? `${base.id}_s${si}` : base.id;
      const curve = multi ? {
        kind: base.curve.kind,
        id: eid,
        degree: base.curve.degree,
        knots: base.curve.knots,
        controlPoints: base.curve.controlPoints,
        weights: base.curve.weights,
      } : base.curve;
      edgeOutByKey.set(key, {
        id: eid,
        name: eid,
        curve,
        vertices: [vertIdFor(base.v0, si), vertIdFor(base.v1, si)],
        tolerance: base.tolerance,
      });
    }
    return edgeOutByKey.get(key)!.id;
  };

  const nameCounts = new Map<string, number>();
  const uniqueFaceName = (base: string): string => {
    const n = (nameCounts.get(base) ?? 0) + 1;
    nameCounts.set(base, n);
    return n === 1 ? base : `${base}#${n}`;
  };
  const builtFacesPerKept: BrepFaceInput[] = keptHalfFaces.map(({ pieceIdx, side }, ki) => {
    const piece = arr.pieces[pieceIdx];
    const si = shellIndexOfKept[ki];
    const rings = keptLoops[ki];
    const fitted = fitSurfaceForPiece(`${arr.id}_s${ki}`, piece.face.surf, side, rings, arr.topo.edges, piece.origFace);
    return buildFaceInput(
      `${arr.id}_f${ki}`,
      uniqueFaceName(piece.face.name ?? `${arr.id}.face${ki}`),
      fitted.surface,
      fitted.sense,
      fitted.analytic,
      rings.map((r, li) => ({
        kind: li === 0 ? ('outer' as const) : ('inner' as const),
        uses: r.map(u => ({ edge: edgeIdFor(u.edgeIdx, si), sense: u.sense })),
      })),
    );
  });

  // Separate outer shells (positive signed volume) and cavity shells (negative signed volume).
  const shellInfos = shellGroups.map(members => {
    let signedVol = 0;
    for (const ki of members) {
      const m = pieceMeshMoments(arr.pieces[keptHalfFaces[ki].pieceIdx]);
      signedVol += keptHalfFaces[ki].side * m.signedVol;
    }
    return { members, signedVol };
  });
  const outers = shellInfos.filter(s => s.signedVol > 0);
  const cavities = shellInfos.filter(s => s.signedVol <= 0);
  if (!outers.length) {
    throw new BoundaryFillError('GEOMETRY', 'selected region has non-positive enclosed volume');
  }

  const bodies: BrepBodyInput[] = outers.map((outer, bi) => {
    const outerShell: BrepShellInput = {
      id: `${arr.id}_s${bi}_outer`,
      closed: true,
      faces: outer.members.map(ki => builtFacesPerKept[ki]),
    };
    const bodyCavities: BrepShellInput[] = [];
    if (outers.length === 1) {
      cavities.forEach((cav, ci) => {
        bodyCavities.push({
          id: `${arr.id}_s${bi}_cav${ci}`,
          closed: true,
          faces: cav.members.map(ki => builtFacesPerKept[ki]),
        });
      });
    } else {
      const outerFaces = outer.members.map(ki => arr.pieces[keptHalfFaces[ki].pieceIdx]);
      cavities.forEach((cav, ci) => {
        const probe = arr.pieces[keptHalfFaces[cav.members[0]].pieceIdx].point3;
        if (isPointInsideBrep(probe, outerFaces, arr.tol)) {
          bodyCavities.push({
            id: `${arr.id}_s${bi}_cav${ci}`,
            closed: true,
            faces: cav.members.map(ki => builtFacesPerKept[ki]),
          });
        }
      });
    }
    return {
      id: `${arr.id}_body${bi}`,
      kind: 'solid',
      shells: [outerShell].concat(bodyCavities),
    };
  });

  const vertices: BrepVertexInput[] = [...vertexOutByKey.values()];
  const edges: BrepEdgeInput[] = [...edgeOutByKey.values()];

  const brep = buildBrep({
    source: { family: 'boundary-fill', id: arr.id },
    vertices,
    edges,
    bodies,
    tolerance: arr.tol,
  });
  normalizeBrepEdgeNames(brep);

  const report = checkBrep(brep, { strict: true });
  if (!report.valid) {
    throw new BoundaryFillError('GEOMETRY', `resulting solid failed strict B-rep validation: ${report.issues[0]}`);
  }
  const mass = brepMassProperties(brep, 1);
  if (!(mass.volume > 0)) {
    throw new BoundaryFillError('GEOMETRY', `resulting solid has non-positive volume (${mass.volume})`);
  }
  const surfaceArea = brepSurfaceArea(brep);

  return {
    brep,
    selectedCellIndices,
    cells: cellInfos,
    volume: mass.volume,
    surfaceArea,
    genus: report.topology[0]?.genus ?? 0,
    strictValid: report.valid,
  };
}

// Keep unused helpers cleanly referenced if needed by consumers
export { geometryScaleMM, curveEvaluator };
