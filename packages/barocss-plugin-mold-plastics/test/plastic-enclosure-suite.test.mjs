import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  brepFromPrismatic,
  brepMassProperties,
  checkBrep,
  exportStep,
  faceGeometry,
  importStep,
  kernelDiagnosticOf,
  prismaticFromProfile,
} from '@barocss/cad';
import {
  HEAT_SET_INSERT_PRESETS,
  plasticLipGroove,
  plasticMountingBoss,
  plasticRibNetwork,
  plasticSnapCatch,
  plasticSnapFit,
} from '../src/index.ts';

const vol = (b) => brepMassProperties(b, 1).volume;

/** Build an open-top shelled rectangular plastic enclosure (80 × 50 × 20 mm, 2.5 mm wall). */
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

/** Build an open-top cylindrical shelled plastic cup (R_out = 25 mm, H = 22 mm, 2.5 mm wall). */
function makeCurvedCylindricalEnclosure(rOut = 25, h = 22, wall = 2.5) {
  const outer = brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'arc', start: [rOut, 0], center: [0, 0], direction: 'ccw' },
        { kind: 'arc', start: [-rOut, 0], center: [0, 0], direction: 'ccw' },
      ],
      from: 0,
      height: h,
      tag: 'cup',
    }),
    { id: 'cup_outer' },
  );
  const rIn = rOut - wall;
  const cavity = brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'arc', start: [rIn, 0], center: [0, 0], direction: 'ccw' },
        { kind: 'arc', start: [-rIn, 0], center: [0, 0], direction: 'ccw' },
      ],
      from: wall,
      height: h,
      tag: 'cup_cav',
    }),
    { id: 'cup_cavity' },
  );
  return booleanAnalytic(outer, cavity, 'difference');
}

function findPlanarFaceAtZ(brep, targetZ, normalZSign) {
  for (const face of brep.faces) {
    const geom = faceGeometry(face);
    if (!geom || geom.kind !== 'plane') continue;
    const z = geom.o[2];
    const nz = geom.n[2];
    if (Math.abs(z - targetZ) < 1e-3 && nz * normalZSign > 0.9) {
      return face.name;
    }
  }
  throw new Error(`No planar face found at z=${targetZ} with normalZSign=${normalZSign}`);
}

