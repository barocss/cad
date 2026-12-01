import test from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyDoc,
  withNode,
  type StudioDoc,
} from '@barocss/cad-model/doc';
import {
  buildReleaseEvidenceBundle,
  readZipEntries,
  RELEASE_CERTIFICATE_PATH,
  verifyReleaseEvidenceBundle,
} from '../src/files/releaseEvidenceBundle';
import { buildExportMenuItems } from '../src/ui/ExportMenu';

const dec = new TextDecoder();

const baselineBracket: StudioDoc = {
  ...withNode(
    withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 20] }),
    { kind: 'extrude', sketch: 0, height: 10 },
  ),
  parameters: { width: 40, height: 10 },
  process: 'fdm',
  drawing: {
    sheet: 'A4',
    projection: 'third',
    hidden: true,
    dimensions: [
      {
        id: 'd1',
        kind: 'linear',
        view: 'front',
        orient: 'horizontal',
        place: [20, -8],
        a: { edge: 'n1.side0|n1.top', near: [0, 0, 10], at: 'end' },
        b: { edge: 'n1.side1|n1.top', near: [40, 0, 10], at: 'end' },
        tol: { kind: 'symmetric', value: 0.2 },
      },
    ],
  },
};

const releasedBracket: StudioDoc = {
  ...withNode(
    withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 25] }),
    { kind: 'extrude', sketch: 0, height: 12 },
  ),
  parameters: { width: 50, height: 12 },
  process: 'fdm',
  requirements: [
    {
      id: 'req-width-50',
      hard: true,
      basis: 'stated',
      source: 'Pilot bracket spec rev B: width 50 mm',
      check: { query: { fn: 'bbox', axis: 'x' }, op: '==', value: 50, tol: 0.1, unit: 'mm' },
    },
    {
      id: 'req-height-12',
      hard: true,
      basis: 'stated',
      source: 'Pilot bracket spec rev B: height 12 mm',
      check: { query: { fn: 'bbox', axis: 'z' }, op: '==', value: 12, tol: 0.1, unit: 'mm' },
    },
  ],
  drawing: {
    sheet: 'A4',
    projection: 'third',
    hidden: true,
    dimensions: [
      {
        id: 'd1',
        kind: 'linear',
        view: 'front',
        orient: 'horizontal',
        place: [25, -10],
        a: { edge: 'n1.side0|n1.top', near: [0, 0, 12], at: 'end' },
        b: { edge: 'n1.side1|n1.top', near: [50, 0, 12], at: 'end' },
        tol: { kind: 'symmetric', value: 0.1 },
      },
    ],
  },
  history: [
    {
      id: 'h1',
      kind: 'accept',
      at: '2026-12-01T08:30:00.000Z',
      proposal: 'prop-release-1',
      by: { agent: 'user' },
    },
  ],
};

