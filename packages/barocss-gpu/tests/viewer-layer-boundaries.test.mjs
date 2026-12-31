import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const viewerRoot = resolve(__dirname, '../src/viewer');

const ORCHESTRATOR_FILES = new Set([
  'index.ts',
  'layers.ts',
  'viewer.ts',
  'viewer-types.ts',
  'viewer-helpers.ts',
  'viewer-error.ts',
  'shaders.ts',
]);
const MATERIALS_FILES = new Set(['shaders/material-layer.ts']);
const PHOTOREAL_RE = /^(?:atrous-denoiser|path-trace[^/]*|studio-env|product-ground|transmissive-layers|viewer-post|viewer-env)\.ts$|^shaders\/(?:path-trace|product-studio|bloom|depth-of-field|gtao|env)\.ts$/;
const EXTRAS_RE = /^(?:webxr-spatial|digital-twin|bim-floating-origin|hiz-occlusion-culling|class-a-surface)\.ts$/;
const BASELINE_CORE_TO_PHOTOREAL = new Set([
  'shaders/surface.ts -> shaders/product-studio.ts',
  'viewer-pipelines.ts -> transmissive-layers.ts',
]);

function classify(rel) {
  if (ORCHESTRATOR_FILES.has(rel) || /^(?:core|materials|photoreal|extras)\/index\.ts$/.test(rel)) {
    return 'orchestrator';
  }
  if (MATERIALS_FILES.has(rel)) return 'materials';
  if (PHOTOREAL_RE.test(rel)) return 'photoreal';
  if (EXTRAS_RE.test(rel)) return 'extras';
  return 'core';
}

function walkTs(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkTs(p));
    else if (entry.name.endsWith('.ts')) out.push(p);
  }
  return out;
}

test('viewer/ 4-layer dependency boundaries hold with zero new upward leakage (#6413)', () => {
  const files = walkTs(viewerRoot);
  assert.ok(files.length >= 60, `expected >= 60 viewer TS files, got ${files.length}`);

  const coreToPhotoreal = [];
  const coreToExtras = [];
  const materialsUpward = [];
  const extrasToPhotoreal = [];
  const importRe = /(?:import|export)\s+(?:type\s+)?[\s\S]*?from\s+['"](\.[^'"]+)['"]/g;

  for (const file of files) {
    const rel = relative(viewerRoot, file).replace(/\\/g, '/');
    const fromLayer = classify(rel);
    const src = readFileSync(file, 'utf8');
    let m;
    importRe.lastIndex = 0;
    while ((m = importRe.exec(src))) {
      let target = resolve(dirname(file), m[1]).replace(/\.js$/, '.ts');
      if (!existsSync(target) && existsSync(join(target, 'index.ts'))) {
        target = join(target, 'index.ts');
      }
      if (!target.startsWith(viewerRoot)) continue;
      const toRel = relative(viewerRoot, target).replace(/\\/g, '/');
      const toLayer = classify(toRel);
      const edge = `${rel} -> ${toRel}`;
      if (fromLayer === 'core' && toLayer === 'photoreal') coreToPhotoreal.push(edge);
      if (fromLayer === 'core' && toLayer === 'extras') coreToExtras.push(edge);
      if (fromLayer === 'materials' && (toLayer === 'photoreal' || toLayer === 'extras')) {
        materialsUpward.push(edge);
      }
      if (fromLayer === 'extras' && toLayer === 'photoreal') extrasToPhotoreal.push(edge);
    }
  }

  assert.deepEqual(coreToExtras, [], `core must not import extras: ${coreToExtras.join(', ')}`);
  assert.deepEqual(materialsUpward, [], `materials must not import photoreal/extras: ${materialsUpward.join(', ')}`);
  assert.deepEqual(extrasToPhotoreal, [], `extras must not import photoreal: ${extrasToPhotoreal.join(', ')}`);

  const newCoreToPhotoreal = coreToPhotoreal.filter((e) => !BASELINE_CORE_TO_PHOTOREAL.has(e));
  assert.deepEqual(
    newCoreToPhotoreal,
    [],
    `new core -> photoreal upward imports forbidden: ${newCoreToPhotoreal.join(', ')}`,
  );
  assert.ok(
    coreToPhotoreal.length <= BASELINE_CORE_TO_PHOTOREAL.size,
    `expected <= ${BASELINE_CORE_TO_PHOTOREAL.size} baselined core -> photoreal edges, got ${coreToPhotoreal.length}`,
  );
});
