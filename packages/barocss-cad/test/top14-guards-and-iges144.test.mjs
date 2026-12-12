import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildStepBrepCheckDiagnostic,
  CadPartError,
  checkBrep,
  closestPointOnSurface,
  evaluateCadPart,
  exportIGES,
  exportStep,
  extractFailingEdgeIndices,
  importGeneralIGESAsBrep,
  importIGES,
  importStepWithReport,
  isIGESGeneralError,
} from '../dist/index.js';
import * as api from '../dist/api/index.js';

function pad(s, width, right = false) {
  const str = String(s);
  if (str.length >= width) return str.slice(0, width);
  return right ? ' '.repeat(width - str.length) + str : str + ' '.repeat(width - str.length);
}

/** Build a valid 80-column fixed-width ASCII IGES 5.3 file from entity descriptors. */
function buildIgesFile(entities, unitFlag = 2) {
  const unitName = unitFlag === 1 ? 'IN' : 'MM';
  const lines = [];
  const pushRec = (content, sec, seq) => lines.push(pad(content, 72) + sec + pad(seq, 7, true));

  pushRec('BaroCSS Top-14 IGES 5.3 Test', 'S', 1);
  const gText = `1H,,1H;,12HTop14Iges144,12Htop14.iges,7HBaroCSS,4H0.5,32,38,6,308,15,12HTop14Iges144,1.0,${unitFlag},${unitName.length}H${unitName},1,0.01,15H20261212.160000,0.0001,1000.0,6HTester,7HBaroCSS,11,0,15H20261212.160000;`;
  let gSeq = 0;
  for (let i = 0; i < gText.length; i += 72) pushRec(gText.slice(i, i + 72), 'G', ++gSeq);

  const pLines = [];
  const dLines = [];
  let pSeq = 0;
  for (let i = 0; i < entities.length; i++) {
    const e = entities[i];
    const dePtr = i * 2 + 1;
    const pStart = pSeq + 1;
    const pBody = `${e.type},${e.params.join(',')};`;
    let pCount = 0;
    for (let pos = 0; pos < pBody.length; pos += 64) {
      pSeq++;
      pCount++;
      pLines.push(pad(pBody.slice(pos, pos + 64), 64) + pad(dePtr, 8, true) + 'P' + pad(pSeq, 7, true));
    }
    const xf = e.transform ?? 0;
    const status = e.status ?? '00000000';
    const d1 = pad(e.type, 8, true) + pad(pStart, 8, true) + pad(0, 8, true) + pad(0, 8, true)
      + pad(0, 8, true) + pad(0, 8, true) + pad(xf, 8, true) + pad(0, 8, true) + pad(status, 8);
    const d2 = pad(e.type, 8, true) + pad(0, 8, true) + pad(0, 8, true) + pad(pCount, 8, true)
      + pad(e.form ?? 0, 8, true) + '                ' + pad(e.label ?? '', 8) + pad(0, 8, true);
    dLines.push(d1 + 'D' + pad(dePtr, 7, true));
    dLines.push(d2 + 'D' + pad(dePtr + 1, 7, true));
  }

  for (const d of dLines) lines.push(d);
  for (const p of pLines) lines.push(p);
  const tContent = `S${pad(1, 7, true)}G${pad(gSeq, 7, true)}D${pad(dLines.length, 7, true)}P${pad(pLines.length, 7, true)}`;
  pushRec(tContent, 'T', 1);
  return lines.join('\n') + '\n';
}

