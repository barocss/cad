// B-rep topology and geometry validator (checkBrep / assertValidBrep).
import { faceBoundaryContradiction } from './brep-boundary-binding-internal.js';
import { indexOpenBodyGenus, openBodyGenus } from './brep-open-genus-internal.js';
import { validateCurve, validateSurface, curveEvaluator, surfaceEvaluatorInto } from '../core/math.js';
import { CadNurbsLimits, CadNumericPolicy } from '../numeric-policy.js';
import type { Curve, FacetPatch, Point, Surface } from '../types.js';
import { cross, dist as distance, dot } from '../core/vec3.js';
import { strictGeometry } from './brep-check-geometry.js';
import {
  brepSurfaceDigest,
  curveDigest,
  edgeEndpointKey,
  faceWindingKey,
  getCachedEdgeEndpointGap,
  getCachedPcurveGap,
  hasCachedFaceWinding,
  pcurveDigest,
  pcurveSampleKey,
  setCachedEdgeEndpointGap,
  setCachedFaceWinding,
  setCachedPcurveGap,
} from './brep-check-cache.js';
import { facetPatchProblem, facetVectorArea } from '../mesh/facet-patch.js';
import { validateAnalyticDescriptor } from './analytic-descriptor.js';
import { validateLineageTable } from './brep-lineage.js';
import type { ToleranceGrowthRecord } from '../exact-proof/certified-predicates.js';
import {
  BrepError,
  _bcP0,
  bilinearPlaneNormal,
  index,
  loopVectorAreaWith,
  loopWindsInDomain,
  planarSurface,
  surfaceNormalAtCentreWith,
  wrapsWithoutPolesWith,
  type Brep,
  type BrepBodyTopology,
  type BrepCheckReport,
  type BrepCoedge,
  type BrepLoop,
} from './brep-types-internal.js';

/**
 * Checks topology (references, loop cycles, twins, manifold edges and vertex links, Euler–Poincaré)
 * and geometry (edge ends on their vertices, pcurves on their surfaces) within entity tolerances.
 * `strict` adds the L0 geometric checks (brep-check-geometry.ts): edges on their faces' surfaces, loops
 * not crossing in a face's parameters, no sliver faces, tolerances under a cap of the model's size.
 */
const MAX_COORD_ABS = CadNumericPolicy.geometryCoordinateAbs;

function isValidFastCurveId(id: string): boolean {
  if (typeof id !== 'string' || id.length === 0) return false;
  const c0 = id.charCodeAt(0);
  if (!((c0 >= 65 && c0 <= 90) || (c0 >= 97 && c0 <= 122) || c0 === 95)) return false;
  for (let i = 1; i < id.length; i++) {
    const ch = id.charCodeAt(i);
    if (!((ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122) || (ch >= 48 && ch <= 57) || ch === 95 || ch === 45)) return false;
  }
  return true;
}

function isValidFastPoint(p: Point): boolean {
  return Array.isArray(p) && p.length === 3
    && Number.isFinite(p[0]) && Math.abs(p[0]) <= MAX_COORD_ABS
    && Number.isFinite(p[1]) && Math.abs(p[1]) <= MAX_COORD_ABS
    && Number.isFinite(p[2]) && Math.abs(p[2]) <= MAX_COORD_ABS;
}

function assertValidBrepForCheck(brep: Brep): void {
  if (
    !brep
    || typeof brep !== 'object'
    || !Array.isArray(brep.bodies)
    || !Array.isArray(brep.shells)
    || !Array.isArray(brep.faces)
    || !Array.isArray(brep.loops)
    || !Array.isArray(brep.coedges)
    || !Array.isArray(brep.edges)
    || !Array.isArray(brep.vertices)
  ) {
    throw new BrepError('INPUT', 'checkBrep: expected a valid B-rep object');
  }
}

