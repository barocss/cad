import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDoc, type BodyResult } from '../src/engine/evaluate';
import { featureLabel, rectanglePart, type StudioDoc } from '../src/engine/doc';
import { commandById, patchValues, type Ctx } from '../src/app/commands';
import { withSampleRows } from './person-file';

const bodiesOf = (doc: StudioDoc): BodyResult[] => { const r = evaluateDoc(doc, 1); assert.ok(r.ok, r.ok ? '' : r.error.title + ' ' + r.error.hint); return r.bodies; };
// (O7: the tapped holes' sizes are the sample rows, loaded as the person loads them.)
const plate = withSampleRows(rectanglePart(32, 32, 8)), pb = bodiesOf(plate);
const faceCtx = (name: string): Ctx => ({ doc: plate, bodies: pb, selection: { faces: [{ body: 0, face: pb[0].mesh.faces.find(f => f.name === name)!.index }], edges: [], bodies: [] } });
const hole = commandById('hole')!;

test('countersunk hole: a 90° cone from Ø csd down to the hole, on the top and on a side', () => {
  // (On the 8 mm side the countersink is smaller, so it stays within the plate.)
  for (const [face, k, csd] of [['n1.top', 2, 12], ['n1.side0', 1, 7.6]] as const) {
    const ctx = faceCtx(face), v = { ...hole.defaults!(ctx), type: 'countersink', d: 6.6, csd };
    const [b] = bodiesOf(hole.build!(ctx, v));
    const R = csd / 2, t = R - 3.3, frustum = Math.PI * t / 3 * (R * R + R * 3.3 + 3.3 * 3.3), cyl = Math.PI * 3.3 * 3.3;
    const thick = k === 2 ? 8 : 32, want = 32 * 32 * 8 - cyl * thick - (frustum - cyl * t);
    assert.ok(Math.abs(b.volume! - want) < 0.5, `${face}: ${b.volume} vs ${want}`);
  }
  assert.throws(() => hole.build!(faceCtx('n1.top'), { ...hole.defaults!(faceCtx('n1.top')), type: 'countersink', d: 8, csd: 6 }), /wider than the hole/);
});

test('tapped hole: the tap drill of its thread, the thread noted on the feature', () => {
  const ctx = faceCtx('n1.top'), v = patchValues(hole, ctx, hole.defaults!(ctx), { type: 'tapped', thread: 'M8' });
  assert.equal(v.d, 6.8);
  const doc = hole.build!(ctx, v), node = doc.nodes.at(-1)!;
  assert.equal(featureLabel(node, doc.nodes.length - 1, doc.nodes), 'Tapped M8×1.25');
  assert.ok(Math.abs(bodiesOf(doc)[0].volume! - (32 * 32 * 8 - Math.PI * 3.4 * 3.4 * 8)) < 2);
  const blind = hole.build!(ctx, { ...v, tend: 'blind', depth: 5 }).nodes.at(-1) as { depth?: number };
  assert.equal(blind.depth, 5);
  assert.equal(hole.steps!(ctx, { ...v, d: 7 }).find(step => step.label === 'Thread')?.done, false, 'not its tap drill');
});

test('Hole keeps raw picked coordinates with Snap off and uses the active grid on either face axis', () => {
  const top: Ctx = { ...faceCtx('n1.top'), pick: [10.47, 12.22, 8] };
  const defaults = (ctx: Ctx) => {
    const { x, y } = hole.defaults!(ctx);
    return [x, y];
  };
  assert.deepEqual(defaults(top), [10, 12]);
  assert.deepEqual(defaults({ ...top, holeSnapStep: 0 }), [10.47, 12.22]);
  assert.deepEqual(defaults({ ...top, holeSnapStep: 0.5 }), [10.5, 12]);
  const side: Ctx = { ...faceCtx('n1.side0'), pick: [10.47, 0, 4.22], holeSnapStep: 0 };
  assert.deepEqual(defaults(side), [10.47, 4.22]);
});

