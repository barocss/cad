import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, outputOf } from '@barocss/cad';
import { registerCadPartsOperations } from '../src/registry.ts';

registerCadPartsOperations();

const D = (features) => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });

test('#1066: spur gear preserves gearPlacement across downstream keyway, hole, and union features', () => {
  const snap = evaluateCadPart(D([
    { id: 'g1', kind: 'spur-gear', module: 2, teeth: 18, faceWidth: 12, bore: 12 },
    { id: 'kw', kind: 'keyway', target: 'g1', face: 'g1.bore', width: 4, depth: 1.8 },
    // Downstream meshing gear referencing the keywayed gear must resolve gearPlacement cleanly!
    { id: 'g2', kind: 'spur-gear', module: 2, teeth: 24, faceWidth: 12, bore: 10, mesh: { gear: 'kw' } },
  ]));
  const kwOut = outputOf(snap, 'kw');
  assert.ok(kwOut.gear, 'keywayed gear retains gear report');
  assert.ok(kwOut.gearPlacement, 'keywayed gear retains gearPlacement');
  assert.ok(kwOut.keyway, 'keywayed gear still carries keyway report');
  const g2Out = outputOf(snap, 'g2');
  assert.ok(g2Out.gearPlacement, 'meshing gear built against keywayed gear succeeds');
});

test('#1066: internal ring gear preserves internalGearPlacement across downstream bolt hole subtraction and flange union', () => {
  const snap = evaluateCadPart(D([
    { id: 'rg', kind: 'internal-gear', module: 2, teeth: 48, faceWidth: 12, rim: 120 },
    { id: 'h1', kind: 'hole', target: 'rg', center: [55, 0], radius: 2.5 },
    { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 66 },
    { id: 'fl', kind: 'extrude', sketch: 'sk', height: 4 },
    { id: 'ih', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 58 },
    { id: 'ihe', kind: 'extrude', sketch: 'ih', height: 6, from: -1 },
    { id: 'flr', kind: 'difference', target: 'fl', tool: 'ihe' },
    { id: 'u1', kind: 'union', target: 'h1', tool: 'flr' },
    // Planet gear meshing inside the drilled & flanged ring gear must resolve internalGearPlacement cleanly!
    { id: 'pl', kind: 'spur-gear', module: 2, teeth: 18, faceWidth: 12, bore: 8, mesh: { gear: 'u1' } },
  ]));
  const u1Out = outputOf(snap, 'u1');
  assert.ok(u1Out.internalGear, 'drilled & flanged ring gear retains internalGear report');
  assert.ok(u1Out.internalGearPlacement, 'drilled & flanged ring gear retains internalGearPlacement');
  assert.ok(outputOf(snap, 'pl').gearPlacement, 'planet gear meshing inside modified ring gear succeeds');
});
