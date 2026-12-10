import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import { registerCadSheetOperations } from '@barocss/cad-sheet';
registerCadSheetOperations();
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkBrep,
  evaluateCadPart,
  outputOf,
  type CadPartDocument,
  type CadPartFeature,
} from '@barocss/cad';
import { projectGeometry, projectGeometryFourViews, renderPng, renderSvg } from '../src/index.js';

const CAMERA = { position: [280, -340, 260], target: [40, 25, 10], up: [0, 0, 1] } as const;

function doc(features: CadPartFeature[]): CadPartDocument {
  return { format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features };
}

async function assertProjected(name: string, document: CadPartDocument, expectOutputs: number) {
  const evaluated = evaluateCadPart(document);
  assert.equal(evaluated.outputs.length, expectOutputs, `${name}: unexpected output count`);
  const items = evaluated.outputs.map(out => {
    const check = checkBrep(out.brep, { strict: true });
    assert.equal(check.valid, true, `${name}/${out.id}: ${check.issues.join('; ')}`);
    return { id: out.id, kind: 'brep' as const, brep: out.brep };
  });
  const single = projectGeometry(items, {
    camera: CAMERA,
    segmentsPerQuarter: 8,
    fills: items.map(item => ({ item: item.id, color: '#dbeafe' })),
  });
  assert.equal(single.complete, true, `${name}: single projection incomplete`);
  const svg = renderSvg(single, { width: 400, height: 320, padding: 20, hiddenLines: false });
  assert.match(svg, /<path /);
  const png = await renderPng(single, { width: 400, height: 320, padding: 20, hiddenLines: false });
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
  assert.deepEqual([dv.getUint32(16), dv.getUint32(20)], [400, 320]);

  const four = projectGeometryFourViews(items, { segmentsPerQuarter: 6 });
  assert.equal(four.complete, true, `${name}: four-view projection incomplete`);
  assert.equal(four.views.length, 4);
}

test('tab-and-slot projects cleanly in 2D HLR and four views', async () => {
  const baseFeatures: CadPartFeature[] = [
    { id: 'skB', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 60] },
    { id: 'plateB', kind: 'extrude', sketch: 'skB', height: 4 },
    { id: 'skA', kind: 'sketch', plane: { origin: [0, 30, 4], normal: [0, -1, 0], xAxis: [1, 0, 0] }, profile: 'rectangle', min: [8, 0], max: [72, 28] },
    { id: 'plateA', kind: 'extrude', sketch: 'skA', height: 3 },
  ];
  const base = evaluateCadPart(doc(baseFeatures));
  const edgeA = outputOf(base, 'plateA').brep.edges.find(e => {
    const p = e.curve.controlPoints;
    return p.length === 2 && Math.abs(p[0][2] - 4) < 1e-6 && Math.abs(p[1][2] - 4) < 1e-6 && Math.abs(Math.abs(p[1][0] - p[0][0]) - 64) < 1e-6;
  });
  assert.ok(edgeA);
  await assertProjected('tab-and-slot', doc([
    ...baseFeatures,
    { id: 'ts', kind: 'tab-and-slot', plateA: 'plateA', edge: edgeA.name ?? edgeA.id, plateB: 'plateB', face: 'plateB.top', length: 10, height: 4, count: 3, edgeOffset: 6, clearance: 0.1, through: true },
  ]), 2);
});

test('finger-joint projects cleanly in 2D HLR and four views', async () => {
  await assertProjected('finger-joint', doc([
    { id: 'skA', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 70] },
    { id: 'plateA', kind: 'extrude', sketch: 'skA', height: 4 },
    { id: 'skB', kind: 'sketch', plane: { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] }, profile: 'rectangle', min: [0, 0], max: [70, 45] },
    { id: 'plateB', kind: 'extrude', sketch: 'skB', height: 4 },
    { id: 'fj', kind: 'finger-joint', plateA: 'plateA', plateB: 'plateB', fingerCount: 5, clearance: 0.15, startWithTab: true },
  ]), 2);
});

test('dogbone relief projects cleanly in 2D HLR and four views', async () => {
  const prep: CadPartFeature[] = [
    { id: 'skPlate', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 60] },
    { id: 'plate', kind: 'extrude', sketch: 'skPlate', height: 8 },
    { id: 'skPocket', kind: 'sketch', plane: { origin: [0, 0, 3], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'rectangle', min: [20, 15], max: [60, 45] },
    { id: 'cut', kind: 'extrude', sketch: 'skPocket', height: 6 },
    { id: 'pocketed', kind: 'difference', target: 'plate', tool: 'cut' },
  ];
  const base = evaluateCadPart(doc(prep));
  const floorFace = outputOf(base, 'pocketed').brep.faces.find(f => f.analytic?.kind === 'plane' && Math.abs(f.analytic.normal[2] - 1) < 1e-4 && Math.abs(f.analytic.origin[2] - 3) < 1e-4);
  assert.ok(floorFace);
  await assertProjected('dogbone', doc([
    ...prep,
    { id: 'db', kind: 'dogbone', target: 'pocketed', faces: [floorFace.name ?? floorFace.id], bitDiameter: 5, style: 'classic-dogbone' },
  ]), 1);
});
