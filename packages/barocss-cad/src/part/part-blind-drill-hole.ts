import { checkBrep, type Brep, type BrepFace } from '../brep/brep-core.js';
import { faceGeometry } from '../brep/analytic-boolean.js';
import { transformBrep } from '../brep/brep-transform.js';
import { curveDomain, curveEvaluator } from '../core/math.js';
import { revolveProfile } from '../features/revolve.js';
import { ExtrudedProfileLimits, type ProfileSegmentInput } from '../features/extruded-profile-solid.js';
import { CadNumericPolicy } from '../numeric-policy.js';
import type { XY } from '../brep/curved-arrangement.js';
import type { Point } from '../types.js';
import type { Tools } from './part-model.js';
import type { CadPartDim, CadPartFeature, CadPartPoint2, Part, Result, Solid } from './part-types.js';

const OBSTRUCTION_MM = 1e-3;
const PHI_INV = (Math.sqrt(5) - 1) / 2;

/** Axial height below the full-diameter depth of a conical drill point (default 118° HSS; 60°–170° supported). */
export function blindDrillPointHeight(radius: number, pointAngle = 118): number {
  if (!Number.isFinite(radius) || !(radius > 0)) throw new RangeError('Blind drill radius must be positive and finite.');
  if (!Number.isFinite(pointAngle) || !(pointAngle > 0 && pointAngle < 180)) {
    throw new RangeError('Blind drill pointAngle must be strictly between 0° and 180°.');
  }
  return radius / Math.tan((pointAngle / 2) * Math.PI / 180);
}

interface Helpers {
  brepOf(part: Part, id: string): Brep;
  boolean(a: Solid, b: Solid, operation: 'difference', id: string): Solid;
  bounds(s: Solid): { min: Point; max: Point };
  clearanceAbove(brep: Brep, k: number, dir: 1 | -1, face: number, c: XY, r: number): number;
}

function distSqPointToSegment2(p: XY, a: XY, b: XY): number {
  const dx = b[0] - a[0], dy = b[1] - a[1], lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return (p[0] - a[0]) ** 2 + (p[1] - a[1]) ** 2;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq));
  const qx = a[0] + t * dx, qy = a[1] + t * dy;
  return (p[0] - qx) ** 2 + (p[1] - qy) ** 2;
}

