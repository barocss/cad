// Core feature-editor fields for body transforms, patterns, booleans, plastic features, cutouts, and cell grids.
import { dimNumber, type Axis, type Dim, type ModelNode } from '../doc/types';
import { circularPatternCountRange, circularPatternStep } from '../engine/circularPatternSpan';
import { eligibleCurvePatternPaths, formatCurvePatternPathChoice, parseCurvePatternPathChoice } from '../engine/curveFeaturePattern';
import { eligibleFillPatternRegions, fillRegionSnapshot } from '../engine/fillFeaturePattern';
import { isJoinedBossPatternSource } from '../engine/joinedBossPattern';
import { setSplitOutputSide } from '../engine/splitOutput';
import { circularPatternDirection, setCircularPatternDirection } from './circularPatternDirection';
import { axes, makeNumberAdder, replace, type EditScope, type Nodes, type RawEditField } from './editFieldContext';
import { splitNormalComponentsField } from './splitNormalComponents';

const AXIS_XYZ_OPTIONS = axes(['x', 'y', 'z']);
const PLACE_ORIENTATION_OPTIONS = [{ value: 'flush', label: 'Flush (opposing)' }, { value: 'coplanar', label: 'Coplanar (same side)' }] as const;
const PLACE_LINEUP_OPTIONS = [{ value: 'touch', label: 'Touch only' }, { value: 'centre', label: 'Touch, middles lined up' }] as const;
const OUTWARD_FLIPPED_OPTIONS = [{ value: 'no', label: 'Outward' }, { value: 'yes', label: 'Flipped' }] as const;
const CURVE_PATTERN_MODE_OPTIONS = [{ value: 'count', label: 'Count' }, { value: 'spacing', label: 'Spacing (mm)' }, { value: 'ratios', label: 'Ratios' }] as const;
const CURVE_PATTERN_ORIENTATION_OPTIONS = [
  { value: 'follow-tangent', label: 'Follow tangent (RMF)' },
  { value: 'keep-orientation', label: 'Keep orientation' },
  { value: 'surface-normal', label: 'Surface normal' },
] as const;
const PATTERN_RESULT_OPTIONS = [{ value: 'one', label: 'One body' }, { value: 'separate', label: 'Separate bodies' }] as const;
const KEEP_TOOL_OPTIONS = [{ value: 'consume', label: 'Consume tool' }, { value: 'keep', label: 'Keep tool body' }] as const;
const SPLIT_OUTPUT_SIDE_OPTIONS = [{ value: 'both', label: 'Both' }, { value: 'negative', label: 'Negative' }, { value: 'positive', label: 'Positive' }] as const;
const LIP_GROOVE_MODE_OPTIONS = [{ value: 'lip', label: 'Lip' }, { value: 'groove', label: 'Groove' }] as const;
const INNER_OUTER_OPTIONS = [{ value: 'inner', label: 'Inner' }, { value: 'outer', label: 'Outer' }] as const;
const VENT_PATTERN_OPTIONS = [{ value: 'linear', label: 'Linear' }, { value: 'honeycomb', label: 'Honeycomb' }, { value: 'radial', label: 'Radial' }, { value: 'grid', label: 'Grid' }] as const;
const WEB_PATTERN_OPTIONS = [
  { value: 'grid', label: 'Grid' },
  { value: 'cross', label: 'Cross (+)' },
  { value: 'diagonal', label: 'Diagonal (×)' },
  { value: 'radial', label: 'Radial spokes' },
] as const;
const PLASTIC_REST_MODE_OPTIONS = [
  { value: 'raised', label: 'Raised pad' },
  { value: 'recessed', label: 'Recessed pocket' },
  { value: 'stepped', label: 'Stepped PCB seat' },
] as const;
const PLASTIC_REST_SHAPE_OPTIONS = [
  { value: 'rectangle', label: 'Rectangle' },
  { value: 'stadium', label: 'Stadium / slot' },
  { value: 'circle', label: 'Circle' },
] as const;
const LIVING_HINGE_PATTERN_OPTIONS = [
  { value: 'staggered', label: 'Staggered kerf' },
  { value: 'straight', label: 'Parallel slots' },
  { value: 'lattice', label: 'Lattice (2-3 split)' },
] as const;
const SNAP_GROOVE_STYLE_OPTIONS = [
  { value: 'pocket', label: 'Recessed pocket' },
  { value: 'window', label: 'Through window' },
  { value: 'loop', label: 'Raised catch loop' },
] as const;
const KEYHOLE_SLOT_STYLE_OPTIONS = [
  { value: 'through', label: 'Through keyhole' },
  { value: 'stepped', label: 'Stepped locking undercut' },
] as const;
const CAPTIVE_NUT_ENTRY_OPTIONS = [
  { value: 'top', label: 'Drop-in hex pocket' },
  { value: 'side', label: 'Side-entry slide trap' },
] as const;
const PANEL_CUTOUT_STYLE_OPTIONS = [
  { value: 'double-d', label: 'Double-D flats' },
  { value: 'd-flat', label: 'Single D-flat' },
  { value: 'keyed', label: 'Keyed notch' },
] as const;
const CABLE_GROMMET_STYLE_OPTIONS = [
  { value: 'round', label: 'Round cable bore' },
  { value: 'slot', label: 'Stadium cable slot' },
  { value: 'twin', label: 'Twin parallel bores' },
] as const;
const CELL_GRID_MODE_OPTIONS = [{ value: 'raised', label: 'Raised' }, { value: 'cut', label: 'Cut' }] as const;
const CELL_GRID_SHAPE_OPTIONS = [
  { value: 'diamond', label: 'Diamond' },
  { value: 'hex', label: 'Hexagon' },
  { value: 'square', label: 'Square' },
  { value: 'circle', label: 'Circle' },
  { value: 'sketch', label: 'Custom sketch' },
] as const;
const CELL_GRID_CLIP_OPTIONS = [
  { value: 'whole', label: 'Whole cells only' },
  { value: 'free', label: 'Trim at boundary (free)' },
] as const;
const CELL_GRID_FLIP_OPTIONS = [
  { value: 'false', label: 'No mirror' },
  { value: 'true', label: 'Alternating mirror (row+col odd)' },
] as const;
const CELL_GRID_THROUGH_OPTIONS = [{ value: 'false', label: 'Blind pocket' }, { value: 'true', label: 'Through wall' }] as const;

