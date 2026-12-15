import type { Curve, ExplodeTextCurveMode } from '@barocss/cad';
import { dimNumber } from '../doc/dim';
import { dropStaleMade, parentsOf } from '../doc/graph';
import { featureId, nextSerial } from '../doc/ids';
import type { ModelNode, NodeExtras, SketchNode, StudioDoc, TextNode } from '../doc/types';
import { BUILTIN_FONT_IDS, isBuiltinFontSource } from '../doc/fontSource';
import { textDimension } from '../doc/validateHelpers';
import { buildVectorFontProfiles, buildVectorTextStrokes } from '../engine/font/vectorFont';
import { remapDocCanvasPlaneRefs } from '../engine/canvases';
import { refusal } from '../engine/refusal';
import {
  explodeSketchNodeTexts,
  explodeSketchTextShape,
  type ExplodeSketchTextOptions,
} from '../sketch/explodeText';
import { loopOf, profileOf } from '../sketch/loops';
import { sketchShapes } from '../sketch/reopen';
import type { SketchShape } from '../sketch/types';
import { refOf } from './bodyRef';
import type { Command, Ctx, Field, Values } from './commands';

export interface ExplodeTextDocResult {
  readonly doc: StudioDoc;
  readonly sketchIndex: number;
  readonly extrudeIndex?: number;
  readonly explodedShapesCount: number;
  readonly cubicCurves: Curve[];
}

function isExplodableTextNode(node: ModelNode | undefined): node is (SketchNode | TextNode) & NodeExtras {
  if (!node) return false;
  if (node.kind === 'text') return true;
  if (node.kind === 'sketch' && (node.profile === 'text' || (node.texts?.length ?? 0) > 0)) return true;
  return false;
}

function shiftIndicesAtOrAbove(value: unknown, fromIndex: number, keepOwnSketchAt?: number, insideRootIndex?: number): unknown {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(item => shiftIndicesAtOrAbove(item, fromIndex, keepOwnSketchAt, insideRootIndex));
  const obj = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === 'node' && typeof v === 'number' && Number.isInteger(v) && v >= fromIndex) {
      out[k] = v + 1;
    } else if ((k === 'sketch' || k === 'planeRef' || k === 'axisRef' || k === 'tool' || k === 'target' || k === 'source' || k === 'sourceSketch' || k === 'skeleton')
      && typeof v === 'number' && Number.isInteger(v) && v >= fromIndex
      && !(insideRootIndex !== undefined && keepOwnSketchAt !== undefined && insideRootIndex === keepOwnSketchAt && k === 'sketch')) {
      out[k] = v + 1;
    } else if (k === 'sketches' && Array.isArray(v)) {
      out[k] = v.map(entry => typeof entry === 'number' && Number.isInteger(entry) && entry >= fromIndex ? entry + 1 : entry);
    } else {
      out[k] = shiftIndicesAtOrAbove(v, fromIndex, keepOwnSketchAt, insideRootIndex);
    }
  }
  return out;
}

/**
 * Explode a document `SketchNode` (with `profile: 'text'` or `texts`) or standalone `TextNode` (`kind: 'text'`)
 * into ordinary editable closed-loop sketch curves in a single `StudioDoc` mutation (one undo step).
 */
