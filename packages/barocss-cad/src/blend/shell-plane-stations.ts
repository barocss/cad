import type { Brep, BrepFace } from '../brep/brep-core.js';
import { add, cross, dist, dot, len, scale } from '../core/vec3.js';
import { affineChart, trimFits } from '../features/prism-wall-offset.js';
import type { Point } from '../types.js';

export function solvePlaneTriple(
  n1: Point, d1: number,
  n2: Point, d2: number,
  n3: Point, d3: number,
): Point | null {
  const c23 = cross(n2, n3);
  const det = dot(n1, c23);
  if (Math.abs(det) <= 1e-11) return null;
  const c31 = cross(n3, n1);
  const c12 = cross(n1, n2);
  return scale(add(add(scale(c23, d1), scale(c31, d2)), scale(c12, d3)), 1 / det);
}

export interface ShellPlane {
  readonly face: BrepFace;
  readonly n: Point;
  readonly d: number;
  readonly shift: number;
}

interface Station {
  readonly position: number;
  readonly displacement: number;
}

type StationResult = 'unsupported' | 'ambiguous' | 'collapsed' | 'ordered';

function stationOrder(stations: Station[], roundoff: number, tol: number): StationResult {
  stations.sort((a, b) => a.position - b.position);
  let previous = stations[0];
  for (const current of stations.slice(1)) {
    const separation = current.position - previous.position;
    if (separation <= roundoff) {
      if (current.displacement !== previous.displacement) return 'ambiguous';
      continue;
    }
    if (separation <= tol) return 'ambiguous';
    if (separation + (current.displacement - previous.displacement) <= tol) return 'collapsed';
    previous = current;
  }
  return 'ordered';
}

/**
 * q_i = n_i · x are coordinates for three independent plane families, even in an oblique frame.
 * Moving each station of a family by a common displacement defines a piecewise linear map in q_i.
 * If adjacent stations remain ordered at both ends, their separation stays positive throughout.
 * The product of the three maps therefore preserves each cell, its boundary incidence and its winding.
 * The boundary moves inward on every face, so these solids are nested throughout the motion.
 */
export function shiftShellStations(
  brep: Brep, planes: ReadonlyMap<string, ShellPlane>, incident: ReadonlyMap<string, readonly BrepFace[]>,
  extent: number, tol: number,
): Exclude<StationResult, 'ordered'> | Map<string, Point> {
  const angleRoundoff = 64 * Number.EPSILON;
  const roundoff = 128 * Number.EPSILON * Math.max(1, extent);
  const families: { normal: Point; stations: Station[] }[] = [];
  const bindings = new Map<string, { family: number; position: number; chart: NonNullable<ReturnType<typeof affineChart>> }>();
  for (const { face, n, d, shift } of planes.values()) {
    const chart = affineChart(face.surface, face.sense);
    if (!chart || dist(chart.normal, n) > angleRoundoff || Math.abs(dot(n, chart.origin) - d) > roundoff) return 'unsupported';
    let family = families.findIndex(f => len(cross(f.normal, n)) <= angleRoundoff);
    if (family < 0) {
      if (families.length === 3) return 'unsupported';
      family = families.length;
      families.push({ normal: n, stations: [] });
    }
    const { normal, stations } = families[family];
    const sign = dot(normal, n) > 0 ? 1 : -1;
    const position = dot(normal, chart.origin);
    stations.push({ position, displacement: -sign * shift });
    bindings.set(face.id, { family, position, chart });
  }
  // Keep the inverse frame well conditioned relative to the gap and vertex checks.
  if (families.length !== 3 || Math.abs(dot(families[0].normal, cross(families[1].normal, families[2].normal))) < 0.125) return 'unsupported';
  const vertices = new Map(brep.vertices.map(v => [v.id, v.point]));
  for (const [id, faces] of incident) {
    const point = vertices.get(id)!;
    const atVertex = faces.map(f => bindings.get(f.id)!);
    if (atVertex.some(({ chart, family, position }) =>
      !trimFits(chart, point, roundoff) || Math.abs(dot(families[family].normal, point) - position) > roundoff)) return 'unsupported';
  }
  // Strict source validation checks topology and pcurve bindings. Bind the entire trims to straight
  // segments as well: a degree-one curve with extra poles can turn between the original vertices.
  for (const { curve, vertices: ends } of brep.edges) {
    const start = vertices.get(ends[0])!, end = vertices.get(ends[1])!;
    // A straight trim stays straight under independent changes in station spacing
    // if only one of its three coordinates changes along the edge.
    if (families.filter(f => Math.abs(dot(f.normal, start) - dot(f.normal, end)) <= roundoff).length !== 2) return 'unsupported';
    if (curve.degree !== 1 || curve.controlPoints.length !== 2
      || curve.controlPoints.some((p, i) => dist(p, vertices.get(ends[i])!) > roundoff)) return 'unsupported';
  }
  if (brep.loops.some(loop => loop.kind !== 'outer')
    || brep.coedges.some(c => c.pcurve && (c.pcurve.degree !== 1 || c.pcurve.controlPoints.length !== 2))) return 'unsupported';
  for (const { shift } of planes.values()) if (shift !== 0 && !(shift > tol)) return 'collapsed';
  for (const { stations } of families) {
    const result = stationOrder(stations, roundoff, tol);
    if (result !== 'ordered') return result;
  }
  const moved = new Map<string, Point>();
  for (const { id, point } of brep.vertices) {
    const coordinates = [];
    for (const { normal, stations } of families) {
      const q = dot(normal, point);
      // Coplanar Boolean partitions can add a vertex incident on just two
      // distinct planes. Bind its third coordinate to the same station grid.
      const station = stations.find(s => Math.abs(s.position - q) <= roundoff);
      if (!station) return 'unsupported';
      coordinates.push(station.position + station.displacement);
    }
    const p = solvePlaneTriple(families[0].normal, coordinates[0], families[1].normal, coordinates[1], families[2].normal, coordinates[2]);
    if (!p) return 'unsupported';
    moved.set(id, p);
  }
  return moved;
}
