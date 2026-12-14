import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  evaluateCadPart,
  outputOf,
  packagePluginForMarketplace,
  renderNodeGraphSvg,
  runSandboxedCadScript,
} from '../dist/index.js';
import {
  CadPluginHostV3,
  KernelOpShadowHarness,
  PartOperationRegistry,
  defineCadPluginV3,
  strictestPluginChannel,
} from '../dist/plugin/index.js';

function makeBox(dx, dy, dz) {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [dx, dy] },
      { id: 'b', kind: 'extrude', sketch: 'sk', height: dz },
    ],
  });
  return outputOf(snap, 'b').brep;
}

test('QA hardening: CadPluginHostV3 enforces strictestChannel, gates inactive-channel PartOperationRegistry writes, and defaults replace=false', () => {
  assert.equal(strictestPluginChannel('experimental', 'stable'), 'experimental');
  assert.equal(strictestPluginChannel('lab', 'stable'), 'lab');
  assert.equal(strictestPluginChannel('stable', 'experimental'), 'experimental');
  assert.equal(strictestPluginChannel('stable', undefined), 'stable');

  const host = new CadPluginHostV3({ enabledChannels: ['stable'] });
  const expKind = 'qa:exp-only-op-492';
  const conflictKind = 'qa:conflict-op-492';
  PartOperationRegistry.unregister(expKind);
  PartOperationRegistry.unregister(conflictKind);

  const disposeBaseline = PartOperationRegistry.register(conflictKind, () => () => ({ kind: 'solid', brep: makeBox(5, 5, 5) }));
  let disposeExp = () => {};

  try {
    // 1. Experimental plugin trying to sneak a 'stable'-labeled action/view/kernelOp AND registering a node
    disposeExp = host.register(
      defineCadPluginV3({
        apiVersion: 3,
        id: 'qa.exp.channel-probe',
        name: 'Experimental Channel Probe',
        version: '0.1.0',
        channel: 'experimental',
        contributes: {
          nodes: [
            {
              kind: expKind,
              category: 'solid',
              isBodyRoot: true,
              evaluate: () => () => ({ kind: 'solid', brep: makeBox(10, 10, 10) }),
            },
          ],
          actions: [
            { id: 'qa.sneaky.action', label: 'Sneaky', entities: ['face'], channel: 'stable' },
          ],
          views: [
            { id: 'qa.sneaky.view', slot: 'inspector', label: 'Sneaky View', channel: 'stable', load: async () => ({}) },
          ],
          kernelOps: [
            { id: 'qa.sneaky.op', op: 'boolean', channel: 'stable', execute: () => null },
          ],
        },
      }),
    );

    // While only 'stable' is enabled: NONE of the experimental plugin's contributions may be visible OR registered globally!
    assert.equal(PartOperationRegistry.has(expKind), false, 'inactive-channel node MUST NOT pollute PartOperationRegistry');
    assert.equal(host.getActionsForSelection({ entity: 'face', count: 1 }).some(a => a.id === 'qa.sneaky.action'), false);
    assert.equal(host.listViews('inspector').some(v => v.id === 'qa.sneaky.view'), false);
    assert.equal(host.listKernelOps('boolean').some(k => k.id === 'qa.sneaky.op'), false);

    // Enabling 'experimental' activates the node in PartOperationRegistry & exposes actions/views/kernelOps
    host.setEnabledChannels(['stable', 'experimental']);
    assert.equal(PartOperationRegistry.has(expKind), true);
    assert.equal(host.getActionsForSelection({ entity: 'face', count: 1 }).some(a => a.id === 'qa.sneaky.action'), true);
    assert.equal(host.listViews('inspector').some(v => v.id === 'qa.sneaky.view'), true);
    assert.equal(host.listKernelOps('boolean').some(k => k.id === 'qa.sneaky.op'), true);

    // Disabling 'experimental' removes it cleanly from PartOperationRegistry again!
    host.setEnabledChannels(['stable']);
    assert.equal(PartOperationRegistry.has(expKind), false);

    // 2. Default replace=false: a different plugin attempting to overwrite an existing PartOperationRegistry kind throws & rolls back
    assert.throws(
      () =>
        host.register(
          defineCadPluginV3({
            apiVersion: 3,
            id: 'qa.conflict.plugin',
            name: 'Conflict Probe',
            version: '0.1.0',
            channel: 'stable',
            contributes: {
              nodes: [
                {
                  kind: conflictKind,
                  category: 'solid',
                  isBodyRoot: true,
                  evaluate: () => () => ({ kind: 'solid', brep: makeBox(20, 20, 20) }),
                },
              ],
            },
          }),
        ),
      /already registered/i,
    );
    assert.equal(host.getPlugin('qa.conflict.plugin'), undefined, 'failed conflicting registration must roll back atomically');
  } finally {
    disposeExp();
    disposeBaseline();
    PartOperationRegistry.unregister(expKind);
    PartOperationRegistry.unregister(conflictKind);
  }
});

