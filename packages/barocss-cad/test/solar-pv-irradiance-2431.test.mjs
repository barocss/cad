import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSolarPosition,
  computeTiltedPoaIrradiance,
  evaluateSolarPvArray,
} from '../dist/index.js';

describe('Wave 29 Item 2 (#2431) — Solar Geometry, Tilted POA Irradiance & PV Array Sizing', () => {
  it('reproduces equinox noon altitude = 90 - latitude and summer solstice high sun', () => {
    // Vernal equinox (~day 81) at 37.5°N (Seoul), solar noon
    const eqNoon = computeSolarPosition({
      latitudeDeg: 37.5,
      dayOfYear: 81,
      solarTimeHours: 12,
    });
    assert.ok(Math.abs(eqNoon.declinationDeg) < 0.5);
    assert.ok(Math.abs(eqNoon.altitudeDeg - 52.5) < 0.6, `alt=${eqNoon.altitudeDeg}`);
    assert.ok(Math.abs(eqNoon.azimuthDeg - 180) < 0.5);
    assert.ok(Math.abs(eqNoon.dayLengthHours - 12) < 0.1);
    assert.ok(eqNoon.airMass > 1.2 && eqNoon.airMass < 1.35);

    // Summer solstice (day 172) noon has higher altitude and longer day
    const summerNoon = computeSolarPosition({
      latitudeDeg: 37.5,
      dayOfYear: 172,
      solarTimeHours: 12,
    });
    assert.ok(summerNoon.declinationDeg > 23.0);
    assert.ok(summerNoon.altitudeDeg > 75);
    assert.ok(summerNoon.dayLengthHours > 14.5);

    // Morning sun is East (<180°), afternoon sun is West (>180°)
    const morning = computeSolarPosition({ latitudeDeg: 37.5, dayOfYear: 172, solarTimeHours: 9 });
    const afternoon = computeSolarPosition({ latitudeDeg: 37.5, dayOfYear: 172, solarTimeHours: 15 });
    assert.ok(morning.azimuthDeg < 130);
    assert.ok(afternoon.azimuthDeg > 230);
  });

  it('computes tilted POA irradiance and verifies normal-incidence gain over horizontal', () => {
    // Sun due south at altitude 40° (zenith 50°): optimal tilt = 50° gives AOI = 0°
    const tilted = computeTiltedPoaIrradiance({
      solarAltitudeDeg: 40,
      solarAzimuthDeg: 180,
      panelTiltDeg: 50,
      panelAzimuthDeg: 180,
      dniWm2: 850,
      dhiWm2: 120,
      groundAlbedo: 0.2,
    });
    assert.ok(tilted.angleOfIncidenceDeg < 1e-6);
    assert.ok(Math.abs(tilted.beamPoaWm2 - 850) < 1e-6);
    assert.ok(tilted.totalPoaWm2 > tilted.ghiWm2 + 250);
  });

  it('evaluates NOCT cell temperature derating and inverter AC clipping', () => {
    const arr = evaluateSolarPvArray({
      moduleStcPowerW: 450,
      moduleAreaM2: 2.1,
      moduleCount: 20, // 9.0 kWp DC
      poaIrradianceWm2: 1000,
      ambientTempC: 30,
      noctC: 45,
      tempCoeffPctPerC: -0.35,
      dcDerateFactor: 0.92,
      inverterEfficiency: 0.96,
      inverterRatedAcPowerW: 6500,
      peakSunHoursPerDay: 4.5,
    });

    // T_cell = 30 + (45 - 20)/800 * 1000 = 61.25 C
    assert.ok(Math.abs(arr.cellTempC - 61.25) < 1e-6);
    assert.ok(arr.thermalDerateFactor < 0.89 && arr.thermalDerateFactor > 0.86);
    assert.equal(arr.nameplateDcKw, 9.0);
    assert.equal(arr.inverterClipped, true);
    assert.equal(arr.acPowerW, 6500);
    assert.ok(arr.clippedPowerW > 0);
    assert.ok(arr.estimatedDailyEnergyKwh > 25 && arr.estimatedDailyEnergyKwh < 36);
  });
});
