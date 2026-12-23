import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  brepMassProperties,
  checkBrep,
  exportIGES,
  extrudeProfileWithHoles,
  importGeneralIGES,
  importGeneralIGESAsBrep,
  isIGESGeneralError,
  IGES_GENERAL_IMPORTER_VERSION,
  evaluateCurve,
  evaluateSurface,
  curveDomain,
} from '../dist/index.js';

function pad8(n) {
  return String(n).padStart(8, ' ');
}

/** Assemble a valid fixed-80-column IGES 5.3 ASCII file from structured entity descriptors. */
function buildIgesFile({ unitFlag = 2, product = 'EXTERNAL_CAD', entities }) {
  const lines = [];
  const rec = (body, sec, seq) => body.padEnd(72, ' ') + sec + String(seq).padStart(7, ' ');

  lines.push(rec('External CAD IGES 5.3 Conformance Sample', 'S', 1));

  const gText = `1H,,1H;,${product.length}H${product},10Hsample.igs,9HExternal,4H2026,32,38,6,308,15,${product.length}H${product},1.0,${unitFlag},2HMM,1,0.001,15H20261211.000000,0.0001,1000.0,6HAuthor,3HOrg,11,0,15H20261211.000000;`;
  const gLines = [];
  for (let i = 0; i < gText.length; i += 72) {
    gLines.push(rec(gText.slice(i, i + 72), 'G', gLines.length + 1));
  }
  lines.push(...gLines);

  const dLines = [];
  const pLines = [];
  let pSeq = 1;

  for (let idx = 0; idx < entities.length; idx++) {
    const e = entities[idx];
    const dePtr = idx * 2 + 1;
    const pStart = pSeq;
    const paramStr = `${e.type},${e.params.join(',')};`;
    const chunks = [];
    for (let c = 0; c < paramStr.length; c += 64) {
      chunks.push(paramStr.slice(c, c + 64));
    }
    for (const chunk of chunks) {
      pLines.push(chunk.padEnd(64, ' ') + pad8(dePtr) + 'P' + String(pSeq).padStart(7, ' '));
      pSeq++;
    }
    const status = String(e.status ?? '00000000').padStart(8, '0');
    const transform = e.transform ?? 0;
    const form = e.form ?? 0;
    const label = String(e.label ?? '').slice(0, 8).padStart(8, ' ');
    const d1 = pad8(e.type) + pad8(pStart) + pad8(0) + pad8(0) + pad8(0) + pad8(0) + pad8(transform) + pad8(0) + status;
    const d2 = pad8(e.type) + pad8(0) + pad8(0) + pad8(chunks.length) + pad8(form) + pad8(0) + pad8(0) + label + pad8(0);
    dLines.push(rec(d1, 'D', dePtr));
    dLines.push(rec(d2, 'D', dePtr + 1));
  }

  lines.push(...dLines, ...pLines);
  const tBody = `S${String(1).padStart(7, '0')}G${String(gLines.length).padStart(7, '0')}D${String(dLines.length).padStart(7, '0')}P${String(pLines.length).padStart(7, '0')}`;
  lines.push(rec(tBody, 'T', 1));
  return lines.join('\n') + '\n';
}

