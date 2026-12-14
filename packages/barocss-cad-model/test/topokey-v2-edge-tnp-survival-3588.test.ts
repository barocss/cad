import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluatePart, type BodyResult, type EvalResult } from '../src/engine/evaluate';
import { emptyDoc, withNode, type ModelNode, type StudioDoc } from '../src/engine/doc';
import { rematchNames } from '../src/engine/rematch';

const realEval = async (doc: StudioDoc) => evaluatePart(doc, 1);

async function firstBodyOf(doc: StudioDoc): Promise<BodyResult> {
  const res = await realEval(doc);
  assert.ok(res.ok, res.ok ? '' : res.error.title);
  assert.ok(res.bodies.length >= 1);
  return res.bodies[0];
}

/** Forces complete face/edge renumbering & strips lineage on the post-edit body to torture-test Edge TopoKey v2. */
function makeForcedEdgeRenumberEvaluator(prevDoc: StudioDoc): (doc: StudioDoc) => Promise<EvalResult | null> {
  const prevPrefixJson = JSON.stringify(prevDoc.nodes.slice(0, prevDoc.nodes.length - 1));
  return async (doc: StudioDoc) => {
    const res = await realEval(doc);
    if (!res.ok) return res;
    if (JSON.stringify(doc.nodes) === prevPrefixJson) return res;
    const bodies: BodyResult[] = res.bodies.map((b, bi) => {
      const faceNames = b.mesh.faces.map((_, fi) => `renum_b${bi}_f${fi}`);
      const faces = b.mesh.faces.map((f, fi) => ({
        ...f,
        id: faceNames[fi],
        name: faceNames[fi],
        nativeFaces: undefined,
        nativePlaneName: f.nativePlaneName ? faceNames[fi] : undefined,
      }));
      const edges = b.mesh.edges.map((e, ei) => ({
        ...e,
        names: [`renum_b${bi}_e${ei}`],
      }));
      return {
        ...b,
        lineage: undefined,
        mesh: { ...b.mesh, faces, edges },
      };
    });
    return { ...res, bodies };
  };
}

function edgeAdjacentFaceNormals(body: BodyResult, edge: BodyResult['mesh']['edges'][number]): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (const fi of edge.faces) {
    if (fi < 0) continue;
    const f = body.mesh.faces[fi];
    if (!f) continue;
    if (f.exact?.kind === 'plane') out.push([f.exact.n[0], f.exact.n[1], f.exact.n[2]]);
    else if (f.kind === 'plane') out.push([f.normal[0], f.normal[1], f.normal[2]]);
  }
  return out;
}

function isTopPlusXEdge(body: BodyResult, edge: BodyResult['mesh']['edges'][number]): boolean {
  if (!edge.straight) return false;
  const normals = edgeAdjacentFaceNormals(body, edge);
  const hasTop = normals.some(n => n[2] > 0.90);
  const hasPlusX = normals.some(n => n[0] > 0.90);
  return hasTop && hasPlusX;
}

function isTopCurvedHoleRimEdge(body: BodyResult, edge: BodyResult['mesh']['edges'][number]): boolean {
  if (edge.straight) return false;
  const hasTop = edgeAdjacentFaceNormals(body, edge).some(n => n[2] > 0.95);
  const hasCyl = edge.faces.some(fi => fi >= 0 && body.mesh.faces[fi]?.kind === 'curved');
  return hasTop && hasCyl;
}

function findEdgeName(body: BodyResult, pred: (e: BodyResult['mesh']['edges'][number]) => boolean): string {
  const edge = body.mesh.edges.find(e => e.names.length > 0 && pred(e));
  assert.ok(edge, 'expected matching edge on body');
  return edge.names[0];
}

