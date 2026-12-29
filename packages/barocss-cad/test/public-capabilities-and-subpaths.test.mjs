import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluateCadPart, outputOf } from '../dist/index.js';
import * as analysisSubpath from '../dist/analysis/index.js';
import * as apiSubpath from '../dist/api/index.js';
import * as assemblySubpath from '../dist/assembly/index.js';
import * as brepSubpath from '../dist/brep/index.js';
import * as ioSubpath from '../dist/io/index.js';
import * as meshSubpath from '../dist/mesh/index.js';
import * as pluginSubpath from '../dist/plugin/index.js';
import * as spiSubpath from '../dist/spi/index.js';
import * as workerSubpath from '../dist/worker/index.js';

test('layered public subpaths expose expected runtime symbols and stable exports', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(manifest.exports).sort(), ['.', './analysis', './api', './assembly', './brep', './io', './mesh', './plugin', './spi', './worker']);
  assert.deepEqual(Object.keys(manifest.publishConfig.exports).sort(), ['.', './analysis', './api', './assembly', './brep', './io', './mesh', './plugin', './spi', './worker']);

  assert.equal(typeof analysisSubpath.exactDistance, 'function');
  assert.equal(typeof analysisSubpath.analyzeBrepTopology, 'function');
  assert.equal(typeof apiSubpath.part, 'function');
  assert.equal(typeof assemblySubpath.createAssembly, 'function');
  assert.equal(typeof assemblySubpath.solveAssembly, 'function');
  assert.equal(typeof assemblySubpath.checkAssemblyInterference, 'function');
  assert.equal(typeof assemblySubpath.measureMinClearance, 'function');
  assert.equal(typeof assemblySubpath.generateAssemblyBom, 'function');
  assert.equal(typeof assemblySubpath.computeExplodedTransforms, 'function');
  assert.equal(typeof assemblySubpath.exportSolvedAssemblyStep, 'function');
  assert.equal(typeof assemblySubpath.importAssemblyFromStep, 'function');
  assert.equal(typeof pluginSubpath.definePartOperation, 'function');
  assert.equal(typeof pluginSubpath.PartOperationRegistry.register, 'function');
  assert.equal(typeof pluginSubpath.kernelDiagnosticOf, 'function');
  assert.equal(typeof spiSubpath.definePartOperation, 'function');
  assert.equal(typeof spiSubpath.defineCadPlugin, 'function');
  assert.equal(typeof spiSubpath.defineCadPluginV3, 'function');
  assert.equal(typeof spiSubpath.PartOperationRegistry.register, 'function');
  assert.equal(typeof spiSubpath.kernelDiagnosticOf, 'function');
  assert.equal('booleanAnalytic' in spiSubpath, false);
  assert.equal(typeof workerSubpath.createCadWorkerClient, 'function');
  assert.equal(typeof brepSubpath.queryFaceEditCapabilities, 'function');
  assert.equal(typeof brepSubpath.applyExactSemicylinderFaceEdit, 'function');
  assert.equal(typeof brepSubpath.queryClosedLShellWallLimit, 'function');
  assert.equal(typeof brepSubpath.queryScrewAxisClearance, 'function');
  assert.equal(typeof brepSubpath.inspectTwoThroughBorePlate, 'function');
  assert.equal(typeof brepSubpath.inspectPerpendicularAnnularSweep, 'function');
  assert.equal(typeof brepSubpath.tessellateRefinedDisplay, 'function');
  assert.equal(typeof brepSubpath.queryBrepDisplayMetadata, 'function');
  assert.equal(typeof brepSubpath.queryEdgeFilletCapability, 'function');
  assert.equal(typeof brepSubpath.readNativeSIInertia, 'function');
  assert.equal(typeof ioSubpath.exportStep, 'function');
  assert.equal(typeof ioSubpath.exportIGES, 'function');
  assert.equal(typeof ioSubpath.encodeBinaryStl, 'function');
  assert.equal(typeof ioSubpath.writeDxf, 'function');
  assert.equal(typeof ioSubpath.parseDxf, 'function');
  assert.equal(typeof ioSubpath.dxfToSketchCurves, 'function');
  assert.equal(typeof meshSubpath.triangleBvh, 'function');
  assert.equal(typeof meshSubpath.diagnoseMesh, 'function');
  assert.equal(typeof meshSubpath.brepFromTriangles, 'function');
});

