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

function stepEntityArgs(data: Map<number, StepEntity>, value: StepValue | undefined, type: string): StepValue[] {
  const entity = value && typeof value === 'object' && 'ref' in value && data.get(value.ref);
  return entity && entity.type === type ? entity.args : [];
}

function stepValueAsList(value: StepValue | undefined): StepValue[] {
  return Array.isArray(value) ? value : value !== undefined ? [value] : [];
}

function extractHexFromStyleItem(data: Map<number, StepEntity>, styleVal: StepValue): string | undefined {
  const psa = stepEntityArgs(data, styleVal, 'PRESENTATION_STYLE_ASSIGNMENT');
  const candidates = psa.length > 0 ? stepValueAsList(psa[0]) : [styleVal];
  for (const usageVal of candidates) {
    const [side, style] = stepEntityArgs(data, usageVal, 'SURFACE_STYLE_USAGE');
    if (!side || typeof side !== 'object' || !('enum' in side)) continue;
    if (side.enum !== 'BOTH' && side.enum !== 'POSITIVE' && side.enum !== 'NEGATIVE') continue;
    const [, surfaces] = stepEntityArgs(data, style, 'SURFACE_SIDE_STYLE');
    for (const surfVal of stepValueAsList(surfaces)) {
      const [area] = stepEntityArgs(data, surfVal, 'SURFACE_STYLE_FILL_AREA');
      const [, fills] = stepEntityArgs(data, area, 'FILL_AREA_STYLE');
      for (const fillVal of stepValueAsList(fills)) {
        const [, colour] = stepEntityArgs(data, fillVal, 'FILL_AREA_STYLE_COLOUR');
        const rgb = stepEntityArgs(data, colour, 'COLOUR_RGB').slice(1);
        if (rgb.length === 3 && rgb.every((x): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 1)) {
          return '#' + rgb.map(x => Math.round(x * 255).toString(16).padStart(2, '0')).join('');
        }
      }
    }
  }
  return undefined;
}

export function readSurfaceColours(data: Map<number, StepEntity>): Map<number, string> {
  const colours = new Map<number, string>();
  for (const representation of data.values()) {
    if (representation.type !== 'MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION' || !Array.isArray(representation.args[1])) continue;
    for (const item of representation.args[1]) {
      const entity = item && typeof item === 'object' && 'ref' in item ? data.get(item.ref) : undefined;
      if (!entity || (entity.type !== 'STYLED_ITEM' && entity.type !== 'OVER_RIDING_STYLED_ITEM')) continue;
      const [, styles, target] = entity.args;
      if (!target || typeof target !== 'object' || !('ref' in target)) continue;
      for (const styleVal of stepValueAsList(styles)) {
        const hex = extractHexFromStyleItem(data, styleVal);
        if (hex) {
          colours.set(target.ref, hex);
          break;
        }
      }
    }
  }
  return colours;
}
