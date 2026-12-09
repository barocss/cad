import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { rectanglePart, withNode, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc } from '@barocss/cad-model/engine/evaluate';
import {
  applyDiagnosticSafeRepairToNode,
  buildDiagnosticAiHandoff,
  isKernelDiagnostic,
  resolveFeatureDiagnostic,
  diagnosticMetricLabels,
  selectionFromDiagnostic,
  type KernelDiagnostic,
} from '../src/app/featureDiagnostic';
import type { FeatureFailure } from '../src/app/failedFeature';
import {
  computeCalloutPosition,
  ErrorDiagnosticCallout,
  ErrorDiagnosticSvgOverlay,
} from '../src/viewport/ErrorDiagnosticOverlay';
import { FeatureFailureNotice } from '../src/ui/FeatureFailureNotice';
import { contextMenuCommands } from '../src/ui/ContextMenu';

test('consumes native #907 KernelDiagnostic for Shell wall collapse, locates 3D face, and repairs deterministically', () => {
  const plate = rectanglePart(20, 12, 8);
  const ev = evaluateDoc(plate, 1);
  assert.ok(ev.ok);

  const native: KernelDiagnostic = {
    diagnosticCode: 'SHELL_WALL_COLLAPSE',
    entityIds: ['n1.side0'],
    measured: 6.5,
    limit: 2.8,
    unit: 'mm',
    recoveryHint: 'Reduce wall thickness below 2.8 mm to keep a valid inner cavity.',
  };
  assert.equal(isKernelDiagnostic(native), true);

  const error = {
    title: 'Shell wall collapses the cavity',
    hint: 'Enter a smaller wall thickness.',
    detail: '[SHELL_WALL_COLLAPSE] Shell 6.5 mm collapses cavity at n1.side0',
    code: 'SHELL_WALL_COLLAPSE',
    failedFeature: 'Shell (n2)',
    diagnostic: native,
  } as FeatureFailure;

  const resolved = resolveFeatureDiagnostic({
    error,
    bodies: ev.bodies,
    doc: plate,
    commandId: 'shell',
    values: { t: 6.5 },
  });

  assert.equal(resolved.family, 'shell');
  assert.equal(resolved.diagnostic.diagnosticCode, 'SHELL_WALL_COLLAPSE');
  assert.equal(resolved.entities.length, 1);
  assert.equal(resolved.entities[0].id, 'n1.side0');
  assert.equal(resolved.entities[0].kind, 'face');
  assert.ok(resolved.entities[0].faceRef, 'resolved exact faceRef on body');
  assert.ok((resolved.entities[0].segments?.length ?? 0) > 0, 'resolved face boundary edge segments for 3D highlight');
  assert.ok(resolved.anchorPoint, 'computed 3D anchor point from offending face centroid');
  assert.match(resolved.summary, /Shell 6\.5 mm.*n1\.side0.*safe max: 2\.8 mm/);

  assert.ok(resolved.safeRepair);
  assert.equal(resolved.safeRepair.fieldKey, 't');
  assert.equal(resolved.safeRepair.value, 2.8);
  assert.equal(resolved.safeRepair.label, 'Apply safe value (2.8 mm)');
  assert.equal(resolved.safeRepair.source, 'kernel-diagnostic');

  // Verify applying the deterministic safe-limit repair to a failing Shell node yields a valid evaluated B-Rep solid.
  const failingDoc: StudioDoc = withNode(plate, { kind: 'shell', parent: { node: 1, side: 'solid' }, open: ['n1.top'], thickness: 6.5 });
  const failingEval = evaluateDoc(failingDoc, 2);
  assert.equal(failingEval.ok, false, '6.5 mm shell on 12 mm wide plate collapses cavity');

  const repairedNode = applyDiagnosticSafeRepairToNode(failingDoc.nodes[2], resolved.safeRepair);
  assert.ok(repairedNode && repairedNode.kind === 'shell');
  assert.equal(repairedNode.thickness, 2.8);
  const repairedDoc: StudioDoc = { ...failingDoc, nodes: [...failingDoc.nodes.slice(0, 2), repairedNode] };
  const repairedEval = evaluateDoc(repairedDoc, 3);
  assert.equal(repairedEval.ok, true, 'repaired 2.8 mm shell evaluates to a valid solid');
});

