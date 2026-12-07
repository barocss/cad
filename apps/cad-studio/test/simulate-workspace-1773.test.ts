import test from 'node:test';
import assert from 'node:assert/strict';
import { rectanglePart, withNode, type SimulationStudyDoc, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc, defaultSimulationStudy, checkDocumentSimulation } from '@barocss/cad-model/engine';
import { readStudioDoc } from '@barocss/cad-model/engine/migrate';
import { resolveInspectorSurface } from '../src/app/workspaceIa';
import {
  buildAutoCantileverStudy,
  resolveSimulationFace,
  solveStudioSimulation,
} from '../src/viewport/simulationFea';

function makeBracketDoc(): StudioDoc {
  const base = rectanglePart(64, 32, 8);
  return withNode(base, {
    kind: 'hole',
    parent: { node: 1, side: 'solid' },
    center: [32, 16],
    radius: 4,
  });
}

test('StudioDoc.simulation validates and survives .bcad JSON save/open round-trip', () => {
  const base = makeBracketDoc();
  const study: SimulationStudyDoc = {
    ...defaultSimulationStudy(),
    material: 'steel-a36',
    fixedFaces: [{ bodyKey: 'b2', face: 'n1.side0', centroid: [0, 16, 4], normal: [-1, 0, 0] }],
    loads: [{
      id: 'load-tip',
      target: { bodyKey: 'b2', face: 'n1.side2', centroid: [64, 16, 4], normal: [1, 0, 0] },
      magnitudeN: 400,
      direction: '-z',
    }],
    targetSafetyFactor: 2.5,
    displayField: 'vonMises',
    meshDivisions: 10,
  };
  const saved = JSON.stringify({ ...base, simulation: study });
  const loaded = readStudioDoc(saved);
  assert.ok('doc' in loaded, JSON.stringify(loaded));
  assert.deepEqual(loaded.doc.simulation, study);

  // Invalid negative force magnitude is rejected cleanly
  const bad = checkDocumentSimulation({
    simulation: {
      ...study,
      loads: [{ ...study.loads[0], magnitudeN: -10 }],
    },
  });
  assert.ok(bad.length > 0, 'negative force must fail validation');
});

test('Simulate workspace resolves inspector surface cleanly and solves live B-Rep FEA with 3D WebGPU ScalarMaps', () => {
  const surface = resolveInspectorSurface({
    workspace: 'Simulate',
    hasActiveCommand: false,
    stepAsk: false,
    routePanelOpen: false,
    hasInsetReview: false,
    hasMidpointReview: false,
    sketching: false,
    bomOpen: false,
    rebuildOpen: false,
    variantsOpen: false,
    libraryOpen: false,
    hasMeasurement: false,
    hasCutDraft: false,
    cageActive: false,
    skeletonActive: false,
    hasBridgeActive: false,
    hasDirectFillActive: false,
    hasDirectSelection: false,
    hasInterference: false,
    stepsShown: false,
    hasNestedPart: false,
    instanceSelectionCount: 0,
    hasAssemblyDraft: false,
    roboticsPackActive: false,
    hasJointTree: false,
    clearanceActive: false,
  });
  assert.equal(surface, 'simulate');

  const doc = makeBracketDoc();
  const evaluated = evaluateDoc(doc, 1);
  assert.ok(evaluated.ok, JSON.stringify(!evaluated.ok && evaluated.error));
  assert.ok(evaluated.bodies.length > 0);

  const study = buildAutoCantileverStudy(evaluated.bodies);
  assert.ok(study !== null);
  assert.equal(study.fixedFaces.length, 1);
  assert.equal(study.loads.length, 1);

  // Face resolution finds the exact live DisplayFace
  const fixedFace = resolveSimulationFace(evaluated.bodies[0], study.fixedFaces[0]);
  assert.ok(fixedFace !== null);
  assert.equal(fixedFace.name, study.fixedFaces[0].face);

  // Solve for all 3 display fields (Von Mises, Safety Factor, Displacement)
  for (const field of ['vonMises', 'safetyFactor', 'displacement'] as const) {
    const out = solveStudioSimulation(evaluated.bodies, { ...study, displayField: field, meshDivisions: 8 });
    assert.ok(out.ok, JSON.stringify(out));
    assert.equal(out.fea.converged, true);
    assert.ok(out.elementCount >= 8, `expected >= 8 H8 elements, got ${out.elementCount}`);
    assert.ok(out.fea.maxVonMisesMPa > 0, 'expected positive Von Mises stress');
    assert.ok(out.fea.maxDisplacementMM > 0, 'expected positive tip displacement');
    assert.ok(out.reactionBalanceErrN < 1e-1, `expected equilibrium error < 0.1 N, got ${out.reactionBalanceErrN}`);
    assert.equal(out.scalarMaps.length, 1);
    const map = out.scalarMaps[0];
    assert.equal(map.per, 'triangle');
    assert.ok(map.mesh && map.mesh.indices.length > evaluated.bodies[0].mesh.indices.length, 'expected refined display mesh');
    assert.equal(map.values.length, map.mesh.indices.length / 3);
    assert.ok(map.values.every(v => Number.isFinite(v)), 'all scalar map values must be finite');
    if (field === 'vonMises') assert.equal(map.unit, 'MPa');
    if (field === 'safetyFactor') assert.equal(map.unit, 'SF');
    if (field === 'displacement') assert.equal(map.unit, 'mm');
  }
});

