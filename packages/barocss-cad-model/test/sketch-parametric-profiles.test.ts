import assert from 'node:assert/strict';
import test from 'node:test';
import { brepMassProperties, checkBrep, type Brep } from '@barocss/cad';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { partBreps } from '../src/engine/evaluate';
import { BarocssError } from '../src/engine/refusal';
import { detectSketchRegions } from '../src/sketch/autoRegions';
import { sketchDxf } from '../src/sketch/dxf';
import { readDxfSketch } from '../src/sketch/dxfRead';
import { profileOf } from '../src/sketch/loops';
import { arcOf } from '../src/sketch/outlineGeometry';
import {
  buildBoltCircleProfile2D,
  buildHexNutProfile2D,
  buildInvoluteGearProfile2D,
  buildKeywayShaftProfile2D,
  buildParametricSketchProfile2D,
  din6885KeywayForDiameter,
} from '../src/sketch/parametricProfiles';
import type { SketchShape } from '../src/sketch/types';

function extrudeShapesToBrep(shapes: SketchShape[], height: number): Brep {
  const prof = profileOf(shapes);
  assert.ok('node' in prof, `profileOf failed: ${'error' in prof ? prof.error : ''}`);
  let doc: StudioDoc = emptyDoc();
  doc = withNode(doc, prof.node);
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height });
  const breps = partBreps(doc);
  assert.equal(breps.length, 1, 'expected exactly one extruded solid B-Rep');
  const brep = breps[0].brep;
  const check = checkBrep(brep, { strict: true });
  assert.equal(check.valid, true, `strict B-Rep check failed: ${JSON.stringify(check.issues)}`);
  return brep;
}

function assertRefusesValue(fn: () => unknown, label: string): void {
  assert.throws(
    fn,
    (err: unknown) => err instanceof BarocssError && err.code === 'VALUE',
    `expected BarocssError(VALUE) for ${label}`,
  );
}

// ---------------------------------------------------------------------------
// 1. Hex Nut Profile 2D
// ---------------------------------------------------------------------------

test('buildHexNutProfile2D: exact analytic hexagon + bore, off-origin rotation, region detection, and watertight 3D extrude volume', () => {
  const af = 17;
  const bore = 10;
  const center: [number, number] = [12, -7];
  const rotationDeg = 23;
  const res = buildHexNutProfile2D({
    acrossFlats: af,
    boreDiameter: bore,
    center,
    rotationDeg,
  });

  assert.equal(res.shapes.length, 2);
  const hex = res.shapes[0];
  const hole = res.shapes[1];
  assert.equal(hex.kind, 'polygon');
  assert.equal(hex.closed, true);
  assert.equal(hex.points.length, 6);
  assert.equal(hole.kind, 'circle');
  assert.deepEqual(hole.c, center);
  assert.equal(hole.r, bore / 2);

  // Check exact circumradius R = af / sqrt(3) for all 6 vertices
  const expectedR = af / Math.sqrt(3);
  assert.ok(Math.abs(res.summary.circumradius - expectedR) < 1e-12);
  for (const pt of hex.points) {
    const dist = Math.hypot(pt[0] - center[0], pt[1] - center[1]);
    assert.ok(Math.abs(dist - expectedR) < 1e-9, `vertex radius ${dist} != ${expectedR}`);
  }
  // Check exact flat-to-flat distance between opposite edge midpoints
  for (let i = 0; i < 3; i++) {
    const a0 = hex.points[i], a1 = hex.points[(i + 1) % 6];
    const b0 = hex.points[i + 3], b1 = hex.points[(i + 4) % 6];
    const mA: [number, number] = [(a0[0] + a1[0]) / 2, (a0[1] + a1[1]) / 2];
    const mB: [number, number] = [(b0[0] + b1[0]) / 2, (b0[1] + b1[1]) / 2];
    const flatDist = Math.hypot(mA[0] - mB[0], mA[1] - mB[1]);
    assert.ok(Math.abs(flatDist - af) < 1e-9, `flat-to-flat distance ${flatDist} != ${af}`);
  }

  // Metadata stamped cleanly
  assert.equal(hex.parametricProfile?.kind, 'hex-nut');
  assert.equal(hex.parametricProfile?.params.acrossFlats, af);
  assert.equal(hole.parametricProfile?.kind, 'hex-nut');

  // Exact closed-form area & region detection
  const expectedArea = (Math.sqrt(3) / 2) * af * af - Math.PI * (bore / 2) * (bore / 2);
  assert.ok(Math.abs(res.summary.exactArea - expectedArea) < 1e-9);
  const regions = detectSketchRegions(res.shapes);
  const annulus = regions.find(r => r.holes.length === 1);
  assert.ok(annulus, 'expected annular hex region with 1 bore hole');
  assert.ok(Math.abs(annulus.area - expectedArea) < 1e-4, `region area ${annulus.area} != ${expectedArea}`);

  // End-to-end 3D extrude + closed-form volume
  const height = 8;
  const brep = extrudeShapesToBrep(res.shapes, height);
  const vol = brepMassProperties(brep, 1).volume;
  assert.ok(Math.abs(vol - expectedArea * height) < 1e-2, `extruded hex nut volume ${vol} != ${expectedArea * height}`);

  // Solid hex without bore
  const solidHex = buildHexNutProfile2D({ acrossFlats: 13 });
  assert.equal(solidHex.shapes.length, 1);
  const solidBrep = extrudeShapesToBrep(solidHex.shapes, 5);
  const expectedSolidVol = ((Math.sqrt(3) / 2) * 13 * 13) * 5;
  assert.ok(Math.abs(brepMassProperties(solidBrep, 1).volume - expectedSolidVol) < 1e-2);
});

