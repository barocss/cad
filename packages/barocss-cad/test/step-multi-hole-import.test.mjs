import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepMassProperties,
  checkBrep,
  exportStep,
  extrudeProfileWithHoles,
  importStep,
} from '../dist/index.js';
import { extrudedSideStep, pocketedCylinderStep, revolvedProfileStep } from './step-fixtures.mjs';

function stepWriter() {
  const lines = [];
  let n = 0;
  const e = s => { lines.push(`#${++n}=${s};`); return `#${n}`; };
  const r = x => { const s = String(Object.is(x, -0) ? 0 : x); return /[.e]/i.test(s) ? s.replace('e', 'E') : s + '.'; };
  const pt = p => e(`CARTESIAN_POINT('',(${p.map(r).join(',')}))`);
  const dir = d => e(`DIRECTION('',(${d.map(r).join(',')}))`);
  const ax = (o, z = [0, 0, 1], x = [1, 0, 0]) => e(`AXIS2_PLACEMENT_3D('',${pt(o)},${dir(z)},${dir(x)})`);
  const vtx = p => e(`VERTEX_POINT('',${pt(p)})`);
  const line = (p, d) => e(`LINE('',${pt(p)},${e(`VECTOR('',${dir(d)},1.)`)})`);
  const edge = (a, b, curve, same = true) => e(`EDGE_CURVE('',${a},${b},${curve},${same ? '.T.' : '.F.'})`);
  const oe = (ed, fwd) => e(`ORIENTED_EDGE('',*,*,${ed},${fwd ? '.T.' : '.F.'})`);
  const loop = (...oes) => e(`EDGE_LOOP('',(${oes.join(',')}))`);
  const face = (bounds, surface, same, name = '') => e(`ADVANCED_FACE('${name}',(${bounds.join(',')}),${surface},${same ? '.T.' : '.F.'})`);
  const outer = l => e(`FACE_OUTER_BOUND('',${l},.T.)`);
  const inner = l => e(`FACE_BOUND('',${l},.T.)`);
  const finish = (faces, name) => {
    const shell = e(`CLOSED_SHELL('',(${faces.join(',')}))`);
    const solid = e(`MANIFOLD_SOLID_BREP('${name}',${shell})`);
    const length = e(`(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))`);
    const ctx = e(`(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT((${length}))REPRESENTATION_CONTEXT('',''))`);
    e(`ADVANCED_BREP_SHAPE_REPRESENTATION('',(${solid}),${ctx})`);
    return [
      'ISO-10303-21;', 'HEADER;', "FILE_DESCRIPTION((''),'2;1');",
      `FILE_NAME('${name}.stp','',(''),(''),'','','');`,
      "FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));", 'ENDSEC;', 'DATA;',
      ...lines, 'ENDSEC;', 'END-ISO-10303-21;', '',
    ].join('\n');
  };
  return { e, pt, dir, ax, vtx, line, edge, oe, loop, face, outer, inner, finish };
}

