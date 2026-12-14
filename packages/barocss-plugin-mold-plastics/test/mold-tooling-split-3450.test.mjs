import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBrep,
  checkBrep,
  exportStep,
} from '@barocss/cad';
import {
  classifyMoldFaces,
  extractPartingLine,
  buildMoldPartingAndShutOffs,
  buildMoldToolingSplit,
} from '../src/index.ts';

function makeLine(id, a, b) {
  return { kind: 'curve', id, degree: 1, knots: [0, 0, 1, 1], controlPoints: [a, b], weights: [1, 1] };
}

function makeQuad(id, p00, p10, p11, p01) {
  return {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [[p00, p01], [p10, p11]],
    weights: [[1, 1], [1, 1]],
  };
}

function makeTestBoxPart(id, w, d, h) {
  const b0 = [-w / 2, -d / 2, 0];
  const b1 = [w / 2, -d / 2, 0];
  const b2 = [w / 2, d / 2, 0];
  const b3 = [-w / 2, d / 2, 0];
  const t0 = [-w / 2, -d / 2, h];
  const t1 = [w / 2, -d / 2, h];
  const t2 = [w / 2, d / 2, h];
  const t3 = [-w / 2, d / 2, h];
  return buildBrep({
    source: { family: 'test-part', id },
    vertices: [
      { id: 'b0', point: b0 }, { id: 'b1', point: b1 }, { id: 'b2', point: b2 }, { id: 'b3', point: b3 },
      { id: 't0', point: t0 }, { id: 't1', point: t1 }, { id: 't2', point: t2 }, { id: 't3', point: t3 },
    ],
    edges: [
      { id: 'eb0', vertices: ['b0', 'b1'], curve: makeLine('cb0', b0, b1) },
      { id: 'eb1', vertices: ['b1', 'b2'], curve: makeLine('cb1', b1, b2) },
      { id: 'eb2', vertices: ['b2', 'b3'], curve: makeLine('cb2', b2, b3) },
      { id: 'eb3', vertices: ['b3', 'b0'], curve: makeLine('cb3', b3, b0) },
      { id: 'et0', vertices: ['t0', 't1'], curve: makeLine('ct0', t0, t1) },
      { id: 'et1', vertices: ['t1', 't2'], curve: makeLine('ct1', t1, t2) },
      { id: 'et2', vertices: ['t2', 't3'], curve: makeLine('ct2', t2, t3) },
      { id: 'et3', vertices: ['t3', 't0'], curve: makeLine('ct3', t3, t0) },
      { id: 'ev0', vertices: ['b0', 't0'], curve: makeLine('cv0', b0, t0) },
      { id: 'ev1', vertices: ['b1', 't1'], curve: makeLine('cv1', b1, t1) },
      { id: 'ev2', vertices: ['b2', 't2'], curve: makeLine('cv2', b2, t2) },
      { id: 'ev3', vertices: ['b3', 't3'], curve: makeLine('cv3', b3, t3) },
    ],
    bodies: [{
      id: `${id}_body`,
      kind: 'solid',
      shells: [{
        id: `${id}_shell`,
        closed: true,
        faces: [
          { id: 'f_bot', surface: makeQuad('s_bot', b0, b3, b2, b1), sense: 'forward', loops: [{ kind: 'outer', uses: [
            { edge: 'eb3', sense: 'reversed' }, { edge: 'eb2', sense: 'reversed' }, { edge: 'eb1', sense: 'reversed' }, { edge: 'eb0', sense: 'reversed' },
          ] }] },
          { id: 'f_top', surface: makeQuad('s_top', t0, t1, t2, t3), sense: 'forward', loops: [{ kind: 'outer', uses: [
            { edge: 'et0', sense: 'forward' }, { edge: 'et1', sense: 'forward' }, { edge: 'et2', sense: 'forward' }, { edge: 'et3', sense: 'forward' },
          ] }] },
          { id: 'f_south', surface: makeQuad('s_south', b0, b1, t1, t0), sense: 'forward', loops: [{ kind: 'outer', uses: [
            { edge: 'eb0', sense: 'forward' }, { edge: 'ev1', sense: 'forward' }, { edge: 'et0', sense: 'reversed' }, { edge: 'ev0', sense: 'reversed' },
          ] }] },
          { id: 'f_east', surface: makeQuad('s_east', b1, b2, t2, t1), sense: 'forward', loops: [{ kind: 'outer', uses: [
            { edge: 'eb1', sense: 'forward' }, { edge: 'ev2', sense: 'forward' }, { edge: 'et1', sense: 'reversed' }, { edge: 'ev1', sense: 'reversed' },
          ] }] },
          { id: 'f_north', surface: makeQuad('s_north', b2, b3, t3, t2), sense: 'forward', loops: [{ kind: 'outer', uses: [
            { edge: 'eb2', sense: 'forward' }, { edge: 'ev3', sense: 'forward' }, { edge: 'et2', sense: 'reversed' }, { edge: 'ev2', sense: 'reversed' },
          ] }] },
          { id: 'f_west', surface: makeQuad('s_west', b3, b0, t0, t3), sense: 'forward', loops: [{ kind: 'outer', uses: [
            { edge: 'eb3', sense: 'forward' }, { edge: 'ev0', sense: 'forward' }, { edge: 'et3', sense: 'reversed' }, { edge: 'ev3', sense: 'reversed' },
          ] }] },
        ],
      }],
    }],
  });
}

