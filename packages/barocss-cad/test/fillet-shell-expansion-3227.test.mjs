import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCadPart, checkBrep, brepMassProperties, CadPartError } from '../dist/index.js';

const doc = features => ({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
const evalLast = features => evaluateCadPart(doc(features)).outputs.at(-1);
const close = (a, b, rel = 1e-6) => Math.abs(a - b) <= rel * Math.max(1, Math.abs(b));

test('F1: translational chamfer on half-cylinder straight plane×cylinder edges matches exact analytical volume', () => {
  const R = 15, H = 30, d = 2;
  const halfCyl = [
    { id: 's', kind: 'sketch', profile: 'polygon', points: [[0, 0], [R, 0], [R, H], [0, H]] },
    { id: 'r', kind: 'revolve', sketch: 's', axis: { origin: [0, 0], direction: 'y' }, angle: 180 },
  ];
  const base = evalLast(halfCyl).brep;
  const edges = base.edges
    .filter(e => e.name.includes('r.side1') && (e.name.includes('r.start') || e.name.includes('r.end')))
    .map(e => e.name);
  assert.equal(edges.length, 2);

  // Equal-distance chamfer on both straight plane×cylinder seams
  const out = evalLast([...halfCyl, { id: 'c', kind: 'chamfer', target: 'r', edges, distance: d }]).brep;
  const chk = checkBrep(out, { strict: true });
  assert.equal(chk.valid, true, chk.issues.join('\n'));
  const theta = d / R;
  const removedPerCorner = 0.5 * R * R * theta - 0.5 * (R - d) * R * Math.sin(theta);
  const expectedVol = 0.5 * Math.PI * R * R * H - 2 * H * removedPerCorner;
  const actualVol = brepMassProperties(out, 1).volume;
  assert.ok(close(actualVol, expectedVol, 1e-6), `vol ${actualVol} vs exact ${expectedVol}`);

  // Asymmetric two-distance chamfer on one edge
  const asym = evalLast([...halfCyl, { id: 'c', kind: 'chamfer', target: 'r', edges: [edges[0]], distance: 2, distance2: 3 }]).brep;
  assert.equal(checkBrep(asym, { strict: true }).valid, true);
  assert.ok(brepMassProperties(asym, 1).volume < brepMassProperties(base, 1).volume);

  // Oversized curved-face chamfer is refused with typed RADIUS_EXCEEDS_CURVATURE
  assert.throws(
    () => evaluateCadPart(doc([...halfCyl, { id: 'c', kind: 'chamfer', target: 'r', edges: [edges[0]], distance: 25 }])),
    e => e instanceof CadPartError && (e.code === 'RADIUS_EXCEEDS_CURVATURE' || e.code === 'RADIUS_EXCEEDS_FACE' || e.code === 'PARAMETER'),
  );
});

test('F1: translational chamfer on D-profile (distance-angle) and twin intersecting cylinders (concave cylinder×cylinder)', () => {
  // D-profile plane×cylinder distance-angle chamfer
  const dProf = [
    { id: 's', kind: 'sketch', profile: 'loop', segments: [
      { kind: 'line', start: [0, -10] },
      { kind: 'arc', start: [0, 10], center: [0, 0], direction: 'cw' },
    ] },
    { id: 'e', kind: 'extrude', sketch: 's', height: 20 },
  ];
  const dpBase = evalLast(dProf).brep;
  const dpEdges = dpBase.edges.filter(e => e.name.includes('e.side0') && e.name.includes('e.side1')).map(e => e.name);
  assert.equal(dpEdges.length, 2);
  const dpOut = evalLast([...dProf, { id: 'c', kind: 'chamfer', target: 'e', edges: dpEdges, distance: 2, angle: 30 }]).brep;
  assert.equal(checkBrep(dpOut, { strict: true }).valid, true);
  assert.ok(brepMassProperties(dpOut, 1).volume < brepMassProperties(dpBase, 1).volume);

  // Concave cylinder×cylinder seam chamfer (adds bevel material)
  const twinCyl = [
    { id: 'c1', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 },
    { id: 'e1', kind: 'extrude', sketch: 'c1', height: 20 },
    { id: 'c2', kind: 'sketch', profile: 'circle', center: [14, 0], radius: 10 },
    { id: 'e2', kind: 'extrude', sketch: 'c2', height: 20 },
    { id: 'u', kind: 'union', target: 'e1', tool: 'e2' },
  ];
  const tcBase = evalLast(twinCyl).brep;
  const tcEdges = tcBase.edges.filter(e => e.name.includes('e1.side0') && e.name.includes('e2.side0')).map(e => e.name);
  assert.equal(tcEdges.length, 2);
  const tcOut = evalLast([...twinCyl, { id: 'c', kind: 'chamfer', target: 'u', edges: tcEdges, distance: 1.5 }]).brep;
  assert.equal(checkBrep(tcOut, { strict: true }).valid, true);
  assert.ok(brepMassProperties(tcOut, 1).volume > brepMassProperties(tcBase, 1).volume);
});

test('S1: partial-turn revolved solids shell cleanly (closed cavity & opened faces)', () => {
  const halfCyl = [
    { id: 'p', kind: 'sketch', profile: 'polygon', points: [[0, 0], [15, 0], [15, 30], [0, 30]] },
    { id: 'r', kind: 'revolve', sketch: 'p', axis: { origin: [0, 0], direction: 'y' }, angle: 180 },
  ];
  const closed = evalLast([...halfCyl, { id: 'sh', kind: 'shell', target: 'r', thickness: 2 }]).brep;
  const closedChk = checkBrep(closed, { strict: true });
  assert.equal(closedChk.valid, true, closedChk.issues.join('\n'));
  assert.equal(closedChk.counts.shells, 2);

  const openStart = evalLast([...halfCyl, { id: 'sh', kind: 'shell', target: 'r', thickness: 2, open: ['r.start'] }]).brep;
  const openChk = checkBrep(openStart, { strict: true });
  assert.equal(openChk.valid, true, openChk.issues.join('\n'));
  assert.equal(openChk.counts.shells, 1);
  assert.ok(brepMassProperties(openStart, 1).volume < brepMassProperties(closed, 1).volume);

  const sector90 = [
    { id: 'p', kind: 'sketch', profile: 'polygon', points: [[10, 0], [20, 0], [20, 15], [10, 15]] },
    { id: 'r', kind: 'revolve', sketch: 'p', axis: { origin: [0, 0], direction: 'y' }, angle: 90 },
    { id: 'sh', kind: 'shell', target: 'r', thickness: 2, open: ['r.side2'] },
  ];
  const sectorOut = evalLast(sector90).brep;
  const sectorChk = checkBrep(sectorOut, { strict: true });
  assert.equal(sectorChk.valid, true, sectorChk.issues.join('\n'));
  assert.equal(sectorChk.counts.shells, 1);
});

test('S2: swept bodies with holes and swept bodies opening side faces shell cleanly', () => {
  // Swept hollow profile (sketch with hole)
  const holedSweep = [
    {
      id: 's', kind: 'sketch', profile: 'rectangle', min: [-15, -15], max: [15, 15],
      holes: [[{ kind: 'line', start: [-5, -5] }, { kind: 'line', start: [5, -5] }, { kind: 'line', start: [5, 5] }, { kind: 'line', start: [-5, 5] }]],
    },
    { id: 'sw', kind: 'sweep', sketch: 's', path: [{ kind: 'straight', length: 40 }] },
    { id: 'sh', kind: 'shell', target: 'sw', thickness: 2, open: ['sw.s0.top'] },
  ];
  const hsOut = evalLast(holedSweep).brep;
  const hsChk = checkBrep(hsOut, { strict: true });
  assert.equal(hsChk.valid, true, hsChk.issues.join('\n'));
  // Outer 30x30 minus 10x10 hole = 800 mm^2 * 40 = 32000; inner cavity 26x26 minus 14x14 = 480 mm^2 * 38 = 18240 -> 13760 mm^3
  assert.ok(close(brepMassProperties(hsOut, 1).volume, 13760, 1e-6));

  // Swept box opening a side face
  const sideSweep = [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [-10, -10], max: [10, 10] },
    { id: 'sw', kind: 'sweep', sketch: 's', path: [{ kind: 'straight', length: 40 }] },
    { id: 'sh', kind: 'shell', target: 'sw', thickness: 2, open: ['sw.s0.side0'] },
  ];
  const ssOut = evalLast(sideSweep).brep;
  assert.equal(checkBrep(ssOut, { strict: true }).valid, true);
  // 20*20*40 - 16*18*36 = 16000 - 10368 = 5632 mm^3
  assert.ok(close(brepMassProperties(ssOut, 1).volume, 5632, 1e-6));

  // 90-degree bent swept elbow opening a side face
  const elbowSide = [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [-10, -10], max: [10, 10] },
    { id: 'sw', kind: 'sweep', sketch: 's', path: [{ kind: 'straight', length: 20 }, { kind: 'bend', radius: 25, angle: 90, toward: 'x' }, { kind: 'straight', length: 20 }] },
    { id: 'sh', kind: 'shell', target: 'sw', thickness: 2, open: ['sw.s0.side0'] },
  ];
  const esOut = evalLast(elbowSide).brep;
  assert.equal(checkBrep(esOut, { strict: true }).valid, true);
});

