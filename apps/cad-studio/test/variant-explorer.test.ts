import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { emptyDoc, prefixDoc, starterDoc, type StudioDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import {
  buildParametricVariantCandidates,
  evaluateVariants,
  extractVariantParameters,
  type VariantCandidateResult,
} from '@barocss/cad-worker/variantPool';
import {
  acceptVariantThroughProposal,
  canStageParameterProposal,
  computeParameterChanges,
  computeSafeParameterBounds,
  isVariantExplorerPrompt,
  isWithinSafeBounds,
  requestedVariantCount,
  stageVariantProposal,
} from '../src/state/useVariantExplorer';
import {
  VariantExplorerOverlay,
  dfmBadgeInfo,
  formatDeltaPct,
  formatMassGrams,
  formatVolumeDelta,
  specBadgeInfo,
} from '../src/ui/VariantExplorerOverlay';
import {
  VariantParameterScrubber,
  safeBandPercent,
} from '../src/ui/VariantParameterScrubber';
import { nema17BracketDoc, sensorEnclosureDoc } from '../src/app/quickstartTemplates';

function parametricBracketDoc(): StudioDoc {
  const doc = emptyDoc();
  doc.process = 'fdm';
  doc.parameters = {
    width: 48,
    depth: 48,
    wall_thickness: 5,
    hole_diameter: 22,
  };
  doc.nodes = [
    {
      kind: 'sketch',
      profile: 'rectangle',
      min: [0, 0],
      max: [{ parameter: 'width' }, { parameter: 'depth' }],
    },
    { kind: 'extrude', sketch: 0, height: { parameter: 'wall_thickness' } },
    { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [24, 24], radius: 11 },
  ];
  doc.requirements = [
    {
      id: 'R1',
      source: 'Plate thickness at least 3.5 mm',
      hard: true,
      check: { op: '>=', query: { fn: 'bbox', axis: 'z' }, value: 3.5, unit: 'mm' },
    },
  ];
  return prefixDoc(doc, doc.nodes.length);
}

test('isVariantExplorerPrompt & requestedVariantCount detect AI alternative prompts accurately', () => {
  assert.equal(isVariantExplorerPrompt('Give me 3 design alternatives for this bracket'), true);
  assert.equal(isVariantExplorerPrompt('Compare lightweight vs max stiffness trade-offs'), true);
  assert.equal(isVariantExplorerPrompt('Show 4 design options for support-free 3D printing'), true);
  assert.equal(isVariantExplorerPrompt('Add a 4 mm chamfer to the top edge'), false);
  assert.equal(isVariantExplorerPrompt('   '), false);

  assert.equal(requestedVariantCount('Give me 2 alternatives'), 2);
  assert.equal(requestedVariantCount('Generate 4 design variants'), 4);
  assert.equal(requestedVariantCount('Compare lightweight vs stiff'), 3);
});

test('stageVariantProposal and acceptVariantThroughProposal commit through standard Proposal and Undo history', async () => {
  const doc = parametricBracketDoc();
  const baseEval = evaluateDoc(doc, 1, 8, false);
  assert.ok(baseEval.ok);

  const candidates = buildParametricVariantCandidates(doc, { count: 3 });
  const batch = await evaluateVariants({
    baseDoc: doc,
    baseBodies: baseEval.bodies,
    candidates,
    maxConcurrency: 3,
  });
  const stiff = batch.results.find(r => r.kind === 'stiff')!;
  assert.ok(stiff.ok);

  assert.equal(canStageParameterProposal(doc, stiff.doc), true);
  const changes = computeParameterChanges(doc, stiff.doc);
  assert.ok(Object.keys(changes).length > 0);

  const evalSync = async (d: StudioDoc) => evaluateDoc(d, 2, 8, false);

  // 1. Staging creates an open Proposal with `set_parameters` op.
  const staged = await stageVariantProposal({ doc, bodies: baseEval.bodies }, stiff, evalSync);
  assert.ok(!('error' in staged), 'staging parametric variant should succeed');
  assert.equal(staged.proposal.status, 'open');
  assert.equal(staged.proposal.ops[0]?.tool, 'set_parameters');
  assert.match(staged.proposal.title, /Max Stiffness/);

  // 2. Accepting stages & accepts the Proposal cleanly into `doc.proposals` + `doc.history`.
  const accepted = await acceptVariantThroughProposal({ doc, bodies: baseEval.bodies }, stiff, evalSync);
  assert.ok(!('error' in accepted), 'accepting parametric variant should succeed');
  assert.ok(accepted.proposalId, 'parametric variant accept should record a Proposal ID');
  const recorded = accepted.doc.proposals?.find(p => p.id === accepted.proposalId);
  assert.equal(recorded?.status, 'accepted');
  assert.equal(accepted.doc.parameters.wall_thickness, stiff.parameters.wall_thickness);
  assert.ok((accepted.doc.history?.length ?? 0) >= 2, 'proposal and accept entries should be recorded in history');

  // 3. Synthesized raw-node variants (starterDoc without parameters) still commit cleanly with history.
  const raw = starterDoc();
  const rawEval = evaluateDoc(raw, 1, 8, false);
  assert.ok(rawEval.ok);
  const rawBatch = await evaluateVariants({
    baseDoc: raw,
    baseBodies: rawEval.bodies,
    candidates: buildParametricVariantCandidates(raw, { count: 2 }),
  });
  const rawLight = rawBatch.results[0]!;
  assert.ok(rawLight.ok);
  const rawAccepted = await acceptVariantThroughProposal({ doc: raw, bodies: rawEval.bodies }, rawLight, evalSync);
  assert.ok(!('error' in rawAccepted));
  assert.ok((rawAccepted.doc.history?.length ?? 0) >= 1);
});

test('VariantExplorerOverlay renders compact launcher, 2-4 comparison cards, SVG thumbnails, badges, and actions', async () => {
  const doc = parametricBracketDoc();
  const baseEval = evaluateDoc(doc, 1, 8, false);
  assert.ok(baseEval.ok);
  const batch = await evaluateVariants({
    baseDoc: doc,
    baseBodies: baseEval.bodies,
    candidates: buildParametricVariantCandidates(doc, { count: 3 }),
    maxConcurrency: 3,
  });

  const noop = () => {};
  const noopAsync = async () => {};
  const baseController = {
    open: false,
    evaluating: false,
    expectedCount: 3,
    candidates: batch.results,
    activeId: null as string | null,
    effectiveCandidate: null as VariantCandidateResult | null,
    compareMode: 'after' as const,
    scrubberOpen: false,
    scrubbing: false,
    committing: false,
    canProposeDiff: true,
    error: null,
    openExplorer: noop,
    closeExplorer: noop,
    regenerate: noop,
    selectCandidate: noop,
    toggleCompare: noop,
    openCustomize: noop,
    acceptActive: noopAsync,
    stageActiveAsProposal: noopAsync,
  };

  // Closed launcher renders compact trigger pill.
  const closedHtml = renderToStaticMarkup(createElement(VariantExplorerOverlay, { controller: baseController }));
  assert.match(closedHtml, /Open Generative Variant Explorer/);
  assert.match(closedHtml, /Variants/);

  // Open gallery with promoted active card renders SVG thumbnails, numeric chips, Spec/DFM badges, and Accept/Customize/Compare.
  const active = batch.results[0]!;
  const openHtml = renderToStaticMarkup(
    createElement(VariantExplorerOverlay, {
      controller: {
        ...baseController,
        open: true,
        activeId: active.id,
        effectiveCandidate: active,
      },
    }),
  );
  assert.match(openHtml, /Generative Variant Explorer/);
  assert.match(openHtml, /Lightweight/);
  assert.match(openHtml, /Max Stiffness/);
  assert.match(openHtml, /Support-Free/);
  assert.match(openHtml, /<svg[^>]+class="variant-thumb-svg"/);
  assert.match(openHtml, /<line[^>]+class="variant-thumb-line"/);
  assert.match(openHtml, /Accept/);
  assert.match(openHtml, /Customize/);
  assert.match(openHtml, /Compare/);
  assert.match(openHtml, /Diff/);

  // Metric formatting helpers stay crisp and compact.
  assert.equal(formatMassGrams(42.34), '42.3 g');
  assert.equal(formatMassGrams(145.6), '146 g');
  assert.equal(formatDeltaPct(-18.4), '-18%');
  assert.equal(formatDeltaPct(12.2), '+12%');
  assert.equal(formatVolumeDelta(-2500), '-2.5 cm³');
  assert.equal(specBadgeInfo({ pass: 2, fail: 0, unknown: 0, hardFailing: 0, total: 2, status: 'pass', failingIds: [] }).label, 'Spec 2/2');
  assert.equal(dfmBadgeInfo({ process: 'fdm', pass: 5, warn: 1, fail: 0, unknown: 0, status: 'warn', issues: ['overhang'] }).label, 'DFM 1 warn');
  assert.equal(dfmBadgeInfo({ process: 'fdm', pass: 5, warn: 0, fail: 0, unknown: 0, status: 'pass', issues: [] }).label, 'DFM PASS');

  // Comparison cards show mass delta + grams, top 2 parameter diffs, and DFM status.
  assert.match(openHtml, /variant-param-diffs/);
  assert.match(openHtml, /Key parameter changes/);
  assert.match(openHtml, /DFM PASS/);
});

test('VariantParameterScrubber renders sliders with safe-bound track indicators and limit warnings', async () => {
  const doc = parametricBracketDoc();
  const baseEval = evaluateDoc(doc, 1, 8, false);
  assert.ok(baseEval.ok);
  const batch = await evaluateVariants({
    baseDoc: doc,
    baseBodies: baseEval.bodies,
    candidates: buildParametricVariantCandidates(doc, { count: 2 }),
  });
  const active = batch.results[0]!;
  const entries = extractVariantParameters(active.doc, 6);
  assert.ok(entries.length >= 3);

  // Force one entry below safeMin to confirm `Limit` indicator renders.
  const bounds = computeSafeParameterBounds(doc, 'wall_thickness', 5);
  assert.equal(isWithinSafeBounds(5, bounds), true);
  const band = safeBandPercent(bounds);
  assert.ok(band.leftPct >= 0 && band.leftPct <= 100);
  assert.ok(band.widthPct > 0 && band.leftPct + band.widthPct <= 100.01);

  const adjustedEntries = entries.map(e => (e.name === 'wall_thickness'
    ? { ...e, value: bounds.min, bounds }
    : e));

  const html = renderToStaticMarkup(
    createElement(VariantParameterScrubber, {
      controller: {
        open: true,
        scrubberOpen: true,
        effectiveCandidate: active,
        scrubEntries: adjustedEntries,
        scrubbing: false,
        scrubDirty: true,
        committing: false,
        scrubParameter: () => {},
        resetScrub: () => {},
        closeCustomize: () => {},
        acceptActive: async () => {},
      },
    }),
  );

  assert.match(html, /Variant parameter scrubber/);
  assert.match(html, /wall_thickness/);
  assert.match(html, /type="range"/);
  assert.match(html, /variant-safe-band/);
  assert.match(html, /Safe/);
  assert.match(html, /Limit/);
  assert.match(html, /Reset/);
  assert.match(html, /Apply/);
});

test('evaluateVariants builds all 4 presets cleanly for built-in Quickstart parametric templates', async () => {
  for (const [label, doc] of [['NEMA-17', nema17BracketDoc()], ['Enclosure', sensorEnclosureDoc()]] as const) {
    const candidates = buildParametricVariantCandidates(doc, { count: 4 });
    assert.equal(candidates.length, 4, `${label} should generate 4 candidates`);
    const batch = await evaluateVariants({ baseDoc: doc, candidates, maxConcurrency: 4 });
    assert.equal(batch.results.length, 4);
    for (const r of batch.results) {
      assert.equal(r.ok, true, `${label} variant "${r.label}" failed: ${r.error ?? ''}`);
      assert.ok(r.massG !== null && r.massG > 0, `${label} variant "${r.label}" missing mass`);
      assert.ok(r.thumbnail && r.thumbnail.segments.length > 0, `${label} variant "${r.label}" missing thumbnail`);
    }
  }
});
