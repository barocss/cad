import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BrepError, brepMassProperties, CadPartError, checkBrep, checkOutput,
  evaluateCadPart, evaluateCurve, evaluateSurface, loadCadPart, loftSolid,
  massPropertiesOf, outputOf, reevaluate, saveCadPart, tessellateBrep,
} from '../dist/index.js';

const close = (actual, expected, tol = 1e-8) => assert.ok(Math.abs(actual - expected) <= tol, `${actual} != ${expected}`);
const vecClose = (actual, expected, tol = 1e-8) => {
  assert.equal(actual.length, expected.length);
  expected.forEach((value, i) => close(actual[i], value, tol));
};

const circle = (r, cx = 0, cy = 0) => [{ kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' }];
const rect = (w, d, x = 0, y = 0) => [[x, y], [x + w, y], [x + w, y + d], [x, y + d]].map(start => ({ kind: 'line', start }));
const hexagon = (s, x0 = 0, y0 = 0) => {
  const h = s * Math.sqrt(3) / 2;
  return [[x0, y0], [x0 + s, y0], [x0 + 1.5 * s, y0 + h], [x0 + s, y0 + 2 * h], [x0, y0 + 2 * h], [x0 - 0.5 * s, y0 + h]]
    .map(start => ({ kind: 'line', start }));
};
const triangle = (s, h, x0 = 0, y0 = 0) => [[x0, y0], [x0 + s, y0], [x0 + s / 2, y0 + h]].map(start => ({ kind: 'line', start }));
const trapezoid = (w, topW, h, x0 = 0, y0 = 0) => [
  [x0, y0], [x0 + w, y0], [x0 + (w + topW) / 2, y0 + h], [x0 + (w - topW) / 2, y0 + h],
].map(start => ({ kind: 'line', start }));
const stadium = (w, x0 = 0, y0 = 0) => {
  const r = w / 2;
  return [
    { kind: 'line', start: [x0, y0] },
    { kind: 'arc', start: [x0 + w, y0], center: [x0 + w, y0 + r], direction: 'ccw' },
    { kind: 'line', start: [x0 + w, y0 + 2 * r] },
    { kind: 'arc', start: [x0, y0 + 2 * r], center: [x0, y0 + r], direction: 'ccw' },
  ];
};

function watertight(brep) {
  const mesh = tessellateBrep(brep, { segmentsPerQuarter: 8 }), P = mesh.positions, uses = new Map();
  for (let t = 0; t < mesh.indices.length; t += 3) for (let k = 0; k < 3; k++) {
    const a = mesh.indices[t + k], b = mesh.indices[t + (k + 1) % 3];
    const ka = `${P[3 * a]},${P[3 * a + 1]},${P[3 * a + 2]}`, kb = `${P[3 * b]},${P[3 * b + 1]},${P[3 * b + 2]}`;
    const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
    uses.set(key, (uses.get(key) ?? 0) + 1);
  }
  return [...uses.values()].every(count => count === 2);
}

test('two-guide circular Loft (2 sections): exact rational NURBS, pcurves, rails and closed-form mass', () => {
  const sections = [{ profile: circle(5), z: 0 }, { profile: circle(5), z: 12 }];
  const guides = [
    { kind: 'quadratic-bezier', controlPoints: [[-5, 0, 0], [-7, 0, 6], [-5, 0, 12]] },
    { kind: 'quadratic-bezier', controlPoints: [[5, 0, 0], [11, 0, 6], [5, 0, 12]] },
  ];
  const before = structuredClone({ sections, guides });
  const { brep, mass } = loftSolid({ id: 'circ2', name: 'circ2', sections, guides });
  const report = checkBrep(brep, { strict: true, pcurveSamples: 13 });
  assert.ok(report.valid, report.issues.join('\n'));
  assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 6, loops: 6, coedges: 24, edges: 12, vertices: 8 });
  assert.equal(report.topology[0].genus, 0);
  assert.ok(brep.coedges.every(use => use.pcurve !== null));
  close(report.maximumPcurveGap, 0, 1e-9);
  assert.ok(watertight(brep));

  // Rail 2 (-X) keeps Guide 1 exactly; Rail 0 (+X) keeps Guide 2 exactly.
  assert.deepEqual(brep.edges.find(e => e.id === 'l0_2').curve.controlPoints, guides[0].controlPoints);
  assert.deepEqual(brep.edges.find(e => e.id === 'l0_0').curve.controlPoints, guides[1].controlPoints);
  for (const t of [0, 0.25, 0.5, 0.75, 1]) {
    const q = 2 * t * (1 - t), r = 5 + 4 * q, cx = 2 * q, z = 12 * t;
    vecClose(evaluateCurve(brep.edges.find(e => e.id === 'l0_0').curve, t), [cx + r, 0, z]);
    vecClose(evaluateCurve(brep.edges.find(e => e.id === 'l0_1').curve, t), [cx, r, z]);
    vecClose(evaluateCurve(brep.edges.find(e => e.id === 'l0_2').curve, t), [cx - r, 0, z]);
    vecClose(evaluateCurve(brep.edges.find(e => e.id === 'l0_3').curve, t), [cx, -r, z]);
    const face0 = brep.faces.find(f => f.name === 'circ2.side0');
    vecClose(evaluateSurface(face0.surface, 0.5, t), [cx + r * Math.SQRT1_2, r * Math.SQRT1_2, z]);
  }
  const expectedVolume = (2428 / 5) * Math.PI;
  const expectedCentroid = [3062 / 4249, 0, 6];
  for (const props of [mass(1), brepMassProperties(brep, 1)]) {
    assert.equal(props.method, 'quadrature');
    close(props.volume, expectedVolume, 1e-7);
    vecClose(props.centroid, expectedCentroid, 1e-7);
  }
  assert.deepEqual({ sections, guides }, before);
});