/** OCCT-style multi-hole plate with CYLINDRICAL_SURFACE walls, SEAM_CURVE edges, and closed CIRCLE edges. */
function analyticMultiHolePlateStep(cols, rows, pitch = 10, rad = 2, h = 6) {
  const w = stepWriter();
  const a = (cols + 1) * pitch, b = (rows + 1) * pitch;
  const P = (x, y, z) => w.vtx([x, y, z]);
  const V = [P(0, 0, 0), P(a, 0, 0), P(a, b, 0), P(0, b, 0), P(0, 0, h), P(a, 0, h), P(a, b, h), P(0, b, h)];
  const C = [[0, 0, 0], [a, 0, 0], [a, b, 0], [0, b, 0], [0, 0, h], [a, 0, h], [a, b, h], [0, b, h]];
  const L = (i, j) => w.edge(V[i], V[j], w.line(C[i], C[j].map((x, k) => x - C[i][k]).map((x, _, d) => x / Math.hypot(...d))));
  const bot = [L(0, 1), L(1, 2), L(2, 3), L(3, 0)], top = [L(4, 5), L(5, 6), L(6, 7), L(7, 4)], up = [L(0, 4), L(1, 5), L(2, 6), L(3, 7)];
  const plane = (o, z, x) => w.e(`PLANE('',${w.ax(o, z, x)})`);

  const bottomBounds = [w.outer(w.loop(w.oe(bot[0], false), w.oe(bot[3], false), w.oe(bot[2], false), w.oe(bot[1], false)))];
  const topBounds = [w.outer(w.loop(w.oe(top[0], true), w.oe(top[1], true), w.oe(top[2], true), w.oe(top[3], true)))];
  const holeFaces = [];
  const expectedNames = ['bottom', 'top', 'front', 'right', 'back', 'left'];

  for (let iy = 0; iy < rows; iy++) {
    for (let ix = 0; ix < cols; ix++) {
      const cx = (ix + 1) * pitch, cy = (iy + 1) * pitch;
      const hv0 = w.vtx([cx + rad, cy, 0]), hv1 = w.vtx([cx + rad, cy, h]);
      const hc0 = w.edge(hv0, hv0, w.e(`CIRCLE('',${w.ax([cx, cy, 0])},${rad}.)`));
      const hc1 = w.edge(hv1, hv1, w.e(`CIRCLE('',${w.ax([cx, cy, h])},${rad}.)`));
      const seam = w.edge(hv0, hv1, w.e(`SEAM_CURVE('',${w.line([cx + rad, cy, 0], [0, 0, 1])},(),.PCURVE_S1.)`));
      bottomBounds.push(w.inner(w.loop(w.oe(hc0, true))));
      topBounds.push(w.inner(w.loop(w.oe(hc1, false))));
      const name = `hole_${iy}_${ix}`;
      expectedNames.push(`${name}#1`, `${name}#2`);
      holeFaces.push(
        w.face(
          [w.outer(w.loop(w.oe(hc0, false), w.oe(seam, true), w.oe(hc1, true), w.oe(seam, false)))],
          w.e(`CYLINDRICAL_SURFACE('',${w.ax([cx, cy, 0])},${rad}.)`),
          false,
          name,
        ),
      );
    }
  }

  const faces = [
    w.face(bottomBounds, plane([0, 0, 0], [0, 0, -1], [1, 0, 0]), true, 'bottom'),
    w.face(topBounds, plane([0, 0, h], [0, 0, 1], [1, 0, 0]), true, 'top'),
    w.face([w.outer(w.loop(w.oe(bot[0], true), w.oe(up[1], true), w.oe(top[0], false), w.oe(up[0], false)))], plane([0, 0, 0], [0, -1, 0], [1, 0, 0]), true, 'front'),
    w.face([w.outer(w.loop(w.oe(bot[1], true), w.oe(up[2], true), w.oe(top[1], false), w.oe(up[1], false)))], plane([a, 0, 0], [1, 0, 0], [0, 1, 0]), true, 'right'),
    w.face([w.outer(w.loop(w.oe(bot[2], true), w.oe(up[3], true), w.oe(top[2], false), w.oe(up[2], false)))], plane([a, b, 0], [0, 1, 0], [-1, 0, 0]), true, 'back'),
    w.face([w.outer(w.loop(w.oe(bot[3], true), w.oe(up[0], true), w.oe(top[3], false), w.oe(up[3], false)))], plane([0, b, 0], [-1, 0, 0], [0, -1, 0]), true, 'left'),
    ...holeFaces,
  ];
  return { step: w.finish(faces, `plate_${cols}x${rows}`), a, b, h, rad, holeCount: cols * rows, expectedNames };
}

test('multi-hole analytic STEP import preserves validity, face order, counts, volume, and centroid', () => {
  for (const [cols, rows] of [[10, 5], [12, 10]]) {
    const { step, a, b, h, rad, holeCount, expectedNames } = analyticMultiHolePlateStep(cols, rows);
    const imported = importStep(step);
    const report = checkBrep(imported);
    assert.equal(report.valid, true, `${cols}x${rows}: ${report.issues.join('; ')}`);

    // Exact topology counts after splitting every periodic cylindrical hole and closed circle edge.
    assert.equal(imported.faces.length, 6 + 2 * holeCount);
    assert.equal(imported.edges.length, 12 + 6 * holeCount);
    assert.equal(imported.vertices.length, 8 + 4 * holeCount);
    assert.equal(imported.loops.length, 6 + 4 * holeCount);
    assert.equal(imported.coedges.length, 24 + 12 * holeCount);
    assert.ok(imported.edges.every(e => e.vertices[0] !== e.vertices[1]), 'no closed edges remain');

    // Exact shell face order is preserved after batched periodic face replacement.
    assert.deepEqual(imported.faces.map(f => f.name), expectedNames);

    // Volume and centroid match exact analytical values.
    const expectedVol = (a * b - holeCount * Math.PI * rad * rad) * h;
    const expectedCentroid = [a / 2, b / 2, h / 2];
    const mass = brepMassProperties(imported, 1, { segmentsPerQuarter: 32 });
    assert.ok(Math.abs(mass.volume - expectedVol) <= 1e-4 * expectedVol, `volume ${mass.volume} vs ${expectedVol}`);
    for (let k = 0; k < 3; k++) {
      assert.ok(Math.abs(mass.centroid[k] - expectedCentroid[k]) <= 1e-6, `centroid[${k}] ${mass.centroid[k]} vs ${expectedCentroid[k]}`);
    }
  }
});

