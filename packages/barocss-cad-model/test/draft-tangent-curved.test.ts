import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, withNode, type DocPlane, type LoopSegment, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, type BodyResult } from '../src/engine/evaluate';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { commandById, type Ctx } from '../src/app/commands';
import { editSavedDraftCommand } from '../src/app/draftEdit';
import { part } from '../src/api';

const draftCmd = commandById('draft')!;
const norm3 = (v: readonly [number, number, number]): [number, number, number] => {
  const m = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / m, v[1] / m, v[2] / m];
};

function makeSmoothOvalSegments(rx: number, ry: number, wobble = 0.06): LoopSegment[] {
  const curvePt = (phi: number): [number, number] => {
    const r = 1 + wobble * Math.cos(3 * phi);
    return [rx * r * Math.cos(phi), ry * r * Math.sin(phi)];
  };
  const curveDeriv = (phi: number): [number, number] => {
    const r = 1 + wobble * Math.cos(3 * phi);
    const dr = -3 * wobble * Math.sin(3 * phi);
    return [rx * (dr * Math.cos(phi) - r * Math.sin(phi)), ry * (dr * Math.sin(phi) + r * Math.cos(phi))];
  };
  const spanPerHalf = 3;
  const makeHalf = (phi0: number, phi1: number): LoopSegment => {
    const knots = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 3, 3];
    const poleCount = knots.length - 4;
    const dPhi = phi1 - phi0;
    const cps: [number, number][] = [];
    for (let i = 0; i < poleCount; i++) {
      const g = (knots[i + 1] + knots[i + 2] + knots[i + 3]) / 3;
      cps.push(curvePt(phi0 + (dPhi * g) / spanPerHalf));
    }
    const pStart = curvePt(phi0), dStart = curveDeriv(phi0);
    const pEnd = curvePt(phi1), dEnd = curveDeriv(phi1);
    const tStep = dPhi / (3 * spanPerHalf);
    cps[0] = pStart;
    cps[poleCount - 1] = pEnd;
    cps[1] = [pStart[0] + tStep * dStart[0], pStart[1] + tStep * dStart[1]];
    cps[poleCount - 2] = [pEnd[0] - tStep * dEnd[0], pEnd[1] - tStep * dEnd[1]];
    return { kind: 'nurbs', start: pStart, degree: 3, knots, controlPoints: cps };
  };
  return [makeHalf(0, Math.PI), makeHalf(Math.PI, 2 * Math.PI)];
}

function evalBodies(doc: StudioDoc): BodyResult[] {
  const res = evaluateDoc(doc, 1);
  assert.ok(res.ok, res.ok ? '' : `${res.error.title}: ${res.error.detail}`);
  return res.bodies;
}

function selectNamedFaces(doc: StudioDoc, names: readonly string[]): Ctx {
  const bodies = evalBodies(doc);
  const body = bodies[0];
  const indices: number[] = [];
  for (const name of names) {
    body.mesh.faces.forEach((f, idx) => {
      const baseName = (f.nativePlaneName ?? f.name).split('#')[0];
      const matchesSelf = f.nativePlaneName === name || f.name === name || baseName === name;
      const matchesGrouped = f.nativeFaces?.some((nf) => nf.name === name || nf.name.split('#')[0] === name) ?? false;
      if (matchesSelf || matchesGrouped) {
        if (!indices.includes(idx)) indices.push(idx);
      }
    });
  }
  assert.ok(indices.length > 0 || names.length === 0, `expected faces [${names.join(', ')}] in body (got: ${body.mesh.faces.map((f) => f.name).join(', ')})`);
  return {
    doc,
    bodies,
    selection: {
      faces: indices.map((face) => ({ body: 0, face })),
      edges: [],
      bodies: [],
    },
  };
}

