import test from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyDoc,
  withNode,
  type ModelNode,
  type SketchNode,
  type StudioDoc,
} from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';
import type { Ctx, Selection } from '../src/app/commands';
import { extrudeCommand, revolveCommand } from '../src/app/profileCommands';

function rectLoop(x0: number, y0: number, x1: number, y1: number): NonNullable<SketchNode['segments']> {
  return [
    { kind: 'line', start: [x0, y0] },
    { kind: 'line', start: [x1, y0] },
    { kind: 'line', start: [x1, y1] },
    { kind: 'line', start: [x0, y1] },
  ];
}

/** 3 disjoint rectangular regions on XY:
 *  - Region 0: [10..20] x [0..10]  (area = 100, xCenter = 15)
 *  - Region 1: [30..45] x [0..10]  (area = 150, xCenter = 37.5)
 *  - Region 2: [55..65] x [0..20]  (area = 200, xCenter = 60)
 */
function threeRegionSketch(plane?: SketchNode['plane']): SketchNode {
  return {
    kind: 'sketch',
    profile: 'loop',
    segments: rectLoop(10, 0, 20, 10),
    regions: [
      rectLoop(30, 0, 45, 10),
      rectLoop(55, 0, 65, 20),
    ],
    ...(plane ? { plane } : {}),
  };
}

function makeCtx(doc: StudioDoc, selection: Partial<Selection> = {}): Ctx {
  const res = evaluateDoc(doc, 0);
  const bodies = res.ok ? res.bodies : [];
  return {
    doc,
    bodies,
    selection: {
      faces: [],
      edges: [],
      bodies: [],
      ...selection,
    },
  };
}

function evalOk(doc: StudioDoc, label: string) {
  const res = evaluateDoc(doc, 0);
  assert.equal(res.ok, true, `${label}: ${res.ok ? '' : res.error.title + ' — ' + res.error.hint}`);
  return res.bodies;
}

test('#1191: extrudeCommand.available and revolveCommand.available return ok: true for multi-region profileRegions selection', () => {
  const doc = withNode(emptyDoc(), threeRegionSketch());
  const ctxWithSketches = makeCtx(doc, {
    sketches: [0],
    profileRegions: { sketch: 0, indices: [0, 2] },
  });
  const ctxRegionsOnly = makeCtx(doc, {
    profileRegions: { sketch: 0, indices: [0, 1, 2] },
  });

  assert.equal(extrudeCommand.available(ctxWithSketches).ok, true, 'extrude available with sketches + 2 profileRegions');
  assert.equal(revolveCommand.available(ctxWithSketches).ok, true, 'revolve available with sketches + 2 profileRegions');
  assert.equal(extrudeCommand.available(ctxRegionsOnly).ok, true, 'extrude available with 3 profileRegions only');
  assert.equal(revolveCommand.available(ctxRegionsOnly).ok, true, 'revolve available with 3 profileRegions only');

  const extDefaults = extrudeCommand.defaults!(ctxWithSketches);
  assert.equal(extDefaults.region, '0,2', 'extrude defaults preserve selected multi-region indices');
  const revDefaults = revolveCommand.defaults!(ctxWithSketches);
  assert.equal(revDefaults.region, '0,2', 'revolve defaults preserve selected multi-region indices');
});

test('#1191: 2-region and 3-region Extrude (new, draft) evaluate atomically in 1 node with exact volumes', () => {
  // 2-region New via extrudeCommand.build
  const base = withNode(emptyDoc(), threeRegionSketch());
  const ctx2 = makeCtx(base, { sketches: [0], profileRegions: { sketch: 0, indices: [0, 2] } });
  const defs2 = { ...extrudeCommand.defaults!(ctx2), h: 10 };
  const doc2 = extrudeCommand.build!(ctx2, defs2);
  assert.equal(doc2.nodes.length, 2, '2-region extrude must add exactly 1 atomic feature node');
  const extNode2 = doc2.nodes[1] as Extract<ModelNode, { kind: 'extrude' }>;
  assert.equal(extNode2.kind, 'extrude');
  assert.deepEqual(extNode2.regions, [0, 2]);
  const bodies2 = evalOk(doc2, '2-region extrude new');
  assert.equal(bodies2.length, 1);
  // Region 0 (100) + Region 2 (200) = 300 * 10 = 3000 mm^3
  assert.ok(Math.abs(bodies2[0].volume! - 3000) < 1e-2, `expected 3000 mm^3, got ${bodies2[0].volume}`);

  // 3-region New directly via ExtrudeNode { regions: [0, 1, 2] }
  const doc3 = withNode(base, { kind: 'extrude', sketch: 0, regions: [0, 1, 2], height: 5 });
  const bodies3 = evalOk(doc3, '3-region extrude new');
  assert.equal(bodies3.length, 1);
  // (100 + 150 + 200) * 5 = 2250 mm^3
  assert.ok(Math.abs(bodies3[0].volume! - 2250) < 1e-2, `expected 2250 mm^3, got ${bodies3[0].volume}`);

  // 2-region Drafted Extrude (positive draft = 5 deg tapers inward)
  const docDraft = withNode(base, { kind: 'extrude', sketch: 0, regions: [0, 2], height: 10, draft: 5 });
  const bodiesDraft = evalOk(docDraft, '2-region drafted extrude');
  assert.equal(bodiesDraft.length, 1);
  const d = 10 * Math.tan((5 * Math.PI) / 180);
  const frustumVol = (w: number, l: number) => {
    const a0 = w * l;
    const a1 = (w - 2 * d) * (l - 2 * d);
    return (10 / 3) * (a0 + a1 + Math.sqrt(a0 * a1));
  };
  const expectedDraftVol = frustumVol(10, 10) + frustumVol(10, 20);
  assert.ok(
    Math.abs(bodiesDraft[0].volume! - expectedDraftVol) / expectedDraftVol < 1e-3,
    `expected drafted vol ~${expectedDraftVol.toFixed(2)}, got ${bodiesDraft[0].volume}`,
  );
});