function pointInPolygon2(p: XY, poly: readonly XY[]): boolean {
  let inside = false;
  const px = p[0], py = p[1];
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function refineCurveMinDistSq2(evalC: (t: number) => Point, center: XY, lo: number, hi: number): number {
  let a = lo, b = hi;
  const distSqAt = (t: number): number => {
    const q = evalC(t);
    return (q[0] - center[0]) ** 2 + (q[1] - center[1]) ** 2;
  };
  let c = b - PHI_INV * (b - a), d = a + PHI_INV * (b - a);
  let fc = distSqAt(c), fd = distSqAt(d);
  for (let iter = 0; iter < 24; iter++) {
    if (fc < fd) {
      b = d; d = c; fd = fc; c = b - PHI_INV * (b - a); fc = distSqAt(c);
    } else {
      a = c; c = d; fc = fd; d = a + PHI_INV * (b - a); fd = distSqAt(d);
    }
  }
  return Math.min(fc, fd, distSqAt((a + b) / 2));
}

/** Verify that the closed disk B(center, radius + margin) lies strictly inside the +Z planar face. */
function circleStrictlyInsidePlanarZFace(brep: Brep, face: BrepFace, center: XY, radius: number, margin: number): boolean {
  if (!face.loops.length) return false;
  const loopsById = new Map(brep.loops.map(loop => [loop.id, loop]));
  const coedgesById = new Map(brep.coedges.map(coedge => [coedge.id, coedge]));
  const edgesById = new Map(brep.edges.map(edge => [edge.id, edge]));
  const minClearanceSq = (radius + margin) ** 2;
  let hasOuter = false;

  for (const loopId of face.loops) {
    const loop = loopsById.get(loopId);
    if (!loop || !loop.coedges.length) return false;
    if (loop.kind === 'outer') hasOuter = true;
    const poly: XY[] = [];

    for (const coedgeId of loop.coedges) {
      const coedge = coedgesById.get(coedgeId), edge = coedge && edgesById.get(coedge.edge);
      if (!edge) return false;
      const curve = edge.curve;
      if (curve.degree === 1 && curve.controlPoints.length === 2) {
        const p0 = coedge.sense === 'forward' ? curve.controlPoints[0] : curve.controlPoints[1];
        const p1 = coedge.sense === 'forward' ? curve.controlPoints[1] : curve.controlPoints[0];
        const a: XY = [p0[0], p0[1]], b: XY = [p1[0], p1[1]];
        poly.push(a);
        if (distSqPointToSegment2(center, a, b) <= minClearanceSq) return false;
      } else {
        const [t0, t1] = curveDomain(curve), evalC = curveEvaluator(curve);
        let chordSpan = 0;
        for (let i = 1; i < curve.controlPoints.length; i++) {
          const prev = curve.controlPoints[i - 1], curr = curve.controlPoints[i];
          chordSpan += Math.hypot(curr[0] - prev[0], curr[1] - prev[1]);
        }
        const n = Math.min(512, Math.max(64, 16 * Math.max(1, curve.controlPoints.length - 1), Math.ceil(chordSpan / Math.max(0.25, radius * 0.5))));
        const pts: XY[] = new Array(n + 1);
        const dists: number[] = new Array(n + 1);
        for (let i = 0; i <= n; i++) {
          const t = t0 + (t1 - t0) * i / n, p = evalC(t);
          pts[i] = [p[0], p[1]];
          dists[i] = (p[0] - center[0]) ** 2 + (p[1] - center[1]) ** 2;
          if (dists[i] <= minClearanceSq) return false;
        }
        for (let i = 0; i < n; i++) {
          if (distSqPointToSegment2(center, pts[i], pts[i + 1]) <= minClearanceSq) return false;
        }
        for (let i = 0; i <= n; i++) {
          const prev = i > 0 ? dists[i - 1] : Infinity, next = i < n ? dists[i + 1] : Infinity;
          if (dists[i] <= prev && dists[i] <= next) {
            const lo = t0 + (t1 - t0) * Math.max(0, i - 1) / n;
            const hi = t0 + (t1 - t0) * Math.min(n, i + 1) / n;
            if (refineCurveMinDistSq2(evalC, center, lo, hi) <= minClearanceSq) return false;
          }
        }
        if (coedge.sense === 'forward') {
          for (let i = 0; i < n; i++) poly.push(pts[i]);
        } else {
          for (let i = n; i > 0; i--) poly.push(pts[i]);
        }
      }
    }

    const inside = pointInPolygon2(center, poly);
    if (loop.kind === 'outer' && !inside) return false;
    if (loop.kind === 'inner' && inside) return false;
  }

  return hasOuter;
}

/** One closed solid, one named +Z planar face, and one complete native cylinder/cone 118° cutter. */
export function blindDrillHoleOperation(f: CadPartFeature & Record<string, unknown>, t: Tools, k: Helpers): () => Result {
  const { at, dim, xy, fail } = t;
  const fields = new Set(['id', 'kind', 'target', 'center', 'radius', 'depth', 'face', 'pointAngle', 'suppressed']);
  if (Object.keys(f).some(key => !fields.has(key))) return fail('INPUT', 'Blind drill hole contains an unsupported field.');
  const target = t.solids(f.target, 'blind drill target');
  const unsupported = () => fail('CAPABILITY', 'Blind drill hole needs one closed solid with a named +Z planar face.');
  if (target.length !== 1) return unsupported();
  const stock = target[0];
  if (typeof f.face !== 'string' || !f.face)
    return fail('REFERENCE', 'Blind drill hole requires a named +Z planar face.');
  // Read native geometry without filling a cache on the captured Part.
  const targetId = typeof f.target === 'string' ? f.target.split('/')[0] : at;
  const parent = k.brepOf({ solid: stock.solid }, targetId);
  if (parent.bodies.length !== 1 || parent.bodies[0].kind !== 'solid' || parent.shells.length !== 1 || !parent.shells[0].closed)
    return unsupported();
  const faces = parent.faces.filter(face => face.name === f.face);
  const plane = faces.length === 1 ? faceGeometry(faces[0]) : undefined;
  if (faces.length !== 1 || plane?.kind !== 'plane'
    || Math.abs(plane.n[0]) > 1e-9 || Math.abs(plane.n[1]) > 1e-9 || Math.abs(plane.n[2] - 1) > 1e-9)
    return fail('REFERENCE', 'Blind drill hole requires a named +Z planar face.');
  const zTop = plane.o[2], box = k.bounds(stock.solid), zMin = box.min[2], zMax = box.max[2];
  if (![zTop, zMin, zMax].every(Number.isFinite)) return unsupported();
  const center = xy(f.center as CadPartPoint2, 'center'), radius = dim(f.radius as CadPartDim, 'radius', true), depth = dim(f.depth as CadPartDim, 'depth', true);
  if (radius < ExtrudedProfileLimits.minimumRadiusMM || depth < ExtrudedProfileLimits.minimumLengthMM)
    return fail('PARAMETER', 'Blind drill hole needs radius at least 0.01 mm and full-diameter depth at least 0.0001 mm.');
  const pointAngle = f.pointAngle === undefined ? 118 : Number(f.pointAngle);
  if (typeof f.pointAngle !== 'undefined' && (typeof f.pointAngle !== 'number' || !Number.isFinite(pointAngle) || pointAngle < 60 || pointAngle > 170)) {
    return fail('PARAMETER', 'Blind drill pointAngle must be a finite number between 60° and 170°.');
  }
  const tipHeight = blindDrillPointHeight(radius, pointAngle), reach = depth + tipHeight, margin = 10 * CadNumericPolicy.linearTolerance;
  if (!circleStrictlyInsidePlanarZFace(parent, faces[0], center, radius, margin))
    return fail('GEOMETRY', 'Blind drill hole needs its complete circular rim strictly inside the target top face.');
  if (!(zTop - zMin - reach > margin))
    return fail('GEOMETRY', `Blind drill hole would reach the bottom: full-diameter depth ${depth} mm plus the ${pointAngle}° point ${tipHeight} mm needs more stock thickness.`);
  const free = zMax > zTop + 1e-9 ? k.clearanceAbove(parent, 2, 1, zTop, center, radius) : Infinity;
  if (free < OBSTRUCTION_MM)
    return fail('GEOMETRY', `[OBSTRUCTED_ABOVE] material ${+free.toPrecision(3)} mm above ${f.face} over the blind drill hole at (${center[0]}, ${center[1]}): a blind drill hole from that face would cut it`);
  const parentCheck = checkBrep(parent);
  const parentGenus = parentCheck.topology.length === 1 ? parentCheck.topology[0].genus : null;
  if (!parentCheck.valid || parentCheck.topology.length !== 1 || parentCheck.topology[0].shells !== 1 || parentGenus === null)
    return unsupported();
  const targetFaceName = f.face;
  // These checks precede tool creation and every Boolean, including parameter reevaluation.
  return () => {
    const over = Math.min(1, .01 * depth, free / 2), toolId = `${at}_tool`;
    const tool = revolveProfile({ id: toolId, profile: [[0, -over], [radius, -over], [radius, depth], [0, reach]]
      .map<ProfileSegmentInput>(([x, y]) => ({ kind: 'line', start: [x, y] })),
    axis: { origin: [0, 0], direction: [0, 1] }, angle: 360, sideTags: ['entry', 'wall', 'point', 'axis'] });
    const placed = transformBrep(tool, { matrix: [1, 0, 0, 0, 0, 1, 0, -1, 0], offset: [center[0], center[1], zTop] },
      name => name.replaceAll(`${toolId}.side[entry]`, `${at}.entry`).replaceAll(`${toolId}.side[wall]`, `${at}.wall`)
        .replaceAll(`${toolId}.side[point]`, `${at}.point`).replaceAll(`${toolId}.side[axis]`, `${at}.axis`));
    const toolCheck = checkBrep(placed, { strict: true });
    if (!toolCheck.valid || toolCheck.topology.length !== 1 || toolCheck.topology[0].shells !== 1 || toolCheck.topology[0].genus !== 0)
      return fail('GEOMETRY', 'Blind drill hole could not form one strict native cutter with a complete conical point.');
    const result = k.boolean(stock.solid, { kind: 'brep', brep: placed }, 'difference', at);
    const brep = k.brepOf({ solid: result }, at), check = checkBrep(brep, { strict: true });
    if (!check.valid || check.topology.length !== 1 || check.topology[0].shells !== 1
      || brep.bodies.length !== 1 || brep.bodies[0].kind !== 'solid')
      return fail('GEOMETRY', 'Blind drill hole did not retain one strict closed solid with a blind conical point.');
    const apexZ = zTop - reach;
    const hasApex = brep.vertices.some(vertex => Math.hypot(vertex.point[0] - center[0], vertex.point[1] - center[1], vertex.point[2] - apexZ) <= margin);
    if (!hasApex)
      return fail('GEOMETRY', `Blind drill hole would reach the bottom: full-diameter depth ${depth} mm plus the ${pointAngle}° point ${tipHeight} mm needs more stock thickness.`);
    const wallFaces = brep.faces.filter(face => face.name?.startsWith(`${at}.wall`));
    const pointFaces = brep.faces.filter(face => face.name?.startsWith(`${at}.point`));
    if (check.topology[0].genus !== parentGenus || wallFaces.length !== 2 || pointFaces.length !== 2)
      return fail('GEOMETRY', 'Blind drill hole did not retain one strict closed solid with a blind conical point.');
    // Ensure the conical point and cylindrical bore remain strictly internal (no side-wall or cavity breakthrough).
    const faceById = new Map(brep.faces.map(face => [face.id, face]));
    const faceByLoop = new Map(brep.loops.map(loop => [loop.id, faceById.get(loop.face)]));
    const wallIds = new Set(wallFaces.map(face => face.id));
    const pointIds = new Set(pointFaces.map(face => face.id));
    const edgeFaces = new Map<string, Set<string>>();
    for (const coedge of brep.coedges) {
      const owner = faceByLoop.get(coedge.loop);
      if (!owner) continue;
      let owners = edgeFaces.get(coedge.edge);
      if (!owners) { owners = new Set(); edgeFaces.set(coedge.edge, owners); }
      owners.add(owner.id);
    }
    for (const owners of edgeFaces.values()) {
      let touchesPoint = false, touchesWall = false;
      for (const id of owners) {
        if (pointIds.has(id)) touchesPoint = true;
        if (wallIds.has(id)) touchesWall = true;
      }
      if (touchesPoint) {
        for (const id of owners) {
          if (!pointIds.has(id) && !wallIds.has(id))
            return fail('GEOMETRY', 'Blind drill hole did not retain one strict closed solid with a blind conical point.');
        }
      } else if (touchesWall) {
        for (const id of owners) {
          if (!wallIds.has(id) && !pointIds.has(id) && faceById.get(id)?.name !== targetFaceName)
            return fail('GEOMETRY', 'Blind drill hole did not retain one strict closed solid with a blind conical point.');
        }
      }
    }
    return {
      kind: 'solid',
      parts: [{
        solid: result,
        patternSteps: [{ op: 'difference', solid: { kind: 'brep', brep: placed } }],
        holeAxis: { origin: [center[0], center[1], zTop], dir: [0, 0, -1] },
      }],
    };
  };
}
