import test from 'node:test';
import assert from 'node:assert/strict';

import {
  subdivideCatmullClarkWithCreases,
  evaluateCatmullClarkLimitPoint,
  convertSubdToMinimalNurbsBrep,
  checkBrep,
  brepMassProperties,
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

function makeRegularTorusCage(majorSegs = 8, minorSegs = 6, majorR = 30, minorR = 10) {
  const positions = [];
  for (let j = 0; j < minorSegs; j++) {
    const phi = (2 * Math.PI * j) / minorSegs;
    for (let i = 0; i < majorSegs; i++) {
      const theta = (2 * Math.PI * i) / majorSegs;
      positions.push([
        (majorR + minorR * Math.cos(phi)) * Math.cos(theta),
        (majorR + minorR * Math.cos(phi)) * Math.sin(theta),
        minorR * Math.sin(phi),
      ]);
    }
  }
  const faces = [];
  for (let j = 0; j < minorSegs; j++) {
    const jNext = (j + 1) % minorSegs;
    for (let i = 0; i < majorSegs; i++) {
      const iNext = (i + 1) % majorSegs;
      faces.push([
        j * majorSegs + i,
        j * majorSegs + iNext,
        jNext * majorSegs + iNext,
        jNext * majorSegs + i,
      ]);
    }
  }
  return { id: 'regular_torus', positions, faces };
}

test('#5096: T-junction-free conforming strip partitioning eliminates double sewSolid on cube_96f and preserves periodic torus strip merging', () => {
  const cube = makeBoxCage(12);
  const c96 = subdivideCatmullClarkWithCreases(cube, 2);
  assert.equal(c96.faces.length, 96);

  // Warmup JIT before timing comparison
  convertSubdToMinimalNurbsBrep(c96, { mergeRegularStrips: false, verifyContinuity: false });
  convertSubdToMinimalNurbsBrep(c96, { mergeRegularStrips: true, verifyContinuity: false });

  let mergeFalseMs = 0;
  let mergeTrueMs = 0;
  let resFalse;
  let resTrue;
  for (let iter = 0; iter < 3; iter++) {
    const t0 = performance.now();
    resFalse = convertSubdToMinimalNurbsBrep(c96, { mergeRegularStrips: false });
    const t1 = performance.now();
    resTrue = convertSubdToMinimalNurbsBrep(c96, { mergeRegularStrips: true });
    const t2 = performance.now();
    mergeFalseMs += t1 - t0;
    mergeTrueMs += t2 - t1;
  }
  mergeFalseMs /= 3;
  mergeTrueMs /= 3;

  assert.equal(resTrue.sewRetryCount, 0, 'cube_96f must succeed on 1st sewSolid pass with zero fallback retries');
  assert.equal(checkBrep(resTrue.brep, { strict: true }).valid, true);
  assert.equal(resTrue.brep.faces.length, resFalse.brep.faces.length);
  const ratio = mergeTrueMs / mergeFalseMs;
  assert.ok(
    ratio <= 1.15,
    `cube_96f mergeRegularStrips:true (${mergeTrueMs.toFixed(1)} ms) exceeded 1.15x of false (${mergeFalseMs.toFixed(1)} ms), ratio=${ratio.toFixed(3)}`,
  );

  // Regular periodic torus: conforming strips merge into 6 periodic rings on pass 1 with identical enclosed volume
  const torus = makeRegularTorusCage(8, 6, 30, 10);
  const torusUnmerged = convertSubdToMinimalNurbsBrep(torus, {
    subdivisionLevels: 0,
    mergeRegularStrips: false,
  });
  const torusMerged = convertSubdToMinimalNurbsBrep(torus, {
    subdivisionLevels: 0,
    mergeRegularStrips: true,
  });
  assert.equal(torusMerged.sewRetryCount, 0, 'periodic torus must succeed on 1st sewSolid pass');
  assert.ok(torusMerged.mergedStripCount > 0, `expected mergedStripCount > 0, got ${torusMerged.mergedStripCount}`);
  assert.ok(
    torusMerged.finalPatchCount < torusMerged.rawQuadCount,
    `expected finalPatchCount (${torusMerged.finalPatchCount}) < rawQuadCount (${torusMerged.rawQuadCount})`,
  );
  assert.equal(checkBrep(torusMerged.brep, { strict: true }).valid, true);
  const volUnmerged = brepMassProperties(torusUnmerged.brep, 1).volume;
  const volMerged = brepMassProperties(torusMerged.brep, 1).volume;
  assert.ok(volMerged > 0, `expected positive torus volume, got ${volMerged}`);
  assert.ok(
    Math.abs(volMerged - volUnmerged) / volUnmerged < 1e-3,
    `merged torus volume (${volMerged.toFixed(2)}) diverged from unmerged (${volUnmerged.toFixed(2)})`,
  );
});

test('L4 SubD-to-NURBS conversion (1,536f cube & non-convex L-cage) preserves strict validity, signed outward volume, and caller mutation isolation', () => {
  const cube = makeBoxCage(20);
  const cubeSnap = structuredClone(cube);
  const t0 = performance.now();
  const res1 = convertSubdToMinimalNurbsBrep(cube, {
    id: 'cube_l4_perf',
    subdivisionLevels: 4,
    mergeRegularStrips: true,
  });
  const dtMs = performance.now() - t0;

  assert.deepEqual(cube, cubeSnap, 'convertSubdToMinimalNurbsBrep must not mutate caller cage');
  assert.equal(res1.strictCheck.valid, true, `cube L4 strict check failed: ${res1.strictCheck.issues.join('; ')}`);
  assert.equal(checkBrep(res1.brep, { strict: true }).valid, true);
  assert.equal(res1.rawQuadCount, 1536);
  const vol1 = brepMassProperties(res1.brep, 1).volume;
  assert.ok(vol1 > 2000 && vol1 < 8000, `expected positive smooth Catmull-Clark limit volume inside 20^3 box, got ${vol1}`);
  assert.ok(dtMs < 8000, `cube L4 (1,536f) conversion regressed: ${dtMs.toFixed(1)} ms`);

  // Mutating returned B-Rep control points and caller cage must not corrupt subsequent conversion.
  const firstFace = res1.brep.faces[0];
  if (firstFace.surface.kind === 'surface') {
    firstFace.surface.controlPoints[0][0][0] = 999999;
  }
  cube.positions[0][0] = -999999;
  const res2 = convertSubdToMinimalNurbsBrep(cubeSnap, {
    id: 'cube_l4_perf',
    subdivisionLevels: 4,
    mergeRegularStrips: true,
  });
  assert.equal(res2.strictCheck.valid, true);
  assert.ok(Math.abs(brepMassProperties(res2.brep, 1).volume - vol1) < 1e-9);

  // Non-convex 3-block L-shaped cage with extraordinary valence-5/6 saddle vertices at L3.
  const lCage = {
    id: 'nonconvex_l_subd',
    positions: [
      [0, 0, 0], [10, 0, 0], [20, 0, 0],
      [0, 10, 0], [10, 10, 0], [20, 10, 0],
      [0, 20, 0], [10, 20, 0],
      [0, 0, 10], [10, 0, 10], [20, 0, 10],
      [0, 10, 10], [10, 10, 10], [20, 10, 10],
      [0, 20, 10], [10, 20, 10],
    ],
    faces: [
      // Bottom (3 quads, outward -Z)
      [0, 3, 4, 1], [1, 4, 5, 2], [3, 6, 7, 4],
      // Top (3 quads, outward +Z)
      [8, 9, 12, 11], [9, 10, 13, 12], [11, 12, 15, 14],
      // Outer + re-entrant side walls (8 quads)
      [0, 1, 9, 8], [1, 2, 10, 9],
      [2, 5, 13, 10],
      [5, 4, 12, 13], [4, 7, 15, 12],
      [7, 6, 14, 15],
      [6, 3, 11, 14], [3, 0, 8, 11],
    ],
  };
  const lRes = convertSubdToMinimalNurbsBrep(lCage, {
    id: 'nonconvex_l_l3',
    subdivisionLevels: 3,
    mergeRegularStrips: true,
  });
  assert.equal(lRes.strictCheck.valid, true, `non-convex L SubD strict check failed: ${lRes.strictCheck.issues.join('; ')}`);
  assert.equal(checkBrep(lRes.brep, { strict: true }).valid, true);
  const lVol = brepMassProperties(lRes.brep, 1).volume;
  assert.ok(lVol > 1200 && lVol < 3000, `expected positive outward volume for non-convex L SubD solid, got ${lVol}`);
});
