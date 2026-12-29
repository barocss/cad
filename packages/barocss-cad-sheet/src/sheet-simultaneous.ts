// Simultaneous Sheet Metal: Bend Tree and Unfold -> Flat Cut -> Refold (#2173 Part 5).
import type { Point, ProfileSegmentInput, XY } from '@barocss/cad/plugin';
import { brepFromPrismatic, prismaticFromProfile } from '@barocss/cad/plugin';
import { booleanAnalytic, faceGeometry, type FaceGeometry } from '@barocss/cad/plugin';
import { checkBrep, type Brep, type BrepCoedge, type BrepEdge, type BrepFace } from '@barocss/cad/plugin';
import { transformBrep, type BrepAffine } from '@barocss/cad/plugin';
import { curveDomain, evaluateCurve } from '@barocss/cad/plugin';
import { add, cross, dot, len, scale, sub } from '@barocss/cad/plugin';
const normalize = (v: Point): Point => { const l = len(v); return l > 0 ? scale(v, 1 / l) : [0, 0, 0]; };
import { lookupBend, sheetMetalError, type BendTable, type BendTableUse, type SheetReport } from './sheet-metal.js';
import { flatPattern, flatPatternError, type FlatBend } from './sheet-flat.js';

export interface SheetBendTreeNode {
  readonly faceId: string;
  readonly faceName: string;
  readonly kind: 'plane' | 'bend';
  readonly parentFaceId: string | null;
  readonly depth: number;
  readonly flatBox: { readonly min: XY; readonly max: XY };
  readonly flatLoops: readonly (readonly XY[])[];
  readonly plane?: {
    readonly origin3: Point;
    readonly normal3: Point;
    readonly e1: Point;
    readonly e2: Point;
    readonly origin2: XY;
    readonly f1: XY;
    readonly f2: XY;
  };
  readonly bend?: {
    readonly bendName?: string;
    readonly center3: Point;
    readonly axisOrigin3: Point;
    readonly axis3: Point;
    readonly d0: Point;
    readonly sgn: 1 | -1;
    readonly skinRadius: number;
    readonly innerRadius: number;
    readonly neutralRadius: number;
    readonly outSign: 1 | -1;
    readonly kFactor: number;
    readonly angleRad: number;
    readonly origin2: XY;
    readonly fa: XY;
    readonly fx: XY;
    readonly sMin: number;
    readonly sMax: number;
    readonly wMin: number;
    readonly wMax: number;
  };
}

export interface SheetBendTree {
  readonly thickness: number;
  readonly kFactor: number;
  readonly fixedFace: string;
  readonly flatShift: XY;
  readonly flatBox: { readonly min: XY; readonly max: XY };
  readonly nodes: readonly SheetBendTreeNode[];
  readonly bends: readonly FlatBend[];
}

export interface FoldedSheetLocation {
  readonly faceId: string;
  readonly faceName: string;
  readonly kind: 'plane' | 'bend';
  readonly point3: Point;
  readonly normal3: Point;
  readonly uAxis3: Point;
  readonly vAxis3: Point;
  readonly thetaRad?: number;
}

export type SheetFlatCutSpec =
  | { readonly kind: 'circle'; readonly center: XY; readonly radius: number }
  | { readonly kind: 'rectangle'; readonly center: XY; readonly width: number; readonly height: number; readonly angleDeg?: number }
  | { readonly kind: 'slot'; readonly center: XY; readonly length: number; readonly width: number; readonly angleDeg?: number }
  | { readonly kind: 'polygon'; readonly points: readonly XY[] };

export interface FlatCutRefoldResult {
  readonly brep: Brep;
  readonly sheet: SheetReport;
  readonly affectedFaces: readonly string[];
  readonly spansBend: boolean;
  readonly cutArea2D: number;
  readonly valid: boolean;
}

const MIN_LEN = 1e-5;

function baseName(name: string): string {
  const hash = name.lastIndexOf('#');
  return hash >= 0 && /^\d+$/.test(name.slice(hash + 1)) ? name.slice(0, hash) : name;
}

// ---- Simultaneous Sheet Bend Tree & Bidirectional 3D <-> 2D Mapping -------------------------------------------------

type InternalDev =
  | { readonly kind: 'plane'; readonly o3: Point; readonly n3: Point; readonly e1: Point; readonly e2: Point; readonly o2: XY; readonly f1: XY; readonly f2: XY }
  | { readonly kind: 'cyl'; readonly c: Point; readonly a: Point; readonly rho: number; readonly p3: Point; readonly d0: Point; readonly sgn: 1 | -1; readonly o2: XY; readonly fa: XY; readonly fx: XY; readonly rn: number; readonly inner: number; readonly outSign: 1 | -1; readonly k: number; readonly use?: BendTableUse };

function unit2(v: XY): XY {
  const l = Math.hypot(v[0], v[1]);
  return l > 0 ? [v[0] / l, v[1] / l] : [1, 0];
}

function samplesOfEdge(e: BrepEdge, n: number): Point[] {
  const [t0, t1] = curveDomain(e.curve);
  const pts: Point[] = [];
  for (let i = 0; i <= n; i++) pts.push(evaluateCurve(e.curve, t0 + ((t1 - t0) * i) / n));
  return pts;
}

function normalAtGeo(g: FaceGeometry, p: Point): Point | null {
  if (g.kind === 'plane') return g.n;
  if (g.kind === 'cylinder') {
    const d = sub(p, g.c);
    const rad = sub(d, scale(g.a, dot(d, g.a)));
    const l = len(rad);
    return l > 0 ? scale(rad, g.out / l) : null;
  }
  return null;
}

function angleOnCyl(m: Extract<InternalDev, { kind: 'cyl' }>, p: Point): number {
  const d = sub(p, m.c);
  const r = sub(d, scale(m.a, dot(d, m.a)));
  const l = len(r);
  if (!(l > 0)) return 0;
  let a = Math.atan2((m.sgn * dot(cross(m.d0, r), m.a)) / l, dot(m.d0, r) / l);
  if (a < -1e-6) a += 2 * Math.PI;
  else if (a < 0) a = 0;
  return a;
}

