// Pure B-rep Euler-Poincaré topology summary, hole classifier, and structural analyzers (#6081):
// coaxialStacks, blendChains, and cavityPairings.
import {
  brepInput,
  type Brep,
  type BrepCoedge,
  type BrepEdge,
  type BrepFace,
  type BrepLoop,
  type BrepShell,
  type BrepVertex,
} from '../brep/brep-core.js';
import { faceGeometry } from '../brep/analytic-boolean.js';
import { evaluateCurve, curveDomain } from '../core/math.js';
import {
  add,
  dot,
  len,
  orthonormalBasis3,
  scale,
  sub,
  unit,
  type Vec3,
} from '../core/vec3.js';
import type { Point } from '../types.js';

export interface SolidTopologyBreakdown {
  readonly bodyId: string;
  readonly kind: 'solid' | 'sheet' | 'general';
  readonly shells: number;
  readonly voids: number;
  readonly faces: number;
  readonly edges: number;
  readonly vertices: number;
  readonly innerLoops: number;
  readonly eulerCharacteristic: number;
  readonly genus: number | null;
  readonly closed: boolean;
}

export type HoleClassification = 'through' | 'blind' | 'unknown';

export interface HoleFeatureSummary {
  readonly id: string;
  readonly kind: HoleClassification;
  readonly radius: number;
  readonly depth: number;
  readonly axis: Vec3;
  readonly origin: Vec3;
  readonly faceIds: readonly string[];
}

export interface HoleSummary {
  readonly throughCount: number;
  readonly blindCount: number;
  readonly unknownCount: number;
  readonly items: readonly HoleFeatureSummary[];
}

export interface CoaxialStackSummary {
  readonly id: string;
  readonly axis: Vec3;
  readonly origin: Vec3;
  readonly faceIds: readonly string[];
  readonly featureCount: number;
  readonly minRadius: number;
  readonly maxRadius: number;
  readonly axialSpan: readonly [number, number];
}

export interface BlendChainSummary {
  readonly id: string;
  readonly faceIds: readonly string[];
  readonly kinds: readonly string[];
  readonly minRadius: number | null;
  readonly maxRadius: number | null;
  readonly closedLoop: boolean;
}

export type CavityPairingKind = 'wall_thickness' | 'cavity_span' | 'concentric_wall';

export interface CavityPairingSummary {
  readonly kind: CavityPairingKind;
  readonly faceIds: readonly [string, string];
  readonly faceNames: readonly [string, string];
  readonly separationMM: number;
}

export interface BrepTopologySummary {
  readonly solids: number;
  readonly sheets: number;
  readonly shells: number;
  readonly voids: number;
  readonly faces: number;
  readonly edges: number;
  readonly vertices: number;
  readonly innerLoops: number;
  readonly genus: number | null;
  readonly perSolid: readonly SolidTopologyBreakdown[];
  readonly holes: HoleSummary;
  readonly coaxialStacks: readonly CoaxialStackSummary[];
  readonly blendChains: readonly BlendChainSummary[];
  readonly cavityPairings: readonly CavityPairingSummary[];
}

interface AxisFeature {
  readonly face: BrepFace;
  readonly kind: 'cylinder' | 'cone';
  readonly origin: Point;
  readonly axis: Point;
  readonly out: 1 | -1;
  readonly minR: number;
  readonly maxR: number;
  readonly sMin: number;
  readonly sMax: number;
}

function canonicalAxis(a: Point): Point {
  const u = unit(a);
  if (Math.abs(u[0]) > 1e-9) return u[0] < 0 ? [-u[0], -u[1], -u[2]] : u;
  if (Math.abs(u[1]) > 1e-9) return u[1] < 0 ? [-u[0], -u[1], -u[2]] : u;
  return u[2] < 0 ? [-u[0], -u[1], -u[2]] : u;
}

