import assert from 'node:assert/strict';
import test from 'node:test';
import { starterDoc, type StudioDoc } from '@barocss/cad-model/doc';
import {
  createBlankConfigurationRow,
  exportRowsToCsv,
  extractSuppressibleFeatures,
  formatBboxMM,
  formatSignedDelta,
  generateQuickFamilyRows,
  importRowsFromCsv,
  materializeDesignRow,
  runDesignTableEvaluation,
  safeDiffConfigurations,
  seedDesignTableRows,
  setRowParameterValue,
  toggleRowFeatureSuppression,
} from '../src/ui/designTablePanelModel';

test('DesignTablePanel model seeds Baseline + generates feature-suppression family on starter Bracket-01', () => {
  const doc = starterDoc();
  const suppressible = extractSuppressibleFeatures(doc);
  assert.ok(suppressible.length >= 1, 'starter Bracket-01 should expose at least one suppressible feature');
  assert.ok(
    suppressible.every((f) => !/#\d+/.test(f.label)),
    'feature labels must never expose raw #<digits> references',
  );

  const initialRows = seedDesignTableRows(doc);
  assert.equal(initialRows.length, 1);
  assert.equal(initialRows[0].name, 'Baseline');

  const extra = generateQuickFamilyRows(doc, initialRows);
  assert.ok(extra.length >= 1, 'should generate at least one suppression variant');
  const allRows = [...initialRows, ...extra];

  const { report, audit } = runDesignTableEvaluation(doc, allRows);
  assert.equal(report.totalCount, allRows.length);
  assert.equal(report.passedCount, allRows.length);
  assert.equal(report.allValid, true);
  assert.equal(audit.passed, true);
  assert.ok(report.minMassG !== null && report.maxMassG !== null);
  assert.ok(report.maxMassG > report.minMassG, 'suppressing hole/fillet should change part mass');

  // Envelope cap tighter than maxMassG triggers a violation
  const tightAudit = runDesignTableEvaluation(doc, allRows, report.minMassG + 0.01).audit;
  assert.equal(tightAudit.passed, false);
  assert.ok(tightAudit.violations.some((v) => v.ruleId === 'MAX_MASS'));

  // 2-variant comparison produces exact delta mass & volume
  const diff = safeDiffConfigurations(report, allRows[0].name, allRows[1].name);
  assert.ok(diff !== null);
  assert.ok(diff.deltaMassG !== null && Math.abs(diff.deltaMassG) > 0.05);
  assert.ok(diff.suppressionDiffs.length >= 1);

  // Applying the second variant produces a valid modified StudioDoc with suppressed feature
  const applied = materializeDesignRow(doc, allRows[1]);
  assert.ok(applied.nodes.some((n) => n.suppressed === true));

  // Re-applying Baseline explicitly unsuppresses features back to active state (#3013)
  const restored = materializeDesignRow(applied, allRows[0]);
  assert.equal(restored.nodes.some((n) => n.suppressed === true), false);
});

test('DesignTablePanel model supports parametric family scaling, manual edits, and lossless CSV round-trip', () => {
  const base = starterDoc();
  const paramDoc: StudioDoc = {
    ...base,
    parameters: { W: 60, H: 12 },
    configurations: {
      Standard: { W: 60, H: 12 },
    },
  };

  const seeded = seedDesignTableRows(paramDoc);
  assert.equal(seeded.length, 1);
  assert.equal(seeded[0].name, 'Standard');

  const family = generateQuickFamilyRows(paramDoc, seeded);
  assert.equal(family.length, 2);
  assert.equal(family[0].name, 'Compact');
  assert.equal(family[0].parameters.W, 51);
  assert.equal(family[1].name, 'Heavy');
  assert.equal(family[1].parameters.W, 69);

  const blank = createBlankConfigurationRow(paramDoc, [...seeded, ...family], 'Custom');
  const edited = setRowParameterValue(blank, 'W', 80);
  const feat = extractSuppressibleFeatures(paramDoc)[0];
  const toggled = feat ? toggleRowFeatureSuppression(edited, feat.key, feat.defaultSuppressed) : edited;

  const rows = [...seeded, ...family, toggled];
  const { report } = runDesignTableEvaluation(paramDoc, rows);
  const csv = exportRowsToCsv(rows, report);
  assert.ok(csv.includes('Configuration,PartNumber,Material,Density_g_cm3,H,W'));
  if (feat) {
    assert.ok(csv.includes(`$STATE@${feat.key}`), 'CSV export should include SolidWorks $STATE column');
  }

  const reimported = importRowsFromCsv(csv);
  assert.equal(reimported.length, rows.length);
  assert.equal(reimported[3].name, 'Custom');
  assert.equal(reimported[3].parameters.W, 80);
  if (feat) {
    assert.equal(reimported[3].suppressed?.[feat.key], true);
  }

  assert.equal(formatSignedDelta(1.25, 'g', 4.5), '+1.25 g (+4.5%)');
  assert.equal(formatBboxMM([60, 40, 12]), '60.0 × 40.0 × 12.0 mm');
});
