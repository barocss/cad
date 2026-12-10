import assert from 'node:assert/strict';
import test from 'node:test';
import { starterDoc } from '@barocss/cad-model/doc';
import { evaluateDoc } from '@barocss/cad-model/engine';
import {
  DERIVED_MIRROR_OPTIONS,
  DERIVED_SCALE_PRESETS,
  readDerivedLinkStatuses,
  runBreakDerivedLink,
  runDeriveFromMaster,
  runSyncDerivedLink,
  summarizeDerivedLinkTransform,
} from '../src/ui/derivedPartPanelModel';

test('DerivedPartPanel model derives mirrored/scaled child part, inspects status, syncs & breaks link cleanly', () => {
  assert.equal(DERIVED_MIRROR_OPTIONS.length, 4);
  assert.ok(DERIVED_SCALE_PRESETS.includes(1.02));

  const master = starterDoc();
  const res = runDeriveFromMaster(master, {
    masterId: 'master_1',
    masterLabel: 'Bracket Master',
    mirror: 'yz',
    scale: 1.02,
    translateX: 0,
    includeParameters: true,
    insertIntoCurrent: false,
  });

  assert.equal(res.doc.derivedLinks?.length, 1);
  assert.equal(res.link.masterId, 'master_1');
  assert.ok(summarizeDerivedLinkTransform(res.link).includes('Mirror YZ'));
  assert.ok(summarizeDerivedLinkTransform(res.link).includes('1.02×'));

  // Derived child evaluates cleanly with ~1.02^3 volume scaling
  const masterEval = evaluateDoc(master, 1, 6, false);
  const childEval = evaluateDoc(res.doc, 2, 6, false);
  assert.equal(masterEval.ok, true);
  assert.equal(childEval.ok, true);
  if (masterEval.ok && childEval.ok) {
    const ratio = (childEval.bodies[0].volume ?? 0) / (masterEval.bodies[0].volume ?? 1);
    assert.ok(Math.abs(ratio - Math.pow(1.02, 3)) < 0.01, `expected ~1.0612 volume ratio, got ${ratio}`);
  }

  // Link status is up-to-date against master snapshot
  const statuses = readDerivedLinkStatuses(res.doc, { master_1: master });
  assert.equal(statuses.length, 1);
  assert.equal(statuses[0].status, 'up-to-date');

  // Sync returns unchanged when master hasn't changed
  const synced = runSyncDerivedLink(res.doc, master, res.link.id);
  assert.equal(synced.changed, false);

  // Break link preserves geometry while removing derivedLinks metadata
  const broken = runBreakDerivedLink(res.doc, res.link.id);
  assert.equal(broken.derivedLinks, undefined);
  const brokenEval = evaluateDoc(broken, 3, 6, false);
  assert.equal(brokenEval.ok, true);
});
