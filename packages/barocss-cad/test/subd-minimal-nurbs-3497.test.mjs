import test from 'node:test';
import assert from 'node:assert/strict';

import {
  subdivideCatmullClarkWithCreases,
  evaluateCatmullClarkLimitPoint,
  convertSubdToMinimalNurbsBrep,
  exportStep,
  importStep,
} from '../dist/index.js';

function makeBoxCage(size = 20, creases = []) {
  const h = size / 2;
  const positions = [
    [-h, -h, -h],
    [h, -h, -h],
    [h, h, -h],
    [-h, h, -h],
    [-h, -h, h],
    [h, -h, h],
    [h, h, h],
    [-h, h, h],
  ];
  // Outward-oriented CCW faces
  const faces = [
    [0, 3, 2, 1], // bottom (-Z)
    [4, 5, 6, 7], // top (+Z)
    [0, 1, 5, 4], // front (-Y)
    [2, 3, 7, 6], // back (+Y)
    [1, 2, 6, 5], // right (+X)
    [3, 0, 4, 7], // left (-X)
  ];
  return { id: 'subd_box', positions, faces, creases };
}

function makePentagonalPrismCage(radius = 12, height = 20) {
  const positions = [];
  const n = 5;
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    positions.push([radius * Math.cos(a), radius * Math.sin(a), -height / 2]);
  }
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    positions.push([radius * Math.cos(a), radius * Math.sin(a), height / 2]);
  }
  const faces = [
    [0, 4, 3, 2, 1], // bottom pentagon (valence-5 extraordinary center after 1 subdiv)
    [5, 6, 7, 8, 9], // top pentagon
  ];
  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    faces.push([i, next, n + next, n + i]);
  }
  return { id: 'subd_pent_prism', positions, faces };
}

function makeQuadStripSheetCage(cols = 4, rows = 2) {
  const positions = [];
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c <= cols; c++) {
      positions.push([c * 10, r * 10, Math.sin((c / cols) * Math.PI) * 3]);
    }
  }
  const faces = [];
  const stride = cols + 1;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const v0 = r * stride + c;
      const v1 = v0 + 1;
      const v2 = v1 + stride;
      const v3 = v0 + stride;
      faces.push([v0, v1, v2, v3]);
    }
  }
  return { id: 'subd_strip_sheet', positions, faces };
}

test('Catmull-Clark closed box SubD converts to watertight strict-valid NURBS solid with STEP roundtrip (#3497)', () => {
  const box = makeBoxCage(20);
  const res = convertSubdToMinimalNurbsBrep(box, {
    id: 'smooth_box_nurbs',
    subdivisionLevels: 1,
    mergeRegularStrips: true,
    verifyContinuity: true,
  });

  assert.equal(res.rawQuadCount, 24);
  assert.ok(res.extraordinaryVertexCount >= 8, 'box corners are valence-3 extraordinary vertices');
  assert.equal(res.strictCheck.valid, true, `strict check failed: ${JSON.stringify(res.strictCheck.issues)}`);
  assert.equal(res.brep.bodies[0].kind, 'solid');
  assert.ok(res.edgeContinuity.length > 0);

  // Downstream STEP AP242 roundtrip verification
  const stepText = exportStep(res.brep);
  assert.ok(stepText.includes('ISO-10303-21'));
  const reimported = importStep(stepText);
  const reimportedBrep = reimported.brep ?? reimported;
  assert.ok(reimportedBrep.faces.length >= res.brep.faces.length);
});

test('Continuous per-edge crease weights (0.0 vs 0.5 vs 1.0) shift limit positions monotonically (#3497)', () => {
  const topEdges = [
    [4, 5],
    [5, 6],
    [6, 7],
    [7, 4],
  ];
  const smoothCage = makeBoxCage(20, []);
  const semiCage = makeBoxCage(
    20,
    topEdges.map((edge) => ({ edge, sharpness: 0.5 })),
  );
  const sharpCage = makeBoxCage(
    20,
    topEdges.map((edge) => ({ edge, sharpness: 1.0 })),
  );

  const limSmooth = evaluateCatmullClarkLimitPoint(smoothCage, 4);
  const limSemi = evaluateCatmullClarkLimitPoint(semiCage, 4);
  const limSharp = evaluateCatmullClarkLimitPoint(sharpCage, 4);

  // Sharp crease pulls corner vertex 4 closer to original [-10, -10, 10] than semi-sharp, which is closer than smooth
  const origZ = 10;
  assert.ok(limSmooth.position[2] < limSemi.position[2], 'semi-sharp must stay higher than smooth');
  assert.ok(limSemi.position[2] < limSharp.position[2], 'sharp must stay higher than semi-sharp');
  assert.ok(limSharp.position[2] <= origZ + 1e-9);

  const resCreased = convertSubdToMinimalNurbsBrep(sharpCage, {
    id: 'creased_box',
    subdivisionLevels: 1,
    verifyContinuity: true,
  });
  assert.ok(resCreased.creaseEdgeCount >= 8);
  assert.equal(resCreased.strictCheck.valid, true);
});

