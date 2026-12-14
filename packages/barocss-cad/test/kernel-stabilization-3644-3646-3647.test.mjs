import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  brepMassProperties,
  brepSurfaceArea,
  buildBrep,
  checkBrep,
  convertMeshToCad,
  deleteFacesAndHeal,
  faceGeometry,
  meshConvert,
  recognizeDirectFeatures,
  transformBrep,
} from '../dist/index.js';
import { brepSignedVolumeFast } from '../dist/brep/solid-mass.js';
import { createBoxBrep, createCylinderBrep, createExtrudedBrep } from '../dist/api/index.js';
import {
  findDownstreamPlanarFace,
  solveCliffSection,
  solveSmoothFilletOverflowSection,
} from '../dist/blend/cliff-fillet.js';
import {
  buildAdjacencyIndex,
  resolveFaceSelection,
} from '../dist/brep/direct-heal.js';

const vol = brep => brepMassProperties(brep, 1).volume;

/** Build a closed watertight triangle soup for an axis-aligned box [x0..x1] x [y0..y1] x [z0..z1]. */
function makeBoxMesh(x0, y0, z0, x1, y1, z1, inward = false) {
  const positions = [
    x0, y0, z0,  x1, y0, z0,  x1, y1, z0,  x0, y1, z0,
    x0, y0, z1,  x1, y0, z1,  x1, y1, z1,  x0, y1, z1,
  ];
  const outwardTris = [
    0, 2, 1,  0, 3, 2, // -Z
    4, 5, 6,  4, 6, 7, // +Z
    0, 1, 5,  0, 5, 4, // -Y
    1, 2, 6,  1, 6, 5, // +X
    2, 3, 7,  2, 7, 6, // +Y
    3, 0, 4,  3, 4, 7, // -X
  ];
  const indices = inward
    ? outwardTris.map((_, idx, arr) => {
      const m = idx % 3;
      return m === 1 ? arr[idx + 1] : m === 2 ? arr[idx - 1] : arr[idx];
    })
    : outwardTris;
  return { positions, indices };
}

function mergeMeshes(...meshes) {
  const positions = [];
  const indices = [];
  let vOffset = 0;
  for (const m of meshes) {
    positions.push(...m.positions);
    for (const idx of m.indices) indices.push(idx + vOffset);
    vOffset += m.positions.length / 3;
  }
  return { positions: Float64Array.from(positions), indices: Uint32Array.from(indices) };
}

/** Build a watertight box whose top face is a smooth sinusoidal freeform bump (unrecognized by analytic fitters). */
function makeWavyTopBoxMesh(w, d, h, nx = 8, ny = 8, amp = 2.4) {
  const positions = [];
  const indices = [];
  const addV = (x, y, z) => {
    const id = positions.length / 3;
    positions.push(x, y, z);
    return id;
  };
  const topGrid = Array.from({ length: ny + 1 }, (_, j) =>
    Array.from({ length: nx + 1 }, (_, i) => {
      const u = i / nx, v = j / ny;
      const x = u * w, y = v * d;
      const z = h + amp * Math.sin(Math.PI * u) * Math.sin(Math.PI * v) * Math.cos(Math.PI * (u - v));
      return addV(x, y, z);
    }),
  );
  const botGrid = Array.from({ length: ny + 1 }, (_, j) =>
    Array.from({ length: nx + 1 }, (_, i) => addV((i / nx) * w, (j / ny) * d, 0)),
  );
  const quad = (a, b, c, dId) => { indices.push(a, b, c, a, c, dId); };
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      quad(topGrid[j][i], topGrid[j][i + 1], topGrid[j + 1][i + 1], topGrid[j + 1][i]);
      quad(botGrid[j][i], botGrid[j + 1][i], botGrid[j + 1][i + 1], botGrid[j][i + 1]);
    }
  }
  for (let i = 0; i < nx; i++) {
    quad(botGrid[0][i], botGrid[0][i + 1], topGrid[0][i + 1], topGrid[0][i]);
    quad(botGrid[ny][i + 1], botGrid[ny][i], topGrid[ny][i], topGrid[ny][i + 1]);
  }
  for (let j = 0; j < ny; j++) {
    quad(botGrid[j + 1][0], botGrid[j][0], topGrid[j][0], topGrid[j + 1][0]);
    quad(botGrid[j][nx], botGrid[j + 1][nx], topGrid[j + 1][nx], topGrid[j][nx]);
  }
  return { positions: Float64Array.from(positions), indices: Uint32Array.from(indices) };
}