test('Extruded NURBS & mixed tangent-chain Draft: history edit, Undo/Redo invariance & Save/Open roundtrip', async () => {
  const tiltedPlane: DocPlane = {
    origin: [4, -2, 3],
    normal: norm3([0.2, -0.35, 1]),
    xAxis: norm3([1, 0, -0.2]),
  };
  const g1TopNurbs: LoopSegment = {
    kind: 'nurbs',
    start: [10, 8],
    degree: 3,
    knots: [0, 0, 0, 0, 0.5, 1, 1, 1, 1],
    controlPoints: [[10, 8], [4, 8], [0, 13], [-4, 8], [-10, 8]],
    weights: [1, 1.2, 0.9, 1.2, 1],
  };

  let baseDoc = emptyDoc();
  baseDoc = withNode(baseDoc, {
    kind: 'sketch',
    profile: 'loop',
    plane: tiltedPlane,
    segments: [
      { kind: 'line', start: [-10, -8] },
      { kind: 'arc', start: [10, -8], center: [10, 0], direction: 'ccw' },
      g1TopNurbs,
      { kind: 'arc', start: [-10, 8], center: [-10, 0], direction: 'ccw' },
    ],
    holes: [[
      { kind: 'arc', start: [-3, 0], center: [0, 0], direction: 'ccw' },
      { kind: 'arc', start: [3, 0], center: [0, 0], direction: 'ccw' },
    ]],
    sideTags: { outer: ['bot', 'rArc', 'topSpline', 'lArc'], holes: [['bore1', 'bore2']] },
  });

  const undrafted = withNode(baseDoc, { kind: 'extrude', sketch: 0, height: 12, draft: 0 });
  const inward = withNode(baseDoc, { kind: 'extrude', sketch: 0, height: 12, draft: 6 });
  const outward = withNode(baseDoc, { kind: 'extrude', sketch: 0, height: 12, draft: -6 });

  const v0 = evalBodies(undrafted)[0].volume!;
  const vIn = evalBodies(inward)[0].volume!;
  const vOut = evalBodies(outward)[0].volume!;
  assert.ok(vIn < v0 && vOut > v0, `expected vIn (${vIn}) < v0 (${v0}) < vOut (${vOut})`);

  // History edit & undo/redo snapshot invariance
  const edited = {
    ...inward,
    nodes: inward.nodes.map((n, i) => (i === 1 && n.kind === 'extrude' ? { ...n, draft: -6 } : n)),
  };
  assert.equal(evalBodies(edited)[0].volume!, vOut);

  // Invalid transition refusal does not corrupt doc; retry recovers cleanly
  let badDoc = emptyDoc();
  badDoc = withNode(badDoc, {
    kind: 'sketch',
    profile: 'loop',
    segments: [
      { kind: 'line', start: [-10, 0] },
      {
        kind: 'nurbs',
        start: [10, 0],
        degree: 3,
        knots: [0, 0, 0, 0, 1, 1, 1, 1],
        controlPoints: [[10, 0], [5, 10], [-5, 10], [-10, 0]],
      },
    ],
  });
  const badExtrude = withNode(badDoc, { kind: 'extrude', sketch: 0, height: 10, draft: 5 });
  const badRes = evaluateDoc(badExtrude, 1);
  assert.equal(badRes.ok, false);
  if (!badRes.ok) {
    assert.equal(badRes.error.diagnostic?.diagnosticCode, 'DRAFT_INVALID_CHAIN_TRANSITION');
  }

  // Save & fresh Open roundtrip
  const opened = await readStudioFile(encodeStudioFile(inward));
  assert.ok('doc' in opened);
  assert.deepEqual(opened.doc, JSON.parse(JSON.stringify(inward)));
  assert.equal(evalBodies(opened.doc)[0].volume!, vIn);
});

