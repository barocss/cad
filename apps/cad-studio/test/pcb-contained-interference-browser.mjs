import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createFlow } from './flow-helper.mjs';

const modelFixtures = 'packages/barocss-cad-model/test/fixtures';
const output = process.argv[2];
const f = await createFlow({
  name: 'pcb-contained-interference', output, envFrozen: 'PCB_CONTAINED_INTERFERENCE_FROZEN',
  initialFiles: ['apps/cad-studio/test/pcb-contained-interference-browser.mjs'],
  extraFrozen: ['packages/barocss-cad-model/src/io/pcbEnclosureFit.ts'],
  qualification: 'Studio identifies a buried solid and distinguishes it from a cavity after native reopen.',
  limits: ['Synthetic Mac Chrome desktop fixture; not physical fit or external CAD.'],
  studioOriginOnly: true,
});

await f.run(async () => {
  const nominal = join(f.repo, modelFixtures, 'pcb-enclosure-fit/enclosure-ref-v1.bcad');
  const spec = join(f.repo, modelFixtures, 'pcb-enclosure-fit/enclosure-fit-passage.fit.json');
  const manifest = join(f.repo, modelFixtures, 'kicad-step-reference/ref-board-v1.manifest.json');
  const seed = JSON.parse(await readFile(nominal, 'utf8'));
  const probe = {
    format: 'barocss-cad-model', schema: 3, units: 'mm', parameters: {},
    nodes: [
      { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [2, 2] },
      { id: 'n1', kind: 'extrude', sketch: 0, height: 1 },
    ],
    outputs: { b1: { node: 1, side: 'solid' } }, nextId: 2,
  };
  const fixture = async (label, z) => {
    const path = join(output, label + '.bcad');
    await writeFile(path, JSON.stringify({ ...seed, instances: [...seed.instances,
      { id: 'fit_probe', name: 'Fit Probe', doc: probe, position: [20, 20, z], rotation: [0, 0, 0] },
    ] }));
    return path;
  };
  const inspect = async (expected, label) => {
    const page = f.page;
    const before = await f.doc();
    await page.getByTestId('pcb-step-manifest-input').setInputFiles(manifest);
    await page.getByTestId('pcb-step-status').waitFor();
    await page.getByTestId('pcb-fit-spec-input').setInputFiles(spec);
    await page.waitForFunction(text => document.querySelector('[data-testid="pcb-fit-status"]')?.textContent === text, expected);
    const pair = page.getByTestId('pcb-fit-clash-pair');
    if (expected === 'FIT FAIL') {
      assert.equal(await pair.count(), 1);
      assert.equal(await pair.textContent(), 'Fit Probe ↔ Enclosure_Base · Solid overlap 4.00 mm³');
      await pair.scrollIntoViewIfNeeded();
    } else {
      assert.equal(await pair.count(), 0);
    }
    await f.same(before);
    await f.snapshot(label);
    return before;
  };

  f.phase = 'open buried occurrence and verify named clash';
  await f.newPage();
  const gpu = await f.page.evaluate(() => window.__studioViewer.computeDevice.adapterInfo.toJSON?.() ?? ({
    vendor: window.__studioViewer.computeDevice.adapterInfo.vendor,
    fallback: window.__studioViewer.computeDevice.adapterInfo.isFallbackAdapter,
  }));
  assert.equal(gpu.vendor, 'apple');
  await f.openFile(await fixture('buried', 0.5), 0);
  await f.page.waitForFunction(() => window.__studioDoc.instances?.some(i => i.id === 'fit_probe'));
  const buried = await inspect('FIT FAIL', '01-buried-fail');
  const saved = await f.save('buried-native');
  await f.freshOpen(saved.file, buried, '02-buried-open');
  await inspect('FIT FAIL', '03-reopened-buried-fail');
  f.phase = 'open cavity control without a clash';
  await f.newPage();
  await f.openFile(await fixture('cavity', 2.25), 0);
  await f.page.waitForFunction(() => window.__studioDoc.instances?.some(i => i.id === 'fit_probe'));
  await inspect('FIT PASS', '04-cavity-pass');
});
