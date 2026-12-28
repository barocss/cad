import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep, evaluateCadPart, evaluateSurface, surfaceDomain } from '../dist/index.js';

const evalOut = (features, id) => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features,
  });
  const out = res.outputs.find(o => o.id === id);
  assert.ok(out, `expected output "${id}", got [${res.outputs.map(o => o.id).join(', ')}]`);
  return out;
};

test('blend-surface creates valid G0, G1 (tangent), and G2 (curvature) NURBS bridge surfaces (#2678)', () => {
  const baseFeatures = [
    {
      id: 'skA',
      kind: 'sketch',
      plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      profile: 'rectangle',
      min: [0, 0],
      max: [20, 12],
    },
    { id: 'boxA', kind: 'extrude', sketch: 'skA', height: 8 },
    { id: 'surfA', kind: 'offset-surface', target: 'boxA', faces: ['boxA.top'], distance: 0 },
    {
      id: 'skB',
      kind: 'sketch',
      plane: { origin: [0, 26, 18], normal: [0, 1, 0], xAxis: [1, 0, 0] },
      profile: 'rectangle',
      min: [0, 0],
      max: [20, 12],
    },
    { id: 'boxB', kind: 'extrude', sketch: 'skB', height: 8 },
    { id: 'surfB', kind: 'offset-surface', target: 'boxB', faces: ['boxB.bottom'], distance: 0 },
  ];

  const sA = evalOut(baseFeatures, 'surfA');
  const sB = evalOut(baseFeatures, 'surfB');
  // Edge of surfA at Y=12 (facing surfB) and edge of surfB at Z=18 (facing surfA)
  const edgeA = sA.brep.edges.find(e => e.name && e.curve.controlPoints.every(p => Math.abs(p[1] - 12) < 1e-3))?.name;
  const edgeB = sB.brep.edges.find(e => e.name && e.curve.controlPoints.every(p => Math.abs(p[2] - 18) < 1e-3))?.name;
  assert.ok(edgeA && edgeB, `source edges found: A=${edgeA}, B=${edgeB}`);

  for (const cont of ['g0', 'g1', 'g2']) {
    const body = evalOut([
      ...baseFeatures,
      {
        id: 'blend1',
        kind: 'blend-surface',
        a: { target: 'surfA', edges: [edgeA] },
        b: { target: 'surfB', edges: [edgeB] },
        continuity: cont,
        bulge1: 1.15,
        bulge2: 0.95,
      },
    ], 'blend1');
    const chk = checkBrep(body.brep, { strict: true });
    assert.equal(chk.valid, true, `strict B-rep valid for ${cont}: ${chk.issues.join('; ')}`);
    assert.equal(body.blendSurface?.continuity, cont);
    assert.equal(body.blendSurface?.faceCount, 1);

    const surf = body.brep.faces[0].surface;
    const expectedDegV = cont === 'g0' ? 1 : cont === 'g1' ? 3 : 5;
    assert.equal(surf.degreeV, expectedDegV, `degreeV matches ${cont}`);
    const dom = surfaceDomain(surf);
    const mid = evaluateSurface(surf, (dom.u[0] + dom.u[1]) / 2, (dom.v[0] + dom.v[1]) / 2);
    assert.ok(mid.every(Number.isFinite), 'midpoint finite');
    if (cont !== 'g0') {
      assert.ok(body.blendSurface.maxG1AngleDeg < 2.0, `G1 angle error small (${body.blendSurface.maxG1AngleDeg}°)`);
    }
  }
});

test('blend-surface bridges two separated closed circular loops smoothly in G2 (#2678)', () => {
  const baseFeatures = [
    {
      id: 'sk1',
      kind: 'sketch',
      plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      profile: 'circle',
      center: [0, 0],
      radius: 10,
    },
    { id: 'c1', kind: 'surface-extrude', sketch: 'sk1', distance: 12 },
    {
      id: 'sk2',
      kind: 'sketch',
      plane: { origin: [0, 0, 28], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      profile: 'circle',
      center: [0, 0],
      radius: 18,
    },
    { id: 'c2', kind: 'surface-extrude', sketch: 'sk2', distance: 12 },
  ];
  const b1 = evalOut(baseFeatures, 'c1');
  const b2 = evalOut(baseFeatures, 'c2');
  const topEdges1 = b1.brep.edges
    .filter(e => e.curve.controlPoints.every(p => Math.abs(p[2] - 12) < 1e-3))
    .map(e => e.name)
    .filter(Boolean);
  const botEdges2 = b2.brep.edges
    .filter(e => e.curve.controlPoints.every(p => Math.abs(p[2] - 28) < 1e-3))
    .map(e => e.name)
    .filter(Boolean);
  assert.ok(topEdges1.length >= 1 && botEdges2.length >= 1, `found ring edges: ${topEdges1.length}, ${botEdges2.length}`);

  const collar = evalOut([
    ...baseFeatures,
    {
      id: 'collar',
      kind: 'blend-surface',
      a: { target: 'c1', edges: topEdges1 },
      b: { target: 'c2', edges: botEdges2 },
      continuity: 'g2',
      bulge1: 1.0,
      bulge2: 1.0,
    },
  ], 'collar');
  const chk = checkBrep(collar.brep, { strict: true });
  assert.equal(chk.valid, true, `strict B-rep valid: ${chk.issues.map(i => i.message).join('; ')}`);
  assert.equal(collar.blendSurface?.closedLoop, true);
  assert.equal(collar.blendSurface?.faceCount, 4);
  assert.ok(collar.blendSurface.maxG1AngleDeg < 2.5, `closed-loop G1 error small (${collar.blendSurface.maxG1AngleDeg}°)`);
});

test('blend-surface refuses coplanar self-folding flipped blends (G1/G2 single & double flip)', () => {
  const base = [
    { id: 'sL', kind: 'sketch', profile: 'rectangle', min: [-60, -20], max: [-20, 20], plane: { origin: [0, 0, 10], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
    { id: 'sR', kind: 'sketch', profile: 'rectangle', min: [20, -20], max: [60, 20], plane: { origin: [0, 0, 10], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
    { id: 'eL', kind: 'extrude', sketch: 'sL', height: 2 },
    { id: 'eR', kind: 'extrude', sketch: 'sR', height: 2 },
    { id: 'shL', kind: 'offset-surface', target: 'eL', faces: ['eL.top'], distance: 0 },
    { id: 'shR', kind: 'offset-surface', target: 'eR', faces: ['eR.top'], distance: 0 },
  ];
  const rL = evalOut(base, 'shL');
  const rR = evalOut(base, 'shR');
  const rightEdge = rL.brep.edges.find(e => e.curve.controlPoints.every(p => Math.abs(p[0] - (-20)) < 1e-3)).name;
  const leftEdge = rR.brep.edges.find(e => e.curve.controlPoints.every(p => Math.abs(p[0] - 20) < 1e-3)).name;
  for (const continuity of ['g1', 'g2']) {
    for (const [flipA, flipB] of [[true, true], [true, false], [false, true]]) {
      assert.throws(() => evalOut([
        ...base,
        {
          id: 'bl',
          kind: 'blend-surface',
          a: { target: 'shL', edges: [rightEdge] },
          b: { target: 'shR', edges: [leftEdge] },
          continuity,
          flipA,
          flipB,
        },
      ], 'bl'), /folds back onto itself|reversed normal/);
    }
  }
});
