import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCadPart, checkBrep, massPropertiesOf, exportStep, importStep, CadPartError,
  evaluateCurve,
} from '../dist/index.js';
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
