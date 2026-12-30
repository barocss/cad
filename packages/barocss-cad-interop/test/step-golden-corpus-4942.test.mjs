import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const testDir = dirname(fileURLToPath(import.meta.url));
const corpusDir = resolve(testDir, 'fixtures/step-golden-corpus');

let cachedInteropModPromise = null;
function loadInteropBenchmarkModule() {
  if (!cachedInteropModPromise) {
    const interopEntry = resolve(testDir, '../src/index.ts');
    cachedInteropModPromise = build({
      stdin: {
        contents: `
          export {
            computeStepSha256Hex,
            evaluateCurvedNurbsStepCorpusCase,
            evaluateStepCorpusEntry,
            evaluateStepGoldenCorpus,
          } from ${JSON.stringify(interopEntry)};
          export { evaluateCadPart } from '@barocss/cad';
        `,
        resolveDir: testDir,
        loader: 'ts',
      },
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      write: false,
    }).then((res) => {
      const code = res.outputFiles[0].text;
      return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
    });
  }
  return cachedInteropModPromise;
}

function loadCorpusEntries() {
  const manifest = JSON.parse(readFileSync(resolve(corpusDir, 'manifest.json'), 'utf8'));
  const entries = manifest.entries.map((expectation) => ({
    expectation,
    stepText: readFileSync(resolve(corpusDir, expectation.file), 'utf8'),
  }));
  return { manifest, entries };
}

test('#4942 Track 3 & #4919: Golden STEP corpus manifest has >= 3 fixtures, permissive provenance, SHA-256 parity, AP214+AP242, multi-level assemblies, and INCH+MM units', async () => {
  const { computeStepSha256Hex } = await loadInteropBenchmarkModule();
  const { manifest, entries } = loadCorpusEntries();

  assert.equal(manifest.schema, 'barocss-step-golden-corpus-manifest');
  assert.equal(manifest.version, 1);
  assert.ok(entries.length >= 3, `Expected >= 3 golden STEP fixtures, got ${entries.length}`);

  const schemas = new Set();
  const units = new Set();
  let sawMultiLevelAssembly = false;

  for (const { expectation, stepText } of entries) {
    assert.ok(
      expectation.provenance.license === 'CC0-1.0' || expectation.provenance.license === 'MIT',
      `Fixture ${expectation.id} must declare CC0-1.0 or MIT license`,
    );
    assert.ok(stepText.includes(expectation.provenance.license), `STEP header of ${expectation.file} must embed license`);
    assert.ok(stepText.includes(expectation.provenance.originatingSystem), `STEP header of ${expectation.file} must embed originatingSystem`);

    const nodeSha = createHash('sha256').update(stepText, 'utf8').digest('hex');
    const pureSha = computeStepSha256Hex(stepText);
    assert.equal(pureSha, nodeSha);
    assert.equal(nodeSha, expectation.sha256);

    schemas.add(expectation.expectedSchema);
    units.add(expectation.expectedSourceUnits);
    if (expectation.expectedPlacedOccurrenceCount >= 4 && expectation.expectedHierarchyDepth >= 2) {
      sawMultiLevelAssembly = true;
      assert.ok(stepText.includes('NEXT_ASSEMBLY_USAGE_OCCURRENCE'));
    }
    assert.ok(expectation.expectedColorsHex.length >= 2);
    assert.ok(expectation.expectedPartNames.length >= 1);
  }

  assert.ok(schemas.has('AP214') && schemas.has('AP242'), 'Corpus must cover both AP214 and AP242');
  assert.ok(units.has('mm') && units.has('inch'), 'Corpus must cover both MILLIMETRE and INCH unit normalization');
  assert.equal(sawMultiLevelAssembly, true, 'Corpus must include hierarchical NEXT_ASSEMBLY_USAGE_OCCURRENCE assembly with >= 4 occurrences and depth >= 2');
});

