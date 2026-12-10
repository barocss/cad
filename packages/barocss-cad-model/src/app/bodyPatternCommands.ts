import { duplicateBody } from '../chat/features';
import { circularPatternCountRange, circularPatternStep } from '../engine/circularPatternSpan';
import { withNode } from '../doc/graph';
import type { Axis } from '../doc/types';
import { bossPatternSupport, joinedBossPattern } from '../engine/joinedBossPattern';
import { linearSpanPatternInput } from '../engine/linearSpanPattern';
import { refusal } from '../engine/refusal';
import { centreOf, oneBody, refOf } from './bodyRef';
import type { Command, Ctx, Field, HandleSpec, Values } from './commands';
import { curveBodyPatternCommand } from './curveBodyPatternCommand';
import { linearSpanHandles } from './linearSpanHandles';

const OK = { ok: true as const };
const NO_BODY = { ok: false as const, reason: 'Select one body to pattern.' };
const available: Command['available'] = ctx => oneBody(ctx) ? OK : NO_BODY;
const CIRCULAR_PATTERN_AXIS_OPTIONS = [{ value: 'z', label: 'Z' }, { value: 'x', label: 'X' }, { value: 'y', label: 'Y' }] as const;
const CIRCULAR_PATTERN_DEFAULTS = { axis: 'z', count: 4, span: 360, px: 0, py: 0, result: 'one' } as const;

/** A pattern's copies: joined into one body (the kernel's pattern), or each a body of its own. */
const RESULT = { key: 'result', label: 'Result', kind: 'choice', options: [{ value: 'one', label: 'One body' }, { value: 'separate', label: 'Separate bodies' }] } satisfies Field;
const LINEAR_PATTERN_COUNT = { min: 2, max: 24 };
const LINEAR_GRID2_COUNT = { min: 1, max: 20 };
const hasLinearSpan = (values: Values) => values.result !== 'separate' && values.result !== 'join-plate';
const usesLinearSpan = (values: Values) => hasLinearSpan(values) && values.distanceMode === 'span';
const LINEAR_AXES = [{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }, { value: 'z', label: 'Z' }];
const LINEAR_AXES_XY = LINEAR_AXES.slice(0, 2);
const LINEAR_DISTANCE_MODE_OPTIONS = [{ value: 'spacing', label: 'Spacing' }, { value: 'span', label: 'Total span' }];
const LINEAR_AXIS2_OPTIONS_BY_AXIS: Readonly<Record<string, { value: string; label: string }[]>> = {
  x: LINEAR_AXES.filter(o => o.value !== 'x'),
  y: LINEAR_AXES.filter(o => o.value !== 'y'),
  z: LINEAR_AXES.filter(o => o.value !== 'z'),
};
const defaultAxis2 = (axis: string): Axis => (axis === 'x' ? 'y' : 'x');
const supportsLinearGrid2 = (values: Values) => values.result !== 'join-plate' && !usesLinearSpan(values);
const hasLinearGrid2 = (values: Values) => supportsLinearGrid2(values) && Number(values.count2 ?? 1) > 1;
const JOIN_BOSS_PATTERN: Field = { ...RESULT, options: [...RESULT.options, { value: 'join-plate', label: 'Join to plate' }] };
function selectedBossPlate(ctx: Ctx) {
  const body = oneBody(ctx), plate = body && bossPatternSupport(ctx.doc, refOf(body));
  if (plate && ctx.bodies.some(body => { const ref = refOf(body); return ref.node === plate.node && ref.side === plate.side; })) return plate;
}

