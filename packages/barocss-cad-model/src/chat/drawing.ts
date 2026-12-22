import { manufacturingDrawingProperties, checkManufacturingDrawing, withManufacturingDrawing } from '../drawing/options';
import { firstProblem, isRefusal } from '../engine/refusal';
// The agent's drawing tools (R14.5, O6): the same Auto layout, issue list and tolerance suggestions the Drawing
// workspace offers, on the document's drawing. Reading tools change nothing; the others change the drawing, which an
// agent can only propose (`propose` with them as ops; D41): the user accepts it in the studio.
import { checkDrawingScope, changeDrawingScope, drawingScopeOf, type DrawingScope } from '../drawing/scope';
import { elementNotes, withElementNotes } from '../drawing/elementCallouts';
import type { StudioDoc } from '../doc/types';
import { drawingCalloutsOf, drawingInputs, readDrawingInputs } from '../drawing/inputs';
export { drawingCalloutsOf, drawingInputs };
import { autoDimensions } from '../drawing/auto';
import { autoLayout, frontByInformation } from '../drawing/layout';
import { reorient } from '../drawing/reorient';
import { forSheet, mergeSheet, sheetCount, sheetName, sheetSize } from '../drawing/sheets';
import { autoLayoutSheets, setIssuesOn, sheetsIssues } from '../drawing/sheetSet';
import { applyFix, drawingIssues, fixRound, fixRoundsOutcome, fixRoundsStart, issueContext, type DrawingFix, type DrawingIssue, type DrawingIssueCode, type SheetInputs } from '../drawing/issues';
import { acceptAll, applySuggestion, toleranceSuggestions } from '../drawing/tolerance';
import { ALL_VIEW_IDS, precisionOk, readDrawing, VIEW_IDS, type DrawingSettings, type SheetViewId } from '../drawing/types';
import { INCH_FRACTION_DENOMINATORS, inchFractionOk } from '../drawing/standard';
import { SCALES, scaleLabel } from '../drawing/views';
import { DRAWING_DIMENSIONS, DRAWING_TOLERANCE_STACK, STACK_READ_TOOLS, isStackRead, readDrawingStack } from './drawingToleranceStack';
import { isObj as isRecord } from '../util/guards';

export const DRAWING_TOOL_NAMES = new Set(['drawing_issues', 'tolerance_suggestions', DRAWING_DIMENSIONS, DRAWING_TOLERANCE_STACK, 'auto_dimension', 'fix_drawing', 'accept_tolerances', 'set_drawing']);
/** Those that change the drawing (an agent proposes them). */
export const DRAWING_CHANGES = new Set(['auto_dimension', 'fix_drawing', 'accept_tolerances', 'set_drawing']);

