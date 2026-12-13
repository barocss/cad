import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluatePart, type BodyResult, type EvalResult } from '../src/engine/evaluate';
import { prefixDoc } from '../src/doc/graph';
import { emptyDoc, withNode, type ModelNode, type StudioDoc } from '../src/engine/doc';
import { rematchNames } from '../src/engine/rematch';

const realEval = async (doc: StudioDoc) => evaluatePart(doc, 1);

async function firstBodyOf(doc: StudioDoc): Promise<BodyResult> {
  const res = await realEval(doc);
  assert.ok(res.ok, res.ok ? '' : res.error.title);
  assert.ok(res.bodies.length >= 1);
  return res.bodies[0];
}

/** Forces complete face/edge renumbering & strips lineage on the post-edit body to torture-test TopoKey v2. */
function makeForcedRenumberEvaluator(prevDoc: StudioDoc): (doc: StudioDoc) => Promise<EvalResult | null> {
  const prevPrefixJson = JSON.stringify(prevDoc.nodes.slice(0, prevDoc.nodes.length - 1));
  return async (doc: StudioDoc) => {
    const res = await realEval(doc);
    if (!res.ok) return res;
    if (JSON.stringify(doc.nodes) === prevPrefixJson) return res;
    // Strip lineage and scramble every face & edge name on the post-edit body!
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

function findFaceName(body: BodyResult, pred: (f: BodyResult['mesh']['faces'][number]) => boolean): string {
  const f = body.mesh.faces.find(pred);
  assert.ok(f, 'expected matching face on body');
  return f.name.split('+')[0];
}

test('#3576: 10-scenario live rematchNames TNP Survival CI regression (10/10 = 100% under BOTH real kernel names AND forced face renumbering)', async () => {
  type Scenario = {
    readonly name: string;
    readonly build: () => Promise<{ prev: StudioDoc; next: StudioDoc; targetNode: number; verifyFace: (b: BodyResult, name: string) => boolean }>;
  };

  const makeShellDoc = async (
    basePrev: StudioDoc,
    baseNext: StudioDoc,
    pickFace: (b: BodyResult) => boolean,
    verifyFace: (b: BodyResult, name: string) => boolean,
  ) => {
    const b0 = await firstBodyOf(basePrev);
    const picked = findFaceName(b0, pickFace);
    const parentIdx = basePrev.nodes.length - 1;
    const shellNode: ModelNode = { kind: 'shell', parent: { node: parentIdx, side: 'solid' }, thickness: 1, open: [picked] };
    const prev = withNode(basePrev, shellNode);
    const next = withNode(baseNext, { ...shellNode, id: prev.nodes[prev.nodes.length - 1].id });
    // Align IDs of upstream nodes so rematchNames tracks the same feature across edits
    const alignedNext: StudioDoc = {
      ...next,
      nodes: next.nodes.map((n, i) => (prev.nodes[i]?.id ? { ...n, id: prev.nodes[i].id } : n)),
    };
    return { prev, next: alignedNext, targetNode: prev.nodes.length - 1, verifyFace };
  };

  const scenarios: Scenario[] = [
    {
      name: '1. Uniform resize (20x20x10 -> 40x40x20)',
      build: () => makeShellDoc(
        withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] }), { kind: 'extrude', sketch: 0, height: 10 }),
        withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 40] }), { kind: 'extrude', sketch: 0, height: 20 }),
        f => f.kind === 'plane' && f.normal[0] > 0.99,
        (b, n) => b.mesh.faces.some(f => f.name.split('+').includes(n) && f.kind === 'plane' && f.normal[0] > 0.99),
      ),
    },
    {
      name: '2. Non-uniform stretch (20x20x10 -> 60x15x25)',
      build: () => makeShellDoc(
        withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] }), { kind: 'extrude', sketch: 0, height: 10 }),
        withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 15] }), { kind: 'extrude', sketch: 0, height: 25 }),
        f => f.kind === 'plane' && f.normal[0] > 0.99,
        (b, n) => b.mesh.faces.some(f => f.name.split('+').includes(n) && f.kind === 'plane' && f.normal[0] > 0.99),
      ),
    },
    {
      name: '3. Translation shift (+50, +30)',
      build: () => makeShellDoc(
        withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] }), { kind: 'extrude', sketch: 0, height: 10 }),
        withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [50, 30], max: [70, 50] }), { kind: 'extrude', sketch: 0, height: 10 }),
        f => f.kind === 'plane' && f.normal[2] > 0.99,
        (b, n) => b.mesh.faces.some(f => f.name.split('+').includes(n) && f.kind === 'plane' && f.normal[2] > 0.99),
      ),
    },
    {
      name: '4. Vertex reorder (cyclic polygon vertex shift)',
      build: () => makeShellDoc(
        withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'polygon', points: [[0, 0], [20, 0], [20, 10], [0, 10]] }), { kind: 'extrude', sketch: 0, height: 8 }),
        withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'polygon', points: [[20, 0], [20, 10], [0, 10], [0, 0]] }), { kind: 'extrude', sketch: 0, height: 8 }),
        f => f.kind === 'plane' && f.normal[0] > 0.99,
        (b, n) => b.mesh.faces.some(f => f.name.split('+').includes(n) && f.kind === 'plane' && f.normal[0] > 0.99),
      ),
    },
    {
      name: '5. L-notch inserted on unrelated wall',
      build: () => makeShellDoc(
        withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'polygon', points: [[0, 0], [20, 0], [20, 20], [0, 20]] }), { kind: 'extrude', sketch: 0, height: 8 }),
        withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'polygon', points: [[0, 0], [20, 0], [20, 20], [10, 20], [10, 14], [0, 14]] }), { kind: 'extrude', sketch: 0, height: 8 }),
        f => f.kind === 'plane' && f.normal[0] > 0.99,
        (b, n) => b.mesh.faces.some(f => f.name.split('+').includes(n) && f.kind === 'plane' && f.normal[0] > 0.99),
      ),
    },
    {
      name: '6. Rounded-rect shape swap (4 -> 8 segments)',
      build: () => makeShellDoc(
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
        f => f.kind === 'plane' && f.normal[0] > 0.99,
        (b, n) => b.mesh.faces.some(f => f.name.split('+').includes(n) && f.kind === 'plane' && f.normal[0] > 0.99),
      ),
    },
    {
      name: '7. Shifted hole ((12,10) -> (22,12) cylindrical bore)',
      build: () => {
        const base = withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 20] }), { kind: 'extrude', sketch: 0, height: 8 });
        return makeShellDoc(
          withNode(base, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [12, 10], radius: 4 }),
          withNode(base, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [22, 12], radius: 4 }),
          f => f.kind === 'curved',
          (b, n) => b.mesh.faces.some(f => f.name.split('+').includes(n) && f.kind === 'curved'),
        );
      },
    },
    {
      name: '8. Doubled hole (R=3 -> R=6 cylindrical bore)',
      build: () => {
        const base = withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 20] }), { kind: 'extrude', sketch: 0, height: 8 });
        return makeShellDoc(
          withNode(base, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [20, 10], radius: 3 }),
          withNode(base, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [20, 10], radius: 6 }),
          f => f.kind === 'curved',
          (b, n) => b.mesh.faces.some(f => f.name.split('+').includes(n) && f.kind === 'curved' && Math.abs((f.radius ?? 0) - 6) < 0.05),
        );
      },
    },
    {
      name: '9. 5-degree side-wall draft',
      build: () => makeShellDoc(
        withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 20] }), { kind: 'extrude', sketch: 0, height: 10 }),
        withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 20] }), { kind: 'extrude', sketch: 0, height: 10, draft: 5 }),
        f => f.kind === 'plane' && f.normal[0] > 0.99,
        (b, n) => b.mesh.faces.some(f => f.name.split('+').includes(n) && f.normal[0] > Math.cos((15 * Math.PI) / 180)),
      ),
    },
    {
      name: '10. Top pocket split (hole opening added into top face)',
      build: () => {
        const base = withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 20] }), { kind: 'extrude', sketch: 0, height: 10 });
        return makeShellDoc(
          withNode(base, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [15, 10], radius: 2 }),
          withNode(base, { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [15, 10], radius: 5 }),
          f => f.kind === 'plane' && f.normal[2] > 0.99,
          (b, n) => b.mesh.faces.some(f => f.name.split('+').includes(n) && f.kind === 'plane' && f.normal[2] > 0.99),
        );
      },
    },
  ];

  let realSurvived = 0;
  let renumSurvived = 0;

  for (const sc of scenarios) {
    const { prev, next, targetNode, verifyFace } = await sc.build();

    // (A) Real kernel names + lineage
    const rmReal = await rematchNames(prev, next, realEval);
    assert.ok(!('error' in rmReal), `[Real] ${sc.name} failed: ${'error' in rmReal ? rmReal.error : ''}`);
    const afterRealBody = await firstBodyOf(prefixDoc(rmReal.doc, targetNode));
    const resolvedReal = (rmReal.doc.nodes[targetNode] as Extract<ModelNode, { kind: 'shell' }>).open[0];
    assert.ok(verifyFace(afterRealBody, resolvedReal), `[Real] ${sc.name}: wrong face "${resolvedReal}" (faces: ${afterRealBody.mesh.faces.map(f => `${f.name}:${f.kind}:${f.normal.map(x => +x.toFixed(2)).join(',')}`).join(' | ')})`);
    realSurvived++;

    // (B) Forced face/edge renumbering (lineage stripped, every face renamed renum_b0_f<i>)
    const forcedEval = makeForcedRenumberEvaluator(prev);
    const rmForced = await rematchNames(prev, next, forcedEval);
    assert.ok(!('error' in rmForced), `[Forced-Renumber] ${sc.name} failed: ${'error' in rmForced ? rmForced.error : ''}`);
    const afterForcedEval = await forcedEval(prefixDoc(rmForced.doc, targetNode));
    assert.ok(afterForcedEval?.ok);
    const resolvedForced = (rmForced.doc.nodes[targetNode] as Extract<ModelNode, { kind: 'shell' }>).open[0];
    assert.match(resolvedForced, /^renum_b0_f\d+$/);
    assert.ok(verifyFace(afterForcedEval.bodies[0], resolvedForced), `[Forced-Renumber] ${sc.name}: wrong face "${resolvedForced}"`);
    renumSurvived++;
  }

  assert.equal(realSurvived, 10, `expected 10/10 real-name survival, got ${realSurvived}/10`);
  assert.equal(renumSurvived, 10, `expected 10/10 forced-renumber survival, got ${renumSurvived}/10`);
});

