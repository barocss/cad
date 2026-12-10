import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { compileCadModel } from '@barocss/cad';
import { projectDirectGeometry, projectModel, projectionGeometryFromDirect, ProjectionSourceError } from '../src/index.js';
const source = '@model fixture {version:0;length-unit:mm;@curve #line {type:nurbs;degree:1;knots:[0,0,1,1];control-points:[[0,0,0],[10,0,0]];weights:[1,1];}}';
const data = () => ({ sources: { source }, objects: [{ id: 'shown', source: 'source', geometry: 'line' }, { id: 'hidden', source: 'missing', geometry: 'missing', hidden: true }] });

test('Direct resolves visible source geometry and preserves deliberately hidden references', () => {
  const input = data(), before = JSON.stringify(input);
  const items = projectionGeometryFromDirect(input);
  assert.deepEqual(items.map(item => [item.id, item.kind]), [['shown', 'curve'], ['hidden', 'hidden']]);
  const document = projectDirectGeometry(input, { view: 'top' });
  assert.equal(document.complete, true);
  assert.equal(document.coverage.find(item => item.id === 'shown')?.status, 'projected');
  assert.equal(document.coverage.find(item => item.id === 'hidden')?.skipped, true);
  assert.ok(document.views[0].projection.edges.some(edge => edge.name.startsWith('shown/')));
  assert.equal(JSON.stringify(input), before);
});

test('Direct source errors reject atomically with visible object identity, including permissive scene mode', () => {
  for (const bad of [
    { id: 'missing-source', source: 'absent', geometry: 'line' },
    { id: 'missing-geometry', source: 'source', geometry: 'absent' },
    { id: 'malformed', source: 'bad', geometry: 'line' },
  ]) {
    const input = { sources: { source, bad: '@model broken {' }, objects: [...data().objects, bad] };
    assert.throws(() => projectDirectGeometry(input, { strict: false }), (error: unknown) => error instanceof ProjectionSourceError && error.issues.some(issue => issue.id === bad.id));
  }
});

test('compiled geometry Model uses the same mixed-scene projection contract', () => {
  const compiled = compileCadModel(source, { sourceVersion: 0 });
  assert.ok(compiled.ok);
  const document = projectModel(compiled.model, { view: 'top' });
  assert.equal(document.complete, true);
  assert.equal(document.coverage.length, 1);
  assert.ok(document.views[0].projection.edges.some(edge => edge.pieces.some(piece => piece.visible)));
});
