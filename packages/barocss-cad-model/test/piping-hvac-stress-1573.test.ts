import test from 'node:test';
import assert from 'node:assert/strict';
import { checkAssemblyInterference, checkBrep } from '@barocss/cad';
import {
  PIPING_SKID_PRESETS,
  buildPipingSkidStudioDoc,
  runPipingHvacStressSuite,
} from '../src/app/pipingHvacStress';
import { evaluateDoc, evaluateDocAsync } from '../src/engine/evaluate';

test('#1573 Piping & HVAC: 22-branch plant skid, 100% fitting alignment, 0 clashes, <0.1mm spool BOM err & 3D B-Rep skid', () => {
  const report = runPipingHvacStressSuite();
  assert.equal(report.qualified, true, report.summary);
  assert.ok(report.branchCount >= 20);
  assert.equal(report.fittingAlignmentPct, 100);
  assert.equal(report.collisionCount, 0);
  assert.ok(report.maxCutLengthErrorMM < 0.1);
  assert.equal(report.negativeControlsPassed, report.negativeControlsTotal);

  const doc = buildPipingSkidStudioDoc(PIPING_SKID_PRESETS[0]);
  const evalRes = evaluateDoc(doc);
  assert.ok(evalRes.bodies.length >= 10, `bodies=${evalRes.bodies.length}`);
});

test('#4902 / #4942 Piping & HVAC skid: all 52 B-Reps strict-valid, smoothDisplay evaluateDocAsync fast, and checkAssemblyInterference broadphase pruned', async () => {
  for (const preset of PIPING_SKID_PRESETS) {
    const doc = buildPipingSkidStudioDoc(preset);
    assert.equal(doc.nodes.length, 52);
    for (let i = 0; i < doc.nodes.length; i++) {
      const node = doc.nodes[i] as { name: string; brep: Parameters<typeof checkBrep>[0] };
      const chk = checkBrep(node.brep, { strict: true });
      assert.equal(chk.valid, true, `${preset.id}[${i}] ${node.name}: ${chk.issues.join('; ')}`);
    }
    const tEval = performance.now();
    const res = await evaluateDocAsync(doc, 1, 8, true, undefined, { smoothDisplay: true });
    const evalMs = performance.now() - tEval;
    assert.equal(res.ok, true);
    assert.equal(res.bodies.length, 52);
    assert.ok(evalMs < 5000, `${preset.id} evaluateDocAsync smoothDisplay took ${evalMs.toFixed(1)}ms`);

    if (preset.id === 'plant-skid-22') {
      const insts = doc.nodes.map((n, i) => ({
        id: `${(n as { name: string }).name}_${i}`,
        brep: (n as { brep: Parameters<typeof checkBrep>[0] }).brep,
      }));
      const tInt = performance.now();
      const rep = checkAssemblyInterference(insts, { exactCurvedBoolean: true });
      const intMs = performance.now() - tInt;
      assert.equal(rep.pairs.length, 1326);
      assert.equal(rep.interferingPairCount, 34);
      assert.equal(rep.minClearanceMm, 0);
      assert.ok(intMs < 2000, `plant-skid-22 checkAssemblyInterference took ${intMs.toFixed(1)}ms`);
    }
  }
});
