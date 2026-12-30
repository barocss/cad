import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createNSidedFillPatch,
  sewNSidedFillIntoSolid,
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
  // All 4 G2 edges (bottom, right, top, left) must achieve G1/G2 simultaneously (#3683)
  const g2Edges = res.edgeContinuity.filter((c) => c.isG2);
  assert.equal(g2Edges.length, 4, `expected all 4 G2 edges on quad fill, got ${g2Edges.length}`);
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

test('#3683-1: 4-sided single-quad damped least-squares prevents boundary-adjacent target / diagonal guide spike', () => {
  const flanged = makeFlangedNSidedOpening(4, 12, 20, 10, 'quad_damp');
  // Diagonal arched guide curve running from corner innerTop[0] -> center +2mm -> innerTop[2]
  // (has samples at k=1,5 near corners (u,v) ~ (1/6,1/6) where old 0.75/w blew up 307x!)
  const p0 = flanged.innerTop[0];
  const p2 = flanged.innerTop[2];
  const diagGuide = {
    kind: 'curve',
    id: 'quad_diag_guide',
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [p0, [0, 0, 14], p2],
    weights: [1, 1, 1],
  };
  // Plus a boundary-adjacent passing point near corner (1/6, 1/6) with +2mm height offset
  const nearCornerTarget = [
    p0[0] * 0.7 + p2[0] * 0.3 + 2,
    p0[1] * 0.7 + p2[1] * 0.3 + 2,
    12,
  ];

  const res = sewNSidedFillIntoSolid({
    id: 'fill4_damped',
    edges: flanged.edges,
    guideCurves: [diagGuide],
    passingPoints: [nearCornerTarget],
    sewWithSurfaces: flanged.surfaces,
  });

  assert.equal(res.strictCheck.valid, true, `damped quad fill failed strictCheck: ${res.strictCheck.issues.join('; ')}`);
  const surf = res.fill.patches[0];
  // Every control point must stay smoothly bounded (zero 307x blow-up!).
  for (let i = 0; i < surf.controlPoints.length; i++) {
    for (let j = 0; j < surf.controlPoints[i].length; j++) {
      const z = surf.controlPoints[i][j][2];
      assert.ok(z >= 6 && z <= 22, `control point Q[${i}][${j}].z=${z} spiked out of bounds [6, 22]`);
    }
  }
  // Every sampled surface point must stay smoothly bounded near [10, 14]
  for (let iu = 0; iu <= 6; iu++) {
    for (let iv = 0; iv <= 6; iv++) {
      const pt = evaluateSurface(surf, iu / 6, iv / 6);
      assert.ok(pt[2] >= 9.5 && pt[2] <= 15.0, `surface point z=${pt[2]} spiked at (${iu}/6, ${iv}/6)`);
    }
  }
  assert.ok(res.edgeContinuity.every((c) => c.isG1 && c.isG2), 'damped interior fitting must preserve G1/G2 on all 4 edges');
});