test('#1191: 2-region Extrude Boolean operations (join, cut, intersect) in 1 atomic node', () => {
  // Base slab: [0..80] x [-5..25] x [0..10] -> vol = 80 * 30 * 10 = 24000 mm^3
  let baseDoc = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'rectangle',
    min: [0, -5],
    max: [80, 25],
  });
  baseDoc = withNode(baseDoc, { kind: 'extrude', sketch: 0, height: 10 });
  const baseVol = 80 * 30 * 10;

  // Sketch on top face (z = 10) for Join
  const docTop = withNode(baseDoc, threeRegionSketch({ origin: [0, 0, 10], normal: [0, 0, 1], xAxis: [1, 0, 0] }));
  const docJoin = withNode(docTop, {
    kind: 'extrude',
    sketch: 2,
    regions: [0, 2],
    height: 8,
    op: 'join',
    target: { node: 1, side: 'solid' },
  });
  const bodiesJoin = evalOk(docJoin, '2-region extrude join');
  assert.equal(bodiesJoin.length, 1);
  const expectedJoin = baseVol + (100 + 200) * 8; // 26400
  assert.ok(Math.abs(bodiesJoin[0].volume! - expectedJoin) < 1e-1, `join expected ${expectedJoin}, got ${bodiesJoin[0].volume}`);

  // Cut downward (from: -1, height: 12) through base slab using regions [0, 2]
  const docBaseWithSketch = withNode(baseDoc, threeRegionSketch());
  const docCut = withNode(docBaseWithSketch, {
    kind: 'extrude',
    sketch: 2,
    regions: [0, 2],
    from: -1,
    height: 12,
    op: 'cut',
    target: { node: 1, side: 'solid' },
  });
  const bodiesCut = evalOk(docCut, '2-region extrude cut');
  assert.equal(bodiesCut.length, 1);
  const expectedCut = baseVol - (100 + 200) * 10; // 21000
  assert.ok(Math.abs(bodiesCut[0].volume! - expectedCut) < 1e-1, `cut expected ${expectedCut}, got ${bodiesCut[0].volume}`);

  // Intersect with base slab (z = 0..10) using regions [0, 2] extruded from z = 2..15 (overlap height = 8)
  const docIntersect = withNode(docBaseWithSketch, {
    kind: 'extrude',
    sketch: 2,
    regions: [0, 2],
    from: 2,
    height: 13,
    op: 'intersect',
    target: { node: 1, side: 'solid' },
  });
  const bodiesIntersect = evalOk(docIntersect, '2-region extrude intersect');
  assert.equal(bodiesIntersect.length, 1);
  const expectedIntersect = (100 + 200) * 8; // 2400
  assert.ok(Math.abs(bodiesIntersect[0].volume! - expectedIntersect) < 1e-1, `intersect expected ${expectedIntersect}, got ${bodiesIntersect[0].volume}`);
});

