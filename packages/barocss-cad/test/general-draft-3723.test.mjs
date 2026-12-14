import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  BrepError,
  checkBrep,
  curveDomain,
  draftFromPartingLine,
  evaluateCurve,
  extrudeProfileWithHoles,
  transformBrep,
} from '../dist/index.js';

function makeBox(id, w, d, h) {
  const hw = w / 2;
  const hd = d / 2;
  return extrudeProfileWithHoles({
    id,
    height: h,
    outer: [
      { kind: 'line', start: [-hw, -hd] },
      { kind: 'line', start: [hw, -hd] },
      { kind: 'line', start: [hw, hd] },
      { kind: 'line', start: [-hw, hd] },
    ],
  });
}

function makePlateWithHoles(id, w, d, h, holes) {
  const hw = w / 2;
  const hd = d / 2;
  return extrudeProfileWithHoles({
    id,
    height: h,
    outer: [
      { kind: 'line', start: [-hw, -hd] },
      { kind: 'line', start: [hw, -hd] },
      { kind: 'line', start: [hw, hd] },
      { kind: 'line', start: [-hw, hd] },
    ],
    holes,
  });
}

function makeRoundedBox(id, w, d, h, r) {
  const hw = w / 2;
  const hd = d / 2;
  return extrudeProfileWithHoles({
    id,
    height: h,
    outer: [
      { kind: 'line', start: [-hw + r, -hd] },
      { kind: 'arc', start: [hw - r, -hd], center: [hw - r, -hd + r], direction: 'ccw' },
      { kind: 'line', start: [hw, -hd + r] },
      { kind: 'arc', start: [hw, hd - r], center: [hw - r, hd - r], direction: 'ccw' },
      { kind: 'line', start: [hw - r, hd] },
      { kind: 'arc', start: [-hw + r, hd], center: [-hw + r, hd - r], direction: 'ccw' },
      { kind: 'line', start: [-hw, hd - r] },
      { kind: 'arc', start: [-hw, -hd + r], center: [-hw + r, -hd + r], direction: 'ccw' },
    ],
  });
}

function classifyFacesByAxis(brep, axis = [0, 0, 1]) {
  const loopById = new Map(brep.loops.map(l => [l.id, l]));
  const coById = new Map(brep.coedges.map(c => [c.id, c]));
  const edgeById = new Map(brep.edges.map(e => [e.id, e]));
  const vertById = new Map(brep.vertices.map(v => [v.id, v]));
  const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

  let sMin = Infinity;
  let sMax = -Infinity;
  for (const v of brep.vertices) {
    const s = dot3(v.point, axis);
    if (s < sMin) sMin = s;
    if (s > sMax) sMax = s;
  }

  let botCap = null;
  let topCap = null;
  const sides = [];
  for (const f of brep.faces) {
    const ss = [];
    for (const lid of f.loops) {
      for (const cid of loopById.get(lid).coedges) {
        const ed = edgeById.get(coById.get(cid).edge);
        ss.push(dot3(vertById.get(ed.vertices[0]).point, axis), dot3(vertById.get(ed.vertices[1]).point, axis));
      }
    }
    const fMin = Math.min(...ss);
    const fMax = Math.max(...ss);
    const fname = f.name ?? f.id;
    if (Math.abs(fMin - sMin) < 1e-4 && Math.abs(fMax - sMin) < 1e-4) {
      botCap = f;
    } else if (Math.abs(fMin - sMax) < 1e-4 && Math.abs(fMax - sMax) < 1e-4) {
      topCap = f;
    } else {
      sides.push({ face: f, name: fname });
    }
  }
  return { botCap, topCap, sides, sMin, sMax };
}

