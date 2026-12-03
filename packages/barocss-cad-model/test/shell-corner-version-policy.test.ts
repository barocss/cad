import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { checkBrep, faceGeometry, massPropertiesOf } from '@barocss/cad';
import { commandById } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { dispatchTool } from '../src/chat/tools';
import { withNode, type StudioDoc } from '../src/engine/doc';
import {
  encodeStudioFile,
  encodeStudioSnapshot,
  isContainer,
  readStudioFile,
  readStudioSnapshot,
  readStudioWorkingCopy,
  validateSafeSave,
  validateSafeSaveSync,
} from '../src/engine/container';
import { emptyDirect, importSource } from '../src/engine/direct';
import { evaluateDoc } from '../src/engine/evaluate';
import { readStudioDoc, SCHEMA } from '../src/engine/migrate';
import { partSnapshot } from '../src/engine/part';
import { createRouteBundle, routeBundleDocumentIdentity, type CreateRouteBundleMemberInput } from '../src/engine/routeBundle';
import {
  canonicalizeShellCornerNode,
  SHELL_CORNER_KIND,
  SHELL_CORNER_POLICY,
  SHELL_CORNER_VERSION,
} from '../src/engine/shellCornerPolicy';
import { CoreModelNodeSchema, ShellCornerNodeSchema, StudioDocEnvelopeSchema } from '../src/schema';
import { revisionOf } from '../src/util/revision';
import { snapshotKeyOf } from '../src/versions/log';

const lPoints: [number, number][] = [[0, 0], [40, 0], [40, 10], [10, 10], [10, 30], [0, 30]];
const lStock: StudioDoc = {
  format: 'barocss-cad-model',
  schema: 3,
  units: 'mm',
  parameters: {},
  nextId: 2,
  nodes: [
    { kind: 'sketch', id: 'n0', profile: 'polygon', points: lPoints },
    { kind: 'extrude', id: 'n1', sketch: 0, height: 20 },
  ],
  outputs: { b1: { node: 1, side: 'solid' } },
};

const shellCommand = commandById('shell')!;
const near = (actual: number, expected: number) =>
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) < 1e-7, `${actual} vs ${expected}`);

function inspectBrep(doc: StudioDoc) {
  const snapshot = partSnapshot(doc);
  assert.equal(snapshot.outputs.length, 1);
  const body = snapshot.outputs[0];
  const topology = checkBrep(body.brep, { strict: true });
  assert.ok(topology.valid, topology.issues.join('\n'));
  return {
    volume: massPropertiesOf(body).volume,
    faces: body.brep.faces.length,
    shells: body.brep.shells.length,
    cylinders: body.brep.faces.map(f => faceGeometry(f)).filter(g => g.kind === 'cylinder').length,
    faceNames: body.brep.faces.map(f => f.name),
    digest: createHash('sha256').update(JSON.stringify(body.brep)).digest('hex'),
  };
}

function makeRouteBundled(partDoc: StudioDoc): StudioDoc {
  const curve = (id: string, x: number) =>
    `@curve #${id} { type:nurbs; degree:3; knots:[0,0,0,0,1,1,1,1]; control-points:[[${x},0,0],[${x},0,10],[${x},0,20],[${x},0,30]]; weights:[1,1,1,1]; }`;
  const direct = importSource(emptyDirect(), `@model routes { version:0; length-unit:mm; ${curve('a', 60)} ${curve('b', 70)} }`, 'routes');
  const routeDoc: StudioDoc = {
    format: 'barocss-cad-model',
    schema: 3,
    units: 'mm',
    parameters: {},
    direct,
    nextId: 4,
    nodes: [60, 70].flatMap((x, i) => [
      { kind: 'sketch' as const, id: `n${2 * i}`, profile: 'circle' as const, center: [x, 0] as [number, number], radius: 0.5 },
      {
        kind: 'sweep-curve' as const,
        id: `n${2 * i + 1}`,
        sketch: 2 * i,
        name: `route ${i}`,
        path: {
          degree: 3,
          knots: [0, 0, 0, 0, 1, 1, 1, 1],
          controlPoints: [[x, 0, 0], [x, 0, 10], [x, 0, 20], [x, 0, 30]],
          weights: [1, 1, 1, 1],
        },
      },
    ]),
    outputs: { b1: { node: 1, side: 'solid' }, b3: { node: 3, side: 'solid' } },
  };
  const member = (geometry: string, i: number): CreateRouteBundleMemberInput => ({
    id: `m${i}`,
    curveObjectId: direct.objects.find(o => o.geometry === geometry)!.id,
    handleKey: '1',
    sweepFeatureId: `n${2 * i + 1}`,
    profileFeatureId: `n${2 * i}`,
  });
  let bundled = createRouteBundle(routeDoc, {
    id: 'bundle1',
    tieId: 'tie1',
    anchorMM: [65, 0, 10],
    expectedDocumentIdentity: routeBundleDocumentIdentity(routeDoc),
    members: [member('a', 0), member('b', 1)],
  });
  bundled = withNode(bundled, { kind: 'sketch', id: 'n4', profile: 'polygon', points: lPoints });
  bundled = withNode(bundled, { kind: 'extrude', id: 'n5', sketch: 4, height: 20 });
  const shellNode = partDoc.nodes[2];
  assert.ok(shellNode.kind === 'shell' || shellNode.kind === 'shell-corner');
  return withNode(bundled, { ...shellNode, id: 'n6', parent: { node: 5, side: 'solid' } });
}

