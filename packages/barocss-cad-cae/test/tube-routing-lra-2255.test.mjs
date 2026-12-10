import test from 'node:test';
import assert from 'node:assert/strict';

import { xyzRouteToLraTable, lraTableToXyzRoute, formatLraTableCsv, buildBentTubeBrep } from '../src/index.ts';
import { brepMassProperties, evaluateCurve, curveDomain, validateCurve } from '@barocss/cad';

function dist3(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

test('3D Tube Routing XYZ <-> LRA/YBC: exact setback, rotation, springback, NURBS centerline & lossless round-trip', () => {
  // 5 waypoints => 3 spatial 3D bends (non-coplanar, including >90° bend to exercise multi-arc rational NURBS splitting)
  const waypoints = [
    [0, 0, 0],
    [100, 0, 0],
    [100, 120, 0],
    [100, 120, 110],
    [40, 180, 170],
  ];
  const clrs = [30, 25, 24];
  const report = xyzRouteToLraTable(waypoints, {
    clrMM: clrs,
    outerDiameterMM: 16,
    wallThicknessMM: 2,
    springbackFactor: 0.03,
    springbackOffsetDeg: 1.2,
  });

  assert.equal(report.bends.length, 3);
  assert.equal(report.manufacturable, true);
  assert.equal(report.issues.length, 0);

  // Bend 1: 90° in XY plane, CLR=30 => setback=30, L1 = 100 - 30 = 70, R1 = 0°
  assert.ok(Math.abs(report.bends[0].angleDeg - 90) < 1e-6);
  assert.ok(Math.abs(report.bends[0].setbackMM - 30) < 1e-6);
  assert.ok(Math.abs(report.bends[0].lengthMM - 70) < 1e-6);
  assert.ok(Math.abs(report.bends[0].rotationDeg - 0) < 1e-6);
  assert.ok(Math.abs(report.bends[0].compensatedAngleDeg - (90 * 1.03 + 1.2)) < 1e-6);

  // Bend 2: 90° turning from +Y to +Z => plane rotates +90° (or -90° right-hand) about +Y, setback=25, L2 = 120 - 30 - 25 = 65
  assert.ok(Math.abs(report.bends[1].angleDeg - 90) < 1e-6);
  assert.ok(Math.abs(Math.abs(report.bends[1].rotationDeg) - 90) < 1e-6);
  assert.ok(Math.abs(report.bends[1].lengthMM - 65) < 1e-6);

  // Centerline NURBS must be valid and start/end exactly on first/last waypoints
  assert.doesNotThrow(() => validateCurve(report.centerline));
  const [t0, t1] = curveDomain(report.centerline);
  assert.ok(dist3(evaluateCurve(report.centerline, t0), waypoints[0]) < 1e-9);
  assert.ok(dist3(evaluateCurve(report.centerline, t1), waypoints[waypoints.length - 1]) < 1e-9);

  // Exact lossless round-trip: LRA/YBC -> XYZ recovers EVERY 3D waypoint to machine precision!
  const reconstructed = lraTableToXyzRoute(
    report.bends.map((b) => ({
      lengthMM: b.lengthMM,
      rotationDeg: b.rotationDeg,
      angleDeg: b.angleDeg,
      clrMM: b.clrMM,
    })),
    {
      origin: waypoints[0],
      startDirection: report.startDirection,
      initialBendNormal: report.initialBendNormal,
      endStraightMM: report.endStraightMM,
      outerDiameterMM: 16,
      wallThicknessMM: 2,
    },
  );
  assert.equal(reconstructed.waypoints.length, waypoints.length);
  for (let i = 0; i < waypoints.length; i++) {
    const err = dist3(reconstructed.waypoints[i], waypoints[i]);
    assert.ok(err < 1e-8, `round-trip waypoint ${i} mismatch: ${err} mm`);
  }
  assert.ok(Math.abs(reconstructed.developedLengthMM - report.developedLengthMM) < 1e-8);

  // CSV CNC bender table export
  const csv = formatLraTableCsv(report);
  const lines = csv.split('\n');
  assert.equal(lines.length, 5); // header + 3 bends + TAIL
  assert.ok(lines[0].startsWith('Bend,L_Feed_mm,R_Rotation_deg,A_Bend_deg'));
  assert.ok(lines[4].startsWith('TAIL,'));
});

test('3D Tube DFM Audit: detects tangent overlap, short CNC clamp straight, and tight CLR/OD ratio', () => {
  // Overlapping bends: leg length 40 mm with CLR=30 at both 90° bends => L2 = 40 - 30 - 30 = -20 < 0
  const overlap = xyzRouteToLraTable(
    [
      [0, 0, 0],
      [80, 0, 0],
      [80, 40, 0],
      [160, 40, 0],
    ],
    { clrMM: 30, outerDiameterMM: 25, minClrToOdRatio: 1.5 },
  );
  assert.equal(overlap.manufacturable, false);
  assert.ok(overlap.issues.some((i) => i.code === 'NEGATIVE_STRAIGHT' && i.severity === 'error'));
  // CLR/OD = 30/25 = 1.2 < 1.5 => warning
  assert.ok(overlap.issues.some((i) => i.code === 'TIGHT_CLR_RATIO' && i.severity === 'warning'));

  // Short clamp straight warning (OD = 20 => default minClamp = 30 mm; L2 = 75 - 30 - 30 = 15 < 30)
  const shortClamp = xyzRouteToLraTable(
    [
      [0, 0, 0],
      [80, 0, 0],
      [80, 75, 0],
      [160, 75, 0],
    ],
    { clrMM: 30, outerDiameterMM: 20 },
  );
  assert.equal(shortClamp.manufacturable, true); // warnings do not block geometry
  assert.ok(shortClamp.issues.some((i) => i.code === 'SHORT_CLAMP_STRAIGHT'));
});

test('buildBentTubeBrep: solid and hollow 3D bent tube volumes match Pappus centroid theorem', () => {
  const route = xyzRouteToLraTable(
    [
      [0, 0, 0],
      [80, 0, 0],
      [80, 90, 0],
      [80, 90, 80],
    ],
    { clrMM: 25, outerDiameterMM: 16, wallThicknessMM: 2 },
  );

  // 1. Solid rod (OD = 16 => R = 8, A = pi * 64)
  const solidBrep = buildBentTubeBrep(route, {
    id: 'solid_tube',
    outerDiameterMM: 16,
    circumferentialSegments: 32,
  });
  const solidMass = brepMassProperties(solidBrep, 1.0);
  const expectedSolidVol = Math.PI * 8 * 8 * route.developedLengthMM;
  const solidRelErr = Math.abs(solidMass.volume - expectedSolidVol) / expectedSolidVol;
  assert.ok(
    solidRelErr < 0.03,
    `solid tube volume ${solidMass.volume.toFixed(1)} vs Pappus ${expectedSolidVol.toFixed(1)} (err ${(solidRelErr * 100).toFixed(2)}%)`,
  );

  // 2. Hollow tube (OD = 16, wall = 2 => R_out = 8, R_in = 6, A = pi * (64 - 36) = 28*pi)
  const hollowBrep = buildBentTubeBrep(route, {
    id: 'hollow_tube',
    outerDiameterMM: 16,
    wallThicknessMM: 2,
    circumferentialSegments: 32,
  });
  const hollowMass = brepMassProperties(hollowBrep, 1.0);
  const expectedHollowVol = Math.PI * (8 * 8 - 6 * 6) * route.developedLengthMM;
  const hollowRelErr = Math.abs(hollowMass.volume - expectedHollowVol) / expectedHollowVol;
  assert.ok(
    hollowRelErr < 0.03,
    `hollow tube volume ${hollowMass.volume.toFixed(1)} vs Pappus ${expectedHollowVol.toFixed(1)} (err ${(hollowRelErr * 100).toFixed(2)}%)`,
  );
  assert.ok(hollowMass.volume < solidMass.volume * 0.5);
});