/** Combine an outer solid B-rep and an inner void solid B-rep into one valid 2-shell hollow solid B-rep. */
function makeHollowBrep(outerBrep, innerBoxBrep, id) {
  const extractShell = (b, invert) => {
    const loopsById = new Map(b.loops.map(l => [l.id, l]));
    const coedgesById = new Map(b.coedges.map(c => [c.id, c]));
    return b.shells.map(s => ({
      id: s.id,
      closed: s.closed,
      faces: s.faces.map(fid => {
        const f = b.faces.find(fa => fa.id === fid);
        return {
          id: f.id,
          name: f.name,
          surface: f.surface,
          sense: invert ? (f.sense === 'forward' ? 'reversed' : 'forward') : f.sense,
          loops: f.loops.map(lid => {
            const l = loopsById.get(lid);
            const rawUses = l.coedges.map(cid => {
              const c = coedgesById.get(cid);
              return { edge: c.edge, sense: c.sense };
            });
            const uses = invert
              ? [...rawUses].reverse().map(u => ({ edge: u.edge, sense: u.sense === 'forward' ? 'reversed' : 'forward' }))
              : rawUses;
            return { kind: l.kind, uses };
          }),
        };
      }),
    }));
  };
  return buildBrep({
    source: { family: 'test-hollow', id },
    vertices: [...outerBrep.vertices, ...innerBoxBrep.vertices],
    edges: [...outerBrep.edges, ...innerBoxBrep.edges],
    bodies: [{
      id: `${id}_body`,
      kind: 'solid',
      shells: [...extractShell(outerBrep, false), ...extractShell(innerBoxBrep, true)],
    }],
  });
}

// ---------------------------------------------------------------------------
// #3644 — convertMeshToCad / meshConvert hollow void shells & honest facets
// ---------------------------------------------------------------------------

test('#3644-1: Hollow 2-shell mesh reconstructs as 1 hollow solid body with exact net volume 7000 mm^3', () => {
  const hollow = mergeMeshes(
    makeBoxMesh(0, 0, 0, 20, 20, 20, false),   // outer +8000 mm^3
    makeBoxMesh(5, 5, 5, 15, 15, 15, true),    // inner void -1000 mm^3
  );
  const res = meshConvert(hollow, { id: 'hollow_box' });
  assert.equal(res.ok, true, `meshConvert failed: ${JSON.stringify(res.diagnostic)}`);
  assert.ok(res.body && res.report);
  assert.equal(checkBrep(res.body, { strict: true }).valid, true);
  assert.equal(res.report.bodyCount, 1, 'hollow cavity must belong to parent solid body, not a 2nd solid body');
  assert.equal(res.body.bodies.length, 1);
  assert.equal(res.body.shells.length, 2, 'expected outer shell + inner void shell');
  assert.ok(Math.abs(res.volumeMeshMm3 - 7000) < 1e-4, `expected mesh net volume 7000, got ${res.volumeMeshMm3}`);
  assert.ok(Math.abs(res.volumeBrepMm3 - 7000) < 1e-4, `expected B-rep net volume 7000, got ${res.volumeBrepMm3}`);
  assert.ok(res.volumeRelError < 1e-6, `expected near-zero volume error, got ${res.volumeRelError}`);
  assert.ok(Math.abs(brepSignedVolumeFast(res.body) - 7000) < 1e-4);
  assert.ok(Math.abs(vol(res.body) - 7000) < 1e-4);
  assert.ok(Math.abs(res.areaMeshMm2 - 3000) < 1e-4, `expected total area 3000 (2400 outer + 600 cavity), got ${res.areaMeshMm2}`);
  assert.ok(Math.abs(brepSurfaceArea(res.body) - 3000) < 1e-4);
});

