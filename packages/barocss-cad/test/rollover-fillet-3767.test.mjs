import test from 'node:test';
import assert from 'node:assert/strict';

import {
  brepFromPrismatic,
  prismaticFromProfile,
  booleanAnalytic,
  transformBrep,
  checkBrep,
  brepMassProperties,
  filletEdgesResilient,
  kernelDiagnosticOf,
  BrepError,
} from '../dist/index.js';
import {
  isClosedShell,
  computeShellSignedVolume,
  hasValidClosedSolidShells,
} from '../dist/blend/rollover-fillet.js';
import { makeNonFiniteValues } from './helpers/adversarial-fixtures.mjs';

function makeBox(x0, y0, z0, x1, y1, z1, tag = 'box') {
  return brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'line', start: [x0, y0] },
        { kind: 'line', start: [x1, y0] },
        { kind: 'line', start: [x1, y1] },
        { kind: 'line', start: [x0, y1] },
      ],
      from: z0,
      height: z1 - z0,
      tag,
    }),
    { id: tag },
  );
}

function makeCylinderZ(cx, cy, r, z0, z1, tag = 'cyl') {
  return brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' },
      ],
      from: z0,
      height: z1 - z0,
      tag,
    }),
    { id: tag },
  );
}

function reorderBodyShells(body, orderIndices) {
  const newShells = orderIndices.map(i => body.shells[i]);
  return {
    ...body,
    bodies: [{ ...body.bodies[0], shells: newShells.map(s => s.id) }],
    shells: newShells,
  };
}

function combineTwoOuterShellsIntoOneBody(boxA, boxB) {
  const prefix = (b, p) => ({
    vertices: b.vertices.map(v => ({ ...v, id: `${p}_${v.id}` })),
    edges: b.edges.map(e => ({
      ...e,
      id: `${p}_${e.id}`,
      vertices: [`${p}_${e.vertices[0]}`, `${p}_${e.vertices[1]}`],
      ...(e.name ? { name: `${p}.${e.name}` } : {}),
    })),
    coedges: b.coedges.map(c => ({
      ...c,
      id: `${p}_${c.id}`,
      edge: `${p}_${c.edge}`,
      loop: `${p}_${c.loop}`,
      next: `${p}_${c.next}`,
      prev: `${p}_${c.prev}`,
      twin: c.twin ? `${p}_${c.twin}` : null,
    })),
    loops: b.loops.map(l => ({
      ...l,
      id: `${p}_${l.id}`,
      face: `${p}_${l.face}`,
      coedges: l.coedges.map(cid => `${p}_${cid}`),
    })),
    faces: b.faces.map(f => ({
      ...f,
      id: `${p}_${f.id}`,
      shell: `${p}_${f.shell}`,
      loops: f.loops.map(lid => `${p}_${lid}`),
      ...(f.name ? { name: `${p}.${f.name}` } : {}),
    })),
    shells: b.shells.map(s => ({
      ...s,
      id: `${p}_${s.id}`,
      body: 'combined_body',
      faces: s.faces.map(fid => `${p}_${fid}`),
    })),
  });
  const a = prefix(boxA, 'a');
  const b = prefix(boxB, 'b');
  return {
    ...boxA,
    bodies: [{ id: 'combined_body', kind: 'solid', shells: [...a.shells, ...b.shells].map(s => s.id) }],
    shells: [...a.shells, ...b.shells],
    faces: [...a.faces, ...b.faces],
    loops: [...a.loops, ...b.loops],
    coedges: [...a.coedges, ...b.coedges],
    edges: [...a.edges, ...b.edges],
    vertices: [...a.vertices, ...b.vertices],
  };
}

