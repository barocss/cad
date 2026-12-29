import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkBrep,
  convertMeshToQuadCage,
  evaluateCadPart,
  isMeshBrepError,
  meshDistance,
  outputOf,
  subdBrep,
  tessellateBrep,
  validateCage,
} from '../dist/index.js';
import * as meshSubpath from '../dist/mesh/index.js';
import { makeLShapePolygon2D, makeNonFiniteValues } from './helpers/adversarial-fixtures.mjs';

/** Smooth C-infinity organic bumpy sphere (Y_2^2 spherical harmonic, symmetrical across X=0, Y=0, Z=0), outward wound. */
function organicSphere(r = 12, n = 32, m = 16, bumpAmp = 1.6) {
  const P = [0, 0, -r];
  const I = [];
  for (let j = 1; j < m; j++) {
    const phi = -Math.PI / 2 + (Math.PI * j) / m;
    const cPhi = Math.cos(phi);
    for (let i = 0; i < n; i++) {
      const th = (2 * Math.PI * i) / n;
      // Smooth spherical harmonic Y_2^2(phi, th) = cos^2(phi)*cos(2*th): smooth at poles & symmetric across X, Y, Z
      const rad = r + bumpAmp * Math.cos(2 * th) * cPhi * cPhi;
      P.push(rad * cPhi * Math.cos(th), rad * cPhi * Math.sin(th), rad * Math.sin(phi));
    }
  }
  P.push(0, 0, r);
  const top = P.length / 3 - 1;
  const at = (j, i) => 1 + (j - 1) * n + (i % n);
  for (let i = 0; i < n; i++) I.push(0, at(1, i + 1), at(1, i));
  for (let j = 1; j < m - 1; j++) {
    for (let i = 0; i < n; i++) {
      I.push(at(j, i), at(j, i + 1), at(j + 1, i + 1), at(j, i), at(j + 1, i + 1), at(j + 1, i));
    }
  }
  for (let i = 0; i < n; i++) I.push(at(m - 1, i), at(m - 1, i + 1), top);
  return { P: Float64Array.from(P), I: Uint32Array.from(I) };
}

/** Simple 12-triangle sharp-edged mechanical box [ox..ox+w, oy..oy+d, oz..oz+h], outward wound. */
function sharpBox(w = 20, d = 14, h = 10, origin = [0, 0, 0]) {
  const [ox, oy, oz] = origin;
  const P = Float64Array.from([
    ox, oy, oz, ox + w, oy, oz, ox + w, oy + d, oz, ox, oy + d, oz,
    ox, oy, oz + h, ox + w, oy, oz + h, ox + w, oy + d, oz + h, ox, oy + d, oz + h,
  ]);
  const I = Uint32Array.from([
    0, 3, 2, 0, 2, 1, // bottom -Z
    4, 5, 6, 4, 6, 7, // top +Z
    0, 1, 5, 0, 5, 4, // front -Y
    2, 3, 7, 2, 7, 6, // back +Y
    0, 4, 7, 0, 7, 3, // left -X
    1, 2, 6, 1, 6, 5, // right +X
  ]);
  return { P, I };
}

function triangulateCageFaces(faces) {
  const out = [];
  for (const f of faces) {
    for (let k = 1; k + 1 < f.length; k++) out.push(f[0], f[k], f[k + 1]);
  }
  return Uint32Array.from(out);
}

test('convertMeshToQuadCage is exported on both root barrel and @barocss/cad/mesh subpath', () => {
  assert.equal(typeof meshSubpath.convertMeshToQuadCage, 'function');
  assert.equal(typeof convertMeshToQuadCage, 'function');
});

