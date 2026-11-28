// Pure assertion helpers copied from the pinned owning tests. No test registration or evaluator call at import.
import assert from 'node:assert/strict';
import {outputOf,massPropertiesOf,checkBrep,brepMassProperties,faceGeometry,curveDomain,evaluateCurve,surfaceDomain} from '@barocss/cad';
// One actual owning source module identity; wrapper must bundle against the pinned current CAD source.
import {evaluateSurfaceD1} from '../../barocss-cad/src/core/derivatives.js';
const ribClose=(actual,expected)=>assert.ok(Math.abs(actual-expected)<=1e-9*Math.max(1,Math.abs(expected)),`${actual} != ${expected}`);
const reliefClose=(a,b)=>assert.ok(Math.abs(a-b)<=1e-8,`${a} != ${b}`);
const near = (a, b, tolerance = 1e-7) => assert.ok(Number.isFinite(a) && Math.abs(a - b) <= tolerance, `${a} vs ${b}, tolerance ${tolerance}`);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const normal = (face, d) => { const n = cross(d.du, d.dv), l = Math.hypot(...n), sign = face.sense === 'forward' ? 1 : -1; return n.map(v => sign * v / l); };
const slope = Math.tan(118 * Math.PI / 360);
export function verifyRibAuthority(snapshot, volume = 12200, top = 15) {
  assert.equal(snapshot.outputs.length, 1);
  const out = outputOf(snapshot, 'rib');
  assert.equal(out.bodyCount, 1); assert.equal(out.brep.bodies[0].kind, 'solid');
  const report = checkBrep(out.brep); assert.equal(report.valid, true, report.issues.join('\n')); assert.equal(report.issues.length, 0);
  const mass = massPropertiesOf(out, 1); ribClose(mass.volume, volume); ribClose(mass.mass, volume / 1000);
  for (const [kind, expected] of [['min', [0, 0, 0]], ['max', [40, 30, top]]]) {
    for (let k = 0; k < 3; k++) ribClose(Math[kind](...out.brep.vertices.map(v => v.point[k])), expected[k]);
  }
  return out;
}
export function verifyProfileReliefAuthority(snapshot, mode = 'emboss', depth = 3) {
  assert.equal(snapshot.outputs.length, 1);
  const out = outputOf(snapshot, 'relief'), report = checkBrep(out.brep, { strict: true });
  assert.equal(out.bodyCount, 1); assert.equal(out.brep.bodies[0].kind, 'solid');
  for (const shell of out.brep.shells) assert.equal(shell.closed, true);
  assert.equal(report.valid, true, report.issues.join('\n')); assert.equal(report.issues.length, 0);
  // Independent rectangular areas: base (1200-32)*10; ring 200-72; stroke 20.
  const expected = mode === 'emboss' ? 11680 + 148 * depth : 11680 - 148 * depth;
  reliefClose(massPropertiesOf(out, 1).volume, expected); reliefClose(massPropertiesOf(out, 1).mass, expected / 1000);
  const max = [40, 30, mode === 'emboss' ? 10 + depth : 10];
  for (let k = 0; k < 3; k++) {
    reliefClose(Math.min(...out.brep.vertices.map(v => v.point[k])), 0);
    reliefClose(Math.max(...out.brep.vertices.map(v => v.point[k])), max[k]);
  }
  const z = mode === 'emboss' ? 10 + depth : 10 - depth;
  for (const point of [[10, 10, z], [30, 20, z], [14, 12, z], [26, 18, z], [32, 10, z], [34, 20, z]])
    assert.ok(out.brep.vertices.some(v => v.point.every((x, k) => x === point[k])), `missing profile corner ${point}`);
  const names = new Set(out.brep.faces.map(f => f.name));
  for (const name of ['base.bottom', 'base.side0', 'base.side1', 'base.side2', 'base.side3']) assert.ok(names.has(name), name);
  assert.ok([...names].some(name => name?.startsWith('relief.component0.')));
  assert.ok([...names].some(name => name?.startsWith('relief.component1.')));
  return out;
}

function rim(brep, loop, z, radius) {
  assert.equal(loop.coedges.length, 2);
  const points = [];
  for (const id of loop.coedges) {
    const use = brep.coedges.find(use => use.id === id), edge = brep.edges.find(edge => edge.id === use.edge), [lo, hi] = curveDomain(edge.curve);
    const twin = brep.coedges.find(other => other.id === use.twin);
    assert.equal(twin.twin, use.id); assert.notEqual(twin.sense, use.sense);
    for (const f of [0, .25, .5, .75, 1]) {
      const p = evaluateCurve(edge.curve, lo + f * (hi - lo)); points.push(p);
      near(p[2], z); near(Math.hypot(p[0] - 10, p[1] - 9), radius);
    }
  }
  for (const [axis, c] of [[0, 10], [1, 9]]) {
    near(Math.min(...points.map(p => p[axis])), c - radius); near(Math.max(...points.map(p => p[axis])), c + radius);
  }
}

