import test from 'node:test';
import assert from 'node:assert/strict';
import { importStepAssembly, exportStepAssembly, writeDxf } from '../dist/io/index.js';
import { evaluateCadPart, transformBrep, booleanAnalytic, checkBrep, coTessellateBrepWatertight, diagnoseMesh } from '../dist/index.js';
import { part } from '../dist/api/index.js';

const ID_PLACEMENT = { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, 0] };

test('#4523 importStepAssembly handles 12,000-level acyclic NAUO chain without stack overflow', () => {
  const N = 12000;
  const lines = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('chain'),'2;1');",
    "FILE_NAME('chain.step','2026-01-01T00:00:00',(''),(''),'','','');",
    "FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));",
    'ENDSEC;',
    'DATA;',
  ];
  for (let i = 0; i <= N; i++) {
    lines.push(`#${i + 1}=PRODUCT_DEFINITION('p${i}','p${i}',$,$);`);
  }
  for (let i = 0; i < N; i++) {
    lines.push(`#${N + 2 + i}=NEXT_ASSEMBLY_USAGE_OCCURRENCE('u${i}','u${i}','',#${i + 1},#${i + 2},$);`);
  }
  lines.push('ENDSEC;', 'END-ISO-10303-21;');

  assert.throws(
    () => importStepAssembly(lines.join('\n')),
    (err) => err && err.name === 'BrepError' && err.code === 'INPUT' && /no solid/i.test(err.message),
  );
});

test('#4523 importStepAssembly detects deep cyclic NAUO graph with typed refusal', () => {
  const N = 5000;
  const lines = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('cycle'),'2;1');",
    "FILE_NAME('cycle.step','2026-01-01T00:00:00',(''),(''),'','','');",
    "FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));",
    'ENDSEC;',
    'DATA;',
  ];
  for (let i = 0; i <= N; i++) {
    lines.push(`#${i + 1}=PRODUCT_DEFINITION('p${i}','p${i}',$,$);`);
  }
  for (let i = 0; i < N; i++) {
    lines.push(`#${N + 2 + i}=NEXT_ASSEMBLY_USAGE_OCCURRENCE('u${i}','u${i}','',#${i + 1},#${i + 2},$);`);
  }
  lines.push(`#${2 * N + 2}=NEXT_ASSEMBLY_USAGE_OCCURRENCE('uc','uc','',#${N + 1},#2,$);`);
  lines.push('ENDSEC;', 'END-ISO-10303-21;');

  assert.throws(
    () => importStepAssembly(lines.join('\n')),
    /cyclic assembly occurrence graph/i,
  );
});

test('#4523 exportStepAssembly handles 12,000-level acyclic definition chain without stack overflow', () => {
  const N = 12000;
  const leafBox = evaluateCadPart(part().box({ w: 10, d: 10, h: 10 }).doc).outputs[0].brep;
  const definitions = [];
  for (let i = 0; i < N; i++) {
    definitions.push({
      id: `D${i}`,
      name: `D${i}`,
      breps: [],
      occurrences: [{ id: `o${i}`, name: `o${i}`, definitionId: `D${i + 1}`, placement: ID_PLACEMENT }],
    });
  }
  definitions.push({
    id: `D${N}`,
    name: `D${N}`,
    breps: [leafBox],
    occurrences: [],
  });

  const stepText = exportStepAssembly({ rootId: 'D0', definitions });
  assert.ok(stepText.includes('ISO-10303-21;'));
  assert.ok(stepText.includes('END-ISO-10303-21;'));

  const reimported = importStepAssembly(stepText);
  assert.equal(reimported.definitions.length, N + 1);
});

