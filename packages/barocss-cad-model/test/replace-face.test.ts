import assert from 'node:assert/strict';
import test from 'node:test';
import { editSavedOffsetFaceCommand } from '../src/app/offsetFaceEdit';
import { editSavedReplaceFaceCommand, replaceFaceCommand } from '../src/app/replaceFaceCommand';
import { offsetFaceCommand } from '../src/app/profileCommands';
import { brepMassProperties, checkBrep, faceGeometry } from '@barocss/cad';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { runCheck } from '../src/chat/spec';
import { acceptProposal, dispatchTool, type ChatState } from '../src/chat/tools';
import { directFaceDocumentProblem, emptyDoc, parentsOf, usesOf, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluatePart, partBreps } from '../src/engine/evaluate';
import { isExactThickenBoreHeal, isExactThickenEdit } from '../src/engine/exactThickenEdit';
import { partSnapshot } from '../src/engine/part';
import { readStudioDoc } from '../src/engine/migrate';
import { revisionOf } from '../src/util/revision';
import { digestOf, sha256Hex } from '../src/util/digest';

const evaluate = async (doc: StudioDoc) => evaluatePart(doc, 0);
async function stateOf(doc: StudioDoc): Promise<ChatState> {
  const result = await evaluate(doc);
  assert.ok(result.ok);
  return { doc, bodies: result.bodies };
}

function witness() {
  const footprint = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] });
  const stock = withNode(footprint, { kind: 'extrude', sketch: 0, height: 10 });
  const profile = withNode(stock, { kind: 'sketch', profile: 'polygon', points: [[28, 0], [37, 0], [42, 10], [32, 10]],
    plane: { origin: [0, 70, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] } });
  const donor = withNode(profile, { kind: 'extrude', sketch: 2, height: 10 });
  return withNode(donor, { kind: 'translate', parent: { node: 3, side: 'solid' }, offset: [0, 0, 0] });
}

const command = { action: 'command', command: 'replace-face', faces: ['n1.side1', 'n3.side1'] };
const near = (value: number | null | undefined, expected: number) =>
  assert.ok(typeof value === 'number' && Math.abs(value - expected) < 1e-7, String(value));

test('Replace face reads the tilted donor without consuming it and keeps the authored reference across Open', async () => {
  const doc = witness(), original = await stateOf(doc), before = partBreps(doc);
  const reply = await dispatchTool(original, 'features', { ...command, expectedRevision: revisionOf(doc) }, evaluate);
  assert.ok(!reply.isError && reply.changed, reply.content);
  const candidate = reply.state.doc, node = candidate.nodes[5];
  assert.ok(node?.kind === 'replace-face' && node.sigs);
  assert.deepEqual(node.faces, ['n1.side1']);
  assert.deepEqual(parentsOf(node), [1]);
  assert.deepEqual(usesOf(node), [1, 4]);
  assert.equal(node.target.feature, 'n4');
  assert.equal(node.target.face, 'n3.side1');
  assert.deepEqual(candidate.nodes.slice(0, 5), doc.nodes);
  const reopened = readStudioDoc(JSON.stringify(candidate));
  assert.ok('doc' in reopened);
  const after = await stateOf(reopened.doc);
  near(after.bodies.find(body => body.key === 'b5')?.volume, 11850);
  assert.deepEqual(partBreps(reopened.doc).find(body => body.key === 'b4'), before.find(body => body.key === 'b4'));

  const moved = structuredClone(candidate), translate = moved.nodes[4];
  assert.ok(translate.kind === 'translate');
  translate.offset[0] = 2;
  const updated = await stateOf(moved);
  near(updated.bodies.find(body => body.key === 'b5')?.volume, 12450);
  assert.deepEqual(moved.nodes[5], node);
  const stale = await dispatchTool(updated, 'features', { ...command, expectedRevision: revisionOf(doc) }, evaluate);
  assert.equal(JSON.parse(stale.content).code, 'COMMAND_STALE');
  assert.equal(stale.state.doc, moved);
});

test('Replace face refuses either-end collapse and a changed or missing saved reference', async () => {
  const start = await stateOf(witness());
  const reply = await dispatchTool(start, 'features', command, evaluate);
  assert.ok(!reply.isError && reply.changed, reply.content);
  const accepted = reply.state.doc;
  const collapsed = structuredClone(accepted), move = collapsed.nodes[4];
  assert.ok(move.kind === 'translate');
  move.offset[0] = -37;
  const refused = await evaluate(collapsed);
  assert.ok(!refused.ok);
  assert.match(refused.error.detail, /reach or cross the opposite wall/);
  const reshaped = structuredClone(accepted), sketch = reshaped.nodes[2];
  assert.ok(sketch.kind === 'sketch' && sketch.profile === 'polygon');
  sketch.points[2] = [43, 10];
  const reshapedResult = await evaluate(reshaped);
  assert.ok(!reshapedResult.ok);
  assert.match(reshapedResult.error.detail, /original reference face changed/);
  const malformed = structuredClone(accepted), node = malformed.nodes[5];
  assert.ok(node.kind === 'replace-face');
  node.target.feature = 'missing';
  assert.match(directFaceDocumentProblem(malformed) ?? '', /reference feature identity/);
  const bad = await dispatchTool(start, 'features', { ...command, faces: ['n1.side1', 'n1.side3'] }, evaluate);
  assert.ok(bad.isError && !bad.changed);
  assert.equal(bad.state.doc, start.doc);
});

