import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BrepError,
  CadPartError,
  checkBrep,
  evaluateCadPart,
  finishBrepEdges,
  massPropertiesOf,
  tessellateBrep,
} from '../dist/index.js';
import { part } from '../dist/api/index.js';

const pi = Math.PI;
const doc = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
const near = (a, b, rel = 1e-9) => Math.abs(a - b) <= rel * Math.max(1, Math.abs(b));

function watertight(brep) {
  const m = tessellateBrep(brep, { segmentsPerQuarter: 16 });
  const p = m.positions, ix = m.indices, he = new Map();
  const key = i => `${p[i * 3]},${p[i * 3 + 1]},${p[i * 3 + 2]}`;
  for (let t = 0; t < ix.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const s = `${key(ix[t + e])}>${key(ix[t + (e + 1) % 3])}`;
      he.set(s, (he.get(s) ?? 0) + 1);
    }
  }
  return [...he].every(([s, n]) => {
    const [x, y] = s.split('>');
    return he.get(`${y}>${x}`) === n;
  });
}

function assertPartTangent(features, target, edges, chamferExtra = {}) {
  const first = edges[0];
  let filletErr;
  if (Object.keys(chamferExtra).length === 0 && edges.length === 1) {
    assert.throws(
      () => evaluateCadPart(doc([...features, { id: 'f', kind: 'fillet', target, edges, radius: 1.5 }])),
      e => {
        filletErr = e;
        return e instanceof CadPartError && e.code === 'TANGENT_FACES' && e.details?.category === 'SELECTION';
      },
    );
  }
  assert.throws(
    () => evaluateCadPart(doc([...features, { id: 'c', kind: 'chamfer', target, edges, distance: 1.5, ...chamferExtra }])),
    e => {
      if (!(e instanceof CadPartError && e.code === 'TANGENT_FACES' && e.details?.category === 'SELECTION')) return false;
      if (filletErr) {
        assert.equal(e.message.replace(/^c:/, 'f:'), filletErr.message);
      } else {
        assert.ok(e.message.includes('[TANGENT_FACES]') && e.message.includes('meet tangentially'), e.message);
        if (edges.length === 1) assert.ok(e.message.includes(`edge ${first}:`), e.message);
      }
      return true;
    },
    `chamfer should refuse tangent edge(s) ${edges.join(', ')} with TANGENT_FACES`,
  );
}

function assertBrepTangent(brep, edgeName) {
  const before = structuredClone(brep);
  assert.throws(
    () => finishBrepEdges(brep, [edgeName], 1.5, 'chamfer', 'c'),
    e => e instanceof BrepError && e.code === 'GEOMETRY'
      && e.message === `B-rep: SELECTION: [TANGENT_FACES] edge ${edgeName}: its faces meet tangentially; there is no corner to finish`,
    `finishBrepEdges chamfer should refuse tangent edge ${edgeName} with TANGENT_FACES`,
  );
  assert.deepEqual(brep, before);
}

