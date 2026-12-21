import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { emptyDoc, prefixDoc } from '@barocss/cad-model/engine/doc';
import { EXPORT_FORMATS, exportDocument, runCli } from '../src/index.ts';

const PNG_MAGIC = [137, 80, 78, 71, 13, 10, 26, 10];

function buildBracketAssemblyDoc() {
  const base = emptyDoc();
  base.nodes = [
    { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [48, 48] },
    { kind: 'extrude', sketch: 0, height: 6 },
    { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [24, 24], radius: 10 },
  ];
  const basePrefixed = prefixDoc(base, base.nodes.length);

  const pin = emptyDoc();
  pin.nodes = [
    { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 8 },
    { kind: 'extrude', sketch: 0, height: 24 },
  ];
  const pinPrefixed = prefixDoc(pin, pin.nodes.length);

  return {
    ...basePrefixed,
    instances: [
      {
        id: 'pin-1',
        name: 'Center Pin',
        doc: pinPrefixed,
        position: [24, 24, 6] as [number, number, number],
        rotation: [0, 0, 0] as [number, number, number],
      },
    ],
  };
}

test('EXPORT_FORMATS includes png and turntable and exportDocument produces deterministic studio PBR assets', t => {
  assert.ok(EXPORT_FORMATS.includes('png'));
  assert.ok(EXPORT_FORMATS.includes('turntable'));

  const dir = mkdtempSync(join(tmpdir(), 'barocss-studio-preview-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const doc = buildBracketAssemblyDoc();
  const pngOutA = join(dir, 'bracket_dark.png');
  const pngOutB = join(dir, 'bracket_dark_repeat.png');

  const resA = exportDocument(doc, {
    format: 'png',
    out: pngOutA,
    width: 320,
    height: 240,
    ssaa: 2,
    theme: 'dark',
  });
  const resB = exportDocument(doc, {
    format: 'png',
    out: pngOutB,
    width: 320,
    height: 240,
    ssaa: 2,
    theme: 'dark',
  });
  assert.equal(resA.ok, true);
  assert.equal(resA.format, 'png');
  assert.equal(resA.sha256, resB.sha256);
  assert.ok(resA.bytes > 1000);
  assert.deepEqual([...readFileSync(pngOutA).subarray(0, 8)], PNG_MAGIC);
  assert.deepEqual(resA.metadata?.bodyKeys, ['b2', 'pin-1/b1']);
  assert.ok(Number(resA.metadata?.visiblePixels) > 1500);

  // Turntable contact-sheet PNG with assembly explode
  const stripOut = join(dir, 'bracket_turntable.png');
  const stripRes = exportDocument(doc, {
    format: 'turntable',
    out: stripOut,
    width: 200,
    height: 150,
    frames: 6,
    ssaa: 1,
    theme: 'light',
    explode: 0.4,
  });
  assert.equal(stripRes.ok, true);
  assert.equal(stripRes.format, 'turntable');
  assert.equal(stripRes.metadata?.container, 'png-contact-sheet');
  assert.equal(stripRes.metadata?.frames, 6);
  assert.equal(stripRes.metadata?.width, 800);
  assert.equal(stripRes.metadata?.height, 300);
  assert.deepEqual([...readFileSync(stripOut).subarray(0, 8)], PNG_MAGIC);
});

test('runCli export supports --format png and --format turntable CLI flags end-to-end', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-studio-cli-e2e-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const docPath = join(dir, 'assembly.bcad');
  writeFileSync(docPath, JSON.stringify(buildBracketAssemblyDoc(), null, 2));

  const outPng = join(dir, 'cli_render.png');
  const codePng = await runCli([
    'export',
    docPath,
    '--format', 'png',
    '--out', outPng,
    '--theme', 'dark',
    '--width', '240',
    '--height', '180',
    '--ssaa', '1',
    '--azimuth', '-45',
    '--elevation', '28',
  ]);
  assert.equal(codePng, 0);
  assert.ok(existsSync(outPng));
  assert.deepEqual([...readFileSync(outPng).subarray(0, 8)], PNG_MAGIC);

  const outStrip = join(dir, 'cli_turntable.png');
  const codeStrip = await runCli([
    'export',
    docPath,
    '--format', 'turntable',
    '--out', outStrip,
    '--frames', '4',
    '--width', '160',
    '--height', '120',
    '--ssaa', '1',
    '--explode', '0.5',
  ]);
  assert.equal(codeStrip, 0);
  assert.ok(existsSync(outStrip));
  assert.deepEqual([...readFileSync(outStrip).subarray(0, 8)], PNG_MAGIC);
});
