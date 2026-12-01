import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  evaluateCadPart,
  exportStep,
  exportStepAssembly,
  importStep,
  importStepAssembly,
  isStepAssembly,
  composeStepPlacement,
  STEP_IDENTITY_PLACEMENT,
  stepValidationProperties,
  checkBrep,
  brepMassProperties,
  transformBrep,
  BrepError,
} from '../dist/index.js';

const DEG = Math.PI / 180;

function rotX(deg) {
  const c = Math.cos(deg * DEG), s = Math.sin(deg * DEG);
  return [1, 0, 0, 0, c, -s, 0, s, c];
}
function rotY(deg) {
  const c = Math.cos(deg * DEG), s = Math.sin(deg * DEG);
  return [c, 0, s, 0, 1, 0, -s, 0, c];
}
function rotZ(deg) {
  const c = Math.cos(deg * DEG), s = Math.sin(deg * DEG);
  return [c, -s, 0, s, c, 0, 0, 0, 1];
}
function mul3(a, b) {
  const r = new Array(9).fill(0);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) r[3 * i + j] += a[3 * i + k] * b[3 * k + j];
  return r;
}
function eulerMatrix(rx, ry, rz) {
  return mul3(rotZ(rz), mul3(rotY(ry), rotX(rx)));
}

/** Realistic M6 hex-head bolt: hexagonal head (AF 10 mm, height 4 mm) unioned with cylindrical shank (r 3 mm, length 18 mm). */
function buildBoltBrep() {
  const hexRadius = 10 / Math.sqrt(3);
  const hexPoints = Array.from({ length: 6 }, (_, i) => {
    const a = (i * Math.PI) / 3;
    return [hexRadius * Math.cos(a), hexRadius * Math.sin(a)];
  });
  const part = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'shank_sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 3 },
      { id: 'shank', kind: 'extrude', sketch: 'shank_sk', height: 18 },
      { id: 'head_sk', kind: 'sketch', profile: 'polygon', points: hexPoints, plane: { origin: [0, 0, 18], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
      { id: 'head', kind: 'extrude', sketch: 'head_sk', height: 4 },
      { id: 'bolt', kind: 'union', target: 'shank', tool: 'head' },
    ],
  });
  return part.outputs[0].brep;
}

/** Two-level assembly with three bolt occurrences sharing one single M6_Bolt definition. */
function buildTwoLevelThreeBoltAssembly(boltBrep, schema) {
  const pBoltTop = { matrix: eulerMatrix(45, 15, 30), offset: [15, 20, 30] };
  const pSub = { matrix: eulerMatrix(25, 0, 90), offset: [50, -10, 5] };
  const pBoltLeft = { matrix: eulerMatrix(0, -60, 0), offset: [-12, 8, 0] };
  const pBoltRight = { matrix: eulerMatrix(-35, 20, -135), offset: [12, -8, 10] };

  const assembly = {
    ...(schema ? { schema } : {}),
    rootId: 'Bracket_Assembly',
    definitions: [
      {
        id: 'Bracket_Assembly',
        name: 'Bracket Assembly',
        revision: 'R1',
        breps: [],
        occurrences: [
          { id: 'bolt_top', name: 'Bolt Top', definitionId: 'M6_Bolt', placement: pBoltTop, referenceDesignator: 'B1' },
          { id: 'fastener_cluster', name: 'Fastener Cluster', definitionId: 'Fastener_Sub', placement: pSub },
        ],
      },
      {
        id: 'Fastener_Sub',
        name: 'Fastener Sub-Assembly',
        revision: 'B',
        breps: [],
        occurrences: [
          { id: 'bolt_left', name: 'Bolt Left', definitionId: 'M6_Bolt', placement: pBoltLeft, referenceDesignator: 'B2' },
          { id: 'bolt_right', name: 'Bolt Right', definitionId: 'M6_Bolt', placement: pBoltRight, referenceDesignator: 'B3' },
        ],
      },
      {
        id: 'M6_Bolt',
        name: 'M6 Hex Bolt',
        revision: 'A',
        breps: [boltBrep],
        occurrences: [],
      },
    ],
  };

  const expectedWorld = [
    { path: 'bolt_top', productId: 'M6_Bolt', revision: 'A', placement: pBoltTop },
    { path: 'fastener_cluster/bolt_left', productId: 'M6_Bolt', revision: 'A', placement: composeStepPlacement(pSub, pBoltLeft) },
    { path: 'fastener_cluster/bolt_right', productId: 'M6_Bolt', revision: 'A', placement: composeStepPlacement(pSub, pBoltRight) },
  ];
  return { assembly, expectedWorld, local: { pBoltTop, pSub, pBoltLeft, pBoltRight } };
}

