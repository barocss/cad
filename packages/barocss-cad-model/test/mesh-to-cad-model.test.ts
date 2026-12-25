// Model, .bcad roundtrip, Zod schema, commands, and downstream edit tests for convert-mesh-to-cad and fit-mesh-section (#1215).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { checkBrep, tessellateBrep, revolveProfile, encodeBinaryStl, readStl } from '@barocss/cad';
import { emptyDoc, withNode, parentsOf, leafBodies, isSolidNode, featureLabel } from '../src/engine/doc';
import { resolveFitMeshSectionSketch } from '../src/engine/part';
import { evaluateDoc, partBreps } from '../src/engine/evaluate';
import { meshInMM, readMeshFile } from '../src/engine/meshImport';
import { readStudioDoc } from '../src/engine/migrate';
import { ConvertMeshToCadNodeSchema, FitMeshSectionNodeSchema, parseCoreModelNode } from '../src/schema/nodes';
import { commands, type Ctx } from '../src/app/commands';

function polygonArea2D(points: readonly (readonly [unknown, unknown])[]): number {
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const [ax, ay] = points[i], [bx, by] = points[(i + 1) % points.length];
    assert.equal(typeof ax, 'number');
    assert.equal(typeof ay, 'number');
    assert.equal(typeof bx, 'number');
    assert.equal(typeof by, 'number');
    area += (ax as number) * (by as number) - (bx as number) * (ay as number);
  }
  return Math.abs(area) * 0.5;
}

function numericXY(point: readonly [unknown, unknown]): [number, number] {
  assert.equal(typeof point[0], 'number');
  assert.equal(typeof point[1], 'number');
  return [point[0] as number, point[1] as number];
}

test('convert-mesh-to-cad node converts STL mesh into strict B-rep solid, supports .bcad roundtrip & downstream hole', () => {
  // Build a holed plate STL in mm
  const rawBrep = revolveProfile({
    id: 'cyl',
    profile: [
      { kind: 'line', start: [0, 0] },
      { kind: 'line', start: [14, 0] },
      { kind: 'line', start: [14, 24] },
      { kind: 'line', start: [0, 24] },
    ],
    axis: { origin: [0, 0], direction: [0, 1] },
    angle: 360,
  });
  const m = tessellateBrep(rawBrep);
  const stl = encodeBinaryStl(m.positions, m.indices, 'cyl');
  const parsed = readStl(stl);

  let doc = withNode(emptyDoc(), {
    kind: 'mesh',
    name: 'cyl-scan',
    unit: 'mm',
    positions: Array.from(parsed),
    indices: Array.from({ length: parsed.length / 3 }, (_, i) => i),
    representation: 'facets',
  });
  doc = withNode(doc, { kind: 'convert-mesh-to-cad', parent: { node: 0, side: 'solid' } });

  assert.equal(isSolidNode(doc.nodes[1]), true);
  assert.deepEqual(parentsOf(doc.nodes[1]), [0]);
  assert.deepEqual(leafBodies(doc.nodes), [{ node: 1, side: 'solid' }]);
  assert.equal(featureLabel(doc.nodes[1], 1, doc.nodes), 'Convert mesh to B-Rep');

  // Schema & .bcad roundtrip
  ConvertMeshToCadNodeSchema.parse(doc.nodes[1]);
  parseCoreModelNode(doc.nodes[1]);
  const roundtrip = readStudioDoc(JSON.stringify(doc));
  assert.ok(!('error' in roundtrip), 'error' in roundtrip ? roundtrip.error : '');

  const evalRes = evaluateDoc(doc, 1);
  assert.ok(evalRes.ok, evalRes.ok ? '' : evalRes.error.hint);
  assert.equal(evalRes.bodies.length, 1);
  assert.notEqual(evalRes.bodies[0].family, 'faceted', 'converted body is no longer faceted mesh');
  assert.ok(evalRes.bodies[0].notes?.some(n => n.text.includes('analytic faces')));
  const breps = partBreps(doc);
  const brepOut = breps.find(b => b.key === 'b1');
  assert.ok(brepOut);
  assert.equal(checkBrep(brepOut.brep, { strict: true }).valid, true);
  assert.equal(brepOut.brep.faces.filter(f => f.analytic?.kind === 'cylinder').length, 2);
  assert.equal(brepOut.brep.faces.filter(f => f.analytic?.kind === 'plane').length, 2);

  // Also test command availability + invocation on faceted block-cm.stl
  const blockRaw = readMeshFile(
    'block-cm.stl',
    new Uint8Array(readFileSync(join(resolve(import.meta.dirname, '..'), 'test/fixtures/block-cm.stl'))),
  );
  const blockMm = meshInMM(blockRaw, 'cm');
  const meshDoc = withNode(emptyDoc(), { kind: 'mesh', name: 'block', unit: 'cm', ...blockMm, representation: 'facets' });
  const rMesh = evaluateDoc(meshDoc, 2);
  assert.ok(rMesh.ok);
  const cmd = commands.find(c => c.id === 'convert-mesh-to-cad')!;
  const ctx: Ctx = { doc: meshDoc, bodies: rMesh.bodies, selection: { bodies: [0], faces: [], edges: [] } };
  assert.equal(cmd.available(ctx).ok, true);
  const nextDoc = cmd.build!(ctx, cmd.defaults!(ctx));
  const rConverted = evaluateDoc(nextDoc, 3);
  assert.ok(rConverted.ok, rConverted.ok ? '' : `${rConverted.error.hint} :: ${rConverted.error.detail}`);
  assert.ok(Math.abs(rConverted.bodies[0].volume! - 7000) < 1e-3, `converted volume ${rConverted.bodies[0].volume}`);
});