test('Replace face links an inclined exact plane to the original semicylinder upper cap', async () => {
  const profile = [[30, 20], [30, 30], [20, 30], [10, 30], [10, 20]];
  const thicken = withNode(emptyDoc(), { kind: 'thicken', mode: 'exact-cylinder', name: 'Semicylinder', thickness: 2, side: 'reverse',
    surface: {
      degreeU: 2, degreeV: 1, knotsU: [0, 0, 0, 1, 1, 2, 2, 2], knotsV: [0, 0, 1, 1],
      controlPoints: profile.map(([x, y]) => [[x, y, 0], [x, y, 12]]),
      weights: [1, Math.SQRT1_2, 1, Math.SQRT1_2, 1].map(weight => [weight, weight]),
    } });
  const n = Math.sqrt(17);
  const sketch = withNode(thicken, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [8, 8],
    plane: { origin: [44, 22, 20], normal: [-1 / n, 0, 4 / n], xAxis: [4 / n, 0, 1 / n] } });
  const extrude = withNode(sketch, { kind: 'extrude', sketch: 1, height: 3 });
  const doc = withNode(extrude, { kind: 'translate', parent: { node: 2, side: 'solid' }, offset: [0, 0, 0] });
  const before = structuredClone(doc), state = await stateOf(doc);
  const apply = (face: string, target = 'n2.bottom') => dispatchTool(state, 'features', {
    action: 'command', command: 'replace-face', faces: [face, target], expectedRevision: revisionOf(doc),
  }, evaluate);
  const reply = await apply('n0.v-max');
  assert.ok(!reply.isError && reply.changed, reply.content);
  assert.deepEqual(doc, before);
  const result = reply.state.doc, node = result.nodes[4];
  assert.ok(node?.kind === 'replace-face' && node.sigs);
  assert.deepEqual([node.parent, node.faces, node.target.feature, node.target.face],
    [{ node: 0, side: 'solid' }, ['n0.v-max'], 'n3', 'n2.bottom']);
  const originalDonor = partBreps(doc).find(body => body.key === 'b3');
  assert.deepEqual(partBreps(result).find(body => body.key === 'b3'), originalDonor);
  const measure = (candidate: StudioDoc, height: number) => {
    const { brep } = partBreps(candidate).find(item => item.key === 'b4')!;
    const report = checkBrep(brep, { strict: true });
    assert.ok(report.valid, report.issues.join('\n'));
    const { volume, centroid } = brepMassProperties(brep, 1);
    near(volume, 18 * Math.PI * height);
    near(centroid[0], 20 + 41 / (4 * height));
    near(centroid[2], height / 2 + 41 / (32 * height));
    for (const [name, radius] of [['n0.normal', 10], ['n0.reverse', 8]] as const) {
      const support = faceGeometry(brep.faces.find(face => face.name === name)!);
      assert.equal(support.kind, 'cylinder');
      near(support.r, radius);
    }
    return brep;
  };
  const names = ['n0.normal', 'n0.reverse'] as const;
  const radial = { query: { fn: 'radial_wall', a: names[0], b: names[1] }, op: '==', value: 2, tol: 0.01, unit: 'mm' } as const;
  const checkWall = async (candidate: StudioDoc) => {
    const { bodies } = await stateOf(candidate);
    const wall = await runCheck(candidate, bodies, evaluate, radial);
    assert.equal(wall.status, 'pass');
    near(typeof wall.measured === 'number' ? wall.measured : undefined, 2);
    assert.deepEqual(wall.entities, names);
    const wrongLimit = await runCheck(candidate, bodies, evaluate, { ...radial, value: 3 });
    assert.equal(wrongLimit.status, 'fail');
    near(typeof wrongLimit.measured === 'number' ? wrongLimit.measured : undefined, 2);
  };
  const originalResult = measure(result, 14);
  await checkWall(result);
  const move = (z: number): StudioDoc => ({ ...result, nodes: result.nodes.map((item, i) =>
    i === 3 && item.kind === 'translate' ? { ...item, offset: [0, 0, z] } : item) });
  const moved = move(-3), expected = measure(moved, 11);
  assert.equal(moved.nodes[4], node);
  const opened = await readStudioFile(encodeStudioFile(moved));
  assert.ok('doc' in opened);
  assert.deepEqual(opened.doc, moved);
  assert.deepEqual(measure(opened.doc, 11), expected);
  const later = withNode(opened.doc, { kind: 'translate', parent: { node: 3, side: 'solid' }, offset: [0, 0, 9] });
  for (const candidate of [moved, opened.doc, later]) await checkWall(candidate);

  const current = partSnapshot(moved), prior = partSnapshot(result);
  const oldEdit = prior.document.features.find(feature => feature.id === node.id);
  assert.ok(oldEdit?.kind === 'replace-face');
  assert.equal(isExactThickenEdit(moved, current, 4, expected, names), true);
  assert.equal(isExactThickenEdit(moved, current, 4, originalResult, names), false);
  const stalePlane = { ...current, document: { ...current.document,
    features: current.document.features.map(feature => feature.id === node.id ? oldEdit : feature) } };
  assert.equal(isExactThickenEdit(moved, stalePlane, 4, expected, names), false);
  const noReference = { ...moved, nodes: moved.nodes.map((item, i) => i === 3 ? { ...item, suppressed: true as const } : item) };
  assert.equal(isExactThickenEdit(noReference, current, 4, expected, names), false);

  for (const unsupported of [await apply('n0.v-min'), await apply('n0.v-max', 'n2.side0')]) {
    assert.ok(unsupported.isError && !unsupported.changed);
    assert.equal(unsupported.state.doc, doc);
  }
  const collapsed = await evaluate(move(-11.5));
  assert.ok(!collapsed.ok);
  assert.match(collapsed.error.detail, /opposite cap/i);
  assert.deepEqual(doc, before);
});

function inclinedCapSource() {
  const n = Math.sqrt(5);
  const source = withNode(emptyDoc(), { kind: 'thicken', mode: 'exact-cylinder', name: 'Semicylinder', thickness: 2, side: 'reverse',
    surface: {
      degreeU: 2, degreeV: 1, knotsU: [0, 0, 0, 1, 1, 2, 2, 2], knotsV: [0, 0, 1, 1],
      controlPoints: [[30, 20], [30, 30], [20, 30], [10, 30], [10, 20]].map(([x, y]) => [[x, y, 0], [x, y, 12]]),
      weights: [1, Math.SQRT1_2, 1, Math.SQRT1_2, 1].map(weight => [weight, weight]),
    } });
  const sketch = withNode(source, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [8, 8],
    plane: { origin: [44, 20, 13], normal: [0, 1 / n, 2 / n], xAxis: [1, 0, 0] } });
  const donor = withNode(sketch, { kind: 'extrude', sketch: 1, height: 3 });
  return withNode(donor, { kind: 'translate', parent: { node: 2, side: 'solid' }, offset: [0, 0, 0] });
}