// ---------------------------------------------------------------------------
// 2. Keyway Shaft & Hub Profile 2D
// ---------------------------------------------------------------------------

test('buildKeywayShaftProfile2D: exact analytic circle-line intersection + major arc bulge for shaft and hub modes', () => {
  // Shaft mode with DIN 6885 auto dimensions + off-origin + rotation
  const shaft = buildKeywayShaftProfile2D({
    diameter: 20,
    mode: 'shaft',
    center: [-5, 10],
    rotationDeg: 35,
  });
  assert.equal(shaft.shapes.length, 1);
  const shaftPoly = shaft.shapes[0];
  assert.equal(shaftPoly.kind, 'polygon');
  assert.equal(shaftPoly.points.length, 4);
  assert.equal(shaftPoly.bulges?.length, 4);

  const din20 = din6885KeywayForDiameter(20);
  assert.equal(shaft.summary.keyWidth, din20.keyWidth);
  assert.equal(shaft.summary.keyDepth, din20.shaftDepth);
  assert.equal(shaftPoly.bulges![1], 0);
  assert.equal(shaftPoly.bulges![2], 0);
  assert.equal(shaftPoly.bulges![3], 0);
  assert.ok(shaftPoly.bulges![0] > 1, 'major arc bulge (> 180 deg) must be > 1');

  // Verify exact arc center and radius from arcOf()
  const recoveredArc = arcOf(shaftPoly.points[0], shaftPoly.points[1], shaftPoly.bulges![0]);
  assert.ok(Math.hypot(recoveredArc.center[0] - (-5), recoveredArc.center[1] - 10) < 1e-9);
  assert.ok(Math.abs(recoveredArc.radius - 10) < 1e-9);

  // Region detection & 3D extrude closed-form volume (shaft)
  const shaftRegions = detectSketchRegions(shaft.shapes);
  assert.equal(shaftRegions.length, 1);
  assert.ok(
    Math.abs(shaftRegions[0].area - shaft.summary.exactArea) < 1e-3,
    `shaft region area ${shaftRegions[0].area} != ${shaft.summary.exactArea}`,
  );
  const shaftBrep = extrudeShapesToBrep(shaft.shapes, 25);
  const shaftVol = brepMassProperties(shaftBrep, 1).volume;
  assert.ok(
    Math.abs(shaftVol - shaft.summary.exactArea * 25) < 0.05,
    `shaft volume ${shaftVol} != ${shaft.summary.exactArea * 25}`,
  );

  // Hub mode (outward keyway) with custom keyWidth/keyDepth
  const hub = buildKeywayShaftProfile2D({
    diameter: 24,
    mode: 'hub',
    keyWidth: 8,
    keyDepth: 3.3,
    center: [3, 4],
    rotationDeg: -60,
  });
  assert.equal(hub.shapes.length, 1);
  const hubPoly = hub.shapes[0];
  assert.equal(hubPoly.kind, 'polygon');
  assert.equal(hubPoly.points.length, 4);
  const hubArc = arcOf(hubPoly.points[0], hubPoly.points[1], hubPoly.bulges![0]);
  assert.ok(Math.hypot(hubArc.center[0] - 3, hubArc.center[1] - 4) < 1e-9);
  assert.ok(Math.abs(hubArc.radius - 12) < 1e-9);

  const hubRegions = detectSketchRegions(hub.shapes);
  assert.equal(hubRegions.length, 1);
  assert.ok(Math.abs(hubRegions[0].area - hub.summary.exactArea) < 1e-3);
  const hubBrep = extrudeShapesToBrep(hub.shapes, 15);
  const hubVol = brepMassProperties(hubBrep, 1).volume;
  assert.ok(Math.abs(hubVol - hub.summary.exactArea * 15) < 0.05);
});

