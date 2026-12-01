import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const appRoot = fileURLToPath(new URL('../', import.meta.url));
const repoRoot = resolve(appRoot, '../..');
const cadReactRequire = createRequire(resolve(repoRoot, 'packages/barocss-cad-react/package.json'));
const { JSDOM } = cadReactRequire('jsdom');

function resolvePackageExport(manifest, subpath) {
  const exportsField = manifest?.exports;
  if (!exportsField || typeof exportsField !== 'object') return null;
  const direct = exportsField[subpath];
  if (direct !== undefined) {
    return typeof direct === 'string' ? direct : direct?.import ?? null;
  }
  for (const [pattern, entry] of Object.entries(exportsField)) {
    const star = pattern.indexOf('*');
    if (star < 0) continue;
    const prefix = pattern.slice(0, star);
    const suffix = pattern.slice(star + 1);
    if (!subpath.startsWith(prefix) || !subpath.endsWith(suffix)) continue;
    if (subpath.length < prefix.length + suffix.length) continue;
    const rawTarget = typeof entry === 'string' ? entry : entry?.import;
    if (typeof rawTarget !== 'string' || !rawTarget.includes('*')) continue;
    const matched = subpath.slice(prefix.length, subpath.length - suffix.length);
    return rawTarget.replace('*', matched);
  }
  return null;
}