test('a signed radial Offset and a linked inclined upper cap compose in both History orders', async () => {
  const cap = 'n0.v-max', wall = 'n0.normal', reference = 'n2.bottom', base = inclinedCapSource();
  const offset = { action: 'command', command: 'offset-face', faces: [wall], values: { d: 2 } };
  const replace = { action: 'command', command: 'replace-face', faces: [cap, reference] };
  const apply = async (doc: StudioDoc, command: typeof offset | typeof replace) => {
    const result = await dispatchTool(await stateOf(doc), 'features', { ...command, expectedRevision: revisionOf(doc) }, evaluate);
    assert.ok(result.changed && !result.isError, result.content);
    return result.state.doc;
  };
  const move = (doc: StudioDoc, z: number): StudioDoc => ({ ...doc, nodes: doc.nodes.map((node, index) =>
    index === 3 && node.kind === 'translate' ? { ...node, offset: [0, 0, z] } : node) });
  const acceptedBreps = [];
  const names = [wall, 'n0.reverse'] as const;
  for (const [first, second] of [[offset, replace], [replace, offset]]) {
    const initial = await apply(base, first), accepted = await apply(initial, second);
    assert.deepEqual(accepted.nodes.slice(0, 5), initial.nodes);
    const binding = accepted.nodes.find(node => node.kind === 'replace-face');
    assert.ok(binding?.kind === 'replace-face');
    assert.deepEqual([binding.target.feature, binding.target.face], ['n3', reference]);
    const pair = accepted.nodes[5];
    assert.ok(pair.kind === 'replace-face' || pair.kind === 'offset-face');
    assert.deepEqual(pair.parent, { node: 4, side: 'solid' });
    const measure = (doc: StudioDoc, height: number) => {
      const { brep } = partBreps(doc).find(item => item.key === 'b5')!;
      const report = checkBrep(brep, { strict: true });
      assert.ok(report.valid, report.issues.join('\n'));
      assert.deepEqual(report.counts, { bodies: 1, shells: 1, faces: 6, loops: 6, coedges: 24, edges: 12, vertices: 8 });
      const top = faceGeometry(brep.faces.find(face => face.name === cap)!);
      assert.ok(top.kind === 'plane');
      near(top.n[1] / top.n[2], .5);
      near(top.o[2] + .5 * (top.o[1] - 20), height);
      near(brepMassProperties(brep, 1).volume, 40 * Math.PI * height - (12 ** 3 - 8 ** 3) / 3);
      return brep;
    };
    const before = measure(accepted, 13);
    acceptedBreps.push(before);
    const moved = move(accepted, -2), current = measure(moved, 11);
    assert.deepEqual(moved.nodes.slice(4), accepted.nodes.slice(4));
    const opened = await readStudioFile(encodeStudioFile(moved));
    assert.ok('doc' in opened);
    assert.deepEqual(opened.doc, moved);
    assert.deepEqual(measure(opened.doc, 11), current);
    const snapshot = partSnapshot(moved);
    assert.equal(isExactThickenEdit(moved, snapshot, 5, current, names), true);
    assert.equal(isExactThickenEdit(moved, snapshot, 5, before, names), false);
    const proof = await runCheck(moved, (await stateOf(moved)).bodies, evaluate, {
      query: { fn: 'radial_wall', a: names[0], b: names[1] }, op: '==', value: 4, tol: 0.01, unit: 'mm',
    });
    assert.equal(proof.status, 'pass');
    near(typeof proof.measured === 'number' ? proof.measured : undefined, 4);
    const collapsed = await evaluate(move(accepted, -7));
    assert.ok(!collapsed.ok);
    assert.match(collapsed.error.detail, /opposite cap/i);
    const third = await dispatchTool(await stateOf(accepted), 'features', {
      action: 'command', command: 'offset-face', faces: [names[1]], values: { d: 1 },
    }, evaluate);
    assert.ok(third.isError && !third.changed);
    assert.equal(third.state.doc, accepted);
  }
  assert.deepEqual(acceptedBreps[0], acceptedBreps[1]);
  const tiltBeforeRadial = await apply(move(base, -7), replace);
  assert.ok((await evaluate(tiltBeforeRadial)).ok);
  const expanded = await dispatchTool(await stateOf(tiltBeforeRadial), 'features', offset, evaluate);
  assert.ok(expanded.isError && !expanded.changed);
  assert.match(expanded.content, /opposite cap/i);
});

test('the linked upper-cap wall edit requires current ownership and a pinned single distance', async () => {
  const cap = 'n0.v-max', wall = 'n0.normal', inner = 'n0.reverse';
  async function command(doc: StudioDoc, name: string, faces: string[], values?: Record<string, number>) {
    const reply = await dispatchTool(await stateOf(doc), 'features', { action: 'command', command: name, faces, values,
      expectedRevision: revisionOf(doc) }, evaluate);
    assert.ok(reply.changed && !reply.isError, reply.content);
    return reply.state.doc;
  }
  const source = inclinedCapSource();
  const linked = await command(source, 'replace-face', [cap, 'n2.bottom']);
  const original = await command(linked, 'offset-face', [wall], { d: 2 }), index = 5;
  const move = (doc: StudioDoc, z: number): StudioDoc => ({ ...doc, nodes: doc.nodes.map((node, i) =>
    i === 3 && node.kind === 'translate' ? { ...node, offset: [0, 0, z] } : node) });
  const moved = move(original, -2), accepted = await stateOf(moved);
  const req = { action: 'edit', index, expectedRevision: revisionOf(moved), values: { offsetDistance: 3 } };
  const discovery = await dispatchTool(accepted, 'features', { action: 'edit', index }, evaluate);
  assert.match(discovery.content, /values\.offsetDistance .*current value 2/);
  for (const bad of [
    { ...req, expectedRevision: undefined },
    { ...req, expectedRevision: revisionOf(original) },
    { ...req, values: { offsetDistance: 3, d: 1 } },
    { ...req, values: { offsetDistance: 0 } },
    { ...req, values: { offsetDistance: 2 } },
  ]) {
    const refused = await dispatchTool(accepted, 'features', bad, evaluate);
    assert.ok(refused.isError && !refused.changed, refused.content);
    assert.equal(refused.state.doc, moved);
  }
  const contact = await dispatchTool(accepted, 'features', { ...req, values: { offsetDistance: 12 } }, evaluate);
  assert.ok(contact.isError && !contact.changed, contact.content);
  assert.match(contact.content, /opposite cap/i);
  assert.equal(contact.state.doc, moved);

  const result = await dispatchTool(accepted, 'features', req, evaluate);
  assert.ok(!result.isError && result.changed, result.content);
  const edited = result.state.doc;
  assert.deepEqual(edited.nodes.slice(0, index), moved.nodes.slice(0, index));
  assert.deepEqual(edited.nodes[index], { ...moved.nodes[index], distance: 3 });
  assert.deepEqual(edited.outputs, moved.outputs);
  const saved = await readStudioFile(encodeStudioFile(edited));
  assert.ok('doc' in saved);
  const native = (doc: StudioDoc) => partBreps(doc).find(body => body.key === 'b5')?.brep;
  const brep = native(edited);
  assert.ok(brep && checkBrep(brep, { strict: true }).valid);
  assert.deepEqual(native(saved.doc), brep);
  near(brepMassProperties(brep, 1).volume, 52.5 * 11 * Math.PI - (13 ** 3 - 8 ** 3) / 3);
  const after = await stateOf(saved.doc);
  const proof = await runCheck(saved.doc, after.bodies, evaluate, {
    query: { fn: 'radial_wall', a: wall, b: inner }, op: '==', value: 5, tol: 0.01, unit: 'mm',
  });
  assert.equal(proof.status, 'pass');
  near(typeof proof.measured === 'number' ? proof.measured : undefined, 5);

  const innerOriginal = await command(linked, 'offset-face', [inner], { d: -1 });
  const innerResult = await dispatchTool(await stateOf(innerOriginal), 'features', {
    ...req, expectedRevision: revisionOf(innerOriginal), values: { offsetDistance: 1 },
  }, evaluate);
  assert.ok(innerResult.changed && !innerResult.isError, innerResult.content);
  const innerBrep = native(innerResult.state.doc);
  const innerFace = innerBrep?.faces.find(face => face.name === inner);
  assert.ok(innerFace);
  const innerSupport = faceGeometry(innerFace);
  assert.ok(innerSupport.kind === 'cylinder' && innerSupport.out === -1);
  near(innerSupport.r, 7);

  const plainRadial = await command(source, 'offset-face', [wall], { d: 2 });
  const continued = withNode(moved, { kind: 'translate', parent: { node: index, side: 'solid' }, offset: [1, 0, 0] });
  for (const [doc, index] of [[plainRadial, 4], [continued, 5]] as const) {
    const refused = await dispatchTool(await stateOf(doc), 'features', { ...req, index, expectedRevision: revisionOf(doc) }, evaluate);
    assert.ok(refused.isError && !refused.changed, refused.content);
    assert.equal(refused.state.doc, doc);
  }
  const incompleteView = { ...accepted, bodies: accepted.bodies.filter(body => body.ref?.node !== 3) };
  const missingDonor = await dispatchTool(incompleteView, 'features', req, evaluate);
  assert.ok(missingDonor.isError && !missingDonor.changed);
  assert.equal(missingDonor.state.doc, moved);
});

