import { refusal } from '../engine/refusal';
import type { Mark } from './sheet';
import { MAX_HATCH_MARKS, MAX_HATCH_SCANLINES } from './sheetAnnotations';
import type { SectionCircleHatch } from './sectionCircleHatch';
import type { XY } from './types';

/** Intersect each sheet hatch line with a verified circle or annulus, in sheet millimetres. */
export function hatchSectionCircles({ center, radii }: SectionCircleHatch, spacing: number, angle: number): Extract<Mark, { kind: 'line' }>[] {
  if (!Number.isFinite(spacing) || spacing <= 0) {
    throw refusal('DRAWING_OPTIONS', `hatch spacing must be a positive finite number (got ${spacing})`);
  }
  if (!Number.isFinite(angle)) {
    throw refusal('DRAWING_OPTIONS', `hatch angle must be a finite number (got ${angle})`);
  }
  if (!center || !Number.isFinite(center[0]) || !Number.isFinite(center[1])) {
    throw refusal('DRAWING_OPTIONS', 'section circle hatch center must be finite');
  }
  const [outer, inner] = radii;
  if (!Number.isFinite(outer) || outer < 0 || (inner !== undefined && (!Number.isFinite(inner) || inner < 0))) {
    throw refusal('DRAWING_OPTIONS', 'section circle hatch radii must be non-negative finite numbers');
  }
  const tilt = angle * Math.PI / 180;
  const cos = angle === 45 ? Math.SQRT1_2 : Math.cos(tilt), sin = angle === 45 ? Math.SQRT1_2 : Math.sin(tilt);
  const centerOffset = cos * center[1] - sin * center[0];
  const first = Math.ceil((centerOffset - outer) / spacing), last = Math.floor((centerOffset + outer) / spacing);
  const scanlineCount = last - first + 1;
  if (!Number.isFinite(first) || !Number.isFinite(last) || scanlineCount > MAX_HATCH_SCANLINES) {
    throw refusal('DRAWING_OPTIONS', `hatch scanline count (${scanlineCount}) exceeds limit of ${MAX_HATCH_SCANLINES} (spacing=${spacing})`);
  }
  const marks: Extract<Mark, { kind: 'line' }>[] = [];
  for (let row = first; row <= last; row++) {
    const offset = row * spacing - centerOffset, distance = Math.abs(offset);
    if (distance >= outer) continue;
    const reach = Math.sqrt((outer - distance) * (outer + distance));
    const point = (along: number): XY => [center[0] - sin * offset + cos * along, center[1] + cos * offset + sin * along];
    if (inner !== undefined && distance < inner) {
      const gap = Math.sqrt((inner - distance) * (inner + distance));
      if (reach - gap > 1e-9) {
        if (marks.length + 2 > MAX_HATCH_MARKS) {
          throw refusal('DRAWING_OPTIONS', `hatch segment count exceeds limit of ${MAX_HATCH_MARKS}`);
        }
        marks.push({ kind: 'line', a: point(-reach), b: point(-gap), pen: 'thin' },
          { kind: 'line', a: point(gap), b: point(reach), pen: 'thin' });
      }
    } else if (2 * reach > 1e-9) {
      if (marks.length >= MAX_HATCH_MARKS) {
        throw refusal('DRAWING_OPTIONS', `hatch segment count exceeds limit of ${MAX_HATCH_MARKS}`);
      }
      marks.push({ kind: 'line', a: point(-reach), b: point(reach), pen: 'thin' });
    }
  }
  return marks;
}
