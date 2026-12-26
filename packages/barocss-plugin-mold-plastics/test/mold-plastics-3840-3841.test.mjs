import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BarocssError,
  booleanAnalytic,
  brepFromPrismatic,
  checkBrep,
  extrudeProfileWithHoles,
  faceGeometry,
  prismaticFromProfile,
} from '@barocss/cad';
import { makeNonFiniteValues } from '../../barocss-cad/test/helpers/adversarial-fixtures.mjs';

import {
  analyzeDraftTangentChain,
  buildMoldPartingAndShutOffs,
  buildMoldToolingSplit,
  classifyMoldFaces,
  draftFromPartingLine,
  draftPreFilletedWalls,
  draftWallsNeutralPlane,
  extractPartingLine,
  plasticLipGroove,
  plasticMountingBoss,
  plasticRibNetwork,
  plasticSnapCatch,
  plasticSnapFit,
} from '../src/index.ts';

function makeShelledBoxEnclosure(w = 80, d = 50, h = 20, wall = 2.5) {
  const outer = brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'line', start: [-w / 2, -d / 2] },
        { kind: 'line', start: [w / 2, -d / 2] },
        { kind: 'line', start: [w / 2, d / 2] },
        { kind: 'line', start: [-w / 2, d / 2] },
      ],
      from: 0,
      height: h,
      tag: 'box',
    }),
    { id: 'box_outer' },
  );
  const cavity = brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'line', start: [-w / 2 + wall, -d / 2 + wall] },
        { kind: 'line', start: [w / 2 - wall, -d / 2 + wall] },
        { kind: 'line', start: [w / 2 - wall, d / 2 - wall] },
        { kind: 'line', start: [-w / 2 + wall, d / 2 - wall] },
      ],
      from: wall,
      height: h,
      tag: 'cavity',
    }),
    { id: 'box_cavity' },
  );
  return booleanAnalytic(outer, cavity, 'difference');
}

function makePartWithSidePocketUndercut() {
  // 40 x 30 x 20 box with a lateral pocket cut into the +X side (x in [10, 20], z in [6, 14])
  // producing an overhang ceiling face at z = 14 (normal -Z, avgW = 14 > midW = 10, near top -> undercut!)
  const box = extrudeProfileWithHoles({
    id: 'undercut_box',
    height: 20,
    outer: [
      { kind: 'line', start: [-20, -15] },
      { kind: 'line', start: [20, -15] },
      { kind: 'line', start: [20, 15] },
      { kind: 'line', start: [-20, 15] },
    ],
  });
  const sidePocket = brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'line', start: [8, -6] },
        { kind: 'line', start: [22, -6] },
        { kind: 'line', start: [22, 6] },
        { kind: 'line', start: [8, 6] },
      ],
      from: 10,
      height: 8, // ceiling at z = 18 > maxW - 0.15*20 = 17 -> classified as undercut!
      tag: 'pocket',
    }),
    { id: 'side_pocket' },
  );
  return booleanAnalytic(box, sidePocket, 'difference');
}

// ============================================================================
// #3840: mold-tooling-split minDraftAngleDeg propagation, NaN guards, per-slider undercuts
// ============================================================================

