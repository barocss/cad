import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkBrep, evaluateCadPart, evaluateCurve, evaluateSurface, loadCadPart, massPropertiesOf, measureBrepEdgeContinuity, saveCadPart, surfaceDomain,
} from '../dist/index.js';
import { evaluateCurveD1, evaluateSurfaceD1 } from '../dist/core/derivatives.js';

// Four C2 cubics from the cyclic control vertices [240,0,0], [0,120,120], [-60,0,-30], [0,-90,90].
const controlPoints = [[160,5,35], [160,40,40], [80,80,80], [30,80,75], [-20,80,70], [-40,40,20], [-40,5,15],
  [-40,-30,10], [-20,-60,50], [30,-60,55], [80,-60,60], [160,-30,30], [160,5,35]];
const rail = { degree: 3, knots: [0,0,0,0,1,1,1,2,2,2,3,3,3,4,4,4,4], controlPoints, weights: Array(13).fill(1) };
const authored = (path = rail, half = 1) => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [
  { id: 's', kind: 'sketch', profile: 'rectangle', min: [-half, -half], max: [half, half],
    plane: { origin: [160,5,35], normal: [0,35,5], xAxis: [1,0,0] } },
  { id: 'w', kind: 'sweep-curve', sketch: 's', mode: 'exact', path },
] });
const distance = (a, b) => Math.hypot(...a.map((x, i) => x - b[i]));

test('closed cubic Sweep corrects the frame by rail length and sews a smooth native ring', () => {
  const doc = authored(), snapshot = evaluateCadPart(doc), [output] = snapshot.outputs;
  const { brep, sweepFit } = output, check = checkBrep(brep, { strict: true });
  assert.ok(check.valid, check.issues.join(', '));
  assert.deepEqual(check.topology.map(({ genus, shells }) => [genus, shells]), [[1, 1]]);
  assert.equal(check.maximumVertexGap, 0);
  assert.equal(check.maximumEdgeSurfaceGap, 0);
  assert.equal(check.counts.faces, 4 * sweepFit.spanCount);
  assert.ok(sweepFit.sampledDeviationMM <= sweepFit.fitTargetMM);
  // Independent tangent-connection quadrature and RK4 transport on the original cubic coefficients.
  assert.ok(Math.abs(sweepFit.closure.railLengthMM - 571.0629078891185) < 2e-6);
  assert.ok(Math.abs(sweepFit.closure.correctionRadians - 0.09857029030693135) < 2e-9);
  assert.ok(Math.abs(massPropertiesOf(output, 1).volume - 4 * 571.0629078891185) < 1);
  const wall = brep.faces.filter(face => face.name.startsWith('w.side0#'));
  for (const [t, x] of [[1, [-0.03427056917767103, 0.9388175205607505, 0.34270569177707516]],
    [2, [-0.9243145580127621, 0.05397084358168113, -0.3777959050714472]],
    [3, [-0.015759530728306385, -0.9873780209796842, 0.15759530728250187]]]) {
    const surface = wall.find(face => surfaceDomain(face.surface).v[1] === t).surface;
    const a = evaluateSurface(surface, 0, t), b = evaluateSurface(surface, 1, t);
    assert.ok(distance(a.map((v, i) => (b[i] - v) / 2), x) < 2e-8);
  }
  for (let i = 0; i < wall.length; i++) {
    const a = wall[i].surface, b = wall[(i + 1) % wall.length].surface;
    for (const u of [0, 0.25, 0.5, 1]) {
      const left = evaluateSurfaceD1(a, u, surfaceDomain(a).v[1]), right = evaluateSurfaceD1(b, u, surfaceDomain(b).v[0]);
      assert.ok(distance(left.point, right.point) < 1e-12);
      assert.ok(distance(left.dv, right.dv) < 2e-11);
    }
  }
  const closure = brep.edges.filter(edge => edge.id.startsWith('w_segment' + sweepFit.spanCount + '_ende'));
  assert.equal(closure.length, 4);
  for (const edge of closure) {
    const continuity = measureBrepEdgeContinuity(brep, edge.id);
    assert.equal(continuity.status, 'measured');
    assert.ok(continuity.maximumAngleDegrees < 2e-6);
  }
  const reopened = loadCadPart(saveCadPart(snapshot)).outputs[0];
  assert.deepEqual(reopened.brep, brep);
  assert.deepEqual(reopened.sweepFit, sweepFit);
});

