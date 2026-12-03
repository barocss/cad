import test from 'node:test';
import assert from 'node:assert/strict';
import type { PartInstance, StudioDoc } from '@barocss/cad-model/doc';
import { rectanglePart } from '@barocss/cad-model/doc';
import {
  flattenModelTree, modelTreeIndex, parentRowIndex,
  MODEL_TREE_ROW_PX, type ModelTreeInput,
} from '../src/ui/modelTree/modelTreeModel';
import {
  buildPrefixSums, computeVirtualWindow, computeVirtualWindowFromPrefix,
  MAX_SAFE_SCROLL_HEIGHT_PX, OUTLINER_ROW_HEIGHT_PX, type VirtualWindowRange, rowIndexAtOffset, scrollTopToRevealRow,
} from '../src/ui/useVirtualWindow';

/**
 * The original linear-scan range calculator (O(n) per update). Kept as the reference the binary-search version is
 * tested against; production code uses computeVirtualWindow / computeVirtualWindowFromPrefix.
 */
function computeVirtualWindowLinear(
  heights: readonly number[],
  scrollOffsetPx: number,
  viewportSpanPx: number,
  overscanPx: number,
): VirtualWindowRange {
  const count = heights.length;
  if (count === 0) {
    return { startIndex: 0, endIndex: 0, topSpacerPx: 0, bottomSpacerPx: 0, totalPx: 0 };
  }
  const viewSpan = Math.max(OUTLINER_ROW_HEIGHT_PX, viewportSpanPx);
  const startTarget = Math.max(0, scrollOffsetPx - overscanPx);
  const endTarget = Math.max(viewSpan, scrollOffsetPx + viewSpan + overscanPx);

  let y = 0;
  let startIndex = count;
  let topSpacerPx = 0;
  let endIndex = count;
  let endPx = 0;

  for (let i = 0; i < count; i++) {
    const h = heights[i];
    const nextY = y + h;
    if (startIndex === count && nextY > startTarget) {
      startIndex = i;
      topSpacerPx = y;
    }
    if (nextY >= endTarget && endIndex === count) {
      endIndex = i + 1;
      endPx = nextY;
    }
    y = nextY;
  }

  const totalPx = y;
  if (startIndex === count) {
    startIndex = Math.max(0, count - 1);
    topSpacerPx = Math.max(0, totalPx - heights[startIndex]);
  }
  if (endIndex === count) {
    endPx = totalPx;
  }
  if (endIndex < startIndex) {
    endIndex = startIndex;
    endPx = topSpacerPx;
  }
  return {
    startIndex,
    endIndex,
    topSpacerPx,
    bottomSpacerPx: Math.max(0, totalPx - endPx),
    totalPx,
  };
}

const NONE: readonly never[] = [];
function input(over: Partial<ModelTreeInput>): ModelTreeInput {
  return {
    bodies: NONE, fresh: true, expandedBodies: new Set(), bodySteps: () => [0, 1],
    planes: NONE, sketches: NONE, skeletons: NONE, instances: NONE, openPaths: new Set(), singleSelectedInstance: null,
    cuts: NONE, direct: NONE, ...over,
  };
}
const part = (id: string, name: string, doc: StudioDoc, extra: Partial<PartInstance> = {}): PartInstance =>
  ({ id, name, doc, position: [0, 0, 0], rotation: [0, 0, 0], ...extra });

