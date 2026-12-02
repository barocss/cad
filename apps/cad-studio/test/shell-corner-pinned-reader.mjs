// Pinned pre-D2107 reader compatibility test for #801:
// Verifies current reader vs pinned commit 117170ca9b9f69e298048b61444c258e36662745 on:
// 1. Old files with no `join` (accepted cleanly by BOTH readers with identical Round geometry)
// 2. Saved explicit Sharp (`shell-corner` v1, closed/open/separate-caps/cached/schema-4) — current accepts exact 6624 mm³ / 5952 mm³; pinned old reader actionably refuses
// 3. Saved explicit Round (`shell-corner` v1) — current accepts exact Round B-rep; pinned old reader actionably refuses instead of dropping `join`/renaming inner faces/dropping cap thicknesses
// 4. Unguarded pre-#801 D2107 fixture — pinned old reader reproduces silent 6624 -> 6610.265482 mm³ loss, while current reader upgrades cleanly and blocks unguarded save
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire, isBuiltin } from 'node:module';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const PINNED_PRE_D2107_SHA = '117170ca9b9f69e298048b61444c258e36662745';
const repo = resolve(import.meta.dirname, '../../..');
const hostRequire = createRequire(join(repo, 'apps/cad-studio/package.json'));
const { build } = hostRequire('esbuild');

const argOut = process.argv[2];
const ownTemp = !argOut;
const output = argOut ? resolve(argOut) : mkdtempSync('/tmp/shell-corner-pinned-');
mkdirSync(output, { recursive: true });

const sha256 = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const near = (actual, expected, label) =>
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) < 1e-7, `${label}: ${actual} vs ${expected}`);

async function buildPinnedReader(label, commit) {
  const archive = join(output, `${label}.tar`);
  const root = join(output, `${label}-source`);
  mkdirSync(root, { recursive: true });
  execFileSync(
    '/usr/bin/git',
    [
      'archive',
      '--format=tar',
      '--output',
      archive,
      commit,
      'packages/barocss-cad/src',
      'packages/barocss-cad/package.json',
      'packages/barocss-cad-model/src',
      'packages/barocss-cad-model/package.json',
    ],
    { cwd: repo },
  );
  execFileSync('tar', ['-xf', archive, '-C', root]);
  const pkgDirs = new Map([
    ['@barocss/cad', join(root, 'packages/barocss-cad')],
    ['@barocss/cad-model', join(root, 'packages/barocss-cad-model')],
  ]);
  const manifests = Object.fromEntries(
    [...pkgDirs.entries()].map(([name, dir]) => [name, JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))]),
  );
  const outfile = join(output, `${label}-bundle.mjs`);
  const result = await build({
    stdin: {
      contents: `
        export { readStudioDoc } from ${JSON.stringify(join(pkgDirs.get('@barocss/cad-model'), 'src/engine/migrate.ts'))};
        export { readStudioFile } from ${JSON.stringify(join(pkgDirs.get('@barocss/cad-model'), 'src/engine/container.ts'))};
        export { partSnapshot } from ${JSON.stringify(join(pkgDirs.get('@barocss/cad-model'), 'src/engine/part.ts'))};
        export { checkBrep, faceGeometry, massPropertiesOf } from ${JSON.stringify(join(pkgDirs.get('@barocss/cad'), 'src/index.ts'))};
      `,
      resolveDir: root,
      sourcefile: `${label}-entry.ts`,
    },
    absWorkingDir: root,
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    metafile: true,
    logLevel: 'silent',
    plugins: [{
      name: 'pinned-archive-only',
      setup(pluginBuild) {
        pluginBuild.onResolve({ filter: /^[^./]/ }, args => {
          if (isBuiltin(args.path)) return { path: args.path, external: true };
          const pkgName = [...pkgDirs.keys()].find(name => args.path === name || args.path.startsWith(`${name}/`));
          assert.ok(pkgName, `Unexpected external dependency: ${args.path}`);
          const sub = args.path === pkgName ? '.' : `./${args.path.slice(pkgName.length + 1)}`;
          const exportsMap = manifests[pkgName].exports;
          const wildcard = Object.keys(exportsMap).find(k => k.includes('*') && sub.startsWith(k.split('*')[0]) && sub.endsWith(k.split('*')[1]));
          const target = exportsMap[sub] ?? (wildcard && exportsMap[wildcard].replace('*', sub.slice(wildcard.split('*')[0].length, sub.length - wildcard.split('*')[1].length || undefined)));
          const resolved = typeof target === 'string' ? target : target?.import ?? target?.default;
          assert.equal(typeof resolved, 'string', `Unresolved pinned export ${args.path}`);
          const path = resolve(pkgDirs.get(pkgName), resolved);
          assert.ok(!relative(root, path).startsWith('../'), path);
          return { path };
        });
      },
    }],
  });
  return { mod: await import(pathToFileURL(outfile).href), fileCount: Object.keys(result.metafile.inputs).length };
}