test('#3576: genuine ambiguity emits structured tnpReviewQueue receipt instead of silently misbinding', async () => {
  let prev = withNode(withNode(emptyDoc(), { kind: 'sketch', profile: 'polygon', points: [[0, 0], [10, 0], [10, 10], [0, 10]] }), { kind: 'extrude', sketch: 0, height: 6 });
  const b0 = await firstBodyOf(prev);
  const corner = b0.mesh.edges.find(e => e.straight && Math.abs(e.a[0] - 10) < 1e-9 && Math.abs(e.a[1] - 10) < 1e-9)!;
  prev = withNode(prev, { kind: 'fillet', parent: { node: 1, side: 'solid' }, edges: [corner.names[0]], radius: 2 });

  // Cut corner (10, 10) symmetrically into (10, 8) and (8, 10)
  const next: StudioDoc = {
    ...prev,
    nodes: [
      { ...prev.nodes[0], kind: 'sketch', profile: 'polygon', points: [[0, 0], [10, 0], [10, 8], [8, 10], [0, 10]] },
      prev.nodes[1],
      prev.nodes[2],
    ],
  };

  const rm = await rematchNames(prev, next, realEval);
  assert.ok('error' in rm, 'symmetric ambiguity must refuse cleanly');
  assert.match(rm.error, /is now one of/);
  assert.ok(rm.tnpReviewQueue && rm.tnpReviewQueue.length === 1, 'expected structured tnpReviewQueue receipt');
  assert.equal(rm.tnpReviewQueue[0].status, 'needs-review');
  assert.equal(rm.tnpReviewQueue[0].kind, 'edge');
  assert.equal(rm.tnpReviewQueue[0].candidates.length, 2);
});
