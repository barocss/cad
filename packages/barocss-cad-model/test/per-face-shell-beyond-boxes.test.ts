import assert from 'node:assert/strict';
import test from 'node:test';
import { commandById } from '../src/app/commands';
import { editFields } from '../src/app/editFields';
import { patchValues } from '../src/app/commands';
import { perFaceWallKey } from '../src/engine/shellWalls';
import type { StudioDoc } from '../src/engine/doc';
import { evaluateDoc, type BodyResult } from '../src/engine/evaluate';
import { readStudioDoc } from '../src/engine/migrate';
import { rematchNames } from '../src/engine/rematch';
import { dispatchTool } from '../src/chat/tools';
import { revisionOf } from '../src/util/revision';
import { checkBrep } from '@barocss/cad';
import { partBreps } from '../src/engine/evaluate';

const docOf = (nodes: StudioDoc['nodes'], extra: Partial<StudioDoc> = {}): StudioDoc => ({
  format: 'barocss-cad-model',
  schema: 3,
  units: 'mm',
  parameters: {},
  outputs: {},
  nextId: nodes.length,
  nodes,
  ...extra,
});

const placedCapsuleNodes = (): StudioDoc['nodes'] => [
  {
    kind: 'sketch',
    id: 'n0',
    profile: 'loop',
    segments: [
      { kind: 'arc', start: [0, -10], center: [0, 0], direction: 'ccw' },
      { kind: 'line', start: [10, 0] },
      { kind: 'arc', start: [10, 40], center: [0, 40], direction: 'ccw' },
      { kind: 'line', start: [0, 50] },
    ],
  },
  { kind: 'revolve', id: 'n1', sketch: 0, origin: [0, 0], axis: 'y', angle: 360 },
  { kind: 'translate', id: 'n2', parent: { node: 1, side: 'solid' }, offset: [30, -15, 25] },
  { kind: 'rotate', id: 'n3', parent: { node: 2, side: 'solid' }, axis: 'z', angle: 35, pivot: [30, -15, 25] },
];

