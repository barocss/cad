import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AssemblyStreamingCache,
  OpfsOutOfCoreChunkStore,
  PlmVault,
  buildAssemblyHlodTree,
  evaluateAssemblyStreamingFrame,
  evaluateEcoReleaseGate,
  queryAssemblyBox,
} from '../src/index.ts';

const NON_FINITE = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];

// ============================================================================
// #3936 [P1]: ECO Release Gate, Quorum Enforcement, OBSOLETE Immutability & BOM Validation
// ============================================================================

test('#3936: evaluateEcoReleaseGate deduplicates/trims approvers and blocks NaN/negative/non-integer counts', () => {
  // Duplicate approvers & whitespace-only entries must NOT satisfy requiredApprovals: 2
  const dupVerdict = evaluateEcoReleaseGate({
    brepValid: true,
    dfmCriticalCount: 0,
    assemblyInterferenceCount: 0,
    approversSigned: ['alice', ' alice ', '', '   '],
    requiredApprovals: 2,
  });
  assert.equal(dupVerdict.passed, false);
  assert.ok(dupVerdict.blockingReasons.some((r) => r.includes('1/2')));

  // Non-finite, negative, and non-integer gate counts MUST fail (never pass!)
  for (const bad of [...NON_FINITE, -1, 1.5]) {
    assert.equal(
      evaluateEcoReleaseGate({
        brepValid: true,
        dfmCriticalCount: bad,
        assemblyInterferenceCount: 0,
        approversSigned: ['alice'],
        requiredApprovals: 1,
      }).passed,
      false,
      `dfmCriticalCount=${bad} must block gate`,
    );
    assert.equal(
      evaluateEcoReleaseGate({
        brepValid: true,
        dfmCriticalCount: 0,
        assemblyInterferenceCount: bad,
        approversSigned: ['alice'],
        requiredApprovals: 1,
      }).passed,
      false,
      `assemblyInterferenceCount=${bad} must block gate`,
    );
    assert.equal(
      evaluateEcoReleaseGate({
        brepValid: true,
        dfmCriticalCount: 0,
        assemblyInterferenceCount: 0,
        approversSigned: ['alice'],
        requiredApprovals: bad,
      }).passed,
      false,
      `requiredApprovals=${bad} must block gate`,
    );
  }

  // Exact PoC from #3936 must fail
  const poc = evaluateEcoReleaseGate({
    brepValid: true,
    dfmCriticalCount: Number.NaN,
    assemblyInterferenceCount: -1,
    approversSigned: ['alice', 'alice'],
    requiredApprovals: 2,
  });
  assert.equal(poc.passed, false);
  assert.equal(poc.blockingReasons.length, 3);

  // Distinct trimmed approvers with valid zero counts pass
  const ok = evaluateEcoReleaseGate({
    brepValid: true,
    dfmCriticalCount: 0,
    assemblyInterferenceCount: 0,
    approversSigned: [' alice ', 'bob'],
    requiredApprovals: 2,
  });
  assert.equal(ok.passed, true);
  assert.equal(ok.blockingReasons.length, 0);
});

