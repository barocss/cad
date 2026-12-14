import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BIM_FLOATING_ORIGIN_RTE_WGSL,
  encodeDoubleSingleF32,
  transformLargeCoordsRte,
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

const NON_FINITE = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];

function makeTestBimElement(overrides = {}) {
  return {
    globalId: 'EL_1',
    ifcType: 'IfcBeam',
    name: 'Beam 1',
    discipline: 'structural',
    storeyName: 'Level 1',
    storeyElevationM: 0,
    boundsM: { min: [0, 0, 0], max: [1, 1, 1] },
    properties: {},
    ...overrides,
  };
}

test('#3939: detectBimDisciplineClashes rejects non-finite/inverted bounds and options, and detects oversized 1e6m AABB clashes without OOM', () => {
  const beam = makeTestBimElement({ globalId: 'BEAM_1', discipline: 'structural' });
  const duct = makeTestBimElement({
    globalId: 'DUCT_1',
    ifcType: 'IfcDuctSegment',
    name: 'Duct 1',
    discipline: 'hvac',
    boundsM: { min: [0.5, 0.5, 0.5], max: [1.5, 1.5, 1.5] },
  });

  for (const bad of [...NON_FINITE, 0, -1]) {
    assert.throws(() => detectBimDisciplineClashes([beam, duct], { cellSizeM: bad }), RangeError);
  }
  for (const bad of [...NON_FINITE, -0.05]) {
    assert.throws(() => detectBimDisciplineClashes([beam, duct], { softClearanceM: bad }), RangeError);
  }
  for (const bad of [...NON_FINITE, -1, 1.5]) {
    assert.throws(() => detectBimDisciplineClashes([beam, duct], { maxReportedClashes: bad }), RangeError);
  }

  for (const bad of NON_FINITE) {
    assert.throws(
      () =>
        detectBimDisciplineClashes([
          makeTestBimElement({ boundsM: { min: [bad, 0, 0], max: [1, 1, 1] } }),
        ]),
      RangeError,
    );
    assert.throws(
      () =>
        detectBimDisciplineClashes([
          makeTestBimElement({ boundsM: { min: [0, 0, 0], max: [1, bad, 1] } }),
        ]),
      RangeError,
    );
  }
  assert.throws(
    () =>
      detectBimDisciplineClashes([
        makeTestBimElement({ boundsM: { min: [2, 0, 0], max: [1, 1, 1] } }),
      ]),
    RangeError,
  );

  const countOnly = detectBimDisciplineClashes([beam, duct], { maxReportedClashes: 0 });
  assert.equal(countOnly.hardClashCount, 1);
  assert.equal(countOnly.clashes.length, 0);

  const hugeBeam = makeTestBimElement({
    globalId: 'HUGE_BEAM',
    discipline: 'structural',
    boundsM: { min: [-5e5, -5e5, -10], max: [5e5, 5e5, 10] },
  });
  const hugeDuct = makeTestBimElement({
    globalId: 'HUGE_DUCT',
    ifcType: 'IfcDuctSegment',
    name: 'Huge Duct',
    discipline: 'hvac',
    boundsM: { min: [-4e5, -4e5, 0], max: [4e5, 4e5, 20] },
  });
  const pipeNear = makeTestBimElement({
    globalId: 'PIPE_NEAR',
    ifcType: 'IfcPipeSegment',
    name: 'Pipe Near',
    discipline: 'fire-protection',
    boundsM: { min: [0, 0, 10.05], max: [1, 1, 11] },
  });
  const oversizedReport = detectBimDisciplineClashes([hugeBeam, hugeDuct, pipeNear], {
    cellSizeM: 0.5,
    softClearanceM: 0.2,
  });
  assert.equal(oversizedReport.hardClashCount, 2);
  assert.equal(oversizedReport.softClashCount, 1);
  assert.equal(oversizedReport.clashes.length, 3);
});

