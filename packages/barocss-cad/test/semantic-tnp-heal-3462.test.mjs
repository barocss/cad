import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCadPart,
  booleanAnalytic,
  analyticOfFace,
  captureSemanticEntitySignature,
  healBrokenSemanticReference,
  healBrokenSemanticReferencesBatch,
} from '../dist/index.js';

const D = (features, parameters = {}) => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters, features });
const rectSketch = (id, x0, y0, x1, y1) => ({ id, kind: 'sketch', profile: 'rectangle', min: [x0, y0], max: [x1, y1] });
const circleSketch = (id, cx, cy, r) => ({ id, kind: 'sketch', profile: 'circle', center: [cx, cy], radius: r });
const extrude = (id, sketch, height, extra = {}) => ({ id, kind: 'extrude', sketch, height, ...extra });

const makeBox = (id, x0, y0, x1, y1, height, from = 0) => evaluateCadPart(D([
  rectSketch(`${id}_sk`, x0, y0, x1, y1),
  extrude(id, `${id}_sk`, height, from === 0 ? {} : { from }),
])).outputs[0].brep;

const makeCylinder = (id, cx, cy, r, height, from = 0) => evaluateCadPart(D([
  circleSketch(`${id}_sk`, cx, cy, r),
  extrude(id, `${id}_sk`, height, from === 0 ? {} : { from }),
])).outputs[0].brep;

function scrambleEntityNames(brep, prefix) {
  return {
    ...brep,
    faces: brep.faces.map((f, idx) => ({ ...f, id: `${prefix}_f_${idx}`, name: `${prefix}_face_${idx}` })),
    loops: brep.loops.map(l => {
      const fIdx = brep.faces.findIndex(f => f.id === l.face);
      return { ...l, face: fIdx >= 0 ? `${prefix}_f_${fIdx}` : l.face };
    }),
    edges: brep.edges.map((e, idx) => ({ ...e, id: `${prefix}_e_${idx}`, name: `${prefix}_edge_${idx}` })),
    coedges: brep.coedges.map(c => {
      const eIdx = brep.edges.findIndex(e => e.id === c.edge);
      return { ...c, edge: eIdx >= 0 ? `${prefix}_e_${eIdx}` : c.edge };
    }),
  };
}

test('#3462: auto-heals broken face and edge references after upstream resize + ID renumbering with KernelDiagnostic receipts', () => {
  const originalBox = makeBox('b1', 0, 0, 20, 10, 6);
  const topFace = originalBox.faces.find(f => {
    const a = analyticOfFace(f);
    return a && a.kind === 'plane' && a.normal[2] > 0.99;
  });
  const plusXFace = originalBox.faces.find(f => {
    const a = analyticOfFace(f);
    return a && a.kind === 'plane' && a.normal[0] > 0.99;
  });
  assert.ok(topFace && plusXFace);

  const topSig = captureSemanticEntitySignature(originalBox, 'face', topFace.id);
  const plusXSig = captureSemanticEntitySignature(originalBox, 'face', plusXFace.id);
  const edgeSig = captureSemanticEntitySignature(originalBox, 'edge', originalBox.edges[0].id);
  assert.ok(topSig && plusXSig && edgeSig);

  const editedBox = scrambleEntityNames(makeBox('b2', 0, 0, 24, 10, 6), 'rebuilt');

  const batch = healBrokenSemanticReferencesBatch(editedBox, [topSig, plusXSig, edgeSig]);
  assert.equal(batch.summary.total, 3);
  assert.equal(batch.summary.autoHealed, 3);
  assert.equal(batch.summary.unrecoverable, 0);
  assert.equal(batch.diagnostics.length, 3);

  const [topReceipt, plusXReceipt, edgeReceipt] = batch.receipts;
  assert.equal(topReceipt.status, 'auto-healed');
  assert.ok(topReceipt.confidence >= 0.85, `expected high top-face confidence, got ${topReceipt.confidence}`);
  assert.equal(topReceipt.diagnostic.diagnosticCode, 'TNP_REF_AUTO_HEALED');
  assert.equal(topReceipt.diagnostic.unit, 'ratio');
  assert.ok(topReceipt.diagnostic.recoveryHint && topReceipt.diagnostic.recoveryHint.includes('Auto-healed'));

  const healedTopFace = editedBox.faces.find(f => f.id === topReceipt.reboundEntityId);
  assert.ok(healedTopFace && analyticOfFace(healedTopFace)?.kind === 'plane' && analyticOfFace(healedTopFace).normal[2] > 0.99);

  const healedPlusXFace = editedBox.faces.find(f => f.id === plusXReceipt.reboundEntityId);
  assert.ok(healedPlusXFace && analyticOfFace(healedPlusXFace)?.kind === 'plane' && analyticOfFace(healedPlusXFace).normal[0] > 0.99);

  assert.equal(edgeReceipt.status, 'auto-healed');
  assert.ok(edgeReceipt.reboundEntityId !== null);
});