test('closed cubic Sweep refuses an unmatched seam tangent and an oversized square', () => {
  const broken = structuredClone(rail);
  broken.controlPoints.at(-2)[2] += 1;
  assert.throws(() => evaluateCadPart(authored(broken)), err => err.code === 'OPEN_SWEEP_RAIL' && /matching velocity and acceleration/.test(err.message));
  assert.throws(() => evaluateCadPart(authored(rail, 50)), err => err.code === 'OPEN_SWEEP_CLEARANCE');
});

const guideCurve = (xOffset, zOffset) => ({ ...rail,
  controlPoints: controlPoints.map(([x, y, z]) => [x + xOffset + y / 16, y, z + zOffset + x / 8]),
});
const guided = guide => {
  const doc = authored();
  return { ...doc, features: [doc.features[0], { ...doc.features[1], guide }] };
};

test('matched closed cubic guides orient the section and retain fitted references on replacement', () => {
  const path = { ...rail, kind: 'curve', id: 'rail' };
  const guides = [guideCurve(8, 20), guideCurve(-18, 30)];
  const outputs = guides.map(guide => {
    const snapshot = evaluateCadPart(guided(guide)), [output] = snapshot.outputs;
    const curve = { ...guide, kind: 'curve', id: 'guide' };
    const { brep, sweepFit } = output, check = checkBrep(brep, { strict: true });
    assert.ok(check.valid);
    assert.equal(check.topology[0].genus, 1);
    assert.equal(check.maximumEdgeSurfaceGap, 0);
    assert.ok(sweepFit.closure.guideMinimumTransverseMM > 6);
    const wall = brep.faces.filter(face => face.name.startsWith('w.side0#'));
    for (const t of [0, 0.25, 1, 1.75, 2, 2.25, 3, 4]) {
      const point = evaluateCurve(path, t);
      const derivative = t > 0 && t < 4 && Number.isInteger(t)
        ? controlPoints[t * 3 + 1].map((x, i) => 3 * (x - point[i])) : evaluateCurveD1(path, t).derivative;
      const toward = evaluateCurve(curve, t).map((x, i) => x - point[i]);
      const axial = toward.reduce((sum, x, i) => sum + x * derivative[i], 0) / Math.hypot(...derivative) ** 2;
      const transverse = toward.map((x, i) => x - axial * derivative[i]);
      const expected = transverse.map(x => x / Math.hypot(...transverse));
      const { surface } = t === 0 ? wall[0] : wall.find(face => surfaceDomain(face.surface).v[1] === t);
      const a = evaluateSurface(surface, 0, t), b = evaluateSurface(surface, 1, t);
      assert.ok(distance(a.map((v, i) => (b[i] - v) / 2), expected) < 1e-10);
    }
    const first = evaluateSurfaceD1(wall[0].surface, 0.5, 0), last = evaluateSurfaceD1(wall.at(-1).surface, 0.5, 4);
    assert.deepEqual(first.point, last.point);
    assert.ok(distance(first.dv, last.dv) < 2e-11);
    const reopened = loadCadPart(saveCadPart(snapshot));
    assert.deepEqual(reopened.document.features[1].guide, guide);
    assert.deepEqual(reopened.outputs[0].brep, brep);
    return brep;
  });
  assert.deepEqual(outputs[0].faces.map(f => [f.name, surfaceDomain(f.surface)]), outputs[1].faces.map(f => [f.name, surfaceDomain(f.surface)]));
  assert.deepEqual(outputs[0].edges.map(e => e.name), outputs[1].edges.map(e => e.name));
  assert.notDeepEqual(outputs[0].vertices, outputs[1].vertices);
});

