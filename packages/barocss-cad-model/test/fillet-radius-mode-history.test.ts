import test from 'node:test';
import assert from 'node:assert/strict';
import { CadPartLimits, checkBrep } from '@barocss/cad';
import { rectanglePart, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, partBreps } from '../src/engine/evaluate';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { signaturesOf } from '../src/engine/rematch';
import { toSig } from '../src/engine/references';
import {
  diagnoseFilletRadiusMode,
  diagnoseVariableFilletSelection,
  filletRadiusMode,
  setFilletRadiusMode,
  setFilletRadiusModeChecked,
} from '../src/app/filletRadiusMode';
import { editFields } from '../src/app/editFields';
import { editCommand } from '../src/app/editCommand';
import { commands, type Ctx } from '../src/app/commands';

function fixture(fractional = false): StudioDoc {
  const doc = rectanglePart(40, 30, 10);
  if (fractional) {
    const sk = doc.nodes[0], ex = doc.nodes[1];
    assert.ok(sk.kind === 'sketch' && sk.profile === 'rectangle' && ex.kind === 'extrude');
    sk.min = [-0, 0.123456789];
    sk.max = [40.234567891, 30.876543219];
    ex.from = 0.345678912;
  }
  const result = evaluateDoc(doc, 0);
  assert.ok(result.ok);
  const name = 'n1.side0|n1.top', sig = signaturesOf(result.bodies[0]).edges.get(name)!;
  return { ...doc, nodes: [...doc.nodes, { id: 'finish', kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: [name], radius: 2, sigs: { [name]: toSig(sig) } }] };
}
function change(doc: StudioDoc, mutate: (f: Record<string, any>) => void) { const nodes = structuredClone(doc.nodes); mutate(nodes[2]); return nodes; }

test('constant and exact equal varying round trip preserves native volume, original document and edge signatures', () => {
  const doc = fixture(), original = structuredClone(doc), info = filletRadiusMode(doc.nodes, 2);
  assert.equal(info?.mode, 'constant');
  const nodes = setFilletRadiusMode(doc.nodes, 2, 'varying'), f = nodes[2];
  assert.ok(f.kind === 'fillet');
  assert.equal(filletRadiusMode(nodes, 2)?.mode, 'varying');
  assert.deepEqual(f.radii?.map(p => p.radius), [2, 2]);
  assert.deepEqual(f.radii?.map(p => p.at), info?.ends);
  for (const n of [doc.nodes, nodes, setFilletRadiusMode(nodes, 2, 'constant')]) {
    const r = evaluateDoc({ ...doc, nodes: n }, 1);
    assert.ok(r.ok);
    assert.ok(Math.abs(r.bodies[0].volume! - (12000 - 40 * 4 * (1 - Math.PI / 4))) < 1e-7);
  }
  assert.deepEqual(setFilletRadiusMode(nodes, 2, 'constant'), doc.nodes);
  assert.deepEqual(doc, original);
  assert.equal(nodes[0], doc.nodes[0]);
  assert.equal(f.sigs, (doc.nodes[2] as typeof f).sigs);
});

test('fractional endpoints are exact box corners, not rounded signature reconstruction; reversed endpoints and JSON zero work', () => {
  const doc = fixture(true), nodes = setFilletRadiusMode(doc.nodes, 2, 'varying'), f = nodes[2];
  assert.ok(f.kind === 'fillet' && f.radii);
  assert.ok(f.radii[0].at.some(v => v !== Math.round(v * 1e6) / 1e6));
  f.radii.reverse();
  assert.equal(filletRadiusMode(nodes, 2)?.mode, 'varying');
  assert.deepEqual(setFilletRadiusMode(nodes, 2, 'constant'), doc.nodes);
  assert.ok(filletRadiusMode(JSON.parse(JSON.stringify(nodes)), 2));
  const result = evaluateDoc({ ...doc, nodes }, 1);
  assert.ok(result.ok);
});

