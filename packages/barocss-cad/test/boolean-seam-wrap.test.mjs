import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, tessellateBrep, checkOutput, massPropertiesOf, revolveProfile, sweepSolid, booleanAnalytic, transformBrep, checkBrep, brepMassProperties, finishBrepEdges, filletEdgesResilient } from '../dist/index.js';
import { createBoxBrep, createCylinderBrep } from '../dist/api/index.js';
import { oracle } from '../scripts/rb/fuzz-oracle.mjs';
import { documentOf } from '../scripts/rb/fuzz-gen.mjs';

/** A fuzz tree's output: strictly valid, watertight (by position), its volume within 3 e of the ray oracle at 192² × 6. */
function holds(tree, name) {
  const { document, root } = documentOf(tree), o = evaluateCadPart(document).outputs.find(x => x.id === root), v = checkOutput(o);
  assert.equal(v.valid, true, `${name}: ${v.issues[0]}`);
  const mesh = tessellateBrep(o.brep, { segmentsPerQuarter: 8 }), P = mesh.positions, uses = new Map();
  for (let t = 0; t < mesh.indices.length; t += 3) for (let k = 0; k < 3; k++) {
    const a = mesh.indices[t + k], b = mesh.indices[t + (k + 1) % 3], ka = `${P[3 * a]},${P[3 * a + 1]},${P[3 * a + 2]}`, kb = `${P[3 * b]},${P[3 * b + 1]},${P[3 * b + 2]}`, e = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
    uses.set(e, (uses.get(e) ?? 0) + 1);
  }
  assert.ok([...uses.values()].every(n => n === 2), `${name}: watertight`);
  const m = massPropertiesOf(o), q = oracle(tree, 192, 6);
  assert.ok(Math.abs(m.volume - q.volumeMM3) <= 3 * q.e + 1e-6, `${name}: ${m.volume} vs the oracle ${q.volumeMM3} ± ${q.e}`);
}
const leaf = (kind, dims, rot, move) => ({ leaf: { kind, ...dims, rot: rot.map(([axis, deg]) => ({ axis, deg })), move } });

test('analytic Boolean: a cross-section past a cylinder face\'s seam goes on from the domain\'s other side (L4 fuzz 151, 46, D206)', () => {
  // (A plane's circle on a cylinder is probed in two half turns from a quarter before the face's seam. The second ran
  // past the domain's window, so on a face over most of a turn the edges beyond the seam were never met: the plane's
  // cut was missing and the stitch refused.)
  holds({ op: 'difference', a: leaf('box', { w: 5, d: 5, h: 4 }, [], [-2, 1, 0]), b: { op: 'union', a: leaf('cyl', { r: 3, h: 4 }, [['y', 180]], [-1, 0, 2]), b: leaf('sphere', { r: 3 }, [], [1, 2, 0]) } }, 'a box − (a cylinder ∪ a ball)');
  holds({ pattern: { kind: 'linear', axis: 'x', spacing: 4, count: 3 }, child: { op: 'union', a: leaf('cyl', { r: 3, h: 6 }, [], [-2, 0, -3]), b: leaf('box', { w: 3, d: 4, h: 6 }, [['z', 90], ['x', 90]], [-3, -1, -2]) } }, 'three (a cylinder ∪ a box) in a row');
});

test('#5032: mirrored partial-revolve ring difference with coplanar cylinder seam produces strict valid manifold solid', () => {
  for (const withMirror of [false, true]) {
    let body = revolveProfile({
      id: 'rv',
      profile: [
        { kind: 'line', start: [7.579510057345033, 0], end: [22.79274428077042, 0] },
        { kind: 'line', start: [22.79274428077042, 0], end: [22.79274428077042, 27.523059602826834] },
        { kind: 'line', start: [22.79274428077042, 27.523059602826834], end: [7.579510057345033, 27.523059602826834] },
        { kind: 'line', start: [7.579510057345033, 27.523059602826834], end: [7.579510057345033, 0] },
      ],
      axis: { origin: [0, 0], direction: [0, 1] },
      angle: 212,
    });
    body = booleanAnalytic(body, createCylinderBrep(3.122452633571811, 40, { id: 'lp0_0', center: [-4.527465146733448, 0, -4] }), 'difference', { id: 'lpc0_0' });
    body = booleanAnalytic(body, createCylinderBrep(3.122452633571811, 40, { id: 'lp0_1', center: [4.527465146733448, 0, -4] }), 'difference', { id: 'lpc0_1' });
    if (withMirror) {
      body = transformBrep(body, { matrix: [-1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, 0] }, '_m1');
    }
    assert.equal(checkBrep(body, { strict: true }).valid, true, `pre-cut withMirror=${withMirror}`);
    const out = booleanAnalytic(body, createCylinderBrep(2.773727749590762, 40, { id: 'lp2_0', center: [-5.057283658301458, 0, -4] }), 'difference', { id: 'lpc2_0' });
    assert.equal(checkBrep(out, { strict: true }).valid, true, `post-cut withMirror=${withMirror}`);
    const fine = tessellateBrep(out, { segmentsPerQuarter: 16 });
    const P = fine.positions, I = fine.indices, uses = new Map();
    let volFine = 0;
    for (let t = 0; t < I.length; t += 3) {
      for (let k = 0; k < 3; k++) {
        const a = I[t + k], b = I[t + (k + 1) % 3];
        const ka = `${P[3 * a]},${P[3 * a + 1]},${P[3 * a + 2]}`, kb = `${P[3 * b]},${P[3 * b + 1]},${P[3 * b + 2]}`;
        const e = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
        uses.set(e, (uses.get(e) ?? 0) + 1);
      }
      const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
      volFine += (P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c])) / 6;
    }
    assert.ok([...uses.values()].every(n => n === 2), `watertight withMirror=${withMirror}`);
    const volMp = brepMassProperties(out, 1).volume;
    assert.ok(Math.abs(volMp - volFine) / volFine < 1e-2, `volume parity withMirror=${withMirror}: ${volMp} vs ${volFine}`);
  }
});

function fineMeshStats(brep) {
  const fine = tessellateBrep(brep, { segmentsPerQuarter: 16 });
  const P = fine.positions, I = fine.indices, uses = new Map();
  let volFine = 0;
  for (let t = 0; t < I.length; t += 3) {
    for (let k = 0; k < 3; k++) {
      const a = I[t + k], b = I[t + (k + 1) % 3];
      const ka = `${P[3 * a]},${P[3 * a + 1]},${P[3 * a + 2]}`, kb = `${P[3 * b]},${P[3 * b + 1]},${P[3 * b + 2]}`;
      const e = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      uses.set(e, (uses.get(e) ?? 0) + 1);
    }
    const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
    volFine += (P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c])) / 6;
  }
  return { watertight: [...uses.values()].every(n => n === 2), volFine };
}

test('#5034: box with circular hole patterns minus axis-aligned box uses exact arc hole bounds (seed 4289)', () => {
  const w = 30.644191643223166, d = 43.219679083675146, h = 21.297784789465368;
  let body = createBoxBrep(w, d, h, { id: 'b0', origin: [-w / 2, -d / 2, 0] });
  for (let p = 0; p < 5; p++) {
    const a = (p * 2 * Math.PI) / 5;
    body = booleanAnalytic(body, createCylinderBrep(2.3232508823275566, 40, { id: `cp0_${p}`, center: [8.08248484088108 * Math.cos(a), 8.08248484088108 * Math.sin(a), -4] }), 'difference', { id: `cpc0_${p}` });
  }
  for (let p = 0; p < 4; p++) {
    const a = (p * 2 * Math.PI) / 4;
    body = booleanAnalytic(body, createCylinderBrep(2.3753843719605356, 40, { id: `cp1_${p}`, center: [10.896032638149336 * Math.cos(a), 10.896032638149336 * Math.sin(a), -4] }), 'difference', { id: `cpc1_${p}` });
  }
  assert.equal(checkBrep(body, { strict: true }).valid, true);
  const rr = 6.2699966467916965, hh = 35.69843500480056, ox = 4.477425683289766, oy = -1.2980900555849075;
  const tool = createBoxBrep(rr * 2, rr * 1.8, hh, { id: 'tb2', origin: [ox - rr, oy - rr * 0.9, -3] });
  const out = booleanAnalytic(body, tool, 'difference', { id: 'bo2' });
  assert.equal(checkBrep(out, { strict: true }).valid, true);
  const { watertight, volFine } = fineMeshStats(out);
  assert.equal(watertight, true, '#5034 fine tessellation must be watertight');
  const volMp = brepMassProperties(out, 1).volume;
  assert.ok(volMp > 0 && Math.abs(volMp - volFine) / volMp < 1e-2, `#5034 volume parity: ${volMp} vs ${volFine}`);
});