test('1. #3767: hollow solid ordered [voidShell, outerShell] passes hasValidClosedSolidShells & fillets cleanly with exact volume', () => {
  const outer = makeBox(0, 0, 0, 40, 30, 20, 'outer');
  const inner = makeBox(10, 8, 5, 30, 22, 15, 'inner');
  const hollow = booleanAnalytic(outer, inner, 'difference', { id: 'hollow' });
  assert.equal(hollow.shells.length, 2);

  // Locate outer (+24,000 mm^3) and void (-2,800 mm^3), then force [voidShell, outerShell] order!
  const vols = hollow.shells.map(s => computeShellSignedVolume(hollow, s));
  const outerIdx = vols.findIndex(v => v > 1e-12);
  const voidIdx = vols.findIndex(v => v < -1e-12);
  assert.ok(outerIdx >= 0 && voidIdx >= 0 && outerIdx !== voidIdx);
  assert.ok(Math.abs(vols[outerIdx] - 24000) < 1e-6, `outer shell vol expected 24000, got ${vols[outerIdx]}`);
  assert.ok(Math.abs(vols[voidIdx] - (-2800)) < 1e-6, `void shell vol expected -2800, got ${vols[voidIdx]}`);

  const reversed = reorderBodyShells(hollow, [voidIdx, outerIdx]);
  assert.ok(computeShellSignedVolume(reversed, reversed.shells[0]) < -1e-12, 'shells[0] must be the negative-volume void shell');
  assert.ok(computeShellSignedVolume(reversed, reversed.shells[1]) > 1e-12, 'shells[1] must be the positive-volume outer shell');
  assert.equal(isClosedShell(reversed, reversed.shells[0]), true);
  assert.equal(isClosedShell(reversed, reversed.shells[1]), true);
  assert.equal(hasValidClosedSolidShells(reversed), true);

  const res = filletEdgesResilient(reversed, ['outer.side0|outer.top'], 2.0, { id: 'f3767_rev' });
  assert.equal(res.strategy, 'direct');
  assert.equal(res.brep.bodies.length, 1);
  assert.equal(res.brep.shells.length, 2);
  assert.equal(hasValidClosedSolidShells(res.brep), true);
  const chk = checkBrep(res.brep, { strict: true });
  assert.equal(chk.valid, true, chk.issues.join('; '));

  const expectedAfter = (40 * 30 * 20 - 20 * 14 * 10) - 40 * (2 * 2 - (Math.PI * 2 * 2) / 4);
  const volAfter = brepMassProperties(res.brep, 1).volume;
  assert.ok(
    Math.abs(volAfter - expectedAfter) < 1e-4,
    `expected analytical volume ${expectedAfter.toFixed(6)}, got ${volAfter.toFixed(6)}`,
  );
});

