// Pure structural section-library row validator (FRc, O117), shared by frames/ and chat/features.ts.
import { isObj } from '../util/guards';

type InlineFieldType = 'dim' | 'num' | 'enum:1|2';
const INLINE_SECTION_FIELDS: Record<string, Record<string, InlineFieldType>> = {
  'rect-tube': { width: 'dim', height: 'dim', wall: 'dim', outerRadius: 'dim', 'innerRadius?': 'dim' },
  'round-tube': { diameter: 'dim', wall: 'dim' },
  angle: { legX: 'dim', legY: 'dim', thickness: 'dim', rootRadius: 'dim', toeRadius: 'dim' },
  channel: { height: 'dim', width: 'dim', web: 'dim', flange: 'dim', rootRadius: 'dim', 'toeRadius?': 'dim', 'flangeSlope?': 'dim' },
  'i-beam': { height: 'dim', width: 'dim', web: 'dim', flange: 'dim', rootRadius: 'dim', toeRadius: 'dim', flangeSlope: 'dim' },
  tslot: { size: 'dim', cells: 'enum:1|2', 'openSlots?': 'num', opening: 'dim', lip: 'dim', undercut: 'dim', depth: 'dim', bore: 'dim' },
};

const MEMBER_SECTION_HELP = 'a section {"kind": "rect-tube" | "round-tube" | "angle" | "channel" | "i-beam" | "tslot" | "sketch", …its dimensions} or {"kind": "library", "id"} (a row of the section library)';

function checkInlineField(v: unknown, t: InlineFieldType, parameters: Readonly<Record<string, number>>): string | null {
  if (t === 'enum:1|2') return v === 1 || v === 2 || v === '1' || v === '2' ? null : 'one of 1, 2';
  if (t === 'num') return typeof v === 'number' && Number.isFinite(v) ? null : 'a number';
  const ok = typeof v === 'number' ? Number.isFinite(v) : isObj(v) && typeof v.parameter === 'string' && v.parameter in parameters;
  return ok ? null : 'a number (mm) or {"parameter": name} of a defined parameter';
}

/**
 * Why a section library row is refused (FRc, O117), or null: an id, its section by dimensions (every one given; a sketch
 * or another row is no library row), and where its sizes come from — a source, or flagged as an estimate.
 */
export function checkSectionRow(row: unknown, parameters: Record<string, number> = {}): string | null {
  if (!isObj(row)) return 'a row is {id, name?, section, source | estimate: true}';
  const id = typeof row.id === 'string' ? row.id.trim() : '';
  if (!id) return 'a row needs an id';
  const extra = Object.keys(row).find(k => !['id', 'name', 'section', 'source', 'estimate'].includes(k));
  if (extra) return `${id}: no field "${extra}" (id, name, section, source, estimate)`;
  if (row.name !== undefined && typeof row.name !== 'string') return `${id}: name is text`;
  if (!isObj(row.section) || row.section.kind === 'sketch' || row.section.kind === 'library') {
    return `${id}: section is one by its dimensions (rect-tube, round-tube, angle, channel, i-beam, tslot)`;
  }
  const fields = INLINE_SECTION_FIELDS[String(row.section.kind)];
  if (!fields) return `${id}: ${MEMBER_SECTION_HELP}`;
  for (const [key, t] of Object.entries(fields)) {
    const optional = key.endsWith('?'), k = optional ? key.slice(0, -1) : key;
    if (row.section[k] === undefined) { if (optional) continue; return `${id}: a ${String(row.section.kind)} section needs "${k}"`; }
    const why = checkInlineField(row.section[k], t, parameters);
    if (why) return `${id}: section ${k}: ${why}`;
  }
  const extraSec = Object.keys(row.section).find(k => k !== 'kind' && !(k in fields) && !(`${k}?` in fields));
  if (extraSec) return `${id}: a ${String(row.section.kind)} section has no "${extraSec}"`;
  const source = typeof row.source === 'string' ? row.source.trim() : '';
  if (!source && row.estimate !== true) return `${id}: say where the sizes come from (source: your shop, a page) or flag them (estimate: true); none is built in`;
  return null;
}
