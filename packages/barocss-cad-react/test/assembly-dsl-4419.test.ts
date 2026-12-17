import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAssemblyDslSummary,
  parseAssemblyDsl,
  serializeAssemblyDsl,
  validateAssemblyDsl,
  type AssemblyDslSpec,
} from '../src/assembly-dsl.ts';

function sampleSpec(): AssemblyDslSpec {
  return {
    version: 1,
    name: 'hinge-assembly',
    instances: [
      { id: 'base', partId: 'bracket-a', transform: { position: [0, 0, 0], rotationDeg: [0, 0, 0] } },
      { id: 'arm', partId: 'bracket-b', parentId: 'base', transform: { position: [20, 0, 0], rotationDeg: [0, 0, 45] } },
    ],
    connectors: [
      { id: 'c-base', instanceId: 'base', origin: [20, 0, 0], normal: [0, 0, 1] },
      { id: 'c-arm', instanceId: 'arm', origin: [0, 0, 0], normal: [0, 0, 1] },
    ],
    mates: [
      { id: 'm-pin', kind: 'concentric', connectorA: 'c-base', connectorB: 'c-arm' },
    ],
    joints: [
      { id: 'j-hinge', kind: 'revolute', mateId: 'm-pin', min: -90, max: 90, initial: 0 },
    ],
  };
}

describe('assembly-dsl (#4419)', () => {
  it('round-trips valid assembly DSL JSON losslessly', () => {
    const spec = sampleSpec();
    const json = serializeAssemblyDsl(spec);
    const parsed = parseAssemblyDsl(json);
    assert.deepEqual(parsed, spec);
  });

  it('builds topological order and hierarchy summary', () => {
    const summary = buildAssemblyDslSummary(sampleSpec());
    assert.deepEqual(summary.orderedInstanceIds, ['base', 'arm']);
    assert.equal(summary.instanceCount, 2);
    assert.equal(summary.connectorCount, 2);
    assert.equal(summary.mateCount, 1);
    assert.equal(summary.jointCount, 1);
    assert.equal(summary.maxDepth, 2);
  });

  it('rejects hierarchy cycles, unknown references, and invalid joint limits', () => {
    const cyclic: AssemblyDslSpec = {
      ...sampleSpec(),
      instances: [
        { id: 'a', partId: 'p', parentId: 'b' },
        { id: 'b', partId: 'p', parentId: 'a' },
      ],
    };
    assert.throws(() => validateAssemblyDsl(cyclic), /Cycle detected/);

    const badJoint: AssemblyDslSpec = {
      ...sampleSpec(),
      joints: [{ id: 'j-bad', kind: 'revolute', mateId: 'm-pin', min: 10, max: 5 }],
    };
    assert.throws(() => validateAssemblyDsl(badJoint), /exceeds max/);

    const badConn: AssemblyDslSpec = {
      ...sampleSpec(),
      connectors: [
        { id: 'c-base', instanceId: 'missing', origin: [0, 0, 0], normal: [0, 0, 1] },
        { id: 'c-arm', instanceId: 'arm', origin: [0, 0, 0], normal: [0, 0, 1] },
      ],
    };
    assert.throws(() => validateAssemblyDsl(badConn), /unknown instanceId/);
  });
});
