import { duplicateBody } from '../engine/featureDuplicate';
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
const CIRCULAR_PATTERN_AXIS_OPTIONS = [
  { value: 'z', label: 'Z' },
  { value: 'x', label: 'X' },
  { value: 'y', label: 'Y' },
  { value: 'n', label: 'Custom axis' },
] as const;
const CIRCULAR_PATTERN_DEFAULTS = { axis: 'z', ax: 1, ay: 1, az: 0, count: 4, span: 360, px: 0, py: 0, pz: 0, result: 'one' } as const;

/** A pattern's copies: joined into one body (the kernel's pattern), or each a body of its own. */
const RESULT = { key: 'result', label: 'Result', kind: 'choice', options: [{ value: 'one', label: 'One body' }, { value: 'separate', label: 'Separate bodies' }] } satisfies Field;
const LINEAR_PATTERN_COUNT = { min: 2, max: 24 };
const LINEAR_GRID2_COUNT = { min: 1, max: 20 };
const hasLinearSpan = (values: Values) => values.result !== 'separate' && values.result !== 'join-plate';
const usesLinearSpan = (values: Values) => hasLinearSpan(values) && values.distanceMode === 'span';
const LINEAR_AXES = [
  { value: 'x', label: 'X' },
  { value: 'y', label: 'Y' },
  { value: 'z', label: 'Z' },
  { value: 'n', label: 'Custom vector' },
];
const LINEAR_AXES_XY = LINEAR_AXES.slice(0, 2);
const LINEAR_DISTANCE_MODE_OPTIONS = [{ value: 'spacing', label: 'Spacing' }, { value: 'span', label: 'Total span' }];
const LINEAR_AXIS2_OPTIONS_BY_AXIS: Readonly<Record<string, { value: string; label: string }[]>> = {
  x: LINEAR_AXES.filter(o => o.value !== 'x'),
  y: LINEAR_AXES.filter(o => o.value !== 'y'),
  z: LINEAR_AXES.filter(o => o.value !== 'z'),
  n: LINEAR_AXES,
};
const defaultAxis2 = (axis: string): Axis => (axis === 'x' ? 'y' : 'x');
const supportsLinearGrid2 = (values: Values) => values.result !== 'join-plate' && !usesLinearSpan(values);
const hasLinearGrid2 = (values: Values) => supportsLinearGrid2(values) && Number(values.count2 ?? 1) > 1;
const JOIN_BOSS_PATTERN: Field = { ...RESULT, options: [...RESULT.options, { value: 'join-plate', label: 'Join to plate' }] };

function selectedBossPlate(ctx: Ctx) {
  const body = oneBody(ctx), plate = body && bossPatternSupport(ctx.doc, refOf(body));
  if (plate && ctx.bodies.some(body => { const ref = refOf(body); return ref.node === plate.node && ref.side === plate.side; })) return plate;
}

function unitVec3(x: unknown, y: unknown, z: unknown): [number, number, number] | null {
  const vx = Number(x), vy = Number(y), vz = Number(z);
  if (!Number.isFinite(vx) || !Number.isFinite(vy) || !Number.isFinite(vz)) return null;
  const len = Math.hypot(vx, vy, vz);
  if (!(len > 1e-9)) return null;
  return [vx / len, vy / len, vz / len];
}

function classifyDirection(raw: readonly number[]): { axis: Axis } | { axis: 'n'; vec: [number, number, number] } | null {
  const u = unitVec3(raw[0], raw[1], raw[2]);
  if (!u) return null;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(Math.abs(u[i]) - 1) <= 1e-6) {
      return { axis: (['x', 'y', 'z'] as const)[i] };
    }
  }
  return { axis: 'n', vec: [Math.round(u[0] * 1e6) / 1e6, Math.round(u[1] * 1e6) / 1e6, Math.round(u[2] * 1e6) / 1e6] };
}

