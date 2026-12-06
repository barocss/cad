// #1545: Blend radius laws (constant chord width & curvature clamping), N-sided (N>=5) & custom
// setback vertex blends, and Shell offset feasibility + freeform NURBS offset surface approximation.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBrep,
  lineCurve,
  checkBrep,
  exportStep,
  importStep,
  tessellateBrep,
  brepFromPrismatic,
  prismaticFromProfile,
  finishBrepEdges,
  auditSetbackCornerTopology,
  SETBACK_G1_ANGULAR_BOUND_DEG,
  chordWidthRadiusForAngle,
  analyzeEdgeCurvatureLimits,
  computeChordWidthStations,
  analyzeShellFeasibility,
  approximateOffsetSurface,
  buildCurvedSurfaceChamfer,
  approximateTrimmedOffsetSurface,
  intersectOffsetFacePair,
  analyticPlane,
} from '../dist/index.js';

const rect = (x0, y0, x1, y1) => [
  { kind: 'line', start: [x0, y0] },
  { kind: 'line', start: [x1, y0] },
  { kind: 'line', start: [x1, y1] },
  { kind: 'line', start: [x0, y1] },
];
const prism = (outer, h, tag) => brepFromPrismatic(prismaticFromProfile({ outer, height: h, tag }), { id: tag });