test('covers top refusal families: Fillet radius overflow, Draft angle limit, Sew 3D gap location, and Frame butt-joint', () => {
  const plate = rectanglePart(20, 12, 8);
  const ev = evaluateDoc(plate, 1);
  assert.ok(ev.ok);

  // 1. Fillet radius overflow -> resolves edge segment & safe max radius
  const filletRes = resolveFeatureDiagnostic({
    error: {
      title: 'Fillet radius exceeds adjacent face',
      hint: 'Use a smaller fillet radius.',
      detail: '[RADIUS_EXCEEDS_FACE] edge n1.side0|n1.top: 6 mm exceeds max 3.5 mm',
      code: 'RADIUS_EXCEEDS_FACE',
    },
    bodies: ev.bodies,
    commandId: 'fillet',
    values: { r: 6 },
  });
  assert.equal(filletRes.family, 'fillet');
  assert.equal(filletRes.entities[0]?.kind, 'edge');
  assert.ok(filletRes.entities[0]?.edgeRef);
  assert.equal(filletRes.safeRepair?.fieldKey, 'r');
  assert.equal(filletRes.safeRepair?.value, 3.5);

  const failingFillet = withNode(plate, { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: ['n1.side0|n1.top'], radius: 6 });
  const patchedFillet = applyDiagnosticSafeRepairToNode(failingFillet.nodes[2], filletRes.safeRepair!);
  assert.ok(patchedFillet && patchedFillet.kind === 'fillet' && patchedFillet.radius === 3.5);
  assert.equal(evaluateDoc({ ...failingFillet, nodes: [...failingFillet.nodes.slice(0, 2), patchedFillet] }, 4).ok, true);

  // 2. Draft angle crossing -> safe degree repair
  const draftRes = resolveFeatureDiagnostic({
    error: {
      title: 'Draft needs a nonzero angle below 45°',
      hint: 'Enter an angle below 45°.',
      detail: '[DRAFT_ANGLE] angle 48 deg exceeds limit on n1.side1',
      code: 'DRAFT_ANGLE',
    },
    bodies: ev.bodies,
    commandId: 'draft',
    values: { deg: 48 },
  });
  assert.equal(draftRes.family, 'draft');
  assert.equal(draftRes.safeRepair?.fieldKey, 'deg');
  assert.equal(draftRes.safeRepair?.unit, 'deg');
  assert.ok(draftRes.safeRepair && draftRes.safeRepair.value < 45 && draftRes.safeRepair.value > 0);

  // 3. Sew open gap -> parses exact 3D gap coordinate and anchors callout there (structural AI handoff)
  const sewRes = resolveFeatureDiagnostic({
    error: {
      title: 'Sew left an open gap',
      hint: 'Close the gap or increase sew tolerance.',
      detail: '[SEW_OPEN_GAP] Sew gap of 0.42 mm between faces at (10.5, 6.0, 8.0)',
      code: 'SEW_OPEN_GAP',
    },
    bodies: ev.bodies,
    commandId: 'sew',
  });
  assert.equal(sewRes.family, 'sew');
  assert.deepEqual(sewRes.anchorPoint, [10.5, 6.0, 8.0]);
  assert.equal(sewRes.diagnostic.measured, 0.42);
  assert.match(sewRes.summary, /Sew 0\.42 mm gap at \(10\.5, 6, 8\) mm/);

  // 4. Frame butt-joint / weld bead refusal -> structured diagnostic for AI handoff
  const frameRes = resolveFeatureDiagnostic({
    error: {
      title: 'The bead’s seam is not flat',
      hint: 'A coped or envelope-trimmed end meets its member along a curve.',
      detail: '[BEAD_SEAM_NOT_PLANAR] butt-joint seam on b1 is non-planar',
      code: 'BEAD_SEAM_NOT_PLANAR',
    },
    bodies: ev.bodies,
    commandId: 'frame',
  });
  assert.equal(frameRes.family, 'frame');
  assert.equal(frameRes.diagnostic.diagnosticCode, 'BEAD_SEAM_NOT_PLANAR');
  assert.equal(frameRes.entities[0]?.id, 'b1');
});

