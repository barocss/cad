import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkBrep,
  evaluateCadPart,
  loadCadPart,
  saveCadPart,
  surfaceAreaOf,
} from '../dist/index.js';

const BASE_DOC = {
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters: {},
  features: [
    { id: 'stockSketch', kind: 'sketch', profile: 'rectangle', min: [-35, -27], max: [35, 27] },
    { id: 'stock', kind: 'extrude', sketch: 'stockSketch', height: 22 },
    { id: 'toolSketch', kind: 'sketch', profile: 'rectangle', min: [-13, -9], max: [13, 9] },
    { id: 'tool', kind: 'extrude', sketch: 'toolSketch', height: 15, from: 11 },
    { id: 'cut', kind: 'difference', target: 'stock', tool: 'tool' },
    {
      id: 'f',
      kind: 'fillet',
      target: 'cut',
      edges: ['tool.bottom|tool.side0', 'tool.bottom|tool.side3', 'tool.bottom|tool.side2', 'tool.bottom|tool.side1'],
      radius: 2.5,
      section: { kind: 'g2', tension: 0.5 },
    },
    {
      id: 'skirt',
      kind: 'ruled-surface',
      target: 'f',
      edges: ['f.face#4|tool.side0'],
      length: 3,
      directionMode: 'direction',
      direction: [0, 0, 1],
    },
    {
      id: 'skirt2',
      kind: 'ruled-surface',
      target: 'f',
      edges: ['f.face#5|tool.side2'],
      length: 3,
      directionMode: 'direction',
      direction: [0, 0, 1],
    },
    {
      id: 'skirtOuter',
      kind: 'ruled-surface',
      target: 'f',
      edges: ['stock.side0|stock.top'],
      length: 3,
      directionMode: 'direction',
      direction: [0, 0, 1],
    },
  ],
};

function translateBothSketches(doc, dx, dy) {
  return {
    ...doc,
    features: doc.features.map(feature => (
      feature.kind === 'sketch'
        ? {
            ...feature,
            min: [feature.min[0] + dx, feature.min[1] + dy],
            max: [feature.max[0] + dx, feature.max[1] + dy],
          }
        : feature
    )),
  };
}

function unshiftedBbox(brep, dx, dy) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const v of brep.vertices) {
    const p = [v.point[0] - dx, v.point[1] - dy, v.point[2]];
    for (let k = 0; k < 3; k++) {
      if (p[k] < min[k]) min[k] = p[k];
      if (p[k] > max[k]) max[k] = p[k];
    }
  }
  return { min, max };
}

function g2FaceNameMap(brep) {
  return brep.faces
    .filter(face => face.name?.startsWith('f.face#'))
    .map(face => `${face.id}=${face.name}`);
}

function edgeChordLength(edge) {
  const cps = edge.curve.controlPoints;
  const a = cps[0], b = cps[cps.length - 1];
  return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
}