test('#4523 writeDxf handles 12,000-level DxfBlock chain and 22-level binary DAG without stack overflow', () => {
  const N = 12000;
  const blocks = Array.from({ length: N }, (_, i) => ({
    name: `B${i}`,
    entities: [{ type: 'insert', block: `B${i + 1}`, at: [0, 0] }],
  }));
  blocks.push({ name: `B${N}`, entities: [{ type: 'line', a: [0, 0], b: [1, 0] }] });

  const out1 = writeDxf({ units: 'mm', blocks, entities: [] });
  assert.ok(out1.text.includes('EOF'));

  const out2 = writeDxf({
    units: 'mm',
    blocks,
    entities: [{ type: 'insert', block: 'B0', at: [5, 7] }],
  });
  assert.deepEqual(out2.report.extents, { min: [5, 7], max: [6, 7] });

  // 22-level binary DAG (4M virtual leaves) computes extents cleanly without hang/OOM
  const dagBlocks = [{ name: 'G0', entities: [{ type: 'line', a: [0, 0], b: [2, 3] }] }];
  for (let i = 1; i <= 22; i++) {
    dagBlocks.push({
      name: `G${i}`,
      entities: [
        { type: 'insert', block: `G${i - 1}`, at: [0, 0] },
        { type: 'insert', block: `G${i - 1}`, at: [1, 0] },
      ],
    });
  }
  const outDag = writeDxf({
    units: 'mm',
    blocks: dagBlocks,
    entities: [{ type: 'insert', block: 'G22', at: [0, 0] }],
  });
  assert.ok(outDag.report.extents !== null);
  assert.equal(outDag.report.extents.min[0], 0);
  assert.equal(outDag.report.extents.max[0], 24);
  assert.equal(outDag.report.extents.max[1], 3);
});

test('#4471 micro-rotated (0.001..0.05 deg) transverse box-box Booleans stay strictly valid and watertight', () => {
  const [a] = evaluateCadPart(part().box({ w: 20, d: 20, h: 20 }).doc).outputs;
  for (const deg of [0.001, 0.01, 0.05]) {
    const degTag = String(deg).replace('.', '_');
    const rad = (deg * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);

    // Transverse (center-pivoted) micro-rotation: all 3 Boolean ops are manifold solids
    const bCenter = transformBrep(a.brep, {
      matrix: [c, -s, 0, s, c, 0, 0, 0, 1],
      offset: [20 - 10 * c + 10 * s, 10 - 10 * s - 10 * c, 0],
    });
    for (const op of ['union', 'intersection', 'difference']) {
      const res = booleanAnalytic(a.brep, bCenter, op, { id: `c_${degTag}_${op}` });
      const chk = checkBrep(res, { strict: true });
      assert.equal(chk.valid, true, `center ${deg} ${op}: ${chk.issues.join('; ')}`);
      const wt = coTessellateBrepWatertight(res);
      assert.equal(wt.verification.isWatertight, true, `center ${deg} ${op} watertight`);
      assert.equal(wt.verification.nonManifoldEdgeCount, 0, `center ${deg} ${op} nm=0`);
      const diag = diagnoseMesh(wt.mesh.positions, wt.mesh.indices);
      assert.equal(diag.closed, true, `center ${deg} ${op} diag.closed`);
    }

    // Corner-pivoted micro-rotation: union & intersection are manifold solids; difference kisses along (10,0,z)
    // and must be refused cleanly as non-manifold rather than silently returning nm=1 / closed=false.
    const bCorner = transformBrep(a.brep, {
      matrix: [c, -s, 0, s, c, 0, 0, 0, 1],
      offset: [10, 0, 0],
    });
    for (const op of ['union', 'intersection']) {
      const res = booleanAnalytic(a.brep, bCorner, op, { id: `k_${degTag}_${op}` });
      const chk = checkBrep(res, { strict: true });
      assert.equal(chk.valid, true, `corner ${deg} ${op}: ${chk.issues.join('; ')}`);
      const wt = coTessellateBrepWatertight(res);
      assert.equal(wt.verification.isWatertight, true, `corner ${deg} ${op} watertight`);
      assert.equal(wt.verification.nonManifoldEdgeCount, 0, `corner ${deg} ${op} nm=0`);
      const diag = diagnoseMesh(wt.mesh.positions, wt.mesh.indices);
      assert.equal(diag.closed, true, `corner ${deg} ${op} diag.closed`);
    }
    assert.throws(
      () => booleanAnalytic(a.brep, bCorner, 'difference', { id: `k_${degTag}_diff` }),
      (err) => err && err.code === 'TOPOLOGY' && /not a manifold solid/i.test(err.message),
      `corner ${deg} difference must refuse non-manifold edge-on-face self-touch`,
    );
  }
});
