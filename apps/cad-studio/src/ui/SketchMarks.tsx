// What the viewport draws over a closed outline for its constraints: driving dimensions (lines with
// arrows and a value chip, double-click to edit), glyphs of explicit constraints, the picked and hovered
// points and edges, and the inline dimension editor.
import type { MouseEvent, PointerEvent, ReactNode } from 'react';
import type { SketchShape } from '../viewport/Viewport';
import { arcOf, type P2 } from '@barocss/cad-model/sketch/profile';
import {
  axisDiameterEndpoints, axisDiameterGeometry, axisDiameterKey, derivedPatternCircles, dimensionLabel, dimensionValue,
  drivingDimensionValue, edgeCircleGapEndpoints, edgeCircleGapGeometry, findDerivedPatternCircle, parseAxisDiameterKey,
  parsePatternCopyKey, resolveReferenceDimension, samePick, type Polygon, type SketchPick,
} from '@barocss/cad-model/sketch/rules';
import type { Project } from '@barocss/cad-model/sketch/select';
import { isReservedParameterIdentifier, PARAMETER_NAME } from '@barocss/cad-model/engine';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { hasActiveExpressionEditor } from '../app/expressionReferenceBridge';
import { InlineSketchDimension, type DimensionAxis, type InlineSketchDimensionConfirmMeta } from './InlineSketchDimension';
import { constraintMarkSize, placeConstraintMarksDetailed, type ScreenBox } from './sketchConstraintMarkLayout';
import type { SketchLengthLabel, SketchLengthLabelLayout } from '../viewport/sketchLengthLabelLayout';
import './constraints.css';

export interface MarkHandlers {
  onDimClick?(key: string, source?: SketchShape): void;
  onDimEdit?(key: string | null): void;
  onDimCommit?(key: string, value: number, source: Polygon | Extract<SketchShape, { kind: 'circle' | 'rectangle' }>, meta?: InlineSketchDimensionConfirmMeta): void;
}
interface Args extends MarkHandlers { shape: Polygon; project: Project; outlinePath(index: number): readonly XY[]; view: { width: number; height: number }; dimensionArea?: ScreenBox; outlineLabels: readonly ScreenBox[]; referenceAnchors: ReadonlyMap<string, XY>; rail?: ScreenBox; picked: readonly SketchPick[]; inspected?: readonly SketchPick[]; hover: SketchPick | null; editDim: string | null | undefined;
  doc?: Pick<StudioDoc, 'parameters' | 'parameterExpressions' | 'drivenDimensions' | 'nodes'>;
  extraParameters?: Readonly<Record<string, number>>;
  extraExpressions?: Readonly<Record<string, string>>;
  lengthLabelLayout?: SketchLengthLabelLayout;
  canDragLengthLabels?: boolean;
  /** The sketch's finished shapes (a finished circle can be hovered and picked to dimension it). */
  done?: readonly SketchShape[] }
/** `under`: drawn beneath the outline's own labels (the picked / hovered highlight); `svg`: on top. */
export interface Marks { under: ReactNode[]; svg: ReactNode[]; html: ReactNode }

const fmt = (v: number) => String(Math.round(v * 100) / 100);
type XY = [number, number];
const add = (a: XY, b: XY, k = 1): XY => [a[0] + b[0] * k, a[1] + b[1] * k];
const unit = (a: XY, b: XY): XY => { const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; };

/** Keys of the dimensions drawn as driving dimensions (the plain labels skip them). */
export function drivingKeys(s: Polygon): Set<string> {
  const keys = new Set<string>();
  Object.keys(s.lengths ?? {}).forEach(i => { if (!s.bulges?.[+i]) keys.add('len' + i); });
  Object.keys(s.radii ?? {}).forEach(i => { if (s.bulges?.[+i]) keys.add('rad' + i); });
  return keys;
}