test('guide refuses a tangent between stations and incompatible closed guide joins', () => {
  const { derivative } = evaluateCurveD1({ ...rail, kind: 'curve', id: 'rail' }, 0.413);
  const tangent = { ...rail, controlPoints: controlPoints.map(p => p.map((x, i) => x + derivative[i] / 16)) };
  assert.throws(() => evaluateCadPart(guided(tangent)), error => error.code === 'SWEEP_GUIDE' && /nonzero transverse/.test(error.message));
  const broken = guideCurve(8, 20);
  broken.controlPoints.at(-2)[2] += 1;
  assert.throws(() => evaluateCadPart(guided(broken)), error => error.code === 'SWEEP_GUIDE' && /matching velocity/.test(error.message));
});

function withSectionLaw(sectionLaw, doc = authored()) {
  return { ...doc, features: [doc.features[0], { ...doc.features[1], sectionLaw }] };
}

test('closed Sweep varies section twist and size independently with the same native seam and charts', () => {
  const guide = guideCurve(8, 20);
  const source = guided(guide);
  const railCurve = { ...rail, kind: 'curve', id: 'rail' };
  const guideNurbs = { ...guide, kind: 'curve', id: 'guide' };
  const laws = [{ twist: 0, scale: 1 }, { twist: 60, scale: 1 },
    { twist: 0, scale: 1.5 }, { twist: -60, scale: 1.5 }];
  const reference = [];
  for (const sectionLaw of laws) {
    const snapshot = evaluateCadPart(withSectionLaw(sectionLaw, source)), [output] = snapshot.outputs;
    const { brep, sweepFit } = output, check = checkBrep(brep, { strict: true });
    assert.ok(check.valid, check.issues.join(', '));
    assert.deepEqual(check.topology.map(({ genus, shells }) => [genus, shells]), [[1, 1]]);
    assert.equal(sweepFit.spanCount, 16);
    assert.ok(sweepFit.sampledDeviationMM <= sweepFit.fitTargetMM);
    const walls = brep.faces.filter(face => face.name.startsWith('w.side0#')).map(face => face.surface);
    const at = t => walls.find(surface => t >= surfaceDomain(surface).v[0] && t <= surfaceDomain(surface).v[1]);
    const expected = (u, t) => {
      const center = evaluateCurve(railCurve, t);
      const velocity = t > 0 && t < 4 && Number.isInteger(t)
        ? controlPoints[t * 3 + 1].map((x, i) => 3 * (x - center[i])) : evaluateCurveD1(railCurve, t).derivative;
      const tangent = velocity.map(x => x / Math.hypot(...velocity));
      const offset = evaluateCurve(guideNurbs, t).map((x, i) => x - center[i]);
      const dot = offset.reduce((sum, x, i) => sum + x * tangent[i], 0);
      const transverse = offset.map((x, i) => x - dot * tangent[i]);
      const x = transverse.map(v => v / Math.hypot(...transverse));
      const y = x.map((_, i) => tangent[(i + 1) % 3] * x[(i + 2) % 3] - tangent[(i + 2) % 3] * x[(i + 1) % 3]);
      const blend = Math.sin(Math.PI * t / 4) ** 2;
      const angle = sectionLaw.twist * blend * Math.PI / 180, size = 1 - blend + sectionLaw.scale * blend;
      const horizontal = 2 * u - 1;
      return center.map((p, i) => p + size * ((horizontal * Math.cos(angle) + Math.sin(angle)) * x[i]
        + (horizontal * Math.sin(angle) - Math.cos(angle)) * y[i]));
    };
    for (const t of [0, 0.37, 1.25, 2, 3.59, 4]) for (const u of [0, 0.3, 1]) {
      const bound = [0, 1.25, 2, 4].includes(t) ? 2e-11 : sweepFit.fitTargetMM;
      assert.ok(distance(evaluateSurface(at(t),u,t), expected(u,t)) < bound, `section at ${t}, ${u}`);
    }
    const h = 1e-5, t = 1.25, u = 0.3, after = expected(u,t + h);
    const derivative = expected(u,t - h).map((v, i) => (after[i] - v) / (2 * h));
    assert.ok(distance(evaluateSurfaceD1(at(t),u,t).dv, derivative) < 3e-7);
    const first = evaluateSurfaceD1(walls[0],0.5,0), last = evaluateSurfaceD1(walls.at(-1),0.5,4);
    assert.deepEqual(first.point, last.point);
    assert.ok(distance(first.dv,last.dv) < 2e-11);
    const names = brep.edges.map(edge => edge.name);
    if (reference.length) assert.deepEqual(names, reference);
    else reference.push(...names);
    const reopened = loadCadPart(saveCadPart(snapshot));
    assert.deepEqual(reopened.document.features[1].sectionLaw, sectionLaw);
    assert.deepEqual(reopened.outputs[0].brep, brep);
  }
});

