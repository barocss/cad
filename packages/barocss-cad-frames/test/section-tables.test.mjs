import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, brepMassProperties, evaluateCadPart, outputOf, polygonSectionProperties } from '@barocss/cad';
import { frameSection, sectionTableProblem, lookupSection, registerCadFramesOperations } from '../src/index.ts';

registerCadFramesOperations();

const near = (got, want, abs, what) => assert.ok(Math.abs(got - want) <= abs, `${what}: ${got} vs ${want} (±${abs})`);
const vol = b => brepMassProperties(b, 1, { quadratureSegments: 16 }).volume;
const D = f => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: f });
const RHS = { id: 'rhs-a', kind: 'rect-tube', estimate: true, rows: [{ size: '40x40x3', width: 40, height: 40, wall: 3, outerRadius: 6, innerRadius: 3 }, { size: '60x40x4', width: 60, height: 40, wall: 4, outerRadius: 8, innerRadius: 4, source: 'a test row with its own source' }] };
const TSLOT_ROW = { size: 'T20-test', cellSize: 20, cells: 1, openSlots: 4, opening: 6.2, lip: 1.8, undercut: 11, depth: 6.1, bore: 4.2 };
const TSLOT_TABLE = { id: 'tslot-test', kind: 'tslot', source: 'test geometry only; no standards claim', rows: [TSLOT_ROW] };

test('R12c.7 section tables: checked whole — a source or an estimate per size (its own or the table\'s), every dimension, no unknown field, a size that builds; a lookup, and a miss naming the sizes', () => {
  assert.equal(sectionTableProblem(RHS), null);
  const bad = (t, re) => assert.match(String(sectionTableProblem(t)), re);
  bad({ ...RHS, estimate: undefined }, /size 40x40x3: cite its source or say estimate: true — never neither/);
  bad({ ...RHS, kind: 'future-section' }, /kind must be rect-tube/);
  bad({ ...RHS, rows: [{ ...RHS.rows[0] }, { ...RHS.rows[0] }] }, /size 40x40x3 is listed twice/);
  bad({ ...RHS, rows: [{ size: 'x', width: 40, height: 40, wall: 3 }] }, /size x: outerRadius is missing/);
  bad({ ...RHS, rows: [{ ...RHS.rows[0], colour: 'red' }] }, /unknown field colour/);
  bad({ ...RHS, rows: [{ ...RHS.rows[0], wall: 25 }] }, /size 40x40x3: /);
  bad({ ...RHS, rows: [] }, /at least one size/);
  const a = lookupSection(RHS, '40x40x3'), b = lookupSection(RHS, '60x40x4');
  assert.deepEqual([a.estimate, b.estimate, b.source], [true, false, 'a test row with its own source']);
  assert.match(lookupSection(RHS, '50x50x5').miss, /has no size 50x50x5 \(sizes: 40x40x3, 60x40x4\)/);
});

test('R12c.7 a frame member on a table\'s size: its volume A·L by the rounded tube\'s closed form; the label names the table, the size and the estimate; [SECTION_TABLE] and [SECTION_TABLE_MISS]', () => {
  const A = (w, h, t, ro, ri) => w * h - (4 - Math.PI) * ro * ro - ((w - 2 * t) * (h - 2 * t) - (4 - Math.PI) * ri * ri);
  const m = size => outputOf(evaluateCadPart(D([{ id: 'm', kind: 'frame-member', section: { kind: 'table', table: RHS, size }, start: [0, 0, 0], end: [0, 0, 300] }])), 'm');
  const one = m('40x40x3'), two = m('60x40x4');
  assert.equal(checkBrep(one.brep).valid, true);
  near(vol(one.brep), A(40, 40, 3, 6, 3) * 300, 1e-6 * 133200, 'A·L 40x40x3'); near(vol(two.brep), A(60, 40, 4, 8, 4) * 300, 1e-6 * 300000, 'A·L 60x40x4');
  assert.match(one.member.section, /^rhs-a 40x40x3, an estimate: rect-tube 40 × 40 × 3/);
  assert.match(two.member.section, /^rhs-a 60x40x4 \(a test row with its own source\): rect-tube 60 × 40 × 4/);
  assert.throws(() => m('50x50x5'), e => (e.details?.category ?? e.code) === 'PARAMETER' && /\[SECTION_TABLE_MISS\] section: the section table rhs-a has no size 50x50x5/.test(e.message));
  assert.throws(() => outputOf(evaluateCadPart(D([{ id: 'm', kind: 'frame-member', section: { kind: 'table', table: { ...RHS, estimate: undefined }, size: '40x40x3' }, start: [0, 0, 0], end: [0, 0, 300] }])), 'm'), e => (e.details?.category ?? e.code) === 'PARAMETER' && /\[SECTION_TABLE\] section table rhs-a size 40x40x3: cite its source/.test(e.message));
});

