import test from 'node:test';
import assert from 'node:assert/strict';

import type { StudioDoc } from '../src/doc/types';
import { emptyDoc, withNode } from '../src/doc';
import {
  evaluateDesignTable,
  diffDesignConfigurations,
  auditDesignTableEnvelope,
  exportDesignTableCsv,
  importDesignTableCsv,
  type DesignTable,
} from '../src/engine/designTables';

function makeBracketPlateDoc(): StudioDoc {
  let doc: StudioDoc = {
    ...emptyDoc(),
    parameters: { W: 40, D: 30, H: 8, holeR: 6 },
  };
  doc = withNode(doc, {
    id: 'skBase',
    kind: 'sketch',
    profile: 'rectangle',
    min: [0, 0],
    max: [{ parameter: 'W' }, { parameter: 'D' }],
  });
  doc = withNode(doc, {
    id: 'base',
    kind: 'extrude',
    sketch: 0,
    height: { parameter: 'H' },
  });
  doc = withNode(doc, {
    id: 'skHole',
    kind: 'sketch',
    profile: 'circle',
    center: [20, 15],
    radius: { parameter: 'holeR' },
  });
  doc = withNode(doc, {
    id: 'holeTool',
    kind: 'extrude',
    sketch: 2,
    height: { parameter: 'H' },
  });
  doc = withNode(doc, {
    id: 'centerBoreCut',
    kind: 'difference',
    parent: { node: 1, side: 'solid' },
    tool: { node: 3, side: 'solid' },
  });
  return doc;
}

const FAMILY_TABLE: DesignTable = {
  name: 'MountingPlateFamily',
  defaultConfiguration: 'Al-Compact',
  densityGPerCm3: 2.7,
  rows: [
    {
      name: 'Al-Compact',
      partNumber: 'PLT-AL-40',
      material: 'Al-6061',
      densityGPerCm3: 2.7,
      parameters: { W: 40, D: 30, H: 8, holeR: 6 },
      suppressed: { skHole: false, holeTool: false, centerBoreCut: false },
    },
    {
      name: 'Al-Blank',
      partNumber: 'PLT-AL-40-BLK',
      material: 'Al-6061',
      densityGPerCm3: 2.7,
      parameters: { W: 40, D: 30, H: 8, holeR: 6 },
      suppressed: { skHole: true, holeTool: true, centerBoreCut: true },
    },
    {
      name: 'Steel-Heavy',
      partNumber: 'PLT-ST-60',
      material: 'Steel-1018',
      densityGPerCm3: 7.85,
      parameters: { W: 60, D: 40, H: 12, holeR: 8 },
      suppressed: { skHole: false, holeTool: false, centerBoreCut: false },
    },
    {
      name: 'Ti-Light',
      partNumber: 'PLT-TI-50',
      material: 'Ti-6Al-4V',
      densityGPerCm3: 4.43,
      parameters: { W: 50, D: 35, H: 10, holeR: 9 },
      suppressed: { skHole: false, holeTool: false, centerBoreCut: false },
    },
  ],
};

