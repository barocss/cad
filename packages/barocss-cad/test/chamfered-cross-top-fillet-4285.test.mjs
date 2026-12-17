import test from 'node:test';
import assert from 'node:assert/strict';

import { checkBrep, evaluateCadPart } from '../dist/index.js';
import { Plane, part, sketch } from '../dist/api/index.js';

function makeChamferedCross() {
  const sk = sketch(Plane.XY).polygon([
    [15, 0], [35, 0], [35, 15], [50, 15], [50, 35], [35, 35],
    [35, 50], [15, 50], [15, 35], [0, 35], [0, 15], [15, 15],
  ]);
  return part('cross')
    .extrude(sk, { h: 15 })
    .chamfer((b) => b.edges().vertical(), { distance: 2 });
}

test('#4285: partial top-edge fillet (k=4, k=8) on chamfered concave cross avoids swallowtail non-manifold error', () => {
  const pBase = makeChamferedCross();
  const topEdges = pBase.select().edges().onFace(pBase.select().faces().top()).names();
  assert.equal(topEdges.length, 24);

  for (const k of [4, 8]) {
    const res = evaluateCadPart({
      ...pBase.doc,
      features: [
        ...pBase.doc.features,
        {
          id: 'f_test',
          kind: 'fillet',
          target: pBase.doc.features[pBase.doc.features.length - 1].id,
          edges: topEdges.slice(0, k),
          radius: 1,
        },
      ],
    });
    const brep = res.outputs[0].brep;
    const report = checkBrep(brep, { strict: true });
    assert.equal(
      report.valid,
      true,
      `Expected valid strict B-Rep for k=${k}: ${JSON.stringify(report.issues ?? report)}`
    );
    assert.ok(brep.faces.length > 40, `Expected filleted faces for k=${k}, got ${brep.faces.length}`);
  }
});

test('#4285: full 24 top-edge fillet on chamfered concave cross remains strict manifold', () => {
  const pBase = makeChamferedCross();
  const topEdges = pBase.select().edges().onFace(pBase.select().faces().top()).names();
  const res = evaluateCadPart({
    ...pBase.doc,
    features: [
      ...pBase.doc.features,
      {
        id: 'f_test',
        kind: 'fillet',
        target: pBase.doc.features[pBase.doc.features.length - 1].id,
        edges: topEdges,
        radius: 1,
      },
    ],
  });
  const brep = res.outputs[0].brep;
  const report = checkBrep(brep, { strict: true });
  assert.equal(
    report.valid,
    true,
    `Expected valid strict B-Rep for k=24: ${JSON.stringify(report.issues ?? report)}`
  );
  assert.ok(brep.faces.length > 100);
});
