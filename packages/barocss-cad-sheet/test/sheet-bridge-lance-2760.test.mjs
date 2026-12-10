import test from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, evaluateCadPart } from '@barocss/cad';
import { registerCadSheetOperations } from '../src/index.ts';
registerCadSheetOperations();

const partDoc = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });

test('sheet-bridge-lance builds strict 2-manifold constant-thickness U-bridge cable-tie loops (#2760)', () => {
  const baseFeatures = [
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [90, 60] },
    { id: 'plate', kind: 'sheet-base', sketch: 'sk', thickness: 1.5, bendRadius: 2, kFactor: 0.44 },
  ];
  const base = evaluateCadPart(partDoc(baseFeatures));
  const topFace = base.outputs[0].brep.faces.find(f => f.name.endsWith('top'));
  assert.ok(topFace, 'sheet plate must have top face');

  // 1. Single upward bridge lance (20 × 6 × 5 mm, 60° legs)
  const single = evaluateCadPart(partDoc([
    ...baseFeatures,
    {
      id: 'bl1',
      kind: 'sheet-bridge-lance',
      target: 'plate',
      face: topFace.name,
      center: [45, 30],
      length: 22,
      width: 6,
      height: 5,
      legAngle: 60,
      direction: 'up',
    },
  ]));
  const brep1 = single.outputs[0].brep;
  const chk1 = checkBrep(brep1, { strict: true });
  assert.equal(chk1.valid, true, `strict B-rep failed: ${chk1.issues.join('; ')}`);
  assert.ok(brepMassProperties(brep1, 1).volume > 0);
  // Bounding Z must reach sheet thickness (1.5) + bridge height (5) = 6.5 mm
  const zs = brep1.vertices.map(v => v.point[2]);
  assert.ok(Math.abs(Math.max(...zs) - 6.5) < 1e-4, `expected max Z = 6.5, got ${Math.max(...zs)}`);

  // 2. Rotated downward array of 3 cable-tie bridges
  const multi = evaluateCadPart(partDoc([
    ...baseFeatures,
    {
      id: 'bl2',
      kind: 'sheet-bridge-lance',
      target: 'plate',
      face: topFace.name,
      center: [45, 30],
      length: 18,
      width: 5,
      height: 4.5,
      legAngle: 70,
      count: 3,
      spacing: 12,
      angle: 30,
      direction: 'down',
    },
  ]));
  const brep2 = multi.outputs[0].brep;
  const chk2 = checkBrep(brep2, { strict: true });
  assert.equal(chk2.valid, true, `multi downward bridge lance failed: ${chk2.issues.join('; ')}`);
  const zs2 = brep2.vertices.map(v => v.point[2]);
  assert.ok(Math.abs(Math.min(...zs2) - (-4.5)) < 1e-4, `expected min Z = -4.5, got ${Math.min(...zs2)}`);
});
