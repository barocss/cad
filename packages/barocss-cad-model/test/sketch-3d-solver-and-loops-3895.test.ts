import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart } from '@barocss/cad';
import type { Sketch3DEntity, StudioDoc } from '../src/doc/types';
import { partSnapshot } from '../src/engine/part';
import { solveSketch2DThen3D } from '../src/sketch/gcsBridge';
import { xyPlane } from '../src/sketch/plane';
import { extractPlanarLoops3D } from '../src/sketch/planarLoops3d';
import type { SketchShape } from '../src/sketch/types';

function makePyramidMixedSetup(apexHeight: number) {
  // Base 2D rectangle (40 x 30) on XY plane with 2D GCS constraints
  const basePoly: SketchShape = {
    kind: 'polygon',
    closed: true,
    points: [[0, 0], [40, 0], [40, 30], [0, 30]],
    ids: ['e1', 'e2', 'e3', 'e4'],
    hv: { h: [0, 2], v: [1, 3] },
    lengths: { 0: 40, 1: 30 },
  };
  const entities3d: Sketch3DEntity[] = [
    { kind: 'point3d', id: 'v0', at: [0, 0, 0], snap: { kind: 'sketch2d-point', sketchId: 'base', pointIndex: 0 } },
    { kind: 'point3d', id: 'v1', at: [40, 0, 0], snap: { kind: 'sketch2d-point', sketchId: 'base', pointIndex: 1 } },
    { kind: 'point3d', id: 'v2', at: [40, 30, 0], snap: { kind: 'sketch2d-point', sketchId: 'base', pointIndex: 2 } },
    { kind: 'point3d', id: 'v3', at: [0, 30, 0], snap: { kind: 'sketch2d-point', sketchId: 'base', pointIndex: 3 } },
    { kind: 'point3d', id: 'apex', at: [18, 12, apexHeight - 4] },
    { kind: 'line3d', id: 's0', startPointId: 'v0', endPointId: 'apex' },
    { kind: 'line3d', id: 's1', startPointId: 'v1', endPointId: 'apex' },
    { kind: 'line3d', id: 's2', startPointId: 'v2', endPointId: 'apex' },
    { kind: 'line3d', id: 's3', startPointId: 'v3', endPointId: 'apex' },
  ];
  return { basePoly, entities3d };
}

test('#3895 [1]: 2-stage 2D->3D solve preserves 2D vertices at exact 0.0 drift and evaluates Dim expressions', () => {
  const { basePoly, entities3d } = makePyramidMixedSetup(25);
  const res = solveSketch2DThen3D({
    sketches2d: [{ sketchId: 'base', plane: xyPlane(0), shapes: [basePoly] }],
    entities3d,
    dimensions3d: [
      { id: 'd_x', kind: 'dx3d', pointA: 'v0', pointB: 'apex', value: { expr: 'w / 2' } },
      { id: 'd_y', kind: 'dy3d', pointA: 'v0', pointB: 'apex', value: { expr: 'd / 2' } },
      { id: 'd_z', kind: 'dz3d', pointA: 'v0', pointB: 'apex', value: { parameter: 'h' } },
    ],
    parameters: { w: 40, d: 30, h: 25 },
  });

  assert.equal(res.ok, true);
  assert.equal(res.gcs3d.status, 'fully-constrained');
  assert.equal(res.gcs3d.dof, 0);
  assert.ok(res.gcs3d.maxResidual <= 1e-6);

  // Stage-1 2D polygon vertices must remain bit-identical (0.0 drift)
  const solvedBase = res.sketches2d[0].shapes[0];
  assert.equal(solvedBase.kind, 'polygon');
  assert.deepEqual(solvedBase.points, [[0, 0], [40, 0], [40, 30], [0, 30]]);

  // Stage-2 3D apex converged to exact (20, 15, 25)
  const apex = res.pointsById.apex;
  assert.ok(Math.abs(apex[0] - 20) < 1e-6);
  assert.ok(Math.abs(apex[1] - 15) < 1e-6);
  assert.ok(Math.abs(apex[2] - 25) < 1e-6);

  // Parameter edit h: 25 -> 40 updates apex cleanly while keeping 2D base at 0.0 drift
  const edited = solveSketch2DThen3D({
    sketches2d: res.sketches2d,
    entities3d: res.entities3d,
    dimensions3d: [
      { id: 'd_x', kind: 'dx3d', pointA: 'v0', pointB: 'apex', value: { expr: 'w / 2' } },
      { id: 'd_y', kind: 'dy3d', pointA: 'v0', pointB: 'apex', value: { expr: 'd / 2' } },
      { id: 'd_z', kind: 'dz3d', pointA: 'v0', pointB: 'apex', value: { parameter: 'h' } },
    ],
    parameters: { w: 40, d: 30, h: 40 },
  });
  assert.equal(edited.ok, true);
  assert.ok(Math.abs(edited.pointsById.apex[2] - 40) < 1e-6);
  assert.deepEqual((edited.sketches2d[0].shapes[0] as Extract<SketchShape, { kind: 'polygon' }>).points, [[0, 0], [40, 0], [40, 30], [0, 30]]);
});