test('classifyMoldFaces & extractPartingLine produce 3D draft color-map and closed silhouette (#3450)', () => {
  const part = makeTestBoxPart('enclosure_box', 40, 30, 20);
  assert.equal(checkBrep(part, { strict: true }).valid, true);

  const classes = classifyMoldFaces(part, [0, 0, 1], 1.5);
  assert.equal(classes.length, 6);
  const cavities = classes.filter((c) => c.category === 'cavity');
  const cores = classes.filter((c) => c.category === 'core');
  const verticals = classes.filter((c) => c.category === 'vertical');
  assert.equal(cavities.length, 1);
  assert.equal(cavities[0].colorHex, '#22c55e');
  assert.equal(cores.length, 1);
  assert.equal(cores[0].colorHex, '#3b82f6');
  assert.equal(verticals.length, 4);
  assert.ok(verticals.every((v) => v.colorHex === '#f59e0b'));

  const pl = extractPartingLine(part, [0, 0, 1], 1.5);
  assert.equal(pl.closed, true);
  assert.ok(pl.polyline.length >= 4);
  assert.equal(pl.nonPlanarAmplitudeMM, 0);
});

test('buildMoldToolingSplit generates watertight Core, Cavity & Side-Core B-Reps passing strict checkBrep + STEP export (#3450)', () => {
  const part = makeTestBoxPart('housing_40x30x20', 40, 30, 20);
  const res = buildMoldToolingSplit({
    id: 'housing_mold',
    part,
    pullDirection: [0, 0, 1],
    moldBlockPaddingMM: 15,
    moldBlockMarginZMM: 10,
    partingZOverride: 10,
    sideCoreDirections: [[1, 0, 0]],
  });

  // Strict B-Rep validity
  assert.equal(res.strictValid.cavity, true, 'Cavity solid must pass strict checkBrep');
  assert.equal(res.strictValid.core, true, 'Core solid must pass strict checkBrep');
  assert.equal(res.strictValid.sideCores, true, 'Side-core solid must pass strict checkBrep');
  assert.equal(checkBrep(res.partingSurface, { strict: true }).valid, true, 'Parting surface must pass strict checkBrep');

  // Exact volume conservation: cavity + core + sideCores + part pocket == full mold block
  const v = res.volumesMM3;
  const sideCoreVol = res.sideCoreSolids.reduce((acc, sc) => acc + sc.volumeMM3, 0);
  const reconstructed = v.cavitySolid + v.coreSolid + sideCoreVol + v.cavityPocket + v.corePocket;
  assert.ok(Math.abs(reconstructed - v.moldBlockTotal) < 1e-3, `Volume conservation mismatch: ${reconstructed} vs ${v.moldBlockTotal}`);
  assert.ok(Math.abs(v.cavityPocket + v.corePocket - 40 * 30 * 20) < 1e-3);

  // Side core generated
  assert.equal(res.sideCoreSolids.length, 1);
  assert.ok(res.sideCoreSolids[0].volumeMM3 > 0);

  // STEP AP242 export on both Core and Cavity
  const stepCavity = exportStep(res.cavitySolid);
  const stepCore = exportStep(res.coreSolid);
  assert.ok(stepCavity.includes('ISO-10303-21;') && stepCavity.includes('MANIFOLD_SOLID_BREP'));
  assert.ok(stepCore.includes('ISO-10303-21;') && stepCore.includes('MANIFOLD_SOLID_BREP'));
});

test('buildMoldPartingAndShutOffs detects inner loops and synthesizes shut-off sheets (#3450)', () => {
  // Use Cavity solid (which has an inner pocket loop on f_bot) as a part with an opening
  const base = makeTestBoxPart('base_for_hole', 40, 30, 20);
  const split = buildMoldToolingSplit({ part: base, partingZOverride: 10 });
  const ps = buildMoldPartingAndShutOffs(split.cavitySolid, [0, 0, 1], 10, 'ruled');
  assert.equal(ps.shutOffs.length, 1);
  assert.ok(Math.abs(ps.shutOffs[0].areaMM2 - 40 * 30) < 1e-6);
  assert.equal(checkBrep(ps.shutOffs[0].sheet, { strict: true }).valid, true);
});

test('mold-tooling-split rejects invalid inputs with [INVALID_INPUT] (#3450)', () => {
  const part = makeTestBoxPart('valid_part', 20, 20, 10);
  assert.throws(() => classifyMoldFaces(part, [0, 0, 0]), /\[INVALID_INPUT\]/);
  assert.throws(() => buildMoldToolingSplit({ part, moldBlockPaddingMM: -5 }), /\[INVALID_INPUT\]/);
});