test('#4942 Track 3 & #4919: Golden STEP corpus passes import fidelity (< 0.1% volume/mass), loss classification, and E2E downstream B-Rep modification round-trip', async () => {
  const { evaluateStepCorpusEntry, evaluateStepGoldenCorpus } = await loadInteropBenchmarkModule();
  const { entries } = loadCorpusEntries();

  const suite = evaluateStepGoldenCorpus(entries);
  assert.equal(
    suite.allPassed,
    true,
    `Golden STEP corpus failed:\n${suite.results.map((r) => `${r.id}: ${r.mismatches.join(' | ')}`).join('\n')}`,
  );
  assert.equal(suite.passedEntries, entries.length);
  assert.equal(suite.failedEntries, 0);

  const seenDownstreamKinds = new Set();
  for (const res of suite.results) {
    assert.equal(res.sha256Matched, true);
    assert.ok(res.volumeRelError < 0.001, `${res.id} volume error ${(res.volumeRelError * 100).toFixed(4)}% >= 0.1%`);
    assert.ok(res.massRelError < 0.001, `${res.id} mass error ${(res.massRelError * 100).toFixed(4)}% >= 0.1%`);
    assert.ok(res.maxBoundsErrorMM <= 0.05, `${res.id} bounds error ${res.maxBoundsErrorMM} mm > 0.05 mm`);
    assert.equal(res.lossClassification.silentDropFree, true);
    assert.equal(res.lossClassification.unaccountedLosses.length, 0);

    const mod = res.downstreamModification;
    seenDownstreamKinds.add(mod.kind);
    assert.equal(mod.passed, true);
    assert.equal(mod.healedInputWatertight, true);
    assert.equal(mod.modifiedStrictValid, true);
    assert.equal(mod.reImportedStrictValid, true);
    assert.equal(mod.reImportedWatertight, true);
    assert.ok(mod.modificationVolumeRelError < 0.001);
    assert.ok(mod.roundTripVolumeRelError < 0.001);
  }

  assert.deepEqual(
    [...seenDownstreamKinds].sort(),
    ['boolean-cut-box', 'fillet', 'hole'],
    'Golden corpus E2E loop must exercise Boolean Cut, Fillet, and Hole downstream modifications',
  );

  // Also verify downstream Chamfer E2E modification loop on the imported AP214 Flanged Bearing Housing!
  const housingEntry = entries[0];
  const chamferCheck = evaluateStepCorpusEntry(housingEntry.stepText, {
    ...housingEntry.expectation,
    downstreamModification: {
      kind: 'chamfer',
      targetPartName: 'FLANGED_BEARING_HOUSING_M24',
      edgeAxis: 'z',
      edgeNearPointMM: [-40, -40, 6],
      distanceMM: 3,
      expectedRemovedVolumeMM3: 0.5 * 3 * 3 * 12, // 54.0 mm^3
    },
  });
  assert.equal(chamferCheck.passed, true, `Chamfer E2E failed: ${chamferCheck.mismatches.join('; ')}`);
  assert.equal(chamferCheck.downstreamModification.reImportedWatertight, true);
});

