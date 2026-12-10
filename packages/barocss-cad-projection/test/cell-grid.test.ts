import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart, type CadPartFeature } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

function evalStrict(features: readonly CadPartFeature[]) {
  const res = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
  assert.equal(res.outputs.length, 1);
  const brep = res.outputs[0].brep;
  const check = checkBrep(brep, { strict: true });
  assert.equal(check.valid, true, check.issues.join('; '));
  return [brep];
}

test('cell-grid (raised diamond knurl + through hex cut): four-view projection and SVG output', () => {
  const breps = evalStrict([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 50] },
    { id: 'plate', kind: 'extrude', sketch: 'sk', height: 8 },
    {
      id: 'knurl',
      kind: 'cell-grid',
      target: 'plate',
      face: 'plate.top',
      mode: 'raised',
      cellShape: 'diamond',
      cellSize: 3.5,
      wallWidth: 1.5,
      depth: 1.2,
      draft: 8,
      boundary: 'rectangle',
      center: [24, 25],
      width: 28,
      height: 36,
      margin: 2,
    },
    {
      id: 'ventGrid',
      kind: 'cell-grid',
      target: 'knurl',
      face: 'plate.top',
      mode: 'cut',
      cellShape: 'hex',
      cellSize: 4,
      wallWidth: 2,
      through: true,
      boundary: 'rectangle',
      center: [58, 25],
      width: 28,
      height: 36,
      margin: 2,
    },
  ]);

  const doc = projectFourViews(breps);
  assert.deepEqual(doc.views.map(v => v.id), ['front', 'top', 'right', 'iso']);
  assert.deepEqual(doc.diagnostics, []);

  for (const view of doc.views) {
    const visiblePieces = view.projection.edges.flatMap(e => e.pieces).filter(p => p.visible && p.ink !== false);
    assert.ok(visiblePieces.length >= 8, `${view.id} expected projected visible pieces, got ${visiblePieces.length}`);
  }
  const svg = renderSvg(doc, { hiddenLines: true });
  assert.ok(svg.includes('<svg') && svg.includes('</svg>'), 'expected valid SVG geometry');
});
