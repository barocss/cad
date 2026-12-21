// Sheet title block, break lines, section cutting planes, hatching, notes, datums, and GD&T frames.
import { refusal } from '../engine/refusal';
import { clipProjectionOutside, clipRingsOutside } from './breaks';
import { characteristicMarks, modifierMarks, zonePrefix, type DrawingFrameComposite } from './controls';
import { datumAnchor } from './datums';
import { datumTargetSizeText, resolveDatumTarget, type DrawingDatumTarget } from './datumTargets';
import { resolveLine } from './dimensions';
import { TITLE_EXTRA_HEIGHT, TITLE_FIELDS } from './metadata';
import { resolveNoteLeader } from './noteTargets';
import {
  add, arrow, curveMark, CUT_SHOWN, dot, dot2, dot3, GAP, hatchGroups, markPoints, rect, sub, unit,
  type Mark, type MarkGroup, type SheetSection,
} from './sheetTypes';
import { frameValue, PLAIN, unitsLabel, type FrameRounding, type StandardPreset } from './standard';
import { fitText, textCorners, textWidth } from './text';
import { ALL_VIEW_IDS, type DrawingDatum, type DrawingFrame, type DrawingNote, type DrawingSettings, type DrawingViews, type ViewId, type XY } from './types';
import { scaleLabel, sectionDepth, sectionFrame, TITLE_BLOCK, toSheet, type Orientation, type SectionPlacement, type SheetLayout, type ViewPlacement } from './views';

/** The title's room: from 2 mm in to 2 mm short of the projection symbol (its left edge at 59 mm from the right). */
export const TITLE_ROOM = TITLE_BLOCK.width - 2 - 59 - 2;

export function titleBlock(layout: SheetLayout, settings: DrawingSettings, meta: { title: string; date: string; source?: string }, p: StandardPreset): Mark[] {
  const [x0, top, x1, y1] = layout.title, marks: Mark[] = rect(layout.title, 'frame');
  const extended = settings.titleBlock?.template === 'extended', y0 = top + (extended ? TITLE_EXTRA_HEIGHT : 0);
  if (extended) {
    marks.push({ kind: 'line', a: [x0, y0], b: [x1, y0], pen: 'thin' });
    TITLE_FIELDS.forEach(([key, label], i) => {
      const x = x0 + (i % 3) * 40, y = top + Math.floor(i / 3) * 9;
      if (i % 3) marks.push({ kind: 'line', a: [x, y], b: [x, y + 9], pen: 'thin' });
      if (i === 3) marks.push({ kind: 'line', a: [x0, y], b: [x1, y], pen: 'thin' });
      marks.push({ kind: 'text', at: [x + 2, y + 2.5], text: label.toUpperCase(), size: 1.4, anchor: 'start' });
      marks.push({ kind: 'text', at: [x + 2, y + 7], ...fitText(settings.titleBlock?.[key] ?? '—', 2.5, false, 36, 1.5), anchor: 'start' });
    });
  }
  const mid = y0 + 14, cols = [x0, x0 + 24, x0 + 42, x0 + 72, x0 + 90, x1];
  marks.push({ kind: 'line', a: [x0, mid], b: [x1, mid], pen: 'thin' });
  for (const x of cols.slice(1, -1)) marks.push({ kind: 'line', a: [x, mid], b: [x, y1], pen: 'thin' });
  marks.push({ kind: 'text', at: [x0 + 2, y0 + 4], text: 'TITLE', size: 1.8, anchor: 'start' });
  marks.push({ kind: 'text', at: [x0 + 2, y0 + 11], ...fitText(meta.title, 5, true, TITLE_ROOM, 3), anchor: 'start', bold: true });
  marks.push({ kind: 'text', at: [x1 - 2, y0 + 4], text: 'barocss cad-studio', size: 1.8, anchor: 'end' });
  if (meta.source) marks.push({ kind: 'text', at: [x1 - 2, y0 + 8], text: `SRC ${meta.source}`, size: 1.8, anchor: 'end' });
  const ctx = settings.sheetContext, anyView = ALL_VIEW_IDS.some(id => layout.views[id] && !layout.views[id]!.hidden);
  const cells: [string, string][] = [['SCALE', ctx && !anyView ? 'AS NOTED' : scaleLabel(layout.scale)], ['UNITS', unitsLabel(p)], ['DATE', meta.date], ['REV', settings.revision ?? '-'], ['SHEET', ctx ? `${ctx.n} OF ${ctx.of} ${settings.sheet}` : settings.sheet]];
  cells.forEach(([k, val], i) => {
    marks.push({ kind: 'text', at: [cols[i] + 2, mid + 4], text: k, size: 1.8, anchor: 'start' });
    marks.push({ kind: 'text', at: [cols[i] + 2, mid + 12], ...fitText(val, 3.5, true, cols[i + 1] - cols[i] - 4, 2.2), anchor: 'start', bold: true });
  });
  marks.push(...projectionSymbol([x1 - 52, y0 + 7], settings.projection, p));
  marks.push({ kind: 'text', at: [x1 - 42, y0 + 11.5], text: settings.projection === 'third' ? 'THIRD ANGLE' : 'FIRST ANGLE', size: 1.8, anchor: 'start' });
  return marks;
}