test('schema remains under adoption hold while shell-corner v1 encodes capability cleanly', async () => {
  assert.equal(SCHEMA, 3);
  assert.equal(SHELL_CORNER_POLICY.kind, 'shell-corner');
  assert.equal(SHELL_CORNER_POLICY.version, 1);

  const evalStock = evaluateDoc(lStock, 1);
  assert.ok(evalStock.ok);
  const ctx = { doc: lStock, bodies: evalStock.bodies, selection: { bodies: [0], faces: [], edges: [] } };

  const builtDefault = shellCommand.build!(ctx, { ...shellCommand.defaults!(ctx), join: 'default' });
  const builtSharp = shellCommand.build!(ctx, { ...shellCommand.defaults!(ctx), join: 'sharp' });
  const builtRound = shellCommand.build!(ctx, { ...shellCommand.defaults!(ctx), join: 'arc' });

  assert.equal(builtDefault.schema, 3);
  assert.equal(builtSharp.schema, 3);
  assert.equal(builtRound.schema, 3);

  assert.equal(builtDefault.nodes[2].kind, 'shell');
  assert.equal(Object.hasOwn(builtDefault.nodes[2], 'join'), false);
  assert.equal(Object.hasOwn(builtDefault.nodes[2], 'version'), false);

  assert.deepEqual(builtSharp.nodes[2], {
    id: 'n2',
    kind: SHELL_CORNER_KIND,
    version: SHELL_CORNER_VERSION,
    parent: { node: 1, side: 'solid' },
    thickness: 2,
    open: [],
    join: 'sharp',
  });
  assert.deepEqual(builtRound.nodes[2], {
    id: 'n2',
    kind: SHELL_CORNER_KIND,
    version: SHELL_CORNER_VERSION,
    parent: { node: 1, side: 'solid' },
    thickness: 2,
    open: [],
    join: 'arc',
  });
});

