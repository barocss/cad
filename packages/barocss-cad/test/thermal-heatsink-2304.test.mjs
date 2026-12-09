import test from 'node:test';
import assert from 'node:assert/strict';

import {
  solveThermalResistanceNetwork,
  analyzeHeatSinkFinArray,
  optimizeHeatSinkFinCount,
} from '../dist/index.js';

test('Steady-State Thermal Resistance Network: exact parallel-series IC junction temperature, heat split & energy conservation', () => {
  // IC Junction (25 W) -> Case (R_jc = 0.5) -> parallel:
  //   Path A (Heatsink): TIM (0.4) -> SinkBase -> Ambient (1.6) => R_A = 2.0 C/W
  //   Path B (PCB):      Case -> Ambient (8.0 C/W)
  // Exact R_par = (2*8)/(2+8) = 1.6 C/W; T_case = 25 + 25*1.6 = 65 C; T_j = 65 + 25*0.5 = 77.5 C
  const res = solveThermalResistanceNetwork({
    nodes: [
      { id: 'junction', heatLoadW: 25, maxAllowedTempC: 105 },
      { id: 'case' },
      { id: 'sink' },
      { id: 'ambient', fixedTempC: 25 },
    ],
    branches: [
      { id: 'jc', fromNodeId: 'junction', toNodeId: 'case', resistanceCPerW: 0.5 },
      { id: 'tim', fromNodeId: 'case', toNodeId: 'sink', resistanceCPerW: 0.4 },
      { id: 'sa', fromNodeId: 'sink', toNodeId: 'ambient', resistanceCPerW: 1.6 },
      { id: 'pcb', fromNodeId: 'case', toNodeId: 'ambient', resistanceCPerW: 8.0 },
    ],
  });

  const jNode = res.nodes.find(n => n.id === 'junction');
  const cNode = res.nodes.find(n => n.id === 'case');
  const sNode = res.nodes.find(n => n.id === 'sink');
  const timBr = res.branches.find(b => b.id === 'tim');
  const pcbBr = res.branches.find(b => b.id === 'pcb');
  assert.ok(jNode && cNode && sNode && timBr && pcbBr);

  assert.ok(Math.abs(jNode.temperatureC - 77.5) < 1e-9);
  assert.ok(Math.abs(cNode.temperatureC - 65.0) < 1e-9);
  assert.ok(Math.abs(sNode.temperatureC - 57.0) < 1e-9); // 25 + 20 W * 1.6 C/W = 57 C
  assert.ok(Math.abs(timBr.heatFlowW - 20.0) < 1e-9);
  assert.ok(Math.abs(pcbBr.heatFlowW - 5.0) < 1e-9);
  assert.ok(Math.abs((jNode.thermalMarginC ?? 0) - 27.5) < 1e-9);
  assert.equal(res.hottestNodeId, 'junction');
  assert.equal(res.passesAllThermalLimits, true);
  assert.ok(res.energyBalanceResidualW < 1e-12);
});