// ---------------------------------------------------------------------------
// 3. Bolt Circle Profile 2D
// ---------------------------------------------------------------------------

test('buildBoltCircleProfile2D: exact Circle[] layout, skipIndices, flange outer + center bore, and watertight 3D extrude volume', () => {
  const pcd = 60;
  const holeDia = 6;
  const count = 6;
  const centerHoleDia = 20;
  const outerDia = 84;
  const center: [number, number] = [5, -3];
  const res = buildBoltCircleProfile2D({
    pcd,
    holeDiameter: holeDia,
    count,
    startAngleDeg: 30,
    centerHoleDiameter: centerHoleDia,
    outerDiameter: outerDia,
    center,
    skipIndices: [2, 5],
  });

  // 1 outer circle + 4 active bolt holes (6 - 2 skipped) + 1 center hole = 6 circles
  assert.equal(res.summary.activeHoleCount, 4);
  assert.equal(res.summary.skippedCount, 2);
  assert.equal(res.shapes.length, 6);
  for (const s of res.shapes) {
    assert.equal(s.kind, 'circle');
    assert.equal(s.parametricProfile?.kind, 'bolt-circle');
  }

  // Verify every bolt hole lies on PCD at exact expected angle
  const expectedAngles = [0, 1, 3, 4].map(i => ((30 + i * 60) * Math.PI) / 180);
  const boltCircles = res.shapes.slice(1, 5);
  boltCircles.forEach((s, idx) => {
    assert.equal(s.kind, 'circle');
    const dist = Math.hypot(s.c[0] - center[0], s.c[1] - center[1]);
    assert.ok(Math.abs(dist - pcd / 2) < 1e-9);
    const ex = center[0] + (pcd / 2) * Math.cos(expectedAngles[idx]);
    const ey = center[1] + (pcd / 2) * Math.sin(expectedAngles[idx]);
    assert.ok(Math.hypot(s.c[0] - ex, s.c[1] - ey) < 1e-9);
    assert.equal(s.r, holeDia / 2);
  });

  // Region detection & 3D extrude closed-form volume
  const expectedArea =
    Math.PI * ((outerDia / 2) ** 2 - (centerHoleDia / 2) ** 2 - 4 * (holeDia / 2) ** 2);
  const regions = detectSketchRegions(res.shapes);
  const flangeRegion = regions.find(r => r.holes.length === 5);
  assert.ok(flangeRegion, 'expected flange region with 5 holes (4 bolts + 1 center)');
  assert.ok(Math.abs(flangeRegion.area - expectedArea) < 1e-2);

  const height = 10;
  const brep = extrudeShapesToBrep(res.shapes, height);
  const vol = brepMassProperties(brep, 1).volume;
  assert.ok(Math.abs(vol - expectedArea * height) < 0.1, `flange volume ${vol} != ${expectedArea * height}`);

  // Bare bolt circle without outer/center circles
  const bare = buildBoltCircleProfile2D({ pcd: 40, holeDiameter: 5, count: 4 });
  assert.equal(bare.shapes.length, 4);
  assert.ok(Math.abs(bare.summary.chordSpacing - 40 * Math.SQRT1_2) < 1e-9);
});

