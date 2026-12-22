import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkBrep } from '@barocss/cad';
import {
  commandById,
  diagnoseEdgeRadiusBottlenecks,
  expandTangentEdgeSelection,
  extractDisplayEdgePolyline,
  polylineMidpoint,
  refOf,
  type Ctx,
  type Selection,
} from '../src/app';
import { emptyDoc, rectanglePart, withNode, type LoopSegment, type StudioDoc } from '../src/doc';
import { evaluateDoc, partBreps, type BodyResult } from '../src/engine';
import { applyVertexCornerRadius, arcOf, xyPlane } from '../src/sketch';

function evalOk(doc: StudioDoc, label: string): BodyResult[] {
  const res = evaluateDoc(doc, 1);
  assert.equal(res.ok, true, `${label}: ${res.ok ? '' : `${res.error.title} — ${res.error.detail}`}`);
  if (!res.ok) throw new Error(res.error.detail);
  return res.bodies;
}

function makeCtx(doc: StudioDoc, bodies: BodyResult[], selection: Selection): Ctx {
  return { doc, bodies, selection, plane: xyPlane };
}

function makeCylinderDoc(radius: number, height: number): StudioDoc {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'circle', center: [0, 0], radius });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height });
  return doc;
}

function buildAsymmetricRoundedRectDoc(): StudioDoc {
  // 40 x 24 rectangle with 3 corners at R=6 and corner 1 at tight R=1.5
  let shape = {
    kind: 'polygon' as const,
    closed: true as const,
    points: [[0, 0], [40, 0], [40, 24], [0, 24]] as [number, number][],
    bulges: [0, 0, 0, 0],
  };
  const rTight = applyVertexCornerRadius(shape, [1], 1.5);
  assert.equal(rTight.ok, true);
  if (!rTight.ok) throw new Error(rTight.reason);
  shape = { ...rTight.shape, closed: true as const };
  for (const target of [[0, 0], [40, 24], [0, 24]] as const) {
    const idx = shape.points.findIndex(
      p => Math.hypot(p[0] - target[0], p[1] - target[1]) < 1e-6,
    );
    assert.ok(idx >= 0, `expected sharp corner at ${target}`);
    const r = applyVertexCornerRadius(shape, [idx], 6);
    assert.equal(r.ok, true);
    if (!r.ok) throw new Error(r.reason);
    shape = { ...r.shape, closed: true as const };
  }

  const segments: LoopSegment[] = shape.points.map((pt, i) => {
    const next = shape.points[(i + 1) % shape.points.length];
    const b = shape.bulges?.[i] ?? 0;
    if (b === 0) return { kind: 'line', start: pt, end: next };
    const a = arcOf(pt, next, b);
    return { kind: 'arc', start: pt, end: next, center: a.center, direction: b > 0 ? 'ccw' : 'cw' };
  });

  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'loop', segments });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  return doc;
}

