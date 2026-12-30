import test from 'node:test';
import assert from 'node:assert/strict';

import {
  brepFromPrismatic,
  prismaticFromProfile,
  booleanAnalytic,
  finishBrepEdges,
  checkBrep,
  brepMassProperties,
  filletEdgesResilient,
  healPostBooleanFilletChains,
  kernelDiagnosticOf,
  BrepError,
} from '../dist/index.js';

function makeBox(x0, y0, z0, x1, y1, z1, tag = 'box') {
  return brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'line', start: [x0, y0] },
        { kind: 'line', start: [x1, y0] },
        { kind: 'line', start: [x1, y1] },
        { kind: 'line', start: [x0, y1] },
      ],
      from: z0,
      height: z1 - z0,
      tag,
    }),
    { id: tag },
  );
}

function edgesMatching(body, predicate) {
  return body.edges
    .filter(e => e.name && predicate(e.name, e))
    .map(e => e.name);
}

function assertWatertightSolid(brep, label) {
  const chk = checkBrep(brep, { strict: true });
  assert.equal(chk.valid, true, `${label}: strict checkBrep failed: ${chk.issues.join('; ')}`);
  assert.equal(brep.bodies.length, 1, `${label}: expected single solid body`);
  const vol = brepMassProperties(brep, 1).volume;
  assert.ok(Number.isFinite(vol) && vol > 0, `${label}: expected positive finite volume, got ${vol}`);
  return vol;
}

function generatedFaceSourceEdges(brep, opId) {
  const entries = brep.lineage?.entries ?? [];
  const match = entries.find(
    e => e.opId === opId && e.entityKind === 'face' && e.relation === 'generated',
  );
  return match?.sourceEntityIds ?? [];
}

test('1. allowOverflow: false strictly forbids silent overflow and defaults allowFaceConsumption to false', () => {
  // 1a. Chamfered box with R=8mm > 2mm chamfer: allowOverflow: false must refuse instead of silently consuming chamfer
  const box = makeBox(0, 0, 0, 40, 30, 20, 'box');
  const chamfered = finishBrepEdges(box, ['box.side0|box.top'], 2.0, 'chamfer', 'ch1');
  const chEdge = edgesMatching(chamfered, n => n.includes('ch1.face') && n.includes('box.side0'))[0];
  assert.ok(chEdge, 'should find chamfer edge');

  assert.throws(
    () => filletEdgesResilient(chamfered, [chEdge], 8.0, { id: 'f1a', allowOverflow: false }),
    err => err instanceof BrepError,
    'allowOverflow: false must not silently consume chamfer face or overflow',
  );

  // 1b. Thin plate (4mm thick) with R=6mm: allowOverflow: false must refuse instead of cliff-rollover
  const plate = makeBox(0, 0, 0, 40, 30, 4, 'thin');
  assert.throws(
    () => filletEdgesResilient(plate, ['thin.side0|thin.top'], 6.0, { id: 'f1b', allowOverflow: false }),
    err => err instanceof BrepError,
    'allowOverflow: false must not invoke cliff-rollover on thin plate',
  );

  // 1c. Standard non-overflow edge still succeeds directly when allowOverflow: false
  const direct = filletEdgesResilient(box, ['box.side0|box.top'], 2.0, { id: 'f1c', allowOverflow: false });
  assert.equal(direct.strategy, 'direct');
  assertWatertightSolid(direct.brep, '1c direct fillet with allowOverflow: false');
});

