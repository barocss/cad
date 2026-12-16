// The sheet as a one-page vector PDF at true size: lines and polylines as paths, arcs as cubic Béziers
// (a quarter turn or less each), text in the standard Helvetica fonts (WinAnsi, so Ø and ° print).
import { refusal } from '../engine/refusal';
import { PENS, hatch, type Mark, type Sheet } from '../drawing/sheet';
import { textWidth } from '../drawing/text';
import { MM_PER_INCH } from '../util/units';

const PT = 72 / MM_PER_INCH;
const n = (v: number) => { const r = Math.round(v * 1e4) / 1e4; return Object.is(r, -0) ? '0' : String(r); };

/** Characters that the selected PDF text mode (`'text'` WinAnsi fonts or `'outline'` vector strokes) cannot represent accurately. */
export function pdfMissing(sheet: Sheet, options: PdfExportOptions = {}): string[] {
  const out = new Set<string>();
  if (options.textMode === 'outline') {
    for (const g of sheet.groups) for (const m of g.marks) if (m.kind === 'text') for (const ch of m.text) {
      if (!isOutlineCharSupported(ch)) out.add(ch);
    }
    return [...out];
  }
  const ok = new Set(['…', 'Ø', 'ø', '°', '±', '×', '·', '–', '—', '’']);
  for (const g of sheet.groups) for (const m of g.marks) if (m.kind === 'text') for (const ch of m.text) { const c = ch.charCodeAt(0); if (!ok.has(ch) && (c < 0x20 || (c > 0x7e && (c < 0xa0 || c > 0xff)))) out.add(ch); }
  return [...out];
}
/** WinAnsi bytes of a string (characters outside it print as ?), escaped for a PDF string. */
function winAnsi(s: string): string {
  const special: Record<string, number> = { '…': 0x85, 'Ø': 0xd8, 'ø': 0xf8, '°': 0xb0, '±': 0xb1, '×': 0xd7, '·': 0xb7, '–': 0x96, '—': 0x97, '’': 0x92 };
  let out = '';
  for (const ch of s) {
    const c = special[ch] ?? ch.charCodeAt(0);
    const b = c < 0x20 || (c > 0x7e && !special[ch] && (c < 0xa0 || c > 0xff)) ? 0x3f : c;
    out += b === 0x28 || b === 0x29 || b === 0x5c ? '\\' + String.fromCharCode(b) : b > 0x7e ? '\\' + b.toString(8).padStart(3, '0') : String.fromCharCode(b);
  }
  return out;
}


export type PdfTextMode = 'text' | 'outline';
export interface PdfExportOptions {
  /** `'text'` (default): real selectable PDF text using Type1 Helvetica fonts. `'outline'`: vector stroke glyph paths. */
  textMode?: PdfTextMode;
}