export function sketchMarks({ shape: s, project, outlinePath, view, dimensionArea, outlineLabels, referenceAnchors, rail, picked, inspected = [], hover, editDim, done = [], doc, extraParameters, extraExpressions, lengthLabelLayout, canDragLengthLabels, onDimClick, onDimEdit, onDimCommit }: Args): Marks {
  const n = s.points.length, P = (p: readonly number[]): XY => { const q = project(p[0], p[1]); return [q[0], q[1]]; };
  const pts = s.points.map(P), centroid: XY = [pts.reduce((a, p) => a + p[0], 0) / n, pts.reduce((a, p) => a + p[1], 0) / n];
  const svg: ReactNode[] = [], under: ReactNode[] = [], anchors = new Map(referenceAnchors);
  const mid = (i: number): XY => {
    const b = s.bulges?.[i] ?? 0, a = s.points[i] as P2, c = s.points[(i + 1) % n] as P2;
    if (!b) return P([(a[0] + c[0]) / 2, (a[1] + c[1]) / 2]);
    const arc = arcOf(a, c, b), t = arc.start + arc.sweep / 2; return P([arc.center[0] + arc.radius * Math.cos(t), arc.center[1] + arc.radius * Math.sin(t)]);
  };
  /** The screen normal of a→b that points away from the outline's centre. */
  const outward = (a: XY, b: XY): XY => { const u = unit(a, b), nrm: XY = [-u[1], u[0]], m: XY = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    return (m[0] + nrm[0] - centroid[0]) ** 2 + (m[1] + nrm[1] - centroid[1]) ** 2 >= (m[0] - nrm[0] - centroid[0]) ** 2 + (m[1] - nrm[1] - centroid[1]) ** 2 ? nrm : [-nrm[0], -nrm[1]]; };

  const ring = (c: readonly number[], r: number) => Array.from({ length: 73 }, (_, k) => P([c[0] + r * Math.cos(k * Math.PI / 36), c[1] + r * Math.sin(k * Math.PI / 36)]));
  const circleOf = (p: SketchPick) => { if (p.done) { const d = done[p.i]; return d?.kind === 'circle' ? d : null; } return s.circles?.[p.i] ?? null; };
  // The outline's attached circles and derived linear pattern copies.
  (s.circles ?? []).forEach((c, j) => {
    const q = P(c.c);
    under.push(<polyline key={'ci' + j} points={ring(c.c, c.r).map(p => p.join(',')).join(' ')} className="sk-shape" />, <circle key={'cc' + j} cx={q[0]} cy={q[1]} r={2.5} className="sk-point" />);
  });
  derivedPatternCircles(s).forEach(dc => {
    const q = P(dc.c);
    under.push(
      <polyline key={'pci' + dc.sideId} data-pattern-copy={`${dc.patternId}:${dc.ordinal}`} points={ring(dc.c, dc.r).map(p => p.join(',')).join(' ')} className="sk-shape" strokeDasharray="5 3" />,
      <circle key={'pcc' + dc.sideId} cx={q[0]} cy={q[1]} r={2.5} className="sk-point" />,
    );
  });

  // Draw inspection first so the selected entities retain their own marks on top.
  const mark = (p: SketchPick, cls: 'inspected' | 'hover' | 'on') => {
    const entity = p.kind === 'pattern-circle' ? `pattern-circle:${p.pattern ?? ''}:${p.i}` : `${p.kind}:${p.done ? 'done:' : ''}${p.i}`;
    const key = `${cls}:${entity}`;
    if (p.kind === 'pattern-circle') {
      const dc = p.pattern ? findDerivedPatternCircle(s, p.pattern, p.i) : null;
      if (dc) under.push(<polyline key={key} data-sketch-entity={entity} points={ring(dc.c, dc.r).map(q => q.join(',')).join(' ')} className={'sk-pick-edge ' + cls} />);
    } else if (p.kind === 'circle') {
      const c = circleOf(p);
      if (c) under.push(<polyline key={key} data-sketch-entity={entity} points={ring(c.c, c.r).map(q => q.join(',')).join(' ')} className={'sk-pick-edge ' + cls} />);
    } else if (p.kind === 'point') {
      const q = pts[p.i];
      if (q) under.push(<circle key={key} data-sketch-entity={entity} cx={q[0]} cy={q[1]} r={cls === 'inspected' ? 10 : 7} className={'sk-pick-point ' + cls} />);
    } else if (p.i >= 0 && p.i < n) {
      under.push(<polyline key={key} data-sketch-entity={entity} points={outlinePath(p.i).map(q => q.join(',')).join(' ')} className={'sk-pick-edge ' + cls} />);
    }
  };
  inspected.forEach((p, index) => { if (!inspected.slice(0, index).some(q => samePick(p, q))) mark(p, 'inspected'); });
  if (hover && !picked.some(p => samePick(p, hover))) mark(hover, 'hover');
  picked.forEach(p => mark(p, 'on'));

  const dimensionBoxes = [...outlineLabels];
  const resets: ReactNode[] = [];
  const chip = (at: XY, text: string, key: string, driving: boolean, lengthLabel?: SketchLengthLabel, manual = false) => {
    const boundExpr = s.expressions?.[key] ?? s.dimHints?.[key];
    const displayText = boundExpr ? `${boundExpr} = ${text}` : text;
    const w = Math.max(40, displayText.length * 7.4 + 14);
    const box = { x: at[0] - w / 2, y: at[1] - 11, width: w, height: 22 };
    dimensionBoxes.push(box);
    anchors.set(key, at);
    const label = dimensionLabel(s, key);
    const layout = lengthLabelLayout;
    const positionable = canDragLengthLabels && layout && lengthLabel;
    const editingOther = hasActiveExpressionEditor('sk-dim:' + key);
    const events = positionable && !editingOther ? layout.handlers(
      lengthLabel,
      () => onDimClick?.(key, s),
      () => {
        if (hasActiveExpressionEditor('sk-dim:' + key)) onDimClick?.(key, s);
        else onDimEdit?.(key);
      },
    ) : {
      onPointerDown(e: PointerEvent<SVGGElement>) { e.stopPropagation(); e.preventDefault(); onDimClick?.(key, s); },
      onDoubleClick(e: MouseEvent<SVGGElement>) {
        e.stopPropagation();
        if (hasActiveExpressionEditor('sk-dim:' + key)) { e.preventDefault(); return; }
        onDimEdit?.(key);
      },
    };
    svg.push(<g key={'dd' + key} className={'dim' + (driving ? ' driving' : '') + (positionable ? ' label-positionable' : '')} data-dim={key} data-dim-ref-source={'sk-dim:' + key} {...events}>
      <title>{`${label}${boundExpr ? ` (${boundExpr})` : ''} · ${positionable ? 'drag to move · ' : ''}double-click to edit`}</title>
      <rect {...box} rx={4} className="dim-chip" />
      <text x={at[0]} y={at[1] + 4} textAnchor="middle" className="dim-text">{displayText}</text></g>);
    if (layout && lengthLabel && manual && editDim !== key && at[0] >= 0 && at[0] <= view.width && at[1] >= 0 && at[1] <= view.height) {
      const size = 22, gap = 4, right = box.x + w + gap;
      const left = right + size <= view.width ? right : box.x - size - gap;
      const name = `Reset ${label.toLowerCase()} label position`;
      dimensionBoxes.push({ x: left, y: box.y, width: size, height: size });
      resets.push(<button key={key} type="button" className="dim-reset-position" style={{ left, top: box.y }}
        data-dim-reset={key} data-sketch-action aria-label={name} title={name}
        onClick={() => layout.reset(lengthLabel)}
        onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation(); }}>↶</button>);
    }
  };
  const arrow = (tip: XY, dir: XY, key: string) => {
    const back = add(tip, dir, -8), side: XY = [-dir[1] * 3.5, dir[0] * 3.5];
    svg.push(<path key={key} d={`M${tip[0]},${tip[1]}L${back[0] + side[0]},${back[1] + side[1]}L${back[0] - side[0]},${back[1] - side[1]}Z`} className="dim-arrow" />);
  };
  /** A linear dimension a–b (measured between `ends`, default a and b), its line offset outwards with extension lines from a and b. */
  const linear = (a: XY, b: XY, value: number, key: string, ends: [XY, XY] = [a, b], lengthIndex?: number) => {
    const o = outward(ends[0], ends[1]), u = unit(ends[0], ends[1]);
    const normal: XY = [-u[1], u[0]];
    let label: SketchLengthLabel | undefined;
    if (lengthLabelLayout && lengthIndex !== undefined) {
      const p = s.points[lengthIndex], q = s.points[(lengthIndex + 1) % n];
      const pixelsPerMillimeter = Math.hypot(b[0] - a[0], b[1] - a[1]) / Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (Number.isFinite(pixelsPerMillimeter) && pixelsPerMillimeter > 0) {
        const sign = normal[0] * o[0] + normal[1] * o[1] < 0 ? -1 : 1;
        label = { shape: s, index: lengthIndex, normal, pixelsPerMillimeter, automatic: sign * 26 / pixelsPerMillimeter };
      }
    }
    const manual = label && lengthLabelLayout?.position(label);
    const offset = manual === undefined || !label ? 26 : manual * label.pixelsPerMillimeter;
    const axis = manual === undefined ? o : normal;
    const extension = offset < 0 ? add([0, 0], axis, -1) : axis;
    const startGap = Math.min(Math.abs(offset), 4);
    const a2 = add(ends[0], axis, offset), b2 = add(ends[1], axis, offset);
    svg.push(<line key={'dx1' + key} data-dim-extension={label && key} x1={a[0] + extension[0] * startGap} y1={a[1] + extension[1] * startGap} x2={a2[0] + extension[0] * 5} y2={a2[1] + extension[1] * 5} className="dim-ext" />,
      <line key={'dx2' + key} data-dim-extension={label && key} x1={b[0] + extension[0] * startGap} y1={b[1] + extension[1] * startGap} x2={b2[0] + extension[0] * 5} y2={b2[1] + extension[1] * 5} className="dim-ext" />,
      <line key={'dl' + key} data-dim-line={label && key} x1={a2[0]} y1={a2[1]} x2={b2[0]} y2={b2[1]} className="dim-line" />);
    arrow(a2, [-u[0], -u[1]], 'da1' + key); arrow(b2, u, 'da2' + key);
    chip([(a2[0] + b2[0]) / 2, (a2[1] + b2[1]) / 2], fmt(value), key, true, label, manual !== undefined);
  };

  // Driving dimensions.
  for (const key of drivingKeys(s)) {
    const i = Number(key.slice(3)), v = dimensionValue(s, key); if (v === null) continue;
    if (key.startsWith('len')) linear(pts[i], pts[(i + 1) % n], v, key, undefined, i);
    else {
      const arc = arcOf(s.points[i] as P2, s.points[(i + 1) % n] as P2, s.bulges![i]), c = P(arc.center), m = mid(i), u = unit(c, m);
      svg.push(<line key={'rl' + key} x1={c[0]} y1={c[1]} x2={m[0]} y2={m[1]} className="dim-line" />);
      arrow(m, u, 'ra' + key); chip(add(m, u, 30), 'R' + fmt(v), key, true);
    }
  }
  // Circle diameters and centre distances from outline points.
  (s.circles ?? []).forEach((c, j) => { const e = P([c.c[0] + c.r * Math.SQRT1_2, c.c[1] + c.r * Math.SQRT1_2]); chip([e[0] + 26, e[1] - 12], 'Ø' + fmt(c.r * 2), 'cdia' + j, false); });
  /** Where an edge's distance to a circle is measured from: the edge's line straight across from the centre. */
  const footOf = (edge: number, axis: 0 | 1, c: readonly number[]) => { const p = s.points[edge]; return axis === 1 ? [c[0], p[1]] : [p[0], c[1]]; };
  (s.rules ?? []).forEach(r => {
    if (r.kind === 'cedge') {
      const c = s.circles?.[r.circle]; if (!c || !s.points[r.edge]) return;
      const f = P(footOf(r.edge, r.axis, c.c)), q = P(c.c), u = unit(f, q), key = `cedge${r.edge}_${r.circle}`;
      svg.push(<line key={'cl' + key} x1={f[0]} y1={f[1]} x2={q[0]} y2={q[1]} className="dim-line" />);
      arrow(f, [-u[0], -u[1]], 'ca1' + key); arrow(q, u, 'ca2' + key);
      chip([(f[0] + q[0]) / 2 + u[1] * 22, (f[1] + q[1]) / 2 - u[0] * 22], fmt(r.value), key, true); return;
    }
    if (r.kind === 'cgap') {
      const c = s.circles?.[r.circle]; if (!c || !s.points[r.edge]) return;
      const ends = edgeCircleGapEndpoints(s.points as P2[], r.edge, r.axis, r.side, c); if (!ends) return;
      const f = P(ends.foot), q = P(ends.nearest), u = unit(f, q), key = `cgap${r.edge}_${r.circle}`;
      svg.push(<line key={'cl' + key} data-dim-line={key} data-dim-kind="cgap" x1={f[0]} y1={f[1]} x2={q[0]} y2={q[1]} className="dim-line" />);
      arrow(f, [-u[0], -u[1]], 'ca1' + key); arrow(q, u, 'ca2' + key);
      chip([(f[0] + q[0]) / 2 + u[1] * 22, (f[1] + q[1]) / 2 - u[0] * 22], fmt(r.value), key, true); return;
    }
    if (r.kind === 'adia') {
      const ends = axisDiameterEndpoints(s.points as P2[], r.point, r.axis); if (!ends) return;
      const pt = P(ends.target), mir = P(ends.mirror), foot = P(ends.foot), u = unit(mir, pt), key = axisDiameterKey(r.point, r.axis);
      const cx = pts.reduce((sum, q) => sum + q[0], 0) / n, cy = pts.reduce((sum, q) => sum + q[1], 0) / n;
      const n0: XY = [-u[1], u[0]];
      const sign = (foot[0] - cx) * n0[0] + (foot[1] - cy) * n0[1] >= 0 ? 1 : -1;
      const perp: XY = [n0[0] * sign, n0[1] * sign];
      const pt2 = add(pt, perp, 28), mir2 = add(mir, perp, 28), foot2 = add(foot, perp, 28);
      svg.push(
        <line key={'adx1' + key} x1={pt[0] + perp[0] * 4} y1={pt[1] + perp[1] * 4} x2={pt2[0] + perp[0] * 5} y2={pt2[1] + perp[1] * 5} className="dim-ext" />,
        <line key={'adx2' + key} x1={mir[0] + perp[0] * 4} y1={mir[1] + perp[1] * 4} x2={mir2[0] + perp[0] * 5} y2={mir2[1] + perp[1] * 5} className="dim-ext" strokeDasharray="4 3" />,
        <line key={'adm' + key} x1={mir2[0]} y1={mir2[1]} x2={foot2[0]} y2={foot2[1]} className="dim-line" strokeDasharray="4 3" />,
        <line key={'adl' + key} data-dim-line={key} data-dim-kind="adia" x1={foot2[0]} y1={foot2[1]} x2={pt2[0]} y2={pt2[1]} className="dim-line" />,
        <line key={'adt' + key} x1={foot2[0] - perp[0] * 6} y1={foot2[1] - perp[1] * 6} x2={foot2[0] + perp[0] * 6} y2={foot2[1] + perp[1] * 6} className="dim-ext" />,
      );
      arrow(mir2, [-u[0], -u[1]], 'ada1' + key); arrow(pt2, u, 'ada2' + key);
      chip(foot2, 'Ø' + fmt(r.value), key, true); return;
    }
    if (r.kind === 'ccdist' || r.kind === 'ccdx' || r.kind === 'ccdy') {
      const a = s.circles?.[r.a]?.c, b = s.circles?.[r.b]?.c; if (!a || !b) return;
      const key = `${r.kind}${r.a}_${r.b}`;
      if (r.kind === 'ccdist') { linear(P(a), P(b), r.value, key); return; }
      const m = r.kind === 'ccdx' ? 0 : 1, o = 1 - m, far = Math.max(a[o], b[o]), at = (p: readonly number[]) => P(m === 0 ? [p[0], far] : [far, p[1]]);
      linear(P(a), P(b), r.value, key, [at(a), at(b)]); return;
    }
    if (r.kind === 'pcdx' || r.kind === 'pcdy') {
      const dc = findDerivedPatternCircle(s, r.pattern, r.ordinal), a = s.points[r.a];
      if (!dc || !a) return;
      const key = `${r.kind}${r.a}_${r.pattern}_${r.ordinal}`;
      const m = r.kind === 'pcdx' ? 0 : 1, o = 1 - m, far = Math.max(a[o], dc.c[o]);
      const at = (p: readonly number[]) => P(m === 0 ? [p[0], far] : [far, p[1]]);
      linear(pts[r.a], P(dc.c), r.value, key, [at(a), at(dc.c)]); return;
    }
    if (r.kind !== 'cdist' && r.kind !== 'cdx' && r.kind !== 'cdy') return;
    const c = s.circles?.[r.circle], a = s.points[r.a]; if (!c || !a) return;
    const key = `${r.kind}${r.a}_${r.circle}`;
    if (r.kind === 'cdist') { linear(pts[r.a], P(c.c), r.value, key); return; }
    const m = r.kind === 'cdx' ? 0 : 1, o = 1 - m, far = Math.max(a[o], c.c[o]);
    const at = (p: readonly number[]) => P(m === 0 ? [p[0], far] : [far, p[1]]);
    linear(pts[r.a], P(c.c), r.value, key, [at(a), at(c.c)]);
  });
  (s.rules ?? []).forEach(r => {
    if ((r.kind !== 'distance' && r.kind !== 'dx' && r.kind !== 'dy') || !pts[r.a] || !pts[r.b]) return;
    if (r.kind === 'distance') { linear(pts[r.a], pts[r.b], r.value, `dist${r.a}_${r.b}`); return; }
    // Along an axis: measured between the points carried across to the far side of both.
    const a = s.points[r.a], b = s.points[r.b], m = r.kind === 'dx' ? 0 : 1, o = 1 - m, far = Math.max(a[o], b[o]);
    const at = (p: readonly number[]) => P(m === 0 ? [p[0], far] : [far, p[1]]);
    linear(pts[r.a], pts[r.b], r.value, `${r.kind}${r.a}_${r.b}`, [at(a), at(b)]);
  });

  // Persistent read-only reference dimensions: never open inline driving editor on click/double-click.
  (s.references ?? []).forEach(ref => {
    const resolved = resolveReferenceDimension(s, ref);
    if (!resolved.ok || !pts[resolved.a] || !pts[resolved.b]) return;
    const pa = s.points[resolved.a], pb = s.points[resolved.b];
    const sa = pts[resolved.a], sb = pts[resolved.b];
    let ends: [XY, XY] = [sa, sb];
    if (ref.kind !== 'distance') {
      const m = ref.kind === 'dx' ? 0 : 1, o = 1 - m, far = Math.max(pa[o], pb[o]);
      const at = (p: readonly number[]) => P(m === 0 ? [p[0], far] : [far, p[1]]);
      ends = [at(pa), at(pb)];
    }
    const o = outward(ends[0], ends[1]);
    const a2 = add(ends[0], o, 38), b2 = add(ends[1], o, 38);
    const midPt: XY = [(a2[0] + b2[0]) / 2, (a2[1] + b2[1]) / 2];
    const text = `(${fmt(resolved.value)})`;
    const w = Math.max(44, text.length * 7.4 + 14);
    const box = { x: midPt[0] - w / 2, y: midPt[1] - 11, width: w, height: 22 };
    dimensionBoxes.push(box);
    svg.push(
      <line key={'rx1' + ref.id} x1={sa[0] + o[0] * 4} y1={sa[1] + o[1] * 4} x2={a2[0] + o[0] * 5} y2={a2[1] + o[1] * 5} className="dim-ext ref" />,
      <line key={'rx2' + ref.id} x1={sb[0] + o[0] * 4} y1={sb[1] + o[1] * 4} x2={b2[0] + o[0] * 5} y2={b2[1] + o[1] * 5} className="dim-ext ref" />,
      <line key={'rl' + ref.id} data-dim-line={ref.id} data-dim-kind="ref" x1={a2[0]} y1={a2[1]} x2={b2[0]} y2={b2[1]} className="dim-line ref" />,
      <g key={'dr' + ref.id} className="dim ref" data-dim-ref={ref.id} data-dim-kind="ref" pointerEvents="none">
        <title>{`${resolved.label} · read-only reference (does not constrain sketch)`}</title>
        <rect {...box} rx={4} className="dim-chip" />
        <text x={midPt[0]} y={midPt[1] + 4} textAnchor="middle" className="dim-text">{text}</text>
      </g>,
    );
  });

  /** Where an angle between straight edges a and b is drawn: an arc at their shared point, else midway between them. */
  const angleMark = (a: number, b: number): { at: XY; arc?: string } => {
    const v = (a + 1) % n === b ? b : (b + 1) % n === a ? a : -1;
    if (v < 0) { const ma = mid(a), mb = mid(b); return { at: [(ma[0] + mb[0]) / 2, (ma[1] + mb[1]) / 2] }; }
    const o = pts[v], far = (i: number) => pts[i === v ? (i + 1) % n : i];
    const ua = unit(o, far(a)), ub = unit(o, far(b)), r = 34;
    const delta = Math.atan2(ua[0] * ub[1] - ua[1] * ub[0], ua[0] * ub[0] + ua[1] * ub[1]);
    const bis = unit([0, 0], [ua[0] + ub[0], ua[1] + ub[1]]), p0 = add(o, ua, r), p1 = add(o, ub, r);
    return { at: add(o, Math.hypot(bis[0], bis[1]) ? bis : [-ua[1], ua[0]], r + 22), arc: `M${p0[0]},${p0[1]}A${r},${r} 0 0 ${delta > 0 ? 1 : 0} ${p1[0]},${p1[1]}` };
  };
  (s.rules ?? []).forEach(r => {
    if (r.kind !== 'angle' || r.a >= n || r.b >= n) return;
    const m = angleMark(r.a, r.b), key = `ang${r.a}_${r.b}`;
    if (m.arc) svg.push(<path key={'ar' + key} d={m.arc} className="dim-line" fill="none" />);
    chip(m.at, fmt(r.value) + '°', key, true);
  });

  // Glyphs of explicit constraints, stacked along each edge past its H/V chip.
  const stack = new Map<string, number>();
  const glyphs: { preferred: XY; target: XY; text: string; key: string; title: string }[] = [];
  const glyph = (preferred: XY, target: XY, text: string, key: string, title: string) =>
    glyphs.push({ preferred, target, text, key, title });
  // Inside the edge, stepping along it upwards on screen: the edge's length label sits below its middle.
  const onEdge = (i: number, text: string, key: string, title: string) => {
    const k = (stack.get('e' + i) ?? 0) + 1; stack.set('e' + i, k);
    const a = pts[i], b = pts[(i + 1) % n], u0 = unit(a, b), u: XY = u0[1] > 0 || (u0[1] === 0 && u0[0] < 0) ? [-u0[0], -u0[1]] : u0, o = outward(a, b), m = mid(i);
    glyph(add(add(m, u, 22 * k), o, -20), m, text, key, title);
  };
  const onPoint = (i: number, text: string, key: string, title: string) => {
    const k = (stack.get('p' + i) ?? 0); stack.set('p' + i, k + 1);
    const q = pts[i]; glyph([q[0] - 16 - 20 * k, q[1] + 16], q, text, key, title);
  };
  const onCircle = (j: number, text: string, key: string, title: string) => {
    const c = s.circles?.[j]; if (!c) return;
    const k = (stack.get('c' + j) ?? 0); stack.set('c' + j, k + 1);
    const q = P(c.c); glyph([q[0] - 16 - 20 * k, q[1] - 16], q, text, key, title);
  };
  (s.rules ?? []).forEach((r, k) => {
    if (r.kind === 'parallel' || r.kind === 'perpendicular' || r.kind === 'equal') {
      const sym = r.kind === 'parallel' ? '∥' : r.kind === 'perpendicular' ? '⊥' : '=';
      const edgeName = (index: number) => `${s.bulges?.[index] ? 'arc' : 'edge'} ${index + 1}`;
      const title = r.kind === 'perpendicular' && r.at === 'shared-endpoint'
        ? `Perpendicular at the shared endpoint of ${edgeName(r.a)} and ${edgeName(r.b)}`
        : `${r.kind[0].toUpperCase() + r.kind.slice(1)} edges ${r.a + 1} and ${r.b + 1}`;
      onEdge(r.a, sym, `ga${k}`, title); onEdge(r.b, sym, `gb${k}`, title);
    } else if (r.kind === 'fix') onPoint(r.point, '⚓', `gf${k}`, `Point ${r.point + 1} fixed`);
    else if (r.kind === 'coincident') onPoint(r.point, '◎', `gc${k}`, `Point ${r.point + 1} on the centre of arc ${r.arc + 1}`);
    else if (r.kind === 'symmetric') {
      const title = `Points ${r.a + 1} and ${r.b + 1} symmetric about edge ${r.line + 1}`;
      onPoint(r.a, '⟷', `gsa${k}`, title); onPoint(r.b, '⟷', `gsb${k}`, title); onEdge(r.line, '⟷', `gsl${k}`, title);
    } else if (r.kind === 'csym') {
      const title = `Circles ${r.a + 1} and ${r.b + 1} symmetric about edge ${r.line + 1}`;
      onCircle(r.a, '⟷', `gcsa${k}`, title); onCircle(r.b, '⟷', `gcsb${k}`, title); onEdge(r.line, '⟷', `gcsl${k}`, title);
    } else if (r.kind === 'cconc') {
      const title = `Concentric circles ${r.a + 1} and ${r.b + 1}`;
      onCircle(r.a, '◎', `gcc${k}`, title);
    } else if (r.kind === 'carcconc') {
      const title = `Concentric arc ${r.arc + 1} and circle ${r.circle + 1}`;
      onCircle(r.circle, '◎', `gac${k}`, title);
    } else if (r.kind === 'ctan') {
      const title = `Edge ${r.edge + 1} tangent to circle ${r.circle + 1}`;
      onEdge(r.edge, '⌒', `gte${k}`, title); onCircle(r.circle, '⌒', `gtc${k}`, title);
    } else if (r.kind === 'actan') {
      const title = `Arc ${r.arc + 1} tangent to circle ${r.circle + 1}`;
      onEdge(r.arc, '⌒', `gate${k}`, title); onCircle(r.circle, '⌒', `gatc${k}`, title);
    } else if (r.kind === 'cctan') {
      const title = `Circles ${r.a + 1} and ${r.b + 1} tangent`;
      onCircle(r.a, '⌒', `gcta${k}`, title); onCircle(r.b, '⌒', `gctb${k}`, title);
    }
  });

  if (rail) dimensionBoxes.push(rail);
  const layout = placeConstraintMarksDetailed(glyphs.map(mark => mark.preferred), dimensionBoxes, view);
  const placements = layout.positions;
  const { width, height } = constraintMarkSize;
  glyphs.forEach(({ preferred, target, text, key, title }, i) => {
    const [x, y] = placements[i];
    if (placements[i] !== preferred) under.push(<line key={key + '-leader'} x1={target[0]} y1={target[1]} x2={x} y2={y} className="cons-leader" />);
    svg.push(<g key={key} className="cons-glyph"><title>{title}</title>
      <rect x={x - width / 2} y={y - height / 2} width={width} height={height} rx={3} className="cons-chip" />
      <text x={x} y={y + 4} textAnchor="middle" className="cons-text">{text}</text></g>);
  });

  // The inline editor, over the dimension being edited.
  let html: ReactNode = null;
  if (editDim) {
    const authored = drivingDimensionValue(s, editDim);
    const v = authored ?? dimensionValue(s, editDim);
    const d = /^(?:dist|dx|dy)(\d+)_(\d+)$/.exec(editDim), g = /^ang(\d+)_(\d+)$/.exec(editDim), cd = /^(?:cdist|cdx|cdy)(\d+)_(\d+)$/.exec(editDim);
    const cc = /^(?:ccdist|ccdx|ccdy)(\d+)_(\d+)$/.exec(editDim), ce = /^cedge(\d+)_(\d+)$/.exec(editDim), cg = /^cgap(\d+)_(\d+)$/.exec(editDim);
    const ad = parseAxisDiameterKey(editDim);
    const pk = parsePatternCopyKey(editDim);
    const centreOf = (j: number) => s.circles?.[j] ? P(s.circles[j].c) : null;
    const halfway = (a: XY | null, b: XY | null) => a && b ? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] as XY : null;
    const at = anchors.get(editDim) ?? (pk ? (() => {
      const a = pts[pk.a], dc = findDerivedPatternCircle(s, pk.pattern, pk.ordinal);
      return a && dc ? halfway(a, P(dc.c)) : null;
    })() : ad ? (() => {
      const g = axisDiameterGeometry(s, ad.point, ad.axis);
      if (!g) return null;
      const pt = P(g.target), mir = P(g.mirror), foot = P(g.foot), u = unit(mir, pt);
      const cx = pts.reduce((sum, q) => sum + q[0], 0) / n, cy = pts.reduce((sum, q) => sum + q[1], 0) / n;
      const n0: XY = [-u[1], u[0]];
      const sign = (foot[0] - cx) * n0[0] + (foot[1] - cy) * n0[1] >= 0 ? 1 : -1;
      return add(foot, [n0[0] * sign, n0[1] * sign], 28);
    })() : cc ? halfway(centreOf(+cc[1]), centreOf(+cc[2])) : cg ? (() => { const g = edgeCircleGapGeometry(s, +cg[1], +cg[2]);
      return g ? halfway(P(g.foot), P(g.nearest)) : null; })() : ce ? (() => { const c = s.circles?.[+ce[2]]; const e = +ce[1];
      return c && s.points[e] ? halfway(P(footOf(e, s.hv?.h.includes(e) ? 1 : 0, c.c)), P(c.c)) : null; })() : cd ? (() => { const a = pts[+cd[1]], b = centreOf(+cd[2]); return a && b ? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] as XY : null; })() : g ? angleMark(+g[1], +g[2]).at : d ? (() => { const a = pts[+d[1]], b = pts[+d[2]]; return a && b ? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] as XY : null; })()
      : (() => { const i = Number(editDim.slice(3)); return i < n ? add(mid(i), outward(pts[i], pts[(i + 1) % n]), 26) : null; })());
    if (v !== null && at && dimensionArea) {
      const pair = d ?? cd ?? cc;
      const axes = cc ? { a: 'ccdist', h: 'ccdx', v: 'ccdy' } : cd ? { a: 'cdist', h: 'cdx', v: 'cdy' } : { a: 'dist', h: 'dx', v: 'dy' };
      const initialExpr = s.expressions?.[editDim] ?? s.dimHints?.[editDim] ?? null;
      const rawTrim = initialExpr?.trim() ?? '';
      const boundParameter = rawTrim && PARAMETER_NAME.test(rawTrim) && !isReservedParameterIdentifier(rawTrim) ? rawTrim : null;
      const tabCycle: string[] = [];
      if (s.closed && n === 4 && s.hv?.h.includes(0) && s.hv?.v.includes(1) && !(s.bulges ?? []).some(b => Math.abs(b) > 1e-6)) {
        tabCycle.push('len0', 'len1');
      } else {
        for (let i = 0; i < (s.closed ? n : Math.max(0, n - 1)); i++) {
          const isArc = Math.abs(s.bulges?.[i] ?? 0) > 1e-6;
          tabCycle.push(`${isArc ? 'rad' : 'len'}${i}`);
        }
      }
      const tabIdx = tabCycle.indexOf(editDim);
      const handleTabNext = tabCycle.length > 1 && tabIdx >= 0
        ? (dir: 1 | -1) => {
            const nextKey = tabCycle[(tabIdx + dir + tabCycle.length) % tabCycle.length];
            onDimEdit?.(nextKey);
          }
        : undefined;
      html = <InlineSketchDimension key={editDim} at={at} area={dimensionArea} value={v} label={dimensionLabel(s, editDim)}
        driving={authored !== undefined} arc={editDim.startsWith('rad')}
        sourceId={'sk-dim:' + editDim} doc={doc} extraParameters={extraParameters} extraExpressions={extraExpressions}
        initialExpr={initialExpr} boundParameter={boundParameter}
        onConfirm={(value, meta) => onDimCommit?.(editDim, value, s, meta)} onClose={() => onDimEdit?.(null)}
        onTabNext={handleTabNext}
        onAxis={pair ? (axis: DimensionAxis) => onDimEdit?.(axes[axis] + pair[1] + '_' + pair[2]) : undefined} />;
    }
  }
  if (layout.budgetExceeded || layout.crowdedCount) {
    const left = Math.max(12, rail ? rail.x + rail.width + 12 : 12);
    html = <>{html}<div role="status" aria-label="Constraint symbol crowding" className="sk-constraint-crowding"
      style={{ left, top: Math.max(52, (rail?.y ?? 40) + 8), maxWidth: Math.max(160, Math.min(360, view.width - left - 16)) }}>
      {layout.budgetExceeded ? 'Constraint symbol layout limit reached.' : 'Constraint symbols are crowded.'} Zoom in or inspect the Constraints list. All symbols are retained.
    </div></>;
  }
  return { under, svg, html: resets.length ? <>{html}{resets}</> : html };
}
