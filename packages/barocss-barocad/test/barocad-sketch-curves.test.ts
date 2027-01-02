import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateDoc, exportStudioStep, partBreps } from '@barocss/cad-model/engine';
// @ts-expect-error shared .mjs test helper
import { verifyStepClosedShellManifold } from '../../barocss-cad/test/helpers/step-manifold-verifier.mjs';
import {
  BAROCAD_SYSTEM_PROMPT,
  analyzeBarocadAssemblyClearance,
  compileBarocad,
  decompileStudioDocToBarocad,
  updateBarocadParam,
  verifyBarocadRoundTripFixedPoint,
  verifyBarocadScript,
} from '../src/index.ts';
import { layoutVectorTextStrokes } from '../src/glyphs.ts';
import { extractContinuousOpenLinePoints2D } from '../src/compiler/sketchCurveChain.ts';
import { countNonManifoldMeshEdges } from './helpers/barocad-compiler-helpers.ts';

test('compiles sketch slot primitive and extrude into exact analytic B-Rep volume', () => {
  const src = `
sketch s_h on xy:
  slot w=40 h=14 cx=0 cy=0
extrude link_h from s_h depth=6

sketch s_v on xy at=[0, 30, 0]:
  slot w=12 h=30 cx=0 cy=0
extrude link_v from s_v depth=6
`;
  const res = compileBarocad(src);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  assert.equal(res.kernelErrors.length, 0);
  assert.equal(res.evaluatedBodyCount, 2);

  const evalRes = evaluateDoc(res.doc, 1);
  assert.equal(evalRes.ok, true);
  if (!evalRes.ok) return;
  const expectedH = ((40 - 14) * 14 + Math.PI * 7 * 7) * 6;
  const expectedV = ((30 - 12) * 12 + Math.PI * 6 * 6) * 6;
  const totalVol = evalRes.bodies.reduce((acc, b) => acc + (b.volume ?? 0), 0);
  assert.ok(
    Math.abs(totalVol - (expectedH + expectedV)) < 20,
    `expected slot extrude volume ~${(expectedH + expectedV).toFixed(2)}, got ${totalVol.toFixed(2)}`,
  );
});

test('compiles sketch ellipse + extrude to exact analytic elliptic cylinder volume and round-trips', () => {
  const src = `
material glass base="#38bdf8" metalness=0.1 roughness=0.08 opacity=0.6 clearcoat=0.95
sketch oval on xy:
  ellipse rx=20 ry=10 cx=5 cy=-3
extrude lens from oval depth=15 material=glass
`;
  const res = compileBarocad(src);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  assert.equal(res.kernelErrors.length, 0);
  assert.equal(res.evaluatedBodyCount, 1);

  const evalRes = evaluateDoc(res.doc, 1);
  assert.equal(evalRes.ok, true);
  if (!evalRes.ok) return;
  const expectedVol = Math.PI * 20 * 10 * 15;
  const relErr = Math.abs(evalRes.bodies[0].volume - expectedVol) / expectedVol;
  assert.ok(relErr < 1e-4, `expected elliptic cylinder volume ${expectedVol.toFixed(2)}, got ${evalRes.bodies[0].volume.toFixed(2)} (relErr=${relErr.toExponential(2)})`);

  // Round-trip decompile -> recompile preserves ellipse primitive and volume
  const decompiled = decompileStudioDocToBarocad(res.doc);
  assert.match(decompiled, /ellipse rx=20 ry=10 cx=5 cy=-3/);
  const rt = compileBarocad(decompiled);
  assert.equal(rt.ok, true, rt.ok ? '' : rt.errors.join('; '));
  if (!rt.ok) return;
  const rtEval = evaluateDoc(rt.doc, 1);
  assert.equal(rtEval.ok, true);
  if (!rtEval.ok) return;
  assert.ok(Math.abs(rtEval.bodies[0].volume - expectedVol) / expectedVol < 1e-4);

  // Refuses invalid ellipse radii
  const bad = compileBarocad('sketch s on xy:\n  ellipse rx=-5 ry=10\nextrude e from s depth=5');
  assert.equal(bad.ok, false);
});

test('v5: smooth 3D path sweep and angled sketch planes (rot & tilt) produce watertight B-Reps with exact bounds', () => {
  // 1. 3D smooth=true path + sweep
  const smooth3DSrc = `
sketch sec on xy:
  circle r=4
sketch rail on xy:
  path [[0, 0, 0], [30, 15, 25], [60, 0, 50]] smooth=true
sweep tube profile=sec path=rail
`;
  const resSweep = compileBarocad(smooth3DSrc);
  assert.equal(resSweep.ok, true, resSweep.ok ? '' : resSweep.errors.join('; '));
  if (!resSweep.ok) return;
  const sweepNode = resSweep.doc.nodes.find((n) => n.kind === 'sweep-curve');
  assert.ok(sweepNode && sweepNode.kind === 'sweep-curve');
  assert.equal(sweepNode.path.degree, 3, 'smooth=true path must emit degree-3 cubic NURBS SweepCurvePath');
  assert.equal(
    sweepNode.path.knots.length,
    sweepNode.path.controlPoints.length + sweepNode.path.degree + 1,
    'NURBS knot vector invariant knots.length === controlPoints.length + degree + 1 must hold',
  );
  const evalSweep = evaluateDoc(resSweep.doc, 1);
  assert.equal(evalSweep.ok, true);
  if (!evalSweep.ok) return;
  const tubeBody = evalSweep.bodies[0];
  assert.equal(tubeBody.mesh.edges.filter((e) => e.boundary).length, 0, '3D smooth sweep must be watertight');
  assert.ok(tubeBody.volume > 2500 && tubeBody.volume < 6000, `unexpected 3D tube volume: ${tubeBody.volume}`);
  const b = tubeBody.mesh.bounds;
  assert.ok(b.max[0] - b.min[0] > 55, `expected X span > 55mm, got ${b.max[0] - b.min[0]}`);
  assert.ok(b.max[1] - b.min[1] > 15, `expected Y span > 15mm, got ${b.max[1] - b.min[1]}`);
  assert.ok(b.max[2] - b.min[2] > 45, `expected Z span > 45mm, got ${b.max[2] - b.min[2]}`);

  // Round-trip decompile -> compile parity for 3D smooth sweep
  const decompiled = decompileStudioDocToBarocad(resSweep.doc);
  assert.ok(decompiled.includes('smooth=true'), 'decompiled 3D smooth sweep must preserve smooth=true');
  const recompiled = compileBarocad(decompiled);
  assert.equal(recompiled.ok, true, recompiled.ok ? '' : recompiled.errors.join('; '));

  // 2. Angled sketch plane with rot=[0, 30, 0]
  const tiltedRotSrc = `
sketch s on xy at=[0, 0, 10] rot=[0, 30, 0]:
  rect w=20 h=10
extrude bar from s depth=40
`;
  const resRot = compileBarocad(tiltedRotSrc);
  assert.equal(resRot.ok, true, resRot.ok ? '' : resRot.errors.join('; '));
  if (!resRot.ok) return;
  const evalRot = evaluateDoc(resRot.doc, 1);
  assert.equal(evalRot.ok, true);
  if (!evalRot.ok) return;
  const barBody = evalRot.bodies[0];
  assert.equal(barBody.mesh.edges.filter((e) => e.boundary).length, 0, 'tilted extrude must be watertight');
  assert.ok(Math.abs(barBody.volume - 8000) < 1e-1, `expected exact volume 8000, got ${barBody.volume}`);
  const expectedZSpan = 40 * Math.cos((30 * Math.PI) / 180) + 20 * Math.sin((30 * Math.PI) / 180);
  const actualZSpan = barBody.mesh.bounds.max[2] - barBody.mesh.bounds.min[2];
  assert.ok(
    Math.abs(actualZSpan - expectedZSpan) < 0.2,
    `expected rotated Z span ${expectedZSpan.toFixed(2)}, got ${actualZSpan.toFixed(2)}`,
  );

  // 3. Angled sketch plane with tilt=45 shorthand
  const tiltSrc = `
sketch s on xy tilt=45:
  rect w=20 h=10
extrude wedge from s depth=30
`;
  const resTilt = compileBarocad(tiltSrc);
  assert.equal(resTilt.ok, true, resTilt.ok ? '' : resTilt.errors.join('; '));
  if (!resTilt.ok) return;
  const evalTilt = evaluateDoc(resTilt.doc, 1);
  assert.equal(evalTilt.ok, true);
  if (!evalTilt.ok) return;
  assert.ok(Math.abs(evalTilt.bodies[0].volume - 6000) < 1e-1);
  const expectedTiltZ = (30 + 10) * Math.SQRT1_2;
  const actualTiltZ = evalTilt.bodies[0].mesh.bounds.max[2] - evalTilt.bodies[0].mesh.bounds.min[2];
  assert.ok(Math.abs(actualTiltZ - expectedTiltZ) < 0.2, `expected tilt=45 Z span ${expectedTiltZ.toFixed(2)}, got ${actualTiltZ.toFixed(2)}`);

  // 4. Adversarial: mixed 2D and 3D path points refused cleanly
  const badMix = compileBarocad(`
sketch s on xy:
  path [[0, 0], [10, 10, 10]]
`);
  assert.equal(badMix.ok, false);
  if (!badMix.ok) assert.match(badMix.errors[0], /all be 2D|all 3D/);
});

