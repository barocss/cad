import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PROFILE_SIMILARITY_DESCRIPTOR_VERSION,
  PROFILE_SIMILARITY_MANUFACTURING_NOTICE,
  buildActiveBracketSimilarityDoc,
  buildBuiltInProfileSimilarityCorpus,
  insertSimilarPartCopy,
  listStudioDocProfiles,
  searchStudioProfileSimilarity,
} from '../src/app/profileSimilarity';
import { evaluateDoc } from '../src/engine/evaluate';
import { encodeStudioFile, readStudioFile } from '../src/engine/container';
import { canonicalOf, revisionOf } from '../src/util/revision';

test('real 3D B-Rep corpus evaluation, read-only search invariance, mode switching, staleness, and provenance-preserving insert + Save/Open roundtrip (#215)', async () => {
  const activeDoc = buildActiveBracketSimilarityDoc();
  const corpus = buildBuiltInProfileSimilarityCorpus();

  // 1. Verify active part & every 3D corpus part evaluates cleanly to real watertight 3D B-Rep solid(s)
  const activeEval = evaluateDoc(activeDoc, 1);
  assert.equal(activeEval.ok, true, `active bracket must evaluate: ${!activeEval.ok ? activeEval.error.detail : ''}`);
  if (!activeEval.ok) return;
  assert.equal(activeEval.bodies.length, 1);
  assert.ok(activeEval.bodies[0].volume !== null, 'active bracket produces a real 3D solid volume');
  const activeVol = activeEval.bodies[0].volume!;
  // Exact 3D volume = (outerArea - pi*4^2) * 12 = (1696 + 16*pi - 16*pi) * 12 = 1696 * 12 = 20352 mm³!
  assert.ok(Math.abs(activeVol - 20352) < 1e-1, `expected exact B-Rep volume 20352 mm³, got ${activeVol}`);

  for (const item of corpus) {
    if (!item.doc) continue;
    const ev = evaluateDoc(item.doc, 1);
    assert.equal(ev.ok, true, `corpus part ${item.docId} must evaluate: ${!ev.ok ? ev.error.detail : ''}`);
    if (!ev.ok) continue;
    assert.equal(ev.bodies.length, 1, `corpus part ${item.docId} must evaluate to 1 real 3D solid`);
    assert.ok(ev.bodies[0].volume !== null && ev.bodies[0].volume > 1000, `corpus part ${item.docId} has positive 3D volume`);
  }

  // 2. Read-only search leaves activeDoc, canonicalOf, revisionOf, and history 100% unchanged
  const beforeCanonical = canonicalOf(activeDoc);
  const beforeRev = revisionOf(activeDoc);
  const profiles = listStudioDocProfiles(activeDoc);
  assert.equal(profiles.length, 1);
  assert.equal(profiles[0].holeCount, 1);

  const origSearch = searchStudioProfileSimilarity(activeDoc, corpus, {
    mode: 'original-size',
    threshold: 0.85,
  });
  assert.equal(canonicalOf(activeDoc), beforeCanonical, 'original-size search is strictly read-only');
  assert.equal(origSearch.result.status, 'ok');
  assert.equal(origSearch.result.descriptorVersion, PROFILE_SIMILARITY_DESCRIPTOR_VERSION);
  assert.equal(origSearch.result.manufacturingNotice, PROFILE_SIMILARITY_MANUFACTURING_NOTICE);

  // Original-size matches rigid rotated/reversed + exact inch equivalent (2 matches)
  assert.deepEqual(
    origSearch.result.matches.map(m => m.docId).sort(),
    ['lib-bracket-inch', 'lib-bracket-rigid'],
  );
  // Excludes open contour + unknown-unit cm contour explicitly (never confused with 0 matches)
  assert.deepEqual(
    origSearch.result.excludedEntries.map(e => e.docId).sort(),
    ['bad-open-contour', 'bad-unknown-units'],
  );

  // Shape-only adds 1.5x scaled bracket (3 matches), keeps mirror & hole variants separated!
  const shapeSearch = searchStudioProfileSimilarity(activeDoc, corpus, {
    mode: 'shape-only',
    threshold: 0.85,
  });
  assert.equal(canonicalOf(activeDoc), beforeCanonical, 'shape-only search is strictly read-only');
  assert.deepEqual(
    shapeSearch.result.matches.map(m => m.docId).sort(),
    ['lib-bracket-inch', 'lib-bracket-rigid', 'lib-bracket-scaled-150'],
  );
  const rejectedIds = new Set(shapeSearch.result.rejectedCandidates.map(r => r.docId));
  assert.ok(rejectedIds.has('doc-bracket-mirror-lh'), 'mirrored LH bracket strictly separated');
  assert.ok(rejectedIds.has('doc-bracket-hole-shifted'), 'hole-shifted bracket strictly separated');
  assert.ok(rejectedIds.has('doc-bracket-two-holes'), 'two-hole bracket strictly separated');
  assert.ok(rejectedIds.has('doc-z-stepped-decoy'), 'Z-stepped decoy strictly separated');

  // 3. Stale corpus revision withholds modified item cleanly
  const staleSearch = searchStudioProfileSimilarity(activeDoc, corpus, {
    mode: 'original-size',
    existingIndex: origSearch.index,
    currentCorpusRevisions: {
      ...origSearch.corpusRevisions,
      'lib-bracket-rigid': 'stale-modified-rev',
    },
  });
  assert.equal(staleSearch.result.status, 'stale-index');
  assert.equal(staleSearch.result.staleEntries.length, 1);
  assert.equal(staleSearch.result.staleEntries[0].docId, 'lib-bracket-rigid');
  assert.ok(!staleSearch.result.matches.some(m => m.docId === 'lib-bracket-rigid'));

  // 4. Explicit copy reuse preserves provenance, refuses stale doc revision & unverified candidate
  const match = origSearch.result.matches.find(m => m.docId === 'lib-bracket-rigid')!;
  const corpusItem = corpus.find(c => c.docId === 'lib-bracket-rigid')!;

  const staleInsert = insertSimilarPartCopy(activeDoc, corpusItem, match, {
    expectedDocRevision: 'wrong-revision-0000',
  });
  assert.equal(staleInsert.ok, false);
  if (!staleInsert.ok) assert.equal(staleInsert.code, 'SIMILARITY_STALE_REVISION');

  const unverifiedInsert = insertSimilarPartCopy(
    activeDoc,
    corpusItem,
    { ...match, verificationStatus: 'unverified', unverifiedReason: 'forced test' },
    { expectedDocRevision: beforeRev },
  );
  assert.equal(unverifiedInsert.ok, false);
  if (!unverifiedInsert.ok) assert.equal(unverifiedInsert.code, 'SIMILARITY_UNVERIFIED_CANDIDATE');

  const inserted = insertSimilarPartCopy(activeDoc, corpusItem, match, {
    expectedDocRevision: beforeRev,
  });
  assert.equal(inserted.ok, true);
  if (!inserted.ok) return;

  assert.equal(inserted.doc.instances?.length, 1);
  assert.equal(inserted.instance.part?.id, 'lib-bracket-rigid');
  assert.equal(inserted.instance.part?.rev, match.sourceRevision);
  assert.match(inserted.instance.part?.source ?? '', /origin=local-library/);
  assert.match(inserted.instance.part?.source ?? '', /license=Apache-2\.0/);
  assert.match(inserted.instance.part?.source ?? '', /confirmed=yes/);
  assert.match(inserted.instance.part?.source ?? '', /NOT_FOR_PRODUCTION/);

  // Re-evaluate combined doc (active solid + inserted 3D instance copy)
  const combinedEval = evaluateDoc(inserted.doc, 2);
  assert.equal(combinedEval.ok, true);
  if (combinedEval.ok) assert.equal(combinedEval.bodies.length, 1);
  const instEval = evaluateDoc(inserted.doc.instances![0].doc, 3);
  assert.equal(instEval.ok, true);
  if (instEval.ok) {
    assert.equal(instEval.bodies.length, 1);
    assert.ok(Math.abs(instEval.bodies[0].volume! - 20352) < 1e-1);
  }

  // 5. Save & fresh Open (.bcad binary/JSON container) preserves provenance & canonical state identically
  const savedBytes = encodeStudioFile(inserted.doc);
  const reopenedRes = await readStudioFile(savedBytes);
  assert.ok('doc' in reopenedRes, `reopen must succeed: ${'error' in reopenedRes ? reopenedRes.error : ''}`);
  if (!('doc' in reopenedRes)) return;
  assert.equal(canonicalOf(reopenedRes.doc), canonicalOf(inserted.doc));
  assert.equal(reopenedRes.doc.instances?.length, 1);
  assert.deepEqual(reopenedRes.doc.instances![0].part, inserted.instance.part);
});
