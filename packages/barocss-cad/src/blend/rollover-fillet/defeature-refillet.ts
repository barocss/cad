import {
  type Brep,
  type BrepCheckReport,
  type BrepEdge,
  type BrepFace,
  forEachFaceCoedge,
  checkBrepStrict,
  brepEdgeMaps,
} from '../../brep/brep-core.js';
import { appendToMapArray, addToMapSet, indexById } from '../../core/kernel-ssot-utils.js';
import { classifyClosedSolidShells } from '../../brep/solid-shell-classify.js';
import { curveDomain, evaluateCurve, curveMidpoint } from '../../core/math.js';
import type { Point } from '../../types.js';
import { finishBrepEdges } from '../edge-finish.js';
import { deleteFacesAndHeal } from '../../brep/direct-heal.js';
import { rolloverSafeVolume, canonicalFacePairKey } from './topology.js';

/**
 * Verify that `body` represents a single valid closed solid regardless of `body.shells` array order
 * using the Layer 2 SSOT `classifyClosedSolidShells`.
 */
export function hasValidClosedSolidShells(body: Brep): boolean {
  return classifyClosedSolidShells(body).valid;
}

export function validateFilletSolid(candidate: Brep, expectedBodies: number): { readonly ok: boolean; readonly check: BrepCheckReport; readonly volume: number } {
  const check = checkBrepStrict(candidate);
  if (!check.valid || candidate.bodies.length !== expectedBodies || candidate.shells.length < 1 || !candidate.shells.every(s => s.closed)) {
    return { ok: false, check, volume: 0 };
  }
  if (expectedBodies === 1 && !hasValidClosedSolidShells(candidate)) {
    return { ok: false, check, volume: 0 };
  }
  const volume = rolloverSafeVolume(candidate);
  return { ok: volume > 1e-12, check, volume };
}

export function resolveWaveEdgesOnBody(current: Brep, wantedNames: readonly string[]): string[] {
  const exactSet = new Set<string>();
  const wantedPairKeys = new Set<string>();
  for (let i = 0; i < wantedNames.length; i++) {
    exactSet.add(wantedNames[i]);
    wantedPairKeys.add(canonicalFacePairKey(wantedNames[i]));
  }
  const matched: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < current.edges.length; i++) {
    const e = current.edges[i];
    const name = e.name ?? e.id;
    if (exactSet.has(name) || wantedPairKeys.has(canonicalFacePairKey(name))) {
      if (!seen.has(name)) {
        seen.add(name);
        matched.push(name);
      }
    }
  }
  return matched;
}

export function baseFaceNameOf(name: string): string {
  const hash = name.indexOf('#');
  return hash >= 0 ? name.slice(0, hash) : name;
}

export function edgeMidpointOf(e: BrepEdge): Point {
  return curveMidpoint(e.curve);
}