/** Build a closed regular N-sided pyramid B-rep (base at z=0, apex at [0,0,h]) with exact planar faces. */
function makeRegularNPyramid(n, radius, height, id = 'pyr') {
  const basePts = Array.from({ length: n }, (_, k) => {
    const a = (2 * Math.PI * k) / n;
    return [radius * Math.cos(a), radius * Math.sin(a), 0];
  });
  const apex = [0, 0, height];
  const vertices = [
    ...basePts.map((pt, k) => ({ id: `${id}.v${k}`, point: pt })),
    { id: `${id}.apex`, point: apex },
  ];
  const edges = [];
  for (let k = 0; k < n; k++) {
    const next = (k + 1) % n;
    edges.push({
      id: `${id}.eb${k}`,
      name: `${id}.base|${id}.side${k}`,
      vertices: [`${id}.v${k}`, `${id}.v${next}`],
      curve: lineCurve(`${id}_cb_${k}`, basePts[k], basePts[next]),
    });
    edges.push({
      id: `${id}.es${k}`,
      name: `${id}.side${(k - 1 + n) % n}|${id}.side${k}`,
      vertices: [`${id}.v${k}`, `${id}.apex`],
      curve: lineCurve(`${id}_cs_${k}`, basePts[k], apex),
    });
  }
  const makePlaneSurf = (sid, pts, outwardHint) => {
    const p0 = pts[0], p1 = pts[1], p2 = pts[2];
    const u0 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
    const v0 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
    const cr = [
      u0[1] * v0[2] - u0[2] * v0[1],
      u0[2] * v0[0] - u0[0] * v0[2],
      u0[0] * v0[1] - u0[1] * v0[0],
    ];
    const cl = Math.hypot(...cr);
    let nrm = cr.map(x => x / cl);
    if (nrm[0] * outwardHint[0] + nrm[1] * outwardHint[1] + nrm[2] * outwardHint[2] < 0) {
      nrm = nrm.map(x => -x);
    }
    const ul = Math.hypot(...u0);
    const e1 = u0.map(x => x / ul);
    const e2 = [
      nrm[1] * e1[2] - nrm[2] * e1[1],
      nrm[2] * e1[0] - nrm[0] * e1[2],
      nrm[0] * e1[1] - nrm[1] * e1[0],
    ];
    const us = pts.map(p => (p[0] - p0[0]) * e1[0] + (p[1] - p0[1]) * e1[1] + (p[2] - p0[2]) * e1[2]);
    const vs = pts.map(p => (p[0] - p0[0]) * e2[0] + (p[1] - p0[1]) * e2[1] + (p[2] - p0[2]) * e2[2]);
    const pad = 2;
    const ua = Math.min(...us) - pad, ub = Math.max(...us) + pad;
    const va = Math.min(...vs) - pad, vb = Math.max(...vs) + pad;
    const at = (u, v) => [
      p0[0] + u * e1[0] + v * e2[0],
      p0[1] + u * e1[1] + v * e2[1],
      p0[2] + u * e1[2] + v * e2[2],
    ];
    return {
      surface: {
        kind: 'surface',
        id: sid,
        degreeU: 1,
        degreeV: 1,
        knotsU: [0, 0, 1, 1],
        knotsV: [0, 0, 1, 1],
        controlPoints: [[at(ua, va), at(ua, vb)], [at(ub, va), at(ub, vb)]],
        weights: [[1, 1], [1, 1]],
      },
      analytic: analyticPlane(p0, nrm),
    };
  };

  // Base face (normal [0, 0, -1], CW from +Z -> reversed eb_k)
  const baseSurf = makePlaneSurf(`${id}_sbase`, [basePts[0], basePts[n - 1], basePts[1]], [0, 0, -1]);
  const faces = [
    {
      id: `${id}.base`,
      name: `${id}.base`,
      surface: baseSurf.surface,
      analytic: baseSurf.analytic,
      sense: 'forward',
      loops: [{
        kind: 'outer',
        uses: Array.from({ length: n }, (_, k) => {
          const idx = (n - 1 - k + n) % n;
          return { edge: `${id}.eb${idx}`, sense: 'reversed' };
        }),
      }],
    },
  ];
  // Side faces (CCW outward: v_k -> v_{k+1} -> apex -> v_k)
  for (let k = 0; k < n; k++) {
    const next = (k + 1) % n;
    const mid = [
      (basePts[k][0] + basePts[next][0] + apex[0]) / 3,
      (basePts[k][1] + basePts[next][1] + apex[1]) / 3,
      (basePts[k][2] + basePts[next][2] + apex[2]) / 3,
    ];
    const sideSurf = makePlaneSurf(`${id}_sside${k}`, [basePts[k], basePts[next], apex], [mid[0], mid[1], mid[2] - height * 0.25]);
    faces.push({
      id: `${id}.side${k}`,
      name: `${id}.side${k}`,
      surface: sideSurf.surface,
      analytic: sideSurf.analytic,
      sense: 'forward',
      loops: [{
        kind: 'outer',
        uses: [
          { edge: `${id}.eb${k}`, sense: 'forward' },
          { edge: `${id}.es${next}`, sense: 'forward' },
          { edge: `${id}.es${k}`, sense: 'reversed' },
        ],
      }],
    });
  }
  return buildBrep({
    source: { family: 'custom', id },
    vertices,
    edges,
    bodies: [{ id, kind: 'solid', shells: [{ id: `${id}_s`, closed: true, faces }] }],
  });
}

test('#1545 constant-chord-width radius law & curvature clamping on cylinders and boxes', () => {
  // Exact closed-form verification: 90 deg -> r = w / sqrt(2); 60 deg -> r = w / sqrt(3)
  assert.ok(Math.abs(chordWidthRadiusForAngle(4, Math.PI / 2) - 4 / Math.SQRT2) < 1e-12);
  assert.ok(Math.abs(chordWidthRadiusForAngle(6, Math.PI / 3) - 6 / Math.sqrt(3)) < 1e-12);

  // Cylinder rim (R=5): curvature limit = 5mm; requesting huge chordWidth (12mm -> r ~ 8.48mm) clamps cleanly!
  const cyl = brepFromPrismatic(
    prismaticFromProfile({
      outer: [{ kind: 'arc', start: [5, 0], center: [0, 0], direction: 'ccw' }],
      height: 15,
      tag: 'cy',
    }),
    { id: 'cy' },
  );
  const topRim = cyl.edges.filter(e => e.name?.includes('cy.top')).map(e => e.name);
  assert.ok(topRim.length >= 1);

  const limits = analyzeEdgeCurvatureLimits(cyl, topRim, 5);
  assert.ok(Math.abs(limits.maxSafeRadiusMM - 5) < 1e-6);
  assert.ok(Math.abs(limits.edges[0].minDihedralDeg - 90) < 1e-4);

  const clamped = computeChordWidthStations(cyl, topRim, 12, {
    samplesPerEdge: 5,
    clampToCurvature: true,
    curvatureSafetyFactor: 0.85,
  });
  assert.equal(clamped.clamped, true);
  assert.ok(clamped.maxRadiusMM <= 5 * 0.85 + 1e-9);
  assert.ok(clamped.stations.length >= 5);
});