test('issue #1170: chamfer refuses 360° and 270° revolve seam edges with TANGENT_FACES while sharp revolve rims succeed', () => {
  // 1. Exact reproduction from issue #1170: 360° revolved stepped ring
  const steppedRing = [
    { id: 'sk', kind: 'sketch', profile: 'polygon', points: [[10, 0], [30, 0], [30, 8], [22, 8], [22, 22], [30, 22], [30, 30], [10, 30]] },
    { id: 'rev', kind: 'revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
  ];
  const revOut = evaluateCadPart(doc(steppedRing)).outputs[0];
  const seamEdges = revOut.brep.edges.filter(e => {
    const parts = e.name.split('|').map(s => s.replace(/#\d+/g, ''));
    return parts.length === 2 && parts[0] === parts[1];
  });
  assert.equal(seamEdges.length, 16);
  for (const seam of seamEdges) {
    assertPartTangent(steppedRing, 'rev', [seam.name]);
    assertBrepTangent(revOut.brep, seam.name);
  }
  assertPartTangent(steppedRing, 'rev', [seamEdges[0].name], { angle: 45 });
  assertPartTangent(steppedRing, 'rev', [seamEdges[0].name], { distance2: 2 });

  // Mixing a sharp edge and a tangent seam edge refuses cleanly with TANGENT_FACES before mutating geometry
  assertPartTangent(steppedRing, 'rev', ['rev.side0#1|rev.side1#1', seamEdges[0].name]);

  // Sharp circular rim on the same 360° revolved solid chamfers cleanly with exact Pappus volume
  const revChamfered = evaluateCadPart(doc([
    ...steppedRing,
    { id: 'c', kind: 'chamfer', target: 'rev', edges: ['rev.side0#1|rev.side1#1'], distance: 1.5 },
  ])).outputs[0];
  assert.equal(checkBrep(revChamfered.brep, { strict: true }).valid, true);
  assert.ok(watertight(revChamfered.brep));
  const vBefore = 18176 * pi, vRemoved = pi * (1.5 * 1.5) * (30 - 1.5 / 3);
  assert.ok(near(massPropertiesOf(revChamfered).volume, vBefore - vRemoved, 1e-9));

  // 2. 270° partial revolve also splits walls into two 135° halves with tangent seam edges
  const partialRev = [
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [10, 0], max: [20, 12] },
    { id: 'rev', kind: 'revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, angle: 270 },
  ];
  const partialOut = evaluateCadPart(doc(partialRev)).outputs[0];
  for (const seam of partialOut.brep.edges.filter(e => {
    const parts = e.name.split('|').map(s => s.replace(/#\d+/g, ''));
    return parts.length === 2 && parts[0] === parts[1];
  })) {
    assertPartTangent(partialRev, 'rev', [seam.name]);
  }
  // Sharp cap-to-annulus edge on the 270° partial revolve chamfers cleanly
  const capEdge = partialOut.brep.edges.find(e => e.name === 'rev.side0#1|rev.start');
  assert.ok(capEdge);
  const partialChamfered = evaluateCadPart(doc([
    ...partialRev,
    { id: 'c', kind: 'chamfer', target: 'rev', edges: [capEdge.name], distance: 1 },
  ])).outputs[0];
  assert.equal(checkBrep(partialChamfered.brep, { strict: true }).valid, true);
  assert.ok(watertight(partialChamfered.brep));

  // 3. 360° revolved solid with planar, cylindrical, conical, and toroidal arc seams + tangent dome rim
  const complexRev = [
    {
      id: 'sk', kind: 'sketch', profile: 'loop', segments: [
        { kind: 'line', start: [10, 0] },
        { kind: 'line', start: [20, 0] },
        { kind: 'arc', start: [15, 10], center: [15, 15], direction: 'ccw' },
        { kind: 'line', start: [15, 20] },
        { kind: 'line', start: [10, 20] },
      ],
    },
    { id: 'rev', kind: 'revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
  ];
  const complexOut = evaluateCadPart(doc(complexRev)).outputs[0];
  for (const seam of complexOut.brep.edges.filter(e => {
    const parts = e.name.split('|').map(s => s.replace(/#\d+/g, ''));
    return parts.length === 2 && parts[0] === parts[1];
  })) {
    assertPartTangent(complexRev, 'rev', [seam.name]);
  }

  const tangentDome = [
    {
      id: 'sk', kind: 'sketch', profile: 'loop', segments: [
        { kind: 'line', start: [0, 0] },
        { kind: 'line', start: [10, 0] },
        { kind: 'arc', start: [10, 10], center: [0, 10], direction: 'ccw' },
        { kind: 'line', start: [0, 20] },
      ],
    },
    { id: 'rev', kind: 'revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
  ];
  const domeOut = evaluateCadPart(doc(tangentDome)).outputs[0];
  const domeTangentRim = domeOut.brep.edges.find(e => e.name.includes('side1') && e.name.includes('side2'));
  assert.ok(domeTangentRim);
  assertPartTangent(tangentDome, 'rev', [domeTangentRim.name]);
});

test('issue #1170: chamfer refuses smooth cylinder-plane and fillet tangent boundaries with TANGENT_FACES while sharp edges work', () => {
  // 1. Extruded slot: vertical line-arc tangent edge
  const slot = [
    {
      id: 'sk', kind: 'sketch', profile: 'loop', segments: [
        { kind: 'line', start: [0, -4] },
        { kind: 'arc', start: [20, -4], center: [20, 0], direction: 'ccw' },
        { kind: 'line', start: [20, 4] },
        { kind: 'arc', start: [0, 4], center: [0, 0], direction: 'ccw' },
      ],
    },
    { id: 'ext', kind: 'extrude', sketch: 'sk', height: 6 },
  ];
  const slotOut = evaluateCadPart(doc(slot)).outputs[0];
  const slotTangent = slotOut.brep.edges.find(e => /side0/.test(e.name) && /side1/.test(e.name));
  assert.ok(slotTangent);
  assertPartTangent(slot, 'ext', [slotTangent.name]);
  assertBrepTangent(slotOut.brep, slotTangent.name);

  // Sharp top rim on the slot chamfers cleanly
  const slotChamfered = evaluateCadPart(doc([...slot, { id: 'c', kind: 'chamfer', target: 'ext', edges: ['ext.side0|ext.top'], distance: 1 }])).outputs[0];
  assert.equal(checkBrep(slotChamfered.brep, { strict: true }).valid, true);
  assert.ok(watertight(slotChamfered.brep));

  // 2. Extruded cylinder vertical seam + filleted cylinder torus tangent boundaries
  const cyl = [
    { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 },
    { id: 'ext', kind: 'extrude', sketch: 'sk', height: 10 },
  ];
  const cylOut = evaluateCadPart(doc(cyl)).outputs[0];
  const cylSeam = cylOut.brep.edges.find(e => e.name.startsWith('ext.side0#1|ext.side0#2'));
  assert.ok(cylSeam);
  assertPartTangent(cyl, 'ext', [cylSeam.name]);

  const cylFilleted = [...cyl, { id: 'g', kind: 'fillet', target: 'ext', edges: ['ext.side0#1|ext.top'], radius: 2 }];
  const cylFOut = evaluateCadPart(doc(cylFilleted)).outputs[0];
  for (const tan of cylFOut.brep.edges.filter(e => e.name.includes('g.face'))) {
    assertPartTangent(cylFilleted, 'g', [tan.name]);
  }
  // Sharp bottom rim on the filleted cylinder chamfers cleanly
  const cylBottom = evaluateCadPart(doc([...cylFilleted, { id: 'c', kind: 'chamfer', target: 'g', edges: ['ext.bottom|ext.side0#1'], distance: 1 }])).outputs[0];
  assert.equal(checkBrep(cylBottom.brep, { strict: true }).valid, true);
  assert.ok(watertight(cylBottom.brep));

  // 3. Filleted box tangent boundaries + sharp opposite box edge
  const boxFilleted = [
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 10] },
    { id: 'ext', kind: 'extrude', sketch: 'sk', height: 10 },
    { id: 'g', kind: 'fillet', target: 'ext', edges: ['ext.side0|ext.top'], radius: 2 },
  ];
  const boxFOut = evaluateCadPart(doc(boxFilleted)).outputs[0];
  for (const tan of boxFOut.brep.edges.filter(e => e.name.includes('g.face') && (e.name.includes('side0') || e.name.includes('top')))) {
    assertPartTangent(boxFilleted, 'g', [tan.name]);
  }
  const boxSharp = evaluateCadPart(doc([...boxFilleted, { id: 'c', kind: 'chamfer', target: 'g', edges: ['ext.side2|ext.top'], distance: 1 }])).outputs[0];
  assert.equal(checkBrep(boxSharp.brep, { strict: true }).valid, true);
  assert.ok(watertight(boxSharp.brep));

  // 4. Transverse crossing pipes: unequal radii chamfer cleanly; equal-radius grazing saddle refuses with TANGENT_FACES (same as fillet)
  const yz = { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] };
  const uneqTee = [
    { id: 'as', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10, plane: yz },
    { id: 'a', kind: 'extrude', sketch: 'as', height: 60 },
    { id: 'bs', kind: 'sketch', profile: 'circle', center: [30, 0], radius: 5 },
    { id: 'b', kind: 'extrude', sketch: 'bs', height: 25 },
    { id: 'u', kind: 'union', target: 'a', tool: 'b' },
  ];
  const uneqJunc = evaluateCadPart(doc(uneqTee)).outputs[0].brep.edges.find(e => /a\.side0/.test(e.name) && /b\.side0/.test(e.name));
  assert.ok(uneqJunc);
  const uneqChamfer = evaluateCadPart(doc([...uneqTee, { id: 'c', kind: 'chamfer', target: 'u', edges: [uneqJunc.name], distance: 1 }])).outputs[0];
  assert.equal(checkBrep(uneqChamfer.brep, { strict: true }).valid, true);
  assert.ok(watertight(uneqChamfer.brep));

  const eqTee = [
    { id: 'as', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10, plane: yz },
    { id: 'a', kind: 'extrude', sketch: 'as', height: 60 },
    { id: 'bs', kind: 'sketch', profile: 'circle', center: [30, 0], radius: 10 },
    { id: 'b', kind: 'extrude', sketch: 'bs', height: 25 },
    { id: 'u', kind: 'union', target: 'a', tool: 'b' },
  ];
  const eqJunc = evaluateCadPart(doc(eqTee)).outputs[0].brep.edges.find(e => /a\.side0/.test(e.name) && /b\.side0/.test(e.name));
  assert.ok(eqJunc);
  assert.throws(
    () => evaluateCadPart(doc([...eqTee, { id: 'c', kind: 'chamfer', target: 'u', edges: [eqJunc.name], distance: 1 }])),
    e => e instanceof CadPartError && e.code === 'TANGENT_FACES',
  );

  // 5. Fluent part().chamfer API on sharp box edges remains intact
  const built = part().box({ w: 20, d: 10, h: 5 }).chamfer(b => b.edges().along('z'), { distance: 1 });
  assert.ok(near(built.mass({ density: 1 }).volume, 1000 - 4 * 0.5 * 5, 1e-9));
});
