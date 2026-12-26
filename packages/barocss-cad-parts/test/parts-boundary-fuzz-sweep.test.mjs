import assert from 'node:assert/strict';
import test from 'node:test';
import { BarocssError, checkBrep } from '@barocss/cad';
import { makeNonFiniteValues } from '../../barocss-cad/test/helpers/adversarial-fixtures.mjs';
import {
  bearingRowProblem,
  bevelGear,
  bevelGearDimensions,
  buildHexStandoff,
  createAnchoredBearing,
  createAnchoredHexBolt,
  createAnchoredHexNut,
  internalGear,
  internalGearDimensions,
  isGearError,
  lookupFit,
  openBeltLength,
  spurGear,
  spurGearDimensions,
  spurRack,
  spurRackDimensions,
  throatedWheelGeom,
  worm,
  wormDimensions,
  wormWheelSpec,
} from '../src/index.ts';
import { buildBellcrank } from '../src/bellcrank.ts';
import { buildClevisFork } from '../src/clevis-fork.ts';
import { buildEyeBolt } from '../src/eye-bolt.ts';
import { buildGenevaWheel } from '../src/geneva-wheel.ts';
import { buildHandwheel } from '../src/handwheel.ts';
import { buildJawCoupling } from '../src/jaw-coupling.ts';
import { buildLobedKnob } from '../src/lobed-knob.ts';
import { buildPillowBlock } from '../src/pillow-block.ts';
import { buildPipeFlange } from '../src/pipe-flange.ts';
import { buildRatchetWheel } from '../src/ratchet-wheel.ts';
import { buildRodEnd } from '../src/rod-end.ts';
import { buildShaftCollar } from '../src/shaft-collar.ts';
import { buildTSlotNut } from '../src/t-slot-nut.ts';
import { buildTurnbuckle } from '../src/turnbuckle.ts';
import { buildWingNut } from '../src/wing-nut.ts';

function fail(code, message) {
  const err = new RangeError(`[${code}] ${message}`);
  err.code = code;
  throw err;
}

const BAD_NUMBERS = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];

function assertRejectsNonFiniteFields(label, builder, baseSpec, numericKeys) {
  for (const key of numericKeys) {
    for (const bad of BAD_NUMBERS) {
      assert.throws(
        () => builder({ ...baseSpec, [key]: bad }, `fuzz_${label}_${key}`, fail),
        /finite|integer|PARAMETER/i,
        `${label}.${key}=${String(bad)} must throw explicit PARAMETER error`,
      );
    }
  }
}

test('#3951: buildTSlotNut rejects NaN/Infinity across all dimensions & bore fields and builds valid nuts', () => {
  const validDin = {
    style: 'din-508',
    flangeWidth: 22,
    flangeThickness: 6,
    neckWidth: 13.7,
    neckHeight: 6,
    length: 22,
    boreDiameter: 8,
    boreDepth: 0,
    neckBevel: 0.8,
  };

  // Explicit #3951 repros:
  assert.throws(
    () => buildTSlotNut({ ...validDin, flangeWidth: Number.POSITIVE_INFINITY }, 't1', fail),
    /finite/i,
  );
  assert.throws(
    () => buildTSlotNut({ ...validDin, boreDepth: Number.NaN }, 't2', fail),
    /finite/i,
  );
  assert.throws(
    () => buildTSlotNut({ ...validDin, boreDepth: Number.POSITIVE_INFINITY }, 't3', fail),
    /finite/i,
  );
  assert.throws(
    () => buildTSlotNut({ ...validDin, boreDiameter: Number.NaN }, 't4', fail),
    /finite/i,
  );
  assert.throws(
    () => buildTSlotNut({ ...validDin, neckBevel: Number.NaN }, 't5', fail),
    /finite/i,
  );

  // Full numeric field fuzz
  assertRejectsNonFiniteFields(
    't-slot-nut',
    buildTSlotNut,
    validDin,
    ['flangeWidth', 'flangeThickness', 'neckWidth', 'neckHeight', 'length', 'boreDiameter', 'boreDepth', 'neckBevel'],
  );

  // Valid din-508 through-bore, blind-bore, and extrusion nut still build strictly valid B-Reps
  const throughBrep = buildTSlotNut(validDin, 't_ok_thru', fail);
  assert.equal(checkBrep(throughBrep, { strict: true }).valid, true);

  const blindBrep = buildTSlotNut({ ...validDin, boreDepth: 8 }, 't_ok_blind', fail);
  assert.equal(checkBrep(blindBrep, { strict: true }).valid, true);

  const extrusionBrep = buildTSlotNut({ ...validDin, style: 'extrusion', boreDepth: 0 }, 't_ok_ext', fail);
  assert.equal(checkBrep(extrusionBrep, { strict: true }).valid, true);
});

