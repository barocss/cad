import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, outputOf } from '../dist/index.js';
import {
  BarocssError,
  PartOperationRegistry,
  brepFromPrismatic,
  definePartOperation,
  isKernelDiagnostic,
  kernelDiagnosticOf,
  kernelRefusal,
  prismaticFromProfile,
} from '../dist/plugin/index.js';

test('#3362 definePartOperation and PartOperationRegistry register, execute, and dispose custom evaluateCadPart plugins', () => {
  const op = definePartOperation({
    kind: 'plugin-test-slab',
    domain: 'plugin-test',
    handler: (feature, ctx) => {
      const w = ctx.dim(feature.width, 'width', true);
      const d = ctx.dim(feature.depth, 'depth', true);
      const h = ctx.dim(feature.height, 'height', true);
      return () => {
        const prism = prismaticFromProfile({
          outer: [
            { kind: 'line', start: [0, 0], end: [w, 0] },
            { kind: 'line', start: [w, 0], end: [w, d] },
            { kind: 'line', start: [w, d], end: [0, d] },
            { kind: 'line', start: [0, d], end: [0, 0] },
          ],
          height: h,
          tag: ctx.at,
        });
        return { kind: 'solid', brep: brepFromPrismatic(prism) };
      };
    },
  });

  assert.equal(op.kind, 'plugin-test-slab');
  assert.equal(op.domain, 'plugin-test');
  assert.equal(Object.isFrozen(op), true);
  assert.equal(Object.isFrozen(PartOperationRegistry), true);
  assert.equal(PartOperationRegistry.has('plugin-test-slab'), false);

  const dispose = op.register();
  try {
    assert.equal(PartOperationRegistry.has('plugin-test-slab'), true);
    assert.equal(PartOperationRegistry.get('plugin-test-slab')?.domain, 'plugin-test');
    assert.ok(PartOperationRegistry.list().some(entry => entry.kind === 'plugin-test-slab'));

    const snap = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 'slab', kind: 'plugin-test-slab', width: 20, depth: 10, height: 5 },
      ],
    });
    const out = outputOf(snap, 'slab');
    assert.ok(out.brep);
    assert.equal(out.brep.faces.length, 6);
  } finally {
    dispose();
  }

  assert.equal(PartOperationRegistry.has('plugin-test-slab'), false);
});

test('#3362 @barocss/cad/plugin exports KernelDiagnostic helpers and BarocssError/kernelRefusal', () => {
  const diagnostic = {
    diagnosticCode: 'PLUGIN_LIMIT',
    measured: 120,
    limit: 100,
    unit: 'mm',
    recoveryHint: 'Reduce width to <= 100 mm.',
  };
  assert.equal(isKernelDiagnostic(diagnostic), true);
  const err = kernelRefusal('plugin-test', 'BUDGET', 'Limit exceeded', undefined, diagnostic);
  assert.ok(err instanceof BarocssError);
  assert.deepEqual(kernelDiagnosticOf(err), diagnostic);
});