function projectionSymbol([cx0, cy]: XY, projection: DrawingSettings['projection'], p: StandardPreset): Mark[] {
  const h = p.text, R = p.projectionSymbol ? h : 3, gap = R + 1, cx = cx0 + 2 * (R - 3);
  const cone = (x: number): Mark[] => [
    { kind: 'line', a: [x - R, cy - R / 2], b: [x + R, cy - R], pen: 'thin' }, { kind: 'line', a: [x + R, cy - R], b: [x + R, cy + R], pen: 'thin' },
    { kind: 'line', a: [x + R, cy + R], b: [x - R, cy + R / 2], pen: 'thin' }, { kind: 'line', a: [x - R, cy + R / 2], b: [x - R, cy - R / 2], pen: 'thin' },
  ];
  const end = (x: number): Mark[] => [
    { kind: 'arc', center: [x, cy], u: [R, 0], v: [0, R], t0: 0, t1: 2 * Math.PI, pen: 'thin' },
    { kind: 'arc', center: [x, cy], u: [R / 2, 0], v: [0, R / 2], t0: 0, t1: 2 * Math.PI, pen: 'thin' },
  ];
  const marks = projection === 'third' ? [...cone(cx - gap), ...end(cx + gap)] : [...end(cx - gap), ...cone(cx + gap)];
  return p.projectionSymbol ? [...marks, { kind: 'line', a: [cx - 2 * R - 2, cy], b: [cx + 2 * R + 2, cy], pen: 'center' }] : marks;
}

export function breakLines(v: ViewPlacement): Mark[] {
  const out: Mark[] = [], [x0, y0, x1, y1] = v.box;
  for (const b of v.breaks ?? []) for (const w of [b.from, b.to]) {
    const at = toSheet(v, b.axis === 0 ? [w, 0] : [0, w]);
    if (b.axis === 0) { const X = at[0], m = (y0 + y1) / 2; out.push({ kind: 'polyline', points: [[X, y0 - 2], [X, m - 1.5], [X - 1.2, m - 0.5], [X + 1.2, m + 0.5], [X, m + 1.5], [X, y1 + 2]], pen: 'thin' }); }
    else { const Y = at[1], m = (x0 + x1) / 2; out.push({ kind: 'polyline', points: [[x0 - 2, Y], [m - 1.5, Y], [m - 0.5, Y - 1.2], [m + 0.5, Y + 1.2], [m + 1.5, Y], [x1 + 2, Y]], pen: 'thin' }); }
  }
  return out;
}

export function sectionMarks(v: SectionPlacement, section: SheetSection, hideHatch = false): Mark[] {
  const marks: Mark[] = [];
  const pr = v.breaks ? clipProjectionOutside(section.projection, v.breaks) : section.projection, cut = v.breaks ? clipRingsOutside(section.rings, v.breaks) : null;
  const rings = cut ? cut.rings : section.rings, bodies = cut ? (section.ringBodies ? cut.kept.map(k => section.ringBodies![k]) : undefined) : section.ringBodies;
  for (const e of pr.edges) for (const p of e.pieces) if (p.visible) marks.push(curveMark(v, p.curve, 'visible'));
  if (v.breaks) marks.push(...breakLines(v));
  if (section.half) {
    const [x0, y0, x1, y1] = v.box, c = toSheet(v, section.half.line === 'vertical' ? [section.half.at, 0] : [0, section.half.at]);
    marks.push(section.half.line === 'vertical' ? { kind: 'line', a: [c[0], y0 - 3], b: [c[0], y1 + 3], pen: 'center' } : { kind: 'line', a: [x0 - 3, c[1]], b: [x1 + 3, c[1]], pen: 'center' });
  }
  const circleHatch = cut ? undefined : section.circleHatch;
  if (!hideHatch) for (const g of hatchGroups(rings, bodies)) {
    const mark: Extract<Mark, { kind: 'hatch' }> = { kind: 'hatch', rings: g.rings.map(r => r.map(q => toSheet(v, q))), spacing: g.spacing, angle: g.angle, pen: 'thin' };
    if (circleHatch && g.rings.length === rings.length) {
      const [outer, inner] = circleHatch.radii;
      mark.svgCircleHatch = { center: toSheet(v, circleHatch.center), radii: inner === undefined ? [outer * v.scale] : [outer * v.scale, inner * v.scale] };
    }
    marks.push(mark);
  }
  return marks;
}

function markBounds(m: Mark): [number, number, number, number] | null {
  if (m.kind === 'text') {
    const cs = textCorners(m.at, m.text, m.size, m.anchor, m.angle);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of cs) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    return [x0, y0, x1, y1];
  }
  const pts = markPoints(m);
  if (!pts.length) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return [x0, y0, x1, y1];
}

