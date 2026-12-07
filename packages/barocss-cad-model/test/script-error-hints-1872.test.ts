import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, type StudioDoc } from '../src/engine/doc';
import { evaluatePart } from '../src/engine/evaluate';
import { dispatchTool } from '../src/chat/tools';

const evaluate = async (doc: StudioDoc) => evaluatePart(doc, 1);

test('#1872 model script provides actionable hints for bare assignment, Math.*, set_color, and outer tools', async () => {
  const cases: [string, RegExp][] = [
    ['b1 = box({w: 10, d: 10, h: 10})', /use "const b1 = \.\.\."/],
    ['const x = Math.cos(45)', /call math helpers directly without Math\./],
    ['set_color({color: "#ff0000"})', /use set_material\(\{bodies: \[\.\.\.\], color: "#rrggbb"\}\)/],
    ['propose({title: "x", ops: []})', /propose is an outer tool/],
    ['delete_feature({index: 0})', /use remove\(handle\) inside model scripts/],
    ['add_features({features: []})', /use feature\(\{kind: \.\.\.\}\) inside model scripts/],
  ];

  for (const [source, pattern] of cases) {
    const out = await dispatchTool({ doc: emptyDoc(), bodies: [] }, 'model', { source }, evaluate);
    assert.equal(out.isError, true, source);
    const parsed = JSON.parse(out.content) as { error: string };
    assert.match(parsed.error, pattern, `${source} -> ${parsed.error}`);
  }
});
