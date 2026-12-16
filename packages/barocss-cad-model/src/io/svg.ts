import { subtractHatchText } from '../drawing/hatchClearance';
import { hatchSectionCircles } from '../drawing/svgCircleHatch';
// The sheet as SVG: one user unit per millimetre, so the file prints at the drawing's scale. Arcs are
// exact SVG elliptical arcs (a projected circle's principal axes from its conjugate semi-diameters).
import { refusal } from '../engine/refusal';
import { PENS, hatch, type Mark, type Sheet } from '../drawing/sheet';

const n = (v: number) => { const r = Math.round(v * 1e4) / 1e4; return Object.is(r, -0) ? '0' : String(r); };
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The SVG path data of an arc `center + u·cos t + v·sin t` (t0 to t1). */
export function arcPath(center: readonly number[], u: readonly number[], v: readonly number[], t0: number, t1: number): string {
  if (
    !Number.isFinite(t0) || !Number.isFinite(t1)
    || !Number.isFinite(center[0]) || !Number.isFinite(center[1])
    || !Number.isFinite(u[0]) || !Number.isFinite(u[1])
    || !Number.isFinite(v[0]) || !Number.isFinite(v[1])
  ) {
    throw refusal('DRAWING_OPTIONS', 'SVG arc mark contains non-finite parameters');
  }
  if (Math.abs(t1 - t0) > 2 * Math.PI + 1e-3) {
    throw refusal('DRAWING_OPTIONS', `SVG arc sweep (${t1 - t0} rad) exceeds a full turn (2π)`);
  }
  const at = (t: number) => [center[0] + u[0] * Math.cos(t) + v[0] * Math.sin(t), center[1] + u[1] * Math.cos(t) + v[1] * Math.sin(t)];
  // Principal axes: where |p − c| is extreme, tan 2t = 2 u·v / (|u|² − |v|²).
  const uu = u[0] * u[0] + u[1] * u[1], vv = v[0] * v[0] + v[1] * v[1], uv = u[0] * v[0] + u[1] * v[1];
  const ts = 0.5 * Math.atan2(2 * uv, uu - vv);
  const A = [u[0] * Math.cos(ts) + v[0] * Math.sin(ts), u[1] * Math.cos(ts) + v[1] * Math.sin(ts)];
  const B = [-u[0] * Math.sin(ts) + v[0] * Math.cos(ts), -u[1] * Math.sin(ts) + v[1] * Math.cos(ts)];
  const rx = Math.hypot(A[0], A[1]), ry = Math.hypot(B[0], B[1]), rot = Math.atan2(A[1], A[0]) * 180 / Math.PI;
  const sweep = u[0] * v[1] - u[1] * v[0] > 0 ? 1 : 0;
  // A whole turn is two half arcs (an SVG arc cannot end where it starts).
  const spans = t1 - t0 >= 2 * Math.PI - 1e-9 ? [[t0, t0 + Math.PI], [t0 + Math.PI, t1]] : [[t0, t1]];
  const s = at(t0);
  return `M${n(s[0])} ${n(s[1])}` + spans.map(([a, b]) => { const e = at(b); return `A${n(rx)} ${n(ry)} ${n(rot)} ${b - a > Math.PI ? 1 : 0} ${sweep} ${n(e[0])} ${n(e[1])}`; }).join('');
}

function markSvg(m: Mark): string {
  if (m.kind === 'fill') return `<path d="M${m.points.map(p => `${n(p[0])} ${n(p[1])}`).join('L')}Z" fill="#000" stroke="none"/>`;
  if (m.kind === 'text') {
    const rot = m.angle ? ` transform="rotate(${n(-m.angle)} ${n(m.at[0])} ${n(m.at[1])})"` : '';
    return `<text fill="#000" stroke="none" x="${n(m.at[0])}" y="${n(m.at[1])}" font-size="${n(m.size)}"${m.anchor === 'start' ? '' : ` text-anchor="${esc(m.anchor)}"`}${m.bold ? ' font-weight="bold"' : ''}${rot}>${esc(m.text)}</text>`;
  }
  if (m.kind === 'hatch') {
    const lines = m.svgCircleHatch ? hatchSectionCircles(m.svgCircleHatch, m.spacing, m.angle) : hatch(m.rings, m.spacing, m.angle);
    return (m.svgTextExclusions?.length ? subtractHatchText(lines, m.svgTextExclusions) : lines).map(markSvg).join('');
  }
  const pen = PENS[m.pen], style = `stroke-width="${pen.width}"${pen.dash ? ` stroke-dasharray="${pen.dash.join(' ')}"` : ''}`;
  if (m.kind === 'line') return `<line x1="${n(m.a[0])}" y1="${n(m.a[1])}" x2="${n(m.b[0])}" y2="${n(m.b[1])}" ${style}/>`;
  if (m.kind === 'polyline') return `<polyline points="${m.points.map(p => `${n(p[0])},${n(p[1])}`).join(' ')}" ${style}/>`;
  return `<path d="${arcPath(m.center, m.u, m.v, m.t0, m.t1)}" ${style}/>`;
}