test('fit-mesh-section node slices mesh into usable 2D sketch profile for extrude & passes schema', () => {
  const blockRaw = readMeshFile(
    'block-cm.stl',
    new Uint8Array(readFileSync(join(resolve(import.meta.dirname, '..'), 'test/fixtures/block-cm.stl'))),
  );
  const blockMm = meshInMM(blockRaw, 'cm'); // 40 x 20 x 10 mm block with 10x10 mm notch
  let doc = withNode(emptyDoc(), { kind: 'mesh', name: 'block', unit: 'cm', ...blockMm, representation: 'facets' });
  doc = withNode(doc, { kind: 'fit-mesh-section', target: { node: 0, side: 'solid' }, plane: 'xy', offset: 5 });
  assert.equal(isSolidNode(doc.nodes[1]), false);
  assert.deepEqual(parentsOf(doc.nodes[1]), [0]);
  assert.equal(featureLabel(doc.nodes[1], 1, doc.nodes), 'Section curves @ 5');
  FitMeshSectionNodeSchema.parse(doc.nodes[1]);

  // Interactive Extrude command can pick & build directly from the fit-mesh-section node
  const resolvedSketch = resolveFitMeshSectionSketch(doc, 1);
  assert.equal(resolvedSketch.kind, 'sketch');
  assert.equal(resolvedSketch.profile, 'loop');
  assert.ok(resolvedSketch.plane);
  assert.deepEqual(resolvedSketch.plane.origin, [0, 0, 5]);
  assert.equal(resolvedSketch.segments.length, 4);
  assert.equal(resolvedSketch.holes?.length, 1);
  const outerArea = polygonArea2D(resolvedSketch.segments.map(s => s.start));
  const holeArea = polygonArea2D(resolvedSketch.holes![0].map(s => s.start));
  assert.ok(Math.abs(outerArea - 800) < 1e-3, `outer area ${outerArea}`);
  assert.ok(Math.abs(holeArea - 100) < 1e-3, `hole area ${holeArea}`);
  assert.ok(Math.abs((outerArea - holeArea) - 700) < 1e-3);
  const secEval = evaluateDoc(doc, 2);
  assert.ok(secEval.ok);
  const extCmd = commands.find(c => c.id === 'extrude')!;
  const extCtx: Ctx = { doc, bodies: secEval.bodies, selection: { bodies: [], faces: [], edges: [], sketches: [1] } };
  const extAvail = extCmd.available(extCtx);
  assert.equal(extAvail.ok, true, extAvail.ok ? '' : extAvail.reason);
  const extBuilt = extCmd.build!(extCtx, { ...extCmd.defaults!(extCtx), h: 15 });
  assert.equal(extBuilt.nodes.at(-1)?.kind, 'extrude');

  doc = withNode(doc, { kind: 'extrude', sketch: 1, height: 15 });
  const roundtrip = readStudioDoc(JSON.stringify(doc));
  assert.ok(!('error' in roundtrip), 'error' in roundtrip ? roundtrip.error : '');

  const evalRes = evaluateDoc(doc, 1);
  assert.ok(evalRes.ok, evalRes.ok ? '' : `${evalRes.error.hint} :: ${evalRes.error.detail}`);
  // Leaves original mesh b0 plus new extruded body b2
  assert.equal(evalRes.bodies.length, 2);
  const extrudedBody = evalRes.bodies.find(b => b.key === 'b2');
  assert.ok(extrudedBody);
  assert.ok(Math.abs(extrudedBody.volume! - (40 * 20 - 10 * 10) * 15) < 1e-3, `volume mm3: ${extrudedBody.volume}`);
});

