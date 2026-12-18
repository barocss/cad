import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_RUN_SCRIPT_LIMITS,
  checkRunScriptBudget,
  isReadOnlyScriptQuery,
  isRunScriptExposed,
  validateRunScriptRequest,
} from '../src/runScriptContract.ts';

describe('runScriptContract (#4792)', () => {
  it('accepts valid scripts, records read-only queries, and respects profile exposure', () => {
    assert.equal(isRunScriptExposed('core'), false);
    assert.equal(isRunScriptExposed('full'), true);
    assert.equal(isReadOnlyScriptQuery('volume'), true);
    assert.equal(isReadOnlyScriptQuery('delete_body'), false);

    const source = [
      'const v = volume(enclosure);',
      'const b = bbox(enclosure);',
      'if (v > 1000) { check = requirements_check(enclosure); }',
    ].join('\n');

    const res = validateRunScriptRequest({ source, dryRun: true, expectedRevision: 5 }, 5);
    assert.equal(res.ok, true);
    assert.equal(res.dryRun, true);
    assert.equal(res.rejection, null);
    assert.deepEqual(res.queriesUsed, ['volume', 'bbox', 'requirements_check']);

    const coreBlocked = validateRunScriptRequest({ source, profile: 'core' }, 5);
    assert.equal(coreBlocked.ok, false);
    assert.equal(coreBlocked.rejection?.code, 'profile_restricted');
    assert.equal(coreBlocked.rejection?.applied, false);
  });

  it('rejects forbidden constructs, disabled assembly scope, and revision mismatch with line numbers', () => {
    const evalRes = validateRunScriptRequest({ source: 'let x = 1;\neval("bad");' }, 3);
    assert.equal(evalRes.ok, false);
    assert.equal(evalRes.rejection?.code, 'forbidden_construct');
    assert.equal(evalRes.rejection?.line, 2);
    assert.equal(evalRes.rejection?.atomic, true);

    const asmRes = validateRunScriptRequest({ source: 'assembly.addMate(a, b);' }, 3);
    assert.equal(asmRes.ok, false);
    assert.equal(asmRes.rejection?.code, 'assembly_scope_disabled');
    assert.equal(asmRes.rejection?.line, 1);

    const asmAllowed = validateRunScriptRequest(
      { source: 'assembly.addMate(a, b);', allowAssembly: true },
      3,
    );
    assert.equal(asmAllowed.ok, true);

    const revRes = validateRunScriptRequest({ source: 'const v = volume(a);', expectedRevision: 2 }, 3);
    assert.equal(revRes.ok, false);
    assert.equal(revRes.rejection?.code, 'revision_mismatch');
  });

  it('enforces char, call, and iteration budgets', () => {
    const tooLarge = 'a'.repeat(DEFAULT_RUN_SCRIPT_LIMITS.maxChars + 1);
    const sizeRes = validateRunScriptRequest({ source: tooLarge }, 1);
    assert.equal(sizeRes.ok, false);
    assert.equal(sizeRes.rejection?.code, 'source_too_large');

    const callReject = checkRunScriptBudget(201, 10, 14);
    assert.equal(callReject?.code, 'call_limit_exceeded');
    assert.equal(callReject?.line, 14);

    const iterReject = checkRunScriptBudget(10, 2001, 22);
    assert.equal(iterReject?.code, 'iteration_limit_exceeded');
    assert.equal(iterReject?.line, 22);

    assert.equal(checkRunScriptBudget(200, 2000, 1), null);
  });
});
