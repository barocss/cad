// Boundary Fill to Solid (layer 2 brep):
// Takes 2..N intersecting sheets, solids, and/or infinite planes; computes pairwise intersections;
// splits into elementary regions; builds a canonical 3D edge/vertex graph; peels open/dangling
// boundary fins; extracts all minimal enclosed 3D volume cells via dihedral wedge cycles around edges;
// and materializes user-selected cell(s) into a watertight `strict: true` B-rep solid.
import { KernelError } from '../core/barocss-error.js';
import { curveDomain, curveEvaluator } from '../core/math.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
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
import { segAt as segAtAny, type CurveSegment2 } from './curved-arrangement.js';
import { to3 } from './analytic-surface.js';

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

/** Triangulate a single subdivided piece in UV and return its triangles in 3D for exact cell volume/area/centroid. */
function pieceMeshMoments(piece: SubdividedPiece, tol: number): { signedVol: number; area: number; volMoment: P3; areaMoment: P3; min: P3; max: P3 } {
  const sampleRing3 = (ring: readonly CurveSegment2[]): [number, number][] => {
    const out: [number, number][] = [];
    for (const seg of ring) {
      const n = seg.kind === 'line' ? 1 : 12;
      for (let k = 0; k < n; k++) out.push(segAtAny(seg, k / n));
    }
    return out;
  };
  const polyArea = (pts: readonly [number, number][]): number => {
    let a = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], q = pts[(i + 1) % pts.length];
      a += p[0] * q[1] - q[0] * p[1];
    }
    return a * 0.5;
  };
  let outer = sampleRing3(piece.region.outer);
  let holes = piece.region.holes.map(sampleRing3);
  const flip = polyArea(outer) < 0;
  if (flip) {
    outer = outer.slice().reverse();
    holes = holes.map(h => h.slice().reverse());
  }
  const verts2 = outer.concat(holes.flat());
  const verts3 = verts2.map(uv => to3(piece.face, uv));
  const tris = verts2.length >= 3 ? triangulatePolygonWithHoles(outer, holes) : [];
  let signedVol = 0, area = 0;
  let vx = 0, vy = 0, vz = 0;
  let ax = 0, ay = 0, az = 0;
  const min: P3 = [Infinity, Infinity, Infinity];
  const max: P3 = [-Infinity, -Infinity, -Infinity];
  for (const p of verts3) {
    min[0] = Math.min(min[0], p[0]); min[1] = Math.min(min[1], p[1]); min[2] = Math.min(min[2], p[2]);
    max[0] = Math.max(max[0], p[0]); max[1] = Math.max(max[1], p[1]); max[2] = Math.max(max[2], p[2]);
  }
  for (const [i0, i1, i2] of tris) {
    const a = verts3[i0], b = verts3[i1], c = verts3[i2];
    const cr = cross(sub(b, a), sub(c, a));
    const triArea = 0.5 * len(cr);
    area += triArea;
    const cx = (a[0] + b[0] + c[0]) / 3;
    const cy = (a[1] + b[1] + c[1]) / 3;
    const cz = (a[2] + b[2] + c[2]) / 3;
    ax += triArea * cx; ay += triArea * cy; az += triArea * cz;
    const tet6 = dot(a, cross(b, c));
    const signed = flip ? -tet6 / 6 : tet6 / 6;
    signedVol += signed;
    vx += signed * (a[0] + b[0] + c[0]) * 0.25;
    vy += signed * (a[1] + b[1] + c[1]) * 0.25;
    vz += signed * (a[2] + b[2] + c[2]) * 0.25;
  }
  // Ensure winding matches piece normal3 at interior sample.
  if (tris.length > 0 && Math.abs(signedVol) > 0) {
    const [i0, i1, i2] = tris[0];
    const cr = cross(sub(verts3[i1], verts3[i0]), sub(verts3[i2], verts3[i0]));
    if ((flip ? -1 : 1) * dot(cr, piece.normal3) < 0) {
      signedVol = -signedVol;
      vx = -vx; vy = -vy; vz = -vz;
    }
  }
  return { signedVol, area, volMoment: [vx, vy, vz], areaMoment: [ax, ay, az], min, max };
}

