import assert from 'node:assert/strict';
import test from 'node:test';
import {
  booleanAnalytic,
  booleanTolerant,
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  importStep,
  outputOf,
  subdPreviewMesh,
  transformBrep,
} from '../dist/index.js';
import {
  createBoxBrep,
  createCylinderBrep,
  Location,
  part,
  Plane,
  sketch,
} from '../dist/api/index.js';

const CUBE_CAGE = {
  positions: [
    0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0,
    0, 0, 10, 10, 0, 10, 10, 10, 10, 0, 10, 10,
  ],
  faces: [
    [0, 3, 2, 1], [4, 5, 6, 7],
    [0, 1, 5, 4], [2, 3, 7, 6],
    [1, 2, 6, 5], [3, 0, 4, 7],
  ],
};

test('#4303 subdPreviewMesh rejects negative, NaN, Infinity, non-integer, and excessive levels', () => {
  for (const bad of [-1, NaN, Infinity, -Infinity, 1.5, 5, 6]) {
    assert.throws(() => subdPreviewMesh(CUBE_CAGE, bad), /INVALID_INPUT|levels/);
  }
  const ok0 = subdPreviewMesh(CUBE_CAGE, 0);
  assert.ok(ok0.indices.length > 0);
  const ok2 = subdPreviewMesh(CUBE_CAGE, 2);
  assert.ok(ok2.indices.length > ok0.indices.length);
});

test('#4298 importStep rejects deeply nested parentheses with structured BrepError instead of RangeError', () => {
  const malicious =
    'ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n#1=A(' +
    '('.repeat(5000) + '1' + ')'.repeat(5000) +
    ');\nENDSEC;\nEND-ISO-10303-21;';
  assert.throws(
    () => importStep(malicious),
    err => !(err instanceof RangeError) && /nesting depth|STEP/i.test(String(err)),
  );
});

test('#4281 createBoxBrep and createCylinderBrep reject sliver dimensions (<= 1e-7 mm) and non-finite origins', () => {
  assert.throws(() => createBoxBrep(10, 10, 1e-7), /VALUE|>= 0\.000001|1e-6/);
  assert.throws(() => createBoxBrep(10, 10, 1e-9), /VALUE|>= 0\.000001|1e-6/);
  assert.throws(() => createCylinderBrep(10, 1e-7), /VALUE|>= 0\.000001|1e-6/);
  assert.throws(() => createCylinderBrep(10, 1e-9), /VALUE|>= 0\.000001|1e-6/);
  assert.throws(() => createBoxBrep(10, 10, 10, { origin: [NaN, 0, 0] }), /finite/);
  assert.throws(() => createCylinderBrep(5, 10, { center: [0, Infinity, 0] }), /finite/);

  const box = createBoxBrep(10, 10, 10);
  assert.equal(checkBrep(box, { strict: true }).valid, true);
  const cyl = createCylinderBrep(5, 10);
  assert.equal(checkBrep(cyl, { strict: true }).valid, true);
});

test('#4289 disjoint intersection is consistent across booleanAnalytic & booleanTolerant and checkBrep strict rejects empty B-rep', () => {
  const b1 = createBoxBrep(10, 10, 10);
  const b2 = transformBrep(b1, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [50, 0, 0] });

  const ra = booleanAnalytic(b1, b2, 'intersection');
  assert.equal(ra.faces.length, 0);
  assert.equal(checkBrep(ra, { strict: true }).valid, false, 'empty B-rep must not pass checkBrep strict');

  const rt = booleanTolerant(b1, b2, 'intersection');
  assert.equal(rt.brep.faces.length, 0);
  assert.equal(rt.volumeMM3, 0);
});

test('#4278 revolve rejects ultra-thin sliver angles (deg <= 1e-7) and accepts valid angles (>= 1e-5)', () => {
  for (const deg of [1e-9, 1e-7]) {
    assert.throws(
      () => evaluateCadPart(part('t').revolve(sketch(Plane.XY).rectangle({ w: 10, d: 8, x: 5 }), { deg }).doc),
      /revolve angle|PARAMETER/,
    );
  }
  const ok = part('t').revolve(sketch(Plane.XY).rectangle({ w: 10, d: 8, x: 5 }), { deg: 1e-5 });
  const [o] = evaluateCadPart(ok.doc).outputs;
  assert.equal(checkBrep(o.brep, { strict: true }).valid, true);
});

test('#4295 shell rejects ultra-thin sliver thickness (t <= 1e-7 mm) and accepts valid thickness', () => {
  for (const t of [1e-9, 1e-8, 1e-7]) {
    assert.throws(
      () => evaluateCadPart(part('t').box({ w: 20, d: 20, h: 20 }).shell(b => b.faces().facing('+z'), { t }).doc),
      /shell thickness|PARAMETER/,
    );
  }
  const ok = part('t').box({ w: 20, d: 20, h: 20 }).shell(b => b.faces().facing('+z'), { t: 1 });
  const [o] = evaluateCadPart(ok.doc).outputs;
  assert.equal(checkBrep(o.brep, { strict: true }).valid, true);
});

