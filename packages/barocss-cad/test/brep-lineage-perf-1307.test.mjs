import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import {
  ancestorsOfEntity,
  attachBooleanLineage,
  booleanAnalytic,
  booleanPolyhedra,
  brepFromTriangles,
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  traceEntityLineage,
  validateLineageTable,
} from '../dist/index.js';

function torusMesh(R, r, n, m) {
  const P = new Float64Array(n * m * 3);
  const I = new Uint32Array(n * m * 6);
  const at = (i, j) => (i % n) * m + (j % m);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < m; j++) {
      const u = (2 * Math.PI * i) / n;
      const v = (2 * Math.PI * j) / m;
      const k = (i * m + j) * 3;
      P[k] = (R + r * Math.cos(v)) * Math.cos(u);
      P[k + 1] = (R + r * Math.cos(v)) * Math.sin(u);
      P[k + 2] = r * Math.sin(v);
    }
  }
  let q = 0;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < m; j++) {
      I[q++] = at(i, j);
      I[q++] = at(i + 1, j);
      I[q++] = at(i + 1, j + 1);
      I[q++] = at(i, j);
      I[q++] = at(i + 1, j + 1);
      I[q++] = at(i, j + 1);
    }
  }
  return { positions: P, indices: I };
}

function makeCuttingBox() {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [22, -4], max: [45, 4] },
      { id: 'box', kind: 'extrude', sketch: 's', height: 24, from: -12 },
    ],
  }).outputs[0].brep;
}

function polygonPrism(sides, radius, height, id) {
  const points = [];
  for (let i = 0; i < sides; i++) {
    const a = (2 * Math.PI * i) / sides;
    points.push([radius * Math.cos(a), radius * Math.sin(a)]);
  }
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: `${id}_sk`, kind: 'sketch', profile: 'polygon', points },
      { id, kind: 'extrude', sketch: `${id}_sk`, height, from: 0 },
    ],
  }).outputs[0].brep;
}

test('booleanPolyhedra lineage preserves exact retained, split, modified, deleted, generated, and >32-vertex faces (#1307)', () => {
  const box = makeCuttingBox();
  const mesh1k = torusMesh(30, 10, 25, 20);
  const torus = brepFromTriangles(mesh1k.positions, mesh1k.indices, { id: 'torus_1k', maximumTriangles: 100_000 });
  const res = booleanPolyhedra(torus, box, 'union', { id: 'u1' });

  assert.equal(checkBrep(res).valid, true);
  assert.ok(res.lineage);
  assert.equal(validateLineageTable(res.lineage), null);

  const faceRetained = res.lineage.entries.filter(e => e.entityKind === 'face' && e.relation === 'retained');
  const faceSplit = res.lineage.entries.filter(e => e.entityKind === 'face' && e.relation === 'split');
  const faceModified = res.lineage.entries.filter(e => e.entityKind === 'face' && e.relation === 'modified');
  const edgeSplit = res.lineage.entries.filter(e => e.entityKind === 'edge' && e.relation === 'split');
  const edgeGenerated = res.lineage.entries.filter(e => e.entityKind === 'edge' && e.relation === 'generated');

  assert.ok(faceRetained.length > 900, `expected >900 retained faces, got ${faceRetained.length}`);
  assert.ok(faceSplit.length > 0, 'expected split faces on torus-box intersection');
  assert.ok(faceModified.length > 0, 'expected modified faces on torus-box intersection');
  assert.ok(edgeSplit.length > 0, 'expected split edges');
  assert.ok(edgeGenerated.length > 0 && edgeGenerated[0].targetEntityIds.length > 0, 'expected generated intersection edges');

  const sampleRetained = faceRetained[0].sourceEntityIds[0];
  const tracedRetained = traceEntityLineage(res.lineage, sampleRetained, 'face');
  assert.equal(tracedRetained.status, 'retained');
  assert.deepEqual(tracedRetained.targets, [sampleRetained]);

  const sampleSplit = faceSplit[0];
  assert.ok(sampleSplit.targetEntityIds.length >= 2);
  for (const piece of sampleSplit.targetEntityIds) {
    assert.ok(piece.includes('#'));
    assert.deepEqual(ancestorsOfEntity(res.lineage, piece, 'face'), sampleSplit.sourceEntityIds);
  }

  // Cached vs uncached Brep fingerprint lookups produce byte-identical lineage tables.
  const uncached = attachBooleanLineage({ ...res, lineage: undefined }, { ...torus }, { ...box }, 'u1', 'union');
  const cached = attachBooleanLineage({ ...res, lineage: undefined }, torus, box, 'u1', 'union');
  assert.deepEqual(uncached.lineage, res.lineage);
  assert.deepEqual(cached.lineage, res.lineage);

  // >32-vertex faces exercise faceVertexHash path; subsumed face exercises deleted relation.
  const prism40 = polygonPrism(40, 20, 10, 'p40');
  const innerBox = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [-4, -4], max: [4, 4] },
      { id: 'ib', kind: 'extrude', sketch: 's', height: 4, from: 3 },
    ],
  }).outputs[0].brep;
  const sideTab = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [18, -3], max: [26, 3] },
      { id: 'tab', kind: 'extrude', sketch: 's', height: 6, from: 2 },
    ],
  }).outputs[0].brep;

  const subsumed = booleanPolyhedra(prism40, innerBox, 'union', { id: 'sub' });
  assert.equal(checkBrep(subsumed).valid, true);
  assert.equal(validateLineageTable(subsumed.lineage), null);
  assert.equal(traceEntityLineage(subsumed.lineage, 'p40.top', 'face').status, 'retained');
  assert.equal(traceEntityLineage(subsumed.lineage, 'ib.top', 'face').status, 'deleted');

  const tabbed = booleanPolyhedra(prism40, sideTab, 'union', { id: 'tab_u' });
  assert.equal(checkBrep(tabbed).valid, true);
  assert.equal(traceEntityLineage(tabbed.lineage, 'p40.top', 'face').status, 'retained');
});