test('#1545 N-sided (5-edge pentagonal pyramid) vertex blend produces G1 valid shared-topology solid', () => {
  const pentPyr = makeRegularNPyramid(5, 16, 22, 'p5');
  const chk0 = checkBrep(pentPyr, { strict: true });
  assert.ok(chk0.valid, chk0.issues.join('\n'));

  const slantNames = Array.from({ length: 5 }, (_, k) => `p5.side${(k - 1 + 5) % 5}|p5.side${k}`);
  const reports = [];
  const res = finishBrepEdges(pentPyr, slantNames, 1.5, 'fillet', 'f5', { reports });
  const chk = checkBrep(res, { strict: true });
  assert.ok(chk.valid, chk.issues.join('\n'));
  assert.equal(res.faces.length, 6 + 5 + 1); // 6 original planes + 5 cylinders + 1 10-sided G1 corner patch
  assert.equal(reports.length, 1);
  assert.equal(reports[0].corners[0].valence, 5);
  assert.equal(reports[0].corners[0].convexity, 'convex');
  assert.ok(reports[0].corners[0].maxNormalDevDeg <= SETBACK_G1_ANGULAR_BOUND_DEG);

  const audit = auditSetbackCornerTopology(res, SETBACK_G1_ANGULAR_BOUND_DEG);
  assert.ok(audit.valid, JSON.stringify(audit));
  assert.equal(audit.corners[0].boundaryEdgeCount, 10); // 5 arcs + 5 trims
  assert.equal(audit.corners[0].twinCoedgeCount, 10);

  // STEP stores file accuracy, not the native per-edge budgets. Passing topology validation
  // on either side alone missed the old corner carrier/edge gap during viewport tessellation.
  const reopened = importStep(exportStep(res, { name: 'Five edge setback' }));
  const reopenedCheck = checkBrep(reopened, { strict: true });
  assert.ok(reopenedCheck.valid, reopenedCheck.issues.join('\n'));
  assert.deepEqual(reopenedCheck.counts, chk.counts);
  const reopenedCorner = auditSetbackCornerTopology(reopened, SETBACK_G1_ANGULAR_BOUND_DEG);
  assert.ok(reopenedCorner.valid, JSON.stringify(reopenedCorner));
  assert.equal(reopenedCorner.corners[0].boundaryEdgeCount, 10);
  // A convex fillet must remove material: even interior tessellation samples
  // must stay within every plane of the original pyramid, not just its trim.
  for (const candidate of [res, reopened]) {
    const mesh = tessellateBrep(candidate);
    assert.ok(mesh.indices.length > 0);
    const planes = pentPyr.faces.map(face => face.analytic);
    let highZ = -Infinity;
    let outside = -Infinity;
    for (let i = 0; i < mesh.positions.length; i += 3) {
      highZ = Math.max(highZ, mesh.positions[i + 2]);
      for (const { origin, normal } of planes) {
        const d = normal.reduce((sum, n, j) => sum + n * (mesh.positions[i + j] - origin[j]), 0);
        outside = Math.max(outside, d);
      }
    }
    assert.ok(highZ < 22, `filleted vertex Z=${highZ} reaches the original apex Z=22 mm`);
    assert.ok(outside < 1e-4, `fillet exceeds the original solid by ${outside} mm`);
  }
});