test('Release Evidence Bundle packages .bcad, STEP, SVG, PDF, BOM CSV, and verifies SHA-256 certificate from .zip', async () => {
  const bundle = await buildReleaseEvidenceBundle({
    doc: releasedBracket,
    name: 'Mounting Bracket RevB',
    baselineDoc: baselineBracket,
    branch: 'release/rev-b',
    versionId: 'v00000000000000ab',
    versionName: 'Rev B Pilot',
    savedApprovalDigest: 'a'.repeat(64),
    taskRun: {
      runId: 'run_938',
      attemptId: 'att_1',
      proposalId: 'prop-release-1',
      decision: 'approved',
      decidedAt: '2026-12-01T08:31:00.000Z',
    },
    approvers: [
      {
        kind: 'ai',
        id: 'barocss-reviewer:v2',
        name: 'BaroCSS Review Agent',
        role: 'automated-verifier',
        approvedAt: '2026-12-01T08:29:00.000Z',
        decision: 'verified',
        note: 'All Hard Specs and DFM checks passed',
      },
    ],
    timestamp: '2026-12-01T09:00:00.000Z',
  });

  assert.equal(bundle.fileName, 'Mounting-Bracket-RevB-release-evidence.zip');
  assert.ok(bundle.zip.byteLength > 500, 'ZIP should be non-empty');

  // Round-trip ZIP entries and inspect every required artifact
  const entries = await readZipEntries(bundle.zip);
  const paths = [...entries.keys()].sort();
  assert.ok(paths.includes('source/Mounting-Bracket-RevB.bcad'), `missing .bcad in ${paths}`);
  assert.ok(paths.includes('cad/Mounting-Bracket-RevB.step'), `missing .step in ${paths}`);
  assert.ok(paths.includes('drawing/Mounting-Bracket-RevB.svg'), `missing .svg in ${paths}`);
  assert.ok(paths.includes('drawing/Mounting-Bracket-RevB.pdf'), `missing .pdf in ${paths}`);
  assert.ok(paths.includes('bom/Mounting-Bracket-RevB-bom.csv'), `missing bom.csv in ${paths}`);
  assert.ok(paths.includes('evidence/approval-evidence.json'), `missing approval-evidence.json in ${paths}`);
  assert.ok(paths.includes(RELEASE_CERTIFICATE_PATH), `missing ${RELEASE_CERTIFICATE_PATH} in ${paths}`);

  // Validate artifact file contents
  const stepText = dec.decode(entries.get('cad/Mounting-Bracket-RevB.step')!);
  assert.match(stepText, /^ISO-10303-21;/);
  const svgText = dec.decode(entries.get('drawing/Mounting-Bracket-RevB.svg')!);
  assert.match(svgText, /<svg\b/);
  const pdfText = dec.decode(entries.get('drawing/Mounting-Bracket-RevB.pdf')!);
  assert.match(pdfText, /^%PDF-1\.4/);
  const bomText = dec.decode(entries.get('bom/Mounting-Bracket-RevB-bom.csv')!);
  assert.match(bomText, /item no\.,item,qty/);

  // Cryptographic verification of the raw ZIP archive
  const verified = await verifyReleaseEvidenceBundle(bundle.zip);
  assert.equal(verified.valid, true, JSON.stringify(verified.errors));
  assert.equal(verified.intact, true);
  assert.equal(verified.complete, true, JSON.stringify(bundle.certificate.issues));
  assert.ok(verified.certificate);

  const cert = verified.certificate;
  assert.equal(cert.release.branch, 'release/rev-b');
  assert.equal(cert.release.versionName, 'Rev B Pilot');
  assert.equal(cert.hardSpecs.total, 2);
  assert.equal(cert.hardSpecs.passed, 2);
  assert.equal(cert.hardSpecs.allPassed, true);
  assert.equal(cert.dfm.process, 'fdm');
  assert.ok(cert.dfm.rules.length > 0);
  assert.equal(cert.stepReport.included, true);
  assert.equal(cert.diffSummary.hasBaseline, true);
  assert.equal(cert.diffSummary.same, false);
  assert.ok(cert.diffSummary.parametersChanged >= 2);
  assert.equal(cert.diffSummary.drawingDimensionChanges, 1);
  assert.equal(cert.provenance.approvers.length, 2, 'Should record both human (from history) and AI approver');
  assert.ok(cert.provenance.approvers.some(a => a.kind === 'human'));
  assert.ok(cert.provenance.approvers.some(a => a.kind === 'ai'));
  assert.equal(cert.provenance.taskRun?.runId, 'run_938');
  assert.equal(cert.signature.algorithm, 'SHA-256');
  assert.equal(cert.signature.certificateSha256.length, 64);
  assert.equal(cert.signature.merkleRootSha256.length, 64);
});

test('verifyReleaseEvidenceBundle detects tampering in STEP, SVG, BOM CSV, .bcad, and release-certificate.json', async () => {
  const bundle = await buildReleaseEvidenceBundle({
    doc: releasedBracket,
    name: 'TamperCheck',
    timestamp: '2026-12-01T09:05:00.000Z',
  });

  const baselineVerify = await verifyReleaseEvidenceBundle(bundle.files);
  assert.equal(baselineVerify.valid, true);

  for (const targetPath of [
    'cad/TamperCheck.step',
    'drawing/TamperCheck.svg',
    'bom/TamperCheck-bom.csv',
    'source/TamperCheck.bcad',
  ]) {
    const mutated = new Map(bundle.files);
    const orig = mutated.get(targetPath)!;
    const copy = orig.slice();
    copy[copy.length - 1] ^= 0x01;
    mutated.set(targetPath, copy);
    const check = await verifyReleaseEvidenceBundle(mutated);
    assert.equal(check.valid, false, `Expected tamper detection for ${targetPath}`);
    assert.equal(check.intact, false);
    assert.ok(check.tampered.includes(targetPath), `Expected ${targetPath} in tampered list: ${check.tampered}`);
  }

  // Tampering with release-certificate.json itself (e.g. changing complete/approvers without re-signing)
  const mutatedCert = new Map(bundle.files);
  const certObj = JSON.parse(dec.decode(mutatedCert.get(RELEASE_CERTIFICATE_PATH)!));
  certObj.release.versionName = 'Forged Version';
  mutatedCert.set(RELEASE_CERTIFICATE_PATH, new TextEncoder().encode(JSON.stringify(certObj)));
  const certCheck = await verifyReleaseEvidenceBundle(mutatedCert);
  assert.equal(certCheck.valid, false);
  assert.ok(certCheck.tampered.includes(RELEASE_CERTIFICATE_PATH));
});

test('ExportMenu includes one-click Export Release Evidence Pack action when configured', () => {
  let triggered = 0;
  const items = buildExportMenuItems({
    stl() {},
    async threeMf() {},
    async step() {},
    releaseBundle: { run: () => { triggered++; }, disabled: false },
  });
  const releaseItem = items.find(i => i.id === 'release-evidence-bundle');
  assert.ok(releaseItem);
  assert.equal(releaseItem.label, 'Export Release Evidence Pack');
  assert.equal(releaseItem.disabled, false);
  releaseItem.run();
  assert.equal(triggered, 1);
});