// ---------------------------------------------------------------------------
// 4. Involute Gear Profile 2D
// ---------------------------------------------------------------------------

test('buildInvoluteGearProfile2D: exact pitch/addendum/root radii, tip & root arc bulges, bore + DIN 6885 keyway, and watertight 3D extrude', () => {
  // Case A: Standard spur gear (r_f < r_b) with bore + DIN 6885 keyway
  const gear = buildInvoluteGearProfile2D({
    module: 2,
    teeth: 16,
    pressureAngleDeg: 20,
    profileShift: 0,
    boreDiameter: 10,
    keyway: true,
    center: [4, -6],
    rotationDeg: 15,
  });

  assert.equal(gear.summary.pitchDiameter, 32);
  assert.equal(gear.summary.addendumDiameter, 36);
  assert.equal(gear.summary.rootDiameter, 27);
  assert.ok(Math.abs(gear.summary.baseDiameter - 32 * Math.cos((20 * Math.PI) / 180)) < 1e-9);
  assert.equal(gear.summary.hasKeyway, true);
  assert.equal(gear.shapes.length, 2);

  const outerPoly = gear.shapes[0];
  const borePoly = gear.shapes[1];
  assert.equal(outerPoly.kind, 'polygon');
  assert.equal(borePoly.kind, 'polygon');
  assert.equal(outerPoly.parametricProfile?.kind, 'involute-gear');
  assert.equal(borePoly.parametricProfile?.kind, 'involute-gear');

  // Verify exact tooth count via tip and root circular arc bulges (16 tip arcs + 16 root arcs = 32 positive bulges)
  const positiveBulges = (outerPoly.bulges ?? []).filter(b => b > 0);
  assert.equal(positiveBulges.length, 32, 'expected 16 addendum tip arcs + 16 root land arcs');

  // Verify radial bounds: max vertex radius == r_a (18 mm), min vertex radius == r_f (13.5 mm)
  const radii = outerPoly.points.map(p => Math.hypot(p[0] - 4, p[1] - (-6)));
  const maxR = Math.max(...radii);
  const minR = Math.min(...radii);
  assert.ok(Math.abs(maxR - 18) < 1e-9, `max radius ${maxR} != 18`);
  assert.ok(Math.abs(minR - 13.5) < 1e-9, `min radius ${minR} != 13.5`);

  // Region detection & watertight 3D extrude
  const regions = detectSketchRegions(gear.shapes);
  const gearRegion = regions.find(r => r.holes.length === 1);
  assert.ok(gearRegion, 'expected gear region with 1 keyway bore hole');
  const boreArea = buildKeywayShaftProfile2D({ diameter: 10, mode: 'hub' }).summary.exactArea;
  assert.ok(gearRegion.area > Math.PI * 13.5 * 13.5 - boreArea);
  assert.ok(gearRegion.area < Math.PI * 18 * 18 - boreArea);

  const height = 10;
  const gearBrep = extrudeShapesToBrep(gear.shapes, height);
  const gearVol = brepMassProperties(gearBrep, 1).volume;
  assert.ok(
    Math.abs(gearVol - gearRegion.area * height) / (gearRegion.area * height) < 1e-3,
    `gear volume ${gearVol} deviates from region.area * height (${gearRegion.area * height})`,
  );

  // Case B: High-tooth positive-shift gear where r_f >= r_b (exercises rootBelowBase === false branch)
  const highTeethGear = buildInvoluteGearProfile2D({
    module: 1.5,
    teeth: 48,
    pressureAngleDeg: 20,
    profileShift: 0.4,
    boreDiameter: 20,
    keyway: false,
  });
  assert.ok(
    highTeethGear.summary.rootDiameter > highTeethGear.summary.baseDiameter,
    'expected r_f > r_b branch to be exercised',
  );
  assert.equal(highTeethGear.shapes.length, 2);
  assert.equal(highTeethGear.shapes[1].kind, 'circle');
  const highPoly = highTeethGear.shapes[0];
  assert.equal(highPoly.kind, 'polygon');
  assert.equal((highPoly.bulges ?? []).filter(b => b > 0).length, 96);
  const highBrep = extrudeShapesToBrep(highTeethGear.shapes, 6);
  assert.ok(brepMassProperties(highBrep, 1).volume > 0);

  // Case C: High-tooth gears z = 60 and z = 120 stay <= 1024 loop segments and extrude watertight
  for (const z of [60, 120]) {
    const g = buildInvoluteGearProfile2D({ module: 1, teeth: z, boreDiameter: 10 });
    const poly = g.shapes[0];
    assert.equal(poly.kind, 'polygon');
    assert.ok(poly.points.length <= 1024, `z=${z} exceeded 1024 loop segments (got ${poly.points.length})`);
    assert.equal((poly.bulges ?? []).filter(b => b > 0).length, 2 * z);
    const brep = extrudeShapesToBrep(g.shapes, 5);
    assert.ok(brepMassProperties(brep, 1).volume > 0);
  }
});

