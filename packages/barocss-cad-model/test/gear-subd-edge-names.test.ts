import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep } from '@barocss/cad';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, evaluatePart, partBreps } from '../src/engine/evaluate';
import { captureSignatures } from '../src/engine/references';
import { rematchNames } from '../src/engine/rematch';
import { commandById } from '../src/app/commands';

function evalOk(doc: StudioDoc) {
  const res = evaluateDoc(doc, 1);
  assert.ok(res.ok, !res.ok ? `${res.error.title}: ${res.error.detail}` : '');
  return res;
}

function assertUniqueNamedEdges(doc: StudioDoc, expectedCount?: number) {
  const { brep } = partBreps(doc)[0];
  const names = brep.edges.map(e => e.name).filter((n): n is string => Boolean(n));
  if (expectedCount !== undefined) {
    assert.equal(brep.edges.length, expectedCount);
  }
  assert.equal(names.length, brep.edges.length, 'every edge must be named');
  assert.equal(new Set(names).size, brep.edges.length, 'edge names must be unique');
  return { brep, names };
}

test('Issue #1174: spur-gear@1 exposes deterministic edge names on partBreps and DisplayEdge.names and supports downstream chamfer/fillet', async () => {
  const gearDoc = withNode(emptyDoc(), {
    kind: 'gear',
    module: 2,
    teeth: 16,
    faceWidth: 10,
    bore: 8,
    center: [0, 0],
    generator: 'spur-gear@1',
  });

  const { names } = assertUniqueNamedEdges(gearDoc, 390);
  const { names: repeatNames } = assertUniqueNamedEdges(gearDoc, 390);
  assert.deepEqual(names, repeatNames);

  const gearEval = evalOk(gearDoc);
  assert.ok(gearEval.bodies[0].mesh.edges.length > 0);
  for (const edge of gearEval.bodies[0].mesh.edges) {
    assert.ok(edge.names.length > 0 && edge.names.every(n => n.includes('|')), `unexpected DisplayEdge name ${edge.names.join(',')}`);
  }
  const meshEdgeNames = new Set(gearEval.bodies[0].mesh.edges.flatMap(e => e.names));
  for (const sharpName of names.filter(n => /face[01]/.test(n))) {
    assert.ok(meshEdgeNames.has(sharpName), `DisplayEdge.names missing sharp edge ${sharpName}`);
  }

  const boreEdge = names.find(n => n.includes('bore#1') && n.includes('face0'));
  assert.ok(boreEdge, 'expected bore rim edge name');
  const tipEdge = names.find(n => n.includes('face0') && n.includes('tip#1'));
  assert.ok(tipEdge, 'expected tooth tip edge name');

  const chamferGear = withNode(gearDoc, {
    kind: 'chamfer',
    parent: { node: 0, side: 'solid' },
    edges: [boreEdge],
    distance: 0.4,
  });
  const chamferEval = evalOk(chamferGear);
  assert.ok(chamferEval.bodies[0].volume! < gearEval.bodies[0].volume!);
  const chamferCheck = checkBrep(partBreps(chamferGear)[0].brep, { strict: true });
  assert.equal(chamferCheck.valid, true, chamferCheck.issues.join('\n'));

  const filletBoreGear = withNode(gearDoc, {
    kind: 'fillet',
    parent: { node: 0, side: 'solid' },
    edges: [boreEdge],
    radius: 0.4,
  });
  const filletBoreEval = evalOk(filletBoreGear);
  assert.ok(filletBoreEval.bodies[0].volume! < gearEval.bodies[0].volume!);
  const filletBoreCheck = checkBrep(partBreps(filletBoreGear)[0].brep, { strict: true });
  assert.equal(filletBoreCheck.valid, true, filletBoreCheck.issues.join('\n'));

  const filletTipGear = withNode(gearDoc, {
    kind: 'fillet',
    parent: { node: 0, side: 'solid' },
    edges: [tipEdge],
    radius: 0.25,
  });
  evalOk(filletTipGear);
  assert.equal(checkBrep(partBreps(filletTipGear)[0].brep, { strict: true }).valid, true);

  // Studio interactive chamfer selection + rematch across parameter change
  const displayIdx = gearEval.bodies[0].mesh.edges.findIndex(e => e.names.includes(boreEdge));
  assert.ok(displayIdx >= 0);
  const cmd = commandById('chamfer')!;
  const ctx = {
    doc: gearDoc,
    bodies: gearEval.bodies,
    selection: { bodies: [], faces: [], edges: [{ body: 0, edge: displayIdx }] },
  };
  assert.equal(cmd.available(ctx).ok, true);
  const interactiveDoc = captureSignatures(cmd.build!(ctx, { profile: 'equal', distance: 0.35 }), gearEval.bodies);
  evalOk(interactiveDoc);

  const widerDoc: StudioDoc = {
    ...interactiveDoc,
    nodes: interactiveDoc.nodes.map((n, i) => i === 0 && n.kind === 'gear' ? { ...n, faceWidth: 12 } : n),
  };
  const rematch = await rematchNames(interactiveDoc, widerDoc, async d => evaluatePart(d, 1));
  assert.ok('doc' in rematch, 'error' in rematch ? rematch.error : 'missing doc');
  evalOk(rematch.doc);
});

