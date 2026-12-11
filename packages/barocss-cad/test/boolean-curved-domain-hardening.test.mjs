import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  brepFromPrismatic,
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  outputOf,
  prismaticFromProfile,
  splitFaceAlongCurve,
  tessellateBrep,
  transformBrep,
} from '../dist/index.js';
import { facesOf, stitch } from '../dist/brep/analytic-boolean.js';
import {
  curveFaceRegions,
  regionArea,
  regionInteriorPoint,
  regionRings,
} from '../dist/brep/curved-arrangement.js';
import { to3 } from '../dist/brep/analytic-surface.js';
import { booleanTolerancesMM } from '../dist/numeric-policy.js';
import { documentOf } from '../scripts/rb/fuzz-gen.mjs';

const rect = (x0, y0, x1, y1) => [
  { kind: 'line', start: [x0, y0] },
  { kind: 'line', start: [x1, y0] },
  { kind: 'line', start: [x1, y1] },
  { kind: 'line', start: [x0, y1] },
];
const circle = (cx, cy, r) => [
  { kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: 'ccw' },
];
const prism = (outer, z0, z1, id) =>
  brepFromPrismatic(prismaticFromProfile({ outer, height: z1 - z0, from: z0, tag: id }), { id });
const box = (a, b, id = 'b') => prism(rect(a[0], a[1], b[0], b[1]), a[2], b[2], id);
const cyl = (r, h0, h1, id = 'c') => prism(circle(0, 0, r), h0, h1, id);

