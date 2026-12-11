import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { composeStepPlacement } from '@barocss/cad';
import { emptyDoc, withNode, type PartInstance, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, exportStudioStep } from '../src/engine/evaluate';
import { rotationMatrix } from '../src/engine/placement';
import { eulerOfExact, importStudioStepAssembly } from '../src/engine/stepAssembly';
import { sharing } from '../src/assembly/definitions';

/** Realistic M6 hex bolt (cylindrical shank r=3, h=18 + hex head AF=10, h=4). */
function boltDoc(): StudioDoc {
  const hexRadius = 10 / Math.sqrt(3);
  const hexPoints: [number, number][] = Array.from({ length: 6 }, (_, i) => {
    const a = (i * Math.PI) / 3;
    return [hexRadius * Math.cos(a), hexRadius * Math.sin(a)];
  });
  let d = emptyDoc();
  d = withNode(d, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 3 });
  d = withNode(d, { kind: 'extrude', sketch: 0, height: 18 });
  d = withNode(d, { kind: 'sketch', profile: 'polygon', points: hexPoints, plane: { origin: [0, 0, 18], normal: [0, 0, 1], xAxis: [1, 0, 0] } });
  d = withNode(d, { kind: 'extrude', sketch: 2, height: 4 });
  d = withNode(d, { kind: 'union', left: { node: 1, side: 'solid' }, right: { node: 3, side: 'solid' } });
  return d;
}

/** Two-level assembly with 3 bolt instances sharing 1 single M6_Bolt definition. */
function buildBracketAssemblyDoc(): {
  doc: StudioDoc;
  bolt: StudioDoc;
  placements: {
    boltTop: { position: [number, number, number]; rotation: [number, number, number] };
    sub: { position: [number, number, number]; rotation: [number, number, number] };
    boltLeft: { position: [number, number, number]; rotation: [number, number, number] };
    boltRight: { position: [number, number, number]; rotation: [number, number, number] };
  };
} {
  const bolt = boltDoc();
  const sharedPart = { id: 'M6_Bolt', rev: 'A', source: 'M6 Hex Bolt' };
  const placements = {
    boltTop: { position: [15, 20, 30] as [number, number, number], rotation: [45, 15, 30] as [number, number, number] },
    sub: { position: [50, -10, 5] as [number, number, number], rotation: [25, 0, 90] as [number, number, number] },
    boltLeft: { position: [-12, 8, 0] as [number, number, number], rotation: [0, -60, 0] as [number, number, number] },
    boltRight: { position: [12, -8, 10] as [number, number, number], rotation: [-35, 20, -135] as [number, number, number] },
  };
  const subDoc: StudioDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'bolt_left', name: 'Bolt Left', doc: bolt, ...placements.boltLeft, part: sharedPart },
      { id: 'bolt_right', name: 'Bolt Right', doc: bolt, ...placements.boltRight, part: sharedPart },
    ],
  };
  const doc: StudioDoc = {
    ...emptyDoc(),
    instances: [
      { id: 'bolt_top', name: 'Bolt Top', doc: bolt, ...placements.boltTop, part: sharedPart },
      { id: 'fastener_cluster', name: 'Fastener Cluster', doc: subDoc, ...placements.sub, part: { id: 'Fastener_Sub', rev: 'B', source: 'Fastener Sub-Assembly' } },
    ],
  };
  return { doc, bolt, placements };
}

function placementOfInst(inst: Pick<PartInstance, 'position' | 'rotation'>) {
  const m = rotationMatrix(inst.rotation);
  return {
    matrix: [m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8]] as const,
    offset: [inst.position[0], inst.position[1], inst.position[2]] as const,
  };
}