test('old no-join, explicit Sharp, and explicit Round preserve exact shape identity and acceptance state in current reader', async () => {
  const evalStock = evaluateDoc(lStock, 1);
  assert.ok(evalStock.ok);
  const ctxClosed = { doc: lStock, bodies: evalStock.bodies, selection: { bodies: [0], faces: [], edges: [] } };
  const topIndex = evalStock.bodies[0].mesh.faces.findIndex(f => f.nativePlaneName === 'n1.top');
  assert.ok(topIndex >= 0);
  const ctxTop = { doc: lStock, bodies: evalStock.bodies, selection: { bodies: [], faces: [{ body: 0, face: topIndex }], edges: [] } };

  const legacyClosed = withNode(lStock, { kind: 'shell', parent: { node: 1, side: 'solid' }, thickness: 2, open: [] });
  const sharpClosed = shellCommand.build!(ctxClosed, { ...shellCommand.defaults!(ctxClosed), join: 'sharp' });
  const roundClosed = shellCommand.build!(ctxClosed, { ...shellCommand.defaults!(ctxClosed), join: 'arc' });
  const legacyTop = withNode(lStock, { kind: 'shell', parent: { node: 1, side: 'solid' }, thickness: 2, open: ['n1.top'] });
  const sharpTop = shellCommand.build!(ctxTop, { ...shellCommand.defaults!(ctxTop), join: 'sharp' });
  const roundTop = shellCommand.build!(ctxTop, { ...shellCommand.defaults!(ctxTop), join: 'arc' });

  const expectations = [
    { label: 'legacy-closed', doc: legacyClosed, vol: 6624 - 16 * (4 - Math.PI), faces: 17, cylinders: 1, digest: '2653b15f2f7f3cd8ca6a6828bb0602028d2994e66e70b670f27c94b44ab1c4a4' },
    { label: 'sharp-closed', doc: sharpClosed, vol: 6624, faces: 16, cylinders: 0, digest: 'd07e12b00ba997337e0aa5aecfd9f94b93811be45e305936434b7ba089dbf317' },
    { label: 'round-closed', doc: roundClosed, vol: 6624 - 16 * (4 - Math.PI), faces: 17, cylinders: 1, digest: '7740b026b578f4fe72bea6fe70a50c3ffa773d2de51207157a450206e96503b8' },
    { label: 'legacy-top', doc: legacyTop, vol: 5952 - 18 * (4 - Math.PI), faces: 16, cylinders: 1, digest: 'e5a93c58d59efd76e7f20fbb6f72895e89eb39747e931019ef09a69beda067bf' },
    { label: 'sharp-top', doc: sharpTop, vol: 5952, faces: 15, cylinders: 0, digest: '0f8f85fac2687cfaf342a8b93b8ed9ee5f75c2877a62b942dffbd31e4166feaa' },
    { label: 'round-top', doc: roundTop, vol: 5952 - 18 * (4 - Math.PI), faces: 16, cylinders: 1, digest: 'f3aa09c90f945751ceb214c730e96ee88792b735a050359386055c65c8c29867' },
  ] as const;

  for (const item of expectations) {
    assert.equal(StudioDocEnvelopeSchema.safeParse(item.doc).success, true, item.label);
    const bytes = encodeStudioFile(item.doc);
    const syncSave = validateSafeSaveSync(item.doc);
    assert.equal(syncSave.ok, true, item.label);
    const asyncSave = await validateSafeSave(item.doc);
    assert.equal(asyncSave.ok, true, item.label);

    const readDoc = readStudioDoc(JSON.stringify(item.doc));
    assert.ok('doc' in readDoc, item.label);
    assert.deepEqual(readDoc.notes, [], item.label);
    assert.deepEqual(readDoc.doc, item.doc, item.label);

    const readFileResult = await readStudioFile(bytes);
    assert.ok('doc' in readFileResult, item.label);
    assert.deepEqual(readFileResult.notes, [], item.label);
    assert.deepEqual(readFileResult.doc, item.doc, item.label);

    const key = snapshotKeyOf(item.doc);
    const snapBytes = encodeStudioSnapshot(item.doc, key);
    const readSnap = await readStudioSnapshot(snapBytes, key);
    assert.ok('doc' in readSnap, item.label);
    assert.deepEqual(readSnap.doc, item.doc, item.label);

    const workingCopy = await readStudioWorkingCopy(bytes);
    assert.ok('doc' in workingCopy, item.label);
    assert.deepEqual(workingCopy.doc, item.doc, item.label);

    const brep = inspectBrep(readFileResult.doc);
    near(brep.volume, item.vol);
    assert.equal(brep.faces, item.faces, item.label);
    assert.equal(brep.cylinders, item.cylinders, item.label);
    assert.equal(brep.digest, item.digest, item.label);
  }

  // Schema 4 route-bundled document also preserves shell-corner v1 without bumping schema beyond 4.
  const routedSharp = makeRouteBundled(sharpClosed);
  assert.equal(routedSharp.schema, 4);
  const routedRead = await readStudioFile(encodeStudioFile(routedSharp));
  assert.ok('doc' in routedRead);
  assert.equal(routedRead.doc.schema, 4);
  assert.deepEqual(routedRead.notes, []);
  assert.deepEqual(routedRead.doc, routedSharp);

  // BCADPACK container with cached display bodies preserves shell-corner v1 cleanly.
  const cachedEval = evaluateDoc(sharpClosed, 2);
  assert.ok(cachedEval.ok);
  const packedBytes = encodeStudioFile(sharpClosed, { cachedBodies: cachedEval.bodies });
  assert.equal(isContainer(packedBytes), true);
  const unpacked = await readStudioFile(packedBytes);
  assert.ok('doc' in unpacked);
  assert.deepEqual(unpacked.notes, []);
  assert.deepEqual(unpacked.doc, sharpClosed);
});

