import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { emptyDoc, withNode } from '@barocss/cad-model/doc';
import {
  BRIEF_SPEC_LIFECYCLE_TOOL_NAMES,
  BRIEF_SPEC_LIFECYCLE_TOOLS,
  handleBriefSpecLifecycleTool,
} from '../src/briefSpecLifecycle.ts';

function makeBoxDoc(height = 12) {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height });
  return doc;
}

describe('brief, requirements, and check_spec MCP lifecycle (#4447)', () => {
  it('exposes the four structured tool descriptors', () => {
    assert.deepEqual(BRIEF_SPEC_LIFECYCLE_TOOL_NAMES, [
      'brief_set',
      'brief_get',
      'requirements_set',
      'check_spec',
    ]);
    assert.equal(BRIEF_SPEC_LIFECYCLE_TOOLS.length, 4);
  });

  it('runs brief_set -> brief_get -> requirements_set -> check_spec surfacing unknowns', async () => {
    const turns = ['Make a mounting bracket from aluminium, CNC milled, height at least 10 mm.'];
    const base = makeBoxDoc(12);

    const setBrief = await handleBriefSpecLifecycleTool('brief_set', {
      doc: base,
      turns,
      fields: {
        purpose: { value: 'mounting bracket', basis: 'stated', source: 'mounting bracket' },
        process: { value: 'cnc-milling', basis: 'stated', source: 'CNC milled' },
        material: { value: 'al-6061', basis: 'assumed', why: 'aluminium specified without alloy grade' },
      },
    });
    assert.equal(setBrief.ok, true);
    if (!setBrief.ok || !('doc' in setBrief)) return;

    const getBrief = await handleBriefSpecLifecycleTool('brief_get', { doc: setBrief.doc });
    assert.equal(getBrief.ok, true);
    if (!getBrief.ok || !('gaps' in getBrief)) return;
    assert.ok(getBrief.gaps.some(g => g.field === 'material' && g.why === 'assumed'));

    const setReqs = await handleBriefSpecLifecycleTool('requirements_set', {
      doc: setBrief.doc,
      turns,
      requirements: [
        {
          id: 'REQ-H-MIN',
          source: 'height at least 10 mm',
          hard: true,
          check: { op: '>=', query: { fn: 'bbox', axis: 'z' }, value: 10 },
        },
        {
          id: 'REQ-UNKNOWN-FACE',
          source: 'hole diameter',
          hard: false,
          basis: 'assumed',
          check: { op: '==', query: { fn: 'hole_diameter', face: 'missing_face' }, value: 5 },
        },
      ],
    });
    assert.equal(setReqs.ok, true);
    if (!setReqs.ok || !('doc' in setReqs)) return;

    const checked = await handleBriefSpecLifecycleTool('check_spec', { doc: setReqs.doc });
    assert.equal(checked.ok, true);
    if (!checked.ok || !('summary' in checked)) return;
    assert.equal(checked.summary.pass, 1);
    assert.equal(checked.summary.unknown, 1);
    assert.equal(checked.unknowns[0]?.req_id, 'REQ-UNKNOWN-FACE');
  });

  it('refuses ungrounded stated quotes and overwriting stated brief fields', async () => {
    const doc = makeBoxDoc(10);
    const badQuote = await handleBriefSpecLifecycleTool('brief_set', {
      doc,
      turns: ['Make a box'],
      fields: {
        purpose: { value: 'bracket', basis: 'stated', source: 'not in transcript' },
      },
    });
    assert.equal(badQuote.ok, false);
    if (!badQuote.ok) assert.equal(badQuote.refusal.code, 'SOURCE_NOT_SAID');

    const stated = await handleBriefSpecLifecycleTool('brief_set', {
      doc,
      turns: ['Make a box'],
      fields: {
        purpose: { value: 'box', basis: 'stated', source: 'box' },
      },
    });
    assert.equal(stated.ok, true);
    if (!stated.ok || !('doc' in stated)) return;

    const overwrite = await handleBriefSpecLifecycleTool('brief_set', {
      doc: stated.doc,
      turns: ['Make a box'],
      fields: {
        purpose: { value: 'cover', basis: 'assumed', why: 'guess' },
      },
    });
    assert.equal(overwrite.ok, false);
    if (!overwrite.ok) assert.equal(overwrite.refusal.code, 'STATED_KEPT');
  });
});