function assertPlacementClose(
  actual: { matrix: readonly number[]; offset: readonly number[] },
  expected: { matrix: readonly number[]; offset: readonly number[] },
  tol = 1e-9,
  label = '',
) {
  for (let i = 0; i < 9; i++) {
    assert.ok(Math.abs(actual.matrix[i] - expected.matrix[i]) <= tol, `${label} matrix[${i}] diff=${Math.abs(actual.matrix[i] - expected.matrix[i])}`);
  }
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(actual.offset[i] - expected.offset[i]) <= tol, `${label} offset[${i}] diff=${Math.abs(actual.offset[i] - expected.offset[i])}`);
  }
}

test('StudioDoc two-level 3-bolt shared-definition STEP round-trip: export -> independent read -> editable Studio Open -> re-export', () => {
  const { doc, bolt, placements } = buildBracketAssemblyDoc();
  const boltEval = evaluateDoc(bolt, 0);
  assert.equal(boltEval.ok, true);
  const boltVol = boltEval.ok ? boltEval.bodies[0].volume! : 0;
  const exactVol = 162 * Math.PI + 200 * Math.sqrt(3);
  assert.ok(Math.abs(boltVol - exactVol) / exactVol < 1e-12);

  // 1. Export via exportStudioStep without flattening
  const exported = exportStudioStep(doc, { name: 'Bracket_Assembly', timestamp: '2026-12-01T00:00:00' });
  assert.deepEqual(exported.scope, { rootBodies: 0, hiddenRootBodies: 0, placedBodies: 3, occurrences: 2, nativeBodies: 3 });
  assert.equal((exported.text.match(/=MANIFOLD_SOLID_BREP\(/g) ?? []).length, 1, 'only 1 shared bolt MANIFOLD_SOLID_BREP');
  assert.equal((exported.text.match(/=PRODUCT\(/g) ?? []).length, 3, '3 products: root, sub, bolt');
  assert.equal((exported.text.match(/=NEXT_ASSEMBLY_USAGE_OCCURRENCE\(/g) ?? []).length, 4, '4 ordered occurrences');
  assert.doesNotMatch((exported.omitted ?? []).join(' '), /flattened at their placements|hierarchy and shared definitions/);

  // 2. Independent Python stdlib Part 21 verification (no kernel code)
  const expectedTop = placementOfInst(placements.boltTop);
  const expectedSub = placementOfInst(placements.sub);
  const expectedLeft = composeStepPlacement(expectedSub, placementOfInst(placements.boltLeft));
  const expectedRight = composeStepPlacement(expectedSub, placementOfInst(placements.boltRight));

  const checker = resolve(process.cwd(), '../barocss-cad/test/step-assembly-independent-check.py');
  const tmp = mkdtempSync(join(tmpdir(), 'model-step-asm-805-'));
  try {
    const stepFile = join(tmp, 'bracket.step');
    const expectedFile = join(tmp, 'expected.json');
    writeFileSync(stepFile, exported.text, 'utf8');
    writeFileSync(expectedFile, JSON.stringify({
      schema: 'AP214',
      rootId: 'Bracket_Assembly',
      tolerance: 1e-9,
      totalVolume: 3 * boltVol,
      counts: {
        PRODUCT: 3,
        PRODUCT_DEFINITION: 3,
        MANIFOLD_SOLID_BREP: 1,
        NEXT_ASSEMBLY_USAGE_OCCURRENCE: 4,
        CONTEXT_DEPENDENT_SHAPE_REPRESENTATION: 4,
        ITEM_DEFINED_TRANSFORMATION: 4,
      },
      leaves: [
        { path: 'bolt_top', productId: 'M6_Bolt', revision: 'A', matrix: expectedTop.matrix, offset: expectedTop.offset },
        { path: 'fastener_cluster/bolt_left', productId: 'M6_Bolt', revision: 'A', matrix: expectedLeft.matrix, offset: expectedLeft.offset },
        { path: 'fastener_cluster/bolt_right', productId: 'M6_Bolt', revision: 'A', matrix: expectedRight.matrix, offset: expectedRight.offset },
      ],
    }, null, 2), 'utf8');
    const py = spawnSync('python3', ['-I', checker, stepFile, expectedFile], { encoding: 'utf8' });
    assert.equal(py.status, 0, `independent check failed: ${py.stderr}\n${py.stdout}`);
    const report = JSON.parse(py.stdout);
    assert.equal(report.status, 'PASS');
    assert.ok(report.maxMatrixError <= 1e-9);
    assert.ok(report.maxOffsetError <= 1e-9);
    assert.ok(report.volumeRelativeError <= 1e-9);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  // 3. Reimport via importStudioStepAssembly (editable Studio Open)
  const opened = importStudioStepAssembly(exported.text, 'Bracket_Assembly');
  assert.ok(opened !== null);
  assert.equal(opened.schema, 'AP214');
  assert.equal(opened.rootId, 'Bracket_Assembly');
  assert.equal(opened.definitionCount, 3);
  assert.equal(opened.partDefinitionCount, 1);
  assert.equal(opened.occurrenceCount, 4);
  assert.equal(opened.leafOccurrenceCount, 3);
  assert.equal(opened.solidCount, 3);
  assert.ok(Math.abs(opened.volume - 3 * boltVol) / (3 * boltVol) <= 1e-9);

  // Verify 2-level StudioDoc hierarchy, identities, ordered placements, and shared definition
  const rootInsts = opened.doc.instances ?? [];
  assert.deepEqual(rootInsts.map(i => [i.id, i.name]), [
    ['bolt_top', 'Bolt Top'],
    ['fastener_cluster', 'Fastener Cluster'],
  ]);
  const [reBoltTop, reCluster] = rootInsts;
  const subInsts = reCluster.doc.instances ?? [];
  assert.deepEqual(subInsts.map(i => [i.id, i.name]), [
    ['bolt_left', 'Bolt Left'],
    ['bolt_right', 'Bolt Right'],
  ]);
  const [reBoltLeft, reBoltRight] = subInsts;

  // Single shared definition preserved by identity and part metadata
  assert.equal(reBoltTop.doc, reBoltLeft.doc);
  assert.equal(reBoltLeft.doc, reBoltRight.doc);
  assert.deepEqual(reBoltTop.part, { id: 'M6_Bolt', rev: 'A', source: 'M6 Hex Bolt' });
  assert.deepEqual(reBoltLeft.part, { id: 'M6_Bolt', rev: 'A', source: 'M6 Hex Bolt' });
  assert.deepEqual(reBoltRight.part, { id: 'M6_Bolt', rev: 'A', source: 'M6 Hex Bolt' });
  assert.deepEqual(reCluster.part, { id: 'Fastener_Sub', rev: 'B', source: 'Fastener Sub-Assembly' });
  assert.equal(sharing(reCluster.doc, 'M6_Bolt').length, 2);

  // Local and composed world transforms within 1e-9
  const reTopP = placementOfInst(reBoltTop);
  const reSubP = placementOfInst(reCluster);
  const reLeftP = placementOfInst(reBoltLeft);
  const reRightP = placementOfInst(reBoltRight);
  assertPlacementClose(reTopP, expectedTop, 1e-9, 'reopened bolt_top');
  assertPlacementClose(reSubP, expectedSub, 1e-9, 'reopened cluster');
  assertPlacementClose(composeStepPlacement(reSubP, reLeftP), expectedLeft, 1e-9, 'reopened bolt_left world');
  assertPlacementClose(composeStepPlacement(reSubP, reRightP), expectedRight, 1e-9, 'reopened bolt_right world');

  // Evaluate reopened shared bolt definition and verify volume within 1e-9 relative
  const reBoltEval = evaluateDoc(reBoltTop.doc, 0);
  assert.equal(reBoltEval.ok, true);
  if (reBoltEval.ok) {
    assert.equal(reBoltEval.bodies.length, 1);
    assert.ok(Math.abs(reBoltEval.bodies[0].volume! - boltVol) / boltVol <= 1e-9);
  }

  // 4. Re-export the reopened StudioDoc and verify second round-trip keeps 1 shared solid and exact transforms
  const reExported = exportStudioStep(opened.doc, { name: 'Bracket_Assembly', timestamp: '2026-12-01T00:00:00' });
  assert.equal((reExported.text.match(/=MANIFOLD_SOLID_BREP\(/g) ?? []).length, 1);
  assert.equal((reExported.text.match(/=NEXT_ASSEMBLY_USAGE_OCCURRENCE\(/g) ?? []).length, 4);
  const secondOpen = importStudioStepAssembly(reExported.text, 'Bracket_Assembly')!;
  assert.ok(Math.abs(secondOpen.volume - 3 * boltVol) / (3 * boltVol) <= 1e-9);
  const secondTop = secondOpen.doc.instances![0];
  const secondCluster = secondOpen.doc.instances![1];
  assertPlacementClose(placementOfInst(secondTop), expectedTop, 1e-9, 'second round-trip bolt_top');
  assertPlacementClose(
    composeStepPlacement(placementOfInst(secondCluster), placementOfInst(secondCluster.doc.instances![0])),
    expectedLeft,
    1e-9,
    'second round-trip bolt_left',
  );
  assertPlacementClose(
    composeStepPlacement(placementOfInst(secondCluster), placementOfInst(secondCluster.doc.instances![1])),
    expectedRight,
    1e-9,
    'second round-trip bolt_right',
  );

  // 5. Editable mutation on the reopened assembly (move bolt_top + hide/show) works cleanly
  const movedDoc: StudioDoc = {
    ...opened.doc,
    instances: opened.doc.instances!.map(inst => inst.id === 'bolt_top' ? { ...inst, position: [25, 20, 30] } : inst),
  };
  const editedExport = exportStudioStep(movedDoc, { name: 'Bracket_Assembly_Edited', timestamp: '2026-12-01T00:00:00' });
  const editedReopen = importStudioStepAssembly(editedExport.text)!;
  assert.deepEqual(editedReopen.doc.instances![0].position, [25, 20, 30]);
});

test('plain single-part STEP returns null from importStudioStepAssembly; centimetre assembly scales placements and volume', () => {
  const singleStep = exportStudioStep(boltDoc(), { name: 'SingleBolt', timestamp: '2026-12-01T00:00:00' }).text;
  assert.equal(importStudioStepAssembly(singleStep, 'SingleBolt'), null);

  const { doc, bolt } = buildBracketAssemblyDoc();
  const boltVol = evaluateDoc(bolt, 0);
  assert.equal(boltVol.ok, true);
  const baseVol = boltVol.ok ? boltVol.bodies[0].volume! : 0;

  const cmStep = exportStudioStep(doc, { name: 'CmAssembly', timestamp: '2026-12-01T00:00:00' }).text
    .replace('SI_UNIT(.MILLI.,.METRE.)', 'SI_UNIT(.CENTI.,.METRE.)');
  const openedCm = importStudioStepAssembly(cmStep, 'CmAssembly')!;
  assert.ok(openedCm !== null);
  assert.equal(openedCm.unit.to, 10);
  // Offsets scaled x10 and volume scaled x1000
  assert.deepEqual(openedCm.doc.instances![0].position, [150, 200, 300]);
  assert.ok(Math.abs(openedCm.volume - 3 * baseVol * 1000) / (3 * baseVol * 1000) <= 1e-9);
});

test('eulerOfExact recovers arbitrary rotations including ±90° gimbal lock within 1e-12', () => {
  for (const angles of [
    [0, 0, 0],
    [45, 15, 30],
    [-35, 20, -135],
    [12.3456789, -47.9876543, 123.4567891],
    [0, 90, 37.25],
    [0, -90, -112.5],
    [90, 90, 90],
  ] as const) {
    const m = rotationMatrix(angles);
    const recovered = eulerOfExact(m);
    const m2 = rotationMatrix(recovered);
    for (let i = 0; i < 9; i++) {
      assert.ok(Math.abs(m[i] - m2[i]) <= 1e-12, `angles ${angles} entry ${i} diff=${Math.abs(m[i] - m2[i])}`);
    }
  }
});