test('package-wide sweep: all 14 sibling build* part builders reject NaN/±Infinity on every numeric parameter', () => {
  const t0 = performance.now();

  assertRejectsNonFiniteFields(
    'bellcrank',
    buildBellcrank,
    {
      armAngle: 90,
      arm1Length: 45,
      arm2Length: 45,
      thickness: 8,
      pivotOuterDiameter: 22,
      pivotBoreDiameter: 10,
      endOuterDiameter: 14,
      endBoreDiameter: 6,
      hubHeight: 4,
      slotLength: 0,
      slotWidth: 0,
      keywayWidth: 0,
      keywayDepth: 0,
    },
    [
      'armAngle', 'arm1Length', 'arm2Length', 'thickness', 'pivotOuterDiameter',
      'pivotBoreDiameter', 'endOuterDiameter', 'endBoreDiameter', 'hubHeight',
      'slotLength', 'slotWidth', 'keywayWidth', 'keywayDepth',
    ],
  );

  assertRejectsNonFiniteFields(
    'clevis-fork',
    buildClevisFork,
    {
      forkLength: 36,
      forkWidth: 20,
      forkHeight: 20,
      slotWidth: 10,
      slotDepth: 20,
      pinBoreDiameter: 8,
      shankDiameter: 14,
      shankLength: 16,
      rodBoreDiameter: 8,
      rodBoreDepth: 12,
    },
    [
      'forkLength', 'forkWidth', 'forkHeight', 'slotWidth', 'slotDepth',
      'pinBoreDiameter', 'shankDiameter', 'shankLength', 'rodBoreDiameter', 'rodBoreDepth',
    ],
  );

  assertRejectsNonFiniteFields(
    'eye-bolt',
    buildEyeBolt,
    {
      style: 'bolt',
      eyeInnerDiameter: 20,
      ringDiameter: 8,
      shoulderDiameter: 22,
      shoulderHeight: 8,
      shankDiameter: 10,
      shankLength: 20,
      boreDiameter: 0,
      boreDepth: 0,
    },
    [
      'eyeInnerDiameter', 'ringDiameter', 'shoulderDiameter', 'shoulderHeight',
      'shankDiameter', 'shankLength', 'boreDiameter', 'boreDepth',
    ],
  );

  assertRejectsNonFiniteFields(
    'geneva-wheel',
    buildGenevaWheel,
    {
      slotCount: 6,
      centerDistance: 60,
      pinDiameter: 6,
      slotClearance: 0.2,
      thickness: 8,
      lockingRadius: 18,
      hubDiameter: 16,
      hubHeight: 4,
      boreDiameter: 8,
      keywayWidth: 0,
      keywayDepth: 0,
    },
    [
      'slotCount', 'centerDistance', 'pinDiameter', 'slotClearance', 'thickness',
      'lockingRadius', 'hubDiameter', 'hubHeight', 'boreDiameter', 'keywayWidth', 'keywayDepth',
    ],
  );
  assert.throws(
    () => buildGenevaWheel({
      slotCount: 6, centerDistance: 60, pinDiameter: 6, slotClearance: 0.2, thickness: 8,
      lockingRadius: -5, hubDiameter: 16, hubHeight: 4, boreDiameter: 8, keywayWidth: 0, keywayDepth: 0,
    }, 'gv_neg', fail),
    /non-negative/i,
  );

  assertRejectsNonFiniteFields(
    'handwheel',
    buildHandwheel,
    {
      outerDiameter: 120,
      rimDiameter: 16,
      spokeCount: 3,
      spokeWidth: 10,
      spokeThickness: 8,
      hubDiameter: 28,
      hubHeight: 20,
      boreDiameter: 12,
      keywayWidth: 0,
      keywayDepth: 0,
      handleHeight: 0,
      handleDiameter: 14,
    },
    [
      'outerDiameter', 'rimDiameter', 'spokeCount', 'spokeWidth', 'spokeThickness',
      'hubDiameter', 'hubHeight', 'boreDiameter', 'keywayWidth', 'keywayDepth',
      'handleHeight', 'handleDiameter',
    ],
  );

  assertRejectsNonFiniteFields(
    'jaw-coupling',
    buildJawCoupling,
    {
      outerDiameter: 40,
      hubLength: 16,
      jawHeight: 12,
      jawCount: 3,
      jawInnerDiameter: 20,
      jawFillRatio: 0.45,
      boreDiameter: 12,
      keywayWidth: 0,
      keywayDepth: 0,
      setScrewDiameter: 0,
    },
    [
      'outerDiameter', 'hubLength', 'jawHeight', 'jawCount', 'jawInnerDiameter',
      'jawFillRatio', 'boreDiameter', 'keywayWidth', 'keywayDepth', 'setScrewDiameter',
    ],
  );

  assertRejectsNonFiniteFields(
    'lobed-knob',
    buildLobedKnob,
    {
      outerDiameter: 40,
      gripHeight: 14,
      lobeCount: 5,
      scallopRadius: 6,
      scallopDepth: 3,
      hubDiameter: 18,
      hubHeight: 6,
      boreDiameter: 8,
      boreDepth: 0,
      pocketSide: 'none',
      hexAcrossFlats: 0,
      hexDepth: 0,
      topChamfer: 0.5,
    },
    [
      'outerDiameter', 'gripHeight', 'lobeCount', 'scallopRadius', 'scallopDepth',
      'hubDiameter', 'hubHeight', 'boreDiameter', 'boreDepth', 'hexAcrossFlats',
      'hexDepth', 'topChamfer',
    ],
  );
  assert.throws(
    () => buildLobedKnob({
      outerDiameter: 40, gripHeight: 14, lobeCount: 5, scallopRadius: 6, scallopDepth: 3,
      hubDiameter: 18, hubHeight: 6, boreDiameter: 8, boreDepth: 0, pocketSide: 'invalid',
      hexAcrossFlats: 0, hexDepth: 0, topChamfer: 0.5,
    }, 'lk_bad_side', fail),
    /pocketSide/i,
  );

  assertRejectsNonFiniteFields(
    'pillow-block',
    buildPillowBlock,
    {
      boreDiameter: 20,
      housingOuterDiameter: 46,
      centerHeight: 34,
      housingWidth: 26,
      baseLength: 120,
      baseWidth: 32,
      baseThickness: 12,
      boltSpacing: 92,
      boltHoleDiameter: 10,
      boltSlotLength: 4,
      greaseBossHeight: 4,
    },
    [
      'boreDiameter', 'housingOuterDiameter', 'centerHeight', 'housingWidth',
      'baseLength', 'baseWidth', 'baseThickness', 'boltSpacing',
      'boltHoleDiameter', 'boltSlotLength', 'greaseBossHeight',
    ],
  );

  assertRejectsNonFiniteFields(
    'pipe-flange',
    buildPipeFlange,
    {
      style: 'weld-neck',
      outerDiameter: 115,
      flangeThickness: 14,
      boreDiameter: 30,
      boltCircleDiameter: 85,
      boltCount: 4,
      boltHoleDiameter: 12,
      raisedFaceDiameter: 60,
      raisedFaceHeight: 2,
      hubDiameter: 54,
      hubHeight: 20,
      neckDiameter: 42,
    },
    [
      'outerDiameter', 'flangeThickness', 'boreDiameter', 'boltCircleDiameter',
      'boltCount', 'boltHoleDiameter', 'raisedFaceDiameter', 'raisedFaceHeight',
      'hubDiameter', 'hubHeight', 'neckDiameter',
    ],
  );
  assert.throws(
    () => buildPipeFlange({
      style: 'unknown', outerDiameter: 115, flangeThickness: 14, boreDiameter: 30,
      boltCircleDiameter: 85, boltCount: 4, boltHoleDiameter: 12,
      raisedFaceDiameter: 60, raisedFaceHeight: 2, hubDiameter: 54, hubHeight: 20,
    }, 'pf_bad_style', fail),
    /style/i,
  );

  assertRejectsNonFiniteFields(
    'ratchet-wheel',
    buildRatchetWheel,
    {
      outerDiameter: 60,
      toothCount: 12,
      toothDepth: 4,
      thickness: 8,
      tipLand: 1,
      rakeAngle: 10,
      hand: 'cw',
      hubDiameter: 20,
      hubHeight: 6,
      boreDiameter: 10,
      keywayWidth: 0,
      keywayDepth: 0,
    },
    [
      'outerDiameter', 'toothCount', 'toothDepth', 'thickness', 'tipLand',
      'rakeAngle', 'hubDiameter', 'hubHeight', 'boreDiameter', 'keywayWidth', 'keywayDepth',
    ],
  );
  assert.throws(
    () => buildRatchetWheel({
      outerDiameter: 60, toothCount: 12, toothDepth: 4, thickness: 8, tipLand: 1,
      rakeAngle: 10, hand: 'left', hubDiameter: 20, hubHeight: 6,
      boreDiameter: 10, keywayWidth: 0, keywayDepth: 0,
    }, 'rw_bad_hand', fail),
    /hand/i,
  );

  assertRejectsNonFiniteFields(
    'rod-end',
    buildRodEnd,
    {
      shankStyle: 'male',
      boreDiameter: 10,
      ballWidth: 14,
      headDiameter: 26,
      headThickness: 10,
      centerToEnd: 46,
      shankDiameter: 10,
      shankBoreDiameter: 0,
      shankBoreDepth: 0,
      wrenchFlat: 0,
    },
    [
      'boreDiameter', 'ballWidth', 'headDiameter', 'headThickness',
      'centerToEnd', 'shankDiameter', 'shankBoreDiameter', 'shankBoreDepth', 'wrenchFlat',
    ],
  );

  assertRejectsNonFiniteFields(
    'shaft-collar',
    buildShaftCollar,
    {
      style: 'split-clamp',
      boreDiameter: 12,
      outerDiameter: 28,
      width: 12,
      chamfer: 0.8,
      screwDiameter: 4,
      screwCount: 1,
      slitWidth: 2,
    },
    ['boreDiameter', 'outerDiameter', 'width', 'chamfer', 'screwDiameter', 'screwCount', 'slitWidth'],
  );

  assertRejectsNonFiniteFields(
    'turnbuckle',
    buildTurnbuckle,
    {
      style: 'open-body',
      bodyLength: 80,
      bodyWidth: 22,
      bodyHeight: 14,
      windowLength: 40,
      windowWidth: 10,
      bossDiameter: 16,
      bossLength: 10,
      boreDiameter: 8,
    },
    ['bodyLength', 'bodyWidth', 'bodyHeight', 'windowLength', 'windowWidth', 'bossDiameter', 'bossLength', 'boreDiameter'],
  );

  assertRejectsNonFiniteFields(
    'wing-nut',
    buildWingNut,
    {
      boreDiameter: 6,
      boreDepth: 0,
      hubDiameter: 14,
      hubHeight: 12,
      flangeDiameter: 0,
      flangeHeight: 0,
      wingSpan: 34,
      wingHeight: 16,
      wingThickness: 3.5,
      wingTipRadius: 4,
    },
    [
      'boreDiameter', 'boreDepth', 'hubDiameter', 'hubHeight', 'flangeDiameter',
      'flangeHeight', 'wingSpan', 'wingHeight', 'wingThickness', 'wingTipRadius',
    ],
  );

  assert.ok(performance.now() - t0 < 1000, 'boundary fuzz sweep should finish in < 1s');
});