test('#3588: 10-scenario Edge-Level TopoKey v2 TNP Survival CI regression (10/10 = 100% under BOTH real names AND forced edge renumbering)', async () => {
  type EdgeScenario = {
    readonly name: string;
    readonly build: () => Promise<{
      prev: StudioDoc;
      next: StudioDoc;
      targetNode: number;
      verifyEdge: (b: BodyResult, edgeName: string) => boolean;
    }>;
  };

  const makeEdgeModifierDoc = async (
    basePrev: StudioDoc,
    baseNext: StudioDoc,
    modifierKind: 'fillet' | 'chamfer',
    pickEdge: (b: BodyResult, e: BodyResult['mesh']['edges'][number]) => boolean,
    verifyEdge: (b: BodyResult, edgeName: string) => boolean,
  ) => {
    const b0 = await firstBodyOf(basePrev);
    const picked = findEdgeName(b0, e => pickEdge(b0, e));
    const parentIdx = basePrev.nodes.length - 1;
    const modNode: ModelNode = modifierKind === 'fillet'
      ? { kind: 'fillet', parent: { node: parentIdx, side: 'solid' }, edges: [picked], radius: 1 }
      : { kind: 'chamfer', parent: { node: parentIdx, side: 'solid' }, edges: [picked], distance: 1 };
    const prev = withNode(basePrev, modNode);
    const next = withNode(baseNext, { ...modNode, id: prev.nodes[prev.nodes.length - 1].id });
    const alignedNext: StudioDoc = {
      ...next,
      nodes: next.nodes.map((n, i) => (prev.nodes[i]?.id ? { ...n, id: prev.nodes[i].id } : n)),
    };
    return { prev, next: alignedNext, targetNode: prev.nodes.length - 1, verifyEdge };
  };

  const verifyTopPlusX = (b: BodyResult, edgeName: string): boolean =>
    b.mesh.edges.some(e => e.names.includes(edgeName) && isTopPlusXEdge(b, e));

  const verifyTopHoleRim = (b: BodyResult, edgeName: string): boolean =>
    b.mesh.edges.some(e => e.names.includes(edgeName) && isTopCurvedHoleRimEdge(b, e));

  const scenarios: EdgeScenario[] = [
    {
      name: '1. Uniform resize (20x20x10 -> 40x40x20, fillet)',
      build: () => makeEdgeModifierDoc(
        withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] }), { kind: 'extrude', sketch: 0, height: 10 }),
        withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] }), { kind: 'extrude', sketch: 0, height: 20 }),
        'fillet',
        isTopPlusXEdge,
        verifyTopPlusX,
      ),
    },
    {
      name: '2. Non-uniform stretch (20x20x10 -> 60x15x25, chamfer)',
      build: () => makeEdgeModifierDoc(
        withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] }), { kind: 'extrude', sketch: 0, height: 10 }),
        withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 15] }), { kind: 'extrude', sketch: 0, height: 25 }),
        'chamfer',
        isTopPlusXEdge,
        verifyTopPlusX,
      ),
    },
    {
      name: '3. Large translation shift (+50, +30, fillet must NOT misbind to opposite -X edge)',
      build: () => makeEdgeModifierDoc(
        withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] }), { kind: 'extrude', sketch: 0, height: 10 }),
        withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [50, 30], max: [70, 50] }), { kind: 'extrude', sketch: 0, height: 10 }),
        'fillet',
        isTopPlusXEdge,
        verifyTopPlusX,
      ),
    },
    {
      name: '4. Vertex reorder (cyclic polygon vertex shift, fillet)',
      build: () => makeEdgeModifierDoc(
        withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'polygon', points: [[0, 0], [20, 0], [20, 10], [0, 10]] }), { kind: 'extrude', sketch: 0, height: 8 }),
        withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'polygon', points: [[20, 0], [20, 10], [0, 10], [0, 0]] }), { kind: 'extrude', sketch: 0, height: 8 }),
        'fillet',
        isTopPlusXEdge,
        verifyTopPlusX,
      ),
    },
    {
      name: '5. L-notch inserted on unrelated wall (chamfer)',
      build: () => makeEdgeModifierDoc(
        withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'polygon', points: [[0, 0], [20, 0], [20, 20], [0, 20]] }), { kind: 'extrude', sketch: 0, height: 8 }),
        withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'polygon', points: [[0, 0], [20, 0], [20, 20], [10, 20], [10, 14], [0, 14]] }), { kind: 'extrude', sketch: 0, height: 8 }),
        'chamfer',
        isTopPlusXEdge,
        verifyTopPlusX,
      ),
    },
    {
      name: '6. Rounded-rect shape swap (4 -> 8 segments, fillet)',
      build: () => makeEdgeModifierDoc(
        withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 20] }), { kind: 'extrude', sketch: 0, height: 8 }),
        withNode(
          withNode(emptyDoc(), {
            kind: 'sketch',
            profile: 'loop',
            segments: [
              { kind: 'line', start: [3, 0] },
              { kind: 'arc', start: [27, 0], center: [27, 3], direction: 'ccw' },
              { kind: 'line', start: [30, 3] },
              { kind: 'arc', start: [30, 17], center: [27, 17], direction: 'ccw' },
              { kind: 'line', start: [27, 20] },
              { kind: 'arc', start: [3, 20], center: [3, 17], direction: 'ccw' },
              { kind: 'line', start: [0, 17] },
              { kind: 'arc', start: [0, 3], center: [3, 3], direction: 'ccw' },
            ],
          }),
          { kind: 'extrude', sketch: 0, height: 8 },
        ),
        'fillet',
        isTopPlusXEdge,
        verifyTopPlusX,
      ),
    },
    {
      name: '7. Shifted circular hole ((12,10) -> (22,12), curved rim fillet)',
      build: () => {
        const base = withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 20] }), { kind: 'extrude', sketch: 0, height: 8 });
        return makeEdgeModifierDoc(
          withNode(base, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [12, 10], radius: 4 }),
          withNode(base, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [22, 12], radius: 4 }),
          'fillet',
          isTopCurvedHoleRimEdge,
          verifyTopHoleRim,
        );
      },
    },
    {
      name: '8. Doubled circular hole radius (r=3 -> r=6, curved rim chamfer)',
      build: () => {
        const base = withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 20] }), { kind: 'extrude', sketch: 0, height: 8 });
        return makeEdgeModifierDoc(
          withNode(base, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [20, 10], radius: 3 }),
          withNode(base, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [20, 10], radius: 6 }),
          'chamfer',
          isTopCurvedHoleRimEdge,
          verifyTopHoleRim,
        );
      },
    },
    {
      name: '9. 5-degree side-wall draft (fillet on drafted +X/+Z top rim)',
      build: () => makeEdgeModifierDoc(
        withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 20] }), { kind: 'extrude', sketch: 0, height: 10 }),
        withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 20] }), { kind: 'extrude', sketch: 0, height: 10, draft: 5 }),
        'fillet',
        isTopPlusXEdge,
        verifyTopPlusX,
      ),
    },
    {
      name: '10. Top pocket split (rectangular pocket subtracted from top face, fillet on +X/+Z rim)',
      build: () => {
        const prevBase = withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] }), { kind: 'extrude', sketch: 0, height: 12 });
        let nextBase = withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] }), { kind: 'extrude', sketch: 0, height: 12 });
        nextBase = withNode(nextBase, { kind: 'sketch', profile: 'rectangle', min: [10, 8], max: [25, 22] });
        nextBase = withNode(nextBase, { kind: 'extrude', sketch: 2, from: 6, height: 8 });
        nextBase = withNode(nextBase, { kind: 'difference', parent: { node: 1, side: 'solid' }, tool: { node: 3, side: 'solid' } });
        return (async () => {
          const b0 = await firstBodyOf(prevBase);
          const picked = findEdgeName(b0, e => isTopPlusXEdge(b0, e));
          const prev = withNode(prevBase, { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: [picked], radius: 1 });
          const next = withNode(nextBase, {
            kind: 'fillet',
            id: prev.nodes[2].id,
            parent: { node: 4, side: 'solid' },
            edges: [picked],
            radius: 1,
          });
          return { prev, next, targetNode: 5, verifyEdge: verifyTopPlusX };
        })();
      },
    },
  ];

  let realPassed = 0;
  let renumberedPassed = 0;
  for (const sc of scenarios) {
    const { prev, next, targetNode, verifyEdge } = await sc.build();

    // Pass A: Real kernel evaluation names
    const resReal = await rematchNames(prev, next, realEval);
    assert.ok('doc' in resReal, `[REAL] ${sc.name} failed: ${'error' in resReal ? resReal.error : ''}`);
    const edgeReal = (resReal.doc.nodes[targetNode] as { edges: string[] }).edges[0];
    const postReal = await realEval({
      ...resReal.doc,
      nodes: resReal.doc.nodes.slice(0, targetNode),
      outputs: { b0: (resReal.doc.nodes[targetNode] as { parent: { node: number; side: 'solid' } }).parent },
    });
    assert.ok(postReal.ok && verifyEdge(postReal.bodies[0], edgeReal), `[REAL] ${sc.name} rematched wrong edge "${edgeReal}"`);
    realPassed++;

    // Pass B: Forced complete edge/face renumbering + stripped lineage
    const forcedEval = makeForcedEdgeRenumberEvaluator(prev);
    const resForced = await rematchNames(prev, next, forcedEval);
    assert.ok('doc' in resForced, `[FORCED-RENUMBER] ${sc.name} failed: ${'error' in resForced ? resForced.error : ''}`);
    const edgeForced = (resForced.doc.nodes[targetNode] as { edges: string[] }).edges[0];
    const postForced = await forcedEval({
      ...resForced.doc,
      nodes: resForced.doc.nodes.slice(0, targetNode),
      outputs: { b0: (resForced.doc.nodes[targetNode] as { parent: { node: number; side: 'solid' } }).parent },
    });
    assert.ok(postForced?.ok && verifyEdge(postForced.bodies[0], edgeForced), `[FORCED-RENUMBER] ${sc.name} rematched wrong edge "${edgeForced}"`);
    renumberedPassed++;
  }

  assert.equal(realPassed, 10);
  assert.equal(renumberedPassed, 10);
});