async function buildCurrentReader() {
  const outfile = join(output, 'current-bundle.mjs');
  await build({
    stdin: {
      contents: `
        export { commandById } from './packages/barocss-cad-model/src/app/commands.ts';
        export { withNode } from './packages/barocss-cad-model/src/engine/doc.ts';
        export { encodeStudioFile, readStudioFile } from './packages/barocss-cad-model/src/engine/container.ts';
        export { evaluateDoc } from './packages/barocss-cad-model/src/engine/evaluate.ts';
        export { readStudioDoc } from './packages/barocss-cad-model/src/engine/migrate.ts';
        export { partSnapshot } from './packages/barocss-cad-model/src/engine/part.ts';
        export { emptyDirect, importSource } from './packages/barocss-cad-model/src/engine/direct.ts';
        export { createRouteBundle, routeBundleDocumentIdentity } from './packages/barocss-cad-model/src/engine/routeBundle.ts';
        export { checkBrep, faceGeometry, massPropertiesOf } from './packages/barocss-cad/src/index.ts';
      `,
      resolveDir: repo,
      sourcefile: 'current-entry.ts',
    },
    absWorkingDir: repo,
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    logLevel: 'silent',
  });
  return import(pathToFileURL(outfile).href);
}

function measure(reader, doc) {
  const { outputs } = reader.partSnapshot(doc);
  assert.equal(outputs.length, 1);
  const body = outputs[0];
  const topology = reader.checkBrep(body.brep, { strict: true });
  assert.ok(topology.valid, topology.issues?.join('\n'));
  return {
    volume: reader.massPropertiesOf(body).volume,
    faces: body.brep.faces.length,
    cylinders: body.brep.faces.map(f => reader.faceGeometry(f)).filter(g => g.kind === 'cylinder').length,
    digest: sha256(body.brep),
  };
}

