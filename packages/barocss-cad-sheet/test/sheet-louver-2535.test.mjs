import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { brepMassProperties, checkBrep, evaluateCadPart, flatPatternOf } from '@barocss/cad';
import { registerCadSheetOperations } from '../src/index.ts';
registerCadSheetOperations();

const partDoc = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });

describe('Sheet -> Form -> Louver kernel feature (#2535)', () => {
  it('forms strict watertight single louvers, stacked louver arrays, down-side louvers, and angled louvers on a bent flange', () => {
    const baseFeatures = [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [120, 80] },
      { id: 'pl', kind: 'sheet-base', sketch: 'sk', thickness: 1.5, bendRadius: 2, kFactor: 0.44 },
    ];
    const baseRes = evaluateCadPart(partDoc(baseFeatures));
    const baseVol = brepMassProperties(baseRes.outputs[0].brep, 1).volume;

    // 1. Stacked 3-louver array facing +Y on top face (up)
    const stackRes = evaluateCadPart(partDoc([
      ...baseFeatures,
      {
        id: 'lv',
        kind: 'sheet-louver',
        target: 'pl',
        face: 'pl.top',
        center: [60, 40],
        length: 30,
        width: 8,
        height: 4.5,
        count: 3,
        spacing: 12,
        angle: 0,
        direction: 'up',
      },
    ]));
    const brep = stackRes.outputs[0].brep;
    const chk = checkBrep(brep, { strict: true });
    assert.equal(chk.valid, true, chk.issues.join('; '));
    assert.equal(brep.bodies.length, 1);
    assert.equal(brep.bodies[0].kind, 'solid');
    // 3 louvers * 8 faces = 24 newly added faces
    assert.equal(brep.faces.length, baseRes.outputs[0].brep.faces.length + 24);
    const vol = brepMassProperties(brep, 1).volume;
    assert.ok(Number.isFinite(vol) && vol > baseVol * 0.8 && vol < baseVol * 1.5, `unexpected louver volume ${vol} vs base ${baseVol}`);

    // 2. Rotated 90° downward louver
    const downRes = evaluateCadPart(partDoc([
      ...baseFeatures,
      {
        id: 'lv2',
        kind: 'sheet-louver',
        target: 'pl',
        face: 'pl.top',
        center: [60, 40],
        length: 24,
        width: 7,
        height: 4,
        count: 2,
        spacing: 11,
        angle: 90,
        direction: 'down',
      },
    ]));
    assert.equal(checkBrep(downRes.outputs[0].brep, { strict: true }).valid, true);

    // 3. Refusal when height <= thickness + 0.1
    assert.throws(() => evaluateCadPart(partDoc([
      ...baseFeatures,
      { id: 'bad', kind: 'sheet-louver', target: 'pl', face: 'pl.top', center: [60, 40], length: 24, width: 8, height: 1.2 },
    ])), /open mouth/i);
  });

  it('#5372: refuses louver, bridge-lance, and bead encroaching into 90° bend tangent clearance zone and accepts clear placement', () => {
    // 60x40x1.5 mm sheet (R1.5, K0.5) with two adjacent 90° flanges (20 mm)
    const bentBase = [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'pl', kind: 'sheet-base', sketch: 'sk', thickness: 1.5, bendRadius: 1.5, kFactor: 0.5 },
      { id: 'fl1', kind: 'sheet-flange', target: 'pl', edge: 'pl.side0|pl.top', length: 20, angle: 90, radius: 1.5 },
      { id: 'fl2', kind: 'sheet-flange', target: 'fl1', edge: 'pl.side3|pl.top', length: 20, angle: 90, radius: 1.5 },
    ];
    const bentRes = evaluateCadPart(partDoc(bentBase));
    assert.equal(checkBrep(bentRes.outputs[0].brep, { strict: true }).valid, true);

    // 3-row louver (24x8x4, spacing 12) centered at [30, 17] puts row 0 at y=[1, 9] — within 1 mm of the bottom bend tangent line (min clearance 3.0 mm)
    assert.throws(
      () => evaluateCadPart(partDoc([
        ...bentBase,
        {
          id: 'lv_bad',
          kind: 'sheet-louver',
          target: 'fl2',
          face: 'pl.top',
          center: [30, 17],
          length: 24,
          width: 8,
          height: 4,
          count: 3,
          spacing: 12,
          angle: 0,
          direction: 'up',
        },
      ])),
      err => err?.code === 'SHEET_BEND_CLEARANCE' && /SHEET_BEND_CLEARANCE/.test(err.message),
    );

    // Bridge-lance placed within 1.5 mm of the bottom bend tangent line must also refuse with SHEET_BEND_CLEARANCE
    assert.throws(
      () => evaluateCadPart(partDoc([
        ...bentBase,
        {
          id: 'bl_bad',
          kind: 'sheet-bridge-lance',
          target: 'fl2',
          face: 'pl.top',
          center: [30, 5.5],
          length: 20,
          width: 6,
          height: 4,
          count: 1,
          direction: 'up',
        },
      ])),
      err => err?.code === 'SHEET_BEND_CLEARANCE' && /SHEET_BEND_CLEARANCE/.test(err.message),
    );

    // Bead running 1.5 mm from the bottom bend tangent line must also refuse with SHEET_BEND_CLEARANCE
    assert.throws(
      () => evaluateCadPart(partDoc([
        ...bentBase,
        {
          id: 'bd_bad',
          kind: 'sheet-bead',
          target: 'fl2',
          face: 'pl.top',
          path: [[15, 4.0], [45, 4.0]],
          width: 4,
          depth: 2,
          direction: 'up',
        },
      ])),
      err => err?.code === 'SHEET_BEND_CLEARANCE' && /SHEET_BEND_CLEARANCE/.test(err.message),
    );

    // Clear placement: 2-row louver centered at [32, 22] (y in [12, 32], x in [20, 44] — >= 12 mm from both bends) must succeed strict
    const okRes = evaluateCadPart(partDoc([
      ...bentBase,
      {
        id: 'lv_ok',
        kind: 'sheet-louver',
        target: 'fl2',
        face: 'pl.top',
        center: [32, 22],
        length: 24,
        width: 8,
        height: 4,
        count: 2,
        spacing: 12,
        angle: 0,
        direction: 'up',
      },
    ]));
    assert.equal(checkBrep(okRes.outputs[0].brep, { strict: true }).valid, true);
  });

  it('#5620: louver flatPattern projects form outline using exact sheet skin frame origin (top, bottom, and flange wall)', () => {
    const base = [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-60, -40], max: [60, 40] },
      { id: 'pl', kind: 'sheet-base', sketch: 'sk', thickness: 2, bendRadius: 2, kFactor: 0.5 },
    ];
    for (const [face, center, direction] of [['pl.top', [60, 40], 'up'], ['pl.bottom', [60, -40], 'down']]) {
      const snap = evaluateCadPart(partDoc([
        ...base,
        { id: 'lv', kind: 'sheet-louver', target: 'pl', face, center, length: 24, width: 5, height: 3.5, direction },
      ]));
      const out = snap.outputs[0];
      assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
      const flat = flatPatternOf(out);
      assert.equal(flat.forms?.length, 1);
      const [lx, ly] = flat.forms[0].labelAt;
      assert.ok(Math.abs(lx - 60) < 1e-4 && Math.abs(ly - 40) < 1e-4, `${face} louver labelAt [${lx}, ${ly}] must equal [60, 40]`);
    }

    const wallSnap = evaluateCadPart(partDoc([
      ...base,
      { id: 'fl', kind: 'sheet-flange', target: 'pl', edge: 'pl.side1|pl.top', length: 30, angle: 90 },
      { id: 'lv', kind: 'sheet-louver', target: 'fl', face: 'fl.leg.outer', center: [-40, 13], length: 24, width: 5, height: 3.5, direction: 'up' },
    ]));
    const wallOut = wallSnap.outputs[0];
    assert.equal(checkBrep(wallOut.brep, { strict: true }).valid, true);
    const wallFlat = flatPatternOf(wallOut);
    assert.equal(wallFlat.forms?.length, 1);
    const [wx, wy] = wallFlat.forms[0].labelAt;
    assert.ok(
      wx > wallFlat.box.min[0] && wx < wallFlat.box.max[0] && wy > wallFlat.box.min[1] && wy < wallFlat.box.max[1],
      `side-wall louver [${wx}, ${wy}] must stay strictly inside flat box ${JSON.stringify(wallFlat.box)}`,
    );
  });
});
