import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, brepMassProperties, evaluateCadPart, outputOf } from '@barocss/cad';
import { connectorRowProblem, connectorSectionArea, connectorFrame } from '../src/index.ts';
import { registerCadPartsOperations } from '../src/registry.ts';

registerCadPartsOperations();

// R12c.7 (D162): section tables and connector envelopes. The section rows are test rows flagged estimates; the
// connector row is D139's U1 (Wikipedia, "USB hardware": the USB-C receptacle opening 8.34 × 2.56, 6.2 deep; the plug
// body 8.25 × 2.4 × 6.51), a test row citing it, not a built-in. Oracles written here:
// - a rounded rectangular tube's area w·h − (4 − π)r_o² − ((w − 2t)(h − 2t) − (4 − π)r_i²), a member's volume A·L;
// - a stadium's area (w − h)h + πh²/4, the opening's removal A·depth; S0's gaps 0.045 and 0.080, the 0.31 it stands out;
// - a square-cornered body in a stadium opening: the corners beyond the round ends, ∫ 2(h_b/2 − √(r² − (x − a)²)) dx
//   over each end (Simpson), times the depth inside the panel — its overlap, the declared fit refused.

const near = (got, want, abs, what) => assert.ok(Math.abs(got - want) <= abs, `${what}: ${got} vs ${want} (±${abs})`);
const vol = b => brepMassProperties(b, 1, { quadratureSegments: 16 }).volume;
const D = f => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: f });
const U1 = { id: 'usb-c', name: 'USB-C receptacle opening', opening: { shape: 'stadium', width: 8.34, height: 2.56, depth: 6.2 }, body: { shape: 'stadium', width: 8.25, height: 2.4, length: 6.51 }, keepOut: { margin: 1, depth: 15 }, source: 'U1 (D139): Wikipedia, "USB hardware", the connector dimensions table' };
const PANEL = [{ id: 'ps', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 20] }, { id: 'p', kind: 'extrude', sketch: 'ps', height: 10 }];
const stadium = (w, h) => (w - h) * h + Math.PI * h * h / 4;

test('R12c.7 connector rows checked: a source or an estimate, shapes, a body no larger than its opening, a keep-out', () => {
  assert.equal(connectorRowProblem(U1), null);
  const bad = (r, re) => assert.match(String(connectorRowProblem(r)), re);
  bad({ ...U1, source: undefined }, /never neither/); bad({ ...U1, opening: { ...U1.opening, shape: 'oval' } }, /stadium, rect or round/);
  bad({ ...U1, opening: { ...U1.opening, width: 2 } }, /width 2 is at least its height/); bad({ ...U1, body: { ...U1.body, width: 9 } }, /larger than its opening/);
  bad({ ...U1, keepOut: { margin: 1 } }, /keepOut must be/); bad({ ...U1, pins: 24 }, /unknown field pins/);
  near(connectorSectionArea(U1.opening), stadium(8.34, 2.56), 1e-12, 'stadium area');
  near(connectorSectionArea({ shape: 'rect', width: 10, height: 4, cornerRadius: 1 }), 40 - (4 - Math.PI), 1e-12, 'rounded rect');
});

