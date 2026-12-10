import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders Surface -> Create -> Network Surface Gordon NURBS sheet', () => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'net1',
        kind: 'network-surface',
        width: 90,
        depth: 65,
        uCrown: 12,
        vCrown: -6,
        centerHeight: 18,
        twist: 8,
        mode: 'smooth',
      },
    ],
  });
  const out = res.outputs.find(o => o.id === 'net1');
  assert.ok(out, 'expected net1 output');
  assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
  const views = projectFourViews([out.brep]);
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 300, 'expected non-trivial 4-view SVG for network surface');
});
