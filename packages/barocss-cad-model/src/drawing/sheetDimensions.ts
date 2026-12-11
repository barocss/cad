// Dimension formatting, tolerance text, arrow policy, and dimension mark rendering.
import { applyDimensionTemplate, closestDetailRim, fmtMM, valueText, type Resolved } from './dimensions';
import { extensionJogGeometry } from './extensionJog';
import { foreshortenGeometry } from './foreshorten';
import { add, arrow, basicBox, dot, dot2, GAP, ordinaryTextHeight, OVER, PENS, sub, unit, type Mark } from './sheetTypes';
import {
  deviationPair, formatFractionalInch, formatLength, lengthFormats, MAX_PRECISION, PLAIN,
  UNPRINTABLE_TOLERANCE, withDigits, type DeviationPair, type DrawingUnits, type LengthFormat,
  type StandardPreset, type UnitPrecision,
} from './standard';
import { textCorners, textWidth } from './text';
import { dimensionDecimalsAvailable, precisionOk, type DrawingSettings, type Tolerance, type XY } from './types';
import { toSheet, type ViewPlacement } from './views';

export function dimensionText(r: Extract<Resolved, { ok: true }>, callout?: (edge: string, diameter?: number, f?: LengthFormat) => string | null, f: LengthFormat = fmtMM): string {
  const base = (r.kind === 'diameter' && callout ? callout(r.dim.edge, r.value, f) : null) ?? valueText(r, f);
  return r.dim.count ? `${r.dim.count}× ${base.replace(/^\d+× /, '')}` : base;
}

export function withShownText(r: Extract<Resolved, { ok: true }>, callout: ((edge: string, diameter?: number, f?: LengthFormat) => string | null) | undefined, p: StandardPreset, settings?: DrawingSettings): Resolved {
  const decimals = r.dim.displayDecimals;
  if (precisionOk(decimals) && dimensionDecimalsAvailable(r.dim, settings ?? p)) {
    const rawText = r.kind === 'angle' ? `${r.value.toFixed(decimals)}°`
      : formatLength(r.value, { ...p, precision: { ...p.precision, [p.units]: decimals } });
    const text = applyDimensionTemplate(rawText, r.dim.template);
    return { ...r, text, alt: undefined, shownPrecision: undefined, fractionFallback: undefined };
  }
  const tol = r.kind !== 'angle' && r.dim.tol && r.dim.tol.kind !== 'fit' ? r.dim.tol : null;
  const shownPrecision: UnitPrecision = {};
  let fractionFallback: 'below-grid' | undefined;
  const textIn = (u: DrawingUnits): string => {
    const initial = tol ? deviationsOf(tol, '', p, u, r.value).digits : undefined;
    let digits = initial;
    for (let pass = 0; pass <= MAX_PRECISION; pass++) {
      const q = digits === undefined ? p : withDigits(p, u, digits), f = lengthFormats(q), state = { digits: Math.max(digits ?? 0, tol ? deviationsOf(tol, '', q, u, r.value).digits : 0) };
      const format = u === p.units ? f.primary : f.secondary!;
      const canFraction = u === 'inch' && p.inchFraction !== undefined && r.kind !== 'angle' && r.kind !== 'chamfer' && !r.dim.tol && !r.dim.basic;
      const calloutText = canFraction && r.kind === 'diameter' && callout ? callout(r.dim.edge, r.value, format) : null;
      const activeFormat: LengthFormat = canFraction && calloutText === null
        ? Object.assign((mm: number, places?: 2 | 3 | 4) => {
            const res = formatFractionalInch(mm, p.inchFraction!);
            if (res.ok) return res.text;
            if (res.reason === 'below-grid') fractionFallback = 'below-grid';
            return format(mm, places);
          }, { unit: format.unit, pairs: format.pairs, at: format.at })
        : format;
      const text = calloutText !== null
        ? (r.dim.count ? `${r.dim.count}× ${calloutText.replace(/^\d+× /, '')}` : calloutText)
        : dimensionText(r, canFraction ? undefined : callout, tol ? trackFormatPrecision(activeFormat, state) : activeFormat);
      if (!tol || state.digits <= (digits ?? 0)) { if (digits !== initial) shownPrecision[u] = digits; return text; }
      digits = state.digits;
    }
    throw new RangeError('Drawing callout precision did not settle.');
  };
  const rawText = textIn(p.units), text = applyDimensionTemplate(rawText, r.dim.template), alt = p.dual && r.kind !== 'angle' ? textIn(otherUnit(p)) : undefined;
  return { ...r, text, ...(alt === undefined ? {} : { alt }), ...(Object.keys(shownPrecision).length ? { shownPrecision } : r.shownPrecision ? { shownPrecision: undefined } : {}), ...(fractionFallback ? { fractionFallback } : r.fractionFallback ? { fractionFallback: undefined } : {}) };
}

