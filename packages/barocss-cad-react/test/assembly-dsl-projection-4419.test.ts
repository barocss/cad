import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  capturePublishedElements,
  updateInContextProjections,
} from '../src/assembly-dsl-projection.ts';
import type { AssemblyDslSpec } from '../src/assembly-dsl.ts';

function approxEqual(actual: number, expected: number, eps = 1e-6): void {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `Expected ${actual} to be within ${eps} of ${expected}`,
  );
}

describe('assembly-dsl-projection (#4419)', () => {
  it('captures world-space origins and normals across parent-child transforms and omits suppressed instances', () => {
    const spec: AssemblyDslSpec = {
      version: 1,
      name: 'BracketAsm',
      instances: [
        {
          id: 'base',
          partId: 'part-base',
          name: 'Base',
          transform: { position: [10, 0, 0], rotationDeg: [0, 0, 90] },
        },
        {
          id: 'arm',
          partId: 'part-arm',
          parentId: 'base',
          transform: { position: [5, 0, 2], rotationDeg: [0, 0, 0] },
        },
        {
          id: 'hidden',
          partId: 'part-hidden',
          suppressed: true,
        },
      ],
      connectors: [
        {
          id: 'pin',
          instanceId: 'arm',
          origin: [0, 1, 0],
          normal: [1, 0, 0],
          label: 'PinAxis',
        },
        {
          id: 'hidden-conn',
          instanceId: 'hidden',
          origin: [0, 0, 0],
          normal: [0, 0, 1],
        },
      ],
      mates: [],
      joints: [],
    };

    const snaps = capturePublishedElements(spec, 1);
    assert.equal(snaps.length, 3);
    assert.deepEqual(
      snaps.map((s) => s.id),
      ['connector:pin', 'instance:arm', 'instance:base'],
    );

    const pin = snaps[0];
    approxEqual(pin.worldOrigin[0], 9);
    approxEqual(pin.worldOrigin[1], 5);
    approxEqual(pin.worldOrigin[2], 2);
    approxEqual(pin.worldNormal[0], 0);
    approxEqual(pin.worldNormal[1], 1);
    approxEqual(pin.worldNormal[2], 0);
    assert.equal(pin.label, 'PinAxis');
  });

  it('classifies unchanged, updated, stale, and missing projection references with offset', () => {
    const v1: AssemblyDslSpec = {
      version: 1,
      name: 'Clamp',
      instances: [
        { id: 'a', partId: 'p1', transform: { position: [0, 0, 0], rotationDeg: [0, 0, 0] } },
        { id: 'b', partId: 'p2', transform: { position: [10, 0, 0], rotationDeg: [0, 0, 0] } },
        { id: 'c', partId: 'p3', transform: { position: [20, 0, 0], rotationDeg: [0, 0, 0] } },
      ],
      connectors: [],
      mates: [],
      joints: [],
    };
    const v2: AssemblyDslSpec = {
      version: 1,
      name: 'Clamp',
      instances: [
        { id: 'a', partId: 'p1', transform: { position: [0, 0, 0], rotationDeg: [0, 0, 0] } },
        { id: 'b', partId: 'p2', transform: { position: [15, 0, 0], rotationDeg: [0, 0, 0] } },
        { id: 'c', partId: 'p3', suppressed: true },
      ],
      connectors: [],
      mates: [],
      joints: [],
    };

    const prev = capturePublishedElements(v1, 1);
    const next = capturePublishedElements(v2, 2);

    const report = updateInContextProjections(
      [
        { id: 'ref-a-sync', targetInstanceId: 't1', sourceElementId: 'instance:a', revision: 2 },
        { id: 'ref-a-stale', targetInstanceId: 't2', sourceElementId: 'instance:a', revision: 1 },
        {
          id: 'ref-b-moved',
          targetInstanceId: 't3',
          sourceElementId: 'instance:b',
          offset: [0, 2, 0],
          revision: 1,
        },
        { id: 'ref-c-gone', targetInstanceId: 't4', sourceElementId: 'instance:c', revision: 1 },
      ],
      prev,
      next,
      2,
    );

    assert.equal(report.unchangedCount, 1);
    assert.equal(report.staleCount, 1);
    assert.equal(report.updatedCount, 1);
    assert.equal(report.missingCount, 1);
    assert.equal(report.hasDrift, true);

    const moved = report.entries.find((e) => e.refId === 'ref-b-moved');
    assert.equal(moved?.status, 'updated');
    assert.deepEqual(moved?.worldOrigin, [15, 2, 0]);

    const gone = report.entries.find((e) => e.refId === 'ref-c-gone');
    assert.equal(gone?.status, 'missing');
    assert.equal(gone?.worldOrigin, null);
  });

  it('rejects duplicate ids, invalid revisions, and hierarchy cycles', () => {
    const cyclic: AssemblyDslSpec = {
      version: 1,
      name: 'Cycle',
      instances: [
        { id: 'a', partId: 'p1', parentId: 'b' },
        { id: 'b', partId: 'p2', parentId: 'a' },
      ],
      connectors: [],
      mates: [],
      joints: [],
    };
    assert.throws(() => capturePublishedElements(cyclic, 1), /Cycle detected/);
    assert.throws(() => capturePublishedElements({ ...cyclic, instances: [] }, -1), /non-negative integer/);
    assert.throws(
      () =>
        updateInContextProjections(
          [
            { id: 'dup', targetInstanceId: 't1', sourceElementId: 'x', revision: 0 },
            { id: 'dup', targetInstanceId: 't2', sourceElementId: 'x', revision: 0 },
          ],
          [],
          [],
          1,
        ),
      /Duplicate projection ref id/,
    );
  });
});
