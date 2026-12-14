import test from 'node:test';
import assert from 'node:assert/strict';
import {
  booleanAnalytic,
  brepFromPrismatic,
  brepMassProperties,
  carveSolidFromViews,
  checkBrep,
  evaluateCadPart,
  filletEdgesResilient,
  finishBrepEdges,
  prismaticFromProfile,
} from '../dist/index.js';
import { KernelOpShadowHarness } from '../dist/plugin/index.js';
import { brepSignedVolumeFast } from '../dist/brep/solid-mass.js';

function makeBox(w, d, h, tag = 'box') {
  return brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'line', start: [0, 0] },
        { kind: 'line', start: [w, 0] },
        { kind: 'line', start: [w, d] },
        { kind: 'line', start: [0, d] },
      ],
      height: h,
      tag,
    }),
  );
}

test('#3591 (1): brepSignedVolumeFast matches brepMassProperties and analytical formulas within < 1e-4 mm³ across plane/cylinder/cone/sphere/fillet/carve solids', () => {
  // 1a. 12-edge filleted 60×40×12 box (R=1.5): 6 planes + 12 cylinders + 16 corner spheres
  const box = makeBox(60, 40, 12);
  const f12 = filletEdgesResilient(box, box.edges.map(e => e.name ?? e.id), 1.5, { id: 'f12' });
  assert.equal(checkBrep(f12.brep, { strict: true }).valid, true);
  assert.equal(f12.brep.faces.length, 34);
  assert.equal(f12.brep.edges.length, 72);
  const a = 57, b = 37, c = 9, r = 1.5;
  const exact12 = a * b * c + 2 * r * (a * b + a * c + b * c) + Math.PI * r * r * (a + b + c) + (4 / 3) * Math.PI * r * r * r;
  const mass12 = brepMassProperties(f12.brep, 1).volume;
  const fast12 = brepSignedVolumeFast(f12.brep);
  assert.ok(Math.abs(fast12 - exact12) < 1e-4, `12-edge fast=${fast12} vs exact=${exact12}`);
  assert.ok(Math.abs(fast12 - mass12) < 1e-4, `12-edge fast=${fast12} vs mass=${mass12}`);
  assert.ok(Math.abs(f12.volumeAfterMM3 - mass12) < 1e-4, `12-edge volumeAfterMM3=${f12.volumeAfterMM3} vs mass=${mass12}`);

  // 1b. Single-edge fillet (60×40×12, R=1.5)
  const f1 = filletEdgesResilient(box, [box.edges[0].name ?? box.edges[0].id], 1.5, { id: 'f1' });
  assert.equal(checkBrep(f1.brep, { strict: true }).valid, true);
  const mass1 = brepMassProperties(f1.brep, 1).volume;
  const fast1 = brepSignedVolumeFast(f1.brep);
  assert.ok(Math.abs(fast1 - mass1) < 1e-4, `1-edge fast=${fast1} vs mass=${mass1}`);

  // 1c. 3-view Carve + Soft-Fillet (R=1.5)
  const carve = carveSolidFromViews(
    [
      { id: 'front', plane: 'front', outer: [{ kind: 'line', start: [-15, 0] }, { kind: 'line', start: [15, 0] }, { kind: 'line', start: [15, 16] }, { kind: 'line', start: [-15, 16] }] },
      { id: 'side', plane: 'side', outer: [{ kind: 'line', start: [-12, 0] }, { kind: 'line', start: [12, 0] }, { kind: 'line', start: [12, 16] }, { kind: 'line', start: [-12, 16] }] },
      { id: 'top', plane: 'top', outer: [{ kind: 'line', start: [-15, -12] }, { kind: 'line', start: [15, -12] }, { kind: 'line', start: [15, 12] }, { kind: 'line', start: [-15, 12] }] },
    ],
    { id: 'carve_soft_3591', softFilletRadius: 1.5 },
  );
  assert.equal(carve.check.valid, true);
  assert.equal(carve.softFillet?.applied, true);
  const massCarve = brepMassProperties(carve.brep, 1).volume;
  const fastCarve = brepSignedVolumeFast(carve.brep);
  assert.ok(Math.abs(fastCarve - massCarve) < 1e-4, `carve fast=${fastCarve} vs mass=${massCarve}`);
  assert.ok(Math.abs(carve.volume - massCarve) < 1e-4, `carve.volume=${carve.volume} vs mass=${massCarve}`);

  // 1d. Box with concave cylindrical through-bore (tests negative outward cylinder Stokes orientation)
  const plate = makeBox(30, 30, 10, 'plate');
  const pin = brepFromPrismatic(
    prismaticFromProfile({
      outer: [
        { kind: 'arc', start: [20, 15], center: [15, 15], direction: 'ccw' },
        { kind: 'arc', start: [10, 15], center: [15, 15], direction: 'ccw' },
      ],
      height: 14,
      z0: -2,
      tag: 'pin',
    }),
  );
  const bored = booleanAnalytic(plate, pin, 'difference', { id: 'bored_plate' });
  assert.equal(checkBrep(bored, { strict: true }).valid, true);
  const exactBored = 30 * 30 * 10 - Math.PI * 25 * 10;
  const fastBored = brepSignedVolumeFast(bored);
  const massBored = brepMassProperties(bored, 1).volume;
  assert.ok(Math.abs(fastBored - exactBored) < 1e-4, `bored fast=${fastBored} vs exact=${exactBored}`);
  assert.ok(Math.abs(fastBored - massBored) < 1e-4, `bored fast=${fastBored} vs mass=${massBored}`);

  // 1e. Conical frustum (revolved trapezoid -> tests analytic cone Stokes path)
  const conePart = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'sk_cone',
        kind: 'sketch',
        plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
        profile: 'polygon',
        points: [[0, 0], [10, 0], [4, 15], [0, 15]],
      },
      { id: 'c1', kind: 'revolve', sketch: 'sk_cone', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
    ],
  });
  const coneBrep = conePart.outputs[0].brep;
  assert.equal(checkBrep(coneBrep, { strict: true }).valid, true);
  const exactCone = (Math.PI * 15 / 3) * (100 + 40 + 16);
  const fastCone = brepSignedVolumeFast(coneBrep);
  const massCone = brepMassProperties(coneBrep, 1).volume;
  assert.ok(Math.abs(fastCone - exactCone) < 1e-4, `cone fast=${fastCone} vs exact=${exactCone}`);
  assert.ok(Math.abs(fastCone - massCone) < 1e-4, `cone fast=${fastCone} vs mass=${massCone}`);

  // 1f. Curved freeform Cubic Bézier carved dome (tests clean fallback to exact quadrature)
  const dome = carveSolidFromViews(
    [
      {
        id: 'front_bez',
        plane: 'front',
        outer: [
          { kind: 'line', start: [-20, 0] },
          { kind: 'line', start: [20, 0] },
          {
            kind: 'nurbs',
            start: [20, 10],
            degree: 3,
            knots: [0, 0, 0, 0, 1, 1, 1, 1],
            controlPoints: [[20, 10], [10, 22], [-10, 22], [-20, 10]],
            weights: [1, 1, 1, 1],
          },
          { kind: 'line', start: [-20, 10] },
        ],
      },
      {
        id: 'side_trap',
        plane: 'side',
        outer: [
          { kind: 'line', start: [-12, 0] },
          { kind: 'line', start: [12, 0] },
          { kind: 'line', start: [8, 20] },
          { kind: 'line', start: [-8, 20] },
        ],
      },
    ],
    { id: 'dome_3591' },
  );
  assert.equal(dome.check.valid, true);
  const massDome = brepMassProperties(dome.brep, 1).volume;
  const fastDome = brepSignedVolumeFast(dome.brep);
  assert.ok(Math.abs(fastDome - massDome) < 1e-4, `dome fast=${fastDome} vs mass=${massDome}`);
});