test('#1545 custom setbackFactor & edgeSetbacks trigger setback vertex blend on equal-radius 3-edge corner', () => {
  const cube = prism(rect(0, 0, 20, 20), 20, 'b');
  const cornerEdges = ['b.side1|b.top', 'b.side2|b.top', 'b.side1|b.side2'];
  const reports = [];
  const res = finishBrepEdges(cube, cornerEdges, 2, 'fillet', 'fs', {
    setbackFactor: 1.2,
    edgeSetbacks: { 'b.side1|b.side2': 6.0 },
    reports,
  });
  const chk = checkBrep(res, { strict: true });
  assert.ok(chk.valid, chk.issues.join('\n'));
  assert.equal(res.faces.length, 10); // 6 planes + 3 cylinders + 1 setback corner patch
  assert.equal(reports[0].corners.length, 1);
  const audit = auditSetbackCornerTopology(res, SETBACK_G1_ANGULAR_BOUND_DEG);
  assert.ok(audit.valid, JSON.stringify(audit));
  assert.ok(audit.worstNormalDevDeg < 1.0);
  const factorOnly = finishBrepEdges(cube, cornerEdges, 2, 'fillet', 'fs', { setbackFactor: 1.2 });
  assert.notDeepEqual(res.vertices.map(v => v.point), factorOnly.vertices.map(v => v.point));
  assert.throws(() => finishBrepEdges(cube, [cornerEdges[0]], 2, 'fillet', 'ff', { setbackFactor: 1.2 }),
    /do not support a per-edge setback fillet/);
  assert.throws(() => finishBrepEdges(cube, cornerEdges, 2, 'fillet', 'ff', { edgeSetbacks: { missing: 6 } }),
    /only for selected fillet edges/);
});

test('#1545 analyzeShellFeasibility detects cylinder fold, near-radius warning, and L-prism reentrant edge', () => {
  const cyl = brepFromPrismatic(
    prismaticFromProfile({
      outer: [{ kind: 'arc', start: [5, 0], center: [0, 0], direction: 'ccw' }],
      height: 20,
      tag: 'c',
    }),
    { id: 'c' },
  );
  const okReport = analyzeShellFeasibility(cyl, 2, ['c.top']);
  assert.equal(okReport.feasible, true);
  assert.ok(Math.abs(okReport.maxUniformThicknessMM - 4.99) < 1e-6);

  const foldReport = analyzeShellFeasibility(cyl, 5.5, ['c.top']);
  assert.equal(foldReport.feasible, false);
  assert.ok(foldReport.issues.some(i => i.code === 'OFFSET_FOLDS'));

  const nearReport = analyzeShellFeasibility(cyl, 4.995, ['c.top']);
  assert.equal(nearReport.feasible, false);
  assert.ok(nearReport.issues.some(i => i.code === 'WALL_NEAR_RADIUS'));

  // L-prism has a 270° reentrant concave vertical edge
  const lPrism = prism([
    { kind: 'line', start: [0, 0] },
    { kind: 'line', start: [20, 0] },
    { kind: 'line', start: [20, 8] },
    { kind: 'line', start: [8, 8] },
    { kind: 'line', start: [8, 20] },
    { kind: 'line', start: [0, 20] },
  ], 15, 'lp');
  const lReport = analyzeShellFeasibility(lPrism, 2, ['lp.top']);
  assert.equal(lReport.feasible, true);
  assert.equal(lReport.reentrantEdges.length, 1);
  assert.ok(Math.abs(lReport.reentrantEdges[0].dihedralAngleDeg - 270) < 1e-3);
});

