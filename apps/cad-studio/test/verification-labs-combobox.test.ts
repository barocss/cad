import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  filterVerificationLabs,
  getVerificationLabIndexInCategory,
  stepVerificationLabInCategory,
  VERIFICATION_LAB_CATEGORIES,
  VERIFICATION_LAB_ENTRIES,
} from '../src/ui/verificationLabsSearchModel';

describe('verificationLabsSearchModel', () => {
  it('scopes to the active category when query is empty and covers all 59 labs', () => {
    let total = 0;
    for (const cat of VERIFICATION_LAB_CATEGORIES) {
      const res = filterVerificationLabs('', cat.id);
      assert.equal(res.isGlobalSearch, false);
      assert.ok(res.entries.length > 0);
      assert.ok(res.entries.every((e) => e.category === cat.id));
      total += res.entries.length;
    }
    assert.equal(total, VERIFICATION_LAB_ENTRIES.length);
  });

  it('searches globally across all categories by label, id, and domain keywords', () => {
    const fdtd = filterVerificationLabs('fdtd', 'kernel');
    assert.equal(fdtd.isGlobalSearch, true);
    assert.ok(fdtd.entries.some((e) => e.id === 'ecad-mcad-harness'));

    const worm = filterVerificationLabs('worm', 'domain');
    assert.equal(worm.isGlobalSearch, true);
    assert.ok(worm.entries.some((e) => e.id === 'precision-drives'));

    const cfrpDxf = filterVerificationLabs('cfrp dxf', 'simulation');
    assert.equal(cfrpDxf.isGlobalSearch, true);
    assert.equal(cfrpDxf.entries[0]?.id, 'composite-ply-draping');

    const miss = filterVerificationLabs('zzzz-nonexistent-lab', 'domain');
    assert.equal(miss.entries.length, 0);
  });

  it('computes 1-based category index and wraps prev/next stepping cleanly', () => {
    const pos = getVerificationLabIndexInCategory('assembly-kinematics', 'domain');
    assert.equal(pos.index, 1);
    assert.ok(pos.total >= 10);

    const prev = stepVerificationLabInCategory('assembly-kinematics', 'domain', -1);
    assert.equal(prev.category, 'domain');
    assert.notEqual(prev.id, 'assembly-kinematics');

    const next = stepVerificationLabInCategory(prev.id, 'domain', 1);
    assert.equal(next.id, 'assembly-kinematics');
  });
});
