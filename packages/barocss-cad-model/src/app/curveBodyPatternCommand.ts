// Curve-driven body pattern command (`curve-body-pattern`) for Studio Pattern toolbar and live preview.
import { withNode } from '../doc/graph';
import type {
  CurveBodyPatternNode,
  CurveBodyPatternOrientation,
  CurveBodyPatternPath,
  CurveBodyPatternResultMode,
  CurveBodyPatternSpacingMode,
} from '../doc/types';
import {
  curveBodyPatternProblem,
  eligibleDirectCurvesForBodyPattern,
  parseRatiosText,
} from '../engine/curveBodyPattern';
import { coded, refusal } from '../engine/refusal';
import { oneBody, refOf } from './bodyRef';
import type { Command, Ctx, Field, Values } from './commands';

const MAX_COPIES = 64;

function seedBodyOf(ctx: Ctx) {
  if (ctx.selection.bodies.length === 1) return ctx.bodies[ctx.selection.bodies[0]] ?? null;
  return oneBody(ctx);
}

function encodeEdgeChoice(bodyIndex: number, edgeIndices: readonly number[]): string {
  return `edge:${bodyIndex}:${edgeIndices.join(',')}`;
}

function decodeEdgeChoice(value: string): { bodyIndex: number; edgeIndices: number[] } | null {
  const m = /^edge:(\d+):([\d,]+)$/.exec(value);
  if (!m) return null;
  const bodyIndex = Number(m[1]);
  const edgeIndices = m[2].split(',').map(Number).filter(n => Number.isInteger(n) && n >= 0);
  if (!Number.isInteger(bodyIndex) || !edgeIndices.length) return null;
  return { bodyIndex, edgeIndices };
}

function guideChoices(ctx: Ctx, values?: Values): { value: string; label: string }[] {
  const out: { value: string; label: string }[] = [];
  const seen = new Set<string>();
  const add = (value: string, label: string) => {
    if (seen.has(value)) return;
    seen.add(value);
    out.push({ value, label });
  };

  // 1. Currently picked edge from command onPick or viewport edge selection.
  if (typeof values?.guide === 'string' && values.guide.startsWith('edge:')) {
    const parsed = decodeEdgeChoice(values.guide);
    const body = parsed ? ctx.bodies[parsed.bodyIndex] : undefined;
    const edgeNames = parsed && body
      ? parsed.edgeIndices.map(ei => body.mesh.edges[ei]?.names[0]).filter((n): n is string => !!n)
      : [];
    if (edgeNames.length) add(values.guide, `Edge · ${edgeNames.join(', ')}`);
  }
  if (ctx.selection.edges.length > 0) {
    const byBody = new Map<number, number[]>();
    for (const e of ctx.selection.edges) {
      const list = byBody.get(e.body) ?? [];
      if (!list.includes(e.edge)) list.push(e.edge);
      byBody.set(e.body, list);
    }
    for (const [bodyIdx, edgeIndices] of byBody) {
      const body = ctx.bodies[bodyIdx];
      if (!body) continue;
      const names = edgeIndices.map(ei => body.mesh.edges[ei]?.names[0]).filter((n): n is string => !!n);
      if (names.length) add(encodeEdgeChoice(bodyIdx, edgeIndices), `Edge · ${names.join(', ')}`);
    }
  }

  // 2. Direct NURBS curves (prioritize selected direct curve if any).
  const directCurves = eligibleDirectCurvesForBodyPattern(ctx.doc);
  const selectedDirect = new Set(ctx.direct ?? []);
  for (const c of directCurves) {
    if (selectedDirect.has(c.id)) add(`direct:${c.id}`, `Curve · ${c.name}`);
  }
  for (const c of directCurves) {
    add(`direct:${c.id}`, `Curve · ${c.name}`);
  }

  // 3. Sketches (prioritize selected sketch if any).
  const selectedSketches = new Set(ctx.selection.sketches ?? []);
  ctx.doc.nodes.forEach((node, idx) => {
    if ((node.kind === 'sketch' && node.profile !== 'band') || node.kind === 'driven-sketch') {
      if (selectedSketches.has(idx)) add(`sketch:${idx}`, `Sketch ${idx + 1}`);
    }
  });
  ctx.doc.nodes.forEach((node, idx) => {
    if ((node.kind === 'sketch' && node.profile !== 'band') || node.kind === 'driven-sketch') {
      add(`sketch:${idx}`, `Sketch ${idx + 1}`);
    }
  });

  // 4. 3D Skeletons.
  ctx.doc.nodes.forEach((node, idx) => {
    if (node.kind === 'skeleton') {
      add(`skeleton:${idx}`, `Skeleton ${idx + 1}${node.name ? ` · ${node.name}` : ''}`);
    }
  });

  return out;
}