test('closed Sweep offers the same section law with automatic transport and refuses invalid or oversized laws', () => {
  const first = evaluateCadPart(withSectionLaw({ twist: 30, scale: 1.15 })).outputs[0];
  const second = evaluateCadPart(withSectionLaw({ twist: -30, scale: 0.8 })).outputs[0];
  assert.ok(checkBrep(first.brep, { strict: true }).valid);
  assert.ok(checkBrep(second.brep, { strict: true }).valid);
  assert.deepEqual(first.brep.edges.map(edge => edge.name),second.brep.edges.map(edge => edge.name));
  assert.notDeepEqual(first.brep.vertices,second.brep.vertices);
  for (const law of [{ twist: 181, scale: 1 }, { twist: 0, scale: 0 }, { twist: 0, scale: -1 }])
    assert.throws(() => evaluateCadPart(withSectionLaw(law)), err => err.code === 'SWEEP_SECTION_LAW');
  assert.throws(() => evaluateCadPart(withSectionLaw({ twist: 0, scale: 50 })), err => err.code === 'OPEN_SWEEP_CLEARANCE');
});

const squareOpening = (angle = 0, half = 0.5, x = 0) => [[-half,-half], [half,-half], [half,half], [-half,half]].map(([a,b]) =>
  ({ kind: 'line', start: [x + a * Math.cos(angle) - b * Math.sin(angle), a * Math.sin(angle) + b * Math.cos(angle)] }));
function withOpening(holes, doc = authored()) {
  return { ...doc, features: [{ ...doc.features[0], holes }, doc.features[1]] };
}

test('a centered square opening uses the outer fitted chart and bounds an inward native shell', () => {
  const source = withSectionLaw({ twist:36, scale:1.25 }, guided(guideCurve(8,20)));
  const [filled] = evaluateCadPart(source).outputs;
  for (const angle of [0, Math.PI / 4]) {
    const segments = squareOpening(angle), doc = withOpening([segments], source);
    const snapshot = evaluateCadPart(doc), [hollow] = snapshot.outputs;
    const { brep } = hollow, check = checkBrep(brep, { strict: true }), { spanCount } = hollow.sweepFit;
    assert.ok(check.valid, check.issues.join(', '));
    assert.equal(check.counts.bodies, 1);
    assert.equal(check.counts.shells, 2);
    assert.equal(check.topology[0].genus, 2);
    assert.equal(check.counts.edges, 16 * spanCount);
    assert.equal(check.counts.faces, 8 * spanCount);
    assert.ok(check.maximumPcurveGap < 1e-10);
    assert.ok(brep.coedges.every(use => use.pcurve && use.twin));
    const [outside, inside] = brep.shells;
    const outer = brep.faces.filter(face => face.shell === outside.id), inner = brep.faces.filter(face => face.shell === inside.id);
    assert.deepEqual(outer,filled.brep.faces);
    assert.ok(inner.every(face => face.sense === 'reversed'));
    const outsideSize = massPropertiesOf(filled, 1).volume;
    const actual = massPropertiesOf(hollow, 1).volume;
    assert.ok(Math.abs(actual - outsideSize * 3 / 4) < 1e-8, JSON.stringify({ actual, outsideSize }));
    // Re-evaluate the four outer charts at the same parameter and interpolate their interiors independently.
    for (const t of [0,0.11,0.25,1.19,2,3.8,4]) {
      const at = (faces, side) => faces.find(({ surface, name }) =>
        name.includes(`.side${side}#`) && t >= surfaceDomain(surface).v[0] && t <= surfaceDomain(surface).v[1]).surface;
      const corners = Array.from({ length:4 }, (_, side) => evaluateSurface(at(outer,side),0,t));
      for (let side = 0; side < 4; side++) {
        const surface = at(inner,side), a = segments[side].start, b = segments[(side + 1) % 4].start;
        for (const f of [0,0.37,1]) {
          const u = ((1 - f) * a[0] + f * b[0] + 1) / 2, v = ((1 - f) * a[1] + f * b[1] + 1) / 2;
          const weights = [(1-u)*(1-v), u*(1-v), u*v, (1-u)*v];
          const expected = corners[0].map((_, k) => corners.reduce((sum, point, i) => sum + weights[i] * point[k], 0));
          const value = evaluateSurfaceD1(surface,f,t);
          assert.ok(distance(value.point,expected) < 2e-12);
          const toward = corners[0].map((_, i) => corners.reduce((n,p) => n + p[i]/4, 0) - value.point[i]);
          const normal = value.du.map((_, i) => value.du[(i + 2) % 3] * value.dv[(i + 1) % 3] - value.du[(i + 1) % 3] * value.dv[(i + 2) % 3]);
          assert.ok(normal.reduce((n,x,i) => n + x * toward[i],0) > 0);
        }
      }
    }
    const seam = brep.edges.filter(edge => edge.id.includes(`_segment${spanCount}_ende`));
    assert.equal(seam.length, 8);
    for (const edge of seam) {
      const continuity = measureBrepEdgeContinuity(brep, edge.id);
      assert.equal(continuity.status, 'measured');
      assert.ok(continuity.maximumAngleDegrees < 2e-6);
    }
    assert.deepEqual(loadCadPart(saveCadPart(snapshot)).outputs[0].brep, brep);
  }
});

