// Comprehensive conformance test suite for `@barocss/cad/assembly` (M4.1):
// Parametric Assembly Constraint Solver SDK, all 6 core mechanical mates,
// kinematic driving & limit checking, over/under/conflicting diagnostics,
// exact interference volume & minimum clearance, hierarchical BOM (#30863),
// exploded transforms, O(1) scoped anchor index, and STEP AP242 roundtrip.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  booleanAnalytic,
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  outputOf,
  transformBrep,
} from '../dist/index.js';

import {
  Assembly,
  checkAssemblyInterference,
  computeExplodedTransforms,
  createAssembly,
  createScopedAnchorIndex,
  definePartAnchor,
  exportSolvedAssemblyStep,
  flattenAssembly,
  fromUnifiedMateKind,
  generateAssemblyBom,
  importAssemblyFromStep,
  lookupScopedAnchor,
  lookupScopedFace,
  measureMinClearance,
  resolveAssemblyOccurrenceId,
  solveAssembly,
  solveUnifiedAssembly,
  toUnifiedMateKind,
} from '../dist/assembly/index.js';

function approx(actual, expected, tol = 1e-4, msg = '') {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${msg ? `${msg}: ` : ''}expected ${expected} ± ${tol}, got ${actual} (diff=${Math.abs(actual - expected)})`,
  );
}

function translateBrep(brep, dx, dy, dz) {
  return transformBrep(brep, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [dx, dy, dz] });
}

function createBoxBrep(dx, dy, dz) {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [-dx / 2, -dy / 2], max: [dx / 2, dy / 2] },
      { id: 'b', kind: 'extrude', sketch: 'sk', height: dz },
    ],
  });
  return translateBrep(outputOf(snap, 'b').brep, 0, 0, -dz / 2);
}

function createCylinderBrep(radius, height) {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius },
      { id: 'c', kind: 'extrude', sketch: 'sk', height },
    ],
  });
  return outputOf(snap, 'c').brep;
}

function makeBoolean(a, b, op) {
  const res = booleanAnalytic(a, b, op);
  return res.brep ?? res;
}

/** Build a box centered in XY on [0..dx] x [0..dy] x [0..dz] via translateBrep. */
function boxFromOrigin(dx, dy, dz) {
  return translateBrep(createBoxBrep(dx, dy, dz), dx / 2, dy / 2, dz / 2);
}

/** Build a cylinder centered on (cx, cy) along +Z from z0 to z0 + h. */
function cylAt(radius, height, cx = 0, cy = 0, z0 = 0) {
  return translateBrep(createCylinderBrep(radius, height), cx, cy, z0);
}

/**
 * Construct a realistic 10-body, 2-level mechanical gear-and-slider actuator assembly
 * exercising all 6 core mates (`rigid`, `coincident`, `concentric`, `distance`, `revolute`, `slider`)
 * plus a twice-instanced fastener subassembly (`FastenerKit`) for `#30863` per-parent BOM verification.
 */
function buildGearboxActuatorAssembly() {
  // 1. Base Plate: 180 x 110 x 14 mm aluminum plate with Ø26 main bore at (48, 55)
  //    and 4 × Ø6.4 mm mounting bolt through-holes at (14, 17), (14, 93), (170, 17), (170, 93)
  const plateRaw = boxFromOrigin(180, 110, 14);
  let basePlate = makeBoolean(plateRaw, cylAt(13, 20, 48, 55, -3), 'difference');
  for (const [hx, hy] of [
    [14, 17],
    [14, 93],
    [170, 17],
    [170, 93],
  ]) {
    basePlate = makeBoolean(basePlate, cylAt(3.2, 20, hx, hy, -3), 'difference');
  }

  // 2. Bearing Housing: 56 x 56 x 34 mm steel block (local origin at center of bottom face, Z in [0..34])
  // with a vertical Ø24 through-bore on its centerline.
  const housingRaw = translateBrep(createBoxBrep(56, 56, 34), 0, 0, 17);
  const housingBore = cylAt(12, 40, 0, 0, -3);
  const bearingHousing = makeBoolean(housingRaw, housingBore, 'difference');

  // 3. Driven Shaft: stepped Ø19.6 x 74 mm stainless shaft + radial indicator key above gear (Z=66..74)
  const shaftMain = cylAt(9.8, 74, 0, 0, 0);
  const shaftKey = translateBrep(createBoxBrep(8, 5, 8), 9, 0, 70);
  const drivenShaft = makeBoolean(shaftMain, shaftKey, 'union');

  // 4. Drive Gear / Rotor Disk: Ø54 x 12 mm steel disk with Ø20.2 center bore + 4 radial lugs
  const gearDisk = cylAt(27, 12, 0, 0, 0);
  const gearLugX = translateBrep(createBoxBrep(64, 8, 12), 0, 0, 6);
  const gearLugY = translateBrep(createBoxBrep(8, 64, 12), 0, 0, 6);
  const gearWithLugs = makeBoolean(makeBoolean(gearDisk, gearLugX, 'union'), gearLugY, 'union');
  const gearBore = cylAt(10.1, 18, 0, 0, -3);
  const driveGear = makeBoolean(gearWithLugs, gearBore, 'difference');

  // 5. Slider Carriage: 34 x 36 x 22 mm aluminum carriage block with top pocket (Z in [0..22])
  const carriageRaw = translateBrep(createBoxBrep(34, 36, 22), 0, 0, 11);
  const carriagePocket = translateBrep(createBoxBrep(18, 20, 10), 0, 0, 19);
  const sliderCarriage = makeBoolean(carriageRaw, carriagePocket, 'difference');

  // 6. End Stop Block: 16 x 36 x 20 mm steel block (Z in [0..20])
  const endStop = translateBrep(createBoxBrep(16, 36, 20), 0, 0, 10);

  // 7. Nested Subassembly: FastenerKit containing 2 × M6 Socket Head Cap Screws (ISO4762-M6x16)
  const boltHead = cylAt(5, 6, 0, 0, 0);
  const boltShank = cylAt(3, 12, 0, 0, -12);
  const m6Bolt = makeBoolean(boltHead, boltShank, 'union');

  const fastenerKit = createAssembly('FastenerKit')
    .addPart('bolt_front', m6Bolt, {
      name: 'M6 Socket Cap Screw',
      partNumber: 'ISO4762-M6x16',
      material: 'Stainless Steel 304',
      density: 8000,
      transform: { position: [0, -38, 0] },
      anchors: [
        definePartAnchor({
          name: 'under_head',
          origin: [0, 0, 0],
          zAxis: [0, 0, -1],
          xAxis: [1, 0, 0],
        }),
      ],
    })
    .addPart('bolt_rear', m6Bolt, {
      name: 'M6 Socket Cap Screw',
      partNumber: 'ISO4762-M6x16',
      material: 'Stainless Steel 304',
      density: 8000,
      transform: { position: [0, 38, 0] },
      anchors: [
        definePartAnchor({
          name: 'under_head',
          origin: [0, 0, 0],
          zAxis: [0, 0, -1],
          xAxis: [1, 0, 0],
        }),
      ],
    });

  const asm = createAssembly('GearboxActuator')
    .addPart('base_plate', basePlate, {
      name: 'Base Plate',
      partNumber: 'GA-100-BASE',
      material: 'Aluminum 6061-T6',
      density: 2700,
      fixed: true,
      anchors: [
        definePartAnchor({ name: 'housing_seat', origin: [48, 55, 14], zAxis: [0, 0, 1], xAxis: [1, 0, 0] }),
        definePartAnchor({ name: 'housing_bore', origin: [48, 55, 14], zAxis: [0, 0, 1], xAxis: [1, 0, 0] }),
        definePartAnchor({ name: 'housing_side_ref', origin: [0, 55, 14], zAxis: [1, 0, 0], xAxis: [0, 1, 0] }),
        definePartAnchor({ name: 'rail_origin', origin: [108, 55, 14.5], zAxis: [1, 0, 0], xAxis: [0, 0, 1] }),
        definePartAnchor({ name: 'stop_seat', origin: [164, 55, 14], zAxis: [0, 0, 1], xAxis: [1, 0, 0] }),
        definePartAnchor({ name: 'stop_bore', origin: [164, 55, 14], zAxis: [0, 0, 1], xAxis: [1, 0, 0] }),
        definePartAnchor({ name: 'fastener_mount_left', origin: [14, 55, 14.2], zAxis: [0, 0, 1], xAxis: [1, 0, 0] }),
        definePartAnchor({ name: 'fastener_mount_right', origin: [170, 55, 14.2], zAxis: [0, 0, 1], xAxis: [1, 0, 0] }),
      ],
    })
    .addPart('bearing_housing', bearingHousing, {
      name: 'Bearing Housing',
      partNumber: 'GA-200-HOUSING',
      material: 'Steel 1045',
      density: 7850,
      // Intentionally start away from final position so solver actually solves it
      transform: { position: [10, 10, 40], rotationDeg: [0, 0, 12] },
      anchors: [
        definePartAnchor({ name: 'bottom_face', origin: [0, 0, 0], zAxis: [0, 0, -1], xAxis: [1, 0, 0] }),
        definePartAnchor({ name: 'bore_axis', origin: [0, 0, 0], zAxis: [0, 0, 1], xAxis: [1, 0, 0] }),
        definePartAnchor({ name: 'left_face', origin: [-28, 0, 0], zAxis: [-1, 0, 0], xAxis: [0, 1, 0] }),
        definePartAnchor({ name: 'right_face', origin: [28, 0, 0], zAxis: [1, 0, 0], xAxis: [0, 1, 0] }),
        definePartAnchor({ name: 'shaft_seat', origin: [0, 0, 17], zAxis: [0, 0, 1], xAxis: [1, 0, 0] }),
      ],
    })
    .addPart('driven_shaft', drivenShaft, {
      name: 'Driven Shaft',
      partNumber: 'GA-300-SHAFT',
      material: 'Stainless Steel 304',
      density: 8000,
      transform: { position: [0, 0, 80] },
      anchors: [
        definePartAnchor({ name: 'bearing_journal', origin: [0, 0, 20], zAxis: [0, 0, 1], xAxis: [1, 0, 0] }),
        definePartAnchor({ name: 'gear_mount', origin: [0, 0, 52], zAxis: [0, 0, 1], xAxis: [1, 0, 0] }),
      ],
    })
    .addPart('drive_gear', driveGear, {
      name: 'Drive Rotor Gear',
      partNumber: 'GA-400-GEAR',
      material: 'Steel 4140',
      density: 7850,
      transform: { position: [120, 0, 80] },
      anchors: [
        definePartAnchor({ name: 'hub_seat', origin: [0, 0, 0], zAxis: [0, 0, 1], xAxis: [1, 0, 0] }),
      ],
    })
    .addPart('slider_carriage', sliderCarriage, {
      name: 'Slider Carriage',
      partNumber: 'GA-500-CARRIAGE',
      material: 'Aluminum 6061-T6',
      density: 2700,
      transform: { position: [90, 20, 60] },
      anchors: [
        definePartAnchor({ name: 'rail_shoe', origin: [0, 0, 0], zAxis: [1, 0, 0], xAxis: [0, 0, 1] }),
      ],
    })
    .addPart('end_stop', endStop, {
      name: 'Rail End Stop',
      partNumber: 'GA-600-STOP',
      material: 'Steel 1045',
      density: 7850,
      transform: { position: [150, 10, 50] },
      anchors: [
        definePartAnchor({ name: 'bottom_face', origin: [0, 0, 0], zAxis: [0, 0, -1], xAxis: [1, 0, 0] }),
        definePartAnchor({ name: 'left_face', origin: [-8, 0, 0], zAxis: [-1, 0, 0], xAxis: [0, 1, 0] }),
        definePartAnchor({ name: 'center_pin', origin: [0, 0, 0], zAxis: [0, 0, 1], xAxis: [1, 0, 0] }),
      ],
    })
    // Twice-instanced nested subassembly
    .addSubassembly('fasteners_left', fastenerKit, {
      name: 'Left Fastener Kit',
      partNumber: 'GA-700-FKIT',
    })
    .addSubassembly('fasteners_right', fastenerKit, {
      name: 'Right Fastener Kit',
      partNumber: 'GA-700-FKIT',
    })
    // 1. COINCIDENT: Bearing housing bottom flush on base plate top (offset 0.2mm clearance film)
    .addMate({
      id: 'housing_coincident',
      kind: 'coincident',
      targetA: { part: 'base_plate', anchor: 'housing_seat' },
      targetB: { part: 'bearing_housing', anchor: 'bottom_face' },
      orientation: 'opposed',
      offsetMm: 0.2,
    })
    // 2. CONCENTRIC: Bearing housing bore coaxial with base plate bore
    .addMate({
      id: 'housing_concentric',
      kind: 'concentric',
      targetA: { part: 'base_plate', anchor: 'housing_bore' },
      targetB: { part: 'bearing_housing', anchor: 'bore_axis' },
      orientation: 'aligned',
    })
    // 3. DISTANCE: Bearing housing left face 20 mm from base plate X=0 reference plane (locks yaw cleanly)
    .addMate({
      id: 'housing_side_distance',
      kind: 'distance',
      targetA: { part: 'base_plate', anchor: 'housing_side_ref' },
      targetB: { part: 'bearing_housing', anchor: 'left_face' },
      distanceMm: 20,
      orientation: 'opposed',
    })
    // 4. REVOLUTE: Driven shaft rotates inside bearing housing bore with [-180, 180] deg travel limits
    .addMate({
      id: 'shaft_revolute',
      kind: 'revolute',
      targetA: { part: 'bearing_housing', anchor: 'shaft_seat' },
      targetB: { part: 'driven_shaft', anchor: 'bearing_journal' },
      orientation: 'aligned',
      axialOffsetMm: 0,
      angleDeg: 0,
      limitsDeg: [-180, 180],
    })
    // 5. RIGID: Drive gear fixed rigidly to driven shaft with 15° indexing offset
    .addMate({
      id: 'gear_rigid',
      kind: 'rigid',
      targetA: { part: 'driven_shaft', anchor: 'gear_mount' },
      targetB: { part: 'drive_gear', anchor: 'hub_seat' },
      orientation: 'aligned',
      offsetMm: 0,
      spinDeg: 15,
    })
    // 6. SLIDER: Carriage slides along base plate rail (+X) with [0, 32] mm travel limits
    .addMate({
      id: 'carriage_slider',
      kind: 'slider',
      targetA: { part: 'base_plate', anchor: 'rail_origin' },
      targetB: { part: 'slider_carriage', anchor: 'rail_shoe' },
      orientation: 'aligned',
      travelMm: 10,
      limitsMm: [0, 32],
      spinDeg: 0,
    })
    // End Stop positioned by COINCIDENT + CONCENTRIC + DISTANCE (76 mm from bearing housing right face)
    .addMate({
      id: 'stop_coincident',
      kind: 'coincident',
      targetA: { part: 'base_plate', anchor: 'stop_seat' },
      targetB: { part: 'end_stop', anchor: 'bottom_face' },
      orientation: 'opposed',
      offsetMm: 0.2,
    })
    .addMate({
      id: 'stop_concentric',
      kind: 'concentric',
      targetA: { part: 'base_plate', anchor: 'stop_bore' },
      targetB: { part: 'end_stop', anchor: 'center_pin' },
      orientation: 'aligned',
    })
    .addMate({
      id: 'stop_distance',
      kind: 'distance',
      targetA: { part: 'bearing_housing', anchor: 'right_face' },
      targetB: { part: 'end_stop', anchor: 'left_face' },
      distanceMm: 80,
      orientation: 'opposed',
    })
    // Fastener kits mounted to base plate via RIGID mates (each subassembly moves rigidly as a unit!)
    .addMate({
      id: 'fasteners_left_rigid',
      kind: 'rigid',
      targetA: { part: 'base_plate', anchor: 'fastener_mount_left' },
      targetB: { part: 'fasteners_left/bolt_front', anchor: 'under_head' },
      orientation: 'opposed',
      lateralOffsetMm: [0, -38],
    })
    .addMate({
      id: 'fasteners_right_rigid',
      kind: 'rigid',
      targetA: { part: 'base_plate', anchor: 'fastener_mount_right' },
      targetB: { part: 'fasteners_right/bolt_front', anchor: 'under_head' },
      orientation: 'opposed',
      lateralOffsetMm: [0, -38],
    });

  return asm;
}

test('T1: 10-body mechanism exercising all 6 core mates solves to <1e-6 with strict B-Rep validity', () => {
  const asm = buildGearboxActuatorAssembly();
  assert.ok(asm instanceof Assembly);

  const solved = solveAssembly(asm);
  assert.equal(solved.ok, true, `expected solved.ok=true, got status=${solved.status}, resMm=${solved.residualMm}, resRad=${solved.residualRad}`);
  assert.ok(solved.residualMm < 1e-6, `residualMm=${solved.residualMm}`);
  assert.ok(solved.residualRad < 1e-6, `residualRad=${solved.residualRad}`);
  assert.equal(solved.limitViolations.length, 0);
  assert.equal(solved.conflictingMates.length, 0);
  assert.equal(solved.resolvedBodies.length, 10);

  // Verify every resolved body has a valid strict B-Rep and 16-element orthonormal Matrix4
  for (const body of solved.resolvedBodies) {
    assert.equal(body.transform.length, 16);
    const check = checkBrep(body.brep, { strict: true });
    assert.equal(check.valid, true, `strict checkBrep failed for ${body.id}: ${JSON.stringify(check.issues)}`);
  }

  // Verify analytical positions:
  // Bearing housing sits centered at (48, 55, 14.2)
  const housingPose = solved.poses.bearing_housing;
  approx(housingPose.position[0], 48, 1e-4, 'housing X');
  approx(housingPose.position[1], 55, 1e-4, 'housing Y');
  approx(housingPose.position[2], 14.2, 1e-4, 'housing Z');

  // Driven shaft journal (local Z=20) coincides with housing shaft_seat (world Z=14.2+17=31.2) => shaft Z=11.2
  const shaftPose = solved.poses.driven_shaft;
  approx(shaftPose.position[0], 48, 1e-4, 'shaft X');
  approx(shaftPose.position[1], 55, 1e-4, 'shaft Y');
  approx(shaftPose.position[2], 11.2, 1e-4, 'shaft Z');

  // Drive gear mounted at shaft gear_mount (local Z=52) => world Z = 11.2 + 52 = 63.2
  const gearPose = solved.poses.drive_gear;
  approx(gearPose.position[0], 48, 1e-4, 'gear X');
  approx(gearPose.position[1], 55, 1e-4, 'gear Y');
  approx(gearPose.position[2], 63.2, 1e-4, 'gear Z');

  // Slider carriage at rail_origin X=108 + travelMm=10 => X=118, Y=55, Z=14.5
  const carriagePose = solved.poses.slider_carriage;
  approx(carriagePose.position[0], 118, 1e-4, 'carriage X');
  approx(carriagePose.position[1], 55, 1e-4, 'carriage Y');
  approx(carriagePose.position[2], 14.5, 1e-4, 'carriage Z');

  // End stop sits at X=164 (left face at 156, which is exactly 80 mm from housing right face at 48+28=76)
  const stopPose = solved.poses.end_stop;
  approx(stopPose.position[0], 164, 1e-4, 'end_stop X');
  approx(stopPose.position[1], 55, 1e-4, 'end_stop Y');
  approx(stopPose.position[2], 14.2, 1e-4, 'end_stop Z');

  // Nested subassembly fasteners moved rigidly together (bolt_rear stays +76 mm in Y from bolt_front)
  const lbFront = solved.poses['fasteners_left/bolt_front'];
  const lbRear = solved.poses['fasteners_left/bolt_rear'];
  approx(lbFront.position[0], 14, 1e-4, 'left bolt_front X');
  approx(lbRear.position[0], 14, 1e-4, 'left bolt_rear X');
  approx(Math.abs(lbRear.position[1] - lbFront.position[1]), 76, 1e-4, 'left fastener spacing preserved');
});

test('T2 & T3: Kinematic driving sweep (revolute + slider) and mechanical limit violation / clamping', () => {
  const asm = buildGearboxActuatorAssembly();

  // Sweep revolute angle and slider travel simultaneously
  const sweepSteps = [
    { angleDeg: 0, travelMm: 0 },
    { angleDeg: 45, travelMm: 12 },
    { angleDeg: 90, travelMm: 24 },
    { angleDeg: 135, travelMm: 32 },
  ];

  for (const step of sweepSteps) {
    const solved = solveAssembly(asm, {
      drives: {
        shaft_revolute: step.angleDeg,
        carriage_slider: step.travelMm,
      },
    });
    assert.equal(solved.ok, true);
    assert.ok(solved.residualMm < 1e-6);
    assert.ok(solved.residualRad < 1e-6);
    assert.equal(solved.limitViolations.length, 0);

    // Carriage X tracks exact travelMm
    approx(solved.poses.slider_carriage.position[0], 108 + step.travelMm, 1e-4, `travel=${step.travelMm}`);

    // Drive gear rotates rigidly with driven shaft (+15 deg indexing offset)
    const gearMatrix = solved.transforms.drive_gear;
    const expectedRad = ((step.angleDeg + 15) * Math.PI) / 180;
    approx(gearMatrix[0], Math.cos(expectedRad), 1e-4, `gear cos(${step.angleDeg}+15)`);
    approx(gearMatrix[4], Math.sin(expectedRad), 1e-4, `gear sin(${step.angleDeg}+15)`);
  }

  // Exceed both limits without clamping -> reports 2 violations
  const violated = solveAssembly(asm, {
    drives: {
      shaft_revolute: 215,
      carriage_slider: 55,
    },
  });
  assert.equal(violated.limitViolations.length, 2);
  const revV = violated.limitViolations.find((v) => v.mateId === 'shaft_revolute');
  const sldV = violated.limitViolations.find((v) => v.mateId === 'carriage_slider');
  assert.ok(revV && revV.unit === 'deg' && revV.value === 215 && revV.max === 180);
  assert.ok(sldV && sldV.unit === 'mm' && sldV.value === 55 && sldV.max === 32);

  // With clampLimits: true -> clamps carriage travel to 32 mm and shaft angle to 180°
  const clamped = solveAssembly(asm, {
    drives: {
      shaft_revolute: 215,
      carriage_slider: 55,
    },
    clampLimits: true,
  });
  assert.equal(clamped.ok, true);
  assert.equal(clamped.limitViolations.length, 2);
  approx(clamped.poses.slider_carriage.position[0], 108 + 32, 1e-4, 'clamped carriage X');
});

test('T4: All 4 AssemblyMateTarget forms (anchor, face, side, explicit frame) & point distance mode', () => {
  const blockA = createBoxBrep(20, 20, 20);
  const blockB = createBoxBrep(20, 20, 20);
  const blockC = createBoxBrep(10, 10, 10);

  const asm = createAssembly('TargetVariants')
    .addPart('a', blockA, { fixed: true })
    .addPart('b', blockB, { transform: { position: [50, 50, 50] } })
    .addPart('c', blockC, { transform: { position: [0, 30, 0] } })
    // side-to-side rigid mate (top of A to bottom of B)
    .addMate({
      id: 'ab_side',
      kind: 'rigid',
      targetA: { part: 'a', side: 'top' },
      targetB: { part: 'b', side: 'bottom' },
      orientation: 'opposed',
      offsetMm: 5,
    })
    // explicit frame point-to-point distance mate (distance 25 mm between origins)
    .addMate({
      id: 'ac_point_dist',
      kind: 'distance',
      mode: 'point',
      distanceMm: 25,
      targetA: { part: 'a', origin: [0, 0, 0], axis: [1, 0, 0] },
      targetB: { part: 'c', origin: [0, 0, 0], axis: [1, 0, 0] },
    });

  const solved = solveAssembly(asm);
  assert.equal(solved.ok, true);
  assert.ok(solved.residualMm < 1e-6);

  // B center should be at (0, 0, 25): A top is +10, offset +5, B half-height +10 => Z=25
  approx(solved.poses.b.position[0], 0, 1e-4);
  approx(solved.poses.b.position[1], 0, 1e-4);
  approx(solved.poses.b.position[2], 25, 1e-4);

  // C origin distance from A origin must be exactly 25 mm
  const cPos = solved.poses.c.position;
  approx(Math.hypot(cPos[0], cPos[1], cPos[2]), 25, 1e-4, 'point distance');
});

test('T5: Diagnostics for under-constrained, over-constrained, and conflicting mates', () => {
  const cube = createBoxBrep(10, 10, 10);

  // 1. Under-constrained free part (6 DOF)
  const underAsm = createAssembly('Under')
    .addPart('base', cube, { fixed: true })
    .addPart('floating', cube, { transform: { position: [30, 0, 0] } });
  const underSolved = solveAssembly(underAsm);
  assert.equal(underSolved.ok, true);
  assert.equal(underSolved.degreesOfFreedom, 6);
  assert.deepEqual(underSolved.underConstrainedParts, ['floating']);

  // 2. Over-constrained but consistent (two identical rigid mates)
  const overAsm = createAssembly('Over')
    .addPart('base', cube, { fixed: true })
    .addPart('cap', cube, { transform: { position: [0, 0, 30] } })
    .addMate({
      id: 'r1',
      kind: 'rigid',
      targetA: { part: 'base', side: 'top' },
      targetB: { part: 'cap', side: 'bottom' },
      orientation: 'opposed',
    })
    .addMate({
      id: 'r2',
      kind: 'rigid',
      targetA: { part: 'base', side: 'top' },
      targetB: { part: 'cap', side: 'bottom' },
      orientation: 'opposed',
    });
  const overSolved = solveAssembly(overAsm);
  assert.equal(overSolved.ok, true);
  assert.ok(overSolved.overConstrainedMates.length >= 1, 'expected redundant mate reported');
  assert.equal(overSolved.conflictingMates.length, 0);

  // 3. Conflicting mates (base-cap distance both 10 mm and 25 mm)
  const conflictAsm = createAssembly('Conflict')
    .addPart('base', cube, { fixed: true })
    .addPart('cap', cube, { transform: { position: [0, 0, 20] } })
    .addMate({
      id: 'd10',
      kind: 'distance',
      distanceMm: 10,
      targetA: { part: 'base', side: 'top' },
      targetB: { part: 'cap', side: 'bottom' },
      orientation: 'opposed',
    })
    .addMate({
      id: 'd25',
      kind: 'distance',
      distanceMm: 25,
      targetA: { part: 'base', side: 'top' },
      targetB: { part: 'cap', side: 'bottom' },
      orientation: 'opposed',
    });
  const conflictSolved = solveAssembly(conflictAsm);
  assert.equal(conflictSolved.ok, false);
  assert.ok(conflictSolved.conflictingMates.length >= 1, 'expected conflicting mates reported');
  assert.ok(conflictSolved.residualMm > 1);
});

test('T6: Exact interference volume detection and minimum surface clearance', () => {
  const asm = buildGearboxActuatorAssembly();
  const solved = solveAssembly(asm);

  // Nominal assembly has ZERO interference across all 10 solid bodies (including 4 bolts in drilled Ø6.4 holes!)
  const mainCheck = checkAssemblyInterference(solved);
  assert.equal(
    mainCheck.hasInterference,
    false,
    `expected clean nominal mechanism, found interfering pairs: ${JSON.stringify(mainCheck.pairs.filter((p) => p.interfering))}`,
  );
  assert.equal(mainCheck.interferingPairCount, 0);
  assert.equal(mainCheck.totalInterferenceVolumeMm3, 0);

  // Exact clearance between two isolated boxes with known 7.5 mm gap
  const box1 = createBoxBrep(20, 20, 20);
  const box2 = translateBrep(createBoxBrep(20, 20, 20), 27.5, 0, 0);
  const directClr = measureMinClearance(box1, box2);
  approx(directClr.minClearanceMm, 7.5, 1e-2, 'direct clearance');
  assert.equal(directClr.interfering, false);

  // Exact Boolean interference volume: two 20x20x20 cubes overlapping by 10x10x10 = 1000 mm^3
  const overlapAsm = createAssembly('OverlapCheck')
    .addPart('p1', boxFromOrigin(20, 20, 20), { fixed: true })
    .addPart('p2', boxFromOrigin(20, 20, 20), { fixed: true, transform: { position: [10, 10, 10] } });
  const overlapSolved = solveAssembly(overlapAsm);
  const intReport = checkAssemblyInterference(overlapSolved);
  assert.equal(intReport.hasInterference, true);
  assert.equal(intReport.interferingPairCount, 1);
  approx(intReport.totalInterferenceVolumeMm3, 1000, 1e-2, 'exact Boolean interference volume');
  approx(intReport.pairs[0].interferenceVolumeMm3, 1000, 1e-2, 'pair interference volume');

  // Mechanism assembly clearance summary
  const clrSummary = measureMinClearance(overlapSolved);
  assert.ok(clrSummary.closestPair !== null);
  assert.equal(clrSummary.closestPair.interfering, true);
});

test('T7: Hierarchical BOM (indented, flat, and #30863 per-parent modes) with exact mass/volume', () => {
  const asm = buildGearboxActuatorAssembly();
  const solved = solveAssembly(asm);

  const indented = generateAssemblyBom(solved, { mode: 'indented' });
  const flat = generateAssemblyBom(solved, { mode: 'flat' });
  const perParent = generateAssemblyBom(solved, { mode: 'per-parent' });

  // 6 main parts + 2*2 fastener bolts = 10 physical parts; 7 unique part numbers
  assert.equal(indented.totalPartCount, 10);
  assert.equal(flat.totalPartCount, 10);
  assert.equal(perParent.totalPartCount, 10);
  assert.equal(flat.uniquePartCount, 7);

  // Verify exact total volume & mass against direct brepMassProperties sum
  let expectedVol = 0;
  let expectedMass = 0;
  for (const body of solved.resolvedBodies) {
    const props = brepMassProperties(body.localBrep, 1);
    expectedVol += props.volume;
    expectedMass += props.volume * body.density * 1e-9;
  }
  approx(indented.totalVolumeMm3, expectedVol, 1e-2, 'indented total volume');
  approx(indented.totalMassKg, expectedMass, 1e-6, 'indented total mass');
  approx(flat.totalVolumeMm3, expectedVol, 1e-2, 'flat total volume');
  approx(perParent.totalMassKg, expectedMass, 1e-6, 'per-parent total mass');

  // Verify flat BOM rolls up the 4 M6 bolts into 1 row with quantity=4
  const flatBoltRow = flat.rows.find((r) => r.partNumber === 'ISO4762-M6x16');
  assert.ok(flatBoltRow, 'expected ISO4762-M6x16 row in flat BOM');
  assert.equal(flatBoltRow.quantity, 4);
  assert.equal(flatBoltRow.totalQuantity, 4);

  // Verify #30863 per-parent BOM: FastenerKit subassembly has perParentQuantity=2,
  // and its child ISO4762-M6x16 bolt row has perParentQuantity=2 AND totalQuantity=4!
  const subRow = perParent.rows.find((r) => r.kind === 'subassembly' && r.partNumber === 'GA-700-FKIT');
  assert.ok(subRow, 'expected FastenerKit subassembly row in per-parent BOM');
  assert.equal(subRow.perParentQuantity, 2);
  assert.equal(subRow.totalQuantity, 2);

  const perParentBoltRow = perParent.rows.find((r) => r.kind === 'part' && r.partNumber === 'ISO4762-M6x16');
  assert.ok(perParentBoltRow, 'expected per-parent bolt row under FastenerKit');
  assert.equal(perParentBoltRow.perParentQuantity, 2, '2 bolts per FastenerKit subassembly');
  assert.equal(perParentBoltRow.totalQuantity, 4, '4 bolts total across 2 FastenerKit instances');
});

test('T8: O(1) scoped anchor and face lookup across solved multi-level assembly', () => {
  const asm = buildGearboxActuatorAssembly();
  const solved = solveAssembly(asm);

  const index = createScopedAnchorIndex(solved.solvedAnchored);
  assert.equal(index.instanceCount, 10);
  const housingSeat = lookupScopedAnchor(solved.solvedAnchored, 'base_plate', 'housing_seat');
  assert.ok(housingSeat, 'expected base_plate/housing_seat anchor');
  approx(housingSeat.origin[0], 48, 1e-4);
  approx(housingSeat.origin[1], 55, 1e-4);
  approx(housingSeat.origin[2], 14, 1e-4);

  const nestedBoltAnchor = lookupScopedAnchor(solved.solvedAnchored, 'fasteners_left/bolt_front', 'under_head');
  assert.ok(nestedBoltAnchor, 'expected nested fasteners_left/bolt_front/under_head anchor');
  approx(nestedBoltAnchor.origin[0], 14, 1e-4);
  assert.deepEqual(index.getAnchor('fasteners_left/bolt_front', 'under_head'), nestedBoltAnchor);

  // Verify face lookup works on any resolved body's first face
  const firstFaceName = solved.resolvedBodies[0].brep.faces[0]?.name ?? solved.resolvedBodies[0].brep.faces[0]?.id;
  const foundFace = lookupScopedFace(solved.solvedAnchored, 'base_plate', firstFaceName);
  assert.ok(foundFace !== undefined, 'expected scoped face lookup to succeed');
});

test('T9: Exploded transforms & STEP AP242 multi-level export/import roundtrip', () => {
  const asm = buildGearboxActuatorAssembly();
  const solved = solveAssembly(asm, {
    drives: { shaft_revolute: 30, carriage_slider: 15 },
  });

  // 1. Axial exploded view along +Z keeps fixed base_plate stationary and lifts stacked parts & bolts cleanly out of holes
  const exploded = computeExplodedTransforms(solved, { scale: 1.0, axis: [0, 0, 1], anchorFixed: true });
  approx(exploded.displacements.base_plate[0], 0, 1e-9);
  approx(exploded.displacements.base_plate[1], 0, 1e-9);
  approx(exploded.displacements.base_plate[2], 0, 1e-9);

  // Moving parts lifted cleanly along +Z (gear above shaft above housing above base)
  const gearDisp = exploded.displacements.drive_gear;
  assert.ok(gearDisp[2] > 40, `drive_gear should lift upward in axial exploded view, got dz=${gearDisp[2]}`);

  // Axial exploded assembly has ZERO interference across all 10 solid bodies
  const explodedCheck = checkAssemblyInterference({
    ...solved,
    resolvedBodies: exploded.resolvedBodies,
  });
  assert.equal(explodedCheck.hasInterference, false, 'axial exploded assembly should have zero interference');

  // Also verify radial explosion moves non-fixed parts outward from grounded base centroid
  const radialExploded = computeExplodedTransforms(solved, { scale: 1.0, anchorFixed: true });
  approx(radialExploded.displacements.base_plate[2], 0, 1e-9);
  assert.ok(Math.hypot(...radialExploded.displacements.drive_gear) > 10);

  // 2. STEP AP242 export & import roundtrip preserving hierarchy and body count
  const stepText = exportSolvedAssemblyStep(solved, { schema: 'AP242' });
  assert.ok(stepText.includes('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING'), 'expected AP242 schema header');
  assert.ok(stepText.includes('NEXT_ASSEMBLY_USAGE_OCCURRENCE'), 'expected NAUO assembly hierarchy records');

  const imported = importAssemblyFromStep(stepText);
  assert.ok(imported.definitions.length >= 2, 'expected root + subassembly definitions');

  // Flatten imported occurrence tree and verify all 10 solid bodies roundtripped with valid geometry
  const defById = new Map(imported.definitions.map((d) => [d.id, d]));
  let leafCount = 0;
  function countLeaves(defId) {
    const def = defById.get(defId);
    if (!def) return;
    if (def.breps.length > 0 && def.occurrences.length === 0) {
      leafCount += def.breps.length;
      for (const b of def.breps) {
        const props = brepMassProperties(b, 1);
        assert.ok(props.volume > 10, `valid imported volume for ${def.name}: ${props.volume}`);
      }
      return;
    }
    for (const occ of def.occurrences) countLeaves(occ.definitionId);
  }
  countLeaves(imported.rootId);
  assert.equal(leafCount, 10, 'expected all 10 bodies preserved across STEP AP242 roundtrip');

  // 3. Exploded STEP export also succeeds cleanly
  const explodedStep = exportSolvedAssemblyStep(solved, { schema: 'AP242', exploded });
  assert.ok(explodedStep.includes('NEXT_ASSEMBLY_USAGE_OCCURRENCE'));
  assert.notEqual(explodedStep, stepText);
});

test('#31112 hierarchical slash-path occurrence addressing ("Frame:1/Stop:1") resolves in mates and interference', () => {
  const stopBrep = boxFromOrigin(20, 20, 12);
  const pinBrep = cylAt(4.02, 16, 10, 10, -2);
  const stopWithBore = makeBoolean(stopBrep, cylAt(4.0, 20, 10, 10, -4), 'difference');

  const frameSub = createAssembly('Frame')
    .addPart('stop_block', stopWithBore, {
      name: 'Stop',
      anchors: [
        definePartAnchor({ name: 'bore', origin: [10, 10, 0], zAxis: [0, 0, 1], xAxis: [1, 0, 0] }),
      ],
    });

  const root = createAssembly('RootMachine')
    .addSubassembly('frame_left', frameSub, {
      name: 'Frame',
      fixed: true,
      transform: { position: [0, 0, 0] },
    })
    .addSubassembly('frame_right', frameSub, {
      name: 'Frame',
      fixed: true,
      transform: { position: [60, 0, 0] },
    })
    .addPart('press_pin', pinBrep, {
      name: 'Pin',
      transform: { position: [25, 25, 30] },
      anchors: [
        definePartAnchor({ name: 'axis', origin: [10, 10, 0], zAxis: [0, 0, 1], xAxis: [1, 0, 0] }),
      ],
    })
    // Mate using hierarchical slash-path occurrence addressing "Frame:1/Stop:1" -> "frame_left/stop_block"
    .addMate({
      id: 'pin_in_frame1_stop',
      kind: 'rigid',
      orientation: 'aligned',
      targetA: { part: 'Frame:1/Stop:1', anchor: 'bore' },
      targetB: { part: 'Pin:1', anchor: 'axis' },
    });

  const graph = flattenAssembly(root);
  assert.equal(resolveAssemblyOccurrenceId('Frame:1/Stop:1', graph), 'frame_left/stop_block');
  assert.equal(resolveAssemblyOccurrenceId('Frame:2/Stop:1', graph), 'frame_right/stop_block');
  assert.equal(resolveAssemblyOccurrenceId('Pin:1', graph), 'press_pin');
  // Ambiguous un-indexed "Frame/Stop" must not silently pick one
  assert.equal(resolveAssemblyOccurrenceId('Frame/Stop', graph), undefined);

  const solved = solveAssembly(root);
  assert.equal(solved.ok, true);

  // Without intentional declaration, press-fit pin collides with Frame:1/Stop:1
  const rawInterf = checkAssemblyInterference(solved);
  assert.equal(rawInterf.hasCollision, true);

  // Declare intentional press-fit using slash-path occurrence addressing ("Frame:1/Stop:1" vs "Pin:1")
  const classified = checkAssemblyInterference(solved, {
    intentional: [
      { idA: 'Frame:1/Stop:1', idB: 'Pin:1', kind: 'press-fit', maxDepthMm: 0.05 },
    ],
  });
  assert.equal(classified.hasCollision, false);
  assert.equal(classified.intentionalPairCount, 1);

  // Also works with ignorePairs using slash-path occurrence addressing
  const ignored = checkAssemblyInterference(solved, {
    ignorePairs: [['Frame:1/Stop:1', 'Pin:1']],
  });
  assert.equal(ignored.hasInterference, false);
});

test('Spring/damper mates: solveAssembly and solveUnifiedAssembly gracefully pass through force-only mates and validate inputs', () => {
  const baseBox = createBoxBrep(80, 40, 10);
  const sliderBox = createBoxBrep(20, 20, 20);
  const rockerBox = createBoxBrep(40, 12, 10);

  const asm = createAssembly('SeesawSpringAssembly')
    .addPart('base', baseBox, { fixed: true })
    .addPart('punch', sliderBox)
    .addPart('rocker', rockerBox)
    .addMate({
      id: 'punch_slide',
      kind: 'slider',
      targetA: { part: 'base', origin: [0, 0, 10], axis: [0, 0, 1], xAxis: [1, 0, 0] },
      targetB: { part: 'punch', origin: [0, 0, 0], axis: [0, 0, 1], xAxis: [1, 0, 0] },
      travelMm: 12,
      limitsMm: [0, 25],
    })
    .addMate({
      id: 'rocker_hinge',
      kind: 'revolute',
      targetA: { part: 'base', origin: [30, 0, 10], axis: [0, 1, 0], xAxis: [1, 0, 0] },
      targetB: { part: 'rocker', origin: [0, 0, 0], axis: [0, 1, 0], xAxis: [1, 0, 0] },
      angleDeg: 15,
      limitsDeg: [0, 35],
    })
    .addMate({
      id: 'punch_return_spring',
      kind: 'linear-spring-damper',
      targetA: { part: 'base', origin: [0, 0, 10], axis: [0, 0, 1] },
      targetB: { part: 'punch', origin: [0, 0, 0], axis: [0, 0, 1] },
      stiffnessNPerMm: 2.5,
      dampingNsPerMm: 0.15,
      preloadN: 20,
      freeLengthMm: 25,
      minLengthMm: 5,
      maxLengthMm: 25,
      compressionOnly: true,
    })
    .addMate({
      id: 'rocker_return_spring',
      kind: 'torsional-spring-damper',
      targetA: { part: 'base', origin: [30, 0, 10], axis: [0, 1, 0] },
      targetB: { part: 'rocker', origin: [0, 0, 0], axis: [0, 1, 0] },
      stiffnessNmmPerRad: 8000,
      dampingNmmSPerRad: 1200,
      preloadNmm: 1500,
      freeAngleDeg: 0,
      minAngleDeg: 0,
      maxAngleDeg: 35,
      compressionOnly: true,
    });

  const solved = solveAssembly(asm);
  assert.equal(solved.ok, true);
  assert.equal(solved.degreesOfFreedom, 0);
  approx(solved.residualMm, 0, 1e-4, 'kinematic residualMm');
  approx(solved.residualRad, 0, 1e-4, 'kinematic residualRad');

  const unified = solveUnifiedAssembly(asm);
  assert.equal(unified.ok, true);
  assert.equal(unified.solverPath, 'dag-fast-path', 'force-only springs must not break acyclic DAG fast-path');
  assert.equal(toUnifiedMateKind('linear-spring-damper'), 'distance');
  assert.equal(toUnifiedMateKind('torsional-spring-damper'), 'angle');
  const linEdge = unified.graph.mates.find(m => m.id === 'punch_return_spring');
  const torEdge = unified.graph.mates.find(m => m.id === 'rocker_return_spring');
  assert.ok(linEdge && torEdge);
  assert.equal(fromUnifiedMateKind(linEdge), 'linear-spring-damper');
  assert.equal(fromUnifiedMateKind(torEdge), 'torsional-spring-damper');
  assert.equal(linEdge.metadata.forceOnly, true);
  assert.equal(torEdge.metadata.forceOnly, true);

  // Validation refusal on negative stiffness or invalid limits
  const badLinear = createAssembly('BadLinearSpring')
    .addPart('base', baseBox, { fixed: true })
    .addPart('punch', sliderBox)
    .addMate({
      id: 'bad_lin',
      kind: 'linear-spring-damper',
      targetA: { part: 'base', origin: [0, 0, 0], axis: [0, 0, 1] },
      targetB: { part: 'punch', origin: [0, 0, 0], axis: [0, 0, 1] },
      stiffnessNPerMm: -1,
      dampingNsPerMm: 0.1,
      preloadN: 0,
      freeLengthMm: 10,
    });
  assert.throws(() => solveAssembly(badLinear), /non-negative/);

  const badTorsional = createAssembly('BadTorsionalSpring')
    .addPart('base', baseBox, { fixed: true })
    .addPart('rocker', rockerBox)
    .addMate({
      id: 'bad_tor',
      kind: 'torsional-spring-damper',
      targetA: { part: 'base', origin: [0, 0, 0], axis: [0, 1, 0] },
      targetB: { part: 'rocker', origin: [0, 0, 0], axis: [0, 1, 0] },
      stiffnessNmmPerRad: 1000,
      dampingNmmSPerRad: -5,
      preloadNmm: 100,
      freeAngleDeg: 0,
    });
  assert.throws(() => solveAssembly(badTorsional), /non-negative/);
});

test('Distance mate accepts backward-compatible distance alias and rejects conflicts or non-finite values', () => {
  const base = createBoxBrep(20, 20, 10);
  const cap = createBoxBrep(20, 20, 10);

  const asmCanonical = createAssembly('DistCanonical')
    .addPart('base', base, { fixed: true })
    .addPart('cap', cap)
    .addMate({
      id: 'd1',
      kind: 'distance',
      distanceMm: 15,
      targetA: { part: 'base', side: 'top' },
      targetB: { part: 'cap', side: 'bottom' },
      orientation: 'opposed',
    });
  const asmAlias = createAssembly('DistAlias')
    .addPart('base', base, { fixed: true })
    .addPart('cap', cap)
    .addMate({
      id: 'd1',
      kind: 'distance',
      distance: 15,
      targetA: { part: 'base', side: 'top' },
      targetB: { part: 'cap', side: 'bottom' },
      orientation: 'opposed',
    });

  const sCanonical = solveAssembly(asmCanonical);
  const sAlias = solveAssembly(asmAlias);
  assert.equal(sCanonical.ok, true);
  assert.equal(sAlias.ok, true);
  approx(
    sAlias.poses.cap.position[2],
    sCanonical.poses.cap.position[2],
    1e-6,
    'distance alias matches canonical distanceMm',
  );

  assert.throws(
    () => createAssembly('DistConflict')
      .addPart('base', base, { fixed: true })
      .addPart('cap', cap)
      .addMate({
        id: 'd_bad',
        kind: 'distance',
        distanceMm: 15,
        distance: 20,
        targetA: { part: 'base', side: 'top' },
        targetB: { part: 'cap', side: 'bottom' },
      }),
    /conflicting distanceMm/,
  );

  assert.throws(
    () => createAssembly('DistMissing')
      .addPart('base', base, { fixed: true })
      .addPart('cap', cap)
      .addMate({
        id: 'd_missing',
        kind: 'distance',
        targetA: { part: 'base', side: 'top' },
        targetB: { part: 'cap', side: 'bottom' },
      }),
    /requires a finite distanceMm/,
  );

  // Own prototype-polluting keys on mate payloads must throw CadAssemblyError before spreading
  const poisonedDistanceMate = JSON.parse(
    '{"id":"d_poison","kind":"distance","distance":10,"targetA":{"part":"base","side":"top"},"targetB":{"part":"cap","side":"bottom"},"__proto__":{"polluted":true}}',
  );
  assert.throws(
    () => createAssembly('DistPoison')
      .addPart('base', base, { fixed: true })
      .addPart('cap', cap)
      .addMate(poisonedDistanceMate),
    /forbidden property key/,
  );
});
