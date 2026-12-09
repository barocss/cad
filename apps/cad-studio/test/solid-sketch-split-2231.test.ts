import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { starterDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import type { Ctx } from '@barocss/cad-model/app';
import {
  SOLID_SKETCH_SPLIT,
  resolveCommandsById,
} from '../src/app/designRibbonDomains.ts';
import { PROJECT_TO_SKETCH } from '../src/app/materialFootprint.ts';
import { SKETCH_AT_MIDPOINT } from '../src/app/midpointSketch.ts';
import { SKETCH3D_COMMAND } from '../src/skeleton/useSkeletonEditor.tsx';
import { ModelTools } from '../src/ui/ModelTools.tsx';

test('#2231 Solid ribbon Sketch split resolves Sketch, 3D Sketch, Project to sketch, and Sketch at midpoint', () => {
  assert.equal(SOLID_SKETCH_SPLIT.id, 'sketch');
  assert.equal(SOLID_SKETCH_SPLIT.primaryId, 'sketch');
  assert.deepEqual(SOLID_SKETCH_SPLIT.menuIds, [
    'sketch',
    'sketch3d',
    'project-to-sketch',
    'sketch-at-midpoint',
  ]);

  const resolved = resolveCommandsById(SOLID_SKETCH_SPLIT.menuIds, [
    SKETCH3D_COMMAND,
    PROJECT_TO_SKETCH,
    SKETCH_AT_MIDPOINT,
  ]);
  assert.deepEqual(
    resolved.map(c => c.id),
    ['sketch', 'sketch3d', 'project-to-sketch', 'sketch-at-midpoint'],
  );
});

test('#2231 Solid ribbon renders Sketch as a split button with Sketch options caret', () => {
  const doc = starterDoc();
  const ev = evaluateDoc(doc, 0);
  assert.ok(ev.ok);
  const ctx: Ctx = { doc, bodies: ev.bodies, selection: { faces: [], edges: [], bodies: [] } };

  const html = renderToStaticMarkup(
    createElement(ModelTools, {
      workspace: 'Design',
      sketch: null,
      setSketch: () => {},
      clearSketchProfile: () => {},
      sketchWorkspace: { request: () => {}, rememberFocus: () => {} },
      command: {
        ctx,
        current: true,
        activeId: null,
        startTool: () => {},
        toolDragStart: () => {},
        toolDragEnd: () => {},
      },
      panels: {
        bomOpen: false,
        setBomOpen: () => {},
        rebuildOpen: false,
        setRebuildOpen: () => {},
        variantsOpen: false,
        setVariantsOpen: () => {},
      },
    }),
  );

  assert.match(html, /data-split-id="sketch"/);
  assert.match(html, /aria-label="Sketch"/);
  assert.match(html, /aria-label="Sketch options"/);
  assert.match(html, /3D sketch/);
  assert.match(html, /Project to sketch/);
  assert.match(html, /Sketch at midpoint/);
});