async function applyLinkedCapCommand(doc: StudioDoc, name: string, faces: string[], values?: Record<string, number>) {
  const reply = await dispatchTool(await stateOf(doc), 'features', {
    action: 'command', command: name, faces, values, expectedRevision: revisionOf(doc),
  }, evaluate);
  assert.ok(reply.changed && !reply.isError, reply.content);
  return reply.state.doc;
}

async function boredSemicylinder(wallFirst: boolean) {
  const source = inclinedCapSource();
  const replace = (doc: StudioDoc) => applyLinkedCapCommand(doc, 'replace-face', ['n0.v-max', 'n2.bottom']);
  const offset = (doc: StudioDoc) => applyLinkedCapCommand(doc, 'offset-face', ['n0.normal'], { d: 2 });
  const stock = wallFirst ? await replace(await offset(source)) : await offset(await replace(source));
  const circle = withNode(stock, { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 1.5,
    plane: { origin: [20, 25, 3], normal: [0, 1, 0], xAxis: [1, 0, 0] } });
  const tool = withNode(circle, { kind: 'extrude', sketch: 6, height: 9 });
  return withNode(tool, { kind: 'difference', parent: { node: 5, side: 'solid' }, tool: { node: 7, side: 'solid' } });
}

test('wall evidence follows the current Exact semicylinder through bore repair', async () => {
  const a = 'n0.normal', b = 'n0.reverse', solid = (node: number) => ({ node, side: 'solid' as const });
  const check = { query: { fn: 'radial_wall', a, b }, op: '>=', value: 4, tol: 0.01, unit: 'mm' } as const;
  const read = async (doc: StudioDoc, query: { fn: 'radial_wall'; a: string; b: string } = check.query) =>
    runCheck(doc, (await stateOf(doc)).bodies, evaluate, { ...check, query });

  for (const wallFirst of [false, true]) {
    const cut = await boredSemicylinder(wallFirst);
    assert.equal((await read(cut)).status, 'unknown');

    const healed = await applyLinkedCapCommand(cut, 'delete-face', ['n7.side0#2']);
    const proof = await read(healed);
    assert.equal(proof.status, 'pass');
    near(typeof proof.measured === 'number' ? proof.measured : undefined, 4);
    assert.deepEqual(proof.entities, [a, b]);
    assert.deepEqual(await read(healed, { fn: 'radial_wall', a: b, b: a }), proof);
    assert.equal((await read(healed, { fn: 'radial_wall', a, b: 'n0.v-max' })).status, 'unknown');

    const thinner = structuredClone(healed), wall = thinner.nodes[wallFirst ? 4 : 5];
    assert.ok(wall.kind === 'offset-face' && wall.target === undefined);
    wall.distance = 1;
    const failure = await read(thinner);
    assert.equal(failure.status, 'fail');
    near(typeof failure.measured === 'number' ? failure.measured : undefined, 3);
    assert.deepEqual(failure.entities, [a, b]);
    const current = partSnapshot(thinner);
    const repaired = current.outputs.find(output => output.id === 'n9')!.brep;
    const previous = partSnapshot(healed).outputs.find(output => output.id === 'n9')!.brep;
    assert.equal(isExactThickenBoreHeal(thinner, current, 9, repaired, [a, b]), true);
    assert.equal(isExactThickenBoreHeal(thinner, current, 9, previous, [a, b]), false);

    const opened = await readStudioFile(encodeStudioFile(healed));
    assert.ok('doc' in opened);
    assert.deepEqual(await read(opened.doc), proof);

    const moved = withNode(healed, { kind: 'translate', parent: solid(9), offset: [2, 0, 0] });
    assert.equal((await read(moved)).status, 'unknown');
  }
});

