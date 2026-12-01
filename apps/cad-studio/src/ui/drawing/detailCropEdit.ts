import { checkManufacturingDrawing, withManufacturingDrawing } from '@barocss/cad-model/drawing/options';
import type { DetailShape, DrawingDetail } from '@barocss/cad-model/drawing/detail';
import type { DrawingSettings } from '@barocss/cad-model/drawing/types';

export type DetailCropFields = { x: string; y: string; radius: string; shape?: DetailShape; width?: string; height?: string };
export function editDetailCrop(settings: DrawingSettings, original: DrawingDetail, fields: DetailCropFields,
  owner: object, currentOwner: object, ready: boolean): { settings: DrawingSettings } | { error: string } {
  if (owner !== currentOwner || !ready) return { error: 'The drawing changed or is updating. Reopen the crop editor when it is current.' };
  const matches = settings.details?.filter(d => d.id === original.id) ?? [];
  if (matches.length !== 1 || matches[0] !== original) return { error: 'The detail changed. Reopen its crop editor.' };
  const shape: DetailShape = fields.shape ?? (original.shape === 'rect' ? 'rect' : 'circle');
  if (![fields.x, fields.y].every(value => value.trim() && Number.isFinite(Number(value)))) {
    return { error: 'Enter a finite number in every field. Values are in model mm.' };
  }
  const center: [number, number] = [Number(fields.x), Number(fields.y)];
  let edited: DrawingDetail;
  if (shape === 'rect') {
    const wRaw = fields.width ?? '', hRaw = fields.height ?? '';
    if (!wRaw.trim() || !hRaw.trim() || !Number.isFinite(Number(wRaw)) || !Number.isFinite(Number(hRaw))) {
      return { error: 'Enter a finite number in every field. Values are in model mm.' };
    }
    const width = Number(wRaw), height = Number(hRaw);
    if (width <= 0 || height <= 0) return { error: 'Width and height must be greater than zero model mm.' };
    const radius = Math.max(width, height) / 2;
    edited = { ...original, shape: 'rect', center, width, height, radius };
  } else {
    if (!fields.radius.trim() || !Number.isFinite(Number(fields.radius))) {
      return { error: 'Enter a finite number in every field. Values are in model mm.' };
    }
    const radius = Number(fields.radius);
    if (radius <= 0) return { error: 'Radius must be greater than zero model mm.' };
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
  } catch (error) { return { error: error instanceof Error ? error.message : 'The detail crop could not be changed.' }; }
}