test('S3 & S4: upright curved side-wall openings, stepped ledges, and chained fillets shell cleanly', () => {
  // Cylinder extrusion opening one curved side wall
  const openCylWall = [
    { id: 'c', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 15 },
    { id: 'e', kind: 'extrude', sketch: 'c', height: 30 },
    { id: 'sh', kind: 'shell', target: 'e', thickness: 2, open: ['e.side0#1'] },
  ];
  const ocOut = evalLast(openCylWall).brep;
  assert.equal(checkBrep(ocOut, { strict: true }).valid, true);

  // Chained fillets (vertical edge then bottom edge) followed by open-top shell
  const chained = [
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'e', kind: 'extrude', sketch: 's', height: 20 },
    { id: 'f1', kind: 'fillet', target: 'e', edges: ['e.side0|e.side1'], radius: 4 },
    { id: 'f2', kind: 'fillet', target: 'f1', edges: ['e.bottom|e.side0'], radius: 2 },
    { id: 'sh', kind: 'shell', target: 'f2', thickness: 1.5, open: ['e.top'] },
  ];
  const chOut = evalLast(chained).brep;
  assert.equal(checkBrep(chOut, { strict: true }).valid, true);
});

test('F2: 12-edge box fillet (8 spherical corners) matches exact analytical volume and strict topology', () => {
  const r = 2;
  const box12 = [
    { id: 'p', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'b', kind: 'extrude', sketch: 'p', height: 20 },
    {
      id: 'f', kind: 'fillet', target: 'b', radius: r,
      edges: [
        'b.bottom|b.side0', 'b.bottom|b.side1', 'b.bottom|b.side2', 'b.bottom|b.side3',
        'b.side0|b.top', 'b.side1|b.top', 'b.side2|b.top', 'b.side3|b.top',
        'b.side0|b.side1', 'b.side1|b.side2', 'b.side2|b.side3', 'b.side0|b.side3',
      ],
    },
  ];
  const out = evalLast(box12).brep;
  const chk = checkBrep(out, { strict: true });
  assert.equal(chk.valid, true, chk.issues.join('\n'));
  assert.equal(chk.counts.faces, 34);
  assert.equal(chk.counts.edges, 72);
  assert.equal(chk.counts.vertices, 40);
  // Exact analytical volume of a 40x30x20 Minkowski-rounded box with radius r=2:
  // V = (40-2r)(30-2r)(20-2r) + 2r((40-2r)(30-2r)+(40-2r)(20-2r)+(30-2r)(20-2r)) + pi*r^2*((40-2r)+(30-2r)+(20-2r)) + 4/3*pi*r^3
  const a = 40 - 2 * r, b = 30 - 2 * r, c = 20 - 2 * r;
  const expected = a * b * c + 2 * r * (a * b + a * c + b * c) + Math.PI * r * r * (a + b + c) + (4 / 3) * Math.PI * r * r * r;
  assert.ok(close(brepMassProperties(out, 1).volume, expected, 1e-8));
});
