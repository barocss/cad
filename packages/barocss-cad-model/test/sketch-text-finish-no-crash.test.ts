import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { emptyDoc, withNode, type SketchNode } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import { fontFromBytes } from '../src/engine/font/source';
import { pinBlobs } from '../src/engine/blobs';
import { profileMiddle, profileRings } from '../src/app/profiles';
import { commands, type Ctx } from '../src/app/commands';
import { createSketchTextShape, sketchShapesToTexts } from '../src/sketch/explodeText';

const FONTS_DIR = resolve(import.meta.dirname, '../../../apps/cad-studio/test/fixtures/fonts');

test('Unexploded profile="text" sketch renders preview rings and midpoint without crashing and guides user to Explode text', async t => {
  const bytes = new Uint8Array(readFileSync(resolve(FONTS_DIR, 'abeezee/ABeeZee-Regular.ttf')));
  const font = await fontFromBytes(bytes, { filename: 'ABeeZee-Regular.ttf' });
  t.after(pinBlobs([font.blob]));

  const shape = createSketchTextShape({ text: 'CAD', font, at: [10, 5], size: 8 });
  const textSketch: SketchNode = {
    kind: 'sketch',
    profile: 'text',
    texts: sketchShapesToTexts([shape]),
  };
  const doc = withNode(emptyDoc(), textSketch);
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok, ev.ok ? '' : `${ev.error.title}: ${ev.error.detail}`);

  // Previously threw `Error: explode sketch text first (explode-text)` inside React render!
  const rings = profileRings(textSketch, {});
  assert.ok(Array.isArray(rings) && rings.length > 0, 'expected preview glyph outlines for finished text sketch');
  const mid = profileMiddle(textSketch, {});
  assert.ok(Number.isFinite(mid[0]) && Number.isFinite(mid[1]), 'expected finite midpoint for text sketch');

  // Solid profile commands cleanly refuse unexploded text sketches instead of crashing
  const ctx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [], faces: [], edges: [], sketches: [0] } };
  for (const id of ['extrude', 'revolve', 'pipe'] as const) {
    const cmd = commands.find(c => c.id === id)!;
    const avail = cmd.available(ctx);
    assert.equal(avail.ok, false, `${id} should refuse unexploded text sketch`);
    assert.match(avail.reason, /Explode text/i);
  }

  // Explode text command IS available on the finished text sketch
  const explodeCmd = commands.find(c => c.id === 'explode-text')!;
  assert.equal(explodeCmd.available(ctx).ok, true);
});
