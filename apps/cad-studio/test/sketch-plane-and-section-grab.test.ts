import test from 'node:test';
import assert from 'node:assert/strict';
import { starterDoc } from '@barocss/cad-model/doc';
import { evaluateDoc, partSnapshot } from '@barocss/cad-model/engine';
import { commands, type Ctx } from '@barocss/cad-model/app';
import { layoutSheet, projectViews, toSheet, type DrawingSection, type DrawingSettings } from '@barocss/cad-model/drawing';
import { prepareSketchLaunch } from '../src/sketch/sketchLaunch';
import { hitSectionCutLine } from '../src/ui/drawing/sectionCutDrag';

test('#2150 prepareSketchLaunch pre-selects an active Construction Plane when no face is picked', () => {
  const base = starterDoc();
  const ev0 = evaluateDoc(base, 0);
  assert.ok(ev0.ok);
  const opCmd = commands.find(c => c.id === 'offset-plane')!;
  const opCtx: Ctx = { doc: base, bodies: ev0.bodies, selection: { bodies: [], faces: [], edges: [], sketches: [] } };
  const doc = opCmd.build!(opCtx, { ...opCmd.defaults!(opCtx), source: 'datum:xy', offset: 20 });
  const cpIdx = doc.nodes.length - 1;
  const ev = evaluateDoc(doc, 0);
  assert.ok(ev.ok);

  const launch = prepareSketchLaunch({
    command: 'sketch',
    doc,
    ctx: { doc, bodies: ev.bodies, selection: { bodies: [], faces: [], edges: [], sketches: [] } },
    hasPlacedSelection: false,
    constructionPlaneRef: cpIdx,
  });
  assert.ok(launch.ok);
  assert.equal(launch.sketch.anchor?.kind, 'construction');
  assert.equal(launch.sketch.anchor?.planeRef, cpIdx);
  assert.equal(launch.sketch.plane.origin[2], 20);
});

test('#2150 hitSectionCutLine catches Section A-A arrow tails and widened 5 mm corridor', () => {
  const doc = starterDoc();
  const snap = partSnapshot(doc);
  const views = projectViews(snap.outputs.map(o => o.brep)).views;
  const settings: DrawingSettings = { sheet: 'A4', projection: 'third', dimensions: [] };
  const layout = layoutSheet(views, settings);
  const sections: DrawingSection[] = [{ id: 'A', view: 'front', at: 16 }];
  const topView = layout.views.top;
  // Grab 5 mm vertically off the cut line AND 9 mm past the right edge (over the A arrow tail)
  const nearTail = toSheet(topView, [views.top.max[0] + 9 / topView.scale, 16]);
  const hit = hitSectionCutLine([nearTail[0], nearTail[1] + 5], layout, views, sections, settings.orientation);
  assert.ok(hit, 'expected Section A-A cut line hit near A arrow tail with 5 mm vertical offset');
  assert.equal(hit.section.at, 16);

  // #2156: Grabbing directly on the perpendicular "A" arrowhead/label (~9 mm above left end) also catches
  const leftEnd = toSheet(topView, [views.top.min[0] - 11 / topView.scale, 16]);
  const arrowHeadHit = hitSectionCutLine([leftEnd[0], leftEnd[1] - 9], layout, views, sections, settings.orientation);
  assert.ok(arrowHeadHit, 'expected Section A-A cut line hit on perpendicular left A arrowhead/label');
  assert.equal(arrowHeadHit.section.id, 'A');
});

test('#2160 liveSectionA reuses liveSectionList item identity and SheetSettings excludes primary Section A-A by value', async () => {
  const { readFileSync } = await import('node:fs');
  const { resolve } = await import('node:path');
  const wsSrc = readFileSync(resolve(import.meta.dirname, '../src/ui/DrawingWorkspace.tsx'), 'utf8');
  const ssSrc = readFileSync(resolve(import.meta.dirname, '../src/ui/drawing/SheetSettings.tsx'), 'utf8');
  assert.match(wsSrc, /liveSectionList\.find\(x => x\.id === sectionA\.id && x\.view === sectionA\.view\)/);
  assert.match(ssSrc, /sectionList\.filter\(x => x !== sectionA && !\(sectionA && x\.id === sectionA\.id && x\.view === sectionA\.view\)\)/);
});
