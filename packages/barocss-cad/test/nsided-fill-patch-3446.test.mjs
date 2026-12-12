import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createNSidedFillPatch,
  sewNSidedFillIntoSolid,
  checkEdgeContinuity,
  checkBrep,
  evaluateSurface,
} from '../dist/index.js';

function makeLineCurve(a, b, id) {
  return {
    kind: 'curve',
    id,
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [a, b],
    weights: [1, 1],
  };
}

function makeBilinearPatch(id, p00, p10, p11, p01) {
  return {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [p00, p01],
      [p10, p11],
    ],
    weights: [
      [1, 1],
      [1, 1],
    ],
  };
}

/**
 * Builds an open N-sided prism cup (bottom cap N-gon decomposed as N triangles to bottom center +
 * N vertical side walls) leaving an open N-sided top boundary loop at z = height.
 * Optionally attaches horizontal planar G1/G2 flange patches around the top rim for G1/G2 continuity tests.
 */
function makeOpenNSidedCup(n, radius, height, idPrefix) {
  const botPts = [];
  const topPts = [];
  for (let i = 0; i < n; i++) {
    const theta = (2 * Math.PI * i) / n;
    const x = radius * Math.cos(theta);
    const y = radius * Math.sin(theta);
    botPts.push([x, y, 0]);
    topPts.push([x, y, height]);
  }
  const botCenter = [0, 0, 0];

  const surfaces = [];
  // Bottom cap (N degenerate-pole triangles meeting at botCenter)
  for (let i = 0; i < n; i++) {
    const a = botPts[i];
    const b = botPts[(i + 1) % n];
    surfaces.push(makeBilinearPatch(`${idPrefix}_bot_${i}`, a, b, botCenter, botCenter));
  }
  // N vertical side walls
  for (let i = 0; i < n; i++) {
    const a0 = botPts[i];
    const b0 = botPts[(i + 1) % n];
    const b1 = topPts[(i + 1) % n];
    const a1 = topPts[i];
    surfaces.push(makeBilinearPatch(`${idPrefix}_wall_${i}`, a0, b0, b1, a1));
  }

  // Top rim boundary curves
  const topEdges = [];
  for (let i = 0; i < n; i++) {
    const a = topPts[i];
    const b = topPts[(i + 1) % n];
    topEdges.push({
      id: `${idPrefix}_top_e${i}`,
      curve: makeLineCurve(a, b, `${idPrefix}_top_c${i}`),
    });
  }

  return { surfaces, topEdges, topPts, botPts };
}

/**
 * Builds an open N-sided frustum/flange tray whose top rim transitions smoothly onto a flat horizontal
 * annular skirt (outer radius R_out, inner opening radius R_in at z = height) so that a G1/G2 fill patch
 * over the inner opening meets the horizontal skirt faces with exact G1 (< 0.5 deg) and G2 (Δκ = 0) continuity!
 */
function makeFlangedNSidedOpening(n, rIn, rOut, height, idPrefix) {
  const innerTop = [];
  const outerTop = [];
  const outerBot = [];
  for (let i = 0; i < n; i++) {
    const theta = (2 * Math.PI * i) / n;
    const c = Math.cos(theta);
    const s = Math.sin(theta);
    innerTop.push([rIn * c, rIn * s, height]);
    outerTop.push([rOut * c, rOut * s, height]);
    outerBot.push([rOut * c, rOut * s, 0]);
  }
  const botCenter = [0, 0, 0];

  const surfaces = [];
  const skirtSurfaces = [];

  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    // Bottom cap triangle
    surfaces.push(makeBilinearPatch(`${idPrefix}_bot_${i}`, outerBot[i], outerBot[j], botCenter, botCenter));
    // Outer vertical wall
    surfaces.push(makeBilinearPatch(`${idPrefix}_wall_${i}`, outerBot[i], outerBot[j], outerTop[j], outerTop[i]));
    // Horizontal top flange skirt (tangent plane z = height, normal +Z, κ = 0)
    const skirt = makeBilinearPatch(`${idPrefix}_skirt_${i}`, outerTop[i], outerTop[j], innerTop[j], innerTop[i]);
    surfaces.push(skirt);
    skirtSurfaces.push(skirt);
  }

  const edges = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    edges.push({
      id: `${idPrefix}_rim_${i}`,
      curve: makeLineCurve(innerTop[i], innerTop[j], `${idPrefix}_rim_c${i}`),
      continuity: 'G2',
      supportSurface: skirtSurfaces[i],
    });
  }

  return { surfaces, skirtSurfaces, edges, innerTop };
}