test('fit-mesh-section resolves analytic Box solid via command and resolveFitMeshSectionSketch (#1321)', () => {
  const boxCmd = commands.find(c => c.id === 'box')!;
  const fitCmd = commands.find(c => c.id === 'fit-mesh-section')!;
  const emptyEval = evaluateDoc(emptyDoc(), 0);
  assert.ok(emptyEval.ok);

  let doc = boxCmd.build!({ doc: emptyDoc(), bodies: emptyEval.bodies, selection: { bodies: [], faces: [], edges: [] } }, { w: 20, d: 20, h: 10, x: 0, y: 0, z: 0 });
  const boxEval = evaluateDoc(doc, 1);
  assert.ok(boxEval.ok);
  assert.equal(boxEval.bodies.length, 1);
  assert.ok(Math.abs(boxEval.bodies[0].volume! - 4000) < 1e-3);

  const fitCtx: Ctx = { doc, bodies: boxEval.bodies, selection: { bodies: [0], faces: [], edges: [] } };
  assert.equal(fitCmd.available(fitCtx).ok, true);
  doc = fitCmd.build!(fitCtx, { plane: 'xy', offset: 5 });
  assert.equal(doc.nodes[2].kind, 'fit-mesh-section');

  const roundtrip = readStudioDoc(JSON.stringify(doc));
  assert.ok(!('error' in roundtrip), 'error' in roundtrip ? roundtrip.error : '');
  const sketch = resolveFitMeshSectionSketch(roundtrip.doc, 2);
  assert.equal(sketch.kind, 'sketch');
  assert.equal(sketch.profile, 'loop');
  assert.ok(sketch.plane);
  assert.deepEqual(sketch.plane.origin, [0, 0, 5]);
  assert.deepEqual(sketch.plane.normal, [0, 0, 1]);
  assert.deepEqual(sketch.plane.xAxis, [1, 0, 0]);
  assert.equal(sketch.segments.length, 4);
  assert.ok(sketch.segments.every(s => s.kind === 'line'));
  const pts = sketch.segments.map(s => numericXY(s.start));
  const xs = pts.map(p => p[0]);
  const ys = pts.map(p => p[1]);
  assert.ok(Math.abs(Math.min(...xs) - 0) < 1e-6 && Math.abs(Math.max(...xs) - 20) < 1e-6);
  assert.ok(Math.abs(Math.min(...ys) - 0) < 1e-6 && Math.abs(Math.max(...ys) - 20) < 1e-6);
  assert.ok(Math.abs(polygonArea2D(pts) - 400) < 1e-3);

  // Downstream extrude from the fit-mesh-section node works end-to-end
  const extDoc = withNode(roundtrip.doc, { kind: 'extrude', sketch: 2, height: 10 });
  const extEval = evaluateDoc(extDoc, 2);
  assert.ok(extEval.ok, extEval.ok ? '' : `${extEval.error.hint} :: ${extEval.error.detail}`);
  const extruded = extEval.bodies.find(b => b.key === 'b3');
  assert.ok(extruded);
  assert.ok(Math.abs(extruded.volume! - 4000) < 1e-3, `extruded box section volume: ${extruded.volume}`);
});