function assertAllLinearEdgesMonotonicAndNonZero(brep) {
  for (const e of brep.edges) {
    const pts = e.curve.controlPoints;
    const p0 = pts[0];
    const pN = pts[pts.length - 1];
    const chord = [pN[0] - p0[0], pN[1] - p0[1], pN[2] - p0[2]];
    const chordLen = Math.hypot(chord[0], chord[1], chord[2]);
    if (e.vertices[0] !== e.vertices[1]) {
      assert.ok(chordLen > 1e-4, `edge ${e.id} has degenerate zero/tiny length ${chordLen}`);
    }
    if (e.curve.degree === 1 && pts.length > 2 && chordLen > 1e-6) {
      const dir = [chord[0] / chordLen, chord[1] / chordLen, chord[2] / chordLen];
      let prevProj = 0;
      for (let k = 1; k < pts.length; k++) {
        const rel = [pts[k][0] - p0[0], pts[k][1] - p0[1], pts[k][2] - p0[2]];
        const proj = rel[0] * dir[0] + rel[1] * dir[1] + rel[2] * dir[2];
        assert.ok(
          proj > prevProj + 1e-6,
          `edge ${e.id} folded back at cp[${k}]: proj=${proj.toFixed(6)} <= prev=${prevProj.toFixed(6)}`,
        );
        prevProj = proj;
      }
    }
  }
}

test('1. #3723 10x10x20 mm @ 10 deg parting draft reparameterizes interior samples monotonically (exact frustum volume, zero fold-back)', () => {
  const box = makeBox('b10', 10, 10, 20);
  const { sides } = classifyFacesByAxis(box);
  const sideNames = sides.map(s => s.name);

  const res = draftFromPartingLine(box, {
    faces: sideNames,
    pullDirection: [0, 0, 1],
    angleDeg: 10,
    partingCoordinate: 10,
    mode: 'one-sided',
    side: 'upper',
    samplesPerSegment: 8,
  });
  assert.equal(res.check.valid, true, `strict check failed: ${res.check.issues.join('; ')}`);
  assertAllLinearEdgesMonotonicAndNonZero(res.brep);

  // Exact volume: lower 10x10x10 = 1000 + upper frustum (h=10, a=10, b=10 - 2*10*tan(10deg))
  const a = 10;
  const b = 10 - 2 * 10 * Math.tan((10 * Math.PI) / 180);
  const expectedVol = 1000 + (10 / 3) * (a * a + a * b + b * b);
  const relErr = Math.abs(res.volumeAfterMM3 - expectedVol) / expectedVol;
  assert.ok(relErr < 1e-4, `volume=${res.volumeAfterMM3.toFixed(4)} vs exact=${expectedVol.toFixed(4)} (relErr=${relErr})`);

  // Excessive draft angle (35 deg -> shift 7.0 mm > half-width 5.0 mm) must refuse cleanly instead of inverting!
  assert.throws(
    () => draftFromPartingLine(box, {
      faces: sideNames,
      pullDirection: [0, 0, 1],
      angleDeg: 35,
      partingCoordinate: 10,
      mode: 'one-sided',
      side: 'upper',
    }),
    err => err instanceof BrepError && err.code === 'GEOMETRY',
  );
});