test('#3840 [1]: buildMoldToolingSplit & buildMoldPartingAndShutOffs honor custom minDraftAngleDeg and reject NaN/Infinity options', () => {
  // Part with 2° drafted side walls (by building a slight frustum via draft or testing consistency directly):
  const box = extrudeProfileWithHoles({
    id: 'mold_box',
    height: 20,
    outer: [
      { kind: 'line', start: [-20, -15] },
      { kind: 'line', start: [20, -15] },
      { kind: 'line', start: [20, 15] },
      { kind: 'line', start: [-20, 15] },
    ],
  });

  // 1. partingZOverride NaN / Infinity MUST throw [INVALID_INPUT] across all 3 entry points
  for (const badZ of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(() => extractPartingLine(box, [0, 0, 1], 1.5, badZ), /INVALID_INPUT/);
    assert.throws(() => buildMoldPartingAndShutOffs(box, [0, 0, 1], 20, 'radiated', badZ), /INVALID_INPUT/);
    assert.throws(() => buildMoldToolingSplit({ part: box, partingZOverride: badZ }), /INVALID_INPUT/);
  }

  // 2. moldBlockPaddingMM NaN / Infinity / negative MUST throw [INVALID_INPUT]
  for (const badPad of [Number.NaN, Number.POSITIVE_INFINITY, -5]) {
    assert.throws(() => buildMoldPartingAndShutOffs(box, [0, 0, 1], badPad), /INVALID_INPUT/);
    assert.throws(() => buildMoldToolingSplit({ part: box, moldBlockPaddingMM: badPad }), /INVALID_INPUT/);
  }

  // 3. Invalid minDraftAngleDeg forwarded into buildMoldPartingAndShutOffs is validated consistently (not silently replaced by 1.5°)
  assert.throws(() => buildMoldPartingAndShutOffs(box, [0, 0, 1], 20, 'radiated', undefined, 95), /INVALID_INPUT/);
  assert.throws(() => buildMoldPartingAndShutOffs(box, [0, 0, 1], 20, 'radiated', undefined, -1), /INVALID_INPUT/);
  assert.throws(() => buildMoldPartingAndShutOffs(box, [0, 0, 1], 20, 'radiated', undefined, Number.NaN), /INVALID_INPUT/);

  // 4. Valid custom minDraftAngleDeg = 3.0 produces clean strict-valid parting & mold halves
  const split = buildMoldToolingSplit({ part: box, minDraftAngleDeg: 3.0, partingZOverride: 10 });
  assert.equal(split.minDraftAngleDeg, 3.0);
  assert.equal(split.partingLine.partingZ, 10);
  assert.equal(split.strictValid.cavity, true);
  assert.equal(split.strictValid.core, true);
});

test('#3840 [2]: sideCoreSolids assigns undercut faces per slider direction and guards degenerate zero-span axes', () => {
  const partWithPocket = makePartWithSidePocketUndercut();
  const split = buildMoldToolingSplit({
    part: partWithPocket,
    pullDirection: [0, 0, 1],
    sideCoreDirections: [
      [1, 0, 0],  // +X slider aligns with the +X pocket undercut
      [-1, 0, 0], // -X slider is on the opposite side (no undercuts there!)
    ],
  });

  const totalUndercuts = split.faceClassifications.filter((fc) => fc.category === 'undercut').map((fc) => fc.faceId);
  assert.ok(totalUndercuts.length >= 1, 'expected at least 1 undercut face on +X side pocket ceiling');
  assert.equal(split.sideCoreSolids.length, 2);
  assert.ok(
    split.sideCoreSolids[0].undercutFaceIds.length >= 1,
    '+X slider must claim the +X side pocket undercut face(s)',
  );
  assert.equal(
    split.sideCoreSolids[1].undercutFaceIds.length,
    0,
    '-X slider must NOT be blindly assigned +X undercut faces',
  );
  assert.equal(split.strictValid.sideCores, true);
  assert.ok(split.sideCoreSolids.every((sc) => sc.volumeMM3 > 0));

  // Degenerate zero-span axis check: planar sheet part (zero thickness in Z) with X-pull side core
  const thinSheet = buildMoldPartingAndShutOffs(
    extrudeProfileWithHoles({
      id: 'b',
      height: 10,
      outer: [
        { kind: 'line', start: [0, 0] },
        { kind: 'line', start: [10, 0] },
        { kind: 'line', start: [10, 10] },
        { kind: 'line', start: [0, 10] },
      ],
    }),
  ).partingSheet;
  const thinSplit = buildMoldToolingSplit({
    part: thinSheet,
    pullDirection: [0, 0, 1],
    sideCoreDirections: [[1, 0, 0]],
  });
  assert.equal(thinSplit.sideCoreSolids.length, 1);
  assert.ok(thinSplit.sideCoreSolids[0].volumeMM3 > 0, 'zero-span Z axis must not produce zero-volume slider box');
  assert.equal(checkBrep(thinSplit.sideCoreSolids[0].solid, { strict: true }).valid, true);
});

// ============================================================================
// #3841: plastic-enclosure-suite plane basis, rib DFM, boss draft/depth, annular slots
// ============================================================================