test('#1191: 2-region Revolve (360°, partial 180°, join, cut, intersect) in 1 atomic node', () => {
  const base = withNode(emptyDoc(), threeRegionSketch());

  // 2-region 360° Revolve around Y axis via revolveCommand.build
  const ctxRev = makeCtx(base, { sketches: [0], profileRegions: { sketch: 0, indices: [0, 2] } });
  const defsRev = { ...revolveCommand.defaults!(ctxRev), axis: 'y', deg: 360 };
  const docRev360 = revolveCommand.build!(ctxRev, defsRev);
  assert.equal(docRev360.nodes.length, 2, '2-region revolve must add exactly 1 atomic feature node');
  const revNode = docRev360.nodes[1] as Extract<ModelNode, { kind: 'revolve' }>;
  assert.equal(revNode.kind, 'revolve');
  assert.deepEqual(revNode.regions, [0, 2]);
  const bodies360 = evalOk(docRev360, '2-region revolve 360');
  assert.equal(bodies360.length, 1);
  // Pappus: V = 2*pi*(r0*A0 + r2*A2) = 2*pi*(15*100 + 60*200) = 2*pi*13500
  const expected360 = 2 * Math.PI * (15 * 100 + 60 * 200);
  assert.ok(
    Math.abs(bodies360[0].volume! - expected360) / expected360 < 1e-3,
    `360° revolve expected ${expected360.toFixed(2)}, got ${bodies360[0].volume}`,
  );

  // 2-region partial 180° Revolve
  const docRev180 = withNode(base, { kind: 'revolve', sketch: 0, regions: [0, 2], axis: 'y', angle: 180 });
  const bodies180 = evalOk(docRev180, '2-region revolve 180');
  assert.equal(bodies180.length, 1);
  const expected180 = expected360 / 2;
  assert.ok(
    Math.abs(bodies180[0].volume! - expected180) / expected180 < 1e-3,
    `180° revolve expected ${expected180.toFixed(2)}, got ${bodies180[0].volume}`,
  );

  // 2-region Revolve Cut & Intersect against a large enclosing block [-80..80] x [-5..25] x [-80..80]
  let blockDoc = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'rectangle',
    min: [-80, -5],
    max: [80, 25],
  });
  blockDoc = withNode(blockDoc, { kind: 'extrude', sketch: 0, from: -80, height: 160 });
  blockDoc = withNode(blockDoc, threeRegionSketch());
  const blockVol = 160 * 30 * 160;

  const docRevCut = withNode(blockDoc, {
    kind: 'revolve',
    sketch: 2,
    regions: [0, 2],
    axis: 'y',
    angle: 180,
    op: 'cut',
    target: { node: 1, side: 'solid' },
  });
  const bodiesRevCut = evalOk(docRevCut, '2-region revolve cut');
  assert.equal(bodiesRevCut.length, 1);
  const expectedRevCut = blockVol - expected180;
  assert.ok(
    Math.abs(bodiesRevCut[0].volume! - expectedRevCut) / expectedRevCut < 1e-3,
    `revolve cut expected ${expectedRevCut.toFixed(2)}, got ${bodiesRevCut[0].volume}`,
  );

  const docRevInt = withNode(blockDoc, {
    kind: 'revolve',
    sketch: 2,
    regions: [0, 2],
    axis: 'y',
    angle: 180,
    op: 'intersect',
    target: { node: 1, side: 'solid' },
  });
  const bodiesRevInt = evalOk(docRevInt, '2-region revolve intersect');
  assert.equal(bodiesRevInt.length, 1);
  assert.ok(
    Math.abs(bodiesRevInt[0].volume! - expected180) / expected180 < 1e-3,
    `revolve intersect expected ${expected180.toFixed(2)}, got ${bodiesRevInt[0].volume}`,
  );

  // 2-region Revolve Join onto a connecting plate [-70..70] x [-4..0] x [-70..70] touching y = 0 of both rings
  let plateDoc = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'rectangle',
    min: [-70, -4],
    max: [70, 0],
  });
  plateDoc = withNode(plateDoc, { kind: 'extrude', sketch: 0, from: -70, height: 140 });
  plateDoc = withNode(plateDoc, threeRegionSketch());
  const plateVol = 140 * 4 * 140;
  const docRevJoin = withNode(plateDoc, {
    kind: 'revolve',
    sketch: 2,
    regions: [0, 2],
    axis: 'y',
    angle: 180,
    op: 'join',
    target: { node: 1, side: 'solid' },
  });
  const bodiesRevJoin = evalOk(docRevJoin, '2-region revolve join');
  assert.equal(bodiesRevJoin.length, 1);
  const expectedRevJoin = plateVol + expected180;
  assert.ok(
    Math.abs(bodiesRevJoin[0].volume! - expectedRevJoin) / expectedRevJoin < 1e-3,
    `revolve join expected ${expectedRevJoin.toFixed(2)}, got ${bodiesRevJoin[0].volume}`,
  );
});

test('#1191: single-region backwards compatibility (region: 0 on extrude and revolve)', () => {
  const base = withNode(emptyDoc(), threeRegionSketch());

  const docExtSingle = withNode(base, { kind: 'extrude', sketch: 0, region: 0, height: 10 });
  const bodiesExtSingle = evalOk(docExtSingle, 'single-region extrude region: 0');
  assert.equal(bodiesExtSingle.length, 1);
  assert.ok(Math.abs(bodiesExtSingle[0].volume! - 1000) < 1e-2, `expected 1000, got ${bodiesExtSingle[0].volume}`);

  const docRevSingle = withNode(base, { kind: 'revolve', sketch: 0, region: 0, axis: 'y', angle: 360 });
  const bodiesRevSingle = evalOk(docRevSingle, 'single-region revolve region: 0');
  assert.equal(bodiesRevSingle.length, 1);
  const expectedSingleRev = 2 * Math.PI * 15 * 100;
  assert.ok(
    Math.abs(bodiesRevSingle[0].volume! - expectedSingleRev) / expectedSingleRev < 1e-3,
    `expected ${expectedSingleRev.toFixed(2)}, got ${bodiesRevSingle[0].volume}`,
  );
});
