import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  generateHexBoxFeaMesh,
  selectFeaNodesOnPlane,
  solveStructuralFea3D,
  type FeaSolveInput,
} from '../src/analysis/structural-fea.ts';
import {
  solveLinearBuckling,
  solveStructuralModal,
} from '../src/analysis/modal-buckling-fea.ts';

const baseMaterial = {
  youngsModulusMPa: 210000,
  poissonsRatio: 0.3,
  densityKgPerM3: 7850,
  yieldStrengthMPa: 250,
};

describe('solveStructuralFea3D input guards (#4801)', () => {
  it('throws RangeError instead of raw TypeError when constraints is missing or not an array', () => {
    const { mesh } = generateHexBoxFeaMesh([[0, 0, 0], [100, 20, 20]], [2, 1, 1]);

    assert.throws(
      () =>
        solveStructuralFea3D({
          mesh,
          material: baseMaterial,
          loads: [{ nodeIndex: 0, forceN: [0, 0, -100] }],
        } as unknown as FeaSolveInput),
      /FEA constraints must be an array/,
    );

    assert.throws(
      () =>
        solveStructuralFea3D({
          mesh,
          material: baseMaterial,
          constraints: {} as unknown as FeaSolveInput['constraints'],
        }),
      /FEA constraints must be an array/,
    );
  });

  it('throws RangeError when loads is not an array or contains invalid entries', () => {
    const { mesh } = generateHexBoxFeaMesh([[0, 0, 0], [100, 20, 20]], [2, 1, 1]);

    assert.throws(
      () =>
        solveStructuralFea3D({
          mesh,
          material: baseMaterial,
          constraints: [],
          loads: 'invalid' as unknown as FeaSolveInput['loads'],
        }),
      /FEA loads must be an array/,
    );

    assert.throws(
      () =>
        solveStructuralFea3D({
          mesh,
          material: baseMaterial,
          constraints: [],
          loads: [{ nodeIndex: 0, forceN: undefined as unknown as [number, number, number] }],
        }),
      /FEA loads\[0\]\.forceN needs three finite components/,
    );
  });

  it('#5163: selectFeaNodesOnPlane rejects invalid vectors/tolMM and modal/buckling reject empty fixedConstraints upfront', () => {
    const { mesh } = generateHexBoxFeaMesh([[0, 0, 0], [100, 20, 20]], [2, 1, 1]);

    assert.throws(() => selectFeaNodesOnPlane(mesh, [Number.NaN, 0, 0], [1, 0, 0]), RangeError);
    assert.throws(() => selectFeaNodesOnPlane(mesh, [0, 0, 0], [0, 0, 0]), RangeError);
    assert.throws(() => selectFeaNodesOnPlane(mesh, [0, 0, 0], [Number.NaN, 0, 1]), RangeError);
    assert.throws(() => selectFeaNodesOnPlane(mesh, [0, 0, 0], [1, 0, 0], -0.1), RangeError);
    assert.throws(() => selectFeaNodesOnPlane(mesh, [0, 0, 0], [1, 0, 0], Number.NaN), RangeError);

    assert.throws(
      () => solveStructuralModal({ mesh, material: baseMaterial, fixedConstraints: [] }),
      RangeError,
    );
    assert.throws(
      () => solveLinearBuckling({
        mesh,
        material: baseMaterial,
        fixedConstraints: [],
        referenceLoads: [{ nodeIndex: 0, forceN: [-100, 0, 0] }],
      }),
      RangeError,
    );
  });
});
