import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { rebaseMarkdownLinks } from './llms-links.mjs';

const generator = fileURLToPath(new URL('./generate-llms.mjs', import.meta.url));
for (const base of ['/', '/cad/']) {
  test(`generate the index and all three corpora at ${base}`, t => {
    const dir = mkdtempSync(join(tmpdir(), 'llms-links-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    execFileSync(process.execPath, [generator, '--base', base, '--out-dir', dir]);
    const read = name => readFileSync(join(dir, name), 'utf8');
    const index = read('llms.txt');
    for (const route of ['llms-mcp.txt', 'llms-sdk.txt', 'llms-full.txt', 'agent/tools', 'app/']) {
      assert.ok(index.includes(`](${base}${route})`), `index should link to ${base}${route}`);
    }
    assert.ok(index.includes(`[\`cad-mcp\`](${base}agent/cli)`), 'link in the Tools summary');
    for (const [file, route] of [
      ['llms-mcp.txt', 'agent/cli'],
      ['llms-sdk.txt', 'packages/cad/robustness'],
      ['llms-full.txt', 'studio/features#machine-elements'],
    ]) {
      assert.ok(read(file).includes(`](${base}${route})`), `${file} should link to ${base}${route}`);
    }
    assert.ok(read('llms-mcp.txt').includes('"--doc", "/absolute/path/part.bcad"'));
  });
}

test('prefix only site destinations while preserving Markdown and literal commands', () => {
  const source = [
    '[`/agent/cli`](</agent/cli?q=1#tools> "CLI") ![shot](/shots/a.png)',
    '[external](https://example.org/a) [cdn](//example.org/a) [local](./a) [section](#setup)',
    '',
    '[guide]: /guide/ "Guide"',
    '',
    "Run `printf '[label](/literal)'`.",
    '',
    '~~~sh',
    "printf '[label](/literal)'",
    '~~~',
    '',
    '    echo "[label](/literal)"',
  ].join('\n');
  const expected = source.replace('</agent/', '</cad/agent/')
    .replace('](/shots/', '](/cad/shots/').replace(']: /guide/', ']: /cad/guide/');
  assert.equal(rebaseMarkdownLinks(source, '/cad'), expected);
});