export function cuttingPlane(layout: SheetLayout, views: DrawingViews, section: SheetSection, orientation: Orientation | undefined, p: StandardPreset, avoidGroups?: readonly MarkGroup[]): MarkGroup | null {
  if (section.dir) return alignedCuttingPlane(layout, views, section, orientation, p);
  if (section.steps) return steppedCuttingPlane(layout, views, section, orientation, p);
  const marks: Mark[] = [];
  const { k, sign, d } = sectionDepth(section.view, orientation), plane = sign * section.at;
  const showing = (CUT_SHOWN[section.view] as readonly ViewId[]).find(id => !layout.views[id].hidden);
  if (!showing) return null;
  const w = layout.views[showing], pr = views[showing], across = Math.abs(pr.up[k]) > 0.5;
  const seen: XY = [d[0] * pr.right[0] + d[1] * pr.right[1] + d[2] * pr.right[2], -(d[0] * pr.up[0] + d[1] * pr.up[1] + d[2] * pr.up[2])];
  const basePadMm = 6;
  let padAMm = basePadMm, padBMm = basePadMm;
  if (avoidGroups?.length) {
    const dims = avoidGroups.filter(g => g.role === 'dimension' && g.view === showing);
    if (dims.length) {
      const [vx0, vy0, vx1, vy1] = w.box;
      const [fx0, fy0, fx1, fy1] = layout.frame;
      if (across) {
        const yLine = toSheet(w, [pr.min[0], pr.up[k] * plane])[1];
        const yLo = Math.min(yLine, yLine + 7 * seen[1]) - 3;
        const yHi = Math.max(yLine, yLine + 7 * seen[1]) + 4;
        let minDimX = Infinity, maxDimX = -Infinity;
        for (const g of dims) {
          for (const m of g.marks) {
            const b = markBounds(m);
            if (!b || b[3] < yLo || b[1] > yHi) continue;
            if (b[0] < vx0 - 0.5 && b[0] < minDimX) minDimX = b[0];
            if (b[2] > vx1 + 0.5 && b[2] > maxDimX) maxDimX = b[2];
          }
        }
        if (Number.isFinite(minDimX) && minDimX < vx0 - basePadMm + 3) {
          const maxSafe = Math.max(basePadMm, vx0 - fx0 - 6);
          padAMm = Math.min(maxSafe, Math.max(basePadMm, vx0 - minDimX + 6.5));
        }
        if (Number.isFinite(maxDimX) && maxDimX > vx1 + basePadMm - 3) {
          const maxSafe = Math.max(basePadMm, fx1 - vx1 - 6);
          padBMm = Math.min(maxSafe, Math.max(basePadMm, maxDimX - vx1 + 6.5));
        }
      } else {
        const xLine = toSheet(w, [pr.right[k] * plane, pr.max[1]])[0];
        const xLo = Math.min(xLine, xLine + 7 * seen[0]) - 4;
        const xHi = Math.max(xLine, xLine + 7 * seen[0]) + 4;
        let minDimY = Infinity, maxDimY = -Infinity;
        for (const g of dims) {
          for (const m of g.marks) {
            const b = markBounds(m);
            if (!b || b[2] < xLo || b[0] > xHi) continue;
            if (b[1] < vy0 - 0.5 && b[1] < minDimY) minDimY = b[1];
            if (b[3] > vy1 + 0.5 && b[3] > maxDimY) maxDimY = b[3];
          }
        }
        if (Number.isFinite(minDimY) && minDimY < vy0 - basePadMm + 3) {
          const maxSafe = Math.max(basePadMm, vy0 - fy0 - 6);
          padAMm = Math.min(maxSafe, Math.max(basePadMm, vy0 - minDimY + 6.5));
        }
        if (Number.isFinite(maxDimY) && maxDimY > vy1 + basePadMm - 3) {
          const maxSafe = Math.max(basePadMm, fy1 - vy1 - 6);
          padBMm = Math.min(maxSafe, Math.max(basePadMm, maxDimY - vy1 + 6.5));
        }
      }
    }
  }
  const padA = padAMm / w.scale, padB = padBMm / w.scale;
  const a = across ? toSheet(w, [pr.min[0] - padA, pr.up[k] * plane]) : toSheet(w, [pr.right[k] * plane, pr.max[1] + padA]);
  const b = across ? toSheet(w, [pr.max[0] + padB, pr.up[k] * plane]) : toSheet(w, [pr.right[k] * plane, pr.min[1] - padB]);
  const totalLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const dir: XY = totalLen > 1e-9 ? [(b[0] - a[0]) / totalLen, (b[1] - a[1]) / totalLen] : (across ? [1, 0] : [0, 1]);
  // Break the thin chain-line portion outside the 5 mm thick end ticks around dimension numerals (#1149, ISO 128-24).
  const gaps: [number, number][] = [];
  if (avoidGroups?.length && totalLen > 11) {
    const tickGuard = 5.2;
    for (const g of avoidGroups) {
      if (g.role !== 'dimension' || g.view !== showing) continue;
      for (const m of g.marks) {
        if (m.kind !== 'text') continue;
        const tb = markBounds(m);
        if (!tb) continue;
        const pad = 1.0;
        const bx0 = tb[0] - pad, by0 = tb[1] - pad, bx1 = tb[2] + pad, by1 = tb[3] + pad;
        if (across) {
          if (a[1] < by0 || a[1] > by1) continue;
          const s0 = Math.max(tickGuard, (bx0 - a[0]) * dir[0]);
          const s1 = Math.min(totalLen - tickGuard, (bx1 - a[0]) * dir[0]);
          if (s1 > s0 + 0.2) gaps.push([s0, s1]);
        } else {
          if (a[0] < bx0 || a[0] > bx1) continue;
          const s0 = Math.max(tickGuard, (by0 - a[1]) * dir[1]);
          const s1 = Math.min(totalLen - tickGuard, (by1 - a[1]) * dir[1]);
          const lo = Math.min(s0, s1), hi = Math.max(s0, s1);
          if (hi > lo + 0.2) gaps.push([lo, hi]);
        }
      }
    }
  }
  if (!gaps.length) {
    marks.push({ kind: 'line', a, b, pen: 'center' });
  } else {
    gaps.sort((x, y) => x[0] - y[0]);
    const merged: [number, number][] = [];
    for (const [g0, g1] of gaps) {
      const last = merged[merged.length - 1];
      if (last && g0 <= last[1] + 0.5) last[1] = Math.max(last[1], g1);
      else merged.push([g0, g1]);
    }
    let cur = 0;
    for (const [g0, g1] of merged) {
      if (g0 > cur + 0.2) {
        marks.push({
          kind: 'line',
          a: [a[0] + dir[0] * cur, a[1] + dir[1] * cur],
          b: [a[0] + dir[0] * g0, a[1] + dir[1] * g0],
          pen: 'center',
        });
      }
      cur = Math.max(cur, g1);
    }
    if (totalLen > cur + 0.2) {
      marks.push({
        kind: 'line',
        a: [a[0] + dir[0] * cur, a[1] + dir[1] * cur],
        b,
        pen: 'center',
      });
    }
  }
  const t: XY = across ? [1, 0] : [0, 1];
  for (const [end, inward] of [[a, 1], [b, -1]] as const) {
    marks.push({ kind: 'line', a: end, b: [end[0] + inward * 5 * t[0], end[1] + inward * 5 * t[1]], pen: 'frame' });
    const foot: XY = [end[0] + inward * 2 * t[0], end[1] + inward * 2 * t[1]], tip: XY = [foot[0] + 7 * seen[0], foot[1] + 7 * seen[1]];
    marks.push({ kind: 'line', a: foot, b: [tip[0] - p.arrowLength * seen[0], tip[1] - p.arrowLength * seen[1]], pen: 'thin' }, arrow(tip, seen, p));
    marks.push(across
      ? { kind: 'text', at: [tip[0] - inward * 2.5, tip[1] + 2], text: section.id, size: p.text, anchor: inward > 0 ? 'end' : 'start', bold: true }
      : { kind: 'text', at: [tip[0] + 2.5 * seen[0], tip[1] - inward * 2.5 + 1.2], text: section.id, size: p.text, anchor: seen[0] > 0 ? 'start' : 'end', bold: true });
  }
  return { role: 'section', id: section.id, view: showing, marks };
}