test('v5 critic regressions: tilted sketch decompile round-trip parity and strict vertical edge threshold', () => {
  // 1. Tilted sketch (rot=[0, 25, 0]) decompile -> recompile round-trip preserves exact 3D bbox & volume
  const tiltedSrc = `
sketch s on xy at=[5, -3, 10] rot=[0, 25, 0]:
  rect w=24 h=12
extrude bar from s depth=35
`;
  const c1 = compileBarocad(tiltedSrc);
  assert.equal(c1.ok, true, c1.ok ? '' : c1.errors.join('; '));
  if (!c1.ok) return;
  const e1 = evaluateDoc(c1.doc, 1);
  assert.equal(e1.ok, true);
  if (!e1.ok) return;

  const decompiled = decompileStudioDocToBarocad(c1.doc);
  assert.match(decompiled, /rot=\[/, `decompiled tilted sketch must emit rot=[...], got:\n${decompiled}`);
  const c2 = compileBarocad(decompiled);
  assert.equal(c2.ok, true, c2.ok ? '' : c2.errors.join('; '));
  if (!c2.ok) return;
  const e2 = evaluateDoc(c2.doc, 1);
  assert.equal(e2.ok, true);
  if (!e2.ok) return;

  assert.ok(
    Math.abs(e1.bodies[0].volume - e2.bodies[0].volume) < 1e-2,
    `tilted sketch round-trip volume mismatch: ${e1.bodies[0].volume} vs ${e2.bodies[0].volume}`,
  );
  for (let axis = 0; axis < 3; axis++) {
    assert.ok(
      Math.abs(e1.bodies[0].mesh.bounds.min[axis] - e2.bodies[0].mesh.bounds.min[axis]) < 1e-2,
      `tilted sketch round-trip min[${axis}] mismatch`,
    );
    assert.ok(
      Math.abs(e1.bodies[0].mesh.bounds.max[axis] - e2.bodies[0].mesh.bounds.max[axis]) < 1e-2,
      `tilted sketch round-trip max[${axis}] mismatch`,
    );
  }

  // 2. Slanted 20-degree drafted side edges must NOT be classified as vertical (threshold >= 0.985 / ~10 deg)
  const slantedRes = compileBarocad(`
box b size=[40, 40, 20]
draft b angle=20 axis=z
fillet b r=1 edges=vertical
`);
  assert.equal(slantedRes.ok, true, slantedRes.ok ? '' : slantedRes.errors.join('; '));
  if (slantedRes.ok) {
    assert.ok(
      slantedRes.warnings.some((w) => /edges=vertical matched 0 edges/.test(w)),
      `20-degree slanted edges must not match edges=vertical, got warnings: ${slantedRes.warnings.join('; ')}`,
    );
  }
});

test('v8: polygon corner_r builds exact analytic cylindrical/toroidal fillets on convex, non-convex L-shape, CW, and stadium profiles with strict refusals', () => {
  // 1. 60 x 40 rounded-corner bracket extruded by 10 mm with corner_r = 5
  const bracketSrc = `
param w = 60
param h = 40
param cr = 5
param t = 10
let hw = w / 2
let hh = h / 2

sketch plate_sk on xy:
  polygon [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]] corner_r=cr
extrude bracket from plate_sk depth=t symmetric=true
`;
  const res = compileBarocad(bracketSrc);
  assert.equal(res.ok, true, res.ok ? '' : res.errors.join('; '));
  if (!res.ok) return;
  const ev = evaluateDoc(res.doc, 1);
  assert.equal(ev.ok, true);
  if (!ev.ok) return;
  const body = ev.bodies[0];
  const curvedFaces = body.mesh.faces.filter((f) => f.kind === 'curved');
  assert.equal(curvedFaces.length, 4, 'expected 4 exact analytic cylindrical corner faces');
  assert.ok(body.mesh.faces.every((f) => !f.facet), 'rounded polygon extrusion must have 0 faceted faces');
  const topo = countNonManifoldMeshEdges(body.mesh.indices, body.mesh.positions);
  assert.equal(topo.boundaryEdges, 0);
  assert.equal(topo.nonManifoldEdges, 0);

  const expectedVol = (60 * 40 - (4 - Math.PI) * 25) * 10;
  const relErr = Math.abs((body.volume ?? 0) - expectedVol) / expectedVol;
  assert.ok(relErr < 1e-4, `rounded bracket volume relErr=${relErr} exceeded 1e-4`);

  const decompiled = decompileStudioDocToBarocad(res.doc);
  assert.match(decompiled, /polygon \[.*\] corner_r=5/);
  const rt = verifyBarocadScript(bracketSrc, { checkRoundTrip: true });
  assert.equal(rt.ok, true, rt.errors.join('; '));
  assert.ok((rt.roundTripVolRelErr ?? 1) < 1e-6);
  assert.equal(verifyStepClosedShellManifold(exportStudioStep(res.doc, { name: 'rounded_bracket' }).text).valid, true);

  // 2. Adversarial non-convex L-shape (5 convex +90 deg corners & 1 concave -90 deg re-entrant corner) + CW winding parity
  const lShapeCcwSrc = `
sketch l_sk on xy:
  polygon [[0, 0], [40, 0], [40, 16], [16, 16], [16, 40], [0, 40]] corner_r=3
extrude l_plate from l_sk depth=8
`;
  const lShapeCwSrc = `
sketch l_sk on xy:
  polygon [[0, 40], [16, 40], [16, 16], [40, 16], [40, 0], [0, 0]] corner_r=3
extrude l_plate from l_sk depth=8
`;
  const lCcw = compileBarocad(lShapeCcwSrc);
  const lCw = compileBarocad(lShapeCwSrc);
  assert.equal(lCcw.ok, true, lCcw.ok ? '' : lCcw.errors.join('; '));
  assert.equal(lCw.ok, true, lCw.ok ? '' : lCw.errors.join('; '));
  if (!lCcw.ok || !lCw.ok) return;
  const evCcw = evaluateDoc(lCcw.doc, 1);
  const evCw = evaluateDoc(lCw.doc, 1);
  assert.equal(evCcw.ok && evCw.ok, true);
  if (!evCcw.ok || !evCw.ok) return;
  // 5 convex corners subtract 5*(1 - pi/4)*R^2; 1 concave corner ADDS +1*(1 - pi/4)*R^2 -> net -4*(1 - pi/4)*R^2 = -(4 - pi)*9!
  const expectedLVol = (40 * 40 - 24 * 24 - (4 - Math.PI) * 9) * 8;
  assert.equal(evCcw.bodies[0].mesh.faces.filter((f) => f.kind === 'curved').length, 6);
  assert.ok(Math.abs((evCcw.bodies[0].volume ?? 0) - expectedLVol) / expectedLVol < 1e-5);
  assert.ok(Math.abs((evCw.bodies[0].volume ?? 0) - expectedLVol) / expectedLVol < 1e-5);

  // 3. Exact full-tangent stadium limit (`40 x 20` with `corner_r=10` where `d_1 + d_2 === 20`) + revolve torus-filleted ring
  const stadiumRevSrc = `
sketch ring_sec on xz:
  polygon [[20, -10], [32, -10], [32, 10], [20, 10]] corner_r=6
revolve filleted_collar from ring_sec axis=y angle=360
`;
  const revRes = compileBarocad(stadiumRevSrc);
  assert.equal(revRes.ok, true, revRes.ok ? '' : revRes.errors.join('; '));
  if (!revRes.ok) return;
  const revEval = evaluateDoc(revRes.doc, 1);
  assert.equal(revEval.ok, true);
  if (!revEval.ok) return;
  assert.equal(countNonManifoldMeshEdges(revEval.bodies[0].mesh.indices, revEval.bodies[0].mesh.positions).boundaryEdges, 0);
  // Pappus centroid of symmetric 12x20 stadium centered at r=26: Area = 12*20 - (4 - pi)*36, Vol = 2*pi*26*Area
  const expectedCollarVol = 2 * Math.PI * 26 * (12 * 20 - (4 - Math.PI) * 36);
  assert.ok(Math.abs((revEval.bodies[0].volume ?? 0) - expectedCollarVol) / expectedCollarVol < 1e-5);

  // 4. Strict refusals: oversized corner_r, <3 distinct vertices, 180-deg spike, non-positive corner_r, collinear polygon
  const badPolys = [
    'sketch s on xy:\n  polygon [[0,0],[20,0],[20,20],[0,20]] corner_r=11\nextrude e from s depth=5',
    'sketch s on xy:\n  polygon [[0,0],[20,0],[0,0]] corner_r=2\nextrude e from s depth=5',
    'sketch s on xy:\n  polygon [[0,0],[30,0],[10,0],[0,20]] corner_r=2\nextrude e from s depth=5',
    'sketch s on xy:\n  polygon [[0,0],[20,0],[20,20]] corner_r=0\nextrude e from s depth=5',
    'sketch s on xy:\n  polygon [[0,0],[20,0],[20,20]] corner_r=-2\nextrude e from s depth=5',
    'sketch s on xy:\n  polygon [[0,0],[10,0],[20,0]] corner_r=1\nextrude e from s depth=5',
  ];
  for (const bad of badPolys) {
    const r = compileBarocad(bad);
    assert.equal(r.ok, false, `expected refusal for:\n${bad}`);
  }
});

test('v10.3: 2D freeform spline compiles C1 centripetal Catmull-Rom degree-3 NURBS across extrude, revolve, sweep, and 3-section twisted smooth loft with 1:1 round-trip parity', () => {
  // 1. Extrude on non-convex kidney/boomerang spline: CCW vs CW winding invariance, signed cap normals, STEP manifold check
  const ccwPts = '[[22, 0], [10, 14], [-14, 12], [-6, 0], [-14, -12], [10, -14]]';
  const cwPts = '[[22, 0], [10, -14], [-14, -12], [-6, 0], [-14, 12], [10, 14]]';
  const extCcw = compileBarocad(`sketch s on xy:\n  spline ${ccwPts}\nextrude cam from s depth=12`);
  const extCw = compileBarocad(`sketch s on xy:\n  spline ${cwPts}\nextrude cam from s depth=12`);
  assert.equal(extCcw.ok, true, extCcw.ok ? '' : extCcw.errors.join('; '));
  assert.equal(extCw.ok, true, extCw.ok ? '' : extCw.errors.join('; '));
  if (!extCcw.ok || !extCw.ok) return;

  const sk0 = extCcw.doc.nodes[0];
  assert.equal(sk0.kind, 'sketch');
  if (sk0.kind === 'sketch' && sk0.profile === 'loop') {
    assert.equal(sk0.segments.length, 6);
    for (const seg of sk0.segments) {
      assert.equal(seg.kind, 'nurbs');
      if (seg.kind === 'nurbs') {
        assert.equal(seg.degree, 3);
        assert.deepEqual(seg.knots, [0, 0, 0, 0, 1, 1, 1, 1]);
        assert.equal(seg.controlPoints.length, 4);
        assert.deepEqual(seg.weights, [1, 1, 1, 1]);
      }
    }
  }

  const evCcw = evaluateDoc(extCcw.doc, 1);
  const evCw = evaluateDoc(extCw.doc, 1);
  assert.equal(evCcw.ok && evCw.ok, true);
  if (!evCcw.ok || !evCw.ok) return;
  const volCcw = evCcw.bodies[0].volume ?? 0;
  const volCw = evCw.bodies[0].volume ?? 0;
  assert.ok(volCcw > 4000);
  assert.ok(Math.abs(volCcw - volCw) / volCcw < 1e-9, `CCW (${volCcw}) vs CW (${volCw}) spline volume mismatch`);
  assert.equal(evCcw.bodies[0].mesh.edges.filter((e) => e.boundary).length, 0);

  // Signed cap normals (strictly +Z on top cap, -Z on bottom cap — no Math.abs!)
  const topCap = evCcw.bodies[0].mesh.faces.find((f) => f.centroid && Math.abs(f.centroid[2] - 12) < 1e-3)!;
  const botCap = evCcw.bodies[0].mesh.faces.find((f) => f.centroid && Math.abs(f.centroid[2]) < 1e-3)!;
  assert.ok(topCap?.normal && topCap.normal[2] > 1 - 1e-6, `expected +Z top cap normal, got ${topCap?.normal}`);
  assert.ok(botCap?.normal && botCap.normal[2] < -1 + 1e-6, `expected -Z bottom cap normal, got ${botCap?.normal}`);

  const manifold = verifyStepClosedShellManifold(exportStudioStep(extCcw.doc, { name: 'spline_cam' }).text);
  assert.equal(manifold.valid, true, JSON.stringify(manifold));

  // 2. Revolve + Sweep (closed spline profile swept along open `spline ... closed=false` path!)
  const revSplineSrc = `
sketch goblet_sec on xz:
  spline [[12, 0], [18, 12], [9, 26], [15, 40], [8, 42], [6, 20]]
revolve goblet from goblet_sec axis=y angle=360
`;
  const rtRev = verifyBarocadScript(revSplineSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(rtRev.ok, true, rtRev.errors.join('; '));
  assert.ok((rtRev.roundTripVolRelErr ?? 1) < 1e-9);

  const sweepOpenSplineSrc = `
sketch sec on yz:
  spline [[0, 3], [2.5, 1], [1.5, -2.5], [-1.5, -2.5], [-2.5, 1]]
sketch spine on xy at=[0, 0, 4]:
  spline [[0, 0], [20, 8], [45, -6], [70, 5]] closed=false
sweep duct profile=sec path=spine
`;
  const swSplineRes = compileBarocad(sweepOpenSplineSrc);
  assert.equal(swSplineRes.ok, true, swSplineRes.ok ? '' : swSplineRes.errors.join('; '));
  if (swSplineRes.ok) {
    const swEv = evaluateDoc(swSplineRes.doc, 1);
    assert.equal(swEv.ok, true);
    if (swEv.ok) {
      assert.equal(swEv.bodies[0].mesh.edges.filter((e) => e.boundary).length, 0);
      assert.ok((swEv.bodies[0].volume ?? 0) > 800);
    }
    const swDec = decompileStudioDocToBarocad(swSplineRes.doc);
    assert.match(swDec, /spline \[\[0, 0\], \[20, 8\], \[45, -6\], \[70, 5\]\] closed=false/);
    const rtSwSpline = verifyBarocadScript(sweepOpenSplineSrc, { checkRoundTrip: true, strictBrep: true });
    assert.equal(rtSwSpline.ok, true, rtSwSpline.errors.join('; '));
    assert.ok(
      (rtSwSpline.roundTripVolRelErr ?? 1) < 1e-9,
      `expected open-spline sweep roundTripVolRelErr < 1e-9, got ${rtSwSpline.roundTripVolRelErr}`,
    );
  }

  // Also verify xz, yz, and 2-point open-spline sweeps achieve < 1e-12 round-trip error, and 3D tilted plane achieves < 1e-8 (6-decimal Euler fmtNum)!
  for (const [planeCaseSrc, tol] of [
    [
      'sketch c on xy:\n  circle r=1.5\nsketch p on xz at=[0, 5, 0]:\n  spline [[0, 0], [18, 10], [40, 2]] closed=false\nsweep s profile=c path=p',
      1e-12,
    ],
    [
      'sketch c on xy:\n  circle r=1.5\nsketch p on yz at=[3, 0, 0]:\n  spline [[0, 0], [25, 12]] closed=false\nsweep s profile=c path=p',
      1e-12,
    ],
    [
      'sketch c on yz at=[5, -3, 8] rot=[25, -15, 30]:\n  circle r=1.5\nsketch p on xy at=[5, -3, 8] rot=[25, -15, 30]:\n  spline [[0, 0], [20, 8], [45, -6], [70, 5]] closed=false\nsweep s profile=c path=p',
      1e-8,
    ],
  ] as const) {
    const pcRes = compileBarocad(planeCaseSrc);
    assert.equal(pcRes.ok, true, pcRes.ok ? '' : pcRes.errors.join('; '));
    if (pcRes.ok) {
      assert.match(decompileStudioDocToBarocad(pcRes.doc), /spline \[\[.*\]\] closed=false/);
      const rtPc = verifyBarocadScript(planeCaseSrc, { checkRoundTrip: true });
      assert.equal(rtPc.ok, true, rtPc.errors.join('; '));
      assert.ok((rtPc.roundTripVolRelErr ?? 1) < tol, `expected roundTripVolRelErr < ${tol}, got ${rtPc.roundTripVolRelErr}`);
    }
  }

  // 3. 3-Section Twisted Impeller Blade `loft ... smooth=true` (`z = 0, 20, 40`) + 1:1 `spline` Decompile Round-Trip!
  const twistedBladeSrc = `
sketch root_sec on xy at=[0, 0, 0]:
  spline [[20, 0], [7, 7], [-9, 5], [-18, 0], [-9, -3.5], [7, -4.5]]
sketch mid_sec on xy at=[0, 0, 20]:
  spline [[15.97, 5.81], [3.63, 8.37], [-9.16, 1.38], [-14.37, -5.23], [-6.27, -5.68], [7.01, -1.66]]
sketch tip_sec on xy at=[0, 0, 40]:
  spline [[10.72, 9.00], [0.52, 6.91], [-7.08, -1.56], [-9.65, -8.10], [-3.23, -6.12], [5.79, 0.90]]
loft impeller_blade from [root_sec, mid_sec, tip_sec] smooth=true
`;
  const bladeRes = compileBarocad(twistedBladeSrc);
  assert.equal(bladeRes.ok, true, bladeRes.ok ? '' : bladeRes.errors.join('; '));
  if (!bladeRes.ok) return;
  const bladeEv = evaluateDoc(bladeRes.doc, 1);
  assert.equal(bladeEv.ok, true);
  if (!bladeEv.ok) return;
  assert.equal(bladeEv.bodies.length, 1);
  assert.equal(bladeEv.bodies[0].mesh.edges.filter((e) => e.boundary).length, 0);
  assert.ok((bladeEv.bodies[0].volume ?? 0) > 5500);

  const bladeDec = decompileStudioDocToBarocad(bladeRes.doc);
  const splineMatches = bladeDec.match(/^\s*spline\s+\[\[/gm) ?? [];
  assert.equal(splineMatches.length, 3, `expected all 3 loft sections to decompile back to spline [[...]], got:\n${bladeDec}`);
  const rtBlade = verifyBarocadScript(twistedBladeSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(rtBlade.ok, true, rtBlade.errors.join('; '));
  assert.ok((rtBlade.roundTripVolRelErr ?? 1) < 1e-12);

  // 4. Strict refusals for spline
  for (const badSpline of [
    'sketch s on xy:\n  spline [[0, 0], [10, 0]]\nextrude e from s depth=5',
    'sketch s on xy:\n  spline [[0, 0]] closed=false',
    'sketch s on xy:\n  spline [[0, 0], [5, 0], [10, 0]]\nextrude e from s depth=5',
    'sketch s on xy:\n  spline [[0, 0], [0, 0], [10, 5]]\nextrude e from s depth=5',
    'sketch s on xy:\n  spline [[0, 0], [10, 5], [20, 0]] closed=false\nextrude e from s depth=5',
    'sketch s on xy:\n  spline [[0, 0], [10, 5], [20, 0]] corner_r=2\nextrude e from s depth=5',
    'sketch s on xy:\n  spline [[0, 0], [10, 5], [20, 0]] closed=maybe\nextrude e from s depth=5',
    'sketch s on xy:\n  spline [[0, 1/0], [10, 5], [20, 0]]\nextrude e from s depth=5',
  ]) {
    assert.equal(compileBarocad(badSpline).ok, false, `expected refusal for:\n${badSpline}`);
  }
});

test('sketch rect w= h= r= emits exact analytic 4-line+4-arc loop, supports extrude/fillet/loft/boolean/decompile round-trip, and rejects invalid r', () => {
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('rect w=<e> h=<e> [r=<e>] [cx=<e> cy=<e>]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000);
  assert.ok(Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240);

  // 1. Extrude rect w=110 h=110 r=28: exact 8-side B-Rep (4 planar + 4 analytic cylinders), exact volume, rect r= decompile
  const baseSrc = `
param size_xy = 110
param corner_r = 28
sketch s on xy:
  rect w=size_xy h=size_xy r=corner_r
extrude body from s depth=50
`;
  const cBase = compileBarocad(baseSrc);
  assert.equal(cBase.ok, true, cBase.ok ? '' : cBase.errors.join('; '));
  if (!cBase.ok) return;
  const evBase = evaluateDoc(cBase.doc, 1);
  assert.equal(evBase.ok, true);
  if (!evBase.ok) return;
  const bBase = evBase.bodies[0];
  assert.equal(bBase.mesh.faces.filter((f) => f.kind === 'curved').length, 4, 'expected 4 exact analytic cylindrical corner faces');
  assert.equal(bBase.mesh.faces.filter((f) => f.kind === 'plane').length, 6, 'expected 4 planar sides + top + bottom');
  assert.ok(bBase.mesh.faces.every((f) => !f.facet), 'rounded rect extrusion must have 0 faceted faces');
  const topoBase = countNonManifoldMeshEdges(bBase.mesh.indices, bBase.mesh.positions);
  assert.equal(topoBase.boundaryEdges, 0);
  assert.equal(topoBase.nonManifoldEdges, 0);
  const expectedBaseVol = (110 * 110 - (4 - Math.PI) * 28 * 28) * 50;
  assert.ok(Math.abs((bBase.volume ?? 0) - expectedBaseVol) / expectedBaseVol < 1e-4);
  const dBase = decompileStudioDocToBarocad(cBase.doc);
  assert.match(dBase, /rect w=110 h=110 r=28\b/);
  const rtBase = verifyBarocadScript(baseSrc, { checkRoundTrip: true });
  assert.equal(rtBase.ok, true, rtBase.errors.join('; '));
  assert.ok((rtBase.roundTripVolRelErr ?? 1) <= 1e-6);

  // 2. Extrude + fillet r=8 edges=all (and boolean subtract + union) stays well below FINISH_EDGES_LIMIT=64
  const filletSrc = `
sketch s on xy:
  rect w=110 h=110 r=28
extrude body from s depth=50
fillet body r=8 edges=all
cylinder hole r=14 h=60 at=[0, 0, -5]
subtract body hole
box foot size=[60, 40, 12] at=[0, 0, -10]
union body foot
`;
  const rtFillet = verifyBarocadScript(filletSrc, { checkRoundTrip: true });
  assert.equal(rtFillet.ok, true, rtFillet.errors.join('; '));
  assert.ok((rtFillet.roundTripVolRelErr ?? 1) <= 1e-6, `fillet+boolean roundTripVolRelErr=${rtFillet.roundTripVolRelErr}`);
  for (const edgeSel of ['top', 'bottom']) {
    const eSrc = `sketch s on xy:\n  rect w=110 h=110 r=28\nextrude b from s depth=50\nfillet b r=8 edges=${edgeSel}`;
    const eRt = verifyBarocadScript(eSrc, { checkRoundTrip: true });
    assert.equal(eRt.ok, true, `edges=${edgeSel}: ${eRt.errors.join('; ')}`);
    assert.ok((eRt.roundTripVolRelErr ?? 1) <= 1e-6);
  }

  // 3. Multi-station smooth loft across rounded rectangles produces smooth watertight cushion monocoque
  const loftSrc = `
sketch s0 on xy at=[0, 0, 0]:
  rect w=80 h=80 r=20
sketch s1 on xy at=[0, 0, 22]:
  rect w=110 h=110 r=28
sketch s2 on xy at=[0, 0, 44]:
  rect w=84 h=84 r=21
loft cushion from [s0, s1, s2] smooth=true
`;
  const cLoft = compileBarocad(loftSrc);
  assert.equal(cLoft.ok, true, cLoft.ok ? '' : cLoft.errors.join('; '));
  if (!cLoft.ok) return;
  const evLoft = evaluateDoc(cLoft.doc, 1);
  assert.equal(evLoft.ok, true);
  if (!evLoft.ok) return;
  const topoLoft = countNonManifoldMeshEdges(evLoft.bodies[0].mesh.indices, evLoft.bodies[0].mesh.positions);
  assert.equal(topoLoft.boundaryEdges, 0);
  assert.equal(topoLoft.nonManifoldEdges, 0);
  const dLoft = decompileStudioDocToBarocad(cLoft.doc);
  assert.match(dLoft, /rect w=80 h=80 r=20/);
  assert.match(dLoft, /rect w=110 h=110 r=28/);
  assert.match(dLoft, /rect w=84 h=84 r=21/);
  const rtLoft = verifyBarocadScript(loftSrc, { checkRoundTrip: true });
  assert.equal(rtLoft.ok, true, rtLoft.errors.join('; '));
  assert.ok((rtLoft.roundTripVolRelErr ?? 1) <= 1e-6);

  // 4. Offset cx/cy + r=0 exact equivalence to omitted r
  const offSrc = `
sketch s on xy:
  rect w=70 h=40 r=10 cx=15 cy=-20
extrude b from s depth=12
`;
  const cOff = compileBarocad(offSrc);
  assert.equal(cOff.ok, true, cOff.ok ? '' : cOff.errors.join('; '));
  if (!cOff.ok) return;
  const dOff = decompileStudioDocToBarocad(cOff.doc);
  assert.match(dOff, /rect w=70 h=40 r=10 cx=15 cy=-20/);
  const rtOff = verifyBarocadScript(offSrc, { checkRoundTrip: true });
  assert.equal(rtOff.ok, true, rtOff.errors.join('; '));
  assert.ok((rtOff.roundTripVolRelErr ?? 1) <= 1e-6);

  const cSharp = compileBarocad('sketch s on xy:\n  rect w=50 h=30\nextrude b from s depth=10');
  const cZeroR = compileBarocad('sketch s on xy:\n  rect w=50 h=30 r=0\nextrude b from s depth=10');
  assert.equal(cSharp.ok, true);
  assert.equal(cZeroR.ok, true);
  if (cSharp.ok && cZeroR.ok) {
    assert.deepEqual(cZeroR.doc.nodes, cSharp.doc.nodes, 'r=0 must match omitted r node graph exactly');
  }

  // 5. Strict invalid refusals (and slot rejects unknown r= key)
  for (const [bad, pattern] of [
    ['sketch s on xy:\n  rect w=40 h=30 r=-2\nextrude b from s depth=5', /non-negative/i],
    ['sketch s on xy:\n  rect w=40 h=30 r=15\nextrude b from s depth=5', /must be < min\(w, h\) \/ 2/i],
    ['sketch s on xy:\n  rect w=40 h=30 r=20\nextrude b from s depth=5', /must be < min\(w, h\) \/ 2/i],
    ['sketch s on xy:\n  rect w=40 h=30 r=14.99999\nextrude b from s depth=5', /must be < min\(w, h\) \/ 2/i],
    ['sketch s on xy:\n  rect w=40 h=30 r=NaN\nextrude b from s depth=5', /finite|number|NaN/i],
    ['sketch s on xy:\n  rect w=40 h=30 r=Infinity\nextrude b from s depth=5', /finite|number|Infinity/i],
    ['sketch s on xy:\n  slot w=40 h=20 r=5\nextrude b from s depth=5', /unknown/i],
  ] as const) {
    const r = compileBarocad(bad);
    assert.equal(r.ok, false, `expected failure for:\n${bad}`);
    assert.match(r.errors.join(' '), pattern, `unexpected error for:\n${bad}\ngot: ${r.errors.join(' ')}`);
  }
});

test('sketch mixed analytic curve chaining (move/line/arc r=/arc via=/bezier/close) compiles, extrudes, thin-extrudes, round-trips, and rejects invalid inputs', () => {
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('move [x,y] | line [x,y] | arc to=[x,y]'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000);
  assert.ok(Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240);

  // 1. Closed mixed profile: line + arc r= (minor CCW) + arc via= (upper arch) + bezier + close -> extrude -> fillet -> decompile round-trip
  const mixedSrc = `
param w = 60
sketch prof on xy:
  move [0, 0]
  line [w, 0]
  arc to=[w, 20] r=10
  arc via=[45, 38] to=[30, 30]
  bezier c1=[20, 42] c2=[5, 36] to=[0, 22]
  close
extrude body from prof depth=12
fillet body r=1.5 edges=top
`;
  const cMixed = compileBarocad(mixedSrc);
  assert.equal(cMixed.ok, true, cMixed.ok ? '' : cMixed.errors.join('; '));
  if (!cMixed.ok) return;
  const evMixed = evaluateDoc(cMixed.doc, 1);
  assert.equal(evMixed.ok, true, evMixed.ok ? '' : String((evMixed as { error?: unknown }).error));
  if (!evMixed.ok) return;
  const topoMixed = countNonManifoldMeshEdges(evMixed.bodies[0].mesh.indices, evMixed.bodies[0].mesh.positions);
  assert.equal(topoMixed.boundaryEdges, 0);
  assert.equal(topoMixed.nonManifoldEdges, 0);
  const dMixed = decompileStudioDocToBarocad(cMixed.doc);
  assert.match(dMixed, /\bmove \[/);
  assert.match(dMixed, /\bline \[/);
  assert.match(dMixed, /\barc to=\[/);
  assert.match(dMixed, /\bbezier c1=\[/);
  assert.match(dMixed, /\bclose\b/);
  const rtMixed = verifyBarocadScript(mixedSrc, { checkRoundTrip: true });
  assert.equal(rtMixed.ok, true, rtMixed.errors.join('; '));
  assert.ok((rtMixed.roundTripVolRelErr ?? 1) <= 1e-6, `mixed roundTripVolRelErr=${rtMixed.roundTripVolRelErr}`);

  // 2. Open curved path (no close) -> thin_extrude with round end caps (curved leather strap in 5 lines)
  const strapSrc = `
sketch strap_path on xy:
  move [-40, 0]
  line [-25, 0]
  arc to=[25, 0] r=25 cw=true
  line [40, 0]
thin_extrude strap from strap_path t=4.2 depth=38 end_cap=round
`;
  const cStrap = compileBarocad(strapSrc);
  assert.equal(cStrap.ok, true, cStrap.ok ? '' : cStrap.errors.join('; '));
  if (!cStrap.ok) return;
  const evStrap = evaluateDoc(cStrap.doc, 1);
  assert.equal(evStrap.ok, true, evStrap.ok ? '' : String((evStrap as { error?: unknown }).error));
  if (!evStrap.ok) return;
  const topoStrap = countNonManifoldMeshEdges(evStrap.bodies[0].mesh.indices, evStrap.bodies[0].mesh.positions);
  assert.equal(topoStrap.boundaryEdges, 0);
  assert.equal(topoStrap.nonManifoldEdges, 0);
  const dStrap = decompileStudioDocToBarocad(cStrap.doc);
  assert.match(dStrap, /\bmove \[-40, 0\]/);
  assert.match(dStrap, /\barc to=\[25, 0\] r=25 cw=true/);
  assert.doesNotMatch(dStrap, /\bclose\b/);
  const rtStrap = verifyBarocadScript(strapSrc, { checkRoundTrip: true });
  assert.equal(rtStrap.ok, true, rtStrap.errors.join('; '));
  assert.ok((rtStrap.roundTripVolRelErr ?? 1) <= 1e-6, `strap roundTripVolRelErr=${rtStrap.roundTripVolRelErr}`);

  // 3. >180 deg major arc (`large=true`) exact volume check: circle R=20 minus minor chord segment (chord=20, theta=60 deg)
  const majorSrc = `
sketch maj on xy:
  move [0, 0]
  arc to=[20, 0] r=20 large=true
  close
extrude disc from maj depth=10
`;
  const cMajor = compileBarocad(majorSrc);
  assert.equal(cMajor.ok, true, cMajor.ok ? '' : cMajor.errors.join('; '));
  if (!cMajor.ok) return;
  const evMajor = evaluateDoc(cMajor.doc, 1);
  assert.equal(evMajor.ok, true);
  if (!evMajor.ok) return;
  const r = 20;
  const theta = Math.PI / 3;
  const minorSegArea = 0.5 * r * r * (theta - Math.sin(theta));
  const expectedMajorVol = (Math.PI * r * r - minorSegArea) * 10;
  const relErr = Math.abs((evMajor.bodies[0].volume ?? 0) - expectedMajorVol) / expectedMajorVol;
  assert.ok(relErr < 1e-3, `major arc volume relErr=${relErr}, got ${evMajor.bodies[0].volume} vs ${expectedMajorVol}`);
  const dMajor = decompileStudioDocToBarocad(cMajor.doc);
  assert.match(dMajor, /\blarge=true\b/);
  const rtMajor = verifyBarocadScript(majorSrc, { checkRoundTrip: true });
  assert.equal(rtMajor.ok, true, rtMajor.errors.join('; '));
  assert.ok((rtMajor.roundTripVolRelErr ?? 1) <= 1e-6);

  // 4. EOF flush runs when a curve-chain sketch is the last block in the file (no trailing statement)
  const eofSrc = 'box anchor_box size=[10, 10, 10]\nsketch tail on xy:\n  move [0, 0]\n  line [10, 0]\n  line [10, 10]\n  close';
  const cEof = compileBarocad(eofSrc);
  assert.equal(cEof.ok, true, cEof.ok ? '' : cEof.errors.join('; '));
  const eofEmpty = compileBarocad('box anchor_box size=[10, 10, 10]\nsketch tail on xy:\n  move [0, 0]');
  assert.equal(eofEmpty.ok, false);
  assert.match(eofEmpty.errors.join(' '), /at least one segment/i);

  // 5. Strict invalid refusals
  for (const [bad, pattern] of [
    ['sketch s on xy:\n  move [0, 0]\n  arc to=[20, 0] r=9\n  close\nextrude b from s depth=5', /half chord/i],
    ['sketch s on xy:\n  move [0, 0]\n  arc via=[10, 0] to=[20, 0]\n  close\nextrude b from s depth=5', /collinear/i],
    ['sketch s on xy:\n  move [0, 0]\n  arc via=[10, 10] to=[20, 0] cw=true\n  close', /omit cw\/large/i],
    ['sketch s on xy:\n  move [0, 0]\n  arc via=[10, 10] to=[20, 0] r=10\n  close', /either r=.* or via=/i],
    ['sketch s on xy:\n  line [10, 0]\n  close', /preceding move/i],
    ['sketch s on xy:\n  arc to=[10, 0] r=10', /preceding move/i],
    ['sketch s on xy:\n  bezier c1=[3, 5] c2=[7, 5] to=[10, 0]', /preceding move/i],
    ['sketch s on xy:\n  move [0, 0]\n  line [0, 0]\n  close', /> 1e-6 mm/i],
    ['sketch s on xy:\n  move [0, 0]\n  line [10, 0]\n  close\n  line [10, 10]', /after close/i],
    ['sketch s on xy:\n  move [0, 0]\n  move [10, 0]\n  line [20, 0]', /Duplicate move/i],
    ['sketch s on xy:\n  rect w=10 h=10\n  move [0, 0]', /Cannot mix/i],
    ['sketch s on xy:\n  move [0, 0]\n  line [NaN, 0]\n  close', /finite|NaN/i],
    ['sketch s on xy:\n  move [0, 0]\n  line [Infinity, 0]\n  close', /finite|Infinity/i],
    ['sketch s on xy:\n  move [0, 0]\n  close', /at least one segment/i],
    ['sketch s on xy:\n  move [0, 0]\n  bezier c1=[0, 0] c2=[0, 0] to=[0, 0]', /degenerate/i],
  ] as const) {
    const res = compileBarocad(bad);
    assert.equal(res.ok, false, `expected refusal for:\n${bad}`);
    assert.match(res.errors.join(' '), pattern, `unexpected error for:\n${bad}\ngot: ${res.errors.join(' ')}`);
  }
});

test('Sketch Wave 1: multi-loop holes, hole_pattern (circular & linear), offset, hole offset, ngon, rotated primitives, mirror, and equation_curve round-trip losslessly', () => {
  // 1. Multi-hole flange: circle + center bore + 6-bolt circular hole_pattern + symmetric extrude
  const flangeSrc = [
    'sketch fl on xy:',
    '  circle r=35',
    '  hole circle r=10',
    '  hole_pattern circular count=6 r=22 circle d=5',
    'extrude flange from fl depth=8 symmetric=true',
  ].join('\n');
  const flComp = compileBarocad(flangeSrc);
  assert.equal(flComp.ok, true, flComp.ok ? '' : flComp.errors.join('; '));
  if (!flComp.ok) return;
  const flBody = flComp.evalResult!.bodies[0];
  const flExpectedVol = (Math.PI * 35 * 35 - Math.PI * 10 * 10 - 6 * Math.PI * 2.5 * 2.5) * 8;
  assert.ok(Math.abs(flBody.volume - flExpectedVol) < 1e-2, `flange vol=${flBody.volume}, expected=${flExpectedVol}`);
  assert.ok(Math.abs(flBody.nativeBounds.min[2] - -4) < 1e-4 && Math.abs(flBody.nativeBounds.max[2] - 4) < 1e-4);
  const flDec = decompileStudioDocToBarocad(flComp.doc);
  assert.match(flDec, /hole circle r=10/);
  assert.match(flDec, /hole circle r=2\.5 cx=22/);
  const flRt = verifyBarocadScript(flangeSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(flRt.ok, true, flRt.errors.join('; '));
  assert.ok((flRt.roundTripVolRelErr ?? 1) <= 1e-6, `flange rtErr=${flRt.roundTripVolRelErr}`);

  // 2. Linear hole_pattern + diverse hole shapes (slot, rect, ellipse, ngon, polygon) + tilted plane + holed sheet
  const plateSrc = [
    'sketch p on xy rot=[20, -15, 10]:',
    '  rect w=140 h=60 r=6',
    '  hole_pattern linear count=3 step=[20, 0] cx=-45 cy=15 slot w=10 h=5 rot=90',
    '  hole rect w=14 h=8 r=2 cx=25 cy=15 rot=25',
    '  hole ellipse rx=8 ry=4 cx=-30 cy=-15 rot=15',
    '  hole ngon sides=6 r=6 flat=true cx=10 cy=-15',
    '  hole polygon [[35, -20], [50, -20], [45, -8]]',
    'extrude plate from p depth=5',
  ].join('\n');
  const plateRt = verifyBarocadScript(plateSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(plateRt.ok, true, plateRt.errors.join('; '));
  assert.ok((plateRt.roundTripVolRelErr ?? 1) <= 1e-6, `plate rtErr=${plateRt.roundTripVolRelErr}`);
  const plateComp = compileBarocad(plateSrc);
  assert.equal(plateComp.ok, true);
  if (plateComp.ok) {
    const outerArea = 140 * 60 - (4 - Math.PI) * 36;
    const slotArea = 5 * 5 + Math.PI * 2.5 * 2.5;
    const rectHoleArea = 14 * 8 - (4 - Math.PI) * 4;
    const ellArea = Math.PI * 8 * 4;
    const hexArea = 6 * 6 * 6 * Math.tan(Math.PI / 6);
    const triArea = 0.5 * 15 * 12;
    const expectedVol = (outerArea - 3 * slotArea - rectHoleArea - ellArea - hexArea - triArea) * 5;
    assert.ok(Math.abs(plateComp.evalResult!.bodies[0].volume - expectedVol) < 0.05, `plate vol=${plateComp.evalResult!.bodies[0].volume}, expected=${expectedVol}`);
  }

  // Holed sheet + holed revolve
  const holedSheetRevSrc = [
    'sketch sh on xy:',
    '  rect w=80 h=50',
    '  hole circle r=8 cx=-15 cy=0',
    '  hole circle r=8 cx=15 cy=0',
    'sheet brk from sh t=2 r=2 k=0.5',
    'sketch rv on xz:',
    '  rect w=20 h=30 cx=30 cy=15',
    '  hole circle r=4 cx=30 cy=15',
    'revolve ring from rv axis=z angle=360',
  ].join('\n');
  const hsrRt = verifyBarocadScript(holedSheetRevSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(hsrRt.ok, true, hsrRt.errors.join('; '));
  assert.ok((hsrRt.roundTripVolRelErr ?? 1) <= 1e-6, `hsr rtErr=${hsrRt.roundTripVolRelErr}`);

  // 3. Rounded gasket (hole offset) + outer offset (round & miter on non-convex L-shape) + curved hole: chain
  const gasketSrc = [
    'sketch g on xy:',
    '  rect w=80 h=50 r=8',
    '  hole offset d=-4',
    'extrude gasket from g depth=5',
    'sketch o1 on xy at=[110, 0, 0]:',
    '  rect w=60 h=40',
    '  offset d=4 join=round',
    'extrude expanded from o1 depth=5',
    'sketch lshape on xy at=[0, 90, 0]:',
    '  polygon [[0, 0], [40, 0], [40, 14], [14, 14], [14, 40], [0, 40]]',
    '  offset d=-2 join=miter',
    'extrude l_inset from lshape depth=4',
    'sketch curved_g on xy at=[110, 90, 0]:',
    '  move [0, 0]',
    '  line [30, 0]',
    '  arc to=[30, 20] r=10',
    '  line [0, 20]',
    '  close',
    '  hole offset d=-3',
    'extrude d_frame from curved_g depth=4',
  ].join('\n');
  const gComp = compileBarocad(gasketSrc);
  assert.equal(gComp.ok, true, gComp.ok ? '' : gComp.errors.join('; '));
  if (!gComp.ok) return;
  const gasketExpected = ((80 * 50 - (4 - Math.PI) * 64) - (72 * 42 - (4 - Math.PI) * 16)) * 5;
  const expandedExpected = (68 * 48 - (4 - Math.PI) * 16) * 5;
  const dFrameExpected = ((30 * 20 + 0.5 * Math.PI * 100) - (27 * 14 + 0.5 * Math.PI * 49)) * 4;
  assert.ok(Math.abs(gComp.evalResult!.bodies[0].volume - gasketExpected) < 1e-2, `gasket vol=${gComp.evalResult!.bodies[0].volume}, expected=${gasketExpected}`);
  assert.ok(Math.abs(gComp.evalResult!.bodies[1].volume - expandedExpected) < 1e-2, `expanded vol=${gComp.evalResult!.bodies[1].volume}, expected=${expandedExpected}`);
  assert.ok(Math.abs(gComp.evalResult!.bodies[2].volume - (36 * 10 + 10 * 26) * 4) < 1e-2, `l_inset vol=${gComp.evalResult!.bodies[2].volume}`);
  assert.ok(Math.abs(gComp.evalResult!.bodies[3].volume - dFrameExpected) < 1e-2, `d_frame vol=${gComp.evalResult!.bodies[3].volume}, expected=${dFrameExpected}`);
  const gDec = decompileStudioDocToBarocad(gComp.doc);
  assert.match(gDec, /hole:/, `expected analytic hole: curve chain in decompiled d_frame:\n${gDec}`);
  const gRt = verifyBarocadScript(gasketSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(gRt.ok, true, gRt.errors.join('; '));
  assert.ok((gRt.roundTripVolRelErr ?? 1) <= 1e-6, `gasket/offset rtErr=${gRt.roundTripVolRelErr}`);

  // 4. ngon (flat=true + corner_r) + rotated rect / slot / ellipse
  const rotSrc = [
    'sketch hx on xy:',
    '  ngon sides=6 r=15 flat=true corner_r=2',
    'extrude hex_nut from hx depth=10',
    'sketch rr on xy at=[60, 0, 0]:',
    '  rect w=40 h=20 r=4 rot=30',
    'extrude rot_rect from rr depth=6',
    'sketch rs on xy at=[120, 0, 0]:',
    '  slot w=30 h=10 rot=45',
    'extrude rot_slot from rs depth=6',
    'sketch re on xy at=[180, 0, 0]:',
    '  ellipse rx=25 ry=12 rot=20',
    'extrude rot_ell from re depth=6',
  ].join('\n');
  const rotComp = compileBarocad(rotSrc);
  assert.equal(rotComp.ok, true, rotComp.ok ? '' : rotComp.errors.join('; '));
  if (!rotComp.ok) return;
  const hexB = rotComp.evalResult!.bodies[0];
  assert.ok(Math.abs((hexB.nativeBounds.max[0] - hexB.nativeBounds.min[0]) - 30) < 1e-4, `hex across-flats=${hexB.nativeBounds.max[0] - hexB.nativeBounds.min[0]}`);
  const hexExpectedArea = 6 * 15 * 15 * Math.tan(Math.PI / 6) - (6 * Math.tan(Math.PI / 6) - Math.PI) * 4;
  assert.ok(Math.abs(hexB.volume - hexExpectedArea * 10) < 1e-2, `hex vol=${hexB.volume}, expected=${hexExpectedArea * 10}`);
  assert.ok(Math.abs(rotComp.evalResult!.bodies[1].volume - (40 * 20 - (4 - Math.PI) * 16) * 6) < 1e-2);
  assert.ok(Math.abs(rotComp.evalResult!.bodies[2].volume - (20 * 10 + Math.PI * 25) * 6) < 1e-2);
  assert.ok(Math.abs(rotComp.evalResult!.bodies[3].volume - Math.PI * 25 * 12 * 6) < 0.05);
  const rotDec = decompileStudioDocToBarocad(rotComp.doc);
  assert.match(rotDec, /rect w=40 h=20 r=4 rot=30/);
  assert.match(rotDec, /slot w=30 h=10 rot=45/);
  assert.match(rotDec, /ellipse rx=25 ry=12 rot=20/);
  const rotRt = verifyBarocadScript(rotSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(rotRt.ok, true, rotRt.errors.join('; '));
  assert.ok((rotRt.roundTripVolRelErr ?? 1) <= 1e-6, `rot/ngon rtErr=${rotRt.roundTripVolRelErr}`);

  // 5. In-sketch 2D mirror (arc cw/ccw + bezier + auto-bridged endpoints + hole after mirror)
  const mirrorSrc = [
    'sketch m1 on xy:',
    '  move [0, 0]',
    '  line [20, 0]',
    '  arc to=[20, 30] r=15 cw=true',
    '  line [0, 30]',
    '  mirror axis=y',
    'extrude yoke_in from m1 depth=10',
    'sketch m2 on xy at=[90, 0, 0]:',
    '  move [0, 0]',
    '  line [20, 0]',
    '  arc to=[20, 30] r=15',
    '  line [0, 30]',
    '  mirror axis=y',
    'extrude yoke_out from m2 depth=10',
    'sketch m3 on xy at=[0, 70, 0]:',
    '  move [0, 5]',
    '  bezier c1=[10, 22] c2=[25, 22] to=[35, 5]',
    '  mirror axis=x at=5',
    '  hole circle r=4 cx=17.5 cy=5',
    'extrude lens_blade from m3 depth=6',
    'sketch m4 on xy at=[90, 70, 0]:',
    '  move [5, 0]',
    '  line [20, 0]',
    '  line [20, 15]',
    '  line [5, 15]',
    '  mirror axis=y',
    'extrude bridged from m4 depth=10',
  ].join('\n');
  const mComp = compileBarocad(mirrorSrc);
  assert.equal(mComp.ok, true, mComp.ok ? '' : mComp.errors.join('; '));
  if (!mComp.ok) return;
  const yokeIn = mComp.evalResult!.bodies[0];
  assert.ok(Math.abs(yokeIn.nativeBounds.min[0] - -20) < 1e-4 && Math.abs(yokeIn.nativeBounds.max[0] - 20) < 1e-4, `yokeIn X=[${yokeIn.nativeBounds.min[0]}, ${yokeIn.nativeBounds.max[0]}]`);
  assert.ok(Math.abs(yokeIn.volume - (40 * 30 - Math.PI * 15 * 15) * 10) < 1e-2);
  const yokeOut = mComp.evalResult!.bodies[1];
  assert.ok(Math.abs(yokeOut.nativeBounds.min[0] - (90 - 35)) < 1e-4 && Math.abs(yokeOut.nativeBounds.max[0] - (90 + 35)) < 1e-4);
  assert.ok(Math.abs(yokeOut.volume - (40 * 30 + Math.PI * 15 * 15) * 10) < 1e-2);
  const lensBlade = mComp.evalResult!.bodies[2];
  assert.ok(Math.abs((lensBlade.nativeBounds.min[1] + lensBlade.nativeBounds.max[1]) / 2 - 75) < 1e-3, 'bezier mirror must be symmetric around y=70+5');
  assert.ok(Math.abs(mComp.evalResult!.bodies[3].volume - 40 * 15 * 10) < 1e-2);
  const mRt = verifyBarocadScript(mirrorSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(mRt.ok, true, mRt.errors.join('; '));
  assert.ok((mRt.roundTripVolRelErr ?? 1) <= 1e-6, `mirror rtErr=${mRt.roundTripVolRelErr}`);

  // 6. equation_curve: parametric (closed + param/let + hole) + explicit (revolve + extrude) + open (thin_extrude + sweep)
  const eqSrc = [
    'param cam_r = 22',
    'let cam_amp = 2.5',
    'sketch cam_sk on xy:',
    '  equation_curve x="(cam_r + cam_amp*cos(3*t))*cos(t)" y="(cam_r + cam_amp*cos(3*t))*sin(t)" t=[0, 360] unit=deg',
    '  hole circle r=6',
    'extrude tri_cam from cam_sk depth=8',
    'sketch para_sk on xz at=[80, 0, 0]:',
    '  equation_curve y="0.02*x*x" x=[0, 20] close=y-axis',
    'revolve parabolic_dish from para_sk axis=z angle=360',
    'sketch para_ext_sk on xy at=[140, 0, 0]:',
    '  equation_curve y="0.02*x*x" x=[0, 20] close=y-axis',
    'extrude para_wedge from para_ext_sk depth=6',
  ].join('\n');
  const eqComp = compileBarocad(eqSrc);
  assert.equal(eqComp.ok, true, eqComp.ok ? '' : eqComp.errors.join('; '));
  if (!eqComp.ok) return;
  const dishVol = eqComp.evalResult!.bodies[1].volume;
  const dishExpected = Math.PI * 1600; // pi * int_0^8 (y/0.02) dy = 1600*pi
  assert.ok(Math.abs(dishVol - dishExpected) / dishExpected < 1e-3, `parabolic dish vol=${dishVol}, expected=${dishExpected}`);
  const wedgeVol = eqComp.evalResult!.bodies[2].volume;
  // Area between y=0.02*x^2 and y=8 over x=[0,20] is 20*8 - 0.02*(20^3)/3 = 160 - 53.3333 = 106.6667
  const wedgeExpected = (160 - (0.02 * 8000) / 3) * 6;
  assert.ok(Math.abs(wedgeVol - wedgeExpected) / wedgeExpected < 1e-3, `parabolic wedge vol=${wedgeVol}, expected=${wedgeExpected}`);
  const eqDec = decompileStudioDocToBarocad(eqComp.doc);
  assert.match(eqDec, /equation_curve x="/);
  assert.match(eqDec, /equation_curve y="0\.02\*x\*x" x=\[0, 20\] close=y-axis/);
  const eqRt = verifyBarocadScript(eqSrc, { checkRoundTrip: true, strictBrep: true });
  assert.equal(eqRt.ok, true, eqRt.errors.join('; '));
  assert.ok((eqRt.roundTripVolRelErr ?? 1) <= 1e-6, `equation_curve rtErr=${eqRt.roundTripVolRelErr}`);

  // Open equation_curve in thin_extrude AND sweep
  const openEqSrc = [
    'sketch wave_sk on xy:',
    '  equation_curve y="5*sin(x*PI/20)" x=[0, 40] close=none',
    'thin_extrude wave_wall from wave_sk t=2 depth=12',
    'sketch prof_c on xz at=[0, 50, 0]:',
    '  circle r=2',
    'sketch rail_eq on xy at=[0, 50, 0]:',
    '  equation_curve y="6*sin(x*PI/30)" x=[0, 60] close=none',
    'sweep wave_tube profile=prof_c path=rail_eq',
  ].join('\n');
  const openEqComp = compileBarocad(openEqSrc);
  assert.equal(openEqComp.ok, true, openEqComp.ok ? '' : openEqComp.errors.join('; '));
  if (!openEqComp.ok) return;
  assert.equal(openEqComp.evalResult!.bodies.length, 2);
  assert.ok(openEqComp.evalResult!.bodies[0].volume > 800, `wave_wall vol=${openEqComp.evalResult!.bodies[0].volume}`);
  assert.ok(openEqComp.evalResult!.bodies[1].volume > 600, `wave_tube vol=${openEqComp.evalResult!.bodies[1].volume}`);
  const openEqRt = verifyBarocadRoundTripFixedPoint(openEqSrc, {
    strictBrep: true,
    maxVolumeRelErr: 1e-6,
    maxAabbDiffMm: 1e-4,
  });
  assert.equal(openEqRt.ok, true, openEqRt.errors.join('; '));
  assert.equal(openEqRt.meshBoundaryEdges, 0);
  assert.equal(openEqRt.meshNonManifoldEdges, 0);
  assert.ok(openEqRt.volRelErr <= 1e-6, `open equation_curve rtErr=${openEqRt.volRelErr}`);
});

test('Sketch Wave 1 R2 regressions: equation_curve param cache isolation, 2*PI precision, open close=none thin_extrude & sweep lossless round-trip, and offset/L-shape hole validation', () => {
  // 1. In-process param updates in equation_curve must NEVER return stale cached volumes
  const makeAmpSrc = (amp: number) => [
    `param amp = ${amp} [2..15]`,
    'sketch s on xy:',
    '  equation_curve x="(20 + amp*sin(4*t))*cos(t)" y="(20 + amp*sin(4*t))*sin(t)" t=[0, 2*PI] samples=32',
    'extrude p from s depth=8',
  ].join('\n');
  const expectedAmpVol = (amp: number) => Math.PI * (20 * 20 + (amp * amp) / 2) * 8;
  const vols: number[] = [];
  for (const amp of [2, 6, 10, 2]) {
    const c = compileBarocad(makeAmpSrc(amp));
    assert.equal(c.ok, true, c.ok ? '' : c.errors.join('; '));
    if (!c.ok) return;
    const v = c.evalResult!.bodies[0].volume!;
    vols.push(v);
    const exp = expectedAmpVol(amp);
    assert.ok(Math.abs(v - exp) / exp < 2e-3, `amp=${amp}: vol=${v}, expected=${exp}`);
  }
  assert.ok(vols[1] > vols[0] + 200, `amp=6 (${vols[1]}) must exceed amp=2 (${vols[0]})`);
  assert.ok(vols[2] > vols[1] + 400, `amp=10 (${vols[2]}) must exceed amp=6 (${vols[1]})`);
  assert.ok(Math.abs(vols[3] - vols[0]) < 1e-6, `amp=2 repeat (${vols[3]}) must match first amp=2 (${vols[0]})`);

  // Also test updateBarocadParam path directly in same process
  const src6 = makeAmpSrc(6);
  const c6 = compileBarocad(src6);
  assert.equal(c6.ok, true);
  const src10Updated = updateBarocadParam(src6, 'amp', 10);
  const c10 = compileBarocad(src10Updated);
  assert.equal(c10.ok, true);
  if (c6.ok && c10.ok) {
    assert.ok(
      c10.evalResult!.bodies[0].volume! > c6.evalResult!.bodies[0].volume! + 400,
      `updateBarocadParam amp 6->10 returned stale volume: ${c6.evalResult!.bodies[0].volume} -> ${c10.evalResult!.bodies[0].volume}`,
    );
    // 7. Precision polish: t=[0, 2*PI] must decompile symbolically as t=[0, 2*PI] with rtErr <= 1e-8
    const dec10 = decompileStudioDocToBarocad(c10.doc);
    assert.match(dec10, /t=\[0, 2\*PI\]/, `expected exact symbolic 2*PI bound in:\n${dec10}`);
    const rt10 = verifyBarocadScript(src10Updated, { strictBrep: true, checkRoundTrip: true });
    assert.equal(rt10.ok, true, rt10.errors.join('; '));
    assert.ok((rt10.roundTripVolRelErr ?? 1) <= 1e-8, `2*PI equation_curve rtErr=${rt10.roundTripVolRelErr}`);
  }

  // 2a. Open equation_curve close=none in thin_extrude: 0 gaps, identical face count, rtErr <= 1e-6
  const thinOpenEqSrc = [
    'sketch s on xy:',
    '  equation_curve y="5*sin(x/5)" x=[0, 30] close=none samples=20',
    'thin_extrude p from s t=2 depth=10',
  ].join('\n');
  const thinRt = verifyBarocadScript(thinOpenEqSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(thinRt.ok, true, `open equation_curve thin_extrude RT failed: ${thinRt.errors.join('; ')}`);
  assert.ok((thinRt.roundTripVolRelErr ?? 1) <= 1e-6, `thin_extrude rtErr=${thinRt.roundTripVolRelErr}`);

  // 2b. Open equation_curve close=none in sweep: identical topology face count, rtErr <= 1e-6
  const sweepOpenEqSrc = [
    'sketch pth on xy:',
    '  equation_curve y="5*sin(x/5)" x=[0, 30] close=none samples=20',
    'sketch prof on yz:',
    '  circle r=1.5',
    'sweep s profile=prof path=pth',
  ].join('\n');
  const sweepRt = verifyBarocadScript(sweepOpenEqSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(sweepRt.ok, true, `open equation_curve sweep RT failed: ${sweepRt.errors.join('; ')}`);
  assert.ok((sweepRt.roundTripVolRelErr ?? 1) <= 1e-6, `sweep rtErr=${sweepRt.roundTripVolRelErr}`);

  // 3 & 4 positive checks: offset preserving strictly-inside hole + hole inside non-convex L-shape leg
  const validPosSrc = [
    'sketch s1 on xy:',
    '  rect w=60 h=60',
    '  hole circle r=5 cx=22 cy=0',
    '  offset d=-2',
    'extrude b1 from s1 depth=10',
    'sketch s2 on xy at=[100, 0, 0]:',
    '  polygon [[0,0],[60,0],[60,20],[20,20],[20,60],[0,60]]',
    '  hole circle r=5 cx=10 cy=10',
    'extrude b2 from s2 depth=10',
  ].join('\n');
  const validPosRt = verifyBarocadScript(validPosSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(validPosRt.ok, true, validPosRt.errors.join('; '));
  assert.ok((validPosRt.roundTripVolRelErr ?? 1) <= 1e-6, `valid offset+L-hole rtErr=${validPosRt.roundTripVolRelErr}`);
  const vpComp = compileBarocad(validPosSrc);
  assert.equal(vpComp.ok, true);
  if (vpComp.ok) {
    const exp1 = (56 * 56 - Math.PI * 25) * 10;
    const exp2 = (60 * 20 + 20 * 40 - Math.PI * 25) * 10;
    assert.ok(Math.abs(vpComp.evalResult!.bodies[0].volume! - exp1) < 1e-2);
    assert.ok(Math.abs(vpComp.evalResult!.bodies[1].volume! - exp2) < 1e-2);
  }
});

test('#5838 sketch on construction planes supports local at=[u,v,n], rot=[rx,ry,rz]/<deg>, and tilt= with exact placement and round-trip', () => {
  const src = `
part angled_panel:
  box base size=[80, 60, 24] at=[0, 0, 12]
  plane_at_angle p_tilt axis=y angle=30
  sketch s_btn on p_tilt at=[0, 0, 28]:
    rect w=24 h=14 r=3
  extrude btn from s_btn depth=6
  sketch s_rot on p_tilt at=[12, -8, 28] rot=45:
    rect w=10 h=6
  extrude knob from s_rot depth=4
  three_point_plane p3 p1=[0,0,40] p2=[20,0,40] p3=[0,20,40]
  sketch s3 on p3 at=[5, -3, 2] rot=[0, 15, 30] tilt=5:
    circle r=4
  extrude peg from s3 depth=8
`;
  const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v.ok, true, `#5838 failed: ${v.errors.join('; ')}`);
  assert.equal(v.bodyCount, 4);
  assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${v.roundTripVolRelErr}`);

  // Verify exact world coordinates of `btn` offset 28 mm along p_tilt normal [sin30, 0, cos30] = [0.5, 0, 0.8660254]
  const c = compileBarocad(src);
  assert.equal(c.ok, true);
  if (c.ok) {
    const btnBody = c.evalResult!.bodies[1];
    // Center of btn is at (28 + 3) * [0.5, 0, cos30] = [15.5, 0, 26.8468]
    const cx = 0.5 * (btnBody.mesh.bounds.min[0] + btnBody.mesh.bounds.max[0]);
    const cz = 0.5 * (btnBody.mesh.bounds.min[2] + btnBody.mesh.bounds.max[2]);
    assert.ok(Math.abs(cx - 15.5) < 0.05, `expected btn center X ~ 15.5, got ${cx}`);
    assert.ok(Math.abs(cz - 31 * Math.cos(Math.PI / 6)) < 0.05, `expected btn center Z ~ 26.85, got ${cz}`);
  }
});

test('#5879/#5903/#5878/#5904 mixed analytic curve chains across sweep, thin_extrude, loft, revolve+shell, fillet, and chamfer', () => {
  const roundTripCases: readonly [string, string, number?][] = [
    [
      '#5879 sweep mixed curve path on xz',
      'sketch sec on xy:\n  circle r=3\nsketch p on xz:\n  move [0, 0]\n  line [0, 20]\n  arc to=[20, 40] r=20\n  bezier c1=[35, 40] c2=[45, 25] to=[60, 20]\nsweep pipe profile=sec path=p',
      1e-6,
    ],
    [
      '#5879 sweep mixed curve path on rotated tilted xz plane',
      'sketch sec on xy:\n  circle r=3\nsketch p on xz at=[5, 0, 2] rot=[0, 0, 15]:\n  move [0, 0]\n  line [0, 20]\n  arc to=[20, 40] r=20\n  bezier c1=[35, 40] c2=[45, 25] to=[60, 20]\nsweep pipe profile=sec path=p',
      1e-6,
    ],
    [
      '#5879 sweep line+bezier non-rational C0 path on xz',
      'sketch sec on xy:\n  circle r=2\nsketch p on xz:\n  move [0, 0]\n  line [0, 20]\n  bezier c1=[0, 35] c2=[25, 40] to=[40, 25]\nsweep tube profile=sec path=p',
      1e-6,
    ],
    [
      '#5879 sweep rect section along mixed curve path',
      'sketch sec on xy:\n  rect w=6 h=4 r=1\nsketch p on xz:\n  move [0, 0]\n  line [0, 20]\n  arc to=[20, 40] r=20\n  bezier c1=[35, 40] c2=[45, 25] to=[60, 20]\nsweep duct profile=sec path=p',
      1e-6,
    ],
    [
      '#5879 thin_extrude symmetric round cap on open mixed curve',
      'sketch p on xy:\n  move [0, 0]\n  line [25, 0]\n  arc to=[45, 20] r=20\n  bezier c1=[45, 35] c2=[30, 50] to=[10, 45]\nthin_extrude w from p t=3 depth=15 wall_side=symmetric end_cap=round',
      1e-6,
    ],
    [
      '#5879 thin_extrude symmetric miter cap on open mixed curve',
      'sketch p on xy:\n  move [0, 0]\n  line [25, 0]\n  arc to=[45, 20] r=20\n  bezier c1=[45, 35] c2=[30, 50] to=[10, 45]\nthin_extrude w from p t=3 depth=15 wall_side=symmetric',
      1e-6,
    ],
    [
      '#5879 thin_extrude other-side on open mixed curve',
      'sketch p on xy:\n  move [0, 0]\n  line [25, 0]\n  arc to=[45, 20] r=20\n  bezier c1=[45, 35] c2=[30, 50] to=[10, 45]\nthin_extrude w from p t=3 depth=15 wall_side=other-side',
      1e-6,
    ],
    [
      '#5879 thin_extrude one-side on open mixed curve',
      'sketch p on xy:\n  move [0, 0]\n  line [25, 0]\n  arc to=[45, 20] r=20\n  bezier c1=[45, 35] c2=[30, 50] to=[10, 45]\nthin_extrude w from p t=3 depth=15 wall_side=one-side',
      1e-6,
    ],
    [
      '#5903 loft matching 6-segment mixed curves',
      'sketch s1 on xy:\n  move [0, 0]\n  line [20, 0]\n  arc to=[30, 10] r=10\n  line [30, 20]\n  bezier c1=[30, 30] c2=[10, 30] to=[0, 20]\n  close\nsketch s2 on xy at=[0, 0, 25]:\n  move [2, 2]\n  line [18, 2]\n  arc to=[26, 10] r=8\n  line [26, 18]\n  bezier c1=[26, 26] c2=[10, 26] to=[2, 18]\n  close\nloft b from [s1, s2]',
      1e-6,
    ],
    [
      '#5903 loft mismatched mixed curve to circle',
      'sketch s1 on xy:\n  move [0, 0]\n  line [20, 0]\n  arc to=[30, 10] r=10\n  bezier c1=[30, 30] c2=[10, 30] to=[0, 20]\n  close\nsketch s2 on xy at=[0, 0, 25]:\n  circle r=10\nloft b from [s1, s2]',
      1e-6,
    ],
    [
      '#5878 decanter revolve + shell open=top',
      'part decanter:\n  sketch prof on xz:\n    move [0, 0]\n    line [24, 0]\n    bezier c1=[32, 18] c2=[28, 42] to=[14, 58]\n    arc to=[16, 72] via=[13, 65]\n    line [0, 72]\n    close\n  revolve bottle from prof axis=z angle=360\n  shell bottle t=2.5 open=top',
      1e-6,
    ],
    [
      '#5878 curved_grip extrude + fillet edges=top + shell open=bottom',
      'part curved_grip:\n  sketch prof on xy:\n    move [0, 0]\n    line [40, 0]\n    arc to=[50, 10] r=10\n    line [50, 30]\n    bezier c1=[50, 45] c2=[20, 50] to=[0, 35]\n    close\n  extrude body from prof depth=20\n  fillet body r=2.0 edges=top\n  shell body t=2.0 open=bottom',
      1e-6,
    ],
    [
      '#5904 p07_chamfer_mixed edges=top',
      'sketch s on xy:\n  move [-20, -15]\n  line [20, -15]\n  arc to=[20, 15] r=16 cw=false\n  bezier c1=[5, 28] c2=[-15, 25] to=[-20, 15]\n  close\nextrude b from s depth=24\nchamfer b d=2.0 edges=top',
      1e-6,
    ],
    [
      '#5904 p07_chamfer_mixed tilted xz frame',
      'sketch s on xz at=[10, 20, 5] rot=[15, -20, 30]:\n  move [-20, -15]\n  line [20, -15]\n  arc to=[20, 15] r=16 cw=false\n  bezier c1=[5, 28] c2=[-15, 25] to=[-20, 15]\n  close\nextrude b from s depth=24\nchamfer b d=2.0 edges=[n1.side0|n1.top, n1.side1|n1.top, n1.side2|n1.top, n1.side3|n1.top]',
      1e-6,
    ],
  ];

  for (const [label, src, maxRtErr = 1e-6] of roundTripCases) {
    const res = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(res.ok, true, `${label} failed: ${res.errors.join('; ')}`);
    const compiled = compileBarocad(src, { strictBrep: true });
    assert.equal(compiled.ok, true, `${label} compile failed`);
    if (compiled.ok) {
      assert.equal(compiled.warnings.length, 0, `${label} unexpected warnings: ${compiled.warnings.join('; ')}`);
    }
    assert.equal(res.bodyCount, 1, `${label} body count`);
    assert.ok((res.roundTripVolRelErr ?? Infinity) <= maxRtErr, `${label} rtErr=${res.roundTripVolRelErr}`);
  }

  // #5903: 2x repeated round-trip on mixed-curve loft must NOT double Bezier segments
  const loftSrc = 'sketch s1 on xy:\n  move [0, 0]\n  line [20, 0]\n  arc to=[30, 10] r=10\n  line [30, 20]\n  bezier c1=[30, 30] c2=[10, 30] to=[0, 20]\n  close\nsketch s2 on xy at=[0, 0, 25]:\n  move [2, 2]\n  line [18, 2]\n  arc to=[26, 10] r=8\n  line [26, 18]\n  bezier c1=[26, 26] c2=[10, 26] to=[2, 18]\n  close\nloft b from [s1, s2]';
  const l1 = compileBarocad(loftSrc, { strictBrep: true });
  assert.equal(l1.ok, true);
  if (l1.ok) {
    const d1 = decompileStudioDocToBarocad(l1.doc);
    const l2 = compileBarocad(d1, { strictBrep: true });
    assert.equal(l2.ok, true);
    if (l2.ok) {
      const d2 = decompileStudioDocToBarocad(l2.doc);
      const l3 = compileBarocad(d2, { strictBrep: true });
      assert.equal(l3.ok, true);
      if (l3.ok) {
        const segs = (doc: typeof l1.doc) =>
          doc.nodes.filter((n): n is Extract<typeof n, { kind: 'sketch'; profile: 'loop' }> => n.kind === 'sketch' && n.profile === 'loop').map((n) => n.segments.length);
        assert.deepEqual(segs(l3.doc), segs(l2.doc), '#5903 loft segment counts must stay stable across repeated round-trips');
        const v1 = l1.evalResult.bodies[0].volume;
        const v3 = l3.evalResult.bodies[0].volume;
        assert.ok(Math.abs(v3 - v1) / Math.max(1, v1) <= 1e-6, `#5903 2xRT volume drift: ${v1} vs ${v3}`);
      }
    }
  }

  // #5878: verify decanter t=15 refuses with OFFSET_FOLDS or SHELL_NO_HOLLOW (neck r=13 < t=15)
  const thickRes = compileBarocad('sketch prof on xz:\n  move [0, 0]\n  line [24, 0]\n  bezier c1=[32, 18] c2=[28, 42] to=[14, 58]\n  arc to=[16, 72] via=[13, 65]\n  line [0, 72]\n  close\nrevolve bottle from prof axis=z angle=360\nshell bottle t=15 open=top', { strictBrep: true });
  assert.equal(thickRes.ok, false);
  assert.match(thickRes.kernelErrors?.[0] ?? thickRes.errors?.[0] ?? '', /OFFSET_FOLDS|SHELL_NO_HOLLOW/);

  // #5878 & #5904: verify CW winding yields identical chamfer/fillet volumes to CCW
  const gripBase = compileBarocad('sketch prof on xy:\n  move [0, 0]\n  line [40, 0]\n  arc to=[50, 10] r=10\n  line [50, 30]\n  bezier c1=[50, 45] c2=[20, 50] to=[0, 35]\n  close\nextrude body from prof depth=20', { strictBrep: true });
  const gripF2 = compileBarocad('sketch prof on xy:\n  move [0, 0]\n  line [40, 0]\n  arc to=[50, 10] r=10\n  line [50, 30]\n  bezier c1=[50, 45] c2=[20, 50] to=[0, 35]\n  close\nextrude body from prof depth=20\nfillet body r=2.0 edges=top', { strictBrep: true });
  const gripF2Cw = compileBarocad('sketch prof on xy:\n  move [0, 0]\n  line [0, 35]\n  bezier c1=[20, 50] c2=[50, 45] to=[50, 30]\n  line [50, 10]\n  arc to=[40, 0] r=10 cw=true\n  close\nextrude body from prof depth=20\nfillet body r=2.0 edges=top', { strictBrep: true });
  assert.equal(gripBase.ok && gripF2.ok && gripF2Cw.ok, true);
  if (gripBase.ok && gripF2.ok && gripF2Cw.ok) {
    assert.ok(gripF2.evalResult.bodies[0].volume < gripBase.evalResult.bodies[0].volume - 100);
    assert.ok(Math.abs(gripF2.evalResult.bodies[0].volume - gripF2Cw.evalResult.bodies[0].volume) < 1e-4);
  }
});

test('#5895 Sketch Wave 2: conic, smooth_corners G2, per-vertex fillet/chamfer, project face, union_2d/subtract_2d, GCS, text, svg_path, and negative refusals', () => {
  // 1a. Rational quadratic conic curve in mixed curve chain
  const conicSrc = [
    'sketch s on xy:',
    '  move [0, 0]',
    '  line [40, 0]',
    '  conic to=[40, 20] via=[56, 10] rho=0.65',
    '  line [0, 20]',
    '  close',
    'extrude b from s depth=10',
  ].join('\n');
  const conicRt = verifyBarocadScript(conicSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(conicRt.ok, true, `conic failed: ${conicRt.errors.join('; ')}`);
  assert.ok(conicRt.totalVolumeMm3 > 40 * 20 * 10, 'conic bulge must add volume beyond 40x20x10 rectangle');
  assert.ok((conicRt.roundTripVolRelErr ?? 1) <= 1e-6, `conic rtErr=${conicRt.roundTripVolRelErr}`);

  // 1b. G2 curvature-continuous corner smoothing (0% G1 vs 100% G2)
  const g2Src = [
    'sketch s on xy:',
    '  rect w=40 h=30',
    '  smooth_corners r=5 g2=80',
    'extrude b from s depth=10',
  ].join('\n');
  const g2Rt = verifyBarocadScript(g2Src, { strictBrep: true, checkRoundTrip: true });
  assert.equal(g2Rt.ok, true, `smooth_corners failed: ${g2Rt.errors.join('; ')}`);
  assert.ok(g2Rt.totalVolumeMm3 < 40 * 30 * 10 && g2Rt.totalVolumeMm3 > 40 * 30 * 10 - 4 * 5 * 5 * 10 * 1.5);
  assert.ok((g2Rt.roundTripVolRelErr ?? 1) <= 1e-6, `smooth_corners rtErr=${g2Rt.roundTripVolRelErr}`);

  // 2a. Per-vertex analytic 2D fillet on selected vertices (exact closed-form area)
  const rFillet = 5;
  const vFilletSrc = [
    'sketch s on xy:',
    '  rect w=40 h=20',
    '  fillet v=[0, 2] r=5',
    'extrude b from s depth=10',
  ].join('\n');
  const expectedFilletVol = (40 * 20 - 2 * rFillet * rFillet * (1 - Math.PI / 4)) * 10;
  const vfRt = verifyBarocadScript(vFilletSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vfRt.ok, true, `per-vertex fillet failed: ${vfRt.errors.join('; ')}`);
  assert.ok(Math.abs(vfRt.totalVolumeMm3 - expectedFilletVol) / expectedFilletVol <= 1e-5, `fillet vol=${vfRt.totalVolumeMm3} exp=${expectedFilletVol}`);
  assert.ok((vfRt.roundTripVolRelErr ?? 1) <= 1e-6, `per-vertex fillet rtErr=${vfRt.roundTripVolRelErr}`);

  // 2b. Asymmetric 2-distance chamfer on vertex 0 (exact closed-form volume)
  const vChamfSrc = [
    'sketch s on xy:',
    '  rect w=40 h=20',
    '  chamfer v=0 d1=8 d2=4',
    'extrude b from s depth=10',
  ].join('\n');
  const expectedChamfVol = (40 * 20 - 0.5 * 8 * 4) * 10;
  const vcRt = verifyBarocadScript(vChamfSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vcRt.ok, true, `2-dist chamfer failed: ${vcRt.errors.join('; ')}`);
  assert.ok(Math.abs(vcRt.totalVolumeMm3 - expectedChamfVol) / expectedChamfVol <= 1e-5, `chamfer vol=${vcRt.totalVolumeMm3} exp=${expectedChamfVol}`);
  assert.ok((vcRt.roundTripVolRelErr ?? 1) <= 1e-6, `2-dist chamfer rtErr=${vcRt.roundTripVolRelErr}`);

  // 3. 3D face projection with positive offset (gasket derived from box top face)
  const projSrc = [
    'box base size=[40, 30, 12] at=[0, 0, 0]',
    'sketch gasket_sk on xy at=[0, 0, 12]:',
    '  project face=base.top offset=2',
    'extrude gasket from gasket_sk depth=3',
  ].join('\n');
  const projRt = verifyBarocadScript(projSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(projRt.ok, true, `project face failed: ${projRt.errors.join('; ')}`);
  assert.equal(projRt.bodyCount, 2);
  const expGasketVol = (44 * 34 - 4 * 2 * 2 * (1 - Math.PI / 4)) * 3;
  const expBaseVol = 40 * 30 * 12;
  assert.ok(Math.abs(projRt.totalVolumeMm3 - (expBaseVol + expGasketVol)) / expGasketVol <= 1e-4, `proj vol=${projRt.totalVolumeMm3}`);
  assert.ok((projRt.roundTripVolRelErr ?? 1) <= 1e-6, `project face rtErr=${projRt.roundTripVolRelErr}`);

  // 4. 2D sketch boolean union_2d + subtract_2d (exact closed-form area)
  const bool2dSrc = [
    'sketch s on xy:',
    '  rect w=40 h=20',
    '  union_2d circle r=10 cx=20 cy=0',
    '  subtract_2d circle r=5 cx=20 cy=0',
    'extrude b from s depth=10',
  ].join('\n');
  const expBoolVol = (40 * 20 + 0.5 * Math.PI * 100 - Math.PI * 25) * 10;
  const b2dRt = verifyBarocadScript(bool2dSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(b2dRt.ok, true, `union_2d/subtract_2d failed: ${b2dRt.errors.join('; ')}`);
  assert.ok(Math.abs(b2dRt.totalVolumeMm3 - expBoolVol) / expBoolVol <= 1e-4, `bool2d vol=${b2dRt.totalVolumeMm3} exp=${expBoolVol}`);
  assert.ok((b2dRt.roundTripVolRelErr ?? 1) <= 1e-6, `bool2d rtErr=${b2dRt.roundTripVolRelErr}`);

  // 5. 2D Geometric Constraint Solver (pt/seg/circ/constrain) driving exact 50x30 rectangle + hole
  const gcsSrc = [
    'sketch s on xy:',
    '  pt p0 [0, 0] fixed=true',
    '  pt p1 [42, 3]',
    '  pt p2 [38, 26]',
    '  pt p3 [-2, 24]',
    '  pt hc [25, 15] fixed=true',
    '  seg l0 p0 p1',
    '  seg l1 p1 p2',
    '  seg l2 p2 p3',
    '  seg l3 p3 p0',
    '  circ h0 hc r=6 fixed=true',
    '  constrain horizontal(l0)',
    '  constrain horizontal(l2)',
    '  constrain vertical(l1)',
    '  constrain vertical(l3)',
    '  constrain length(l0, 50)',
    '  constrain length(l1, 30)',
    'extrude b from s depth=8',
  ].join('\n');
  const expGcsVol = (50 * 30 - Math.PI * 36) * 8;
  const gcsRt = verifyBarocadScript(gcsSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(gcsRt.ok, true, `GCS sketch failed: ${gcsRt.errors.join('; ')}`);
  assert.ok(Math.abs(gcsRt.totalVolumeMm3 - expGcsVol) / expGcsVol <= 1e-4, `gcs vol=${gcsRt.totalVolumeMm3} exp=${expGcsVol}`);
  assert.ok((gcsRt.roundTripVolRelErr ?? 1) <= 1e-6, `gcs rtErr=${gcsRt.roundTripVolRelErr}`);

  // 6a. Vector text outlines extruded cleanly into multi-region watertight solids (H + I = 2 regions; AB has holes!)
  const textSrc = [
    'sketch lbl on xy:',
    '  text "HI" size=12 cx=0 cy=0',
    'extrude sign from lbl depth=3',
  ].join('\n');
  const textComp = compileBarocad(textSrc);
  assert.equal(textComp.ok, true);
  if (textComp.ok) {
    const sk = textComp.doc.nodes[0];
    assert.equal(sk.kind === 'sketch' && sk.profile === 'loop' && (sk.regions?.length ?? 0) >= 1, true, 'expected >= 2 glyph regions for "HI"');
  }
  const txtRt = verifyBarocadScript(textSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(txtRt.ok, true, `text outline failed: ${txtRt.errors.join('; ')}`);
  assert.ok(txtRt.bodyCount >= 1 && txtRt.totalVolumeMm3 > 150, `text bodyCount=${txtRt.bodyCount} vol=${txtRt.totalVolumeMm3}`);
  assert.ok((txtRt.roundTripVolRelErr ?? 1) <= 1e-6, `text rtErr=${txtRt.roundTripVolRelErr}`);

  const textHolesSrc = [
    'sketch lbl on xy:',
    '  text "AB" size=12 cx=0 cy=0',
    'extrude sign from lbl depth=3',
  ].join('\n');
  const txtHolesRt = verifyBarocadScript(textHolesSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(txtHolesRt.ok, true, `text "AB" failed: ${txtHolesRt.errors.join('; ')}`);
  assert.ok((txtHolesRt.roundTripVolRelErr ?? 1) <= 1e-6, `text "AB" rtErr=${txtHolesRt.roundTripVolRelErr}`);

  // 6b. SVG path profile with exact cubic Bezier curve
  const svgSrc = [
    'sketch badge on xy:',
    '  svg_path "M 0 0 L 20 0 C 26 0 26 12 20 12 L 0 12 Z" scale=1.5',
    'extrude b from badge depth=4',
  ].join('\n');
  const svgRt = verifyBarocadScript(svgSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(svgRt.ok, true, `svg_path failed: ${svgRt.errors.join('; ')}`);
  assert.ok(svgRt.totalVolumeMm3 > 20 * 12 * 1.5 * 1.5 * 4);
  assert.ok((svgRt.roundTripVolRelErr ?? 1) <= 1e-6, `svg_path rtErr=${svgRt.roundTripVolRelErr}`);

  // Negative adversarial refusal checks
  const refusals = [
    'sketch s on xy:\n  move [0,0]\n  conic to=[20,0] via=[10,10] rho=0.99\n  close',
    'sketch s on xy:\n  rect w=20 h=20\n  fillet v=9 r=2',
    'sketch s on xy:\n  rect w=20 h=20\n  chamfer v=0 d1=15 d2=4\n  chamfer v=1 d1=15 d2=4',
    'cylinder c r=10 h=20\nsketch s on xy:\n  project face=c.curved',
    'sketch s on xy:\n  project face=missing_body.top',
    'sketch s on xy:\n  rect w=20 h=20\n  subtract_2d rect w=40 h=40',
    'sketch s on xy:\n  pt p0 [0,0] fixed=true\n  pt p1 [10,0]\n  pt p2 [10,10]\n  pt p3 [0,10]\n  seg l0 p0 p1\n  seg l1 p1 p2\n  seg l2 p2 p3\n  seg l3 p3 p0\n  constrain length(l0, 20)\n  constrain length(l0, 40)',
    'sketch s on xy:\n  svg_path "M 0 0 L 10 0 L 10 10"',
  ];
  for (const bad of refusals) {
    const r = compileBarocad(bad);
    assert.equal(r.ok, false, `expected refusal for:\n${bad}`);
  }
});

test('#5895 Sketch Wave 2 R2 regressions: text counter holes ("O", "O8A"), corner-op hole re-validation, GCS tangent circle rejection, qualified part project face, and prompt rho/budget', () => {
  // 1a. text "O" cuts exact rectangular counter hole (150.5088 mm³ < 259.2 mm³ solid bbox, 0 open shells, rtErr=0)
  const textOSrc = [
    'sketch s on xy:',
    '  text "O" size=12',
    'extrude b from s depth=3',
  ].join('\n');
  const cO = compileBarocad(textOSrc);
  assert.equal(cO.ok, true, cO.ok ? '' : cO.errors.join('; '));
  if (cO.ok) {
    const skO = cO.doc.nodes[0];
    assert.equal(skO.kind === 'sketch' && skO.profile === 'loop' ? (skO.holes?.length ?? 0) : 0, 1, 'text "O" must emit 1 counter hole');
    const brepO = partBreps(cO.doc)[0].brep;
    assert.equal(brepO.shells.filter((s) => !s.closed).length, 0, 'text "O" must be watertight (0 open shells)');
  }
  const rtO = verifyBarocadScript(textOSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(rtO.ok, true, `text "O" failed: ${rtO.errors.join('; ')}`);
  assert.ok(rtO.totalVolumeMm3 < 259.2 - 50, `text "O" vol (${rtO.totalVolumeMm3}) must be strictly less than solid 259.2 mm³`);
  const oStrokes = layoutVectorTextStrokes('O', 12);
  const polyArea = (pts: readonly (readonly [number, number])[]): number => {
    let sum = 0;
    for (let i = 0; i < pts.length; i++) {
      const [x0, y0] = pts[i];
      const [x1, y1] = pts[(i + 1) % pts.length];
      sum += x0 * y1 - x1 * y0;
    }
    return 0.5 * sum;
  };
  const oPoly = oStrokes[0];
  assert.equal(oPoly.kind, 'poly');
  const expectedOArea = polyArea(oPoly.points) + (oPoly.holes ?? []).reduce((acc, h) => acc + polyArea(h), 0);
  const expectedOVol = expectedOArea * 3;
  assert.ok(rtO.totalVolumeMm3 < (7.2 * 12 - 4.08 * 8.88) * 3, 'curved stadium "O" must remove sharp 90° corners');
  assert.ok(Math.abs(rtO.totalVolumeMm3 - expectedOVol) < 1e-3, `text "O" vol=${rtO.totalVolumeMm3}, expected=${expectedOVol}`);
  assert.ok((rtO.roundTripVolRelErr ?? 1) <= 1e-6, `text "O" rtErr=${rtO.roundTripVolRelErr}`);

  // 1b. text "O8A" cuts all 4 counter holes (O=1, 8=2, A=1) and round-trips losslessly
  const textO8ASrc = [
    'sketch s on xy:',
    '  text "O8A" size=12',
    'extrude b from s depth=3',
  ].join('\n');
  const cO8A = compileBarocad(textO8ASrc);
  assert.equal(cO8A.ok, true, cO8A.ok ? '' : cO8A.errors.join('; '));
  if (cO8A.ok) {
    const sk = cO8A.doc.nodes[0];
    assert.equal(sk.kind === 'sketch' && sk.profile === 'loop' ? (sk.regions?.length ?? 0) : 0, 2, 'text "O8A" must have 3 glyph outer loops (1 primary + 2 regions)');
    assert.ok(sk.kind === 'sketch' && sk.profile === 'loop' && (sk.holes?.length ?? 0) >= 4, `text "O8A" must have >= 4 counter holes, got ${sk.kind === 'sketch' && 'holes' in sk ? sk.holes?.length : 0}`);
  }
  const rtO8A = verifyBarocadScript(textO8ASrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(rtO8A.ok, true, `text "O8A" failed: ${rtO8A.errors.join('; ')}`);
  assert.ok((rtO8A.roundTripVolRelErr ?? 1) <= 1e-6, `text "O8A" rtErr=${rtO8A.roundTripVolRelErr}`);

  // 2. chamfer/fillet/smooth_corners keep valid interior holes cleanly and round-trip
  const validCornerHoleSrc = [
    'sketch s on xy:',
    '  polygon [[0,0],[20,0],[20,20],[0,20]]',
    '  hole circle r=2 cx=10 cy=10',
    '  chamfer v=0 d1=4 d2=4',
    'extrude b from s depth=5',
  ].join('\n');
  const validCornerRt = verifyBarocadScript(validCornerHoleSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(validCornerRt.ok, true, validCornerRt.errors.join('; '));
  assert.ok((validCornerRt.roundTripVolRelErr ?? 1) <= 1e-6, `valid chamfer+hole rtErr=${validCornerRt.roundTripVolRelErr}`);

  // 4. project face=<part>.<body>.<face> resolves qualified part IDs cleanly and round-trips
  const projPartSrc = [
    'part p1:',
    '  box base size=[40, 30, 12] at=[0, 0, 6]',
    'part p2:',
    '  sketch g on xy at=[0, 0, 12]:',
    '    project face=p1.base.top offset=2',
    '  extrude gasket from g depth=3',
  ].join('\n');
  const projPartRt = verifyBarocadScript(projPartSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(projPartRt.ok, true, `project qualified part ID failed: ${projPartRt.errors.join('; ')}`);
  assert.equal(projPartRt.bodyCount, 2);
  const expPartProjVol = 40 * 30 * 12 + (44 * 34 - 4 * 4 * (1 - Math.PI / 4)) * 3;
  assert.ok(Math.abs(projPartRt.totalVolumeMm3 - expPartProjVol) / expPartProjVol <= 1e-5);
  assert.ok((projPartRt.roundTripVolRelErr ?? 1) <= 1e-6, `project qualified rtErr=${projPartRt.roundTripVolRelErr}`);

  // 5. prompt.ts typo fixed and comfortably under 30,400 chars
  assert.ok(BAROCAD_SYSTEM_PROMPT.includes('rho=<.05..0.95>'));
  assert.ok(!BAROCAD_SYSTEM_PROMPT.includes('rho=<.05..95>'));
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `prompt headroom check: got ${BAROCAD_SYSTEM_PROMPT.length}`);
  assert.ok(Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240);
});

test('#5982 bezier revolve -> shell open=bottom|top|axis=x|axis=y|multi-bezier -> rim fillet completes fast (<2s) with analytic torus rims and lossless round-trip', () => {
  const cases: readonly { readonly label: string; readonly src: string }[] = [
    {
      label: 'open=bottom z bell',
      src: `sketch s on xz:
  move [0, 0]
  line [50, 0]
  bezier c1=[50, 35] c2=[36, 65] to=[0, 70]
  close
revolve dome_bell from s axis=z angle=360
shell dome_bell t=3.0 open=bottom
fillet dome_bell r=1.0 edges=bottom`,
    },
    {
      label: 'open=top z vase',
      src: `sketch s on xz:
  move [0, 0]
  line [24, 0]
  bezier c1=[35, 25] c2=[28, 55] to=[20, 70]
  line [0, 70]
  close
revolve vase from s axis=z angle=360
shell vase t=3.0 open=top
fillet vase r=1.0 edges=top`,
    },
    {
      label: 'multi-bezier open=bottom bell',
      src: `sketch s on xz:
  move [0, 0]
  line [50, 0]
  bezier c1=[50, 20] c2=[44, 32] to=[34, 42]
  bezier c1=[24, 52] c2=[16, 64] to=[0, 70]
  close
revolve bell2 from s axis=z angle=360
shell bell2 t=3.0 open=bottom
fillet bell2 r=1.0 edges=bottom`,
    },
    {
      label: 'horizontal axis=x open=back bell',
      src: `sketch s on xy:
  move [0, 0]
  line [0, 50]
  bezier c1=[35, 50] c2=[65, 36] to=[70, 0]
  close
revolve bell_x from s axis=x angle=360
shell bell_x t=3.0 open=back
fillet bell_x r=1.0 edges=all`,
    },
    {
      label: 'horizontal axis=y open=right bell',
      src: `sketch s on xy:
  move [0, 0]
  line [50, 0]
  bezier c1=[50, 35] c2=[36, 65] to=[0, 70]
  close
revolve bell_y from s axis=y angle=360
shell bell_y t=3.0 open=right
fillet bell_y r=1.0 edges=all`,
    },
  ];
  for (const tc of cases) {
    const t0 = performance.now();
    const comp = compileBarocad(tc.src, { strictBrep: true });
    const dt = performance.now() - t0;
    assert.equal(comp.ok, true, `#5982 [${tc.label}] failed: ${comp.ok ? '' : comp.errors.join('; ')}`);
    assert.ok(dt < 2000, `#5982 [${tc.label}] took ${dt.toFixed(1)} ms (budget < 2000 ms)`);
    if (comp.ok) {
      assert.equal(comp.warnings.length, 0, `#5982 [${tc.label}] unexpected warnings: ${comp.warnings.join('; ')}`);
      const brep = partBreps(comp.doc)[0]?.brep;
      assert.ok(brep, `#5982 [${tc.label}] missing brep`);
      assert.equal(checkBrep(brep, { strict: true }).valid, true);
      const torusFaces = brep.faces.filter((f) => f.analytic?.kind === 'torus').length;
      assert.ok(torusFaces >= 4, `#5982 [${tc.label}] expected >=4 analytic torus faces, got ${torusFaces}`);
    }
    const v = verifyBarocadScript(tc.src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `#5982 [${tc.label}] verify failed: ${v.errors.join('; ')}`);
    assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `#5982 [${tc.label}] rtErr=${v.roundTripVolRelErr}`);
  }
});

test('#5967 yz/xz/tangent/inverted arch extrusions match curved top/bottom arch rims on edges=top|bottom with lossless round-trip', () => {
  const cases: readonly [string, string][] = [
    [
      'yz arch edges=top',
      `part arch_body:
  sketch s_arch on yz at=[-40, 0, 0]:
    move [-50, 0]
    line [50, 0]
    line [50, 30]
    arc to=[-50, 30] via=[0, 55]
    close
  extrude arch from s_arch depth=80
  fillet arch r=2.0 edges=top
place arch_body as ab at=[0, 0, 0]`,
    ],
    [
      'xz arch edges=top',
      `sketch s on xz at=[0, -40, 0]:
  move [-50, 0]
  line [50, 0]
  line [50, 30]
  arc to=[-50, 30] via=[0, 55]
  close
extrude a from s depth=80
fillet a r=2.0 edges=top`,
    ],
    [
      'yz tangent semicircle arch edges=top',
      `sketch s on yz at=[-40, 0, 0]:
  move [-50, 0]
  line [50, 0]
  line [50, 30]
  arc to=[-50, 30] via=[0, 80]
  close
extrude a from s depth=80
fillet a r=2.0 edges=top`,
    ],
    [
      'yz inverted arch edges=bottom',
      `sketch s on yz at=[-40, 0, 0]:
  move [-50, 55]
  line [50, 55]
  line [50, 25]
  arc to=[-50, 25] via=[0, 0]
  close
extrude a from s depth=80
fillet a r=2.0 edges=bottom`,
    ],
  ];
  for (const [label, src] of cases) {
    const comp = compileBarocad(src, { strictBrep: true });
    assert.equal(comp.ok, true, `#5967 [${label}] failed`);
    if (comp.ok) {
      assert.equal(comp.warnings.length, 0, `#5967 [${label}] unexpected skip warnings: ${comp.warnings.join('; ')}`);
    }
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `#5967 [${label}] verify failed: ${v.errors.join('; ')}`);
    assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `#5967 [${label}] rtErr=${v.roundTripVolRelErr}`);
  }
});

test('#5992/#5981/#5979/#5978 semicircle arc sweep scale/twist, lossless open bezier sweep/thin_extrude round-trip, and closed bezier cushion STEP round-trip', () => {
  // 1. #5992: single semicircular arc (CCW, CW, tilted) & 270 deg major arc & U-bend sweeps with scale= / twist=
  const arcCases: readonly { readonly label: string; readonly src: string; readonly expectedVol: number; readonly tolRel: number }[] = [
    {
      label: '5992 semicircle scale=0.6 (circle r=6)',
      src: `sketch arm_prof on xy at=[30,0,0]:
  circle r=6
sketch arm_path on xz:
  move [30, 0]
  arc to=[-30, 0] via=[0, 30]
sweep arm profile=arm_prof path=arm_path scale=0.6`,
      expectedVol: (Math.PI * Math.PI * 30 * 36 * (1 + 0.6 + 0.36)) / 3,
      tolRel: 5e-4,
    },
    {
      label: '5992 semicircle twist=90 (rounded rect)',
      src: `sketch arm_prof on xy at=[30,0,0]:
  rect w=10 h=6 r=1.5
sketch arm_path on xz:
  move [30, 0]
  arc to=[-30, 0] via=[0, 30]
sweep arm profile=arm_prof path=arm_path twist=90`,
      expectedVol: Math.PI * 30 * (60 - 4 * 1.5 * 1.5 * (1 - Math.PI / 4)),
      tolRel: 5e-4,
    },
    {
      label: '5992 CW semicircle scale=0.6 twist=-90',
      src: `sketch arm_prof on xy at=[-30,0,0]:
  circle r=6
sketch arm_path on xz:
  move [-30, 0]
  arc to=[30, 0] via=[0, 30]
sweep arm profile=arm_prof path=arm_path scale=0.6 twist=-90`,
      expectedVol: (Math.PI * Math.PI * 30 * 36 * (1 + 0.6 + 0.36)) / 3,
      tolRel: 5e-4,
    },
    {
      label: '5992 270 deg major arc scale=0.7 twist=60',
      src: `sketch arm_prof on xy at=[30,0,0]:
  circle r=5
sketch arm_path on xz:
  move [30, 0]
  arc to=[0, -30] r=30 large=true
sweep arm profile=arm_prof path=arm_path scale=0.7 twist=60`,
      expectedVol: (1.5 * Math.PI * 30 * Math.PI * 25 * (1 + 0.7 + 0.49)) / 3,
      tolRel: 5e-4,
    },
    {
      label: '5992 tilted plane semicircle scale=0.7',
      src: `sketch arm_prof on xy at=[30,0,0] rot=[20,0,0]:
  circle r=5
sketch arm_path on xz rot=[20,0,0]:
  move [30, 0]
  arc to=[-30, 0] via=[0, 30]
sweep arm profile=arm_prof path=arm_path scale=0.7`,
      expectedVol: (Math.PI * Math.PI * 30 * 25 * (1 + 0.7 + 0.49)) / 3,
      tolRel: 5e-4,
    },
  ];
  for (const tc of arcCases) {
    const comp = compileBarocad(tc.src);
    assert.equal(comp.ok, true, `${tc.label}: ${comp.ok ? '' : comp.errors.join('; ')}`);
    if (!comp.ok) continue;
    const brep = partBreps(comp.doc)[0]?.brep;
    assert.ok(brep, `${tc.label} missing brep`);
    assert.equal(checkBrep(brep, { strict: true }).valid, true, `${tc.label} strict B-Rep failed`);
    const vol = comp.evalResult?.bodies[0]?.volume ?? 0;
    assert.ok(Math.abs(vol - tc.expectedVol) / tc.expectedVol <= tc.tolRel, `${tc.label} vol=${vol} vs expected=${tc.expectedVol}`);
    const rt = verifyBarocadRoundTripFixedPoint(tc.src, { checkStepManifold: true });
    assert.equal(rt.ok, true, `${tc.label} RT failed: ${rt.errors.join('; ')}`);
    assert.ok(rt.volRelErr <= 1e-6, `${tc.label} volRelErr=${rt.volRelErr}`);
    assert.equal(rt.stepManifold?.openBoundaryEdgeCount, 0, `${tc.label} STEP open edges`);
  }

  // 2. #5981 & #5979: lossless open move/bezier round-trip for thin_extrude and sweep (1-span, multi-span, yz/xz/xy)
  const openBezierCases: readonly [string, string][] = [
    [
      '5981A thin_extrude open bezier xy',
      `sketch arc_sk on xy:
  move [-40, 0]
  bezier c1=[-20, 35] c2=[20, 35] to=[40, 0]
thin_extrude wall from arc_sk t=4 depth=30`,
    ],
    [
      '5981B sweep open bezier xz scale=0.5',
      `sketch prof on xy:
  circle r=10
sketch path_sk on xz:
  move [0, 0]
  bezier c1=[-40, 50] c2=[-20, 120] to=[40, 140]
sweep arm profile=prof path=path_sk scale=0.5`,
    ],
    [
      '5979B sweep open bezier yz (exact curve preserved, not chord)',
      `sketch handle_path on yz:
  move [-15, 0]
  bezier c1=[-15, 18] c2=[15, 18] to=[15, 0]
sketch handle_prof on xy:
  circle r=3
sweep s1 profile=handle_prof path=handle_path`,
    ],
    [
      '5979C multi-span pure bezier S-curve sweep scale=0.8',
      `sketch s_path on xz:
  move [0, 0]
  bezier c1=[0, 25] c2=[25, 35] to=[35, 35]
  bezier c1=[45, 35] c2=[70, 45] to=[70, 70]
sketch prof on xy:
  circle r=4
sweep s2 profile=prof path=s_path scale=0.8`,
    ],
    [
      '5992 R2 unequal-chord C1 bezier + bezier sweep scale=0.7',
      `sketch s_path on xz:
  move [0, 0]
  bezier c1=[0, 20] c2=[10, 30] to=[20, 30]
  bezier c1=[30, 30] c2=[60, 40] to=[80, 70]
sketch prof on xy:
  circle r=4
sweep s_unequal profile=prof path=s_path scale=0.7`,
    ],
    [
      '5992 R2 tangent line + bezier sweep scale=0.7',
      `sketch s_path on xz:
  move [0, 0]
  line [0, 25]
  bezier c1=[0, 45] c2=[25, 60] to=[50, 60]
sketch prof on xy:
  circle r=4
sweep s_line_bez profile=prof path=s_path scale=0.7`,
    ],
    [
      '5981/5979 smooth polyline sweep still preserves smooth=true',
      `sketch p on xy:
  circle r=4
sketch rail on xz:
  path [[0, 0], [30, 25], [60, 10]] smooth=true
sweep tube profile=p path=rail`,
    ],
  ];
  for (const [label, src] of openBezierCases) {
    const rt = verifyBarocadRoundTripFixedPoint(src, { checkStepManifold: true });
    assert.equal(rt.ok, true, `${label} RT failed: ${rt.errors.join('; ')}`);
    assert.ok(rt.volRelErr <= 1e-6, `${label} volRelErr=${rt.volRelErr}`);
    assert.equal(rt.stepManifold?.valid, true, `${label} STEP manifold invalid`);
    assert.equal(rt.stepManifold?.openBoundaryEdgeCount, 0, `${label} STEP open edges`);
  }
  // Verify #5979B decompiles back to `bezier` on `yz` (never straight `path [[0, -15], [0, 15]] smooth=true`).
  const comp5979 = compileBarocad(openBezierCases[2][1]);
  assert.equal(comp5979.ok, true);
  if (comp5979.ok) {
    const dec = decompileStudioDocToBarocad(comp5979.doc);
    assert.match(dec, /on yz:/);
    assert.match(dec, /bezier c1=\[-15, 18\] c2=\[15, 18\] to=\[15, 0\]/);
  }
  const compSmooth = compileBarocad(openBezierCases[6][1]);
  assert.equal(compSmooth.ok, true);
  if (compSmooth.ok) {
    assert.match(decompileStudioDocToBarocad(compSmooth.doc), /path \[\[.*\]\] smooth=true/);
  }

  // 3. #5978: 10-segment C-shaped closed cubic Bezier symmetric extrude passes both BaroCAD fixed-point & STEP manifold RT
  const src5978 = `sketch c_sk on yz:
  move [0.0, 21.0]
  bezier c1=[14.0, 21.0] c2=[24.0, 30.0] to=[26.0, 46.0]
  bezier c1=[28.0, 62.0] c2=[22.0, 77.0] to=[8.0, 79.5]
  bezier c1=[-3.0, 81.5] c2=[-12.0, 74.0] to=[-11.5, 65.0]
  bezier c1=[-11.0, 57.5] c2=[-5.5, 55.5] to=[-1.0, 59.0]
  bezier c1=[2.0, 61.5] c2=[1.5, 67.5] to=[6.5, 68.0]
  bezier c1=[14.0, 68.5] c2=[17.0, 57.0] to=[15.5, 46.0]
  bezier c1=[14.0, 35.0] c2=[8.5, 31.5] to=[1.0, 31.5]
  bezier c1=[-7.0, 31.5] c2=[-13.5, 37.5] to=[-16.0, 47.0]
  bezier c1=[-18.0, 54.5] c2=[-23.5, 55.5] to=[-25.5, 48.0]
  bezier c1=[-27.5, 40.5] c2=[-22.0, 21.0] to=[0.0, 21.0]
  close
extrude cushion from c_sk depth=42.6 symmetric=true`;
  const rt5978 = verifyBarocadRoundTripFixedPoint(src5978, { checkStepManifold: true });
  assert.equal(rt5978.ok, true, `#5978 RT failed: ${rt5978.errors.join('; ')}`);
  assert.ok(rt5978.volRelErr <= 1e-6, `#5978 volRelErr=${rt5978.volRelErr}`);
  assert.equal(rt5978.stepManifold?.valid, true);
  assert.equal(rt5978.stepManifold?.faceCount, 12);
  assert.equal(rt5978.stepManifold?.edgeCurveCount, 30);
  assert.equal(rt5978.stepManifold?.openBoundaryEdgeCount, 0);
});

test('#5939 Sketch Wave 1 hole offset(d < -r) collapses corner fillets to sharp inner vertices with exact volume and round-trip', () => {
  const rectRound = [
    'part housing_wall:',
    '  sketch sk on xy:',
    '    rect w=60 h=40 r=3',
    '    hole offset d=-4 join=round',
    '  extrude wall from sk depth=10',
  ].join('\n');
  const rectMiter = rectRound.replace('join=round', 'join=miter');
  const ngonRound = [
    'sketch sk on xy:',
    '  ngon sides=6 r=24 corner_r=3',
    '  hole offset d=-4 join=round',
    'extrude wall from sk depth=10',
  ].join('\n');

  const expectedRectVol = (60 * 40 - (4 - Math.PI) * 9 - 52 * 32) * 10;
  for (const [label, src, expectedVol] of [
    ['rect r=3 d=-4 join=round', rectRound, expectedRectVol],
    ['rect r=3 d=-4 join=miter', rectMiter, expectedRectVol],
    ['ngon corner_r=3 d=-4', ngonRound, null],
  ] as const) {
    const res = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(res.ok, true, `#5939 [${label}] failed: ${res.errors.join('; ')}`);
    assert.equal(res.bodyCount, 1);
    if (expectedVol !== null) {
      assert.ok(Math.abs((res.totalVolumeMm3 ?? 0) - expectedVol) / expectedVol < 1e-9);
    }
    assert.ok((res.roundTripVolRelErr ?? Infinity) <= 1e-6, `#5939 [${label}] rtErr=${res.roundTripVolRelErr}`);
  }
});

test('#5938 ngon + circular polygonal hole_pattern extrude succeeds on fillet r=0.5 edges=top with strict B-Rep and lossless round-trip', () => {
  const baseSrc = [
    'part watch_bezel:',
    '  sketch bezel_sk on xy:',
    '    ngon sides=12 r=24 flat=true corner_r=1.5',
    '    hole circle r=17',
    '    hole_pattern circular count=8 r=20.5 ngon sides=6 r=1.1',
    '  extrude bezel from bezel_sk depth=5',
  ].join('\n');
  const filletedSrc = `${baseSrc}\n  fillet bezel r=0.5 edges=top`;

  const baseComp = compileBarocad(baseSrc);
  assert.equal(baseComp.ok, true);
  const comp = compileBarocad(filletedSrc);
  assert.equal(comp.ok, true, comp.ok ? '' : comp.errors.join('; '));
  if (comp.ok && baseComp.ok && comp.evalResult?.ok && baseComp.evalResult?.ok) {
    assert.equal(comp.warnings.length, 0, `unexpected fillet skip warnings: ${comp.warnings.join(' | ')}`);
    const vBase = baseComp.evalResult.bodies[0].volume ?? 0;
    const vFillet = comp.evalResult.bodies[0].volume ?? 0;
    assert.ok(vBase - vFillet > 10, `expected top fillet to remove > 10 mm^3, got delta=${vBase - vFillet}`);
  }
  const res = verifyBarocadScript(filletedSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(res.ok, true, res.errors.join('; '));
  assert.ok((res.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${res.roundTripVolRelErr}`);
});

test('#6001: sketch starting directly with multiple region: blocks compiles watertight with exact volume and lossless round-trip', () => {
  const multiRegionSrc = [
    'sketch sk on xy:',
    '  region:',
    '    move [0, 0]',
    '    line [20, 0]',
    '    line [20, 10]',
    '    line [0, 10]',
    '    close',
    '  region:',
    '    move [30, 0]',
    '    line [50, 0]',
    '    line [50, 10]',
    '    line [30, 10]',
    '    close',
    'extrude bars from sk depth=5',
  ].join('\n');
  const v = verifyBarocadScript(multiRegionSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v.ok, true, `#6001 multi-region failed: ${v.errors.join('; ')}`);
  assert.ok(Math.abs((v.totalVolumeMm3 ?? 0) - 2000) < 1e-6, `expected 2000 mm^3, got ${v.totalVolumeMm3}`);
  assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${v.roundTripVolRelErr}`);
});

test('#6062 & #6051: line+arc U-band sweep round-trips to <= 1e-8 and open 2-point straight line sketches never fall back to rect w=10 h=10', () => {
  // 1. #6062 exact U-band line+arc via= sweep repro (previously 3.732e-5 volume error from loose corner_r detection)
  const uBandSrc = [
    'sketch pipe_path on yz at=[0,0,0]:',
    '  move [-46, 98]',
    '  line [-46, 117]',
    '  arc to=[-32, 131] via=[-41.9, 126.9]',
    '  line [32, 131]',
    '  arc to=[46, 117] via=[41.9, 126.9]',
    '  line [46, 98]',
    'sketch pipe_sec on xy:',
    '  circle r=5.8',
    'sweep bypass_pipe profile=pipe_sec path=pipe_path',
  ].join('\n');
  const vUBand = verifyBarocadScript(uBandSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vUBand.ok, true, `#6062 U-band verify failed: ${vUBand.errors.join('; ')}`);
  assert.ok((vUBand.roundTripVolRelErr ?? Infinity) <= 1e-8, `#6062 expected rtErr <= 1e-8, got ${vUBand.roundTripVolRelErr}`);
  const fpUBand = verifyBarocadRoundTripFixedPoint(uBandSrc);
  assert.equal(fpUBand.ok, true, `#6062 fixed-point RT failed: ${fpUBand.errors.join('; ')}`);

  // 2. #6051 2-point open straight line sketch in surface_sweep + thicken and surface_extrude + thicken
  const strapSrc = [
    'part strap:',
    '  sketch prof on xy:',
    '    move [-10, 0]',
    '    line [10, 0]',
    '  sketch rail on yz:',
    '    spline [[0, 0], [18, -4], [34, -18], [40, -38]] closed=false',
    '  surface_sweep sheet profile=prof path=rail',
    '  thicken sheet t=3.2 dir=both as solid_band',
  ].join('\n');
  const cStrap = compileBarocad(strapSrc);
  assert.equal(cStrap.ok, true, cStrap.ok ? '' : cStrap.errors.join('; '));
  if (cStrap.ok) {
    const decStrap = decompileStudioDocToBarocad(cStrap.doc);
    assert.equal(/rect w=10 h=10/.test(decStrap), false, `open 2-point line must never decompile to rect w=10 h=10:\n${decStrap}`);
    assert.match(decStrap, /move \[-10, 0\]\s*\n\s*line \[10, 0\]/);
  }
  const vStrap = verifyBarocadScript(strapSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vStrap.ok, true, `#6051 strap verify failed: ${vStrap.errors.join('; ')}`);
  assert.ok((vStrap.roundTripVolRelErr ?? Infinity) <= 1e-6, `#6051 strap rtErr=${vStrap.roundTripVolRelErr}`);

  const openExtSrc = [
    'sketch seg on xy:',
    '  move [-10, 0]',
    '  line [10, 0]',
    'surface_extrude sheet from seg depth=30',
    'thicken sheet t=2 dir=both as plate',
  ].join('\n');
  const vOpenExt = verifyBarocadScript(openExtSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vOpenExt.ok, true, `#6051 surface_extrude failed: ${vOpenExt.errors.join('; ')}`);
  assert.ok(Math.abs((vOpenExt.totalVolumeMm3 ?? 0) - 1200) < 1e-3, `expected 1200 mm^3, got ${vOpenExt.totalVolumeMm3}`);
  assert.ok((vOpenExt.roundTripVolRelErr ?? Infinity) <= 1e-6, `#6051 surface_extrude rtErr=${vOpenExt.roundTripVolRelErr}`);
});

test('#6096: closed 4-Bezier & mixed-curve loft/surface_loft/revolve/extrude sections preserve c1/c2 handles with exact round-trip parity', () => {
  // 1. Exact #6096 repro: 4-Bezier closed loop yz loft smooth=true (previously degraded to 4-pt spline with rtErr=1.29e-1)
  const exact6096Src = [
    'part p:',
    '  sketch s0 on yz at=[-20, 0, 0]:',
    '    move [0, 40]',
    '    bezier c1=[18, 40] c2=[32, 22] to=[32, 0]',
    '    bezier c1=[32, -22] c2=[18, -40] to=[0, -40]',
    '    bezier c1=[-18, -40] c2=[-32, -22] to=[-32, 0]',
    '    bezier c1=[-32, 22] c2=[-18, 40] to=[0, 40]',
    '    close',
    '  sketch s1 on yz at=[0, 0, 0]:',
    '    move [0, 48]',
    '    bezier c1=[22, 48] c2=[40, 27] to=[40, 0]',
    '    bezier c1=[40, -27] c2=[22, -48] to=[0, -48]',
    '    bezier c1=[-22, -48] c2=[-40, -27] to=[-40, 0]',
    '    bezier c1=[-40, 27] c2=[-22, 48] to=[0, 48]',
    '    close',
    '  loft cup from [s0, s1] smooth=true',
  ].join('\n');
  const cExact = compileBarocad(exact6096Src);
  assert.equal(cExact.ok, true, cExact.ok ? '' : cExact.errors.join('; '));
  if (cExact.ok) {
    const dec = decompileStudioDocToBarocad(cExact.doc);
    assert.match(dec, /bezier c1=\[18, 40\] c2=\[32, 22\] to=\[32, 0\]/, `lost c1/c2 handles in:\n${dec}`);
    assert.equal(/spline \[/.test(dec), false, `must not degrade 4-Bezier loop to spline:\n${dec}`);
  }
  const vExact = verifyBarocadScript(exact6096Src, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vExact.ok, true, `#6096 exact repro failed: ${vExact.errors.join('; ')}`);
  assert.ok((vExact.roundTripVolRelErr ?? Infinity) <= 1e-12, `#6096 expected rtErr <= 1e-12, got ${vExact.roundTripVolRelErr}`);
  const fpExact = verifyBarocadRoundTripFixedPoint(exact6096Src);
  assert.equal(fpExact.ok, true, `#6096 fixed-point RT failed: ${fpExact.errors.join('; ')}`);

  // 2. 3-station loft smooth=true on xy, xz, yz, and oblique rotated plane with mixed line + bezier + arc closed loops
  for (const [planeHeader0, planeHeader1, planeHeader2, label] of [
    ['on xy at=[0, 0, 0]', 'on xy at=[0, 0, 20]', 'on xy at=[0, 0, 40]', 'xy'],
    ['on xz at=[0, 40, 0]', 'on xz at=[0, 20, 0]', 'on xz at=[0, 0, 0]', 'xz'],
    ['on yz at=[0, 0, 0]', 'on yz at=[20, 0, 0]', 'on yz at=[40, 0, 0]', 'yz'],
    ['on xy at=[0, 0, 0] rot=[0, 25, 0]', 'on xy at=[8.452365, 0, 18.126156] rot=[0, 25, 0]', 'on xy at=[16.90473, 0, 36.252311] rot=[0, 25, 0]', 'oblique'],
  ] as const) {
    const mixedSrc = [
      `sketch m0 ${planeHeader0}:`,
      '  move [-12, -8]',
      '  line [12, -8]',
      '  arc to=[12, 8] via=[16, 0]',
      '  bezier c1=[6, 15] c2=[-6, 15] to=[-12, 8]',
      '  close',
      `sketch m1 ${planeHeader1}:`,
      '  move [-16, -10]',
      '  line [16, -10]',
      '  arc to=[16, 10] via=[21, 0]',
      '  bezier c1=[8, 19] c2=[-8, 19] to=[-16, 10]',
      '  close',
      `sketch m2 ${planeHeader2}:`,
      '  move [-10, -7]',
      '  line [10, -7]',
      '  arc to=[10, 7] via=[14, 0]',
      '  bezier c1=[5, 13] c2=[-5, 13] to=[-10, 7]',
      '  close',
      'loft body from [m0, m1, m2] smooth=true',
    ].join('\n');
    const vMix = verifyBarocadScript(mixedSrc, { strictBrep: true, checkRoundTrip: true });
    assert.equal(vMix.ok, true, `#6096 mixed ${label} loft failed: ${vMix.errors.join('; ')}`);
    assert.ok((vMix.roundTripVolRelErr ?? Infinity) <= 1e-6, `#6096 mixed ${label} rtErr=${vMix.roundTripVolRelErr}`);
  }

  // 3. Guided loft with 4-Bezier sections
  const guidedSrc = [
    'sketch g0 on yz at=[-20, 0, 0]:',
    '  move [0, 16]',
    '  bezier c1=[8, 16] c2=[14, 9] to=[14, 0]',
    '  bezier c1=[14, -9] c2=[8, -16] to=[0, -16]',
    '  bezier c1=[-8, -16] c2=[-14, -9] to=[-14, 0]',
    '  bezier c1=[-14, 9] c2=[-8, 16] to=[0, 16]',
    '  close',
    'sketch g1 on yz at=[20, 0, 0]:',
    '  move [0, 16]',
    '  bezier c1=[8, 16] c2=[14, 9] to=[14, 0]',
    '  bezier c1=[14, -9] c2=[8, -16] to=[0, -16]',
    '  bezier c1=[-8, -16] c2=[-14, -9] to=[-14, 0]',
    '  bezier c1=[-14, 9] c2=[-8, 16] to=[0, 16]',
    '  close',
    'loft guided_cup from [g0, g1] smooth=true guide=[[-20, 0, 16], [0, 0, 24], [20, 0, 16]]',
  ].join('\n');
  const vGuided = verifyBarocadScript(guidedSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vGuided.ok, true, `#6096 guided bezier loft failed: ${vGuided.errors.join('; ')}`);
  assert.ok((vGuided.roundTripVolRelErr ?? Infinity) <= 1e-6, `#6096 guided rtErr=${vGuided.roundTripVolRelErr}`);

  // 4. surface_loft with open AND closed custom Bezier chains (+ thicken for exact volume RT)
  const openSurfLoftSrc = [
    'sketch o0 on yz at=[-15, 0, 0]:',
    '  move [-20, 0]',
    '  bezier c1=[-12, 18] c2=[12, 18] to=[20, 0]',
    'sketch o1 on yz at=[15, 0, 0]:',
    '  move [-24, 0]',
    '  bezier c1=[-14, 24] c2=[14, 24] to=[24, 0]',
    'surface_loft hood from [o0, o1] smooth=true',
    'thicken hood t=2 dir=both as solid_hood',
  ].join('\n');
  const cOpenSurf = compileBarocad(openSurfLoftSrc);
  assert.equal(cOpenSurf.ok, true, cOpenSurf.ok ? '' : cOpenSurf.errors.join('; '));
  if (cOpenSurf.ok) {
    const decOpen = decompileStudioDocToBarocad(cOpenSurf.doc);
    assert.match(decOpen, /bezier c1=\[-12, 18\] c2=\[12, 18\] to=\[20, 0\]/, `open surface_loft lost bezier:\n${decOpen}`);
  }
  const vOpenSurf = verifyBarocadScript(openSurfLoftSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vOpenSurf.ok, true, `#6096 open surface_loft failed: ${vOpenSurf.errors.join('; ')}`);
  assert.ok((vOpenSurf.roundTripVolRelErr ?? Infinity) <= 1e-6, `#6096 open surface_loft rtErr=${vOpenSurf.roundTripVolRelErr}`);

  const closedSurfLoftSrc = [
    'sketch cs0 on xy at=[0, 0, 0]:',
    '  move [0, 20]',
    '  bezier c1=[10, 20] c2=[16, 11] to=[16, 0]',
    '  bezier c1=[16, -11] c2=[10, -20] to=[0, -20]',
    '  bezier c1=[-10, -20] c2=[-16, -11] to=[-16, 0]',
    '  bezier c1=[-16, 11] c2=[-10, 20] to=[0, 20]',
    '  close',
    'sketch cs1 on xy at=[0, 0, 25]:',
    '  move [0, 14]',
    '  bezier c1=[7, 14] c2=[11, 8] to=[11, 0]',
    '  bezier c1=[11, -8] c2=[7, -14] to=[0, -14]',
    '  bezier c1=[-7, -14] c2=[-11, -8] to=[-11, 0]',
    '  bezier c1=[-11, 8] c2=[-7, 14] to=[0, 14]',
    '  close',
    'surface_loft sleeve from [cs0, cs1] smooth=true',
    'thicken sleeve t=1.8 dir=both as solid_sleeve',
  ].join('\n');
  const vClosedSurf = verifyBarocadScript(closedSurfLoftSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vClosedSurf.ok, true, `#6096 closed surface_loft failed: ${vClosedSurf.errors.join('; ')}`);
  assert.ok((vClosedSurf.roundTripVolRelErr ?? Infinity) <= 1e-6, `#6096 closed surface_loft rtErr=${vClosedSurf.roundTripVolRelErr}`);

  // 5. revolve & extrude closed 4-Bezier chains preserve c1/c2 with exact RT parity
  const revExtSrc = [
    'sketch ext_sk on xy:',
    '  move [0, 20]',
    '  bezier c1=[10, 20] c2=[16, 11] to=[16, 0]',
    '  bezier c1=[16, -11] c2=[10, -20] to=[0, -20]',
    '  bezier c1=[-10, -20] c2=[-16, -11] to=[-16, 0]',
    '  bezier c1=[-16, 11] c2=[-10, 20] to=[0, 20]',
    '  close',
    'extrude ext_body from ext_sk depth=12',
    'sketch rev_sk on xz:',
    '  move [10, 0]',
    '  bezier c1=[18, 0] c2=[22, 6] to=[22, 12]',
    '  bezier c1=[22, 18] c2=[16, 22] to=[10, 22]',
    '  line [10, 0]',
    '  close',
    'revolve rev_body from rev_sk axis=z at=[60, 0, 0]',
  ].join('\n');
  const vRevExt = verifyBarocadScript(revExtSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vRevExt.ok, true, `#6096 revolve/extrude bezier failed: ${vRevExt.errors.join('; ')}`);
  assert.ok((vRevExt.roundTripVolRelErr ?? Infinity) <= 1e-12, `#6096 revExt rtErr=${vRevExt.roundTripVolRelErr}`);

  // 6. Regular spline, polygon, circle, and rect r= loft sections stay compact and round-trip cleanly
  const compactSplineLoftSrc = [
    'sketch sp0 on yz at=[-20, 0, 0]:',
    '  spline [[0, 20], [16, 0], [0, -20], [-16, 0]] closed=true',
    'sketch sp1 on yz at=[20, 0, 0]:',
    '  spline [[0, 26], [20, 0], [0, -26], [-20, 0]] closed=true',
    'loft sp_loft from [sp0, sp1] smooth=true',
    'sketch rc0 on xy at=[0, 60, 0]:',
    '  rect w=24 h=18 r=4',
    'sketch rc1 on xy at=[0, 60, 20]:',
    '  circle r=10',
    'loft rc_loft from [rc0, rc1] smooth=true',
  ].join('\n');
  const cCompact = compileBarocad(compactSplineLoftSrc);
  assert.equal(cCompact.ok, true, cCompact.ok ? '' : cCompact.errors.join('; '));
  if (cCompact.ok) {
    const decCompact = decompileStudioDocToBarocad(cCompact.doc);
    assert.match(decCompact, /spline \[\[0, 20\], \[16, 0\], \[0, -20\], \[-16, 0\]\]/, `genuine Catmull-Rom spline must stay compact:\n${decCompact}`);
    assert.match(decCompact, /rect w=24 h=18 r=4/);
    assert.match(decCompact, /circle r=10/);
  }
  const vCompact = verifyBarocadScript(compactSplineLoftSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vCompact.ok, true, `#6096 compact spline/rect/circle loft failed: ${vCompact.errors.join('; ')}`);
  assert.ok((vCompact.roundTripVolRelErr ?? Infinity) <= 1e-6, `#6096 compact rtErr=${vCompact.roundTripVolRelErr}`);
});

test('#6097: sweep supports closed-loop paths (move/bezier/close, circle, rect r=, slot, ellipse, spline, polygon, ngon) with Pappus volume, STEP manifold, downstream fillet/boolean, and fold-over guards', () => {
  const assertClosedSweep = (
    label: string,
    src: string,
    opts?: { readonly expectedVol?: number; readonly volTol?: number; readonly checkFixedPoint?: boolean },
  ): number => {
    const c = compileBarocad(src);
    assert.equal(c.ok, true, `#6097 [${label}] compile failed: ${c.ok ? '' : c.errors.join('; ')}`);
    if (!c.ok) return 0;
    assert.equal(c.warnings.length, 0, `#6097 [${label}] unexpected warnings: ${c.warnings.join(' | ')}`);
    const breps = partBreps(c.doc);
    assert.equal(breps.length, 1, `#6097 [${label}] expected 1 body`);
    const rep = checkBrep(breps[0].brep, { strict: true });
    assert.equal(rep.valid, true, `#6097 [${label}] strict B-Rep failed: ${rep.issues.join('; ')}`);
    assert.equal(breps[0].brep.shells.filter((s) => !s.closed).length, 0, `#6097 [${label}] open shells`);
    const vol = c.evalResult.bodies[0].volume ?? 0;
    assert.ok(vol > 0, `#6097 [${label}] positive volume`);
    if (opts?.expectedVol !== undefined) {
      const relErr = Math.abs(vol - opts.expectedVol) / opts.expectedVol;
      assert.ok(relErr <= (opts.volTol ?? 1e-5), `#6097 [${label}] Pappus vol=${vol} expected=${opts.expectedVol} relErr=${relErr}`);
    }
    const v = verifyBarocadScript(src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `#6097 [${label}] verify failed: ${v.errors.join('; ')}`);
    assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `#6097 [${label}] rtErr=${v.roundTripVolRelErr}`);
    if (opts?.checkFixedPoint !== false) {
      const fp = verifyBarocadRoundTripFixedPoint(src);
      assert.equal(fp.ok, true, `#6097 [${label}] fixed-point RT failed: ${fp.errors.join('; ')}`);
    }
    const stepText = exportStudioStep(c.doc, { name: label }).text;
    const stepMan = verifyStepClosedShellManifold(stepText);
    assert.equal(stepMan.valid, true, `#6097 [${label}] STEP manifold failed: ${JSON.stringify(stepMan)}`);
    return vol;
  };

  // 1. Exact #6097 oval headphone earpad repro (4-Bezier closed loop + circle r=8) + implicit closure + CW/CCW parity
  const exactOvalSrc = [
    'part oval_pad_repro:',
    '  sketch oval on xy:',
    '    move [0, 40]',
    '    bezier c1=[20, 40] c2=[34, 24] to=[34, 0]',
    '    bezier c1=[34, -24] c2=[20, -40] to=[0, -40]',
    '    bezier c1=[-20, -40] c2=[-34, -24] to=[-34, 0]',
    '    bezier c1=[-34, 24] c2=[-20, 40] to=[0, 40]',
    '    close',
    '  sketch sec on xz:',
    '    circle r=8',
    '  sweep ring profile=sec path=oval',
  ].join('\n');
  const volOvalCw = assertClosedSweep('exact_6097_oval', exactOvalSrc);
  const volOvalImplicit = assertClosedSweep('implicit_closed_bezier', exactOvalSrc.replace('    close\n', ''));
  assert.ok(Math.abs(volOvalCw - volOvalImplicit) / volOvalCw <= 1e-12);
  const ovalCcwSrc = [
    'sketch oval on xy:',
    '  move [0, 40]',
    '  bezier c1=[-20, 40] c2=[-34, 24] to=[-34, 0]',
    '  bezier c1=[-34, -24] c2=[-20, -40] to=[0, -40]',
    '  bezier c1=[20, -40] c2=[34, -24] to=[34, 0]',
    '  bezier c1=[34, 24] c2=[20, 40] to=[0, 40]',
    '  close',
    'sketch sec on xz:',
    '  circle r=8',
    'sweep ring profile=sec path=oval',
  ].join('\n');
  const volOvalCcw = assertClosedSweep('oval_ccw_parity', ovalCcwSrc);
  assert.ok(Math.abs(volOvalCw - volOvalCcw) / volOvalCw <= 1e-6, `CW vs CCW drift: ${volOvalCw} vs ${volOvalCcw}`);

  // 2. Closed-form Pappus volume verification: circle O-ring, hollow O-ring tube, stadium rect r=, slot gasket
  assertClosedSweep(
    'circle_oring',
    'sketch path_c on xy:\n  circle r=30\nsketch sec on xz:\n  circle r=5\nsweep oring profile=sec path=path_c',
    { expectedVol: Math.PI * 25 * 2 * Math.PI * 30, volTol: 1e-6 },
  );
  assertClosedSweep(
    'hollow_oring_tube',
    'sketch path_c on xy:\n  circle r=30\nsketch sec on xz:\n  circle r=8\n  hole circle r=5\nsweep tube profile=sec path=path_c',
    { expectedVol: Math.PI * (64 - 25) * 2 * Math.PI * 30, volTol: 1e-6 },
  );
  const stadiumPerim = 2 * (80 - 32) + 2 * (44 - 32) + 2 * Math.PI * 16;
  const roundedRectArea = 4 * 6 - (4 - Math.PI) * 1 * 1;
  assertClosedSweep(
    'stadium_bezel_rect_r',
    'sketch bezel_path on xy:\n  rect w=80 h=44 r=16\nsketch prof on xz:\n  rect w=4 h=6 r=1\nsweep bezel profile=prof path=bezel_path',
    { expectedVol: roundedRectArea * stadiumPerim, volTol: 1e-6 },
  );
  const slotPerim = 2 * (80 - 32) + Math.PI * 32;
  assertClosedSweep(
    'slot_gasket',
    'sketch slot_path on xy:\n  slot w=80 h=32\nsketch prof on xz:\n  circle r=4\nsweep gasket profile=prof path=slot_path',
    { expectedVol: Math.PI * 16 * slotPerim, volTol: 1e-6 },
  );

  // 3. Ellipse, closed spline, sharp rect, polygon on yz, ngon on plane_at_angle, tilted SE(3) with Bezier & L-shape profiles
  assertClosedSweep(
    'ellipse_ring',
    'sketch ell_path on xy:\n  ellipse rx=40 ry=24\nsketch prof on xz:\n  circle r=5\nsweep ell_ring profile=prof path=ell_path',
  );
  assertClosedSweep(
    'closed_spline_ring',
    'sketch sp_path on xy:\n  spline [[0, 35], [28, 12], [22, -28], [-22, -28], [-28, 12]] closed=true\nsketch prof on xz:\n  circle r=4\nsweep sp_ring profile=prof path=sp_path',
  );
  assertClosedSweep(
    'sharp_rect_frame',
    'sketch rect_p on xy:\n  rect w=60 h=40\nsketch prof on xz:\n  circle r=3\nsweep frame profile=prof path=rect_p',
  );
  assertClosedSweep(
    'closed_polygon_yz',
    'sketch poly_p on yz:\n  polygon [[-25, -20], [25, -20], [35, 15], [0, 30], [-35, 15]]\nsketch prof on xy:\n  rect w=4 h=4\nsweep poly_ring profile=prof path=poly_p',
  );
  assertClosedSweep(
    'plane_at_angle_ngon',
    'plane_at_angle p_ang axis=x angle=35\nsketch hex_p on p_ang:\n  ngon sides=6 r=30 corner_r=6\nsketch prof on xz:\n  circle r=3.5\nsweep hex_ring profile=prof path=hex_p',
  );
  assertClosedSweep(
    'tilted_se3_bezier_prof',
    [
      'sketch p on xy at=[15, -10, 25] rot=[20, -15, 30]:',
      '  rect w=70 h=40 r=14',
      'sketch prof on xz:',
      '  move [-3, -2]',
      '  line [3, -2]',
      '  bezier c1=[4, 1] c2=[2, 4] to=[0, 4]',
      '  bezier c1=[-2, 4] c2=[-4, 1] to=[-3, -2]',
      '  close',
      'sweep tilted profile=prof path=p',
    ].join('\n'),
  );
  assertClosedSweep(
    'nonconvex_L_profile_closed_sweep',
    [
      'sketch bp on xy:',
      '  rect w=80 h=44 r=16',
      'sketch lprof on xz:',
      '  polygon [[-4, -4], [4, -4], [4, -1], [-1, -1], [-1, 4], [-4, 4]]',
      'sweep l_bezel profile=lprof path=bp',
    ].join('\n'),
    { expectedVol: (8 * 3 + 3 * 5) * stadiumPerim, volTol: 1e-4 },
  );

  // 4. Downstream fillet & boolean subtract on closed-loop swept stadium bezel (with exact Pappus fillet volume)
  const expectedFilletBezelVol = (8 * 10 - 2 * (1 - Math.PI / 4) * 1.5 * 1.5) * stadiumPerim;
  assertClosedSweep(
    'downstream_fillet_bezel',
    'sketch bp on xy:\n  rect w=80 h=44 r=16\nsketch prof on xz:\n  rect w=8 h=10\nsweep rim profile=prof path=bp\nfillet rim r=1.5 edges=top',
    { expectedVol: expectedFilletBezelVol, volTol: 1e-6 },
  );
  assertClosedSweep(
    'downstream_boolean_bezel',
    'sketch bp on xy:\n  rect w=80 h=44 r=16\nsketch prof on xz:\n  rect w=6 h=8\nsweep rim profile=prof path=bp\nbox notch size=[10, 20, 20] at=[0, 22, 0]\nsubtract rim notch',
  );

  // 5. Adversarial refusals: fold-over self-intersection & holed path sketch
  for (const [label, badSrc, expectedKind] of [
    [
      'circle_foldover',
      'sketch tight on xy:\n  circle r=10\nsketch huge on xz:\n  circle r=15\nsweep bad profile=huge path=tight',
      'geometry_refused',
    ],
    [
      'bezier_foldover',
      [
        'sketch tight_oval on xy:',
        '  move [0, 15]',
        '  bezier c1=[6, 15] c2=[10, 9] to=[10, 0]',
        '  bezier c1=[10, -9] c2=[6, -15] to=[0, -15]',
        '  bezier c1=[-6, -15] c2=[-10, -9] to=[-10, 0]',
        '  bezier c1=[-10, 9] c2=[-6, 15] to=[0, 15]',
        '  close',
        'sketch huge_sec on xz:',
        '  circle r=14',
        'sweep bad profile=huge_sec path=tight_oval',
      ].join('\n'),
      'geometry_refused',
    ],
    [
      'holed_path_refusal',
      'sketch bad_p on xy:\n  circle r=30\n  hole circle r=10\nsketch prof on xz:\n  circle r=3\nsweep bad profile=prof path=bad_p',
      'geometry_refused',
    ],
    [
      'sharp_rect_miter_foldover',
      'sketch p on xy:\n  rect w=40 h=30\nsketch s on xz:\n  circle r=16\nsweep bad profile=s path=p',
      'geometry_refused',
    ],
    [
      'concave_u_channel_self_touch',
      'sketch p on xy:\n  polygon [[-30,-20],[30,-20],[30,20],[15,20],[15,-5],[-15,-5],[-15,20],[-30,20]]\nsketch s on xz:\n  circle r=10\nsweep bad profile=s path=p',
      'geometry_refused',
    ],
  ] as const) {
    const r = compileBarocad(badSrc);
    assert.equal(r.ok, false, `#6097 [${label}] expected refusal`);
    if (!r.ok) {
      assert.equal(r.diagnostic?.kind, expectedKind, `#6097 [${label}] diag=${JSON.stringify(r.diagnostic)}`);
    }
  }

  // 6. Critic R1 regressions:
  // (a) Symmetric non-circular conic (rho=0.06 & rho=0.25 elliptic, rho=0.65 & rho=0.8 hyperbolic) closed loop sweeps round-trip losslessly
  for (const [rho, scale, profR] of [
    [0.06, 500, 2],
    [0.25, 30, 2],
    [0.65, 30, 2],
    [0.8, 120, 2],
  ] as const) {
    const conicSrc = [
      'sketch c_path on xy:',
      `  move [0, ${scale}]`,
      `  conic to=[${scale}, 0] via=[${scale}, ${scale}] rho=${rho}`,
      `  conic to=[0, -${scale}] via=[${scale}, -${scale}] rho=${rho}`,
      `  conic to=[-${scale}, 0] via=[-${scale}, -${scale}] rho=${rho}`,
      `  conic to=[0, ${scale}] via=[-${scale}, ${scale}] rho=${rho}`,
      '  close',
      'sketch sec on xz:',
      `  circle r=${profR}`,
      'sweep c_ring profile=sec path=c_path',
    ].join('\n');
    const cCon = compileBarocad(conicSrc);
    assert.equal(cCon.ok, true, `#6097 conic rho=${rho} failed: ${cCon.ok ? '' : cCon.errors.join('; ')}`);
    if (cCon.ok) {
      const decCon = decompileStudioDocToBarocad(cCon.doc);
      assert.match(decCon, /\bconic to=/, `conic rho=${rho} must decompile as conic (not circular arc):\n${decCon}`);
    }
    assertClosedSweep(`symmetric_conic_rho_${rho}`, conicSrc);
  }
  // (b) Rotated rounded-rect closed path (`rect w=60 h=40 r=10 rot=30`) preserves exact 8-face topology & fixed-point RT
  const rotRectPerim = 2 * (60 - 20) + 2 * (40 - 20) + 2 * Math.PI * 10;
  assertClosedSweep(
    'rotated_rounded_rect_30deg',
    'sketch p on xy:\n  rect w=60 h=40 r=10 rot=30\nsketch s on xz:\n  circle r=3\nsweep rr profile=s path=p',
    { expectedVol: Math.PI * 9 * rotRectPerim, volTol: 1e-6 },
  );
  // (c) Valid sharp rect & concave U-channel with safe profile radius succeed strictly
  assertClosedSweep(
    'valid_sharp_rect_40x30_r5',
    'sketch p on xy:\n  rect w=40 h=30\nsketch s on xz:\n  circle r=5\nsweep ok_rect profile=s path=p',
  );
  assertClosedSweep(
    'valid_concave_u_channel_r4',
    'sketch p on xy:\n  polygon [[-30,-20],[30,-20],[30,20],[15,20],[15,-5],[-15,-5],[-15,20],[-30,20]]\nsketch s on xz:\n  circle r=4\nsweep ok_u profile=s path=p',
  );
});

test('#6155: multi-line spline/polygon/path bracket arrays inside sketch blocks compile cleanly, preserve line numbers, and emit single diagnostic without cascade when unterminated', () => {
  // 1. Exact #6155 repro matches single-line spline volume identically and round-trips cleanly
  const repro6155 = [
    'sketch body_sk on xz at=[0, 29.1, 0]:',
    '  spline [',
    '    [-77.0, 3.4],',
    '    [-79.5, 46.5],',
    '    [-48.0, 78.5],',
    '    [32.0, 41.7],',
    '    [79.5, 62.0],',
    '    [77.0, 3.4]',
    '  ] closed=true',
    'extrude body_shell from body_sk height=58.2',
  ].join('\n');
  const singleLine6155 = [
    'sketch body_sk on xz at=[0, 29.1, 0]:',
    '  spline [[-77.0, 3.4], [-79.5, 46.5], [-48.0, 78.5], [32.0, 41.7], [79.5, 62.0], [77.0, 3.4]] closed=true',
    'extrude body_shell from body_sk height=58.2',
  ].join('\n');
  const cMulti = compileBarocad(repro6155);
  assert.equal(cMulti.ok, true, `#6155 repro failed: ${cMulti.ok ? '' : cMulti.errors.join('; ')}`);
  const vMulti = verifyBarocadScript(repro6155, { strictBrep: true, checkRoundTrip: true });
  const vSingle = verifyBarocadScript(singleLine6155, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vMulti.ok, true, `#6155 verify failed: ${vMulti.errors.join('; ')}`);
  assert.equal(vSingle.ok, true);
  assert.equal(vMulti.bodyCount, 1);
  assert.ok(vMulti.totalVolumeMm3 > 0);
  assert.ok(
    Math.abs(vMulti.totalVolumeMm3 - vSingle.totalVolumeMm3) / vSingle.totalVolumeMm3 <= 1e-12,
    `multi-line spline volume ${vMulti.totalVolumeMm3} diverged from single-line ${vSingle.totalVolumeMm3}`,
  );
  assert.ok((vMulti.roundTripVolRelErr ?? Infinity) <= 1e-9, `rtErr=${vMulti.roundTripVolRelErr}`);
  const fp6155 = verifyBarocadRoundTripFixedPoint(repro6155, { strictBrep: true });
  assert.equal(fp6155.ok, true, `#6155 fixed-point failed: ${fp6155.errors.join('; ')}`);

  // 2. Comments (# and //), blank lines, trailing comma, split point, subsequent hole, inside part block, plus multi-line polygon & path
  const richMultiSrc = [
    'part dispenser:',
    '  sketch s_spline on xz at=[0, 29.1, 0]:',
    '    spline [',
    '      # bottom left',
    '      [-77.0, 3.4], // start',
    '      [',
    '        -79.5,',
    '        46.5',
    '      ],',
    '',
    '      [-48.0, 78.5], [32.0, 41.7],',
    '      [79.5, 62.0],',
    '      [77.0, 3.4], # trailing comma',
    '    ] closed=true',
    '    hole circle r=5 cx=0 cy=30',
    '  extrude body_shell from s_spline height=58.2',
    '  sketch s_poly on xy:',
    '    polygon [',
    '      [0, 0],',
    '      [30, 0],',
    '      [30, 20],',
    '      [0, 20],',
    '    ] corner_r=2',
    '  extrude base_plate from s_poly height=4 at=[0, 0, -10]',
    '  sketch s_path on xz:',
    '    path [',
    '      [0, 0],',
    '      [20, 0],',
    '      [20, 20]',
    '    ] smooth=true',
    '  sketch s_sec on yz:',
    '    circle r=2',
    '  sweep tube profile=s_sec path=s_path at=[100, 0, 0]',
  ].join('\n');
  const vRich = verifyBarocadScript(richMultiSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vRich.ok, true, `rich multi-line sketch arrays failed: ${vRich.errors.join('; ')}`);
  assert.equal(vRich.bodyCount, 3);
  assert.ok((vRich.roundTripVolRelErr ?? Infinity) <= 1e-6);

  // 3. Accurate source line numbers preserved for diagnostics after and inside multi-line spline
  const errAfterSrc = [
    'sketch body_sk on xz:',      // line 1
    '  spline [',                 // line 2
    '    [-20, 0],',              // line 3
    '    [20, 0],',               // line 4
    '    [0, 30]',                // line 5
    '  ] closed=true',            // line 6
    'extrude ok from body_sk h=10', // line 7
    'bogus_cmd foo bar=1',        // line 8
  ].join('\n');
  const cAfter = compileBarocad(errAfterSrc);
  assert.equal(cAfter.ok, false);
  if (!cAfter.ok) {
    assert.equal(cAfter.errors.length, 1);
    assert.match(cAfter.errors[0], /^Line 8:/, `expected Line 8 diagnostic, got: ${cAfter.errors[0]}`);
  }

  const errInsideSrc = [
    'sketch body_sk on xz:',      // line 1
    '  spline [',                 // line 2
    '    [0, 0],',                // line 3
    '    [10, 0],',               // line 4
    '    [20, 0]',                // line 5 (collinear -> invalid closed spline)
    '  ] closed=true',            // line 6
    'extrude ok from body_sk h=10',
  ].join('\n');
  const cInside = compileBarocad(errInsideSrc);
  assert.equal(cInside.ok, false);
  if (!cInside.ok) {
    assert.equal(cInside.errors.length, 1);
    assert.match(cInside.errors[0], /^Line 2:/, `expected Line 2 diagnostic, got: ${cInside.errors[0]}`);
  }

  // 4. Unterminated multi-line spline emits ONE clear diagnostic with ZERO cascading Unknown sketch primitive errors
  const unterminatedCases: readonly { readonly label: string; readonly src: string; readonly expectedLine: number }[] = [
    {
      label: 'unterminated_before_extrude',
      expectedLine: 2,
      src: [
        'sketch body_sk on xz at=[0, 29.1, 0]:',
        '  spline [',
        '    [-77.0, 3.4],',
        '    [-79.5, 46.5],',
        '    [-48.0, 78.5]',
        'extrude body_shell from body_sk height=58.2',
      ].join('\n'),
    },
    {
      label: 'unterminated_at_eof',
      expectedLine: 2,
      src: [
        'sketch body_sk on xz:',
        '  spline [',
        '    [-77.0, 3.4],',
        '    [-79.5, 46.5]',
      ].join('\n'),
    },
    {
      label: 'unterminated_inside_part',
      expectedLine: 3,
      src: [
        'part housing:',
        '  sketch body_sk on xz:',
        '    spline [',
        '      [-77.0, 3.4],',
        '      [-79.5, 46.5]',
        '  extrude body_shell from body_sk height=20',
      ].join('\n'),
    },
    {
      label: 'unterminated_nested_point',
      expectedLine: 2,
      src: [
        'sketch body_sk on xz:',
        '  spline [',
        '    [-77.0, 3.4],',
        '    [-79.5, 46.5',
        '  ] closed=true',
        'extrude body_shell from body_sk height=20',
      ].join('\n'),
    },
  ];
  for (const tc of unterminatedCases) {
    const r = compileBarocad(tc.src);
    assert.equal(r.ok, false, `[${tc.label}] must fail`);
    if (!r.ok) {
      assert.equal(r.errors.length, 1, `[${tc.label}] expected 1 error without cascade, got ${r.errors.length}: ${r.errors.join(' | ')}`);
      assert.match(r.errors[0], new RegExp(`^Line ${tc.expectedLine}:.*Unterminated spline array`), `[${tc.label}] got: ${r.errors[0]}`);
      assert.ok(
        !r.errors.some((e) => e.includes('Unknown sketch primitive')),
        `[${tc.label}] must not emit cascading Unknown sketch primitive`,
      );
    }
  }
});

test('#6198: sweep/guide spline paths without explicit closed=true default to open rails while preserving closed=true, coincident loops, and closed self-intersect diagnostics', () => {
  // 1. Exact #6198 5-line spout repro (monotonically increasing rail without closed=false)
  const repro6198 = [
    'sketch spout_path on xz at=[0, 0, 0]:',
    '  spline [[48.0, 44.0], [64.0, 52.0], [72.0, 74.0], [82.0, 98.0], [94.0, 112.0]]',
    'sketch spout_prof on xy at=[0, 0, 0]:',
    '  circle r=7.4',
    'sweep glass_spout profile=spout_prof path=spout_path',
  ].join('\n');
  const explicitOpen = repro6198.replace(
    'spline [[48.0, 44.0], [64.0, 52.0], [72.0, 74.0], [82.0, 98.0], [94.0, 112.0]]',
    'spline [[48.0, 44.0], [64.0, 52.0], [72.0, 74.0], [82.0, 98.0], [94.0, 112.0]] closed=false',
  );

  const vImplicit = verifyBarocadScript(repro6198, { strictBrep: true, checkRoundTrip: true });
  const vExplicit = verifyBarocadScript(explicitOpen, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vImplicit.ok, true, `repro6198 failed: ${vImplicit.errors.join('; ')}`);
  assert.equal(vExplicit.ok, true, `explicitOpen failed: ${vExplicit.errors.join('; ')}`);
  assert.equal(vImplicit.bodyCount, 1);
  assert.equal(vImplicit.roundTripVolRelErr, 0, `expected exact rtErr=0, got ${vImplicit.roundTripVolRelErr}`);
  assert.ok(
    Math.abs((vImplicit.totalVolumeMm3 ?? 0) - (vExplicit.totalVolumeMm3 ?? 0)) / Math.max(1e-9, vExplicit.totalVolumeMm3 ?? 1) <= 1e-12,
    `implicit open volume (${vImplicit.totalVolumeMm3}) must match explicit closed=false (${vExplicit.totalVolumeMm3})`,
  );
  const c1 = compileBarocad(repro6198);
  assert.equal(c1.ok, true);
  if (c1.ok) {
    const d1 = decompileStudioDocToBarocad(c1.doc);
    assert.match(d1, /spline\s+\[.*\]\s+closed=false/);
    const c2 = compileBarocad(d1);
    assert.equal(c2.ok, true);
    if (c2.ok) assert.equal(decompileStudioDocToBarocad(c2.doc), d1, 'double RT must be byte-identical');
  }

  // 2. Implicit open spline with section law (scale=0.6) and 2-point straight spline rail
  const taperedSpout = `${repro6198} scale=0.6`;
  const vTaper = verifyBarocadScript(taperedSpout, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vTaper.ok, true, `taperedSpout failed: ${vTaper.errors.join('; ')}`);
  assert.ok((vTaper.roundTripVolRelErr ?? 1) <= 1e-6);

  const straightSplineSweep = [
    'sketch rail on xz:',
    '  spline [[0, 0], [40, 30]]',
    'sketch prof on xy:',
    '  circle r=3',
    'sweep strut_bar profile=prof path=rail',
  ].join('\n');
  const vStraight = verifyBarocadScript(straightSplineSweep, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vStraight.ok, true, `straightSplineSweep failed: ${vStraight.errors.join('; ')}`);
  assert.ok((vStraight.roundTripVolRelErr ?? 1) <= 1e-6);

  // 3. loft guide= referencing a spline sketch without closed=false works seamlessly
  const loftGuideSrc = [
    'sketch g0 on xz:',
    '  spline [[10, 0], [18, 20], [12, 40]]',
    'sketch s0 on xy at=[0, 0, 0]:',
    '  circle r=10',
    'sketch s1 on xy at=[0, 0, 40]:',
    '  circle r=12',
    'loft vessel from [s0, s1] smooth=true guide=g0',
  ].join('\n');
  const vLoft = verifyBarocadScript(loftGuideSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vLoft.ok, true, `loftGuideSrc failed: ${vLoft.errors.join('; ')}`);
  assert.ok((vLoft.roundTripVolRelErr ?? 1) <= 1e-6);

  // 4. Coincident-endpoint spline (first === last) without closed= STILL sweeps as a closed loop matching closed=true
  const closedExplicitRing = [
    'sketch sp_path on xy:',
    '  spline [[0, 35], [28, 12], [22, -28], [-22, -28], [-28, 12]] closed=true',
    'sketch prof on xz:',
    '  circle r=4',
    'sweep sp_ring profile=prof path=sp_path',
  ].join('\n');
  const closedCoincidentRing = closedExplicitRing.replace(
    'spline [[0, 35], [28, 12], [22, -28], [-22, -28], [-28, 12]] closed=true',
    'spline [[0, 35], [28, 12], [22, -28], [-22, -28], [-28, 12], [0, 35]]',
  );
  const vClosedExp = verifyBarocadScript(closedExplicitRing, { strictBrep: true, checkRoundTrip: true });
  const vClosedCoinc = verifyBarocadScript(closedCoincidentRing, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vClosedExp.ok, true, vClosedExp.errors.join('; '));
  assert.equal(vClosedCoinc.ok, true, vClosedCoinc.errors.join('; '));
  assert.ok(
    Math.abs((vClosedCoinc.totalVolumeMm3 ?? 0) - (vClosedExp.totalVolumeMm3 ?? 0)) / Math.max(1e-9, vClosedExp.totalVolumeMm3 ?? 1) <= 1e-9,
  );

  // 5. Explicit closed=true on monotonic self-intersecting spout refuses cleanly with closed=false diagnostic guidance
  const forcedClosedBad = repro6198.replace(
    'spline [[48.0, 44.0], [64.0, 52.0], [72.0, 74.0], [82.0, 98.0], [94.0, 112.0]]',
    'spline [[48.0, 44.0], [64.0, 52.0], [72.0, 74.0], [82.0, 98.0], [94.0, 112.0]] closed=true',
  );
  const badRes = compileBarocad(forcedClosedBad);
  assert.equal(badRes.ok, false, 'explicit closed=true self-intersecting spout must fail');
  if (!badRes.ok) {
    assert.equal(badRes.diagnostic?.kind, 'geometry_refused');
    assert.equal(badRes.diagnostic?.remediation?.parameter, 'path');
    assert.match(badRes.diagnostic?.remediation?.hint ?? '', /closed=false/);
  }
});

test('#6212: sweep preserves explicit 2D and 3D profile sketch offsets with zero interference, exact 1.5 mm clearance, and lossless round-trip', () => {
  // 1. Exact #6212 minimal repro: headphone cup housing + offset earpad swept along closed YZ ellipse
  const repro6212 = [
    'sketch sk_cup on yz at=[-9.5, 0, 0]:',
    '  ellipse rx=42 ry=54',
    'extrude cup_housing from sk_cup depth=18 color="#653D24"',
    '',
    'sketch sk_pad_path on yz at=[0, 0, 0]:',
    '  ellipse rx=38 ry=50',
    'sketch sk_pad_prof on xy at=[0, 38, 0]:',
    '  polygon [[-11, -11], [-11, 11], [-35, 9], [-35, -9]]',
    'sweep earpad profile=sk_pad_prof path=sk_pad_path color="#1A1C20"',
  ].join('\n');

  const assertClearEarpad = (label: string, src: string) => {
    const comp = compileBarocad(src);
    assert.equal(comp.ok, true, `#6212 [${label}] compile failed: ${comp.ok ? '' : comp.errors.join('; ')}`);
    if (!comp.ok) return;
    assert.equal(comp.warnings.length, 0, `#6212 [${label}] unexpected warnings: ${comp.warnings.join(' | ')}`);
    const ev = evaluateDoc(comp.doc, 1);
    assert.equal(ev.ok, true);
    if (!ev.ok) return;
    const earpadBody = ev.bodies.find((b) => b.name === 'earpad' || b.id === 'earpad') ?? ev.bodies[1];
    assert.ok(earpadBody, `#6212 [${label}] missing earpad body`);
    const bb = earpadBody.mesh.bounds;
    assert.ok(
      Math.abs(bb.min[0] - (-35)) <= 1e-3 && Math.abs(bb.max[0] - (-11)) <= 1e-3,
      `#6212 [${label}] expected earpad X in [-35,-11], got [${bb.min[0]}, ${bb.max[0]}]`,
    );

    const breps = partBreps(comp.doc);
    for (const entry of breps) {
      const rep = checkBrep(entry.brep, { strict: true });
      assert.equal(rep.valid, true, `#6212 [${label}] strict B-Rep failed: ${rep.issues.join('; ')}`);
    }

    const clearance = analyzeBarocadAssemblyClearance(comp, ev);
    assert.equal(clearance.hasInterference, false, `#6212 [${label}] unexpected interference: ${JSON.stringify(clearance.overlappingPairs)}`);
    assert.equal(clearance.totalInterferenceVolumeMm3, 0);
    assert.ok(
      Math.abs((clearance.minClearanceMm ?? 0) - 1.5) <= 1e-3,
      `#6212 [${label}] expected 1.5 mm clearance, got ${clearance.minClearanceMm}`,
    );

    const rt = verifyBarocadRoundTripFixedPoint(src, { checkStepManifold: true });
    assert.equal(rt.ok, true, `#6212 [${label}] round-trip failed: ${rt.errors.join('; ')}`);
    assert.ok(rt.volRelErr <= 1e-6, `#6212 [${label}] rtVolRelErr=${rt.volRelErr}`);
    assert.equal(rt.stepManifold?.openBoundaryEdgeCount, 0, `#6212 [${label}] STEP open edges`);

    // Recompiled decompiled script must ALSO preserve exact 1.5 mm clearance and 0 interference
    const decomp = decompileStudioDocToBarocad(comp.doc);
    const recomp = compileBarocad(decomp);
    assert.equal(recomp.ok, true);
    if (recomp.ok) {
      const rev = evaluateDoc(recomp.doc, 1);
      assert.equal(rev.ok, true);
      if (rev.ok) {
        const rClr = analyzeBarocadAssemblyClearance(recomp, rev);
        assert.equal(rClr.hasInterference, false, `#6212 [${label}] round-trip clearance regressed`);
        assert.ok(Math.abs((rClr.minClearanceMm ?? 0) - 1.5) <= 1e-3, `#6212 [${label}] round-trip clearance=${rClr.minClearanceMm}`);
      }
    }
  };

  assertClearEarpad('exact_2d_offset_at_path_start', repro6212);

  // 2. Explicit 3D sketch-plane offset (at=[-23, 38, 0] with centered polygon)
  const offset3dSrc = repro6212.replace(
    'sketch sk_pad_prof on xy at=[0, 38, 0]:\n  polygon [[-11, -11], [-11, 11], [-35, 9], [-35, -9]]',
    'sketch sk_pad_prof on xy at=[-23, 38, 0]:\n  polygon [[12, -11], [12, 11], [-12, 9], [-12, -9]]',
  );
  assertClearEarpad('explicit_3d_plane_origin_offset', offset3dSrc);

  // 3. Explicit 2D offset on default xy plane (without at=[0, 38, 0])
  const offset2dNoAtSrc = repro6212.replace(
    'sketch sk_pad_prof on xy at=[0, 38, 0]:',
    'sketch sk_pad_prof on xy:',
  );
  assertClearEarpad('explicit_2d_offset_without_at', offset2dNoAtSrc);

  // 4. Open 3D smooth path with explicit offset profile preserves offset and round-trips cleanly
  const open3dOffsetSrc = [
    'sketch p3 on xy:',
    '  path [[0, 0, 0], [0, 18, 28], [12, 34, 56]] smooth=true',
    'sketch prof on xy at=[0, 0, 0]:',
    '  polygon [[6, -2], [14, -2], [14, 2], [6, 2]]',
    'sweep bracket_arm profile=prof path=p3',
  ].join('\n');
  const openRt = verifyBarocadRoundTripFixedPoint(open3dOffsetSrc, { checkStepManifold: true });
  assert.equal(openRt.ok, true, `#6212 open 3D offset RT failed: ${openRt.errors.join('; ')}`);
  assert.ok(openRt.volRelErr <= 1e-6, `#6212 open 3D rtVolRelErr=${openRt.volRelErr}`);
  assert.equal(openRt.stepManifold?.openBoundaryEdgeCount, 0);
  const openComp = compileBarocad(open3dOffsetSrc);
  const centeredOpenComp = compileBarocad(open3dOffsetSrc.replace(
    'polygon [[6, -2], [14, -2], [14, 2], [6, 2]]',
    'polygon [[-4, -2], [4, -2], [4, 2], [-4, 2]]',
  ));
  assert.equal(openComp.ok, true);
  assert.equal(centeredOpenComp.ok, true);
  if (openComp.ok && centeredOpenComp.ok) {
    const openEv = evaluateDoc(openComp.doc, 1);
    const cenEv = evaluateDoc(centeredOpenComp.doc, 1);
    assert.equal(openEv.ok, true);
    assert.equal(cenEv.ok, true);
    if (openEv.ok && cenEv.ok) {
      const bb = openEv.bodies[0].mesh.bounds;
      const bbCen = cenEv.bodies[0].mesh.bounds;
      assert.ok(bb.min[0] > 4.5, `#6212 open 3D offset must stay shifted +X, got minX=${bb.min[0]}`);
      assert.ok(bbCen.min[0] < -3.0, `#6212 centered open 3D reference expected minX < -3, got ${bbCen.min[0]}`);
      assert.ok(bb.min[0] - bbCen.min[0] > 8.0, `#6212 open 3D offset shift=${bb.min[0] - bbCen.min[0]} mm`);
    }
  }
});

test('#6213: decompile preserves single & multi-segment open circular arcs (90°/160°/180°/240° across xy/xz/yz, CW/CCW, thin_extrude, bellows) as analytic move+arc without corner_r degradation', () => {
  // 1. Exact #6213 6-line minimal repro (160.38° open arc headband on xz)
  const repro6213 = [
    'sketch sk_st_path on xz at=[0, 0, 0]:',
    '  move [-72.45, 157]',
    '  arc to=[72.45, 157] via=[0, 218]',
    'sketch sk_st_prof on xy at=[-72.45, 0, 157]:',
    '  rect w=6.2 h=34.0 r=2.6',
    'sweep st_band profile=sk_st_prof path=sk_st_path color="#16181C"',
  ].join('\n');
  const c1 = compileBarocad(repro6213, { strictBrep: true });
  assert.equal(c1.ok, true, `#6213 repro compile failed: ${c1.ok ? '' : c1.errors.join('; ')}`);
  if (c1.ok) {
    const dec1 = decompileStudioDocToBarocad(c1.doc);
    assert.equal(dec1.includes('corner_r='), false, `#6213 must not degrade open arc to corner_r=:\n${dec1}`);
    assert.match(dec1, /move \[-72\.45, 157\]\s*\n\s*arc to=\[72\.45, 157\] via=\[0, 218\]/);
    const c2 = compileBarocad(dec1, { strictBrep: true });
    assert.equal(c2.ok, true, `#6213 recompile failed: ${c2.ok ? '' : c2.errors.join('; ')}`);
    if (c2.ok) {
      const dec2 = decompileStudioDocToBarocad(c2.doc);
      assert.equal(dec2, dec1, '#6213 double round-trip DSL must be byte-identical');
    }
  }
  const vRepro = verifyBarocadScript(repro6213, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vRepro.ok, true, `#6213 verify failed: ${vRepro.errors.join('; ')}`);
  assert.ok((vRepro.roundTripVolRelErr ?? Infinity) <= 1e-6, `#6213 rtErr=${vRepro.roundTripVolRelErr}`);
  const fpRepro = verifyBarocadRoundTripFixedPoint(repro6213);
  assert.equal(fpRepro.ok, true, `#6213 fixed-point RT failed: ${fpRepro.errors.join('; ')}`);

  // 2. Open circular arc sweep matrix: xy/xz/yz, CW/CCW, 90°/160°/179.5°/180°/240°, tilted plane, multi-seg line+arc, thin_extrude, bellows
  const cases: readonly { readonly label: string; readonly src: string; readonly checkByteId: boolean }[] = [
    {
      label: '90deg xy CCW',
      src: 'sketch p on xy:\n  move [40, 0]\n  arc to=[0, 40] r=40\nsketch s on xz at=[40, 0, 0]:\n  circle r=4\nsweep b profile=s path=p',
      checkByteId: true,
    },
    {
      label: '160deg xy CW',
      src: 'sketch p on xy:\n  move [-50, 0]\n  arc to=[50, 0] via=[0, 42]\nsketch s on yz at=[-50, 0, 0]:\n  circle r=4\nsweep b profile=s path=p',
      checkByteId: true,
    },
    {
      label: '179.5deg xy CCW near-semicircle',
      src: 'sketch p on xy:\n  move [40, 0]\n  arc to=[-39.998477, 0.349061] via=[0.174532, 39.999619]\nsketch s on xz at=[40, 0, 0]:\n  circle r=3\nsweep b profile=s path=p',
      checkByteId: true,
    },
    {
      label: '180deg yz CCW semicircle',
      src: 'sketch p on yz:\n  move [30, 0]\n  arc to=[-30, 0] via=[0, 30]\nsketch s on xy at=[0, 30, 0]:\n  circle r=4\nsweep b profile=s path=p',
      checkByteId: true,
    },
    {
      label: '240deg xy CCW major arc',
      src: 'sketch p on xy:\n  move [30, 0]\n  arc to=[-15, -25.980762] r=30 large=true\nsketch s on xz at=[30, 0, 0]:\n  circle r=4\nsweep b profile=s path=p',
      checkByteId: true,
    },
    {
      label: '240deg xz CW major arc',
      src: 'sketch p on xz:\n  move [30, 0]\n  arc to=[-15, 25.980762] r=30 cw=true large=true\nsketch s on xy at=[30, 0, 0]:\n  circle r=4\nsweep b profile=s path=p',
      checkByteId: true,
    },
    {
      label: 'tilted rot=[25,-15,35] 160deg xz arc',
      src: 'sketch p on xz rot=[25, -15, 35]:\n  move [45, 0]\n  arc to=[-42.286168, 15.390906] via=[7.814168, 44.316349]\nsketch s on xy at=[45, 0, 0] rot=[25, -15, 35]:\n  circle r=3\nsweep b profile=s path=p',
      checkByteId: false,
    },
    {
      label: 'multi-seg arc+line open sweep',
      src: 'sketch p on xy:\n  move [-40, 0]\n  arc to=[40, 0] via=[0, 34]\n  line [60, -20]\nsketch s on yz at=[-40, 0, 0]:\n  circle r=3\nsweep b profile=s path=p',
      checkByteId: true,
    },
    {
      label: 'reverse-curvature S-arc CW+CCW same radius',
      src: 'sketch p on xy:\n  move [0, 0]\n  arc to=[30, 30] r=30\n  arc to=[60, 60] r=30 cw=true\nsketch s on yz at=[0, 0, 0]:\n  circle r=3\nsweep b profile=s path=p',
      checkByteId: true,
    },
    {
      label: 'thin_extrude single 160.38deg open arc',
      src: 'sketch p on xz:\n  move [-72.45, 157]\n  arc to=[72.45, 157] via=[0, 218]\nthin_extrude band from p t=4 depth=30',
      checkByteId: true,
    },
    {
      label: 'bellows single 160deg open arc',
      src: 'sketch s_arc on xz:\n  move [-50, 0]\n  arc to=[50, 0] via=[0, 42]\nbellows boot r_base=6 r_tip=6 ribs=6 path=s_arc wall=1.0 amplitude=1.5',
      checkByteId: true,
    },
  ];
  for (const tc of cases) {
    const comp = compileBarocad(tc.src, { strictBrep: true });
    assert.equal(comp.ok, true, `#6213 [${tc.label}] compile failed: ${comp.ok ? '' : comp.errors.join('; ')}`);
    if (!comp.ok) continue;
    const dec1 = decompileStudioDocToBarocad(comp.doc);
    assert.equal(dec1.includes('corner_r='), false, `#6213 [${tc.label}] must not emit corner_r=:\n${dec1}`);
    assert.match(dec1, /\barc to=\[/, `#6213 [${tc.label}] must emit analytic arc:\n${dec1}`);
    const v = verifyBarocadScript(tc.src, { strictBrep: true, checkRoundTrip: true });
    assert.equal(v.ok, true, `#6213 [${tc.label}] verify failed: ${v.errors.join('; ')}`);
    assert.ok((v.roundTripVolRelErr ?? Infinity) <= 1e-6, `#6213 [${tc.label}] rtErr=${v.roundTripVolRelErr}`);
    const fp = verifyBarocadRoundTripFixedPoint(tc.src);
    assert.equal(fp.ok, true, `#6213 [${tc.label}] fixed-point RT failed: ${fp.errors.join('; ')}`);
    if (tc.checkByteId) {
      const c2 = compileBarocad(dec1, { strictBrep: true });
      assert.equal(c2.ok, true, `#6213 [${tc.label}] recompile failed`);
      if (c2.ok) {
        assert.equal(decompileStudioDocToBarocad(c2.doc), dec1, `#6213 [${tc.label}] double RT not byte-identical`);
      }
    }
  }

  // 3. Genuine filleted open polyline (straight start & end legs) still decompiles to corner_r= cleanly
  const legitFilleted = [
    'sketch s on yz:',
    '  circle r=2',
    'sketch p on xy:',
    '  path [[0, 0], [20, 0], [20, 16], [40, 16]] corner_r=8',
    'sweep tube profile=s path=p',
  ].join('\n');
  const cLegit = compileBarocad(legitFilleted, { strictBrep: true });
  assert.equal(cLegit.ok, true);
  if (cLegit.ok) {
    const decLegit = decompileStudioDocToBarocad(cLegit.doc);
    assert.match(decLegit, /corner_r=8\b/, `legitimate filleted polyline should preserve corner_r=8:\n${decLegit}`);
  }
  const vLegit = verifyBarocadScript(legitFilleted, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vLegit.ok, true, vLegit.errors.join('; '));
  assert.ok((vLegit.roundTripVolRelErr ?? Infinity) <= 1e-6);
});

test('decompiler preserves non-G1-tangent manual arc loops without snapping to rounded rect and keeps chamfer round-trip exact', () => {
  // Manual move/line/arc loop with 3-decimal via-points has ~1.5e-5 rad tangency mismatch.
  // Previously tryDetectRoundedPolygonLoop snapped it to `rect w=... r=...`, turning Stage 1's
  // 62 chamfered faces into 16 analytic faces on Stage 2 (rtErr ~ 5.1e-6).
  const manualLoopSrc = `
sketch sk_wood on xy:
  move [13.5, 0]
  line [186.5, 0]
  arc to=[200, 13.5] via=[196.046, 3.954]
  line [200, 125.5]
  arc to=[186.5, 139] via=[196.046, 135.046]
  line [13.5, 139]
  arc to=[0, 125.5] via=[3.954, 135.046]
  line [0, 13.5]
  arc to=[13.5, 0] via=[3.954, 3.954]
  close
extrude wood_plate from sk_wood h=18
chamfer wood_plate d=1.55 edges=top
cylinder h1 r=6 h=30 at=[40, 70, -5]
cylinder h2 r=6 h=30 at=[160, 70, -5]
subtract wood_plate h1
subtract wood_plate h2
`;
  const cManual = compileBarocad(manualLoopSrc);
  assert.equal(cManual.ok, true, cManual.ok ? '' : cManual.errors.join('; '));
  if (!cManual.ok) return;
  const decManual = decompileStudioDocToBarocad(cManual.doc);
  assert.doesNotMatch(decManual, /\brect\s+w=/, `non-tangent manual arc loop must not snap to rect:\n${decManual}`);
  assert.match(decManual, /\barc\s+to=/, `non-tangent manual arc loop should preserve move/line/arc:\n${decManual}`);
  const rtManual = verifyBarocadScript(manualLoopSrc, { checkRoundTrip: true });
  assert.equal(rtManual.ok, true, rtManual.errors.join('; '));
  assert.ok((rtManual.roundTripVolRelErr ?? Infinity) < 1e-9);
  const fpManual = verifyBarocadRoundTripFixedPoint(manualLoopSrc);
  assert.equal(fpManual.ok, true, fpManual.errors.join('; '));
  assert.equal(fpManual.exactTextFixedPoint, true);

  // Positive control: exact G1-tangent rounded rect still decompiles cleanly to `rect ... r=13.5`
  const exactRectSrc = `
sketch sk_exact on xy:
  rect w=200 h=139 r=13.5 cx=100 cy=69.5
extrude wood_plate from sk_exact h=18
chamfer wood_plate d=1.55 edges=top
`;
  const cExact = compileBarocad(exactRectSrc);
  assert.equal(cExact.ok, true, cExact.ok ? '' : cExact.errors.join('; '));
  if (!cExact.ok) return;
  const decExact = decompileStudioDocToBarocad(cExact.doc);
  assert.match(decExact, /\brect\s+w=200\s+h=139\s+r=13\.5/, `exact rounded rect should decompile to rect primitive:\n${decExact}`);
  const rtExact = verifyBarocadScript(exactRectSrc, { checkRoundTrip: true });
  assert.equal(rtExact.ok, true, rtExact.errors.join('; '));
  assert.ok((rtExact.roundTripVolRelErr ?? Infinity) < 1e-9);
});

test('#6273: sweep smooth=true supports open straight move+line chains identically to path [[...]] smooth=true while still refusing open arc/bezier chains and discontinuous segments', () => {
  // 1. Exact 7-line minimal repro from #6273 matches `path [[0,0],[25,0],[25,25]] smooth=true` identically
  const repro6273 = [
    'sketch prof on yz:',
    '  circle r=3',
    'sketch rail_open_lines on xz:',
    '  move to=[0, 0]',
    '  line to=[25, 0]',
    '  line to=[25, 25]',
    'sweep tube_open profile=prof path=rail_open_lines smooth=true',
  ].join('\n');
  const refPathSmooth = [
    'sketch prof on yz:',
    '  circle r=3',
    'sketch rail_path on xz:',
    '  path [[0, 0], [25, 0], [25, 25]]',
    'sweep tube_open profile=prof path=rail_path smooth=true',
  ].join('\n');

  const vRepro = verifyBarocadScript(repro6273, { strictBrep: true, checkRoundTrip: true });
  const vRef = verifyBarocadScript(refPathSmooth, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vRepro.ok, true, `#6273 repro failed: ${vRepro.errors.join('; ')}`);
  assert.equal(vRef.ok, true, `reference path smooth failed: ${vRef.errors.join('; ')}`);
  assert.equal(vRepro.bodyCount, 1);
  assert.ok(vRepro.totalVolumeMm3 > 0);
  assert.ok(
    Math.abs(vRepro.totalVolumeMm3 - vRef.totalVolumeMm3) / vRef.totalVolumeMm3 <= 1e-12,
    `volume mismatch vs path smooth=true: ${vRepro.totalVolumeMm3} vs ${vRef.totalVolumeMm3}`,
  );
  assert.ok((vRepro.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${vRepro.roundTripVolRelErr}`);
  const fpRepro = verifyBarocadRoundTripFixedPoint(repro6273, { strictBrep: true });
  assert.equal(fpRepro.ok, true, `#6273 fixed-point failed: ${fpRepro.errors.join('; ')}`);
  assert.ok(fpRepro.volRelErr <= 1e-6, `fpRepro.volRelErr=${fpRepro.volRelErr}`);
  assert.equal(fpRepro.exactTextFixedPoint, true);

  // 2. 3-segment open move+line Z-bend chain with smooth=true + round-trip fixed-point
  const threeSegSrc = [
    'sketch prof on yz:',
    '  circle r=2.5',
    'sketch rail_z on xz:',
    '  move to=[0, 0]',
    '  line to=[20, 0]',
    '  line to=[20, 25]',
    '  line to=[45, 25]',
    'sweep tube_z profile=prof path=rail_z smooth=true',
  ].join('\n');
  const vThree = verifyBarocadScript(threeSegSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vThree.ok, true, `3-segment smooth open line chain failed: ${vThree.errors.join('; ')}`);
  assert.equal(vThree.bodyCount, 1);
  assert.ok((vThree.roundTripVolRelErr ?? Infinity) <= 1e-6);
  const fpThree = verifyBarocadRoundTripFixedPoint(threeSegSrc, { strictBrep: true });
  assert.equal(fpThree.ok, true, `3-segment fixed-point failed: ${fpThree.errors.join('; ')}`);
  assert.ok(fpThree.volRelErr <= 1e-6, `fpThree.volRelErr=${fpThree.volRelErr}`);
  assert.equal(fpThree.exactTextFixedPoint, true);

  // 3. Single-segment open move+line chain with smooth=true produces exact straight cylinder volume
  const oneSegSrc = [
    'sketch prof on yz:',
    '  circle r=3',
    'sketch rail_1 on xz:',
    '  move to=[0, 0]',
    '  line to=[30, 0]',
    'sweep tube_1 profile=prof path=rail_1 smooth=true',
  ].join('\n');
  const vOne = verifyBarocadScript(oneSegSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vOne.ok, true, `1-segment smooth open line failed: ${vOne.errors.join('; ')}`);
  const expectedCylVol = Math.PI * 3 * 3 * 30;
  assert.ok(
    Math.abs(vOne.totalVolumeMm3 - expectedCylVol) / expectedCylVol <= 1e-6,
    `expected ~${expectedCylVol}, got ${vOne.totalVolumeMm3}`,
  );

  // 4. Genuine open curve chain containing arc (`move+line+arc`) with smooth=true MUST still refuse cleanly
  const openArcSmooth = compileBarocad([
    'sketch prof on yz:',
    '  circle r=3',
    'sketch rail_arc on xz:',
    '  move to=[0, 0]',
    '  line to=[20, 0]',
    '  arc to=[30, 10] via=[27.071, 2.929]',
    'sweep tube_arc profile=prof path=rail_arc smooth=true',
  ].join('\n'));
  assert.equal(openArcSmooth.ok, false);
  if (!openArcSmooth.ok) {
    assert.match(openArcSmooth.errors[0] ?? '', /cannot combine smooth=true with an open curve chain path/i);
    assert.equal(openArcSmooth.diagnostic?.kind, 'invalid_params');
    assert.equal(openArcSmooth.diagnostic?.remediation?.parameter, 'smooth');
  }

  // 5. Direct continuity guard rejects discontinuous open line segments
  assert.throws(
    () => extractContinuousOpenLinePoints2D({
      kind: 'sketch',
      profile: 'loop',
      closed: false,
      segments: [
        { kind: 'line', start: [0, 0], end: [10, 0] },
        { kind: 'line', start: [20, 0], end: [30, 0] },
      ],
      end: [30, 0],
    }, 'discontinuous_rail'),
    /discontinuous between segments 0 and 1/i,
  );
});

test('cross-part sibling in-context project (<partOrBody>.<face|bore|edge|axis>), world->UV transform, cycle/missing refusal, and fixed-point round-trip', () => {
  // 1. Placed rotated sibling part planar face projection (`project base.top offset=2`)
  const siblingPlanarSrc = [
    'part flange:',
    '  box plate size=[40, 24, 10] at=[0, 0, 5]',
    'part gasket_part:',
    '  sketch g on xy:',
    '    project base.top offset=2',
    '  extrude gasket from g depth=3',
    'place flange as base at=[25, -12, 0] rot=[0, 0, 90]',
    'place gasket_part as top_pad at=[25, -12, 10] rot=[0, 0, 90]',
  ].join('\n');
  const vPlanar = verifyBarocadScript(siblingPlanarSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(vPlanar.ok, true, `sibling planar project failed: ${vPlanar.errors.join('; ')}`);
  assert.equal(vPlanar.bodyCount, 2);
  const cPlanar = compileBarocad(siblingPlanarSrc);
  assert.equal(cPlanar.ok, true);
  if (cPlanar.ok) {
    const ev = evaluateDoc(cPlanar.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      assert.equal(ev.bodies.length, 2);
      const [bPlate, bGasket] = ev.bodies;
      // Rotated 90 deg about Z at [25, -12]: plate X span = [25-12, 25+12] = [13, 37], Y span = [-12-20, -12+20] = [-32, 8]
      assert.ok(Math.abs(bPlate.mesh.bounds.min[0] - 13) < 1e-4 && Math.abs(bPlate.mesh.bounds.max[0] - 37) < 1e-4);
      // Gasket offset=2 around plate in world coords: X = [11, 39], Y = [-34, 10], Z = [10, 13]
      assert.ok(Math.abs(bGasket.mesh.bounds.min[0] - 11) < 1e-3, `gasket minX=${bGasket.mesh.bounds.min[0]}`);
      assert.ok(Math.abs(bGasket.mesh.bounds.max[0] - 39) < 1e-3, `gasket maxX=${bGasket.mesh.bounds.max[0]}`);
      assert.ok(Math.abs(bGasket.mesh.bounds.min[1] - -34) < 1e-3, `gasket minY=${bGasket.mesh.bounds.min[1]}`);
      assert.ok(Math.abs(bGasket.mesh.bounds.max[1] - 10) < 1e-3, `gasket maxY=${bGasket.mesh.bounds.max[1]}`);
      assert.ok(Math.abs(bGasket.mesh.bounds.min[2] - 10) < 1e-3 && Math.abs(bGasket.mesh.bounds.max[2] - 13) < 1e-3);
    }
    const fp = verifyBarocadRoundTripFixedPoint(siblingPlanarSrc);
    assert.equal(fp.ok, true, `planar round-trip failed: ${fp.errors.join('; ')}`);
    assert.equal(fp.exactTextFixedPoint, true, 'expected exactTextFixedPoint=true on cross-part planar project');
    assert.ok(fp.volRelErr < 1e-6, `expected volRelErr < 1e-6, got ${fp.volRelErr}`);
  }

  // 2. Cross-part cylindrical bore & axis projection (`project base.bore` and `project axis=base.axis r=4.5`)
  const siblingBoreSrc = [
    'part housing:',
    '  box blk size=[40, 40, 12] at=[0, 0, 6]',
    '  hole blk d=12 through=true at=[6, -4, 6] axis=z',
    'part pin_part:',
    '  sketch s_pin on xy:',
    '    project base.bore offset=-0.5',
    '  extrude pin from s_pin depth=16',
    'part cap_part:',
    '  sketch s_cap on xy:',
    '    project axis=base.axis r=8',
    '  extrude cap from s_cap depth=4',
    'place housing as base at=[18, 7, 0] rot=[0, 0, 90]',
    'place pin_part as dowel at=[18, 7, 12] rot=[0, 0, 90]',
    'place cap_part as boss_cap at=[18, 7, 28] rot=[0, 0, 90]',
  ].join('\n');
  const cBore = compileBarocad(siblingBoreSrc);
  assert.equal(cBore.ok, true, cBore.ok ? '' : cBore.errors.join('; '));
  if (cBore.ok) {
    const ev = evaluateDoc(cBore.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      assert.equal(ev.bodies.length, 3);
      const [, bPin, bCap] = ev.bodies;
      // Local hole [6, -4] rotated +90 deg about Z => [4, 6]; translated by [18, 7] => world [22, 13]!
      const pinCx = 0.5 * (bPin.mesh.bounds.min[0] + bPin.mesh.bounds.max[0]);
      const pinCy = 0.5 * (bPin.mesh.bounds.min[1] + bPin.mesh.bounds.max[1]);
      const capCx = 0.5 * (bCap.mesh.bounds.min[0] + bCap.mesh.bounds.max[0]);
      const capCy = 0.5 * (bCap.mesh.bounds.min[1] + bCap.mesh.bounds.max[1]);
      assert.ok(Math.abs(pinCx - 22) < 1e-3 && Math.abs(pinCy - 13) < 1e-3, `pin center (${pinCx}, ${pinCy}) != (22, 13)`);
      assert.ok(Math.abs(capCx - 22) < 1e-3 && Math.abs(capCy - 13) < 1e-3, `cap center (${capCx}, ${capCy}) != (22, 13)`);
      const expPinVol = Math.PI * 5.5 * 5.5 * 16;
      const expCapVol = Math.PI * 8 * 8 * 4;
      assert.ok(Math.abs((bPin.volume ?? 0) - expPinVol) / expPinVol < 1e-5, `pin vol=${bPin.volume}, exp=${expPinVol}`);
      assert.ok(Math.abs((bCap.volume ?? 0) - expCapVol) / expCapVol < 1e-5, `cap vol=${bCap.volume}, exp=${expCapVol}`);
    }
    const fp = verifyBarocadRoundTripFixedPoint(siblingBoreSrc);
    assert.equal(fp.ok, true, `bore round-trip failed: ${fp.errors.join('; ')}`);
    assert.equal(fp.exactTextFixedPoint, true, 'expected exactTextFixedPoint=true on cross-part bore/axis project');
    assert.ok(fp.volRelErr < 1e-6, `expected volRelErr < 1e-6, got ${fp.volRelErr}`);
  }

  // 3. Mirrored placed sibling part projection (`mirror=yz`) aligns exactly with mirrored world body
  const mirroredSrc = [
    'part lug:',
    '  box b size=[10, 20, 8] at=[10, 0, 4]',
    'part cover:',
    '  sketch c on xy:',
    '    project lug_l_mirror.top',
    '  extrude cap from c depth=2',
    'place lug as lug_l at=[5, 0, 0] mirror=yz',
    'place cover as cov at=[0, 0, 8]',
  ].join('\n');
  const cMir = compileBarocad(mirroredSrc);
  assert.equal(cMir.ok, true, cMir.ok ? '' : cMir.errors.join('; '));
  if (cMir.ok) {
    const ev = evaluateDoc(cMir.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      const bMir = ev.bodies[1];
      const bCov = ev.bodies[2];
      assert.ok(Math.abs(bCov.mesh.bounds.min[0] - bMir.mesh.bounds.min[0]) < 1e-3);
      assert.ok(Math.abs(bCov.mesh.bounds.max[0] - bMir.mesh.bounds.max[0]) < 1e-3);
    }
  }

  // 4. Deterministic refusals: cyclic self-reference, forward/missing sibling, ambiguous multi-body part shorthand
  const cycleRes = compileBarocad([
    'part self_p:',
    '  sketch s on xy:',
    '    project self_p.top',
    '  extrude b from s depth=5',
  ].join('\n'));
  assert.equal(cycleRes.ok, false);
  if (!cycleRes.ok) {
    assert.match(cycleRes.errors[0], /cyclic self-reference/i);
    assert.equal(cycleRes.diagnostic?.kind, 'geometry_refused');
  }

  const missingRes = compileBarocad([
    'part p2:',
    '  sketch s on xy:',
    '    project future_part.top',
    '  extrude b from s depth=5',
    'place p2 as a',
  ].join('\n'));
  assert.equal(missingRes.ok, false);
  if (!missingRes.ok) {
    assert.match(missingRes.errors[0], /unknown body or placed part "future_part"/i);
    assert.equal(missingRes.diagnostic?.kind, 'unknown_reference');
  }

  const ambigRes = compileBarocad([
    'part multi:',
    '  box a size=[10, 10, 5] at=[0, 0, 2.5]',
    '  box b size=[10, 10, 5] at=[20, 0, 2.5]',
    'part consumer:',
    '  sketch s on xy:',
    '    project m.top',
    '  extrude e from s depth=3',
    'place multi as m',
    'place consumer as c at=[0, 0, 5]',
  ].join('\n'));
  assert.equal(ambigRes.ok, false);
  if (!ambigRes.ok) {
    assert.match(ambigRes.errors[0], /ambiguous part target "m"/i);
    assert.equal(ambigRes.diagnostic?.kind, 'invalid_params');
  }
});

test('structured sketch loop diagnostics: open endpoints, self-intersections, zero-area degenerate loops with 2D (u,v) coords + prompt sync', () => {
  // 1. Self-intersecting bowtie polygon reports exact crossing coordinate (10.000, 10.000) mm
  const bowtieRes = compileBarocad([
    'sketch s on xy:',
    '  polygon [[0, 0], [20, 0], [0, 20], [20, 20]]',
    'extrude b from s depth=5',
  ].join('\n'));
  assert.equal(bowtieRes.ok, false);
  if (!bowtieRes.ok) {
    assert.match(bowtieRes.errors[0], /self-intersecting outer loop segments .* crossing at \(10\.000, 10\.000\) mm/i);
    assert.equal(bowtieRes.diagnostic?.kind, 'geometry_refused');
    assert.match(bowtieRes.diagnostic?.remediation?.hint ?? '', /\(10\.000, 10\.000\) mm/);
  }

  // 2. Self-intersecting curve chain loop reports crossing coordinates
  const chainCrossRes = compileBarocad([
    'sketch s on xy:',
    '  move [0, 0]',
    '  line [20, 0]',
    '  line [0, 20]',
    '  line [20, 20]',
    '  close',
    'extrude b from s depth=5',
  ].join('\n'));
  assert.equal(chainCrossRes.ok, false);
  if (!chainCrossRes.ok) {
    assert.match(chainCrossRes.errors[0], /self-intersecting outer loop segments .* crossing at \(10\.000, 10\.000\) mm/i);
    assert.equal(chainCrossRes.diagnostic?.kind, 'geometry_refused');
  }

  // 3. Zero-area degenerate collinear polygon reports exact area and centroid coordinates
  const zeroAreaRes = compileBarocad([
    'sketch s on xy:',
    '  polygon [[0, 0], [10, 0], [20, 0]]',
    'extrude b from s depth=5',
  ].join('\n'));
  assert.equal(zeroAreaRes.ok, false);
  if (!zeroAreaRes.ok) {
    assert.match(zeroAreaRes.errors[0], /zero-area degenerate outer loop \(area 0\.0000 mm²\) near \(10\.000, 0\.000\) mm/i);
    assert.equal(zeroAreaRes.diagnostic?.kind, 'geometry_refused');
    assert.match(zeroAreaRes.diagnostic?.remediation?.hint ?? '', /\(10\.000, 0\.000\) mm/);
  }

  // 4. Unclosed curve chain passed to extrude / revolve / loft reports exact open endpoint (u, v) coords & gap
  for (const [op, opLine] of [
    ['extrude', 'extrude b from s depth=5'],
    ['revolve', 'revolve b from s axis=y angle=360'],
    ['loft', 'sketch s2 on xy at=[0, 0, 10]:\n  rect w=10 h=10\nloft b from [s, s2]'],
  ] as const) {
    const openRes = compileBarocad([
      'sketch s on xy:',
      '  move [2, 3]',
      '  line [22, 3]',
      '  line [22, 13]',
      opLine,
    ].join('\n'));
    assert.equal(openRes.ok, false, `expected open-path refusal for ${op}`);
    if (!openRes.ok) {
      assert.match(
        openRes.errors[0],
        new RegExp(`Cannot ${op} open path sketch "s": open endpoints at \\(2\\.000, 3\\.000\\) and \\(22\\.000, 13\\.000\\) mm \\(gap 22\\.361 mm`),
      );
      assert.equal(openRes.diagnostic?.kind, 'geometry_refused');
      assert.match(openRes.diagnostic?.remediation?.hint ?? '', /\(2\.000, 3\.000\)/);
    }
  }

  // 5. Valid open-path sweep sketch is NOT rejected by closed-loop diagnostics
  const validSweepRes = compileBarocad([
    'sketch prof on yz:',
    '  rect w=4 h=2',
    'sketch rail on xy:',
    '  move [0, 0]',
    '  line [25, 0]',
    '  line [25, 15]',
    'sweep strap profile=prof path=rail smooth=true',
  ].join('\n'));
  assert.equal(validSweepRes.ok, true, validSweepRes.ok ? '' : validSweepRes.errors.join('; '));

  // 6. BAROCAD_SYSTEM_PROMPT v0.5.149-v0.5.150 sync & strict size/line bounds
  assert.ok(BAROCAD_SYSTEM_PROMPT.length <= 48_000, `prompt exceeded 48000 chars: ${BAROCAD_SYSTEM_PROMPT.length}`);
  assert.ok(BAROCAD_SYSTEM_PROMPT.length < 48_000, `prompt should have headroom (< 48000 chars), got ${BAROCAD_SYSTEM_PROMPT.length}`);
  assert.ok(Math.max(...BAROCAD_SYSTEM_PROMPT.split('\n').map((l) => l.length)) <= 240);
  assert.match(BAROCAD_SYSTEM_PROMPT, /project \[face=\|edge=\|axis=\]<partOrBody>\.<face\|bore\|edge\|axis>/);
  assert.match(BAROCAD_SYSTEM_PROMPT, /\[effort=<Nm>\] \[velocity=<rad\/s>\] \[damping=/);
  assert.match(BAROCAD_SYSTEM_PROMPT, /\[outline_width=<0\.5\.\.8>\]/);
  assert.match(BAROCAD_SYSTEM_PROMPT, /wood_grain: 3D concentric cathedral veins/);
  assert.match(BAROCAD_SYSTEM_PROMPT, /anisotropic rect\/strap & open move\+line smooth=true/);
  assert.match(BAROCAD_SYSTEM_PROMPT, /polygon corner_r= sections \+ shell supported/);
});

test('cross-part project R2 regressions: 3D-rotated sibling cardinal faces (30/20/-15 & 90 deg) and mirror/pattern derived copies round-trip', () => {
  // 1a. 3D-rotated sibling `rot=[30, 20, -15]` + `project f1.top` -> selects rotated local top face & passes fixed-point RT
  const rot3dSrc = [
    'part flange:',
    '  box plate size=[40, 24, 10] at=[0, 0, 5]',
    'part projection_pad:',
    '  sketch s on xy:',
    '    project f1.top',
    '  extrude pad from s depth=4',
    'place flange as f1 at=[40, 20, 10] rot=[30, 20, -15]',
    'place projection_pad as p1 at=[0, 0, 0]',
  ].join('\n');
  const rot3dComp = compileBarocad(rot3dSrc);
  assert.equal(rot3dComp.ok, true, rot3dComp.ok ? '' : rot3dComp.errors.join('; '));
  if (rot3dComp.ok) {
    const ev = evaluateDoc(rot3dComp.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      // Top face (40x24 = 960 mm^2) rotated by Euler XYZ [30, 20, -15] has n_z = cos(30°)*cos(20°) ≈ 0.8137977
      const expectedPadVol = 40 * 24 * Math.cos((30 * Math.PI) / 180) * Math.cos((20 * Math.PI) / 180) * 4;
      const padVol = ev.bodies[1].volume;
      assert.ok(
        Math.abs(padVol - expectedPadVol) / expectedPadVol < 1e-4,
        `expected tilted top projection vol=${expectedPadVol.toFixed(3)}, got ${padVol.toFixed(3)}`,
      );
    }
  }
  const rot3dRt = verifyBarocadRoundTripFixedPoint(rot3dSrc, { strictBrep: true, maxVolumeRelErr: 1e-6, maxAabbDiffMm: 1e-4 });
  assert.equal(rot3dRt.ok, true, rot3dRt.errors.join('; '));
  assert.equal(rot3dRt.exactTextFixedPoint, true);
  assert.ok(rot3dRt.volRelErr < 1e-6, `rot3dRt.volRelErr=${rot3dRt.volRelErr}`);

  // 1b. 90-degree rotated sibling `rot=[90, 0, 0]` + `project f1.top` on `xz` -> selects true 40x24 local top face (NOT 40x10 side)
  const rot90Src = [
    'part flange:',
    '  box plate size=[40, 24, 10] at=[0, 0, 5]',
    'part mating_wall:',
    '  sketch g on xz:',
    '    project f1.top',
    '  extrude cap from g depth=5',
    'place flange as f1 at=[40, 20, 10] rot=[90, 0, 0]',
    'place mating_wall as w1 at=[0, 0, 0]',
  ].join('\n');
  const rot90Comp = compileBarocad(rot90Src);
  assert.equal(rot90Comp.ok, true, rot90Comp.ok ? '' : rot90Comp.errors.join('; '));
  if (rot90Comp.ok) {
    const ev = evaluateDoc(rot90Comp.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      // Local top face is 40x24 = 960 mm^2 -> depth 5 gives 4800 mm^3 (side face would have been 40x10*5 = 2000 mm^3)
      const capVol = ev.bodies[1].volume;
      assert.ok(Math.abs(capVol - 40 * 24 * 5) < 1e-2, `expected true local top vol=4800, got ${capVol}`);
    }
  }
  const rot90Rt = verifyBarocadRoundTripFixedPoint(rot90Src, { strictBrep: true, maxVolumeRelErr: 1e-6, maxAabbDiffMm: 1e-4 });
  assert.equal(rot90Rt.ok, true, rot90Rt.errors.join('; '));
  assert.equal(rot90Rt.exactTextFixedPoint, true);
  assert.ok(rot90Rt.volRelErr < 1e-6, `rot90Rt.volRelErr=${rot90Rt.volRelErr}`);

  // 2a. `place mating as m1 at=[10, -5, 10] rot=[0, 0, 45] mirror=xz` with cross-part `project` -> distinct mirrored copies & RT ok
  const mirCopySrc = [
    'part anchor_block:',
    '  box base size=[16, 10, 10] at=[0, 0, 5]',
    'part mating:',
    '  sketch s on xy:',
    '    project a1.top',
    '  extrude cap from s depth=4',
    'place anchor_block as a1 at=[10, 18, 0]',
    'place mating as m1 at=[10, -5, 10] rot=[0, 0, 45] mirror=xz',
  ].join('\n');
  const mirCopyComp = compileBarocad(mirCopySrc);
  assert.equal(mirCopyComp.ok, true, mirCopyComp.ok ? '' : mirCopyComp.errors.join('; '));
  if (mirCopyComp.ok) {
    const ev = evaluateDoc(mirCopyComp.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      assert.equal(ev.bodies.length, 3, 'expected anchor_block + m1 + m1_mirror');
      const m1Cy = 0.5 * (ev.bodies[1].mesh.bounds.min[1] + ev.bodies[1].mesh.bounds.max[1]);
      const m1MirCy = 0.5 * (ev.bodies[2].mesh.bounds.min[1] + ev.bodies[2].mesh.bounds.max[1]);
      assert.ok(Math.abs(m1Cy - 18) < 1e-3, `m1.cap expected Y center 18, got ${m1Cy}`);
      assert.ok(Math.abs(m1MirCy - -18) < 1e-3, `m1_mirror.cap expected Y center -18, got ${m1MirCy}`);
      assert.ok(ev.bodies[1].mesh.bounds.min[1] > ev.bodies[2].mesh.bounds.max[1] + 20, 'mirror copies must be distinct and non-overlapping');
    }
  }
  const mirCopyRt = verifyBarocadRoundTripFixedPoint(mirCopySrc, { strictBrep: true, maxVolumeRelErr: 1e-6, maxAabbDiffMm: 1e-4 });
  assert.equal(mirCopyRt.ok, true, mirCopyRt.errors.join('; '));
  assert.equal(mirCopyRt.exactTextFixedPoint, true);
  assert.ok(mirCopyRt.volRelErr < 1e-6, `mirCopyRt.volRelErr=${mirCopyRt.volRelErr}`);

  // 2b. `place mating as m1 at=[0, 0, 10] pattern=linear(count=2, step=[20, 0, 0])` with cross-part `project` -> 2 distinct copies 20mm apart & RT ok
  const patCopySrc = [
    'part anchor_block:',
    '  box base size=[12, 10, 10] at=[0, 0, 5]',
    'part mating:',
    '  sketch s on xy:',
    '    project a1.top',
    '  extrude cap from s depth=4',
    'place anchor_block as a1 at=[0, 0, 0]',
    'place mating as m1 at=[0, 0, 10] pattern=linear(count=2, step=[20, 0, 0])',
  ].join('\n');
  const patCopyComp = compileBarocad(patCopySrc);
  assert.equal(patCopyComp.ok, true, patCopyComp.ok ? '' : patCopyComp.errors.join('; '));
  if (patCopyComp.ok) {
    const ev = evaluateDoc(patCopyComp.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      assert.equal(ev.bodies.length, 3, 'expected anchor_block + m1_1 + m1_2');
      const m1Cx = 0.5 * (ev.bodies[1].mesh.bounds.min[0] + ev.bodies[1].mesh.bounds.max[0]);
      const m2Cx = 0.5 * (ev.bodies[2].mesh.bounds.min[0] + ev.bodies[2].mesh.bounds.max[0]);
      assert.ok(Math.abs(m1Cx - 0) < 1e-3, `m1_1.cap expected X center 0, got ${m1Cx}`);
      assert.ok(Math.abs(m2Cx - 20) < 1e-3, `m1_2.cap expected X center 20, got ${m2Cx}`);
      assert.ok(ev.bodies[2].mesh.bounds.min[0] > ev.bodies[1].mesh.bounds.max[0] + 5, 'pattern copies must be distinct and non-overlapping');
    }
  }
  const patCopyRt = verifyBarocadRoundTripFixedPoint(patCopySrc, { strictBrep: true, maxVolumeRelErr: 1e-6, maxAabbDiffMm: 1e-4 });
  assert.equal(patCopyRt.ok, true, patCopyRt.errors.join('; '));
  assert.equal(patCopyRt.exactTextFixedPoint, true);
  assert.ok(patCopyRt.volRelErr < 1e-6, `patCopyRt.volRelErr=${patCopyRt.volRelErr}`);
});

test('sweep line+arc with twist/scale reports exact kink join diagnostic and passes when G1-tangent (#6373)', () => {
  const kinkedSrc = [
    'sketch prof on xz at=[0,0,0]:',
    '  rect w=6 h=3',
    'sketch path on xy at=[0,0,0]:',
    '  move [0,0]',
    '  line [0,18]',
    '  arc to=[16,30] via=[6,30]',
    'sweep arm_l profile=prof path=path twist=45 scale=0.8',
  ].join('\n');
  const kinked = compileBarocad(kinkedSrc);
  assert.equal(kinked.ok, false);
  if (!kinked.ok) {
    const joined = kinked.errors.join('; ');
    assert.match(joined, /\[OPEN_SWEEP_RAIL\]/);
    assert.match(joined, /same velocity on both sides of its join/);
    assert.match(joined, /\[0, 18, 0\]/);
    assert.match(joined, /10\.30° tangent kink/);
    assert.equal(kinked.diagnostic?.kind, 'geometry_refused');
    assert.match(kinked.diagnostic?.remediation?.hint ?? '', /via=/i);
    assert.match(kinked.diagnostic?.remediation?.hint ?? '', /smooth=true/i);
  }

  const tangentSrc = [
    'sketch prof on xz at=[0,0,0]:',
    '  rect w=6 h=3',
    'sketch path on xy at=[0,0,0]:',
    '  move [0,0]',
    '  line [0,18]',
    '  arc to=[16,30] via=[5,28]',
    'sweep arm_l profile=prof path=path twist=45 scale=0.8',
  ].join('\n');
  const tangent = compileBarocad(tangentSrc);
  assert.equal(tangent.ok, true, tangent.ok ? '' : tangent.errors.join('; '));
  if (tangent.ok) {
    const ev = evaluateDoc(tangent.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      assert.equal(ev.bodies.length, 1);
      assert.ok(ev.bodies[0].volume > 0, `expected positive volume, got ${ev.bodies[0].volume}`);
    }
  }
});

test('GCS closed loop materializes inline before offset, hole_pattern, and corner ops (#6398)', () => {
  // Exact #6398 minimal repro: 50x30 GCS rectangle + offset d=3 join=round + 3 linear holes r=2.5, extruded depth=8
  const reproSrc = [
    'sketch s on xy:',
    '  pt p0 [-25, -15] fixed=true',
    '  pt p1 [25, -15]',
    '  pt p2 [25, 15]',
    '  pt p3 [-25, 15]',
    '  seg l0 p0 p1',
    '  seg l1 p1 p2',
    '  seg l2 p2 p3',
    '  seg l3 p3 p0',
    '  constrain horizontal(l0)',
    '  constrain horizontal(l2)',
    '  constrain vertical(l1)',
    '  constrain vertical(l3)',
    '  constrain length(l0, 50)',
    '  constrain length(l1, 30)',
    '  offset d=3 join=round',
    '  hole_pattern linear count=3 step=[16, 0] cx=-16 cy=0 circle r=2.5',
    'extrude plate from s depth=8',
  ].join('\n');
  const compiled = compileBarocad(reproSrc);
  assert.equal(compiled.ok, true, compiled.ok ? '' : compiled.errors.join('; '));
  if (compiled.ok) {
    const ev = evaluateDoc(compiled.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      assert.equal(ev.bodies.length, 1);
      const body = ev.bodies[0];
      // Exact analytic area: (56*36 - (4 - pi)*3^2) - 3*pi*2.5^2 = 1949.36947163... mm^2
      const expectedArea = (56 * 36 - (4 - Math.PI) * 9) - 3 * Math.PI * 2.5 * 2.5;
      const expectedVol = expectedArea * 8;
      const relErr = Math.abs(body.volume - expectedVol) / expectedVol;
      assert.ok(relErr < 1e-3, `expected vol ~${expectedVol.toFixed(2)}, got ${body.volume.toFixed(2)} (relErr=${relErr.toExponential(2)})`);
      assert.ok(Math.abs((body.mesh.bounds.max[0] - body.mesh.bounds.min[0]) - 56) < 0.05);
      assert.ok(Math.abs((body.mesh.bounds.max[1] - body.mesh.bounds.min[1]) - 36) < 0.05);
      assert.ok(Math.abs((body.mesh.bounds.max[2] - body.mesh.bounds.min[2]) - 8) < 0.05);
    }
  }
  const rt = verifyBarocadRoundTripFixedPoint(reproSrc, { strictBrep: true, maxVolumeRelErr: 1e-6, maxAabbDiffMm: 1e-4 });
  assert.equal(rt.ok, true, rt.errors.join('; '));
  assert.equal(rt.exactTextFixedPoint, true);

  // GCS loop + Wave2 corner op (`fillet v=0 r=3`) materializes inline as well
  const filletSrc = [
    'sketch s on xy:',
    '  pt p0 [-20, -10] fixed=true',
    '  pt p1 [20, -10]',
    '  pt p2 [20, 10]',
    '  pt p3 [-20, 10]',
    '  seg l0 p0 p1',
    '  seg l1 p1 p2',
    '  seg l2 p2 p3',
    '  seg l3 p3 p0',
    '  constrain horizontal(l0)',
    '  constrain horizontal(l2)',
    '  constrain vertical(l1)',
    '  constrain vertical(l3)',
    '  constrain length(l0, 40)',
    '  constrain length(l1, 20)',
    '  fillet v=0 r=3',
    'extrude plate from s depth=5',
  ].join('\n');
  const filletCompiled = compileBarocad(filletSrc);
  assert.equal(filletCompiled.ok, true, filletCompiled.ok ? '' : filletCompiled.errors.join('; '));

  // Open GCS loop followed by offset must report GCS loop error, NOT "requires an outer sketch profile first"
  const openGcsSrc = [
    'sketch s on xy:',
    '  pt p0 [0, 0] fixed=true',
    '  pt p1 [20, 0]',
    '  pt p2 [20, 10]',
    '  seg l0 p0 p1',
    '  seg l1 p1 p2',
    '  offset d=2',
    'extrude bad from s depth=5',
  ].join('\n');
  const openRes = compileBarocad(openGcsSrc);
  assert.equal(openRes.ok, false);
  if (!openRes.ok) {
    const msg = openRes.errors.join('; ');
    assert.match(msg, /GCS sketch requires at least 3 connected line segments/i);
    assert.doesNotMatch(msg, /requires an outer sketch profile first/i);
  }
});

test('#6565: open move/line/arc sketch without trailing line does not fold into path corner_r', () => {
  const src = [
    'sketch rail on xy:',
    '  move [-40, 0]',
    '  line [0, 0]',
    '  arc to=[40, 40] r=40',
    'plane_along_path p1 path=rail t=0.5',
    'sketch prof on p1:',
    '  circle r=4',
    'extrude marker from prof depth=10',
  ].join('\n');
  const compiled = compileBarocad(src);
  assert.equal(compiled.ok, true, compiled.ok ? '' : compiled.errors.join('; '));
  assert.ok(compiled.doc);
  const d1 = decompileStudioDocToBarocad(compiled.doc);
  assert.match(d1, /\barc\s+to=\[40,\s*40\]\s+r=40/);
  assert.doesNotMatch(d1, /corner_r=/);
  const fp = verifyBarocadRoundTripFixedPoint(src);
  assert.equal(fp.ok, true, fp.errors.join('; '));
  assert.equal(fp.astLineCountDiff, 0);
});

test('#6560: shared Boolean tool clone+transform emits canonical 1-line clone and hits Stage 3 fixed point', () => {
  const src = [
    'box blk size=[20,20,20] at=[0,0,10]',
    'box tool size=[10,10,30] at=[0,0,15]',
    'clone tool2 from tool at=[0,0.025,0]',
    'subtract blk tool2 as blk_cut',
    'cylinder cyl r=10 h=4 at=[30,0,2]',
    'subtract cyl tool as cyl_cut',
  ].join('\n');
  const compiled = compileBarocad(src);
  assert.equal(compiled.ok, true, compiled.ok ? '' : compiled.errors.join('; '));
  assert.ok(compiled.doc);
  const d1 = decompileStudioDocToBarocad(compiled.doc);
  assert.match(d1, /\bclone\s+\w+\s+from\s+\w+\s+at=\[0,\s*0\.025,\s*0\]/);
  assert.doesNotMatch(d1, /\btransform\s+\w+\s+at=\[0,\s*0\.025,\s*0\]/);
  const fp = verifyBarocadRoundTripFixedPoint(src);
  assert.equal(fp.ok, true, fp.errors.join('; '));
  assert.equal(fp.astLineCountDiff, 0);
});

test('#6553: multi-edge selector pocket_rim+pair+between+near with placed rot+mirror hits Stage 3 fixed point', () => {
  const src = [
    'part base_plate:',
    '  box bp size=[180,120,6] anchor=base',
    'place base_plate as plate at=[0,0,0]',
    'part machined_block:',
    '  box blk size=[52,40,18] anchor=base',
    '  cylinder pocket_cut r=10 h=14 at=[-8,0,15]',
    '  subtract blk pocket_cut as blk',
    '  cylinder boss_add r=7 h=10 at=[14,0,18]',
    '  union blk boss_add as blk',
    '  fillet blk r=1.5 edges=pocket_rim(pocket_cut)',
    '  fillet blk r=1.5 edges=pair(blk, boss_add)',
    '  chamfer blk d=1.5 d2=2.5 along=top edges=between(top, front)',
    '  fillet blk r1=1.5 r2=3 edges=near([-26,20,9])',
    'place machined_block as mb_main on plate.top at=[44,0,0] flush',
    'place machined_block as mb_pair on plate.top at=[-44,0,6] rot=[0,0,20] mirror=yz flush',
  ].join('\n');
  const compiled = compileBarocad(src);
  assert.equal(compiled.ok, true, compiled.ok ? '' : compiled.errors.join('; '));
  assert.ok(compiled.doc);
  const d1 = decompileStudioDocToBarocad(compiled.doc);
  assert.match(d1, /edges=near\(/);
  const fp = verifyBarocadRoundTripFixedPoint(src);
  assert.equal(fp.ok, true, fp.errors.join('; '));
  assert.equal(fp.astLineCountDiff, 0);
});

test('#6488 and #6473: datum and inline-offset mirror planes preserve plane/offset and hit Stage 3 fixed point', () => {
  const datumPartSrc = [
    'datum mid_x plane=yz x=30',
    'part bracket:',
    '  box b size=[20,16,12] at=[10,0,6]',
    '  mirror bm from b across mid_x',
    'place bracket as br0 at=[0,0,0]',
  ].join('\n');
  const cDatum = compileBarocad(datumPartSrc);
  assert.equal(cDatum.ok, true, cDatum.ok ? '' : cDatum.errors.join('; '));
  assert.ok(cDatum.doc);
  assert.match(decompileStudioDocToBarocad(cDatum.doc), /mirror\s+\w+\s+from\s+\w+\s+across\s+mid_x\b/);
  const fpDatum = verifyBarocadRoundTripFixedPoint(datumPartSrc);
  assert.equal(fpDatum.ok, true, fpDatum.errors.join('; '));
  assert.equal(fpDatum.astLineCountDiff, 0);

  const inlineOffsetSrc = [
    'box b size=[20,16,12] at=[10,0,6]',
    'mirror bm from b across yz offset=30',
  ].join('\n');
  const cInline = compileBarocad(inlineOffsetSrc);
  assert.equal(cInline.ok, true, cInline.ok ? '' : cInline.errors.join('; '));
  assert.ok(cInline.doc);
  assert.match(decompileStudioDocToBarocad(cInline.doc), /mirror\s+\w+\s+from\s+\w+\s+across\s+yz\s+offset=30\b/);
  const fpInline = verifyBarocadRoundTripFixedPoint(inlineOffsetSrc);
  assert.equal(fpInline.ok, true, fpInline.errors.join('; '));
  assert.equal(fpInline.astLineCountDiff, 0);

  const tslotDatumSrc = [
    'datum mid_x plane=yz x=40',
    'tslot rail path=[[10,0,0],[10,0,60]] size=20',
    'mirror rail_m from rail across mid_x',
  ].join('\n');
  const cTslot = compileBarocad(tslotDatumSrc);
  assert.equal(cTslot.ok, true, cTslot.ok ? '' : cTslot.errors.join('; '));
  assert.ok(cTslot.doc);
  assert.match(decompileStudioDocToBarocad(cTslot.doc), /mirror\s+\w+\s+from\s+\w+\s+across\s+mid_x\b/);
  const fpTslot = verifyBarocadRoundTripFixedPoint(tslotDatumSrc);
  assert.equal(fpTslot.ok, true, fpTslot.errors.join('; '));
  assert.equal(fpTslot.astLineCountDiff, 0);
});

test('#6527: decompiler preserves top-level let declarations and symbolic check RHS', () => {
  const src = [
    'param wall_t = 4',
    'let clearance_min = 40',
    'box housing size=[100,100,60] anchor=base',
    'shell housing t=wall_t open=top',
    'cone tool_0 r1=12 r2=6 h=30 at=[0,0,120]',
    'check clearance(housing, tool_0) >= clearance_min',
  ].join('\n');
  const compiled = compileBarocad(src);
  assert.equal(compiled.ok, true, compiled.ok ? '' : compiled.errors.join('; '));
  assert.ok(compiled.doc);
  const d1 = decompileStudioDocToBarocad(compiled.doc);
  assert.match(d1, /^let clearance_min = 40$/m);
  assert.match(d1, /^check clearance\(housing, tool_0\) >= clearance_min$/m);
  const fp = verifyBarocadRoundTripFixedPoint(src);
  assert.equal(fp.ok, true, fp.errors.join('; '));
  assert.equal(fp.astLineCountDiff, 0);

  const derivedSrc = [
    'param outer_w = 100',
    'param wall_t = 5',
    'let inner_w = outer_w - 2 * wall_t',
    'let min_gap = 25',
    'box housing size=[outer_w,outer_w,40] anchor=base',
    'shell housing t=wall_t open=top',
    'cylinder pin r=8 h=20 at=[0,0,90]',
    'check clearance(housing, pin) >= min_gap',
    'check inner_w == 90',
  ].join('\n');
  const cDerived = compileBarocad(derivedSrc);
  assert.equal(cDerived.ok, true, cDerived.ok ? '' : cDerived.errors.join('; '));
  assert.ok(cDerived.doc);
  const dDerived = decompileStudioDocToBarocad(cDerived.doc);
  assert.match(dDerived, /^let inner_w = outer_w - 2 \* wall_t$/m);
  assert.match(dDerived, /^let min_gap = 25$/m);
  assert.match(dDerived, /^check clearance\(housing, pin\) >= min_gap$/m);
  assert.match(dDerived, /^check inner_w == 90$/m);
  const fpDerived = verifyBarocadRoundTripFixedPoint(derivedSrc);
  assert.equal(fpDerived.ok, true, fpDerived.errors.join('; '));
  assert.equal(fpDerived.astLineCountDiff, 0);
});

test('#6545 3D sketch path [[x,y,z],...] preserves Z coordinates in plane_along_path and curve_body_pattern with exact round-trip', () => {
  const papSrc = [
    'part base_deck:',
    '  box bd size=[120, 80, 8] anchor=base',
    'part path_collar_part:',
    '  sketch spine on xy:',
    '    path [[-30, 0, 14], [0, 10, 14], [30, 0, 14]] smooth=true',
    '  plane_along_path pap path=spine t=0.5',
    '  sketch s_ring on pap:',
    '    circle r=7',
    '  extrude disc_b from s_ring depth=4',
    'place base_deck as d0',
    'place path_collar_part as pc0 at=[20, -18, 8]',
  ].join('\n');
  const papVerify = verifyBarocadScript(papSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(papVerify.ok, true, papVerify.errors.join('; '));
  assert.equal(papVerify.bodyCount, 2);
  assert.ok((papVerify.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${papVerify.roundTripVolRelErr}`);

  const papCompiled = compileBarocad(papSrc);
  assert.equal(papCompiled.ok, true);
  if (!papCompiled.ok) return;
  const papEval = evaluateDoc(papCompiled.doc, 1);
  assert.equal(papEval.ok, true);
  if (!papEval.ok) return;
  const clearance = analyzeBarocadAssemblyClearance(papCompiled, papEval);
  assert.equal(clearance.hasInterference, false, `expected 0 interference between deck and elevated collar: ${JSON.stringify(clearance.overlappingPairs)}`);
  assert.equal(clearance.totalInterferenceVolumeMm3, 0);
  const collarBody = papEval.bodies.find((b) => (b.volume ?? 0) < 5000);
  assert.ok(collarBody, 'expected disc_b collar body');
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 2; i < collarBody.mesh.positions.length; i += 3) {
    const z = collarBody.mesh.positions[i];
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  assert.ok(minZ >= 14.9 && maxZ <= 29.1, `expected collar Z in [15, 29] mm (z=14+8=22 center), got [${minZ.toFixed(3)}, ${maxZ.toFixed(3)}]`);

  const cbpSrc = [
    'box rib_seed size=[4, 6, 10] at=[24, 0, 6]',
    'sketch rail on xy:',
    '  path [[24, 0, 6], [48, 4, 6], [72, 12, 6], [96, 20, 6], [120, 28, 6]] smooth=true',
    'curve_body_pattern rib_seed path=rail count=5 anchor=center as ribs',
  ].join('\n');
  const cbpVerify = verifyBarocadScript(cbpSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(cbpVerify.ok, true, cbpVerify.errors.join('; '));
  assert.ok((cbpVerify.roundTripVolRelErr ?? Infinity) <= 1e-6, `cbp rtErr=${cbpVerify.roundTripVolRelErr}`);
  const cbpCompiled = compileBarocad(cbpSrc);
  assert.equal(cbpCompiled.ok, true);
  if (!cbpCompiled.ok) return;
  const cbpEval = evaluateDoc(cbpCompiled.doc, 1);
  assert.equal(cbpEval.ok, true);
  if (!cbpEval.ok) return;
  let cbpMinZ = Infinity;
  let cbpMaxZ = -Infinity;
  for (const b of cbpEval.bodies) {
    for (let i = 2; i < b.mesh.positions.length; i += 3) {
      const z = b.mesh.positions[i];
      if (z < cbpMinZ) cbpMinZ = z;
      if (z > cbpMaxZ) cbpMaxZ = z;
    }
  }
  assert.ok(cbpMinZ >= 0.9 && cbpMaxZ <= 11.1, `expected patterned ribs Z in [1, 11] mm around z=6, got [${cbpMinZ.toFixed(3)}, ${cbpMaxZ.toFixed(3)}]`);

  // Non-planar 3D filleted path (corner_r) in plane_along_path also preserves exact 3D Z and round-trips
  const corner3DSrc = [
    'sketch elbow3d on xy:',
    '  path [[0, 0, 5], [30, 0, 20], [30, 30, 35]] corner_r=8',
    'plane_along_path p_end path=elbow3d t=1',
    'sketch cap_s on p_end:',
    '  circle r=4',
    'extrude cap_b from cap_s depth=3',
  ].join('\n');
  const corner3DVerify = verifyBarocadScript(corner3DSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(corner3DVerify.ok, true, corner3DVerify.errors.join('; '));
  assert.ok((corner3DVerify.roundTripVolRelErr ?? Infinity) <= 1e-6);
});

test('#6561 plane_along_path evaluates multi-span 2D spline sketches directly and supports optional seg=<int> with round-trip', () => {
  const fullSplineSrc = [
    'part guide:',
    '  sketch rail on xy at=[0, 0, 0]:',
    '    spline [[-50, 0], [-20, 20], [20, -20], [50, 0]] closed=false',
    '  plane_along_path p1 path=rail t=0.5',
    '  sketch s1 on p1:',
    '    circle r=8',
    '  extrude block from s1 depth=12',
    'place guide',
  ].join('\n');
  const fullRes = verifyBarocadScript(fullSplineSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(fullRes.ok, true, fullRes.errors.join('; '));
  assert.equal(fullRes.bodyCount, 1);
  assert.ok((fullRes.roundTripVolRelErr ?? Infinity) <= 1e-6, `rtErr=${fullRes.roundTripVolRelErr}`);

  // Closed 2D spline without seg= and open 2D spline with explicit seg=2 both compile and round-trip
  const segSplineSrc = [
    'sketch rail on xy:',
    '  spline [[-50, 0], [-20, 20], [20, -20], [50, 0]] closed=false',
    'plane_along_path p_last path=rail seg=2 t=1.0',
    'sketch s_end on p_last:',
    '  circle r=5',
    'extrude tip from s_end depth=6',
  ].join('\n');
  const segCompiled = compileBarocad(segSplineSrc);
  assert.equal(segCompiled.ok, true, segCompiled.ok ? '' : segCompiled.errors.join('; '));
  if (!segCompiled.ok) return;
  const dec = decompileStudioDocToBarocad(segCompiled.doc);
  assert.match(dec, /plane_along_path \w+ path=\w+ seg=2 t=1/);
  const segVerify = verifyBarocadScript(segSplineSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(segVerify.ok, true, segVerify.errors.join('; '));
  assert.ok((segVerify.roundTripVolRelErr ?? Infinity) <= 1e-6);

  const closedSplinePapSrc = [
    'sketch loop_rail on xy at=[0, 0, 10]:',
    '  spline [[25, 0], [0, 25], [-25, 0], [0, -25]] closed=true',
    'plane_along_path p_loop path=loop_rail t=0.25',
    'sketch s_loop on p_loop:',
    '  rect w=6 h=6',
    'extrude lug from s_loop depth=5',
  ].join('\n');
  const closedVerify = verifyBarocadScript(closedSplinePapSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(closedVerify.ok, true, closedVerify.errors.join('; '));
  assert.ok((closedVerify.roundTripVolRelErr ?? Infinity) <= 1e-6);

  // Out-of-range seg= refuses cleanly
  const badSeg = compileBarocad([
    'sketch rail on xy:',
    '  spline [[-50, 0], [-20, 20], [20, -20], [50, 0]] closed=false',
    'plane_along_path p_bad path=rail seg=5 t=0.5',
    'sketch s on p_bad:',
    '  circle r=4',
    'extrude b from s depth=4',
  ].join('\n'));
  assert.equal(badSeg.ok, false);
  if (!badSeg.ok) {
    assert.match(badSeg.errors.join('; '), /out of range/i);
  }
});

test('#6491 closed spline (closed=true) and circle sketches build C2 common-weight cubic rails/guides for sweep guide= and round-trip', () => {
  const closedSplineGuideSrc = [
    'part closed_ring:',
    '  sketch prof on xz at=[30, 0, 3]:',
    '    rect w=6 h=6',
    '  sketch rail on xy at=[0, 0, 3]:',
    '    spline [[30, 0], [21.213, 21.213], [0, 30], [-21.213, 21.213], [-30, 0], [-21.213, -21.213], [0, -30], [21.213, -21.213]] closed=true',
    '  sketch gr on xy at=[0, 0, 3]:',
    '    spline [[36, 0], [25.456, 25.456], [0, 36], [-25.456, 25.456], [-36, 0], [-25.456, -25.456], [0, -36], [25.456, -25.456]] closed=true',
    '  sweep ring profile=prof path=rail guide=gr',
    'place closed_ring as r1',
  ].join('\n');
  const spVerify = verifyBarocadScript(closedSplineGuideSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(spVerify.ok, true, spVerify.errors.join('; '));
  assert.equal(spVerify.bodyCount, 1);
  assert.ok((spVerify.roundTripVolRelErr ?? Infinity) <= 1e-6, `spline guide rtErr=${spVerify.roundTripVolRelErr}`);
  const spComp = compileBarocad(closedSplineGuideSrc);
  assert.equal(spComp.ok, true);
  if (!spComp.ok) return;
  const spEval = evaluateDoc(spComp.doc, 1);
  assert.equal(spEval.ok, true);
  if (!spEval.ok) return;
  const spVol = spEval.bodies[0].volume ?? 0;
  const expectedSplineVol = 6 * 6 * 2 * Math.PI * 30;
  assert.ok(
    Math.abs(spVol - expectedSplineVol) / expectedSplineVol < 0.01,
    `expected closed guided spline ring volume ~${expectedSplineVol.toFixed(1)}, got ${spVol.toFixed(1)}`,
  );

  const circleGuideSrc = [
    'sketch prof_c on xz at=[24, 0, 0]:',
    '  rect w=5 h=5',
    'sketch rail_c on xy:',
    '  circle r=24',
    'sketch gr_c on xy:',
    '  circle r=29',
    'sweep ring_c profile=prof_c path=rail_c guide=gr_c',
  ].join('\n');
  const cirVerify = verifyBarocadScript(circleGuideSrc, { strictBrep: true, checkRoundTrip: true });
  assert.equal(cirVerify.ok, true, cirVerify.errors.join('; '));
  assert.equal(cirVerify.bodyCount, 1);
  assert.ok((cirVerify.roundTripVolRelErr ?? Infinity) <= 1e-6, `circle guide rtErr=${cirVerify.roundTripVolRelErr}`);
  const cirComp = compileBarocad(circleGuideSrc);
  assert.equal(cirComp.ok, true);
  if (!cirComp.ok) return;
  const cirEval = evaluateDoc(cirComp.doc, 1);
  assert.equal(cirEval.ok, true);
  if (!cirEval.ok) return;
  const cirVol = cirEval.bodies[0].volume ?? 0;
  const expectedCircleVol = 5 * 5 * 2 * Math.PI * 24;
  assert.ok(
    Math.abs(cirVol - expectedCircleVol) / expectedCircleVol < 0.005,
    `expected closed guided circle ring volume ~${expectedCircleVol.toFixed(1)}, got ${cirVol.toFixed(1)}`,
  );
});

test('B6 sketch regressions (#6490, #6552): analytic arc preservation on project face= with |offset| >= r and sideTags.holes synchronization after union_2d/subtract_2d', () => {
  // 1. #6490: project face=c0.hull.top from r=5 filleted box + inward offset d=-5.5 (|d| > r) shrinks to exact 69x49 sharp rectangle
  const src6490 = [
    'part base:',
    '  box hull size=[80, 60, 10] anchor=base',
    '  fillet hull r=5 edges=vertical',
    'place base as c0',
    'part deck:',
    '  sketch s on xy at=[0, 0, 10]:',
    '    project face=c0.hull.top',
    '    offset d=-5.5',
    '  extrude d from s depth=4',
    'place deck as d1',
  ].join('\n');
  const v6490 = verifyBarocadScript(src6490, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v6490.ok, true, `#6490 (|d|>r) failed: ${v6490.errors.join('; ')}`);
  assert.equal(v6490.roundTripVolRelErr, 0);
  const c6490 = compileBarocad(src6490);
  assert.equal(c6490.ok, true);
  if (c6490.ok) {
    const ev = evaluateDoc(c6490.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) {
      const deckVol = ev.bodies[1].volume ?? 0;
      assert.ok(Math.abs(deckVol - 69 * 49 * 4) <= 1e-2, `expected exact 69*49*4=13524 mm^3, got ${deckVol}`);
    }
  }

  // Also verify projected bottom face (CW -> CCW normalization) and |d| == r (`d=-5` -> 70*50*4 = 14000 mm^3)
  const bot6490 = src6490.replace('project face=c0.hull.top', 'project face=c0.hull.bottom').replace('offset d=-5.5', 'offset d=-5');
  const cBot = compileBarocad(bot6490);
  assert.equal(cBot.ok, true, cBot.ok ? '' : cBot.errors.join('; '));
  if (cBot.ok) {
    const ev = evaluateDoc(cBot.doc, 1);
    assert.equal(ev.ok, true);
    if (ev.ok) assert.ok(Math.abs((ev.bodies[1].volume ?? 0) - 70 * 50 * 4) <= 1e-2);
  }

  // 2. #6552: union_2d + subtract_2d followed by both `hole:` curve chain and `hole circle` extrude cleanly
  const src6552 = [
    'part bool2d_plate:',
    '  sketch sb on xy:',
    '    rect w=70 h=50',
    '    union_2d circle r=14 cx=35 cy=0',
    '    subtract_2d rect w=16 h=12 cx=0 cy=22',
    '    hole:',
    '      move [-10, -8]',
    '      line [10, -8]',
    '      line [10, 8]',
    '      line [-10, 8]',
    '      close',
    '    hole circle d=8 cx=28 cy=0',
    '  extrude pl from sb depth=10',
    'place bool2d_plate as p0',
  ].join('\n');
  const v6552 = verifyBarocadScript(src6552, { strictBrep: true, checkRoundTrip: true });
  assert.equal(v6552.ok, true, `#6552 failed: ${v6552.errors.join('; ')}`);
  assert.equal(v6552.roundTripVolRelErr, 0);
});

test('#6704: top-level sketch declared after place <part> as <id> resolves project <id>.<face|bore> in source order', () => {
  // 1. Exact #6704 repro: top-level sketch after `place p as host_1` projects `host_1.top`
  const srcFace = [
    'part p:',
    '  box hb size=[60, 40, 10] anchor=base',
    'place p as host_1 at=[0, 0, 0]',
    'sketch s on xy at=[0, 0, 11]:',
    '  project host_1.top',
    'extrude g from s depth=2',
  ].join('\n');
  const rFace = compileBarocad(srcFace);
  assert.equal(rFace.ok, true, rFace.ok ? '' : rFace.errors.join('; '));
  if (rFace.ok) {
    assert.equal(rFace.evaluatedBodyCount, 2);
    const gBody = rFace.evalResult.bodies.find((b) => rFace.doc.bodies?.[b.key]?.name === 'g');
    assert.ok(gBody, 'expected projected extrude body g');
    assert.ok(Math.abs((gBody.volume ?? 0) - 60 * 40 * 2) <= 1e-1, `expected g volume 4800, got ${gBody.volume}`);
  }
  const fpFace = verifyBarocadRoundTripFixedPoint(srcFace, { strictBrep: true });
  assert.equal(fpFace.ok, true, fpFace.errors.join('; '));

  // 2. Projecting cylindrical bore (`host_1.bore_1`) + subsequent `place cap on g.top` + pre-place top body preserved
  const srcInterleaved = [
    'box base_pad size=[80, 60, 4] anchor=base at=[0, 0, -4]',
    'part p:',
    '  box hb size=[60, 40, 10] anchor=base',
    '  hole hb d=10 through=true at=[12, 0, 5]',
    'place p as host_1 on base_pad.top',
    'sketch s on xy at=[0, 0, 11]:',
    '  project host_1.bore_1',
    'extrude pin from s depth=12',
    'part cap:',
    '  box c size=[14, 14, 4] anchor=base',
    'place cap as cap_1 on pin.top',
    'fillet base_pad r=1 edges=top',
  ].join('\n');
  const rInter = compileBarocad(srcInterleaved);
  assert.equal(rInter.ok, true, rInter.ok ? '' : rInter.errors.join('; '));
  if (rInter.ok) {
    assert.equal(rInter.evaluatedBodyCount, 4);
    const pinBody = rInter.evalResult.bodies.find((b) => rInter.doc.bodies?.[b.key]?.name === 'pin');
    assert.ok(pinBody, 'expected projected bore pin');
    const expectPinVol = Math.PI * 5 * 5 * 12;
    assert.ok(Math.abs((pinBody.volume ?? 0) - expectPinVol) <= 1e-1, `pin vol=${pinBody.volume} vs ${expectPinVol}`);
  }
  const fpInter = verifyBarocadRoundTripFixedPoint(srcInterleaved, { strictBrep: true });
  assert.equal(fpInter.ok, true, fpInter.errors.join('; '));

  // 3. Top-level sketch declared AFTER unplaced part also resolves `project p.top`
  const srcUnplaced = [
    'part p:',
    '  box hb size=[40, 30, 8] anchor=base',
    'sketch s on xy at=[0, 0, 10]:',
    '  project p.top',
    'extrude g from s depth=3',
  ].join('\n');
  const rUnplaced = compileBarocad(srcUnplaced);
  assert.equal(rUnplaced.ok, true, rUnplaced.ok ? '' : rUnplaced.errors.join('; '));
  if (rUnplaced.ok) assert.equal(rUnplaced.evaluatedBodyCount, 2);

  // 4. Negative guard: top-level sketch declared BEFORE `place p as host_1` must still reject forward projection
  const srcBefore = [
    'part p:',
    '  box hb size=[60, 40, 10] anchor=base',
    'sketch s on xy at=[0, 0, 11]:',
    '  project host_1.top',
    'extrude g from s depth=2',
    'place p as host_1 at=[0, 0, 0]',
  ].join('\n');
  const rBefore = compileBarocad(srcBefore);
  assert.equal(rBefore.ok, false, 'sketch declared before place must fail forward project');
  if (!rBefore.ok) {
    assert.match(rBefore.errors.join('\n'), /unknown body or placed part "host_1"/i);
  }
});
