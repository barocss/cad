import assert from 'node:assert/strict';
import test from 'node:test';
import {
  analyzePcbComponentsThermal,
  buildPcbThermalHeatSources,
  setPcbComponentThermal,
} from '../src/analysis/pcbThermal';
import type { KicadPcbDocState } from '../src/doc/kicadPcbTypes';

function makeSamplePcb(): KicadPcbDocState {
  return {
    version: 1,
    fileName: 'carrier.kicad_pcb',
    sourceDigest: '0'.repeat(64),
    originOffsetMM: [0, 0],
    thicknessMM: 1.6,
    boardBoundsMM: {
      min: [0, 0, 0],
      max: [100, 60, 1.6],
    },
    titleBlock: { title: 'Carrier' },
    textVariables: {},
    drills: { includeVias: false, includeNpThruHoles: true, includeThruHoles: true } as never,
    holes: [],
    layers: [],
    boardSketchNodeIndex: 0,
    boardEndNodeIndex: 1,
    boardBodyKey: 'n1.body',
    components: [
      {
        id: 'cmp_u1',
        instanceId: 'inst_u1',
        refdes: 'U1',
        value: 'MCU',
        footprint: 'LQFP-64',
        side: 'F.Cu',
        positionMM: [25, 30, 1.6],
        angleDeg: 0,
        heightMM: 2.0,
        sourceKind: 'parametric',
      },
      {
        id: 'cmp_q1',
        instanceId: 'inst_q1',
        refdes: 'Q1',
        value: 'MOSFET',
        footprint: 'DPAK',
        side: 'F.Cu',
        positionMM: [60, 25, 1.6],
        angleDeg: 0,
        heightMM: 3.5,
        sourceKind: 'parametric',
      },
      {
        id: 'cmp_r1',
        instanceId: 'inst_r1',
        refdes: 'R1',
        value: '10k',
        footprint: '0603',
        side: 'B.Cu',
        positionMM: [40, 15, 0],
        angleDeg: 0,
        heightMM: 0.6,
        sourceKind: 'parametric',
      },
      {
        id: 'cmp_c1',
        instanceId: 'inst_c1',
        refdes: 'C1',
        value: '100nF',
        footprint: '0603',
        side: 'F.Cu',
        positionMM: [20, 10, 1.6],
        angleDeg: 0,
        heightMM: 0.8,
        sourceKind: 'parametric',
      },
      {
        id: 'cmp_j1',
        instanceId: 'inst_j1',
        refdes: 'J1',
        value: 'HDR-4',
        footprint: 'PinHeader_1x04',
        side: 'F.Cu',
        positionMM: [85, 30, 1.6],
        angleDeg: 0,
        heightMM: 8.5,
        sourceKind: 'parametric',
      },
    ],
  };
}

test('#4479 setPcbComponentThermal validates inputs and updates component immutably', () => {
  const pcb = makeSamplePcb();

  const badNeg = setPcbComponentThermal(pcb, 'U1', { powerW: -0.5, source: 'manual' });
  assert.equal(badNeg.ok, false);

  const badTheta = setPcbComponentThermal(pcb, 'U1', { powerW: 1.2, thetaJaCPerW: 0, source: 'datasheet' });
  assert.equal(badTheta.ok, false);

  const badUnknown = setPcbComponentThermal(pcb, 'U99', { powerW: 1.0, source: 'manual' });
  assert.equal(badUnknown.ok, false);

  const ok = setPcbComponentThermal(pcb, 'U1', {
    powerW: 1.5,
    thetaJaCPerW: 20,
    maxJunctionTempC: 105,
    source: 'datasheet',
    sourceNote: 'Rev 4 Table 7',
  });
  assert.equal(ok.ok, true);
  assert.equal(pcb.components[0].thermal, undefined, 'original pcb must remain immutable');
  assert.equal(ok.pcb.components[0].thermal?.powerW, 1.5);
  assert.equal(ok.pcb.components[0].thermal?.source, 'datasheet');
});

