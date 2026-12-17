import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  Assembly,
  Instance,
  Joint,
  Mate,
  MateConnector,
  compileAssemblyTree,
  decompileAssemblyToTree,
} from '../src/assembly-dsl-components.ts';

describe('assembly-dsl-components (#4419)', () => {
  it('compiles nested declarative nodes and round-trips losslessly through decompileAssemblyToTree', () => {
    const tree = Assembly({
      name: 'HingeAsm',
      children: [
        Instance({
          id: 'base',
          partId: 'part-base',
          name: 'BasePlate',
          transform: { position: [0, 0, 0], rotationDeg: [0, 0, 0] },
          children: [
            MateConnector({
              id: 'c-base-pin',
              origin: [10, 0, 5],
              normal: [0, 0, 1],
              label: 'PinHole',
            }),
            Instance({
              id: 'leaf',
              partId: 'part-leaf',
              transform: { position: [10, 0, 5], rotationDeg: [0, 0, 45] },
              children: [
                MateConnector({
                  id: 'c-leaf-pin',
                  origin: [0, 0, 0],
                  normal: [0, 0, 1],
                }),
              ],
            }),
          ],
        }),
        Mate({
          id: 'm-hinge',
          kind: 'concentric',
          connectorA: 'c-base-pin',
          connectorB: 'c-leaf-pin',
        }),
        Joint({
          id: 'j-hinge',
          kind: 'revolute',
          mateId: 'm-hinge',
          min: 0,
          max: 180,
          initial: 45,
        }),
      ],
    });

    const compiled = compileAssemblyTree(tree);
    assert.equal(compiled.version, 1);
    assert.equal(compiled.name, 'HingeAsm');
    assert.equal(compiled.instances.length, 2);
    assert.equal(compiled.instances[1].parentId, 'base');
    assert.equal(compiled.connectors.length, 2);
    assert.equal(compiled.connectors[0].instanceId, 'base');
    assert.equal(compiled.connectors[1].instanceId, 'leaf');

    const rebuiltTree = decompileAssemblyToTree(compiled);
    const recompiled = compileAssemblyTree(rebuiltTree);
    assert.deepEqual(recompiled, compiled);
  });

  it('rejects orphan connectors, duplicate ids, and unresolved references', () => {
    assert.throws(
      () =>
        compileAssemblyTree(
          Assembly({
            name: 'OrphanConn',
            children: [
              MateConnector({ id: 'c1', origin: [0, 0, 0], normal: [0, 0, 1] }),
            ],
          }),
        ),
      /requires an instanceId/,
    );

    assert.throws(
      () =>
        compileAssemblyTree(
          Assembly({
            name: 'BadMate',
            children: [
              Instance({ id: 'a', partId: 'p1' }),
              Mate({ id: 'm1', kind: 'fastened', connectorA: 'missing', connectorB: 'also-missing' }),
            ],
          }),
        ),
      /unknown connectorA/,
    );

    assert.throws(
      () =>
        compileAssemblyTree(
          Assembly({
            name: 'DupInst',
            children: [
              Instance({ id: 'a', partId: 'p1' }),
              Instance({ id: 'a', partId: 'p2' }),
            ],
          }),
        ),
      /Duplicate instance id/,
    );
  });
});
