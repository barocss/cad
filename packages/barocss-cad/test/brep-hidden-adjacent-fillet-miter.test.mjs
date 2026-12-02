import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, projectBrepHiddenLines } from '../dist/index.js';

const TOP = { toward: [0, 0, 1], up: [0, 1, 0] };
const ISO = { toward: [1, -1, 1], up: [0, 0, 1] };
const OBLIQUE = { toward: [2, -1, 1], up: [0, 0, 1] };

function adjacentFilletBox(filletExtra = {}) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'n1', kind: 'extrude', sketch: 'n0', height: 20 },
      { id: 'n2', kind: 'hole', target: 'n1', center: [30, 20], radius: 8 },
      {
        id: 'n3',
        kind: 'fillet',
        target: 'n2',
        edges: ['n1.side0|n1.top', 'n1.side1|n1.top'],
        radius: 3,
        ...filletExtra,
      },
    ],
  }).outputs[0].brep;
}

function occluderBox(minX, maxX, minY, maxY, minZ, maxZ) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [minX, minY], max: [maxX, maxY] },
      { id: 'b', kind: 'extrude', sketch: 's', from: minZ, height: maxZ - minZ },
    ],
  }).outputs[0].brep;
}

function projectPoint(pr, p) {
  return [
    p[0] * pr.right[0] + p[1] * pr.right[1] + p[2] * pr.right[2],
    p[0] * pr.up[0] + p[1] * pr.up[1] + p[2] * pr.up[2],
  ];
}

function piecePoints(piece) {
  if (piece.curve.kind === 'line') return [piece.curve.a, piece.curve.b];
  if (piece.curve.kind === 'polyline') return piece.curve.points;
  return [];
}

function visibleChainEndpoints(edges, visible = true) {
  const segs = [];
  for (const edge of edges) {
    for (const piece of edge.pieces) {
      if (piece.ink === false || piece.visible !== visible) continue;
      const pts = piecePoints(piece);
      if (pts.length >= 2) segs.push([pts[0], pts[pts.length - 1], pts]);
    }
  }
  return segs;
}

function assertContinuousChain(pr, edges, start3, end3, label) {
  const segs = visibleChainEndpoints(edges, true);
  assert.ok(segs.length > 0, `${label}: expected visible miter segments`);
  // Every endpoint except start3 and end3 must match another segment endpoint within 1e-4 mm.
  const s2 = projectPoint(pr, start3);
  const e2 = projectPoint(pr, end3);
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

  const nodes = [];
  for (const [a, b] of segs) {
    for (const p of [a, b]) {
      let node = nodes.find(n => dist(n.p, p) < 1e-3);
      if (!node) { node = { p, deg: 0 }; nodes.push(node); }
      node.deg++;
    }
  }
  const openEnds = nodes.filter(n => n.deg === 1);
  assert.equal(openEnds.length, 2, `${label}: expected single unbroken chain with 2 endpoints, got ${openEnds.length}`);
  const matchesForward = dist(openEnds[0].p, s2) < 1e-2 && dist(openEnds[1].p, e2) < 1e-2;
  const matchesReverse = dist(openEnds[0].p, e2) < 1e-2 && dist(openEnds[1].p, s2) < 1e-2;
  assert.ok(matchesForward || matchesReverse, `${label}: chain endpoints must reach (60,0,17) and (57,3,20)`);

  let totalLen = 0;
  for (const [, , pts] of segs) {
    for (let i = 1; i < pts.length; i++) totalLen += dist(pts[i - 1], pts[i]);
  }
  assert.ok(totalLen >= dist(s2, e2) - 1e-2, `${label}: visible length ${totalLen} must span endpoint chord ${dist(s2, e2)}`);
}

test('adjacent circular top fillets keep continuous visible corner miter in Top, Iso, and Oblique views (#1172)', () => {
  const brep = adjacentFilletBox();
  for (const q of [8, 12, 24]) {
    for (const [name, view] of [['top', TOP], ['iso', ISO], ['oblique', OBLIQUE]]) {
      const pr = projectBrepHiddenLines([brep], view, { segmentsPerQuarter: q });
      const miters = pr.edges.filter(e => e.name.startsWith('n3.face#1|n3.face#2'));
      assert.equal(miters.length, 2, `${name} q=${q}: both miter segments must be present`);
      assertContinuousChain(pr, miters, [60, 0, 17], [57, 3, 20], `circular ${name} q=${q}`);
    }
  }
});

