import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import { registerCadSheetOperations } from '@barocss/cad-sheet';
registerCadSheetOperations();
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkBrep,
  evaluateCadPart,
  type CadPartDocument,
  type CadPartFeature,
} from '@barocss/cad';
import { projectGeometry, projectGeometryFourViews, renderPng, renderSvg } from '../src/index.js';

const CAMERA = { position: [280, -340, 260], target: [60, 35, 10], up: [0, 0, 1] } as const;

function doc(features: CadPartFeature[]): CadPartDocument {
  return { format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features };
}

async function assertProjected(name: string, document: CadPartDocument) {
  const evaluated = evaluateCadPart(document);
  assert.equal(evaluated.outputs.length, 1, `${name}: expected 1 output`);
  const [out] = evaluated.outputs;
  const check = checkBrep(out.brep, { strict: true });
  assert.equal(check.valid, true, `${name}: ${check.issues.join('; ')}`);
  const items = [{ id: out.id, kind: 'brep' as const, brep: out.brep }];

  const single = projectGeometry(items, {
    camera: CAMERA,
    segmentsPerQuarter: 8,
    fills: [{ item: out.id, color: '#dbeafe' }],
  });
  assert.equal(single.complete, true, `${name}: single projection incomplete`);
  const svg = renderSvg(single, { width: 400, height: 320, padding: 20, hiddenLines: true });
  assert.match(svg, /<path /);
  const png = await renderPng(single, { width: 400, height: 320, padding: 20, hiddenLines: false });
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
  assert.deepEqual([dv.getUint32(16), dv.getUint32(20)], [400, 320]);

  const four = projectGeometryFourViews(items, { segmentsPerQuarter: 6 });
  assert.equal(four.complete, true, `${name}: four-view projection incomplete`);
  assert.equal(four.views.length, 4);
}

test('sheet-path-flange and sheet-bead project cleanly in 2D HLR and four views', async () => {
  await assertProjected('standalone sheet-path-flange', doc([
    {
      id: 'pf',
      kind: 'sheet-path-flange',
      segments: [
        { kind: 'line', start: [0, 0], end: [45, 0] },
        { kind: 'arc', start: [45, 0], end: [65, 20], center: [45, 20], direction: 'ccw' },
        { kind: 'line', start: [65, 20], end: [65, 55] },
      ],
      side: 'left',
      width: 18,
      height: 16,
      angle: 90,
      thickness: 1.5,
      bendRadius: 2,
      kFactor: 0.44,
    },
  ]));

  await assertProjected('attached sheet-path-flange and formed beads', doc([
    {
      id: 'sk',
      kind: 'sketch',
      profile: 'loop',
      segments: [
        { kind: 'line', start: [20, 0] },
        { kind: 'arc', start: [100, 0], center: [100, 35], direction: 'ccw' },
        { kind: 'line', start: [100, 70] },
        { kind: 'arc', start: [20, 70], center: [20, 35], direction: 'ccw' },
      ],
    },
    { id: 'plate', kind: 'sheet-base', sketch: 'sk', thickness: 1.5, bendRadius: 2, kFactor: 0.44 },
    {
      id: 'rim',
      kind: 'sheet-path-flange',
      target: 'plate',
      edges: ['plate.side0|plate.top', 'plate.side1|plate.top', 'plate.side2|plate.top'],
      height: 18,
      position: 'bend-outside',
      angle: 90,
    },
    {
      id: 'bead1',
      kind: 'sheet-bead',
      target: 'rim',
      face: 'plate.top',
      segments: [{ kind: 'line', start: [30, 22], end: [95, 22] }],
      width: 10,
      depth: 3,
      draftAngle: 15,
      filletRadius: 0.6,
      endCondition: 'rounded',
      direction: 'up',
    },
    {
      id: 'bead2',
      kind: 'sheet-bead',
      target: 'bead1',
      face: 'plate.top',
      segments: [{ kind: 'line', start: [30, 48], end: [95, 48] }],
      width: 10,
      depth: 3,
      draftAngle: 15,
      filletRadius: 0,
      endCondition: 'lance',
      direction: 'down',
    },
  ]));
});

test('sheet-hem projects cleanly in 2D HLR and four views', async () => {
  await assertProjected('attached sheet-hem on sheet-base', doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 50] },
    { id: 'plate', kind: 'sheet-base', sketch: 'sk', thickness: 1.5, bendRadius: 2, kFactor: 0.44 },
    {
      id: 'hem1',
      kind: 'sheet-hem',
      target: 'plate',
      edge: 'plate.side0|plate.top',
      hemType: 'open',
      length: 10,
      gap: 2,
      direction: 'up',
    },
  ]));
});

test('sheet-jog projects cleanly in 2D HLR and four views', async () => {
  await assertProjected('attached sheet-jog on sheet-base', doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 50] },
    { id: 'plate', kind: 'sheet-base', sketch: 'sk', thickness: 1.5, bendRadius: 2, kFactor: 0.44 },
    {
      id: 'jog1',
      kind: 'sheet-jog',
      target: 'plate',
      edge: 'plate.side0|plate.top',
      offset: 10,
      length: 15,
      angle: 90,
    },
  ]));
});

test('sheet-bend projects cleanly in 2D HLR and four views', async () => {
  await assertProjected('interior sheet-bend on sheet-base', doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 50] },
    { id: 'plate', kind: 'sheet-base', sketch: 'sk', thickness: 1.5, bendRadius: 2, kFactor: 0.44 },
    {
      id: 'bend1',
      kind: 'sheet-bend',
      target: 'plate',
      edge: 'plate.side1|plate.top',
      distance: 25,
      angle: 90,
    },
  ]));
});