test('#3895 [2]: associative 3D snap refs track upstream B-Rep vertex & face-center changes', () => {
  const buildBox = (h: number) => evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 10] },
      { id: 'box', kind: 'extrude', sketch: 'sk', height: h },
    ],
  }).outputs[0].brep;

  const box15 = buildBox(15);
  const topFace = box15.faces.find(f => f.name?.includes('top')) ?? box15.faces[0];
  const topVertex = box15.vertices.find(v => Math.abs(v.point[2] - 15) < 1e-6)!;

  const entities: Sketch3DEntity[] = [
    { kind: 'point3d', id: 'anchorTop', at: [0, 0, 0], snap: { kind: 'face-center', bodyId: 'box', faceId: topFace.name ?? topFace.id } },
    { kind: 'point3d', id: 'anchorVert', at: [0, 0, 0], snap: { kind: 'vertex', bodyId: 'box', vertexId: topVertex.id } },
    { kind: 'point3d', id: 'tip', at: [10, 5, 22] },
    { kind: 'line3d', id: 'mast', startPointId: 'anchorTop', endPointId: 'tip' },
  ];

  const r1 = solveSketch2DThen3D({
    entities3d: entities,
    bodies: { box: box15 },
    constraints3d: [{ id: 'c_z', kind: 'along_axis', lineId: 'mast', axis: 'z' }],
    dimensions3d: [{ id: 'd_len', kind: 'length3d', lineId: 'mast', value: 12 }],
  });
  assert.equal(r1.ok, true);
  assert.ok(Math.abs(r1.pointsById.anchorTop[2] - 15) < 1e-6);
  assert.ok(Math.abs(r1.pointsById.tip[2] - 27) < 1e-6);

  // Upstream box height changes 15 -> 30: mast base & tip follow automatically!
  const box30 = buildBox(30);
  const r2 = solveSketch2DThen3D({
    entities3d: r1.entities3d,
    bodies: { box: box30 },
    constraints3d: [{ id: 'c_z', kind: 'along_axis', lineId: 'mast', axis: 'z' }],
    dimensions3d: [{ id: 'd_len', kind: 'length3d', lineId: 'mast', value: 12 }],
  });
  assert.equal(r2.ok, true);
  assert.ok(Math.abs(r2.pointsById.anchorTop[2] - 30) < 1e-6);
  assert.ok(Math.abs(r2.pointsById.tip[2] - 42) < 1e-6);
});

