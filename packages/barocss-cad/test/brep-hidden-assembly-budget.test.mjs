import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { evaluateCadPart, projectBrepHiddenLines } from '../dist/index.js';
import { circleSilhouetteSupport } from '../dist/brep/brep-hidden-circle-support.js';

const view = { toward: [275, -420, 235], up: [0, 0, 1] };
const load = rel => JSON.parse(readFileSync(resolve(import.meta.dirname, '..', rel), 'utf8')).input.partDocument;

test('multi-gear planetary assembly projects within the unchanged circular coefficient budget', () => {
  const snap = evaluateCadPart(load('conformance/r12b/accept-planetary.json'));
  const breps = snap.outputs.map(o => o.brep);
  assert.equal(breps.length, 5);
  const drawing = projectBrepHiddenLines(breps, view, { segmentsPerQuarter: 12 });
  assert.ok(drawing.edges.some(edge => edge.pieces.some(piece => piece.visible && piece.curve.kind === 'arc')));
});

test('cubicPlane skips non-planar high-pole helicoid faces without exhausting the circular work budget', () => {
  const snap = evaluateCadPart(load('conformance/r12b/accept-worm-reducer.json'));
  const support = circleSilhouetteSupport(view.toward);
  let nonPlanarChecked = 0;
  for (const out of snap.outputs) {
    for (const face of out.brep.faces) {
      if (face.surface.kind === 'surface' && face.surface.controlPoints.length * face.surface.controlPoints[0].length > 20) {
        assert.equal(support.cubicPlane(face), null);
        nonPlanarChecked++;
      }
    }
  }
  assert.ok(nonPlanarChecked > 500);
  assert.ok(support.queryBudget.snapshot().work < 500000);
});
