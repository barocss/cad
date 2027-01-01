/**
 * Low-level geometric edge metrics, authored feature-node ownership tracking,
 * semantic/persistent face matching, and asymmetric chamfer (`d1`/`d2`/`angle`/`along`)
 * leg-orientation helpers for `@barocss/barocad` (#6082).
 */
import { bodyKey, type ModelNode, type Side } from '@barocss/cad-model/doc';
import { partBreps, type Brep, type DisplayEdge, type DisplayMesh } from '@barocss/cad-model/engine';
import { canonicalEdgeKey, resolvePersistentEdgeToken, resolvePersistentFaceToken } from './edgeKeyMatching.js';
import { dot3, evalAngleExpr, evalLengthExpr, parseQuotedString } from './parseHelpers.js';
import { formatFaceNotFoundHint, resolveSemanticCurvedOrFilletFaces } from './semanticRefHelpers.js';
import {
  SHELL_OPEN_DIRS,
  type BodyRecord,
  type GeometryScopeSpec,
  type SliceBody,
  type SliceEvaluatorContext,
} from './types.js';

export type Vec3 = readonly [number, number, number];

type BrepCurve = Brep['edges'][number]['curve'];

export interface EdgeGeomInfo {
  readonly edge: DisplayEdge;
  readonly name: string;
  readonly segments: readonly [Vec3, Vec3][];
  readonly start: Vec3;
  readonly end: Vec3;
  readonly mid: Vec3;
  readonly straight: boolean;
  readonly curves?: readonly BrepCurve[];
}

export interface FaceMatcher {
  readonly label: string;
  readonly matchesFace: (faceAtom: string, faceIdx?: number) => boolean;
  readonly fallbackRelaxed?: (faceAtom: string, faceIdx?: number) => boolean;
}

export interface ChamferProfileSpec {
  readonly distance: number;
  readonly distance2?: number;
  readonly angle?: number;
  readonly flip?: boolean;
  readonly along?: string;
}

export const STRICT_NEAR_TOL = 1e-3;
export const OVERRUN_MAX_MM = 1.0;
export const OVERRUN_PERP_TOL = 1e-3;
export const TIE_EPS = 1e-4;

const BOOLEAN_NODE_KINDS = new Set(['union', 'difference', 'intersect', 'translate', 'rotate', 'mirror']);

