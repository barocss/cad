import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import {
  DEFAULT_BOOLEAN_STRATEGIES,
  getBooleanStrategies,
  registerBooleanStrategy,
  unregisterBooleanStrategy,
} from '../dist/brep/boolean-strategies.js';
import {
  BooleanToleranceFactors,
  CadNumericPolicy,
  booleanTolerancesFromBase,
  booleanTolerancesMM,
  linearToleranceMM,
} from '../dist/numeric-policy.js';
import { booleanAnalytic, brepFromPrismatic, prismaticFromProfile } from '../dist/index.js';

test('boolean-strategies exposes default extracted recognizers and supports pluggable registration', () => {
  const ids = DEFAULT_BOOLEAN_STRATEGIES.map(s => s.id);
  for (const expected of [
    'exact-coincident-gear',
    'half-ring-intersection',
    'half-rectangular-duct-intersection',
    'racetrack-access',
    'open-rmf-end-cut',
    'straight-sweep-end-cut',
    'quarter-sweep-radial-cut',
    'finite-ruled-rolling-tool',
  ]) {
    assert.ok(ids.includes(expected), `missing default strategy: ${expected}`);
  }

  const boxA = brepFromPrismatic(prismaticFromProfile({
    outer: [[0, 0], [10, 0], [10, 10], [0, 10]].map(start => ({ kind: 'line', start })),
    height: 10,
    tag: 'a',
  }), { id: 'a' });
  const boxB = brepFromPrismatic(prismaticFromProfile({
    outer: [[5, 0], [15, 0], [15, 10], [5, 10]].map(start => ({ kind: 'line', start })),
    height: 10,
    tag: 'b',
  }), { id: 'b' });

  let preCalls = 0;
  let postCalls = 0;
  const customId = 'test-custom-observer-strategy';
  try {
    registerBooleanStrategy({
      id: customId,
      preBoolean: () => { preCalls++; return null; },
      postBoolean: () => { postCalls++; return null; },
    });
    assert.ok(getBooleanStrategies().some(s => s.id === customId));
    const res = booleanAnalytic(boxA, boxB, 'union', { id: 'u' });
    assert.equal(res.bodies.length, 1);
    assert.equal(preCalls, 1);
    assert.equal(postCalls, 1);
  } finally {
    assert.equal(unregisterBooleanStrategy(customId), true);
    assert.equal(unregisterBooleanStrategy(customId), false);
  }
});

test('analytic-boolean.ts has zero direct imports from feature/racetrack recognizer modules', () => {
  const source = readFileSync(resolve(import.meta.dirname, '../src/brep/analytic-boolean.ts'), 'utf8');
  const forbidden = [
    'racetrack-access-bindings',
    'open-rmf-end-cut-bindings',
    'straight-sweep-end-cut-bindings',
    'quarter-sweep-radial-cut-bindings',
    'exact-coincident-gear',
    'exact-ring-intersect',
    'exact-rectangular-duct-intersect',
    'finite-ruled-contact',
    'fitted-stock-volume-proof',
  ];
  for (const mod of forbidden) {
    assert.ok(!source.includes(mod), `analytic-boolean.ts must not import ${mod}`);
  }
});

test('booleanTolerancesMM derives semantic tolerances consistently from CadNumericPolicy', () => {
  const modeling = booleanTolerancesMM(100);
  const expectedBase = linearToleranceMM(100) * BooleanToleranceFactors.baseFromLinear;
  assert.equal(modeling.baseTol, expectedBase);
  assert.equal(modeling.baseTol, CadNumericPolicy.linearTolerance * 10);
  assert.equal(modeling.curveSnapTol, modeling.baseTol * 10);
  assert.equal(modeling.vertexMergeTol, modeling.baseTol * 20);
  assert.equal(modeling.marchStepMinTol, modeling.baseTol * 50);
  assert.equal(modeling.marchTol, modeling.baseTol * 100);
  assert.equal(modeling.marchEndSnapTol, modeling.baseTol * 300);
  assert.equal(modeling.broadPhasePadTol, modeling.baseTol * 1000);

  const large = booleanTolerancesMM(100000);
  assert.ok(large.baseTol > modeling.baseTol);
  assert.deepEqual(large, booleanTolerancesFromBase(large.baseTol));
});
