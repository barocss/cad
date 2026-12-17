import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SHARED_METRIC_NAMES,
  SHARED_METRIC_REGISTRY,
  evaluateOptimizationConstraint,
  evaluateOptimizationObjective,
  measureSharedMetric,
  type MeasurementContext,
} from '../src/analysis/measurementRegistry';
import { setPcbComponentThermal } from '../src/analysis/pcbThermal';
import { checkRequirement, checkSpec } from '../src/chat/spec';
import { emptyDoc, type StudioDoc } from '../src/doc/types';
import type { Requirement } from '../src/engine/schema/spec';

const noEval = async () => null;

function makeDocWithRequirements(requirements: Requirement[]): StudioDoc {
  return {
    ...emptyDoc(),
    requirements,
  };
}

test('#4444 shared measurement registry exposes all 5 metrics and evaluates requirements via checkSpec', async () => {
  assert.deepEqual(
    [...SHARED_METRIC_NAMES],
    ['fea_safety_factor', 'dfm_score', 'unit_cost', 'max_temp', 'strain_energy'],
  );
  for (const name of SHARED_METRIC_NAMES) {
    assert.ok(SHARED_METRIC_REGISTRY[name].unit);
    assert.ok(SHARED_METRIC_REGISTRY[name].direction === 'minimize' || SHARED_METRIC_REGISTRY[name].direction === 'maximize');
  }

  const req: Requirement = {
    id: 'r_fos',
    source: 'Factor of safety at least 1.5',
    hard: true,
    check: {
      op: '>=',
      query: { fn: 'fea_safety_factor' },
      value: 1.5,
    },
  };
  assert.equal(checkRequirement(req), null, 'fea_safety_factor requirement must pass checkRequirement validation');

  const doc = makeDocWithRequirements([req]);

  // Without a measurement context -> unknown (never silently passes)
  const unknownReport = await checkSpec(doc, [], noEval);
  assert.equal(unknownReport.summary.unknown, 1);
  assert.equal(unknownReport.summary.pass, 0);

  // Passing measurement context
  const passCtx: MeasurementContext = {
    metrics: { fea_safety_factor: 1.8, dfm_score: 88, unit_cost: 12.5, max_temp: 72, strain_energy: 0.42 },
  };
  const passReport = await checkSpec(doc, [], noEval, passCtx);
  assert.equal(passReport.summary.pass, 1);
  assert.equal(passReport.summary.fail, 0);

  // Failing measurement context
  const failCtx: MeasurementContext = {
    metrics: { fea_safety_factor: 1.2 },
  };
  const failReport = await checkSpec(doc, [], noEval, failCtx);
  assert.equal(failReport.summary.fail, 1);
  assert.equal(failReport.summary.hard_failing, 1);
});

test('#4444 optimization constraints and objectives share the exact same measurement registry', async () => {
  const doc = emptyDoc();
  const ctx: MeasurementContext = {
    providers: {
      fea_safety_factor: () => 1.65,
      dfm_score: () => 91,
      unit_cost: (_d, _b, opts) => (opts?.quantity && opts.quantity >= 100 ? 8.2 : 14.0),
      strain_energy: () => 0.35,
    },
  };

  const cPass = await evaluateOptimizationConstraint(
    { metric: 'fea_safety_factor', op: '>=', value: 1.5 },
    doc,
    [],
    ctx,
  );
  assert.equal(cPass.status, 'pass');
  assert.equal(cPass.ok, true);
  assert.equal(cPass.value, 1.65);

  const cFail = await evaluateOptimizationConstraint(
    { metric: 'fea_safety_factor', op: '>=', value: 2.0 },
    doc,
    [],
    ctx,
  );
  assert.equal(cFail.status, 'fail');
  assert.equal(cFail.ok, false);

  const objCost = await evaluateOptimizationObjective(
    { metric: 'unit_cost', quantity: 100 },
    doc,
    [],
    ctx,
  );
  assert.equal(objCost.ok, true);
  if (objCost.ok) {
    assert.equal(objCost.rawValue, 8.2);
    assert.equal(objCost.score, 8.2);
  }

  const objDfm = await evaluateOptimizationObjective({ metric: 'dfm_score' }, doc, [], ctx);
  assert.equal(objDfm.ok, true);
  if (objDfm.ok) {
    assert.equal(objDfm.rawValue, 91);
    assert.equal(objDfm.score, -91, 'maximize objectives negate score so lower is better');
  }
});

test('#4444 max_temp resolves automatically from declared PCB thermal components when no override is given', async () => {
  const pcbDoc = emptyDoc();
  const pcbBase = {
    version: 1 as const,
    fileName: 'board.kicad_pcb',
    sourceDigest: '0'.repeat(64),
    originOffsetMM: [0, 0] as const,
    thicknessMM: 1.6,
    boardBoundsMM: { min: [0, 0, 0] as const, max: [60, 40, 1.6] as const },
    titleBlock: { title: 'Board' },
    textVariables: {},
    drills: { includeVias: false, includeNpThruHoles: true, includeThruHoles: true } as never,
    holes: [],
    layers: [],
    boardSketchNodeIndex: 0,
    boardEndNodeIndex: 1,
    boardBodyKey: 'n1.body',
    components: [
      {
        id: 'u1',
        instanceId: 'i1',
        refdes: 'U1',
        value: 'MCU',
        footprint: 'QFN-48',
        side: 'F.Cu' as const,
        positionMM: [20, 20, 1.6] as const,
        angleDeg: 0,
        heightMM: 1.2,
        sourceKind: 'parametric' as const,
      },
    ],
  };
  const setRes = setPcbComponentThermal(pcbBase, 'U1', {
    powerW: 2.0,
    thetaJaCPerW: 25,
    maxJunctionTempC: 105,
    source: 'datasheet',
  });
  assert.ok(setRes.ok);
  const doc: StudioDoc = { ...pcbDoc, pcb: setRes.pcb };

  const measured = await measureSharedMetric('max_temp', doc, [], { ambientTempC: 30 });
  assert.ok('x' in measured);
  assert.equal(measured.x, 80);
  assert.equal(measured.unit, 'C');
});
