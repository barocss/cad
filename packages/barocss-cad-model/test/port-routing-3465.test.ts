import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildHarnessNailboard,
  exportNailboardDxf,
  resolvePortToPortRoute,
  type RoutingPort,
} from '../src/routing/portRouting.ts';

test('pipe route regenerates orthogonal waypoints and ASME B16.9 elbow BOM when ports move', () => {
  const start: RoutingPort = {
    id: 'valve-out',
    occurrenceId: 'valve-1',
    position: [0, 0, 0],
    direction: [1, 0, 0],
    kind: 'pipe',
    outerDiameterMM: 20,
    nominalSize: 'DN20',
  };
  const endA: RoutingPort = {
    id: 'pump-in',
    occurrenceId: 'pump-1',
    position: [200, 150, 0],
    direction: [0, -1, 0],
    kind: 'pipe',
    outerDiameterMM: 20,
    nominalSize: 'DN20',
  };
  const routeA = resolvePortToPortRoute(start, endA, {
    id: 'pipe-main',
    standard: 'ASME B16.9',
    stubLengthMM: 60,
    minBendRadiusMM: 30,
  });
  assert.ok(routeA.totalLengthMM > 200);
  assert.ok(routeA.bendCount >= 1);
  assert.equal(routeA.bendViolations.length, 0);
  assert.ok(routeA.bomItems.some((item) => item.kind === 'elbow-90' && item.standard === 'ASME B16.9'));

  const endB: RoutingPort = { ...endA, position: [300, 150, 80] };
  const routeB = resolvePortToPortRoute(start, endB, {
    id: 'pipe-main',
    standard: 'ASME B16.9',
    stubLengthMM: 60,
    minBendRadiusMM: 30,
  });
  assert.ok(routeB.totalLengthMM > routeA.totalLengthMM);
});

test('harness route computes catenary sag, flags tight bend violations, and emits nailboard DXF', () => {
  const p1: RoutingPort = {
    id: 'j1',
    occurrenceId: 'ecu',
    position: [0, 0, 0],
    direction: [1, 0, 0],
    kind: 'harness',
    outerDiameterMM: 8,
  };
  const p2: RoutingPort = {
    id: 'j2',
    occurrenceId: 'sensor',
    position: [600, 24, 0],
    direction: [0, -1, 0],
    kind: 'harness',
    outerDiameterMM: 8,
  };
  const route = resolvePortToPortRoute(p1, p2, {
    id: 'h-01',
    stubLengthMM: 12,
    minBendRadiusMM: 32,
    wireGaugeAwg: 18,
    pClipSpacingMM: 250,
  });
  assert.ok(route.catenarySagMM > 0);
  assert.ok(route.bendViolations.length >= 1);
  assert.ok(route.bomItems.some((item) => item.kind === 'cable-gland' && item.quantity === 2));
  assert.ok(route.bomItems.some((item) => item.kind === 'p-clip' && item.quantity >= 1));

  const nailboard = buildHarnessNailboard([route]);
  assert.equal(nailboard.schedule.length, 1);
  assert.equal(nailboard.schedule[0].wireGaugeAwg, 18);
  assert.equal(nailboard.boundsMM.maxX, route.totalLengthMM);

  const dxf = exportNailboardDxf(nailboard);
  assert.ok(dxf.includes('SECTION'));
  assert.ok(dxf.includes('HARNESS'));
  assert.ok(dxf.includes('AWG18'));
  assert.ok(dxf.includes('EOF'));
});

test('resolvePortToPortRoute guards invalid directions and non-positive diameters', () => {
  const badPort: RoutingPort = {
    id: 'bad',
    occurrenceId: 'occ',
    position: [0, 0, 0],
    direction: [0, 0, 0],
    kind: 'tube',
    outerDiameterMM: 10,
  };
  const okPort: RoutingPort = {
    id: 'ok',
    occurrenceId: 'occ2',
    position: [100, 0, 0],
    direction: [-1, 0, 0],
    kind: 'tube',
    outerDiameterMM: 10,
  };
  assert.throws(() => resolvePortToPortRoute(badPort, okPort, { id: 'r1' }), /non-zero/);
  assert.throws(
    () => resolvePortToPortRoute({ ...okPort, outerDiameterMM: 0 }, okPort, { id: 'r2' }),
    /positive/,
  );
});
