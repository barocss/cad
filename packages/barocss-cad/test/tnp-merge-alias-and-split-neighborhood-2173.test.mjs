// #2173 Part 1: Merge Alias Table, Edge Alias Resolution & Split Face Neighborhood Qualification.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCadPart,
  booleanAnalytic,
  buildMergeAliasTable,
  resolveFaceAlias,
  resolveEdgeAlias,
  resolveMergedEntityAlias,
  resolveEntityAcrossLineage,
  formatSplitQualifiedFaceId,
  qualifySplitFaceNeighborhoods,
  disambiguateSplitByNeighborhood,
  resolveEntityV3,
  captureEntitySignature,
} from '../dist/index.js';

function makeBox(id, x0, y0, x1, y1, z0, z1) {
  return evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: `${id}_sk`, kind: 'sketch', profile: 'rectangle', min: [x0, y0], max: [x1, y1] },
      { id, kind: 'extrude', sketch: `${id}_sk`, height: z1 - z0, from: z0 },
    ],
  }).outputs[0].brep;
}

test('#2173 buildMergeAliasTable resolves transitive face merge chains and canonical groups', () => {
  const lineage = {
    version: 1,
    entries: [
      {
        opId: 'union1',
        entityKind: 'face',
        opKind: 'union',
        sourceEntityIds: ['n1.top', 'n2.top'],
        relation: 'merged',
        targetEntityIds: ['n1.top'],
      },
      {
        opId: 'union2',
        entityKind: 'face',
        opKind: 'union',
        sourceEntityIds: ['n3.top', 'n1.top'],
        relation: 'merged',
        targetEntityIds: ['n0.top'],
      },
    ],
  };

  const aliases = buildMergeAliasTable(lineage);
  assert.equal(resolveFaceAlias(aliases, 'n2.top'), 'n0.top');
  assert.equal(resolveFaceAlias(aliases, 'n1.top'), 'n0.top');
  assert.equal(resolveFaceAlias(aliases, 'n3.top'), 'n0.top');
  assert.equal(resolveFaceAlias(aliases, 'n2.top#2'), 'n0.top');
  assert.equal(resolveFaceAlias(aliases, 'n9.side0'), 'n9.side0');
  assert.deepEqual(aliases.canonicalGroups.get('n0.top'), ['n0.top', 'n1.top', 'n2.top', 'n3.top']);
});

test('#2173 resolveEdgeAlias and resolveEntityAcrossLineage rewrite composite edges across absorbed face merges', () => {
  const lineage = {
    version: 1,
    entries: [
      {
        opId: 'union1',
        entityKind: 'face',
        opKind: 'union',
        sourceEntityIds: ['n1.top', 'n2.top'],
        relation: 'merged',
        targetEntityIds: ['n1.top'],
      },
    ],
  };

  const aliases = buildMergeAliasTable(lineage);
  const liveEdges = new Set(['n1.side0|n1.top', 'n1.side1|n1.top#1']);

  assert.equal(resolveEdgeAlias(aliases, 'n2.top|n1.side0', liveEdges), 'n1.side0|n1.top');
  assert.equal(resolveEdgeAlias(aliases, 'n1.side1|n2.top', liveEdges), 'n1.side1|n1.top#1');
  assert.equal(resolveMergedEntityAlias(lineage, 'n2.top|n1.side0', 'edge', liveEdges), 'n1.side0|n1.top');

  // Even without an explicit edge entry in lineage, cross-edit resolution follows the face merge alias.
  const cross = resolveEntityAcrossLineage(undefined, lineage, 'n2.top|n1.side0', 'edge');
  assert.equal(cross.status, 'unique');
  assert.deepEqual(cross.targets, ['n1.side0|n1.top']);
});

