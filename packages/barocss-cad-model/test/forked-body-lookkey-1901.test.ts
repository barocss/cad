import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { emptyDoc, type StudioDoc } from '../src/doc/types';
import { withNode } from '../src/doc/graph';
import { lookKey, lookKeyChain, ownLookKey } from '../src/doc/lookKey';
import { bodyName, lookOf, withLook } from '../src/app/bodies';
import { evaluatePart } from '../src/engine/evaluate';
import { runTool } from '../src/chat/tools';
import type { ChatState } from '../src/chat/toolKit';

const evalDoc = async (doc: StudioDoc) => evaluatePart(doc, 1);

describe('#1901 forked-body lookKey isolation (chained Splits & DAG forks)', () => {
  it('isolates chained Pattern + Split halves (Bugatti b814/b815 topology) in Design and Render while preserving ancestor inheritance and downstream lineage', async () => {
    let state: ChatState = { doc: emptyDoc(), bodies: [] };

    // 1. Create a single parent solid (carBody) and style it BEFORE splitting (Deep Gloss Carbon)
    const created = await runTool(
      state,
      'model',
      { source: 'const carBody = box({ w: 40, d: 20, h: 12, x: -20, y: -10, z: 0 });' },
      evalDoc,
    );
    assert.equal(created.isError, false, created.content);
    state = created.state;
    const carBody = state.bodies[0];
    assert.ok(carBody);

    const preStyled = await runTool(
      state,
      'features',
      {
        action: 'material',
        bodies: [carBody.key],
        color: '#111318',
        metallic: 0.35,
        roughness: 0.08,
        clearcoat: 1,
        name: '후면 바디 (딥 글로스 카본)',
      },
      evalDoc,
    );
    assert.equal(preStyled.isError, false, preStyled.content);
    state = preStyled.state;
    const rootKey = lookKey(state.doc.nodes, carBody);
    assert.equal(ownLookKey(state.doc.nodes, carBody), rootKey);

    // 2. Pattern ×3 + chained Split #1 & Split #2 -> produces two distinct `_negative` branches
    //    from the same root solid (which previously BOTH collapsed to `${rootKey}_negative`!)
    //    Then Subtract cutter from branch 1 (front) and Intersect branch 2 (rear).
    let doc = state.doc;
    const patIdx = doc.nodes.length;
    doc = withNode(doc, { kind: 'linear-pattern', parent: carBody.ref!, axis: 'x', spacing: 60, count: 3 });
    const split1Idx = doc.nodes.length;
    doc = withNode(doc, { kind: 'split', parent: { node: patIdx, side: 'solid' }, axis: 'x', at: 30 });
    const split2Idx = doc.nodes.length;
    doc = withNode(doc, { kind: 'split', parent: { node: split1Idx, side: 'positive' }, axis: 'x', at: 90 });
    const movedRearIdx = doc.nodes.length;
    doc = withNode(doc, { kind: 'translate', parent: { node: split2Idx, side: 'negative' }, offset: [-60, 0, 0] });

    const evSplit = await evalDoc(doc);
    assert.equal(evSplit.ok, true);
    state = { doc, bodies: evSplit.bodies };

    const frontBeforeCut = state.bodies.find(b => b.ref?.node === split1Idx && b.ref.side === 'negative');
    const rearBeforeCut = state.bodies.find(b => b.ref?.node === movedRearIdx);
    assert.ok(frontBeforeCut && rearBeforeCut, 'both chained-split negative halves exist');

    // Legacy lookKey collides BOTH onto `${rootKey}_negative`, while ownLookKey separates them!
    assert.equal(lookKey(state.doc.nodes, frontBeforeCut), `${rootKey}_negative`);
    assert.equal(lookKey(state.doc.nodes, rearBeforeCut), `${rootKey}_negative`);
    assert.notEqual(ownLookKey(state.doc.nodes, frontBeforeCut), ownLookKey(state.doc.nodes, rearBeforeCut));

    // Carve front with Subtract and rear with Intersect (using separate cutters)
    const carved = await runTool(
      state,
      'model',
      {
        source: `
          const cFront = box({ w: 22, d: 24, h: 16, x: 0, y: -12, z: -2 });
          const cRear = box({ w: 22, d: 24, h: 16, x: 0, y: -12, z: -2 });
          difference("${frontBeforeCut.key}", cFront);
          intersect("${rearBeforeCut.key}", cRear);
        `,
      },
      evalDoc,
    );
    assert.equal(carved.isError, false, carved.content);
    state = carved.state;
    const frontBody = state.bodies.find(b => state.doc.nodes[b.ref!.node]?.kind === 'difference');
    const rearBody = state.bodies.find(b => state.doc.nodes[b.ref!.node]?.kind === 'intersect');
    assert.ok(frontBody && rearBody);

    // Before overriding either half, BOTH still inherit the pre-fork ancestor look
    assert.equal(lookOf(state.doc, frontBody).color, '#111318');
    assert.equal(lookOf(state.doc, rearBody).color, '#111318');
    assert.equal(bodyName(state.doc, frontBody), '후면 바디 (딥 글로스 카본)');
    assert.equal(bodyName(state.doc, rearBody), '후면 바디 (딥 글로스 카본)');

    // 3. Style ONLY the front half as French Racing Blue metallic
    const styledFront = await runTool(
      state,
      'features',
      {
        action: 'material',
        bodies: [frontBody.key],
        color: '#0b5ed7',
        metallic: 0.45,
        roughness: 0.06,
        clearcoat: 1,
        name: '전면 바디 (프렌치 레이싱 블루)',
      },
      evalDoc,
    );
    assert.equal(styledFront.isError, false, styledFront.content);
    state = styledFront.state;

    // Front half is now French Racing Blue; rear half remains Deep Gloss Carbon!
    const frontOwn = ownLookKey(state.doc.nodes, frontBody);
    assert.equal(lookOf(state.doc, frontBody).color, '#0b5ed7');
    assert.equal(bodyName(state.doc, frontBody), '전면 바디 (프렌치 레이싱 블루)');
    assert.equal(state.doc.render?.appearances?.[frontOwn]?.color, '#0b5ed7');
    assert.equal(state.doc.render?.appearances?.[frontOwn]?.metallic, 0.45);
    assert.equal(state.doc.render?.appearances?.[frontOwn]?.clearcoat, 1);

    assert.equal(lookOf(state.doc, rearBody).color, '#111318');
    assert.equal(bodyName(state.doc, rearBody), '후면 바디 (딥 글로스 카본)');
    const rearRenderKey = lookKeyChain(state.doc.nodes, rearBody).find(k => !!state.doc.render?.appearances?.[k]);
    assert.equal(rearRenderKey, rootKey);
    assert.equal(state.doc.render?.appearances?.[rearRenderKey!]?.color, '#111318');

    // 4. Restyle rear half explicitly and confirm front half stays French Racing Blue
    const styledRear = await runTool(
      state,
      'features',
      {
        action: 'material',
        bodies: [rearBody.key],
        color: '#181a20',
        metallic: 0.4,
        roughness: 0.07,
        clearcoat: 1,
        name: '후면 바디 (노크턴 카본)',
      },
      evalDoc,
    );
    assert.equal(styledRear.isError, false, styledRear.content);
    state = styledRear.state;
    assert.equal(lookOf(state.doc, frontBody).color, '#0b5ed7');
    assert.equal(bodyName(state.doc, frontBody), '전면 바디 (프렌치 레이싱 블루)');
    assert.equal(lookOf(state.doc, rearBody).color, '#181a20');
    assert.equal(bodyName(state.doc, rearBody), '후면 바디 (노크턴 카본)');

    // 5. Downstream linear Boolean on the front half preserves its French Racing Blue branch key!
    const carvedFront = await runTool(
      state,
      'model',
      {
        source: `
          const scoop = box({ w: 6, d: 6, h: 16, x: -12, y: -3, z: -2 });
          difference("${frontBody.key}", scoop);
        `,
      },
      evalDoc,
    );
    assert.equal(carvedFront.isError, false, carvedFront.content);
    state = carvedFront.state;
    const frontAfterCut = state.bodies.find(b => b.key !== rearBody.key && state.doc.nodes[b.ref!.node]?.kind === 'difference');
    assert.ok(frontAfterCut);
    assert.notEqual(frontAfterCut.key, frontBody.key, 'downstream subtract mints a new body key');
    assert.equal(ownLookKey(state.doc.nodes, frontAfterCut), frontOwn);
    assert.equal(lookOf(state.doc, frontAfterCut).color, '#0b5ed7');
    assert.equal(bodyName(state.doc, frontAfterCut), '전면 바디 (프렌치 레이싱 블루)');
    const frontRenderKeyAfter = lookKeyChain(state.doc.nodes, frontAfterCut).find(k => !!state.doc.render?.appearances?.[k]);
    assert.equal(frontRenderKeyAfter, frontOwn);
    assert.equal(state.doc.render?.appearances?.[frontRenderKeyAfter!]?.color, '#0b5ed7');

    // 6. Resetting Render appearance on frontAfterCut does NOT wipe rearBody's Render appearance
    const rearOwn = ownLookKey(state.doc.nodes, rearBody);
    const resetFront = await runTool(
      state,
      'features',
      {
        action: 'material',
        bodies: [frontAfterCut.key],
        appearance: null,
      },
      evalDoc,
    );
    assert.equal(resetFront.isError, false, resetFront.content);
    state = resetFront.state;
    assert.equal(state.doc.render?.appearances?.[rearOwn]?.color, '#181a20');
    assert.equal(state.doc.render?.appearances?.[frontOwn]?.color, state.doc.render?.defaultAppearance.color);

    // 7. Clearing Design look on a forked body does not let the pre-fork ancestor look bleed back through
    const clearedFront = withLook(state.doc, frontAfterCut, { color: undefined, name: '' });
    assert.equal(lookOf(clearedFront, frontAfterCut).color, undefined);
    assert.equal(lookOf(clearedFront, frontAfterCut).name, undefined);
    assert.equal(lookOf(clearedFront, rearBody).color, '#181a20');
  });

  it('also isolates direct DAG forks where two active features share the same primary parent node', async () => {
    const created = await runTool(
      { doc: emptyDoc(), bodies: [] },
      'model',
      {
        source: `
          const base = box({ w: 40, d: 20, h: 12, x: -20, y: -10, z: 0 });
          const cutter = box({ w: 22, d: 24, h: 16, x: 0, y: -12, z: -2 });
        `,
      },
      evalDoc,
    );
    assert.equal(created.isError, false, created.content);
    const [base, cutter] = created.state.bodies;

    // Directly build a DAG fork: Subtract(base, cutter) and Intersect(base, cutter)
    let doc = created.state.doc;
    const subIdx = doc.nodes.length;
    doc = withNode(doc, { kind: 'difference', parent: base.ref!, tool: cutter.ref! });
    const intIdx = doc.nodes.length;
    doc = withNode(doc, { kind: 'intersect', left: base.ref!, right: cutter.ref! });

    const ev = await evalDoc(doc);
    assert.equal(ev.ok, true);
    const subBody = ev.bodies.find(b => b.ref?.node === subIdx)!;
    const intBody = ev.bodies.find(b => b.ref?.node === intIdx)!;
    assert.ok(subBody && intBody);

    assert.equal(lookKey(doc.nodes, subBody), lookKey(doc.nodes, intBody));
    assert.equal(ownLookKey(doc.nodes, subBody), subBody.key);
    assert.equal(ownLookKey(doc.nodes, intBody), intBody.key);
    assert.notEqual(ownLookKey(doc.nodes, subBody), ownLookKey(doc.nodes, intBody));

    doc = withLook(doc, subBody, { color: '#0b5ed7', name: 'Front' });
    doc = withLook(doc, intBody, { color: '#111318', name: 'Rear' });
    assert.equal(lookOf(doc, subBody).color, '#0b5ed7');
    assert.equal(bodyName(doc, subBody), 'Front');
    assert.equal(lookOf(doc, intBody).color, '#111318');
    assert.equal(bodyName(doc, intBody), 'Rear');
  });
});
