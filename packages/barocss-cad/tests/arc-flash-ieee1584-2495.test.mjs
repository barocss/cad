import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyNfpa70ePpeCategory,
  analyzeArcFlashHazard,
} from '../dist/index.js';

test('NFPA 70E PPE category thresholds map incident energy accurately', () => {
  assert.equal(classifyNfpa70ePpeCategory(0.8).ppeCategory, 'NONE');
  assert.equal(classifyNfpa70ePpeCategory(2.5).ppeCategory, 'CAT-1');
  assert.equal(classifyNfpa70ePpeCategory(6.4).ppeCategory, 'CAT-2');
  assert.equal(classifyNfpa70ePpeCategory(18.0).ppeCategory, 'CAT-3');
  assert.equal(classifyNfpa70ePpeCategory(35.0).ppeCategory, 'CAT-4');
  const extreme = classifyNfpa70ePpeCategory(55.0);
  assert.equal(extreme.ppeCategory, 'EXCEEDS-CAT-4');
  assert.equal(extreme.energizedWorkAllowed, false);
});

test('IEEE 1584 480 V switchgear arc-flash energy, boundary, HCB vs VOA comparison, and HV Lee fallback', () => {
  const vcb = analyzeArcFlashHazard({
    systemVoltageKV: 0.48,
    boltedFaultCurrentKA: 35,
    arcDurationS: 0.15,
    workingDistanceMM: 455,
    electrodeConfig: 'VCB',
    equipmentClass: 'switchgear',
  });

  assert.equal(vcb.methodUsed, 'ieee-1584');
  // LV arcing current is noticeably reduced below bolted fault current (typically ~16..26 kA at 35 kA bolted)
  assert.ok(vcb.arcingCurrentKA > 12 && vcb.arcingCurrentKA < 32);
  assert.ok(Math.abs(vcb.reducedArcingCurrentKA - 0.85 * vcb.arcingCurrentKA) < 1e-9);
  assert.ok(vcb.incidentEnergyCalPerCm2 > 2 && vcb.incidentEnergyCalPerCm2 < 18);
  assert.ok(Math.abs(vcb.incidentEnergyJPerCm2 - vcb.incidentEnergyCalPerCm2 * 4.184) < 1e-6);
  // Boundary must exceed working distance whenever incident energy > 1.2 cal/cm^2
  assert.ok(vcb.arcFlashBoundaryMM > 455);

  // HCB (horizontal conductors pointing at worker) > VCB > VOA (open air)
  const hcb = analyzeArcFlashHazard({
    systemVoltageKV: 0.48,
    boltedFaultCurrentKA: 35,
    arcDurationS: 0.15,
    workingDistanceMM: 455,
    electrodeConfig: 'HCB',
    equipmentClass: 'switchgear',
  });
  const voa = analyzeArcFlashHazard({
    systemVoltageKV: 0.48,
    boltedFaultCurrentKA: 35,
    arcDurationS: 0.15,
    workingDistanceMM: 455,
    electrodeConfig: 'VOA',
    equipmentClass: 'open-air',
  });
  assert.ok(hcb.incidentEnergyCalPerCm2 > vcb.incidentEnergyCalPerCm2 * 1.3);
  assert.ok(voa.incidentEnergyCalPerCm2 < vcb.incidentEnergyCalPerCm2);

  // High voltage (> 15 kV) uses Ralph Lee theoretical formula
  const hv = analyzeArcFlashHazard({
    systemVoltageKV: 34.5,
    boltedFaultCurrentKA: 12,
    arcDurationS: 0.1,
    workingDistanceMM: 910,
    electrodeConfig: 'VOA',
  });
  assert.equal(hv.methodUsed, 'lee-high-voltage');
  const expectedLeeJ = 2.142e6 * 34.5 * 12 * (0.1 / (910 * 910));
  assert.ok(Math.abs(hv.incidentEnergyJPerCm2 - expectedLeeJ) < 1e-4);
});
