import assert from 'node:assert/strict';
import test from 'node:test';
import {
  booleanAnalytic, brepMassProperties, checkBrep, curveDomain, evaluateCadPart, evaluateCurve,
  evaluateSurface, massPropertiesOf, measureBrepEdgeContinuity, outputOf,
} from '../dist/index.js';
import { booleanAnalyticTraced } from '../dist/brep/analytic-boolean.js';
import { bindRacetrackAccessBindings } from '../dist/brep/racetrack-access-bindings.js';
import { transformBrep } from '../dist/brep/brep-transform.js';

const near = (a, b, tolerance = 1e-8) => assert.ok(Number.isFinite(a) && Math.abs(a - b) <= tolerance, `${a} vs ${b}`);
const noPcurves = brep => ({ ...brep, coedges: brep.coedges.map(use => ({ ...use, pcurve: null })) });
const rectangle = (r, low, high) => [[-r, low], [r, low], [r, high], [-r, high]].map(start => ({ kind: 'line', start }));
function fixture({ opposite = false, wide = false, floor = 1.75, roof = 3.25, reverse = false } = {}) {
  const a = 18, r = 10, q = Math.SQRT1_2;
  const points = [[-a,-r,0],[0,-r,0],[a,-r,0],[a+r,-r,0],[a+r,0,0],[a+r,r,0],[a,r,0],
    [0,r,0],[-a,r,0],[-a-r,r,0],[-a-r,0,0],[-a-r,-r,0],[-a,-r,0]];
  const y = opposite ? 10 : -10, half = wide ? 2 : 1;
  return { format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features: [
    { id: 'section', kind: 'sketch', profile: 'rectangle', min: [-3,-3], max: [3,3],
      holes: [rectangle(2,-2,-1), rectangle(1.25,-.5,2)],
      plane: { origin: [0,0,0], normal: [1,0,0], xAxis: [0,1,0] },
      sideTags: { outer: ['south','east','north','west'], holes: [['a0','a1','a2','a3'], ['b0','b1','b2','b3']] } },
    { id: 'rail', kind: 'sweep-curve', sketch: 'section', mode: 'exact', path: { degree: 2,
      controlPoints: reverse ? points.toReversed() : points, knots: [0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,6],
      weights: reverse ? [1,1,1,q,1,q,1,1,1,q,1,q,1].toReversed() : [1,1,1,q,1,q,1,1,1,q,1,q,1] } },
    { id: 'port-section', kind: 'sketch', profile: 'rectangle', min: [-half,y-.5], max: [half,y+.5] },
    { id: 'port-tool', kind: 'extrude', sketch: 'port-section', from: floor, height: roof-floor },
  ] };
}
const inputs = options => {
  const snapshot = evaluateCadPart(fixture(options));
  return [outputOf(snapshot, 'rail').brep, outputOf(snapshot, 'port-tool').brep];
};
function rawDifference(a, b) {
  // This option keeps the existing general Boolean and its source receipt, without the qualified rebind.
  return booleanAnalyticTraced(a, b, 'difference', { id: 'access', exactEdges: false });
}
function verifyBindings(brep) {
  const faces = new Map(brep.faces.flatMap(face => face.loops.map(loop => [loop, face]))), edges = new Map(brep.edges.map(edge => [edge.id, edge]));
  assert.ok(brep.coedges.every(use => use.pcurve));
  for (const use of brep.coedges) {
    const peer = brep.coedges.find(other => other.id === use.twin);
    assert.equal(peer.twin, use.id); assert.equal(peer.edge, use.edge); assert.notEqual(peer.sense, use.sense);
    const edge = edges.get(use.edge).curve, surface = faces.get(use.loop).surface;
    assert.deepEqual(curveDomain(use.pcurve), curveDomain(edge));
    const [a,b] = curveDomain(edge);
    for (let i = 0; i <= 16; i++) {
      const t = a+(b-a)*i/16, p = evaluateCurve(edge,t), uv = evaluateCurve(use.pcurve,t), q = evaluateSurface(surface,uv[0],uv[1]);
      near(Math.hypot(...p.map((x,k) => x-q[k])),0,1e-10);
    }
  }
  for (const edge of brep.edges) assert.equal(measureBrepEdgeContinuity(brep,edge.id).status,'measured');
  const report = checkBrep(brep,{strict:true}); assert.ok(report.valid,report.issues.join('\n'));
  near(report.maximumPcurveGap,0,1e-10);
}

