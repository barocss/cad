import { useMemo } from 'react';
import { pickArcCenterlineEdge } from '@barocss/cad-model/drawing/arcCenterline';
import { pickArcLengthEdge, resolveArcLengthEdge } from '@barocss/cad-model/drawing/arcLength';
import { BISECTOR_EXTENSION_MM, pickBisectorCenterlineEdge, resolveBisectorCenterline } from '@barocss/cad-model/drawing/bisectorCenterline';
import { MIN_CENTER_MARK_GROUP_MEMBERS, pickCenterMarkGroupCircle, resolveCenterMarkGroup, validateCenterMarkGroupCandidate } from '@barocss/cad-model/drawing/centerMarkGroup';
import { pickChamferLineEdge } from '@barocss/cad-model/drawing/chamferDim';
import { pickCircleSeparationEdge } from '@barocss/cad-model/drawing/circleSeparation';
import { pickCylinderSilhouette } from '@barocss/cad-model/drawing/cylinderDiameter';
import { resolveDatumTarget, type DrawingDatumTarget } from '@barocss/cad-model/drawing/datumTargets';
import { inView, orientFor, resolveDimension, resolveLine, roundIn } from '@barocss/cad-model/drawing/dimensions';
import { checkEdgeConditionValues, edgeConditionMarks, pickEdgeConditionEdge, resolveEdgeCondition } from '@barocss/cad-model/drawing/edgeCondition';
import { qualifyHoleTableRim } from '@barocss/cad-model/drawing/holeTable';
import { pickRadialThicknessCircle } from '@barocss/cad-model/drawing/radialThickness';
import { curveMark, dimensionMarks, placementOf, projectionOf, withShownText } from '@barocss/cad-model/drawing/sheet';
import { presetFor } from '@barocss/cad-model/drawing/standard';
import { isDetailRef, isPictorialView, isViewId, type CircleSeparationMode, type DimView, type DrawingDimension, type DrawingEdgeCondition, type DrawingSettings, type XY } from '@barocss/cad-model/drawing/types';
import { fromSheet, toSheet } from '@barocss/cad-model/drawing/views';
import { VIRTUAL_SHARP_OVERSHOOT_MM, pickVirtualSharpEdge, resolveVirtualSharp } from '@barocss/cad-model/drawing/virtualSharp';
import { marksSvg, type SheetAnnotationSelection } from '@barocss/cad-model/io/svg';
import type { useDrawingSheet } from '../useDrawingSheet';
import { endpointSnap, pointIn } from './workspaceSnap';
import { detailFor, showDetailHidden, type EdgeConditionDraft, type Hover, type Pending, type Tool } from './workspaceTypes';

type SheetPipeline = ReturnType<typeof useDrawingSheet>;

export interface UseDrawingOverlayParams {
  sheetPipeline: SheetPipeline;
  hover: Hover | null;
  pending: Pending | null;
  tool: Tool;
  circleGapMode: CircleSeparationMode;
  ecDraft: EdgeConditionDraft;
  settings: DrawingSettings;
  inspectedTarget: DrawingDatumTarget | null;
  targetChoices: readonly DrawingDatumTarget[];
  projectionActionOwner: object;
  selected: SheetAnnotationSelection | null;
  sourceCurrent: boolean;
  mmPerPx: () => number;
}

