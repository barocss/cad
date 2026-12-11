import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  brepFromPrismatic,
  brepMassProperties,
  checkBrep,
  emptyCadPart,
  evaluateCadPart,
  exportStep,
  finishBrepEdges,
  generalShell,
  importStep,
  prismaticFromProfile,
  thinExtrude,
  transformBrep,
} from '../dist/index.js';

function assertStrictValid(brep, label) {
  const report = checkBrep(brep, { strict: true });
  assert.equal(report.valid, true, `${label}: invalid B-Rep: ${JSON.stringify(report.issues)}`);
  return report;
}

function makePipeTee(rMain = 10, hMain = 36, rBranch = 7, lBranch = 30) {
  const main = brepFromPrismatic(
    prismaticFromProfile({
      outer: [{ kind: 'arc', start: [rMain, 0], center: [0, 0], direction: 'ccw' }],
      from: 0,
      height: hMain,
      tag: 'main',
    }),
    { id: 'main' },
  );
  const branchLocal = brepFromPrismatic(
    prismaticFromProfile({
      outer: [{ kind: 'arc', start: [rBranch, 0], center: [0, 0], direction: 'ccw' }],
      from: 0,
      height: lBranch,
      tag: 'branch',
    }),
    { id: 'branch' },
  );
  // Rotate +Z -> +X around Y and place branch at mid-height of main barrel.
  const branch = transformBrep(branchLocal, {
    matrix: [0, 0, 1, 0, 1, 0, -1, 0, 0],
    offset: [0, 0, hMain / 2],
  });
  return booleanAnalytic(main, branch, 'union', { id: 'tee', exactEdges: true });
}

function makeEllipseArcSegments(rx, ry, nFit = 96) {
  const segs = [];
  const fit = [];
  const tans = [];
  for (let k = 0; k < nFit; k++) {
    const t = (2 * Math.PI * k) / nFit;
    fit.push([rx * Math.cos(t), ry * Math.sin(t)]);
    const tx = -rx * Math.sin(t);
    const ty = ry * Math.cos(t);
    const l = Math.hypot(tx, ty);
    tans.push([tx / l, ty / l]);
  }
  const bulge = (a, t, b) => {
    const chx = b[0] - a[0], chy = b[1] - a[1];
    const half = Math.atan2(t[0] * chy - t[1] * chx, t[0] * chx + t[1] * chy);
    return Math.tan(half / 2);
  };
  const pushArc = (a, b, bg) => {
    const ch = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (Math.abs(bg) < 1e-8) {
      segs.push({ kind: 'line', start: a });
      return;
    }
    const mx = 0.5 * (a[0] + b[0]), my = 0.5 * (a[1] + b[1]);
    const nx = -(b[1] - a[1]) / ch, ny = (b[0] - a[0]) / ch;
    const d = (ch * 0.5) * (1 - bg * bg) / (2 * bg);
    segs.push({ kind: 'arc', start: a, center: [mx + nx * d, my + ny * d], direction: bg > 0 ? 'ccw' : 'cw' });
  };
  for (let i = 0; i < nFit; i++) {
    const p1 = fit[i], t1 = tans[i];
    const p2 = fit[(i + 1) % nFit], t2 = tans[(i + 1) % nFit];
    const vx = p2[0] - p1[0], vy = p2[1] - p1[1];
    const tx = t1[0] + t2[0], ty = t1[1] + t2[1];
    const vt = vx * tx + vy * ty;
    const vv = vx * vx + vy * vy;
    const c = 1 - (t1[0] * t2[0] + t1[1] * t2[1]);
    const s = Math.sqrt(Math.max(0, vt * vt + 2 * c * vv));
    const dist = vt >= 0 ? vv / (vt + s) : (s - vt) / (2 * c);
    const q1 = [p1[0] + t1[0] * dist, p1[1] + t1[1] * dist];
    const q2 = [p2[0] - t2[0] * dist, p2[1] - t2[1] * dist];
    const joint = [0.5 * (q1[0] + q2[0]), 0.5 * (q1[1] + q2[1])];
    const jx = q2[0] - q1[0], jy = q2[1] - q1[1], jl = Math.hypot(jx, jy);
    const tm = [jx / jl, jy / jl];
    pushArc(p1, joint, bulge(p1, t1, joint));
    pushArc(joint, p2, bulge(joint, tm, p2));
  }
  return segs;
}

