import test from 'node:test';
import assert from 'node:assert/strict';
import { contentKey, evaluationKey } from '../src/engine/evalMemo';
import { emptyDoc, rectanglePart, withNode, type ModelNode, type StudioDoc } from '../src/engine/doc';
import { resolveShopTree, provenanceOfTree } from '../src/engine/shopRows';
import { evaluatedPart } from '../src/engine/wireDoc';
import { bearingDependencyKey } from '../src/engine/bearingContext';

function refContentKey(doc: StudioDoc): string {
  doc = resolveShopTree(doc);
  const rows = doc.frames?.sections?.length ? `\u0002${JSON.stringify(doc.frames.sections)}` : '';
  const welds = doc.frames?.welds?.length ? `\u0003${JSON.stringify(doc.frames.welds)}` : '';
  const ownership = doc.frames?.beadOwnership !== undefined ? `\u0004${JSON.stringify(doc.frames.beadOwnership)}` : '';
  return `${doc.nodes.map(n => JSON.stringify(n)).join('\u0001')}\u0002${JSON.stringify(doc.parameters ?? null)}${rows}${welds}${ownership}\u0005${JSON.stringify({ fits: doc.fits, bearings: doc.bearings, orings: doc.orings, rings: doc.rings, drives: doc.drives, connectors: doc.connectors, fastenerSizes: doc.fastenerSizes, castingRules: doc.castingRules, mounts: doc.mounts })}${bearingDependencyKey(doc) ?? ''}`;
}

function refEvaluationKey(doc: StudioDoc): string {
  const part = evaluatedPart(doc);
  return `${doc.nodes.map(n => JSON.stringify(n)).join('\u0001')}\u0002${JSON.stringify({ ...part, nodes: [], shopRows: provenanceOfTree(doc), bearingDependencies: bearingDependencyKey(part) })}`;
}

function makeRichDoc(): StudioDoc {
  const base = withNode(rectanglePart(80, 60, 12), { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [20, 20], radius: 4 });
  return {
    ...base,
    parameters: { width: 80, height: 60, thickness: 12 },
    frames: {
      version: 1,
      sections: [{ id: 's1', section: { kind: 'rect-tube', width: 40, height: 40, wall: 3, outerRadius: 2 }, estimate: true }],
      welds: [{ joint: 'j1', size: 3 }],
      beadOwnership: { owner: 'a' } as unknown as NonNullable<StudioDoc['frames']>['beadOwnership'],
    },
    fits: { version: 1, tables: [{ id: 'f1', source: 'custom', rows: [{ class: 'H7', min: 10, max: 18, lower: 0, upper: 0.018 }] }], faces: [] } as unknown as StudioDoc['fits'],
    bearings: { version: 1, rows: [{ id: 'b1' }] } as unknown as StudioDoc['bearings'],
    orings: { version: 1, rows: [{ id: 'o1' }] } as unknown as StudioDoc['orings'],
    rings: { version: 1, rows: [{ id: 'r1' }] } as unknown as StudioDoc['rings'],
    drives: { version: 1, rows: [{ id: 'd1' }] } as unknown as StudioDoc['drives'],
    connectors: { version: 1, rows: [{ id: 'c1' }] } as unknown as StudioDoc['connectors'],
    fastenerSizes: { version: 1, rows: [{ id: 'M6' }] } as unknown as StudioDoc['fastenerSizes'],
    castingRules: { version: 1, rows: [{ id: 'cr1' }] } as unknown as StudioDoc['castingRules'],
    mounts: { version: 1, rows: [{ id: 'm1' }] } as unknown as StudioDoc['mounts'],
  };
}

