import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCadPart, checkBrep, massPropertiesOf, brepMassProperties, exportStep, importStep, CadPartError,
  evaluateCurve, BrepError, tessellateBrep,
} from '../dist/index.js';
import { trySmoothSweepSolid } from '../dist/features/smooth-sweep-solid.js';
import { makeNonFiniteValues, makeCwPolygon2D, makeLShapePolygon2D } from './helpers/adversarial-fixtures.mjs';
import { interpolateCurvePlain } from '../dist/features/fit-plain.js';

const D = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });

function makeSpiralVolutePath() {
  const pts = [];
  for (let i = 0; i < 13; i++) {
    const f = i / 12;
    const ang = f * (Math.PI * 1.85);
    const R = 52 + 24 * f;
    const z = -12 + 28 * f;
    pts.push([R * Math.cos(ang), R * Math.sin(ang), z]);
  }
  const c = interpolateCurvePlain(pts, 3);
  return { degree: c.degree, knots: c.knots, controlPoints: c.points, weights: c.weights };
}

function curveArcLength(path, samples = 512) {
  const curve = { kind: 'curve', id: 'len', ...path };
  const t0 = path.knots[path.degree], t1 = path.knots[path.controlPoints.length];
  let prev = evaluateCurve(curve, t0), len = 0;
  for (let i = 1; i <= samples; i++) {
    const p = evaluateCurve(curve, t0 + (t1 - t0) * i / samples);
    len += Math.hypot(p[0] - prev[0], p[1] - prev[1], p[2] - prev[2]);
    prev = p;
  }
  return len;
}

test('#1068: 3D cubic NURBS spiral volute sweep emits compact smooth B-spline skin, compact STEP (< 500 KB), and shells cleanly', () => {
  const path = makeSpiralVolutePath();
  const radius = 18;
  const part = evaluateCadPart(D([
    { id: 'prof', kind: 'sketch', profile: 'circle', center: [0, 0], radius },
    { id: 'volute', kind: 'sweep-curve', sketch: 'prof', path },
  ]));
  const out = part.outputs[0];
  assert.equal(out.representation, 'curved');
  // Compact NURBS skin: 4 quadrant walls x <= 6 longitudinal chunks + 2 planar caps (vs 4,096+ planar facets previously).
  assert.ok(out.brep.faces.length <= 26, `expected <= 26 faces, got ${out.brep.faces.length}`);
  const strict = checkBrep(out.brep, { strict: true });
  assert.equal(strict.valid, true, strict.issues.join('\n'));
  assert.deepEqual(strict.issues, []);
  assert.equal(strict.topology[0].genus, 0);

  // Pappus volume agreement (cross-section area * path arc length).
  const expectedVol = Math.PI * radius * radius * curveArcLength(path);
  const actualVol = massPropertiesOf(out).volume;
  assert.ok(Math.abs(actualVol - expectedVol) / expectedVol < 0.01, `vol ${actualVol} vs ${expectedVol}`);

  // Compact STEP AP214 export (< 500 KB vs 7.96 MB faceted) and valid STEP roundtrip.
  const step = exportStep(out.brep);
  assert.ok(step.length < 500 * 1024, `STEP too large: ${(step.length / 1024).toFixed(1)} KB`);
  const rt = importStep(step);
  const rtReport = checkBrep(rt);
  assert.equal(rtReport.valid, true, rtReport.issues.join('\n'));
  assert.equal(rt.faces.length, out.brep.faces.length);

  // Shell the spiral duct with both planar end caps opened: must succeed without [SHELL_WALL_UNION].
  const thickness = 3.0;
  const shelled = evaluateCadPart(D([
    { id: 'prof', kind: 'sketch', profile: 'circle', center: [0, 0], radius },
    { id: 'volute', kind: 'sweep-curve', sketch: 'prof', path },
    { id: 'duct', kind: 'shell', target: 'volute', thickness, open: ['volute.start', 'volute.end'] },
  ]));
  const duct = shelled.outputs[0];
  const ductReport = checkBrep(duct.brep, { strict: true });
  assert.equal(ductReport.valid, true, ductReport.issues.join('\n'));
  assert.equal(ductReport.topology[0].genus, 1);

  const shellVol = massPropertiesOf(duct).volume;
  const expectedRatio = (radius * radius - (radius - thickness) ** 2) / (radius * radius);
  const actualRatio = shellVol / actualVol;
  assert.ok(Math.abs(actualRatio - expectedRatio) < 0.01, `shell volume ratio ${actualRatio} vs ${expectedRatio}`);
});

