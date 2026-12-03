import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import {
  applyPcbRevisionReplacement,
  checkPcbEnclosureFit,
  comparePcbRevisions,
  createPcbFitInspectionLedger,
  evaluateStepAssemblyBodies,
  importStudioStepAssembly,
  parsePcbEnclosureFitSpec,
  parsePcbStepManifest,
  recordPcbFitInspection,
  resolvePcbFitValidity,
} from '@barocss/cad-model/assembly';
import { readStudioWorkingCopy, type StudioDoc } from '@barocss/cad-model/doc';
import { StepAssemblyCheckPanel } from '../src/ui/StepAssemblyCheckPanel';
import {
  buildPcbEnclosureFitOverlayDrawings,
  buildPcbEnclosureFitOverlayLabels,
  buildPcbRevisionDiffOverlayDrawings,
  buildPcbRevisionDiffOverlayLabels,
} from '../src/viewport/pcbFitOverlay';

const FIT_FIXTURE_DIR = resolve(import.meta.dirname, '../../../packages/barocss-cad-model/test/fixtures/pcb-enclosure-fit');
const KICAD_FIXTURE_DIR = resolve(import.meta.dirname, '../../../packages/barocss-cad-model/test/fixtures/kicad-step-reference');
const REV_FIXTURE_DIR = resolve(import.meta.dirname, '../../../packages/barocss-cad-model/test/fixtures/pcb-revision-diff');

async function loadDoc(dir: string, file: string): Promise<StudioDoc> {
  const bytes = new Uint8Array(readFileSync(join(dir, file)));
  const working = await readStudioWorkingCopy(bytes);
  assert.ok(!('error' in working), `Expected valid .bcad ${file}`);
  return working.doc;
}

function loadStepCandidate(dir: string, file: string, revLabel?: string): StudioDoc {
  const imported = importStudioStepAssembly(readFileSync(join(dir, file), 'utf8'), file);
  assert.ok(imported && !('error' in imported), `Expected valid STEP assembly ${file}`);
  return {
    ...imported.doc,
    instances: (imported.doc.instances ?? []).map(inst => ({
      ...inst,
      ...(revLabel ? { part: { id: inst.part?.id ?? inst.id, rev: revLabel } } : {}),
    })),
  };
}

