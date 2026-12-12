import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BarocssError,
  checkBrep,
  decimateMesh,
  deriveEdgeAnchor,
  deriveFaceAnchor,
  evaluateCadPart,
  exportStep,
  extrudeProfileWithHoles,
  sweepJointContactLimits,
} from '../dist/index.js';
import { createAssembly } from '../dist/assembly/index.js';
import * as api from '../dist/api/index.js';

function evalPart(features) {
  return evaluateCadPart({ format: 'barocss-cad-part', version: 1, units: 'mm', parameters: {}, features });
}

test('#31007 QEM mesh decimation preserves straight sharp creases without lateral denting or pinching', () => {
  // Build a finely tessellated 20x10x10 prism with straight sharp creases along its 12 edges
  const res = evalPart([
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 10] },
    { id: 'b', kind: 'extrude', sketch: 's', height: 10 },
  ]);
  const baseBrep = res.outputs[0].brep;
  // Subdivide the 6 planar box faces into a fine triangulated grid so QEM must collapse edges along straight creases
  const positions = [];
  const indices = [];
  const vMap = new Map();
  const addV = (x, y, z) => {
    const k = `${x.toFixed(6)},${y.toFixed(6)},${z.toFixed(6)}`;
    let idx = vMap.get(k);
    if (idx === undefined) {
      idx = positions.length / 3;
      positions.push(x, y, z);
      vMap.set(k, idx);
    }
    return idx;
  };
  const N = 6;
  const addFaceGrid = (origin, uVec, vVec) => {
    const grid = [];
    for (let i = 0; i <= N; i++) {
      const row = [];
      for (let j = 0; j <= N; j++) {
        const u = i / N, v = j / N;
        row.push(addV(
          origin[0] + u * uVec[0] + v * vVec[0],
          origin[1] + u * uVec[1] + v * vVec[1],
          origin[2] + u * uVec[2] + v * vVec[2],
        ));
      }
      grid.push(row);
    }
    for (let i = 0; i < N; i++) {
      for (let j = 0; j < N; j++) {
        indices.push(grid[i][j], grid[i + 1][j], grid[i + 1][j + 1]);
        indices.push(grid[i][j], grid[i + 1][j + 1], grid[i][j + 1]);
      }
    }
  };
  addFaceGrid([0, 0, 10], [20, 0, 0], [0, 10, 0]);   // +Z
  addFaceGrid([0, 10, 0], [20, 0, 0], [0, -10, 0]);  // -Z
  addFaceGrid([0, 0, 0], [20, 0, 0], [0, 0, 10]);    // -Y
  addFaceGrid([20, 10, 0], [-20, 0, 0], [0, 0, 10]); // +Y
  addFaceGrid([20, 0, 0], [0, 10, 0], [0, 0, 10]);   // +X
  addFaceGrid([0, 10, 0], [0, -10, 0], [0, 0, 10]);  // -X

  assert.ok(baseBrep.faces.length === 6);
  const dec = decimateMesh(positions, indices, { targetTriangles: 24, feature: 40 });
  assert.ok(dec.report.collapses > 0);
  // Every surviving vertex must remain strictly on the box faces (0 lateral crease denting!)
  for (let i = 0; i < dec.positions.length; i += 3) {
    const x = dec.positions[i], y = dec.positions[i + 1], z = dec.positions[i + 2];
    const dx = Math.min(Math.abs(x), Math.abs(x - 20));
    const dy = Math.min(Math.abs(y), Math.abs(y - 10));
    const dz = Math.min(Math.abs(z), Math.abs(z - 10));
    assert.ok(Math.min(dx, dy, dz) < 1e-9, `vertex (${x},${y},${z}) dented off sharp-creased box`);
    assert.ok(x >= -1e-9 && x <= 20 + 1e-9 && y >= -1e-9 && y <= 10 + 1e-9 && z >= -1e-9 && z <= 10 + 1e-9);
  }
});

