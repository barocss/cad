import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, rectanglePart, withNode, type SectionView, type StudioDoc } from '../src/engine/doc';
import { meshNodeBlobs } from '../src/engine/blobs';
import { encodeStudioFile, isContainer, readStudioFile } from '../src/engine/container';
import { readStudioDoc } from '../src/engine/migrate';
import { evaluatedPart } from '../src/engine/wireDoc';
import { revisionOf } from '../src/util/revision';
import {
  allocateSectionViewId,
  checkDocumentSectionViews,
  checkSectionViews,
  MAX_SECTION_VIEWS,
  withSectionViews,
} from '../src/engine/sectionViews';

const viewA = (): SectionView => ({
  id: 'section-1',
  name: 'Mid X cut',
  mode: 'plane',
  planes: [{ normal: [1, 0, 0], offset: 20, axis: 'x' }],
  active: true,
  showHatch: true,
});

const viewB = (): SectionView => ({
  id: 'section-2',
  name: 'Oblique corner',
  mode: 'cutout',
  planes: [
    { normal: [Math.SQRT1_2, Math.SQRT1_2, 0], offset: 15, face: 'n0.side1' },
    { normal: [0, 0, -1], offset: -10, axis: 'z' },
  ],
  showHatch: false,
});

test('persisted sectionViews round-trip through schema 3/4 JSON and BCADPACK without altering geometry or revision', async () => {
  const base = rectanglePart(40, 20, 10);
  const views = [viewA(), viewB()];
  const withViews = withSectionViews(base, views);

  assert.deepEqual(withViews.sectionViews, views);
  assert.equal(revisionOf(withViews), revisionOf(base));
  // WireDoc strips display-only sectionViews so geometry authority never sees it.
  assert.equal('sectionViews' in evaluatedPart(withViews), false);

  const json = JSON.stringify(withViews);
  const parsed = readStudioDoc(json);
  assert.ok(!('error' in parsed), 'error' in parsed ? parsed.error : '');
  assert.deepEqual(parsed.doc.sectionViews, views);

  // BCADPACK binary container round-trip (mesh blob present)
  const mesh = await meshNodeBlobs({ kind: 'mesh' as const, name: 'triangle', unit: 'mm', representation: 'facets' as const }, [0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2]);
  const containerDoc: StudioDoc = withSectionViews(withNode(emptyDoc(), mesh), views);
  const packed = encodeStudioFile(containerDoc);
  assert.ok(isContainer(packed));
  const unpacked = await readStudioFile(packed);
  assert.ok(!('error' in unpacked), 'error' in unpacked ? unpacked.error : '');
  assert.deepEqual(unpacked.doc.sectionViews, views);
});

test('withSectionViews omits field when cleared, copies defensively, allocates unique IDs, and normalizes -0', () => {
  const base = rectanglePart(10, 10, 10);
  assert.equal('sectionViews' in base, false);

  const input: SectionView = {
    id: 'section-1',
    name: 'Neg zero test',
    mode: 'plane',
    planes: [{ normal: [-0, 0, 1], offset: -0, axis: 'z' }],
    active: true,
  };
  const updated = withSectionViews(base, [input]);
  input.planes[0].offset = 999;
  assert.equal(updated.sectionViews![0].planes[0].offset, 0);
  assert.equal(Object.is(updated.sectionViews![0].planes[0].normal[0], 0), true);
  assert.equal(Object.is(updated.sectionViews![0].planes[0].offset, 0), true);

  assert.equal(allocateSectionViewId(updated.sectionViews!), 'section-2');
  const cleared = withSectionViews(updated, []);
  assert.equal('sectionViews' in cleared, false);
});

test('corrupted or unsupported sectionViews fail closed on read and encode without defaults or coercion', async () => {
  const valid = viewA();
  const tooMany = Array.from({ length: MAX_SECTION_VIEWS + 1 }, (_, i) => ({
    ...valid,
    id: `section-${i + 1}`,
    name: `View ${i + 1}`,
  }));
  const badCases: unknown[] = [
    'not-an-array',
    tooMany,
    [{ ...valid, id: ' section-1 ' }],
    [{ ...valid, name: '' }],
    [valid, { ...valid, name: 'Duplicate id' }],
    [{ ...valid, mode: 'invalid-mode' }],
    [{ ...valid, planes: [] }],
    [{ ...valid, planes: [{ normal: [0, 0, 0], offset: 1 }] }],
    [{ ...valid, planes: [{ normal: [1, 0, 0], offset: Number.NaN }] }],
    [{ ...valid, planes: [{ normal: [1, 0, 0], offset: 5, axis: 'w' }] }],
    [{ ...valid, active: 'yes' }],
    [{ ...valid, showHatch: 1 }],
    [{ ...valid, extra: true }],
  ];
  for (const bad of badCases) {
    const problems = checkSectionViews(bad);
    assert.ok(problems.length > 0 && problems[0].code === 'SECTION_VIEW_INPUT', `expected fail-closed refusal for ${JSON.stringify(bad)}`);
    const rawDoc = { ...emptyDoc(), sectionViews: bad };
    const readRes = readStudioDoc(JSON.stringify(rawDoc));
    assert.ok('error' in readRes && readRes.error.includes('[SECTION_VIEW_INPUT]'));
    assert.throws(() => encodeStudioFile(rawDoc as unknown as StudioDoc), /\[SECTION_VIEW_INPUT\]/);
  }
});

test('nested instance and pendingPart sectionViews are validated and preserved on read', () => {
  const partWithViews = withSectionViews(rectanglePart(10, 10, 10), [viewA()]);
  const doc: StudioDoc = {
    ...emptyDoc(),
    instances: [{ id: 'i1', name: 'Pin', doc: partWithViews, position: [0, 0, 0], rotation: [0, 0, 0] }],
    pendingParts: { p1: { doc: partWithViews, rev: 'A', name: 'Pending' } },
  };
  assert.deepEqual(checkDocumentSectionViews(doc), []);
  const readOk = readStudioDoc(JSON.stringify(doc));
  assert.ok(!('error' in readOk));
  assert.deepEqual(readOk.doc.instances![0].doc.sectionViews, [viewA()]);
  assert.deepEqual(readOk.doc.pendingParts!.p1.doc.sectionViews, [viewA()]);

  const badInstDoc = {
    ...doc,
    instances: [{ ...doc.instances![0], doc: { ...partWithViews, sectionViews: [{ ...viewA(), planes: [] }] } }],
  };
  const readBad = readStudioDoc(JSON.stringify(badInstDoc));
  assert.ok('error' in readBad && readBad.error.includes('instances[0].doc.sectionViews[0]'));
});
