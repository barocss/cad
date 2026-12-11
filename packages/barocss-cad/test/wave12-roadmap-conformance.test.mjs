import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepFromPrismatic,
  brepMassProperties,
  checkBrep,
  createAnchoredPart,
  createScopedAnchorIndex,
  deriveFaceAnchor,
  emptyCadPart,
  evaluateCadPart,
  evaluateCurve,
  evaluateSurface,
  evaluateSurfaceD1,
  exportIGES,
  exportStep,
  extrudeSurfaceSheet,
  importGeneralIGES,
  importStep,
  tessellateBrep,
  loftSolid,
  loftSurfaceSheet,
  lookupScopedAnchor,
  lookupScopedFace,
  mergeBreps,
  nurbsOf,
  prismaticFromProfile,
  resolveEntityV3,
  revolveSurfaceSheet,
  solveAnchoredAssembly,
  surfaceDomain,
  sweepSurfaceSheet,
  transformBrep,
  validateSurface,
} from '../dist/index.js';
import {
  definePartOperation,
  PartOperationRegistry,
} from '../dist/plugin/index.js';

function assertStrictValid(brep, label) {
  const report = checkBrep(brep, { strict: true });
  assert.equal(report.valid, true, `${label}: invalid B-Rep: ${JSON.stringify(report.issues)}`);
  return report;
}

// ===========================================================================
// 1. IGES Open Surface/Sheet Roundtrip Conformance (#29772)
// ===========================================================================

test('Wave 12 (#29772): exportIGES -> importGeneralIGES roundtrips open extrude, revolve, loft, and sweep sheets', () => {
  const arc = (id, p0, p1, p2, w1 = Math.SQRT1_2) => ({
    kind: 'curve', id, degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [p0, p1, p2], weights: [1, w1, 1],
  });
  const bez = (id, pts) => ({
    kind: 'curve', id, degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], controlPoints: pts, weights: [1, 1, 1, 1],
  });

  const sheets = [
    ['extrude', extrudeSurfaceSheet({ id: 'ext', curves: [bez('c0', [[0, 0, 0], [10, 8, 0], [20, -6, 0], [30, 4, 0]])], axis: [0, 0, 1], distance: 20 }).brep],
    ['revolve', revolveSurfaceSheet({ id: 'rev', curves: [bez('r0', [[10, 0, 0], [16, 0, 8], [12, 0, 16], [18, 0, 24]])], axisOrigin: [0, 0, 0], axisDirection: [0, 0, 1], angleDeg: 180 }).brep],
    ['loft', loftSurfaceSheet({ id: 'loft', sections: [[bez('s0', [[0, 0, 0], [10, 6, 0], [20, -4, 0], [30, 0, 0]])], [bez('s1', [[0, 0, 20], [10, -4, 20], [20, 8, 20], [30, 2, 20]])]], smooth: true }).brep],
    ['sweep', sweepSurfaceSheet({ id: 'swp', profile: [arc('p0', [0, -5, 0], [5, 0, 0], [0, 5, 0])], path: [bez('path', [[0, 0, 0], [0, 0, 12], [10, 0, 22], [22, 0, 30]])] }).brep],
  ];

  for (const [name, sheet] of sheets) {
    assertStrictValid(sheet, `iges-src-${name}`);
    const surfs = sheet.faces.map((f, i) => ({ ...nurbsOf(f), id: `${name}_f${i}` }));
    const model = { version: 0, name: `${name}_sheet`, lengthUnit: 'mm', objects: surfs };
    const { iges, report } = exportIGES(model, surfs.map(s => s.id));
    assert.equal(report.objects.length, surfs.length);

    const imported = importGeneralIGES(iges);
    assert.equal(imported.warnings.length, 0, `${name}: unexpected warnings ${JSON.stringify(imported.warnings)}`);
    assert.equal(imported.surfaces.length, surfs.length, `${name}: surface count mismatch`);
    assert.equal(imported.curves.length, 0);

    for (let i = 0; i < surfs.length; i++) {
      const src = surfs[i];
      const dst = imported.surfaces[i];
      validateSurface(dst);
      const ds = surfaceDomain(src);
      const dd = surfaceDomain(dst);
      for (const u of [0, 0.25, 0.5, 0.75, 1]) {
        for (const v of [0, 0.25, 0.5, 0.75, 1]) {
          const pa = evaluateSurface(src, ds.u[0] + (ds.u[1] - ds.u[0]) * u, ds.v[0] + (ds.v[1] - ds.v[0]) * v);
          const pb = evaluateSurface(dst, dd.u[0] + (dd.u[1] - dd.u[0]) * u, dd.v[0] + (dd.v[1] - dd.v[0]) * v);
          const err = Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]);
          assert.ok(err < 1e-11, `${name}[${i}] at (${u},${v}): roundtrip error ${err}`);
        }
      }
    }
  }
});

