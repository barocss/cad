import type { HiddenLineView } from '@barocss/cad';
export type ViewId = 'front' | 'top' | 'right' | 'iso';
export const VIEW_IDS: readonly ViewId[] = ['front', 'top', 'right', 'iso'];
export type Orientation = 'y-' | 'x+' | 'y+' | 'x-';
export const ORIENTATIONS: readonly Orientation[] = ['y-', 'x+', 'y+', 'x-'];
const TOWARD: Record<Orientation, [number, number, number]> = { 'y-': [0, -1, 0], 'x+': [1, 0, 0], 'y+': [0, 1, 0], 'x-': [-1, 0, 0] };
/** The views for an orientation (the default's are exactly the views drawings have always had). */
export function viewsFor(o: Orientation = 'y-'): Record<ViewId, HiddenLineView & { label: string }> {
  const t = TOWARD[o], r: [number, number, number] = [-t[1] || 0, t[0] || 0, 0], d: [number, number, number] = [-t[0] || 0, -t[1] || 0, 0];
  return {
    front: { toward: t, up: [0, 0, 1], label: 'FRONT' },
    top: { toward: [0, 0, 1], up: d, label: 'TOP' },
    right: { toward: r, up: [0, 0, 1], label: 'RIGHT' },
    iso: { toward: [t[0] + r[0], t[1] + r[1], 1], up: [0, 0, 1], label: 'ISOMETRIC' },
  };
}
export const VIEWS: Record<ViewId, HiddenLineView & { label: string }> = viewsFor('y-');