function assertPlacementClose(actual, expected, tol = 1e-9, label = '') {
  for (let i = 0; i < 9; i++) {
    assert.ok(
      Math.abs(actual.matrix[i] - expected.matrix[i]) <= tol,
      `${label} matrix[${i}]: actual=${actual.matrix[i]} expected=${expected.matrix[i]} diff=${Math.abs(actual.matrix[i] - expected.matrix[i])}`,
    );
  }
  for (let i = 0; i < 3; i++) {
    assert.ok(
      Math.abs(actual.offset[i] - expected.offset[i]) <= tol,
      `${label} offset[${i}]: actual=${actual.offset[i]} expected=${expected.offset[i]} diff=${Math.abs(actual.offset[i] - expected.offset[i])}`,
    );
  }
}

test('two-level, three-bolt shared-definition STEP assembly round-trips through independent Part 21 reader and reimport (AP214 & AP242)', () => {
  const boltBrep = buildBoltBrep();
  const boltVolume = brepMassProperties(boltBrep, 1).volume;
  // Exact analytic bolt volume: pi * 3^2 * 18 + (3 * sqrt(3) / 2) * (10 / sqrt(3))^2 * 4 = 162*pi + 200*sqrt(3)
  const exactAnalyticVolume = 162 * Math.PI + 200 * Math.sqrt(3);
  assert.ok(Math.abs(boltVolume - exactAnalyticVolume) / exactAnalyticVolume < 1e-12, `bolt volume ${boltVolume} vs ${exactAnalyticVolume}`);

  const checker = join(import.meta.dirname, 'step-assembly-independent-check.py');
  const tmp = mkdtempSync(join(tmpdir(), 'step-asm-805-'));
  try {
    for (const schema of ['AP214', 'AP242']) {
      const { assembly, expectedWorld, local } = buildTwoLevelThreeBoltAssembly(boltBrep, schema);
      const stepText = exportStepAssembly(assembly, {
        name: 'Bracket Assembly',
        schema,
        timestamp: '2026-12-01T00:00:00',
      });

      assert.equal(isStepAssembly(stepText), true);
      // Verify no flattening: 1 shared MANIFOLD_SOLID_BREP, 3 PRODUCTs, 4 NAUOs, 4 CDSRs, 4 IDTs.
      assert.equal((stepText.match(/=MANIFOLD_SOLID_BREP\(/g) ?? []).length, 1, `${schema}: single shared bolt solid`);
      assert.equal((stepText.match(/=PRODUCT\(/g) ?? []).length, 3, `${schema}: 3 products`);
      assert.equal((stepText.match(/=NEXT_ASSEMBLY_USAGE_OCCURRENCE\(/g) ?? []).length, 4, `${schema}: 4 NAUOs`);
      assert.equal((stepText.match(/=CONTEXT_DEPENDENT_SHAPE_REPRESENTATION\(/g) ?? []).length, 4, `${schema}: 4 CDSRs`);
      assert.equal((stepText.match(/=ITEM_DEFINED_TRANSFORMATION\(/g) ?? []).length, 4, `${schema}: 4 IDTs`);

      // Stage 2: Independent Part 21 reader (Python stdlib only, zero kernel code)
      const stepFile = join(tmp, `bracket-${schema}.step`);
      const expectedFile = join(tmp, `expected-${schema}.json`);
      writeFileSync(stepFile, stepText, 'utf8');
      writeFileSync(expectedFile, JSON.stringify({
        schema,
        rootId: 'Bracket_Assembly',
        tolerance: 1e-9,
        totalVolume: 3 * boltVolume,
        counts: {
          PRODUCT: 3,
          PRODUCT_DEFINITION: 3,
          MANIFOLD_SOLID_BREP: 1,
          NEXT_ASSEMBLY_USAGE_OCCURRENCE: 4,
          CONTEXT_DEPENDENT_SHAPE_REPRESENTATION: 4,
          ITEM_DEFINED_TRANSFORMATION: 4,
        },
        leaves: expectedWorld.map(w => ({
          path: w.path,
          productId: w.productId,
          revision: w.revision,
          matrix: w.placement.matrix,
          offset: w.placement.offset,
        })),
      }, null, 2), 'utf8');

      const py = spawnSync('python3', ['-I', checker, stepFile, expectedFile], { encoding: 'utf8' });
      assert.equal(py.status, 0, `${schema} independent checker failed: ${py.stderr}\n${py.stdout}`);
      const independent = JSON.parse(py.stdout);
      assert.equal(independent.status, 'PASS');
      assert.deepEqual(independent.leafOrder, ['bolt_top', 'fastener_cluster/bolt_left', 'fastener_cluster/bolt_right']);
      assert.deepEqual(independent.sharedProductIds, ['M6_Bolt']);
      assert.ok(independent.maxMatrixError <= 1e-9, `${schema} matrix err ${independent.maxMatrixError}`);
      assert.ok(independent.maxOffsetError <= 1e-9, `${schema} offset err ${independent.maxOffsetError}`);
      assert.ok(independent.volumeRelativeError <= 1e-9, `${schema} volume rel err ${independent.volumeRelativeError}`);

      // Stage 3: Reimport via importStepAssembly without flattening
      const back = importStepAssembly(stepText);
      assert.equal(back.schema, schema);
      assert.equal(back.rootId, 'Bracket_Assembly');
      assert.equal(back.definitions.length, 3);

      const byId = new Map(back.definitions.map(d => [d.id, d]));
      const root = byId.get('Bracket_Assembly');
      const sub = byId.get('Fastener_Sub');
      const bolt = byId.get('M6_Bolt');
      assert.ok(root && sub && bolt);

      // Product identities & revisions
      assert.equal(root.name, 'Bracket Assembly');
      assert.equal(root.revision, 'R1');
      assert.equal(sub.name, 'Fastener Sub-Assembly');
      assert.equal(sub.revision, 'B');
      assert.equal(bolt.name, 'M6 Hex Bolt');
      assert.equal(bolt.revision, 'A');

      // Single shared solid definition (only M6_Bolt has own geometry)
      assert.equal(root.breps.length, 0);
      assert.equal(sub.breps.length, 0);
      assert.equal(bolt.breps.length, 1);
      assert.equal(checkBrep(bolt.breps[0]).valid, true);

      // Ordered occurrences & occurrence identities
      assert.deepEqual(root.occurrences.map(o => [o.id, o.name, o.definitionId, o.referenceDesignator]), [
        ['bolt_top', 'Bolt Top', 'M6_Bolt', 'B1'],
        ['fastener_cluster', 'Fastener Cluster', 'Fastener_Sub', undefined],
      ]);
      assert.deepEqual(sub.occurrences.map(o => [o.id, o.name, o.definitionId, o.referenceDesignator]), [
        ['bolt_left', 'Bolt Left', 'M6_Bolt', 'B2'],
        ['bolt_right', 'Bolt Right', 'M6_Bolt', 'B3'],
      ]);

      // Local placements within 1e-9
      assertPlacementClose(root.occurrences[0].placement, local.pBoltTop, 1e-9, `${schema} bolt_top local`);
      assertPlacementClose(root.occurrences[1].placement, local.pSub, 1e-9, `${schema} fastener_cluster local`);
      assertPlacementClose(sub.occurrences[0].placement, local.pBoltLeft, 1e-9, `${schema} bolt_left local`);
      assertPlacementClose(sub.occurrences[1].placement, local.pBoltRight, 1e-9, `${schema} bolt_right local`);

      // Composed world placements & per-instance placed solid volume within 1e-9 relative
      const reimportedLeaves = [];
      const walk = (defId, world, path) => {
        const def = byId.get(defId);
        if (!def.occurrences.length) {
          reimportedLeaves.push({ path: path.join('/'), def, world });
          return;
        }
        for (const occ of def.occurrences) {
          walk(occ.definitionId, composeStepPlacement(world, occ.placement), [...path, occ.id]);
        }
      };
      walk(back.rootId, STEP_IDENTITY_PLACEMENT, []);
      assert.equal(reimportedLeaves.length, 3);
      let totalPlacedVol = 0;
      for (let i = 0; i < 3; i++) {
        assert.equal(reimportedLeaves[i].path, expectedWorld[i].path);
        assert.equal(reimportedLeaves[i].def, bolt, 'all 3 bolt leaves share the exact same M6_Bolt definition object');
        assertPlacementClose(reimportedLeaves[i].world, expectedWorld[i].placement, 1e-9, `${schema} world ${expectedWorld[i].path}`);
        const placedBrep = transformBrep(reimportedLeaves[i].def.breps[0], {
          matrix: reimportedLeaves[i].world.matrix,
          offset: reimportedLeaves[i].world.offset,
        });
        assert.equal(checkBrep(placedBrep).valid, true);
        const placedVol = brepMassProperties(placedBrep, 1).volume;
        const relErr = Math.abs(placedVol - boltVolume) / boltVolume;
        assert.ok(relErr <= 1e-9, `${schema} ${expectedWorld[i].path} volume relErr=${relErr}`);
        totalPlacedVol += placedVol;
      }
      assert.ok(Math.abs(totalPlacedVol - 3 * boltVolume) / (3 * boltVolume) <= 1e-9);

      // CAx-IF validation properties match total assembly volume
      const gvp = stepValidationProperties(stepText);
      assert.ok(gvp.volume !== undefined);
      assert.ok(Math.abs(gvp.volume - 3 * boltVolume) / (3 * boltVolume) <= 1e-9);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('hybrid assembly (root own solid + nested shared bolts) preserves hierarchy and flat importStep places all solids', () => {
  const boltBrep = buildBoltBrep();
  const plateBrep = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 40] },
      { id: 'e', kind: 'extrude', sketch: 's', height: 6 },
    ],
  }).outputs[0].brep;

  const { assembly } = buildTwoLevelThreeBoltAssembly(boltBrep, 'AP214');
  const hybrid = {
    ...assembly,
    definitions: assembly.definitions.map(d => d.id === 'Bracket_Assembly' ? { ...d, breps: [plateBrep] } : d),
  };
  const stepText = exportStepAssembly(hybrid, { name: 'Hybrid Bracket', timestamp: '2026-12-01T00:00:00' });
  assert.equal((stepText.match(/=MANIFOLD_SOLID_BREP\(/g) ?? []).length, 2, '1 plate + 1 shared bolt');

  const back = importStepAssembly(stepText);
  const byId = new Map(back.definitions.map(d => [d.id, d]));
  assert.equal(byId.get('Bracket_Assembly').breps.length, 1);
  assert.equal(byId.get('M6_Bolt').breps.length, 1);

  const flat = importStep(stepText);
  assert.equal(flat.bodies.length, 4, 'flat importStep expands 1 plate + 3 placed bolts');
  const expectedTotal = brepMassProperties(plateBrep, 1).volume + 3 * brepMassProperties(boltBrep, 1).volume;
  const flatVol = brepMassProperties(flat, 1).volume;
  assert.ok(Math.abs(flatVol - expectedTotal) / expectedTotal <= 1e-9, `flat volume ${flatVol} vs ${expectedTotal}`);
});

test('importStepAssembly handles reversed REPRESENTATION_RELATIONSHIP order and MAPPED_ITEM / REPRESENTATION_MAP', () => {
  const boltBrep = buildBoltBrep();
  const boltVol = brepMassProperties(boltBrep, 1).volume;
  const { assembly, local } = buildTwoLevelThreeBoltAssembly(boltBrep, 'AP214');
  const stepText = exportStepAssembly(assembly, { name: 'Bracket Assembly', timestamp: '2026-12-01T00:00:00' });

  // Swap (rep1, rep2) and (item1, item2) in REPRESENTATION_RELATIONSHIP and ITEM_DEFINED_TRANSFORMATION
  // to simulate CAD exporters that write (parentRep, childRep) instead of (childRep, parentRep).
  const swapped = stepText
    .replace(/REPRESENTATION_RELATIONSHIP\('','',(#\d+),(#\d+)\)/g, "REPRESENTATION_RELATIONSHIP('','',$2,$1)")
    .replace(/ITEM_DEFINED_TRANSFORMATION\(([^,]+),'',(#\d+),(#\d+)\)/g, "ITEM_DEFINED_TRANSFORMATION($1,'',$3,$2)");

  const back = importStepAssembly(swapped);
  const byId = new Map(back.definitions.map(d => [d.id, d]));
  assertPlacementClose(byId.get('Bracket_Assembly').occurrences[0].placement, local.pBoltTop, 1e-9, 'reversed bolt_top');
  assertPlacementClose(byId.get('Bracket_Assembly').occurrences[1].placement, local.pSub, 1e-9, 'reversed sub');
  assertPlacementClose(byId.get('Fastener_Sub').occurrences[0].placement, local.pBoltLeft, 1e-9, 'reversed bolt_left');
  assertPlacementClose(byId.get('Fastener_Sub').occurrences[1].placement, local.pBoltRight, 1e-9, 'reversed bolt_right');

  // Minimal MAPPED_ITEM / REPRESENTATION_MAP fixture reusing one shared box definition twice.
  const boxBrep = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [4, 4] },
      { id: 'e', kind: 'extrude', sketch: 's', height: 4 },
    ],
  }).outputs[0].brep;
  const singleStep = exportStep(boxBrep, { name: 'Cube', validationProperties: false, timestamp: '2026-12-01T00:00:00' });
  const advMatch = /#(\d+)=ADVANCED_BREP_SHAPE_REPRESENTATION\([^;]+,#(\d+)\),#(\d+)\);/.exec(singleStep);
  assert.ok(advMatch);
  const [, advId, originId, ctxId] = advMatch;
  const maxId = Math.max(...[...singleStep.matchAll(/^#(\d+)=/gm)].map(m => Number(m[1])));
  const id = k => `#${maxId + k}`;
  const mappedExtra = [
    `${id(1)}=PRODUCT('MappedRoot','MappedRoot','',(#3));`,
    `${id(2)}=PRODUCT_DEFINITION_FORMATION('','',${id(1)});`,
    `${id(3)}=PRODUCT_DEFINITION('design','',${id(2)},#7);`,
    `${id(4)}=PRODUCT_DEFINITION_SHAPE('','',${id(3)});`,
    `${id(5)}=REPRESENTATION_MAP(#${originId},#${advId});`,
    `${id(6)}=CARTESIAN_POINT('',(10.,0.,0.));`,
    `${id(7)}=CARTESIAN_POINT('',(25.,5.,-3.));`,
    `${id(8)}=DIRECTION('',(0.,0.,1.));`,
    `${id(9)}=DIRECTION('',(1.,0.,0.));`,
    `${id(10)}=DIRECTION('',(0.,1.,0.));`,
    `${id(11)}=AXIS2_PLACEMENT_3D('p1',${id(6)},${id(8)},${id(9)});`,
    `${id(12)}=AXIS2_PLACEMENT_3D('p2',${id(7)},${id(8)},${id(10)});`,
    `${id(13)}=MAPPED_ITEM('cube_a',${id(5)},${id(11)});`,
    `${id(14)}=MAPPED_ITEM('cube_b',${id(5)},${id(12)});`,
    `${id(15)}=SHAPE_REPRESENTATION('MappedRoot',(${id(13)},${id(14)}),#${ctxId});`,
    `${id(16)}=SHAPE_DEFINITION_REPRESENTATION(${id(4)},${id(15)});`,
  ].join('\n');
  const mappedStep = singleStep.replace('\nENDSEC;\nEND-ISO-10303-21;', `\n${mappedExtra}\nENDSEC;\nEND-ISO-10303-21;`);
  assert.equal(isStepAssembly(mappedStep), true);
  const mappedBack = importStepAssembly(mappedStep);
  assert.equal(mappedBack.rootId, 'MappedRoot');
  const mappedRoot = mappedBack.definitions.find(d => d.id === 'MappedRoot');
  assert.equal(mappedRoot.occurrences.length, 2);
  assert.equal(mappedRoot.occurrences[0].definitionId, 'Cube');
  assert.equal(mappedRoot.occurrences[1].definitionId, 'Cube');
  assertPlacementClose(mappedRoot.occurrences[0].placement, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [10, 0, 0] }, 1e-9, 'mapped cube_a');
  assertPlacementClose(mappedRoot.occurrences[1].placement, { matrix: [0, -1, 0, 1, 0, 0, 0, 0, 1], offset: [25, 5, -3] }, 1e-9, 'mapped cube_b');
  assert.ok(Math.abs(brepMassProperties(importStep(mappedStep), 1).volume - 128) <= 1e-9);
  assert.ok(boltVol > 0);
});

test('negative controls: cycles, non-orthonormal placements, missing definitions, and plain single-part detection', () => {
  const boltBrep = buildBoltBrep();
  const plainStep = exportStep(boltBrep, { name: 'SingleBolt', timestamp: '2026-12-01T00:00:00' });
  assert.equal(isStepAssembly(plainStep), false);
  const singleAsAsm = importStepAssembly(plainStep);
  assert.equal(singleAsAsm.definitions.length, 1);
  assert.equal(singleAsAsm.rootId, 'SingleBolt');
  assert.equal(singleAsAsm.definitions[0].occurrences.length, 0);

  // Cyclic export refused
  assert.throws(() => exportStepAssembly({
    rootId: 'A',
    definitions: [
      { id: 'A', name: 'A', breps: [boltBrep], occurrences: [{ id: 'o1', name: 'o1', definitionId: 'B', placement: STEP_IDENTITY_PLACEMENT }] },
      { id: 'B', name: 'B', breps: [], occurrences: [{ id: 'o2', name: 'o2', definitionId: 'A', placement: STEP_IDENTITY_PLACEMENT }] },
    ],
  }), e => e instanceof BrepError && /cyclic/.test(e.message));

  // Reflection (det = -1) refused
  assert.throws(() => exportStepAssembly({
    rootId: 'Root',
    definitions: [
      { id: 'Root', name: 'Root', breps: [], occurrences: [{ id: 'bad', name: 'bad', definitionId: 'Bolt', placement: { matrix: [-1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, 0] } }] },
      { id: 'Bolt', name: 'Bolt', breps: [boltBrep], occurrences: [] },
    ],
  }), e => e instanceof BrepError && /right-handed orthonormal/.test(e.message));

  // Missing definition refused
  assert.throws(() => exportStepAssembly({
    rootId: 'Root',
    definitions: [
      { id: 'Root', name: 'Root', breps: [], occurrences: [{ id: 'bad', name: 'bad', definitionId: 'Ghost', placement: STEP_IDENTITY_PLACEMENT }] },
    ],
  }), e => e instanceof BrepError && /unknown definition/.test(e.message));
});