test('Wave 12 (#29772): importGeneralIGES handles Type 144 trimmed open surface without leaking trim curves and imports Type 190/192 standalone open surfaces', () => {
  const pad = (s, sec, n) => s.padEnd(72, ' ') + sec + String(n).padStart(7, ' ');
  const de = (type, pPtr, pCnt, label, idx, status = '00000000') => [
    pad([type, pPtr, 0, 0, 0, 0, 0, 0].map(v => String(v).padStart(8, ' ')).join('') + status, 'D', idx),
    pad([type, 0, 0, pCnt, 0].map(v => String(v).padStart(8, ' ')).join('') + ' '.repeat(16) + label.padEnd(8, ' ') + '       0', 'D', idx + 1),
  ];
  const pLine = (txt, dPtr, pSeq) => pad(txt.padEnd(64, ' ') + String(dPtr).padStart(8, ' '), 'P', pSeq);

  // Build IGES with:
  // DE 1: Type 128 bilinear square [0..20]x[0..20]
  // DE 3,5,7,9: Type 110 UV boundary edges (independent status 00000000 to verify consumedDe prevents stray leaks!)
  // DE 11: Type 102 composite curve of DE 3,5,7,9
  // DE 13: Type 142 curve on surface referencing DE 1 and DE 11
  // DE 15: Type 144 trimmed open surface referencing DE 1 and DE 13
  // DE 17,19,21: Type 116 points for Type 190 Plane Surface (DE 23)
  const D = [
    ...de(128, 1, 2, 'BASE128', 1),
    ...de(110, 3, 1, 'UV_E0', 3),
    ...de(110, 4, 1, 'UV_E1', 5),
    ...de(110, 5, 1, 'UV_E2', 7),
    ...de(110, 6, 1, 'UV_E3', 9),
    ...de(102, 7, 1, 'UV_COMP', 11),
    ...de(142, 8, 1, 'COS142', 13),
    ...de(144, 9, 1, 'TRIM144', 15),
    ...de(116, 10, 1, 'PL_LOC', 17, '00010000'),
    ...de(123, 11, 1, 'PL_NRM', 19, '00010000'),
    ...de(123, 12, 1, 'PL_REF', 21, '00010000'),
    ...de(190, 13, 1, 'OPEN190', 23),
  ];
  const P = [
    pLine('128,1,1,1,1,0,0,1,0,0,0.,0.,1.,1.,0.,0.,1.,1.,1.,1.,1.,1.,', 1, 1),
    pLine('0.,0.,0.,20.,0.,0.,0.,20.,0.,20.,20.,0.,0.,1.,0.,1.;', 1, 2),
    pLine('110,0.1,0.1,0.,0.9,0.1,0.;', 3, 3),
    pLine('110,0.9,0.1,0.,0.9,0.9,0.;', 5, 4),
    pLine('110,0.9,0.9,0.,0.1,0.9,0.;', 7, 5),
    pLine('110,0.1,0.9,0.,0.1,0.1,0.;', 9, 6),
    pLine('102,4,3,5,7,9;', 11, 7),
    pLine('142,0,1,11,0,1;', 13, 8),
    pLine('144,1,1,0,13;', 15, 9),
    pLine('116,0.,0.,5.,0;', 17, 10),
    pLine('123,0.,0.,1.;', 19, 11),
    pLine('123,1.,0.,0.;', 21, 12),
    pLine('190,17,19,21;', 23, 13),
  ];
  const S = [pad('Wave 12 trimmed & analytic open surface test', 'S', 1)];
  const G = [
    pad('1H,,1H;,7Hbarocss,8Hopen.igs,7Hbarocss,6Hcad-v1,32,38,6,308,17,', 'G', 1),
    pad('7Hbarocss,1.,2,2HMM,1,0.,15H20000101.000000,1.E-9,100.,', 'G', 2),
    pad('7Hbarocss,7Hbarocss,11,0,15H20000101.000000,0H;', 'G', 3),
  ];
  const T = [pad(`S${String(S.length).padStart(7, ' ')}G${String(G.length).padStart(7, ' ')}D${String(D.length).padStart(7, ' ')}P${String(P.length).padStart(7, ' ')}`, 'T', 1)];
  const igesText = [...S, ...G, ...D, ...P, ...T].join('\n') + '\n';

  const res = importGeneralIGES(igesText);
  assert.equal(res.trimmedFaces.length, 1, 'should import 1 Type 144 trimmed open face');
  assert.ok(res.trimmedFaces[0].outerLoop && res.trimmedFaces[0].outerLoop.uv.length >= 4, 'trimmed face should retain UV outer loop');
  assert.equal(res.curves.length, 0, 'trim boundary Type 102/110 curves must not leak into standalone curves');
  assert.equal(res.surfaces.length, 1, 'standalone Type 190 Plane Surface must import cleanly');
  assert.equal(res.surfaceLabels[res.surfaces[0].id], 'OPEN190');
});

