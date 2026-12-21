import assert from 'node:assert/strict';
import test from 'node:test';
import { part, Plane, Sketch, tessellateBrepToMeshData } from '../dist/api/index.js';
import {
  analyzeShellFeasibility,
  approximateOffsetSurface,
  booleanAnalytic,
  captureSemanticEntitySignature,
  checkBrep,
  convertMeshToCad,
  evaluateCadPart,
  evaluateSurfaceCurvature,
  healBrokenSemanticReference,
  healBrokenSemanticReferencesBatch,
  mergeBreps,
  stlToStep,
  TOPOKEY_V2_HEAL_DEFAULTS,
} from '../dist/index.js';

function makeClampedKnots(nPoles, p) {
  const m = nPoles + p + 1;
  const knots = new Array(m);
  const nInternal = nPoles - p;
  for (let i = 0; i <= p; i++) knots[i] = 0;
  for (let i = 1; i < nInternal; i++) knots[p + i] = i / nInternal;
  for (let i = nPoles; i < m; i++) knots[i] = 1;
  return knots;
}

function buildOffGridFreeformCanopy(trialIdx) {
  const nU = 13;
  const nV = 13;
  const deg = 3;
  const knots = makeClampedKnots(nU, deg);
  // Centers placed strictly between the legacy 7x7 grid nodes (i + 0.5)/7
  const offGridCenters = [1 / 7, 2 / 7, 3 / 7, 4 / 7, 5 / 7, 6 / 7];
  const uPeak = offGridCenters[trialIdx % offGridCenters.length] + 0.004 * Math.sin(trialIdx * 1.7);
  const vPeak = offGridCenters[(trialIdx * 2 + 1) % offGridCenters.length] + 0.004 * Math.cos(trialIdx * 1.3);
  const spanX = 80;
  const spanY = 80;
  const ampRidge = 5.2 + (trialIdx % 5) * 0.85;
  const sigmaU = 0.048 + (trialIdx % 4) * 0.005;
  const sigmaV = 0.055 + ((trialIdx >> 2) % 4) * 0.006;

  const cp = [];
  const weights = [];
  for (let i = 0; i < nU; i++) {
    const u = i / (nU - 1);
    const row = [];
    const wRow = [];
    for (let j = 0; j < nV; j++) {
      const v = j / (nV - 1);
      const x = (u - 0.5) * spanX;
      const y = (v - 0.5) * spanY;
      const gentleArch = 6.0 * (1 - ((u - 0.5) * 2) ** 2) * (1 - ((v - 0.5) * 2) ** 2);
      const blister = ampRidge * Math.exp(-(((u - uPeak) / sigmaU) ** 2 + ((v - vPeak) / sigmaV) ** 2));
      row.push([x, y, gentleArch + blister]);
      wRow.push(1.0);
    }
    cp.push(row);
    weights.push(wRow);
  }

  const surface = {
    kind: 'surface',
    id: `canopy_s_${trialIdx}`,
    degreeU: deg,
    degreeV: deg,
    knotsU: knots,
    knotsV: knots,
    controlPoints: cp,
    weights,
  };
  const face = {
    id: `canopy_f_${trialIdx}`,
    name: 'canopy_top',
    shell: 's0',
    sense: 'forward',
    surface,
    loops: [],
  };
  return {
    body: {
      format: 'barocss-brep',
      version: 0,
      lengthUnit: 'mm',
      source: { family: 'test', id: `canopy_${trialIdx}` },
      bodies: [],
      shells: [],
      faces: [face],
      edges: [],
      coedges: [],
      loops: [],
      vertices: [],
    },
    surface,
    uPeak,
    vPeak,
  };
}