test('two-guide circle-to-ellipse Loft (degree 2x3) with Y-bowing agrees with native brepMassProperties', () => {
  const frame = z => ({ origin: [0, 0, z], xAxis: [1, 0, 0], yAxis: [0, 1, 0] });
  const sections = [
    { profile: { kind: 'ellipse', center: [0, 0], radii: [4, 4] }, frame: frame(0) },
    { profile: { kind: 'ellipse', center: [0, 0], radii: [6, 3] }, frame: frame(10) },
  ];
  const guides = [
    { kind: 'quadratic-bezier', controlPoints: [[-4, 0, 0], [-6, 1, 5], [-6, 0, 10]] },
    { kind: 'quadratic-bezier', controlPoints: [[4, 0, 0], [8, -1, 5], [6, 0, 10]] },
  ];
  const { brep, mass } = loftSolid({ id: 'ell2', name: 'ell2', sections, guides });
  const report = checkBrep(brep, { strict: true, pcurveSamples: 13 });
  assert.ok(report.valid, report.issues.join('\n'));
  assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 6, loops: 6, coedges: 24, edges: 12, vertices: 8 });
  assert.equal(report.topology[0].genus, 0);
  assert.ok(brep.coedges.every(use => use.pcurve !== null));
  close(report.maximumPcurveGap, 0, 1e-9);
  assert.deepEqual([0, 1, 2, 3].map(i => brep.edges.find(e => e.id === `l0_${i}`).curve.degree), [2, 3, 2, 3]);
  assert.deepEqual(brep.edges.find(e => e.id === 'l0_2').curve.controlPoints, guides[0].controlPoints);
  assert.deepEqual(brep.edges.find(e => e.id === 'l0_0').curve.controlPoints, guides[1].controlPoints);
  const m1 = mass(1000), m2 = brepMassProperties(brep, 1000);
  close(m1.volume, m2.volume, 1e-6);
  vecClose(m1.centroid, m2.centroid, 1e-6);
  m1.inertia.forEach((row, i) => vecClose(row, m2.inertia[i], 1e-4));
});