function alignedCuttingPlane(layout: SheetLayout, views: DrawingViews, section: SheetSection, orientation: Orientation | undefined, p: StandardPreset): MarkGroup | null {
  const { d } = sectionFrame(section, orientation);
  const showing = (['front', 'top', 'right'] as const).find(id => { if (layout.views[id].hidden) return false; const t = views[id].toward; return Math.abs(t[0] * d[0] + t[1] * d[1] + t[2] * d[2]) < 1e-6; });
  if (!showing) return null;
  const w = layout.views[showing], pr = views[showing], pad = 6 / w.scale;
  const a = pr.right[0] * d[0] + pr.right[1] * d[1] + pr.right[2] * d[2], b = pr.up[0] * d[0] + pr.up[1] * d[1] + pr.up[2] * d[2];
  const n2 = a * a + b * b, foot: XY = [a * section.at / n2, b * section.at / n2], along: XY = [-b / Math.sqrt(n2), a / Math.sqrt(n2)];
  const box = [pr.min[0] - pad, pr.min[1] - pad, pr.max[0] + pad, pr.max[1] + pad];
  let t0 = -Infinity, t1 = Infinity;
  for (const k of [0, 1] as const) {
    const lo = box[k], hi = box[k + 2];
    if (Math.abs(along[k]) < 1e-12) { if (foot[k] < lo || foot[k] > hi) return null; continue; }
    const p0 = (lo - foot[k]) / along[k], q0 = (hi - foot[k]) / along[k];
    t0 = Math.max(t0, Math.min(p0, q0)); t1 = Math.min(t1, Math.max(p0, q0));
  }
  if (!(t0 < t1)) return null;
  const A = toSheet(w, [foot[0] + t0 * along[0], foot[1] + t0 * along[1]]), B = toSheet(w, [foot[0] + t1 * along[0], foot[1] + t1 * along[1]]);
  const len = Math.hypot(B[0] - A[0], B[1] - A[1]), t: XY = [(B[0] - A[0]) / len, (B[1] - A[1]) / len];
  const sl = Math.hypot(a, b), seen: XY = [a / sl, -b / sl];
  const marks: Mark[] = [{ kind: 'line', a: A, b: B, pen: 'center' }];
  for (const [end, inward] of [[A, 1], [B, -1]] as const) {
    marks.push({ kind: 'line', a: end, b: [end[0] + inward * 5 * t[0], end[1] + inward * 5 * t[1]], pen: 'frame' });
    const f: XY = [end[0] + inward * 2 * t[0], end[1] + inward * 2 * t[1]], tip: XY = [f[0] + 7 * seen[0], f[1] + 7 * seen[1]];
    marks.push({ kind: 'line', a: f, b: [tip[0] - p.arrowLength * seen[0], tip[1] - p.arrowLength * seen[1]], pen: 'thin' }, arrow(tip, seen, p));
    marks.push({ kind: 'text', at: [tip[0] + 2.5 * seen[0] - inward * 2.5 * t[0], tip[1] + 2.5 * seen[1] - inward * 2.5 * t[1] + 1.2], text: section.id, size: p.text, anchor: 'middle', bold: true });
  }
  return { role: 'section', id: section.id, view: showing, marks };
}

function steppedCuttingPlane(layout: SheetLayout, views: DrawingViews, section: SheetSection, orientation: Orientation | undefined, p: StandardPreset): MarkGroup | null {
  const showing = (CUT_SHOWN[section.view] as readonly ViewId[]).find(id => !layout.views[id].hidden);
  if (!showing) return null;
  const w = layout.views[showing], pr = views[showing], { d } = sectionDepth(section.view, orientation), axis = section.along === 'vertical' ? 1 : 0;
  const a3 = axis === 0 ? section.projection.right : section.projection.up, pad = 6 / w.scale;
  const at = (coord: number, depthVal: number): XY => { const q = [a3[0] * coord + d[0] * depthVal, a3[1] * coord + d[1] * depthVal, a3[2] * coord + d[2] * depthVal]; return toSheet(w, [q[0] * pr.right[0] + q[1] * pr.right[1] + q[2] * pr.right[2], q[0] * pr.up[0] + q[1] * pr.up[1] + q[2] * pr.up[2]]); };
  const steps = section.steps ?? [], lo = section.projection.min[axis] - pad, hi = section.projection.max[axis] + pad;
  const pts: XY[] = [at(lo, section.at)];
  let depth = section.at;
  for (const st of steps) { pts.push(at(st.past, depth), at(st.past, st.at)); depth = st.at; }
  pts.push(at(hi, depth));
  const marks: Mark[] = [{ kind: 'polyline', points: pts, pen: 'center' }];
  const seen = unit([d[0] * pr.right[0] + d[1] * pr.right[1] + d[2] * pr.right[2], -(d[0] * pr.up[0] + d[1] * pr.up[1] + d[2] * pr.up[2])]);
  for (let i = 1; i + 1 < pts.length; i++) for (const o of [pts[i - 1], pts[i + 1]]) marks.push({ kind: 'line', a: pts[i], b: add(pts[i], unit(sub(o, pts[i])), 2.5), pen: 'frame' });
  for (const [end, next] of [[pts[0], pts[1]], [pts[pts.length - 1], pts[pts.length - 2]]] as const) {
    const t = unit(sub(next, end));
    marks.push({ kind: 'line', a: end, b: add(end, t, 5), pen: 'frame' });
    const foot = add(end, t, 2), tip = add(foot, seen, 7);
    marks.push({ kind: 'line', a: foot, b: add(tip, seen, -p.arrowLength), pen: 'thin' }, arrow(tip, seen, p));
    marks.push({ kind: 'text', at: [tip[0] + 2.5 * seen[0] - 2.5 * t[0], tip[1] + 2.5 * seen[1] - 2.5 * t[1] + 1.2], text: section.id, size: p.text, anchor: 'middle', bold: true });
  }
  return { role: 'section', id: section.id, view: showing, marks };
}