test('multi-hole STEP export -> import round-trip preserves exact topology, volume, and centroid', () => {
  const cols = 10, rows = 5, pitch = 10, rad = 2, h = 6;
  const a = (cols + 1) * pitch, b = (rows + 1) * pitch;
  const outer = [[0, 0], [a, 0], [a, b], [0, b]].map(p => ({ kind: 'line', start: p }));
  const holes = [];
  for (let iy = 0; iy < rows; iy++) {
    for (let ix = 0; ix < cols; ix++) {
      const cx = (ix + 1) * pitch, cy = (iy + 1) * pitch;
      holes.push([{ kind: 'arc', start: [cx + rad, cy], center: [cx, cy], direction: 'ccw' }]);
    }
  }
  const source = extrudeProfileWithHoles({ outer, holes, height: h });
  const step = exportStep(source, { name: 'multi-hole-plate', validationProperties: false });
  const imported = importStep(step);
  const report = checkBrep(imported);
  assert.equal(report.valid, true, report.issues.join('; '));

  assert.equal(imported.faces.length, source.faces.length);
  assert.equal(imported.edges.length, source.edges.length);
  assert.equal(imported.vertices.length, source.vertices.length);
  assert.equal(imported.loops.length, source.loops.length);
  assert.equal(imported.coedges.length, source.coedges.length);

  const srcMass = brepMassProperties(source, 1, { segmentsPerQuarter: 32 });
  const impMass = brepMassProperties(imported, 1, { segmentsPerQuarter: 32 });
  assert.ok(Math.abs(impMass.volume - srcMass.volume) <= 1e-9 * srcMass.volume, `${impMass.volume} vs ${srcMass.volume}`);
  for (let k = 0; k < 3; k++) {
    assert.ok(Math.abs(impMass.centroid[k] - srcMass.centroid[k]) <= 1e-9, `centroid[${k}]: ${impMass.centroid[k]} vs ${srcMass.centroid[k]}`);
  }
});

test('periodic faces with inner holes and swept surfaces remain exact after edgeToLoops and golden-section changes', () => {
  const pocketed = importStep(pocketedCylinderStep());
  assert.equal(checkBrep(pocketed).valid, true);
  assert.deepEqual(pocketed.faces.map(f => f.name).sort(), ['bottom', 'ceiling', 'floor', 'pocket', 'side a', 'side b', 'top', 'wall#1', 'wall#2']);
  const pocketMass = brepMassProperties(pocketed, 1, { segmentsPerQuarter: 48 });
  const expectedPocketVol = 250 * Math.PI - (Math.PI / 6) * 16 * 2;
  assert.ok(Math.abs(pocketMass.volume - expectedPocketVol) <= 5e-4 * expectedPocketVol);

  const extruded = importStep(extrudedSideStep());
  assert.equal(checkBrep(extruded).valid, true);
  const extMass = brepMassProperties(extruded, 1, { segmentsPerQuarter: 48 });
  const expectedExtVol = (80 + 40 / 3) * 5;
  assert.ok(Math.abs(extMass.volume - expectedExtVol) <= 5e-4 * expectedExtVol);

  const revolved = importStep(revolvedProfileStep());
  assert.equal(checkBrep(revolved).valid, true);
  assert.deepEqual(revolved.faces.map(f => f.name).sort(), ['bottom', 'top', 'wall#1', 'wall#2']);
  const revMass = brepMassProperties(revolved, 1, { segmentsPerQuarter: 48 });
  const expectedRevVol = 133.2 * Math.PI;
  assert.ok(Math.abs(revMass.volume - expectedRevVol) <= 5e-4 * expectedRevVol);
});