test('#3936: PlmVault.releaseEcoPackage enforces revision quorum, rejects from===to, guards lifecycle transitions, and keeps OBSOLETE immutable', () => {
  const vault = new PlmVault();
  const revA = vault.addRevision({
    partId: 'P1',
    revision: 'A',
    name: 'Part A',
    unitMassG: 10,
    state: 'RELEASED',
    children: [],
    approvers: ['lead', 'qa'],
    requiredApprovals: 2,
  });
  vault.addRevision({
    partId: 'P1',
    revision: 'B',
    name: 'Part B',
    unitMassG: 12,
    state: 'WIP',
    children: [],
    requiredApprovals: 3,
  });
  vault.addRevision({
    partId: 'P1',
    revision: 'C',
    name: 'Part C',
    unitMassG: 14,
    state: 'WIP',
    children: [],
    requiredApprovals: 1,
  });

  // 1. Quorum bypass with requiredApprovals: 0 or duplicate approvers MUST fail without mutating state
  const impactAB = vault.analyzeEcoImpact('ECO-1', 'P1', 'A', 'B', 'P1', 'A');
  assert.throws(
    () =>
      vault.releaseEcoPackage(impactAB, {
        brepValid: true,
        dfmCriticalCount: 0,
        assemblyInterferenceCount: 0,
        approversSigned: [],
        requiredApprovals: 0,
      }),
    /Approvals incomplete \(0\/3\)/,
  );
  assert.throws(
    () =>
      vault.releaseEcoPackage(impactAB, {
        brepValid: true,
        dfmCriticalCount: 0,
        assemblyInterferenceCount: 0,
        approversSigned: ['alice', 'alice', 'alice'],
        requiredApprovals: 3,
      }),
    /Approvals incomplete \(1\/3\)/,
  );
  assert.equal(vault.getRevision('P1', 'A')?.state, 'RELEASED');
  assert.equal(vault.getRevision('P1', 'B')?.state, 'WIP');

  // 2. fromRevision === toRevision MUST throw RangeError and leave state untouched
  const selfImpact = vault.analyzeEcoImpact('ECO-SELF', 'P1', 'A', 'A', 'P1', 'A');
  assert.throws(
    () =>
      vault.releaseEcoPackage(selfImpact, {
        brepValid: true,
        dfmCriticalCount: 0,
        assemblyInterferenceCount: 0,
        approversSigned: ['a', 'b'],
        requiredApprovals: 2,
      }),
    RangeError,
  );
  assert.equal(vault.getRevision('P1', 'A')?.state, 'RELEASED');

  // 3. Atomic failure if topAssembly is missing: neither oldRev nor newRev is mutated
  assert.throws(
    () =>
      vault.releaseEcoPackage(
        { ...impactAB, topAssemblyId: 'MISSING_TOP', topAssemblyRevision: 'A' },
        {
          brepValid: true,
          dfmCriticalCount: 0,
          assemblyInterferenceCount: 0,
          approversSigned: ['a', 'b', 'c'],
          requiredApprovals: 3,
        },
      ),
    /Missing BOM component/,
  );
  assert.equal(vault.getRevision('P1', 'A')?.state, 'RELEASED');
  assert.equal(vault.getRevision('P1', 'B')?.state, 'WIP');

  // 4. Valid ECO release with 3 distinct approvers (deduped & trimmed) transitions A->OBSOLETE, B->RELEASED
  const pkg = vault.releaseEcoPackage(impactAB, {
    brepValid: true,
    dfmCriticalCount: 0,
    assemblyInterferenceCount: 0,
    approversSigned: [' alice ', 'bob', 'carol', 'alice'],
    requiredApprovals: 2,
  });
  assert.equal(pkg.releasedTargetKey, 'P1@B');
  assert.equal(pkg.obsoletedSourceKey, 'P1@A');
  assert.equal(vault.getRevision('P1', 'A')?.state, 'OBSOLETE');
  assert.equal(vault.getRevision('P1', 'B')?.state, 'RELEASED');
  assert.deepEqual(vault.getRevision('P1', 'B')?.approvers, ['alice', 'bob', 'carol']);

  // 5. OBSOLETE revision is strictly immutable in addRevision
  assert.throws(
    () =>
      vault.addRevision({
        partId: 'P1',
        revision: 'A',
        name: 'Tampered Obsolete A',
        unitMassG: 999,
        children: [],
        requiredApprovals: 1,
      }),
    /Immutable OBSOLETE revision/,
  );
  assert.equal(vault.getRevision('P1', 'A')?.contentHash, revA.contentHash);
  assert.equal(vault.getRevision('P1', 'A')?.unitMassG, 10);

  // 6. Cannot resurrect OBSOLETE (B -> A) or overwrite already RELEASED (C -> B) via releaseEcoPackage
  const resurrectImpact = vault.analyzeEcoImpact('ECO-RESURRECT', 'P1', 'B', 'A', 'P1', 'B');
  assert.throws(
    () =>
      vault.releaseEcoPackage(resurrectImpact, {
        brepValid: true,
        dfmCriticalCount: 0,
        assemblyInterferenceCount: 0,
        approversSigned: ['a', 'b', 'c'],
        requiredApprovals: 3,
      }),
    /from state OBSOLETE/,
  );
  const overwriteReleasedImpact = vault.analyzeEcoImpact('ECO-RE-REL', 'P1', 'C', 'B', 'P1', 'B');
  assert.throws(
    () =>
      vault.releaseEcoPackage(overwriteReleasedImpact, {
        brepValid: true,
        dfmCriticalCount: 0,
        assemblyInterferenceCount: 0,
        approversSigned: ['eve', 'mallory', 'trent'],
        requiredApprovals: 3,
      }),
    /from state RELEASED/,
  );
  assert.deepEqual(vault.getRevision('P1', 'B')?.approvers, ['alice', 'bob', 'carol']);
});

