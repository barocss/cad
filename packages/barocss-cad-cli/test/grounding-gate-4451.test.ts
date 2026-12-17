import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { emptyDoc } from '@barocss/cad-model/doc';
import { checkDocument } from '../src/check.ts';
import { exportDocument } from '../src/export.ts';
import { CliRefusalError } from '../src/refusal.ts';

function makeBoxDoc(withUnconfirmedDraft: boolean) {
  const base = {
    ...emptyDoc(),
    nodes: [
      { kind: 'sketch' as const, profile: 'rectangle' as const, min: [0, 0] as [number, number], max: [20, 10] as [number, number] },
      { kind: 'extrude' as const, sketch: 0, height: 5 },
    ],
  };
  if (!withUnconfirmedDraft) return base;
  const nodes = base.nodes.map((n, i) => ({ ...n, id: `n${i + 1}` }));
  return {
    ...base,
    nodes,
    drafts: {
      version: 1 as const,
      drafts: [
        {
          id: 'F1',
          from: { drawing: 'bracket.dxf' },
          nodes: ['n1'],
          unitAssumed: true as const,
          dims: [
            {
              name: 'width',
              label: 'overall width (X)',
              value: 20,
              basis: 'from-drawing' as const,
              drive: { kind: 'scale' as const, nodes: ['n1'], about: [0, 0] as [number, number] },
            },
          ],
        },
      ],
    },
  };
}

describe('grounding warnings and strict gate (#4451)', () => {
  it('warns without blocking in default checkDocument for unconfirmed drafts', async () => {
    const doc = makeBoxDoc(true);
    const report = await checkDocument(doc, 'draft.bcad');
    assert.equal(report.ok, true);
    assert.equal(report.exitCode, 0);
    assert.equal(report.grounding?.unconfirmedCount, 1);
    assert.deepEqual(report.grounding?.unconfirmedKeys, ['F1.width']);
    assert.equal(report.grounding?.strictBlocked, false);
    assert.ok((report.grounding?.warnings.length ?? 0) >= 1);
    assert.match(report.grounding!.warnings[0]!, /F1\.width/);
  });

  it('blocks checkDocument with GROUNDING_UNCONFIRMED in strictGrounding mode', async () => {
    const doc = makeBoxDoc(true);
    const report = await checkDocument(doc, 'draft.bcad', { strictGrounding: true });
    assert.equal(report.ok, false);
    assert.equal(report.exitCode, 1);
    assert.equal(report.grounding?.strictBlocked, true);
    assert.ok(report.refusals.some(r => r.code === 'GROUNDING_UNCONFIRMED'));
  });

  it('warns on exportDocument metadata and refuses when strictGrounding is enabled', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cad-grounding-4451-'));
    try {
      const doc = makeBoxDoc(true);
      const outPath = join(dir, 'part.stl');
      const res = exportDocument(doc, { format: 'stl', out: outPath });
      assert.equal(res.ok, true);
      const warnings = res.metadata?.warnings as string[] | undefined;
      assert.ok(Array.isArray(warnings) && warnings.length >= 1);
      assert.match(warnings[0]!, /F1\.width/);

      assert.throws(
        () => exportDocument(doc, { format: 'stl', out: outPath, strictGrounding: true }),
        (err: unknown) => err instanceof CliRefusalError && err.refusal.code === 'GROUNDING_UNCONFIRMED',
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('passes clean documents in strictGrounding mode', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cad-grounding-4451-clean-'));
    try {
      const doc = makeBoxDoc(false);
      const report = await checkDocument(doc, 'clean.bcad', { strictGrounding: true });
      assert.equal(report.ok, true);
      assert.equal(report.grounding?.unconfirmedCount, 0);
      assert.equal(report.grounding?.strictBlocked, false);

      const res = exportDocument(doc, { format: 'stl', out: join(dir, 'clean.stl'), strictGrounding: true });
      assert.equal(res.ok, true);
      assert.equal(res.metadata?.warnings, undefined);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
