import test from 'node:test';
import assert from 'node:assert/strict';
import { cylinderPart, emptyDoc, placedDoc, rectanglePart, starterDoc, withNode, type PartInstance, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, evaluatePart } from '../src/engine/evaluate';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { isRefusal } from '../src/engine/refusal';
import { rotationMatrix } from '../src/engine/placement';
import { add, cross, dot, len, scale, sub, type Vec3 } from '../src/engine/vec3';
import { tablesFor } from '../src/assembly/faces';
import { BASE, LOOP_REASON, mateFacesOf, planesAligned, solveAssembly, type FaceTable, type Mate, type MateFace } from '../src/assembly/mates';
import { addMate, addPart, editMate, solveDoc } from '../src/assembly/edit';
import { jointTree } from '../src/robot/joints';

const near = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= tol;
const applyMat = (m: readonly number[], v: Vec3): Vec3 => [
  m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
  m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
  m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
];
const unit = (v: Vec3): Vec3 => scale(v, 1 / len(v));

function twoHolePlate(width: number, depth: number, height: number, h1: [number, number], h2: [number, number], radius = 5): StudioDoc {
  const box = rectanglePart(width, depth, height);
  const withH1 = withNode(box, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: h1, radius });
  return withNode(withH1, { kind: 'hole', parent: { node: 2, side: 'solid' }, center: h2, radius });
}

function placedWorldFace(face: MateFace, inst: PartInstance | undefined): MateFace {
  if (!inst) return face;
  const R = rotationMatrix(inst.rotation), t = inst.position as Vec3;
  const point = add(applyMat(R, face.point), t);
  if (face.kind === 'plane') return { ...face, point, normal: unit(applyMat(R, face.normal)), ...(face.x ? { x: unit(applyMat(R, face.x)) } : {}) };
  if (face.kind === 'sphere' || face.kind === 'curve') return { ...face, point };
  return { ...face, point, axis: unit(applyMat(R, face.axis)) };
}

/**
 * Independent 6-DOF first-order twist-Jacobian DOF verifier (does not use solveAssembly.freedom).
 * Computes the nullspace of the instantaneous rigid-body constraint rows [ω; v/L] for a single body
 * relative to its fixed/already-placed mates, then decomposes into rotational and translational DOF.
 */