test('flattenModelTree orders sections and nests expanded body steps under their body', () => {
  const rows = flattenModelTree(input({
    bodies: [{ key: 'b0' }, { key: 'b1' }, { key: 'b2' }],
    expandedBodies: new Set(['b1']),
    bodySteps: i => (i === 1 ? [3, 4, 5] : [9]),
    planes: [7], sketches: [0, 2], skeletons: [{ key: 'sk1' }],
    direct: [{ id: 'c1' }],
    sectionViews: { views: [{ id: 'v1' }], adding: true },
    canvases: [{ id: 'cv1' }],
  }));
  assert.deepEqual(rows.map(r => r.key), [
    'head:bodies', 'body:b0', 'body:b1', 'step:b1:3', 'step:b1:4', 'step:b1:5', 'body:b2',
    'head:planes', 'plane:7', 'head:sketches', 'sketch:0', 'sketch:2', 'head:skeletons', 'skeleton:sk1',
    'head:direct', 'direct:c1', 'head:sections', 'section-add', 'section:v1', 'head:canvases', 'canvas:cv1',
  ]);
  const b1 = rows[2];
  assert.equal(b1.level, 2);
  assert.equal(b1.expanded, true);
  assert.equal(b1.expandable, true);
  assert.equal(rows[3].parentKey, 'body:b1');
  assert.equal(rows[3].level, 3);
  assert.equal(rows[1].expanded, false, 'a collapsed body reports collapsed');
  // aria-setsize / posinset per parent
  assert.deepEqual([rows[1].posInSet, rows[2].posInSet, rows[6].posInSet, rows[6].setSize], [1, 2, 3, 3]);
  assert.deepEqual([rows[3].posInSet, rows[5].posInSet, rows[5].setSize], [1, 3, 3]);
  assert.equal(rows[0].setSize, 7, 'seven section headers');
  // stale bodies never show steps
  const stale = flattenModelTree(input({ bodies: [{ key: 'b1' }], fresh: false, expandedBodies: new Set(['b1']) }));
  assert.deepEqual(stale.map(r => r.key), ['head:bodies', 'body:b1']);
});

test('flattenModelTree nests open sub-assembly occurrences and bearings with stable instance keys', () => {
  const leaf = rectanglePart(5, 5, 5);
  const inner: StudioDoc = { ...leaf, instances: [part('p', 'Pin', leaf)] };
  const level: StudioDoc = { ...leaf, instances: [part('inner', 'Inner', inner), part('q', 'Q', leaf)] };
  const sub: StudioDoc = { ...leaf, instances: [part('level', 'Level', level)] };
  const withBearing: StudioDoc = { ...leaf, nodes: [...leaf.nodes, { kind: 'bearing', name: 'brg' } as unknown as StudioDoc['nodes'][number]] };
  const instances = [part('sub1', 'Sub', sub), part('solo', 'Solo', withBearing)];
  const closed = flattenModelTree(input({ instances }));
  assert.deepEqual(closed.map(r => r.key), ['head:instances', 'instance:sub1', 'instance:solo']);
  assert.equal(closed[1].expandable, true);
  assert.equal(closed[1].expanded, false);
  assert.equal(closed[2].expandable, undefined, 'a plain part is a leaf');

  const open = new Set(['sub1', 'sub1/level', 'sub1/level/inner']);
  const rows = flattenModelTree(input({ instances, openPaths: open, singleSelectedInstance: 'solo' }));
  assert.deepEqual(rows.map(r => r.key), [
    'head:instances', 'instance:sub1', 'instance:sub1/level', 'instance:sub1/level/inner', 'instance:sub1/level/inner/p',
    'instance:sub1/level/q', 'instance:solo', `bearing:solo:${withBearing.nodes.length - 1}`,
  ]);
  const keys = modelTreeIndex(rows);
  const pin = keys.get('instance:sub1/level/inner/p')!;
  assert.equal(rows[pin].level, 5);
  assert.equal(rows[parentRowIndex(rows, pin, keys)].key, 'instance:sub1/level/inner');
  assert.equal(rows[keys.get('instance:sub1/level')!].expanded, true);
  // Keys are stable across re-flattening and expansion elsewhere.
  const again = flattenModelTree(input({ instances, openPaths: new Set(['sub1']), singleSelectedInstance: 'solo' }));
  assert.equal(again[1].key, rows[1].key);
  assert.equal(again.find(r => r.key === 'instance:solo')?.data.kind, 'instance');
});