export const DRAWING_TOOLS = [
  ...STACK_READ_TOOLS,
  {
    name: 'drawing_issues',
    description: 'The drawing’s issue list, as the Drawing workspace shows it: what is wrong on the sheet (errors: lost dimensions, overlapping text, text over lines, off the sheet, views that do not fit, datums or frames lost) and what is missing or repeated (warnings: holes without size or position, steps not located, overall sizes missing, a size given twice, re-matched references, a view needed). Each with its code, message and the fix it offers (if any). Also the sheet, scale and views shown. include_targets adds dimension_ids and view when supplied by the issue engine. These opaque IDs describe this tool document snapshot only: they are not persistent identities, do not track current UI selection, and are not guaranteed unique. Changes nothing.',
    input_schema: { type: 'object', properties: { include_targets: { type: 'boolean' } }, additionalProperties: false },
  },
  {
    name: 'tolerance_suggestions',
    description: 'Tolerance and GD&T suggestions for the drawing, each with its basis (the fastener data and the relation it comes from) or marked an estimate: a general tolerance note; in ± mode ± values on hole positions; in geometric mode datums A B C and a position frame per kind of hole. mode: look at the other mode without changing it. Changes nothing.',
    input_schema: { type: 'object', properties: { mode: { type: 'string', enum: ['plus-minus', 'geometric'] } }, additionalProperties: false },
  },
  {
    name: 'auto_dimension',
    description: 'Lays the drawing out and dimensions it from the part: the views it needs, room for their dimensions, the largest scale and sheet that read cleanly; overall sizes, steps, hole positions (a row at one pitch as N× pitch, a bolt circle by its pitch circle and centre) and one callout per kind of hole. Keeps dimensions the user placed. layout: false keeps the sheet, scale and views as they are and only dimensions. Changes the drawing: propose it (as an op of propose).',
    input_schema: { type: 'object', properties: { layout: { type: 'boolean' } }, additionalProperties: false },
  },
  {
    name: 'fix_drawing',
    description: 'Applies the issue list’s fixes, one at a time and the list looked at again after each (errors first): moves text clear, removes lost dimensions and repeats, an automatic scale, Auto-dimension for what is missing. codes: only issues with these codes (default every one with a fix). Changes the drawing: propose it.',
    input_schema: { type: 'object', properties: { codes: { type: 'array', items: { type: 'string' } } }, additionalProperties: false },
  },
  {
    name: 'accept_tolerances',
    description: 'Accepts tolerance suggestions (ids from tolerance_suggestions; default all, datums before the frames that name them), mode first set if given. Say which are estimates when you report it. Changes the drawing: propose it.',
    input_schema: { type: 'object', properties: { ids: { type: 'array', items: { type: 'string' } }, mode: { type: 'string', enum: ['plus-minus', 'geometric'] } }, additionalProperties: false },
  },
  {
    name: 'set_drawing',
    description: 'Sets drawing-only scope ({kind: part, part?: instance id}, local coordinates; or {kind: assembly}, existing BOM/balloons). Default is base part, legacy BOM/balloons remain assembly. Scope changes with manual model references are refused. Sets weldSymbols/balloons booleans (false removes the flag), sections [{id, view: front|top|right, at: model mm, half?: {line: vertical|horizontal, at, cut: after|before} (a half section), steps?: [{past, at}] with along? (an offset section: from past on, the plane at depth at)}], details [{id, view: front|top|right|section:<letter>, center: [x, y] and radius in that view’s model mm, scale?, at?: sheet [x, y]}] (a detail view enlarges what lies inside the circle), breaks [{axis: x|y|z, from, to: model mm}] (that band left out of the views, drawn shorter; dimensions keep true values) and source tables [{id, from: bom|cut-list|weld-list, title?, at?: [sheet x,y], corner?, whole?}]. Lists replace completely; [] clears, omitted keeps. Referenced section changes and invalid inputs are refused atomically. Scope does not change when enabling tables or balloons. Sets the drawing’s sheet (A4 | A3), scale (10, 5, 2, 1, 0.5, 0.2, 0.1, … or "auto"), projection (third | first), front (the side the front view looks from: y- default, x+, y+, x-; the annotations re-mapped to the views showing their axes, or refused when one would read differently), views shown (the front and top always; right, iso optional), tolerancing mode (plus-minus | geometric), title, standard (iso | asme | none clears), units (mm | inch: lengths print in it, the model stays mm; inch has no leading zero), dual (true shows the other unit in [brackets]), precision ({mm?, inch?}: decimals 0-6; {} resets) and inchFraction (2|4|8|16|32|64 for plain inch lengths; "none" resets). Changes the drawing: propose it.',
    input_schema: { type: 'object', properties: { ...manufacturingDrawingProperties, scope: { oneOf: [{ type: 'object', properties: { kind: { const: 'part' }, part: { type: 'string' }, body: { type: 'object', properties: { key: { type: 'string' }, feature: { type: 'string' }, kind: { enum: ['extrude', 'revolve'] } }, required: ['key', 'feature', 'kind'], additionalProperties: false } }, required: ['kind'], additionalProperties: false }, { type: 'object', properties: { kind: { const: 'assembly' } }, required: ['kind'], additionalProperties: false }] }, sheet: { type: 'string', enum: ['A4', 'A3'] }, scale: { anyOf: [{ type: 'number' }, { type: 'string', enum: ['auto'] }] }, projection: { type: 'string', enum: ['third', 'first'] }, standard: { type: 'string', enum: ['iso', 'asme', 'none'] }, front: { type: 'string', enum: ['y-', 'x+', 'y+', 'x-'] }, views: { type: 'array', items: { type: 'string', enum: ['front', 'top', 'right', 'iso'] } }, tolerancing: { type: 'string', enum: ['plus-minus', 'geometric'] }, title: { type: 'string' }, units: { type: 'string', enum: ['mm', 'inch'] }, dual: { type: 'boolean' }, precision: { type: 'object', properties: { mm: { type: 'integer' }, inch: { type: 'integer' } }, additionalProperties: false }, inchFraction: { anyOf: [{ type: 'integer', enum: [2, 4, 8, 16, 32, 64] }, { type: 'string', enum: ['none'] }] } }, additionalProperties: false },
  },
];

