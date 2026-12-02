import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, assertValidBrep, evaluateCadPart, lineCurve } from '@barocss/cad';
import { commandById, type Ctx, type Values } from '../src/app/commands';
import { ruledSurfaceCommand } from '../src/app/freeformSurfaceCommands';
import { CHAT_COMMANDS } from '../src/chat/part/features';
import { checkNode } from '../src/chat/features';
import { dispatchTool, type ChatState } from '../src/chat/tools';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { emptyDoc, featureLabel, leafBodies, parentsOf, withNode, type ModelNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, exportStudioStep, type BodyResult } from '../src/engine/evaluate';
import { inspectStudioBoundaryFillCells } from '../src/engine/freeformSurface';
import { readStudioDoc } from '../src/engine/migrate';
import { toPartDocument } from '../src/engine/part';
import { captureSignatures } from '../src/engine/references';

const solid = (node: number) => ({ node, side: 'solid' as const });

function evalBodies(doc: StudioDoc): BodyResult[] {
  const r = evaluateDoc(doc, 1);
  assert.ok(r.ok, r.ok ? '' : JSON.stringify(r.error));
  return r.bodies;
}

function quadCurveLoop(points4: [number, number, number][], arcLift = 0) {
  const [p0, p1, p2, p3] = points4;
  const curvedEdge = (a: [number, number, number], b: [number, number, number], id: string) => ({
    kind: 'curve' as const,
    id,
    degree: 2,
    knots: [0, 0, 0, 1, 1, 1],
    controlPoints: [a, [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5, (a[2] + b[2]) * 0.5 + arcLift], b] as [number, number, number][],
    weights: [1, 1, 1],
  });
  return [
    curvedEdge(p0, p1, 'c0'),
    curvedEdge(p1, p2, 'c1'),
    curvedEdge(p2, p3, 'c2'),
    curvedEdge(p3, p0, 'c3'),
  ];
}

test('freeform surface commands are registered and have valid metadata & labels', () => {
  for (const id of ['surface-patch', 'ruled-surface', 'trim-surface', 'extend-surface', 'boundary-fill']) {
    const cmd = commandById(id);
    assert.ok(cmd, `missing command ${id}`);
    assert.ok(!CHAT_COMMANDS.includes(id), `${id} should be excluded from one-shot CHAT_COMMANDS`);
  }

  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  const ruledNode: ModelNode = {
    kind: 'ruled-surface',
    version: 1,
    parent: solid(1),
    edges: ['n1.side0|n1.top'],
    length: 15,
    draftAngle: 10,
  };
  assert.match(featureLabel(ruledNode, 2, [...doc.nodes, ruledNode]), /^Ruled surface 15/);
});