test('src/index.ts contains zero export * wildcard re-exports', () => {
  const indexSource = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  assert.equal(/\bexport\s+\*\s+from\b/.test(indexSource), false);
});

test('queryFaceEditCapabilities resolves offset and replacement frames on box and bored-plate faces', () => {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'p', kind: 'extrude', sketch: 's', height: 5 },
      { id: 'h1', kind: 'hole', target: 'p', center: [15, 20], radius: 3, axis: 'z', side: 'max' },
      { id: 'h2', kind: 'hole', target: 'h1', center: [45, 20], radius: 4, axis: 'z', side: 'max' },
    ],
  });
  const plate = outputOf(snap, 'h2').brep;
  const topCaps = brepSubpath.queryFaceEditCapabilities(plate, 'p.top', { mode: 'replacement', families: ['bored-cap'] });
  assert.equal(topCaps.face, 'p.top');
  assert.equal(topCaps.replacement?.family, 'bored-cap');
  assert.deepEqual(topCaps.replacement?.normal, [0, 0, 1]);

  const receipt = brepSubpath.inspectTwoThroughBorePlate(plate);
  assert.ok(receipt);
  assert.equal(receipt.bores.length, 2);
  assert.equal(receipt.openings.length, 2);
});

test('queryClosedLShellWallLimit and queryScrewAxisClearance match geometric limits', () => {
  const lPoints = [[0, 0], [20, 0], [20, 6], [8, 6], [8, 20], [0, 20]];
  const limit = brepSubpath.queryClosedLShellWallLimit(lPoints, 10);
  assert.equal(limit, 3);
  assert.equal(brepSubpath.queryClosedLShellWallLimit([[0, 0], [10, 0], [10, 10], [0, 10]], 10), undefined);

  const clearTri = brepSubpath.queryScrewAxisClearance([[10, 0], [20, 0], [15, 10]], 'triangle');
  assert.equal(clearTri.clears, true);
  assert.ok(typeof clearTri.tolerance === 'number' && clearTri.tolerance > 0);
  const enclosingTri = brepSubpath.queryScrewAxisClearance([[-10, -10], [10, -10], [0, 10]], 'triangle');
  assert.equal(enclosingTri.clears, false);

  const clearQuad = brepSubpath.queryScrewAxisClearance([[10, 0], [20, 0], [20, 10], [10, 10]], 'convex-polygon');
  assert.equal(clearQuad.clears, true);
  assert.ok(typeof clearQuad.tolerance === 'number' && clearQuad.tolerance > 0);
});

test('queryBrepDisplayMetadata and queryEdgeFilletCapability report clean defaults on ordinary solids', () => {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
      { id: 'e', kind: 'extrude', sketch: 's', height: 10 },
    ],
  });
  const box = outputOf(snap, 'e').brep;
  const meta = brepSubpath.queryBrepDisplayMetadata(box);
  assert.equal(meta.isCompactTurn, false);
  assert.equal(meta.compactTurnKind, undefined);
  assert.equal(meta.halfRingFilletRims, undefined);
  assert.equal(brepSubpath.tessellateRefinedDisplay(box), undefined);
  assert.equal(brepSubpath.queryEdgeFilletCapability(box, 'e.top|e.side0', [0, 0, 10], [10, 0, 10]).supportsQuarterRimFillet, false);
});