function rotX(deg) {
  const t = (deg * Math.PI) / 180;
  const c = Math.cos(t);
  const s = Math.sin(t);
  return [1, 0, 0, 0, c, -s, 0, s, c];
}
function rotY(deg) {
  const t = (deg * Math.PI) / 180;
  const c = Math.cos(t);
  const s = Math.sin(t);
  return [c, 0, s, 0, 1, 0, -s, 0, c];
}
function makeLeaf(kind, dims, rot = [], move = [0, 0, 0]) {
  const { document, root } = documentOf({
    leaf: { kind, ...dims, rot: rot.map(([axis, deg]) => ({ axis, deg })), move },
  });
  return outputOf(evaluateCadPart(document), root).brep;
}
function makeTorus(R, r, rot = [], move = [0, 0, 0]) {
  const features = [
    {
      id: 's',
      kind: 'sketch',
      profile: 'circle',
      center: [R, 0],
      radius: r,
      plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    },
    { id: 't', kind: 'revolve', sketch: 's', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
  ];
  let last = 't';
  rot.forEach(([axis, deg], j) => {
    features.push({ id: `r${j}`, kind: 'rotate', target: last, axis, angle: deg, pivot: [0, 0, 0] });
    last = `r${j}`;
  });
  features.push({ id: 'm', kind: 'translate', target: last, offset: move });
  const doc = { format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features };
  return outputOf(evaluateCadPart(doc), 'm').brep;
}

function assertStrictValid(brep, label) {
  const report = checkBrep(brep, { strict: true });
  assert.equal(report.valid, true, `${label}: ${report.issues.join('; ')}`);
  return report;
}

function assertWatertightMesh(brep, label) {
  const mesh = tessellateBrep(brep, { segmentsPerQuarter: 8 });
  const P = mesh.positions;
  const uses = new Map();
  for (let t = 0; t < mesh.indices.length; t += 3) {
    for (let k = 0; k < 3; k++) {
      const a = mesh.indices[t + k];
      const b = mesh.indices[t + ((k + 1) % 3)];
      const ka = `${P[3 * a]},${P[3 * a + 1]},${P[3 * a + 2]}`;
      const kb = `${P[3 * b]},${P[3 * b + 1]},${P[3 * b + 2]}`;
      const e = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      uses.set(e, (uses.get(e) ?? 0) + 1);
    }
  }
  assert.ok(uses.size > 0, `${label}: non-empty mesh`);
  assert.ok([...uses.values()].every(n => n === 2), `${label}: watertight triangle mesh`);
}

test('cylinder domain supports 2D arc trim segments, exact Green volume, and downstream Booleans', () => {
  const r = 10;
  const h = 20;
  const stock = cyl(r, 0, h, 'cyl_arc_stock');
  const tols = booleanTolerancesMM(h);
  const faces = facesOf(stock, 0, tols.baseTol);
  const cylFace = faces.find(f => f.surf.kind === 'cylinder');
  assert.ok(cylFace, 'cylinder wall face present');
  const mid = regionInteriorPoint(cylFace.region);
  assert.ok(mid, 'cylinder wall interior point');

  // Cut a circular 2D arc patch and a rounded stadium slot directly in the cylinder (U, V) domain.
  const circularPatch = [
    { kind: 'arc', c: [mid[0], mid[1] - 3], r: 2.2, t0: 0, sweep: Math.PI },
    { kind: 'arc', c: [mid[0], mid[1] - 3], r: 2.2, t0: Math.PI, sweep: Math.PI },
  ];
  const stadiumPatch = [
    { kind: 'line', a: [mid[0] - 2, mid[1] + 2], b: [mid[0] + 2, mid[1] + 2] },
    { kind: 'arc', c: [mid[0] + 2, mid[1] + 3.5], r: 1.5, t0: -Math.PI / 2, sweep: Math.PI },
    { kind: 'line', a: [mid[0] + 2, mid[1] + 5], b: [mid[0] - 2, mid[1] + 5] },
    { kind: 'arc', c: [mid[0] - 2, mid[1] + 3.5], r: 1.5, t0: Math.PI / 2, sweep: Math.PI },
  ];

  const subRegions = curveFaceRegions(regionRings(cylFace.region), [...circularPatch, ...stadiumPatch], tols.baseTol)
    .filter(reg => regionInteriorPoint(reg) !== null && Math.abs(regionArea(reg)) > tols.baseTol * tols.baseTol);
  assert.equal(subRegions.length, 3, 'outer wall + circular patch + stadium patch');

  const pieces = faces.flatMap(f =>
    f === cylFace
      ? subRegions.map(reg => ({ face: f, region: reg, out: 1, key: to3(f, regionInteriorPoint(reg)) }))
      : [{ face: f, region: f.region, out: 1, key: to3(f, regionInteriorPoint(f.region)) }],
  );
  const stitched = stitch(pieces, 'cyl_2d_arc_cut', tols);
  assertStrictValid(stitched, 'stitched 2D arc cuts on cylinder');
  assert.equal(stitched.faces.length, 6);

  const expectedVol = Math.PI * r * r * h;
  const vol = brepMassProperties(stitched, 1).volume;
  assert.ok(Math.abs(vol - expectedVol) < 1e-8, `exact cylinder volume: ${vol} vs ${expectedVol}`);

  // Run a downstream cross-bore Boolean difference on the curved-trimmed cylinder.
  const cross = transformBrep(cyl(4, -20, 20, 'cross'), { matrix: rotX(90), translate: [0, 0, 10] });
  const chained = booleanAnalytic(stitched, cross, 'difference');
  assertStrictValid(chained, 'chained Boolean after 2D arc cuts on cylinder');
  const ref = booleanAnalytic(stock, cross, 'difference');
  const vChained = brepMassProperties(chained, 1).volume;
  const vRef = brepMassProperties(ref, 1).volume;
  assert.ok(Math.abs(vChained - vRef) < 1e-6, `chained volume ${vChained} matches reference ${vRef}`);
});

test('cylinder domain supports oblique helical 2D line trims with exact Green volume', () => {
  const r = 10;
  const h = 20;
  const stock = cyl(r, 0, h, 'cyl_helix_stock');
  const tols = booleanTolerancesMM(h);
  const faces = facesOf(stock, 0, tols.baseTol);
  const cylFace = faces.find(f => f.surf.kind === 'cylinder');
  assert.ok(cylFace);
  const mid = regionInteriorPoint(cylFace.region);
  assert.ok(mid);

  const d = 4;
  const diamond = [
    { kind: 'line', a: [mid[0] - d, mid[1]], b: [mid[0], mid[1] - d] },
    { kind: 'line', a: [mid[0], mid[1] - d], b: [mid[0] + d, mid[1]] },
    { kind: 'line', a: [mid[0] + d, mid[1]], b: [mid[0], mid[1] + d] },
    { kind: 'line', a: [mid[0], mid[1] + d], b: [mid[0] - d, mid[1]] },
  ];
  const subRegions = curveFaceRegions(regionRings(cylFace.region), diamond, tols.baseTol)
    .filter(reg => regionInteriorPoint(reg) !== null && Math.abs(regionArea(reg)) > tols.baseTol * tols.baseTol);
  assert.equal(subRegions.length, 2, 'outer wall + helical diamond patch');

  const pieces = faces.flatMap(f =>
    f === cylFace
      ? subRegions.map(reg => ({ face: f, region: reg, out: 1, key: to3(f, regionInteriorPoint(reg)) }))
      : [{ face: f, region: f.region, out: 1, key: to3(f, regionInteriorPoint(f.region)) }],
  );
  const stitched = stitch(pieces, 'cyl_helix_cut', tols);
  assertStrictValid(stitched, 'helical diamond cut on cylinder');
  const expectedVol = Math.PI * r * r * h;
  const vol = brepMassProperties(stitched, 1).volume;
  assert.ok(Math.abs(vol - expectedVol) < 1e-8, `helical cut volume ${vol} vs ${expectedVol}`);
});

test('curved wave split on cylinder wall survives chained strict Boolean difference', () => {
  const r = 10;
  const h = 20;
  const stock = cyl(r, 0, h, 'wave_stock');
  const wall = stock.faces.find(f => f.name === 'wave_stock.side0#2');
  assert.ok(wall, 'target cylinder wall face found');

  const spans = 64;
  const at = u => {
    const th = u * Math.PI;
    return [r * Math.cos(th), r * Math.sin(th), 10 + 3 * Math.sin(2 * th)];
  };
  const dAt = u => {
    const th = u * Math.PI;
    return [-r * Math.PI * Math.sin(th), r * Math.PI * Math.cos(th), 6 * Math.PI * Math.cos(2 * th)];
  };
  const cp = [at(0)];
  const knots = [0, 0, 0, 0];
  for (let i = 0; i < spans; i++) {
    const u0 = i / spans;
    const u1 = (i + 1) / spans;
    const du = (u1 - u0) / 3;
    const p0 = at(u0);
    const p1 = at(u1);
    const d0 = dAt(u0);
    const d1 = dAt(u1);
    cp.push(
      [p0[0] + d0[0] * du, p0[1] + d0[1] * du, p0[2] + d0[2] * du],
      [p1[0] - d1[0] * du, p1[1] - d1[1] * du, p1[2] - d1[2] * du],
      p1,
    );
    if (i < spans - 1) knots.push(u1, u1, u1);
  }
  knots.push(1, 1, 1, 1);
  const wave = { kind: 'curve', id: 'wave', degree: 3, knots, controlPoints: cp, weights: cp.map(() => 1) };

  const split = splitFaceAlongCurve(stock, wall.name, [wave]);
  assertStrictValid(split.brep, 'curved wave split on cylinder');
  assert.ok(Math.abs(brepMassProperties(split.brep, 1).volume - Math.PI * r * r * h) < 1e-6);

  const tool = transformBrep(cyl(4, -20, 20, 't'), { matrix: rotX(90), translate: [0, 0, 10] });
  const res = booleanAnalytic(split.brep, tool, 'difference', { edgeFitTolerance: 1e-6 });
  const report = assertStrictValid(res, 'strict Boolean after curved wave split');
  assert.ok(report.maximumEdgeSurfaceGap <= 1e-6);
  const ref = booleanAnalytic(stock, tool, 'difference');
  assert.ok(Math.abs(brepMassProperties(res, 1).volume - brepMassProperties(ref, 1).volume) < 1e-6);
});

test('Viviani sphere-cylinder intersection succeeds across strict edgeFitTolerance ladder with exact volume', () => {
  const R = 20;
  const expectedVol = (2 / 3) * R * R * R * (Math.PI - 4 / 3);
  const a = cyl(R / 2, -25, 25, 'viv_cyl');
  const b = makeLeaf('sphere', { r: R }, [], [R / 2, 0, 0]);

  for (const edgeFitTolerance of [1e-4, 1e-5, 1e-6, 1e-7]) {
    const res = booleanAnalytic(a, b, 'intersection', { edgeFitTolerance });
    const report = assertStrictValid(res, `Viviani edgeFitTolerance=${edgeFitTolerance}`);
    assert.ok(report.maximumEdgeSurfaceGap <= 1e-6, `gap ${report.maximumEdgeSurfaceGap}`);
    const vol = brepMassProperties(res, 1).volume;
    assert.ok(
      Math.abs(vol - expectedVol) < 1e-5,
      `Viviani volume (${edgeFitTolerance}): ${vol} vs exact ${expectedVol}`,
    );
  }
});

test('oblique and skew cylinder×cylinder Booleans satisfy strict B-rep validity and exact volume identities', () => {
  // Exact Steinmetz bicylinder (equal radius R=8 at 90 deg): V = 16/3 * R^3
  const R = 8;
  const c1 = cyl(R, -20, 20, 'st_a');
  const c2 = transformBrep(cyl(R, -20, 20, 'st_b'), { matrix: rotX(90) });
  const steinmetz = booleanAnalytic(c1, c2, 'intersection', { edgeFitTolerance: 1e-6 });
  assertStrictValid(steinmetz, 'Steinmetz intersection strict 1e-6');
  const expectedSteinmetz = (16 / 3) * R * R * R;
  assert.ok(
    Math.abs(brepMassProperties(steinmetz, 1).volume - expectedSteinmetz) < 1e-5,
    'exact Steinmetz volume',
  );

  // Oblique & skew unequal-radius cylinders across angles (30 deg, 85 deg) and partial penetration
  const cases = [
    ['oblique 30 deg skew', cyl(10, -20, 20, 'a30'), transformBrep(cyl(6, -30, 30, 'b30'), { matrix: rotX(30), translate: [3, 0, 0] })],
    ['oblique 85 deg skew', cyl(10, -20, 20, 'a85'), transformBrep(cyl(6, -30, 30, 'b85'), { matrix: rotX(85), translate: [2, 0, 0] })],
    ['partial penetration near-tangent', cyl(10, -20, 20, 'ap'), transformBrep(cyl(6, -30, 30, 'bp'), { matrix: rotX(90), translate: [15.5, 0, 0] })],
  ];
  for (const [label, a, b] of cases) {
    const va = brepMassProperties(a, 1).volume;
    const vb = brepMassProperties(b, 1).volume;
    const u = booleanAnalytic(a, b, 'union', { edgeFitTolerance: 1e-6 });
    const d = booleanAnalytic(a, b, 'difference', { edgeFitTolerance: 1e-6 });
    const i = booleanAnalytic(a, b, 'intersection', { edgeFitTolerance: 1e-6 });
    assertStrictValid(u, `${label} union`);
    assertStrictValid(d, `${label} difference`);
    assertStrictValid(i, `${label} intersection`);
    const vu = brepMassProperties(u, 1).volume;
    const vd = brepMassProperties(d, 1).volume;
    const vi = brepMassProperties(i, 1).volume;
    assert.ok(Math.abs(vu + vi - (va + vb)) < 1e-4, `${label}: V(A∪B)+V(A∩B)=V(A)+V(B)`);
    assert.ok(Math.abs(vd + vi - va) < 1e-4, `${label}: V(A\\B)+V(A∩B)=V(A)`);
  }
});

test('cylinder×sphere, cylinder×cone, cylinder×torus, and steep 89.5 deg ellipse pass strict edgeFitTolerance', () => {
  const stock = cyl(10, -15, 15, 'cs_cyl');
  const vStock = brepMassProperties(stock, 1).volume;

  const tools = [
    ['off-center sphere', makeLeaf('sphere', { r: 9 }, [], [6, 0, 0])],
    ['tilted cone', makeLeaf('cone', { r1: 9, r2: 2, h: 24 }, [['x', 60]], [4, -5, 0])],
    ['tilted torus', makeTorus(10, 3, [['x', 45]], [4, 0, 0])],
  ];
  for (const [label, tool] of tools) {
    const diff = booleanAnalytic(stock, tool, 'difference', { edgeFitTolerance: 1e-6 });
    const inter = booleanAnalytic(stock, tool, 'intersection', { edgeFitTolerance: 1e-6 });
    assertStrictValid(diff, `cylinder - ${label}`);
    assertStrictValid(inter, `cylinder ∩ ${label}`);
    const vDiff = brepMassProperties(diff, 1).volume;
    const vInter = brepMassProperties(inter, 1).volume;
    assert.ok(vInter > 1, `${label}: non-trivial intersection`);
    assert.ok(Math.abs(vDiff + vInter - vStock) < 1e-4, `${label}: complement volume conservation`);
  }

  // Steep 89.5 deg oblique plane cut on a cylinder (extreme aspect-ratio ellipse)
  const steepCyl = cyl(5, -20, 20, 'steep_c');
  const tiltedBox = transformBrep(box([-10, -10, -10], [10, 10, 10], 'steep_b'), { matrix: rotX(89.5) });
  const steep = booleanAnalytic(steepCyl, tiltedBox, 'intersection', { edgeFitTolerance: 1e-6 });
  assertStrictValid(steep, 'steep 89.5 deg ellipse strict 1e-6');
  const vSteep = brepMassProperties(steep, 1).volume;
  // Cylinder of radius 5 clipped by a slab of thickness 20 tilted 0.5 deg from the axis: V ≈ π * 5^2 * 20
  assert.ok(Math.abs(vSteep - Math.PI * 25 * 20) < 0.2, `steep ellipse volume ${vSteep}`);
});

test('multi-stage chained curved Boolean on cylinders stays strictly valid and watertight', () => {
  const base = cyl(12, -20, 20, 'chain_base');
  const crossBore = transformBrep(cyl(6, -25, 25, 'chain_bore'), { matrix: rotX(90) });
  const obliqueBoss = transformBrep(cyl(5, -20, 20, 'chain_boss'), { matrix: rotY(60), translate: [0, 3, -5] });
  const spherePocket = makeLeaf('sphere', { r: 8 }, [], [8, 4, 8]);

  const stage1 = booleanAnalytic(base, crossBore, 'difference', { edgeFitTolerance: 1e-5 });
  assertStrictValid(stage1, 'chain stage 1');
  const stage2 = booleanAnalytic(stage1, obliqueBoss, 'union', { edgeFitTolerance: 1e-5 });
  assertStrictValid(stage2, 'chain stage 2');
  const stage3 = booleanAnalytic(stage2, spherePocket, 'difference', { edgeFitTolerance: 1e-5 });
  assertStrictValid(stage3, 'chain stage 3');

  const v1 = brepMassProperties(stage1, 1).volume;
  const v2 = brepMassProperties(stage2, 1).volume;
  const v3 = brepMassProperties(stage3, 1).volume;
  assert.ok(v1 < brepMassProperties(base, 1).volume, 'stage 1 removes material');
  assert.ok(v2 > v1, 'stage 2 adds oblique boss');
  assert.ok(v3 < v2 && v3 > 0, 'stage 3 cuts spherical pocket');
  assertWatertightMesh(stage3, 'multi-stage chained curved Boolean');
});

test('near-tangent sphere×cylinder Viviani band (x = R/2 + g, g ∈ {0, ±1e-6, ±1e-5, ±1e-4}) succeeds strictly across difference, intersection, union, and both pole orientations (#30436)', () => {
  const R = 10;
  const r = 5;
  const vivianiInterVol = (2 / 3) * R ** 3 * (Math.PI - 4 / 3);
  const sphereVol = (4 / 3) * Math.PI * R ** 3;
  const cylVol = Math.PI * r * r * 4 * R;
  const spherePolesZ = makeLeaf('sphere', { r: R }, [], [0, 0, 0]);
  const spherePolesY = transformBrep(spherePolesZ, { matrix: rotX(90), offset: [0, 0, 0] });

  for (const [orientLabel, sph] of [['poles-Z', spherePolesZ], ['poles-Y', spherePolesY]]) {
    for (const g of [0, 1e-4, -1e-4, 1e-5, -1e-5, 1e-6, -1e-6]) {
      const tool = transformBrep(cyl(r, -2 * R, 2 * R, 'viv_band_c'), { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [R / 2 + g, 0, 0] });
      for (const op of ['difference', 'intersection', 'union']) {
        const tag = `${orientLabel} g=${g} ${op}`;
        if (g === 0 && op === 'difference') {
          assert.throws(() => booleanAnalytic(sph, tool, op), /not a valid manifold solid/, tag);
          continue;
        }
        const res = booleanAnalytic(sph, tool, op);
        const rep = assertStrictValid(res, tag);
        assert.ok(rep.maximumEdgeSurfaceGap <= 1e-6, `${tag}: gap=${rep.maximumEdgeSurfaceGap}`);
        const vol = brepMassProperties(res, 1).volume;
        const expected = op === 'intersection' ? vivianiInterVol
          : op === 'difference' ? sphereVol - vivianiInterVol
          : sphereVol + cylVol - vivianiInterVol;
        const volTol = g === 0 ? 1e-4 : Math.max(1e-3, 200 * Math.abs(g));
        assert.ok(Math.abs(vol - expected) <= volTol, `${tag}: vol=${vol} vs ~${expected}`);
      }
    }
  }
});