function hostFaceChoices(ctx: Ctx, guideValue: string): { value: string; label: string }[] {
  const out = [{ value: '', label: 'Auto (host face)' }];
  const parsed = decodeEdgeChoice(guideValue);
  if (!parsed) return out;
  const body = ctx.bodies[parsed.bodyIndex];
  const edge = body?.mesh.edges[parsed.edgeIndices[0]];
  if (!body || !edge) return out;
  const seen = new Set<string>();
  for (const fi of edge.faces) {
    const face = body.mesh.faces[fi];
    const faceName = face?.nativePlaneName ?? face?.name;
    if (faceName && !seen.has(faceName)) {
      seen.add(faceName);
      out.push({ value: faceName, label: faceName });
    }
  }
  return out;
}

function resolveGuidePath(ctx: Ctx, guideValue: string, faceValue: string): CurveBodyPatternPath {
  if (guideValue.startsWith('direct:')) {
    return { objectId: guideValue.slice('direct:'.length) };
  }
  if (guideValue.startsWith('sketch:')) {
    const idx = Number(guideValue.slice('sketch:'.length));
    if (!Number.isInteger(idx) || idx < 0) throw refusal('VALUE', 'Select a valid sketch curve.');
    return { sketch: idx };
  }
  if (guideValue.startsWith('skeleton:')) {
    const idx = Number(guideValue.slice('skeleton:'.length));
    if (!Number.isInteger(idx) || idx < 0) throw refusal('VALUE', 'Select a valid 3D skeleton.');
    return { skeleton: idx };
  }
  if (guideValue.startsWith('edge:')) {
    const parsed = decodeEdgeChoice(guideValue);
    if (!parsed) throw refusal('VALUE', 'Select a valid B-rep edge.');
    const body = ctx.bodies[parsed.bodyIndex];
    if (!body) throw refusal('BAD_REFERENCE', 'Selected edge body is no longer present.');
    const edges = parsed.edgeIndices
      .map(ei => body.mesh.edges[ei]?.names[0])
      .filter((n): n is string => !!n);
    if (!edges.length) throw refusal('VALUE', 'Selected edge has no persistent B-rep name.');
    return {
      body: refOf(body),
      edges,
      ...(faceValue ? { face: faceValue } : {}),
    };
  }
  throw refusal('VALUE', 'Select a guide curve, sketch, 3D skeleton, or B-rep edge.');
}

