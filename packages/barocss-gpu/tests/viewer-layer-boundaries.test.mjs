import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  classifyViewerModule,
  VIEWER_LAYER_BASELINE_CORE_TO_PHOTOREAL,
} from '../src/viewer/layers.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const viewerRoot = resolve(__dirname, '../src/viewer');
const viewerRootPrefix = viewerRoot.endsWith(sep) ? viewerRoot : viewerRoot + sep;

const BASELINE_CORE_TO_PHOTOREAL = new Set(VIEWER_LAYER_BASELINE_CORE_TO_PHOTOREAL);

const STATIC_FROM_RE = /(?:import|export)\s+(?:type\s+)?[\s\S]*?from\s+['"](\.[^'"]+)['"]/g;
const SIDE_EFFECT_IMPORT_RE = /\bimport\s+['"](\.[^'"]+)['"]/g;
const DYNAMIC_IMPORT_RE = /\bimport\s*\(\s*['"](\.[^'"]+)['"]\s*\)/g;

function extractRelativeSpecifiers(src) {
  const specs = [];
  for (const re of [STATIC_FROM_RE, SIDE_EFFECT_IMPORT_RE, DYNAMIC_IMPORT_RE]) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(src))) specs.push(m[1]);
  }
  return specs;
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

  for (const file of files) {
    const rel = relative(viewerRoot, file).replace(/\\/g, '/');
    const fromLayer = classifyViewerModule(rel);
    const src = readFileSync(file, 'utf8');
    for (const spec of extractRelativeSpecifiers(src)) {
      let target = resolve(dirname(file), spec).replace(/\.js$/, '.ts');
      if (!existsSync(target) && existsSync(join(target, 'index.ts'))) {
        target = join(target, 'index.ts');
      }
      if (!target.startsWith(viewerRootPrefix)) continue;
      const toRel = relative(viewerRoot, target).replace(/\\/g, '/');
      const toLayer = classifyViewerModule(toRel);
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

test('viewer/ layer classifier maps barrels to their actual layers and catches dynamic/side-effect imports (#6413)', () => {
  assert.equal(classifyViewerModule('core/index.ts'), 'core');
  assert.equal(classifyViewerModule('materials/index.ts'), 'materials');
  assert.equal(classifyViewerModule('photoreal/index.ts'), 'photoreal');
  assert.equal(classifyViewerModule('extras/index.ts'), 'extras');
  assert.deepEqual(
    extractRelativeSpecifiers(`import { a } from './studio-env.js';\nimport './webxr-spatial.js';\nconst m = import('./photoreal/index.js');`),
    ['./studio-env.js', './webxr-spatial.js', './photoreal/index.js'],
  );
});
