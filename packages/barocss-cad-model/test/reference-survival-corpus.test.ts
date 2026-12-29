import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  compareReferenceSurvivalBaselines,
  DEFAULT_REFERENCE_SURVIVAL_CORPUS,
  formatReferenceSurvivalReport,
  measureReferenceSurvivalCorpus,
  REFERENCE_SURVIVAL_BASELINE_V1,
  REFERENCE_SURVIVAL_SCHEMA,
  type ReferenceSurvivalBaseline,
  type ReferenceSurvivalCaseSpec,
  type ReferenceSurvivalCorpusReport,
} from '../src/api';
import { addMate, addPart } from '../src/assembly/edit';
import { tablesFor } from '../src/assembly/faces';
import { rematchAssemblyMatesV2 } from '../src/assembly/tnpMateRematch';
import { rectanglePart, withNode } from '../src/doc/graph';
import { evaluateDoc } from '../src/engine/evaluate';
import { captureSignatures, verifyReferences } from '../src/engine/references';

describe('History-edit reference survival corpus & regression harness (#4825)', () => {
  it('measures the full 13-case live B-Rep corpus deterministically across all edit ops & ref kinds', async () => {
    const report = await measureReferenceSurvivalCorpus(DEFAULT_REFERENCE_SURVIVAL_CORPUS);
    const repeat = await measureReferenceSurvivalCorpus(DEFAULT_REFERENCE_SURVIVAL_CORPUS);

    assert.equal(report.schema, REFERENCE_SURVIVAL_SCHEMA);
    assert.equal(report.caseCount, 13);
    assert.equal(report.caseCount, DEFAULT_REFERENCE_SURVIVAL_CORPUS.length);
    assert.equal(report.totalReferences, 29);
    assert.equal(report.survived + report.rematched + report.broken, report.totalReferences);
    assert.equal(report.sigBypassCount, 0, 'expected 0 sig_bypass defects on the live corpus');

    // Verify single-sided mate delete vs simultaneous dual-end deadlock classification
    const singleDeleteRepro = report.repros.find((r) => r.caseId === 'feature-delete-hole-breaks-concentric-mate');
    assert.ok(singleDeleteRepro, 'expected single-sided mate delete repro');
    assert.deepEqual(singleDeleteRepro.failureModes, ['face_consumed']);
    assert.equal(singleDeleteRepro.brokenCount, 1);
    assert.equal(singleDeleteRepro.survivedCount, 1);

    const dualDeleteRepro = report.repros.find((r) => r.caseId === 'assembly-both-sides-broken-mate-deadlock');
    assert.ok(dualDeleteRepro, 'expected both-sides-broken mate deadlock repro');
    assert.deepEqual(dualDeleteRepro.failureModes, ['both_sides_broken']);
    assert.equal(dualDeleteRepro.brokenCount, 2);

    // Deterministic output across consecutive runs
    assert.deepEqual(report, repeat);

    // Every edit op and every reference kind must be exercised
    for (const kind of ['mate', 'dimension', 'drawing', 'feature'] as const) {
      assert.ok(report.byKind[kind].total > 0, `expected > 0 refs for kind "${kind}"`);
    }
    for (const op of [
      'dimension_resize',
      'feature_add',
      'feature_delete',
      'feature_suppress',
      'feature_reorder',
      'sketch_topology_edit',
    ] as const) {
      assert.ok(report.byEditOp[op].total > 0, `expected > 0 refs for editOp "${op}"`);
    }

    // Failure-mode taxonomy and minimal repros must capture destructive breaks cleanly
    const modes = new Set(report.failureModes.map((fm) => fm.failureMode));
    assert.ok(modes.has('both_sides_broken'), `expected both_sides_broken in ${[...modes].join(', ')}`);
    assert.ok(modes.has('face_consumed'), `expected face_consumed in ${[...modes].join(', ')}`);
    assert.ok(!modes.has('sig_bypass'), 'sig_bypass must be 0');
    assert.ok(report.repros.length >= 3, `expected >= 3 minimal repros, got ${report.repros.length}`);

    // Non-destructive history edits must achieve 100% survival (survived + rematched)
    for (const op of ['dimension_resize', 'feature_add', 'feature_reorder', 'sketch_topology_edit'] as const) {
      assert.equal(
        report.byEditOp[op].broken,
        0,
        `expected 0 broken refs for ${op}, got ${JSON.stringify(report.measurements.filter((m) => m.editOp === op && m.outcome === 'broken'))}`,
      );
    }

    // Baseline comparison must pass cleanly against REFERENCE_SURVIVAL_BASELINE_V1
    const cmp = compareReferenceSurvivalBaselines(REFERENCE_SURVIVAL_BASELINE_V1, report);
    assert.equal(cmp.regressed, false, `unexpected baseline regressions: ${cmp.regressions.join('; ')}`);

    // Human-readable summary formatting
    const summary = formatReferenceSurvivalReport(report);
    assert.match(summary, /Reference Survival Corpus/);
    assert.match(summary, /sigBypass=0/);
    assert.match(summary, /failure\[P0\/both_sides_broken\]/);
  });

  it('refreshes mate.a.sig on resize in rematchAssemblyMatesV2 so verifyReferences stays green (no sig_bypass)', async () => {
    const doc0 = rectanglePart(50, 40, 20);
    const cap = addPart(doc0, { name: 'Cap', doc: rectanglePart(30, 24, 10), position: [10, 8, 20] });
    const doc = addMate(cap.doc, {
      kind: 'coincident',
      a: { part: 'base', face: 'n1.top' },
      b: { part: cap.id, face: 'n1.bottom' },
    }).doc;

    const evBefore = evaluateDoc(doc, 1);
    assert.equal(evBefore.ok, true);
    const signedBefore = captureSignatures(doc, evBefore.bodies);
    assert.ok(signedBefore.mates?.[0]?.a.sig, 'before mate.a.sig should be captured');
    assert.equal(signedBefore.mates[0].a.sig.p[2], 20);

    // Resize base extrude height 20 -> 35
    const edited = {
      ...signedBefore,
      nodes: signedBefore.nodes.map((n, i) => (i === 1 && n.kind === 'extrude' ? { ...n, height: 35 } : n)),
    };
    const rematched = rematchAssemblyMatesV2(signedBefore, edited);
    assert.equal(rematched.brokenCount, 0);
    assert.equal(rematched.doc.mates?.[0]?.a.sig?.p[2], 35, 'rematchAssemblyMatesV2 must refresh stored mate sig to z=35');

    // Subsequent open/verify must succeed cleanly without false mismatch
    const evAfter = evaluateDoc(rematched.doc, 1);
    assert.equal(evAfter.ok, true);
    const verify = await verifyReferences(rematched.doc, evAfter.bodies, async (d) => evaluateDoc(d, 1));
    assert.equal(verify.problems.length, 0, `expected 0 verify problems, got ${JSON.stringify(verify.problems)}`);
  });

  it('flags bothSidesBroken=true when both endpoints of an assembly mate break simultaneously', () => {
    let doc = rectanglePart(50, 40, 12);
    doc = withNode(doc, {
      kind: 'hole',
      parent: { node: 1, side: 'solid' },
      center: [25, 20],
      radius: 5,
      to: 'through',
    });
    const baseFaces = tablesFor(doc)('base') ?? {};
    const boreFace = Object.entries(baseFaces).find(([, f]) => f.kind === 'cylinder' && !f.outer)?.[0];
    assert.ok(boreFace);

    let pegPart = rectanglePart(30, 30, 8);
    pegPart = withNode(pegPart, {
      kind: 'sketch',
      profile: 'circle',
      center: [15, 15],
      radius: 5,
      plane: { origin: [0, 0, 8], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    });
    pegPart = withNode(pegPart, { kind: 'extrude', sketch: 2, height: 14 });
    pegPart = withNode(pegPart, {
      kind: 'union',
      left: { node: 1, side: 'solid' },
      right: { node: 3, side: 'solid' },
    });
    const added = addPart(doc, { name: 'PegBlock', doc: pegPart, position: [10, 5, 12] });
    const pegFaces = tablesFor(added.doc)(added.id) ?? {};
    const pegCyl = Object.entries(pegFaces).find(([, f]) => f.kind === 'cylinder' && f.outer)?.[0];
    assert.ok(pegCyl);

    const before = addMate(added.doc, {
      kind: 'concentric',
      a: { part: 'base', face: boreFace },
      b: { part: added.id, face: pegCyl },
    }).doc;
    const after = {
      ...before,
      nodes: before.nodes.slice(0, 2),
      instances: (before.instances ?? []).map((inst) => ({
        ...inst,
        doc: { ...inst.doc, nodes: inst.doc.nodes.slice(0, 2) },
      })),
    };

    const res = rematchAssemblyMatesV2(before, after);
    assert.equal(res.brokenCount, 2);
    assert.equal(res.brokenDiagnostics.length, 2);
    for (const diag of res.brokenDiagnostics) {
      assert.equal(diag.bothSidesBroken, true);
      assert.match(diag.reason, /Both mate ends/);
    }
  });

  it('captures signatures on drawing edgeConditions without mutating the source document', () => {
    const base = rectanglePart(40, 30, 12);
    const ev = evaluateDoc(base, 1);
    assert.equal(ev.ok, true);
    const topEdge = ev.bodies[0].mesh.edges.find(
      (e) => e.straight && Math.abs(e.a[2] - 12) < 1e-3 && Math.abs(e.b[2] - 12) < 1e-3,
    )?.names[0];
    assert.ok(topEdge);

    // Document where edgeConditions is the ONLY unsigned reference (repro for unsigned() bypass)
    const docWithEdgeCond = {
      ...base,
      drawing: {
        sheet: 'A4' as const,
        projection: 'third' as const,
        hidden: true,
        dimensions: [],
        edgeConditions: [
          {
            id: 'ec_only',
            view: 'top' as const,
            edge: { edge: topEdge, near: [20, 0, 12] as [number, number, number] },
            place: [20, 20] as [number, number],
            sign: '-' as const,
            direction: 'any' as const,
            lowerMm: 0.2,
            upperMm: 0.5,
          },
        ],
      },
    };

    const signed = captureSignatures(docWithEdgeCond, ev.bodies);
    assert.ok(signed.drawing?.edgeConditions?.[0]?.edge.sig, 'edgeCondition signature must be captured');
    // Original source doc must remain unmutated (verifies writable() clones edgeConditions)
    assert.equal(docWithEdgeCond.drawing.edgeConditions[0].edge.sig, undefined);
  });

  it('detects survival rate, sigBypass, missing case, and per-kind/per-op baseline regressions', async () => {
    const report = await measureReferenceSurvivalCorpus(DEFAULT_REFERENCE_SURVIVAL_CORPUS);

    const degraded: ReferenceSurvivalCorpusReport = {
      ...report,
      caseIds: report.caseIds.filter((id) => id !== DEFAULT_REFERENCE_SURVIVAL_CORPUS[0].id),
      survivalRate: 0.5,
      strictSurvivalRate: 0.4,
      sigBypassCount: 2,
      byKind: {
        ...report.byKind,
        mate: { ...report.byKind.mate, survivalRate: 0.2 },
      },
      byEditOp: {
        ...report.byEditOp,
        dimension_resize: { ...report.byEditOp.dimension_resize, survivalRate: 0.5 },
      },
      measurements: report.measurements.filter((m) => m.caseId !== DEFAULT_REFERENCE_SURVIVAL_CORPUS[0].id),
    };

    const cmp = compareReferenceSurvivalBaselines(REFERENCE_SURVIVAL_BASELINE_V1, degraded);
    assert.equal(cmp.regressed, true);
    assert.ok(cmp.regressions.some((r) => r.includes('Overall survivalRate')));
    assert.ok(cmp.regressions.some((r) => r.includes('Overall strictSurvivalRate')));
    assert.ok(cmp.regressions.some((r) => r.includes('sigBypassCount')));
    assert.ok(cmp.regressions.some((r) => r.includes('Missing baseline corpus case')));
    assert.ok(cmp.regressions.some((r) => r.includes('Kind "mate"')));
    assert.ok(cmp.regressions.some((r) => r.includes('EditOp "dimension_resize"')));
  });

  it('rejects NaN, non-finite, and out-of-range thresholds or report metrics instead of silently passing', async () => {
    const report = await measureReferenceSurvivalCorpus(DEFAULT_REFERENCE_SURVIVAL_CORPUS);

    assert.throws(
      () => compareReferenceSurvivalBaselines({ ...REFERENCE_SURVIVAL_BASELINE_V1, minSurvivalRate: Number.NaN }, report),
      /INVALID_SURVIVAL_RATE/,
    );
    assert.throws(
      () => compareReferenceSurvivalBaselines({ ...REFERENCE_SURVIVAL_BASELINE_V1, minStrictSurvivalRate: 1.5 }, report),
      /INVALID_SURVIVAL_RATE/,
    );
    assert.throws(
      () => compareReferenceSurvivalBaselines({ ...REFERENCE_SURVIVAL_BASELINE_V1, maxSigBypassCount: -1 }, report),
      /INVALID_SURVIVAL_COUNT/,
    );
    assert.throws(
      () => compareReferenceSurvivalBaselines({ ...REFERENCE_SURVIVAL_BASELINE_V1, maxSigBypassCount: Number.NaN }, report),
      /INVALID_SURVIVAL_COUNT/,
    );
    assert.throws(
      () => compareReferenceSurvivalBaselines(REFERENCE_SURVIVAL_BASELINE_V1, { ...report, survivalRate: Number.NaN }),
      /INVALID_SURVIVAL_RATE/,
    );
    assert.throws(
      () => compareReferenceSurvivalBaselines(
        { ...REFERENCE_SURVIVAL_BASELINE_V1, perKindMinSurvivalRate: { mate: Number.POSITIVE_INFINITY } },
        report,
      ),
      /INVALID_SURVIVAL_RATE/,
    );
  });

  it('rejects prototype-polluting or unknown kind and editOp keys in baseline maps', async () => {
    const report = await measureReferenceSurvivalCorpus(DEFAULT_REFERENCE_SURVIVAL_CORPUS);

    const protoKinds = JSON.parse('{"__proto__": 0.9, "constructor": 0.9}') as ReferenceSurvivalBaseline['perKindMinSurvivalRate'];
    assert.throws(
      () => compareReferenceSurvivalBaselines({ ...REFERENCE_SURVIVAL_BASELINE_V1, perKindMinSurvivalRate: protoKinds }, report),
      /INVALID_SURVIVAL_KIND/,
    );

    const bogusKinds = JSON.parse('{"bogus_kind": 0.9}') as ReferenceSurvivalBaseline['perKindMinSurvivalRate'];
    assert.throws(
      () => compareReferenceSurvivalBaselines({ ...REFERENCE_SURVIVAL_BASELINE_V1, perKindMinSurvivalRate: bogusKinds }, report),
      /INVALID_SURVIVAL_KIND/,
    );

    const protoOps = JSON.parse('{"__proto__": 0.9, "bogus_op": 0.9}') as ReferenceSurvivalBaseline['perEditOpMinSurvivalRate'];
    assert.throws(
      () => compareReferenceSurvivalBaselines({ ...REFERENCE_SURVIVAL_BASELINE_V1, perEditOpMinSurvivalRate: protoOps }, report),
      /INVALID_EDIT_OP/,
    );
  });

  it('rejects empty/duplicate corpus case IDs and recognizes executed zero-ref cases in baseline checks', async () => {
    const zeroRefCase: ReferenceSurvivalCaseSpec = {
      id: 'zero-ref-box',
      title: 'Plain box resize with zero downstream references',
      description: 'Verifies an executed case with zero references is recorded in caseIds and never flagged missing.',
      editOp: 'dimension_resize',
      domain: 'part',
      expectedKinds: [],
      buildBefore: () => rectanglePart(20, 20, 10),
      applyEdit: (before) => ({
        ...before,
        nodes: before.nodes.map((n, i) => (i === 1 && n.kind === 'extrude' ? { ...n, height: 18 } : n)),
      }),
    };

    await assert.rejects(
      () => measureReferenceSurvivalCorpus([{ ...zeroRefCase, id: '   ' }]),
      /INVALID_CORPUS_CASE/,
    );
    await assert.rejects(
      () => measureReferenceSurvivalCorpus([zeroRefCase, zeroRefCase]),
      /DUPLICATE_CORPUS_CASE/,
    );

    const report = await measureReferenceSurvivalCorpus([zeroRefCase]);
    assert.deepEqual(report.caseIds, ['zero-ref-box']);
    assert.equal(report.totalReferences, 0);

    const cmp = compareReferenceSurvivalBaselines(
      {
        schema: REFERENCE_SURVIVAL_SCHEMA,
        version: 1,
        minSurvivalRate: 1.0,
        minStrictSurvivalRate: 1.0,
        maxSigBypassCount: 0,
        expectedCaseIds: ['zero-ref-box'],
        perKindMinSurvivalRate: {},
        perEditOpMinSurvivalRate: { dimension_resize: 1.0 },
      },
      report,
    );
    assert.equal(cmp.regressed, false, `zero-ref executed case must not be flagged missing: ${cmp.regressions.join('; ')}`);
  });
});
