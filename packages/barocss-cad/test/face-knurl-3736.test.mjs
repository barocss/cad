import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  buildKnurlSleeveBrep,
  checkBrep,
  evaluateCadPart,
  exportStep,
  importStep,
} from '../dist/index.js';

/** Compute bilinear surface (u, v) in [0, 1] x [0, 1] for a point on a planar bilinear NURBS surface. */
function bilinearPlaneUV(surface, pt) {
  const p00 = surface.controlPoints[0][0];
  const p10 = surface.controlPoints[1][0];
  const p01 = surface.controlPoints[0][1];
  const du = [p10[0] - p00[0], p10[1] - p00[1], p10[2] - p00[2]];
  const dv = [p01[0] - p00[0], p01[1] - p00[1], p01[2] - p00[2]];
  const rel = [pt[0] - p00[0], pt[1] - p00[1], pt[2] - p00[2]];
  const u = (rel[0] * du[0] + rel[1] * du[1] + rel[2] * du[2]) / (du[0] ** 2 + du[1] ** 2 + du[2] ** 2);
  const v = (rel[0] * dv[0] + rel[1] * dv[1] + rel[2] * dv[2]) / (dv[0] ** 2 + dv[1] ** 2 + dv[2] ** 2);
  return [u, v];
}

test('(a) diagonal knurl inner bore stays untwisted vertical cylinder with zero hourglass collapse (#3736)', () => {
  const cases = [
    { label: 'L60_30deg_right', rV: 10, rIn: 8, depth: 0.5, z0: 0, z1: 60, count: 24, pattern: 'diagonal-right', helixAngleDeg: 30 },
    { label: 'L60_30deg_left', rV: 10, rIn: 8, depth: 0.5, z0: 0, z1: 60, count: 24, pattern: 'diagonal-left', helixAngleDeg: 30 },
    { label: 'L30_45deg_right', rV: 10, rIn: 8, depth: 0.5, z0: 0, z1: 30, count: 24, pattern: 'diagonal-right', helixAngleDeg: 45 },
    { label: 'L30_45deg_left', rV: 10, rIn: 8, depth: 0.5, z0: 0, z1: 30, count: 24, pattern: 'diagonal-left', helixAngleDeg: 45 },
  ];

  for (const c of cases) {
    const brep = buildKnurlSleeveBrep({
      id: `k_${c.label}`,
      valleyRadius: c.rV,
      innerRadius: c.rIn,
      depth: c.depth,
      z0: c.z0,
      z1: c.z1,
      count: c.count,
      pattern: c.pattern,
      helixAngleDeg: c.helixAngleDeg,
    });
    const chk = checkBrep(brep, { strict: true });
    assert.equal(chk.valid, true, `${c.label} strict B-Rep failed: ${chk.issues.join('; ')}`);

    const K = c.count * 2;
    const minExpectedInnerR = c.rIn * Math.cos(Math.PI / K) - 1e-3;
    const loopById = new Map(brep.loops.map(l => [l.id, l]));
    const coedgeById = new Map(brep.coedges.map(ce => [ce.id, ce]));
    const edgeById = new Map(brep.edges.map(e => [e.id, e]));
    const vertById = new Map(brep.vertices.map(v => [v.id, v]));

    const innerFaces = brep.faces.filter(f => (f.name ?? '').includes('.inner_'));
    assert.equal(innerFaces.length, K, `${c.label} should have ${K} planar vertical inner bore faces`);

    let minObservedInnerR = Infinity;
    for (const f of innerFaces) {
      for (const lid of f.loops) {
        const lp = loopById.get(lid);
        for (const cid of lp.coedges) {
          const e = edgeById.get(coedgeById.get(cid).edge);
          const p0 = vertById.get(e.vertices[0]).point;
          const p1 = vertById.get(e.vertices[1]).point;
          const mid = [(p0[0] + p1[0]) * 0.5, (p0[1] + p1[1]) * 0.5, (p0[2] + p1[2]) * 0.5];
          const rMid = Math.hypot(mid[0], mid[1]);
          if (rMid < minObservedInnerR) minObservedInnerR = rMid;
        }
      }
    }
    assert.ok(
      minObservedInnerR >= minExpectedInnerR,
      `${c.label} inner bore pinched to ${minObservedInnerR.toFixed(4)} mm (expected >= ${minExpectedInnerR.toFixed(4)} mm)`,
    );

    const vol = brepMassProperties(brep, 1).volume;
    const baseAnnulusVol = Math.PI * (c.rV * c.rV - c.rIn * c.rIn) * (c.z1 - c.z0);
    assert.ok(vol > baseAnnulusVol * 0.98, `${c.label} volume ${vol.toFixed(1)} unexpectedly low vs base ${baseAnnulusVol.toFixed(1)}`);
  }
});