test('fit-mesh-section resolves Cylinder, extruded holed/split analytic solids, and planeRef (#1321)', () => {
  // 1) Analytic Cylinder -> exact circle sketch + downstream extrude
  const cylCmd = commands.find(c => c.id === 'cylinder')!;
  let cylDoc = cylCmd.build!({ doc: emptyDoc(), bodies: [], selection: { bodies: [], faces: [], edges: [] } }, { r: 10, h: 20, x: 0, y: 0, z: 0 });
  cylDoc = withNode(cylDoc, { kind: 'fit-mesh-section', target: { node: 1, side: 'solid' }, plane: 'xy', offset: 10 });
  const cylSketch = resolveFitMeshSectionSketch(cylDoc, 2);
  assert.equal(cylSketch.kind, 'sketch');
  assert.equal(cylSketch.profile, 'circle');
  if (cylSketch.profile === 'circle') {
    const [cx, cy] = numericXY(cylSketch.center);
    assert.ok(Math.hypot(cx, cy) < 1e-4);
    assert.equal(typeof cylSketch.radius, 'number');
    assert.ok(Math.abs((cylSketch.radius as number) - 10) < 1e-4, `cylinder radius ${cylSketch.radius}`);
  }
  assert.ok(cylSketch.plane);
  assert.deepEqual(cylSketch.plane.origin, [0, 0, 10]);

  const cylExtEval = evaluateDoc(withNode(cylDoc, { kind: 'extrude', sketch: 2, height: 5 }), 1);
  assert.ok(cylExtEval.ok, cylExtEval.ok ? '' : `${cylExtEval.error.hint} :: ${cylExtEval.error.detail}`);
  const cylExtBody = cylExtEval.bodies.find(b => b.key === 'b3');
  assert.ok(cylExtBody);
  assert.ok(Math.abs(cylExtBody.volume! - Math.PI * 100 * 5) < 1e-1);

  // 2) Extruded analytic plate with hole + construction plane (midplane) + split body side
  let plateDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 20] });
  plateDoc = withNode(plateDoc, { kind: 'extrude', sketch: 0, height: 10 });
  plateDoc = withNode(plateDoc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [20, 10], radius: 4, axis: 'z', side: 'max' });
  plateDoc = withNode(plateDoc, {
    kind: 'midplane',
    a: { kind: 'face', parent: { node: 2, side: 'solid' }, faces: ['n1.bottom'] },
    b: { kind: 'face', parent: { node: 2, side: 'solid' }, faces: ['n1.top'] },
  });
  plateDoc = withNode(plateDoc, { kind: 'fit-mesh-section', target: { node: 2, side: 'solid' }, planeRef: 3 });

  const plateSketch = resolveFitMeshSectionSketch(plateDoc, 4);
  assert.equal(plateSketch.kind, 'sketch');
  assert.equal(plateSketch.profile, 'loop');
  assert.equal(plateSketch.segments.length, 4);
  assert.equal(plateSketch.holes?.length, 1);
  assert.ok(plateSketch.plane);
  assert.ok(Math.abs(plateSketch.plane.origin[2] - 5) < 1e-6);
  assert.ok(Math.abs(polygonArea2D(plateSketch.segments.map(s => s.start)) - 800) < 1e-3);

  const plateExtEval = evaluateDoc(withNode(plateDoc, { kind: 'extrude', sketch: 4, height: 6 }), 1);
  assert.ok(plateExtEval.ok, plateExtEval.ok ? '' : `${plateExtEval.error.hint} :: ${plateExtEval.error.detail}`);
  const reExtrudedPlate = plateExtEval.bodies.find(b => b.key === 'b5');
  assert.ok(reExtrudedPlate);
  const expectedVol = (40 * 20 - Math.PI * 16) * 6;
  assert.ok(Math.abs(reExtrudedPlate.volume! - expectedVol) / expectedVol < 2e-3);

  // 3) Split solid half (`side: 'negative'`) sliced along XZ
  let splitDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] });
  splitDoc = withNode(splitDoc, { kind: 'extrude', sketch: 0, height: 10 });
  splitDoc = withNode(splitDoc, { kind: 'split', parent: { node: 1, side: 'solid' }, at: 8, axis: 'x' });
  splitDoc = withNode(splitDoc, { kind: 'fit-mesh-section', target: { node: 2, side: 'negative' }, plane: 'xy', offset: 5 });
  const splitSketch = resolveFitMeshSectionSketch(splitDoc, 3);
  assert.equal(splitSketch.profile, 'loop');
  assert.ok(Math.abs(polygonArea2D(splitSketch.segments.map(s => s.start)) - 160) < 1e-3);
});