test('History and Chat tools transition cleanly between Default, Sharp, and Round without leaving unguarded shell+join', async () => {
  const evalStock = evaluateDoc(lStock, 1);
  assert.ok(evalStock.ok);
  const ctx = { doc: lStock, bodies: evalStock.bodies, selection: { bodies: [0], faces: [], edges: [] } };
  const legacyDoc = shellCommand.build!(ctx, shellCommand.defaults!(ctx));
  assert.equal(legacyDoc.nodes[2].kind, 'shell');

  const joinField = editFields(legacyDoc.nodes, 2).find(f => f.key === 'join');
  assert.ok(joinField?.kind === 'choice');

  const sharpNodes = joinField.set(legacyDoc.nodes, 'sharp');
  assert.equal(sharpNodes[2].kind, SHELL_CORNER_KIND);
  assert.equal((sharpNodes[2] as { version?: number }).version, 1);
  assert.equal((sharpNodes[2] as { join?: string }).join, 'sharp');

  const roundField = editFields(sharpNodes, 2).find(f => f.key === 'join');
  assert.ok(roundField?.kind === 'choice');
  assert.equal(roundField.get(sharpNodes), 'sharp');

  const roundNodes = roundField.set(sharpNodes, 'arc');
  assert.equal(roundNodes[2].kind, SHELL_CORNER_KIND);
  assert.equal((roundNodes[2] as { version?: number }).version, 1);
  assert.equal((roundNodes[2] as { join?: string }).join, 'arc');

  const defaultField = editFields(roundNodes, 2).find(f => f.key === 'join');
  assert.ok(defaultField?.kind === 'choice');
  const backToDefault = defaultField.set(roundNodes, 'default');
  assert.equal(backToDefault[2].kind, 'shell');
  assert.equal(Object.hasOwn(backToDefault[2], 'join'), false);
  assert.equal(Object.hasOwn(backToDefault[2], 'version'), false);

  // Agent add_features upgrades shell+join cleanly AND admits explicit shell-corner v1.
  const chatEvaluate = async (next: StudioDoc) => evaluateDoc(next, 2);
  const state = { doc: lStock, bodies: evalStock.bodies };
  const fromLegacyInput = await dispatchTool(state, 'features', {
    action: 'add',
    features: [{ kind: 'shell', parent: { node: 1, side: 'solid' }, thickness: 2, open: [], join: 'sharp' }],
  }, chatEvaluate);
  assert.ok(!fromLegacyInput.isError, fromLegacyInput.content);
  assert.equal(fromLegacyInput.state.doc.nodes[2].kind, SHELL_CORNER_KIND);
  assert.equal((fromLegacyInput.state.doc.nodes[2] as { version?: number }).version, 1);
  near(fromLegacyInput.state.bodies[0].volume!, 6624);

  const fromExplicitInput = await dispatchTool(state, 'features', {
    action: 'add',
    features: [{ kind: 'shell-corner', version: 1, parent: { node: 1, side: 'solid' }, thickness: 2, open: [], join: 'arc' }],
  }, chatEvaluate);
  assert.ok(!fromExplicitInput.isError, fromExplicitInput.content);
  assert.equal(fromExplicitInput.state.doc.nodes[2].kind, SHELL_CORNER_KIND);
  assert.equal((fromExplicitInput.state.doc.nodes[2] as { join?: string }).join, 'arc');
  near(fromExplicitInput.state.bodies[0].volume!, 6624 - 16 * (4 - Math.PI));

  // Agent run_command also writes canonical shell-corner v1.
  const cmdOutcome = await dispatchTool(state, 'features', {
    action: 'command',
    command: 'shell',
    bodies: ['b1'],
    values: { t: 2, join: 'sharp' },
    expectedRevision: revisionOf(lStock),
  }, chatEvaluate);
  assert.ok(!cmdOutcome.isError, cmdOutcome.content);
  assert.equal(cmdOutcome.state.doc.nodes[2].kind, SHELL_CORNER_KIND);
  assert.equal((cmdOutcome.state.doc.nodes[2] as { version?: number }).version, 1);
});