test('2. tryConsumeNarrowFacesAndRefillet filters by support face-pair + proximity and records exact appliedEdges in lineage', () => {
  // Box with TWO separate chamfers on opposite top edges (front chF and back chB).
  const box = makeBox(0, 0, 0, 40, 30, 20, 'box');
  const withFront = finishBrepEdges(box, ['box.side0|box.top'], 1.5, 'chamfer', 'chF');
  const withBoth = finishBrepEdges(withFront, ['box.side2|box.top'], 1.5, 'chamfer', 'chB');

  const frontChEdge = edgesMatching(withBoth, n => n.includes('chF.face') && n.includes('box.side0'))[0];
  assert.ok(frontChEdge, 'should find front chamfer edge');

  // Force Strategy 3 (consume-narrow-face) with allowOverflow: false, allowFaceConsumption: true.
  // R=7.5mm fits cleanly on the healed 40x30x20 box edge without overflow.
  const res = filletEdgesResilient(withBoth, [frontChEdge], 7.5, {
    id: 'f2_consume',
    allowOverflow: false,
    allowFaceConsumption: true,
  });

  assert.equal(res.strategy, 'consume-narrow-face');
  assertWatertightSolid(res.brep, '2a consume-narrow-face front chamfer only');

  // Only the front chamfer face was consumed; the back chamfer face MUST remain completely untouched!
  assert.ok(res.consumedFaceNames.some(f => f.includes('chF.face')), 'front chamfer should be consumed');
  assert.ok(res.consumedFaceNames.every(f => !f.includes('chB.face')), 'back chamfer must not be consumed');
  const remainingBackChamfer = res.brep.faces.filter(f => (f.name ?? '').includes('chB.face'));
  assert.ok(remainingBackChamfer.length >= 1, 'unrelated back chamfer face must survive intact');

  // Only the healed front edge (box.side0|box.top) was refilleted, and lineage records appliedEdges!
  assert.equal(res.appliedEdgeNames.length, 1);
  assert.ok(
    res.appliedEdgeNames[0].includes('box.side0') && res.appliedEdgeNames[0].includes('box.top'),
    `expected healed front edge box.side0|box.top, got ${res.appliedEdgeNames.join(', ')}`,
  );
  const lineageSources = generatedFaceSourceEdges(res.brep, 'f2_consume');
  assert.deepEqual(lineageSources, [...res.appliedEdgeNames], 'lineage generatedSourceEdges must match appliedEdgeNames');
});

test('3. tryConsumeNarrowFacesAndRefillet respects allowOverflow: false during refillet', () => {
  // Thin 4mm plate with 1mm chamfer on top-front edge, requested R=6mm (exceeds 4mm plate thickness even after healing).
  // With allowOverflow: false and allowFaceConsumption: true, refillet MUST NOT silently pass overflow:'auto' / rollOver:true.
  const thin = makeBox(0, 0, 0, 40, 30, 4, 'thin');
  const chamfered = finishBrepEdges(thin, ['thin.side0|thin.top'], 1.0, 'chamfer', 'ch3');
  const chEdge = edgesMatching(chamfered, n => n.includes('ch3.face') && n.includes('thin.side0'))[0];
  assert.ok(chEdge, 'should find chamfer edge on thin plate');

  assert.throws(
    () => filletEdgesResilient(chamfered, [chEdge], 6.0, {
      id: 'f3_no_overflow',
      allowOverflow: false,
      allowFaceConsumption: true,
    }),
    err => err instanceof BrepError,
    'refillet inside consume-narrow-face must respect allowOverflow: false',
  );
});