/** Marks as SVG elements. */
export const marksSvg = (marks: readonly Mark[]) => marks.map(markSvg).join('');

/** Sheet groups keep target identity separate from dimension/datum identity when selected or picked. */
export type SheetAnnotationSelection = { kind: 'dimension' | 'note' | 'arc-centerline' | 'center-mark-group' | 'bisector-centerline' | 'virtual-sharp' | 'center-of-mass' | 'ordinate-group' | 'baseline-group' | 'hole-table' | 'revision-marker' | 'inspection-item' | 'edge-condition'; id: string };
export function sheetGroupsSvg(sheet: Sheet, selected?: string | SheetAnnotationSelection | null, selectedTarget?: string | null,
  selectedFrame?: string | null, selectedDimensions: readonly string[] = []): string {
  return sheet.groups.map(g => {
    const roleClass = g.edgeCondition ? 'edge-condition' : g.inspectionItem ? 'inspection-item' : g.revisionMarker ? 'revision-marker' : g.holeTable ? 'hole-table' : g.baselineGroup ? 'baseline-group' : g.ordinateGroup ? 'ordinate-group' : g.centerOfMass ? 'center-of-mass' : g.virtualSharp ? 'virtual-sharp' : g.bisectorCenterline ? 'bisector-centerline' : g.centerMarkGroup ? 'center-mark-group' : g.arcCenterline ? 'arc-centerline' : g.bendLine ? 'bend-line' : g.bendNote ? 'bend-note' : g.flatPattern ? 'flat-pattern' : g.role;
    const active = g.standaloneFrame ? selectedFrame : g.datumTarget ? selectedTarget
      : typeof selected === 'string' ? selected : selected?.kind === roleClass ? selected.id : null;
    const identity = g.standaloneFrame ? 'data-standalone-frame' : g.datumTarget ? 'data-datum-target' : g.edgeCondition ? 'data-edge-condition' : g.inspectionItem ? 'data-inspection-item' : g.revisionMarker ? 'data-revision-marker' : g.holeTable ? 'data-hole-table' : g.baselineGroup ? 'data-baseline-group' : g.ordinateGroup ? 'data-ordinate-group' : g.centerOfMass ? 'data-center-of-mass' : g.virtualSharp ? 'data-virtual-sharp' : g.bisectorCenterline ? 'data-bisector-centerline' : g.centerMarkGroup ? 'data-center-mark-group' : g.arcCenterline ? 'data-arc-centerline' : g.flatPattern ? 'data-flat-pattern' : 'data-dim';
    const bendAttr = g.bendLine ? ` data-bend-direction="${g.bendLine}"` : '';
    const grouped = g.role === 'dimension' && g.id !== undefined && selectedDimensions.includes(g.id);
    return `<g class="${esc(roleClass)}${grouped || (active && g.id === active) ? ' sel' : ''}"${g.view ? ` data-view="${esc(g.view)}"` : ''}${g.id ? ` ${identity}="${esc(g.id)}"` : ''}${bendAttr}>${g.marks.map(markSvg).join('')}</g>`;
  }).join('\n');
}

/** XML 1.0 Fifth Edition, Char production. Check JS code points before UTF-8 encoding can replace lone surrogates.
 * Export-only: inline sheetGroupsSvg/marksSvg must remain renderable so the user can repair a bad annotation.
 */
function checkedXml(svg: string): string {
  for (let offset = 0; offset < svg.length;) {
    const point = svg.codePointAt(offset)!;
    if (!(point === 0x9 || point === 0xA || point === 0xD || (point >= 0x20 && point <= 0xD7FF)
      || (point >= 0xE000 && point <= 0xFFFD) || (point >= 0x10000 && point <= 0x10FFFF))) {
      throw refusal('VALUE', `SVG export refused: XML 1.0 does not allow U+${point.toString(16).toUpperCase().padStart(4, '0')} at UTF-16 offset ${offset}. Remove this character from the drawing text or title and try again.`);
    }
    offset += point > 0xFFFF ? 2 : 1;
  }
  return svg;
}

/** A standalone SVG file of the sheet, printing at true size. */
export function sheetSvg(sheet: Sheet, title: string): string {
  const [W, H] = sheet.size;
  return checkedXml(`<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}mm" height="${H}mm" viewBox="0 0 ${W} ${H}">
<title>${esc(title)}</title>
<rect width="${W}" height="${H}" fill="#fff"/>
<g fill="none" stroke="#000" stroke-linecap="round" stroke-linejoin="round" font-family="Helvetica, Arial, sans-serif">
${sheetGroupsSvg(sheet)}
</g>
</svg>
`);
}

/** 11 ④: every sheet of a drawing set as its own SVG file (the title names the sheet when there are several). */
export const sheetsSvg = (sheets: readonly Sheet[], title: string): string[] => sheets.map((s, k) => sheetSvg(s, sheets.length > 1 ? `${title} — sheet ${k + 1} of ${sheets.length}` : title));