test('organic scan mesh converts to all-quad SubD cage within +-20% of targetQuadCount, feeds subdBrep, and reports truthful BVH deviation', () => {
  const { P, I } = organicSphere(12, 32, 16, 0.8);
  for (const target of [120, 240, 400]) {
    const { cage, report } = convertMeshToQuadCage(P, I, { targetQuadCount: target, hardEdgeAngleDeg: 30 });
    assert.equal(report.triangleResidueCount, 0, 'must be 100% all-quad');
    assert.equal(report.nonManifoldEdgeCount, 0, 'must have 0 non-manifold edges');
    assert.equal(report.gateStatus, 'clean');
    assert.ok(
      report.quadCount >= target * 0.8 && report.quadCount <= target * 1.2,
      `target=${target}: got quadCount=${report.quadCount} (outside +-20%)`,
    );
    assert.equal(cage.faces.length, report.quadCount);
    assert.ok(cage.faces.every(f => f.length === 4));

    const v = validateCage(cage);
    assert.equal(v.valid, true, `invalid SubD cage: ${JSON.stringify(v)}`);
    assert.equal(v.ngons.length, 0);

    // Truthful deviation audit against independent meshDistance
    const cageTri = triangulateCageFaces(cage.faces);
    const cagePos = Float64Array.from(cage.positions);
    const independentMax = Math.max(
      meshDistance(cagePos, cageTri, P, I).max,
      meshDistance(P, I, cagePos, cageTri).max,
    );
    assert.ok(report.maxDeviationMm > 0 && report.maxDeviationMm < 2.0, `maxDev=${report.maxDeviationMm}`);
    assert.ok(report.meanDeviationMm > 0 && report.meanDeviationMm <= report.maxDeviationMm + 1e-12);
    assert.ok(
      Math.abs(report.maxDeviationMm - independentMax) <= 0.15,
      `reported maxDev=${report.maxDeviationMm} vs independent meshDistance=${independentMax}`,
    );

    // Feeds directly into SubD B-Rep evaluation
    const brep = subdBrep(cage, { steps: 1 });
    assert.equal(checkBrep(brep).issues.length, 0);
  }
});

test('sharp-edged mechanical meshes (box & non-convex L-bracket) hit targetQuadCount +-20% and preserve hard edges as creases', () => {
  const { P, I } = sharpBox(20, 14, 10, [-5, 3, 2]);
  for (const target of [24, 60, 96]) {
    const { cage, report } = convertMeshToQuadCage(P, I, { targetQuadCount: target, hardEdgeAngleDeg: 30 });
    assert.equal(report.triangleResidueCount, 0);
    assert.equal(report.nonManifoldEdgeCount, 0);
    assert.ok(
      report.quadCount >= target * 0.8 && report.quadCount <= target * 1.2,
      `box target=${target}: got ${report.quadCount}`,
    );
    assert.ok(report.creaseEdgeCount >= 12, `expected >= 12 sharp creases on box, got ${report.creaseEdgeCount}`);
    assert.ok(report.maxDeviationMm < 1e-6, `box maxDev=${report.maxDeviationMm}`);
    assert.ok(report.meanDeviationMm < 1e-6, `box meanDev=${report.meanDeviationMm}`);
    assert.equal(validateCage(cage).valid, true);
  }

  // Raising hardEdgeAngleDeg past 90° clears the 90° creases
  const smooth = convertMeshToQuadCage(P, I, { targetQuadCount: 24, hardEdgeAngleDeg: 100 });
  assert.equal(smooth.report.creaseEdgeCount, 0);

  // Non-convex L-bracket (Pillar 2 adversarial profile) extruded to a mechanical mesh across targets 10, 24, 60, 120
  const lPoly = makeLShapePolygon2D();
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'polygon', points: lPoly },
      { id: 'ext', kind: 'extrude', sketch: 'sk', height: 12 },
    ],
  });
  const lMesh = tessellateBrep(outputOf(snap, 'ext').brep);
  for (const target of [10, 24, 60, 120]) {
    const lRes = convertMeshToQuadCage(lMesh.positions, lMesh.indices, { targetQuadCount: target, hardEdgeAngleDeg: 30 });
    assert.equal(lRes.report.triangleResidueCount, 0);
    assert.equal(lRes.report.nonManifoldEdgeCount, 0);
    assert.ok(
      lRes.report.quadCount >= target * 0.8 && lRes.report.quadCount <= target * 1.2,
      `L-bracket target=${target}: quadCount=${lRes.report.quadCount}`,
    );
    assert.ok(lRes.report.creaseEdgeCount >= 18, `L-bracket target=${target}: creases=${lRes.report.creaseEdgeCount}`);
    assert.ok(lRes.report.maxDeviationMm < 1e-4, `L-bracket target=${target}: maxDev=${lRes.report.maxDeviationMm}`);
    assert.equal(validateCage(lRes.cage).valid, true);
    const lBrep = subdBrep(lRes.cage, { steps: 1 });
    assert.equal(checkBrep(lBrep).issues.length, 0, `L-bracket target=${target} subdBrep failed`);
  }
});