function developPt(m: InternalDev, p: Point): XY {
  if (m.kind === 'plane') {
    const d = sub(p, m.o3);
    const x = dot(d, m.e1);
    const y = dot(d, m.e2);
    return [m.o2[0] + x * m.f1[0] + y * m.f2[0], m.o2[1] + x * m.f1[1] + y * m.f2[1]];
  }
  const s = dot(sub(p, m.p3), m.a);
  const w = m.rn * angleOnCyl(m, p);
  return [m.o2[0] + s * m.fa[0] + w * m.fx[0], m.o2[1] + s * m.fa[1] + w * m.fx[1]];
}

function developTan(m: InternalDev, p: Point, v: Point): XY {
  if (m.kind === 'plane') {
    const x = dot(v, m.e1);
    const y = dot(v, m.e2);
    return [x * m.f1[0] + y * m.f2[0], x * m.f1[1] + y * m.f2[1]];
  }
  const d = sub(p, m.c);
  const r = normalize(sub(d, scale(m.a, dot(d, m.a))));
  const t = scale(cross(m.a, r), m.sgn);
  const ax = dot(v, m.a);
  const circ = (dot(v, t) * m.rn) / m.rho;
  return [ax * m.fa[0] + circ * m.fx[0], ax * m.fa[1] + circ * m.fx[1]];
}

function straightEdgeEnds(e: BrepEdge, tol: number): [Point, Point] | null {
  const ps = samplesOfEdge(e, 6);
  const a = ps[0];
  const b = ps[ps.length - 1];
  const d = sub(b, a);
  const l = len(d);
  if (!(l > tol)) return null;
  for (const p of ps) {
    const q = sub(p, a);
    if (len(sub(q, scale(d, dot(q, d) / (l * l)))) > tol) return null;
  }
  return [a, b];
}

function planeMapRoot(o: Point, n: Point): Extract<InternalDev, { kind: 'plane' }> {
  let e1 = sub([1, 0, 0], scale(n, n[0]));
  if (len(e1) < 0.5) e1 = sub([0, 1, 0], scale(n, n[1]));
  e1 = normalize(e1);
  return { kind: 'plane', o3: o, n3: n, e1, e2: cross(n, e1), o2: [0, 0], f1: [1, 0], f2: [0, 1] };
}

