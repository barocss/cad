import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyDoc } from '@barocss/cad-model/engine/doc';
import { encodeBodiesGlb } from '../src/glb.ts';
import { CliRefusalError, writeAtomicBytes } from '../src/refusal.ts';

function parseGlb(bytes: Uint8Array): { json: Record<string, unknown>; bin: Uint8Array } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(view.getUint32(0, true), 0x46546c67);
  assert.equal(view.getUint32(4, true), 2);
  assert.equal(view.getUint32(8, true), bytes.byteLength);
  const jsonLen = view.getUint32(12, true);
  assert.equal(view.getUint32(16, true), 0x4e4f534a);
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLen))) as Record<string, unknown>;
  const binHeader = 20 + jsonLen;
  const binLen = view.getUint32(binHeader, true);
  assert.equal(view.getUint32(binHeader + 4, true), 0x004e4942);
  const bin = bytes.subarray(binHeader + 8, binHeader + 8 + binLen);
  return { json, bin };
}

test('#3886 encodeBodiesGlb computes exact Float32 accessor min/max, enforces unit normals, and rejects non-finite positions', () => {
  const doc = emptyDoc();
  const body = {
    key: 'part_1',
    mesh: {
      // 100 mm -> 0.1 f64 vs 0.10000000149011612 f32 (would trigger ACCESSOR_MAX_MISMATCH if computed in f64)
      positions: new Float64Array([
        0, 0, 0,
        100, -100, 300,
        -300, 200, 700,
      ]),
      // Includes zero-length normal [0, 0, 0], non-unit normal [3, 4, 0], and NaN normal
      normals: new Float64Array([
        0, 0, 0,
        3, 4, 0,
        Number.NaN, 0, 0,
      ]),
      indices: new Uint32Array([0, 1, 2]),
    },
  } as unknown as Parameters<typeof encodeBodiesGlb>[0][number];

  const glb = encodeBodiesGlb([body], doc, 'test-3886');
  const { json, bin } = parseGlb(glb);
  const accessors = json.accessors as Array<{ bufferView: number; count: number; min?: number[]; max?: number[] }>;
  const bufferViews = json.bufferViews as Array<{ byteOffset: number; byteLength: number }>;

  const posAcc = accessors[0];
  const posView = bufferViews[posAcc.bufferView];
  const posF32 = new Float32Array(bin.buffer, bin.byteOffset + posView.byteOffset, posAcc.count * 3);
  for (let axis = 0; axis < 3; axis++) {
    const vals = [posF32[axis], posF32[3 + axis], posF32[6 + axis]];
    assert.equal(posAcc.min?.[axis], Math.min(...vals), `axis ${axis} min must match exact stored Float32 value`);
    assert.equal(posAcc.max?.[axis], Math.max(...vals), `axis ${axis} max must match exact stored Float32 value`);
    for (const v of vals) {
      assert.ok(v >= (posAcc.min?.[axis] ?? Infinity) && v <= (posAcc.max?.[axis] ?? -Infinity));
    }
  }
  assert.equal(posAcc.max?.[0], Math.fround(0.1));

  // Verify ALL NORMAL vectors are unit length (glTF 2.0 §3.7.2.1), with [0, 0, 1] fallback on zero/NaN
  const normAcc = accessors[1];
  const normView = bufferViews[normAcc.bufferView];
  const normF32 = new Float32Array(bin.buffer, bin.byteOffset + normView.byteOffset, normAcc.count * 3);
  for (let i = 0; i < normAcc.count; i++) {
    const nx = normF32[i * 3];
    const ny = normF32[i * 3 + 1];
    const nz = normF32[i * 3 + 2];
    const len = Math.hypot(nx, ny, nz);
    assert.ok(Math.abs(len - 1) < 1e-5, `normal[${i}] must be unit length, got ${len}`);
  }
  assert.deepEqual([normF32[0], normF32[1], normF32[2]], [0, 0, 1]);
  assert.ok(Math.abs(normF32[3] - 0.6) < 1e-5 && Math.abs(normF32[4] - 0.8) < 1e-5);
  assert.deepEqual([normF32[6], normF32[7], normF32[8]], [0, 0, 1]);

  // Reject non-finite vertex positions with CliRefusalError('INVALID_MESH')
  const badBody = {
    key: 'bad_part',
    mesh: {
      positions: new Float64Array([0, 0, 0, Number.NaN, 0, 0, 0, 10, 0]),
      normals: new Float64Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2]),
    },
  } as unknown as Parameters<typeof encodeBodiesGlb>[0][number];
  assert.throws(
    () => encodeBodiesGlb([badBody], doc),
    (err: unknown) => err instanceof CliRefusalError && err.refusal.code === 'INVALID_MESH',
  );
});

test('#3886 writeAtomicBytes handles rapid same-millisecond writes in the same directory without temp-file collision', () => {
  const dir = mkdtempSync(join(tmpdir(), 'barocss-cli-atomic-3886-'));
  try {
    const writes = 40;
    for (let i = 0; i < writes; i++) {
      const target = join(dir, `out-${i}.json`);
      const payload = JSON.stringify({ index: i, value: `payload-${i}` });
      const res = writeAtomicBytes(target, payload);
      assert.equal(res.bytes, Buffer.byteLength(payload));
    }
    for (let i = 0; i < writes; i++) {
      const content = JSON.parse(readFileSync(join(dir, `out-${i}.json`), 'utf8')) as { index: number; value: string };
      assert.equal(content.index, i);
      assert.equal(content.value, `payload-${i}`);
    }
    // Zero leftover .tmp files in directory
    const leftovers = readdirSync(dir).filter(f => f.endsWith('.tmp'));
    assert.deepEqual(leftovers, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