test('invalid choices and stale setters preserve nodes; numeric binding and special features excluded with structured reasons', () => {
  const doc = fixture();
  for (const value of ['bad', undefined, null, 0, 'constant']) assert.deepEqual(setFilletRadiusMode(doc.nodes, 2, value), doc.nodes);
  const cases: [(f: any) => void, string][] = [
    [(f: any) => f.radius = { parameter: 'R' }, 'PARAMETER_BOUND'],
    [(f: any) => f.radius = 0, 'INVALID_RADIUS'],
    [(f: any) => f.radius = -2, 'INVALID_RADIUS'],
    [(f: any) => f.radius = NaN, 'INVALID_RADIUS'],
    [(f: any) => f.radius = Infinity, 'INVALID_RADIUS'],
    [(f: any) => f.radius = -Infinity, 'INVALID_RADIUS'],
    [(f: any) => f.radius = 10001, 'INVALID_RADIUS'],
    [(f: any) => f.held = true, 'FEATURE_HELD'],
    [(f: any) => f.made = {}, 'GENERATED_FEATURE'],
    [(f: any) => f.edgeRadii = [2], 'PER_EDGE_RADII'],
    [(f: any) => f.section = { kind: 'conic', rho: NaN }, 'INVALID_CONIC_RHO'],
    [(f: any) => f.section = { kind: 'conic', rho: 1 }, 'INVALID_CONIC_RHO'],
    [(f: any) => f.edges.push('other'), 'MISSING_OR_INVALID_SIGNATURE'],
    [(f: any) => f.parent.node = 0, 'INVALID_PARENT'],
  ];
  for (const [mutate, expectedCode] of cases) {
    const nodes = change(doc, mutate), before = structuredClone(nodes);
    const diag = diagnoseFilletRadiusMode(nodes, 2);
    assert.equal(diag.eligible, false, `expected ineligible for ${expectedCode}`);
    assert.equal(diag.code, expectedCode);
    assert.ok(diag.reason.length > 10, `expected user-facing reason for ${expectedCode}`);
    assert.equal(filletRadiusMode(nodes, 2), undefined);
    const checked = setFilletRadiusModeChecked(nodes, 2, 'varying');
    assert.equal(checked.ok, false);
    assert.deepEqual(checked.nodes, before);
  }
  assert.equal(filletRadiusMode(doc.nodes, 1), undefined);
  assert.equal(diagnoseFilletRadiusMode(doc.nodes, 1).eligible, false);
  // Conic section and downstream features are now eligible on base-part fillets (#4873).
  assert.equal(filletRadiusMode(change(doc, f => f.section = { kind: 'conic', rho: 0.5 }), 2)?.mode, 'constant');
  assert.equal(filletRadiusMode([...doc.nodes, doc.nodes[0]], 2)?.mode, 'constant');
});

test('missing, malformed, shared, stale or nonaxis signatures fail closed with structured codes', () => {
  const doc = fixture();
  for (const mutate of [
    (f: any) => delete f.sigs,
    (f: any) => f.sigs = {},
    (f: any) => f.sigs.extra = f.sigs[f.edges[0]],
    (f: any) => f.sigs[f.edges[0]].n = 1,
    (f: any) => f.sigs[f.edges[0]].p = null,
    (f: any) => f.sigs[f.edges[0]].p[0] += 1,
    (f: any) => f.sigs[f.edges[0]].d = [0.5, 0.5, 0],
    (f: any) => f.sigs[f.edges[0]].s = Infinity,
  ]) {
    const diag = diagnoseFilletRadiusMode(change(doc, mutate), 2);
    assert.equal(diag.eligible, false);
    assert.ok(diag.reason.length > 0);
    assert.equal(filletRadiusMode(change(doc, mutate), 2), undefined);
  }
});

test('unequal, zero, bound, interior, malformed and off-edge stations cannot collapse into constant without allowCollapse', () => {
  const doc = fixture();
  doc.nodes = setFilletRadiusMode(doc.nodes, 2, 'varying');
  for (const mutate of [
    (f: any) => f.radii[1].radius = 3,
    (f: any) => f.radii[1].radius = 0,
    (f: any) => f.radii[1].radius = { parameter: 'R' },
    (f: any) => f.radii.push(f.radii[0]),
    (f: any) => f.radii[0].fraction = 0.2,
    (f: any) => delete f.radii[0].atEnd,
    (f: any) => f.radii[0].at[0] += 0.001,
    (f: any) => f.radii[0] = null,
    (f: any) => f.radii[1].at = [...f.radii[0].at],
  ]) {
    const nodes = change(doc, mutate);
    const diag = diagnoseFilletRadiusMode(nodes, 2);
    assert.equal(diag.eligible, false);
    assert.ok(diag.reason.length > 0);
    assert.equal(filletRadiusMode(nodes, 2), undefined);
    assert.deepEqual(setFilletRadiusMode(nodes, 2, 'constant'), nodes);
  }
});