export function tryConsumeNarrowFacesAndRefillet(
  body: Brep,
  consumedFaceNames: readonly string[],
  selectedEdgeNames: readonly string[],
  radiusMM: number,
  allowOverflow: boolean,
  opId: string,
): { readonly brep: Brep; readonly appliedEdges: readonly string[]; readonly check: BrepCheckReport; readonly volume: number } | null {
  if (consumedFaceNames.length === 0) return null;
  const beforeEdgeNames = new Set<string>();
  for (let i = 0; i < body.edges.length; i++) {
    beforeEdgeNames.add(body.edges[i].name ?? body.edges[i].id);
  }

  // Record support face base names adjacent to consumed faces and the 3D bounding box of consumed faces / selected edges
  // so we never blindly fillet unrelated newly-named edges after deleteFacesAndHeal (#492).
  const consumedSet = new Set(consumedFaceNames);
  const consumedBaseSet = new Set(consumedFaceNames.map(baseFaceNameOf));
  const faceById = indexById(body.faces);
  const { loops: loopById, coedges: coById, edges: edgeById } = brepEdgeMaps(body);
  const edgeFacesMap = new Map<string, BrepFace[]>();
  for (const co of body.coedges) {
    const lp = loopById.get(co.loop), f = lp ? faceById.get(lp.face) : undefined;
    if (f && !edgeFacesMap.get(co.edge)?.includes(f)) appendToMapArray(edgeFacesMap, co.edge, f);
  }

  const supportFaceBases = new Set<string>();
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const includePt = (p: Point): void => {
    if (p[0] < minX) minX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[2] < minZ) minZ = p[2];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] > maxY) maxY = p[1];
    if (p[2] > maxZ) maxZ = p[2];
  };

  for (const f of body.faces) {
    const fname = f.name ?? f.id;
    if (!consumedSet.has(fname) && !consumedBaseSet.has(baseFaceNameOf(fname))) continue;
    forEachFaceCoedge(f, loopById, coById, co => { const ed = edgeById.get(co.edge);
        if (ed) {
          const [t0, t1] = curveDomain(ed.curve);
          includePt(evaluateCurve(ed.curve, t0));
          includePt(evaluateCurve(ed.curve, 0.5 * (t0 + t1)));
          includePt(evaluateCurve(ed.curve, t1));
        }
        const adjFaces = edgeFacesMap.get(co.edge) ?? [];
        for (const af of adjFaces) {
          const aname = af.name ?? af.id;
          if (!consumedSet.has(aname) && !consumedBaseSet.has(baseFaceNameOf(aname))) {
            supportFaceBases.add(baseFaceNameOf(aname));
          }
        } });
  }
  const selectedSet = new Set(selectedEdgeNames);
  const selectedSupportBases = new Set<string>();
  for (const e of body.edges) {
    const ename = e.name ?? e.id;
    if (!selectedSet.has(ename)) continue;
    const [t0, t1] = curveDomain(e.curve);
    includePt(evaluateCurve(e.curve, t0));
    includePt(evaluateCurve(e.curve, 0.5 * (t0 + t1)));
    includePt(evaluateCurve(e.curve, t1));
    const adjFaces = edgeFacesMap.get(e.id) ?? [];
    for (const af of adjFaces) {
      const aname = af.name ?? af.id;
      if (!consumedSet.has(aname) && !consumedBaseSet.has(baseFaceNameOf(aname))) {
        selectedSupportBases.add(baseFaceNameOf(aname));
      }
    }
  }

  // Use the transverse cross-section extent (not the long edge length) for tight proximity bounding.
  const dims = Number.isFinite(minX)
    ? [maxX - minX, maxY - minY, maxZ - minZ].sort((a, b) => a - b)
    : [2, 2, 10];
  const proxMargin = Math.max(dims[1] * 2, radiusMM * 1.5, 2.0);

  let healedBrep: Brep;
  try {
    const res = deleteFacesAndHeal(body, consumedFaceNames, { id: `${opId}_consume`, expandCoaxial: false });
    healedBrep = res.brep;
  } catch {
    return null;
  }

  // Map each edge of `healedBrep` to its incident face base names for support face-pair verification.
  const hFaceById = indexById(healedBrep.faces);
  const hLoopById = indexById(healedBrep.loops);
  const hEdgeFaces = new Map<string, Set<string>>();
  for (const co of healedBrep.coedges) {
    const lp = hLoopById.get(co.loop), f = lp ? hFaceById.get(lp.face) : undefined;
    if (f) addToMapSet(hEdgeFaces, co.edge, baseFaceNameOf(f.name ?? f.id));
  }

  const newEdges: string[] = [];
  for (let i = 0; i < healedBrep.edges.length; i++) {
    const e = healedBrep.edges[i];
    const name = e.name ?? e.id;
    if (beforeEdgeNames.has(name)) continue;

    // Require support face-pair membership, selected-edge support anchor, AND tight geometric proximity.
    const incBases = hEdgeFaces.get(e.id);
    if (supportFaceBases.size >= 2 && incBases && incBases.size >= 2) {
      let allInSupport = true;
      for (const b of incBases) {
        if (!supportFaceBases.has(b)) { allInSupport = false; break; }
      }
      if (!allInSupport) continue;
      if (selectedSupportBases.size > 0) {
        let touchesSelectedSupport = false;
        for (const b of incBases) {
          if (selectedSupportBases.has(b)) { touchesSelectedSupport = true; break; }
        }
        if (!touchesSelectedSupport) continue;
      }
    }
    if (Number.isFinite(minX)) {
      const mid = edgeMidpointOf(e);
      if (
        mid[0] < minX - proxMargin || mid[0] > maxX + proxMargin
        || mid[1] < minY - proxMargin || mid[1] > maxY + proxMargin
        || mid[2] < minZ - proxMargin || mid[2] > maxZ + proxMargin
      ) {
        continue;
      }
    }
    newEdges.push(name);
  }
  if (newEdges.length === 0) return null;
  try {
    const refilleted = finishBrepEdges(healedBrep, newEdges, radiusMM, 'fillet', opId, {
      overflow: allowOverflow ? 'auto' : 'none',
      rollOver: allowOverflow,
      keepTopEdge: allowOverflow,
    });
    const val = validateFilletSolid(refilleted, body.bodies.length);
    if (!val.ok) return null;
    return { brep: refilleted, appliedEdges: newEdges, check: val.check, volume: val.volume };
  } catch {
    return null;
  }
}

/**
 * Pillar 1 + Pillar 2 unified entry point:
 * Executes post-boolean intersection-edge chain healing and automatic roll-over / overflow
 * filleting with deterministic fallback strategies (direct -> smooth-overflow / cliff-rollover ->
 * narrow-face consumption & re-fillet -> chained multi-wave execution) and strict manifold proof.
 */
