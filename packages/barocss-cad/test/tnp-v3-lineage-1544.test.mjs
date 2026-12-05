// #1544: TNP v3 — geometric-signature split disambiguation, vertex topology resolution,
// geometry-fallback recovery, and lossless lineage compaction.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCadPart,
  booleanAnalytic,
  captureEntitySignature,
  resolveEntityV3,
  compactLineageTable,
  validateLineageTable,
  traceEntityLineage,
  ancestorsOfEntity,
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

test('#1544 resolveEntityV3 disambiguates split top face pieces using geometric + adjacency signature', () => {
  const base = makeBox('base', 0, 0, 20, 10, 0, 10);
  // Slot across the middle of the top face (x in [8, 12], y in [-1, 11], z in [6, 12]) splits top into left & right pieces.
  const slot = makeBox('slot', 8, -1, 12, 11, 6, 12);
  const cut = booleanAnalytic(base, slot, 'difference', { id: 'slotted' });

  const topFace = base.faces.find(f => (f.name ?? f.id).endsWith('.top'));
  assert.ok(topFace, 'base has top face');
  const topName = topFace.name ?? topFace.id;
  const origSig = captureEntitySignature(base, topName, 'face');
  assert.ok(origSig && origSig.kind === 'face');

  // Synthesize two localized pick signatures (left side x=3 vs right side x=17) on the original top face.
  const leftSig = { ...origSig, centroid: [3, 5, 10] };
  const rightSig = { ...origSig, centroid: [17, 5, 10] };

  const resLeft = resolveEntityV3(base, cut, topName, { kind: 'face', signature: leftSig });
  const resRight = resolveEntityV3(base, cut, topName, { kind: 'face', signature: rightSig });

  assert.equal(resLeft.status, 'disambiguated');
  assert.equal(resLeft.method, 'lineage+geometry');
  assert.equal(resRight.status, 'disambiguated');
  assert.equal(resRight.method, 'lineage+geometry');
  assert.notEqual(resLeft.target, resRight.target, 'left and right picks resolve to distinct split pieces');

  const resolvedLeftSig = captureEntitySignature(cut, resLeft.target, 'face');
  const resolvedRightSig = captureEntitySignature(cut, resRight.target, 'face');
  assert.ok(resolvedLeftSig.centroid[0] < 8, `left piece centroid x=${resolvedLeftSig.centroid[0]} < 8`);
  assert.ok(resolvedRightSig.centroid[0] > 12, `right piece centroid x=${resolvedRightSig.centroid[0]} > 12`);
});

test('#1544 resolveEntityV3 tracks a corner vertex across a boolean cut via incident-face topology', () => {
  const base = makeBox('vbase', 0, 0, 20, 10, 0, 10);
  const notch = makeBox('vnotch', 14, 4, 22, 12, 4, 12);
  const cut = booleanAnalytic(base, notch, 'difference', { id: 'vcut' });

  // Pick the untouched origin corner (0, 0, 0).
  const corner = base.vertices.find(v => Math.hypot(v.point[0], v.point[1], v.point[2]) < 1e-6);
  assert.ok(corner, 'origin corner exists');
  const res = resolveEntityV3(base, cut, corner.id, { kind: 'vertex' });
  assert.ok(res.status === 'unique' || res.status === 'disambiguated', `unexpected status: ${res.status}`);
  assert.equal(res.method, 'vertex-topology');
  assert.ok(res.target);
  const matchedV = cut.vertices.find(v => v.id === res.target);
  assert.ok(matchedV);
  assert.ok(Math.hypot(matchedV.point[0], matchedV.point[1], matchedV.point[2]) < 1e-6);
});

test('#1544 resolveEntityV3 recovers face via geometry-fallback when lineage is absent', () => {
  const before = makeBox('old_box', 0, 0, 10, 10, 0, 10);
  // Freshly constructed box with different id and no shared lineage table.
  const after = makeBox('rebuilt_box', 0, 0, 10, 10, 0, 10);

  const topFace = before.faces.find(f => (f.name ?? f.id).endsWith('.top'));
  const topName = topFace.name ?? topFace.id;
  const res = resolveEntityV3(before, after, topName, { kind: 'face' });
  assert.equal(res.status, 'recovered');
  assert.equal(res.method, 'geometry-fallback');
  assert.ok(res.target && res.target.endsWith('.top'), `expected rebuilt top face, got ${res.target}`);
});

test('#1544 compactLineageTable elides redundant retained entries while preserving trace & ancestor equivalence', () => {
  const table = {
    version: 1,
    entries: [
      { opId: 'op1', entityKind: 'face', opKind: 'difference', sourceEntityIds: ['f_top'], relation: 'split', targetEntityIds: ['f_top#1', 'f_top#2'] },
      { opId: 'op1', entityKind: 'face', opKind: 'difference', sourceEntityIds: ['f_bot'], relation: 'retained', targetEntityIds: ['f_bot'] },
      { opId: 'op2', entityKind: 'face', opKind: 'fillet', sourceEntityIds: ['f_top#1'], relation: 'retained', targetEntityIds: ['f_top#1'] },
      { opId: 'op2', entityKind: 'face', opKind: 'fillet', sourceEntityIds: ['f_top#2'], relation: 'retained', targetEntityIds: ['f_top#2'] },
      { opId: 'op2', entityKind: 'face', opKind: 'fillet', sourceEntityIds: ['f_bot'], relation: 'retained', targetEntityIds: ['f_bot'] },
      { opId: 'op3', entityKind: 'face', opKind: 'chamfer', sourceEntityIds: ['f_bot'], relation: 'retained', targetEntityIds: ['f_bot'] },
      { opId: 'op3', entityKind: 'face', opKind: 'chamfer', sourceEntityIds: ['f_top#2'], relation: 'modified', targetEntityIds: ['f_top#2'] },
      { opId: 'op4', entityKind: 'face', opKind: 'hole', sourceEntityIds: ['f_bot'], relation: 'retained', targetEntityIds: ['f_bot'] },
    ],
  };

  const compacted = compactLineageTable(table);
  assert.equal(validateLineageTable(compacted), null);
  assert.ok(compacted.entries.length < table.entries.length, `compacted (${compacted.entries.length}) < original (${table.entries.length})`);

  for (const id of ['f_top', 'f_bot']) {
    const tOrig = traceEntityLineage(table, id, 'face');
    const tComp = traceEntityLineage(compacted, id, 'face');
    assert.equal(tComp.status, tOrig.status);
    assert.deepEqual(tComp.targets, tOrig.targets);
  }
  for (const id of ['f_top#1', 'f_top#2', 'f_bot']) {
    assert.deepEqual(ancestorsOfEntity(compacted, id, 'face'), ancestorsOfEntity(table, id, 'face'));
  }
});
