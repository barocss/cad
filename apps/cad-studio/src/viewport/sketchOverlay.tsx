import type { ReactNode, RefObject } from 'react';
import { sampleLoop } from '@barocss/cad-model/app/profiles';
import { bandShapes, liveBand } from '@barocss/cad-model/sketch/band';
import { bezierSamples } from '@barocss/cad-model/sketch/bezier';
import { evaluateEquationCurveShape, wellFormedEquationCurve } from '@barocss/cad-model/sketch';
import { ellipseError, ellipseMatches } from '@barocss/cad-model/sketch/ellipse';
import { textShapePreviewOutlines } from '@barocss/cad-model/sketch';
import { shapeOutline } from '@barocss/cad-model/sketch/loops';
import type { SnapPoint } from '@barocss/cad-model/sketch/osnap';
import { isDefaultPlane, toLocal, toWorld } from '@barocss/cad-model/sketch/plane';
import { arcOf, sampleOutline, sampleSlot, type P2 } from '@barocss/cad-model/sketch/profile';
import { hvOf, isSettled, type Polygon, type SketchPick } from '@barocss/cad-model/sketch/rules';
import type { SplineDef } from '@barocss/cad-model/sketch/spline';
import { isReservedParameterIdentifier, PARAMETER_NAME } from '@barocss/cad-model/engine';
import type { StudioDoc } from '@barocss/cad-model/doc';
import type { SketchShape, SketchState } from '@barocss/cad-model/sketch/types';
import { hasActiveExpressionEditor } from '../app/expressionReferenceBridge';
import { drivingKeys, sketchMarks, type MarkHandlers } from '../ui/SketchMarks';
import { isDenseSketchOutline } from '../ui/sketchPresentation';
import { InlineSketchDimension } from '../ui/InlineSketchDimension';
import type { ScreenBox } from '../ui/sketchConstraintMarkLayout';
import type { OrbitCamera } from './camera';
import type { DragTrimPreview } from './dragTrimStroke';
import type { CircleChordDraft } from '../sketch/useCircleFromChord';
import type { SketchAlignmentResult } from '../sketch/sketchAlignmentGuides';
import { AlignmentGuideMarks } from './AlignmentGuideMarks';
import { CircleChordMarks } from './CircleChordMarks';
import type { PathGapDraft } from '../sketch/usePathGap';
import type { OverlaidLine } from '../sketch/overlaidLines';
import { openEndLabelOffsets, type SketchOpenEnd } from '../sketch/openEnds';
import { draftEllipse, ellipseAxis, ellipseSamples, type EllipseDraft } from './ellipseDraft';
import { closedSplineOf, splineHandleGeometry } from './splineHandles';
import { orthographicSketchScale, projectSketchCircle, projectSketchEdge, type SketchViewportPick } from './sketchOutlinePick';
import { projectedBezier } from './projectedBezier';
import type { SketchLengthLabelLayout } from './sketchLengthLabelLayout';

function coversSegment(box: ScreenBox, a: readonly number[], b: readonly number[]): boolean {
  let lo = 0, hi = 1;
  const min = [box.x, box.y], max = [box.x + box.width, box.y + box.height];
  for (let axis = 0; axis < 2; axis++) {
    const delta = b[axis] - a[axis];
    if (!delta) {
      if (a[axis] < min[axis] || a[axis] > max[axis]) return false;
      continue;
    }
    const enter = (min[axis] - a[axis]) / delta, exit = (max[axis] - a[axis]) / delta;
    lo = Math.max(lo, Math.min(enter, exit));
    hi = Math.min(hi, Math.max(enter, exit));
    if (lo > hi) return false;
  }
  return true;
}

export interface SketchOverlayDraft {
  cursor: P2 | null;
  hover?: SketchViewportPick | null;
  bandHover?: number | null;
  snap?: SnapPoint | null;
  alignment?: SketchAlignmentResult | null;
  extension?: boolean;
  trim?: { kind: 'trim' | 'extend' | 'split'; points: P2[]; owner: SketchState; gap?: PathGapDraft; ends?: [P2, P2] } | null;
}

export interface CentreArcDraft {
  c: P2;
  a?: P2;
  last?: number;
  sweep: number;
  cursor?: P2;
}

/** The derived band outline cached by each Viewport. */
export interface SketchBandCache {
  done: SketchState['done'];
  shape: SketchShape | null;
  band: SketchState['band'];
  res: ReturnType<typeof liveBand>;
}

interface SketchOverlayInputs {
  sk: SketchState;
  shape: SketchShape | null;
  cam: OrbitCamera;
  w: number;
  h: number;
  rail?: ScreenBox;
  dimensionArea?: ScreenBox;
  draft: SketchOverlayDraft;
  bezierPoles: readonly P2[];
  ellipse: EllipseDraft | null;
  centreArc: CentreArcDraft | null;
  extensionGuide?: readonly P2[];
  pathGap?: PathGapDraft;
  circleChord?: CircleChordDraft;
  overlaidLine?: OverlaidLine;
  openEnds?: readonly SketchOpenEnd[];
  dragTrim?: DragTrimPreview | null;
  inspected?: readonly SketchPick[];
  constraintComparison?: Polygon;
  cornerPreview?: { shape?: Polygon; corners: readonly number[] };
  bandCache: RefObject<SketchBandCache | null>;
  picking: boolean;
  cutting: boolean;
  banding: boolean;
  pointDragging?: boolean;
  dimensions: MarkHandlers;
  parameters?: Readonly<Record<string, number>>;
  doc?: Pick<StudioDoc, 'parameters' | 'parameterExpressions' | 'drivenDimensions' | 'nodes'>;
  extraParameters?: Readonly<Record<string, number>>;
  extraExpressions?: Readonly<Record<string, string>>;
  lengthLabelLayout: SketchLengthLabelLayout;
  items: ReactNode[];
}