export const MAX_HATCH_SCANLINES = 20_000;
export const MAX_HATCH_MARKS = 100_000;

export function hatch(rings: readonly (readonly XY[])[], spacing: number, angle = 45): Extract<Mark, { kind: 'line' }>[] {
  if (!Number.isFinite(spacing) || spacing <= 0) {
    throw refusal('DRAWING_OPTIONS', `hatch spacing must be a positive finite number (got ${spacing})`);
  }
  if (!Number.isFinite(angle)) {
    throw refusal('DRAWING_OPTIONS', `hatch angle must be a finite number (got ${angle})`);
  }
  const t = angle * Math.PI / 180, cs = angle === 45 ? Math.SQRT1_2 : Math.cos(t), sn = angle === 45 ? Math.SQRT1_2 : Math.sin(t);
  const to = (p: XY): XY => [cs * p[0] + sn * p[1], -sn * p[0] + cs * p[1]], back = (q: XY): XY => [cs * q[0] - sn * q[1], sn * q[0] + cs * q[1]];
  const rs: XY[][] = [];
  let lo = Infinity, hi = -Infinity;
  for (const ring of rings) {
    const out: XY[] = new Array(ring.length);
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i];
      if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) {
        throw refusal('DRAWING_OPTIONS', 'hatch ring contains a non-finite coordinate');
      }
      const q = to(p);
      out[i] = q;
      if (q[1] < lo) lo = q[1];
      if (q[1] > hi) hi = q[1];
    }
    rs.push(out);
  }
  if (!(lo <= hi)) return [];
  const first = Math.ceil(lo / spacing);
  const last = Math.floor(hi / spacing);
  const scanlineCount = last - first + 1;
  if (!Number.isFinite(first) || !Number.isFinite(last) || scanlineCount > MAX_HATCH_SCANLINES) {
    throw refusal('DRAWING_OPTIONS', `hatch scanline count (${scanlineCount}) exceeds limit of ${MAX_HATCH_SCANLINES} (spacing=${spacing})`);
  }
  const marks: Extract<Mark, { kind: 'line' }>[] = [];
  for (let step = first; step <= last; step++) {
    const yy = step * spacing;
    const xs: number[] = [];
    for (const r of rs) for (let i = 0; i < r.length; i++) {
      const p = r[i], q = r[(i + 1) % r.length];
      if ((p[1] <= yy) !== (q[1] <= yy)) xs.push(p[0] + (yy - p[1]) / (q[1] - p[1]) * (q[0] - p[0]));
    }
    xs.sort((m, n) => m - n);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      if (xs[i + 1] - xs[i] > 1e-9) {
        if (marks.length >= MAX_HATCH_MARKS) {
          throw refusal('DRAWING_OPTIONS', `hatch segment count exceeds limit of ${MAX_HATCH_MARKS}`);
        }
        marks.push({ kind: 'line', a: back([xs[i], yy]), b: back([xs[i + 1], yy]), pen: 'thin' });
      }
    }
  }
  return marks;
}

export const NOTE_LINE = 5;

export function noteMarks(layout: SheetLayout, n: DrawingNote, p: StandardPreset = PLAIN, views?: DrawingViews, settings?: DrawingSettings): Mark[] {
  const lines = n.text.split('\n'), marks: Mark[] = lines.map((t, k) => ({ kind: 'text', at: [n.at[0], n.at[1] + p.text * 0.85 + k * NOTE_LINE] as XY, text: t, size: p.text, anchor: 'start' }));
  const target = n.leader && Object.hasOwn(n.leader, 'target');
  const resolved = n.leader && views ? resolveNoteLeader(views, n, settings) : null;
  if (n.leader && !layout.views[n.leader.view]?.hidden && (!target || resolved?.ok)) {
    const tip = toSheet(layout.views[n.leader.view], resolved?.ok ? resolved.at : n.leader.at), w = Math.max(0, ...lines.map(t => textWidth(t, p.text, false)));
    const y = n.at[1] + p.text * 0.45, left = tip[0] < n.at[0] + w / 2, start: XY = left ? [n.at[0] - 1, y] : [n.at[0] + w + 1, y], knee: XY = [start[0] + (left ? -3 : 3), y];
    marks.push({ kind: 'line', a: start, b: knee, pen: 'thin' }, { kind: 'line', a: knee, b: tip, pen: 'thin' }, arrow(tip, sub(tip, knee), p));
  }
  return marks;
}

const DATUM_BOX = 6, DATUM_BASE = 3, DATUM_HEIGHT = 2.6;
const TARGET_HATCH = 1;

