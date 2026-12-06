/**
 * Issue #9 acceptance verification:
 *   cad(kernel): explicit non-manifold and multi-result Boolean outputs
 *
 * Verifies:
 * 1. Two unit cubes sharing one edge, union:
 *    - 'split' -> 2 strictly valid 'solid' bodies, total volume 2, watertight tessellation.
 *    - 'keep'  -> 1 'general' body with 1 edge of 4 uses, 2 shells, volume 2, valid non-manifold check,
 *                 watertight per-shell tessellation, STEP export with 2 MANIFOLD_SOLID_BREP lumps + loss note.
 * 2. Two unit cubes touching at one vertex, union:
 *    - 'split' -> 2 strictly valid 'solid' bodies, total volume 2.
 *    - 'keep'  -> 1 'general' body with 1 shared vertex of 2 discs, volume 2, watertight per-shell tessellation,
 *                 STEP export with 2 MANIFOLD_SOLID_BREP lumps + loss note.
 * 3. General body as Boolean input (Increment 2):
 *    - Bridging block unioned with the edge-touching 'general' body recovers 1 strictly valid manifold 'solid'
 *      body with exact analytic volume 2.5 mm^3.
 *    - 20261023:114 full tree replays with 'keep' to the fuzz oracle's volume and centroid within its bound.
 *    - B ∪ B self-union identity on box and curved cylinder/sphere union.
 * 4. Third-arm 'split' fuzz batch: every split body is strictly valid and total volume matches the oracle.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  exportStep,
  tessellateBrep,
} from '../dist/index.js';
import { random } from '../scripts/rb/property.mjs';
import { caseOf, documentOf } from '../scripts/rb/fuzz-gen.mjs';
import { oracle } from '../scripts/rb/fuzz-oracle.mjs';

function makeBox(x, y, z, w = 1, d = 1, h = 1) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'sk',
        kind: 'sketch',
        plane: { origin: [0, 0, z], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        profile: 'rectangle',
        min: [x, y],
        max: [x + w, y + d],
      },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: h },
    ],
  }).outputs[0].brep;
}

/** Count open mesh edges within each individual closed shell (must be 0 for watertight per lump). */
function openEdgesPerShell(brep) {
  const mesh = tessellateBrep(brep, { segmentsPerQuarter: 8 });
  const P = mesh.positions;
  const shellOfFace = new Map(brep.faces.map(f => [f.id, f.shell]));
  const uses = new Map();
  for (const f of mesh.faces) {
    const sh = shellOfFace.get(f.faceId);
    for (let t = f.indexOffset; t < f.indexOffset + f.indexCount; t += 3) {
      for (let k = 0; k < 3; k++) {
        const a = mesh.indices[t + k];
        const b = mesh.indices[t + ((k + 1) % 3)];
        const ka = `${P[3 * a].toFixed(6)},${P[3 * a + 1].toFixed(6)},${P[3 * a + 2].toFixed(6)}`;
        const kb = `${P[3 * b].toFixed(6)},${P[3 * b + 1].toFixed(6)},${P[3 * b + 2].toFixed(6)}`;
        const key = `${sh}:${ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`}`;
        uses.set(key, (uses.get(key) ?? 0) + 1);
      }
    }
  }
  return [...uses.values()].filter(n => n !== 2).length;
}

test('#9 acceptance: two unit cubes sharing one edge — split (2 solids, vol 2) vs keep (1 general body, 4-use edge, vol 2, STEP loss note)', () => {
  const c0 = makeBox(0, 0, 0);
  const c1 = makeBox(1, 1, 0);

  // 'split' mode: 2 strictly valid solid bodies, total volume 2
  const split = booleanAnalytic(c0, c1, 'union', { nonManifold: 'split' });
  assert.equal(split.bodies.length, 2);
  assert.ok(split.bodies.every(b => b.kind === 'solid'));
  const splitStrict = checkBrep(split, { strict: true });
  assert.equal(splitStrict.valid, true, `split strict failed: ${splitStrict.issues.join('; ')}`);
  assert.ok(Math.abs(brepMassProperties(split, 1).volume - 2) < 1e-12);
  assert.equal(openEdgesPerShell(split), 0, 'split tessellation must be watertight per lump');

  // 'keep' mode: 1 general body with 1 shared edge of 4 uses, volume 2
  const kept = booleanAnalytic(c0, c1, 'union', { nonManifold: 'keep' });
  assert.equal(kept.bodies.length, 1);
  assert.equal(kept.bodies[0].kind, 'general');
  assert.equal(kept.shells.length, 2);
  const keptCheck = checkBrep(kept, { allowNonManifold: true });
  assert.equal(keptCheck.valid, true, `keep check failed: ${keptCheck.issues.join('; ')}`);
  assert.equal(keptCheck.nonManifold?.nonManifoldEdgeCount, 1);
  assert.equal(keptCheck.nonManifold?.maxEdgeUses, 4);
  assert.equal(keptCheck.nonManifold?.generalBodyCount, 1);
  assert.ok(Math.abs(brepMassProperties(kept, 1).volume - 2) < 1e-12);
  assert.equal(openEdgesPerShell(kept), 0, 'keep general body tessellation must be watertight per lump');

  // STEP export writes 1 MANIFOLD_SOLID_BREP per lump + machine-readable loss note
  const stepText = exportStep(kept, { name: 'edge-touch-general' });
  const msbDefs = stepText.match(/=\s*MANIFOLD_SOLID_BREP\(/g) ?? [];
  assert.equal(msbDefs.length, 2, 'STEP export of 2-lump general body must write 2 MANIFOLD_SOLID_BREP entities');
  assert.ok(stepText.includes('non-manifold general body'), 'STEP export must include loss note for general body');
});

test('#9 acceptance: two unit cubes touching at one vertex — split (2 solids) vs keep (1 general body, 1 vertex of 2 discs)', () => {
  const c0 = makeBox(0, 0, 0);
  const c1 = makeBox(1, 1, 1);

  const split = booleanAnalytic(c0, c1, 'union', { nonManifold: 'split' });
  assert.equal(split.bodies.length, 2);
  assert.ok(split.bodies.every(b => b.kind === 'solid'));
  assert.equal(checkBrep(split, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(split, 1).volume - 2) < 1e-12);

  const kept = booleanAnalytic(c0, c1, 'union', { nonManifold: 'keep' });
  assert.equal(kept.bodies.length, 1);
  assert.equal(kept.bodies[0].kind, 'general');
  assert.equal(kept.shells.length, 2);
  const keptCheck = checkBrep(kept, { allowNonManifold: true });
  assert.equal(keptCheck.valid, true, `vertex-touch keep failed: ${keptCheck.issues.join('; ')}`);
  assert.equal(keptCheck.nonManifold?.nonManifoldEdgeCount, 0);
  assert.equal(keptCheck.nonManifold?.multiDiscVertexCount, 1);
  assert.equal(keptCheck.nonManifold?.maxVertexDiscs, 2);
  assert.ok(Math.abs(brepMassProperties(kept, 1).volume - 2) < 1e-12);
  assert.equal(openEdgesPerShell(kept), 0);
});

test('#9 Increment 2: general body as Boolean input recovers strict manifold solid, 20261023:114 replays with keep to oracle, and B ∪ B = B', () => {
  // 1. General body (2 edge-touching unit cubes) unioned with bridging block [0.5, 1.5] x [0.5, 1.5] x [0, 1]
  //    Exact volume: 1 + 1 + 1 - 0.25 - 0.25 = 2.5 mm^3, 1 strictly valid manifold solid!
  const c0 = makeBox(0, 0, 0);
  const c1 = makeBox(1, 1, 0);
  const bridge = makeBox(0.5, 0.5, 0, 1, 1, 1);
  const general = booleanAnalytic(c0, c1, 'union', { nonManifold: 'keep' });
  assert.equal(general.bodies[0].kind, 'general');
  const recovered = booleanAnalytic(general, bridge, 'union', { nonManifold: 'refuse' });
  assert.equal(recovered.bodies.length, 1);
  assert.equal(recovered.bodies[0].kind, 'solid');
  const recChk = checkBrep(recovered, { strict: true });
  assert.equal(recChk.valid, true, `bridged general body must recover strict manifold solid: ${recChk.issues.join('; ')}`);
  assert.ok(Math.abs(brepMassProperties(recovered, 1).volume - 2.5) < 1e-11);
  assert.equal(openEdgesPerShell(recovered), 0);

  // 2. 20261023:114 full tree replay with nonManifold: 'keep' vs fuzz oracle volume & centroid
  const rng = random(20261023);
  let c;
  for (let i = 0; i <= 114; i++) c = caseOf(rng);
  const tree = c.tree;
  const evalSub = t => {
    const { document, root } = documentOf(t);
    return evaluateCadPart(document).outputs.find(o => o.id === root).brep;
  };
  const cones = evalSub(tree.a.a);
  const sphHbox = evalSub(tree.a.b);
  const cyl = evalSub(tree.b);
  // Default 'refuse' mode refuses the inner union (D275)
  assert.throws(() => booleanAnalytic(cones, sphHbox, 'union', { nonManifold: 'refuse' }));
  // 'keep' mode preserves the non-manifold intermediate and completes the full 23:114 tree
  const innerKeep = booleanAnalytic(cones, sphHbox, 'union', { nonManifold: 'keep' });
  assert.equal(innerKeep.bodies[0].kind, 'general');
  assert.equal(checkBrep(innerKeep, { allowNonManifold: true }).valid, true);
  const finalKeep = booleanAnalytic(innerKeep, cyl, 'union', { nonManifold: 'keep' });
  const finalChk = checkBrep(finalKeep, { allowNonManifold: true });
  assert.equal(finalChk.valid, true, `23:114 final keep failed: ${finalChk.issues.join('; ')}`);
  const mass = brepMassProperties(finalKeep, 1);
  const q = oracle(tree, 256, 6);
  assert.ok(
    Math.abs(mass.volume - q.volumeMM3) <= 3 * q.e + 1e-4 * q.volumeMM3,
    `23:114 volume ${mass.volume} outside oracle ${q.volumeMM3} ± ${3 * q.e}`,
  );
  const cDist = Math.hypot(
    mass.centroid[0] - q.centroidMM[0],
    mass.centroid[1] - q.centroidMM[1],
    mass.centroid[2] - q.centroidMM[2],
  );
  assert.ok(
    cDist <= 3 * q.eCentroid + 1e-3,
    `23:114 centroid ${mass.centroid} outside oracle ${q.centroidMM} ± ${3 * q.eCentroid} (dist=${cDist})`,
  );

  // 3. B ∪ B = B identity
  const selfBox = booleanAnalytic(c0, c0, 'union');
  assert.equal(selfBox.bodies.length, 1);
  assert.equal(checkBrep(selfBox, { strict: true }).valid, true);
  assert.ok(Math.abs(brepMassProperties(selfBox, 1).volume - 1) < 1e-12);
});

test('#9 acceptance: third-arm split fuzz cases produce strictly valid split bodies whose volume sum matches oracle', () => {
  // Multi-case sample of multi-body / contact fuzz trees evaluated in 'split' mode
  const rng = random(20261024);
  const trees = [];
  for (let i = 0; i < 15; i++) trees.push(caseOf(rng).tree);
  let checked = 0;
  for (const tree of trees) {
    if (tree.op !== 'union') continue;
    let a, b;
    try {
      const da = documentOf(tree.a);
      const db = documentOf(tree.b);
      a = evaluateCadPart(da.document).outputs.find(o => o.id === da.root).brep;
      b = evaluateCadPart(db.document).outputs.find(o => o.id === db.root).brep;
    } catch {
      continue;
    }
    try {
      const split = booleanAnalytic(a, b, 'union', { nonManifold: 'split' });
      const strict = checkBrep(split, { strict: true });
      assert.equal(strict.valid, true, `split fuzz body must be strictly valid: ${strict.issues.join('; ')}`);
      const q = oracle(tree, 128, 4);
      const vol = brepMassProperties(split, 1).volume;
      assert.ok(Math.abs(vol - q.volumeMM3) <= 4 * q.e + 2e-3 * q.volumeMM3, `split fuzz vol ${vol} vs oracle ${q.volumeMM3}`);
      checked++;
    } catch (e) {
      assert.ok(e?.code === 'GEOMETRY' || e?.code === 'TOPOLOGY', `unexpected non-typed error: ${e}`);
    }
  }
  assert.ok(checked >= 3, `expected >=3 split fuzz unions verified, got ${checked}`);
});