test('builds structured AI Chat handoff payload with KernelDiagnostic JSON, offending selection, and viewport snapshot', () => {
  const plate = rectanglePart(20, 12, 8);
  const ev = evaluateDoc(plate, 1);
  assert.ok(ev.ok);

  const resolved = resolveFeatureDiagnostic({
    error: {
      title: 'Shell wall collapses the cavity',
      hint: 'Reduce thickness.',
      detail: '[SHELL_WALL_COLLAPSE] Shell 5 mm collapses at n1.side0',
      code: 'SHELL_WALL_COLLAPSE',
      failedFeature: 'Shell (n2)',
      diagnostic: {
        diagnosticCode: 'SHELL_WALL_COLLAPSE',
        entityIds: ['n1.side0'],
        measured: 5,
        limit: 2.8,
        unit: 'mm',
      },
    } as FeatureFailure,
    bodies: ev.bodies,
    commandId: 'shell',
    values: { t: 5 },
  });

  const sel = selectionFromDiagnostic(resolved);
  assert.ok(sel && sel.faces.length === 1);

  const outbox = buildDiagnosticAiHandoff(resolved);
  assert.equal(outbox.includeViewport, true);
  assert.deepEqual(outbox.chips, [{ kind: 'face', name: 'n1.side0' }]);
  assert.match(outbox.text, /\[KernelDiagnostic\]/);
  const jsonPart = outbox.text.split('[KernelDiagnostic]\n')[1];
  const parsed = JSON.parse(jsonPart);
  assert.equal(parsed.diagnosticCode, 'SHELL_WALL_COLLAPSE');
  assert.deepEqual(parsed.entityIds, ['n1.side0']);
  assert.equal(parsed.measured, 5);
  assert.equal(parsed.limit, 2.8);
});

test('ErrorDiagnosticSvgOverlay, ErrorDiagnosticCallout, and FeatureFailureNotice render structured diagnostics and 1-click repair controls', () => {
  const plate = rectanglePart(20, 12, 8);
  const ev = evaluateDoc(plate, 1);
  assert.ok(ev.ok);

  const resolved = resolveFeatureDiagnostic({
    error: {
      title: 'Shell wall collapses the cavity',
      hint: 'Reduce wall thickness.',
      detail: '[SHELL_WALL_COLLAPSE] Shell 4.0 mm leaves 0 mm cavity at n1.side0',
      code: 'SHELL_WALL_COLLAPSE',
      failedFeature: 'Shell (n2)',
      diagnostic: {
        diagnosticCode: 'SHELL_WALL_COLLAPSE',
        entityIds: ['n1.side0'],
        measured: 4,
        limit: 2.8,
        unit: 'mm',
      },
    } as FeatureFailure,
    bodies: ev.bodies,
    commandId: 'shell',
    values: { t: 4 },
  });

  const pos = computeCalloutPosition([120, 140], 1000, 700);
  assert.ok(pos.left >= 16 && pos.left <= 1000 - 310 - 16);
  assert.ok(pos.top >= 56 && pos.top <= 700 - 148 - 16);

  const svgMarkup = renderToStaticMarkup(
    createElement(
      'svg',
      null,
      createElement(ErrorDiagnosticSvgOverlay, {
        resolved,
        projectSegment: (a, b) => [[a[0] * 10 + 100, a[1] * 10 + 100], [b[0] * 10 + 100, b[1] * 10 + 100]],
        projectPoint: p => [p[0] * 10 + 100, p[1] * 10 + 100],
        calloutAnchor: pos.leaderTarget,
      }),
    ),
  );
  assert.match(svgMarkup, /data-error-diagnostic-code="SHELL_WALL_COLLAPSE"/);
  assert.match(svgMarkup, /data-error-entity="n1\.side0"/);
  assert.match(svgMarkup, /error-diag-beacon-pulse/);
  assert.match(svgMarkup, /error-diag-edge-stroke/);

  const calloutMarkup = renderToStaticMarkup(
    createElement(ErrorDiagnosticCallout, {
      resolved,
      position: { left: pos.left, top: pos.top },
      onApplySafeRepair: () => {},
      onAskAi: () => {},
      onDismiss: () => {},
    }),
  );
  assert.match(calloutMarkup, /SHELL_WALL_COLLAPSE/);
  assert.match(calloutMarkup, /Apply safe value \(2\.8 mm\)/);
  assert.match(calloutMarkup, /Ask AI to fix/);
  assert.match(calloutMarkup, /n1\.side0/);
  assert.match(calloutMarkup, /Kernel detail/);

  const noticeMarkup = renderToStaticMarkup(
    createElement(FeatureFailureNotice, {
      error: resolved.failure,
      diagnostic: resolved,
      onApplySafeRepair: () => {},
      onAskAi: () => {},
    }),
  );
  assert.match(noticeMarkup, /data-diagnostic-code="SHELL_WALL_COLLAPSE"/);
  assert.match(noticeMarkup, /Apply safe value \(2\.8 mm\)/);
  assert.match(noticeMarkup, /Ask AI to fix/);
  assert.match(noticeMarkup, /Kernel detail/);
});

