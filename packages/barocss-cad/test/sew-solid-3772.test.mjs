import test from 'node:test';
import assert from 'node:assert/strict';

import {
  brepMassProperties,
  checkBrep,
  sewSolid,
} from '../dist/index.js';

function makePlanarPatch(id, p00, p10, p01, p11) {
  return {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [p00, p01],
      [p10, p11],
    ],
    weights: [
      [1, 1],
      [1, 1],
    ],
  };
}

function makeUnitBoxSurfaces(L = 10) {
  return [
    makePlanarPatch('bottom', [0, 0, 0], [L, 0, 0], [0, L, 0], [L, L, 0]),
    makePlanarPatch('top', [0, 0, L], [L, 0, L], [0, L, L], [L, L, L]),
    makePlanarPatch('front', [0, 0, 0], [L, 0, 0], [0, 0, L], [L, 0, L]),
    makePlanarPatch('back', [0, L, 0], [L, L, 0], [0, L, L], [L, L, L]),
    makePlanarPatch('left', [0, 0, 0], [0, L, 0], [0, 0, L], [0, L, L]),
    makePlanarPatch('right', [L, 0, 0], [L, L, 0], [L, 0, L], [L, L, L]),
  ];
}

test('sewSolid (#3772): non-manifold 3-surface shared edge throws structured error in every surface ordering (never overwrites mate[i])', () => {
  const L = 10;
  const box6 = makeUnitBoxSurfaces(L);

  // Control: 6 valid box faces sew cleanly into a strict closed solid with volume 1000 mm^3
  const validSolid = sewSolid({ surfaces: box6, id: 'box6_ok' });
  assert.equal(checkBrep(validSolid, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(validSolid, 1).volume - L ** 3) < 1e-4);

  // Diagonal internal baffle sharing the exact bottom-front edge [0,0,0] -> [L,0,0] with bottom & front (3 surfaces on 1 edge!)
  const baffle = makePlanarPatch('baffle', [0, 0, 0], [L, 0, 0], [0, L, L], [L, L, L]);

  // Order A: baffle LAST -> i=bottom matches j=front, then k=baffle hits mate[i] >= 0!
  assert.throws(
    () => sewSolid({ surfaces: [...box6, baffle], id: 'nm_last' }),
    err => /more than two surfaces meet along one edge/i.test(String(err)),
    '3 surfaces sharing an edge (baffle last) must throw non-manifold error instead of overwriting mate[i]',
  );

  // Order B: baffle FIRST -> i=baffle matches j=bottom, then k=front hits mate[i] >= 0!
  assert.throws(
    () => sewSolid({ surfaces: [baffle, ...box6], id: 'nm_first' }),
    err => /more than two surfaces meet along one edge/i.test(String(err)),
    '3 surfaces sharing an edge (baffle first) must throw non-manifold error',
  );

  // Order C: baffle MIDDLE -> between bottom and front
  assert.throws(
    () => sewSolid({ surfaces: [box6[0], box6[1], baffle, ...box6.slice(2)], id: 'nm_mid' }),
    err => /more than two surfaces meet along one edge/i.test(String(err)),
    '3 surfaces sharing an edge (baffle middle) must throw non-manifold error',
  );
});
