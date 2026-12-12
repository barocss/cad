import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyTopologyDirectFaceEdit,
  booleanAnalytic,
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  exportStep,
  faceGeometry,
  finishBrepEdges,
  importStep,
  kernelDiagnosticOf,
  previewTopologyDirectFaceEdit,
  recognizeDirectFeatures,
} from '../dist/index.js';

function makeBox(id, x0, y0, x1, y1, z0, z1) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: `${id}_sk`, kind: 'sketch', profile: 'rectangle', min: [x0, y0], max: [x1, y1] },
      { id, kind: 'extrude', sketch: `${id}_sk`, height: z1 - z0, from: z0 },
    ],
  }).outputs[0].brep;
}

function findFaceByNormal(brep, targetN, zHint) {
  let best = null;
  let bestScore = -Infinity;
  for (const f of brep.faces) {
    const g = faceGeometry(f);
    if (g.kind !== 'plane') continue;
    const d = g.n[0] * targetN[0] + g.n[1] * targetN[1] + g.n[2] * targetN[2];
    if (d < 0.99) continue;
    let score = d;
    if (zHint !== undefined) {
      score -= Math.abs(g.o[2] - zHint) * 1e-2;
    }
    if (score > bestScore) {
      bestScore = score;
      best = f;
    }
  }
  assert.ok(best, `no planar face matching normal [${targetN.join(',')}]`);
  return best.name ?? best.id;
}

function findTopEdgeAtY(brep, targetY, maxZ) {
  for (const e of brep.edges) {
    const cps = e.curve?.controlPoints;
    if (!cps || cps.length < 2) continue;
    const p0 = cps[0];
    const p1 = cps[cps.length - 1];
    if (Math.abs(p0[2] - maxZ) > 0.15 || Math.abs(p1[2] - maxZ) > 0.15) continue;
    if (Math.abs(p0[1] - targetY) < 0.15 && Math.abs(p1[1] - targetY) < 0.15 && Math.abs(p1[0] - p0[0]) > 5) {
      return e.name ?? e.id;
    }
  }
  throw new Error(`No top edge at y=${targetY}, z=${maxZ}`);
}

function stripNames(brep) {
  return {
    ...brep,
    faces: brep.faces.map(f => {
      const copy = { ...f };
      delete copy.name;
      return copy;
    }),
    edges: brep.edges.map(e => {
      const copy = { ...e };
      delete copy.name;
      return copy;
    }),
  };
}

test('#3487: Automatic Un-Fillet -> Local Mold Draft -> Re-Fillet loop on history-free imported STEP solid', () => {
  // 60 x 40 x 24 mm block with R3 fillet on top front edge (y=0, z=24)
  let block = makeBox('mold_blk', 0, 0, 60, 40, 0, 24);
  const topFrontEdge = findTopEdgeAtY(block, 0, 24);
  block = finishBrepEdges(block, [topFrontEdge], 3, 'fillet', 'f_front');

  // Round-trip through STEP and strip all face/edge names
  const imported = stripNames(importStep(exportStep(block, { name: 'DRAFT_STEP_PART' })));
  assert.equal(checkBrep(imported, { strict: true }).valid, true);

  // Locate the front vertical wall (normal [0, -1, 0])
  const frontWall = findFaceByNormal(imported, [0, -1, 0]);

  // Apply 5° mold draft around neutral plane z=0 with pullDirection +Z
  const res = applyTopologyDirectFaceEdit(
    imported,
    {
      faces: [frontWall],
      mode: 'draft',
      pullDirection: [0, 0, 1],
      neutralPlane: { origin: [0, 0, 0], normal: [0, 0, 1] },
      draftAngleDeg: 5,
    },
    { autoReblend: true, reblendPolicy: 'strict' },
  );

  assert.equal(res.check.valid, true, 'drafted + re-filleted solid must pass strict checkBrep');
  assert.equal(res.unblendedBlends.length, 1, 'should automatically unblend the attached R3 fillet');
  assert.equal(res.reblendedEdgeNames.length, 1, 'should automatically restore the fillet on the drafted edge');
  assert.deepEqual(res.restoredContinuities, ['G1']);
  assert.equal(res.failedReblends.length, 0);
  // Positive draft along +Z tilts the front wall inward -> volume strictly decreases
  // Exact wedge removed on 60x24 wall at 5° ≈ 0.5 * 24 * (24 * tan(5°)) * 60 ≈ 1511.8 mm³
  assert.ok(res.volumeDeltaMM3 < -1200 && res.volumeDeltaMM3 > -1800, `expected draft ΔV ≈ -1512 mm³, got ${res.volumeDeltaMM3}`);

  // Verify re-recognition sees the restored R3 fillet
  const recAfter = recognizeDirectFeatures(res.brep);
  assert.equal(recAfter.counts.fillets, 1);
  assert.ok(Math.abs(recAfter.features.find(f => f.kind === 'fillet').radiusMM - 3) < 0.05);
});