function trackFormatPrecision(f: LengthFormat, state: { digits: number }): LengthFormat {
  return Object.assign((mm: number, places?: 2 | 3 | 4) => f(mm, places), { unit: f.unit, pairs: f.pairs, ...(f.at ? { at: (digits: number): LengthFormat => { state.digits = Math.max(state.digits, digits); return trackFormatPrecision(f.at!(digits), state); } } : {}) });
}

export function readAngle(dir: XY): number {
  let angle = -Math.atan2(dir[1], dir[0]) * 180 / Math.PI;
  if (angle > 90.001) angle -= 180; else if (angle < -89.999) angle += 180;
  return Math.round(angle * 1000) / 1000;
}

export function deviationsOf(t: Extract<Tolerance, { kind: 'symmetric' | 'deviation' }>, unitStr: string, p: StandardPreset, u: DrawingUnits, nominal = 0): DeviationPair {
  const [up, lo] = t.kind === 'symmetric' ? [t.value, -t.value] : [t.upper, t.lower];
  return unitStr === '°' ? deviationPair(up, lo, PLAIN, 'mm') : deviationPair(up, lo, p, u, nominal);
}

const withUnit = (v: string, unitStr: string) => v === '0' ? v : v + unitStr;

export function toleranceText(t: Tolerance, unitStr = '', p: StandardPreset = PLAIN, u: DrawingUnits = p.units, nominal = 0): string {
  if (t.kind === 'fit') return t.code;
  const d = deviationsOf(t, unitStr, p, u, nominal);
  if (!d.printable) return UNPRINTABLE_TOLERANCE;
  return t.kind === 'symmetric' && d.equal ? `±${d.upper.replace(/^\+/, '')}${unitStr}` : `${withUnit(d.upper, unitStr)}/${withUnit(d.lower, unitStr)}`;
}

const otherUnit = (p: StandardPreset): DrawingUnits => p.units === 'mm' ? 'inch' : 'mm';

export function dimensionLine(r: Extract<Resolved, { ok: true }>, p: StandardPreset): string {
  if (r.shownPrecision) p = { ...p, precision: { ...p.precision, ...r.shownPrecision } };
  const unitStr = r.kind === 'angle' ? '°' : '', part = (v: string, u: DrawingUnits) => r.dim.tol ? `${v} ${toleranceText(r.dim.tol, unitStr, p, u, r.value)}` : v;
  return r.alt === undefined ? part(r.text, p.units) : `${part(r.text, p.units)} [${part(r.alt, otherUnit(p))}]`;
}

export function valueMarks(at: XY, angle: number, anchor: 'start' | 'middle' | 'end', value: string, tol?: Tolerance, unitStr = '', p: StandardPreset = PLAIN, alt?: string, nominal = 0): Mark[] {
  const dv = tol?.kind === 'deviation' && alt === undefined ? deviationsOf(tol, unitStr, p, p.units, nominal) : null;
  const stacked = !!dv?.printable, part = (v: string, u: DrawingUnits) => tol && !stacked ? `${v} ${toleranceText(tol, unitStr, p, u, nominal)}` : v;
  const main = alt === undefined ? part(value, p.units) : `${part(value, p.units)} [${part(alt, otherUnit(p))}]`;
  return dimensionValueMarks(at, angle, anchor, main, p, stacked && dv ? [withUnit(dv.upper, unitStr), withUnit(dv.lower, unitStr)] : null);
}

