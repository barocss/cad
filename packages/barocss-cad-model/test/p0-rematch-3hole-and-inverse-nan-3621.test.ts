import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, rectanglePart, withNode, type StudioDoc } from '../src/engine/doc';
import { evaluateDoc, evaluatePart, partBreps } from '../src/engine/evaluate';
import { resolveDirectEditInverse } from '../src/engine/inverseEditResolver';
import { matchSignature, rematchNames, type Signature } from '../src/engine/rematch';

describe('P0 Regression Guard (#3621): 3-Hole Sibling Misbinding & InverseEditResolver NaN Prevention', () => {
  it('1. matchSignature enforces maxSingleDistanceMM even when near.length >= 2 (A=20 deleted, B=45, C=95)', () => {
    const oldA: Signature = { kind: 'curved', at: [20, 20, 5], dir: [0, 0, 1], size: 251.3, radius: 4 };
    const candidates = new Map<string, Signature>([
      ['n3.side0', { kind: 'curved', at: [45, 20, 5], dir: [0, 0, 1], size: 251.3, radius: 4 }],
      ['n4.side0', { kind: 'curved', at: [95, 20, 5], dir: [0, 0, 1], size: 251.3, radius: 4 }],
    ]);

    // Without cap, 75 >= 2 * 25 would pick n3.side0; with cap = 20 mm, it must return an array (escalate!).
    const capped = matchSignature(oldA, candidates, false, 20);
    assert.ok(Array.isArray(capped), `expected array escalation when nearest candidate exceeds cap, got ${JSON.stringify(capped)}`);
    assert.deepEqual(capped, ['n3.side0']);
  });

  it('2. rematchNames refuses to silently misbind deleted Hole A to surviving Hole B on a 3-hole plate (x=20, 45, 95)', async () => {
    const build3HolePlate = (includeHoleA: boolean, shiftX = 0): StudioDoc => {
      let d = withNode(emptyDoc(), {
        kind: 'sketch',
        profile: 'rectangle',
        min: [shiftX, 0],
        max: [120 + shiftX, 40],
      });
      d = withNode(d, { kind: 'extrude', sketch: 0, height: 10 });
      let parentNode = 1;
      if (includeHoleA) {
        d = withNode(d, {
          kind: 'hole',
          parent: { node: parentNode, side: 'solid' },
          center: [20 + shiftX, 20],
          radius: 4,
          face: 'n1.top',
        });
        parentNode = d.nodes.length - 1;
      }
      d = withNode(d, {
        kind: 'hole',
        parent: { node: parentNode, side: 'solid' },
        center: [45 + shiftX, 20],
        radius: 4,
        face: 'n1.top',
      });
      parentNode = d.nodes.length - 1;
      d = withNode(d, {
        kind: 'hole',
        parent: { node: parentNode, side: 'solid' },
        center: [95 + shiftX, 20],
        radius: 4,
        face: 'n1.top',
      });
      return d;
    };

    const prevBase = build3HolePlate(true);
    const prevEv = evaluateDoc(prevBase, 0);
    assert.equal(prevEv.ok, true);
    const holeAFace = prevEv.bodies[0].mesh.faces.find(f => f.kind === 'curved' && Math.abs(f.centroid[0] - 20) < 5);
    assert.ok(holeAFace, 'expected Hole A cylindrical wall face at x=20');
    const holeAName = holeAFace.name.split('+')[0];

    const prevDoc = withNode(prevBase, {
      kind: 'shell',
      parent: { node: 4, side: 'solid' },
      open: [holeAName],
      thickness: 1,
    });

    const shellId = prevDoc.nodes[prevDoc.nodes.length - 1].id;
    // Delete Hole A (node 2) while keeping Holes B (x=45) and C (x=95) intact!
    // Preserve the shell node's stable id so `rematchNames` pairs it with `prevDoc`, and strip lineage
    // so the test directly exercises `rematch.ts`'s `matchSignature` + sibling-ownership guard + TopoKey v2!
    const nextBase = build3HolePlate(false);
    const rawNextDoc = withNode(nextBase, {
      kind: 'shell',
      parent: { node: 3, side: 'solid' },
      open: [holeAName],
      thickness: 1,
    });
    const nextDoc: StudioDoc = {
      ...rawNextDoc,
      nodes: rawNextDoc.nodes.map((n, i) => (i === rawNextDoc.nodes.length - 1 ? { ...n, id: shellId } : n)),
    };

    const evalNoLineage = async (d: StudioDoc) => {
      const ev = await evaluatePart(d, 1);
      if (!ev.ok) return ev;
      return {
        ...ev,
        bodies: ev.bodies.map(b => ({ ...b, lineage: undefined })),
      };
    };

    const res = await rematchNames(prevDoc, nextDoc, evalNoLineage);
    assert.ok('error' in res, `deleted Hole A in 3-hole plate MUST NOT silently rebind to surviving Hole B! Got: ${JSON.stringify(res)}`);
    assert.ok('tnpReviewQueue' in res && res.tnpReviewQueue && res.tnpReviewQueue.length > 0, 'expected structured tnpReviewQueue');
    assert.ok(
      res.tnpReviewQueue.every(item => item.status === 'needs-review' || item.status === 'unrecoverable'),
      `expected needs-review/unrecoverable, never auto-healed: ${JSON.stringify(res.tnpReviewQueue)}`,
    );

    // Control check: translating the ENTIRE 3-hole plate by +50 mm without deleting Hole A still succeeds!
    const translatedBase = build3HolePlate(true, 50);
    const rawTransDoc = withNode(translatedBase, {
      kind: 'shell',
      parent: { node: 4, side: 'solid' },
      open: [holeAName],
      thickness: 1,
    });
    const translatedDoc: StudioDoc = {
      ...rawTransDoc,
      nodes: rawTransDoc.nodes.map((n, i) => (prevDoc.nodes[i]?.id ? { ...n, id: prevDoc.nodes[i].id } : n)),
    };
    const transRes = await rematchNames(prevDoc, translatedDoc, evalNoLineage);
    assert.ok(!('error' in transRes), `whole-body translation should still succeed: ${'error' in transRes ? transRes.error : ''}`);
  });

  it('3. resolveDirectEditInverse on polygon extrude side wall with { value } never emits NaN vertices', () => {
    let doc = withNode(emptyDoc(), {
      kind: 'sketch',
      profile: 'polygon',
      points: [[0, 0], [30, 0], [30, 20], [10, 30], [0, 20]],
    });
    doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 10 });
    assert.equal(evaluateDoc(doc, 0).ok, true);

    // Passing absolute `{ value: 25 }` without `delta` must refuse cleanly rather than corrupting sketch.points to [NaN, NaN]!
    assert.throws(
      () => resolveDirectEditInverse(doc, { face: 'n1.side2' }, { value: 25 } as unknown as { delta: number; value: number }),
      err => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /requires a finite signed delta/i);
        return true;
      },
    );

    // Verify original sketch points are completely finite and untouched.
    const sk = doc.nodes[0] as { points: [number, number][] };
    for (const [x, y] of sk.points) {
      assert.equal(Number.isFinite(x), true);
      assert.equal(Number.isFinite(y), true);
    }

    // Valid finite `{ delta: 5 }` still resolves to Class 1 with exact finite points.
    const okRes = resolveDirectEditInverse(doc, { face: 'n1.side2' }, { delta: 5 });
    assert.equal(okRes.classification, 'EXACT_PARAMETRIC_INVERSE');
    const updatedSk = okRes.doc.nodes[0] as { points: [number, number][] };
    for (const [x, y] of updatedSk.points) {
      assert.equal(Number.isFinite(x), true);
      assert.equal(Number.isFinite(y), true);
    }
  });

  it('4. resolveDirectEditInverse on generic rectangular sweep-curve wall & Class 3 fallback with { value } never emits NaN', () => {
    const sweepDoc: StudioDoc = {
      format: 'barocss-cad-model',
      schema: 3,
      units: 'mm',
      parameters: {},
      nextId: 2,
      nodes: [
        { id: 'n0', kind: 'sketch', profile: 'rectangle', min: [-4, -3], max: [4, 3] },
        {
          id: 'n1',
          kind: 'sweep-curve',
          sketch: 0,
          mode: 'exact',
          name: 'Curved duct',
          path: {
            degree: 2,
            knots: [0, 0, 0, 1, 1, 1],
            controlPoints: [[30, 0, 0], [30, 30, 0], [0, 30, 0]],
            weights: [1, Math.SQRT1_2, 1],
          },
        },
      ],
      outputs: { b1: { node: 1, side: 'solid' } },
    };

    // Generic wall tag (e.g. 'n1.wall') with `{ value: 12 }` expands width cleanly from 8 -> 12 without NaN!
    const ductRes = resolveDirectEditInverse(
      sweepDoc,
      { face: 'n1.wall' },
      { value: 12 } as unknown as { delta: number; value: number },
    );
    assert.equal(ductRes.classification, 'EXACT_PARAMETRIC_INVERSE');
    assert.equal(ductRes.primary.nextValue, 12);
    const updatedRect = ductRes.doc.nodes[0] as { min: [number, number]; max: [number, number] };
    assert.deepEqual(updatedRect.min, [-6, -5]);
    assert.deepEqual(updatedRect.max, [6, 5]);

    // Class 3 base-feature face with `{ value: 25 }` (omitted delta) refuses cleanly rather than emitting `distance: undefined`/NaN!
    const stockBrep = partBreps(rectanglePart(30, 20, 10))[0].brep;
    const baseDoc = withNode(emptyDoc(), { kind: 'base-feature', name: 'imported_block', brep: stockBrep });
    const baseEv = evaluateDoc(baseDoc, 0);
    assert.equal(baseEv.ok, true);
    const topFace = baseEv.bodies[0].mesh.faces.find(f => f.kind === 'plane' && f.normal[2] > 0.99);
    assert.ok(topFace);
    assert.throws(
      () => resolveDirectEditInverse(
        baseDoc,
        { face: topFace.name },
        { value: 25 } as unknown as { delta: number; value: number },
        { bodies: baseEv.bodies },
      ),
      err => err instanceof Error,
    );
  });
});