test('2. #3723 mode=step partial selection (1/4, 2/4 adjacent, 2/4 opposite, 3/4, and outward stepOffset < 0) passes strict checkBrep with zero degenerate edges/faces', () => {
  const box = makeBox('step_box', 40, 30, 20);
  const { sides } = classifyFacesByAxis(box);
  const sideNames = sides.map(s => s.name);

  const selections = [
    { label: '1/4 wall inward', faces: [sideNames[0]], stepOffsetMM: 1.5 },
    { label: '2/4 adjacent inward', faces: [sideNames[0], sideNames[1]], stepOffsetMM: 1.5 },
    { label: '2/4 opposite inward', faces: [sideNames[0], sideNames[2]], stepOffsetMM: 1.5 },
    { label: '3/4 walls inward', faces: [sideNames[0], sideNames[1], sideNames[2]], stepOffsetMM: 1.5 },
    { label: '1/4 wall outward', faces: [sideNames[0]], stepOffsetMM: -1.5 },
    { label: '2/4 adjacent outward', faces: [sideNames[0], sideNames[1]], stepOffsetMM: -1.5 },
  ];

  for (const cfg of selections) {
    const res = draftFromPartingLine(box, {
      faces: cfg.faces,
      pullDirection: [0, 0, 1],
      angleDeg: 5,
      partingCoordinate: 10,
      mode: 'step',
      stepOffsetMM: cfg.stepOffsetMM,
      tangentPropagation: false,
    });
    assert.equal(res.check.valid, true, `${cfg.label} failed strict checkBrep: ${res.check.issues.join('; ')}`);
    assert.equal(res.stepFaceNames.length, cfg.faces.length, `${cfg.label}: expected ${cfg.faces.length} step faces, got ${res.stepFaceNames.length}`);
    assertAllLinearEdgesMonotonicAndNonZero(res.brep);

    // Every edge must have strictly positive arc length
    for (const e of res.brep.edges) {
      const [t0, t1] = curveDomain(e.curve);
      const p0 = evaluateCurve(e.curve, t0);
      const p1 = evaluateCurve(e.curve, t1);
      const pm = evaluateCurve(e.curve, 0.5 * (t0 + t1));
      const lenApprox = Math.hypot(pm[0] - p0[0], pm[1] - p0[1], pm[2] - p0[2]) + Math.hypot(p1[0] - pm[0], p1[1] - pm[1], p1[2] - pm[2]);
      assert.ok(lenApprox > 1e-4, `${cfg.label}: degenerate edge ${e.id} length=${lenApprox}`);
    }
  }

  // Exact analytical volume check for 1/4 wall stepped inward on 40x30x20 box
  // Note: sides[0] has length 40 (along X) or 30 (along Y); check exact slab volume from wall span!
  const res1 = draftFromPartingLine(box, {
    faces: [sideNames[0]],
    pullDirection: [0, 0, 1],
    angleDeg: 5,
    partingCoordinate: 10,
    mode: 'step',
    stepOffsetMM: 1.5,
    tangentPropagation: false,
  });
  const tan5 = Math.tan((5 * Math.PI) / 180);
  // Wall normal depth lost on upper half (h=10): average shift = 1.5 + 0.5 * 10 * tan(5 deg)
  const avgShift = 1.5 + 0.5 * 10 * tan5;
  // Determine whether sideNames[0] is a 40 mm or 30 mm wall from original box volume diff
  const expectedVol40 = 40 * 30 * 20 - 40 * avgShift * 10;
  const expectedVol30 = 40 * 30 * 20 - 30 * avgShift * 10;
  const errBest = Math.min(Math.abs(res1.volumeAfterMM3 - expectedVol40), Math.abs(res1.volumeAfterMM3 - expectedVol30));
  assert.ok(errBest < 0.05, `1/4 step volume=${res1.volumeAfterMM3.toFixed(4)} vs exact (${expectedVol40.toFixed(4)} or ${expectedVol30.toFixed(4)})`);
});