export const curveBodyPatternCommand: Command = {
  id: 'curve-body-pattern',
  label: 'Curve pattern',
  icon: 'cad-pattern-curve',
  hint: 'Copies of a body along a curve or edge with tangent follow (RMF)',
  group: 'pattern',
  keywords: 'path curve follow tangent rmf rail spline helix edge array repeat copy',
  available: ctx => seedBodyOf(ctx)
    ? { ok: true }
    : { ok: false, reason: 'Select one body to pattern along a curve.' },
  fields: (ctx, v) => {
    const guide = typeof v?.guide === 'string' ? v.guide : '';
    const isEdge = guide.startsWith('edge:');
    const orientation = v?.orientation ?? 'follow-tangent';
    const fields: Field[] = [
      {
        key: 'guide',
        label: 'Guide curve',
        kind: 'choice',
        options: guideChoices(ctx, v),
        empty: 'Create a curve, sketch, 3D skeleton, or click a B-rep edge.',
      },
      {
        key: 'spacingMode',
        label: 'Spacing mode',
        kind: 'choice',
        options: [
          { value: 'count', label: 'Count' },
          { value: 'spacing', label: 'Spacing (mm)' },
          { value: 'ratios', label: 'Ratios' },
        ],
      },
      { key: 'count', label: 'Count', kind: 'count', min: 1, max: MAX_COPIES, when: vals => (vals.spacingMode ?? 'count') === 'count' },
      { key: 'spacing', label: 'Spacing', kind: 'mm', min: 0.1, max: 10000, when: vals => vals.spacingMode === 'spacing' },
      { key: 'ratios', label: 'Ratios (0..1)', kind: 'text', maxLength: 256, when: vals => vals.spacingMode === 'ratios' },
      { key: 'startOffset', label: 'Start offset', kind: 'mm', min: 0, max: 10000 },
      { key: 'endOffset', label: 'End offset', kind: 'mm', min: 0, max: 10000 },
      {
        key: 'orientation',
        label: 'Orientation',
        kind: 'choice',
        options: [
          { value: 'follow-tangent', label: 'Follow tangent (RMF)' },
          { value: 'keep-orientation', label: 'Keep orientation' },
          { value: 'surface-normal', label: 'Surface normal' },
        ],
      },
      {
        key: 'face',
        label: 'Host face',
        kind: 'choice',
        options: hostFaceChoices(ctx, guide),
        when: vals => vals.orientation === 'surface-normal' && isEdge,
      },
      {
        key: 'bankDeg',
        label: 'Bank angle',
        kind: 'deg',
        min: -360,
        max: 360,
        step: 5,
        when: vals => (vals.orientation ?? orientation) !== 'keep-orientation',
      },
      {
        key: 'result',
        label: 'Result',
        kind: 'choice',
        options: [
          { value: 'one', label: 'One body' },
          { value: 'separate', label: 'Separate bodies' },
        ],
      },
    ];
    return fields;
  },
  defaults: ctx => {
    const choices = guideChoices(ctx);
    const defaultGuide = choices[0]?.value ?? '';
    return {
      guide: defaultGuide,
      spacingMode: 'count',
      count: 5,
      spacing: 15,
      ratios: '0, 0.25, 0.5, 0.75, 1',
      startOffset: 0,
      endOffset: 0,
      orientation: 'follow-tangent',
      face: '',
      bankDeg: 0,
      result: 'one',
    };
  },
  onPick: (ctx, values, hit): Values | { error: string } | null => {
    if (!hit.edge) return null;
    const body = ctx.bodies[hit.edge.body];
    const edge = body?.mesh.edges[hit.edge.edge];
    if (!body || !edge?.names.length) return { error: 'Pick a named B-rep edge to use as guide path.' };
    return { ...values, guide: encodeEdgeChoice(hit.edge.body, [hit.edge.edge]), face: '' };
  },
  build: (ctx, v) => {
    const seed = seedBodyOf(ctx);
    if (!seed) throw refusal('VALUE', 'Select one body to pattern along a curve.');
    const guide = String(v.guide ?? '');
    const face = String(v.face ?? '');
    const path = resolveGuidePath(ctx, guide, face);
    const spacingMode = String(v.spacingMode ?? 'count') as CurveBodyPatternSpacingMode;
    const orientation = String(v.orientation ?? 'follow-tangent') as CurveBodyPatternOrientation;
    const result = (v.result === 'separate' ? 'separate' : 'one') as CurveBodyPatternResultMode;
    const startOffset = Number(v.startOffset ?? 0);
    const endOffset = Number(v.endOffset ?? 0);
    const bankDeg = orientation === 'keep-orientation' ? 0 : Number(v.bankDeg ?? 0);

    const node: CurveBodyPatternNode = {
      kind: 'curve-body-pattern',
      parent: refOf(seed),
      path,
      spacingMode,
      ...(spacingMode === 'count' ? { count: Number(v.count) } : {}),
      ...(spacingMode === 'spacing' ? { spacing: Number(v.spacing) } : {}),
      ...(spacingMode === 'ratios' ? (() => {
        const parsed = parseRatiosText(String(v.ratios ?? ''));
        if (!parsed) throw refusal('VALUE', 'Enter comma-separated ratios between 0 and 1 (e.g. 0, 0.5, 1).');
        return { ratios: parsed };
      })() : {}),
      ...(startOffset !== 0 ? { startOffset } : {}),
      ...(endOffset !== 0 ? { endOffset } : {}),
      orientation,
      ...(bankDeg !== 0 ? { bankDeg } : {}),
      result,
    };

    const problem = curveBodyPatternProblem(node as unknown as Record<string, unknown>, ctx.doc.nodes, ctx.doc.parameters, ctx.doc);
    if (problem) throw coded(problem.startsWith('[BAD_REFERENCE]') ? 'BAD_REFERENCE' : 'VALUE', problem);
    return withNode(ctx.doc, node);
  },
};