test('2. #3767: multi-void [void1, outer, void2] and curved cylindrical void [cylVoid, outerBox] fillet with exact analytic volume', () => {
  // 2a. Two disjoint internal box voids sandwiching the outer shell in body.shells
  const outer = makeBox(0, 0, 0, 60, 30, 20, 'outer');
  const v1 = makeBox(6, 6, 5, 22, 24, 15, 'v1');
  const v2 = makeBox(38, 6, 5, 54, 24, 15, 'v2');
  const h1 = booleanAnalytic(outer, v1, 'difference', { id: 'h1' });
  const h2 = booleanAnalytic(h1, v2, 'difference', { id: 'h2' });
  assert.equal(h2.shells.length, 3);

  const vols = h2.shells.map(s => computeShellSignedVolume(h2, s));
  const outerIdx = vols.findIndex(v => v > 1e-12);
  const voidIdxs = vols.map((v, i) => (v < -1e-12 ? i : -1)).filter(i => i >= 0);
  assert.equal(voidIdxs.length, 2);

  const reordered = reorderBodyShells(h2, [voidIdxs[0], outerIdx, voidIdxs[1]]);
  assert.equal(hasValidClosedSolidShells(reordered), true);
  const resMulti = filletEdgesResilient(reordered, ['outer.side0|outer.top'], 2.5, { id: 'f3767_multi' });
  assert.equal(resMulti.brep.shells.length, 3);
  assert.equal(checkBrep(resMulti.brep, { strict: true }).valid, true);
  const expectedMulti = (60 * 30 * 20 - 2 * (16 * 18 * 10)) - 60 * (2.5 * 2.5 - (Math.PI * 2.5 * 2.5) / 4);
  const actualMulti = brepMassProperties(resMulti.brep, 1).volume;
  assert.ok(Math.abs(actualMulti - expectedMulti) < 1e-3, `expected ${expectedMulti.toFixed(6)}, got ${actualMulti.toFixed(6)}`);

  // 2b. Curved cylindrical void shell ordered BEFORE outer box shell
  const outerCylHost = makeBox(-20, -20, 0, 20, 20, 20, 'host');
  const cylVoid = makeCylinderZ(0, 0, 5, 5, 15, 'cvoid');
  const hollowCyl = booleanAnalytic(outerCylHost, cylVoid, 'difference', { id: 'hcyl' });
  assert.equal(hollowCyl.shells.length, 2);

  const cVols = hollowCyl.shells.map(s => computeShellSignedVolume(hollowCyl, s));
  const cOuter = cVols.findIndex(v => v > 1e-12);
  const cVoid = cVols.findIndex(v => v < -1e-12);
  assert.ok(cOuter >= 0 && cVoid >= 0);
  assert.ok(Math.abs(cVols[cVoid] - (-Math.PI * 25 * 10)) < 1e-3, `expected -250*pi, got ${cVols[cVoid]}`);

  const cylReversed = reorderBodyShells(hollowCyl, [cVoid, cOuter]);
  assert.equal(hasValidClosedSolidShells(cylReversed), true);
  const resCyl = filletEdgesResilient(cylReversed, ['host.side0|host.top'], 2.0, { id: 'f3767_cyl' });
  assert.equal(resCyl.brep.shells.length, 2);
  assert.equal(checkBrep(resCyl.brep, { strict: true }).valid, true);
  const expectedCyl = (40 * 40 * 20 - Math.PI * 25 * 10) - 40 * (4 - Math.PI);
  const actualCyl = brepMassProperties(resCyl.brep, 1).volume;
  assert.ok(Math.abs(actualCyl - expectedCyl) < 1e-2, `expected ${expectedCyl.toFixed(6)}, got ${actualCyl.toFixed(6)}`);
});

test('3. #3767: tilted off-origin [voidShell, outerShell] solid fillets cleanly with exact invariant volume', () => {
  const outer = makeBox(0, 0, 0, 40, 30, 20, 'outer');
  const inner = makeBox(10, 8, 5, 30, 22, 15, 'inner');
  const hollow = booleanAnalytic(outer, inner, 'difference', { id: 'hollow' });
  // Orthogonal rotation around Y (cos=0.6, sin=0.8) + off-origin translation
  const tilted = transformBrep(hollow, {
    matrix: [0.6, 0, 0.8, 0, 1, 0, -0.8, 0, 0.6],
    offset: [120, -45, 30],
  });
  const vols = tilted.shells.map(s => computeShellSignedVolume(tilted, s));
  const outerIdx = vols.findIndex(v => v > 1e-12);
  const voidIdx = vols.findIndex(v => v < -1e-12);
  const tiltedRev = reorderBodyShells(tilted, [voidIdx, outerIdx]);

  assert.equal(hasValidClosedSolidShells(tiltedRev), true);
  const res = filletEdgesResilient(tiltedRev, ['outer.side0|outer.top'], 2.0, { id: 'f3767_tilt' });
  assert.equal(checkBrep(res.brep, { strict: true }).valid, true);
  const expected = (40 * 30 * 20 - 20 * 14 * 10) - 40 * (4 - Math.PI);
  assert.ok(Math.abs(brepMassProperties(res.brep, 1).volume - expected) < 1e-3);
});

