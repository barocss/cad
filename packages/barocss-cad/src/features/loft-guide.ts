// Bounded seam guides add only transverse Bezier displacement on strictly ordered cap planes.
// Quadratic poles use the cap midplane; cubic poles use the one-third and two-third planes.
import { brepInput } from '../brep/brep-core.js';
import { ExtrudedProfileLimits } from './extruded-profile-solid.js';
import type { loftSolid, LoftInput } from './loft.js';
import type { LoftNurbsGuideInput } from './loft-nurbs-guide.js';
import type { Point } from '../types.js';
import { dist, dot } from '../core/vec3.js';

import { isFiniteNum, isPlainRecord } from '../core/kernel-ssot-utils.js';

const fail = (detail: string): never => { brepInput(`loft: quadratic guide ${detail}`); };

function guideTolerance(start: Point, end: Point): number {
  const scale = Math.max(
    1,
    dist(start, end),
    Math.hypot(start[0], start[1], start[2]),
    Math.hypot(end[0], end[1], end[2]),
  );
  return 1e-9 * scale;
}

export function admitLoftGuide(value: unknown, start: Point, end: Point, normal: Point, endpointDetail = 'endpoints must exactly match the two cap +X seams') {
  if (!isPlainRecord(value)) return fail('must be one explicit guide object');
  const g = value as Record<string, unknown>;
  const tol = guideTolerance(start, end);
  const normalLen = Math.hypot(normal[0], normal[1], normal[2]) || 1;
  const invN2 = 1 / (normalLen * normalLen);
  if (g.kind === 'cubic-bezier') {
    const cubicFail = (detail: string): never => { brepInput(`loft: cubic guide ${detail}`); };
    if (Object.keys(g).length !== 2 || !Object.hasOwn(g, 'kind') || !Object.hasOwn(g, 'controlPoints')) return cubicFail('needs exactly kind cubic-bezier and controlPoints');
    if (!Array.isArray(g.controlPoints) || g.controlPoints.length !== 4) return cubicFail('needs exactly four world control points');
    const controls = Array.from(g.controlPoints, (p: unknown): Point => {
      if (!Array.isArray(p) || p.length !== 3 || ![0, 1, 2].every(i => typeof p[i] === 'number' && Number.isFinite(p[i]) && Math.abs(p[i]) <= ExtrudedProfileLimits.coordinateMM)) return cubicFail('needs finite three-component points within the existing coordinate range');
      return [...p] as Point;
    });
    if (dist(start, controls[3]) <= tol && dist(end, controls[0]) <= tol) controls.reverse();
    if (dist(start, controls[0]) > tol || dist(end, controls[3]) > tol) return cubicFail(endpointDetail);
    const offsets = [1, 2].map(i => controls[i].map((x, c) => x - (start[c] + (end[c] - start[c]) * (i / 3))) as Point);
    for (let i = 0; i < 2; i++) {
      const normalErr = dot(normal, offsets[i]);
      if (Math.abs(normalErr) > tol * normalLen) return cubicFail(`control ${i + 1} must lie exactly on the cap fraction ${i + 1}/3 plane`);
      if (normalErr !== 0) {
        offsets[i] = [
          offsets[i][0] - normalErr * invN2 * normal[0],
          offsets[i][1] - normalErr * invN2 * normal[1],
          offsets[i][2] - normalErr * invN2 * normal[2],
        ];
      }
    }
    return {
      degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1],
      // Keep authored seam poles, translating the other rulings by their linear cap offsets.
      controls: (lo: Point, hi: Point): Point[] => [lo, ...[1, 2].map(i => controls[i].map((x, c) => x + (1 - i / 3) * (lo[c] - start[c]) + (i / 3) * (hi[c] - end[c])) as Point), hi],
      offset: (t: number): Point => offsets[0].map((x, c) => 3 * t * (1 - t) * (1 - t) * x + 3 * t * t * (1 - t) * offsets[1][c]) as Point,
    };
  }
  if (Object.keys(g).length !== 2 || !Object.hasOwn(g, 'kind') || !Object.hasOwn(g, 'controlPoints') || g.kind !== 'quadratic-bezier') return fail('needs exactly kind quadratic-bezier and controlPoints');
  if (!Array.isArray(g.controlPoints) || g.controlPoints.length !== 3) return fail('needs exactly three world control points');
  const controls = g.controlPoints.map((p: unknown): Point => {
    if (!Array.isArray(p) || p.length !== 3 || !p.every(x => isFiniteNum(x) && Math.abs(x) <= ExtrudedProfileLimits.coordinateMM)) return fail('needs finite three-component points within the existing coordinate range');
    return [...p] as Point;
  });
  if (dist(start, controls[2]) <= tol && dist(end, controls[0]) <= tol) controls.reverse();
  if (dist(start, controls[0]) > tol || dist(end, controls[2]) > tol) return fail(endpointDetail);
  let d = controls[1].map((x, c) => x - (start[c] + end[c]) / 2) as Point;
  const normalErr = dot(normal, d);
  if (Math.abs(normalErr) > tol * normalLen) return fail('middle control must lie exactly on the cap midplane');
  if (normalErr !== 0) {
    d = [
      d[0] - normalErr * invN2 * normal[0],
      d[1] - normalErr * invN2 * normal[1],
      d[2] - normalErr * invN2 * normal[2],
    ];
  }
  const middle = (lo: Point, hi: Point): Point => controls[1].map((x, c) => x + ((lo[c] - start[c]) + (hi[c] - end[c])) / 2) as Point;
  return {
    degree: 2, knots: [0, 0, 0, 1, 1, 1],
    /** The seam itself keeps the authored middle pole exactly; no fit or projection. */
    controls: (lo: Point, hi: Point): Point[] => [lo, middle(lo, hi), hi],
    /** Q(t) minus the straight seam: 2t(1-t) times its transverse middle-pole offset. */
    offset: (t: number): Point => d.map(x => 2 * t * (1 - t) * x) as Point,
  };
}

// Internal callback only: public LoftInput and loftSolid retain their existing signatures.
export type LoftGuide = ReturnType<typeof admitLoftGuide>;
export type LoftGuideFactory = (start: Point, end: Point) => LoftGuide;
export type LoftLegacyBuilder = (input: LoftInput, guide?: LoftGuideFactory, nurbsGuide?: LoftNurbsGuideInput) => ReturnType<typeof loftSolid>;