test('importGeneralIGES scales inches to mm, applies Type 124 transforms, and converts 110/100/102/122/120 entities', () => {
  // Entity DE pointers:
  // DE 1: Type 124 (90° CCW rotation about Z + translate (10, 0, 2) in inches)
  // DE 3: Type 110 Line from (0,0,0) to (2,0,0) in inches, transformed by DE 1 -> (254, 0, 50.8) to (254, 50.8, 50.8) mm
  // DE 5: Type 100 Quarter Circular Arc radius 1 in (centered at 0,0, z=0) from (1,0) to (0,1)
  // DE 7: Type 122 Tabulated Cylinder extruding DE 5 by +2 in along Z
  const iges = buildIgesFile({
    unitFlag: 1, // inches -> 25.4 mm
    entities: [
      { type: 124, params: [0, -1, 0, 10, 1, 0, 0, 0, 0, 0, 1, 2], label: 'XF_ROT' },
      { type: 110, params: [0, 0, 0, 2, 0, 0], transform: 1, label: 'LINE1' },
      { type: 100, params: [0, 0, 0, 1, 0, 0, 1], label: 'ARC1' },
      { type: 122, params: [5, 1, 0, 2], label: 'TABCYL1' },
    ],
  });

  const res = importGeneralIGES(iges, { idPrefix: 'ext' });
  assert.equal(res.contract, IGES_GENERAL_IMPORTER_VERSION);
  assert.equal(res.generalIGESConformance, true);
  assert.equal(res.units, 'in');
  assert.ok(Math.abs(res.scaleToMM - 25.4) < 1e-9);
  assert.equal(res.curves.length, 2);
  assert.equal(res.surfaces.length, 1);

  // Verify transformed line endpoints (mm)
  const line = res.curves[0];
  const [t0, t1] = curveDomain(line);
  const p0 = evaluateCurve(line, t0);
  const p1 = evaluateCurve(line, t1);
  assert.ok(Math.abs(p0[0] - 254) < 1e-6);
  assert.ok(Math.abs(p0[1] - 0) < 1e-6);
  assert.ok(Math.abs(p0[2] - 50.8) < 1e-6);
  assert.ok(Math.abs(p1[0] - 254) < 1e-6);
  assert.ok(Math.abs(p1[1] - 50.8) < 1e-6);

  // Verify circular arc midpoint lies at radius 25.4 mm
  const arc = res.curves[1];
  const [a0, a1] = curveDomain(arc);
  const mid = evaluateCurve(arc, (a0 + a1) / 2);
  assert.ok(Math.abs(Math.hypot(mid[0], mid[1]) - 25.4) < 1e-5);

  // Verify tabulated cylinder top point at Z = 50.8 mm
  const tab = res.surfaces[0];
  const topPt = evaluateSurface(tab, 0, 1);
  assert.ok(Math.abs(topPt[0] - 25.4) < 1e-5);
  assert.ok(Math.abs(topPt[2] - 50.8) < 1e-5);
});

test('importGeneralIGES parses Type 144 Trimmed Parametric Surface with Type 142 outer boundary and inner circular hole', () => {
  // Base 60x40 mm planar B-spline surface (Type 128) on [0,60] x [0,40]
  // DE 1: Type 128 base surface (U in [0,60], V in [0,40])
  // DE 3..9: 4x Type 110 lines forming outer UV boundary [5,5]->[55,5]->[55,35]->[5,35]->[5,5]
  // DE 11: Type 102 composite outer UV curve
  // DE 13: Type 142 outer Curve on Parametric Surface
  // DE 15: Type 100 full circle hole centered at (30,20), radius 6 in UV
  // DE 17: Type 142 inner hole Curve on Parametric Surface
  // DE 19: Type 144 Trimmed Parametric Surface (PTS=1, N1=1, N2=1, PTO=13, PTI=17)
  const iges = buildIgesFile({
    unitFlag: 2, // mm
    entities: [
      {
        type: 128,
        status: '00010000',
        params: [
          1, 1, 1, 1, 0, 0, 1, 0, 0,
          0, 0, 60, 60,
          0, 0, 40, 40,
          1, 1, 1, 1,
          0, 0, 0, 60, 0, 0,
          0, 40, 0, 60, 40, 0,
          0, 60, 0, 40,
        ],
      },
      { type: 110, status: '00010000', params: [5, 5, 0, 55, 5, 0] },
      { type: 110, status: '00010000', params: [55, 5, 0, 55, 35, 0] },
      { type: 110, status: '00010000', params: [55, 35, 0, 5, 35, 0] },
      { type: 110, status: '00010000', params: [5, 35, 0, 5, 5, 0] },
      { type: 102, status: '00010000', params: [4, 3, 5, 7, 9] },
      { type: 142, status: '00010000', params: [0, 1, 11, 0, 1] },
      { type: 100, status: '00010000', params: [0, 30, 20, 36, 20, 36, 20] },
      { type: 142, status: '00010000', params: [0, 1, 15, 0, 1] },
      { type: 144, params: [1, 1, 1, 13, 17], label: 'PLATE_TF' },
    ],
  });

  const res = importGeneralIGES(iges, { idPrefix: 'trim' });
  assert.equal(res.trimmedFaces.length, 1);
  const tf = res.trimmedFaces[0];
  assert.equal(tf.label, 'PLATE_TF');
  assert.ok(tf.outerLoop !== null);
  assert.equal(tf.outerLoop.keep, 'inside');
  assert.equal(tf.outerLoop.uv.length, 4);
  assert.equal(tf.innerLoops.length, 1);
  assert.equal(tf.innerLoops[0].keep, 'outside');
  assert.ok(tf.innerLoops[0].uv.length >= 16);
  // Check hole UV loop is centered near (30, 20) with radius ~6
  for (const [u, v] of tf.innerLoops[0].uv) {
    assert.ok(Math.abs(Math.hypot(u - 30, v - 20) - 6) < 0.05);
  }
});