test('#3644-2: Containment parity still detects inner void even if inner shell winding was outward, and repairs single inverted shell', () => {
  // Inner shell wound outward by mistake -> still strictly enclosed inside outer shell -> classified as void!
  const hollowSameWinding = mergeMeshes(
    makeBoxMesh(0, 0, 0, 20, 20, 20, false),
    makeBoxMesh(5, 5, 5, 15, 15, 15, false),
  );
  const hRes = convertMeshToCad(hollowSameWinding, { id: 'hollow_parity' });
  assert.equal(checkBrep(hRes.brep, { strict: true }).valid, true);
  assert.equal(hRes.report.bodyCount, 1);
  assert.equal(hRes.brep.shells.length, 2);
  assert.ok(Math.abs(hRes.report.volumeBrepMm3 - 7000) < 1e-4, `expected 7000, got ${hRes.report.volumeBrepMm3}`);

  // Single inside-out STL shell -> still gracefully oriented outward to +8000 mm^3!
  const singleInverted = makeBoxMesh(0, 0, 0, 20, 20, 20, true);
  const invRes = convertMeshToCad(
    { positions: Float64Array.from(singleInverted.positions), indices: Uint32Array.from(singleInverted.indices) },
    { id: 'single_inv' },
  );
  assert.equal(checkBrep(invRes.brep, { strict: true }).valid, true);
  assert.equal(invRes.report.bodyCount, 1);
  assert.equal(invRes.brep.shells.length, 1);
  assert.ok(Math.abs(invRes.report.volumeBrepMm3 - 8000) < 1e-4);
});

test('#3644-3: Unrecognized facets exploded to planar triangles remain reported as facets, never fake analytic planes', () => {
  const wavy = makeWavyTopBoxMesh(30, 30, 12, 6, 6, 2.5);
  // keepUnrecognizedFacets: false forces explodeFacetRegionsToPlanes directly!
  const res = meshConvert(wavy, { id: 'wavy_exploded', keepUnrecognizedFacets: false });
  assert.equal(res.ok, true, `meshConvert failed: ${JSON.stringify(res.diagnostic)}`);
  assert.ok(res.body && res.report);
  assert.equal(checkBrep(res.body, { strict: true }).valid, true);
  assert.equal(res.recognizedFaces.plane, 5, `only the 5 flat box faces should be reported as analytic planes, got ${res.recognizedFaces.plane}`);
  assert.equal(res.report.analyticFaces, 5, `expected 5 analytic faces, got ${res.report.analyticFaces}`);
  assert.ok(res.report.facetFaces >= 72, `expected exploded unrecognized triangles counted under facetFaces, got ${res.report.facetFaces}`);
  assert.ok(res.unrecognizedClusters.length >= 1, 'unrecognized cluster must be reported');
  assert.ok(res.unrecognizedTriangleCount >= 72, `expected >= 72 unrecognized triangles, got ${res.unrecognizedTriangleCount}`);
});

test('#3644-4: Large-scale mesh uses scale-aware edge tolerances and stays strict-valid', () => {
  const bigBox = makeBoxMesh(0, 0, 0, 2500, 1800, 1200, false);
  const res = convertMeshToCad(
    { positions: Float64Array.from(bigBox.positions), indices: Uint32Array.from(bigBox.indices) },
    { id: 'big_scale_box' },
  );
  assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
  assert.ok(res.brep.edges.every(e => e.tolerance >= 1e-6 * 2500), 'edge tolerance must scale with mesh diagonal');
});

// ---------------------------------------------------------------------------
// #3646 — cliff-fillet acute-corner branch selection & overflow validation
// ---------------------------------------------------------------------------