test('#5038: chamfered partial-revolve ring with overlapping linear hole pattern produces strict valid solid (seed 4674)', () => {
  let body = revolveProfile({
    id: 'rv',
    profile: [
      { kind: 'line', start: [9.593657373916358, 0], end: [26.362818480934948, 0] },
      { kind: 'line', start: [26.362818480934948, 0], end: [24.362818480934948, 26.788022235035896] },
      { kind: 'line', start: [24.362818480934948, 26.788022235035896], end: [9.593657373916358, 26.788022235035896] },
      { kind: 'line', start: [9.593657373916358, 26.788022235035896], end: [9.593657373916358, 0] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 305,
  });
  for (let p = 0; p < 3; p++) {
    const x = -13.661101141013205 / 2 + (13.661101141013205 * p) / 2;
    body = booleanAnalytic(body, createCylinderBrep(4.785674670245498, 40, { id: `lp0_${p}`, center: [x, 0, -4] }), 'difference', { id: `lpc0_${p}` });
  }
  body = finishBrepEdges(body, ['rv.side2|rv.start'], 1.8006584811024369, 'chamfer', 'ch1');
  assert.equal(checkBrep(body, { strict: true }).valid, true);
  for (let p = 0; p < 3; p++) {
    const x = -10.209539029281586 / 2 + (10.209539029281586 * p) / 2;
    body = booleanAnalytic(body, createCylinderBrep(4.717248454107903, 40, { id: `lp2_${p}`, center: [x, 0, -4] }), 'difference', { id: `lpc2_${p}` });
  }
  assert.equal(checkBrep(body, { strict: true }).valid, true);
  const { watertight, volFine } = fineMeshStats(body);
  assert.equal(watertight, true, '#5038 fine tessellation must be watertight');
  const volMp = brepMassProperties(body, 1).volume;
  assert.ok(volMp > 0 && Math.abs(volMp - volFine) / volMp < 1e-2, `#5038 volume parity: ${volMp} vs ${volFine}`);
});

test('#5039: partial-revolve ring union tilted cylinder minus vertical hole pattern uses exact curved containment (seed 5371)', () => {
  const rotMat = (rx, ry, rz) => {
    const cx = Math.cos(rx), sx = Math.sin(rx), cy = Math.cos(ry), sy = Math.sin(ry), cz = Math.cos(rz), sz = Math.sin(rz);
    return [cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx, sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx, -sy, cy * sx, cy * cx];
  };
  let body = revolveProfile({
    id: 'rv',
    profile: [
      { kind: 'line', start: [9.212704511359334, 0], end: [22.518592230975628, 0] },
      { kind: 'line', start: [22.518592230975628, 0], end: [22.518592230975628, 17.755021385848522] },
      { kind: 'line', start: [22.518592230975628, 17.755021385848522], end: [9.212704511359334, 17.755021385848522] },
      { kind: 'line', start: [9.212704511359334, 17.755021385848522], end: [9.212704511359334, 0] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 300,
  });
  const tool = transformBrep(
    createCylinderBrep(7.939130583778024, 41.758095152210444, { id: 'tc0', center: [0.783127867616713, -1.1180385388433933, -3] }),
    { matrix: rotMat(0.27812355584464965, -0.2796299077570438, -0.19789915485307574), offset: [0, 0, 0] },
    '_r0',
  );
  body = booleanAnalytic(body, tool, 'union', { id: 'bo0' });
  assert.equal(checkBrep(body, { strict: true }).valid, true);
  for (let p = 0; p < 2; p++) {
    const x = -11.436715300194919 / 2 + 11.436715300194919 * p;
    body = booleanAnalytic(body, createCylinderBrep(3.9801301672123373, 40, { id: `lp1_${p}`, center: [x, 0, -4] }), 'difference', { id: `lpc1_${p}` });
  }
  assert.equal(checkBrep(body, { strict: true }).valid, true);
  const { watertight, volFine } = fineMeshStats(body);
  assert.equal(watertight, true, '#5039 fine tessellation must be watertight');
  const volMp = brepMassProperties(body, 1).volume;
  assert.ok(volMp > 0 && Math.abs(volMp - volFine) / volMp < 1e-2, `#5039 volume parity: ${volMp} vs ${volFine}`);
});

function fineMeshVolume(brep) {
  const fine = tessellateBrep(brep, { segmentsPerQuarter: 16 });
  const P = fine.positions, I = fine.indices;
  let vol = 0;
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
    vol += (P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) + P[a + 1] * (P[b + 2] * P[c] - P[b] * P[c + 2]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c])) / 6;
  }
  return vol;
}

test('#5045: overlapping linear cylinder pattern cuts through 360° revolve preserve stitched cylinder generators (seed 8048)', () => {
  let body = revolveProfile({
    id: 'rv_8048',
    profile: [
      { kind: 'line', start: [24.19, 0], end: [68.9, 0] },
      { kind: 'line', start: [68.9, 0], end: [68.9, 28.78] },
      { kind: 'line', start: [24.19, 28.78], end: [24.19, 0] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  for (const [i, cx] of [[-14.27], [0], [14.27]].map((v, idx) => [idx, v[0]])) {
    body = booleanAnalytic(body, createCylinderBrep(4.41, 100, { id: `lp1_${i}`, center: [cx, 0, -25] }), 'difference', { id: `b1_${i}` });
  }
  for (const [i, cx] of [[-13.11], [0]].map((v, idx) => [idx, v[0]])) {
    body = booleanAnalytic(body, createCylinderBrep(4.06, 100, { id: `lp2_${i}`, center: [cx, 0, -25] }), 'difference', { id: `b2_${i}` });
  }
  const chk = checkBrep(body, { strict: true });
  assert.equal(chk.valid, true, `#5045 strict checkBrep failed: ${chk.issues.join('; ')}`);
  const volMp = brepMassProperties(body, 1).volume;
  const volFine = fineMeshVolume(body);
  assert.ok(volMp > 0 && Math.abs(volMp - volFine) / volMp < 1e-2, `#5045 volume parity: ${volMp} vs ${volFine}`);
});

test('#5046: SO(3)-rotated & mirrored torus minus tilted cylinder resolves near-tangent saddle cleanly (seed 10043)', () => {
  const rotMat = (rx, ry, rz) => {
    const cx = Math.cos(rx), sx = Math.sin(rx), cy = Math.cos(ry), sy = Math.sin(ry), cz = Math.cos(rz), sz = Math.sin(rz);
    return [cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx, sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx, -sy, cy * sx, cy * cx];
  };
  let torus = revolveProfile({
    id: 'tr_10043',
    profile: [
      { kind: 'arc', start: [6, 0], end: [18, 0], center: [12, 0], direction: 'ccw' },
      { kind: 'arc', start: [18, 0], end: [6, 0], center: [12, 0], direction: 'ccw' },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  torus = transformBrep(torus, { matrix: rotMat(-0.18316529178991914, 0.20981446327641606, 0.2962531403638422), offset: [0, 0, 0] }, '_r0');
  torus = transformBrep(torus, { matrix: [-1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, 0] }, '_m0');
  let cyl = createCylinderBrep(2.5, 50, { id: 't1', center: [0, 0, -25] });
  cyl = transformBrep(cyl, { matrix: rotMat(-0.05370305757969618, -0.009278069250285625, 0), offset: [-5.2, -1.7, 4] }, '_tr');
  const out = booleanAnalytic(torus, cyl, 'difference', { id: 'b1' });
  const chk = checkBrep(out, { strict: true });
  assert.equal(chk.valid, true, `#5046 strict checkBrep failed: ${chk.issues.join('; ')}`);
  assert.equal(out.bodies.length, 1);
  assert.equal(out.shells.length, 1);
  const volMp = brepMassProperties(out, 1).volume;
  const volFine = fineMeshVolume(out);
  assert.ok(volMp > 0 && Math.abs(volMp - volFine) / volMp < 1e-2, `#5046 volume parity: ${volMp} vs ${volFine}`);
});

test('#5033: circular cylinder pattern cut through filleted partial-revolve ring keeps edges strictly on surface (seed 3869)', () => {
  let body = revolveProfile({
    id: 'rv',
    profile: [
      { kind: 'line', start: [8.846458132378757, 0], end: [24.312062649987638, 0] },
      { kind: 'line', start: [24.312062649987638, 0], end: [22.312062649987638, 26.76372366398573] },
      { kind: 'line', start: [22.312062649987638, 26.76372366398573], end: [8.846458132378757, 26.76372366398573] },
      { kind: 'line', start: [8.846458132378757, 26.76372366398573], end: [8.846458132378757, 0] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 310,
  });
  body = filletEdgesResilient(body, ['rv.side0#1|rv.start'], 0.8336782980244606, { id: 'f0' }).brep;
  assert.equal(checkBrep(body, { strict: true }).valid, true, '#5033 post-fillet strict check');
  for (let p = 0; p < 3; p++) {
    const a = (p * 2 * Math.PI) / 3;
    body = booleanAnalytic(
      body,
      createCylinderBrep(2.7031893669627607, 40, { id: `cp1_${p}`, center: [7.951265302719548 * Math.cos(a), 7.951265302719548 * Math.sin(a), -4] }),
      'difference',
      { id: `cpc1_${p}` },
    );
  }
  const chk = checkBrep(body, { strict: true });
  assert.equal(chk.valid, true, `#5033 strict checkBrep failed: ${chk.issues.join('; ')}`);
  assert.ok(chk.maximumEdgeSurfaceGap < 1e-5, `#5033 expected edge-surface gap < 1e-5 mm, got ${chk.maximumEdgeSurfaceGap}`);
  const volMp = brepMassProperties(body, 1).volume;
  const volFine = fineMeshVolume(body);
  assert.ok(volMp > 0 && Math.abs(volMp - volFine) / volMp < 1e-2, `#5033 volume parity: ${volMp} vs ${volFine}`);
});

function axisAngleMat(axis, angle) {
  const l = Math.hypot(axis[0], axis[1], axis[2]);
  const [x, y, z] = [axis[0] / l, axis[1] / l, axis[2] / l];
  const c = Math.cos(angle), s = Math.sin(angle), t = 1 - c;
  return [
    t * x * x + c, t * x * y - s * z, t * x * z + s * y,
    t * x * y + s * z, t * y * y + c, t * y * z - s * x,
    t * x * z - s * y, t * y * z + s * x, t * z * z + c,
  ];
}

function mirrorMat(normal) {
  const l = Math.hypot(normal[0], normal[1], normal[2]);
  const [x, y, z] = [normal[0] / l, normal[1] / l, normal[2] / l];
  return [
    1 - 2 * x * x, -2 * x * y, -2 * x * z,
    -2 * x * y, 1 - 2 * y * y, -2 * y * z,
    -2 * x * z, -2 * y * z, 1 - 2 * z * z,
  ];
}

function makeRevolvedTorus(R, r, id) {
  return revolveProfile({
    id,
    profile: [
      { kind: 'arc', start: [R - r, 0], end: [R + r, 0], center: [R, 0], direction: 'ccw' },
      { kind: 'arc', start: [R + r, 0], end: [R - r, 0], center: [R, 0], direction: 'ccw' },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
}

test('#5049: disjoint circular cylinder pattern grazing cone frustum rims detects brief box excursion (seed 10544)', () => {
  let body = revolveProfile({
    id: 's10544_p',
    profile: [
      { kind: 'line', start: [0, 0], end: [13.719332111999393, 0] },
      { kind: 'line', start: [13.719332111999393, 0], end: [9.57832201061007, 22.380170533433557] },
      { kind: 'line', start: [9.57832201061007, 22.380170533433557], end: [0, 22.380170533433557] },
      { kind: 'line', start: [0, 22.380170533433557], end: [0, 0] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  body = transformBrep(body, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, -11.190085266716779, 0] }, '_t');
  const tool = createCylinderBrep(3.0324892803095285, 36.83479258790612, {
    id: 's10544_cp0',
    center: [8.159004933899269, 0, -36.83479258790612 / 2],
  });
  for (let k = 0; k < 4; k++) {
    const inst = transformBrep(tool, { matrix: axisAngleMat([0, 0, 1], (k / 4) * Math.PI * 2), offset: [0, 0, 0] }, `_r${k}`);
    body = booleanAnalytic(body, inst, 'difference', { id: `s10544_c${k}` });
  }
  const chk = checkBrep(body, { strict: true });
  assert.equal(chk.valid, true, `#5049 strict checkBrep failed: ${chk.issues.join('; ')}`);
  assert.equal(body.bodies.length, 1);
  assert.equal(body.shells.length, 1);
  const volMp = brepMassProperties(body, 1).volume;
  const volFine = fineMeshVolume(body);
  assert.ok(volMp > 0 && Math.abs(volMp - volFine) / volMp < 1e-2, `#5049 volume parity: ${volMp} vs ${volFine}`);
});

test('#5050: single cylinder cut across torus crown stitches cleanly with opposite coedge senses (seed 11371)', () => {
  const body = makeRevolvedTorus(10.443543990142643, 4.298167291694243, 's11371_p');
  const tool = createCylinderBrep(1.8836635674582796, 39.19371798262, {
    id: 's11371_t1',
    center: [0, 0, -39.19371798262 / 2],
  });
  const sp = 4.260306125273928;
  const d = [-0.33069152748925873, -0.5668055302473191, -0.7545691515877628];
  const inst = transformBrep(tool, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [-sp * d[0], -sp * d[1], -sp * d[2]] }, '_tr');
  const out = booleanAnalytic(body, inst, 'difference', { id: 's11371_c0' });
  const chk = checkBrep(out, { strict: true });
  assert.equal(chk.valid, true, `#5050 strict checkBrep failed: ${chk.issues.join('; ')}`);
  assert.equal(out.bodies.length, 1);
  assert.equal(out.shells.length, 1);
  const volMp = brepMassProperties(out, 1).volume;
  const volFine = fineMeshVolume(out);
  assert.ok(volMp > 0 && Math.abs(volMp - volFine) / volMp < 1e-2, `#5050 volume parity: ${volMp} vs ${volFine}`);
});

test('#5051: SO(3)-rotated torus minus 3 overlapping linear cylinders produces strict 2-shell solid (seed 10721)', () => {
  let body = makeRevolvedTorus(11.976902298629284, 2.9017939731220332, 's10721_p');
  body = transformBrep(
    body,
    { matrix: axisAngleMat([0.6840074234516185, 0.41477048483943363, 0.6000827356032995], 3.776436721829948), offset: [0, 0, 0] },
    '_r0',
  );
  const tool = createCylinderBrep(2.369974050228484, 39.68301846459508, {
    id: 's10721_t1',
    center: [0, 0, -39.68301846459508 / 2],
  });
  const sp = 4.1628740632440895;
  const d = [-0.05428229303917313, -0.9915665054452037, 0.11768304016125669];
  for (let k = 0; k < 3; k++) {
    const s = (k - 1) * sp;
    const inst = transformBrep(tool, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [s * d[0], s * d[1], s * d[2]] }, `_t${k}`);
    body = booleanAnalytic(body, inst, 'difference', { id: `s10721_c${k}` });
  }
  const chk = checkBrep(body, { strict: true });
  assert.equal(chk.valid, true, `#5051 strict checkBrep failed: ${chk.issues.join('; ')}`);
  assert.equal(body.bodies.length, 2);
  assert.equal(body.shells.length, 2);
  const volMp = brepMassProperties(body, 1).volume;
  const volFine = fineMeshVolume(body);
  assert.ok(volMp > 0 && Math.abs(volMp - volFine) / volMp < 1e-2, `#5051 volume parity: ${volMp} vs ${volFine}`);
});

test('#5055: mirrored torus union with single cylinder stitches cleanly (seed 11954)', () => {
  let body = makeRevolvedTorus(9.621799409622326, 3.1889062145028335, 's11954_p');
  body = transformBrep(
    body,
    { matrix: mirrorMat([-0.9000184687766706, 0.06885280068447808, -0.4303789582435473]), offset: [0, 0, 0] },
    '_m0',
  );
  const tool = createCylinderBrep(2.6571434068959205, 37.30515218898654, {
    id: 's11954_t2',
    center: [0, 0, -37.30515218898654 / 2],
  });
  const sp = 4.0387063913512975;
  const d = [-0.1612747799388897, -0.0017797875498115278, -0.9869079378097737];
  const inst = transformBrep(tool, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [-0.5 * sp * d[0], -0.5 * sp * d[1], -0.5 * sp * d[2]] }, '_tr');
  const out = booleanAnalytic(body, inst, 'union', { id: 's11954_u0' });
  const chk = checkBrep(out, { strict: true });
  assert.equal(chk.valid, true, `#5055 strict checkBrep failed: ${chk.issues.join('; ')}`);
  assert.equal(out.bodies.length, 1);
  assert.equal(out.shells.length, 1);
  const volMp = brepMassProperties(out, 1).volume;
  const volFine = fineMeshVolume(out);
  assert.ok(volMp > 0 && Math.abs(volMp - volFine) / volMp < 1e-2, `#5055 volume parity: ${volMp} vs ${volFine}`);
});

test('#5058: single cone frustum union with axis-aligned box near cone asymptote stitches cleanly (seed 12745)', () => {
  const rawCone = revolveProfile({
    id: 's12745_p',
    profile: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [8.71682115085423, 0] },
      { kind: 'line', start: [5.622355884852327, 20.999188762623817] },
      { kind: 'line', start: [0, 20.999188762623817] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const cone = transformBrep(rawCone, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, -10.499594381311909, 0] });
  const r = 1.9122366923606025;
  const sx = r * 1.8, sy = r * 1.8, sz = 25.650878306478262;
  const tool = transformBrep(createBoxBrep(sx, sy, sz, { id: 's12745_t0' }), { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [-sx / 2, -sy / 2, -sz / 2] });
  const sp = 8.966893383534625;
  const d = [-0.3708566204280921, -0.581118233445274, -0.724408010614252];
  const inst = transformBrep(tool, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [-0.5 * sp * d[0], -0.5 * sp * d[1], -0.5 * sp * d[2]] });
  const out = booleanAnalytic(cone, inst, 'union', { id: 's12745_u0' });
  const chk = checkBrep(out, { strict: true });
  assert.equal(chk.valid, true, `#5058 strict checkBrep failed: ${chk.issues.join('; ')}`);
  assert.equal(out.bodies.length, 1);
  assert.equal(out.shells.length, 1);
  const volMp = brepMassProperties(out, 1).volume;
  const volFine = fineMeshVolume(out);
  assert.ok(volMp > 0 && Math.abs(volMp - volFine) / volMp < 1e-2, `#5058 volume parity: ${volMp} vs ${volFine}`);
});

test('#5059: single unrotated torus union with Z-axis cylinder at equator stitches cleanly (seed 12967)', () => {
  const torus = makeRevolvedTorus(12.775808295002207, 5.371473392937332, 's12967_p');
  const h = 36.27206860855222;
  const tool = transformBrep(createCylinderBrep(2.8086016765795647, h, { id: 's12967_t0' }), { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, -h / 2] });
  const sp = 6.933423594804481;
  const d = [-0.6724980125073206, -0.7400966365923292, 0.0018416510053658726];
  const inst = transformBrep(tool, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [-0.5 * sp * d[0], -0.5 * sp * d[1], -0.5 * sp * d[2]] });
  const out = booleanAnalytic(torus, inst, 'union', { id: 's12967_u0' });
  const chk = checkBrep(out, { strict: true });
  assert.equal(chk.valid, true, `#5059 strict checkBrep failed: ${chk.issues.join('; ')}`);
  assert.equal(out.bodies.length, 1);
  assert.equal(out.shells.length, 1);
  const volMp = brepMassProperties(out, 1).volume;
  const volFine = fineMeshVolume(out);
  assert.ok(volMp > 0 && Math.abs(volMp - volFine) / volMp < 1e-2, `#5059 volume parity: ${volMp} vs ${volFine}`);
});

test('#5065: box union cylinder pattern minus box pattern preserves wrapped cylinder seam intervals (seed 16276)', () => {
  const makeCenteredBox = (sx, sy, sz, id) =>
    transformBrep(createBoxBrep(sx, sy, sz, { id }), { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [-sx / 2, -sy / 2, -sz / 2] });
  const makeCenteredCyl = (r, h, id) =>
    transformBrep(createCylinderBrep(r, h, { id }), { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, -h / 2] });
  let body = makeCenteredBox(27.67178761959076, 20.303031999617815, 14.77610493497923, 's16276_p');
  const ops = [
    { count: 2, sp: 4.993009509984404, d: [-0.07949522184208035, 0.4902192084118724, -0.4076564759016037], r: 2.7061385050881652, h: 34.162403374910355, boolOp: 'union', kind: 'cyl' },
    { count: 3, sp: 8.907764291856438, d: [0.41615651175379753, -0.3208872633986175, -0.35201190831139684], r: 3.1747205653460697, h: 31.39651621878147, boolOp: 'difference', kind: 'box' },
  ];
  for (let i = 0; i < ops.length; i++) {
    const { count, sp, d, r, h, boolOp, kind } = ops[i];
    const dl = Math.hypot(...d);
    const baseTool = kind === 'cyl'
      ? makeCenteredCyl(r, h, `s16276_t${i}`)
      : makeCenteredBox(r * 1.8, r * 1.8, h, `s16276_t${i}`);
    for (let k = 0; k < count; k++) {
      const s = ((k - (count - 1) / 2) * sp) / dl;
      const inst = transformBrep(baseTool, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [s * d[0], s * d[1], s * d[2]] });
      body = booleanAnalytic(body, inst, boolOp, { id: `s16276_${i}_${k}` });
    }
  }
  const chk = checkBrep(body, { strict: true });
  assert.equal(chk.valid, true, `#5065 strict checkBrep failed: ${chk.issues.join('; ')}`);
  assert.equal(body.bodies.length, 1);
  assert.equal(body.shells.length, 1);
  const volMp = brepMassProperties(body, 1).volume;
  const volFine = fineMeshVolume(body);
  assert.ok(volMp > 0 && Math.abs(volMp - volFine) / volMp < 1e-2, `#5065 volume parity: ${volMp} vs ${volFine}`);
});

test('#5090: revolveProfile classifies near-horizontal/near-vertical ~5e-10 tilted lines as plane/cylinder and filletEdgesResilient on cone unioned with 3-box pattern stitches cleanly (seed 22151)', () => {
  // Direct unit check: 5e-10 rad tilt must not emit a degenerate near-0 / near-pi/2 cone descriptor.
  const tiltedRev = revolveProfile({
    id: 'rev_5090_tilt',
    profile: [
      { kind: 'line', start: [4.37, 7.21] },
      { kind: 'line', start: [5.45, 7.21 + 6e-10] },
      { kind: 'line', start: [5.45 + 4e-10, 7.92] },
      { kind: 'line', start: [4.37, 7.92 - 6e-10] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 60,
  });
  const tiltedChk = checkBrep(tiltedRev, { strict: true });
  assert.equal(tiltedChk.valid, true, `tilted revolve strict check failed: ${tiltedChk.issues.join('; ')}`);
  assert.ok(tiltedRev.faces.every(f => f.analytic?.kind !== 'cone'), 'near-axis-aligned revolve walls must classify as plane/cylinder, not degenerate cone');
  assert.ok(tiltedRev.faces.some(f => f.analytic?.kind === 'cylinder'), 'near-vertical revolve wall must classify as cylinder');

  // Exact seed=22151 regression: frustum cone unioned with 3-box linear pattern, then filletEdgesResilient.
  const rawCone = revolveProfile({
    id: 's22151_p',
    profile: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [15.428299548104405, 0] },
      { kind: 'line', start: [5.09417001910944, 14.434381245169789] },
      { kind: 'line', start: [0, 14.434381245169789] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  let body = transformBrep(rawCone, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, -7.2171906225848945, 0] });
  const sp = 8.849826558493078;
  const d = [0.13586177164688706, -0.526045034173876, -0.020242549013346434];
  const dl = Math.hypot(...d);
  const r = 2.129124573408626;
  const sx = r * 1.8, sy = r * 1.8, sz = 30.47391388937831;
  const baseTool = transformBrep(createBoxBrep(sx, sy, sz, { id: 's22151_t0' }), {
    matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    offset: [-sx / 2, -sy / 2, -sz / 2],
  });
  for (let k = 0; k < 3; k++) {
    const s = ((k - 1) * sp) / dl;
    const inst = transformBrep(baseTool, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [s * d[0], s * d[1], s * d[2]] });
    body = booleanAnalytic(body, inst, 'union');
  }
  const preChk = checkBrep(body, { strict: true });
  assert.equal(preChk.valid, true, `#5090 pre-fillet strict check failed: ${preChk.issues.join('; ')}`);
  const preVol = brepMassProperties(body, 1).volume;

  const res = filletEdgesResilient(body, ['s22151_p.side1#2|s22151_p.side2#2'], 1.4074735303409398);
  const postChk = checkBrep(res.brep, { strict: true });
  assert.equal(postChk.valid, true, `#5090 post-fillet strict check failed: ${postChk.issues.join('; ')}`);
  assert.equal(res.brep.bodies.length, 1);
  assert.equal(res.brep.shells.length, 1);
  const postVol = brepMassProperties(res.brep, 1).volume;
  const volFine = fineMeshVolume(res.brep);
  assert.ok(postVol > 0 && postVol < preVol, `#5090 convex fillet must remove material: ${postVol} vs ${preVol}`);
  assert.ok(Math.abs(postVol - volFine) / postVol < 1e-2, `#5090 volume parity: ${postVol} vs ${volFine}`);
});

test('#5110: single cylinder union/difference/intersection with SO(3)-rotated torus grazing cylinder seam stitches cleanly (seed 22647)', () => {
  const makeCyl = (r, h, cx, cy, cz, id) =>
    transformBrep(createCylinderBrep(r, h, { id }), { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [cx, cy, cz - h / 2] });
  const makeTorus = (R, r, cx, cy, cz, id) =>
    transformBrep(makeRevolvedTorus(R, r, id), { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [cx, cy, cz] });
  const cyl = makeCyl(7.513113955967128, 21.31119515001774, 3.9258204689249396, 6.475186948198825, 4.615774541161954, 's22647_p0');
  const tor = makeTorus(7.606055416166782, 2.4820879218867047, 6.1336312857456505, 3.783251881133765, -1.817158090416342, 's22647_p1');
  const tool = transformBrep(
    tor,
    { matrix: axisAngleMat([0.005378328962251544, 0.34127993509173393, 0.13383636437356472], 0.05094782202128694), offset: [0, 0, 0] },
    '_r',
  );
  const vCyl = brepMassProperties(cyl, 1).volume;
  const vTor = brepMassProperties(tool, 1).volume;
  const vols = {};
  for (const op of ['union', 'difference', 'intersection']) {
    const out = booleanAnalytic(cyl, tool, op, { id: `s22647_${op}` });
    const chk = checkBrep(out, { strict: true });
    assert.equal(chk.valid, true, `#5110 ${op} strict checkBrep failed: ${chk.issues.join('; ')}`);
    assert.equal(out.bodies.length, 1, `#5110 ${op} expected 1 body`);
    assert.equal(out.shells.length, 1, `#5110 ${op} expected 1 shell`);
    const volMp = brepMassProperties(out, 1).volume;
    const { watertight, volFine } = fineMeshStats(out);
    assert.equal(watertight, true, `#5110 ${op} fine tessellation must be watertight`);
    assert.ok(volMp > 0 && Math.abs(volMp - volFine) / volMp < 1e-2, `#5110 ${op} volume parity: ${volMp} vs ${volFine}`);
    vols[op] = volMp;
  }
  assert.ok(Math.abs((vCyl + vTor - vols.union) - vols.intersection) < 1e-4, `#5110 inclusion-exclusion union vs intersection`);
  assert.ok(Math.abs((vCyl - vols.difference) - vols.intersection) < 1e-4, `#5110 inclusion-exclusion difference vs intersection`);
});

test('#5121: cone with mirrored sphere grazing a pole preserves all regions and conserves volume (seed 25418)', () => {
  const mulberry = (a) => () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const rng = mulberry(25418);
  Math.floor(rng() * 6);
  const cx0 = (rng() - 0.5) * 12, cy0 = (rng() - 0.5) * 12, cz0 = (rng() - 0.5) * 8;
  const rb = 5 + rng() * 6, rt = 1 + rng() * 3, h = 10 + rng() * 12;
  Math.floor(rng() * 2);
  Math.floor(rng() * 6);
  const cx1 = (rng() - 0.5) * 12, cy1 = (rng() - 0.5) * 12, cz1 = (rng() - 0.5) * 8;
  const rs = 5 + rng() * 6;
  rng(); rng();
  const mn = [1, rng() < 0.5 ? 0 : 1, 0];
  const mLen = Math.hypot(mn[0], mn[1], mn[2]);
  const nx = mn[0] / mLen, ny = mn[1] / mLen, nz = mn[2] / mLen;
  const I = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const cone = transformBrep(revolveProfile({
    id: 's25418_p0',
    profile: [{ kind: 'line', start: [0, 0] }, { kind: 'line', start: [rb, 0] }, { kind: 'line', start: [rt, h] }, { kind: 'line', start: [0, h] }],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  }), { matrix: I, offset: [cx0, cy0, cz0] });
  const sph = transformBrep(revolveProfile({
    id: 's25418_p1',
    profile: [{ kind: 'arc', start: [0, -rs], center: [0, 0], direction: 'ccw' }, { kind: 'line', start: [0, rs] }],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  }), { matrix: I, offset: [cx1, cy1, cz1] });
  const tool = transformBrep(sph, {
    matrix: [
      1 - 2 * nx * nx, -2 * nx * ny, -2 * nx * nz,
      -2 * ny * nx, 1 - 2 * ny * ny, -2 * ny * nz,
      -2 * nz * nx, -2 * nz * ny, 1 - 2 * nz * nz,
    ],
    offset: [0, 0, 0],
  });
  const rU = booleanAnalytic(cone, tool, 'union', { id: 's25418_union' });
  const rD = booleanAnalytic(cone, tool, 'difference', { id: 's25418_diff' });
  const rI = booleanAnalytic(cone, tool, 'intersection', { id: 's25418_inter' });
  for (const [label, r] of [['union', rU], ['difference', rD], ['intersection', rI]]) {
    const rep = checkBrep(r, { strict: true });
    assert.equal(rep.valid, true, `#5121 ${label}: ${rep.issues.join('; ')}`);
    assert.equal(rep.counts.bodies, 1, `#5121 ${label} bodies`);
    assert.equal(rep.counts.shells, 1, `#5121 ${label} shells`);
  }
  const vA = Math.PI * h / 3 * (rb * rb + rb * rt + rt * rt);
  const vB = (4 / 3) * Math.PI * rs * rs * rs;
  const vU = brepMassProperties(rU, 1, { quadratureSegments: 32 }).volume;
  const vD = brepMassProperties(rD, 1, { quadratureSegments: 32 }).volume;
  const vI = brepMassProperties(rI, 1, { quadratureSegments: 32 }).volume;
  assert.ok(Math.abs((vU + vI) - (vA + vB)) < 1e-3, `#5121 U+I=${vU + vI} vs A+B=${vA + vB}`);
  assert.ok(Math.abs((vD + vI) - vA) < 1e-3, `#5121 D+I=${vD + vI} vs A=${vA}`);
});

test('#5115: unrotated revolveProfile chain with transverse acute-corner micro-cut stitches cleanly across all ops (seed 24261)', () => {
  const mkRev = (tag, r1, r2, h, ox, oy, oz) => {
    const b = revolveProfile({
      id: tag,
      profile: [
        { kind: 'line', start: [0, 0] },
        { kind: 'line', start: [r1, 0] },
        { kind: 'line', start: [r2, h * 0.6] },
        { kind: 'line', start: [r1 * 0.7, h] },
        { kind: 'line', start: [0, h] },
      ],
      axis: { origin: [0, 0], direction: [0, 1] },
      angle: 360,
    });
    return transformBrep(b, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [ox, oy, oz] });
  };
  const p0 = mkRev('s24261_p0', 5.087190435733646, 5.612979774363339, 11.275543088559061, 3.7558748479932547, -1.147303192410618, -3.741603346541524);
  const p1 = mkRev('s24261_p1', 8.028763433685526, 6.436477961950004, 15.432720130775124, 4.949709495995194, 2.530788229778409, -2.2347732596099377);
  const p2 = mkRev('s24261_p2', 8.178114773472771, 3.7458373606204987, 17.999376482330263, -1.5732481214217842, 3.470731950365007, 0.0024526622146368027);
  const u = booleanAnalytic(p0, p1, 'union', { id: 's24261_u1' });
  const uU = booleanAnalytic(u, p2, 'union', { id: 's24261_u2' });
  const uD = booleanAnalytic(u, p2, 'difference', { id: 's24261_d2' });
  const uI = booleanAnalytic(u, p2, 'intersection', { id: 's24261_i2' });
  for (const [label, r] of [['p0∪p1', u], ['(p0∪p1)∪p2', uU], ['(p0∪p1)−p2', uD], ['(p0∪p1)∩p2', uI]]) {
    const rep = checkBrep(r, { strict: true });
    assert.equal(rep.valid, true, `#5115 ${label}: ${rep.issues.join('; ')}`);
    assert.equal(rep.counts.bodies, 1, `#5115 ${label} bodies`);
    assert.equal(rep.counts.shells, 1, `#5115 ${label} shells`);
  }
  const vu = brepMassProperties(u, 1).volume;
  const vp2 = brepMassProperties(p2, 1).volume;
  const vuU = brepMassProperties(uU, 1).volume;
  const vuD = brepMassProperties(uD, 1).volume;
  const vuI = brepMassProperties(uI, 1).volume;
  assert.ok(Math.abs((vuU + vuI) - (vu + vp2)) < 1e-5, `#5115 U+I=${vuU + vuI} vs u+p2=${vu + vp2}`);
  assert.ok(Math.abs((vuD + vuI) - vu) < 1e-5, `#5115 D+I=${vuD + vuI} vs u=${vu}`);
});

test('#5122: sphere ∪ mirror(torus) − rot(torus) − cone keeps near-pole sphere-cone curves strictly on-surface (seed 25670)', () => {
  const mulberry = (a) => () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const rng = mulberry(25670);
  const v = Array.from({ length: 45 }, () => rng());
  const I = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const mirrorMat = (n) => {
    const l = Math.hypot(n[0], n[1], n[2]) || 1;
    const nx = n[0] / l, ny = n[1] / l, nz = n[2] / l;
    return [
      1 - 2 * nx * nx, -2 * nx * ny, -2 * nx * nz,
      -2 * ny * nx, 1 - 2 * ny * ny, -2 * ny * nz,
      -2 * nz * nx, -2 * nz * ny, 1 - 2 * nz * nz,
    ];
  };
  const makeSphere = (r, cx, cy, cz, id) => transformBrep(revolveProfile({
    id,
    profile: [{ kind: 'arc', start: [0, -r], center: [0, 0], direction: 'ccw' }, { kind: 'line', start: [0, r] }],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  }), { matrix: I, offset: [cx, cy, cz] });
  const makeCone = (rb, rt, h, cx, cy, cz, id) => transformBrep(revolveProfile({
    id,
    profile: [{ kind: 'line', start: [0, 0] }, { kind: 'line', start: [rb, 0] }, { kind: 'line', start: [rt, h] }, { kind: 'line', start: [0, h] }],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  }), { matrix: I, offset: [cx, cy, cz] });
  const makeTorus = (R, r, cx, cy, cz, id) => transformBrep(makeRevolvedTorus(R, r, id), { matrix: I, offset: [cx, cy, cz] });

  const p0 = makeSphere(5 + v[4] * 6, (v[1] - 0.5) * 12, (v[2] - 0.5) * 12, (v[3] - 0.5) * 8, 's25670_p0');
  const p1 = makeTorus(6 + v[10] * 6, 1.8 + v[11] * 2.5, (v[7] - 0.5) * 12, (v[8] - 0.5) * 12, (v[9] - 0.5) * 8, 's25670_p1');
  const p1m = transformBrep(p1, { matrix: mirrorMat([1, v[14] < 0.5 ? 0 : 1, 0]), offset: [0, 0, 0] }, '_m');
  const p2 = makeTorus(6 + v[20] * 6, 1.8 + v[21] * 2.5, (v[17] - 0.5) * 12, (v[18] - 0.5) * 12, (v[19] - 0.5) * 8, 's25670_p2');
  const p2r = transformBrep(p2, { matrix: axisAngleMat([v[24] - 0.5, v[25] - 0.5, v[26] - 0.5], (v[27] - 0.5) * Math.PI), offset: [0, 0, 0] }, '_r');
  const p3 = makeCone(5 + v[33] * 6, 1 + v[34] * 3, 10 + v[35] * 12, (v[30] - 0.5) * 12, (v[31] - 0.5) * 12, (v[32] - 0.5) * 8, 's25670_p3');

  const r1 = booleanAnalytic(p0, p1m, 'union', { id: 's25670_r1' });
  const r2 = booleanAnalytic(r1, p2r, 'difference', { id: 's25670_r2' });
  const r3D = booleanAnalytic(r2, p3, 'difference', { id: 's25670_r3D' });
  const r3U = booleanAnalytic(r2, p3, 'union', { id: 's25670_r3U' });
  const r3I = booleanAnalytic(r2, p3, 'intersection', { id: 's25670_r3I' });

  for (const [label, b, expectedBodies] of [['r1', r1, 1], ['r2', r2, 1], ['r3D', r3D, 2], ['r3U', r3U, 1], ['r3I', r3I, 1]]) {
    const rep = checkBrep(b, { strict: true });
    assert.equal(rep.valid, true, `#5122 ${label}: ${rep.issues.join('; ')}`);
    assert.ok((rep.maximumEdgeSurfaceGap ?? 0) <= 1e-5, `#5122 ${label} maxEdgeSurfaceGap=${rep.maximumEdgeSurfaceGap}`);
    assert.equal(rep.counts.bodies, expectedBodies, `#5122 ${label} bodies`);
    assert.equal(rep.counts.shells, expectedBodies, `#5122 ${label} shells`);
  }
  const vr2 = brepMassProperties(r2, 1, { quadratureSegments: 32 }).volume;
  const vp3 = brepMassProperties(p3, 1, { quadratureSegments: 32 }).volume;
  const vU = brepMassProperties(r3U, 1, { quadratureSegments: 32 }).volume;
  const vD = brepMassProperties(r3D, 1, { quadratureSegments: 32 }).volume;
  const vI = brepMassProperties(r3I, 1, { quadratureSegments: 32 }).volume;
  assert.ok(Math.abs((vU + vI) - (vr2 + vp3)) < 1e-4, `#5122 U+I=${vU + vI} vs r2+p3=${vr2 + vp3}`);
  assert.ok(Math.abs((vD + vI) - vr2) < 1e-4, `#5122 D+I=${vD + vI} vs r2=${vr2}`);
});

test('#5124: unrotated sphere ∪ revolve ∪ box stitches cleanly and conserves volume (seed 25634)', () => {
  const mulberry = (a) => () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const rng = mulberry(25634);
  const v = Array.from({ length: 30 }, () => rng());
  const I = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const p0 = transformBrep(revolveProfile({
    id: 's25634_p0',
    profile: [{ kind: 'arc', start: [0, -(5 + v[4] * 6)], center: [0, 0], direction: 'ccw' }, { kind: 'line', start: [0, 5 + v[4] * 6] }],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  }), { matrix: I, offset: [(v[1] - 0.5) * 12, (v[2] - 0.5) * 12, (v[3] - 0.5) * 8] });
  const r1 = 5 + v[10] * 5, r2 = 3 + v[11] * 4, h = 10 + v[12] * 10;
  const p1 = transformBrep(revolveProfile({
    id: 's25634_p1',
    profile: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [r1, 0] },
      { kind: 'line', start: [r2, h * 0.6] },
      { kind: 'line', start: [r1 * 0.7, h] },
      { kind: 'line', start: [0, h] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  }), { matrix: I, offset: [(v[7] - 0.5) * 12, (v[8] - 0.5) * 12, (v[9] - 0.5) * 8] });
  const wx = 8 + v[23] * 12, wy = 8 + v[24] * 12, wz = 8 + v[25] * 12;
  const p2 = transformBrep(createBoxBrep(wx, wy, wz, { id: 's25634_p2' }), {
    matrix: I,
    offset: [(v[20] - 0.5) * 12 - wx / 2, (v[21] - 0.5) * 12 - wy / 2, (v[22] - 0.5) * 8 - wz / 2],
  });

  const u1 = booleanAnalytic(p0, p1, 'union', { id: 's25634_u1' });
  const u2 = booleanAnalytic(u1, p2, 'union', { id: 's25634_u2' });
  const d2 = booleanAnalytic(u1, p2, 'difference', { id: 's25634_d2' });
  const i2 = booleanAnalytic(u1, p2, 'intersection', { id: 's25634_i2' });
  for (const [label, b] of [['u1', u1], ['u2', u2], ['d2', d2], ['i2', i2]]) {
    const rep = checkBrep(b, { strict: true });
    assert.equal(rep.valid, true, `#5124 ${label}: ${rep.issues.join('; ')}`);
    assert.ok(rep.counts.bodies >= 1, `#5124 ${label} bodies`);
    assert.equal(rep.counts.shells, rep.counts.bodies, `#5124 ${label} shells`);
  }
  const vu1 = brepMassProperties(u1, 1, { quadratureSegments: 32 }).volume;
  const vp2 = wx * wy * wz;
  const vU = brepMassProperties(u2, 1, { quadratureSegments: 32 }).volume;
  const vD = brepMassProperties(d2, 1, { quadratureSegments: 32 }).volume;
  const vI = brepMassProperties(i2, 1, { quadratureSegments: 32 }).volume;
  assert.ok(Math.abs((vU + vI) - (vu1 + vp2)) < 1e-4, `#5124 U+I=${vU + vI} vs u1+p2=${vu1 + vp2}`);
  assert.ok(Math.abs((vD + vI) - vu1) < 1e-4, `#5124 D+I=${vD + vI} vs u1=${vu1}`);
});

test('#5143: deep 5-primitive torus ∪ torus ∪ micro(cone) − sphere ∩ SO(3)-rot(box) stitches strictly manifold and conserves volume (seed 32125)', () => {
  const mulberry = (a) => () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const rng = mulberry(32125);
  const I = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const makeTorusAt = (R, r, cx, cy, cz, id) => transformBrep(makeRevolvedTorus(R, r, id), { matrix: I, offset: [cx, cy, cz] });
  const makeConeAt = (rb, rt, h, cx, cy, cz, id) => transformBrep(revolveProfile({
    id,
    profile: [{ kind: 'line', start: [0, 0] }, { kind: 'line', start: [rb, 0] }, { kind: 'line', start: [rt, h] }, { kind: 'line', start: [0, h] }],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  }), { matrix: I, offset: [cx, cy, cz] });
  const makeSphereAt = (r, cx, cy, cz, id) => transformBrep(revolveProfile({
    id,
    profile: [{ kind: 'arc', start: [0, -r], center: [0, 0], direction: 'ccw' }, { kind: 'line', start: [0, r] }],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  }), { matrix: I, offset: [cx, cy, cz] });

  const t0 = makeTorusAt(6 + rng() * 4, 1.8 + rng() * 2, (rng() - 0.5) * 10, (rng() - 0.5) * 10, (rng() - 0.5) * 10, 's32125_t0');
  const t1 = makeTorusAt(6 + rng() * 4, 1.8 + rng() * 2, (rng() - 0.5) * 10, (rng() - 0.5) * 10, (rng() - 0.5) * 10, 's32125_t1');
  const micro = Math.pow(10, -4 + rng() * 2);
  const cone = makeConeAt(5 + rng() * 5, 1 + rng() * 3, 10 + rng() * 10, (rng() - 0.5) * 10 + micro, (rng() - 0.5) * 10 + micro, (rng() - 0.5) * 10, 's32125_cone');
  const sph = makeSphereAt(5 + rng() * 5, (rng() - 0.5) * 10, (rng() - 0.5) * 10, (rng() - 0.5) * 10, 's32125_sph');
  const wx = 12 + rng() * 10, wy = 12 + rng() * 10, wz = 12 + rng() * 10;
  const bxRaw = transformBrep(createBoxBrep(wx, wy, wz, { id: 's32125_bx' }), {
    matrix: I,
    offset: [(rng() - 0.5) * 6 - wx / 2, (rng() - 0.5) * 6 - wy / 2, (rng() - 0.5) * 6 - wz / 2],
  });
  const bx = transformBrep(bxRaw, {
    matrix: axisAngleMat([rng() - 0.5 || 1, rng() - 0.5, rng() - 0.5], (rng() - 0.5) * Math.PI),
    offset: [0, 0, 0],
  }, '_rot');

  const u1 = booleanAnalytic(t0, t1, 'union', { id: 's32125_u1' });
  const u2 = booleanAnalytic(u1, cone, 'union', { id: 's32125_u2' });
  const d3 = booleanAnalytic(u2, sph, 'difference', { id: 's32125_d3' });
  const i4 = booleanAnalytic(d3, bx, 'intersection', { id: 's32125_i4' });
  const u4 = booleanAnalytic(d3, bx, 'union', { id: 's32125_u4' });
  const d4 = booleanAnalytic(d3, bx, 'difference', { id: 's32125_d4' });

  for (const [label, b] of [['u1', u1], ['u2', u2], ['d3', d3], ['i4', i4], ['u4', u4], ['d4', d4]]) {
    const rep = checkBrep(b, { strict: true });
    assert.equal(rep.valid, true, `#5143 ${label}: ${rep.issues.join('; ')}`);
    assert.ok(rep.counts.bodies >= 1, `#5143 ${label} bodies`);
    assert.equal(rep.counts.shells, rep.counts.bodies, `#5143 ${label} shells`);
  }
  const vd3 = brepMassProperties(d3, 1, { quadratureSegments: 32 }).volume;
  const vbx = wx * wy * wz;
  const vU = brepMassProperties(u4, 1, { quadratureSegments: 32 }).volume;
  const vD = brepMassProperties(d4, 1, { quadratureSegments: 32 }).volume;
  const vI = brepMassProperties(i4, 1, { quadratureSegments: 32 }).volume;
  assert.ok(Math.abs((vU + vI) - (vd3 + vbx)) < 1e-3, `#5143 U+I=${vU + vI} vs d3+bx=${vd3 + vbx}`);
  assert.ok(Math.abs((vD + vI) - vd3) < 1e-3, `#5143 D+I=${vD + vI} vs d3=${vd3}`);
});

test('#5158: explicit neighbor cut seeds past an open SSI chain end stay uncovered and stitch strictly manifold (LCG seed 125)', () => {
  const makeLcg = (seed) => { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; };
  const I = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const rot = (b, rng) => transformBrep(b, { matrix: axisAngleMat([rng() - 0.5 || 1, rng() - 0.5, rng() - 0.5], (rng() - 0.5) * Math.PI), offset: [0, 0, 0] }, '_r');
  const mir = (b, rng) => transformBrep(b, { matrix: mirrorMat([1, rng() < 0.5 ? 0 : 1, 0]), offset: [0, 0, 0] }, '_m');
  const tr = (b, ox, oy, oz) => transformBrep(b, { matrix: I, offset: [ox, oy, oz] });
  const kinds = ['box', 'cyl', 'cone', 'sphere', 'torus', 'revolve', 'sweep'];
  const rng = makeLcg(125 * 7919 + 34178);
  const prim = (id) => {
    const k = kinds[Math.floor(rng() * kinds.length)];
    const m = rng() < 0.5 ? Math.pow(10, -4 + rng() * 2) : 0;
    const cx = (rng() - 0.5) * 10 + m, cy = (rng() - 0.5) * 10 + m, cz = (rng() - 0.5) * 8;
    let b;
    if (k === 'box') { const wx = 8 + rng() * 12, wy = 8 + rng() * 12, wz = 8 + rng() * 12; b = tr(createBoxBrep(wx, wy, wz, { id }), cx - wx / 2, cy - wy / 2, cz - wz / 2); }
    else if (k === 'cyl') { const r = 4 + rng() * 5, h = 10 + rng() * 12; b = tr(createCylinderBrep(r, h, { id }), cx, cy, cz - h / 2); }
    else { const R = 6 + rng() * 6, r = 1.8 + rng() * 2.5; b = tr(makeRevolvedTorus(R, r, id), cx, cy, cz); }
    if (rng() < (id === 'o125_0' ? 0.5 : 0.45)) b = mir(b, rng);
    if (rng() < 0.6) b = rot(b, rng);
    return b;
  };
  const b0 = prim('o125_0');
  rng();
  const t1 = prim('o125_1'); const r1 = rng();
  const s1 = booleanAnalytic(b0, t1, r1 < 0.4 ? 'union' : r1 < 0.75 ? 'difference' : 'intersection', { id: 'o125_s1' });
  const t2 = prim('o125_2'); rng();
  const vA = brepMassProperties(s1, 1).volume;
  const vB = brepMassProperties(t2, 1).volume;
  const u2 = booleanAnalytic(s1, t2, 'union', { id: 'o125_u2' });
  const d2 = booleanAnalytic(s1, t2, 'difference', { id: 'o125_d2' });
  const i2 = booleanAnalytic(s1, t2, 'intersection', { id: 'o125_i2' });
  for (const [label, b] of [['u2', u2], ['d2', d2], ['i2', i2]]) {
    const rep = checkBrep(b, { strict: true });
    assert.equal(rep.valid, true, `#5158 ${label}: ${rep.issues.join('; ')}`);
    assert.ok(rep.counts.bodies >= 1, `#5158 ${label} bodies`);
    assert.equal(rep.counts.shells, rep.counts.bodies, `#5158 ${label} shells`);
    assert.equal(fineMeshStats(b).watertight, true, `#5158 ${label} watertight`);
  }
  const vU = brepMassProperties(u2, 1).volume;
  const vD = brepMassProperties(d2, 1).volume;
  const vI = brepMassProperties(i2, 1).volume;
  assert.ok(Math.abs((vU + vI) - (vA + vB)) < 1e-4, `#5158 U+I=${vU + vI} vs A+B=${vA + vB}`);
  assert.ok(Math.abs((vD + vI) - vA) < 1e-4, `#5158 D+I=${vD + vI} vs A=${vA}`);
});

test('#5261: pole-adjacent sphere seam Hermite refinement keeps sweep intersections strictly on-surface (sw_6, sw_54) and handles near-pole vertex (mulberry 24011)', () => {
  const makeLcg = (seed) => { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; };
  const I = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const rot = (b, rng) => transformBrep(b, { matrix: axisAngleMat([rng() - 0.5 || 1, rng() - 0.5, rng() - 0.5], (rng() - 0.5) * Math.PI), offset: [0, 0, 0] }, '_r');
  const mir = (b, rng) => transformBrep(b, { matrix: mirrorMat([1, rng() < 0.5 ? 0 : 1, 0]), offset: [0, 0, 0] }, '_m');
  const tr = (b, ox, oy, oz) => transformBrep(b, { matrix: I, offset: [ox, oy, oz] });
  const makeSphere = (rng, id, m = 0) => {
    const r = 5 + rng() * 6;
    return tr(revolveProfile({
      id,
      profile: [{ kind: 'arc', start: [0, -r], center: [0, 0], direction: 'ccw' }, { kind: 'line', start: [0, r] }],
      axis: { origin: [0, 0], direction: [0, 1] },
      angle: 360,
    }), (rng() - 0.5) * 10 + m, (rng() - 0.5) * 10 + m, (rng() - 0.5) * 8);
  };
  const makeSweep = (rng, id, m = 0) => {
    const r = 2 + rng() * 3, len = 10 + rng() * 12, bend = (rng() - 0.5) * 5;
    const path = { kind: 'curve', id: `${id}_p`, degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [[0, 0, 0], [bend, 0, len * 0.5], [0, bend * 0.5, len]], weights: [1, 1, 1] };
    return tr(sweepSolid({ id, outer: [[-r, -r], [r, -r], [r, r], [-r, r]], path, samples: 6 }), (rng() - 0.5) * 8 + m, (rng() - 0.5) * 8 + m, (rng() - 0.5) * 6 - len * 0.5);
  };
  for (const idx of [6, 54]) {
    const rng = makeLcg(37000 + idx * 73);
    const m0 = Math.pow(10, -4 + rng() * 2), m1 = Math.pow(10, -4 + rng() * 2); rng();
    const curved = rot(mir(makeSphere(rng, `s${idx}`, m0), rng), rng);
    const sw = makeSweep(rng, `sw${idx}`, m1);
    const res = booleanAnalytic(curved, sw, 'intersection', { id: `sw_${idx}` });
    const rep = checkBrep(res, { strict: true });
    assert.equal(rep.valid, true, `#5261 sw_${idx}: ${rep.issues.join('; ')}`);
    assert.ok(rep.maximumEdgeSurfaceGap <= 1e-6, `#5261 sw_${idx} maxEdgeSurfaceGap=${rep.maximumEdgeSurfaceGap}`);
    assert.equal(fineMeshStats(res).watertight, true, `#5261 sw_${idx} watertight`);
    const vA = brepMassProperties(curved, 1).volume, vB = brepMassProperties(sw, 1).volume;
    const vU = brepMassProperties(booleanAnalytic(curved, sw, 'union', { id: `sw_${idx}_u` }), 1).volume;
    const vD = brepMassProperties(booleanAnalytic(curved, sw, 'difference', { id: `sw_${idx}_d` }), 1).volume;
    const vI = brepMassProperties(res, 1).volume;
    assert.ok(Math.abs((vU + vI) - (vA + vB)) < 1e-3, `#5261 sw_${idx} U+I=${vU + vI} vs A+B=${vA + vB}`);
    assert.ok(Math.abs((vD + vI) - vA) < 1e-3, `#5261 sw_${idx} D+I=${vD + vI} vs A=${vA}`);
  }

  // Near-pole stitched vertex (~3.7e-8 mm off pole) keeps exact limit azimuth (mulberry 24011).
  const mulberry = (a) => () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const rng = mulberry(24011);
  const kinds = ['box', 'cyl', 'cone', 'sphere', 'torus', 'revolve'];
  const prim = (id) => {
    const k = kinds[Math.floor(rng() * 6)];
    const cx = (rng() - 0.5) * 12, cy = (rng() - 0.5) * 12, cz = (rng() - 0.5) * 8;
    if (k === 'box') { const wx = 8 + rng() * 12, wy = 8 + rng() * 12, wz = 8 + rng() * 12; return tr(createBoxBrep(wx, wy, wz, { id }), cx - wx / 2, cy - wy / 2, cz - wz / 2); }
    if (k === 'cyl') { const r = 4 + rng() * 5, h = 10 + rng() * 12; return tr(createCylinderBrep(r, h, { id }), cx, cy, cz - h / 2); }
    if (k === 'cone') { const rb = 5 + rng() * 6, rt = 1 + rng() * 3, h = 10 + rng() * 12; return tr(revolveProfile({ id, profile: [{ kind: 'line', start: [0, 0] }, { kind: 'line', start: [rb, 0] }, { kind: 'line', start: [rt, h] }, { kind: 'line', start: [0, h] }], axis: { origin: [0, 0], direction: [0, 1] }, angle: 360 }), cx, cy, cz); }
    if (k === 'sphere') { const r = 5 + rng() * 6; return tr(revolveProfile({ id, profile: [{ kind: 'arc', start: [0, -r], center: [0, 0], direction: 'ccw' }, { kind: 'line', start: [0, r] }], axis: { origin: [0, 0], direction: [0, 1] }, angle: 360 }), cx, cy, cz); }
    if (k === 'torus') { const R = 6 + rng() * 6, r = 1.8 + rng() * 2.5; return tr(makeRevolvedTorus(R, r, id), cx, cy, cz); }
    const r1 = 5 + rng() * 5, r2 = 3 + rng() * 4, h = 10 + rng() * 10;
    return tr(revolveProfile({ id, profile: [{ kind: 'line', start: [0, 0] }, { kind: 'line', start: [r1, 0] }, { kind: 'line', start: [r2, h * 0.6] }, { kind: 'line', start: [r1 * 0.7, h] }, { kind: 'line', start: [0, h] }], axis: { origin: [0, 0], direction: [0, 1] }, angle: 360 }), cx, cy, cz);
  };
  let cur = prim('s24011_0');
  const nOps = 2 + Math.floor(rng() * 2);
  for (let i = 1; i <= nOps; i++) {
    let tool = prim(`s24011_${i}`);
    if (rng() < 0.30) tool = rot(tool, rng);
    else if (rng() < 0.25) tool = mir(tool, rng);
    const mode = rng() < 0.55 ? 'union' : (rng() < 0.85 ? 'difference' : 'intersection');
    cur = booleanAnalytic(cur, tool, mode, { id: `s24011_o${i}` });
    const rep = checkBrep(cur, { strict: true });
    assert.equal(rep.valid, true, `#5261 mulberry 24011 step ${i}: ${rep.issues.join('; ')}`);
  }
});

test('#5114: 2-edge same-surface revolution seam-lens sliver merges into sibling patch without tolerance inflation (rc_59)', () => {
  const makeLcg = (seed) => { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; };
  const I = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const rot = (b, rng) => transformBrep(b, { matrix: axisAngleMat([rng() - 0.5 || 1, rng() - 0.5, rng() - 0.5], (rng() - 0.5) * Math.PI), offset: [0, 0, 0] }, '_r');
  const mir = (b, rng) => transformBrep(b, { matrix: mirrorMat([1, rng() < 0.5 ? 0 : 1, 0]), offset: [0, 0, 0] }, '_m');
  const tr = (b, ox, oy, oz) => transformBrep(b, { matrix: I, offset: [ox, oy, oz] });
  const rng = makeLcg(10000 + 59 * 131);
  const mA = Math.pow(10, -4 + rng() * 2), mB = Math.pow(10, -4 + rng() * 2);
  const r1 = 5 + rng() * 5, r2 = 3 + rng() * 4, h = 10 + rng() * 10;
  const a = rot(mir(tr(revolveProfile({
    id: 'r59',
    profile: [{ kind: 'line', start: [0, 0] }, { kind: 'line', start: [r1, 0] }, { kind: 'line', start: [r2, h * 0.6] }, { kind: 'line', start: [r1 * 0.7, h] }, { kind: 'line', start: [0, h] }],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  }), (rng() - 0.5) * 10 + mA, (rng() - 0.5) * 10 + mA, (rng() - 0.5) * 8), rng), rng);
  const rb = 5 + rng() * 6, rt = 1 + rng() * 3, hc = 10 + rng() * 12;
  const b = rot(mir(tr(revolveProfile({
    id: 'c59',
    profile: [{ kind: 'line', start: [0, 0] }, { kind: 'line', start: [rb, 0] }, { kind: 'line', start: [rt, hc] }, { kind: 'line', start: [0, hc] }],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  }), (rng() - 0.5) * 10 + mB, (rng() - 0.5) * 10 + mB, (rng() - 0.5) * 8), rng), rng);

  const vA = brepMassProperties(a, 1).volume, vB = brepMassProperties(b, 1).volume;
  const vols = {};
  for (const op of ['union', 'difference', 'intersection']) {
    const res = booleanAnalytic(a, b, op, { id: `rc59_${op[0]}` });
    const rep = checkBrep(res, { strict: true });
    assert.equal(rep.valid, true, `#5114 rc_59 ${op}: ${rep.issues.join('; ')}`);
    assert.equal(rep.issues.some(iss => iss.includes('sliver')), false, `#5114 rc_59 ${op} sliver`);
    assert.ok(rep.maximumEdgeSurfaceGap <= 1e-6, `#5114 rc_59 ${op} maxGap=${rep.maximumEdgeSurfaceGap}`);
    assert.ok(res.edges.every(e => e.tolerance <= 1e-6 + 1e-12), `#5114 rc_59 ${op} edge tol inflated`);
    const { watertight, volFine } = fineMeshStats(res);
    assert.equal(watertight, true, `#5114 rc_59 ${op} watertight`);
    vols[op] = brepMassProperties(res, 1).volume;
    assert.ok(vols[op] > 0 && Math.abs(volFine - vols[op]) / vols[op] < 1e-2, `#5114 rc_59 ${op} fine=${volFine} vs mp=${vols[op]}`);
  }
  assert.ok(Math.abs((vols.union + vols.intersection) - (vA + vB)) < 1e-4, `#5114 U+I=${vols.union + vols.intersection} vs A+B=${vA + vB}`);
  assert.ok(Math.abs((vols.difference + vols.intersection) - vA) < 1e-4, `#5114 D+I=${vols.difference + vols.intersection} vs A=${vA}`);
});
