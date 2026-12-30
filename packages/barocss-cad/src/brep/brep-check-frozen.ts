// Ultra-fast zero-Map manifold validation when `buildBrep` preindexed dense integer connectivity
// and `stitchWith` supplied a certified frozen scope on a closed solid (#5148).
// Kept out of `brep-check-topology.ts` so non-boolean export/projection bundles do not pay for it.
import { faceBoundaryContradiction } from './brep-boundary-binding-internal.js';
import { validateCurve, validateSurface } from '../core/math.js';
import { CadNumericPolicy } from '../numeric-policy.js';
import type { Curve, Surface } from '../types.js';
import { dot, len } from '../core/vec3.js';
import { facetPatchProblem } from '../mesh/facet-patch.js';
import { validateAnalyticDescriptor } from './analytic-descriptor.js';
import {
  bilinearPlaneNormal,
  getPreindexedBrepTopology,
  loopVectorAreaWith,
  loopWindsInDomain,
  planarSurface,
  surfaceNormalAtCentreWith,
  wrapsWithoutPolesWith,
  type BooleanCertifiedFrozenScope,
  type Brep,
  type BrepCheckReport,
} from './brep-types-internal.js';
import {
  assertValidBrepForCheck,
  checkEdgePairGap,
  isClampedFrozenCurve,
  isValidFastPoint,
  makeEvalCaches,
  type CheckBrepOptions,
} from './brep-check-topology.js';

const MAX_COORD_ABS = CadNumericPolicy.geometryCoordinateAbs;

