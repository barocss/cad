import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { projectFourViews, renderSvg } from '../src/index.js';

test('2D projection renders Surface -> Create -> Blend Surface G2 transition sheet', () => {
  const baseFeatures = [
    {
      id: 'skA',
      kind: 'sketch',
      plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      profile: 'rectangle',
      min: [0, 0],
      max: [20, 12],
    },
    { id: 'boxA', kind: 'extrude', sketch: 'skA', height: 8 },
    { id: 'surfA', kind: 'offset-surface', target: 'boxA', faces: ['boxA.top'], distance: 0 },
    {
      id: 'skB',
      kind: 'sketch',
      plane: { origin: [0, 26, 18], normal: [0, 1, 0], xAxis: [1, 0, 0] },
      profile: 'rectangle',
      min: [0, 0],
      max: [20, 12],
    },
    { id: 'boxB', kind: 'extrude', sketch: 'skB', height: 8 },
    { id: 'surfB', kind: 'offset-surface', target: 'boxB', faces: ['boxB.bottom'], distance: 0 },
  ] as const;

  const base = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [...baseFeatures] });
  const sA = base.outputs.find(o => o.id === 'surfA')!;
  const sB = base.outputs.find(o => o.id === 'surfB')!;
  const edgeA = sA.brep.edges.find(e => e.name && e.curve.controlPoints.every(p => Math.abs(p[1] - 12) < 1e-3))!.name!;
  const edgeB = sB.brep.edges.find(e => e.name && e.curve.controlPoints.every(p => Math.abs(p[2] - 18) < 1e-3))!.name!;

  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      ...baseFeatures,
      {
        id: 'blend1',
        kind: 'blend-surface',
        a: { target: 'surfA', edges: [edgeA] },
        b: { target: 'surfB', edges: [edgeB] },
        continuity: 'g2',
        bulge1: 1.1,
        bulge2: 1.0,
      },
    ],
  });
  const out = res.outputs.find(o => o.id === 'blend1');
  assert.ok(out, 'expected blend1 output');
  assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
  const views = projectFourViews([out.brep]);
  const svg = renderSvg(views);
  assert.ok(svg.includes('<svg') && svg.length > 300, 'expected non-trivial 4-view SVG for blend surface');
});