test('#3670: legacyEdgeFaceMismatch + TopoKey v2 needs-review/unrecoverable refuses instead of silently rebinding to opposite parallel edge', async () => {
  const basePrev = withNode(
    withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] }),
    { kind: 'extrude', sketch: 0, height: 10 },
  );
  const b0 = await firstBodyOf(basePrev);
  const picked = findEdgeName(b0, e => isTopPlusXEdge(b0, e));

  const filletNode: ModelNode = { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: [picked], radius: 1 };
  const prev = withNode(basePrev, filletNode);
  const baseNext = withNode(
    withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [19.5, 0], max: [39.5, 20] }),
    { kind: 'extrude', sketch: 0, height: 10 },
  );
  const nextRaw = withNode(baseNext, { ...filletNode, id: prev.nodes[2].id });
  const next: StudioDoc = {
    ...nextRaw,
    nodes: nextRaw.nodes.map((n, i) => (prev.nodes[i]?.id ? { ...n, id: prev.nodes[i].id } : n)),
  };

  // Custom evaluator: prev returns real box; next strips lineage & keeps ONLY the nearby opposite-facing
  // parallel edge (-X/-Z normals, 180° opposite to +X/+Z) so legacy matchSignature returns a single
  // string `'opp_parallel_edge'` while incident face normals mismatch (legacyEdgeFaceMismatch === true)
  // and TopoKey v2 returns needs-review / unrecoverable.
  const prevPrefixJson = JSON.stringify(prev.nodes.slice(0, 2));
  const mismatchEval = async (doc: StudioDoc): Promise<EvalResult | null> => {
    const res = await realEval(doc);
    if (!res.ok) return res;
    if (JSON.stringify(doc.nodes) === prevPrefixJson) return res;
    const origBody = res.bodies[0];
    const minusXFaceIdx = origBody.mesh.faces.findIndex(
      f => (f.exact?.kind === 'plane' ? f.exact.n[0] : f.normal[0]) < -0.9,
    );
    const minusZFaceIdx = origBody.mesh.faces.findIndex(
      f => (f.exact?.kind === 'plane' ? f.exact.n[2] : f.normal[2]) < -0.9,
    );
    assert.ok(minusXFaceIdx >= 0 && minusZFaceIdx >= 0);

    const oppFaceNames = origBody.mesh.faces.map((_, fi) => `renum_f${fi}`);
    const faces = origBody.mesh.faces.map((f, fi) => ({
      ...f,
      id: oppFaceNames[fi],
      name: oppFaceNames[fi],
      nativeFaces: undefined,
      nativePlaneName: f.nativePlaneName ? oppFaceNames[fi] : undefined,
    }));
    // Keep only one Y-parallel edge at x=19.5, z=10 (0.5mm from picked +X/+Z edge) whose incident
    // faces are -X and -Z (180° opposite normals) so matchSignature returns 'opp_parallel_edge'.
    const oppEdgeTemplate = origBody.mesh.edges.find(
      e => e.straight && Math.abs(e.a[1] - e.b[1]) > 10,
    );
    assert.ok(oppEdgeTemplate);
    const fakeOppEdge = {
      ...oppEdgeTemplate,
      a: [19.5, 0, 10] as [number, number, number],
      b: [19.5, 20, 10] as [number, number, number],
      faces: [minusXFaceIdx, minusZFaceIdx] as [number, number],
      names: ['opp_parallel_edge'],
    };

    const mutatedBody: BodyResult = {
      ...origBody,
      lineage: undefined,
      mesh: {
        ...origBody.mesh,
        faces,
        edges: [fakeOppEdge],
      },
    };
    return { ...res, bodies: [mutatedBody] };
  };

  const result = await rematchNames(prev, next, mismatchEval);
  assert.ok(
    'error' in result,
    `rematchNames must refuse when legacyEdgeFaceMismatch=true and TopoKey v2 rejects (got silent rebind: ${'changes' in result ? JSON.stringify(result.changes) : ''})`,
  );
  assert.ok(result.tnpReviewQueue && result.tnpReviewQueue.length >= 1, 'must emit tnpReviewQueue entry on refusal');
  assert.equal(result.tnpReviewQueue[0].originalRef, picked);
  assert.ok(
    result.tnpReviewQueue[0].status === 'needs-review' || result.tnpReviewQueue[0].status === 'unrecoverable',
    `expected needs-review or unrecoverable status, got ${result.tnpReviewQueue[0].status}`,
  );
});
