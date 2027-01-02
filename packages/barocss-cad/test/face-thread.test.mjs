import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, outputOf, massPropertiesOf, checkOutput, reevaluate, saveCadPart, loadCadPart, CadPartError, evaluateSurface, checkBrep, projectBrepHiddenLines } from '../dist/index.js';
import { tessellateBrepWithEdgeParameters } from '../dist/brep/brep-tessellate.js';

// A modelled thread cut on an existing cylindrical face. Expectations from the inputs: the thread's section per
// length is the kernel's own threaded rod's (the `thread` feature, built apart), itself within 5e-4 of the ISO 68-1
// basic profile's area; a shaft is cut to a core of d/2 − 0.8·P, a hole filled and tapped.
const doc = (features, parameters = {}) => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters, features });
const out = (features, id, parameters) => outputOf(evaluateCadPart(doc(features, parameters)), id);
const volume = (features, id, parameters) => massPropertiesOf(out(features, id, parameters)).volume;
const near = (a, b, what) => assert.ok(Math.abs(a - b) <= 1e-7 * Math.max(1, Math.abs(b)), `${what}: ${a} vs ${b}`);
const refused = (features, code, pattern) => assert.throws(() => evaluateCadPart(doc(features)), e => e instanceof CadPartError && (e.details?.category ?? e.code) === code && pattern.test(e.message), String(pattern));
/** The kernel's own rod: its section area (volume per length). */
const rodArea = (d, P) => volume([{ id: 'r', kind: 'thread', diameter: d, pitch: P, seat: 10, length: 10, form: 'helical' }], 'r') / 10;
/** A modelled nut's thread section (its profile 0.04 mm clear of a bolt's): the hex prism less the nut, per height. */
const nutArea = (d, P, s = 2 * d, h = 5) => (Math.sqrt(3) / 2 * s * s * h - volume([{ id: 'n', kind: 'thread', diameter: d, pitch: P, seat: 0, hex: { across: s, height: h, internal: true }, form: 'helical' }], 'n')) / h;
/** The ISO 68-1 basic profile's section area, by quadrature over a turn. */
function isoArea(d, P) {
  const H = Math.sqrt(3) / 2 * P, rMaj = d / 2, rMin = rMaj - 5 * H / 8, N = 100000;
  let sum = 0;
  for (let i = 0; i < N; i++) { let u = (i + 0.5) / N; if (u > 0.5) u -= 1; const a = Math.abs(u); const r = a <= 1 / 16 ? rMaj : a <= 1 / 16 + 0.3125 ? rMaj - (rMaj - rMin) * (a - 1 / 16) / 0.3125 : rMin; sum += r * r; }
  return Math.PI * sum / N;
}
const valid = (o) => { const c = checkOutput(o); assert.equal(c.valid, true, JSON.stringify(c.issues)); assert.equal(c.counts.bodies, 1); };
const shaft = (r = 3, h = 30) => [{ id: 'c', kind: 'sketch', profile: 'circle', center: [0, 0], radius: r }, { id: 'sh', kind: 'extrude', sketch: 'c', height: h }];
const plate = [{ id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 30] }, { id: 'p', kind: 'extrude', sketch: 's', height: 10 }];
const hole = (extra = {}) => ({ id: 'h', kind: 'hole', target: 'p', center: [15, 15], radius: 2.5, ...extra });

test('face thread: the rod\'s section is the ISO basic profile\'s', () => {
  for (const [d, P] of [[6, 1], [8, 1.25]]) assert.ok(Math.abs(rodArea(d, P) / isoArea(d, P) - 1) < 5e-4, `M${d}×${P}`);
});