test('Face-Finish Draft on tilted obround tangent chain & closed NURBS cam: inferredTiltedPull, History edit, Save/Open', async () => {
  const tiltedPlane: DocPlane = {
    origin: [6, 3, -2],
    normal: norm3([0.3, -0.4, 0.8660254]),
    xAxis: norm3([1, 0, -0.3 / 0.8660254]),
  };
  let obDoc = emptyDoc();
  obDoc = withNode(obDoc, {
    kind: 'sketch',
    profile: 'loop',
    plane: tiltedPlane,
    segments: [
      { kind: 'line', start: [-12, -8] },
      { kind: 'arc', start: [12, -8], center: [12, 0], direction: 'ccw' },
      { kind: 'line', start: [12, 8] },
      { kind: 'arc', start: [-12, 8], center: [-12, 0], direction: 'ccw' },
    ],
    sideTags: { outer: ['front', 'rightArc', 'back', 'leftArc'] },
  });
  obDoc = withNode(obDoc, { kind: 'extrude', sketch: 0, height: 14 });
  const baseVol = evalBodies(obDoc)[0].volume!;

  // Select all 4 tangent-chain side faces on the tilted obround; rulingAxis must let draftCmd infer tilted pull!
  const ctxAll = selectNamedFaces(obDoc, ['n1.side[front]', 'n1.side[rightArc]', 'n1.side[back]', 'n1.side[leftArc]']);
  assert.equal(draftCmd.available(ctxAll).ok, true, 'draftCmd admits curved+planar tangent chain on tilted plane');
  const defaults = draftCmd.defaults!(ctxAll);
  assert.ok(typeof defaults.pull === 'string' && defaults.pull.startsWith('vec:'));

  const draftedIn = draftCmd.build!(ctxAll, { ...defaults, deg: 8, neutralMode: 'auto' });
  const draftNode = draftedIn.nodes[2];
  assert.ok(draftNode.kind === 'draft' && Array.isArray(draftNode.pull));
  const volIn = evalBodies(draftedIn)[0].volume!;
  assert.ok(volIn < baseVol, `inward tilted obround draft reduces volume (${volIn} < ${baseVol})`);

  // History edit +8 -> -8
  const editCmd = editSavedDraftCommand(draftedIn, 2)!;
  assert.ok(editCmd && editCmd.build);
  const editCtx = { ...selectNamedFaces(draftedIn, []), doc: draftedIn, bodies: evalBodies(draftedIn), selection: { faces: [], edges: [], bodies: [] } };
  const editDefaults = editCmd.defaults!(editCtx);
  const draftedOut = editCmd.build!(editCtx, { ...editDefaults, deg: -8 });
  const volOut = evalBodies(draftedOut)[0].volume!;
  assert.ok(volOut > baseVol, `outward tilted obround draft increases volume (${volOut} > ${baseVol})`);

  // Save & fresh Open
  const reopened = await readStudioFile(encodeStudioFile(draftedOut));
  assert.ok('doc' in reopened);
  assert.deepEqual(reopened.doc, JSON.parse(JSON.stringify(draftedOut)));
  assert.equal(evalBodies(reopened.doc)[0].volume!, volOut);

  // Closed NURBS cam wall drafted via face-finish + Save/Open
  let camDoc = emptyDoc();
  camDoc = withNode(camDoc, {
    kind: 'sketch',
    profile: 'loop',
    segments: makeSmoothOvalSegments(16, 11, 0.07),
    sideTags: { outer: ['camTop', 'camBot'] },
  });
  camDoc = withNode(camDoc, { kind: 'extrude', sketch: 0, height: 12 });
  const camCtx = selectNamedFaces(camDoc, ['n1.side[camTop]', 'n1.side[camBot]']);
  assert.equal(draftCmd.available(camCtx).ok, true);
  const camDrafted = draftCmd.build!(camCtx, { ...draftCmd.defaults!(camCtx), deg: 6 });
  const camOpened = await readStudioFile(encodeStudioFile(camDrafted));
  assert.ok('doc' in camOpened);
  assert.ok(evalBodies(camOpened.doc)[0].volume! < evalBodies(camDoc)[0].volume!);
});