function pointInPoly2D(pt: XY, poly: readonly XY[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    const intersect = (yi > pt[1]) !== (yj > pt[1])
      && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function polySignedArea(poly: readonly XY[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return 0.5 * s;
}

function distPointToSeg2D(p: XY, a: XY, b: XY): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  if (!(l2 > 0)) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function pointInLoops2D(pt: XY, loops: readonly (readonly XY[])[], tol = 1e-4): boolean {
  if (!loops.length) return false;
  // Treat boundary within tol as inside
  for (const lp of loops) {
    for (let i = 0; i < lp.length; i++) {
      if (distPointToSeg2D(pt, lp[i], lp[(i + 1) % lp.length]) <= tol) return true;
    }
  }
  let insideOuter = false;
  for (const lp of loops) {
    const area = polySignedArea(lp);
    if (area >= 0) {
      if (pointInPoly2D(pt, lp)) insideOuter = true;
    } else if (pointInPoly2D(pt, lp)) {
      return false;
    }
  }
  return insideOuter;
}

/**
 * Build a rooted Simultaneous Sheet Bend Tree from a folded sheet-metal B-rep and SheetReport.
 * Computes exact bidirectional 3D <-> 2D maps aligned with `flatPattern()`'s normalized [0, 0] origin.
 */
export function buildSheetBendTree(
  brep: Brep,
  sheet: SheetReport,
  options: { readonly fixedFace?: string } = {},
): SheetBendTree {
  const T = sheet.thickness;
  const table: BendTable | null = sheet.bendTable ?? null;
  const defaultK = sheet.kFactor ?? 0.5;
  const flat = flatPattern(brep, {
    thickness: T,
    ...(table ? { bendTable: table } : { kFactor: defaultK }),
    fixedFace: options.fixedFace ?? sheet.fixedFace,
    bends: sheet.bends,
    curvedBends: sheet.curvedBends,
    forms: sheet.forms,
    bendNames: sheet.bends.map(b => ({ name: b.name, faces: [b.inner, b.outer] })),
  });

  let scaleMag = 1;
  for (const v of brep.vertices) {
    scaleMag = Math.max(scaleMag, Math.abs(v.point[0]), Math.abs(v.point[1]), Math.abs(v.point[2]));
  }
  const tol = 1e-7 * scaleMag;

  const faces = new Map<string, BrepFace>(brep.faces.map(f => [f.id, f]));
  const edges = new Map<string, BrepEdge>(brep.edges.map(e => [e.id, e]));
  const coedges = new Map<string, BrepCoedge>(brep.coedges.map(c => [c.id, c]));
  const loopsOf = new Map<string, readonly string[]>(brep.loops.map(l => [l.id, l.coedges]));
  const faceOfLoop = new Map<string, string>(brep.loops.map(l => [l.id, l.face]));
  const usedBy = new Map<string, string[]>();
  const geo = new Map<string, FaceGeometry>();

  for (const f of brep.faces) geo.set(f.id, faceGeometry(f));
  for (const c of brep.coedges) {
    const fid = faceOfLoop.get(c.loop)!;
    const arr = usedBy.get(c.edge);
    if (arr) arr.push(fid);
    else usedBy.set(c.edge, [fid]);
  }

  // Locate fixed face matching flat.fixedFace
  let fixedId: string | null = null;
  let bestArea = -1;
  const wantBase = baseName(flat.fixedFace);
  for (const f of brep.faces) {
    const g = geo.get(f.id)!;
    if (g.kind !== 'plane') continue;
    if (baseName(f.name ?? f.id) !== wantBase) continue;
    const pm = planeMapRoot(g.o, g.n);
    const poly = faceLoopPolys(f, loopsOf, coedges, edges, pm)[0] ?? [];
    const a = Math.abs(polySignedArea(poly));
    if (a > bestArea) {
      bestArea = a;
      fixedId = f.id;
    }
  }
  if (!fixedId) throw flatPatternError('NOT_A_SHEET', `fixed face ${flat.fixedFace} not found on sheet`);

  const gFixed = geo.get(fixedId) as Extract<FaceGeometry, { kind: 'plane' }>;
  const maps = new Map<string, InternalDev>([[fixedId, planeMapRoot(gFixed.o, gFixed.n)]]);
  const parentOf = new Map<string, string | null>([[fixedId, null]]);
  const depthOf = new Map<string, number>([[fixedId, 0]]);

  const smoothAcross = (fA: string, fB: string, e: BrepEdge): boolean => {
    const gA = geo.get(fA)!;
    const gB = geo.get(fB)!;
    for (const p of samplesOfEdge(e, 4).slice(1, 4)) {
      const nA = normalAtGeo(gA, p);
      const nB = normalAtGeo(gB, p);
      if (!nA || !nB || dot(nA, nB) < 1 - 1e-9) return false;
    }
    return true;
  };

  const faceInnerPt = (fid: string, A: Point, u: Point): Point => {
    let best = A;
    let far = -1;
    const face = faces.get(fid)!;
    for (const cid of loopsOf.get(face.loops[0])!) {
      const e = edges.get(coedges.get(cid)!.edge)!;
      const [t0, t1] = curveDomain(e.curve);
      const p = evaluateCurve(e.curve, (t0 + t1) / 2);
      const q = sub(p, A);
      const d = len(sub(q, scale(u, dot(q, u))));
      if (d > far) {
        far = d;
        best = p;
      }
    }
    return best;
  };

  const queue: string[] = [fixedId];
  while (queue.length) {
    const fid = queue.shift()!;
    const m = maps.get(fid)!;
    const gF = geo.get(fid)!;
    const dF = depthOf.get(fid)!;
    for (const lid of faces.get(fid)!.loops) {
      for (const cid of loopsOf.get(lid)!) {
        const e = edges.get(coedges.get(cid)!.edge)!;
        const other = usedBy.get(e.id)!.find(x => x !== fid);
        if (!other || maps.has(other) || !smoothAcross(fid, other, e)) continue;
        const gO = geo.get(other)!;
        if (gO.kind === 'other') continue;
        if (gF.kind === 'plane' && gO.kind === 'plane') {
          maps.set(other, m);
          parentOf.set(other, fid);
          depthOf.set(other, dF);
          queue.push(other);
          continue;
        }
        if (
          gF.kind === 'cylinder' && gO.kind === 'cylinder'
          && Math.abs(gF.r - gO.r) <= tol
          && Math.abs(Math.abs(dot(gF.a, gO.a)) - 1) < 1e-12
          && len(cross(sub(gO.c, gF.c), gF.a)) <= tol
        ) {
          maps.set(other, m);
          parentOf.set(other, fid);
          depthOf.set(other, dF);
          queue.push(other);
          continue;
        }
        const ends = straightEdgeEnds(e, tol);
        if (!ends) continue;
        const [A, B] = ends;
        const u = normalize(sub(B, A));
        const n1 = normalAtGeo(gF, A)!;
        let tin = cross(n1, u);
        if (dot(sub(faceInnerPt(fid, A, u), A), tin) < 0) tin = scale(tin, -1);
        const tout = scale(tin, -1);
        const a2 = developPt(m, A);
        const u2 = unit2(developTan(m, A, u));
        const x2i = unit2(developTan(m, A, tin));
        const x2: XY = [-x2i[0], -x2i[1]];
        if (gO.kind === 'plane') {
          maps.set(other, { kind: 'plane', o3: A, n3: gO.n, e1: u, e2: tout, o2: a2, f1: u2, f2: x2 });
        } else {
          const a = dot(gO.a, u) > 0 ? gO.a : scale(gO.a, -1);
          const d = sub(A, gO.c);
          const d0 = normalize(sub(d, scale(gO.a, dot(d, gO.a))));
          const inner = gO.out === 1 ? gO.r - T : gO.r;
          const sgn: 1 | -1 = dot(cross(d0, tout), a) >= 0 ? 1 : -1;
          // Resolve K from matching bend report or bendTable or sheet default
          let kVal = defaultK;
          const fNameBase = baseName(faces.get(other)!.name ?? other);
          const matchedBend = sheet.bends.find(b => baseName(b.inner) === fNameBase || baseName(b.outer) === fNameBase);
          if (matchedBend) kVal = matchedBend.kFactor;
          else if (table) {
            const look = lookupBend(table, T, inner, Math.PI / 2);
            if (!('miss' in look)) kVal = look.kFactor;
          }
          const rn = inner + kVal * T;
          maps.set(other, {
            kind: 'cyl', c: gO.c, a, rho: gO.r, p3: A, d0, sgn, o2: a2, fa: u2, fx: x2, rn, inner, outSign: gO.out, k: kVal,
          });
        }
        parentOf.set(other, fid);
        depthOf.set(other, dF + 1);
        queue.push(other);
      }
    }
  }

  // Compute global unshifted min to align exactly with flatPattern's [0, 0] shift
  let rawMinX = Infinity, rawMinY = Infinity;
  const rawPolys = new Map<string, XY[][]>();
  for (const [fid, m] of maps) {
    const face = faces.get(fid)!;
    const polys = faceLoopPolys(face, loopsOf, coedges, edges, m);
    rawPolys.set(fid, polys);
    for (const lp of polys) {
      for (const p of lp) {
        if (p[0] < rawMinX) rawMinX = p[0];
        if (p[1] < rawMinY) rawMinY = p[1];
      }
    }
  }
  const shiftX = Number.isFinite(rawMinX) ? -rawMinX : 0;
  const shiftY = Number.isFinite(rawMinY) ? -rawMinY : 0;

  const nodes: SheetBendTreeNode[] = [];
  for (const [fid, m] of maps) {
    const face = faces.get(fid)!;
    const fname = face.name ?? fid;
    const shiftedLoops = (rawPolys.get(fid) ?? []).map(lp => lp.map(p => [p[0] + shiftX, p[1] + shiftY] as XY));
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const lp of shiftedLoops) {
      for (const p of lp) {
        if (p[0] < minX) minX = p[0];
        if (p[1] < minY) minY = p[1];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] > maxY) maxY = p[1];
      }
    }
    const flatBox = {
      min: [Number.isFinite(minX) ? minX : 0, Number.isFinite(minY) ? minY : 0] as XY,
      max: [Number.isFinite(maxX) ? maxX : 0, Number.isFinite(maxY) ? maxY : 0] as XY,
    };

    if (m.kind === 'plane') {
      nodes.push({
        faceId: fid,
        faceName: fname,
        kind: 'plane',
        parentFaceId: parentOf.get(fid) ?? null,
        depth: depthOf.get(fid) ?? 0,
        flatBox,
        flatLoops: shiftedLoops,
        plane: {
          origin3: m.o3,
          normal3: m.n3,
          e1: m.e1,
          e2: m.e2,
          origin2: [m.o2[0] + shiftX, m.o2[1] + shiftY],
          f1: m.f1,
          f2: m.f2,
        },
      });
    } else {
      const o2s: XY = [m.o2[0] + shiftX, m.o2[1] + shiftY];
      let sMin = Infinity, sMax = -Infinity, wMin = Infinity, wMax = -Infinity;
      for (const lp of shiftedLoops) {
        for (const p of lp) {
          const dx = p[0] - o2s[0], dy = p[1] - o2s[1];
          const s = dx * m.fa[0] + dy * m.fa[1];
          const w = dx * m.fx[0] + dy * m.fx[1];
          if (s < sMin) sMin = s;
          if (s > sMax) sMax = s;
          if (w < wMin) wMin = w;
          if (w > wMax) wMax = w;
        }
      }
      const fBase = baseName(fname);
      const matchedBend = sheet.bends.find(b => baseName(b.inner) === fBase || baseName(b.outer) === fBase);
      const axisOrigin3 = add(m.c, scale(m.a, dot(sub(m.p3, m.c), m.a)));
      nodes.push({
        faceId: fid,
        faceName: fname,
        kind: 'bend',
        parentFaceId: parentOf.get(fid) ?? null,
        depth: depthOf.get(fid) ?? 0,
        flatBox,
        flatLoops: shiftedLoops,
        bend: {
          ...(matchedBend ? { bendName: matchedBend.name } : {}),
          center3: m.c,
          axisOrigin3,
          axis3: m.a,
          d0: m.d0,
          sgn: m.sgn,
          skinRadius: m.rho,
          innerRadius: m.inner,
          neutralRadius: m.rn,
          outSign: m.outSign,
          kFactor: m.k,
          angleRad: Number.isFinite(wMax - wMin) ? (wMax - wMin) / m.rn : 0,
          origin2: o2s,
          fa: m.fa,
          fx: m.fx,
          sMin: Number.isFinite(sMin) ? sMin : 0,
          sMax: Number.isFinite(sMax) ? sMax : 0,
          wMin: Number.isFinite(wMin) ? wMin : 0,
          wMax: Number.isFinite(wMax) ? wMax : 0,
        },
      });
    }
  }

  return {
    thickness: T,
    kFactor: defaultK,
    fixedFace: flat.fixedFace,
    flatShift: [shiftX, shiftY],
    flatBox: flat.box,
    nodes,
    bends: flat.bends,
  };
}

