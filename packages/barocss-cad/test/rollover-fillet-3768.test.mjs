import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeFilletOverflow,
  checkBrep,
  revolveProfile,
  transformBrep,
} from '../dist/index.js';
import { computeCircularArcSpanRad } from '../dist/blend/rollover-fillet.js';

const DEG = Math.PI / 180;

/**
 * Revolved flange/spool whose concave toroidal neck arc straddles the ±π branch cut:
 * center at (R_major, 0), radius rArc, spanning from +170° through ±180° to -170° (true arc span = 20°).
 * Exact meridian arc length = rArc * (20° * π / 180) ≈ 3.490659 mm (for rArc = 10 mm).
 */
function makeBranchCutToroidalSpool(majorR = 30, rArc = 10, halfSpanDeg = 10, id = 'spool') {
  const thBot = (-180 + halfSpanDeg) * DEG; // -170°
  const thTop = (180 - halfSpanDeg) * DEG; // +170°
  const rhoEnd = majorR + rArc * Math.cos(thTop); // ~20.1519 mm
  const yBot = rArc * Math.sin(thBot); // ~-1.7365 mm
  const yTop = rArc * Math.sin(thTop); // ~+1.7365 mm
  const outerR = majorR + 8; // 38 mm flange outer radius
  const capHalfH = Math.abs(yTop) + 8; // ~9.7365 mm

  return revolveProfile({
    id,
    profile: [
      { kind: 'line', start: [0, -capHalfH] },
      { kind: 'line', start: [outerR, -capHalfH] },
      { kind: 'line', start: [outerR, yBot] },
      // Concave neck arc centered at (majorR, 0) from (rhoEnd, yBot) (-170°) through (majorR - rArc, 0) (±180°) to (rhoEnd, yTop) (+170°)
      { kind: 'arc', start: [rhoEnd, yBot], center: [majorR, 0], direction: 'cw' },
      { kind: 'line', start: [rhoEnd, yTop] },
      { kind: 'line', start: [outerR, yTop] },
      { kind: 'line', start: [outerR, capHalfH] },
      { kind: 'line', start: [0, capHalfH] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
}

test('1. #3768: computeCircularArcSpanRad computes exact ±π-safe and 0/2π-safe minimal circular angular span', () => {
  // ±π branch-cut crossing: -170° .. ±180° .. +170° => exact 20° (0.349066 rad), NOT 340° / π!
  const crossPi = [-170, -175, 180, -180, 175, 170].map(d => d * DEG);
  assert.ok(
    Math.abs(computeCircularArcSpanRad(crossPi) - 20 * DEG) < 1e-12,
    `expected 20 deg, got ${computeCircularArcSpanRad(crossPi) / DEG} deg`,
  );

  // 0 / 2π branch-cut crossing: -10° .. 0° .. +10° => exact 20°
  const crossZero = [-10, -5, 0, 5, 10].map(d => d * DEG);
  assert.ok(Math.abs(computeCircularArcSpanRad(crossZero) - 20 * DEG) < 1e-12);

  // Standard interior arc: 20° .. 80° => exact 60°
  const interior = [20, 40, 60, 80].map(d => d * DEG);
  assert.ok(Math.abs(computeCircularArcSpanRad(interior) - 60 * DEG) < 1e-12);

  // Major arc (> 180°): 240° spanning +60° -> 180° -> -60° across ±π
  const majorArc = [60, 120, 180, -120, -60].map(d => d * DEG);
  assert.ok(
    Math.abs(computeCircularArcSpanRad(majorArc) - 240 * DEG) < 1e-12,
    `expected 240 deg major arc, got ${computeCircularArcSpanRad(majorArc) / DEG} deg`,
  );

  // Degenerate & non-finite inputs
  assert.equal(computeCircularArcSpanRad([]), 0);
  assert.equal(computeCircularArcSpanRad([1.23]), 0);
  assert.equal(computeCircularArcSpanRad([Math.PI, -Math.PI]), 0);
  assert.ok(Math.abs(computeCircularArcSpanRad([Number.NaN, -170 * DEG, 170 * DEG, Number.POSITIVE_INFINITY]) - 20 * DEG) < 1e-12);
});

test('2. #3768: revolved toroidal arc crossing ±π (-170°..+170°, r=10mm) reports exact ~3.49mm reach instead of 9x overestimated 31.4mm', () => {
  const spool = makeBranchCutToroidalSpool(30, 10, 10, 'spool');
  const chk = checkBrep(spool, { strict: true });
  assert.equal(chk.valid, true, `spool fixture must be strictly valid B-Rep: ${chk.issues.join('; ')}`);

  // Identify the toroidal neck face (`analytic.kind === 'torus'`) and a curved seam edge bounding it
  const torusFace = spool.faces.find(f => f.analytic?.kind === 'torus');
  assert.ok(torusFace, 'expected toroidal arc face on revolved spool');
  const torusBase = (torusFace.name ?? torusFace.id).replace(/#\d+$/, '');
  const seamEdges = spool.edges
    .filter(e => e.name && e.name.includes(torusBase) && !e.name.split('|').every(p => p.startsWith(torusBase)))
    .map(e => e.name);
  assert.ok(seamEdges.length >= 1, `expected curved seam edge touching ${torusBase}`);

  const expectedArcReachMM = 10 * 20 * DEG; // 3.4906585 mm

  // Small radius (1.5 mm) fits cleanly and reports exact ~3.49 mm reach on the toroidal face across all split rim halves
  const small = analyzeFilletOverflow(spool, [seamEdges[0]], 1.5);
  assert.ok(small.edges.length >= 1);
  for (const edgeRep of small.edges) {
    const torusIdx = edgeRep.faceNames.findIndex(n => n.includes(torusBase));
    assert.ok(torusIdx === 0 || torusIdx === 1);
    const measuredTorReach = edgeRep.faceReachesMM[torusIdx];
    assert.ok(
      Math.abs(measuredTorReach - expectedArcReachMM) < 0.05,
      `expected ±π-crossing toroidal arc reach ≈ ${expectedArcReachMM.toFixed(4)} mm (NOT 31.4159 mm!), got ${measuredTorReach}`,
    );
    assert.equal(edgeRep.overflowDetected, false);
  }

  // Medium radius (10.0 mm >> 3.49 mm toroidal arc width) MUST detect overflow on the toroidal face!
  // (Previously failed because raw atan2 gave reach = 31.416 mm > 10 mm.)
  const overflow = analyzeFilletOverflow(spool, [seamEdges[0]], 10.0);
  assert.equal(overflow.edges[0].overflowDetected, true, 'R=10mm must trigger overflowDetected on 3.49mm toroidal neck');
  assert.ok(overflow.edges[0].narrowFaceName?.includes(torusBase));

  // Oversize radius (25.0 mm > both toroidal arc reach and flange shoulder width) must report unfeasible + RADIUS_EXCEEDS_FACE
  const huge = analyzeFilletOverflow(spool, [seamEdges[0]], 25.0);
  assert.equal(huge.feasible, false);
  assert.equal(huge.recommendedStrategy, 'unfeasible');
  assert.ok(huge.diagnostics.some(d => d.diagnosticCode === 'RADIUS_EXCEEDS_FACE'));
});

test('3. #3768: tilted off-origin ±π-crossing toroidal spool preserves identical exact arc reach (SO(3) invariant)', () => {
  const rawSpool = makeBranchCutToroidalSpool(30, 10, 10, 'tspool');
  const tilted = transformBrep(rawSpool, {
    matrix: [0.6, 0, 0.8, 0, 1, 0, -0.8, 0, 0.6],
    offset: [75, -40, 25],
  });
  const torusFace = tilted.faces.find(f => f.analytic?.kind === 'torus');
  assert.ok(torusFace);
  const torusBase = (torusFace.name ?? torusFace.id).replace(/#\d+$/, '');
  const seamEdge = tilted.edges.find(
    e => e.name && e.name.includes(torusBase) && !e.name.split('|').every(p => p.startsWith(torusBase)),
  )?.name;
  assert.ok(seamEdge);

  const expectedArcReachMM = 10 * 20 * DEG; // 3.4906585 mm
  const rep = analyzeFilletOverflow(tilted, [seamEdge], 1.5);
  const torusIdx = rep.edges[0].faceNames.findIndex(n => n.includes(torusBase));
  assert.ok(Math.abs(rep.edges[0].faceReachesMM[torusIdx] - expectedArcReachMM) < 0.05);

  const over = analyzeFilletOverflow(tilted, [seamEdge], 10.0);
  assert.equal(over.edges[0].overflowDetected, true);
});