test('4. chained-wave never silently skips a lost wave target (emits CHAIN_WAVE_UNRESOLVED instead of false success)', () => {
  // 4a. Chamfered box (2mm bevel): selecting BOTH bevel edges with R=7mm and allowFaceConsumption:false
  // enters Strategy 4 (chained-wave). Wave 1 consumes ch.face, so wave 2 loses its target edge.
  // Must throw structured CHAIN_WAVE_UNRESOLVED (never silently skip wave 2 with wavesOk=true, warnings=[]).
  const box = makeBox(0, 0, 0, 40, 30, 20, 'box');
  const ch = finishBrepEdges(box, ['box.side0|box.top'], 2.0, 'chamfer', 'ch4');
  const e1 = edgesMatching(ch, n => n.includes('ch4.face') && n.includes('box.side0'))[0];
  const e2 = edgesMatching(ch, n => n.includes('ch4.face') && n.includes('box.top'))[0];
  assert.ok(e1 && e2, 'should find both disconnected chamfer edges');
  assert.equal(healPostBooleanFilletChains(ch, [e1, e2]).chains.length, 2);

  assert.throws(
    () => filletEdgesResilient(ch, [e1, e2], 7.0, {
      id: 'f4a_wave_lost',
      allowOverflow: true,
      allowFaceConsumption: false,
      allowChainedWaves: true,
    }),
    err => err instanceof BrepError && kernelDiagnosticOf(err)?.diagnosticCode === 'CHAIN_WAVE_UNRESOLVED',
    'lost wave 2 on chamfered box must fail with structured CHAIN_WAVE_UNRESOLVED',
  );

  // 4b. Thin plate (4mm thick): selecting both front edges (top + bottom) with R=6mm.
  // Wave 1 cliff-rollover consumes thin.side0, so wave 2 loses its target edge -> CHAIN_WAVE_UNRESOLVED.
  const plate = makeBox(0, 0, 0, 40, 30, 4, 'thin');
  assert.throws(
    () => filletEdgesResilient(plate, ['thin.side0|thin.top', 'thin.bottom|thin.side0'], 6.0, {
      id: 'f4b_plate_wave_lost',
      allowOverflow: true,
      allowFaceConsumption: false,
      allowChainedWaves: true,
    }),
    err => err instanceof BrepError && kernelDiagnosticOf(err)?.diagnosticCode === 'CHAIN_WAVE_UNRESOLVED',
    'lost wave 2 on thin plate must fail with structured CHAIN_WAVE_UNRESOLVED',
  );
});

test('5. chained-wave multi-chain fillet records appliedWaveEdges accurately in lineage', () => {
  // 5a. Explicit chained-wave execution (chamfered box R=5mm across both bevel edges):
  const box = makeBox(0, 0, 0, 40, 30, 20, 'box');
  const ch = finishBrepEdges(box, ['box.side0|box.top'], 2.0, 'chamfer', 'ch5');
  const e1 = edgesMatching(ch, n => n.includes('ch5.face') && n.includes('box.side0'))[0];
  const e2 = edgesMatching(ch, n => n.includes('ch5.face') && n.includes('box.top'))[0];
  assert.ok(e1 && e2);

  const waveRes = filletEdgesResilient(ch, [e1, e2], 5.0, {
    id: 'f5a_chained_wave',
    allowOverflow: true,
    allowFaceConsumption: false,
    allowChainedWaves: true,
  });
  assert.equal(waveRes.strategy, 'chained-wave');
  assertWatertightSolid(waveRes.brep, '5a chained-wave chamfer edges');
  assert.equal(waveRes.appliedEdgeNames.length, 2);
  const waveLineageSources = generatedFaceSourceEdges(waveRes.brep, 'f5a_chained_wave');
  assert.deepEqual(
    waveLineageSources,
    [...waveRes.appliedEdgeNames],
    'chained-wave lineage generatedSourceEdges must match appliedWaveEdges',
  );

  // 5b. Staircase two independent step edges:
  const base = makeBox(0, 0, 0, 50, 30, 10, 's0');
  const s1 = makeBox(0, 0, 10, 30, 30, 15, 's1');
  const s2 = makeBox(0, 0, 15, 12, 30, 20, 's2');
  const u1 = booleanAnalytic(base, s1, 'union', { id: 'u1' });
  const stair = booleanAnalytic(u1, s2, 'union', { id: 'u2' });

  const sEdge1 = edgesMatching(stair, n => n.includes('s0.top') && n.includes('s1.side'))[0];
  const sEdge2 = edgesMatching(stair, n => n.includes('s1.top') && n.includes('s2.side'))[0];
  assert.ok(sEdge1 && sEdge2);

  const res = filletEdgesResilient(stair, [sEdge1, sEdge2], 2.0, { id: 'f5b_stair' });
  assertWatertightSolid(res.brep, '5b staircase two concave step edges');
  assert.equal(res.appliedEdgeNames.length, 2);
  const lineageSources = generatedFaceSourceEdges(res.brep, 'f5b_stair');
  assert.deepEqual(lineageSources, [...res.appliedEdgeNames], 'lineage generatedSourceEdges must match appliedEdgeNames');
});