test('a terminal signed outer-wall Offset preserves the complete radial bore and linked cap', async () => {
  const wall = 'n0.normal', inner = 'n0.reverse', cap = 'n0.v-max';
  for (const wallFirst of [false, true]) {
    const cut = await boredSemicylinder(wallFirst), state = await stateOf(cut);
    const body = state.bodies.findIndex(candidate => candidate.key === 'b8');
    assert.ok(body >= 0);
    const context = (faceName: string) => {
      const face = state.bodies[body].mesh.faces.findIndex(face => face.name === faceName);
      assert.ok(face >= 0, faceName);
      return { doc: cut, bodies: state.bodies, selection: { faces: [{ body, face }], edges: [], bodies: [] } };
    };
    const ctx = context(wall);
    assert.ok(offsetFaceCommand.available(ctx).ok);
    for (const other of [inner, cap, 'n7.side0']) assert.ok(!offsetFaceCommand.available(context(other)).ok);
    assert.deepEqual(offsetFaceCommand.fields!(ctx).map(field => field.key), ['d']);
    assert.deepEqual(offsetFaceCommand.defaults!(ctx), { d: 1 });
    const [handle] = offsetFaceCommand.handles!(ctx, { d: 1 });
    near(handle.at[0], 20);
    near(handle.at[1], 32);
    assert.ok(handle.at[2] > 0 && handle.at[2] < 1.5);
    handle.dir.forEach((component, axis) => near(component, axis === 1 ? 1 : 0));

    const inspect = (doc: StudioDoc, key: string) => partBreps(doc).find(row => row.key === key)!.brep;
    const assertOffset = async (doc: StudioDoc, distance: number) => {
      assert.deepEqual(doc.nodes.slice(0, 9), cut.nodes);
      const node = doc.nodes[9];
      assert.ok(node.kind === 'offset-face');
      assert.deepEqual([node.parent, node.faces, node.distance], [{ node: 8, side: 'solid' }, [wall], distance]);
      assert.equal(node.sigs?.[wall]?.k, 'curved');
      const brep = inspect(doc, 'b9'), report = checkBrep(brep, { strict: true });
      assert.equal(report.valid, true);
      assert.equal(report.topology[0].genus, 1);
      const earlier = structuredClone(cut), prior = earlier.nodes[wallFirst ? 4 : 5];
      assert.ok(prior.kind === 'offset-face' && prior.target === undefined);
      prior.distance += distance;
      // Original Difference ID and authored tolerances are shared by the two orderings.
      assert.deepEqual(brep, inspect(earlier, 'b8'));
      assert.deepEqual(inspect(doc, 'b3'), inspect(cut, 'b3'));
      const opened = await readStudioFile(encodeStudioFile(doc));
      assert.ok('doc' in opened);
      assert.deepEqual(opened.doc, doc);
      assert.deepEqual(inspect(opened.doc, 'b9'), brep);
    };

    const expanded = offsetFaceCommand.build!(ctx, { d: 1 });
    await assertOffset(expanded, 1);
    assert.deepEqual(await applyLinkedCapCommand(cut, 'offset-face', [wall], { d: 1 }), expanded);
    const editor = editSavedOffsetFaceCommand(expanded, 9);
    assert.ok(editor?.build);
    const ready = await stateOf(expanded), editCtx = { ...ready, selection: { faces: [], edges: [], bodies: [] } };
    await assertOffset(editor.build(editCtx, { d: -1 }), -1);
    const bad = await evaluate(editor.build(editCtx, { d: 3 }));
    assert.ok(!bad.ok);
    assert.match(bad.error.detail, /through bore|cutter|opening/i);
  }
});

test('reviewed wall proposals edit the terminal outer Offset of a certified radial bore', async () => {
  const face = 'n0.normal', index = 9;
  for (const wallFirst of [false, true]) {
    const cut = await boredSemicylinder(wallFirst);
    const start = await applyLinkedCapCommand(cut, 'offset-face', [face], { d: -1 });
    const original = await stateOf(start);
    const moved = structuredClone(start), donor = moved.nodes[3], offset = moved.nodes[index];
    assert.ok(donor.kind === 'translate' && offset.kind === 'offset-face' && offset.target === undefined);
    donor.offset[2] = -1;
    const current = await stateOf(moved);
    const edit = { action: 'edit', index, expectedRevision: revisionOf(moved), values: { offsetDistance: 1 } };
    const discovery = { action: 'edit', index };
    assert.match((await dispatchTool(current, 'features', discovery, evaluate)).content, /values\.offsetDistance .*current value -1/);

    const stale = await dispatchTool(current, 'features', { ...edit, expectedRevision: revisionOf(start) }, evaluate);
    assert.equal(JSON.parse(stale.content).code, 'EDIT_STALE');
    assert.equal(stale.state.doc, moved);
    for (const distance of [0, 3]) {
      const refused = await dispatchTool(current, 'features', { ...edit, values: { offsetDistance: distance } }, evaluate);
      assert.ok(refused.isError && !refused.changed);
      assert.equal(refused.state.doc, moved);
      if (distance === 3) assert.match(JSON.parse(refused.content).detail, /does not preserve both openings/i);
    }

    const output = current.bodies.find(body => body.ref?.node === index)!;
    const blind = { ...moved, nodes: moved.nodes.map(node => node === offset ? { ...offset, distance: 3 } : node) };
    const suppressed = { ...moved, nodes: moved.nodes.map(node => node === offset ? { ...offset, suppressed: true as const } : node) };
    const wrongFace = { ...moved, nodes: moved.nodes.map(node => node === offset ? { ...offset, faces: ['n0.reverse'] as [string] } : node) };
    const rematched = { ...moved, nodes: moved.nodes.map(node => node === offset ? { ...offset, rematched: { [face]: 'n0.reverse' } } : node) };
    const continued = withNode(moved, { kind: 'translate', parent: { node: index, side: 'solid' }, offset: [0, 0, 1] });
    for (const unowned of [
      { ...current, bodies: original.bodies },
      { ...current, bodies: [output, output] },
      { ...current, doc: blind },
      { ...current, doc: suppressed },
      { ...current, doc: wrongFace },
      { ...current, doc: rematched },
      { ...current, doc: continued },
    ]) {
      assert.doesNotMatch((await dispatchTool(unowned, 'features', discovery, evaluate)).content, /values\.offsetDistance/);
      const refused = await dispatchTool(unowned, 'features', { ...edit, expectedRevision: revisionOf(unowned.doc) }, evaluate);
      assert.ok(refused.isError && !refused.changed, refused.content);
      assert.equal(refused.state.doc, unowned.doc);
    }

    const pending = await dispatchTool(current, 'proposals', {
      action: 'propose', title: 'Offset the outside wall and retain both bore openings',
      ops: [{ tool: 'features', args: edit }],
    }, evaluate);
    assert.ok(!pending.isError && pending.changed, pending.content);
    assert.deepEqual(pending.state.doc.nodes, moved.nodes);
    assert.deepEqual(pending.state.doc.outputs, moved.outputs);
    assert.equal(pending.state.doc.proposals?.[0].status, 'open');
    const accepted = await acceptProposal(pending.state, 'P1', evaluate);
    assert.ok('state' in accepted, 'error' in accepted ? accepted.error : '');
    const approved = accepted.state.doc;
    assert.deepEqual(approved.nodes, [...moved.nodes.slice(0, index), { ...offset, distance: 1 }]);
    assert.deepEqual(approved.outputs, moved.outputs);
    const result = partBreps(approved).find(body => body.key === 'b9')!.brep;
    const report = checkBrep(result, { strict: true });
    assert.ok(report.valid);
    assert.equal(report.topology[0].genus, 1);
    const donorBody = (doc: StudioDoc) => partBreps(doc).find(body => body.key === 'b3')!.brep;
    assert.deepEqual(donorBody(approved), donorBody(moved));
    const nativeRead = await readStudioFile(encodeStudioFile(approved));
    assert.ok('doc' in nativeRead);
    assert.deepEqual(partBreps(nativeRead.doc), partBreps(approved));

    const guarded = { ...moved, requirements: [{ id: 'WALL-4', source: 'Retain a measured radial wall of 4 mm.',
      hard: true, check: { query: { fn: 'radial_wall', a: face, b: 'n0.reverse' }, op: '>=', value: 4, unit: 'mm' } }] } satisfies StudioDoc;
    const guardedProposal = await dispatchTool({ ...current, doc: guarded }, 'proposals', {
      action: 'propose', title: 'Request a verified radial wall', requirements: ['WALL-4'],
      ops: [{ tool: 'features', args: { ...edit, expectedRevision: revisionOf(guarded) } }],
    }, evaluate);
    assert.ok(!guardedProposal.isError && guardedProposal.changed, guardedProposal.content);
    assert.equal(guardedProposal.state.doc.proposals?.[0].checks?.after.unknown, 1);
    const guardedBefore = JSON.stringify(guardedProposal.state.doc);
    const blocked = await acceptProposal(guardedProposal.state, 'P1', evaluate);
    assert.match('error' in blocked ? blocked.error : '', /WALL-4.*wall thickness/i);
    assert.equal(JSON.stringify(guardedProposal.state.doc), guardedBefore);
  }
});