type Outcome = { doc: StudioDoc; content: Record<string, unknown>; changed: boolean; summary: string } | { error: string };

function sheetOf(i: SheetInputs) {
  const ctx = issueContext(i);
  return { ctx, sheet: { sheet: i.settings.sheet, scale: scaleLabel(ctx.layout.scale), fits: ctx.layout.fits, views: VIEW_IDS.filter(v => !ctx.layout.views[v].hidden), dimensions: ctx.sheet.dimensions.map(d => d.ok ? d.text : `lost: ${d.reason}`), tolerancing: i.settings.tolerancing ?? 'plus-minus' } };
}
export function drawingIssuesWithContext(i: SheetInputs, includeTargets = false) {
  // (11 ④: a drawing with sheets: each sheet's views, and every issue naming its sheet — what is missing judged on the whole drawing.)
  if (i.settings.sheets?.length) {
    const first = sheetOf({ ...i, settings: forSheet(i.settings, 0) });
    return {
      ctx: issueContext(i),
      content: {
        sheet: first.sheet,
        sheets: Array.from({ length: sheetCount(i.settings) }, (_, k) => ({ sheet: k + 1, name: sheetName(i.settings, k), size: sheetSize(i.settings, k), views: forSheet(i.settings, k).views })),
        issues: sheetsIssues(i).map(x => ({ sheet: x.sheet, code: x.issue.code, severity: x.issue.severity, message: x.issue.message, ...(x.issue.fix ? { fix: x.issue.fix.kind } : {}), ...(includeTargets && x.issue.dims ? { dimension_ids: [...x.issue.dims] } : {}), ...(includeTargets && x.issue.view !== undefined ? { view: x.issue.view } : {}) })),
      },
    };
  }
  const { ctx, sheet } = sheetOf(i);
  return {
    ctx,
    content: {
      sheet,
      issues: drawingIssues(ctx).map(x => ({ code: x.code, severity: x.severity, message: x.message, ...(x.fix ? { fix: x.fix.kind } : {}), ...(includeTargets && x.dims ? { dimension_ids: [...x.dims] } : {}), ...(includeTargets && x.view !== undefined ? { view: x.view } : {}) })),
    },
  };
}
const issueList = (i: SheetInputs, includeTargets = false) => drawingIssuesWithContext(i, includeTargets).content;