test('StudioDoc evaluates Ruled Surface + Patch + Extend + Trim + Boundary Fill to strict watertight Solid & updates parametrically', async () => {
  let doc: StudioDoc = { ...emptyDoc(), parameters: { skirtLen: 22, extDist: 4 } };
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });

  const baseBodies = evalBodies(doc);
  const base = baseBodies[0];
  const topFace = base.mesh.faces.find(f => f.kind === 'plane' && f.normal[2] > 0.99)!;
  const topEdges = base.mesh.edges.filter(e => e.faces.includes(topFace.index));
  const topEdgeNames = [...new Set(topEdges.flatMap(e => e.names))];
  assert.equal(topEdgeNames.length, 4);

  // 1. Ruled Skirt along top perimeter edges (parametric length)
  doc = captureSignatures(withNode(doc, {
    kind: 'ruled-surface',
    version: 1,
    parent: solid(1),
    edges: topEdgeNames,
    referenceFace: topFace.name,
    directionMode: 'normal',
    length: { parameter: 'skirtLen' },
    draftAngle: 8,
    cornerMode: 'miter',
  }), baseBodies);

  // 2. Sculpted overarching dome patch at z = 24
  doc = withNode(doc, {
    kind: 'surface-patch',
    version: 1,
    curves: quadCurveLoop([[-10, -10, 24], [50, -10, 24], [50, 40, 24], [-10, 40, 24]], 6),
    continuity: 'C0',
    bulge: 0.35,
  });

  // 3. Extend dome edge + trim check on standalone sheet
  doc = withNode(doc, {
    kind: 'extend-surface',
    version: 1,
    parent: solid(3),
    side: 'u-min',
    distance: { parameter: 'extDist' },
    mode: 'linear',
  });

  // Check inspectStudioBoundaryFillCells discovers the enclosed cell before materializing
  const tools = [
    { kind: 'plane' as const, id: 'z10', origin: [0, 0, 10] as [number, number, number], normal: [0, 0, 1] as [number, number, number] },
    { kind: 'body' as const, target: solid(2) },
    { kind: 'body' as const, target: solid(4) },
  ];
  const inspected = inspectStudioBoundaryFillCells(doc, tools);
  assert.ok(inspected.length >= 1 && inspected[0].volume > 10000);

  // 4. Boundary Fill consuming construction surfaces into one watertight solid
  const docConsuming = withNode(doc, {
    kind: 'boundary-fill',
    version: 1,
    tools,
    select: 'largest',
    consume: true,
  });

  const bodies = evalBodies(docConsuming);
  const filledBody = bodies.find(b => b.ref?.node === 5)!;
  assert.ok(filledBody, 'boundary-fill output body missing');
  assert.equal(filledBody.topology?.kind, 'solid');
  assert.equal(filledBody.topology?.openShells, 0);
  assert.equal(filledBody.topology?.boundaryEdges, 0);
  const v0 = filledBody.volume!;
  assert.ok(v0 > 15000, `expected enclosed solid volume > 15000, got ${v0}`);

  // Verify kernel strict B-rep + Euler-Poincare directly on part snapshot
  const partSnap = evaluateCadPart(toPartDocument(docConsuming));
  const kernelSolid = partSnap.outputs.find(o => o.feature === 'n5')!;
  assertValidBrep(kernelSolid.brep);
  const topo = checkBrep(kernelSolid.brep, { strict: true }).topology[0];
  assert.equal(checkBrep(kernelSolid.brep, { strict: true }).valid, true);
  assert.equal(topo.genus, 0);
  assert.equal(topo.vertices - topo.edges + topo.faces - (topo.loops - topo.faces), 2 * (topo.shells - topo.genus));

  // Keep-tools variant (consume: false) exports sheets in STEP `omitted` while keeping solid!
  const docKeeping = withNode(doc, {
    kind: 'boundary-fill',
    version: 1,
    tools,
    select: 'largest',
    consume: false,
  });
  const keepBodies = evalBodies(docKeeping);
  assert.ok(keepBodies.some(b => b.topology?.kind === 'sheet'));
  const stepRes = exportStudioStep(docKeeping, { name: 'freeform' });
  assert.ok(stepRes.omitted && stepRes.omitted.length >= 2);

  // .bcad binary save/open roundtrip preserves nodes, parameters, and exact evaluated volume
  const bcadBytes = encodeStudioFile(docConsuming);
  const opened = await readStudioFile(bcadBytes);
  assert.ok('doc' in opened, 'error' in opened ? opened.error : '');
  const parsed = readStudioDoc(JSON.stringify(opened.doc));
  assert.ok('doc' in parsed, 'error' in parsed ? parsed.error : '');
  const reopenedRead = parsed.doc;
  const reopenedBodies = evalBodies(reopenedRead);
  const reopenedSolid = reopenedBodies.find(b => b.ref?.node === 5)!;
  assert.ok(Math.abs((reopenedSolid.volume ?? 0) - v0) < 1e-6);

  // Parametric update triggers downstream Boundary Fill recomputation
  const taller: StudioDoc = { ...reopenedRead, parameters: { skirtLen: 26, extDist: 6 } };
  const tallerBodies = evalBodies(taller);
  const tallerSolid = tallerBodies.find(b => b.ref?.node === 5)!;
  assert.equal(tallerSolid.topology?.kind, 'solid');
  assert.ok((tallerSolid.volume ?? 0) > 15000);
});