test('a pending bored wall image and exact inspection share one candidate review revision', async () => {
  const outer = 'n0.normal', boreFace = 'n7.side0#1';
  const cut = await boredSemicylinder(false);
  const doc = await applyLinkedCapCommand(cut, 'offset-face', [outer], { d: -1 });
  const base = await stateOf(doc), expectedRevision = revisionOf(doc);
  const call = (state: ChatState, args: Record<string, unknown>) => dispatchTool(state, 'query', args, evaluate);
  const args = { action: 'edit', index: 9, expectedRevision, values: { offsetDistance: 1 } };
  const propose = (state: ChatState, title: string) => dispatchTool(state, 'proposals', {
    action: 'propose', title, ops: [{ tool: 'features', args }],
  }, evaluate);
  const first = await propose(base, 'First review'), second = await propose(first.state, 'Same geometry, separate review');
  assert.ok(!first.isError && !second.isError, second.content);
  const pending = second.state, before = JSON.stringify(pending.doc);
  const listed = await dispatchTool(pending, 'proposals', { action: 'list' }, evaluate);
  const [p1, p2] = JSON.parse(listed.content).proposals;
  assert.match(p1.modelReviewRevision, /^[a-f0-9]{64}$/);
  assert.match(p2.modelReviewRevision, /^[a-f0-9]{64}$/);
  assert.notEqual(p1.modelReviewRevision, p2.modelReviewRevision);
  const review = { expectedRevision, proposal: p1.id, expectedProposalRevision: p1.modelReviewRevision };
  const shown = await call(pending, { ...review, action: 'render' });
  assert.ok(!shown.isError && !shown.changed, shown.content);
  assert.equal(shown.state, pending);
  const meta = JSON.parse(shown.content), png = shown.images![0].data;
  assert.equal(meta.imageSha256, sha256Hex(Buffer.from(png, 'base64')));
  assert.match(meta.candidate.reviewRevision, /^[a-f0-9]{64}$/);
  assert.deepEqual([meta.candidate.proposal, meta.candidate.proposalRevision, meta.candidate.baseRevision],
    [p1.id, p1.modelReviewRevision, expectedRevision]);
  assert.notEqual(meta.revision, expectedRevision);
  const inspect = { ...review, action: 'inspect', faces: [outer, boreFace], expectedReviewRevision: meta.candidate.reviewRevision };
  const observed = await call(pending, inspect);
  assert.ok(!observed.isError && !observed.changed, observed.content);
  assert.equal(observed.state, pending);
  const result = JSON.parse(observed.content);
  assert.deepEqual([result.revision, result.candidate, result.bore], [meta.revision, meta.candidate, meta.bore]);
  assert.equal(result.imageSha256, meta.imageSha256);
  for (const [index, [radius, sense]] of [[13, 'away-from-axis'], [1.5, 'toward-axis']].entries()) {
    const face = result.faces[index];
    near(face.geometry.radius, Number(radius));
    assert.equal(face.geometry.outwardNormal, sense);
  }
  near(result.bore.diameter, 3);
  assert.deepEqual(result.bore.openings.map((opening: { face: string }) => opening.face), ['n0.normal', 'n0.reverse']);
  assert.equal(new Set(result.bore.openings.flatMap((opening: { edges: string[] }) => opening.edges)).size, 16);

  const otherReview = { ...review, proposal: p2.id, expectedProposalRevision: p2.modelReviewRevision };
  const other = await call(pending, { ...otherReview, action: 'render' });
  assert.ok(!other.isError, other.content);
  assert.equal(other.images?.[0].data, png);
  assert.notEqual(JSON.parse(other.content).candidate.reviewRevision, meta.candidate.reviewRevision);
  const movedDoc = structuredClone(pending.doc), donor = movedDoc.nodes[3];
  assert.ok(donor.kind === 'translate');
  donor.offset[2] = -1;
  const moved = await stateOf(movedDoc);
  const accepted = await acceptProposal(pending, p1.id, evaluate);
  assert.ok('state' in accepted);
  for (const [state, input, code] of [
    [pending, { ...inspect, expectedReviewRevision: undefined }, 'MODEL_REVIEW_INPUT'],
    [pending, { ...inspect, expectedReviewRevision: '0'.repeat(64) }, 'MODEL_REVIEW_IMAGE_STALE'],
    [pending, { ...inspect, ...otherReview }, 'MODEL_REVIEW_IMAGE_STALE'],
    [pending, { ...inspect, proposal: p2.id }, 'MODEL_REVIEW_PROPOSAL_STALE'],
    [pending, { ...inspect, expectedRevision: meta.revision }, 'MODEL_REVIEW_BASE_STALE'],
    [moved, inspect, 'MODEL_REVIEW_BASE_STALE'],
    [moved, { ...inspect, expectedRevision: revisionOf(movedDoc) }, 'MODEL_REVIEW_PROPOSAL_STALE'],
    [accepted.state, inspect, 'MODEL_REVIEW_BASE_STALE'],
    [accepted.state, { ...inspect, expectedRevision: revisionOf(accepted.state.doc) }, 'MODEL_REVIEW_UNAVAILABLE'],
  ] as const) {
    const refused = await call(state, input);
    assert.ok(refused.isError && !refused.changed, refused.content);
    assert.equal(refused.state, state);
    assert.equal(JSON.parse(refused.content).code, code);
    assert.equal(refused.images, undefined);
  }
  assert.equal(JSON.stringify(pending.doc), before);
  const read = await readStudioFile(encodeStudioFile(accepted.state.doc));
  assert.ok('doc' in read);
  assert.equal(digestOf(partBreps(read.doc).find(body => body.key === 'b9')!.brep), meta.candidate.bodySha256);
  const current = await call(await stateOf(read.doc), { action: 'render', expectedRevision: meta.revision });
  assert.ok(!current.isError, current.content);
  assert.equal(current.images?.[0].data, png);
});

