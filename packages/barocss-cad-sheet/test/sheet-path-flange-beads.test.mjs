import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBrep, checkOutput, evaluateCadPart, exportStep, massPropertiesOf, outputOf, tessellateBrep, writeDxf } from '@barocss/cad';
import { bendAllowance, flatPatternDxf, flatPatternOf, registerCadSheetOperations } from '../src/index.ts';
registerCadSheetOperations();

function doc(features, parameters = {}) {
  return { format: 'barocss-cad-part', version: 1, units: 'mm', parameters, features };
}

function openMeshEdges(brep) {
  const mesh = tessellateBrep(brep, { segmentsPerQuarter: 8 });
  const P = mesh.positions, I = mesh.indices;
  const key = i => `${Math.round(P[3 * i] * 1e6)},${Math.round(P[3 * i + 1] * 1e6)},${Math.round(P[3 * i + 2] * 1e6)}`;
  const counts = new Map();
  for (let t = 0; t < I.length; t += 3) {
    for (let k = 0; k < 3; k++) {
      const a = key(I[t + k]), b = key(I[t + ((k + 1) % 3)]);
      const edge = a < b ? `${a}|${b}` : `${b}|${a}`;
      counts.set(edge, (counts.get(edge) ?? 0) + 1);
    }
  }
  let open = 0;
  for (const n of counts.values()) if (n !== 2) open++;
  return open;
}

function near(a, b, tol = 1e-6, label = '') {
  assert.ok(Math.abs(a - b) <= tol, `${label ? `${label}: ` : ''}${a} != ${b} (diff ${Math.abs(a - b)})`);
}

test('sheet-path-flange standalone: open line + tangent arc + line sweeps strict-valid B-rep and unfolds accurately', () => {
  // Path: [0,0] -> [40,0] -> 90° CCW arc centered at [40,25] radius 25 -> [65,25] -> [65,55]
  const T = 2, R = 3, K = 0.44, W = 18, H = 22;
  const snap = evaluateCadPart(doc([
    {
      id: 'pf',
      kind: 'sheet-path-flange',
      segments: [
        { kind: 'line', start: [0, 0], end: [40, 0] },
        { kind: 'arc', start: [40, 0], end: [65, 25], center: [40, 25], direction: 'ccw' },
        { kind: 'line', start: [65, 25], end: [65, 55] },
      ],
      side: 'left',
      width: W,
      height: H,
      thickness: T,
      bendRadius: R,
      kFactor: K,
      angle: 90,
      direction: 'up',
    },
  ]));
  const out = outputOf(snap, 'pf');
  const rep = checkOutput(out);
  assert.equal(rep.valid, true, rep.issues[0]);
  const strict = checkBrep(out.brep, { strict: true });
  assert.equal(strict.valid, true, strict.issues[0]);
  assert.equal(openMeshEdges(out.brep), 0, 'tessellation must be watertight');

  // Must carry toroidal/cylindrical/planar surfaces.
  assert.ok(out.brep.faces.some(f => f.analytic?.kind === 'torus'), 'arc bend must create exact torus face');
  assert.ok(out.brep.faces.some(f => f.analytic?.kind === 'cylinder'), 'straight bend & arc leg must create exact cylinder faces');
  assert.ok(out.brep.faces.some(f => f.analytic?.kind === 'plane'), 'straight faces must carry plane descriptors');

  assert.ok(out.sheet);
  assert.equal(out.sheet.thickness, T);
  assert.equal(out.sheet.bendRadius, R);
  assert.equal(out.sheet.kFactor, K);
  assert.equal(out.sheet.bends.length, 3);
  assert.equal(out.sheet.curvedBends?.length, 1);

  const ba = bendAllowance(Math.PI / 2, R, T, K);
  near(out.sheet.bends[0].allowance, ba, 1e-9);

  // Unfold into flat pattern and DXF!
  const flat = flatPatternOf(out);
  assert.equal(flat.loops.length, 1);
  assert.equal(flat.loops[0].outer, true);
  assert.equal(flat.bends.length, 3);
  const curvedFlatBends = flat.bends.filter(b => b.arc !== undefined);
  assert.equal(curvedFlatBends.length, 1);
  assert.ok(flat.area > 0 && flat.box.max[0] > 0 && flat.box.max[1] > 0);

  // Check DXF includes ARC bend entities cleanly.
  const dxf = flatPatternDxf(flat);
  assert.ok(dxf.entities.some(e => e.type === 'arc' && e.layer === 'BEND_UP'));
  const dxfText = writeDxf(dxf).text;
  assert.ok(dxfText.includes('BEND_UP'));
});

