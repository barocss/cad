import type { StepEntity, StepValue } from './step-import.js';
import { real } from './step-internal.js';

/** Both sides of an exact surface, with one opaque solid fill. */
export function writeSurfaceColours(add: (entity: string) => string, context: string, targets: Map<string, string>) {
  const assignments = new Map<string, string>();
  const items: string[] = [];
  for (const [target, hex] of targets) {
    if (!/^#[0-9a-f]{6}$/i.test(hex)) continue;
    let assignment = assignments.get(hex);
    if (!assignment) {
      const rgb = [1, 3, 5].map(i => real(parseInt(hex.slice(i, i + 2), 16) / 255));
      const colour = add(`COLOUR_RGB('',${rgb.join(',')})`);
      const fill = add(`FILL_AREA_STYLE_COLOUR('',${colour})`);
      const area = add(`FILL_AREA_STYLE('',(${fill}))`);
      const surface = add(`SURFACE_STYLE_FILL_AREA(${area})`);
      const side = add(`SURFACE_SIDE_STYLE('',(${surface}))`);
      const usage = add(`SURFACE_STYLE_USAGE(.BOTH.,${side})`);
      assignment = add(`PRESENTATION_STYLE_ASSIGNMENT((${usage}))`);
      assignments.set(hex, assignment);
    }
    items.push(add(`STYLED_ITEM('',(${assignment}),${target})`));
  }
  if (items.length) add(`MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION('',(${items.join(',')}),${context})`);
}

export function readSurfaceColours(data: Map<number, StepEntity>): Map<number, string> {
  const colours = new Map<number, string>();
  function args(value: StepValue | undefined, type: string) {
    const entity = value && typeof value === 'object' && 'ref' in value && data.get(value.ref);
    return entity && entity.type === type ? entity.args : [];
  }
  function single(value: StepValue | undefined) { return Array.isArray(value) && value.length === 1 ? value[0] : undefined; }
  for (const representation of data.values()) {
    if (representation.type !== 'MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION' || !Array.isArray(representation.args[1])) continue;
    for (const item of representation.args[1]) {
      const [, styles, target] = args(item, 'STYLED_ITEM');
      if (!target || typeof target !== 'object' || !('ref' in target)) continue;
      const [set] = args(single(styles), 'PRESENTATION_STYLE_ASSIGNMENT');
      const [side, style] = args(single(set), 'SURFACE_STYLE_USAGE');
      if (!side || typeof side !== 'object' || !('enum' in side) || side.enum !== 'BOTH') continue;
      const [, surfaces] = args(style, 'SURFACE_SIDE_STYLE');
      const [area] = args(single(surfaces), 'SURFACE_STYLE_FILL_AREA');
      const [, fills] = args(area, 'FILL_AREA_STYLE');
      const [, colour] = args(single(fills), 'FILL_AREA_STYLE_COLOUR');
      const rgb = args(colour, 'COLOUR_RGB').slice(1);
      if (rgb.length === 3 && rgb.every((x): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 1))
        colours.set(target.ref, '#' + rgb.map(x => Math.round(x * 255).toString(16).padStart(2, '0')).join(''));
    }
  }
  return colours;
}