describe('Plastic Enclosure Feature Suite (#3442)', () => {
  it('1. plasticRibNetwork: open 2D cross-grid with mold draft & tangent root fillets on planar shelled enclosure', () => {
    const shell = makeShelledBoxEnclosure(80, 50, 20, 2.5);
    const floorFace = findPlanarFaceAtZ(shell, 2.5, +1);
    const v0 = vol(shell);

    const res = plasticRibNetwork(shell, {
      face: floorFace,
      lines: [
        [[-30, 0], [30, 0]],
        [[0, -18], [0, 18]],
      ],
      thickness: 1.4,
      height: 8.0,
      draftDeg: 1.5,
      rootFilletRadius: 0.8,
      id: 'floor_ribs',
    });

    const chk = checkBrep(res.brep, { strict: true });
    assert.equal(chk.valid, true, `strict B-Rep failed: ${chk.issues.join('; ')}`);
    assert.equal(res.ribCount, 2);
    assert.ok(res.measuredWallThickness !== null && Math.abs(res.measuredWallThickness - 2.5) < 0.25);
    assert.ok(vol(res.brep) > v0 + 100);
  });

  it('2. plasticRibNetwork: up-to-next curved cylindrical shell interior', () => {
    const cup = makeCurvedCylindricalEnclosure(25, 22, 2.5);
    const v0 = vol(cup);

    // Place a vertical rib sketch plane inside the cylindrical cavity, extruding radially up-to-next curved inner wall
    const res = plasticRibNetwork(cup, {
      plane: {
        origin: [0, 0, 11],
        normal: [1, 0, 0],
        uAxis: [0, 0, 1],
      },
      lines: [
        [[-6, 0], [6, 0]],
      ],
      thickness: 1.4,
      upToNext: true,
      direction: 'positive',
      draftDeg: 1.5,
      enforceDfm: false,
      id: 'curved_rib',
    });

    const chk = checkBrep(res.brep, { strict: true });
    assert.equal(chk.valid, true, `curved upToNext rib B-Rep failed: ${chk.issues.join('; ')}`);
    assert.equal(res.ribCount, 1);
    // Distance from center (x=0) to curved inner wall (rIn = 22.5 mm) plus embed
    assert.ok(res.resolvedHeights[0] > 21.5 && res.resolvedHeights[0] < 24.0, `unexpected upToNext height: ${res.resolvedHeights[0]}`);
    assert.ok(vol(res.brep) > v0 + 100);
  });

  it('3. plasticMountingBoss: M3 brass heat-set insert boss with outer draft & 4 cruciform anti-sink gussets', () => {
    const shell = makeShelledBoxEnclosure(80, 50, 20, 2.5);
    const floorFace = findPlanarFaceAtZ(shell, 2.5, +1);
    const v0 = vol(shell);

    const res = plasticMountingBoss(shell, {
      face: floorFace,
      center: [-20, -10],
      boreMode: 'heat-set',
      insertSize: 'M3',
      height: 12.0,
      draftDeg: 1.5,
      gussetCount: 4,
      gussetThickness: 1.4,
      id: 'm3_boss',
    });

    const chk = checkBrep(res.brep, { strict: true });
    assert.equal(chk.valid, true, `heat-set boss B-Rep failed: ${chk.issues.join('; ')}`);
    assert.equal(res.outerDiameter, HEAT_SET_INSERT_PRESETS.M3.recommendedOuterDiameter);
    assert.equal(res.holeDiameter, HEAT_SET_INSERT_PRESETS.M3.boreDiameter);
    assert.equal(res.gussetCount, 4);
    assert.ok(res.topOuterDiameter < res.outerDiameter);
    assert.ok(vol(res.brep) > v0 + 200);
  });

  it('4. plasticSnapFit & plasticSnapCatch: cantilever hook + mating catch pocket, and 360° annular snap-fit with relief slots', () => {
    const lower = makeShelledBoxEnclosure(80, 50, 18, 2.5);
    const floorFace = findPlanarFaceAtZ(lower, 2.5, +1);

    const cant = plasticSnapFit(lower, {
      style: 'cantilever',
      face: floorFace,
      position: [28, 0],
      directionDeg: 180,
      baseThickness: 2.0,
      tipThickness: 1.2,
      beamLength: 10.0,
      width: 6.0,
      hookUndercut: 1.2,
      entryAngleDeg: 30,
      retentionAngleDeg: 80,
      id: 'cant_snap',
    });
    assert.equal(checkBrep(cant.brep, { strict: true }).valid, true);
    assert.equal(cant.style, 'cantilever');

    // Mating catch pocket on a flat wall plate
    const plate = brepFromPrismatic(
      prismaticFromProfile({
        outer: [
          { kind: 'line', start: [-20, -15] },
          { kind: 'line', start: [20, -15] },
          { kind: 'line', start: [20, 15] },
          { kind: 'line', start: [-20, 15] },
        ],
        from: 0,
        height: 4.0,
        tag: 'wall',
      }),
      { id: 'wall_plate' },
    );
    const plateTop = findPlanarFaceAtZ(plate, 4.0, +1);
    const withCatch = plasticSnapCatch(plate, {
      face: plateTop,
      center: [0, 0],
      style: 'pocket',
      width: 7.0,
      height: 3.0,
      depth: 1.6,
      id: 'mating_catch',
    });
    assert.equal(checkBrep(withCatch, { strict: true }).valid, true);
    assert.ok(vol(withCatch) < vol(plate));

    // Axisymmetric 360° annular snap-fit hook with 4 axial flexure relief slots
    const annular = plasticSnapFit(plate, {
      style: 'annular',
      face: plateTop,
      center: [0, 0],
      innerRadius: 6.0,
      wallThickness: 1.4,
      beamLength: 6.0,
      hookUndercut: 0.7,
      entryAngleDeg: 30,
      retentionAngleDeg: 65,
      reliefSlotCount: 4,
      reliefSlotWidth: 1.2,
      id: 'annular_snap',
    });
    const annChk = checkBrep(annular.brep, { strict: true });
    assert.equal(annChk.valid, true, `annular snap B-Rep failed: ${annChk.issues.join('; ')}`);
    assert.equal(annular.style, 'annular');
    assert.ok(vol(annular.brep) > vol(plate) + 100);
  });

  it('5. plasticLipGroove: perimeter interlock lip and mating rabbet groove along open housing split rims', () => {
    const base = makeShelledBoxEnclosure(70, 45, 16, 3.0);
    const baseRim = findPlanarFaceAtZ(base, 16, +1);
    const vBase = vol(base);

    const lipRes = plasticLipGroove(base, {
      face: baseRim,
      mode: 'lip',
      side: 'inner',
      lipHeight: 2.0,
      lipThickness: 1.4,
      clearance: 0.15,
      id: 'base_lip',
    });
    assert.equal(checkBrep(lipRes.brep, { strict: true }).valid, true);
    assert.ok(Math.abs(lipRes.effectiveWidth - 1.25) < 1e-6);
    assert.ok(vol(lipRes.brep) > vBase + 100);

    const lid = makeShelledBoxEnclosure(70, 45, 10, 3.0);
    const lidRim = findPlanarFaceAtZ(lid, 10, +1);
    const vLid = vol(lid);

    const grooveRes = plasticLipGroove(lid, {
      face: lidRim,
      mode: 'groove',
      side: 'inner',
      lipHeight: 2.0,
      lipThickness: 1.4,
      clearance: 0.15,
      id: 'lid_groove',
    });
    assert.equal(checkBrep(grooveRes.brep, { strict: true }).valid, true);
    assert.ok(Math.abs(grooveRes.effectiveWidth - 1.55) < 1e-6);
    assert.ok(vol(grooveRes.brep) < vLid - 100);
  });

  it('6. structured KernelDiagnostic refusals on wall-thickness and draft violations', () => {
    const shell = makeShelledBoxEnclosure(80, 50, 20, 2.0);
    const floorFace = findPlanarFaceAtZ(shell, 2.0, +1);

    // Wall thickness ratio violation: 1.9 mm rib on 2.0 mm wall (> 75% maxWallRatio)
    let caughtWall = null;
    try {
      plasticRibNetwork(shell, {
        face: floorFace,
        lines: [[[-20, 0], [20, 0]]],
        thickness: 1.9,
        height: 6.0,
        maxWallRatio: 0.75,
        enforceDfm: true,
      });
    } catch (err) {
      caughtWall = err;
    }
    assert.ok(caughtWall, 'expected wall thickness violation refusal');
    const wallDiag = kernelDiagnosticOf(caughtWall);
    assert.equal(wallDiag?.diagnosticCode, 'PLASTIC_WALL_THICKNESS_VIOLATION');
    assert.equal(wallDiag?.unit, 'mm');
    assert.ok(typeof wallDiag?.measured === 'number' && wallDiag.measured > wallDiag.limit);
    assert.ok(typeof wallDiag?.recoveryHint === 'string' && wallDiag.recoveryHint.length > 0);

    // Draft collapse violation: 12° outer draft on 15 mm tall M3 boss collapses top OD below bore + 0.6 mm
    let caughtDraft = null;
    try {
      plasticMountingBoss(shell, {
        face: floorFace,
        center: [0, 0],
        insertSize: 'M3',
        outerDiameter: 9.0,
        height: 15.0,
        draftDeg: 12.0,
      });
    } catch (err) {
      caughtDraft = err;
    }
    assert.ok(caughtDraft, 'expected draft collapse refusal');
    const draftDiag = kernelDiagnosticOf(caughtDraft);
    assert.equal(draftDiag?.diagnosticCode, 'PLASTIC_DRAFT_COLLAPSE');
    assert.equal(draftDiag?.unit, 'mm');
    assert.ok(typeof draftDiag?.measured === 'number' && draftDiag.measured < draftDiag.limit);
    assert.ok(typeof draftDiag?.recoveryHint === 'string' && draftDiag.recoveryHint.length > 0);
  });

  it('7. STEP AP242 roundtrip preserves strict manifold B-Rep and volume on combined plastic enclosure', () => {
    let housing = makeShelledBoxEnclosure(80, 54, 18, 2.6);
    const floorFace = findPlanarFaceAtZ(housing, 2.6, +1);
    const rimFace = findPlanarFaceAtZ(housing, 18, +1);

    housing = plasticRibNetwork(housing, {
      face: floorFace,
      lines: [
        [[-28, 0], [28, 0]],
      ],
      thickness: 1.4,
      height: 7.0,
      draftDeg: 1.5,
      rootFilletRadius: 0.6,
      id: 'rt_rib',
    }).brep;

    housing = plasticMountingBoss(housing, {
      face: floorFace,
      center: [-22, 12],
      boreMode: 'heat-set',
      insertSize: 'M3',
      height: 10.0,
      draftDeg: 1.5,
      gussetCount: 4,
      gussetThickness: 1.4,
      id: 'rt_boss',
    }).brep;

    housing = plasticSnapFit(housing, {
      style: 'cantilever',
      face: floorFace,
      position: [26, -12],
      directionDeg: 180,
      baseThickness: 1.8,
      tipThickness: 1.1,
      beamLength: 9.0,
      width: 5.5,
      hookUndercut: 1.0,
      id: 'rt_snap',
    }).brep;

    housing = plasticLipGroove(housing, {
      face: rimFace,
      mode: 'lip',
      side: 'inner',
      lipHeight: 1.8,
      lipThickness: 1.3,
      clearance: 0.15,
      id: 'rt_lip',
    }).brep;

    assert.equal(checkBrep(housing, { strict: true }).valid, true);
    const origVol = vol(housing);

    const stepText = exportStep(housing, {
      name: 'plastic_enclosure_suite',
      semanticPmi: { material: { name: 'ABS' } },
    });
    assert.ok(stepText.includes('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF'));
    const reimported = importStep(stepText);
    const rtCheck = checkBrep(reimported, { strict: true });
    assert.equal(rtCheck.valid, true, `STEP AP242 roundtrip B-Rep failed: ${rtCheck.issues.join('; ')}`);
    const rtVol = vol(reimported);
    const relErr = Math.abs(rtVol - origVol) / origVol;
    assert.ok(relErr < 1e-3, `STEP AP242 volume drift too high: orig=${origVol.toFixed(2)}, rt=${rtVol.toFixed(2)}, relErr=${relErr}`);
  });

  it('8. #4148 runtime input guards reject invalid snap-fit center/style, unregistered insertSize, invalid boreMode/direction, and excessive gussetCount with PLASTIC_INVALID_PARAMETER', () => {
    const shell = makeShelledBoxEnclosure(80, 50, 20, 2.4);
    const floorFace = findPlanarFaceAtZ(shell, 2.4, +1);

    const assertPlasticInvalidParam = (fn, label) => {
      let caught = null;
      try {
        fn();
      } catch (err) {
        caught = err;
      }
      assert.ok(caught, `${label}: expected BarocssError refusal`);
      const diag = kernelDiagnosticOf(caught);
      assert.equal(
        diag?.diagnosticCode,
        'PLASTIC_INVALID_PARAMETER',
        `${label}: expected PLASTIC_INVALID_PARAMETER, got ${JSON.stringify(diag)} (${caught?.message})`,
      );
    };

    // 1. plasticSnapFit annular center & style validation
    for (const badCenter of [[Number.NaN, 0], [0, Number.POSITIVE_INFINITY], [0], 'origin', null]) {
      assertPlasticInvalidParam(
        () => plasticSnapFit(shell, {
          style: 'annular',
          face: floorFace,
          center: badCenter,
          innerRadius: 5,
          wallThickness: 1.2,
          beamLength: 8,
          hookUndercut: 0.6,
          reliefSlotCount: 4,
        }),
        `annular center=${JSON.stringify(badCenter)}`,
      );
    }
    for (const badStyle of ['ring', '', undefined, null]) {
      assertPlasticInvalidParam(
        () => plasticSnapFit(shell, {
          style: badStyle,
          face: floorFace,
          center: [0, 0],
          innerRadius: 5,
          wallThickness: 1.2,
          beamLength: 8,
          hookUndercut: 0.6,
        }),
        `snap-fit style=${JSON.stringify(badStyle)}`,
      );
    }
    assertPlasticInvalidParam(
      () => plasticSnapFit(shell, {
        style: 'cantilever',
        face: floorFace,
        position: [Number.NaN, 0],
        baseThickness: 1.8,
        tipThickness: 1.1,
        beamLength: 9,
        width: 5,
        hookUndercut: 1.0,
      }),
      'cantilever position=[NaN, 0]',
    );

    // 2. plasticMountingBoss unregistered insertSize (incl. prototype keys), invalid boreMode, center length, and gussetCount upper bound
    for (const badInsert of ['M6', 'm3', '', 'toString', '__proto__']) {
      assertPlasticInvalidParam(
        () => plasticMountingBoss(shell, {
          face: floorFace,
          center: [0, 0],
          insertSize: badInsert,
          height: 12,
        }),
        `insertSize=${JSON.stringify(badInsert)}`,
      );
    }
    for (const badBoreMode of ['press-fit', 'threaded', '']) {
      assertPlasticInvalidParam(
        () => plasticMountingBoss(shell, {
          face: floorFace,
          center: [0, 0],
          boreMode: badBoreMode,
          height: 10,
        }),
        `boreMode=${JSON.stringify(badBoreMode)}`,
      );
    }
    for (const badGussets of [17, 1000, -1, 2.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      assertPlasticInvalidParam(
        () => plasticMountingBoss(shell, {
          face: floorFace,
          center: [0, 0],
          height: 10,
          gussetCount: badGussets,
        }),
        `gussetCount=${String(badGussets)}`,
      );
    }

    // 3. plasticRibNetwork invalid direction
    for (const badDir of ['down', 'up', 'both', '']) {
      assertPlasticInvalidParam(
        () => plasticRibNetwork(shell, {
          face: floorFace,
          lines: [[[-10, 0], [10, 0]]],
          thickness: 1.2,
          height: 6,
          direction: badDir,
        }),
        `rib direction=${JSON.stringify(badDir)}`,
      );
    }
  });
});
