import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCadPart,
  outputOf,
  massPropertiesOf,
  checkBrep,
} from '../dist/index.js';
import { evaluateSurface } from '../dist/core/math.js';

const doc = (features) => ({
  format: 'barocss-cad-part',
  version: 1,
  units: 'mm',
  parameters: {},
  features,
});

const evalFeature = (features, id = 'f') => outputOf(evaluateCadPart(doc(features)), id);

const boxBase = [
  { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
  { id: 'b', kind: 'extrude', sketch: 's', height: 20 },
];

const regPoly = (n, r) =>
  Array.from({ length: n }, (_, i) => {
    const a = (2 * Math.PI * i) / n;
    return [r * Math.cos(a), r * Math.sin(a)];
  });

const topEdgesOf = (brep, prefix = 'b') =>
  brep.edges
    .filter((e) => e.name.includes(`${prefix}.top`) && e.name.includes(`${prefix}.side`))
    .map((e) => e.name);

const assertManifoldStrict = (brep, label) => {
  const chk = checkBrep(brep, { strict: true });
  assert.equal(chk.valid, true, `${label}: strict check failed: ${JSON.stringify(chk.issues)}`);
  assert.equal(chk.issues.length, 0, `${label}: unexpected issues: ${JSON.stringify(chk.issues)}`);
  const uses = new Map();
  for (const l of brep.loops) {
    for (const cid of l.coedges) {
      const c = brep.coedges.find((x) => x.id === cid);
      uses.set(c.edge, (uses.get(c.edge) ?? 0) + 1);
    }
  }
  for (const e of brep.edges) {
    assert.equal(uses.get(e.id), 2, `${label}: edge ${e.name} has ${uses.get(e.id)} uses`);
  }
};

// Cross-section curvature of a fillet surface along u = 0 or u = 1 via Richardson extrapolation.
const crossCurvatureAt = (surface, u, v) => {
  const k = (h) => {
    const sg = u === 0 ? 1 : -1;
    const d = (s) => evaluateSurface(surface, s, v);
    const p = d(u), q1 = d(u + sg * h), q2 = d(u + 2 * sg * h);
    const t1 = [0, 1, 2].map((j) => (-3 * p[j] + 4 * q1[j] - q2[j]) / (2 * h));
    const t2 = [0, 1, 2].map((j) => (p[j] - 2 * q1[j] + q2[j]) / (h * h));
    const c = [
      t1[1] * t2[2] - t1[2] * t2[1],
      t1[2] * t2[0] - t1[0] * t2[2],
      t1[0] * t2[1] - t1[1] * t2[0],
    ];
    return Math.hypot(...c) / Math.hypot(...t1) ** 3;
  };
  return 2 * k(1.25e-4) - k(2.5e-4);
};

test('G2 sharp miter (#1197): 2 adjacent box top edges and 4-edge closed top loop build strict manifold B-rep matching conic parity', () => {
  const baseOut = evalFeature(boxBase, 'b');
  const boxVol = massPropertiesOf(baseOut).volume;
  assert.equal(boxVol, 48000);

  for (const radius of [3, 5]) {
    for (const [label, edges] of [
      ['2-edge', ['b.side0|b.top', 'b.side1|b.top']],
      ['4-edge', ['b.side0|b.top', 'b.side1|b.top', 'b.side2|b.top', 'b.side3|b.top']],
    ]) {
      const conicOut = evalFeature([
        ...boxBase,
        { id: 'f', kind: 'fillet', target: 'b', edges, radius, section: { kind: 'conic', rho: 0.5 } },
      ]);
      const g2Out = evalFeature([
        ...boxBase,
        { id: 'f', kind: 'fillet', target: 'b', edges, radius, section: { kind: 'g2', tension: 0.5 } },
      ]);

      assertManifoldStrict(g2Out.brep, `${label} R=${radius} g2`);
      assert.equal(
        g2Out.brep.faces.length,
        conicOut.brep.faces.length,
        `${label} R=${radius} face count parity`,
      );
      assert.equal(
        g2Out.brep.coedges.length,
        2 * g2Out.brep.edges.length,
        `${label} R=${radius} manifold coedges`,
      );
      assert.equal(
        g2Out.brep.vertices.length - g2Out.brep.edges.length + g2Out.brep.faces.length,
        2,
        `${label} R=${radius} Euler genus-0 characteristic`,
      );
      const vol = massPropertiesOf(g2Out).volume;
      assert.ok(vol > 0 && vol < boxVol, `${label} R=${radius} valid volume ${vol}`);
    }
  }
});

test('G2 sharp miter (#1197): tension sweep (0.3, 0.5, 0.7) on 2-edge and 4-edge miters yields strict B-rep and monotonic volumes', () => {
  for (const [label, edges] of [
    ['2-edge', ['b.side0|b.top', 'b.side1|b.top']],
    ['4-edge', ['b.side0|b.top', 'b.side1|b.top', 'b.side2|b.top', 'b.side3|b.top']],
  ]) {
    const vols = [];
    for (const tension of [0.3, 0.5, 0.7]) {
      const out = evalFeature([
        ...boxBase,
        { id: 'f', kind: 'fillet', target: 'b', edges, radius: 5, section: { kind: 'g2', tension } },
      ]);
      assertManifoldStrict(out.brep, `${label} tension=${tension}`);
      vols.push(massPropertiesOf(out).volume);
    }
    assert.ok(
      vols[0] < vols[1] && vols[1] < vols[2] && vols[2] < 48000,
      `${label} expected strictly increasing volumes with higher G2 tension, got ${vols.join(', ')}`,
    );
  }
});

test('G2 sharp miter (#1197): preserves zero cross-section curvature (G2) at planar contacts across mitered box faces', () => {
  const edges = ['b.side0|b.top', 'b.side1|b.top', 'b.side2|b.top', 'b.side3|b.top'];
  const g2Out = evalFeature([
    ...boxBase,
    { id: 'f', kind: 'fillet', target: 'b', edges, radius: 5, section: { kind: 'g2', tension: 0.5 } },
  ]);
  const circOut = evalFeature([
    ...boxBase,
    { id: 'f', kind: 'fillet', target: 'b', edges, radius: 5, section: { kind: 'circular' } },
  ]);

  const g2Faces = g2Out.brep.faces.filter((f) => /^f\.face/.test(f.name));
  const circFaces = circOut.brep.faces.filter((f) => /^f\.face/.test(f.name));
  assert.equal(g2Faces.length, 12);
  assert.ok(circFaces.length >= 4);

  for (const face of g2Faces) {
    for (const u of [0, 1]) {
      for (const v of [0.25, 0.5, 0.75]) {
        const k = crossCurvatureAt(face.surface, u, v);
        assert.ok(k < 1e-5, `expected zero planar G2 curvature on ${face.name} at u=${u},v=${v}, got ${k}`);
      }
    }
  }
  // Control: circular G1 fillet keeps 1/R = 0.2 curvature at planar contacts.
  const kCirc = crossCurvatureAt(circFaces[0].surface, 0, 0.5);
  assert.ok(Math.abs(kCirc - 0.2) < 1e-4, `circular control expected 0.2, got ${kCirc}`);
});

test('G2 sharp miter (#1197): non-90 degree prisms (60 deg tri, 120 deg hex, 150 deg pentagon) and L-shape controls', () => {
  // 60 deg equilateral triangle prism
  const tri = [
    { id: 's', kind: 'sketch', profile: 'polygon', points: regPoly(3, 30) },
    { id: 'b', kind: 'extrude', sketch: 's', height: 20 },
  ];
  const triEdges = topEdgesOf(evalFeature(tri, 'b').brep, 'b');
  for (const subset of [triEdges.slice(0, 2), triEdges]) {
    const out = evalFeature([
      ...tri,
      { id: 'f', kind: 'fillet', target: 'b', edges: subset, radius: 3, section: { kind: 'g2', tension: 0.5 } },
    ]);
    assertManifoldStrict(out.brep, `tri-${subset.length}edge`);
  }

  // 120 deg hexagon prism
  const hex = [
    { id: 's', kind: 'sketch', profile: 'polygon', points: regPoly(6, 30) },
    { id: 'b', kind: 'extrude', sketch: 's', height: 20 },
  ];
  const hexEdges = topEdgesOf(evalFeature(hex, 'b').brep, 'b');
  for (const subset of [hexEdges.slice(0, 2), hexEdges]) {
    const out = evalFeature([
      ...hex,
      { id: 'f', kind: 'fillet', target: 'b', edges: subset, radius: 3, section: { kind: 'g2', tension: 0.5 } },
    ]);
    assertManifoldStrict(out.brep, `hex-${subset.length}edge`);
  }

  // 150 deg pentagon with bevelled corner
  const p150 = [
    { id: 's', kind: 'sketch', profile: 'polygon', points: [[0, 0], [40, 0], [60, 11.547005383792516], [60, 35], [0, 35]] },
    { id: 'b', kind: 'extrude', sketch: 's', height: 20 },
  ];
  const p150Edges = topEdgesOf(evalFeature(p150, 'b').brep, 'b');
  for (const subset of [p150Edges.slice(0, 2), p150Edges]) {
    const out = evalFeature([
      ...p150,
      { id: 'f', kind: 'fillet', target: 'b', edges: subset, radius: 3, section: { kind: 'g2', tension: 0.5 } },
    ]);
    assertManifoldStrict(out.brep, `poly150-${subset.length}edge`);
  }

  // L-shape: 2 convex top edges succeed cleanly; 6-edge loop with concave corner keeps conic CAPABILITY parity.
  const lBase = [
    { id: 's', kind: 'sketch', profile: 'polygon', points: [[0, 0], [40, 0], [40, 15], [15, 15], [15, 40], [0, 40]] },
    { id: 'b', kind: 'extrude', sketch: 's', height: 15 },
  ];
  const l2 = evalFeature([
    ...lBase,
    { id: 'f', kind: 'fillet', target: 'b', edges: ['b.side0|b.top', 'b.side1|b.top'], radius: 3, section: { kind: 'g2', tension: 0.5 } },
  ]);
  assertManifoldStrict(l2.brep, 'lshape-2convex');

  const lEdges = topEdgesOf(evalFeature(lBase, 'b').brep, 'b');
  const lG2 = evalFeature([...lBase, { id: 'f', kind: 'fillet', target: 'b', edges: lEdges, radius: 3, section: { kind: 'g2', tension: 0.5 } }]);
  assertManifoldStrict(lG2.brep, 'lshape-6edge-g2');
  const lConic = evalFeature([...lBase, { id: 'f', kind: 'fillet', target: 'b', edges: lEdges, radius: 3, section: { kind: 'conic', rho: 0.5 } }]);
  assertManifoldStrict(lConic.brep, 'lshape-6edge-conic');
});

test('G2 sharp miter (#1197): concave pocket floor miters, single-edge G2, concave step G2, and circular rim controls pass strictly', () => {
  // Concave pocket floor 2-edge & 4-edge miters
  const pocket = [
    { id: 'ps', kind: 'sketch', profile: 'rectangle', min: [-30, -30], max: [30, 30] },
    { id: 'p', kind: 'extrude', sketch: 'ps', height: 20 },
    { id: 'cs', kind: 'sketch', profile: 'rectangle', min: [-12, -8], max: [12, 8] },
    { id: 'c', kind: 'extrude', sketch: 'cs', height: 12, from: 10 },
    { id: 'cut', kind: 'difference', target: 'p', tool: 'c' },
  ];
  const floorEdges = evalFeature(pocket, 'cut').brep.edges
    .filter((e) => e.name.includes('c.bottom|') && e.name.includes('c.side'))
    .map((e) => e.name);
  assert.equal(floorEdges.length, 4);
  for (const subset of [floorEdges.slice(0, 2), floorEdges]) {
    const out = evalFeature([
      ...pocket,
      { id: 'f', kind: 'fillet', target: 'cut', edges: subset, radius: 2, section: { kind: 'g2', tension: 0.5 } },
    ]);
    assertManifoldStrict(out.brep, `pocket-${subset.length}edge`);
  }

  // Single-edge convex G2 control
  const singleOut = evalFeature([
    ...boxBase,
    { id: 'f', kind: 'fillet', target: 'b', edges: ['b.side0|b.top'], radius: 5, section: { kind: 'g2', tension: 0.5 } },
  ]);
  assertManifoldStrict(singleOut.brep, 'single-edge G2');

  // Single concave step G2 control
  const step = [
    ...boxBase,
    { id: 'qs', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 15] },
    { id: 'q', kind: 'extrude', sketch: 'qs', height: 10, from: 20 },
    { id: 'u', kind: 'union', target: 'b', tool: 'q' },
  ];
  const concaveEdge = evalFeature(step, 'u').brep.edges
    .find((e) => e.name.includes('q.side') && e.name.includes('b.top'))?.name;
  assert.ok(concaveEdge, 'expected concave step edge');
  const stepG2 = evalFeature([
    ...step,
    { id: 'f', kind: 'fillet', target: 'u', edges: [concaveEdge], radius: 3, section: { kind: 'g2', tension: 0.5 } },
  ]);
  assertManifoldStrict(stepG2.brep, 'concave-single G2');

  // Circular rim G2 control (boss top)
  const boss = [
    { id: 'ps', kind: 'sketch', profile: 'rectangle', min: [-30, -30], max: [30, 30] },
    { id: 'p', kind: 'extrude', sketch: 'ps', height: 10 },
    { id: 'bs', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 },
    { id: 'b', kind: 'extrude', sketch: 'bs', height: 15, from: 10 },
    { id: 'u', kind: 'union', target: 'p', tool: 'b' },
  ];
  const rim = evalFeature(boss, 'u').brep.edges
    .filter((e) => e.name.includes('b.top') && e.name.includes('b.side0'))
    .map((e) => e.name);
  const rimG2 = evalFeature([
    ...boss,
    { id: 'f', kind: 'fillet', target: 'u', edges: rim, radius: 2, section: { kind: 'g2', tension: 0.5 } },
  ]);
  assertManifoldStrict(rimG2.brep, 'circle-rim G2');
});
