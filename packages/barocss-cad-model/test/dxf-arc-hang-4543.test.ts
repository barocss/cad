import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { arcEntity, sheetDxfDocument } from '../src/io/dxf';
import { exportLaserCutDxf } from '../src/io/laserCutDxf';
import type { Sheet } from '../src/drawing/sheet';

describe('sheetDxfDocument / arcEntity / laserCutDxf O(1) angle wrapping & bounds (#4543)', () => {
  it('refuses sheetDxfDocument datumTarget arc with huge sweep (t1 = -1e12) immediately', () => {
    const t0 = performance.now();
    const sheet = {
      size: [210, 297],
      dimensions: [],
      groups: [{
        role: 'annotation',
        datumTarget: true,
        marks: [{
          kind: 'arc',
          center: [50, 50],
          u: [10, 0],
          v: [0, 10],
          t0: 0,
          t1: -1e12,
          pen: 'thin',
        }],
      }],
    } as unknown as Sheet;

    assert.throws(
      () => sheetDxfDocument(sheet, { views: [] } as never),
      (err: unknown) => err instanceof Error && /exceeds a full turn/i.test(err.message),
    );
    const elapsed = performance.now() - t0;
    assert.ok(elapsed < 200, `expected fast refusal, took ${elapsed.toFixed(1)} ms`);
  });

  it('handles huge base angle offsets (t0 = 1e12, t1 = 1e12 + 1) in O(1) inside inTurn', () => {
    const t0 = performance.now();
    const sheet = {
      size: [210, 297],
      dimensions: [],
      groups: [{
        role: 'annotation',
        datumTarget: true,
        marks: [{
          kind: 'arc',
          center: [50, 50],
          u: [10, 0],
          v: [0, 10],
          t0: 1e12,
          t1: 1e12 + 1,
          pen: 'thin',
        }],
      }],
    } as unknown as Sheet;

    const doc = sheetDxfDocument(sheet, { views: [] } as never);
    const arc = doc.entities.find(e => e.type === 'arc');
    assert.ok(arc && arc.type === 'arc');
    assert.ok(arc.start >= 0 && arc.start <= 360, `start out of [0,360]: ${arc.start}`);
    assert.ok(arc.end >= 0 && arc.end <= 360, `end out of [0,360]: ${arc.end}`);
    const elapsed = performance.now() - t0;
    assert.ok(elapsed < 200, `expected O(1) wrap, took ${elapsed.toFixed(1)} ms`);
  });

  it('handles huge negative base angle offsets (t0 = -1e12, t1 = -1e12 + 0.5) in O(1)', () => {
    const t0 = performance.now();
    const sheet = {
      size: [210, 297],
      dimensions: [],
      groups: [{
        role: 'annotation',
        arcCenterline: true,
        marks: [{
          kind: 'arc',
          center: [50, 50],
          u: [10, 0],
          v: [0, 10],
          t0: -1e12,
          t1: -1e12 + 0.5,
          pen: 'center',
        }],
      }],
    } as unknown as Sheet;

    const doc = sheetDxfDocument(sheet, { views: [] } as never);
    const arc = doc.entities.find(e => e.type === 'arc');
    assert.ok(arc && arc.type === 'arc');
    assert.ok(arc.start >= 0 && arc.start <= 360);
    assert.ok(arc.end >= 0 && arc.end <= 360);
    assert.ok(performance.now() - t0 < 200);
  });

  it('refuses non-finite arcEntity parameters', () => {
    assert.throws(
      () => arcEntity([0, 0], [10, 0], [0, 10], Number.NaN, 1, 'THIN'),
      /non-finite/i,
    );
    assert.throws(
      () => arcEntity([0, 0], [10, 0], [0, 10], 0, Number.POSITIVE_INFINITY, 'THIN'),
      /non-finite/i,
    );
  });

  it('wraps huge laserCutDxf arc sweeps in O(1) without hanging', () => {
    const t0 = performance.now();
    const res = exportLaserCutDxf({
      contours: [{
        kind: 'path',
        role: 'outer',
        segments: [
          {
            kind: 'arc',
            center: [0, 0],
            radius: 10,
            startAngle: 0,
            endAngle: -1e12,
            ccw: true,
          },
          {
            kind: 'line',
            a: [10 * Math.cos(-1e12), 10 * Math.sin(-1e12)],
            b: [10, 0],
          },
        ],
      }],
    });
    assert.ok(res.dxf.text.length > 0);
    assert.ok(performance.now() - t0 < 200);
  });
});
