/**
 * General Draft Engine (#3491) — Prismatic outer-loop and through-hole extraction.
 */
import { BrepError, isLineCurve, type Brep, type BrepFace } from '../../brep/brep-core.js';
import { faceGeometry } from '../../brep/analytic-boolean.js';
import { indexById } from '../../core/kernel-ssot-utils.js';
import { curveDomain, evaluateCurve } from '../../core/math.js';
import { dot } from '../../core/vec3.js';
import { geometryScaleMM } from '../../numeric-policy.js';
import type { Point } from '../../types.js';
import type { ExtractedWallLoopItem, PreservedThroughHole, XY } from './types.js';
import { projectTo2D, stableFaceName } from './common.js';
import { sampleLoop2D } from './loop-2d.js';

export function extractPrismaticOuterLoop(
  brep: Brep,
  e1: Point,
  e2: Point,
  d: Point,
  o3: Point,
  sMin: number,
  sMax: number,
  selectedIds: ReadonlySet<string>,
  samplesPerSegment: number,
): {
  readonly botCap: BrepFace;
  readonly topCap: BrepFace;
  readonly items: readonly ExtractedWallLoopItem[];
  readonly holes: readonly PreservedThroughHole[];
} | null {
  if (brep.shells.length !== 1) {
    throw new BrepError(
      'GEOMETRY',
      'Parting-line draft does not support multi-shell or internal-cavity solids without explicit shell preservation.',
    );
  }
  const H = sMax - sMin;
  const scaleMM = geometryScaleMM(brep.vertices.map(v => v.point));
  const capTol = Math.max(1e-4 * H, 1e-5);

  const caps = brep.faces.filter(f => {
    try {
      const g = faceGeometry(f, scaleMM);
      return g.kind === 'plane' && Math.abs(dot(g.n, d)) >= 1 - 1e-5;
    } catch {
      return false;
    }
  });
  const botCap = caps.find(f => {
    const g = faceGeometry(f, scaleMM);
    return g.kind === 'plane' && Math.abs(dot(g.o, d) - sMin) <= capTol;
  });
  const topCap = caps.find(f => {
    const g = faceGeometry(f, scaleMM);
    return g.kind === 'plane' && Math.abs(dot(g.o, d) - sMax) <= capTol;
  });
  if (!botCap || !topCap || botCap.id === topCap.id) return null;

  const loopById = indexById(brep.loops);
  const coedgeById = indexById(brep.coedges);
  const edgeById = indexById(brep.edges);
  const facesByEdge = new Map<string, BrepFace[]>();
  for (const f of brep.faces) {
    for (const lid of f.loops) {
      for (const cid of loopById.get(lid)!.coedges) {
        const eid = coedgeById.get(cid)!.edge;
        let arr = facesByEdge.get(eid);
        if (!arr) { arr = []; facesByEdge.set(eid, arr); }
        arr.push(f);
      }
    }
  }

  const outerLoopId = botCap.loops.find(lid => loopById.get(lid)?.kind === 'outer');
  if (!outerLoopId) return null;
  const outerLoop = loopById.get(outerLoopId)!;

  const rawSegs: { face: BrepFace; pts: XY[]; isStraight: boolean }[] = [];
  let signedArea2 = 0;

  for (const cid of outerLoop.coedges) {
    const ce = coedgeById.get(cid)!;
    const ed = edgeById.get(ce.edge)!;
    const sideFaces = (facesByEdge.get(ed.id) ?? []).filter(f => f.id !== botCap.id);
    if (sideFaces.length !== 1) return null;
    const isStraight = isLineCurve(ed.curve);
    const steps = isStraight ? Math.max(2, samplesPerSegment) : Math.max(4, samplesPerSegment);
    const [t0, t1] = curveDomain(ed.curve);
    const pts: XY[] = [];
    for (let k = 0; k <= steps; k++) {
      const frac = ce.sense === 'forward' ? k / steps : 1 - k / steps;
      pts.push(projectTo2D(evaluateCurve(ed.curve, t0 + (t1 - t0) * frac), o3, e1, e2));
    }
    for (let k = 0; k < pts.length - 1; k++) {
      signedArea2 += pts[k][0] * pts[k + 1][1] - pts[k + 1][0] * pts[k][1];
    }
    rawSegs.push({ face: sideFaces[0], pts, isStraight });
  }

  const ordered = signedArea2 >= 0
    ? rawSegs
    : rawSegs.slice().reverse().map(s => ({ ...s, pts: s.pts.slice().reverse() }));

  const items: ExtractedWallLoopItem[] = ordered.map(seg => {
    const pts = seg.pts;
    const normals: XY[] = [];
    for (let i = 0; i < pts.length; i++) {
      const prev = pts[Math.max(0, i - 1)];
      const next = pts[Math.min(pts.length - 1, i + 1)];
      const tx = next[0] - prev[0];
      const ty = next[1] - prev[1];
      const tl = Math.hypot(tx, ty);
      normals.push(tl > 1e-12 ? [ty / tl, -tx / tl] : [1, 0]);
    }
    return {
      face: seg.face,
      faceName: stableFaceName(seg.face),
      selected: selectedIds.has(seg.face.id),
      isStraight: seg.isStraight,
      points2D: pts,
      normals2D: normals,
    };
  });

  // Extract and validate all prismatic through-holes (inner loops on botCap & topCap) so none are ever silently dropped.
  const outerFaceIds = new Set<string>([botCap.id, topCap.id, ...items.map(it => it.face.id)]);
  const botInnerLoopIds = botCap.loops.filter(lid => loopById.get(lid)?.kind === 'inner');
  const topInnerLoopIds = topCap.loops.filter(lid => loopById.get(lid)?.kind === 'inner');

  if (botInnerLoopIds.length !== topInnerLoopIds.length) {
    throw new BrepError(
      'GEOMETRY',
      'Parting-line draft requires matching through-hole inner loops on both end caps; blind pockets or unmatched cap holes cannot be silently removed.',
    );
  }

  const topInnerLoopByEdge = new Map<string, string>();
  for (const tid of topInnerLoopIds) {
    const tl = loopById.get(tid)!;
    for (const cid of tl.coedges) {
      topInnerLoopByEdge.set(coedgeById.get(cid)!.edge, tid);
    }
  }
  const botInnerLoopByEdge = new Map<string, string>();
  for (const bid of botInnerLoopIds) {
    const bl = loopById.get(bid)!;
    for (const cid of bl.coedges) {
      botInnerLoopByEdge.set(coedgeById.get(cid)!.edge, bid);
    }
  }

  const holes: PreservedThroughHole[] = [];
  const claimedTopLoops = new Set<string>();
  const claimedHoleFaces = new Set<string>();

  for (const bid of botInnerLoopIds) {
    const bLoop = loopById.get(bid)!;
    const queue: BrepFace[] = [];
    const compFaces = new Map<string, BrepFace>();
    for (const cid of bLoop.coedges) {
      const eid = coedgeById.get(cid)!.edge;
      for (const adj of facesByEdge.get(eid) ?? []) {
        if (adj.id === botCap.id) continue;
        if (outerFaceIds.has(adj.id)) {
          throw new BrepError(
            'GEOMETRY',
            'Parting-line draft cannot preserve a hole wall that merges directly with the outer perimeter.',
          );
        }
        if (!compFaces.has(adj.id)) {
          compFaces.set(adj.id, adj);
          queue.push(adj);
        }
      }
    }

    const touchedTopLoops = new Set<string>();
    const touchedBotLoops = new Set<string>([bid]);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (selectedIds.has(cur.id)) {
        throw new BrepError(
          'GEOMETRY',
          `Parting-line draft on interior hole face '${stableFaceName(cur)}' is not supported; select outer perimeter walls only.`,
        );
      }
      for (const lid of cur.loops) {
        const lp = loopById.get(lid)!;
        for (const cid of lp.coedges) {
          const eid = coedgeById.get(cid)!.edge;
          const hitTop = topInnerLoopByEdge.get(eid);
          if (hitTop) touchedTopLoops.add(hitTop);
          const hitBot = botInnerLoopByEdge.get(eid);
          if (hitBot) touchedBotLoops.add(hitBot);
          for (const adj of facesByEdge.get(eid) ?? []) {
            if (adj.id === botCap.id || adj.id === topCap.id) continue;
            if (outerFaceIds.has(adj.id)) {
              throw new BrepError(
                'GEOMETRY',
                'Parting-line draft cannot preserve non-isolated interior hole topology connected to outer walls.',
              );
            }
            if (!compFaces.has(adj.id)) {
              compFaces.set(adj.id, adj);
              queue.push(adj);
            }
          }
        }
      }
    }

    if (touchedBotLoops.size !== 1 || touchedTopLoops.size !== 1) {
      throw new BrepError(
        'GEOMETRY',
        'Parting-line draft requires each through-hole to connect a single bottom cap inner loop to a single top cap inner loop.',
      );
    }
    const [tid] = [...touchedTopLoops];
    if (claimedTopLoops.has(tid)) {
      throw new BrepError(
        'GEOMETRY',
        'Parting-line draft encountered branching through-hole topology across cap inner loops.',
      );
    }
    claimedTopLoops.add(tid);
    for (const fid of compFaces.keys()) {
      if (claimedHoleFaces.has(fid)) {
        throw new BrepError('GEOMETRY', 'Parting-line draft encountered overlapping through-hole wall faces.');
      }
      claimedHoleFaces.add(fid);
    }

    const tLoop = loopById.get(tid)!;
    holes.push({
      botLoopUses: bLoop.coedges.map(cid => {
        const ce = coedgeById.get(cid)!;
        return { edgeId: ce.edge, sense: ce.sense };
      }),
      topLoopUses: tLoop.coedges.map(cid => {
        const ce = coedgeById.get(cid)!;
        return { edgeId: ce.edge, sense: ce.sense };
      }),
      botSample2D: sampleLoop2D(bLoop, coedgeById, edgeById, o3, e1, e2),
      topSample2D: sampleLoop2D(tLoop, coedgeById, edgeById, o3, e1, e2),
      wallFaces: [...compFaces.values()],
    });
  }

  // Refuse if any unaccounted faces (e.g. side-drilled cross-holes, stepped pockets) would be silently dropped.
  if (outerFaceIds.size + claimedHoleFaces.size !== brep.faces.length) {
    throw new BrepError(
      'GEOMETRY',
      'Parting-line draft encountered non-prismatic features (side cross-holes, blind pockets, or stepped recesses) that cannot be preserved without geometry loss.',
    );
  }

  return { botCap, topCap, items, holes };
}