test('(b) all cap_top and cap_bot loop vertices lie strictly inside the planar NURBS UV domain (#3736)', () => {
  for (const rV of [10, 25]) {
    for (const pattern of ['diamond', 'straight', 'diagonal-right', 'diagonal-left']) {
      const brep = buildKnurlSleeveBrep({
        id: `cap_${pattern}_${rV}`,
        valleyRadius: rV,
        innerRadius: rV - 2,
        depth: 0.6,
        z0: 0,
        z1: 20,
        count: 20,
        pattern,
        helixAngleDeg: 30,
      });
      const loopById = new Map(brep.loops.map(l => [l.id, l]));
      const coedgeById = new Map(brep.coedges.map(ce => [ce.id, ce]));
      const edgeById = new Map(brep.edges.map(e => [e.id, e]));
      const vertById = new Map(brep.vertices.map(v => [v.id, v]));

      const caps = brep.faces.filter(f => (f.name ?? '').endsWith('.cap_top') || (f.name ?? '').endsWith('.cap_bot'));
      assert.equal(caps.length, 2, `${pattern} rV=${rV} should have cap_top & cap_bot`);
      for (const cap of caps) {
        assert.equal(cap.analytic?.kind, 'plane');
        assert.ok(Math.abs(cap.analytic.origin[0]) < 1e-12 && Math.abs(cap.analytic.origin[1]) < 1e-12, 'cap plane origin must be centered on Z axis');
        for (const lid of cap.loops) {
          for (const cid of loopById.get(lid).coedges) {
            const e = edgeById.get(coedgeById.get(cid).edge);
            for (const vid of e.vertices) {
              const [u, v] = bilinearPlaneUV(cap.surface, vertById.get(vid).point);
              assert.ok(
                u > 0.01 && u < 0.99 && v > 0.01 && v < 0.99,
                `${pattern} rV=${rV} ${cap.name} vertex ${vid} outside planar UV domain: u=${u.toFixed(4)}, v=${v.toFixed(4)}`,
              );
            }
          }
        }
      }
    }
  }
});

test('(c) long steep diagonal knurl (L=60, 45deg) scales toothSlices by twist angle without gouging valleyRadius (#3736)', () => {
  for (const pattern of ['diagonal-right', 'diagonal-left']) {
    const rV = 10;
    const rIn = 8;
    const depth = 0.5;
    const brep = buildKnurlSleeveBrep({
      id: `steep_${pattern}`,
      valleyRadius: rV,
      innerRadius: rIn,
      depth,
      z0: 0,
      z1: 60,
      count: 24,
      pattern,
      helixAngleDeg: 45,
    });
    const chk = checkBrep(brep, { strict: true });
    assert.equal(chk.valid, true, `${pattern} L=60 45° strict B-Rep failed: ${chk.issues.join('; ')}`);

    const loopById = new Map(brep.loops.map(l => [l.id, l]));
    const coedgeById = new Map(brep.coedges.map(ce => [ce.id, ce]));
    const edgeById = new Map(brep.edges.map(e => [e.id, e]));
    const vertById = new Map(brep.vertices.map(v => [v.id, v]));

    const outerFaces = brep.faces.filter(f => (f.name ?? '').includes('.triA_') || (f.name ?? '').includes('.triB_'));
    assert.ok(outerFaces.length > 24 * 2 * 20, `${pattern} L=60 45° must subdivide well beyond old 12-slice hard cap`);

    let minOuterMidR = Infinity;
    for (const f of outerFaces) {
      for (const lid of f.loops) {
        for (const cid of loopById.get(lid).coedges) {
          const e = edgeById.get(coedgeById.get(cid).edge);
          const p0 = vertById.get(e.vertices[0]).point;
          const p1 = vertById.get(e.vertices[1]).point;
          const midR = Math.hypot((p0[0] + p1[0]) * 0.5, (p0[1] + p1[1]) * 0.5);
          if (midR < minOuterMidR) minOuterMidR = midR;
        }
      }
    }
    assert.ok(
      minOuterMidR >= rV - 0.05,
      `${pattern} L=60 45° outer tooth chord gouged to ${minOuterMidR.toFixed(4)} mm (expected >= ${(rV - 0.05).toFixed(2)} mm)`,
    );

    const vol = brepMassProperties(brep, 1).volume;
    const baseAnnulusVol = Math.PI * (rV * rV - rIn * rIn) * 60;
    const fullCrestVol = Math.PI * ((rV + depth) ** 2 - rIn * rIn) * 60;
    assert.ok(
      vol > baseAnnulusVol && vol < fullCrestVol,
      `${pattern} L=60 45° volume ${vol.toFixed(1)} must sit strictly between valley (${baseAnnulusVol.toFixed(1)}) and crest (${fullCrestVol.toFixed(1)})`,
    );
  }
});

