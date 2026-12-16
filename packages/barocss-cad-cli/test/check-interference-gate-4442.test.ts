import test from 'node:test';
import assert from 'node:assert/strict';
import { rectanglePart, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { checkDocument } from '../src/index.ts';

function overlappingAssemblyDoc(): StudioDoc {
  return {
    ...rectanglePart(20, 20, 20),
    instances: [
      {
        id: 'p1',
        name: 'BlockA',
        doc: rectanglePart(20, 20, 20),
        position: [10, 0, 0],
        rotation: [0, 0, 0],
      },
    ],
  };
}

function clearAssemblyDoc(): StudioDoc {
  return {
    ...rectanglePart(20, 20, 20),
    instances: [
      {
        id: 'p1',
        name: 'BlockB',
        doc: rectanglePart(20, 20, 20),
        position: [40, 0, 0],
        rotation: [0, 0, 0],
      },
    ],
  };
}

test('#4442: overlapping assembly instances fail check gate with interference pairs, volume, and refusal', async () => {
  const report = await checkDocument(overlappingAssemblyDoc());
  assert.equal(report.ok, false);
  assert.equal(report.exitCode, 1);
  assert.equal(report.assembly.present, true);
  assert.equal(report.assembly.ok, false);
  assert.ok(report.assembly.interferences.length >= 1, 'expected at least 1 interference pair');
  assert.ok(report.assembly.interferences[0].overlapMm3 > 1000, 'expected ~4000 mm³ overlap volume');
  assert.ok(report.refusals.some(r => r.code === 'ASSEMBLY_INTERFERENCE'));
  const asmEvidence = report.evidence.checks.find(c => c.id === 'assembly');
  assert.equal(asmEvidence?.status, 'FAIL');

  // Explicit opt-in policy allows interference without failing the gate while still reporting it
  const allowed = await checkDocument(overlappingAssemblyDoc(), undefined, { allowInterference: true });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.exitCode, 0);
  assert.equal(allowed.assembly.ok, true);
  assert.ok(allowed.assembly.interferences.length >= 1);
});

test('#4442: forced interference probe error surfaces as NOT_RUN and fails under strict mode', async () => {
  const throwingProbe = async () => {
    throw new Error('simulated interference probe failure');
  };
  const nonStrict = await checkDocument(clearAssemblyDoc(), undefined, {
    strict: false,
    interferenceProbe: throwingProbe,
  });
  assert.equal(nonStrict.assembly.interferenceProbeError, 'simulated interference probe failure');
  const nsEvidence = nonStrict.evidence.checks.find(c => c.id === 'assembly');
  assert.equal(nsEvidence?.status, 'NOT_RUN');

  const strictRep = await checkDocument(clearAssemblyDoc(), undefined, {
    strict: true,
    interferenceProbe: throwingProbe,
  });
  assert.equal(strictRep.ok, false);
  assert.equal(strictRep.exitCode, 1);
  const sEvidence = strictRep.evidence.checks.find(c => c.id === 'assembly');
  assert.equal(sEvidence?.status, 'NOT_RUN');
});

test('#4442: non-overlapping assembly continues to PASS cleanly', async () => {
  const report = await checkDocument(clearAssemblyDoc(), undefined, { strict: true });
  assert.equal(report.ok, true);
  assert.equal(report.exitCode, 0);
  assert.equal(report.assembly.ok, true);
  assert.deepEqual(report.assembly.interferences, []);
  const asmEvidence = report.evidence.checks.find(c => c.id === 'assembly');
  assert.equal(asmEvidence?.status, 'PASS');
});