test('three-section two-guide circular Loft (horizontal and tilted+shifted) retains shared ring, 40 pcurves and mass', () => {
  const localSections = [
    { profile: circle(5, 0, 0), z: 0 },
    { profile: circle(7, 1, 0), z: 10 },
    { profile: circle(5, 0, 0), z: 20 },
  ];
  const localGuides = [
    { kind: 'quadratic-bezier', controlPoints: [[-5, 0, 0], [-7, 0, 10], [-5, 0, 20]] },
    { kind: 'quadratic-bezier', controlPoints: [[5, 0, 0], [11, 0, 10], [5, 0, 20]] },
  ];
  const expectedVolume = (2428 / 3) * Math.PI;
  const horiz = loftSolid({ id: 'circ3', name: 'circ3', sections: localSections, guides: localGuides });
  const hReport = checkBrep(horiz.brep, { strict: true, pcurveSamples: 13 });
  assert.ok(hReport.valid, hReport.issues.join('\n'));
  assert.deepEqual(hReport.counts, { bodies: 1, shells: 1, faces: 10, loops: 10, coedges: 40, edges: 20, vertices: 12 });
  assert.equal(hReport.topology[0].genus, 0);
  assert.ok(horiz.brep.coedges.every(use => use.pcurve !== null));
  close(hReport.maximumPcurveGap, 0, 1e-9);
  for (const props of [horiz.mass(1), brepMassProperties(horiz.brep, 1)]) {
    close(props.volume, expectedVolume, 1e-7);
    vecClose(props.centroid, [3062 / 4249, 0, 10], 1e-7);
  }
  const midRing = horiz.brep.edges.filter(e => e.curve.controlPoints.every(p => p[2] === 10));
  assert.equal(midRing.length, 4);
  for (const e of midRing) {
    assert.equal(e.curve.degree, 2);
    const uses = horiz.brep.coedges.filter(u => u.edge === e.id);
    assert.equal(uses.length, 2);
    assert.equal(uses[0].twin, uses[1].id);
  }

  // Tilted + laterally shifted frames (D1956-style rigid frame + exact shear)
  const world = ([x, y, z]) => [20 + x, 0.6 * y + 0.8 * z - 10, -0.8 * y + 0.6 * z + 7];
  for (const [xRate, yRate] of [[0.2, 0], [-0.2, 0.5]]) {
    const place = ([x, y, z]) => world([x + xRate * z, y + yRate * z, z]);
    const framed = localSections.map(({ profile, z }) => ({
      profile, frame: { origin: place([0, 0, z]), xAxis: [1, 0, 0], yAxis: [0, 0.6, -0.8] },
    }));
    const rails = localGuides.map(g => ({ ...g, controlPoints: g.controlPoints.map(place) }));
    const { brep, mass } = loftSolid({ id: 'circ3_tilt', name: 'circ3_tilt', sections: framed, guides: rails });
    const report = checkBrep(brep, { strict: true, pcurveSamples: 13 });
    assert.ok(report.valid, report.issues.join('\n'));
    assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 10, loops: 10, coedges: 40, edges: 20, vertices: 12 });
    assert.equal(report.topology[0].genus, 0);
    assert.ok(brep.coedges.every(use => use.pcurve !== null));
    close(report.maximumPcurveGap, 0, 1e-9);
    const center = place([3062 / 4249, 0, 10]);
    for (const props of [mass(1), brepMassProperties(brep, 1)]) {
      close(props.volume, expectedVolume, 1e-7);
      vecClose(props.centroid, center, 1e-7);
    }
    const missed = structuredClone(rails); missed[1].controlPoints[1][0] += 1;
    assert.throws(() => loftSolid({ id: 'bad', name: 'bad', sections: framed, guides: missed }), /middle conic antipodes/);
  }
});