/** Minimal single-stroke vector glyph polylines on a 0..6 x 0..8 baseline-up grid for optional `'outline'` PDF export. */
const OUTLINE_GLYPHS: Record<string, readonly (readonly [number, number][])[]> = {
  '0': [[[1, 0], [5, 0], [5, 8], [1, 8], [1, 0]], [[1, 1], [5, 7]]],
  '1': [[[2, 6], [3, 8], [3, 0]], [[1, 0], [5, 0]]],
  '2': [[[1, 6.5], [2, 8], [4, 8], [5, 6.5], [5, 5], [1, 0], [5, 0]]],
  '3': [[[1, 7], [2, 8], [4, 8], [5, 6.5], [5, 5], [3.5, 4], [2, 4]], [[3.5, 4], [5, 3], [5, 1.5], [4, 0], [2, 0], [1, 1]]],
  '4': [[[4, 0], [4, 8], [1, 2.5], [5.5, 2.5]]],
  '5': [[[5, 8], [1.5, 8], [1.5, 4.5], [4, 4.5], [5, 3.5], [5, 1], [4, 0], [2, 0], [1, 1]]],
  '6': [[[4.5, 7.5], [3.5, 8], [2, 8], [1, 6], [1, 1.5], [2, 0], [4, 0], [5, 1.5], [5, 3.5], [4, 4.5], [1, 4.5]]],
  '7': [[[1, 8], [5, 8], [2.2, 0]]],
  '8': [[[2, 4], [1, 5], [1, 7], [2, 8], [4, 8], [5, 7], [5, 5], [4, 4], [2, 4], [1, 3], [1, 1], [2, 0], [4, 0], [5, 1], [5, 3], [4, 4]]],
  '9': [[[5, 3.5], [2, 3.5], [1, 4.5], [1, 6.5], [2, 8], [4, 8], [5, 6.5], [5, 2], [4, 0], [2.5, 0], [1.5, 0.5]]],
  A: [[[1, 0], [3, 8], [5, 0]], [[1.8, 3], [4.2, 3]]],
  B: [[[1, 0], [1, 8], [4, 8], [5, 7], [5, 5], [4, 4], [1, 4]], [[4, 4], [5, 3], [5, 1], [4, 0], [1, 0]]],
  C: [[[5, 6.5], [4, 8], [2, 8], [1, 6.5], [1, 1.5], [2, 0], [4, 0], [5, 1.5]]],
  D: [[[1, 0], [1, 8], [3.5, 8], [5, 6.5], [5, 1.5], [3.5, 0], [1, 0]]],
  E: [[[5, 8], [1, 8], [1, 0], [5, 0]], [[1, 4], [4, 4]]],
  F: [[[5, 8], [1, 8], [1, 0]], [[1, 4], [4, 4]]],
  G: [[[5, 6.5], [4, 8], [2, 8], [1, 6.5], [1, 1.5], [2, 0], [4, 0], [5, 1.5], [5, 4], [3, 4]]],
  H: [[[1, 0], [1, 8]], [[5, 0], [5, 8]], [[1, 4], [5, 4]]],
  I: [[[1.5, 8], [4.5, 8]], [[3, 8], [3, 0]], [[1.5, 0], [4.5, 0]]],
  J: [[[4.5, 8], [4.5, 1.5], [3.5, 0], [2, 0], [1, 1.5]]],
  K: [[[1, 0], [1, 8]], [[5, 8], [1, 3.5]], [[2.2, 4.8], [5, 0]]],
  L: [[[1, 8], [1, 0], [5, 0]]],
  M: [[[1, 0], [1, 8], [3, 4], [5, 8], [5, 0]]],
  N: [[[1, 0], [1, 8], [5, 0], [5, 8]]],
  O: [[[2, 0], [4, 0], [5, 1.5], [5, 6.5], [4, 8], [2, 8], [1, 6.5], [1, 1.5], [2, 0]]],
  P: [[[1, 0], [1, 8], [4, 8], [5, 7], [5, 5], [4, 4], [1, 4]]],
  Q: [[[2, 0], [4, 0], [5, 1.5], [5, 6.5], [4, 8], [2, 8], [1, 6.5], [1, 1.5], [2, 0]], [[3.5, 2], [5.5, -0.5]]],
  R: [[[1, 0], [1, 8], [4, 8], [5, 7], [5, 5], [4, 4], [1, 4]], [[3.2, 4], [5, 0]]],
  S: [[[5, 6.8], [4, 8], [2, 8], [1, 6.8], [1, 5.2], [5, 3], [5, 1.2], [4, 0], [2, 0], [1, 1.2]]],
  T: [[[0.5, 8], [5.5, 8]], [[3, 8], [3, 0]]],
  U: [[[1, 8], [1, 1.5], [2, 0], [4, 0], [5, 1.5], [5, 8]]],
  V: [[[1, 8], [3, 0], [5, 8]]],
  W: [[[0.8, 8], [2, 0], [3, 4.5], [4, 0], [5.2, 8]]],
  X: [[[1, 0], [5, 8]], [[1, 8], [5, 0]]],
  Y: [[[1, 8], [3, 4], [5, 8]], [[3, 4], [3, 0]]],
  Z: [[[1, 8], [5, 8], [1, 0], [5, 0]]],
  '.': [[[2.8, 0], [3.2, 0], [3.2, 0.8], [2.8, 0.8], [2.8, 0]]],
  ',': [[[3, 1], [3, 0], [2.2, -1]]],
  ':': [[[2.8, 1], [3.2, 1], [3.2, 1.8], [2.8, 1.8], [2.8, 1]], [[2.8, 5], [3.2, 5], [3.2, 5.8], [2.8, 5.8], [2.8, 5]]],
  '-': [[[1.5, 4], [4.5, 4]]],
  '–': [[[1, 4], [5, 4]]],
  '—': [[[0.5, 4], [5.5, 4]]],
  '−': [[[1.2, 4], [4.8, 4]]],
  '+': [[[1, 4], [5, 4]], [[3, 2], [3, 6]]],
  '=': [[[1, 5], [5, 5]], [[1, 3], [5, 3]]],
  '/': [[[1, 0], [5, 8]]],
  '\\': [[[1, 8], [5, 0]]],
  '(': [[[4, 8], [2.5, 6.5], [2, 4], [2.5, 1.5], [4, 0]]],
  ')': [[[2, 8], [3.5, 6.5], [4, 4], [3.5, 1.5], [2, 0]]],
  '[': [[[4, 8], [2, 8], [2, 0], [4, 0]]],
  ']': [[[2, 8], [4, 8], [4, 0], [2, 0]]],
  '{': [[[4.2, 8], [3, 7.2], [3, 4.8], [2, 4], [3, 3.2], [3, 0.8], [4.2, 0]]],
  '}': [[[1.8, 8], [3, 7.2], [3, 4.8], [4, 4], [3, 3.2], [3, 0.8], [1.8, 0]]],
  '|': [[[3, 8], [3, 0]]],
  '<': [[[5, 6.5], [1, 4], [5, 1.5]]],
  '>': [[[1, 6.5], [5, 4], [1, 1.5]]],
  '"': [[[2, 8], [2, 5.5]], [[4, 8], [4, 5.5]]],
  "'": [[[3, 8], [3, 5.5]]],
  '’': [[[3.2, 8], [3.2, 6.5], [2.4, 5.5]]],
  '`': [[[2.2, 8], [3.5, 6]]],
  '^': [[[1.2, 5.5], [3, 8], [4.8, 5.5]]],
  '~': [[[1, 3.5], [2, 4.8], [4, 3.2], [5, 4.5]]],
  ';': [[[2.8, 5], [3.2, 5], [3.2, 5.8], [2.8, 5.8], [2.8, 5]], [[3, 1], [3, 0], [2.2, -1]]],
  '!': [[[3, 8], [3, 2.5]], [[2.8, 0], [3.2, 0], [3.2, 0.8], [2.8, 0.8], [2.8, 0]]],
  '?': [[[1.2, 6.2], [2, 8], [4, 8], [5, 6.5], [4.8, 5], [3, 3.8], [3, 2.5]], [[2.8, 0], [3.2, 0], [3.2, 0.8], [2.8, 0.8], [2.8, 0]]],
  '*': [[[3, 6.2], [3, 1.8]], [[1.1, 5.1], [4.9, 2.9]], [[1.1, 2.9], [4.9, 5.1]]],
  '#': [[[2, 8], [1.5, 0]], [[4.5, 8], [4, 0]], [[0.8, 5.3], [5.2, 5.3]], [[0.8, 2.7], [5.2, 2.7]]],
  '$': [[[4.8, 6.5], [3.8, 7.5], [2, 7.5], [1.2, 6.2], [1.5, 4.8], [4.5, 3.5], [4.8, 1.8], [4, 0.5], [2, 0.5], [1.2, 1.5]], [[3, 8.2], [3, -0.2]]],
  '&': [[[5, 0], [1.2, 5.5], [2, 8], [4, 8], [4.5, 6.5], [1.2, 3.5], [1, 1.5], [2, 0], [3.8, 0], [5, 2.5]]],
  '@': [[[4.2, 2.5], [3.5, 2], [2.5, 2], [2, 3], [2.2, 4.8], [3.5, 5.5], [4.5, 4.5], [4.2, 2.2], [5, 2], [5.2, 6], [4, 8], [2, 8], [0.8, 6], [0.8, 2], [2, 0], [4.5, 0]]],
  '…': [[[1, 0.2], [1.4, 0.2], [1.4, 0.8], [1, 0.8], [1, 0.2]], [[2.8, 0.2], [3.2, 0.2], [3.2, 0.8], [2.8, 0.8], [2.8, 0.2]], [[4.6, 0.2], [5, 0.2], [5, 0.8], [4.6, 0.8], [4.6, 0.2]]],
  '·': [[[2.8, 3.7], [3.2, 3.7], [3.2, 4.3], [2.8, 4.3], [2.8, 3.7]]],
  '°': [[[2.5, 6.5], [3.5, 6.5], [3.8, 7.2], [3.5, 7.9], [2.5, 7.9], [2.2, 7.2], [2.5, 6.5]]],
  '±': [[[1, 5], [5, 5]], [[3, 3], [3, 7]], [[1, 1.5], [5, 1.5]]],
  '×': [[[1.2, 2.2], [4.8, 5.8]], [[1.2, 5.8], [4.8, 2.2]]],
  'Ø': [[[2, 1], [4, 1], [5, 2.5], [5, 5.5], [4, 7], [2, 7], [1, 5.5], [1, 2.5], [2, 1]], [[1, 0], [5, 8]]],
  'ø': [[[2, 0.7], [4, 0.7], [4.8, 1.8], [4.8, 4], [4, 5.1], [2, 5.1], [1.2, 4], [1.2, 1.8], [2, 0.7]], [[1, 0], [5, 5.8]]],
  '∅': [[[2, 1], [4, 1], [5, 2.5], [5, 5.5], [4, 7], [2, 7], [1, 5.5], [1, 2.5], [2, 1]], [[1, 0], [5, 8]]],
  '⌀': [[[2, 1], [4, 1], [5, 2.5], [5, 5.5], [4, 7], [2, 7], [1, 5.5], [1, 2.5], [2, 1]], [[1, 0], [5, 8]]],
  '○': [[[2, 1.5], [4, 1.5], [5, 2.8], [5, 5.2], [4, 6.5], [2, 6.5], [1, 5.2], [1, 2.8], [2, 1.5]]],
  '_': [[[0.5, -0.5], [5.5, -0.5]]],
  '%': [[[1.5, 6.5], [2.5, 6.5], [2.5, 7.5], [1.5, 7.5], [1.5, 6.5]], [[1, 0], [5, 8]], [[3.5, 0.5], [4.5, 0.5], [4.5, 1.5], [3.5, 1.5], [3.5, 0.5]]],
};