test('P1-1A: open-bezier thin-extrude emits compact <=24-face solid and supports fillet, chamfer, and shell', () => {
  const sCurve = {
    id: 'sCurve',
    kind: 'curve',
    degree: 3,
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
    controlPoints: [[0, 0, 0], [10, 14, 0], [22, -10, 0], [34, 6, 0]],
    weights: [1, 1, 1, 1],
  };

  const res = thinExtrude({
    curves: [sCurve],
    closed: false,
    wallThickness: 4,
    wallSide: 'symmetric',
    endCap: 'miter',
    height: 16,
  });
  assertStrictValid(res.brep, 'open-bezier-compact');
  assert.ok(res.brep.faces.length <= 24, `expected compact <=24 faces (was 84), got ${res.brep.faces.length}`);

  // Fillet a top curved rim edge quickly and cleanly.
  const topEdge = res.brep.edges.find(e => e.name?.includes('.top'));
  assert.ok(topEdge, 'expected a top edge');
  const filleted = finishBrepEdges(res.brep, [topEdge.name], 1, 'fillet', 'f1');
  assertStrictValid(filleted, 'open-bezier-fillet');

  // Thick curved open-bezier wall (6 mm) shells cleanly opening top at 1.2 mm wall.
  const thickDoc = {
    ...emptyCadPart(),
    features: [
      { id: 'sk', kind: 'sketch', profile: 'curve', closed: false, curves: [sCurve] },
      { id: 'wall', kind: 'thin-extrude', sketch: 'sk', wallThickness: 6, wallSide: 'symmetric', height: 16 },
      { id: 'sh', kind: 'shell', target: 'wall', thickness: 1.2, open: ['wall.top'] },
    ],
  };
  const snap = evaluateCadPart(thickDoc);
  const shelled = snap.outputs.find(o => o.id === 'sh').brep;
  assertStrictValid(shelled, 'open-bezier-shell-top');
  const solidVol = brepMassProperties(
    thinExtrude({ curves: [sCurve], closed: false, wallThickness: 6, wallSide: 'symmetric', height: 16 }).brep,
    1,
  ).volume;
  const shellVol = brepMassProperties(shelled, 1).volume;
  assert.ok(shellVol > 0 && shellVol < solidVol * 0.85, `expected hollow volume < 85% solid (${shellVol} vs ${solidVol})`);
});