test('#4942 Track 3 & #4919: Loss Classification gate rejects silent entity drops, missing colors, missing part names, undeclared layers, and tampered digests', async () => {
  const { computeStepSha256Hex, evaluateStepCorpusEntry } = await loadInteropBenchmarkModule();
  const { entries } = loadCorpusEntries();
  const base = entries[1]; // AP242 multi-part assembly with 0 declared losses

  // 1. Tampered content triggers SHA-256 mismatch
  const tampered = base.stepText + '/* trailing byte */\n';
  const rSha = evaluateStepCorpusEntry(tampered, base.expectation);
  assert.equal(rSha.passed, false);
  assert.equal(rSha.sha256Matched, false);

  // 2. Undeclared PRESENTATION_LAYER_ASSIGNMENT is caught (zero silent metadata drops)
  const solidIdMatch = base.stepText.match(/#(\d+)\s*=\s*MANIFOLD_SOLID_BREP\s*\(/);
  assert.ok(solidIdMatch);
  const withLayer = base.stepText.replace(
    /\nENDSEC;\nEND-ISO-10303-21;\s*$/,
    `\n#999901=PRESENTATION_LAYER_ASSIGNMENT('UNDECLARED_LAYER','',(#${solidIdMatch[1]}));\nENDSEC;\nEND-ISO-10303-21;\n`,
  );
  const rLayer = evaluateStepCorpusEntry(withLayer, {
    ...base.expectation,
    sha256: computeStepSha256Hex(withLayer),
  });
  assert.equal(rLayer.passed, false);
  assert.equal(rLayer.lossClassification.countsByCategory['presentation-layer'], 1);
  assert.equal(rLayer.lossClassification.silentDropFree, false);

  // 3. Stripped STYLED_ITEM color is caught as missing-color
  const strippedColor = base.stepText.replace(/COLOUR_RGB\('',[^)]+\)/g, "COLOUR_RGB('',1.,1.,1.)");
  const rColor = evaluateStepCorpusEntry(strippedColor, {
    ...base.expectation,
    sha256: computeStepSha256Hex(strippedColor),
  });
  assert.equal(rColor.passed, false);
  assert.ok(rColor.lossClassification.countsByCategory['missing-color'] >= 1);

  // 4. Renamed/missing PRODUCT part name is caught as missing-part-name
  const strippedName = base.stepText.replace(/'CLAMP_COLLAR_RING'/g, "'RENAMED_UNKNOWN_PART'");
  const rName = evaluateStepCorpusEntry(strippedName, {
    ...base.expectation,
    sha256: computeStepSha256Hex(strippedName),
  });
  assert.equal(rName.passed, false);
  assert.ok(rName.lossClassification.countsByCategory['missing-part-name'] >= 1);

  // 5. Orphaned unreferenced MANIFOLD_SOLID_BREP is caught as dropped-solid-entity
  const closedShellMatch = base.stepText.match(/#(\d+)\s*=\s*CLOSED_SHELL\s*\(/);
  assert.ok(closedShellMatch);
  const withOrphanSolid = base.stepText.replace(
    /\nENDSEC;\nEND-ISO-10303-21;\s*$/,
    `\n#999902=MANIFOLD_SOLID_BREP('ORPHAN_DROPPED_SOLID',#${closedShellMatch[1]});\nENDSEC;\nEND-ISO-10303-21;\n`,
  );
  const rOrphan = evaluateStepCorpusEntry(withOrphanSolid, {
    ...base.expectation,
    sha256: computeStepSha256Hex(withOrphanSolid),
  });
  assert.equal(rOrphan.passed, false);
  assert.equal(rOrphan.lossClassification.countsByCategory['dropped-solid-entity'], 1);
  assert.equal(rOrphan.lossClassification.silentDropFree, false);
});

test('#4942 Track 3 Phase 4: Curved NURBS Golden Corpus (loft+fillet+shell organic housing, 3D swept pipe, revolve+hole) passes Export -> Import -> Heal -> Downstream Op -> Re-Export -> Re-Import with volRelErr <= 1e-6', async () => {
  const { evaluateCadPart, evaluateCurvedNurbsStepCorpusCase } = await loadInteropBenchmarkModule();

  const closedQuadBSpline = (pts) => {
    const n = pts.length;
    return Array.from({ length: n }, (_, i) => {
      const a = pts[(i + n - 1) % n], b = pts[i], c = pts[(i + 1) % n];
      const p0 = [0.5 * (a[0] + b[0]), 0.5 * (a[1] + b[1])];
      const p2 = [0.5 * (b[0] + c[0]), 0.5 * (b[1] + c[1])];
      return { kind: 'nurbs', start: p0, degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [p0, b, p2], weights: [1, 1, 1] };
    });
  };
  const regOval = (n, rx, ry) => Array.from({ length: n }, (_, i) => {
    const th = (2 * Math.PI * i) / n;
    return [rx * Math.cos(th), ry * Math.sin(th)];
  });

  // 1. Curved organic housing: mixed-count smooth spline loft (6->8->6) -> top rim fillet (r=2.0) -> open-bottom shell (t=1.0)
  const housingBase = [
    { id: 'k0', kind: 'sketch', profile: 'loop', segments: closedQuadBSpline(regOval(6, 20, 16)) },
    { id: 'k1', kind: 'sketch', profile: 'loop', segments: closedQuadBSpline(regOval(8, 25, 21)) },
    { id: 'k2', kind: 'sketch', profile: 'loop', segments: closedQuadBSpline(regOval(6, 17, 14)) },
    { id: 'lf', kind: 'loft', smooth: true, sections: [{ sketch: 'k0', z: 0 }, { sketch: 'k1', z: 24 }, { sketch: 'k2', z: 48 }] },
  ];
  const lfBrep = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: housingBase }).outputs.at(-1).brep;
  const faceOfLoop = new Map(lfBrep.loops.map((lp) => [lp.id, lp.face]));
  const edgeById = new Map(lfBrep.edges.map((e) => [e.id, e]));
  const topCapId = lfBrep.faces.find((f) => f.name === 'lf.top').id;
  const topRimEdges = [...new Set(lfBrep.coedges.filter((c) => faceOfLoop.get(c.loop) === topCapId).map((c) => c.edge))].map((id) => edgeById.get(id).name);

  const housingBrep = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      ...housingBase,
      { id: 'fl', kind: 'fillet', target: 'lf', edges: topRimEdges, radius: 2.0 },
      { id: 'sh', kind: 'shell', target: 'fl', thickness: 1.0, open: ['lf.bottom'] },
    ],
  }).outputs.at(-1).brep;

  const housingRes = evaluateCurvedNurbsStepCorpusCase({
    id: 'curved-loft-fillet-shell-housing-ap242',
    partName: 'ORGANIC_LOFT_FILLET_SHELL_HOUSING',
    brep: housingBrep,
    densityGPerCm3: 2.7,
    schema: 'AP242',
    maxVolumeRelError: 1e-6,
    downstreamModification: {
      kind: 'hole',
      centerXYMM: [0, 0],
      radiusMM: 3.0,
      zMinMM: 45,
      zMaxMM: 51,
      expectedRemovedVolumeMM3: Math.PI * 9 * 1.0,
    },
  });
  assert.equal(housingRes.passed, true, `Organic loft+fillet+shell STEP corpus failed: ${housingRes.mismatches.join(' | ')}`);
  assert.equal(housingRes.healedWatertight, true);
  assert.equal(housingRes.healedStrictValid, true);
  assert.ok(housingRes.initialRoundTripVolumeRelError <= 1e-6);
  assert.ok(housingRes.downstreamModification.roundTripVolumeRelError <= 1e-6);

  // 2. 3D swept curved pipe (circular cross-section swept along 3D cubic B-spline spine) + downstream boolean port cut
  const pipeBrep = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sec', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 6 },
      {
        id: 'pipe',
        kind: 'sweep-curve',
        sketch: 'sec',
        path: {
          kind: 'nurbs',
          degree: 3,
          knots: [0, 0, 0, 0, 1, 1, 1, 1],
          controlPoints: [[0, 0, 0], [0, 0, 22], [18, 12, 42], [38, 18, 56]],
          weights: [1, 1, 1, 1],
        },
      },
    ],
  }).outputs.at(-1).brep;

  const pipeRes = evaluateCurvedNurbsStepCorpusCase({
    id: 'curved-3d-swept-pipe-ap242',
    partName: 'CURVED_3D_SWEPT_PIPE',
    brep: pipeBrep,
    densityGPerCm3: 7.85,
    schema: 'AP242',
    maxVolumeRelError: 1e-6,
    downstreamModification: {
      kind: 'boolean-cut-box',
      minMM: [-2, -10, 4],
      maxMM: [2, 10, 12],
      minRemovedVolumeMM3: 100,
    },
  });
  assert.equal(pipeRes.passed, true, `3D swept pipe STEP corpus failed: ${pipeRes.mismatches.join(' | ')}`);
  assert.equal(pipeRes.healedWatertight, true);
  assert.equal(pipeRes.healedStrictValid, true);
  assert.ok(pipeRes.initialRoundTripVolumeRelError <= 1e-6);
  assert.ok(pipeRes.downstreamModification.roundTripVolumeRelError <= 1e-6);

  // 3. Revolved curved flanged nozzle (cylindrical flange + concave toroidal neck) + downstream flange bolt hole
  const nozzleBrep = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'prof',
        kind: 'sketch',
        plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
        profile: 'loop',
        segments: [
          { kind: 'line', start: [8, 0] },
          { kind: 'line', start: [26, 0] },
          { kind: 'line', start: [26, 6] },
          { kind: 'arc', start: [18, 6], center: [18, 14], direction: 'cw' },
          { kind: 'line', start: [10, 14] },
          { kind: 'line', start: [10, 24] },
          { kind: 'line', start: [8, 24] },
        ],
      },
      { id: 'nozzle', kind: 'revolve', sketch: 'prof', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
    ],
  }).outputs.at(-1).brep;

  const nozzleRes = evaluateCurvedNurbsStepCorpusCase({
    id: 'curved-revolve-nozzle-hole-ap242',
    partName: 'REVOLVED_CURVED_FLANGED_NOZZLE',
    brep: nozzleBrep,
    densityGPerCm3: 7.85,
    schema: 'AP242',
    maxVolumeRelError: 1e-6,
    downstreamModification: {
      kind: 'hole',
      centerXYMM: [21, 0],
      radiusMM: 2.5,
      zMinMM: -1,
      zMaxMM: 8,
      expectedRemovedVolumeMM3: Math.PI * 6.25 * 6.0,
    },
  });
  assert.equal(nozzleRes.passed, true, `Revolve+hole STEP corpus failed: ${nozzleRes.mismatches.join(' | ')}`);
  assert.equal(nozzleRes.healedWatertight, true);
  assert.equal(nozzleRes.healedStrictValid, true);
  assert.ok(nozzleRes.initialRoundTripVolumeRelError <= 1e-6);
  assert.ok(nozzleRes.downstreamModification.roundTripVolumeRelError <= 1e-6);
});
