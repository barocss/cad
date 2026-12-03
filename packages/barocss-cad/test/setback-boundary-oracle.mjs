import assert from 'node:assert/strict';
import { curveDomain, evaluateCurve, evaluateSurface, surfaceD1Evaluator } from '../dist/index.js';

const sub = (a, b) => a.map((value, i) => value - b[i]);
const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);
const unit = a => a.map(value => value / Math.hypot(...a));
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

function adjacentNormal(analytic, point) {
  if (analytic.kind === 'plane') return analytic.normal;
  assert.equal(analytic.kind, 'cylinder');
  const radial = sub(point, analytic.origin);
  const height = dot(radial, analytic.axis);
  return unit(radial.map((value, i) => value - height * analytic.axis[i])).map(value => value * analytic.outward);
}

// These three fixtures have their bisector along Z. XY on their height graphs is affine.
// Recover UV from this fact and solve the two closest-point equations using analytic D1.
export function checkFourArmBoundaries(shape, patch, angularLimit) {
  const surface = patch.surface;
  const partials = surfaceD1Evaluator(surface);
  const origin = evaluateSurface(surface, 0, 0).slice(0, 2);
  const x = sub(evaluateSurface(surface, 1, 0).slice(0, 2), origin);
  const y = sub(evaluateSurface(surface, 0, 1).slice(0, 2), origin);
  const det = x[0] * y[1] - x[1] * y[0];
  assert.ok(Math.abs(det) > 0);
  const boundary = shape.loops.find(loop => loop.id === patch.loops[0]);
  assert.equal(boundary.coedges.length, 8);
  for (const id of boundary.coedges) {
    const use = shape.coedges.find(coedge => coedge.id === id);
    const twin = shape.coedges.find(coedge => coedge.id === use.twin);
    const neighbour = shape.faces.find(face => face.loops.includes(twin.loop));
    const edge = shape.edges.find(edge => edge.id === use.edge);
    const [lo, hi] = curveDomain(edge.curve);
    for (let i = 0; i <= 256; i++) {
      const point = evaluateCurve(edge.curve, lo + (hi - lo) * i / 256);
      const [a, b] = sub(point.slice(0, 2), origin);
      let u = (a * y[1] - b * y[0]) / det;
      let v = (x[0] * b - x[1] * a) / det;
      for (let iteration = 0; iteration < 6; iteration++) {
        const sample = partials(u, v);
        const r = sub(point, sample.point);
        const uu = dot(sample.du, sample.du), uv = dot(sample.du, sample.dv), vv = dot(sample.dv, sample.dv);
        const ru = dot(r, sample.du), rv = dot(r, sample.dv);
        const jacobian = uu * vv - uv * uv;
        assert.ok(jacobian > 0);
        u += (ru * vv - rv * uv) / jacobian;
        v += (rv * uu - ru * uv) / jacobian;
      }
      const sample = partials(u, v);
      const gap = Math.hypot(...sub(point, sample.point));
      assert.ok(gap <= edge.tolerance, edge.name + ' gap ' + gap + ' exceeds ' + edge.tolerance);
      const cosine = dot(adjacentNormal(neighbour.analytic, point), unit(cross(sample.du, sample.dv)));
      const degrees = Math.acos(Math.max(-1, Math.min(1, cosine))) * 180 / Math.PI;
      assert.ok(degrees <= angularLimit, edge.name + ' deviation ' + degrees + ' exceeds ' + angularLimit);
    }
  }
}