test('#30992 deriveFaceAnchor & deriveEdgeAnchor extract concentric axes from semicircular slot arcs & split #1/#2 half-cylinders', () => {
  assert.equal(api.deriveEdgeAnchor, deriveEdgeAnchor);
  assert.equal(api.sweepJointContactLimits, sweepJointContactLimits);

  // Plate with an elongated semicircular-ended slot (two 180° arc ends at centers [15, 20] and [35, 20], radius 5)
  const slotBrep = extrudeProfileWithHoles({
    id: 'slotted',
    outer: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [50, 0] },
      { kind: 'line', start: [50, 40] },
      { kind: 'line', start: [0, 40] },
    ],
    holes: [[
      { kind: 'line', start: [15, 15] },
      { kind: 'arc', start: [35, 15], center: [35, 20], direction: 'ccw' },
      { kind: 'line', start: [35, 25] },
      { kind: 'arc', start: [15, 25], center: [15, 20], direction: 'ccw' },
    ]],
    height: 8,
  });

  // Strip `.analytic` descriptors to simulate pure NURBS / STEP / split half-cylinder faces
  const strippedBrep = {
    ...slotBrep,
    faces: slotBrep.faces.map((f, idx) => ({
      ...f,
      analytic: undefined,
      name: f.name ?? `slot.f${idx}`,
    })),
  };

  // Find a semicircular cylindrical slot end face (surface degreeU=2, degreeV=1)
  const semiCylFace = strippedBrep.faces.find(f => f.surface.kind === 'surface' && f.surface.degreeU === 2 && f.surface.degreeV === 1);
  assert.ok(semiCylFace, 'expected semicircular cylindrical slot end face');
  const faceAnchor = deriveFaceAnchor(strippedBrep, semiCylFace.name);
  assert.equal(faceAnchor.kind, 'face-cylindrical');
  assert.ok(Math.abs(faceAnchor.radius - 5) < 1e-6, `radius=${faceAnchor.radius}`);
  assert.ok(Math.abs(Math.abs(faceAnchor.zAxis[2]) - 1) < 1e-6, `zAxis=${faceAnchor.zAxis}`);
  assert.ok(
    (Math.abs(faceAnchor.origin[0] - 15) < 1e-5 || Math.abs(faceAnchor.origin[0] - 35) < 1e-5)
      && Math.abs(faceAnchor.origin[1] - 20) < 1e-5,
    `origin=${faceAnchor.origin}`,
  );

  // Also test split #1/#2 half-cylinder face on an extruded cylinder with stripped `.analytic`
  const cylRes = evalPart([
    { id: 'cs', kind: 'sketch', profile: 'circle', center: [10, -5], radius: 6 },
    { id: 'cyl', kind: 'extrude', sketch: 'cs', height: 20 },
  ]);
  const cylBrep = cylRes.outputs[0].brep;
  const strippedCyl = { ...cylBrep, faces: cylBrep.faces.map(f => ({ ...f, analytic: undefined })) };
  const halfCylAnchor = deriveFaceAnchor(strippedCyl, 'cyl.side0');
  assert.equal(halfCylAnchor.kind, 'face-cylindrical');
  assert.ok(Math.abs(halfCylAnchor.radius - 6) < 1e-6);
  assert.ok(Math.abs(halfCylAnchor.origin[0] - 10) < 1e-5 && Math.abs(halfCylAnchor.origin[1] - (-5)) < 1e-5);

  // Also test deriveEdgeAnchor on a semicircular slot rim arc edge
  const arcEdge = slotBrep.edges.find(e => e.curve.degree === 2);
  assert.ok(arcEdge, 'expected circular/semicircular arc edge');
  const edgeAnchor = deriveEdgeAnchor(slotBrep, arcEdge.id, 'slot_arc');
  assert.equal(edgeAnchor.kind, 'face-cylindrical');
  assert.ok(Math.abs(edgeAnchor.radius - 5) < 1e-6);
  assert.ok(Math.abs(edgeAnchor.origin[1] - 20) < 1e-5);
});

test('#30987 sweepJointContactLimits detects slider stop contact while filtering out static touching pairs', () => {
  const boxOf = (w, d, h) => evalPart([
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [w, d] },
    { id: 'b', kind: 'extrude', sketch: 's', height: h },
  ]).outputs[0].brep;

  const rail = boxOf(40, 10, 4);
  const stopBlock = boxOf(6, 10, 10);
  const carriage = boxOf(8, 10, 6);

  // Rail (fixed at origin) + StopBlock (fixed/socketed into rail at x=34, z=3 — static overlapping pair!)
  // + Carriage sliding along +X from x=0 toward stopBlock at x=34 (contact at offset = 34 - 8 = 26 mm!)
  const asm = createAssembly('slider_stop_demo')
    .addPart('rail', rail, { fixed: true })
    .addPart('stop', stopBlock, { fixed: true, transform: { position: [34, 0, 3] } })
    .addPart('carriage', carriage)
    .addMate({
      id: 'slide_x',
      kind: 'slider',
      targetA: {
        part: 'rail',
        origin: [0, 5, 4],
        axis: [1, 0, 0],
        xAxis: [0, 0, 1],
      },
      targetB: {
        part: 'carriage',
        origin: [0, 5, 0],
        axis: [1, 0, 0],
        xAxis: [0, 0, 1],
      },
      orientation: 'aligned',
      minMm: 0,
      maxMm: 35,
    });

  const sweep = sweepJointContactLimits(asm, {
    mateId: 'slide_x',
    minValue: 0,
    maxValue: 32,
    steps: 16,
    refineSteps: 8,
  });

  // Static rail-stop touching pair MUST be filtered out so sweep starts collision-free!
  assert.ok(
    sweep.filteredStaticPairs.some(([a, b]) => (a === 'rail' && b === 'stop') || (a === 'stop' && b === 'rail')),
    `expected static [rail, stop] pair to be filtered: ${JSON.stringify(sweep.filteredStaticPairs)}`,
  );
  assert.ok(sweep.firstContactValue !== null, 'expected carriage to hit stopBlock');
  assert.ok(
    Math.abs(sweep.firstContactValue - 26) < 0.25,
    `expected contact near 26 mm, got ${sweep.firstContactValue}`,
  );
  assert.ok(
    sweep.contactPair && sweep.contactPair.includes('carriage') && sweep.contactPair.includes('stop'),
    `unexpected contactPair: ${JSON.stringify(sweep.contactPair)}`,
  );
});