function isOutlineCharSupported(ch: string): boolean {
  if (ch === ' ') return true;
  if (OUTLINE_GLYPHS[ch]) return true;
  return ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z')) && !!OUTLINE_GLYPHS[ch.toUpperCase()];
}

function outlineGlyphStrokes(ch: string): readonly (readonly [number, number][])[] {
  if (ch === ' ') return [];
  if (OUTLINE_GLYPHS[ch]) return OUTLINE_GLYPHS[ch];
  if (ch >= 'a' && ch <= 'z') {
    const up = OUTLINE_GLYPHS[ch.toUpperCase()];
    if (up) return up.map(poly => poly.map(([x, y]) => [x, y * 0.72]));
  }
  return [[[1, 0], [5, 0], [5, 8], [1, 8], [1, 0]]];
}

function textOutlineOps(m: Extract<Mark, { kind: 'text' }>): string {
  const a = (m.angle ?? 0) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  const scale = m.size / 8;
  const adv = m.size * 0.62;
  const totalW = m.text.length * adv;
  const shift = m.anchor === 'middle' ? totalW / 2 : m.anchor === 'end' ? totalW : 0;
  const x0 = m.at[0] - shift * c, y0 = m.at[1] + shift * s;
  const strokeW = m.size * (m.bold ? 0.1 : 0.065);
  let ops = `${n(strokeW)} w [] 0 d `;
  let cursor = 0;
  for (const ch of m.text) {
    for (const poly of outlineGlyphStrokes(ch)) {
      if (poly.length < 2) continue;
      ops += poly.map(([gx, gy], idx) => {
        const lx = cursor + gx * scale;
        const ly = -gy * scale;
        const px = x0 + lx * c + ly * s;
        const py = y0 - lx * s + ly * c;
        return `${n(px)} ${n(py)} ${idx ? 'l' : 'm'}`;
      }).join(' ') + ' S ';
    }
    cursor += adv;
  }
  return ops + '\n';
}