test('#3487: Automatic Un-Fillet -> Local Face Tilt (Rotate) -> Re-Fillet loop', () => {
  let block = makeBox('tilt_blk', 0, 0, 60, 40, 0, 24);
  const topBackEdge = findTopEdgeAtY(block, 40, 24);
  block = finishBrepEdges(block, [topBackEdge], 2.5, 'fillet', 'f_back');

  const topFace = findFaceByNormal(block, [0, 0, 1]);
  const res = applyTopologyDirectFaceEdit(
    block,
    {
      faces: [topFace],
      mode: 'rotate',
      pivot: [30, 20, 24],
      axis: [1, 0, 0],
      angleDeg: 6,
    },
    { autoReblend: true, reblendPolicy: 'strict' },
  );

  assert.equal(res.check.valid, true);
  assert.equal(res.unblendedBlends.length, 1);
  assert.equal(res.reblendedEdgeNames.length, 1);
  assert.equal(res.failedReblends.length, 0);
  // Rotating about the face center preserves volume closely
  assert.ok(Math.abs(res.volumeDeltaMM3) < 50, `centered tilt should nearly preserve volume, ΔV=${res.volumeDeltaMM3}`);
});

test('#3487: Topology-changing local face push/pull merges and splits across adjacent step faces', () => {
  // Stepped L-block: base 80x40x12 + raised left tower 40x40x24 (z=12..24)
  const base = makeBox('step_base', 0, 0, 80, 40, 0, 12);
  const tower = makeBox('step_tower', 0, 0, 40, 40, 12, 24);
  const stepped = booleanAnalytic(base, tower, 'union', { id: 'l_step' });
  const initVol = brepMassProperties(stepped, 1).volume; // 38400 + 19200 = 57600 mm³
  assert.ok(Math.abs(initVol - 57600) < 1.0);

  // Case 1 (Topology-changing inward pull): pull the raised tower top face (z=24) down by -16 mm to z=8,
  // crossing right past the z=12 lower deck!
  const towerTop = findFaceByNormal(stepped, [0, 0, 1], 24);
  const pullRes = applyTopologyDirectFaceEdit(
    stepped,
    { faces: [towerTop], mode: 'offset', distanceMM: -16 },
    { allowTopologyChange: true, autoReblend: false },
  );
  assert.equal(pullRes.check.valid, true, 'topology-changing pull must stay strict-valid');
  assert.equal(pullRes.topologyChanged, true);
  assert.equal(pullRes.topologyChangeKind, 'boolean-difference-split');
  // Expected volume: 40*40*8 + 40*40*12 = 12800 + 19200 = 32000 mm³ (ΔV = -25600 mm³)
  assert.ok(Math.abs(pullRes.volumeAfterMM3 - 32000) < 2.0, `expected 32000 mm³, got ${pullRes.volumeAfterMM3}`);

  // Case 2 (Topology-changing outward union): push the lower deck (z=12 on x=40..80) UP by +18 mm to z=30,
  // crossing past the z=24 tower top!
  const lowerDeck = findFaceByNormal(stepped, [0, 0, 1], 12);
  const pushRes = applyTopologyDirectFaceEdit(
    stepped,
    { faces: [lowerDeck], mode: 'offset', distanceMM: 18 },
    { allowTopologyChange: true, autoReblend: false },
  );
  assert.equal(pushRes.check.valid, true, 'topology-changing push must stay strict-valid');
  assert.equal(pushRes.topologyChanged, true);
  assert.equal(pushRes.topologyChangeKind, 'boolean-union-merge');
  // Expected volume: 40*40*24 + 40*40*30 = 38400 + 48000 = 86400 mm³
  assert.ok(Math.abs(pushRes.volumeAfterMM3 - 86400) < 2.0, `expected 86400 mm³, got ${pushRes.volumeAfterMM3}`);
});