test('StepAssemblyCheckPanel SSR renders Stage 3 revision diff preview, ambiguity blocks, and stale fit invalidation safely', async () => {
  const docA = await loadDoc(FIT_FIXTURE_DIR, 'enclosure-ref-v1.bcad');
  const manifestA = parsePcbStepManifest(readFileSync(join(KICAD_FIXTURE_DIR, 'ref-board-v1.manifest.json'), 'utf8'));
  const fitSpec = parsePcbEnclosureFitSpec(readFileSync(join(FIT_FIXTURE_DIR, 'enclosure-fit-nominal.fit.json'), 'utf8'));
  const evalA = evaluateStepAssemblyBodies(docA);
  const fitA = checkPcbEnclosureFit(docA, evalA, fitSpec, manifestA);
  assert.equal(fitA.fitLabel, 'ALIGNMENT AND CLEARANCE PASS');

  const candB = loadStepCandidate(REV_FIXTURE_DIR, 'ref-board-v2.step', '2.0');
  const diffReady = comparePcbRevisions({
    currentDoc: docA,
    currentEvaluated: evalA,
    candidateDoc: candB,
    manifest: manifestA,
    fitSpec,
    currentRevision: '1.0',
    candidateRevision: '2.0',
  });
  assert.equal(diffReady.blocked, false);

  const instanceBodies = new Map<string, { readonly bodies: typeof evalA.rootBodies }>();
  for (const [id, bodies] of evalA.instanceBodies) instanceBodies.set(id, { bodies });

  const noop = () => {};
  const previewHtml = renderToStaticMarkup(createElement(StepAssemblyCheckPanel, {
    doc: docA,
    rootBodies: evalA.rootBodies,
    instanceBodies,
    manifest: manifestA,
    onManifestChange: noop,
    fitSpec,
    onFitSpecChange: noop,
    fitReport: fitA,
    fitValidity: { valid: true, stale: false, boardDigest: diffReady.revABoardDigest, specKey: 'k' },
    onRerunFitCheck: noop,
    revisionCandidate: {
      fileName: 'ref-board-v2.step',
      revisionLabel: '2.0',
      candidateDoc: candB,
      candidateManifest: null,
    },
    revisionDiff: diffReady,
    onLoadRevisionFile: noop,
    onClearRevision: noop,
    onApplyRevision: noop,
    onNotice: noop,
  }));

  assert.match(previewHtml, /data-testid="pcb-revision-section"/);
  assert.match(previewHtml, /DIFF READY/);
  assert.match(previewHtml, /MH4 · MOVED HOLE/);
  assert.match(previewHtml, /J1 · CONNECTOR · MOVED/);
  assert.match(previewHtml, /U1 · COMPONENT · HEIGHT/);
  assert.match(previewHtml, /Unchanged:.*MH1.*MH2.*MH3/);
  assert.match(previewHtml, /data-testid="pcb-rev-apply"/);
  assert.doesNotMatch(previewHtml, /data-testid="pcb-rev-apply"[^>]*disabled/);
  assert.match(previewHtml, /data-testid="pcb-fit-status"[^>]*>ALIGNMENT AND CLEARANCE PASS</);

  // Ambiguous shifted origin MUST disable Replace board and show blocker alert
  const shiftedDoc = loadStepCandidate(REV_FIXTURE_DIR, 'ref-board-v2-origin-shifted.step', '2.0-shifted');
  const diffShifted = comparePcbRevisions({
    currentDoc: docA,
    currentEvaluated: evalA,
    candidateDoc: shiftedDoc,
    manifest: manifestA,
    fitSpec,
  });
  assert.equal(diffShifted.blocked, true);

  const shiftedHtml = renderToStaticMarkup(createElement(StepAssemblyCheckPanel, {
    doc: docA,
    rootBodies: evalA.rootBodies,
    instanceBodies,
    manifest: manifestA,
    onManifestChange: noop,
    fitSpec,
    onFitSpecChange: noop,
    revisionCandidate: {
      fileName: 'ref-board-v2-origin-shifted.step',
      revisionLabel: '2.0-shifted',
      candidateDoc: shiftedDoc,
      candidateManifest: null,
    },
    revisionDiff: diffShifted,
    onLoadRevisionFile: noop,
    onClearRevision: noop,
    onConfirmRevisionOriginOffset: noop,
    onApplyRevision: noop,
    onNotice: noop,
  }));

  assert.match(shiftedHtml, /AMBIGUOUS · 차단됨/);
  assert.match(shiftedHtml, /data-testid="pcb-rev-ambiguity-alert"/);
  assert.match(shiftedHtml, /board_origin_mismatch/);
  assert.match(shiftedHtml, /data-testid="pcb-rev-confirm-origin-offset"/);
  assert.match(shiftedHtml, /data-testid="pcb-rev-apply"[^>]*disabled/);

  // Ambiguous duplicate + unresolved IDs render explicit component identity inputs
  const ambIdDoc = loadStepCandidate(REV_FIXTURE_DIR, 'ref-board-v2-ambiguous-id.step', '2.0-ambig');
  const diffAmbId = comparePcbRevisions({
    currentDoc: docA,
    currentEvaluated: evalA,
    candidateDoc: ambIdDoc,
    manifest: manifestA,
    fitSpec,
  });
  const ambIdHtml = renderToStaticMarkup(createElement(StepAssemblyCheckPanel, {
    doc: docA,
    rootBodies: evalA.rootBodies,
    instanceBodies,
    manifest: manifestA,
    onManifestChange: noop,
    revisionCandidate: {
      fileName: 'ref-board-v2-ambiguous-id.step',
      revisionLabel: '2.0-ambig',
      candidateDoc: ambIdDoc,
      candidateManifest: null,
    },
    revisionDiff: diffAmbId,
    onLoadRevisionFile: noop,
    onClearRevision: noop,
    onSetRevisionComponentIdentity: noop,
    onApplyRevision: noop,
    onNotice: noop,
  }));
  assert.match(ambIdHtml, /component_identity_duplicate/);
  assert.match(ambIdHtml, /component_identity_unresolved/);
  assert.match(ambIdHtml, /data-testid="pcb-rev-map-input-component_identity_duplicate-0"/);
  assert.match(ambIdHtml, /data-testid="pcb-rev-apply"[^>]*disabled/);

  // Replace board -> stale safety MUST suppress ALIGNMENT AND CLEARANCE PASS even if a buggy caller passes stale fitA
  const ledger0 = recordPcbFitInspection(createPcbFitInspectionLedger(), docA, fitSpec, fitA, {
    manifest: manifestA,
    targetInstanceId: 'pcb_asm',
    revisionLabel: '1.0',
  });
  const replaced = applyPcbRevisionReplacement({
    currentDoc: docA,
    currentEvaluated: evalA,
    candidateDoc: candB,
    manifest: manifestA,
    fitSpec,
    candidateRevision: '2.0',
  });
  const evalB = evaluateStepAssemblyBodies(replaced.doc);
  const instanceBodiesB = new Map<string, { readonly bodies: typeof evalB.rootBodies }>();
  for (const [id, bodies] of evalB.instanceBodies) instanceBodiesB.set(id, { bodies });

  const staleValidity = resolvePcbFitValidity(ledger0, replaced.doc, fitSpec, {
    manifest: manifestA,
    targetInstanceId: 'pcb_asm',
    currentRevision: '2.0',
  });
  assert.equal(staleValidity.stale, true);

  const staleHtml = renderToStaticMarkup(createElement(StepAssemblyCheckPanel, {
    doc: replaced.doc,
    rootBodies: evalB.rootBodies,
    instanceBodies: instanceBodiesB,
    manifest: manifestA,
    onManifestChange: noop,
    fitSpec,
    onFitSpecChange: noop,
    fitReport: fitA, // deliberately pass stale report to verify panel suppresses it
    fitValidity: staleValidity,
    onRerunFitCheck: noop,
    onNotice: noop,
  }));
  assert.match(staleHtml, /data-testid="pcb-fit-status"[^>]*>STALE · 미재검사</);
  assert.match(staleHtml, /data-testid="pcb-fit-stale-banner"/);
  assert.match(staleHtml, /data-testid="pcb-fit-rerun"/);
  assert.doesNotMatch(staleHtml, /data-testid="pcb-fit-status"[^>]*>ALIGNMENT AND CLEARANCE PASS</);
  assert.doesNotMatch(staleHtml, /data-testid="pcb-fit-hole-MH1"/);
});