test('#2173 qualifySplitFaceNeighborhoods assigns distinct adjacent-face qualified IDs to split halves', () => {
  const base = makeBox('base', 0, 0, 20, 10, 0, 10);
  const slot = makeBox('slot', 8, -1, 12, 11, 6, 12);
  const cut = booleanAnalytic(base, slot, 'difference', { id: 'slotted' });

  const neighborhoods = qualifySplitFaceNeighborhoods(cut);
  const topPieces = [...neighborhoods.values()].filter(n => n.baseId.endsWith('.top'));
  assert.equal(topPieces.length, 2, 'slotted top face splits into 2 pieces');
  assert.notEqual(topPieces[0].qualifiedId, topPieces[1].qualifiedId, 'split halves have distinct neighborhood-qualified IDs');
  assert.ok(topPieces[0].qualifiedId.includes('#['), 'qualified id uses #[adj1,adj2,...] format');
  assert.equal(
    formatSplitQualifiedFaceId('base.top#1', ['base.side1', 'base.side0', 'base.side0', 'base.top#2']),
    'base.top#[base.side0,base.side1]',
  );
});

test('#2173 disambiguateSplitByNeighborhood & resolveEntityV3 survive extreme resize/shift where centroids cross over', () => {
  // Before: box x=[0, 20] with slot at x=[8, 12] -> left piece around x=4, right piece around x=16.
  const beforeBase = makeBox('base', 0, 0, 20, 10, 0, 10);
  const beforeSlot = makeBox('slot', 8, -1, 12, 11, 6, 12);
  const beforeCut = booleanAnalytic(beforeBase, beforeSlot, 'difference', { id: 'slotted' });

  const beforeTopPieces = beforeCut.faces
    .map(f => captureEntitySignature(beforeCut, f.name ?? f.id, 'face'))
    .filter(s => s && s.kind === 'face' && s.entityId.includes('.top'));
  assert.equal(beforeTopPieces.length, 2);
  const beforeLeft = beforeTopPieces.find(s => s.centroid[0] < 8);
  const beforeRight = beforeTopPieces.find(s => s.centroid[0] > 12);
  assert.ok(beforeLeft && beforeRight);

  // After: translate & stretch dramatically so the new LEFT piece (x in [15, 25], centroid x=20)
  // sits closer to the OLD RIGHT piece (x=16) than to the old left piece (x=4)!
  const afterBase = makeBox('base', 15, 0, 60, 10, 0, 10);
  const afterSlot = makeBox('slot', 25, -1, 30, 11, 6, 12);
  const afterCut = booleanAnalytic(afterBase, afterSlot, 'difference', { id: 'slotted' });

  const afterTopPieces = afterCut.faces
    .map(f => captureEntitySignature(afterCut, f.name ?? f.id, 'face'))
    .filter(s => s && s.kind === 'face' && s.entityId.includes('.top'));
  assert.equal(afterTopPieces.length, 2);
  const afterLeft = afterTopPieces.find(s => s.centroid[0] < 25);
  const afterRight = afterTopPieces.find(s => s.centroid[0] > 30);
  assert.ok(afterLeft && afterRight);

  // Sanity check that naive Euclidean distance from beforeRight (x=16) is actually closer to afterLeft (x=20) than afterRight (x=45)!
  assert.ok(
    Math.abs(afterLeft.centroid[0] - beforeRight.centroid[0]) < Math.abs(afterRight.centroid[0] - beforeRight.centroid[0]),
    'naive centroid proximity would have picked the wrong split piece',
  );

  // Neighborhood qualification identifies the EXACT right piece despite the centroid crossover!
  const disambigRight = disambiguateSplitByNeighborhood(
    beforeCut,
    afterCut,
    beforeRight.entityId,
    [afterLeft.entityId, afterRight.entityId],
    'face',
  );
  assert.ok(disambigRight, 'neighborhood disambiguation succeeds');
  assert.equal(disambigRight.match, afterRight.entityId, 'beforeRight resolves to afterRight via adjacent side face');

  const disambigLeft = disambiguateSplitByNeighborhood(
    beforeCut,
    afterCut,
    beforeLeft.entityId,
    [afterLeft.entityId, afterRight.entityId],
    'face',
  );
  assert.ok(disambigLeft);
  assert.equal(disambigLeft.match, afterLeft.entityId, 'beforeLeft resolves to afterLeft via adjacent side face');

  // resolveEntityV3 also resolves beforeRight -> afterRight cleanly!
  const v3Right = resolveEntityV3(beforeCut, afterCut, beforeRight.entityId, { kind: 'face' });
  assert.equal(v3Right.status, 'disambiguated');
  assert.equal(v3Right.target, afterRight.entityId);
});