/** Runs a drawing tool on the document. */
export function runDrawingTool(doc: StudioDoc, name: string, args: Record<string, unknown>): Outcome {
  if (name === 'drawing_issues' && Object.hasOwn(args, 'include_targets') && typeof args.include_targets !== 'boolean') return { error: 'include_targets must be a boolean.' };
  if (name === 'set_drawing') { const why = setDrawingProblem(args, readDrawing(doc.drawing).frames); if (why) return { error: why }; }
  const original = readDrawing(doc.drawing);
  if (isStackRead(name)) {
    const outcome = readDrawingStack(doc, name, args, original, () => readDrawingInputs(doc, original, args.include_svg === true));
    return 'error' in outcome ? outcome : { ...outcome, doc, changed: false };
  }
  let settings = original;
  if (name === 'set_drawing' && args.scope !== undefined) {
    const why = firstProblem(checkDrawingScope(args.scope)); if (why) return { error: why };
    try { settings = changeDrawingScope(original, args.scope as DrawingScope); } catch (cause) { return { error: cause instanceof Error ? cause.message : String(cause) }; }
  }
  if (name === 'set_drawing') {
    let s: DrawingSettings = { ...settings };
    if (args.sheet === 'A4' || args.sheet === 'A3') s.sheet = args.sheet;
    if (args.scale === 'auto') delete s.scale;
    else if (args.scale !== undefined) { const v = Number(args.scale); if (!SCALES.includes(v)) return { error: `A scale is one of ${SCALES.join(', ')} or "auto".` }; s.scale = v; }
    if (args.projection === 'third' || args.projection === 'first') s.projection = args.projection;
    if (args.standard === 'none') delete s.standard; else if (args.standard === 'iso' || args.standard === 'asme') s.standard = args.standard;
    if (args.units === 'inch') s.units = 'inch'; else if (args.units === 'mm') delete s.units;
    if (typeof args.dual === 'boolean') { if (args.dual) s.dual = true; else delete s.dual; }
    if (isRecord(args.precision)) { const p = readDrawing({ precision: args.precision }).precision; if (p) s.precision = p; else delete s.precision; }
    if (args.inchFraction === 'none') delete s.inchFraction;
    else if (inchFractionOk(args.inchFraction)) s.inchFraction = args.inchFraction;
    if (typeof args.front === 'string' && args.front !== (s.orientation ?? 'y-')) {
      if (!['y-', 'x+', 'y+', 'x-'].includes(args.front)) return { error: 'front is one of y-, x+, y+, x- (the side the front view looks from).' };
      const prev = readDrawingInputs(doc, settings, false);
      if (typeof prev === 'string') return { error: prev };
      const other = readDrawingInputs(doc, args.front === 'y-' ? (() => { const x = { ...s }; delete x.orientation; return x; })() : { ...s, orientation: args.front as 'x+' }, false);
      if (typeof other === 'string') return { error: other };
      const t = reorient(prev.views, other.views, s, args.front as 'y-');
      if (!t.ok) return { error: `[${t.code}] ${t.message}${t.code === 'ORIENTATION_REMAP_FAILED' ? ` ${t.failed.map(f => `${f.dim}: ${f.was} → ${f.now}`).join('; ')}` : ''}` };
      s = t.settings;
    }
    if (Array.isArray(args.views)) {
      const v = ALL_VIEW_IDS.filter(x => (args.views as unknown[]).includes(x) || x === 'front' || x === 'top');
      const isDefaultFour = v.length === VIEW_IDS.length && VIEW_IDS.every(x => v.includes(x));
      if (isDefaultFour) delete s.views; else s.views = v as SheetViewId[];
    }
    if (args.tolerancing === 'geometric' || args.tolerancing === 'plus-minus') s = withMode(s, args.tolerancing);
    if (typeof args.title === 'string' && args.title.trim()) s.title = args.title.trim().slice(0, 80);
    // Freeze the pre-change scope before BOM/balloons can affect legacy scope inference.
    s = { ...s, scope: drawingScopeOf(settings) };
    try { s = withManufacturingDrawing(s, args); } catch (e) { if (isRefusal(e, 'DRAWING_OPTIONS', 'DRAWING_SECTION_REFERENCES', 'DRAWING_DETAIL_REFERENCES', 'DRAWING_DETAIL_LETTER', 'DRAWING_DETAIL_PARENT')) return { error: e.message }; throw e; }
    // Sections, weld symbols and source tables need their new projection/meta for this result too.
    const updated = drawingInputs(doc, s);
    if (typeof updated === 'string') return { error: updated };
    const finalSettings = readDrawing({ ...s, scope: drawingScopeOf(s) });
    return {
      doc: { ...doc, drawing: finalSettings },
      content: issueList({ ...updated, settings: finalSettings }),
      changed: JSON.stringify(finalSettings) !== JSON.stringify(original),
      summary: 'drawing settings changed',
    };
  }
  // Project the current geometry before an edit. Check the BOM only after the new settings are known.
  const i = readDrawingInputs(doc, settings, true);
  if (typeof i === 'string') return { error: i };
  // (`from`: the projection the settings are for — another front side's when one was turned to.)
  const set = (settings: DrawingSettings, summary: string, extra: Record<string, unknown> = {}, from: SheetInputs = i): Outcome => {
    settings = readDrawing({ ...settings, scope: drawingScopeOf(settings) });
    const next = { ...from, settings };
    return { doc: { ...doc, drawing: settings }, content: { ...extra, ...issueList(next) }, changed: JSON.stringify(settings) !== JSON.stringify(original), summary };
  };
  switch (name) {
    case 'drawing_issues': { const out = issueList(i, args.include_targets === true); return { doc, content: out, changed: false, summary: `${out.issues.length} drawing issue${out.issues.length === 1 ? '' : 's'}` }; }
    case 'tolerance_suggestions': {
      const mode = args.mode === 'geometric' || args.mode === 'plus-minus' ? args.mode : undefined;
      const settings = mode ? withMode(i.settings, mode) : i.settings, list = toleranceSuggestions(issueContext({ ...i, settings }));
      return { doc, content: { mode: settings.tolerancing ?? 'plus-minus', suggestions: list.map(x => ({ id: x.id, kind: x.kind, message: x.message, basis: x.basis, estimate: x.estimate })) }, changed: false, summary: `${list.length} suggestion${list.length === 1 ? '' : 's'}` };
    }
    case 'auto_dimension': try {
      if (drawingScopeOf(i.settings).kind === 'assembly') return { error: '[DRAWING_SCOPE_AUTO] automatic component dimensions belong to a part drawing; assembly annotations and BOM are retained' };
      // (11 ④: a drawing with sheets is laid out and dimensioned sheet by sheet, each as a drawing of its own.)
      if (i.settings.sheets?.length) {
        if (args.layout === false) {
          let settings = i.settings; const add = { overall: 0, levels: 0, holePositions: 0, pitches: 0, callouts: 0 }; let kept = 0; const skipped: unknown[] = [], crowded: unknown[] = [];
          for (let k = 0; k < sheetCount(i.settings); k++) {
            const ik = { ...i, settings: forSheet(settings, k) }, r = autoDimensions(ik.views, issueContext(ik).layout, ik.settings, ik.callout, ik.elements, ik.sections, ik.locationOwner);
            settings = mergeSheet(settings, k, withElementNotes({ ...ik.settings, dimensions: r.dimensions }, ik.elements ? elementNotes(ik.views, issueContext(ik).layout, ik.elements) : []));
            for (const key of Object.keys(add) as (keyof typeof add)[]) add[key] += r.report.added[key];
            kept += r.report.kept; skipped.push(...r.report.skipped); crowded.push(...r.report.crowded);
          }
          return set(settings, 'drawing dimensioned', { added: add, kept, skipped, crowded });
        }
        const r = autoLayoutSheets(i), add = { overall: 0, levels: 0, holePositions: 0, pitches: 0, callouts: 0 };
        for (const x of r.reports) for (const key of Object.keys(add) as (keyof typeof add)[]) add[key] += x.dimensions.added[key];
        return set(r.settings, `drawing laid out on ${r.reports.length} sheets and dimensioned`, { added: add, kept: r.reports.reduce((n, x) => n + x.dimensions.kept, 0), skipped: r.reports.flatMap(x => x.dimensions.skipped), dropped_views: r.reports.flatMap(x => x.dropped), readable: r.reports.every(x => x.readable), sheets: r.reports.map((x, k) => ({ sheet: k + 1, size: x.sheet, scale: scaleLabel(x.scale), views: x.views })) });
      }
      if (args.layout === false) {
        const ctx = issueContext(i), r = autoDimensions(i.views, ctx.layout, i.settings, i.callout, i.elements, i.sections, i.locationOwner);
        return set(withElementNotes({ ...i.settings, dimensions: r.dimensions }, i.elements ? elementNotes(i.views, ctx.layout, i.elements) : []), 'drawing dimensioned', { added: r.report.added, kept: r.report.kept, skipped: r.report.skipped, crowded: r.report.crowded });
      }
      // The front's side by information, when nothing placed by hand ties it (R14.3b): the part projected for it first.
      let base: SheetInputs = i;
      let front: string | undefined;
      const pick = frontByInformation(i.views, i.settings);
      if (pick) {
        const other = drawingInputs(doc, pick.orientation === 'y-' ? { ...i.settings } : { ...i.settings, orientation: pick.orientation });
        const turned = typeof other === 'string' ? null : reorient(i.views, other.views, i.settings, pick.orientation);
        if (typeof other !== 'string' && turned?.ok) { base = { ...other, settings: turned.settings }; front = `${pick.orientation}: ${pick.why}`; }
      }
      const r = autoLayout(base);
      return set(r.settings, `drawing laid out on ${r.report.sheet} at ${scaleLabel(r.report.scale)} and dimensioned`, { added: r.report.dimensions.added, kept: r.report.dimensions.kept, skipped: r.report.dimensions.skipped, dropped_views: r.report.dropped, readable: r.report.readable, ...(front ? { front } : {}) }, base);
    } catch (error) {
      if (isRefusal(error, 'VIEWS_DONT_FIT')) return { error: error.message };
      throw error;
    }
    case 'fix_drawing': {
      const assembly = drawingScopeOf(i.settings).kind === 'assembly';
      const codes = Array.isArray(args.codes) ? args.codes.map(String) : null;
      // (O170, F8: a fix can change what the sheet is built from — a section added is a new view to lay out — so the inputs
      // are built again from the fixed settings and the fixes run again, until a round applies none (FIX_ROUNDS at most).
      // In one round the overlap a new section brings was invisible: a second Fix found it.)
      // (A later round dimensions again only when the round before added a section — its new view — or Auto-dimension and
      // the moves after it undo each other round after round, on issues it cannot meet.)
      // (O174: the rounds run as before, and the best sheet they reach is kept — fewer errors, else fewer warnings — only
      // when it is better than the one Fix started from: a round may make what the next one clears (a section's view), so
      // no round is judged alone; and a Fix whose moves and Auto-dimension cannot meet what is left changes nothing, so a
      // second Fix applies nothing.)
      // (O175: the rounds are drawing/issues' fixRound, which the studio's Fix all runs too, a round per sheet cut.)
      const only = (fix: DrawingFix, issue: DrawingIssue) => (!assembly || fix.kind !== 'auto-dimension') && (!codes || codes.includes(issue.code as DrawingIssueCode));
      // (11 ④: with sheets each sheet is fixed as a drawing of its own, then what the whole drawing lacks — Auto-dimension — on the sheet of its view.)
      if (i.settings.sheets?.length) {
        let settings = i.settings; const applied: DrawingFix[] = [];
        const on = (from: DrawingSettings, k: number): SheetInputs | null => { const b = drawingInputs({ ...doc, drawing: from }, from); return typeof b === 'string' ? null : { ...b, settings: forSheet(from, k) }; };
        for (let k = 0; k < sheetCount(i.settings); k++) {
          let ik = on(settings, k); if (!ik) continue;
          let step = fixRound(fixRoundsStart(ik), ik, only);
          while (step.next) {
            settings = mergeSheet(settings, k, step.next);
            ik = on(settings, k); if (!ik) { step = fixRoundsOutcome(step.state); break; }
            step = fixRound(step.state, ik, only);
          }
          settings = mergeSheet(settings, k, step.settings); applied.push(...step.applied);
        }
        const whole = drawingInputs({ ...doc, drawing: settings }, settings);
        if (typeof whole !== 'string') for (let k = 0; k < sheetCount(settings); k++) {
          const ik = on(settings, k); if (!ik) continue;
          const ctx = issueContext(ik);
          for (const x of setIssuesOn(whole, k)) if (x.fix && x.fix.kind === 'auto-dimension' && only(x.fix, x)) { settings = mergeSheet(settings, k, applyFix(ctx, x.fix)); applied.push(x.fix); break; }
        }
        const final = drawingInputs({ ...doc, drawing: settings }, settings);
        return set(settings, `${applied.length} drawing fix${applied.length === 1 ? '' : 'es'}`, { applied: applied.map(f => f.kind) }, typeof final === 'string' ? i : final);
      }
      const built = new Map<DrawingSettings, SheetInputs>([[i.settings, i]]);
      let step = fixRound(fixRoundsStart(i), i, only);
      while (step.next) {
        const next = drawingInputs({ ...doc, drawing: step.next }, step.next);
        if (typeof next === 'string') { step = fixRoundsOutcome(step.state); break; }
        built.set(step.next, next);
        step = fixRound(step.state, next, only);
      }
      const { settings, applied } = step, inputs = built.get(settings) ?? i;
      return set(settings, `${applied.length} drawing fix${applied.length === 1 ? '' : 'es'}`, { applied: applied.map(f => f.kind) }, inputs);
    }
    case 'accept_tolerances': {
      const mode = args.mode === 'geometric' || args.mode === 'plus-minus' ? args.mode : undefined;
      const start = mode ? withMode(i.settings, mode) : i.settings, ids = Array.isArray(args.ids) ? args.ids.map(String) : null;
      if (!ids) { const r = acceptAll({ ...i, settings: start }); return set(r.settings, `${r.accepted.length} tolerance suggestion${r.accepted.length === 1 ? '' : 's'} accepted`, { accepted: r.accepted.map(x => ({ id: x.id, message: x.message, estimate: x.estimate })) }); }
      const offered = toleranceSuggestions(issueContext({ ...i, settings: start })), unknown = ids.filter(id => !offered.some(x => x.id === id));
      if (unknown.length) return { error: `No suggestion ${unknown.join(', ')} (offered: ${offered.map(x => x.id).join(', ') || 'none'}).` };
      let settings = start;
      // (Datums first: a frame names them.)
      for (const x of [...offered.filter(o => ids.includes(o.id))].sort((a, b) => Number(b.kind === 'datum') - Number(a.kind === 'datum'))) settings = applySuggestion(settings, x);
      return set(settings, `${ids.length} tolerance suggestion${ids.length === 1 ? '' : 's'} accepted`, { accepted: offered.filter(o => ids.includes(o.id)).map(x => ({ id: x.id, message: x.message, estimate: x.estimate })) });
    }
  }
  return { error: `No drawing tool ${name}.` };
}