describe('Fillet & Chamfer tangent propagation schema and bottleneck edge diagnostics (#1192)', () => {
  it('exposes tangentPropagation choice field (default yes) across Fillet and Chamfer modes', () => {
    const fillet = commandById('fillet')!;
    const chamfer = commandById('chamfer')!;
    const doc = rectanglePart(20, 20, 10);
    const bodies = evalOk(doc, 'box');
    const ctx = makeCtx(doc, bodies, { faces: [], edges: [{ body: 0, edge: 0 }], bodies: [] });

    const filletDefaults = fillet.defaults!(ctx);
    const chamferDefaults = chamfer.defaults!(ctx);
    assert.equal(filletDefaults.tangentPropagation, 'yes');
    assert.equal(chamferDefaults.tangentPropagation, 'yes');

    for (const fields of [
      fillet.fields!(ctx, filletDefaults),
      fillet.fields!(ctx, { ...filletDefaults, stationMode: 'interior' }),
      chamfer.fields!(ctx, chamferDefaults),
      chamfer.fields!(ctx, { ...chamferDefaults, profile: 'two-distance' }),
    ]) {
      const f = fields.find(item => item.key === 'tangentPropagation');
      assert.ok(f && f.kind === 'choice', 'expected tangentPropagation choice field');
      assert.deepEqual(
        f.options.map(o => o.value),
        ['yes', 'no'],
      );
    }
  });

  it('expands a single picked edge across all 8 G1-tangent top perimeter edges while stopping at sharp vertical corners', () => {
    const doc = buildAsymmetricRoundedRectDoc();
    const bodies = evalOk(doc, 'asymmetric rounded rect');
    const mesh = bodies[0].mesh;
    const topEdges = mesh.edges.filter(e => e.names.some(n => /top/.test(n)));
    assert.equal(topEdges.length, 8);

    const seedStraight = topEdges.find(e => e.straight)!;
    const expandedFromStraight = expandTangentEdgeSelection(bodies, [{ body: 0, edge: seedStraight.index }]);
    assert.equal(expandedFromStraight.length, 8);
    assert.deepEqual(
      expandedFromStraight.map(e => e.edge).sort((a, b) => a - b),
      topEdges.map(e => e.index).sort((a, b) => a - b),
    );

    const seedArc = topEdges.find(e => !e.straight)!;
    const expandedFromArc = expandTangentEdgeSelection(bodies, [{ body: 0, edge: seedArc.index }]);
    assert.equal(expandedFromArc.length, 8);
  });

  it('extracts true multi-segment polylines and surface midpoints for curved corner arcs and closed circular cylinder rims', () => {
    // 1. Closed 360-deg cylinder rim where edge.a === edge.b
    const cylDoc = makeCylinderDoc(8, 12);
    const cylBodies = evalOk(cylDoc, 'cylinder');
    const cylMesh = cylBodies[0].mesh;
    const closedRim = cylMesh.edges.find(
      e => Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1], e.b[2] - e.a[2]) < 1e-5,
    );
    assert.ok(closedRim, 'expected closed circular rim on cylinder');
    const rimSegs = extractDisplayEdgePolyline(cylMesh, closedRim.index);
    assert.ok(rimSegs.length >= 12, `expected multi-segment circular polyline, got ${rimSegs.length}`);
    const rimMid = polylineMidpoint(rimSegs);
    assert.ok(Math.abs(Math.hypot(rimMid[0], rimMid[1]) - 8) < 0.25, `expected rim midpoint on R=8 circle, got ${rimMid}`);

    // 2. 90-deg corner arc on rounded plate
    const rrDoc = buildAsymmetricRoundedRectDoc();
    const rrBodies = evalOk(rrDoc, 'rounded rect');
    const r6Arc = rrBodies[0].mesh.edges.find(e => !e.straight && e.nativeCircle && Math.abs(e.nativeCircle.radius - 6) < 0.05)!;
    assert.ok(r6Arc);
    const arcSegs = extractDisplayEdgePolyline(rrBodies[0].mesh, r6Arc.index);
    assert.ok(arcSegs.length >= 4, `expected multi-segment corner arc polyline, got ${arcSegs.length}`);
    const arcMid = polylineMidpoint(arcSegs);
    const distFromCenter = Math.hypot(
      arcMid[0] - r6Arc.nativeCircle!.centre[0],
      arcMid[1] - r6Arc.nativeCircle!.centre[1],
    );
    assert.ok(Math.abs(distFromCenter - 6) < 0.15, `expected midpoint on R=6 arc surface, got r=${distFromCenter}`);
  });

  it('isolates the single tight R=1.5 corner arc as bottleneck in an 8-edge tangent chain and computes a valid 1-click safe repair', () => {
    const doc = buildAsymmetricRoundedRectDoc();
    const bodies = evalOk(doc, 'asymmetric rounded rect');
    const mesh = bodies[0].mesh;
    const topEdgeIndices = mesh.edges.filter(e => e.names.some(n => /top/.test(n))).map(e => e.index);
    assert.equal(topEdgeIndices.length, 8);

    const bottlenecks = diagnoseEdgeRadiusBottlenecks(mesh, topEdgeIndices, 3.5);
    assert.equal(bottlenecks.length, 1, `expected strictly the 1 tight R=1.5 arc bottleneck, got ${JSON.stringify(bottlenecks)}`);
    assert.equal(bottlenecks[0].reason, 'arc-curvature');
    assert.ok(Math.abs(bottlenecks[0].maxSafeMm - 1.5) < 0.05);
    assert.ok(bottlenecks[0].recommendedSafeMm > 0.5 && bottlenecks[0].recommendedSafeMm <= 1.36);

    const chamfer = commandById('chamfer')!;
    const ctx = makeCtx(doc, bodies, {
      faces: [],
      edges: topEdgeIndices.map(edge => ({ body: 0, edge })),
      bodies: [],
    });
    const repairedDoc = chamfer.build!(ctx, {
      ...chamfer.defaults!(ctx),
      distance: bottlenecks[0].recommendedSafeMm,
    });
    const repairedBodies = evalOk(repairedDoc, 'repaired 8-edge chamfer');
    assert.equal(checkBrep(partBreps(repairedDoc)[0].brep, { strict: true }).valid, true);
    assert.ok(repairedBodies[0].volume! < bodies[0].volume!);
  });

  it('isolates the single thin-ledge edge (adjacent-face-width) on a stepped block while leaving wide walls unflagged', () => {
    // rectanglePart(40, 24, 10) spans x in [0, 40], y in [0, 24], z in [0, 10].
    // Cut an undercut step along y = 0 side from z = -1 to z = 8.4 -> remaining top front wall at y = 0 has height 10 - 8.4 = 1.6 mm!
    let doc = rectanglePart(40, 24, 10);
    const baseBodies = evalOk(doc, 'base box');
    const sketchIdx = doc.nodes.length;
    doc = withNode(doc, {
      kind: 'sketch',
      profile: 'rectangle',
      min: [10, -2],
      max: [30, 6],
      plane: { origin: [0, 0, -1], xAxis: [1, 0, 0], yAxis: [0, 1, 0], normal: [0, 0, 1] },
    });
    doc = withNode(doc, {
      kind: 'extrude',
      sketch: sketchIdx,
      op: 'cut',
      target: refOf(baseBodies[0]),
      height: 9.4, // reaches z = -1 + 9.4 = 8.4, leaving 1.6 mm wall up to z = 10
    });
    const bodies = evalOk(doc, 'stepped block');
    const mesh = bodies[0].mesh;

    const topEdges = mesh.edges.filter(
      e => Math.abs(e.a[2] - 10) < 1e-3 && Math.abs(e.b[2] - 10) < 1e-3,
    );
    assert.equal(topEdges.length, 4);

    const bottlenecks = diagnoseEdgeRadiusBottlenecks(
      mesh,
      topEdges.map(e => e.index),
      3.0,
    );
    assert.equal(bottlenecks.length, 1, `expected only the y=0 stepped ledge edge as bottleneck, got ${JSON.stringify(bottlenecks)}`);
    assert.equal(bottlenecks[0].reason, 'adjacent-face-width');
    assert.ok(Math.abs(bottlenecks[0].maxSafeMm - 1.6) < 0.05);
    const culpritEdge = mesh.edges[bottlenecks[0].edge];
    assert.ok(Math.abs(culpritEdge.a[1]) < 1e-3 && Math.abs(culpritEdge.b[1]) < 1e-3);
  });

  it('exempts centered concave through-hole rims from false arc-curvature bottleneck while flagging an outer edge near an off-center hole', () => {
    // rectanglePart(40, 40, 15) spans x,y in [-20, 20], z in [0, 15].
    // Drill R=2 hole centered at (0, -16.7) -> 1.3 mm clearance from y = -20 outer edge!
    let doc = rectanglePart(40, 40, 15);
    const baseBodies = evalOk(doc, 'base 40x40x15');
    const sketchIdx = doc.nodes.length;
    doc = withNode(doc, {
      kind: 'sketch',
      profile: 'circle',
      center: [20, 3.3],
      radius: 2,
      plane: { origin: [0, 0, -1], xAxis: [1, 0, 0], yAxis: [0, 1, 0], normal: [0, 0, 1] },
    });
    doc = withNode(doc, {
      kind: 'extrude',
      sketch: sketchIdx,
      op: 'cut',
      target: refOf(baseBodies[0]),
      height: 17,
    });
    const bodies = evalOk(doc, 'hole near edge');
    const mesh = bodies[0].mesh;

    const outerTopStraights = mesh.edges.filter(
      e => e.straight && Math.abs(e.a[2] - 15) < 1e-3 && Math.abs(e.b[2] - 15) < 1e-3,
    );
    assert.equal(outerTopStraights.length, 4);
    const outerBottlenecks = diagnoseEdgeRadiusBottlenecks(
      mesh,
      outerTopStraights.map(e => e.index),
      2.5,
    );
    assert.equal(outerBottlenecks.length, 1);
    assert.equal(outerBottlenecks[0].reason, 'adjacent-face-width');
    assert.ok(Math.abs(outerBottlenecks[0].maxSafeMm - 1.3) < 0.1, `expected ~1.3 mm clearance, got ${outerBottlenecks[0].maxSafeMm}`);

    // Centered R=2 through-hole on a 40x40x15 block is NOT flagged at requestedSizeMm = 2.5
    let centeredDoc = rectanglePart(40, 40, 15);
    const centeredBase = evalOk(centeredDoc, 'centered base');
    const centeredSketchIdx = centeredDoc.nodes.length;
    centeredDoc = withNode(centeredDoc, {
      kind: 'sketch',
      profile: 'circle',
      center: [20, 20],
      radius: 2,
      plane: { origin: [0, 0, -1], xAxis: [1, 0, 0], yAxis: [0, 1, 0], normal: [0, 0, 1] },
    });
    centeredDoc = withNode(centeredDoc, {
      kind: 'extrude',
      sketch: centeredSketchIdx,
      op: 'cut',
      target: refOf(centeredBase[0]),
      height: 17,
    });
    const centeredBodies = evalOk(centeredDoc, 'centered hole');
    const topHoleRim = centeredBodies[0].mesh.edges.find(
      e => !e.straight && Math.abs(e.a[2] - 15) < 1e-3,
    )!;
    assert.ok(topHoleRim);
    const holeBottlenecks = diagnoseEdgeRadiusBottlenecks(centeredBodies[0].mesh, [topHoleRim.index], 2.5);
    assert.equal(holeBottlenecks.length, 0);
  });
});