test('Replace face accepts an independent open curved surface sheet via replaceFaceCommand and evaluateDoc (#5296)', async () => {
  // Exact #5296 StudioDoc workflow: 40x40x20 mm box + open 3-pt arc on XZ plane + Surface Extrude (50 mm symmetric)
  const R = 30.4, cz = 5;
  const endZ = cz + Math.sqrt(R * R - 24.8 * 24.8);
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [-20, -20], max: [20, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 20 });
  // XZ plane: origin [0, 0, 0], normal [0, -1, 0], xAxis [1, 0, 0] => local (u, v) -> world (u, 0, v)
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'loop',
    closed: false,
    plane: { origin: [0, 0, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
    segments: [{ kind: 'arc', start: [-24.8, endZ], end: [24.8, endZ], center: [0, cz], direction: 'cw' }],
    end: [24.8, endZ],
  });
  doc = withNode(doc, {
    kind: 'surface-extrude',
    version: 1,
    sketch: 2,
    direction: 'symmetric',
    distance: 50,
  });
  const st = await stateOf(doc);
  const boxIdx = st.bodies.findIndex(b => b.ref?.node === 1);
  const sheetIdx = st.bodies.findIndex(b => b.ref?.node === 3);
  assert.ok(boxIdx >= 0 && sheetIdx >= 0);
  assert.equal(st.bodies[sheetIdx].topology?.kind, 'sheet');
  const topFaceIdx = st.bodies[boxIdx].mesh.faces.findIndex(f => f.name === 'n1.top');
  assert.ok(topFaceIdx >= 0);

  const ctx = {
    doc,
    bodies: st.bodies,
    selection: { faces: [{ body: boxIdx, face: topFaceIdx }], edges: [], bodies: [] },
  };
  assert.equal(replaceFaceCommand.available(ctx).ok, true);
  const pickedValues = replaceFaceCommand.onPick!(ctx, {}, { face: { body: sheetIdx, face: 0 }, edge: null, body: sheetIdx });
  assert.ok(pickedValues && !('error' in pickedValues), JSON.stringify(pickedValues));
  const built = replaceFaceCommand.build!(ctx, pickedValues);
  const ev = await evaluate(built);
  assert.ok(ev.ok, ev.ok ? '' : ev.error.detail);
  const replacedBrep = partBreps(built).find(b => b.key === 'b4')?.brep;
  assert.ok(replacedBrep);
  assert.equal(checkBrep(replacedBrep, { strict: true }).valid, true);
  const exactVol = 40 * (5 * 40 + 20 * Math.sqrt(R * R - 400) + R * R * Math.asin(20 / R));
  near(brepMassProperties(replacedBrep, 1).volume, exactVol, 0.05);

  // Save/Open round-trip preserves sheet target
  const opened = await readStudioFile(encodeStudioFile(built));
  assert.ok('doc' in opened);
  assert.deepEqual(opened.doc, built);
});