test('#1068: 3D curved annular tube (with circular hole) preserves genus 1, strict B-rep validity, and Pappus volume', () => {
  const c = interpolateCurvePlain([[0, 0, 0], [0, 0, 30], [20, 10, 60], [45, 25, 80]], 3);
  const path = { degree: c.degree, knots: c.knots, controlPoints: c.points, weights: c.weights };
  const part = evaluateCadPart(D([
    {
      id: 'ring', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 6,
      holes: [[{ kind: 'arc', start: [3.5, 0], center: [0, 0], direction: 'ccw' }]],
    },
    { id: 'pipe', kind: 'sweep-curve', sketch: 'ring', path },
  ]));
  const out = part.outputs[0];
  assert.equal(out.representation, 'curved');
  assert.ok(out.brep.faces.length <= 24, `expected compact holed sweep, got ${out.brep.faces.length} faces`);
  const strict = checkBrep(out.brep, { strict: true });
  assert.equal(strict.valid, true, strict.issues.join('\n'));
  assert.equal(strict.topology[0].genus, 1);
  const want = Math.PI * (6 * 6 - 3.5 * 3.5) * curveArcLength(path);
  const got = massPropertiesOf(out).volume;
  assert.ok(Math.abs(got - want) / want < 0.01, `pipe vol ${got} vs ${want}`);
});

test('#1068: line+arc rounded profile and straight path emit compact exact B-rep with sideTags', () => {
  const straight = { degree: 1, knots: [0, 0, 1, 1], controlPoints: [[0, 0, 0], [0, 0, 40]], weights: [1, 1] };
  const part = evaluateCadPart(D([
    {
      id: 'slot', kind: 'sketch', profile: 'loop',
      segments: [
        { kind: 'line', start: [-10, -5] },
        { kind: 'arc', start: [10, -5], center: [10, 0], direction: 'ccw' },
        { kind: 'line', start: [10, 5] },
        { kind: 'arc', start: [-10, 5], center: [-10, 0], direction: 'ccw' },
      ],
      sideTags: { outer: ['bot', 'r_arc', 'top', 'l_arc'] },
    },
    { id: 'bar', kind: 'sweep-curve', sketch: 'slot', path: straight },
  ]));
  const out = part.outputs[0];
  assert.equal(out.representation, 'curved');
  // 2 straight sides + 2x2 half-circle quadrants + 2 end caps = 8 faces.
  assert.equal(out.brep.faces.length, 8);
  const strict = checkBrep(out.brep, { strict: true });
  assert.equal(strict.valid, true, strict.issues.join('\n'));
  const names = new Set(out.brep.faces.map(f => f.name));
  assert.ok(names.has('bar.start') && names.has('bar.end'));
  assert.ok(names.has('bar.side[bot]') && names.has('bar.side[top]'));
  const area = 20 * 10 + Math.PI * 25;
  const vol = massPropertiesOf(out).volume;
  assert.ok(Math.abs(vol - area * 40) / (area * 40) < 1e-5, `slot vol ${vol} vs ${area * 40}`);
});

test('#1068: C0-kinked polyline path falls back cleanly to faceted sweepSolid without failing', () => {
  const kinked = {
    degree: 1,
    knots: [0, 0, 0.5, 1, 1],
    controlPoints: [[0, 0, 0], [0, 0, 30], [6, 0, 60]],
    weights: [1, 1, 1],
  };
  const part = evaluateCadPart(D([
    { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 3 },
    { id: 'w', kind: 'sweep-curve', sketch: 's', path: kinked },
  ]));
  const out = part.outputs[0];
  assert.equal(out.representation, 'planar');
  assert.equal(out.brep.source.family, 'mesh');
  assert.equal(checkBrep(out.brep).valid, true);
});