// ---------------------------------------------------------------------------
// 5. DXF Export Round-Trip across all 4 profile kinds
// ---------------------------------------------------------------------------

test('DXF export round-trip (sketchDxf -> readDxfSketch) succeeds for all 4 parametric profile kinds', () => {
  const cases = [
    { name: 'hex-nut', res: buildHexNutProfile2D({ acrossFlats: 19, boreDiameter: 10 }), expectedHoles: 1 },
    { name: 'keyway-shaft', res: buildKeywayShaftProfile2D({ diameter: 20, mode: 'shaft' }), expectedHoles: 0 },
    {
      name: 'bolt-circle',
      res: buildBoltCircleProfile2D({ pcd: 50, holeDiameter: 6, count: 4, outerDiameter: 70, centerHoleDiameter: 16 }),
      expectedHoles: 5,
    },
    {
      name: 'involute-gear',
      res: buildInvoluteGearProfile2D({ module: 2, teeth: 12, boreDiameter: 8 }),
      expectedHoles: 1,
    },
  ];

  for (const tc of cases) {
    const prof = profileOf(tc.res.shapes);
    assert.ok('node' in prof, `${tc.name}: profileOf failed`);
    const dxf = sketchDxf(prof.node, {});
    assert.ok(dxf.text.length > 100, `${tc.name}: DXF output unexpectedly short`);
    const parsed = readDxfSketch(dxf.text);
    assert.equal(parsed.regions.length, 1, `${tc.name}: expected 1 outer region after DXF round-trip`);
    assert.equal(parsed.holes.length, tc.expectedHoles, `${tc.name}: expected ${tc.expectedHoles} holes after DXF round-trip`);
    assert.ok(parsed.regions[0].area > 0, `${tc.name}: round-tripped DXF region area must be positive`);
  }
});

// ---------------------------------------------------------------------------
// 6. Unified Dispatcher & Parametric Re-Edit Regeneration
// ---------------------------------------------------------------------------

