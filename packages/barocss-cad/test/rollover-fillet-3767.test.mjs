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
