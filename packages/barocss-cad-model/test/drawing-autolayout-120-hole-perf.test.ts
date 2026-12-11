import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { evaluateCadPart, outputOf, type CadPartDocument } from '@barocss/cad';
import { autoDimensions } from '../src/drawing/auto';
import { drawingIssues, issueContext } from '../src/drawing/issues';
import { autoLayout, placeDimensionLabels } from '../src/drawing/layout';
import { projectViews } from '../src/drawing/project';
import { buildSheet } from '../src/drawing/sheet';
import { defaultDrawing, type DrawingSettings, type DrawingViews } from '../src/drawing/types';
import { layoutSheet } from '../src/drawing/views';

function buildGridPlateViews(width: number, height: number, nx: number, ny: number, x0: number, dx: number, y0: number, dy: number, radius: number): DrawingViews {
  const features: unknown[] = [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [width, height] },
    { id: 'e', kind: 'extrude', sketch: 's', height: 10 },
  ];
  let target = 'e';
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < ny; j++) {
      const id = `h${i}_${j}`;
      features.push({ id, kind: 'hole', target, center: [x0 + dx * i, y0 + dy * j], radius });
      target = id;
    }
  }
  const doc = { format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features } as unknown as CadPartDocument;
  const brep = outputOf(evaluateCadPart(doc), target).brep;
  const pv = projectViews([brep]);
  assert.ok(pv.ok, 'projectViews must succeed');
  return pv.views;
}

const plateViews = buildGridPlateViews(240, 120, 12, 10, 10, 20, 6, 12, 2);

test('120-hole 240x120 plate autoLayout preserves exact layout contract with bounded work', () => {
  const meta = { title: 'bench', date: '2026-10-19' };
  const input = { views: plateViews, settings: defaultDrawing(), callout: () => null, meta };

  const first = autoLayout(input);
  const t0 = performance.now();
  const second = autoLayout(input);
  const warmMs = performance.now() - t0;

  assert.equal(first.report.tried, 16);
  assert.equal(first.report.sheet, 'A3');
  assert.equal(first.report.scale, 0.1);
  assert.equal(first.report.readable, false);
  assert.deepEqual(first.report.views, ['front', 'top', 'iso']);
  assert.deepEqual(first.report.dropped, ['right']);
  assert.equal(first.settings.dimensions.length, 48);
  assert.deepEqual(first.report.dimensions.added, { overall: 3, levels: 0, holePositions: 22, pitches: 22, callouts: 1 });
  assert.equal(first.report.left.length, 0);
  assert.deepEqual(second, first, 'repeated autoLayout must be deterministic');

  const finalCtx = issueContext({ views: plateViews, settings: first.settings, callout: () => null, meta });
  assert.deepEqual(drawingIssues(finalCtx).filter(x => x.severity === 'error'), []);
  // CI-safe sanity bound well below multi-second pre-fix regressions (6-21s).
  assert.ok(warmMs < 1000, `expected warm 120-hole autoLayout < 1000 ms, got ${warmMs.toFixed(1)} ms`);
});

test('120-hole 240x120 drawingIssues and placeDimensionLabels bound rebuild count via prefiltering', () => {
  const meta = { title: 'bench', date: '2026-10-19' };
  const sHalf = { ...defaultDrawing(), sheet: 'A3' as const, scale: 0.5 };
  const lHalf = layoutSheet(plateViews, sHalf);
  const adHalf = autoDimensions(plateViews, lHalf, sHalf, () => null);
  const settingsHalf = { ...sHalf, dimensions: adHalf.dimensions };
  const baseHalf = issueContext({ views: plateViews, settings: settingsHalf, callout: () => null, meta });

  let issuesRebuilds = 0;
  const wrappedHalf = {
    ...baseHalf,
    rebuild: (nextSettings: DrawingSettings) => {
      issuesRebuilds++;
      return baseHalf.rebuild!(nextSettings);
    },
  };
  drawingIssues(wrappedHalf);
  // Pre-fix rebuilds ran 27 dims * 64 tries = 1,728+ full rebuilds; F1-F4 prefiltering bounds it tightly.
  assert.ok(issuesRebuilds <= 300, `expected bounded drawingIssues rebuilds at scale 0.5, got ${issuesRebuilds}`);

  const sSmall = { ...defaultDrawing(), sheet: 'A3' as const, scale: 0.1 };
  const lSmall = layoutSheet(plateViews, sSmall);
  const adSmall = autoDimensions(plateViews, lSmall, sSmall, () => null);
  const settingsSmall = { ...sSmall, dimensions: adSmall.dimensions };
  const baseSmall = issueContext({ views: plateViews, settings: settingsSmall, callout: () => null, meta });

  let labelRebuilds = 0;
  const wrappedSmall = {
    ...baseSmall,
    rebuild: (nextSettings: DrawingSettings) => {
      labelRebuilds++;
      return baseSmall.rebuild!(nextSettings);
    },
  };
  const labeled = placeDimensionLabels(wrappedSmall);
  assert.ok(labelRebuilds <= 64, `expected bounded placeDimensionLabels rebuilds at scale 0.1, got ${labelRebuilds}`);
  assert.equal(labeled.settings.dimensions.length, settingsSmall.dimensions.length);
});

test('120-hole sheet cache invalidates cleanly when a dimension mark is mutated in place', () => {
  const base = defaultDrawing();
  const l0 = layoutSheet(plateViews, base);
  const ad0 = autoDimensions(plateViews, l0, base, () => null);
  const settings = { ...base, dimensions: ad0.dimensions };
  const sheet = buildSheet(plateViews, l0, settings, { title: 'bench', date: '2026-10-19' });

  drawingIssues({ views: plateViews, layout: l0, settings, sheet, callout: () => null });
  const dimGroup = sheet.groups.find(g => g.role === 'dimension' && g.marks.some(m => m.kind === 'text') && g.marks.some(m => m.kind === 'line' && m.role === 'extension'));
  assert.ok(dimGroup);
  const textMark = dimGroup.marks.find(m => m.kind === 'text');
  const extIdx = dimGroup.marks.findIndex(m => m.kind === 'line' && m.role === 'extension');
  assert.ok(textMark && textMark.kind === 'text' && extIdx >= 0);

  // Move extension line directly across its own text mark in-place to verify cache invalidation.
  dimGroup.marks[extIdx] = { kind: 'line', a: [textMark.at[0] - 20, textMark.at[1]], b: [textMark.at[0] + 20, textMark.at[1]], role: 'extension', pen: 'thin' };
  const after = drawingIssues({ views: plateViews, layout: l0, settings, sheet, callout: () => null });
  assert.ok(after.some(i => i.code === 'TEXT_OVER_LINES' && i.dims?.includes(dimGroup.id!)));
});

test('denser overlapping 200x160 120-hole plate autoLayout remains deterministic and fast', () => {
  const denseViews = buildGridPlateViews(200, 160, 12, 10, 10, 16, 8, 15, 1.5);
  const meta = { title: 'dense', date: '2026-10-19' };
  const input = { views: denseViews, settings: defaultDrawing(), callout: () => null, meta };

  const a = autoLayout(input);
  const t0 = performance.now();
  const b = autoLayout(input);
  const warmMs = performance.now() - t0;

  assert.deepEqual(b, a);
  assert.ok(a.report.tried > 0);
  assert.ok(a.settings.dimensions.length > 0);
  assert.ok(warmMs < 1000, `expected warm 200x160 autoLayout < 1000 ms, got ${warmMs.toFixed(1)} ms`);
});
