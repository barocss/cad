import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { formatSelectionContext } from '../src/app/commandPrereq';

test('#2161 formatSelectionContext reports selected sketches in the top Ribbon status chip', () => {
  const oneSketch = formatSelectionContext({ faces: [], edges: [], bodies: [], sketches: [3] }, 8, 16);
  assert.equal(oneSketch.active, true);
  assert.equal(oneSketch.label, '1 sketch · 8/16 ready');

  const twoSketches = formatSelectionContext({ faces: [], edges: [], bodies: [], sketches: [3, 5] }, 9, 16);
  assert.equal(twoSketches.active, true);
  assert.equal(twoSketches.label, '2 sketches · 9/16 ready');

  const none = formatSelectionContext({ faces: [], edges: [], bodies: [], sketches: [] }, 2, 16);
  assert.equal(none.active, false);
  assert.equal(none.label, 'No selection · 2/16 ready');
});

test('#2161 Escape in Sketch with drawn geometry switches active drawing tool to select before cancelling', () => {
  const src = readFileSync(resolve(import.meta.dirname, '../src/app/useStudioKeyboard.ts'), 'utf8');
  assert.match(src, /draft && !active && draft\.tool !== 'select' && \(draft\.shape \|\| draft\.done\?\.length\)/);
  assert.match(src, /sketch\.switchTool\('select'\)/);
});