test('#4479 two dissipating components place enclosure heat sources, report margins, and separate undeclared components', () => {
  let pcb = makeSamplePcb();
  const s1 = setPcbComponentThermal(pcb, 'U1', {
    powerW: 1.5,
    thetaJaCPerW: 20,
    maxJunctionTempC: 105,
    source: 'datasheet',
    sourceNote: 'MCU DS',
  });
  assert.ok(s1.ok);
  pcb = s1.pcb;

  const s2 = setPcbComponentThermal(pcb, 'Q1', {
    powerW: 4.0,
    maxJunctionTempC: 115,
    source: 'manual',
    sourceNote: 'Bench measurement',
  });
  assert.ok(s2.ok);
  pcb = s2.pcb;

  const s3 = setPcbComponentThermal(pcb, 'R1', {
    powerW: 0,
    source: 'estimated',
  });
  assert.ok(s3.ok);
  pcb = s3.pcb;

  const placed = buildPcbThermalHeatSources(pcb, {
    footprintSizesMM: { U1: [10, 10], Q1: [8, 8] },
  });
  assert.equal(placed.heatSources.length, 2);
  assert.equal(placed.zeroPower.length, 1);
  assert.equal(placed.uninspected.length, 2);
  assert.deepEqual(placed.uninspected.map(u => u.refdes), ['C1', 'J1']);

  const u1Hs = placed.heatSources.find(h => h.refdes === 'U1')!;
  assert.deepEqual(u1Hs.minMM, [20, 25, 1.6]);
  assert.deepEqual(u1Hs.maxMM, [30, 35, 3.6]);
  assert.ok(u1Hs.volumetricHeatWPerM3 > 0);

  const report = analyzePcbComponentsThermal(pcb, {
    ambientTempC: 30,
    viaCount: 9,
    footprintSizesMM: { U1: [10, 10], Q1: [8, 8] },
  });
  assert.equal(report.schema, 'barocss-pcb-thermal');
  assert.equal(report.totalPowerW, 5.5);
  assert.equal(report.heatSources.length, 2);
  assert.equal(report.results.length, 2);
  assert.equal(report.uninspected.length, 2);
  assert.equal(report.summary.declaredCount, 3);
  assert.equal(report.summary.zeroPowerCount, 1);
  assert.equal(report.summary.uninspectedCount, 2);
  assert.equal(report.summary.complete, false);

  const u1 = report.results.find(r => r.refdes === 'U1')!;
  assert.equal(u1.thermalModel, 'declared-theta-ja');
  assert.equal(u1.estimatedJunctionTempC, 60);
  assert.equal(u1.marginC, 45);
  assert.equal(u1.pass, true);
  assert.equal(u1.source, 'datasheet');

  const q1 = report.results.find(r => r.refdes === 'Q1')!;
  assert.equal(q1.thermalModel, 'via-path');
  assert.equal(q1.source, 'manual');
  assert.equal(typeof q1.marginC, 'number');
  assert.equal(q1.marginC, Math.round((115 - q1.estimatedJunctionTempC) * 100) / 100);

  // Over-temperature negative control
  const hot = setPcbComponentThermal(pcb, 'U1', {
    powerW: 5.0,
    thetaJaCPerW: 20,
    maxJunctionTempC: 105,
    source: 'datasheet',
  });
  assert.ok(hot.ok);
  const hotReport = analyzePcbComponentsThermal(hot.pcb, { ambientTempC: 30, viaCount: 36, footprintSizesMM: { U1: [10, 10], Q1: [14, 12] } });
  const hotU1 = hotReport.results.find(r => r.refdes === 'U1')!;
  assert.equal(hotU1.estimatedJunctionTempC, 130);
  assert.equal(hotU1.marginC, -25);
  assert.equal(hotU1.pass, false);
  assert.equal(hotReport.summary.ok, false);
  assert.equal(hotReport.summary.failingCount, 1);
});
