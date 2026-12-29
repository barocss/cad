// Multi-wave mixed-convexity vertex DAG blending, local setback stars, and descending unequal-radius phases.
import { BrepError, type Brep, brepGeometry, isForward } from '../brep/brep-core.js';
import { reportStageProgress, throwIfCancelled } from '../core/cancel.js';
import { attachOperationLineage } from '../brep/brep-lineage.js';
import { curveDomain, evaluateCurve } from '../core/math.js';
import { refuseFillet } from './fillet-section.js';
import { cross, dist, neg, unitCross } from '../core/vec3.js';
import type { Point } from '../types.js';
import {
  convexAt, isStraightCurve, normalOf, onCurve, Overflow,
  type EdgeFinishKind, type Geo, type Use,
} from './edge-finish-reach.js';
import { tryBuildLocalSetbackSolid, validateSetbackNumericOptions } from './setback-corner.js';
import { tryBuildAlternatingCornerSolid } from './alternating-vertex-corner.js';
import { refuse, validateEdgeNames, validateRadiiSchedule, contactLeavesFaceDiagnostic, vertexBlendDiagnostic, sheetNormal, type Edge, type Ends, type FinishOptions } from './edge-finish-diagnostics.js';
import { isFiniteNum, appendToMapArray, incMapCount } from '../core/kernel-ssot-utils.js';
import { makeDiagnostic } from '../core/barocss-error.js';

export type FinishBrepEdgesRunner = (
  body: Brep,
  names: readonly string[],
  size: number,
  kind: EdgeFinishKind,
  id: string,
  options?: FinishOptions,
) => Brep;