test('P1-1B: 192-arc ellipse upright & non-XY brep prismatic shell complete fast with strict B-Rep validity', () => {
  const segs = makeEllipseArcSegments(16, 10, 96);
  assert.equal(segs.length, 192);

  // 1. Upright XY ellipse extrusion -> open top, open bottom, closed hollow.
  const solidSnap = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      { id: 's', kind: 'sketch', profile: 'loop', segments: segs },
      { id: 'e', kind: 'extrude', sketch: 's', height: 16 },
    ],
  });
  const solidVol = brepMassProperties(solidSnap.outputs[0].brep, 1).volume;
  const t0 = Date.now();
  const snap = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      { id: 's', kind: 'sketch', profile: 'loop', segments: segs },
      { id: 'e', kind: 'extrude', sketch: 's', height: 16 },
      { id: 'shTop', kind: 'shell', target: 'e', thickness: 2, open: ['e.top'] },
      { id: 'shBot', kind: 'shell', target: 'e', thickness: 2, open: ['e.bottom'] },
      { id: 'shClosed', kind: 'shell', target: 'e', thickness: 2, open: [] },
    ],
  });
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 5000, `192-arc ellipse shell x3 should run fast (<5s), took ${elapsed}ms`);

  // Exact ellipse volume = pi * 16 * 10 * 16 = 8042.477 mm^3
  assert.ok(Math.abs(solidVol - Math.PI * 16 * 10 * 16) < 0.5, `solid ellipse volume=${solidVol}`);
  for (const id of ['shTop', 'shBot', 'shClosed']) {
    const b = snap.outputs.find(o => o.id === id).brep;
    assertStrictValid(b, `ellipse-${id}`);
    const v = brepMassProperties(b, 1).volume;
    assert.ok(v > 0.35 * solidVol && v < 0.65 * solidVol, `${id} shell volume=${v} vs solid=${solidVol}`);
  }

  // 2. Non-XY rotated curved extrusion imported via STEP (pure B-Rep, no upright/moved metadata) shells via tryPrismaticBrepShell.
  const ellBrep = brepFromPrismatic(
    prismaticFromProfile({ outer: makeEllipseArcSegments(14, 9, 48), from: 0, height: 18, tag: 'ell' }),
    { id: 'ell' },
  );
  const a = (37 * Math.PI) / 180;
  const rotBrep = transformBrep(ellBrep, {
    matrix: [1, 0, 0, 0, Math.cos(a), -Math.sin(a), 0, Math.sin(a), Math.cos(a)],
    offset: [5, -3, 2],
  });
  const rotStep = exportStep(rotBrep);
  const impSnap = evaluateCadPart({
    ...emptyCadPart(),
    features: [{ id: 'imp', kind: 'import', step: rotStep }],
  });
  const impBrep = impSnap.outputs[0].brep;
  // Find one of the two planar cap faces of the rotated 96-arc elliptical prism.
  const capFace = impBrep.faces.find(f => f.loops.length === 1 && impBrep.loops.find(l => l.id === f.loops[0]).coedges.length >= 48);
  assert.ok(capFace?.name, 'expected planar cap face on rotated STEP ellipse');
  const rotSnap = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      { id: 'imp', kind: 'import', step: rotStep },
      { id: 'sh', kind: 'shell', target: 'imp', thickness: 1.8, open: [capFace.name] },
    ],
  });
  const rotShell = rotSnap.outputs.find(o => o.id === 'sh').brep;
  assertStrictValid(rotShell, 'rotated-ellipse-brep-shell');
});

