import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';
import { emptyDoc } from '@barocss/cad-model/doc';
import { serveMcp } from '../server/cadMcp';
import { claudeArgs, MAX_TURNS } from '../server/cliRunner';

describe('#1898 cadMcp instant handshake, claudeArgs maxTurns forwarding', () => {
  it('answers MCP initialize and tools/list immediately without blocking on initial document evaluation', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const replies: Record<string, unknown>[] = [];
    let buf = '';
    output.on('data', chunk => {
      buf += String(chunk);
      let idx: number;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line) replies.push(JSON.parse(line));
      }
    });

    const running = serveMcp(
      {
        async open() {
          return { doc: emptyDoc(), changed: false, version: 0 };
        },
        save() { return null; },
      },
      input,
      output,
    );

    const t0 = performance.now();
    input.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }) + '\n');
    input.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
    input.end();
    await running;
    const elapsedMs = performance.now() - t0;

    assert.equal(replies.length, 2);
    assert.equal(replies[0].id, 1);
    assert.equal(replies[1].id, 2);
    assert.ok(elapsedMs < 1000, `expected instant MCP handshake, got ${elapsedMs.toFixed(1)}ms`);
  });

  it('forwards custom maxTurns to claudeArgs --max-turns flag', () => {
    const defaultArgs = claudeArgs({ mcpConfig: '{}', model: 'claude-sonnet' });
    const idxDefault = defaultArgs.indexOf('--max-turns');
    assert.equal(defaultArgs[idxDefault + 1], String(MAX_TURNS));

    const customArgs = claudeArgs({ mcpConfig: '{}', model: 'claude-sonnet', maxTurns: 36 });
    const idxCustom = customArgs.indexOf('--max-turns');
    assert.equal(customArgs[idxCustom + 1], '36');
  });
});