function makeRegularPrismMesh(sides: number, radius: number, height: number) {
  const positions: number[] = [];
  const indices: number[] = [];
  for (let ring = 0; ring < 2; ring++) {
    const z = ring === 0 ? 0 : height;
    for (let i = 0; i < sides; i++) {
      const a = (2 * Math.PI * i) / sides;
      positions.push(radius * Math.cos(a), radius * Math.sin(a), z);
    }
  }
  const bottomCenter = 2 * sides;
  const topCenter = 2 * sides + 1;
  positions.push(0, 0, 0, 0, 0, height);
  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides;
    const b0 = i, b1 = next;
    const t0 = sides + i, t1 = sides + next;
    indices.push(b0, b1, t1, b0, t1, t0);
    indices.push(bottomCenter, b1, b0);
    indices.push(topCenter, t0, t1);
  }
  return { positions, indices };
}

function makePlateWithRegularHoleMesh(halfX: number, halfY: number, sides: number, radius: number, height: number) {
  const qCount = sides / 4;
  const holePts: [number, number][] = [];
  for (let i = 0; i < sides; i++) {
    const a = (2 * Math.PI * i) / sides;
    holePts.push([radius * Math.cos(a), radius * Math.sin(a)]);
  }
  const outerCorners: [number, number][] = [[halfX, halfY], [-halfX, halfY], [-halfX, -halfY], [halfX, -halfY]];
  const positions: number[] = [];
  const indices: number[] = [];
  for (const z of [0, height]) {
    for (const [x, y] of outerCorners) positions.push(x, y, z);
    for (const [x, y] of holePts) positions.push(x, y, z);
  }
  const stride = 4 + sides;
  for (let q = 0; q < 4; q++) {
    const qNext = (q + 1) % 4;
    indices.push(q, qNext, stride + qNext, q, stride + qNext, stride + q);
  }
  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides;
    indices.push(4 + next, 4 + i, stride + 4 + i, 4 + next, stride + 4 + i, stride + 4 + next);
  }
  for (let q = 0; q < 4; q++) {
    const cPrev = (q + 3) % 4;
    const hStart = q * qCount;
    indices.push(cPrev, 4 + hStart, q);
    indices.push(stride + cPrev, stride + q, stride + 4 + hStart);
    for (let k = 0; k < qCount; k++) {
      const i0 = 4 + ((hStart + k) % sides);
      const i1 = 4 + ((hStart + k + 1) % sides);
      indices.push(q, i0, i1);
      indices.push(stride + q, stride + i1, stride + i0);
    }
  }
  return { positions, indices };
}

