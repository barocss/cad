import { dist, dot, sub, unit } from '../core/vec3.js';
import { curveDomain, evaluateCurve, evaluateSurface, surfaceDomain } from '../core/math.js';
import type { KernelDiagnostic } from '../core/barocss-error.js';
import type { Point } from '../types.js';
import { readFaceGeometry } from './analytic-surface.js';
import type { Brep, BrepEdge } from './brep-core.js';

export type BrokenReferenceEntityKind = 'face' | 'edge';

export interface BrokenReferenceExpectedHint {
  readonly kind?: string;
  readonly at?: readonly [number, number, number];
  readonly dir?: readonly [number, number, number] | null;
  readonly radius?: number;
}

export interface BrokenReferenceCandidate {
  readonly id: string;
  readonly entityId: string;
  readonly name?: string;
  readonly score: number;
  readonly centroid: Point;
  readonly normal: Point | null;
  readonly bounds: { readonly min: Point; readonly max: Point };
}

export interface BrokenReferenceContext {
  readonly missingTargetId: string;
  readonly expectedKind: BrokenReferenceEntityKind;
  readonly featureKind?: string;
  readonly driftedFrom?: BrokenReferenceExpectedHint;
  readonly currentResolved?: {
    readonly id: string;
    readonly centroid: Point;
    readonly normal: Point | null;
    readonly bounds: { readonly min: Point; readonly max: Point };
  };
  readonly candidates: readonly BrokenReferenceCandidate[];
}

export interface BuildBrokenReferenceDiagnosticOptions {
  readonly expected?: BrokenReferenceExpectedHint;
  readonly diagnosticCode?: 'TNP_BROKEN_REFERENCE' | 'REFERENCE_MOVED';
  readonly featureKind?: string;
  readonly maxCandidates?: number;
  readonly excludeId?: string;
}

const mkBox = () => ({ min: [Infinity, Infinity, Infinity] as Point, max: [-Infinity, -Infinity, -Infinity] as Point });
const addPt = (b: { min: Point; max: Point }, p: Point) => {
  for (let k = 0; k < 3; k++) {
    if (p[k] < b.min[k]) (b.min as number[])[k] = p[k];
    if (p[k] > b.max[k]) (b.max as number[])[k] = p[k];
  }
};
const finBox = (b: { min: Point; max: Point }) => (Number.isFinite(b.min[0]) ? b : { min: [0, 0, 0] as Point, max: [0, 0, 0] as Point });
const uVec = (v: readonly number[]): Point | null => {
  const l = Math.hypot(v[0], v[1], v[2]);
  return Number.isFinite(l) && l > 1e-12 ? unit(v as Point) : null;
};

