import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BIM_FLOATING_ORIGIN_RTE_WGSL,
  measureLargeCoordinateJitterMM,
  parseIfc43Spf,
  detectBimDisciplineClashes,
  exportClashesToBcf,
  benchmarkBimFactory50kClashes,
} from '../dist/viewer/index.js';

test('BIM_FLOATING_ORIGIN_RTE_WGSL implements double-single RTE transform & eliminates km-scale Float32 jitter', () => {
  assert.match(BIM_FLOATING_ORIGIN_RTE_WGSL, /@vertex\s+fn vs_bim_rte/);
  assert.match(BIM_FLOATING_ORIGIN_RTE_WGSL, /in\.posHigh - rte\.eyeHigh\.xyz/);
  assert.match(BIM_FLOATING_ORIGIN_RTE_WGSL, /rte\.storeyClipZ/);

  const jitter = measureLargeCoordinateJitterMM([350_000, 4_150_200, 18.5]);
  assert.ok(jitter.naiveFloat32MaxJitterMM > 15, `expected naive f32 jitter > 15mm, got ${jitter.naiveFloat32MaxJitterMM}mm`);
  assert.ok(jitter.rteDoubleSingleMaxJitterMM < 0.005, `expected RTE jitter ~0mm, got ${jitter.rteDoubleSingleMaxJitterMM}mm`);
  assert.equal(jitter.zeroJitterVerified, true);
});

test('parseIfc43Spf parses IFC 4.3 spatial hierarchy, structural/MEP elements, and Pset_* properties', () => {
  const sampleSpf = `
ISO-10303-21;
DATA;
#10=IFCSITE('SITE01','Incheon Plant Site',350000.0,4150200.0,18.5);
#20=IFCBUILDING('BLDG01','Assembly Hall A');
#30=IFCBUILDINGSTOREY('ST01','Level 1',18.5);
#40=IFCBUILDINGSTOREY('ST02','Level 2',23.0);
#100=IFCBEAM('BEAM_01','Main Girder G1','Level 1',350000.0,4150200.0,22.1,350006.0,4150200.5,22.6);
#101=IFCDUCTSEGMENT('DUCT_01','HVAC Supply Main','Level 1',350002.0,4150199.8,22.25,350003.2,4150201.4,22.75);
#102=IFCPIPESEGMENT('PIPE_01','Fire Sprinkler Riser','Level 2',350004.0,4150202.0,23.2,350004.2,4150202.2,26.8);
#200=IFCPROPERTYSET('PS01','Pset_BeamCommon','BEAM_01','LoadBearing=TRUE');
ENDSEC;
END-ISO-10303-21;
`;
  const parsed = parseIfc43Spf(sampleSpf);
  assert.equal(parsed.siteName, 'Incheon Plant Site');
  assert.equal(parsed.buildingName, 'Assembly Hall A');
  assert.equal(parsed.storeys.length, 2);
  assert.equal(parsed.elements.length, 3);
  assert.equal(parsed.elements[0].properties.Pset_BeamCommon, 'LoadBearing=TRUE');

  const clashes = detectBimDisciplineClashes(parsed.elements);
  assert.equal(clashes.hardClashCount, 1, 'Main Girder G1 vs HVAC Supply Main must trigger 1 hard clash');
  const bcf = exportClashesToBcf(clashes, 'Incheon Plant');
  assert.equal(bcf.topicCount, 1);
  assert.match(bcf.markupXml, /<Topic Guid=/);
  assert.match(bcf.markupXml, /BEAM_01/);
});

test('5-storey 50,000-object factory BIM benchmark detects all hard clashes in < 3s with zero jitter & BCF export', () => {
  const bench = benchmarkBimFactory50kClashes(50_000, [350_000, 4_150_200, 18.5]);
  assert.equal(bench.storeyCount, 5);
  assert.equal(bench.objectCount, 50_000);
  assert.equal(bench.jitterComparison.zeroJitterVerified, true);
  assert.equal(
    bench.clashReport.meetsBudget3Sec,
    true,
    `50k clash detection took ${bench.clashReport.elapsedMs}ms (> 3000ms budget)`,
  );
  assert.ok(bench.clashReport.hardClashCount > 50, `expected > 50 hard clashes, got ${bench.clashReport.hardClashCount}`);
  assert.ok(bench.bcfBundle.topicCount >= 20);
});
