import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkBrep,
  extrudeSurfaceSheet,
  lineCurve,
  ruledSurface,
  sketchToWorldCurves,
} from '../dist/index.js';

function makeRectCurves(halfW = 10, halfH = 10, z = 0) {
  return [
    lineCurve('r0', [-halfW, -halfH, z], [halfW, -halfH, z]),
    lineCurve('r1', [halfW, -halfH, z], [halfW, halfH, z]),
    lineCurve('r2', [halfW, halfH, z], [-halfW, halfH, z]),
    lineCurve('r3', [-halfW, halfH, z], [-halfW, -halfH, z]),
  ];
}

function assertPlanarBilinearFace(face, tol = 1e-6) {
  const cp = face.surface.controlPoints;
  assert.equal(cp.length, 2);
  assert.equal(cp[0].length, 2);
  const p00 = cp[0][0], p01 = cp[0][1], p10 = cp[1][0], p11 = cp[1][1];
  const u = [p10[0] - p00[0], p10[1] - p00[1], p10[2] - p00[2]];
  const v = [p01[0] - p00[0], p01[1] - p00[1], p01[2] - p00[2]];
  const nx = u[1] * v[2] - u[2] * v[1];
  const ny = u[2] * v[0] - u[0] * v[2];
  const nz = u[0] * v[1] - u[1] * v[0];
  const nLen = Math.hypot(nx, ny, nz);
  assert.ok(nLen > 1e-9, `face ${face.id} has degenerate normal`);
  const d = [p11[0] - p00[0], p11[1] - p00[1], p11[2] - p00[2]];
  const planarityErr = Math.abs(d[0] * nx + d[1] * ny + d[2] * nz) / nLen;
  assert.ok(planarityErr <= tol, `face ${face.id} warped by ${planarityErr} mm`);
  return [nx / nLen, ny / nLen, nz / nLen];
}

test('(1) ruledSurface 3-plane 3D draft miter produces exact corner coordinates, coplanar top, and planar faces (#3749)', () => {
  const curves = makeRectCurves(10, 10, 0);
  for (const draftAngle of [30, 45]) {
    const length = 10;
    const rad = (draftAngle * Math.PI) / 180;
    const expectedZ = length * Math.cos(rad);
    const expectedFlare = length * Math.sin(rad);

    const res = ruledSurface({
      id: `miter_${draftAngle}`,
      curves,
      referenceNormal: [0, 0, 1],
      directionMode: 'direction',
      direction: [0, 0, 1],
      length,
      draftAngle,
      cornerMode: 'miter',
    });
    const chk = checkBrep(res.brep, { strict: true });
    assert.equal(chk.valid, true, `draft=${draftAngle}° strict check failed: ${chk.issues.join('; ')}`);
    assert.equal(res.report.miteredCorners, 4);
    assert.equal(res.brep.shells.length, 1);

    const topVerts = res.brep.vertices.filter(v => v.point[2] > 1);
    assert.equal(topVerts.length, 4, `draft=${draftAngle}° should have 4 shared mitered top corners`);
    for (const v of topVerts) {
      assert.ok(Math.abs(v.point[2] - expectedZ) < 1e-6, `draft=${draftAngle}° top Z=${v.point[2]} != ${expectedZ}`);
      assert.ok(Math.abs(Math.abs(v.point[0]) - (10 + expectedFlare)) < 1e-6, `draft=${draftAngle}° top |X|=${Math.abs(v.point[0])} != ${10 + expectedFlare}`);
      assert.ok(Math.abs(Math.abs(v.point[1]) - (10 + expectedFlare)) < 1e-6, `draft=${draftAngle}° top |Y|=${Math.abs(v.point[1])} != ${10 + expectedFlare}`);
    }

    for (const face of res.brep.faces) {
      const n = assertPlanarBilinearFace(face, 1e-7);
      // Outward drafted wall normal has |n.z| === sin(draftAngle)
      assert.ok(
        Math.abs(Math.abs(n[2]) - Math.sin(rad)) < 1e-6,
        `draft=${draftAngle}° face ${face.id} normal Z=${n[2]} does not match sin(${draftAngle}°)=${Math.sin(rad)}`,
      );
    }
  }

  // Also verify 'tangent' mode with 30° draft angle gives exact 3-plane miter (Z = L*sin(30°) = 5, flare = L*cos(30°) = 8.6603)
  const tanRes = ruledSurface({
    id: 'miter_tangent_30',
    curves,
    referenceNormal: [0, 0, 1],
    directionMode: 'tangent',
    length: 10,
    draftAngle: 30,
    cornerMode: 'miter',
  });
  assert.equal(checkBrep(tanRes.brep, { strict: true }).valid, true);
  assert.equal(tanRes.report.miteredCorners, 4);
  const tanTop = tanRes.brep.vertices.filter(v => v.point[2] > 1);
  assert.equal(tanTop.length, 4);
  for (const v of tanTop) {
    assert.ok(Math.abs(v.point[2] - 5.0) < 1e-6, `tangent 30° Z=${v.point[2]} != 5.0`);
    assert.ok(Math.abs(Math.abs(v.point[0]) - (10 + 10 * Math.cos(Math.PI / 6))) < 1e-6);
    assert.ok(Math.abs(Math.abs(v.point[1]) - (10 + 10 * Math.cos(Math.PI / 6))) < 1e-6);
  }
});

