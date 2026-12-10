import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateTwoCompartmentConcentration,
  analyzeTwoCompartmentPk,
} from '../dist/index.js';

describe('Wave 78-4: Biomedical Two-Compartment Linear Pharmacokinetics (PK) (#2731)', () => {
  const vancomycinLike = {
    bolusDoseMg: 1000,
    centralVolumeL: 15,
    eliminationRateK10PerHr: 0.25,
    transferRateK12PerHr: 0.6,
    transferRateK21PerHr: 0.3,
    targetSteadyStateConcMgPerL: 15,
    dosingIntervalHours: 12,
  };

  it('satisfies exact Vieta macro-constant, C_0 = A + B, AUC = D / CL, and V_beta > V_ss > V_c identities', () => {
    const res = analyzeTwoCompartmentPk(vancomycinLike);

    // Exact Vieta relations: alpha + beta = k10 + k12 + k21; alpha * beta = k10 * k21
    const sumK = 0.25 + 0.6 + 0.3;
    const prodK = 0.25 * 0.3;
    assert.ok(Math.abs(res.alphaPerHr + res.betaPerHr - sumK) < 1e-12);
    assert.ok(Math.abs(res.alphaPerHr * res.betaPerHr - prodK) < 1e-12);
    assert.ok(res.alphaPerHr > res.betaPerHr);

    // Exact initial concentration & AUC identities
    assert.ok(Math.abs(res.coeffAMgPerL + res.coeffBMgPerL - res.initialConcentrationC0MgPerL) < 1e-12);
    const expectedAuc = vancomycinLike.bolusDoseMg / res.totalClearanceLPerHr;
    assert.ok(Math.abs(res.aucZeroToInfMgHrPerL - expectedAuc) < 1e-10);

    // Fundamental two-compartment volume ordering: V_beta > V_ss > V_c
    assert.ok(res.areaVolumeVbetaL > res.steadyStateVolumeVssL);
    assert.ok(res.steadyStateVolumeVssL > vancomycinLike.centralVolumeL);
    assert.ok(res.terminalHalfLifeHr > res.distributionHalfLifeHr * 5);

    // Concentration curve decays monotonically from C_0
    const c0 = evaluateTwoCompartmentConcentration(0, res.coeffAMgPerL, res.alphaPerHr, res.coeffBMgPerL, res.betaPerHr);
    const c2 = evaluateTwoCompartmentConcentration(2, res.coeffAMgPerL, res.alphaPerHr, res.coeffBMgPerL, res.betaPerHr);
    const c12 = evaluateTwoCompartmentConcentration(12, res.coeffAMgPerL, res.alphaPerHr, res.coeffBMgPerL, res.betaPerHr);
    assert.ok(Math.abs(c0 - res.initialConcentrationC0MgPerL) < 1e-12);
    assert.ok(c0 > c2 && c2 > c12 && c12 > 0);
  });

  it('scales steady-state infusion and intermittent maintenance dosing linearly with clearance and target C_ss', () => {
    const normalRenal = analyzeTwoCompartmentPk(vancomycinLike);
    const impairedRenal = analyzeTwoCompartmentPk({
      ...vancomycinLike,
      eliminationRateK10PerHr: 0.1, // reduced renal clearance
    });

    assert.ok(impairedRenal.totalClearanceLPerHr < normalRenal.totalClearanceLPerHr);
    assert.ok(impairedRenal.terminalHalfLifeHr > normalRenal.terminalHalfLifeHr * 2);
    assert.ok(impairedRenal.maintenanceInfusionRateMgPerHr < normalRenal.maintenanceInfusionRateMgPerHr);
    assert.ok(impairedRenal.intermittentMaintenanceDoseMg < normalRenal.intermittentMaintenanceDoseMg);
    assert.ok(Math.abs(impairedRenal.steadyStateLoadingDoseMg - normalRenal.steadyStateLoadingDoseMg) < 1e-9);

    assert.throws(() =>
      analyzeTwoCompartmentPk({ ...vancomycinLike, eliminationRateK10PerHr: 0 })
    );
  });
});