test('#3462: rebinds cylindrical bore face using surface type + radius ratio + neighbor signature after Boolean edit', () => {
  const plate1 = makeBox('p1', 0, 0, 30, 20, 8);
  const hole1 = makeCylinder('h1', 15, 10, 4, 12, -2);
  const withHole1 = booleanAnalytic(plate1, hole1, 'difference', 'ph1');

  const bore1 = withHole1.faces.find(f => {
    const a = analyticOfFace(f);
    return a && a.kind === 'cylinder' && a.outward === -1;
  });
  assert.ok(bore1);
  const boreSig = captureSemanticEntitySignature(withHole1, 'face', bore1.id);
  assert.ok(boreSig && boreSig.surfaceKind === 'cylinder' && Math.abs(boreSig.radiusMM - 4) < 1e-3);

  const plate2 = makeBox('p2', 0, 0, 30, 20, 8);
  const hole2 = makeCylinder('h2', 15, 10, 4.2, 12, -2);
  const withHole2 = scrambleEntityNames(booleanAnalytic(plate2, hole2, 'difference', 'ph2'), 'after_edit');

  const receipt = healBrokenSemanticReference(withHole2, boreSig);
  assert.ok(receipt.status === 'auto-healed' || receipt.status === 'needs-review');
  assert.ok(receipt.reboundEntityId !== null);
  const reboundFace = withHole2.faces.find(f => f.id === receipt.reboundEntityId);
  const reboundAnalytic = reboundFace ? analyticOfFace(reboundFace) : undefined;
  assert.ok(reboundAnalytic && reboundAnalytic.kind === 'cylinder' && reboundAnalytic.outward === -1);
  assert.equal(receipt.topCandidates[0].breakdown.surfaceTypeMatch, 1);
  assert.ok(receipt.topCandidates[0].breakdown.areaRadiusRatio > 0.9);
});

test('#3462: reports unrecoverable diagnostic when target geometry has no compatible surface', () => {
  const box = makeBox('b_only', 0, 0, 10, 10, 10);
  const syntheticMissingSphereSig = {
    kind: 'face',
    entityId: 'deleted_sphere_face',
    centroid: [500, 500, 500],
    relativeCentroid: [10, 10, 10],
    normalOrAxis: [0, 0, 1],
    surfaceKind: 'sphere',
    areaOrLengthMM: 5000,
    radiusMM: 50,
    outward: -1,
    neighborKinds: ['torus', 'cone'],
    neighborNormals: [[0, 1, 0]],
    adjacentEntityIds: [],
  };

  const receipt = healBrokenSemanticReference(box, syntheticMissingSphereSig, {
    autoAcceptConfidence: 0.85,
    reviewConfidence: 0.60,
  });
  assert.equal(receipt.status, 'unrecoverable');
  assert.equal(receipt.reboundEntityId, null);
  assert.equal(receipt.diagnostic.diagnosticCode, 'TNP_REF_UNRECOVERABLE');
});


test('#5170: deleted localized hole does NOT silently auto-heal onto neighboring hole 2.5 diameters away, and null inputs throw RangeError', () => {
  const plate = makeBox('plate5170', 0, 0, 400, 400, 20);
  const holeA = makeCylinder('holeA5170', 100, 100, 5, 22, -1);
  const holeB = makeCylinder('holeB5170', 125, 100, 5, 22, -1);
  const before = booleanAnalytic(booleanAnalytic(plate, holeA, 'difference'), holeB, 'difference');
  const holeASig = before.faces
    .map(f => captureSemanticEntitySignature(before, 'face', f.id))
    .find(s => s && s.surfaceKind === 'cylinder' && Math.hypot(s.centroid[0] - 100, s.centroid[1] - 100) < 6);
  assert.ok(holeASig, 'must capture signature for deleted hole A');

  const afterDeleteA = booleanAnalytic(plate, holeB, 'difference');
  const brokenSig = { ...holeASig, entityId: 'deleted_holeA', entityName: 'holeA.cyl' };
  const single = healBrokenSemanticReference(afterDeleteA, brokenSig);
  assert.notEqual(single.status, 'auto-healed', 'deleted hole must never silently auto-heal onto neighbor 2.5 diameters away');
  assert.equal(single.status, 'needs-review');
  assert.equal(single.diagnostic.diagnosticCode, 'TNP_REF_NEEDS_REVIEW');

  const batch = healBrokenSemanticReferencesBatch(afterDeleteA, [brokenSig]);
  assert.equal(batch.receipts.length, 1);
  assert.equal(batch.receipts[0].status, 'needs-review');
  assert.equal(batch.summary.autoHealed, 0);
  assert.equal(batch.summary.needsReview, 1);

  assert.throws(() => healBrokenSemanticReference(null, null), RangeError);
  assert.throws(() => healBrokenSemanticReference(afterDeleteA, null), RangeError);
  assert.throws(() => healBrokenSemanticReferencesBatch(null, []), RangeError);
  assert.throws(() => healBrokenSemanticReferencesBatch(afterDeleteA, null), RangeError);
});