test('Replace face admits planar faces on split, offset-face, and delete-face healed solids without sheet bodies (#5428)', async () => {
  // Exact #5428 workflow: Box 60x40x30 + center Ø16 through hole -> YZ(X=0) split negative -> side offset -5 mm -> delete-face heal
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [-30, -20], max: [30, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 30 });
  doc = withNode(doc, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [0, 0], radius: 8 });
  doc = withNode(doc, { kind: 'split', parent: { node: 2, side: 'solid' }, axis: 'x', at: 0 });
  const splitState = await stateOf(doc);
  const negBody = splitState.bodies.find(b => b.ref?.node === 3 && b.ref?.side === 'negative')!;
  const sideFace = negBody.mesh.faces.find(f => f.nativeAxisPlane?.axis === 'y' && f.nativeAxisPlane.at > 0)!;
  assert.ok(sideFace && sideFace.exact?.kind === 'plane');
  doc = withNode(doc, {
    kind: 'offset-face',
    parent: { node: 3, side: 'negative' },
    faces: [sideFace.name],
    distance: -5,
    sigs: { [sideFace.name]: { k: 'plane', p: sideFace.centroid, d: sideFace.exact.n, s: sideFace.area } },
  });
  const offsetState = await stateOf(doc);
  const offBody = offsetState.bodies.find(b => b.ref?.node === 4)!;
  const holeFace = offBody.mesh.faces.find(f => f.exact?.kind === 'cylinder')!;
  doc = withNode(doc, { kind: 'delete-face', parent: { node: 4, side: 'solid' }, faces: [holeFace.name], generalized: true });

  // Add a tilted reference donor solid (NO open sheet bodies in scene)
  const n = Math.hypot(1, 0, 10);
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [-10, -10],
    max: [10, 10],
    plane: { origin: [-15, 0, 28], normal: [1 / n, 0, 10 / n], xAxis: [10 / n, 0, -1 / n] },
  });
  doc = withNode(doc, { kind: 'extrude', sketch: 6, height: 4 });
  const st = await stateOf(doc);
  assert.equal(st.bodies.some(b => b.topology?.kind === 'sheet'), false, 'no open sheet bodies present');

  const healedIdx = st.bodies.findIndex(b => b.ref?.node === 5);
  const donorIdx = st.bodies.findIndex(b => b.ref?.node === 7);
  assert.ok(healedIdx >= 0 && donorIdx >= 0);
  near(st.bodies[healedIdx].volume, 31500);
  const topFaceIdx = st.bodies[healedIdx].mesh.faces.findIndex(f => f.nativeAxisPlane?.axis === 'z' && f.nativeAxisPlane.at > 0);
  const donorBottomIdx = st.bodies[donorIdx].mesh.faces.findIndex(f => f.name === 'n7.bottom');
  assert.ok(topFaceIdx >= 0 && donorBottomIdx >= 0);

  const ctx = {
    doc,
    bodies: st.bodies,
    selection: { faces: [{ body: healedIdx, face: topFaceIdx }], edges: [], bodies: [] },
  };
  assert.equal(replaceFaceCommand.available(ctx).ok, true, 'healed solid planar face must be admitted to replace-face');
  const pickedValues = replaceFaceCommand.onPick!(ctx, {}, { face: { body: donorIdx, face: donorBottomIdx }, edge: null });
  assert.ok(pickedValues && !('error' in pickedValues), JSON.stringify(pickedValues));
  const built = replaceFaceCommand.build!(ctx, pickedValues);
  assert.equal(directFaceDocumentProblem(built), null);
  const ev = await evaluate(built);
  assert.ok(ev.ok, ev.ok ? '' : ev.error.detail);
  const replacedBrep = partBreps(built).find(b => b.key === 'b8')?.brep;
  assert.ok(replacedBrep);
  assert.equal(checkBrep(replacedBrep, { strict: true }).valid, true);
  // Plane passes through (-15, 0, 28) with normal (1, 0, 10)/sqrt(101); average z over x in [-30, 0] is 28 -> V = 30 * 35 * 28 = 29400 mm³
  near(brepMassProperties(replacedBrep, 1).volume, 30 * 35 * 28);
  const replacedTop = replacedBrep.faces.find(f => f.name === 'n1.top')!;
  const topGeo = faceGeometry(replacedTop);
  assert.equal(topGeo.kind, 'plane');
  const signedDot = topGeo.n[0] * (1 / n) + topGeo.n[1] * 0 + topGeo.n[2] * (10 / n);
  assert.ok(signedDot >= 1 - 1e-6, `outward normal must match tilted plane (signedDot=${signedDot})`);

  // Also verify direct replace-face on a split negative half (parent.side === 'negative')
  let splitOnly = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [-30, -20], max: [30, 20] });
  splitOnly = withNode(splitOnly, { kind: 'extrude', sketch: 0, height: 30 });
  splitOnly = withNode(splitOnly, { kind: 'split', parent: { node: 1, side: 'solid' }, axis: 'x', at: 0 });
  splitOnly = withNode(splitOnly, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [-10, -10],
    max: [10, 10],
    plane: { origin: [-15, 0, 26], normal: [1 / n, 0, 10 / n], xAxis: [10 / n, 0, -1 / n] },
  });
  splitOnly = withNode(splitOnly, { kind: 'extrude', sketch: 3, height: 4 });
  const splitSt = await stateOf(splitOnly);
  const splitNegIdx = splitSt.bodies.findIndex(b => b.ref?.node === 2 && b.ref?.side === 'negative');
  const splitDonorIdx = splitSt.bodies.findIndex(b => b.ref?.node === 4);
  const splitTopIdx = splitSt.bodies[splitNegIdx].mesh.faces.findIndex(f => f.nativeAxisPlane?.axis === 'z' && f.nativeAxisPlane.at > 0);
  const splitDonorBotIdx = splitSt.bodies[splitDonorIdx].mesh.faces.findIndex(f => f.name === 'n4.bottom');
  const splitCtx = {
    doc: splitOnly,
    bodies: splitSt.bodies,
    selection: { faces: [{ body: splitNegIdx, face: splitTopIdx }], edges: [], bodies: [] },
  };
  assert.equal(replaceFaceCommand.available(splitCtx).ok, true, 'split half planar face must be admitted');
  const splitPicked = replaceFaceCommand.onPick!(splitCtx, {}, { face: { body: splitDonorIdx, face: splitDonorBotIdx }, edge: null });
  assert.ok(splitPicked && !('error' in splitPicked), JSON.stringify(splitPicked));
  const splitBuilt = replaceFaceCommand.build!(splitCtx, splitPicked);
  assert.equal(directFaceDocumentProblem(splitBuilt), null);
  const splitEv = await evaluate(splitBuilt);
  assert.ok(splitEv.ok, splitEv.ok ? '' : splitEv.error.detail);
  const splitBrep = partBreps(splitBuilt).find(b => b.key === 'b5')?.brep;
  assert.ok(splitBrep && checkBrep(splitBrep, { strict: true }).valid);
  near(brepMassProperties(splitBrep, 1).volume, 30 * 40 * 26);
});

test('#6707: editSavedReplaceFaceCommand strips consume when switching sheet+consume:true to planar target', async () => {
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [-28, -20], max: [28, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 22 });
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'polygon',
    closed: false,
    points: [[-32, 20], [0, 26], [32, 19]],
    plane: { origin: [0, -24, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
  });
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'polygon',
    closed: false,
    points: [[-32, 18], [0, 24], [32, 21]],
    plane: { origin: [0, 24, 0], normal: [0, -1, 0], xAxis: [1, 0, 0] },
  });
  doc = withNode(doc, { kind: 'surface-loft', version: 1, sections: [2, 3], smooth: true });
  const n = Math.hypot(1, 10);
  doc = withNode(doc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [-10, -10],
    max: [10, 10],
    plane: { origin: [0, 0, 26], normal: [1 / n, 0, 10 / n], xAxis: [10 / n, 0, -1 / n] },
  });
  doc = withNode(doc, { kind: 'extrude', sketch: 5, height: 4 });
  doc = withNode(doc, {
    kind: 'replace-face',
    parent: { node: 1, side: 'solid' },
    faces: ['n1.top'],
    sheet: { node: 4, side: 'solid' },
    consume: true,
    sigs: { 'n1.top': { k: 'plane', p: [0, 0, 22], d: [0, 0, 1], s: 56 * 40, n: 1 } },
  });

  const st = await stateOf(doc);
  const donorIdx = st.bodies.findIndex(b => b.ref?.node === 6);
  const donorBottomIdx = st.bodies[donorIdx].mesh.faces.findIndex(f => f.name === 'n6.bottom');
  const cmd = editSavedReplaceFaceCommand(doc, 7);
  assert.ok(cmd);
  const ctx = { doc, bodies: st.bodies, selection: { faces: [], edges: [], bodies: [] } };
  const picked = cmd!.onPick!(ctx, {}, { face: { body: donorIdx, face: donorBottomIdx }, edge: null });
  assert.ok(picked && !('error' in picked), JSON.stringify(picked));
  const edited = cmd!.build!(ctx, picked);
  assert.equal(directFaceDocumentProblem(edited), null);
  const editedNode = edited.nodes[7];
  assert.equal(editedNode.kind, 'replace-face');
  assert.equal('consume' in editedNode, false);
  const ev = await evaluate(edited);
  assert.ok(ev.ok, ev.ok ? '' : ev.error.detail);
  const brep = partBreps(edited).find(b => b.key === 'b7')?.brep;
  assert.ok(brep && checkBrep(brep, { strict: true }).valid);
  near(brepMassProperties(brep, 1).volume, 56 * 40 * 26);
});