function miterEdgeCounts(brep) {
  const counts = {};
  for (const edge of brep.edges) {
    if (!/^f\.face#\d+\|f\.face#\d+#\d+$/.test(edge.name ?? '')) continue;
    const base = edge.name.replace(/#\d+$/, '');
    counts[base] = (counts[base] ?? 0) + 1;
  }
  return counts;
}

test('Issue #1358: G2 pocket face numbering, miter segmentation, and saved ruled-surface edges remain invariant under sketch translations', () => {
  const baseSnap = evaluateCadPart(BASE_DOC);
  const baseFillet = baseSnap.outputs.find(o => o.feature === 'f');
  const baseSkirt = baseSnap.outputs.find(o => o.feature === 'skirt');
  const baseSkirt2 = baseSnap.outputs.find(o => o.feature === 'skirt2');
  const baseOuter = baseSnap.outputs.find(o => o.feature === 'skirtOuter');
  assert.ok(baseFillet && baseSkirt && baseSkirt2 && baseOuter);

  assert.equal(checkBrep(baseFillet.brep, { strict: true }).valid, true);
  assert.equal(checkBrep(baseSkirt.brep, { strict: true }).valid, true);
  assert.equal(checkBrep(baseSkirt2.brep, { strict: true }).valid, true);
  assert.equal(checkBrep(baseOuter.brep, { strict: true }).valid, true);

  const baseArea1 = surfaceAreaOf(baseSkirt);
  const baseArea2 = surfaceAreaOf(baseSkirt2);
  const baseAreaOuter = surfaceAreaOf(baseOuter);
  assert.ok(Math.abs(baseArea1 - 25.161290322580644) < 1e-6, `unexpected base skirt area ${baseArea1}`);
  assert.ok(Math.abs(baseArea2 - 25.161290322580644) < 1e-6, `unexpected base skirt2 area ${baseArea2}`);
  assert.ok(Math.abs(baseAreaOuter - 210) < 1e-6, `unexpected outer skirt area ${baseAreaOuter}`);

  // Zero micro corner-boundary slivers and deterministic 5-piece segmentation at every corner miter.
  const baseCornerSlivers = baseFillet.brep.edges.filter(
    edge => /^f\.face#\d+\|f\.face#\d+(?:#\d+)?$/.test(edge.name ?? '') && edgeChordLength(edge) < 0.05,
  );
  assert.equal(baseCornerSlivers.length, 0);
  const baseMiterCounts = miterEdgeCounts(baseFillet.brep);
  assert.deepEqual(baseMiterCounts, {
    'f.face#1|f.face#4': 5,
    'f.face#3|f.face#5': 5,
    'f.face#10|f.face#8': 5,
    'f.face#12|f.face#9': 5,
  });

  const baseFaceMap = g2FaceNameMap(baseFillet.brep);
  assert.equal(baseFaceMap.length, 12);
  const baseEdgeCount = baseFillet.brep.edges.length;
  const baseBox1 = unshiftedBbox(baseSkirt.brep, 0, 0);
  const baseBox2 = unshiftedBbox(baseSkirt2.brep, 0, 0);

  // Native save -> load round-trip on baseline document.
  const loadedBase = loadCadPart(saveCadPart(baseSnap));
  assert.ok(Math.abs(surfaceAreaOf(loadedBase.outputs.find(o => o.feature === 'skirt')) - baseArea1) < 1e-9);
  assert.ok(Math.abs(surfaceAreaOf(loadedBase.outputs.find(o => o.feature === 'skirt2')) - baseArea2) < 1e-9);

  // Verify the reported (+17, -9) mm translation plus additional rigid shifts.
  for (const [dx, dy] of [[17, -9], [100, -100], [0.123, -0.456], [-45.5, 31.25]]) {
    const movedDoc = translateBothSketches(BASE_DOC, dx, dy);
    const movedSnap = evaluateCadPart(movedDoc);
    const movedFillet = movedSnap.outputs.find(o => o.feature === 'f');
    const movedSkirt = movedSnap.outputs.find(o => o.feature === 'skirt');
    const movedSkirt2 = movedSnap.outputs.find(o => o.feature === 'skirt2');
    const movedOuter = movedSnap.outputs.find(o => o.feature === 'skirtOuter');
    assert.ok(movedFillet && movedSkirt && movedSkirt2 && movedOuter);

    assert.equal(checkBrep(movedFillet.brep, { strict: true }).valid, true);
    assert.equal(checkBrep(movedSkirt.brep, { strict: true }).valid, true);
    assert.equal(checkBrep(movedSkirt2.brep, { strict: true }).valid, true);
    assert.equal(checkBrep(movedOuter.brep, { strict: true }).valid, true);

    assert.deepEqual(g2FaceNameMap(movedFillet.brep), baseFaceMap);
    assert.deepEqual(miterEdgeCounts(movedFillet.brep), baseMiterCounts);
    assert.equal(movedFillet.brep.edges.length, baseEdgeCount);

    assert.ok(Math.abs(surfaceAreaOf(movedSkirt) - baseArea1) < 1e-6);
    assert.ok(Math.abs(surfaceAreaOf(movedSkirt2) - baseArea2) < 1e-6);
    assert.ok(Math.abs(surfaceAreaOf(movedOuter) - 210) < 1e-6);

    const movedBox1 = unshiftedBbox(movedSkirt.brep, dx, dy);
    const movedBox2 = unshiftedBbox(movedSkirt2.brep, dx, dy);
    for (let k = 0; k < 3; k++) {
      assert.ok(Math.abs(movedBox1.min[k] - baseBox1.min[k]) < 1e-6, `skirt min[${k}] drift at (${dx}, ${dy})`);
      assert.ok(Math.abs(movedBox1.max[k] - baseBox1.max[k]) < 1e-6, `skirt max[${k}] drift at (${dx}, ${dy})`);
      assert.ok(Math.abs(movedBox2.min[k] - baseBox2.min[k]) < 1e-6, `skirt2 min[${k}] drift at (${dx}, ${dy})`);
      assert.ok(Math.abs(movedBox2.max[k] - baseBox2.max[k]) < 1e-6, `skirt2 max[${k}] drift at (${dx}, ${dy})`);
    }

    const loadedMoved = loadCadPart(saveCadPart(movedSnap));
    const loadedSkirt = loadedMoved.outputs.find(o => o.feature === 'skirt');
    const loadedSkirt2 = loadedMoved.outputs.find(o => o.feature === 'skirt2');
    assert.ok(loadedSkirt && loadedSkirt2);
    assert.equal(checkBrep(loadedSkirt.brep, { strict: true }).valid, true);
    assert.equal(checkBrep(loadedSkirt2.brep, { strict: true }).valid, true);
    assert.ok(Math.abs(surfaceAreaOf(loadedSkirt) - baseArea1) < 1e-6);
    assert.ok(Math.abs(surfaceAreaOf(loadedSkirt2) - baseArea2) < 1e-6);
  }
});

test('Issue #1358: missing ruled-surface edge selection on G2 fillet target still refuses explicitly', () => {
  const badDoc = {
    ...BASE_DOC,
    features: [
      ...BASE_DOC.features.slice(0, 6),
      {
        id: 'skirt',
        kind: 'ruled-surface',
        target: 'f',
        edges: ['f.face#99|tool.side0'],
        length: 3,
        directionMode: 'direction',
        direction: [0, 0, 1],
      },
    ],
  };
  assert.throws(
    () => evaluateCadPart(translateBothSketches(badDoc, 17, -9)),
    err => err?.code === 'REFERENCE' && /f\.face#99\|tool\.side0 does not exist/.test(err.message),
  );
});