test('face thread: a shaft threaded from its flat free end, with a relief groove where the thread stops inside the face', () => {
  const A = rodArea(6, 1), core = 3 - 0.8;
  const top12 = out([...shaft(), { id: 'th', kind: 'face-thread', target: 'sh', face: 'sh.side0', pitch: 1, length: 12 }], 'th'); valid(top12);
  // The neck over 12 mm, the thread over 11 (one pitch short of z 18: the relief), joined to the core.
  near(massPropertiesOf(top12).volume, Math.PI * 9 * 30 - Math.PI * (9 - core * core) * 12 + (A - Math.PI * core * core) * 11, 'top 12');
  assert.ok(top12.brep.faces.some(f => /^th\.thread#/.test(f.name)), 'the thread\'s faces are named');
  // The whole face: both ends flat and free, so the shaft is the thread, end to end.
  const whole = out([...shaft(), { id: 'th', kind: 'face-thread', target: 'sh', face: 'sh.side0', pitch: 1 }], 'th'); valid(whole);
  near(massPropertiesOf(whole).volume, A * 30, 'whole');
  // From the other end, with a 2 mm relief.
  near(volume([...shaft(), { id: 'th', kind: 'face-thread', target: 'sh', face: 'sh.side0', pitch: 1, length: 10, end: '-', relief: 2 }], 'th'),
    Math.PI * 9 * 30 - Math.PI * (9 - core * core) * 10 + (A - Math.PI * core * core) * 8, 'bottom 10, relief 2');
});

test('face thread: a stepped shaft keeps a relief at its shoulder; no relief there is refused', () => {
  const stepped = [...shaft(3, 20), { id: 'c2', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5 }, { id: 'hd', kind: 'extrude', sketch: 'c2', height: 10, from: 19 }, { id: 'u', kind: 'union', target: 'sh', tool: 'hd' }];
  const before = volume(stepped, 'u'), A = rodArea(6, 1), core = 2.2;
  const o = out([...stepped, { id: 'th', kind: 'face-thread', target: 'u', face: 'sh.side0', pitch: 1, end: '-' }], 'th'); valid(o);
  // The face runs z 0..19 (the head covers the rest); free at z 0, a shoulder at z 19.
  near(massPropertiesOf(o).volume, before - Math.PI * (9 - core * core) * 19 + (A - Math.PI * core * core) * 18, 'stepped');
  refused([...stepped, { id: 'th', kind: 'face-thread', target: 'u', face: 'sh.side0', pitch: 1, end: '-', relief: 0 }], 'CAPABILITY', /\[FACE_THREAD_RELIEF\]/);
});

test('face thread: a tapped hole, through and blind, 0.04 mm clear of a bolt like a modelled nut', () => {
  const A = nutArea(6, 1), plateHole = volume([...plate, hole()], 'h');
  const through = out([...plate, hole(), { id: 'th', kind: 'face-thread', target: 'h', face: 'h.side0', pitch: 1, diameter: 6 }], 'th'); valid(through);
  near(massPropertiesOf(through).volume, 9000 - A * 10, 'through');
  near(9000 - Math.PI * 6.25 * 10, plateHole, 'the tap drill hole');
  // Blind 8 deep, threaded 6 from the top: the 2 mm below keep the drill's 5 mm.
  near(volume([...plate, hole({ depth: 8 }), { id: 'th', kind: 'face-thread', target: 'h', face: 'h.side0', pitch: 1, diameter: 6, length: 6 }], 'th'), 9000 - Math.PI * 6.25 * 2 - A * 6, 'blind 6');
  near(volume([...plate, hole({ depth: 8 }), { id: 'th', kind: 'face-thread', target: 'h', face: 'h.side0', pitch: 1, diameter: 6 }], 'th'), 9000 - A * 8, 'blind, to the bottom');
  // No clearance: the bolt's own basic profile; more: the profile pushed out by it (the nut's builder, at 0.04).
  near(volume([...plate, hole(), { id: 'th', kind: 'face-thread', target: 'h', face: 'h.side0', pitch: 1, diameter: 6, clearance: 0 }], 'th'), 9000 - rodArea(6, 1) * 10, 'no clearance');
  assert.ok(A > rodArea(6, 1), 'the clearance takes more of the wall');
});

test('face thread: narrow blind-hole termination keeps a closed q12 mesh and projects from five views', () => {
  const body = out([...plate, hole({ depth: 8 }), { id: 'th', kind: 'face-thread', target: 'h', face: 'h.side0', pitch: 1, diameter: 6, length: 6 }], 'th');
  const brep = body.brep, before = JSON.stringify(brep), options = { segmentsPerQuarter: 12 };
  assert.equal(checkBrep(brep, { strict: true }).valid, true);
  near(massPropertiesOf(body).volume, 9000 - Math.PI * 6.25 * 2 - nutArea(6, 1) * 6, 'native blind thread');
  const { mesh, edgeParameters } = tessellateBrepWithEdgeParameters(brep, options);
  const plug = brep.faces.find(face => face.name === 'th.plug.bottom');
  const trim = mesh.faces.find(face => face.faceId === plug.id);
  assert.equal(trim.kind, 'planar');
  assert.ok(trim.indexCount > 0);
  const originalEdges = new Set(brep.loops.find(loop => loop.id === plug.loops[0]).coedges
    .map(id => brep.coedges.find(coedge => coedge.id === id).edge));
  assert.equal(originalEdges.size, 6);
  const stations = brep.edges.filter(edge => originalEdges.has(edge.id)).reduce((count, edge) => count + edgeParameters.get(edge).length - 1, 0);
  assert.equal(trim.vertexCount, stations);
  assert.ok(stations > 29, 'the original crossing chords need additional native samples');

  const uses = new Map();
  const point = index => mesh.positions.subarray(3 * index, 3 * index + 3).join(',');
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const a = point(mesh.indices[i]), b = point(mesh.indices[i + 1]), c = point(mesh.indices[i + 2]);
    for (const [from, to] of [[a, b], [b, c], [c, a]]) {
      const key = from < to ? from + '|' + to : to + '|' + from;
      const entry = uses.get(key) ?? { count: 0, orientation: 0 };
      entry.count++;
      entry.orientation += from < to ? 1 : -1;
      uses.set(key, entry);
    }
  }
  assert.ok([...uses.values()].every(({ count, orientation }) => count === 2 && orientation === 0));

  for (const [toward, up] of [
    [[275, -420, 235], [0, 0, 1]], [[0, 0, 1], [0, 1, 0]], [[0, -1, 0], [0, 0, 1]],
    [[1, 0, 0], [0, 0, 1]], [[1, -1, 1], [0, 0, 1]],
  ]) {
    const view = projectBrepHiddenLines([brep], { toward, up }, options);
    assert.ok(view.edges.some(edge => edge.pieces.some(piece => piece.visible && piece.ink !== false)));
  }
  assert.equal(JSON.stringify(brep), before);
});

test('face thread: any axis — a shaft along X', () => {
  const xs = [{ id: 'c', kind: 'sketch', profile: 'circle', plane: { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] }, center: [0, 0], radius: 4 }, { id: 'sh', kind: 'extrude', sketch: 'c', height: 25 }];
  const A = rodArea(8, 1.25), core = 4 - 0.8 * 1.25;
  const o = out([...xs, { id: 'th', kind: 'face-thread', target: 'sh', face: 'sh.side0', pitch: 1.25, length: 10 }], 'th'); valid(o);
  near(massPropertiesOf(o).volume, Math.PI * 16 * 25 - Math.PI * (16 - core * core) * 10 + (A - Math.PI * core * core) * 8.75, 'along X');
  const xsAll = o.brep.vertices.map(v => v.point[0]); assert.ok(Math.min(...xsAll) >= -1e-9 && Math.max(...xsAll) <= 25 + 1e-9, 'stays on the shaft');
});