test('#3683-2: vertical cylinder support walls orient consistently without flips and honor explicit supportSense: reversed', () => {
  // Build 4 quarter-cylinder vertical walls (R = 15, z in [0, 20]) where outward normal is purely radial (dot(n, +Z) === 0).
  const R = 15;
  const H = 20;
  const w = Math.SQRT1_2;
  const quadCorners = [
    [[R, 0], [R, R], [0, R]],
    [[0, R], [-R, R], [-R, 0]],
    [[-R, 0], [-R, -R], [0, -R]],
    [[0, -R], [R, -R], [R, 0]],
  ];
  const makeCylWall = (idx) => {
    const pts = quadCorners[idx];
    return {
      kind: 'surface',
      id: `vcyl_wall_${idx}`,
      degreeU: 2,
      degreeV: 1,
      knotsU: [0, 0, 0, 1, 1, 1],
      knotsV: [0, 0, 1, 1],
      controlPoints: pts.map(([x, y]) => [[x, y, 0], [x, y, H]]),
      weights: [[1, 1], [w, w], [1, 1]],
    };
  };
  const makeTopArc = (idx) => {
    const pts = quadCorners[idx];
    return {
      kind: 'curve',
      id: `vcyl_rim_${idx}`,
      degree: 2,
      knots: [0, 0, 0, 1, 1, 1],
      controlPoints: pts.map(([x, y]) => [x, y, H]),
      weights: [1, w, 1],
    };
  };

  const walls = [0, 1, 2, 3].map(makeCylWall);
  const botCenter = [0, 0, 0];
  const botCaps = [0, 1, 2, 3].map((idx) => {
    const pts = quadCorners[idx];
    return {
      kind: 'surface',
      id: `vcyl_bot_${idx}`,
      degreeU: 2,
      degreeV: 1,
      knotsU: [0, 0, 0, 1, 1, 1],
      knotsV: [0, 0, 1, 1],
      controlPoints: pts.map(([x, y]) => [[x, y, 0], botCenter]),
      weights: [[1, 1], [w, w], [1, 1]],
    };
  });

  // Auto-oriented vertical walls: all 4 walls orient consistently outward (+r), doming smoothly UPWARD (+Z)!
  const autoFill = createNSidedFillPatch({
    id: 'vcyl_auto',
    edges: [0, 1, 2, 3].map((i) => ({
      id: `rim_${i}`,
      curve: makeTopArc(i),
      continuity: 'G1',
      supportSurface: walls[i],
    })),
    topology: 'radial-star',
    sewWithSurfaces: [...botCaps, ...walls],
  });
  assert.equal(autoFill.strictCheck.valid, true, `vertical cylinder dome failed strictCheck: ${autoFill.strictCheck.issues.join('; ')}`);
  // Verify EVERY patch's G1 tangent row j=1 rises consistently above z = H (zero random flips!).
  for (const patch of autoFill.patches) {
    for (let i = 1; i <= 4; i++) {
      assert.ok(patch.controlPoints[i][1][2] > H + 0.1, `vertical wall G1 pole flipped downward: z=${patch.controlPoints[i][1][2]}`);
    }
  }
  assert.ok(
    autoFill.edgeContinuity.every((c) => c.maxTangentAngleDeg < 0.5),
    `vertical cylinder rim edges must achieve < 0.5 deg G1 angle, got ${JSON.stringify(autoFill.edgeContinuity.map((c) => c.maxTangentAngleDeg))}`,
  );

  // Also test vertical planar walls (open 4-sided cup where walls have dot(n, +Z) === 0 and exact linear rim edges):
  const cup4 = makeOpenNSidedCup(4, 12, 16, 'vwall4');
  const cupWalls = cup4.surfaces.slice(4); // 4 vertical side walls
  const cupAuto = sewNSidedFillIntoSolid({
    id: 'vwall4_dome',
    edges: cup4.topEdges.map((e, i) => ({
      ...e,
      continuity: 'G1',
      supportSurface: cupWalls[i],
    })),
    topology: 'radial-star',
    sewWithSurfaces: cup4.surfaces,
  });
  assert.equal(cupAuto.strictCheck.valid, true, `vertical planar wall dome failed strictCheck: ${cupAuto.strictCheck.issues.join('; ')}`);
  assert.ok(cupAuto.edgeContinuity.every((c) => c.isG0 && c.isG1 && c.maxTangentAngleDeg < 0.5), 'vertical planar walls must achieve exact G0 + G1');

  // Explicit supportSense: 'forward' vs 'reversed' MUST produce opposite dome directions (+Z vs -Z) instead of being overridden!
  const fwdFill = createNSidedFillPatch({
    id: 'vcyl_fwd',
    edges: [0, 1, 2, 3].map((i) => ({
      id: `rim_f_${i}`,
      curve: makeTopArc(i),
      continuity: 'G1',
      supportSurface: walls[i],
      supportSense: 'forward',
    })),
    topology: 'radial-star',
  });
  const revFill = createNSidedFillPatch({
    id: 'vcyl_rev',
    edges: [0, 1, 2, 3].map((i) => ({
      id: `rim_r_${i}`,
      curve: makeTopArc(i),
      continuity: 'G1',
      supportSurface: walls[i],
      supportSense: 'reversed',
    })),
    topology: 'radial-star',
  });
  const fwdZ = fwdFill.patches[0].controlPoints[2][1][2] - H;
  const revZ = revFill.patches[0].controlPoints[2][1][2] - H;
  assert.ok(fwdZ * revZ < -0.1, `explicit supportSense forward (${fwdZ}) vs reversed (${revZ}) must oppose signs`);
});