function faceLoopPolys(
  face: BrepFace,
  loopsOf: Map<string, readonly string[]>,
  coedges: Map<string, BrepCoedge>,
  edges: Map<string, BrepEdge>,
  m: InternalDev,
): XY[][] {
  const result: XY[][] = [];
  for (const lid of face.loops) {
    const poly: XY[] = [];
    const cids = loopsOf.get(lid) ?? [];
    for (const cid of cids) {
      const ce = coedges.get(cid)!;
      const e = edges.get(ce.edge)!;
      const pts = samplesOfEdge(e, e.curve.degree === 1 && e.curve.controlPoints.length === 2 ? 1 : 12);
      if (ce.sense === 'reversed') pts.reverse();
      // Skip last sample to avoid duplicating consecutive vertices
      for (let i = 0; i < pts.length - 1; i++) {
        poly.push(developPt(m, pts[i]));
      }
    }
    if (poly.length >= 3) result.push(poly);
  }
  return result;
}

/**
 * Map a 2D point in normalized flat-pattern coordinates back onto the folded 3D sheet skin.
 * Returns a `FoldedSheetLocation` (`{ faceId, faceName, kind, point3, normal3, uAxis3, vAxis3, thetaRad? }`)
 * or `null` if the 2D point lies outside the unfolded sheet footprint.
 */
export function mapFlatPointToFolded(tree: SheetBendTree, pt2d: XY): FoldedSheetLocation | null {
  if (!Number.isFinite(pt2d[0]) || !Number.isFinite(pt2d[1])) return null;
  // Prefer planar face matches first, then cylindrical bend strips
  for (const node of tree.nodes) {
    if (node.kind !== 'plane' || !node.plane) continue;
    if (
      pt2d[0] < node.flatBox.min[0] - 1e-4 || pt2d[0] > node.flatBox.max[0] + 1e-4
      || pt2d[1] < node.flatBox.min[1] - 1e-4 || pt2d[1] > node.flatBox.max[1] + 1e-4
    ) continue;
    if (!pointInLoops2D(pt2d, node.flatLoops, 1e-4)) continue;
    const pl = node.plane;
    const dx = pt2d[0] - pl.origin2[0];
    const dy = pt2d[1] - pl.origin2[1];
    // (f1, f2) is orthonormal in 2D
    const u = dx * pl.f1[0] + dy * pl.f1[1];
    const v = dx * pl.f2[0] + dy * pl.f2[1];
    const point3 = add(pl.origin3, add(scale(pl.e1, u), scale(pl.e2, v)));
    return {
      faceId: node.faceId,
      faceName: node.faceName,
      kind: 'plane',
      point3,
      normal3: pl.normal3,
      uAxis3: pl.e1,
      vAxis3: pl.e2,
    };
  }
  for (const node of tree.nodes) {
    if (node.kind !== 'bend' || !node.bend) continue;
    const b = node.bend;
    const dx = pt2d[0] - b.origin2[0];
    const dy = pt2d[1] - b.origin2[1];
    const s = dx * b.fa[0] + dy * b.fa[1];
    const w = dx * b.fx[0] + dy * b.fx[1];
    if (s < b.sMin - 1e-4 || s > b.sMax + 1e-4 || w < b.wMin - 1e-4 || w > b.wMax + 1e-4) continue;
    const theta = w / b.neutralRadius;
    const t0 = scale(cross(b.axis3, b.d0), b.sgn);
    const radial = add(scale(b.d0, Math.cos(theta)), scale(t0, Math.sin(theta)));
    const point3 = add(
      add(b.axisOrigin3, scale(b.axis3, s)),
      scale(radial, b.skinRadius),
    );
    const tangent = add(scale(b.d0, -Math.sin(theta)), scale(t0, Math.cos(theta)));
    const normal3 = scale(radial, b.outSign);
    return {
      faceId: node.faceId,
      faceName: node.faceName,
      kind: 'bend',
      point3,
      normal3,
      uAxis3: b.axis3,
      vAxis3: tangent,
      thetaRad: theta,
    };
  }
  return null;
}