test('4. #3767: rejects invalid shell configurations (0 outer shells, 2 outer shells, open shell, zero-volume shell, oversized void)', () => {
  const outer = makeBox(0, 0, 0, 40, 30, 20, 'outer');
  const inner = makeBox(10, 8, 5, 30, 22, 15, 'inner');
  const hollow = booleanAnalytic(outer, inner, 'difference', { id: 'hollow' });
  const vols = hollow.shells.map(s => computeShellSignedVolume(hollow, s));
  const voidIdx = vols.findIndex(v => v < -1e-12);
  const voidShell = hollow.shells[voidIdx];

  // 4a. 0 outer shells (only negative-volume void shell)
  const zeroOuter = {
    ...hollow,
    bodies: [{ ...hollow.bodies[0], shells: [voidShell.id] }],
    shells: [voidShell],
  };
  assert.equal(hasValidClosedSolidShells(zeroOuter), false);
  assert.throws(
    () => filletEdgesResilient(zeroOuter, ['inner.side0|inner.top'], 1.0),
    err => err instanceof BrepError && /CAPABILITY/.test(err.message),
  );

  // 4b. 2 outer shells packed into a single solid body
  const boxB = makeBox(80, 0, 0, 100, 20, 20, 'other');
  const twoOuters = combineTwoOuterShellsIntoOneBody(outer, boxB);
  assert.equal(twoOuters.shells.length, 2);
  assert.ok(computeShellSignedVolume(twoOuters, twoOuters.shells[0]) > 1e-12);
  assert.ok(computeShellSignedVolume(twoOuters, twoOuters.shells[1]) > 1e-12);
  assert.equal(hasValidClosedSolidShells(twoOuters), false);
  assert.throws(
    () => filletEdgesResilient(twoOuters, ['a.outer.side0|outer.top'], 1.0),
    err => err instanceof BrepError && /CAPABILITY/.test(err.message),
  );

  // 4c. Open shell (both explicit closed:false and dishonest closed:true with missing face / unpaired boundary edges)
  const openFlag = {
    ...hollow,
    shells: hollow.shells.map((s, i) => (i === voidIdx ? { ...s, closed: false } : s)),
  };
  assert.equal(isClosedShell(openFlag, openFlag.shells[voidIdx]), false);
  assert.equal(hasValidClosedSolidShells(openFlag), false);
  assert.throws(
    () => filletEdgesResilient(openFlag, ['outer.side0|outer.top'], 1.0),
    err => err instanceof BrepError && /CAPABILITY/.test(err.message),
  );

  const missingFaceShell = {
    ...outer,
    shells: [{ ...outer.shells[0], closed: true, faces: outer.shells[0].faces.slice(0, 5) }],
  };
  assert.equal(isClosedShell(missingFaceShell, missingFaceShell.shells[0]), false);
  assert.equal(hasValidClosedSolidShells(missingFaceShell), false);
  assert.throws(
    () => filletEdgesResilient(missingFaceShell, ['outer.side0|outer.top'], 1.0),
    err => err instanceof BrepError && /CAPABILITY/.test(err.message),
  );

  // 4d. Zero-volume degenerate shell (all points collapsed onto z = 0 plane)
  const flatBox = {
    ...outer,
    vertices: outer.vertices.map(v => ({ ...v, point: [v.point[0], v.point[1], 0] })),
    edges: outer.edges.map(e => ({
      ...e,
      curve: { ...e.curve, controlPoints: e.curve.controlPoints.map(p => [p[0], p[1], 0]) },
    })),
    faces: outer.faces.map(f => ({
      ...f,
      surface: f.surface.kind === 'surface'
        ? { ...f.surface, controlPoints: f.surface.controlPoints.map(row => row.map(p => [p[0], p[1], 0])) }
        : f.surface,
    })),
  };
  assert.ok(Math.abs(computeShellSignedVolume(flatBox, flatBox.shells[0])) <= 1e-12);
  assert.equal(hasValidClosedSolidShells(flatBox), false);
  assert.throws(
    () => filletEdgesResilient(flatBox, ['outer.side0|outer.top'], 1.0),
    err => err instanceof BrepError && /CAPABILITY/.test(err.message),
  );

  // 4e. Oversized inner void shell (|V_void| > V_outer -> negative net volume)
  const smallOuter = makeBox(12, 10, 6, 20, 16, 10, 'small');
  const bigVoidSource = booleanAnalytic(
    makeBox(-50, -50, -50, 50, 50, 50, 'env'),
    makeBox(0, 0, 0, 40, 30, 20, 'bigvoid'),
    'difference',
    { id: 'bigvoid_host' },
  );
  const bigVoidVols = bigVoidSource.shells.map(s => computeShellSignedVolume(bigVoidSource, s));
  const bigVoidShellIdx = bigVoidVols.findIndex(v => v < -1e-12);
  const bigVoidOnly = {
    ...bigVoidSource,
    bodies: [{ ...bigVoidSource.bodies[0], shells: [bigVoidSource.shells[bigVoidShellIdx].id] }],
    shells: [bigVoidSource.shells[bigVoidShellIdx]],
  };
  const oversizedVoid = combineTwoOuterShellsIntoOneBody(smallOuter, bigVoidOnly);
  assert.ok(computeShellSignedVolume(oversizedVoid, oversizedVoid.shells[0]) > 1e-12);
  assert.ok(computeShellSignedVolume(oversizedVoid, oversizedVoid.shells[1]) < -1e-12);
  assert.equal(hasValidClosedSolidShells(oversizedVoid), false);
  assert.throws(
    () => filletEdgesResilient(oversizedVoid, ['a.small.side0|small.top'], 1.0),
    err => err instanceof BrepError && /CAPABILITY/.test(err.message),
  );

  // 4f. Non-finite / non-positive radius guards on valid [void, outer] solid
  const outerIdx = vols.findIndex(v => v > 1e-12);
  const validReversed = reorderBodyShells(hollow, [voidIdx, outerIdx]);
  for (const badRadius of makeNonFiniteValues()) {
    assert.throws(
      () => filletEdgesResilient(validReversed, ['outer.side0|outer.top'], badRadius),
      err => err instanceof BrepError && kernelDiagnosticOf(err)?.diagnosticCode === 'INVALID_RADIUS',
    );
  }
});