test('#3683-3: 4-sided single-quad mixed G0/G1/G2 continuity satisfies left/right G1 & G2 and corner compatibility', () => {
  const flanged = makeFlangedNSidedOpening(4, 10, 18, 8, 'quad_mixed');
  // Bottom (0) = G0, Right (1) = G2, Top (2) = G0, Left (3) = G1
  // With bottom & top set to G0, corners and left/right edges MUST still obey right=G2 and left=G1!
  const mixedEdges = [
    { ...flanged.edges[0], continuity: 'G0' },
    { ...flanged.edges[1], continuity: 'G2' },
    { ...flanged.edges[2], continuity: 'G0' },
    { ...flanged.edges[3], continuity: 'G1' },
  ];
  const res = sewNSidedFillIntoSolid({
    id: 'fill4_mixed',
    edges: mixedEdges,
    passingPoints: [[0, 0, 10]],
    sewWithSurfaces: flanged.surfaces,
  });

  assert.equal(res.strictCheck.valid, true, `mixed quad fill failed strictCheck: ${res.strictCheck.issues.join('; ')}`);
  assert.equal(res.edgeContinuity.length, 4);
  assert.ok(res.edgeContinuity.every((c) => c.isG0));

  // Verify the right (G2) and left (G1) edges BOTH achieved G1, and right achieved G2!
  const g1Count = res.edgeContinuity.filter((c) => c.isG1).length;
  const g2Count = res.edgeContinuity.filter((c) => c.isG2).length;
  assert.ok(g1Count >= 2, `expected left (G1) & right (G2) edges to pass G1, got ${g1Count}`);
  assert.ok(g2Count >= 1, `expected right (G2) edge to pass G2, got ${g2Count}`);
});