test('3. #3723 curved rounded-box parting draft, curvature over-offset refusal, and SO(3) tilted frame invariance', () => {
  // 3a. Rounded box with 10 deg parting draft (shift 1.763 mm < fillet radius 5 mm)
  const rounded = makeRoundedBox('rbox', 30, 24, 20, 5);
  const { sides } = classifyFacesByAxis(rounded);
  const resR = draftFromPartingLine(rounded, {
    faces: [sides[0].name],
    pullDirection: [0, 0, 1],
    angleDeg: 10,
    partingCoordinate: 10,
    mode: 'one-sided',
    side: 'upper',
    tangentPropagation: true,
  });
  assert.equal(resR.check.valid, true, `rounded box 10 deg failed: ${resR.check.issues.join('; ')}`);
  assert.ok(resR.volumeAfterMM3 < resR.volumeBeforeMM3);

  // 3b. Curved wall where shift > fillet radius (r=3, shift=10*tan(25deg)=4.66mm) must refuse cleanly!
  const tightRounded = makeRoundedBox('tight_rbox', 30, 24, 20, 3);
  const tightSides = classifyFacesByAxis(tightRounded).sides;
  assert.throws(
    () => draftFromPartingLine(tightRounded, {
      faces: [tightSides[0].name],
      pullDirection: [0, 0, 1],
      angleDeg: 25,
      partingCoordinate: 10,
      mode: 'one-sided',
      side: 'upper',
      tangentPropagation: true,
    }),
    err => err instanceof BrepError && err.code === 'GEOMETRY',
  );

  // 3c. SO(3) invariance: rotate & translate 10x10x20 box into oblique 3D frame
  const th = 0.65;
  const c = Math.cos(th);
  const s = Math.sin(th);
  // Rotate around X by 0.65 rad, then translate by [17, -23, 31]
  const rotMat = [1, 0, 0, 0, c, -s, 0, s, c];
  const pullRot = [0, -s, c];
  const offset = [17, -23, 31];
  const box = makeBox('so3_box', 10, 10, 20);
  const tilted = transformBrep(box, { matrix: rotMat, offset });
  const { sides: tiltedSides, sMin, sMax } = classifyFacesByAxis(tilted, pullRot);
  const midS = 0.5 * (sMin + sMax);
  const resTilted = draftFromPartingLine(tilted, {
    faces: tiltedSides.map(x => x.name),
    pullDirection: pullRot,
    angleDeg: 10,
    partingCoordinate: midS,
    mode: 'one-sided',
    side: 'upper',
  });
  assert.equal(resTilted.check.valid, true, `tilted SO(3) draft failed: ${resTilted.check.issues.join('; ')}`);
  const a = 10;
  const b = 10 - 2 * 10 * Math.tan((10 * Math.PI) / 180);
  const expectedVol = 1000 + (10 / 3) * (a * a + a * b + b * b);
  assert.ok(Math.abs(resTilted.volumeAfterMM3 - expectedVol) / expectedVol < 1e-4, `tilted vol=${resTilted.volumeAfterMM3} vs ${expectedVol}`);
});