// #5303: deterministic fuzz seed (sphere ∪ box − sphere ∩ cone, 10 faces / 44 edges) that used to stall the
// resilient fillet ladder for > 60 s. Each full-selection attempt now has a strategy budget and the call a total one.
async function buildFuzzSeed5303(seed) {
  const { revolveProfile, booleanAnalytic: boolA, transformBrep: xf } = await import('../dist/index.js');
  const { createBoxBrep } = await import('../dist/api/index.js');
  const rng = (a => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; })(seed);
  const rr = (lo, hi) => lo + rng() * (hi - lo), ri = (lo, hi) => Math.floor(rr(lo, hi + 1)), pk = a => a[Math.floor(rng() * a.length)];
  const mo = () => (rng() < 0.5 ? -1 : 1) * Math.pow(10, rr(-4, -2));
  const rm = () => { const ax = rr(-1, 1), ay = rr(-1, 1), az = rr(-1, 1), l = Math.hypot(ax, ay, az) || 1, x = ax / l, y = ay / l, z = az / l, a = rr(0.05, Math.PI * 1.95), c = Math.cos(a), s = Math.sin(a), t = 1 - c; return [t * x * x + c, t * x * y - s * z, t * x * z + s * y, t * x * y + s * z, t * y * y + c, t * y * z - s * x, t * x * z - s * y, t * y * z + s * x, t * z * z + c]; };
  const mm = (ax, m) => { const s = [ax === 0 ? -1 : 1, ax === 1 ? -1 : 1, ax === 2 ? -1 : 1]; return m.map((v, i) => v * s[Math.floor(i / 3)]); };
  const mk = (k, id) => {
    if (k === 'box') { const w = rr(10, 28), d = rr(10, 28), h = rr(10, 28); return createBoxBrep(w, d, h, { origin: [-w / 2, -d / 2, -h / 2], id }); }
    if (k === 'cone') { const r1 = rr(6, 14), r2 = rr(2, r1 * 0.7), h = rr(10, 26); return revolveProfile({ id, profile: [{ kind: 'line', start: [0, -h / 2] }, { kind: 'line', start: [r1, -h / 2] }, { kind: 'line', start: [r2, h / 2] }, { kind: 'line', start: [0, h / 2] }], axis: { origin: [0, 0], direction: [0, 1] }, angle: 360 }); }
    const r = rr(5, 14); return revolveProfile({ id, profile: [{ kind: 'line', start: [0, r] }, { kind: 'arc', start: [0, -r], center: [0, 0], direction: 'ccw' }], axis: { origin: [0, 0], direction: [0, 1] }, angle: 360 });
  };
  const PRIMS = ['box', 'cyl', 'cone', 'sphere', 'torus', 'revolve', 'sweep', 'loft'], OPS = ['union', 'difference', 'intersection'];
  const n = ri(4, 6);
  let acc = mk(pk(PRIMS), `s${seed}_p0`);
  if (rng() < 0.6) { let m = rng() < 0.7 ? rm() : [1, 0, 0, 0, 1, 0, 0, 0, 1]; if (rng() < 0.25) m = mm(ri(0, 2), m); acc = xf(acc, { matrix: m, offset: [mo(), mo(), mo()] }); }
  for (let i = 1; i < n; i++) {
    const op = i === 1 ? (rng() < 0.65 ? 'union' : 'difference') : pk(OPS), k = pk(PRIMS);
    let b = mk(k, `s${seed}_p${i}`), m = rng() < 0.75 ? rm() : [1, 0, 0, 0, 1, 0, 0, 0, 1];
    if (rng() < 0.25) m = mm(ri(0, 2), m);
    b = xf(b, { matrix: m, offset: rng() < 0.45 ? [mo(), mo(), mo()] : [rr(-8, 8), rr(-8, 8), rr(-8, 8)] });
    acc = boolA(acc, b, op, { id: `s${seed}_b${i}`, allowEmpty: true });
  }
  return acc;
}