function markOps(m: Mark, textMode: PdfTextMode = 'text'): string {
  if (m.kind === 'fill') return `${m.points.map((p, k) => `${n(p[0])} ${n(p[1])} ${k ? 'l' : 'm'}`).join(' ')} h f\n`;
  if (m.kind === 'text') {
    if (textMode === 'outline') return textOutlineOps(m);
    const a = (m.angle ?? 0) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), w = textWidth(m.text, m.size, !!m.bold);
    const shift = m.anchor === 'middle' ? w / 2 : m.anchor === 'end' ? w : 0;
    // The page is drawn y down, so the text matrix flips its own y back up.
    const x = m.at[0] - shift * c, y = m.at[1] + shift * s;
    return `BT /${m.bold ? 'F2' : 'F1'} 1 Tf ${n(m.size * c)} ${n(-m.size * s)} ${n(-m.size * s)} ${n(-m.size * c)} ${n(x)} ${n(y)} Tm (${winAnsi(m.text)}) Tj ET\n`;
  }
  if (m.kind === 'hatch') return hatch(m.rings, m.spacing, m.angle).map(k => markOps(k, textMode)).join('');
  const pen = PENS[m.pen], style = `${pen.width} w ${pen.dash ? `[${pen.dash.join(' ')}] 0 d` : '[] 0 d'}`;
  if (m.kind === 'line') return `${style} ${n(m.a[0])} ${n(m.a[1])} m ${n(m.b[0])} ${n(m.b[1])} l S\n`;
  if (m.kind === 'polyline') return `${style} ${m.points.map((p, k) => `${n(p[0])} ${n(p[1])} ${k ? 'l' : 'm'}`).join(' ')} S\n`;
  // An arc of the ellipse: each piece the affine image of a circular arc's Bézier.
  if (
    !Number.isFinite(m.t0) || !Number.isFinite(m.t1)
    || !Number.isFinite(m.center[0]) || !Number.isFinite(m.center[1])
    || !Number.isFinite(m.u[0]) || !Number.isFinite(m.u[1])
    || !Number.isFinite(m.v[0]) || !Number.isFinite(m.v[1])
  ) {
    throw refusal('DRAWING_OPTIONS', 'PDF arc mark contains non-finite parameters');
  }
  const span = m.t1 - m.t0;
  if (!Number.isFinite(span) || Math.abs(span) > 2 * Math.PI + 1e-3) {
    throw refusal('DRAWING_OPTIONS', `PDF arc sweep (${span} rad) exceeds a full turn (2π)`);
  }
  const at = (t: number) => [m.center[0] + m.u[0] * Math.cos(t) + m.v[0] * Math.sin(t), m.center[1] + m.u[1] * Math.cos(t) + m.v[1] * Math.sin(t)];
  const tan = (t: number) => [-m.u[0] * Math.sin(t) + m.v[0] * Math.cos(t), -m.u[1] * Math.sin(t) + m.v[1] * Math.cos(t)];
  const pieces = Math.max(1, Math.ceil(Math.abs(span) / (Math.PI / 2) - 1e-9)), dt = span / pieces, k = 4 / 3 * Math.tan(dt / 4);
  const s0 = at(m.t0); let ops = `${style} ${n(s0[0])} ${n(s0[1])} m`;
  for (let i = 0; i < pieces; i++) {
    const a = m.t0 + i * dt, b = a + dt, pa = at(a), pb = at(b), ta = tan(a), tb = tan(b);
    ops += ` ${n(pa[0] + k * ta[0])} ${n(pa[1] + k * ta[1])} ${n(pb[0] - k * tb[0])} ${n(pb[1] - k * tb[1])} ${n(pb[0])} ${n(pb[1])} c`;
  }
  return ops + ' S\n';
}