export const fmtCoord = (v: number): string => {
  const rounded = Math.round(v * 1000) / 1000;
  return Object.is(rounded, -0) ? '0' : String(rounded);
};
export const fmtVec = (p: Vec3): string => `${fmtCoord(p[0])}, ${fmtCoord(p[1])}, ${fmtCoord(p[2])}`;
export const fmtDist = (d: number): string => d.toFixed(3);
export const baseFaceName = (name: string | undefined): string => (name ?? '').replace(/#\d+$/, '');
export const lexCmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function evalRationalNurbs(curve: BrepCurve, uRaw: number): Vec3 {
  const p = curve.degree;
  const knots = curve.knots;
  const pts = curve.controlPoints;
  const ws = curve.weights;
  const n = pts.length - 1;
  const uMin = knots[p];
  const uMax = knots[n + 1];
  const u = uRaw <= uMin ? uMin : uRaw >= uMax ? uMax : uRaw;
  let span = n;
  if (u < uMax) {
    let lo = p;
    let hi = n + 1;
    let mid = (lo + hi) >> 1;
    while (u < knots[mid] || u >= knots[mid + 1]) {
      if (u < knots[mid]) hi = mid;
      else lo = mid;
      mid = (lo + hi) >> 1;
    }
    span = mid;
  }
  const d: [number, number, number, number][] = [];
  for (let j = 0; j <= p; j++) {
    const idx = span - p + j;
    const pt = pts[idx];
    const w = ws && ws[idx] !== undefined ? ws[idx] : 1;
    d.push([pt[0] * w, pt[1] * w, pt[2] * w, w]);
  }
  for (let r = 1; r <= p; r++) {
    for (let j = p; j >= r; j--) {
      const i = span - p + j;
      const denom = knots[i + p - r + 1] - knots[i];
      const alpha = denom > 1e-15 ? (u - knots[i]) / denom : 0;
      const a = d[j - 1];
      const b = d[j];
      d[j] = [
        (1 - alpha) * a[0] + alpha * b[0],
        (1 - alpha) * a[1] + alpha * b[1],
        (1 - alpha) * a[2] + alpha * b[2],
        (1 - alpha) * a[3] + alpha * b[3],
      ];
    }
  }
  const h = d[p];
  const invW = Math.abs(h[3]) > 1e-15 ? 1 / h[3] : 1;
  return [h[0] * invW, h[1] * invW, h[2] * invW];
}

function pointToNurbsCurveDist(q: Vec3, curve: BrepCurve): number {
  const p = curve.degree;
  const uMin = curve.knots[p];
  const uMax = curve.knots[curve.controlPoints.length];
  if (!(uMax > uMin)) return Infinity;
  const samples = 48;
  let bestIdx = 0;
  let bestD = Infinity;
  for (let i = 0; i <= samples; i++) {
    const u = uMin + ((uMax - uMin) * i) / samples;
    const pt = evalRationalNurbs(curve, u);
    const d = Math.hypot(q[0] - pt[0], q[1] - pt[1], q[2] - pt[2]);
    if (d < bestD) {
      bestD = d;
      bestIdx = i;
    }
  }
  let a = uMin + ((uMax - uMin) * Math.max(0, bestIdx - 1)) / samples;
  let b = uMin + ((uMax - uMin) * Math.min(samples, bestIdx + 1)) / samples;
  const phi = 0.6180339887498949;
  let c = b - phi * (b - a);
  let d = a + phi * (b - a);
  const distAt = (u: number): number => {
    const pt = evalRationalNurbs(curve, u);
    return Math.hypot(q[0] - pt[0], q[1] - pt[1], q[2] - pt[2]);
  };
  let fc = distAt(c);
  let fd = distAt(d);
  for (let iter = 0; iter < 40; iter++) {
    if (fc < fd) {
      b = d;
      d = c;
      fd = fc;
      c = b - phi * (b - a);
      fc = distAt(c);
    } else {
      a = c;
      c = d;
      fc = fd;
      d = a + phi * (b - a);
      fd = distAt(d);
    }
    if (b - a <= 1e-11 * (uMax - uMin)) break;
  }
  return Math.min(bestD, fc, fd, distAt((a + b) * 0.5));
}

function tryExtractTargetBrep(ctx: SliceEvaluatorContext, target?: BodyRecord): Brep | undefined {
  if (!target) return undefined;
  try {
    const cached = ctx.getTargetBrep?.(target.nodeIdx, (target.side ?? 'solid') as Side);
    if (cached) return cached;
    const { subDoc, targetIdx } = ctx.buildNodeSliceDoc([target.nodeIdx]);
    const key = bodyKey({ node: targetIdx, side: (target.side ?? 'solid') as Side }, subDoc.nodes);
    const entries = partBreps(subDoc);
    return (entries.find((e) => e.key === key) ?? (entries.length === 1 ? entries[0] : undefined))?.brep;
  } catch {
    // Intentional fallback: optional B-Rep enrichment degrades to mesh-only edge geometry if sub-doc evaluation fails.
    return undefined;
  }
}

export function collectOrderedEdgeGeom(
  mesh: DisplayMesh,
  ctx?: SliceEvaluatorContext,
  target?: BodyRecord,
): EdgeGeomInfo[] {
  const hasCurved = (mesh.edges ?? []).some((e) => !e.straight);
  const brep = hasCurved && ctx && target ? tryExtractTargetBrep(ctx, target) : undefined;
  const brepCurveByName = new Map<string, BrepCurve>();
  const brepEdgeNames: string[] = [];
  if (brep) {
    for (const be of brep.edges) {
      if (be.name) {
        brepCurveByName.set(be.name, be.curve);
        brepEdgeNames.push(be.name);
      }
    }
  }
  const allMeshNames = (mesh.edges ?? []).flatMap((e) => e.names ?? []);
  const segsByEdge = new Map<number, [Vec3, Vec3][]>();
  const lines = mesh.edgeLines;
  const segOf = mesh.edgeOfSegment;
  const segCount = Math.min(Math.floor(lines.length / 6), Math.floor(segOf.length / 2));
  for (let s = 0; s < segCount; s++) {
    const eIdx = segOf[s * 2];
    let arr = segsByEdge.get(eIdx);
    if (!arr) {
      arr = [];
      segsByEdge.set(eIdx, arr);
    }
    const off = s * 6;
    arr.push([
      [lines[off], lines[off + 1], lines[off + 2]],
      [lines[off + 3], lines[off + 4], lines[off + 5]],
    ]);
  }
  const out: EdgeGeomInfo[] = [];
  for (const edge of mesh.edges ?? []) {
    const name = edge.names?.[0];
    if (!name) continue;
    const rawSegs = segsByEdge.get(edge.index);
    const segments: readonly [Vec3, Vec3][] = rawSegs && rawSegs.length > 0 ? rawSegs : [[edge.a, edge.b]];
    const start: Vec3 = edge.a;
    const end: Vec3 = edge.b;
    let mid: Vec3;
    if (edge.straight || segments.length === 1) {
      const [p0, p1] = segments[0];
      mid = [(p0[0] + p1[0]) * 0.5, (p0[1] + p1[1]) * 0.5, (p0[2] + p1[2]) * 0.5];
    } else {
      let totalLen = 0;
      const lens: number[] = [];
      for (const [p0, p1] of segments) {
        const l = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
        lens.push(l);
        totalLen += l;
      }
      if (totalLen <= 1e-12) {
        mid = [(start[0] + end[0]) * 0.5, (start[1] + end[1]) * 0.5, (start[2] + end[2]) * 0.5];
      } else {
        const half = totalLen * 0.5;
        let acc = 0;
        mid = segments[segments.length - 1][1];
        for (let i = 0; i < segments.length; i++) {
          const l = lens[i];
          if (acc + l >= half && l > 1e-12) {
            const t = (half - acc) / l;
            const [p0, p1] = segments[i];
            mid = [
              p0[0] + (p1[0] - p0[0]) * t,
              p0[1] + (p1[1] - p0[1]) * t,
              p0[2] + (p1[2] - p0[2]) * t,
            ];
            break;
          }
          acc += l;
        }
      }
    }
    const matchedCurves: BrepCurve[] = [];
    if (!edge.straight && brepEdgeNames.length > 0) {
      for (const nm of edge.names ?? []) {
        const res = resolvePersistentEdgeToken(nm, brepEdgeNames, allMeshNames);
        const c = res.match ? brepCurveByName.get(res.match) : undefined;
        if (c && !matchedCurves.includes(c)) matchedCurves.push(c);
      }
      if (matchedCurves.length === 1) {
        const c = matchedCurves[0];
        const uMin = c.knots[c.degree];
        const uMax = c.knots[c.controlPoints.length];
        mid = evalRationalNurbs(c, 0.5 * (uMin + uMax));
      } else if (matchedCurves.length > 1) {
        // Project display-mesh arc-length midpoint onto the matched analytic NURBS curves.
        let bestMid = mid;
        let bestD = Infinity;
        for (const c of matchedCurves) {
          const uMin = c.knots[c.degree];
          const uMax = c.knots[c.controlPoints.length];
          for (const uTry of [uMin, 0.5 * (uMin + uMax), uMax]) {
            const pt = evalRationalNurbs(c, uTry);
            const d = Math.hypot(pt[0] - mid[0], pt[1] - mid[1], pt[2] - mid[2]);
            if (d < bestD) { bestD = d; bestMid = pt; }
          }
        }
        mid = bestMid;
      }
    }
    out.push({ edge, name, segments, start, end, mid, straight: Boolean(edge.straight), ...(matchedCurves.length > 0 ? { curves: matchedCurves } : {}) });
  }
  return out;
}

function pointToSegmentDist(q: Vec3, a: Vec3, b: Vec3): number {
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const abz = b[2] - a[2];
  const denom = abx * abx + aby * aby + abz * abz;
  let t = 0;
  if (denom > 1e-18) {
    t = ((q[0] - a[0]) * abx + (q[1] - a[1]) * aby + (q[2] - a[2]) * abz) / denom;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
  }
  return Math.hypot(q[0] - (a[0] + abx * t), q[1] - (a[1] + aby * t), q[2] - (a[2] + abz * t));
}

export function pointToEdgeMetrics(q: Vec3, info: EdgeGeomInfo): {
  readonly dist: number;
  readonly linearOverrun?: { readonly overrun: number; readonly perpDist: number };
} {
  let minDist = Infinity;
  for (const [p0, p1] of info.segments) {
    const d = pointToSegmentDist(q, p0, p1);
    if (d < minDist) minDist = d;
  }
  if (!info.straight) {
    if (info.curves && info.curves.length > 0) {
      let maxSeg = 0;
      for (const [p0, p1] of info.segments) {
        const l = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
        if (l > maxSeg) maxSeg = l;
      }
      if (minDist <= Math.max(5.0, maxSeg * 0.5)) {
        let exactDist = Infinity;
        for (const c of info.curves) {
          const d = pointToNurbsCurveDist(q, c);
          if (d < exactDist) exactDist = d;
        }
        if (Number.isFinite(exactDist)) return { dist: exactDist };
      }
    }
    return { dist: minDist };
  }
  const ax = info.start[0], ay = info.start[1], az = info.start[2];
  const dx = info.end[0] - ax, dy = info.end[1] - ay, dz = info.end[2] - az;
  const segLen = Math.hypot(dx, dy, dz);
  if (segLen <= 1e-9) return { dist: minDist };
  const ux = dx / segLen, uy = dy / segLen, uz = dz / segLen;
  const qx = q[0] - ax, qy = q[1] - ay, qz = q[2] - az;
  const s = qx * ux + qy * uy + qz * uz;
  const perpDist = Math.hypot(qx - s * ux, qy - s * uy, qz - s * uz);
  const overrun = s < 0 ? -s : s > segLen ? s - segLen : 0;
  if (overrun > 0 && overrun <= OVERRUN_MAX_MM + 1e-9 && perpDist <= OVERRUN_PERP_TOL + 1e-9) {
    return { dist: minDist, linearOverrun: { overrun, perpDist } };
  }
  return { dist: minDist };
}

export function formatNearestCandidates(
  scored: readonly { readonly info: EdgeGeomInfo; readonly dist: number }[],
): string {
  return scored
    .slice(0, 3)
    .map(
      (c, idx) =>
        `${idx + 1}) ${c.info.name} start=[${fmtVec(c.info.start)}] end=[${fmtVec(c.info.end)}] mid=[${fmtVec(c.info.mid)}] dist=${fmtDist(c.dist)} mm`,
    )
    .join('; ');
}

function collectUpstreamNodeIds(nodes: readonly ModelNode[], startIdx: number): Set<number> {
  const visited = new Set<number>();
  const stack = [startIdx];
  while (stack.length > 0) {
    const idx = stack.pop()!;
    if (idx < 0 || idx >= nodes.length || visited.has(idx)) continue;
    visited.add(idx);
    const n = nodes[idx] as unknown as Record<string, unknown> | undefined;
    if (!n) continue;
    for (const key of ['parent', 'left', 'right', 'tool', 'target']) {
      const ref = n[key] as { node?: unknown } | undefined;
      if (ref && typeof ref === 'object' && typeof ref.node === 'number') stack.push(ref.node);
    }
    if (typeof n.sketch === 'number') stack.push(n.sketch);
    if (Array.isArray(n.sections)) {
      for (const sec of n.sections as { sketch?: unknown }[]) {
        if (sec && typeof sec.sketch === 'number') stack.push(sec.sketch);
      }
    }
  }
  return visited;
}

export function extractNodeIdFromFaceAtom(faceAtom: string): number | null {
  const m = faceAtom.trim().match(/^n(\d+)\./);
  return m ? Number(m[1]) : null;
}

export function resolveFeatureDirectNodeIds(
  featId: string,
  localBodies: ReadonlyMap<string, BodyRecord>,
  ctx: SliceEvaluatorContext,
  scope: GeometryScopeSpec,
): Set<number> | null {
  const rec = localBodies.get(featId);
  const fullId = scope.prefix ? `${scope.prefix}.${featId}` : featId;
  const ids = new Set<number>();
  if (rec) {
    if (rec.consumed) {
      for (const u of collectUpstreamNodeIds(ctx.nodes, rec.nodeIdx)) ids.add(u);
    }
    ids.add(rec.rootIdx);
  }
  if (ctx.nodeOrigins) {
    for (const [idx, origin] of ctx.nodeOrigins) {
      if (origin.bodyId !== fullId) continue;
      const node = ctx.nodes[idx];
      if (!node || BOOLEAN_NODE_KINDS.has(node.kind)) continue;
      ids.add(idx);
    }
  }
  return ids.size > 0 ? ids : null;
}

export function buildFaceMatcherForToken(
  rawTok: string,
  body: SliceBody,
  localBodies: ReadonlyMap<string, BodyRecord>,
  ctx: SliceEvaluatorContext,
  scope: GeometryScopeSpec,
  peerNodeIds?: ReadonlySet<number>,
): FaceMatcher | null {
  const tok = (parseQuotedString(rawTok) ?? rawTok).trim();
  const lower = tok.toLowerCase();

  if (localBodies.has(tok)) {
    const rec = localBodies.get(tok)!;
    const directIds = resolveFeatureDirectNodeIds(tok, localBodies, ctx, scope) ?? new Set<number>([rec.rootIdx]);
    const strictIds = new Set<number>();
    for (const id of directIds) {
      if (!peerNodeIds || !peerNodeIds.has(id)) strictIds.add(id);
    }
    const relaxedIds = collectUpstreamNodeIds(ctx.nodes, rec.nodeIdx);
    if (peerNodeIds) {
      for (const p of peerNodeIds) relaxedIds.delete(p);
    }
    const checkSet = (set: ReadonlySet<number>) => (faceAtom: string): boolean => {
      const nid = extractNodeIdFromFaceAtom(faceAtom);
      return nid !== null && set.has(nid);
    };
    return {
      label: tok,
      matchesFace: checkSet(strictIds.size > 0 ? strictIds : directIds),
      ...(relaxedIds.size > strictIds.size ? { fallbackRelaxed: checkSet(relaxedIds) } : {}),
    };
  }

  const dirVec = SHELL_OPEN_DIRS[lower];
  if (dirVec) {
    const aligned = body.mesh.faces.filter(
      (f) => f.kind === 'plane' && Boolean(f.name) && f.normal && dot3(f.normal, dirVec) > 0.85,
    );
    if (aligned.length > 0) {
      const axisIdx = dirVec[0] !== 0 ? 0 : dirVec[1] !== 0 ? 1 : 2;
      const sign = dirVec[axisIdx];
      let extreme = -Infinity;
      for (const f of aligned) {
        const c = f.centroid ? sign * f.centroid[axisIdx] : -Infinity;
        if (c > extreme) extreme = c;
      }
      const extremeNames = new Set<string>();
      const allNames = new Set<string>();
      for (const f of aligned) {
        const c = f.centroid ? sign * f.centroid[axisIdx] : -Infinity;
        const memberNames = f.brepFaceNames && f.brepFaceNames.length > 0 ? f.brepFaceNames : f.name!.split('+');
        for (const p of memberNames) {
          allNames.add(p);
          allNames.add(baseFaceName(p));
          if (c >= extreme - 1e-2) {
            extremeNames.add(p);
            extremeNames.add(baseFaceName(p));
          }
        }
      }
      const hit = (set: ReadonlySet<string>) => (faceAtom: string): boolean =>
        set.has(faceAtom) || set.has(baseFaceName(faceAtom));
      return {
        label: lower,
        matchesFace: hit(extremeNames.size > 0 ? extremeNames : allNames),
        ...(allNames.size > extremeNames.size ? { fallbackRelaxed: hit(allNames) } : {}),
      };
    }
  }

  if (
    lower === 'outer' || lower === 'inner' || lower === 'bore' || lower === 'hole' ||
    lower === 'cyl' || lower === 'cylinder' || lower === 'curved' || lower === 'side' || lower === 'fillet'
  ) {
    try {
      const sem = resolveSemanticCurvedOrFilletFaces(body, tok, 'body', 'edge selector', { allowMultiple: true });
      if (sem.matched && sem.names.length > 0) {
        const set = new Set<string>();
        for (const nm of sem.names) {
          for (const p of nm.split('+')) {
            set.add(p);
            set.add(baseFaceName(p));
          }
        }
        return {
          label: lower,
          matchesFace: (faceAtom) => set.has(faceAtom) || set.has(baseFaceName(faceAtom)),
        };
      }
    } catch {
      // Intentional fallback: ambiguous or absent semantic curved/fillet faces yield null so callers emit an edge-selector diagnostic.
      return null;
    }
  }

  const allFaceNames: string[] = [];
  for (const f of body.mesh.faces) {
    if (!f.name) continue;
    const memberNames = f.brepFaceNames && f.brepFaceNames.length > 0 ? f.brepFaceNames : f.name.split('+');
    for (const p of memberNames) {
      if (p && !allFaceNames.includes(p)) allFaceNames.push(p);
    }
  }
  const faceRes = resolvePersistentFaceToken(tok, allFaceNames);
  if (faceRes.match) {
    const matched = faceRes.match;
    const matchedBase = baseFaceName(matched);
    return {
      label: matched,
      matchesFace: (faceAtom) => faceAtom === matched || baseFaceName(faceAtom) === matchedBase,
    };
  }
  return null;
}

export function getEdgeFaceAtoms(edge: DisplayEdge, mesh: DisplayMesh): readonly [string, string] | null {
  const name = edge.names?.[0];
  if (name && name.includes('|')) {
    const parts = name.split('|').map((s) => s.trim()).filter(Boolean);
    if (parts.length >= 2) return [parts[0], parts[1]];
  }
  if (edge.faces && edge.faces.length >= 2) {
    const f0 = mesh.faces[edge.faces[0]];
    const f1 = mesh.faces[edge.faces[1]];
    const fa = f0?.brepFaceNames?.[0] ?? f0?.name?.split('+')[0];
    const fb = f1?.brepFaceNames?.[0] ?? f1?.name?.split('+')[0];
    if (fa && fb) return [fa, fb];
  }
  return null;
}

/** Parses symmetric (`d=`), asymmetric 2-distance (`d=`/`d1=` + `d2=`), or distance+angle (`d=` + `angle=`) chamfer profile options. */
export function parseChamferProfileOptions(
  kv: Readonly<Record<string, string>>,
  env: Readonly<Record<string, number>>,
): ChamferProfileSpec {
  const hasD = kv.d !== undefined || kv.distance !== undefined;
  const hasD1 = kv.d1 !== undefined;
  const hasD2 = kv.d2 !== undefined;
  const hasAngle = kv.angle !== undefined;
  if (hasD && hasD1) {
    throw new Error('chamfer cannot combine d= with d1= (use d=, d= d2=, d= angle=, or d1= d2=)');
  }
  if (hasAngle && (hasD1 || hasD2)) {
    throw new Error('chamfer cannot combine angle= with d1=/d2= (use d=<mm> angle=<deg>)');
  }
  if (hasD1 && !hasD2) {
    throw new Error('chamfer asymmetric 2-distance requires both d1=<mm> and d2=<mm> (or d=<mm> d2=<mm>)');
  }
  if (hasD2 && !hasD && !hasD1) {
    throw new Error('chamfer asymmetric 2-distance requires d=<mm> and d2=<mm> (or d1=<mm> and d2=<mm>)');
  }
  if (kv.along !== undefined && kv.flip !== undefined) {
    throw new Error('chamfer cannot combine along= with flip=');
  }
  let distance: number;
  let distance2: number | undefined;
  if (hasD1 && hasD2) {
    distance = evalLengthExpr(kv.d1, env, 'chamfer d1');
    distance2 = evalLengthExpr(kv.d2, env, 'chamfer d2');
    if (!Number.isFinite(distance) || distance <= 0) throw new Error('chamfer requires positive d1');
    if (!Number.isFinite(distance2) || distance2 <= 0) throw new Error('chamfer requires positive d2');
  } else if (hasD && hasD2) {
    distance = evalLengthExpr(kv.d ?? kv.distance ?? '', env, 'chamfer d');
    distance2 = evalLengthExpr(kv.d2, env, 'chamfer d2');
    if (!Number.isFinite(distance) || distance <= 0) throw new Error('chamfer requires positive d');
    if (!Number.isFinite(distance2) || distance2 <= 0) throw new Error('chamfer requires positive d2');
  } else {
    distance = evalLengthExpr(kv.d ?? kv.distance ?? '', env, 'chamfer d');
    if (!Number.isFinite(distance) || distance <= 0) throw new Error('chamfer requires positive d');
  }
  let angle: number | undefined;
  if (hasAngle) {
    angle = evalAngleExpr(kv.angle, env, 'chamfer angle');
    if (!Number.isFinite(angle) || angle <= 0 || angle >= 90) {
      throw new Error('chamfer angle must be strictly between 0 and 90 degrees');
    }
  }
  let flip: boolean | undefined;
  if (kv.flip !== undefined) {
    const rawFlip = kv.flip.replace(/^["']|["']$/g, '').trim().toLowerCase();
    if (rawFlip === 'true') flip = true;
    else if (rawFlip === 'false') flip = false;
    else throw new Error(`Invalid boolean "${kv.flip}" for chamfer flip (expected true | false)`);
  }
  const along = kv.along !== undefined ? (parseQuotedString(kv.along) ?? kv.along).trim() : undefined;
  if (along !== undefined && !along) throw new Error('chamfer along= requires a face name');
  return {
    distance,
    ...(distance2 !== undefined ? { distance2 } : {}),
    ...(angle !== undefined ? { angle } : {}),
    ...(flip !== undefined ? { flip } : {}),
    ...(along !== undefined ? { along } : {}),
  };
}

/**
 * Resolves `chamfer ... along=<face>` into per-edge `flip` batches matching kernel
 * `chamferLegs` lexicographic face ordering so `d1`/`d` always measures along `<face>`.
 */
export function resolveChamferAlongBatches(
  profile: ChamferProfileSpec,
  edges: readonly string[],
  targetId: string,
  body: SliceBody,
  localBodies: ReadonlyMap<string, BodyRecord>,
  ctx: SliceEvaluatorContext,
  scope: GeometryScopeSpec,
): readonly { readonly edges: string[]; readonly flip: boolean | undefined }[] {
  if (!profile.along) return [{ edges: [...edges], flip: profile.flip }];
  const matcher = buildFaceMatcherForToken(profile.along, body, localBodies, ctx, scope);
  if (!matcher) {
    const hint = formatFaceNotFoundHint(body, undefined, profile.along);
    throw new Error(`chamfer could not find face "${profile.along}" on "${targetId}"${hint}`);
  }
  const isAsymmetric = profile.distance2 !== undefined || profile.angle !== undefined;
  if (!isAsymmetric) return [{ edges: [...edges], flip: undefined }];

  const edgeByCanon = new Map<string, DisplayEdge>();
  for (const e of body.mesh.edges ?? []) {
    if (e.names?.[0]) edgeByCanon.set(canonicalEdgeKey(e.names[0]), e);
  }
  const classifyWith = (fn: (f: string) => boolean) => {
    const flipFalse: string[] = [];
    const flipTrue: string[] = [];
    const untouched: string[] = [];
    for (const ek of edges) {
      const disp = edgeByCanon.get(canonicalEdgeKey(ek));
      const pair = disp
        ? getEdgeFaceAtoms(disp, body.mesh)
        : (ek.includes('|') ? (ek.split('|').slice(0, 2) as [string, string]) : null);
      if (!pair) { untouched.push(ek); continue; }
      const m0 = fn(pair[0]);
      const m1 = fn(pair[1]);
      if (m0 === m1) { untouched.push(ek); continue; }
      const naturalFirstIs0 = baseFaceName(pair[0]) <= baseFaceName(pair[1]);
      const needFlip = m0 ? !naturalFirstIs0 : naturalFirstIs0;
      if (needFlip) flipTrue.push(ek);
      else flipFalse.push(ek);
    }
    return { flipFalse, flipTrue, untouched };
  };

  let res = classifyWith(matcher.matchesFace);
  if (res.flipFalse.length === 0 && res.flipTrue.length === 0 && matcher.fallbackRelaxed) {
    res = classifyWith(matcher.fallbackRelaxed);
  }
  if (res.flipFalse.length === 0 && res.flipTrue.length === 0) {
    throw new Error(`chamfer along="${profile.along}" is not adjacent to any of the selected edges on "${targetId}"`);
  }
  if (res.flipTrue.length === 0) return [{ edges: [...edges], flip: false }];
  if (res.flipFalse.length === 0) return [{ edges: [...edges], flip: true }];
  return [
    { edges: [...res.flipFalse, ...res.untouched], flip: false },
    { edges: [...res.flipTrue], flip: true },
  ];
}

export function buildChamferNode(
  parentNodeIdx: number,
  parentSide: Side,
  edges: string[],
  profile: ChamferProfileSpec,
  flipOverride?: boolean,
): ModelNode {
  const flip = flipOverride ?? profile.flip;
  return {
    kind: 'chamfer',
    parent: { node: parentNodeIdx, side: parentSide },
    edges,
    distance: profile.distance,
    ...(profile.distance2 !== undefined ? { distance2: profile.distance2 } : {}),
    ...(profile.angle !== undefined ? { angle: profile.angle } : {}),
    ...(flip ? { flip: true } : {}),
  };
}