export function verifyBlindDrillAuthority(snapshot) {
  assert.equal(snapshot.outputs.length, 1);
  const output = snapshot.outputs[0], brep = output.brep, check = checkBrep(brep, { strict: true });
  assert.equal(output.id, 'drill'); assert.equal(output.bodyCount, 1); assert.equal(output.representation, 'curved');
  assert.ok(check.valid, check.issues.join('\n'));
  assert.equal(check.topology.length, 1); assert.equal(check.topology[0].shells, 1); assert.equal(check.topology[0].genus, 0);
  const { thickness: T, radius: r, depth: d } = snapshot.document.parameters, h = r / slope;
  const removed = Math.PI * r ** 2 * (d + h / 3), full = 32 * 24 * T, volume = full - removed;
  const depthCentroid = (d ** 2 / 2 + d * h / 3 + h ** 2 / 12) / (d + h / 3);
  const removedCenter = [10, 9, T - depthCentroid], stockCenter = [16, 12, T / 2];
  const centroid = stockCenter.map((x, i) => (full * x - removed * removedCenter[i]) / volume);
  for (const mass of [massPropertiesOf(output), brepMassProperties(brep, 1)]) {
    near(mass.volume, volume); mass.centroid.forEach((x, i) => near(x, centroid[i]));
  }
  const bottom = brep.faces.filter(face => face.name === 'stock.bottom'); assert.equal(bottom.length, 1);
  const bottomGeometry = faceGeometry(bottom[0]); assert.equal(bottomGeometry.kind, 'plane'); near(bottomGeometry.n[2], -1); near(bottomGeometry.o[2], 0);
  assert.equal(bottom[0].loops.length, 1);
  const bottomLoop = brep.loops.find(loop => loop.id === bottom[0].loops[0]); assert.equal(bottomLoop.coedges.length, 4);
  const bottomPoints = bottomLoop.coedges.flatMap(id => { const use = brep.coedges.find(use => use.id === id), edge = brep.edges.find(edge => edge.id === use.edge);
    assert.equal(edge.curve.degree, 1); assert.equal(edge.curve.controlPoints.length, 2); return edge.curve.controlPoints;
  }).map(p => p.map(x => Math.abs(x) < 1e-12 ? 0 : x));
  const corners = [...new Map(bottomPoints.map(p => [JSON.stringify(p), p])).values()];
  assert.deepEqual(corners.sort(), [[0, 0, 0], [0, 24, 0], [32, 0, 0], [32, 24, 0]].sort());
  const top = brep.faces.filter(face => face.name === 'stock.top'); assert.equal(top.length, 1); assert.equal(top[0].loops.length, 2);
  const entry = top[0].loops.map(id => brep.loops.find(loop => loop.id === id)).find(loop => loop.kind === 'inner');
  assert.ok(entry); rim(brep, entry, T, r);
  const horizontal = brep.faces.filter(face => { const g = faceGeometry(face); return g.kind === 'plane' && Math.abs(g.n[2]) === 1; });
  assert.deepEqual(horizontal.map(face => face.name).sort(), ['stock.bottom', 'stock.top']);
  const walls = brep.faces.filter(face => face.name?.startsWith('drill.wall'));
  const points = brep.faces.filter(face => face.name?.startsWith('drill.point'));
  assert.equal(walls.length, 2); assert.equal(points.length, 2);
  for (const face of walls) {
    const g = faceGeometry(face); assert.equal(g.kind, 'cylinder'); near(g.r, r); near(g.c[0], 10); near(g.c[1], 9); assert.equal(g.out, -1);
  }
  for (const face of points) {
    assert.equal(faceGeometry(face).kind, 'other'); // A rational cone with a collapsed apex, not a new geometry enum.
    const { u, v } = surfaceDomain(face.surface);
    for (const a of [.19, .43, .79]) for (const b of [.23, .67]) {
      const d1 = evaluateSurfaceD1(face.surface, u[0] + a * (u[1] - u[0]), v[0] + b * (v[1] - v[0]));
      const x = d1.point[0] - 10, y = d1.point[1] - 9, rho = Math.hypot(x, y), apex = T - d - h;
      assert.ok(d1.point[2] > apex && d1.point[2] < T - d); near(rho, slope * (d1.point[2] - apex));
      const expected = [-x / rho, -y / rho, slope].map(x => x / Math.hypot(1, slope));
      normal(face, d1).forEach((x, i) => near(x, expected[i]));
    }
  }
  const apex = brep.vertices.filter(vertex => Math.hypot(vertex.point[0] - 10, vertex.point[1] - 9, vertex.point[2] - (T - d - h)) < 1e-7);
  assert.equal(apex.length, 1); assert.ok(brep.loops.every(loop => loop.coedges.length > 0));
  const faceOfLoop = new Map(brep.faces.flatMap(face => face.loops.map(loop => [loop, face])));
  const joints = brep.edges.filter(edge => {
    const faces = brep.coedges.filter(use => use.edge === edge.id).map(use => faceOfLoop.get(use.loop));
    return faces.some(face => face.name?.startsWith('drill.wall')) && faces.some(face => face.name?.startsWith('drill.point'));
  });
  assert.equal(joints.length, 2);
  for (const edge of joints) {
    const uses = brep.coedges.filter(use => use.edge === edge.id); assert.equal(uses.length, 2); assert.equal(uses[0].twin, uses[1].id);
    const [lo, hi] = curveDomain(edge.curve);
    for (const f of [0, .25, .5, .75, 1]) {
      const p = evaluateCurve(edge.curve, lo + f * (hi - lo)); near(p[2], T - d); near(Math.hypot(p[0] - 10, p[1] - 9), r);
    }
  }
  return output;
}
