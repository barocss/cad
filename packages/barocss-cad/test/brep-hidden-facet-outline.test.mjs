import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep, evaluateCadPart, facetBrepFromTriangles, outputOf, projectBrepHiddenLines, tessellateBrep, transformBrep } from '../dist/index.js';

const options = { segmentsPerQuarter: 12 }, view = { toward: [275, -420, 235], up: [0, 0, 1] };

// Match the two original vertex streams in facet-brep.test.mjs.
function sphere(r, n, m) {
  const positions = [0, 0, -r], indices = [];
  for (let j = 1; j < m; j++) {
    const phi = -Math.PI / 2 + Math.PI * j / m;
    for (let i = 0; i < n; i++) {
      const th = 2 * Math.PI * i / n;
      positions.push(r * Math.cos(phi) * Math.cos(th), r * Math.cos(phi) * Math.sin(th), r * Math.sin(phi));
    }
  }
  positions.push(0, 0, r);
  const top = positions.length / 3 - 1, at = (j, i) => 1 + (j - 1) * n + (i % n);
  for (let i = 0; i < n; i++) indices.push(0, at(1, i + 1), at(1, i));
  for (let j = 1; j < m - 1; j++) for (let i = 0; i < n; i++) {
    indices.push(at(j, i), at(j, i + 1), at(j + 1, i + 1), at(j, i), at(j + 1, i + 1), at(j + 1, i));
  }
  for (let i = 0; i < n; i++) indices.push(at(m - 1, i), at(m - 1, i + 1), top);
  return { positions, indices };
}

const turn = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);

function hull(mesh, projection) {
  const points = new Map();
  for (const face of mesh.faces) {
    if (face.kind !== 'facet') continue;
    for (let j = face.vertexOffset; j < face.vertexOffset + face.vertexCount; j++) {
      const p = Array.from(mesh.positions.subarray(j * 3, j * 3 + 3));
      const xy = [dot(p, projection.right), dot(p, projection.up)];
      points.set(xy.join(','), xy);
    }
  }
  const ordered = [...points.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = input => {
    const result = [];
    for (const point of input) {
      while (result.length > 1 && turn(result.at(-2), result.at(-1), point) <= 0) result.pop();
      result.push(point);
    }
    return result.slice(0, -1);
  };
  return [...half(ordered), ...half(ordered.reverse())];
}

function strokes(projection) {
  return projection.edges.filter(e => e.kind === 'silhouette' && e.name.includes('.region')).flatMap(edge =>
    edge.pieces.filter(p => p.visible && p.ink !== false && p.curve.kind === 'polyline').flatMap(({ curve }) =>
      curve.points.slice(1).map((b, i) => [curve.points[i], b])));
}

function parameter(a, b, p) {
  const dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy);
  if (length === 0 || Math.abs(turn(a, b, p)) > 1e-9 * length) return undefined;
  const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (length * length);
  return t >= -1e-7 && t <= 1 + 1e-7 ? t : undefined;
}

function outlineCovered(points, lines) {
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    const intervals = lines.flatMap(([p, q]) => {
      const s = parameter(a, b, p), t = parameter(a, b, q);
      return s === undefined || t === undefined ? [] : [[Math.min(s, t), Math.max(s, t)]];
    }).sort((x, y) => x[0] - y[0]);
    let covered = 0;
    for (const [start, end] of intervals) {
      if (start > covered + 1e-7) break;
      covered = Math.max(covered, end);
    }
    assert.ok(covered >= 1 - 1e-7, `missing polygon outline span ${a} to ${b}`);
  }
}

test('facet outlines cover the complete native sphere and drilled-sphere projection', () => {
  const small = sphere(10, 24, 12), large = sphere(10, 160, 80);
  const closed = facetBrepFromTriangles(small.positions, small.indices, { id: 's' });
  const drilled = outputOf(evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [
    { id: 'm', kind: 'mesh', ...large, representation: 'facets' },
    { id: 'h', kind: 'hole', target: 'm', center: [0.3, 0.2], radius: 1.5 },
  ] }), 'h').brep;
  for (const [body, expected] of [[closed, 40], [drilled, 278]]) {
    assert.ok(checkBrep(body, { strict: true }).valid);
    const mesh = tessellateBrep(body, options), projected = projectBrepHiddenLines([body], view, options);
    const contour = hull(mesh, projected), lines = strokes(projected);
    assert.equal(contour.length, expected);
    outlineCovered(contour, lines);
    for (const [p, q] of lines) {
      assert.ok(contour.some((a, i) => {
        const b = contour[(i + 1) % contour.length];
        return parameter(a, b, p) !== undefined && parameter(a, b, q) !== undefined;
      }), 'every facet silhouette segment stays on the native projected boundary');
    }
  }
});

test('a foreign body still covers a facet contour when it is in front', () => {
  const mesh = sphere(10, 24, 12), body = facetBrepFromTriangles(mesh.positions, mesh.indices, { id: 's' });
  const projected = projectBrepHiddenLines([body], view, options);
  const contour = hull(tessellateBrep(body, options), projected);
  const target = contour[0].map((x, i) => (x + contour[1][i]) / 2);
  const box = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [
    { id: 'p', kind: 'sketch', profile: 'rectangle', min: [-1, -1], max: [1, 1] },
    { id: 'cover', kind: 'extrude', sketch: 'p', height: 1 },
  ] }).outputs[0].brep;
  const { right, up, toward } = projected;
  const face = [0, 1, 2].flatMap(i => [right[i], up[i], toward[i]]);
  const placed = depth => transformBrep(box, { matrix: face, offset: right.map((x, i) => x * target[0] + up[i] * target[1] + toward[i] * depth) });
  const visibleAt = depth => strokes(projectBrepHiddenLines([body, placed(depth)], view, options))
    .some(([a, b]) => parameter(a, b, target) !== undefined);
  assert.equal(visibleAt(20), false);
  assert.equal(visibleAt(-20), true);
});