test('Design Table Batch Evaluation & Configuration Diff: parameters, feature suppression ($STATE), per-row material density', () => {
  const baseDoc = makeBracketPlateDoc();
  const report = evaluateDesignTable(baseDoc, FAMILY_TABLE);

  assert.equal(report.totalCount, 4);
  assert.equal(report.passedCount, 4);
  assert.equal(report.failedCount, 0);
  assert.equal(report.allValid, true);

  const alCompact = report.variants.find((v) => v.name === 'Al-Compact')!;
  const alBlank = report.variants.find((v) => v.name === 'Al-Blank')!;
  const steelHeavy = report.variants.find((v) => v.name === 'Steel-Heavy')!;

  // Exact volumes:
  // Al-Blank (bore suppressed): 40 * 30 * 8 = 9600 mm^3
  // Al-Compact (with R=6 bore): 9600 - pi * 36 * 8 = 8695.22 mm^3
  // Steel-Heavy (60*40*12 - pi*64*12): 26387.26 mm^3, mass = V/1000 * 7.85 = 207.14 g
  const expectedCompactVol = 40 * 30 * 8 - Math.PI * 36 * 8;
  const expectedSteelVol = 60 * 40 * 12 - Math.PI * 64 * 12;
  assert.ok(Math.abs((alBlank.volumeMM3 ?? 0) - 9600) < 1e-2, `blank vol=${alBlank.volumeMM3}`);
  assert.ok(Math.abs((alCompact.volumeMM3 ?? 0) - expectedCompactVol) < 1.0, `compact vol=${alCompact.volumeMM3}`);
  assert.ok(Math.abs((steelHeavy.volumeMM3 ?? 0) - expectedSteelVol) < 2.0, `steel vol=${steelHeavy.volumeMM3}`);
  assert.ok(Math.abs((steelHeavy.massG ?? 0) - (expectedSteelVol / 1000) * 7.85) < 0.05);

  // Diff Al-Compact vs Al-Blank: exact suppression flips and exact bore volume delta
  const blankDiff = diffDesignConfigurations(report, 'Al-Compact', 'Al-Blank');
  assert.equal(blankDiff.parameterDiffs.length, 0);
  assert.equal(blankDiff.suppressionDiffs.length, 3);
  assert.ok(Math.abs((blankDiff.deltaVolumeMM3 ?? 0) - Math.PI * 36 * 8) < 1.0);

  // Diff Al-Compact vs Steel-Heavy: exact bbox delta [+20, +10, +4]
  const steelDiff = diffDesignConfigurations(report, 'Al-Compact', 'Steel-Heavy');
  assert.equal(steelDiff.parameterDiffs.length, 4);
  assert.ok(steelDiff.deltaBboxMM !== null);
  assert.ok(Math.abs(steelDiff.deltaBboxMM[0] - 20) < 1e-3);
  assert.ok(Math.abs(steelDiff.deltaBboxMM[1] - 10) < 1e-3);
  assert.ok(Math.abs(steelDiff.deltaBboxMM[2] - 4) < 1e-3);
});

test('Design Table Envelope Audit & SolidWorks-style CSV Round-Trip', () => {
  const baseDoc = makeBracketPlateDoc();
  const report = evaluateDesignTable(baseDoc, FAMILY_TABLE);

  // Generous envelope passes all 4 variants
  const passAudit = auditDesignTableEnvelope(report, {
    maxMassG: 250,
    maxBboxMM: [80, 60, 20],
  });
  assert.equal(passAudit.passed, true);
  assert.equal(passAudit.violations.length, 0);

  // Tightened envelope catches Steel-Heavy exceeding maxMassG (100 g) and maxBbox X (55 mm)
  const failAudit = auditDesignTableEnvelope(report, {
    maxMassG: 100,
    maxBboxMM: [55, 50, 20],
    customRules: [
      {
        id: 'SKU_PREFIX',
        check: (v) => (v.partNumber?.startsWith('PLT-') ? null : 'partNumber must start with PLT-'),
      },
    ],
  });
  assert.equal(failAudit.passed, false);
  assert.ok(failAudit.violations.some((x) => x.configuration === 'Steel-Heavy' && x.ruleId === 'MAX_MASS'));
  assert.ok(failAudit.violations.some((x) => x.configuration === 'Steel-Heavy' && x.ruleId === 'MAX_BBOX_X'));

  // SolidWorks-style CSV export (including $STATE@... and computed $MASS_g) -> re-import -> identical re-evaluation!
  const csv = exportDesignTableCsv(FAMILY_TABLE, report);
  assert.ok(csv.includes('$STATE@centerBoreCut'));
  assert.ok(csv.includes('$MASS_g'));

  const reimported = importDesignTableCsv(csv, { name: 'Reimported', densityGPerCm3: 2.7 });
  assert.equal(reimported.rows.length, 4);
  const reReport = evaluateDesignTable(baseDoc, reimported);
  assert.equal(reReport.allValid, true);
  for (let i = 0; i < report.variants.length; i++) {
    assert.equal(reReport.variants[i].name, report.variants[i].name);
    assert.ok(
      Math.abs((reReport.variants[i].massG ?? 0) - (report.variants[i].massG ?? 0)) < 1e-6,
      `CSV round-trip mass mismatch on ${report.variants[i].name}`,
    );
  }
});