test('Wave 13 (#4942): mergeBreps deduplicates colliding topology IDs and multi-pocket boolean subtractions stay strictly manifold across +X/-X/+Y/-Y/+Z/-Z and oblique planes', () => {
  const planeConfigs = [
    { label: '-Y', origin: [0, 12, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    { label: '+Y', origin: [0, -12, 0], normal: [0, 1, 0], xAxis: [1, 0, 0] },
    { label: '+X', origin: [5, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] },
    { label: '-X', origin: [15, 0, 0], normal: [-1, 0, 0], xAxis: [0, 1, 0] },
    { label: '+Z', origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    { label: '-Z', origin: [0, 0, 12], normal: [0, 0, -1], xAxis: [1, 0, 0] },
    { label: 'oblique-XY', origin: [0, 10, 0], normal: [0.6, -0.8, 0], xAxis: [0.8, 0.6, 0] },
  ];

  const pockets = [
    [[6, 8], [18, 8], [18, 42], [6, 42]],
    [[24, 8], [36, 8], [36, 42], [24, 42]],
    [[42, 8], [54, 8], [54, 42], [42, 42]],
    [[60, 8], [74, 8], [74, 42], [60, 42]],
  ];

  for (const cfg of planeConfigs) {
    const pl = Plane.of({ origin: cfg.origin, normal: cfg.normal, xAxis: cfg.xAxis });
    let builder = part(`multi_pocket_${cfg.label}`).extrude(
      new Sketch({ profile: 'polygon', points: [[0, 0], [80, 0], [80, 50], [0, 50]], plane: pl.data }),
      { h: 12 },
    );
    for (const poly of pockets) {
      builder = builder.subtract(q =>
        q.extrude(new Sketch({ profile: 'polygon', points: poly, plane: pl.data }), { h: 12 }),
      );
    }
    const snap = evaluateCadPart(builder.doc);
    assert.equal(snap.outputs.length, 1, `${cfg.label}: expected single output solid`);
    const brep = snap.outputs[0].brep;
    const report = checkBrep(brep, { strict: true });
    assert.equal(report.valid, true, `${cfg.label}: checkBrep failed: ${JSON.stringify(report.issues)}`);
    // Base (6 faces) + 4 through-pockets * 4 walls = 22 faces; top & bottom each carry 1 outer + 4 inner hole loops!
    assert.equal(brep.faces.length, 22, `${cfg.label}: expected 22 faces, got ${brep.faces.length}`);
    const multiHoleCaps = brep.faces.filter(f => f.loops.length === 5);
    assert.equal(multiHoleCaps.length, 2, `${cfg.label}: expected 2 cap faces each with 4 inner hole loops`);
  }

  // Also verify direct mergeBreps on 3 solids sharing identical 'prismatic_b0/...' IDs produces 100% unique IDs
  const negY = Plane.of({ origin: [0, 12, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] });
  const tools = pockets.slice(0, 3).map((pts, i) =>
    evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: `sk_${i}`, kind: 'sketch', profile: 'polygon', points: pts, plane: negY.data },
        { id: `tool_ext_${i}`, kind: 'extrude', sketch: `sk_${i}`, height: 12 },
      ],
    }).outputs[0].brep,
  );
  assert.equal(tools[0].faces[0].id, tools[1].faces[0].id, 'precondition: unprefixed prismatic tools share raw IDs');
  const mergedTools = mergeBreps(tools, { family: 'test', id: 'merged_pockets' });
  const mergedCheck = checkBrep(mergedTools, { strict: true });
  assert.equal(mergedCheck.valid, true, `mergedTools failed strict checkBrep: ${JSON.stringify(mergedCheck.issues)}`);
  assert.equal(new Set(mergedTools.faces.map(f => f.id)).size, mergedTools.faces.length);
  assert.equal(new Set(mergedTools.edges.map(e => e.id)).size, mergedTools.edges.length);
  assert.equal(new Set(mergedTools.coedges.map(c => c.id)).size, mergedTools.coedges.length);

  const baseSolid = evaluateCadPart(
    part('base_neg_y').extrude(new Sketch({ profile: 'polygon', points: [[0, 0], [80, 0], [80, 50], [0, 50]], plane: negY.data }), { h: 12 }).doc,
  ).outputs[0].brep;
  const diffMerged = booleanAnalytic(baseSolid, mergedTools, 'difference', { id: 'direct_merged_diff' });
  assert.equal(checkBrep(diffMerged, { strict: true }).valid, true);
});