export function dimensionValueMarks(at: XY, angle: number, anchor: 'start' | 'middle' | 'end', main: string, p: StandardPreset, devs: readonly [string, string] | null): Mark[] {
  const a = angle * Math.PI / 180, x: XY = [Math.cos(a), -Math.sin(a)], up: XY = [-Math.sin(a), -Math.cos(a)];
  const small = ordinaryTextHeight(p);
  const wMain = textWidth(main, p.text, false), wDev = devs ? 0.8 + Math.max(...devs.map(d => textWidth(d, small, false))) : 0, total = wMain + wDev;
  const from = add(at, x, anchor === 'start' ? 0 : anchor === 'middle' ? -total / 2 : -total);
  const marks: Mark[] = [{ kind: 'text', at: from, text: main, size: p.text, anchor: 'start', ...(angle ? { angle } : {}) }];
  if (devs) {
    const col = add(from, x, wMain + 0.8);
    marks.push(
      { kind: 'text', at: add(col, up, p.dimensionText === 'unidirectional' ? small * 0.6 : 1.5), text: devs[0], size: small, anchor: 'start', ...(angle ? { angle } : {}) },
      { kind: 'text', at: add(col, up, p.dimensionText === 'unidirectional' ? -small * 0.6 : -0.6), text: devs[1], size: small, anchor: 'start', ...(angle ? { angle } : {}) },
    );
  }
  return marks;
}

export function linearArrowPolicy(v: ViewPlacement, r: Extract<Resolved, { ok: true; kind: 'linear' }>, span: number, p: StandardPreset, allowManual = true) {
  const override = r.dim.arrowPlacement;
  if (!allowManual || !override || r.dim.auto || v.breaks?.length || !['front', 'top', 'right'].includes(r.dim.view)) return null;
  const auto = span >= 2 * p.arrowLength + 1;
  const a = override.a ? override.a === 'inside' : auto, b = override.b ? override.b === 'inside' : auto;
  const free: [number, number] = [-span / 2 + (a ? p.arrowLength : 0), span / 2 - (b ? p.arrowLength : 0)];
  return { a, b, free, crowded: (a || b) && free[0] >= free[1] };
}

export function textUp(e: XY): XY {
  let n: XY = [e[1], -e[0]];
  if (n[1] > 1e-9 || (Math.abs(n[1]) <= 1e-9 && n[0] > 0)) n = [-n[0], -n[1]];
  return n;
}

function clearOfLine(marks: Mark[], mid: XY, e: XY, free: [number, number], enabled: boolean, basic = false): Mark[] {
  if (!enabled) return marks;
  const quads = marks.flatMap(m => m.kind === 'text' ? [textCorners(m.at, m.text, m.size, m.anchor, m.angle ?? 0, !!m.bold)] : []).flat();
  if (!quads.length) return marks;
  const along = quads.map(q => (q[0] - mid[0]) * e[0] + (q[1] - mid[1]) * e[1]);
  const side = textUp(e);
  const frame = basic ? basicBox(marks)[0] : undefined;
  const half = frame?.kind === 'polyline' ? PENS[frame.pen].width / 2 : 0;
  const bounds = frame?.kind === 'polyline' ? [...quads, ...frame.points] : quads;
  const nearest = Math.min(...bounds.map(q => (q[0] - mid[0]) * side[0] + (q[1] - mid[1]) * side[1])) - half;
  const payloadAlong = basic ? bounds.map(q => (q[0] - mid[0]) * e[0] + (q[1] - mid[1]) * e[1]) : along;
  const fits = Math.min(...payloadAlong) - half >= free[0] && Math.max(...payloadAlong) + half <= free[1];
  if (fits && (!basic || nearest >= PENS.thin.width / 2)) return marks;
  const lift = 1.2 - nearest;
  return lift <= 0 ? marks : marks.map(m => m.kind === 'text' ? { ...m, at: add(m.at, side, lift) } : m);
}

function unidirectional(mid: XY, e: XY, value: string, alt: string | undefined, nominal: number, tol: Tolerance | undefined, free: [number, number], p: StandardPreset): { marks: Mark[]; gap: [number, number] | null } {
  const h = p.text, centred = valueMarks([mid[0], mid[1] + h * 0.35], 0, 'middle', value, tol, '', p, alt, nominal);
  const quads = centred.flatMap(m => m.kind === 'text' ? [textCorners(m.at, m.text, m.size, m.anchor, 0, !!m.bold)] : []).flat();
  const along = quads.map(pt => (pt[0] - mid[0]) * e[0] + (pt[1] - mid[1]) * e[1]);
  const gap: [number, number] = [Math.min(...along) - 1, Math.max(...along) + 1];
  if (gap[0] >= free[0] && gap[1] <= free[1]) return { marks: centred, gap };
  const side = textUp(e), across = quads.map(pt => (pt[0] - mid[0]) * side[0] + (pt[1] - mid[1]) * side[1]), lift = 1.2 - Math.min(...across);
  return { marks: centred.map(m => m.kind === 'text' ? { ...m, at: add(m.at, side, lift) } : m), gap: null };
}