test('#3841 [1]: frameFromPlane rejects zero/NaN plane normal & non-finite origin/uAxis, and recovers cleanly from collinear uAxis', () => {
  const shell = makeShelledBoxEnclosure();

  // Zero or NaN normal -> PLASTIC_INVALID_PARAMETER
  for (const badNormal of [[0, 0, 0], [Number.NaN, 0, 1], [0, Number.POSITIVE_INFINITY, 0]]) {
    assert.throws(
      () => plasticRibNetwork(shell, {
        plane: { origin: [0, 0, 2.5], normal: badNormal },
        lines: [[[-10, 0], [10, 0]]],
        thickness: 1.2,
        height: 6,
      }),
      /PLASTIC_INVALID_PARAMETER|normal/,
    );
  }
  // Non-finite origin or uAxis -> PLASTIC_INVALID_PARAMETER
  assert.throws(
    () => plasticRibNetwork(shell, {
      plane: { origin: [Number.NaN, 0, 2.5], normal: [0, 0, 1] },
      lines: [[[-10, 0], [10, 0]]],
      thickness: 1.2,
      height: 6,
    }),
    /origin/,
  );
  assert.throws(
    () => plasticRibNetwork(shell, {
      plane: { origin: [0, 0, 2.5], normal: [0, 0, 1], uAxis: [Number.NaN, 0, 0] },
      lines: [[[-10, 0], [10, 0]]],
      thickness: 1.2,
      height: 6,
    }),
    /uAxis/,
  );

  // Collinear uAxis (parallel to normal) falls back cleanly to a valid right-handed orthonormal basis!
  const res = plasticRibNetwork(shell, {
    plane: { origin: [0, 0, 2.5], normal: [0, 0, 1], uAxis: [0, 0, 1] },
    lines: [[[-10, 0], [10, 0]]],
    thickness: 1.2,
    height: 6,
  });
  assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
  assert.equal(res.ribCount, 1);
});

test('#3841 [2]: plasticRibNetwork rejects NaN/<=0 maxWallRatio and non-finite/degenerate lines before probePoints', () => {
  const shell = makeShelledBoxEnclosure();
  const floorFace = shell.faces.find((f) => {
    const g = faceGeometry(f);
    return g?.kind === 'plane' && g.n[2] > 0.9 && Math.abs(g.o[2] - 2.5) < 0.2;
  });
  const faceName = floorFace.name ?? floorFace.id;

  // maxWallRatio = NaN / <= 0 MUST throw (never silently bypass enforceDfm wall check!)
  for (const badRatio of [Number.NaN, Number.POSITIVE_INFINITY, 0, -0.5]) {
    assert.throws(
      () => plasticRibNetwork(shell, {
        face: faceName,
        lines: [[[-10, 0], [10, 0]]],
        thickness: 10, // huge violation!
        height: 6,
        maxWallRatio: badRatio,
      }),
      /maxWallRatio/,
    );
  }

  // Non-finite or zero-length lines[0] rejected cleanly before firstMid/probePoints
  assert.throws(
    () => plasticRibNetwork(shell, {
      face: faceName,
      lines: [[[Number.NaN, 0], [10, 0]]],
      thickness: 1.2,
      height: 6,
    }),
    /finite/,
  );
  assert.throws(
    () => plasticRibNetwork(shell, {
      face: faceName,
      lines: [[[0, 0], [0, 0]]],
      thickness: 1.2,
      height: 6,
    }),
    /length/,
  );
});

