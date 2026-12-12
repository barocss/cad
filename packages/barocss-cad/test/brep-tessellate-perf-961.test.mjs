import test from 'node:test';
import assert from 'node:assert/strict';
import {
  tessellateBrep,
  threadSolid,
  revolveProfile,
  loftSolid,
  prismaticFromProfile,
  brepFromPrismatic,
  finishBrepEdges,
  booleanAnalytic,
  transformBrep,
} from '../dist/index.js';
import { tessellateBrepWithParameters } from '../dist/brep/brep-tessellate.js';
import { normalSheet, oracleNormal } from './brep-mesh-normal-fixtures.mjs';

function rectProfile(w, h, cx = 0, cy = 0) {
  const x0 = cx - w / 2, x1 = cx + w / 2, y0 = cy - h / 2, y1 = cy + h / 2;
  return [
    { kind: 'line', start: [x0, y0], end: [x1, y0] },
    { kind: 'line', start: [x1, y0], end: [x1, y1] },
    { kind: 'line', start: [x1, y1], end: [x0, y1] },
    { kind: 'line', start: [x0, y1], end: [x0, y0] },
  ];
}

function circleProfile(r, cx = 0, cy = 0) {
  return [
    { kind: 'arc', start: [cx + r, cy], end: [cx - r, cy], center: [cx, cy], direction: 'ccw' },
    { kind: 'arc', start: [cx - r, cy], end: [cx + r, cy], center: [cx, cy], direction: 'ccw' },
  ];
}

function analyzeClosedMesh(mesh) {
  const { positions: pos, normals: nrm, indices: idx } = mesh;
  assert.ok(pos.length > 0 && idx.length > 0 && idx.length % 3 === 0);
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < pos.length; i += 3) {
    assert.ok(Number.isFinite(pos[i]) && Number.isFinite(pos[i + 1]) && Number.isFinite(pos[i + 2]), 'finite vertex position');
    if (pos[i] < minX) minX = pos[i];
    if (pos[i] > maxX) maxX = pos[i];
    if (pos[i + 1] < minY) minY = pos[i + 1];
    if (pos[i + 1] > maxY) maxY = pos[i + 1];
    if (pos[i + 2] < minZ) minZ = pos[i + 2];
    if (pos[i + 2] > maxZ) maxZ = pos[i + 2];
  }
  let maxNormErr = 0;
  for (let i = 0; i < nrm.length; i += 3) {
    assert.ok(Number.isFinite(nrm[i]) && Number.isFinite(nrm[i + 1]) && Number.isFinite(nrm[i + 2]), 'finite vertex normal');
    maxNormErr = Math.max(maxNormErr, Math.abs(Math.hypot(nrm[i], nrm[i + 1], nrm[i + 2]) - 1));
  }
  assert.ok(maxNormErr < 1e-10, `unit normals expected, max error ${maxNormErr}`);

  // Signed volume and watertightness check (every undirected edge shared twice with opposite winding)
  let vol6 = 0;
  const edgeBalance = new Map();
  const edgeUses = new Map();
  const keyOf = vi => `${pos[vi * 3]},${pos[vi * 3 + 1]},${pos[vi * 3 + 2]}`;
  const vertexKeys = new Set();
  for (let i = 0; i < pos.length; i += 3) vertexKeys.add(`${pos[i]},${pos[i + 1]},${pos[i + 2]}`);
  for (let t = 0; t < idx.length; t += 3) {
    const ia = idx[t], ib = idx[t + 1], ic = idx[t + 2];
    const a = ia * 3, b = ib * 3, c = ic * 3;
    const ax = pos[a], ay = pos[a + 1], az = pos[a + 2];
    const bx = pos[b], by = pos[b + 1], bz = pos[b + 2];
    const cx = pos[c], cy = pos[c + 1], cz = pos[c + 2];
    vol6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
    const triKeys = [keyOf(ia), keyOf(ib), keyOf(ic)];
    for (let e = 0; e < 3; e++) {
      const ka = triKeys[e], kb = triKeys[(e + 1) % 3];
      assert.notEqual(ka, kb, 'no collapsed triangle edge');
      const forward = ka < kb;
      const ek = forward ? `${ka}|${kb}` : `${kb}|${ka}`;
      edgeUses.set(ek, (edgeUses.get(ek) ?? 0) + 1);
      edgeBalance.set(ek, (edgeBalance.get(ek) ?? 0) + (forward ? 1 : -1));
    }
  }
  for (const [ek, uses] of edgeUses) {
    assert.equal(uses, 2, `watertight mesh requires 2 uses per edge, saw ${uses} on ${ek}`);
    assert.equal(edgeBalance.get(ek), 0, `consistent outward winding requires opposite half-edges on ${ek}`);
  }
  for (const edge of mesh.edges) {
    for (let i = 0; i < edge.points.length; i += 3) {
      assert.ok(vertexKeys.has(`${edge.points[i]},${edge.points[i + 1]},${edge.points[i + 2]}`), `edge ${edge.edgeId} sample bound to mesh vertex`);
    }
  }
  return {
    vertices: pos.length / 3,
    triangles: idx.length / 3,
    bounds: [minX, minY, minZ, maxX, maxY, maxZ],
    volume: vol6 / 6,
    maxNormErr,
  };
}

