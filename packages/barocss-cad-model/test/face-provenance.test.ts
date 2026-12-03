import test from 'node:test';
import assert from 'node:assert/strict';
import { applyRemoveHistory, resolveFaceSourceFeature } from '../src/app';
import { emptyDoc, featureId, withNode, type StudioDoc } from '../src/doc';
import { evaluateDoc, type BodyResult } from '../src/engine';

function boxDoc(w = 60, d = 40, h = 20): StudioDoc {
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [-w / 2, -d / 2], max: [w / 2, d / 2] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: h });
  return doc;
}

function evalBodies(doc: StudioDoc): BodyResult[] {
  const res = evaluateDoc(doc, 1);
  assert.equal(res.ok, true, res.ok ? '' : JSON.stringify(res.error));
  return res.bodies;
}

function findFaceIndex(body: BodyResult, predicate: (name: string, kind: string | undefined) => boolean): number {
  return body.mesh.faces.findIndex(f =>
    predicate(f.name, f.kind) || (f.nativeFaces?.some(nf => predicate(nf.name, f.kind)) ?? false),
  );
}

test('resolveFaceSourceFeature: extruded box faces resolve to the extrude feature', () => {
  const doc = boxDoc(60, 40, 20);
  const bodies = evalBodies(doc);
  assert.equal(bodies.length, 1);

  const topIdx = findFaceIndex(bodies[0], name => name.includes('.top'));
  assert.ok(topIdx >= 0);
  const resolved = resolveFaceSourceFeature({ body: 0, face: topIdx }, bodies, doc);
  assert.equal(resolved?.nodeIndex, 1);
  assert.equal(resolved?.nodeKind, 'extrude');
  assert.equal(resolved?.featureId, featureId(doc.nodes, 1));
});

test('resolveFaceSourceFeature: distinguishes fillet round faces from base extrusion faces', () => {
  const base = boxDoc(60, 40, 20);
  const doc = withNode(base, {
    kind: 'fillet',
    parent: { node: 1, side: 'solid' },
    edges: ['n1.side0|n1.top'],
    radius: 3,
  });
  const bodies = evalBodies(doc);
  assert.equal(bodies.length, 1);

  const filletId = featureId(doc.nodes, 2);
  const roundIdx = findFaceIndex(bodies[0], (name, kind) =>
    name.includes(filletId + '.') || kind === 'curved',
  );
  assert.ok(roundIdx >= 0, `expected fillet face in ${bodies[0].mesh.faces.map(f => `${f.name}:${f.kind}`).join(', ')}`);
  const filletSource = resolveFaceSourceFeature({ body: 0, face: roundIdx }, bodies, doc);
  assert.equal(filletSource?.nodeIndex, 2);
  assert.equal(filletSource?.featureId, 'n2');
  assert.equal(filletSource?.nodeKind, 'fillet');

  const bottomIdx = findFaceIndex(bodies[0], name => name.includes('n1.bottom'));
  assert.ok(bottomIdx >= 0);
  const extrudeSource = resolveFaceSourceFeature({ body: 0, face: bottomIdx }, bodies, doc);
  assert.equal(extrudeSource?.nodeIndex, 1);
  assert.equal(extrudeSource?.featureId, 'n1');
  assert.equal(extrudeSource?.nodeKind, 'extrude');
});

test('resolveFaceSourceFeature: distinguishes chamfer bevel faces from base extrusion faces', () => {
  const base = boxDoc(60, 40, 20);
  const doc = withNode(base, {
    kind: 'chamfer',
    parent: { node: 1, side: 'solid' },
    edges: ['n1.side0|n1.top'],
    distance: 2,
  });
  const bodies = evalBodies(doc);
  assert.equal(bodies.length, 1);

  const bevelIdx = findFaceIndex(bodies[0], name => name.includes('n2.'));
  assert.ok(bevelIdx >= 0, `expected chamfer face in ${bodies[0].mesh.faces.map(f => f.name).join(', ')}`);
  const bevelSource = resolveFaceSourceFeature({ body: 0, face: bevelIdx }, bodies, doc);
  assert.equal(bevelSource?.nodeIndex, 2);
  assert.equal(bevelSource?.featureId, 'n2');
  assert.equal(bevelSource?.nodeKind, 'chamfer');

  const bottomIdx = findFaceIndex(bodies[0], name => name.includes('n1.bottom'));
  assert.ok(bottomIdx >= 0);
  const baseSource = resolveFaceSourceFeature({ body: 0, face: bottomIdx }, bodies, doc);
  assert.equal(baseSource?.nodeIndex, 1);
  assert.equal(baseSource?.nodeKind, 'extrude');
});