test('flattenModelTree for 50,000 bodies is linear, keyed, and stays under the browser height cap', () => {
  const bodies = Array.from({ length: 50_000 }, (_, i) => ({ key: `b${i}` }));
  const t0 = performance.now();
  const rows = flattenModelTree(input({ bodies, sketches: Array.from({ length: 500 }, (_, i) => i) }));
  const ms = performance.now() - t0;
  assert.equal(rows.length, 1 + 50_000 + 1 + 500);
  assert.equal(new Set(rows.map(r => r.key)).size, rows.length, 'keys are unique');
  const offsets = buildPrefixSums(rows.map(r => r.height));
  assert.ok(offsets[rows.length] < MAX_SAFE_SCROLL_HEIGHT_PX, `total ${offsets[rows.length]}px stays under ${MAX_SAFE_SCROLL_HEIGHT_PX}`);
  assert.ok(offsets[rows.length] >= 50_000 * MODEL_TREE_ROW_PX);
  assert.ok(ms < 500, `flatten 50k took ${ms.toFixed(1)} ms`);
});

test('binary-search window equals the linear reference on random variable heights', () => {
  let seed = 1234567;
  const rand = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
  for (let trial = 0; trial < 300; trial++) {
    const n = Math.floor(rand() * 400);
    const heights = Array.from({ length: n }, () => (rand() < 0.1 ? 0 : Math.floor(rand() * 4) * 13 + 13));
    const offsets = buildPrefixSums(heights);
    const total = offsets[n];
    for (let k = 0; k < 8; k++) {
      const scroll = rand() * (total + 600) - 100, view = rand() * 900, over = Math.floor(rand() * 300);
      const expected = computeVirtualWindowLinear(heights, scroll, view, over);
      assert.deepEqual(computeVirtualWindowFromPrefix(offsets, scroll, view, over), expected, `n=${n} scroll=${scroll} view=${view} over=${over}`);
      assert.deepEqual(computeVirtualWindow(heights, scroll, view, over), expected);
    }
  }
});

test('rowIndexAtOffset and scrollTopToRevealRow find and reveal rows', () => {
  const heights = [26, 22, 26, 52, 26];
  const offsets = buildPrefixSums(heights); // 0 26 48 74 126 152
  assert.equal(rowIndexAtOffset(offsets, 0), 0);
  assert.equal(rowIndexAtOffset(offsets, 25.9), 0);
  assert.equal(rowIndexAtOffset(offsets, 26), 1);
  assert.equal(rowIndexAtOffset(offsets, 100), 3);
  assert.equal(rowIndexAtOffset(offsets, 9999), 4);
  assert.equal(rowIndexAtOffset(buildPrefixSums([]), 5), -1);
  // already visible: unchanged
  assert.equal(scrollTopToRevealRow(offsets, 1, 0, 100), 0);
  // below: align bottom
  assert.equal(scrollTopToRevealRow(offsets, 4, 0, 100), 52);
  // above: align top, with the list offset inside the scroller
  assert.equal(scrollTopToRevealRow(offsets, 1, 120, 100, 30), 56);
});

test('reveal index for a body at 9,500 of 10,000 and the window that contains it', () => {
  const bodies = Array.from({ length: 10_000 }, (_, i) => ({ key: `b${i}` }));
  const rows = flattenModelTree(input({ bodies, sketches: [0, 1, 2], planes: [5] }));
  const keys = modelTreeIndex(rows);
  const index = keys.get('body:b9500')!;
  assert.equal(index, 9501, 'after the Bodies header');
  const offsets = buildPrefixSums(rows.map(r => r.height));
  const viewport = 600;
  const scrollTop = scrollTopToRevealRow(offsets, index, 0, viewport);
  const win = computeVirtualWindowFromPrefix(offsets, scrollTop, viewport);
  assert.ok(win.startIndex <= index && index < win.endIndex, `window ${win.startIndex}-${win.endIndex} contains ${index}`);
  assert.ok(win.endIndex - win.startIndex < 60, 'bounded rows');
  assert.ok(offsets[index] >= scrollTop && offsets[index + 1] <= scrollTop + viewport);
});