test('Stage 3 3D diff overlay builders visualize moved/height items only when unblocked and suppress blocked diffs', async () => {
  const docA = await loadDoc(FIT_FIXTURE_DIR, 'enclosure-ref-v1.bcad');
  const manifestA = parsePcbStepManifest(readFileSync(join(KICAD_FIXTURE_DIR, 'ref-board-v1.manifest.json'), 'utf8'));
  const fitSpec = parsePcbEnclosureFitSpec(readFileSync(join(FIT_FIXTURE_DIR, 'enclosure-fit-nominal.fit.json'), 'utf8'));
  const evalA = evaluateStepAssemblyBodies(docA);

  const candB = loadStepCandidate(REV_FIXTURE_DIR, 'ref-board-v2.step', '2.0');
  const diffReady = comparePcbRevisions({
    currentDoc: docA,
    currentEvaluated: evalA,
    candidateDoc: candB,
    manifest: manifestA,
    fitSpec,
  });

  const drawings = buildPcbRevisionDiffOverlayDrawings(diffReady);
  const labels = buildPcbRevisionDiffOverlayLabels(diffReady);

  assert.ok(drawings.some(d => d.name === 'revdiff:hole:MH4:next'));
  assert.ok(drawings.some(d => d.name === 'revdiff:comp:J1:next'));
  assert.ok(drawings.some(d => d.name === 'revdiff:comp:U1:next'));
  assert.equal(drawings.some(d => d.name.includes(':K1:')), false, 'Unchanged K1 must not emit diff overlay');
  assert.equal(drawings.some(d => d.name.includes(':MH1:')), false, 'Unchanged MH1 must not emit diff overlay');
  assert.ok(labels.some(l => l.text.includes('MH4')));
  assert.ok(labels.some(l => l.text.includes('J1')));
  assert.ok(labels.some(l => l.text.includes('U1') && l.text.includes('+4')));

  // Blocked diff emits zero overlays
  const shiftedDoc = loadStepCandidate(REV_FIXTURE_DIR, 'ref-board-v2-origin-shifted.step', '2.0-shifted');
  const diffBlocked = comparePcbRevisions({
    currentDoc: docA,
    currentEvaluated: evalA,
    candidateDoc: shiftedDoc,
    manifest: manifestA,
    fitSpec,
  });
  assert.deepEqual(buildPcbRevisionDiffOverlayDrawings(diffBlocked), []);
  assert.deepEqual(buildPcbRevisionDiffOverlayLabels(diffBlocked), []);
  assert.deepEqual(buildPcbEnclosureFitOverlayDrawings(null), []);
  assert.deepEqual(buildPcbEnclosureFitOverlayLabels(null), []);
});