/**
 * Map a 3D point lying on a named face of the folded sheet into normalized flat-pattern 2D coordinates.
 * Returns a 2D `XY` tuple `[x, y]` in mm, or `null` if `faceName` is not present in `tree` or `pt3d` is non-finite.
 */
export function mapFoldedPointToFlat(tree: SheetBendTree, faceName: string, pt3d: Point): XY | null {
  if (!Number.isFinite(pt3d[0]) || !Number.isFinite(pt3d[1]) || !Number.isFinite(pt3d[2])) return null;
  const targetBase = baseName(faceName);
  const node = tree.nodes.find(n => n.faceName === faceName || baseName(n.faceName) === targetBase);
  if (!node) return null;
  if (node.kind === 'plane' && node.plane) {
    const pl = node.plane;
    const d = sub(pt3d, pl.origin3);
    const x = dot(d, pl.e1);
    const y = dot(d, pl.e2);
    return [pl.origin2[0] + x * pl.f1[0] + y * pl.f2[0], pl.origin2[1] + x * pl.f1[1] + y * pl.f2[1]];
  }
  if (node.kind === 'bend' && node.bend) {
    const b = node.bend;
    const d = sub(pt3d, b.axisOrigin3);
    const s = dot(d, b.axis3);
    const rad = sub(d, scale(b.axis3, s));
    const l = len(rad);
    let theta = 0;
    if (l > 0) {
      theta = Math.atan2((b.sgn * dot(cross(b.d0, rad), b.axis3)) / l, dot(b.d0, rad) / l);
      if (theta < -1e-6) theta += 2 * Math.PI;
      else if (theta < 0) theta = 0;
    }
    const w = b.neutralRadius * theta;
    return [b.origin2[0] + s * b.fa[0] + w * b.fx[0], b.origin2[1] + s * b.fa[1] + w * b.fx[1]];
  }
  return null;
}

// ---- Flat-pattern 2D Cut -> Folded 3D Refold ------------------------------------------------------------------------

function flatCutToProfileAndPolygon(cut: SheetFlatCutSpec): {
  readonly segments: readonly ProfileSegmentInput[];
  readonly polygon: readonly XY[];
  readonly area: number;
  readonly box: { readonly min: XY; readonly max: XY };
} {
  if (cut.kind === 'circle') {
    if (!Array.isArray(cut.center) || !Number.isFinite(cut.center[0]) || !Number.isFinite(cut.center[1])) {
      throw sheetMetalError('PARAMETER', 'flat cut circle center must be finite [x, y]');
    }
    if (!(cut.radius > MIN_LEN) || !Number.isFinite(cut.radius)) {
      throw sheetMetalError('PARAMETER', 'flat cut circle radius must be > 0');
    }
    const [cx, cy] = cut.center;
    const r = cut.radius;
    const segments: ProfileSegmentInput[] = [
      { kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' },
    ];
    const polygon: XY[] = [];
    const N = 32;
    for (let i = 0; i < N; i++) {
      const a = (2 * Math.PI * i) / N;
      polygon.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
    return {
      segments,
      polygon,
      area: Math.PI * r * r,
      box: { min: [cx - r, cy - r], max: [cx + r, cy + r] },
    };
  }
  if (cut.kind === 'rectangle') {
    if (!Array.isArray(cut.center) || !Number.isFinite(cut.center[0]) || !Number.isFinite(cut.center[1])) {
      throw sheetMetalError('PARAMETER', 'flat cut rectangle center must be finite [x, y]');
    }
    if (!Number.isFinite(cut.width) || !Number.isFinite(cut.height) || !(cut.width > MIN_LEN) || !(cut.height > MIN_LEN)) {
      throw sheetMetalError('PARAMETER', 'flat cut rectangle width and height must be finite and > 0');
    }
    if (cut.angleDeg !== undefined && !Number.isFinite(cut.angleDeg)) {
      throw sheetMetalError('PARAMETER', 'flat cut rectangle angleDeg must be finite');
    }
    const [cx, cy] = cut.center;
    const a = ((cut.angleDeg ?? 0) * Math.PI) / 180;
    const ca = Math.cos(a), sa = Math.sin(a);
    const hw = cut.width / 2, hh = cut.height / 2;
    const corners: XY[] = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([lx, ly]) => [
      cx + lx * ca - ly * sa,
      cy + lx * sa + ly * ca,
    ]);
    return polygonCutData(corners);
  }
  if (cut.kind === 'slot') {
    if (!Array.isArray(cut.center) || !Number.isFinite(cut.center[0]) || !Number.isFinite(cut.center[1])) {
      throw sheetMetalError('PARAMETER', 'flat cut slot center must be finite [x, y]');
    }
    if (!Number.isFinite(cut.width) || !Number.isFinite(cut.length) || !(cut.width > MIN_LEN) || !(cut.length > cut.width)) {
      throw sheetMetalError('PARAMETER', 'flat cut slot requires finite length > width > 0');
    }
    if (cut.angleDeg !== undefined && !Number.isFinite(cut.angleDeg)) {
      throw sheetMetalError('PARAMETER', 'flat cut slot angleDeg must be finite');
    }
    const [cx, cy] = cut.center;
    const a = ((cut.angleDeg ?? 0) * Math.PI) / 180;
    const ca = Math.cos(a), sa = Math.sin(a);
    const r = cut.width / 2;
    const halfSpan = (cut.length - cut.width) / 2;
    const toW = (lx: number, ly: number): XY => [cx + lx * ca - ly * sa, cy + lx * sa + ly * ca];
    const cRight = toW(halfSpan, 0);
    const cLeft = toW(-halfSpan, 0);
    const segments: ProfileSegmentInput[] = [
      { kind: 'line', start: toW(-halfSpan, -r) },
      { kind: 'arc', start: toW(halfSpan, -r), center: cRight, direction: 'ccw' },
      { kind: 'line', start: toW(halfSpan, r) },
      { kind: 'arc', start: toW(-halfSpan, r), center: cLeft, direction: 'ccw' },
    ];
    const polygon: XY[] = [];
    for (let i = 0; i <= 12; i++) {
      const ang = -Math.PI / 2 + (Math.PI * i) / 12;
      polygon.push(toW(halfSpan + r * Math.cos(ang), r * Math.sin(ang)));
    }
    for (let i = 0; i <= 12; i++) {
      const ang = Math.PI / 2 + (Math.PI * i) / 12;
      polygon.push(toW(-halfSpan + r * Math.cos(ang), r * Math.sin(ang)));
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of polygon) {
      if (p[0] < minX) minX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] > maxY) maxY = p[1];
    }
    return {
      segments,
      polygon,
      area: Math.PI * r * r + (cut.length - cut.width) * cut.width,
      box: { min: [minX, minY], max: [maxX, maxY] },
    };
  }
  if (cut.kind !== 'polygon' || !Array.isArray(cut.points) || cut.points.length < 3) {
    throw sheetMetalError('PARAMETER', 'flat cut polygon requires at least 3 vertices');
  }
  if (cut.points.some(pt => !Array.isArray(pt) || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1]))) {
    throw sheetMetalError('PARAMETER', 'flat cut polygon vertices must have finite [x, y] coordinates');
  }
  const area = polySignedArea(cut.points);
  const pts = area >= 0 ? [...cut.points] : [...cut.points].reverse();
  return polygonCutData(pts);
}

