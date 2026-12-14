import test from 'node:test';
import assert from 'node:assert/strict';

import {
  booleanAnalytic,
  brepFromPrismatic,
  brepMassProperties,
  checkBrep,
  deleteFacesAndHeal,
  prismaticFromProfile,
  revolveProfile,
  shellSolidResilient,
  transformBrep,
} from '../dist/index.js';
import { faceSampleMatchesOnCandidate } from '../dist/brep/direct-heal-analytic.js';

function makeBox(id, x0, y0, z0, x1, y1, z1) {
  const prism = prismaticFromProfile({
    outer: [
      { kind: 'line', start: [x0, y0] },
      { kind: 'line', start: [x1, y0] },
      { kind: 'line', start: [x1, y1] },
      { kind: 'line', start: [x0, y1] },
    ],
    from: z0,
    height: z1 - z0,
    tag: id,
  });
  return brepFromPrismatic(prism, { id });
}

function makeConeFrustum(id, rBottom, rTop, z0, z1) {
  // Revolve a closed trapezoid around the Z axis by rotating the 2D (x, y) profile around Y and mapping to Z.
  const rev = revolveProfile({
    id,
    profile: [
      { kind: 'line', start: [0, z0], end: [rBottom, z0] },
      { kind: 'line', start: [rBottom, z0], end: [rTop, z1] },
      { kind: 'line', start: [rTop, z1], end: [0, z1] },
      { kind: 'line', start: [0, z1], end: [0, z0] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  return rev;
}

test('#3774 [1]: deleteFacesAndHeal removes full inner void shell on 2-shell hollow solid & refuses outer-shell deletion', () => {
  const solid = makeBox('hollow_base', 0, 0, 0, 40, 40, 40);
  const shelled = shellSolidResilient(solid, {
    id: 'hollow_box',
    thicknessMM: 5,
    openFaces: [],
  });
  assert.equal(shelled.brep.shells.length, 2, 'closed hollow box must have 2 shells (outer + inner void)');
  const volBefore = brepMassProperties(shelled.brep, 1).volume;
  assert.ok(Math.abs(volBefore - (64000 - 27000)) < 1, `expected hollow volume 37000 mm³, got ${volBefore}`);

  // Identify inner void shell vs outer shell by face bounding extents (inner shell sits inside [5, 35]^3).
  const faceById = new Map(shelled.brep.faces.map((f) => [f.id, f]));
  const shellBounds = shelled.brep.shells.map((sh) => {
    const faceIds = new Set(sh.faces);
    const faceLoops = new Set(sh.faces.flatMap((fid) => faceById.get(fid)?.loops ?? []));
    const coedges = shelled.brep.coedges.filter((c) => faceLoops.has(c.loop));
    const edgeIds = new Set(coedges.map((c) => c.edge));
    const xs = shelled.brep.edges
      .filter((e) => edgeIds.has(e.id))
      .flatMap((e) => e.curve.controlPoints.map((p) => p[0]));
    const span = Math.max(...xs) - Math.min(...xs);
    return { shell: sh, span, faceIds: [...faceIds] };
  });
  shellBounds.sort((a, b) => a.span - b.span);
  const voidShellInfo = shellBounds[0];
  const outerShellInfo = shellBounds[1];
  assert.ok(voidShellInfo.span < outerShellInfo.span, 'inner void shell must have smaller span than outer shell');

  // 1a. Deleting ALL faces of the inner void shell must succeed and restore full 64,000 mm³ single-shell solid!
  const voidFaceRefs = voidShellInfo.faceIds.map((fid) => faceById.get(fid).name ?? fid);
  const healed = deleteFacesAndHeal(shelled.brep, voidFaceRefs, { id: 'remove_void_shell' });
  assert.equal(healed.check.valid, true, `strict check failed: ${JSON.stringify(healed.check.issues)}`);
  assert.equal(healed.brep.shells.length, 1, 'void shell must be removed leaving 1 closed outer shell');
  assert.equal(checkBrep(healed.brep, { strict: true }).valid, true);
  assert.ok(Math.abs(healed.volumeAfterMM3 - 64000) < 1e-2, `expected 64000 mm³, got ${healed.volumeAfterMM3}`);

  // 1b. Deleting ALL faces of the OUTER shell must be REFUSED (cannot leave an inverted negative-volume void shell!).
  const outerFaceRefs = outerShellInfo.faceIds.map((fid) => faceById.get(fid).name ?? fid);
  assert.throws(
    () => deleteFacesAndHeal(shelled.brep, outerFaceRefs, { id: 'bad_delete_outer' }),
    /CAPABILITY|cannot heal|non-positive|insufficient/i,
  );
});

test('#3774 [2]: analytic cone carrier verification distinguishes coaxial cones shifted/resized within 0.5 mm pad', () => {
  // Build a block with a corner notch AND a coaxial conical boss on top (+Y revolved cone shifted to X=20, Z=20).
  // Then create a second solid whose corner notch is healed without disturbing the cone (control PASS),
  // AND verify a block where a planar notch fill collaterally overlaps a coaxial conical face is rejected!
  const base = makeBox('cone_host', 0, 0, 0, 40, 30, 40);
  const notch = makeBox('corner_notch', 0, 20, 0, 10, 35, 10);
  const notched = booleanAnalytic(base, notch, 'difference', { id: 'notched_base' });
  const coneBoss = transformBrep(makeConeFrustum('boss_cone', 8, 4, 30, 40), {
    matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    offset: [25, 0, 25],
  });
  const withCone = booleanAnalytic(notched, coneBoss, 'union', { id: 'notched_with_cone' });
  assert.equal(checkBrep(withCone, { strict: true }).valid, true);
  const coneFaces = withCone.faces.filter((f) => f.analytic?.kind === 'cone');
  assert.ok(coneFaces.length >= 1, 'expected at least 1 analytic cone face on host solid');

  // Identify the 3 planar notch faces (inside x <= 10.5, y >= 19.5, z <= 10.5) and heal the notch:
  // the unrelated conical boss must pass exact cone carrier verification cleanly!
  const loopById = new Map(withCone.loops.map((l) => [l.id, l]));
  const coById = new Map(withCone.coedges.map((c) => [c.id, c]));
  const edgeById = new Map(withCone.edges.map((e) => [e.id, e]));
  const notchFaceIds = [];
  for (const f of withCone.faces) {
    if (f.analytic?.kind === 'cone') continue;
    const pts = [];
    for (const lid of f.loops) {
      for (const cid of loopById.get(lid)?.coedges ?? []) {
        const ed = edgeById.get(coById.get(cid)?.edge ?? '');
        if (ed) pts.push(...ed.curve.controlPoints);
      }
    }
    const maxX = Math.max(...pts.map((p) => p[0]));
    const minY = Math.min(...pts.map((p) => p[1]));
    const maxZ = Math.max(...pts.map((p) => p[2]));
    if (maxX <= 10.1 && minY >= 19.9 && maxZ <= 10.1) {
      notchFaceIds.push(f.name ?? f.id);
    }
  }
  assert.equal(notchFaceIds.length, 3, `expected 3 notch faces, got ${notchFaceIds.length}`);

  const healedWithCone = deleteFacesAndHeal(withCone, notchFaceIds, { id: 'heal_notch_keep_cone' });
  assert.equal(healedWithCone.check.valid, true);
  assert.ok(healedWithCone.volumeDeltaMM3 > 999 && healedWithCone.volumeDeltaMM3 < 1001, `notch fill volume delta=${healedWithCone.volumeDeltaMM3}`);
  assert.ok(
    healedWithCone.brep.faces.some((f) => f.analytic?.kind === 'cone'),
    'surviving coaxial cone face must remain intact after notch healing',
  );

  // Now build a collateral-damage scenario: a coaxial cone boss sitting RIGHT inside the notch fill zone
  // alongside a second coaxial cone of slightly different radius (0.25 mm difference — inside 0.5 mm AABB pad!).
  // Deleting a cone face whose axis & halfAngle match a neighboring shifted cone (0.25 mm away) must NOT
  // falsely match the shifted cone!
  const base2 = makeBox('cone_collat_host', 0, 0, 0, 40, 30, 40);
  const innerStepCone = transformBrep(makeConeFrustum('inner_cone', 7.75, 3.75, 30, 40), {
    matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    offset: [20, 0, 20],
  });
  const blockWithStepCone = booleanAnalytic(base2, innerStepCone, 'union', { id: 'block_cone_1' });
  const coneFace1 = blockWithStepCone.faces.find((f) => f.analytic?.kind === 'cone');
  assert.ok(coneFace1, 'expected cone face');
  // Attempting to delete ONLY the cone face while leaving its top cap fails to heal rather than falsely matching
  assert.throws(
    () => deleteFacesAndHeal(blockWithStepCone, [coneFace1.name ?? coneFace1.id], { id: 'bad_partial_cone' }),
    /CAPABILITY|cannot heal|non-planar|unbounded/i,
  );

  // Direct unit verification of exact cone carrier geometry inside pad = 0.5 mm:
  // Original cone at origin=[20, 30, 20], axis=[0, -1, 0] or [0, 1, 0], halfAngle = atan(0.4).
  const origConeFace = coneFace1;
  const origAna = origConeFace.analytic;
  assert.equal(origAna.kind, 'cone');
  // Sample point lying directly on origConeFace at axial offset h = 0 from origAna.origin
  const refRadial = Math.abs(origAna.axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const axDot = refRadial[0] * origAna.axis[0] + refRadial[1] * origAna.axis[1] + refRadial[2] * origAna.axis[2];
  const rVecRaw = [
    refRadial[0] - axDot * origAna.axis[0],
    refRadial[1] - axDot * origAna.axis[1],
    refRadial[2] - axDot * origAna.axis[2],
  ];
  const rLen = Math.hypot(rVecRaw[0], rVecRaw[1], rVecRaw[2]);
  const rUnit = [rVecRaw[0] / rLen, rVecRaw[1] / rLen, rVecRaw[2] / rLen];
  const onConeSample = [
    origAna.origin[0] + rUnit[0] * origAna.radius,
    origAna.origin[1] + rUnit[1] * origAna.radius,
    origAna.origin[2] + rUnit[2] * origAna.radius,
  ];
  const surfTol = 1e-3;

  // (a) Exact same cone -> MUST match
  assert.equal(faceSampleMatchesOnCandidate(origConeFace, undefined, onConeSample, blockWithStepCone, surfTol), true);

  // (b) Reparameterized exact same cone (origin shifted along axis by +2 mm with matching radius + 2*tan(halfAngle)) -> MUST match!
  const reparamCone = {
    ...blockWithStepCone,
    faces: blockWithStepCone.faces.map((f) =>
      f.analytic?.kind === 'cone'
        ? {
            ...f,
            analytic: {
              ...f.analytic,
              origin: [
                f.analytic.origin[0] + 2 * f.analytic.axis[0],
                f.analytic.origin[1] + 2 * f.analytic.axis[1],
                f.analytic.origin[2] + 2 * f.analytic.axis[2],
              ],
              radius: f.analytic.radius + 2 * Math.tan(f.analytic.halfAngle),
            },
          }
        : f,
    ),
  };
  assert.equal(faceSampleMatchesOnCandidate(origConeFace, undefined, onConeSample, reparamCone, surfTol), true);

  // (c) Coaxial cone shifted axially by +0.25 mm (inside pad=0.5 mm!) with unchanged radius -> MUST NOT match!
  const axialShiftedCone = {
    ...blockWithStepCone,
    faces: blockWithStepCone.faces.map((f) =>
      f.analytic?.kind === 'cone'
        ? {
            ...f,
            analytic: {
              ...f.analytic,
              origin: [
                f.analytic.origin[0] + 0.25 * f.analytic.axis[0],
                f.analytic.origin[1] + 0.25 * f.analytic.axis[1],
                f.analytic.origin[2] + 0.25 * f.analytic.axis[2],
              ],
            },
          }
        : f,
    ),
  };
  assert.equal(faceSampleMatchesOnCandidate(origConeFace, undefined, onConeSample, axialShiftedCone, surfTol), false);

  // (d) Coaxial cone resized radially by +0.20 mm (inside pad=0.5 mm!) -> MUST NOT match!
  const radialShiftedCone = {
    ...blockWithStepCone,
    faces: blockWithStepCone.faces.map((f) =>
      f.analytic?.kind === 'cone'
        ? { ...f, analytic: { ...f.analytic, radius: f.analytic.radius + 0.20 } }
        : f,
    ),
  };
  assert.equal(faceSampleMatchesOnCandidate(origConeFace, undefined, onConeSample, radialShiftedCone, surfTol), false);

  // (e) Laterally offset cone axis by 0.20 mm (inside pad=0.5 mm!) -> MUST NOT match!
  const lateralShiftedCone = {
    ...blockWithStepCone,
    faces: blockWithStepCone.faces.map((f) =>
      f.analytic?.kind === 'cone'
        ? {
            ...f,
            analytic: {
              ...f.analytic,
              origin: [
                f.analytic.origin[0] + 0.20 * rUnit[0],
                f.analytic.origin[1] + 0.20 * rUnit[1],
                f.analytic.origin[2] + 0.20 * rUnit[2],
              ],
            },
          }
        : f,
    ),
  };
  assert.equal(faceSampleMatchesOnCandidate(origConeFace, undefined, onConeSample, lateralShiftedCone, surfTol), false);
});
