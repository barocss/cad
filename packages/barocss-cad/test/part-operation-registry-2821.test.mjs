import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getFrameEndpointBeadHooks,
  getKernelPartOperation,
  getSheetFlatPatternProvider,
} from '../dist/part/part-registry.js';
import {
  registerFrameEndpointBeadHooks,
  registerKernelPartOperation,
  registerSheetFlatPatternProvider,
} from '../dist/plugin/index.js';
import {
  brepFromPrismatic,
  checkOutput,
  evaluateCadPart,
  hasPartOperation,
  listRegisteredPartOperations,
  massPropertiesOf,
  outputOf,
  prismaticFromProfile,
  registerPartOperation,
  unregisterPartOperation,
} from '../dist/index.js';

test('PartOperationRegistry registers, evaluates, and disposes custom domain operations (#2821 Stage 2)', () => {
  const kind = 'test-custom-hex-pillar';
  assert.equal(hasPartOperation(kind), false);

  const dispose = registerPartOperation(kind, (feature, ctx) => {
    const radius = ctx.dim(feature.radius, 'radius', true);
    const height = ctx.dim(feature.height, 'height', true);
    return () => {
      const outer = Array.from({ length: 6 }, (_, i) => {
        const a = (i * Math.PI) / 3;
        return { kind: 'line', start: [radius * Math.cos(a), radius * Math.sin(a)] };
      });
      const prism = prismaticFromProfile({ outer, height, from: 0, tag: ctx.at });
      return { kind: 'solid', brep: brepFromPrismatic(prism, { id: ctx.at }) };
    };
  }, { domain: 'test-domain' });

  try {
    assert.equal(hasPartOperation(kind), true);
    assert.ok(listRegisteredPartOperations().some(r => r.kind === kind && r.domain === 'test-domain'));
    assert.throws(() => registerPartOperation(kind, () => () => ({ kind: 'solid', breps: [] })), /already registered/);

    const evaluated = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: { R: 10, H: 25 },
      features: [
        { id: 'hex', kind, radius: { parameter: 'R' }, height: { parameter: 'H' } },
        { id: 'hole', kind: 'hole', target: 'hex', center: [0, 0], radius: 3, axis: 'z' },
      ],
    });

    const out = outputOf(evaluated, 'hole');
    assert.ok(out);
    const report = checkOutput(out);
    assert.equal(report.valid, true, report.issues.join('; '));

    const expectedArea = (3 * Math.sqrt(3) / 2) * 10 * 10 - Math.PI * 3 * 3;
    const vol = massPropertiesOf(out, 1).volume;
    assert.ok(Math.abs(vol - expectedArea * 25) < 1e-3, `volume ${vol} vs expected ${expectedArea * 25}`);
  } finally {
    dispose();
  }

  assert.equal(hasPartOperation(kind), false);
  assert.equal(unregisterPartOperation(kind), false);
});

test('part-registry enforces low-level ownerId protection on replace and unregister', () => {
  const kind = 'test-owned-op-r4';
  const h1 = () => () => ({ kind: 'solid', breps: [] });
  const h2 = () => () => ({ kind: 'solid', breps: [] });
  const dispose = registerPartOperation(kind, h1, { domain: 'plugin-a', ownerId: 'plugin-a' });
  try {
    // Unowned or foreign-owner replace MUST be rejected even with { replace: true }!
    assert.throws(
      () => registerPartOperation(kind, h2, { replace: true }),
      /owned by "plugin-a"/,
    );
    assert.throws(
      () => registerPartOperation(kind, h2, { replace: true, ownerId: 'plugin-b' }),
      /owned by "plugin-a"/,
    );
    // Unowned or foreign-owner unregister MUST be rejected!
    assert.throws(
      () => unregisterPartOperation(kind),
      /owned by "plugin-a"/,
    );
    assert.throws(
      () => unregisterPartOperation(kind, { ownerId: 'plugin-b' }),
      /owned by "plugin-a"/,
    );
    assert.equal(hasPartOperation(kind), true);

    // Same ownerId can cleanly replace and unregister.
    const dispose2 = registerPartOperation(kind, h2, { domain: 'plugin-a', ownerId: 'plugin-a', replace: true });
    assert.equal(unregisterPartOperation(kind, { ownerId: 'plugin-a' }), true);
    assert.equal(hasPartOperation(kind), false);
    dispose2();
  } finally {
    dispose();
  }
});

test('part-registry freezes kernel hook registrations against runtime overwrite (#3642)', () => {
  const kHandler1 = () => () => ({ kind: 'solid', breps: [] });
  const kHandler2 = () => () => ({ kind: 'solid', breps: [] });
  registerKernelPartOperation(['test-kernel-hook-3642'], kHandler1);
  registerKernelPartOperation(['test-kernel-hook-3642'], kHandler2);
  // First-writer-wins immutability: runtime overwrite attempt MUST NOT replace original handler!
  assert.equal(getKernelPartOperation('test-kernel-hook-3642'), kHandler1);

  const frameHooks1 = {
    isEndpointBead: () => false,
    endpointContext: () => ({}),
    planEndpointBeads: () => new Map(),
  };
  const frameHooks2 = {
    isEndpointBead: () => true,
    endpointContext: () => ({ hijacked: true }),
    planEndpointBeads: () => new Map(),
  };
  registerFrameEndpointBeadHooks(frameHooks1);
  registerFrameEndpointBeadHooks(frameHooks2);
  const activeFrameHooks = getFrameEndpointBeadHooks();
  assert.ok(activeFrameHooks);
  assert.equal(Object.isFrozen(activeFrameHooks), true);
  assert.equal(activeFrameHooks.isEndpointBead, frameHooks1.isEndpointBead);

  const sheetProvider1 = {
    flatPattern: () => { throw new Error('original'); },
    isFlatPatternError: () => false,
  };
  const sheetProvider2 = {
    flatPattern: () => { throw new Error('hijacked'); },
    isFlatPatternError: () => true,
  };
  registerSheetFlatPatternProvider(sheetProvider1);
  registerSheetFlatPatternProvider(sheetProvider2);
  const activeSheetProvider = getSheetFlatPatternProvider();
  assert.ok(activeSheetProvider);
  assert.equal(Object.isFrozen(activeSheetProvider), true);
  assert.equal(activeSheetProvider.flatPattern, sheetProvider1.flatPattern);
});