test('resolveFaceSourceFeature: resolves hole, shell, revolve, sweep, and loft faces', () => {
  // Hole
  const withHole = withNode(boxDoc(60, 40, 20), {
    kind: 'hole',
    parent: { node: 1, side: 'solid' },
    center: [0, 0],
    radius: 5,
    depth: 12,
    axis: 'z',
    side: 'max',
  });
  const holeBodies = evalBodies(withHole);
  const holeFaceIdx = findFaceIndex(holeBodies[0], (name, kind) =>
    name.includes('n2.') || (kind === 'curved' && !name.includes('n1.')),
  );
  assert.ok(holeFaceIdx >= 0);
  const holeSource = resolveFaceSourceFeature({ body: 0, face: holeFaceIdx }, holeBodies, withHole);
  assert.equal(holeSource?.nodeIndex, 2);
  assert.equal(holeSource?.nodeKind, 'hole');

  // Shell
  const withShell = withNode(boxDoc(60, 40, 20), {
    kind: 'shell',
    parent: { node: 1, side: 'solid' },
    thickness: 2,
    open: ['n1.top'],
  });
  const shellBodies = evalBodies(withShell);
  const shellFaceIdx = findFaceIndex(shellBodies[0], name => name.includes('n2.'));
  assert.ok(shellFaceIdx >= 0);
  const shellSource = resolveFaceSourceFeature({ body: 0, face: shellFaceIdx }, shellBodies, withShell);
  assert.equal(shellSource?.nodeIndex, 2);
  assert.equal(shellSource?.nodeKind, 'shell');

  // Revolve
  let revDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [10, 0], max: [20, 15] });
  revDoc = withNode(revDoc, { kind: 'revolve', sketch: 0, axis: 'y', origin: [0, 0], angle: 360 });
  const revBodies = evalBodies(revDoc);
  const revSource = resolveFaceSourceFeature({ body: 0, face: 0 }, revBodies, revDoc);
  assert.equal(revSource?.nodeIndex, 1);
  assert.equal(revSource?.nodeKind, 'revolve');

  // Loft
  let loftDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [-10, -10], max: [10, 10] });
  loftDoc = withNode(loftDoc, {
    kind: 'sketch',
    profile: 'rectangle',
    min: [-5, -5],
    max: [5, 5],
  });
  loftDoc = withNode(loftDoc, { kind: 'loft', sections: [{ sketch: 0, z: 0 }, { sketch: 1, z: 20 }] });
  const loftBodies = evalBodies(loftDoc);
  const loftSource = resolveFaceSourceFeature({ body: 0, face: 0 }, loftBodies, loftDoc);
  assert.equal(loftSource?.nodeIndex, 2);
  assert.equal(loftSource?.nodeKind, 'loft');

  // Sweep
  let sweepDoc = withNode(emptyDoc(), { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 4 });
  sweepDoc = withNode(sweepDoc, { kind: 'sweep', sketch: 0, path: [{ kind: 'straight', length: 25 }] });
  const sweepBodies = evalBodies(sweepDoc);
  const sweepSource = resolveFaceSourceFeature({ body: 0, face: 0 }, sweepBodies, sweepDoc);
  assert.equal(sweepSource?.nodeIndex, 1);
  assert.equal(sweepSource?.nodeKind, 'sweep');
});

