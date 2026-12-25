// #2173 Part 2: Trim-free Multi-Region Auto-Profile Detection & Source Boundary Identity in Sketches.
import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluatePart } from '../src/engine/evaluate';
import {
  detectSketchRegions,
  pickSketchRegionAt,
  profileOf,
  profileOfRegions,
  sketchShapesToCurveSegments,
  type SketchShape,
} from '../src/sketch';

const close = (a: number, b: number, tol = 1e-3) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));

test('#2173 overlapping rectangles auto-detect 3 persistent regions and extrude any selected subset without trimming', () => {
  const shapes: SketchShape[] = [
    { kind: 'rectangle', a: [0, 0], b: [20, 10], ids: ['e1', 'e2', 'e3', 'e4'] },
    { kind: 'rectangle', a: [10, 2], b: [30, 12], ids: ['e5', 'e6', 'e7', 'e8'] },
  ];

  // Default strict profileOf still preserves existing overlap refusal contract.
  const strict = profileOf(shapes);
  assert.ok('error' in strict && /Shapes 1 and 2 overlap/.test(strict.error));

  // Auto-region detection finds 3 minimal faces with persistent source boundary IDs:
  // - overlap center: [10,2]..[20,10] -> 10 x 8 = 80 mm²
  // - left-only L-shape: 200 - 80 = 120 mm²
  // - right-only L-shape: 200 - 80 = 120 mm²
  const regions = detectSketchRegions(shapes);
  assert.equal(regions.length, 3);
  const left = pickSketchRegionAt(regions, [5, 5]);
  const center = pickSketchRegionAt(regions, [15, 6]);
  const right = pickSketchRegionAt(regions, [25, 8]);
  assert.ok(left && center && right);
  assert.notEqual(left.id, center.id);
  assert.notEqual(center.id, right.id);
  assert.ok(center.sourceEntityIds.includes('e2') && center.sourceEntityIds.includes('e8'));

  // Extrude ONLY the center overlap region -> exact 10x8x5 = 400 mm³ solid with source sideTags!
  const centerProfile = profileOfRegions(shapes, [center.id]);
  assert.ok('node' in centerProfile);
  assert.ok(centerProfile.node.sideTags?.outer.length === 4);
  let doc: StudioDoc = withNode(emptyDoc(), centerProfile.node);
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 5 });
  const evCenter = evaluatePart(doc, 1);
  assert.ok(evCenter.ok, JSON.stringify(!evCenter.ok && evCenter.error));
  assert.ok(close(evCenter.bodies[0].volume!, 400), `center volume=${evCenter.bodies[0].volume}`);

  // Extrude union of left + center -> exact 20x10x5 = 1000 mm³ solid!
  const mergedProfile = profileOf(shapes, {}, { autoRegions: true, selectedRegionIds: [left.id, center.id] });
  assert.ok('node' in mergedProfile);
  let docMerged: StudioDoc = withNode(emptyDoc(), mergedProfile.node);
  docMerged = withNode(docMerged, { kind: 'extrude', sketch: 0, height: 5 });
  const evMerged = evaluatePart(docMerged, 1);
  assert.ok(evMerged.ok, JSON.stringify(!evMerged.ok && evMerged.error));
  assert.ok(close(evMerged.bodies[0].volume!, 1000), `merged volume=${evMerged.bodies[0].volume}`);
});

test('#2173 rectangle split by an open diagonal line auto-detects 2 triangular halves and extrudes one half cleanly', () => {
  const shapes: SketchShape[] = [
    { kind: 'rectangle', a: [0, 0], b: [20, 10], ids: ['e1', 'e2', 'e3', 'e4'] },
    { kind: 'polygon', points: [[0, 0], [20, 10]], closed: false, ids: ['e5', 'e6'] },
  ];

  const regions = detectSketchRegions(shapes);
  assert.equal(regions.length, 2, 'diagonal line splits rectangle into 2 triangles');
  const lower = pickSketchRegionAt(regions, [15, 2]);
  const upper = pickSketchRegionAt(regions, [5, 8]);
  assert.ok(lower && upper);
  assert.ok(close(lower.area, 100));
  assert.ok(close(upper.area, 100));
  assert.ok(lower.sourceEntityIds.includes('e5'), 'diagonal divider entity ID preserved in sourceEntityIds');
  assert.ok(upper.sourceEntityIds.includes('e5'));

  const lowerProfile = profileOfRegions(shapes, [lower.id]);
  assert.ok('node' in lowerProfile);
  let doc: StudioDoc = withNode(emptyDoc(), lowerProfile.node);
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 6 });
  const ev = evaluatePart(doc, 1);
  assert.ok(ev.ok, JSON.stringify(!ev.ok && ev.error));
  assert.ok(close(ev.bodies[0].volume!, 600), `prism volume=${ev.bodies[0].volume}`);
});

