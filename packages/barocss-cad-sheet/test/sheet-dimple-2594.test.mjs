import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, evaluateCadPart } from '@barocss/cad';
import { registerCadSheetOperations } from '../src/index.ts';
registerCadSheetOperations();

const partDoc = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });

describe('Sheet -> Form -> Dimple kernel feature (#2594)', () => {
  it('forms strict watertight round, rectangular, and hex dimples (up/down, with and without pilot hole)', () => {
    const base = [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [120, 80] },
      { id: 'pl', kind: 'sheet-base', sketch: 'sk', thickness: 1.5, bendRadius: 2, kFactor: 0.44 },
    ];
    const baseRes = evaluateCadPart(partDoc(base));
    const baseVol = brepMassProperties(baseRes.outputs[0].brep, 1).volume;

    // 1. Round stamped dimple with 20 deg draft (closed)
    const roundRes = evaluateCadPart(partDoc([
      ...base,
      { id: 'd1', kind: 'sheet-dimple', target: 'pl', face: 'pl.top', center: [35, 40], shape: 'round', size: 20, depth: 5, draftAngle: 20, direction: 'up' },
    ]));
    const roundBrep = roundRes.outputs[0].brep;
    assert.equal(checkBrep(roundBrep, { strict: true }).valid, true);
    const roundMaxZ = Math.max(...roundBrep.vertices.map(v => v.point[2]));
    assert.ok(Math.abs(roundMaxZ - 6.5) < 1e-4, `expected outer crown at Z=1.5+5=6.5, got ${roundMaxZ}`);
    assert.ok(brepMassProperties(roundBrep, 1).volume > baseVol, 'raised dimple adds sidewall volume');

    // 2. Round stamped standoff with central M5 pilot clearance hole (diameter 5.5 mm)
    const standoffRes = evaluateCadPart(partDoc([
      ...base,
      { id: 'd2', kind: 'sheet-dimple', target: 'pl', face: 'pl.top', center: [35, 40], shape: 'round', size: 22, depth: 6, draftAngle: 15, holeDiameter: 5.5, direction: 'up' },
    ]));
    const standoffBrep = standoffRes.outputs[0].brep;
    assert.equal(checkBrep(standoffBrep, { strict: true }).valid, true);
    assert.ok(standoffBrep.faces.some(f => f.name?.includes('.hole0')), 'expected central pilot hole cylindrical face');

    // 3. Recessed (down) rectangular dimple + hex dimple with pilot hole on same plate
    const multiRes = evaluateCadPart(partDoc([
      ...base,
      { id: 'd3', kind: 'sheet-dimple', target: 'pl', face: 'pl.top', center: [35, 40], shape: 'rectangle', size: 24, length: 16, depth: 4, draftAngle: 20, direction: 'down' },
      { id: 'd4', kind: 'sheet-dimple', target: 'd3', face: 'pl.top', center: [85, 40], shape: 'hex', size: 20, depth: 5, draftAngle: 15, holeDiameter: 5, angle: 15, direction: 'up' },
    ]));
    const multiBrep = multiRes.outputs[0].brep;
    assert.equal(checkBrep(multiBrep, { strict: true }).valid, true);
    const minZ = Math.min(...multiBrep.vertices.map(v => v.point[2]));
    const maxZ = Math.max(...multiBrep.vertices.map(v => v.point[2]));
    assert.ok(Math.abs(minZ - (-4)) < 1e-4, `expected down dimple to reach Z=-4, got ${minZ}`);
    assert.ok(Math.abs(maxZ - 6.5) < 1e-4, `expected up hex dimple to reach Z=6.5, got ${maxZ}`);
  });
});