test('closed Sweep rejects an off-center, oversized or extra opening and preserves authored inward-side tags', () => {
  const baseline = withOpening([squareOpening().reverse()]);
  baseline.features[0].sideTags = { outer:['S','E','N','W'], holes:[['D','C','B','A']] };
  const [output] = evaluateCadPart(baseline).outputs;
  assert.ok(checkBrep(output.brep,{strict:true}).valid);
  assert.deepEqual(output.brep.faces.filter(face => face.name.startsWith('w.hole0.') && face.name.endsWith('#1')).map(face => face.name),
    ['w.hole0.side[A]#1','w.hole0.side[B]#1','w.hole0.side[C]#1','w.hole0.side[D]#1']);
  for (const holes of [[squareOpening(0,0.5,0.01)], [squareOpening(Math.PI / 4,0.8)],
    [squareOpening(0,0.999999)], [squareOpening(),squareOpening(0,0.25)]]) {
    assert.throws(() => evaluateCadPart(withOpening(holes)), err => err.code === 'OPEN_SWEEP_PROFILE');
  }
});

function closedFrame(path = rail) {
  const doc = authored(path);
  return { ...doc, features: [doc.features[0], { ...doc.features[1], frameLaw: 'frenet' }] };
}

test('Frenet tracks the principal normal and keeps the one-sided torsion at native joins', () => {
  for (const planar of [false, true]) {
    const points = planar ? controlPoints.map(([x, y]) => [x, y, 0]) : controlPoints;
    const snapshot = evaluateCadPart(closedFrame({ ...rail, controlPoints: points })), [out] = snapshot.outputs;
    const { brep, sweepFit } = out;
    const check = checkBrep(brep, { strict: true });
    assert.ok(check.valid, check.issues.join(', '));
    assert.deepEqual(check.topology.map(x => [x.genus, x.shells]), [[1, 1]]);
    assert.equal(sweepFit.closure.correctionRadians, 0);
    assert.ok(sweepFit.closure.frenetMinimumCurvaturePerMM > 0);
    assert.equal(sweepFit.spanCount, 16);
    const expected = (span, t, x) => {
      const [a,b,c,d] = points.slice(3*span,3*span+4), q = 1-t;
      const v = a.map((p,i) => q*q*(b[i]-p)+2*q*t*(c[i]-b[i])+t*t*(d[i]-c[i]));
      const a2 = a.map((p,i) => q*(c[i]-2*b[i]+p)+t*(d[i]-2*c[i]+b[i]));
      const unit = p => p.map(x => x/Math.hypot(...p));
      const cross = (a,b) => a.map((_,i) => a[(i+1)%3]*b[(i+2)%3]-a[(i+2)%3]*b[(i+1)%3]);
      const bAxis = unit(cross(v,a2)), nAxis = cross(bAxis,unit(v));
      return a.map((p,i) => q**3*p+3*q*q*t*b[i]+3*q*t*t*c[i]+t**3*d[i]+x*nAxis[i]-bAxis[i]);
    };
    const walls = brep.faces.filter(f => f.name.startsWith('w.side0#')).map(f => f.surface);
    for (const [i, surface] of walls.entries()) {
      const [lo, hi] = surfaceDomain(surface).v, span = Math.floor(i/4);
      for (const s of [0,0.31,1]) {
        const t = lo + (hi-lo)*s;
        assert.ok(distance(evaluateSurface(surface,0.75,t),expected(span,t-span,0.5)) < (s % 1 ? 0.01 : 1e-11));
      }
      const next = walls[(i+1)%walls.length], u=0.75, start=surfaceDomain(next).v[0], left=evaluateSurfaceD1(surface,u,hi), right=evaluateSurfaceD1(next,u,start);
      assert.deepEqual(left.point,right.point);
      if ((i+1)%4===0) {
        const h=1e-5, peer=(span+1)%4;
        const p=expected(span,1,0.5), p1=expected(span,1-h,0.5), p2=expected(span,1-2*h,0.5);
        const q=expected(peer,0,0.5), q1=expected(peer,h,0.5), q2=expected(peer,2*h,0.5);
        const dl=p.map((x,k)=>(3*x-4*p1[k]+p2[k])/(2*h)), dr=q.map((x,k)=>(-3*x+4*q1[k]-q2[k])/(2*h));
        assert.ok(distance(left.dv,dl)<4e-6 && distance(right.dv,dr)<4e-6);
        assert.ok(planar ? distance(left.dv,right.dv)<1e-10 : distance(left.dv,right.dv)>0.01);
      }
    }
    assert.deepEqual(loadCadPart(saveCadPart(snapshot)).outputs[0].brep,brep);
  }
});

