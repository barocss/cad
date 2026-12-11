import test from 'node:test';
import assert from 'node:assert/strict';
import { drawingInputs } from '../src/drawing/inputs';
import { issueContext } from '../src/drawing/issues';
import { forSheet } from '../src/drawing/sheets';
import { readDrawing } from '../src/drawing/types';
import { sheetSvg } from '../src/io/svg';
import {
  evaluateDoc,
  forgetSnapshots,
  INDUSTRIAL_TORTURE_MODELS,
  runIndustrialTortureSuite,
} from '../src/engine';

test('Real-World Industrial 10-Model Torture Suite passes B-rep evaluation, incremental rebuild & STEP round-trip', () => {
  const report = runIndustrialTortureSuite(INDUSTRIAL_TORTURE_MODELS);
  for (const r of report.results) {
    console.log(
      `[${r.passed ? 'PASS' : 'FAIL'}] ${r.id.padEnd(32)} ` +
        `bodies=${r.bodyCount} vol=${r.totalVolumeMm3}mm3 tris=${r.totalTriangles} ` +
        `cold=${r.coldBuildMs}ms inc=${r.incrementalRebuildMs}ms ` +
        `reused=${r.reusedFeatures}/${r.reusedFeatures + r.evaluatedFeatures} ` +
        `step=${r.stepExportBytes}B` +
        (r.error ? ` ERR: ${r.error}` : ''),
    );
  }
  console.log(
    `TOTAL: ${report.passedCount}/${report.total} passed | cold=${report.totalColdMs}ms | inc=${report.totalIncrementalMs}ms`,
  );
  assert.equal(report.passedCount, report.total, 'Expected 10/10 industrial torture models to pass');
  assert.equal(report.failedCount, 0);
});

test('Complex industrial torture solids generate valid 2D HLR engineering drawing SVG sheets', () => {
  const targetIds = new Set([
    'ip67-molded-enclosure',
    'hydraulic-valve-manifold',
    'stepped-transmission-shaft',
    'aerospace-gusset-bracket',
    'aero-transition-duct-loft',
    'sheet-metal-rack-chassis',
  ]);
  for (const spec of INDUSTRIAL_TORTURE_MODELS) {
    if (!targetIds.has(spec.id)) continue;
    const doc = spec.buildDoc();
    const settings = readDrawing(doc.drawing);
    const inputs = drawingInputs(doc, settings);
    assert.notEqual(typeof inputs, 'string', `2D drawing inputs failed for ${spec.id}: ${String(inputs)}`);
    if (typeof inputs !== 'string') {
      const ctx = issueContext({ ...inputs, settings: forSheet(settings, 0) });
      const svg = sheetSvg(ctx.sheet, spec.name);
      assert.match(svg, /<svg\b/, `Expected valid SVG root for ${spec.id}`);
      assert.ok(svg.length > 2000, `Expected non-trivial 2D HLR projection SVG for ${spec.id}, got ${svg.length}B`);
      console.log(`[2D HLR PASS] ${spec.id.padEnd(28)} svg=${svg.length}B`);
    }
  }
});

test('Multi-structure incremental seed cache preserves feature reuse across interleaved multi-document edits', () => {
  forgetSnapshots();
  const specA = INDUSTRIAL_TORTURE_MODELS.find(m => m.id === 'planetary-gearbox-stage')!;
  const specB = INDUSTRIAL_TORTURE_MODELS.find(m => m.id === 'helical-bevel-spring-kit')!;
  const docA = specA.buildDoc();
  const docB = specB.buildDoc();
  const docA2 = { ...docA, parameters: { ...docA.parameters, ...specA.parameterEdit } };
  const docB2 = { ...docB, parameters: { ...docB.parameters, ...specB.parameterEdit } };

  const baseA = evaluateDoc(docA, 1, 8, false);
  assert.equal(baseA.ok, true);
  const baseB = evaluateDoc(docB, 2, 8, false);
  assert.equal(baseB.ok, true);

  // Interleaved edits must retain structural seeds for both Doc A and Doc B
  const tA = performance.now();
  const incA = evaluateDoc(docA2, 3, 8, false);
  const msA = performance.now() - tA;
  assert.equal(incA.ok, true);
  if (incA.ok) {
    assert.ok((incA.rebuild?.reused.length ?? 0) >= 3, `Expected >= 3 reused features on DocA2, got ${incA.rebuild?.reused.length}`);
  }

  const tB = performance.now();
  const incB = evaluateDoc(docB2, 4, 8, false);
  const msB = performance.now() - tB;
  assert.equal(incB.ok, true);
  if (incB.ok) {
    assert.equal(incB.rebuild?.reused.length, 2, `Expected 2/3 reused features on DocB2, got ${incB.rebuild?.reused.length}`);
  }
  console.log(`[INTERLEAVED SEED PASS] DocA2=${msA.toFixed(1)}ms DocB2=${msB.toFixed(1)}ms`);
});