export function buildBrokenReferenceDiagnostic(
  brep: Brep,
  expectedKind: BrokenReferenceEntityKind,
  missingTargetId: string,
  options: BuildBrokenReferenceDiagnosticOptions = {},
): KernelDiagnostic {
  const bBox = mkBox();
  for (const v of brep.vertices) addPt(bBox, v.point);
  const diagMM = Math.max(dist(finBox(bBox).min, finBox(bBox).max), 1);
  const safeMissingId = typeof missingTargetId === 'string' ? missingTargetId : String(missingTargetId ?? '');
  const exp = options.expected;
  const hasValidAt = Array.isArray(exp?.at) && exp.at.length === 3 && exp.at.every(c => typeof c === 'number' && Number.isFinite(c));
  const targetAt: Point | null = hasValidAt ? [exp!.at![0], exp!.at![1], exp!.at![2]] : null;
  let currentResolved: BrokenReferenceContext['currentResolved'];
  const mBase = safeMissingId.replace(/#\d+$/g, ''), mp = mBase.split('|');

  const raw: { id: string; entityId: string; name?: string; centroid: Point; normal: Point | null; bounds: { min: Point; max: Point }; geomKind: string; radius?: number }[] = [];
  if (expectedKind === 'edge') {
    const groups = new Map<string, BrepEdge[]>();
    for (const e of brep.edges) { const k = e.name ?? e.id; groups.set(k, [...(groups.get(k) ?? []), e]); }
    for (const [id, list] of groups) {
      const box = mkBox(), ends: Point[] = [];
      let straight = true, mx = 0, my = 0, mz = 0;
      for (const e of list) {
        if (e.curve.degree !== 1 || e.curve.controlPoints.length !== 2) straight = false;
        const [t0, t1] = curveDomain(e.curve);
        const p0 = evaluateCurve(e.curve, t0), pm = evaluateCurve(e.curve, 0.5 * (t0 + t1)), p1 = evaluateCurve(e.curve, t1);
        ends.push(p0, p1); addPt(box, p0); addPt(box, pm); addPt(box, p1);
        mx += pm[0]; my += pm[1]; mz += pm[2];
      }
      let centroid: Point = [mx / list.length, my / list.length, mz / list.length], normal: Point | null = null;
      if (straight && ends.length >= 2) {
        let best = -1, a = ends[0], b = ends[1];
        for (let i = 0; i < ends.length; i++) for (let j = i + 1; j < ends.length; j++) {
          const d = dist(ends[i], ends[j]);
          if (d > best) { best = d; a = ends[i]; b = ends[j]; }
        }
        centroid = [0.5 * (a[0] + b[0]), 0.5 * (a[1] + b[1]), 0.5 * (a[2] + b[2])];
        normal = uVec(sub(b, a));
      }
      raw.push({ id, entityId: list[0].id, name: list[0].name, centroid, normal, bounds: finBox(box), geomKind: straight ? 'line' : 'curve' });
    }
  } else {
    const loops = new Map(brep.loops.map(l => [l.id, l])), coedges = new Map(brep.coedges.map(c => [c.id, c])), edges = new Map(brep.edges.map(e => [e.id, e]));
    const seen = new Set<string>();
    for (const f of brep.faces) {
      const id = f.name ?? f.id;
      if (seen.has(id)) continue;
      seen.add(id);
      const box = mkBox(), ringPts: Point[] = [];
      for (let li = 0; li < f.loops.length; li++) {
        for (const cid of loops.get(f.loops[li])?.coedges ?? []) {
          const ce = coedges.get(cid), ed = ce ? edges.get(ce.edge) : undefined;
          if (!ce || !ed) continue;
          const [t0, t1] = curveDomain(ed.curve);
          const p0 = evaluateCurve(ed.curve, ce.sense === 'forward' ? t0 : t1);
          addPt(box, p0); addPt(box, evaluateCurve(ed.curve, 0.5 * (t0 + t1)));
          if (li === 0) ringPts.push(p0);
        }
      }
      let centroid: Point = [0, 0, 0];
      if (f.surface.kind === 'facets') {
        const P = f.surface.positions, n = Math.floor(P.length / 3);
        if (n > 0) {
          let sx = 0, sy = 0, sz = 0;
          for (let i = 0; i < n; i++) { const p: Point = [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]; addPt(box, p); sx += p[0]; sy += p[1]; sz += p[2]; }
          centroid = [sx / n, sy / n, sz / n];
        }
      } else {
        const dom = surfaceDomain(f.surface);
        centroid = evaluateSurface(f.surface, 0.5 * (dom.u[0] + dom.u[1]), 0.5 * (dom.v[0] + dom.v[1]));
        addPt(box, centroid);
      }
      let normal: Point | null = null, radius: number | undefined, plane = false;
      const ad = f.analytic;
      if (ad?.kind === 'plane') { plane = true; normal = ad.normal; }
      else if (ad?.kind === 'cylinder' || ad?.kind === 'cone') { radius = ad.radius; normal = uVec(ad.axis); }
      else if (ad?.kind === 'sphere') { radius = ad.radius; normal = uVec(sub(centroid, ad.center)); }
      else if (ad?.kind === 'torus') { radius = ad.minorRadius; normal = uVec(ad.axis); }
      else {
        try {
          const g = readFaceGeometry(f, 1);
          if (g.kind === 'plane') { plane = true; normal = g.n; }
          else if (g.kind === 'cylinder') { radius = g.r; normal = uVec(g.a); }
        } catch { /* freeform */ }
      }
      if (plane && ringPts.length >= 3) {
        let sx = 0, sy = 0, sz = 0;
        for (const p of ringPts) { sx += p[0]; sy += p[1]; sz += p[2]; }
        centroid = [sx / ringPts.length, sy / ringPts.length, sz / ringPts.length];
      }
      raw.push({ id, entityId: f.id, name: f.name, centroid, normal, bounds: finBox(box), geomKind: plane ? 'plane' : 'curved', ...(radius !== undefined ? { radius } : {}) });
    }
  }

  const scored: { cand: BrokenReferenceCandidate; d: number }[] = [];
  for (const r of raw) {
    if (options.excludeId && r.id === options.excludeId) {
      currentResolved = { id: r.id, centroid: r.centroid, normal: r.normal, bounds: r.bounds };
      continue;
    }
    const cBase = r.id.replace(/#\d+$/g, ''), cp = cBase.split('|');
    const sh = mp.filter(x => cp.includes(x)).length;
    const nameSim = mBase === cBase ? 0.92 : sh > 0 ? 0.55 + 0.25 * (sh / Math.max(mp.length, cp.length)) : mBase.split('.')[0] === cBase.split('.')[0] ? 0.35 : 0.15;
    let score = +nameSim.toFixed(6);
    if (targetAt) {
      const posSim = Math.exp(-dist(r.centroid, targetAt) / Math.max(0.35 * diagMM, 1e-3));
      const u = exp?.dir ? uVec(exp.dir) : null;
      const dirSim = u && r.normal ? (expectedKind === 'edge' ? Math.min(1, Math.abs(dot(u, r.normal))) : Math.max(0, Math.min(1, 0.5 * (dot(u, r.normal) + 1)))) : (!exp?.dir && !r.normal ? 1 : 0.6);
      const kindSim = exp?.kind ? (exp.kind === r.geomKind ? 1 : 0.15) : 0.8;
      const radSim = exp?.radius !== undefined && r.radius !== undefined ? Math.min(exp.radius, r.radius) / Math.max(exp.radius, r.radius, 1e-9) : (exp?.radius !== undefined || r.radius !== undefined ? 0.3 : 1);
      score = +Math.max(0, Math.min(1, 0.9 * (0.42 * posSim + 0.3 * dirSim + 0.18 * kindSim + 0.1 * radSim) + 0.1 * nameSim)).toFixed(6);
    }
    scored.push({
      cand: { id: r.id, entityId: r.entityId, ...(r.name !== undefined ? { name: r.name } : {}), score, centroid: r.centroid, normal: r.normal, bounds: r.bounds },
      d: targetAt ? dist(r.centroid, targetAt) : 0,
    });
  }
  scored.sort((a, b) => b.cand.score - a.cand.score || a.d - b.d || a.cand.id.localeCompare(b.cand.id));
  const candidates = scored.slice(0, options.maxCandidates ?? 5).map(x => x.cand), top = candidates[0];
  const code = options.diagnosticCode ?? 'TNP_BROKEN_REFERENCE';
  const loc = targetAt ?? currentResolved?.centroid ?? top?.centroid;
  return {
    diagnosticCode: code,
    entityIds: [safeTargetId, ...candidates.slice(0, 3).map(c => c.id).filter(id => id !== safeTargetId)],
    measured: top ? top.score : 0,
    limit: 0.72,
    unit: 'ratio',
    ...(loc ? { location: [loc[0], loc[1], loc[2]] } : {}),
    recoveryHint: top ? `${expectedKind} '${safeTargetId}' -> '${top.id}'` : safeTargetId,
    context: {
      brokenReference: {
        missingTargetId: safeTargetId,
        expectedKind,
        ...(options.featureKind ? { featureKind: options.featureKind } : {}),
        ...(exp ? { driftedFrom: exp } : {}),
        ...(currentResolved ? { currentResolved } : {}),
        candidates,
      },
    },
  };
}