try {
  const [{ mod: oldReader, fileCount }, current] = await Promise.all([
    buildPinnedReader('pre-d2107', PINNED_PRE_D2107_SHA),
    buildCurrentReader(),
  ]);
  assert.ok(fileCount > 50);

  const lPoints = [[0, 0], [40, 0], [40, 10], [10, 10], [10, 30], [0, 30]];
  const stock = {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    nextId: 2,
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'polygon', points: lPoints },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 20 },
    ],
    outputs: { b1: { node: 1, side: 'solid' } },
  };

  const evStock = current.evaluateDoc(stock, 1);
  assert.ok(evStock.ok);
  const shellCmd = current.commandById('shell');
  const closedCtx = { doc: stock, bodies: evStock.bodies, selection: { bodies: [0], faces: [], edges: [] } };
  const topIndex = evStock.bodies[0].mesh.faces.findIndex(f => f.nativePlaneName === 'n1.top');
  const bottomIndex = evStock.bodies[0].mesh.faces.findIndex(f => f.nativePlaneName === 'n1.bottom');
  const topCtx = { doc: stock, bodies: evStock.bodies, selection: { bodies: [], faces: [{ body: 0, face: topIndex }], edges: [] } };
  const bottomCtx = { doc: stock, bodies: evStock.bodies, selection: { bodies: [], faces: [{ body: 0, face: bottomIndex }], edges: [] } };

  // 1. Old files with no join: exact acceptance & shape identity in BOTH current reader and pinned pre-D2107 reader.
  for (const [label, doc, expectedVol] of [
    ['legacy-closed', current.withNode(stock, { kind: 'shell', parent: { node: 1, side: 'solid' }, thickness: 2, open: [] }), 6624 - 16 * (4 - Math.PI)],
    ['legacy-top', current.withNode(stock, { kind: 'shell', parent: { node: 1, side: 'solid' }, thickness: 2, open: ['n1.top'] }), 5952 - 18 * (4 - Math.PI)],
    ['legacy-bottom', current.withNode(stock, { kind: 'shell', parent: { node: 1, side: 'solid' }, thickness: 2, open: ['n1.bottom'] }), 5952 - 18 * (4 - Math.PI)],
  ]) {
    const json = JSON.stringify(doc);
    const bytes = current.encodeStudioFile(doc);
    const curDoc = current.readStudioDoc(json);
    const oldDoc = oldReader.readStudioDoc(json);
    const curFile = await current.readStudioFile(bytes);
    const oldFile = await oldReader.readStudioFile(bytes);
    assert.ok('doc' in curDoc && curDoc.notes.length === 0, label);
    assert.ok('doc' in oldDoc && oldDoc.notes.length === 0, label);
    assert.ok('doc' in curFile && curFile.notes.length === 0, label);
    assert.ok('doc' in oldFile && oldFile.notes.length === 0, label);
    assert.deepEqual(curDoc.doc, doc);
    assert.deepEqual(oldDoc.doc, doc);
    const curGeom = measure(current, curFile.doc);
    const oldGeom = measure(oldReader, oldFile.doc);
    near(curGeom.volume, expectedVol, `${label}-cur`);
    near(oldGeom.volume, expectedVol, `${label}-old`);
    assert.equal(curGeom.faces, oldGeom.faces);
    assert.equal(curGeom.cylinders, 1);
    assert.equal(oldGeom.cylinders, 1);
  }

  // 2 & 3. Explicit Sharp and explicit Round (`shell-corner` v1):
  // Current reader preserves exact shape identity & acceptance state (`notes: []`);
  // Pinned old reader actionably refuses BOTH raw JSON and `.bcad` (JSON and cached BCADPACK container).
  const cases = [
    { label: 'sharp-closed', doc: shellCmd.build(closedCtx, { ...shellCmd.defaults(closedCtx), join: 'sharp' }), vol: 6624, faces: 16, cylinders: 0 },
    { label: 'round-closed', doc: shellCmd.build(closedCtx, { ...shellCmd.defaults(closedCtx), join: 'arc' }), vol: 6624 - 16 * (4 - Math.PI), faces: 17, cylinders: 1 },
    { label: 'sharp-top', doc: shellCmd.build(topCtx, { ...shellCmd.defaults(topCtx), join: 'sharp' }), vol: 5952, faces: 15, cylinders: 0 },
    { label: 'round-top', doc: shellCmd.build(topCtx, { ...shellCmd.defaults(topCtx), join: 'arc' }), vol: 5952 - 18 * (4 - Math.PI), faces: 16, cylinders: 1 },
    { label: 'sharp-bottom', doc: shellCmd.build(bottomCtx, { ...shellCmd.defaults(bottomCtx), join: 'sharp' }), vol: 5952, faces: 15, cylinders: 0 },
    { label: 'sharp-floor3', doc: shellCmd.build(topCtx, { wallMode: 'separate-floor', t: 2, floorThickness: 3, join: 'sharp' }), vol: 12000 - (40 - 4) * (10 - 4) * 17 - (10 - 4) * (30 - 10) * 17, faces: 15, cylinders: 0 },
  ];

  for (const item of cases) {
    assert.equal(item.doc.schema, 3, item.label);
    const json = JSON.stringify(item.doc);
    const bytes = current.encodeStudioFile(item.doc);

    const curDoc = current.readStudioDoc(json);
    const curFile = await current.readStudioFile(bytes);
    assert.ok('doc' in curDoc && curDoc.notes.length === 0, item.label);
    assert.ok('doc' in curFile && curFile.notes.length === 0, item.label);
    assert.deepEqual(curFile.doc, item.doc, item.label);

    const geom = measure(current, curFile.doc);
    near(geom.volume, item.vol, item.label);
    assert.equal(geom.faces, item.faces, item.label);
    assert.equal(geom.cylinders, item.cylinders, item.label);

    const oldDoc = oldReader.readStudioDoc(json);
    const oldFile = await oldReader.readStudioFile(bytes);
    assert.match(oldDoc.error, /does not know: shell-corner/, `${item.label} raw`);
    assert.match(oldFile.error, /does not know: shell-corner/, `${item.label} file`);

    // Also test BCADPACK cached container encoding.
    const evFeature = current.evaluateDoc(item.doc, 2);
    assert.ok(evFeature.ok);
    const packed = current.encodeStudioFile(item.doc, { cachedBodies: evFeature.bodies });
    const curPacked = await current.readStudioFile(packed);
    const oldPacked = await oldReader.readStudioFile(packed);
    assert.ok('doc' in curPacked && curPacked.notes.length === 0);
    assert.match(oldPacked.error, /does not know: shell-corner/, `${item.label} packed`);
  }

  // 4. Reproduce the original D2107 bug on pre-guard payload AND verify re-saving in current Studio protects it.
  const preGuardD2107 = current.withNode(stock, { kind: 'shell', parent: { node: 1, side: 'solid' }, thickness: 2, open: [], join: 'sharp' });
  const preGuardOldRead = oldReader.readStudioDoc(JSON.stringify(preGuardD2107));
  assert.ok('doc' in preGuardOldRead);
  near(measure(oldReader, preGuardOldRead.doc).volume, 6624 - 16 * (4 - Math.PI), 'pre-guard bug reproduction');

  const upgradedRead = current.readStudioDoc(JSON.stringify(preGuardD2107));
  assert.ok('doc' in upgradedRead && upgradedRead.notes.length === 1);
  near(measure(current, upgradedRead.doc).volume, 6624, 'upgraded sharp volume');
  const reSaved = current.encodeStudioFile(upgradedRead.doc);
  assert.match((await oldReader.readStudioFile(reSaved)).error, /does not know: shell-corner/);

  console.log(JSON.stringify({
    status: 'PASS',
    pinnedSha: PINNED_PRE_D2107_SHA,
    pinnedSourceCount: fileCount,
    verifiedCases: cases.map(c => c.label),
  }));
} finally {
  if (ownTemp) rmSync(output, { recursive: true, force: true });
}
