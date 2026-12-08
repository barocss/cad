import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { sketchProfileSummary } from '../src/ui/sketchSettledStatus.ts';
import { formatSketchRefusalMessage, SKETCH_MODIFY_TOOL_HINTS } from '../src/ui/sketchPresentation.tsx';

const stylesCss = readFileSync(resolve(process.cwd(), 'src/styles.css'), 'utf8');
const workspaceIaCss = readFileSync(resolve(process.cwd(), 'src/ui/workspace-ia.css'), 'utf8');
const viewportActionsSrc = readFileSync(resolve(process.cwd(), 'src/viewport/studioSketchViewportActions.ts'), 'utf8');

test('#1965 sketchProfileSummary avoids showing green Fully constrained while open ends remain', () => {
  const openLine = {
    kind: 'polygon' as const,
    closed: false,
    points: [[0, 0], [20, 0]] as [number, number][],
  };
  const activeSlot = {
    kind: 'slot' as const,
    a: [10, 10] as [number, number],
    b: [30, 10] as [number, number],
    r: 4,
  };
  const mixed = sketchProfileSummary({ shape: activeSlot, done: [openLine] }, null);
  assert.equal(mixed.closedProfiles, 1);
  assert.equal(mixed.openEnds, 2);
  assert.equal(mixed.profileLabel, '1 closed · 2 open ends');
  assert.equal(mixed.profileTone, 'warn');
  assert.equal(mixed.constraintLabel, 'Active shape constrained');
  assert.equal(mixed.constraintTone, 'muted');
  assert.equal(mixed.readyToExtrude, false);

  // When no open ends exist, active slot still shows green Fully constrained
  const closedOnly = sketchProfileSummary({ shape: activeSlot, done: [] }, null);
  assert.equal(closedOnly.constraintLabel, 'Fully constrained');
  assert.equal(closedOnly.constraintTone, 'ok');
  assert.equal(closedOnly.readyToExtrude, true);
});

test('#1965 formatSketchRefusalMessage translates bounded local nonconvergence into plain CAD guidance', () => {
  const raw = 'Length of edge 3 = 18: XY numerical sketch: Bounded local solve did not meet fixed residual tolerances; this is not an inconsistency proof';
  const formatted = formatSketchRefusalMessage(raw);
  assert.equal(formatted.summary, 'Length of edge 3 = 18 conflicts with existing constraints or dimensions.');
  assert.equal(formatted.detail, raw);

  const other = formatSketchRefusalMessage('Radius must be positive.');
  assert.equal(other.summary, 'Radius must be positive.');
  assert.equal(other.detail, undefined);

  assert.ok(SKETCH_MODIFY_TOOL_HINTS.trim);
  assert.ok(SKETCH_MODIFY_TOOL_HINTS.extend);
  assert.ok(SKETCH_MODIFY_TOOL_HINTS.split);
});

test('#1965 CSS keeps open done curves unfilled, Sketch icons at 24px !important, and Dimension clears picked on commit', () => {
  assert.match(stylesCss, /\.sk-shape\.done\.open\s*\{\s*fill:\s*none;\s*\}/);
  assert.match(workspaceIaCss, /\.sketch-ribbon-tile \.cad-icon[\s\S]*?width:\s*24px !important;/);
  assert.match(workspaceIaCss, /\.corner-left\s*\{[\s\S]*?min\(270px,/);
  assert.match(viewportActionsSrc, /sketch\.tool === 'dimension' \? \{ picked: \[\] \} : \{\}/);
});