test('(d) #6144: small collars avoid 1.0 mm spool undercut & M=2 distortion, odd/even M up to 128 preserve DIN 82 aspect ratio across hollow & SE(3) frames', () => {
  // 1. Direct sleeve lattice checks: odd M (M=3 on col_a & short h=5 collar, M=15 on col_b 45°), even M (M=8 on col_b 30°),
  //    long barrel well past old pairs=8 (M=16) cap (M=61), and upper clamp M=128 (64 pairs)
  const sleeveCases = [
    { id: 'col_a_695', rV: 10.20, rIn: 9.75, depth: 0.25, L: 6.55, N: 26, angle: 30, expectM: 3 },
    { id: 'col_a_500', rV: 10.20, rIn: 9.75, depth: 0.25, L: 4.60, N: 26, angle: 30, expectM: 3 },
    { id: 'col_b_30', rV: 10.25, rIn: 9.80, depth: 0.20, L: 6.55, N: 72, angle: 30, expectM: 8 },
    { id: 'col_b_45', rV: 10.25, rIn: 9.80, depth: 0.20, L: 6.55, N: 72, angle: 45, expectM: 15 },
    { id: 'long_45', rV: 10.0, rIn: 9.2, depth: 0.30, L: 40.0, N: 48, angle: 45, expectM: 22 },
    { id: 'long_24', rV: 10.0, rIn: 9.2, depth: 0.30, L: 60.0, N: 24, angle: 45, expectM: 45 },
    { id: 'clamp_max', rV: 10.0, rIn: 9.2, depth: 0.30, L: 600.0, N: 8, angle: 45, expectM: 128 },
  ];
  for (const sc of sleeveCases) {
    const brep = buildKnurlSleeveBrep({
      id: sc.id,
      valleyRadius: sc.rV,
      innerRadius: sc.rIn,
      depth: sc.depth,
      z0: 0,
      z1: sc.L,
      count: sc.N,
      pattern: 'diamond',
      helixAngleDeg: sc.angle,
    });
    const chk = checkBrep(brep, { strict: true });
    assert.equal(chk.valid, true, `${sc.id}: strict B-Rep failed: ${chk.issues.join('; ')}`);
    assert.equal(brep.shells.length, 1);
    assert.equal(brep.shells[0].closed, true);
    // Exact face count invariant: 4 * N * (M - 1) pyramid facets + 2 * N end triangles + N inner bore quads + 2 annular caps
    const expectedFaces = sc.N * (4 * (sc.expectM - 1) + 3) + 2;
    assert.equal(brep.faces.length, expectedFaces, `${sc.id}: expected ${expectedFaces} faces (M=${sc.expectM}), got ${brep.faces.length}`);
    const vol = brepMassProperties(brep, 1).volume;
    const ngonArea = (r) => 0.5 * sc.N * r * r * Math.sin((2 * Math.PI) / sc.N);
    const minVol = (ngonArea(sc.rV) - ngonArea(sc.rIn)) * sc.L * 0.99;
    const maxVol = (Math.PI * (sc.rV + sc.depth) ** 2 - ngonArea(sc.rIn)) * sc.L;
    assert.ok(vol > minVol && vol < maxVol, `${sc.id}: signed volume ${vol.toFixed(2)} out of (${minVol.toFixed(2)}, ${maxVol.toFixed(2)})`);
  }

  // 2. Part-level #6144 col_a (26T) & col_b (72T, 30° & 45°): proportional default startOffset=0.20 mm, strict B-Rep, STEP RT,
  //    hollow collar bore preservation, SE(3) tilted frame invariance, and explicit startOffset=1.0 still honored
  const runCollar = (opts) => evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'sk',
        kind: 'sketch',
        profile: 'circle',
        ...(opts.plane ? { plane: opts.plane } : {}),
        center: [0, 0],
        radius: 10.45,
        ...(opts.boreR ? { holes: [[{ kind: 'arc', start: [opts.boreR, 0], center: [0, 0], direction: 'ccw' }]] } : {}),
      },
      { id: 'c', kind: 'extrude', sketch: 'sk', height: opts.h ?? 6.95 },
      {
        id: 'kn',
        kind: 'face-knurl',
        target: 'c',
        face: 'c.side0',
        pattern: 'diamond',
        mode: 'cut',
        count: opts.count,
        depth: opts.depth,
        ...(opts.helixAngle !== undefined ? { helixAngle: opts.helixAngle } : {}),
        ...(opts.startOffset !== undefined ? { startOffset: opts.startOffset } : {}),
      },
    ],
  }).outputs.find(o => o.id === 'kn');

  const colA = runCollar({ count: 26, depth: 0.25 });
  const colAShort = runCollar({ count: 26, depth: 0.25, h: 5.0 });
  const colB30 = runCollar({ count: 72, depth: 0.20, helixAngle: 30 });
  const colB45 = runCollar({ count: 72, depth: 0.20, helixAngle: 45 });
  const colBHollow = runCollar({ count: 72, depth: 0.20, boreR: 7.0 });
  const tiltedPlane = { origin: [-10.5, 22.0, -14.0], normal: [0.6, -0.48, 0.64], xAxis: [0.8, 0.36, -0.48] };
  const colATilted = runCollar({ count: 26, depth: 0.25, plane: tiltedPlane });
  const colAExplicit = runCollar({ count: 26, depth: 0.25, startOffset: 1.0 });

  for (const [label, out, expOff, expLen] of [
    ['col_a (26T, h=6.95)', colA, 0.20, 6.55],
    ['col_a_short (26T, h=5.0)', colAShort, 0.20, 4.60],
    ['col_b_30 (72T, h=6.95)', colB30, 0.20, 6.55],
    ['col_b_45 (72T, h=6.95)', colB45, 0.20, 6.55],
    ['col_b_hollow (72T, ID=14)', colBHollow, 0.20, 6.55],
    ['col_a_tilted (SE3)', colATilted, 0.20, 6.55],
    ['col_a_explicit (startOffset=1.0)', colAExplicit, 1.0, 4.95],
  ]) {
    assert.ok(out, `${label}: missing output`);
    const chk = checkBrep(out.brep, { strict: true });
    assert.equal(chk.valid, true, `${label}: strict B-Rep failed: ${chk.issues.join('; ')}`);
    assert.equal(out.brep.shells.length, 1);
    assert.equal(out.brep.shells[0].closed, true);
    assert.ok(Math.abs(out.knurl.startOffset - expOff) < 1e-6, `${label}: startOffset=${out.knurl.startOffset} vs ${expOff}`);
    assert.ok(Math.abs(out.knurl.length - expLen) < 1e-4, `${label}: length=${out.knurl.length} vs ${expLen}`);
  }

  const volA = brepMassProperties(colA.brep, 1).volume;
  const volATilted = brepMassProperties(colATilted.brep, 1).volume;
  const baseSolidVol = Math.PI * 10.45 * 10.45 * 6.95;
  assert.ok(volA > 0 && volA < baseSolidVol, `col_a cut vol ${volA} must lie in (0, ${baseSolidVol})`);
  assert.ok(Math.abs(volATilted - volA) / volA < 1e-6, `SE(3) tilted col_a volume drift: ${volATilted} vs ${volA}`);

  const volHollow = brepMassProperties(colBHollow.brep, 1).volume;
  const baseHollowVol = Math.PI * (10.45 * 10.45 - 7.0 * 7.0) * 6.95;
  assert.ok(volHollow > 0 && volHollow < baseHollowVol, `hollow col_b cut vol ${volHollow} must lie in (0, ${baseHollowVol})`);

  const rtVolA = brepMassProperties(importStep(exportStep(colA.brep)), 1).volume;
  assert.ok(Math.abs(rtVolA - volA) / volA < 1e-6, `col_a STEP RT relErr=${Math.abs(rtVolA - volA) / volA}`);

  // 3. Tall high-count diamond barrel DoS guard (h=60, r=15, count=96, helixAngle=45): N * M <= 1080 keeps
  //    facet count bounded so full part boolean finishes quickly and strictly manifold (never hanging > 180 s).
  for (const mode of ['raised', 'cut']) {
    const t0 = performance.now();
    const res = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 15 },
        { id: 'c', kind: 'extrude', sketch: 'sk', height: 60 },
        { id: 'kn', kind: 'face-knurl', target: 'c', face: 'c.side0', pattern: 'diamond', mode, count: 96, depth: 0.3, helixAngle: 45 },
      ],
    });
    const elapsedMs = performance.now() - t0;
    const out = res.outputs.find(o => o.id === 'kn');
    assert.ok(out, `tall 96T 45° ${mode}: missing output`);
    const chk = checkBrep(out.brep, { strict: true });
    assert.equal(chk.valid, true, `tall 96T 45° ${mode}: strict B-Rep failed: ${chk.issues.join('; ')}`);
    assert.deepEqual(chk.issues, []);
    assert.equal(out.brep.shells.length, 1);
    assert.equal(out.brep.shells[0].closed, true);
    assert.ok(elapsedMs < 15_000, `tall 96T 45° ${mode}: expected bounded runtime < 15s, took ${elapsedMs.toFixed(0)}ms`);
  }
});