test('Wave 13 (#4942): semantic-tnp-heal v3 survives 20-scenario upstream history mutations (step-riser hijack, co-surface split islands, 20-26° draft, and coupled multi-entity triads)', () => {
  assert.equal(TOPOKEY_V2_HEAL_DEFAULTS.maxTiltDeg, 15, 'must preserve TOPOKEY_V2_HEAL_DEFAULTS.maxTiltDeg contract');

  // 1. Regime 1 (4 scenarios): Sketch vertex insertion & parallel step-riser name hijack
  for (const [idx, stepX, notchY] of [[1, 52, 8], [2, 54, 10], [3, 48, 6], [4, 55, 12]]) {
    const beforeBrep = evaluateCadPart(
      part(`r1_b_${idx}`).extrude(
        new Sketch({ profile: 'polygon', points: [[0, 0], [60, 0], [60, 40], [0, 40]] }),
        { h: 16 },
      ).doc,
    ).outputs[0].brep;
    const origEast = beforeBrep.faces.find(f => f.name === 'extrude1.side1');
    assert.ok(origEast);
    const sig = captureSemanticEntitySignature(beforeBrep, 'face', origEast.id, { relativePickPoint: [1.0, 0.65, 0.5] });
    assert.ok(sig);

    const afterBrep = evaluateCadPart(
      part(`r1_a_${idx}`).extrude(
        new Sketch({
          profile: 'polygon',
          points: [[0, 0], [stepX, 0], [stepX, notchY], [60, notchY], [60, 40], [0, 40]],
        }),
        { h: 16 },
      ).doc,
    ).outputs[0].brep;
    const receipt = healBrokenSemanticReference(afterBrep, sig);
    assert.equal(receipt.status, 'auto-healed', `Regime 1 #${idx}: expected auto-healed, got ${receipt.status}`);
    // True outer East wall at x=60 shifted to extrude1.side3; extrude1.side1 is now the interior riser at x=stepX!
    assert.equal(receipt.reboundEntityName, 'extrude1.side3', `Regime 1 #${idx}: must not be hijacked by interior riser extrude1.side1`);
  }

  // 2. Regime 2 (4 scenarios): Co-surface Boolean face split (Signed Green's Theorem distinct island centroids + pick containment)
  for (const [idx, side, slotX, slotW] of [[5, 'right', 32, 16], [6, 'left', 32, 16], [7, 'right', 20, 14], [8, 'left', 44, 14]]) {
    const beforeBrep = evaluateCadPart(part(`r2_b_${idx}`).box({ w: 80, d: 40, h: 18 }).doc).outputs[0].brep;
    const origTop = beforeBrep.faces.find(f => f.name === 'extrude1.top');
    assert.ok(origTop);
    const pickRel = side === 'right' ? [0.88, 0.5, 1.0] : [0.12, 0.5, 1.0];
    const sig = captureSemanticEntitySignature(beforeBrep, 'face', origTop.id, { relativePickPoint: pickRel });
    assert.ok(sig);

    const afterBrep = evaluateCadPart(
      part(`r2_a_${idx}`).box({ w: 80, d: 40, h: 18 })
        .subtract(q => q.box({ w: slotW, d: 48, h: 10, x: slotX, y: -4, z: 10 })).doc,
    ).outputs[0].brep;

    // Verify Green's theorem gave the two split top islands distinct centroids (no untrimmed (0.5,0.5) aliasing!)
    const topIslands = afterBrep.faces
      .filter(f => (f.name ?? '').startsWith('extrude1.top'))
      .map(f => captureSemanticEntitySignature(afterBrep, 'face', f.id));
    assert.equal(topIslands.length, 2);
    assert.ok(
      Math.abs(topIslands[0].centroid[0] - topIslands[1].centroid[0]) > 30,
      `split co-surface islands must have distinct Green's theorem X centroids, got ${topIslands[0].centroid[0]} vs ${topIslands[1].centroid[0]}`,
    );

    const receipt = healBrokenSemanticReference(afterBrep, sig);
    assert.ok(receipt.status === 'auto-healed' || receipt.status === 'exact-match', `Regime 2 #${idx}: got ${receipt.status}`);
    const reboundSig = captureSemanticEntitySignature(afterBrep, 'face', receipt.reboundEntityId);
    assert.ok(reboundSig);
    if (side === 'right') assert.ok(reboundSig.centroid[0] > 50, `expected right island centroid > 50, got ${reboundSig.centroid[0]}`);
    else assert.ok(reboundSig.centroid[0] < 30, `expected left island centroid < 30, got ${reboundSig.centroid[0]}`);
  }

  // 3. Regime 3 (4 scenarios): Upstream 20°–26° draft + R8–R9 vertical corner fillet insertion
  for (const [idx, draftAngle, filletR] of [[9, 20, 8], [10, 24, 9], [11, 22, 8], [12, 26, 9]]) {
    const beforeBrep = evaluateCadPart(part(`r3_b_${idx}`).box({ w: 64, d: 48, h: 14 }).doc).outputs[0].brep;
    const origNorth = beforeBrep.faces.find(f => (captureSemanticEntitySignature(beforeBrep, 'face', f.id)?.normalOrAxis?.[1] ?? 0) > 0.99);
    assert.ok(origNorth);
    const sig = captureSemanticEntitySignature(beforeBrep, 'face', origNorth.id, { relativePickPoint: [0.5, 1.0, 0.5] });

    const afterBrep = evaluateCadPart(
      part(`r3_a_${idx}`).box({ w: 64, d: 48, h: 14 })
        .fillet(b => b.edges().vertical().convex(), { radius: filletR })
        .draft(b => b.faces().vertical(), { angle: draftAngle, pull: 'z' }).doc,
    ).outputs[0].brep;
    const receipt = healBrokenSemanticReference(afterBrep, sig);
    assert.ok(
      receipt.status === 'auto-healed' || receipt.status === 'exact-match',
      `Regime 3 #${idx} (${draftAngle}° draft): expected auto-healed/exact-match, got ${receipt.status} (conf=${receipt.confidence})`,
    );
    const reboundSig = captureSemanticEntitySignature(afterBrep, 'face', receipt.reboundEntityId);
    assert.ok((reboundSig?.normalOrAxis?.[1] ?? 0) > 0.80, `expected drafted +Y wall, got normal=${JSON.stringify(reboundSig?.normalOrAxis)}`);
  }

  // 4. Regime 4 (4 scenarios): Extreme 3x non-uniform scale + large datum translation + corner fillets on edge ref
  for (const [idx, shiftX, shiftY, newW, newD] of [[13, 120, 90, 140, 30], [14, -150, 110, 32, 130], [15, 200, -140, 160, 44], [16, -180, -120, 40, 150]]) {
    const beforeBrep = evaluateCadPart(part(`r4_b_${idx}`).box({ w: 50, d: 50, h: 20 }).doc).outputs[0].brep;
    const origTopFrontEdge = beforeBrep.edges.find(e => {
      const es = captureSemanticEntitySignature(beforeBrep, 'edge', e.id);
      return es && Math.abs(es.centroid[1] - 0) < 0.2 && Math.abs(es.centroid[2] - 20) < 0.2;
    });
    assert.ok(origTopFrontEdge);
    const edgeSig = captureSemanticEntitySignature(beforeBrep, 'edge', origTopFrontEdge.id);

    const pl = Plane.of({ origin: [0, 0, 40], normal: [0, 0, 1], xAxis: [1, 0, 0] });
    const afterBrep = evaluateCadPart(
      part(`r4_a_${idx}`)
        .extrude(
          new Sketch({
            profile: 'polygon',
            points: [[shiftX, shiftY], [shiftX + newW, shiftY], [shiftX + newW, shiftY + newD], [shiftX, shiftY + newD]],
            plane: pl.data,
          }),
          { h: 28 },
        )
        .fillet(b => b.edges().vertical().convex(), { radius: 4 }).doc,
    ).outputs[0].brep;

    const receipt = healBrokenSemanticReference(afterBrep, edgeSig);
    assert.ok(receipt.status === 'auto-healed' || receipt.status === 'exact-match', `Regime 4 #${idx}: got ${receipt.status}`);
    const reboundEdgeSig = captureSemanticEntitySignature(afterBrep, 'edge', receipt.reboundEntityId);
    assert.ok(
      reboundEdgeSig && Math.abs(reboundEdgeSig.centroid[1] - shiftY) < 0.5 && Math.abs(reboundEdgeSig.centroid[2] - 68) < 0.5,
      `Regime 4 #${idx}: rebound edge mismatch ${JSON.stringify(reboundEdgeSig?.centroid)}`,
    );
  }

  // 5. Regime 5 (4 scenarios): Coupled 3-entity feature triad (split top island + outer east wall + shared top-east edge)
  for (const [idx, slotX, stepX] of [[17, 28, 52], [18, 30, 50], [19, 24, 54], [20, 34, 48]]) {
    const beforeBrep = evaluateCadPart(
      part(`r5_b_${idx}`).extrude(
        new Sketch({ profile: 'polygon', points: [[0, 0], [64, 0], [64, 44], [0, 44]] }),
        { h: 20 },
      ).doc,
    ).outputs[0].brep;
    const origTop = beforeBrep.faces.find(f => (captureSemanticEntitySignature(beforeBrep, 'face', f.id)?.normalOrAxis?.[2] ?? 0) > 0.99);
    const origEast = beforeBrep.faces.find(f => (captureSemanticEntitySignature(beforeBrep, 'face', f.id)?.normalOrAxis?.[0] ?? 0) > 0.99);
    const origSharedEdge = beforeBrep.edges.find(e => {
      const es = captureSemanticEntitySignature(beforeBrep, 'edge', e.id);
      return es && Math.abs(es.centroid[0] - 64) < 0.2 && Math.abs(es.centroid[2] - 20) < 0.2;
    });
    assert.ok(origTop && origEast && origSharedEdge);

    const triadSigs = [
      captureSemanticEntitySignature(beforeBrep, 'face', origTop.id, { relativePickPoint: [0.90, 0.6, 1.0] }),
      captureSemanticEntitySignature(beforeBrep, 'face', origEast.id, { relativePickPoint: [1.0, 0.6, 0.5] }),
      captureSemanticEntitySignature(beforeBrep, 'edge', origSharedEdge.id),
    ];

    const afterBrep = evaluateCadPart(
      part(`r5_a_${idx}`)
        .extrude(
          new Sketch({
            profile: 'polygon',
            points: [[0, 0], [stepX, 0], [stepX, 8], [64, 8], [64, 44], [0, 44]],
          }),
          { h: 20 },
        )
        .subtract(q => q.box({ w: 12, d: 52, h: 10, x: slotX, y: -4, z: 12 })).doc,
    ).outputs[0].brep;

    const batch = healBrokenSemanticReferencesBatch(afterBrep, triadSigs);
    assert.equal(batch.summary.unrecoverable, 0);
    const [topRec, eastRec, edgeRec] = batch.receipts;
    const topSigAfter = captureSemanticEntitySignature(afterBrep, 'face', topRec.reboundEntityId);
    const eastSigAfter = captureSemanticEntitySignature(afterBrep, 'face', eastRec.reboundEntityId);
    const edgeSigAfter = captureSemanticEntitySignature(afterBrep, 'edge', edgeRec.reboundEntityId);
    assert.ok(topSigAfter && topSigAfter.centroid[0] > 45 && Math.abs(topSigAfter.centroid[2] - 20) < 0.2);
    assert.ok(eastSigAfter && Math.abs(eastSigAfter.centroid[0] - 64) < 0.2);
    assert.ok(edgeSigAfter && Math.abs(edgeSigAfter.centroid[0] - 64) < 0.2 && Math.abs(edgeSigAfter.centroid[2] - 20) < 0.2);
    // Coupled topological incidence must hold on the rebound triad!
    assert.ok(topSigAfter.boundaryEdgeIds?.includes(edgeRec.reboundEntityId));
    assert.ok(eastSigAfter.boundaryEdgeIds?.includes(edgeRec.reboundEntityId));
  }
});

