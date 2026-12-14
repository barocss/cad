import test from 'node:test';
import assert from 'node:assert/strict';

import {
  booleanAnalytic,
  brepFromPrismatic,
  checkBrep,
  evaluateCadPart,
  fullRoundFillet,
  outputOf,
  prismaticFromProfile,
  recognizeLiveRules,
  transformBrep,
} from '../dist/index.js';

function makeBoxBrep(minX, maxX, minY, maxY, minZ, maxZ, tag = 'box') {
  return brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'line', start: [minX, minY] },
        { kind: 'line', start: [maxX, minY] },
        { kind: 'line', start: [maxX, maxY] },
        { kind: 'line', start: [minX, maxY] },
      ],
      from: minZ,
      height: maxZ - minZ,
      tag,
    }),
    { id: tag },
  );
}

/** Build a cylinder of radius `r` and length `length` centered at `center` along `axis` with optional seam rotation `seamAngleRad`. */
function makeCylinderBrep(center, axis, r, length, seamAngleRad = 0, tag = 'cyl') {
  const axLen = Math.hypot(axis[0], axis[1], axis[2]);
  const a = [axis[0] / axLen, axis[1] / axLen, axis[2] / axLen];
  const ref = Math.abs(a[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const uRaw = [
    ref[1] * a[2] - ref[2] * a[1],
    ref[2] * a[0] - ref[0] * a[2],
    ref[0] * a[1] - ref[1] * a[0],
  ];
  const uLen = Math.hypot(uRaw[0], uRaw[1], uRaw[2]);
  const u0 = [uRaw[0] / uLen, uRaw[1] / uLen, uRaw[2] / uLen];
  const v0 = [
    a[1] * u0[2] - a[2] * u0[1],
    a[2] * u0[0] - a[0] * u0[2],
    a[0] * u0[1] - a[1] * u0[0],
  ];
  const cs = Math.cos(seamAngleRad);
  const sn = Math.sin(seamAngleRad);
  const u = [u0[0] * cs + v0[0] * sn, u0[1] * cs + v0[1] * sn, u0[2] * cs + v0[2] * sn];
  const v = [-u0[0] * sn + v0[0] * cs, -u0[1] * sn + v0[1] * cs, -u0[2] * sn + v0[2] * cs];

  const raw = brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'arc', start: [r, 0], center: [0, 0], direction: 'ccw' },
        { kind: 'arc', start: [-r, 0], center: [0, 0], direction: 'ccw' },
      ],
      from: -length / 2,
      height: length,
      tag,
    }),
    { id: tag },
  );
  return transformBrep(raw, {
    matrix: [
      u[0], v[0], a[0],
      u[1], v[1], a[1],
      u[2], v[2], a[2],
    ],
    offset: center,
  });
}

