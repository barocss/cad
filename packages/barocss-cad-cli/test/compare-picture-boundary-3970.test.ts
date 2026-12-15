import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decodePreAlignmentMask,
  extractForegroundSilhouette,
  type PreAlignmentMask,
} from '../src/comparePicture.ts';
import { CliRefusalError } from '../src/refusal.ts';
import { createMcpDispatcher } from '../src/mcp.ts';
import { encodePngBytes } from '@barocss/cad-model/chat/views';

function makeSolidBoxRgba(width: number, height: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      const inside = x >= 2 && x < width - 2 && y >= 2 && y < height - 2;
      rgba[p] = inside ? 20 : 255;
      rgba[p + 1] = inside ? 20 : 255;
      rgba[p + 2] = inside ? 20 : 255;
      rgba[p + 3] = 255;
    }
  }
  return rgba;
}

test('#3970 extractForegroundSilhouette rejects negative, >255, and non-finite thresholds with CliRefusalError(VALUE)', () => {
  const rgba = makeSolidBoxRgba(12, 12);
  for (const badThreshold of [-20, -0.001, 255.1, 300, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(
      () => extractForegroundSilhouette(rgba, 12, 12, { threshold: badThreshold }),
      err => err instanceof CliRefusalError && err.refusal.code === 'VALUE',
      `threshold=${String(badThreshold)} must throw VALUE`,
    );
    assert.throws(
      () => extractForegroundSilhouette(rgba, 12, 12, badThreshold),
      err => err instanceof CliRefusalError && err.refusal.code === 'VALUE',
      `positional threshold=${String(badThreshold)} must throw VALUE`,
    );
  }
  // Valid boundary thresholds (0 and 255) remain accepted (255 yields EMPTY_SILHOUETTE on white/black, not VALUE)
  const ok0 = extractForegroundSilhouette(rgba, 12, 12, { threshold: 0 });
  assert.ok(ok0.foregroundPixels > 0);
});

test('#3970 extractForegroundSilhouette and decodePreAlignmentMask guard non-finite, non-positive, and OOM dimensions with INVALID_MASK', () => {
  const rgba = makeSolidBoxRgba(10, 10);
  const badDims: Array<[number, number]> = [
    [Number.NaN, 10],
    [10, Number.NaN],
    [Number.POSITIVE_INFINITY, 10],
    [0, 10],
    [-4, 10],
    [10.5, 10],
    [100_000, 100_000],
  ];

  for (const [w, h] of badDims) {
    assert.throws(
      () => extractForegroundSilhouette(rgba, w, h),
      err => err instanceof CliRefusalError && err.refusal.code === 'INVALID_MASK',
      `extractForegroundSilhouette(${String(w)}x${String(h)}) must throw INVALID_MASK`,
    );

    const badMask: PreAlignmentMask = {
      width: w,
      height: h,
      encoding: 'rle',
      rle: [[1, 1]],
      foregroundPixels: 1,
      backgroundPixels: 0,
      foregroundRatio: 1,
      bbox: { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 1, height: 1, aspectRatio: 1, area: 1 },
      sha256: '0'.repeat(64),
    };
    assert.throws(
      () => decodePreAlignmentMask(badMask),
      err => err instanceof CliRefusalError && err.refusal.code === 'INVALID_MASK',
      `decodePreAlignmentMask(${String(w)}x${String(h)}) must throw INVALID_MASK`,
    );
  }
});

test('#3970 MCP compare_picture refuses negative, non-finite, and out-of-range thresholds with VALUE', async t => {
  const dispatcher = await createMcpDispatcher({ toolExposure: 'full', workspaceDir: process.cwd() });
  t.after(() => dispatcher.dispose());
  await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'doc_create', arguments: {} },
  });
  const created = await dispatcher.handleMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: {
      name: 'feature_add',
      arguments: {
        features: [
          { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] },
          { kind: 'extrude', sketch: 0, height: 20 },
        ],
      },
    },
  });
  assert.equal(Boolean((created?.result as { isError?: boolean } | undefined)?.isError), false);

  const png = await encodePngBytes(makeSolidBoxRgba(16, 16), 16, 16);
  const refB64 = Buffer.from(png).toString('base64');

  for (const badThreshold of [-20, 256, Number.NaN, Number.POSITIVE_INFINITY]) {
    const res = await dispatcher.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'compare_picture',
        arguments: {
          referenceImage: refB64,
          threshold: badThreshold,
        },
      },
    }) as { result?: { isError?: boolean; structuredContent?: { refusal?: { code?: string } } } };
    assert.equal(res?.result?.isError, true, `threshold=${String(badThreshold)} must fail`);
    assert.equal(res?.result?.structuredContent?.refusal?.code, 'VALUE', `threshold=${String(badThreshold)} must return VALUE`);
  }
});
