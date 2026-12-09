import test from 'node:test';
import assert from 'node:assert/strict';
import { starterDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import { buildAutoCantileverStudy, solveStudioSimulation } from '../src/viewport/simulationFea';

test('#2094 FEA scalar map legend ceiling aligns with solver maxVonMisesMPa and maxDisplacementMM', () => {
  const doc = starterDoc();
  const ev = evaluateDoc(doc, 1, 8, false);
  assert.ok(ev.ok && ev.bodies.length >= 1);

  const study = buildAutoCantileverStudy(ev.bodies);
  assert.ok(study, 'expected auto cantilever study for starter bracket');

  const stressOut = solveStudioSimulation(ev.bodies, { ...study, displayField: 'vonMises' });
  assert.equal(stressOut.ok, true);
  if (stressOut.ok) {
    assert.ok(
      stressOut.scalarMaps[0].range[1] >= stressOut.fea.maxVonMisesMPa - 1e-9,
      `legend max (${stressOut.scalarMaps[0].range[1]}) must be >= solver maxVonMisesMPa (${stressOut.fea.maxVonMisesMPa})`,
    );
  }

  const dispOut = solveStudioSimulation(ev.bodies, { ...study, displayField: 'displacement' });
  assert.equal(dispOut.ok, true);
  if (dispOut.ok) {
    assert.ok(
      dispOut.scalarMaps[0].range[1] >= dispOut.fea.maxDisplacementMM - 1e-9,
      `legend max (${dispOut.scalarMaps[0].range[1]}) must be >= solver maxDisplacementMM (${dispOut.fea.maxDisplacementMM})`,
    );
  }
});