function independentDof(doc: StudioDoc, instanceId: string): { turns: number; slides: number } {
  const tables = tablesFor(doc);
  const byId = new Map((doc.instances ?? []).map(i => [i.id, i]));
  const inst = byId.get(instanceId);
  assert.ok(inst, `missing instance ${instanceId}`);
  const L = 100;
  const rows: number[][] = [];
  const perp2 = (n: Vec3): [Vec3, Vec3] => {
    const p: Vec3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const e1 = unit(cross(n, p));
    return [e1, cross(n, e1)];
  };
  const pointRow = (p: Vec3, d: Vec3) => { const c = cross(p, d); return [c[0], c[1], c[2], L * d[0], L * d[1], L * d[2]]; };
  const dirRow = (n: Vec3, t: Vec3) => { const c = cross(n, t); return [c[0], c[1], c[2], 0, 0, 0]; };

  for (const m of doc.mates ?? []) {
    if (m.b.part !== instanceId) continue;
    if (m.kind === 'lock' || m.kind === 'fastened') {
      for (let i = 0; i < 6; i++) { const r = [0, 0, 0, 0, 0, 0]; r[i] = 1; rows.push(r); }
      continue;
    }
    const ta = tables(m.a.part)?.[m.a.face], tb = tables(m.b.part)?.[m.b.face];
    assert.ok(ta && tb, `missing faces for ${m.id}`);
    const pair = mateFacesOf(m, { a: ta, b: tb });
    const fa = placedWorldFace(pair.a, m.a.part === BASE ? undefined : byId.get(m.a.part));
    const fb = placedWorldFace(pair.b, inst);
    if (fa.kind === 'plane' && fb.kind === 'plane') {
      const [t1, t2] = perp2(fa.normal);
      if (pair.as === 'angle') {
        const c = cross(fb.normal, fa.normal);
        if (len(c) > 1e-9) rows.push([c[0], c[1], c[2], 0, 0, 0]);
        else rows.push(dirRow(fa.normal, t1), dirRow(fa.normal, t2));
      } else {
        rows.push(dirRow(fa.normal, t1), dirRow(fa.normal, t2), pointRow(fb.point, fa.normal));
      }
    } else if (fa.kind === 'cylinder' && fb.kind === 'cylinder' && pair.as === 'concentric') {
      const [t1, t2] = perp2(fa.axis);
      rows.push(dirRow(fa.axis, t1), dirRow(fa.axis, t2), pointRow(fb.point, t1), pointRow(fb.point, t2));
    } else if (fa.kind === 'sphere' && fb.kind === 'sphere') {
      for (const e of [[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[]) rows.push(pointRow(fb.point, e));
    }
  }

  // Orthonormal basis of row space via modified Gram-Schmidt
  const span: number[][] = [];
  for (const raw of rows) {
    const n0 = Math.hypot(...raw);
    if (n0 < 1e-12) continue;
    let v = raw.map(x => x / n0);
    for (const b of span) {
      const c = v.reduce((s, x, i) => s + x * b[i], 0);
      v = v.map((x, i) => x - c * b[i]);
    }
    const n = Math.hypot(...v);
    if (n > 1e-7) span.push(v.map(x => x / n));
  }
  // Null space basis
  const nullspace: number[][] = [];
  for (let i = 0; i < 6 && span.length + nullspace.length < 6; i++) {
    let v = [0, 0, 0, 0, 0, 0];
    v[i] = 1;
    for (const b of [...span, ...nullspace]) {
      const c = v.reduce((s, x, k) => s + x * b[k], 0);
      v = v.map((x, k) => x - c * b[k]);
    }
    const n = Math.hypot(...v);
    if (n > 1e-6) nullspace.push(v.map(x => x / n));
  }
  // Split nullspace into rotational twists (independent ω) and pure translational slides (ω = 0)
  const rotBasis: Vec3[] = [];
  let slides = 0;
  for (const twist of nullspace) {
    let w: Vec3 = [twist[0], twist[1], twist[2]];
    for (const r of rotBasis) w = sub(w, scale(r, dot(w, r)));
    if (len(w) > 1e-7) rotBasis.push(unit(w));
    else slides++;
  }
  return { turns: rotBasis.length, slides };
}

/** Independent geometric residual verifier on solved placements. */
function assertMatesGeometricallySatisfied(doc: StudioDoc) {
  const tables = tablesFor(doc);
  const byId = new Map((doc.instances ?? []).map(i => [i.id, i]));
  for (const m of doc.mates ?? []) {
    if (m.kind === 'lock' || m.kind === 'cam') continue;
    const ta = tables(m.a.part)?.[m.a.face], tb = tables(m.b.part)?.[m.b.face];
    assert.ok(ta && tb, `missing face for ${m.id}`);
    const pair = mateFacesOf(m, { a: ta, b: tb });
    const fa = placedWorldFace(pair.a, m.a.part === BASE ? undefined : byId.get(m.a.part));
    const fb = placedWorldFace(pair.b, byId.get(m.b.part));
    if (fa.kind === 'plane' && fb.kind === 'plane') {
      const wantDir = planesAligned(m) ? fa.normal : scale(fa.normal, -1);
      if (pair.as === 'angle') {
        const expectedCos = Math.cos((m.angle ?? 0) * Math.PI / 180);
        assert.ok(near(dot(fb.normal, wantDir), expectedCos, 1e-7), `${m.id}: angle dot ${dot(fb.normal, wantDir)} vs ${expectedCos}`);
      } else {
        assert.ok(near(dot(fb.normal, wantDir), 1, 1e-9), `${m.id}: plane normal misaligned (${dot(fb.normal, wantDir)})`);
        const d = pair.as === 'distance' ? (m.distance ?? 0) : 0;
        const offset = dot(sub(fb.point, fa.point), fa.normal) - d;
        assert.ok(near(offset, 0, 1e-6), `${m.id}: plane offset residual ${offset} mm`);
      }
    } else if (fa.kind === 'cylinder' && fb.kind === 'cylinder' && pair.as === 'concentric') {
      const alignment = dot(fb.axis, fa.axis);
      if (m.flip === false) assert.ok(near(alignment, 1, 1e-9), `${m.id}: axis not same-sense (${alignment})`);
      else if (m.flip === true) assert.ok(near(alignment, -1, 1e-9), `${m.id}: axis not reversed (${alignment})`);
      else assert.ok(near(Math.abs(alignment), 1, 1e-9), `${m.id}: axis not coaxial (${alignment})`);
      const delta = sub(fb.point, fa.point);
      const perp = sub(delta, scale(fa.axis, dot(delta, fa.axis)));
      assert.ok(near(len(perp), 0, 1e-6), `${m.id}: axis perpendicular distance ${len(perp)} mm`);
    }
  }
}

test('814: align (coincident flip & parallel 0°/180°), coincident and concentric progressive DOF match independent Jacobian', () => {
  const base = starterDoc();
  const doc = addPart(base, { name: 'Plate', doc: rectanglePart(20, 10, 4), position: [90, 45, 25], rotation: [15, -20, 35] }).doc;

  // 1. Parallel align only (angle: 0°, flip: true -> same-way normals): 1 turn, 3 slides
  const par = addMate(doc, { kind: 'angle', angle: 0, flip: true, a: { part: BASE, face: 'n1.top' }, b: { part: 'p1', face: 'n1.top' } });
  assert.deepEqual(par.problems, []);
  assert.deepEqual(par.freedom, { turns: 1, slides: 3 });
  assert.deepEqual(independentDof(par.doc, 'p1'), { turns: 1, slides: 3 });
  assertMatesGeometricallySatisfied(par.doc);

  // 1b. Anti-parallel align (angle: 180°): also 1 turn, 3 slides
  const antiPar = addMate(doc, { kind: 'angle', angle: 180, flip: true, a: { part: BASE, face: 'n1.top' }, b: { part: 'p1', face: 'n1.top' } });
  assert.deepEqual(antiPar.problems, []);
  assert.deepEqual(antiPar.freedom, { turns: 1, slides: 3 });
  assert.deepEqual(independentDof(antiPar.doc, 'p1'), { turns: 1, slides: 3 });
  assertMatesGeometricallySatisfied(antiPar.doc);

  // 2. Three orthogonal aligned (coincident flip: true) planes: {1t, 2s} -> {0t, 1s} -> {0t, 0s}
  const a1 = addMate(doc, { kind: 'coincident', flip: true, a: { part: BASE, face: 'n1.top' }, b: { part: 'p1', face: 'n1.top' } });
  assert.deepEqual(a1.freedom, { turns: 1, slides: 2 });
  assert.deepEqual(independentDof(a1.doc, 'p1'), { turns: 1, slides: 2 });
  assert.ok(near(a1.doc.instances![0].position[2], 4)); // plate top (z+4) flush with base top (z=8)

  const a2 = addMate(a1.doc, { kind: 'coincident', flip: true, a: { part: BASE, face: 'n1.side0' }, b: { part: 'p1', face: 'n1.side0' } });
  assert.deepEqual(a2.freedom, { turns: 0, slides: 1 });
  assert.deepEqual(independentDof(a2.doc, 'p1'), { turns: 0, slides: 1 });

  const a3 = addMate(a2.doc, { kind: 'coincident', flip: true, a: { part: BASE, face: 'n1.side3' }, b: { part: 'p1', face: 'n1.side3' } });
  assert.deepEqual(a3.freedom, { turns: 0, slides: 0 });
  assert.deepEqual(independentDof(a3.doc, 'p1'), { turns: 0, slides: 0 });
  assert.deepEqual(a3.doc.instances![0].position, [0, 0, 4]);
  assert.deepEqual(a3.doc.instances![0].rotation, [0, 0, 0]);
  assertMatesGeometricallySatisfied(a3.doc);

  // Native B-rep bounds verification on fully aligned part
  const placed = evaluatePart(placedDoc(a3.doc.instances![0]), 1);
  assert.ok(placed.ok);
  assert.deepEqual(placed.bodies[0].mesh.bounds.min.map(v => Math.round(v * 1e6) / 1e6), [0, 0, 4]);
  assert.deepEqual(placed.bodies[0].mesh.bounds.max.map(v => Math.round(v * 1e6) / 1e6), [20, 10, 8]);
});

test('814: coupled two parallel concentric mates solve from arbitrary rotations, lock Z-turn DOF, and match jointTree', () => {
  const base = twoHolePlate(100, 40, 10, [20, 20], [60, 20], 5);
  const arm = twoHolePlate(60, 20, 5, [10, 10], [50, 10], 5);

  for (const startRot of [[0, 0, 0], [0, 0, 60], [0, 0, 180], [0, 0, -125]] as Vec3[]) {
    const doc = addPart(base, { name: 'Arm', doc: arm, position: [120, -45, 30], rotation: startRot }).doc;

    // 1st concentric: 1 turn, 1 slide
    const c1 = addMate(doc, { kind: 'concentric', a: { part: BASE, face: 'n2.side0' }, b: { part: 'p1', face: 'n2.side0' } });
    assert.deepEqual(c1.problems, []);
    assert.deepEqual(c1.freedom, { turns: 1, slides: 1 });
    assert.deepEqual(independentDof(c1.doc, 'p1'), { turns: 1, slides: 1 });

    // 2nd parallel concentric (40 mm apart): fixes Z-turn -> 0 turns, 1 slide (prismatic along Z!)
    const c2 = addMate(c1.doc, { kind: 'concentric', a: { part: BASE, face: 'n3.side0' }, b: { part: 'p1', face: 'n3.side0' } });
    assert.deepEqual(c2.problems, []);
    assert.deepEqual(c2.freedom, { turns: 0, slides: 1 });
    assert.deepEqual(independentDof(c2.doc, 'p1'), { turns: 0, slides: 1 });
    assert.deepEqual(c2.doc.instances![0].position, [10, 10, 30]);
    assert.deepEqual(c2.doc.instances![0].rotation, [0, 0, 0]);
    assertMatesGeometricallySatisfied(c2.doc);

    // Cross-check with robot jointTree: must classify as prismatic along Z
    const jt2 = jointTree({ instances: c2.doc.instances!, mates: c2.doc.mates!, tables: tablesFor(c2.doc) });
    assert.equal(jt2.joints.length, 1);
    assert.equal(jt2.joints[0].type, 'prismatic');

    // 3rd mate: coincident bottom-to-top -> 0 turns, 0 slides (fully constrained!)
    const c3 = addMate(c2.doc, { kind: 'coincident', a: { part: BASE, face: 'n1.top' }, b: { part: 'p1', face: 'n1.bottom' } });
    assert.deepEqual(c3.problems, []);
    assert.deepEqual(c3.freedom, { turns: 0, slides: 0 });
    assert.deepEqual(independentDof(c3.doc, 'p1'), { turns: 0, slides: 0 });
    assert.deepEqual(c3.doc.instances![0].position, [10, 10, 10]);
    assert.deepEqual(c3.doc.instances![0].rotation, [0, 0, 0]);
    assertMatesGeometricallySatisfied(c3.doc);

    // Zero drift on repeat solve
    const again = solveDoc(c3.doc);
    assert.deepEqual(again.problems, []);
    assert.deepEqual(again.doc.instances, c3.doc.instances);

    // Cross-check with robot jointTree: must classify as fixed
    const jt3 = jointTree({ instances: c3.doc.instances!, mates: c3.doc.mates!, tables: tablesFor(c3.doc) });
    assert.equal(jt3.joints.length, 1);
    assert.equal(jt3.joints[0].type, 'fixed');

    // Redundant agreeing angle: 0° aligned side0 -> accepted with 0 problems and still 0 DoF
    const redundant = addMate(c3.doc, { kind: 'angle', angle: 0, flip: true, a: { part: BASE, face: 'n1.side0' }, b: { part: 'p1', face: 'n1.side0' } });
    assert.deepEqual(redundant.problems, []);
    assert.deepEqual(redundant.freedom, { turns: 0, slides: 0 });

    // Contradictory angle: 30° over the 2-hole concentric lock -> refused atomically with exact message
    assert.throws(
      () => addMate(c3.doc, { kind: 'angle', angle: 30, flip: true, a: { part: BASE, face: 'n1.side0' }, b: { part: 'p1', face: 'n1.side0' } }),
      e => isRefusal(e, 'MATE_UNMET') && /Conflicts with Concentric 1 and Concentric 2/.test(e.message),
    );
  }
});

test('814: coaxial redundant concentric preserves {turns: 1, slides: 1}, while spacing mismatch is diagnosed clearly', () => {
  const base = twoHolePlate(100, 40, 10, [20, 20], [70, 20], 5); // 50 mm apart
  const arm = twoHolePlate(60, 20, 5, [10, 10], [50, 10], 5);    // 40 mm apart
  const doc = addPart(base, { name: 'Arm', doc: arm, position: [100, 0, 20], rotation: [0, 0, 45] }).doc;

  // Coaxial duplicate concentric on the SAME hole: still 1 turn, 1 slide
  const c1 = addMate(doc, { kind: 'concentric', a: { part: BASE, face: 'n2.side0' }, b: { part: 'p1', face: 'n2.side0' } });
  const cDup = addMate(c1.doc, { kind: 'concentric', a: { part: BASE, face: 'n2.side0' }, b: { part: 'p1', face: 'n2.side0' } });
  assert.deepEqual(cDup.problems, []);
  assert.deepEqual(cDup.freedom, { turns: 1, slides: 1 });
  assert.deepEqual(independentDof(cDup.doc, 'p1'), { turns: 1, slides: 1 });

  // Spacing mismatch (40 mm vs 50 mm): addMate refuses atomically with actionable spacing diagnostic
  const before = JSON.stringify(c1.doc);
  assert.throws(
    () => addMate(c1.doc, { kind: 'concentric', a: { part: BASE, face: 'n3.side0' }, b: { part: 'p1', face: 'n3.side0' } }),
    e => isRefusal(e, 'MATE_UNMET') && /Conflicts with Concentric 1: the two axes on Arm are 40 mm apart, but their partner axes are 50 mm apart/.test(e.message),
  );
  assert.equal(JSON.stringify(c1.doc), before);

  // Direct solveAssembly on a contradictory assembly (e.g. after base hole moved): m1 still holds, m2 reports exact mismatch
  const badDoc: StudioDoc = {
    ...c1.doc,
    mates: [...c1.doc.mates!, { id: 'm2', kind: 'concentric', a: { part: BASE, face: 'n3.side0' }, b: { part: 'p1', face: 'n3.side0' } }],
  };
  const solved = solveAssembly(badDoc.instances!, badDoc.mates!, tablesFor(badDoc));
  assert.equal(solved.problems.length, 1);
  assert.equal(solved.problems[0].mate, 'm2');
  assert.match(solved.problems[0].reason, /40 mm apart.*50 mm apart/);
  assert.deepEqual(solved.freedom.p1, { turns: 1, slides: 1 });
  // Recovery by updating base hole spacing back to 40 mm -> 0 problems, {0t, 1s}
  const fixedBase = twoHolePlate(100, 40, 10, [20, 20], [60, 20], 5);
  const recovered = solveAssembly(badDoc.instances!, badDoc.mates!, tablesFor({ ...fixedBase, instances: badDoc.instances, mates: badDoc.mates }));
  assert.deepEqual(recovered.problems, []);
  assert.deepEqual(recovered.freedom.p1, { turns: 0, slides: 1 });
  assert.deepEqual(recovered.instances[0].position, [10, 10, 20]);
  assert.deepEqual(recovered.instances[0].rotation, [0, 0, 0]);
});

test('814: authored-order priority and atomic refusal when adding/editing conflicts with earlier concentric or angle mates', () => {
  const base = starterDoc();
  const blockWithHole = withNode(rectanglePart(20, 10, 4), { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [10, 5], radius: 4 });
  const start = addPart(base, { name: 'Block', doc: blockWithHole, position: [100, 50, 20] }).doc;

  // m1: concentric (flip undefined — free axis sense!) places Block hole at (32, 16) -> Block at [22, 11, 20]
  const c1 = addMate(start, { kind: 'concentric', a: { part: BASE, face: 'n2.side0' }, b: { part: 'p1', face: 'n2.side0' } });
  assert.deepEqual(c1.doc.instances![0].position, [22, 11, 20]);
  assert.deepEqual(c1.freedom, { turns: 1, slides: 1 });

  // m2: conflicting coincident between base +X side (x=64) and block -X side (x=0, which is at x=22 from hole)
  // Previously, free-sense reordering put m2 before m1, blamed m1, and addMate silently committed the contradiction!
  assert.throws(
    () => addMate(c1.doc, { kind: 'coincident', a: { part: BASE, face: 'n1.side1' }, b: { part: 'p1', face: 'n1.side3' } }),
    e => isRefusal(e, 'MATE_UNMET') && /Conflicts with Concentric 1: they hold Block 42 mm from where this mate puts it/.test(e.message),
  );

  // Also check solveAssembly directly: m1 holds [22, 11, 20], m2 gets the conflict
  const badMates: Mate[] = [
    ...c1.doc.mates!,
    { id: 'm2', kind: 'coincident', a: { part: BASE, face: 'n1.side1' }, b: { part: 'p1', face: 'n1.side3' } },
  ];
  const s = solveAssembly(c1.doc.instances!, badMates, tablesFor(c1.doc));
  assert.deepEqual(s.problems.map(p => p.mate), ['m2']);
  assert.match(s.problems[0].reason, /Conflicts with Concentric 1/);
  assert.deepEqual(s.instances[0].position, [22, 11, 20]);
  assert.deepEqual(s.freedom.p1, { turns: 1, slides: 1 });

  // Editing an earlier mate (m1) so that an existing healthy later mate (m2) conflicts must be refused atomically
  const alignedBlock = addPart(base, { name: 'Plate', doc: rectanglePart(20, 10, 4), position: [100, 0, 0] }).doc;
  const d1 = addMate(alignedBlock, { kind: 'distance', distance: 0, a: { part: BASE, face: 'n1.top' }, b: { part: 'p1', face: 'n1.bottom' } });
  const d2 = addMate(d1.doc, { kind: 'coincident', a: { part: BASE, face: 'n1.top' }, b: { part: 'p1', face: 'n1.bottom' } });
  assert.deepEqual(d2.problems, []);
  const beforeEdit = JSON.stringify(d2.doc);
  assert.throws(
    () => editMate(d2.doc, { id: 'm1', distance: 5 }),
    e => isRefusal(e, 'MATE_UNMET') && /Conflicts with Distance 1: they hold Plate 5 mm from where this mate puts it/.test(e.message),
  );
  assert.equal(JSON.stringify(d2.doc), beforeEdit);

  // Adding a coincident mate that conflicts with an earlier angle mate (45°) must also refuse atomically
  const ang = addMate(alignedBlock, { kind: 'angle', angle: 45, a: { part: BASE, face: 'n1.top' }, b: { part: 'p1', face: 'n1.bottom' } });
  assert.deepEqual(ang.freedom, { turns: 2, slides: 3 });
  assert.throws(
    () => addMate(ang.doc, { kind: 'coincident', a: { part: BASE, face: 'n1.top' }, b: { part: 'p1', face: 'n1.bottom' } }),
    e => isRefusal(e, 'MATE_UNMET') && /0° to 0°/.test(e.message),
  );
});

test('814: chained multi-part coupled assembly, loop contradiction, recovery, and native Save/Open round-trip', async () => {
  const base = twoHolePlate(100, 40, 10, [20, 20], [60, 20], 5);
  const arm = twoHolePlate(60, 20, 5, [10, 10], [50, 10], 5);
  const pin = cylinderPart(5, 25);

  let doc = addPart(base, { name: 'Arm', doc: arm, position: [120, 30, 40], rotation: [0, 0, 75] }).doc;
  doc = addPart(doc, { name: 'Pin', doc: pin, position: [200, -30, 80] }).doc;

  // Couple Arm to Base via 2 parallel concentric + 1 coincident (0 DoF)
  doc = addMate(doc, { kind: 'concentric', a: { part: BASE, face: 'n2.side0' }, b: { part: 'p1', face: 'n2.side0' } }).doc;
  doc = addMate(doc, { kind: 'concentric', a: { part: BASE, face: 'n3.side0' }, b: { part: 'p1', face: 'n3.side0' } }).doc;
  doc = addMate(doc, { kind: 'coincident', a: { part: BASE, face: 'n1.top' }, b: { part: 'p1', face: 'n1.bottom' } }).doc;

  // Couple Pin to Arm's second hole + Arm's top face (1 turn, 0 slides)
  const pinConc = addMate(doc, { kind: 'concentric', a: { part: 'p1', face: 'n3.side0' }, b: { part: 'p2', face: 'n1.side0' } });
  assert.deepEqual(pinConc.freedom, { turns: 1, slides: 1 });
  const pinDist = addMate(pinConc.doc, { kind: 'distance', distance: 2, a: { part: 'p1', face: 'n1.top' }, b: { part: 'p2', face: 'n1.bottom' } });
  assert.deepEqual(pinDist.problems, []);
  assert.deepEqual(pinDist.freedom, { turns: 1, slides: 0 });
  assert.deepEqual(independentDof(pinDist.doc, 'p1'), { turns: 0, slides: 0 });
  assert.deepEqual(independentDof(pinDist.doc, 'p2'), { turns: 1, slides: 0 });
  assertMatesGeometricallySatisfied(pinDist.doc);

  // Pin stands at base hole 2 (60, 20), z = base(10) + arm(5) + gap(2) = 17
  assert.deepEqual(pinDist.doc.instances![0].position, [10, 10, 10]);
  assert.deepEqual(pinDist.doc.instances![1].position, [60, 20, 17]);

  // Native Save/Open round-trip (.bcad container) preserves exact doc, placements, and editability
  const bytes = encodeStudioFile(pinDist.doc);
  const opened = await readStudioFile(bytes);
  assert.ok(!('error' in opened), JSON.stringify(opened));
  assert.deepEqual(opened.doc, pinDist.doc);
  const resolved = solveDoc(opened.doc);
  assert.deepEqual(resolved.problems, []);
  assert.deepEqual(resolved.doc.instances, pinDist.doc.instances);

  // Editable after Open: change Pin distance from 2 mm to 6 mm -> z becomes 21 mm
  const edited = editMate(opened.doc, { id: 'm5', distance: 6 });
  assert.deepEqual(edited.problems, []);
  assert.deepEqual(edited.doc.instances![1].position, [60, 20, 21]);
  assertMatesGeometricallySatisfied(edited.doc);

  // Loop contradiction detection and recovery
  let loopDoc = addPart(rectanglePart(60, 30, 8), { name: 'A', doc: rectanglePart(20, 10, 4), position: [10, 0, 20] }).doc;
  loopDoc = addPart(loopDoc, { name: 'B', doc: rectanglePart(20, 10, 4), position: [40, 0, 30] }).doc;
  const loopMates: Mate[] = [
    { id: 'm1', kind: 'coincident', a: { part: 'p2', face: 'n1.top' }, b: { part: 'p1', face: 'n1.bottom' } },
    { id: 'm2', kind: 'coincident', a: { part: 'p1', face: 'n1.top' }, b: { part: 'p2', face: 'n1.bottom' } },
  ];
  const looped = solveAssembly(loopDoc.instances!, loopMates, tablesFor(loopDoc));
  assert.equal(looped.problems.length, 2);
  assert.ok(looped.problems.every(p => p.reason.startsWith(LOOP_REASON)));
  assert.equal(looped.freedom.p1, undefined);
  assert.equal(looped.freedom.p2, undefined);

  // Recovery by removing one mate in the loop -> remaining mate solves cleanly with exact DOF
  const unlooped = solveAssembly(loopDoc.instances!, [loopMates[0]], tablesFor(loopDoc));
  assert.deepEqual(unlooped.problems, []);
  assert.deepEqual(unlooped.freedom.p1, { turns: 1, slides: 2 });
  assert.deepEqual(unlooped.instances[0].position, [10, 0, 34]);
});

test('814: 3-hole wrong-azimuth, non-parallel orthogonal/skew concentric, and edit-to-recover from saved conflict', () => {
  // 1. Third parallel hole at same distance (40 mm from H1) but wrong azimuth (180° off, 80 mm away): m1+m2 hold, m3 reports exact mm offset
  const base3 = withNode(twoHolePlate(120, 120, 10, [50, 50], [90, 50], 5), { kind: 'hole', parent: { node: 3, side: 'solid' }, center: [50, 90], radius: 5 });
  const arm3 = withNode(twoHolePlate(120, 120, 5, [50, 50], [90, 50], 5), { kind: 'hole', parent: { node: 3, side: 'solid' }, center: [50, 10], radius: 5 });
  let d3 = addPart(base3, { name: 'Plate3', doc: arm3, position: [120, 0, 20], rotation: [0, 0, 35] }).doc;
  d3 = addMate(d3, { kind: 'concentric', a: { part: BASE, face: 'n2.side0' }, b: { part: 'p1', face: 'n2.side0' } }).doc;
  d3 = addMate(d3, { kind: 'concentric', a: { part: BASE, face: 'n3.side0' }, b: { part: 'p1', face: 'n3.side0' } }).doc;
  const bad3Mates: Mate[] = [...d3.mates!, { id: 'm3', kind: 'concentric', a: { part: BASE, face: 'n4.side0' }, b: { part: 'p1', face: 'n4.side0' } }];
  const s3 = solveAssembly(d3.instances!, bad3Mates, tablesFor(d3));
  assert.deepEqual(s3.problems.map(p => p.mate), ['m3']);
  assert.match(s3.problems[0].reason, /Conflicts with Concentric 1 and Concentric 2: they hold Plate3 80 mm from where this mate puts it/);
  assert.deepEqual(s3.freedom.p1, { turns: 0, slides: 1 });

  // 2. Non-parallel orthogonal concentric axes (synthetic face tables): intersecting -> {0t, 0s}, skew -> exact mm conflict
  const baseTbl: FaceTable = {
    hZ: { kind: 'cylinder', point: [20, 20, 0], axis: [0, 0, 1], radius: 4, outer: false },
    hX_hit: { kind: 'cylinder', point: [0, 20, 15], axis: [1, 0, 0], radius: 4, outer: false },
    hX_skew: { kind: 'cylinder', point: [0, 27, 15], axis: [1, 0, 0], radius: 4, outer: false },
  };
  const partTbl: FaceTable = {
    pZ: { kind: 'cylinder', point: [10, 10, 0], axis: [0, 0, 1], radius: 4, outer: true },
    pX: { kind: 'cylinder', point: [0, 10, 5], axis: [1, 0, 0], radius: 4, outer: true },
  };
  const dummy = { id: 'b', name: 'Bracket', doc: emptyDoc(), position: [50, -30, 80] as Vec3, rotation: [0, 0, 0] as Vec3 };
  const tbl = (p: string) => p === BASE ? baseTbl : partTbl;
  const hit = solveAssembly([dummy], [
    { id: 'm1', kind: 'concentric', flip: false, a: { part: BASE, face: 'hZ' }, b: { part: 'b', face: 'pZ' } },
    { id: 'm2', kind: 'concentric', flip: false, a: { part: BASE, face: 'hX_hit' }, b: { part: 'b', face: 'pX' } },
  ], tbl);
  assert.deepEqual(hit.problems, []);
  assert.deepEqual(hit.freedom.b, { turns: 0, slides: 0 });
  assert.deepEqual(hit.instances[0].position, [10, 10, 10]);

  const skew = solveAssembly([dummy], [
    { id: 'm1', kind: 'concentric', flip: false, a: { part: BASE, face: 'hZ' }, b: { part: 'b', face: 'pZ' } },
    { id: 'm2', kind: 'concentric', flip: false, a: { part: BASE, face: 'hX_skew' }, b: { part: 'b', face: 'pX' } },
  ], tbl);
  assert.deepEqual(skew.problems.map(p => p.mate), ['m2']);
  assert.match(skew.problems[0].reason, /Conflicts with Concentric 1: they hold Bracket 7 mm from where this mate puts it/);
  assert.deepEqual(skew.freedom.b, { turns: 1, slides: 1 });

  // 3. Saved contradictory distance mate recovered cleanly via editMate (3 mm -> 0 mm)
  const base = starterDoc();
  const withPlate = addPart(base, { name: 'Plate', doc: rectanglePart(20, 10, 4), position: [100, 0, 0] }).doc;
  const savedConflict: StudioDoc = {
    ...withPlate,
    mates: [
      { id: 'm1', kind: 'coincident', a: { part: BASE, face: 'n1.top' }, b: { part: 'p1', face: 'n1.bottom' } },
      { id: 'm2', kind: 'distance', distance: 3, a: { part: BASE, face: 'n1.top' }, b: { part: 'p1', face: 'n1.bottom' } },
    ],
  };
  assert.equal(solveDoc(savedConflict).problems.length, 1);
  const fixed = editMate(savedConflict, { id: 'm2', distance: 0 });
  assert.deepEqual(fixed.problems, []);
  assert.deepEqual(fixed.freedom, { turns: 1, slides: 2 });
  assert.equal(fixed.doc.instances![0].position[2], 8);
});

test('814: existing Motion/Physics holds (coupled cylindrical and universal mates) remain explicitly refused', () => {
  const base = starterDoc();
  const pin = addPart(base, { name: 'Pin', doc: cylinderPart(4, 20), position: [80, 0, 0] }).doc;
  const cyl = addMate(pin, { kind: 'cylindrical', a: { part: BASE, face: 'n2.side0' }, b: { part: 'p1', face: 'n1.side0' } });
  assert.deepEqual(cyl.freedom, { turns: 1, slides: 1 });
  assert.throws(
    () => addMate(cyl.doc, { kind: 'coincident', a: { part: BASE, face: 'n1.top' }, b: { part: 'p1', face: 'n1.bottom' } }),
    e => isRefusal(e, 'MATE_UNMET') && /unsupported coupled solve/.test(e.message),
  );
  const uni = addMate(pin, { kind: 'universal', a: { part: BASE, face: 'n1.top' }, b: { part: 'p1', face: 'n1.bottom' } });
  assert.deepEqual(uni.freedom, { turns: 2, slides: 0 });
  assert.throws(
    () => addMate(uni.doc, { kind: 'coincident', a: { part: BASE, face: 'n1.top' }, b: { part: 'p1', face: 'n1.bottom' } }),
    e => isRefusal(e, 'MATE_UNMET') && /unsupported coupled solve/.test(e.message),
  );
  // Sanity: evaluateDoc succeeds cleanly on the solved document
  const ev = evaluateDoc(cyl.doc, 0);
  assert.ok(ev.ok);
  void emptyDoc;
});

test('881 & 966: free Concentric 1 followed by incompatible Coincident 2 rejects Coincident 2 citing Concentric 1 (never self-conflict), and built-in library licenses have no internal legal memo', () => {
  const base = starterDoc();
  const bossTbl: FaceTable = {
    hole: { kind: 'cylinder', point: [0, 0, 0], axis: [0, 0, 1], radius: 0.8, outer: false },
    bottomZ: { kind: 'plane', point: [0, 0, 0], normal: [0, 0, -1] },
    topZ: { kind: 'plane', point: [0, 0, 8], normal: [0, 0, 1] },
    gussetWallX: { kind: 'plane', point: [1, 0, 0], normal: [1, 0, 0] },
  };
  const baseTbl: FaceTable = {
    bore: { kind: 'cylinder', point: [32, 16, 0], axis: [0, 0, 1], radius: 4, outer: false },
    topFace: { kind: 'plane', point: [32, 16, 8], normal: [0, 0, 1] },
  };
  const boss = { id: 'p1', name: 'Screw boss M2', doc: emptyDoc(), position: [0, 0, 0] as Vec3, rotation: [0, 0, 0] as Vec3 };
  const tbl = (p: string) => (p === BASE ? baseTbl : bossTbl);

  // 1. Compatible Concentric (flip undefined = free) + Coincident (both upright and flipped) solves with 0 problems
  const okUpright = solveAssembly([boss], [
    { id: 'm1', kind: 'concentric', a: { part: BASE, face: 'bore' }, b: { part: 'p1', face: 'hole' } },
    { id: 'm2', kind: 'coincident', a: { part: BASE, face: 'topFace' }, b: { part: 'p1', face: 'bottomZ' } },
  ], tbl);
  assert.deepEqual(okUpright.problems, []);
  assert.deepEqual(okUpright.instances[0].position, [32, 16, 8]);

  const okFlipped = solveAssembly([boss], [
    { id: 'm1', kind: 'concentric', a: { part: BASE, face: 'bore' }, b: { part: 'p1', face: 'hole' } },
    { id: 'm2', kind: 'coincident', flip: true, a: { part: BASE, face: 'topFace' }, b: { part: 'p1', face: 'bottomZ' } },
  ], tbl);
  assert.deepEqual(okFlipped.problems, []);

  // 2. Incompatible 90° vertical gusset wall after free Concentric 1 MUST reject m2 citing Concentric 1 (never m1 citing Coincident 2!)
  const bad90 = solveAssembly([boss], [
    { id: 'm1', kind: 'concentric', a: { part: BASE, face: 'bore' }, b: { part: 'p1', face: 'hole' } },
    { id: 'm2', kind: 'coincident', a: { part: BASE, face: 'topFace' }, b: { part: 'p1', face: 'gussetWallX' } },
  ], tbl);
  assert.deepEqual(bad90.problems.map(p => p.mate), ['m2']);
  assert.match(bad90.problems[0].reason, /^Conflicts with Concentric 1:/);
  assert.doesNotMatch(bad90.problems[0].reason, /Conflicts with Coincident 2/);
  void base;
});