test('Frenet refuses curvature zero between stations and does not override a selected guide', async () => {
  const { prepareClosedSweepCurvatureFrame } = await import('../dist/brep/closed-rmf-frenet.js');
  const poles = [[0,-.07044499699999998,0],[1/3,.10012400299999999,0],[2/3,-.142306997,0],[1,.20226200299999997,0]];
  assert.throws(() => prepareClosedSweepCurvatureFrame([{ start:0,end:1,poles }], 'frenet', (_,message) => { throw new Error(message); }), /nonzero curvature/);
  const doc=closedFrame();
  doc.features[1].guide=guideCurve(8,20);
  assert.throws(() => evaluateCadPart(doc), err => err.code==='SWEEP_FRENET');
});

function fixedFrame(direction, path = rail) {
  const doc = authored(path);
  return { ...doc, features: [doc.features[0], { ...doc.features[1], frameLaw: { kind:'fixed', direction } }] };
}

test('fixed Sweep uses the projected world direction across the rail and keeps native section names', () => {
  const unit = p => p.map(x => x/Math.hypot(...p));
  let edgeNames;
  for (const direction of [[0,0,1],[-1,2,4]]) {
    const snapshot=evaluateCadPart(fixedFrame(direction)), [out]=snapshot.outputs;
    const {brep,sweepFit}=out, report=checkBrep(brep,{strict:true});
    assert.ok(report.valid,report.issues.join(', '));
    assert.deepEqual(report.topology.map(x=>[x.genus,x.shells]),[[1,1]]);
    assert.ok(sweepFit.closure.fixedMinimumTransverse>0);
    assert.equal(sweepFit.closure.correctionRadians,0);
    const walls=brep.faces.filter(f=>f.name.startsWith('w.side0#')).map(f=>f.surface);
    const expected=(i,t,u)=>{
      const [a,b,c,d]=controlPoints.slice(3*i,3*i+4),q=1-t;
      const tangent=unit(a.map((p,k)=>q*q*(b[k]-p)+2*q*t*(c[k]-b[k])+t*t*(d[k]-c[k])));
      const along=tangent.reduce((s,x,k)=>s+x*direction[k],0);
      const xAxis=unit(direction.map((x,k)=>x-along*tangent[k]));
      const yAxis=xAxis.map((_,k)=>tangent[(k+1)%3]*xAxis[(k+2)%3]-tangent[(k+2)%3]*xAxis[(k+1)%3]);
      return a.map((p,k)=>q**3*p+3*q*q*t*b[k]+3*q*t*t*c[k]+t**3*d[k]+(2*u-1)*xAxis[k]-yAxis[k]);
    };
    for(const [i,surface] of walls.entries()){
      const [lo,hi]=surfaceDomain(surface).v,k=Math.floor(i/4);
      for(const t of [lo,(lo+hi)/2,hi]){
        assert.ok(distance(evaluateSurface(surface,0.75,t),expected(k,t-k,0.75))<(t===(lo+hi)/2?0.01:1e-11));
      }
      const next=walls[(i+1)%walls.length],from=surfaceDomain(next).v[0];
      const left=evaluateSurfaceD1(surface,0.75,hi),right=evaluateSurfaceD1(next,0.75,from);
      assert.deepEqual(left.point,right.point);
      assert.ok(distance(left.dv,right.dv)<4e-11);
    }
    const h=1e-5,t=0.25,u=0.75,after=expected(0,t+h,u);
    const derivative=expected(0,t-h,u).map((x,k)=>(after[k]-x)/(2*h));
    assert.ok(distance(evaluateSurfaceD1(walls[0],u,t).dv,derivative)<4e-7);
    const names=brep.edges.map(e=>e.name);
    if(edgeNames)assert.deepEqual(names,edgeNames);
    edgeNames=names;
    const reopened=loadCadPart(saveCadPart(snapshot));
    assert.deepEqual(reopened.document.features[1].frameLaw,{kind:'fixed',direction});
    assert.deepEqual(reopened.outputs[0].brep,brep);
  }
});