test('(2) ruledSurface cornerMode="split" separates top vertices & side edges while honoring exact per-segment rulings (#3749)', () => {
  const curves = makeRectCurves(10, 10, 0);
  const length = 10;
  const draftAngle = 30;
  const rad = (draftAngle * Math.PI) / 180;
  const expectedZ = length * Math.cos(rad);
  const expectedFlare = length * Math.sin(rad);

  const res = ruledSurface({
    id: 'split_rect_30',
    curves,
    referenceNormal: [0, 0, 1],
    directionMode: 'direction',
    direction: [0, 0, 1],
    length,
    draftAngle,
    cornerMode: 'split',
  });
  const chk = checkBrep(res.brep, { strict: true });
  assert.equal(chk.valid, true, `split strict check failed: ${chk.issues.join('; ')}`);
  assert.equal(res.report.miteredCorners, 0);
  assert.equal(res.brep.faces.length, 4);

  const botVerts = res.brep.vertices.filter(v => Math.abs(v.point[2]) < 1e-6);
  const topVerts = res.brep.vertices.filter(v => v.point[2] > 1);
  assert.equal(botVerts.length, 4, '4 shared bottom corners');
  assert.equal(topVerts.length, 8, '8 distinct split top vertices (2 per corner)');

  // Every face must be strictly planar with exact 30° draft angle and exact length=10 side rulings (no twist!)
  for (const face of res.brep.faces) {
    const n = assertPlanarBilinearFace(face, 1e-7);
    assert.ok(Math.abs(Math.abs(n[2]) - Math.sin(rad)) < 1e-6);
    const cp = face.surface.controlPoints;
    for (let endIdx = 0; endIdx < 2; endIdx++) {
      const b = cp[endIdx][0];
      const t = cp[endIdx][1];
      const segLen = Math.hypot(t[0] - b[0], t[1] - b[1], t[2] - b[2]);
      assert.ok(Math.abs(segLen - length) < 1e-6, `split side ruling length ${segLen} != ${length}`);
      assert.ok(Math.abs(t[2] - expectedZ) < 1e-6, `split top Z ${t[2]} != ${expectedZ}`);
      const horiz = Math.hypot(t[0] - b[0], t[1] - b[1]);
      assert.ok(Math.abs(horiz - expectedFlare) < 1e-6, `split horizontal flare ${horiz} != ${expectedFlare}`);
    }
  }
});

