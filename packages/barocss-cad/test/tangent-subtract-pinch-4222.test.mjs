import test from 'node:test';
import assert from 'node:assert/strict';
import { Location, part } from '../dist/api/index.js';
import {
  CadPartError,
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  massPropertiesOf,
  outputOf,
  tessellateBrep,
  validateExportMesh,
} from '../dist/index.js';

test('#4222: tangent cylinder subtract pinching box wall refuses with structured GEOMETRY error instead of returning strict-invalid solid', () => {
  assert.throws(
    () => {
      const p = part('tangent-subtract-4222')
        .box({ w: 40, d: 40, h: 10 })
        .subtract(q => q.cylinder({ r: 10, h: 12, x: 10, y: 20, z: -1 }));
      evaluateCadPart(p.doc);
    },
    (err) => {
      assert.equal(err.code, 'GEOMETRY');
      assert.match(err.message, /not a manifold solid|touches itself/i);
      return true;
    },
  );
});

test('#4222: tangent through-hole pinching box wall refuses consistently with GEOMETRY error', () => {
  assert.throws(
    () => {
      const p = part('tangent-hole-4222')
        .box({ w: 40, d: 40, h: 10 })
        .hole(b => b.faces().facing('+z'), { d: 10, x: 5, y: 20 });
      evaluateCadPart(p.doc);
    },
    (err) => {
      assert.equal(err.code, 'GEOMETRY');
      assert.match(err.message, /not a manifold solid|touches itself|invalid solid/i);
      return true;
    },
  );
});

test('#4222 control: micro-clearance (0.001 mm) cylinder subtract succeeds with strict-valid B-rep and exact volume', () => {
  const p = part('clearance-subtract-4222')
    .box({ w: 40, d: 40, h: 10 })
    .subtract(q => q.cylinder({ r: 10, h: 12, x: 10.001, y: 20, z: -1 }));

  const [out] = evaluateCadPart(p.doc).outputs;
  const chk = checkBrep(out.brep, { strict: true });
  assert.equal(chk.valid, true, `expected strict valid, got: ${chk.issues.join('; ')}`);

  const vol = brepMassProperties(out.brep, 1).volume;
  const expected = 40 * 40 * 10 - Math.PI * 10 * 10 * 10;
  assert.ok(Math.abs(vol - expected) < 1e-4, `volume ${vol} != expected ${expected}`);
});

const D = (features) => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });

