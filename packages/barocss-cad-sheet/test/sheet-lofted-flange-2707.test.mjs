import assert from 'node:assert/strict';
import test from 'node:test';
import { brepMassProperties, checkBrep, evaluateCadPart } from '@barocss/cad';
import { registerCadSheetOperations } from '../src/index.ts';
registerCadSheetOperations();

const evalOut = (features, id) => {
  const res = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features,
  });
  const out = res.outputs.find(o => o.id === id);
  assert.ok(out, `expected output "${id}", got [${res.outputs.map(o => o.id).join(', ')}]`);
  return out;
};

test('sheet-lofted-flange builds strict square-to-round bent transition and open-seam variant (#2707)', () => {
  const baseSketches = [
    {
      id: 'skBase',
      kind: 'sketch',
      plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      profile: 'rectangle',
      min: [-30, -30],
      max: [30, 30],
    },
    {
      id: 'skTop',
      kind: 'sketch',
      plane: { origin: [0, 0, 45], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      profile: 'circle',
      center: [0, 0],
      radius: 18,
    },
  ];

  // 1. Closed bent square-to-round transition (12 panels)
  const closed = evalOut([
    ...baseSketches,
    {
      id: 'hopper',
      kind: 'sheet-lofted-flange',
      sketchA: 'skBase',
      sketchB: 'skTop',
      thickness: 2,
      bendRadius: 2,
      kFactor: 0.44,
      forming: 'bent',
      facetsPerQuarter: 3,
      side: 'outside',
      seamGap: 0,
    },
  ], 'hopper');

  const chkClosed = checkBrep(closed.brep, { strict: true });
  assert.equal(chkClosed.valid, true, `closed strict B-rep valid: ${chkClosed.issues.join('; ')}`);
  assert.equal(closed.sheet?.thickness, 2);
  assert.equal(closed.sheet?.bendRadius, 2);
  assert.equal(closed.brep.faces.length, 12 * 4);
  const volClosed = brepMassProperties(closed.brep, 1).volume;
  assert.ok(volClosed > 10000 && volClosed < 40000, `plausible thin-walled volume: ${volClosed.toFixed(1)} mm³`);

  // 2. Open-seam formed transition (24 panels + 2 seam end caps = 98 faces)
  const openSeam = evalOut([
    ...baseSketches,
    {
      id: 'hopperOpen',
      kind: 'sheet-lofted-flange',
      sketchA: 'skBase',
      sketchB: 'skTop',
      thickness: 2,
      bendRadius: 2,
      kFactor: 0.44,
      forming: 'formed',
      side: 'midplane',
      seamGap: 2.0,
    },
  ], 'hopperOpen');
  const chkOpen = checkBrep(openSeam.brep, { strict: true });
  assert.equal(chkOpen.valid, true, `open-seam strict B-rep valid: ${chkOpen.issues.join('; ')}`);
  assert.equal(openSeam.brep.faces.length, 24 * 4 + 2);
  const volOpen = brepMassProperties(openSeam.brep, 1).volume;
  assert.ok(volOpen > 9000 && volOpen < volClosed, `open-seam volume (${volOpen.toFixed(1)}) slightly < closed (${volClosed.toFixed(1)})`);
});

test('#5411: buildSheetLoftedFlange honors bendRadius in 3D geometry and enforces sheet thickness/bendRadius limits', () => {
  const baseSketches = [
    {
      id: 'skBase',
      kind: 'sketch',
      plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      profile: 'rectangle',
      min: [-30, -30],
      max: [30, 30],
    },
    {
      id: 'skTop',
      kind: 'sketch',
      plane: { origin: [0, 0, 40], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      profile: 'circle',
      center: [0, 0],
      radius: 18,
    },
  ];

  // 1. Increasing bendRadius (0.5 -> 4 -> 25 mm) physically rounds the square base corners
  //    and strictly decreases the transition solid volume while keeping B-Rep strictly valid.
  const radii = [0.5, 4, 25];
  const vols = [];
  for (const r of radii) {
    const out = evalOut([
      ...baseSketches,
      {
        id: 'hopper',
        kind: 'sheet-lofted-flange',
        sketchA: 'skBase',
        sketchB: 'skTop',
        thickness: 2,
        bendRadius: r,
        kFactor: 0.44,
        forming: 'bent',
        facetsPerQuarter: 3,
        side: 'outside',
        seamGap: 0,
      },
    ], 'hopper');
    const chk = checkBrep(out.brep, { strict: true });
    assert.equal(chk.valid, true, `bendRadius=${r} strict B-rep valid: ${chk.issues.join('; ')}`);
    const v = brepMassProperties(out.brep, 1).volume;
    assert.ok(v > 0, `bendRadius=${r} positive volume`);
    vols.push(v);
  }
  assert.ok(
    vols[0] > vols[1] + 50 && vols[1] > vols[2] + 500,
    `expected strictly decreasing volumes for bendRadius 0.5 > 4 > 25 mm, got [${vols.map(v => v.toFixed(1)).join(', ')}]`,
  );

  // 2. Press-brake bent mode refuses bendRadius = 0 and excessive thickness/bendRadius ratio (T > 4*R).
  for (const [thickness, bendRadius, side, expectedCode] of [
    [2, 0, 'outside', /\[BEND_RADIUS\]/],
    [30, 4, 'outside', /\[BEND_RADIUS\]/],
    [10, 1, 'outside', /\[BEND_RADIUS\]/],
    [30, 10, 'outside', /\[SHEET_THICKNESS_EXCEEDS_SPAN\]/],
    [30, 10, 'midplane', /\[SHEET_THICKNESS_EXCEEDS_SPAN\]/],
    [17, 5, 'inside', /\[SHEET_THICKNESS_EXCEEDS_SPAN\]/],
  ]) {
    assert.throws(
      () => evalOut([
        ...baseSketches,
        {
          id: 'bad',
          kind: 'sheet-lofted-flange',
          sketchA: 'skBase',
          sketchB: 'skTop',
          thickness,
          bendRadius,
          forming: 'bent',
          side,
          seamGap: 0,
        },
      ], 'bad'),
      err => expectedCode.test(String(err?.message ?? err)),
      `expected ${expectedCode} refusal for T=${thickness}, R=${bendRadius}, side=${side}`,
    );
  }
});