/** Pure cursor/hover/tool-preview SVG overlay memo extracted from `DrawingWorkspace.tsx` (#915). */
export function useDrawingOverlay({
  sheetPipeline,
  hover,
  pending,
  tool,
  circleGapMode,
  ecDraft,
  settings,
  inspectedTarget,
  targetChoices,
  projectionActionOwner,
  selected,
  sourceCurrent,
  mmPerPx,
}: UseDrawingOverlayParams): string {
  const { layout, views, bodies, bodyMassSources, sheet, busy, scope, doc } = sheetPipeline;

  return useMemo(() => {
    if (!layout || !views) return '';
    const parts: string[] = [];
    const P = (x: DimView) => placementOf(layout, sheet ?? undefined, x)!, R = (x: DimView) => projectionOf(views, sheet ?? undefined, x)!;
    const v = hover ? P(hover.view) : null;
    const draftArc = pending?.kind === 'arc-centerline' && pending.source.projection === views
      && pending.source.settings === settings && !busy ? pending : null;
    const inspectedArc = selected?.kind === 'arc-centerline' ? sheet?.arcCenterlines?.find(r => r.ok && r.item.id === selected.id)?.item : undefined;
    const arcSources = draftArc ?? inspectedArc;
    if (arcSources && sourceCurrent && scope.kind === 'part') {
      const { view } = arcSources;
      const placement = layout.views[view];
      if (!placement.hidden && !placement.breaks?.length) {
        const refs = [arcSources.first, ...('second' in arcSources ? [arcSources.second] : [])];
        for (const ref of refs) {
          const source = resolveArcLengthEdge(views[view], ref, view, false);
          if (!source.ok) continue;
          const g = source.geometry, radius = g.radius * placement.scale;
          parts.push(`<g class="dw-hover" data-arc-centerline-source pointer-events="none">${marksSvg([{
            kind: 'arc', center: toSheet(placement, g.center), u: [radius, 0], v: [0, -radius],
            t0: g.startAngle, t1: g.startAngle + g.sweep, pen: 'visible',
          }])}</g>`);
        }
      }
    }
    if (inspectedTarget && targetChoices.includes(inspectedTarget)) {
      const pr = views[inspectedTarget.view], resolved = resolveDatumTarget(pr, inspectedTarget);
      const edge = resolved.ok ? pr.edges.find(e => e.name === inspectedTarget.point?.edge) : undefined;
      const placement = P(inspectedTarget.view);
      if (edge?.ends && placement && !placement.hidden) {
        const [a, b] = edge.ends.map(p => toSheet(placement, inView(pr, p)));
        return `<g class="dw-hover" aria-label="Datum endpoint candidate preview" pointer-events="none">${marksSvg([{ kind: 'line', a, b, pen: 'visible' }])}</g>`;
      }
    }
    if (pending?.kind === 'note' && hover) {
      const t = toSheet(layout.views[pending.leader.view], pending.leader.at);
      parts.push(`<g class="dw-preview"><line x1="${t[0]}" y1="${t[1]}" x2="${hover.q[0]}" y2="${hover.q[1]}" stroke-width="0.25"/></g><circle class="dw-pick" cx="${t[0]}" cy="${t[1]}" r="0.9"/>`);
      return parts.join('');
    }
    if (pending?.kind === 'detail-center') return '';
    if (pending?.kind === 'detail') {
      const placement = P(pending.view); if (!placement || placement.hidden) return '';
      const c = toSheet(placement, pending.center);
      parts.push(`<circle class="dw-pick" cx="${c[0]}" cy="${c[1]}" r="0.9"/>`);
      if (hover) {
        if (pending.shape === 'rect') {
          const hw = Math.abs(hover.q[0] - c[0]), hh = Math.abs(hover.q[1] - c[1]);
          if (hw > 0 && hh > 0) parts.push(`<g class="dw-preview"><rect x="${c[0] - hw}" y="${c[1] - hh}" width="${2 * hw}" height="${2 * hh}" fill="none" stroke-width="0.25"/></g>`);
        } else {
          const r = Math.hypot(hover.q[0] - c[0], hover.q[1] - c[1]);
          if (r > 0) parts.push(`<g class="dw-preview"><circle cx="${c[0]}" cy="${c[1]}" r="${r}" fill="none" stroke-width="0.25"/></g>`);
        }
      }
      return parts.join('');
    }
    if (pending?.kind === 'datum-line') {
      const q = toSheet(P(pending.view), pending.from);
      parts.push(`<circle class="dw-pick" cx="${q[0]}" cy="${q[1]}" r="0.9"/>`);
      if (hover) parts.push(`<g class="dw-preview"><line x1="${q[0]}" y1="${q[1]}" x2="${hover.q[0]}" y2="${hover.q[1]}" stroke-width="0.25"/></g>`);
      return parts.join('');
    }
    if (pending?.kind === 'datum-target') {
      const resolved = resolveDatumTarget(views[pending.view], pending.target);
      if (resolved.ok) {
        const q = toSheet(P(pending.view), inView(views[pending.view], resolved.at));
        parts.push(`<circle class="dw-pick" cx="${q[0]}" cy="${q[1]}" r="0.9"/>`);
        if (hover) parts.push(`<g class="dw-preview"><line x1="${q[0]}" y1="${q[1]}" x2="${hover.q[0]}" y2="${hover.q[1]}" stroke-width="0.25"/></g>`);
      }
      return parts.join('');
    }
    if (pending?.kind === 'standalone-frame') {
      if (hover) parts.push(`<circle class="dw-pick" cx="${hover.q[0]}" cy="${hover.q[1]}" r="0.9"/>`);
      return parts.join('');
    }
    const draftCmg = pending?.kind === 'center-mark-group' && pending.source.projection === views
      && pending.source.settings === settings && !busy ? pending : null;
    const inspectedCmg = selected?.kind === 'center-mark-group' ? sheet?.centerMarkGroups?.find(r => r.ok && r.item.id === selected.id) : undefined;
    if (sourceCurrent && scope.kind === 'part' && (draftCmg || inspectedCmg)) {
      const view = draftCmg ? draftCmg.view : inspectedCmg!.item.view;
      const placement = layout.views[view];
      if (!placement.hidden && !placement.breaks?.length) {
        const prView = views[view];
        const circles: { center: XY; radius: number }[] = [];
        if (draftCmg) {
          for (const ref of draftCmg.members) {
            const match = prView.edges.find(e => e.name === ref.edge && e.kind === 'circle' && e.circle && Math.hypot(e.circle.center[0] - ref.near[0], e.circle.center[1] - ref.near[1], e.circle.center[2] - ref.near[2]) <= 1e-3 * Math.max(1, e.circle.radius));
            if (match?.circle) circles.push({ center: inView(prView, match.circle.center), radius: match.circle.radius });
          }
          if (draftCmg.members.length >= MIN_CENTER_MARK_GROUP_MEMBERS) {
            const preview = resolveCenterMarkGroup(prView, draftCmg.members, view);
            if (preview.ok) {
              parts.push(`<g class="dw-preview" data-center-mark-group-preview pointer-events="none">${marksSvg(preview.geometry.segments.map(([a, b]) => ({
                kind: 'line', a: toSheet(placement, a), b: toSheet(placement, b), pen: 'center',
              })))}</g>`);
            }
          }
        } else if (inspectedCmg?.ok) {
          for (const m of inspectedCmg.geometry.members) circles.push({ center: m.center, radius: m.radius });
        }
        for (const circle of circles) {
          const radius = circle.radius * placement.scale;
          parts.push(`<g class="dw-hover" data-center-mark-group-source pointer-events="none">${marksSvg([{
            kind: 'arc', center: toSheet(placement, circle.center), u: [radius, 0], v: [0, -radius],
            t0: 0, t1: 2 * Math.PI, pen: 'visible',
          }])}</g>`);
        }
      }
    }
    const draftCl = pending?.kind === 'bisector-centerline' && pending.source.projection === views
      && pending.source.settings === settings && !busy ? pending : null;
    const inspectedCl = selected?.kind === 'bisector-centerline' ? sheet?.bisectorCenterlines?.find(r => r.ok && r.item.id === selected.id) : undefined;
    if (sourceCurrent && scope.kind === 'part' && (draftCl || inspectedCl)) {
      const view = draftCl ? draftCl.view : inspectedCl!.item.view;
      const placement = layout.views[view];
      if (!placement.hidden && !placement.breaks?.length) {
        const prView = views[view];
        if (draftCl) {
          const firstLine = resolveLine(prView, draftCl.first);
          if (firstLine) {
            parts.push(`<g class="dw-hover" data-bisector-centerline-source pointer-events="none">${marksSvg([{
              kind: 'line', a: toSheet(placement, firstLine[0]), b: toSheet(placement, firstLine[1]), pen: 'visible',
            }])}</g>`);
          }
          if (hover && hover.view === view && hover.edge) {
            const secondPick = pickBisectorCenterlineEdge(prView, hover.edge, view);
            if (secondPick.ok) {
              const preview = resolveBisectorCenterline(prView, draftCl.first, secondPick.ref, view);
              if (preview.ok) {
                const A = toSheet(placement, preview.geometry.start);
                const B = toSheet(placement, preview.geometry.end);
                const dx = B[0] - A[0], dy = B[1] - A[1], len = Math.hypot(dx, dy);
                if (len > 1e-9) {
                  const ux = dx / len, uy = dy / len;
                  parts.push(`<g class="dw-preview" data-bisector-centerline-preview pointer-events="none">${marksSvg([{
                    kind: 'line',
                    a: [A[0] - ux * BISECTOR_EXTENSION_MM, A[1] - uy * BISECTOR_EXTENSION_MM],
                    b: [B[0] + ux * BISECTOR_EXTENSION_MM, B[1] + uy * BISECTOR_EXTENSION_MM],
                    pen: 'center',
                  }])}</g>`);
                }
              }
            }
          }
        } else if (inspectedCl?.ok) {
          for (const [a, b] of [inspectedCl.geometry.firstEnds, inspectedCl.geometry.secondEnds]) {
            parts.push(`<g class="dw-hover" data-bisector-centerline-source pointer-events="none">${marksSvg([{
              kind: 'line', a: toSheet(placement, a), b: toSheet(placement, b), pen: 'visible',
            }])}</g>`);
          }
        }
      }
    }
    const draftVs = pending?.kind === 'virtual-sharp' && pending.source.projection === views
      && pending.source.settings === settings && !busy ? pending : null;
    const inspectedVs = selected?.kind === 'virtual-sharp' ? sheet?.virtualSharps?.find(r => r.ok && r.item.id === selected.id) : undefined;
    if (sourceCurrent && scope.kind === 'part' && (draftVs || inspectedVs)) {
      const view = draftVs ? draftVs.view : inspectedVs!.item.view;
      const placement = layout.views[view];
      if (!placement.hidden && !placement.breaks?.length) {
        const prView = views[view];
        if (draftVs) {
          const firstLine = resolveLine(prView, draftVs.first);
          if (firstLine) {
            parts.push(`<g class="dw-hover" data-virtual-sharp-source pointer-events="none">${marksSvg([{
              kind: 'line', a: toSheet(placement, firstLine[0]), b: toSheet(placement, firstLine[1]), pen: 'visible',
            }])}</g>`);
          }
          if (hover && hover.view === view && hover.edge) {
            const secondPick = pickVirtualSharpEdge(prView, hover.edge, view);
            if (secondPick.ok) {
              const preview = resolveVirtualSharp(prView, draftVs.first, secondPick.ref, view);
              if (preview.ok) {
                const V = toSheet(placement, preview.geometry.point);
                const lines = [preview.geometry.firstNearEnd, preview.geometry.secondNearEnd].flatMap(nearEnd => {
                  const E = toSheet(placement, nearEnd);
                  const dx = V[0] - E[0], dy = V[1] - E[1], len = Math.hypot(dx, dy);
                  if (len <= 1e-9) return [];
                  const ux = dx / len, uy = dy / len;
                  return [{ kind: 'line' as const, a: E, b: [V[0] + ux * VIRTUAL_SHARP_OVERSHOOT_MM, V[1] + uy * VIRTUAL_SHARP_OVERSHOOT_MM] as XY, pen: 'thin' as const }];
                });
                parts.push(`<g class="dw-preview" data-virtual-sharp-preview pointer-events="none">${marksSvg(lines)}<circle class="dw-pick" cx="${V[0]}" cy="${V[1]}" r="0.9"/></g>`);
              }
            }
          }
        } else if (inspectedVs?.ok) {
          for (const [a, b] of [inspectedVs.geometry.firstEnds, inspectedVs.geometry.secondEnds]) {
            parts.push(`<g class="dw-hover" data-virtual-sharp-source pointer-events="none">${marksSvg([{
              kind: 'line', a: toSheet(placement, a), b: toSheet(placement, b), pen: 'visible',
            }])}</g>`);
          }
        }
      }
    }
    const placing = pending && hover && pending.kind !== 'note' && pending.kind !== 'arc-centerline' && pending.kind !== 'center-mark-group' && pending.kind !== 'bisector-centerline' && pending.kind !== 'virtual-sharp' && pending.kind !== 'ordinate-origin' && pending.kind !== 'ordinate-members' && pending.kind !== 'baseline-origin' && pending.kind !== 'baseline-members' && pending.kind !== 'hole-table' && pending.kind !== 'edge-condition' && ((pending.kind !== 'linear' && pending.kind !== 'angle' && pending.kind !== 'chamfer' && pending.kind !== 'radial-thickness' && pending.kind !== 'cylinder-diameter' && pending.kind !== 'circle-separation') || (pending.kind === 'chamfer' ? !!pending.adjacent : pending.kind === 'radial-thickness' || pending.kind === 'circle-separation' ? !!pending.second : pending.kind === 'cylinder-diameter' ? !!pending.cylinder : !!pending.b));
    if (pending?.kind === 'angle' && pending.mode && pending.owner !== projectionActionOwner) return '';
    if (pending?.kind === 'angle') for (const ref of [pending.a, ...(pending.b ? [pending.b] : [])]) {
      const l = resolveLine(R(pending.view), ref);
      if (l) parts.push(`<g class="dw-hover">${marksSvg([{ kind: 'line', a: toSheet(P(pending.view), l[0]), b: toSheet(P(pending.view), l[1]), pen: 'visible' }])}</g>`);
    }
    if (pending?.kind === 'chamfer') for (const ref of [...(pending.chamfer ? [pending.chamfer] : []), ...(pending.adjacent ? [pending.adjacent] : [])]) {
      const l = resolveLine(R(pending.view), ref);
      if (l) parts.push(`<g class="dw-hover">${marksSvg([{ kind: 'line', a: toSheet(P(pending.view), l[0]), b: toSheet(P(pending.view), l[1]), pen: 'visible' }])}</g>`);
    }
    if (pending?.kind === 'linear') for (const ref of [pending.a, ...(pending.b ? [pending.b] : [])]) {
      const q = toSheet(P(pending.view), pointIn(R(pending.view), ref, bodyMassSources)); parts.push(`<circle class="dw-pick" cx="${q[0]}" cy="${q[1]}" r="0.9"/>`);
    }
    if (pending?.kind === 'ordinate-origin' || pending?.kind === 'baseline-origin') {
      const q = toSheet(P(pending.view), pointIn(R(pending.view), pending.origin, bodyMassSources));
      parts.push(`<circle class="dw-pick" cx="${q[0]}" cy="${q[1]}" r="1.1"/>`);
    }
    if (pending?.kind === 'hole-table') {
      const oq = toSheet(P(pending.view), pointIn(R(pending.view), pending.origin, bodyMassSources));
      parts.push(`<circle class="dw-pick" cx="${oq[0]}" cy="${oq[1]}" r="1.2"/>`);
      for (const m of pending.members) {
        const mq = toSheet(P(pending.view), inView(R(pending.view), m.rim.near));
        parts.push(`<circle class="dw-pick" cx="${mq[0]}" cy="${mq[1]}" r="1.0"/>`);
      }
    }
    if (pending?.kind === 'edge-condition' && hover) {
      const placement = layout.views[pending.view];
      const upperMm = ecDraft.sign === 'unspecified' || !ecDraft.upper.trim() ? undefined : Number(ecDraft.upper.trim());
      const lowerMm = ecDraft.sign === 'unspecified' || !ecDraft.lower.trim() ? undefined : Number(ecDraft.lower.trim());
      if (checkEdgeConditionValues(ecDraft.sign, ecDraft.direction, upperMm, lowerMm).ok) {
        const previewItem: DrawingEdgeCondition = {
          id: 'preview',
          view: pending.view,
          edge: pending.edge,
          place: fromSheet(placement, hover.q),
          sign: ecDraft.sign,
          ...(upperMm !== undefined ? { upperMm } : {}),
          ...(lowerMm !== undefined ? { lowerMm } : {}),
          direction: ecDraft.direction,
          ...(ecDraft.allAround ? { allAround: true as const } : {}),
        };
        const resolved = resolveEdgeCondition(views[pending.view], previewItem, pending.view, presetFor(settings));
        if (resolved.ok) {
          parts.push(`<g class="dw-preview" data-edge-condition-preview pointer-events="none">${marksSvg(edgeConditionMarks(placement, resolved))}</g>`);
        }
      }
    }
    if (placing && hover) {
      const at = fromSheet(P(pending.view), hover.q);
      const d: DrawingDimension = pending.kind === 'linear'
        ? { id: 'preview', view: pending.view, kind: 'linear', a: pending.a, b: pending.b!, orient: orientFor(pointIn(R(pending.view), pending.a, bodyMassSources), pointIn(R(pending.view), pending.b!, bodyMassSources), at), place: at }
        : pending.kind === 'angle' ? { id: 'preview', view: pending.view, kind: 'angle', a: pending.a, b: pending.b!, place: at, ...(pending.mode ? { mode: pending.mode } : {}) }
        : pending.kind === 'arc-length' ? { id: 'preview', view: pending.view, kind: 'arc-length', arc: pending.arc, place: at }
        : pending.kind === 'chamfer' ? { id: 'preview', view: pending.view, kind: 'chamfer', chamfer: pending.chamfer!, adjacent: pending.adjacent!, place: at }
        : pending.kind === 'radial-thickness' ? { id: 'preview', view: pending.view, kind: 'radial-thickness', first: pending.first!, second: pending.second!, place: at }
        : pending.kind === 'cylinder-diameter' ? { id: 'preview', view: pending.view, kind: 'cylinder-diameter', cylinder: pending.cylinder!, place: at }
        : pending.kind === 'circle-separation' ? { id: 'preview', view: pending.view, kind: 'circle-separation', first: pending.first!, second: pending.second!, mode: circleGapMode, place: at }
        : { id: 'preview', view: pending.view, kind: pending.kind, edge: pending.edge, near: pending.near, place: at };
      const r = resolveDimension({ ...views, [pending.view]: R(pending.view) }, d, detailFor(settings, pending.view), showDetailHidden(settings, pending.view), undefined, bodyMassSources);
      if (r.ok) { const preset = presetFor(settings); parts.push(`<g class="dw-preview">${marksSvg(dimensionMarks(P(pending.view), withShownText(r, undefined, preset) as typeof r, preset))}</g>`); }
    } else if (hover && v && tool === 'datum-target' && isViewId(hover.view)) {
      for (const point of (bodies ? endpointSnap(views[hover.view], hover.at, 9 * mmPerPx() / v.scale, bodies).points : [])) {
        const q = toSheet(v, inView(views[hover.view], point.near));
        parts.push(`<circle class="dw-snap" cx="${q[0]}" cy="${q[1]}" r="1.4"/>`);
      }
    } else if (hover && v && tool !== 'select') {
      if (hover.snap && (tool === 'linear' || tool === 'ordinate' || tool === 'baseline' || (tool === 'hole-table' && pending?.kind !== 'hole-table'))) {
        const q = toSheet(v, hover.snap.at);
        if (hover.snap.ref.at === 'com') {
          parts.push(`<g data-com-snap="1"><circle class="dw-snap" cx="${q[0]}" cy="${q[1]}" r="2.2"/><line class="dw-snap" x1="${q[0] - 3.2}" y1="${q[1]}" x2="${q[0] + 3.2}" y2="${q[1]}"/><line class="dw-snap" x1="${q[0]}" y1="${q[1] - 3.2}" x2="${q[0]}" y2="${q[1] + 3.2}"/></g>`);
        } else {
          parts.push(`<circle class="dw-snap" cx="${q[0]}" cy="${q[1]}" r="1.4"/>`);
        }
      }
      else if (hover.edge && (tool !== 'linear' || !pending)) {
        const ok = tool === 'reflex-angle' ? hover.edge.kind === 'line'
          : tool === 'arc-length' ? !v.breaks?.length && pickArcLengthEdge(R(hover.view), hover.edge, hover.view, false).ok
          : tool === 'chamfer' ? !v.breaks?.length && pickChamferLineEdge(R(hover.view), hover.edge, hover.view).ok
          : tool === 'radial-thickness' ? !v.breaks?.length && pickRadialThicknessCircle(R(hover.view), hover.edge, hover.view).ok
          : tool === 'cylinder-diameter' ? !v.breaks?.length && pickCylinderSilhouette(R(hover.view), hover.edge, hover.view).ok
          : tool === 'circle-separation' ? !v.breaks?.length && pickCircleSeparationEdge(R(hover.view), hover.edge, hover.view).ok
          : tool === 'arc-centerline' ? !v.breaks?.length && pickArcCenterlineEdge(R(hover.view), hover.edge, hover.view).ok
          : tool === 'center-mark-group' ? !v.breaks?.length && (() => {
            if (pending?.kind === 'center-mark-group' && pending.view !== hover.view) return false;
            const picked = pickCenterMarkGroupCircle(R(hover.view), hover.edge, hover.view);
            if (!picked.ok) return false;
            return pending?.kind === 'center-mark-group'
              ? validateCenterMarkGroupCandidate(R(hover.view), pending.members, picked.ref, hover.view).ok
              : true;
          })()
          : tool === 'bisector-centerline' ? !v.breaks?.length && (() => {
            if (pending?.kind === 'bisector-centerline' && pending.view !== hover.view) return false;
            const picked = pickBisectorCenterlineEdge(R(hover.view), hover.edge, hover.view);
            if (!picked.ok) return false;
            return pending?.kind === 'bisector-centerline'
              ? resolveBisectorCenterline(R(hover.view), pending.first, picked.ref, hover.view).ok
              : true;
          })()
          : tool === 'virtual-sharp' ? !v.breaks?.length && (() => {
            if (pending?.kind === 'virtual-sharp' && pending.view !== hover.view) return false;
            const picked = pickVirtualSharpEdge(R(hover.view), hover.edge, hover.view);
            if (!picked.ok) return false;
            return pending?.kind === 'virtual-sharp'
              ? resolveVirtualSharp(R(hover.view), pending.first, picked.ref, hover.view).ok
              : true;
          })()
          : tool === 'hole-table' ? pending?.kind === 'hole-table' && pending.view === hover.view && !v.breaks?.length && qualifyHoleTableRim(doc, R(hover.view), hover.view, hover.edge).ok
          : tool === 'edge-condition' ? !pending && !v.breaks?.length && isViewId(hover.view) && !isPictorialView(hover.view) && pickEdgeConditionEdge(R(hover.view), hover.edge, hover.view).ok
          : tool === 'linear' || tool === 'angle' ? hover.edge.kind !== 'circle' && hover.edge.kind !== 'curve'
          : !!hover.edge.circle && roundIn(R(hover.view), hover.edge);
        const pieces = tool === 'reflex-angle' || tool === 'arc-length' || tool === 'chamfer' || tool === 'radial-thickness' || tool === 'cylinder-diameter' || tool === 'circle-separation' || tool === 'arc-centerline' || tool === 'center-mark-group' || tool === 'bisector-centerline' || tool === 'virtual-sharp' || hover.visibleRimOnly || (tool === 'diameter' && isDetailRef(hover.view) && !showDetailHidden(settings, hover.view))
          ? hover.edge.pieces.filter(piece => piece.visible) : hover.edge.pieces;
        if (ok) parts.push(`<g class="dw-hover">${marksSvg(pieces.map(p => curveMark(v, p.curve, 'visible')))}</g>`);
      }
    }
    return parts.join('');
  }, [layout, views, bodies, bodyMassSources, hover, pending, tool, circleGapMode, ecDraft, settings, inspectedTarget, targetChoices, projectionActionOwner, selected, sheet, busy, sourceCurrent, scope.kind, doc, mmPerPx]);
}