test('#30943 refuses external helical thread breaking through thin hollow tube wall with THREAD_WALL_BREAKTHROUGH', () => {
  // Hollow tube: outer radius 5 mm (M10), inner bore radius 4.6 mm (wall = 0.4 mm < M10x1.5 groove depth ~0.81 mm)
  const thinTubeDoc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'sk',
        kind: 'sketch',
        profile: 'circle',
        center: [0, 0],
        radius: 5,
        holes: [[{ kind: 'arc', start: [4.6, 0], center: [0, 0], direction: 'ccw' }]],
      },
      { id: 'tube', kind: 'extrude', sketch: 'sk', height: 12 },
      { id: 'th', kind: 'face-thread', target: 'tube', face: 'tube.side0', pitch: 1.5 },
    ],
  };
  assert.throws(
    () => evaluateCadPart(thinTubeDoc),
    err => {
      assert.ok(err instanceof CadPartError);
      assert.equal(err.code, 'THREAD_WALL_BREAKTHROUGH');
      assert.equal(err.details?.diagnostic?.diagnosticCode, 'THREAD_WALL_BREAKTHROUGH');
      assert.ok(typeof err.details?.diagnostic?.recoveryHint === 'string' && err.details.diagnostic.recoveryHint.length > 10);
      return true;
    },
  );
});

test('#30943 refuses internal helical thread breaking through thin boss outer wall with THREAD_WALL_BREAKTHROUGH', () => {
  // Thin boss: outer radius 4.8 mm, inner tap bore radius 4.25 mm (M10 nominal radius = 5.0 mm > 4.8 mm outer wall!)
  const thinBossDoc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'sk',
        kind: 'sketch',
        profile: 'circle',
        center: [0, 0],
        radius: 4.8,
        holes: [[{ kind: 'arc', start: [4.25, 0], center: [0, 0], direction: 'ccw' }]],
      },
      { id: 'boss', kind: 'extrude', sketch: 'sk', height: 12 },
      { id: 'th', kind: 'face-thread', target: 'boss', face: 'boss.hole0.side0', diameter: 10, pitch: 1.5 },
    ],
  };
  assert.throws(
    () => evaluateCadPart(thinBossDoc),
    err => {
      assert.ok(err instanceof CadPartError);
      assert.equal(err.code, 'THREAD_WALL_BREAKTHROUGH');
      assert.equal(err.details?.diagnostic?.diagnosticCode, 'THREAD_WALL_BREAKTHROUGH');
      assert.ok(typeof err.details?.diagnostic?.recoveryHint === 'string');
      return true;
    },
  );
});

test('cadrs#685 stalled-Newton short-step early exit converges cleanly on pinched/singular NURBS surface', () => {
  // Pinched bilinear/quadratic patch with a collapsed pole at u=0 (all v poles coincide at [0,0,0])
  const pinched = {
    id: 'pinched',
    kind: 'surface',
    degreeU: 2,
    degreeV: 1,
    knotsU: [0, 0, 0, 1, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [
      [[0, 0, 0], [0, 0, 0]],
      [[5, -1, 2], [5, 1, 2]],
      [[10, -4, 0], [10, 4, 0]],
    ],
    weights: [[1, 1], [1, 1], [1, 1]],
  };
  // Query near the singular pinched pole: should exit early instead of spinning all 30 iterations
  const res = closestPointOnSurface(pinched, [-0.5, 0, 0], { seed: [1e-4, 0.5], iterations: 30 });
  assert.ok(Math.abs(res.distance - 0.5) < 1e-6, `distance=${res.distance}`);
  assert.ok(res.iterations < 20, `expected early stalled-Newton exit, took ${res.iterations} iterations`);
});

test('#23218 STEP import checkBrep diagnostics name exact failing edgeIndices capped at 8', () => {
  // Valid box roundtrip returns validation.valid === true and empty failingEdgeIndices
  const boxRes = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
      { id: 'b', kind: 'extrude', sketch: 's', height: 10 },
    ],
  });
  const step = exportStep(boxRes.outputs[0].brep);
  const imported = importStepWithReport(step);
  assert.equal(imported.validation.valid, true);
  assert.deepEqual(imported.validation.failingEdgeIndices, []);
  assert.equal(imported.validation.diagnostic, null);

  // Synthetic report with 12 failing edges must extract sorted unique 0-based indices capped at 8
  const brep = imported.brep;
  assert.ok(brep.edges.length >= 12);
  const syntheticIssues = [11, 9, 2, 7, 0, 10, 4, 6, 8, 1, 3, 5].map(
    idx => `topology: edge ${brep.edges[idx].id} is open (1 coedge)`,
  );
  const indices = extractFailingEdgeIndices(brep, { issues: syntheticIssues });
  assert.deepEqual(indices, [0, 1, 2, 3, 4, 5, 6, 7]);
  const diag = buildStepBrepCheckDiagnostic(brep, {
    valid: false,
    issues: syntheticIssues,
    topology: [],
    maximumVertexGap: 0.1,
    maximumEdgeSurfaceGap: 0,
  });
  assert.equal(diag?.diagnosticCode, 'CHECK_BREP');
  assert.deepEqual(diag?.context?.edgeIndices, [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(diag?.context?.issueCount, 12);
});