test('#5858: corrugated curved bellows sweep produces strict rational NURBS B-rep matching Pappus volume, signed cap normals, and STEP round-trip', () => {
  // 1. Exact 90-degree quarter-circle elbow path of radius R = 40 mm in XZ plane (arc length = 20*pi mm)
  const R = 40;
  const w = Math.SQRT1_2;
  const quarterArc = {
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [[0, 0, 0], [R, 0, 0], [R, 0, R]],
    weights: [1, w, 1],
  };
  const arcLen = (Math.PI / 2) * R;
  const rBase = 10, rTip = 10, ribs = 6, amplitude = 2.5, wall = 1.2;

  const hollowPart = evaluateCadPart(D([
    { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: rBase },
    {
      id: 'bel',
      kind: 'sweep-curve',
      sketch: 's',
      path: quarterArc,
      corrugation: { rBase, rTip, ribs, amplitude, wall, profile: 'sharp' },
    },
  ]));
  const hOut = hollowPart.outputs[0];
  const hStrict = checkBrep(hOut.brep, { strict: true });
  assert.equal(hStrict.valid, true, hStrict.issues.join('\n'));
  // Pillar 1: exact face count = (2 cuffs + 2*6 rib flanks) * 4 quarter-arcs * 2 walls + 2 annular caps = 114
  assert.equal(hOut.brep.faces.length, 114);
  const startFace = hOut.brep.faces.find(f => f.name === 'bel.start');
  const endFace = hOut.brep.faces.find(f => f.name === 'bel.end');
  assert.ok(startFace && endFace, 'missing start/end cap faces');
  assert.equal(startFace.loops.length, 2, 'hollow start cap must have 1 outer + 1 inner loop');
  assert.equal(endFace.loops.length, 2, 'hollow end cap must have 1 outer + 1 inner loop');
  // Pillar 5: signed outward cap normals (-T0 = [-1,0,0], +T1 = [0,0,1])
  assert.equal(startFace.analytic?.kind, 'plane');
  assert.equal(endFace.analytic?.kind, 'plane');
  const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  assert.ok(dot3(startFace.analytic.normal, [-1, 0, 0]) >= 1 - 1e-6);
  assert.ok(dot3(endFace.analytic.normal, [0, 0, 1]) >= 1 - 1e-6);

  // Pillar 5: Pappus closed-form analytical volume integral for symmetric annular bellows
  const cuff = Math.min(arcLen * 0.1, (arcLen / (ribs + 2)) * 0.6);
  const pleatLen = arcLen - 2 * cuff;
  const cuffArea = Math.PI * (rBase * rBase - (rBase - wall) * (rBase - wall));
  // Integral of ((r_c - (r_c - r_v)*u)^2 - (r_c - w - (r_c - r_v)*u)^2) du = w * (r_c + r_v - w)
  const avgPleatArea = Math.PI * wall * (rBase + (rBase - amplitude) - wall);
  const expectedPappusVol = 2 * cuff * cuffArea + pleatLen * avgPleatArea;
  const actualVol = massPropertiesOf(hOut).volume;
  const pappusErr = Math.abs(actualVol - expectedPappusVol) / expectedPappusVol;
  assert.ok(pappusErr < 5e-4, `hollow elbow Pappus volume err=${pappusErr} (${actualVol} vs ${expectedPappusVol})`);

  // STEP export/re-import round-trip parity
  const stepImp = importStep(exportStep(hOut.brep));
  assert.equal(checkBrep(stepImp, { strict: true }).valid, true);
  const stepVol = brepMassProperties(stepImp, 1).volume;
  assert.ok(Math.abs(stepVol - actualVol) / actualVol < 1e-12, `STEP relErr=${Math.abs(stepVol - actualVol) / actualVol}`);

  // 2. Pillar 2: 3D non-planar tilted spiral path + tapered round solid bellows + straight amplitude=0 exact cylinder
  const spiralPart = evaluateCadPart(D([
    { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 },
    {
      id: 'sb',
      kind: 'sweep-curve',
      sketch: 's',
      path: makeSpiralVolutePath(),
      corrugation: { rBase: 10, rTip: 6, ribs: 4, amplitude: 1.5, profile: 'round' },
    },
  ]));
  const sbOut = spiralPart.outputs[0];
  assert.equal(checkBrep(sbOut.brep, { strict: true }).valid, true);
  assert.ok(massPropertiesOf(sbOut).volume > 10_000);

  const straightZeroAmp = evaluateCadPart(D([
    { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 8 },
    {
      id: 'cyl',
      kind: 'sweep-curve',
      sketch: 's',
      path: { degree: 1, knots: [0, 0, 1, 1], controlPoints: [[10, -5, 2], [42, 19, 2]], weights: [1, 1] },
      corrugation: { rBase: 8, rTip: 8, ribs: 3, amplitude: 0, wall: 1.5, profile: 'sharp' },
    },
  ]));
  const cylOut = straightZeroAmp.outputs[0];
  assert.equal(checkBrep(cylOut.brep, { strict: true }).valid, true);
  const expectedCylVol = Math.PI * (64 - 6.5 * 6.5) * 40;
  assert.ok(Math.abs(massPropertiesOf(cylOut).volume - expectedCylVol) / expectedCylVol < 1e-10);

  // 3. Pillar 3: Non-finite values, axis-crossing wall, closed path, and tight fold-over refusals
  for (const bad of makeNonFiniteValues()) {
    assert.throws(
      () => evaluateCadPart(D([
        { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 },
        {
          id: 'bad',
          kind: 'sweep-curve',
          sketch: 's',
          path: quarterArc,
          corrugation: { rBase: bad, rTip: 10, ribs: 4, amplitude: 1 },
        },
      ])),
      CadPartError,
    );
  }
  // Tight bend R=5 mm < rBase=10 mm must be refused instead of folding over
  const tightArc = {
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [[0, 0, 0], [5, 0, 0], [5, 0, 5]],
    weights: [1, w, 1],
  };
  assert.throws(
    () => evaluateCadPart(D([
      { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 },
      {
        id: 'tight',
        kind: 'sweep-curve',
        sketch: 's',
        path: tightArc,
        corrugation: { rBase: 10, rTip: 10, ribs: 4, amplitude: 1.5 },
      },
    ])),
    /bends too tightly/i,
  );
  // Closed path must be refused
  const closedLoop = {
    degree: 1,
    knots: [0, 0, 0.25, 0.5, 0.75, 1, 1],
    controlPoints: [[0, 0, 0], [40, 0, 0], [40, 40, 0], [0, 40, 0], [0, 0, 0]],
    weights: [1, 1, 1, 1, 1],
  };
  assert.throws(
    () => evaluateCadPart(D([
      { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5 },
      {
        id: 'cl',
        kind: 'sweep-curve',
        sketch: 's',
        path: closedLoop,
        corrugation: { rBase: 5, rTip: 5, ribs: 3, amplitude: 1 },
      },
    ])),
    /open/i,
  );
});