test('#3936: PlmVault.addRevision and approve validate numeric fields, child qty, and non-blank trimmed approvers', () => {
  const vault = new PlmVault();
  vault.addRevision({
    partId: 'LEAF',
    revision: 'A',
    name: 'Leaf',
    unitMassG: 5,
    children: [],
    requiredApprovals: 2,
  });

  for (const bad of [...NON_FINITE, -1]) {
    assert.throws(
      () =>
        vault.addRevision({
          partId: 'BAD',
          revision: 'A',
          name: 'Bad mass',
          unitMassG: bad,
          children: [],
          requiredApprovals: 1,
        }),
      RangeError,
    );
    assert.throws(
      () =>
        vault.addRevision({
          partId: 'BAD',
          revision: 'A',
          name: 'Bad cost',
          unitMassG: 10,
          unitCostUsd: bad,
          children: [],
          requiredApprovals: 1,
        }),
      RangeError,
    );
    assert.throws(
      () =>
        vault.addRevision({
          partId: 'BAD',
          revision: 'A',
          name: 'Bad sheet',
          unitMassG: 10,
          sheetCutAreaMM2: bad,
          children: [],
          requiredApprovals: 1,
        }),
      RangeError,
    );
    assert.throws(
      () =>
        vault.addRevision({
          partId: 'BAD',
          revision: 'A',
          name: 'Bad harness',
          unitMassG: 10,
          harnessLengthMM: bad,
          children: [],
          requiredApprovals: 1,
        }),
      RangeError,
    );
    assert.throws(
      () =>
        vault.addRevision({
          partId: 'BAD',
          revision: 'A',
          name: 'Bad req',
          unitMassG: 10,
          children: [],
          requiredApprovals: bad,
        }),
      RangeError,
    );
  }
  assert.throws(
    () =>
      vault.addRevision({
        partId: 'BAD',
        revision: 'A',
        name: 'Fractional req',
        unitMassG: 10,
        children: [],
        requiredApprovals: 1.5,
      }),
    RangeError,
  );
  for (const badQty of [...NON_FINITE, 0, -2]) {
    assert.throws(
      () =>
        vault.addRevision({
          partId: 'BAD',
          revision: 'A',
          name: 'Bad qty',
          unitMassG: 10,
          children: [{ partId: 'LEAF', revision: 'A', qty: badQty }],
          requiredApprovals: 1,
        }),
      RangeError,
    );
  }

  // approve() rejects blank/whitespace and deduplicates trimmed names
  vault.submitForReview('LEAF', 'A');
  assert.throws(() => vault.approve('LEAF', 'A', ''), RangeError);
  assert.throws(() => vault.approve('LEAF', 'A', '   \t  '), RangeError);
  const a1 = vault.approve('LEAF', 'A', '  alice  ');
  assert.equal(a1.state, 'IN_REVIEW');
  assert.deepEqual(a1.approvers, ['alice']);
  const a2 = vault.approve('LEAF', 'A', 'alice');
  assert.equal(a2.state, 'IN_REVIEW', 'duplicate trimmed approver must not satisfy quorum of 2');
  assert.deepEqual(a2.approvers, ['alice']);
  const a3 = vault.approve('LEAF', 'A', 'bob');
  assert.equal(a3.state, 'RELEASED');
  assert.deepEqual(a3.approvers, ['alice', 'bob']);
});

