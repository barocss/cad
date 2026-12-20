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
            evaluateStepCorpusEntry,
            evaluateStepGoldenCorpus,
          } from ${JSON.stringify(interopEntry)};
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
