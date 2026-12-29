import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { encodeStudioFile } from '@barocss/cad-model/engine/container';
import { withNode } from '@barocss/cad-model/doc/graph';
import { emptyDoc, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { buildDocSnapshot, checkDocument, exportDocument } from '../src/index.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');
const BIN_PATH = resolve(import.meta.dirname, '../bin/barocss-cad.mjs');
const ENGINE_BCAD = resolve(REPO_ROOT, 'examples/products/engine-1cyl/engine.bcad');

function makeBoxDoc(w = 40, d = 30, h = 10): StudioDoc {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [w, d] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: h });
  return doc;
}

function runBin(args: string[], cwd = REPO_ROOT, input?: string) {
  return spawnSync(process.execPath, [BIN_PATH, ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    timeout: 120_000,
    ...(input !== undefined ? { input } : {}),
  });
}

test('CLI help and commands --schemas report machine-readable JSON Schemas', () => {
  const helpRes = runBin(['--help']);
  assert.equal(helpRes.status, 0);
  assert.match(helpRes.stdout, /barocss-cad check/);
  assert.match(helpRes.stdout, /barocss-cad export-snapshot/);
  assert.match(helpRes.stdout, /barocss-cad commands \[--schemas\]/);
  assert.match(helpRes.stdout, /barocss-cad mcp \[--structured\]/);

  const schemaRes = runBin(['commands', '--schemas']);
  assert.equal(schemaRes.status, 0, schemaRes.stderr);
  const catalog = JSON.parse(schemaRes.stdout) as {
    schema: string;
    version: number;
    jsonSchemaDialect: string;
    modelingCommands: Array<{ id: string; group: string; inputSchema: Record<string, unknown> }>;
    agentGroups: Array<{ name: string; actions: string[]; inputSchema: Record<string, unknown> }>;
    agentActions: Array<{ name: string; inputSchema: Record<string, unknown> }>;
    mcpStructuredTools: Array<{ name: string; inputSchema: Record<string, unknown>; outputSchema: Record<string, unknown> }>;
    cliCommands: Array<{ name: string }>;
  };

  assert.equal(catalog.schema, 'barocss-cad-commands-schemas');
  assert.equal(catalog.version, 1);
  assert.ok(catalog.modelingCommands.some(c => c.id === 'box' && c.group === 'create'));
  assert.ok(catalog.modelingCommands.some(c => c.id === 'fillet' && c.group === 'modify'));
  assert.ok(catalog.modelingCommands.some(c => c.id === 'measure' && c.group === 'inspect'));
  assert.equal(catalog.agentGroups.length, 13);
  assert.ok(catalog.agentActions.some(a => a.name === 'add_mate'));
  assert.ok(catalog.agentActions.some(a => a.name === 'drawing_issues'));
  assert.ok(catalog.agentActions.some(a => a.name === 'check_spec'));
  assert.ok(catalog.mcpStructuredTools.some(t => t.name === 'export_snapshot' && Boolean(t.outputSchema)));
  assert.ok(catalog.cliCommands.some(c => c.name === 'export-snapshot'));
});

