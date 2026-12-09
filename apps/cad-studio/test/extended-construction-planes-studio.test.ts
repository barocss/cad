import assert from 'node:assert/strict';
import test from 'node:test';
import { commands, type Ctx } from '@barocss/cad-model/app';
import { emptyDoc, withNode, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import { CONSTRUCTION_PLANE_COMMANDS, DESIGN_QUICK_COMMANDS, contextualActionChips } from '../src/app/modelRail';
import { buildConstructionPlaneVisuals } from '../src/viewport/constructionPlanes';

test('Studio rail exposes construction plane commands including offset-plane and contextual chips without disturbing Design quick rail', () => {
  assert.equal(DESIGN_QUICK_COMMANDS.length, 6);
  assert.deepEqual(CONSTRUCTION_PLANE_COMMANDS.map(c => c.id), [
    'offset-plane',
    'plane-along-path',
    'tangent-plane',
    'plane-at-angle',
    'three-point-plane',
    'midplane',
    'construct-point',
    'construct-axis',
  ]);

  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 15 });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 30 });
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [30, 0], max: [60, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: 20 });
  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok);

  const curvedIdx = ev.bodies[0].mesh.faces.findIndex(f => f.kind === 'curved');
  assert.ok(curvedIdx >= 0);
  const curvedChips = contextualActionChips({
    doc,
    bodies: ev.bodies,
    selection: { bodies: [], faces: [{ body: 0, face: curvedIdx }], edges: [], sketches: [] },
  }, true).map(c => c.command.id);
  assert.ok(curvedChips.includes('tangent-plane'));

  const boxFaces = ev.bodies[1].mesh.faces.filter(f => f.kind === 'plane');
  assert.ok(boxFaces.length >= 2);
  const singlePlanarChips = contextualActionChips({
    doc,
    bodies: ev.bodies,
    selection: { bodies: [], faces: [{ body: 1, face: boxFaces[0].index }], edges: [], sketches: [] },
  }, true).map(c => c.command.id);
  assert.ok(singlePlanarChips.includes('offset-plane'));
  const sameBodyTwoFaceChips = contextualActionChips({
    doc,
    bodies: ev.bodies,
    selection: { bodies: [], faces: [{ body: 1, face: boxFaces[0].index }, { body: 1, face: boxFaces[1].index }], edges: [], sketches: [] },
  }, true).map(c => c.command.id);
  assert.ok(sameBodyTwoFaceChips.includes('midplane'));

  const crossBodyChips = contextualActionChips({
    doc,
    bodies: ev.bodies,
    selection: { bodies: [], faces: [{ body: 0, face: 0 }, { body: 1, face: 0 }], edges: [], sketches: [] },
  }, true).map(c => c.command.id);
  assert.deepEqual(crossBodyChips, ['align']);
});

test('buildConstructionPlaneVisuals renders all 4 new plane kinds, live previews, and consumed parent fallbacks', () => {
  let doc: StudioDoc = emptyDoc();
  // 0..1: cylinder
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 16 });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 36 });
  // 2: tangent-plane on cylinder side
  doc = withNode(doc, {
    kind: 'tangent-plane',
    name: 'CylTan',
    source: { parent: { node: 1, side: 'solid' }, faces: ['n1.side0'] },
    angleDeg: 0,
  });
  // 3..4: extrude boss on tangent-plane + hole consuming cylinder (proves consumed parent fallback works!)
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', planeRef: 2, min: [-5, -5], max: [5, 5] });
  doc = withNode(doc, { kind: 'extrude', sketch: 3, height: 10 });
  doc = withNode(doc, { kind: 'hole', parent: { node: 1, side: 'solid' }, planeRef: 2, center: [0, 0], radius: 2, depth: 20 });

  // 6..7: box
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [40, -10], max: [70, 10] });
  doc = withNode(doc, { kind: 'extrude', sketch: 6, height: 24 });
  // 8: plane-at-angle
  doc = withNode(doc, {
    kind: 'plane-at-angle',
    name: 'Tilt45',
    axis: { kind: 'datum', axis: 'y' },
    angleDeg: 45,
  });
  // 9: three-point-plane
  doc = withNode(doc, {
    kind: 'three-point-plane',
    name: 'Tri3',
    points: [
      { kind: 'point', point: [40, -10, 24] },
      { kind: 'point', point: [70, -10, 24] },
      { kind: 'point', point: [40, 10, 4] },
    ],
  });
  // 10: midplane
  doc = withNode(doc, {
    kind: 'midplane',
    name: 'MidX',
    a: { kind: 'face', parent: { node: 7, side: 'solid' }, faces: ['n7.side3'] },
    b: { kind: 'face', parent: { node: 7, side: 'solid' }, faces: ['n7.side1'] },
  });

  const ev = evaluateDoc(doc, 1);
  assert.ok(ev.ok);

  const angleCmd = commands.find(c => c.id === 'plane-at-angle')!;
  const ctx: Ctx = { doc, bodies: ev.bodies, selection: { bodies: [], faces: [], edges: [], sketches: [] } };
  const visuals = buildConstructionPlaneVisuals(doc, {
    cmd: angleCmd,
    ctx,
    values: { axis: 'datum:x', angleDeg: 30, referencePlane: 'auto', flip: 'forward', name: '' },
    preview: 'ok',
  }, 2);

  // 4 saved planes + 1 live preview
  assert.equal(visuals.length, 5);
  const tanVis = visuals.find(v => v.kind === 'tangent-plane');
  assert.ok(tanVis?.contactPoint && tanVis.selected === true);
  const angVis = visuals.find(v => v.kind === 'plane-at-angle' && !v.preview);
  assert.ok(angVis?.axisLine);
  const triVis = visuals.find(v => v.kind === 'three-point-plane');
  assert.equal(triVis?.referencePoints?.length, 3);
  const midVis = visuals.find(v => v.kind === 'midplane');
  assert.ok(Math.abs(midVis!.origin[0] - 55) <= 1e-6);
  const previewVis = visuals.find(v => v.preview);
  assert.ok(previewVis);
});