test('#3591 (2): KernelOpShadowHarness shadow-compare certifies PROMOTE_CANDIDATE with ΔV < 1e-4 mm³ and identical face/edge counts on single-edge fillet, 12-edge body fillet, and 3-view Carve + Soft-Fillet', () => {
  const harness = new KernelOpShadowHarness({ mode: 'shadow-compare', maxVolumeDeltaMm3: 1e-4 });

  // 2a. Single-edge fillet: finishBrepEdges (direct baseline) vs filletEdgesResilient (optimized path)
  const box = makeBox(60, 40, 12);
  const oneEdge = [box.edges[0].name ?? box.edges[0].id];
  const singleOut = harness.run({
    op: 'fillet',
    input: { box, edges: oneEdge, r: 1.5 },
    baseline: inp => finishBrepEdges(inp.box, inp.edges, inp.r, 'fillet', 'base_f1'),
    candidate: {
      id: 'perf-3591.single-fillet',
      op: 'fillet',
      execute: inp => filletEdgesResilient(inp.box, inp.edges, inp.r, { id: 'cand_f1' }).brep,
    },
  });
  assert.equal(singleOut.report?.verdict, 'PROMOTE_CANDIDATE', JSON.stringify(singleOut.report));
  assert.equal(singleOut.report?.baseValid, true);
  assert.equal(singleOut.report?.expValid, true);
  assert.equal(singleOut.report?.faceCountDelta, 0);
  assert.equal(singleOut.report?.edgeCountDelta, 0);
  assert.ok(Math.abs(singleOut.report?.volumeDeltaMm3 ?? 999) < 1e-4);

  // 2b. 12-edge body fillet: finishBrepEdges (direct baseline) vs filletEdgesResilient (optimized path)
  const allEdges = box.edges.map(e => e.name ?? e.id);
  const body12Out = harness.run({
    op: 'fillet',
    input: { box, edges: allEdges, r: 1.5 },
    baseline: inp => finishBrepEdges(inp.box, inp.edges, inp.r, 'fillet', 'base_f12'),
    candidate: {
      id: 'perf-3591.body12-fillet',
      op: 'fillet',
      execute: inp => filletEdgesResilient(inp.box, inp.edges, inp.r, { id: 'cand_f12' }).brep,
    },
  });
  assert.equal(body12Out.report?.verdict, 'PROMOTE_CANDIDATE', JSON.stringify(body12Out.report));
  assert.equal(body12Out.report?.baseValid, true);
  assert.equal(body12Out.report?.expValid, true);
  assert.equal(body12Out.report?.faceCountDelta, 0);
  assert.equal(body12Out.report?.edgeCountDelta, 0);
  assert.ok(Math.abs(body12Out.report?.volumeDeltaMm3 ?? 999) < 1e-4);

  // 2c. 3-view Carve + Soft-Fillet R1.5 shadow comparison
  const carveViews = [
    { id: 'front', plane: 'front', outer: [{ kind: 'line', start: [-15, 0] }, { kind: 'line', start: [15, 0] }, { kind: 'line', start: [15, 16] }, { kind: 'line', start: [-15, 16] }] },
    { id: 'side', plane: 'side', outer: [{ kind: 'line', start: [-12, 0] }, { kind: 'line', start: [12, 0] }, { kind: 'line', start: [12, 16] }, { kind: 'line', start: [-12, 16] }] },
    { id: 'top', plane: 'top', outer: [{ kind: 'line', start: [-15, -12] }, { kind: 'line', start: [15, -12] }, { kind: 'line', start: [15, 12] }, { kind: 'line', start: [-15, 12] }] },
  ];
  const carveOut = harness.run({
    op: 'boolean',
    input: carveViews,
    baseline: views => carveSolidFromViews(views, { id: 'base_carve', softFilletRadius: 1.5 }).brep,
    candidate: {
      id: 'perf-3591.carve-soft-fillet',
      op: 'boolean',
      execute: views => carveSolidFromViews(views, { id: 'cand_carve', softFilletRadius: 1.5 }).brep,
    },
  });
  assert.equal(carveOut.report?.verdict, 'PROMOTE_CANDIDATE', JSON.stringify(carveOut.report));
  assert.equal(carveOut.report?.baseValid, true);
  assert.equal(carveOut.report?.expValid, true);
  assert.equal(carveOut.report?.faceCountDelta, 0);
  assert.equal(carveOut.report?.edgeCountDelta, 0);
  assert.ok(Math.abs(carveOut.report?.volumeDeltaMm3 ?? 999) < 1e-4);
});