export function datumTargetMarks(layout: SheetLayout, views: DrawingViews, d: DrawingDatumTarget, p: StandardPreset = PLAIN): Mark[] | null {
  const pr = views[d.view], resolved = resolveDatumTarget(pr, d);
  if (!resolved.ok) return null;
  const v = layout.views[d.view], P = toSheet(v, d.place);
  const label = `${d.letter}${d.number}`, size = datumTargetSizeText(d, p), marker = DATUM_BASE / 2;
  const lower = textCorners([0, 0], label, p.text, 'middle'), upper = size ? textCorners([0, 0], size, p.text, 'middle') : null;
  const baseline = GAP - Math.min(...lower.map(pt => pt[1])), labelAt: XY = [P[0], P[1] + baseline];
  const sizeAt: XY | null = upper ? [P[0], P[1] - GAP - Math.max(...upper.map(pt => pt[1]))] : null;
  const radius = Math.max(DATUM_BOX / 2, ...lower.map(pt => Math.hypot(pt[0], pt[1] + baseline)), ...(upper && sizeAt ? upper.map(pt => Math.hypot(pt[0], pt[1] + sizeAt[1] - P[1])) : [])) + GAP;
  const cross = (c: XY): Mark[] => [
    { kind: 'line', a: [c[0] - marker, c[1] - marker], b: [c[0] + marker, c[1] + marker], pen: 'thin', role: 'leader' },
    { kind: 'line', a: [c[0] - marker, c[1] + marker], b: [c[0] + marker, c[1] - marker], pen: 'thin', role: 'leader' },
  ];
  const marks: Mark[] = [];
  let F: XY;
  if (d.kind === 'line') {
    const A = toSheet(v, d.line.from), B = toSheet(v, d.line.to);
    if (p.lineTarget === 'crosses') marks.push(...cross(A), ...cross(B), { kind: 'line', a: A, b: B, pen: 'thin', role: 'leader' });
    else marks.push({ kind: 'line', a: A, b: B, pen: 'phantom', role: 'leader' });
    F = [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2];
  } else if (d.kind === 'area') {
    F = toSheet(v, d.area.at);
    let ring: XY[];
    if (d.area.shape === 'circle') {
      const r = d.area.d / 2 * v.scale;
      marks.push({ kind: 'arc', center: F, u: [r, 0], v: [0, r], t0: 0, t1: 2 * Math.PI, pen: 'phantom', role: 'leader' });
      ring = Array.from({ length: 48 }, (_, k) => [F[0] + r * Math.cos(k * Math.PI / 24), F[1] + r * Math.sin(k * Math.PI / 24)] as XY);
    } else {
      const [x, y] = d.area.at, w = d.area.w / 2, h = d.area.h / 2;
      ring = ([[x - w, y - h], [x + w, y - h], [x + w, y + h], [x - w, y + h]] as XY[]).map(q => toSheet(v, q));
      marks.push({ kind: 'polyline', points: [...ring, ring[0]], pen: 'phantom', role: 'leader' });
    }
    marks.push({ kind: 'hatch', rings: [ring], spacing: TARGET_HATCH, angle: 45, pen: 'thin' }, dot(F));
  } else {
    F = toSheet(v, [dot3(resolved.at, pr.right), dot3(resolved.at, pr.up)]);
    marks.push(...cross(F));
  }
  const dir = sub(F, P), length = Math.hypot(...dir);
  if (length > radius) marks.push({ kind: 'line', a: add(P, dir, radius / length), b: F, pen: 'thin', role: 'leader' });
  const away: XY = length > radius ? [-dir[0] / length, -dir[1] / length] : [0, -1], side: XY = [-away[1], away[0]];
  const COS = Math.cos(Math.PI / 3), SIN = Math.sin(Math.PI / 3);
  if (d.moveable) {
    const apex = add(P, away, 2 * radius), t1 = add(P, add([away[0] * COS, away[1] * COS], side, SIN), radius), t2 = add(P, add([away[0] * COS, away[1] * COS], side, -SIN), radius);
    const from = Math.atan2(away[1], away[0]);
    marks.push({ kind: 'arc', center: P, u: [radius, 0], v: [0, radius], t0: from + Math.PI / 3, t1: from + 5 * Math.PI / 3, pen: 'thin', role: 'frame' },
      { kind: 'line', a: t1, b: apex, pen: 'thin', role: 'frame' }, { kind: 'line', a: t2, b: apex, pen: 'thin', role: 'frame' });
  } else marks.push({ kind: 'arc', center: P, u: [radius, 0], v: [0, radius], t0: 0, t1: 2 * Math.PI, pen: 'thin', role: 'frame' });
  let x0 = P[0] - radius, x1 = P[0] + radius;
  if (d.moveable) for (const m of marks) {
    if (m.kind !== 'line' || m.role !== 'frame' || Math.abs(m.a[1] - m.b[1]) < 1e-9) continue;
    const t = (P[1] - m.a[1]) / (m.b[1] - m.a[1]);
    if (t < 0 || t > 1) continue;
    const x = m.a[0] + t * (m.b[0] - m.a[0]);
    if (x > P[0] + radius - 1e-9) x1 = Math.max(x1, x); else if (x < P[0] - radius + 1e-9) x0 = Math.min(x0, x);
  }
  marks.push({ kind: 'line', a: [x0, P[1]], b: [x1, P[1]], pen: 'thin', role: 'frame' }, { kind: 'text', at: labelAt, text: label, size: p.text, anchor: 'middle' });
  if (size && sizeAt) marks.push({ kind: 'text', at: sizeAt, text: size, size: p.text, anchor: 'middle' });
  return marks;
}

