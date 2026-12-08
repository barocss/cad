import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, withNode } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { friendly } from '../src/engine/errors';
import { pipeCommand, revolveCommand } from '../src/app/profileCommands';
import type { Ctx } from '../src/app/commands';

test('#2000 Revolve and Pipe refuse open sketches in available() with actionable guidance', () => {
  const doc = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'polygon',
    closed: false,
    points: [[10, 0], [20, 0], [20, 10]],
  });
  const ctx: Ctx = { doc, bodies: [], selection: { faces: [], edges: [], bodies: [], sketches: [0] } };

  const rev = revolveCommand.available(ctx);
  assert.equal(rev.ok, false);
  assert.match(rev.reason, /open.*Thin extrude/i);

  const pipe = pipeCommand.available(ctx);
  assert.equal(pipe.ok, false);
  assert.match(pipe.reason, /open.*Thin extrude/i);
});

test('#2000 Revolve and Pipe out-of-range angles surface friendly titles instead of generic kernel fallback', () => {
  const rectDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [10, 0], max: [20, 10] });
  const ctx: Ctx = { doc: rectDoc, bodies: [], selection: { faces: [], edges: [], bodies: [], sketches: [0] } };
  assert.equal(revolveCommand.available(ctx).ok, true);
  assert.equal(pipeCommand.available(ctx).ok, true);

  for (const deg of [0, -90, 400]) {
    const built = revolveCommand.build!(ctx, { axis: 'y', deg });
    const res = evaluateDoc(built, 1);
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.notEqual(res.error.title, 'The kernel could not build this');
      assert.match(res.error.title, /0° and 360°/);
    }
  }

  for (const bendAngle of [0, 200]) {
    const built = pipeCommand.build!(ctx, { h: 10, bend: 20, bendAngle, toward: 'x' });
    const res = evaluateDoc(built, 1);
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.notEqual(res.error.title, 'The kernel could not build this');
      assert.match(res.error.title, /0° and 180°/);
    }
  }
});

test('#2000 friendly() maps closed-loop INPUT refusals for revolve/sweep/extrude', () => {
  for (const op of ['revolve', 'sweep', 'extrude']) {
    const out = friendly(`${op} requires a closed sketch loop (use thin-extrude for open chains or splines)`, 'INPUT');
    assert.notEqual(out.title, 'The kernel could not build this');
    assert.match(out.title, /closed/i);
    assert.match(out.hint, /Thin extrude/i);
  }
});