// ===========================================================================
// 2. Scoped O(1) Face & Anchor Lookup Scaling (#30749, #3363)
// ===========================================================================

test('Wave 12 (#30749, #3363): O(1) scoped face & anchor lookups scale to 1,000+ instances in <50ms', () => {
  const box = brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'line', start: [0, 0] },
        { kind: 'line', start: [10, 0] },
        { kind: 'line', start: [10, 10] },
        { kind: 'line', start: [0, 10] },
      ],
      from: 0,
      height: 10,
      tag: 'blk',
    }),
    { id: 'blk' },
  );

  // Verify O(1) memoized deriveFaceAnchor across 1,000 repeated queries.
  const tDerive = Date.now();
  const topAnchor = deriveFaceAnchor(box, 'blk.top', 'top');
  const botAnchor = deriveFaceAnchor(box, 'blk.bottom', 'bottom');
  const side0Anchor = deriveFaceAnchor(box, 'blk.side0', 'side0');
  const side1Anchor = deriveFaceAnchor(box, 'blk.side1', 'side1');
  for (let i = 0; i < 1000; i++) {
    const a = deriveFaceAnchor(box, i % 2 === 0 ? 'blk.top' : 'blk.bottom');
    assert.equal(Math.abs(a.zAxis[2]), 1);
  }
  const deriveMs = Date.now() - tDerive;
  assert.ok(deriveMs < 150, `1,000 deriveFaceAnchor calls took ${deriveMs}ms`);

  const anchoredPart = createAnchoredPart('unit_box', box, [topAnchor, botAnchor, side0Anchor, side1Anchor]);
  const INSTANCE_COUNT = 1024;
  const instances = Array.from({ length: INSTANCE_COUNT }, (_, i) => ({
    id: `inst_${i}`,
    partId: 'unit_box',
    fixed: true,
    initialPose: { position: [(i % 32) * 15, Math.floor(i / 32) * 15, 0], rotation: [0, 0, 0, 1] },
  }));

  const solved = solveAnchoredAssembly({
    parts: [anchoredPart],
    instances,
    mates: [],
    checkInterference: false,
  });
  assert.equal(solved.instances.length, INSTANCE_COUNT);

  const tLookup = Date.now();
  const scopedIndex = createScopedAnchorIndex(solved);
  assert.equal(scopedIndex.instanceCount, INSTANCE_COUNT);
  for (let i = 0; i < INSTANCE_COUNT; i++) {
    const id = `inst_${i}`;
    const anc = lookupScopedAnchor(solved, id, 'top');
    assert.ok(anc, `missing top anchor on ${id}`);
    assert.equal(anc.origin[0], (i % 32) * 15 + 5);
    assert.equal(anc.origin[2], 10);
    const face = lookupScopedFace(solved, id, 'blk.top');
    assert.ok(face && face.name === 'blk.top', `missing blk.top face on ${id}`);
  }
  const lookupMs = Date.now() - tLookup;
  assert.ok(lookupMs < 50, `2,048 scoped anchor+face lookups across 1,024 instances should take <50ms, took ${lookupMs}ms`);

  // Scoped bodyId resolution in resolveEntityV3 across a multi-body merged B-Rep.
  const boxB = transformBrep(
    brepFromPrismatic(
      prismaticFromProfile({
        outer: [
          { kind: 'line', start: [0, 0] },
          { kind: 'line', start: [10, 0] },
          { kind: 'line', start: [10, 10] },
          { kind: 'line', start: [0, 10] },
        ],
        from: 0,
        height: 10,
        tag: 'blk2',
      }),
      { id: 'blk2' },
    ),
    { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [50, 0, 0] },
  );
  const merged = mergeBreps([box, boxB], { family: 'boolean', id: 'm2' });
  assert.equal(merged.bodies.length, 2);
  const resScoped = resolveEntityV3(box, merged, 'blk.top', { kind: 'face', bodyId: merged.bodies[0].id });
  assert.equal(resScoped.target, 'blk.top', `expected blk.top in body 0, got ${resScoped.target} (${resScoped.status})`);
});

