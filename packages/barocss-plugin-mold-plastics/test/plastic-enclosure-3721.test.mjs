import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  brepFromPrismatic,
  brepMassProperties,
  checkBrep,
  faceGeometry,
  kernelDiagnosticOf,
  prismaticFromProfile,
} from '@barocss/cad';
import {
  rayHit,
  revolveProfile,
  tessellateBrep,
  transformBrep,
  triangleBvh,
} from '@barocss/cad/plugin';
import {
  HEAT_SET_INSERT_PRESETS,
  plasticMountingBoss,
  plasticRibNetwork,
  plasticSnapFit,
} from '../src/index.ts';

const vol = (b) => brepMassProperties(b, 1).volume;

function makeCylindricalShell(rIn = 20, wall = 1.5, halfZ = 20) {
  const rOut = rIn + wall;
  const outer = brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'arc', start: [rOut, 0], center: [0, 0], direction: 'ccw' },
        { kind: 'arc', start: [-rOut, 0], center: [0, 0], direction: 'ccw' },
      ],
      from: -halfZ,
      height: halfZ * 2,
      tag: 'cyl_out',
    }),
    { id: 'cyl_out' },
  );
  const inner = brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'arc', start: [rIn, 0], center: [0, 0], direction: 'ccw' },
        { kind: 'arc', start: [-rIn, 0], center: [0, 0], direction: 'ccw' },
      ],
      from: -halfZ - 2,
      height: halfZ * 2 + 4,
      tag: 'cyl_in',
    }),
    { id: 'cyl_in' },
  );
  return booleanAnalytic(outer, inner, 'difference');
}

function makeHemisphericalDomeShell(rIn = 20, wall = 1.5) {
  const rOut = rIn + wall;
  const rev = revolveProfile({
    id: 'dome_rev',
    profile: [
      { kind: 'line', start: [0, rIn] },
      { kind: 'arc', start: [0, rOut], center: [0, 0], direction: 'cw' },
      { kind: 'line', start: [rOut, 0] },
      { kind: 'arc', start: [rIn, 0], center: [0, 0], direction: 'ccw' },
    ],
    axis: { origin: [0, 0], direction: [1, 0] },
    angle: 360,
  });
  return transformBrep(rev, { matrix: [0, 1, 0, 0, 0, 1, 1, 0, 0], offset: [0, 0, 0] });
}

function makeFlatPlate(w = 60, d = 40, h = 4) {
  return brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'line', start: [-w / 2, -d / 2] },
        { kind: 'line', start: [w / 2, -d / 2] },
        { kind: 'line', start: [w / 2, d / 2] },
        { kind: 'line', start: [-w / 2, d / 2] },
      ],
      from: 0,
      height: h,
      tag: 'plate',
    }),
    { id: 'plate' },
  );
}

function findPlanarFaceAtZ(brep, targetZ, normalZSign) {
  for (const face of brep.faces) {
    const geom = faceGeometry(face);
    if (!geom || geom.kind !== 'plane') continue;
    if (Math.abs(geom.o[2] - targetZ) < 1e-3 && geom.n[2] * normalZSign > 0.9) {
      return face.name;
    }
  }
  throw new Error(`No planar face at z=${targetZ} with sign ${normalZSign}`);
}