function perpendicularBasis(u: [number, number, number]): [[number, number, number], [number, number, number]] {
  const ref: [number, number, number] = Math.abs(u[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const e1Raw: [number, number, number] = [
    ref[1] * u[2] - ref[2] * u[1],
    ref[2] * u[0] - ref[0] * u[2],
    ref[0] * u[1] - ref[1] * u[0],
  ];
  const e1 = unitVec3(e1Raw[0], e1Raw[1], e1Raw[2]) ?? [1, 0, 0];
  const e2Raw: [number, number, number] = [
    u[1] * e1[2] - u[2] * e1[1],
    u[2] * e1[0] - u[0] * e1[2],
    u[0] * e1[1] - u[1] * e1[0],
  ];
  const e2 = unitVec3(e2Raw[0], e2Raw[1], e2Raw[2]) ?? [0, 1, 0];
  return [e1, e2];
}

export const bodyPatternCommands: Command[] = [
  {
    id: 'linear-pattern', label: 'Linear pattern', icon: 'cad-pattern-linear', hint: 'Copies of a body in a row or 2D grid along X, Y, Z or any 3D vector', shortcut: 'P', group: 'pattern', keywords: 'array repeat copy grid rectangular vector oblique',
    available,
    fields: (ctx, v) => [{ key: 'axis', label: 'Direction', kind: 'choice', options: v?.result === 'join-plate' ? LINEAR_AXES_XY : LINEAR_AXES },
      { key: 'dx', label: 'Direction X', kind: 'number', when: values => values.axis === 'n' },
      { key: 'dy', label: 'Direction Y', kind: 'number', when: values => values.axis === 'n' },
      { key: 'dz', label: 'Direction Z', kind: 'number', when: values => values.axis === 'n' },
      { key: 'distanceMode', label: 'Distance mode', kind: 'choice', options: LINEAR_DISTANCE_MODE_OPTIONS, when: hasLinearSpan },
      { key: 'spacing', label: 'Spacing', kind: 'mm', min: v && !hasLinearSpan(v) ? undefined : 1, when: values => !usesLinearSpan(values) },
      { key: 'span', label: 'Total span', kind: 'mm', when: usesLinearSpan },
      { key: 'count', label: 'Count', kind: 'count', ...LINEAR_PATTERN_COUNT },
      { key: 'count2', label: 'Count 2 (1: single row)', kind: 'count', ...LINEAR_GRID2_COUNT, when: supportsLinearGrid2 },
      { key: 'axis2', label: 'Direction 2', kind: 'choice', options: LINEAR_AXIS2_OPTIONS_BY_AXIS[String(v?.axis ?? 'x')] ?? LINEAR_AXIS2_OPTIONS_BY_AXIS.x, when: hasLinearGrid2 },
      { key: 'dx2', label: 'Direction 2 X', kind: 'number', when: values => hasLinearGrid2(values) && values.axis2 === 'n' },
      { key: 'dy2', label: 'Direction 2 Y', kind: 'number', when: values => hasLinearGrid2(values) && values.axis2 === 'n' },
      { key: 'dz2', label: 'Direction 2 Z', kind: 'number', when: values => hasLinearGrid2(values) && values.axis2 === 'n' },
      { key: 'spacing2', label: 'Spacing 2', kind: 'mm', min: v && !hasLinearSpan(v) ? undefined : 1, when: hasLinearGrid2 },
      selectedBossPlate(ctx) ? JOIN_BOSS_PATTERN : RESULT],
    defaults: ctx => {
      const b = oneBody(ctx);
      return {
        axis: 'x',
        dx: 1,
        dy: 1,
        dz: 0,
        distanceMode: 'spacing',
        spacing: b ? Math.round(b.mesh.bounds.max[0] - b.mesh.bounds.min[0] + 8) : 20,
        count: 3,
        count2: 1,
        axis2: 'y',
        dx2: -1,
        dy2: 1,
        dz2: 0,
        spacing2: b ? Math.round(b.mesh.bounds.max[1] - b.mesh.bounds.min[1] + 8) : 20,
        result: 'one',
      };
    },
    onPick: (ctx, v, hit): Values | { error: string } => {
      if (hit.edge) {
        const edge = ctx.bodies[hit.edge.body]?.mesh.edges[hit.edge.edge];
        if (edge?.straight) {
          const cls = classifyDirection([edge.b[0] - edge.a[0], edge.b[1] - edge.a[1], edge.b[2] - edge.a[2]]);
          if (cls) {
            return cls.axis === 'n'
              ? { ...v, axis: 'n', dx: cls.vec[0], dy: cls.vec[1], dz: cls.vec[2] }
              : { ...v, axis: cls.axis };
          }
        }
      }
      if (hit.face) {
        const face = ctx.bodies[hit.face.body]?.mesh.faces[hit.face.face];
        if (face?.kind === 'plane') {
          const cls = classifyDirection(face.normal);
          if (cls) {
            return cls.axis === 'n'
              ? { ...v, axis: 'n', dx: cls.vec[0], dy: cls.vec[1], dz: cls.vec[2] }
              : { ...v, axis: cls.axis };
          }
        }
      }
      return { error: 'Pick a straight edge or planar face to set the pattern direction.' };
    },
    derive: (_ctx, v, changed) => {
      if (changed.includes('axis') && !changed.includes('axis2') && v.axis !== 'n' && String(v.axis2) === String(v.axis)) {
        v = { ...v, axis2: defaultAxis2(String(v.axis)) };
      }
      const intervals = Number(v.count) - 1;
      if (changed.includes('distanceMode') && usesLinearSpan(v) && !changed.includes('span')) {
        return { ...v, span: intervals > 0 ? Number(v.spacing) * intervals : '' };
      }
      if (changed.includes('result') && v.result === 'join-plate' && (v.axis === 'z' || v.axis === 'n')) {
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
      if (v.axis === 'n') {
        const dir = unitVec3(v.dx, v.dy, v.dz);
        if (!dir) return [];
        const c = centreOf(b);
        const signed = !hasLinearSpan(v);
        if (usesLinearSpan(v)) {
          const span = Number(v.span);
          return [{
            key: 'span',
            at: [c[0] + dir[0] * span, c[1] + dir[1] * span, c[2] + dir[2] * span],
            dir,
            min: 1,
          }];
        }
        const s = Number(v.spacing), n = Number(v.count);
        const out: HandleSpec[] = [{
          key: 'spacing',
          at: [c[0] + dir[0] * s, c[1] + dir[1] * s, c[2] + dir[2] * s],
          dir,
          ...(signed ? {} : { min: 1 }),
        }];
        if (!(signed && s === 0)) {
          const sign = signed && s < 0 ? -1 : 1;
          const interval = signed ? Math.abs(s) : Math.max(1, s);
          out.push({
            key: 'count',
            at: [c[0] + dir[0] * s * n, c[1] + dir[1] * s * n, c[2] + dir[2] * s * n],
            dir: [dir[0] * sign, dir[1] * sign, dir[2] * sign],
            scale: 1 / interval,
            ...LINEAR_PATTERN_COUNT,
            unit: '',
          });
        }
        return out;
      }
      if (usesLinearSpan(v)) return linearSpanHandles(b.mesh.bounds, v.axis as Axis, Number(v.span), Number(v.count), LINEAR_PATTERN_COUNT.max);
      const k = 'xyz'.indexOf(String(v.axis)), s = Number(v.spacing), n = Number(v.count), { min, max } = b.mesh.bounds, c = centreOf(b);
      if (k < 0) return [];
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
      if (hasLinearGrid2(v) && v.axis2 !== 'n') {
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
      const body = refOf(oneBody(ctx)!), s = Number(v.spacing), n = Number(v.count);
      const n2 = Number(v.count2 ?? 1);
      const customDir1 = v.axis === 'n' ? unitVec3(v.dx, v.dy, v.dz) : null;
      if (v.axis === 'n' && !customDir1) {
        throw refusal('VALUE', 'Give the linear pattern a non-zero 3D direction vector.');
      }
      const nominalAxis1: Axis = v.axis === 'n' ? 'x' : (v.axis as Axis);
      if (v.distanceMode === 'span') {
        if (!hasLinearSpan(v)) throw refusal('VALUE', 'Total span requires One body.');
        if (n2 !== 1) throw refusal('VALUE', '2D linear pattern requires Spacing mode (not Total span).');
        const node = {
          kind: 'linear-span-pattern',
          parent: body,
          axis: nominalAxis1,
          ...(customDir1 ? { direction: customDir1 } : {}),
          span: Number(v.span),
          count: n,
        } as const;
        const input = linearSpanPatternInput(node, ctx.doc.nodes.length, LINEAR_PATTERN_COUNT.max);
        if ('code' in input) throw refusal(input.code, input.message);
        return withNode(ctx.doc, node);
      }
      const pattern = {
        kind: 'linear-pattern',
        parent: body,
        axis: nominalAxis1,
        ...(customDir1 ? { direction: customDir1 } : {}),
        spacing: s,
        count: n,
      } as const;
      if (v.result === 'join-plate') {
        if (customDir1) throw refusal('VALUE', 'Joined boss pattern requires direction X or Y.');
        if (n2 !== 1) throw refusal('VALUE', '2D linear pattern is not supported with Join to plate.');
        const plate = selectedBossPlate(ctx);
        if (!plate) throw refusal('VALUE', 'Joined boss pattern: Select a rectangular boss on its original plate.');
        return joinedBossPattern(ctx.doc, plate, pattern);
      }
      const grid2 = n2 !== 1;
      const rawAxis2 = String(v.axis2 ?? defaultAxis2(String(v.axis)));
      const customDir2 = rawAxis2 === 'n' ? unitVec3(v.dx2, v.dy2, v.dz2) : null;
      const nominalAxis2: Axis = rawAxis2 === 'n' ? 'y' : (rawAxis2 as Axis);
      const s2 = Number(v.spacing2);
      if (grid2) {
        if (!Number.isInteger(n2) || n2 < 2 || n2 > LINEAR_GRID2_COUNT.max) {
          throw refusal('VALUE', `Linear pattern Count 2 must be a whole number from 1 to ${LINEAR_GRID2_COUNT.max}.`);
        }
        if (rawAxis2 === 'n') {
          if (!customDir2) throw refusal('VALUE', 'Give Direction 2 a non-zero 3D direction vector.');
          const d1 = customDir1 ?? (() => { const u: [number, number, number] = [0, 0, 0]; u['xyz'.indexOf(nominalAxis1)] = 1; return u; })();
          const crossMag = Math.hypot(
            d1[1] * customDir2[2] - d1[2] * customDir2[1],
            d1[2] * customDir2[0] - d1[0] * customDir2[2],
            d1[0] * customDir2[1] - d1[1] * customDir2[0],
          );
          if (!(crossMag > 1e-6)) throw refusal('VALUE', 'Linear pattern Direction 2 must not be parallel to Direction 1.');
        } else {
          const k2 = 'xyz'.indexOf(rawAxis2);
          if (k2 < 0 || (!customDir1 && nominalAxis2 === nominalAxis1)) {
            throw refusal('VALUE', 'Linear pattern Direction 2 must be a different axis from Direction 1.');
          }
          if (customDir1 && Math.abs(Math.abs(customDir1[k2]) - 1) <= 1e-6) {
            throw refusal('VALUE', 'Linear pattern Direction 2 must not be parallel to Direction 1.');
          }
        }
      }
      if (v.result !== 'separate') {
        const firstDoc = withNode(ctx.doc, pattern);
        if (!grid2) return firstDoc;
        return withNode(firstDoc, {
          kind: 'linear-pattern',
          parent: { node: firstDoc.nodes.length - 1, side: 'solid' },
          axis: nominalAxis2,
          ...(customDir2 ? { direction: customDir2 } : {}),
          spacing: s2,
          count: n2,
        });
      }
      if (!Number.isInteger(n) || n < LINEAR_PATTERN_COUNT.min || n > LINEAR_PATTERN_COUNT.max) {
        throw refusal('VALUE', `Linear pattern Count must be a whole number from ${LINEAR_PATTERN_COUNT.min} to ${LINEAR_PATTERN_COUNT.max}.`);
      }
      if (!Number.isFinite(s) || s === 0) {
        throw refusal('VALUE', 'Linear pattern Spacing must be a non-zero number.');
      }
      if (grid2 && (!Number.isFinite(s2) || s2 === 0)) {
        throw refusal('VALUE', 'Linear pattern Spacing 2 must be a non-zero number.');
      }
      const firstSeparateDoc = withNode(ctx.doc, { ...pattern, result: 'separate' });
      if (!grid2) return firstSeparateDoc;
      return withNode(firstSeparateDoc, {
        kind: 'linear-pattern',
        parent: { node: firstSeparateDoc.nodes.length - 1, side: 'solid' },
        axis: nominalAxis2,
        ...(customDir2 ? { direction: customDir2 } : {}),
        spacing: s2,
        count: n2,
        result: 'separate',
      });
    },
  },
  {
    id: 'circular-pattern', label: 'Circular pattern', icon: 'cad-pattern-circular', hint: 'Copies of a body round X, Y, Z or any 3D axis', group: 'pattern', keywords: 'polar array radial',
    available,
    fields: (_ctx, v) => [{ key: 'axis', label: 'Axis', kind: 'choice', options: CIRCULAR_PATTERN_AXIS_OPTIONS },
      { key: 'ax', label: 'Axis vector X', kind: 'number', when: val => val.axis === 'n' },
      { key: 'ay', label: 'Axis vector Y', kind: 'number', when: val => val.axis === 'n' },
      { key: 'az', label: 'Axis vector Z', kind: 'number', when: val => val.axis === 'n' },
      { key: 'count', label: 'Count', kind: 'count', ...circularPatternCountRange(String(v?.axis ?? 'z')) },
      { key: 'span', label: 'Spread over', kind: 'deg', min: 1, max: 360, step: 5 },
      { key: 'px', label: 'Axis at X', kind: 'mm', when: val => val.axis === 'z' || val.axis === 'y' || val.axis === 'n' },
      { key: 'py', label: 'Axis at Y', kind: 'mm', when: val => val.axis === 'z' || val.axis === 'x' || val.axis === 'n' },
      { key: 'pz', label: 'Axis at Z', kind: 'mm', when: val => val.axis === 'x' || val.axis === 'y' || val.axis === 'n' },
      RESULT],
    defaults: () => CIRCULAR_PATTERN_DEFAULTS,
    onPick: (ctx, v, hit): Values | { error: string } => {
      let rawAxis: readonly number[] | null = null;
      let pivot: readonly number[] | null = null;
      if (hit.face) {
        const face = ctx.bodies[hit.face.body]?.mesh.faces[hit.face.face];
        if (face?.exact?.kind === 'cylinder') {
          rawAxis = face.exact.a;
          pivot = face.exact.c;
        }
      }
      if (!rawAxis && hit.edge) {
        const edge = ctx.bodies[hit.edge.body]?.mesh.edges[hit.edge.edge];
        if (edge?.nativeCircle) {
          rawAxis = edge.nativeCircle.normal;
          pivot = edge.nativeCircle.centre;
        } else if (edge?.straight) {
          rawAxis = [edge.b[0] - edge.a[0], edge.b[1] - edge.a[1], edge.b[2] - edge.a[2]];
          pivot = [(edge.a[0] + edge.b[0]) / 2, (edge.a[1] + edge.b[1]) / 2, (edge.a[2] + edge.b[2]) / 2];
        }
      }
      if (!rawAxis || !pivot) return { error: 'Pick a cylindrical face, circular edge, or straight edge for the rotation axis.' };
      const cls = classifyDirection(rawAxis);
      if (!cls) return { error: 'Selected geometry has a degenerate axis.' };
      const r3 = (x: number) => Math.round(x * 1000) / 1000;
      return cls.axis === 'n'
        ? { ...v, axis: 'n', ax: cls.vec[0], ay: cls.vec[1], az: cls.vec[2], px: r3(pivot[0]), py: r3(pivot[1]), pz: r3(pivot[2]) }
        : { ...v, axis: cls.axis, px: r3(pivot[0]), py: r3(pivot[1]), pz: r3(pivot[2]) };
    },
    handles: (ctx, v) => {
      const b = oneBody(ctx); if (!b) return [];
      const c = centreOf(b);
      if (v.axis === 'z') {
        const centre: [number, number, number] = [Number(v.px ?? 0), Number(v.py ?? 0), c[2]];
        const out: HandleSpec[] = [{ key: 'px', at: centre, dir: [1, 0, 0], pair: { key: 'py', dir: [0, 1, 0] } }];
        if (Math.hypot(c[0] - centre[0], c[1] - centre[1]) > 1) {
          out.push({ key: 'span', at: c, dir: [0, 0, 1], min: 1, max: 360, step: 5, arc: { centre, axis: [0, 0, 1], from: c } });
        }
        return out;
      }
      if (v.axis === 'x') {
        const centre: [number, number, number] = [c[0], Number(v.py ?? 0), Number(v.pz ?? 0)];
        const out: HandleSpec[] = [{ key: 'py', at: centre, dir: [0, 1, 0], pair: { key: 'pz', dir: [0, 0, 1] } }];
        if (Math.hypot(c[1] - centre[1], c[2] - centre[2]) > 1) {
          out.push({ key: 'span', at: c, dir: [1, 0, 0], min: 1, max: 360, step: 5, arc: { centre, axis: [1, 0, 0], from: c } });
        }
        return out;
      }
      if (v.axis === 'y') {
        const centre: [number, number, number] = [Number(v.px ?? 0), c[1], Number(v.pz ?? 0)];
        const out: HandleSpec[] = [{ key: 'px', at: centre, dir: [1, 0, 0], pair: { key: 'pz', dir: [0, 0, 1] } }];
        if (Math.hypot(c[0] - centre[0], c[2] - centre[2]) > 1) {
          out.push({ key: 'span', at: c, dir: [0, 1, 0], min: 1, max: 360, step: 5, arc: { centre, axis: [0, 1, 0], from: c } });
        }
        return out;
      }
      const axisVec = unitVec3(v.ax, v.ay, v.az);
      if (!axisVec) return [];
      const pivot: [number, number, number] = [Number(v.px ?? 0), Number(v.py ?? 0), Number(v.pz ?? 0)];
      const [e1] = perpendicularBasis(axisVec);
      const radial = Math.hypot(
        (c[1] - pivot[1]) * axisVec[2] - (c[2] - pivot[2]) * axisVec[1],
        (c[2] - pivot[2]) * axisVec[0] - (c[0] - pivot[0]) * axisVec[2],
        (c[0] - pivot[0]) * axisVec[1] - (c[1] - pivot[1]) * axisVec[0],
      );
      const out: HandleSpec[] = [{ key: 'px', at: pivot, dir: [1, 0, 0], pair: { key: 'py', dir: [0, 1, 0] } }];
      if (radial > 1) {
        out.push({ key: 'span', at: c, dir: e1, min: 1, max: 360, step: 5, arc: { centre: pivot, axis: axisVec, from: c } });
      }
      return out;
    },
    build: (ctx, v) => {
      const n = Number(v.count), { min, max } = circularPatternCountRange(String(v.axis));
      if (!Number.isInteger(n) || n < min || n > max) {
        throw refusal('VALUE', `Circular patterns use a whole-number Count from ${min} to ${max}, including the original.`);
      }
      const customAxis = v.axis === 'n' ? unitVec3(v.ax, v.ay, v.az) : null;
      if (v.axis === 'n' && !customAxis) {
        throw refusal('VALUE', 'Give the circular pattern a non-zero 3D rotation axis vector.');
      }
      const nominalAxis: Axis = v.axis === 'n' ? 'z' : (v.axis as Axis);
      const span = Number(v.span ?? 360);
      const pivot: [number, number, number] = v.axis === 'z'
        ? [Number(v.px ?? 0), Number(v.py ?? 0), 0]
        : v.axis === 'x'
          ? [0, Number(v.py ?? 0), Number(v.pz ?? 0)]
          : v.axis === 'y'
            ? [Number(v.px ?? 0), 0, Number(v.pz ?? 0)]
            : [Number(v.px ?? 0), Number(v.py ?? 0), Number(v.pz ?? 0)];
      const hasPivot = pivot[0] !== 0 || pivot[1] !== 0 || pivot[2] !== 0;
      if (v.result === 'separate') {
        const body = refOf(oneBody(ctx)!), step = span >= 360 ? 360 / n : span / (n - 1);
        let doc = ctx.doc;
        for (let c = 1; c < n; c++) {
          doc = duplicateBody(doc, body, copy => ({
            kind: 'rotate',
            parent: copy,
            axis: nominalAxis,
            ...(customAxis ? { axisVector: customAxis } : {}),
            angle: step * c,
            ...(hasPivot ? { pivot } : {}),
          })).doc;
        }
        return doc;
      }
      const angle = circularPatternStep(span, n);
      const normalizedSpan = span >= 360 ? 360 : span;
      // Preserve legacy X/Y 4-copy quarter-turn node shape (no `span` key) while recording `span` for Z and any non-default X/Y/custom spread.
      const keepSpan = v.axis === 'z' || v.axis === 'n' || normalizedSpan !== 360 || n !== 4;
      return withNode(ctx.doc, {
        kind: 'circular-pattern',
        parent: refOf(oneBody(ctx)!),
        axis: nominalAxis,
        ...(customAxis ? { axisVector: customAxis } : {}),
        angle,
        count: n,
        ...(keepSpan ? { span: normalizedSpan } : {}),
        ...(hasPivot ? { pivot } : {}),
      });
    },
  },
  curveBodyPatternCommand,
];
