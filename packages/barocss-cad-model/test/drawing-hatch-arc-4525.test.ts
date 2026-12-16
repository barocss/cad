import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hatch } from '../src/drawing/sheetAnnotations';
import { hatchSectionCircles } from '../src/drawing/svgCircleHatch';
import { sheetPdf } from '../src/io/pdf';
import { sheetSvg } from '../src/io/svg';
import { isRefusal } from '../src/engine/refusal';

describe('drawing hatch & arc PDF/SVG OOM guards (#4525)', () => {
  it('rejects tiny hatch spacing (spacing=1e-6) and non-positive spacing with DRAWING_OPTIONS', () => {
    const square = [[[0, 0], [100, 0], [100, 100], [0, 100]] as const];
    assert.throws(
      () => hatch(square, 1e-6, 45),
      (err: unknown) => isRefusal(err, 'DRAWING_OPTIONS'),
    );
    assert.throws(
      () => hatch(square, 0, 45),
      (err: unknown) => isRefusal(err, 'DRAWING_OPTIONS'),
    );
    assert.throws(
      () => hatch(square, -2, 45),
      (err: unknown) => isRefusal(err, 'DRAWING_OPTIONS'),
    );
    assert.throws(
      () =>
        sheetPdf(
          {
            size: [210, 297],
            groups: [
              {
                role: 'section',
                marks: [{ kind: 'hatch', rings: square, spacing: 1e-6, angle: 45 }],
              },
            ],
          },
          'test',
        ),
      (err: unknown) => isRefusal(err, 'DRAWING_OPTIONS'),
    );
  });

  it('rejects unbounded arc sweep (t1=1e8) in sheetPdf and sheetSvg with DRAWING_OPTIONS', () => {
    const badSheet = {
      size: [210, 297] as [number, number],
      groups: [
        {
          role: 'view' as const,
          marks: [
            {
              kind: 'arc' as const,
              pen: 'visible' as const,
              center: [50, 50] as [number, number],
              u: [10, 0] as [number, number],
              v: [0, 10] as [number, number],
              t0: 0,
              t1: 1e8,
            },
          ],
        },
      ],
    };
    assert.throws(
      () => sheetPdf(badSheet, 'test'),
      (err: unknown) => isRefusal(err, 'DRAWING_OPTIONS'),
    );
    assert.throws(
      () => sheetSvg(badSheet, 'test'),
      (err: unknown) => isRefusal(err, 'DRAWING_OPTIONS'),
    );
  });

  it('exports valid hatch and full-turn arc cleanly', () => {
    const okSheet = {
      size: [210, 297] as [number, number],
      groups: [
        {
          role: 'view' as const,
          marks: [
            { kind: 'hatch' as const, rings: [[[0, 0], [20, 0], [20, 20], [0, 20]] as const], spacing: 2, angle: 45 },
            {
              kind: 'arc' as const,
              pen: 'visible' as const,
              center: [50, 50] as [number, number],
              u: [10, 0] as [number, number],
              v: [0, 10] as [number, number],
              t0: 0,
              t1: 2 * Math.PI,
            },
          ],
        },
      ],
    };
    const pdf = sheetPdf(okSheet, 'ok');
    assert.ok(pdf.byteLength > 100);
    const svg = sheetSvg(okSheet, 'ok');
    assert.ok(svg.includes('<svg'));
  });
});

describe('section circle hatch OOM guard (#4540)', () => {
  it('rejects tiny spacing (1e-6) and non-positive spacing in hatchSectionCircles with DRAWING_OPTIONS', () => {
    assert.throws(
      () => hatchSectionCircles({ center: [0, 0], radii: [50] }, 1e-6, 45),
      (err: unknown) => isRefusal(err, 'DRAWING_OPTIONS'),
    );
    assert.throws(
      () => hatchSectionCircles({ center: [0, 0], radii: [50] }, 0, 45),
      (err: unknown) => isRefusal(err, 'DRAWING_OPTIONS'),
    );
    assert.throws(
      () => hatchSectionCircles({ center: [0, 0], radii: [50] }, -2, 45),
      (err: unknown) => isRefusal(err, 'DRAWING_OPTIONS'),
    );
    const ok = hatchSectionCircles({ center: [0, 0], radii: [10, 4] }, 2, 45);
    assert.ok(ok.length > 0);
  });
});