test('hole patterns: a row and a bolt circle, one history step each; the count edits later', async () => {
  const { editFields } = await import('../src/app/editFields');
  const ctx = faceCtx('n1.top'), base = { ...hole.defaults!(ctx), d: 4, x: 6, y: 6 };
  const row = hole.build!(ctx, { ...base, pat: 'row', pn: 4, pa: 6, pb: 0 }), rn = row.nodes.at(-1)!;
  assert.equal(row.nodes.length, plate.nodes.length + 1, 'one node');
  assert.equal(featureLabel(rn, row.nodes.length - 1, row.nodes), 'Hole Ø4 × 4');
  assert.ok(Math.abs(bodiesOf(row)[0].volume! - (32 * 32 * 8 - 4 * Math.PI * 4 * 8)) < 2);
  const ring = hole.build!(ctx, { ...base, pat: 'circle', pn: 6, x: 26, y: 16, qa: 16, qb: 16 });
  const [b] = bodiesOf(ring);
  assert.ok(Math.abs(b.volume! - (32 * 32 * 8 - 6 * Math.PI * 4 * 8)) < 2);
  assert.equal(b.mesh.faces.filter(f => f.kind === 'curved').length, 6, 'six bores');
  // The count, edited from the feature.
  const f = editFields(ring.nodes, ring.nodes.length - 1).find(x => x.key === 'count')!;
  assert.ok(f && f.kind === 'number');
  const fewer = { ...ring, nodes: f.set(ring.nodes, 3) };
  assert.equal(bodiesOf(fewer)[0].mesh.faces.filter(x => x.kind === 'curved').length, 3);
  assert.throws(() => hole.build!(ctx, { ...base, pat: 'row', pn: 3, pa: 2, pb: 0 }), /longer than the hole/);
});

test('hole callouts: count, size or thread, through or deep, counterbore and countersink', async () => {
  const { holeCallout } = await import('../src/drawing/callout');
  const ctx = faceCtx('n1.top'), base = { ...hole.defaults!(ctx), x: 8, y: 8 }, last = (v: Record<string, unknown>) => hole.build!(ctx, { ...base, ...v } as never).nodes;
  const k = plate.nodes.length; // the hole's node
  assert.equal(holeCallout(last({ d: 6.6 }), `n${k}.side0|n1.top`), 'Ø6.6 THRU');
  assert.equal(holeCallout(last({ d: 6.601 }), `n${k}.side0|n1.top`), 'Ø6.601 THRU');
  assert.equal(holeCallout(last({ d: 6.6, pat: 'row', pn: 4, pa: 8, pb: 0 }), `n${k}.side0`), '4× Ø6.6 THRU');
  assert.equal(holeCallout(last({ type: 'tapped', thread: 'M6', d: 5, tend: 'blind', depth: 10 }), `n${k}.side0`), 'M6×1 × 10 DEEP');
  const cb = last({ type: 'counterbore', d: 6.6, cd: 11, ch: 6.5 });
  assert.equal(holeCallout(cb, `n${k}.side0|n1.top`), 'Ø6.6 THRU  CBORE Ø11 × 6.5 DEEP', 'the counterbore\'s circle gives the hole\'s callout');
  assert.equal(holeCallout(last({ type: 'countersink', d: 6.6, csd: 13 }), `n${k}.side0`), 'Ø6.6 THRU  CSK Ø13 × 90°');
  assert.equal(holeCallout(plate.nodes, 'n1.side0|n1.top'), null);
});

test('hole pattern counts never round or clamp creation/history input', async () => {
  const { editFields } = await import('../src/app/editFields');
  const ctx = faceCtx('n1.top');
  for (const pat of ['row', 'circle']) for (const type of ['through', 'counterbore']) {
    const values = { ...hole.defaults!(ctx), pat, type, d: 0.6, cd: 1, ch: 2, x: 8, y: 8, pa: 8, pb: 1, qa: 16, qb: 16 };
    for (const pn of [NaN, Infinity, -1, 0, 1, 2.4, 64.1, 65])
      assert.throws(() => hole.build!(ctx, { ...values, pn }), /whole number from 2 to 64/);
    for (const pn of [2, 3, 64]) {
      const made = hole.build!(ctx, { ...values, pn });
      for (let i = plate.nodes.length; i < made.nodes.length; i++) {
        const node = made.nodes[i]; assert.ok(node.kind === 'hole'); assert.equal(node.pattern?.count, pn);
        const count = editFields(made.nodes, i).find(f => f.key === 'count'); assert.ok(count?.kind === 'number');
        assert.deepEqual(count.integerRange, { min: 1, max: 64 });
        for (const invalid of [NaN, Infinity, -1, 0, 2.4, 65]) assert.deepEqual(count.set(made.nodes, invalid), made.nodes);
        for (const valid of [1, 2, 64]) {
          const changed: StudioDoc['nodes'][number] = count.set(made.nodes, valid)[i]; assert.ok(changed.kind === 'hole');
          assert.deepEqual(changed, { ...node, pattern: { ...node.pattern!, count: valid } });
        }
      }
    }
    const single = hole.build!(ctx, { ...values, pat: 'one', pn: 2.4 });
    assert.ok(single.nodes.slice(plate.nodes.length).every(n => n.kind === 'hole' && n.pattern === undefined));
  }
});