export const bodyPatternCommands: Command[] = [
  {
    id: 'linear-pattern', label: 'Linear pattern', icon: 'cad-pattern-linear', hint: 'Copies of a body in a row or 2D grid', shortcut: 'P', group: 'pattern', keywords: 'array repeat copy grid rectangular',
    available,
    fields: (ctx, v) => [{ key: 'axis', label: 'Direction', kind: 'choice', options: v?.result === 'join-plate' ? LINEAR_AXES_XY : LINEAR_AXES },
      { key: 'distanceMode', label: 'Distance mode', kind: 'choice', options: LINEAR_DISTANCE_MODE_OPTIONS, when: hasLinearSpan },
      { key: 'spacing', label: 'Spacing', kind: 'mm', min: v && !hasLinearSpan(v) ? undefined : 1, when: values => !usesLinearSpan(values) },
      { key: 'span', label: 'Total span', kind: 'mm', when: usesLinearSpan },
      { key: 'count', label: 'Count', kind: 'count', ...LINEAR_PATTERN_COUNT },
      { key: 'count2', label: 'Count 2 (1: single row)', kind: 'count', ...LINEAR_GRID2_COUNT, when: supportsLinearGrid2 },
      { key: 'axis2', label: 'Direction 2', kind: 'choice', options: LINEAR_AXIS2_OPTIONS_BY_AXIS[String(v?.axis ?? 'x')] ?? LINEAR_AXIS2_OPTIONS_BY_AXIS.x, when: hasLinearGrid2 },
      { key: 'spacing2', label: 'Spacing 2', kind: 'mm', min: v && !hasLinearSpan(v) ? undefined : 1, when: hasLinearGrid2 },
      selectedBossPlate(ctx) ? JOIN_BOSS_PATTERN : RESULT],
    defaults: ctx => {
      const b = oneBody(ctx);
      return {
        axis: 'x',
        distanceMode: 'spacing',
        spacing: b ? Math.round(b.mesh.bounds.max[0] - b.mesh.bounds.min[0] + 8) : 20,
        count: 3,
        count2: 1,
        axis2: 'y',
        spacing2: b ? Math.round(b.mesh.bounds.max[1] - b.mesh.bounds.min[1] + 8) : 20,
        result: 'one',
      };
    },
    derive: (_ctx, v, changed) => {
      if (changed.includes('axis') && !changed.includes('axis2') && String(v.axis2) === String(v.axis)) {
        v = { ...v, axis2: defaultAxis2(String(v.axis)) };
      }
      const intervals = Number(v.count) - 1;
      if (changed.includes('distanceMode') && usesLinearSpan(v) && !changed.includes('span')) {
        return { ...v, span: intervals > 0 ? Number(v.spacing) * intervals : '' };
      }
      if (changed.includes('result') && v.result === 'join-plate' && v.axis === 'z') {
        v = { ...v, axis: 'x', ...(String(v.axis2) === 'x' ? { axis2: 'y' } : {}) };
      }
      const leavingSpan = changed.includes('result') && !hasLinearSpan(v) && v.distanceMode === 'span';
      if (leavingSpan || (changed.includes('distanceMode') && v.distanceMode === 'spacing' && v.span !== undefined)) {
        return { ...v, distanceMode: 'spacing', spacing: changed.includes('spacing') ? v.spacing : intervals > 0 ? Number(v.span) / intervals : '' };
      }
      return v;
    },
    // Spacing: an arrow at the second copy; count: one past the last (each spacing dragged adds a copy).
    handles: (ctx, v) => {
      const b = oneBody(ctx); if (!b) return [];
      if (usesLinearSpan(v)) return linearSpanHandles(b.mesh.bounds, v.axis as Axis, Number(v.span), Number(v.count), LINEAR_PATTERN_COUNT.max);
      const k = 'xyz'.indexOf(String(v.axis)), s = Number(v.spacing), n = Number(v.count), { min, max } = b.mesh.bounds, c = centreOf(b);
      const dir: [number, number, number] = [0, 0, 0]; dir[k] = 1;
      const at = (d: number): [number, number, number] => { const p = [...c] as [number, number, number]; p[k] = d; return p; };
      if (!(max[k] > min[k] - 1)) return [];
      const signed = !hasLinearSpan(v);
      const spacing: HandleSpec = { key: 'spacing', at: at(c[k] + s), dir, ...(signed ? {} : { min: 1 }) };
      const out: HandleSpec[] = [spacing];
      if (!(signed && s === 0)) {
        const countDir: HandleSpec['dir'] = [...dir];
        const countEnd = signed && s < 0 ? min[k] : max[k];
        if (signed && s < 0) countDir[k] = -1;
        const interval = signed ? Math.abs(s) : Math.max(1, s);
        out.push({ key: 'count', at: at(countEnd + s * (n - 1)), dir: countDir,
          scale: 1 / interval, ...LINEAR_PATTERN_COUNT, unit: '' });
      }
      if (hasLinearGrid2(v)) {
        const axis2 = String(v.axis2 ?? defaultAxis2(String(v.axis)));
        const k2 = 'xyz'.indexOf(axis2);
        const s2 = Number(v.spacing2), n2 = Number(v.count2);
        if (k2 >= 0 && k2 !== k && max[k2] > min[k2] - 1) {
          const dir2: [number, number, number] = [0, 0, 0]; dir2[k2] = 1;
          const at2 = (d: number): [number, number, number] => { const p = [...c] as [number, number, number]; p[k2] = d; return p; };
          out.push({ key: 'spacing2', at: at2(c[k2] + s2), dir: dir2, ...(signed ? {} : { min: 1 }) });
          if (!(signed && s2 === 0)) {
            const count2Dir: HandleSpec['dir'] = [...dir2];
            const count2End = signed && s2 < 0 ? min[k2] : max[k2];
            if (signed && s2 < 0) count2Dir[k2] = -1;
            const interval2 = signed ? Math.abs(s2) : Math.max(1, s2);
            out.push({ key: 'count2', at: at2(count2End + s2 * (n2 - 1)), dir: count2Dir,
              scale: 1 / interval2, ...LINEAR_GRID2_COUNT, unit: '' });
          }
        }
      }
      return out;
    },
    build: (ctx, v) => {
      const body = refOf(oneBody(ctx)!), k = 'xyz'.indexOf(String(v.axis)), s = Number(v.spacing), n = Number(v.count);
      const n2 = Number(v.count2 ?? 1);
      if (v.distanceMode === 'span') {
        if (!hasLinearSpan(v)) throw refusal('VALUE', 'Total span requires One body.');
        if (n2 !== 1) throw refusal('VALUE', '2D linear pattern requires Spacing mode (not Total span).');
        const node = { kind: 'linear-span-pattern', parent: body, axis: v.axis as Axis, span: Number(v.span), count: n } as const;
        const input = linearSpanPatternInput(node, ctx.doc.nodes.length, LINEAR_PATTERN_COUNT.max);
        if ('code' in input) throw refusal(input.code, input.message);
        return withNode(ctx.doc, node);
      }
      const pattern = { kind: 'linear-pattern', parent: body, axis: v.axis as Axis, spacing: s, count: n } as const;
      if (v.result === 'join-plate') {
        if (n2 !== 1) throw refusal('VALUE', '2D linear pattern is not supported with Join to plate.');
        const plate = selectedBossPlate(ctx);
        if (!plate) throw refusal('VALUE', 'Joined boss pattern: Select a rectangular boss on its original plate.');
        return joinedBossPattern(ctx.doc, plate, pattern);
      }
      const grid2 = n2 !== 1;
      const axis2 = String(v.axis2 ?? defaultAxis2(String(v.axis))) as Axis;
      const k2 = 'xyz'.indexOf(axis2);
      const s2 = Number(v.spacing2);
      if (grid2) {
        if (!Number.isInteger(n2) || n2 < 2 || n2 > LINEAR_GRID2_COUNT.max) {
          throw refusal('VALUE', `Linear pattern Count 2 must be a whole number from 1 to ${LINEAR_GRID2_COUNT.max}.`);
        }
        if (k2 < 0 || axis2 === v.axis) {
          throw refusal('VALUE', 'Linear pattern Direction 2 must be a different axis from Direction 1.');
        }
      }
      if (v.result !== 'separate') {
        const firstDoc = withNode(ctx.doc, pattern);
        if (!grid2) return firstDoc;
        if (!Number.isFinite(s2) || s2 < 1) throw refusal('VALUE', 'Linear pattern Spacing 2 must be at least 1 mm.');
        return withNode(firstDoc, {
          kind: 'linear-pattern',
          parent: { node: firstDoc.nodes.length - 1, side: 'solid' },
          axis: axis2,
          spacing: s2,
          count: n2,
        });
      }
      const { min, max } = LINEAR_PATTERN_COUNT;
      if (!Number.isInteger(n) || n < min || n > max) {
        throw refusal('VALUE', `Separate linear patterns use a whole-number Count from ${min} to ${max}, including the original.`);
      }
      if (!Number.isFinite(s) || s === 0) throw refusal('VALUE', 'Spacing must be a finite nonzero distance.');
      if (grid2 && (!Number.isFinite(s2) || s2 === 0)) throw refusal('VALUE', 'Spacing 2 must be a finite nonzero distance.');
      let doc = ctx.doc;
      for (let r = 0; r < (grid2 ? n2 : 1); r++) {
        for (let c = 0; c < n; c++) {
          if (r === 0 && c === 0) continue;
          const o: [number, number, number] = [0, 0, 0];
          o[k] = s * c;
          if (grid2) o[k2] = s2 * r;
          doc = duplicateBody(doc, body, o).doc;
        }
      }
      return doc;
    },
  },
  {
    id: 'circular-pattern', label: 'Circular pattern', icon: 'cad-pattern-circular', hint: 'Copies of a body round an axis', group: 'pattern', keywords: 'polar array',
    available,
    fields: (_ctx, v) => [{ key: 'axis', label: 'Axis', kind: 'choice', options: CIRCULAR_PATTERN_AXIS_OPTIONS },
      { key: 'count', label: 'Count', kind: 'count', ...circularPatternCountRange(String(v?.axis ?? 'z')) },
      { key: 'span', label: 'Spread over', kind: 'deg', min: 1, max: 360, step: 5, when: v => v.axis === 'z' },
      { key: 'px', label: 'Axis at X', kind: 'mm', when: v => v.axis === 'z' }, { key: 'py', label: 'Axis at Y', kind: 'mm', when: v => v.axis === 'z' }, RESULT],
    defaults: () => CIRCULAR_PATTERN_DEFAULTS,
    // About Z: a puck moves the axis, an arc spreads the copies (a full turn shares it evenly; less, from
    // the first copy to the last). About X or Y the kernel steps by quarter turns.
    handles: (ctx, v) => {
      const b = oneBody(ctx); if (!b || v.axis !== 'z') return [];
      const c = centreOf(b), centre: [number, number, number] = [Number(v.px), Number(v.py), c[2]];
      const out: HandleSpec[] = [{ key: 'px', at: centre, dir: [1, 0, 0], pair: { key: 'py', dir: [0, 1, 0] } }];
      if (Math.hypot(c[0] - centre[0], c[1] - centre[1]) > 1) out.push({ key: 'span', at: c, dir: [0, 0, 1], min: 1, max: 360, step: 5, arc: { centre, axis: [0, 0, 1], from: c } });
      return out;
    },
    build: (ctx, v) => {
      const n = Number(v.count), z = v.axis === 'z', { min, max } = circularPatternCountRange(String(v.axis));
      if (!Number.isInteger(n) || n < min || n > max) {
        const axisRule = z ? 'Z circular patterns' : 'X/Y circular patterns with 90° steps';
        throw refusal('VALUE', `${axisRule} use a whole-number Count from ${min} to ${max}, including the original.`);
      }
      const span = Number(v.span ?? 360), pivot: [number, number, number] = [Number(v.px ?? 0), Number(v.py ?? 0), 0];
      if (v.result === 'separate') {
        // Each copy stores an independent Rotate angle: preserve the authored share without display rounding.
        // One-body span metadata keeps its separate, legacy rounded-step reader contract.
        const body = refOf(oneBody(ctx)!), step = z ? (span >= 360 ? 360 / n : span / (n - 1)) : 90;
        let doc = ctx.doc;
        for (let c = 1; c < n; c++) doc = duplicateBody(doc, body, copy => ({ kind: 'rotate', parent: copy, axis: v.axis as Axis, angle: step * c, ...(z && (pivot[0] || pivot[1]) ? { pivot } : {}) })).doc;
        return doc;
      }
      return withNode(ctx.doc, z
        ? { kind: 'circular-pattern', parent: refOf(oneBody(ctx)!), axis: 'z', angle: circularPatternStep(span, n), count: n, span: span >= 360 ? 360 : span, ...(pivot[0] || pivot[1] ? { pivot } : {}) }
        : { kind: 'circular-pattern', parent: refOf(oneBody(ctx)!), axis: v.axis as Axis, angle: 90, count: n });
    },
  },
  curveBodyPatternCommand,
];