test('R12c.7 U1\'s USB-C opening in a panel\'s top: the removal A·6.2, the body seated (A_b·6.51), the gaps 0.045 and 0.080, 0.31 standing out, touching nothing; the keep-out in front of it; turned 90°', () => {
  const s = evaluateCadPart(D([...PANEL, { id: 'o', kind: 'connector-opening', target: 'p', face: 'p.top', row: U1, center: [20, 10, 10] }, { id: 'b', kind: 'connector-body', opening: 'o' }]));
  const o = outputOf(s, 'o'), b = outputOf(s, 'b'), r = o.connector;
  assert.equal(checkBrep(o.brep).valid, true); assert.equal(checkBrep(b.brep).valid, true);
  near(vol(o.brep), 8000 - stadium(8.34, 2.56) * 6.2, 1e-7, 'the panel less the opening'); near(vol(b.brep), stadium(8.25, 2.4) * 6.51, 1e-9, 'the body');
  near(r.body.gapWidth, 0.045, 1e-12, 'gap across the width'); near(r.body.gapHeight, 0.08, 1e-12, 'gap across the height'); near(r.body.standsOut, 0.31, 1e-12, 'stands out');
  assert.equal(b.connectorBody.overlap, 0);
  // The body's top at z 10 − 6.2 + 6.51.
  const zs = b.brep.vertices.map(v => v.point[2]); near(Math.max(...zs), 10.31, 1e-9, 'its top'); near(Math.min(...zs), 3.8, 1e-9, 'its bottom');
  // (From the body's front, 0.31 out of the face: the plug fills the space up to there.)
  assert.deepEqual(r.keepOut.frame.origin.map(x => Math.round(x * 1e9) / 1e9), [20 - 10.25 / 2, 10 - 4.4 / 2, 10.31]);
  assert.deepEqual([r.keepOut.frame.normal, r.keepOut.frame.xAxis, r.keepOut.size, r.keepOut.clearance], [[0, 0, 1], [1, 0, 0], [10.25, 4.4, 15], 0]);
  assert.equal(r.source, U1.source); assert.equal(r.estimate, false);
  const turned = outputOf(evaluateCadPart(D([...PANEL, { id: 'o', kind: 'connector-opening', target: 'p', face: 'p.top', row: U1, center: [20, 10, 10], rotation: 90 }])), 'o').connector;
  near(turned.frame.x[1], 1, 1e-12, 'x along world Y'); near(turned.keepOut.frame.origin[0], 20 + 4.4 / 2, 1e-12, 'the keep-out turned');
  const f = connectorFrame([0, 0, 0], [1, 0, 0]); assert.deepEqual([f.x, f.z], [[0, 1, 0], [1, 0, 0]]);
});

test('R12c.7 refusals: a square-cornered body in a stadium opening overlaps the panel by its corners beyond the round ends (CONNECTOR_FIT, the overlap by Simpson); an opening off its face or on a curved face (CONNECTOR_PLACEMENT)', () => {
  const sq = { ...U1, body: { shape: 'rect', width: 8.25, height: 2.4, length: 6.51 } };
  // Each end: x from a = (8.34 − 2.56)/2 to the body's half-width 4.125, the body's |y| ≤ 1.2 outside the end's circle (r 1.28).
  const a = (8.34 - 2.56) / 2, r = 1.28, f = x => 2 * Math.max(0, 1.2 - Math.sqrt(Math.max(0, r * r - (x - a) ** 2)));
  let A = 0; const N = 20000, h = (4.125 - a) / N; for (let i = 0; i < N; i++) { const x = a + i * h; A += h / 6 * (f(x) + 4 * f(x + h / 2) + f(x + h)); }
  const want = 2 * A * 6.2;
  assert.throws(() => outputOf(evaluateCadPart(D([...PANEL, { id: 'o', kind: 'connector-opening', target: 'p', face: 'p.top', row: sq, center: [20, 10, 10] }, { id: 'b', kind: 'connector-body', opening: 'o' }])), 'b'), e => {
    const m = /\[CONNECTOR_FIT\] the body overlaps the panel by ([\d.]+) mm³/.exec(e.message); return (e.details?.category ?? e.code) === 'GEOMETRY' && m && Math.abs(Number(m[1]) - want) < 1e-5;
  }, String(want));
  assert.throws(() => outputOf(evaluateCadPart(D([...PANEL, { id: 'o', kind: 'connector-opening', target: 'p', face: 'p.top', row: U1, center: [2, 10, 10] }])), 'o'), e => (e.details?.category ?? e.code) === 'GEOMETRY' && /\[CONNECTOR_PLACEMENT\] the opening runs off the face/.test(e.message));
  assert.throws(() => outputOf(evaluateCadPart(D([...PANEL, { id: 'o', kind: 'connector-opening', target: 'p', face: 'p.top', row: U1, center: [20, 10, 9] }])), 'o'), e => /off the face's plane/.test(e.message));
  const cyl = [{ id: 'cs', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 }, { id: 'c', kind: 'extrude', sketch: 'cs', height: 20 }];
  assert.throws(() => outputOf(evaluateCadPart(D([...cyl, { id: 'o', kind: 'connector-opening', target: 'c', face: 'c.side0', row: U1, center: [10, 0, 10] }])), 'o'), e => /\[CONNECTOR_PLACEMENT\] c\.side0 is not flat/.test(e.message));
  assert.throws(() => outputOf(evaluateCadPart(D([...PANEL, { id: 'o', kind: 'connector-opening', target: 'p', face: 'p.top', row: { ...U1, source: undefined }, center: [20, 10, 10] }])), 'o'), e => (e.details?.category ?? e.code) === 'INPUT' && /\[INVALID_INPUT\]/.test(e.message));
});