test('Hole distinguishes missing and multiple entry faces without changing selection', () => {
  const ctx = faceCtx('n1.top');
  const empty = { ...ctx, selection: { ...ctx.selection, faces: [] } };
  const multiple = { ...ctx, selection: { ...ctx.selection, faces: [...ctx.selection.faces, ...faceCtx('n1.side0').selection.faces] } };
  const before = structuredClone(multiple.selection);
  assert.deepEqual(hole.available!(empty), { ok: false, reason: 'Select the flat face where the hole goes in.' });
  assert.deepEqual(hole.available!(multiple), { ok: false, reason: 'Leave only one flat face selected where the hole goes in.' });
  assert.deepEqual(multiple.selection, before);
  assert.equal(hole.available!(ctx).ok, true);
  const tilted = { ...ctx, bodies: [{ ...ctx.bodies[0], mesh: { ...ctx.bodies[0].mesh,
    faces: ctx.bodies[0].mesh.faces.map(face => ({ ...face, normal: [0.5, 0, 0.866] as [number, number, number] })) } }] };
  const curved = { ...ctx, bodies: [{ ...ctx.bodies[0], mesh: { ...ctx.bodies[0].mesh, faces: ctx.bodies[0].mesh.faces.map(face => {
    const copy = { ...face, kind: 'curved' as const };
    delete (copy as { exact?: unknown }).exact;
    return copy;
  }) } }] };
  const degenerateNormal = { ...ctx, bodies: [{ ...ctx.bodies[0], mesh: { ...ctx.bodies[0].mesh,
    normals: new Float32Array(ctx.bodies[0].mesh.normals.length),
    faces: ctx.bodies[0].mesh.faces.map(face => {
      const copy = { ...face, kind: 'curved' as const, normal: [0, 0, 0] as [number, number, number] };
      delete (copy as { exact?: unknown }).exact;
      return copy;
    }) } }] };
  assert.deepEqual(hole.available!(curved), { ok: true });
  assert.deepEqual(hole.available!(degenerateNormal), { ok: false, reason: 'Could not resolve a valid drilling frame on the selected face. Select a flat or smooth curved solid face.' });
  assert.deepEqual(hole.available!(tilted), { ok: true });
});

