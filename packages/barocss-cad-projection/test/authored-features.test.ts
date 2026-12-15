import { registerCadPartsOperations } from '@barocss/cad-parts';
registerCadPartsOperations();
import { registerCadFramesOperations } from '@barocss/cad-frames';
registerCadFramesOperations();
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkBrep,
  evaluateCadPart,
  exportStep,
  outputOf,
  type CadPartDocument,
  type CadPartFeature,
} from '@barocss/cad';
import { projectGeometry, projectGeometryFourViews, renderPng, renderSvg } from '../src/index.js';

const CAMERA = { position: [340, -420, 300], target: [20, 15, 10], up: [0, 0, 1] } as const;

function doc(features: CadPartFeature[]): CadPartDocument {
  return { format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features };
}

async function assertProjected(name: string, document: CadPartDocument, expectOutputs = 1) {
  const evaluated = evaluateCadPart(document);
  assert.equal(evaluated.outputs.length, expectOutputs, `${name}: unexpected output count`);
  const items = evaluated.outputs.map((out) => {
    const check = checkBrep(out.brep);
    assert.equal(check.valid, true, `${name}/${out.id}: ${check.issues.join('; ')}`);
    return { id: out.id, kind: 'brep' as const, brep: out.brep };
  });
  const single = projectGeometry(items, {
    camera: CAMERA,
    segmentsPerQuarter: 8,
    fills: items.map((item) => ({ item: item.id, color: '#dbeafe' })),
  });
  assert.equal(single.complete, true, `${name}: single projection incomplete`);
  const svg = renderSvg(single, { width: 400, height: 320, padding: 20, hiddenLines: false });
  assert.match(svg, /<path /);
  const png = await renderPng(single, { width: 400, height: 320, padding: 20, hiddenLines: false });
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
  assert.deepEqual([dv.getUint32(16), dv.getUint32(20)], [400, 320]);

  const four = projectGeometryFourViews(items, { segmentsPerQuarter: 6 });
  assert.equal(four.complete, true, `${name}: four-view projection incomplete`);
  assert.equal(four.views.length, 4);
}

test('authored full-round projects cleanly to SVG and PNG', async () => {
  await assertProjected('full-round', doc([
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 6] },
    { id: 'w', kind: 'extrude', sketch: 's', height: 20 },
    { id: 'fr', kind: 'full-round', target: 'w', faces: ['w.top'] },
  ]));
});

test('authored face-thread projects cleanly to SVG and PNG', async () => {
  await assertProjected('face-thread', doc([
    { id: 'c', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 4 },
    { id: 'sh', kind: 'extrude', sketch: 'c', height: 12 },
    { id: 'th', kind: 'face-thread', target: 'sh', face: 'sh.side0', pitch: 1.25, length: 6 },
  ]));
});

test('authored STEP import projects cleanly to SVG and PNG', async () => {
  const base = evaluateCadPart(doc([
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 14] },
    { id: 'b', kind: 'extrude', sketch: 's', height: 8 },
  ]));
  const stepText = exportStep(base.outputs[0].brep);
  await assertProjected('import', doc([
    { id: 'imp', kind: 'import', step: stepText },
  ]));
});

test('authored base-feature projects cleanly to SVG and PNG while keeping face names', async () => {
  const parametric = evaluateCadPart(doc([
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [32, 22] },
    { id: 'b', kind: 'extrude', sketch: 's', height: 12 },
    { id: 'h', kind: 'hole', target: 'b', center: [16, 11], radius: 4, face: 'b.top' },
  ]));
  const frozenBrep = outputOf(parametric, 'h').brep;
  await assertProjected('base-feature', doc([
    { id: 'bf', kind: 'base-feature', name: 'Frozen Plate', brep: frozenBrep, units: 'mm' },
  ]));
});

test('authored mesh projects cleanly to SVG and PNG', async () => {
  const positions = [
    0, 0, 0, 20, 0, 0, 20, 15, 0, 0, 15, 0,
    0, 0, 10, 20, 0, 10, 20, 15, 10, 0, 15, 10,
  ];
  const indices = [
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    2, 3, 7, 2, 7, 6,
    0, 4, 7, 0, 7, 3,
    1, 2, 6, 1, 6, 5,
  ];
  await assertProjected('mesh', doc([
    { id: 'm', kind: 'mesh', positions, indices, representation: 'facets' },
  ]));
});

test('authored sweep-curve projects cleanly to SVG and PNG', async () => {
  const path = {
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [[0, 0, 0], [0, 0, 15]] as [number, number, number][],
    weights: [1, 1],
  };
  await assertProjected('sweep-curve', doc([
    { id: 's', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 3 },
    { id: 'sw', kind: 'sweep-curve', sketch: 's', path },
  ]));
});

