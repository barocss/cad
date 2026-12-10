import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import test from 'node:test';
import assert from 'node:assert/strict';
import { binary64Dyadic } from '@barocss/cad';
import { checkedProjectedFills } from '../src/fill-selection.js';
import { polygonAreaSign, removeExactPolygonSpurs } from '../src/polygon-area.js';
import { projectGeometryFourViews, renderSvg } from '../src/index.js';
import { buildMixedChain } from '../examples/mixed-chain-fixture.js';

type XY = [number, number];
// Actual front-view target11 from the native-pattern + trimmed-sheet scene.
// Both its normalized clipping source and world output contain A,B,C,D,B.
const world: XY[] = [[2.4269032150981253,4.600371936796499],[2.4269032150981253,4.600371936796497],[2.439805311826216,4.550056255126912],[2.439805311826216,4.550056255126913],[2.4269032150981253,4.600371936796497]];
const source: XY[] = [[-.2698746119961882,.06667284476044641],[-.2698746119961882,.0666728447604464],[-.26963568682197364,.06574108279477647],[-.26963568682197364,.06574108279477649],[-.2698746119961882,.0666728447604464]];
function exactArea(polygon: readonly XY[]): string {
  const parts = polygon.map(p => p.map(binary64Dyadic)); let k = 0;
  for (const p of parts) for (const q of p) k = Math.max(k, q.k);
  const ints = parts.map(p => p.map(q => q.m << BigInt(k - q.k))); let n = 0n, exponent = 2 * k;
  for (let i = 0; i < ints.length; i++) { const a = ints[i], b = ints[(i + 1) % ints.length]; n += a[0] * b[1] - a[1] * b[0]; }
  if (n === 0n) return '0'; while (exponent > 0 && n % 2n === 0n) { n /= 2n; exponent--; }
  return `${n}/2^${exponent}`;
}
/** Exact directed edge-chain equality proves cancellation at every non-boundary point. */
function boundaryChain(polygon: readonly XY[]): [string, number][] {
  const edges = new Map<string, number>();
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i].join(','), b = polygon[(i + 1) % polygon.length].join(','); if (a === b) continue;
    const key = a < b ? `${a}|${b}` : `${b}|${a}`; edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
  }
  return [...edges].filter(([, value]) => value !== 0).sort(([a], [b]) => a.localeCompare(b));
}
const key = (polygon: readonly (readonly [number, number])[]) => polygon.map(p => p.join(',')).sort().join('|');

test('the actual nonzero source/world spur retains its exact winding boundary under every cyclic order and reversal', () => {
  let work = 0; const charge = (amount: number) => { work += amount; };
  for (const original of [source, world]) for (let i = 0; i < original.length; i++) for (const reversed of [false, true]) {
    const input = [...original.slice(i), ...original.slice(0, i)]; if (reversed) input.reverse(); const before = JSON.stringify(input);
    const result = removeExactPolygonSpurs(input, charge);
    assert.equal(result.length, 3); assert.equal(polygonAreaSign(result), reversed ? -1 : 1);
    assert.equal(exactArea(result), exactArea(input)); assert.deepEqual(boundaryChain(result), boundaryChain(input));
    assert.equal(JSON.stringify(input), before); assert.ok(result.every(point => input.includes(point)), 'no new coordinate is invented');
    assert.doesNotThrow(() => checkedProjectedFills([{ color: '#dcfce7', polygons: [result] }]));
  }
  assert.ok(work > 0 && work < 10000);
  assert.throws(() => checkedProjectedFills([{ color: '#dcfce7', polygons: [world] }]), /repeat vertices/, 'manual input validation remains strict');
});

test('multiple exact spurs and duplicate endpoints cancel while nonzero loops and self-crossings remain', () => {
  const triangle: XY[] = [[0, 0], [2, 0], [0, 2]], spurs: XY[] = [[0, 0], [-1, 1], [0, 0], [2, 0], [0, 2], [1, 3], [0, 2], [0, 0]];
  const result = removeExactPolygonSpurs(spurs, () => {}); assert.deepEqual(result, triangle); assert.deepEqual(boundaryChain(result), boundaryChain(spurs));
  assert.deepEqual(removeExactPolygonSpurs([[0, 0], [0, 0], [2, 0], [0, 2], [0, 0]], () => {}), triangle);
  const loops: XY[] = [[0, 0], [2, 0], [0, 2], [0, 0], [-2, 0], [0, -2]], crossing: XY[] = [[0, 0], [2, 2], [0, 2], [2, 0]];
  for (const invalid of [loops, crossing]) { const unchanged = removeExactPolygonSpurs(invalid, () => {}); assert.deepEqual(unchanged, invalid); assert.throws(() => checkedProjectedFills([{ color: '#dcfce7', polygons: [unchanged] }])); }
  const budget = new Error('vertex budget'); assert.throws(() => removeExactPolygonSpurs(spurs, () => { throw budget; }), error => error === budget);
});

test('the actual mixed native-pattern scene emits the nonzero triangle and renders its four vector views', () => {
  const fixture = buildMixedChain(), before = JSON.stringify(fixture.items), document = projectGeometryFourViews(fixture.items, { fills: fixture.fills, segmentsPerQuarter: 12 });
  const expected = key([world[1], world[2], world[3]]), front = document.views.find(view => view.id === 'front')!;
  assert.ok(front.fills?.some(fill => fill.polygons.some(polygon => key(polygon) === expected)), 'the actual nonzero B,C,D triangle survives, independent of polygon order');
  for (const view of document.views) assert.doesNotThrow(() => checkedProjectedFills(view.fills ?? []));
  assert.doesNotThrow(() => renderSvg(document, { width: 1000, height: 1000, padding: 40, hiddenLines: false }));
  assert.equal(JSON.stringify(fixture.items), before);
});