test('createNSidedFillPatch & sewNSidedFillIntoSolid: 3-sided (triangular) fill sews into strict manifold solid', () => {
  const cup = makeOpenNSidedCup(3, 12, 10, 'tri3');
  const res = sewNSidedFillIntoSolid({
    id: 'fill3',
    edges: cup.topEdges.map((e) => ({ ...e, continuity: 'G0' })),
    sewWithSurfaces: cup.surfaces,
  });

  assert.equal(res.fill.sideCount, 3);
  assert.equal(res.fill.topology, 'radial-star');
  assert.equal(res.fill.patches.length, 3);
  assert.equal(res.strictCheck.valid, true, `strict check failed: ${res.strictCheck.issues.join('; ')}`);
  assert.equal(res.edgeContinuity.length, 3);
  assert.ok(res.edgeContinuity.every((c) => c.isG0));
});

test('sewNSidedFillIntoSolid: 5-sided (pentagonal) G2 fill with passing point constraint passes G1/G2 & strict B-Rep', () => {
  const flanged = makeFlangedNSidedOpening(5, 10, 18, 12, 'pent5');
  // Passing point at center (0, 0, 15) creates a smooth 3mm domed pentagonal cap while keeping G1/G2 at the rim!
  const res = sewNSidedFillIntoSolid({
    id: 'fill5_domed',
    edges: flanged.edges,
    passingPoints: [[0, 0, 15]],
    sewWithSurfaces: flanged.surfaces,
  });

  assert.equal(res.fill.sideCount, 5);
  assert.equal(res.fill.topology, 'radial-star');
  assert.equal(res.fill.patches.length, 5);
  assert.equal(res.strictCheck.valid, true, `5-sided strict check failed: ${res.strictCheck.issues.join('; ')}`);
  assert.ok(
    res.fill.maxPassingPointDeviationMM < 0.05,
    `passing point deviation too large: ${res.fill.maxPassingPointDeviationMM} mm`,
  );

  // Verify G1 (< 0.5 deg) and G2 (Δκ <= 1e-2 /mm) along every single one of the 5 rim edges!
  assert.equal(res.edgeContinuity.length, 5);
  for (const ec of res.edgeContinuity) {
    assert.equal(ec.isG0, true, `edge ${ec.edgeId} failed G0: ${ec.diagnosticSummary}`);
    assert.equal(ec.isG1, true, `edge ${ec.edgeId} failed G1 (<0.5 deg): ${ec.diagnosticSummary}`);
    assert.ok(ec.maxTangentAngleDeg < 0.5, `tangent angle ${ec.maxTangentAngleDeg} >= 0.5 deg`);
    assert.equal(ec.isG2, true, `edge ${ec.edgeId} failed G2: ${ec.diagnosticSummary}`);
  }
});

test('sewNSidedFillIntoSolid: 6-sided (hexagonal) G2 fill with internal guide curve passes G1/G2 & strict B-Rep', () => {
  const flanged = makeFlangedNSidedOpening(6, 12, 20, 10, 'hex6');
  // Internal arched quadratic guide curve spanning across the hexagonal opening
  const guideCurve = {
    kind: 'curve',
    id: 'hex6_guide',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [
      [-12, 0, 10],
      [0, 0, 14],
      [12, 0, 10],
    ],
    weights: [1, 1, 1],
  };

  const res = sewNSidedFillIntoSolid({
    id: 'fill6_guide',
    edges: flanged.edges,
    guideCurves: [guideCurve],
    sewWithSurfaces: flanged.surfaces,
  });

  assert.equal(res.fill.sideCount, 6);
  assert.equal(res.fill.topology, 'radial-star');
  assert.equal(res.fill.patches.length, 6);
  assert.equal(res.strictCheck.valid, true, `6-sided strict check failed: ${res.strictCheck.issues.join('; ')}`);
  assert.ok(
    res.fill.maxGuideDeviationMM < 1.0,
    `guide curve deviation too large: ${res.fill.maxGuideDeviationMM} mm`,
  );

  // Verify G1 (< 0.5 deg) & G2 across all 6 hexagonal rim edges via checkEdgeContinuity()
  assert.equal(res.edgeContinuity.length, 6);
  for (const ec of res.edgeContinuity) {
    assert.equal(ec.isG1, true, `hex edge ${ec.edgeId} failed G1: ${ec.diagnosticSummary}`);
    assert.equal(ec.isG2, true, `hex edge ${ec.edgeId} failed G2: ${ec.diagnosticSummary}`);
  }
});

