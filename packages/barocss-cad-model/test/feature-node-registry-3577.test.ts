import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { defineCadPluginV3 } from '@barocss/cad/plugin';
import {
  FeatureNodeRegistry,
  attachCadPluginV3ToModelRegistry,
  getFeatureNodeSpec,
  getNamedRefSpec,
  isBodyRootNode,
  registerFeatureNode,
} from '../src/doc/featureNodeRegistry';
import { leafBodies } from '../src/doc/graph';
import { renumber } from '../src/doc/renumber';
import { referencesOf } from '../src/engine/references';
import type { ModelNode, StudioDoc } from '../src/doc/types';

describe('FeatureNodeRegistry (#3577 / #3562)', () => {
  it('preserves built-in body-root and named-ref metadata across core ModelNode kinds', () => {
    assert.equal(isBodyRootNode({ kind: 'sketch', version: 1 } as unknown as ModelNode), true);
    assert.equal(isBodyRootNode({ kind: 'extrude', version: 1 } as unknown as ModelNode), true);
    assert.equal(isBodyRootNode({ kind: 'carve-views', version: 1 } as unknown as ModelNode), true);
    assert.equal(isBodyRootNode({ kind: 'fillet', version: 1 } as unknown as ModelNode), false);
    assert.equal(isBodyRootNode({ kind: 'thicken', version: 1 } as unknown as ModelNode), true);
    assert.equal(isBodyRootNode({ kind: 'thicken', version: 1, parent: { node: 0, side: 'solid' } } as unknown as ModelNode), false);

    assert.deepEqual(getNamedRefSpec({ kind: 'fillet' }), { key: 'edges', edge: true });
    assert.deepEqual(getNamedRefSpec({ kind: 'chamfer' }), { key: 'edges', edge: true });
    assert.deepEqual(getNamedRefSpec({ kind: 'shell' }), { key: 'open', edge: false });
    assert.deepEqual(getNamedRefSpec({ kind: 'offset-face' }), { key: 'faces', edge: false });
    assert.deepEqual(getNamedRefSpec({ kind: 'dogbone', edges: ['e1'] }), { key: 'edges', edge: true });
    assert.deepEqual(getNamedRefSpec({ kind: 'dogbone', faces: ['f1'] }), { key: 'faces', edge: false });
  });

  it('supports custom CadPluginV3 feature nodes for body-root, renumber, and referencesOf with idempotent cleanup', () => {
    const plugin = defineCadPluginV3({
      apiVersion: 3,
      id: 'com.barocss.custom-ribs',
      name: 'Custom Ribs Plugin',
      version: '1.0.0',
      channel: 'stable',
      contributes: {
        nodes: [
          {
            kind: 'plugin-rib-array',
            category: 'modify',
            isBodyRoot: false,
            namedRefSpec: { key: 'faces', edge: false },
            remapRefs: (node, map) => {
              const parent = node.parent as { node: number; side: string };
              const guideSketches = node.guideSketches as number[];
              return {
                ...node,
                parent: { ...parent, node: map(parent.node) },
                guideSketches: guideSketches.map(map),
              };
            },
          },
          {
            kind: 'plugin-lattice-root',
            category: 'solid',
            isBodyRoot: true,
          },
        ],
      },
    });

    const dispose = attachCadPluginV3ToModelRegistry(plugin);
    try {
      assert.equal(getFeatureNodeSpec('plugin-rib-array')?.category, 'modify');
      assert.equal(isBodyRootNode({ kind: 'plugin-lattice-root' }), true);
      assert.equal(isBodyRootNode({ kind: 'plugin-rib-array' }), false);

      // 1. renumber() delegates to custom remapRefs cleanly when upstream indices shift.
      const customNode = {
        kind: 'plugin-rib-array',
        version: 1,
        parent: { node: 2, side: 'solid' as const },
        guideSketches: [1, 3],
        faces: ['n2.top'],
      } as unknown as ModelNode;
      const shifted = renumber(customNode, idx => idx - 1) as unknown as {
        parent: { node: number; side: string };
        guideSketches: number[];
      };
      assert.equal(shifted.parent.node, 1);
      assert.deepEqual(shifted.guideSketches, [0, 2]);

      // 2. referencesOf() discovers persistent named references on custom plugin nodes via registry.
      const doc: StudioDoc = {
        version: 1,
        nodes: [
          {
            kind: 'sketch',
            version: 1,
            plane: 'XY',
            shape: { kind: 'rectangle', min: [0, 0], max: [20, 20] },
          },
          { kind: 'extrude', version: 1, sketch: 0, height: 10 },
          customNode,
        ],
        outputs: { main: { node: 1, side: 'solid' } },
      };
      const { refs } = referencesOf(doc, true);
      assert.equal(refs.some(r => r.node === 2 && r.name === 'n2.top' && r.edge === false), true);

      // 3. leafBodies() respects custom isBodyRoot without crashing or wrongly consuming upstream bodies.
      const rootDocNodes: ModelNode[] = [
        doc.nodes[0],
        doc.nodes[1],
        { kind: 'plugin-lattice-root', version: 1 } as unknown as ModelNode,
      ];
      assert.deepEqual(leafBodies(rootDocNodes), [
        { node: 1, side: 'solid' },
        { node: 2, side: 'solid' },
      ]);
    } finally {
      dispose();
      dispose(); // idempotent
    }

    assert.equal(FeatureNodeRegistry.get('plugin-rib-array'), undefined);
    assert.equal(FeatureNodeRegistry.get('plugin-lattice-root'), undefined);
  });

  it('rejects empty custom node kinds in registerFeatureNode', () => {
    assert.throws(() => registerFeatureNode({ kind: '   ', category: 'custom' }), /non-empty/);
  });
});