export function explodeTextNodeInDoc(
  doc: StudioDoc,
  targetIndex: number,
  options: ExplodeSketchTextOptions = {},
): ExplodeTextDocResult {
  const node = doc.nodes[targetIndex];
  if (!node || !isExplodableTextNode(node)) {
    throw refusal('BAD_REFERENCE', 'Select a text feature or a sketch containing unexploded text.');
  }

  if (node.kind === 'sketch') {
    const existing: SketchShape[] = [];
    if (node.profile !== 'text') {
      const reopened = sketchShapes(node, doc.parameters);
      if (reopened.shape) existing.push(reopened.shape);
      existing.push(...reopened.done);
    }
    const { node: replacement, cubicCurves, explodedCount } = explodeSketchNodeTexts(node, doc.parameters, {
      ...options,
      existingShapes: existing,
    });
    const rawNodes = doc.nodes.map((n, i) => (i === targetIndex ? replacement : n));
    const nextNodes = dropStaleMade(doc.nodes, rawNodes);
    return {
      doc: { ...doc, nodes: nextNodes },
      sketchIndex: targetIndex,
      explodedShapesCount: explodedCount,
      cubicCurves,
    };
  }

  // Standalone TextNode -> explode into editable SketchNode (+ Extrude wrapper ONLY when downstream solid features depend on it)
  const size = textDimension(node.size, doc.parameters);
  const tracking = node.tracking === undefined ? 0 : textDimension(node.tracking, doc.parameters);
  if (size === null || size <= 0 || tracking === null) {
    throw refusal('VALUE', 'Text solid dimensions do not resolve cleanly.');
  }
  let explodedShapes: SketchShape[];
  let explodedCubicCurves: Curve[];
  if (node.font === undefined || isBuiltinFontSource(node.font)) {
    const fontId = node.font === undefined ? BUILTIN_FONT_IDS[0] : node.font.builtin;
    if (node.style === 'single-line' || node.style === 'skeleton') {
      const strokeRun = buildVectorTextStrokes(node.text, { fontId, style: node.style, size, tracking });
      const dedupeStrokePoints = (
        rawPoints: readonly (readonly [number, number])[],
        closed: boolean,
      ): [number, number][] => {
        const pts: [number, number][] = [];
        for (const p of rawPoints) {
          const prev = pts[pts.length - 1];
          if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > 1e-9) {
            pts.push([p[0], p[1]]);
          }
        }
        if (closed) {
          while (pts.length > 1 && Math.hypot(pts[pts.length - 1][0] - pts[0][0], pts[pts.length - 1][1] - pts[0][1]) <= 1e-9) {
            pts.pop();
          }
        }
        return pts;
      };
      explodedShapes = strokeRun.strokes.map(stroke => ({
        kind: 'polygon',
        points: dedupeStrokePoints(stroke.points, stroke.closed),
        closed: stroke.closed,
      }));
      if (!strokeRun.strokes.length) throw refusal('BAD_VALUE', 'Text has no strokes to explode.');
      const firstStroke = strokeRun.strokes[0];
      const firstPts = dedupeStrokePoints(firstStroke.points, firstStroke.closed);
      const firstSegments: Array<{ kind: 'line'; start: [number, number]; end: [number, number] }> = [];
      for (let k = 0; k + 1 < firstPts.length; k++) {
        const a = firstPts[k];
        const b = firstPts[k + 1];
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 1e-9) {
          firstSegments.push({ kind: 'line', start: [a[0], a[1]], end: [b[0], b[1]] });
        }
      }
      if (firstStroke.closed && firstPts.length >= 2) {
        const last = firstPts[firstPts.length - 1];
        const first = firstPts[0];
        if (Math.hypot(first[0] - last[0], first[1] - last[1]) > 1e-9) {
          firstSegments.push({ kind: 'line', start: [last[0], last[1]], end: [first[0], first[1]] });
        }
      }
      if (!firstSegments.length) throw refusal('BAD_VALUE', 'Text stroke produced no non-degenerate segments.');
      const lastOpenPt = firstPts[firstPts.length - 1];
      const extraShapes = explodedShapes.slice(1).map(s => ({ ...s, construction: true as const }));
      const explodedSketchNode: SketchNode & NodeExtras = {
        kind: 'sketch',
        id: node.id ?? `n${nextSerial(doc)}`,
        profile: 'loop',
        segments: firstSegments,
        ...(!firstStroke.closed ? { end: [lastOpenPt[0], lastOpenPt[1]] as [number, number], closed: false } : {}),
        ...(extraShapes.length ? { construction: extraShapes } : {}),
        ...(node.plane ? { plane: { origin: [...node.plane.origin], normal: [...node.plane.normal], xAxis: [...node.plane.xAxis] } } : {}),
        ...(node.suppressed ? { suppressed: true } : {}),
        ...(node.bought !== undefined ? { bought: node.bought } : {}),
        ...(node.held !== undefined ? { held: node.held } : {}),
      } as SketchNode & NodeExtras;
      const nextNodes = dropStaleMade(doc.nodes, doc.nodes.map((n, i) => (i === targetIndex ? explodedSketchNode : n)));
      return {
        doc: { ...doc, nodes: nextNodes },
        sketchIndex: targetIndex,
        explodedShapesCount: explodedShapes.length,
        cubicCurves: [],
      };
    } else {
      const strokeWidth = node.strokeWidth === undefined ? undefined : (textDimension(node.strokeWidth, doc.parameters) ?? undefined);
      const profileRun = buildVectorFontProfiles(node.text, {
        fontId,
        size,
        tracking,
        strokeWidth,
        tolerance: options.tolerance ?? node.tolerance,
      });
      explodedShapes = [];
      for (const glyph of profileRun.glyphs) {
        for (const comp of glyph.components) {
          explodedShapes.push({
            kind: 'polygon',
            points: comp.outer.map(l => [l.start[0], l.start[1]] as [number, number]),
            closed: true,
          });
          for (const hole of comp.holes) {
            explodedShapes.push({
              kind: 'polygon',
              points: hole.map(l => [l.start[0], l.start[1]] as [number, number]),
              closed: true,
            });
          }
        }
      }
      explodedCubicCurves = [];
    }
  } else {
    const textShape: Extract<SketchShape, { kind: 'text' }> = {
      kind: 'text',
      text: node.text,
      font: node.font,
      size,
      at: [0, 0],
      ...(tracking !== 0 ? { tracking } : {}),
      tolerance: options.tolerance ?? node.tolerance,
    };
    const exploded = explodeSketchTextShape(textShape, {
      ...options,
      idPrefix: options.idPrefix ?? `text_${targetIndex}`,
    });
    explodedShapes = exploded.shapes;
    explodedCubicCurves = exploded.cubicCurves;
  }
  const built = profileOf(explodedShapes);
  if ('error' in built) throw refusal('BAD_VALUE', built.error);

  const sketchId = `n${nextSerial(doc)}`;
  const sketchNode: SketchNode & NodeExtras = {
    id: sketchId,
    ...built.node,
    profile: 'loop',
    segments: loopOf(built.node),
    ...(built.node.regions ? { regions: built.node.regions } : {}),
    ...(built.node.holes ? { holes: built.node.holes } : {}),
    ...(node.plane ? { plane: { origin: [...node.plane.origin], normal: [...node.plane.normal], xAxis: [...node.plane.xAxis] } } : {}),
    ...(node.suppressed ? { suppressed: true } : {}),
  } as SketchNode & NodeExtras;

  const hasDownstreamRefs = doc.nodes.some((later, i) => i > targetIndex && parentsOf(later).includes(targetIndex));
  if (!hasDownstreamRefs) {
    const preserved: SketchNode = {
      ...sketchNode,
      ...(node.id !== undefined ? { id: node.id } : {}),
      ...(node.bought !== undefined ? { bought: node.bought } : {}),
      ...(node.held !== undefined ? { held: node.held } : {}),
    };
    const nextNodes = dropStaleMade(doc.nodes, doc.nodes.map((n, i) => (i === targetIndex ? preserved : n)));
    return {
      doc: { ...doc, nodes: nextNodes },
      sketchIndex: targetIndex,
      explodedShapesCount: explodedShapes.length,
      cubicCurves: explodedCubicCurves,
    };
  }

  // Replace standalone solid TextNode with SketchNode + ExtrudeNode and shift downstream node references by +1
  const height = node.height === undefined ? 1 : dimNumber(node.height, doc.parameters);
  const extrudeNode: ModelNode = {
    kind: 'extrude',
    sketch: targetIndex,
    height: Number.isFinite(height) && height > 0 ? height : (node.height ?? 1),
    ...(node.id !== undefined ? { id: node.id } : {}),
    ...(node.suppressed ? { suppressed: true } : {}),
    ...(node.bought !== undefined ? { bought: node.bought } : {}),
    ...(node.held !== undefined ? { held: node.held } : {}),
  };
  const shiftedTail = doc.nodes.slice(targetIndex + 1).map(later =>
    shiftIndicesAtOrAbove(later, targetIndex) as ModelNode,
  );
  const nextNodes = dropStaleMade(doc.nodes, [
    ...doc.nodes.slice(0, targetIndex),
    sketchNode,
    extrudeNode,
    ...shiftedTail,
  ]);
  const remappedCanvases = remapDocCanvasPlaneRefs(doc, {
    beforeNodes: doc.nodes,
    afterNodes: nextNodes,
    mapIndex: old => (old >= targetIndex ? old + 1 : old),
  });
  if ('error' in remappedCanvases) throw refusal('BAD_REFERENCE', remappedCanvases.error);
  const nextDoc: StudioDoc = remappedCanvases.changed && remappedCanvases.canvases !== undefined
    ? { ...doc, nodes: nextNodes, canvases: remappedCanvases.canvases }
    : { ...doc, nodes: nextNodes };
  return {
    doc: nextDoc,
    sketchIndex: targetIndex,
    extrudeIndex: targetIndex + 1,
    explodedShapesCount: explodedShapes.length,
    cubicCurves: explodedCubicCurves,
  };
}

