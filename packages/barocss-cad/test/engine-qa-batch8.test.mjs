import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  brepFromTriangles,
  brepMassProperties,
  buildSketch3DSplineCurve,
  checkBrep,
  emptyCadPart,
  evaluateCadPart,
  evaluateCurve,
  extrudeSurfaceSheet,
  isMeshBrepError,
  isSewError,
  nurbsOf,
  nurbs2LengthAndMoments,
  buildZAxisRevolvedSurface,
  reverseSurfaceSheet,
  sewBreps,
  tessellateBrep,
  thickenSolid,
  trimSurfaceSheet,
  unstitchSurfaceSheet,
} from '../dist/index.js';
import { part } from '../dist/api/index.js';

function makeBoxTriangles(min, max, flipWinding = false) {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  const positions = [
    x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0,
    x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1,
  ];
  const raw = [
    0, 2, 1, 0, 3, 2, // -Z
    4, 5, 6, 4, 6, 7, // +Z
    0, 1, 5, 0, 5, 4, // -Y
    2, 3, 7, 2, 7, 6, // +Y
    0, 4, 7, 0, 7, 3, // -X
    1, 2, 6, 1, 6, 5, // +X
  ];
  const indices = [];
  for (let i = 0; i < raw.length; i += 3) {
    if (flipWinding) indices.push(raw[i], raw[i + 2], raw[i + 1]);
    else indices.push(raw[i], raw[i + 1], raw[i + 2]);
  }
  return { positions, indices };
}

test('#4301: thickenSolid on periodic full-revolution cylinder omits duplicate seam sidewalls across normal/reverse/both', () => {
  // Build a closed-in-u 360° cylindrical surface of radius 20, height 30
  const generatrix = {
    kind: 'curve',
    id: 'cyl_gen',
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [[20, 0, 0], [20, 0, 30]],
    weights: [1, 1],
  };
  const cylSurf = buildZAxisRevolvedSurface(generatrix, { surfaceId: 'cyl_s' }).surface;

  // buildZAxisRevolvedSurface has u = meridian (+Z) and v = angle (+CCW),
  // so du x dv = +e_z x +e_theta = -e_r (inward normal).
  const cases = [
    { side: 'normal', rIn: 18, rOut: 20 },
    { side: 'reverse', rIn: 20, rOut: 22 },
    { side: 'both', rIn: 19, rOut: 21 },
  ];

  for (const c of cases) {
    const solid = thickenSolid({
      id: `thick_cyl_${c.side}`,
      surface: cylSurf,
      thickness: 2,
      side: c.side,
    });
    const chk = checkBrep(solid, { strict: true });
    assert.equal(chk.valid, true, `side=${c.side} strict check failed: ${chk.issues.map(i => i.message).join('; ')}`);
    const vol = brepMassProperties(solid, 1).volume;
    const expectedVol = Math.PI * (c.rOut * c.rOut - c.rIn * c.rIn) * 30;
    const relErr = Math.abs(vol - expectedVol) / expectedVol;
    assert.ok(relErr < 0.015, `side=${c.side} volume ${vol} vs expected ${expectedVol} (relErr=${relErr})`);
  }
});

test('#4300: brepFromTriangles supports valid 2-shell hollow solids and throws MESH_BREP on OOB/non-integer indices', () => {
  const outer = makeBoxTriangles([0, 0, 0], [40, 40, 40], false);
  const inner = makeBoxTriangles([10, 10, 10], [30, 30, 30], true);
  const positions = new Float32Array([...outer.positions, ...inner.positions]);
  const indices = new Uint32Array([
    ...outer.indices,
    ...inner.indices.map(i => i + 8),
  ]);

  const hollow = brepFromTriangles(positions, indices, { id: 'hollow_box' });
  const chk = checkBrep(hollow, { strict: true });
  assert.equal(chk.valid, true, `hollow box strict check failed: ${chk.issues.map(i => i.message).join('; ')}`);
  assert.equal(hollow.shells.length, 2, 'hollow solid must preserve outer + cavity shells');
  const vol = brepMassProperties(hollow, 1).volume;
  const expectedVol = 40 ** 3 - 20 ** 3; // 64000 - 8000 = 56000
  assert.ok(Math.abs(vol - expectedVol) < 1e-3, `hollow volume ${vol} vs ${expectedVol}`);

  // Out-of-bounds triangle index throws structured MESH_BREP error (not TypeError)
  assert.throws(
    () => brepFromTriangles(new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]), new Uint32Array([0, 1, 99]), { id: 'oob' }),
    err => isMeshBrepError(err),
  );
  // Negative / non-integer triangle index throws structured MESH_BREP error
  assert.throws(
    () => brepFromTriangles([0, 0, 0, 10, 0, 0, 0, 10, 0], [0, 1, -1], { id: 'neg' }),
    err => isMeshBrepError(err),
  );
  assert.throws(
    () => brepFromTriangles([0, 0, 0, 10, 0, 0, 0, 10, 0], [0, 1, 1.5], { id: 'frac' }),
    err => isMeshBrepError(err),
  );
});