test('4. #3723 preserves through-hole inner loops & exact hole volume across one-sided, two-sided, and step modes; refuses intrusion & blind pockets', () => {
  const plate = makePlateWithHoles('plate_holes', 40, 30, 20, [
    // Circular bore r=4 at (-8, 0)
    [{ kind: 'arc', start: [-4, 0], center: [-8, 0], direction: 'ccw' }],
    // Rectangular slot 6x8 centered at (+8, 0)
    [
      { kind: 'line', start: [5, -4] },
      { kind: 'line', start: [11, -4] },
      { kind: 'line', start: [11, 4] },
      { kind: 'line', start: [5, 4] },
    ],
  ]);
  assert.equal(checkBrep(plate, { strict: true }).valid, true);

  // Outer perimeter faces = faces connected to botCap's outer loop
  const loopById = new Map(plate.loops.map(l => [l.id, l]));
  const coById = new Map(plate.coedges.map(c => [c.id, c]));
  const { botCap } = classifyFacesByAxis(plate);
  const outerLoopId = botCap.loops.find(lid => loopById.get(lid).kind === 'outer');
  const outerEdges = new Set(loopById.get(outerLoopId).coedges.map(cid => coById.get(cid).edge));
  const outerWallNames = [];
  for (const f of plate.faces) {
    if (f.id === botCap.id) continue;
    const touchesOuter = f.loops.some(lid => loopById.get(lid).coedges.some(cid => outerEdges.has(coById.get(cid).edge)));
    if (touchesOuter) outerWallNames.push(f.name ?? f.id);
  }
  assert.equal(outerWallNames.length, 4);

  const holeVol = (Math.PI * 16 + 6 * 8) * 20;
  const tan8 = Math.tan((8 * Math.PI) / 180);
  const a1 = 40;
  const b1 = 30;
  const a2 = a1 - 2 * 10 * tan8;
  const b2 = b1 - 2 * 10 * tan8;
  // Exact frustum volume for rectangular prism (w, d) -> (w - 2s, d - 2s) over height h=10:
  // Integral_0^10 (a1 - 2t*tan8)(b1 - 2t*tan8) dt = (h/6)*(a1*b1 + a2*b2 + (a1+a2)*(b1+b2))
  const upperFrustum = (10 / 6) * (a1 * b1 + a2 * b2 + (a1 + a2) * (b1 + b2));
  const expectedOneSidedVol = 40 * 30 * 10 + upperFrustum - holeVol;

  // 4a. One-sided parting draft preserves BOTH through-holes
  const resOne = draftFromPartingLine(plate, {
    faces: outerWallNames,
    pullDirection: [0, 0, 1],
    angleDeg: 8,
    partingCoordinate: 10,
    mode: 'one-sided',
    side: 'upper',
  });
  assert.equal(resOne.check.valid, true, `one-sided holed plate failed: ${resOne.check.issues.join('; ')}`);
  const resOneCaps = classifyFacesByAxis(resOne.brep);
  const resOneLoopById = new Map(resOne.brep.loops.map(l => [l.id, l]));
  assert.equal(resOneCaps.botCap.loops.filter(lid => resOneLoopById.get(lid).kind === 'inner').length, 2, 'botCap must keep 2 inner loops');
  assert.equal(resOneCaps.topCap.loops.filter(lid => resOneLoopById.get(lid).kind === 'inner').length, 2, 'topCap must keep 2 inner loops');
  assert.ok(
    Math.abs(resOne.volumeAfterMM3 - expectedOneSidedVol) / expectedOneSidedVol < 1e-3,
    `holed one-sided vol=${resOne.volumeAfterMM3.toFixed(2)} vs exact=${expectedOneSidedVol.toFixed(2)}`,
  );

  // 4b. Two-sided parting draft preserves BOTH through-holes
  const resTwo = draftFromPartingLine(plate, {
    faces: outerWallNames,
    pullDirection: [0, 0, 1],
    angleDeg: 6,
    angle2Deg: 6,
    partingCoordinate: 10,
    mode: 'two-sided',
  });
  assert.equal(resTwo.check.valid, true, `two-sided holed plate failed: ${resTwo.check.issues.join('; ')}`);
  const resTwoCaps = classifyFacesByAxis(resTwo.brep);
  const resTwoLoopById = new Map(resTwo.brep.loops.map(l => [l.id, l]));
  assert.equal(resTwoCaps.botCap.loops.filter(lid => resTwoLoopById.get(lid).kind === 'inner').length, 2);
  assert.equal(resTwoCaps.topCap.loops.filter(lid => resTwoLoopById.get(lid).kind === 'inner').length, 2);

  // 4c. Partial step draft on holed plate preserves BOTH through-holes
  const resStep = draftFromPartingLine(plate, {
    faces: [outerWallNames[0], outerWallNames[1]],
    pullDirection: [0, 0, 1],
    angleDeg: 5,
    partingCoordinate: 10,
    mode: 'step',
    stepOffsetMM: 1.0,
    tangentPropagation: false,
  });
  assert.equal(resStep.check.valid, true, `step holed plate failed: ${resStep.check.issues.join('; ')}`);
  const resStepCaps = classifyFacesByAxis(resStep.brep);
  const resStepLoopById = new Map(resStep.brep.loops.map(l => [l.id, l]));
  assert.equal(resStepCaps.botCap.loops.filter(lid => resStepLoopById.get(lid).kind === 'inner').length, 2);
  assert.equal(resStepCaps.topCap.loops.filter(lid => resStepLoopById.get(lid).kind === 'inner').length, 2);

  // 4d. Outer wall intruding on through-hole must refuse explicitly!
  const thinWallPlate = makePlateWithHoles('thin_wall', 20, 20, 20, [
    [{ kind: 'arc', start: [8, 0], center: [0, 0], direction: 'ccw' }],
  ]);
  const thinLoopById = new Map(thinWallPlate.loops.map(l => [l.id, l]));
  const thinCoById = new Map(thinWallPlate.coedges.map(c => [c.id, c]));
  const thinBot = classifyFacesByAxis(thinWallPlate).botCap;
  const thinOuterEdges = new Set(thinLoopById.get(thinBot.loops.find(lid => thinLoopById.get(lid).kind === 'outer')).coedges.map(cid => thinCoById.get(cid).edge));
  const thinOuterWalls = thinWallPlate.faces
    .filter(f => f.id !== thinBot.id && f.loops.some(lid => thinLoopById.get(lid).coedges.some(cid => thinOuterEdges.has(thinCoById.get(cid).edge))))
    .map(f => f.name ?? f.id);
  assert.throws(
    () => draftFromPartingLine(thinWallPlate, {
      faces: thinOuterWalls,
      pullDirection: [0, 0, 1],
      angleDeg: 15, // shift = 10 * tan(15deg) = 2.68 mm > 2 mm wall thickness!
      partingCoordinate: 10,
      mode: 'one-sided',
      side: 'upper',
    }),
    err => err instanceof BrepError && err.code === 'GEOMETRY',
  );

  // 4e. Blind pocket (unmatched top-only inner loop) must refuse explicitly rather than silently sealing it!
  const outerBlk = makeBox('blind_outer', 40, 30, 20);
  const pocketTool = transformBrep(makeBox('blind_cut', 10, 10, 10), { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, 12] });
  const blindPocketSolid = booleanAnalytic(outerBlk, pocketTool, 'difference', { id: 'blind_solid' });
  const blindBot = classifyFacesByAxis(blindPocketSolid).botCap;
  const blindLoopById = new Map(blindPocketSolid.loops.map(l => [l.id, l]));
  const blindCoById = new Map(blindPocketSolid.coedges.map(c => [c.id, c]));
  const blindOuterEdges = new Set(blindLoopById.get(blindBot.loops.find(lid => blindLoopById.get(lid).kind === 'outer')).coedges.map(cid => blindCoById.get(cid).edge));
  const blindOuterWalls = blindPocketSolid.faces
    .filter(f => f.id !== blindBot.id && f.loops.some(lid => blindLoopById.get(lid).coedges.some(cid => blindOuterEdges.has(blindCoById.get(cid).edge))))
    .map(f => f.name ?? f.id);
  assert.throws(
    () => draftFromPartingLine(blindPocketSolid, {
      faces: blindOuterWalls,
      pullDirection: [0, 0, 1],
      angleDeg: 5,
      partingCoordinate: 10,
      mode: 'one-sided',
      side: 'upper',
    }),
    err => err instanceof BrepError && err.code === 'GEOMETRY',
  );
});