test('legacy pre-guard D2107 shell+join files upgrade safely on read, while unguarded save and unsupported versions are refused', async () => {
  for (const join of ['sharp', 'arc'] as const) {
    const legacyUnguarded: StudioDoc = {
      ...lStock,
      nextId: 3,
      nodes: [
        ...lStock.nodes,
        { id: 'n2', kind: 'shell', parent: { node: 1, side: 'solid' }, thickness: 2, open: [], join },
      ],
      outputs: { b2: { node: 2, side: 'solid' } },
    };

    // Reading legacy unguarded D2107 file upgrades in-memory with a note so exact shape identity is preserved.
    const opened = readStudioDoc(JSON.stringify(legacyUnguarded));
    assert.ok('doc' in opened);
    assert.equal(opened.notes.length, 1);
    assert.match(opened.notes[0], /shell-corner \(version 1\)/);
    assert.equal(opened.doc.nodes[2].kind, SHELL_CORNER_KIND);
    assert.equal((opened.doc.nodes[2] as { version?: number }).version, 1);
    assert.equal((opened.doc.nodes[2] as { join?: string }).join, join);
    const brep = inspectBrep(opened.doc);
    near(brep.volume, join === 'sharp' ? 6624 : 6624 - 16 * (4 - Math.PI));

    // Re-saving the upgraded document succeeds cleanly and produces zero notes on subsequent reopen.
    const savedBytes = encodeStudioFile(opened.doc);
    const reopened = await readStudioFile(savedBytes);
    assert.ok('doc' in reopened);
    assert.deepEqual(reopened.notes, []);
    assert.deepEqual(reopened.doc, opened.doc);

    // Direct save/snapshot of an unguarded shell+join node (including nested or via toJSON) is refused.
    assert.throws(() => encodeStudioFile(legacyUnguarded), /must be saved as shell-corner \(version 1\)/);
    assert.equal(validateSafeSaveSync(legacyUnguarded).ok, false);
    assert.throws(() => encodeStudioSnapshot(legacyUnguarded, snapshotKeyOf(legacyUnguarded)), /must be saved as shell-corner \(version 1\)/);

    const nestedUnguarded: StudioDoc = {
      format: 'barocss-cad-model',
      schema: 3,
      units: 'mm',
      parameters: {},
      nextId: 0,
      nodes: [],
      outputs: {},
      instances: [{ id: 'p1', name: 'p1', doc: legacyUnguarded, position: [0, 0, 0], rotation: [0, 0, 0] }],
    };
    assert.throws(() => encodeStudioFile(nestedUnguarded), /must be saved as shell-corner \(version 1\)/);

    const spoofed = {
      ...opened.doc,
      toJSON: () => legacyUnguarded,
    } as unknown as StudioDoc;
    assert.throws(() => encodeStudioFile(spoofed), /must be saved as shell-corner \(version 1\)/);
  }

  // Version, capability, and Zod refusals.
  const validNode = {
    kind: SHELL_CORNER_KIND,
    version: SHELL_CORNER_VERSION,
    parent: { node: 1, side: 'solid' as const },
    thickness: 2,
    open: [] as string[],
    join: 'sharp' as const,
  };
  assert.equal(ShellCornerNodeSchema.safeParse(validNode).success, true);
  assert.equal(CoreModelNodeSchema.safeParse(validNode).success, true);
  assert.equal(ShellCornerNodeSchema.safeParse({ ...validNode, version: 2 }).success, false);
  assert.equal(ShellCornerNodeSchema.safeParse({ ...validNode, join: undefined }).success, false);

  const badDoc = (overrideNode: Record<string, unknown>) =>
    readStudioDoc(JSON.stringify({
      ...lStock,
      nextId: 3,
      nodes: [...lStock.nodes, overrideNode],
      outputs: { b2: { node: 2, side: 'solid' } },
    }));

  const newerVersion = badDoc({ ...validNode, version: 2 });
  assert.ok('error' in newerVersion && /version 2.*requires a newer cad-studio/i.test(newerVersion.error));

  const missingVersion = badDoc({ kind: SHELL_CORNER_KIND, parent: validNode.parent, thickness: 2, open: [], join: 'sharp' });
  assert.ok('error' in missingVersion && /requires version 1/i.test(missingVersion.error));

  const badVersion = badDoc({ ...validNode, version: 0 });
  assert.ok('error' in badVersion && /version must be integer 1/i.test(badVersion.error));

  const missingJoin = badDoc({ kind: SHELL_CORNER_KIND, version: 1, parent: validNode.parent, thickness: 2, open: [] });
  assert.ok('error' in missingJoin && /Sharp or Round/i.test(missingJoin.error));

  const unknownField = badDoc({ ...validNode, unknownCapability: true });
  assert.ok('error' in unknownField && /unknown field unknownCapability/i.test(unknownField.error));

  const versionOnLegacyShell = badDoc({ kind: 'shell', version: 1, parent: validNode.parent, thickness: 2, open: [] });
  assert.ok('error' in versionOnLegacyShell && /legacy shell node must not carry version/i.test(versionOnLegacyShell.error));
});