// ============================================================================
// #3935 [P2]: Assembly Streaming Cache, HLOD Build, Camera Frustum & OPFS Recovery
// ============================================================================

test('#3935: AssemblyStreamingCache validates maxRequestsPerFrame against NaN, Infinity, non-positive, and fractional values', () => {
  for (const bad of [...NON_FINITE, 0, -1, 1.5]) {
    assert.throws(
      () => new AssemblyStreamingCache({ maxRequestsPerFrame: bad }),
      RangeError,
      `maxRequestsPerFrame=${bad} must throw RangeError`,
    );
  }
  const cache = new AssemblyStreamingCache({ maxRequestsPerFrame: 4 });
  assert.equal(cache.getStats().budgetBytes, 256 * 1024 * 1024);
});

test('#3935: buildAssemblyHlodTree and evaluateAssemblyStreamingFrame reject NaN/out-of-domain build, definition, bounds, and camera parameters', () => {
  const validDefs = [{ definitionId: 'd1', lod0Triangles: 1000, lod0Bytes: 4096 }];
  const validInsts = [{ instanceId: 'i1', definitionId: 'd1', bounds: [0, 0, 0, 10, 10, 10] }];

  // Invalid HLOD build options
  for (const bad of [...NON_FINITE, 0, -4, 2.5]) {
    assert.throws(
      () => buildAssemblyHlodTree(validDefs, validInsts, { maxLeafSize: bad }),
      RangeError,
    );
  }
  for (const bad of [...NON_FINITE, 0, 1, -2, 65, 8.5]) {
    assert.throws(
      () => buildAssemblyHlodTree(validDefs, validInsts, { sahBins: bad }),
      RangeError,
    );
  }
  for (const bad of [...NON_FINITE, 0, -0.05, 1.5]) {
    assert.throws(
      () => buildAssemblyHlodTree(validDefs, validInsts, { hlodSimplificationRatio: bad }),
      RangeError,
    );
  }

  // Invalid definition stats & instance bounds
  for (const bad of [...NON_FINITE, -1]) {
    assert.throws(
      () =>
        buildAssemblyHlodTree(
          [{ definitionId: 'd1', lod0Triangles: bad, lod0Bytes: 4096 }],
          validInsts,
        ),
      RangeError,
    );
    assert.throws(
      () =>
        buildAssemblyHlodTree(
          [{ definitionId: 'd1', lod0Triangles: 1000, lod0Bytes: bad }],
          validInsts,
        ),
      RangeError,
    );
  }
  assert.throws(
    () =>
      buildAssemblyHlodTree(validDefs, [
        { instanceId: 'bad_nan', definitionId: 'd1', bounds: [0, Number.NaN, 0, 10, 10, 10] },
      ]),
    RangeError,
  );
  assert.throws(
    () =>
      buildAssemblyHlodTree(validDefs, [
        { instanceId: 'bad_inv', definitionId: 'd1', bounds: [10, 0, 0, 0, 10, 10] },
      ]),
    RangeError,
  );

  // Valid tree for camera frustum validation
  const tree = buildAssemblyHlodTree(validDefs, validInsts);
  const baseCam = { eye: [0, 0, 100], target: [0, 0, 0], fovYDeg: 45 };

  // Invalid fovYDeg (including exact #3935 PoC fovYDeg: 200)
  for (const badFov of [...NON_FINITE, 0, -30, 180, 200]) {
    assert.throws(
      () => evaluateAssemblyStreamingFrame(tree, { ...baseCam, fovYDeg: badFov }),
      RangeError,
      `fovYDeg=${badFov} must throw RangeError`,
    );
  }
  for (const bad of [...NON_FINITE, 0, -1]) {
    assert.throws(() => evaluateAssemblyStreamingFrame(tree, { ...baseCam, aspect: bad }), RangeError);
    assert.throws(() => evaluateAssemblyStreamingFrame(tree, { ...baseCam, near: bad }), RangeError);
    assert.throws(() => evaluateAssemblyStreamingFrame(tree, { ...baseCam, viewportHeightPx: bad }), RangeError);
  }
  assert.throws(
    () => evaluateAssemblyStreamingFrame(tree, { ...baseCam, near: 10, far: 10 }),
    RangeError,
  );
  assert.throws(
    () => evaluateAssemblyStreamingFrame(tree, { ...baseCam, eye: [5, 5, 5], target: [5, 5, 5] }),
    RangeError,
  );
  assert.throws(
    () => evaluateAssemblyStreamingFrame(tree, { ...baseCam, eye: [Number.NaN, 0, 100] }),
    RangeError,
  );
  assert.throws(
    () => evaluateAssemblyStreamingFrame(tree, baseCam, { hlodPixelErrorThreshold: Number.NaN }),
    RangeError,
  );
  assert.throws(
    () => evaluateAssemblyStreamingFrame(tree, baseCam, { minInstancePixels: Number.NaN }),
    RangeError,
  );
  assert.throws(
    () => evaluateAssemblyStreamingFrame(tree, baseCam, { maxFrameTriangles: Number.NaN }),
    RangeError,
  );
});