test('#3895 [3]: pyramid base rectangle + 3D apex edges auto-extract 4 sloped triangles -> Extrude & Patch strict B-Rep + stable TNP IDs across save/reopen & edits', () => {
  const { basePoly, entities3d } = makePyramidMixedSetup(25);
  const solveForHeight = (h: number, seedEntities = entities3d) => solveSketch2DThen3D({
    sketches2d: [{ sketchId: 'base', plane: xyPlane(0), shapes: [basePoly] }],
    entities3d: seedEntities,
    dimensions3d: [
      { id: 'd_x', kind: 'dx3d', pointA: 'v0', pointB: 'apex', value: 20 },
      { id: 'd_y', kind: 'dy3d', pointA: 'v0', pointB: 'apex', value: 15 },
      { id: 'd_z', kind: 'dz3d', pointA: 'v0', pointB: 'apex', value: { parameter: 'h' } },
    ],
    parameters: { h },
  });

  const solved25 = solveForHeight(25);
  assert.equal(solved25.ok, true);

  const loops25 = extractPlanarLoops3D({
    sketches2d: solved25.sketches2d,
    entities3d: solved25.entities3d,
  });
  // Expect 1 base rectangle + 4 sloped triangular pyramid faces = 5 planar loops!
  assert.equal(loops25.length, 5);
  const slopedTriangles = loops25.filter(l => Math.abs(l.plane.normal[2]) < 0.99);
  assert.equal(slopedTriangles.length, 4);

  // Verify exact triangular areas for 40x30 base with centered apex height h=25:
  // Front/Back (base 40, slant sqrt(15^2 + 25^2)) -> area = 0.5 * 40 * sqrt(850)
  // Left/Right (base 30, slant sqrt(20^2 + 25^2)) -> area = 0.5 * 30 * sqrt(1025)
  const expectedA = 0.5 * 40 * Math.sqrt(15 * 15 + 25 * 25);
  const expectedB = 0.5 * 30 * Math.sqrt(20 * 20 + 25 * 25);
  for (const tri of slopedTriangles) {
    assert.ok(
      Math.abs(tri.area - expectedA) < 1e-3 || Math.abs(tri.area - expectedB) < 1e-3,
      `unexpected sloped triangle area ${tri.area}`,
    );
  }

  // Feed extracted sloped triangle directly into Extrude AND surface-patch via buildDoc -> strict B-Rep!
  const chosen = slopedTriangles[0];
  const extrudeDoc: StudioDoc = {
    version: 1,
    parameters: {},
    nodes: [
      chosen.sketchNode,
      { kind: 'extrude', sketch: 0, height: 3 },
    ],
  };
  const extrudePart = partSnapshot(extrudeDoc);
  assert.ok(extrudePart.outputs.length >= 1);
  assert.equal(checkBrep(extrudePart.outputs[0].brep, { strict: true }).valid, true);

  const patchDoc: StudioDoc = {
    version: 1,
    parameters: {},
    nodes: [
      { kind: 'surface-patch', version: 1, curves: [...chosen.boundaryCurves] },
    ],
  };
  const patchPart = partSnapshot(patchDoc);
  assert.ok(patchPart.outputs.length >= 1);
  assert.equal(checkBrep(patchPart.outputs[0].brep, { strict: true }).valid, true);

  // Save/reopen round-trip + parameter edit h: 25 -> 45 preserves ALL 5 canonical region IDs!
  const persisted = JSON.parse(JSON.stringify(solved25.entities3d)) as Sketch3DEntity[];
  const solved45 = solveForHeight(45, persisted);
  assert.equal(solved45.ok, true);
  const loops45 = extractPlanarLoops3D({
    sketches2d: solved45.sketches2d,
    entities3d: solved45.entities3d,
  });
  assert.deepEqual(loops45.map(l => l.id), loops25.map(l => l.id));
  const reopenedChosen = loops45.find(l => l.id === chosen.id)!;
  assert.ok(reopenedChosen.area > chosen.area + 100);
});