test('@barocss/cad/api part() tree-shakes DSL compiler, B-Rep heal stitch, STEP UCS, and diagnostic tables while preserving exact parity', async () => {
  const { createRequire } = await import('node:module');
  const { fileURLToPath } = await import('node:url');
  const { dirname, resolve } = await import('node:path');
  const pkgDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const rootReq = createRequire(resolve(pkgDir, '../../package.json'));
  const { build } = rootReq('esbuild');

  const bundled = await build({
    stdin: {
      contents: `
        import { part } from './dist/api/index.js';
        export function make(w, d, h) {
          const p = part().box({ w, d, h });
          return { mass: p.mass({ density: 2.7 }), step: p.step(), stl: p.stl() };
        }
      `,
      resolveDir: pkgDir,
      loader: 'js',
    },
    bundle: true,
    minify: false,
    treeShaking: true,
    metafile: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    write: false,
    logLevel: 'silent',
  });

  const outMeta = Object.values(bundled.metafile.outputs)[0];
  const retainedFiles = Object.entries(outMeta.inputs)
    .filter(([, info]) => info.bytesInOutput > 0)
    .map(([file]) => file);

  for (const excluded of [
    'dist/model-compiler.js',
    'dist/language/source-ast.js',
    'dist/language/expression-parser.js',
    'dist/language/semantic-model.js',
    'dist/language/lower-model.js',
    'dist/document/function-quantity-semantics.js',
    'dist/document/parameter-semantics.js',
    'dist/features/section-knot-alignment.js',
    'dist/nurbs/source-wide/curve-wide-refinement.js',
    'dist/nurbs/surfaces/rational-ruled-surface.js',
    'dist/brep/brep-heal-stitch.js',
    'dist/io/step-ucs.js',
  ]) {
    assert.equal(
      retainedFiles.some(f => f.endsWith(excluded)),
      false,
      `expected ${excluded} to be tree-shaken out of @barocss/cad/api#part`,
    );
  }

  const bundleSource = bundled.outputFiles[0].text;
  assert.equal(/\bTOLERANCE_MULTIPLIER_TABLE\b/.test(bundleSource), false);
  assert.equal(/\bCAD_ERROR_CODES\b/.test(bundleSource), false);

  // Verify binary STL and STEP AP214/AP242 parity (including cosmetic-thread PMI & holed STEP re-import).
  const { exportStl, massPropertiesOf } = await import('../dist/index.js');
  const holedDoc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'p', kind: 'extrude', sketch: 's', height: 5 },
      { id: 'h1', kind: 'hole', target: 'p', center: [15, 20], radius: 3, axis: 'z', side: 'max' },
      { id: 'h2', kind: 'hole', target: 'h1', center: [45, 20], radius: 4, axis: 'z', side: 'max' },
      { id: 'ft1', kind: 'face-thread', target: 'h2', face: 'h1.side0', designation: 'M6x1', mode: 'cosmetic' },
    ],
  };
  const holedSnap = evaluateCadPart(holedDoc);
  const holedOut = outputOf(holedSnap, 'ft1');
  const kp = apiSubpath.part('holed_plate', holedDoc);
  assert.deepEqual(kp.stl(), exportStl(holedOut));

  const stepText = kp.step('holed_plate');
  assert.match(stepText, /AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF/);
  assert.match(stepText, /PROPERTY_DEFINITION\('cosmetic_thread','M6x1\.0'/);

  // Re-import via `import` feature (`importStepRaw`) and verify closed-form through-hole plate volume!
  const importedSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [{ id: 'imp1', kind: 'import', step: stepText }],
  });
  const importedMass = massPropertiesOf(outputOf(importedSnap, 'imp1'), 1);
  const expectedVolume = (60 * 40 - Math.PI * 3 * 3 - Math.PI * 4 * 4) * 5;
  assert.ok(Math.abs(importedMass.volume - expectedVolume) < 1e-3, `expected ${expectedVolume}, got ${importedMass.volume}`);
});