export function checkBrep(brep: Brep, options: { readonly pcurveSamples?: number; readonly strict?: boolean; readonly requireGrowthReasonAboveMM?: number; readonly allowNonManifold?: boolean; readonly allowEmpty?: boolean } = {}): BrepCheckReport {
  assertValidBrepForCheck(brep);
  const issues: string[] = [], add = (kind: string, detail: string) => { if (issues.length < 32) issues.push(`${kind}: ${detail}`); };
  const bodies = index(brep.bodies, 'body', issues), shells = index(brep.shells, 'shell', issues), faces = index(brep.faces, 'face', issues);
  const loops = index(brep.loops, 'loop', issues), coedges = index(brep.coedges, 'coedge', issues), edges = index(brep.edges, 'edge', issues), vertices = index(brep.vertices, 'vertex', issues);
  const need = <T>(map: Map<string, T>, id: string | null, what: string): T | undefined => { const v = id === null ? undefined : map.get(id); if (!v) add('reference', `${what} → missing ${id}`); return v; };
  let maximumVertexGap = 0, maximumPcurveGap = 0;

  // #8: Validate per-entity recorded tolerance growth entries whenever present, and enforce recorded reasons above threshold if requested.
  const checkEntityToleranceGrowth = (kind: 'vertex' | 'edge', id: string, tol: number, growth?: readonly ToleranceGrowthRecord[]) => {
    if (!Number.isFinite(tol) || tol <= 0) { add('geometry', `${kind} ${id} has non-positive tolerance ${tol}`); return; }
    let maxRecorded = 0;
    if (growth !== undefined) {
      for (let gi = 0; gi < growth.length; gi++) {
        const rec = growth[gi];
        if (!rec.reason || rec.reason.trim().length === 0) add('geometry', `${kind} ${id} tolerance growth #${gi} is missing a recorded reason`);
        if (!Number.isFinite(rec.previousTolMM) || rec.previousTolMM < 0 || !Number.isFinite(rec.newTolMM) || rec.newTolMM < rec.previousTolMM) {
          add('geometry', `${kind} ${id} tolerance growth #${gi} is not monotonic (${rec.previousTolMM} -> ${rec.newTolMM})`);
        }
        if (rec.newTolMM > tol + 1e-15) add('geometry', `${kind} ${id} tolerance growth #${gi} (${rec.newTolMM} mm) exceeds entity tolerance (${tol} mm)`);
        if (rec.newTolMM > maxRecorded) maxRecorded = rec.newTolMM;
      }
    }
    if (options.requireGrowthReasonAboveMM !== undefined && tol > options.requireGrowthReasonAboveMM + 1e-15) {
      if (!growth || growth.length === 0 || maxRecorded + 1e-15 < tol) {
        add('geometry', `${kind} ${id} tolerance ${tol} mm exceeds ${options.requireGrowthReasonAboveMM} mm without a recorded growth reason`);
      }
    }
  };
  for (let vi = 0; vi < brep.vertices.length; vi++) {
    const v = brep.vertices[vi];
    if (v.toleranceGrowth !== undefined || options.requireGrowthReasonAboveMM !== undefined) {
      checkEntityToleranceGrowth('vertex', v.id, v.tolerance, v.toleranceGrowth);
    }
  }
  for (let ei = 0; ei < brep.edges.length; ei++) {
    const e = brep.edges[ei];
    if (e.toleranceGrowth !== undefined || options.requireGrowthReasonAboveMM !== undefined) {
      checkEntityToleranceGrowth('edge', e.id, e.tolerance, e.toleranceGrowth);
    }
  }

  // D417: exact bounded proof of an edge/surface contradiction, including faces without pcurves.
  for (const face of brep.faces) { const contradiction = faceBoundaryContradiction(brep, face); if (contradiction) add('geometry', contradiction); }
  if (brep.lineage !== undefined) { const why = validateLineageTable(brep.lineage); if (why) add('topology', `lineage: ${why}`); }

  // Persistent names, where present, are unique among faces and among edges.
  for (const list of [brep.faces, brep.edges] as const) {
    const seen = new Set<string>();
    for (const x of list) if (x.name !== undefined) { if (seen.has(x.name)) add('naming', `name ${x.name} is used twice`); seen.add(x.name); }
  }
  for (const b of brep.bodies) for (const s of b.shells) { const shell = need(shells, s, `body ${b.id}`); if (shell && shell.body !== b.id) add('reference', `shell ${s} does not point back to body ${b.id}`); }
  for (const s of brep.shells) {
    need(bodies, s.body, `shell ${s.id}`);
    for (const f of s.faces) { const face = need(faces, f, `shell ${s.id}`); if (face && face.shell !== s.id) add('reference', `face ${f} does not point back to shell ${s.id}`); }
  }
  const surfEvCache = new Map<Surface, (u: number, v: number, out: Float64Array | number[]) => void>();
  const getSurfEv = (S: Surface) => {
    let ev = surfEvCache.get(S);
    if (!ev) { ev = surfaceEvaluatorInto(S); surfEvCache.set(S, ev); }
    return ev;
  };
  const curveEvCache = new Map<Curve, (t: number) => Point>();
  const getCurveEv = (C: Curve) => {
    let ev = curveEvCache.get(C);
    if (!ev) { ev = curveEvaluator(C); curveEvCache.set(C, ev); }
    return ev;
  };
  const validSurfaces = new Set<Surface>();
  const outerLoopByFace = new Map<string, BrepLoop>(), ownedLoops = new Set<string>();
  const surfaceHashCache = new Map<Surface | FacetPatch, string>();
  const curveHashCache = new Map<Curve, string>();
  const pcurveHashCache = new Map<Curve, string>();
  const getSurfaceHash = (s: Surface | FacetPatch): string => {
    let h = surfaceHashCache.get(s);
    if (h === undefined) { h = brepSurfaceDigest(s); surfaceHashCache.set(s, h); }
    return h;
  };
  const getCurveHash = (c: Curve): string => {
    let h = curveHashCache.get(c);
    if (h === undefined) { h = curveDigest(c); curveHashCache.set(c, h); }
    return h;
  };
  const getPcurveHash = (c: Curve): string => {
    let h = pcurveHashCache.get(c);
    if (h === undefined) { h = pcurveDigest(c); pcurveHashCache.set(c, h); }
    return h;
  };
  for (let fi = 0; fi < brep.faces.length; fi++) {
    const f = brep.faces[fi];
    need(shells, f.shell, `face ${f.id}`);
    if (f.surface.kind === 'facets') { const why = facetPatchProblem(f.surface); if (why) add('geometry', `face ${f.id} facets: ${why}`); }
    else if (!validSurfaces.has(f.surface)) {
      try { validateSurface(f.surface); validSurfaces.add(f.surface); } catch (e) { add('geometry', `face ${f.id} surface: ${(e as Error).message}`); }
    }
    if (f.analytic !== undefined) { const why = validateAnalyticDescriptor(f.analytic); if (why) add('geometry', `face ${f.id} analytic: ${why}`); }
    let outerCount = 0;
    let firstOuter: BrepLoop | undefined;
    for (let li = 0; li < f.loops.length; li++) {
      const l = f.loops[li];
      const loop = need(loops, l, `face ${f.id}`);
      if (loop) {
        if (loop.kind === 'outer') { outerCount++; if (!firstOuter) firstOuter = loop; }
        if (loop.face !== f.id) add('reference', `loop ${l} does not point back to face ${f.id}`);
        else ownedLoops.add(l);
      }
    }
    if (outerCount !== 1) add('topology', `face ${f.id} needs exactly one outer loop`);
    if (firstOuter) outerLoopByFace.set(f.id, firstOuter);
  }
  for (let ei = 0; ei < brep.edges.length; ei++) {
    const e = brep.edges[ei];
    const pv0 = vertices.get(e.vertices[0]), pv1 = vertices.get(e.vertices[1]);
    // Fast path for clamped unit-weight 2-point straight edges and clamped 3-point quadratic rational arcs.
    if (pv0 && pv1) {
      const c = e.curve;
      if (c && c.kind === 'curve' && isValidFastCurveId(c.id)) {
        if (c.degree === 1 && Array.isArray(c.controlPoints) && c.controlPoints.length === 2
          && Array.isArray(c.weights) && c.weights.length === 2 && Array.isArray(c.knots) && c.knots.length === 4
          && c.weights[0] === 1 && c.weights[1] === 1
          && c.knots[0] === c.knots[1] && c.knots[2] === c.knots[3] && Number.isFinite(c.knots[0]) && Number.isFinite(c.knots[2]) && c.knots[1] < c.knots[2]) {
          const p0 = c.controlPoints[0], p1 = c.controlPoints[1];
          if (isValidFastPoint(p0) && isValidFastPoint(p1)) {
            const g0 = Math.hypot(p0[0] - pv0.point[0], p0[1] - pv0.point[1], p0[2] - pv0.point[2]);
            if (g0 > maximumVertexGap) maximumVertexGap = g0;
            if (g0 > Math.max(pv0.tolerance, e.tolerance)) add('geometry', `edge ${e.id} end is ${g0} mm from vertex ${pv0.id}`);
            const g1 = Math.hypot(p1[0] - pv1.point[0], p1[1] - pv1.point[1], p1[2] - pv1.point[2]);
            if (g1 > maximumVertexGap) maximumVertexGap = g1;
            if (g1 > Math.max(pv1.tolerance, e.tolerance)) add('geometry', `edge ${e.id} end is ${g1} mm from vertex ${pv1.id}`);
            continue;
          }
        } else if (c.degree === 2 && Array.isArray(c.controlPoints) && c.controlPoints.length === 3
          && Array.isArray(c.weights) && c.weights.length === 3 && Array.isArray(c.knots) && c.knots.length === 6
          && c.weights[0] === 1 && c.weights[2] === 1
          && Number.isFinite(c.weights[1]) && c.weights[1] >= CadNurbsLimits.minWeight && c.weights[1] <= CadNurbsLimits.maxWeight
          && c.knots[0] === c.knots[1] && c.knots[1] === c.knots[2]
          && c.knots[3] === c.knots[4] && c.knots[4] === c.knots[5]
          && Number.isFinite(c.knots[0]) && Number.isFinite(c.knots[3]) && c.knots[2] < c.knots[3]) {
          const p0 = c.controlPoints[0], p1 = c.controlPoints[1], p2 = c.controlPoints[2];
          if (isValidFastPoint(p0) && isValidFastPoint(p1) && isValidFastPoint(p2)) {
            const g0 = Math.hypot(p0[0] - pv0.point[0], p0[1] - pv0.point[1], p0[2] - pv0.point[2]);
            if (g0 > maximumVertexGap) maximumVertexGap = g0;
            if (g0 > Math.max(pv0.tolerance, e.tolerance)) add('geometry', `edge ${e.id} end is ${g0} mm from vertex ${pv0.id}`);
            const g1 = Math.hypot(p2[0] - pv1.point[0], p2[1] - pv1.point[1], p2[2] - pv1.point[2]);
            if (g1 > maximumVertexGap) maximumVertexGap = g1;
            if (g1 > Math.max(pv1.tolerance, e.tolerance)) add('geometry', `edge ${e.id} end is ${g1} mm from vertex ${pv1.id}`);
            continue;
          }
        }
      }
    }
    let eCacheKey: string | undefined;
    if (pv0 && pv1) {
      eCacheKey = edgeEndpointKey(getCurveHash(e.curve), pv0.point, pv1.point);
      const cached = getCachedEdgeEndpointGap(eCacheKey);
      if (cached !== undefined && cached.g0 <= Math.max(pv0.tolerance, e.tolerance) && cached.g1 <= Math.max(pv1.tolerance, e.tolerance)) {
        if (cached.g0 > maximumVertexGap) maximumVertexGap = cached.g0;
        if (cached.g1 > maximumVertexGap) maximumVertexGap = cached.g1;
        continue;
      }
    }
    try { validateCurve(e.curve); } catch (err) { add('geometry', `edge ${e.id} curve: ${(err as Error).message}`); continue; }
    const v0 = need(vertices, e.vertices[0], `edge ${e.id}`), v1 = need(vertices, e.vertices[1], `edge ${e.id}`);
    const cp = e.curve.controlPoints, w = e.curve.weights, last = cp.length - 1;
    const t0 = e.curve.knots[e.curve.degree], t1 = e.curve.knots[cp.length];
    let g0 = 0, g1 = 0, edgeValid = true;
    if (v0) {
      const p0 = w[0] === 1 ? cp[0] : getCurveEv(e.curve)(t0);
      g0 = distance(p0, v0.point); if (g0 > maximumVertexGap) maximumVertexGap = g0;
      if (g0 > Math.max(v0.tolerance, e.tolerance)) { add('geometry', `edge ${e.id} end is ${g0} mm from vertex ${v0.id}`); edgeValid = false; }
    } else edgeValid = false;
    if (v1) {
      const p1 = w[last] === 1 ? cp[last] : getCurveEv(e.curve)(t1);
      g1 = distance(p1, v1.point); if (g1 > maximumVertexGap) maximumVertexGap = g1;
      if (g1 > Math.max(v1.tolerance, e.tolerance)) { add('geometry', `edge ${e.id} end is ${g1} mm from vertex ${v1.id}`); edgeValid = false; }
    } else edgeValid = false;
    if (edgeValid && eCacheKey !== undefined) setCachedEdgeEndpointGap(eCacheKey, g0, g1);
  }

  // Loops: coedges form one next/prev cycle in listed order, and consecutive coedges share a vertex.
  for (let li = 0; li < brep.loops.length; li++) {
    const l = brep.loops[li];
    // Existence alone is insufficient: face consumers omit trims absent from the owner's list.
    if (need(faces, l.face, `loop ${l.id}`) && !ownedLoops.has(l.id)) add('reference', `face ${l.face} does not list its loop ${l.id}`);
    const lc = l.coedges, n = lc.length;
    if (n === 0) { add('topology', `loop ${l.id} is empty`); continue; }
    for (let i = 0; i < n; i++) {
      const c = lc[i], ce = need(coedges, c, `loop ${l.id}`), following = lc[i + 1 < n ? i + 1 : 0];
      if (!ce) continue;
      const e = edges.get(ce.edge);
      if (!e) continue;
      if (ce.loop !== l.id) add('reference', `coedge ${c} does not point back to loop ${l.id}`);
      const nextCoedge = coedges.get(following);
      if (ce.next !== following || nextCoedge?.prev !== c) add('topology', `loop ${l.id}: next/prev of ${c} disagree with the loop order`);
      if (nextCoedge) {
        const nextEdge = edges.get(nextCoedge.edge);
        if (nextEdge) {
          const ceEnd = ce.sense === 'forward' ? e.vertices[1] : e.vertices[0];
          const nextStart = nextCoedge.sense === 'forward' ? nextEdge.vertices[0] : nextEdge.vertices[1];
          if (ceEnd !== nextStart) add('topology', `loop ${l.id}: ${c} does not end where ${following} starts`);
        }
      }
    }
  }

  // Twins and manifold edges: in a closed shell every edge has exactly two coedges, mutual twins, opposite senses.
  const usesOfEdge = new Map<string, BrepCoedge[]>();
  for (let ci = 0; ci < brep.coedges.length; ci++) {
    const c = brep.coedges[ci];
    if (!need(edges, c.edge, `coedge ${c.id}`)) continue;
    need(loops, c.loop, `coedge ${c.id}`);
    let list = usesOfEdge.get(c.edge);
    if (!list) usesOfEdge.set(c.edge, list = []);
    list.push(c);
    if (c.twin !== null) {
      const t = need(coedges, c.twin, `coedge ${c.id} twin`);
      if (t && (t.twin !== c.id || t.edge !== c.edge || t.sense === c.sense)) add('topology', `coedge ${c.id} and its twin ${c.twin} are not opposite uses of one edge`);
    }
  }
  const shellOfCoedge = (c: BrepCoedge) => faces.get(loops.get(c.loop)?.face ?? '')?.shell;
  const generalBodyIds = new Set(brep.bodies.filter(b => b.kind === 'general').map(b => b.id));
  const nonManifoldAware = options.allowNonManifold === true || generalBodyIds.size > 0;
  const isGeneralCoedge = (c: BrepCoedge) => {
    if (options.allowNonManifold === true) return true;
    const sh = shells.get(shellOfCoedge(c) ?? '');
    return sh !== undefined && generalBodyIds.has(sh.body);
  };
  let nonManifoldEdgeCount = 0;
  let maxEdgeUses = 0;
  for (let ei = 0; ei < brep.edges.length; ei++) {
    const e = brep.edges[ei];
    const uses = usesOfEdge.get(e.id), len = uses ? uses.length : 0;
    if (len > maxEdgeUses) maxEdgeUses = len;
    const closed = len > 0 && shells.get(shellOfCoedge(uses![0]) ?? '')?.closed;
    if (closed) {
      const allowNM = uses!.every(isGeneralCoedge);
      if (allowNM) {
        let fwd = 0, rev = 0;
        for (let ui = 0; ui < len; ui++) { if (uses![ui].sense === 'forward') fwd++; else rev++; }
        if (len < 2 || len % 2 !== 0 || fwd !== rev) {
          add('topology', `edge ${e.id} has unbalanced ${len} uses (fwd ${fwd}, rev ${rev}) in a general closed shell`);
        } else if (len > 2) {
          nonManifoldEdgeCount++;
        }
      } else if (len !== 2) {
        add('topology', `edge ${e.id} has ${len} uses in a closed shell (needs 2)`);
      }
    }
    if (len === 0) add('topology', `edge ${e.id} is unused`);
  }

  // Vertex links: around every vertex of a closed shell, twin(next(c)) walks one single cycle (or disjoint disc cycles for general bodies).
  const endingAt = new Map<string, BrepCoedge[]>();
  for (let ci = 0; ci < brep.coedges.length; ci++) {
    const c = brep.coedges[ci], e = edges.get(c.edge);
    if (!e) continue;
    const end = c.sense === 'forward' ? e.vertices[1] : e.vertices[0];
    let list = endingAt.get(end);
    if (!list) endingAt.set(end, list = []);
    list.push(c);
  }
  const seenLink = new Set<string>();
  let multiDiscVertexCount = 0;
  let maxVertexDiscs = 0;
  for (const [v, list] of endingAt) {
    if (!shells.get(shellOfCoedge(list[0]) ?? '')?.closed) continue;
    const allowNM = list.every(isGeneralCoedge);
    if (!allowNM) {
      seenLink.clear();
      let c: BrepCoedge | undefined = list[0];
      while (c && !seenLink.has(c.id) && seenLink.size <= list.length) { seenLink.add(c.id); const out = coedges.get(c.next); c = out?.twin ? coedges.get(out.twin) : undefined; }
      if (seenLink.size !== list.length) {
        let count = 0;
        for (let i = 0; i < list.length; i++) if (seenLink.has(list[i].id)) count++;
        add('topology', `vertex ${v} is not manifold (${count} of ${list.length} incoming coedges in one cycle)`);
      }
    } else {
      // Partition incoming coedges around vertex v into disjoint closed discs via twin(next(c)).
      const listSet = new Set(list.map(c => c.id));
      const visited = new Set<string>();
      let discs = 0;
      let broken = false;
      for (let i = 0; i < list.length; i++) {
        const start = list[i];
        if (visited.has(start.id)) continue;
        let c: BrepCoedge | undefined = start;
        let steps = 0;
        const cycle = new Set<string>();
        while (c && !cycle.has(c.id) && steps <= list.length) {
          cycle.add(c.id);
          steps++;
          const out = coedges.get(c.next);
          c = out?.twin ? coedges.get(out.twin) : undefined;
        }
        if (c?.id !== start.id) {
          broken = true;
          break;
        }
        for (const cid of cycle) if (listSet.has(cid)) visited.add(cid);
        discs++;
      }
      if (broken || visited.size !== list.length) {
        add('topology', `vertex ${v} in general body does not partition into closed face discs (${visited.size} of ${list.length} incoming coedges closed)`);
      } else {
        if (discs > maxVertexDiscs) maxVertexDiscs = discs;
        if (discs > 1) multiDiscVertexCount++;
      }
    }
  }

  // Pcurves: S(pcurve(t)) lies on the edge curve at the same parameter.
  const samples = Math.max(2, options.pcurveSamples ?? 5);
  for (const c of brep.coedges) {
    if (!c.pcurve) continue;
    const edge = edges.get(c.edge), face = faces.get(loops.get(c.loop)?.face ?? '');
    if (!edge || !face || face.surface.kind === 'facets') continue;
    // A pcurve stores only native U/V. A warm lift cache ignores the dummy Z coordinate,
    // so reject malformed chart storage before looking up a physical edge/surface gap.
    if (c.pcurve.controlPoints.some(point => point?.[2] !== 0)) {
      add('geometry', `coedge ${c.id} pcurve must use z = 0 in the surface chart`);
      continue;
    }
    const t0 = edge.curve.knots[edge.curve.degree], t1 = edge.curve.knots[edge.curve.controlPoints.length];
    const p0 = c.pcurve.knots[c.pcurve.degree], p1 = c.pcurve.knots[c.pcurve.controlPoints.length];
    if (p0 !== t0 || p1 !== t1) { add('geometry', `coedge ${c.id} pcurve domain differs from its edge`); continue; }
    const S = face.surface;
    const pcKey = pcurveSampleKey(getSurfaceHash(S), c, getCurveHash(edge.curve), samples, getPcurveHash(c.pcurve));
    const cachedGap = getCachedPcurveGap(pcKey);
    if (cachedGap !== undefined && cachedGap <= edge.tolerance) {
      if (cachedGap > maximumPcurveGap) maximumPcurveGap = cachedGap;
      continue;
    }
    const edgeEv = getCurveEv(edge.curve), pcurveEv = curveEvaluator(c.pcurve);
    const surfEv = getSurfEv(S);
    const u0 = S.knotsU[S.degreeU], u1 = S.knotsU[S.controlPoints.length];
    const v0 = S.knotsV[S.degreeV], v1 = S.knotsV[S.controlPoints[0].length];
    let localMaxGap = 0, pcurveOk = true;
    // A unit-weight linear pcurve may turn at an interior knot between uniform stations.
    // On an affine chart and affine edge the lift residual is affine on each such span;
    // the endpoints bound it. This remains only an added witness for other chart/edge families.
    const polylineCorners = c.pcurve.degree === 1 && c.pcurve.controlPoints.length > 2 && c.pcurve.weights.every(w => w === 1)
      ? c.pcurve.controlPoints.length - 2 : 0;
    const uniformCount = Math.ceil(samples);
    for (let k = 0; k < uniformCount + polylineCorners; k++) {
      const t = k < uniformCount ? t0 + (t1 - t0) * k / (samples - 1) : c.pcurve.knots[2 + k - uniformCount];
      const uv = pcurveEv(t);
      if (uv[0] < u0 - 1e-9 || uv[0] > u1 + 1e-9 || uv[1] < v0 - 1e-9 || uv[1] > v1 + 1e-9) { add('geometry', `coedge ${c.id} pcurve leaves the surface domain`); pcurveOk = false; break; }
      surfEv(Math.min(u1, Math.max(u0, uv[0])), Math.min(v1, Math.max(v0, uv[1])), _bcP0);
      const ep = edgeEv(t);
      const gap = Math.hypot(_bcP0[0] - ep[0], _bcP0[1] - ep[1], _bcP0[2] - ep[2]);
      if (gap > localMaxGap) localMaxGap = gap;
      maximumPcurveGap = Math.max(maximumPcurveGap, gap);
      if (gap > edge.tolerance) { add('geometry', `coedge ${c.id} pcurve is ${gap} mm off its edge`); pcurveOk = false; break; }
    }
    if (pcurveOk && validSurfaces.has(S)) setCachedPcurveGap(pcKey, localMaxGap);
  }

  // Connectivity: the faces of a shell form one component through twin coedges.
  for (const sh of brep.shells) {
    const n = sh.faces.length;
    if (n <= 1) continue;
    const faceIdx = new Map<string, number>();
    let unique = 0;
    for (let i = 0; i < n; i++) if (!faceIdx.has(sh.faces[i])) faceIdx.set(sh.faces[i], unique++);
    if (unique <= 1) continue;
    const parent = new Int32Array(unique);
    const size = new Int32Array(unique);
    for (let i = 0; i < unique; i++) { parent[i] = i; size[i] = 1; }
    const find = (r: number): number => {
      while (parent[r] !== r) { parent[r] = parent[parent[r]]; r = parent[r]; }
      return r;
    };
    let components = unique;
    for (let fi = 0; fi < n; fi++) {
      const f = sh.faces[fi], aIdx = faceIdx.get(f)!;
      const face = faces.get(f);
      if (!face) continue;
      for (const l of face.loops) {
        const loop = loops.get(l);
        if (!loop) continue;
        for (const c of loop.coedges) {
          const co = coedges.get(c);
          if (!co || co.twin === null) continue;
          const twin = coedges.get(co.twin);
          if (!twin) continue;
          const other = loops.get(twin.loop)?.face;
          if (other === undefined) continue;
          const bIdx = faceIdx.get(other);
          if (bIdx === undefined) continue;
          let ra = find(bIdx), rb = find(aIdx);
          if (ra !== rb) {
            if (size[ra] < size[rb]) { const tmp = ra; ra = rb; rb = tmp; }
            parent[rb] = ra;
            size[ra] += size[rb];
            components--;
          }
        }
      }
    }
    if (components > 1) add('topology', `shell ${sh.id} is not connected (${components} components)`);
  }

  // Face sense: the outer loop runs counter-clockwise about the outward normal. Faces whose loop
  // encloses no net vector area (a full-turn wall between two rings) cannot be judged this way.
  for (const f of brep.faces) {
    // A facet face: its boundary's vector area (all loops, exactly along the polylines) is the triangles' vector area.
    if (f.surface.kind === 'facets') {
      const A = facetVectorArea(f.surface), B: Point = [0, 0, 0];
      for (const l of f.loops) for (const c of loops.get(l)?.coedges ?? []) {
        const ce = coedges.get(c), e = ce && edges.get(ce.edge); if (!ce || !e) continue;
        const p = ce.sense === 'forward' ? e.curve.controlPoints : e.curve.controlPoints.slice().reverse();
        for (let i = 0; i + 1 < p.length; i++) { const x = cross(p[i], p[i + 1]); B[0] += x[0] / 2; B[1] += x[1] / 2; B[2] += x[2] / 2; }
      }
      const s = f.sense === 'forward' ? 1 : -1, b = f.surface.bounds;
      let size = 1;
      for (let bi = 0; bi < b.length; bi++) {
        const ab = Math.abs(b[bi]);
        if (ab > size) size = ab;
      }
      if (Math.hypot(B[0] - s * A[0], B[1] - s * A[1], B[2] - s * A[2]) > 1e-9 * size * size * Math.max(1, f.surface.indices.length / 3) ** 0.5) add('orientation', `face ${f.id}: its boundary does not run round its facets`);
      continue;
    }
    const outer = outerLoopByFace.get(f.id);
    if (!outer) continue;
    const surf = f.surface as Surface;
    if (!validSurfaces.has(surf)) continue;
    const oc = outer.coedges;
    const isPlanar = planarSurface(surf);
    let maxTol = 0, extent = 0, validUses = true, allStraight = true;
    for (let ci = 0; ci < oc.length; ci++) {
      const ce = coedges.get(oc[ci]);
      const e = ce ? edges.get(ce.edge) : undefined;
      if (!ce || !e) { validUses = false; break; }
      if (e.tolerance > maxTol) maxTol = e.tolerance;
      if (e.curve.degree !== 1) allStraight = false;
      const pts = e.curve.controlPoints;
      for (let pi = 0; pi < pts.length; pi++) {
        const p = pts[pi];
        const ax = Math.abs(p[0]), ay = Math.abs(p[1]), az = Math.abs(p[2]);
        if (ax > extent) extent = ax;
        if (ay > extent) extent = ay;
        if (az > extent) extent = az;
      }
    }
    if (!validUses) continue;
    let wKey: string | undefined;
    if (!(isPlanar && allStraight)) {
      const reachForKey = isPlanar ? 0 : Math.max(100 * maxTol, 1e-6 * Math.max(1, extent));
      wKey = faceWindingKey(f, getSurfaceHash(surf), outer, coedges, edges, reachForKey, getCurveHash);
      if (hasCachedFaceWinding(wKey)) continue;
    }
    const uses: { readonly curve: Curve; readonly sense: 'forward' | 'reversed' }[] = [];
    for (let ci = 0; ci < oc.length; ci++) {
      const ce = coedges.get(oc[ci])!;
      uses.push({ curve: edges.get(ce.edge)!.curve, sense: ce.sense });
    }
    const area = loopVectorAreaWith(uses, curveEvCache), size = Math.hypot(area[0], area[1], area[2]);
    const normal = bilinearPlaneNormal(surf) ?? surfaceNormalAtCentreWith(surf, getSurfEv(surf));
    if (size <= 1e-6 * Math.max(1, extent) ** 2 || Math.hypot(normal[0], normal[1], normal[2]) === 0) continue;
    const disagree = dot(area, normal) * (f.sense === 'forward' ? 1 : -1) < 0;
    const reach = (disagree || !isPlanar) ? Math.max(100 * maxTol, 1e-6 * Math.max(1, extent)) : 0;
    const winds = disagree || (!isPlanar && wrapsWithoutPolesWith(surf, reach, getSurfEv(surf))) ? loopWindsInDomain(surf, uses, reach) : undefined;
    const windingMismatch = winds === undefined ? disagree : winds !== (f.sense === 'forward');
    if (windingMismatch) add('orientation', `face ${f.id} sense disagrees with its outer loop`);
    else if (wKey !== undefined) setCachedFaceWinding(wKey);
  }

  // Euler–Poincaré per body.
  let openGenusIndex: ReturnType<typeof indexOpenBodyGenus> | undefined;
  const topology: BrepBodyTopology[] = new Array(brep.bodies.length);
  for (let bi = 0; bi < brep.bodies.length; bi++) {
    const b = brep.bodies[bi];
    let F = 0, L = 0, S = 0, closed = true;
    const bodyEdges = new Set<string>(), bodyVertices = new Set<string>();
    for (let si = 0; si < b.shells.length; si++) {
      const sh = shells.get(b.shells[si]);
      if (!sh) continue;
      S++;
      if (!sh.closed) closed = false;
      for (let fi = 0; fi < sh.faces.length; fi++) {
        const f = faces.get(sh.faces[fi]);
        if (!f) continue;
        F++;
        L += f.loops.length;
        for (let li = 0; li < f.loops.length; li++) {
          const lp = loops.get(f.loops[li]);
          if (!lp) continue;
          const lc = lp.coedges;
          for (let ci = 0; ci < lc.length; ci++) {
            const ce = coedges.get(lc[ci]);
            if (!ce) continue;
            if (!bodyEdges.has(ce.edge)) {
              bodyEdges.add(ce.edge);
              const e = edges.get(ce.edge);
              if (e) { bodyVertices.add(e.vertices[0]); bodyVertices.add(e.vertices[1]); }
            }
          }
        }
      }
    }
    const V = bodyVertices.size, E = bodyEdges.size;
    const closedGenus = S - (V - E + F - (L - F)) / 2;
    if (b.kind === 'solid' && closed && !(Number.isInteger(closedGenus) && closedGenus >= 0)) add('topology', `body ${b.id} fails Euler–Poincaré (V ${V}, E ${E}, F ${F}, L ${L}, S ${S})`);
    const genus = closed ? closedGenus : openBodyGenus(b, openGenusIndex ??= indexOpenBodyGenus(brep, { shells, faces, loops, coedges, edges, vertices, usesOfEdge, endingAt }));
    topology[bi] = { body: b.id, vertices: V, edges: E, faces: F, loops: L, shells: S, genus };
  }

  let maximumEdgeSurfaceGapMM = 0;
  if (options.strict) {
    if (brep.faces.length === 0 && !options.allowEmpty) {
      add('topology', 'B-rep has no faces (empty result)');
    }
    let size = 1; for (const v of brep.vertices) for (const x of v.point) size = Math.max(size, Math.abs(x));
    maximumEdgeSurfaceGapMM = strictGeometry(brep, { loops, coedges, edges }, size, add, {
      vertices,
      issueCount: () => issues.length,
      getSurfaceHash,
      getCurveHash,
    }).maximumEdgeSurfaceGapMM;
  }

  return {
    valid: issues.length === 0, issues,
    counts: { bodies: brep.bodies.length, shells: brep.shells.length, faces: brep.faces.length, loops: brep.loops.length, coedges: brep.coedges.length, edges: brep.edges.length, vertices: brep.vertices.length },
    topology, maximumVertexGap: maximumVertexGap, maximumPcurveGap: maximumPcurveGap, maximumEdgeSurfaceGap: maximumEdgeSurfaceGapMM,
    ...(nonManifoldAware ? {
      nonManifold: {
        nonManifoldEdgeCount,
        maxEdgeUses,
        multiDiscVertexCount,
        maxVertexDiscs,
        generalBodyCount: generalBodyIds.size,
      },
    } : {}),
  };
}

/** Throws a BrepError carrying the report when the B-rep is not valid. */
export function assertValidBrep(brep: Brep): BrepCheckReport {
  const report = checkBrep(brep);
  if (!report.valid) throw new BrepError(report.issues[0].startsWith('geometry') ? 'GEOMETRY' : 'TOPOLOGY', report.issues[0], report);
  return report;
}