test('buildParametricSketchProfile2D dispatches all 4 kinds and supports associative re-edit regeneration from stamped metadata', () => {
  const initial = buildParametricSketchProfile2D({
    kind: 'involute-gear',
    module: 2,
    teeth: 14,
    boreDiameter: 8,
  });
  assert.equal(initial.summary.kind, 'involute-gear');
  const meta = initial.shapes[0].parametricProfile;
  assert.ok(meta && meta.kind === 'involute-gear');

  // Re-edit: increase teeth from 14 -> 18 and add keyway
  const updated = buildParametricSketchProfile2D({
    kind: meta.kind,
    ...meta.params,
    teeth: 18,
    boreDiameter: 10,
    keyway: true,
  });
  assert.equal(updated.summary.kind, 'involute-gear');
  assert.equal(updated.summary.teeth, 18);
  assert.equal(updated.summary.pitchDiameter, 36);
  assert.equal(updated.shapes[1].kind, 'polygon');
  assert.equal(updated.shapes[0].parametricProfile?.kind, 'involute-gear');
  if (updated.shapes[0].parametricProfile?.kind === 'involute-gear') {
    assert.equal(updated.shapes[0].parametricProfile.params.teeth, 18);
  }

  // Verify dispatcher routes the other 3 kinds too
  assert.equal(buildParametricSketchProfile2D({ kind: 'bolt-circle', pcd: 40, holeDiameter: 5, count: 4 }).summary.kind, 'bolt-circle');
  assert.equal(buildParametricSketchProfile2D({ kind: 'keyway-shaft', diameter: 16, mode: 'shaft' }).summary.kind, 'keyway-shaft');
  assert.equal(buildParametricSketchProfile2D({ kind: 'hex-nut', acrossFlats: 13 }).summary.kind, 'hex-nut');
});

// ---------------------------------------------------------------------------
// 7. Adversarial Input Refusals (Non-Finite, Out-of-Range, Overlapping, Pointed)
// ---------------------------------------------------------------------------