describe('#3721 plastic-enclosure-suite curved upToNext rib, boss depth & annular/cantilever snap fixes', () => {
  it('1. curved cylindrical shell upToNext rib contacts center inner wall with zero outer-skin breakthrough', () => {
    // Exact #3721 reproduction: R_in = 20 mm, wall = 1.5 mm (R_out = 21.5 mm), rib x ∈ [-15, 15] on y = 0 plane.
    const shell = makeCylindricalShell(20, 1.5, 20);
    const v0 = vol(shell);

    const res = plasticRibNetwork(shell, {
      plane: {
        origin: [0, 0, 0],
        normal: [0, 1, 0],
        uAxis: [1, 0, 0],
      },
      lines: [[[-15, 0], [15, 0]]],
      thickness: 1.0,
      upToNext: true,
      direction: 'positive',
      draftDeg: 1.5,
      enforceDfm: false,
      id: 'cyl_rib_3721',
    });

    const chk = checkBrep(res.brep, { strict: true });
    assert.equal(chk.valid, true, `strict B-Rep failed: ${chk.issues.join('; ')}`);

    // Zero outer-wall breakthrough: every vertex must remain <= R_out (21.5 mm)
    let maxR = 0;
    for (const v of res.brep.vertices) {
      const r = Math.hypot(v.point[0], v.point[1]);
      if (r > maxR) maxR = r;
    }
    assert.ok(maxR <= 21.5 + 1e-4, `rib pierced outer cylinder skin: maxR=${maxR.toFixed(4)} > 21.5`);

    // Zero center gap: at y = 19.5 mm (0.5 mm below inner apex y = 20.0), a ray along +Z from (0, 19.5, -5) MUST hit the rib!
    const mesh = tessellateBrep(res.brep, { segmentsPerQuarter: 12 });
    const bvh = triangleBvh(mesh.positions, mesh.indices);
    const hitCenter = rayHit(bvh, [0, 19.5, -5], [0, 0, 1], 1e-5);
    assert.ok(
      Number.isFinite(hitCenter) && hitCenter > 3.5 && hitCenter < 5.0,
      `expected solid rib at center y=19.5 mm (no gap below inner apex), got hit=${hitCenter}`,
    );

    // At the ends (x = ±15), outer wall is at y_out = sqrt(21.5^2 - 15^2) = 15.403 mm:
    // a ray along +Z at (15, 16.0, -5) must NOT hit any protruding rib scrap!
    const hitOutsideEnd = rayHit(bvh, [14.5, 16.5, -5], [0, 0, 1], 1e-5);
    assert.equal(
      Number.isFinite(hitOutsideEnd),
      false,
      `unexpected protruding rib material outside end outer skin: hit=${hitOutsideEnd}`,
    );

    // Exact analytic curved-top rib volume check: integral_{-15}^{15} sqrt(400 - x^2) dx ≈ 535.47 mm² * avg thickness (~1.5 mm) ≈ 800 mm³
    const addedVol = vol(res.brep) - v0;
    assert.ok(addedVol > 700 && addedVol < 1000, `unexpected curved rib added volume: ${addedVol.toFixed(2)} mm³`);
  });

  it('2. spherical dome shell upToNext rib & slanted-roof floor-mounted rib with root fillet', () => {
    // 2a. Hemispherical dome shell R_in = 20 mm, R_out = 21.5 mm
    const dome = makeHemisphericalDomeShell(20, 1.5);
    const domeRes = plasticRibNetwork(dome, {
      plane: {
        origin: [0, 0, 0],
        normal: [0, 0, 1],
        uAxis: [1, 0, 0],
      },
      lines: [[[-14, 0], [14, 0]]],
      thickness: 1.0,
      upToNext: true,
      direction: 'positive',
      draftDeg: 1.5,
      enforceDfm: false,
      id: 'dome_rib_3721',
    });
    assert.equal(checkBrep(domeRes.brep, { strict: true }).valid, true);
    let maxSphereR = 0;
    for (const v of domeRes.brep.vertices) {
      maxSphereR = Math.max(maxSphereR, Math.hypot(v.point[0], v.point[1], v.point[2]));
    }
    assert.ok(maxSphereR <= 21.5 + 1e-4, `dome rib pierced outer sphere: maxR=${maxSphereR.toFixed(4)}`);
    const domeMesh = tessellateBrep(domeRes.brep, { segmentsPerQuarter: 12 });
    const domeBvh = triangleBvh(domeMesh.positions, domeMesh.indices);
    // At z = 19.5 mm inside R_in = 20 mm dome, cavity horizontal radius is sqrt(20^2 - 19.5^2) = 4.44 mm;
    // cast from y = -3.0 mm (strictly inside cavity) along +Y -> must hit rib side wall around y ≈ -0.5 mm (dist ≈ 2.5 mm).
    const domeApexHit = rayHit(domeBvh, [0, -3.0, 19.5], [0, 1, 0], 1e-5);
    assert.ok(Number.isFinite(domeApexHit) && domeApexHit > 2.0 && domeApexHit < 3.0, `expected rib solid near dome apex z=19.5, got ${domeApexHit}`);

    // 2b. Closed-floor box with sloped ceiling (floor at z ∈ [0, 2.5], roof slopes from z_in = 10 at x = -20 to z_in = 16 at x = +20)
    //     Verifies shiftedTarget does NOT sever the rib base or root fillet on the floor!
    const slopedOuter = transformBrep(
      brepFromPrismatic(
        prismaticFromProfile({
          outer: [
            { kind: 'line', start: [-25, 0] },
            { kind: 'line', start: [25, 0] },
            { kind: 'line', start: [25, 19] },
            { kind: 'line', start: [-25, 12] },
          ],
          from: -15,
          height: 30,
          tag: 'sloped_out',
        }),
        { id: 'sloped_out' },
      ),
      // Map (X, Y, Z) -> (X, -Z, Y) so profile Y becomes world Z!
      { matrix: [1, 0, 0, 0, 0, -1, 0, 1, 0], offset: [0, 0, 0] },
    );
    const slopedCavity = transformBrep(
      brepFromPrismatic(
        prismaticFromProfile({
          outer: [
            { kind: 'line', start: [-22, 2.5] },
            { kind: 'line', start: [22, 2.5] },
            { kind: 'line', start: [22, 16.5] },
            { kind: 'line', start: [-22, 9.5] },
          ],
          from: -12,
          height: 24,
          tag: 'sloped_cav',
        }),
        { id: 'sloped_cav' },
      ),
      { matrix: [1, 0, 0, 0, 0, -1, 0, 1, 0], offset: [0, 0, 0] },
    );
    const slopedHousing = booleanAnalytic(slopedOuter, slopedCavity, 'difference');
    assert.equal(checkBrep(slopedHousing, { strict: true }).valid, true);
    const floorFace = findPlanarFaceAtZ(slopedHousing, 2.5, +1);

    const slopedRes = plasticRibNetwork(slopedHousing, {
      face: floorFace,
      lines: [[[-18, 0], [18, 0]]],
      thickness: 1.2,
      upToNext: true,
      draftDeg: 1.5,
      rootFilletRadius: 0.6,
      enforceDfm: false,
      id: 'sloped_rib_3721',
    });
    assert.equal(checkBrep(slopedRes.brep, { strict: true }).valid, true);
    // Verify rib did not protrude above outer roof line z_out(x) = 15.5 + 0.14 * x
    for (const v of slopedRes.brep.vertices) {
      const zOut = 15.5 + 0.14 * v.point[0];
      assert.ok(v.point[2] <= zOut + 1e-3, `sloped rib pierced outer roof at x=${v.point[0]}: z=${v.point[2]} > ${zOut}`);
    }
    // Verify rib is still solid right above the floor at z = 2.65 mm (floor was NOT cut by shiftedTarget!)
    const slopedMesh = tessellateBrep(slopedRes.brep, { segmentsPerQuarter: 8 });
    const slopedBvh = triangleBvh(slopedMesh.positions, slopedMesh.indices);
    const floorBaseHit = rayHit(slopedBvh, [0, -5, 2.65], [0, 1, 0], 1e-5);
    assert.ok(Number.isFinite(floorBaseHit) && floorBaseHit > 2.5 && floorBaseHit < 5.0, `rib base was severed above floor: hit=${floorBaseHit}`);
  });

  it('3. plasticMountingBoss rejects heat-set insert height < minBoreDepth + 0.4 and shallow explicit holeDepth with PLASTIC_INVALID_PARAMETER', () => {
    const plate = makeFlatPlate(60, 40, 4);
    const topFace = findPlanarFaceAtZ(plate, 4, +1);

    // M3 preset requires minBoreDepth = 6.0 mm -> minimum boss height = 6.4 mm
    for (const badHeight of [4.0, 0.3, 6.39]) {
      let caught = null;
      try {
        plasticMountingBoss(plate, {
          face: topFace,
          center: [0, 0],
          insertSize: 'M3',
          height: badHeight,
          enforceDfm: false,
        });
      } catch (err) {
        caught = err;
      }
      assert.ok(caught, `expected refusal for M3 boss height=${badHeight}`);
      const diag = kernelDiagnosticOf(caught);
      assert.equal(diag?.diagnosticCode, 'PLASTIC_INVALID_PARAMETER');
      assert.equal(diag?.measured, badHeight);
      assert.equal(diag?.limit, HEAT_SET_INSERT_PRESETS.M3.minBoreDepth + 0.4);
    }

    // Explicit holeDepth shallower than preset.minBoreDepth must also be refused
    assert.throws(
      () => plasticMountingBoss(plate, {
        face: topFace,
        center: [0, 0],
        insertSize: 'M3',
        height: 10.0,
        holeDepth: 4.0,
        enforceDfm: false,
      }),
      err => kernelDiagnosticOf(err)?.diagnosticCode === 'PLASTIC_INVALID_PARAMETER',
    );

    // Exact boundary height = minBoreDepth + 0.4 (6.4 mm for M3) succeeds with strict manifold B-Rep
    const okBoss = plasticMountingBoss(plate, {
      face: topFace,
      center: [0, 0],
      insertSize: 'M3',
      height: 6.4,
      gussetCount: 0,
      enforceDfm: false,
    });
    assert.equal(checkBrep(okBoss.brep, { strict: true }).valid, true);
  });

  it('4. plasticSnapFit validates annular reliefSlotWidth/Count strictly and wires cantilever catchStyle & catchClearance', () => {
    const plate = makeFlatPlate(60, 40, 4);
    const topFace = findPlanarFaceAtZ(plate, 4, +1);

    // 4a. Annular slot width & circumferential cap enforcement
    const badAnnularCases = [
      // Exact #3721 repro: 6 * 2.5 = 15.0 > 0.7 * 2π * 2.0 = 8.80
      { innerRadius: 2.0, reliefSlotCount: 6, reliefSlotWidth: 2.5 },
      // Borderline sliver fingers: 4 * 2.5 = 10.0 < 12.57 yet > 0.7 * 12.57 = 8.80
      { innerRadius: 2.0, reliefSlotCount: 4, reliefSlotWidth: 2.5 },
      // Too narrow / non-moldable / non-positive / non-finite slot widths
      { innerRadius: 6.0, reliefSlotCount: 4, reliefSlotWidth: 0.2 },
      { innerRadius: 6.0, reliefSlotCount: 4, reliefSlotWidth: 0 },
      { innerRadius: 6.0, reliefSlotCount: 4, reliefSlotWidth: -1.0 },
      { innerRadius: 6.0, reliefSlotCount: 4, reliefSlotWidth: Number.NaN },
      { innerRadius: 6.0, reliefSlotCount: 4, reliefSlotWidth: Number.POSITIVE_INFINITY },
      // Invalid slot counts (out of range, non-integer, negative, non-finite — #3891)
      { innerRadius: 6.0, reliefSlotCount: 1, reliefSlotWidth: 1.0 },
      { innerRadius: 6.0, reliefSlotCount: 13, reliefSlotWidth: 1.0 },
      { innerRadius: 6.0, reliefSlotCount: 2.5, reliefSlotWidth: 1.5 },
      { innerRadius: 6.0, reliefSlotCount: -1, reliefSlotWidth: 1.0 },
      { innerRadius: 6.0, reliefSlotCount: -2, reliefSlotWidth: 1.0 },
      { innerRadius: 6.0, reliefSlotCount: Number.NaN, reliefSlotWidth: 1.0 },
      { innerRadius: 6.0, reliefSlotCount: Number.POSITIVE_INFINITY, reliefSlotWidth: 1.0 },
    ];
    for (const c of badAnnularCases) {
      let caught = null;
      try {
        plasticSnapFit(plate, {
          style: 'annular',
          face: topFace,
          center: [0, 0],
          innerRadius: c.innerRadius,
          wallThickness: 1.2,
          beamLength: 5.0,
          hookUndercut: 0.5,
          reliefSlotCount: c.reliefSlotCount,
          reliefSlotWidth: c.reliefSlotWidth,
        });
      } catch (err) {
        caught = err;
      }
      assert.ok(caught, `expected refusal for annular snap ${JSON.stringify(c)}`);
      assert.equal(kernelDiagnosticOf(caught)?.diagnosticCode, 'PLASTIC_INVALID_PARAMETER');
    }

    // 4b. Cantilever catchStyle & catchClearance actually validate and build exact mating catch tool
    for (const badCatch of [
      { catchStyle: 'invalid-style', catchClearance: 0.2 },
      { catchStyle: 'pocket', catchClearance: -0.1 },
      { catchStyle: 'pocket', catchClearance: Number.NaN },
      { catchStyle: 'pocket', catchClearance: 10.0 },
    ]) {
      assert.throws(
        () => plasticSnapFit(plate, {
          style: 'cantilever',
          face: topFace,
          position: [0, 0],
          baseThickness: 2.0,
          tipThickness: 1.2,
          beamLength: 8.0,
          width: 6.0,
          hookUndercut: 1.0,
          ...badCatch,
        }),
        err => kernelDiagnosticOf(err)?.diagnosticCode === 'PLASTIC_INVALID_PARAMETER',
        `expected PLASTIC_INVALID_PARAMETER for ${JSON.stringify(badCatch)}`,
      );
    }

    const withPocketCatch = plasticSnapFit(plate, {
      style: 'cantilever',
      face: topFace,
      position: [0, 0],
      directionDeg: 0,
      baseThickness: 2.0,
      tipThickness: 1.2,
      beamLength: 8.0,
      width: 6.0,
      hookUndercut: 1.0,
      catchStyle: 'pocket',
      catchClearance: 0.25,
      id: 'cant_with_catch',
    });
    assert.equal(checkBrep(withPocketCatch.brep, { strict: true }).valid, true);
    assert.ok(withPocketCatch.matingCatch, 'matingCatch must be populated when catchStyle is specified');
    assert.equal(withPocketCatch.matingCatch.style, 'pocket');
    assert.equal(withPocketCatch.matingCatch.clearance, 0.25);
    assert.ok(Math.abs(withPocketCatch.matingCatch.width - 6.5) < 1e-6);
    assert.ok(Math.abs(withPocketCatch.matingCatch.depth - 1.25) < 1e-6);
    assert.equal(withPocketCatch.matingCatch.operation, 'difference');
    assert.equal(checkBrep(withPocketCatch.matingCatch.tool, { strict: true }).valid, true);

    // Apply matingCatch.tool directly to a mating wall positioned at xNeckFront = -2/2 + 1.2 = 0.2 mm
    const matingWall = brepFromPrismatic(
      prismaticFromProfile({
        outer: [
          { kind: 'line', start: [0.2, -15] },
          { kind: 'line', start: [4.2, -15] },
          { kind: 'line', start: [4.2, 15] },
          { kind: 'line', start: [0.2, 15] },
        ],
        from: 4,
        height: 20,
        tag: 'mating_wall',
      }),
      { id: 'mating_wall' },
    );
    const cutWall = booleanAnalytic(matingWall, withPocketCatch.matingCatch.tool, withPocketCatch.matingCatch.operation);
    assert.equal(checkBrep(cutWall, { strict: true }).valid, true);
    assert.ok(vol(cutWall) < vol(matingWall) - 10, 'matingCatch.tool must carve a real pocket out of the mating wall');
  });
});