test('#3935: OpfsOutOfCoreChunkStore.getDir clears cached promise on transient rejection and recovers on retry', async () => {
  const files = new Map();
  const mockDir = {
    async getFileHandle(name, opts) {
      if (!files.has(name)) {
        if (!opts?.create) throw new Error(`NotFoundError: ${name}`);
        files.set(name, new Uint8Array(0));
      }
      return {
        async getFile() {
          const buf = files.get(name);
          return { async arrayBuffer() { return buf.slice().buffer; } };
        },
        async createWritable() {
          let pending = new Uint8Array(0);
          return {
            async write(data) { pending = data.slice(); },
            async close() { files.set(name, pending); },
          };
        },
      };
    },
    async removeEntry(name) {
      files.delete(name);
    },
    async *keys() {
      for (const k of files.keys()) yield k;
    },
  };

  let attempts = 0;
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      storage: {
        async getDirectory() {
          attempts += 1;
          if (attempts === 1) {
            throw new Error('Transient OPFS permission denial');
          }
          return {
            async getDirectoryHandle() {
              return mockDir;
            },
          };
        },
      },
    },
  });

  try {
    const store = new OpfsOutOfCoreChunkStore('test-opfs-retry-3935');

    // Attempt 1 fails transiently
    await assert.rejects(
      () => store.putChunk('part_retry@L0', new Uint8Array([1, 2, 3])),
      /Transient OPFS permission denial/,
    );
    assert.equal(attempts, 1);

    // Attempt 2 on the SAME store instance must retry getDirectory() and succeed!
    await store.putChunk('part_retry@L0', new Uint8Array([7, 8, 9]));
    assert.equal(attempts, 2);
    assert.deepEqual(await store.getChunk('part_retry@L0'), new Uint8Array([7, 8, 9]));
    assert.deepEqual(await store.listKeys(), ['part_retry@L0']);
    // Subsequent calls reuse the resolved handle without re-calling getDirectory()
    assert.equal(attempts, 2);
  } finally {
    if (prevNav) {
      Object.defineProperty(globalThis, 'navigator', prevNav);
    } else {
      delete globalThis.navigator;
    }
  }
});

