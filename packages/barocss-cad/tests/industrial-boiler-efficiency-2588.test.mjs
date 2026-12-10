import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeBoilerIndirectEfficiency } from '../dist/index.js';

test('ASME PTC 4 natural-gas fired steam boiler indirect efficiency, H2 moisture loss & firing rate', () => {
  // Natural gas (~CH4): C=0.75, H=0.25, HHV=55000 kJ/kg, O2=3.0% dry, T_flue=160 C, 20 t/h steam
  const res = analyzeBoilerIndirectEfficiency({
    fuelHhvKjPerKg: 55000,
    carbonMassFrac: 0.75,
    hydrogenMassFrac: 0.25,
    flueGasO2Pct: 3.0,
    flueGasTempC: 160,
    ambientTempC: 25,
    radiationLossPct: 0.8,
    steamOutputKgPerHr: 20000,
    steamEnthalpyRiseKjPerKg: 2450,
  });

  // Stoichiometric air for CH4 = 11.45*0.75 + 34.34*0.25 = 17.17 kg/kg
  assert.ok(Math.abs(res.stoichiometricAirKgPerKgFuel - 17.1725) < 0.05);
  // Excess air at 3.0% O2 = 3 / (20.95 - 3) * 100 = 16.71%
  assert.ok(Math.abs(res.excessAirPct - 16.713) < 0.1);
  // H2 combustion latent loss for CH4 is classically ~10–11% of HHV
  assert.ok(res.hydrogenMoistureLossPct > 9.5 && res.hydrogenMoistureLossPct < 12.0);
  // Natural gas boiler HHV efficiency with economizer (160 C stack) is classically 81–86%
  assert.ok(res.indirectThermalEfficiencyPct > 80 && res.indirectThermalEfficiencyPct < 87);
  // Evaporation ratio ~ 18–20 kg steam / kg natural gas
  assert.ok(res.evaporationRatio > 17 && res.evaporationRatio < 21);
  assert.ok(res.fuelFiringRateKgPerHr > 950 && res.fuelFiringRateKgPerHr < 1200);
  assert.ok(res.thermalOutputMw > 13 && res.thermalOutputMw < 14);
});

test('higher flue gas stack temperature and excess O2 increase dry flue gas heat loss', () => {
  const base = {
    fuelHhvKjPerKg: 43000,
    carbonMassFrac: 0.86,
    hydrogenMassFrac: 0.12,
    sulfurMassFrac: 0.01,
  };
  const tuned = analyzeBoilerIndirectEfficiency({ ...base, flueGasO2Pct: 3.0, flueGasTempC: 150 });
  const leaky = analyzeBoilerIndirectEfficiency({ ...base, flueGasO2Pct: 8.0, flueGasTempC: 240 });

  assert.ok(leaky.dryFlueGasLossPct > tuned.dryFlueGasLossPct * 2.0);
  assert.ok(leaky.indirectThermalEfficiencyPct < tuned.indirectThermalEfficiencyPct - 4.0);
});