/** Ray-triangle parity test against closed solid B-rep mesh to classify whether a centroid is inside a solid input. */
function isPointInsideBrep(point: P3, faces: readonly SubdividedPiece[], tol: number): boolean {
  // Cast ray along irrational tilt direction so coplanar/edge grazes are vanishingly rare.
  const dir: P3 = unit([0.371390676, 0.557086015, 0.742781353]);
  const triHits: number[] = [];
  for (const p of faces) {
    if (point[0] < p.face.min[0] - tol || point[0] > p.face.max[0] + tol ||
        point[1] < p.face.min[1] - tol || point[1] > p.face.max[1] + tol ||
        point[2] < p.face.min[2] - tol || point[2] > p.face.max[2] + tol) {
      // Quick ray vs box miss check: only check ray slab intersection for +dir.
      let tMax = Infinity;
      let tMin = 0;
      let miss = false;
      for (let k = 0; k < 3; k++) {
        const a = p.face.min[k] - tol, b = p.face.max[k] + tol;
        const t0 = (a - point[k]) / dir[k], t1 = (b - point[k]) / dir[k];
        tMin = Math.max(tMin, Math.min(t0, t1));
        tMax = Math.min(tMax, Math.max(t0, t1));
        if (tMin > tMax) { miss = true; break; }
      }
      if (miss) continue;
    }
    const sampleRing = (ring: readonly CurveSegment2[]): [number, number][] => {
      const out: [number, number][] = [];
      for (const s of ring) {
        const n = s.kind === 'line' ? 1 : 8;
        for (let i = 0; i < n; i++) out.push(segAtAny(s, i / n));
      }
      return out;
    };
    let outer = sampleRing(p.region.outer);
    let holes = p.region.holes.map(sampleRing);
    let a2 = 0;
    for (let i = 0; i < outer.length; i++) {
      const q0 = outer[i], q1 = outer[(i + 1) % outer.length];
      a2 += q0[0] * q1[1] - q1[0] * q0[1];
    }
    if (a2 < 0) {
      outer = reverseArr(outer);
      holes = holes.map(h => reverseArr(h));
    }
    const flatHoles = holes.flat();
    const all2 = outer.concat(flatHoles);
    const verts3 = all2.map(uv => to3(p.face, uv));
    const tris = triangulatePolygonWithHoles(outer, holes);
    for (const [i0, i1, i2] of tris) {
      const v0 = verts3[i0], v1 = verts3[i1], v2 = verts3[i2];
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
  return (count & 1) === 1;
}

/** Build full arrangement graph across inputs, peel open boundary fins, and extract all enclosed minimal 3D cells. */
function computeArrangement(inputs: readonly BoundaryFillInput[], options: BoundaryFillOptions): Arrangement {
  if (inputs.length < 2) throw new BoundaryFillError('INPUT', 'boundary fill requires at least 2 boundary tools (surfaces, planes, or solids)');
  const id = options.id ?? 'boundary_fill';

  // First pass: estimate geometric extent from B-rep inputs so infinite planes can be bounded tightly past everything.
  const bMin: P3 = [Infinity, Infinity, Infinity];
  const bMax: P3 = [-Infinity, -Infinity, -Infinity];
  const growBrep = (brep: Brep) => {
    for (const v of brep.vertices) {
      bMin[0] = Math.min(bMin[0], v.point[0]); bMin[1] = Math.min(bMin[1], v.point[1]); bMin[2] = Math.min(bMin[2], v.point[2]);
      bMax[0] = Math.max(bMax[0], v.point[0]); bMax[1] = Math.max(bMax[1], v.point[1]); bMax[2] = Math.max(bMax[2], v.point[2]);
    }
    for (const e of brep.edges) {
      for (const cp of e.curve.controlPoints) {
        bMin[0] = Math.min(bMin[0], cp[0]); bMin[1] = Math.min(bMin[1], cp[1]); bMin[2] = Math.min(bMin[2], cp[2]);
        bMax[0] = Math.max(bMax[0], cp[0]); bMax[1] = Math.max(bMax[1], cp[1]); bMax[2] = Math.max(bMax[2], cp[2]);
      }
    }
  };
  let hasBrep = false;
  for (const inp of inputs) {
    if (inp.kind === 'brep') { growBrep(inp.brep); hasBrep = true; }
    else {
      bMin[0] = Math.min(bMin[0], inp.origin[0]); bMin[1] = Math.min(bMin[1], inp.origin[1]); bMin[2] = Math.min(bMin[2], inp.origin[2]);
      bMax[0] = Math.max(bMax[0], inp.origin[0]); bMax[1] = Math.max(bMax[1], inp.origin[1]); bMax[2] = Math.max(bMax[2], inp.origin[2]);
    }
  }
  const scale = hasBrep ? Math.max(10, len(sub(bMax, bMin))) : 200;
  const tol = Math.max(options.tolerance ?? 0, linearToleranceMM(scale));
  const span = Math.max(50, scale * 2.5);
  const center: P3 = hasBrep ? scaleVec(add(bMin, bMax), 0.5) : [0, 0, 0];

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
    } else {
      const nLen = len(inp.normal);
      if (!(nLen > 1e-12)) throw new BoundaryFillError('INPUT', `plane #${ti} normal cannot be zero`);
      const n = scaleVec(inp.normal, 1 / nLen);
      // Center the bounded plane patch around the projection of `center` onto the plane so all solids are covered.
      const projCenter = sub(center, scaleVec(n, dot(sub(center, inp.origin), n)));
      faceEntries.push({ face: boundedPlaneGFace(inp.id ?? `${id}_p${ti}`, projCenter, n, span, ti), tool: ti });
    }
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
  const sigMap = new Map<string, number>();
  const uniqueMask = new Array<boolean>(rawPieces.length).fill(true);
  for (let pi = 0; pi < rawPieces.length; pi++) {
    const edgeSet = topo0.pieceLoops[pi].flat().map(u => u.edgeIdx).sort((a, b) => a - b).join(',');
    if (sigMap.has(edgeSet)) {
      const prevIdx = sigMap.get(edgeSet)!;
      if (len(sub(rawPieces[pi].point3, rawPieces[prevIdx].point3)) <= tol * 100) {
        uniqueMask[pi] = false;
        continue;
      }
    }
    sigMap.set(edgeSet, pi);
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

  interface EdgeIncident {
    readonly pi: number;
    readonly theta: number;
    readonly incSign: 1 | -1; // half-face (+incSign) faces toward increasing theta (next in cyclic order)
  }

  for (let ei = 0; ei < topo.edges.length; ei++) {
    const eRec = topo.edges[ei];
    const usesAtEdge: { pi: number; inward3: P3 }[] = [];
    for (const pi of edgePieces[ei]) {
      if (!activePiece[pi]) continue;
      for (const r of topo.pieceLoops[pi]) for (const u of r) {
        if (u.edgeIdx === ei) usesAtEdge.push({ pi, inward3: u.inward3 });
      }
    }
    if (usesAtEdge.length < 2) continue;
    // Remove exact duplicate entries on same (pi, inward3)? Usually 1 unless seam edge used twice.
    const [et0, et1] = curveDomain(eRec.curve);
    const Te = curveTangentAt(eRec.curve, (et0 + et1) * 0.5);
    const axisFrame = (() => {
      const alt: P3 = Math.abs(Te[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0];
      const U = unit(cross(alt, Te));
      const V = unit(cross(Te, U));
      return { U, V };
    })();

    const incidents: EdgeIncident[] = usesAtEdge.map(u => {
      // Project inward3 orthogonal to Te cleanly.
      const wProj = sub(u.inward3, scaleVec(Te, dot(u.inward3, Te)));
      const W = len(wProj) > 1e-12 ? unit(wProj) : axisFrame.U;
      const theta = Math.atan2(dot(W, axisFrame.V), dot(W, axisFrame.U));
      const normalPlus = pieces[u.pi].normal3;
      const cwTest = dot(normalPlus, cross(Te, W));
      const incSign: 1 | -1 = cwTest >= 0 ? 1 : -1;
      return { pi: u.pi, theta, incSign };
    });

    incidents.sort((a, b) => a.theta - b.theta);
    const k = incidents.length;
    for (let idx = 0; idx < k; idx++) {
      const cur = incidents[idx];
      const nxt = incidents[(idx + 1) % k];
      const curHF = cur.pi * 2 + (cur.incSign > 0 ? 0 : 1);
      const nxtHF = nxt.pi * 2 + (-nxt.incSign > 0 ? 0 : 1);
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

  const pieceMoments = pieces.map((p, pi) => (activePiece[pi] ? pieceMeshMoments(p, tol) : null));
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
    let ax = 0, ay = 0, az = 0;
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
      ax += m.areaMoment[0];
      ay += m.areaMoment[1];
      az += m.areaMoment[2];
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
  if ('indices' in select) {
    const uniq = [...new Set(select.indices)];
    if (!uniq.length) throw new BoundaryFillError('INPUT', 'cellIndices cannot be empty');
    for (const idx of uniq) {
      if (!Number.isInteger(idx) || idx < 0 || idx >= cells.length) {
        throw new BoundaryFillError('SELECTION', `cell index ${idx} out of range [0..${cells.length - 1}]`);
      }
    }
    return uniq;
  }
  // Seed points: classify point against each cell's half-faces!
  if (!select.seedPoints.length) throw new BoundaryFillError('INPUT', 'seedPoints cannot be empty');
  const chosen = new Set<number>();
  for (const pt of select.seedPoints) {
    let best = -1;
    let bestDist = Infinity;
    for (let ci = 0; ci < cells.length; ci++) {
      const c = cells[ci];
      if (
        pt[0] >= c.bounds.min[0] - arr.tol && pt[0] <= c.bounds.max[0] + arr.tol &&
        pt[1] >= c.bounds.min[1] - arr.tol && pt[1] <= c.bounds.max[1] + arr.tol &&
        pt[2] >= c.bounds.min[2] - arr.tol && pt[2] <= c.bounds.max[2] + arr.tol
      ) {
        const cellFaces = c.halfFaces.map(hf => arr.pieces[hf >> 1]);
        if (isPointInsideBrep(pt, cellFaces, arr.tol)) {
          chosen.add(ci);
          best = ci;
          break;
        }
      }
      const d = len(sub(pt, c.centroid));
      if (d < bestDist) { bestDist = d; best = ci; }
    }
    if (!chosen.has(best) && best >= 0) {
      // Only accept nearest fallback if strictly requested inside its bounds
      throw new BoundaryFillError('SELECTION', `seed point (${pt.map(v => +v.toFixed(2)).join(', ')}) does not lie inside any enclosed cell`);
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
        ? ring.map(u => ({ edgeIdx: u.edgeIdx, sense: u.sense }))
        : reverseArr(ring).map(u => ({ edgeIdx: u.edgeIdx, sense: u.sense === 'forward' ? ('reversed' as const) : ('forward' as const) })),
    );
    for (const ring of oriented) for (const u of ring) {
      const list = edgeToKept.get(u.edgeIdx);
      if (list) list.push(ki);
      else edgeToKept.set(u.edgeIdx, [ki]);
    }
    return oriented;
  });

  // Connectivity BFS across shared kept edges to separate outer shells & inner cavity shells cleanly.
  const kRoot = Array.from({ length: keptHalfFaces.length }, (_, i) => i);
  const findShell = (x: number): number => {
    while (kRoot[x] !== x) x = kRoot[x] = kRoot[kRoot[x]];
    return x;
  };
  for (const inc of edgeToKept.values()) {
    for (let i = 1; i < inc.length; i++) {
      const a = findShell(inc[0]), b = findShell(inc[i]);
      if (a !== b) kRoot[b] = a;
    }
  }
  const shellsByRoot = new Map<number, number[]>();
  for (let ki = 0; ki < keptHalfFaces.length; ki++) {
    const r = findShell(ki);
    const arrK = shellsByRoot.get(r);
    if (arrK) arrK.push(ki);
    else shellsByRoot.set(r, [ki]);
  }

  const usedEdges = new Set<number>();
  const usedVerts = new Set<number>();
  const nameCounts = new Map<string, number>();
  const uniqueFaceName = (base: string): string => {
    const n = (nameCounts.get(base) ?? 0) + 1;
    nameCounts.set(base, n);
    return n === 1 ? base : `${base}#${n}`;
  };
  const builtFacesPerKept: BrepFaceInput[] = keptHalfFaces.map(({ pieceIdx, side }, ki) => {
    const piece = arr.pieces[pieceIdx];
    const rings = keptLoops[ki];
    for (const ring of rings) for (const u of ring) {
      usedEdges.add(u.edgeIdx);
      usedVerts.add(arr.topo.edges[u.edgeIdx].v0);
      usedVerts.add(arr.topo.edges[u.edgeIdx].v1);
    }
    const fitted = fitSurfaceForPiece(`${arr.id}_s${ki}`, piece.face.surf, side, rings, arr.topo.edges, piece.origFace);
    return buildFaceInput(
      `${arr.id}_f${ki}`,
      uniqueFaceName(piece.face.name ?? `${arr.id}.face${ki}`),
      fitted.surface,
      fitted.sense,
      fitted.analytic,
      rings.map((r, li) => ({
        kind: li === 0 ? ('outer' as const) : ('inner' as const),
        uses: r.map(u => ({ edge: arr.topo.edges[u.edgeIdx].id, sense: u.sense })),
      })),
    );
  });

  // Separate outer shells (positive signed volume) and cavity shells (negative signed volume).
  const shellInfos = [...shellsByRoot.values()].map(members => {
    let signedVol = 0;
    for (const ki of members) {
      const m = pieceMeshMoments(arr.pieces[keptHalfFaces[ki].pieceIdx], arr.tol);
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

  const vertices: BrepVertexInput[] = [...usedVerts].map(vi => arr.topo.vertices[vi]);
  const edges: BrepEdgeInput[] = [...usedEdges].map(ei => ({
    id: arr.topo.edges[ei].id,
    name: arr.topo.edges[ei].id,
    curve: arr.topo.edges[ei].curve,
    vertices: [arr.topo.vertices[arr.topo.edges[ei].v0].id, arr.topo.vertices[arr.topo.edges[ei].v1].id],
    tolerance: arr.topo.edges[ei].tolerance,
  }));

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