test('package-wide sweep: anchored-parts prototype safety & core families reject poisoned inputs', () => {
  for (const protoKey of ['toString', 'constructor', '__proto__', 'valueOf']) {
    assert.throws(
      () => createAnchoredBearing(protoKey),
      RangeError,
      `createAnchoredBearing(${protoKey}) must throw RangeError`,
    );
  }
  for (const bad of BAD_NUMBERS) {
    assert.throws(() => createAnchoredHexBolt({ nominalDiameter: bad, length: 20 }), RangeError);
    assert.throws(() => createAnchoredHexBolt({ nominalDiameter: 8, length: bad }), RangeError);
    assert.throws(() => createAnchoredHexNut({ nominalDiameter: bad }), RangeError);
    assert.throws(() => buildHexStandoff({
      acrossFlats: bad, bodyHeight: 15, boreDiameter: 3, style: 'female-female',
    }), RangeError);
    assert.throws(() => spurGearDimensions({ module: 2, teeth: bad, faceWidth: 10 }));
    assert.throws(() => wormDimensions({ axialModule: bad, starts: 1, diameter: 24, length: 40, hand: 'right' }));
    assert.throws(() => throatedWheelGeom({
      worm: { axialModule: 2, starts: 1, diameter: 24, length: 40, hand: 'right', form: 'ZA' },
      teeth: bad,
      faceWidth: 12,
    }));
    assert.throws(() => openBeltLength(bad, 20, 100));
    assert.throws(() => lookupFit([], 'H7', bad));
  }
  assert.ok(bearingRowProblem({ id: 'x', bore: Number.NaN, outside: 30, width: 10, estimate: true }) !== null);
});

