// DXF group-code pair parser (extracted from sketch/dxfRead.ts to break dxfRead <-> dxfUnderlay cycle).
import { refusal } from '../engine/refusal';

/** The file as (code, value) pairs. */
export function pairsOf(text: string): [number, string][] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  if (lines.length % 2) throw refusal('DXF_MALFORMED', 'an odd number of lines: a group code without its value');
  const out: [number, string][] = [];
  for (let i = 0; i < lines.length; i += 2) {
    const code = Number(lines[i].trim());
    if (!Number.isInteger(code)) throw refusal('DXF_MALFORMED', `line ${i + 1}: "${lines[i].trim().slice(0, 20)}" is not a group code`);
    out.push([code, lines[i + 1].trim()]);
  }
  return out;
}