export function datumMarks(layout: SheetLayout, views: DrawingViews, d: DrawingDatum, p: StandardPreset = PLAIN): Mark[] | null {
  if (d.face) return faceDatumMarks(layout, views, d, p);
  const v = layout.views[d.view], line = resolveLine(views[d.view], d.edge);
  if (!line) return null;
  const a = toSheet(v, line[0]), b = toSheet(v, line[1]), P = toSheet(v, d.place), ab = sub(b, a), l2 = dot2(ab, ab);
  if (l2 < 1e-12) return null;
  const t0 = dot2(sub(P, a), ab) / l2, past = t0 < 0 || t0 > 1, t = past ? t0 : Math.max(0.1, Math.min(0.9, t0)), F = add(a, ab, t), e = unit(ab);
  let n: XY = [-e[1], e[0]]; if (dot2(sub(P, F), n) < 0) n = [-n[0], -n[1]];
  const apex = add(F, n, DATUM_HEIGHT), h = DATUM_BOX / 2;
  const extension: Mark[] = past ? [{ kind: 'line', a: add(t0 < 0 ? a : b, e, t0 < 0 ? -1 : 1), b: add(F, e, t0 < 0 ? -(DATUM_BASE / 2 + 1) : DATUM_BASE / 2 + 1), pen: 'thin', role: 'extension' }] : [];
  const marks: Mark[] = [...extension,
    { kind: 'fill', points: [add(F, e, DATUM_BASE / 2), add(F, e, -DATUM_BASE / 2), apex], head: { style: 'filled', tip: F, dir: [-n[0], -n[1]], length: DATUM_HEIGHT, width: DATUM_BASE } },
    { kind: 'polyline', points: [[P[0] - h, P[1] - h], [P[0] + h, P[1] - h], [P[0] + h, P[1] + h], [P[0] - h, P[1] + h], [P[0] - h, P[1] - h]], pen: 'thin', role: 'frame' },
    { kind: 'text', at: [P[0], P[1] + 1.3], text: d.letter, size: p.text, anchor: 'middle' },
  ];
  const dir = sub(apex, P), m = Math.max(Math.abs(dir[0]), Math.abs(dir[1]));
  if (m > h + 0.5) marks.push({ kind: 'line', a: add(P, dir, h / m), b: apex, pen: 'thin', role: 'leader' });
  return marks;
}

function faceDatumMarks(layout: SheetLayout, views: DrawingViews, d: DrawingDatum, p: StandardPreset): Mark[] | null {
  const point = datumAnchor(views, d); if (!point) return null;
  const pr = views[d.view], v = layout.views[d.view], F = toSheet(v, [dot3(point, pr.right), dot3(point, pr.up)]), P = toSheet(v, d.place);
  const delta = sub(P, F), len = Math.hypot(...delta); if (len < DATUM_BOX) return null;
  const n: XY = [delta[0] / len, delta[1] / len], e: XY = [-n[1], n[0]], base = add(F, n, DATUM_HEIGHT), h = DATUM_BOX / 2, reach = h / Math.max(Math.abs(n[0]), Math.abs(n[1]));
  return [{ kind: 'fill', points: [F, add(base, e, DATUM_BASE / 2), add(base, e, -DATUM_BASE / 2)], head: { style: 'filled', tip: F, dir: [-n[0], -n[1]], length: DATUM_HEIGHT, width: DATUM_BASE } },
    { kind: 'line', a: add(P, n, -reach), b: base, pen: 'thin', role: 'leader' },
    { kind: 'polyline', points: [[P[0] - h, P[1] - h], [P[0] + h, P[1] - h], [P[0] + h, P[1] + h], [P[0] - h, P[1] + h], [P[0] - h, P[1] - h]], pen: 'thin', role: 'frame' },
    { kind: 'text', at: [P[0], P[1] + 1.3], text: d.letter, size: p.text, anchor: 'middle' }];
}

const FRAME_H = 6, FRAME_SYMBOL = 7, FRAME_DATUM = 6;

export function frameMarks(under: Extract<Mark, { kind: 'text' }>, f: DrawingFrame, p: StandardPreset = PLAIN): Mark[] {
  const q = textCorners(under.at, under.text, under.size, under.anchor, 0, !!under.bold);
  const x0 = Math.min(q[0][0], q[3][0]), y0 = under.at[1] + 1.6;
  return frameMarksAt([x0, y0], f, p);
}

function rowFrame(f: DrawingFrame, row: DrawingFrameComposite): DrawingFrame {
  return { ...f, value: row.value, datums: row.datums, diameter: row.diameter, material: row.material, datumModifiers: row.datumModifiers, projected: undefined, freeState: undefined, tangentPlane: undefined, composite: undefined, stacked: undefined, statistical: undefined, unequal: undefined, around: undefined };
}

export function frameMarksAt(at: XY, f: DrawingFrame, p: StandardPreset): Mark[] {
  const [x0, y0] = at, marks = frameBlockMarks(at, f, p), height = (f.composite ? 2 : 1) * FRAME_H;
  if (f.around) {
    const c: XY = [x0 - 5, y0 + height / 2], ring = (r: number): Mark => ({ kind: 'arc', center: c, u: [r, 0], v: [0, r], t0: 0, t1: 2 * Math.PI, pen: 'thin', role: 'frame' });
    marks.push(ring(1.7), ...(f.around === 'all-over' ? [ring(1.05)] : []), { kind: 'line', a: [c[0] + 1.7, c[1]], b: [x0, c[1]], pen: 'thin', role: 'frame' });
  }
  if (f.stacked) marks.push(...frameBlockMarks([x0, y0 + height], rowFrame(f, f.stacked), p));
  return marks;
}

