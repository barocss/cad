// A library part's values that equal a fastener size's (O7; moved from library/fastenerLinks.ts to break engine <-> library cycle).
import type { CadLibraryOrigin } from '@barocss/cad';

export interface FastenerLinkSizeRow {
  readonly tap: number;
  readonly clearance: readonly [number, number, number] | readonly number[];
}

type Link = { size: string; field: 'tap' | 'medium' };
/** By library, part and parameter: the fastener value it equals. */
const LINKS: Readonly<Record<string, Readonly<Record<string, Readonly<Record<string, Link>>>>>> = {
  'tslot-20': {
    profile: { bore: { size: 'M5', field: 'tap' } },
    'slot-nut-m5': { drill: { size: 'M5', field: 'tap' } },
    'end-cap': { hole: { size: 'M5', field: 'medium' } },
    'angle-bracket': { hole: { size: 'M5', field: 'medium' } },
  },
};
const WHAT = { tap: 'tap drill', medium: 'medium clearance hole' } as const;

/** Where a library part's own value differs from the loaded row of the size it equals (none loaded: nothing to say). */
export function fastenerLinkNotes(origin: CadLibraryOrigin, sizes: Readonly<Record<string, FastenerLinkSizeRow>>): string[] {
  const links = LINKS[origin.library]?.[origin.part]; if (!links) return [];
  const out: string[] = [];
  for (const [param, link] of Object.entries(links)) {
    const own = origin.values[param], row = sizes[link.size];
    if (typeof own !== 'number' || !row) continue;
    const theirs = link.field === 'tap' ? row.tap : row.clearance[1];
    if (Math.abs(theirs - own) > 1e-9) out.push(`${param} Ø${own} is the library part's own; your fastener size ${link.size} gives a ${WHAT[link.field]} of Ø${theirs} — check which the part needs`);
  }
  return out;
}