function polygonCutData(pts: readonly XY[]): {
  readonly segments: readonly ProfileSegmentInput[];
  readonly polygon: readonly XY[];
  readonly area: number;
  readonly box: { readonly min: XY; readonly max: XY };
} {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p[0] < minX) minX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] > maxY) maxY = p[1];
  }
  return {
    segments: pts.map(start => ({ kind: 'line' as const, start })),
    polygon: pts,
    area: Math.abs(polySignedArea(pts)),
    box: { min: [minX, minY], max: [maxX, maxY] },
  };
}

function boxesOverlap(a: { min: XY; max: XY }, b: { min: XY; max: XY }, tol = 1e-4): boolean {
  return a.min[0] <= b.max[0] + tol && a.max[0] >= b.min[0] - tol
    && a.min[1] <= b.max[1] + tol && a.max[1] >= b.min[1] - tol;
}

/** Sutherland-Hodgman polygon clip against a convex half-plane: dot(p - o, n) >= 0. */
function clipPolygonHalfPlane(poly: readonly XY[], origin: XY, normal: XY): XY[] {
  if (!poly.length) return [];
  const out: XY[] = [];
  const evalPt = (p: XY) => (p[0] - origin[0]) * normal[0] + (p[1] - origin[1]) * normal[1];
  for (let i = 0; i < poly.length; i++) {
    const curr = poly[i];
    const prev = poly[(i + poly.length - 1) % poly.length];
    const dCurr = evalPt(curr);
    const dPrev = evalPt(prev);
    const inCurr = dCurr >= -1e-9;
    const inPrev = dPrev >= -1e-9;
    if (inCurr !== inPrev) {
      const t = dPrev / (dPrev - dCurr);
      out.push([prev[0] + t * (curr[0] - prev[0]), prev[1] + t * (curr[1] - prev[1])]);
    }
    if (inCurr) out.push(curr);
  }
  return out;
}

function clipPolygonToBox(poly: readonly XY[], box: { min: XY; max: XY }): XY[] {
  let out = [...poly];
  out = clipPolygonHalfPlane(out, [box.min[0], box.min[1]], [1, 0]);
  out = clipPolygonHalfPlane(out, [box.max[0], box.min[1]], [-1, 0]);
  out = clipPolygonHalfPlane(out, [box.min[0], box.min[1]], [0, 1]);
  out = clipPolygonHalfPlane(out, [box.min[0], box.max[1]], [0, -1]);
  return out;
}

function transformSegmentsToPlaneLocal(
  segments: readonly ProfileSegmentInput[],
  plane: NonNullable<SheetBendTreeNode['plane']>,
): ProfileSegmentInput[] {
  const toLocal = (p: XY): XY => {
    const dx = p[0] - plane.origin2[0];
    const dy = p[1] - plane.origin2[1];
    return [dx * plane.f1[0] + dy * plane.f1[1], dx * plane.f2[0] + dy * plane.f2[1]];
  };
  // Check orientation determinant of (f1, f2) to preserve CCW/CW on arcs
  const det = plane.f1[0] * plane.f2[1] - plane.f1[1] * plane.f2[0];
  const flipArc = det < 0;
  return segments.map(seg => {
    if (seg.kind === 'line') return { kind: 'line', start: toLocal(seg.start) };
    if (seg.kind === 'arc') {
      return {
        kind: 'arc',
        start: toLocal(seg.start),
        center: toLocal(seg.center),
        direction: flipArc ? (seg.direction === 'ccw' ? 'cw' : 'ccw') : seg.direction,
      };
    }
    return seg;
  });
}

