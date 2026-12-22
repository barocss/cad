import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, tessellateBrep, checkOutput, massPropertiesOf, revolveProfile, booleanAnalytic, transformBrep, checkBrep, brepMassProperties, finishBrepEdges } from '../dist/index.js';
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
