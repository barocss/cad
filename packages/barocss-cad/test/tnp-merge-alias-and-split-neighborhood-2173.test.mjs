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