test('#5303: seed 45127 resilient fillet finishes in seconds with a strict-valid fillet or a typed refusal (was > 60 s)', async () => {
  const acc = await buildFuzzSeed5303(45127);
  assert.equal(checkBrep(acc, { strict: true }).valid, true);
  assert.equal(acc.faces.length, 10);
  assert.equal(acc.edges.length, 44);
  const names = acc.edges.slice(0, 4).map(e => e.id);
  assert.deepEqual(names, ['s45127_b3_e0', 's45127_b3_e1', 's45127_b3_e2', 's45127_b3_e3']);
  const t0 = performance.now();
  let outcome;
  try {
    const r = filletEdgesResilient(acc, names, 0.45, { id: 's45127_fil' });
    assert.equal(checkBrep(r.brep, { strict: true }).valid, true);
    assert.ok(r.volumeAfterMM3 > 0 && Number.isFinite(r.volumeAfterMM3));
    outcome = 'filleted';
  } catch (err) {
    assert.ok(err instanceof BrepError, `untyped failure: ${err}`);
    assert.equal(err.code, 'GEOMETRY');
    assert.match(err.message, /CAPABILITY|TANGENT_FACES/);
    if (/TANGENT_FACES/.test(err.message)) {
      assert.equal(kernelDiagnosticOf(err)?.diagnosticCode, 'TANGENT_FACES');
    }
    outcome = 'refused';
  }
  const ms = performance.now() - t0;
  assert.ok(ms < 10_000, `seed 45127 resilient fillet (${outcome}) took ${ms.toFixed(0)} ms`);
});

