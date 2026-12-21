import test from 'node:test';
import assert from 'node:assert/strict';
import * as cad from '../dist/index.js';
import * as api from '../dist/api/index.js';
import * as asm from '../dist/assembly/index.js';

test('Wave 10 (#4942): multi-body and nonManifold split booleans do not false-trip untouched self-touch', () => {
  const b1 = api.createBoxBrep(10, 10, 10);
  const b2 = cad.transformBrep(api.createBoxBrep(10, 10, 10), {
    matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    offset: [10, 10, 0],
  });
  const splitUnion = cad.booleanAnalytic(b1, b2, 'union', { nonManifold: 'split' });
  assert.equal(splitUnion.bodies.length, 2);
  assert.equal(cad.checkBrep(splitUnion, { strict: true }).valid, true);
});

test('Wave 10 (#4942): checkBrep cache invalidates when FacetPatch typed arrays mutate in-place', () => {
  const positions = new Float64Array([
    0, 0, 0,
    10, 0, 0,
    0, 10, 0,
    0, 0, 10,
  ]);
  const indices = new Uint32Array([
    0, 2, 1,
    0, 1, 3,
    1, 2, 3,
    0, 3, 2,
  ]);
  const meshOut = cad.evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [{ id: 'm', kind: 'mesh', positions: Array.from(positions), indices: Array.from(indices), representation: 'facets' }],
  }).outputs[0].brep;
  assert.equal(cad.checkBrep(meshOut).valid, true);
  // Flip triangle 0 winding in-place on the underlying facet surface indices
  const surf = meshOut.faces[0].surface;
  assert.equal(surf.kind, 'facets');
  const tmp = surf.indices[1];
  surf.indices[1] = surf.indices[2];
  surf.indices[2] = tmp;
  const afterFlip = cad.checkBrep(meshOut);
  assert.equal(afterFlip.valid, false);
});

test('Wave 10 (#4942): 1e-6 rad micro-tilt box union, 1um cylinder lens intersection, and disjoint booleanTolerant intersection', () => {
  const boxA = api.createBoxBrep(20, 20, 10);
  const theta = 1e-6;
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  const boxB = cad.transformBrep(api.createBoxBrep(20, 20, 10), {
    matrix: [c, -s, 0, s, c, 0, 0, 0, 1],
    offset: [10, 0, 0],
  });
  const uAB = cad.booleanAnalytic(boxA, boxB, 'union');
  const uBA = cad.booleanAnalytic(boxB, boxA, 'union');
  assert.equal(cad.checkBrep(uAB, { strict: true }).valid, true);
  assert.equal(cad.checkBrep(uBA, { strict: true }).valid, true);
  const vAB = cad.brepMassProperties(uAB, 1).volume;
  const vBA = cad.brepMassProperties(uBA, 1).volume;
  assert.ok(Math.abs(vAB - vBA) < 1e-3, `expected commutative union volume: ${vAB} vs ${vBA}`);

  // 1 um grazing cylinder overlap intersection (#30866)
  const cylA = api.createCylinderBrep(10, 20);
  const cylB = cad.transformBrep(api.createCylinderBrep(10, 20), {
    matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    offset: [20 - 1e-3, 0, 0],
  });
  const lens = cad.booleanAnalytic(cylA, cylB, 'intersection');
  assert.equal(lens.bodies.length, 1);
  assert.equal(cad.checkBrep(lens, { strict: true }).valid, true);
  assert.ok(cad.brepMassProperties(lens, 1).volume > 0);

  // Disjoint booleanTolerant intersection returns valid 0-volume empty result (#4289)
  const farBox = cad.transformBrep(api.createBoxBrep(10, 10, 10), {
    matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    offset: [100, 0, 0],
  });
  const emptyTol = cad.booleanTolerant(boxA, farBox, 'intersection');
  assert.equal(emptyTol.brep.faces.length, 0);
  assert.equal(emptyTol.volumeMM3, 0);
});