test('#3841 [3]: plasticMountingBoss rejects negative/out-of-range draftDeg, negative holeDepth (shallow M3), and invalid dims/maxWallRatio', () => {
  const shell = makeShelledBoxEnclosure();
  const floorFace = shell.faces.find((f) => {
    const g = faceGeometry(f);
    return g?.kind === 'plane' && g.n[2] > 0.9 && Math.abs(g.o[2] - 2.5) < 0.2;
  });
  const baseBoss = {
    face: floorFace.name ?? floorFace.id,
    center: [-15, -8],
    insertSize: 'M3',
    height: 10,
    draftDeg: 1.5,
  };

  // Negative or > 15 or NaN draftDeg rejected
  for (const badDraft of [-10, -0.1, 16, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => plasticMountingBoss(shell, { ...baseBoss, draftDeg: badDraft }), /draftDeg/);
  }
  // Shallow height 0.3 with M3 produces holeDepth = -0.1 <= 0 -> MUST throw!
  assert.throws(() => plasticMountingBoss(shell, { ...baseBoss, height: 0.3 }), /holeDepth/);
  // Invalid height / holeDiameter / gussetThickness / maxWallRatio rejected
  assert.throws(() => plasticMountingBoss(shell, { ...baseBoss, height: Number.NaN }), /height/);
  assert.throws(() => plasticMountingBoss(shell, { ...baseBoss, height: -5 }), /height/);
  assert.throws(() => plasticMountingBoss(shell, { ...baseBoss, holeDiameter: 0 }), /holeDiameter/);
  assert.throws(() => plasticMountingBoss(shell, { ...baseBoss, gussetThickness: -1 }), /gussetThickness/);
  assert.throws(() => plasticMountingBoss(shell, { ...baseBoss, maxWallRatio: Number.NaN }), /maxWallRatio/);
});

test('#3841 [4]: buildAnnularSnapHookBrep rejects negative/non-integer reliefSlotCount and invalid/excessive reliefSlotWidth', () => {
  const shell = makeShelledBoxEnclosure();
  const floorFace = shell.faces.find((f) => {
    const g = faceGeometry(f);
    return g?.kind === 'plane' && g.n[2] > 0.9 && Math.abs(g.o[2] - 2.5) < 0.2;
  });
  const baseAnnular = {
    style: 'annular',
    face: floorFace.name ?? floorFace.id,
    center: [10, 0],
    innerRadius: 5,
    wallThickness: 1.2,
    beamLength: 8,
    hookUndercut: 0.6,
  };

  // Negative, fractional, NaN reliefSlotCount MUST throw
  for (const badCount of [-1, -4, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => plasticSnapFit(shell, { ...baseAnnular, reliefSlotCount: badCount }), /reliefSlotCount/);
  }

  // Non-positive or non-finite reliefSlotWidth when reliefSlotCount > 0 MUST throw
  for (const badWidth of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => plasticSnapFit(shell, { ...baseAnnular, reliefSlotCount: 4, reliefSlotWidth: badWidth }),
      /reliefSlotWidth/,
    );
  }

  // Excessive total slot width >= 2 * pi * innerRadius (~31.42 mm) MUST throw
  assert.throws(
    () => plasticSnapFit(shell, { ...baseAnnular, reliefSlotCount: 4, reliefSlotWidth: 8.0 }),
    /circumference/,
  );

  // Valid annular snap with 4 relief slots of width 2 mm (8 mm < 31.42 mm) succeeds strictly!
  const ok = plasticSnapFit(shell, { ...baseAnnular, reliefSlotCount: 4, reliefSlotWidth: 2.0 });
  assert.equal(checkBrep(ok.brep, { strict: true }).valid, true);
});

