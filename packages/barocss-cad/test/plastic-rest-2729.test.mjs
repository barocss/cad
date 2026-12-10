import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, evaluateCadPart } from '../dist/index.js';

const partDoc = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
const bodyBrep = res => res.outputs[0].brep;
const bodyVol = res => brepMassProperties(res.outputs[0].brep, 1).volume;

const BASE_FEATURES = [
  { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 60] },
  { id: 'body', kind: 'extrude', sketch: 'sk', height: 12 },
];

test('plastic-rest builds strict raised, recessed, and stepped mounting pads with draft (#2729)', () => {
  const base = evaluateCadPart(partDoc(BASE_FEATURES));
  const baseVol = bodyVol(base);
  const topFace = bodyBrep(base).faces.find(f => f.name.endsWith('top'));
  assert.ok(topFace, 'expected top face');
  assert.ok(Math.abs(baseVol - 80 * 60 * 12) < 1e-3);

  // 1. Raised drafted rounded-rectangle rest on +Z top face
  const raisedRes = evaluateCadPart(partDoc([
    ...BASE_FEATURES,
    {
      id: 'rest1',
      kind: 'plastic-rest',
      target: 'body',
      face: topFace.name,
      center: [40, 30],
      shape: 'rectangle',
      mode: 'raised',
      width: 28,
      length: 18,
      height: 4,
      cornerRadius: 2.5,
      draft: 2,
    },
  ]));
  const raisedBrep = bodyBrep(raisedRes);
  assert.equal(checkBrep(raisedBrep, { strict: true }).valid, true);
  assert.ok(bodyVol(raisedRes) > baseVol + 1500, `raised rest should add volume (got ${bodyVol(raisedRes) - baseVol})`);

  // 2. Recessed stadium label/switch pocket with draft & rotation
  const recessedRes = evaluateCadPart(partDoc([
    ...BASE_FEATURES,
    {
      id: 'rest2',
      kind: 'plastic-rest',
      target: 'body',
      face: topFace.name,
      center: [40, 30],
      shape: 'stadium',
      mode: 'recessed',
      width: 30,
      length: 14,
      height: 3,
      draft: 3,
      angle: 15,
    },
  ]));
  assert.equal(checkBrep(bodyBrep(recessedRes), { strict: true }).valid, true);
  assert.ok(bodyVol(recessedRes) < baseVol - 900, `recessed rest should subtract volume (got ${baseVol - bodyVol(recessedRes)})`);

  // 3. Stepped circular pad with recessed PCB/sensor seat
  const steppedRes = evaluateCadPart(partDoc([
    ...BASE_FEATURES,
    {
      id: 'rest3',
      kind: 'plastic-rest',
      target: 'body',
      face: topFace.name,
      center: [40, 30],
      shape: 'circle',
      mode: 'stepped',
      width: 24,
      height: 5,
      draft: 1.5,
      rimWidth: 2.5,
      recessDepth: 2,
    },
  ]));
  assert.equal(checkBrep(bodyBrep(steppedRes), { strict: true }).valid, true);
  assert.ok(bodyVol(steppedRes) > baseVol + 1000, 'stepped rest should net add material');
  assert.ok(bodyVol(steppedRes) < baseVol + Math.PI * 12 * 12 * 5, 'stepped seat recess must subtract from full cylinder');
});
