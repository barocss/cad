import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeFeaBoundaryInput,
  normalizeFeaMaterialInput,
  resolvePoissonsRatio,
} from '../src/analysis/material-input.ts';

describe('FEA input alias normalization (#4802)', () => {
  it('accepts both poissonsRatio and poissonRatio aliases and rejects conflicts', () => {
    assert.equal(resolvePoissonsRatio({ poissonsRatio: 0.33 }), 0.33);
    assert.equal(resolvePoissonsRatio({ poissonRatio: 0.3 }), 0.3);
    assert.equal(resolvePoissonsRatio({ poissonsRatio: 0.29, poissonRatio: 0.29 }), 0.29);

    assert.throws(
      () => resolvePoissonsRatio({ poissonsRatio: 0.3, poissonRatio: 0.25 }),
      /conflicting poissonsRatio/,
    );
    assert.throws(() => resolvePoissonsRatio({}), /finite in \(-1, 0\.5\)/);
    assert.throws(() => resolvePoissonsRatio({ poissonRatio: 0.5 }), /finite in \(-1, 0\.5\)/);
  });

  it('normalizes material fields and validates positive moduli', () => {
    const mat = normalizeFeaMaterialInput({
      id: 'steel',
      name: 'Steel A36',
      youngsModulusMPa: 200_000,
      poissonRatio: 0.26,
      yieldStrengthMPa: 250,
      densityKgPerM3: 7850,
    });
    assert.equal(mat.poissonsRatio, 0.26);
    assert.equal(mat.poissonRatio, 0.26);
    assert.equal(mat.youngsModulusMPa, 200_000);

    assert.throws(
      () =>
        normalizeFeaMaterialInput({
          youngsModulusMPa: 0,
          poissonRatio: 0.3,
        }),
      /youngsModulusMPa must be finite and positive/,
    );
  });

  it('normalizes constraints/fixedConstraints and loads/referenceLoads aliases', () => {
    const fromStructural = normalizeFeaBoundaryInput({
      constraints: [{ nodeIndex: 0 }],
      loads: [{ nodeIndex: 1, forceN: [0, 0, -10] }],
    });
    assert.equal(fromStructural.constraints.length, 1);
    assert.equal(fromStructural.loads.length, 1);

    const fromBuckling = normalizeFeaBoundaryInput({
      fixedConstraints: [{ nodeIndex: 2 }],
      referenceLoads: [{ nodeIndex: 3, forceN: [0, 0, -1] }],
    });
    assert.equal(fromBuckling.constraints.length, 1);
    assert.equal(fromBuckling.loads.length, 1);

    assert.throws(
      () =>
        normalizeFeaBoundaryInput({
          constraints: [],
          fixedConstraints: [],
        }),
      /not both/,
    );
    assert.throws(
      () =>
        normalizeFeaBoundaryInput({
          loads: [],
          referenceLoads: [],
        }),
      /not both/,
    );
  });
});
