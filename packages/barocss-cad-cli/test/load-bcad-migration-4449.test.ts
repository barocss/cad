import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { rectanglePart } from '@barocss/cad-model/engine/doc';
import { loadBcadDocument } from '../src/refusal.ts';

test('#4449: loadBcadDocument migrates v0-v2 .bcad files on disk, writes .bcad.bak backup, and surfaces newer-schema warnings', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bcad-mig-4449-'));
  try {
    const base = rectanglePart(24, 16, 8);

    // 1. Legacy v1 file -> migrated to v3 and verbatim .bcad.bak written to disk
    const v1Path = join(dir, 'legacy-v1.bcad');
    const v1Text = JSON.stringify(
      {
        format: 'barocss-cad-model',
        schema: 1,
        units: 'mm',
        parameters: { w: 24 },
        nodes: base.nodes.map(({ id: _id, ...rest }) => rest),
      },
      null,
      2,
    );
    writeFileSync(v1Path, v1Text, 'utf8');

    const loadedV1 = await loadBcadDocument(v1Path);
    assert.equal(loadedV1.ok, true);
    if (loadedV1.ok) {
      assert.equal(loadedV1.doc.schema, 3);
      assert.equal(loadedV1.backupPath, `${v1Path}.bak`);
      assert.equal(existsSync(`${v1Path}.bak`), true);
      assert.equal(readFileSync(`${v1Path}.bak`, 'utf8'), v1Text);
      assert.equal(loadedV1.migration?.fromSchema, 1);
      assert.equal(loadedV1.migration?.toSchema, 3);
    }

    // 2. Newer schema v7 file -> opened in compatibility mode with surfaced warning and no .bak
    const v7Path = join(dir, 'future-v7.bcad');
    writeFileSync(v7Path, JSON.stringify({ ...base, schema: 7 }, null, 2), 'utf8');

    const loadedV7 = await loadBcadDocument(v7Path);
    assert.equal(loadedV7.ok, true);
    if (loadedV7.ok) {
      assert.equal(loadedV7.backupPath, undefined);
      assert.equal(existsSync(`${v7Path}.bak`), false);
      assert.ok(loadedV7.forwardCompatibilityWarning?.includes('newer .bcad schema (v7'));
      assert.ok(loadedV7.notes.some((n) => n.includes('newer .bcad schema (v7')));
      assert.ok(loadedV7.warnings?.some((w) => w.code === 'NEWER_SCHEMA_DETECTED'));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