async function loadModule(t, entryPath) {
  const temp = await mkdtemp(join(tmpdir(), 'barocss-review-test-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const outfile = join(temp, 'bundle.mjs');
  await build({
    entryPoints: [resolve(repoRoot, entryPath)],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'es2022',
    jsx: 'automatic',
    logLevel: 'silent',
    plugins: [{
      name: 'workspace-src-resolver',
      setup(b) {
        b.onResolve({ filter: /^@barocss\// }, async ({ path }) => {
          const parts = path.split('/');
          const directory = resolve(repoRoot, `packages/barocss-${parts[1]}`);
          const manifest = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
          const subpath = parts.length === 2 ? '.' : `./${parts.slice(2).join('/')}`;
          const target = resolvePackageExport(manifest, subpath);
          if (!target) {
            throw new Error(`Unable to resolve workspace export ${path}`);
          }
          return { path: resolve(directory, target) };
        });
        b.onResolve({ filter: /^react(?:-dom)?(?:\/.*)?$/ }, args => ({ path: require.resolve(args.path), external: true }));
      },
    }],
  });
  return import(pathToFileURL(outfile).href);
}

function setupDom(t) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const prevHtmlElement = globalThis.HTMLElement;
  const prevSvgElement = globalThis.SVGElement;
  const prevActEnv = globalThis.IS_REACT_ACT_ENVIRONMENT;

  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
  globalThis.HTMLElement = dom.window.HTMLElement;
  globalThis.SVGElement = dom.window.SVGElement;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  const container = dom.window.document.createElement('div');
  dom.window.document.body.append(container);
  const root = createRoot(container);

  t.after(async () => {
    await React.act(async () => root.unmount());
    container.remove();
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    if (prevNavigatorDesc) {
      Object.defineProperty(globalThis, 'navigator', prevNavigatorDesc);
    }
    globalThis.HTMLElement = prevHtmlElement;
    globalThis.SVGElement = prevSvgElement;
    globalThis.IS_REACT_ACT_ENVIRONMENT = prevActEnv;
    dom.window.close();
  });

  return {
    dom,
    container,
    render: element => React.act(async () => root.render(element)),
  };
}

test('loadStudioReviewBundle parses .bcad documents, evaluates B-Reps, extracts proposals, requirements, and history', async t => {
  const mod = await loadModule(t, 'apps/cad-viewer/src/review/studioReview.ts');
  const sampleDoc = mod.createSampleReviewDocument();
  const sampleJson = JSON.stringify(sampleDoc);

  assert.equal(mod.isStudioReviewText(sampleJson), true);
  assert.equal(mod.isStudioReviewBytes(new TextEncoder().encode(sampleJson), 'plate.bcad'), true);
  assert.equal(mod.isStudioReviewText('{"schema":"barocss-cad-document"}'), false);

  const review = await mod.loadStudioReviewBundle(sampleJson, 'mounting-plate.bcad');
  assert.equal(review.label, 'mounting-plate.bcad');
  assert.equal(review.metadata.units, 'mm');
  assert.equal(review.metadata.featureCount, 3);
  assert.equal(review.metadata.bodyCount, 1);
  assert.equal(review.metadata.parameterCount, 4);
  assert.equal(review.evaluation.ok, true);
  assert.ok(review.evaluation.totalVolumeMM3 > 40000);
  assert.equal(review.evaluation.projectionItems.length, 1);
  assert.equal(review.evaluation.projectionItems[0].kind, 'brep');
  assert.ok(review.evaluation.displayMeshes && review.evaluation.displayMeshes.bodies.length === 1);

  // Proposals extraction
  assert.equal(review.proposals.length, 2);
  const p1 = review.proposals.find(p => p.id === 'P1');
  const p2 = review.proposals.find(p => p.id === 'P2');
  assert.ok(p1 && p2);
  assert.equal(p1.status, 'open');
  assert.equal(p1.risk.level, 'medium');
  assert.equal(p1.stale, false);
  assert.equal(p1.by.agent, 'design-copilot');
  assert.equal(p1.by.model, 'barocss-cad-v2');
  assert.equal(p1.ops.length, 1);
  assert.equal(p2.status, 'accepted');
  assert.deepEqual(p2.decided?.leftOut, ['edge-chamfer']);

  // Live checkSpec requirements
  assert.equal(review.requirementsSummary.total, 3);
  assert.equal(review.requirementsSummary.pass, 3);
  assert.equal(review.requirementsSummary.fail, 0);
  assert.equal(review.requirementsSummary.hardFailing, 0);
  assert.equal(review.history.length, 3);

  // Round-trip via encodeStudioReviewFile
  const encoded = mod.encodeStudioReviewFile(review.doc);
  assert.equal(mod.isStudioReviewBytes(encoded, 'roundtrip.bcad'), true);
  const reloaded = await mod.loadStudioReviewBundle(encoded, 'roundtrip.bcad');
  assert.equal(reloaded.metadata.documentDigest, review.metadata.documentDigest);
  assert.equal(reloaded.proposals.length, 2);
});

test('loadStudioReviewBundle supports multi-body .bcad assemblies and wrapped saved approval evidence', async t => {
  const mod = await loadModule(t, 'apps/cad-viewer/src/review/studioReview.ts');
  const panTiltRaw = await readFile(
    resolve(repoRoot, 'packages/barocss-cad-model/samples/robots/pan-tilt.bcad'),
    'utf8',
  );
  const assemblyReview = await mod.loadStudioReviewBundle(panTiltRaw, 'pan-tilt.bcad');
  assert.equal(assemblyReview.evaluation.ok, true);
  assert.equal(assemblyReview.metadata.instanceCount, 2);
  assert.ok(assemblyReview.evaluation.projectionItems.length >= 3);
  assert.ok(assemblyReview.evaluation.displayMeshes && assemblyReview.evaluation.displayMeshes.bodies.length >= 3);

  // Wrapped review bundle with saved approval evidence report
  const bundle = {
    format: mod.REVIEW_BUNDLE_FORMAT,
    label: 'Bracket Bundle',
    doc: mod.createSampleReviewDocument(),
    approvalEvidence: {
      format: 'barocss-approved-requirement-evidence',
      version: 1,
      part: 'base',
      proposal: 'P2',
      from: { id: 'v0000000000000001', snapshot: 's1', revision: 'r1', evidenceRevision: 'e1' },
      to: { id: 'v0000000000000002', snapshot: 's2', revision: 'r2', evidenceRevision: 'e2' },
      recoveries: [{ id: 'REQ-SOLIDS' }],
      changed: [{ id: 'REQ-SOLIDS' }],
      followUp: { status: 'checked', findings: [] },
    },
  };
  const loadedBundle = await mod.loadStudioReviewBundle(JSON.stringify(bundle));
  assert.equal(loadedBundle.label, 'Bracket Bundle');
  assert.ok(loadedBundle.savedApprovalEvidence);
  assert.equal(loadedBundle.savedApprovalEvidence.proposal, 'P2');
  assert.equal(loadedBundle.savedApprovalEvidence.fromVersion, 'v0000000000000001');
  assert.equal(loadedBundle.savedApprovalEvidence.toVersion, 'v0000000000000002');
  assert.equal(loadedBundle.savedApprovalEvidence.recoveriesCount, 1);
  assert.deepEqual(loadedBundle.savedApprovalEvidence.recoveredIds, ['REQ-SOLIDS']);
  assert.equal(loadedBundle.savedApprovalEvidence.followUpStatus, 'checked');
});

test('evaluateProposalDiff computes before/after volume, bounding-box, feature diff, and spec deltas', async t => {
  const mod = await loadModule(t, 'apps/cad-viewer/src/review/studioReview.ts');
  const review = await mod.loadStudioReviewBundle(JSON.stringify(mod.createSampleReviewDocument()), 'plate.bcad');

  const delta = await mod.evaluateProposalDiff(review, 'P1');
  assert.equal(delta.proposalId, 'P1');
  assert.equal(delta.replayError, undefined);
  assert.ok(delta.afterDoc);
  assert.ok(delta.afterEvaluation && delta.afterEvaluation.ok);
  assert.ok(delta.volumeDeltaMM3 !== null && delta.volumeDeltaMM3 > 0);
  // Thickness goes 12 -> 18 mm (+50% volume, +6 mm Z height)
  assert.ok(delta.volumeDeltaPercent !== null && Math.abs(delta.volumeDeltaPercent - 50) < 0.2);
  assert.ok(delta.bboxSizeDelta);
  assert.equal(delta.bboxSizeDelta[0], 0);
  assert.equal(delta.bboxSizeDelta[1], 0);
  assert.ok(Math.abs(delta.bboxSizeDelta[2] - 6) < 0.01);
  assert.deepEqual(delta.featureDiff?.parameters.thickness, { before: 12, after: 18 });

  // Soft height requirement (<= 15 mm) now fails after thickening to 18 mm
  assert.equal(delta.afterRequirementsSummary?.pass, 2);
  assert.equal(delta.afterRequirementsSummary?.fail, 1);
  assert.equal(delta.afterRequirementsSummary?.hardFailing, 0);
  const heightReq = delta.afterRequirements.find(r => r.id === 'REQ-HEIGHT');
  assert.equal(heightReq?.status, 'fail');

  // Accepted proposal returns a clean non-throwing replay note
  const acceptedDelta = await mod.evaluateProposalDiff(review, 'P2');
  assert.equal(acceptedDelta.afterDoc, null);
  assert.match(acceptedDelta.replayError ?? '', /already accepted/i);
});

test('evaluateParameterPreview evaluates live changes without mutating baseline document', async t => {
  const mod = await loadModule(t, 'apps/cad-viewer/src/review/studioReview.ts');
  const review = await mod.loadStudioReviewBundle(JSON.stringify(mod.createSampleReviewDocument()), 'plate.bcad');
  const baselineWidth = review.doc.parameters.width;

  const preview = await mod.evaluateParameterPreview(review, { width: 100 });
  assert.equal(review.doc.parameters.width, baselineWidth);
  assert.equal(preview.doc.parameters.width, 100);
  assert.equal(preview.overrides.width, 100);
  assert.ok(preview.volumeDeltaMM3 > 0);
  assert.ok(preview.bboxSizeDelta && Math.abs(preview.bboxSizeDelta[0] - 20) < 0.01);

  // Hard width requirement (<= 90 mm) should fail at width=100 mm
  assert.equal(preview.requirementsSummary.hardFailing, 1);
  const widthReq = preview.requirements.find(r => r.id === 'REQ-WIDTH');
  assert.equal(widthReq?.status, 'fail');
});

test('buildStudioHandoffPayload and buildStudioHandoffUrl encode review state cleanly', async t => {
  const mod = await loadModule(t, 'apps/cad-viewer/src/review/studioReview.ts');
  const review = await mod.loadStudioReviewBundle(JSON.stringify(mod.createSampleReviewDocument()), 'Mounting Plate.bcad');

  const payload = mod.buildStudioHandoffPayload({
    review,
    selectedProposalId: 'P1',
    previewMode: 'after',
    parameterOverrides: { width: 85, thickness: 14 },
    studioBaseUrl: 'https://studio.example.test/open',
  });

  assert.equal(payload.fileName, 'Mounting-Plate.bcad');
  assert.equal(payload.selectedProposalId, 'P1');
  assert.equal(payload.previewMode, 'after');
  const parsedUrl = new URL(payload.url);
  assert.equal(parsedUrl.origin, 'https://studio.example.test');
  assert.equal(parsedUrl.searchParams.get('source'), 'barocss-review');
  assert.equal(parsedUrl.searchParams.get('doc'), 'Mounting Plate.bcad');
  assert.equal(parsedUrl.searchParams.get('proposal'), 'P1');
  assert.equal(parsedUrl.searchParams.get('mode'), 'after');
  assert.equal(parsedUrl.searchParams.get('digest'), review.metadata.documentDigest.slice(0, 16));
  assert.deepEqual(JSON.parse(parsedUrl.searchParams.get('params') ?? '{}'), { width: 85, thickness: 14 });
});

test('ReviewPanel renders proposal diff, approval evidence, quick-fit parameters, and Studio handoff callbacks', async t => {
  const domEnv = setupDom(t);
  const mod = await loadModule(t, 'apps/cad-viewer/src/review/studioReview.ts');
  const { ReviewPanel } = await loadModule(t, 'apps/cad-viewer/src/review/ReviewPanel.tsx');

  const review = await mod.loadStudioReviewBundle(JSON.stringify(mod.createSampleReviewDocument()), 'mounting-plate.bcad');
  const delta = await mod.evaluateProposalDiff(review, 'P1');
  const paramPreview = await mod.evaluateParameterPreview(review, { width: 100 });

  const events = {
    selectedProposals: [],
    previewModes: [],
    paramChanges: [],
    resetCount: 0,
    handoffs: [],
    downloads: [],
    drawingHits: [],
  };

  await domEnv.render(
    React.createElement(ReviewPanel, {
      review,
      selectedProposalId: 'P1',
      previewMode: 'after',
      proposalDelta: delta,
      parameterOverrides: {},
      parameterPreview: null,
      studioBaseUrl: 'https://studio.example.test/',
      onSelectProposal: id => events.selectedProposals.push(id),
      onPreviewModeChange: mode => events.previewModes.push(mode),
      onParameterChange: (name, value) => events.paramChanges.push([name, value]),
      onResetParameters: () => { events.resetCount += 1; },
      onDrawingEntitySelect: hit => events.drawingHits.push(hit),
      onOpenInStudio: payload => events.handoffs.push(payload),
      onDownloadBcad: (bytes, fileName) => events.downloads.push({ bytes, fileName }),
    }),
  );

  // Proposals tab checks
  assert.ok(domEnv.container.querySelector('[data-proposal-id="P1"]'));
  assert.ok(domEnv.container.querySelector('[data-proposal-id="P2"]'));
  assert.match(domEnv.container.textContent ?? '', /edge-chamfer/);
  assert.ok(domEnv.container.querySelector('[data-proposal-delta="ready"]'));
  assert.ok(domEnv.container.querySelector('[data-proposal-2d="after"] svg'));

  // Toggle Before preview
  const beforeBtn = domEnv.container.querySelector('#proposal-preview-before');
  assert.ok(beforeBtn);
  await React.act(async () => beforeBtn.click());
  assert.deepEqual(events.previewModes, ['before']);

  // Select P2
  const p2Card = domEnv.container.querySelector('[data-proposal-id="P2"]');
  await React.act(async () => p2Card.click());
  assert.deepEqual(events.selectedProposals, ['P2']);

  // Trigger Open in Studio and Download .bcad handoffs
  await React.act(async () => domEnv.container.querySelector('#review-open-in-studio').click());
  assert.equal(events.handoffs.length, 1);
  assert.match(events.handoffs[0].url, /proposal=P1/);
  assert.match(events.handoffs[0].url, /mode=after/);

  await React.act(async () => domEnv.container.querySelector('#review-download-bcad').click());
  assert.equal(events.downloads.length, 1);
  assert.equal(events.downloads[0].fileName, 'mounting-plate.bcad');
  assert.ok(events.downloads[0].bytes.byteLength > 0);

  // Switch to Evidence tab
  await React.act(async () => domEnv.container.querySelector('#review-tab-evidence').click());
  assert.ok(domEnv.container.querySelector('[data-evidence-summary="true"]'));
  assert.ok(domEnv.container.querySelector('[data-requirement-id="REQ-WIDTH"]'));
  assert.ok(domEnv.container.querySelector('[data-requirement-id="REQ-HEIGHT"]'));
  assert.ok(domEnv.container.querySelector('[data-history-id="h2"]'));

  // Re-render with Quick-Fit parameter overrides and switch to Parameters tab
  await domEnv.render(
    React.createElement(ReviewPanel, {
      review,
      selectedProposalId: 'P1',
      previewMode: 'before',
      proposalDelta: delta,
      parameterOverrides: { width: 100 },
      parameterPreview: paramPreview,
      onParameterChange: (name, value) => events.paramChanges.push([name, value]),
      onResetParameters: () => { events.resetCount += 1; },
    }),
  );
  await React.act(async () => domEnv.container.querySelector('#review-tab-parameters').click());
  assert.ok(domEnv.container.querySelector('[data-parameter-name="width"]'));
  assert.ok(domEnv.container.querySelector('[data-parameter-delta="ready"]'));

  const resetBtn = domEnv.container.querySelector('#review-reset-parameters');
  assert.equal(resetBtn.disabled, false);
  await React.act(async () => resetBtn.click());
  assert.equal(events.resetCount, 1);
});

test('DrawingPreviewPanel wires #928 semantic SVG hit callbacks for interactive 2D cross-highlighting', async t => {
  const domEnv = setupDom(t);
  const mod = await loadModule(t, 'apps/cad-viewer/src/review/studioReview.ts');
  const { DrawingPreviewPanel } = await loadModule(t, 'apps/cad-viewer/src/DrawingPreviewPanel.tsx');

  const review = await mod.loadStudioReviewBundle(JSON.stringify(mod.createSampleReviewDocument()), 'plate.bcad');
  const selections = [];

  await domEnv.render(
    React.createElement(DrawingPreviewPanel, {
      state: null,
      items: review.evaluation.projectionItems,
      disabled: false,
      label: 'Mounting Plate',
      onEntitySelect: sel => selections.push(sel),
    }),
  );

  const svg = domEnv.container.querySelector('[data-cad-drawing="ready"] svg');
  assert.ok(svg, 'expected projected 2D HLR SVG');

  const edgeEl = svg.querySelector('[data-edge]');
  assert.ok(edgeEl, 'expected semantic data-edge attribute from #928');

  await React.act(async () => {
    edgeEl.dispatchEvent(new domEnv.dom.window.MouseEvent('click', { bubbles: true }));
  });

  assert.equal(selections.length, 1);
  assert.ok(selections[0].edge);
  assert.ok(selections[0].item);
  const callout = domEnv.container.querySelector('[data-drawing-hit="selected"]');
  assert.ok(callout, 'expected 2D pick callout in inspector');
  assert.match(callout.textContent ?? '', new RegExp(selections[0].item.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));

  // Clear selection button
  const clearBtn = callout.querySelector('button');
  assert.ok(clearBtn);
  await React.act(async () => clearBtn.click());
  assert.equal(domEnv.container.querySelector('[data-drawing-hit="selected"]'), null);
  assert.equal(selections.at(-1), null);
});

test('ReviewViewport falls back to interactive 2D HLR projection when WebGPU is unavailable', async t => {
  const domEnv = setupDom(t);
  const mod = await loadModule(t, 'apps/cad-viewer/src/review/studioReview.ts');
  const { ReviewViewport } = await loadModule(t, 'apps/cad-viewer/src/review/ReviewViewport.tsx');

  const review = await mod.loadStudioReviewBundle(JSON.stringify(mod.createSampleReviewDocument()), 'plate.bcad');
  const statusMessages = [];
  const selections = [];

  await domEnv.render(
    React.createElement(ReviewViewport, {
      displayMeshes: review.evaluation.displayMeshes,
      projectionItems: review.evaluation.projectionItems,
      label: 'Mounting Plate',
      createViewer: async () => {
        throw new Error('[NO_ADAPTER] No WebGPU adapter');
      },
      onStatus: msg => statusMessages.push(msg),
      onDrawingEntitySelect: sel => selections.push(sel),
    }),
  );

  // Flush async createViewer rejection microtask
  await React.act(async () => {
    await Promise.resolve();
  });

  const fallbackRoot = domEnv.container.querySelector('[data-review-viewport-mode="2d-hlr-fallback"]');
  assert.ok(fallbackRoot, 'expected 2D HLR fallback viewport to mount after WebGPU adapter error');
  assert.match(fallbackRoot.textContent ?? '', /2D HLR Preview/);
  assert.ok(statusMessages.some(m => m.includes('NO_ADAPTER')));

  const svg = fallbackRoot.querySelector('svg');
  assert.ok(svg, 'expected projected 2D HLR SVG in fallback viewport');

  const edgeEl = svg.querySelector('[data-edge]');
  assert.ok(edgeEl, 'expected interactive semantic edge in 2D fallback SVG');
  await React.act(async () => {
    edgeEl.dispatchEvent(new domEnv.dom.window.MouseEvent('click', { bubbles: true }));
  });
  assert.equal(selections.length, 1);
  assert.ok(selections[0].edge);

  // Switch to 4-View projection inside fallback controls
  const fourViewBtn = [...fallbackRoot.querySelectorAll('button')].find(b => b.textContent?.trim() === '4-View');
  assert.ok(fourViewBtn);
  await React.act(async () => fourViewBtn.click());
  assert.equal(fourViewBtn.getAttribute('aria-pressed'), 'true');
  assert.ok(fallbackRoot.querySelector('svg'), 'expected 4-view SVG to render after switching view mode');
});