function buildPlanarCutterBrep(
  localSegments: readonly ProfileSegmentInput[],
  plane: NonNullable<SheetBendTreeNode['plane']>,
  thickness: number,
  tag: string,
): Brep {
  const pad = Math.max(1, thickness);
  const prism = prismaticFromProfile({
    outer: localSegments,
    height: thickness + 2 * pad,
    from: -thickness - pad,
    tag,
  });
  const baseBrep = brepFromPrismatic(prism, { id: tag });
  const matrix: BrepAffine['matrix'] = [
    plane.e1[0], plane.e2[0], plane.normal3[0],
    plane.e1[1], plane.e2[1], plane.normal3[1],
    plane.e1[2], plane.e2[2], plane.normal3[2],
  ];
  return transformBrep(baseBrep, { matrix, offset: plane.origin3 });
}

/**
 * Unfold -> Flat Cut -> Refold: apply a 2D cutout specified in normalized flat-pattern coordinates
 * directly to the folded 3D sheet-metal B-rep.
 *
 * - Single-face planar cuts preserve exact analytic curves (circles -> exact cylinders, rectangles/polygons -> exact planes)
 *   and survive `flatPattern()` round-trip to machine precision.
 * - Cuts straddling one or more bend lines clip cleanly across planar faces and slice radially across
 *   the cylindrical bend zone(s) using the sheet's K-factor neutral axis.
 */