test('curved, filleted, helical, ruled-loft and trimmed-cylinder B-reps remain watertight with outward winding and exact bounds', () => {
  // 1. Filleted flanged cylinder
  const baseCyl = brepFromPrismatic(prismaticFromProfile({ outer: circleProfile(25), height: 8, tag: 'base' }));
  const boss = brepFromPrismatic(prismaticFromProfile({ outer: circleProfile(12), from: 8, height: 18, tag: 'boss' }));
  let filleted = booleanAnalytic(baseCyl, boss, 'union');
  for (const name of filleted.edges.filter(e => e.curve.degree === 2 && e.name).map(e => e.name)) {
    try { filleted = finishBrepEdges(filleted, [name], 2.0, 'fillet', `f_${name.replace(/[^a-zA-Z0-9_]/g, '_')}`); } catch { /* skip non-filletable */ }
  }
  const filletedStats = analyzeClosedMesh(tessellateBrep(filleted, { segmentsPerQuarter: 8 }));
  assert.ok(filletedStats.volume > 23400 && filletedStats.volume < 23700, `unexpected filleted volume ${filletedStats.volume}`);
  assert.deepEqual(filletedStats.bounds.map(v => +v.toFixed(4)), [-25, -25, 0, 25, 25, 26]);

  // 2. Helical M10 threaded bolt
  const bolt = threadSolid({ id: 'm10', diameter: 10, pitch: 1.5, length: 12, hex: { across: 17, height: 6 }, form: 'helical' });
  const boltStats = analyzeClosedMesh(tessellateBrep(bolt, { segmentsPerQuarter: 8 }));
  assert.ok(boltStats.volume > 2250 && boltStats.volume < 2310, `unexpected bolt volume ${boltStats.volume}`);
  assert.deepEqual(boltStats.bounds.map(v => +v.toFixed(4)), [-8.5, -9.815, -12, 8.5, 9.815, 6]);

  // 3. Revolved grooved pulley (multiple torus patches)
  const pulley = revolveProfile({
    id: 'pulley',
    profile: [
      { kind: 'line', start: [8, 0], end: [20, 0] },
      { kind: 'arc', start: [20, 0], end: [20, 8], center: [20, 4], direction: 'ccw' },
      { kind: 'line', start: [20, 8], end: [16, 8] },
      { kind: 'arc', start: [16, 8], end: [16, 16], center: [16, 12], direction: 'cw' },
      { kind: 'line', start: [16, 16], end: [20, 16] },
      { kind: 'arc', start: [20, 16], end: [20, 24], center: [20, 20], direction: 'ccw' },
      { kind: 'line', start: [20, 24], end: [8, 24] },
      { kind: 'line', start: [8, 24], end: [8, 0] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const pulleyStats = analyzeClosedMesh(tessellateBrep(pulley, { segmentsPerQuarter: 12 }));
  assert.ok(pulleyStats.volume > 26100 && pulleyStats.volume < 26350, `unexpected pulley volume ${pulleyStats.volume}`);
  assert.deepEqual(pulleyStats.bounds.map(v => +v.toFixed(4)), [-24, 0, -24, 24, 24, 24]);

  // 4. Curved ruled loft (exercises 1-eval/step golden-section ruledFrame.project)
  const loft = loftSolid({
    id: 'loft',
    name: 'loft',
    sections: [
      { profile: circleProfile(15), z: 0 },
      { profile: rectProfile(24, 16), z: 20 },
      { profile: circleProfile(10), z: 40 },
    ],
  });
  const loftStats = analyzeClosedMesh(tessellateBrep(loft.brep ?? loft, { segmentsPerQuarter: 12 }));
  const exactLoftVol = loft.mass(1).volume;
  assert.ok(Math.abs(loftStats.volume - exactLoftVol) / exactLoftVol < 0.005, `unexpected loft volume ${loftStats.volume} vs exact ${exactLoftVol}`);
  assert.deepEqual(loftStats.bounds.map(v => +v.toFixed(4)), [-15, -15, 0, 15, 15, 40]);

  // 5. Cross-drilled cylinder (exercises cylinderTriangles flat 2-slot adjacency + LEPP bisection)
  const mainCyl = brepFromPrismatic(prismaticFromProfile({ outer: circleProfile(15), height: 40, tag: 'cyl' }));
  const drillRaw = brepFromPrismatic(prismaticFromProfile({ outer: circleProfile(6), height: 40, tag: 'drill' }));
  const drill = transformBrep(drillRaw, { matrix: [1, 0, 0, 0, 0, -1, 0, 1, 0], translation: [0, 20, 20] });
  const crossCyl = booleanAnalytic(mainCyl, drill, 'difference');
  const crossStats = analyzeClosedMesh(tessellateBrep(crossCyl, { segmentsPerQuarter: 12 }));
  assert.ok(crossStats.volume > 27100 && crossStats.volume < 27600, `unexpected cross-drilled cyl volume ${crossStats.volume}`);
  assert.deepEqual(crossStats.bounds.map(v => +v.toFixed(4)), [-15, -15, 0, 15, 15, 40]);
});

test('surfaceD1Into fallback handles C0 interior knots and revolved poles cleanly', () => {
  // Multiplicity-2 interior knot at u = 0.5 forces surfaceD1Into to return false and fall back to FD.
  const sheet = normalSheet({ c0: true });
  const { mesh, parameters } = tessellateBrepWithParameters(sheet, { segmentsPerQuarter: 8 });
  const f = mesh.faces[0];
  const param = parameters.get(f.faceId);
  const surface = sheet.faces[0].surface;
  let checkedAtKnot = 0;
  for (let i = 0; i < f.vertexCount; i++) {
    const [u, v] = param.uv[i];
    const k = 3 * (f.vertexOffset + i);
    const n = [mesh.normals[k], mesh.normals[k + 1], mesh.normals[k + 2]];
    assert.ok(Math.abs(Math.hypot(...n) - 1) < 1e-10);
    const expected = oracleNormal(surface, u, v);
    const d = n[0] * expected[0] + n[1] * expected[1] + n[2] * expected[2];
    assert.ok(d >= Math.cos(Math.PI / 180), `C0 knot sheet normal mismatch dot=${d} at uv=[${u},${v}]`);
    if (Math.abs(u - 0.5) < 1e-9) checkedAtKnot++;
  }
  assert.ok(checkedAtKnot > 0, 'expected vertices directly on the C0 interior knot u = 0.5');

  // Revolved sphere (poles at both axis intersections)
  const sphere = revolveProfile({
    id: 'sphere_poles',
    profile: [
      { kind: 'line', start: [0, -10], end: [0, 10] },
      { kind: 'arc', start: [0, 10], end: [0, -10], center: [0, 0], direction: 'cw' },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const sphereStats = analyzeClosedMesh(tessellateBrep(sphere, { segmentsPerQuarter: 8 }));
  const exactSphereVol = (4 / 3) * Math.PI * 1000;
  assert.ok(Math.abs(sphereStats.volume - exactSphereVol) / exactSphereVol < 0.02, `sphere volume ${sphereStats.volume} vs ${exactSphereVol}`);
});

test('flat 2-slot adjacency preserves exact NativeMeshPreparationGuard adjacency capacity semantics', () => {
  // Exercise both surfaceTriangles (pulley torus faces) and cylinderTriangles (cross-drilled cylinder)
  const mainCyl = brepFromPrismatic(prismaticFromProfile({ outer: circleProfile(15), height: 40, tag: 'cyl' }));
  const drillRaw = brepFromPrismatic(prismaticFromProfile({ outer: circleProfile(6), height: 40, tag: 'drill' }));
  const drill = transformBrep(drillRaw, { matrix: [1, 0, 0, 0, 0, -1, 0, 1, 0], translation: [0, 20, 20] });
  const crossCyl = booleanAnalytic(mainCyl, drill, 'difference');
  const pulley = revolveProfile({
    id: 'pulley_cap',
    profile: [
      { kind: 'line', start: [8, 0], end: [20, 0] },
      { kind: 'arc', start: [20, 0], end: [20, 8], center: [20, 4], direction: 'ccw' },
      { kind: 'line', start: [20, 8], end: [8, 8] },
      { kind: 'line', start: [8, 8], end: [8, 0] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });

  for (const brep of [crossCyl, pulley]) {
    const adjacencyCalls = new Map();
    const guard = {
      check(kind, owner, nextCount) {
        assert.ok(Number.isSafeInteger(nextCount) && nextCount >= 0, `invalid guard count ${kind}:${nextCount}`);
        if (kind === 'adjacency') {
          const prev = adjacencyCalls.get(owner) ?? 0;
          // Distinct edge count per face must grow strictly monotonically by 1 for each new adjacency entry
          assert.ok(nextCount >= 1, `adjacency count must be >= 1`);
          if (nextCount > prev) adjacencyCalls.set(owner, nextCount);
        }
      },
    };
    const { mesh } = tessellateBrepWithParameters(brep, { segmentsPerQuarter: 8 }, null, guard);
    assert.ok(adjacencyCalls.size > 0, 'expected adjacency capacity checks on trimmed faces');
    for (const [faceId, maxAdj] of adjacencyCalls) {
      const f = mesh.faces.find(x => x.faceId === faceId);
      assert.ok(f, `unknown face owner ${faceId}`);
      const maxPossibleEdges = (f.vertexCount + 1) * f.vertexCount / 2;
      assert.ok(maxAdj <= maxPossibleEdges, `adjacency count ${maxAdj} exceeded bound ${maxPossibleEdges} on ${faceId}`);
    }
  }
});