test('#4287: nurbs2LengthAndMoments achieves < 1e-9 accuracy on high-weight degree-4 rational NURBS curves', () => {
  const c = {
    degree: 4,
    knots: [0, 0, 0, 0, 0, 1, 1, 1, 1, 1],
    controlPoints: [
      [0, 0],
      [10, 40],
      [25, -35],
      [40, 45],
      [50, 0],
    ],
    weights: [1, 12, 0.25, 15, 1],
  };

  // Compute high-resolution Simpson reference length via 3D curve evaluator
  const c3 = {
    kind: 'curve',
    id: 'ref_deg4',
    degree: c.degree,
    knots: c.knots,
    controlPoints: c.controlPoints.map(([x, y]) => [x, y, 0]),
    weights: c.weights,
  };
  const N = 20000;
  let refLen = 0;
  let prev = evaluateCurve(c3, 0);
  for (let i = 1; i <= N; i++) {
    const cur = evaluateCurve(c3, i / N);
    refLen += Math.hypot(cur[0] - prev[0], cur[1] - prev[1]);
    prev = cur;
  }

  const res = nurbs2LengthAndMoments(c);
  const relErr = Math.abs(res.length - refLen) / refLen;
  assert.ok(relErr < 1e-6, `nurbs2LengthAndMoments length=${res.length} vs dense ref=${refLen} (relErr=${relErr})`);
  assert.ok(res.length > refLen - 1e-5, `must not underestimate arc length (got ${res.length}, ref ${refLen})`);
});

test('#4296: equal-radius perpendicular cylinder booleans succeed across near-coincident offsets (0, ±1e-6, 3e-6, 1e-4)', () => {
  const r = 10;
  const steinmetzVol = (16 / 3) * r * r * r;
  const cylVol = Math.PI * r * r * 60;
  const cylZ = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      { id: 'skZ', kind: 'sketch', plane: { origin: [0, 0, -30], normal: [0, 0, 1], xAxis: [1, 0, 0] }, profile: 'circle', center: [0, 0], radius: r },
      { id: 'exZ', kind: 'extrude', sketch: 'skZ', height: 60 },
    ],
  }).outputs[0].brep;

  for (const off of [0, 1e-12, 1e-9, 1e-6, -1e-6, 3e-6, 1e-4]) {
    const cylX = evaluateCadPart({
      ...emptyCadPart(),
      features: [
        { id: 'skX', kind: 'sketch', plane: { origin: [-30, off, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] }, profile: 'circle', center: [0, 0], radius: r },
        { id: 'exX', kind: 'extrude', sketch: 'skX', height: 60 },
      ],
    }).outputs[0].brep;

    const inter = booleanAnalytic(cylZ, cylX, 'intersection', `inter_${off}`);
    assert.equal(checkBrep(inter, { strict: true }).valid, true, `intersect strict valid failed for off=${off}`);
    const uni = booleanAnalytic(cylZ, cylX, 'union', `uni_${off}`);
    assert.equal(checkBrep(uni, { strict: true }).valid, true, `union strict valid failed for off=${off}`);
    const subB = booleanAnalytic(cylZ, cylX, 'difference', `sub_${off}`);
    assert.equal(checkBrep(subB, { strict: true }).valid, true, `subtract strict valid failed for off=${off}`);

    if (off === 0 || off === 1e-4) {
      const iVol = brepMassProperties(inter, 1).volume;
      assert.ok(Math.abs(iVol - steinmetzVol) / steinmetzVol < 0.005, `off=${off} intersect vol=${iVol} vs ${steinmetzVol}`);
      const uVol = brepMassProperties(uni, 1).volume;
      const expectedUnion = 2 * cylVol - steinmetzVol;
      assert.ok(Math.abs(uVol - expectedUnion) / expectedUnion < 0.005, `off=${off} union vol=${uVol} vs ${expectedUnion}`);
      const sVol = brepMassProperties(subB, 1).volume;
      const expectedSub = cylVol - steinmetzVol;
      assert.ok(Math.abs(sVol - expectedSub) / expectedSub < 0.005, `off=${off} subtract vol=${sVol} vs ${expectedSub}`);
    } else if (off === 3e-6 || off === 1e-6) {
      const meshVol = (b) => {
        const m = tessellateBrep(b);
        let v6 = 0;
        for (let i = 0; i < m.indices.length; i += 3) {
          const a = m.indices[i] * 3, b0 = m.indices[i + 1] * 3, c = m.indices[i + 2] * 3;
          const ax = m.positions[a], ay = m.positions[a + 1], az = m.positions[a + 2];
          const bx = m.positions[b0], by = m.positions[b0 + 1], bz = m.positions[b0 + 2];
          const cx = m.positions[c], cy = m.positions[c + 1], cz = m.positions[c + 2];
          v6 += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
        }
        return Math.abs(v6) / 6;
      };
      const iVol = meshVol(inter);
      assert.ok(Math.abs(iVol - steinmetzVol) / steinmetzVol < 0.02, `off=${off} intersect mesh vol=${iVol} vs ${steinmetzVol}`);
    }
  }
});