function eligibleTargetIndices(doc: StudioDoc): number[] {
  const out: number[] = [];
  for (let i = 0; i < doc.nodes.length; i++) {
    if (isExplodableTextNode(doc.nodes[i])) out.push(i);
  }
  return out;
}

function preferredTargetIndex(ctx: Ctx): number | null {
  for (const idx of ctx.selection.sketches ?? []) {
    if (isExplodableTextNode(ctx.doc.nodes[idx])) return idx;
  }
  for (const bodyIdx of ctx.selection.bodies ?? []) {
    const body = ctx.bodies[bodyIdx];
    if (!body) continue;
    const ref = refOf(body);
    if (isExplodableTextNode(ctx.doc.nodes[ref.node])) return ref.node;
    const node = ctx.doc.nodes[ref.node];
    if (node?.kind === 'extrude' && isExplodableTextNode(ctx.doc.nodes[node.sketch])) return node.sketch;
  }
  const eligible = eligibleTargetIndices(ctx.doc);
  return eligible.length ? eligible[eligible.length - 1] : null;
}

function targetLabel(node: ModelNode, index: number, nodes: readonly ModelNode[]): string {
  const id = featureId(nodes, index);
  if (node.kind === 'text') return `${id}: Text "${node.text.slice(0, 20)}"`;
  if (node.kind === 'sketch') {
    const first = node.texts?.[0]?.text ?? '';
    return `${id}: Sketch text${first ? ` "${first.slice(0, 20)}"` : ''}`;
  }
  return id;
}