test('booleanPolyhedra and deriveOperationLineage scale linearly on multi-thousand-face meshes (#1307)', () => {
  const box = makeCuttingBox();

  // Warmup JIT
  {
    const warm = torusMesh(30, 10, 10, 8);
    const wb = brepFromTriangles(warm.positions, warm.indices, { id: 'warm', maximumTriangles: 100_000 });
    booleanPolyhedra(wb, box, 'union', { id: 'warm_u' });
  }

  const runScale = (n, m, label) => {
    const mesh = torusMesh(30, 10, n, m);
    const b = brepFromTriangles(mesh.positions, mesh.indices, { id: label, maximumTriangles: 100_000 });
    const t0 = performance.now();
    const res = booleanPolyhedra(b, box, 'union', { id: `u_${label}` });
    const boolMs = performance.now() - t0;

    // Cold-cache standalone lineage timing on shallow clones
    const t1 = performance.now();
    const relin = attachBooleanLineage({ ...res, lineage: undefined }, { ...b }, { ...box }, `u_${label}`, 'union');
    const lineageMs = performance.now() - t1;

    assert.deepEqual(relin.lineage, res.lineage);
    assert.equal(validateLineageTable(res.lineage), null);
    return { tris: mesh.indices.length / 3, faces: res.faces.length, boolMs, lineageMs };
  };

  const r1k = runScale(25, 20, 't1k');
  const r4k = runScale(50, 40, 't4k');

  assert.ok(r4k.faces > 3500);
  // Before fix: 4k lineage took ~9,000 ms (17.5x vs 1k) and 4k boolean took ~9,300 ms (12x vs 1k).
  // After fix: 4k lineage is <100 ms (~3.4x vs 1k) and 4k boolean is <1,000 ms (~3.5x vs 1k).
  assert.ok(r4k.lineageMs < 500, `4k lineage took ${r4k.lineageMs.toFixed(1)} ms (expected < 500 ms)`);
  assert.ok(r4k.boolMs < 3000, `4k booleanPolyhedra took ${r4k.boolMs.toFixed(1)} ms (expected < 3000 ms)`);
  const linRatio = r4k.lineageMs / Math.max(r1k.lineageMs, 1);
  const boolRatio = r4k.boolMs / Math.max(r1k.boolMs, 1);
  assert.ok(linRatio < 8, `4k/1k lineage scaling ratio ${linRatio.toFixed(2)}x (expected < 8x, O(F^2) would be ~16x)`);
  assert.ok(boolRatio < 8, `4k/1k boolean scaling ratio ${boolRatio.toFixed(2)}x (expected < 8x, O(F^2) would be ~12-16x)`);
});

test('chained booleanAnalytic hole plate preserves exact volume, strict validity, and deterministic lineage without O(N^2) re-fingerprinting (#5040)', () => {
  const makeHolePlate = (side) => {
    const N = side * side, pitch = 10, W = (side + 1) * pitch;
    const t0 = performance.now();
    let plate = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: `pl_${side}_sk`, kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [W, W] },
        { id: `pl_${side}`, kind: 'extrude', sketch: `pl_${side}_sk`, height: 8, from: 0 },
      ],
    }).outputs[0].brep;
    for (let i = 0; i < side; i++) {
      for (let j = 0; j < side; j++) {
        const h = evaluateCadPart({
          format: 'barocss-cad-part',
          version: 1,
          units: 'mm',
          parameters: {},
          features: [
            { id: `h_${side}_${i}_${j}_sk`, kind: 'sketch', profile: 'circle', center: [(i + 1) * pitch, (j + 1) * pitch], radius: 2.2 },
            { id: `h_${side}_${i}_${j}`, kind: 'extrude', sketch: `h_${side}_${i}_${j}_sk`, height: 12, from: -2 },
          ],
        }).outputs[0].brep;
        plate = booleanAnalytic(plate, h, 'difference', { id: `pc_${side}_${i}_${j}` });
      }
    }
    const ms = performance.now() - t0;
    const expectedVol = W * W * 8 - N * Math.PI * 2.2 * 2.2 * 8;
    return { plate, ms, expectedVol, N };
  };

  const r5 = makeHolePlate(5);
  const r10 = makeHolePlate(10);

  assert.equal(r5.plate.faces.length, 56);
  assert.equal(r10.plate.faces.length, 206);
  assert.equal(checkBrep(r10.plate, { strict: true }).valid, true);
  assert.equal(validateLineageTable(r10.plate.lineage), null);
  const actualVol10 = brepMassProperties(r10.plate, 1).volume;
  assert.ok(
    Math.abs(actualVol10 - r10.expectedVol) < 1e-2,
    `10x10 hole plate volume mismatch: expected ${r10.expectedVol.toFixed(4)}, got ${actualVol10.toFixed(4)}`,
  );
  // 100 holes (4x N) should stay well under 4s on dev/CI machines.
  assert.ok(r10.ms < 4000, `10x10 chained booleanAnalytic took ${r10.ms.toFixed(0)}ms (expected < 4000ms)`);
});
