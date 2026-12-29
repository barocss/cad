import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep } from '@barocss/cad';
import { rectanglePart, withNode, type StudioDoc } from '../src/engine/doc';
import { editFields } from '../src/app/editFields';
import { editCommand } from '../src/app/editCommand';
import { diagnoseFilletSection, validateConicRho } from '../src/app/editFieldHelpers';
import { setFilletRadiusMode } from '../src/app/filletRadiusMode';
import { evaluateDoc, partBreps } from '../src/engine/evaluate';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { signaturesOf } from '../src/engine/rematch';
import { toSig } from '../src/engine/references';
import { digestOf } from '../src/util/digest';
import type { Ctx } from '../src/app/commands';

function fixture() {
  const base = rectanglePart(40, 30, 10), r = evaluateDoc(base, 1);
  assert.ok(r.ok);
  const name = 'n1.side0|n1.top';
  return withNode(base, { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: [name], radius: 4, sigs: { [name]: toSig(signaturesOf(r.bodies[0]).edges.get(name)!) } });
}
function field(doc: StudioDoc, index = 2) {
  const f = editFields(doc.nodes, index).find(item => item.key === 'filletSection');
  assert.ok(f?.kind === 'choice');
  return f;
}

test('section draft keeps its radius and signed source edge, uses creation default and deletes section on Circular', () => {
  const doc = fixture(), saved = structuredClone(doc), f = field(doc);
  assert.equal(f.get(doc.nodes), 'circular');
  const next = f.set(doc.nodes, 'conic');
  assert.deepEqual(next[2], { ...doc.nodes[2], section: { kind: 'conic', rho: 0.5 } });
  assert.equal(next[0], doc.nodes[0]);
  assert.equal(next[1], doc.nodes[1]);
  assert.deepEqual(f.set(next, 'circular'), doc.nodes);
  assert.deepEqual(f.set(doc.nodes, 'g2'), doc.nodes);
  assert.deepEqual(doc, saved);
});

test('invalid, G2, bound, shared, held and scoped documents refuse section switch with structured codes and reasons', () => {
  const doc = fixture(), f = field(doc);
  const cases: [number, object, string][] = [
    [2, { radii: [] }, 'INVALID_RADIUS'],
    [2, { section: { kind: 'g2', tension: 0.5 } }, 'G2_SECTION_ACTIVE'],
    [2, { section: { kind: 'conic', rho: NaN } }, 'INVALID_CONIC_RHO'],
    [2, { section: { kind: 'conic', rho: 0 } }, 'INVALID_CONIC_RHO'],
    [2, { section: { kind: 'conic', rho: 1 } }, 'INVALID_CONIC_RHO'],
    [2, { radius: { parameter: 'R' } }, 'PARAMETER_BOUND'],
    [2, { radius: -1 }, 'INVALID_RADIUS'],
    [2, { radius: Infinity }, 'INVALID_RADIUS'],
    [2, { sigs: {} }, 'MISSING_OR_INVALID_SIGNATURE'],
    [2, { sigs: { 'n1.side0|n1.top': { n: 2 } } }, 'SHARED_EDGE_UNSUPPORTED'],
    [2, { held: {} }, 'FEATURE_HELD'],
    [2, { edgeRadii: [4] }, 'PER_EDGE_RADII'],
    [2, { edges: ['a', 'b'] }, 'MISSING_OR_INVALID_SIGNATURE'],
  ];
  for (const [i, patch, expectedCode] of cases) {
    const nodes = doc.nodes.map((n, k) => k === i ? { ...n, ...patch } as typeof n : n);
    const diag = diagnoseFilletSection(nodes, 2);
    assert.equal(diag.eligible, false, `expected ineligible for ${expectedCode}`);
    assert.equal(diag.code, expectedCode);
    assert.ok(diag.reason.length > 10);
    assert.equal(editFields(nodes, 2).some(item => item.key === 'filletSection'), false);
    assert.deepEqual(f.set(nodes, 'conic'), nodes);
  }
  for (const scope of [{ direct: {} }, { instances: [{}] }]) {
    assert.equal(editFields(doc.nodes, 2, {}, undefined, { doc: scope as StudioDoc }).some(item => item.key === 'filletSection'), false);
    const diag = diagnoseFilletSection(doc.nodes, 2, { scope: { doc: scope as StudioDoc } });
    assert.equal(diag.eligible, false);
    assert.equal(diag.code, 'UNSUPPORTED_SCOPE');
  }
  // Drafted extrude, custom-plane sketch, and downstream features are now eligible (#4873).
  for (const [i, patch] of [[0, { plane: { origin: [0, 0, 0], xAxis: [1, 0, 0], normal: [0, 0, 1] } }], [1, { draft: 1 }]] as [number, object][]) {
    const nodes = doc.nodes.map((n, k) => k === i ? { ...n, ...patch } as typeof n : n);
    assert.equal(editFields(nodes, 2).some(item => item.key === 'filletSection'), true);
  }
  assert.equal(editFields([...doc.nodes, doc.nodes[0]], 2).some(item => item.key === 'filletSection'), true);
});

test('HUD excludes section transitions but preserves constant radius edits', () => {
  const doc = fixture(), command = editCommand(2, doc.nodes, doc);
  assert.ok(command?.build && command.fields && command.defaults);
  const ctx: Ctx = { doc, bodies: [], selection: { faces: [], edges: [], bodies: [] } };
  assert.equal(command.fields(ctx).some(item => item.key === 'filletSection'), false);
  assert.deepEqual(command.build(ctx, { ...command.defaults(ctx), filletSection: 'conic', r: 3 }).nodes[2], { ...doc.nodes[2], radius: 3 });
});