test('interactive commands, trim-surface body preservation, DAG parents, and validators', () => {
  // Interactive command selection test (surfacePatch + ruledSurface + boundaryFill)
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  const b0 = evalBodies(doc);
  const topFace = b0[0].mesh.faces.find(f => f.kind === 'plane' && f.normal[2] > 0.99)!;
  const ctx: Ctx = {
    doc,
    bodies: b0,
    selection: { faces: [{ body: 0, face: topFace.index }], edges: [], bodies: [] },
  };
  assert.equal(ruledSurfaceCommand.available(ctx).ok, true);
  const ruledDoc = ruledSurfaceCommand.build!(ctx, { directionMode: 'normal', length: 8, draftAngle: 5, cornerMode: 'miter', flip: 'no' } as Values);
  assert.equal(ruledDoc.nodes.at(-1)?.kind, 'ruled-surface');

  // trim-surface consumes target sheet while leaving solid cutter in leafBodies
  let trimDoc = withNode(emptyDoc(), {
    kind: 'surface-patch',
    version: 1,
    curves: [
      lineCurve('e0', [0, 0, 0], [30, 0, 0]),
      lineCurve('e1', [30, 0, 0], [30, 30, 0]),
      lineCurve('e2', [30, 30, 0], [0, 30, 0]),
      lineCurve('e3', [0, 30, 0], [0, 0, 0]),
    ],
  });
  trimDoc = withNode(trimDoc, { kind: 'sketch', profile: 'rectangle', min: [10, 10], max: [20, 20] });
  trimDoc = withNode(trimDoc, { kind: 'extrude', sketch: 1, height: 10, from: -5 });
  trimDoc = withNode(trimDoc, {
    kind: 'trim-surface',
    version: 1,
    parent: solid(0),
    tool: { kind: 'body', target: solid(2) },
    keep: 'outside',
  });
  const leaves = leafBodies(trimDoc.nodes);
  assert.equal(leaves.some(l => l.node === 2), true, 'cutting body stays visible');
  assert.equal(leaves.some(l => l.node === 3), true, 'trimmed sheet is output leaf');
  assert.equal(leaves.some(l => l.node === 0), false, 'pre-trim sheet is consumed');
  assert.deepEqual(parentsOf(trimDoc.nodes[3]), [0]);

  const trimBodies = evalBodies(trimDoc);
  const trimmedSheet = trimBodies.find(b => b.ref?.node === 3)!;
  assert.equal(trimmedSheet.topology?.kind, 'sheet');
  assert.ok(Math.abs((trimmedSheet.area ?? 0) - 800) < 2, `holed area ~ 800 (900-100), got ${trimmedSheet.area}`);

  // Typed node validation refusals via chat checkNode
  const badPatch = checkNode({ kind: 'surface-patch', version: 1, continuity: 'G2' } as unknown as ModelNode, trimDoc.nodes, {});
  assert.ok(badPatch && badPatch.includes('continuity'));
  const badRuled = checkNode({ kind: 'ruled-surface', version: 1, length: -5, directionMode: 'normal', curves: [] } as unknown as ModelNode, trimDoc.nodes, {});
  assert.ok(badRuled && badRuled.includes('length'));
  const badFill = checkNode({ kind: 'boundary-fill', version: 1, tools: [{ kind: 'plane', origin: [0, 0, 0], normal: [0, 0, 1] }] } as unknown as ModelNode, trimDoc.nodes, {});
  assert.ok(badFill && badFill.includes('at least 2'));
  const badFillSelect = checkNode({
    kind: 'boundary-fill',
    version: 1,
    tools: [
      { kind: 'plane', origin: [0, 0, 0], normal: [0, 0, 1] },
      { kind: 'plane', origin: [0, 0, 10], normal: [0, 0, 1] },
    ],
    select: { seedPoints: [] },
  } as unknown as ModelNode, trimDoc.nodes, {});
  assert.ok(badFillSelect && badFillSelect.includes('seedPoints'));
});

