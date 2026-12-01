import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import {
  applyContactStopToMove,
  formatContactStopBadge,
  sanitizeClearanceMm,
} from '../src/viewport/gizmoContactStop';

function addBox(doc: StudioDoc, minX: number, minY: number, w: number, d: number, h: number): StudioDoc {
  const s = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [minX, minY], max: [minX + w, minY + d] });
  return withNode(s, { kind: 'extrude', sketch: s.nodes.length - 1, height: h });
}

test('Studio gizmoContactStop allows penetration when OFF and clamps at 0.00 mm Contact when ON', () => {
  let doc = emptyDoc();
  doc = addBox(doc, 0, 0, 20, 20, 20);
  doc = addBox(doc, 50, -10, 10, 40, 40);
  const evaluated = evaluateDoc(doc, 1);
  if (!evaluated.ok) assert.fail('Expected evaluation to succeed');
  const { bodies } = evaluated;
  const [mover, wall] = bodies;

  // Contact Stop OFF: drags freely into the wall at +45 mm
  const off = applyContactStopToMove({
    moving: mover,
    obstacles: [wall],
    startOffset: [0, 0, 0],
    targetOffset: [45, 0, 0],
    settings: { enabled: false, clearanceMm: 0 },
  });
  assert.deepEqual(off.move, [45, 0, 0]);
  assert.equal(off.feedback, null);

  // Contact Stop ON (0 mm clearance): clamps to exact 30 mm and produces `0.00 mm Contact` badge + face highlight
  const on = applyContactStopToMove({
    moving: mover,
    obstacles: [wall],
    startOffset: [0, 0, 0],
    targetOffset: [45, 0, 0],
    settings: { enabled: true, clearanceMm: 0 },
  });
  assert.ok(Math.abs(on.move[0] - 30) < 1e-4, `expected clamped x=30, got ${on.move[0]}`);
  assert.ok(on.feedback !== null);
  assert.equal(on.feedback.hitBodyKey, wall.key);
  assert.equal(formatContactStopBadge(on.feedback), '0.00 mm Contact');
  assert.ok(on.feedback.highlight !== null && on.feedback.highlight.perimeter.length >= 4);

  // Contact Stop ON (2 mm clearance): clamps to exact 28 mm and produces `2.00 mm Contact`
  const withMargin = applyContactStopToMove({
    moving: mover,
    obstacles: [wall],
    startOffset: [0, 0, 0],
    targetOffset: [45, 0, 0],
    settings: { enabled: true, clearanceMm: 2 },
  });
  assert.ok(Math.abs(withMargin.move[0] - 28) < 1e-3);
  assert.ok(withMargin.feedback !== null);
  assert.equal(formatContactStopBadge(withMargin.feedback), '2.00 mm Contact');

  // Clearance sanitization rejects negative/NaN inputs
  assert.equal(sanitizeClearanceMm(-5), 0);
  assert.equal(sanitizeClearanceMm(Number.NaN), 0);
  assert.equal(sanitizeClearanceMm(2.5), 2.5);
});