test('fit-mesh-section (#1359): refuses coarse 16-sided R10 circle at 0.01 mm arcTolerance across .bcad reopen & extrude, while admitting loose, fine, and analytic controls', () => {
  const R = 10, H = 10;
  const expectedPrism16Vol = 16 * 0.5 * R * R * Math.sin((2 * Math.PI) / 16) * H;
  const expectedCylVol = Math.PI * R * R * H;

  // 1) Coarse 16-sided prism at 0.01 mm tolerance retains 16-segment polyline and preserves prism volume
  const prism16 = makeRegularPrismMesh(16, R, H);
  let doc16Tight = withNode(emptyDoc(), { kind: 'mesh', name: 'prism16', unit: 'mm', ...prism16, representation: 'facets' });
  doc16Tight = withNode(doc16Tight, { kind: 'fit-mesh-section', target: { node: 0, side: 'solid' }, plane: 'xy', offset: 5, arcTolerance: 0.01 });
  doc16Tight = withNode(doc16Tight, { kind: 'extrude', sketch: 1, height: H });

  const reopen16Tight = readStudioDoc(JSON.stringify(doc16Tight));
  assert.ok(!('error' in reopen16Tight), 'error' in reopen16Tight ? reopen16Tight.error : '');
  const sketch16Tight = resolveFitMeshSectionSketch(reopen16Tight.doc, 1);
  assert.equal(sketch16Tight.kind, 'sketch');
  assert.equal(sketch16Tight.profile, 'loop');
  if (sketch16Tight.profile === 'loop') {
    assert.equal(sketch16Tight.segments.length, 16);
    assert.ok(sketch16Tight.segments.every(s => s.kind === 'line'));
  }
  const eval16Tight = evaluateDoc(reopen16Tight.doc, 1);
  assert.ok(eval16Tight.ok, eval16Tight.ok ? '' : `${eval16Tight.error.hint} :: ${eval16Tight.error.detail}`);
  const body16Tight = eval16Tight.bodies.find(b => b.key === 'b2');
  assert.ok(body16Tight);
  assert.ok(Math.abs(body16Tight.volume! - expectedPrism16Vol) < 1e-2, `prism16 tight volume ${body16Tight.volume}`);

  // 2) Same 16-sided prism at loose 0.25 mm tolerance admits R10 circle
  let doc16Loose = withNode(emptyDoc(), { kind: 'mesh', name: 'prism16', unit: 'mm', ...prism16, representation: 'facets' });
  doc16Loose = withNode(doc16Loose, { kind: 'fit-mesh-section', target: { node: 0, side: 'solid' }, plane: 'xy', offset: 5, arcTolerance: 0.25 });
  doc16Loose = withNode(doc16Loose, { kind: 'extrude', sketch: 1, height: H });
  const sketch16Loose = resolveFitMeshSectionSketch(doc16Loose, 1);
  assert.equal(sketch16Loose.profile, 'circle');
  if (sketch16Loose.profile === 'circle') {
    assert.ok(Math.abs((sketch16Loose.radius as number) - R) < 1e-5);
  }
  const eval16Loose = evaluateDoc(doc16Loose, 1);
  assert.ok(eval16Loose.ok);
  const body16Loose = eval16Loose.bodies.find(b => b.key === 'b2');
  assert.ok(body16Loose && Math.abs(body16Loose.volume! - expectedCylVol) < 1e-1);

  // 3) Fine 128-sided prism at 0.01 mm tolerance admits R10 circle
  const prism128 = makeRegularPrismMesh(128, R, H);
  let doc128Tight = withNode(emptyDoc(), { kind: 'mesh', name: 'prism128', unit: 'mm', ...prism128, representation: 'facets' });
  doc128Tight = withNode(doc128Tight, { kind: 'fit-mesh-section', target: { node: 0, side: 'solid' }, plane: 'xy', offset: 5, arcTolerance: 0.01 });
  doc128Tight = withNode(doc128Tight, { kind: 'extrude', sketch: 1, height: H });
  const reopen128 = readStudioDoc(JSON.stringify(doc128Tight));
  assert.ok(!('error' in reopen128), 'error' in reopen128 ? reopen128.error : '');
  const sketch128 = resolveFitMeshSectionSketch(reopen128.doc, 1);
  assert.equal(sketch128.profile, 'circle');
  const eval128 = evaluateDoc(reopen128.doc, 1);
  assert.ok(eval128.ok);
  const body128 = eval128.bodies.find(b => b.key === 'b2');
  assert.ok(body128 && Math.abs(body128.volume! - expectedCylVol) < 1e-1);

  // 4) Hole loop: 16-sided R10 hole refuses circle at 0.01 mm and admits circle at 0.25 mm
  const hole16 = makePlateWithRegularHoleMesh(20, 20, 16, R, H);
  let docHoleTight = withNode(emptyDoc(), { kind: 'mesh', name: 'plateHole16', unit: 'mm', ...hole16, representation: 'facets' });
  docHoleTight = withNode(docHoleTight, { kind: 'fit-mesh-section', target: { node: 0, side: 'solid' }, plane: 'xy', offset: 5, arcTolerance: 0.01 });
  docHoleTight = withNode(docHoleTight, { kind: 'extrude', sketch: 1, height: H });
  const sketchHoleTight = resolveFitMeshSectionSketch(docHoleTight, 1);
  assert.equal(sketchHoleTight.profile, 'loop');
  assert.equal(sketchHoleTight.holes?.length, 1);
  assert.equal(sketchHoleTight.holes![0].length, 16);
  assert.ok(sketchHoleTight.holes![0].every(s => s.kind === 'line'));
  const evalHoleTight = evaluateDoc(docHoleTight, 1);
  assert.ok(evalHoleTight.ok);
  const bodyHoleTight = evalHoleTight.bodies.find(b => b.key === 'b2');
  assert.ok(bodyHoleTight && Math.abs(bodyHoleTight.volume! - (1600 * H - expectedPrism16Vol)) < 1e-2);

  let docHoleLoose = withNode(emptyDoc(), { kind: 'mesh', name: 'plateHole16', unit: 'mm', ...hole16, representation: 'facets' });
  docHoleLoose = withNode(docHoleLoose, { kind: 'fit-mesh-section', target: { node: 0, side: 'solid' }, plane: 'xy', offset: 5, arcTolerance: 0.25 });
  const sketchHoleLoose = resolveFitMeshSectionSketch(docHoleLoose, 1);
  assert.equal(sketchHoleLoose.profile, 'loop');
  assert.equal(sketchHoleLoose.holes?.length, 1);
  assert.equal(sketchHoleLoose.holes![0].length, 2);
  assert.ok(sketchHoleLoose.holes![0].every(s => s.kind === 'arc'));

  // 5) Analytic Cylinder control at tight 0.01 mm arcTolerance still resolves R10 circle
  const cylCmd = commands.find(c => c.id === 'cylinder')!;
  let cylDoc = cylCmd.build!({ doc: emptyDoc(), bodies: [], selection: { bodies: [], faces: [], edges: [] } }, { r: R, h: 20, x: 0, y: 0, z: 0 });
  cylDoc = withNode(cylDoc, { kind: 'fit-mesh-section', target: { node: 1, side: 'solid' }, plane: 'xy', offset: 10, arcTolerance: 0.01 });
  const cylSketch = resolveFitMeshSectionSketch(cylDoc, 2);
  assert.equal(cylSketch.profile, 'circle');
  if (cylSketch.profile === 'circle') {
    assert.ok(Math.abs((cylSketch.radius as number) - R) < 1e-4);
  }
});