function frameBlockMarks([x0, y0]: XY, f: DrawingFrame, p: StandardPreset): Mark[] {
  if (f.composite) {
    const { composite, ...upper } = f;
    const lower = rowFrame(f, composite);
    const top = frameBlockMarks([x0, y0], upper, p), bottom = frameBlockMarks([x0, y0 + FRAME_H], lower, p);
    const topBorder = top[0], bottomBorder = bottom[0];
    if (topBorder.kind !== 'polyline' || bottomBorder.kind !== 'polyline') return [];
    const right = Math.max(topBorder.points[1][0], bottomBorder.points[1][0]);
    const topRight = topBorder.points[1][0], bottomRight = bottomBorder.points[1][0];
    const symbolCount = characteristicMarks(f.characteristic, [0, 0]).length;
    const withoutBorderAndSymbol = (marks: Mark[], datums: string[]) => {
      const firstSymbol = 2 + datums.length;
      return [...marks.slice(1, firstSymbol), ...marks.slice(firstSymbol + symbolCount)];
    };
    return [
      { kind: 'polyline', points: [[x0, y0], [right, y0], [right, y0 + 2 * FRAME_H], [x0, y0 + 2 * FRAME_H], [x0, y0]], pen: 'thin', role: 'frame' },
      { kind: 'line', a: [x0 + FRAME_SYMBOL, y0 + FRAME_H], b: [right, y0 + FRAME_H], pen: 'thin', role: 'frame' },
      ...(topRight < right ? [{ kind: 'line' as const, a: [topRight, y0] as XY, b: [topRight, y0 + FRAME_H] as XY, pen: 'thin' as const, role: 'frame' as const }] : []),
      ...(bottomRight < right ? [{ kind: 'line' as const, a: [bottomRight, y0 + FRAME_H] as XY, b: [bottomRight, y0 + 2 * FRAME_H] as XY, pen: 'thin' as const, role: 'frame' as const }] : []),
      ...characteristicMarks(f.characteristic, [x0 + FRAME_SYMBOL / 2, y0 + FRAME_H]),
      ...withoutBorderAndSymbol(top, upper.datums),
      ...withoutBorderAndSymbol(bottom, lower.datums),
    ];
  }
  const tolText = (v: number, mode?: FrameRounding) => frameValue(v, p, mode).text, value = `${zonePrefix(f, f)}${tolText(f.value)}`, base = textWidth(value, p.text, false) + 2.5;
  const modifiers = [...(f.material ? [f.material === 'maximum' ? 'M' : 'L'] : []), ...(f.freeState ? ['F'] : []), ...(f.tangentPlane ? ['T'] : []), ...(f.projected ? ['P'] : [])];
  const height = f.projected ? tolText(f.projected, 'up') : '', heightWidth = height ? textWidth(height, p.text, false) + 1 : 0;
  const statWidth = f.statistical ? 6.6 : 0, unequal = f.unequal !== undefined ? tolText(f.unequal, 'nearest') : '', unequalWidth = unequal ? 4.4 + textWidth(unequal, p.text, false) : 0;
  const vw = base + modifiers.length * 4 + heightWidth + statWidth + unequalWidth;
  const datumWidths = f.datums.map(d => FRAME_DATUM + (f.datumModifiers?.[d] ? 4 : 0));
  const cells = [FRAME_SYMBOL, vw, ...datumWidths], x1 = x0 + cells.reduce((s, w) => s + w, 0), y1 = y0 + FRAME_H;
  const marks: Mark[] = [{ kind: 'polyline', points: [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]], pen: 'thin', role: 'frame' }];
  let x = x0;
  cells.forEach((w, k) => { if (k) marks.push({ kind: 'line', a: [x, y0], b: [x, y1], pen: 'thin', role: 'frame' }); x += w; });
  marks.push(...characteristicMarks(f.characteristic, [x0 + FRAME_SYMBOL / 2, y0 + FRAME_H / 2]));
  marks.push({ kind: 'text', at: [x0 + FRAME_SYMBOL + base / 2, y0 + 4.5], text: value, size: p.text, anchor: 'middle' });
  modifiers.forEach((m, k) => marks.push(...modifierMarks(m, [x0 + FRAME_SYMBOL + base + 2 + k * 4, y0 + FRAME_H / 2])));
  if (height) marks.push({ kind: 'text', at: [x0 + FRAME_SYMBOL + base + modifiers.length * 4 + 0.5, y0 + 4.5], text: height, size: p.text, anchor: 'start' });
  let ex = x0 + FRAME_SYMBOL + base + modifiers.length * 4 + heightWidth;
  if (f.statistical) {
    const c: XY = [ex + 3.3, y0 + FRAME_H / 2], hex = Array.from({ length: 7 }, (_, k): XY => [c[0] + 2.8 * Math.cos(k * Math.PI / 3), c[1] + 2.4 * Math.sin(k * Math.PI / 3)]);
    marks.push({ kind: 'polyline', points: hex, pen: 'thin', role: 'frame' }, { kind: 'text', at: [c[0], c[1] + 0.55], text: 'ST', size: 1.5, anchor: 'middle' });
    ex += statWidth;
  }
  if (unequal) {
    marks.push(...modifierMarks('U', [ex + 2.2, y0 + FRAME_H / 2]), { kind: 'text', at: [ex + 4.2, y0 + 4.5], text: unequal, size: p.text, anchor: 'start' });
  }
  x = x0 + FRAME_SYMBOL + vw;
  f.datums.forEach((d, k) => {
    marks.push({ kind: 'text', at: [x + FRAME_DATUM / 2, y0 + 4.5], text: d, size: p.text, anchor: 'middle' });
    const modifier = f.datumModifiers?.[d]; if (modifier) marks.push(...modifierMarks(modifier === 'maximum' ? 'M' : 'L', [x + FRAME_DATUM + 1.5, y0 + FRAME_H / 2]));
    x += datumWidths[k];
  });
  return marks;
}