export function tryPhasedMixedOrSetbackFillet(params: {
  body: Brep;
  names: readonly string[];
  size: number;
  kind: EdgeFinishKind;
  id: string;
  options: FinishOptions;
  scaleMM: number;
  chain: Map<string, Edge>;
  perEdgeRadii: ReadonlyMap<string, number> | null;
  usesOf: Map<string, Use[]>;
  atVertex: Map<string, Edge[]>;
  ends: Ends;
  facesOf: (e: Edge) => string[];
  geom: (fid: string) => Geo;
  runFinishBrepEdges: FinishBrepEdgesRunner;
}): Brep | null {
  const { body, names, size, kind, id, options, scaleMM, chain, perEdgeRadii, usesOf, atVertex, ends, facesOf, geom, runFinishBrepEdges } = params;
  validateSetbackNumericOptions({
    ...(options.cornerBoundDeg !== undefined ? { cornerBoundDeg: options.cornerBoundDeg } : {}),
    ...(options.setbackFactor !== undefined ? { setbackFactor: options.setbackFactor } : {}),
    ...(options.edgeSetbacks !== undefined ? { edgeSetbacks: options.edgeSetbacks } : {}),
    ...(options.setback !== undefined ? { setback: options.setback } : {}),
  });
  // R10.3b (D93) + multi-wave DAG mixed-convexity vertex blending:
  // Corners where convex and concave finished edges meet (2-edge inside/step corners, 3-edge boss/L-plate corners,
  // multi-corner precedence chains, and constant-radius circular 4+ edge mixed corners) are blended in topological
  // waves so earlier passes create smooth tangent faces that later waves roll across cleanly.
  if ((kind === 'fillet' || kind === 'chamfer') && !options.phased) {
    const isPlainCircular = !options.radii && !perEdgeRadii && (!options.shape || options.shape.kind === 'circular');
    const hasCustomSetback = options.setbackFactor !== undefined || Object.keys(options.edgeSetbacks ?? {}).length > 0;
    const hasExplicitSetback = hasCustomSetback || options.corner === 'g2' || options.setback !== undefined;
    if (kind === 'fillet' && isPlainCircular && !hasExplicitSetback) {
      const alternating = tryBuildAlternatingCornerSolid(
        body,
        chain,
        size,
        id,
        { usesOf, atVertex, ends, facesOf, geom, convexAt: sides => convexAt([...sides]) },
        options.cornerSolution ?? 'hollow',
        options.reports,
      );
      if (alternating) return alternating;
    }
    const convexOf = new Map<string, boolean>(), convex = (e: Brep['edges'][number]) => {
      let c = convexOf.get(e.id);
      if (c === undefined) { const [E0] = ends(e); c = convexAt((usesOf.get(e.id) ?? []).map(u => { const n = sheetNormal(u.face, E0.x); return { n, w: unitCross(n, isForward(u) ? E0.out : neg(E0.out)) }; })); convexOf.set(e.id, c); }
      return c;
    };
    const afterOf = new Map<string, Set<string>>();
    const inDag = new Set<string>();
    const addOrder = (a: string, b: string) => {
      if (a === b) return;
      inDag.add(a);
      inDag.add(b);
      let s = afterOf.get(a);
      if (!s) afterOf.set(a, s = new Set());
      s.add(b);
    };
      let balancedMultiInfo: { count: number; where: string; pt: Point; entityIds: string[] } | null = null;
      let hasTwoEdgeMixed = false;
      const phasedCapFaceNames = new Set<string>();
      for (const [v, incident] of atVertex) {
        const here = [...new Set(incident.filter(e => chain.has(e.id)))];
        if (here.length < 2) continue;
        const pt = body.vertices.find(x => x.id === v)!.point;
        // Skip equatorial tangent pinch singularities (e.g. equal-radius Steinmetz cylinder intersections where
        // n1 || n2): rolling-ball fillets pinch to zero width before reaching the vertex and need no phased corner wave (#5441).
        const isTangentPinch = here.every(e => {
          const uses = usesOf.get(e.id) ?? [];
          if (uses.length !== 2 || uses.every(u => u.geometry.kind === 'plane')) return false;
          const n0 = normalOf(uses[0].geometry, pt), n1 = normalOf(uses[1].geometry, pt);
          return n0 !== null && n1 !== null && Math.hypot(...cross(n0, n1)) < 1e-2;
        });
        if (isTangentPinch) continue;
        const cs = here.map(convex), nConvex = cs.filter(c => c).length, nConcave = here.length - nConvex;
        if (nConvex === 0 || nConcave === 0) continue;
        const where = pt.map(x => +x.toFixed(3)).join(', ');
        if (here.length >= 3 && hasCustomSetback) {
          refuse('CAPABILITY', 'Custom setbacks are not supported at mixed convex/concave corners.', vertexBlendDiagnostic(here[0].name));
        }
        if (here.length > 3 && !isPlainCircular) {
          refuse('CAPABILITY', `[VERTEX_BLEND_UNSUPPORTED] ${here.length} finished edges meet at (${where}), the two ways round; blending more than three there is not supported yet`, makeDiagnostic('VERTEX_BLEND_UNSUPPORTED', here.map(e => e.name ?? e.id), 'Up to three rounded edges can meet at a corner. Leave one edge out and round it in a second fillet.', here.length, 3, 'count', [+pt[0].toFixed(3), +pt[1].toFixed(3), +pt[2].toFixed(3)]));
        }
        if (here.length === 3 && perEdgeRadii && (options.edgeRadii || options.radii)) {
          refuse('CAPABILITY', 'Unequal radii on a mixed convex/concave corner are unsupported.', vertexBlendDiagnostic(here[0].name));
        }
        if (!isPlainCircular || hasCustomSetback) continue;
        const convEdges = here.filter((_, k) => cs[k]);
        const concEdges = here.filter((_, k) => !cs[k]);
        if (here.length === 2) {
          hasTwoEdgeMixed = true;
          addOrder(convEdges[0].id, concEdges[0].id);
        } else if (nConvex === 1) {
          for (const q of concEdges) addOrder(convEdges[0].id, q.id);
        } else if (nConcave === 1) {
          for (const q of convEdges) addOrder(concEdges[0].id, q.id);
        } else {
          // Balanced N>=4 mixed corner (e.g. 2 convex + 2 concave saddle or 3+3 stepped L-boss): convex pass then concave pass.
          balancedMultiInfo ??= { count: here.length, where, pt, entityIds: here.map(e => e.name ?? e.id) };
          for (const cEdge of convEdges) for (const vEdge of concEdges) addOrder(cEdge.id, vEdge.id);
        }
      }
      // Two-stage vertical-first phasing for planar-cap extrusions with curved (arc/cylinder) side walls (#6019):
      // At a homogeneous 3-edge corner where two cap edges share a single planar cap face and at least one
      // incident edge is curved, rounding the transverse vertical edges in Wave 0 creates tangent R=r corner
      // cylinders so Wave 1 blends the top/bottom loops cleanly with exact spherical corner patches instead of
      // [VERTEX_BLEND_UNSUPPORTED]. Never introduce cycles against existing mixed-convexity edges or across
      // orthogonal curved caps sharing a vertex.
      if (kind === 'fillet' && isPlainCircular && !hasCustomSetback) {
        const canReach = (start: string, target: string): boolean => {
          if (start === target) return true;
          const visited = new Set<string>([start]);
          const stack = [start];
          while (stack.length) {
            const curId = stack.pop()!;
            for (const next of afterOf.get(curId) ?? []) {
              if (next === target) return true;
              if (!visited.has(next)) { visited.add(next); stack.push(next); }
            }
          }
          return false;
        };
        const curvedCapFaceIds = new Set<string>();
        const freeformCapFaceIds = new Set<string>();
        for (const e of chain.values()) {
          const us = usesOf.get(e.id) ?? [];
          if (us.length === 2 && us.some(u => u.geometry.kind === 'other')) {
            const pl = us.find(u => u.geometry.kind === 'plane');
            if (pl) freeformCapFaceIds.add(pl.face.id);
          }
        }
        const threeEdgeVerts: { here: Edge[]; fCounts: Map<string, Edge[]> }[] = [];
        for (const [, incident] of atVertex) {
          const here = [...new Set(incident.filter(e => chain.has(e.id)))];
          if (here.length !== 3) continue;
          const fCounts = new Map<string, Edge[]>();
          for (const e of here) for (const fid of facesOf(e)) appendToMapArray(fCounts, fid, e);
          threeEdgeVerts.push({ here, fCounts });
          const c0 = convex(here[0]);
          if (convex(here[1]) !== c0 || convex(here[2]) !== c0) continue;
          const curvedEdges = here.filter(e => !isStraightCurve(e.curve));
          for (const ce of curvedEdges) {
            for (const fid of facesOf(ce)) {
              if (geom(fid).kind === 'plane' && (fCounts.get(fid)?.length ?? 0) === 2) curvedCapFaceIds.add(fid);
            }
          }
          for (const [fid, pair] of fCounts) {
            if (pair.length === 2 && freeformCapFaceIds.has(fid)) curvedCapFaceIds.add(fid);
          }
        }
        if (curvedCapFaceIds.size) {
          for (const { here, fCounts } of threeEdgeVerts) {
            const c0 = convex(here[0]);
            if (convex(here[1]) !== c0 || convex(here[2]) !== c0) continue;
            const matchingCaps = [...curvedCapFaceIds].filter(capId => (fCounts.get(capId)?.length ?? 0) === 2);
            if (matchingCaps.length !== 1) continue;
            const capId = matchingCaps[0];
            const capPair = fCounts.get(capId)!;
            const trans = here.find(e => !capPair.includes(e));
            if (!trans) continue;
            if (canReach(capPair[0].id, trans.id) || canReach(capPair[1].id, trans.id)) continue;
            addOrder(trans.id, capPair[0].id);
            addOrder(trans.id, capPair[1].id);
            const capFace = body.faces.find(f => f.id === capId);
            if (capFace?.name) phasedCapFaceNames.add(capFace.name.replace(/#\d+$/, ''));
          }
        }
      }
    if (inDag.size) {
      const peelWaves = (edgesMap: Map<string, Set<string>>): string[][] | null => {
        const indeg = new Map<string, number>();
        for (const eid of inDag) indeg.set(eid, 0);
        for (const [, outs] of edgesMap) for (const b of outs) incMapCount(indeg, b);
        const waves: string[][] = [];
        let remaining = inDag.size;
        while (remaining > 0) {
          const wave: string[] = [];
          for (const [eid, deg] of indeg) if (deg === 0) wave.push(eid);
          if (!wave.length) return null;
          waves.push(wave);
          for (const eid of wave) {
            indeg.delete(eid);
            remaining--;
            for (const b of edgesMap.get(eid) ?? []) {
              const prev = indeg.get(b);
              if (prev !== undefined) indeg.set(b, prev - 1);
            }
          }
        }
        return waves;
      };
      const runWaves = (waves: string[][]): Brep => {
        const pairOfNames = (n: string) => n.split('|').map(x => x.replace(/#\d+$/, '')).sort().join('|');
        const allWaves = waves.map(w => [...w]);
        const waveIndexOf = new Map<string, number>();
        allWaves.forEach((w, idx) => { for (const eid of w) waveIndexOf.set(eid, idx); });
        // Keep unscheduled edges glued to the same wave as any same-convexity neighbor sharing a vertex,
        // so pocket/loop U-chains (e.g. two concave verticals + concave floor) never tear apart across waves.
        const remaining = new Set(Array.from(chain.values()).filter(e => !inDag.has(e.id)).map(e => e.id));
        let changed = true;
        while (changed && remaining.size) {
          changed = false;
          for (const eid of [...remaining]) {
            const e = chain.get(eid)!;
            const c = convex(e);
            let bestWave = Infinity;
            for (const v of e.vertices) {
              for (const nb of atVertex.get(v) ?? []) {
                if (nb.id === eid || !chain.has(nb.id)) continue;
                const wi = waveIndexOf.get(nb.id);
                if (wi !== undefined && convex(nb) === c && wi < bestWave) bestWave = wi;
              }
            }
            if (bestWave < allWaves.length) {
              allWaves[bestWave].push(eid);
              waveIndexOf.set(eid, bestWave);
              remaining.delete(eid);
              changed = true;
            }
          }
        }
        for (const eid of remaining) allWaves[allWaves.length - 1].push(eid);
        const phasedOptions = { ...options, phased: true };
        const waveMatchTol = Math.max(1e-4, 1e-5 * scaleMM);
        const isSurvivingWaveEdge = (cand: Brep['edges'][number], orig: Brep['edges'][number]): boolean => {
          const [u0, u1] = curveDomain(cand.curve);
          if (!(u1 > u0)) return false;
          const samples = [0.1, 0.3, 0.5, 0.7, 0.9].map(s => evaluateCurve(cand.curve, u0 + s * (u1 - u0)));
          const span = Math.max(
            dist(samples[4], samples[0]),
            dist(samples[2], samples[0]),
            dist(samples[4], samples[2]),
          );
          if (!(span > 1e-9 * scaleMM)) return false;
          return samples.every(pt => onCurve(orig.curve, pt, waveMatchTol));
        };
        let cur = body;
        for (let wi = 0; wi < allWaves.length; wi++) {
          const waveIds = allWaves[wi];
          const waveNames = wi === 0
            ? waveIds.map(x => { const e = body.edges.find(q => q.id === x)!; return e.name ?? e.id; })
            : (() => {
              const matched: string[] = [];
              const seen = new Set<string>();
              for (const x of waveIds) {
                const orig = body.edges.find(q => q.id === x)!;
                const wantedPair = pairOfNames(orig.name ?? orig.id);
                const byPair = cur.edges.filter(e => pairOfNames(e.name ?? e.id) === wantedPair);
                const cands = byPair.length > 0
                  ? byPair
                  : cur.edges.filter(e => isSurvivingWaveEdge(e, orig));
                for (const e of cands) {
                  const nm = e.name ?? e.id;
                  if (!seen.has(nm)) {
                    seen.add(nm);
                    matched.push(nm);
                  }
                }
              }
              // Include tangent corner-arc cap edges created when Wave 0 rounded vertical corners onto a phased cap (#6019),
              // ONLY when both endpoints bridge already-matched Wave 1 edges on that cap face so partial selections
              // never silently fillet unselected edges.
              if (phasedCapFaceNames.size) {
                const matchedCapVertsByCap = new Map<string, Set<string>>();
                for (const nm of seen) {
                  if (!nm.includes('|')) continue;
                  const ce = cur.edges.find(e => (e.name ?? e.id) === nm);
                  if (!ce) continue;
                  for (const part of nm.split('|').map(x => x.replace(/#\d+$/, ''))) {
                    if (!phasedCapFaceNames.has(part)) continue;
                    let vs = matchedCapVertsByCap.get(part);
                    if (!vs) matchedCapVertsByCap.set(part, vs = new Set());
                    for (const vid of ce.vertices) vs.add(vid);
                  }
                }
                for (const e of cur.edges) {
                  const nm = e.name ?? e.id;
                  if (seen.has(nm) || !nm.includes('|') || e.vertices.length < 2) continue;
                  const parts = nm.split('|').map(x => x.replace(/#\d+$/, ''));
                  const capPart = parts.find(p => phasedCapFaceNames.has(p));
                  const hasWave0Face = parts.some(p => p === `${id}.face`);
                  if (!capPart || !hasWave0Face) continue;
                  const capVerts = matchedCapVertsByCap.get(capPart);
                  if (capVerts && e.vertices.every(vid => capVerts.has(vid))) {
                    seen.add(nm);
                    matched.push(nm);
                  }
                }
              }
              return matched;
            })();
          if (!waveNames.length) continue;
          cur = runFinishBrepEdges(cur, waveNames, size, kind, id, phasedOptions);
        }
        return cur;
      };
      const waves = peelWaves(afterOf);
      if (!waves) {
        const cycleEdge = body.edges.find(e => inDag.has(e.id))!;
        return refuse('CAPABILITY', `[VERTEX_BLEND_UNSUPPORTED] edge ${cycleEdge.name} is the odd one out at one corner and not at another; blending those corners is not supported yet`, vertexBlendDiagnostic(cycleEdge.name));
      }
      try {
        return runWaves(waves);
      } catch (firstErr) {
        if ((hasTwoEdgeMixed || balancedMultiInfo !== null) && firstErr instanceof BrepError) {
          // Retry with inverted convex/concave wave priority for 2-edge or balanced 4+-edge mixed corners.
          const revAfter = new Map<string, Set<string>>();
          for (const [a, outs] of afterOf) for (const b of outs) {
            let s = revAfter.get(b);
            if (!s) revAfter.set(b, s = new Set());
            s.add(a);
          }
          const revWaves = peelWaves(revAfter);
          if (revWaves) {
            try { return runWaves(revWaves); } catch (secondErr) {
              if (balancedMultiInfo !== null && secondErr instanceof BrepError) {
                return refuse('CAPABILITY', `[VERTEX_BLEND_UNSUPPORTED] ${balancedMultiInfo.count} finished edges meet at (${balancedMultiInfo.where}), the two ways round; blending more than three there is not supported yet`, makeDiagnostic('VERTEX_BLEND_UNSUPPORTED', balancedMultiInfo.entityIds, 'Up to three rounded edges can meet at a corner. Leave one edge out and round it in a second fillet.', balancedMultiInfo.count, 3, 'count', [+balancedMultiInfo.pt[0].toFixed(3), +balancedMultiInfo.pt[1].toFixed(3), +balancedMultiInfo.pt[2].toFixed(3)]));
              }
              throw secondErr;
            }
          }
        }
        throw firstErr;
      }
    }
  }

  if (options.edgeSetbacks) {
    const targets = new Set([...chain.values()].flatMap(edge => [edge.name, edge.id]));
    if (Object.keys(options.edgeSetbacks).some(key => !targets.has(key))) {
      refuse('PARAMETER', 'Specify per-edge setbacks only for selected fillet edges.');
    }
  }
  // Local-trim shared topology for unequal-radius, explicit-setback, corner: 'g2', or same-convexity N>=4 planar corners.
  const activeEdgeRadiiMap = options.edgeRadii && !Array.isArray(options.edgeRadii)
    ? (options.edgeRadii as Readonly<Record<string, number>>)
    : undefined;
  if (kind === 'fillet' && (!options.shape || options.shape.kind === 'circular')) {
    const setback = tryBuildLocalSetbackSolid(
      body,
      chain,
      size,
      id,
      { usesOf, atVertex, ends, facesOf, geom, convexAt: sides => convexAt([...sides]) },
      {
        ...(activeEdgeRadiiMap ? { edgeRadii: activeEdgeRadiiMap } : {}),
        ...(options.radii ? { radii: options.radii } : {}),
        ...(options.cornerBoundDeg !== undefined ? { cornerBoundDeg: options.cornerBoundDeg } : {}),
        ...(options.setbackFactor !== undefined ? { setbackFactor: options.setbackFactor } : {}),
        ...(options.edgeSetbacks ? { edgeSetbacks: options.edgeSetbacks } : {}),
        ...(options.corner ? { corner: options.corner } : {}),
        ...(options.setback !== undefined ? { setback: options.setback } : {}),
        ...(options.reports ? { reports: options.reports } : {}),
      },
    );
    if (setback) return setback;
  }

  // #3865 Per-edge unequal radii without a >=3-valence setback star (e.g. 2-edge unequal shared corner [3, 6],
  // open multi-edge unequal chains [3, 6, 4], or disjoint edges [2, 5]): resolve in descending radius phases so
  // smaller fillets roll smoothly around already-placed larger fillets in one feature.
  const hasExplicitSetback =
    options.corner === 'g2'
    || options.setback !== undefined
    || options.setbackFactor !== undefined
    || Object.keys(options.edgeSetbacks ?? {}).length > 0;
  if (kind === 'fillet' && activeEdgeRadiiMap && perEdgeRadii && !hasExplicitSetback) {
    const byRadius = new Map<number, Brep['edges'][number][]>();
    for (const e of chain.values()) {
      const r = perEdgeRadii.get(e.id) ?? size;
      appendToMapArray(byRadius, r, e);
    }
    const canonicalFacePair = (nm: string): string =>
      nm.split('|').map(part => part.split('#')[0]).sort().join('|');
    const matchTol = Math.max(1e-4, 1e-5 * scaleMM);
    const isSurvivingSegmentOf = (cand: Brep['edges'][number], orig: Brep['edges'][number]): boolean => {
      const [u0, u1] = curveDomain(cand.curve);
      if (!(u1 > u0)) return false;
      const samples = [0.05, 0.275, 0.5, 0.725, 0.95].map(s => evaluateCurve(cand.curve, u0 + s * (u1 - u0)));
      const span = Math.max(
        dist(samples[4], samples[0]),
        dist(samples[2], samples[0]),
        dist(samples[4], samples[2]),
      );
      if (!(span > 1e-9 * scaleMM)) return false;
      return samples.every(pt => onCurve(orig.curve, pt, matchTol));
    };

    const sortedRadii = [...byRadius.keys()].sort((a, b) => b - a);
    let cur = body;
    for (let stepIdx = 0; stepIdx < sortedRadii.length; stepIdx++) {
      const rGroup = sortedRadii[stepIdx];
      const rawGroup = byRadius.get(rGroup)!;
      const resolvedGroup: string[] = [];
      const seenResolved = new Set<string>();
      for (const origEdge of rawGroup) {
        const origName = origEdge.name ?? origEdge.id;
        const matchedForOrig: string[] = [];
        if (stepIdx === 0 && origEdge.name) {
          matchedForOrig.push(origEdge.name);
        } else {
          const origPair = origEdge.name ? canonicalFacePair(origEdge.name) : undefined;
          for (const cand of cur.edges) {
            if (!cand.name) continue;
            if (origPair !== undefined && canonicalFacePair(cand.name) !== origPair) continue;
            if (isSurvivingSegmentOf(cand, origEdge)) {
              matchedForOrig.push(cand.name);
            }
          }
        }
        if (!matchedForOrig.length) {
          refuseFillet(
            'RADIUS_EXCEEDS_FACE',
            `edge ${origName} (R=${rGroup} mm) was consumed or could not be matched geometrically after earlier larger-radius fillet step(s).`,
            makeDiagnostic('RADIUS_EXCEEDS_FACE', [origName], 'Reduce the larger adjacent fillet radius or split the fillets into separate features.', rGroup, undefined, 'mm'),
          );
        }
        for (const mName of matchedForOrig) {
          if (!seenResolved.has(mName)) {
            seenResolved.add(mName);
            resolvedGroup.push(mName);
          }
        }
      }
      cur = runFinishBrepEdges(cur, resolvedGroup, rGroup, 'fillet', `${id}_r${stepIdx}`, {
        ...options,
        edgeRadii: undefined,
        phased: true,
        tangentTargets: undefined,
      });
    }
    return cur;
  }

  if (activeEdgeRadiiMap || hasExplicitSetback) {
    refuse('CAPABILITY', 'The selected edges do not support a per-edge setback fillet.', vertexBlendDiagnostic(names[0]));
  }

  return null;
}

export function runFinishBrepEdgesWithFallback(
  runFinishEdges: (body: Brep, names: readonly string[], size: number, kind: EdgeFinishKind, id: string, options: FinishOptions, used?: { cylinder: boolean }) => Brep,
  body: Brep, names: readonly string[], size: number, kind: EdgeFinishKind, id: string, options: FinishOptions = {}): Brep {
  validateEdgeNames(names);
  // (Where a closed-form tool cut at a cylinder its end runs across — R10.3c — leaves the analytic Boolean a result it
  // cannot close, the finish is made again with those ends stopped at their vertices, as before R10.3c, D94.)
  // (An edge whose closed form would run past a smooth edge onto another surface is the rolling ball's, R10.4a, D95.)
  if (options.continuity !== undefined) {
    if (kind !== 'fillet') refuse('PARAMETER', 'continuity applies only to fillets.');
    if (options.continuity !== 'tangent' && options.continuity !== 'g1' && options.continuity !== 'curvature' && options.continuity !== 'g2') {
      refuse('PARAMETER', `continuity must be "tangent", "g1", "curvature", or "g2" (got ${String(options.continuity)}).`);
    }
    if (options.continuity === 'curvature' || options.continuity === 'g2') {
      if (options.shape && options.shape.kind !== 'g2') {
        refuse('PARAMETER', 'continuity "curvature"/"g2" cannot be combined with a non-G2 section shape.');
      }
      options = {
        ...options,
        shape: options.shape?.kind === 'g2' ? options.shape : { kind: 'g2', tension: 0.5 },
        strictG2Planar: true,
      };
    }
  }
  if (options.corner !== undefined) {
    if (kind !== 'fillet') refuse('PARAMETER', 'corner mode applies only to fillets.');
    if (options.corner !== 'ball' && options.corner !== 'g2') {
      refuse('PARAMETER', `corner must be "ball" or "g2" (got ${String(options.corner)}).`);
    }
  }
  if (options.cornerSolution !== undefined) {
    if (kind !== 'fillet') refuse('PARAMETER', 'cornerSolution applies only to fillets.');
    if (options.cornerSolution !== 'hollow' && options.cornerSolution !== 'raised') {
      refuse('PARAMETER', `cornerSolution must be "hollow" or "raised" (got ${String(options.cornerSolution)}).`);
    }
  }
  if (options.setback !== undefined) {
    if (kind !== 'fillet') refuse('PARAMETER', 'setback applies only to fillets.');
    if (typeof options.setback !== 'number' || !Number.isFinite(options.setback) || !(options.setback > 0)) {
      refuse('PARAMETER', 'setback must be a finite positive distance in mm.');
    }
  }
  if (Array.isArray(options.edgeRadii)) {
    const arr = options.edgeRadii as readonly number[];
    if (kind !== 'fillet' || options.radii) {
      refuseFillet('EDGE_RADII_INVALID', 'edgeRadii applies only to constant/miter fillets without a radii station schedule.', {
        diagnosticCode: 'EDGE_RADII_INVALID',
      });
    }
    if (arr.length !== names.length) {
      refuseFillet('EDGE_RADII_LENGTH_MISMATCH', `edgeRadii length (${arr.length}) must match edges length (${names.length}).`, makeDiagnostic('EDGE_RADII_LENGTH_MISMATCH', undefined, undefined, arr.length, names.length, 'count'));
    }
    const mapped: Record<string, number> = {};
    let maxR = 0;
    for (let i = 0; i < arr.length; i++) {
      const r = arr[i];
      if (typeof r !== 'number' || !Number.isFinite(r) || !(r > 0)) {
        refuseFillet('EDGE_RADII_INVALID', `edgeRadii[${i}] for edge ${names[i]} must be a finite positive number.`, {
          diagnosticCode: 'EDGE_RADII_INVALID',
          entityIds: [names[i]],
          ...(isFiniteNum(r) ? { measured: r, unit: 'mm' as const } : {}),
        });
      }
      if (Object.prototype.hasOwnProperty.call(mapped, names[i]) && Math.abs(mapped[names[i]] - r) > 1e-12) {
        refuseFillet('EDGE_RADII_INVALID', `duplicate edge ${names[i]} has conflicting radii in edgeRadii.`, makeDiagnostic('EDGE_RADII_INVALID', [names[i]]));
      }
      mapped[names[i]] = r;
      if (r > maxR) maxR = r;
    }
    size = maxR;
    options = { ...options, edgeRadii: mapped };
  }
  if (options.cornerBoundDeg !== undefined && !(Number.isFinite(options.cornerBoundDeg) && options.cornerBoundDeg >= 0 && options.cornerBoundDeg <= 180)) {
    refuse('PARAMETER', 'The setback angle bound must be finite and between 0 and 180 degrees.');
  }
  const hasCustomSetback =
    options.corner === 'g2'
    || options.setback !== undefined
    || options.setbackFactor !== undefined
    || !!Object.keys(options.edgeSetbacks ?? {}).length;
  if (hasCustomSetback && (kind !== 'fillet' || (options.shape && options.shape.kind !== 'circular'))) {
    if (options.strictG2Planar) {
      const msg = options.corner === 'g2'
        ? 'G2 cross-section continuity (continuity=g2) cannot be combined with G2 corner patches (corner=g2); use continuity=g1 with corner=g2 for smooth 3+ edge corners, or apply continuity=g2 (without corner=g2) to non-intersecting straight planar edges.'
        : 'G2 cross-section continuity (continuity=g2) cannot be combined directly with setback corners; use continuity=g1 with corner=g2 or setback on circular strips, or apply continuity=g2 to non-intersecting straight planar edges.';
      const hint = options.corner === 'g2'
        ? 'Use continuity=g1 with corner=g2 for smooth 3+ edge corners, or apply continuity=g2 without corner=g2 to non-intersecting planar edges.'
        : 'Use continuity=g1 with corner=g2 or setback, or apply continuity=g2 to non-intersecting planar edges.';
      refuseFillet('G2_FILLET_UNSUPPORTED_TOPOLOGY', msg, makeDiagnostic('G2_FILLET_UNSUPPORTED_TOPOLOGY', [...names], hint));
    }
    refuse('PARAMETER', 'Custom setbacks require a circular fillet.');
  }
  if (options.setbackFactor !== undefined && !(Number.isFinite(options.setbackFactor) && options.setbackFactor > 0)) {
    refuse('PARAMETER', 'The setback factor must be finite and positive.');
  }
  if (Object.values(options.edgeSetbacks ?? {}).some(value => !(Number.isFinite(value) && value > 0))) {
    refuse('PARAMETER', 'Per-edge setbacks must be finite, positive distances in mm.');
  }
  const n0 = options.reports?.length ?? 0;
  // (A variable radius has no closed form: every chain is the rolling ball's, R10.5, D100.)
  // (A conic or G2 section likewise: the rolling ball's sections, R10.5b, D103.)
  const shaped = !!options.shape && options.shape.kind !== 'circular';
  if (shaped) {
    if (kind !== 'fillet') refuse('PARAMETER', 'a section shape is a fillet\'s; a chamfer is flat');
    const sh = options.shape!;
    if (sh.kind === 'conic' && !(sh.rho > 0 && sh.rho < 1)) refuse('PARAMETER', `a conic section's rho must lie between 0 and 1 (not ${sh.rho})`);
    if (sh.kind === 'g2' && !(sh.tension > 0 && sh.tension < 1)) refuse('PARAMETER', `a G2 section's tension must lie between 0 and 1 (not ${sh.tension})`);
    options = { ...options, general: true };
  }
  if (options.radii !== undefined) {
    if (kind !== 'fillet') refuse('PARAMETER', 'a variable size is a fillet\'s (radii); a chamfer has one distance');
    validateRadiiSchedule(options.radii);
    options = { ...options, general: true };
  }
  const published = options.tangentTargets;
  const staged = published && !options.phased ? new Set<string>() : undefined;
  for (let tries = 0, opts = { ...options, tangentTargets: staged }; ; tries++) {
    throwIfCancelled();
    reportStageProgress('Fillet', tries, tries + 1, id);
    try {
      const result = finishGuarded(runFinishEdges, body, names, size, kind, id, opts);
      if (published && staged) {
        published.clear();
        for (const name of staged) published.add(name);
      }
      return options.phased ? result : attachOperationLineage(result, [body], id, kind, { generatedSourceEdges: names });
    }
    catch (cause) {
      if (options.reports) options.reports.length = n0;
      // (The rolling ball's tool made there, but the analytic Boolean cannot close the result — its cap coplanar with an
      // end face, on most radii tried: refused, not left to fail untyped, until the Boolean step R10.B, D97.)
      if (tries > 0 && !(cause instanceof Overflow) && cause instanceof BrepError && /analytic Boolean/.test(cause.message)) {
        const edgeName = body.edges.find(x => x.id === opts.generalEdges!.at(-1))?.name;
        brepGeometry(`CAPABILITY: [CONTACT_LEAVES_FACE] edge ${edgeName}: a fillet of ${size} mm runs over a smooth edge onto another face; the rolling ball's tool there leaves the analytic Boolean a result it cannot close (${cause.message.replace(/^.*?analytic Boolean: /, '')}); that is not supported yet`, undefined, undefined, contactLeavesFaceDiagnostic(edgeName, size));
      }
      if (!(cause instanceof Overflow) || tries > 8 || opts.generalEdges?.includes(cause.edge)) {
        if (cause instanceof Overflow) {
          const edgeName = body.edges.find(x => x.id === cause.edge)?.name;
          brepGeometry(`CAPABILITY: [CONTACT_LEAVES_FACE] edge ${edgeName}: a fillet of ${size} mm runs over a smooth edge onto another face where the rolling ball cannot follow; that is not supported yet`, undefined, undefined, contactLeavesFaceDiagnostic(edgeName, size));
        }
        throw cause;
      }
      opts = { ...opts, generalEdges: [...(opts.generalEdges ?? []), cause.edge] };
    }
  }
}
function finishGuarded(runFinishEdges: (body: Brep, names: readonly string[], size: number, kind: EdgeFinishKind, id: string, options: FinishOptions, used?: { cylinder: boolean }) => Brep, body: Brep, names: readonly string[], size: number, kind: EdgeFinishKind, id: string, options: FinishOptions): Brep {
  if (options.squareAtCylinders) return runFinishEdges(body, names, size, kind, id, options);
  const used = { cylinder: false }, n0 = options.reports?.length ?? 0;
  try { return runFinishEdges(body, names, size, kind, id, options, used); }
  catch (cause) {
    if (!(cause instanceof BrepError) || cause instanceof Overflow || !used.cylinder) throw cause;
    if (options.reports) options.reports.length = n0;
    return runFinishEdges(body, names, size, kind, id, { ...options, squareAtCylinders: true });
  }
}