test('#6212: placed sweep-curve preserves explicit 2D and 3D profile offsets across closed/open, exact-planar, reversed-tangent, holed, CW, and non-finite inputs', () => {
  const meshBox = (brep) => {
    const m = tessellateBrep(brep);
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < m.positions.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        if (m.positions[i + k] < min[k]) min[k] = m.positions[i + k];
        if (m.positions[i + k] > max[k]) max[k] = m.positions[i + k];
      }
    }
    return { min, max };
  };
  const w = Math.SQRT1_2;
  // Closed rational ellipse on YZ at X=0 (rx=38 along Y, ry=50 along Z), CCW (P0=[0,38,0], T0=[0,0,+1])
  const makeYzEllipse = (cw = false) => {
    const s = cw ? -1 : 1;
    return {
      degree: 2,
      knots: [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4],
      controlPoints: [
        [0, 38, 0], [0, 38, 50 * s], [0, 0, 50 * s], [0, -38, 50 * s], [0, -38, 0],
        [0, -38, -50 * s], [0, 0, -50 * s], [0, 38, -50 * s], [0, 38, 0],
      ],
      weights: [1, w, 1, w, 1, w, 1, w, 1],
    };
  };
  const trapezoidPts = [[-11, -11], [-11, 11], [-35, 9], [-35, -9]];

  // 1. Exact 2D offset on placed XY sketch at P0=[0,38,0] (both CCW and CW profile winding)
  const vols = [];
  for (const pts of [trapezoidPts, makeCwPolygon2D(trapezoidPts)]) {
    const out = evaluateCadPart(D([
      {
        id: 'prof', kind: 'sketch', profile: 'polygon', points: pts,
        plane: { origin: [0, 38, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
      },
      { id: 'pad', kind: 'sweep-curve', sketch: 'prof', path: makeYzEllipse(false) },
    ])).outputs[0];
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
    const bb = meshBox(out.brep);
    assert.ok(Math.abs(bb.min[0] - (-35)) < 1e-3 && Math.abs(bb.max[0] - (-11)) < 1e-3, `expected X in [-35,-11], got [${bb.min[0]},${bb.max[0]}]`);
    assert.ok(Math.abs(bb.min[1] - (-49)) < 0.05 && Math.abs(bb.max[1] - 49) < 0.05, `Y bounds: ${JSON.stringify(bb)}`);
    const mp = brepMassProperties(out.brep, 1);
    assert.ok(Math.abs(mp.centroid[0] - (-22.6)) < 1e-3, `centroid X=${mp.centroid[0]} expected -22.6`);
    vols.push(mp.volume);
  }
  assert.ok(Math.abs(vols[0] - vols[1]) / vols[0] < 1e-9, `CCW vs CW parity: ${vols[0]} vs ${vols[1]}`);

  // 2. Explicit 3D plane-origin offset (centered 2D polygon on plane at=[-23, 38, 0])
  const offset3dOut = evaluateCadPart(D([
    {
      id: 'prof3d', kind: 'sketch', profile: 'polygon',
      points: [[12, -11], [12, 11], [-12, 9], [-12, -9]],
      plane: { origin: [-23, 38, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    },
    { id: 'pad3d', kind: 'sweep-curve', sketch: 'prof3d', path: makeYzEllipse(false) },
  ])).outputs[0];
  assert.equal(checkBrep(offset3dOut.brep, { strict: true }).valid, true);
  const bb3d = meshBox(offset3dOut.brep);
  assert.ok(Math.abs(bb3d.min[0] - (-35)) < 1e-3 && Math.abs(bb3d.max[0] - (-11)) < 1e-3, `3D offset X=[${bb3d.min[0]},${bb3d.max[0]}]`);
  assert.ok(Math.abs(brepMassProperties(offset3dOut.brep, 1).volume - vols[0]) / vols[0] < 1e-6);

  // 3. Reversed tangent (T0 = [0, 0, -1], dot(skY, fy) < 0 -> flipY=true) must NOT mirror asymmetric Y offset
  const asymPts = [[-11, 2], [-11, 14], [-35, 12], [-35, 0]];
  const cwOut = evaluateCadPart(D([
    {
      id: 'prof', kind: 'sketch', profile: 'polygon', points: asymPts,
      plane: { origin: [0, 38, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    },
    { id: 'pad', kind: 'sweep-curve', sketch: 'prof', path: makeYzEllipse(true) },
  ])).outputs[0];
  assert.equal(checkBrep(cwOut.brep, { strict: true }).valid, true);
  const bbCw = meshBox(cwOut.brep);
  assert.ok(Math.abs(bbCw.min[0] - (-35)) < 1e-3 && Math.abs(bbCw.max[0] - (-11)) < 1e-3, `CW X=[${bbCw.min[0]},${bbCw.max[0]}]`);
  assert.ok(Math.abs(bbCw.max[1] - 52) < 0.05, `flipY non-mirroring: expected Y max ~52, got ${bbCw.max[1]}`);

  // 4. Exact analytic closed planar path (tryExactClosedPlanarSweep): XY circle R=30 + XZ offset profile Z in [5, 15] (flipY=true!)
  const xyCircle = {
    degree: 2,
    knots: [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4],
    controlPoints: [[30, 0, 0], [30, 30, 0], [0, 30, 0], [-30, 30, 0], [-30, 0, 0], [-30, -30, 0], [0, -30, 0], [30, -30, 0], [30, 0, 0]],
    weights: [1, w, 1, w, 1, w, 1, w, 1],
  };
  const exactPlanarOut = evaluateCadPart(D([
    {
      id: 'xz_prof', kind: 'sketch', profile: 'rectangle', min: [-3, 5], max: [3, 15],
      plane: { origin: [30, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    },
    { id: 'ring', kind: 'sweep-curve', sketch: 'xz_prof', path: xyCircle },
  ])).outputs[0];
  assert.equal(checkBrep(exactPlanarOut.brep, { strict: true }).valid, true);
  assert.equal(exactPlanarOut.brep.faces.filter(f => !f.analytic).length, 0, 'exact analytic closed sweep expected (0 NURBS faces)');
  const bbExact = meshBox(exactPlanarOut.brep);
  assert.ok(Math.abs(bbExact.min[2] - 5) < 1e-4 && Math.abs(bbExact.max[2] - 15) < 1e-4, `expected Z in [5,15], got [${bbExact.min[2]},${bbExact.max[2]}]`);
  const exactWantVol = 6 * 10 * 2 * Math.PI * 30;
  const exactGotVol = brepMassProperties(exactPlanarOut.brep, 1).volume;
  assert.ok(Math.abs(exactGotVol - exactWantVol) / exactWantVol < 1e-6, `vol ${exactGotVol} vs ${exactWantVol}`);

  // 5. Open path with offset non-convex L-shape + signed outward cap normals + tilted plane
  const lPts = makeLShapePolygon2D().map(([x, y]) => [x + 12, y - 3]);
  const openLine = { degree: 1, knots: [0, 0, 1, 1], controlPoints: [[0, 0, 0], [0, 0, 40]], weights: [1, 1] };
  const openOut = evaluateCadPart(D([
    {
      id: 'l_sk', kind: 'sketch', profile: 'polygon', points: lPts,
      plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] },
    },
    { id: 'beam', kind: 'sweep-curve', sketch: 'l_sk', path: openLine },
  ])).outputs[0];
  assert.equal(checkBrep(openOut.brep, { strict: true }).valid, true);
  const bbOpen = meshBox(openOut.brep);
  assert.ok(Math.abs(bbOpen.min[0] - 12) < 1e-4 && Math.abs(bbOpen.min[1] - (-3)) < 1e-4, `open L offset bounds: ${JSON.stringify(bbOpen)}`);
  const startCap = openOut.brep.faces.find(f => f.name === 'beam.start');
  const endCap = openOut.brep.faces.find(f => f.name === 'beam.end');
  assert.ok(startCap?.analytic?.kind === 'plane' && endCap?.analytic?.kind === 'plane');
  assert.ok(startCap.analytic.normal[2] <= -1 + 1e-6, `start cap normal ${startCap.analytic.normal}`);
  assert.ok(endCap.analytic.normal[2] >= 1 - 1e-6, `end cap normal ${endCap.analytic.normal}`);

  // 6. Non-finite profileOrigin guard refuses with coded BrepError('INPUT')
  const sqSegs = [
    { kind: 'line', start: [-2, -2] }, { kind: 'line', start: [2, -2] },
    { kind: 'line', start: [2, 2] }, { kind: 'line', start: [-2, 2] },
  ];
  const lineCurve = { kind: 'curve', id: 'l', ...openLine };
  for (const bad of makeNonFiniteValues().filter(v => !Number.isFinite(v))) {
    assert.throws(
      () => trySmoothSweepSolid({ outer: sqSegs, path: lineCurve, xAxis: [1, 0, 0], yAxis: [0, 1, 0], profileOrigin: [bad, 0, 0] }),
      err => err instanceof BrepError && err.code === 'INPUT',
    );
  }
});