test('#5303: resilient fillet total budget refuses with typed FILLET_BUDGET_EXCEEDED; caller cancel stays an abort; bad budgets rejected', async () => {
  const { withOperationCancel } = await import('../dist/core/cancel.js');
  const { isAbortError } = await import('../dist/index.js');
  const acc = await buildFuzzSeed5303(45127);
  const names = acc.edges.slice(0, 4).map(e => e.id);
  const t0 = performance.now();
  assert.throws(() => filletEdgesResilient(acc, names, 0.45, { id: 'tight', budgetMs: 1 }), err => {
    assert.ok(err instanceof BrepError, String(err));
    assert.match(err.message, /\[FILLET_BUDGET_EXCEEDED\]/);
    const diag = kernelDiagnosticOf(err);
    assert.equal(diag?.diagnosticCode, 'FILLET_BUDGET_EXCEEDED');
    assert.deepEqual(diag?.entityIds, names);
    return true;
  });
  assert.ok(performance.now() - t0 < 3_000, 'an exhausted budget must stop the ladder promptly');
  const ac = new AbortController();
  ac.abort('user cancelled fillet');
  assert.throws(() => withOperationCancel({ signal: ac.signal }, () => filletEdgesResilient(acc, names, 0.45, { id: 'cancel' })),
    err => isAbortError(err) && /user cancelled fillet/.test(err.message));
  for (const budgetMs of [0, -5, Number.NaN, ...makeNonFiniteValues().filter(v => typeof v !== 'number' || !(v > 0))]) {
    assert.throws(() => filletEdgesResilient(acc, names, 0.45, { budgetMs }), err => err instanceof BrepError && err.code === 'INPUT');
  }
  // A simple fillet still succeeds well within the default budget (no false budget refusals).
  const box = makeBox(0, 0, 0, 20, 14, 9, 'bud');
  const ok = filletEdgesResilient(box, ['bud.side0|bud.top'], 1, { id: 'bud_fil' });
  assert.equal(checkBrep(ok.brep, { strict: true }).valid, true);
});