test('#3487: Non-destructive live preview & best-effort fallback emit structured KernelDiagnostic when extreme move breaks re-fillet', () => {
  // 50 x 40 x 20 mm block with a large R5 fillet on top front edge
  let block = makeBox('ext_blk', 0, 0, 50, 40, 0, 20);
  const topFront = findTopEdgeAtY(block, 0, 20);
  block = finishBrepEdges(block, [topFront], 5, 'fillet', 'f_r5');

  // Extreme downward offset of top face by -16 mm leaves a 4 mm thin plate where R5 fillet cannot fit!
  const topFace = findFaceByNormal(block, [0, 0, 1]);

  // 1. Live gizmo preview must NOT throw; it returns valid sharp fallback + structured diagnostic
  const preview = previewTopologyDirectFaceEdit(block, {
    faces: [topFace],
    mode: 'offset',
    distanceMM: -16,
  });
  assert.equal(preview.valid, true, 'preview must provide a valid sharp fallback B-Rep');
  assert.equal(preview.canCommitStrict, false, 'strict commit must be flagged unavailable when R5 cannot be restored');
  assert.ok(preview.sharpFallbackBrep, 'sharpFallbackBrep must be populated');
  assert.equal(preview.failedReblends.length, 1);
  assert.equal(preview.diagnostics.length, 1);
  assert.equal(preview.diagnostics[0].diagnosticCode, 'DIRECT_EDIT_REBLEND_SKIPPED_AFTER_EXTREME_MOVE');

  // 2. Strict commit throws structured BarocssError with KernelDiagnostic
  assert.throws(
    () => applyTopologyDirectFaceEdit(block, { faces: [topFace], mode: 'offset', distanceMM: -16 }, { reblendPolicy: 'strict' }),
    err => {
      const d = kernelDiagnosticOf(err);
      assert.ok(d);
      assert.equal(d.diagnosticCode, 'DIRECT_EDIT_REBLEND_SKIPPED_AFTER_EXTREME_MOVE');
      return true;
    },
  );

  // 3. Best-effort commit keeps valid sharp solid and returns diagnostic
  const bestEffort = applyTopologyDirectFaceEdit(
    block,
    { faces: [topFace], mode: 'offset', distanceMM: -16 },
    { reblendPolicy: 'best-effort' },
  );
  assert.equal(bestEffort.check.valid, true);
  assert.equal(bestEffort.failedReblends.length, 1);
  assert.ok(Math.abs(bestEffort.volumeAfterMM3 - 50 * 40 * 4) < 1.0);
});

test('#3487: Negative controls emit structured KernelDiagnostic for parallel draft face and out-of-range angle', () => {
  const block = makeBox('neg_blk', 0, 0, 40, 40, 0, 20);
  const topFace = findFaceByNormal(block, [0, 0, 1]);

  assert.throws(
    () =>
      applyTopologyDirectFaceEdit(block, {
        faces: [topFace],
        mode: 'draft',
        pullDirection: [0, 0, 1],
        neutralPlane: { origin: [0, 0, 0], normal: [0, 0, 1] },
        draftAngleDeg: 5,
      }),
    err => {
      const d = kernelDiagnosticOf(err);
      assert.ok(d);
      assert.equal(d.diagnosticCode, 'DIRECT_EDIT_DRAFT_PARALLEL_FACE');
      return true;
    },
  );

  const sideFace = findFaceByNormal(block, [0, -1, 0]);
  assert.throws(
    () =>
      applyTopologyDirectFaceEdit(block, {
        faces: [sideFace],
        mode: 'draft',
        pullDirection: [0, 0, 1],
        neutralPlane: { origin: [0, 0, 0], normal: [0, 0, 1] },
        draftAngleDeg: 75,
      }),
    err => {
      const d = kernelDiagnosticOf(err);
      assert.ok(d);
      assert.equal(d.diagnosticCode, 'DIRECT_EDIT_INVALID_DIMENSION');
      return true;
    },
  );
});