test('Extraordinary valence-5 pentagonal prism caps watertightly with Gregory-to-cubic patches (#3497)', () => {
  const prism = makePentagonalPrismCage(12, 20);
  const refined = subdivideCatmullClarkWithCreases(prism, 1);
  // All faces become pure quads after 1 Catmull-Clark step
  assert.ok(refined.faces.every((f) => f.length === 4));

  const res = convertSubdToMinimalNurbsBrep(prism, {
    id: 'pent_prism_nurbs',
    subdivisionLevels: 1,
    mergeRegularStrips: true,
  });
  assert.ok(res.extraordinaryVertexCount >= 12);
  assert.equal(res.strictCheck.valid, true, `strict check failed: ${JSON.stringify(res.strictCheck.issues)}`);
  assert.equal(res.brep.bodies[0].kind, 'solid');
});

test('Co-parameterized regular quad strips merge into minimal multi-span NURBS patches (#3497)', () => {
  const sheet = makeQuadStripSheetCage(4, 4);
  const unmerged = convertSubdToMinimalNurbsBrep(sheet, {
    id: 'sheet_unmerged',
    subdivisionLevels: 1,
    mergeRegularStrips: false,
    verifyContinuity: false,
  });
  const merged = convertSubdToMinimalNurbsBrep(sheet, {
    id: 'sheet_merged',
    subdivisionLevels: 1,
    mergeRegularStrips: true,
    verifyContinuity: false,
  });

  assert.ok(merged.mergedStripCount > 0, 'expected at least one merged regular NURBS strip');
  assert.ok(
    merged.finalPatchCount < unmerged.finalPatchCount,
    `expected merged patch count (${merged.finalPatchCount}) < unmerged (${unmerged.finalPatchCount})`,
  );
  assert.equal(merged.strictCheck.valid, true);
});

test('SubD-to-NURBS APIs reject invalid cages with [INVALID_INPUT] (#3497)', () => {
  assert.throws(
    () => convertSubdToMinimalNurbsBrep({ positions: [[0, 0, 0]], faces: [[0, 0, 0]] }),
    /\[INVALID_INPUT\]/,
  );
  assert.throws(
    () => subdivideCatmullClarkWithCreases(makeBoxCage(10), 9),
    /\[INVALID_INPUT\]/,
  );
  assert.throws(
    () => evaluateCatmullClarkLimitPoint(makeBoxCage(10), 99),
    /\[INVALID_INPUT\]/,
  );
});

test('#5089: high-density SubD-to-NURBS conversion (cube_384f) avoids redundant validateSurface overhead and preserves strict validity', () => {
  const h = 6;
  const cube = {
    id: 'cube_5089',
    positions: [
      [-h, -h, -h], [h, -h, -h], [h, h, -h], [-h, h, -h],
      [-h, -h, h], [h, -h, h], [h, h, h], [-h, h, h],
    ],
    faces: [
      [0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4],
      [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7],
    ],
  };
  const c384 = subdivideCatmullClarkWithCreases(cube, 3);
  assert.equal(c384.faces.length, 384);
  const t0 = performance.now();
  const res = convertSubdToMinimalNurbsBrep(c384);
  const elapsedMs = performance.now() - t0;
  assert.equal(res.strictCheck.valid, true, `cube_384f strict check failed: ${res.strictCheck.issues.join('; ')}`);
  assert.equal(res.brep.faces.length, 1536);
  assert.equal(res.brep.edges.length, 3072);
  assert.equal(res.edgeContinuity.length, 3072);
  assert.ok(res.edgeContinuity.every((e) => e.isG0 && e.isG1), 'all 3072 smooth SubD edges must be G1 continuous');
  assert.ok(elapsedMs < 10_000, `cube_384f conversion regressed: ${elapsedMs.toFixed(1)} ms (limit 10000 ms)`);
});