test('a real editable paired racetrack access retains all native chart bindings and exact removed material', () => {
  for (const options of [{}, {wide:true}, {opposite:true}, {reverse:true}]) {
    const doc = fixture(options), snapshot = evaluateCadPart({ ...doc, features: [...doc.features,
      {id:'access',kind:'difference',target:'rail',tool:'port-tool'}] });
    const result = outputOf(snapshot,'access'), [a,b] = inputs(options), raw = rawDifference(a,b);
    const rebound = bindRacetrackAccessBindings(a,b,raw.brep,1e-6,raw);
    assert.ok(rebound); assert.deepEqual(result.brep,rebound);
    assert.deepEqual(noPcurves(rebound),noPcurves(raw.brep));
    raw.brep.coedges.forEach((use,i) => { if(use.pcurve) assert.equal(rebound.coedges[i],use); });
    verifyBindings(rebound);
    const report = checkBrep(rebound,{strict:true}); assert.equal(report.counts.shells,2);assert.equal(report.topology[0].genus,3);
    const removed = options.wide ? 4 : 2, volume = 25.75*(72+20*Math.PI)-removed;
    for(const props of [massPropertiesOf(result),brepMassProperties(rebound,1)]) near(props.volume,volume);
    const traced = booleanAnalyticTraced(a,b,'difference',{id:'access'});
    assert.ok(traced.complete);assert.deepEqual(traced.brep,rebound);assert.deepEqual(traced.faceSources,raw.faceSources);
    assert.deepEqual([a,b],inputs(options));
  }
});

test('a proper rigid roll and translation keep complete coefficients and the same access', () => {
  const [a,b] = inputs(), matrix = [.6,-.48,.64,.8,.36,-.48,0,.8,.6], offset = [13,-7,4];
  const placed = [a,b].map(body => transformBrep(body,{matrix,offset}));
  const raw = rawDifference(...placed), result = booleanAnalytic(...placed,'difference',{id:'access'});
  assert.ok(bindRacetrackAccessBindings(...placed,raw.brep,1e-6,raw));
  assert.deepEqual(noPcurves(result),noPcurves(raw.brep));verifyBindings(result);
  near(brepMassProperties(result,1).volume,25.75*(72+20*Math.PI)-2);
});

test('shallow pockets, contacts and a tool crossing both cavities do not receive access bindings', () => {
  for(const options of [{floor:2.25},{floor:2},{roof:3},{floor:-1.5}]) {
    const [a,b] = inputs(options), raw = rawDifference(a,b);
    assert.equal(bindRacetrackAccessBindings(a,b,raw.brep,1e-6,raw),undefined);
    assert.deepEqual(booleanAnalytic(a,b,'difference',{id:'access'}),raw.brep);
  }
});

test('incomplete owners, partial native charts, other operations and unrelated history stay unqualified', () => {
  const [a,b] = inputs(), raw = rawDifference(a,b), before = structuredClone(raw.brep);
  assert.equal(bindRacetrackAccessBindings(a,b,raw.brep,1e-6,{...raw,complete:false}),undefined);
  const incomplete = new Map(raw.faceSources);incomplete.delete(raw.brep.faces[0].id);
  assert.equal(bindRacetrackAccessBindings(a,b,raw.brep,1e-6,{...raw,faceSources:incomplete}),undefined);
  const wrong = structuredClone(a);wrong.coedges[0].pcurve.controlPoints[0][0] += .01;
  assert.equal(bindRacetrackAccessBindings(wrong,b,raw.brep,1e-6,raw),undefined);
  const malformed = structuredClone(a);malformed.faces[17].surface.weights[0][0] += .01;
  assert.equal(bindRacetrackAccessBindings(malformed,b,raw.brep,1e-6,raw),undefined);
  const unbound = noPcurves(a);
  assert.equal(bindRacetrackAccessBindings(unbound,b,raw.brep,1e-6,raw),undefined);
  assert.equal(bindRacetrackAccessBindings({...a,source:{...a.source,family:'offset-face'}},b,raw.brep,1e-6,raw),undefined);
  for(const op of ['intersection','union']) {
    const other = booleanAnalyticTraced(a,b,op,{id:'other'});
    assert.equal(bindRacetrackAccessBindings(a,b,other.brep,1e-6,other),undefined);
  }
  const broken = structuredClone(raw.brep);broken.coedges[0].twin = null;
  assert.equal(bindRacetrackAccessBindings(a,b,broken,1e-6,raw),undefined);
  assert.deepEqual(raw.brep,before);
});