export function applyFlatCutToFoldedSheet(params: {
  readonly brep: Brep;
  readonly sheet: SheetReport;
  readonly id: string;
  readonly cut: SheetFlatCutSpec;
  readonly fixedFace?: string;
}): FlatCutRefoldResult {
  const { brep, sheet, id, cut, fixedFace } = params;
  const tree = buildSheetBendTree(brep, sheet, { fixedFace });
  const cutData = flatCutToProfileAndPolygon(cut);

  // Identify overlapping planar and bend nodes
  const hitPlanes: SheetBendTreeNode[] = [];
  const hitBends: SheetBendTreeNode[] = [];

  for (const node of tree.nodes) {
    if (!boxesOverlap(cutData.box, node.flatBox, 1e-4)) continue;
    if (node.kind === 'plane') {
      const clipped = clipPolygonToBox(cutData.polygon, node.flatBox);
      if (clipped.length >= 3 && Math.abs(polySignedArea(clipped)) > 1e-6) {
        // Also verify at least one vertex or centroid of clipped lies inside the face loops
        const cx = clipped.reduce((s, p) => s + p[0], 0) / clipped.length;
        const cy = clipped.reduce((s, p) => s + p[1], 0) / clipped.length;
        if (
          pointInLoops2D([cx, cy], node.flatLoops, 1e-3)
          || clipped.some(p => pointInLoops2D(p, node.flatLoops, 1e-3))
        ) {
          hitPlanes.push(node);
        }
      }
    } else if (node.kind === 'bend' && node.bend) {
      const b = node.bend;
      // Transform cut polygon into bend (s, w) coordinates and clip to [sMin, sMax] x [wMin, wMax]
      const swPoly: XY[] = cutData.polygon.map(p => {
        const dx = p[0] - b.origin2[0];
        const dy = p[1] - b.origin2[1];
        return [dx * b.fa[0] + dy * b.fa[1], dx * b.fx[0] + dy * b.fx[1]];
      });
      const clippedSW = clipPolygonToBox(swPoly, { min: [b.sMin, b.wMin], max: [b.sMax, b.wMax] });
      if (clippedSW.length >= 3 && Math.abs(polySignedArea(clippedSW)) > 1e-6) {
        hitBends.push(node);
      }
    }
  }

  if (hitPlanes.length === 0 && hitBends.length === 0) {
    throw sheetMetalError('GEOMETRY', '[FLAT_CUT_OUTSIDE_SHEET] flat-pattern cut does not intersect any face of the sheet');
  }

  let current = brep;
  const affectedFaces: string[] = [];
  const spansBend = hitBends.length > 0;

  // Case A: Cut lies strictly on a single planar face -> exact analytic cutter (preserves circles/slots/polygons)
  if (!spansBend && hitPlanes.length === 1) {
    const node = hitPlanes[0];
    const localSegs = transformSegmentsToPlaneLocal(cutData.segments, node.plane!);
    const cutter = buildPlanarCutterBrep(localSegs, node.plane!, sheet.thickness, `${id}_cut`);
    current = booleanAnalytic(current, cutter, 'difference', { id });
    affectedFaces.push(node.faceName);
  } else {
    // Case B: Cut spans multiple planar faces and/or cylindrical bend zone(s)
    let cutIdx = 0;
    for (const node of hitPlanes) {
      // Do not pad past bend tangent lines when the cut spans a bend (#4330), preventing
      // planar cutters from poking into the adjacent curved bend wall at a non-normal angle.
      const clipBox = spansBend
        ? node.flatBox
        : {
            min: [node.flatBox.min[0] - 1e-3, node.flatBox.min[1] - 1e-3] as XY,
            max: [node.flatBox.max[0] + 1e-3, node.flatBox.max[1] + 1e-3] as XY,
          };
      const clipped = clipPolygonToBox(cutData.polygon, clipBox);
      if (clipped.length < 3 || Math.abs(polySignedArea(clipped)) <= 1e-6) continue;
      const segs: ProfileSegmentInput[] = clipped.map(start => ({ kind: 'line', start }));
      const localSegs = transformSegmentsToPlaneLocal(segs, node.plane!);
      const cutter = buildPlanarCutterBrep(localSegs, node.plane!, sheet.thickness, `${id}_p${cutIdx++}`);
      current = booleanAnalytic(current, cutter, 'difference', { id: `${id}_p${cutIdx}` });
      affectedFaces.push(node.faceName);
    }

    // For each overlapping cylindrical bend, carve radial slice prisms strictly within [0, b.angleRad]
    // following the actual (s, w) cut contour (multi-strip for non-rectangular shapes, #4330).
    for (const node of hitBends) {
      const b = node.bend!;
      const swPoly: XY[] = cutData.polygon.map(p => {
        const dx = p[0] - b.origin2[0];
        const dy = p[1] - b.origin2[1];
        return [dx * b.fa[0] + dy * b.fa[1], dx * b.fx[0] + dy * b.fx[1]];
      });
      const clippedSW = clipPolygonToBox(swPoly, { min: [b.sMin, b.wMin], max: [b.sMax, b.wMax] });
      if (clippedSW.length < 3) continue;

      let sLo = Infinity, sHi = -Infinity, wLo = Infinity, wHi = -Infinity;
      for (const [s, w] of clippedSW) {
        if (s < sLo) sLo = s;
        if (s > sHi) sHi = s;
        if (w < wLo) wLo = w;
        if (w > wHi) wHi = w;
      }
      if (!(sHi - sLo > MIN_LEN) || !(wHi - wLo > MIN_LEN)) continue;

      // Recover axial anchor on the bend cylinder from the actual 3D face vertices
      const faceObj = brep.faces.find(f => f.id === node.faceId)!;
      const loopIds = new Set(faceObj.loops);
      const edgeMap = new Map(brep.edges.map(e => [e.id, e]));
      let faceAxisMin = Infinity;
      for (const co of brep.coedges) {
        if (!loopIds.has(co.loop)) continue;
        const e = edgeMap.get(co.edge)!;
        for (const p of samplesOfEdge(e, 4)) {
          const proj = dot(sub(p, b.center3), b.axis3);
          if (proj < faceAxisMin) faceAxisMin = proj;
        }
      }
      const axialShift = faceAxisMin - b.sMin;
      const t0 = scale(cross(b.axis3, b.d0), b.sgn);
      const rIn = b.innerRadius > 0.2 ? b.innerRadius * 0.5 : 0;
      const rOut = b.innerRadius + sheet.thickness + Math.max(0.5, sheet.thickness);
      const eZ = cross(b.d0, t0);
      const zSign = dot(eZ, b.axis3) >= 0 ? 1 : -1;
      const zAxis = zSign > 0 ? b.axis3 : scale(b.axis3, -1);
      const matrix: BrepAffine['matrix'] = [
        b.d0[0], t0[0], zAxis[0],
        b.d0[1], t0[1], zAxis[1],
        b.d0[2], t0[2], zAxis[2],
      ];

      // Determine whether clippedSW fills its (s, w) bounding box (axis-aligned rectangle) or varies with w
      const polyArea = Math.abs(polySignedArea(clippedSW));
      const boxArea = (sHi - sLo) * (wHi - wLo);
      const isRectangular = boxArea > 0 && Math.abs(polyArea - boxArea) <= 1e-3 * boxArea;
      const nBands = isRectangular ? 1 : Math.max(4, Math.min(12, Math.ceil((wHi - wLo) / Math.max(0.5, b.neutralRadius * 0.15))));

      const buildAndSubtractStrip = (stripSLo: number, stripSHi: number, stripTh0: number, stripTh1: number) => {
        if (!(stripSHi - stripSLo > MIN_LEN) || !(stripTh1 - stripTh0 > 1e-4)) return;
        const z0 = stripSLo + axialShift;
        const z1 = stripSHi + axialShift;
        const nSteps = Math.max(1, Math.ceil(((stripTh1 - stripTh0) * 180) / (Math.PI * 15)));
        const wedgePts: XY[] = [];
        if (rIn > 1e-3) {
          for (let i = 0; i <= nSteps; i++) {
            const th = stripTh0 + ((stripTh1 - stripTh0) * i) / nSteps;
            wedgePts.push([rIn * Math.cos(th), rIn * Math.sin(th)]);
          }
        } else {
          wedgePts.push([0, 0]);
        }
        for (let i = nSteps; i >= 0; i--) {
          const th = stripTh0 + ((stripTh1 - stripTh0) * i) / nSteps;
          wedgePts.push([rOut * Math.cos(th), rOut * Math.sin(th)]);
        }
        const wedgeSegs: ProfileSegmentInput[] = wedgePts.map(start => ({ kind: 'line', start }));
        const tag = `${id}_b${cutIdx++}`;
        const prism = prismaticFromProfile({
          outer: wedgeSegs,
          height: z1 - z0,
          from: zSign > 0 ? z0 : -z1,
          tag,
        });
        const wedgeFinal = brepFromPrismatic(prism, { id: `${id}_b${cutIdx}` });
        const cutter = transformBrep(wedgeFinal, { matrix, offset: b.center3 });
        current = booleanAnalytic(current, cutter, 'difference', { id: `${id}_b${cutIdx}` });
      };

      const thMinAll = Math.max(0, wLo / b.neutralRadius);
      const thMaxAll = Math.min(b.angleRad, wHi / b.neutralRadius);
      if (nBands === 1) {
        buildAndSubtractStrip(sLo, sHi, thMinAll, thMaxAll);
      } else {
        const dw = (wHi - wLo) / nBands;
        for (let bi = 0; bi < nBands; bi++) {
          const bw0 = wLo + dw * bi;
          const bw1 = bi + 1 < nBands ? wLo + dw * (bi + 1) : wHi;
          const bandPoly = clipPolygonToBox(clippedSW, { min: [sLo - 1, bw0], max: [sHi + 1, bw1] });
          if (bandPoly.length < 3 || Math.abs(polySignedArea(bandPoly)) <= 1e-6) continue;
          let bsLo = Infinity, bsHi = -Infinity;
          for (const [s] of bandPoly) {
            if (s < bsLo) bsLo = s;
            if (s > bsHi) bsHi = s;
          }
          const bTh0 = Math.max(0, bw0 / b.neutralRadius);
          // Slight internal overlap between adjacent bands prevents coplanar membrane slivers while staying strictly inside [0, b.angleRad].
          const bTh1 = bi + 1 < nBands
            ? Math.min(thMaxAll, bw1 / b.neutralRadius + 1e-4)
            : thMaxAll;
          buildAndSubtractStrip(bsLo, bsHi, bTh0, bTh1);
        }
      }
      affectedFaces.push(node.faceName);
    }
  }

  const check = checkBrep(current);
  return {
    brep: current,
    sheet,
    affectedFaces,
    spansBend,
    cutArea2D: cutData.area,
    valid: check.valid,
  };
}