const withMode = (s: DrawingSettings, mode: 'plus-minus' | 'geometric'): DrawingSettings => { const next = { ...s }; delete next.tolerancing; return mode === 'geometric' ? { ...next, tolerancing: 'geometric' } : next; };

const DRAWING_ALLOWED_SETTING_KEYS: readonly string[] = [
  'scope', 'sheet', 'scale', 'projection', 'standard', 'front', 'views', 'tolerancing',
  'title', 'units', 'dual', 'precision', 'inchFraction',
  ...Object.keys(manufacturingDrawingProperties),
  'response_format', 'because',
];
const DRAWING_SETTING_CHOICES: Readonly<Record<string, readonly unknown[]>> = {
  sheet: ['A4', 'A3'],
  projection: ['third', 'first'],
  standard: ['iso', 'asme', 'none'],
  units: ['mm', 'inch'],
  front: ['y-', 'x+', 'y+', 'x-'],
  tolerancing: ['plus-minus', 'geometric'],
  response_format: ['auto', 'concise', 'detailed'],
};
const DRAWING_STRING_KEYS = ['title', 'because'] as const;

/** The handler also validates input: dispatch and saved proposal replay do not enforce JSON schema. */
function setDrawingProblem(args: Record<string, unknown>, frames: DrawingSettings['frames']): string | null {
  const unknown = Object.keys(args).find(k => !DRAWING_ALLOWED_SETTING_KEYS.includes(k));
  if (unknown) return `[DRAWING_OPTIONS] Unknown drawing setting ${unknown}.`;
  for (const [key, values] of Object.entries(DRAWING_SETTING_CHOICES)) if (key in args && !values.includes(args[key])) return `[DRAWING_OPTIONS] ${key} must be one of ${values.join(', ')}.`;
  if ('scope' in args) { const why = firstProblem(checkDrawingScope(args.scope)); if (why) return why; }
  if ('scale' in args && args.scale !== 'auto' && (typeof args.scale !== 'number' || !SCALES.includes(args.scale))) return '[DRAWING_OPTIONS] scale must be a standard numeric scale or "auto".';
  if ('dual' in args && typeof args.dual !== 'boolean') return '[DRAWING_OPTIONS] dual must be true or false.';
  const precision = args.precision;
  if ('precision' in args && !(isRecord(precision) && Object.entries(precision).every(([k, v]) => (k === 'mm' || k === 'inch') && precisionOk(v)))) return '[DRAWING_OPTIONS] precision is decimals from 0 to 6 for mm and inch, such as {inch: 4}.';
  if ('inchFraction' in args && args.inchFraction !== 'none' && !inchFractionOk(args.inchFraction)) return `[DRAWING_OPTIONS] inchFraction must be one of ${INCH_FRACTION_DENOMINATORS.join(', ')} or "none".`;
  for (const key of DRAWING_STRING_KEYS) if (key in args && typeof args[key] !== 'string') return `[DRAWING_OPTIONS] ${key} must be a string.`;
  if ('views' in args && (!Array.isArray(args.views) || !args.views.every(v => (ALL_VIEW_IDS as readonly unknown[]).includes(v)) || new Set(args.views).size !== args.views.length)) return '[DRAWING_OPTIONS] views must be unique front/top/right/iso/dimetric/trimetric names.';
  return firstProblem(checkManufacturingDrawing(args, frames));
}
