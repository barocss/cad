import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DRAWING_IMPORT_MCP_TOOLS,
  DRAWING_IMPORT_REFUSAL_CODES,
  DRAWING_IMPORT_SCHEMA,
  createDrawingImportCache,
  interpretDrawingWithCache,
  resolveStepCandidateSelection,
  verifyReadbackParity,
} from '../src/drawing-import-mcp.ts';

describe('drawing-import-mcp (#3713)', () => {
  it('reuses digest cache without re-invoking the model callback', () => {
    const cache = createDrawingImportCache();
    let calls = 0;
    const source = 'SVG-DRAWING-BRACKET-V1';

    const first = interpretDrawingWithCache({
      source,
      cache,
      provider: 'external',
      interpret: () => {
        calls += 1;
        return {
          measurements: [
            { id: 'd1', label: 'width', valueMM: 50, confidence: 0.98 },
            { id: 'd2', label: 'hole_d', valueMM: 8, confidence: 0.96 },
          ],
        };
      },
    });
    assert.equal(first.ok, true);
    assert.equal(first.result.schema, DRAWING_IMPORT_SCHEMA);
    assert.equal(first.result.cacheHit, false);
    assert.equal(first.result.reviewRequired, false);
    assert.equal(calls, 1);

    const second = interpretDrawingWithCache({
      source,
      cache,
      provider: 'external',
      interpret: () => {
        calls += 1;
        return { measurements: [] };
      },
    });
    assert.equal(second.ok, true);
    assert.equal(second.result.cacheHit, true);
    assert.equal(second.result.digest, first.result.digest);
    assert.equal(calls, 1);
  });

  it('surfaces low-confidence and conflicting dimensions as reviewRequired and blocks external egress in offline mode', () => {
    const cache = createDrawingImportCache();

    const blocked = interpretDrawingWithCache({
      source: 'OFFLINE-DRAWING',
      cache,
      provider: 'external',
      offlineMode: true,
      interpret: () => {
        throw new Error('should never invoke external interpreter in offline mode');
      },
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.refusal.code, DRAWING_IMPORT_REFUSAL_CODES.OFFLINE_EXTERNAL_FORBIDDEN);

    const uncertain = interpretDrawingWithCache({
      source: 'UNCERTAIN-DRAWING',
      cache,
      provider: 'offline',
      offlineMode: true,
      interpret: () => ({
        measurements: [
          { id: 'm1', label: 'length', valueMM: 100, confidence: 0.72 },
          { id: 'm2', label: 'thickness', valueMM: 5, confidence: 0.95 },
          { id: 'm3', label: 'thickness', valueMM: 6, confidence: 0.94 },
        ],
      }),
    });
    assert.equal(uncertain.ok, true);
    assert.equal(uncertain.result.reviewRequired, true);
    assert.equal(uncertain.result.reviewItems.length, 2);

    const repairOver = interpretDrawingWithCache({
      source: 'REPAIR-OVER',
      cache,
      provider: 'offline',
      interpret: () => ({ measurements: [], repairsUsed: 2 }),
    });
    assert.equal(repairOver.ok, false);
    assert.equal(repairOver.refusal.code, DRAWING_IMPORT_REFUSAL_CODES.REPAIR_BUDGET_EXHAUSTED);
  });

  it('routes ambiguous STEP candidates to review, supports explicit ID selection, and verifies readback parity', () => {
    const candidates = [
      { id: 'cand-a', label: 'pocket-left', score: 0.88, dimensionsMM: { w: 20 } },
      { id: 'cand-b', label: 'pocket-right', score: 0.81, dimensionsMM: { w: 20 } },
    ];

    const ambiguous = resolveStepCandidateSelection({ candidates });
    assert.equal(ambiguous.ok, true);
    assert.equal(ambiguous.result.bucket, 'review');
    assert.equal(ambiguous.result.reviewRequired, true);

    const picked = resolveStepCandidateSelection({
      candidates,
      selectedId: 'cand-b',
      rejectedIds: ['cand-a'],
    });
    assert.equal(picked.ok, true);
    assert.equal(picked.result.bucket, 'accepted');
    assert.equal(picked.result.selected?.id, 'cand-b');

    const readback = verifyReadbackParity({
      expectedDimensionsMM: { w: 20, h: 10 },
      actualDimensionsMM: { w: 20.01, h: 9.99 },
      dimensionToleranceMM: 0.05,
      analyticVolumeMM3: 1000,
      booleanVolumeMM3: 1001,
      maxVolumeResidualRatio: 0.005,
    });
    assert.equal(readback.ok, true);

    const extTool = DRAWING_IMPORT_MCP_TOOLS.find((t) => t.name === 'interpret_drawing');
    assert.equal(extTool?.dataExport, 'external');
    assert.equal(extTool?.profile, 'local_isolated');
  });
});
