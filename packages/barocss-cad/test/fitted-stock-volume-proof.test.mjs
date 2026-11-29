import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { evaluateCadPart } from '../dist/index.js';
import { prepareFittedStockInteriorProof } from '../dist/brep/fitted-stock-volume-proof.js';

const document = JSON.parse(readFileSync(new URL('./fixtures/fitted-helix-terminal-fillet.json', import.meta.url), 'utf8'));
const [{ brep: stock }] = evaluateCadPart(document).outputs;
// The Boolean's original interior point for the small blend piece at the first rim, radius 0.15 mm.
// An independent inverse of its stored coefficients puts it at [0.9999752876, 0.0013531778, 0.9990710722].
const blendPiecePoint = [20.608241810098107, 0.12975893181608397, 23.85906458341238];

test('the original fitted stock certifies the missed interior point and excludes its native boundary', () => {
  const inside = prepareFittedStockInteriorProof(stock);
  assert.ok(inside);
  assert.equal(inside(blendPiecePoint), true);
  assert.equal(inside([200, -200, 200]), false);
  for (const vertex of stock.vertices) assert.equal(inside(vertex.point), false, vertex.id);
});

test('the fitted volume proof requires the whole original closed shell with its finite trims', () => {
  const renamed = { ...stock, faces: stock.faces.map(face => ({ ...face, name: 'Unrelated label' })) };
  assert.equal(prepareFittedStockInteriorProof(renamed)?.(blendPiecePoint), true);

  const missingTrim = { ...stock, coedges: stock.coedges.map((use, i) => i === 0 ? { ...use, pcurve: undefined } : use) };
  assert.equal(prepareFittedStockInteriorProof(missingTrim), undefined);

  const open = { ...stock, shells: stock.shells.map(shell => ({ ...shell, closed: false })) };
  assert.equal(prepareFittedStockInteriorProof(open), undefined);

  const wrongDirection = { ...stock, faces: stock.faces.map((face, i) => i === 0
    ? { ...face, sense: face.sense === 'forward' ? 'reversed' : 'forward' } : face) };
  assert.equal(prepareFittedStockInteriorProof(wrongDirection), undefined);
});