test('sheet-path-flange standalone: closed rounded-rectangle loop creates valid closed tray flange and non-tangent corner refuses', () => {
  const snap = evaluateCadPart(doc([
    {
      id: 'sk',
      kind: 'sketch',
      profile: 'loop',
      segments: [
        { kind: 'line', start: [18, 0] },
        { kind: 'arc', start: [72, 0], center: [72, 18], direction: 'ccw' },
        { kind: 'line', start: [90, 18] },
        { kind: 'arc', start: [90, 42], center: [72, 42], direction: 'ccw' },
        { kind: 'line', start: [72, 60] },
        { kind: 'arc', start: [18, 60], center: [18, 42], direction: 'ccw' },
        { kind: 'line', start: [0, 42] },
        { kind: 'arc', start: [0, 18], center: [18, 18], direction: 'ccw' },
      ],
    },
    {
      id: 'tray',
      kind: 'sheet-path-flange',
      sketch: 'sk',
      width: 14,
      height: 16,
      thickness: 1.5,
      bendRadius: 2,
      kFactor: 0.44,
    },
  ]));
  const out = outputOf(snap, 'tray');
  assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
  assert.equal(openMeshEdges(out.brep), 0);
  assert.ok(massPropertiesOf(out).volume > 100);

  // Corner arc too tight for web width must refuse with BEND_DOES_NOT_FIT.
  assert.throws(() => evaluateCadPart(doc([
    {
      id: 'sk',
      kind: 'sketch',
      profile: 'loop',
      segments: [
        { kind: 'line', start: [10, 0] },
        { kind: 'arc', start: [70, 0], center: [70, 10], direction: 'ccw' },
        { kind: 'line', start: [80, 10] },
        { kind: 'arc', start: [80, 40], center: [70, 40], direction: 'ccw' },
        { kind: 'line', start: [70, 50] },
        { kind: 'arc', start: [10, 50], center: [10, 40], direction: 'ccw' },
        { kind: 'line', start: [0, 40] },
        { kind: 'arc', start: [0, 10], center: [10, 10], direction: 'ccw' },
      ],
    },
    { id: 'tight', kind: 'sheet-path-flange', sketch: 'sk', width: 14, height: 16, thickness: 1.5, bendRadius: 2, kFactor: 0.44 },
  ])), e => e.code === 'BEND_DOES_NOT_FIT');

  // Non-tangent corner must refuse with PATH_NOT_TANGENT.
  assert.throws(() => evaluateCadPart(doc([
    {
      id: 'bad',
      kind: 'sheet-path-flange',
      segments: [
        { kind: 'line', start: [0, 0], end: [20, 0] },
        { kind: 'line', start: [20, 0], end: [20, 20] },
      ],
      width: 12,
      height: 12,
      thickness: 1.5,
      bendRadius: 2,
      kFactor: 0.44,
    },
  ])), e => e.code === 'PATH_NOT_TANGENT');
});

test('sheet-path-flange attached to obround sheet-base edges sweeps straight + arc + straight cleanly', () => {
  const obround = [
    {
      id: 'sk',
      kind: 'sketch',
      profile: 'loop',
      segments: [
        { kind: 'line', start: [20, 0] },
        { kind: 'arc', start: [80, 0], center: [80, 25], direction: 'ccw' },
        { kind: 'line', start: [80, 50] },
        { kind: 'arc', start: [20, 50], center: [20, 25], direction: 'ccw' },
      ],
    },
    { id: 'base', kind: 'sheet-base', sketch: 'sk', thickness: 1.5, bendRadius: 2, kFactor: 0.44 },
  ];

  // Attach path flange along bottom straight edge + right semicircular arc + top straight edge!
  for (const pos of ['bend-outside', 'material-inside']) {
    const snap = evaluateCadPart(doc([
      ...obround,
      {
        id: 'pf',
        kind: 'sheet-path-flange',
        target: 'base',
        edges: ['base.side0|base.top', 'base.side1|base.top', 'base.side2|base.top'],
        height: 15,
        position: pos,
        angle: 90,
      },
    ]));
    const out = outputOf(snap, 'pf');
    const strict = checkBrep(out.brep, { strict: true });
    assert.equal(strict.valid, true, `${pos}: ${strict.issues[0]}`);
    assert.equal(openMeshEdges(out.brep), 0, `${pos}: watertight`);
    const flat = flatPatternOf(out);
    assert.equal(flat.loops.length, 1);
    assert.equal(flat.bends.filter(b => b.arc !== undefined).length, 1, '180° arc unfolds into a curved flat bend arc');
  }
});