test('#2173 circle bisected by an open overhanging chord produces 2 deterministically disambiguated half-disks', () => {
  const shapes: SketchShape[] = [
    { kind: 'circle', c: [0, 0], r: 10, ids: ['e1'] },
    { kind: 'polygon', points: [[-15, 0], [15, 0]], closed: false, ids: ['e2', 'e3'] },
  ];

  const regions = detectSketchRegions(shapes);
  assert.equal(regions.length, 2);
  const expectedHalf = 0.5 * Math.PI * 100;
  assert.ok(close(regions[0].area, expectedHalf, 1e-2));
  assert.ok(close(regions[1].area, expectedHalf, 1e-2));
  assert.notEqual(regions[0].id, regions[1].id, 'identical source boundary set disambiguates deterministically via #1/#2');
  assert.match(regions[0].id, /^reg\[e1,e2\]#[12]$/);
  assert.match(regions[1].id, /^reg\[e1,e2\]#[12]$/);

  const upper = pickSketchRegionAt(regions, [0, 5]);
  assert.ok(upper);
  const res = profileOfRegions(shapes, [upper.id]);
  assert.ok('node' in res);
  let doc: StudioDoc = withNode(emptyDoc(), res.node);
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 4 });
  const ev = evaluatePart(doc, 1);
  assert.ok(ev.ok, JSON.stringify(!ev.ok && ev.error));
  assert.ok(close(ev.bodies[0].volume!, expectedHalf * 4, 1e-2));
});

test('#5363 sketchShapesToCurveSegments skips NaN/Infinity shapes without poisoning sibling detectSketchRegions', () => {
  const validRect: SketchShape = { kind: 'rectangle', a: [0, 0], b: [10, 10], ids: ['e1', 'e2', 'e3', 'e4'] };
  const badShapes: SketchShape[] = [
    { kind: 'rectangle', a: [Number.NaN, 0], b: [10, 10] },
    { kind: 'rectangle', a: [0, 0], b: [Number.POSITIVE_INFINITY, 10] },
    { kind: 'circle', c: [Number.NaN, 0], r: 5 },
    { kind: 'circle', c: [0, 0], r: Number.POSITIVE_INFINITY },
    { kind: 'slot', a: [Number.NaN, 0], b: [10, 0], r: 2 },
    { kind: 'polygon', points: [[Number.NaN, 0], [10, 0], [10, 10]], closed: true },
    { kind: 'polygon', points: [[0, 0], [10, 0], [10, 10]], bulges: [Number.NaN, 0, 0], closed: true },
  ];
  assert.equal(sketchShapesToCurveSegments(badShapes.slice(0, 6)).length, 0);
  const segs = sketchShapesToCurveSegments([...badShapes, validRect]);
  assert.ok(segs.length > 0);
  for (const seg of segs) {
    if (seg.kind === 'line') {
      assert.ok(seg.a.every(Number.isFinite) && seg.b.every(Number.isFinite));
    } else if (seg.kind === 'arc') {
      assert.ok(seg.c.every(Number.isFinite) && Number.isFinite(seg.r) && Number.isFinite(seg.t0) && Number.isFinite(seg.sweep));
    }
  }
  const regions = detectSketchRegions([badShapes[5], validRect]);
  assert.equal(regions.length, 1);
  assert.ok(close(regions[0].area, 100, 1e-3));

  // Extreme finite bulge (1e200) whose arcOf overflows must be skipped cleanly without poisoning sibling regions
  const overflowBulgePoly: SketchShape = {
    kind: 'polygon',
    points: [[20, 0], [30, 0], [30, 10]],
    bulges: [1e200, 0, 0],
    closed: true,
  };
  const regionsWithOverflow = detectSketchRegions([overflowBulgePoly, validRect]);
  assert.equal(regionsWithOverflow.length, 1);
  assert.ok(close(regionsWithOverflow[0].area, 100, 1e-3));
});

test('#5361 sketchShapesToCurveSegments preserves 1-vertex closed cubic Bézier teardrop loops', () => {
  const teardrop: SketchShape = {
    kind: 'polygon',
    points: [[0, 0]],
    closed: true,
    bulges: [0],
    beziers: [{ cp1: [15, 15], cp2: [-15, 15] }],
    ids: ['e1'],
  };
  const segs = sketchShapesToCurveSegments([teardrop]);
  assert.equal(segs.length, 1);
  assert.equal(segs[0].kind, 'curve');
  const regions = detectSketchRegions([teardrop]);
  assert.equal(regions.length, 1);
  // Exact Green's theorem area of cubic Bézier loop (0,0)-(15,15)-(-15,15)-(0,0): 3/20 * (15*15 - (-15)*15) = 67.5 mm²
  assert.ok(close(regions[0].area, 67.5, 1e-3), `expected area 67.5, got ${regions[0].area}`);
});