test('Public mold-plastics & draft entrypoint admission guards reject null, undefined, non-B-Rep targets, and malformed options with structured BarocssError', () => {
  const shell = makeShelledBoxEnclosure();
  const isTypedInputError = (err) =>
    err instanceof BarocssError && !(err instanceof TypeError) && err.code === 'INPUT';

  for (const bad of [null, undefined, 42, 'bad', true, [], {}, { faces: [] }]) {
    assert.throws(() => plasticRibNetwork(bad, null), isTypedInputError);
    assert.throws(() => plasticMountingBoss(bad, null), isTypedInputError);
    assert.throws(() => plasticSnapFit(bad, null), isTypedInputError);
    assert.throws(() => plasticSnapCatch(bad, null), isTypedInputError);
    assert.throws(() => plasticLipGroove(bad, null), isTypedInputError);

    assert.throws(() => buildMoldToolingSplit(bad), isTypedInputError);
    assert.throws(() => buildMoldToolingSplit({ part: bad }), isTypedInputError);
    assert.throws(() => classifyMoldFaces(bad), isTypedInputError);
    assert.throws(() => extractPartingLine(bad), isTypedInputError);
    assert.throws(() => buildMoldPartingAndShutOffs(bad), isTypedInputError);

    assert.throws(() => analyzeDraftTangentChain(bad, null), isTypedInputError);
    assert.throws(() => draftWallsNeutralPlane(bad, null), isTypedInputError);
    assert.throws(() => draftFromPartingLine(bad, null), isTypedInputError);
    assert.throws(() => draftPreFilletedWalls(bad, null), isTypedInputError);
  }

  for (const badOpt of [null, undefined, 42, 'bad', [], { id: 123 }, { face: 99 }, { plane: null }]) {
    assert.throws(() => plasticRibNetwork(shell, badOpt), isTypedInputError);
    assert.throws(() => plasticMountingBoss(shell, badOpt), isTypedInputError);
    assert.throws(() => plasticSnapFit(shell, badOpt), isTypedInputError);
    assert.throws(() => plasticSnapCatch(shell, badOpt), isTypedInputError);
    assert.throws(() => plasticLipGroove(shell, badOpt), isTypedInputError);
  }

  for (const badOpt of [null, undefined, 42, 'bad', []]) {
    assert.throws(() => analyzeDraftTangentChain(shell, badOpt), isTypedInputError);
    assert.throws(() => draftWallsNeutralPlane(shell, badOpt), isTypedInputError);
    assert.throws(() => draftFromPartingLine(shell, badOpt), isTypedInputError);
    assert.throws(() => draftPreFilletedWalls(shell, badOpt), isTypedInputError);
  }

  assert.throws(() => buildMoldToolingSplit({ part: shell, id: 123 }), isTypedInputError);
  assert.throws(() => buildMoldToolingSplit({ part: shell, partingMode: 'bogus' }), isTypedInputError);
  assert.throws(() => buildMoldToolingSplit({ part: shell, sideCoreDirections: 'not-array' }), isTypedInputError);
  for (const nf of makeNonFiniteValues()) {
    assert.throws(() => buildMoldToolingSplit({ part: shell, moldBlockPaddingMM: nf }), isTypedInputError);
    assert.throws(() => buildMoldToolingSplit({ part: shell, moldBlockMarginZMM: nf }), isTypedInputError);
  }

  // Object.create(null) option objects and fields must throw structured BarocssError, never TypeError
  const nullProto = () => Object.create(null);
  const isTypedPlasticOrDraftError = err => err instanceof BarocssError && !(err instanceof TypeError);
  assert.throws(() => plasticRibNetwork(shell, nullProto()), isTypedPlasticOrDraftError);
  assert.throws(() => plasticRibNetwork(shell, Object.assign(nullProto(), { direction: nullProto() })), isTypedPlasticOrDraftError);
  assert.throws(() => plasticRibNetwork(shell, Object.assign(nullProto(), { lines: [[[0, 0], [5, 0]]], thickness: nullProto() })), isTypedPlasticOrDraftError);
  assert.throws(() => plasticMountingBoss(shell, nullProto()), isTypedPlasticOrDraftError);
  assert.throws(() => plasticMountingBoss(shell, Object.assign(nullProto(), { center: [0, 0], height: nullProto(), outerDiameter: nullProto() })), isTypedPlasticOrDraftError);
  assert.throws(() => plasticSnapFit(shell, nullProto()), isTypedPlasticOrDraftError);
  assert.throws(() => plasticSnapFit(shell, Object.assign(nullProto(), { style: nullProto() })), isTypedPlasticOrDraftError);
  assert.throws(() => plasticSnapCatch(shell, Object.assign(nullProto(), { style: nullProto() })), isTypedPlasticOrDraftError);
  assert.throws(() => plasticLipGroove(shell, Object.assign(nullProto(), { mode: nullProto() })), isTypedPlasticOrDraftError);
  assert.throws(() => buildMoldToolingSplit(Object.assign(nullProto(), { part: shell, partingMode: nullProto() })), isTypedInputError);
  assert.throws(() => buildMoldToolingSplit(Object.assign(nullProto(), { part: shell, partingZOverride: nullProto() })), isTypedInputError);
  assert.throws(() => draftFromPartingLine(shell, Object.assign(nullProto(), { mode: nullProto() })), isTypedInputError);
});