test('#30394 Split Body propagates body and face color/appearance metadata to all output pieces', () => {
  // Build a colored B-Rep box via import-style feature or direct split test on colored B-Rep
  const base = evalPart([
    { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 10] },
    { id: 'b', kind: 'extrude', sketch: 's', height: 10 },
  ]).outputs[0].brep;
  const coloredBrep = {
    ...base,
    bodies: base.bodies.map(b => ({ ...b, color: '#2b6cb0' })),
    faces: base.faces.map(f => ({ ...f, color: f.name === 'b.top' ? '#e53e3e' : '#2b6cb0' })),
  };
  // Import colored solid via AP242 STEP 'import' feature (with surfaceColour) and split across x=10
  const coloredStep = exportStep(base, {
    surfaceColour: (_b, face) => (face ? (face.name === 'b.top' ? '#e53e3e' : '#2b6cb0') : '#2b6cb0'),
  });
  const splitRes = evalPart([
    { id: 'src', kind: 'import', step: coloredStep },
    { id: 'sp', kind: 'split', target: 'src', axis: 'x', at: 10, outputSide: 'both' },
  ]);
  assert.equal(splitRes.outputs.length, 2);
  for (const out of splitRes.outputs) {
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true);
    const hasTopRed = out.brep.faces.some(f => f.color?.toLowerCase() === '#e53e3e');
    const hasBlue = out.brep.faces.some(f => f.color?.toLowerCase() === '#2b6cb0');
    assert.ok(hasTopRed, `expected top face color #e53e3e propagated onto ${out.id}`);
    assert.ok(hasBlue, `expected side face color #2b6cb0 propagated onto ${out.id}`);
  }
});

test('Cycle #14 exotic torus/fillet/chamfer conformance fixtures (#30967, #31095, #31102, #30839, #31092) pass strict B-Rep or refuse cleanly', () => {
  const cases = [
    // #30967: Top-tangent torus Boolean cut on a plate
    [
      '#30967 torus cut',
      [
        { id: 'ps', kind: 'sketch', profile: 'rectangle', min: [-20, -20], max: [20, 20] },
        { id: 'plate', kind: 'extrude', sketch: 'ps', height: 8 },
        { id: 'cs', kind: 'sketch', profile: 'circle', center: [10, 6], radius: 2, plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] } },
        { id: 'torus', kind: 'revolve', sketch: 'cs', axis: { origin: [0, 0], direction: 'y' } },
        { id: 'cut', kind: 'difference', target: 'plate', tool: 'torus' },
      ],
    ],
    // #31095 / #31102: Adjacent unequal-radius fillets on a box corner
    [
      '#31095/#31102 multi-radius fillet',
      [
        { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
        { id: 'b', kind: 'extrude', sketch: 's', height: 12 },
        { id: 'f1', kind: 'fillet', target: 'b', edges: ['b.side0|b.top'], radius: 2 },
        { id: 'f2', kind: 'fillet', target: 'f1', edges: ['b.side1|b.top'], radius: 1.5 },
      ],
    ],
    // #30839 / #31092: Chamfer followed by opposing chamfer on thin rib
    [
      '#30839/#31092 thin-rib chamfer',
      [
        { id: 's', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [24, 4] },
        { id: 'b', kind: 'extrude', sketch: 's', height: 10 },
        { id: 'c1', kind: 'chamfer', target: 'b', edges: ['b.side0|b.top', 'b.side2|b.top'], distance: 1.2 },
      ],
    ],
  ];

  for (const [label, features] of cases) {
    try {
      const res = evalPart(features);
      assert.ok(res.outputs.length >= 1, `${label}: expected output`);
      for (const out of res.outputs) {
        const rep = checkBrep(out.brep, { strict: true });
        assert.equal(rep.valid, true, `${label}: invalid B-Rep ${rep.issues.join('; ')}`);
      }
    } catch (err) {
      assert.ok(err instanceof BarocssError, `${label}: uncaught non-BarocssError: ${err}`);
    }
  }
});