export function dimensionMarks(v: ViewPlacement, r: Extract<Resolved, { ok: true }>, p: StandardPreset = PLAIN, allowManualArrows = true): Mark[] {
  if (r.shownPrecision) p = { ...p, precision: { ...p.precision, ...r.shownPrecision } };
  if (r.kind === 'pcd') {
    const C = toSheet(v, r.center), R = r.radius * v.scale;
    const asDiameter = { ...r, kind: 'diameter', dim: { ...r.dim, kind: 'diameter', edge: '', near: [0, 0, 0] } } as unknown as Extract<Resolved, { ok: true; kind: 'diameter' }>;
    return [{ kind: 'arc', center: C, u: [R, 0], v: [0, R], t0: 0, t1: 2 * Math.PI, pen: 'center', role: 'dimension' }, ...dimensionMarks(v, asDiameter, p)];
  }
  const marks: Mark[] = [];
  const place = toSheet(v, r.dim.place);
  if (r.kind === 'angle') {
    const X = toSheet(v, r.vertex), R = Math.hypot(place[0] - X[0], place[1] - X[1]);
    const f: XY = [r.from[0], -r.from[1]], g: XY = [-r.from[1], -r.from[0]], theta = r.value * Math.PI / 180;
    const u: XY = [f[0] * R, f[1] * R], w: XY = [g[0] * R, g[1] * R];
    const at = (t: number): XY => [X[0] + u[0] * Math.cos(t) + w[0] * Math.sin(t), X[1] + u[1] * Math.cos(t) + w[1] * Math.sin(t)];
    const tangent = (t: number): XY => [-u[0] * Math.sin(t) + w[0] * Math.cos(t), -u[1] * Math.sin(t) + w[1] * Math.cos(t)];
    marks.push({ kind: 'arc', center: X, u, v: w, t0: 0, t1: theta, pen: 'thin', role: 'dimension' });
    const t0 = tangent(0), t1 = tangent(theta);
    marks.push(arrow(at(0), [-t0[0], -t0[1]], p), arrow(at(theta), t1, p));
    for (const dir of [r.from, r.to]) {
      const d: XY = [dir[0], -dir[1]], reach = Math.max(0, ...r.ends.map(e => { const E = toSheet(v, e), q = (E[0] - X[0]) * d[0] + (E[1] - X[1]) * d[1]; return Math.abs((E[0] - X[0]) * d[1] - (E[1] - X[1]) * d[0]) < 1e-6 * (1 + Math.abs(q)) ? q : 0; }));
      if (R > reach + GAP) marks.push({ kind: 'line', a: add(X, d, reach + GAP), b: add(X, d, R + OVER), pen: 'thin', role: 'extension' });
    }
    const mid = at(theta / 2), out = unit(sub(mid, X));
    marks.push(...valueMarks(add(add(mid, out, 2.5), [0, 1.2]), 0, out[0] > 0.3 ? 'start' : out[0] < -0.3 ? 'end' : 'middle', r.text, r.dim.tol, '°', p));
    return marks;
  }
  if (r.kind === 'circle-separation') {
    const A = toSheet(v, r.pointA), B = toSheet(v, r.pointB);
    const span = sub(B, A), len = Math.hypot(span[0], span[1]);
    const d: XY = len > 1e-9 ? unit(span) : [1, 0], n: XY = [-d[1], d[0]];
    const offset = dot2(sub(place, A), n);
    const A2 = add(A, n, offset), B2 = add(B, n, offset), along = sub(B2, A2);
    const e = Math.hypot(along[0], along[1]) > 1e-9 ? unit(along) : d, mid = add(A2, along, 0.5);
    for (const [P, Q] of [[A, A2], [B, B2]] as const) {
      const out = sub(Q, P), l = Math.hypot(out[0], out[1]);
      if (l > GAP) { const ext = unit(out); marks.push({ kind: 'line', a: add(P, ext, GAP), b: add(Q, ext, OVER), pen: 'thin', role: 'extension' }); }
    }
    const inside = len >= 2 * p.arrowLength + 1;
    const free: [number, number] = inside ? [-len / 2 + p.arrowLength, len / 2 - p.arrowLength] : [-len / 2, len / 2];
    const text = p.dimensionText === 'unidirectional' ? unidirectional(mid, e, r.text, r.alt, r.value, r.dim.tol, inside ? free : [0, 0], p) : null;
    const start = inside ? A2 : add(A2, e, -p.arrowLength - 3), end = inside ? B2 : add(B2, e, p.arrowLength + 3);
    if (text?.gap && inside) marks.push({ kind: 'line', a: start, b: add(mid, e, text.gap[0]), pen: 'thin', role: 'dimension' }, { kind: 'line', a: add(mid, e, text.gap[1]), b: end, pen: 'thin', role: 'dimension' });
    else marks.push({ kind: 'line', a: start, b: end, pen: 'thin', role: 'dimension' });
    marks.push(arrow(A2, inside ? [-e[0], -e[1]] : e, p), arrow(B2, inside ? e : [-e[0], -e[1]], p));
    if (text) marks.push(...text.marks);
    else marks.push(...clearOfLine(valueMarks(add(mid, textUp(e), 1.2), readAngle(e), 'middle', r.text, r.dim.tol, '', p, r.alt, r.value), mid, e, free, true, !!r.dim.basic));
    return marks;
  }
  if (r.kind === 'cylinder-diameter' || r.kind === 'radial-thickness') {
    let A: XY, B: XY;
    if (r.kind === 'cylinder-diameter') {
      const G0 = toSheet(v, r.generator[0]), G1 = toSheet(v, r.generator[1]);
      const O0 = toSheet(v, r.opposite[0]), O1 = toSheet(v, r.opposite[1]);
      const genVec = sub(G1, G0), genLen = Math.hypot(genVec[0], genVec[1]);
      const ax = genLen > 1e-9 ? unit(genVec) : [1, 0] as XY;
      const tPlace = dot2(sub(place, G0), ax);
      A = add(O0, ax, tPlace); B = add(G0, ax, tPlace);
      if (tPlace < -GAP) marks.push({ kind: 'line', a: add(O0, ax, -GAP), b: add(A, ax, -OVER), pen: 'thin', role: 'extension' }, { kind: 'line', a: add(G0, ax, -GAP), b: add(B, ax, -OVER), pen: 'thin', role: 'extension' });
      else if (tPlace > genLen + GAP) marks.push({ kind: 'line', a: add(O1, ax, GAP), b: add(A, ax, OVER), pen: 'thin', role: 'extension' }, { kind: 'line', a: add(G1, ax, GAP), b: add(B, ax, OVER), pen: 'thin', role: 'extension' });
    } else {
      A = toSheet(v, r.innerPoint); B = toSheet(v, r.outerPoint);
    }
    const span = sub(B, A), len = Math.hypot(span[0], span[1]);
    const e = len > 1e-9 ? unit(span) : (r.kind === 'cylinder-diameter' ? [0, 1] : [1, 0]) as XY;
    const mid = add(A, span, 0.5), inside = len >= 2 * p.arrowLength + 1;
    const start = inside ? A : add(A, e, -p.arrowLength - 3), end = inside ? B : add(B, e, p.arrowLength + 3);
    const outPastB = dot2(sub(place, B), e), inPastA = dot2(sub(A, place), e);
    marks.push(arrow(A, inside ? [-e[0], -e[1]] : e, p), arrow(B, inside ? e : [-e[0], -e[1]], p));
    if (outPastB > 2) {
      const knee = add(B, e, outPastB), right = e[0] >= 0, shoulder = add(knee, [right ? 1 : -1, 0], 3);
      marks.push({ kind: 'line', a: start, b: knee, pen: 'thin', role: 'dimension' }, { kind: 'line', a: knee, b: shoulder, pen: 'thin', role: 'leader' }, ...valueMarks(add(shoulder, [right ? 1 : -1, 0], 0.8), 0, right ? 'start' : 'end', r.text, r.dim.tol, '', p, r.alt, r.value));
      return marks;
    }
    if (inPastA > 2) {
      const knee = add(A, e, -inPastA), right = e[0] < 0, shoulder = add(knee, [right ? 1 : -1, 0], 3);
      marks.push({ kind: 'line', a: knee, b: end, pen: 'thin', role: 'dimension' }, { kind: 'line', a: knee, b: shoulder, pen: 'thin', role: 'leader' }, ...valueMarks(add(shoulder, [right ? 1 : -1, 0], 0.8), 0, right ? 'start' : 'end', r.text, r.dim.tol, '', p, r.alt, r.value));
      return marks;
    }
    const free: [number, number] = inside ? [-len / 2 + p.arrowLength, len / 2 - p.arrowLength] : [-len / 2, len / 2];
    const text = p.dimensionText === 'unidirectional' ? unidirectional(mid, e, r.text, r.alt, r.value, r.dim.tol, inside ? free : [0, 0], p) : null;
    if (text?.gap && inside) marks.push({ kind: 'line', a: start, b: add(mid, e, text.gap[0]), pen: 'thin', role: 'dimension' }, { kind: 'line', a: add(mid, e, text.gap[1]), b: end, pen: 'thin', role: 'dimension' });
    else marks.push({ kind: 'line', a: start, b: end, pen: 'thin', role: 'dimension' });
    if (text) marks.push(...text.marks);
    else marks.push(...clearOfLine(valueMarks(add(mid, textUp(e), 1.2), readAngle(e), 'middle', r.text, r.dim.tol, '', p, r.alt, r.value), mid, e, free, true, !!r.dim.basic));
    return marks;
  }
  if (r.kind === 'chamfer') {
    const M = toSheet(v, r.midpoint), delta = sub(place, M), dist = Math.hypot(delta[0], delta[1]);
    const right = delta[0] >= 0, knee: XY = dist > 1e-6 ? place : add(M, [8, -8]);
    const shoulder = add(knee, [right ? 1 : -1, 0], 3), dirToTip = sub(M, knee);
    marks.push(
      { kind: 'line', a: M, b: knee, pen: 'thin', role: 'leader' },
      { kind: 'line', a: knee, b: shoulder, pen: 'thin', role: 'leader' },
      arrow(M, Math.hypot(dirToTip[0], dirToTip[1]) > 1e-6 ? dirToTip : [-1, 1], p),
      ...valueMarks(add(shoulder, [right ? 1 : -1, 0], 0.8), 0, right ? 'start' : 'end', r.text, undefined, '', p, r.alt, r.value),
    );
    return marks;
  }
  if (r.kind === 'arc-length') {
    const C = toSheet(v, r.center), arcRadius = r.radius * v.scale;
    const dimRadius = Math.max(Math.hypot(place[0] - C[0], place[1] - C[1]), 2);
    const t0 = r.startAngle, t1 = r.startAngle + r.sweep;
    const u: XY = [dimRadius, 0], w: XY = [0, -dimRadius];
    const at = (t: number): XY => [C[0] + dimRadius * Math.cos(t), C[1] - dimRadius * Math.sin(t)];
    const radial = (t: number): XY => [Math.cos(t), -Math.sin(t)];
    const tangent = (t: number): XY => [-Math.sin(t), -Math.cos(t)];
    marks.push({ kind: 'arc', center: C, u, v: w, t0, t1, pen: 'thin', role: 'dimension' });
    const inside = dimRadius * r.sweep >= 2 * p.arrowLength + 1;
    const tan0 = tangent(t0), tan1 = tangent(t1);
    marks.push(arrow(at(t0), inside ? [-tan0[0], -tan0[1]] : tan0, p), arrow(at(t1), inside ? tan1 : [-tan1[0], -tan1[1]], p));
    for (const angle of [t0, t1]) {
      const rad = radial(angle);
      if (dimRadius > arcRadius + GAP) marks.push({ kind: 'line', a: add(C, rad, arcRadius + GAP), b: add(C, rad, dimRadius + OVER), pen: 'thin', role: 'extension' });
      else if (arcRadius - dimRadius > GAP) marks.push({ kind: 'line', a: add(C, rad, arcRadius - GAP), b: add(C, rad, Math.max(0, dimRadius - OVER)), pen: 'thin', role: 'extension' });
    }
    const mid = at(r.midAngle), out = radial(r.midAngle);
    const yOff = out[1] > 0.3 ? p.text : out[1] < -0.3 ? -0.5 : p.text * 0.35;
    const anchor: 'start' | 'middle' | 'end' = out[0] > 0.3 ? 'start' : out[0] < -0.3 ? 'end' : 'middle';
    marks.push(...valueMarks(add(add(mid, out, 2.5), [0, yOff]), 0, anchor, r.text, r.dim.tol, '', p, r.alt, r.value));
    return marks;
  }
  if (r.kind === 'linear') {
    const A = toSheet(v, r.a), B = toSheet(v, r.b), orient = r.dim.orient;
    const d: XY = orient === 'horizontal' ? [1, 0] : orient === 'vertical' ? [0, 1] : unit(sub(B, A)), n: XY = [-d[1], d[0]];
    const A2 = add(A, n, dot2(sub(place, A), n)), B2 = add(B, n, dot2(sub(place, B), n));
    const along = sub(B2, A2), len = Math.hypot(along[0], along[1]), e = unit(along), mid = add(A2, along, 0.5);
    const jogAllowed = allowManualArrows && !r.dim.auto && !v.breaks?.length && ['front', 'top', 'right'].includes(r.dim.view);
    for (const [role, P, Q] of [['a', A, A2], ['b', B, B2]] as const) {
      if (r.dim.hideExtension === role) continue;
      if (jogAllowed && r.dim.extensionJog?.side === role) {
        const jog = extensionJogGeometry(P, Q, len > 1e-9 ? e : d, r.dim.extensionJog);
        if (jog.ok) {
          for (const [s, t] of jog.geometry.segments) marks.push({ kind: 'line', a: s, b: t, pen: 'thin', role: 'extension' });
          continue;
        }
      }
      const out = sub(Q, P), l = Math.hypot(out[0], out[1]);
      if (l > GAP) { const ext = unit(out); marks.push({ kind: 'line', a: add(P, ext, GAP), b: add(Q, ext, OVER), pen: 'thin', role: 'extension' }); }
    }
    const inside = len >= 2 * p.arrowLength + 1;
    const manual = linearArrowPolicy(v, r, len, p, allowManualArrows);
    const insideA = manual?.a ?? inside, insideB = manual?.b ?? inside;
    const free: [number, number] = manual?.free ?? (inside ? [-len / 2 + p.arrowLength, len / 2 - p.arrowLength] : [-len / 2, len / 2]);
    const text = p.dimensionText === 'unidirectional' ? unidirectional(mid, e, r.text, r.alt, r.value, r.dim.tol, manual || inside ? free : [0, 0], p) : null;
    const start = insideA ? A2 : add(A2, e, -p.arrowLength - 3), end = insideB ? B2 : add(B2, e, p.arrowLength + 3);
    if (text?.gap && (manual || inside)) marks.push({ kind: 'line', a: start, b: add(mid, e, text.gap[0]), pen: 'thin', role: 'dimension' }, { kind: 'line', a: add(mid, e, text.gap[1]), b: end, pen: 'thin', role: 'dimension' });
    else marks.push({ kind: 'line', a: start, b: end, pen: 'thin', role: 'dimension' });
    marks.push(arrow(A2, insideA ? [-e[0], -e[1]] : e, p), arrow(B2, insideB ? e : [-e[0], -e[1]], p));
    if (text) marks.push(...text.marks);
    else marks.push(...clearOfLine(valueMarks(add(mid, textUp(e), 1.2), readAngle(e), 'middle', r.text, r.dim.tol, '', p, r.alt, r.value), mid, e, free, true, !!r.dim.basic));
    return marks;
  }
  const C = toSheet(v, r.center), R = r.radius * v.scale, toPlace = sub(place, C), dist = Math.hypot(toPlace[0], toPlace[1]);
  const detailRim = r.detailArcs && closestDetailRim(r.detailArcs, r.dim.place);
  if (r.kind === 'radius' && r.dim.kind === 'radius' && r.dim.foreshorten && r.radiusRim && !detailRim && !v.breaks?.length) {
    const originSheet = toSheet(v, r.dim.foreshorten.origin);
    const fg = foreshortenGeometry(C, R, place, originSheet, p.arrowLength, toSheet(v, r.radiusRim));
    if (fg.ok) {
      const { rim: fsRim, radialDir, polyline, outside, labelSegment } = fg.geometry;
      marks.push({ kind: 'polyline', points: [...polyline], pen: 'thin', role: outside ? 'leader' : 'dimension' });
      marks.push(arrow(fsRim, radialDir, p));
      if (outside) {
        const right = radialDir[0] >= 0, shoulder = add(place, [right ? 1 : -1, 0], 3);
        marks.push({ kind: 'line', a: fsRim, b: place, pen: 'thin', role: 'leader' }, { kind: 'line', a: place, b: shoulder, pen: 'thin', role: 'leader' });
        marks.push(...valueMarks(add(shoulder, [right ? 1 : -1, 0], 0.8), 0, right ? 'start' : 'end', r.text, r.dim.tol, '', p, r.alt, r.value));
      } else {
        const segMid: XY = [(labelSegment[0][0] + labelSegment[1][0]) / 2, (labelSegment[0][1] + labelSegment[1][1]) / 2];
        const segLen = Math.hypot(labelSegment[1][0] - labelSegment[0][0], labelSegment[1][1] - labelSegment[0][1]);
        const text = p.dimensionText === 'unidirectional' ? unidirectional(segMid, radialDir, r.text, r.alt, r.value, r.dim.tol, [-segLen / 2 + 1, segLen / 2 - p.arrowLength], p) : null;
        if (text) marks.push(...text.marks);
        else marks.push(...clearOfLine(valueMarks(add(segMid, textUp(radialDir), 1.2), readAngle(radialDir), 'middle', r.text, r.dim.tol, '', p, r.alt, r.value), segMid, radialDir, [-segLen / 2 + 1, segLen / 2 - p.arrowLength], r.alt !== undefined));
      }
      return marks;
    }
  }
  const e = dist > 1e-9 ? unit(toPlace) : [1, 0] as XY, rim = detailRim ? toSheet(v, detailRim) : add(C, e, R);
  if (dist > R + 1 || detailRim) {
    const start = r.kind === 'radius' ? C : rim, right = e[0] >= 0, shoulder = add(place, [right ? 1 : -1, 0], 3);
    const hasLead = !detailRim || Math.hypot(...sub(rim, place)) > 1e-9;
    if (hasLead) marks.push({ kind: 'line', a: start, b: place, pen: 'thin', role: 'leader' });
    const towardRim: XY = detailRim ? sub(rim, hasLead ? place : shoulder) : [-e[0], -e[1]];
    marks.push(r.kind === 'radius' ? arrow(rim, e, p) : arrow(rim, towardRim, p));
    marks.push({ kind: 'line', a: place, b: shoulder, pen: 'thin', role: 'leader' });
    marks.push(...valueMarks(add(shoulder, [right ? 1 : -1, 0], 0.8), 0, right ? 'start' : 'end', r.text, r.dim.tol, '', p, r.alt, r.value));
    if (r.kind === 'radius') marks.push(dot(C));
    return marks;
  }
  const far = add(C, e, -R), mid = r.kind === 'diameter' ? add(C, e, R * 0.45) : add(C, e, R * 0.5);
  const start = r.kind === 'diameter' ? far : C, toRim = Math.hypot(rim[0] - mid[0], rim[1] - mid[1]), toStart = Math.hypot(mid[0] - start[0], mid[1] - start[1]);
  const text = p.dimensionText === 'unidirectional' ? unidirectional(mid, e, r.text, r.alt, r.value, r.dim.tol, [-toStart + (r.kind === 'diameter' ? p.arrowLength : 1), toRim - p.arrowLength], p) : null;
  const line = (a: XY, b: XY): Mark[] => text?.gap
    ? [{ kind: 'line', a, b: add(mid, e, text.gap[0]), pen: 'thin', role: 'dimension' }, { kind: 'line', a: add(mid, e, text.gap[1]), b, pen: 'thin', role: 'dimension' }]
    : [{ kind: 'line', a, b, pen: 'thin', role: 'dimension' }];
  if (r.kind === 'diameter') marks.push(...line(far, rim), arrow(rim, e, p), arrow(far, [-e[0], -e[1]], p));
  else marks.push(...line(C, rim), arrow(rim, e, p), dot(C));
  if (text) marks.push(...text.marks);
  else marks.push(...clearOfLine(valueMarks(add(mid, textUp(e), 1.2), readAngle(e), 'middle', r.text, r.dim.tol, '', p, r.alt, r.value), mid, e, [-toStart + (r.kind === 'diameter' ? p.arrowLength : 1), toRim - p.arrowLength], r.alt !== undefined));
  return marks;
}
