import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkAssemblyInterference,
  checkBrep,
  exportStep,
  placeByAnchor,
  solveAnchoredAssembly,
} from '@barocss/cad';
import {
  ISO_METRIC_HEX_FASTENERS,
  STANDARD_RADIAL_BALL_BEARINGS,
  createAnchoredBearing,
  createAnchoredCompressionSpring,
  createAnchoredHexBolt,
  createAnchoredHexNut,
  createAnchoredHexStandoff,
  createAnchoredShaft,
  createAnchoredShaftCollar,
  createAnchoredSpurGear,
} from '../src/index.ts';

test('anchored mechanical part generators produce strict manifold B-reps with semantic anchors', () => {
  assert.equal(Object.isFrozen(STANDARD_RADIAL_BALL_BEARINGS), true);
  assert.equal(Object.isFrozen(ISO_METRIC_HEX_FASTENERS), true);

  const shaft = createAnchoredShaft(
    {
      steps: [
        { diameter: 19.9, length: 24, fillet: 0.5 },
        { diameter: 29.9, length: 28 },
        { diameter: 19.9, length: 24 },
      ],
      chamfers: [1, 1],
    },
    { id: 'test_shaft', axialEndBore: { end: 'end', diameter: 8.6, depth: 18 } },
  );
  assert.equal(checkBrep(shaft.brep, { strict: true }).valid, true);
  assert.ok(shaft.anchors.end_start);
  assert.ok(shaft.anchors.end_end);
  assert.ok(shaft.anchors.shaft_shoulder);
  assert.ok(shaft.anchors.shaft_shoulder_1);
  assert.ok(shaft.anchors.shaft_shoulder_2);
  assert.deepEqual(shaft.anchors.shaft_shoulder_1.zAxis, [0, 0, -1]);
  assert.deepEqual(shaft.anchors.shaft_shoulder_2.zAxis, [0, 0, 1]);

  const bearing = createAnchoredBearing('6204', { id: 'brg_6204' });
  assert.equal(checkBrep(bearing.brep, { strict: true }).valid, true);
  assert.ok(bearing.anchors.bore_center);
  assert.ok(bearing.anchors.mount_face_a);
  assert.ok(bearing.anchors.mount_face_b);
  assert.equal(bearing.anchors.bore_center.radius, 10);

  const gear = createAnchoredSpurGear(
    { module: 2, teeth: 20, faceWidth: 16, boreDiameter: 30 },
    { id: 'gear_20t' },
  );
  assert.equal(checkBrep(gear.brep, { strict: true }).valid, true);
  assert.ok(gear.anchors.bore_center);
  assert.ok(gear.anchors.pitch_axis);
  assert.ok(gear.anchors.pitch_point);
  assert.ok(Math.abs(gear.anchors.pitch_axis.radius - 20) < 1e-9);

  const helical = createAnchoredSpurGear(
    { normalModule: 2, teeth: 18, faceWidth: 14, boreDiameter: 16, helixAngle: 15, hand: 'right' },
    { id: 'helical_18t' },
  );
  assert.equal(checkBrep(helical.brep, { strict: true }).valid, true);
  assert.ok(helical.anchors.pitch_axis);

  const spring = createAnchoredCompressionSpring(
    { wireDiameter: 2, meanDiameter: 18, activeCoils: 5, freeLength: 36, ends: 'closed-ground' },
    { id: 'comp_spring' },
  );
  assert.equal(checkBrep(spring.brep, { strict: true }).valid, true);
  assert.ok(spring.anchors.mount_face_a);
  assert.ok(spring.anchors.mount_face_b);
  assert.ok(spring.anchors.spring_axis);

  const bolt = createAnchoredHexBolt({ id: 'bolt_m8', nominalDiameter: 8, length: 14 });
  assert.equal(checkBrep(bolt.brep, { strict: true }).valid, true);
  assert.equal(bolt.acrossFlats, 13);
  assert.equal(bolt.headHeight, 5.3);
  assert.ok(bolt.anchors.under_head);
  assert.ok(bolt.anchors.head_top);
  assert.ok(bolt.anchors.shank_tip);

  const nut = createAnchoredHexNut({ id: 'nut_m8', nominalDiameter: 8 });
  assert.equal(checkBrep(nut.brep, { strict: true }).valid, true);
  assert.equal(nut.acrossFlats, 13);
  assert.equal(nut.height, 6.8);

  const collar = createAnchoredShaftCollar(
    { style: 'set-screw', boreDiameter: 20, outerDiameter: 34, width: 12, chamfer: 1, screwDiameter: 5, screwCount: 1, slitWidth: 0 },
    { id: 'collar_20' },
  );
  assert.equal(checkBrep(collar.brep, { strict: true }).valid, true);
  assert.ok(collar.anchors.bore_center);

  const standoff = createAnchoredHexStandoff({
    id: 'standoff_m4',
    style: 'male-female',
    acrossFlats: 7,
    bodyHeight: 15,
    boreDiameter: 4,
    studDiameter: 4,
    studLength: 6,
  });
  assert.equal(checkBrep(standoff.brep, { strict: true }).valid, true);
  assert.ok(standoff.anchors.stud_tip);
});