test('(3) extrudeSurfaceSheet symmetric & two-sided draft stays anchored at Z=0 sketch and mirrors cleanly (#3749)', () => {
  const rectCurves = makeRectCurves(10, 10, 0);
  const draftAngle = 15;
  const tan15 = Math.tan((draftAngle * Math.PI) / 180);

  // (3a) Symmetric: distance=20 -> Z in [-10, +10], exact 20x20 at Z=0, exact symmetric 25.359x25.359 at Z=±10
  const sym = extrudeSurfaceSheet({
    id: 'sym_draft',
    curves: rectCurves,
    axis: [0, 0, 1],
    distance: 20,
    direction: 'symmetric',
    draftAngle,
  });
  const chkSym = checkBrep(sym.brep, { strict: true });
  assert.equal(chkSym.valid, true, `symmetric draft strict check failed: ${chkSym.issues.join('; ')}`);
  assert.equal(sym.brep.shells.length, 1, 'both halves must be stitched into 1 connected open sheet');
  assert.equal(sym.brep.faces.length, 8);

  const z0Verts = sym.brep.vertices.filter(v => Math.abs(v.point[2]) < 1e-6);
  const posVerts = sym.brep.vertices.filter(v => v.point[2] > 1);
  const negVerts = sym.brep.vertices.filter(v => v.point[2] < -1);
  assert.equal(z0Verts.length, 4, 'Z=0 sketch plane must have 4 shared anchor vertices');
  assert.equal(posVerts.length, 4);
  assert.equal(negVerts.length, 4);

  for (const v of z0Verts) {
    assert.ok(Math.abs(Math.abs(v.point[0]) - 10) < 1e-6, `Z=0 |X| drifted to ${v.point[0]}`);
    assert.ok(Math.abs(Math.abs(v.point[1]) - 10) < 1e-6, `Z=0 |Y| drifted to ${v.point[1]}`);
  }
  const expectedSymHalf = 10 + 10 * tan15;
  for (const v of posVerts) {
    assert.ok(Math.abs(v.point[2] - 10) < 1e-6, `pos Z=${v.point[2]} != 10`);
    assert.ok(Math.abs(Math.abs(v.point[0]) - expectedSymHalf) < 1e-5);
    assert.ok(Math.abs(Math.abs(v.point[1]) - expectedSymHalf) < 1e-5);
  }
  for (const v of negVerts) {
    assert.ok(Math.abs(v.point[2] + 10) < 1e-6, `neg Z=${v.point[2]} != -10`);
    assert.ok(Math.abs(Math.abs(v.point[0]) - expectedSymHalf) < 1e-5);
    assert.ok(Math.abs(Math.abs(v.point[1]) - expectedSymHalf) < 1e-5);
  }

  // (3b) Two-sided: distance=12, distance2=6 -> exact 20x20 at Z=0, Z=+12 & Z=-6 with exact independent draft widths
  const two = extrudeSurfaceSheet({
    id: 'two_draft',
    curves: rectCurves,
    axis: [0, 0, 1],
    distance: 12,
    distance2: 6,
    direction: 'two',
    draftAngle,
  });
  assert.equal(checkBrep(two.brep, { strict: true }).valid, true);
  assert.equal(two.brep.shells.length, 1);
  const twoZ0 = two.brep.vertices.filter(v => Math.abs(v.point[2]) < 1e-6);
  const twoPos = two.brep.vertices.filter(v => v.point[2] > 1);
  const twoNeg = two.brep.vertices.filter(v => v.point[2] < -1);
  for (const v of twoZ0) {
    assert.ok(Math.abs(Math.abs(v.point[0]) - 10) < 1e-6);
    assert.ok(Math.abs(Math.abs(v.point[1]) - 10) < 1e-6);
  }
  for (const v of twoPos) {
    assert.ok(Math.abs(v.point[2] - 12) < 1e-6);
    assert.ok(Math.abs(Math.abs(v.point[0]) - (10 + 12 * tan15)) < 1e-5);
  }
  for (const v of twoNeg) {
    assert.ok(Math.abs(v.point[2] + 6) < 1e-6);
    assert.ok(Math.abs(Math.abs(v.point[0]) - (10 + 6 * tan15)) < 1e-5);
  }

  // (3c) Curved closed circle sketch with symmetric draft -> stitched strictly manifold hourglass/flare shroud
  const circleCurves = sketchToWorldCurves('circ', {
    outer: [{ kind: 'arc', start: [10, 0], center: [0, 0], direction: 'ccw' }],
  });
  const circSym = extrudeSurfaceSheet({
    id: 'circ_sym_draft',
    curves: circleCurves,
    axis: [0, 0, 1],
    distance: 20,
    direction: 'symmetric',
    draftAngle,
  });
  assert.equal(checkBrep(circSym.brep, { strict: true }).valid, true);
  assert.equal(circSym.brep.shells.length, 1);
  const circZ0 = circSym.brep.vertices.filter(v => Math.abs(v.point[2]) < 1e-6);
  const circPos = circSym.brep.vertices.filter(v => v.point[2] > 1);
  const circNeg = circSym.brep.vertices.filter(v => v.point[2] < -1);
  for (const v of circZ0) assert.ok(Math.abs(Math.hypot(v.point[0], v.point[1]) - 10) < 1e-5);
  for (const v of circPos) assert.ok(Math.abs(Math.hypot(v.point[0], v.point[1]) - expectedSymHalf) < 1e-4);
  for (const v of circNeg) assert.ok(Math.abs(Math.hypot(v.point[0], v.point[1]) - expectedSymHalf) < 1e-4);
});