test('two-guide convex polygon Lofts (hexagon, triangle, trapezoid, 2- and 3-section, tilted+shifted)', () => {
  // 2-section regular hexagon
  const hex2Sections = [{ profile: hexagon(6), z: 0 }, { profile: hexagon(6), z: 12 }];
  const hex2Guides = [
    { kind: 'quadratic-bezier', controlPoints: [[0, 0, 0], [-1, 0, 6], [0, 0, 12]] },
    { kind: 'quadratic-bezier', controlPoints: [[6, 0, 0], [9, 0, 6], [6, 0, 12]] },
  ];
  const hex2 = loftSolid({ id: 'hex2', name: 'hex2', sections: hex2Sections, guides: hex2Guides });
  const hex2Report = checkBrep(hex2.brep, { strict: true, pcurveSamples: 13 });
  assert.ok(hex2Report.valid, hex2Report.issues.join('\n'));
  assert.deepEqual(hex2Report.counts, { bodies: 1, shells: 1, faces: 8, loops: 8, coedges: 36, edges: 18, vertices: 12 });
  assert.equal(hex2Report.topology[0].genus, 0);
  assert.ok(hex2.brep.coedges.every(use => use.pcurve !== null));
  assert.ok(watertight(hex2.brep));
  const expectedHex2Vol = (4872 / 5) * Math.sqrt(3);
  for (const props of [hex2.mass(1), brepMassProperties(hex2.brep, 1)]) {
    close(props.volume, expectedHex2Vol, 1e-7);
  }

  // 3-section regular hexagon (tilted + shifted)
  const hex3Local = [{ profile: hexagon(6, 0, 0), z: 0 }, { profile: hexagon(8, -0.5, 0), z: 10 }, { profile: hexagon(6, 0, 0), z: 20 }];
  const hex3Guides = [
    { kind: 'quadratic-bezier', controlPoints: [[0, 0, 0], [-1, 0, 10], [0, 0, 20]] },
    { kind: 'quadratic-bezier', controlPoints: [[6, 0, 0], [9, 0, 10], [6, 0, 20]] },
  ];
  const world = ([x, y, z]) => [15 + x, 0.8 * y - 0.6 * z + 5, 0.6 * y + 0.8 * z - 3];
  const place = ([x, y, z]) => world([x + 0.2 * z, y, z]);
  const hex3Framed = hex3Local.map(({ profile, z }) => ({
    profile, frame: { origin: place([0, 0, z]), xAxis: [1, 0, 0], yAxis: [0, 0.8, 0.6] },
  }));
  const hex3WorldGuides = hex3Guides.map(g => ({ ...g, controlPoints: g.controlPoints.map(place) }));
  const hex3 = loftSolid({ id: 'hex3', name: 'hex3', sections: hex3Framed, guides: hex3WorldGuides });
  const hex3Report = checkBrep(hex3.brep, { strict: true, pcurveSamples: 13 });
  assert.ok(hex3Report.valid, hex3Report.issues.join('\n'));
  assert.deepEqual(hex3Report.counts, { bodies: 1, shells: 1, faces: 14, loops: 14, coedges: 60, edges: 30, vertices: 18 });
  assert.equal(hex3Report.topology[0].genus, 0);
  assert.ok(hex3.brep.coedges.every(use => use.pcurve !== null));
  const expectedHex3Vol = (20 / 12) * expectedHex2Vol;
  for (const props of [hex3.mass(1), brepMassProperties(hex3.brep, 1)]) {
    close(props.volume, expectedHex3Vol, 1e-7);
  }

  // 2-section triangle
  const tri = loftSolid({
    id: 'tri2', name: 'tri2',
    sections: [{ profile: triangle(10, 8), z: 0 }, { profile: triangle(10, 12), z: 10 }],
    guides: [
      { kind: 'quadratic-bezier', controlPoints: [[0, 0, 0], [-2, 0, 5], [0, 0, 10]] },
      { kind: 'quadratic-bezier', controlPoints: [[10, 0, 0], [14, 1, 5], [10, 0, 10]] },
    ],
  });
  const triReport = checkBrep(tri.brep, { strict: true, pcurveSamples: 13 });
  assert.ok(triReport.valid, triReport.issues.join('\n'));
  assert.deepEqual(triReport.counts, { bodies: 1, shells: 1, faces: 5, loops: 5, coedges: 18, edges: 9, vertices: 6 });
  assert.deepEqual([0, 1, 2].map(i => tri.brep.edges.find(e => e.id === `l0_${i}`).curve.degree), [2, 2, 3]);
  close(tri.mass(1).volume, brepMassProperties(tri.brep, 1).volume, 1e-7);

  // 2-section rectangle-to-trapezoid (degree 1x3 morphing convex 4-gon)
  const morph = loftSolid({
    id: 'morph', name: 'morph',
    sections: [{ profile: rect(10, 6), z: 0 }, { profile: trapezoid(10, 4, 8), z: 12 }],
    guides: [
      { kind: 'quadratic-bezier', controlPoints: [[0, 0, 0], [1, -1, 6], [0, 0, 12]] },
      { kind: 'quadratic-bezier', controlPoints: [[10, 0, 0], [13, 1, 6], [10, 0, 12]] },
    ],
  });
  const morphReport = checkBrep(morph.brep, { strict: true, pcurveSamples: 13 });
  assert.ok(morphReport.valid, morphReport.issues.join('\n'));
  assert.deepEqual(morphReport.counts, { bodies: 1, shells: 1, faces: 6, loops: 6, coedges: 24, edges: 12, vertices: 8 });
  close(morph.mass(1).volume, brepMassProperties(morph.brep, 1).volume, 1e-7);
});