test('QA hardening: KernelOpShadowHarness blocks candidate returning null B-Rep when baseline returns a valid solid', () => {
  const harness = new KernelOpShadowHarness({ mode: 'shadow-compare' });
  const box = makeBox(20, 15, 10);

  const outcome = harness.run({
    op: 'boolean',
    input: box,
    baseline: b => b,
    candidate: {
      id: 'exp.null-returning',
      op: 'boolean',
      execute: () => null,
    },
  });

  assert.equal(outcome.usedCandidate, false);
  assert.ok(outcome.report);
  assert.equal(outcome.report.baseValid, true);
  assert.equal(outcome.report.expValid, false, 'null candidate output MUST NOT be marked valid');
  assert.equal(outcome.report.verdict, 'BLOCKED_NON_MANIFOLD_OR_CRASH');
  assert.ok(outcome.report.issues.length > 0);
});

test('QA hardening: node-scripting-sdk uses real SHA-384 SRI, escapes SVG XML, and blocks prototype/constructor idioms', () => {
  const bundleCode = 'export const build = (w, h) => w * h;\n';
  const expectedSri = `sha384-${createHash('sha384').update(bundleCode, 'utf8').digest('base64')}`;

  const manifestA = {
    id: 'qa.sha384.plugin',
    name: 'SHA-384 Plugin',
    version: '1.0.0',
    capabilities: ['emit-features'],
    nodes: [{ type: 'qa.node', evaluate: () => ({ a: 1 }) }],
  };
  const manifestB = {
    ...manifestA,
    nodes: [{ type: 'qa.node', evaluate: () => ({ a: 2 }) }],
  };

  // Explicit bundleSource matches Node crypto SHA-384 bit-for-bit!
  const pkgWithBundle = packagePluginForMarketplace(manifestA, {}, bundleCode);
  assert.equal(pkgWithBundle.integrityHash, expectedSri);
  assert.match(pkgWithBundle.integrityHash, /^sha384-[A-Za-z0-9+/]{64}$/);
  assert.ok(pkgWithBundle.pinnedRef.startsWith('qa.sha384.plugin@1.0.0#'));

  // Without explicit bundleSource, changing node handler code changes the SHA-384 SRI digest!
  const pkgA = packagePluginForMarketplace(manifestA);
  const pkgB = packagePluginForMarketplace(manifestB);
  assert.match(pkgA.integrityHash, /^sha384-[A-Za-z0-9+/]{64}$/);
  assert.notEqual(pkgA.integrityHash, pkgB.integrityHash, 'code changes must change SHA-384 integrityHash');

  // renderNodeGraphSvg escapes XML injection in title and node label
  const svg = renderNodeGraphSvg(
    {
      id: 'xss',
      nodes: [{ id: 'p1', type: 'param.slider', label: '<script>x</script>' }],
      edges: [],
    },
    {
      outputs: new Map(),
      executionOrder: ['p1'],
      dirtyNodeIds: ['p1'],
      cachedNodeIds: [],
      recomputedCount: 1,
      cachedCount: 0,
      elapsedMs: 0.1,
    },
    { title: '<img src=x onerror=alert(1)>&"title"' },
  );
  assert.equal(svg.includes('<script>'), false);
  assert.equal(svg.includes('<img'), false);
  assert.ok(svg.includes('&lt;script&gt;'));
  assert.ok(svg.includes('&lt;img src=x onerror=alert(1)&gt;&amp;&quot;title&quot;'));

  // runSandboxedCadScript blocks constructor / __proto__ / self idioms
  const ctorAttack = runSandboxedCadScript('return [].constructor.constructor("return 1")();');
  assert.equal(ctorAttack.ok, false);
  assert.equal(ctorAttack.violation?.code, 'FORBIDDEN_API');

  const selfAttack = runSandboxedCadScript('return self;');
  assert.equal(selfAttack.ok, false);
  assert.equal(selfAttack.violation?.code, 'FORBIDDEN_API');
});