test('5-part anchored drivetrain (stepped shaft + 2 bearings + spur gear + retaining bolt) solves with zero interference and exports STEP', () => {
  // Stepped shaft:
  //   step 1: Ø19.8 × 26 mm (left 6204 bearing seat, bore Ø20.0 -> 0.1 mm radial clearance)
  //   step 2: Ø32.0 × 6 mm  (center abutment shoulder for left bearing & gear)
  //   step 3: Ø24.8 × 20 mm (spur gear seat, bore Ø25.0 -> 0.1 mm radial clearance)
  //   step 4: Ø19.8 × 26 mm (right 6204 bearing seat, bore Ø20.0 -> 0.1 mm radial clearance)
  //   axial M8 tapped end bore (Ø8.6 × 18 mm) at end_end for M8×14 hex retaining bolt
  const shaft = createAnchoredShaft(
    {
      steps: [
        { diameter: 19.8, length: 26 },
        { diameter: 32.0, length: 6 },
        { diameter: 24.8, length: 20 },
        { diameter: 19.8, length: 26 },
      ],
      chamfers: [0.8, 0.8],
    },
    { id: 'drive_shaft', axialEndBore: { end: 'end', diameter: 8.6, depth: 18 } },
  );

  const bearingLeft = createAnchoredBearing('6204', { id: 'bearing_left' });
  const bearingRight = createAnchoredBearing('6204', { id: 'bearing_right' });
  const gear = createAnchoredSpurGear(
    { module: 2.5, teeth: 22, faceWidth: 16, boreDiameter: 25.0 },
    { id: 'drive_gear' },
  );
  const bolt = createAnchoredHexBolt({ id: 'retaining_bolt_m8', nominalDiameter: 8, length: 14 });

  // Assemble all 5 parts purely semantically via Named Part Anchors (ZERO manual XYZ math!)
  const solved = solveAnchoredAssembly({
    parts: [shaft, bearingLeft, gear, bearingRight, bolt],
    instances: [
      { id: 'drive_shaft', partId: 'drive_shaft', fixed: true },
      { id: 'bearing_left', partId: 'bearing_left' },
      { id: 'drive_gear', partId: 'drive_gear' },
      { id: 'bearing_right', partId: 'bearing_right' },
      { id: 'retaining_bolt_m8', partId: 'retaining_bolt_m8' },
    ],
    mates: [
      // Left 6204 bearing seated flush against shoulder 1 (between step 1 Ø19.8 and step 2 Ø32.0)
      {
        id: 'mate_brg_left',
        kind: 'rigid',
        instanceA: 'drive_shaft',
        anchorA: 'shaft_shoulder_1',
        instanceB: 'bearing_left',
        anchorB: 'mount_face_b',
        orientation: 'opposed',
      },
      // Spur gear seated flush against shoulder 2 (between step 2 Ø32.0 and step 3 Ø24.8)
      {
        id: 'mate_gear',
        kind: 'rigid',
        instanceA: 'drive_shaft',
        anchorA: 'shaft_shoulder_2',
        instanceB: 'drive_gear',
        anchorB: 'mount_face_a',
        orientation: 'opposed',
      },
      // Right 6204 bearing seated flush against shoulder 3 (between step 3 Ø24.8 and step 4 Ø19.8)
      {
        id: 'mate_brg_right',
        kind: 'rigid',
        instanceA: 'drive_shaft',
        anchorA: 'shaft_shoulder_3',
        instanceB: 'bearing_right',
        anchorB: 'mount_face_a',
        orientation: 'opposed',
      },
      // M8 retaining hex bolt seated flush on shaft end_end with shank entering coaxial end bore
      {
        id: 'mate_bolt',
        kind: 'rigid',
        instanceA: 'drive_shaft',
        anchorA: 'end_end',
        instanceB: 'retaining_bolt_m8',
        anchorB: 'under_head',
        orientation: 'opposed',
      },
    ],
    checkInterference: false,
  });

  assert.equal(solved.solve.converged, true);
  assert.equal(solved.instances.length, 5);

  const report = checkAssemblyInterference(
    solved.instances.map(inst => ({ id: inst.id, brep: inst.brep })),
    { segmentsPerQuarter: 8 },
  );
  assert.equal(
    report.hasInterference,
    false,
    `Expected zero interference, found: ${JSON.stringify(report.pairs.filter(p => p.interfering))}`,
  );
  assert.equal(report.interferingPairCount, 0);

  // Verify STEP export of the complete 5-body anchored assembly
  const step = exportStep(solved.instances.map(inst => inst.brep), { name: 'anchored_drivetrain_assembly' });
  assert.match(step, /^ISO-10303-21;/);
  assert.match(step, /END-ISO-10303-21;/);
});