test('#5384: SubD extruded 58-quad 100% crease solid boolean cut + 8-edge crease chain fillet enforces hard finishBrepEdges budget without hanging', async () => {
  const {
    subdBrep,
    extrudeFaces,
    setCreases,
    loftSolid,
    finishBrepEdges,
    DEFAULT_FINISH_BUDGET_MS,
    isAbortError,
  } = await import('../dist/index.js');
  const { withOperationCancel } = await import('../dist/core/cancel.js');

  assert.ok(Number.isFinite(DEFAULT_FINISH_BUDGET_MS) && DEFAULT_FINISH_BUDGET_MS > 0);

  // Build 3x3x3 subdivided SubD box (54 quads, 30x20x16 mm)
  const positions = [];
  const idx = new Map();
  const addPt = (i, j, k) => {
    const key = `${i},${j},${k}`;
    if (idx.has(key)) return idx.get(key);
    const id = positions.length / 3;
    positions.push(-15 + 10 * i, -10 + (20 * j) / 3, (16 * k) / 3);
    idx.set(key, id);
    return id;
  };
  const faces = [];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++)
    faces.push([addPt(i, j, 0), addPt(i, j + 1, 0), addPt(i + 1, j + 1, 0), addPt(i + 1, j, 0)]);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++)
    faces.push([addPt(i, j, 3), addPt(i + 1, j, 3), addPt(i + 1, j + 1, 3), addPt(i, j + 1, 3)]);
  for (let i = 0; i < 3; i++) for (let k = 0; k < 3; k++)
    faces.push([addPt(i, 0, k), addPt(i + 1, 0, k), addPt(i + 1, 0, k + 1), addPt(i, 0, k + 1)]);
  for (let i = 0; i < 3; i++) for (let k = 0; k < 3; k++)
    faces.push([addPt(i, 3, k), addPt(i, 3, k + 1), addPt(i + 1, 3, k + 1), addPt(i + 1, 3, k)]);
  for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++)
    faces.push([addPt(0, j, k), addPt(0, j, k + 1), addPt(0, j + 1, k + 1), addPt(0, j + 1, k)]);
  for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++)
    faces.push([addPt(3, j, k), addPt(3, j + 1, k), addPt(3, j + 1, k + 1), addPt(3, j, k + 1)]);

  const cage0 = { positions, faces };
  assert.equal(cage0.faces.length, 54);
  const ext = extrudeFaces(cage0, [13], 4);
  const topQuad = ext.cage.faces[ext.faces[0]];
  const cage1 = setCreases(ext.cage, [
    [topQuad[0], topQuad[1]],
    [topQuad[1], topQuad[2]],
    [topQuad[2], topQuad[3]],
    [topQuad[3], topQuad[0]],
  ], true);
  assert.equal(cage1.faces.length, 58);

  const b1 = subdBrep(cage1, { id: 's1' });
  const rect = (x0, x1, y0, y1) => [
    { kind: 'line', start: [x0, y0] },
    { kind: 'line', start: [x1, y0] },
    { kind: 'line', start: [x1, y1] },
    { kind: 'line', start: [x0, y1] },
  ];
  const cutter = loftSolid({
    id: 'cut',
    name: 'cut',
    sections: [{ profile: rect(6, 18, -16, 16), z: 0 }, { profile: rect(6, 18, -16, 16), z: 16 }],
  }).brep;
  const b2 = booleanAnalytic(b1, cutter, 'difference', { id: 'sub' });

  const vMap = new Map(b2.vertices.map(v => [v.id, v.point]));
  const topEdges = b2.edges.filter(e => {
    const p0 = vMap.get(e.vertices[0]), p1 = vMap.get(e.vertices[1]);
    return p0[2] > 18.5 && p1[2] > 18.5;
  }).map(e => e.name);
  assert.equal(topEdges.length, 8, 'expected 8 top crease edges around extruded SubD boss');

  // 1. Tight budget on finishBrepEdges must stop promptly with typed [FILLET_BUDGET_EXCEEDED] (never hang).
  const t0 = performance.now();
  assert.throws(() => finishBrepEdges(b2, topEdges, 1.5, 'fillet', 'f_tight', { budgetMs: 300 }), err => {
    assert.ok(err instanceof BrepError, String(err));
    assert.match(err.message, /\[FILLET_BUDGET_EXCEEDED\]/);
    const diag = kernelDiagnosticOf(err);
    assert.equal(diag?.diagnosticCode, 'FILLET_BUDGET_EXCEEDED');
    assert.deepEqual(diag?.entityIds, topEdges);
    return true;
  });
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 2_000, `tight 300ms finishBrepEdges budget must stop promptly, took ${elapsedMs.toFixed(0)} ms`);

  // 2. Caller AbortSignal stays an AbortError (not reclassified as FILLET_BUDGET_EXCEEDED).
  const ac = new AbortController();
  ac.abort('user cancelled subd fillet');
  assert.throws(
    () => withOperationCancel({ signal: ac.signal }, () => finishBrepEdges(b2, topEdges, 1.5, 'fillet', 'f_cancel')),
    err => isAbortError(err) && /user cancelled subd fillet/.test(err.message),
  );

  // 3. Invalid budgetMs inputs throw structured INPUT error.
  for (const budgetMs of [0, -10, Number.NaN, Number.NEGATIVE_INFINITY]) {
    assert.throws(
      () => finishBrepEdges(b2, topEdges, 1.5, 'fillet', 'f_bad', { budgetMs }),
      err => err instanceof BrepError && err.code === 'INPUT',
    );
  }
});