test('#3646-1: solveCliffSection selects valid acute-corner root (pw + root, not inverted pw - root) for convex & concave', () => {
  const deg30 = Math.PI / 6;
  const c30 = Math.cos(deg30);
  const s30 = Math.sin(deg30);
  const wNarrow = 6;
  const wWide = 25;
  const radius = 5;
  const expectedT = wNarrow * c30 + Math.sqrt(radius * radius - 4); // ~9.77873 mm

  // Convex acute corner (alpha = 30 deg): wide face along +X (outward +Y), narrow wall into acute wedge (cos 30, -sin 30)
  const convexRes = solveCliffSection(
    [0, 0],
    [1, 0], [0, 1],
    [c30, -s30], [-s30, -c30],
    wWide, wNarrow,
    radius,
    true,
    false, false,
    1e-4,
    true,
  );
  assert.ok(convexRes, 'expected valid convex acute-corner cliff section');
  assert.ok(
    Math.abs(convexRes.wideContact - expectedT) < 1e-4,
    `expected wideContact ≈ ${expectedT.toFixed(5)} (pw + root), got ${convexRes.wideContact.toFixed(5)}`,
  );
  assert.ok(convexRes.marker[1] < 0, 'convex fillet midpoint must lie on the solid side of F_wide (y < 0)');

  // Concave acute groove (alpha = 30 deg): wide face along +X (outward +Y), narrow wall into acute air groove (cos 30, +sin 30)
  const concaveRes = solveCliffSection(
    [0, 0],
    [1, 0], [0, 1],
    [c30, s30], [s30, -c30],
    wWide, wNarrow,
    radius,
    false,
    false, false,
    1e-4,
    true,
  );
  assert.ok(concaveRes, 'expected valid concave acute-corner cliff section');
  assert.ok(
    Math.abs(concaveRes.wideContact - expectedT) < 1e-4,
    `expected concave wideContact ≈ ${expectedT.toFixed(5)} (pw + root), got ${concaveRes.wideContact.toFixed(5)}`,
  );
  assert.ok(concaveRes.marker[1] > 0, 'concave fillet midpoint must lie on the air side of F_wide (y > 0)');
});

test('#3646-2: solveSmoothFilletOverflowSection rejects invalid reflex geometry where marker leaves solid half-space', () => {
  // Narrow bevel strip with downstream face whose normal bends back such that the candidate ball center
  // places the arc midpoint outside the solid side of F_narrow.
  const s = Math.SQRT1_2;
  const bad = solveSmoothFilletOverflowSection(
    [0, 0],
    [1, 0], [0, 1],
    [0, -1], [-1, 0],
    20, 2,
    5,
    true,
    null,
    { n: [s, -s], w: [-s, -s], reach: 20, concave: false },
    1e-4,
  );
  assert.equal(bad, null, 'overflow solver must reject candidate whose marker exits the solid half-space');
});

test('#3646-3: findDownstreamPlanarFace ignores curved (non-straight) opposite boundary edges', () => {
  // Build a cylinder (top planar face bounded by degree-2 circular arcs) and verify findDownstreamPlanarFace
  // does not misinterpret any curved arc edge as a straight cliff edge.
  const cyl = createCylinderBrep(10, 20, { id: 'cyl_curved_edge' });
  const topFace = cyl.faces.find(f => {
    const g = faceGeometry(f);
    return g?.kind === 'plane' && g.n[2] > 0.99;
  });
  assert.ok(topFace, 'expected planar top face on cylinder');
  const firstEdgeId = cyl.coedges.find(c => cyl.loops.find(l => l.id === topFace.loops[0]).coedges.includes(c.id)).edge;
  const down = findDownstreamPlanarFace(cyl, topFace.id, firstEdgeId, [1, 0, 0], [0, 0, 1], [0, 1, 0]);
  assert.equal(down, null, 'curved boundary edges must never be treated as straight cliff edges');
});