test('#3673-1: resolveEntityAcrossLineage traces merged->split and merged->deleted aliases even with recoveryContext', () => {
  const beforeBrep = makeBox('before', 0, 0, 10, 10, 0, 10);
  const afterBrep = makeBox('after', 0, 0, 10, 10, 0, 10);

  // 1a. Merged face fA -> fB, then fB splits into fB#1, fB#2 (so fB is NOT in afterBrep liveKeys!).
  const mergeThenSplitFaceLineage = {
    version: 1,
    entries: [
      {
        opId: 'op_merge',
        entityKind: 'face',
        opKind: 'union',
        sourceEntityIds: ['fA', 'fB'],
        relation: 'merged',
        targetEntityIds: ['fB'],
      },
      {
        opId: 'op_split',
        entityKind: 'face',
        opKind: 'difference',
        sourceEntityIds: ['fB'],
        relation: 'split',
        targetEntityIds: ['fB#1', 'fB#2'],
      },
    ],
  };
  const faceSplitRes = resolveEntityAcrossLineage(
    undefined,
    mergeThenSplitFaceLineage,
    'fA#1',
    'face',
    { beforeBrep, afterBrep },
  );
  assert.equal(faceSplitRes.status, 'split');
  assert.deepEqual([...faceSplitRes.targets].sort(), ['fB#1', 'fB#2']);

  // 1b. Merged face fA -> fB, then fB is deleted (fB not in afterBrep liveKeys).
  const mergeThenDeleteFaceLineage = {
    version: 1,
    entries: [
      {
        opId: 'op_merge',
        entityKind: 'face',
        opKind: 'union',
        sourceEntityIds: ['fA', 'fB'],
        relation: 'merged',
        targetEntityIds: ['fB'],
      },
      {
        opId: 'op_del',
        entityKind: 'face',
        opKind: 'delete-face',
        sourceEntityIds: ['fB'],
        relation: 'deleted',
        targetEntityIds: [],
      },
    ],
  };
  const faceDelRes = resolveEntityAcrossLineage(
    undefined,
    mergeThenDeleteFaceLineage,
    'fA#1',
    'face',
    { beforeBrep, afterBrep },
  );
  assert.equal(faceDelRes.status, 'deleted');
  assert.deepEqual(faceDelRes.targets, []);

  // 1c. Composite edge fA|fSide -> alias fB|fSide, then edge fB|fSide splits into 2 pieces / is deleted.
  const mergeThenSplitEdgeLineage = {
    version: 1,
    entries: [
      {
        opId: 'op_merge',
        entityKind: 'face',
        opKind: 'union',
        sourceEntityIds: ['fA', 'fB'],
        relation: 'merged',
        targetEntityIds: ['fB'],
      },
      {
        opId: 'op_split_edge',
        entityKind: 'edge',
        opKind: 'difference',
        sourceEntityIds: ['fB|fSide'],
        relation: 'split',
        targetEntityIds: ['fB|fSide#1', 'fB|fSide#2'],
      },
    ],
  };
  const edgeSplitRes = resolveEntityAcrossLineage(
    undefined,
    mergeThenSplitEdgeLineage,
    'fA|fSide',
    'edge',
    { beforeBrep, afterBrep },
  );
  assert.equal(edgeSplitRes.status, 'split');
  assert.deepEqual([...edgeSplitRes.targets].sort(), ['fB|fSide#1', 'fB|fSide#2']);

  const mergeThenDeleteEdgeLineage = {
    version: 1,
    entries: [
      {
        opId: 'op_merge',
        entityKind: 'face',
        opKind: 'union',
        sourceEntityIds: ['fA', 'fB'],
        relation: 'merged',
        targetEntityIds: ['fB'],
      },
      {
        opId: 'op_del_edge',
        entityKind: 'edge',
        opKind: 'delete-face',
        sourceEntityIds: ['fB|fSide'],
        relation: 'deleted',
        targetEntityIds: [],
      },
    ],
  };
  const edgeDelRes = resolveEntityAcrossLineage(
    undefined,
    mergeThenDeleteEdgeLineage,
    'fA|fSide',
    'edge',
    { beforeBrep, afterBrep },
  );
  assert.equal(edgeDelRes.status, 'deleted');
  assert.deepEqual(edgeDelRes.targets, []);
});