test('#4618: boundary-touching rotated box difference refuses non-manifold vertical pinch edges while keeping manifold and D204 multi-body cuts valid', () => {
  const makeStudioBoxCutDoc = (tx, ty, rotDeg) =>
    D([
      {
        id: 'sk_a',
        kind: 'sketch',
        plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        profile: 'rectangle',
        min: [0, 0],
        max: [30, 30],
      },
      { id: 'box_a', kind: 'extrude', sketch: 'sk_a', height: 20 },
      {
        id: 'sk_b',
        kind: 'sketch',
        plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        profile: 'rectangle',
        min: [0, 0],
        max: [16, 16],
      },
      { id: 'box_b0', kind: 'extrude', sketch: 'sk_b', height: 24 },
      { id: 'box_b1', kind: 'rotate', target: 'box_b0', axis: 'z', angle: rotDeg, pivot: [0, 0, 0] },
      { id: 'box_b', kind: 'translate', target: 'box_b1', offset: [tx, ty, -2] },
      { id: 'difference1', kind: 'difference', target: 'box_a', tool: 'box_b' },
    ]);

  // 1a. Sub-tolerance micro-rotation (rot = 1e-6 deg, corner offset 2.8e-7 mm) regularizes via 3D analytic Boolean into a strictly valid watertight 2-manifold solid:
  {
    const subTolPart = part('pinch-subtract-subtol')
      .box({ w: 30, d: 30, h: 20 })
      .subtract((q) => q.box({ w: 16, d: 16, h: 24 }).moved(Location.of({ position: [5, 0, -2], rotation: [0, 0, 1e-6] })));
    const subTolBrep = evaluateCadPart(subTolPart.doc).outputs.at(-1).brep;
    assert.equal(checkBrep(subTolBrep, { strict: true }).valid, true);
    const subTolMesh = tessellateBrep(subTolBrep);
    assert.equal(validateExportMesh(subTolMesh.positions, subTolMesh.indices, { format: 'stl' }).ok, true);
  }

  // 1b. Non-manifold boundary-touching rotated corner pinch (rot = 1e-5 .. 15 deg): refuses cleanly with GEOMETRY error via both evaluateCadPart and part().subtract()
  for (const rot of [1e-5, 1e-4, 1e-3, 1e-2, 0.1, 1, 5, 15]) {
    assert.throws(
      () => evaluateCadPart(makeStudioBoxCutDoc(5, 0, rot)),
      (err) => err instanceof CadPartError && err.details.category === 'GEOMETRY' && err.feature === 'difference1',
      `expected structured GEOMETRY refusal at rot=${rot} deg`,
    );
    assert.throws(
      () =>
        part(`pinch-subtract-${rot}`)
          .box({ w: 30, d: 30, h: 20 })
          .subtract((q) => q.box({ w: 16, d: 16, h: 24 }).moved(Location.of({ position: [5, 0, -2], rotation: [0, 0, rot] }))),
      (err) => err.code === 'GEOMETRY',
      `expected part().subtract() GEOMETRY refusal at rot=${rot} deg`,
    );
  }

  // 2. Hybrid curved-hole + sharp polygon corner pinch (90 deg box corner touching circular hole externally at [15, 20]):
  // NOT a G1 tangent crescent, so must also be refused cleanly
  const hybridCornerOnCircleDoc = D([
    {
      id: 'sk_plate',
      kind: 'sketch',
      plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      profile: 'rectangle',
      min: [0, 0],
      max: [40, 40],
    },
    { id: 'plate0', kind: 'extrude', sketch: 'sk_plate', height: 10 },
    {
      id: 'sk_cyl',
      kind: 'sketch',
      plane: { origin: [0, 0, -1], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      profile: 'circle',
      center: [10, 20],
      radius: 5,
    },
    { id: 'cyl', kind: 'extrude', sketch: 'sk_cyl', height: 12 },
    { id: 'plate', kind: 'difference', target: 'plate0', tool: 'cyl' },
    {
      id: 'sk_sq',
      kind: 'sketch',
      plane: { origin: [0, 0, -1], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      profile: 'rectangle',
      min: [0, 0],
      max: [8, 8],
    },
    { id: 'sq0', kind: 'extrude', sketch: 'sk_sq', height: 12 },
    { id: 'sq1', kind: 'rotate', target: 'sq0', axis: 'z', angle: -45, pivot: [0, 0, 0] },
    { id: 'sq', kind: 'translate', target: 'sq1', offset: [15, 20, 0] },
    { id: 'pinch_cut', kind: 'difference', target: 'plate', tool: 'sq' },
  ]);
  assert.throws(
    () => evaluateCadPart(hybridCornerOnCircleDoc),
    (err) => err instanceof CadPartError && err.details.category === 'GEOMETRY' && err.feature === 'pinch_cut',
  );

  // 3. Control cases: rot = 0 (flush cut, 1 body), rot = -15 (cross-boundary cut, 1 body),
  // strictly interior [8, 8, -2] rot = 1e-4 (1 body), and rot = 45 (2 separate upright bodies per D204)
  for (const [label, doc, expectedBodies, expectedVol] of [
    ['rot=0 flush', makeStudioBoxCutDoc(5, 0, 0), 1, (30 * 30 - 16 * 16) * 20],
    ['rot=-15 cross', makeStudioBoxCutDoc(5, 0, -15), 1, null],
    ['interior rot=1e-4', makeStudioBoxCutDoc(8, 8, 1e-4), 1, (30 * 30 - 16 * 16) * 20],
    ['rot=45 two lumps (D204)', makeStudioBoxCutDoc(5, 0, 45), 2, null],
  ]) {
    const out = outputOf(evaluateCadPart(doc), 'difference1');
    assert.equal(out.bodyCount, expectedBodies, label);
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true, label);
    if (expectedBodies === 1) {
      const mesh = tessellateBrep(out.brep);
      assert.equal(validateExportMesh(mesh.positions, mesh.indices, { format: 'stl' }).ok, true, `${label} STL gate`);
    }
    if (expectedVol !== null) {
      const vol = massPropertiesOf(out).volume;
      assert.ok(Math.abs(vol - expectedVol) < 1e-5, `${label}: got ${vol}, expected ${expectedVol}`);
    }
  }
});
