import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CliRefusalError, STRUCTURED_MCP_TOOLS, writeAtomicBytes } from '../src/index.ts';

test('QA hardening: disk-writing MCP tools declare readOnlyHint=false', () => {
  for (const name of ['render_preview', 'export_script', 'compare_picture']) {
    const tool = STRUCTURED_MCP_TOOLS.find(t => t.name === name);
    assert.ok(tool, `expected tool "${name}" in STRUCTURED_MCP_TOOLS`);
    assert.equal(
      tool.annotations?.readOnlyHint,
      false,
      `disk-writing tool "${name}" must declare readOnlyHint: false`,
    );
  }
});

test('QA hardening: writeAtomicBytes writes safely via exclusive temp file and refuses symlink targets', () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-atomic-write-492-'));
  try {
    const target = join(dir, 'normal.txt');
    const written = writeAtomicBytes(target, 'hello-atomic');
    assert.equal(written.bytes, 12);
    assert.equal(readFileSync(target, 'utf8'), 'hello-atomic');

    const outside = join(dir, 'victim.txt');
    writeFileSync(outside, 'original', 'utf8');
    const link = join(dir, 'link.txt');
    symlinkSync(outside, link);

    assert.throws(
      () => writeAtomicBytes(link, 'overwritten'),
      (err: unknown) => err instanceof CliRefusalError && err.refusal.code === 'SYMLINK_WRITE_DENIED',
    );
    assert.equal(readFileSync(outside, 'utf8'), 'original', 'symlink target file must remain untouched');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