test('fixed Sweep refuses a between-station tangent of either sign and rejects invalid directions', () => {
  const t=0.413;
  const tangent=[-480*t+330*t*t,105+30*t-135*t*t,15+210*t-240*t*t];
  assert.notEqual(t*64,Math.round(t*64));
  for(const direction of [tangent,tangent.map(v=>-2*v),[0,105,15],[0,0,0],['1',0,1]]){
    assert.throws(()=>evaluateCadPart(fixedFrame(direction)),error=>error.code==='SWEEP_FIXED_FRAME');
  }
  const guidedFixed=fixedFrame([0,0,1]);
  guidedFixed.features[1].guide=guideCurve(8,20);
  assert.throws(()=>evaluateCadPart(guidedFixed),error=>error.code==='SWEEP_FIXED_FRAME');
});

test('binormal owns the original tagged sides with X along B and Y along negative N', () => {
  for (const [planar, factor, origin] of [[false,1,0],[true,2,7]]) {
    const points = planar ? controlPoints.map(([x,y])=>[x,y,0]) : controlPoints;
    const doc = closedFrame({ ...rail, knots:rail.knots.map(t=>origin+factor*t), controlPoints:points });
    doc.features[0].sideTags = { outer:['S','E','N','W'] };
    const [frenet] = evaluateCadPart(doc).outputs;
    doc.features[1].frameLaw = 'binormal';
    const snapshot = evaluateCadPart(doc), [binormal] = snapshot.outputs, { brep, sweepFit } = binormal;
    const report = checkBrep(brep,{strict:true});
    assert.ok(report.valid,report.issues.join(', '));
    assert.deepEqual(report.topology.map(x=>[x.genus,x.shells]),[[1,1]]);
    assert.equal(sweepFit.closure.binormalMinimumCurvaturePerMM,frenet.sweepFit.closure.frenetMinimumCurvaturePerMM);
    assert.equal(sweepFit.closure.correctionRadians,0);
    assert.deepEqual(brep.edges.map(e=>e.name),frenet.brep.edges.map(e=>e.name));
    const tags = out => out.brep.faces.map(f=>[f.name,surfaceDomain(f.surface)]);
    assert.deepEqual(tags(binormal),tags(frenet));
    const unit = p => p.map(v=>v/Math.hypot(...p));
    const cross = (a,b) => a.map((_,i)=>a[(i+1)%3]*b[(i+2)%3]-a[(i+2)%3]*b[(i+1)%3]);
    const expected = (span,t,x,y) => {
      const [a,b,c,d]=points.slice(span*3,span*3+4), q=1-t;
      const v=a.map((p,i)=>q*q*(b[i]-p)+2*q*t*(c[i]-b[i])+t*t*(d[i]-c[i]));
      const a2=a.map((p,i)=>q*(c[i]-2*b[i]+p)+t*(d[i]-2*c[i]+b[i]));
      const bAxis=unit(cross(v,a2)), nAxis=cross(bAxis,unit(v));
      return a.map((p,i)=>q**3*p+3*q*q*t*b[i]+3*q*t*t*c[i]+t**3*d[i]+x*bAxis[i]-y*nAxis[i]);
    };
    const south=brep.faces.filter(f=>f.name.startsWith('w.side[S]#')).map(f=>f.surface);
    const east=brep.faces.filter(f=>f.name.startsWith('w.side[E]#')).map(f=>f.surface);
    for(const [i,surface] of south.entries()){
      const span=Math.floor(i/4), [lo,hi]=surfaceDomain(surface).v;
      for(const t of [lo,(lo+hi)/2,hi]){
        const u=(t-origin)/factor-span,tolerance=t===(lo+hi)/2?0.01:1e-11;
        assert.ok(distance(evaluateSurface(surface,0.75,t),expected(span,u,0.5,-1))<tolerance);
        assert.ok(distance(evaluateSurface(east[i],0.75,t),expected(span,u,1,0.5))<tolerance);
      }
      const next=south[(i+1)%south.length], from=surfaceDomain(next).v[0];
      const left=evaluateSurfaceD1(surface,0.75,hi),right=evaluateSurfaceD1(next,0.75,from);
      assert.deepEqual(left.point,right.point);
      if((i+1)%4===0){
        const h=1e-5,peer=(span+1)%4;
        const a=expected(span,1,0.5,-1),a1=expected(span,1-h,0.5,-1),a2=expected(span,1-2*h,0.5,-1);
        const b=expected(peer,0,0.5,-1),b1=expected(peer,h,0.5,-1),b2=expected(peer,2*h,0.5,-1);
        const dl=a.map((v,k)=>(3*v-4*a1[k]+a2[k])/(2*h*factor)),dr=b.map((v,k)=>(-3*v+4*b1[k]-b2[k])/(2*h*factor));
        assert.ok(distance(left.dv,dl)<4e-6 && distance(right.dv,dr)<4e-6);
        assert.ok(planar ? distance(left.dv,right.dv)<1e-10 : distance(left.dv,right.dv)>0.01);
      }
    }
    const originalWall=frenet.brep.faces.find(f=>f.name==='w.side[S]#1').surface;
    assert.ok(distance(evaluateSurface(south[0],0.75,origin),evaluateSurface(originalWall,0.75,origin))>1);
    const reopened=loadCadPart(saveCadPart(snapshot));
    assert.equal(reopened.document.features[1].frameLaw,'binormal');
    assert.deepEqual(reopened.outputs[0].brep,brep);
  }
});

test('binormal refuses a curvature zero between stations and a simultaneous guide', async () => {
  const { prepareClosedSweepCurvatureFrame } = await import('../dist/brep/closed-rmf-frenet.js');
  const poles = [[0,-.07044499699999998,0],[1/3,.10012400299999999,0],[2/3,-.142306997,0],[1,.20226200299999997,0]];
  assert.throws(() => prepareClosedSweepCurvatureFrame([{ start:0,end:1,poles }], 'binormal',
    (_, message) => { throw new Error(message); }), /SWEEP_BINORMAL.*nonzero curvature/);
  const doc = closedFrame();
  doc.features[1].frameLaw='binormal';
  doc.features[1].guide=guideCurve(8,20);
  assert.throws(() => evaluateCadPart(doc), err => err.code==='SWEEP_BINORMAL');
});
