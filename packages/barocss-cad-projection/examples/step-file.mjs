import { importStep } from '@barocss/cad';
import { projectBreps, renderSvg, renderPng } from '@barocss/cad-projection';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
const [input, output = '/tmp/cad-projection-step-file'] = args;
const fill = args.length === 4 ? args[3] : undefined;
if (!input || ![1, 2, 4].includes(args.length) ||
    (args.length === 4 && (args[2] !== '--fill' || !/^#[0-9a-fA-F]{6}$/.test(fill)))) {
  throw new Error('Usage: example:step-file INPUT.step [OUTPUT_DIRECTORY [--fill "#dbeafe"]]');
}
const brep = importStep(await readFile(resolve(input), 'utf8'));
const document = projectBreps([brep], {
  camera: { position: [340, -420, 300], target: [65, 0, 65], up: [0, 0, 1] },
  segmentsPerQuarter: 12,
  ...(fill ? { fills: [{ bodyIndex: 0, color: fill }] } : {}),
});
const directory = resolve(output), render = { hiddenLines: false };
await mkdir(directory, { recursive: true });
await writeFile(resolve(directory, 'step-camera.svg'), renderSvg(document, render));
await writeFile(resolve(directory, 'step-camera.png'), await renderPng(document, render));
process.stdout.write(JSON.stringify({ input: resolve(input), directory,
  views: document.views.map(view => view.id), diagnostics: document.diagnostics, notes: document.notes }) + '\n');