test('an indeterminate Sew boundary is not presented as a proven safe repair', () => {
  const diagnostic: KernelDiagnostic = {
    diagnosticCode: 'SEW_INDETERMINATE_CORNER',
    measured: 5 / 1024,
    limit: 5 / 1024,
    location: [10, 0, 10],
    unit: 'mm',
  };
  const error = {
    title: 'Sew cannot resolve a corner at this tolerance',
    code: 'GEOMETRY',
    hint: 'Check the source edges.',
    detail: 'the natural-line corner gap is numerically indeterminate at the sew tolerance',
    diagnostic,
  } as FeatureFailure;
  const resolved = resolveFeatureDiagnostic({ error, bodies: [], commandId: 'sew', values: { tolerance: 5 / 1024 } });
  assert.equal(resolved.safeRepair, null, 'the requested weld limit is not a computed safe value');
  assert.equal(resolved.summary, error.title);
  const panel = renderToStaticMarkup(createElement(FeatureFailureNotice, { error, diagnostic: resolved, onApplySafeRepair() {} }));
  const callout = renderToStaticMarkup(createElement(ErrorDiagnosticCallout, { resolved, onApplySafeRepair() {} }));
  for (const html of [panel, callout]) {
    assert.match(html, /Estimated gap:/);
    assert.match(html, /Weld tolerance:/);
    assert.doesNotMatch(html, /Safe max:|apply-safe-limit/);
  }
});

test('Sew unmatched topology uses count labels, not gap dimensions or a tolerance repair', () => {
  const error = { title: 'Sew left unmatched edges', hint: 'Repair the shell',
    code: 'SEW_UNMATCHED_EDGES', detail: '8 unmatched edges',
    diagnostic: { diagnosticCode: 'SEW_UNMATCHED_EDGES', measured: 8, limit: 0, unit: 'count' as const, entityIds: ['surface:2'] } };
  const resolved = resolveFeatureDiagnostic({ error, bodies: [], commandId: 'sew', values: { tolerance: 0 } });
  assert.equal(resolved.summary, 'Sew: 8 unmatched edges');
  assert.equal(resolved.safeRepair, null);
  const labels = { measured: 'Unmatched edges', limit: 'Required unmatched edges' };
  assert.deepEqual(diagnosticMetricLabels(resolved.diagnostic, 'Requested'), labels);
  assert.deepEqual(diagnosticMetricLabels(resolved.diagnostic, 'Measured'), labels);
  assert.equal(diagnosticMetricLabels({ diagnosticCode: 'SEW_OPEN_GAP', unit: 'mm' }, 'Requested').measured, 'Requested');
  assert.equal(diagnosticMetricLabels({ diagnosticCode: 'SEW_INDETERMINATE_CORNER', unit: 'mm' }, 'Measured').measured, 'Estimated gap');
});