test('#3895 [4]: curved 3D planar loop (line3d + arc3d on 45-degree tilted plane) extracts and extrudes cleanly', () => {
  const s = Math.SQRT1_2;
  // Tilted plane z = y (normal = [0, -s, s]), semicircle radius 10 from (0,0,0) to (20,0,0) with apex (10, 10*s, 10*s)
  const entities: Sketch3DEntity[] = [
    { kind: 'point3d', id: 'p0', at: [0, 0, 0] },
    { kind: 'point3d', id: 'p1', at: [20, 0, 0] },
    { kind: 'point3d', id: 'pm', at: [10, 10 * s, 10 * s] },
    { kind: 'line3d', id: 'chord', startPointId: 'p0', endPointId: 'p1' },
    { kind: 'arc3d', id: 'semi', startPointId: 'p0', throughPointId: 'pm', endPointId: 'p1' },
  ];
  const loops = extractPlanarLoops3D({ entities3d: entities });
  assert.equal(loops.length, 1);
  assert.equal(loops[0].id, 'loop3d[chord,semi]');
  assert.ok(Math.abs(loops[0].area - 0.5 * Math.PI * 100) < 0.05);

  const builtPart = partSnapshot({
    version: 1,
    parameters: {},
    nodes: [
      loops[0].sketchNode,
      { kind: 'extrude', sketch: 0, height: 4 },
    ],
  });
  assert.ok(builtPart.outputs.length >= 1);
  assert.equal(checkBrep(builtPart.outputs[0].brep, { strict: true }).valid, true);
});

test('#3895 [5]: tilted 3D cubic spline3d loop (reversed orientation) & split circle dual half-moons extract cleanly', () => {
  const s = Math.SQRT1_2;
  // Reversed orientation cubic Bézier spline3d on tilted plane z = y from (20,0,0) -> (0,0,0) with chord (0,0,0) -> (20,0,0)
  const entities: Sketch3DEntity[] = [
    { kind: 'point3d', id: 'p0', at: [0, 0, 0] },
    { kind: 'point3d', id: 'p1', at: [20, 0, 0] },
    { kind: 'point3d', id: 'c1', at: [16, 12 * s, 12 * s] },
    { kind: 'point3d', id: 'c2', at: [4, 12 * s, 12 * s] },
    { kind: 'line3d', id: 'base', startPointId: 'p0', endPointId: 'p1' },
    { kind: 'spline3d', id: 'arch', controlPointIds: ['p1', 'c1', 'c2', 'p0'] },
  ];
  const loops = extractPlanarLoops3D({ entities3d: entities });
  assert.equal(loops.length, 1);
  assert.equal(loops[0].id, 'loop3d[arch,base]');
  assert.ok(loops[0].area > 100);
  const builtSpline = partSnapshot({
    version: 1,
    parameters: {},
    nodes: [loops[0].sketchNode, { kind: 'extrude', sketch: 0, height: 3 }],
  });
  assert.equal(checkBrep(builtSpline.outputs[0].brep, { strict: true }).valid, true);

  // Chord splitting a circle on XY into 2 distinct half-moons sharing identical source IDs
  const splitLoops = extractPlanarLoops3D({
    sketches2d: [{
      sketchId: 'sk',
      plane: xyPlane(0),
      shapes: [{ kind: 'circle', c: [0, 0], r: 10 }],
    }],
    entities3d: [
      { kind: 'point3d', id: 'a', at: [-10, 0, 0] },
      { kind: 'point3d', id: 'b', at: [10, 0, 0] },
      { kind: 'line3d', id: 'cut', startPointId: 'a', endPointId: 'b' },
    ],
  });
  assert.equal(splitLoops.length, 2);
  assert.deepEqual(splitLoops.map(l => l.id), ['loop3d[cut,sk_e1]#1', 'loop3d[cut,sk_e1]#2']);
  for (const half of splitLoops) {
    assert.ok(Math.abs(half.area - 0.5 * Math.PI * 100) < 0.1);
  }
});

