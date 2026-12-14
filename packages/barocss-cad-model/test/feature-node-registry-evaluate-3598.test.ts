import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { BarocssError } from '@barocss/cad';
import {
  PartOperationRegistry,
  brepFromPrismatic,
  defineCadPluginV3,
  prismaticFromProfile,
} from '@barocss/cad/plugin';
import {
  FeatureNodeRegistry,
  attachCadPluginV3ToModelRegistry,
  registerFeatureNodeEvaluate,
  unregisterFeatureNode,
} from '../src/doc/featureNodeRegistry';
import { withNode, type ModelNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, type BodyResult } from '../src/engine/evaluate';
import {
  projectedCurveLabelForNode,
  rigidPlacementStepForNode,
} from '../src/engine/evaluateNodeHooks';

function makeBoxBrep(w: number, d: number, h: number, tag = 'plugin') {
  const prism = prismaticFromProfile({
    outer: [
      { kind: 'line', start: [0, 0], end: [w, 0] },
      { kind: 'line', start: [w, 0], end: [w, d] },
      { kind: 'line', start: [w, d], end: [0, d] },
      { kind: 'line', start: [0, d], end: [0, 0] },
    ],
    height: h,
    tag,
  });
  return brepFromPrismatic(prism);
}

describe('FeatureNodeRegistry evaluation dispatch slots & evaluate.ts ratchet (#3598)', () => {
  it('registers all migrated built-in evaluation slots and classifies STEP sheet & non-history kinds via registry', () => {
    const kinds = new Set(FeatureNodeRegistry.listEvaluateKinds());
    for (const expected of [
      'library',
      'circular-pattern',
      'fillet',
      'intersect',
      'chamfer',
      'import',
      'project-curve',
      'extrude',
      'sweep-curve',
      'shaft',
      'hole',
      'offset-face',
      'loft',
      'rotate',
      'translate',
      'split',
      'sheet-flange',
    ]) {
      assert.equal(kinds.has(expected), true, `expected built-in evaluate slot for '${expected}'`);
    }

    // Open-surface STEP sheet outputs
    for (const surfaceKind of [
      'band-surface',
      'blend-surface',
      'network-surface',
      'surface-patch',
      'surface-extrude',
      'surface-revolve',
      'surface-loft',
      'surface-sweep',
      'offset-surface',
      'ruled-surface',
      'trim-surface',
      'extend-surface',
      'reverse-surface',
      'unstitch-surface',
      'untrim-surface',
    ]) {
      assert.equal(FeatureNodeRegistry.isStepSheetOutput(surfaceKind), true, `expected STEP sheet output for ${surfaceKind}`);
    }
    assert.equal(FeatureNodeRegistry.isStepSheetOutput('extrude'), false);
    assert.equal(FeatureNodeRegistry.isStepSheetOutput('sew'), false);

    // Non-history root classification
    assert.equal(FeatureNodeRegistry.isNonHistoryImport('import'), true);
    assert.equal(FeatureNodeRegistry.isNonHistoryImport('mesh'), true);
    assert.equal(FeatureNodeRegistry.isNonHistoryImport('base-feature'), true);
    assert.equal(FeatureNodeRegistry.isNonHistoryImport('extrude'), false);

    // Projected curve label & rigid placement steps work via registry
    assert.equal(
      projectedCurveLabelForNode({ kind: 'project-curve', name: 'Cutout Rim' } as unknown as ModelNode, 'f1'),
      'Cutout Rim',
    );
    assert.equal(
      projectedCurveLabelForNode({ kind: 'extrude' } as unknown as ModelNode, 'f2'),
      'Projected f2',
    );

    const trStep = rigidPlacementStepForNode({
      kind: 'translate',
      parent: { node: 0, side: 'solid' },
      offset: [10, 20, 30],
    } as unknown as ModelNode);
    assert.ok(trStep);
    const moved = trStep.apply([1, 0, 0, 0, 1, 0, 0, 0, 1], [1, 2, 3]);
    assert.deepEqual(moved.t, [11, 22, 33]);

    const rotStep = rigidPlacementStepForNode({
      kind: 'rotate',
      parent: { node: 0, side: 'solid' },
      axis: 'z',
      angle: 90,
    } as unknown as ModelNode);
    assert.ok(rotStep);
    const turned = rotStep.apply([1, 0, 0, 0, 1, 0, 0, 0, 1], [10, 0, 0]);
    assert.deepEqual(turned.t, [0, 10, 0]);
  });

  it('routes custom CadPluginV3 nodes through the exact same FeatureNodeRegistry evaluation slots as built-in nodes', () => {
    const kind = 'plugin:eval-slot-3598';
    let meshRefineCalls = 0;

    const plugin = defineCadPluginV3({
      apiVersion: 3,
      id: 'com.barocss.eval-slot-3598',
      name: 'Eval Slot Parity Test Plugin',
      version: '1.0.0',
      channel: 'stable',
      contributes: {
        nodes: [
          {
            kind,
            category: 'solid',
            isBodyRoot: true,
            evaluate: (feature, ctx) => {
              if (feature.forceFail) {
                throw new BarocssError('GEOMETRY', 'forced plugin geometry refusal', 'evaluate', {
                  feature: ctx.at,
                });
              }
              const w = ctx.dim(feature.width ?? 20, 'width', true);
              const d = ctx.dim(feature.depth ?? 10, 'depth', true);
              const h = ctx.dim(feature.height ?? 5, 'height', true);
              return () => ({ kind: 'solid', brep: makeBoxBrep(w, d, h, ctx.at) });
            },
          },
        ],
      },
    });

    const disposeNode = attachCadPluginV3ToModelRegistry(plugin);
    const disposeKernelOp = PartOperationRegistry.register(kind, plugin.contributes.nodes![0].evaluate!);
    const disposeEvalSlot = registerFeatureNodeEvaluate(kind, {
      collectBodyNotes: () => [{ text: 'Evaluated via FeatureNodeRegistry slot (#3598)' }],
      enrichBody: () => ({ importedLook: { color: '#3b82f6' } }),
      refineSingleBodyMesh: ctx => {
        meshRefineCalls++;
        return ctx.mesh;
      },
      formatEvalError: ctx => {
        const err = ctx.error as { code: string; title: string; hint: string; detail: string };
        return {
          ...err,
          title: 'Plugin block geometry refused',
          hint: 'Adjust plugin block dimensions.',
        };
      },
      isStepSheetOutput: true,
    });

    try {
      assert.equal(FeatureNodeRegistry.isStepSheetOutput(kind), true);

      // 1. Live evaluation exercises collectBodyNotes, enrichBody, and refineSingleBodyMesh!
      const empty: StudioDoc = { nodes: [], outputs: {}, parameters: {} } as unknown as StudioDoc;
      const okDoc = withNode(empty, { kind, width: 20, depth: 10, height: 5 } as unknown as ModelNode);
      const res = evaluateDoc(okDoc, 1, 8, true);
      assert.equal(res.ok, true, res.ok ? '' : `evaluateDoc failed: ${res.error.title} / ${res.error.detail}`);
      if (!res.ok) return;
      assert.equal(res.bodies.length, 1);
      const body: BodyResult = res.bodies[0];
      assert.equal(Math.round(body.volume ?? 0), 1000);
      assert.ok(
        body.notes?.some(n => n.text === 'Evaluated via FeatureNodeRegistry slot (#3598)'),
        'plugin node collectBodyNotes slot must append notes identically to built-in nodes',
      );
      assert.deepEqual(body.importedLook, { color: '#3b82f6' });
      assert.equal(meshRefineCalls, 1, 'plugin node refineSingleBodyMesh slot must run in finalizeDocResult');

      // 2. Error formatting exercises formatEvalError identically to built-in intersect/chamfer!
      const failDoc = withNode(empty, { kind, forceFail: true } as unknown as ModelNode);
      const failRes = evaluateDoc(failDoc, 2);
      assert.equal(failRes.ok, false);
      if (failRes.ok) return;
      assert.equal(failRes.error.title, 'Plugin block geometry refused');
      assert.equal(failRes.error.hint, 'Adjust plugin block dimensions.');
    } finally {
      disposeEvalSlot();
      disposeEvalSlot(); // idempotent
      disposeKernelOp();
      disposeNode();
      unregisterFeatureNode(kind);
    }

    assert.equal(FeatureNodeRegistry.getEvaluate(kind), undefined);
    assert.equal(FeatureNodeRegistry.isStepSheetOutput(kind), false);
  });

  it('ratchet: evaluate.ts keeps kind-dispatch comparisons strictly below 20 (down from 48+ baseline)', () => {
    const candidates = [
      resolve(process.cwd(), 'src/engine/evaluate.ts'),
      resolve(process.cwd(), 'packages/barocss-cad-model/src/engine/evaluate.ts'),
    ];
    const evalPath = candidates.find(p => existsSync(p));
    assert.ok(evalPath, `could not locate src/engine/evaluate.ts from ${process.cwd()}`);
    const src = readFileSync(evalPath, 'utf8');
    const matches = src.match(/(?:\.kind|\bknd)\s*[!=]==/g) ?? [];
    assert.ok(
      matches.length <= 20,
      `evaluate.ts kind comparison ratchet exceeded: found ${matches.length} (ceiling 20; migrate per-kind dispatch into FeatureNodeRegistry slots)`,
    );
  });
});