test('CLI check reports strict B-rep validity, drawing, assembly, and requirement exit codes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-cad-cli-check-'));
  try {
    const partPath = join(dir, 'plate.bcad');
    const badReqPath = join(dir, 'plate-fail-req.bcad');
    const brokenPath = join(dir, 'broken.bcad');

    const box = makeBoxDoc(40, 30, 10);
    await import('node:fs/promises').then(fs => fs.writeFile(partPath, encodeStudioFile(box)));

    const okRes = runBin(['check', partPath]);
    assert.equal(okRes.status, 0, okRes.stderr || okRes.stdout);
    const okJson = JSON.parse(okRes.stdout);
    assert.equal(okJson.schema, 'barocss-cad-check');
    assert.equal(okJson.ok, true);
    assert.equal(okJson.exitCode, 0);
    assert.equal(okJson.brep.valid, true);
    assert.equal(okJson.brep.checkedOutputs, 1);
    assert.equal(okJson.brep.issueCount, 0);
    assert.deepEqual(okJson.refusals, []);

    const docWithFailingReq: StudioDoc = {
      ...box,
      requirements: [
        {
          id: 'R1',
          source: 'height must be at least 25 mm',
          hard: true,
          check: { op: '>=', query: { fn: 'bbox', axis: 'z' }, value: 25, unit: 'mm' },
        },
      ],
    };
    await import('node:fs/promises').then(fs => fs.writeFile(badReqPath, encodeStudioFile(docWithFailingReq)));
    const reqFailRes = runBin(['check', badReqPath]);
    assert.equal(reqFailRes.status, 3);
    const reqFailJson = JSON.parse(reqFailRes.stdout);
    assert.equal(reqFailJson.ok, false);
    assert.equal(reqFailJson.brep.valid, true);
    assert.equal(reqFailJson.requirements.hardFail, true);
    assert.equal(reqFailJson.requirements.failCount, 1);
    assert.equal(reqFailJson.refusals[0].code, 'REQUIREMENT_FAILED');

    const brokenDoc = withNode(box, { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: ['n1.missing_edge'], radius: 2 });
    await import('node:fs/promises').then(fs => fs.writeFile(brokenPath, encodeStudioFile(brokenDoc)));
    const brokenRes = runBin(['check', brokenPath]);
    assert.equal(brokenRes.status, 1);
    const brokenJson = JSON.parse(brokenRes.stdout);
    assert.equal(brokenJson.ok, false);
    assert.ok(brokenJson.refusals.length > 0);

    const missingRes = runBin(['check', join(dir, 'does-not-exist.bcad')]);
    assert.equal(missingRes.status, 1);
    const missingJson = JSON.parse(missingRes.stdout);
    assert.equal(missingJson.refusals[0].code, 'DOCUMENT_NOT_FOUND');

    // Assembly + drawing check on shipped sample if present
    if (existsSync(ENGINE_BCAD)) {
      const engRes = runBin(['check', ENGINE_BCAD]);
      const engJson = JSON.parse(engRes.stdout);
      assert.equal(engJson.schema, 'barocss-cad-check');
      assert.equal(engJson.assembly.present, true);
      assert.ok(engJson.assembly.instanceCount > 0);
      assert.ok(engJson.brep.checkedOutputs > 0);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI export writes STEP, STL, GLB, SVG, DXF, and PDF deterministically', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-cad-cli-export-'));
  try {
    const partPath = join(dir, 'block.bcad');
    const doc = makeBoxDoc(40, 30, 10);
    await import('node:fs/promises').then(fs => fs.writeFile(partPath, encodeStudioFile(doc)));

    const stepA = join(dir, 'out-a.step');
    const stepB = join(dir, 'out-b.step');
    const stlOut = join(dir, 'out.stl');
    const glbOut = join(dir, 'out.glb');
    const svgOut = join(dir, 'out.svg');
    const dxfOut = join(dir, 'out.dxf');
    const pdfOut = join(dir, 'out.pdf');

    const rStepA = runBin(['export', partPath, '--format', 'step', '--out', stepA, '--name', 'block']);
    const rStepB = runBin(['export', partPath, '--format', 'step', '--out', stepB, '--name', 'block']);
    assert.equal(rStepA.status, 0, rStepA.stdout || rStepA.stderr);
    assert.equal(rStepB.status, 0);
    const jStepA = JSON.parse(rStepA.stdout);
    const jStepB = JSON.parse(rStepB.stdout);
    assert.equal(jStepA.sha256, jStepB.sha256, 'STEP export must be deterministic');
    const stepText = readFileSync(stepA, 'utf8');
    assert.ok(stepText.startsWith('ISO-10303-21;'));
    assert.match(stepText, /END-ISO-10303-21;/);

    const rStl = runBin(['export', partPath, '--format', 'stl', '--out', stlOut]);
    assert.equal(rStl.status, 0, rStl.stdout || rStl.stderr);
    const stlBytes = readFileSync(stlOut);
    const triCount = stlBytes.readUInt32LE(80);
    assert.ok(triCount >= 12);
    assert.equal(stlBytes.byteLength, 84 + 50 * triCount);

    const rGlb = runBin(['export', partPath, '--format', 'glb', '--out', glbOut]);
    assert.equal(rGlb.status, 0, rGlb.stdout || rGlb.stderr);
    const glbBytes = readFileSync(glbOut);
    assert.equal(glbBytes.readUInt32LE(0), 0x46546c67);
    assert.equal(glbBytes.readUInt32LE(4), 2);
    assert.equal(glbBytes.readUInt32LE(8), glbBytes.byteLength);
    const jsonLen = glbBytes.readUInt32LE(12);
    assert.equal(glbBytes.readUInt32LE(16), 0x4e4f534a);
    const gltfJson = JSON.parse(glbBytes.subarray(20, 20 + jsonLen).toString('utf8'));
    assert.equal(gltfJson.asset.version, '2.0');
    assert.equal(gltfJson.meshes.length, 1);

    const rSvg = runBin(['export', partPath, '--format', 'svg', '--out', svgOut]);
    assert.equal(rSvg.status, 0, rSvg.stdout || rSvg.stderr);
    const svgText = readFileSync(svgOut, 'utf8');
    assert.match(svgText, /<svg/);
    assert.match(svgText, /<\/svg>/);

    const rDxf = runBin(['export', partPath, '--format', 'dxf', '--out', dxfOut]);
    assert.equal(rDxf.status, 0, rDxf.stdout || rDxf.stderr);
    const dxfText = readFileSync(dxfOut, 'utf8');
    assert.match(dxfText, /SECTION/);
    assert.match(dxfText, /EOF/);

    const rPdf = runBin(['export', partPath, '--format', 'pdf', '--out', pdfOut]);
    assert.equal(rPdf.status, 0, rPdf.stdout || rPdf.stderr);
    const pdfText = readFileSync(pdfOut).subarray(0, 8).toString('latin1');
    assert.ok(pdfText.startsWith('%PDF-1.4'));

    // Bad format yields exit 2 usage error
    const rBadFmt = runBin(['export', partPath, '--format', 'obj', '--out', join(dir, 'bad.obj')]);
    assert.equal(rBadFmt.status, 2);

    // Empty doc yields deterministic NO_BODY refusal
    const emptyPath = join(dir, 'empty.bcad');
    await import('node:fs/promises').then(fs => fs.writeFile(emptyPath, encodeStudioFile(emptyDoc())));
    assert.throws(() => exportDocument(emptyDoc(), { format: 'glb', out: glbOut }), /NO_BODY/);
    const rEmptyStl = runBin(['export', emptyPath, '--format', 'stl', '--out', join(dir, 'empty.stl')]);
    assert.equal(rEmptyStl.status, 1);
    assert.equal(JSON.parse(rEmptyStl.stdout).refusal.code, 'NO_BODY');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI export-snapshot produces deterministic typed metrics, topology counts, and hashes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-cad-cli-snap-'));
  try {
    const pathA = join(dir, 'box-a.bcad');
    const pathB = join(dir, 'box-b.bcad');
    const doc = makeBoxDoc(40, 30, 10);
    await import('node:fs/promises').then(fs => fs.writeFile(pathA, encodeStudioFile(doc)));
    await import('node:fs/promises').then(fs => fs.writeFile(pathB, encodeStudioFile(doc)));

    const resA = runBin(['export-snapshot', pathA]);
    const resB = runBin(['export-snapshot', pathB]);
    assert.equal(resA.status, 0, resA.stderr || resA.stdout);
    assert.equal(resB.status, 0, resB.stderr || resB.stdout);

    const snapA = JSON.parse(resA.stdout);
    const snapB = JSON.parse(resB.stdout);

    assert.equal(snapA.schema, 'barocss-cad-snapshot');
    assert.equal(snapA.ok, true);
    assert.equal(snapA.bodies.length, 1);
    assert.equal(snapA.bodies[0].volumeMm3, 12000);
    assert.equal(snapA.bodies[0].surfaceAreaMm2, 3800);
    assert.deepEqual(snapA.bodies[0].bboxMm, { min: [0, 0, 0], max: [40, 30, 10] });
    assert.deepEqual(snapA.bodies[0].topology.counts, {
      bodies: 1,
      shells: 1,
      faces: 6,
      loops: 6,
      coedges: 24,
      edges: 12,
      vertices: 8,
    });
    assert.equal(snapA.bodies[0].topology.brepValid, true);
    assert.deepEqual(snapA.refusals, []);
    assert.equal(snapA.snapshotSha256, snapB.snapshotSha256, 'snapshot hash must be invariant across paths/invocations');
    assert.equal(snapA.bodies[0].sha256, snapB.bodies[0].sha256);

    // Direct programmatic check on broken geometry emits refusal
    const broken = withNode(doc, { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: ['n1.missing'], radius: 2 });
    const badSnap = buildDocSnapshot(broken);
    assert.equal(badSnap.ok, false);
    assert.ok(badSnap.refusals.length > 0);
    assert.ok(typeof badSnap.refusals[0].code === 'string');

    // CLI bin entrypoint works directly (via workspace .bin symlink when present, or package bin)
    const workspaceBin = resolve(REPO_ROOT, 'node_modules/.bin/barocss-cad');
    const directBin = existsSync(workspaceBin) ? workspaceBin : BIN_PATH;
    const binOut = execFileSync(directBin, ['check', pathA], { encoding: 'utf8' });
    assert.equal(JSON.parse(binOut).ok, true);
    const directCheck = await checkDocument(doc, pathA);
    assert.equal(directCheck.ok, true);

    // Parametric build script via `barocss-cad run -`
    const runOutBcad = join(dir, 'scripted.bcad');
    const runOutStep = join(dir, 'scripted.step');
    const scriptSrc = `const b = box({ w: 20, d: 20, h: 5 }); hole(b.top, { d: 6, x: 10, y: 10 });`;
    const runRes = runBin(['run', '-', '-o', runOutBcad, '--step', runOutStep, '--check'], REPO_ROOT, scriptSrc);
    assert.equal(runRes.status, 0, runRes.stderr || runRes.stdout);
    const runJson = JSON.parse(runRes.stdout);
    assert.equal(runJson.schema, 'barocss-cad-run');
    assert.equal(runJson.ok, true);
    assert.equal(runJson.check.brep.valid, true);
    assert.ok(existsSync(runOutBcad));
    assert.ok(existsSync(runOutStep));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('barocss-cad CLI exposes thin-extrude command schema and checks open+closed thin-extrude .bcad docs', async () => {
  const cmdRes = runBin(['commands', '--schemas']);
  assert.equal(cmdRes.status, 0, cmdRes.stderr || cmdRes.stdout);
  const schemaOut = JSON.parse(cmdRes.stdout);
  const thinSchema = schemaOut.modelingCommands?.find((c: { id: string }) => c.id === 'thin-extrude');
  assert.ok(thinSchema, 'expected thin-extrude in commands --schemas');

  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'polygon', points: [[0, 0], [30, 0], [30, 20]], closed: false });
  doc = withNode(doc, { kind: 'thin-extrude', sketch: 0, wallThickness: 3, wallSide: 'symmetric', endCap: 'round', extent: 'blind', height: 12 });
  const snap = buildDocSnapshot(doc);
  assert.equal(snap.ok, true);
  assert.equal(snap.bodies.length, 1);
  assert.equal(snap.bodies[0].topology.brepValid, true);
  const dir = mkdtempSync(join(tmpdir(), 'barocss-cli-thin-'));
  try {
    const file = join(dir, 'thin.bcad');
    await import('node:fs/promises').then(fs => fs.writeFile(file, encodeStudioFile(doc)));
    const chk = await checkDocument(doc, file);
    assert.equal(chk.ok, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('barocss-cad CLI audit and check --audit gate structural assembly mistakes with severity, allowlist suppression, and exit codes (#4930)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-cli-audit-'));
  try {
    const bracket = makeBoxDoc(25, 20, 10);
    const flawedDoc: StudioDoc = {
      ...emptyDoc(),
      instances: [
        { id: 'base_plate', name: 'BasePlate', doc: makeBoxDoc(90, 60, 10), position: [0, 0, 0], rotation: [0, 0, 0], grounded: true },
        { id: 'mount_a', name: 'SensorMount', doc: bracket, position: [10, 10, 10], rotation: [0, 0, 0] },
        { id: 'mount_dup', name: 'Part 1', doc: bracket, position: [10, 10, 10], rotation: [0, 0, 0] },
      ],
      mates: [
        { id: 'm1', kind: 'fastened', a: { part: 'base_plate', face: 'n1.top' }, b: { part: 'mount_a', face: 'n1.bottom' } },
        { id: 'm2', kind: 'fastened', a: { part: 'base_plate', face: 'n1.top' }, b: { part: 'mount_dup', face: 'n1.bottom' } },
      ],
    };
    const fixedDoc: StudioDoc = {
      ...emptyDoc(),
      instances: [
        { id: 'base_plate', name: 'BasePlate', doc: makeBoxDoc(90, 60, 10), position: [0, 0, 0], rotation: [0, 0, 0], grounded: true },
        { id: 'mount_a', name: 'SensorMount', doc: bracket, position: [10, 10, 10], rotation: [0, 0, 0], grounded: true },
        { id: 'mount_b', name: 'RearSensorMount', doc: bracket, position: [55, 10, 10], rotation: [0, 0, 0], grounded: true },
      ],
    };

    const flawedPath = join(dir, 'flawed.bcad');
    const fixedPath = join(dir, 'fixed.bcad');
    const allowlistPath = join(dir, 'allowlist.json');
    const fsPromises = await import('node:fs/promises');
    await fsPromises.writeFile(flawedPath, encodeStudioFile(flawedDoc));
    await fsPromises.writeFile(fixedPath, encodeStudioFile(fixedDoc));
    await fsPromises.writeFile(
      allowlistPath,
      JSON.stringify({
        allowlist: [
          { rule: 'duplicate_instance', targets: ['mount_a', 'mount_dup'], reason: 'Intentional test twin' },
        ],
      }),
    );

    // 1. Standalone `audit` blocks on duplicate instance (exit 1) and reports both duplicate + placeholder name + notChecked
    const auditFail = runBin(['audit', flawedPath]);
    assert.equal(auditFail.status, 1, auditFail.stderr || auditFail.stdout);
    const auditFailJson = JSON.parse(auditFail.stdout);
    assert.equal(auditFailJson.schema, 'barocss-assembly-structure-audit');
    assert.equal(auditFailJson.readOnly, true);
    assert.equal(auditFailJson.passed, false);
    assert.ok(auditFailJson.findings.some((f: { rule: string }) => f.rule === 'duplicate_instance'));
    assert.ok(auditFailJson.findings.some((f: { rule: string }) => f.rule === 'placeholder_name'));
    assert.ok(Array.isArray(auditFailJson.notChecked) && auditFailJson.notChecked.length >= 4);

    // 2. Allowlist suppresses the duplicate (visible in suppressedFindings) -> exit 0 under default --fail-on error
    const auditAllowed = runBin(['audit', flawedPath, '--allowlist', allowlistPath]);
    assert.equal(auditAllowed.status, 0, auditAllowed.stderr || auditAllowed.stdout);
    const auditAllowedJson = JSON.parse(auditAllowed.stdout);
    assert.equal(auditAllowedJson.passed, true);
    assert.equal(auditAllowedJson.suppressedFindings.length, 1);
    assert.equal(auditAllowedJson.suppressedFindings[0].suppressionReason, 'Intentional test twin');

    // 3. Same allowlist with --fail-on warning still blocks on placeholder_name ("Part 1") -> exit 1
    const auditWarnFail = runBin(['audit', flawedPath, '--allowlist', allowlistPath, '--fail-on', 'warning']);
    assert.equal(auditWarnFail.status, 1);

    // 4. `check --audit` integrates structural audit into check gate & evidence
    const checkFail = await checkDocument(flawedDoc, flawedPath, { audit: true });
    assert.equal(checkFail.ok, false);
    assert.equal(checkFail.exitCode, 1);
    assert.equal(checkFail.structureAudit?.passed, false);
    assert.ok(checkFail.refusals.some(r => r.code === 'ASSEMBLY_STRUCTURE_AUDIT_FAILED'));
    assert.equal(checkFail.evidence.checks.find(c => c.id === 'structure_audit')?.status, 'FAIL');

    const checkFixedCli = runBin(['check', fixedPath, '--audit', '--fail-on', 'warning']);
    assert.equal(checkFixedCli.status, 0, checkFixedCli.stderr || checkFixedCli.stdout);
    const checkFixedJson = JSON.parse(checkFixedCli.stdout);
    assert.equal(checkFixedJson.ok, true);
    assert.equal(checkFixedJson.structureAudit.passed, true);
    assert.deepEqual(checkFixedJson.structureAudit.findings, []);

    // 5. Invalid CLI flag or empty tolerance returns POSIX exit code 2
    const badFlag = runBin(['audit', fixedPath, '--fail-on', 'critical']);
    assert.equal(badFlag.status, 2);
    const emptyPosTol = runBin(['audit', fixedPath, '--pos-tol', '']);
    assert.equal(emptyPosTol.status, 2);
    const emptyRotTol = runBin(['audit', fixedPath, '--rot-tol', '   ']);
    assert.equal(emptyRotTol.status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('barocss-cad CLI procurement export -> edit -> sync -> summary round-trip and invalid manifest refusal (#4915)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-cli-procure-'));
  try {
    const docPath = join(dir, 'assembly.bcad');
    const manifestPath = join(dir, 'procurement.json');
    const syncedDocPath = join(dir, 'assembly-synced.bcad');
    const doc: StudioDoc = {
      ...emptyDoc(),
      instances: [
        { id: 'p1', name: 'MotorMount', doc: makeBoxDoc(40, 30, 8), position: [0, 0, 0], rotation: [0, 0, 0], grounded: true, partNumber: 'MNT-01' },
      ],
    };
    const fsPromises = await import('node:fs/promises');
    await fsPromises.writeFile(docPath, encodeStudioFile(doc));

    // 1. Export procurement manifest JSON
    const expRes = runBin(['procurement', 'export', docPath, '--format', 'json', '--currency', 'USD', '--out', manifestPath]);
    assert.equal(expRes.status, 0, expRes.stderr || expRes.stdout);
    const expJson = JSON.parse(expRes.stdout);
    assert.equal(expJson.schema, 'barocss-procurement-cli');
    assert.equal(expJson.ok, true);
    assert.match(expJson.sha256, /^[a-f0-9]{64}$/);
    assert.ok(existsSync(manifestPath));

    // 2. Human edits manifest status + unitPrice + notes and syncs back into a saved .bcad doc
    const rawManifest = JSON.parse(await fsPromises.readFile(manifestPath, 'utf8'));
    rawManifest.items = rawManifest.items.map((row: { partId: string }) =>
      row.partId === 'MNT-01'
        ? { ...row, status: 'ordered', unitPrice: 18.5, currency: 'USD', vendor: 'CNC Shop', orderRef: 'PO-77', notes: 'Anodized black', updatedAt: '2026-12-29' }
        : row,
    );
    await fsPromises.writeFile(manifestPath, JSON.stringify(rawManifest, null, 2));

    const syncRes = runBin(['procurement', 'sync', docPath, manifestPath, '-o', syncedDocPath]);
    assert.equal(syncRes.status, 0, syncRes.stderr || syncRes.stdout);
    const syncJson = JSON.parse(syncRes.stdout);
    assert.equal(syncJson.ok, true);
    assert.equal(syncJson.receipt.updatedItems.length, 1);
    assert.equal(syncJson.receipt.hasConflicts, false);
    assert.ok(existsSync(syncedDocPath));

    // 3. Summary on synced document matches synced receipt summary identically
    const sumRes = runBin(['procurement', 'summary', syncedDocPath, '--currency', 'USD']);
    assert.equal(sumRes.status, 0, sumRes.stderr || sumRes.stdout);
    const sumJson = JSON.parse(sumRes.stdout);
    assert.equal(sumJson.ok, true);
    assert.deepEqual(sumJson.summary, syncJson.summary);
    assert.equal(sumJson.summary.totalsByCurrency[0].approvedTotalAmount, 18.5);
    assert.equal(sumJson.summary.totalsByCurrency[0].approvedRemainingToBuyAmount, 0);

    // 4. Invalid status in manifest is refused with exit code 1
    const badPath = join(dir, 'bad-manifest.json');
    await fsPromises.writeFile(badPath, JSON.stringify({ ...rawManifest, items: [{ ...rawManifest.items[0], status: 'invalid_state' }] }));
    const badRes = runBin(['procurement', 'sync', docPath, badPath, '--dry-run']);
    assert.equal(badRes.status, 1);
    const badJson = JSON.parse(badRes.stdout);
    assert.equal(badJson.ok, false);
    assert.equal(badJson.refusals[0].code, 'PROCUREMENT_STATUS_INVALID');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
