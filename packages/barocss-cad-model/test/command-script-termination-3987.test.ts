import assert from 'node:assert/strict';
import test from 'node:test';
import { createDefaultCadCommandRegistry } from '../src/commands/commandRegistry';
import { exportDocumentToCommandScript, runCommandScript } from '../src/commands/commandScript';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';

function volumeOf(doc: StudioDoc): number {
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok, ev.ok ? '' : `${ev.error.title}: ${ev.error.hint}`);
  assert.ok(ev.bodies.length > 0, 'expected at least one solid body');
  return ev.bodies.reduce((sum, b) => sum + (b.volume ?? 0), 0);
}

test('#3987 [1]: extrude To Next + op: join + target + from round-trips volume-exact through command script', () => {
  let doc: StudioDoc = { ...emptyDoc(), parameters: { STEP_Z: 12 } };
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [15, 20] }); // 0
  doc = withNode(doc, { kind: 'extrude', sketch: 0, from: { parameter: 'STEP_Z' }, height: 10 }); // 1
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [15, 0], max: [30, 20] }); // 2
  doc = withNode(doc, { kind: 'extrude', sketch: 2, from: 18, height: 10 }); // 3
  doc = withNode(doc, { kind: 'union', left: { node: 1, side: 'solid' }, right: { node: 3, side: 'solid' } }); // 4
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [5, 5], max: [25, 15] }); // 5
  doc = withNode(doc, { kind: 'extrude', sketch: 5, to: 'next', op: 'join', target: { node: 4, side: 'solid' } }); // 6

  const expectedVol = volumeOf(doc);
  assert.ok(Math.abs(expectedVol - 9000) < 0.1, `expected baseline 9000, got ${expectedVol}`);

  const exported = exportDocumentToCommandScript(doc, { name: 'extrude-to-next' });
  assert.deepEqual(exported.unsupportedNodes, []);

  const reg = createDefaultCadCommandRegistry();
  const replayed = runCommandScript(exported.script, { registry: reg });
  assert.equal(replayed.ok, true, `replay failed: ${JSON.stringify(replayed.refusal)}`);
  assert.equal(replayed.bodyCount, 1);
  assert.ok(
    Math.abs((replayed.volumeMm3 ?? 0) - expectedVol) < 0.1,
    `replayed volume ${replayed.volumeMm3} != ${expectedVol}`,
  );
});

test('#3987 [2]: extrude fromObject + to (literal plane / constructPoint / target faces across skipped node) round-trips volume-exact', () => {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10], suppressed: true }); // 0 (skipped)
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] }); // 1 -> 0
  doc = withNode(doc, {
    kind: 'extrude',
    sketch: 1,
    fromObject: { plane: { origin: [0, 0, 4], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
    to: { constructPoint: [0, 0, 18] },
  }); // 2 -> 1 (vol = 10 * 10 * 14 = 1400)

  const expectedVol = volumeOf(doc);
  assert.ok(Math.abs(expectedVol - 1400) < 0.1, `expected 1400, got ${expectedVol}`);

  const exported = exportDocumentToCommandScript(doc);
  assert.deepEqual(exported.unsupportedNodes, []);

  const reg = createDefaultCadCommandRegistry();
  const replayed = runCommandScript(exported.script, { registry: reg });
  assert.equal(replayed.ok, true, `replay failed: ${JSON.stringify(replayed.refusal)}`);
  assert.ok(
    Math.abs((replayed.volumeMm3 ?? 0) - expectedVol) < 0.1,
    `replayed volume ${replayed.volumeMm3} != ${expectedVol}`,
  );
});

test('#3987 [3]: revolve with to: { plane: "yz" } (omitted angle) round-trips exact 90 deg volume (never silent 360 deg 4x distortion)', () => {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [10, 0], max: [20, 10] }); // 0
  doc = withNode(doc, { kind: 'revolve', sketch: 0, axis: 'y', to: { plane: 'yz' } }); // 1

  const expectedVol = volumeOf(doc);
  const analyticQuarter = (2 * Math.PI * 15 * 100) * 0.25;
  assert.ok(Math.abs(expectedVol - analyticQuarter) < 0.25);

  const exported = exportDocumentToCommandScript(doc, { name: 'revolve-to-yz' });
  assert.deepEqual(exported.unsupportedNodes, []);

  const revStep = exported.script.commands.find(c => c.id === 'revolve');
  assert.ok(revStep);
  assert.equal('angle' in revStep.params, false, 'omitted angle must not be synthesized as 360');
  assert.deepEqual(revStep.params.to, { plane: 'yz' });

  const reg = createDefaultCadCommandRegistry();
  const replayed = runCommandScript(exported.script, { registry: reg });
  assert.equal(replayed.ok, true, `replay failed: ${JSON.stringify(replayed.refusal)}`);
  assert.ok(
    Math.abs((replayed.volumeMm3 ?? 0) - expectedVol) < 0.25,
    `replayed revolve volume ${replayed.volumeMm3} != 90-deg ${expectedVol} (must not distort to 360 deg!)`,
  );
});