export const explodeTextCommand: Command = {
  id: 'explode-text',
  label: 'Explode text',
  icon: 'cad-explode-text',
  group: 'modify',
  keywords: 'explode text curves outline glyph spline contours convert sketch',
  hint: 'Convert sketch text or a text feature into editable closed curves (lines, arcs, and cubic splines)',
  available: ctx => (preferredTargetIndex(ctx) !== null
    ? { ok: true }
    : { ok: false, reason: 'Select a text feature or a sketch containing text.' }),
  fields: (ctx): Field[] => {
    const indices = eligibleTargetIndices(ctx.doc);
    return [
      {
        key: 'target',
        label: 'Text feature',
        kind: 'choice',
        options: indices.map(i => ({ value: String(i), label: targetLabel(ctx.doc.nodes[i], i, ctx.doc.nodes) })),
        empty: 'No text feature or text sketch in the part.',
      },
      {
        key: 'curveMode',
        label: 'Output curves',
        kind: 'choice',
        options: [
          { value: 'arcs-and-lines', label: 'Arcs & lines (smooth G1)' },
          { value: 'lines', label: 'Lines only' },
        ],
      },
      { key: 'tolerance', label: 'Tolerance override (0 = keep)', kind: 'mm', min: 0, max: 100 },
    ];
  },
  defaults: (ctx): Values => ({
    target: String(preferredTargetIndex(ctx) ?? ''),
    curveMode: 'arcs-and-lines',
    tolerance: 0,
  }),
  build: (ctx, values): StudioDoc => {
    const rawTarget = values.target;
    const index = rawTarget !== undefined && String(rawTarget).trim() !== ''
      ? Number(rawTarget)
      : preferredTargetIndex(ctx);
    if (index === null || !Number.isInteger(index) || index < 0 || index >= ctx.doc.nodes.length) {
      throw refusal('BAD_REFERENCE', 'Select a valid text feature or sketch with text to explode.');
    }
    const modeRaw = values.curveMode === 'lines' ? 'lines' : 'arcs-and-lines';
    const curveMode: ExplodeTextCurveMode = modeRaw;
    const tol = Number(values.tolerance ?? 0);
    if (!Number.isFinite(tol) || tol < 0) throw refusal('VALUE', 'Tolerance must be non-negative.');
    return explodeTextNodeInDoc(ctx.doc, index, {
      curveMode,
      ...(tol > 0 ? { tolerance: tol } : {}),
    }).doc;
  },
};