test('#1293: 7-plane boundary-fill partition cells, .bcad roundtrip, controls, and refusal body preservation', async () => {
  const box6Tools = [
    { kind: 'plane' as const, id: 'xmin', origin: [0, 0, 0] as [number, number, number], normal: [-1, 0, 0] as [number, number, number] },
    { kind: 'plane' as const, id: 'ymin', origin: [0, 0, 0] as [number, number, number], normal: [0, -1, 0] as [number, number, number] },
    { kind: 'plane' as const, id: 'zmin', origin: [0, 0, 0] as [number, number, number], normal: [0, 0, -1] as [number, number, number] },
    { kind: 'plane' as const, id: 'xmax', origin: [10, 0, 0] as [number, number, number], normal: [1, 0, 0] as [number, number, number] },
    { kind: 'plane' as const, id: 'ymax', origin: [0, 20, 0] as [number, number, number], normal: [0, 1, 0] as [number, number, number] },
    { kind: 'plane' as const, id: 'zmax', origin: [0, 0, 30] as [number, number, number], normal: [0, 0, 1] as [number, number, number] },
  ];
  const box7Tools = [
    ...box6Tools,
    { kind: 'plane' as const, id: 'divide', origin: [4, 0, 0] as [number, number, number], normal: [1, 0, 0] as [number, number, number] },
  ];

  // inspectStudioBoundaryFillCells discovers both cells
  const cells7 = inspectStudioBoundaryFillCells(emptyDoc(), box7Tools);
  assert.equal(cells7.length, 2);
  assert.ok(Math.abs(cells7[0].volume - 3600) < 1e-4);
  assert.ok(Math.abs(cells7[1].volume - 2400) < 1e-4);

  // Control: 6-plane box -> 6000 mm^3, area 2200 mm^2, centroid [5, 10, 15], strict valid
  const doc6 = withNode(emptyDoc(), { kind: 'boundary-fill', version: 1, tools: box6Tools, select: 'largest' });
  const b6 = evalBodies(doc6);
  assert.equal(b6.length, 1);
  assert.ok(Math.abs((b6[0].volume ?? 0) - 6000) < 1e-4);
  assert.ok(Math.abs((b6[0].area ?? 0) - 2200) < 1e-4);
  assert.ok(Math.abs((b6[0].centroid?.[0] ?? 0) - 5) < 1e-4);

  // 7-plane seedPoints [[2, 10, 15]] -> left cell 2400 mm^3, strict valid, .bcad save/open roundtrip
  const docLeft = withNode(emptyDoc(), { kind: 'boundary-fill', version: 1, tools: box7Tools, select: { seedPoints: [[2, 10, 15]] } });
  const leftBodies = evalBodies(docLeft);
  assert.equal(leftBodies.length, 1);
  assert.ok(Math.abs((leftBodies[0].volume ?? 0) - 2400) < 1e-4);
  assert.equal(leftBodies[0].topology?.kind, 'solid');
  const partLeft = evaluateCadPart(toPartDocument(docLeft));
  assert.equal(checkBrep(partLeft.outputs[0].brep, { strict: true }).valid, true);

  const bcadBytes = encodeStudioFile(docLeft);
  const opened = await readStudioFile(bcadBytes);
  assert.ok('doc' in opened);
  const parsed = readStudioDoc(JSON.stringify(opened.doc));
  assert.ok('doc' in parsed);
  const reopenedBodies = evalBodies(parsed.doc);
  assert.ok(Math.abs((reopenedBodies[0].volume ?? 0) - 2400) < 1e-4);

  // 7-plane seedPoints [[7, 10, 15]] & "largest" -> right cell 3600 mm^3
  const docRight = withNode(emptyDoc(), { kind: 'boundary-fill', version: 1, tools: box7Tools, select: { seedPoints: [[7, 10, 15]] } });
  assert.ok(Math.abs((evalBodies(docRight)[0].volume ?? 0) - 3600) < 1e-4);
  const docLargest = withNode(emptyDoc(), { kind: 'boundary-fill', version: 1, tools: box7Tools, select: 'largest' });
  assert.ok(Math.abs((evalBodies(docLargest)[0].volume ?? 0) - 3600) < 1e-4);

  // indices [0] and [1] sum to 6000; [0, 1] reunites to 6000
  const docIdx0 = withNode(emptyDoc(), { kind: 'boundary-fill', version: 1, tools: box7Tools, select: { indices: [0] } });
  const docIdx1 = withNode(emptyDoc(), { kind: 'boundary-fill', version: 1, tools: box7Tools, select: { indices: [1] } });
  const v0 = evalBodies(docIdx0)[0].volume ?? 0;
  const v1 = evalBodies(docIdx1)[0].volume ?? 0;
  assert.ok(Math.abs(v0 + v1 - 6000) < 1e-4);
  const docMerged = withNode(emptyDoc(), { kind: 'boundary-fill', version: 1, tools: box7Tools, select: { indices: [0, 1] } });
  assert.ok(Math.abs((evalBodies(docMerged)[0].volume ?? 0) - 6000) < 1e-4);

  // Reversed divider normal [-1, 0, 0] produces identical two cells
  const box7RevTools = [
    ...box6Tools,
    { kind: 'plane' as const, id: 'divide', origin: [4, 0, 0] as [number, number, number], normal: [-1, 0, 0] as [number, number, number] },
  ];
  const docRevLeft = withNode(emptyDoc(), { kind: 'boundary-fill', version: 1, tools: box7RevTools, select: { seedPoints: [[2, 10, 15]] } });
  assert.ok(Math.abs((evalBodies(docRevLeft)[0].volume ?? 0) - 2400) < 1e-4);

  // Adding a refused 5-plane (open) boundary-fill to an existing document via add_features leaves existing bodies cleanly intact
  const evaluate = async (d: StudioDoc) => evaluateDoc(d, 1);
  const state: ChatState = { doc: docLeft, bodies: leftBodies };
  const badOutcome = await dispatchTool(state, 'add_features', {
    features: [{ kind: 'boundary-fill', version: 1, tools: box6Tools.slice(0, 5), select: 'largest' }],
  }, evaluate);
  assert.equal(badOutcome.isError, true);
  assert.equal(badOutcome.changed, false);
  assert.equal(badOutcome.state.doc.nodes.length, 1);
  assert.equal(badOutcome.state.bodies.length, 1);
  assert.ok(Math.abs((badOutcome.state.bodies[0].volume ?? 0) - 2400) < 1e-4);
});