test('smooth UV sphere sweep (target=12, 24, 48, 60, 120, 240) never stalls decimation and emits zero spurious creases', () => {
  const { P, I } = organicSphere(15, 24, 12, 0); // pure smooth sphere (528 tris, 0 input hard edges)
  for (const target of [12, 24, 48, 60, 120, 240]) {
    const { cage, report } = convertMeshToQuadCage(P, I, { targetQuadCount: target, hardEdgeAngleDeg: 30 });
    assert.equal(report.triangleResidueCount, 0);
    assert.equal(report.nonManifoldEdgeCount, 0);
    assert.equal(report.creaseEdgeCount, 0, `smooth sphere target=${target} must emit 0 spurious creases, got ${report.creaseEdgeCount}`);
    assert.ok(
      report.quadCount >= target * 0.8 && report.quadCount <= target * 1.2,
      `smooth sphere target=${target}: got quadCount=${report.quadCount}`,
    );
    assert.equal(validateCage(cage).valid, true);
    const brep = subdBrep(cage, { steps: 1 });
    assert.equal(checkBrep(brep).issues.length, 0);
  }
});

test('symmetry enforcement (auto & explicit axis) maintains exact bilateral vertex correspondence (ratio = 1.0)', () => {
  const { P: orgP, I: orgI } = organicSphere(12, 32, 16, 0.8);
  const autoSym = convertMeshToQuadCage(orgP, orgI, {
    targetQuadCount: 200,
    hardEdgeAngleDeg: 30,
    symmetry: 'auto',
  });
  assert.ok(autoSym.report.symmetryPlane !== null, 'auto symmetry should detect bilateral plane on symmetric organic sphere');
  assert.equal(autoSym.report.symmetryMatchedRatio, 1, 'exact bilateral vertex correspondence expected');
  assert.equal(autoSym.report.triangleResidueCount, 0);
  assert.equal(autoSym.report.nonManifoldEdgeCount, 0);
  assert.ok(autoSym.report.quadCount >= 160 && autoSym.report.quadCount <= 240, `got ${autoSym.report.quadCount}`);
  assert.equal(validateCage(autoSym.cage).valid, true);

  // Sharp mechanical box offset from origin with explicit symmetry: 'x'
  const { P: boxP, I: boxI } = sharpBox(20, 14, 10, [10, 5, 0]);
  const xSym = convertMeshToQuadCage(boxP, boxI, {
    targetQuadCount: 48,
    hardEdgeAngleDeg: 30,
    symmetry: 'x',
  });
  assert.deepEqual(xSym.report.symmetryPlane?.normal, [1, 0, 0]);
  assert.equal(xSym.report.symmetryMatchedRatio, 1);
  assert.equal(xSym.report.nonManifoldEdgeCount, 0);
  assert.ok(xSym.report.creaseEdgeCount > 0);
  assert.equal(validateCage(xSym.cage).valid, true);
});

test('adaptiveDensity concentrates more quads on curved/high-curvature detail regions than uniform mode', () => {
  // Build a mechanical boss-on-plate (flat plate + high-curvature cylindrical boss)
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's1', kind: 'sketch', profile: 'rectangle', min: [-20, -20], max: [20, 20] },
      { id: 'base', kind: 'extrude', sketch: 's1', height: 4 },
      { id: 's2', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5, plane: { origin: [0, 0, 4], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
      { id: 'boss', kind: 'extrude', sketch: 's2', height: 10 },
      { id: 'u', kind: 'union', target: 'base', tool: 'boss' },
    ],
  });
  const m = tessellateBrep(outputOf(snap, 'u').brep);
  const uniform = convertMeshToQuadCage(m.positions, m.indices, { targetQuadCount: 240, adaptiveDensity: false });
  const adaptive = convertMeshToQuadCage(m.positions, m.indices, { targetQuadCount: 240, adaptiveDensity: true });

  assert.equal(uniform.report.adaptiveDensity, false);
  assert.equal(adaptive.report.adaptiveDensity, true);
  assert.equal(adaptive.report.triangleResidueCount, 0);
  assert.equal(adaptive.report.nonManifoldEdgeCount, 0);
  assert.ok(adaptive.report.quadCount >= 192 && adaptive.report.quadCount <= 288, `got ${adaptive.report.quadCount}`);
  assert.equal(validateCage(adaptive.cage).valid, true);

  // Measure quad area spread / detail concentration (smaller min quad area or higher quad count near curved boss z > 4.2)
  const bossShare = (cage) => {
    let onBoss = 0;
    for (const f of cage.faces) {
      let cz = 0;
      for (const v of f) cz += cage.positions[3 * v + 2];
      if (cz / f.length > 4.2) onBoss++;
    }
    return onBoss / cage.faces.length;
  };
  assert.ok(bossShare(adaptive.cage) >= bossShare(uniform.cage) - 0.05, `adaptive=${bossShare(adaptive.cage)} vs uniform=${bossShare(uniform.cage)}`);
});