test('contentKey and evaluationKey match uncached reference byte-for-byte across doc shapes', () => {
  const empty = emptyDoc();
  const rich = makeRichDoc();
  const partial: StudioDoc = { ...rectanglePart(30, 20, 5), parameters: { a: 1 }, mounts: rich.mounts };
  const assembly: StudioDoc = {
    ...rich,
    instances: [{ id: 'p1', name: 'Child', doc: rectanglePart(20, 10, 4), position: [10, 0, 0], rotation: [0, 0, 0] }],
  };
  for (const doc of [empty, rich, partial, assembly]) {
    assert.equal(contentKey(doc), refContentKey(doc));
    assert.equal(evaluationKey(doc), refEvaluationKey(doc));
    // Repeated lookups hit WeakMap cache with identical output.
    assert.equal(contentKey(doc), refContentKey(doc));
    assert.equal(evaluationKey(doc), refEvaluationKey(doc));
    // Cloned documents (fresh object references, identical content) produce identical keys.
    const cloned = structuredClone(doc);
    assert.equal(contentKey(cloned), contentKey(doc));
    assert.equal(evaluationKey(cloned), evaluationKey(doc));
  }
});

test('replacing any cached subtree reference invalidates contentKey and evaluationKey', () => {
  const rich = makeRichDoc();
  const baseContent = contentKey(rich);
  const baseEval = evaluationKey(rich);

  // Render-only shallow copy keeps both keys identical.
  const renderEdited = { ...rich, render: { preset: 'studio' } } as unknown as StudioDoc;
  assert.equal(contentKey(renderEdited), baseContent);
  assert.equal(evaluationKey(renderEdited), baseEval);

  // Replacing parameters invalidates both.
  const paramEdited: StudioDoc = { ...rich, parameters: { ...rich.parameters, width: 90 } };
  assert.notEqual(contentKey(paramEdited), baseContent);
  assert.notEqual(evaluationKey(paramEdited), baseEval);
  assert.equal(contentKey(paramEdited), refContentKey(paramEdited));
  assert.equal(evaluationKey(paramEdited), refEvaluationKey(paramEdited));

  // Replacing frames.sections, frames.welds, frames.beadOwnership invalidates both.
  const sectionEdited: StudioDoc = {
    ...rich,
    frames: { ...rich.frames!, sections: [{ id: 's1', section: { kind: 'rect-tube', width: 50, height: 40, wall: 3, outerRadius: 2 }, estimate: true }] },
  };
  const weldEdited: StudioDoc = { ...rich, frames: { ...rich.frames!, welds: [{ joint: 'j1', size: 4 }] } };
  const ownershipEdited: StudioDoc = { ...rich, frames: { ...rich.frames!, beadOwnership: { owner: 'b' } as unknown as NonNullable<StudioDoc['frames']>['beadOwnership'] } };
  for (const edited of [sectionEdited, weldEdited, ownershipEdited]) {
    assert.notEqual(contentKey(edited), baseContent);
    assert.notEqual(evaluationKey(edited), baseEval);
    assert.equal(contentKey(edited), refContentKey(edited));
    assert.equal(evaluationKey(edited), refEvaluationKey(edited));
  }

  // Replacing each of the 9 catalogues invalidates contentKey (and matches reference).
  const catalogues = ['fits', 'bearings', 'orings', 'rings', 'drives', 'connectors', 'fastenerSizes', 'castingRules', 'mounts'] as const;
  for (const field of catalogues) {
    const edited = { ...rich, [field]: undefined } as StudioDoc;
    assert.notEqual(contentKey(edited), baseContent, `clearing ${field} must change contentKey`);
    assert.equal(contentKey(edited), refContentKey(edited), `clearing ${field} must match reference`);
    assert.equal(evaluationKey(edited), refEvaluationKey(edited), `clearing ${field} must match evaluationKey reference`);
  }
});

test('throwing bearingDependencyKey is never cached as a valid key', () => {
  const broken = withNode(rectanglePart(20, 20, 5), { kind: 'bearing', housingRef: { part: 'missing', body: 'b1' }, row: '608', seat: { face: 'n1.side0' } } as unknown as ModelNode);
  assert.throws(() => contentKey(broken));
  assert.throws(() => contentKey(broken));
  assert.throws(() => evaluationKey(broken));
  assert.throws(() => evaluationKey(broken));
});
