import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { polygonAreaSign, roundedZeroAreaHull } from '../src/polygon-area.js';
import { checkedProjectedFills } from '../src/fill-selection.js';
import { buildBooleanCase } from '../examples/boolean-fixtures.js';
import { projectFourViews, renderSvg } from '../src/index.js';

const witness: [number, number][] = [[7.354236206954936, 11.414190210477996], [7.28803212062967, 11.282665280290846], [7.288032120629669, 11.282665280290844]];
test('represented nonzero sliver keeps its exact orientation under cyclic order and reversal', () => {
  // Independent binary64 integer oracle: doubled area = 994442607242 * 2^-100 > 0.
  for (let offset = 0; offset < witness.length; offset++) {
    const polygon = [...witness.slice(offset), ...witness.slice(0, offset)];
    assert.equal(polygonAreaSign(polygon), 1); assert.equal(polygonAreaSign([...polygon].reverse()), -1);
    assert.equal(polygonAreaSign(polygon.map(([x, y]) => [x - 7, y - 11])), 1);
    const normalized = checkedProjectedFills([{ color: '#dbeafe', polygons: [polygon] }])[0].polygons[0];
    assert.equal(normalized.length, 3); assert.equal(polygonAreaSign(normalized), 1);
  }
  assert.equal(polygonAreaSign([[0, 0], [1, 1], [2, 2]]), 0);
  assert.equal(polygonAreaSign([[1e9, 1e9], [1e9 + 2, 1e9], [1e9, 1e9 + 1]]), 1);
  assert.throws(() => checkedProjectedFills([{ color: '#dbeafe', polygons: [[[0, 0], [1, 1], [2, 2]]] }]), /nonzero area/);
});

test('actual facet-union top fill retains the two nonzero rounded-back slivers', () => {
  const fixture = buildBooleanCase('facet-union'), document = projectFourViews([fixture.brep], { fills: fixture.fillSelections, segmentsPerQuarter: 12 });
  const polygons = document.views.find(view => view.id === 'top')!.fills![0].polygons;
  const coordinateSet = (polygon: readonly (readonly [number, number])[]) => polygon.map(point => point.join(',')).sort().join('|');
  const otherWitness: [number, number][] = [[7.28803212062967, 11.282665280290846], [7.354236206954935, 11.414190210477994], [7.354236206954936, 11.414190210477996]];
  for (const triangle of [witness, otherWitness]) assert.ok(polygons.some(polygon => coordinateSet(polygon) === coordinateSet(triangle)), 'actual nonzero triangle coordinates survive canonicalization');
  for (const view of document.views) for (const fill of view.fills ?? []) for (const polygon of fill.polygons) assert.ok(polygon.length >= 3 && polygonAreaSign(polygon) > 0);
  assert.doesNotThrow(() => renderSvg(document, { width: 1000, height: 1000, padding: 40 }));
});

test('the actual reducer affine-rounding bowtie retains its certified convex vertex envelope', () => {
  // Captured target37619: source is exactly convex; world multiply/add creates
  // a crossing ring whose two nonempty lobes cancel in signed area.
  const source: [number, number][] = [[.27769594547652,.1237038743203363],[.27769594547652,.12370387432033628],[.27780275106666674,.12381080290661485],[.2778027510666667,.12381080290661482]];
  const world: [number, number][] = [[136.8088607118093,63.86350337730987],[136.8088607118093,63.86350337730986],[136.83373769728507,63.888409010845905],[136.83373769728507,63.8884090108459]];
  assert.equal(polygonAreaSign(source), 1); assert.equal(polygonAreaSign(world), 0);
  let work = 0; const charge = (amount: number) => { work += amount; };
  const key = (polygon: readonly (readonly [number, number])[]) => polygon.map(point => point.join(',')).sort();
  for (const [input, output] of [[source, world], [[...source].reverse(), [...world].reverse()], [source.map(([x,y]) => [-x,y] as [number,number]), world.map(([x,y]) => [-x,y] as [number,number])]]) {
    const hull = roundedZeroAreaHull(input, output, charge);
    assert.equal(hull.length, 4); assert.equal(polygonAreaSign(hull), 1);
    assert.deepEqual(key(hull), key(output), 'only the existing represented coordinates are used');
    assert.doesNotThrow(() => checkedProjectedFills([{ color: '#fed7aa', polygons: [hull] }]));
  }
  assert.ok(work > 0 && work < 1000, 'repair is charged against the existing work budget');
  assert.deepEqual(roundedZeroAreaHull(source, [[0,0],[1,1],[2,2]], charge), []);
  assert.throws(() => roundedZeroAreaHull([[0,0],[1,1],[0,1],[1,0]], world, charge), /convex source/);
  assert.throws(() => roundedZeroAreaHull([[0,0],[2,0],[.5,.5],[0,2]], world, charge), /nonconvex source/);
  assert.throws(() => checkedProjectedFills([{ color: '#fed7aa', polygons: [world] }]), /nonzero area/, 'arbitrary manual self-crossings are still refused');
});
