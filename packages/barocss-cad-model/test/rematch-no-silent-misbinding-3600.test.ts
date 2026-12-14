import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluatePart, type BodyResult } from '../src/engine/evaluate';
import { emptyDoc, withNode, type StudioDoc } from '../src/engine/doc';
import { matchSignature, rematchNames, resolveTopoKeyV2OnBodies, type Signature } from '../src/engine/rematch';

const realEval = async (doc: StudioDoc) => evaluatePart(doc, 1);

function makePlateWithHoles(
  min: readonly [number, number],
  max: readonly [number, number],
  holes: readonly (readonly [number, number, number])[],
): StudioDoc {
  let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [min[0], min[1]], max: [max[0], max[1]] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
  let parentNode = 1;
  for (let i = 0; i < holes.length; i++) {
    const [cx, cy, r] = holes[i];
    doc = withNode(doc, { kind: 'hole', parent: { node: parentNode, side: 'solid' }, center: [cx, cy], radius: r });
    parentNode = doc.nodes.length - 1;
  }
  return doc;
}

test('#3600 (1): matchSignature enforces single-candidate distance cap while preserving close matches', () => {
  const oldHole: Signature = { kind: 'curved', at: [25, 30, 5], dir: null, size: 314.16, radius: 5 };
  const closeHole: Signature = { kind: 'curved', at: [40, 30, 5], dir: null, size: 314.16, radius: 5 };
  const distantHole: Signature = { kind: 'curved', at: [75, 30, 5], dir: null, size: 314.16, radius: 5 };

  // Within distance cap (15 mm <= 29 mm): returns matched name directly.
  assert.equal(
    matchSignature(oldHole, new Map([['n3.hole.wall#2', closeHole]]), false, 29),
    'n3.hole.wall#2',
  );

  // Beyond distance cap (50 mm > 29 mm): refuses blind single-candidate auto-bind and returns array for escalation.
  const farResult = matchSignature(oldHole, new Map([['n4.hole.wall', distantHole]]), false, 29);
  assert.ok(Array.isArray(farResult), `expected array refusal for distant lone candidate, got ${JSON.stringify(farResult)}`);
  assert.deepEqual(farResult, ['n4.hole.wall']);
});

test('#3600 (2): live 2-hole plate deletion blocks silent misbinding of hole A onto hole B, while whole-body translation still auto-heals', async () => {
  const baseTwoHoles = makePlateWithHoles([0, 0], [100, 60], [[25, 30, 5], [75, 30, 5]]);
  const onlyHoleB = makePlateWithHoles([0, 0], [100, 60], [[75, 30, 5]]);

  const evalBefore = await realEval(baseTwoHoles);
  const evalAfter = await realEval(onlyHoleB);
  assert.equal(evalBefore.ok, true);
  assert.equal(evalAfter.ok, true);

  const bodyBefore: BodyResult = evalBefore.bodies[0];
  const bodyAfter: BodyResult = evalAfter.bodies[0];
  const holeAFace = bodyBefore.mesh.faces.find(f => f.kind === 'curved' && Math.abs(f.centroid[0] - 25) < 6);
  assert.ok(holeAFace, 'expected cylindrical wall for hole A at x=25');
  const holeAName = holeAFace.name.split('+')[0];

  // Direct TopoKey v2 check on live BodyResult meshes: must NOT auto-heal hole A onto hole B!
  const receipt = resolveTopoKeyV2OnBodies(bodyBefore, bodyAfter, holeAName, false);
  assert.ok(receipt, 'expected TopoKey v2 receipt');
  assert.notEqual(receipt.status, 'auto-healed', `hole A must NOT silently auto-heal onto distant hole B: ${JSON.stringify(receipt)}`);
  assert.equal(receipt.status, 'needs-review');

  // Whole-body translation (+50 mm in X) on a 1-hole plate with forced renumbering & stripped lineage:
  // exceeds legacy Euclidean cap (50 mm > 29 mm), escalates to TopoKey v2 where relativeCentroid is unchanged (relDist = 0), and still auto-heals!
  const prevBase = makePlateWithHoles([0, 0], [100, 60], [[25, 30, 5]]);
  const prevEval = await realEval(prevBase);
  assert.equal(prevEval.ok, true);
  const prevHoleFace = prevEval.bodies[0].mesh.faces.find(f => f.kind === 'curved' && Math.abs(f.centroid[0] - 25) < 6);
  assert.ok(prevHoleFace);
  const prevHoleName = prevHoleFace.name.split('+')[0];

  const prevDoc = withNode(prevBase, {
    kind: 'shell',
    parent: { node: prevBase.nodes.length - 1, side: 'solid' },
    open: [prevHoleName],
    thickness: 1,
  });
  const nextBase = makePlateWithHoles([50, 0], [150, 60], [[75, 30, 5]]);
  const rawNextDoc = withNode(nextBase, {
    kind: 'shell',
    parent: { node: nextBase.nodes.length - 1, side: 'solid' },
    open: [prevHoleName],
    thickness: 1,
  });
  const nextDoc: StudioDoc = {
    ...rawNextDoc,
    nodes: rawNextDoc.nodes.map((n, i) => (prevDoc.nodes[i]?.id ? { ...n, id: prevDoc.nodes[i].id } : n)),
  };

  const prevPrefixJson = JSON.stringify(prevDoc.nodes.slice(0, prevDoc.nodes.length - 1));
  const movedRematch = await rematchNames(prevDoc, nextDoc, async doc => {
    const res = await realEval(doc);
    if (!res.ok || JSON.stringify(doc.nodes) === prevPrefixJson) return res;
    return {
      ...res,
      bodies: res.bodies.map((b, bi) => ({
        ...b,
        lineage: undefined,
        mesh: {
          ...b.mesh,
          faces: b.mesh.faces.map((f, fi) => ({
            ...f,
            id: `renum_b${bi}_f${fi}`,
            name: `renum_b${bi}_f${fi}`,
            nativeFaces: undefined,
            nativePlaneName: f.nativePlaneName ? `renum_b${bi}_f${fi}` : undefined,
          })),
        },
      })),
    };
  });
  assert.ok('doc' in movedRematch, `expected whole-body translated hole to auto-heal via TopoKey v2, got: ${JSON.stringify(movedRematch)}`);
});