test('importGeneralIGES parses Type 186 MSBO solid box (502/504/508/510/514/186 + 190 Plane Surfaces) with Euler V-E+F=2', () => {
  // Build a 20x10x5 mm box MSBO:
  // DE 1: Type 502 Vertex List (8 vertices)
  // DE 3: Type 504 Edge List (12 edges referencing DE 1)
  // DE 5..27: 6 faces, each has (116 point, 123 normal, 190 plane, 508 loop, 510 face)
  const verts = [
    0, 0, 0,   20, 0, 0,   20, 10, 0,   0, 10, 0,
    0, 0, 5,   20, 0, 5,   20, 10, 5,   0, 10, 5,
  ];
  const edgePairs = [
    [1, 2], [2, 3], [3, 4], [4, 1], // bottom 1..4
    [5, 6], [6, 7], [7, 8], [8, 5], // top 5..8
    [1, 5], [2, 6], [3, 7], [4, 8], // vertical 9..12
  ];
  const edgeParams = [12];
  for (const [s, t] of edgePairs) {
    edgeParams.push(0, 1, s, 1, t);
  }
  const entities = [
    { type: 502, status: '00010000', params: [8, ...verts] }, // DE 1
    { type: 504, status: '00010000', params: edgeParams },    // DE 3
  ];

  const faceDefs = [
    { name: 'BOTTOM', loc: [0, 0, 0], norm: [0, 0, -1], edges: [1, 2, 3, 4] },
    { name: 'TOP',    loc: [0, 0, 5], norm: [0, 0, 1],  edges: [5, 6, 7, 8] },
    { name: 'FRONT',  loc: [0, 0, 0], norm: [0, -1, 0], edges: [1, 10, 5, 9] },
    { name: 'BACK',   loc: [0, 10, 0], norm: [0, 1, 0], edges: [3, 12, 7, 11] },
    { name: 'LEFT',   loc: [0, 0, 0], norm: [-1, 0, 0], edges: [4, 9, 8, 12] },
    { name: 'RIGHT',  loc: [20, 0, 0], norm: [1, 0, 0], edges: [2, 11, 6, 10] },
  ];

  const faceDes = [];
  for (const fd of faceDefs) {
    const locDe = entities.length * 2 + 1;
    entities.push({ type: 116, status: '00010000', params: fd.loc });
    const normDe = entities.length * 2 + 1;
    entities.push({ type: 123, status: '00010000', params: fd.norm });
    const planeDe = entities.length * 2 + 1;
    entities.push({ type: 190, status: '00010000', params: [locDe, normDe] });
    const loopDe = entities.length * 2 + 1;
    const loopParams = [fd.edges.length];
    for (const eIdx of fd.edges) loopParams.push(0, 3, eIdx, 1, 0);
    entities.push({ type: 508, status: '00010000', params: loopParams });
    const faceDe = entities.length * 2 + 1;
    entities.push({ type: 510, status: '00010000', params: [planeDe, 1, 1, loopDe], label: fd.name });
    faceDes.push(faceDe);
  }

  const shellDe = entities.length * 2 + 1;
  const shellParams = [faceDes.length];
  for (const fDe of faceDes) shellParams.push(fDe, 1);
  entities.push({ type: 514, status: '00010000', params: shellParams });

  entities.push({ type: 186, params: [shellDe, 1, 0], label: 'BOX_MSBO' });

  const iges = buildIgesFile({ unitFlag: 2, entities });
  const res = importGeneralIGES(iges, { idPrefix: 'msbo' });

  assert.equal(res.solids.length, 1);
  const solid = res.solids[0];
  assert.equal(solid.label, 'BOX_MSBO');
  assert.equal(solid.shellCount, 1);
  assert.equal(solid.faceCount, 6);
  assert.equal(solid.loopCount, 6);
  assert.equal(solid.edgeCount, 12);
  assert.equal(solid.vertexCount, 8);
  assert.equal(solid.eulerCharacteristic, 2);
  assert.equal(solid.closedShell, true);
  assert.equal(solid.faces.length, 6);
});