test('#3987 [4]: hole counterbore + far: "same" + pattern and far countersink round-trip volume-exact', () => {
  // 4a. Stepped-bottom plate with patterned counterbored through-holes + far: 'same'
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 30] }); // 0
  doc = withNode(doc, { kind: 'extrude', sketch: 0, from: 0, height: 20 }); // 1
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [30, 0], max: [60, 30] }); // 2
  doc = withNode(doc, { kind: 'extrude', sketch: 2, from: 8, height: 12 }); // 3
  doc = withNode(doc, { kind: 'union', left: { node: 1, side: 'solid' }, right: { node: 3, side: 'solid' } }); // 4
  doc = withNode(doc, {
    kind: 'hole',
    parent: { node: 4, side: 'solid' },
    center: [15, 15],
    radius: 3,
    counterbore: { diameter: 10, depth: 3 },
    far: 'same',
    pattern: { count: 2, step: [30, 0] },
  }); // 5

  const expectedCbVol = volumeOf(doc);
  const exportedCb = exportDocumentToCommandScript(doc);
  assert.deepEqual(exportedCb.unsupportedNodes, []);

  const reg = createDefaultCadCommandRegistry();
  const replayedCb = runCommandScript(exportedCb.script, { registry: reg });
  assert.equal(replayedCb.ok, true, `counterbore replay failed: ${JSON.stringify(replayedCb.refusal)}`);
  assert.ok(
    Math.abs((replayedCb.volumeMm3 ?? 0) - expectedCbVol) < 0.1,
    `counterbore+far replayed volume ${replayedCb.volumeMm3} != ${expectedCbVol}`,
  );

  // 4b. Circular pattern with explicit far-side countersink
  let cskDoc = emptyDoc();
  cskDoc = withNode(cskDoc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 50] });
  cskDoc = withNode(cskDoc, { kind: 'extrude', sketch: 0, height: 10 });
  cskDoc = withNode(cskDoc, {
    kind: 'hole',
    parent: { node: 1, side: 'solid' },
    center: [37, 25],
    radius: 2.5,
    far: { type: 'countersink', diameter: 9, angle: 90 },
    pattern: { count: 4, about: [25, 25] },
  });

  const expectedCskVol = volumeOf(cskDoc);
  const exportedCsk = exportDocumentToCommandScript(cskDoc);
  assert.deepEqual(exportedCsk.unsupportedNodes, []);

  const replayedCsk = runCommandScript(exportedCsk.script, { registry: reg });
  assert.equal(replayedCsk.ok, true, `countersink replay failed: ${JSON.stringify(replayedCsk.refusal)}`);
  assert.ok(
    Math.abs((replayedCsk.volumeMm3 ?? 0) - expectedCskVol) < 0.1,
    `far countersink replayed volume ${replayedCsk.volumeMm3} != ${expectedCskVol}`,
  );
});

test('#3987 [5]: boundaries referencing unmapped/skipped nodes are recorded in unsupportedNodes (zero dangling refs or silent distortion)', () => {
  let doc: StudioDoc = { ...emptyDoc(), parameters: { TARGET_Z: 18 } };
  doc = withNode(doc, { kind: 'skeleton', name: 'RefPoint', points: [[0, 0, { parameter: 'TARGET_Z' }]], segments: [] }); // 0 (unsupported in script v1)
  doc = withNode(doc, { kind: 'offset-plane', source: { kind: 'plane', plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] } }, offset: 4 }); // 1 (unsupported in script v1)
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] }); // 2
  doc = withNode(doc, {
    kind: 'extrude',
    sketch: 2,
    fromObject: { planeRef: 1 },
    to: { constructPoint: 0 },
  }); // 3 -> must be recorded unsupported, NOT emitted broken!

  const exported = exportDocumentToCommandScript(doc);
  assert.ok(exported.unsupportedNodes.some(u => u.index === 3 && u.kind === 'extrude:fromObject'));
  assert.equal(exported.script.commands.some(c => c.id === 'extrude'), false);
  assert.ok(exported.warnings.some(w => w.includes('fromObject.planeRef')));

  // Direct command registry guards reject incomplete extrude and invalid hole counterbore/far payloads
  const reg = createDefaultCadCommandRegistry();
  const baseDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] });
  const missingExtent = reg.execute({ doc: baseDoc }, 'extrude', { sketch: 0 });
  assert.equal(missingExtent.ok, false);
  assert.equal(missingExtent.refusal.code, 'INVALID_PARAMS');

  const dualOp = reg.execute({ doc: baseDoc }, 'extrude', { sketch: 0, height: 10, op: 'new', operation: 'new' });
  assert.equal(dualOp.ok, false);
  assert.equal(dualOp.refusal.code, 'INVALID_PARAMS');

  const boxDoc = withNode(baseDoc, { kind: 'extrude', sketch: 0, height: 10 });
  const badFar = reg.execute({ doc: boxDoc }, 'hole', { center: [5, 5], radius: 2, far: { type: 'counterbore', diameter: -1, depth: 2 } });
  assert.equal(badFar.ok, false);
  assert.equal(badFar.refusal.code, 'INVALID_PARAMS');
});
