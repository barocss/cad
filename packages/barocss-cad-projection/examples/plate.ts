import { evaluateCadPart } from '@barocss/cad';
import { projectBreps, projectFourViews, renderSvg, renderPng } from '@barocss/cad-projection';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const breps = evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [
  { id: 'sketch', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 50] },
  { id: 'plate', kind: 'extrude', sketch: 'sketch', height: 8 },
  { id: 'hole1', kind: 'hole', target: 'plate', center: [24, 25], radius: 6 },
  { id: 'hole2', kind: 'hole', target: 'hole1', center: [56, 25], radius: 6 },
] }).outputs.map(output => output.brep);
const directory = resolve(process.argv[2] ?? '/tmp/cad-projection-example');
await mkdir(directory, { recursive: true });
const camera = projectBreps(breps, { camera: { position: [140, -180, 140], target: [40, 25, 4], up: [0, 0, 1] } });
await writeFile(resolve(directory, 'plate-camera.svg'), renderSvg(camera));
await writeFile(resolve(directory, 'plate-camera.png'), await renderPng(camera));
await writeFile(resolve(directory, 'plate-camera-hidden.png'), await renderPng(camera, { hiddenLines: true }));
const sheet = projectFourViews(breps), top = projectBreps(breps, { view: 'top' });
await writeFile(resolve(directory, 'plate-four.svg'), renderSvg(sheet));
await writeFile(resolve(directory, 'plate-four.png'), await renderPng(sheet));
await writeFile(resolve(directory, 'plate-top.svg'), renderSvg(top, { width: 320, height: 240 }));
await writeFile(resolve(directory, 'plate-top.png'), await renderPng(top, { width: 320, height: 240 }));
process.stdout.write(JSON.stringify({ directory, views: sheet.views.map(v => v.id), diagnostics: sheet.diagnostics }) + '\n');