/** Returns a certified fast-path report when all preconditions hold, or `null` to fall back to full validation. */
export function tryCheckBrepFrozenFastPath(
  brep: Brep,
  options: CheckBrepOptions,
  frozenScope: BooleanCertifiedFrozenScope,
): BrepCheckReport | null {
  assertValidBrepForCheck(brep);
  if (options.strict) return null;
  const pre = getPreindexedBrepTopology(brep);
  if (
    !pre ||
    !pre.allBackpointersAndLoopsValid ||
    options.allowNonManifold ||
    options.requireGrowthReasonAboveMM !== undefined ||
    brep.lineage !== undefined ||
    brep.bodies.length === 0 ||
    !brep.bodies.every(b => b.kind === 'solid') ||
    brep.shells.length === 0 ||
    !brep.shells.every(s => s.closed)
  ) {
    return null;
  }

  let hasCoedgePcurve = false;
  if (pre.hasCoedgePcurve !== undefined) {
    hasCoedgePcurve = pre.hasCoedgePcurve;
  } else {
    for (let ci = 0; ci < brep.coedges.length; ci++) {
      if (brep.coedges[ci].pcurve !== null) { hasCoedgePcurve = true; break; }
    }
  }
  let hasTolGrowth = false;
  if (pre.hasTolGrowthOrInvalidTol !== undefined && pre.maxVertexCoordAbs !== undefined) {
    hasTolGrowth = pre.hasTolGrowthOrInvalidTol || !(pre.maxVertexCoordAbs <= MAX_COORD_ABS);
  } else {
    for (let vi = 0; vi < brep.vertices.length && !hasTolGrowth; vi++) {
      const v = brep.vertices[vi];
      if (v.toleranceGrowth !== undefined || !Number.isFinite(v.tolerance) || v.tolerance <= 0) hasTolGrowth = true;
    }
    for (let ei = 0; ei < brep.edges.length && !hasTolGrowth; ei++) {
      const e = brep.edges[ei];
      if (e.toleranceGrowth !== undefined || !Number.isFinite(e.tolerance) || e.tolerance <= 0) hasTolGrowth = true;
    }
  }
  if (hasCoedgePcurve || hasTolGrowth) return null;

  const isCertifiedFrozenEdgeIdx = (ei: number): boolean => frozenScope.preservedEdgeOrigin[ei] >= 0;
  const fastIssues: string[] = [];
  const addFast = (kind: string, detail: string) => { if (fastIssues.length < 32) fastIssues.push(`${kind}: ${detail}`); };
  let maxVGap = frozenScope.inheritedMaxVertexGap ?? 0;
  const validSurfaces = new Set<Surface>();
  const { curveEvCache, getSurfEv, getCurveEv } = makeEvalCaches();

  // 1. Dirty-face boundary contradiction, surface validation, and analytic descriptor validation.
  const dirtyF = frozenScope.dirtyFaceIndices;
  for (let di = 0; di < dirtyF.length; di++) {
    const f = brep.faces[dirtyF[di]];
    const contradiction = faceBoundaryContradiction(brep, f);
    if (contradiction) addFast('geometry', contradiction);
    if (f.surface.kind === 'facets') {
      const why = facetPatchProblem(f.surface);
      if (why) addFast('geometry', `face ${f.id} facets: ${why}`);
    } else if (!validSurfaces.has(f.surface)) {
      try { validateSurface(f.surface); validSurfaces.add(f.surface); }
      catch (err) { addFast('geometry', `face ${f.id} surface: ${(err as Error).message}`); }
    }
    if (f.analytic !== undefined) {
      const why = validateAnalyticDescriptor(f.analytic);
      if (why) addFast('geometry', `face ${f.id} analytic: ${why}`);
    }
  }

  // 2. Edge curve validation (dirty edges) and endpoint-to-vertex gap check.
  const nE = brep.edges.length, nC = brep.coedges.length, nV = brep.vertices.length;
  const checkEdgeFull = (ei: number) => {
    const e = brep.edges[ei], pv0 = brep.vertices[pre.eV0Idx[ei]], pv1 = brep.vertices[pre.eV1Idx[ei]], c = e.curve;
    try { validateCurve(c); } catch (err) { addFast('geometry', `edge ${e.id} curve: ${(err as Error).message}`); return; }
    const cp = c.controlPoints, w = c.weights, last = cp.length - 1;
    const g = checkEdgePairGap(e, pv0, pv1, w[0] === 1 ? cp[0] : getCurveEv(c)(c.knots[c.degree]), w[last] === 1 ? cp[last] : getCurveEv(c)(c.knots[cp.length]), addFast);
    if (g > maxVGap) maxVGap = g;
  };
  if (frozenScope.distinctPointVerticesCertified) {
    for (const ei of frozenScope.dirtyEdgeIndices) checkEdgeFull(ei);
  } else {
    for (let ei = 0; ei < nE; ei++) {
      const e = brep.edges[ei], c = e.curve;
      if (isCertifiedFrozenEdgeIdx(ei) && c.kind === 'curve' && isClampedFrozenCurve(c)) {
        const p0 = c.controlPoints[0], pLast = c.controlPoints[c.controlPoints.length - 1];
        if (isValidFastPoint(p0) && isValidFastPoint(pLast)) {
          const g = checkEdgePairGap(e, brep.vertices[pre.eV0Idx[ei]], brep.vertices[pre.eV1Idx[ei]], p0, pLast, addFast);
          if (g > maxVGap) maxVGap = g;
          continue;
        }
      }
      checkEdgeFull(ei);
    }
  }

  // 3. Global 2-manifold edge uses and single-disc vertex-link cycles across 100% of the solid.
  const edgeUseCount = new Int32Array(nE);
  const vHead = new Int32Array(nV).fill(-1);
  const vDeg = new Int32Array(nV);
  const cVertNext = new Int32Array(nC).fill(-1);
  const { cEdgeIdx, cNextIdx, cTwinIdx, cFaceIdx, eV0Idx, eV1Idx } = pre;
  for (let ci = 0; ci < nC; ci++) {
    const ei = cEdgeIdx[ci];
    edgeUseCount[ei]++;
    const ti = cTwinIdx[ci];
    if (ti >= 0) {
      const c = brep.coedges[ci], t = brep.coedges[ti];
      if (cTwinIdx[ti] !== ci || cEdgeIdx[ti] !== ei || t.sense === c.sense) {
        addFast('topology', `coedge ${c.id} and its twin ${t.id} are not opposite uses of one edge`);
      }
    }
    const vi = brep.coedges[ci].sense === 'forward' ? eV1Idx[ei] : eV0Idx[ei];
    cVertNext[ci] = vHead[vi];
    vHead[vi] = ci;
    vDeg[vi]++;
  }
  for (let ei = 0; ei < nE; ei++) {
    const cnt = edgeUseCount[ei];
    if (cnt === 0) addFast('topology', `edge ${brep.edges[ei].id} is unused`);
    else if (cnt !== 2) addFast('topology', `edge ${brep.edges[ei].id} has ${cnt} uses in a closed shell (needs 2)`);
  }
  const seenStamp = new Int32Array(nC);
  let stamp = 0, activeVerts = 0;
  for (let vi = 0; vi < nV; vi++) {
    const deg = vDeg[vi];
    if (deg === 0) continue;
    activeVerts++;
    const curStamp = ++stamp;
    let walked = 0, cur = vHead[vi];
    while (cur >= 0 && seenStamp[cur] !== curStamp && walked <= deg) {
      seenStamp[cur] = curStamp;
      walked++;
      const out = cNextIdx[cur];
      cur = out >= 0 ? cTwinIdx[out] : -1;
    }
    if (walked !== deg) {
      let count = 0;
      for (let k = vHead[vi]; k >= 0; k = cVertNext[k]) if (seenStamp[k] === curStamp) count++;
      addFast('topology', `vertex ${brep.vertices[vi].id} is not manifold (${count} of ${deg} incoming coedges in one cycle)`);
    }
  }

  // 4. Shell connectivity & dirty-face outer-loop sense winding.
  if (brep.shells.length === 1 && brep.shells[0].faces.length === brep.faces.length) {
    const unique = brep.faces.length;
    if (unique > 1) {
      const parent = new Int32Array(unique);
      const size = new Int32Array(unique).fill(1);
      for (let i = 0; i < unique; i++) parent[i] = i;
      const find = (r: number): number => { while (parent[r] !== r) r = parent[r] = parent[parent[r]]; return r; };
      let components = unique;
      for (let ci = 0; ci < nC && components > 1; ci++) {
        const ti = cTwinIdx[ci];
        if (ti < 0) continue;
        const fa = cFaceIdx[ci], fb = cFaceIdx[ti];
        if (fa === fb) continue;
        let ra = find(fb), rb = find(fa);
        if (ra !== rb) {
          if (size[ra] < size[rb]) { const tmp = ra; ra = rb; rb = tmp; }
          parent[rb] = ra; size[ra] += size[rb]; components--;
        }
      }
      if (components > 1) addFast('topology', `shell ${brep.shells[0].id} is not connected (${components} components)`);
    }
    let loopBase = 0;
    let coedgeBase = 0;
    let nextDirtyPos = 0;
    for (let fi = 0; fi < brep.faces.length && nextDirtyPos < dirtyF.length; fi++) {
      const f = brep.faces[fi];
      const nFL = f.loops.length;
      if (fi !== dirtyF[nextDirtyPos]) {
        for (let li = 0; li < nFL; li++) coedgeBase += brep.loops[loopBase + li].coedges.length;
        loopBase += nFL;
        continue;
      }
      nextDirtyPos++;
      if (f.surface.kind !== 'facets' && validSurfaces.has(f.surface)) {
        let outerCoedgeStart = coedgeBase, outerCoedgeLen = 0;
        for (let li = 0; li < nFL; li++) {
          const lp = brep.loops[loopBase + li];
          if (lp.kind === 'outer') { outerCoedgeLen = lp.coedges.length; break; }
          outerCoedgeStart += lp.coedges.length;
        }
        if (outerCoedgeLen > 0) {
          const surf = f.surface as Surface;
          const isPlanar = planarSurface(surf);
          let maxTol = 0, extent = 0;
          const uses: { readonly curve: Curve; readonly sense: 'forward' | 'reversed' }[] = new Array(outerCoedgeLen);
          for (let k = 0; k < outerCoedgeLen; k++) {
            const ci = outerCoedgeStart + k;
            const ce = brep.coedges[ci];
            const e = brep.edges[cEdgeIdx[ci]];
            if (e.tolerance > maxTol) maxTol = e.tolerance;
            const pts = e.curve.controlPoints;
            for (let pi = 0; pi < pts.length; pi++) {
              const p = pts[pi];
              const ax = Math.abs(p[0]), ay = Math.abs(p[1]), az = Math.abs(p[2]);
              if (ax > extent) extent = ax;
              if (ay > extent) extent = ay;
              if (az > extent) extent = az;
            }
            uses[k] = { curve: e.curve, sense: ce.sense };
          }
          const area = loopVectorAreaWith(uses, curveEvCache), size = len(area);
          const normal = bilinearPlaneNormal(surf) ?? surfaceNormalAtCentreWith(surf, getSurfEv(surf));
          if (size > 1e-6 * Math.max(1, extent) ** 2 && len(normal) > 0) {
            const disagree = dot(area, normal) * (f.sense === 'forward' ? 1 : -1) < 0;
            const reach = (disagree || !isPlanar) ? Math.max(100 * maxTol, 1e-6 * Math.max(1, extent)) : 0;
            const winds = disagree || (!isPlanar && wrapsWithoutPolesWith(surf, reach, getSurfEv(surf)))
              ? loopWindsInDomain(surf, uses, reach)
              : undefined;
            const windingMismatch = winds === undefined ? disagree : winds !== (f.sense === 'forward');
            if (windingMismatch) addFast('orientation', `face ${f.id} sense disagrees with its outer loop`);
          }
        }
      }
      for (let li = 0; li < nFL; li++) coedgeBase += brep.loops[loopBase + li].coedges.length;
      loopBase += nFL;
    }
    if (fastIssues.length === 0 && brep.bodies.length === 1) {
      const b = brep.bodies[0];
      const S = 1, F = brep.faces.length, L = brep.loops.length, E = nE, V = activeVerts;
      const closedGenus = S - (V - E + F - (L - F)) / 2;
      if (!(Number.isInteger(closedGenus) && closedGenus >= 0)) {
        addFast('topology', `body ${b.id} fails Euler–Poincaré (V ${V}, E ${E}, F ${F}, L ${L}, S ${S})`);
      }
      return {
        valid: fastIssues.length === 0,
        issues: fastIssues,
        counts: { bodies: 1, shells: 1, faces: F, loops: L, coedges: nC, edges: E, vertices: brep.vertices.length },
        topology: [{ body: b.id, vertices: V, edges: E, faces: F, loops: L, shells: S, genus: closedGenus }],
        maximumVertexGap: maxVGap,
        maximumPcurveGap: 0,
        maximumEdgeSurfaceGap: 0,
      };
    }
  }
  return null;
}