test('#3980 [6]: antiparallel offset vertical plane deduplication & 5+ control-point / closed spline3d NURBS preservation', () => {
  // 1. Vertical offset plane x = 20 with ±2e-6 Z-tilt noise across corners (producing [+1,0,+2e-6] and [+1,0,-2e-6] normals)
  const verticalRect: Sketch3DEntity[] = [
    { kind: 'point3d', id: 'v0', at: [20, 0, 0] },
    { kind: 'point3d', id: 'v1', at: [20 + 2e-5, 10, 0] },
    { kind: 'point3d', id: 'v2', at: [20, 10, 10] },
    { kind: 'point3d', id: 'v3', at: [20, 0, 10] },
    { kind: 'line3d', id: 'e1', startPointId: 'v0', endPointId: 'v1' },
    { kind: 'line3d', id: 'e2', startPointId: 'v1', endPointId: 'v2' },
    { kind: 'line3d', id: 'e3', startPointId: 'v2', endPointId: 'v3' },
    { kind: 'line3d', id: 'e4', startPointId: 'v3', endPointId: 'v0' },
  ];
  const vertLoops = extractPlanarLoops3D({ entities3d: verticalRect });
  assert.equal(vertLoops.length, 1, `expected exactly 1 deduplicated loop on x=20, got ${vertLoops.map(l => l.id).join(', ')}`);
  assert.equal(vertLoops[0].id, 'loop3d[e1,e2,e3,e4]');
  assert.ok(Math.abs(vertLoops[0].area - 100) < 0.05);

  // 2. 5-control-point planar spline3d + closing line3d must preserve NURBS (never degrade to straight line!)
  const spline5Entities: Sketch3DEntity[] = [
    { kind: 'point3d', id: 'p0', at: [0, 0, 5] },
    { kind: 'point3d', id: 'p1', at: [5, 12, 5] },
    { kind: 'point3d', id: 'p2', at: [10, 16, 5] },
    { kind: 'point3d', id: 'p3', at: [15, 12, 5] },
    { kind: 'point3d', id: 'p4', at: [20, 0, 5] },
    { kind: 'spline3d', id: 'sp5', controlPointIds: ['p0', 'p1', 'p2', 'p3', 'p4'] },
    { kind: 'line3d', id: 'chord', startPointId: 'p4', endPointId: 'p0' },
  ];
  const sp5Loops = extractPlanarLoops3D({ entities3d: spline5Entities });
  assert.equal(sp5Loops.length, 1);
  assert.equal(sp5Loops[0].id, 'loop3d[chord,sp5]');
  assert.ok(sp5Loops[0].outer.some(seg => seg.kind === 'nurbs'), '5-control-point spline3d must preserve NURBS segment');
  assert.ok(sp5Loops[0].area > 150, `expected curved area > 150, got ${sp5Loops[0].area}`);
  const builtSp5 = partSnapshot({
    version: 1,
    parameters: {},
    nodes: [sp5Loops[0].sketchNode, { kind: 'extrude', sketch: 0, height: 4 }],
  });
  assert.equal(checkBrep(builtSp5.outputs[0].brep, { strict: true }).valid, true);

  // 3. Single closed 5-point spline3d (start === end) extracts a valid curved closed loop!
  const closedSpline: Sketch3DEntity[] = [
    { kind: 'point3d', id: 'c0', at: [0, 0, 10] },
    { kind: 'point3d', id: 'c1', at: [12, 0, 10] },
    { kind: 'point3d', id: 'c2', at: [12, 12, 10] },
    { kind: 'point3d', id: 'c3', at: [0, 12, 10] },
    { kind: 'spline3d', id: 'closed_sp', controlPointIds: ['c0', 'c1', 'c2', 'c3', 'c0'] },
  ];
  const closedLoops = extractPlanarLoops3D({ entities3d: closedSpline });
  assert.equal(closedLoops.length, 1, 'single closed spline3d must extract 1 loop');
  assert.equal(closedLoops[0].id, 'loop3d[closed_sp]');
  assert.ok(closedLoops[0].outer.every(seg => seg.kind === 'nurbs'));
  assert.ok(closedLoops[0].area > 20);
});