test('#3673-2: splitCompositeEdgeKey / resolveEdgeAlias checks full faceB#k alias before stripping edge duplicate suffix', () => {
  const lineage = {
    version: 1,
    entries: [
      {
        opId: 'u1',
        entityKind: 'face',
        opKind: 'union',
        sourceEntityIds: ['faceB#2', 'faceC'],
        relation: 'merged',
        targetEntityIds: ['faceC'],
      },
      {
        opId: 'u2',
        entityKind: 'face',
        opKind: 'union',
        sourceEntityIds: ['faceB', 'faceD'],
        relation: 'merged',
        targetEntityIds: ['faceD'],
      },
      {
        opId: 'u3',
        entityKind: 'face',
        opKind: 'union',
        sourceEntityIds: ['faceP', 'faceQ'],
        relation: 'merged',
        targetEntityIds: ['faceQ'],
      },
    ],
  };
  const aliases = buildMergeAliasTable(lineage);
  // Exact split-face alias faceB#2 -> faceC MUST win over stripping #2 as an edge suffix!
  assert.equal(resolveEdgeAlias(aliases, 'faceA|faceB#2'), 'faceA|faceC');
  // True edge-duplicate suffix after a split-face alias is still preserved.
  assert.equal(resolveEdgeAlias(aliases, 'faceA|faceB#2#1'), 'faceA|faceC#1');
  // Unaliased face with edge duplicate suffix #2 preserves #2.
  assert.equal(resolveEdgeAlias(aliases, 'faceP|faceX#2'), 'faceQ|faceX#2');

  const cross = resolveEntityAcrossLineage(undefined, lineage, 'faceA|faceB#2', 'edge');
  assert.equal(cross.status, 'unique');
  assert.deepEqual(cross.targets, ['faceA|faceC']);
});

