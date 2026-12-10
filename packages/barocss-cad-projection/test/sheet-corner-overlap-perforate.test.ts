import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import { registerCadSheetOperations } from '@barocss/cad-sheet';
registerCadSheetOperations();
import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep, evaluateCadPart, type CadPartDocument, type CadPartFeature } from '@barocss/cad';
import { projectGeometry, projectGeometryFourViews, renderPng, renderSvg } from '../src/index.js';

const CAMERA = { position: [280, -340, 260], target: [50, 35, 10], up: [0, 0, 1] } as const;

function doc(features: CadPartFeature[]): CadPartDocument {
  return { format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features };
}

test('corner-overlap flanges and sketch-bounded sheet-perforate project cleanly in HLR and four views', async () => {
  const document = doc([
    { id: 'base', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 70] },
    { id: 'plate', kind: 'sheet-base', sketch: 'base', thickness: 1.5, bendRadius: 2, kFactor: 0.42 },
    { id: 'f0', kind: 'sheet-flange', target: 'plate', edge: 'plate.side0|plate.top', length: 22, cornerOverlap: 'full', cornerGap: 0.25 },
    { id: 'f1', kind: 'sheet-flange', target: 'f0', edge: 'plate.side1|plate.top', length: 22, cornerOverlap: 'full', cornerGap: 0.25 },
    { id: 'f2', kind: 'sheet-flange', target: 'f1', edge: 'plate.side2|plate.top', length: 22, cornerOverlap: 'butt', cornerGap: 0.25 },
    { id: 'win', kind: 'sketch', profile: 'circle', center: [50, 35], radius: 24 },
    { id: 'perf', kind: 'sheet-perforate', target: 'f2', face: 'plate.top', boundarySketch: 'win', pattern: 'hex', holeSize: 6, pitch: 9, margin: 2, bendMargin: 5 },
  ]);

  const snap = evaluateCadPart(document);
  assert.equal(snap.outputs.length, 1);
  const [out] = snap.outputs;
  assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
  assert.ok((out.sheet?.perforations?.[0]?.holeCount ?? 0) >= 6);

  const items = [{ id: out.id, kind: 'brep' as const, brep: out.brep }];
  const single = projectGeometry(items, { camera: CAMERA, segmentsPerQuarter: 8, fills: [{ item: out.id, color: '#dbeafe' }] });
  assert.equal(single.complete, true);
  const svg = renderSvg(single, { width: 420, height: 320, padding: 20, hiddenLines: true });
  assert.match(svg, /<path /);
  const png = await renderPng(single, { width: 420, height: 320, padding: 20, hiddenLines: false });
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
  assert.deepEqual([dv.getUint32(16), dv.getUint32(20)], [420, 320]);

  const four = projectGeometryFourViews(items, { segmentsPerQuarter: 6 });
  assert.equal(four.complete, true);
  assert.equal(four.views.length, 4);
});