// ---------------------------------------------------------------------------
// #3647 — direct-heal topological coaxial isolation, non-planar validation & hollow solids
// ---------------------------------------------------------------------------

test('#3647-1: Coaxial holes on opposite clevis ears stay isolated in recognition and deleteFacesAndHeal', () => {
  // Build U-clevis: 40x30x30 block minus central slot [10..30]x[0..30]x[10..30] -> two ears x in [0..10] & [30..40].
  const base = createBoxBrep(40, 30, 30, { id: 'clevis_base', origin: [0, 0, 0] });
  const slot = createBoxBrep(20, 34, 24, { id: 'clevis_slot', origin: [10, -2, 10] });
  const uBracket = booleanAnalytic(base, slot, 'difference', 'clevis_u');
  assert.equal(checkBrep(uBracket, { strict: true }).valid, true);

  // Drill ONE coaxial bore along X through BOTH ears at (y=15, z=20), radius R=4.
  // Rotate Z-axis cylinder (0,0,0..46) by +90 deg about Y so +Z -> +X, then translate to (-3, 15, 20).
  const rawCyl = createCylinderBrep(4, 46, { id: 'clevis_bore' });
  const boreTool = transformBrep(rawCyl, {
    matrix: [0, 0, 1, 0, 1, 0, -1, 0, 0],
    offset: [-3, 15, 20],
  });
  const clevis = booleanAnalytic(uBracket, boreTool, 'difference', 'clevis_holes');
  assert.equal(checkBrep(clevis, { strict: true }).valid, true);

  const volU = 40 * 30 * 30 - 20 * 30 * 20; // 24000 mm^3
  const oneEarHoleVol = Math.PI * 16 * 10;
  const volClevis = vol(clevis);
  assert.ok(Math.abs(volClevis - (volU - 2 * oneEarHoleVol)) < 1e-2, `clevis vol ${volClevis}`);

  // 1) Feature recognition must report TWO distinct coaxial through-holes (never 1 merged hole across the air gap).
  const rec = recognizeDirectFeatures(clevis);
  const holes = rec.features.filter(f => f.kind === 'through-hole');
  assert.equal(holes.length, 2, `expected 2 separate coaxial ear holes, got ${holes.length}`);

  // 2) resolveFaceSelection with expandCoaxial on ONE ear's bore face must NOT pull in the opposite ear's faces!
  const idx = buildAdjacencyIndex(clevis);
  const ear1Hole = holes[0];
  const expanded = resolveFaceSelection(clevis, [ear1Hole.faceIds[0]], true, idx);
  for (const fid of holes[1].faceIds) {
    assert.equal(expanded.has(fid), false, `opposite ear coaxial face ${fid} must NOT be selected across air gap`);
  }

  // 3) deleteFacesAndHeal on ear 1's hole fills ONLY ear 1's hole and keeps ear 2's hole intact!
  const healed = deleteFacesAndHeal(clevis, [ear1Hole.faceIds[0]], { id: 'heal_one_ear' });
  assert.equal(healed.check.valid, true);
  assert.equal(checkBrep(healed.brep, { strict: true }).valid, true);
  const expectedVolAfter = volU - oneEarHoleVol;
  assert.ok(
    Math.abs(healed.volumeAfterMM3 - expectedVolAfter) < 1e-2,
    `expected only 1 ear hole filled (vol ≈ ${expectedVolAfter.toFixed(2)}), got ${healed.volumeAfterMM3.toFixed(2)}`,
  );
  const recAfter = recognizeDirectFeatures(healed.brep);
  assert.equal(
    recAfter.features.filter(f => f.kind === 'through-hole').length,
    1,
    'opposite ear hole must survive intact after deleting the first ear hole',
  );
});

