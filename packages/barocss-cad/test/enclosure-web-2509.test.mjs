import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, evaluateCadPart } from '../dist/index.js';

const partDoc = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
const bodyBrep = res => res.outputs[0].brep;
const bodyVol = res => brepMassProperties(res.outputs[0].brep, 1).volume;

describe('Plastic -> Enclosure -> Web kernel feature (#2509)', () => {
  it('builds strict manifold Grid, Cross, Diagonal, Radial, Margin-inset, and Drafted rib webs on shelled enclosures and vertical faces', () => {
    const baseFeatures = [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'box', kind: 'extrude', sketch: 'sk', height: 20 },
    ];
    const baseEval = evaluateCadPart(partDoc(baseFeatures));
    const baseVol = bodyVol(baseEval);
    const topFace = bodyBrep(baseEval).faces.find(f => f.name.endsWith('top'));
    assert.ok(topFace, 'expected top face');

    // Shell open from top -> leaves inside floor at Z=2 facing +Z
    const shelledFeatures = [
      ...baseFeatures,
      { id: 'sh', kind: 'shell', target: 'box', open: [topFace.name], thickness: 2 },
    ];
    const shEval = evaluateCadPart(partDoc(shelledFeatures));
    const shVol = bodyVol(shEval);
    const floorFace = bodyBrep(shEval).faces.find(f => f.name === 'sh.floor');
    assert.ok(floorFace, 'expected interior floor face sh.floor');

    // 1A. 2x2 Grid Web inside shelled enclosure floor
    const gridEval = evaluateCadPart(partDoc([
      ...shelledFeatures,
      {
        id: 'w_grid',
        kind: 'web',
        target: 'sh',
        face: floorFace.name,
        pattern: 'grid',
        rows: 2,
        columns: 2,
        ribThickness: 1.6,
        height: 10,
      },
    ]));
    assert.equal(checkBrep(bodyBrep(gridEval), { strict: true }).valid, true);
    assert.ok(bodyVol(gridEval) > shVol + 1500, `expected grid web volume increase, got ${bodyVol(gridEval) - shVol}`);

    // 1B. Drafted Cross Web (2 deg mold draft) inside shelled enclosure floor
    const crossEval = evaluateCadPart(partDoc([
      ...shelledFeatures,
      {
        id: 'w_cross',
        kind: 'web',
        target: 'sh',
        face: floorFace.name,
        pattern: 'cross',
        ribThickness: 2.0,
        height: 10,
        draft: 2,
        margin: 1,
      },
    ]));
    assert.equal(checkBrep(bodyBrep(crossEval), { strict: true }).valid, true);
    assert.ok(bodyVol(crossEval) > shVol + 800, `expected drafted cross volume increase, got ${bodyVol(crossEval) - shVol}`);

    // 1C. Diagonal Web on box top face (upright fast path)
    const diagEval = evaluateCadPart(partDoc([
      ...baseFeatures,
      {
        id: 'w_diag',
        kind: 'web',
        target: 'box',
        face: topFace.name,
        pattern: 'diagonal',
        ribThickness: 2.0,
        height: 6,
        margin: 2,
      },
    ]));
    assert.equal(checkBrep(bodyBrep(diagEval), { strict: true }).valid, true);
    assert.ok(bodyVol(diagEval) > baseVol + 800);

    // 1D. Radial 6-spoke Web on vertical side face
    const sideFace = bodyBrep(baseEval).faces.find(f => f.name === 'box.side1');
    assert.ok(sideFace, 'expected vertical side face box.side1');
    const radEval = evaluateCadPart(partDoc([
      ...baseFeatures,
      {
        id: 'w_rad',
        kind: 'web',
        target: 'box',
        face: sideFace.name,
        pattern: 'radial',
        spokeCount: 6,
        ribThickness: 1.5,
        height: 4,
        margin: 2,
      },
    ]));
    assert.equal(checkBrep(bodyBrep(radEval), { strict: true }).valid, true);
    assert.ok(bodyVol(radEval) > baseVol + 200);
  });
});