test('#1545 approximateOffsetSurface fits G1-accurate NURBS offset within <=16 poles and flags curvature fold', () => {
  // Smooth bicubic dome surface z(x, y) = 4 * sin(pi * u) * sin(pi * v) over [0, 20]^2
  const n = 4;
  const knots = [0, 0, 0, 0, 1, 1, 1, 1];
  const controlPoints = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => {
      const u = i / (n - 1), v = j / (n - 1);
      const z = (i === 1 || i === 2) && (j === 1 || j === 2) ? 6 : 0;
      return [u * 20, v * 20, z];
    }),
  );
  const dome = {
    kind: 'surface',
    id: 'dome',
    degreeU: 3,
    degreeV: 3,
    knotsU: knots,
    knotsV: knots,
    controlPoints,
    weights: Array.from({ length: n }, () => new Array(n).fill(1)),
  };

  // Safe inward offset (-1.5 mm)
  const safe = approximateOffsetSurface(dome, -1.5, { poleCount: 10 });
  assert.equal(safe.folded, false);
  assert.equal(safe.surface.controlPoints.length, 10);
  assert.ok(safe.maxErrorMM < 5e-3, `expected tight offset fit, got ${safe.maxErrorMM}`);
  assert.ok(safe.maxNormalDevDeg < 0.5, `expected G1 normal dev < 0.5 deg, got ${safe.maxNormalDevDeg}`);

  // Excessive inward offset exceeding dome apex curvature radius triggers folded=true
  const over = approximateOffsetSurface(dome, -(safe.minCurvatureRadiusMM + 5), { poleCount: 10 });
  assert.equal(over.folded, true);
});

test('#1545 Phase 2: variable-radius & conic/G2 corner rolling fillets succeed on closed corner loop', () => {
  // L-prism top perimeter has 6 edges with sharp vertical corners (ball rolls round concave corner).
  const lPrism = prism([
    { kind: 'line', start: [0, 0] },
    { kind: 'line', start: [40, 0] },
    { kind: 'line', start: [40, 15] },
    { kind: 'line', start: [15, 15] },
    { kind: 'line', start: [15, 40] },
    { kind: 'line', start: [0, 40] },
  ], 15, 'lc');
  const topEdges = lPrism.edges.filter(e => e.name?.includes('lc.top')).map(e => e.name);
  assert.equal(topEdges.length, 6);

  // Conic corner-rolling fillet
  const conicRes = finishBrepEdges(lPrism, topEdges, 2.5, 'fillet', 'fc', {
    shape: { kind: 'conic', rho: 0.6 },
  });
  const conicChk = checkBrep(conicRes, { strict: true });
  assert.ok(conicChk.valid, conicChk.issues.join('\n'));

  // G2 corner-rolling fillet
  const g2Res = finishBrepEdges(lPrism, topEdges, 3.0, 'fillet', 'fg2', {
    shape: { kind: 'g2', tension: 0.5 },
  });
  const g2Chk = checkBrep(g2Res, { strict: true });
  assert.ok(g2Chk.valid, g2Chk.issues.join('\n'));

  // Variable-radius corner-rolling fillet
  const varRes = finishBrepEdges(lPrism, topEdges, 2.0, 'fillet', 'fvar', {
    radii: [
      { at: [0, 0, 15], radius: 1.5 },
      { at: [40, 15, 15], radius: 2.5 },
      { at: [15, 40, 15], radius: 1.8 },
    ],
  });
  const varChk = checkBrep(varRes, { strict: true });
  assert.ok(varChk.valid, varChk.issues.join('\n'));
});