test('Oblique tilted, drafted, curved/SubD holes and double-curved/SubD open-face shells work end-to-end with strict B-Rep validity', async () => {
  const { checkBrep, brepMassProperties } = await import('@barocss/cad');
  const { emptyDoc, withNode } = await import('../src/engine/doc');
  const { evaluatePart, partBreps } = await import('../src/engine/evaluate');
  const { boxCage } = await import('../src/app/primitivesSketchAndSolidBuilders');
  const { shellCommand } = await import('../src/app/shellCommand');

  const runHole = (
    doc: StudioDoc,
    matchFace: (n: string) => boolean,
    values: Record<string, unknown> = {},
    pick?: [number, number, number],
  ) => {
    const ev = evaluatePart(doc, 1);
    assert.equal(ev.ok, true);
    const body = ev.bodies[0];
    const fi = body.mesh.faces.findIndex(f => matchFace(f.name));
    assert.ok(fi >= 0, `Face not found in ${body.mesh.faces.map(f => f.name).join(', ')}`);
    const ctx = {
      doc,
      bodies: ev.bodies,
      selection: { bodies: [], faces: [{ body: 0, face: fi }], edges: [] },
      ...(pick ? { pick } : {}),
    };
    assert.deepEqual(hole.available!(ctx), { ok: true });
    const next = hole.build!(ctx, { ...hole.defaults!(ctx), ...values });
    const ev2 = evaluatePart(next, 1);
    assert.equal(ev2.ok, true);
    const b0 = partBreps(doc)[0].brep;
    const b2 = partBreps(next)[0].brep;
    assert.equal(checkBrep(b2, { strict: true }).valid, true);
    return {
      v0: brepMassProperties(b0, 1).volume,
      v2: brepMassProperties(b2, 1).volume,
      brep: b2,
      doc: next,
    };
  };

  // 1. 37-deg rotated box: through, blind, counterbore, countersink
  let rotBox = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [-15, -15], max: [15, 15] });
  rotBox = withNode(rotBox, { kind: 'extrude', sketch: 0, height: 10 });
  rotBox = withNode(rotBox, { kind: 'rotate', parent: { node: 1, side: 'solid' }, axis: 'y', angle: 37 } as ModelNode);
  const rotThru = runHole(rotBox, n => n === 'n1.top', { d: 6 });
  assert.ok(Math.abs((rotThru.v0 - rotThru.v2) - Math.PI * 9 * 10) < 1e-3);
  const rotBlind = runHole(rotBox, n => n === 'n1.top', { type: 'blind', d: 6, depth: 5 });
  assert.ok(Math.abs((rotBlind.v0 - rotBlind.v2) - Math.PI * 9 * 5) < 1e-3);
  const rotCb = runHole(rotBox, n => n === 'n1.top', { type: 'counterbore', d: 6, cd: 10, ch: 2.5, tend: 'through' });
  assert.ok(Math.abs((rotCb.v0 - rotCb.v2) - (Math.PI * 9 * 10 + Math.PI * (25 - 9) * 2.5)) < 1e-3);
  const rotCsk = runHole(rotBox, n => n === 'n1.top', { type: 'countersink', d: 6, csd: 10, csa: 90, tend: 'through' });
  assert.ok(Math.abs((rotCsk.v0 - rotCsk.v2) - (Math.PI * 9 * 10 + (Math.PI * 2 / 3) * (25 + 15 + 9) - Math.PI * 9 * 2)) < 1e-3);

  // 2. Drafted prism side face (mesh.kind === 'curved', mesh.exact.kind === 'plane')
  let drafted = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [-15, -15], max: [15, 15] });
  drafted = withNode(drafted, { kind: 'extrude', sketch: 0, height: 20, draft: 12 } as ModelNode);
  const draftThru = runHole(drafted, n => n === 'n1.side0', { d: 4 });
  assert.ok(draftThru.v2 < draftThru.v0 && draftThru.v2 > 0);
  const draftBlind = runHole(drafted, n => n === 'n1.side0', { type: 'blind', d: 4, depth: 5 });
  assert.ok(Math.abs((draftBlind.v0 - draftBlind.v2) - Math.PI * 4 * 5) < 1e-2);

  // 3. Cage-edited SubD box: Hole without & with pick + Shell open curved face + over-thick OFFSET_FOLDS
  const cage = boxCage(20, 20, 20, 1, [0, 0, 0]);
  cage.positions[cage.positions.length - 1] += 4.8;
  const subdDoc = withNode(emptyDoc(), { kind: 'subd', name: 'box', cage } as ModelNode);
  const subdNoPick = runHole(subdDoc, n => n === 'n0.cap0_0', { d: 4 });
  assert.ok(subdNoPick.v0 - subdNoPick.v2 > 100);
  const subdEv = evaluatePart(subdDoc, 1);
  assert.equal(subdEv.ok, true);
  const subdFace0 = subdEv.bodies[0].mesh.faces[0];
  const subdBlind = runHole(subdDoc, n => n === subdFace0.name, { type: 'blind', d: 4, depth: 4 }, subdFace0.centroid as [number, number, number]);
  assert.ok(Math.abs((subdBlind.v0 - subdBlind.v2) - Math.PI * 4 * 4) < 0.25);

  const subdShellCtx = {
    doc: subdDoc,
    bodies: subdEv.bodies,
    selection: { bodies: [], faces: [{ body: 0, face: 0 }], edges: [] },
  };
  assert.deepEqual(shellCommand.available!(subdShellCtx), { ok: true });
  const subdShelledDoc = shellCommand.build!(subdShellCtx, { t: 1.5 });
  const subdShelledEv = evaluatePart(subdShelledDoc, 1);
  assert.equal(subdShelledEv.ok, true);
  assert.equal(checkBrep(partBreps(subdShelledDoc)[0].brep, { strict: true }).valid, true);
  const subdOverThick = evaluatePart(shellCommand.build!(subdShellCtx, { t: 50 }), 1);
  assert.equal(subdOverThick.ok, false);
  assert.equal(subdOverThick.error.code, 'OFFSET_FOLDS');

  // 4. Shell command allows sphere / torus / hemisphere / face-dome double-curved faces while refusing fillet blend faces
  let sphDoc = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'loop',
    segments: [
      { kind: 'line', start: [0, -15] },
      { kind: 'arc', start: [0, 15], center: [0, 0], direction: 'cw' },
    ],
  } as ModelNode);
  sphDoc = withNode(sphDoc, { kind: 'revolve', sketch: 0, axis: 'y', origin: [0, 0], angle: 360 } as ModelNode);
  const sphEv = evaluatePart(sphDoc, 1);
  assert.equal(sphEv.ok, true);
  const sphShellCtx = {
    doc: sphDoc,
    bodies: sphEv.bodies,
    selection: { bodies: [], faces: [{ body: 0, face: 0 }], edges: [] },
  };
  const sphAvail = shellCommand.available!(sphShellCtx);
  assert.equal(sphAvail.ok, false);
  assert.match(sphAvail.reason, /every face open/i);
  // Directly executing a shell that opens every native face still refuses cleanly with SHELL_NO_HOLLOW
  const sphOpenAll = evaluatePart(shellCommand.build!(sphShellCtx, { t: 2 }), 1);
  assert.equal(sphOpenAll.ok, false);
  assert.equal(sphOpenAll.error.code, 'SHELL_NO_HOLLOW');
  const sphHoleNoPick = runHole(sphDoc, n => n.includes('side0'), { d: 6 });
  assert.ok(sphHoleNoPick.v0 - sphHoleNoPick.v2 > 500);

  // Box with all 6 faces selected is rejected by shellCommand.available; 5 faces stays allowed
  const boxDoc = withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] }), { kind: 'extrude', sketch: 0, height: 10 });
  const boxEv = evaluatePart(boxDoc, 1);
  assert.equal(boxEv.ok, true);
  const allBoxFaces = boxEv.bodies[0].mesh.faces.map((_, face) => ({ body: 0, face }));
  const boxAllAvail = shellCommand.available!({ doc: boxDoc, bodies: boxEv.bodies, selection: { bodies: [], faces: allBoxFaces, edges: [] } });
  assert.equal(boxAllAvail.ok, false);
  assert.match(boxAllAvail.reason, /every face open/i);
  const boxFiveAvail = shellCommand.available!({ doc: boxDoc, bodies: boxEv.bodies, selection: { bodies: [], faces: allBoxFaces.slice(0, -1), edges: [] } });
  assert.deepEqual(boxFiveAvail, { ok: true });

  let hemiDoc = withNode(emptyDoc(), {
    kind: 'sketch',
    profile: 'loop',
    segments: [
      { kind: 'line', start: [0, 0] },
      { kind: 'arc', start: [15, 0], center: [0, 0], direction: 'ccw' },
      { kind: 'line', start: [0, 15] },
    ],
  } as ModelNode);
  hemiDoc = withNode(hemiDoc, { kind: 'revolve', sketch: 0, axis: 'y', origin: [0, 0], angle: 360 } as ModelNode);
  const hemiEv = evaluatePart(hemiDoc, 1);
  assert.equal(hemiEv.ok, true);
  const hemiDomeFi = hemiEv.bodies[0].mesh.faces.findIndex(f => f.name.includes('side1'));
  assert.ok(hemiDomeFi >= 0);
  const hemiCtx = {
    doc: hemiDoc,
    bodies: hemiEv.bodies,
    selection: { bodies: [], faces: [{ body: 0, face: hemiDomeFi }], edges: [] },
  };
  assert.deepEqual(shellCommand.available!(hemiCtx), { ok: true });
  const hemiShelledDoc = shellCommand.build!(hemiCtx, { t: 2 });
  const hemiShelledEv = evaluatePart(hemiShelledDoc, 1);
  assert.equal(hemiShelledEv.ok, true);
  assert.equal(checkBrep(partBreps(hemiShelledDoc)[0].brep, { strict: true }).valid, true);
  const hemiExpected = Math.PI * 15 ** 2 * 2;
  assert.ok(Math.abs(hemiShelledEv.bodies[0].volume - hemiExpected) / hemiExpected < 0.02);
  const hemiOverThick = evaluatePart(shellCommand.build!(hemiCtx, { t: 16 }), 1);
  assert.equal(hemiOverThick.ok, false);
  assert.equal(hemiOverThick.error.code, 'SHELL_NO_HOLLOW');

  let filletBox = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] });
  filletBox = withNode(filletBox, { kind: 'extrude', sketch: 0, height: 10 });
  filletBox = withNode(filletBox, { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: ['n1.side0|n1.top'], radius: 2 } as ModelNode);
  const fbEv = evaluatePart(filletBox, 1);
  assert.equal(fbEv.ok, true);
  const blendFi = fbEv.bodies[0].mesh.faces.findIndex(f => f.name.startsWith('n2.'));
  assert.ok(blendFi >= 0);
  const fbAvail = shellCommand.available!({
    doc: filletBox,
    bodies: fbEv.bodies,
    selection: { bodies: [], faces: [{ body: 0, face: blendFi }], edges: [] },
  });
  assert.equal(fbAvail.ok, false);
  assert.match(fbAvail.reason, /Fillet or chamfer blend face/i);
});