test('refuses non-finite, out-of-range, self-overlapping, pointed-tooth, and invalid inputs with BarocssError(VALUE)', () => {
  // Non-finite values
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assertRefusesValue(() => buildHexNutProfile2D({ acrossFlats: bad }), `hex acrossFlats=${bad}`);
    assertRefusesValue(() => buildHexNutProfile2D({ acrossFlats: 10, center: [bad, 0] }), `hex center=${bad}`);
    assertRefusesValue(() => buildHexNutProfile2D({ acrossFlats: 10, rotationDeg: bad }), `hex rotation=${bad}`);
    assertRefusesValue(() => buildInvoluteGearProfile2D({ module: bad, teeth: 12 }), `gear module=${bad}`);
    assertRefusesValue(() => buildBoltCircleProfile2D({ pcd: bad, holeDiameter: 5, count: 4 }), `bolt pcd=${bad}`);
    assertRefusesValue(() => buildKeywayShaftProfile2D({ diameter: bad, mode: 'shaft' }), `keyway dia=${bad}`);
  }

  // Involute gear refusals
  assertRefusesValue(() => buildInvoluteGearProfile2D({ module: 0.1, teeth: 12 }), 'gear module < 0.2');
  assertRefusesValue(() => buildInvoluteGearProfile2D({ module: 60, teeth: 12 }), 'gear module > 50');
  assertRefusesValue(() => buildInvoluteGearProfile2D({ module: 2, teeth: 5 }), 'gear teeth < 6');
  assertRefusesValue(() => buildInvoluteGearProfile2D({ module: 2, teeth: 12.5 }), 'gear non-integer teeth');
  assertRefusesValue(() => buildInvoluteGearProfile2D({ module: 2, teeth: 121 }), 'gear teeth > 120');
  assertRefusesValue(() => buildInvoluteGearProfile2D({ module: 2, teeth: 12, pressureAngleDeg: 10 }), 'gear pressureAngle < 14.5');
  assertRefusesValue(() => buildInvoluteGearProfile2D({ module: 2, teeth: 12, profileShift: 0.9 }), 'gear profileShift > 0.8');
  assertRefusesValue(() => buildInvoluteGearProfile2D({ module: 2, teeth: 12, boreDiameter: 20 }), 'gear bore >= root - 2*minRim');
  assertRefusesValue(() => buildInvoluteGearProfile2D({ module: 2, teeth: 12, boreDiameter: 3, keyway: true }), 'gear keyway with bore < 4');
  assertRefusesValue(() => buildInvoluteGearProfile2D({ module: 2, teeth: 6, profileShift: 0.8 }), 'gear pointed tooth tip self-intersection');
  assertRefusesValue(() => buildInvoluteGearProfile2D({ module: 2, teeth: 12, boreDiameter: 16, keyway: true }), 'gear keyway violates min rim');
  assertRefusesValue(
    () => buildInvoluteGearProfile2D({ module: 1, teeth: 50, boreDiameter: 39.8, keyway: true }),
    'gear keyway corner hypotenuse exceeds root circle rim',
  );

  // Bolt circle refusals
  assertRefusesValue(() => buildBoltCircleProfile2D({ pcd: 10, holeDiameter: 8, count: 6 }), 'overlapping bolt holes');
  assertRefusesValue(() => buildBoltCircleProfile2D({ pcd: 30, holeDiameter: 6, count: 4, centerHoleDiameter: 25 }), 'center hole overlaps bolts');
  assertRefusesValue(() => buildBoltCircleProfile2D({ pcd: 30, holeDiameter: 6, count: 4, outerDiameter: 35 }), 'outer diameter too small');
  assertRefusesValue(() => buildBoltCircleProfile2D({ pcd: 30, holeDiameter: 5, count: 4, skipIndices: [4] }), 'skipIndex out of range');
  assertRefusesValue(() => buildBoltCircleProfile2D({ pcd: 30, holeDiameter: 5, count: 2, skipIndices: [0, 1] }), 'all bolt holes skipped');

  // Keyway shaft/hub refusals
  assertRefusesValue(() => buildKeywayShaftProfile2D({ diameter: 3, mode: 'shaft' }), 'keyway diameter < 4');
  assertRefusesValue(() => buildKeywayShaftProfile2D({ diameter: 20, mode: 'shaft', keyWidth: 20 }), 'keyWidth >= diameter');
  assertRefusesValue(() => buildKeywayShaftProfile2D({ diameter: 20, mode: 'shaft', keyWidth: 6, keyDepth: 0.2 }), 'shaft keyDepth <= chord sagitta');
  assertRefusesValue(() => buildKeywayShaftProfile2D({ diameter: 20, mode: 'shaft', keyWidth: 6, keyDepth: 10 }), 'shaft keyDepth >= diameter / 2');
  assertRefusesValue(() => buildKeywayShaftProfile2D({ diameter: 20, mode: 'shaft', keyWidth: 6, keyDepth: 12 }), 'shaft keyDepth > diameter / 2');
  assertRefusesValue(() => buildKeywayShaftProfile2D({ diameter: 20, mode: 'hub', keyDepth: 25 }), 'hub keyDepth > diameter');
  assertRefusesValue(
    () => buildKeywayShaftProfile2D({ diameter: 20, mode: 'invalid' as 'shaft' }),
    'invalid keyway mode',
  );

  // Hex nut refusals
  assertRefusesValue(() => buildHexNutProfile2D({ acrossFlats: 1.5 }), 'hex acrossFlats < 2');
  assertRefusesValue(() => buildHexNutProfile2D({ acrossFlats: 10, boreDiameter: 9.6 }), 'hex bore >= acrossFlats - 0.5');
  assertRefusesValue(() => buildHexNutProfile2D({ acrossFlats: 10, boreDiameter: -1 }), 'hex negative bore');

  // Unified dispatcher refusal
  assertRefusesValue(
    () => buildParametricSketchProfile2D({ kind: 'unknown' } as unknown as Parameters<typeof buildParametricSketchProfile2D>[0]),
    'unknown dispatcher kind',
  );
});