/** The sheet as a one-page PDF. */
export const sheetPdf = (sheet: Sheet, title: string, options?: PdfExportOptions): Uint8Array => sheetsPdf([sheet], title, options);

/** 11 ④: a drawing set as one PDF, a page for each sheet at its own size. One sheet gives the file `sheetPdf` always did. */
export function sheetsPdf(sheets: readonly Sheet[], title: string, options: PdfExportOptions = {}): Uint8Array {
  const textMode: PdfTextMode = options.textMode === 'outline' ? 'outline' : 'text';
  const page = (sheet: Sheet) => { const [W, H] = sheet.size; return { W, H, content: `1 J 1 j 0 G 0 g\n${n(PT)} 0 0 ${n(-PT)} 0 ${n(H * PT)} cm\n` + sheet.groups.flatMap(g => g.marks.map(m => markOps(m, textMode))).join('') }; };
  const pages = sheets.map(page);
  // (Objects: catalog, pages, the first page, its two fonts and content; each later page and its content; the info.)
  const pageObj = (k: number) => k === 0 ? 3 : 5 + 2 * k, contentObj = (k: number) => k === 0 ? 6 : 6 + 2 * k;
  const pageDict = (k: number) => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n(pages[k].W * PT)} ${n(pages[k].H * PT)}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents ${contentObj(k)} 0 R >>`;
  const stream = (k: number) => `<< /Length ${pages[k].content.length} >>\nstream\n${pages[k].content}endstream`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pages.map((_, k) => `${pageObj(k)} 0 R`).join(' ')}] /Count ${pages.length} >>`,
    pageDict(0),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    stream(0),
  ];
  for (let k = 1; k < pages.length; k++) objects.push(pageDict(k), stream(k));
  objects.push(`<< /Title (${winAnsi(title)}) /Producer (barocss cad-studio) >>`);
  let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const offsets: number[] = [];
  objects.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info ${objects.length} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  // Every character is a single byte (the escapes above keep strings 7-bit except the header).
  return Uint8Array.from(out, ch => ch.charCodeAt(0) & 0xff);
}