test('Issue #1174: creased and flat subd bodies expose deterministic edge names and support downstream fillet and chamfer', () => {
  const s = 15;
  const creasedDoc = withNode(emptyDoc(), {
    kind: 'subd',
    name: 'creased',
    cage: {
      positions: [
        -s, -s, 0, s, -s, 0, s, s, 0, -s, s, 0,
        -s, -s, 2 * s, s, -s, 2 * s, s, s, 2 * s, -s, s, 2 * s,
      ],
      faces: [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]],
      creases: [[0, 1], [1, 2], [2, 3], [3, 0]],
    },
  });

  const { names: subdNames } = assertUniqueNamedEdges(creasedDoc, 48);
  const creasedEval = evalOk(creasedDoc);
  const creasedMeshEdges = new Set(creasedEval.bodies[0].mesh.edges.flatMap(e => e.names));
  const creasedEdge = subdNames.find(n => n.includes('cap0_0') && n.includes('cap5_1'));
  assert.ok(creasedEdge, 'expected bottom creased edge name');
  assert.ok(creasedMeshEdges.has(creasedEdge));

  const filletedCreased = withNode(creasedDoc, {
    kind: 'fillet',
    parent: { node: 0, side: 'solid' },
    edges: [creasedEdge],
    radius: 0.5,
  });
  const filletedEval = evalOk(filletedCreased);
  assert.ok(filletedEval.bodies[0].volume! > 0);
  const filletedCheck = checkBrep(partBreps(filletedCreased)[0].brep, { strict: true });
  assert.equal(filletedCheck.valid, true, filletedCheck.issues.join('\n'));

  // All-creased flat SubD box supports downstream fillet and chamfer via cad-model evaluateDoc
  const flatDoc = withNode(emptyDoc(), {
    kind: 'subd',
    name: 'flat_box',
    cage: {
      positions: [
        -s, -s, 0, s, -s, 0, s, s, 0, -s, s, 0,
        -s, -s, 2 * s, s, -s, 2 * s, s, s, 2 * s, -s, s, 2 * s,
      ],
      faces: [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]],
      creases: [
        [0, 1], [1, 2], [2, 3], [3, 0],
        [4, 5], [5, 6], [6, 7], [7, 4],
        [0, 4], [1, 5], [2, 6], [3, 7],
      ],
    },
  });
  const { names: flatNames } = assertUniqueNamedEdges(flatDoc, 12);
  const topEdges = flatNames.filter(n => n.includes('patch1|'));
  assert.equal(topEdges.length, 4);

  const flatChamferLoop = withNode(flatDoc, {
    kind: 'chamfer',
    parent: { node: 0, side: 'solid' },
    edges: topEdges,
    distance: 2,
  });
  evalOk(flatChamferLoop);
  assert.equal(checkBrep(partBreps(flatChamferLoop)[0].brep, { strict: true }).valid, true);

  const flatChamferSingle = withNode(flatDoc, {
    kind: 'chamfer',
    parent: { node: 0, side: 'solid' },
    edges: [topEdges[0]],
    distance: 2,
  });
  evalOk(flatChamferSingle);
  assert.equal(checkBrep(partBreps(flatChamferSingle)[0].brep, { strict: true }).valid, true);

  const flatFilletLoop = withNode(flatDoc, {
    kind: 'fillet',
    parent: { node: 0, side: 'solid' },
    edges: topEdges,
    radius: 2,
  });
  evalOk(flatFilletLoop);
  assert.equal(checkBrep(partBreps(flatFilletLoop)[0].brep, { strict: true }).valid, true);
});
