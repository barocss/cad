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