test('rounded ambiguity, collapsed and nonfinite boxes are refused; negative direction orders exact endpoints', () => {
  const doc = fixture();
  const nodes = structuredClone(doc.nodes), sk = nodes[0], f = nodes[2];
  assert.ok(sk.kind === 'sketch' && sk.profile === 'rectangle' && f.kind === 'fillet');
  sk.max[1] = 1e-8;
  sk.min[1] = 0;
  assert.equal(filletRadiusMode(nodes, 2), undefined);
  const reversed = change(doc, fn => fn.sigs[fn.edges[0]].d = fn.sigs[fn.edges[0]].d.map((v: number) => -v));
  const a = filletRadiusMode(doc.nodes, 2)!, b = filletRadiusMode(reversed, 2)!;
  assert.deepEqual(b.ends, [a.ends[1], a.ends[0]]);
  for (const value of [0, NaN, Infinity]) {
    const n = structuredClone(doc.nodes);
    const s = n[0];
    assert.ok(s.kind === 'sketch' && s.profile === 'rectangle');
    s.max[0] = value;
    const diag = diagnoseFilletRadiusMode(n, 2);
    assert.equal(diag.eligible, false);
    assert.equal(diag.code, 'INVALID_PARENT_GEOMETRY');
  }
  const bound = structuredClone(doc.nodes);
  (bound[1] as any).height = { parameter: 'H' };
  const boundDiag = diagnoseFilletRadiusMode(bound, 2);
  assert.equal(boundDiag.eligible, false);
  assert.equal(boundDiag.code, 'PARAMETER_BOUND');
});

test('History offers mode only in base scope; HUD excludes mode display and injected mode changes', () => {
  const doc = fixture(), f = editFields(doc.nodes, 2).find(field => field.key === 'filletRadiusMode');
  assert.ok(f?.kind === 'choice');
  if (f?.kind !== 'choice') throw Error('field');
  assert.equal(f.get(doc.nodes), 'constant');
  assert.deepEqual(f.set(doc.nodes, 'varying'), setFilletRadiusMode(doc.nodes, 2, 'varying'));
  for (const scope of [{ direct: {} }, { instances: [{}] }]) {
    assert.equal(editFields(doc.nodes, 2, {}, undefined, { doc: scope as StudioDoc }).some(field => field.key === 'filletRadiusMode'), false);
    const diag = diagnoseFilletRadiusMode(doc.nodes, 2, { scope: { doc: scope as StudioDoc } });
    assert.equal(diag.eligible, false);
    assert.equal(diag.code, 'UNSUPPORTED_SCOPE');
  }
  const command = editCommand(2, doc.nodes, doc);
  assert.ok(command?.build && command.fields && command.defaults);
  if (!command?.build || !command.fields || !command.defaults) throw Error('command');
  const ctx: Ctx = { doc, bodies: [], selection: { faces: [], edges: [], bodies: [] } };
  assert.equal(command.fields(ctx).some(field => field.key === 'filletRadiusMode'), false);
  assert.deepEqual(command.build(ctx, { ...command.defaults(ctx), filletRadiusMode: 'varying', r: 3 }).nodes[2], { ...doc.nodes[2], radius: 3 });
});