test('#3939: parseIfc43Spf strips single-quoted STEP string literals and entity refs before numeric extraction', () => {
  const spf = `
ISO-10303-21;
DATA;
#10=IFCSITE('SITE01','Site 2026-01',#12,#13);
#20=IFCBUILDING('BLDG01','Building 99');
#30=IFCBUILDINGSTOREY('ST01','Level 2');
#40=IFCBUILDINGSTOREY('ST02','Level 3');
#100=IFCBEAM('BEAM_01','W10x33-12-34-56','Level 2');
#101=IFCBEAM('BEAM_02','Bob''s Beam 100-200','Level 3',10.0,20.0,4.0,15.0,21.0,5.0);
#102=IFCDUCTSEGMENT('DUCT_OVF','Overflow Test','Level 2',1e400,0,0,1,1,1);
ENDSEC;
END-ISO-10303-21;
`;
  const parsed = parseIfc43Spf(spf);
  assert.equal(parsed.siteName, 'Site 2026-01');
  assert.deepEqual(parsed.siteOriginM, [0, 0, 0]);
  assert.equal(parsed.storeys.length, 2);
  assert.equal(parsed.storeys[0].elevationM, 0);
  assert.equal(parsed.storeys[1].elevationM, 4.0);

  assert.deepEqual(parsed.elements[0].boundsM.min, [0, 0, 0]);
  assert.deepEqual(parsed.elements[0].boundsM.max, [1, 1, 1]);

  assert.equal(parsed.elements[1].name, "Bob's Beam 100-200");
  assert.deepEqual(parsed.elements[1].boundsM.min, [10, 20, 4]);
  assert.deepEqual(parsed.elements[1].boundsM.max, [15, 21, 5]);

  // DUCT_OVF had 1e400 filtered out (leaving only 5 finite nums < 6) -> clean fallback bounds
  assert.deepEqual(parsed.elements[2].boundsM.min, [0, 0, 0]);
  assert.deepEqual(parsed.elements[2].boundsM.max, [1, 1, 1]);

  // ISO 10303-21 STEP trailing-decimal & +-signed REALs (0., 350000., 4.e0, +18.5)
  const stepRealSpf = `
ISO-10303-21;
DATA;
#10=IFCSITE('SITE01','Site 2026-01',(350000.,4150200.,+18.5));
#30=IFCBUILDINGSTOREY('ST01','Level 1',4.e0);
#100=IFCBEAM('BEAM_STEP','Beam 1','Level 1',(0.,0.,0.,10.,+5.,3.e0));
ENDSEC;
END-ISO-10303-21;
`;
  const stepParsed = parseIfc43Spf(stepRealSpf);
  assert.deepEqual(stepParsed.siteOriginM, [350000, 4150200, 18.5]);
  assert.equal(stepParsed.storeys[0].elevationM, 4);
  assert.deepEqual(stepParsed.elements[0].boundsM.min, [0, 0, 0]);
  assert.deepEqual(stepParsed.elements[0].boundsM.max, [10, 5, 3]);
});

test('#3939: exportClashesToBcf escapes XML attributes & text and validates maxTopics', () => {
  const beam = makeTestBimElement({
    globalId: 'BEAM_"A"&<1>\'x',
    name: 'Girder <A> & "B" \'1\'',
    discipline: 'structural',
  });
  const duct = makeTestBimElement({
    globalId: 'DUCT_<2>&"y"',
    ifcType: 'IfcDuctSegment',
    name: 'Duct > 500 & <600>',
    discipline: 'hvac',
    boundsM: { min: [0.2, 0.2, 0.2], max: [1.2, 1.2, 1.2] },
  });
  const report = detectBimDisciplineClashes([beam, duct]);
  assert.equal(report.hardClashCount, 1);

  for (const badMax of [...NON_FINITE, -5, -1, 1.5]) {
    assert.throws(() => exportClashesToBcf(report, 'Plant', badMax), RangeError);
  }

  const zeroTopics = exportClashesToBcf(report, 'Plant', 0);
  assert.equal(zeroTopics.topicCount, 0);
  assert.deepEqual(zeroTopics.topics, []);

  const bcf = exportClashesToBcf(report, 'Plant "A" & <B> \'C\'', 10);
  assert.equal(bcf.topicCount, 1);
  assert.ok(bcf.markupXml.includes('Project="Plant &quot;A&quot; &amp; &lt;B&gt; &apos;C&apos;"'));
  assert.ok(bcf.markupXml.includes('IfcGuid="BEAM_&quot;A&quot;&amp;&lt;1&gt;&apos;x"'));
  assert.ok(bcf.markupXml.includes('IfcGuid="DUCT_&lt;2&gt;&amp;&quot;y&quot;"'));
  assert.ok(bcf.markupXml.includes('&lt;A&gt; &amp; &quot;B&quot; &apos;1&apos;'));
  assert.ok(bcf.markupXml.includes('Duct &gt; 500 &amp; &lt;600&gt;'));
});

test('#3939: encodeDoubleSingleF32, transformLargeCoordsRte, measureLargeCoordinateJitterMM, and benchmarkBimFactory50kClashes reject non-finite/overflow inputs', () => {
  for (const bad of [...NON_FINITE, 1e100]) {
    assert.throws(() => encodeDoubleSingleF32([bad, 0, 0]), RangeError);
    assert.throws(() => transformLargeCoordsRte([bad, 0, 0], [0, 0, 0]), RangeError);
    assert.throws(() => transformLargeCoordsRte([0, 0, 0], [0, bad, 0]), RangeError);
    assert.throws(() => measureLargeCoordinateJitterMM([bad, 0, 0]), RangeError);
    assert.throws(() => benchmarkBimFactory50kClashes(50, [bad, 0, 0]), RangeError);
  }
  for (const badCount of [...NON_FINITE, -1, 10.5]) {
    assert.throws(() => benchmarkBimFactory50kClashes(badCount, [0, 0, 0]), RangeError);
  }
});