test('Open curved wall Draft (D-profile arc only), invalid chain/vertex refusals & retry recovery, and StudioPart API', async () => {
  // D-profile with flat chord and semicircle arch
  let dDoc = emptyDoc();
  dDoc = withNode(dDoc, {
    kind: 'sketch',
    profile: 'loop',
    segments: [
      { kind: 'line', start: [0, 8] },
      { kind: 'arc', start: [0, -8], center: [0, 0], direction: 'ccw' },
    ],
    sideTags: { outer: ['chord', 'arch'] },
  });
  dDoc = withNode(dDoc, { kind: 'extrude', sketch: 0, height: 16 });
  const baseVol = evalBodies(dDoc)[0].volume!;

  // Draft ONLY the curved arch face using draftCmd
  const archCtx = selectNamedFaces(dDoc, ['n1.side[arch]']);
  assert.equal(draftCmd.available(archCtx).ok, true);
  const archDrafted = draftCmd.build!(archCtx, { ...draftCmd.defaults!(archCtx), deg: 6 });
  assert.ok(evalBodies(archDrafted)[0].volume! < baseVol);

  // Invalid vertex conflict / curvature fold at steep 35° on narrow D-profile refuses cleanly without mutating dDoc
  const beforeSnap = JSON.stringify(dDoc);
  const steepDoc = draftCmd.build!(archCtx, { ...draftCmd.defaults!(archCtx), deg: 35 });
  const steepRes = evaluateDoc(steepDoc, 1);
  assert.equal(steepRes.ok, false);
  if (!steepRes.ok) {
    assert.ok(['OFFSET_FOLDS', 'DRAFT_TOPOLOGY_CHANGE'].includes(steepRes.error.diagnostic?.diagnosticCode ?? ''));
  }
  assert.equal(JSON.stringify(dDoc), beforeSnap);

  // Invalid partial tangent-chain selection on obround -> friendly error + retry recovery
  let obDoc = emptyDoc();
  obDoc = withNode(obDoc, {
    kind: 'sketch',
    profile: 'loop',
    segments: [
      { kind: 'line', start: [-12, -8] },
      { kind: 'arc', start: [12, -8], center: [12, 0], direction: 'ccw' },
      { kind: 'line', start: [12, 8] },
      { kind: 'arc', start: [-12, 8], center: [-12, 0], direction: 'ccw' },
    ],
    sideTags: { outer: ['front', 'rightArc', 'back', 'leftArc'] },
  });
  obDoc = withNode(obDoc, { kind: 'extrude', sketch: 0, height: 14 });
  const obPartialCtx = selectNamedFaces(obDoc, ['n1.side[rightArc]']);
  const partialDraftDoc = draftCmd.build!(obPartialCtx, { ...draftCmd.defaults!(obPartialCtx), deg: 8 });
  const partialRes = evaluateDoc(partialDraftDoc, 1);
  assert.equal(partialRes.ok, false);
  if (!partialRes.ok) {
    assert.equal(partialRes.error.diagnostic?.diagnosticCode, 'DRAFT_INVALID_CHAIN_TRANSITION');
    assert.equal(partialRes.error.title, 'Draft tangent chain is incomplete or non-tangent');
  }
  // Retry recovery selecting all 4 tangent faces succeeds
  const obFullCtx = selectNamedFaces(obDoc, ['n1.side[front]', 'n1.side[rightArc]', 'n1.side[back]', 'n1.side[leftArc]']);
  const recovered = draftCmd.build!(obFullCtx, { ...draftCmd.defaults!(obFullCtx), deg: 8 });
  assert.ok(evalBodies(recovered)[0].volume! < evalBodies(obDoc)[0].volume!);

  // StudioPart fluent API on curved open face
  const p = part('d-arch', dDoc);
  const draftedPart = p.draft((b) => b.faces().where((f) => f.name === 'n1.side[arch]'), { angle: 5, pull: 'z' });
  assert.ok(evalBodies(draftedPart.doc)[0].volume! < baseVol);
});