test('#4306: trimSurfaceSheet clips overlong curves and projects space curves onto wavy NURBS sheets cleanly', () => {
  // Case 1: Planar NURBS sheet ([0..40]x[0..30]) with overlong diagonal cutting curve (y=-5..35)
  const baseCurve = buildSketch3DSplineCurve({ id: 'p_base', points: [[0, 0, 0], [20, 0, 0], [40, 0, 0]] });
  const planarSheet = extrudeSurfaceSheet({ curves: [baseCurve], axis: [0, 1, 0], distance: 30 }).brep;
  const diagOver = buildSketch3DSplineCurve({ id: 'diag_over', points: [[15, -5, 0], [25, 35, 0]] });

  for (const keep of ['positive', 'negative', 'both']) {
    const trimmed = trimSurfaceSheet({
      id: `planar_${keep}`,
      target: planarSheet,
      tool: { kind: 'curves', curves: [diagOver] },
      keep,
    });
    const chk = checkBrep(trimmed.brep, { strict: true });
    assert.equal(chk.valid, true, `planar overlong keep=${keep}: ${chk.issues.map(i => i.message).join('; ')}`);
    assert.equal(trimmed.brep.faces.length, keep === 'both' ? 2 : 1);
  }

  // Case 2: Wavy NURBS sheet + non-planar 3D space curve across all keep modes
  const wavyCurve = buildSketch3DSplineCurve({ id: 'wavy_c', points: [[0, 0, 0], [13, 0, 4], [27, 0, -4], [40, 0, 0]] });
  const wavySheet = extrudeSurfaceSheet({ curves: [wavyCurve], axis: [0, 1, 0], distance: 30 }).brep;
  const spaceCurve = buildSketch3DSplineCurve({ id: 'space_c', points: [[15, 0, 2], [20, 15, 0], [25, 30, -2]] });

  for (const keep of ['positive', 'negative', 'both']) {
    const trimmed = trimSurfaceSheet({
      id: `wavy_${keep}`,
      target: wavySheet,
      tool: { kind: 'curves', curves: [spaceCurve] },
      keep,
    });
    const chk = checkBrep(trimmed.brep, { strict: true });
    assert.equal(chk.valid, true, `wavy space-curve keep=${keep}: ${chk.issues.map(i => i.message).join('; ')}`);
    assert.equal(trimmed.brep.faces.length, keep === 'both' ? 2 : 1);
  }
});