test('placeByAnchor snaps two mating spur gears directly at pitch_point to exact center distance', () => {
  const pinion = createAnchoredSpurGear({ module: 2, teeth: 18, faceWidth: 12, boreDiameter: 10 }, { id: 'pinion' });
  const wheel = createAnchoredSpurGear({ module: 2, teeth: 24, faceWidth: 12, boreDiameter: 12 }, { id: 'wheel' });
  const placed = placeByAnchor(wheel, 'pitch_point', {}, pinion, 'pitch_point', { orientation: 'opposed' });
  const expectedCenterDistance = (2 * 18) / 2 + (2 * 24) / 2; // 18 + 24 = 42 mm
  const dist = Math.hypot(placed.pose.position[0], placed.pose.position[1]);
  assert.ok(Math.abs(dist - expectedCenterDistance) < 1e-6, `expected center distance ${expectedCenterDistance}, got ${dist}`);
});

test('#3851 resolveFastenerDims rejects non-finite or non-positive acrossFlats/headHeight/height on hex bolts and nuts', () => {
  for (const bad of [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN, 0, -5]) {
    assert.throws(
      () => createAnchoredHexBolt({ nominalDiameter: 8, length: 14, acrossFlats: bad }),
      RangeError,
      `bolt acrossFlats=${String(bad)} must throw RangeError`,
    );
    assert.throws(
      () => createAnchoredHexBolt({ nominalDiameter: 8, length: 14, headHeight: bad }),
      RangeError,
      `bolt headHeight=${String(bad)} must throw RangeError`,
    );
    assert.throws(
      () => createAnchoredHexNut({ nominalDiameter: 8, acrossFlats: bad }),
      RangeError,
      `nut acrossFlats=${String(bad)} must throw RangeError`,
    );
    assert.throws(
      () => createAnchoredHexNut({ nominalDiameter: 8, height: bad }),
      RangeError,
      `nut height=${String(bad)} must throw RangeError`,
    );
  }

  // acrossFlats <= nominalDiameter and overflow nominalDiameter (1.5e308 * 1.65 === Infinity) must also reject cleanly
  assert.throws(() => createAnchoredHexBolt({ nominalDiameter: 8, length: 14, acrossFlats: 8 }), RangeError);
  assert.throws(() => createAnchoredHexNut({ nominalDiameter: 8, acrossFlats: 8 }), RangeError);
  assert.throws(() => createAnchoredHexBolt({ nominalDiameter: 1.5e308, length: 14 }), RangeError);
  assert.throws(() => createAnchoredHexNut({ nominalDiameter: 1.5e308 }), RangeError);

  // Valid custom finite overrides still produce strict manifold B-reps
  const customBolt = createAnchoredHexBolt({ id: 'custom_bolt', nominalDiameter: 8, length: 16, acrossFlats: 14, headHeight: 6 });
  assert.equal(checkBrep(customBolt.brep, { strict: true }).valid, true);
  assert.equal(customBolt.acrossFlats, 14);
  assert.equal(customBolt.headHeight, 6);

  const customNut = createAnchoredHexNut({ id: 'custom_nut', nominalDiameter: 8, boreDiameter: 8.4, acrossFlats: 14, height: 7 });
  assert.equal(checkBrep(customNut.brep, { strict: true }).valid, true);
  assert.equal(customNut.acrossFlats, 14);
  assert.equal(customNut.height, 7);
});