test('live-rules (#3740): cylinder symmetry rejects orthogonal/tilted axes and hole-vs-boss, while recognizing 45°-rotated-seam mirrored holes', () => {
  // Case A: Z-axis hole at (-20, 0, 6) vs Y-axis hole at (+20, 0, 6) on symmetric 80x60x12 plate
  const plate = makeBoxBrep(-40, 40, -30, 30, 0, 12, 'plate');
  const holeZ = makeCylinderBrep([-20, 0, 6], [0, 0, 1], 3, 20, 0, 'hz');
  const holeY = makeCylinderBrep([20, 0, 6], [0, 1, 0], 3, 70, 0, 'hy');
  let orthoBody = booleanAnalytic(plate, holeZ, 'difference', { id: 'o1' });
  orthoBody = booleanAnalytic(orthoBody, holeY, 'difference', { id: 'o2' });
  assert.equal(checkBrep(orthoBody).valid, true);

  const hzFace = orthoBody.faces.find(f => f.name?.startsWith('hz.'))?.name;
  assert.ok(hzFace, 'expected hz cylindrical face');
  const orthoRules = recognizeLiveRules(orthoBody, [hzFace]);
  assert.equal(
    orthoRules.byKind.symmetric.some(n => n.startsWith('hy.')),
    false,
    `orthogonal Y-axis hole must NOT be symmetric with Z-axis hole (got ${orthoRules.byKind.symmetric.join(', ')})`,
  );

  // Also verify a 45°-tilted hole at (+20, 0, 6) is NOT symmetric with Z-axis hole at (-20, 0, 6)
  const holeTilt = makeCylinderBrep([20, 0, 6], [0, 1, 1], 3, 40, 0, 'ht');
  let tiltBody = booleanAnalytic(plate, holeZ, 'difference', { id: 't1' });
  tiltBody = booleanAnalytic(tiltBody, holeTilt, 'difference', { id: 't2' });
  assert.equal(checkBrep(tiltBody).valid, true);
  const hzFaceTilt = tiltBody.faces.find(f => f.name?.startsWith('hz.'))?.name;
  assert.ok(hzFaceTilt);
  const tiltRules = recognizeLiveRules(tiltBody, [hzFaceTilt]);
  assert.equal(
    tiltRules.byKind.symmetric.some(n => n.startsWith('ht.')),
    false,
    `45°-tilted hole must NOT be symmetric with Z-axis hole (got ${tiltRules.byKind.symmetric.join(', ')})`,
  );

  // Case B: Internal hole (out=-1) at (-20, 0) vs external boss (out=+1) at (+20, 0)
  const bossZ = makeCylinderBrep([20, 0, 15], [0, 0, 1], 3, 10, 0, 'bz');
  let hbBody = booleanAnalytic(plate, holeZ, 'difference', { id: 'hb1' });
  hbBody = booleanAnalytic(hbBody, bossZ, 'union', { id: 'hb2' });
  assert.equal(checkBrep(hbBody).valid, true);
  // Note: body Z bbox is [0, 20], mid Z is 10; place hole and boss symmetrically in Z? Even when Z matches, out differs:
  const hbPlate = makeBoxBrep(-40, 40, -30, 30, -10, 10, 'hbp');
  const hIn = makeCylinderBrep([-20, 0, 0], [0, 0, 1], 3, 24, 0, 'hin');
  const bOut = makeCylinderBrep([20, 0, 0], [0, 0, 1], 3, 12, 0, 'bout');
  let sameZ = booleanAnalytic(hbPlate, hIn, 'difference', { id: 'sz1' });
  // Cut a large recess around +20 so boss at (+20, 0, 0) stands with identical Z midpoint (0) to hIn!
  const recess = makeBoxBrep(10, 30, -10, 10, -12, 12, 'rec');
  sameZ = booleanAnalytic(sameZ, recess, 'difference', { id: 'sz2' });
  const bossBridge = makeBoxBrep(10, 30, -10, 10, -10, -6, 'brg');
  sameZ = booleanAnalytic(sameZ, bossBridge, 'union', { id: 'sz3' });
  const bCentered = makeCylinderBrep([20, 0, 0], [0, 0, 1], 3, 16, 0, 'bcent');
  sameZ = booleanAnalytic(sameZ, bCentered, 'union', { id: 'sz4' });
  const hinFace = sameZ.faces.find(f => f.name?.startsWith('hin.'))?.name;
  assert.ok(hinFace, 'expected hin cylindrical face');
  const hbRules = recognizeLiveRules(sameZ, [hinFace]);
  assert.equal(
    hbRules.byKind.symmetric.some(n => n.startsWith('bcent.')),
    false,
    'external boss must NOT match internal hole as symmetric',
  );

  // Case C: Mirrored Z-axis holes at (-28, -20) and (+28, -20) with 45°-rotated split cylinder seam
  const hLeft = makeCylinderBrep([-28, -20, 6], [0, 0, 1], 3, 20, 0, 'hl');
  const hRightRot45 = makeCylinderBrep([28, -20, 6], [0, 0, 1], 3, 20, Math.PI / 4, 'hr');
  let seamBody = booleanAnalytic(plate, hLeft, 'difference', { id: 'sm1' });
  seamBody = booleanAnalytic(seamBody, hRightRot45, 'difference', { id: 'sm2' });
  assert.equal(checkBrep(seamBody).valid, true);

  const hlFace = seamBody.faces.find(f => f.name?.startsWith('hl.'))?.name;
  assert.ok(hlFace, 'expected hl face');
  const seamRules = recognizeLiveRules(seamBody, [hlFace]);
  assert.ok(
    seamRules.byKind.symmetric.some(n => n.startsWith('hr.')),
    `45°-rotated-seam mirrored hole hr must be recognized as symmetric (got: ${seamRules.byKind.symmetric.join(', ')})`,
  );
  const hrSymRel = seamRules.relations.find(r => r.kind === 'symmetric' && r.relatedFace.startsWith('hr.'));
  assert.equal(hrSymRel?.symmetryAxis, 'x');
});

