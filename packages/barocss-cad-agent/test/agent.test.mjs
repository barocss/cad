import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc } from '@barocss/cad-model/doc';
import {
  listUnifiedAgentTools,
  briefGaps,
  patchBrief,
  exportTimelineScript,
  TIMELINE_SCRIPT_SCHEMA,
} from '../src/index.ts';

test('@barocss/cad-agent exposes unified v2 tool catalog, brief gap analysis, and timeline script export', () => {
  const catalog = listUnifiedAgentTools('v2');
  assert.ok(catalog.length > 10);
  assert.ok(catalog.every((t) => typeof t.name === 'string' && t.annotations && typeof t.annotations.readOnlyHint === 'boolean'));

  const gapsBefore = briefGaps(undefined);
  assert.equal(gapsBefore.length, 3);

  const patched = patchBrief(undefined, {
    purpose: { value: 'mounting bracket', basis: 'stated', source: 'mounting bracket' },
  }, ['need a mounting bracket']);
  assert.ok(patched.brief);
  assert.equal(briefGaps(patched.brief).length, 2);

  const doc = emptyDoc();
  const exported = exportTimelineScript(doc, { format: 'json' });
  assert.equal(exported.script.schema, TIMELINE_SCRIPT_SCHEMA);
});