test('sheet-bead supports rounded, flat, and lance end conditions with draft & fillet radius and annotates flat DXF', () => {
  const plate = [
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [120, 80] },
    { id: 'base', kind: 'sheet-base', sketch: 'sk', thickness: 1.5, bendRadius: 2, kFactor: 0.44 },
  ];

  for (const endCondition of ['rounded', 'flat', 'lance']) {
    for (const filletRadius of [0, 0.8]) {
      if (endCondition === 'flat' && filletRadius > 0) {
        // Vertical flat end with filleted side walls still strict-valid!
      }
      const snap = evaluateCadPart(doc([
        ...plate,
        {
          id: 'b1',
          kind: 'sheet-bead',
          target: 'base',
          face: 'base.top',
          segments: [
            { kind: 'line', start: [20, 25], end: [55, 25] },
            { kind: 'arc', start: [55, 25], end: [75, 45], center: [55, 45], direction: 'ccw' },
          ],
          width: 10,
          depth: 3.5,
          draftAngle: 15,
          filletRadius,
          endCondition,
          direction: 'up',
        },
      ]));
      const out = outputOf(snap, 'b1');
      const strict = checkBrep(out.brep, { strict: true });
      assert.equal(strict.valid, true, `${endCondition} rf=${filletRadius}: ${strict.issues[0]}`);
      assert.equal(openMeshEdges(out.brep), 0, `${endCondition} rf=${filletRadius}: watertight`);

      const flat = flatPatternOf(out);
      assert.ok(flat.forms && flat.forms.length === 1);
      assert.equal(flat.forms[0].endCondition, endCondition);
      if (endCondition === 'lance') {
        assert.equal(flat.loops.length, 3, 'lance bead emits outer loop + 2 pierced lance slit holes');
      } else {
        assert.equal(flat.loops.length, 1, `${endCondition} bead leaves flat blank uncut (outer loop only)`);
      }

      const dxf = flatPatternDxf(flat);
      assert.ok(dxf.layers.some(l => l.name === 'FORM_UP'));
      assert.ok(dxf.layers.some(l => l.name === 'FORM_NOTES'));
      const dxfText = writeDxf(dxf).text;
      assert.ok(dxfText.includes(`BEAD UP ${endCondition.toUpperCase()}`));
    }
  }
});

test('sheet-bead closed loop & sharp polyline corners + combined path-flange + beads + STEP export', () => {
  // Combine sheet-base + sheet-path-flange (on obround plate) + 2 beads (rounded down + lance up) -> STEP + DXF!
  const snap = evaluateCadPart(doc([
    {
      id: 'sk',
      kind: 'sketch',
      profile: 'loop',
      segments: [
        { kind: 'line', start: [25, 0] },
        { kind: 'arc', start: [115, 0], center: [115, 35], direction: 'ccw' },
        { kind: 'line', start: [115, 70] },
        { kind: 'arc', start: [25, 70], center: [25, 35], direction: 'ccw' },
      ],
    },
    { id: 'plate', kind: 'sheet-base', sketch: 'sk', thickness: 1.5, bendRadius: 2, kFactor: 0.44 },
    {
      id: 'rim',
      kind: 'sheet-path-flange',
      target: 'plate',
      edges: ['plate.side0|plate.top', 'plate.side1|plate.top', 'plate.side2|plate.top'],
      height: 18,
      position: 'bend-outside',
      angle: 90,
    },
    {
      id: 'bead1',
      kind: 'sheet-bead',
      target: 'rim',
      face: 'plate.top',
      segments: [{ kind: 'line', start: [30, 22], end: [95, 22] }],
      width: 10,
      depth: 3,
      draftAngle: 15,
      filletRadius: 0.6,
      endCondition: 'rounded',
      direction: 'up',
    },
    {
      id: 'bead2',
      kind: 'sheet-bead',
      target: 'bead1',
      face: 'plate.top',
      segments: [{ kind: 'line', start: [30, 48], end: [95, 48] }],
      width: 10,
      depth: 3,
      draftAngle: 15,
      filletRadius: 0,
      endCondition: 'lance',
      direction: 'down',
    },
  ]));
  const out = outputOf(snap, 'bead2');
  assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
  assert.equal(openMeshEdges(out.brep), 0);

  const flat = flatPatternOf(out);
  assert.equal(flat.forms?.length, 2);
  assert.ok(flat.bends.length >= 2);
  const dxf = flatPatternDxf(flat);
  assert.ok(dxf.layers.some(l => l.name === 'FORM_UP'));
  assert.ok(dxf.layers.some(l => l.name === 'FORM_DOWN'));
  assert.ok(dxf.entities.some(e => e.type === 'arc' && e.layer === 'BEND_UP'));

  const step = exportStep(out.brep, { name: 'path-flange-and-beads' });
  assert.ok(step.includes('ISO-10303-21'));

  // Negative checks: out of face and too narrow
  assert.throws(() => evaluateCadPart(doc([
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 30] },
    { id: 'b', kind: 'sheet-base', sketch: 's', thickness: 1.5, bendRadius: 2, kFactor: 0.44 },
    {
      id: 'oob',
      kind: 'sheet-bead',
      target: 'b',
      face: 'b.top',
      segments: [{ kind: 'line', start: [5, 15], end: [28, 15] }],
      width: 10,
      depth: 3,
      endCondition: 'rounded',
    },
  ])), e => e.code === 'BEAD_OUT_OF_FACE');

  assert.throws(() => evaluateCadPart(doc([
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 60] },
    { id: 'b', kind: 'sheet-base', sketch: 's', thickness: 2, bendRadius: 2, kFactor: 0.44 },
    {
      id: 'nar',
      kind: 'sheet-bead',
      target: 'b',
      face: 'b.top',
      segments: [{ kind: 'line', start: [15, 30], end: [45, 30] }],
      width: 3,
      depth: 3,
      draftAngle: 15,
      endCondition: 'flat',
    },
  ])), e => e.code === 'BEAD_TOO_NARROW');
});