test('authored band-surface projects cleanly to SVG and PNG', async () => {
  const setup = evaluateCadPart(doc([
    { id: 'c0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 },
    { id: 'b0', kind: 'extrude', sketch: 'c0', height: 4 },
    { id: 'c1', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 6 },
    { id: 'b1', kind: 'extrude', sketch: 'c1', height: 4, from: 12 },
  ]));
  const topEdges = (id: string, z: number) => {
    const brep = outputOf(setup, id).brep;
    const pts = new Map(brep.vertices.map((v) => [v.id, v.point]));
    return brep.edges
      .filter((e) => Math.abs((pts.get(e.vertices[0])?.[2] ?? 0) - z) < 1e-9 && Math.abs((pts.get(e.vertices[1])?.[2] ?? 0) - z) < 1e-9)
      .map((e) => e.name ?? e.id);
  };
  await assertProjected('band-surface', doc([
    { id: 'c0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10 },
    { id: 'b0', kind: 'extrude', sketch: 'c0', height: 4 },
    { id: 'c1', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 6 },
    { id: 'b1', kind: 'extrude', sketch: 'c1', height: 4, from: 12 },
    { id: 'band', kind: 'band-surface', a: { target: 'b0', edges: topEdges('b0', 4) }, b: { target: 'b1', edges: topEdges('b1', 12) } },
  ]), 3);
});

test('authored subd projects cleanly to SVG and PNG', async () => {
  const positions = [
    0, 0, 0, 20, 0, 0, 20, 20, 0, 0, 20, 0,
    0, 0, 20, 20, 0, 20, 20, 20, 20, 0, 20, 20,
  ];
  const faces = [
    [0, 3, 2, 1],
    [4, 5, 6, 7],
    [0, 1, 5, 4],
    [2, 3, 7, 6],
    [0, 4, 7, 3],
    [1, 2, 6, 5],
  ];
  await assertProjected('subd', doc([
    { id: 'sd', kind: 'subd', cage: { positions, faces } },
  ]));
});

test('authored sew projects cleanly to SVG and PNG', async () => {
  const clamped = (d: number) => [...Array(d + 1).fill(0), ...Array(d + 1).fill(1)];
  const S = (controlPoints: [number, number, number][][]) => ({
    degreeU: 1,
    degreeV: 1,
    knotsU: clamped(1),
    knotsV: clamped(1),
    controlPoints,
    weights: controlPoints.map((r) => r.map(() => 1)),
  });
  const cube = [
    S([[[0, 0, 0], [10, 0, 0]], [[0, 10, 0], [10, 10, 0]]]),
    S([[[0, 0, 10], [10, 0, 10]], [[0, 10, 10], [10, 10, 10]]]),
    S([[[0, 0, 0], [0, 0, 10]], [[10, 0, 0], [10, 0, 10]]]),
    S([[[0, 10, 0], [0, 10, 10]], [[10, 10, 0], [10, 10, 10]]]),
    S([[[0, 0, 0], [0, 0, 10]], [[0, 10, 0], [0, 10, 10]]]),
    S([[[10, 0, 0], [10, 0, 10]], [[10, 10, 0], [10, 10, 10]]]),
  ];
  await assertProjected('sew', doc([
    { id: 'sw', kind: 'sew', surfaces: cube },
  ]));
});

test('authored shell-walls projects cleanly to SVG and PNG', async () => {
  await assertProjected('shell-walls', doc([
    { id: 'profile', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'box', kind: 'extrude', sketch: 'profile', height: 20 },
    {
      id: 'wall',
      kind: 'shell-walls',
      target: 'box',
      opening: 'box.top',
      walls: { 'box.side0': 2, 'box.side1': 5, 'box.side2': 4, 'box.side3': 3, 'box.bottom': 4 },
    },
  ]));
});

test('authored freeform surface tools (#1194) project cleanly to SVG and PNG', async () => {
  const line = (id: string, a: [number, number, number], b: [number, number, number]) => ({
    kind: 'curve' as const,
    id,
    degree: 1,
    knots: [0, 0, 1, 1],
    controlPoints: [a, b] as [number, number, number][],
    weights: [1, 1],
  });
  const arcEdge = (a: [number, number, number], b: [number, number, number], lift: number, id: string) => ({
    kind: 'curve' as const,
    id,
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [a, [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5, (a[2] + b[2]) * 0.5 + lift], b] as [number, number, number][],
    weights: [1, 1, 1],
  });
  const baseCurves = [
    line('r0', [0, 0, 0], [30, 0, 0]),
    line('r1', [30, 0, 0], [30, 20, 0]),
    line('r2', [30, 20, 0], [0, 20, 0]),
    line('r3', [0, 20, 0], [0, 0, 0]),
  ];
  const patchCurves = [
    arcEdge([-8, -8, 12], [38, -8, 12], 4, 'p0'),
    arcEdge([38, -8, 12], [38, 28, 12], 4, 'p1'),
    arcEdge([38, 28, 12], [-8, 28, 12], 4, 'p2'),
    arcEdge([-8, 28, 12], [-8, -8, 12], 4, 'p3'),
  ];

  await assertProjected('ruled-surface', doc([
    { id: 'rs', kind: 'ruled-surface', curves: baseCurves, referenceNormal: [0, 0, 1], directionMode: 'normal', length: 18, draftAngle: 8 },
  ]));
  await assertProjected('surface-patch', doc([
    { id: 'sp', kind: 'surface-patch', curves: patchCurves, continuity: 'C0', bulge: 0.25 },
  ]));
  await assertProjected('extend-surface', doc([
    { id: 'sp', kind: 'surface-patch', curves: patchCurves, continuity: 'C0', bulge: 0.2 },
    { id: 'ex', kind: 'extend-surface', target: 'sp', side: 'u-max', distance: 5, mode: 'linear' },
  ]));
  await assertProjected('trim-surface', doc([
    { id: 'sp', kind: 'surface-patch', curves: baseCurves, continuity: 'C0' },
    { id: 'tr', kind: 'trim-surface', target: 'sp', tool: { kind: 'plane', origin: [15, 0, 0], normal: [1, 0, 0] }, keep: 'positive' },
  ]));
  await assertProjected('boundary-fill', doc([
    { id: 'rs', kind: 'ruled-surface', curves: baseCurves, referenceNormal: [0, 0, 1], directionMode: 'normal', length: 18, draftAngle: 8 },
    { id: 'sp', kind: 'surface-patch', curves: patchCurves, continuity: 'C0', bulge: 0.3 },
    {
      id: 'bf',
      kind: 'boundary-fill',
      tools: [
        { kind: 'plane', origin: [0, 0, 0], normal: [0, 0, 1] },
        { kind: 'target', target: 'rs' },
        { kind: 'target', target: 'sp' },
      ],
      select: 'largest',
      consume: true,
    },
  ]));
});

test('authored boundary-fill #1318 outer-added concave pocket projects cleanly to SVG and PNG', async () => {
  await assertProjected('boundary-fill-1318-outer-added', doc([
    { id: 'uSk', kind: 'sketch', profile: 'polygon', points: [[0, 0], [60, 0], [60, 60], [50, 60], [50, 10], [10, 10], [10, 60], [0, 60]] },
    { id: 'uBody', kind: 'extrude', sketch: 'uSk', height: 10 },
    {
      id: 'bfPocket',
      kind: 'boundary-fill',
      tools: [
        { kind: 'target', target: 'uBody' },
        { kind: 'plane', origin: [0, 0, 0], normal: [0, 0, -1] },
        { kind: 'plane', origin: [0, 0, 10], normal: [0, 0, 1] },
        { kind: 'plane', origin: [0, 50, 0], normal: [0, 1, 0] },
      ],
      select: 'outer-added',
      consume: true,
    },
  ]));
});

test('authored profile-relief projects cleanly to SVG and PNG', async () => {
  await assertProjected('profile-relief', doc([
    { id: 'baseSk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'base', kind: 'extrude', sketch: 'baseSk', height: 10 },
    { id: 'slot', kind: 'sketch', profile: 'rectangle', min: [8, 6], max: [32, 24] },
    { id: 'rel', kind: 'profile-relief', target: 'base', faces: ['base.top'], sketches: ['slot'], depth: 3, mode: 'emboss' },
  ]));
});

test('authored weld-bead projects cleanly to SVG and PNG', async () => {
  await assertProjected('weld-bead', doc([
    {
      id: 'fr',
      kind: 'frame',
      points: [[0, 0, 0], [0, 0, 120], [100, 0, 60], [0, 0, 60]],
      segments: [[0, 1], [2, 3]],
      section: { kind: 'rect-tube', width: 20, height: 20, wall: 2, outerRadius: 0 },
      corners: { tee: 'butt' },
    },
    { id: 'wb', kind: 'weld-bead', frame: 'fr', on: { member: 1, end: 'end' }, leg: 3 },
  ]), 3);
});

test('authored thin-extrude (open polyline + closed wall) projects cleanly to SVG and PNG', async () => {
  await assertProjected('thin-extrude', doc([
    { id: 'closedSk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'wall', kind: 'thin-extrude', sketch: 'closedSk', wallThickness: 3, wallSide: 'one-side', extent: 'blind', height: 20 },
    { id: 'openSk', kind: 'sketch', profile: 'polygon', points: [[4, 15], [20, 15], [36, 25]], closed: false },
    { id: 'rib', kind: 'thin-extrude', sketch: 'openSk', wallThickness: 2.5, wallSide: 'symmetric', endCap: 'round', extent: 'blind', from: 2, height: 14, op: 'join', target: 'wall' },
  ]));
});

test('authored offset-surface projects cleanly to SVG and PNG', async () => {
  await assertProjected('offset-surface', doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { id: 'box', kind: 'extrude', sketch: 'sk', height: 10 },
    { id: 'off', kind: 'offset-surface', target: 'box', faces: ['box.top'], distance: 5 },
  ]), 2);
});

test('authored surface-extrude projects cleanly to SVG and PNG', async () => {
  await assertProjected('surface-extrude', doc([
    { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 18 },
    { id: 'shroud', kind: 'surface-extrude', sketch: 'sk', distance: 25, direction: 'symmetric' },
  ]), 1);
});

test('authored surface-revolve projects cleanly to SVG and PNG', async () => {
  await assertProjected('surface-revolve', doc([
    {
      id: 'sk',
      kind: 'sketch',
      profile: 'polygon',
      closed: false,
      points: [[10, 0], [18, 12], [14, 28]],
    },
    { id: 'vase', kind: 'surface-revolve', sketch: 'sk', axis: { origin: [0, 0], direction: 'y' }, angle: 360 },
  ]), 1);
});

test('authored rail-revolve projects cleanly to SVG and PNG', async () => {
  await assertProjected('rail-revolve', doc([
    {
      id: 'prof',
      kind: 'sketch',
      plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
      profile: 'polygon',
      closed: false,
      points: [[18, 0], [12, 28]],
    },
    {
      id: 'rail',
      kind: 'sketch',
      profile: 'rectangle',
      min: [-18, -18],
      max: [18, 18],
    },
    {
      id: 'body',
      kind: 'rail-revolve',
      profile: 'prof',
      rail: 'rail',
      axis: { origin: [0, 0], direction: 'y' },
      scaleMode: 'radial-proportional',
      capEnds: true,
      solid: true,
    },
  ]), 1);
});

test('authored surface-loft projects cleanly to SVG and PNG', async () => {
  await assertProjected('surface-loft', doc([
    { id: 's0', kind: 'sketch', profile: 'rectangle', min: [-15, -15], max: [15, 15] },
    { id: 's1', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10, plane: { origin: [0, 0, 30], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
    { id: 'duct', kind: 'surface-loft', sections: ['s0', 's1'] },
  ]), 1);
});

test('authored surface-sweep projects cleanly to SVG and PNG', async () => {
  await assertProjected('surface-sweep', doc([
    { id: 'prof', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 8 },
    {
      id: 'spine',
      kind: 'sketch',
      profile: 'polygon',
      closed: false,
      plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
      points: [[0, 0], [0, 20], [25, 40]],
    },
    { id: 'tube', kind: 'surface-sweep', profile: 'prof', path: 'spine', endScale: 0.7 },
  ]), 1);
});

test('authored cap-surface projects cleanly to SVG and PNG', async () => {
  await assertProjected('cap-surface', doc([
    { id: 's0', kind: 'sketch', profile: 'rectangle', min: [-15, -15], max: [15, 15] },
    { id: 's1', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10, plane: { origin: [0, 0, 30], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
    { id: 'duct', kind: 'surface-loft', sections: ['s0', 's1'] },
    { id: 'solidDuct', kind: 'cap-surface', target: 'duct' },
  ]), 1);
});

test('authored reverse-surface projects cleanly to SVG and PNG', async () => {
  await assertProjected('reverse-surface', doc([
    { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12 },
    { id: 'cyl', kind: 'surface-extrude', sketch: 'sk', distance: 25 },
    { id: 'flipped', kind: 'reverse-surface', target: 'cyl' },
  ]), 1);
});

test('authored unstitch-surface projects cleanly to SVG and PNG', async () => {
  await assertProjected('unstitch-surface', doc([
    { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 20] },
    { id: 'box', kind: 'extrude', sketch: 'sk', height: 15 },
    { id: 'sheets', kind: 'unstitch-surface', target: 'box' },
  ]), 6);
});
