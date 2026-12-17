import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { AssemblyDslSpec } from '../src/assembly-dsl.js';
import { loadSource } from '../tests/compile.mjs';

function sampleSpec(): AssemblyDslSpec {
  return {
    version: 1,
    name: 'slider-assembly',
    instances: [
      { id: 'rail', partId: 'rail-100', transform: { position: [0, 0, 0], rotationDeg: [0, 0, 0] } },
      { id: 'carriage', partId: 'blk-40', parentId: 'rail', transform: { position: [10, 0, 0], rotationDeg: [0, 0, 0] } },
    ],
    connectors: [
      { id: 'c-rail', instanceId: 'rail', origin: [0, 0, 0], normal: [1, 0, 0] },
      { id: 'c-car', instanceId: 'carriage', origin: [0, 0, 0], normal: [1, 0, 0] },
    ],
    mates: [
      { id: 'm-slide', kind: 'distance', connectorA: 'c-rail', connectorB: 'c-car', value: 10 },
    ],
    joints: [
      { id: 'j-slide', kind: 'prismatic', mateId: 'm-slide', min: 0, max: 100, initial: 10 },
    ],
  };
}

describe('assembly-dsl-bindings (#4419)', () => {
  it('applies parameter bindings to instance transforms, mates, and joints', async t => {
    const { applyAssemblyParameters, diffAssemblyDslSpecs } = await loadSource(t, 'src/assembly-dsl-bindings.ts');
    const prev = sampleSpec();
    const next = applyAssemblyParameters(
      prev,
      [{ name: 'travel', value: 35, min: 0, max: 100, unit: 'mm' }],
      [
        { targetKind: 'instance-position', targetId: 'carriage', axis: 0, parameter: 'travel', scale: 1, offset: 5 },
        { targetKind: 'mate-value', targetId: 'm-slide', parameter: 'travel' },
        { targetKind: 'joint-initial', targetId: 'j-slide', parameter: 'travel' },
      ],
    );
    assert.deepEqual(next.instances[1].transform?.position, [40, 0, 0]);
    assert.equal(next.mates[0].value, 35);
    assert.equal(next.joints[0].initial, 35);

    const diff = diffAssemblyDslSpecs(prev, next);
    assert.deepEqual(diff.changedInstances, ['carriage']);
    assert.deepEqual(diff.changedMates, ['m-slide']);
    assert.deepEqual(diff.changedJoints, ['j-slide']);
    assert.deepEqual(diff.addedInstances, []);
    assert.deepEqual(diff.removedInstances, []);
  });

  it('rejects out-of-range parameters and unknown targets', async t => {
    const { applyAssemblyParameters } = await loadSource(t, 'src/assembly-dsl-bindings.ts');
    const spec = sampleSpec();
    assert.throws(
      () => applyAssemblyParameters(spec, [{ name: 'travel', value: 120, max: 100 }], []),
      /exceeds max/,
    );
    assert.throws(
      () =>
        applyAssemblyParameters(
          spec,
          [{ name: 'travel', value: 10 }],
          [{ targetKind: 'mate-value', targetId: 'missing', parameter: 'travel' }],
        ),
      /unknown mateId/,
    );
  });
});