/** A thread face's rise per turn, signed: + for a right hand (z grows turning counter-clockwise about +Z), − for a left. */
function risePerTurn(o, cx = 0, cy = 0) {
  const f = o.brep.faces.find(x => /\.thread#/.test(x.name)), p1 = evaluateSurface(f.surface, 0.4, 0.5), p2 = evaluateSurface(f.surface, 0.45, 0.5), t = p => Math.atan2(p[1] - cy, p[0] - cx);
  let dt = t(p2) - t(p1); if (dt > Math.PI) dt -= 2 * Math.PI; if (dt < -Math.PI) dt += 2 * Math.PI;
  return (p2[2] - p1[2]) / dt * 2 * Math.PI;
}

test('face thread: a left hand is the right hand mirrored — the same volume, the helix turning the other way', () => {
  for (const [label, base, extra] of [['shaft', shaft(), { target: 'sh', face: 'sh.side0', length: 12 }], ['hole', [...plate, hole()], { target: 'h', face: 'h.side0', diameter: 6 }]]) {
    const [right, left] = ['right', 'left'].map(hand => out([...base, { id: 'th', kind: 'face-thread', pitch: 1, ...extra, ...(hand === 'left' ? { hand } : {}) }], 'th'));
    valid(right); valid(left);
    near(massPropertiesOf(left).volume, massPropertiesOf(right).volume, `${label}: volume`);
    const c = label === 'hole' ? [15, 15] : [0, 0], r = risePerTurn(right, ...c), l = risePerTurn(left, ...c);
    assert.ok(r > 0.95 && r < 1.05, `${label}: right hand rises a pitch a turn (${r})`); assert.ok(l < -0.95 && l > -1.05, `${label}: left hand falls a pitch a turn (${l})`);
  }
  refused([...shaft(), { id: 'th', kind: 'face-thread', target: 'sh', face: 'sh.side0', pitch: 1, hand: 'up' }], 'INPUT', /hand must be right or left/);
});

test('face thread: follows an upstream edit, and survives save and open', () => {
  const features = [...shaft(3, { parameter: 'L' }), { id: 'th', kind: 'face-thread', target: 'sh', face: 'sh.side0', pitch: 1, length: 12 }];
  const snap = evaluateCadPart(doc(features, { L: 30 })), longer = reevaluate(snap, { parameters: { L: 40 } }), A = rodArea(6, 1), core = 2.2;
  near(massPropertiesOf(outputOf(longer, 'th')).volume, Math.PI * 9 * 40 - Math.PI * (9 - core * core) * 12 + (A - Math.PI * core * core) * 11, 'a 40 mm shaft');
  const reopened = loadCadPart(saveCadPart(snap));
  assert.deepEqual(reopened.document, snap.document); assert.equal(massPropertiesOf(outputOf(reopened, 'th')).volume, massPropertiesOf(outputOf(snap, 'th')).volume);
});

test('face thread: refused with the reason', () => {
  const on = (extra, base = [...plate, hole()], target = 'h') => [...base, { id: 'th', kind: 'face-thread', target, face: 'h.side0', pitch: 1, ...extra }];
  refused(on({}), 'INPUT', /needs its nominal diameter/);
  refused(on({ diameter: 5 }), 'PARAMETER', /\[FACE_THREAD_SIZE\] an M5 thread is no wider/);
  refused(on({ diameter: 6, length: 11 }), 'PARAMETER', /\[FACE_THREAD_SIZE\] .* longer than the face/);
  refused(on({ diameter: 6, face: 'p.top' }), 'CAPABILITY', /\[FACE_THREAD_FACE\] p\.top is not a cylindrical face/);
  refused(on({ diameter: 6, face: 'h.side0#1' }), 'CAPABILITY', /\[FACE_THREAD_FACE\] .*not a whole round face/);
  refused(on({ diameter: 6, face: 'nope' }), 'REFERENCE', /no face nope/);
  // A hole 1 mm from the plate's edge: the wall cannot hold an M6.
  refused([...plate, { id: 'h', kind: 'hole', target: 'p', center: [3.5, 15], radius: 2.5 }, { id: 'th', kind: 'face-thread', target: 'h', face: 'h.side0', pitch: 1, diameter: 6 }], 'GEOMETRY', /\[FACE_THREAD_NOT_CLEAR\] the wall round h\.side0/);
  const sh = (extra) => [...shaft(), { id: 'th', kind: 'face-thread', target: 'sh', face: 'sh.side0', pitch: 1, ...extra }];
  refused(sh({ diameter: 8 }), 'PARAMETER', /\[FACE_THREAD_SIZE\] a thread on a 6 mm shaft is M6, not M8/);
  refused(sh({ pitch: 4 }), 'PARAMETER', /\[FACE_THREAD_SIZE\] a 4 mm pitch is too coarse/);
  refused(sh({ end: 'x' }), 'INPUT', /end must be/);
  // External shaft clearance shrinks the thread flanks inward (valid for 3D-printable fits); out-of-range still refused:
  const shCleared = outputOf(evaluateCadPart(doc(sh({ clearance: 0.04 }))), 'th');
  assert.equal(checkBrep(shCleared.brep, { strict: true }).valid, true);
  assert.ok(massPropertiesOf(shCleared).volume < volume(sh({}), 'th'), 'shaft clearance shrinks thread volume');
  refused(sh({ clearance: 0.25 }), 'INPUT', /clearance must be at least 0 and below a quarter of the pitch/);
  refused(on({ diameter: 6, clearance: 0.25 }), 'INPUT', /clearance must be at least 0 and below a quarter of the pitch/);
  // A key joined to the shaft where the thread goes: the face is no longer whole round.
  const keyed = [...shaft(), { id: 'ks', kind: 'sketch', profile: 'rectangle', min: [-1, 2.5], max: [1, 4] }, { id: 'ke', kind: 'extrude', sketch: 'ks', height: 8, from: 20 }, { id: 'u', kind: 'union', target: 'sh', tool: 'ke' }, { id: 'th', kind: 'face-thread', target: 'u', face: 'sh.side0', pitch: 1, length: 12 }];
  refused(keyed, 'CAPABILITY', /\[FACE_THREAD_FACE\] sh\.side0 is not a whole round face/);
});

test('face thread: hollow tubes & eccentric-bore shafts preserve inner bore with exact volume conservation (#6498)', () => {
  // 1. Thick-walled hollow tube (R=18, r_bore=8, H=20, pitch=1.5, length=12) vs solid shaft of identical outer dimensions
  const solidFeatures = [
    ...shaft(18, 20),
    { id: 'th', kind: 'face-thread', target: 'sh', face: 'sh.side0', pitch: 1.5, length: 12 },
  ];
  const hollowFeatures = [
    ...shaft(18, 20),
    { id: 'bore', kind: 'hole', target: 'sh', face: 'sh.top', center: [0, 0], radius: 8 },
    { id: 'th', kind: 'face-thread', target: 'bore', face: 'sh.side0', pitch: 1.5, length: 12 },
  ];
  const solidOut = outputOf(evaluateCadPart(doc(solidFeatures)), 'th');
  const hollowOut = outputOf(evaluateCadPart(doc(hollowFeatures)), 'th');
  assert.equal(checkBrep(hollowOut.brep, { strict: true }).valid, true);
  assert.equal(hollowOut.brep.bodies.length, 1);

  const vSolid = massPropertiesOf(solidOut).volume;
  const vHollow = massPropertiesOf(hollowOut).volume;
  const expectedBoreVol = Math.PI * 8 * 8 * 20;
  near(vSolid - vHollow, expectedBoreVol, 'hollow external thread preserves exact pi*r^2*H bore volume');

  // Verify inward-oriented inner cylindrical bore face (`out === -1` via analytic/sense) survives intact
  const boreCyls = hollowOut.brep.faces.filter(f => f.analytic?.kind === 'cylinder' && Math.abs(f.analytic.radius - 8) < 1e-6);
  assert.ok(boreCyls.length >= 1, 'expected surviving r=8 cylindrical bore face');
  for (const bf of boreCyls) {
    const outSign = (bf.analytic.outward ? 1 : -1) * (bf.sense === 'reversed' ? -1 : 1);
    assert.equal(outSign, -1, 'inner bore cylinder normal must point radially inward (outSign === -1)');
  }

  // 2. Thin-margin hollow sleeve where naive core < r_bore < rMin (R=6, p=1.75 -> rMin~=4.89, core~=4.45, r_bore=4.70)
  const thinSleeve = [
    ...shaft(6, 24),
    { id: 'bore', kind: 'hole', target: 'sh', face: 'sh.top', center: [0, 0], radius: 4.7 },
    { id: 'th', kind: 'face-thread', target: 'bore', face: 'sh.side0', pitch: 1.75 },
  ];
  const thinSolidRef = [
    ...shaft(6, 24),
    { id: 'th', kind: 'face-thread', target: 'sh', face: 'sh.side0', pitch: 1.75 },
  ];
  const thinOut = outputOf(evaluateCadPart(doc(thinSleeve)), 'th');
  const thinRefOut = outputOf(evaluateCadPart(doc(thinSolidRef)), 'th');
  assert.equal(checkBrep(thinOut.brep, { strict: true }).valid, true);
  near(massPropertiesOf(thinRefOut).volume - massPropertiesOf(thinOut).volume, Math.PI * 4.7 * 4.7 * 24, 'thin-margin hollow sleeve bore conservation');

  // 3. Eccentric parallel inner bore (`center=[2, 0]`, `radius=2.5` -> max reach `4.5 < rMin=4.89` succeeds; `center=[2.5, 0]`, `radius=2.5` -> reach `5.0 > rMin` refuses THREAD_WALL_BREAKTHROUGH)
  const eccOk = outputOf(evaluateCadPart(doc([
    ...shaft(6, 20),
    { id: 'eb', kind: 'hole', target: 'sh', face: 'sh.top', center: [2, 0], radius: 2.5 },
    { id: 'th', kind: 'face-thread', target: 'eb', face: 'sh.side0', pitch: 1.75, length: 12 },
  ])), 'th');
  assert.equal(checkBrep(eccOk.brep, { strict: true }).valid, true);

  refused([
    ...shaft(6, 20),
    { id: 'eb_bad', kind: 'hole', target: 'sh', face: 'sh.top', center: [2.7, 0], radius: 2.5 },
    { id: 'th', kind: 'face-thread', target: 'eb_bad', face: 'sh.side0', pitch: 1.75, length: 12 },
  ], 'GEOMETRY', /\[THREAD_WALL_BREAKTHROUGH\]/);
});

test('face thread: coaxial bands split by face-knurl resolve global startOffset, both ends, cosmetic/modeled, X-axis SE(3), and longest-band refusal (#6684)', () => {
  const knurledZ = (end = '-') => [
    ...shaft(10, 26),
    { id: 'kn', kind: 'face-knurl', target: 'sh', face: 'sh.side0', pattern: 'diamond', mode: 'raised', count: 24, depth: 0.25, length: 10, startOffset: 1, end },
  ];

  // 1. end='-', knurl at Z=[1,11] leaves bands [0,1] (L=1) and [11,26] (L=15).
  // Thread startOffset=13 length=12 lands at exact Z=[13,25] in BOTH cosmetic and modeled modes.
  for (const mode of ['cosmetic', 'modeled']) {
    const o = out([
      ...knurledZ('-'),
      { id: 'th', kind: 'face-thread', target: 'kn', face: 'sh.side0', mode, pitch: 1.5, end: '-', startOffset: 13, length: 12 },
    ], 'th');
    valid(o);
    if (mode === 'cosmetic') {
      assert.ok(Array.isArray(o.cosmeticThreads) && o.cosmeticThreads.length === 1, 'cosmetic: expected 1 cosmetic thread metadata entry');
      const ct = o.cosmeticThreads[0];
      assert.ok(Math.abs(ct.tStart - 13) <= 1e-4 && Math.abs(ct.tEnd - 25) <= 1e-4, `cosmetic end='-' Z span [${ct.tStart}, ${ct.tEnd}] expected [13, 25]`);
      assert.ok(Math.abs(ct.effectiveDepthMM - 12) <= 1e-4, `cosmetic depth ${ct.effectiveDepthMM} expected 12`);
    } else {
      const threadFaces = o.brep.faces.filter(f => /^th\.thread#/.test(f.name));
      assert.ok(threadFaces.length >= 1, 'modeled: expected thread faces on upper band');
      const vById = new Map(o.brep.vertices.map(v => [v.id, v.point]));
      const loopById = new Map(o.brep.loops.map(l => [l.id, l]));
      const coedgeById = new Map(o.brep.coedges.map(c => [c.id, c]));
      const edgeById = new Map(o.brep.edges.map(e => [e.id, e]));
      const zs = [];
      for (const f of threadFaces) {
        for (const lid of f.loops) {
          for (const cid of loopById.get(lid).coedges) {
            for (const vid of edgeById.get(coedgeById.get(cid).edge).vertices) zs.push(vById.get(vid)[2]);
          }
        }
      }
      const zMin = Math.min(...zs), zMax = Math.max(...zs);
      assert.ok(zMin >= 13 - 1e-4 && zMax <= 25 + 1e-4 && zMax - zMin >= 8.5, `modeled end='-' Z span [${zMin}, ${zMax}] expected inside [13, 25]`);
    }
  }

  // 2. Symmetric end='+', knurl at Z=[15,25] leaves bands [0,15] and [25,26]; startOffset=13 len=12 lands at Z=[1,13].
  const topKnurlCos = out([
    ...knurledZ('+'),
    { id: 'th', kind: 'face-thread', target: 'kn', face: 'sh.side0', mode: 'cosmetic', pitch: 1.5, end: '+', startOffset: 13, length: 12 },
  ], 'th');
  valid(topKnurlCos);
  assert.ok(Array.isArray(topKnurlCos.cosmeticThreads) && topKnurlCos.cosmeticThreads.length === 1);
  const topCt = topKnurlCos.cosmeticThreads[0];
  assert.ok(Math.abs(topCt.tStart - 1) <= 1e-4 && Math.abs(topCt.tEnd - 13) <= 1e-4, `end='+' Z span [${topCt.tStart}, ${topCt.tEnd}] expected [1, 13]`);

  // 3. SE(3) X-axis rotated shaft parity
  const xShaft = [
    { id: 'c', kind: 'sketch', profile: 'circle', plane: { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] }, center: [0, 0], radius: 10 },
    { id: 'sh', kind: 'extrude', sketch: 'c', height: 26 },
    { id: 'kn', kind: 'face-knurl', target: 'sh', face: 'sh.side0', pattern: 'diamond', mode: 'raised', count: 24, depth: 0.25, length: 10, startOffset: 1, end: '-' },
    { id: 'th', kind: 'face-thread', target: 'kn', face: 'sh.side0', mode: 'cosmetic', pitch: 1.5, end: '-', startOffset: 13, length: 12 },
  ];
  const xOut = out(xShaft, 'th');
  valid(xOut);
  const zRefVol = volume([...knurledZ('-'), { id: 'th', kind: 'face-thread', target: 'kn', face: 'sh.side0', mode: 'cosmetic', pitch: 1.5, end: '-', startOffset: 13, length: 12 }], 'th');
  near(massPropertiesOf(xOut).volume, zRefVol, 'X-axis rotated knurl+thread volume invariance');

  // 4. startOffset=0 skips 1 mm skirt onto 15 mm band; oversized length=20 refuses citing real longest band (15 mm, not 1 mm)
  const zeroOff = out([...knurledZ('-'), { id: 'th', kind: 'face-thread', target: 'kn', face: 'sh.side0', mode: 'cosmetic', pitch: 1.5, end: '-', startOffset: 0, length: 10 }], 'th');
  valid(zeroOff);
  refused([...knurledZ('-'), { id: 'th', kind: 'face-thread', target: 'kn', face: 'sh.side0', mode: 'cosmetic', pitch: 1.5, end: '-', startOffset: 0, length: 20 }], 'PARAMETER', /\[FACE_THREAD_SIZE\].*longer than the face \(15\)/);
  // Explicit subface #1 evaluates directly without jumping bands (half-cylinder is not whole-round)
  refused([...knurledZ('-'), { id: 'th', kind: 'face-thread', target: 'kn', face: 'sh.side0#1', mode: 'cosmetic', pitch: 1.5, end: '-', startOffset: 0, length: 10 }], 'CAPABILITY', /\[FACE_THREAD_FACE\].*not a whole round face/);

  // 5. Critic P1 regressions: startOffset > 0 MUST NEVER silently teleport across a knurled/split gap,
  // and band overshoot from a valid anchor inside a band must refuse with [FACE_THREAD_SIZE] (not [THREAD_START_OFFSET]).
  const midKnurl40 = [
    ...shaft(10, 40),
    { id: 'kn', kind: 'face-knurl', target: 'sh', face: 'sh.side0', pattern: 'diamond', mode: 'raised', count: 24, depth: 0.25, length: 10, startOffset: 10, end: '-' },
  ]; // bands [0, 10] and [20, 40], knurl [10, 20]
  // B2a: startOffset=12 lands inside knurl [10, 20] -> refuse [THREAD_START_OFFSET] (never teleport to [32, 38])
  refused([...midKnurl40, { id: 'th', kind: 'face-thread', target: 'kn', face: 'sh.side0', mode: 'cosmetic', pitch: 1.5, end: '-', startOffset: 12, length: 6 }], 'PARAMETER', /\[THREAD_START_OFFSET\]/);
  // B2f: want=null (omitted length) with startOffset=12 inside knurl -> refuse [THREAD_START_OFFSET]
  refused([...midKnurl40, { id: 'th', kind: 'face-thread', target: 'kn', face: 'sh.side0', mode: 'cosmetic', pitch: 1.5, end: '-', startOffset: 12 }], 'PARAMETER', /\[THREAD_START_OFFSET\]/);
  // B2b: startOffset=5 inside [0, 10] with length=10 crosses into knurl [10, 20] -> refuse [FACE_THREAD_SIZE] (never teleport to [25, 35])
  refused([...midKnurl40, { id: 'th', kind: 'face-thread', target: 'kn', face: 'sh.side0', mode: 'cosmetic', pitch: 1.5, end: '-', startOffset: 5, length: 10 }], 'PARAMETER', /\[FACE_THREAD_SIZE\]/);
  // B2c: startOffset=2 inside [1, 11] knurl on 26 mm shaft -> refuse [THREAD_START_OFFSET] (never teleport +11 mm to [13, 25])
  refused([...knurledZ('-'), { id: 'th', kind: 'face-thread', target: 'kn', face: 'sh.side0', mode: 'cosmetic', pitch: 1.5, end: '-', startOffset: 2, length: 12 }], 'PARAMETER', /\[THREAD_START_OFFSET\]/);
  // B2e: end='+' startOffset=12 lands inside knurl [20, 30] -> refuse [THREAD_START_OFFSET] (never teleport to [2, 8])
  const topMidKnurl40 = [
    ...shaft(10, 40),
    { id: 'kn', kind: 'face-knurl', target: 'sh', face: 'sh.side0', pattern: 'diamond', mode: 'raised', count: 24, depth: 0.25, length: 10, startOffset: 10, end: '+' },
  ];
  refused([...topMidKnurl40, { id: 'th', kind: 'face-thread', target: 'kn', face: 'sh.side0', mode: 'cosmetic', pitch: 1.5, end: '+', startOffset: 12, length: 6 }], 'PARAMETER', /\[THREAD_START_OFFSET\]/);
  // R1: startOffset=14 inside [11, 26] (12 mm remaining), length=13 overshoots by 1 mm -> [FACE_THREAD_SIZE] citing remaining 12 mm
  refused([...knurledZ('-'), { id: 'th', kind: 'face-thread', target: 'kn', face: 'sh.side0', mode: 'cosmetic', pitch: 1.5, end: '-', startOffset: 14, length: 13 }], 'PARAMETER', /\[FACE_THREAD_SIZE\].*12/);

  // 6. Three coaxial bands [0, 2], [12, 22], [32, 40]: global startOffset selects middle and top bands accurately
  const threeBands = [
    ...shaft(10, 40),
    { id: 'kn1', kind: 'face-knurl', target: 'sh', face: 'sh.side0', pattern: 'diamond', mode: 'raised', count: 24, depth: 0.25, length: 10, startOffset: 2, end: '-' },
    { id: 'kn2', kind: 'face-knurl', target: 'kn1', face: 'sh.side0', pattern: 'diamond', mode: 'raised', count: 24, depth: 0.25, length: 10, startOffset: 8, end: '+' },
  ];
  const midBandOut = out([...threeBands, { id: 'th', kind: 'face-thread', target: 'kn2', face: 'sh.side0', mode: 'cosmetic', pitch: 1.5, end: '-', startOffset: 13, length: 7 }], 'th');
  valid(midBandOut);
  assert.ok(Math.abs(midBandOut.cosmeticThreads[0].tStart - 13) <= 1e-4 && Math.abs(midBandOut.cosmeticThreads[0].tEnd - 20) <= 1e-4);
  const topBandOut = out([...threeBands, { id: 'th', kind: 'face-thread', target: 'kn2', face: 'sh.side0', mode: 'cosmetic', pitch: 1.5, end: '-', startOffset: 33, length: 6 }], 'th');
  valid(topBandOut);
  assert.ok(Math.abs(topBandOut.cosmeticThreads[0].tStart - 33) <= 1e-4 && Math.abs(topBandOut.cosmeticThreads[0].tEnd - 39) <= 1e-4);
});
