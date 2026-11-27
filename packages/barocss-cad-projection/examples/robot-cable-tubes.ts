import { curveDomain, evaluateCurve, evaluateCurveD1, subdBrep, sweepSolid, type Brep, type Curve, type Point, type SubdCage } from '@barocss/cad';

export interface CableTubeOptions { outerRadius?: number; innerRadius?: number; pathSamples?: number; profileSegments?: number }
export interface CableTubeProof {
  generator: 'sweepSolid';
  sourceFamily: string;
  representation: 'faceted-annular-sweep';
  outerRadius: number;
  innerRadius: number;
  wall: number;
  pathSamples: number;
  profileSegments: number;
  path: Curve;
  start: Point;
  end: Point;
  startTangent: Point;
  endTangent: Point;
  endCondition: 'open-bore-with-annular-end-rims';
  maximumRadialPolygonSag: number;
}
const unit = (p: readonly number[]): Point => {
  const length = Math.hypot(p[0], p[1], p[2]);
  if (!Number.isFinite(length) || !(length > 0)) throw new Error('A tube or housing direction must be finite and nonzero.');
  return [p[0] / length, p[1] / length, p[2] / length];
};
const cross = (a: Point, b: Point): Point => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** A real hollow wall around the authored path, using the kernel's annular sweep and transported frames.
 * The result is faceted 3D geometry. Annular end rims join the inner and outer walls without closing the bore.
 */
export function buildCableTube(id: string, path: Curve, options: CableTubeOptions = {}): { brep: Brep; proof: CableTubeProof } {
  const outerRadius = options.outerRadius ?? 1.6, innerRadius = options.innerRadius ?? .9;
  const pathSamples = options.pathSamples ?? 48, profileSegments = options.profileSegments ?? 24;
  if (![outerRadius, innerRadius].every(Number.isFinite) || !(outerRadius > innerRadius && innerRadius > 0)) throw new Error('A hollow cable requires finite positive inner and outer radii, with outer greater than inner.');
  if (!Number.isInteger(pathSamples) || pathSamples < 8 || pathSamples > 128 || !Number.isInteger(profileSegments) || profileSegments < 8 || profileSegments > 64) throw new Error('Cable sampling requires 8..128 path intervals and 8..64 radial segments.');
  const [a, b] = curveDomain(path), startTangent = unit(evaluateCurveD1(path, a).derivative), endTangent = unit(evaluateCurveD1(path, b).derivative);
  const absolute = startTangent.map(Math.abs), least = absolute.indexOf(Math.min(absolute[0], absolute[1], absolute[2]));
  const seed: Point = [0, 0, 0]; seed[least] = 1;
  const xAxis = unit(cross(startTangent, seed)), yAxis = unit(cross(startTangent, xAxis));
  const ring = (radius: number): [number, number][] => Array.from({ length: profileSegments }, (_, k) => [radius * Math.cos(2 * Math.PI * k / profileSegments), radius * Math.sin(2 * Math.PI * k / profileSegments)]);
  const brep = sweepSolid({ id, path, outer: ring(outerRadius), holes: [ring(innerRadius)], xAxis, yAxis, samples: pathSamples });
  return { brep, proof: { generator: 'sweepSolid', sourceFamily: brep.source.family, representation: 'faceted-annular-sweep',
    outerRadius, innerRadius, wall: outerRadius - innerRadius, pathSamples, profileSegments,
    path: { ...path, knots: [...path.knots], controlPoints: path.controlPoints.map(p => [...p] as Point), weights: [...path.weights] },
    start: evaluateCurve(path, a), end: evaluateCurve(path, b), startTangent, endTangent,
    endCondition: 'open-bore-with-annular-end-rims', maximumRadialPolygonSag: outerRadius * (1 - Math.cos(Math.PI / profileSegments)) } };
}

export interface SubdHousingFrame { origin: Point; direction: Point }
export interface SubdHousingProof {
  generator: 'subdBrep';
  sourceFamily: string;
  cage: SubdCage;
  cageQuadCount: number;
  representation: 'native-subdivision-brep';
  nominalSize: Point;
  origin: Point;
  direction: Point;
  attachment: 'central axial end patches retain the flange and jaw contact planes';
}

/** A genuine closed Catmull-Clark control cage, with support rows around a rounded gripper housing.
 * The wide central quads on both axial end faces have a planar B-spline neighborhood. They preserve
 * finite contact patches at local X=0 and X=14 while the edge/corner regions round over.
 */
export function buildSubdHousing(id: string, frame: SubdHousingFrame): { brep: Brep; proof: SubdHousingProof } {
  const x = unit(frame.direction);
  if (Math.abs(x[1]) > 1e-12 || frame.origin.length !== 3 || !frame.origin.every(Number.isFinite)) throw new Error('This robot housing requires a finite origin and a direction in the world XZ plane.');
  const y: Point = [0, 1, 0], z = unit(cross(x, y));
  const coordinates = [[0, 1, 13, 14], [-6, -5, 5, 6], [-7, -6, 6, 7]];
  const positions: number[] = [], faces: number[][] = [], seen = new Map<string, number>();
  const vertex = (indices: readonly number[]) => {
    const key = indices.join(','); let index = seen.get(key);
    if (index === undefined) {
      index = positions.length / 3; seen.set(key, index);
      const a = coordinates[0][indices[0]], b = coordinates[1][indices[1]], c = coordinates[2][indices[2]];
      positions.push(frame.origin[0] + a * x[0] + b * y[0] + c * z[0], frame.origin[1] + a * x[1] + b * y[1] + c * z[1], frame.origin[2] + a * x[2] + b * y[2] + c * z[2]);
    }
    return index;
  };
  const side = (axis: number, fixed: number, u: number, v: number, reverse: boolean) => {
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
      const corners = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]].map(([a, b]) => { const indices = [0, 0, 0]; indices[axis] = fixed; indices[u] = a; indices[v] = b; return vertex(indices); });
      faces.push(reverse ? corners.reverse() : corners);
    }
  };
  side(0, 0, 1, 2, true); side(0, 3, 1, 2, false);
  side(1, 0, 0, 2, false); side(1, 3, 0, 2, true);
  side(2, 0, 0, 1, true); side(2, 3, 0, 1, false);
  const cage: SubdCage = { positions, faces }, brep = subdBrep(cage, { id });
  return { brep, proof: { generator: 'subdBrep', sourceFamily: brep.source.family, cage, cageQuadCount: faces.length,
    representation: 'native-subdivision-brep', nominalSize: [14, 12, 14], origin: [...frame.origin], direction: x,
    attachment: 'central axial end patches retain the flange and jaw contact planes' } };
}