/** Add the active sketch's SVG marks and return its separate HTML dimension editor. */
export function drawSketchOverlay({
  sk, shape, cam, w, h, rail, dimensionArea, draft, bezierPoles, ellipse, centreArc, extensionGuide, pathGap, circleChord, overlaidLine, openEnds, dragTrim, inspected, constraintComparison, cornerPreview, bandCache, picking, cutting, banding, pointDragging = false, dimensions, parameters = {}, doc, extraParameters, extraExpressions, lengthLabelLayout, items,
}: SketchOverlayInputs): ReactNode {
  let editor: ReactNode = null;
  const P = (u: number, v: number) => cam.project(toWorld(sk.plane, [u, v]), w, h);
  // The sketch plane's grid (the ground grid shows XY at Z 0): lines a round step apart around the
  // view centre, the plane's own axes brighter.
  if (!isDefaultPlane(sk.plane)) {
    const centre = toLocal(sk.plane, cam.target), half = cam.distance * Math.tan(cam.fovY / 2) * Math.max(1, cam.aspect) * 1.2;
    const step = [1, 2, 5, 10, 20, 50, 100, 200].find(k => half * 2 / k <= 40) ?? 500;
    const u0 = Math.floor((centre[0] - half) / step) * step, u1 = Math.ceil((centre[0] + half) / step) * step;
    const v0 = Math.floor((centre[1] - half) / step) * step, v1 = Math.ceil((centre[1] + half) / step) * step;
    const seg = (a: [number, number], b: [number, number], key: string, axis: boolean) => {
      const p = P(a[0], a[1]), q = P(b[0], b[1]);
      items.push(<line key={key} x1={p[0]} y1={p[1]} x2={q[0]} y2={q[1]} className={axis ? 'sk-grid axis' : 'sk-grid'} />);
    };
    for (let u = u0; u <= u1; u += step) seg([u, v0], [u, v1], 'gu' + u, u === 0);
    for (let v = v0; v <= v1; v += step) seg([u0, v], [u1, v], 'gv' + v, v === 0);
  }
  const outlineLabels: ScreenBox[] = [];
  const referenceAnchors = new Map<string, [number, number]>();
  const labelBox = (x: number, y: number): ScreenBox => ({ x: x - 26, y: y - 11, width: 52, height: 22 });
  const label = (x: number, y: number, text: string, key: string, openInline = false, targetShape?: SketchShape) => {
    const exprMap = (targetShape as { expressions?: Record<string, string>; dimHints?: Record<string, string> } | undefined);
    const exprKey = key === 'slot-length' ? 'length' : key === 'slot-width' ? 'width' : key;
    const boundExpr = exprMap?.expressions?.[exprKey] ?? exprMap?.dimHints?.[exprKey];
    const displayText = boundExpr ? `${boundExpr} = ${text}` : text;
    const width = (key === 'diameter' || boundExpr) ? Math.max(52, displayText.length * 8 + 8) : 52;
    const box = { ...labelBox(x, y), x: x - width / 2, width };
    if (!key.startsWith('live')) outlineLabels.push(box);
    return <g key={'d' + key} className={key.startsWith('live') ? 'dim live' : 'dim'} data-dim={key} data-dim-ref-source={key.startsWith('live') ? undefined : 'sk-dim:' + key} onPointerDown={e => {
      if (key.startsWith('live')) return;
      e.stopPropagation(); e.preventDefault();
      if (openInline && !hasActiveExpressionEditor('sk-dim:' + key)) dimensions.onDimEdit?.(key);
      else dimensions.onDimClick?.(key, targetShape as Extract<SketchShape, { kind: 'circle' }> | undefined);
    }}
      onDoubleClick={e => {
        if (hasActiveExpressionEditor('sk-dim:' + key)) { e.stopPropagation(); e.preventDefault(); return; }
        if (key.startsWith('len') || key.startsWith('rad') || key === 'width' || key === 'height' || key === 'diameter') { e.stopPropagation(); dimensions.onDimEdit?.(key); }
      }}>
      <rect {...box} rx={4} className="dim-chip" /><text x={x} y={y + 4} textAnchor="middle" className="dim-text">{displayText}</text></g>;
  };
  const lengthLabel = (x: number, y: number, text: string, key: string, points: readonly (readonly number[])[], shape: Polygon) => {
    const overlaps = (box: ScreenBox) => outlineLabels.some(other => box.x < other.x + other.width && other.x < box.x + box.width
      && box.y < other.y + other.height && other.y < box.y + box.height);
    const blocked = (box: ScreenBox) => points.some((point, i) =>
      !shape.bulges?.[i] && coversSegment(box, point, points[(i + 1) % points.length]));
    const offsets = [20, -20, 44, -44, 68, -68];
    const offset = offsets.find(offset => {
      const box = labelBox(x, y + offset);
      return box.y >= 0 && box.y + box.height <= h && !overlaps(box) && !blocked(box);
    }) ?? 20;
    const centerY = y + offset;
    if (offset !== 20) {
      referenceAnchors.set(key, [x, centerY]);
      items.push(<line key={key + '-leader'} x1={x} y1={y} x2={x} y2={centerY - Math.sign(offset) * 11} className="dim-ext" />);
    }
    return label(x, centerY, text, key);
  };
  // A closed outline shows its kept H/V edges; while drawing, the edges that are H/V as drawn.
  const hv = isSettled(sk.shape) ? hvOf(sk.shape) : null, driving = isSettled(sk.shape) ? drivingKeys(sk.shape) : new Set<string>();
  const glyph = (a: [number, number], b: [number, number], key: string, edge?: number) => {
    const kind = hv && edge !== undefined ? (hv.h.includes(edge) ? 'H' : hv.v.includes(edge) ? 'V' : null) : a[1] === b[1] ? 'H' : a[0] === b[0] ? 'V' : null; if (!kind) return;
    const m = P((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
    items.push(<g key={'g' + key}><rect x={m[0] - 8} y={m[1] - 26} width={16} height={15} rx={3} className="cons-chip" /><text x={m[0]} y={m[1] - 15} textAnchor="middle" className="cons-text">{kind}</text></g>);
  };
  const renderTextShape = (key: string, shapeText: Extract<SketchShape, { kind: 'text' }>, cls: string, activeBox: boolean) => {
    const out: ReactNode[] = [];
    const preview = textShapePreviewOutlines(shapeText);
    const anchorPt = P(shapeText.at[0], shapeText.at[1]);
    if (preview) {
      const pathD = [...preview.outer, ...preview.holes]
        .filter(ring => ring.length >= 2)
        .map(ring => 'M' + ring.map(q => { const pt = P(q[0], q[1]); return `${pt[0]},${pt[1]}`; }).join('L') + 'Z')
        .join('');
      if (pathD) out.push(<path key={key} d={pathD} fillRule="evenodd" className={cls} data-sketch-text={shapeText.text} />);
      if (activeBox) {
        const minP = P(preview.bounds.min[0], preview.bounds.min[1]);
        const maxP = P(preview.bounds.max[0], preview.bounds.max[1]);
        out.push(<rect key={key + '-box'} x={Math.min(minP[0], maxP[0])} y={Math.min(minP[1], maxP[1])} width={Math.max(4, Math.abs(maxP[0] - minP[0]))} height={Math.max(4, Math.abs(maxP[1] - minP[1]))} className="sk-guide" fill="none" />);
      }
    }
    out.push(<circle key={key + '-anchor'} cx={anchorPt[0]} cy={anchorPt[1]} r={3.5} className="sk-point" />);
    return out;
  };
  // Shapes finished earlier in this sketch (regions and holes of one profile).
  // (Open pieces — a trimmed shape's rest — as lines with their ends.)
  (sk.done ?? []).forEach((d, i) => {
    if (sk.hideConstruction && d.construction) return;
    const cls = 'sk-shape done' + (d.construction ? ' construction' : '');
    if (d.kind === 'bezier') { items.push(...bezierMarks('done' + i, d.poles, P, true, cam.ortho)); return; }
    if (d.kind === 'equation-curve') {
      const ev = wellFormedEquationCurve(d) ? evaluateEquationCurveShape(d, parameters) : null;
      const pts = shapeOutline(d, parameters).map(q => { const p = P(q[0], q[1]); return p[0] + ',' + p[1]; }).join(' ');
      if (pts) {
        if (ev?.ok && ev.result.closedProfile) items.push(<polygon key={'done' + i} points={pts} className={cls} />);
        else {
          items.push(<polyline key={'done' + i} points={pts} className={cls + ' open'} />);
          if (ev?.ok) for (const [k, q] of [ev.result.start, ev.result.end].entries()) {
            const p = P(q[0], q[1]);
            items.push(<circle key={'de' + i + '.' + k} cx={p[0]} cy={p[1]} r={3} className="sk-end" />);
          }
        }
      }
      return;
    }
    if (d.kind === 'text') { items.push(...renderTextShape('done' + i, d, cls, false)); return; }
    if (d.kind === 'polygon' && !d.closed) {
      items.push(<polyline key={'done' + i} points={sampleOutline(d.points, d.bulges, false).map(q => { const p = P(q[0], q[1]); return p[0] + ',' + p[1]; }).join(' ')} className={cls + ' open'} />);
      for (const [k, q] of [d.points[0], d.points[d.points.length - 1]].entries()) { const p = P(q[0], q[1]); items.push(<circle key={'de' + i + '.' + k} cx={p[0]} cy={p[1]} r={3} className="sk-end" />); }
    } else items.push(<polygon key={'done' + i} points={shapeOutline(d, parameters).map(q => { const p = P(q[0], q[1]); return p[0] + ',' + p[1]; }).join(' ')} className={cls} />);
  });
  // B1: the band's derived outline (solid, no handles), then the shapes the Band tool has picked and the one under the pointer.
  if (sk.band) {
    if (!bandCache.current || bandCache.current.done !== sk.done || bandCache.current.shape !== sk.shape || bandCache.current.band !== sk.band) bandCache.current = { done: sk.done, shape: sk.shape, band: sk.band, res: liveBand(sk) };
    const lb = bandCache.current.res;
    if (lb && !('error' in lb)) {
      const path = (loop: Parameters<typeof sampleLoop>[0]) => 'M' + sampleLoop(loop).map(q => { const p = P(q[0], q[1]); return p[0] + ',' + p[1]; }).join('L') + 'Z';
      items.push(<path key="band" d={path(lb.outer) + (lb.hole ? path(lb.hole) : '')} className="sk-band" />);
    }
  }
  if (banding) {
    const outline = (d: SketchShape) => d.kind === 'bezier' || (d.kind === 'polygon' && !d.closed)
      || (d.kind === 'equation-curve' && !(wellFormedEquationCurve(d) && (() => { const r = evaluateEquationCurveShape(d, parameters); return r.ok && r.result.closedProfile; })()))
      ? '' : shapeOutline(d, parameters).map(q => { const p = P(q[0], q[1]); return p[0] + ',' + p[1]; }).join(' ');
    const all = bandShapes(sk), hover = draft.bandHover;
    all.forEach((d, i) => { const on = !!d.ids?.[0] && !!sk.bandPicks?.includes(d.ids[0]), pts = on || i === hover ? outline(d) : ''; if (pts) items.push(<polygon key={'bp' + i} points={pts} className={on ? 'sk-band-pick' : 'sk-band-hover'} />); });
  }
  const s = shape;
  if (s?.kind === 'rectangle') {
    const [x0, x1] = [Math.min(s.a[0], s.b[0]), Math.max(s.a[0], s.b[0])], [y0, y1] = [Math.min(s.a[1], s.b[1]), Math.max(s.a[1], s.b[1])];
    const pts = [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
    items.push(<polygon key="r" points={pts.map(p => p[0] + ',' + p[1]).join(' ')} className={'sk-shape' + (s.construction ? ' construction' : '')} />);
    pts.forEach((p, i) => items.push(<circle key={'rp' + i} cx={p[0]} cy={p[1]} r={3} className="sk-point" />));
    if (x1 > x0 && y1 > y0) { glyph([x0, y0], [x1, y0], 'b'); glyph([x1, y0], [x1, y1], 'r'); }
    const top = P((x0 + x1) / 2, y0), side = P(x1, (y0 + y1) / 2);
    const widthAt: [number, number] = [top[0], top[1] + 20];
    const heightAt: [number, number] = [side[0] + 36, side[1]];
    items.push(label(widthAt[0], widthAt[1], String(x1 - x0), 'width', false, s), label(heightAt[0], heightAt[1], String(y1 - y0), 'height', false, s));
    if (sk.shape === s && (sk.editDim === 'width' || sk.editDim === 'height') && dimensionArea) {
      const dimKey = sk.editDim;
      const isWidth = dimKey === 'width';
      const initialExpr = s.expressions?.[dimKey] ?? s.dimHints?.[dimKey] ?? null;
      const rawTrim = initialExpr?.trim() ?? '';
      const boundParameter = rawTrim && PARAMETER_NAME.test(rawTrim) && !isReservedParameterIdentifier(rawTrim) ? rawTrim : null;
      editor = <InlineSketchDimension key={dimKey} at={isWidth ? widthAt : heightAt} area={dimensionArea}
        label={isWidth ? 'Rectangle width' : 'Rectangle height'} value={isWidth ? (x1 - x0) : (y1 - y0)} driving arc={false}
        sourceId={'sk-dim:' + dimKey} doc={doc} extraParameters={extraParameters} extraExpressions={extraExpressions}
        initialExpr={initialExpr} boundParameter={boundParameter}
        onConfirm={(value, meta) => dimensions.onDimCommit?.(dimKey, value, s, meta)}
        onClose={() => dimensions.onDimEdit?.(null)}
        onTabNext={() => dimensions.onDimEdit?.(isWidth ? 'height' : 'width')} />;
    }
  } else if (s?.kind === 'circle') {
    const points = projectSketchCircle(s, P).map(point => point.join(',')).join(' ');
    items.push(<polygon key="c" points={points} className={'sk-shape' + (s.construction ? ' construction' : '')} />);
    if (sk.tool === 'dimension' && draft.hover?.kind === 'active-circle' && draft.hover.outline === s) {
      items.push(<polygon key="active-circle-hover" points={points} className="sk-pick-edge hover" />);
    }
    const cc = P(s.c[0], s.c[1]); items.push(<circle key="cc" cx={cc[0]} cy={cc[1]} r={3} className="sk-point" />);
    const e = P(s.c[0] + s.r, s.c[1]);
    const at: [number, number] = [(cc[0] + e[0]) / 2, (cc[1] + e[1]) / 2 - 16];
    items.push(<line key="rl" x1={cc[0]} y1={cc[1]} x2={e[0]} y2={e[1]} className="sk-guide" />,
      label(...at, 'Ø' + Math.round(s.r * 2e4) / 1e4, 'diameter', sk.tool === 'dimension', s));
    if (sk.tool === 'dimension' && sk.shape === s && sk.editDim === 'diameter' && dimensionArea) {
      const initialExpr = s.expressions?.diameter ?? s.dimHints?.diameter ?? (s.expressions?.radius ? `(${s.expressions.radius}) * 2` : s.dimHints?.radius ? `(${s.dimHints.radius}) * 2` : null);
      const rawTrim = initialExpr?.trim() ?? '';
      const boundParameter = rawTrim && PARAMETER_NAME.test(rawTrim) && !isReservedParameterIdentifier(rawTrim) ? rawTrim : null;
      editor = <InlineSketchDimension key="diameter" at={at} area={dimensionArea} label="Diameter of circle 1" value={2 * s.r} driving arc={false}
        sourceId="sk-dim:diameter" doc={doc} extraParameters={extraParameters} extraExpressions={extraExpressions}
        initialExpr={initialExpr} boundParameter={boundParameter}
        onConfirm={(value, meta) => dimensions.onDimCommit?.('diameter', value, s, meta)} onClose={() => dimensions.onDimEdit?.(null)} />;
    }
  } else if (s?.kind === 'slot') {
    const ring = s.r > 0 ? sampleSlot(s.a, s.b, s.r).map(p => P(p[0], p[1])) : [P(s.a[0], s.a[1]), P(s.b[0], s.b[1])];
    items.push(s.r > 0 ? <polygon key="sl" points={ring.map(p => p[0] + ',' + p[1]).join(' ')} className={'sk-shape' + (s.construction ? ' construction' : '')} />
      : <polyline key="sl" points={ring.map(p => p[0] + ',' + p[1]).join(' ')} className="sk-shape open" />);
    const a = P(s.a[0], s.a[1]), b = P(s.b[0], s.b[1]);
    items.push(<line key="slc" x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} className="sk-guide" />,
      <circle key="sa" cx={a[0]} cy={a[1]} r={3} className="sk-point" />, <circle key="sb" cx={b[0]} cy={b[1]} r={3} className="sk-point" />);
    const l = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]);
    if (l > 0) items.push(label((a[0] + b[0]) / 2, (a[1] + b[1]) / 2 - 18, fmtLen(l), 'slot-length', false, s));
    if (s.r > 0) { const e = P(s.b[0], s.b[1] + s.r); items.push(label(e[0] + 34, e[1], 'W ' + fmtLen(s.r * 2), 'slot-width', false, s)); }
  } else if (s?.kind === 'bezier') {
    items.push(...bezierMarks('bz', s.poles, P, false, cam.ortho));
  } else if (s?.kind === 'equation-curve') {
    const ev = wellFormedEquationCurve(s) ? evaluateEquationCurveShape(s, parameters) : null;
    const samplePts = shapeOutline(s, parameters);
    const pts = samplePts.map(q => { const p = P(q[0], q[1]); return p[0] + ',' + p[1]; }).join(' ');
    const cls = 'sk-shape' + (s.construction ? ' construction' : '');
    if (pts) {
      if (ev?.ok && ev.result.closedProfile) items.push(<polygon key="eq" points={pts} className={cls} />);
      else items.push(<polyline key="eq" points={pts} className={cls + ' open'} />);
      if (ev?.ok) {
        const a = P(ev.result.start[0], ev.result.start[1]), b = P(ev.result.end[0], ev.result.end[1]);
        items.push(<circle key="eq-s" cx={a[0]} cy={a[1]} r={3.5} className="sk-point" />);
        if (!ev.result.closedProfile) items.push(<circle key="eq-e" cx={b[0]} cy={b[1]} r={3.5} className="sk-end" />);
        const midSample = ev.result.sampledPoints[Math.floor(ev.result.sampledPoints.length / 2)];
        if (midSample) {
          const m = P(midSample[0], midSample[1]);
          items.push(label(m[0], m[1] - 18, s.mode === 'parametric' ? 'f(t)' : 'y=f(x)', 'live-eq'));
        }
      }
    }
  } else if (s?.kind === 'text') {
    items.push(...renderTextShape('active-txt', s, 'sk-shape' + (s.construction ? ' construction' : ''), true));
  } else if (s?.kind === 'polygon') {
    const pts = s.points.map(p => P(p[0], p[1])); const cur = draft.cursor;
    const scale = orthographicSketchScale(cam, w, h);
    const paths = Array.from({ length: s.closed ? s.points.length : Math.max(0, s.points.length - 1) }, (_, i) => projectSketchEdge(s, i, P, scale));
    const ring = paths.flatMap(path => path.slice(0, -1));
    const last = pts.at(-1);
    if (!s.closed && last) ring.push([last[0], last[1]]);
    const line = s.closed || s.pending ? ring : cur ? [...ring, P(cur[0], cur[1])] : ring;
    const shapeClass = 'sk-shape' + (s.construction ? ' construction' : '') + (cornerPreview?.shape ? ' sk-corner-source' : '');
    items.push(s.closed ? <polygon key="pg" points={line.map(p => p[0] + ',' + p[1]).join(' ')} className={shapeClass} />
      : <polyline key="pl" points={line.map(p => p[0] + ',' + p[1]).join(' ')} className={shapeClass + ' open'} />);
    if (constraintComparison) {
      const comparison = constraintComparison.points.map(([u, v]) => P(u, v));
      items.push(<polygon key="constraint-comparison" className="sk-constraint-comparison" aria-hidden="true"
        points={comparison.map(p => `${p[0]},${p[1]}`).join(' ')} />);
    }
    if (cornerPreview?.shape) {
      const shape = cornerPreview.shape;
      const candidate = shape.points.flatMap((_, i) => projectSketchEdge(shape, i, P, scale).slice(0, -1));
      items.push(<polygon key="corner-preview" className="sk-corner-preview" aria-hidden="true"
        points={candidate.map(p => `${p[0]},${p[1]}`).join(' ')} />);
    }
    for (const i of cornerPreview?.corners ?? []) {
      const p = pts[i];
      if (p) items.push(<circle key={`corner-target-${i}`} cx={p[0]} cy={p[1]} r={6.5}
        className="sk-pick-point sk-corner-target" data-corner-index={i} aria-hidden="true" pointerEvents="none" />);
    }
    const underIndex = items.length;
    const ell = isSettled(s) && !!s.ellipse && ellipseMatches(s); // (An ellipse's 96 tiny arcs get no radius labels or centre dots; its centre and axis ends are marked instead.)
    const dense = !ell && isDenseSketchOutline(s.points.length);
    if (ell) [s.ellipse!.center, ...[0, 1, 2, 3].map(k => s.points[k * s.points.length / 4])].forEach((q, i) => { const p = P(q[0], q[1]); items.push(<circle key={'ep' + i} cx={p[0]} cy={p[1]} r={3.5} className="sk-point" />); });
    else if (!dense) pts.forEach((p, i) => items.push(<circle key={'p' + i} cx={p[0]} cy={p[1]} r={3.5} className="sk-point" />));
    const csp = closedSplineOf(s); // (D353: handles only on a closed spline, whose radius chips are hidden so they do not cover them)
    if (csp) items.push(...splineHandleMarks(csp, P));
    if (!dense) (s.tangents ?? []).forEach(j => { const p = pts[j]; if (p) items.push(<g key={'tg' + j}><rect x={p[0] + 6} y={p[1] - 22} width={16} height={15} rx={3} className="cons-chip" /><text x={p[0] + 14} y={p[1] - 11} textAnchor="middle" className="cons-text">T</text></g>); });
    const n = s.points.length;
    for (let i = 0; i < (s.closed ? n : n - 1); i++) {
      const a = s.points[i], b = s.points[(i + 1) % n], bulge = s.bulges?.[i] ?? 0;
      if (bulge) {
        const arc = arcOf(a, b, bulge), t = arc.start + arc.sweep / 2, m = P(arc.center[0] + arc.radius * Math.cos(t), arc.center[1] + arc.radius * Math.sin(t));
        const cc = P(arc.center[0], arc.center[1]); if (!ell && !dense) items.push(<circle key={'ac' + i} cx={cc[0]} cy={cc[1]} r={2} className="sk-point" />);
        if (s.closed && !s.pending && !csp && !ell && !dense && !driving.has('rad' + i)) items.push(label(m[0], m[1] - 18, 'R' + fmtLen(arc.radius), 'rad' + i));
        if (!dense && (s.equalRadii ?? []).some(p => p.includes(i))) items.push(<g key={'eq' + i}><rect x={m[0] + 30} y={m[1] - 26} width={16} height={15} rx={3} className="cons-chip" /><text x={m[0] + 38} y={m[1] - 15} textAnchor="middle" className="cons-text">=</text></g>);
        if (!dense && (s.concentric ?? []).some(p => p.includes(i))) items.push(<circle key={'oc' + i} cx={cc[0]} cy={cc[1]} r={6} className="sk-guide" fill="none" />);
        continue;
      }
      if (!dense) glyph(a, b, 'p' + i, i);
      if (s.closed && !s.pending && !dense && !driving.has('len' + i)) {
        const m = P((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
        items.push(lengthLabel(m[0], m[1], fmtLen(Math.hypot(b[0] - a[0], b[1] - a[1])), 'len' + i, pts, s));
      }
    }
    if (!s.closed && !s.pending && cur && n) {
      const last = s.points[n - 1];
      if (cur[0] === last[0] || cur[1] === last[1]) glyph(last, cur, 'live');
      const len = Math.hypot(cur[0] - last[0], cur[1] - last[1]); const m = P((cur[0] + last[0]) / 2, (cur[1] + last[1]) / 2);
      if (len > 0) items.push(label(m[0], m[1] + 20, (Math.round(len * 10) / 10).toString(), 'live-len'));
    }
    if (isSettled(s)) {
      const marks = sketchMarks({ shape: s, view: { width: w, height: h }, dimensionArea, outlineLabels, referenceAnchors, rail, done: sk.done,
        project: P, outlinePath: index => paths[index], picked: sk.picked ?? [], inspected,
        hover: picking && draft.hover?.kind !== 'parked-outline-point' && draft.hover?.kind !== 'active-circle' ? draft.hover ?? null : null,
        editDim: sk.editDim, lengthLabelLayout, canDragLengthLabels: picking,
        doc, extraParameters, extraExpressions,
        onDimClick: dimensions.onDimClick, onDimEdit: dimensions.onDimEdit, onDimCommit: dimensions.onDimCommit });
      items.splice(underIndex, 0, ...marks.under);
      items.push(...marks.svg);
      editor = marks.html;
    }
  }
  const hover = draft.hover;
  if (picking && hover?.kind === 'parked-outline-point' && sk.done?.includes(hover.outline)) {
    const [cx, cy] = P(...hover.point);
    items.push(<circle key="parked-outline-point" data-sketch-entity="point:parked" cx={cx} cy={cy} r={7} className="sk-pick-point hover" />);
  }
  // The Bézier tool's control points so far, and (from the second) the curve they make with the cursor as the next one.
  if (sk.tool === 'bezier' && bezierPoles.length) {
    const cur = draft.cursor, bp = bezierPoles;
    items.push(...bezierMarks('bzd', cur ? [...bp, cur] : bp, P, false, cam.ortho));
  }
  // The Ellipse tool's draft: the circle of the first axis while its end is chosen, then the ellipse with the pointer as its other semi-axis.
  const ed = sk.tool === 'ellipse' ? ellipse : null, ec = draft.cursor;
  if (ed) {
    const C = P(ed.c[0], ed.c[1]); items.push(<circle key="ed-c" cx={C[0]} cy={C[1]} r={3.5} className="sk-point" />);
    if (!ed.a && ec) {
      const ax = ellipseAxis(ed.c, ec);
      if (ax) {
        const ring = ellipseSamples({ center: ed.c, rx: ax.rx, ry: ax.rx, angle: 0 }).map(q => P(q[0], q[1])), q = P(ec[0], ec[1]);
        items.push(<polygon key="ed-r" points={ring.map(p => p[0] + ',' + p[1]).join(' ')} className="sk-guide" fill="none" />, <line key="ed-l" x1={C[0]} y1={C[1]} x2={q[0]} y2={q[1]} className="sk-guide" />);
        items.push(label((C[0] + q[0]) / 2, (C[1] + q[1]) / 2 - 16, 'Rx ' + fmtLen(ax.rx) + ' · ' + (Math.round(ax.angle * 10) / 10) + '°', 'live-ellipse-rx'));
      }
    } else if (ed.a) {
      const A = P(ed.a[0], ed.a[1]), def = ec ? draftEllipse(ed, ec) : null;
      items.push(<line key="ed-a" x1={C[0]} y1={C[1]} x2={A[0]} y2={A[1]} className="sk-guide" />, <circle key="ed-ap" cx={A[0]} cy={A[1]} r={3.5} className="sk-point" />);
      if (def) {
        const ring = ellipseSamples(def).map(q => P(q[0], q[1])), why = ellipseError(def);
        items.push(<polygon key="ed-e" points={ring.map(p => p[0] + ',' + p[1]).join(' ')} className={why ? 'sk-guide' : 'sk-shape'} fill="none" />);
        const m = P(ec![0], ec![1]); items.push(label(m[0] + 30, m[1] - 14, 'Rx ' + fmtLen(def.rx) + ' · Ry ' + fmtLen(def.ry), 'live-ellipse-r'));
      }
    }
  }
  // The trim tool's target: the piece a click removes.
  // The centre arc being drawn: its circle while the start is chosen, then the arc so far and its radii.
  const ca = sk.tool === 'carc' ? centreArc : null;
  if (ca) {
    const C = P(ca.c[0], ca.c[1]); items.push(<circle key="ca-c" cx={C[0]} cy={C[1]} r={3} className="sk-point" />);
    if (!ca.a && ca.cursor) {
      const r = Math.hypot(ca.cursor[0] - ca.c[0], ca.cursor[1] - ca.c[1]), ring = Array.from({ length: 73 }, (_, k) => P(ca.c[0] + r * Math.cos(k * Math.PI / 36), ca.c[1] + r * Math.sin(k * Math.PI / 36)));
      const q = P(ca.cursor[0], ca.cursor[1]);
      items.push(<polyline key="ca-r" points={ring.map(p => p[0] + ',' + p[1]).join(' ')} className="sk-guide" fill="none" />, <line key="ca-l" x1={C[0]} y1={C[1]} x2={q[0]} y2={q[1]} className="sk-guide" />);
      if (r > 0) items.push(label((C[0] + q[0]) / 2, (C[1] + q[1]) / 2 - 18, 'R' + fmtLen(r), 'live-carc-r'));
    } else if (ca.a) {
      const r = Math.hypot(ca.a[0] - ca.c[0], ca.a[1] - ca.c[1]), t0 = Math.atan2(ca.a[1] - ca.c[1], ca.a[0] - ca.c[0]), n = Math.max(2, Math.ceil(Math.abs(ca.sweep) / (Math.PI / 36)));
      const arc = Array.from({ length: n + 1 }, (_, k) => P(ca.c[0] + r * Math.cos(t0 + ca.sweep * k / n), ca.c[1] + r * Math.sin(t0 + ca.sweep * k / n)));
      const A = P(ca.a[0], ca.a[1]), E = arc[arc.length - 1];
      items.push(<polyline key="ca-arc" points={arc.map(p => p[0] + ',' + p[1]).join(' ')} className="sk-shape open" />,
        <line key="ca-a" x1={C[0]} y1={C[1]} x2={A[0]} y2={A[1]} className="sk-guide" />, <line key="ca-e" x1={C[0]} y1={C[1]} x2={E[0]} y2={E[1]} className="sk-guide" />,
        <circle key="ca-ap" cx={A[0]} cy={A[1]} r={3.5} className="sk-point" />);
      if (Math.abs(ca.sweep) > 1e-3) items.push(label(E[0] + 30, E[1] - 14, (Math.round(Math.abs(ca.sweep) * 1800 / Math.PI) / 10) + '°', 'live-carc-a'));
    }
  }
  if (circleChord) items.push(<CircleChordMarks key="circle-chord" draft={circleChord} project={P} />);
  const trim = cutting && draft.trim?.owner === sk && draft.trim.gap === pathGap ? draft.trim : null;
  if (extensionGuide) items.push(<polyline key="arc-extension" className="sk-guide sk-arc-extension" fill="none"
    points={extensionGuide.map(point => { const q = P(...point); return q[0] + ',' + q[1]; }).join(' ')} />);
  if (trim?.kind === 'split') { const p = P(trim.points[0][0], trim.points[0][1]); items.push(<circle key="split" cx={p[0]} cy={p[1]} r={5} className="sk-split" />); }
  else if (trim) items.push(<polyline key="trim" points={trim.points.map(q => { const p = P(q[0], q[1]); return p[0] + ',' + p[1]; }).join(' ')} className={trim.gap ? 'sk-trim sk-path-gap' : trim.kind === 'extend' ? 'sk-extend' : 'sk-trim'} />);
  trim?.ends?.forEach((point, index) => {
    const p = P(...point);
    items.push(<circle key={'gap-end-' + index} cx={p[0]} cy={p[1]} r={4} className="sk-split sk-path-gap-end" />);
  });
  if (dragTrim) {
    const points = (path: readonly P2[]) => path.map(point => {
      const [x, y] = P(...point);
      return x + ',' + y;
    }).join(' ');
    items.push(<g key="drag-trim" className="sk-drag-trim">
      <polyline className="sk-guide sk-drag-trim-path" fill="none" points={points(dragTrim.path)} />
      {dragTrim.intervals.map((interval, i) => <polyline key={i} className="sk-trim sk-drag-trim-interval" points={points(interval)} />)}
    </g>);
  }
  if (overlaidLine) {
    const a = P(...overlaidLine.start), b = P(...overlaidLine.end);
    items.push(<g key="overlaid-line" className="sk-overlaid-line" data-shape={overlaidLine.shape + 1} data-side={overlaidLine.side + 1} data-id={overlaidLine.id}>
      <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} />
      <circle cx={a[0]} cy={a[1]} r={3.5} />
      <circle cx={b[0]} cy={b[1]} r={3.5} fill="var(--bg)" />
    </g>);
  }
  if (openEnds?.length) {
    const projected: [number, number][] = openEnds.map(end => {
      const q = P(end.point[0], end.point[1]);
      return [q[0], q[1]];
    });
    const offsets = openEndLabelOffsets(projected);
    items.push(
      <g key="open-ends" className="sk-open-ends" pointerEvents="none">
        {openEnds.map((end, index) => {
          const [x, y] = projected[index];
          if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
          const { dx, dy } = offsets[index];
          const labelWidth = Math.max(44, end.label.length * 6.8 + 10);
          const bx = dx < 0 ? x + dx : x + dx;
          const by = y + dy;
          const leaderX = dx < 0 ? bx + labelWidth : bx;
          return (
            <g
              key={`open-end-${end.chainIndex}-${end.role}`}
              className="sk-open-end"
              data-open-end={end.label}
              data-open-chain={end.chainIndex + 1}
              data-open-role={end.role}
              data-open-point={`${end.point[0]},${end.point[1]}`}
              pointerEvents="none"
            >
              <circle cx={x} cy={y} r={10} className="sk-open-end-ring" />
              <polygon points={`${x},${y - 5.5} ${x + 5.5},${y} ${x},${y + 5.5} ${x - 5.5},${y}`} className="sk-open-end-diamond" />
              <line x1={x} y1={y} x2={leaderX} y2={by + 9} className="sk-open-end-leader" />
              <rect x={bx} y={by} width={labelWidth} height={18} rx={4} className="sk-open-end-pill" />
              <text x={bx + labelWidth / 2} y={by + 12.5} textAnchor="middle" className="sk-open-end-text">{end.label}</text>
            </g>
          );
        })}
      </g>,
    );
  }
  const showAlignment = !!draft.alignment && !cutting && !banding && !circleChord?.second && (!picking || pointDragging);
  if (showAlignment && draft.alignment) {
    items.push(<AlignmentGuideMarks key="alignment-guides" alignment={draft.alignment} project={P} />);
  }
  const cur = picking || circleChord?.second ? null : draft.cursor;
  if (cur) { const p = P(cur[0], cur[1]); items.push(<g key="cur"><line x1={p[0] - 8} y1={p[1]} x2={p[0] + 8} y2={p[1]} className="sk-cursor" /><line x1={p[0]} y1={p[1] - 8} x2={p[0]} y2={p[1] + 8} className="sk-cursor" /></g>); }
  // The object snap the pointer is on: its mark (square end, triangle middle, circle centre, diamond quarter) and name.
  const sn = picking ? null : draft.snap;
  if (cur && sn) {
    const p = P(cur[0], cur[1]), r = 6, mark = sn.kind === 'end' || sn.kind === 'origin' || sn.kind === 'calculated' ? <rect x={p[0] - r} y={p[1] - r} width={2 * r} height={2 * r} />
      : sn.kind === 'mid' ? <polygon points={`${p[0]},${p[1] - r - 1} ${p[0] + r + 1},${p[1] + r} ${p[0] - r - 1},${p[1] + r}`} />
      : sn.kind === 'centre' ? <circle cx={p[0]} cy={p[1]} r={r} /> : <polygon points={`${p[0]},${p[1] - r - 1} ${p[0] + r + 1},${p[1]} ${p[0]},${p[1] + r + 1} ${p[0] - r - 1},${p[1]}`} />;
    const occurrence = 'occurrenceId' in sn && typeof sn.occurrenceId === 'string' ? sn.occurrenceId : undefined;
    items.push(<g key="osnap" className="sk-osnap" data-snap-occurrence={occurrence}>{mark}<text x={p[0] + 11} y={p[1] - 9}>{draft.extension ? 'Extension' : ({ end: 'End', mid: 'Middle', centre: 'Centre', quadrant: 'Quadrant', origin: 'Origin', calculated: 'Calculated', crossing: 'Crossing' } as const)[sn.kind]}</text></g>);
  }
  return editor;
}

export const fmtLen = (v: number) => String(Math.round(v * 10) / 10);
/** A Bézier curve's marks (D354): the control polygon dashed, the curve solid (display samples), the control points as dots; `light`: a finished one. */
function bezierMarks(key: string, poles: readonly P2[], P: (u: number, v: number) => readonly number[], light: boolean, ortho: boolean): ReactNode[] {
  // (A malformed stored shape draws nothing.)
  if (!Array.isArray(poles) || poles.length > 4 || !poles.every(q => Array.isArray(q) && Number.isFinite(q[0]) && Number.isFinite(q[1]))) return [];
  const pts = poles.map(([u, v]): P2 => {
    const [x, y] = P(u, v);
    return [x, y];
  });
  if (pts.some(point => !point.every(Number.isFinite))) return [];
  const str = (a: readonly (readonly number[])[]) => a.map(p => p[0] + ',' + p[1]).join(' ');
  const out: ReactNode[] = [];
  if (pts.length >= 2) out.push(<polyline key={key + 'g'} points={str(pts)} className="sk-guide" fill="none" />);
  if (poles.length >= 3) {
    const curve = ortho ? projectedBezier(pts) : bezierSamples(poles).map(q => P(q[0], q[1]));
    out.push(<polyline key={key + 'c'} points={str(curve)} data-sketch-curve="bezier"
      className={'sk-shape' + (light ? ' done' : '') + ' open'} style={{ fill: 'none' }} />);
  }
  pts.forEach((p, i) => out.push(<circle key={key + 'p' + i} cx={p[0]} cy={p[1]} r={light ? 3 : 3.5} className={light ? 'sk-end' : 'sk-point'} />));
  return out;
}
/** A spline's handles (D353): at each fit point a handle line 30 px each way along its tangent (the handle, else the automatic one) with a dot at each end; the fit points are dots. */
function splineHandleMarks(def: SplineDef, P: (u: number, v: number) => readonly number[]): ReactNode[] {
  const out: ReactNode[] = [];
  splineHandleGeometry(def, P).forEach((g, i) => {
    out.push(<line key={'sh' + i} x1={g.back[0]} y1={g.back[1]} x2={g.fwd[0]} y2={g.fwd[1]} className="sk-handle" />,
      <circle key={'sha' + i} cx={g.back[0]} cy={g.back[1]} r={4} className="sk-handle-end" />, <circle key={'shb' + i} cx={g.fwd[0]} cy={g.fwd[1]} r={4} className="sk-handle-end" />,
      <circle key={'shc' + i} cx={g.c[0]} cy={g.c[1]} r={3.5} className="sk-point" />);
  });
  return out;
}
