import { checkManufacturingDrawing, withManufacturingDrawing } from '@barocss/cad-model/drawing/options';
import type { DetailShape, DrawingDetail } from '@barocss/cad-model/drawing/detail';
import type { DrawingSettings } from '@barocss/cad-model/drawing/types';

export type DetailCropFields = { x: string; y: string; radius: string; shape?: DetailShape; width?: string; height?: string };

const EMPTY_DETAIL_MATCHES: readonly DrawingDetail[] = [];
const ERR_DRAWING_CHANGED = { error: 'The drawing changed or is updating. Reopen the crop editor when it is current.' } as const;
const ERR_DETAIL_CHANGED = { error: 'The detail changed. Reopen its crop editor.' } as const;
const ERR_FINITE_FIELDS = { error: 'Enter a finite number in every field. Values are in model mm.' } as const;
const ERR_POSITIVE_RECT = { error: 'Width and height must be greater than zero model mm.' } as const;
const ERR_POSITIVE_RADIUS = { error: 'Radius must be greater than zero model mm.' } as const;
const ERR_CROP_FALLBACK = { error: 'The detail crop could not be changed.' } as const;

export function editDetailCrop(settings: DrawingSettings, original: DrawingDetail, fields: DetailCropFields,
  owner: object, currentOwner: object, ready: boolean): { settings: DrawingSettings } | { error: string } {
  if (owner !== currentOwner || !ready) return ERR_DRAWING_CHANGED;
  const matches = settings.details?.filter(d => d.id === original.id) ?? EMPTY_DETAIL_MATCHES;
  if (matches.length !== 1 || matches[0] !== original) return ERR_DETAIL_CHANGED;
  const shape: DetailShape = fields.shape ?? (original.shape === 'rect' ? 'rect' : 'circle');
  if (![fields.x, fields.y].every(value => value.trim() && Number.isFinite(Number(value)))) {
    return ERR_FINITE_FIELDS;
  }
  const center: [number, number] = [Number(fields.x), Number(fields.y)];
  let edited: DrawingDetail;
  if (shape === 'rect') {
    const wRaw = fields.width ?? '', hRaw = fields.height ?? '';
    if (!wRaw.trim() || !hRaw.trim() || !Number.isFinite(Number(wRaw)) || !Number.isFinite(Number(hRaw))) {
      return ERR_FINITE_FIELDS;
    }
    const width = Number(wRaw), height = Number(hRaw);
    if (width <= 0 || height <= 0) return ERR_POSITIVE_RECT;
    const radius = Math.max(width, height) / 2;
    edited = { ...original, shape: 'rect', center, width, height, radius };
  } else {
    if (!fields.radius.trim() || !Number.isFinite(Number(fields.radius))) {
      return ERR_FINITE_FIELDS;
    }
    const radius = Number(fields.radius);
    if (radius <= 0) return ERR_POSITIVE_RADIUS;
    const { shape: _s, width: _w, height: _h, ...rest } = original;
    void _s; void _w; void _h;
    edited = { ...rest, center, radius };
  }
  const details = settings.details!.map(d => d === original ? edited : d);
  const problems = checkManufacturingDrawing({ details });
  if (problems.length) return { error: problems[0].message };
  try {
    const next = withManufacturingDrawing(settings, { details });
    const unchanged = center[0] === original.center[0] && center[1] === original.center[1]
      && edited.shape === original.shape && edited.radius === original.radius
      && edited.width === original.width && edited.height === original.height;
    return { settings: unchanged ? settings : next };
  } catch (error) { return error instanceof Error ? { error: error.message } : ERR_CROP_FALLBACK; }
}