test('importGeneralIGES handles >16 entities, reports unsupported entities explicitly, and refuses transform cycles', () => {
  const entities = [];
  for (let i = 0; i < 20; i++) {
    entities.push({ type: 110, params: [i, 0, 0, i + 1, 5, 0], label: `L${i}` });
  }
  entities.push({ type: 212, params: [1, 4, 2, 1, 1, 0, 0, 0, 0, 0, 0, '4HNOTE'] });
  entities.push({ type: 212, params: [1, 4, 2, 1, 1, 0, 0, 0, 0, 0, 0, '4HNOTE'] });

  const iges = buildIgesFile({ unitFlag: 2, entities });
  const res = importGeneralIGES(iges);
  assert.equal(res.curves.length, 20);
  assert.equal(res.skippedEntities['212'], 2);
  assert.ok(res.warnings.some(w => w.code === 'UNSUPPORTED_ENTITY' && w.entityType === 212));

  // Cycle in Type 124 transforms must refuse with TRANSFORM_CYCLE
  const cyclicIges = buildIgesFile({
    unitFlag: 2,
    entities: [
      { type: 124, params: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], transform: 3 },
      { type: 124, params: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], transform: 1 },
      { type: 110, params: [0, 0, 0, 10, 0, 0], transform: 1 },
    ],
  });
  assert.throws(
    () => importGeneralIGES(cyclicIges),
    err => isIGESGeneralError(err) && err.code === 'TRANSFORM_CYCLE',
  );
});

test('importGeneralIGESAsBrep preserves internal void shell volume, disjoint multi-solid bodies, and >72-char Global productName (#5193)', () => {
  const makeCube = (half, id, ox = 0) => extrudeProfileWithHoles({
    id,
    outer: [
      { kind: 'line', start: [ox - half, -half] },
      { kind: 'line', start: [ox + half, -half] },
      { kind: 'line', start: [ox + half, half] },
      { kind: 'line', start: [ox - half, half] },
    ],
    holes: [],
    from: -half,
    height: 2 * half,
  });

  // 1) Hollow 40x40x40 cube with 20x20x20 internal void: true volume = 64,000 - 8,000 = 56,000 mm^3
  const hollow = booleanAnalytic(makeCube(20, 'outer'), makeCube(10, 'void'), 'difference');
  const longName = 'AEROSPACE_TURBINE_HOUSING_PRIMARY_MANIFOLD_ASSEMBLY_REV_2026_QUALIFICATION_BUILD_001';
  const igesOut = exportIGES(hollow, { name: longName });
  const reimp = importGeneralIGESAsBrep(igesOut.iges);
  assert.equal(reimp.valid, true, `reimp invalid: ${JSON.stringify(reimp.issues)}`);
  assert.equal(checkBrep(reimp.brep, { strict: true }).valid, true);
  assert.equal(reimp.brep.bodies.length, 1);
  assert.equal(reimp.brep.bodies[0].kind, 'solid');
  assert.equal(reimp.brep.bodies[0].shells.length, 2);
  const volBefore = brepMassProperties(hollow, 1).volume;
  const volAfter = brepMassProperties(reimp.brep, 1).volume;
  assert.ok(Math.abs(volBefore - 56000) < 1e-3, `volBefore=${volBefore}`);
  assert.ok(Math.abs(volAfter - 56000) < 1e-2, `volAfter=${volAfter} (expected 56000, not 72000)`);

  // 2) >72-char Global Hollerith product name round-trips without corruption
  assert.equal(reimp.iges.productName, longName);
  assert.equal(importGeneralIGES(igesOut.iges).productName, longName);

  // 3) Disjoint 2-solid export re-imports as 2 separate solid bodies with exact combined volume
  const solidA = makeCube(10, 'solidA', 0);
  const solidB = makeCube(10, 'solidB', 50);
  const multi = importGeneralIGESAsBrep(exportIGES([solidA, solidB], { name: 'DISJOINT_TWO_SOLIDS' }).iges);
  assert.equal(checkBrep(multi.brep, { strict: true }).valid, true);
  assert.equal(multi.brep.bodies.length, 2);
  assert.equal(multi.brep.bodies[0].kind, 'solid');
  assert.equal(multi.brep.bodies[1].kind, 'solid');
  const multiVol = brepMassProperties(multi.brep, 1).volume;
  assert.ok(Math.abs(multiVol - 16000) < 1e-2, `multiVol=${multiVol}`);
});