function faceVertexPoints(
  face: BrepFace,
  loops: ReadonlyMap<string, BrepLoop>,
  coedges: ReadonlyMap<string, BrepCoedge>,
  edges: ReadonlyMap<string, BrepEdge>,
  verts: ReadonlyMap<string, BrepVertex>,
): Point[] {
  const seen = new Set<string>();
  const out: Point[] = [];
  for (const lid of face.loops) {
    const lp = loops.get(lid);
    if (!lp) continue;
    for (const cid of lp.coedges) {
      const ce = coedges.get(cid);
      const e = ce ? edges.get(ce.edge) : undefined;
      if (!e) continue;
      for (const vid of e.vertices) {
        if (seen.has(vid)) continue;
        seen.add(vid);
        const v = verts.get(vid);
        if (v) out.push(v.point);
      }
      // Include curve midpoint for circular/curved edges with only 1–2 vertices.
      const [t0, t1] = curveDomain(e.curve);
      out.push(evaluateCurve(e.curve, 0.5 * (t0 + t1)));
    }
  }
  return out;
}

function axisCollinear(o1: Point, a1: Point, o2: Point, a2: Point): boolean {
  if (Math.abs(dot(a1, a2)) < 1 - 1e-5) return false;
  const d = sub(o2, o1);
  const perp = sub(d, scale(a1, dot(d, a1)));
  return len(perp) <= 1e-4;
}

function outwardNormalAtPoint(face: BrepFace, pt: Point): Point | null {
  const a = face.analytic;
  if (a) {
    if (a.kind === 'plane') return unit(a.normal);
    if (a.kind === 'cylinder') {
      const d = sub(pt, a.origin);
      const r = sub(d, scale(a.axis, dot(d, a.axis)));
      const rl = len(r);
      return rl > 1e-12 ? scale(r, a.outward / rl) : null;
    }
    if (a.kind === 'sphere') {
      const r = sub(pt, a.center);
      const rl = len(r);
      return rl > 1e-12 ? scale(r, a.outward / rl) : null;
    }
    if (a.kind === 'torus') {
      const d = sub(pt, a.center);
      const h = dot(d, a.axis);
      const rad = sub(d, scale(a.axis, h));
      const rl = len(rad);
      if (!(rl > 1e-12)) return null;
      const ringCenter = add(a.center, scale(rad, a.majorRadius / rl));
      const tube = sub(pt, ringCenter);
      const tl = len(tube);
      return tl > 1e-12 ? scale(tube, a.outward / tl) : null;
    }
    if (a.kind === 'cone') {
      const d = sub(pt, a.origin);
      const h = dot(d, a.axis);
      const rad = sub(d, scale(a.axis, h));
      const rl = len(rad);
      if (!(rl > 1e-12)) return null;
      const ur = scale(rad, 1 / rl);
      const n = sub(scale(ur, Math.cos(a.halfAngle)), scale(a.axis, Math.sin(a.halfAngle)));
      return scale(unit(n), a.outward);
    }
  }
  const g = faceGeometry(face);
  if (g.kind === 'plane') return unit(g.n);
  if (g.kind === 'cylinder') {
    const d = sub(pt, g.c);
    const r = sub(d, scale(g.a, dot(d, g.a)));
    const rl = len(r);
    return rl > 1e-12 ? scale(r, g.out / rl) : null;
  }
  return null;
}

function classifyFaceKindAndRadius(face: BrepFace): { kind: string; radius: number | null } {
  const a = face.analytic;
  if (a) {
    if (a.kind === 'cylinder') return { kind: 'cylinder', radius: a.radius };
    if (a.kind === 'sphere') return { kind: 'sphere', radius: a.radius };
    if (a.kind === 'torus') return { kind: 'torus', radius: a.minorRadius };
    if (a.kind === 'cone') return { kind: 'cone', radius: a.radius };
    return { kind: 'plane', radius: null };
  }
  const g = faceGeometry(face);
  if (g.kind === 'cylinder') return { kind: 'cylinder', radius: g.r };
  if (g.kind === 'plane') return { kind: 'plane', radius: null };
  return { kind: 'nurbs', radius: null };
}

/**
 * Computes Euler-Poincaré topology, hole classification (through/blind/unknown),
 * coaxial stacks, G1 blend chains, and opposing wall/cavity pairings on a B-rep.
 */