test('Extruded Plate-Fin & Pin-Fin Heat Sink: Elenbaas natural-convection interior optimum, forced convection & conductivity sensitivity', () => {
  // 1. Natural convection 100 x 100 mm vertical plate-fin heatsink: Elenbaas correlation has a strict interior fin-count optimum
  const optNat = optimizeHeatSinkFinCount(
    {
      baseWidthMM: 100,
      baseLengthMM: 100,
      baseThicknessMM: 5,
      finHeightMM: 30,
      finThicknessMM: 1.5,
      material: 'aluminum-6063',
      convectionMode: 'natural',
      heatLoadW: 30,
      ambientTempC: 25,
    },
    { minFins: 4, maxFins: 28, minFinGapMM: 1.5 },
  );

  // Optimal fin count must lie strictly inside [5..25] (neither too sparse nor choked!)
  assert.ok(
    optNat.optimalFinCount > 5 && optNat.optimalFinCount < 25,
    `expected interior Elenbaas optimum, got N=${optNat.optimalFinCount}`,
  );
  const sparse = optNat.sweep[0];
  const choked = optNat.sweep[optNat.sweep.length - 1];
  assert.ok(optNat.optimalResult.thermalResistanceSA_CPerW < sparse.thermalResistanceSA_CPerW);
  assert.ok(optNat.optimalResult.thermalResistanceSA_CPerW < choked.thermalResistanceSA_CPerW);
  assert.ok(optNat.optimalResult.finEfficiency > 0.85 && optNat.optimalResult.finEfficiency <= 1.0);

  // 2. Forced convection (3 m/s) slashes R_theta_SA dramatically vs natural convection;
  // Copper achieves higher fin efficiency & lower R_theta_SA than Magnesium
  const forcedAl = analyzeHeatSinkFinArray({
    finKind: 'plate',
    baseWidthMM: 100,
    baseLengthMM: 100,
    baseThicknessMM: 5,
    finHeightMM: 30,
    finCount: 16,
    finThicknessMM: 1.5,
    material: 'aluminum-6063',
    convectionMode: 'forced',
    airVelocityMPerS: 3.0,
    heatLoadW: 80,
    ambientTempC: 25,
    junctionToBaseResistanceCPerW: 0.35,
  });
  const forcedCu = analyzeHeatSinkFinArray({
    finKind: 'plate',
    baseWidthMM: 100,
    baseLengthMM: 100,
    baseThicknessMM: 5,
    finHeightMM: 30,
    finCount: 16,
    finThicknessMM: 1.5,
    material: 'copper-c110',
    convectionMode: 'forced',
    airVelocityMPerS: 3.0,
    heatLoadW: 80,
    ambientTempC: 25,
    junctionToBaseResistanceCPerW: 0.35,
  });
  const forcedMg = analyzeHeatSinkFinArray({
    finKind: 'plate',
    baseWidthMM: 100,
    baseLengthMM: 100,
    baseThicknessMM: 5,
    finHeightMM: 30,
    finCount: 16,
    finThicknessMM: 1.5,
    material: 'magnesium-az91d',
    convectionMode: 'forced',
    airVelocityMPerS: 3.0,
    heatLoadW: 80,
    ambientTempC: 25,
    junctionToBaseResistanceCPerW: 0.35,
  });

  assert.ok(forcedAl.thermalResistanceSA_CPerW < optNat.optimalResult.thermalResistanceSA_CPerW * 0.35);
  assert.ok(forcedCu.finEfficiency > forcedAl.finEfficiency);
  assert.ok(forcedAl.finEfficiency > forcedMg.finEfficiency);
  assert.ok(forcedCu.junctionTempC < forcedAl.junctionTempC && forcedAl.junctionTempC < forcedMg.junctionTempC);
  assert.ok(Math.abs(forcedAl.junctionTempC - (forcedAl.baseTempC + 80 * 0.35)) < 1e-9);

  // 3. Forced-convection circular pin-fin array (Zukauskas correlation)
  const pinFin = analyzeHeatSinkFinArray({
    finKind: 'pin',
    baseWidthMM: 80,
    baseLengthMM: 80,
    baseThicknessMM: 4,
    finHeightMM: 25,
    pinRows: 8,
    pinCols: 8,
    pinDiameterMM: 3.0,
    material: 'aluminum-6063',
    convectionMode: 'forced',
    airVelocityMPerS: 2.5,
    heatLoadW: 40,
  });
  assert.equal(pinFin.finCount, 64);
  assert.ok(pinFin.convectionCoeffWPerM2K > 25);
  assert.ok(pinFin.finEfficiency > 0.6 && pinFin.finEfficiency < 1.0);
  assert.ok(pinFin.thermalResistanceSA_CPerW > 0.1 && pinFin.thermalResistanceSA_CPerW < 2.0);
});
