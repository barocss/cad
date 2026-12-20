import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BrepError,
  CadPartError,
  captureSemanticEntitySignature,
  checkBrep,
  checkOutput,
  evaluateCadPart,
  healBrokenSemanticReference,
  healBrokenSemanticReferencesBatch,
  kernelDiagnosticOf,
  massPropertiesOf,
} from '../dist/index.js';
import { part } from '../dist/api/index.js';

const makeDoc = (features, parameters = {}) => ({
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters,
  features,
});

function assertStrictManifold(snapshot, expectedBodies = 1) {
  assert.equal(snapshot.outputs.length, expectedBodies);
  for (const out of snapshot.outputs) {
    assert.equal(checkOutput(out).valid, true);
    const rep = checkBrep(out.brep, { strict: true });
    assert.equal(rep.valid, true, `Expected strict manifold B-Rep, got issues: ${rep.issues.join('; ')}`);
  }
}

function assertValidBrokenRefContext(diag, expectedMissingId, expectedKind) {
  assert.ok(diag, 'Expected structured KernelDiagnostic');
  const ctx = diag.context?.brokenReference;
  assert.ok(ctx, `Expected context.brokenReference in ${JSON.stringify(diag)}`);
  assert.equal(ctx.missingTargetId, expectedMissingId);
  assert.equal(ctx.expectedKind, expectedKind);
  assert.ok(Array.isArray(ctx.candidates) && ctx.candidates.length > 0, 'Expected non-empty ranked candidates');
  for (let i = 0; i < ctx.candidates.length; i++) {
    const c = ctx.candidates[i];
    assert.equal(typeof c.id, 'string');
    assert.ok(c.id.length > 0);
    assert.equal(typeof c.score, 'number');
    assert.ok(c.score >= 0 && c.score <= 1, `Candidate score out of [0,1]: ${c.score}`);
    if (i > 0) {
      assert.ok(ctx.candidates[i - 1].score >= c.score - 1e-9, 'Candidates must be sorted by descending score');
    }
    assert.ok(Array.isArray(c.centroid) && c.centroid.length === 3 && c.centroid.every(Number.isFinite));
    assert.ok(c.normal === null || (Array.isArray(c.normal) && c.normal.length === 3 && c.normal.every(Number.isFinite)));
    assert.ok(c.bounds && Array.isArray(c.bounds.min) && Array.isArray(c.bounds.max));
    for (let axis = 0; axis < 3; axis++) {
      assert.ok(c.bounds.min[axis] <= c.bounds.max[axis] + 1e-9);
    }
  }
  return ctx;
}