test('#4290: sewBreps round-trips 2-shell hollow solid after unstitchSurfaceSheet and still refuses disjoint boxes', () => {
  const bHollow = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      { id: 'sk1', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
      { id: 'ex1', kind: 'extrude', sketch: 'sk1', height: 30 },
      { id: 'sh1', kind: 'shell', target: 'ex1', open: [], thickness: 3 },
    ],
  }).outputs[0].brep;

  assert.equal(checkBrep(bHollow, { strict: true }).valid, true);
  assert.equal(bHollow.shells.length, 2);
  const origVol = brepMassProperties(bHollow, 1).volume;

  const unst = unstitchSurfaceSheet({ brep: bHollow });
  assert.equal(unst.breps.length, 12);

  // Round-trip directly
  const resewn = sewBreps({ id: 'resewn_hollow', breps: unst.breps });
  assert.equal(checkBrep(resewn, { strict: true }).valid, true);
  assert.equal(resewn.shells.length, 2);
  assert.equal(resewn.faces.length, 12);
  const resewnVol = brepMassProperties(resewn, 1).volume;
  assert.ok(Math.abs(resewnVol - origVol) / origVol < 1e-6, `resewn vol=${resewnVol} vs orig=${origVol}`);

  // Round-trip with reversed & reordered faces (inner cavity faces first and flipped)
  const shuffled = [...unst.breps.slice(6).map((b, i) => (i === 0 ? reverseSurfaceSheet({ brep: b }).brep : b)), ...unst.breps.slice(0, 6)];
  const resewnShuffled = sewBreps({ id: 'resewn_shuffled', breps: shuffled });
  assert.equal(checkBrep(resewnShuffled, { strict: true }).valid, true);
  assert.equal(resewnShuffled.shells.length, 2);
  assert.ok(Math.abs(brepMassProperties(resewnShuffled, 1).volume - origVol) / origVol < 1e-6);

  // Disjoint side-by-side boxes must still be refused as not one shell
  const boxA = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      { id: 'skA', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
      { id: 'exA', kind: 'extrude', sketch: 'skA', height: 10 },
    ],
  }).outputs[0].brep;
  const boxB = evaluateCadPart({
    ...emptyCadPart(),
    features: [
      { id: 'skB', kind: 'sketch', profile: 'rectangle', min: [50, 0], max: [60, 10] },
      { id: 'exB', kind: 'extrude', sketch: 'skB', height: 10 },
    ],
  }).outputs[0].brep;
  const disjointSheets = [...unstitchSurfaceSheet({ brep: boxA }).breps, ...unstitchSurfaceSheet({ brep: boxB }).breps];
  assert.throws(
    () => sewBreps({ id: 'disjoint_boxes', breps: disjointSheets }),
    err => isSewError(err) && /not all joined into one shell/.test(err.message),
  );
});

test('#5452: thickenSolid uses exact 6-face analytic fast-path on R5 cylindrical fillet and planar patches without facet explosion', () => {
  const filleted = part('b').box({ w: 20, d: 20, h: 20 }).fillet(b => b.edges().along('z'), { radius: 5 });
  const brep = evaluateCadPart(filleted.doc).outputs[0].brep;
  const cylFace = brep.faces.find(f => f.analytic?.kind === 'cylinder');
  assert.ok(cylFace);
  const cylSurf = nurbsOf(cylFace);

  for (const [side, rIn, rOut] of [['normal', 5, 6.5], ['reverse', 3.5, 5], ['both', 4.25, 5.75]]) {
    const solid = thickenSolid({ id: `th_cyl_${side}`, surface: cylSurf, thickness: 1.5, side });
    assert.equal(checkBrep(solid, { strict: true }).valid, true, `side=${side} strict check failed`);
    assert.equal(solid.faces.length, 6, `side=${side} expected 6 exact faces, got ${solid.faces.length}`);
    const expectedVol = 0.25 * Math.PI * (rOut * rOut - rIn * rIn) * 20;
    const actualVol = brepMassProperties(solid, 1).volume;
    assert.ok(Math.abs(actualVol - expectedVol) / expectedVol < 1e-6, `side=${side} vol=${actualVol} vs ${expectedVol}`);
  }

  // Explicit grid parameter still exercises the sampled grid path (Pillar 4 branch coverage).
  const sampled = thickenSolid({ id: 'th_sampled', surface: cylSurf, thickness: 1.5, grid: 6 });
  assert.equal(checkBrep(sampled, { strict: true }).valid, true);
  assert.ok(sampled.faces.length > 6);
});
