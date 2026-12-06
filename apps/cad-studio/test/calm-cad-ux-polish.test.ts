import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { awaitingSelectionHint } from '../src/app/useFeatureDiagnostic.ts';

const STUDIO_ROOT = path.resolve(import.meta.dirname, '..');

test('Empty-selection Fillet, Chamfer, and Shell show calm CAD selection guidance instead of refusal error walls', () => {
  const empty = { edges: [], faces: [], bodies: [] };
  assert.ok(awaitingSelectionHint('fillet', empty)?.includes('Select one or more edges or a face'));
  assert.ok(awaitingSelectionHint('chamfer', empty)?.includes('Select one or more edges or a face'));
  assert.ok(awaitingSelectionHint('shell', empty)?.includes('Select one or more open faces'));

  // Once an edge or face is selected, normal kernel validation resumes
  assert.equal(awaitingSelectionHint('fillet', { edges: [{ body: 0, edge: 0 } as never], faces: [], bodies: [] }), null);
  assert.equal(awaitingSelectionHint('extrude', empty), null);
});

test('Design Inspector places VerificationLabsDrawer at the bottom of Dock after PreviewSection, not above modeling tools', () => {
  const inspectorSrc = fs.readFileSync(
    path.join(STUDIO_ROOT, 'src/app/controllers/StudioInspectorColumn.tsx'),
    'utf8',
  );
  const appSrc = fs.readFileSync(path.join(STUDIO_ROOT, 'src/App.tsx'), 'utf8');

  assert.equal(
    inspectorSrc.includes('<VerificationLabsDrawer'),
    false,
    'VerificationLabsDrawer must not appear above Centre of Mass / Section Views inside StudioInspectorColumn',
  );
  const previewIdx = appSrc.indexOf('<PreviewSection');
  const labsIdx = appSrc.indexOf('<VerificationLabsDrawer');
  assert.ok(previewIdx > 0 && labsIdx > previewIdx, 'VerificationLabsDrawer must render after PreviewSection in Dock');
});