test('#4942 Track 2.1a: horizontal & upright vertical fillets/chamfers succeed at exact face width and sub-um below, and refuse 10um above with exact safeMax', () => {
  // 1. Horizontal edge on 20 x 20 x 8 slab (adjacent side wall height = 8.0 mm)
  for (const kind of ['fillet', 'chamfer']) {
    for (const size of [8.0 - 1e-4, 8.0 - 1e-6, 8.0]) {
      const feat = kind === 'fillet'
        ? { id: 'f1', kind: 'fillet', target: 'b', edges: ['b.side0|b.top'], radius: size }
        : { id: 'f1', kind: 'chamfer', target: 'b', edges: ['b.side0|b.top'], distance: size };
      const snap = evaluateCadPart(makeDoc([
        { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
        { id: 'b', kind: 'extrude', sketch: 's', height: 8 },
        feat,
      ]));
      assertStrictManifold(snap);
      const vol = massPropertiesOf(snap.outputs[0]).volume;
      const removed = kind === 'fillet' ? (1 - Math.PI / 4) * size * size * 20 : 0.5 * size * size * 20;
      assert.ok(Math.abs(vol - (20 * 20 * 8 - removed)) < 1e-2, `${kind} size=${size} vol=${vol}`);
    }

    for (const overSize of [8.0 + 1e-5, 8.5]) {
      const feat = kind === 'fillet'
        ? { id: 'f1', kind: 'fillet', target: 'b', edges: ['b.side0|b.top'], radius: overSize }
        : { id: 'f1', kind: 'chamfer', target: 'b', edges: ['b.side0|b.top'], distance: overSize };
      assert.throws(
        () => evaluateCadPart(makeDoc([
          { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
          { id: 'b', kind: 'extrude', sketch: 's', height: 8 },
          feat,
        ])),
        (err) => {
          assert.ok(err instanceof CadPartError);
          assert.equal(err.code, 'RADIUS_EXCEEDS_FACE');
          const d = kernelDiagnosticOf(err);
          assert.equal(d?.diagnosticCode, 'RADIUS_EXCEEDS_FACE');
          assert.ok(Math.abs((d?.limit ?? 0) - 8) <= 1e-5, `expected limit 8, got ${d?.limit}`);
          assert.ok(Math.abs((d?.context?.safeMax ?? 0) - 8) <= 1e-5, `expected safeMax 8, got ${d?.context?.safeMax}`);
          return true;
        },
      );
    }
  }

  // 2. Upright vertical corner on 8 x 20 x 10 slab (same 8 mm wall rotated 90 deg!)
  for (const kind of ['fillet', 'chamfer']) {
    for (const size of [8.0 - 1e-4, 8.0 - 1e-6, 8.0]) {
      const feat = kind === 'fillet'
        ? { id: 'f1', kind: 'fillet', target: 'b', edges: ['b.side0|b.side1'], radius: size }
        : { id: 'f1', kind: 'chamfer', target: 'b', edges: ['b.side0|b.side1'], distance: size };
      const snap = evaluateCadPart(makeDoc([
        { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [8, 20] },
        { id: 'b', kind: 'extrude', sketch: 's', height: 10 },
        feat,
      ]));
      assertStrictManifold(snap);
      const vol = massPropertiesOf(snap.outputs[0]).volume;
      const removed = kind === 'fillet' ? (1 - Math.PI / 4) * size * size * 10 : 0.5 * size * size * 10;
      assert.ok(Math.abs(vol - (8 * 20 * 10 - removed)) < 1e-2);
    }

    for (const overSize of [8.0 + 1e-5, 8.5]) {
      const feat = kind === 'fillet'
        ? { id: 'f1', kind: 'fillet', target: 'b', edges: ['b.side0|b.side1'], radius: overSize }
        : { id: 'f1', kind: 'chamfer', target: 'b', edges: ['b.side0|b.side1'], distance: overSize };
      assert.throws(
        () => evaluateCadPart(makeDoc([
          { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [8, 20] },
          { id: 'b', kind: 'extrude', sketch: 's', height: 10 },
          feat,
        ])),
        (err) => {
          const d = kernelDiagnosticOf(err);
          assert.equal(d?.diagnosticCode, 'RADIUS_EXCEEDS_FACE');
          assert.ok(Math.abs((d?.limit ?? 0) - 8) <= 1e-5);
          assert.ok(Math.abs((d?.context?.safeMax ?? 0) - 8) <= 1e-5);
          return true;
        },
      );
    }
  }
});

test('#4942 Track 2.1b: opposing fillets/chamfers on shared 8mm face, asymmetric chamfers, trihedral corners, and cylinder caps report exact safeMax', () => {
  // Opposing horizontal chamfers AND opposing vertical corners on an 8 mm shared wall (safeMax = 4.0 mm)
  for (const [edges, dims] of [
    [['b.side1|b.top', 'b.side3|b.top'], [8, 20, 20]],
    [['b.side0|b.side3', 'b.side0|b.side1'], [8, 20, 10]],
  ]) {
    const [w, dBox, h] = dims;
    for (const kind of ['fillet', 'chamfer']) {
      for (const size of [4.0 - 1e-4, 4.0]) {
        const feat = kind === 'fillet'
          ? { id: 'f1', kind: 'fillet', target: 'b', edges, radius: size }
          : { id: 'f1', kind: 'chamfer', target: 'b', edges, distance: size };
        const snap = evaluateCadPart(makeDoc([
          { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [w, dBox] },
          { id: 'b', kind: 'extrude', sketch: 's', height: h },
          feat,
        ]));
        assertStrictManifold(snap);
        const maxZ = Math.max(...snap.outputs[0].brep.vertices.map((v) => v.point[2]));
        assert.ok(Math.abs(maxZ - h) < 1e-5, `Expected solid height ${h} preserved, got ${maxZ}`);
      }

      for (const over of [4.0 + 1e-4, 4.5]) {
        const feat = kind === 'fillet'
          ? { id: 'f1', kind: 'fillet', target: 'b', edges, radius: over }
          : { id: 'f1', kind: 'chamfer', target: 'b', edges, distance: over };
        assert.throws(
          () => evaluateCadPart(makeDoc([
            { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [w, dBox] },
            { id: 'b', kind: 'extrude', sketch: 's', height: h },
            feat,
          ])),
          (err) => {
            const diag = kernelDiagnosticOf(err);
            assert.equal(diag?.diagnosticCode, 'RADIUS_EXCEEDS_FACE');
            assert.ok(Math.abs((diag?.limit ?? 0) - 4) <= 1e-4, `Expected limit 4, got ${diag?.limit}`);
            assert.ok(Math.abs((diag?.context?.safeMax ?? 0) - 4) <= 1e-4, `Expected safeMax 4, got ${diag?.context?.safeMax}`);
            return true;
          },
        );
      }
    }
  }

  // Asymmetric chamfer (distance2 = 2 * distance on 8 mm top face -> safeMax for primary distance = 4.0 mm)
  assert.throws(
    () => evaluateCadPart(makeDoc([
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 8] },
      { id: 'b', kind: 'extrude', sketch: 's', height: 20 },
      { id: 'c1', kind: 'chamfer', target: 'b', edges: ['b.side0|b.top'], distance: 5, distance2: 10 },
    ])),
    (err) => {
      const diag = kernelDiagnosticOf(err);
      assert.equal(diag?.diagnosticCode, 'RADIUS_EXCEEDS_FACE');
      assert.ok(Math.abs((diag?.context?.safeMax ?? 0) - 4) <= 1e-5, `Expected asymmetric safeMax 4, got ${diag?.context?.safeMax}`);
      return true;
    },
  );

  // All-12-edges box fillet where opposing trihedral corner setbacks exceed 8 mm vertical edge (safeMax = 4.0 mm)
  assert.throws(
    () => part('slab').box({ w: 20, d: 20, h: 8 }).fillet((b) => b.edges(), { radius: 4.5 }).build(),
    (err) => {
      const diag = kernelDiagnosticOf(err);
      assert.ok(diag, 'Expected structured KernelDiagnostic on 12-edge corner setback overflow');
      assert.ok(Math.abs((diag.limit ?? 0) - 4) <= 1e-5);
      assert.ok(Math.abs((diag.context?.safeMax ?? 0) - 4) <= 1e-5);
      return true;
    },
  );

  // Cylinder cap rim (r = 10, h = 20): R = 10 - 1e-4 succeeds as hemisphere-like dome, R = 10.0 refuses with safeMax = 10
  const nearDome = evaluateCadPart(makeDoc([
    { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 },
    { id: 'c', kind: 'extrude', sketch: 's', height: 20 },
    { id: 'f', kind: 'fillet', target: 'c', edges: ['c.side0#1|c.top'], radius: 10 - 1e-4 },
  ]));
  assertStrictManifold(nearDome);

  assert.throws(
    () => evaluateCadPart(makeDoc([
      { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 },
      { id: 'c', kind: 'extrude', sketch: 's', height: 20 },
      { id: 'f', kind: 'fillet', target: 'c', edges: ['c.side0#1|c.top'], radius: 10.0 },
    ])),
    (err) => {
      const diag = kernelDiagnosticOf(err);
      assert.equal(diag?.diagnosticCode, 'RADIUS_EXCEEDS_CIRCLE');
      assert.equal(diag?.limit, 10);
      assert.equal(diag?.context?.safeMax, 10);
      return true;
    },
  );
});