test('5. #3723 adversarial stress: non-planar 3D parting at steep 10 deg, non-planar partial step, lower-side draft, L-shape reflex step, and non-planar holed plate', () => {
  // 5a. Non-planar 3D parting curve at steep 10 deg on 10x10x20 box (both upper and lower sides)
  const box10 = makeBox('np10', 10, 10, 20);
  const { sides: sides10 } = classifyFacesByAxis(box10);
  const sideNames10 = sides10.map(s => s.name);
  const npCurve = [];
  for (let i = 0; i <= 32; i++) {
    const t = i / 32;
    const per = t * 4;
    let x = 0;
    let y = 0;
    if (per < 1) { x = -5 + per * 10; y = -5; }
    else if (per < 2) { x = 5; y = -5 + (per - 1) * 10; }
    else if (per < 3) { x = 5 - (per - 2) * 10; y = 5; }
    else { x = -5; y = 5 - (per - 3) * 10; }
    npCurve.push([x, y, 10 + 1.5 * Math.sin(2 * Math.PI * t)]);
  }
  for (const side of ['upper', 'lower']) {
    const res = draftFromPartingLine(box10, {
      faces: sideNames10,
      pullDirection: [0, 0, 1],
      angleDeg: 10,
      partingCurve: npCurve,
      mode: 'one-sided',
      side,
    });
    assert.equal(res.check.valid, true, `non-planar 10 deg (${side}) failed: ${res.check.issues.join('; ')}`);
    assert.ok(res.volumeAfterMM3 < res.volumeBeforeMM3);
  }

  // 5b. Non-planar 3D parting with partial step selection (1/4 and 2/4 adjacent walls)
  const box40 = makeBox('np40', 40, 30, 20);
  const sideNames40 = classifyFacesByAxis(box40).sides.map(s => s.name);
  const np40 = [];
  for (let i = 0; i <= 40; i++) {
    const t = i / 40;
    const per = t * 4;
    let x = 0;
    let y = 0;
    if (per < 1) { x = -20 + per * 40; y = -15; }
    else if (per < 2) { x = 20; y = -15 + (per - 1) * 30; }
    else if (per < 3) { x = 20 - (per - 2) * 40; y = 15; }
    else { x = -20; y = 15 - (per - 3) * 30; }
    np40.push([x, y, 10 + 2 * Math.sin(2 * Math.PI * t)]);
  }
  const resNpStep = draftFromPartingLine(box40, {
    faces: [sideNames40[0], sideNames40[1]],
    pullDirection: [0, 0, 1],
    angleDeg: 6,
    partingCurve: np40,
    mode: 'step',
    stepOffsetMM: 1.2,
    tangentPropagation: false,
  });
  assert.equal(resNpStep.check.valid, true, `non-planar partial step failed: ${resNpStep.check.issues.join('; ')}`);
  assert.equal(resNpStep.stepFaceNames.length, 2);

  // 5c. L-shaped concave solid (mixed convex + reflex 270 deg corner) with partial step draft
  const lSolid = extrudeProfileWithHoles({
    id: 'l_solid',
    height: 20,
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [30, 0] },
      { kind: 'line', start: [30, 12] },
      { kind: 'line', start: [12, 12] },
      { kind: 'line', start: [12, 30] },
      { kind: 'line', start: [0, 30] },
    ],
  });
  const lSides = classifyFacesByAxis(lSolid).sides.map(s => s.name);
  assert.equal(lSides.length, 6);
  // Select the 2 inner reflex-corner walls (edges 2 and 3) so adjacent unselected walls see mixed convex/reflex step transitions!
  const resLStep = draftFromPartingLine(lSolid, {
    faces: [lSides[2], lSides[3]],
    pullDirection: [0, 0, 1],
    angleDeg: 5,
    partingCoordinate: 10,
    mode: 'step',
    stepOffsetMM: 1.0,
    tangentPropagation: false,
  });
  assert.equal(resLStep.check.valid, true, `L-shape reflex partial step failed: ${resLStep.check.issues.join('; ')}`);
  assert.equal(resLStep.stepFaceNames.length, 2);
  assertAllLinearEdgesMonotonicAndNonZero(resLStep.brep);

  // 5d. Holed plate with non-planar 3D parting curve preserves through-hole cleanly
  const plate = makePlateWithHoles('np_holed_plate', 40, 30, 20, [
    [{ kind: 'arc', start: [4, 0], center: [0, 0], direction: 'ccw' }],
  ]);
  const loopById = new Map(plate.loops.map(l => [l.id, l]));
  const coById = new Map(plate.coedges.map(c => [c.id, c]));
  const botCap = classifyFacesByAxis(plate).botCap;
  const outerEdges = new Set(loopById.get(botCap.loops.find(lid => loopById.get(lid).kind === 'outer')).coedges.map(cid => coById.get(cid).edge));
  const outerWalls = plate.faces
    .filter(f => f.id !== botCap.id && f.loops.some(lid => loopById.get(lid).coedges.some(cid => outerEdges.has(coById.get(cid).edge))))
    .map(f => f.name ?? f.id);
  const resNpHole = draftFromPartingLine(plate, {
    faces: outerWalls,
    pullDirection: [0, 0, 1],
    angleDeg: 7,
    partingCurve: np40,
    mode: 'one-sided',
    side: 'upper',
  });
  assert.equal(resNpHole.check.valid, true, `non-planar holed plate failed: ${resNpHole.check.issues.join('; ')}`);
  const npLoopById = new Map(resNpHole.brep.loops.map(l => [l.id, l]));
  const npCaps = classifyFacesByAxis(resNpHole.brep);
  assert.equal(npCaps.botCap.loops.filter(lid => npLoopById.get(lid).kind === 'inner').length, 1);
  assert.equal(npCaps.topCap.loops.filter(lid => npLoopById.get(lid).kind === 'inner').length, 1);
});