test('Wave 13 (#4942): analyzeShellFeasibility & approximateOffsetSurface catch 60/60 off-7x7-grid freeform NURBS curvature folds via adaptive focal-sheet search', () => {
  const N_CANOPIES = 60;
  let caughtCount = 0;
  const tStart = performance.now();

  for (let idx = 0; idx < N_CANOPIES; idx++) {
    const { body, surface, uPeak, vPeak } = buildOffGridFreeformCanopy(idx);
    // Ground-truth inward curvature near peak
    let peakInwardK = 0;
    for (const du of [-0.005, 0, 0.005]) {
      for (const dv of [-0.005, 0, 0.005]) {
        const curv = evaluateSurfaceCurvature(
          surface,
          Math.min(0.995, Math.max(0.005, uPeak + du)),
          Math.min(0.995, Math.max(0.005, vPeak + dv)),
        );
        for (const k of curv.principalCurvaturesPer) {
          if (-k > peakInwardK) peakInwardK = -k;
        }
      }
    }
    const trueMaxR = 1 / peakInwardK;
    // Request wall thickness 1.22 * R_min* -> guaranteed swallowtail fold!
    const foldingThickness = Number((trueMaxR * 1.22).toFixed(4));
    const report = analyzeShellFeasibility(body, foldingThickness, []);
    if (!report.feasible && report.issues.some(i => i.code === 'OFFSET_FOLDS')) {
      caughtCount++;
    }
    assert.ok(
      report.faces[0].minInwardCurvatureRadiusMM <= trueMaxR * 1.02,
      `Canopy #${idx}: adaptive min radius ${report.faces[0].minInwardCurvatureRadiusMM} missed peak radius ${trueMaxR}`,
    );

    // Safe thickness 0.80 * minInwardCurvatureRadiusMM must remain feasible
    const safeThickness = Number((report.faces[0].minInwardCurvatureRadiusMM * 0.80).toFixed(4));
    const safeReport = analyzeShellFeasibility(body, safeThickness, []);
    assert.equal(safeReport.feasible, true, `Canopy #${idx}: safe thickness ${safeThickness} should be feasible`);

    if (idx === 0) {
      // Also verify approximateOffsetSurface flags folded = true on inward offset (-foldingThickness)
      const approxFolded = approximateOffsetSurface(surface, -foldingThickness, { poleCount: 8 });
      assert.equal(approxFolded.folded, true, 'approximateOffsetSurface must flag off-grid swallowtail fold');
      const approxSafe = approximateOffsetSurface(surface, -safeThickness, { poleCount: 8 });
      assert.equal(approxSafe.folded, false, 'approximateOffsetSurface must pass safe thickness');
    }
  }

  const avgMs = (performance.now() - tStart) / N_CANOPIES;
  assert.equal(caughtCount, N_CANOPIES, `Adaptive focal-sheet guard must catch all ${N_CANOPIES} swallowtail folds`);
  assert.ok(avgMs < 25, `Expected fast adaptive focal-sheet evaluation, got ${avgMs.toFixed(2)} ms/canopy`);
});