test('#4304 shell refuses bore-offset tangent self-touch (t=1.5) instead of returning invalid solid', () => {
  assert.throws(
    () =>
      evaluateCadPart(
        part('c')
          .box({ w: 20, d: 18, h: 12 })
          .subtract(s => s.cylinder({ r: 3, h: 20, x: 6, y: 9, z: -4 }))
          .shell(b => b.faces().facing('+z'), { t: 1.5 }).doc,
      ),
    /self-touches|non-manifold|GEOMETRY/,
  );

  // Non-tangent thicknesses remain strict valid
  const pOk = part('c')
    .box({ w: 20, d: 18, h: 12 })
    .subtract(s => s.cylinder({ r: 3, h: 20, x: 6, y: 9, z: -4 }))
    .shell(b => b.faces().facing('+z'), { t: 1.49 });
  const [o] = evaluateCadPart(pOk.doc).outputs;
  assert.equal(checkBrep(o.brep, { strict: true }).valid, true);
});

test('#4305 through-hole exactly tangent to outer wall is refused cleanly instead of returning strict-invalid solid', () => {
  for (const depth of [20, undefined]) {
    const doc = {
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] },
        { id: 'b', kind: 'extrude', sketch: 'sk', height: 20 },
        { id: 'h', kind: 'hole', target: 'b', face: 'b.top', center: [5, 20], radius: 5, ...(depth !== undefined ? { depth } : {}) },
      ],
    };
    assert.throws(() => evaluateCadPart(doc), /invalid solid|self-touches|loops cross|GEOMETRY/);
  }
});

test('#4282 pattern + tangent cylinder mirror refuses non-manifold self-touch instead of returning invalid solid', () => {
  assert.throws(
    () =>
      evaluateCadPart(
        part('t')
          .cylinder({ r: 7.63, h: 14.67, x: 14.02, y: 7.63 })
          .union(s => s.cylinder({ r: 4.23, h: 9.63, x: 6.18, y: 3.83, z: 12.37 }))
          .linearPattern({ axis: 'x', spacing: 21, count: 2 })
          .mirror({ plane: 'xz', keep: true }).doc,
      ),
    /non-manifold|self-touches|GEOMETRY/,
  );
});

test('#4310 & #4302 identical sphere self-intersect/self-union and near-tangent/near-coincident sphere-sphere booleans are position-invariant and strict valid', () => {
  const sph = (r, x, y, z) => q =>
    q.revolve(sketch().moveTo([0, -r]).arcTo([0, r], { center: [0, 0] }).close(), { axis: 'y' })
      .moved(Location.of({ position: [x, y, z] }));
  const expectedVol = (4 / 3) * Math.PI * 10 ** 3;

  // All previously failing positions from #4310 must return exact volume & strict valid for both intersect and union
  for (const [x, y, z] of [
    [19.8, 11.2, 12.1],
    [19.8, 0, 12.1],
    [0, 5.2, 12.1],
    [0, 0, 0],
    [3.7, 17.9, 6.4],
  ]) {
    for (const op of ['intersect', 'union']) {
      const p = sph(10, x, y, z)(part('s'))[op](sph(10, x, y, z));
      const snap = evaluateCadPart(p.doc);
      assert.equal(snap.outputs.length, 1, `${op} at (${x},${y},${z}) must produce 1 output`);
      const brep = snap.outputs[0].brep;
      assert.equal(checkBrep(brep, { strict: true }).valid, true, `${op} at (${x},${y},${z}) must be strict valid`);
      const vol = brepMassProperties(brep, 1).volume;
      assert.ok(Math.abs(vol - expectedVol) < 1e-2, `${op} at (${x},${y},${z}) vol=${vol} expected=${expectedVol}`);
    }
  }

  // #4302: near-coincident (d=0.05) and near-tangent (d=19.95) sphere-sphere intersection
  for (const dx of [0.05, 5, 19.95]) {
    const p = sph(10, 0, 0, 0)(part('s')).intersect(sph(10, dx, 0, 0));
    const snap = evaluateCadPart(p.doc);
    assert.equal(snap.outputs.length, 1, `sphere intersect dx=${dx} must produce 1 output`);
    assert.equal(checkBrep(snap.outputs[0].brep, { strict: true }).valid, true, `sphere intersect dx=${dx} must be strict valid`);
  }
});

test('#4309 long perforated plate subtract chain stays O(N) in lineage & memory and produces strict valid B-rep', () => {
  let p = part('soak').box({ w: 120, d: 90, h: 20 });
  const count = 120;
  for (let i = 0; i < count; i++) {
    p = p.subtract(s =>
      s.cylinder({
        r: 1.6,
        h: 30,
        x: 4 + (i % 28) * 4.1,
        y: 4 + (Math.floor(i / 28) % 20) * 4.1,
        z: -5,
      }),
    );
  }
  const snap = evaluateCadPart(p.doc);
  assert.equal(snap.outputs.length, 1);
  const out = snap.outputs[0];
  assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
  assert.equal(out.brep.faces.length, 6 + count * 2);
  // Previously 60 holes already produced 15,900 lineage entries (O(N^2)); compacted must stay O(N).
  assert.ok(
    (out.brep.lineage?.entries?.length ?? 0) < count * 25,
    `Expected O(N) compacted lineage entries, got ${out.brep.lineage?.entries?.length}`,
  );
});