test('Split and Draft errors mentioning "shell" never misclassify as Shell or emit bogus mm safe-repair CTAs', () => {
  const plate = rectanglePart(20, 12, 8);
  const ev = evaluateDoc(plate, 1);
  assert.ok(ev.ok);

  // Split error whose prose mentions "shell" must stay generic with no Shell safeRepair
  const splitRes = resolveFeatureDiagnostic({
    error: {
      title: 'The bodies only touch along an edge or a point',
      hint: 'Check that the target is a closed shell.',
      detail: '[BOOLEAN_DEGENERATE] open shell touches plane along an edge',
      code: 'BOOLEAN_DEGENERATE',
    },
    bodies: ev.bodies,
    commandId: 'split',
    values: { axis: 'x', at: 10, outputSide: 'both' },
  });
  assert.equal(splitRes.family, 'generic');
  assert.equal(splitRes.safeRepair, null);

  // Draft error whose prose mentions "shell" must stay family='draft' and never emit a 'mm' safeRepair
  const draftRes = resolveFeatureDiagnostic({
    error: {
      title: 'The bodies only touch along an edge or a point',
      hint: 'Open shell cannot be drafted.',
      detail: 'target shell is open',
      code: 'BOOLEAN_DEGENERATE',
    },
    bodies: ev.bodies,
    commandId: 'draft',
    values: { deg: 5, pull: 'z', neutralMode: 'auto' },
  });
  assert.equal(draftRes.family, 'draft');
  assert.ok(!draftRes.safeRepair || draftRes.safeRepair.unit === 'deg', 'Draft must never propose a mm repair');

  // Open surface sheet body must never receive a geometry-bound safeRepair
  const sheetBody = { ...ev.bodies[0], topology: { kind: 'sheet' as const, openShells: 1, boundaryEdges: 4 } };
  const sheetDraftRes = resolveFeatureDiagnostic({
    error: {
      title: 'The kernel could not build this',
      hint: 'Check the geometry.',
      detail: 'open shell',
      code: 'GEOMETRY',
    },
    bodies: [sheetBody],
    commandId: 'draft',
    values: { deg: 5, pull: 'z', neutralMode: 'auto' },
  });
  assert.equal(sheetDraftRes.safeRepair, null);

  // #2124 Draft CAPABILITY refusal (pull axis perpendicular to face) must NOT invent a safe angle like 2.5°
  const draftCapRes = resolveFeatureDiagnostic({
    error: {
      title: 'The pull must run along the selected face',
      hint: 'Choose a pull axis parallel to the selected face.',
      detail: 'face n1.top is not parallel to pull axis',
      code: 'CAPABILITY',
    },
    bodies: ev.bodies,
    commandId: 'draft',
    values: { deg: 5, pull: 'x', neutralMode: 'auto' },
  });
  assert.equal(draftCapRes.family, 'draft');
  assert.equal(draftCapRes.safeRepair, null);
  assert.equal(draftCapRes.diagnostic.limit, undefined);
  assert.doesNotMatch(draftCapRes.summary, /safe angle/i);
});

test('#2124 right-click ContextMenu excludes standalone create generators on face selection while keeping contextual commands', () => {
  const plate = rectanglePart(64, 32, 8);
  const ev = evaluateDoc(plate, 1);
  assert.ok(ev.ok);
  const topIdx = ev.bodies[0].mesh.faces.findIndex(f => f.normal[2] > 0.9);
  assert.ok(topIdx >= 0);

  const ids = contextMenuCommands({
    doc: plate,
    bodies: ev.bodies,
    selection: { faces: [{ body: 0, face: topIdx }], edges: [], bodies: [] },
  }).map(c => c.id);

  // Contextual face commands remain at the top
  for (const expected of ['sketch', 'extrude', 'hole', 'shell', 'offset-face', 'draft']) {
    assert.ok(ids.includes(expected), `expected contextual face command "${expected}" in ContextMenu`);
  }
  // Unrelated standalone generators are excluded
  for (const unwanted of ['worm-pair', 'spring', 'cam', 'frame', 'sheet-profile', 'gear-mesh', 'gear-rack', 'sphere']) {
    assert.ok(!ids.includes(unwanted), `did not expect standalone generator "${unwanted}" in face ContextMenu`);
  }
});
