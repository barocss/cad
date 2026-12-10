import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateCadPart, lineCurve, type Curve, type Surface } from '@barocss/cad';
import { explodeProjectionItems, projectGeometry, type ProjectionItem } from '../src/index.js';

function makePlaneSurface(z: number, x0: number, x1: number): Surface {
  return {
    id: `surf_${z}`,
    kind: 'surface',
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [[x0, 0, z], [x0, 20, z]],
      [[x1, 0, z], [x1, 20, z]],
    ],
    weights: [
      [1, 1],
      [1, 1],
    ],
  };
}

test('explodeProjectionItems explodes brep, mesh, surface, and curve items immutably (#2961)', () => {
  const brep = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [-30, 0], max: [-10, 20] },
      { id: 'b', kind: 'extrude', sketch: 's', height: 10 },
    ],
  }).outputs[0].brep;

  const meshPositions = new Float64Array([
    10, 0, 0, 30, 0, 0, 30, 20, 0,
    10, 0, 0, 30, 20, 0, 10, 20, 0,
  ]);
  const meshIndices = new Uint32Array([0, 1, 2, 3, 4, 5]);
  const surface = makePlaneSurface(20, 40, 60);
  const curve: Curve = lineCurve('guide', [-50, 10, 5], [-40, 10, 5]);

  const items: ProjectionItem[] = [
    { id: 'solid', kind: 'brep', brep },
    { id: 'tri', kind: 'mesh', positions: meshPositions, indices: meshIndices, open: true },
    { id: 'sheet', kind: 'surface', surface },
    { id: 'wire', kind: 'curve', curve },
    { id: 'muted', kind: 'hidden' },
  ];

  const meshBefore = Array.from(meshPositions);
  const surfBefore = JSON.stringify(surface.controlPoints);
  const curveBefore = JSON.stringify(curve.controlPoints);

  const exploded = explodeProjectionItems(items, { explodeFactor: 1.0 });

  // Original inputs must remain untouched.
  assert.deepEqual(Array.from(meshPositions), meshBefore);
  assert.equal(JSON.stringify(surface.controlPoints), surfBefore);
  assert.equal(JSON.stringify(curve.controlPoints), curveBefore);

  // Every non-hidden geometry kind must actually move outward from the shared centroid.
  const origProj = projectGeometry(items, { view: 'front' });
  const explProj = projectGeometry(exploded, { view: 'front' });
  const origSpanX = origProj.views[0].projection.max[0] - origProj.views[0].projection.min[0];
  const explSpanX = explProj.views[0].projection.max[0] - explProj.views[0].projection.min[0];
  assert.ok(explSpanX > origSpanX + 20, `expected mixed exploded span (${explSpanX}) > original (${origSpanX}) + 20`);

  const expMesh = exploded.find(i => i.id === 'tri');
  assert.equal(expMesh?.kind, 'mesh');
  assert.notDeepEqual(Array.from(expMesh.positions), meshBefore, 'mesh positions should translate');

  const expSurf = exploded.find(i => i.id === 'sheet');
  assert.equal(expSurf?.kind, 'surface');
  assert.notEqual(JSON.stringify(expSurf.surface.controlPoints), surfBefore, 'surface control points should translate');

  const expCurve = exploded.find(i => i.id === 'wire');
  assert.equal(expCurve?.kind, 'curve');
  assert.notEqual(JSON.stringify(expCurve.curve.controlPoints), curveBefore, 'curve control points should translate');

  const expHidden = exploded.find(i => i.id === 'muted');
  assert.equal(expHidden?.kind, 'hidden');
});