function makeFullCircleNurbs(id, radius = 10, z = 0) {
  const w = Math.SQRT1_2;
  return {
    kind: 'curve',
    id,
    degree: 2,
    knots: [0, 0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1, 1],
    controlPoints: [
      [radius, 0, z],
      [radius, radius, z],
      [0, radius, z],
      [-radius, radius, z],
      [-radius, 0, z],
      [-radius, -radius, z],
      [0, -radius, z],
      [radius, -radius, z],
      [radius, 0, z],
    ],
    weights: [1, w, 1, w, 1, w, 1, w, 1],
  };
}

function assertZeroOrphans(brep, label) {
  const edgeIdsInLoops = new Set(brep.coedges.map(ce => ce.edge));
  for (const e of brep.edges) {
    assert.ok(edgeIdsInLoops.has(e.id), `${label}: orphan edge ${e.id} not referenced by any coedge`);
  }
  const vertIdsInEdges = new Set();
  for (const e of brep.edges) {
    vertIdsInEdges.add(e.vertices[0]);
    vertIdsInEdges.add(e.vertices[1]);
  }
  for (const v of brep.vertices) {
    assert.ok(vertIdsInEdges.has(v.id), `${label}: orphan vertex ${v.id} not referenced by any edge`);
  }
}

test('(4) ruledSurface & extrudeSurfaceSheet on single closed curves (closed && n === 1) emit zero orphan vertices/edges and pass strict B-Rep (#3782)', () => {
  const fullCircle = makeFullCircleNurbs('circle_360', 10, 0);

  // (4a) Single 360-deg rational NURBS circle across miter/split and draftAngle 0°/15°
  for (const cornerMode of ['miter', 'split']) {
    for (const draftAngle of [0, 15]) {
      const length = 10;
      const rad = (draftAngle * Math.PI) / 180;
      const res = ruledSurface({
        id: `single_circle_${cornerMode}_${draftAngle}`,
        curves: [fullCircle],
        referenceNormal: [0, 0, 1],
        directionMode: 'direction',
        direction: [0, 0, 1],
        length,
        draftAngle,
        cornerMode,
      });
      const chk = checkBrep(res.brep, { strict: true });
      assert.equal(chk.valid, true, `circle (${cornerMode}, draft=${draftAngle}°) strict check failed: ${chk.issues.join('; ')}`);
      assert.equal(res.report.closedLoop, true);
      assert.equal(res.brep.faces.length, 1);
      assert.equal(res.brep.vertices.length, 2, `circle (${cornerMode}, draft=${draftAngle}°) must have exactly 2 vertices (1 bottom + 1 top), got ${res.brep.vertices.length}`);
      assert.equal(res.brep.edges.length, 3, `circle (${cornerMode}, draft=${draftAngle}°) must have exactly 3 edges (bottom + top + seam), got ${res.brep.edges.length}`);
      assertZeroOrphans(res.brep, `circle_${cornerMode}_${draftAngle}`);

      const topV = res.brep.vertices.find(v => v.point[2] > 1);
      assert.ok(topV, 'top seam vertex exists');
      assert.ok(Math.abs(topV.point[2] - length * Math.cos(rad)) < 1e-5);
      assert.ok(Math.abs(Math.hypot(topV.point[0], topV.point[1]) - (10 + length * Math.sin(rad))) < 1e-4);
    }
  }

  // (4b) extrudeSurfaceSheet on single 360-deg NURBS circle: direction='one' (0° & 15°) and 'symmetric' (15°)
  const extOne0 = extrudeSurfaceSheet({
    id: 'single_circle_ext_one_0',
    curves: [fullCircle],
    axis: [0, 0, 1],
    distance: 12,
    direction: 'one',
    draftAngle: 0,
  });
  assert.equal(checkBrep(extOne0.brep, { strict: true }).valid, true);
  assert.equal(extOne0.brep.vertices.length, 2);
  assert.equal(extOne0.brep.edges.length, 3);
  assertZeroOrphans(extOne0.brep, 'extOne0');

  const extOne15 = extrudeSurfaceSheet({
    id: 'single_circle_ext_one_15',
    curves: [fullCircle],
    axis: [0, 0, 1],
    distance: 12,
    direction: 'one',
    draftAngle: 15,
  });
  assert.equal(checkBrep(extOne15.brep, { strict: true }).valid, true);
  assert.equal(extOne15.brep.vertices.length, 2);
  assert.equal(extOne15.brep.edges.length, 3);
  assertZeroOrphans(extOne15.brep, 'extOne15');

  const extSym15 = extrudeSurfaceSheet({
    id: 'single_circle_ext_sym_15',
    curves: [fullCircle],
    axis: [0, 0, 1],
    distance: 20,
    direction: 'symmetric',
    draftAngle: 15,
  });
  assert.equal(checkBrep(extSym15.brep, { strict: true }).valid, true);
  assert.equal(extSym15.brep.shells.length, 1);
  assert.equal(extSym15.brep.faces.length, 2);
  assert.equal(extSym15.brep.vertices.length, 3);
  assert.equal(extSym15.brep.edges.length, 5);
  assertZeroOrphans(extSym15.brep, 'extSym15');
  const expectedSymR = 10 + 10 * Math.tan((15 * Math.PI) / 180);
  for (const v of extSym15.brep.vertices) {
    if (Math.abs(v.point[2]) > 1) {
      assert.ok(Math.abs(Math.hypot(v.point[0], v.point[1]) - expectedSymR) < 1e-4);
    } else {
      assert.ok(Math.abs(Math.hypot(v.point[0], v.point[1]) - 10) < 1e-5);
    }
  }

  // (4c) Single closed smooth cubic B-spline (G1-smooth seam)
  const smoothCubic = {
    kind: 'curve',
    id: 'smooth_closed_cubic',
    degree: 3,
    knots: [0, 0, 0, 0, 0.25, 0.5, 0.75, 1, 1, 1, 1],
    controlPoints: [
      [10, 0, 0],
      [10, 8, 0],
      [-10, 12, 0],
      [-12, 0, 0],
      [-10, -12, 0],
      [10, -8, 0],
      [10, 0, 0],
    ],
    weights: [1, 1, 1, 1, 1, 1, 1],
  };
  const smoothRes = ruledSurface({
    id: 'single_smooth_cubic_15',
    curves: [smoothCubic],
    referenceNormal: [0, 0, 1],
    directionMode: 'direction',
    direction: [0, 0, 1],
    length: 10,
    draftAngle: 15,
    cornerMode: 'miter',
  });
  assert.equal(checkBrep(smoothRes.brep, { strict: true }).valid, true);
  assert.equal(smoothRes.brep.vertices.length, 2);
  assert.equal(smoothRes.brep.edges.length, 3);
  assertZeroOrphans(smoothRes.brep, 'smoothCubic');

  // (4d) Adversarial: single closed 1-curve teardrop WITH a G0 kink at the seam (startRuling != endRuling under draft)
  const teardrop = {
    kind: 'curve',
    id: 'teardrop_kink',
    degree: 3,
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: [
      [0, 0, 0],
      [20, 15, 0],
      [20, -15, 0],
      [0, 0, 0],
    ],
    weights: [1, 1, 1, 1],
  };
  const tdMiter = ruledSurface({
    id: 'teardrop_miter',
    curves: [teardrop],
    referenceNormal: [0, 0, 1],
    directionMode: 'direction',
    direction: [0, 0, 1],
    length: 10,
    draftAngle: 15,
    cornerMode: 'miter',
  });
  assert.equal(checkBrep(tdMiter.brep, { strict: true }).valid, true);
  assert.equal(tdMiter.report.miteredCorners, 1);
  assert.equal(tdMiter.brep.vertices.length, 2);
  assert.equal(tdMiter.brep.edges.length, 3);
  assertZeroOrphans(tdMiter.brep, 'tdMiter');

  const tdSplit = ruledSurface({
    id: 'teardrop_split',
    curves: [teardrop],
    referenceNormal: [0, 0, 1],
    directionMode: 'direction',
    direction: [0, 0, 1],
    length: 10,
    draftAngle: 15,
    cornerMode: 'split',
  });
  assert.equal(checkBrep(tdSplit.brep, { strict: true }).valid, true);
  assert.equal(tdSplit.report.miteredCorners, 0);
  assert.equal(tdSplit.brep.vertices.length, 2, 'single closed curve keeps 1 closed periodic seam (2 vertices, zero orphans)');
  assert.equal(tdSplit.brep.edges.length, 3, 'single closed curve keeps 1 closed periodic seam (3 edges, zero orphans)');
  assertZeroOrphans(tdSplit.brep, 'tdSplit');
});
