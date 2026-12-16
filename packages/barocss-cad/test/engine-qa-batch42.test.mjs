import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  checkBrep,
  diagnoseMesh,
  emptyCadPart,
  evaluateCadPart,
  sewBreps,
  tessellateBrep,
  unstitchSurfaceSheet,
} from '../dist/index.js';

test('#4207: tangent mirror keep:true on slot extrude emits 2 strict-manifold bodies with 0 non-manifold edges', () => {
  const slotLoop = [
    { kind: 'line', start: [6, 0] },
    { kind: 'arc', start: [24, 0], center: [24, 6], direction: 'ccw' },
    { kind: 'line', start: [24, 12] },
    { kind: 'arc', start: [6, 12], center: [6, 6], direction: 'ccw' },
  ];
  const baseSnap = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      { id: 's0', kind: 'sketch', profile: 'loop', segments: slotLoop },
      { id: 'e0', kind: 'extrude', sketch: 's0', height: 10 },
    ],
  });
  const baseVol = brepMassProperties(baseSnap.outputs[0].brep, 1).volume;

  const mirSnap = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      { id: 's0', kind: 'sketch', profile: 'loop', segments: slotLoop },
      { id: 'e0', kind: 'extrude', sketch: 's0', height: 10 },
      { id: 'm0', kind: 'mirror', target: 'e0', plane: 'yz', keep: true },
    ],
  });
  assert.equal(mirSnap.outputs.length, 2, 'tangent-only mirror must emit 2 separate manifold bodies');
  let totalVol = 0;
  for (const out of mirSnap.outputs) {
    const chk = checkBrep(out.brep, { strict: true });
    assert.equal(chk.valid, true, `mirrored body strict check failed: ${chk.issues.join('; ')}`);
    const mesh = tessellateBrep(out.brep);
    const diag = diagnoseMesh(mesh.positions, mesh.indices);
    assert.equal(diag.closed, true, 'each mirrored body must be closed');
    assert.equal(diag.nonManifoldEdges, 0, 'each mirrored body must have 0 non-manifold edges');
    totalVol += brepMassProperties(out.brep, 1).volume;
  }
  assert.ok(Math.abs(totalVol - 2 * baseVol) / (2 * baseVol) < 1e-6);
});

test('#4207: overlapping mirror keep:true still fuses cleanly into 1 watertight solid', () => {
  const overlapSlot = [
    { kind: 'line', start: [4, 0] },
    { kind: 'arc', start: [24, 0], center: [24, 6], direction: 'ccw' },
    { kind: 'line', start: [24, 12] },
    { kind: 'arc', start: [4, 12], center: [4, 6], direction: 'ccw' },
  ];
  const snap = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      { id: 's0', kind: 'sketch', profile: 'loop', segments: overlapSlot },
      { id: 'e0', kind: 'extrude', sketch: 's0', height: 10 },
      { id: 'm0', kind: 'mirror', target: 'e0', plane: 'yz', keep: true },
    ],
  });
  assert.equal(snap.outputs.length, 1);
  assert.equal(snap.outputs[0].brep.bodies.length, 1);
  assert.equal(checkBrep(snap.outputs[0].brep, { strict: true }).valid, true);
  const mesh = tessellateBrep(snap.outputs[0].brep);
  const diag = diagnoseMesh(mesh.positions, mesh.indices);
  assert.equal(diag.closed, true);
  assert.equal(diag.nonManifoldEdges, 0);
});

test('#4210: sewBreps caps default tolerance against micro-edges so sub-0.015mm adjacent edges do not collapse', () => {
  // Large 40mm prism (bbox*1e-3 = 0.04mm) containing consecutive 0.012mm chamfered micro-edges
  // similar to compressionSpring helical intersection segments.
  const pts = [
    [0, 0],
    [40, 0],
    [40, 20],
    [0.024, 20],
    [0.012, 19.995],
    [0, 19.988],
  ];
  const snap = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      { id: 's0', kind: 'sketch', profile: 'polygon', points: pts },
      { id: 'e0', kind: 'extrude', sketch: 's0', height: 30 },
    ],
  });
  const solid = snap.outputs[0].brep;
  const origVol = brepMassProperties(solid, 1).volume;

  const u = unstitchSurfaceSheet({ brep: solid, faceIds: [solid.faces[0].id] });
  const sewn = sewBreps({ breps: u.breps });
  const chk = checkBrep(sewn, { strict: true });
  assert.equal(chk.valid, true, `sewn micro-edge solid failed strict check: ${chk.issues.join('; ')}`);
  assert.equal(sewn.shells.length, 1);
  assert.equal(sewn.shells[0].closed, true);
  const sewnVol = brepMassProperties(sewn, 1).volume;
  assert.ok(
    Math.abs(sewnVol - origVol) / origVol < 1e-9,
    `expected volume ${origVol}, got ${sewnVol}`,
  );
});