test('two-guide mixed line-and-arc Loft (stadium, 2- and 3-section, horizontal and tilted+shifted)', () => {
  const s2 = [{ profile: stadium(10), z: 0 }, { profile: stadium(10), z: 12 }];
  const g2 = [
    { kind: 'quadratic-bezier', controlPoints: [[0, 0, 0], [-1, 0, 6], [0, 0, 12]] },
    { kind: 'quadratic-bezier', controlPoints: [[10, 0, 0], [13, 0, 6], [10, 0, 12]] },
  ];
  const mix2 = loftSolid({ id: 'slot2', name: 'slot2', sections: s2, guides: g2, sideTags: ['bottom', 'right', 'top', 'left'] });
  const m2Report = checkBrep(mix2.brep, { strict: true, pcurveSamples: 13 });
  assert.ok(m2Report.valid, m2Report.issues.join('\n'));
  assert.deepEqual(m2Report.counts, { bodies: 1, shells: 1, faces: 8, loops: 8, coedges: 36, edges: 18, vertices: 12 });
  assert.equal(m2Report.topology[0].genus, 0);
  assert.ok(mix2.brep.coedges.every(use => use.pcurve !== null));
  close(m2Report.maximumPcurveGap, 0, 1e-9);
  assert.ok(watertight(mix2.brep));
  assert.ok(mix2.brep.faces.some(f => f.name === 'slot2.side[right]#1') && mix2.brep.faces.some(f => f.name === 'slot2.side[right]#2'));
  const expectedMix2Vol = (7728 / 5) * (1 + Math.PI / 4);
  for (const props of [mix2.mass(1), brepMassProperties(mix2.brep, 1)]) {
    close(props.volume, expectedMix2Vol, 1e-6);
  }

  // 3-section tilted+shifted stadium
  const s3Local = [{ profile: stadium(10, 0, 0), z: 0 }, { profile: stadium(12, -0.5, 0), z: 10 }, { profile: stadium(10, 0, 0), z: 20 }];
  const g3Local = [
    { kind: 'quadratic-bezier', controlPoints: [[0, 0, 0], [-1, 0, 10], [0, 0, 20]] },
    { kind: 'quadratic-bezier', controlPoints: [[10, 0, 0], [13, 0, 10], [10, 0, 20]] },
  ];
  const world = ([x, y, z]) => [10 + x, 0.6 * y + 0.8 * z - 5, -0.8 * y + 0.6 * z + 4];
  const place = ([x, y, z]) => world([x + 0.2 * z, y, z]);
  const s3Framed = s3Local.map(({ profile, z }) => ({
    profile, frame: { origin: place([0, 0, z]), xAxis: [1, 0, 0], yAxis: [0, 0.6, -0.8] },
  }));
  const g3World = g3Local.map(g => ({ ...g, controlPoints: g.controlPoints.map(place) }));
  const mix3 = loftSolid({ id: 'slot3', name: 'slot3', sections: s3Framed, guides: g3World });
  const m3Report = checkBrep(mix3.brep, { strict: true, pcurveSamples: 13 });
  assert.ok(m3Report.valid, m3Report.issues.join('\n'));
  assert.deepEqual(m3Report.counts, { bodies: 1, shells: 1, faces: 14, loops: 14, coedges: 60, edges: 30, vertices: 18 });
  assert.equal(m3Report.topology[0].genus, 0);
  assert.ok(mix3.brep.coedges.every(use => use.pcurve !== null));
  close(m3Report.maximumPcurveGap, 0, 1e-9);
  const expectedMix3Vol = (20 / 12) * expectedMix2Vol;
  for (const props of [mix3.mass(1), brepMassProperties(mix3.brep, 1)]) {
    close(props.volume, expectedMix3Vol, 1e-6);
  }
});

