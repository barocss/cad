import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createBoxBrep } from '@barocss/cad/api';
import {
  normalizeFeaBoundaryInput,
  normalizeFeaMaterialInput,
  resolveOptionalPoissonsRatio,
  resolvePoissonsRatio,
} from '../src/analysis/material-input.ts';
import {
  generateHexBoxFeaMesh,
  solveStructuralFea3D,
  voxelizeBrepToHexFeaMesh,
} from '../src/analysis/structural-fea.ts';
import {
  solveLinearBuckling,
  solveStructuralModal,
} from '../src/analysis/modal-buckling-fea.ts';
import {
  beamSectionRectangle,
  solveSpaceFrame3D,
} from '../src/structural/space-frame-dsm.ts';
import { evaluateWorkholdingElasticDeflection } from '../src/analysis/workholding-fixture.ts';
import { exportCalculixDeck } from '../src/analysis/solver-bridge.ts';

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

  it('wires poissonRatio/poissonsRatio and boundary aliases into structural, modal, buckling, frame, workholding, and solver-bridge APIs', () => {
    assert.equal(resolveOptionalPoissonsRatio(undefined, 0.3), 0.3);
    assert.equal(resolveOptionalPoissonsRatio({}, 0.3), 0.3);
    assert.equal(resolveOptionalPoissonsRatio({ poissonsRatio: 0.28 }, 0.3), 0.28);
    assert.throws(() => resolveOptionalPoissonsRatio({ poissonRatio: 0.28, poissonsRatio: 0.31 }, 0.3), /conflicting/);

    const { mesh, boundaryNodes } = generateHexBoxFeaMesh([[0, 0, 0], [80, 12, 12]], [4, 1, 1]);
    const supports = boundaryNodes.minX.map(nodeIndex => ({ nodeIndex }));
    const tipLoads = boundaryNodes.maxX.map(nodeIndex => ({
      nodeIndex,
      forceN: [-50, 0, -25] as const,
    }));

    const matCanonical = {
      id: 'steel',
      name: 'Steel',
      youngsModulusMPa: 200_000,
      poissonsRatio: 0.28,
      yieldStrengthMPa: 250,
      densityKgPerM3: 7850,
    };
    const matAlias = {
      youngsModulusMPa: 200_000,
      poissonRatio: 0.28,
      yieldStrengthMPa: 250,
      densityKgPerM3: 7850,
    };

    const feaCanonical = solveStructuralFea3D({
      mesh,
      material: matCanonical,
      constraints: supports,
      loads: tipLoads,
    });
    const feaAlias = solveStructuralFea3D({
      mesh,
      material: matAlias,
      fixedConstraints: supports,
      referenceLoads: tipLoads,
    });
    assert.ok(Math.abs(feaCanonical.maxDisplacementMM - feaAlias.maxDisplacementMM) < 1e-9);
    assert.ok(Math.abs(feaCanonical.maxVonMisesMPa - feaAlias.maxVonMisesMPa) < 1e-9);

    assert.throws(
      () => solveStructuralFea3D({
        mesh,
        material: { ...matCanonical, poissonRatio: 0.35 },
        constraints: supports,
        loads: tipLoads,
      }),
      /conflicting poissonsRatio/,
    );
    assert.throws(
      () => solveStructuralFea3D({
        mesh,
        material: matCanonical,
        constraints: supports,
        fixedConstraints: supports,
        loads: tipLoads,
      }),
      /not both/,
    );
    assert.throws(
      () => solveStructuralFea3D({
        mesh,
        material: matCanonical,
        constraints: supports,
        loads: tipLoads,
        referenceLoads: tipLoads,
      }),
      /not both/,
    );

    const modalCanonical = solveStructuralModal({
      mesh,
      material: matCanonical,
      fixedConstraints: supports,
      modeCount: 2,
    });
    const modalAlias = solveStructuralModal({
      mesh,
      material: matAlias,
      constraints: supports,
      modeCount: 2,
    });
    assert.ok(Math.abs(modalCanonical.modes[0].frequencyHz - modalAlias.modes[0].frequencyHz) < 1e-6);

    const axialLoads = boundaryNodes.maxX.map(nodeIndex => ({
      nodeIndex,
      forceN: [-100, 0, 0] as const,
    }));
    const buckleCanonical = solveLinearBuckling({
      mesh,
      material: matCanonical,
      fixedConstraints: supports,
      referenceLoads: axialLoads,
      modeCount: 1,
    });
    const buckleAlias = solveLinearBuckling({
      mesh,
      material: matAlias,
      constraints: supports,
      loads: axialLoads,
      modeCount: 1,
    });
    assert.ok(Math.abs(buckleCanonical.criticalLoadFactor - buckleAlias.criticalLoadFactor) < 1e-6);

    const sec = beamSectionRectangle(20, 20);
    const frameCanonical = solveSpaceFrame3D({
      nodes: [
        { id: 'n0', position: [0, 0, 0], support: { tx: true, ty: true, tz: true, rx: true, ry: true, rz: true } },
        { id: 'n1', position: [200, 0, 0], forceN: [0, -100, 0] },
      ],
      members: [{ id: 'm1', startNode: 'n0', endNode: 'n1', section: sec, material: { youngsModulusMPa: 200_000, poissonRatio: 0.29 } }],
    });
    const frameAlias = solveSpaceFrame3D({
      nodes: [
        { id: 'n0', position: [0, 0, 0], support: { tx: true, ty: true, tz: true, rx: true, ry: true, rz: true } },
        { id: 'n1', position: [200, 0, 0], forceN: [0, -100, 0] },
      ],
      members: [{ id: 'm1', startNode: 'n0', endNode: 'n1', section: sec, material: { youngsModulusMPa: 200_000, poissonsRatio: 0.29 } }],
    });
    assert.ok(Math.abs(frameCanonical.maxDisplacementMM - frameAlias.maxDisplacementMM) < 1e-9);
    assert.throws(
      () => solveSpaceFrame3D({
        nodes: [
          { id: 'n0', position: [0, 0, 0], support: { tx: true, ty: true, tz: true, rx: true, ry: true, rz: true } },
          { id: 'n1', position: [200, 0, 0], forceN: [0, -100, 0] },
        ],
        members: [{ id: 'm1', startNode: 'n0', endNode: 'n1', section: sec, material: { youngsModulusMPa: 200_000, poissonRatio: 0.29, poissonsRatio: 0.33 } }],
      }),
      /conflicting/,
    );

    const whCanonical = evaluateWorkholdingElasticDeflection(
      { minX: 0, maxX: 100, minY: 0, maxY: 60 },
      4,
      [[10, 10], [90, 10], [50, 50]],
      [{ posXY: [50, 30], forceN: 200 }],
      { poissonRatio: 0.31 },
    );
    const whAlias = evaluateWorkholdingElasticDeflection(
      { minX: 0, maxX: 100, minY: 0, maxY: 60 },
      4,
      [[10, 10], [90, 10], [50, 50]],
      [{ posXY: [50, 30], forceN: 200 }],
      { poissonsRatio: 0.31 },
    );
    assert.ok(Math.abs(whCanonical.maxDeflectionMM - whAlias.maxDeflectionMM) < 1e-12);

    const deck = exportCalculixDeck({
      mesh,
      material: matAlias,
      fixedConstraints: supports,
      nodalLoads: tipLoads,
    });
    assert.ok(deck.files[deck.entryFile].includes('0.28'));
  });

  it('supports both positional and options-object overloads on voxelizeBrepToHexFeaMesh', () => {
    const box = createBoxBrep(20, 10, 10);
    const positional = voxelizeBrepToHexFeaMesh(box, 5, { minAxisDivisions: 2 });
    const byOptions = voxelizeBrepToHexFeaMesh(box, { targetVoxelSizeMM: 5, minAxisDivisions: 2 });
    assert.equal(byOptions.mesh.elementCount, positional.mesh.elementCount);
    assert.equal(byOptions.mesh.nodeCount, positional.mesh.nodeCount);

    assert.throws(
      () => voxelizeBrepToHexFeaMesh(box, { targetVoxelSizeMM: 5 } as never, { minAxisDivisions: 2 }),
      /not both/,
    );
    assert.throws(() => voxelizeBrepToHexFeaMesh(box, null as never), RangeError);
    assert.throws(() => voxelizeBrepToHexFeaMesh(box, { targetVoxelSizeMM: Number.NaN }), RangeError);

    // Own prototype-polluting keys must be rejected across material, boundary, and voxel options
    const poisonedMat = JSON.parse('{"youngsModulusMPa":200000,"poissonRatio":0.3,"__proto__":{"polluted":true}}');
    const poisonedBoundary = JSON.parse('{"constraints":[],"loads":[],"constructor":{"polluted":true}}');
    const poisonedVoxel = JSON.parse('{"targetVoxelSizeMM":5,"__proto__":{"polluted":true}}');
    const poisonedVoxelOpt = JSON.parse('{"minAxisDivisions":2,"prototype":{"polluted":true}}');
    assert.throws(() => resolvePoissonsRatio(poisonedMat), /forbidden property key/);
    assert.throws(() => resolveOptionalPoissonsRatio(poisonedMat, 0.3), /forbidden property key/);
    assert.throws(() => normalizeFeaMaterialInput(poisonedMat), /forbidden property key/);
    assert.throws(() => normalizeFeaBoundaryInput(poisonedBoundary), /forbidden property key/);
    assert.throws(() => voxelizeBrepToHexFeaMesh(box, poisonedVoxel), /forbidden property key/);
    assert.throws(() => voxelizeBrepToHexFeaMesh(box, 5, poisonedVoxelOpt), /forbidden property key/);
  });
});