test('live-rules (#3740): tangent-chain propagates across 3-edge corner fillets (torus/sphere/NURBS) and conical full-round blends', () => {
  // Case A: Box with 3 edges meeting at a corner filleted -> corner patch bridges all 3 cylindrical edge fillets
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 30] },
      { id: 'box', kind: 'extrude', sketch: 'sk', height: 30 },
      {
        id: 'fil',
        kind: 'fillet',
        target: 'box',
        edges: ['box.side0|box.top', 'box.side1|box.top', 'box.side0|box.side1'],
        radius: 4,
      },
    ],
  });
  const filBrep = outputOf(snap, 'fil').brep;
  assert.equal(checkBrep(filBrep, { strict: true }).valid, true);

  // Seed on box.top: tangent-chain must propagate through the edge fillets AND corner blend to reach box.side0 and box.side1
  const cornerRules = recognizeLiveRules(filBrep, ['box.top']);
  assert.ok(cornerRules.byKind.tangentChain.includes('box.side0'), 'tangent-chain must reach box.side0');
  assert.ok(cornerRules.byKind.tangentChain.includes('box.side1'), 'tangent-chain must reach box.side1');
  const filletFacesReached = cornerRules.byKind.tangentChain.filter(n => n.startsWith('fil.'));
  assert.ok(
    filletFacesReached.length >= 4,
    `expected >= 4 fillet/corner faces in tangent-chain (3 edge fillets + corner blend), got ${filletFacesReached.length}: ${filletFacesReached.join(', ')}`,
  );

  // Case B: Vertical tapered rib with conical full-round fillet -> tangent-chain propagates across conical blend between side walls
  const rib = brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'line', start: [-10, 0] },
        { kind: 'line', start: [10, 0] },
        { kind: 'line', start: [5, 20] },
        { kind: 'line', start: [-5, 20] },
      ],
      from: -20,
      height: 20,
      tag: 'taper',
    }),
    { id: 'taper' },
  );
  const fr = fullRoundFillet(rib, {
    sideFaceA: 'taper.side3',
    centerFace: 'taper.top',
    sideFaceB: 'taper.side1',
    id: 'fr_cone',
  });
  assert.equal(fr.checkReport.valid, true);
  const coneRules = recognizeLiveRules(fr.brep, ['taper.side3']);
  assert.ok(
    coneRules.byKind.tangentChain.includes('taper.side1'),
    `tangent-chain must propagate across conical full-round from taper.side3 to taper.side1 (got: ${coneRules.byKind.tangentChain.join(', ')})`,
  );

  // Case C: Cylinder top-rim fillet (toroidal fillet face) -> tangent-chain bridges top cap to cylinder side wall
  const cylSnap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'skC', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 15 },
      { id: 'cyl', kind: 'extrude', sketch: 'skC', height: 24 },
      { id: 'rim', kind: 'fillet', target: 'cyl', edges: ['cyl.side0#1|cyl.top', 'cyl.side0#2|cyl.top'], radius: 3 },
    ],
  });
  const cylBrep = outputOf(cylSnap, 'rim').brep;
  assert.equal(checkBrep(cylBrep, { strict: true }).valid, true);
  const torusRules = recognizeLiveRules(cylBrep, ['cyl.top']);
  assert.ok(
    torusRules.byKind.tangentChain.some(n => n.startsWith('cyl.side')),
    `tangent-chain must propagate across toroidal rim fillet from cyl.top to cyl.side (got: ${torusRules.byKind.tangentChain.join(', ')})`,
  );
});

test('live-rules (#3740): parallel-offset excludes opposing U-channel slot walls across air gap while detecting true solid wall thickness', () => {
  // U-channel: X in [-20, 20], Y in [-20, 20], Z in [0, 20], central slot X in [-5, 5], Z in [6, 20]
  // Solid left leg spans X in [-20, -5] (thickness = 15 mm); air slot spans X in [-5, 5] (10 mm gap)
  const block = makeBoxBrep(-20, 20, -20, 20, 0, 20, 'blk');
  const slot = makeBoxBrep(-5, 5, -25, 25, 6, 25, 'slot');
  const uChannel = booleanAnalytic(block, slot, 'difference', { id: 'uch' });
  assert.equal(checkBrep(uChannel, { strict: true }).valid, true);

  // Left inner slot wall is slot.side3 (at x = -5, outward normal +X pointing into air slot)
  // Right inner slot wall is slot.side1 (at x = +5, outward normal -X pointing into air slot)
  // Left outer wall is blk.side3 (at x = -20, outward normal -X pointing away from solid)
  const leftInner = 'slot.side3';
  const rightInner = 'slot.side1';
  const leftOuter = 'blk.side3';

  const rules = recognizeLiveRules(uChannel, [leftInner]);

  // Must NOT classify rightInner across the open air gap as parallel-offset!
  assert.equal(
    rules.byKind.parallelOffset.includes(rightInner),
    false,
    `opposing air-gap slot wall ${rightInner} must NOT be parallel-offset of ${leftInner}`,
  );

  // Must classify true solid outer wall leftOuter with thickness = 15 mm!
  const wallRel = rules.relations.find(r => r.kind === 'parallel-offset' && r.relatedFace === leftOuter);
  assert.ok(wallRel, `expected true solid wall ${leftOuter} in parallel-offset (got: ${rules.byKind.parallelOffset.join(', ')})`);
  assert.ok(Math.abs(wallRel.thicknessMM - 15) < 1e-4, `expected wall thickness 15 mm, got ${wallRel.thicknessMM}`);

  // Right inner wall MUST still be detected as symmetric across X = 0
  assert.ok(rules.byKind.symmetric.includes(rightInner), `opposing slot wall ${rightInner} should still be symmetric`);
});