test('two-guide non-rectangular profiles: typed refusals preserve inputs and part snapshots', () => {
  const refuse = (input, reason, code = 'INPUT') => {
    const before = structuredClone(input);
    assert.throws(() => loftSolid(input), e => e instanceof BrepError && e.code === code && reason.test(e.message));
    assert.deepEqual(input, before);
  };
  const circGuides = [
    { kind: 'quadratic-bezier', controlPoints: [[-5, 0, 0], [-7, 0, 6], [-5, 0, 12]] },
    { kind: 'quadratic-bezier', controlPoints: [[5, 0, 0], [11, 0, 6], [5, 0, 12]] },
  ];
  const polyGuides = [
    { kind: 'quadratic-bezier', controlPoints: [[0, 0, 0], [-1, 0, 6], [0, 0, 12]] },
    { kind: 'quadratic-bezier', controlPoints: [[6, 0, 0], [9, 0, 6], [6, 0, 12]] },
  ];
  // Mismatched families
  refuse({ id: 'm1', name: 'm1', sections: [{ profile: circle(5), z: 0 }, { profile: rect(10, 6), z: 12 }], guides: circGuides }, /matching supported section profiles/);
  refuse({ id: 'm2', name: 'm2', sections: [{ profile: triangle(6, 5), z: 0 }, { profile: hexagon(6), z: 12 }], guides: polyGuides }, /same vertex count/);
  // Concave polygon
  const concave = [[0, 0], [6, 0], [6, 6], [3, 2], [0, 6]].map(start => ({ kind: 'line', start }));
  refuse({ id: 'c1', name: 'c1', sections: [{ profile: concave, z: 0 }, { profile: concave, z: 12 }], guides: polyGuides }, /strictly convex polygon/);
  // Diamond without horizontal min-Y base edge
  const diamond = [[3, 0], [6, 3], [3, 6], [0, 3]].map(start => ({ kind: 'line', start }));
  refuse({ id: 'd1', name: 'd1', sections: [{ profile: diamond, z: 0 }, { profile: diamond, z: 12 }], guides: polyGuides }, /horizontal min-Y base edge/);
  // Non-+X circle seam
  const badSeam = [{ kind: 'arc', start: [0, 5], center: [0, 0], direction: 'ccw' }];
  refuse({ id: 's1', name: 's1', sections: [{ profile: badSeam, z: 0 }, { profile: circle(5), z: 12 }], guides: circGuides }, /\+X seam/);
  // Crossing circle guides
  refuse({
    id: 'x1', name: 'x1',
    sections: [{ profile: circle(5), z: 0 }, { profile: circle(5), z: 12 }],
    guides: [
      { kind: 'quadratic-bezier', controlPoints: [[-5, 0, 0], [5, 0, 6], [-5, 0, 12]] },
      { kind: 'quadratic-bezier', controlPoints: [[5, 0, 0], [4, 0, 6], [5, 0, 12]] },
    ],
  }, /positive control gap/);
  // Wrong circle antipode endpoint
  refuse({
    id: 'e1', name: 'e1',
    sections: [{ profile: circle(5), z: 0 }, { profile: circle(5), z: 12 }],
    guides: [
      { kind: 'quadratic-bezier', controlPoints: [[-4, 0, 0], [-7, 0, 6], [-5, 0, 12]] },
      circGuides[1],
    ],
  }, /min X \(-X\) conic antipodes/);
  // Non-uniform mixed stadium (arc radius doesn't scale with straight width)
  const nonUniformStadium = [
    { kind: 'line', start: [0, 0] },
    { kind: 'arc', start: [10, 0], center: [10, 3], direction: 'ccw' },
    { kind: 'line', start: [10, 6] },
    { kind: 'arc', start: [0, 6], center: [0, 3], direction: 'ccw' },
  ];
  refuse({
    id: 'u1', name: 'u1',
    sections: [{ profile: stadium(10), z: 0 }, { profile: nonUniformStadium, z: 12 }],
    guides: [
      { kind: 'quadratic-bezier', controlPoints: [[0, 0, 0], [-1, 0, 6], [0, 0, 12]] },
      { kind: 'quadratic-bezier', controlPoints: [[10, 0, 0], [13, 0, 6], [10, 0, 12]] },
    ],
  }, /uniform similarity/);

  // Part-level evaluation, save/load round-trip, and refused reevaluation preserving snapshot
  const doc = {
    format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {},
    features: [
      { id: 'c0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 5 },
      { id: 'loft', kind: 'loft', sections: [{ sketch: 'c0', z: 0 }, { sketch: 'c0', z: 12 }], guides: circGuides },
    ],
  };
  const accepted = evaluateCadPart(doc);
  const out = outputOf(accepted, 'loft');
  assert.equal(checkOutput(out).valid, true);
  close(massPropertiesOf(out, 1).volume, (2428 / 5) * Math.PI, 1e-7);
  const saved = saveCadPart(accepted), reopened = loadCadPart(saved);
  assert.deepEqual(reopened.document, accepted.document);
  close(massPropertiesOf(outputOf(reopened, 'loft'), 1).volume, (2428 / 5) * Math.PI, 1e-7);
  const badDoc = structuredClone(doc);
  badDoc.features[1].guides[1].controlPoints[1][2] = 7;
  assert.throws(() => reevaluate(accepted, { document: badDoc }), e => e instanceof CadPartError && e.feature === 'loft');
  assert.equal(saveCadPart(accepted), saved);
});