test('resolveFaceSourceFeature: traces past downstream translate to original fillet/extrude', () => {
  const filleted = withNode(boxDoc(60, 40, 20), {
    kind: 'fillet',
    parent: { node: 1, side: 'solid' },
    edges: ['n1.side0|n1.top'],
    radius: 3,
  });
  const movedDoc = withNode(filleted, {
    kind: 'translate',
    parent: { node: 2, side: 'solid' },
    offset: [25, 0, 0],
  });
  const bodies = evalBodies(movedDoc);

  const roundIdx = findFaceIndex(bodies[0], (name, kind) =>
    name.includes('n2.') || kind === 'curved',
  );
  assert.ok(roundIdx >= 0);
  const filletSource = resolveFaceSourceFeature({ body: 0, face: roundIdx }, bodies, movedDoc);
  assert.equal(filletSource?.nodeIndex, 2);
  assert.equal(filletSource?.nodeKind, 'fillet');

  const bottomIdx = findFaceIndex(bodies[0], name => name.includes('n1.bottom'));
  assert.ok(bottomIdx >= 0);
  const extrudeSource = resolveFaceSourceFeature({ body: 0, face: bottomIdx }, bodies, movedDoc);
  assert.equal(extrudeSource?.nodeIndex, 1);
  assert.equal(extrudeSource?.nodeKind, 'extrude');
});

test('resolveFaceSourceFeature: returns null for non-editable base-feature, import, and mesh faces', () => {
  const sourceDoc = boxDoc(50, 30, 15);
  const sourceBodies = evalBodies(sourceDoc);
  const frozenDoc = applyRemoveHistory(sourceDoc, sourceBodies, 0);
  assert.equal(frozenDoc.nodes[0].kind, 'base-feature');
  const frozenBodies = evalBodies(frozenDoc);
  assert.equal(resolveFaceSourceFeature({ body: 0, face: 0 }, frozenBodies, frozenDoc), null);

  const meshOnly = withNode(emptyDoc(), {
    kind: 'mesh',
    name: 'mesh-part',
    unit: 'mm',
    positions: [0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10],
    indices: [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3],
  });
  const meshBodies = evalBodies(meshOnly);
  assert.equal(resolveFaceSourceFeature({ body: 0, face: 0 }, meshBodies, meshOnly), null);

  const impOnly = withNode(emptyDoc(), { kind: 'import', name: 'step-part', step: '' });
  assert.equal(resolveFaceSourceFeature({ body: 0, face: 0 }, meshBodies, impOnly), null);
});

test('resolveFaceSourceFeature: respects rollback marker and synthetic lineage entries', () => {
  const doc = withNode(boxDoc(60, 40, 20), {
    kind: 'fillet',
    parent: { node: 1, side: 'solid' },
    edges: ['n1.side0|n1.top'],
    radius: 3,
  });
  const bodies = evalBodies(doc);
  const roundIdx = findFaceIndex(bodies[0], name => name.includes('n2.'));
  assert.ok(roundIdx >= 0);
  assert.equal(resolveFaceSourceFeature({ body: 0, face: roundIdx }, bodies, doc, 2), null);

  const syntheticBodies: BodyResult[] = [{
    key: 'n1.solid',
    ref: { node: 2, side: 'solid' },
    family: 'native',
    innerShells: 0,
    volume: 48000,
    mass: 129.6,
    mesh: {
      positions: new Float64Array(),
      normals: new Float32Array(),
      faceOfVertex: new Float32Array(),
      indices: new Uint32Array(),
      bounds: { min: [0, 0, 0], max: [60, 40, 20] },
      edgeLines: new Float32Array(),
      edgeOfSegment: new Float32Array(),
      edges: [],
      faces: [{
        index: 0,
        id: 'f0',
        name: 'custom_face_0',
        kind: 'curved',
        normal: [1, 0, 0],
        centroid: [30, 0, 20],
        area: 12,
      }],
    },
    lineage: {
      version: 1,
      entries: [{
        opId: 'n2',
        opKind: 'fillet',
        relation: 'generated',
        entityKind: 'face',
        sourceEntityIds: ['n1.top#n1.side0'],
        targetEntityIds: ['custom_face_0'],
      }],
    },
  }];
  assert.deepEqual(resolveFaceSourceFeature({ body: 0, face: 0 }, syntheticBodies, doc), {
    nodeIndex: 2,
    featureId: 'n2',
    nodeKind: 'fillet',
    matchedFaceName: 'custom_face_0',
    strategy: 'lineage',
  });
});