test('Public gear entrypoint admission guards reject null, undefined, non-object specs/options, and makeNonFiniteValues() with structured gearError', () => {
  const isInvalidGearInput = (err) =>
    isGearError(err) && err instanceof BarocssError && !(err instanceof TypeError) && err.code === 'INVALID_INPUT';

  const validSpur = { module: 2, teeth: 20, faceWidth: 10 };
  const validRack = { module: 2, teeth: 8, faceWidth: 10, height: 10 };
  const validBevel = { module: 2, teeth: 20, mateTeeth: 30, faceWidth: 8 };
  const validRing = { module: 2, teeth: 40, faceWidth: 10, rimDiameter: 100 };
  const validWorm = { axialModule: 3, starts: 2, diameter: 44, hand: 'right', length: 40 };

  for (const bad of [null, undefined, 30, 'bad', false, []]) {
    assert.throws(() => spurGear(bad), isInvalidGearInput);
    assert.throws(() => spurGearDimensions(bad), isInvalidGearInput);
    assert.throws(() => spurRack(bad), isInvalidGearInput);
    assert.throws(() => spurRackDimensions(bad), isInvalidGearInput);
    assert.throws(() => bevelGear(bad), isInvalidGearInput);
    assert.throws(() => bevelGearDimensions(bad), isInvalidGearInput);
    assert.throws(() => internalGear(bad), isInvalidGearInput);
    assert.throws(() => internalGearDimensions(bad), isInvalidGearInput);
    assert.throws(() => worm(bad), isInvalidGearInput);
    assert.throws(() => wormDimensions(bad), isInvalidGearInput);
    assert.throws(() => wormWheelSpec(bad, 30), isInvalidGearInput);
    assert.throws(() => wormWheelSpec(validWorm, bad), isInvalidGearInput);
  }

  for (const badOpt of [null, 42, 'id', [], { id: 123 }]) {
    assert.throws(() => spurGear(validSpur, badOpt), isInvalidGearInput);
    assert.throws(() => spurRack(validRack, badOpt), isInvalidGearInput);
    assert.throws(() => bevelGear(validBevel, badOpt), isInvalidGearInput);
    assert.throws(() => internalGear(validRing, badOpt), isInvalidGearInput);
    assert.throws(() => worm(validWorm, badOpt), isInvalidGearInput);
  }

  assert.throws(() => bevelGear({ ...validBevel, spiral: null }), isInvalidGearInput);
  assert.throws(() => internalGear({ ...validRing, rootPolicy: 'shaper-cut', cutter: null }), isInvalidGearInput);

  for (const nf of makeNonFiniteValues()) {
    assert.throws(() => spurGear({ ...validSpur, module: nf }), isInvalidGearInput);
    assert.throws(() => spurRack({ ...validRack, module: nf }), isInvalidGearInput);
    assert.throws(() => bevelGear({ ...validBevel, module: nf }), isInvalidGearInput);
    assert.throws(() => internalGear({ ...validRing, module: nf }), isInvalidGearInput);
    assert.throws(() => worm({ ...validWorm, axialModule: nf }), isInvalidGearInput);
    assert.throws(() => wormWheelSpec(validWorm, { teeth: nf, faceWidth: 12 }), isInvalidGearInput);
    assert.throws(() => wormWheelSpec(validWorm, { teeth: 30, faceWidth: nf }), isInvalidGearInput);
    if (!Number.isFinite(nf)) {
      assert.throws(() => spurGear({ ...validSpur, minimumRim: nf }), isInvalidGearInput);
      assert.throws(() => spurRack({ ...validRack, pressureAngle: nf }), isInvalidGearInput);
      assert.throws(() => bevelGear({ ...validBevel, profileShiftCoefficient: nf }), isInvalidGearInput);
      assert.throws(() => bevelGear({ ...validBevel, offset: nf }), isInvalidGearInput);
      assert.throws(() => bevelGear({ ...validBevel, minimumRim: nf }), isInvalidGearInput);
      assert.throws(() => internalGear({ ...validRing, minimumRim: nf }), isInvalidGearInput);
      assert.throws(() => wormWheelSpec(validWorm, { teeth: 30, faceWidth: 12, profileShiftCoefficient: nf }), isInvalidGearInput);
    }
  }

  // Object.create(null) specs/fields and wormWheelSpec rootPolicy/toolTipRadius guards
  const nullProto = () => Object.create(null);
  const isAnyGearError = err => isGearError(err) && err instanceof BarocssError && !(err instanceof TypeError);
  assert.throws(() => spurGear(nullProto()), isInvalidGearInput);
  assert.throws(() => spurGear({ ...validSpur, rootPolicy: nullProto() }), isInvalidGearInput);
  assert.throws(() => spurRack({ ...validRack, rootPolicy: nullProto() }), isInvalidGearInput);
  assert.throws(() => bevelGear({ ...validBevel, pressureAngle: nullProto() }), isAnyGearError);
  assert.throws(() => bevelGear({ ...validBevel, system: nullProto() }), isAnyGearError);
  assert.throws(() => internalGear({ ...validRing, rootPolicy: nullProto() }), isInvalidGearInput);
  assert.throws(() => worm({ ...validWorm, form: nullProto() }), isInvalidGearInput);
  assert.throws(() => wormWheelSpec(validWorm, nullProto()), isInvalidGearInput);
  assert.throws(() => wormWheelSpec(validWorm, { teeth: 30, faceWidth: 12, rootPolicy: 'bogus' }), isInvalidGearInput);
  assert.throws(() => wormWheelSpec(validWorm, { teeth: 30, faceWidth: 12, rootPolicy: nullProto() }), isInvalidGearInput);
  assert.throws(() => wormWheelSpec(validWorm, { teeth: 30, faceWidth: 12, toolTipRadius: 0.5 }), isInvalidGearInput);
  assert.throws(() => wormWheelSpec(validWorm, { teeth: 30, faceWidth: 12, rootPolicy: 'generated', toolTipRadius: -0.1 }), isInvalidGearInput);
  assert.throws(() => wormWheelSpec(validWorm, { teeth: 30, faceWidth: 12, rootPolicy: 'generated', toolTipRadius: Number.NaN }), isInvalidGearInput);
  assert.throws(() => wormWheelSpec(validWorm, { teeth: 30, faceWidth: 12, rootPolicy: 'generated', toolTipRadius: nullProto() }), isInvalidGearInput);
  const validGenWheel = wormWheelSpec(validWorm, { teeth: 30, faceWidth: 12, rootPolicy: 'generated', toolTipRadius: 0.6 });
  assert.equal(validGenWheel.rootPolicy, 'generated');
  assert.equal(validGenWheel.toolTipRadius, 0.6);
});
