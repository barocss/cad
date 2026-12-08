import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { starterDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import { commands, type Ctx } from '@barocss/cad-model/app';
import { classifyCommandPrereq } from '../src/app/commandPrereq.ts';
import { CONSTRUCTION_PLANE_COMMANDS } from '../src/app/modelRail.ts';
import { ModelTools } from '../src/ui/ModelTools.tsx';

function makeStarterCtx(): Ctx {
  const doc = starterDoc();
  const ev = evaluateDoc(doc, 0);
  assert.ok(ev.ok);
  return { doc, bodies: ev.bodies, selection: { faces: [], edges: [], bodies: [] } };
}

test('#1959 Offset face classifies as Face (not Shaft), while Thread stays Shaft', () => {
  const ctx = makeStarterCtx();
  const offsetFace = commands.find(c => c.id === 'offset-face');
  const faceThread = commands.find(c => c.id === 'face-thread');
  assert.ok(offsetFace && faceThread);

  const offsetAvail = offsetFace.available(ctx);
  assert.equal(offsetAvail.ok, false);
  const offsetPrereq = classifyCommandPrereq(offsetAvail.reason);
  assert.equal(offsetPrereq.kind, 'face');
  assert.equal(offsetPrereq.badge, 'Face');
  assert.equal(offsetPrereq.pill, 'Requires: Face');

  // Semicylinder bore-wall refusal also classifies as Face
  const boreWallPrereq = classifyCommandPrereq('Pick the original outer wall of the radial through-bore semicylinder.');
  assert.equal(boreWallPrereq.kind, 'face');
  assert.equal(boreWallPrereq.badge, 'Face');

  // Thread still classifies as Shaft / Bore
  const threadAvail = faceThread.available(ctx);
  assert.equal(threadAvail.ok, false);
  const threadPrereq = classifyCommandPrereq(threadAvail.reason);
  assert.equal(threadPrereq.kind, 'shaft');
  assert.equal(threadPrereq.badge, 'Shaft');
});

test('#1959 Planes tooltip matches CONSTRUCTION_PLANE_COMMANDS without phantom Offset plane', () => {
  const ctx = makeStarterCtx();
  assert.equal(CONSTRUCTION_PLANE_COMMANDS.some(c => c.id === 'plane-along-path'), true);
  assert.equal(CONSTRUCTION_PLANE_COMMANDS.some(c => /offset/i.test(c.label)), false);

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
  assert.match(html, /data-tip-desc="Along Path, Tangent, Angle, 3-Point, Midplane, Points, Axes &amp; Reference Canvas"/);
  assert.doesNotMatch(html, /data-tip-desc="Offset, Tangent, Angle/);
});