test('Auto-Setup & voxelizer converge cleanly on thin-walled axisymmetric ring housings with bolt holes', () => {
  const circleHole = (cx: number, cy: number, r: number) => [
    { kind: 'arc' as const, start: [cx + r, cy] as [number, number], end: [cx - r, cy] as [number, number], center: [cx, cy] as [number, number], direction: 'ccw' as const },
    { kind: 'arc' as const, start: [cx - r, cy] as [number, number], end: [cx + r, cy] as [number, number], center: [cx, cy] as [number, number], direction: 'ccw' as const },
  ];
  const ringHousing: StudioDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    nodes: [
      {
        kind: 'sketch',
        profile: 'circle',
        center: [0, 0],
        radius: 61,
        holes: [
          circleHole(0, 0, 7),
          circleHole(56, 0, 3),
          circleHole(0, 56, 3),
          circleHole(-56, 0, 3),
          circleHole(0, -56, 3),
        ],
      },
      { kind: 'extrude', sketch: 0, height: 6 },
      {
        kind: 'sketch',
        plane: { origin: [0, 0, 6], normal: [0, 0, 1], xAxis: [1, 0, 0] },
        profile: 'circle',
        center: [0, 0],
        radius: 61,
        holes: [
          circleHole(0, 0, 51),
          circleHole(56, 0, 3),
          circleHole(0, 56, 3),
          circleHole(-56, 0, 3),
          circleHole(0, -56, 3),
        ],
      },
      { kind: 'extrude', sketch: 2, height: 18 },
      { kind: 'union', left: { node: 1, side: 'solid' }, right: { node: 3, side: 'solid' } },
    ],
    outputs: { b1: { node: 4, side: 'solid' } },
  };

  const evaluated = evaluateDoc(ringHousing);
  assert.equal(evaluated.bodies.length, 1);
  const study = buildAutoCantileverStudy(evaluated.bodies);
  assert.ok(study, 'auto-setup must build a study for ring housing');
  assert.ok(!/\.hole\d*\./i.test(study.fixedFaces[0].face), `fixed face should avoid tiny bolt holes, got ${study.fixedFaces[0].face}`);
  assert.ok(!/\.hole\d*\./i.test(study.loads[0].target.face), `load face should avoid tiny bolt holes, got ${study.loads[0].target.face}`);

  const out = solveStudioSimulation(evaluated.bodies, { ...study, meshDivisions: 10 });
  assert.ok(out.ok, JSON.stringify(out));
  assert.equal(out.fea.converged, true, 'ring housing FEA must converge cleanly');
  assert.ok(out.elementCount >= 40, `expected >= 40 H8 elements for ring housing, got ${out.elementCount}`);
  assert.ok(out.fea.maxDisplacementMM > 0 && out.fea.maxDisplacementMM < 1, `expected physical displacement < 1 mm, got ${out.fea.maxDisplacementMM}`);
  assert.ok(out.fea.maxVonMisesMPa > 0 && out.fea.maxVonMisesMPa < 50, `expected physical Von Mises < 50 MPa, got ${out.fea.maxVonMisesMPa}`);
  assert.ok(out.reactionBalanceErrN < 1.0, `expected equilibrium error < 1 N, got ${out.reactionBalanceErrN}`);
});