test('#4873: variable-radius fillet eligibility & re-edit works on general non-extruded solids (revolve straight + arc, boolean, multi-feature, open chain)', async () => {
  // 1. Partial revolved solid (90 deg revolve -> straight meridian edges AND open circular arc edges)
  const revBase: StudioDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    outputs: {},
    nextId: 2,
    nodes: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [10, 0], max: [26, 20], plane: { origin: [0, 0, 0], xAxis: [1, 0, 0], normal: [0, -1, 0] } },
      { id: 'rev', kind: 'revolve', sketch: 0, axis: 'y', origin: [0, 0], angle: 90 },
    ],
  };
  const revEval = evaluateDoc(revBase, 1);
  assert.ok(revEval.ok, revEval.ok ? '' : revEval.error.detail);
  const revBody = revEval.bodies[0];
  const revSigs = signaturesOf(revBody).edges;

  // 1a. Straight edge on revolved solid
  const revStraightEdge = revBody.mesh.edges.find(e => e.straight && e.names.length === 1 && Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1], e.b[2] - e.a[2]) > 10)!;
  assert.ok(revStraightEdge, 'expected straight edge on 90-deg revolve');
  const revStraightName = revStraightEdge.names[0];
  const revFilletDoc = withNode(revBase, {
    kind: 'fillet',
    parent: { node: 1, side: 'solid' },
    edges: [revStraightName],
    radius: 1.5,
    sigs: { [revStraightName]: toSig(revSigs.get(revStraightName)!) },
  });
  const revDiag = diagnoseFilletRadiusMode(revFilletDoc.nodes, 2);
  assert.equal(revDiag.eligible, true, revDiag.eligible ? '' : `${revDiag.code}: ${revDiag.reason}`);
  assert.equal(revDiag.edgeKind, 'line');
  const revVaryingNodes = setFilletRadiusMode(revFilletDoc.nodes, 2, 'varying');
  const r1Field = editFields(revVaryingNodes, 2).find(f => f.key === 'r1');
  assert.ok(r1Field?.kind === 'number');
  const revTaperedDoc: StudioDoc = { ...revFilletDoc, nodes: r1Field.set(revVaryingNodes, 3.0) };
  const revConstEval = evaluateDoc(revFilletDoc, 1);
  const revTaperEval = evaluateDoc(revTaperedDoc, 1);
  assert.ok(revConstEval.ok && revTaperEval.ok);
  assert.ok(revTaperEval.bodies[0].volume! < revConstEval.bodies[0].volume!, 'tapered 1.5->3.0 mm fillet on revolve must remove more volume than constant 1.5 mm');
  const [{ brep: revBrep }] = partBreps(revTaperedDoc);
  assert.equal(checkBrep(revBrep, { strict: true }).valid, true);
  // Unequal end radii report structured refusal UNEQUAL_END_RADII unless allowCollapse is explicitly set
  const unequalDiag = diagnoseFilletRadiusMode(revTaperedDoc.nodes, 2);
  assert.equal(unequalDiag.eligible, false);
  assert.equal(unequalDiag.code, 'UNEQUAL_END_RADII');
  assert.ok(unequalDiag.reason.length > 10);

  // 1b. Open circular arc edge on revolved solid (lazy parent resolution without passing parentBody!)
  const revArcEdge = revBody.mesh.edges.find(e => !e.straight && e.names.length === 1 && Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1], e.b[2] - e.a[2]) > 5)!;
  assert.ok(revArcEdge, 'expected open arc edge on 90-deg revolve');
  const revArcName = revArcEdge.names[0];
  const revArcDoc = withNode(revBase, {
    kind: 'fillet',
    parent: { node: 1, side: 'solid' },
    edges: [revArcName],
    radius: 1.0,
    sigs: { [revArcName]: toSig(revSigs.get(revArcName)!) },
  });
  const arcDiag = diagnoseFilletRadiusMode(revArcDoc.nodes, 2);
  assert.equal(arcDiag.eligible, true, arcDiag.eligible ? '' : `${arcDiag.code}: ${arcDiag.reason}`);
  assert.equal(arcDiag.edgeKind, 'curve');
  const arcVarying = setFilletRadiusMode(revArcDoc.nodes, 2, 'varying');
  const arcR1 = editFields(arcVarying, 2).find(f => f.key === 'r1');
  assert.ok(arcR1?.kind === 'number');
  const arcTaperDoc: StudioDoc = { ...revArcDoc, nodes: arcR1.set(arcVarying, 2.5) };
  const arcConstEval = evaluateDoc(revArcDoc, 1);
  const arcTaperEval = evaluateDoc(arcTaperDoc, 1);
  assert.ok(arcConstEval.ok && arcTaperEval.ok);
  assert.ok(arcTaperEval.bodies[0].volume! < arcConstEval.bodies[0].volume!, 'tapered 1.0->2.5 mm fillet on open revolved arc must remove more volume');
  const openedArc = await readStudioFile(encodeStudioFile(arcTaperDoc));
  assert.ok('doc' in openedArc);
  assert.deepEqual(openedArc.doc, JSON.parse(JSON.stringify(arcTaperDoc)));

  // 2. Boolean solid (box union second box) + multi-edge open L-chain
  let boolDoc = rectanglePart(40, 30, 12);
  boolDoc = withNode(boolDoc, { kind: 'sketch', profile: 'rectangle', min: [20, 0], max: [50, 20] });
  boolDoc = withNode(boolDoc, { kind: 'extrude', sketch: 2, height: 12 });
  boolDoc = withNode(boolDoc, { kind: 'union', left: { node: 1, side: 'solid' }, right: { node: 3, side: 'solid' } });
  const boolEval = evaluateDoc(boolDoc, 1);
  assert.ok(boolEval.ok, boolEval.ok ? '' : boolEval.error.detail);
  const boolBody = boolEval.bodies[0];
  const boolSigs = signaturesOf(boolBody).edges;
  const topEdges = boolBody.mesh.edges.filter(e => e.straight && e.names.length === 1 && Math.abs(e.a[2] - 12) < 1e-4 && Math.abs(e.b[2] - 12) < 1e-4);
  // Pick two connected top edges forming an open L-chain
  const e0 = topEdges[0];
  const e1 = topEdges.find(e => e.index !== e0.index && (Math.hypot(e.a[0] - e0.b[0], e.a[1] - e0.b[1], e.a[2] - e0.b[2]) < 1e-3 || Math.hypot(e.b[0] - e0.b[0], e.b[1] - e0.b[1], e.b[2] - e0.b[2]) < 1e-3))!;
  assert.ok(e0 && e1, 'expected connected top edges on boolean solid');
  const boolFilletDoc = withNode(boolDoc, {
    kind: 'fillet',
    parent: { node: 4, side: 'solid' },
    edges: [e0.names[0], e1.names[0]],
    radius: 1.5,
    sigs: {
      [e0.names[0]]: toSig(boolSigs.get(e0.names[0])!),
      [e1.names[0]]: toSig(boolSigs.get(e1.names[0])!),
    },
  });
  const chainDiag = diagnoseFilletRadiusMode(boolFilletDoc.nodes, 5);
  assert.equal(chainDiag.eligible, true, chainDiag.eligible ? '' : `${chainDiag.code}: ${chainDiag.reason}`);
  assert.equal(chainDiag.edgeKind, 'chain');
  assert.equal(chainDiag.edgeCount, 2);
  const chainVarying = setFilletRadiusMode(boolFilletDoc.nodes, 5, 'varying');
  const chainR1 = editFields(chainVarying, 5).find(f => f.key === 'r1');
  assert.ok(chainR1?.kind === 'number');
  const chainTaperDoc: StudioDoc = { ...boolFilletDoc, nodes: chainR1.set(chainVarying, 3.0) };
  const chainEval = evaluateDoc(chainTaperDoc, 1);
  assert.ok(chainEval.ok, chainEval.ok ? '' : chainEval.error.detail);
  assert.ok(chainEval.bodies[0].volume! < boolBody.volume!);

  // 3. Closed circular cylinder rim refuses cleanly with CLOSED_LOOP_NOT_OPEN_CHAIN
  const cylDoc: StudioDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    outputs: {},
    nextId: 2,
    nodes: [
      { id: 'csk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 15 },
      { id: 'cyl', kind: 'extrude', sketch: 0, height: 20 },
    ],
  };
  const cylEval = evaluateDoc(cylDoc, 1);
  assert.ok(cylEval.ok);
  const cylRim = cylEval.bodies[0].mesh.edges.find(e => !e.straight && Math.abs(e.a[2] - 20) < 1e-4)!;
  assert.ok(cylRim);
  const selDiag = diagnoseVariableFilletSelection([cylRim]);
  assert.equal(selDiag.eligible, false);
  assert.equal(selDiag.code, 'CLOSED_LOOP_NOT_OPEN_CHAIN');
  assert.ok(selDiag.reason.length > 10);

  const cylFilletDoc = withNode(cylDoc, {
    kind: 'fillet',
    parent: { node: 1, side: 'solid' },
    edges: [cylRim.names[0]],
    radius: 2,
    sigs: { [cylRim.names[0]]: toSig(signaturesOf(cylEval.bodies[0]).edges.get(cylRim.names[0])!) },
  });
  const cylDiag = diagnoseFilletRadiusMode(cylFilletDoc.nodes, 2);
  assert.equal(cylDiag.eligible, false);
  assert.ok(cylDiag.code === 'CLOSED_LOOP_NOT_OPEN_CHAIN' || cylDiag.code === 'SHARED_EDGE_UNSUPPORTED');
  assert.ok(cylDiag.reason.length > 10);

  // 4. NaN / Infinity / negative guards on editFields setters and editCommand.build
  const rField = editFields(revTaperedDoc.nodes, 2).find(f => f.key === 'r');
  assert.ok(rField?.kind === 'number');
  for (const bad of [NaN, Infinity, -Infinity, 0, -3]) {
    assert.deepEqual(rField.set(revTaperedDoc.nodes, bad), revTaperedDoc.nodes);
  }
  const cmd = editCommand(2, revTaperedDoc.nodes, revTaperedDoc)!;
  const ctx: Ctx = { doc: revTaperedDoc, bodies: [], selection: { faces: [], edges: [], bodies: [] } };
  for (const bad of [NaN, Infinity, -Infinity, 0, -2]) {
    assert.throws(() => cmd.build!(ctx, { ...cmd.defaults!(ctx), r: bad }), /finite number greater than 0/);
  }
  // Creation-time fillet command refuses invalid conic rho, start radius, endRadius, and interior station radii (including > CadPartLimits.length)
  const createCmd = commands.find(c => c.id === 'fillet')!;
  const createCtx: Ctx = { doc: revBase, bodies: revEval.bodies, selection: { faces: [], edges: [{ body: 0, edge: revStraightEdge.index }], bodies: [] } };
  const overMax = CadPartLimits.length + 1;
  for (const badRho of [NaN, Infinity, -Infinity, -0.1, 0, 1, 1.5]) {
    assert.throws(() => createCmd.build!(createCtx, { ...createCmd.defaults!(createCtx), radius: 1.5, shape: 'conic', rho: badRho }), /INVALID_CONIC_RHO|strictly between 0 and 1/);
  }
  for (const badRadius of [NaN, Infinity, -Infinity, 0, -1, overMax]) {
    assert.throws(() => createCmd.build!(createCtx, { ...createCmd.defaults!(createCtx), radius: badRadius }), /finite number greater than 0/);
  }
  for (const badEnd of [NaN, Infinity, -Infinity, -1, overMax]) {
    assert.throws(() => createCmd.build!(createCtx, { ...createCmd.defaults!(createCtx), radius: 1.5, endRadius: badEnd }), /end radius of 0 or greater/);
  }
  // Interior station radius guards on a straight native edge (box)
  const boxDoc = rectanglePart(40, 30, 10);
  const boxEval = evaluateDoc(boxDoc, 0);
  assert.ok(boxEval.ok);
  const boxEdgeIdx = boxEval.bodies[0].mesh.edges.findIndex(e => e.names.includes('n1.side0|n1.top'));
  assert.ok(boxEdgeIdx >= 0);
  const boxCtx: Ctx = { doc: boxDoc, bodies: boxEval.bodies, selection: { faces: [], edges: [{ body: 0, edge: boxEdgeIdx }], bodies: [] } };
  for (const badStationR of [NaN, Infinity, -Infinity, 0, -1, overMax]) {
    assert.throws(
      () => createCmd.build!(boxCtx, { ...createCmd.defaults!(boxCtx), radius: 1.5, endRadius: 2.5, stationMode: 'interior', stationAt: 50, stationRadius: badStationR }),
      /positive interior radii/i,
    );
    assert.throws(
      () => createCmd.build!(boxCtx, { ...createCmd.defaults!(boxCtx), radius: 1.5, endRadius: 2.5, stationMode: 'two-interior', stationAt: 30, stationRadius: 2, station2At: 70, station2Radius: badStationR }),
      /positive interior radii/i,
    );
  }
  // editCommand positioned-radii keys (/^r\d+$/) also refuse invalid / over-limit radii
  const posFilletDoc = withNode(boxDoc, {
    kind: 'fillet',
    parent: { node: 1, side: 'solid' },
    edges: ['n1.side0|n1.top', 'n1.side1|n1.top', 'n1.side2|n1.top'],
    radius: 2,
    radii: [
      { at: [20, 0, 10], radius: 2 },
      { at: [40, 15, 10], radius: 2 },
      { at: [20, 30, 10], radius: 2 },
    ],
  });
  const posCmd = editCommand(2, posFilletDoc.nodes, posFilletDoc)!;
  const posCtx: Ctx = { doc: posFilletDoc, bodies: [], selection: { faces: [], edges: [], bodies: [] } };
  for (const badPosR of [NaN, Infinity, -Infinity, 0, -1, overMax]) {
    assert.throws(() => posCmd.build!(posCtx, { ...posCmd.defaults!(posCtx), r0: badPosR }), /finite number greater than 0/);
    assert.throws(() => posCmd.build!(posCtx, { ...posCmd.defaults!(posCtx), r2: badPosR }), /finite number greater than 0/);
  }
});