test('R7 T-slot row cellSize preserves the string name, numeric section size, provenance and physical volume', () => {
  for (const cells of [1, 2]) {
    const row = { ...TSLOT_ROW, cells }, table = { ...TSLOT_TABLE, rows: [row] };
    assert.equal(sectionTableProblem(table), null);
    const found = lookupSection(table, 'T20-test');
    assert.equal(found.spec.size, 20); assert.equal(found.source, TSLOT_TABLE.source); assert.equal(found.estimate, false);
    assert.equal(table.rows[0].size, 'T20-test'); assert.equal(table.rows[0].cellSize, 20);
    const feature = { id: 'm', kind: 'frame-member', section: { kind: 'table', table, size: 'T20-test' }, start: [0, 0, 0], end: [0, 0, 250] };
    const built = outputOf(evaluateCadPart(D([feature])), 'm');
    const slots = cells === 1 ? 4 : 6;
    const area = cells * 20 * 20 - slots * (6.2 * 6.1 + (11 - 6.2) ** 2 / 4) - cells * Math.PI * 4.2 ** 2 / 4;
    near(vol(built.brep), area * 250, 1e-9 * area * 250, 'T-slot area times length');
    assert.equal(checkBrep(built.brep).valid, true);
    const estimate = lookupSection({ ...table, source: undefined, estimate: true }, 'T20-test');
    assert.equal(estimate.estimate, true); assert.equal(estimate.source, undefined);
    assert.deepEqual(estimate.spec, found.spec);
    const saved = JSON.parse(JSON.stringify(D([feature])));
    assert.equal(saved.features[0].section.table.rows[0].cellSize, 20);
    assert.equal(Object.hasOwn(saved.features[0].section.table.rows[0], 'sizeMM'), false);
  }
});

test('R7 T-slot old sizeMM is refused with cellSize guidance, without an alias', () => {
  const { cellSize, ...rest } = TSLOT_ROW, legacy = { ...TSLOT_TABLE, rows: [{ ...rest, sizeMM: cellSize }] };
  assert.match(String(sectionTableProblem(legacy)), /unknown field sizeMM.*cellSize/);
  const feature = { id: 'm', kind: 'frame-member', section: { kind: 'table', table: legacy, size: 'T20-test' }, start: [0, 0, 0], end: [0, 0, 250] };
  assert.throws(() => evaluateCadPart(D([feature])), e => (e.details?.category ?? e.code) === 'FORMAT' && /sizeMM is not a field.*it is cellSize/.test(e.message));
  assert.match(String(sectionTableProblem({ ...TSLOT_TABLE, rows: [rest] })), /cellSize is missing/);
});

test('K5 cross-check: frameSection rectangular tube matches polygonSectionProperties area and centroid', () => {
  const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  const fr = frameSection({ kind: 'rect-tube', width: 60, height: 40, wall: 3, outerRadius: 0 });
  const [x0, y0] = fr.box.min, [x1, y1] = fr.box.max;
  const poly = polygonSectionProperties([rect(x0, y0, x1, y1), rect(x0 + 3, y0 + 3, x1 - 3, y1 - 3)]);
  near(poly.area, fr.area, 1e-13 * fr.area, 'FR area');
  near(poly.centroid[0], fr.centroid[0], 1e-12, 'FR cx');
  near(poly.centroid[1], fr.centroid[1], 1e-12, 'FR cy');
});