test('Wave 10 (#4942): draft on unknown face reports exact REFERENCE failure instead of non-planar refusal', () => {
  assert.throws(
    () =>
      cad.evaluateCadPart({
        format: 'barocss-cad-part',
        version: 1,
        units: 'mm',
        parameters: {},
        features: [
          { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
          { id: 'e', kind: 'extrude', sketch: 's', height: 10 },
          {
            id: 'd',
            kind: 'draft',
            target: 'e',
            faces: ['e.nope'],
            angle: 5,
          },
        ],
      }),
    (err) => err.message.includes('no face e.nope on the target'),
  );
});

test('Wave 10 (#4942 / ASM-01): all 16 canonical UnifiedMateKinds solve natively and round-trip 100% losslessly', () => {
  const baseBox = api.createBoxBrep(20, 20, 10);
  const partBox = api.createBoxBrep(12, 12, 12);

  // Verify exact DOF and zero-loss sourceKind/kind identity across individual canonical mates:
  const dofCases = [
    {
      kind: 'coincident',
      expectedDof: 3,
      spec: {
        id: 'm_coincident',
        kind: 'coincident',
        targetA: { part: 'root', origin: [0, 0, 10], axis: [0, 0, 1], xAxis: [1, 0, 0] },
        targetB: { part: 'p1', origin: [0, 0, 0], axis: [0, 0, -1], xAxis: [1, 0, 0] },
      },
    },
    {
      kind: 'concentric',
      expectedDof: 2,
      spec: {
        id: 'm_concentric',
        kind: 'concentric',
        targetA: { part: 'root', origin: [5, 5, 10], axis: [0, 0, 1], xAxis: [1, 0, 0] },
        targetB: { part: 'p1', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
      },
    },
    {
      kind: 'distance',
      expectedDof: 3,
      spec: {
        id: 'm_distance',
        kind: 'distance',
        targetA: { part: 'root', origin: [0, 0, 10], axis: [0, 0, 1], xAxis: [1, 0, 0] },
        targetB: { part: 'p1', origin: [0, 0, 0], axis: [0, 0, -1], xAxis: [1, 0, 0] },
        distanceMm: 15,
      },
    },
    {
      kind: 'angle',
      expectedDof: 5,
      spec: {
        id: 'm_angle',
        kind: 'angle',
        targetA: { part: 'root', origin: [0, 0, 10], axis: [0, 0, 1], xAxis: [1, 0, 0] },
        targetB: { part: 'p1', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
        angleDeg: 35,
      },
    },
    {
      kind: 'tangent',
      expectedDof: 4, // Cylinder resting tangent on plane -> 4 DOFs (2 slide + 1 yaw + 1 spin)
      spec: {
        id: 'm_tangent',
        kind: 'tangent',
        targetA: { part: 'root', origin: [0, 0, 10], axis: [0, 0, 1], xAxis: [1, 0, 0] },
        targetB: { part: 'p1', origin: [0, 0, 0], axis: [1, 0, 0], xAxis: [0, 1, 0] },
        radiusBMm: 8,
      },
    },
    {
      kind: 'lock',
      expectedDof: 0,
      spec: {
        id: 'm_lock',
        kind: 'lock',
        targetA: { part: 'root', origin: [0, 0, 10], axis: [0, 0, 1], xAxis: [1, 0, 0] },
        targetB: { part: 'p1', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
        preserveCurrentRelativePose: true,
      },
    },
    {
      kind: 'cam',
      expectedDof: 5,
      spec: {
        id: 'm_cam',
        kind: 'cam',
        targetA: { part: 'root', origin: [0, 0, 10], axis: [0, 0, 1], xAxis: [1, 0, 0] },
        targetB: { part: 'p1', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
        profile: { kind: 'harmonic', liftMm: 12, riseDeg: 180, returnDeg: 180 },
        angleDeg: 90,
      },
    },
    {
      kind: 'fastened',
      expectedDof: 0,
      spec: {
        id: 'm_fastened',
        kind: 'fastened',
        targetA: { part: 'root', origin: [0, 0, 10], axis: [0, 0, 1], xAxis: [1, 0, 0] },
        targetB: { part: 'p1', origin: [0, 0, 0], axis: [0, 0, -1], xAxis: [1, 0, 0] },
      },
    },
    {
      kind: 'ball',
      expectedDof: 3, // Spherical ball-and-socket: 3 rotational DOFs
      spec: {
        id: 'm_ball',
        kind: 'ball',
        targetA: { part: 'root', origin: [10, 10, 10], axis: [0, 0, 1], xAxis: [1, 0, 0] },
        targetB: { part: 'p1', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
      },
    },
    {
      kind: 'universal',
      expectedDof: 2, // Hooke/Cardan joint: 2 rotational DOFs (pitch + yaw; twist coupled)
      spec: {
        id: 'm_universal',
        kind: 'universal',
        targetA: { part: 'root', origin: [10, 10, 10], axis: [0, 0, 1], xAxis: [1, 0, 0] },
        targetB: { part: 'p1', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
      },
    },
    {
      kind: 'cylindrical',
      expectedDof: 2, // Coaxial slide + spin: 2 DOFs
      spec: {
        id: 'm_cylindrical',
        kind: 'cylindrical',
        targetA: { part: 'root', origin: [5, 5, 10], axis: [0, 0, 1], xAxis: [1, 0, 0] },
        targetB: { part: 'p1', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
      },
    },
    {
      kind: 'path',
      expectedDof: 1,
      spec: {
        id: 'm_path',
        kind: 'path',
        pathTarget: { part: 'root', origin: [0, 0, 10], axis: [0, 0, 1], xAxis: [1, 0, 0] },
        followerTarget: { part: 'p1', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
        waypoints: [
          [0, 0, 10],
          [30, 0, 10],
          [30, 20, 10],
        ],
      },
    },
    {
      kind: 'slot',
      expectedDof: 1,
      spec: {
        id: 'm_slot',
        kind: 'slot',
        slotTarget: { part: 'root', origin: [0, 0, 10], axis: [0, 0, 1], xAxis: [1, 0, 0] },
        followerTarget: { part: 'p1', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
        slotLengthMm: 24,
      },
    },
    {
      kind: 'gear',
      expectedDof: 3, // Direct parallel gear axes + pitch center distance (r1+r2) -> 3 DOFs
      spec: {
        id: 'm_gear',
        kind: 'gear',
        targetA: { part: 'root', origin: [0, 0, 10], axis: [0, 0, 1], xAxis: [1, 0, 0] },
        targetB: { part: 'p1', origin: [0, 0, 10], axis: [0, 0, 1], xAxis: [1, 0, 0] },
        driverRadiusMm: 10,
        drivenRadiusMm: 20,
        ratio: 0.5,
      },
    },
    {
      kind: 'rack-pinion',
      expectedDof: 4, // Direct pinion axis perpendicular to rack travel + pitch offset -> 4 DOFs
      spec: {
        id: 'm_rack',
        kind: 'rack-pinion',
        targetA: { part: 'root', origin: [0, 0, 25], axis: [0, 1, 0], xAxis: [1, 0, 0] },
        targetB: { part: 'p1', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
        pitchRadiusMm: 15,
      },
    },
    {
      kind: 'screw',
      expectedDof: 1,
      spec: {
        id: 'm_screw',
        kind: 'screw',
        targetA: { part: 'root', origin: [0, 0, 10], axis: [0, 0, 1], xAxis: [1, 0, 0] },
        targetB: { part: 'p1', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
        pitchMm: 2,
      },
    },
  ];

  assert.equal(dofCases.length, 16);
  const seenKinds = new Set();

  for (const tc of dofCases) {
    seenKinds.add(tc.kind);
    const a = asm
      .createAssembly(`test_${tc.kind}`)
      .addPart('root', baseBox, { fixed: true })
      .addPart('p1', partBox, {
        fixed: false,
        transform: { position: [7, -4, 22], rotationDeg: [12, -8, 25] },
      })
      .addMate(tc.spec);

    const solved = asm.solveUnifiedAssembly(a);
    assert.equal(solved.ok, true, `${tc.kind} failed to converge: status=${solved.status}`);
    assert.ok(solved.residualMm < 1e-5, `${tc.kind} residualMm=${solved.residualMm}`);
    assert.ok(solved.residualRad < 1e-5, `${tc.kind} residualRad=${solved.residualRad}`);
    assert.equal(solved.dof, tc.expectedDof, `${tc.kind} expected DOF=${tc.expectedDof}, got ${solved.dof}`);
    assert.equal(solved.graph.mates.length, 1);
    const edge = solved.graph.mates[0];
    assert.equal(edge.kind, tc.kind, `${tc.kind} unified edge.kind`);
    assert.equal(edge.sourceKind, tc.kind, `${tc.kind} unified edge.sourceKind`);
    assert.equal(asm.fromUnifiedMateKind(edge), tc.kind, `${tc.kind} lossless round-trip`);
    assert.equal(edge.partA, 'base', `${tc.kind} normalized grounded baseId`);
    assert.equal(edge.partB, 'p1', `${tc.kind} moving partId`);
  }

  assert.deepEqual([...seenKinds].sort(), [...asm.UNIFIED_MATE_KINDS].sort());
});