test('#3997: buildCameraFrustum builds valid orthonormal 6-plane frustum when forward and up are parallel to +/-Y', () => {
  const defs = [
    { definitionId: 'cube', lod0Triangles: 100, lod1Triangles: 40, lod2Triangles: 16, lod3Triangles: 8, lod0Bytes: 1024 },
  ];

  for (const signY of [1, -1]) {
    const y = 50 * signY;
    const instances = [
      // Directly ahead along +/-Y (inside frustum)
      { instanceId: 'center_visible', definitionId: 'cube', bounds: [-5, y - 5, -5, 5, y + 5, 5] },
      // Far off-axis along +/-X and +/-Z (outside 45-deg frustum; would leak in if right/up collapsed!)
      { instanceId: 'far_pos_x', definitionId: 'cube', bounds: [495, y - 5, -5, 505, y + 5, 5] },
      { instanceId: 'far_neg_x', definitionId: 'cube', bounds: [-505, y - 5, -5, -495, y + 5, 5] },
      { instanceId: 'far_pos_z', definitionId: 'cube', bounds: [-5, y - 5, 495, 5, y + 5, 505] },
      { instanceId: 'far_neg_z', definitionId: 'cube', bounds: [-5, y - 5, -505, 5, y + 5, -495] },
    ];
    const tree = buildAssemblyHlodTree(defs, instances, { leafMaxInstances: 1 });

    for (const upSignY of [1, -1]) {
      const frame = evaluateAssemblyStreamingFrame(
        tree,
        {
          eye: [0, 0, 0],
          target: [0, 100 * signY, 0],
          up: [0, upSignY, 0],
          fovYDeg: 45,
          aspect: 1.5,
          near: 1,
          far: 1000,
          viewportHeightPx: 1080,
        },
        { enableHlod: false, minInstancePixels: 0 },
      );
      assert.deepEqual(
        frame.visibleInstances.map(v => v.instanceId),
        ['center_visible'],
        `forward=[0,${signY},0], up=[0,${upSignY},0] must keep only center_visible`,
      );
      assert.equal(
        frame.stats.frustumCulledInstances,
        4,
        `forward=[0,${signY},0], up=[0,${upSignY},0] must frustum-cull all 4 lateral instances`,
      );
    }
  }
});

test('#4033: PlmVault.addRevision validates processCategory whitelist and queryAssemblyBox rejects non-finite/inverted/malformed AABBs', () => {
  const vault = new PlmVault();
  for (const badCat of ['3d-print', 'toString', 'constructor', '__proto__', '']) {
    assert.throws(
      () =>
        vault.addRevision({
          partId: 'P_BAD',
          revision: 'A',
          name: 'Invalid Category',
          unitMassG: 10,
          unitCostUsd: 10,
          processCategory: badCat,
          children: [],
          requiredApprovals: 1,
        }),
      RangeError,
      `addRevision must reject invalid processCategory=${JSON.stringify(badCat)}`,
    );
  }

  // Valid categories remain accepted and computeRollupBom stays NaN-free
  for (const goodCat of ['assembly', 'cnc', 'sheet-metal', 'harness', 'injection', 'cots']) {
    const r = vault.addRevision({
      partId: `P_${goodCat}`,
      revision: 'A',
      name: goodCat,
      unitMassG: 5,
      unitCostUsd: 12.5,
      processCategory: goodCat,
      children: [],
      requiredApprovals: 1,
    });
    assert.equal(r.processCategory, goodCat);
    const bom = vault.computeRollupBom(`P_${goodCat}`, 'A');
    assert.equal(bom.costByProcessUsd[goodCat], 12.5);
    assert.ok(Object.values(bom.costByProcessUsd).every(Number.isFinite));
  }

  // queryAssemblyBox must reject NaN, Infinity, inverted min > max, and wrong-length queryBox
  const tree = buildAssemblyHlodTree(
    [{ definitionId: 'd1', lod0Triangles: 100, lod0Bytes: 1000, localBounds: [0, 0, 0, 10, 10, 10] }],
    [{ instanceId: 'i1', definitionId: 'd1', bounds: [0, 0, 0, 10, 10, 10] }],
  );
  assert.deepEqual(queryAssemblyBox(tree, [0, 0, 0, 5, 5, 5]), [0]);
  for (const badBox of [
    [Number.NaN, 0, 0, 10, 10, 10],
    [0, 0, 0, Number.POSITIVE_INFINITY, 10, 10],
    [10, 0, 0, 0, 10, 10],
    [0, 5, 0, 10, 2, 10],
    [0, 0, 0, 10, 10],
  ]) {
    assert.throws(
      () => queryAssemblyBox(tree, badBox),
      RangeError,
      `queryAssemblyBox must reject invalid queryBox=${JSON.stringify(badBox)}`,
    );
  }
});
