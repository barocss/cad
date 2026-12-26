import type { Curve, Point } from '../types.js';
import type { Brep, BrepEdge } from './brep-core.js';
import { indexFieldById, incMapCount } from '../core/kernel-ssot-utils.js';

const byPosition = (a: Point, b: Point): number => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

function curveMidpoint(curve: Curve): Point {
  const p = curve.controlPoints;
  const a = p[0];
  const b = p[p.length - 1];
  const m = p[Math.floor(p.length / 2)];
  return [(a[0] + b[0] + m[0]) / 3, (a[1] + b[1] + m[1]) / 3, (a[2] + b[2] + m[2]) / 3];
}

function withEdgeName(edge: BrepEdge, name: string): BrepEdge {
  return {
    id: edge.id,
    curve: edge.curve,
    vertices: edge.vertices,
    tolerance: edge.tolerance,
    name,
    ...(edge.toleranceGrowth === undefined ? {} : { toleranceGrowth: edge.toleranceGrowth }),
  };
}

function sortedFacePairName(names: string[]): string {
  if (names.length === 1) return names[0];
  if (names.length === 2) {
    const a = names[0];
    const b = names[1];
    return a <= b ? `${a}|${b}` : `${b}|${a}`;
  }
  names.sort();
  return names.join('|');
}

/**
 * Assign deterministic `<faceA>|<faceB>` names (with `#1`, `#2`, ... midpoint-ordered
 * disambiguation when multiple edges share a face pair) to any unnamed B-rep edges.
 */
export function assignBrepEdgeNames(brep: Brep): Brep {
  if (brep.edges.length === 0) return brep;

  const faceNames = new Map<string, string>();
  for (let i = 0; i < brep.faces.length; i++) {
    const face = brep.faces[i];
    faceNames.set(face.id, face.name ?? face.id);
  }

  const loopFaces = new Map<string, string>();
  for (let i = 0; i < brep.loops.length; i++) {
    const loop = brep.loops[i];
    loopFaces.set(loop.id, loop.face);
  }

  const edgeFaces = new Map<string, string[]>();
  for (let i = 0; i < brep.coedges.length; i++) {
    const coedge = brep.coedges[i];
    const faceId = loopFaces.get(coedge.loop);
    if (!faceId) continue;
    const faceName = faceNames.get(faceId) ?? faceId;
    let list = edgeFaces.get(coedge.edge);
    if (!list) {
      list = [faceName];
      edgeFaces.set(coedge.edge, list);
    } else if (!list.includes(faceName)) {
      list.push(faceName);
    }
  }

  const baseNames: string[] = [];
  const groups = new Map<string, number[]>();
  for (let i = 0; i < brep.edges.length; i++) {
    const edge = brep.edges[i];
    let base = edge.name;
    if (!base) {
      const names = edgeFaces.get(edge.id);
      base = names && names.length > 0 ? sortedFacePairName(names) : edge.id;
    }
    baseNames.push(base);
    let group = groups.get(base);
    if (!group) {
      group = [i];
      groups.set(base, group);
    } else {
      group.push(i);
    }
  }

  const finalNames = baseNames.slice();
  const usedNames = new Set<string>();
  for (const [base, group] of groups) {
    if (group.length === 1) usedNames.add(base);
  }
  const compareIndex = (i: number, j: number): number =>
    byPosition(curveMidpoint(brep.edges[i].curve), curveMidpoint(brep.edges[j].curve));

  for (const [base, group] of groups) {
    if (group.length <= 1) continue;
    group.sort(compareIndex);
    let suffix = 1;
    for (let k = 0; k < group.length; k++) {
      let cand = `${base}#${suffix}`;
      while (usedNames.has(cand)) {
        suffix++;
        cand = `${base}#${suffix}`;
      }
      usedNames.add(cand);
      finalNames[group[k]] = cand;
      suffix++;
    }
  }

  const edges: BrepEdge[] = new Array(brep.edges.length);
  let changed = false;
  for (let i = 0; i < brep.edges.length; i++) {
    const edge = brep.edges[i];
    const nextName = finalNames[i];
    if (edge.name === nextName) {
      edges[i] = edge;
    } else {
      changed = true;
      edges[i] = withEdgeName(edge, nextName);
    }
  }

  return changed ? { ...brep, edges } : brep;
}

/**
 * Assign `<faceA>|<faceB>` names (with `#1`, `#2`, ... in edge-array order when multiple edges share
 * a face pair) to all B-rep edges, matching legacy draft/extrusion edge naming.
 */
export function assignBrepEdgeNamesInOrder(brep: Brep): Brep {
  const faceName = new Map(brep.faces.map(f => [f.id, f.name!]));
  const loopFace = indexFieldById(brep.loops, 'face');
  const byEdge = new Map<string, string[]>();
  for (const c of brep.coedges) {
    const arr = byEdge.get(c.edge) ?? [];
    arr.push(faceName.get(loopFace.get(c.loop)!)!);
    byEdge.set(c.edge, arr);
  }
  const base = (e: BrepEdge) => [...new Set(byEdge.get(e.id))].sort().join('|');
  const count = new Map<string, number>();
  const seen = new Map<string, number>();
  for (const e of brep.edges) incMapCount(count, base(e));
  return {
    ...brep,
    edges: brep.edges.map(e => {
      const b = base(e);
      const k = (seen.get(b) ?? 0) + 1;
      seen.set(b, k);
      return { ...e, name: (count.get(b) ?? 1) > 1 ? `${b}#${k}` : b };
    }),
  };
}
