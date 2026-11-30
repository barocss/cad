import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep, evaluateCadPart, evaluateCurve, projectBrepHiddenLines, transformBrep } from '../dist/index.js';

const part = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
const view = { toward: [275, -420, 235], up: [0, 0, 1] };
const options = { segmentsPerQuarter: 12 };
const loft = () => evaluateCadPart(part([
  { id: 'a', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 8 },
  { id: 'b', kind: 'sketch', profile: 'rectangle', min: [-5, -5], max: [5, 5] },
  { id: 'c', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 4 },
  { id: 'L', kind: 'loft', smooth: true, sections: [{ sketch: 'a', z: 0 }, { sketch: 'b', z: 8 }, { sketch: 'c', z: 14 }] },
])).outputs[0].brep;
const screen = (point, drawing) => [drawing.right, drawing.up].map(axis => axis.reduce((sum, x, i) => sum + x * point[i], 0));
const endpoint = (arc, t) => arc.center.map((x, i) => x + arc.u[i] * Math.cos(t) + arc.v[i] * Math.sin(t));

function visibleAt(drawing, rimName, p) {
  const xy = screen(p, drawing);
  return drawing.edges.find(e => e.name === rimName).pieces.some(({ visible, curve }) => {
    if (!visible || curve.kind !== 'arc') return false;
    const [x, y] = xy.map((z, i) => z - curve.center[i]);
    const [u, v] = [curve.u, curve.v], det = u[0] * v[1] - u[1] * v[0];
    const t = Math.atan2((u[0] * y - u[1] * x) / det, (x * v[1] - y * v[0]) / det);
    return [t - 2 * Math.PI, t, t + 2 * Math.PI].some(a => a > curve.t0 && a < curve.t1);
  });
}

test('the original smooth circle-square-circle Loft rim meets both native horizon points', () => {
  const solid = loft(), drawing = projectBrepHiddenLines([solid], view, options);
  assert.ok(checkBrep(solid, { strict: true }).valid);
  const junctions = [
    { rimName: 'L.bottom|L.side0', silhouette: 'L.side0~sil1', isStart: false, root: 0.5336188549258809, front: 0.52, rear: 0.55 },
    { rimName: 'L.bottom|L.side2', silhouette: 'L.side2~sil0', isStart: true, root: 0.22189427896660036, front: 0.24, rear: 0.20 },
  ];
  for (const { rimName, silhouette, isStart, root, front, rear } of junctions) {
    const { curve } = solid.edges.find(e => e.name === rimName);
    const tangent = screen(evaluateCurve(curve, root), drawing);
    const arcs = drawing.edges.find(e => e.name === rimName).pieces.filter(p => p.visible).map(p => p.curve);
    const contour = drawing.edges.find(e => e.name === silhouette).pieces.filter(p => p.visible).at(isStart ? 0 : -1).curve;
    const [x, y] = contour.points.at(isStart ? 0 : -1);
    assert.ok(Math.hypot(x - tangent[0], y - tangent[1]) < 1e-9);
    assert.ok(arcs.some(arc => [arc.t0, arc.t1].some(t => {
      const [ex, ey] = endpoint(arc, t);
      return Math.hypot(ex - tangent[0], ey - tangent[1]) < 1e-9;
    })));
    assert.ok(visibleAt(drawing, rimName, evaluateCurve(curve, front)));
    assert.ok(!visibleAt(drawing, rimName, evaluateCurve(curve, rear)));
  }
});

test('a foreign solid still hides a front-facing Loft rim witness', () => {
  const solid = loft(), drawing = projectBrepHiddenLines([solid], view, options), rim = 'L.bottom|L.side0';
  const witness = evaluateCurve(solid.edges.find(e => e.name === rim).curve, 0.52);
  const box = evaluateCadPart(part([
    { id: 'p', kind: 'sketch', profile: 'rectangle', min: [-0.5, -0.5], max: [0.5, 0.5] },
    { id: 'cover', kind: 'extrude', sketch: 'p', height: 1 },
  ])).outputs[0].brep;
  const { right, up, toward } = drawing, matrix = [0, 1, 2].flatMap(i => [right[i], up[i], toward[i]]);
  const visible = depth => {
    const placed = transformBrep(box, { matrix, offset: toward.map((x, i) => witness[i] + x * depth) });
    return visibleAt(projectBrepHiddenLines([solid, placed], view, options), rim, witness);
  };
  assert.equal(visible(20), false);
  assert.equal(visible(-20), true);
});
