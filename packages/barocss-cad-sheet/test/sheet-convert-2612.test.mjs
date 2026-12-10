import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import { flatPattern, registerCadSheetOperations } from '../src/index.ts';
registerCadSheetOperations();

describe('Sheet -> Base -> Convert to Sheet Metal kernel feature (#2612)', () => {
  it('converts a holed extruded solid plate into Sheet Metal and unlocks Flange, Dimple, and Flat Pattern', () => {
    const res = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 60] },
        { id: 'ex', kind: 'extrude', sketch: 'sk', height: 2 },
        { id: 'h1', kind: 'hole', target: 'ex', face: 'ex.top', center: [25, 30], radius: 4 },
        {
          id: 'cv',
          kind: 'sheet-convert',
          target: 'h1',
          face: 'ex.top',
          bendRadius: 2,
          kFactor: 0.44,
        },
        {
          id: 'fl',
          kind: 'sheet-flange',
          target: 'cv',
          edge: 'ex.side1|ex.top',
          length: 20,
          angle: 90,
        },
        {
          id: 'dp',
          kind: 'sheet-dimple',
          target: 'fl',
          face: 'ex.top',
          center: [65, 30],
          shape: 'round',
          size: 14,
          depth: 3.5,
          draftAngle: 15,
          holeDiameter: 4,
          direction: 'up',
        },
      ],
    });

    assert.equal(res.outputs.length, 1);
    const out = res.outputs[0];
    assert.ok(out.sheet, 'converted body must carry sheet metadata');
    assert.equal(out.sheet.thickness, 2);
    assert.equal(out.sheet.bendRadius, 2);
    assert.equal(out.sheet.kFactor, 0.44);
    assert.equal(out.sheet.bends.length, 1, 'flange bend must be tracked');
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true);

    // Verify Flat Pattern unfolds the converted + flanged body cleanly
    const flatRes = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [100, 60] },
        { id: 'ex', kind: 'extrude', sketch: 'sk', height: 2 },
        { id: 'cv', kind: 'sheet-convert', target: 'ex', face: 'ex.top', bendRadius: 2, kFactor: 0.44 },
        { id: 'fl', kind: 'sheet-flange', target: 'cv', edge: 'ex.side1|ex.top', length: 20, angle: 90 },
      ],
    });
    const fp = flatPattern(flatRes.outputs[0].brep, flatRes.outputs[0].sheet);
    assert.ok(fp.bends.length === 1, 'expected 1 bend line in flat pattern');
    assert.ok(fp.box.max[0] > 100, 'flat pattern should unfold beyond base width');
  });

  it('refuses mismatched explicit thickness cleanly', () => {
    assert.throws(
      () => evaluateCadPart({
        format: 'barocss-cad-part',
        version: 1,
        units: 'mm',
        parameters: {},
        features: [
          { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
          { id: 'ex', kind: 'extrude', sketch: 'sk', height: 2 },
          { id: 'cv', kind: 'sheet-convert', target: 'ex', face: 'ex.top', thickness: 5, bendRadius: 2, kFactor: 0.44 },
        ],
      }),
      /THICKNESS_MISMATCH/,
    );
  });
});