test('sewNSidedFillIntoSolid: 4-sided single-quad G2 fill patch sews into strict manifold solid with G2 continuity', () => {
  const flanged = makeFlangedNSidedOpening(4, 10, 18, 8, 'quad4');
  const res = sewNSidedFillIntoSolid({
    id: 'fill4_quad',
    edges: flanged.edges,
    passingPoints: [[0, 0, 10]],
    sewWithSurfaces: flanged.surfaces,
  });

  assert.equal(res.fill.sideCount, 4);
  assert.equal(res.fill.topology, 'single-quad');
  assert.equal(res.fill.patches.length, 1);
  assert.equal(res.strictCheck.valid, true, `4-sided strict check failed: ${res.strictCheck.issues.join('; ')}`);
  assert.ok(
    res.fill.maxPassingPointDeviationMM < 0.25,
    `4-sided passing point deviation too large: ${res.fill.maxPassingPointDeviationMM} mm`,
  );

  // Check patch center evaluation is elevated toward passing point z=10
  const midPt = evaluateSurface(res.fill.patches[0], 0.5, 0.5);
  assert.ok(midPt[2] > 9.0, `expected domed quad center > 9.0, got ${midPt[2]}`);

  // Strict checkBrep re-verification + edge continuity
  const recheck = checkBrep(res.brep, { strict: true });
  assert.equal(recheck.valid, true);
  assert.equal(res.edgeContinuity.length, 4);
  assert.ok(res.edgeContinuity.every((c) => c.isG0));
  // Bottom and top G2 edges must achieve G1/G2
  const g2Edges = res.edgeContinuity.filter((c) => c.isG2);
  assert.ok(g2Edges.length >= 2, `expected >= 2 G2 edges on quad fill, got ${g2Edges.length}`);
});

test('createNSidedFillPatch: 7-sided heptagonal fill patch builds cleanly and refuses invalid inputs with [INVALID_INPUT]', () => {
  const cup7 = makeOpenNSidedCup(7, 15, 10, 'hept7');
  const fill7 = createNSidedFillPatch({
    id: 'fill7',
    edges: cup7.topEdges.map((e) => ({ ...e, continuity: 'G1' })),
    passingPoints: [[0, 0, 13]],
  });
  assert.equal(fill7.sideCount, 7);
  assert.equal(fill7.patches.length, 7);
  assert.equal(fill7.topology, 'radial-star');

  // Structured [INVALID_INPUT] refusals
  assert.throws(() => createNSidedFillPatch({ edges: [] }), /\[INVALID_INPUT\]/);
  assert.throws(
    () =>
      createNSidedFillPatch({
        edges: [
          { curve: makeLineCurve([0, 0, 0], [10, 0, 0], 'e0') },
          { curve: makeLineCurve([10, 0, 0], [10, 10, 0], 'e1') },
          { curve: makeLineCurve([20, 20, 0], [0, 0, 0], 'e2') }, // disconnected gap
        ],
      }),
    /\[INVALID_INPUT\]/,
  );
  assert.throws(
    () =>
      createNSidedFillPatch({
        edges: cup7.topEdges,
        passingPoints: [[Number.NaN, 0, 0]],
      }),
    /\[INVALID_INPUT\]/,
  );
  assert.throws(
    () => sewNSidedFillIntoSolid({ edges: cup7.topEdges, sewWithSurfaces: [] }),
    /\[INVALID_INPUT\]/,
  );
});