test('#3647-2: deleteFacesAndHeal accepts valid 2-shell hollow solids and preserves inner cavity shell', () => {
  // Build outer 30x30x30 box with a 4x4 diagonal corner bevel, then attach a 10x10x10 inner void shell.
  const chamferedOuter = createExtrudedBrep({
    id: 'outer_chamfer',
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [26, 0] },
      { kind: 'line', start: [30, 4] },
      { kind: 'line', start: [30, 30] },
      { kind: 'line', start: [0, 30] },
    ],
    height: 30,
  });
  assert.equal(checkBrep(chamferedOuter, { strict: true }).valid, true);
  const innerVoid = createBoxBrep(10, 10, 10, { id: 'void10', origin: [10, 10, 10] });
  const hollowWithChamfer = makeHollowBrep(chamferedOuter, innerVoid, 'hollow_chamfer');
  assert.equal(checkBrep(hollowWithChamfer, { strict: true }).valid, true);
  assert.equal(hollowWithChamfer.shells.length, 2);

  // Locate the chamfer bevel face (diagonal planar normal, neither axis-aligned).
  const chamferFace = hollowWithChamfer.faces.find(f => {
    const g = faceGeometry(f);
    return g?.kind === 'plane' && Math.max(Math.abs(g.n[0]), Math.abs(g.n[1]), Math.abs(g.n[2])) < 0.9;
  });
  assert.ok(chamferFace, 'expected diagonal chamfer face on outer shell');

  const healed = deleteFacesAndHeal(hollowWithChamfer, [chamferFace.id], { id: 'heal_hollow_chamfer' });
  assert.equal(healed.check.valid, true);
  assert.equal(checkBrep(healed.brep, { strict: true }).valid, true);
  assert.equal(healed.brep.shells.length, 2, 'inner void cavity shell must be preserved after outer-shell heal');
  const expectedNetVol = 30 * 30 * 30 - 10 * 10 * 10; // 26000 mm^3
  assert.ok(
    Math.abs(healed.volumeAfterMM3 - expectedNetVol) < 1e-2,
    `expected hollow solid healed volume ${expectedNetVol}, got ${healed.volumeAfterMM3}`,
  );
});

test('#3647-3: validateHealedCandidate rejects planar extension that collaterally swallows an unrelated cylindrical boss', () => {
  // Base 40x30x20 block with a corner step [20..40]x[0..30]x[10..20] cut away, plus an unrelated R=4 cylindrical
  // boss rising from z=10 to z=16 inside the step cavity at (30, 15).
  const full = createBoxBrep(40, 30, 20, { id: 'step_base', origin: [0, 0, 0] });
  const cut = createBoxBrep(22, 34, 12, { id: 'step_cut', origin: [20, -2, 10] });
  const stepped = booleanAnalytic(full, cut, 'difference', 'stepped_block');
  const boss = createCylinderBrep(4, 8, { id: 'step_boss', center: [30, 15, 8] });
  const partWithBoss = booleanAnalytic(stepped, boss, 'union', 'step_with_boss');
  assert.equal(checkBrep(partWithBoss, { strict: true }).valid, true);

  // Select ONLY the vertical step riser face (x = 20, +X normal) and horizontal step deck (z = 10, +Z normal).
  // Extending the outer top/side planes to fill the step would completely engulf the unrelated cylindrical boss!
  const stepFaces = partWithBoss.faces.filter(f => {
    const g = faceGeometry(f);
    if (g?.kind !== 'plane') return false;
    const isRiser = g.n[0] > 0.99 && Math.abs(g.o[0] - 20) < 1e-4;
    const isDeck = g.n[2] > 0.99 && Math.abs(g.o[2] - 10) < 1e-4;
    return isRiser || isDeck;
  });
  assert.equal(stepFaces.length, 2, 'expected step riser + deck faces');

  assert.throws(
    () => deleteFacesAndHeal(partWithBoss, stepFaces.map(f => f.id), { id: 'heal_engulf_boss' }),
    err => err instanceof Error && err.message.length > 0,
    'deleting step faces must refuse rather than collaterally swallowing the unrelated cylindrical boss',
  );
});