test('canonicalizeShellCornerNode leaves non-shell nodes untouched while canonicalizing shell nodes', () => {
  const nonShellNodes: Record<string, unknown>[] = [
    { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 10] },
    { kind: 'sketch', plane: 'xy', curves: [] },
    { kind: 'extrude', sketch: 0, height: 15 },
    { kind: 'box', size: [10, 10, 10] },
    { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: ['n1.top+n1.side0'], radius: 1 },
    { kind: 'align', version: 1, parent: { node: 1, side: 'solid' }, gap: 0 },
    { kind: 'shell-walls', parent: { node: 1, side: 'solid' }, opening: null, walls: { 'n1.side0': 2 } },
  ];
  for (const node of nonShellNodes) {
    const snapshot = structuredClone(node);
    for (const join of [undefined, 'default', 'sharp', 'arc'] as const) {
      const result = canonicalizeShellCornerNode(node, join);
      assert.equal(result, node, `expected exact reference preservation for ${String(node.kind)} (join=${String(join)})`);
      assert.deepEqual(result, snapshot, `expected no field mutation for ${String(node.kind)} (join=${String(join)})`);
    }
  }

  const baseShell = { kind: 'shell', parent: { node: 1, side: 'solid' }, thickness: 2, open: [] as string[] };
  const sharp = canonicalizeShellCornerNode({ ...baseShell, join: 'sharp' });
  assert.deepEqual(sharp, { ...baseShell, kind: SHELL_CORNER_KIND, version: SHELL_CORNER_VERSION, join: 'sharp' });
  const backToDefault = canonicalizeShellCornerNode(sharp, 'default');
  assert.deepEqual(backToDefault, baseShell);
  assert.equal(Object.hasOwn(backToDefault, 'join'), false);
  assert.equal(Object.hasOwn(backToDefault, 'version'), false);
});

