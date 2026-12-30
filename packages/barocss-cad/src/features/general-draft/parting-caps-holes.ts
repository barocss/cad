/**
 * General Draft Engine (#3491) — Cloning preserved through-holes, building end caps, and assembling the B-rep.
 */
import { buildBrep, type Brep, type BrepFace } from '../../brep/brep-core.js';
import { analyticPlane, planeDescriptorFromBilinear } from '../../brep/analytic-descriptor.js';
import { normalizeBrepEdgeNames } from '../../brep/freeform-surface-utils.js';
import { indexById } from '../../core/kernel-ssot-utils.js';
import { dot, neg, sub } from '../../core/vec3.js';
import type { Curve, Point, Surface } from '../../types.js';
import type { PartingGridLayout, PreservedThroughHole } from './types.js';
import { liftTo3D, orientLoopUses, safeId, stableFaceName, surfaceSenseForOutward } from './common.js';
import type { PartingWallMeshBuild } from './parting-edges-walls.js';

export function finalizePartingDraftSolid(
  opId: string,
  working: Brep,
  botCap: BrepFace,
  topCap: BrepFace,
  nSeg: number,
  holes: readonly PreservedThroughHole[],
  layout: PartingGridLayout,
  wallBuild: PartingWallMeshBuild,
  o3: Point,
  e1: Point,
  e2: Point,
  d: Point,
  sMin: number,
  sMax: number,
): Brep {
  const { vertices, edges, faces, curveOf } = wallBuild;
  const { botPts3, topPts3, tol } = layout;

  // Clone verified prismatic through-hole vertices, edges, wall faces, and cap inner loops intact.
  const botInnerLoops: { kind: 'inner'; uses: { edge: string; sense: 'forward' | 'reversed' }[] }[] = [];
  const topInnerLoops: { kind: 'inner'; uses: { edge: string; sense: 'forward' | 'reversed' }[] }[] = [];
  const clonedHolePoints: Point[] = [];

  if (holes.length > 0) {
    const origVertById = indexById(working.vertices);
    const origEdgeById = indexById(working.edges);
    const origLoopById = indexById(working.loops);
    const origCoedgeById = indexById(working.coedges);
    const vertIdMap = new Map<string, string>();
    const edgeIdMap = new Map<string, string>();
    let vCounter = 0;
    let eCounter = 0;
    let fCounter = 0;

    const ensureHoleVertex = (origVid: string): string => {
      const existing = vertIdMap.get(origVid);
      if (existing) return existing;
      const v = origVertById.get(origVid)!;
      const newId = `${opId}_hv_${vCounter++}`;
      vertIdMap.set(origVid, newId);
      vertices.push({ id: newId, point: [v.point[0], v.point[1], v.point[2]], tolerance: v.tolerance });
      clonedHolePoints.push(v.point);
      return newId;
    };

    const ensureHoleEdge = (origEid: string): string => {
      const existing = edgeIdMap.get(origEid);
      if (existing) return existing;
      const e = origEdgeById.get(origEid)!;
      const newId = `${opId}_he_${eCounter++}`;
      edgeIdMap.set(origEid, newId);
      const v0 = ensureHoleVertex(e.vertices[0]);
      const v1 = ensureHoleVertex(e.vertices[1]);
      const clonedCurve: Curve = {
        ...e.curve,
        id: safeId(`${newId}_c`),
        knots: [...e.curve.knots],
        controlPoints: e.curve.controlPoints.map(p => [p[0], p[1], p[2]] as Point),
        weights: [...e.curve.weights],
      };
      edges.push({
        id: newId,
        name: e.name,
        curve: clonedCurve,
        vertices: [v0, v1],
        tolerance: e.tolerance,
      });
      return newId;
    };

    for (const h of holes) {
      for (const f of h.wallFaces) {
        const fid = `${opId}_hf_${fCounter++}`;
        const clonedLoops = f.loops.map(lid => {
          const lp = origLoopById.get(lid)!;
          return {
            kind: lp.kind,
            uses: lp.coedges.map(cid => {
              const ce = origCoedgeById.get(cid)!;
              return { edge: ensureHoleEdge(ce.edge), sense: ce.sense };
            }),
          };
        });
        const clonedSurface = f.surface.kind === 'surface'
          ? {
            ...f.surface,
            id: safeId(`${fid}_s`),
            knotsU: [...f.surface.knotsU],
            knotsV: [...f.surface.knotsV],
            controlPoints: f.surface.controlPoints.map(row => row.map(p => [p[0], p[1], p[2]] as Point)),
            weights: f.surface.weights.map(row => [...row]),
          }
          : {
            ...f.surface,
            id: safeId(`${fid}_s`),
            positions: new Float64Array(f.surface.positions),
            indices: new Uint32Array(f.surface.indices),
            bounds: new Float64Array(f.surface.bounds),
          };
        faces.push({
          id: fid,
          name: stableFaceName(f),
          surface: clonedSurface,
          sense: f.sense,
          analytic: f.analytic,
          loops: clonedLoops,
        });
      }
      botInnerLoops.push({
        kind: 'inner',
        uses: h.botLoopUses.map(u => ({ edge: ensureHoleEdge(u.edgeId), sense: u.sense })),
      });
      topInnerLoops.push({
        kind: 'inner',
        uses: h.topLoopUses.map(u => ({ edge: ensureHoleEdge(u.edgeId), sense: u.sense })),
      });
    }
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of [...botPts3.flat(), ...topPts3.flat(), ...clonedHolePoints]) {
    const r = sub(p, o3);
    const x = dot(r, e1);
    const y = dot(r, e2);
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const pad = Math.max(1, 0.1 * Math.max(maxX - minX, maxY - minY));

  const botUses = orientLoopUses(
    Array.from({ length: nSeg }, (_, k) => ({ edge: `${opId}_be${k}`, sense: 'forward' as const })),
    curveOf,
    neg(d),
  );
  const topUses = orientLoopUses(
    Array.from({ length: nSeg }, (_, k) => ({ edge: `${opId}_te${k}`, sense: 'forward' as const })),
    curveOf,
    d,
  );

  for (const [capFace, sVal, outward, uses, innerLoops, tag] of [
    [botCap, sMin, neg(d), botUses, botInnerLoops, 'botCap'] as const,
    [topCap, sMax, d, topUses, topInnerLoops, 'topCap'] as const,
  ]) {
    const capId = `${opId}_${tag}`;
    const surf: Surface = {
      kind: 'surface',
      id: capId,
      degreeU: 1,
      degreeV: 1,
      knotsU: [0, 0, 1, 1],
      knotsV: [0, 0, 1, 1],
      controlPoints: [
        [liftTo3D([minX - pad, minY - pad], sVal, o3, e1, e2, d), liftTo3D([minX - pad, maxY + pad], sVal, o3, e1, e2, d)],
        [liftTo3D([maxX + pad, minY - pad], sVal, o3, e1, e2, d), liftTo3D([maxX + pad, maxY + pad], sVal, o3, e1, e2, d)],
      ],
      weights: [[1, 1], [1, 1]],
    };
    const sense = surfaceSenseForOutward(surf, outward);
    faces.push({
      id: capId,
      name: stableFaceName(capFace),
      surface: surf,
      sense,
      analytic: planeDescriptorFromBilinear(surf, sense) ?? analyticPlane(liftTo3D([minX, minY], sVal, o3, e1, e2, d), outward),
      loops: [{ kind: 'outer', uses }, ...innerLoops],
    });
  }

  const built = buildBrep({
    source: { family: 'draft', id: opId },
    vertices,
    edges,
    bodies: [{ id: `${opId}_solid`, kind: 'solid', shells: [{ id: `${opId}_shell`, closed: true, faces }] }],
    tolerance: tol,
  });
  normalizeBrepEdgeNames(built);
  return built;
}