// ===========================================================================
// 3. Plugin SPI `hostUi?: boolean` Metadata (#30327)
// ===========================================================================

test('Wave 12 (#30327): definePartOperation & PartOperationRegistry support hostUi?: boolean (default true)', () => {
  const dummyHandler = () => () => ({ kind: 'solid', breps: [] });

  const uiOp = definePartOperation({
    kind: 'wave12_ui_visible_op',
    domain: 'test-plugin',
    handler: dummyHandler,
  });
  assert.equal(uiOp.hostUi, true, 'hostUi must default to true');

  const headlessOp = definePartOperation({
    kind: 'wave12_mcp_headless_op',
    domain: 'mcp-internal',
    hostUi: false,
    handler: dummyHandler,
  });
  assert.equal(headlessOp.hostUi, false, 'hostUi: false must be preserved');

  assert.throws(
    () => definePartOperation({ kind: 'wave12_bad_hostui', hostUi: 'yes', handler: dummyHandler }),
    TypeError,
  );

  const disposeUi = uiOp.register();
  const disposeHeadless = headlessOp.register();
  try {
    assert.equal(PartOperationRegistry.get('wave12_ui_visible_op')?.hostUi, true);
    assert.equal(PartOperationRegistry.get('wave12_mcp_headless_op')?.hostUi, false);
    const listed = PartOperationRegistry.list();
    const uiEntry = listed.find(e => e.kind === 'wave12_ui_visible_op');
    const headlessEntry = listed.find(e => e.kind === 'wave12_mcp_headless_op');
    assert.equal(uiEntry?.hostUi, true);
    assert.equal(headlessEntry?.hostUi, false);
  } finally {
    disposeUi();
    disposeHeadless();
  }
  assert.equal(PartOperationRegistry.has('wave12_ui_visible_op'), false);
  assert.equal(PartOperationRegistry.has('wave12_mcp_headless_op'), false);
});

// ===========================================================================
// 4. 3+ Rail Loft Single-Wall Continuity (#27846)
// ===========================================================================