test('Wave 13 (#4942): convertMeshToCad & stlToStep recover exact 90° G1-tangent cylindrical fillets and planar walls with Pratt circle fit', () => {
  const truthBrep = evaluateCadPart(
    part('filleted_scan_block')
      .box({ w: 60, d: 40, h: 20 })
      .fillet(b => b.edges().vertical().convex(), { radius: 8 }).doc,
  ).outputs[0].brep;

  const rawMesh = tessellateBrepToMeshData(truthBrep, { includeLines: false });
  const converted = convertMeshToCad(
    { positions: rawMesh.positions, indices: rawMesh.indices },
    { id: 'filleted_block_cad' },
  );
  assert.equal(converted.report.strictValid, true, 'reconstructed B-Rep must pass strict checkBrep');
  assert.equal(converted.report.primitives.plane, 6, `expected 6 planar walls separated from G1 fillets, got ${converted.report.primitives.plane}`);
  assert.equal(converted.report.primitives.cylinder, 4, `expected 4 G1-tangent cylindrical fillets, got ${converted.report.primitives.cylinder}`);
  assert.equal(converted.report.primitives.facets, 0, `expected 0 unrecognized facet leftovers, got ${converted.report.primitives.facets}`);
  for (const f of converted.report.faces) {
    if (f.analytic?.kind === 'cylinder') {
      assert.ok(Math.abs(f.analytic.radius - 8) < 1e-3, `expected Pratt fillet radius 8 mm, got ${f.analytic.radius}`);
    }
  }

  let stepCylCount = 0;
  const stepText = stlToStep(
    { positions: rawMesh.positions, indices: rawMesh.indices },
    { id: 'filleted_step', onResult: r => { stepCylCount = r.report.primitives.cylinder; } },
  );
  assert.ok(stepText.includes('ADVANCED_FACE') && stepCylCount === 4);
});