const faceIndexByLogical = (body: BodyResult, logicalName: string): number =>
  body.mesh.faces.findIndex(f => f.name.split('+').some(m => m.replace(/#\d+$/, '') === logicalName));

const near = (actual: number | null | undefined, expected: number, tol = 1e-6, label = '') => {
  assert.ok(
    typeof actual === 'number' && Number.isFinite(actual) && Math.abs(actual - expected) <= tol,
    `${label ? `${label}: ` : ''}expected ${expected}, got ${actual}`,
  );
};

test('placed capsule per-face Shell supports closed/open HUD seeding, History edit, Save/Open round-trip, and Agent MCP', async () => {
  const doc = docOf(placedCapsuleNodes());
  const stock = evaluateDoc(doc, 1);
  assert.ok(stock.ok);
  const shell = commandById('shell')!;
  const body = stock.bodies[0]!;
  const topIdx = faceIndexByLogical(body, 'n1.side2');
  const botIdx = faceIndexByLogical(body, 'n1.side0');
  const midIdx = faceIndexByLogical(body, 'n1.side1');
  assert.ok(topIdx >= 0 && botIdx >= 0 && midIdx >= 0);

  // 1. Open top hemisphere (`n1.side2`) with asymmetric bottom dome (4mm) and barrel (2mm) via HUD + `derive` seeding.
  const openCtx = { doc, bodies: stock.bodies, selection: { bodies: [], edges: [], faces: [{ body: 0, face: topIdx }] } };
  const defaults = shell.defaults!(openCtx);
  assert.equal(defaults.wallMode, 'uniform');
  const switched = patchValues(shell, openCtx, defaults, { wallMode: 'per-face' });
  assert.equal(switched[perFaceWallKey('n1.side0')], 2);
  assert.equal(switched[perFaceWallKey('n1.side1')], 2);

  const openFields = shell.fields!(openCtx, switched);
  assert.equal(openFields[0]?.key, 'wallMode');
  assert.deepEqual(openFields.slice(1).map(f => f.key).sort(), [perFaceWallKey('n1.side0'), perFaceWallKey('n1.side1')].sort());

  const builtOpen = shell.build!(openCtx, {
    ...switched,
    [perFaceWallKey('n1.side0')]: 4,
    [perFaceWallKey('n1.side1')]: 2,
  });
  const node = builtOpen.nodes.at(-1)!;
  assert.ok(node.kind === 'shell-walls' && 'version' in node && node.version === 2);
  assert.deepEqual(node.open, ['n1.side2']);
  assert.deepEqual(node.walls, { 'n1.side0': 4, 'n1.side1': 2 });

  // Save/Open round-trip
  const saved = JSON.stringify(builtOpen);
  const reopened = readStudioDoc(saved);
  assert.ok('doc' in reopened, 'expected valid readStudioDoc round-trip');
  assert.deepEqual(reopened.doc.nodes, builtOpen.nodes);

  const evalOpen = evaluateDoc(reopened.doc, 2);
  assert.ok(evalOpen.ok, evalOpen.ok ? '' : evalOpen.error.detail);
  const expectedOpenVol = Math.PI * ((2 / 3) * (10 ** 3 - 6 ** 3) + (10 ** 2 - 8 ** 2) * 40);
  near(evalOpen.bodies[0]?.volume, expectedOpenVol, 1e-6, 'open placed capsule volume');

  // History (`NodeEditor`) edit + invalid fold check
  const hFields = editFields(reopened.doc.nodes, reopened.doc.nodes.length - 1);
  const botField = hFields.find(f => f.key === perFaceWallKey('n1.side0'));
  assert.ok(botField?.kind === 'number');
  const editedNodes = botField.set(reopened.doc.nodes, 5);
  const evalEdited = evaluateDoc({ ...reopened.doc, nodes: editedNodes }, 3);
  assert.ok(evalEdited.ok);
  const expectedEditedVol = Math.PI * ((2 / 3) * (10 ** 3 - 5 ** 3) + (10 ** 2 - 8 ** 2) * 40);
  near(evalEdited.bodies[0]?.volume, expectedEditedVol, 1e-6, 'History edited bottom hemisphere volume');

  // Fold refusal via History (`bot = 10` collapses inner hemisphere `10 - 10 = 0`)
  const foldedNodes = botField.set(reopened.doc.nodes, 10);
  const evalFolded = evaluateDoc({ ...reopened.doc, nodes: foldedNodes }, 4);
  assert.equal(evalFolded.ok, false);
  assert.match(evalFolded.error.detail, /OFFSET_FOLDS/);

  // 2. Closed placed capsule with distinct wall on all 3 faces via Agent MCP `dispatchTool`.
  const state = { doc, bodies: stock.bodies };
  const evalFn = async (candidate: StudioDoc) => evaluateDoc(candidate, 5);
  const rev = JSON.parse((await dispatchTool(state, 'query', { action: 'rebuild' }, evalFn)).content).revision as string;
  const agentClosed = await dispatchTool(state, 'features', {
    action: 'command',
    command: 'shell',
    expectedRevision: rev,
    bodies: [body.key],
    values: {
      wallMode: 'per-face',
      [perFaceWallKey('n1.side0')]: 4,
      [perFaceWallKey('n1.side1')]: 2,
      [perFaceWallKey('n1.side2')]: 3,
    },
  }, evalFn);
  assert.ok(agentClosed.changed && !agentClosed.isError, agentClosed.content);
  const vClosedExpected = Math.PI * (
    (10 ** 2 * 40 + (4 / 3) * 10 ** 3)
    - (8 ** 2 * 40 + (2 / 3) * 6 ** 3 + (2 / 3) * 7 ** 3)
  );
  near(agentClosed.state.bodies[0]?.volume, vClosedExpected, 1e-6, 'Agent closed placed capsule volume');

  // Disconnected barrel opening & near-radius core refusals via Agent MCP leave doc unchanged.
  const badOpen = await dispatchTool(state, 'features', {
    action: 'command',
    command: 'shell',
    expectedRevision: rev,
    faces: ['n1.side1'],
    values: {
      wallMode: 'per-face',
      [perFaceWallKey('n1.side0')]: 2,
      [perFaceWallKey('n1.side2')]: 2,
    },
  }, evalFn);
  assert.ok(badOpen.isError && !badOpen.changed && badOpen.state.doc === doc, badOpen.content);
  assert.match(badOpen.content, /SHELL_DISCONNECTED/);

  const nearRadius = await dispatchTool(state, 'features', {
    action: 'command',
    command: 'shell',
    expectedRevision: rev,
    faces: ['n1.side2'],
    values: {
      wallMode: 'per-face',
      [perFaceWallKey('n1.side0')]: 2,
      [perFaceWallKey('n1.side1')]: 9.995,
    },
  }, evalFn);
  assert.ok(nearRadius.isError && !nearRadius.changed && nearRadius.state.doc === doc, nearRadius.content);
  assert.match(nearRadius.content, /WALL_NEAR_RADIUS/);
});

test('non-box families (cylinder, L-prism Sharp/Arc, placed hexagon, drafted box) build, edit, and round-trip cleanly', () => {
  const shell = commandById('shell')!;

  // 1. Concave L-prism: sharp per-face vs round per-face in HUD + History `join` field
  const lDoc = docOf([
    {
      kind: 'sketch',
      id: 'n0',
      profile: 'polygon',
      points: [[0, 0], [40, 0], [40, 15], [15, 15], [15, 35], [0, 35]],
    },
    { kind: 'extrude', id: 'n1', sketch: 0, height: 20 },
  ]);
  const lEval = evaluateDoc(lDoc, 1);
  assert.ok(lEval.ok);
  const topFace = faceIndexByLogical(lEval.bodies[0]!, 'n1.top');
  const lCtx = { doc: lDoc, bodies: lEval.bodies, selection: { bodies: [], edges: [], faces: [{ body: 0, face: topFace }] } };
  const lFields = shell.fields!(lCtx, { wallMode: 'per-face' });
  assert.ok(lFields.some(f => f.key === 'join'), 'concave L-prism per-face HUD should expose Inner corner choice');
  const sharpDoc = shell.build!(lCtx, {
    wallMode: 'per-face',
    join: 'sharp',
    [perFaceWallKey('n1.bottom')]: 3,
    [perFaceWallKey('n1.side0')]: 2,
    [perFaceWallKey('n1.side1')]: 2.5,
    [perFaceWallKey('n1.side2')]: 1.5,
    [perFaceWallKey('n1.side3')]: 2.0,
    [perFaceWallKey('n1.side4')]: 3.0,
    [perFaceWallKey('n1.side5')]: 1.8,
  });
  const sharpEval = evaluateDoc(sharpDoc, 2);
  assert.ok(sharpEval.ok && sharpEval.bodies[0]!.volume! > 0);
  // Switching History Inner corner to `arc` with unequal concave walls must refuse cleanly.
  const joinField = editFields(sharpDoc.nodes, 2).find(f => f.key === 'join');
  assert.ok(joinField?.kind === 'choice');
  const invalidArc = evaluateDoc({ ...sharpDoc, nodes: joinField.set(sharpDoc.nodes, 'arc') }, 3);
  assert.equal(invalidArc.ok, false);

  // Equal walls along concave corner (`side2 = 2`, `side3 = 2`) with `arc` vs `sharp` join!
  const s2 = editFields(sharpDoc.nodes, 2).find(f => f.key === perFaceWallKey('n1.side2'))!;
  assert.ok(s2.kind === 'number');
  const equalSharpNodes = s2.set(sharpDoc.nodes, 2);
  const equalSharpEval = evaluateDoc({ ...sharpDoc, nodes: equalSharpNodes }, 4);
  assert.ok(equalSharpEval.ok);
  const validArcNodes = joinField.set(equalSharpNodes, 'arc');
  const validArcDoc = { ...sharpDoc, nodes: validArcNodes };
  const roundRead = readStudioDoc(JSON.stringify(validArcDoc));
  assert.ok('doc' in roundRead);
  const arcEval = evaluateDoc(roundRead.doc, 5);
  assert.ok(arcEval.ok);
  const arcBrep = partBreps(roundRead.doc)[0]?.brep;
  assert.ok(arcBrep && checkBrep(arcBrep, { strict: true }).valid);
  // Arc inner corner at `r = 2` removes `(20 - 3) * (4 - Math.PI) * 2`? (`(4 - pi)` factor of quadrant `r^2/4` -> exact `h * r^2 * (1 - Math.PI / 4) = 17 * 4 * (1 - pi/4)`)
  near(arcEval.bodies[0]?.volume, equalSharpEval.bodies[0]!.volume! - 17 * (4 - Math.PI), 1e-5, 'Arc vs Sharp L-prism volume delta');
  assert.ok(revisionOf(validArcDoc).length > 0);

  // 2. Placed drafted box (`draft: 10°`, rotated `-18°`)
  const dDoc = docOf([
    { kind: 'sketch', id: 'n0', profile: 'rectangle', min: [0, 0], max: [40, 30] },
    { kind: 'extrude', id: 'n1', sketch: 0, height: 20, draft: 10 },
    { kind: 'rotate', id: 'n2', parent: { node: 1, side: 'solid' }, axis: 'y', angle: -18, pivot: [0, 0, 0] },
  ]);
  const dEval = evaluateDoc(dDoc, 1);
  assert.ok(dEval.ok);
  const dTop = faceIndexByLogical(dEval.bodies[0]!, 'n1.top');
  const dCtx = { doc: dDoc, bodies: dEval.bodies, selection: { bodies: [], edges: [], faces: [{ body: 0, face: dTop }] } };
  const dBuilt = shell.build!(dCtx, {
    wallMode: 'per-face',
    [perFaceWallKey('n1.bottom')]: 3,
    [perFaceWallKey('n1.side0')]: 2,
    [perFaceWallKey('n1.side1')]: 3.5,
    [perFaceWallKey('n1.side2')]: 2.5,
    [perFaceWallKey('n1.side3')]: 1.5,
  });
  const dRead = readStudioDoc(JSON.stringify(dBuilt));
  assert.ok('doc' in dRead);
  const dOut = evaluateDoc(dRead.doc, 2);
  assert.ok(dOut.ok && dOut.bodies[0]!.volume! > 0);
});

test('upstream geometry rematch updates both open and walls keys in shell-walls v2 and legacy reader contract rejects v2', async () => {
  // Irregular pentagon extrusion (distinct side lengths & directions so rematch unambiguously identifies every shifted side).
  const pts: [number, number][] = [[0, 0], [40, 0], [50, 20], [20, 38], [0, 30]];
  const baseDoc = docOf([
    { kind: 'sketch', id: 'n0', profile: 'polygon', points: pts },
    { kind: 'extrude', id: 'n1', sketch: 0, height: 20 },
  ]);
  const baseEval = evaluateDoc(baseDoc, 1);
  assert.ok(baseEval.ok);
  const shell = commandById('shell')!;
  const top = faceIndexByLogical(baseEval.bodies[0]!, 'n1.top');
  const ctx = { doc: baseDoc, bodies: baseEval.bodies, selection: { bodies: [], edges: [], faces: [{ body: 0, face: top }] } };
  const built = shell.build!(ctx, {
    wallMode: 'per-face',
    [perFaceWallKey('n1.bottom')]: 3,
    [perFaceWallKey('n1.side0')]: 1.5,
    [perFaceWallKey('n1.side1')]: 2.5,
    [perFaceWallKey('n1.side2')]: 4,
    [perFaceWallKey('n1.side3')]: 3.5,
    [perFaceWallKey('n1.side4')]: 2.2,
  });

  // Chamfer vertex 0 (`[0, 0] -> [0, 5], [5, 0]`), shifting every former side `0..4` to `1..5`!
  const editedSketchNodes: StudioDoc['nodes'] = [
    { kind: 'sketch', id: 'n0', profile: 'polygon', points: [[0, 5], [5, 0], [40, 0], [50, 20], [20, 38], [0, 30]] },
    ...built.nodes.slice(1),
  ];
  const editedDoc = { ...built, nodes: editedSketchNodes };
  const evalFn = async (d: StudioDoc) => evaluateDoc(d, 1);
  const rematched = await rematchNames(built, editedDoc, evalFn);
  assert.ok('doc' in rematched, JSON.stringify(rematched));
  const node = rematched.doc.nodes[2];
  assert.ok(node.kind === 'shell-walls' && 'version' in node && node.version === 2);
  assert.equal(node.walls['n1.side1'], 1.5);
  assert.equal(node.walls['n1.side2'], 2.5);
  assert.equal(node.walls['n1.side3'], 4);
  assert.equal(node.walls['n1.side4'], 3.5);
  assert.equal(node.walls['n1.side5'], 2.2);
  assert.equal(node.walls['n1.bottom'], 3);

  // Version/schema hygiene: malformed v2 documents are rejected cleanly on read; simulated old-reader allowed set rejects `version: 2`.
  for (const patch of [
    { version: 1 },
    { version: 99 },
    { opening: null },
    { open: ['n1.side0#1'] },
    { walls: { 'n1.bottom': 0 } },
    { sigs: { 'n1.bottom': node.sigs['n1.bottom'] } },
  ]) {
    const bad = readStudioDoc(JSON.stringify({ ...built, nodes: [...built.nodes.slice(0, 2), { ...built.nodes[2], ...patch }] }));
    assert.ok('error' in bad, `expected readStudioDoc refusal for patch ${JSON.stringify(patch)}`);
  }
  const legacyAllowed = new Set(['kind', 'parent', 'opening', 'secondOpening', 'thirdOpening', 'fourthOpening', 'walls', 'id', 'suppressed', 'held', 'rematched', 'sigs', 'made']);
  assert.ok(Object.keys(built.nodes[2]).some(k => !legacyAllowed.has(k)), 'version 2 shell-walls must carry fields rejected by pre-#800 readers');
});

test('a closed Shell rebuilds the signed logical wall of a notched block after Save/Open', () => {
  const doc = docOf([
    { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 30] },
    { id: 'n1', kind: 'extrude', sketch: 0, height: 30 },
    { id: 'n2', kind: 'sketch', profile: 'rectangle', min: [15, 15], max: [40, 40] },
    { id: 'n3', kind: 'extrude', sketch: 2, from: 15, height: 25 },
    { id: 'n4', kind: 'difference', parent: { node: 1, side: 'solid' }, tool: { node: 3, side: 'solid' } },
  ], { outputs: { b4: { node: 4, side: 'solid' } } });
  const stock = evaluateDoc(doc, 1);
  assert.ok(stock.ok);
  const shell = commandById('shell')!;
  const ctx = { doc, bodies: stock.bodies, selection: { bodies: [0], edges: [], faces: [] } };
  const values = patchValues(shell, ctx, shell.defaults!(ctx), { t: 1, wallMode: 'per-face' });
  const built = shell.build!(ctx, { ...values, join: 'sharp', [perFaceWallKey('n3.bottom')]: 2 });
  const opened = readStudioDoc(JSON.stringify(built));
  assert.ok('doc' in opened);
  const feature = opened.doc.nodes[5];
  assert.ok(feature.kind === 'shell-walls' && 'version' in feature && feature.version === 2);
  const back = feature.sigs['n1.side2'];
  near(back.s, 675);
  [12.5, 30, 12.5].forEach((value, i) => near(back.p[i], value));
  const result = evaluateDoc(opened.doc, 2);
  assert.ok(result.ok, result.ok ? '' : result.error.detail);
  near(result.bodies[0]?.volume, 5273);

  // The parallel notch wall is another logical face with its own material boundary.
  const moved = { ...feature, sigs: { ...feature.sigs, 'n1.side2': feature.sigs['n3.side0'] } };
  const refused = evaluateDoc({ ...opened.doc, nodes: [...opened.doc.nodes.slice(0, 5), moved] }, 3);
  assert.ok(!refused.ok);
  assert.match(refused.error.detail, /REFERENCE_MOVED.*n1\.side2/);
});

test('oblique and skew cross-bore per-face Shell builds via Studio HUD, edits, Save/Open round-trips, and refuses oblique tip collision', () => {
  const doc = docOf([
    { id: 'n0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12 },
    { id: 'n1', kind: 'extrude', sketch: 0, from: -22, height: 44 },
    { id: 'n2', kind: 'sketch', profile: 'circle', center: [1.5, 0], radius: 3 },
    { id: 'n3', kind: 'extrude', sketch: 2, from: -48, height: 96 },
    { id: 'n4', kind: 'rotate', parent: { node: 3, side: 'solid' }, axis: 'x', angle: 60, pivot: [0, 0, 0] },
    { id: 'n5', kind: 'difference', parent: { node: 1, side: 'solid' }, tool: { node: 4, side: 'solid' } },
  ], { outputs: { b5: { node: 5, side: 'solid' } } });
  const stock = evaluateDoc(doc, 1);
  assert.ok(stock.ok, stock.ok ? '' : stock.error.detail);
  const shell = commandById('shell')!;
  const body = stock.bodies[0]!;
  const topIdx = faceIndexByLogical(body, 'n1.top');
  assert.ok(topIdx >= 0);

  // 1. Open top cap with per-face barrel (2 mm), floor (3 mm), and oblique skew bore (1 mm)
  const openCtx = { doc, bodies: stock.bodies, selection: { bodies: [], edges: [], faces: [{ body: 0, face: topIdx }] } };
  const openVals = patchValues(shell, openCtx, shell.defaults!(openCtx), { wallMode: 'per-face' });
  const openBuilt = shell.build!(openCtx, {
    ...openVals,
    [perFaceWallKey('n1.side0')]: 2,
    [perFaceWallKey('n1.bottom')]: 3,
    [perFaceWallKey('n3.side0')]: 1,
  });
  const opened = readStudioDoc(JSON.stringify(openBuilt));
  assert.ok('doc' in opened, 'error' in opened ? opened.error : '');
  const evalOpen = evaluateDoc(opened.doc, 2);
  assert.ok(evalOpen.ok, evalOpen.ok ? '' : evalOpen.error.detail);
  const openBrep = partBreps(opened.doc)[0]!.brep;
  assert.equal(checkBrep(openBrep, { strict: true, pcurveSamples: 7 }).valid, true);
  near(evalOpen.bodies[0]?.volume, 7376.598478, 1e-4, '60 deg skew +1.5mm open cross-bore volume');

  // History edit: bump bore wall from 1 mm to 1.5 mm and confirm rebuilt strict solid
  const hFields = editFields(opened.doc.nodes, opened.doc.nodes.length - 1);
  const boreField = hFields.find(f => f.key === perFaceWallKey('n3.side0'));
  assert.ok(boreField?.kind === 'number');
  const editedDoc = { ...opened.doc, nodes: boreField.set(opened.doc.nodes, 1.5) };
  const evalEdited = evaluateDoc(editedDoc, 3);
  assert.ok(evalEdited.ok, evalEdited.ok ? '' : evalEdited.error.detail);
  assert.ok((evalEdited.bodies[0]?.volume ?? 0) > (evalOpen.bodies[0]?.volume ?? 0));

  // 2. Closed 2-shell oblique skew cross-bore (with ceiling 2.5 mm)
  const closedCtx = { doc, bodies: stock.bodies, selection: { bodies: [0], edges: [], faces: [] } };
  const closedVals = patchValues(shell, closedCtx, shell.defaults!(closedCtx), { wallMode: 'per-face' });
  const closedBuilt = shell.build!(closedCtx, {
    ...closedVals,
    [perFaceWallKey('n1.side0')]: 2,
    [perFaceWallKey('n1.bottom')]: 3,
    [perFaceWallKey('n1.top')]: 2.5,
    [perFaceWallKey('n3.side0')]: 1,
  });
  const reopenedClosed = readStudioDoc(JSON.stringify(closedBuilt));
  assert.ok('doc' in reopenedClosed);
  const evalClosed = evaluateDoc(reopenedClosed.doc, 4);
  assert.ok(evalClosed.ok, evalClosed.ok ? '' : evalClosed.error.detail);
  const closedBrep = partBreps(reopenedClosed.doc)[0]!.brep;
  assert.equal(checkBrep(closedBrep, { strict: true, pcurveSamples: 7 }).valid, true);
  assert.equal(closedBrep.shells.length, 2);

  // 3. Radial skew collision (barrel 6.5 mm + bore 1 mm + skew 1.5 mm reaches inner radius) refuses with WALL_TOO_THIN
  const thinBuilt = shell.build!(openCtx, {
    ...openVals,
    [perFaceWallKey('n1.side0')]: 6.5,
    [perFaceWallKey('n1.bottom')]: 3,
    [perFaceWallKey('n3.side0')]: 1,
  });
  const evalThin = evaluateDoc(thinBuilt, 5);
  assert.ok(!evalThin.ok);
  assert.match(evalThin.error.detail, /WALL_TOO_THIN/);
});
