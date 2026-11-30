import type { Brep } from '../brep/brep-core.js';
import { curveD1Evaluator } from '../core/derivatives.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import type { Curve, Point, Surface } from '../types.js';

/** Private carrier proof supplied only by the complete convex quarter-Sweep rim reader. */
export interface QuarterSweepContactProof {
  readonly radius: number;
  readonly roundoff: number;
  readonly center: Point;
  readonly axis: Point;
  readonly majorRadius: number;
  readonly capId: string;
  readonly wallIds: readonly string[];
  readonly capNormal: Point;
  readonly capPoint: Point;
  readonly capCenter: Point;
}

/** Exact arclength path of the reader's two complete native semicircles. */
export function quarterSweepRimPath(
  proof: QuarterSweepContactProof, loop: readonly { curve: Curve; reversed: boolean }[],
): { length: number; starts: number[]; at: (s: number) => { X: Point; t: Point } } | undefined {
  if (loop.length !== 2) return;
  const first = loop[0], curve = first.curve, parameter = first.reversed ? curve.knots[curve.controlPoints.length] : curve.knots[curve.degree];
  const start = curveD1Evaluator(curve)(parameter), radial = sub(start.point, proof.capCenter);
  if (!(len(radial) > 0 && len(start.derivative) > 0)) return;
  const u = unit(radial), across = unit(cross(proof.capNormal, u));
  const v = scale(across, dot(across, start.derivative) * (first.reversed ? -1 : 1) > 0 ? 1 : -1);
  const length = 2 * Math.PI * proof.radius;
  return {
    length, starts: [0, length / 2],
    at: s => {
      const remainder = s % length, angle = (remainder < 0 ? remainder + length : remainder) / proof.radius;
      const c = Math.cos(angle), sn = Math.sin(angle);
      return { X: add(proof.capCenter, scale(add(scale(u, c), scale(v, sn)), proof.radius)), t: add(scale(u, -sn), scale(v, c)) };
    },
  };
}

/** Outward normal and nearest carrier gap, from the reader's original plane/torus proof. */
export function quarterSweepContactAt(
  proof: QuarterSweepContactProof, owner: string, point: Point,
): { normal: Point; gap: number } | undefined {
  if (owner === proof.capId) return {
    normal: proof.capNormal,
    gap: Math.abs(dot(sub(point, proof.capPoint), proof.capNormal)),
  };
  if (!proof.wallIds.includes(owner)) return;
  const offset = sub(point, proof.center), planar = sub(offset, scale(proof.axis, dot(offset, proof.axis))), radial = len(planar);
  if (!(Number.isFinite(radial) && radial > 0)) return;
  const tube = sub(offset, scale(planar, proof.majorRadius / radial)), distance = len(tube);
  if (!(Number.isFinite(distance) && distance > 0)) return;
  return { normal: scale(tube, 1 / distance), gap: Math.abs(distance - proof.radius) };
}

/** Leave margin below the downstream 1e-7 support-tangent policy. */
export const QUARTER_CONTACT_TANGENT = 2.5e-8;

/** Finite span observations, not a continuous error certificate. */
export function quarterSweepContactFit(
  brep: Brep, id: string, proof: QuarterSweepContactProof,
  owners: readonly (readonly [string, string])[],
): { contact: number; tangent: number; samples: number } | undefined {
  const edges = new Map(brep.edges.map(edge => [edge.id, edge]));
  const faces = new Map(brep.faces.filter(face => face.surface.kind === 'surface').map(face => [(face.surface as Surface).id, face]));
  let contact = 0, tangent = 0, samples = 0;
  const same = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((x, i) => x === b[i]);
  for (let patch = 0; patch < owners.length; patch++) {
    const face = faces.get(`f4_${patch}`);
    if (!face || face.name !== `${id}.face` || face.surface.kind !== 'surface') return;
    const surface = face.surface as Surface;
    // The loft's A contact is u=1 (a0), and its B contact is u=0 (a4).
    for (const [corner, row, owner] of [[0, surface.controlPoints.length - 1, owners[patch][0]], [4, 0, owners[patch][1]]] as const) {
      const edge = edges.get(`a${corner}_${patch}`);
      if (!edge || !sameBoundary(edge.curve, surface, row)) return;
      if (owner !== proof.capId && !proof.wallIds.includes(owner)) return;
      const curve = edge.curve, at = curveD1Evaluator(curve), knots = Array.from(new Set(curve.knots));
      for (let k = 0; k < knots.length - 1; k++) {
        const lo = knots[k], hi = knots[k + 1];
        if (!(hi > lo)) return;
        // Endpoint evaluations are on this canonical edge. Chart seams are separate patches.
        for (let j = 0; j <= 8; j++) {
          const { point, derivative } = at(lo + (hi - lo) * j / 8), speed = len(derivative);
          if (!(Number.isFinite(speed) && speed > 0)) return;
          const support = quarterSweepContactAt(proof, owner, point);
          if (!support) return;
          const { normal, gap } = support;
          const eta = Math.abs(dot(normal, derivative)) / speed;
          if (!Number.isFinite(gap) || !Number.isFinite(eta)) return;
          contact = Math.max(contact, gap); tangent = Math.max(tangent, eta); samples++;
        }
      }
    }
  }
  return samples ? { contact, tangent, samples } : undefined;

  function sameBoundary(curve: Curve, surface: Surface, row: number): boolean {
    return curve.degree === surface.degreeV && same(curve.knots, surface.knotsV)
      && same(curve.weights, surface.weights[row])
      && curve.controlPoints.length === surface.controlPoints[row].length
      && curve.controlPoints.every((point, i) => same(point, surface.controlPoints[row][i]));
  }
}