test('adjacent conic top fillets preserve full tapering miter chain and solid outer silhouettes without exposing internal splits (#1172)', () => {
  const brep = adjacentFilletBox({ section: { kind: 'conic', rho: 0.6 } });
  const expectedMiterCount = brep.edges.filter(e => e.name?.startsWith('n3.face#3|n3.face#4')).length;
  assert.equal(expectedMiterCount, 7, 'conic B-rep should split the corner miter cleanly into 7 segments');

  for (const [name, view] of [['top', TOP], ['iso', ISO], ['oblique', OBLIQUE]]) {
    const pr = projectBrepHiddenLines([brep], view, { segmentsPerQuarter: 12 });
    const miters = pr.edges.filter(e => e.name.startsWith('n3.face#3|n3.face#4'));
    assert.equal(miters.length, expectedMiterCount, `${name}: all ${expectedMiterCount} tapering miter segments must survive smooth-joint filtering`);
    assertContinuousChain(pr, miters, [60, 0, 17], [57, 3, 20], `conic ${name}`);

    // Internal smooth splits of each individual conic fillet must remain suppressed.
    for (const smoothSplit of ['n3.face#1|n3.face#2', 'n3.face#2|n3.face#3', 'n3.face#4|n3.face#5', 'n3.face#5|n3.face#6']) {
      assert.equal(pr.edges.some(e => e.name === smoothSplit), false, `${name}: smooth split ${smoothSplit} must stay hidden`);
    }
  }

  // In Top view, smooth plane-to-conic outer boundaries must emit visible silhouettes
  // so hidden bottom edges do not leak onto the outer box outline.
  const top = projectBrepHiddenLines([brep], TOP, { segmentsPerQuarter: 12 });
  for (const side of ['n1.side0|n3.face#1~sil', 'n1.side0|n3.face#2~sil', 'n1.side0|n3.face#3~sil', 'n1.side1|n3.face#4~sil', 'n1.side1|n3.face#5~sil', 'n1.side1|n3.face#6~sil']) {
    const edge = top.edges.find(e => e.name === side);
    assert.ok(edge && edge.pieces.some(p => p.visible && p.ink !== false), `top: expected visible silhouette ${side}`);
  }
  for (const bottom of ['n1.bottom|n1.side0', 'n1.bottom|n1.side1']) {
    const edge = top.edges.find(e => e.name === bottom);
    assert.equal(edge?.pieces.filter(p => !p.visible && p.ink !== false).length ?? 0, 0, `top: ${bottom} must be covered by visible outline`);
  }
});

test('positive foreground occluder control hides covered adjacent-fillet miter intervals while rear solid leaves them visible (#1172)', () => {
  for (const [label, extra, prefix] of [
    ['circular', {}, 'n3.face#1|n3.face#2'],
    ['conic', { section: { kind: 'conic', rho: 0.6 } }, 'n3.face#3|n3.face#4'],
  ]) {
    const brep = adjacentFilletBox(extra);
    // Foreground cap strictly above the corner miter in Top view (z in [24, 28])
    const frontTop = occluderBox(55, 62, -2, 5, 24, 28);
    // Rear block strictly below the solid in Top view (z in [-8, -4])
    const rearTop = occluderBox(55, 62, -2, 5, -8, -4);

    const prFrontTop = projectBrepHiddenLines([brep, frontTop], TOP, { prefixes: ['part/', 'occ/'] });
    const mitersFrontTop = prFrontTop.edges.filter(e => e.name.startsWith(`part/${prefix}`));
    assert.ok(mitersFrontTop.length > 0);
    assert.equal(mitersFrontTop.some(e => e.pieces.some(p => p.visible && p.ink !== false)), false, `${label} top: foreground plate must hide miter`);
    assert.equal(mitersFrontTop.some(e => e.pieces.some(p => !p.visible && p.ink !== false)), true, `${label} top: hidden miter must remain dashed`);

    const prRearTop = projectBrepHiddenLines([brep, rearTop], TOP, { prefixes: ['part/', 'occ/'] });
    const mitersRearTop = prRearTop.edges.filter(e => e.name.startsWith(`part/${prefix}`));
    assertContinuousChain(prRearTop, mitersRearTop, [60, 0, 17], [57, 3, 20], `${label} top rear control`);

    // Foreground block along the ISO viewing ray (+1, -1, +1) from the corner (59, 1, 19)
    const frontIso = occluderBox(65, 73, -13, -5, 25, 33);
    const rearIso = occluderBox(47, 55, 5, 13, 7, 15);

    const prFrontIso = projectBrepHiddenLines([brep, frontIso], ISO, { prefixes: ['part/', 'occ/'] });
    const mitersFrontIso = prFrontIso.edges.filter(e => e.name.startsWith(`part/${prefix}`));
    assert.equal(mitersFrontIso.some(e => e.pieces.some(p => p.visible && p.ink !== false)), false, `${label} iso: foreground block must hide miter`);

    const prRearIso = projectBrepHiddenLines([brep, rearIso], ISO, { prefixes: ['part/', 'occ/'] });
    const mitersRearIso = prRearIso.edges.filter(e => e.name.startsWith(`part/${prefix}`));
    assertContinuousChain(prRearIso, mitersRearIso, [60, 0, 17], [57, 3, 20], `${label} iso rear control`);
  }
});