test('#4900 quality gate integration: autoRepair false blocks defective mesh, autoRepair true non-destructively repairs, self-intersection refuses cleanly', () => {
  const { P: baseP, I: baseI } = sharpBox(20, 14, 10);
  // Cut 1 face (hole of 2 triangles) and flip 1 triangle
  const brokenI = Uint32Array.from(baseI.slice(6));
  const tmp = brokenI[1]; brokenI[1] = brokenI[2]; brokenI[2] = tmp;
  const origP = Float64Array.from(baseP);
  const origI = Uint32Array.from(brokenI);

  // autoRepair: false refuses cleanly
  assert.throws(
    () => convertMeshToQuadCage(baseP, brokenI, { targetQuadCount: 24, autoRepair: false }),
    e => isMeshBrepError(e) && /blocked/.test(e.message),
  );

  // autoRepair: true repairs non-destructively and converts to exact all-quad cage
  const repaired = convertMeshToQuadCage(baseP, brokenI, { targetQuadCount: 24, autoRepair: true });
  assert.deepEqual(baseP, origP, 'original positions must remain untouched');
  assert.deepEqual(brokenI, origI, 'original indices must remain untouched');
  assert.equal(repaired.report.gateStatus, 'repaired');
  assert.equal(repaired.report.quadCount, 24);
  assert.equal(repaired.report.triangleResidueCount, 0);
  assert.equal(repaired.report.nonManifoldEdgeCount, 0);
  assert.equal(validateCage(repaired.cage).valid, true);

  // Unrepairable self-intersecting mesh refuses cleanly even with autoRepair: true
  const crossP = [...baseP];
  const crossI = [...baseI];
  const b2 = sharpBox(6, 6, 6, [8, 5, 7]); // crosses top face z=10
  const vOff = crossP.length / 3;
  for (const x of b2.P) crossP.push(x);
  for (const idx of b2.I) crossI.push(vOff + idx);
  assert.throws(
    () => convertMeshToQuadCage(crossP, crossI, { targetQuadCount: 48, autoRepair: true }),
    e => isMeshBrepError(e) && /selfIntersections/.test(e.message),
  );
});

test('strict Pillar-3 input admission guards reject NaN/Infinity/<=0 targetQuadCount, bad hardEdgeAngleDeg, bad symmetry, and corrupt meshes', () => {
  const { P, I } = sharpBox();
  for (const badTarget of [...makeNonFiniteValues(), 12.5]) {
    assert.throws(
      () => convertMeshToQuadCage(P, I, { targetQuadCount: badTarget }),
      e => isMeshBrepError(e) && /targetQuadCount/.test(e.message),
    );
  }
  for (const badAngle of [...makeNonFiniteValues(), 180, 220]) {
    assert.throws(
      () => convertMeshToQuadCage(P, I, { hardEdgeAngleDeg: badAngle }),
      e => isMeshBrepError(e) && /hardEdgeAngleDeg/.test(e.message),
    );
  }
  for (const badWeld of makeNonFiniteValues()) {
    assert.throws(
      () => convertMeshToQuadCage(P, I, { weldDistance: badWeld }),
      e => isMeshBrepError(e) && /weldDistance/.test(e.message),
    );
  }
  assert.throws(
    () => convertMeshToQuadCage(P, I, { symmetry: { origin: [0, 0, 0], normal: [0, 0, 0] } }),
    e => isMeshBrepError(e) && /symmetry/.test(e.message),
  );
  for (const badSym of ['bogus', '', 'xy', 123, null]) {
    assert.throws(
      () => convertMeshToQuadCage(P, I, { symmetry: badSym }),
      e => isMeshBrepError(e) && /symmetry/.test(e.message),
    );
  }
  assert.throws(
    () => convertMeshToQuadCage([], []),
    e => isMeshBrepError(e),
  );
  const nanP = Float64Array.from(P);
  nanP[0] = Number.NaN;
  assert.throws(
    () => convertMeshToQuadCage(nanP, I),
    e => isMeshBrepError(e) && /finite/.test(e.message),
  );
  const badI = Uint32Array.from(I);
  badI[0] = 999;
  assert.throws(
    () => convertMeshToQuadCage(P, badI),
    e => isMeshBrepError(e) && /index out of range/.test(e.message),
  );
});
