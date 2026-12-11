import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CadPartError,
  brepMassProperties,
  checkBrep,
  checkOutput,
  evaluateCadPart,
  exportStep,
  importStep,
  massPropertiesOf,
  tessellateBrep,
} from '../dist/index.js';
import { finishBrepEdges } from '../dist/blend/edge-finish.js';
import { setRingStations } from '../dist/blend/rolling-ball.js';

const doc = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
const out = features => evaluateCadPart(doc(features)).outputs.at(-1);
const yz = Object.freeze({ origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] });
const xz = Object.freeze({ origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] });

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

test('general curved-face chamfer matches closed-form coaxial chamfers to < 1e-6 relative volume', () => {
  const plate = [
    { id: 'as', kind: 'sketch', profile: 'rectangle', min: [-30, -30], max: [30, 30] },
    { id: 'a', kind: 'extrude', sketch: 'as', height: 10 },
  ];
  const boss = [
    ...plate,
    { id: 'bs', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 8 },
    { id: 'b', kind: 'extrude', sketch: 'bs', height: 15, from: 10 },
    { id: 'u', kind: 'union', target: 'a', tool: 'b' },
  ];
  const hole = [...plate, { id: 'h', kind: 'hole', target: 'a', center: [0, 0], radius: 8 }];
  const cone = [
    { id: 's', kind: 'sketch', profile: 'polygon', points: [[0, 0], [10, 0], [10, 10], [4, 16], [0, 16]], plane: xz },
    { id: 'r', kind: 'revolve', sketch: 's', axis: { origin: [0, 0], direction: 'y' } },
  ];
  for (const [label, body, rA, rB] of [
    ['boss foot', boss, /a\.top/, /b\.side0/],
    ['hole rim', hole, /a\.top/, /h\.side0/],
    ['cone rim', cone, /side1#1/, /side2#1/],
  ]) {
    const o0 = out(body);
    const edge = o0.brep.edges.find(e => rA.test(e.name) && rB.test(e.name)).name;
    const exact = out([...body, { id: 'c', kind: 'chamfer', target: o0.id, edges: [edge], distance: 1.5 }]);
    const reports = [];
    const general = finishBrepEdges(o0.brep, [edge], 1.5, 'chamfer', 'c', { general: true, reports });
    assert.equal(checkBrep(general, { strict: true }).valid, true, label);
    const v0 = massPropertiesOf(o0).volume;
    const ve = massPropertiesOf(exact).volume - v0;
    const vg = brepMassProperties(general, 1).volume - v0;
    assert.ok(Math.abs(vg / ve - 1) < 1e-6, `${label}: general ${vg} vs exact ${ve} (rel=${vg / ve - 1})`);
    assert.equal(reports.length, 1);
    assert.ok(reports[0].contact <= 2.5e-7 && reports[0].ball < 1e-8 && reports[0].section < 1e-6, JSON.stringify(reports[0]));
  }
});

test('general curved-face chamfer: 90° and 60° crossing cylinder×cylinder saddles (symmetric, asymmetric, flip, angle, STEP round-trip)', () => {
  const tee90 = [
    { id: 'as', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10, plane: yz },
    { id: 'a', kind: 'extrude', sketch: 'as', height: 60 },
    { id: 'bs', kind: 'sketch', profile: 'circle', center: [30, 0], radius: 5 },
    { id: 'b', kind: 'extrude', sketch: 'bs', height: 25 },
    { id: 'u', kind: 'union', target: 'a', tool: 'b' },
  ];
  const t0 = out(tee90);
  const edge90 = t0.brep.edges.find(e => /a\.side0/.test(e.name) && /b\.side0/.test(e.name)).name;
  const v0 = massPropertiesOf(t0).volume;

  const sym1 = out([...tee90, { id: 'c', kind: 'chamfer', target: 'u', edges: [edge90], distance: 1 }]);
  const sym2 = out([...tee90, { id: 'c', kind: 'chamfer', target: 'u', edges: [edge90], distance: 2 }]);
  const asym = out([...tee90, { id: 'c', kind: 'chamfer', target: 'u', edges: [edge90], distance: 1, distance2: 2 }]);
  const flipped = out([...tee90, { id: 'c', kind: 'chamfer', target: 'u', edges: [edge90], distance: 1, distance2: 2, flip: true }]);
  const angled = out([...tee90, { id: 'c', kind: 'chamfer', target: 'u', edges: [edge90], distance: 1, angle: 30 }]);

  for (const [label, res] of [['sym1', sym1], ['sym2', sym2], ['asym', asym], ['flipped', flipped], ['angled', angled]]) {
    assert.equal(checkOutput(res).valid, true, label);
    assert.equal(checkBrep(res.brep, { strict: true }).valid, true, label);
    assert.ok(watertight(res.brep), `${label}: watertight`);
    assert.ok(massPropertiesOf(res).volume > v0, `${label}: concave chamfer adds material`);
  }
  const dv1 = massPropertiesOf(sym1).volume - v0;
  const dv2 = massPropertiesOf(sym2).volume - v0;
  assert.ok(dv2 > 3 * dv1, `monotone growth: d=2 (${dv2}) > 3 × d=1 (${dv1})`);
  assert.ok(Math.abs(massPropertiesOf(asym).volume - massPropertiesOf(flipped).volume) > 0.1, 'flip swaps asymmetric legs');

  // Finer loft convergence check on sym1
  const [rep] = sym1.fillet;
  setRingStations(2 * rep.stations);
  try {
    const fine = massPropertiesOf(out([...tee90, { id: 'c', kind: 'chamfer', target: 'u', edges: [edge90], distance: 1 }])).volume - v0;
    assert.ok(Math.abs(fine / dv1 - 1) < 1e-6, `convergence: ${dv1} vs ${fine}`);
  } finally {
    setRingStations(null);
  }

  // STEP round-trip
  const step = exportStep(sym1.brep);
  const reimported = importStep(step);
  assert.equal(checkBrep(reimported, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(reimported, 1).volume - massPropertiesOf(sym1).volume) < 1e-3);

  // 60° tilted cylinder branch
  const tilt60 = { origin: [30, 0, 0], normal: [0.5, 0, Math.sqrt(3) / 2], xAxis: [0, 1, 0] };
  const tee60 = [
    { id: 'as', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10, plane: yz },
    { id: 'a', kind: 'extrude', sketch: 'as', height: 60 },
    { id: 'bs', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 4, plane: tilt60 },
    { id: 'b', kind: 'extrude', sketch: 'bs', height: 25 },
    { id: 'u', kind: 'union', target: 'a', tool: 'b' },
  ];
  const t60 = out(tee60);
  const e60 = t60.brep.edges.find(e => /a\.side0/.test(e.name) && /b\.side0/.test(e.name)).name;
  const c60 = out([...tee60, { id: 'c', kind: 'chamfer', target: 'u', edges: [e60], distance: 1 }]);
  assert.equal(checkBrep(c60.brep, { strict: true }).valid, true);
  assert.ok(watertight(c60.brep));
  assert.ok(massPropertiesOf(c60).volume > massPropertiesOf(t60).volume);
});

test('general curved-face chamfer: convex transverse cylinder hole, oblique plane×cylinder ellipse, non-coaxial cylinder×sphere, and open oblique groove', () => {
  // 1. Convex transverse cylindrical bore through cylinder
  const crossHole = [
    { id: 'as', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12, plane: yz },
    { id: 'a', kind: 'extrude', sketch: 'as', height: 60 },
    { id: 'bs', kind: 'sketch', profile: 'circle', center: [30, 0], radius: 5 },
    { id: 'b', kind: 'extrude', sketch: 'bs', height: 40, from: -20 },
    { id: 'u', kind: 'difference', target: 'a', tool: 'b' },
  ];
  const ch0 = out(crossHole);
  const chEdge = ch0.brep.edges.find(e => /a\.side0/.test(e.name) && /b\.side0/.test(e.name)).name;
  const chRes = out([...crossHole, { id: 'c', kind: 'chamfer', target: 'u', edges: [chEdge], distance: 1 }]);
  assert.equal(checkBrep(chRes.brep, { strict: true }).valid, true);
  assert.ok(watertight(chRes.brep));
  assert.ok(massPropertiesOf(chRes).volume < massPropertiesOf(ch0).volume);

  // 2. Oblique plane × cylinder closed elliptical rim (symmetric & asymmetric)
  const oblPlane = { origin: [0, 0, 20], normal: [Math.sin(0.35), 0, Math.cos(0.35)], xAxis: [Math.cos(0.35), 0, -Math.sin(0.35)] };
  const oblCut = [
    { id: 'as', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 },
    { id: 'a', kind: 'extrude', sketch: 'as', height: 40 },
    { id: 'bs', kind: 'sketch', profile: 'rectangle', min: [-25, -25], max: [25, 25], plane: oblPlane },
    { id: 'b', kind: 'extrude', sketch: 'bs', height: 30 },
    { id: 'u', kind: 'difference', target: 'a', tool: 'b' },
  ];
  const ob0 = out(oblCut);
  const obEdge = ob0.brep.edges.find(e => /a\.side0/.test(e.name) && /b\.bottom/.test(e.name)).name;
  const obSym = out([...oblCut, { id: 'c', kind: 'chamfer', target: 'u', edges: [obEdge], distance: 1.5 }]);
  const obAsym = out([...oblCut, { id: 'c', kind: 'chamfer', target: 'u', edges: [obEdge], distance: 1, distance2: 2 }]);
  for (const res of [obSym, obAsym]) {
    assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
    assert.ok(watertight(res.brep));
    assert.ok(massPropertiesOf(res).volume < massPropertiesOf(ob0).volume);
  }

  // 3. Non-coaxial cylinder × sphere (both concave union & convex difference)
  const sphereSegments = [{ kind: 'arc', start: [0, -12], center: [0, 0], direction: 'ccw' }, { kind: 'line', start: [0, 12] }];
  for (const [op, h, from, expectSign] of [['union', 22, 0, 1], ['difference', 30, -15, -1]]) {
    const body = [
      { id: 'ss', kind: 'sketch', profile: 'loop', segments: sphereSegments },
      { id: 's', kind: 'revolve', sketch: 'ss', axis: { origin: [0, 0], direction: 'y' } },
      { id: 'cs', kind: 'sketch', profile: 'circle', center: [3, 0], radius: 5 },
      { id: 'c0', kind: 'extrude', sketch: 'cs', height: h, from },
      { id: 'u', kind: op, target: 's', tool: 'c0' },
    ];
    const b0 = out(body);
    const e0 = b0.brep.edges.find(e => /s\.side0/.test(e.name) && /c0\.side0/.test(e.name)).name;
    const res = out([...body, { id: 'c', kind: 'chamfer', target: 'u', edges: [e0], distance: 1 }]);
    assert.equal(checkBrep(res.brep, { strict: true }).valid, true, `cyl×sphere ${op}`);
    assert.ok(watertight(res.brep), `cyl×sphere ${op} watertight`);
    const dv = massPropertiesOf(res).volume - massPropertiesOf(b0).volume;
    assert.ok(dv * expectSign > 0, `cyl×sphere ${op}: dv=${dv}`);
  }

  // 4. Open curved chain (oblique cylindrical groove on plate, ending at planar walls)
  const tilt10 = { origin: [0, 0, 10], normal: [Math.cos(10 * Math.PI / 180), 0, Math.sin(10 * Math.PI / 180)], xAxis: [0, 1, 0] };
  const oblGroove = [
    { id: 'ps', kind: 'sketch', profile: 'rectangle', min: [8, -20], max: [32, 20] },
    { id: 'p', kind: 'extrude', sketch: 'ps', height: 10 },
    { id: 'rs', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 6, plane: tilt10 },
    { id: 'r', kind: 'extrude', sketch: 'rs', height: 50, from: -10 },
    { id: 'u', kind: 'difference', target: 'p', tool: 'r' },
  ];
  const gr0 = out(oblGroove);
  const grEdge = gr0.brep.edges.find(e => /p\.top/.test(e.name) && /r\.side0/.test(e.name)).name;
  const grRes = out([...oblGroove, { id: 'c', kind: 'chamfer', target: 'u', edges: [grEdge], distance: 1 }]);
  assert.equal(checkBrep(grRes.brep, { strict: true }).valid, true);
  assert.ok(watertight(grRes.brep));
  assert.ok(massPropertiesOf(grRes).volume < massPropertiesOf(gr0).volume);
});

test('general curved-face chamfer refusals: oversized leg leaves face and excessive bevel angle refused cleanly', () => {
  const shortTee = [
    { id: 'as', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10, plane: yz },
    { id: 'a', kind: 'extrude', sketch: 'as', height: 60 },
    { id: 'bs', kind: 'sketch', profile: 'circle', center: [30, 0], radius: 5 },
    { id: 'b', kind: 'extrude', sketch: 'bs', height: 11.5 },
    { id: 'u', kind: 'union', target: 'a', tool: 'b' },
  ];
  const edge = out(shortTee).brep.edges.find(e => /a\.side0/.test(e.name) && /b\.side0/.test(e.name)).name;
  assert.throws(
    () => out([...shortTee, { id: 'c', kind: 'chamfer', target: 'u', edges: [edge], distance: 3 }]),
    e => e instanceof CadPartError && e.code === 'CONTACT_LEAVES_FACE',
  );
  const tallTee = [
    { id: 'as', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10, plane: yz },
    { id: 'a', kind: 'extrude', sketch: 'as', height: 60 },
    { id: 'bs', kind: 'sketch', profile: 'circle', center: [30, 0], radius: 5 },
    { id: 'b', kind: 'extrude', sketch: 'bs', height: 25 },
    { id: 'u', kind: 'union', target: 'a', tool: 'b' },
  ];
  const tallEdge = out(tallTee).brep.edges.find(e => /a\.side0/.test(e.name) && /b\.side0/.test(e.name)).name;
  assert.throws(
    () => out([...tallTee, { id: 'c', kind: 'chamfer', target: 'u', edges: [tallEdge], distance: 0.5, angle: 75 }]),
    e => e instanceof CadPartError && e.code === 'CHAMFER_ANGLE_EXCEEDS_CORNER',
  );
});