export function analyzeBrepTopology(brep: Brep): BrepTopologySummary {
  const raw = brep as unknown as { bodies?: unknown; faces?: unknown };
  if (!brep || typeof brep !== 'object' || !Array.isArray(raw.bodies) || !Array.isArray(raw.faces)) {
    brepInput('analyzeBrepTopology: expected a valid B-rep');
  }

  const shellsById = new Map<string, BrepShell>(brep.shells.map(s => [s.id, s]));
  const facesById = new Map<string, BrepFace>(brep.faces.map(f => [f.id, f]));
  const loopsById = new Map<string, BrepLoop>(brep.loops.map(l => [l.id, l]));
  const coedgesById = new Map<string, BrepCoedge>(brep.coedges.map(c => [c.id, c]));
  const edgesById = new Map<string, BrepEdge>(brep.edges.map(e => [e.id, e]));
  const vertsById = new Map<string, BrepVertex>(brep.vertices.map(v => [v.id, v]));

  // 1. Per-solid & aggregate Euler-Poincaré topology: V - E + F - R = 2 * (S - G).
  let solids = 0, sheets = 0, totalVoids = 0;
  let totalGenus: number | null = 0;
  const perSolid: SolidTopologyBreakdown[] = [];

  for (const body of brep.bodies) {
    if (body.kind === 'solid') solids++;
    else if (body.kind === 'sheet') sheets++;

    const bodyShells = body.shells.map(sid => shellsById.get(sid)).filter((s): s is BrepShell => Boolean(s));
    const closed = body.kind === 'solid' && bodyShells.length > 0 && bodyShells.every(s => s.closed);
    const voids = body.kind === 'solid' ? Math.max(0, bodyShells.length - 1) : 0;
    totalVoids += voids;

    const bFaces = new Set<string>();
    const bEdges = new Set<string>();
    const bVerts = new Set<string>();
    let innerLoops = 0;

    for (const sh of bodyShells) {
      for (const fid of sh.faces) {
        const f = facesById.get(fid);
        if (!f) continue;
        bFaces.add(fid);
        for (const lid of f.loops) {
          const lp = loopsById.get(lid);
          if (!lp) continue;
          if (lp.kind === 'inner') innerLoops++;
          for (const cid of lp.coedges) {
            const ce = coedgesById.get(cid);
            const e = ce ? edgesById.get(ce.edge) : undefined;
            if (!e) continue;
            bEdges.add(e.id);
            bVerts.add(e.vertices[0]);
            bVerts.add(e.vertices[1]);
          }
        }
      }
    }

    const V = bVerts.size, E = bEdges.size, F = bFaces.size, R = innerLoops, S = bodyShells.length;
    const eulerCharacteristic = V - E + F - R;
    let genus: number | null = null;
    if (closed) {
      const g2 = 2 * S - eulerCharacteristic;
      genus = g2 % 2 === 0 ? g2 / 2 : null;
    }
    if (body.kind === 'solid') {
      if (genus === null || totalGenus === null) totalGenus = null;
      else totalGenus += genus;
    }

    perSolid.push({
      bodyId: body.id,
      kind: body.kind,
      shells: S,
      voids,
      faces: F,
      edges: E,
      vertices: V,
      innerLoops: R,
      eulerCharacteristic,
      genus,
      closed,
    });
  }

  // Build edge -> adjacent faces & loop-kind incidence maps.
  const edgeFaces = new Map<string, { face: BrepFace; loop: BrepLoop; edge: BrepEdge }[]>();
  for (const f of brep.faces) {
    for (const lid of f.loops) {
      const lp = loopsById.get(lid);
      if (!lp) continue;
      for (const cid of lp.coedges) {
        const ce = coedgesById.get(cid);
        const e = ce ? edgesById.get(ce.edge) : undefined;
        if (!e) continue;
        let arr = edgeFaces.get(e.id);
        if (!arr) { arr = []; edgeFaces.set(e.id, arr); }
        arr.push({ face: f, loop: lp, edge: e });
      }
    }
  }

  // Extract cylindrical & conical axis features for holes, coaxialStacks, and concentric cavityPairings.
  const axisFeatures: AxisFeature[] = [];
  for (const f of brep.faces) {
    const pts = faceVertexPoints(f, loopsById, coedgesById, edgesById, vertsById);
    const a = f.analytic;
    if (a && a.kind === 'cylinder') {
      const ax = canonicalAxis(a.axis);
      let sMin = Infinity, sMax = -Infinity;
      for (const pt of pts) { const s = dot(sub(pt, a.origin), ax); if (s < sMin) sMin = s; if (s > sMax) sMax = s; }
      axisFeatures.push({ face: f, kind: 'cylinder', origin: a.origin, axis: ax, out: a.outward, minR: a.radius, maxR: a.radius, sMin, sMax });
      continue;
    }
    if (a && a.kind === 'cone') {
      const ax = canonicalAxis(a.axis);
      const tanA = Math.tan(a.halfAngle);
      let sMin = Infinity, sMax = -Infinity, minR = Infinity, maxR = -Infinity;
      for (const pt of pts) {
        const d = sub(pt, a.origin);
        const s = dot(d, ax);
        const r = Math.max(0, a.radius + dot(d, a.axis) * tanA);
        if (s < sMin) sMin = s;
        if (s > sMax) sMax = s;
        if (r < minR) minR = r;
        if (r > maxR) maxR = r;
      }
      axisFeatures.push({ face: f, kind: 'cone', origin: a.origin, axis: ax, out: a.outward, minR, maxR, sMin, sMax });
      continue;
    }
    const g = faceGeometry(f);
    if (g.kind === 'cylinder') {
      const ax = canonicalAxis(g.a);
      let sMin = Infinity, sMax = -Infinity;
      for (const pt of pts) { const s = dot(sub(pt, g.c), ax); if (s < sMin) sMin = s; if (s > sMax) sMax = s; }
      axisFeatures.push({ face: f, kind: 'cylinder', origin: g.c, axis: ax, out: g.out, minR: g.r, maxR: g.r, sMin, sMax });
    }
  }

  // 2. Hole classification (through / blind / unknown) from internal cylindrical bores.
  const boreFeatures = axisFeatures.filter(f => f.kind === 'cylinder' && f.out === -1);
  const boreVisited = new Uint8Array(boreFeatures.length);
  const holeItems: HoleFeatureSummary[] = [];
  let throughCount = 0, blindCount = 0, unknownCount = 0;

  for (let i = 0; i < boreFeatures.length; i++) {
    if (boreVisited[i]) continue;
    const seed = boreFeatures[i];
    const group: AxisFeature[] = [seed];
    boreVisited[i] = 1;
    let sMin = seed.sMin, sMax = seed.sMax;
    for (let j = i + 1; j < boreFeatures.length; j++) {
      if (boreVisited[j]) continue;
      const cand = boreFeatures[j];
      if (
        Math.abs(cand.minR - seed.minR) <= 1e-4 &&
        axisCollinear(seed.origin, seed.axis, cand.origin, cand.axis)
      ) {
        const cMin = cand.sMin + dot(sub(cand.origin, seed.origin), seed.axis);
        const cMax = cand.sMax + dot(sub(cand.origin, seed.origin), seed.axis);
        if (cMin <= sMax + 1e-4 && cMax >= sMin - 1e-4) {
          boreVisited[j] = 1;
          group.push(cand);
          if (cMin < sMin) sMin = cMin;
          if (cMax > sMax) sMax = cMax;
        }
      }
    }

    const groupFaceIds = new Set(group.map(g => g.face.id));
    // Classify each of the two axial ends (sMin and sMax) by inspecting adjacent non-group faces.
    const endKind = (targetS: number): 'open' | 'cap' | 'unknown' => {
      let sawOpen = false, sawCap = false;
      for (const gf of group) {
        for (const lid of gf.face.loops) {
          const lp = loopsById.get(lid);
          if (!lp) continue;
          for (const cid of lp.coedges) {
            const ce = coedgesById.get(cid);
            const e = ce ? edgesById.get(ce.edge) : undefined;
            if (!e) continue;
            const v0 = vertsById.get(e.vertices[0]), v1 = vertsById.get(e.vertices[1]);
            if (!v0 || !v1) continue;
            const s0 = dot(sub(v0.point, seed.origin), seed.axis);
            const s1 = dot(sub(v1.point, seed.origin), seed.axis);
            if (Math.abs(s0 - targetS) > 1e-3 || Math.abs(s1 - targetS) > 1e-3) continue;
            for (const adj of edgeFaces.get(e.id) ?? []) {
              if (groupFaceIds.has(adj.face.id)) continue;
              if (adj.loop.kind === 'inner') {
                sawOpen = true;
              } else {
                const ag = faceGeometry(adj.face);
                if (adj.face.analytic?.kind === 'cone' && axisCollinear(seed.origin, seed.axis, adj.face.analytic.origin, adj.face.analytic.axis)) {
                  sawCap = true;
                } else if (ag.kind === 'plane' && Math.abs(dot(ag.n, seed.axis)) > 1 - 1e-4) {
                  // Outer loop on a perpendicular plane: check if the plane spans only the bore disk (floor cap) vs surrounding body.
                  const adjPts = faceVertexPoints(adj.face, loopsById, coedgesById, edgesById, vertsById);
                  let maxRadial = 0;
                  for (const pt of adjPts) {
                    const d = sub(pt, seed.origin);
                    const r = len(sub(d, scale(seed.axis, dot(d, seed.axis))));
                    if (r > maxRadial) maxRadial = r;
                  }
                  if (maxRadial <= seed.minR + 1e-3) sawCap = true;
                  else sawOpen = true;
                } else {
                  sawOpen = true;
                }
              }
            }
          }
        }
      }
      if (sawCap && !sawOpen) return 'cap';
      if (sawOpen && !sawCap) return 'open';
      return 'unknown';
    };

    const eLo = endKind(sMin);
    const eHi = endKind(sMax);
    let kind: HoleClassification = 'unknown';
    if (eLo === 'open' && eHi === 'open') { kind = 'through'; throughCount++; }
    else if ((eLo === 'open' && eHi === 'cap') || (eLo === 'cap' && eHi === 'open')) { kind = 'blind'; blindCount++; }
    else { unknownCount++; }

    holeItems.push({
      id: `hole_${holeItems.length + 1}`,
      kind,
      radius: seed.minR,
      depth: Math.max(0, sMax - sMin),
      axis: seed.axis,
      origin: add(seed.origin, scale(seed.axis, 0.5 * (sMin + sMax))),
      faceIds: [...groupFaceIds],
    });
  }

  // 3. Coaxial stacks: >= 2 distinct coaxial cylindrical/conical features on the same axis line.
  const stackVisited = new Uint8Array(axisFeatures.length);
  const coaxialStacks: CoaxialStackSummary[] = [];
  for (let i = 0; i < axisFeatures.length; i++) {
    if (stackVisited[i]) continue;
    const seed = axisFeatures[i];
    const members: AxisFeature[] = [seed];
    stackVisited[i] = 1;
    for (let j = i + 1; j < axisFeatures.length; j++) {
      if (stackVisited[j]) continue;
      if (axisCollinear(seed.origin, seed.axis, axisFeatures[j].origin, axisFeatures[j].axis)) {
        stackVisited[j] = 1;
        members.push(axisFeatures[j]);
      }
    }
    // Count distinct logical features (merging split #1/#2 seam halves with same kind/out/radius/span).
    const featureKeys = new Set<string>();
    let minR = Infinity, maxR = -Infinity, sMin = Infinity, sMax = -Infinity;
    for (const m of members) {
      const off = dot(sub(m.origin, seed.origin), seed.axis);
      const lo = m.sMin + off, hi = m.sMax + off;
      if (m.minR < minR) minR = m.minR;
      if (m.maxR > maxR) maxR = m.maxR;
      if (lo < sMin) sMin = lo;
      if (hi > sMax) sMax = hi;
      featureKeys.add(`${m.kind}:${m.out}:${m.minR.toFixed(3)}:${m.maxR.toFixed(3)}:${lo.toFixed(2)}:${hi.toFixed(2)}`);
    }
    if (featureKeys.size >= 2) {
      coaxialStacks.push({
        id: `coaxial_stack_${coaxialStacks.length + 1}`,
        axis: seed.axis,
        origin: seed.origin,
        faceIds: members.map(m => m.face.id),
        featureCount: featureKeys.size,
        minRadius: minR,
        maxRadius: maxR,
        axialSpan: [sMin, sMax],
      });
    }
  }

  // 4. Blend chains: connected G1-tangent fillet/blend faces (torus, or tangent-continuous cylinder/sphere/nurbs strips).
  const COS_G1_TOL = Math.cos((5 * Math.PI) / 180);
  const blendFaceIds = new Set<string>();
  const faceAdj = new Map<string, Set<string>>();

  for (const [, adjList] of edgeFaces) {
    if (adjList.length !== 2) continue;
    const fA = adjList[0].face, fB = adjList[1].face;
    if (fA.id === fB.id) continue;
    let sA = faceAdj.get(fA.id); if (!sA) { sA = new Set(); faceAdj.set(fA.id, sA); } sA.add(fB.id);
    let sB = faceAdj.get(fB.id); if (!sB) { sB = new Set(); faceAdj.set(fB.id, sB); } sB.add(fA.id);
  }

  const tangentNeighborsByFace = new Map<string, Set<string>>();
  for (const [, adjList] of edgeFaces) {
    if (adjList.length !== 2) continue;
    const fA = adjList[0].face, fB = adjList[1].face;
    if (fA.id === fB.id) continue;
    const e = adjList[0].edge;
    const [t0, t1] = curveDomain(e.curve);
    const midPt = evaluateCurve(e.curve, 0.5 * (t0 + t1));
    const nA = outwardNormalAtPoint(fA, midPt);
    const nB = outwardNormalAtPoint(fB, midPt);
    if (nA && nB && dot(nA, nB) >= COS_G1_TOL) {
      let tA = tangentNeighborsByFace.get(fA.id); if (!tA) { tA = new Set(); tangentNeighborsByFace.set(fA.id, tA); } tA.add(fB.id);
      let tB = tangentNeighborsByFace.get(fB.id); if (!tB) { tB = new Set(); tangentNeighborsByFace.set(fB.id, tB); } tB.add(fA.id);
    }
  }

  for (const f of brep.faces) {
    const info = classifyFaceKindAndRadius(f);
    if (info.kind === 'plane') continue;
    const tanCount = tangentNeighborsByFace.get(f.id)?.size ?? 0;
    const isBlendNamed = /(?:fillet|blend|round|corner)/i.test(f.name ?? '');
    if (info.kind === 'torus' || tanCount >= 2 || (isBlendNamed && tanCount >= 1)) {
      blendFaceIds.add(f.id);
    }
  }

  const blendVisited = new Set<string>();
  const blendChains: BlendChainSummary[] = [];
  for (const fid of blendFaceIds) {
    if (blendVisited.has(fid)) continue;
    const comp: string[] = [];
    const queue = [fid];
    blendVisited.add(fid);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      comp.push(cur);
      for (const nb of faceAdj.get(cur) ?? []) {
        if (blendFaceIds.has(nb) && !blendVisited.has(nb)) {
          blendVisited.add(nb);
          queue.push(nb);
        }
      }
    }
    const kinds = new Set<string>();
    let minR = Infinity, maxR = -Infinity;
    let degTwoAll = comp.length >= 3;
    for (const id of comp) {
      const f = facesById.get(id)!;
      const info = classifyFaceKindAndRadius(f);
      kinds.add(info.kind);
      if (info.radius !== null) {
        if (info.radius < minR) minR = info.radius;
        if (info.radius > maxR) maxR = info.radius;
      }
      let blendDeg = 0;
      for (const nb of faceAdj.get(id) ?? []) if (blendFaceIds.has(nb)) blendDeg++;
      if (blendDeg < 2) degTwoAll = false;
    }
    blendChains.push({
      id: `blend_chain_${blendChains.length + 1}`,
      faceIds: comp,
      kinds: [...kinds],
      minRadius: Number.isFinite(minR) ? minR : null,
      maxRadius: Number.isFinite(maxR) ? maxR : null,
      closedLoop: degTwoAll,
    });
  }

  // 5. Cavity & wall pairings: concentric cylindrical walls + opposing parallel planar walls.
  const cavityPairings: CavityPairingSummary[] = [];
  const pairedKey = new Set<string>();
  const pushPair = (kind: CavityPairingKind, f1: BrepFace, f2: BrepFace, sep: number) => {
    const k = f1.id < f2.id ? `${f1.id}|${f2.id}` : `${f2.id}|${f1.id}`;
    if (pairedKey.has(k)) return;
    pairedKey.add(k);
    cavityPairings.push({
      kind,
      faceIds: [f1.id, f2.id],
      faceNames: [f1.name || f1.id, f2.name || f2.id],
      separationMM: sep,
    });
  };

  // 5a. Concentric cylindrical wall pairings (outer +1 vs inner -1 coaxial overlapping cylinders).
  const cyls = axisFeatures.filter(f => f.kind === 'cylinder');
  for (let i = 0; i < cyls.length; i++) {
    for (let j = i + 1; j < cyls.length; j++) {
      const a = cyls[i], b = cyls[j];
      if (a.out === b.out) continue;
      if (!axisCollinear(a.origin, a.axis, b.origin, b.axis)) continue;
      const outer = a.out === 1 ? a : b;
      const inner = a.out === -1 ? a : b;
      if (!(outer.minR > inner.minR + 1e-6)) continue;
      const off = dot(sub(inner.origin, outer.origin), outer.axis);
      const overlap = Math.min(outer.sMax, inner.sMax + off) - Math.max(outer.sMin, inner.sMin + off);
      if (overlap > 1e-4) {
        pushPair('concentric_wall', outer.face, inner.face, outer.minR - inner.minR);
      }
    }
  }

  // 5b. Opposing parallel planar wall / cavity pairings with overlapping 2D footprint.
  interface PlanarEntry {
    readonly face: BrepFace;
    readonly o: Point;
    readonly n: Point;
    readonly pts: readonly Point[];
  }
  const planes: PlanarEntry[] = [];
  for (const f of brep.faces) {
    const g = faceGeometry(f);
    if (g.kind !== 'plane') continue;
    planes.push({ face: f, o: g.o, n: unit(g.n), pts: faceVertexPoints(f, loopsById, coedgesById, edgesById, vertsById) });
  }
  for (let i = 0; i < planes.length; i++) {
    const a = planes[i];
    const { u: e1, v: e2 } = orthonormalBasis3(a.n);
    let aMinU = Infinity, aMaxU = -Infinity, aMinV = Infinity, aMaxV = -Infinity;
    for (const pt of a.pts) {
      const u = dot(pt, e1), v = dot(pt, e2);
      if (u < aMinU) aMinU = u; if (u > aMaxU) aMaxU = u;
      if (v < aMinV) aMinV = v; if (v > aMaxV) aMaxV = v;
    }
    for (let j = i + 1; j < planes.length; j++) {
      const b = planes[j];
      if (dot(a.n, b.n) > -1 + 1e-5) continue;
      let bMinU = Infinity, bMaxU = -Infinity, bMinV = Infinity, bMaxV = -Infinity;
      for (const pt of b.pts) {
        const u = dot(pt, e1), v = dot(pt, e2);
        if (u < bMinU) bMinU = u; if (u > bMaxU) bMaxU = u;
        if (v < bMinV) bMinV = v; if (v > bMaxV) bMaxV = v;
      }
      const ovU = Math.min(aMaxU, bMaxU) - Math.max(aMinU, bMinU);
      const ovV = Math.min(aMaxV, bMaxV) - Math.max(aMinV, bMinV);
      if (!(ovU > 1e-4 && ovV > 1e-4)) continue;
      // Signed offset of b relative to a along a's outward normal:
      // > 0 means b sits in front of a (normals point TOWARD each other across an open cavity/slot);
      // < 0 means b sits behind a (normals point AWAY from each other across a solid wall).
      const signed = dot(sub(b.o, a.o), a.n);
      if (Math.abs(signed) <= 1e-6) continue;
      const isDiffShell = a.face.shell !== b.face.shell;
      if (signed > 0) {
        pushPair('cavity_span', a.face, b.face, signed);
      } else if (isDiffShell) {
        pushPair('wall_thickness', a.face, b.face, -signed);
      }
    }
  }

  let totalInnerLoops = 0;
  for (const lp of brep.loops) if (lp.kind === 'inner') totalInnerLoops++;

  return {
    solids,
    sheets,
    shells: brep.shells.length,
    voids: totalVoids,
    faces: brep.faces.length,
    edges: brep.edges.length,
    vertices: brep.vertices.length,
    innerLoops: totalInnerLoops,
    genus: solids > 0 ? totalGenus : null,
    perSolid,
    holes: {
      throughCount,
      blindCount,
      unknownCount,
      items: holeItems,
    },
    coaxialStacks,
    blendChains,
    cavityPairings,
  };
}