test('#4873: conic cross-section (rho 0.25 vs 0.5 vs 0.75) updates B-Rep volume & display mesh on general solids and variable-radius fillets, with strict NaN/Infinity/range guards', async () => {
  // Multi-feature solid: box + hole + fillet (not a 3-node rectangular extrude!)
  let base = rectanglePart(40, 30, 14);
  base = withNode(base, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [20, 15], radius: 4 });
  const baseEval = evaluateDoc(base, 1);
  assert.ok(baseEval.ok);
  const targetEdge = baseEval.bodies[0].mesh.edges.find(e => e.names.includes('n1.side0|n1.top'))!;
  assert.ok(targetEdge);
  const doc = withNode(base, {
    kind: 'fillet',
    parent: { node: 2, side: 'solid' },
    edges: ['n1.side0|n1.top'],
    radius: 4,
    sigs: { 'n1.side0|n1.top': toSig(signaturesOf(baseEval.bodies[0]).edges.get('n1.side0|n1.top')!) },
  });

  // Switch section Circular -> Conic on node index 3 (multi-feature solid)
  const secField = field(doc, 3);
  assert.equal(secField.get(doc.nodes), 'circular');
  const conicDoc: StudioDoc = { ...doc, nodes: secField.set(doc.nodes, 'conic') };
  const rhoField = editFields(conicDoc.nodes, 3).find(item => item.key === 'rho');
  assert.ok(rhoField?.kind === 'number');
  assert.equal(rhoField.get(conicDoc.nodes), 0.5);

  const volumes: number[] = [];
  const digests: string[] = [];
  const meshFingerprints: string[] = [];
  for (const rho of [0.25, 0.5, 0.75]) {
    const edited: StudioDoc = { ...conicDoc, nodes: rhoField.set(conicDoc.nodes, rho) };
    const ev = evaluateDoc(edited, 1);
    assert.ok(ev.ok, ev.ok ? '' : ev.error.detail);
    const [{ brep }] = partBreps(edited);
    assert.equal(checkBrep(brep, { strict: true }).valid, true, `strict B-Rep failed for rho=${rho}`);
    volumes.push(ev.bodies[0].volume!);
    digests.push(digestOf(brep));
    // Display mesh preview positions checksum (verifies mesh preview visibly updates with rho)
    const pos = ev.bodies[0].mesh.positions;
    let sum = 0;
    for (let k = 0; k < pos.length; k++) sum += Math.abs(pos[k]) * ((k % 7) + 1);
    meshFingerprints.push(`${pos.length}:${sum.toFixed(4)}`);
  }
  // Quantitative monotonic ordering: higher rho produces deeper apex pull (strictly less remaining solid volume) or vice versa — verify exact strict separation!
  assert.notEqual(digests[0], digests[1]);
  assert.notEqual(digests[1], digests[2]);
  assert.notEqual(meshFingerprints[0], meshFingerprints[1]);
  assert.notEqual(meshFingerprints[1], meshFingerprints[2]);
  assert.ok(
    (volumes[0] < volumes[1] && volumes[1] < volumes[2]) || (volumes[0] > volumes[1] && volumes[1] > volumes[2]),
    `expected strictly monotonic volume across rho=0.25,0.5,0.75, got ${volumes.join(', ')}`,
  );

  // Conic + variable-radius combination round-trips through re-edit and container Save/Open
  const conicVaryingNodes = setFilletRadiusMode(conicDoc.nodes, 3, 'varying');
  const r1Field = editFields(conicVaryingNodes, 3).find(item => item.key === 'r1');
  assert.ok(r1Field?.kind === 'number');
  const conicVaryingDoc: StudioDoc = {
    ...conicDoc,
    nodes: rhoField.set(r1Field.set(conicVaryingNodes, 2.0), 0.75),
  };
  const cvEval = evaluateDoc(conicVaryingDoc, 1);
  assert.ok(cvEval.ok, cvEval.ok ? '' : cvEval.error.detail);
  const [{ brep: cvBrep }] = partBreps(conicVaryingDoc);
  assert.equal(checkBrep(cvBrep, { strict: true }).valid, true);
  const opened = await readStudioFile(encodeStudioFile(conicVaryingDoc));
  assert.ok('doc' in opened);
  assert.deepEqual(opened.doc, JSON.parse(JSON.stringify(conicVaryingDoc)));

  // Strict NaN / Infinity / <=0 / >=1 rho guards on validateConicRho, editFields setter, and editCommand.build
  const cmd = editCommand(3, conicDoc.nodes, conicDoc)!;
  const ctx: Ctx = { doc: conicDoc, bodies: [], selection: { faces: [], edges: [], bodies: [] } };
  for (const badRho of [NaN, Infinity, -Infinity, -0.25, 0, 1, 1.5]) {
    const check = validateConicRho(badRho);
    assert.equal(check.ok, false);
    assert.equal(check.code, 'INVALID_CONIC_RHO');
    assert.deepEqual(rhoField.set(conicDoc.nodes, badRho), conicDoc.nodes);
    assert.throws(() => cmd.build!(ctx, { ...cmd.defaults!(ctx), rho: badRho }), /INVALID_CONIC_RHO|strictly between 0 and 1/);
  }
});