test('add_features and edit_feature preserve non-shell features while canonicalizing explicit corner shells', async () => {
  const evalStock = evaluateDoc(lStock, 1);
  assert.ok(evalStock.ok);
  const chatEvaluate = async (next: StudioDoc) => evaluateDoc(next, 2);
  const state = { doc: lStock, bodies: evalStock.bodies };

  // add_features with non-shell features (sketch, extrude, fillet) alongside an explicit corner shell.
  const topEdge = evalStock.bodies[0].mesh.edges[0]!.names[0]!;
  const added = await dispatchTool(state, 'features', {
    action: 'add',
    features: [
      { kind: 'sketch', profile: 'rectangle', min: [60, 0], max: [80, 20] },
      { kind: 'extrude', sketch: 2, height: 10 },
      { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: [topEdge], radius: 1 },
      { kind: 'sketch', profile: 'polygon', points: lPoints.map(([x, y]) => [x + 100, y] as [number, number]) },
      { kind: 'extrude', sketch: 5, height: 20 },
      { kind: 'shell', parent: { node: 6, side: 'solid' }, thickness: 2, open: [], join: 'sharp' },
    ],
  }, chatEvaluate);
  assert.ok(!added.isError, added.content);
  assert.equal(added.state.doc.nodes[2].kind, 'sketch');
  assert.equal(added.state.doc.nodes[3].kind, 'extrude');
  assert.equal(added.state.doc.nodes[4].kind, 'fillet');
  assert.equal(added.state.doc.nodes[5].kind, 'sketch');
  assert.equal(added.state.doc.nodes[6].kind, 'extrude');
  assert.equal(added.state.doc.nodes[7].kind, SHELL_CORNER_KIND);
  assert.equal((added.state.doc.nodes[7] as { version?: number }).version, SHELL_CORNER_VERSION);
  assert.equal((added.state.doc.nodes[7] as { join?: string }).join, 'sharp');

  // edit_feature replacement feature path preserves non-shell features (sketch, extrude, fillet) and keeps IDs.
  const editedSketch = await dispatchTool(added.state, 'features', {
    action: 'edit',
    index: 2,
    feature: { kind: 'sketch', profile: 'rectangle', min: [60, 0], max: [85, 20] },
  }, chatEvaluate);
  assert.ok(!editedSketch.isError, editedSketch.content);
  assert.equal(editedSketch.state.doc.nodes[2].kind, 'sketch');
  assert.equal(editedSketch.state.doc.nodes[2].id, added.state.doc.nodes[2].id);

  const editedExtrude = await dispatchTool(editedSketch.state, 'features', {
    action: 'edit',
    index: 3,
    feature: { kind: 'extrude', sketch: 2, height: 12 },
  }, chatEvaluate);
  assert.ok(!editedExtrude.isError, editedExtrude.content);
  assert.equal(editedExtrude.state.doc.nodes[3].kind, 'extrude');
  assert.equal(editedExtrude.state.doc.nodes[3].id, added.state.doc.nodes[3].id);
  assert.equal((editedExtrude.state.doc.nodes[3] as { height?: number }).height, 12);

  const editedFillet = await dispatchTool(editedExtrude.state, 'features', {
    action: 'edit',
    index: 4,
    feature: { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: [topEdge], radius: 1.5 },
  }, chatEvaluate);
  assert.ok(!editedFillet.isError, editedFillet.content);
  assert.equal(editedFillet.state.doc.nodes[4].kind, 'fillet');
  assert.equal(editedFillet.state.doc.nodes[4].id, added.state.doc.nodes[4].id);
  assert.equal((editedFillet.state.doc.nodes[4] as { radius?: number }).radius, 1.5);

  // edit_feature replacement on a shell feature canonicalizes explicit shell+join -> shell-corner v1 and back to legacy shell.
  const editedCorner = await dispatchTool(editedFillet.state, 'features', {
    action: 'edit',
    index: 7,
    feature: { kind: 'shell', parent: { node: 6, side: 'solid' }, thickness: 2, open: [], join: 'arc' },
  }, chatEvaluate);
  assert.ok(!editedCorner.isError, editedCorner.content);
  assert.equal(editedCorner.state.doc.nodes[7].kind, SHELL_CORNER_KIND);
  assert.equal((editedCorner.state.doc.nodes[7] as { version?: number }).version, SHELL_CORNER_VERSION);
  assert.equal((editedCorner.state.doc.nodes[7] as { join?: string }).join, 'arc');
  assert.equal(editedCorner.state.doc.nodes[7].id, added.state.doc.nodes[7].id);

  const editedDefaultShell = await dispatchTool(editedCorner.state, 'features', {
    action: 'edit',
    index: 7,
    feature: { kind: 'shell', parent: { node: 6, side: 'solid' }, thickness: 2, open: [] },
  }, chatEvaluate);
  assert.ok(!editedDefaultShell.isError, editedDefaultShell.content);
  assert.equal(editedDefaultShell.state.doc.nodes[7].kind, 'shell');
  assert.equal(Object.hasOwn(editedDefaultShell.state.doc.nodes[7], 'join'), false);
  assert.equal(Object.hasOwn(editedDefaultShell.state.doc.nodes[7], 'version'), false);
  assert.equal(editedDefaultShell.state.doc.nodes[7].id, added.state.doc.nodes[7].id);
});
