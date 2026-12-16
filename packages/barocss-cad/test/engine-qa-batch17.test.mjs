import test from 'node:test';
import assert from 'node:assert/strict';
import {
  boundaryFillSolid,
  buildCurvedSurfaceChamfer,
  buildSketch3DSplineCurve,
  checkBrep,
  coTessellateBrepWatertight,
  dxfToSketchCurves,
  emptyCadPart,
  evaluateCadPart,
  filletEdgesResilient,
  filletSetbackVertexBlend,
  interpolateCurvePlain,
  lineCurve,
  loftSurfaceSheet,
  parseDxf,
  perFaceShell,
  prismaticFromProfile,
  brepFromPrismatic,
  sweepSurfaceSheet,
  trimSurfaceSheet,
  TrimExtendError,
} from '../dist/index.js';
import { createBoxBrep } from '../dist/api/index.js';

test('#4422 [P2]: coTessellateBrepWatertight reports isWatertight=true and tJunctionCount=0 on boundaryFillSolid wavy multi-split cells', () => {
  let cid = 0;
  function makeWavySheet(zBase, amp) {
    const curves = [];
    for (let i = 0; i <= 4; i++) {
      const x = -25 + (50 * i) / 4;
      const row = [];
      for (let j = 0; j <= 4; j++) {
        const y = -25 + (50 * j) / 4;
        row.push([x, y, zBase + amp * Math.sin((x / 25) * Math.PI) * Math.cos((y / 25) * Math.PI * 0.5)]);
      }
      curves.push([buildSketch3DSplineCurve({ id: `sp_${++cid}`, points: row })]);
    }
    return loftSurfaceSheet({ sections: curves, smooth: true }).brep;
  }

  const box = createBoxBrep(30, 30, 30, { origin: [-15, -15, 0] });
  const sol = boundaryFillSolid([
    { kind: 'brep', id: 'box', brep: box },
    { kind: 'brep', id: 'w1', brep: makeWavySheet(10, 2) },
    { kind: 'brep', id: 'w2', brep: makeWavySheet(20, -2) },
  ], { indices: [1] });

  const { verification } = coTessellateBrepWatertight(sol.brep);
  assert.equal(verification.isWatertight, true);
  assert.equal(verification.isManifold, true);
  assert.equal(verification.tJunctionCount, 0);
  assert.equal(verification.openBoundaryEdgeCount, 0);
  assert.equal(verification.eulerCharacteristic, 2);
});

test('#4406 [P1]: trimSurfaceSheet refuses dangling partial intersection cuts cleanly with TrimExtendError instead of self-touching slit loops', () => {
  let id = 0;
  const toC = c => ({ kind: 'curve', id: `c${++id}`, degree: c.degree, knots: c.knots, controlPoints: c.points, weights: c.weights });
  const seg = (a, b) => lineCurve(`l${++id}`, a, b);

  const s1 = sweepSurfaceSheet({
    id: 's1',
    profile: [seg([0, -20, 0], [0, 20, 0])],
    path: [toC(interpolateCurvePlain([[0, 0, 0], [15, 0, 4], [30, 0, 0]], 3))],
    twistAngle: 20,
  });
  const s2 = sweepSurfaceSheet({
    id: 's2',
    profile: [seg([15, -12, -10], [15, -12, 10])],
    path: [toC(interpolateCurvePlain([[15, -12, 0], [15, 0, 0], [15, 12, 0]], 3))],
    twistAngle: 15,
  });

  for (const keep of ['positive', 'negative', 'both']) {
    assert.throws(
      () => trimSurfaceSheet({ target: s1.brep, tool: { kind: 'brep', brep: s2.brep }, keep }),
      (err) => err instanceof TrimExtendError && err.code === 'GEOMETRY',
    );
  }
});

