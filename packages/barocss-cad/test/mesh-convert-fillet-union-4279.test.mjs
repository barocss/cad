import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  brepFromPrismatic,
  checkBrep,
  exportStep,
  finishBrepEdges,
  importStep,
  meshConvert,
  prismaticFromProfile,
  tessellateBrep,
  transformBrep,
} from '../dist/index.js';

function makeBox(x0, y0, z0, x1, y1, z1, tag = 'box') {
  return brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'line', start: [x0, y0] },
        { kind: 'line', start: [x1, y0] },
        { kind: 'line', start: [x1, y1] },
        { kind: 'line', start: [x0, y1] },
      ],
      from: z0,
      height: z1 - z0,
      tag,
    }),
    { id: tag },
  );
}

function makeCylinderZ(cx, cy, r, h, tag = 'cyl') {
  return brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' },
        { kind: 'arc', start: [cx - r, cy], center: [cx, cy], direction: 'ccw' },
      ],
      from: 0,
      height: h,
      tag,
    }),
    { id: tag },
  );
}

test('#4279 mesh-convert recovers 4 quarter-cylinder fillets and 6 tangent/cap planes on filleted box across spq=4,8,16', () => {
  const box = makeBox(0, 0, 0, 40, 30, 20, 'b4279');
  const vMap = new Map(box.vertices.map(v => [v.id, v.point]));
  const verticalEdgeIds = box.edges
    .filter(e => {
      const a = vMap.get(e.vertices[0]);
      const b = vMap.get(e.vertices[1]);
      return Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6;
    })
    .map(e => e.id);
  assert.equal(verticalEdgeIds.length, 4);

  const filleted = finishBrepEdges(box, verticalEdgeIds, 4, 'fillet', 'fb4279');
  const exactVolume = (40 * 30 - 4 * (16 - 4 * Math.PI)) * 20;

  for (const spq of [4, 8, 16]) {
    const tess = tessellateBrep(filleted, { segmentsPerQuarter: spq });
    const conv = meshConvert({ positions: tess.positions, indices: tess.indices }, { id: `fb_spq${spq}` });
    assert.equal(conv.ok, true, `spq=${spq} must succeed`);
    assert.deepEqual(
      conv.recognizedFaces,
      { plane: 6, cylinder: 4, sphere: 0, cone: 0 },
      `spq=${spq} expected 6 planes + 4 fillet cylinders`,
    );
    assert.equal(conv.unrecognizedTriangleCount, 0, `spq=${spq} must have 0 unrecognized triangles`);
    assert.equal(conv.unrecognizedClusters.length, 0);
    assert.equal(checkBrep(conv.body, { strict: true }).valid, true);
    const relAnalyticErr = Math.abs(conv.volumeBrepMm3 - exactVolume) / exactVolume;
    assert.ok(relAnalyticErr < 1e-4, `spq=${spq} B-Rep volume should match analytic filleted box (rel=${relAnalyticErr})`);
  }
});

test('#4279 mesh-convert recovers parallel Boolean-union cylinders (>180° major arcs) and perpendicular cross-pipe cylinders', () => {
  const unionParallel = booleanAnalytic(
    makeCylinderZ(0, 0, 12, 25, 'c1'),
    makeCylinderZ(16, 0, 12, 25, 'c2'),
    'union',
    'u4279',
  );
  for (const spq of [4, 8, 16]) {
    const tess = tessellateBrep(unionParallel, { segmentsPerQuarter: spq });
    const conv = meshConvert({ positions: tess.positions, indices: tess.indices }, { id: `uc_spq${spq}` });
    assert.equal(conv.ok, true);
    assert.deepEqual(
      conv.recognizedFaces,
      { plane: 2, cylinder: 2, sphere: 0, cone: 0 },
      `spq=${spq} expected 2 cap planes + 2 partial major-arc cylinders`,
    );
    assert.equal(conv.unrecognizedTriangleCount, 0);
    assert.equal(checkBrep(conv.body, { strict: true }).valid, true);
  }

  // Perpendicular cross-pipe cylinder union with 3D Steinmetz saddle intersections
  const mainCyl = makeCylinderZ(0, 0, 12, 30, 'cmain');
  const crossCyl = transformBrep(makeCylinderZ(0, 0, 8, 36, 'ccross'), {
    matrix: [0, 0, 1, 0, 1, 0, -1, 0, 0],
    offset: [-18, 0, 15],
  });
  const unionCross = booleanAnalytic(mainCyl, crossCyl, 'union', 'ucross4279');
  const crossTess = tessellateBrep(unionCross, { segmentsPerQuarter: 16 });
  const crossConv = meshConvert({ positions: crossTess.positions, indices: crossTess.indices }, { id: 'cross_spq16' });
  assert.equal(crossConv.ok, true);
  assert.deepEqual(crossConv.recognizedFaces, { plane: 4, cylinder: 6, sphere: 0, cone: 0 });
  assert.equal(crossConv.unrecognizedTriangleCount, 0);
  assert.equal(checkBrep(crossConv.body, { strict: true }).valid, true);

  const stepText = exportStep(crossConv.body, { name: 'cross_pipe_4279' });
  const reimported = importStep(stepText);
  assert.equal(checkBrep(reimported, { strict: true }).valid, true);
});