test('6. #4942: opt-in allowPartialSkip skips unfeasible narrow-face edge with exact KernelDiagnostic while preserving default fail-closed', () => {
  // Stepped block: 40x30x20 main block with a narrow 2mm deep lower shelf at z=2 (x in [0,40], y in [28,30]).
  const main = makeBox(0, 0, 0, 40, 30, 20, 'st');
  const cut = makeBox(0, 28, 2, 40, 30, 20, 'cut');
  const stepped = booleanAnalytic(main, cut, 'difference', { id: 'step' });

  const topEdge = edgesMatching(stepped, n => n.includes('st.top') && n.includes('st.side0'))[0];
  const shelfEdge = edgesMatching(stepped, n => n.includes('st.bottom') && n.includes('st.side1'))[0];
  assert.ok(topEdge && shelfEdge, 'must find both top 20mm wall edge and narrow 2mm shelf edge');

  // 6a. Default (allowPartialSkip: false) remains strictly fail-closed with RADIUS_EXCEEDS_FACE diagnostic!
  assert.throws(
    () => filletEdgesResilient(stepped, [topEdge, shelfEdge], 5.0, { id: 'f6_closed', allowOverflow: false }),
    err => err instanceof BrepError && kernelDiagnosticOf(err)?.diagnosticCode === 'RADIUS_EXCEEDS_FACE',
    'default allowPartialSkip:false must fail closed with RADIUS_EXCEEDS_FACE',
  );

  // 6b. Opt-in allowPartialSkip: true fillets the feasible top edge cleanly and reports the skipped shelf edge!
  const partial = filletEdgesResilient(stepped, [topEdge, shelfEdge], 5.0, {
    id: 'f6_partial',
    allowOverflow: false,
    allowPartialSkip: true,
  });
  assert.equal(partial.strategy, 'partial-skip');
  assertWatertightSolid(partial.brep, '6b partial-skip stepped block');
  assert.deepEqual(partial.appliedEdgeNames, [topEdge]);
  assert.equal(partial.skippedEdges?.length, 1);
  assert.equal(partial.skippedEdges?.[0]?.edgeName, shelfEdge);
  assert.equal(partial.skippedEdges?.[0]?.diagnostic.diagnosticCode, 'RADIUS_EXCEEDS_FACE');
  assert.equal(partial.skippedEdges?.[0]?.diagnostic.limit, 2);
  assert.ok(partial.warnings.length > 0, 'partial-skip must record explicit warning naming skipped edges');
  // Exact closed-form volume removed by R=5 quarter-cylinder fillet along 40mm top edge: (1 - pi/4) * R^2 * L
  const expectedDelta = -(1 - Math.PI / 4) * 25 * 40;
  assert.ok(
    Math.abs(partial.volumeDeltaMM3 - expectedDelta) < 1e-3,
    `partial-skip volume delta ${partial.volumeDeltaMM3} != expected ${expectedDelta}`,
  );

  // 6c. Per-chain runtime partial-skip fallback: two thin-plate opposing edges where wave 1 consumes side0
  // -> wave 1 succeeds and wave 2 is skipped with exact CHAIN_WAVE_UNRESOLVED diagnostic!
  const plate = makeBox(0, 0, 0, 40, 30, 4, 'pt');
  const chainPartial = filletEdgesResilient(plate, ['pt.side0|pt.top', 'pt.bottom|pt.side0'], 6.0, {
    id: 'f6c_chain_partial',
    allowOverflow: true,
    allowFaceConsumption: false,
    allowChainedWaves: true,
    allowPartialSkip: true,
  });
  assert.equal(chainPartial.strategy, 'partial-skip');
  assertWatertightSolid(chainPartial.brep, '6c runtime per-chain partial-skip');
  assert.equal(chainPartial.appliedEdgeNames.length, 1);
  assert.equal(chainPartial.skippedEdges?.length, 1);
  assert.equal(chainPartial.skippedEdges?.[0]?.diagnostic.diagnosticCode, 'CHAIN_WAVE_UNRESOLVED');

  // 6d. Unfeasible multi-edge cube (10x10x10, R=12 exceeds every face) must preserve RADIUS_EXCEEDS_FACE
  // instead of clobbering it with CHAIN_WAVE_UNRESOLVED!
  const cube10 = makeBox(0, 0, 0, 10, 10, 10, 'c10');
  assert.throws(
    () => filletEdgesResilient(cube10, ['c10.side0|c10.top', 'c10.side2|c10.top'], 12.0, {
      id: 'f6d_unfeasible_diag',
      allowOverflow: true,
      allowChainedWaves: true,
    }),
    err => err instanceof BrepError && kernelDiagnosticOf(err)?.diagnosticCode === 'RADIUS_EXCEEDS_FACE',
    'unfeasible multi-edge fillet must preserve RADIUS_EXCEEDS_FACE diagnostic',
  );

  // 6e. Macro (100x) and micro (0.01x) normalized solids must unscale skippedEdges diagnostics back to original mm (#6280 R2)!
  for (const scaleFactor of [100, 0.01]) {
    const sMain = makeBox(0, 0, 0, 40 * scaleFactor, 30 * scaleFactor, 20 * scaleFactor, 'ms');
    const sCut = makeBox(0, 28 * scaleFactor, 2 * scaleFactor, 40 * scaleFactor, 30 * scaleFactor, 20 * scaleFactor, 'mc');
    const sStepped = booleanAnalytic(sMain, sCut, 'difference', { id: 'mstep' });
    const sTop = edgesMatching(sStepped, n => n.includes('ms.top') && n.includes('ms.side0'))[0];
    const sShelf = edgesMatching(sStepped, n => n.includes('ms.bottom') && n.includes('ms.side1'))[0];
    assert.ok(sTop && sShelf);
    const reqR = 5 * scaleFactor;
    const expectedLimit = 2 * scaleFactor;
    const sPartial = filletEdgesResilient(sStepped, [sTop, sShelf], reqR, {
      id: scaleFactor >= 1 ? 'f6e_macro' : 'f6e_micro',
      allowOverflow: false,
      allowPartialSkip: true,
    });
    assert.equal(sPartial.strategy, 'partial-skip');
    assert.equal(sPartial.skippedEdges?.length, 1);
    const diag = sPartial.skippedEdges[0].diagnostic;
    assert.equal(diag.diagnosticCode, 'RADIUS_EXCEEDS_FACE');
    assert.ok(
      Math.abs((diag.measured ?? 0) - reqR) <= Math.max(1e-4, reqR * 1e-4),
      `scale=${scaleFactor}: skipped diagnostic measured=${diag.measured} != ${reqR}`,
    );
    assert.ok(
      Math.abs((diag.limit ?? 0) - expectedLimit) <= Math.max(1e-4, expectedLimit * 1e-4),
      `scale=${scaleFactor}: skipped diagnostic limit=${diag.limit} != ${expectedLimit}`,
    );
    // Also verify thrown fail-closed diagnostics unscale cleanly on micro/macro solids!
    assert.throws(
      () => filletEdgesResilient(sStepped, [sTop, sShelf], reqR, {
        id: scaleFactor >= 1 ? 'f6e_macro_fail' : 'f6e_micro_fail',
        allowOverflow: false,
        allowPartialSkip: false,
      }),
      err => {
        const d = kernelDiagnosticOf(err);
        return err instanceof BrepError
          && d?.diagnosticCode === 'RADIUS_EXCEEDS_FACE'
          && Math.abs((d.measured ?? 0) - reqR) <= Math.max(1e-4, reqR * 1e-4)
          && Math.abs((d.limit ?? 0) - expectedLimit) <= Math.max(1e-4, expectedLimit * 1e-4);
      },
      `scale=${scaleFactor}: fail-closed diagnostic must unscale back to original mm units`,
    );
  }
});