export function editFieldsCorePatternsAndPlastic(
  nodes: Nodes,
  i: number,
  scope: EditScope | undefined,
  parameters: Record<string, number>,
): RawEditField[] | undefined {
  const node = nodes[i], out: RawEditField[] = [];
  if (!node) return out;
  const self = <T extends ModelNode>(n: Nodes) => n[i] as T;
  const number = makeNumberAdder(i, out);
  switch (node.kind) {
    case 'translate': [0, 1, 2].forEach(k => number('o' + k, 'Δ' + 'XYZ'[k], 'mm', (n, ctx) => ctx.num((n as typeof node).offset[k]), (n, v) => { const o = [...(n as typeof node).offset] as [Dim, Dim, Dim]; o[k] = v; return { ...(n as typeof node), offset: o }; })); break;
    case 'rotate':
      out.push({ kind: 'choice', key: 'axis', label: 'Axis', options: AXIS_XYZ_OPTIONS, get: n => self<typeof node>(n).axis, set: (n, v) => replace(n, i, { ...self<typeof node>(n), axis: v as Axis }) });
      number('deg', 'Angle', '°', n => (n as typeof node).angle, (n, v) => ({ ...(n as typeof node), angle: v }));
      if (node.pivot) [0, 1, 2].forEach(k => number('p' + k, 'Pivot ' + 'XYZ'[k], 'mm', (n, ctx) => ctx.num((n as typeof node).pivot![k]), (n, v) => { const p = [...(n as typeof node).pivot!] as [Dim, Dim, Dim]; p[k] = v; return { ...(n as typeof node), pivot: p }; }));
      break;
    case 'mirror': {
      if (typeof node.plane === 'string') {
        const options = [{ value: 'yz', label: 'YZ' }, { value: 'xz', label: 'XZ' }, { value: 'xy', label: 'XY' }];
        out.push({ kind: 'choice', key: 'plane', label: 'Plane', options, get: n => String(self<typeof node>(n).plane ?? 'yz'), set: (n, v) => replace(n, i, { ...self<typeof node>(n), plane: v as 'xy' | 'xz' | 'yz' }) });
      } else if (node.plane && typeof node.plane === 'object') {
        [0, 1, 2].forEach(k => number('n' + k, 'Normal ' + 'XYZ'[k], undefined, n => {
          const pl = (n as typeof node).plane;
          return pl && typeof pl === 'object' ? pl.normal[k] : 0;
        }, (n, v) => {
          const cur = n as typeof node;
          if (!cur.plane || typeof cur.plane !== 'object') return cur;
          const normal = [...cur.plane.normal] as [number, number, number];
          normal[k] = v;
          if (!(Math.hypot(normal[0], normal[1], normal[2]) > 1e-9)) return cur;
          return { ...cur, plane: { ...cur.plane, normal } };
        }));
      }
      break;
    }
    case 'align':
      number('gap', 'Gap', 'mm', n => (n as typeof node).gap, (n, gap) => ({ ...(n as typeof node), gap }));
      number('spinDeg', 'Spin', '°', n => (n as typeof node).spinDeg ?? 0, (n, spinDeg) => {
        const next = { ...(n as typeof node) };
        if (spinDeg === 0) delete next.spinDeg;
        else next.spinDeg = spinDeg;
        return next;
      });
      out.push({
        kind: 'choice', key: 'orientation', label: 'Orientation', options: PLACE_ORIENTATION_OPTIONS,
        get: n => self<typeof node>(n).orientation ?? 'flush', set: (n, value) => {
          if (value !== 'flush' && value !== 'coplanar') return [...n];
          const next = { ...self<typeof node>(n) };
          if (value === 'flush') delete next.orientation;
          else next.orientation = value;
          return replace(n, i, next);
        },
      });
      out.push({
        kind: 'choice', key: 'lineUp', label: 'Line up', options: PLACE_LINEUP_OPTIONS,
        get: n => self<typeof node>(n).lineUp, set: (n, value) => {
          if (value !== 'touch' && value !== 'centre') return [...n];
          return replace(n, i, { ...self<typeof node>(n), lineUp: value });
        },
      });
      break;
    case 'place-on-face':
      number('gap', 'Gap / Embed', 'mm', n => (n as typeof node).gap, (n, gap) => ({ ...(n as typeof node), gap }));
      number('spinDeg', 'Spin', '°', n => (n as typeof node).spinDeg, (n, spinDeg) => ({ ...(n as typeof node), spinDeg }));
      out.push({
        kind: 'choice',
        key: 'flip',
        label: 'Normal',
        options: OUTWARD_FLIPPED_OPTIONS,
        get: n => self<typeof node>(n).flip ? 'yes' : 'no',
        set: (n, value) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (value === 'yes') next.flip = true; else delete next.flip;
          return replace(n, i, next);
        },
      });
      break;
    case 'scale':
      if (node.scaleX !== undefined || node.scaleY !== undefined || node.scaleZ !== undefined) {
        number('sx', 'Scale X', undefined, n => (n as typeof node).scaleX ?? (n as typeof node).factor, (n, scaleX) => ({ ...(n as typeof node), scaleX }));
        number('sy', 'Scale Y', undefined, n => (n as typeof node).scaleY ?? (n as typeof node).factor, (n, scaleY) => ({ ...(n as typeof node), scaleY }));
        number('sz', 'Scale Z', undefined, n => (n as typeof node).scaleZ ?? (n as typeof node).factor, (n, scaleZ) => ({ ...(n as typeof node), scaleZ }));
      } else {
        number('k', 'Factor', undefined, n => (n as typeof node).factor, (n, factor) => ({ ...(n as typeof node), factor }));
      }
      [0, 1, 2].forEach(k => number('p' + k, 'Pivot ' + 'XYZ'[k], 'mm',
        (n, ctx) => ctx.num((n as typeof node).pivot?.[k] ?? 0), (n, v) => {
          const sc = n as typeof node;
          const pivot: [Dim, Dim, Dim] = sc.pivot ? [...sc.pivot] : [0, 0, 0];
          pivot[k] = v;
          return { ...sc, pivot };
        }));
      break;
    case 'fill-feature-pattern':
      out.push({ kind: 'choice', key: 'region', label: 'Region snapshot', options: [{ value: '', label: 'Current region snapshot' }, ...eligibleFillPatternRegions({ nodes: [...nodes], parameters })], get: () => '', set: (n, v) => v === '' ? [...n] : replace(n, i, { ...self<typeof node>(n), region: fillRegionSnapshot({ nodes: [...n], parameters }, Number(v)) }) });
      [0, 1].forEach(k => number('anchor' + 'XY'[k], 'Reference ' + 'XY'[k], undefined, n => (n as typeof node).anchor[k], (n, v) => { const anchor = [...(n as typeof node).anchor] as [number, number]; anchor[k] = v; return { ...(n as typeof node), anchor }; }));
      number('spacing', 'X spacing', 'mm', (n, ctx) => ctx.num((n as typeof node).spacing), (n, v) => ({ ...(n as typeof node), spacing: v }));
      number('count', 'Columns', undefined, n => (n as typeof node).count, (n, v) => ({ ...(n as typeof node), count: v }), { min: 1, max: 64 });
      number('spacing2', 'Y spacing', 'mm', (n, ctx) => ctx.num((n as typeof node).spacing2), (n, v) => ({ ...(n as typeof node), spacing2: v }));
      number('count2', 'Rows', undefined, n => (n as typeof node).count2, (n, v) => ({ ...(n as typeof node), count2: v }), { min: 1, max: 64 });
      number('margin', 'Border margin', 'mm', (n, ctx) => ctx.num((n as typeof node).margin ?? 0), (n, v) => {
        const cur = { ...(n as typeof node) };
        if (v > 0) cur.margin = v; else delete cur.margin;
        return cur;
      }, { min: 0, max: 10000 });
      break;
    case 'curve-feature-pattern':
      out.push({
        kind: 'choice',
        key: 'path',
        label: 'Path',
        options: [
          ...('objectId' in node.path || 'sketch' in node.path ? [] : [{ value: '', label: 'Inline path' }]),
          ...eligibleCurvePatternPaths({ ...(scope?.doc ?? {}), nodes: (scope?.doc?.nodes ?? nodes).slice(0, i), parameters: scope?.doc?.parameters ?? parameters }),
        ],
        get: n => formatCurvePatternPathChoice(self<typeof node>(n).path),
        set: (n, v) => v === '' ? [...n] : replace(n, i, { ...self<typeof node>(n), path: parseCurvePatternPathChoice(v) }),
      });
      number('spacing', 'Spacing', 'mm', (n, ctx) => ctx.num((n as typeof node).spacing), (n, v) => ({ ...(n as typeof node), spacing: v }));
      number('count', 'Count', undefined, n => (n as typeof node).count, (n, v) => ({ ...(n as typeof node), count: v }), { min: 2, max: 64 });
      break;
    case 'rectangular-feature-pattern': {
      const directions = axes(node.source ? ['x', 'y'] : ['x', 'y', 'z']);
      out.push({ kind: 'choice', key: 'axis', label: 'First direction', options: directions, get: n => self<typeof node>(n).axis, set: (n, v) => replace(n, i, { ...self<typeof node>(n), axis: v as Axis }) });
      number('spacing', 'First spacing', 'mm', (n, ctx) => ctx.num((n as typeof node).spacing), (n, v) => ({ ...(n as typeof node), spacing: v }));
      number('count', 'First count', undefined, n => (n as typeof node).count, (n, v) => ({ ...(n as typeof node), count: v }), { min: 1, max: 64 });
      out.push({ kind: 'choice', key: 'axis2', label: 'Second direction', options: directions, get: n => self<typeof node>(n).axis2, set: (n, v) => replace(n, i, { ...self<typeof node>(n), axis2: v as Axis }) });
      number('spacing2', 'Second spacing', 'mm', (n, ctx) => ctx.num((n as typeof node).spacing2), (n, v) => ({ ...(n as typeof node), spacing2: v }));
      number('count2', 'Second count', undefined, n => (n as typeof node).count2, (n, v) => ({ ...(n as typeof node), count2: v }), { min: 1, max: 64 });
      break;
    }
    case 'linear-feature-pattern':
      out.push({ kind: 'choice', key: 'axis', label: 'Direction', options: axes(node.source ? ['x', 'y'] : ['x', 'y', 'z']), get: n => self<typeof node>(n).axis, set: (n, v) => replace(n, i, { ...self<typeof node>(n), axis: v as Axis }) });
      number('spacing', 'Spacing', 'mm', (n, ctx) => ctx.num((n as typeof node).spacing), (n, v) => ({ ...(n as typeof node), spacing: v }));
      number('count', 'Count', undefined, n => (n as typeof node).count, (n, v) => ({ ...(n as typeof node), count: v }), { min: 2, max: 64 });
      break;
    case 'circular-feature-pattern':
      out.push({ kind: 'choice', key: 'axis', label: 'Axis', options: AXIS_XYZ_OPTIONS, get: n => self<typeof node>(n).axis, set: (n, v) => replace(n, i, { ...self<typeof node>(n), axis: v as Axis }) });
      number('count', 'Count', undefined, n => (n as typeof node).count, (n, v) => ({ ...(n as typeof node), count: Math.max(2, Math.min(64, Math.round(v))) }), { min: 2, max: 64 });
      number('span', 'Span', '°', (n, ctx) => ctx.num((n as typeof node).span ?? 360), (n, v) => {
        const clamped = Math.max(1, Math.min(360, v));
        return { ...(n as typeof node), span: clamped, full: clamped >= 360 };
      }, { min: 1, max: 360 });
      (['X', 'Y', 'Z'] as const).forEach((label, k) => number('pivot' + label, 'Pivot ' + label, 'mm',
        (n, ctx) => ctx.num((n as typeof node).pivot?.[k] ?? 0),
        (n, v) => {
          const cur = n as typeof node;
          const pivot: [Dim, Dim, Dim] = cur.pivot ? [...cur.pivot] : [0, 0, 0];
          pivot[k] = v;
          return { ...cur, pivot };
        }));
      break;
    case 'linear-pattern':
      out.push({ kind: 'choice', key: 'axis', label: 'Direction', options: axes(isJoinedBossPatternSource(nodes, i) ? ['x', 'y'] : ['x', 'y', 'z']), get: n => self<typeof node>(n).axis, set: (n, v) => replace(n, i, { ...self<typeof node>(n), axis: v as Axis }) });
      number('spacing', 'Spacing', 'mm', (n, ctx) => ctx.num((n as typeof node).spacing), (n, v) => ({ ...(n as typeof node), spacing: v }));
      number('count', 'Count', undefined, n => (n as typeof node).count, (n, v) => ({ ...(n as typeof node), count: v }), { min: 2, max: 24 });
      if (!isJoinedBossPatternSource(nodes, i)) {
        out.push({
          kind: 'choice', key: 'result', label: 'Result',
          options: PATTERN_RESULT_OPTIONS,
          get: n => self<typeof node>(n).result ?? 'one',
          set: (n, v) => {
            const { result: _prev, ...rest } = self<typeof node>(n);
            void _prev;
            return replace(n, i, v === 'separate' ? { ...rest, result: 'separate' as const } : rest);
          },
        });
      }
      break;
    case 'linear-span-pattern':
      out.push({ kind: 'choice', key: 'axis', label: 'Direction', options: AXIS_XYZ_OPTIONS, get: n => self<typeof node>(n).axis, set: (n, v) => replace(n, i, { ...self<typeof node>(n), axis: v as Axis }) });
      number('span', 'Total span', 'mm', n => (n as typeof node).span, (n, v) => ({ ...(n as typeof node), span: v }));
      number('count', 'Count', undefined, n => (n as typeof node).count, (n, v) => ({ ...(n as typeof node), count: v }), { min: 2, max: 24 });
      break;
    case 'curve-body-pattern':
      out.push({
        kind: 'choice', key: 'spacingMode', label: 'Spacing mode',
        options: CURVE_PATTERN_MODE_OPTIONS,
        get: n => self<typeof node>(n).spacingMode,
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const next = { ...cur, spacingMode: v as typeof node.spacingMode };
          if (v === 'count' && next.count === undefined) next.count = 5;
          if (v === 'spacing' && next.spacing === undefined) next.spacing = 15;
          if (v === 'ratios' && !next.ratios?.length) next.ratios = [0, 0.25, 0.5, 0.75, 1];
          return replace(n, i, next);
        },
      });
      if (node.spacingMode === 'count') {
        number('count', 'Count', undefined, n => (n as typeof node).count ?? 1, (n, v) => ({ ...(n as typeof node), count: v }), { min: 1, max: 64 });
      }
      if (node.spacingMode === 'spacing') {
        number('spacing', 'Spacing', 'mm', (n, ctx) => ctx.num((n as typeof node).spacing ?? 15), (n, v) => ({ ...(n as typeof node), spacing: v }));
      }
      number('startOffset', 'Start offset', 'mm', (n, ctx) => ctx.num((n as typeof node).startOffset ?? 0), (n, v) => ({ ...(n as typeof node), startOffset: v }));
      number('endOffset', 'End offset', 'mm', (n, ctx) => ctx.num((n as typeof node).endOffset ?? 0), (n, v) => ({ ...(n as typeof node), endOffset: v }));
      out.push({
        kind: 'choice', key: 'orientation', label: 'Orientation',
        options: CURVE_PATTERN_ORIENTATION_OPTIONS,
        get: n => self<typeof node>(n).orientation,
        set: (n, v) => replace(n, i, { ...self<typeof node>(n), orientation: v as typeof node.orientation }),
      });
      if (node.orientation !== 'keep-orientation') {
        number('bankDeg', 'Bank angle', '°', n => (n as typeof node).bankDeg ?? 0, (n, v) => ({ ...(n as typeof node), bankDeg: v }));
      }
      out.push({
        kind: 'choice', key: 'result', label: 'Result',
        options: PATTERN_RESULT_OPTIONS,
        get: n => self<typeof node>(n).result ?? 'one',
        set: (n, v) => replace(n, i, { ...self<typeof node>(n), result: v as 'one' | 'separate' }),
      });
      break;
    case 'circular-pattern':
      if (scope?.doc?.direct === undefined && !scope?.doc?.instances?.length && circularPatternDirection(nodes, i)) out.push({
        kind: 'choice', key: 'patternAxis', label: 'Axis', options: AXIS_XYZ_OPTIONS,
        get: current => circularPatternDirection(current, i)?.axis ?? '',
        set: (current, value) => setCircularPatternDirection(current, i, value),
      });
      if (typeof node.span === 'number' && Number.isFinite(node.span)) {
        number('span', 'Spread over', '°',
          n => n.kind === 'circular-pattern' && typeof n.span === 'number' ? n.span : NaN,
          (n, span) => {
            if (n.kind !== 'circular-pattern' || typeof n.span !== 'number' || !Number.isFinite(n.span) || !Number.isFinite(span) || n.span === span || span === 0) return n;
            return { ...n, span, angle: circularPatternStep(span, n.count) };
          });
      }
      {
        const pivotIndices = node.axisVector ? [0, 1, 2] : node.axis === 'x' ? [1, 2] : node.axis === 'y' ? [0, 2] : [0, 1];
        pivotIndices.forEach(k => number('axisAt' + k, 'Axis at ' + 'XYZ'[k], 'mm',
          (n, ctx) => n.kind === 'circular-pattern' ? ctx.num(n.pivot?.[k] ?? 0) : NaN,
          (n, value) => {
            if (n.kind !== 'circular-pattern' || !Number.isFinite(value)) return n;
            if ((n.pivot?.[k] ?? 0) === value) return n;
            const pivot: [Dim, Dim, Dim] = n.pivot ? [...n.pivot] : [0, 0, 0];
            pivot[k] = value;
            return { ...n, pivot };
          }));
      }
      number('count', 'Count', undefined, n => (n as typeof node).count, (n, count) => {
        const pattern = n as typeof node;
        if (pattern.span !== undefined) return { ...pattern, count, angle: circularPatternStep(pattern.span, count) };
        return { ...pattern, count, ...(pattern.axis === 'z' || pattern.axisVector ? { angle: 360 / count } : {}) };
      }, circularPatternCountRange(node.axis));
      break;
    case 'difference':
      out.push({
        kind: 'choice',
        key: 'keepTool',
        label: 'Tool body',
        options: KEEP_TOOL_OPTIONS,
        get: n => {
          const cur = self<typeof node>(n);
          return cur.keepTool ? 'keep' : 'consume';
        },
        set: (n, v) => {
          const cur = { ...self<typeof node>(n) };
          if (v === 'keep') cur.keepTool = true;
          else delete cur.keepTool;
          return replace(n, i, cur);
        },
      });
      number('offset', 'Clearance offset', 'mm', (n, ctx) => (n as typeof node).offset !== undefined ? ctx.num((n as typeof node).offset!) : 0, (n, v) => {
        if (!Number.isFinite(v)) return n;
        const cur = { ...(n as typeof node) };
        if (v !== 0) cur.offset = v;
        else {
          delete cur.offset;
          delete cur.offsetFaces;
          delete cur.facesToOffset;
          delete cur.offsetEdges;
          delete cur.roundRadius;
        }
        return cur;
      });
      break;
    case 'intersect':
      out.push({
        kind: 'choice',
        key: 'keepTool',
        label: 'Tool body',
        options: KEEP_TOOL_OPTIONS,
        get: n => {
          const cur = self<typeof node>(n);
          return cur.keepTool ? 'keep' : 'consume';
        },
        set: (n, v) => {
          const cur = { ...self<typeof node>(n) };
          if (v === 'keep') cur.keepTool = true;
          else delete cur.keepTool;
          return replace(n, i, cur);
        },
      });
      break;
    case 'carve-views':
      number('softFilletRadius', 'Soft fillet R', 'mm', (n, ctx) => (n as typeof node).softFilletRadius !== undefined ? ctx.num((n as typeof node).softFilletRadius!) : 0, (n, v) => {
        if (!Number.isFinite(v) || v < 0 || v > 100) return n;
        const cur = { ...(n as typeof node) };
        if (v > 0) cur.softFilletRadius = v;
        else delete cur.softFilletRadius;
        return cur;
      });
      break;
    case 'split':
      if (i === nodes.length - 1) out.push({
        kind: 'choice', key: 'outputSide', label: 'Output side', options: SPLIT_OUTPUT_SIDE_OPTIONS, get: n => n[i]?.kind === 'split' ? n[i].outputSide ?? 'both' : 'both', set: (n, value) => setSplitOutputSide(n, i, value),
      });
      if ((!node.toolKind || node.toolKind === 'plane') && node.toolSketch === undefined && node.toolSurface === undefined) {
        if (node.normal) (['x', 'y', 'z'] as const).forEach((a, k) => number('n' + a, `Normal ${a.toUpperCase()}`, undefined, n => (n as typeof node).normal?.[k] ?? 0, (n, v) => { const was = (n as typeof node).normal ?? [0, 0, 0], next = was.map((c, j) => j === k ? v : c) as [number, number, number]; return { ...(n as typeof node), normal: next }; }));
        else out.push(splitNormalComponentsField(scope?.doc, nodes, i) ?? { kind: 'choice', key: 'axis', label: 'Normal', options: AXIS_XYZ_OPTIONS, get: n => self<typeof node>(n).axis, set: (n, v) => replace(n, i, { ...self<typeof node>(n), axis: v as Axis }) });
        number('at', 'At', 'mm', (n, ctx) => ctx.num((n as typeof node).at), (n, v) => ({ ...(n as typeof node), at: v }));
      }
      break;
    case 'mounting-boss':
      number('outerDiameter', 'Outer Ø', 'mm', (n, ctx) => ctx.num((n as typeof node).outerDiameter), (n, outerDiameter) => ({ ...(n as typeof node), outerDiameter }));
      number('height', 'Height', 'mm', (n, ctx) => ctx.num((n as typeof node).height), (n, height) => ({ ...(n as typeof node), height }));
      number('holeDiameter', 'Pilot hole Ø', 'mm', (n, ctx) => ctx.num((n as typeof node).holeDiameter ?? 0), (n, holeDiameter) => ({ ...(n as typeof node), holeDiameter }));
      if (node.holeDiameter !== undefined) {
        number('holeDepth', 'Hole depth', 'mm', (n, ctx) => ctx.num((n as typeof node).holeDepth ?? (n as typeof node).height), (n, holeDepth) => ({ ...(n as typeof node), holeDepth }));
      }
      number('draft', 'Draft angle', '°', n => (n as typeof node).draft ?? 0, (n, draft) => ({ ...(n as typeof node), draft }));
      number('ribCount', 'Radial ribs', undefined, n => (n as typeof node).ribCount ?? 0, (n, ribCount) => ({ ...(n as typeof node), ribCount }), { min: 0, max: 12 });
      if ((node.ribCount ?? 0) > 0) {
        number('ribThickness', 'Rib thickness', 'mm', (n, ctx) => ctx.num((n as typeof node).ribThickness ?? 1.6), (n, ribThickness) => ({ ...(n as typeof node), ribThickness }));
        number('ribHeight', 'Rib height', 'mm', (n, ctx) => ctx.num((n as typeof node).ribHeight ?? (n as typeof node).height), (n, ribHeight) => ({ ...(n as typeof node), ribHeight }));
        number('ribLength', 'Rib length', 'mm', (n, ctx) => ctx.num((n as typeof node).ribLength ?? 5), (n, ribLength) => ({ ...(n as typeof node), ribLength }));
        number('ribAngle', 'Rib angle', '°', n => (n as typeof node).ribAngle ?? 0, (n, ribAngle) => ({ ...(n as typeof node), ribAngle }));
      }
      break;
    case 'lip-groove':
      out.push({
        kind: 'choice', key: 'mode', label: 'Type',
        options: LIP_GROOVE_MODE_OPTIONS,
        get: n => self<typeof node>(n).mode ?? 'lip',
        set: (n, v) => replace(n, i, { ...self<typeof node>(n), mode: v === 'groove' ? 'groove' : 'lip' }),
      });
      out.push({
        kind: 'choice', key: 'side', label: 'Side',
        options: INNER_OUTER_OPTIONS,
        get: n => self<typeof node>(n).side ?? 'inner',
        set: (n, v) => replace(n, i, { ...self<typeof node>(n), side: v === 'outer' ? 'outer' : 'inner' }),
      });
      number('lipHeight', 'Lip height', 'mm', (n, ctx) => ctx.num((n as typeof node).lipHeight), (n, lipHeight) => ({ ...(n as typeof node), lipHeight }));
      number('lipThickness', 'Lip thickness', 'mm', (n, ctx) => ctx.num((n as typeof node).lipThickness), (n, lipThickness) => ({ ...(n as typeof node), lipThickness }));
      number('clearance', 'Clearance', 'mm', (n, ctx) => ctx.num((n as typeof node).clearance ?? 0), (n, clearance) => ({ ...(n as typeof node), clearance }));
      break;
    case 'snap-fit':
      number('beamLength', 'Beam length', 'mm', (n, ctx) => ctx.num((n as typeof node).beamLength), (n, beamLength) => ({ ...(n as typeof node), beamLength }));
      number('width', 'Width', 'mm', (n, ctx) => ctx.num((n as typeof node).width), (n, width) => ({ ...(n as typeof node), width }));
      number('baseThickness', 'Base thickness', 'mm', (n, ctx) => ctx.num((n as typeof node).baseThickness), (n, baseThickness) => ({ ...(n as typeof node), baseThickness }));
      number('tipThickness', 'Tip thickness', 'mm', (n, ctx) => ctx.num((n as typeof node).tipThickness), (n, tipThickness) => ({ ...(n as typeof node), tipThickness }));
      number('hookUndercut', 'Hook undercut', 'mm', (n, ctx) => ctx.num((n as typeof node).hookUndercut), (n, hookUndercut) => ({ ...(n as typeof node), hookUndercut }));
      number('entryAngle', 'Entry angle', '°', n => (n as typeof node).entryAngle ?? 30, (n, entryAngle) => ({ ...(n as typeof node), entryAngle }));
      number('retentionAngle', 'Retention angle', '°', n => (n as typeof node).retentionAngle ?? 85, (n, retentionAngle) => ({ ...(n as typeof node), retentionAngle }));
      number('direction', 'Direction', '°', n => (n as typeof node).direction ?? 0, (n, direction) => ({ ...(n as typeof node), direction }));
      break;
    case 'vent':
      out.push({
        kind: 'choice', key: 'pattern', label: 'Pattern',
        options: VENT_PATTERN_OPTIONS,
        get: n => self<typeof node>(n).pattern,
        set: (n, v) => replace(n, i, { ...self<typeof node>(n), pattern: v === 'honeycomb' || v === 'radial' || v === 'grid' ? v : 'linear' }),
      });
      if (node.sketch === undefined) {
        number('width', 'Width', 'mm', (n, ctx) => ctx.num((n as typeof node).width ?? 40), (n, width) => ({ ...(n as typeof node), width }));
        if ((node.boundary ?? 'rectangle') === 'rectangle') {
          number('height', 'Height', 'mm', (n, ctx) => ctx.num((n as typeof node).height ?? 24), (n, height) => ({ ...(n as typeof node), height }));
        }
      }
      number('rimWidth', 'Rim width', 'mm', (n, ctx) => ctx.num((n as typeof node).rimWidth ?? 2), (n, rimWidth) => ({ ...(n as typeof node), rimWidth }));
      number('sparWidth', 'Spar width', 'mm', (n, ctx) => ctx.num((n as typeof node).sparWidth), (n, sparWidth) => ({ ...(n as typeof node), sparWidth }));
      number('slotWidth', 'Slot width', 'mm', (n, ctx) => ctx.num((n as typeof node).slotWidth), (n, slotWidth) => ({ ...(n as typeof node), slotWidth }));
      number('depth', 'Cut depth (0: through)', 'mm', (n, ctx) => (n as typeof node).depth !== undefined ? ctx.num((n as typeof node).depth!) : 0, (n, depth) => {
        const next = { ...(n as typeof node) };
        if (depth > 0) next.depth = depth;
        else delete next.depth;
        return next;
      });
      if (node.pattern === 'radial') {
        number('spokeCount', 'Radial spars', undefined, n => (n as typeof node).spokeCount ?? 6, (n, spokeCount) => ({ ...(n as typeof node), spokeCount }), { min: 3, max: 16 });
      }
      number('angle', 'Angle', '°', n => (n as typeof node).angle ?? 0, (n, angle) => ({ ...(n as typeof node), angle }));
      break;
    case 'web':
      out.push({
        kind: 'choice', key: 'pattern', label: 'Pattern',
        options: WEB_PATTERN_OPTIONS,
        get: n => self<typeof node>(n).pattern,
        set: (n, v) => replace(n, i, { ...self<typeof node>(n), pattern: v === 'cross' || v === 'diagonal' || v === 'radial' ? v : 'grid' }),
      });
      if (node.pattern === 'grid') {
        number('rows', 'Rows', undefined, n => (n as typeof node).rows ?? 2, (n, rows) => ({ ...(n as typeof node), rows: Math.round(rows) }), { min: 0, max: 12 });
        number('columns', 'Columns', undefined, n => (n as typeof node).columns ?? 2, (n, columns) => ({ ...(n as typeof node), columns: Math.round(columns) }), { min: 0, max: 12 });
      }
      if (node.pattern === 'radial') {
        number('spokeCount', 'Spokes', undefined, n => (n as typeof node).spokeCount ?? 6, (n, spokeCount) => ({ ...(n as typeof node), spokeCount: Math.round(spokeCount) }), { min: 3, max: 16 });
      }
      number('ribThickness', 'Rib thickness', 'mm', (n, ctx) => ctx.num((n as typeof node).ribThickness), (n, ribThickness) => ({ ...(n as typeof node), ribThickness }));
      number('height', 'Height', 'mm', (n, ctx) => ctx.num((n as typeof node).height), (n, height) => ({ ...(n as typeof node), height }));
      number('draft', 'Draft angle', '°', n => (n as typeof node).draft ?? 0, (n, draft) => {
        const next = { ...(n as typeof node) };
        if (draft > 0) next.draft = draft;
        else delete next.draft;
        return next;
      }, { min: 0, max: 15 });
      number('margin', 'Wall inset', 'mm', (n, ctx) => (n as typeof node).margin !== undefined ? ctx.num((n as typeof node).margin!) : 0, (n, margin) => {
        const next = { ...(n as typeof node) };
        if (margin > 0) next.margin = margin;
        else delete next.margin;
        return next;
      });
      number('angle', 'Angle', '°', n => (n as typeof node).angle ?? 0, (n, angle) => ({ ...(n as typeof node), angle }));
      break;
    case 'plastic-rest':
      out.push({
        kind: 'choice', key: 'mode', label: 'Mode',
        options: PLASTIC_REST_MODE_OPTIONS,
        get: n => self<typeof node>(n).mode ?? 'raised',
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const mode = v === 'recessed' || v === 'stepped' ? v : 'raised';
          return replace(n, i, {
            ...cur,
            mode,
            ...(mode === 'stepped' ? { rimWidth: cur.rimWidth ?? 2, recessDepth: cur.recessDepth ?? 1.5 } : {}),
          });
        },
      });
      out.push({
        kind: 'choice', key: 'shape', label: 'Shape',
        options: PLASTIC_REST_SHAPE_OPTIONS,
        get: n => self<typeof node>(n).shape ?? 'rectangle',
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const shape = v === 'stadium' || v === 'circle' ? v : 'rectangle';
          return replace(n, i, {
            ...cur,
            shape,
            ...(shape !== 'circle' && cur.length === undefined ? { length: cur.width } : {}),
          });
        },
      });
      number('width', 'Width / Ø', 'mm', (n, ctx) => ctx.num((n as typeof node).width), (n, width) => ({ ...(n as typeof node), width }));
      if ((node.shape ?? 'rectangle') !== 'circle') {
        number('length', 'Length', 'mm', (n, ctx) => ctx.num((n as typeof node).length ?? (n as typeof node).width), (n, length) => ({ ...(n as typeof node), length }));
      }
      number('height', 'Height / depth', 'mm', (n, ctx) => ctx.num((n as typeof node).height), (n, height) => ({ ...(n as typeof node), height }));
      if ((node.shape ?? 'rectangle') === 'rectangle') {
        number('cornerRadius', 'Corner radius', 'mm', (n, ctx) => (n as typeof node).cornerRadius !== undefined ? ctx.num((n as typeof node).cornerRadius!) : 0, (n, cornerRadius) => {
          const next = { ...(n as typeof node) };
          if (cornerRadius > 0) next.cornerRadius = cornerRadius;
          else delete next.cornerRadius;
          return next;
        });
      }
      number('draft', 'Draft angle', '°', n => (n as typeof node).draft ?? 0, (n, draft) => {
        const next = { ...(n as typeof node) };
        if (draft > 0) next.draft = draft;
        else delete next.draft;
        return next;
      }, { min: 0, max: 25 });
      if (node.mode === 'stepped') {
        number('rimWidth', 'Rim width', 'mm', (n, ctx) => ctx.num((n as typeof node).rimWidth ?? 2), (n, rimWidth) => ({ ...(n as typeof node), rimWidth }));
        number('recessDepth', 'Seat depth', 'mm', (n, ctx) => ctx.num((n as typeof node).recessDepth ?? 1.5), (n, recessDepth) => ({ ...(n as typeof node), recessDepth }));
      }
      number('angle', 'Rotation', '°', n => (n as typeof node).angle ?? 0, (n, angle) => ({ ...(n as typeof node), angle }));
      number('centerU', 'Centre U', 'mm', (n, ctx) => ctx.num((n as typeof node).center[0]), (n, u) => ({ ...(n as typeof node), center: [u, (n as typeof node).center[1]] }));
      number('centerV', 'Centre V', 'mm', (n, ctx) => ctx.num((n as typeof node).center[1]), (n, v) => ({ ...(n as typeof node), center: [(n as typeof node).center[0], v] }));
      break;
    case 'living-hinge':
      out.push({
        kind: 'choice', key: 'pattern', label: 'Pattern',
        options: LIVING_HINGE_PATTERN_OPTIONS,
        get: n => self<typeof node>(n).pattern ?? 'staggered',
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const pattern = v === 'straight' || v === 'lattice' ? v : 'staggered';
          return replace(n, i, { ...cur, pattern });
        },
      });
      number('hingeLength', 'Bend length', 'mm', (n, ctx) => ctx.num((n as typeof node).hingeLength), (n, hingeLength) => ({ ...(n as typeof node), hingeLength }));
      number('hingeWidth', 'Zone width', 'mm', (n, ctx) => ctx.num((n as typeof node).hingeWidth), (n, hingeWidth) => ({ ...(n as typeof node), hingeWidth }));
      number('slitWidth', 'Slit kerf', 'mm', (n, ctx) => ctx.num((n as typeof node).slitWidth), (n, slitWidth) => ({ ...(n as typeof node), slitWidth }));
      number('slitPitch', 'Slit pitch', 'mm', (n, ctx) => ctx.num((n as typeof node).slitPitch), (n, slitPitch) => ({ ...(n as typeof node), slitPitch }));
      number('bridgeWidth', 'Bridge width', 'mm', (n, ctx) => ctx.num((n as typeof node).bridgeWidth), (n, bridgeWidth) => ({ ...(n as typeof node), bridgeWidth }));
      number('depth', 'Depth (0 = through)', 'mm', (n, ctx) => (n as typeof node).depth !== undefined ? ctx.num((n as typeof node).depth!) : 0, (n, depth) => {
        const next = { ...(n as typeof node) };
        if (depth > 0) next.depth = depth;
        else delete next.depth;
        return next;
      });
      number('angle', 'Rotation', '°', n => (n as typeof node).angle ?? 0, (n, angle) => ({ ...(n as typeof node), angle }));
      number('centerU', 'Centre U', 'mm', (n, ctx) => ctx.num((n as typeof node).center[0]), (n, u) => ({ ...(n as typeof node), center: [u, (n as typeof node).center[1]] }));
      number('centerV', 'Centre V', 'mm', (n, ctx) => ctx.num((n as typeof node).center[1]), (n, v) => ({ ...(n as typeof node), center: [(n as typeof node).center[0], v] }));
      break;
    case 'snap-groove':
      out.push({
        kind: 'choice', key: 'style', label: 'Style',
        options: SNAP_GROOVE_STYLE_OPTIONS,
        get: n => self<typeof node>(n).style ?? 'pocket',
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const style = v === 'window' || v === 'loop' ? v : 'pocket';
          return replace(n, i, { ...cur, style });
        },
      });
      number('width', 'Width', 'mm', (n, ctx) => ctx.num((n as typeof node).width), (n, width) => ({ ...(n as typeof node), width }));
      number('height', 'Length', 'mm', (n, ctx) => ctx.num((n as typeof node).height), (n, height) => ({ ...(n as typeof node), height }));
      if (node.style !== 'window') {
        number('depth', 'Depth / clearance', 'mm', (n, ctx) => ctx.num((n as typeof node).depth ?? 2.5), (n, depth) => ({ ...(n as typeof node), depth }));
      }
      if (node.style === 'loop') {
        number('wallThickness', 'Loop thickness', 'mm', (n, ctx) => ctx.num((n as typeof node).wallThickness ?? 2), (n, wallThickness) => ({ ...(n as typeof node), wallThickness }));
      } else {
        number('leadIn', 'Entry lead-in', 'mm', (n, ctx) => ctx.num((n as typeof node).leadIn ?? 1.5), (n, leadIn) => ({ ...(n as typeof node), leadIn }));
      }
      number('angle', 'Rotation', '°', n => (n as typeof node).angle ?? 0, (n, angle) => ({ ...(n as typeof node), angle }));
      number('centerU', 'Centre U', 'mm', (n, ctx) => ctx.num((n as typeof node).center[0]), (n, u) => ({ ...(n as typeof node), center: [u, (n as typeof node).center[1]] }));
      number('centerV', 'Centre V', 'mm', (n, ctx) => ctx.num((n as typeof node).center[1]), (n, v) => ({ ...(n as typeof node), center: [(n as typeof node).center[0], v] }));
      break;
    case 'keyhole-slot':
      out.push({
        kind: 'choice', key: 'style', label: 'Style',
        options: KEYHOLE_SLOT_STYLE_OPTIONS,
        get: n => self<typeof node>(n).style ?? 'through',
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const style = v === 'stepped' ? 'stepped' : 'through';
          return replace(n, i, { ...cur, style, ...(style === 'stepped' && cur.ledgeThickness === undefined ? { ledgeThickness: 2 } : {}) });
        },
      });
      number('headDiameter', 'Entry head Ø', 'mm', (n, ctx) => ctx.num((n as typeof node).headDiameter), (n, headDiameter) => ({ ...(n as typeof node), headDiameter }));
      number('neckWidth', 'Neck width', 'mm', (n, ctx) => ctx.num((n as typeof node).neckWidth), (n, neckWidth) => ({ ...(n as typeof node), neckWidth }));
      number('slotLength', 'Slot length', 'mm', (n, ctx) => ctx.num((n as typeof node).slotLength), (n, slotLength) => ({ ...(n as typeof node), slotLength }));
      if (node.style === 'stepped') {
        number('ledgeThickness', 'Locking ledge', 'mm', (n, ctx) => ctx.num((n as typeof node).ledgeThickness ?? 2), (n, ledgeThickness) => ({ ...(n as typeof node), ledgeThickness }));
      }
      number('depth', 'Depth (0 = through)', 'mm', (n, ctx) => (n as typeof node).depth !== undefined ? ctx.num((n as typeof node).depth!) : 0, (n, depth) => {
        const next = { ...(n as typeof node) };
        if (depth > 0) next.depth = depth;
        else delete next.depth;
        return next;
      });
      number('angle', 'Direction', '°', n => (n as typeof node).angle ?? 0, (n, angle) => ({ ...(n as typeof node), angle }));
      number('centerU', 'Entry U', 'mm', (n, ctx) => ctx.num((n as typeof node).center[0]), (n, u) => ({ ...(n as typeof node), center: [u, (n as typeof node).center[1]] }));
      number('centerV', 'Entry V', 'mm', (n, ctx) => ctx.num((n as typeof node).center[1]), (n, v) => ({ ...(n as typeof node), center: [(n as typeof node).center[0], v] }));
      break;
    case 'captive-nut-slot':
      out.push({
        kind: 'choice', key: 'entry', label: 'Entry',
        options: CAPTIVE_NUT_ENTRY_OPTIONS,
        get: n => self<typeof node>(n).entry ?? 'top',
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const entry = v === 'side' ? 'side' : 'top';
          return replace(n, i, {
            ...cur,
            entry,
            ...(entry === 'side'
              ? {
                  ...(cur.seatDepth === undefined ? { seatDepth: 2.0 } : {}),
                  ...(cur.slotLength === undefined ? { slotLength: 18 } : {}),
                }
              : {}),
          });
        },
      });
      number('acrossFlats', 'Nut across flats', 'mm', (n, ctx) => ctx.num((n as typeof node).acrossFlats), (n, acrossFlats) => ({ ...(n as typeof node), acrossFlats }));
      number('nutDepth', 'Nut depth', 'mm', (n, ctx) => ctx.num((n as typeof node).nutDepth), (n, nutDepth) => ({ ...(n as typeof node), nutDepth }));
      number('boltDiameter', 'Bolt bore Ø (0: none)', 'mm', (n, ctx) => ctx.num((n as typeof node).boltDiameter ?? 0), (n, boltDiameter) => ({ ...(n as typeof node), boltDiameter }));
      if (node.entry === 'side') {
        number('seatDepth', 'Retaining roof', 'mm', (n, ctx) => ctx.num((n as typeof node).seatDepth ?? 2.0), (n, seatDepth) => ({ ...(n as typeof node), seatDepth }));
        number('slotLength', 'Slide length', 'mm', (n, ctx) => ctx.num((n as typeof node).slotLength ?? 18), (n, slotLength) => ({ ...(n as typeof node), slotLength }));
      }
      number('depth', 'Bore depth (0 = through)', 'mm', (n, ctx) => (n as typeof node).depth !== undefined ? ctx.num((n as typeof node).depth!) : 0, (n, depth) => {
        const next = { ...(n as typeof node) };
        if (depth > 0) next.depth = depth;
        else delete next.depth;
        return next;
      });
      number('angle', 'Direction', '°', n => (n as typeof node).angle ?? 0, (n, angle) => ({ ...(n as typeof node), angle }));
      number('centerU', 'Centre U', 'mm', (n, ctx) => ctx.num((n as typeof node).center[0]), (n, u) => ({ ...(n as typeof node), center: [u, (n as typeof node).center[1]] }));
      number('centerV', 'Centre V', 'mm', (n, ctx) => ctx.num((n as typeof node).center[1]), (n, v) => ({ ...(n as typeof node), center: [(n as typeof node).center[0], v] }));
      break;
    case 'panel-cutout':
      out.push({
        kind: 'choice', key: 'style', label: 'Style',
        options: PANEL_CUTOUT_STYLE_OPTIONS,
        get: n => self<typeof node>(n).style ?? 'double-d',
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const style = v === 'd-flat' ? 'd-flat' : v === 'keyed' ? 'keyed' : 'double-d';
          const dia = dimNumber(cur.diameter, parameters);
          return replace(n, i, {
            ...cur,
            style,
            ...(style !== 'keyed' && cur.flatSpan === undefined ? { flatSpan: Math.round(dia * 0.85 * 10) / 10 } : {}),
            ...(style === 'keyed'
              ? {
                  ...(cur.keyWidth === undefined ? { keyWidth: 3.2 } : {}),
                  ...(cur.keyDepth === undefined ? { keyDepth: 1.8 } : {}),
                }
              : {}),
          });
        },
      });
      number('diameter', 'Bore Ø', 'mm', (n, ctx) => ctx.num((n as typeof node).diameter), (n, diameter) => ({ ...(n as typeof node), diameter }));
      if ((node.style ?? 'double-d') !== 'keyed') {
        number('flatSpan', node.style === 'd-flat' ? 'Flat to arc span' : 'Across flats', 'mm', (n, ctx) => ctx.num((n as typeof node).flatSpan ?? ctx.num((n as typeof node).diameter) * 0.85), (n, flatSpan) => ({ ...(n as typeof node), flatSpan }));
      } else {
        number('keyWidth', 'Keyway width', 'mm', (n, ctx) => ctx.num((n as typeof node).keyWidth ?? 3.2), (n, keyWidth) => ({ ...(n as typeof node), keyWidth }));
        number('keyDepth', 'Keyway depth', 'mm', (n, ctx) => ctx.num((n as typeof node).keyDepth ?? 1.8), (n, keyDepth) => ({ ...(n as typeof node), keyDepth }));
      }
      number('mountHoleDiameter', 'Mount holes Ø (0: none)', 'mm', (n, ctx) => ctx.num((n as typeof node).mountHoleDiameter ?? 0), (n, mountHoleDiameter) => {
        const cur = n as typeof node;
        if (mountHoleDiameter > 0) return { ...cur, mountHoleDiameter, mountHoleSpacing: cur.mountHoleSpacing ?? Math.round((dimNumber(cur.diameter, parameters) + 10) * 10) / 10 };
        const next = { ...cur, mountHoleDiameter: 0 };
        delete next.mountHoleSpacing;
        return next;
      });
      if ((node.mountHoleDiameter !== undefined ? dimNumber(node.mountHoleDiameter, parameters) : 0) > 0) {
        number('mountHoleSpacing', 'Mount hole spacing', 'mm', (n, ctx) => ctx.num((n as typeof node).mountHoleSpacing ?? ctx.num((n as typeof node).diameter) + 10), (n, mountHoleSpacing) => ({ ...(n as typeof node), mountHoleSpacing }));
      }
      number('depth', 'Cut depth (0 = through)', 'mm', (n, ctx) => (n as typeof node).depth !== undefined ? ctx.num((n as typeof node).depth!) : 0, (n, depth) => {
        const next = { ...(n as typeof node) };
        if (depth > 0) next.depth = depth;
        else delete next.depth;
        return next;
      });
      number('angle', 'Rotation', '°', n => (n as typeof node).angle ?? 0, (n, angle) => ({ ...(n as typeof node), angle }));
      number('centerU', 'Centre U', 'mm', (n, ctx) => ctx.num((n as typeof node).center[0]), (n, u) => ({ ...(n as typeof node), center: [u, (n as typeof node).center[1]] }));
      number('centerV', 'Centre V', 'mm', (n, ctx) => ctx.num((n as typeof node).center[1]), (n, v) => ({ ...(n as typeof node), center: [(n as typeof node).center[0], v] }));
      break;
    case 'cable-grommet':
      out.push({
        kind: 'choice', key: 'style', label: 'Style',
        options: CABLE_GROMMET_STYLE_OPTIONS,
        get: n => self<typeof node>(n).style ?? 'round',
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const style = v === 'slot' ? 'slot' : v === 'twin' ? 'twin' : 'round';
          const bore = dimNumber(cur.boreDiameter, parameters);
          return replace(n, i, {
            ...cur,
            style,
            ...(style !== 'round' && cur.span === undefined ? { span: style === 'slot' ? Math.round(bore * 2.2) : Math.round(bore + 6) } : {}),
          });
        },
      });
      number('boreDiameter', 'Cable bore Ø', 'mm', (n, ctx) => ctx.num((n as typeof node).boreDiameter), (n, boreDiameter) => ({ ...(n as typeof node), boreDiameter }));
      if ((node.style ?? 'round') !== 'round') {
        number('span', node.style === 'slot' ? 'Slot length' : 'Twin pitch', 'mm', (n, ctx) => ctx.num((n as typeof node).span ?? (node.style === 'slot' ? ctx.num((n as typeof node).boreDiameter) * 2.2 : ctx.num((n as typeof node).boreDiameter) + 6)), (n, span) => ({ ...(n as typeof node), span }));
      }
      number('flangeDepth', 'Recess flange depth (0: none)', 'mm', (n, ctx) => ctx.num((n as typeof node).flangeDepth ?? 0), (n, flangeDepth) => {
        const cur = n as typeof node;
        if (flangeDepth > 0) return { ...cur, flangeDepth, flangeDiameter: cur.flangeDiameter ?? Math.round((dimNumber(cur.boreDiameter, parameters) + 10) * 10) / 10 };
        const next = { ...cur, flangeDepth: 0 };
        delete next.flangeDiameter;
        return next;
      });
      if ((node.flangeDepth !== undefined ? dimNumber(node.flangeDepth, parameters) : 0) > 0) {
        number('flangeDiameter', 'Recess flange Ø', 'mm', (n, ctx) => ctx.num((n as typeof node).flangeDiameter ?? ctx.num((n as typeof node).boreDiameter) + 10), (n, flangeDiameter) => ({ ...(n as typeof node), flangeDiameter }));
      }
      number('collarHeight', 'Anti-chafe collar height (0: none)', 'mm', (n, ctx) => ctx.num((n as typeof node).collarHeight ?? 0), (n, collarHeight) => {
        const cur = n as typeof node;
        if (collarHeight > 0) return { ...cur, collarHeight, collarWall: cur.collarWall ?? 2.2 };
        return { ...cur, collarHeight: 0 };
      });
      if ((node.collarHeight !== undefined ? dimNumber(node.collarHeight, parameters) : 0) > 0) {
        number('collarWall', 'Collar wall thickness', 'mm', (n, ctx) => ctx.num((n as typeof node).collarWall ?? 2.2), (n, collarWall) => ({ ...(n as typeof node), collarWall }));
      }
      number('depth', 'Cut depth (0 = through)', 'mm', (n, ctx) => (n as typeof node).depth !== undefined ? ctx.num((n as typeof node).depth!) : 0, (n, depth) => {
        const next = { ...(n as typeof node) };
        if (depth > 0) next.depth = depth;
        else delete next.depth;
        return next;
      });
      number('angle', 'Rotation', '°', n => (n as typeof node).angle ?? 0, (n, angle) => ({ ...(n as typeof node), angle }));
      number('centerU', 'Centre U', 'mm', (n, ctx) => ctx.num((n as typeof node).center[0]), (n, u) => ({ ...(n as typeof node), center: [u, (n as typeof node).center[1]] }));
      number('centerV', 'Centre V', 'mm', (n, ctx) => ctx.num((n as typeof node).center[1]), (n, v) => ({ ...(n as typeof node), center: [(n as typeof node).center[0], v] }));
      break;
    case 'cell-grid':
      out.push({
        kind: 'choice', key: 'mode', label: 'Mode',
        options: CELL_GRID_MODE_OPTIONS,
        get: n => self<typeof node>(n).mode,
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const nextMode = v === 'cut' ? 'cut' : 'raised';
          const next: typeof node = { ...cur, mode: nextMode };
          if (nextMode === 'raised') {
            delete next.through;
            if (next.depth === undefined) next.depth = 1.2;
          }
          return replace(n, i, next);
        },
      });
      out.push({
        kind: 'choice', key: 'cellShape', label: 'Cell shape',
        options: node.cellSketch !== undefined
          ? CELL_GRID_SHAPE_OPTIONS
          : CELL_GRID_SHAPE_OPTIONS.filter(o => o.value !== 'sketch'),
        get: n => self<typeof node>(n).cellShape,
        set: (n, v) => replace(n, i, {
          ...self<typeof node>(n),
          cellShape: v === 'hex' || v === 'square' || v === 'circle' || v === 'sketch' ? v : 'diamond',
        }),
      });
      if (node.cellShape !== 'sketch' && node.cellSize !== undefined) {
        number('cellSize', 'Cell size', 'mm', (n, ctx) => ctx.num((n as typeof node).cellSize ?? 3.5), (n, cellSize) => ({ ...(n as typeof node), cellSize }));
      }
      if (node.web !== undefined || node.wallWidth !== undefined || node.ribWidth !== undefined || (node.cellShape !== 'sketch' && node.cellSize === undefined)) {
        const wallKey = node.web !== undefined ? 'web' : (node.ribWidth !== undefined && node.wallWidth === undefined ? 'ribWidth' : 'wallWidth');
        number(
          wallKey,
          node.web !== undefined ? 'Min web' : 'Wall width',
          'mm',
          (n, ctx) => ctx.num((n as typeof node).web ?? (n as typeof node).wallWidth ?? (n as typeof node).ribWidth ?? 1.5),
          (n, w) => {
            const cur = n as typeof node;
            if (cur.web !== undefined) return { ...cur, web: w };
            return cur.ribWidth !== undefined && cur.wallWidth === undefined ? { ...cur, ribWidth: w } : { ...cur, wallWidth: w };
          },
        );
      }
      if (node.pitch !== undefined) {
        number('pitch', 'Pitch', 'mm', (n, ctx) => ctx.num((n as typeof node).pitch ?? 5), (n, pitch) => ({ ...(n as typeof node), pitch }));
      }
      if (node.pitchX !== undefined || node.cellShape === 'sketch') {
        number('pitchX', 'Pitch X', 'mm', (n, ctx) => ctx.num((n as typeof node).pitchX ?? (n as typeof node).pitch ?? 10), (n, pitchX) => ({ ...(n as typeof node), pitchX }));
      }
      if (node.pitchY !== undefined || node.cellShape === 'sketch') {
        number('pitchY', 'Pitch Y', 'mm', (n, ctx) => ctx.num((n as typeof node).pitchY ?? (n as typeof node).pitch ?? 10), (n, pitchY) => ({ ...(n as typeof node), pitchY }));
      }
      if (node.stagger !== undefined || node.cellShape === 'sketch') {
        number('stagger', 'Row stagger', undefined, n => (n as typeof node).stagger ?? 0, (n, stagger) => ({ ...(n as typeof node), stagger }));
      }
      if (node.cellAngle !== undefined || node.cellShape === 'sketch') {
        number('cellAngle', 'Cell angle', '°', n => (n as typeof node).cellAngle ?? 0, (n, cellAngle) => ({ ...(n as typeof node), cellAngle }));
      }
      if (node.flip !== undefined || node.cellShape === 'sketch') {
        out.push({
          kind: 'choice', key: 'flip', label: 'Alternating mirror',
          options: CELL_GRID_FLIP_OPTIONS,
          get: n => String(Boolean(self<typeof node>(n).flip)),
          set: (n, v) => replace(n, i, { ...self<typeof node>(n), flip: v === 'true' }),
        });
      }
      out.push({
        kind: 'choice', key: 'clip', label: 'Boundary clip',
        options: CELL_GRID_CLIP_OPTIONS,
        get: n => self<typeof node>(n).clip ?? 'whole',
        set: (n, v) => replace(n, i, { ...self<typeof node>(n), clip: v === 'free' ? 'free' : 'whole' }),
      });
      if (node.mode === 'cut') {
        out.push({
          kind: 'choice', key: 'through', label: 'Through cut',
          options: CELL_GRID_THROUGH_OPTIONS,
          get: n => String(Boolean(self<typeof node>(n).through)),
          set: (n, v) => {
            const cur = self<typeof node>(n);
            const next: typeof node = { ...cur };
            if (v === 'true') {
              next.through = true;
            } else {
              delete next.through;
              if (next.depth === undefined) next.depth = 1.2;
            }
            return replace(n, i, next);
          },
        });
      }
      if (!node.through) {
        number('depth', node.mode === 'cut' ? 'Cut depth' : 'Height', 'mm', (n, ctx) => ctx.num((n as typeof node).depth ?? 1.2), (n, depth) => ({ ...(n as typeof node), depth }));
      }
      number('draft', 'Draft', '°', n => (n as typeof node).draft ?? 0, (n, draft) => ({ ...(n as typeof node), draft }));
      number('margin', 'Margin', 'mm', (n, ctx) => ctx.num((n as typeof node).margin ?? 0), (n, margin) => ({ ...(n as typeof node), margin }));
      number('angle', 'Angle', '°', n => (n as typeof node).angle ?? 0, (n, angle) => ({ ...(n as typeof node), angle }));
      if (node.sketch === undefined && (node.boundary !== undefined || node.width !== undefined || node.height !== undefined)) {
        number('width', 'Width', 'mm', (n, ctx) => ctx.num((n as typeof node).width ?? 30), (n, width) => ({ ...(n as typeof node), width }));
        if ((node.boundary ?? 'rectangle') === 'rectangle') {
          number('height', 'Height', 'mm', (n, ctx) => ctx.num((n as typeof node).height ?? 30), (n, height) => ({ ...(n as typeof node), height }));
        }
      }
      break;
    default:
      return undefined;
  }
  return out;
}