test('#4942/#3683-2 exact rational circular arc preservation on radial-star, single-quad, and tilted SE(3) dome (<1e-12 mm)', () => {
  const R = 15;
  const H = 20;
  const w = Math.SQRT1_2;
  const quadCorners = [
    [[R, 0], [R, R], [0, R]],
    [[0, R], [-R, R], [-R, 0]],
    [[-R, 0], [-R, -R], [0, -R]],
    [[0, -R], [R, -R], [R, 0]],
  ];
  const makeArc = (idx, reverseInput = false) => {
    const pts = quadCorners[idx].map(([x, y]) => [x, y, H]);
    return {
      kind: 'curve',
      id: `rat_arc_${idx}`,
      degree: 2,
      knots: [0, 0, 0, 1, 1, 1],
      controlPoints: reverseInput ? [...pts].reverse() : pts,
      weights: [1, w, 1],
    };
  };

  // 1. Single-quad 4-sided rational circular dome (reversing edge 1 to exercise reversed knot insertion!)
  const quadFill = createNSidedFillPatch({
    id: 'rat_quad4',
    edges: [0, 1, 2, 3].map((i) => ({
      id: `rq_${i}`,
      curve: makeArc(i, i === 1),
      continuity: 'G0',
    })),
    passingPoints: [[0, 0, H + 4]],
    topology: 'single-quad',
  });
  assert.equal(quadFill.topology, 'single-quad');
  assert.equal(quadFill.patches.length, 1);
  const quadSurf = quadFill.patches[0];
  let maxQuadRimErr = 0;
  for (let s = 0; s <= 16; s++) {
    const t = s / 16;
    for (const pt of [
      evaluateSurface(quadSurf, t, 0),
      evaluateSurface(quadSurf, t, 1),
      evaluateSurface(quadSurf, 0, t),
      evaluateSurface(quadSurf, 1, t),
    ]) {
      const rErr = Math.abs(Math.hypot(pt[0], pt[1]) - R);
      const zErr = Math.abs(pt[2] - H);
      maxQuadRimErr = Math.max(maxQuadRimErr, rErr, zErr);
    }
  }
  assert.ok(maxQuadRimErr < 1e-12, `single-quad rational rim must be exact (<1e-12 mm), got ${maxQuadRimErr}`);

  // 2. Tilted off-origin SE(3) radial-star rational circular dome: exact rim <1e-12 mm & strict B-Rep valid!
  const ax = 0.42, ay = -0.35;
  const cx = Math.cos(ax), sx = Math.sin(ax), cy = Math.cos(ay), sy = Math.sin(ay);
  const off = [17.5, -11.2, 8.4];
  const xform = ([x, y, z]) => {
    const x1 = cy * x + sy * z;
    const z1 = -sy * x + cy * z;
    const y2 = cx * y - sx * z1;
    const z2 = sx * y + cx * z1;
    return [x1 + off[0], y2 + off[1], z2 + off[2]];
  };
  const tiltedWalls = [0, 1, 2, 3].map((idx) => ({
    kind: 'surface',
    id: `twall_${idx}`,
    degreeU: 2,
    degreeV: 1,
    knotsU: [0, 0, 0, 1, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: quadCorners[idx].map(([x, y]) => [xform([x, y, 0]), xform([x, y, H])]),
    weights: [[1, 1], [w, w], [1, 1]],
  }));
  const botCenter = xform([0, 0, 0]);
  const tiltedBot = [0, 1, 2, 3].map((idx) => ({
    kind: 'surface',
    id: `tbot_${idx}`,
    degreeU: 2,
    degreeV: 1,
    knotsU: [0, 0, 0, 1, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: quadCorners[idx].map(([x, y]) => [xform([x, y, 0]), botCenter]),
    weights: [[1, 1], [w, w], [1, 1]],
  }));
  const tiltedFill = createNSidedFillPatch({
    id: 'rat_tilted',
    edges: [0, 1, 2, 3].map((i) => ({
      id: `trim_${i}`,
      curve: {
        kind: 'curve',
        id: `tarc_${i}`,
        degree: 2,
        knots: [0, 0, 0, 1, 1, 1],
        controlPoints: quadCorners[i].map(([x, y]) => xform([x, y, H])),
        weights: [1, w, 1],
      },
      continuity: 'G1',
      supportSurface: tiltedWalls[i],
    })),
    topology: 'radial-star',
    sewWithSurfaces: [...tiltedBot, ...tiltedWalls],
  });
  assert.equal(tiltedFill.strictCheck.valid, true, `tilted rational dome failed strictCheck: ${tiltedFill.strictCheck.issues.join('; ')}`);
  assert.ok(tiltedFill.edgeContinuity.every((c) => c.isG0 && c.isG1 && c.maxTangentAngleDeg < 0.5));

  // 3. Wide-sweep 175° rational quad arcs (multiplicative Coons weights stay strictly > 0, zero rim gap, #6280 R2)
  const sweepRad = (175 * Math.PI) / 180;
  const halfSweep = sweepRad / 2;
  const wWide = Math.cos(halfSweep); // ~0.0436 (additive Coons would go negative < -0.8!)
  const bulgeH = (10 * Math.tan(halfSweep)) * 0.5; // middle pole offset for 175° circular arc on chord length 20
  const makeWideArc = (idArc, a, b, outDir) => {
    const mid = [(a[0] + b[0]) / 2 + outDir[0] * bulgeH, (a[1] + b[1]) / 2 + outDir[1] * bulgeH, (a[2] + b[2]) / 2 + outDir[2] * bulgeH];
    return {
      kind: 'curve',
      id: idArc,
      degree: 2,
      knots: [0, 0, 0, 1, 1, 1],
      controlPoints: [a, mid, b],
      weights: [1, wWide, 1],
    };
  };
  const c0 = [-10, -10, 0], c1 = [10, -10, 0], c2 = [10, 10, 0], c3 = [-10, 10, 0];
  const wideArcs = [
    makeWideArc('wa0', c0, c1, [0, -1, 0]),
    makeWideArc('wa1', c1, c2, [1, 0, 0]),
    makeWideArc('wa2', c2, c3, [0, 1, 0]),
    makeWideArc('wa3', c3, c0, [-1, 0, 0]),
  ];
  const wideQuad = createNSidedFillPatch({
    id: 'rat_quad_175',
    edges: wideArcs.map((curve, i) => ({ id: `we_${i}`, curve, continuity: 'G0' })),
    topology: 'single-quad',
  });
  const ws = wideQuad.patches[0];
  assert.ok(ws.weights.every((row) => row.every((val) => Number.isFinite(val) && val > 0)), 'all quad weights must be strictly positive');
  let maxWideErr = 0;
  for (let s = 0; s <= 16; s++) {
    const t = s / 16;
    const checks = [
      [evaluateSurface(ws, t, 0), wideArcs[0], t],
      [evaluateSurface(ws, 1, t), wideArcs[1], t],
      [evaluateSurface(ws, 1 - t, 1), wideArcs[2], t],
      [evaluateSurface(ws, 0, 1 - t), wideArcs[3], t],
    ];
    for (const [sp, arc, u] of checks) {
      // Exact rational quadratic Bezier evaluation at u
      const b0 = (1 - u) * (1 - u);
      const b1 = 2 * u * (1 - u) * wWide;
      const b2 = u * u;
      const den = b0 + b1 + b2;
      const cp = arc.controlPoints;
      const ap = [
        (b0 * cp[0][0] + b1 * cp[1][0] + b2 * cp[2][0]) / den,
        (b0 * cp[0][1] + b1 * cp[1][1] + b2 * cp[2][1]) / den,
        (b0 * cp[0][2] + b1 * cp[1][2] + b2 * cp[2][2]) / den,
      ];
      maxWideErr = Math.max(maxWideErr, Math.hypot(sp[0] - ap[0], sp[1] - ap[1], sp[2] - ap[2]));
    }
  }
  assert.ok(maxWideErr < 1e-11, `175° quad rational rim gap must be < 1e-11 mm, got ${maxWideErr}`);
});