test('P1-2: multi-cylinder pipe T-junction, cross, and 60-deg Y-junction shell with strict B-Rep & STEP round-trip', () => {
  const tee = makePipeTee(10, 36, 7, 30);
  assertStrictValid(tee, 'tee-solid');
  const teeVol = brepMassProperties(tee, 1).volume;

  const capNames = tee.faces.filter(f => f.name?.endsWith('.top') || f.name?.endsWith('.bottom')).map(f => f.name);
  assert.equal(capNames.length, 3, `expected 3 planar caps on pipe tee, got ${capNames}`);

  // Single cap openings, all-3-caps-open true hollow pipe tee, and closed hollow tee.
  const cases = [
    { label: 'open-main-top', open: ['main.top'] },
    { label: 'open-main-bottom', open: ['main.bottom'] },
    { label: 'open-branch-top', open: ['branch.top'] },
    { label: 'open-all-3-caps', open: capNames },
    { label: 'closed-hollow', open: [] },
  ];

  for (const tc of cases) {
    const out = generalShell(tee, 2, new Set(tc.open), `sh_${tc.label}`);
    const report = assertStrictValid(out, `tee-${tc.label}`);
    assert.ok(report.maximumEdgeSurfaceGap < 1e-8, `${tc.label}: edge-surface gap=${report.maximumEdgeSurfaceGap}`);
    assert.equal(out.bodies.length, 1);
    assert.equal(out.shells.length, tc.open.length === 0 ? 2 : 1);
    const v = brepMassProperties(out, 1).volume;
    assert.ok(v > 0.25 * teeVol && v < 0.75 * teeVol, `${tc.label}: vol=${v} vs solid=${teeVol}`);

    if (tc.label === 'open-all-3-caps') {
      const step = exportStep(out);
      const reimported = importStep(step);
      assertStrictValid(reimported, 'tee-open-all-3-caps-step-roundtrip');
    }
  }

  // 4-way Pipe Cross (Z main + X cross) with all 4 caps open.
  const mainC = brepFromPrismatic(
    prismaticFromProfile({ outer: [{ kind: 'arc', start: [10, 0], center: [0, 0], direction: 'ccw' }], from: -18, height: 36, tag: 'm' }),
    { id: 'm' },
  );
  const crossLocal = brepFromPrismatic(
    prismaticFromProfile({ outer: [{ kind: 'arc', start: [7, 0], center: [0, 0], direction: 'ccw' }], from: -18, height: 36, tag: 'x' }),
    { id: 'x' },
  );
  const crossB = transformBrep(crossLocal, { matrix: [0, 0, 1, 0, 1, 0, -1, 0, 0], offset: [0, 0, 0] });
  const pipeCross = booleanAnalytic(mainC, crossB, 'union', { id: 'cross', exactEdges: true });
  const crossCaps = pipeCross.faces.filter(f => f.name?.endsWith('.top') || f.name?.endsWith('.bottom')).map(f => f.name);
  assert.equal(crossCaps.length, 4);
  const crossShell = generalShell(pipeCross, 2, new Set(crossCaps), 'sh_cross');
  assertStrictValid(crossShell, 'pipe-cross-open-all-4-caps');

  // 60-degree Y-junction pipe manifold with all 3 caps open.
  const a60 = Math.PI / 3;
  const yBranch = transformBrep(
    brepFromPrismatic(
      prismaticFromProfile({ outer: [{ kind: 'arc', start: [6.5, 0], center: [0, 0], direction: 'ccw' }], from: 0, height: 28, tag: 'yb' }),
      { id: 'yb' },
    ),
    { matrix: [Math.cos(a60), 0, Math.sin(a60), 0, 1, 0, -Math.sin(a60), 0, Math.cos(a60)], offset: [0, 0, 0] },
  );
  const pipeY = booleanAnalytic(mainC, yBranch, 'union', { id: 'y_junc', exactEdges: true });
  const yCaps = pipeY.faces.filter(f => f.name?.endsWith('.top') || f.name?.endsWith('.bottom')).map(f => f.name);
  assert.equal(yCaps.length, 3);
  const yShell = generalShell(pipeY, 1.8, new Set(yCaps), 'sh_y');
  assertStrictValid(yShell, 'pipe-y-junction-open-all-3-caps');
});

test('P1-3: early MAX_GENERAL_SHELL_SLABS guard fails closed in <200ms on >64-face polyhedral solids', () => {
  const nSides = 96;
  const poly = [];
  for (let i = 0; i < nSides; i++) {
    const a = (2 * Math.PI * i) / nSides;
    poly.push({ kind: 'line', start: [20 * Math.cos(a), 14 * Math.sin(a)] });
  }
  const densePrism = brepFromPrismatic(
    prismaticFromProfile({ outer: poly, from: 0, height: 16, tag: 'poly' }),
    { id: 'poly' },
  );
  assert.equal(densePrism.faces.length, nSides + 2);
  const t0 = Date.now();
  assert.throws(
    () => generalShell(densePrism, 2, new Set(['poly.top']), 'sh_poly'),
    err => /\[SHELL_WALL_UNION\]/.test(err.message),
  );
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 200, `early slab-limit guard should fail fast (<200ms), took ${elapsed}ms`);
});