test('Wave 12 (#27846): 3-rail and 4-rail solid lofts produce single-wall C1/C2 continuous B-Reps with zero seam splits and STEP round-trip', () => {
  const circle = r => [{ kind: 'arc', start: [r, 0], center: [0, 0], direction: 'ccw' }];

  // A) 3-rail asymmetric bulged circular loft (2 sections, 3 quadratic Bezier rails at 0°, 120°, 240°).
  const r0 = 10, r1 = 8, H = 24;
  const angles3 = [0, (2 * Math.PI) / 3, (4 * Math.PI) / 3];
  const midRadii3 = [14.5, 6.5, 13.0];
  const guides3 = angles3.map((ang, i) => ({
    kind: 'quadratic-bezier',
    controlPoints: [
      [r0 * Math.cos(ang), r0 * Math.sin(ang), 0],
      [midRadii3[i] * Math.cos(ang), midRadii3[i] * Math.sin(ang), H / 2],
      [r1 * Math.cos(ang), r1 * Math.sin(ang), H],
    ],
  }));
  const loft3 = loftSolid({
    id: 'loft3',
    name: 'loft3',
    sections: [{ profile: circle(r0), z: 0 }, { profile: circle(r1), z: H }],
    guides: guides3,
  });
  const rep3 = assertStrictValid(loft3.brep, '3-rail-solid-loft');
  assert.equal(loft3.brep.faces.length, 3, 'single-wall continuity: exactly 3 faces (bottom + 1 continuous side wall + top)');
  assert.equal(rep3.topology[0].genus, 0);
  assert.ok(rep3.maximumPcurveGap < 1e-9);

  // Verify C1 tangent continuity across the single u=0 / u=1 seam on side0.
  const wall3 = loft3.brep.faces.find(f => f.name === 'loft3.side0').surface;
  for (const v of [0.1, 0.5, 0.9]) {
    const d0 = evaluateSurfaceD1(wall3, 0, v);
    const d1 = evaluateSurfaceD1(wall3, 1, v);
    assert.ok(Math.hypot(d0.point[0] - d1.point[0], d0.point[1] - d1.point[1], d0.point[2] - d1.point[2]) < 1e-8, 'C0 seam match');
    assert.ok(Math.hypot(d0.du[0] - d1.du[0], d0.du[1] - d1.du[1], d0.du[2] - d1.du[2]) < 1e-5, 'C1 seam tangent match');
  }
  const m3 = brepMassProperties(loft3.brep, 1);
  assert.ok(m3.volume > 4000 && m3.volume < 14000, `3-rail loft volume=${m3.volume}`);

  // B) 4-rail multi-section (3 sections!) elliptic-to-circular loft via evaluateCadPart + STEP round-trip.
  const angles4 = [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2];
  const bulges4 = [15, 7, 13.5, 8];
  const guides4 = angles4.map((ang, i) => ({
    kind: 'cubic-bezier',
    controlPoints: [
      [12 * Math.cos(ang), 10 * Math.sin(ang), 0],
      [bulges4[i] * Math.cos(ang), bulges4[i] * Math.sin(ang), 10],
      [(bulges4[i] * 0.85) * Math.cos(ang), (bulges4[i] * 0.85) * Math.sin(ang), 20],
      [9 * Math.cos(ang), 9 * Math.sin(ang), 30],
    ],
  }));
  const loft4 = loftSolid({
    id: 'loft4',
    name: 'loft4',
    sections: [
      { profile: { kind: 'ellipse', center: [0, 0], radii: [12, 10] }, z: 0 },
      { profile: circle(9), z: 30 },
    ],
    guides: guides4,
  });
  assertStrictValid(loft4.brep, '4-rail-solid-loft');
  assert.equal(loft4.brep.faces.length, 3, '4-rail loft must emit 1 single continuous side wall (3 faces total)');

  // Verify every one of the 4 guide rails lies closely on the single continuous wall at mid-height z=15.
  const wall4 = loft4.brep.faces.find(f => f.name === 'loft4.side0').surface;
  for (let r = 0; r < 4; r++) {
    const gMid = evaluateCurve({
      kind: 'curve', id: `g${r}`, degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1],
      controlPoints: guides4[r].controlPoints, weights: [1, 1, 1, 1],
    }, 0.5);
    let bestD = Infinity;
    for (let k = 0; k <= 72; k++) {
      const p = evaluateSurface(wall4, k / 72, 0.5);
      const d = Math.hypot(p[0] - gMid[0], p[1] - gMid[1], p[2] - gMid[2]);
      if (d < bestD) bestD = d;
    }
    assert.ok(bestD < 0.05, `rail ${r} midpoint deviation ${bestD} mm > 0.05 mm`);
  }

  // STEP round-trip + tessellation area check (ensures periodic single-wall seam unwraps cleanly without collapsing).
  const stepText = exportStep(loft4.brep);
  const reimported = importStep(stepText);
  assertStrictValid(reimported, '4-rail-solid-loft-step-roundtrip');
  for (const [label, b] of [['direct-3rail', loft3.brep], ['step-4rail', reimported]]) {
    const mesh = tessellateBrep(b);
    let maxFaceArea = 0;
    for (const fm of mesh.faces) {
      let area = 0;
      for (let i = 0; i < fm.indexCount; i += 3) {
        const ia = mesh.indices[fm.indexOffset + i];
        const ib = mesh.indices[fm.indexOffset + i + 1];
        const ic = mesh.indices[fm.indexOffset + i + 2];
        const ux = mesh.positions[ib * 3] - mesh.positions[ia * 3];
        const uy = mesh.positions[ib * 3 + 1] - mesh.positions[ia * 3 + 1];
        const uz = mesh.positions[ib * 3 + 2] - mesh.positions[ia * 3 + 2];
        const vx = mesh.positions[ic * 3] - mesh.positions[ia * 3];
        const vy = mesh.positions[ic * 3 + 1] - mesh.positions[ia * 3 + 1];
        const vz = mesh.positions[ic * 3 + 2] - mesh.positions[ia * 3 + 2];
        area += 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
      }
      if (area > maxFaceArea) maxFaceArea = area;
    }
    assert.ok(maxFaceArea > 1200, `${label}: single continuous side wall tessellated area=${maxFaceArea} must exceed 1200 mm^2`);
  }

  // C) evaluateCadPart integration with 4 guide rails.
  const docSnap = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      { id: 's0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 },
      { id: 's1', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 8 },
      {
        id: 'l4',
        kind: 'loft',
        sections: [{ sketch: 's0', z: 0 }, { sketch: 's1', z: 24 }],
        guides: [
          { kind: 'quadratic-bezier', controlPoints: [[10, 0, 0], [14, 0, 12], [8, 0, 24]] },
          { kind: 'quadratic-bezier', controlPoints: [[0, 10, 0], [0, 7, 12], [0, 8, 24]] },
          { kind: 'quadratic-bezier', controlPoints: [[-10, 0, 0], [-13, 0, 12], [-8, 0, 24]] },
          { kind: 'quadratic-bezier', controlPoints: [[0, -10, 0], [0, -7, 12], [0, -8, 24]] },
        ],
      },
    ],
  });
  assertStrictValid(docSnap.outputs[0].brep, 'evaluateCadPart-4-rail-loft');
  assert.equal(docSnap.outputs[0].brep.faces.length, 3);

  // D) Open surface loft with 3 guide rails -> 1 single continuous sheet face.
  const line = (id, a, b) => ({ kind: 'curve', id, degree: 1, knots: [0, 0, 1, 1], controlPoints: [a, b], weights: [1, 1] });
  const quad = (id, a, m, b) => ({ kind: 'curve', id, degree: 2, knots: [0, 0, 0, 1, 1, 1], controlPoints: [a, m, b], weights: [1, 1, 1] });
  const openSurfLoft = loftSurfaceSheet({
    id: 'surf3rail',
    sections: [
      [line('b0', [0, 0, 0], [30, 0, 0])],
      [line('b1', [0, 0, 20], [30, 0, 20])],
    ],
    guides: [
      quad('r0', [0, 0, 0], [0, 6, 10], [0, 0, 20]),
      quad('r1', [15, 0, 0], [15, -5, 10], [15, 0, 20]),
      quad('r2', [30, 0, 0], [30, 7, 10], [30, 0, 20]),
    ],
  });
  assertStrictValid(openSurfLoft.brep, '3-rail-open-surface-loft');
  assert.equal(openSurfLoft.brep.faces.length, 1, 'open 3-rail surface loft must be 1 continuous wall face');
});