test('fit-mesh-section (#5444): resolves single faceted mesh body even with empty/stale selection and refuses ambiguously without TypeError', () => {
  const fitCmd = commands.find(c => c.id === 'fit-mesh-section')!;
  const decimateCmd = commands.find(c => c.id === 'decimate')!;
  const convertCmd = commands.find(c => c.id === 'convert-mesh-to-cad')!;
  assert.ok(fitCmd && decimateCmd && convertCmd);

  // Case A: Solid + converted faceted mesh body in the same document, launched with empty selection
  const boxMesh = makeRegularPrismMesh(4, 20, 20);
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 20 });
  doc = withNode(doc, { kind: 'mesh', name: 'Box Mesh 1', unit: 'mm', ...boxMesh, representation: 'facets' });
  const ev = evaluateDoc(doc, 2);
  assert.ok(ev.ok);
  assert.equal(ev.bodies.length, 2);

  const emptySel = { bodies: [] as number[], faces: [], edges: [] };
  const ctxEmpty = { doc, bodies: ev.bodies, selection: emptySel };
  assert.equal(fitCmd.available(ctxEmpty).ok, true, 'fit-mesh-section must resolve single faceted mesh when selection is empty');
  const defs = fitCmd.defaults!(ctxEmpty);
  assert.equal(defs.plane, 'xy');
  assert.equal(defs.offset, 10, 'defaults must compute midpoint Z=10 of Box Mesh 1');

  const builtDoc = fitCmd.build!(ctxEmpty, { plane: 'xy', offset: 10 });
  const fitNode = builtDoc.nodes[builtDoc.nodes.length - 1];
  assert.equal(fitNode.kind, 'fit-mesh-section');
  if (fitNode.kind === 'fit-mesh-section') {
    assert.equal(fitNode.target.node, 2, 'must bind to the faceted mesh node (index 2)');
  }
  const sketch = resolveFitMeshSectionSketch(builtDoc, builtDoc.nodes.length - 1);
  assert.equal(sketch.profile, 'loop');
  assert.equal(sketch.segments.length, 4);

  // Case B: Hollow cylinder mesh (concentric 2-loop section) with stale out-of-range selection index
  const holeMesh = makePlateWithRegularHoleMesh(20, 20, 64, 4, 30);
  const docHole = withNode(emptyDoc(), { kind: 'mesh', name: 'Hollow Mesh 1', unit: 'mm', ...holeMesh, representation: 'facets' });
  const evHole = evaluateDoc(docHole, 1);
  assert.ok(evHole.ok);
  const ctxStale = { doc: docHole, bodies: evHole.bodies, selection: { bodies: [99], faces: [], edges: [] } };
  const builtHole = fitCmd.build!(ctxStale, { plane: 'xy', offset: 15 });
  const holeSketch = resolveFitMeshSectionSketch(builtHole, builtHole.nodes.length - 1);
  assert.equal(holeSketch.profile, 'loop');
  assert.equal(holeSketch.holes?.length, 1);

  // Case C2: Explicitly selecting a point-cloud body must NOT fall through to an unselected faceted mesh body
  const pcBodies = [...ev.bodies, { ...ev.bodies[1], key: 'b99', family: 'point-cloud' as const }];
  const ctxPcSelected = { doc, bodies: pcBodies, selection: { bodies: [2], faces: [], edges: [] } };
  assert.equal(fitCmd.available(ctxPcSelected).ok, false, 'selecting a point-cloud body must not fall through to an unselected mesh');
  assert.throws(
    () => fitCmd.build!(ctxPcSelected, { plane: 'xy', offset: 10 }),
    (err: unknown) => err instanceof Error && !(err instanceof TypeError) && /BAD_REFERENCE/.test(err.message),
  );

  // Case D: Ambiguous 2 faceted meshes with empty selection -> structured BAD_REFERENCE refusal (never TypeError)
  let twoMeshDoc = withNode(emptyDoc(), { kind: 'mesh', name: 'M1', unit: 'mm', ...boxMesh, representation: 'facets' });
  twoMeshDoc = withNode(twoMeshDoc, { kind: 'mesh', name: 'M2', unit: 'mm', ...boxMesh, representation: 'facets' });
  const evTwo = evaluateDoc(twoMeshDoc, 1);
  assert.ok(evTwo.ok);
  const ctxAmbiguous = { doc: twoMeshDoc, bodies: evTwo.bodies, selection: emptySel };
  assert.equal(fitCmd.available(ctxAmbiguous).ok, false);
  assert.throws(
    () => fitCmd.build!(ctxAmbiguous, { plane: 'xy', offset: 10 }),
    (err: unknown) => err instanceof Error && !(err instanceof TypeError) && /BAD_REFERENCE/.test(err.message),
  );
  assert.throws(
    () => convertCmd.build!(ctxAmbiguous, { planarAngle: 2.5, smoothAngle: 42, keepUnrecognizedFacets: 'keep' }),
    (err: unknown) => err instanceof Error && !(err instanceof TypeError) && /BAD_REFERENCE/.test(err.message),
  );
  assert.throws(
    () => decimateCmd.build!(ctxAmbiguous, { target: 'ratio', keep: 50, triangles: 10, maxError: 0, crease: 0 }),
    (err: unknown) => err instanceof Error && !(err instanceof TypeError) && /BAD_REFERENCE/.test(err.message),
  );
});