test('Top-14 #11 importGeneralIGESAsBrep imports Type 124 transform + Type 142/144 trimmed surface with hole & sews multi-face open sheet', () => {
  assert.equal(api.importGeneralIGESAsBrep, importGeneralIGESAsBrep);

  // Build 2 adjacent planar NURBS patches transformed via Type 124 (90° Z rotation + translate [10, 20, 5])
  // sharing edge x=10 (before transform), where Face 1 is Type 144 trimmed with an inner hole!
  const igesSrc = buildIgesFile([
    // DE 1: Type 124 transform (90° CCW around Z + translate (10, 20, 5))
    { type: 124, params: [0, -1, 0, 10, 1, 0, 0, 20, 0, 0, 1, 5], label: 'XF_90' },
    // DE 3: Type 128 bilinear plane [0..10] x [0..10] at z=0, transformed by DE 1
    {
      type: 128,
      transform: 1,
      params: [1, 1, 1, 1, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, 1, 1, 1, 1, 1, 1, 0, 0, 0, 10, 0, 0, 0, 10, 0, 10, 10, 0, 0, 1, 0, 1],
      label: 'SURF_A',
    },
    // DE 5..11: Outer UV square lines (0,0)->(1,0)->(1,1)->(0,1)->(0,0)
    { type: 110, status: '00010000', params: [0, 0, 0, 1, 0, 0] },
    { type: 110, status: '00010000', params: [1, 0, 0, 1, 1, 0] },
    { type: 110, status: '00010000', params: [1, 1, 0, 0, 1, 0] },
    { type: 110, status: '00010000', params: [0, 1, 0, 0, 0, 0] },
    // DE 13: Type 102 Composite outer UV curve
    { type: 102, status: '00010000', params: [4, 5, 7, 9, 11] },
    // DE 15: Type 142 Outer Curve on Parametric Surface (SPTR=3, BPTR=13)
    { type: 142, status: '00010000', params: [0, 3, 13, 0, 1] },
    // DE 17..23: Inner hole UV square (0.3,0.3)->(0.3,0.7)->(0.7,0.7)->(0.7,0.3)->(0.3,0.3) (CW)
    { type: 110, status: '00010000', params: [0.3, 0.3, 0, 0.3, 0.7, 0] },
    { type: 110, status: '00010000', params: [0.3, 0.7, 0, 0.7, 0.7, 0] },
    { type: 110, status: '00010000', params: [0.7, 0.7, 0, 0.7, 0.3, 0] },
    { type: 110, status: '00010000', params: [0.7, 0.3, 0, 0.3, 0.3, 0] },
    // DE 25: Type 102 Composite inner hole UV curve
    { type: 102, status: '00010000', params: [4, 17, 19, 21, 23] },
    // DE 27: Type 142 Inner Hole Curve on Parametric Surface (SPTR=3, BPTR=25)
    { type: 142, status: '00010000', params: [0, 3, 25, 0, 1] },
    // DE 29: Type 144 Trimmed Parametric Surface (PTS=3, N1=1, N2=1, PTO=15, PTI=27)
    { type: 144, params: [3, 1, 1, 15, 27], label: 'TRIM_HOL' },
    // DE 31: Second adjacent Type 128 bilinear plane [10..20] x [0..10] at z=0, transformed by DE 1
    {
      type: 128,
      transform: 1,
      params: [1, 1, 1, 1, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, 1, 1, 1, 1, 1, 1, 10, 0, 0, 20, 0, 0, 10, 10, 0, 20, 10, 0, 0, 1, 0, 1],
      label: 'SURF_B',
    },
  ]);

  const res = importGeneralIGESAsBrep(igesSrc, { idPrefix: 't14' });
  assert.equal(res.faceCount, 2);
  assert.equal(res.sewnEdgeCount, 1, 'shared edge between Type 144 face and adjacent transformed surface must be sewn');
  assert.equal(res.valid, true, `issues: ${res.issues.join('; ')}`);
  assert.equal(checkBrep(res.brep).valid, true);
  // Trimmed face must carry 2 loops (1 outer + 1 inner hole)
  const trimmedBrepFace = res.brep.faces.find(f => f.name === 'TRIM_HOL');
  assert.ok(trimmedBrepFace && trimmedBrepFace.loops.length === 2);
  // Verify Type 124 transform applied: (0, 0, 0) -> (10, 20, 5)
  assert.ok(res.brep.vertices.some(v => Math.hypot(v.point[0] - 10, v.point[1] - 20, v.point[2] - 5) < 1e-6));

  // Exotic unsupported trim curve (Type 104 conic arc not supported in 142) emits structured IGES_TRIMMED_SURFACE_UNSUPPORTED
  const exoticTrimIges = buildIgesFile([
    {
      type: 128,
      params: [1, 1, 1, 1, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, 1, 1, 1, 1, 1, 1, 0, 0, 0, 10, 0, 0, 0, 10, 0, 10, 10, 0, 0, 1, 0, 1],
    },
    { type: 104, status: '00010000', params: [1, 0, 1, 0, 0, -1, 0, 0, 1, 0, 0] },
    { type: 142, status: '00010000', params: [0, 1, 3, 0, 1] },
    { type: 144, params: [1, 1, 0, 5] },
  ]);
  assert.throws(
    () => importGeneralIGESAsBrep(exoticTrimIges),
    err => {
      assert.ok(isIGESGeneralError(err));
      assert.equal(err.code, 'IGES_TRIMMED_SURFACE_UNSUPPORTED');
      assert.equal(err.details?.diagnostic?.diagnosticCode, 'IGES_TRIMMED_SURFACE_UNSUPPORTED');
      assert.ok(typeof err.details?.diagnostic?.recoveryHint === 'string');
      return true;
    },
  );

  // Strict importIGES also attaches structured IGES_TRIMMED_SURFACE_UNSUPPORTED diagnostic on Type 144
  const exported = exportIGES({
    name: 'strict_iges_test',
    version: 0,
    lengthUnit: 'mm',
    objects: [{
      id: 'p0',
      kind: 'surface',
      degreeU: 1,
      degreeV: 1,
      knotsU: [0, 0, 1, 1],
      knotsV: [0, 0, 1, 1],
      controlPoints: [[[0, 0, 0], [0, 10, 0]], [[10, 0, 0], [10, 10, 0]]],
      weights: [[1, 1], [1, 1]],
    }],
  }, ['p0']).iges;
  const rows = exported.split('\n');
  const dIdx = rows.findIndex(r => r[72] === 'D');
  rows[dIdx] = '     144' + rows[dIdx].slice(8);
  rows[dIdx + 1] = '     144' + rows[dIdx + 1].slice(8);
  assert.throws(
    () => importIGES(rows.join('\n'), { sourceId: 's', modelName: 'm', idPrefix: 'p', maximumEntities: 16, maximumRecords: 8192 }),
    err => {
      assert.equal(err?.code, 'UNSUPPORTED');
      assert.equal(err?.details?.diagnostic?.diagnosticCode, 'IGES_TRIMMED_SURFACE_UNSUPPORTED');
      return true;
    },
  );
});