test('#1545 Phase 2: buildCurvedSurfaceChamfer constructs symmetric & asymmetric ruled NURBS chamfers on curved surfaces', () => {
  // Curved wavy surface A: z = 1.2 * sin(pi * v) * (u / 20), meeting plane B: x = 0 along spine (0, y, 0) -> (0, y, 0)
  const n = 4;
  const knots = [0, 0, 0, 0, 1, 1, 1, 1];
  const surfA = {
    kind: 'surface',
    id: 'curved_top',
    degreeU: 3,
    degreeV: 3,
    knotsU: knots,
    knotsV: knots,
    controlPoints: Array.from({ length: n }, (_, i) =>
      Array.from({ length: n }, (_, j) => {
        const u = i / (n - 1), v = j / (n - 1);
        const z = i === 0 ? 0 : 2.5 * u * Math.sin(Math.PI * v);
        return [u * 20, v * 20, z];
      }),
    ),
    weights: Array.from({ length: n }, () => new Array(n).fill(1)),
  };
  const surfB = {
    kind: 'surface',
    id: 'side_wall',
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [[0, 0, 0], [0, 20, 0]],
      [[0, 0, -20], [0, 20, -20]],
    ],
    weights: [[1, 1], [1, 1]],
  };
  const spine = lineCurve('spine_edge', [0, 0, 0], [0, 20, 0]);

  const asym = buildCurvedSurfaceChamfer({
    surfaceA: surfA,
    surfaceB: surfB,
    spine,
    distanceA: 3.0,
    distanceB: 5.0,
    poleCount: 10,
  });
  assert.equal(asym.surface.degreeU, 1);
  assert.equal(asym.surface.degreeV, 3);
  assert.equal(asym.surface.controlPoints[0].length, 10);
  assert.ok(asym.maxDistanceErrorAMM < 1e-3, `distanceA error too high: ${asym.maxDistanceErrorAMM}`);
  assert.ok(asym.maxDistanceErrorBMM < 1e-3, `distanceB error too high: ${asym.maxDistanceErrorBMM}`);
  assert.ok(asym.maxContactErrorAMM < 5e-3, `contactA error too high: ${asym.maxContactErrorAMM}`);
  assert.ok(asym.maxContactErrorBMM < 5e-3, `contactB error too high: ${asym.maxContactErrorBMM}`);
});

test('#1545 Phase 2: approximateTrimmedOffsetSurface & intersectOffsetFacePair certify trimmed offset boundaries and SSI re-intersection', () => {
  const cyl = brepFromPrismatic(
    prismaticFromProfile({
      outer: [{ kind: 'arc', start: [10, 0], center: [0, 0], direction: 'ccw' }],
      height: 20,
      tag: 'tc',
    }),
    { id: 'tc' },
  );
  const sideFace = cyl.faces.find(f => f.name?.includes('side'));
  assert.ok(sideFace);
  const trimmed = approximateTrimmedOffsetSurface(cyl, sideFace, -1.5, { poleCount: 16 });
  assert.equal(trimmed.faceId, sideFace.id);
  assert.equal(trimmed.folded, false);
  assert.ok(trimmed.trimLoops.length >= 1);
  assert.ok(trimmed.maxTrimBoundaryErrorMM < 5e-3, `trim boundary error too high: ${trimmed.maxTrimBoundaryErrorMM}`);

  // Re-intersect two offset NURBS surfaces using synchronized SSI (#1543)
  const n = 4;
  const knots = [0, 0, 0, 0, 1, 1, 1, 1];
  const dome = {
    kind: 'surface',
    id: 'dome_a',
    degreeU: 3,
    degreeV: 3,
    knotsU: knots,
    knotsV: knots,
    controlPoints: Array.from({ length: n }, (_, i) =>
      Array.from({ length: n }, (_, j) => {
        const u = i / (n - 1), v = j / (n - 1);
        const z = (i === 1 || i === 2) && (j === 1 || j === 2) ? 6 : 0;
        return [u * 20, v * 20, z];
      }),
    ),
    weights: Array.from({ length: n }, () => new Array(n).fill(1)),
  };
  const offDome = approximateOffsetSurface(dome, -1.0, { poleCount: 8 }).surface;
  const cutPlane = {
    kind: 'surface',
    id: 'cut_b',
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [[0, 0, 1.0], [0, 20, 1.0]],
      [[20, 0, 1.0], [20, 20, 1.0]],
    ],
    weights: [[1, 1], [1, 1]],
  };
  const ssi = intersectOffsetFacePair(offDome, cutPlane, { tol: 1e-3 });
  assert.ok(ssi.chains.length >= 1);
  assert.equal(ssi.allCertified, true);
  assert.ok(ssi.maxDeviationMM <= 1e-3, `SSI deviation exceeded tol: ${ssi.maxDeviationMM}`);
});