test('#3673-3: multi-body B-Rep with duplicate face.key ("a_top") scopes edgeKeysByBodyId without body collision', () => {
  const boxA = makeBox('bodyA', 0, 0, 10, 10, 0, 10);
  const boxB = makeBox('bodyB', 30, 0, 40, 10, 0, 10);

  // Give both bodies the exact same lexicographically-first face key "a_top" on their top faces,
  // while keeping distinct side face keys ("b_..." vs "c_...") so ef[0] is ALWAYS "a_top" on top edges!
  const renameFacesAndEdges = (brep, sidePrefix) => {
    const faceRename = new Map();
    const faces = brep.faces.map((f) => {
      const oldName = f.name ?? f.id;
      const newName = oldName.endsWith('.top') ? 'a_top' : `${sidePrefix}_${oldName}`;
      faceRename.set(oldName, newName);
      return { ...f, name: newName };
    });
    const edges = brep.edges.map((e) => {
      if (!e.name || !e.name.includes('|')) return e;
      const parts = e.name.split('|').map((p) => faceRename.get(p) ?? p).sort();
      return { ...e, name: parts.join('|') };
    });
    return { ...brep, faces, edges };
  };
  const a = renameFacesAndEdges(boxA, 'b');
  const b = renameFacesAndEdges(boxB, 'c');

  const combined = {
    format: 'barocss-brep',
    version: 0,
    lengthUnit: 'mm',
    source: { family: 'test', id: 'multi_body_dup_top' },
    bodies: [...a.bodies, ...b.bodies],
    shells: [...a.shells, ...b.shells],
    faces: [...a.faces, ...b.faces],
    loops: [...a.loops, ...b.loops],
    coedges: [...a.coedges, ...b.coedges],
    edges: [...a.edges, ...b.edges],
    vertices: [...a.vertices, ...b.vertices],
  };

  const bodyAId = a.bodies[0].id;
  const bodyBId = b.bodies[0].id;
  const edgeA = 'a_top|b_bodyA.side0';
  const edgeB = 'a_top|c_bodyB.side0';

  const sigA = captureEntitySignature(combined, edgeA, 'edge');
  const sigB = captureEntitySignature(combined, edgeB, 'edge');
  assert.ok(sigA && sigB, 'both edges touching duplicate "a_top" face key must have signatures');

  const resA = resolveEntityV3(combined, combined, edgeA, { kind: 'edge', bodyId: bodyAId, signature: sigA });
  assert.equal(resA.status, 'recovered', `expected bodyA edge to resolve under bodyAId, got ${JSON.stringify(resA)}`);
  assert.equal(resA.target, edgeA);
  assert.ok(resA.candidates.every((c) => !c.entityId.includes('c_bodyB')), 'bodyA edge pool must never include bodyB edges');

  const resB = resolveEntityV3(combined, combined, edgeB, { kind: 'edge', bodyId: bodyBId, signature: sigB });
  assert.equal(resB.status, 'recovered', `expected bodyB edge to resolve under bodyBId, got ${JSON.stringify(resB)}`);
  assert.equal(resB.target, edgeB);
  assert.ok(resB.candidates.every((c) => !c.entityId.includes('b_bodyA')), 'bodyB edge pool must never include bodyA edges');

  // Scoping edgeA to bodyB must NOT return edgeA!
  const crossScope = resolveEntityV3(combined, combined, edgeA, { kind: 'edge', bodyId: bodyBId, signature: sigA });
  assert.notEqual(crossScope.target, edgeA);

  // Also verify with explicit lineage that bodyId-scoped lookup hits method: 'lineage', status: 'unique'!
  const withLineage = {
    ...combined,
    lineage: {
      version: 1,
      entries: [
        { opId: 'op1', entityKind: 'edge', opKind: 'extrude', sourceEntityIds: [edgeA], relation: 'retained', targetEntityIds: [edgeA] },
        { opId: 'op1', entityKind: 'edge', opKind: 'extrude', sourceEntityIds: [edgeB], relation: 'retained', targetEntityIds: [edgeB] },
      ],
    },
  };
  const linA = resolveEntityV3(withLineage, withLineage, edgeA, { kind: 'edge', bodyId: bodyAId });
  assert.equal(linA.status, 'unique');
  assert.equal(linA.method, 'lineage');
  assert.equal(linA.target, edgeA);
  const linB = resolveEntityV3(withLineage, withLineage, edgeB, { kind: 'edge', bodyId: bodyBId });
  assert.equal(linB.status, 'unique');
  assert.equal(linB.method, 'lineage');
  assert.equal(linB.target, edgeB);
});

test('#3673-4: qualifySplitFaceNeighborhoods reuses WeakMap cache for identical Brep reference', () => {
  const base = makeBox('cache_base', 0, 0, 20, 10, 0, 10);
  const slot = makeBox('cache_slot', 8, -1, 12, 11, 6, 12);
  const cut = booleanAnalytic(base, slot, 'difference', { id: 'cache_slotted' });

  const first = qualifySplitFaceNeighborhoods(cut);
  const second = qualifySplitFaceNeighborhoods(cut);
  assert.strictEqual(first, second, 'repeated calls on the same Brep must hit the WeakMap cache');

  const cloneWithNewLineage = { ...cut, lineage: { version: 1, entries: [] } };
  const third = qualifySplitFaceNeighborhoods(cloneWithNewLineage);
  assert.notStrictEqual(first, third, 'distinct Brep reference must compute its own cached map');
});