test('#4334 [P2]: buildCurvedSurfaceChamfer rejects out-of-domain distances and chained filletSetbackVertexBlend auto-disambiguates default id', () => {
  const XY = { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] };
  const c1 = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', plane: XY, profile: 'circle', center: [0, 0], radius: 10 },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 20 },
    ],
  }).outputs[0].brep;
  const topFace = c1.faces.find(f => f.name.includes('top'));
  const sideFace = c1.faces.find(f => !f.name.includes('top') && !f.name.includes('bottom'));
  const topEdge = c1.edges.find(e => e.name && e.name.includes('top'));

  assert.throws(
    () => buildCurvedSurfaceChamfer({
      surfaceA: topFace.surface,
      surfaceB: sideFace.surface,
      spine: topEdge.curve,
      distanceA: 25,
      distanceB: 2,
    }),
    (err) => err && err.name === 'BrepError',
  );

  // Chained filletSetbackVertexBlend on two distinct corners without explicit id
  const box = brepFromPrismatic(prismaticFromProfile({
    outer: [{ kind: 'line', start: [0, 0] }, { kind: 'line', start: [30, 0] }, { kind: 'line', start: [30, 30] }, { kind: 'line', start: [0, 30] }],
    from: 0, height: 30, tag: 'b',
  }), { id: 'b' });
  const edgesAt = (brep, pt) => {
    const vMap = new Map(brep.vertices.map(v => [v.id, v.point]));
    return brep.edges.filter(e => {
      const p0 = vMap.get(e.vertices[0]), p1 = vMap.get(e.vertices[1]);
      return Math.hypot(p0[0] - pt[0], p0[1] - pt[1], p0[2] - pt[2]) < 1e-4
        || Math.hypot(p1[0] - pt[0], p1[1] - pt[1], p1[2] - pt[2]) < 1e-4;
    }).map(e => e.name);
  };
  const r1 = filletSetbackVertexBlend(box, edgesAt(box, [0, 0, 30]), 3);
  const r2 = filletSetbackVertexBlend(r1.brep, edgesAt(r1.brep, [30, 30, 0]), 3);
  assert.equal(checkBrep(r2.brep, { strict: true }).valid, true);
});

test('#4434 [P0]: dxfToSketchCurves aborts exponential INSERT block DAG expansion with BUDGET/DXF_BUDGET_EXCEEDED before OOM', () => {
  const lines = ['0', 'SECTION', '2', 'BLOCKS'];
  for (let i = 0; i <= 22; i++) {
    lines.push('0', 'BLOCK', '2', `B${i}`, '10', '0', '20', '0');
    if (i === 0) {
      lines.push('0', 'LINE', '10', '0', '20', '0', '11', '1', '21', '0');
    } else {
      lines.push(
        '0', 'INSERT', '2', `B${i - 1}`, '10', '0', '20', '0',
        '0', 'INSERT', '2', `B${i - 1}`, '10', '1', '20', '0',
      );
    }
    lines.push('0', 'ENDBLK');
  }
  lines.push(
    '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'INSERT', '2', 'B22', '10', '0', '20', '0',
    '0', 'ENDSEC', '0', 'EOF',
  );
  const parsed = parseDxf(lines.join('\n'));
  assert.throws(
    () => dxfToSketchCurves(parsed.document),
    (err) => err && err.code === 'BUDGET' && (err.diagnostic?.diagnosticCode === 'DXF_BUDGET_EXCEEDED' || err.details?.diagnosticCode === 'DXF_BUDGET_EXCEEDED' || /maxExpandedEntities/.test(err.message)),
  );
});

test('#4433 [P1]: perFaceShell succeeds on top-filleted boxes (1, 2, and 4 edges) with uniform and differential wall thicknesses', () => {
  const box = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: 30 },
    ],
  }).outputs.at(-1).brep;

  const vm = new Map(box.vertices.map(v => [v.id, v.point]));
  const topEdges = box.edges
    .filter(e => Math.abs(vm.get(e.vertices[0])[2] - 30) < 1e-5 && Math.abs(vm.get(e.vertices[1])[2] - 30) < 1e-5)
    .map(e => e.name);
  const bot = box.faces.find(f => f.analytic?.kind === 'plane' && Math.abs(f.analytic.origin[2]) < 1e-5).name;
  const top = box.faces.find(f => f.analytic?.kind === 'plane' && Math.abs(f.analytic.origin[2] - 30) < 1e-5).name;

  for (const nEdges of [1, 2, 4]) {
    const bf = filletEdgesResilient(box, topEdges.slice(0, nEdges), 4).brep;
    const wallsUniform = {};
    const wallsDiff = {};
    for (const f of bf.faces) {
      if (f.name === bot) continue;
      wallsUniform[f.name] = 2;
      wallsDiff[f.name] = f.name === top ? 3 : 2;
    }
    const rU = perFaceShell(bf, wallsUniform, [bot]);
    assert.equal(checkBrep(rU.brep, { strict: true }).valid, true);
    assert.equal(rU.brep.shells.length, 1);

    const rD = perFaceShell(bf, wallsDiff, [bot]);
    assert.equal(checkBrep(rD.brep, { strict: true }).valid, true);
    assert.equal(rD.brep.shells.length, 1);
  }
});