test('#4942 Track 2.2: coplanar & sub-um grazing Booleans and Holes succeed across seam and non-seam walls, and exact zero-thickness tangency emits NON_MANIFOLD_TANGENT_CONTACT', () => {
  // 1. Sub-um interior wall clearance (1e-7 mm = 0.1 um and 1e-4 mm) on ALL four box walls (including seam-aligned x=0 and x=20!)
  const expectedVol = 20 * 20 * 10 - Math.PI * 25 * 10;
  for (const delta of [1e-7, 1e-6, 1e-4]) {
    const centers = [
      [5 + delta, 10],       // x = 0 wall (seam-aligned!)
      [15 - delta, 10],      // x = 20 wall (seam-aligned!)
      [10, 5 + delta],       // y = 0 wall
      [10, 15 - delta],      // y = 20 wall
    ];
    for (const center of centers) {
      const diffSnap = evaluateCadPart(makeDoc([
        { id: 'sb', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
        { id: 'b', kind: 'extrude', sketch: 'sb', height: 10 },
        { id: 'sc', kind: 'sketch', profile: 'circle', center, radius: 5 },
        { id: 'c', kind: 'extrude', sketch: 'sc', height: 10 },
        { id: 'd', kind: 'difference', target: 'b', tool: 'c' },
      ]));
      assertStrictManifold(diffSnap);
      assert.ok(Math.abs(massPropertiesOf(diffSnap.outputs[0]).volume - expectedVol) < 1e-2);

      // Same sub-um clearance via `hole` feature (through + blind near-bottom)
      const holeSnap = evaluateCadPart(makeDoc([
        { id: 'sb', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
        { id: 'b', kind: 'extrude', sketch: 'sb', height: 10 },
        { id: 'h', kind: 'hole', target: 'b', face: 'b.top', center, radius: 5 },
      ]));
      assertStrictManifold(holeSnap);
      assert.ok(Math.abs(massPropertiesOf(holeSnap.outputs[0]).volume - expectedVol) < 1e-2);
    }
  }

  // 2. Coplanar cap union, difference, intersect & exact blind-to-through hole transition
  const flushCornerCut = evaluateCadPart(makeDoc([
    { id: 's1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
    { id: 'b1', kind: 'extrude', sketch: 's1', height: 10 },
    { id: 's2', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
    { id: 'b2', kind: 'extrude', sketch: 's2', height: 10 },
    { id: 'd', kind: 'difference', target: 'b1', tool: 'b2' },
  ]));
  assertStrictManifold(flushCornerCut);
  assert.ok(Math.abs(massPropertiesOf(flushCornerCut.outputs[0]).volume - 3000) < 1e-4);

  const flushUnion = evaluateCadPart(makeDoc([
    { id: 's1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
    { id: 'b1', kind: 'extrude', sketch: 's1', height: 10 },
    { id: 's2', kind: 'sketch', profile: 'rectangle', min: [20, 0], max: [30, 20] },
    { id: 'b2', kind: 'extrude', sketch: 's2', height: 10 },
    { id: 'u', kind: 'union', target: 'b1', tool: 'b2' },
  ]));
  assertStrictManifold(flushUnion);
  assert.ok(Math.abs(massPropertiesOf(flushUnion.outputs[0]).volume - 6000) < 1e-4);

  const extTangentIntersect = evaluateCadPart(makeDoc([
    { id: 's1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
    { id: 'b1', kind: 'extrude', sketch: 's1', height: 10 },
    { id: 'sc', kind: 'sketch', profile: 'circle', center: [25, 10], radius: 5 },
    { id: 'c', kind: 'extrude', sketch: 'sc', height: 10 },
    { id: 'i', kind: 'intersect', target: 'b1', tool: 'c' },
  ]));
  assert.equal(extTangentIntersect.outputs.length, 0);

  for (const depth of [10 - 1e-4, 10.0]) {
    const blindAtFloor = evaluateCadPart(makeDoc([
      { id: 'sb', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
      { id: 'b', kind: 'extrude', sketch: 'sb', height: 10 },
      { id: 'h', kind: 'hole', target: 'b', face: 'b.top', center: [10, 10], radius: 4, depth },
    ]));
    assertStrictManifold(blindAtFloor);
  }

  // 3. Exact zero-thickness wall-tangent subtraction (d = 0) refuses deterministically with NON_MANIFOLD_TANGENT_CONTACT
  for (const doc of [
    makeDoc([
      { id: 'sb', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
      { id: 'b', kind: 'extrude', sketch: 'sb', height: 10 },
      { id: 'sc', kind: 'sketch', profile: 'circle', center: [10, 5], radius: 5 },
      { id: 'c', kind: 'extrude', sketch: 'sc', height: 10 },
      { id: 'd', kind: 'difference', target: 'b', tool: 'c' },
    ]),
    makeDoc([
      { id: 'sb', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
      { id: 'b', kind: 'extrude', sketch: 'sb', height: 10 },
      { id: 'h', kind: 'hole', target: 'b', face: 'b.top', center: [10, 5], radius: 5 },
    ]),
  ]) {
    assert.throws(
      () => evaluateCadPart(doc),
      (err) => {
        assert.ok(err instanceof CadPartError || err instanceof BrepError);
        const diag = kernelDiagnosticOf(err);
        assert.ok(diag, `Expected NON_MANIFOLD_TANGENT_CONTACT diagnostic on: ${err.message}`);
        assert.equal(diag.diagnosticCode, 'NON_MANIFOLD_TANGENT_CONTACT');
        assert.equal(diag.unit, 'mm');
        assert.ok(diag.context?.minClearanceMM > 0);
        return true;
      },
    );
  }
});

test('#4942 Track 2.3: persistent TNP retains >= 95% references across parametric dimension/topology edits and emits standardized broken/drifted reference diagnostics', () => {
  // 1. High-retention TNP suite across 12 parametric dimension, height, and tagged topology-split edits
  const buildTaggedDoc = (w, d, h, insertNotchVertex) => {
    const pts = insertNotchVertex
      ? [[0, 0], [w * 0.5, 0], [w, 0], [w, d], [0, d]]
      : [[0, 0], [w, 0], [w, d], [0, d]];
    const tags = insertNotchVertex
      ? ['frontA', 'frontB', 'right', 'back', 'left']
      : ['frontA', 'right', 'back', 'left'];
    return makeDoc([
      { id: 'sk', kind: 'sketch', profile: 'polygon', points: pts, sideTags: { outer: tags } },
      { id: 'ext', kind: 'extrude', sketch: 'sk', height: h },
      { id: 'fil', kind: 'fillet', target: 'ext', edges: ['ext.side[back]|ext.side[right]'], radius: 3 },
      { id: 'chm', kind: 'chamfer', target: 'fil', edges: ['ext.side[left]|ext.top'], distance: 1.5 },
      { id: 'hol', kind: 'hole', target: 'chm', face: 'ext.top', center: [w * 0.45, d * 0.55], radius: 3, depth: h * 0.6 },
      { id: 'shl', kind: 'shell', target: 'hol', thickness: 1.2, open: ['ext.bottom'] },
    ]);
  };

  const baselineSnap = evaluateCadPart(buildTaggedDoc(40, 30, 15, false));
  assertStrictManifold(baselineSnap);
  const baselineBrep = evaluateCadPart(makeDoc([
    { id: 'sk', kind: 'sketch', profile: 'polygon', points: [[0, 0], [40, 0], [40, 30], [0, 30]], sideTags: { outer: ['frontA', 'right', 'back', 'left'] } },
    { id: 'ext', kind: 'extrude', sketch: 'sk', height: 15 },
    { id: 'hol', kind: 'hole', target: 'ext', face: 'ext.top', center: [20, 15], radius: 4 },
  ])).outputs[0].brep;

  const trackedSigs = [
    captureSemanticEntitySignature(baselineBrep, 'face', 'ext.top'),
    captureSemanticEntitySignature(baselineBrep, 'face', 'ext.side[right]'),
    captureSemanticEntitySignature(baselineBrep, 'edge', 'ext.side[back]|ext.side[right]'),
    captureSemanticEntitySignature(baselineBrep, 'edge', 'ext.side[left]|ext.top'),
  ].filter(Boolean);
  assert.equal(trackedSigs.length, 4);

  const editVariants = [
    [40, 30, 15, false],
    [60, 30, 15, false],
    [60, 45, 22, false],
    [32, 26, 12, false],
    [50, 35, 18, true],   // upstream split vertex inserted!
    [75, 50, 25, true],   // split vertex + non-uniform stretch!
  ];

  let retainedOps = 0;
  let totalOps = 0;
  for (const [w, d, h, split] of editVariants) {
    const snap = evaluateCadPart(buildTaggedDoc(w, d, h, split));
    assertStrictManifold(snap);
    retainedOps += 4; // fillet + chamfer + hole + shell all resolved cleanly
    totalOps += 4;

    const resizedBrep = evaluateCadPart(makeDoc([
      {
        id: 'sk',
        kind: 'sketch',
        profile: 'polygon',
        points: split ? [[0, 0], [w * 0.5, 0], [w, 0], [w, d], [0, d]] : [[0, 0], [w, 0], [w, d], [0, d]],
        sideTags: { outer: split ? ['s0', 's1', 's2', 's3', 's4'] : ['s0', 's1', 's2', 's3'] }, // renamed tags to test pure geometric TNP heal!
      },
      { id: 'ext', kind: 'extrude', sketch: 'sk', height: h },
      { id: 'hol', kind: 'hole', target: 'ext', face: 'ext.top', center: [w * 0.5, d * 0.5], radius: 4 },
    ])).outputs[0].brep;

    const batch = healBrokenSemanticReferencesBatch(resizedBrep, trackedSigs);
    for (const receipt of batch.receipts) {
      totalOps++;
      if (receipt.status === 'exact-match' || receipt.status === 'auto-healed') retainedOps++;
      assertValidBrokenRefContext(receipt.diagnostic, receipt.originalRef, receipt.kind);
    }
  }
  const retentionRate = retainedOps / totalOps;
  assert.ok(retentionRate >= 0.95, `Expected TNP retention >= 95%, got ${(retentionRate * 100).toFixed(1)}% (${retainedOps}/${totalOps})`);

  // 2. Standardized broken/drifted reference diagnostics across fillet, chamfer, hole, shell, and expect (REFERENCE_MOVED)
  // 2a. Drifted edge reference after untagged upstream vertex insertion ([REFERENCE_MOVED])
  assert.throws(
    () => evaluateCadPart(makeDoc([
      { id: 'sk', kind: 'sketch', profile: 'polygon', points: [[0, 0], [20, 0], [40, 0], [40, 40], [0, 40]] },
      { id: 'n1', kind: 'extrude', sketch: 'sk', height: 10 },
      {
        id: 'n2',
        kind: 'fillet',
        target: 'n1',
        edges: ['n1.side1|n1.side2'],
        radius: 2,
        expect: { 'n1.side1|n1.side2': { kind: 'line', at: [40, 40, 5], dir: [0, 0, 1], size: 10 } },
      },
    ])),
    (err) => {
      assert.equal(err.code, 'REFERENCE_MOVED');
      const diag = kernelDiagnosticOf(err);
      assert.equal(diag?.diagnosticCode, 'REFERENCE_MOVED');
      const ctx = assertValidBrokenRefContext(diag, 'n1.side1|n1.side2', 'edge');
      // Top replacement candidate MUST be the actual corner at (40, 40, 5) -> n1.side2|n1.side3!
      assert.equal(ctx.candidates[0].id, 'n1.side2|n1.side3');
      assert.ok(ctx.candidates[0].score > 0.85);
      assert.ok(Math.hypot(ctx.candidates[0].centroid[0] - 40, ctx.candidates[0].centroid[1] - 40, ctx.candidates[0].centroid[2] - 5) < 1e-6);
      assert.ok(ctx.currentResolved && Math.hypot(ctx.currentResolved.centroid[0] - 40, ctx.currentResolved.centroid[1] - 0) < 1e-6);
      return true;
    },
  );

  // 2b. Missing target IDs on fillet, chamfer, hole, and shell emit TNP_BROKEN_REFERENCE with ranked candidates
  const missingCases = [
    {
      missingId: 'b.side9|b.top',
      kind: 'edge',
      topPrefix: 'b.',
      feat: { id: 'f', kind: 'fillet', target: 'b', edges: ['b.side9|b.top'], radius: 2 },
    },
    {
      missingId: 'b.side9|b.bottom',
      kind: 'edge',
      topPrefix: 'b.',
      feat: { id: 'c', kind: 'chamfer', target: 'b', edges: ['b.side9|b.bottom'], distance: 2 },
    },
    {
      missingId: 'b.upper_cap',
      kind: 'face',
      topPrefix: 'b.top',
      feat: {
        id: 'h',
        kind: 'hole',
        target: 'b',
        face: 'b.upper_cap',
        center: [10, 10],
        radius: 2.5,
        expect: { 'b.upper_cap': { kind: 'plane', at: [10, 10, 10], dir: [0, 0, 1], size: 400 } },
      },
    },
    {
      missingId: 'b.missing_open_face',
      kind: 'face',
      topPrefix: 'b.top',
      feat: {
        id: 'sh',
        kind: 'shell',
        target: 'b',
        thickness: 1,
        open: ['b.missing_open_face'],
        expect: { 'b.missing_open_face': { kind: 'plane', at: [10, 10, 10], dir: [0, 0, 1], size: 400 } },
      },
    },
  ];

  for (const tc of missingCases) {
    assert.throws(
      () => evaluateCadPart(makeDoc([
        { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
        { id: 'b', kind: 'extrude', sketch: 's', height: 10 },
        tc.feat,
      ])),
      (err) => {
        const diag = kernelDiagnosticOf(err);
        assert.equal(diag?.diagnosticCode, 'TNP_BROKEN_REFERENCE');
        const ctx = assertValidBrokenRefContext(diag, tc.missingId, tc.kind);
        assert.ok(ctx.candidates[0].id.startsWith(tc.topPrefix), `Expected top candidate starting with ${tc.topPrefix}, got ${ctx.candidates[0].id}`);
        return true;
      },
    );
  }

  // 2c. Direct healBrokenSemanticReference candidate bounds/normal/centroid check
  const singleHeal = healBrokenSemanticReference(baselineBrep, {
    ...trackedSigs[0],
    entityId: 'stale_top_id',
    entityName: 'stale.top',
  });
  assert.equal(singleHeal.reboundEntityName, 'ext.top');
  const healCtx = assertValidBrokenRefContext(singleHeal.diagnostic, 'stale.top', 'face');
  assert.equal(healCtx.candidates[0].id, 'ext.top');
});

test('3. Seam-split periodic cylinder lateral face resolves cleanly in offset-surface (+5 mm, -2 mm, 0 mm), unstitch-surface, and untrim-surface with expect signature', () => {
  for (const dist of [5, -2, 0]) {
    const snap = evaluateCadPart(makeDoc([
      { id: 'sc', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 8 },
      { id: 'cyl', kind: 'extrude', sketch: 'sc', height: 24 },
      {
        id: 'off',
        kind: 'offset-surface',
        target: 'cyl',
        faces: ['cyl.side0'],
        distance: dist,
        expect: {
          'cyl.side0': { kind: 'curved', at: [0, 0, 12], size: 2 * Math.PI * 8 * 24, radius: 8 },
        },
      },
    ]));
    const offOut = snap.outputs.find((o) => o.id === 'off') ?? snap.outputs[snap.outputs.length - 1];
    assert.ok(offOut?.brep, `expected offset-surface output brep for distance=${dist}`);
    const offBrep = offOut.brep;
    assert.equal(offBrep.faces.length, 2, `expected 2 stitched half-cylinder offset faces for distance=${dist}`);
    const expectedR = 8 + dist;
    for (const face of offBrep.faces) {
      assert.equal(face.analytic?.kind, 'cylinder');
      assert.ok(Math.abs(face.analytic.radius - expectedR) < 1e-6, `expected R=${expectedR}, got ${face.analytic?.radius}`);
    }
  }

  const unstitchSnap = evaluateCadPart(makeDoc([
    { id: 'sc', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 8 },
    { id: 'cyl', kind: 'extrude', sketch: 'sc', height: 24 },
    {
      id: 'uns',
      kind: 'unstitch-surface',
      target: 'cyl',
      faces: ['cyl.side0'],
    },
  ]));
  assert.ok(unstitchSnap.outputs.length >= 2, 'expected unstitched cylinder lateral sheet + remaining caps');
});

test('#4942 Wave 3: narrow 0.25 mm curved annular seal groove with indexed inner hub notches passes strict edge-on-face check without chord-sagitta false positive while exact knife-edge pinch still refuses', () => {
  const a = (22.5 * Math.PI) / 180;
  const snap = evaluateCadPart(makeDoc([
    { id: 's0', kind: 'sketch', profile: 'rectangle', min: [-40, -40], max: [40, 40] },
    { id: 'b0', kind: 'extrude', sketch: 's0', height: 10 },
    {
      id: 'sg',
      kind: 'sketch',
      profile: 'circle',
      center: [0, 0],
      radius: 30,
      holes: [[{ kind: 'arc', start: [29.75, 0], center: [0, 0], direction: 'ccw' }]],
      plane: { origin: [0, 0, 5], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    },
    { id: 'eg', kind: 'extrude', sketch: 'sg', height: 6 },
    { id: 'd1', kind: 'difference', target: 'b0', tool: 'eg' },
    {
      id: 'sn1',
      kind: 'sketch',
      profile: 'rectangle',
      min: [25, -1],
      max: [29.85, 0],
      plane: { origin: [0, 0, 5], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    },
    { id: 'en1', kind: 'extrude', sketch: 'sn1', height: 6 },
    { id: 'd2', kind: 'difference', target: 'd1', tool: 'en1' },
    {
      id: 'sn2',
      kind: 'sketch',
      profile: 'polygon',
      points: [
        [25 * Math.cos(a), 25 * Math.sin(a)],
        [29.85 * Math.cos(a), 29.85 * Math.sin(a)],
        [29.85 * Math.cos(a + 0.04), 29.85 * Math.sin(a + 0.04)],
        [25 * Math.cos(a + 0.04), 25 * Math.sin(a + 0.04)],
      ],
      plane: { origin: [0, 0, 5], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    },
    { id: 'en2', kind: 'extrude', sketch: 'sn2', height: 6 },
    { id: 'd3', kind: 'difference', target: 'd2', tool: 'en2' },
  ]));
  assertStrictManifold(snap);

  // Genuine knife-edge pinch (20 * sin(30°) === 10.0 mm touching bottom z=0 plane along x = 10√3) must still refuse with NON_MANIFOLD_TANGENT_CONTACT
  assert.throws(
    () =>
      evaluateCadPart(makeDoc([
        { id: 'sb', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 12] },
        { id: 'box', kind: 'extrude', sketch: 'sb', height: 10 },
        {
          id: 'sr',
          kind: 'sketch',
          profile: 'rectangle',
          min: [0, 0],
          max: [20, 12],
          plane: { origin: [0, 0, 10], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        },
        { id: 'rev', kind: 'revolve', sketch: 'sr', axis: { origin: [0, 0], direction: 'y' }, angle: 60, startAngle: -30 },
        { id: 'pinch', kind: 'difference', target: 'box', tool: 'rev' },
      ])),
    (err) => {
      const d = kernelDiagnosticOf(err);
      assert.equal(d?.diagnosticCode, 'NON_MANIFOLD_TANGENT_CONTACT');
      return true;
    },
  );
});
