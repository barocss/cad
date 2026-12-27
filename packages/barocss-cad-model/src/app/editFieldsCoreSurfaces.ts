// Core feature-editor fields for freeform surfaces, SubD cages, and point clouds.
import { type ModelNode } from '../doc/types';
import { makeNumberAdder, replace, type EditScope, type Nodes, type RawEditField } from './editFieldContext';

const CONTINUITY_C0_G1_OPTIONS = [{ value: 'C0', label: 'C0 (position)' }, { value: 'G1', label: 'G1 (tangent)' }] as const;
const SURFACE_EXTENT_OPTIONS = [
  { value: 'one', label: 'One side' },
  { value: 'symmetric', label: 'Symmetric' },
  { value: 'two', label: 'Two sides' },
] as const;
const SURFACE_NORMAL_FLIP_OPTIONS = [{ value: 'normal', label: 'Along normal' }, { value: 'flip', label: 'Flipped' }] as const;
const SURFACE_REVOLVE_FLIP_OPTIONS = [{ value: 'normal', label: 'Counter-clockwise' }, { value: 'flip', label: 'Clockwise (flipped)' }] as const;
const RAIL_REVOLVE_SCALE_OPTIONS = [{ value: 'radial-proportional', label: 'Radial proportional' }, { value: 'rigid-offset', label: 'Rigid offset' }] as const;
const RAIL_REVOLVE_CAP_OPTIONS = [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No (open)' }] as const;
const RAIL_REVOLVE_SOLID_OPTIONS = [{ value: 'yes', label: 'Solid body' }, { value: 'no', label: 'Sheet surface' }] as const;
const SURFACE_LOFT_TRANSITION_OPTIONS = [{ value: 'ruled', label: 'Ruled (linear)' }, { value: 'smooth', label: 'Smooth (cubic)' }] as const;
const SURFACE_LOFT_CLOSED_OPTIONS = [{ value: 'open', label: 'Open' }, { value: 'closed', label: 'Closed ring' }] as const;
const SURFACE_SWEEP_ORIENTATION_OPTIONS = [
  { value: 'perpendicular', label: 'Perpendicular (follow path)' },
  { value: 'parallel', label: 'Parallel (keep angle)' },
] as const;
const OFFSET_SURFACE_FLIP_OPTIONS = [{ value: 'normal', label: 'Outward normal' }, { value: 'flip', label: 'Flipped (inward)' }] as const;
const RULED_SURFACE_DIR_OPTIONS = [
  { value: 'normal', label: 'Normal' },
  { value: 'tangent', label: 'Tangent' },
  { value: 'direction', label: 'Direction vector' },
] as const;
const RULED_CORNER_OPTIONS = [{ value: 'miter', label: 'Miter' }, { value: 'split', label: 'Split' }] as const;
const NO_YES_OPTIONS = [{ value: 'no', label: 'No' }, { value: 'yes', label: 'Yes' }] as const;
const TRIM_KEEP_SIDE_OPTIONS = [
  { value: 'positive', label: 'Positive (+normal)' },
  { value: 'negative', label: 'Negative (-normal)' },
  { value: 'outside', label: 'Outside tool' },
  { value: 'inside', label: 'Inside tool' },
  { value: 'both', label: 'Keep both split regions' },
] as const;
const EXTEND_SURFACE_MODE_OPTIONS = [{ value: 'natural', label: 'Natural (G2 curved)' }, { value: 'linear', label: 'Linear (G1 tangent)' }] as const;
const EXTEND_SURFACE_SIDE_OPTIONS = [
  { value: 'u-max', label: 'U max' },
  { value: 'u-min', label: 'U min' },
  { value: 'v-max', label: 'V max' },
  { value: 'v-min', label: 'V min' },
] as const;
const CAP_SURFACE_MODE_OPTIONS = [{ value: 'solid', label: 'Solid (close volume)' }, { value: 'sheet', label: 'Sheet (keep surface)' }] as const;
const UNTRIM_SURFACE_MODE_OPTIONS = [{ value: 'internal', label: 'Internal holes' }, { value: 'all', label: 'All edges (full surface)' }] as const;
const BLEND_SURFACE_CONTINUITY_OPTIONS = [
  { value: 'g1', label: 'G1 Tangent' },
  { value: 'g2', label: 'G2 Curvature' },
  { value: 'g0', label: 'G0 Position' },
] as const;
const NETWORK_SURFACE_MODE_OPTIONS = [{ value: 'smooth', label: 'Smooth (G2)' }, { value: 'ruled', label: 'Ruled (C0)' }] as const;
const BLEND_SURFACE_TOGGLE_OPTIONS = [{ value: 'no', label: 'No' }, { value: 'yes', label: 'Yes' }] as const;
const SUBD_STEPS_OPTIONS = [
  { value: '1', label: '1 step (standard)' },
  { value: '2', label: '2 steps (finer G1 caps)' },
  { value: '3', label: '3 steps (ultra-fine G1 caps)' },
] as const;
const POINT_CLOUD_COLORMAP_OPTIONS = [
  { value: 'turbo', label: 'Turbo' },
  { value: 'viridis', label: 'Viridis' },
  { value: 'coolwarm', label: 'Cool-Warm' },
  { value: 'grayscale', label: 'Grayscale' },
] as const;

export function editFieldsCoreSurfaces(
  nodes: Nodes,
  i: number,
  scope: EditScope | undefined,
  parameters: Record<string, number>,
): RawEditField[] | undefined {
  const node = nodes[i], out: RawEditField[] = [];
  if (!node) return out;
  const self = <T extends ModelNode>(n: Nodes) => n[i] as T;
  const number = makeNumberAdder(i, out);
  void scope;
  void parameters;
  switch (node.kind) {
    case 'surface-patch':
      out.push({
        kind: 'choice',
        key: 'continuity',
        label: 'Continuity',
        options: CONTINUITY_C0_G1_OPTIONS,
        get: n => self<typeof node>(n).continuity ?? 'C0',
        set: (n, v) => replace(n, i, { ...self<typeof node>(n), continuity: v === 'G1' ? 'G1' : 'C0' }),
      });
      number('bulge', 'Bulge', undefined, n => (n as typeof node).bulge ?? 0, (n, bulge) => ({ ...(n as typeof node), bulge }));
      break;
    case 'surface-extrude':
      number('distance', 'Distance', 'mm', (n, ctx) => ctx.num((n as typeof node).distance), (n, distance) => ({ ...(n as typeof node), distance }));
      out.push({
        kind: 'choice',
        key: 'direction',
        label: 'Extent',
        options: SURFACE_EXTENT_OPTIONS,
        get: n => self<typeof node>(n).direction ?? 'one',
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (v === 'one') {
            delete next.direction;
            delete next.distance2;
          } else if (v === 'symmetric') {
            next.direction = 'symmetric';
            delete next.distance2;
            delete next.flip;
          } else {
            next.direction = 'two';
            next.distance2 ??= cur.distance;
            delete next.flip;
          }
          return replace(n, i, next);
        },
      });
      if (node.direction === 'two') {
        number('distance2', 'Second side', 'mm', (n, ctx) => ctx.num((n as typeof node).distance2 ?? (n as typeof node).distance), (n, distance2) => ({ ...(n as typeof node), distance2 }));
      }
      number('draftAngle', 'Draft angle', '°', n => (n as typeof node).draftAngle ?? 0, (n, draftAngle) => ({ ...(n as typeof node), draftAngle }));
      if (!node.direction || node.direction === 'one') {
        out.push({
          kind: 'choice',
          key: 'flip',
          label: 'Direction',
          options: SURFACE_NORMAL_FLIP_OPTIONS,
          get: n => (self<typeof node>(n).flip ? 'flip' : 'normal'),
          set: (n, v) => {
            const cur = self<typeof node>(n);
            const next = { ...cur };
            if (v === 'flip') next.flip = true;
            else delete next.flip;
            return replace(n, i, next);
          },
        });
      }
      break;
    case 'surface-revolve':
      number('angle', 'Angle', '°', n => (n as typeof node).angle ?? 360, (n, angle) => ({ ...(n as typeof node), angle }));
      out.push({
        kind: 'choice',
        key: 'direction',
        label: 'Extent',
        options: SURFACE_EXTENT_OPTIONS,
        get: n => self<typeof node>(n).direction ?? 'one',
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (v === 'one') {
            delete next.direction;
            delete next.angle2;
          } else if (v === 'symmetric') {
            next.direction = 'symmetric';
            delete next.angle2;
            delete next.flip;
          } else {
            next.direction = 'two';
            const a1 = Math.min(270, cur.angle ?? 180);
            next.angle = a1;
            next.angle2 ??= Math.min(90, 360 - a1);
            delete next.flip;
          }
          return replace(n, i, next);
        },
      });
      if (node.direction === 'two') {
        number('angle2', 'Second side', '°', n => (n as typeof node).angle2 ?? 90, (n, angle2) => ({ ...(n as typeof node), angle2 }));
      }
      if (!node.direction || node.direction === 'one') {
        out.push({
          kind: 'choice',
          key: 'flip',
          label: 'Direction',
          options: SURFACE_REVOLVE_FLIP_OPTIONS,
          get: n => (self<typeof node>(n).flip ? 'flip' : 'normal'),
          set: (n, v) => {
            const cur = self<typeof node>(n);
            const next = { ...cur };
            if (v === 'flip') next.flip = true;
            else delete next.flip;
            return replace(n, i, next);
          },
        });
      }
      break;
    case 'rail-revolve':
      out.push({
        kind: 'choice',
        key: 'scaleMode',
        label: 'Scale mode',
        options: RAIL_REVOLVE_SCALE_OPTIONS,
        get: n => self<typeof node>(n).scaleMode ?? 'radial-proportional',
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (v === 'rigid-offset') next.scaleMode = 'rigid-offset';
          else delete next.scaleMode;
          return replace(n, i, next);
        },
      });
      if (node.referenceRadius !== undefined) {
        number('referenceRadius', 'Reference radius', 'mm', (n, ctx) => ctx.num((n as typeof node).referenceRadius!), (n, referenceRadius) => ({ ...(n as typeof node), referenceRadius }));
      }
      out.push({
        kind: 'choice',
        key: 'capEnds',
        label: 'Cap ends',
        options: RAIL_REVOLVE_CAP_OPTIONS,
        get: n => (self<typeof node>(n).capEnds === false ? 'no' : 'yes'),
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (v === 'no') next.capEnds = false;
          else delete next.capEnds;
          return replace(n, i, next);
        },
      });
      out.push({
        kind: 'choice',
        key: 'solid',
        label: 'Output',
        options: RAIL_REVOLVE_SOLID_OPTIONS,
        get: n => (self<typeof node>(n).solid === false ? 'no' : 'yes'),
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (v === 'no') next.solid = false;
          else delete next.solid;
          return replace(n, i, next);
        },
      });
      break;
    case 'surface-loft':
      if (node.sections.length >= 3) {
        out.push({
          kind: 'choice',
          key: 'smooth',
          label: 'Transition',
          options: SURFACE_LOFT_TRANSITION_OPTIONS,
          get: n => (self<typeof node>(n).smooth ? 'smooth' : 'ruled'),
          set: (n, v) => {
            const cur = self<typeof node>(n);
            const next = { ...cur };
            if (v === 'smooth') next.smooth = true;
            else delete next.smooth;
            return replace(n, i, next);
          },
        });
        out.push({
          kind: 'choice',
          key: 'closed',
          label: 'Closed loop',
          options: SURFACE_LOFT_CLOSED_OPTIONS,
          get: n => (self<typeof node>(n).closed ? 'closed' : 'open'),
          set: (n, v) => {
            const cur = self<typeof node>(n);
            const next = { ...cur };
            if (v === 'closed') next.closed = true;
            else delete next.closed;
            return replace(n, i, next);
          },
        });
      }
      break;
    case 'surface-sweep':
      out.push({
        kind: 'choice',
        key: 'orientation',
        label: 'Orientation',
        options: SURFACE_SWEEP_ORIENTATION_OPTIONS,
        get: n => (self<typeof node>(n).orientation === 'parallel' ? 'parallel' : 'perpendicular'),
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (v === 'parallel') next.orientation = 'parallel';
          else delete next.orientation;
          return replace(n, i, next);
        },
      });
      number('twistAngle', 'Twist angle', '°', n => (n as typeof node).twistAngle ?? 0, (n, twistAngle) => {
        const cur = { ...(n as typeof node) };
        if (Math.abs(twistAngle) > 1e-6) cur.twistAngle = twistAngle;
        else delete cur.twistAngle;
        return cur;
      }, { min: -720, max: 720 });
      number('endScale', 'End scale', undefined, n => (n as typeof node).endScale ?? 1, (n, endScale) => {
        const cur = { ...(n as typeof node) };
        if (Math.abs(endScale - 1) > 1e-6) cur.endScale = endScale;
        else delete cur.endScale;
        return cur;
      }, { min: 0.1, max: 5 });
      break;
    case 'offset-surface':
      number('distance', 'Distance', 'mm', (n, ctx) => ctx.num((n as typeof node).distance), (n, distance) => ({ ...(n as typeof node), distance }));
      out.push({
        kind: 'choice',
        key: 'flip',
        label: 'Direction',
        options: OFFSET_SURFACE_FLIP_OPTIONS,
        get: n => (self<typeof node>(n).flip ? 'flip' : 'normal'),
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (v === 'flip') next.flip = true;
          else delete next.flip;
          return replace(n, i, next);
        },
      });
      break;
    case 'ruled-surface':
      out.push({
        kind: 'choice',
        key: 'directionMode',
        label: 'Direction',
        options: RULED_SURFACE_DIR_OPTIONS,
        get: n => {
          const m = self<typeof node>(n).directionMode;
          return m === 'direction' ? 'direction' : m === 'tangent' ? 'tangent' : 'normal';
        },
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (v === 'direction') {
            next.directionMode = 'direction';
            if (!next.direction) next.direction = [0, 0, 1];
          } else {
            next.directionMode = v === 'tangent' ? 'tangent' : 'normal';
            delete next.direction;
          }
          return replace(n, i, next);
        },
      });
      if (node.directionMode === 'direction') {
        number('dx', 'Dir X', undefined, n => (n as typeof node).direction?.[0] ?? 0, (n, dx) => {
          const cur = n as typeof node; const d = cur.direction ?? [0, 0, 1];
          return { ...cur, direction: [dx, d[1], d[2]] };
        });
        number('dy', 'Dir Y', undefined, n => (n as typeof node).direction?.[1] ?? 0, (n, dy) => {
          const cur = n as typeof node; const d = cur.direction ?? [0, 0, 1];
          return { ...cur, direction: [d[0], dy, d[2]] };
        });
        number('dz', 'Dir Z', undefined, n => (n as typeof node).direction?.[2] ?? 1, (n, dz) => {
          const cur = n as typeof node; const d = cur.direction ?? [0, 0, 1];
          return { ...cur, direction: [d[0], d[1], dz] };
        });
      }
      number('length', 'Length', 'mm', (n, ctx) => ctx.num((n as typeof node).length), (n, length) => ({ ...(n as typeof node), length }));
      number('draftAngle', 'Draft', '°', n => (n as typeof node).draftAngle ?? 0, (n, draftAngle) => ({ ...(n as typeof node), draftAngle }));
      out.push({
        kind: 'choice',
        key: 'cornerMode',
        label: 'Corners',
        options: RULED_CORNER_OPTIONS,
        get: n => self<typeof node>(n).cornerMode === 'split' ? 'split' : 'miter',
        set: (n, v) => replace(n, i, { ...self<typeof node>(n), cornerMode: v === 'split' ? 'split' : 'miter' }),
      });
      out.push({
        kind: 'choice',
        key: 'flip',
        label: 'Flip direction',
        options: NO_YES_OPTIONS,
        get: n => self<typeof node>(n).flip ? 'yes' : 'no',
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (v === 'yes') next.flip = true;
          else delete next.flip;
          return replace(n, i, next);
        },
      });
      break;
    case 'trim-surface': {
      if (typeof node.keep !== 'object') {
        out.push({
          kind: 'choice',
          key: 'keep',
          label: 'Keep side',
          options: TRIM_KEEP_SIDE_OPTIONS,
          get: n => {
            const k = self<typeof node>(n).keep;
            return typeof k === 'string' ? k : 'positive';
          },
          set: (n, v) => replace(n, i, {
            ...self<typeof node>(n),
            keep: (v === 'negative' || v === 'inside' || v === 'outside' || v === 'both' ? v : 'positive'),
          }),
        });
      }
      if (node.tool.kind === 'plane') {
        const axisIdx = node.tool.normal.findIndex(c => Math.abs(c) > 0.99);
        if (axisIdx >= 0) {
          number(
            'offset',
            'Plane offset',
            'mm',
            n => {
              const cur = n as typeof node;
              return cur.tool.kind === 'plane' ? cur.tool.origin[axisIdx] : 0;
            },
            (n, offset) => {
              const cur = n as typeof node;
              if (cur.tool.kind !== 'plane') return cur;
              const origin: [number, number, number] = [...cur.tool.origin];
              origin[axisIdx] = offset;
              return { ...cur, tool: { ...cur.tool, origin } };
            },
          );
        }
      }
      break;
    }
    case 'extend-surface':
      out.push({
        kind: 'choice',
        key: 'mode',
        label: 'Mode',
        options: EXTEND_SURFACE_MODE_OPTIONS,
        get: n => self<typeof node>(n).mode === 'linear' ? 'linear' : 'natural',
        set: (n, v) => replace(n, i, { ...self<typeof node>(n), mode: v === 'linear' ? 'linear' : 'natural' }),
      });
      number('distance', 'Distance', 'mm', (n, ctx) => ctx.num((n as typeof node).distance), (n, distance) => ({ ...(n as typeof node), distance }));
      if (!node.edges?.length) {
        out.push({
          kind: 'choice',
          key: 'side',
          label: 'Boundary side',
          options: EXTEND_SURFACE_SIDE_OPTIONS,
          get: n => self<typeof node>(n).side ?? 'u-max',
          set: (n, v) => replace(n, i, {
            ...self<typeof node>(n),
            side: (v === 'u-min' || v === 'v-min' || v === 'v-max' ? v : 'u-max'),
          }),
        });
      }
      break;
    case 'cap-surface':
      out.push({
        kind: 'choice',
        key: 'mode',
        label: 'Result',
        options: CAP_SURFACE_MODE_OPTIONS,
        get: n => (self<typeof node>(n).mode === 'sheet' ? 'sheet' : 'solid'),
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (v === 'sheet') next.mode = 'sheet';
          else delete next.mode;
          return replace(n, i, next);
        },
      });
      break;
    case 'untrim-surface':
      out.push({
        kind: 'choice',
        key: 'mode',
        label: 'Mode',
        options: UNTRIM_SURFACE_MODE_OPTIONS,
        get: n => (self<typeof node>(n).mode === 'all' ? 'all' : 'internal'),
        set: (n, v) => replace(n, i, { ...self<typeof node>(n), mode: v === 'all' ? 'all' : 'internal' }),
      });
      break;
    case 'network-surface':
      if (!node.uCurves?.length && !node.uSides?.length) {
        number('width', 'Width (U)', 'mm', (n, ctx) => ctx.num((n as typeof node).width ?? 80), (n, width) => ({ ...(n as typeof node), width: Math.max(2, width) }), { min: 2, max: 10000 });
        number('depth', 'Depth (V)', 'mm', (n, ctx) => ctx.num((n as typeof node).depth ?? 60), (n, depth) => ({ ...(n as typeof node), depth: Math.max(2, depth) }), { min: 2, max: 10000 });
        number('uCrown', 'U crown', 'mm', (n, ctx) => ctx.num((n as typeof node).uCrown ?? 12), (n, uCrown) => ({ ...(n as typeof node), uCrown }), { min: -500, max: 500 });
        number('vCrown', 'V crown', 'mm', (n, ctx) => ctx.num((n as typeof node).vCrown ?? 8), (n, vCrown) => ({ ...(n as typeof node), vCrown }), { min: -500, max: 500 });
        number('centerHeight', 'Center peak', 'mm', (n, ctx) => ctx.num((n as typeof node).centerHeight ?? 16), (n, centerHeight) => ({ ...(n as typeof node), centerHeight }), { min: -500, max: 500 });
        number('twist', 'Twist', '°', n => (n as typeof node).twist ?? 0, (n, twist) => ({ ...(n as typeof node), twist: Math.max(-45, Math.min(45, twist)) }), { min: -45, max: 45 });
      }
      out.push({
        kind: 'choice',
        key: 'mode',
        label: 'Blending',
        options: NETWORK_SURFACE_MODE_OPTIONS,
        get: n => (self<typeof node>(n).mode === 'ruled' ? 'ruled' : 'smooth'),
        set: (n, v) => replace(n, i, { ...self<typeof node>(n), mode: v === 'ruled' ? 'ruled' : 'smooth' }),
      });
      out.push({
        kind: 'choice',
        key: 'flip',
        label: 'Flip normal',
        options: BLEND_SURFACE_TOGGLE_OPTIONS,
        get: n => (self<typeof node>(n).flip ? 'yes' : 'no'),
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (v === 'yes') next.flip = true;
          else delete next.flip;
          return replace(n, i, next);
        },
      });
      break;
    case 'blend-surface':
      out.push({
        kind: 'choice',
        key: 'continuity',
        label: 'Continuity',
        options: BLEND_SURFACE_CONTINUITY_OPTIONS,
        get: n => self<typeof node>(n).continuity ?? 'g1',
        set: (n, v) => replace(n, i, { ...self<typeof node>(n), continuity: v === 'g0' || v === 'g2' ? v : 'g1' }),
      });
      number('bulge1', 'Bulge A', undefined, n => (n as typeof node).bulge1 ?? 1, (n, bulge1) => ({ ...(n as typeof node), bulge1: Math.max(0.1, Math.min(3, bulge1)) }));
      number('bulge2', 'Bulge B', undefined, n => (n as typeof node).bulge2 ?? 1, (n, bulge2) => ({ ...(n as typeof node), bulge2: Math.max(0.1, Math.min(3, bulge2)) }));
      out.push({
        kind: 'choice',
        key: 'reverse',
        label: 'Reverse pairing',
        options: BLEND_SURFACE_TOGGLE_OPTIONS,
        get: n => (self<typeof node>(n).reverse ? 'yes' : 'no'),
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (v === 'yes') next.reverse = true;
          else delete next.reverse;
          return replace(n, i, next);
        },
      });
      break;
    case 'subd':
      out.push({
        kind: 'choice',
        key: 'steps',
        label: 'Refinement steps',
        options: SUBD_STEPS_OPTIONS,
        get: n => String(self<typeof node>(n).steps ?? 1),
        set: (n, value) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (value === '2') next.steps = 2;
          else if (value === '3') next.steps = 3;
          else delete next.steps;
          return replace(n, i, next);
        },
      });
      break;
    case 'point-cloud': {
      const scalarKeys = Object.keys(node.scalarRanges ?? {});
      const colorOptions: { value: string; label: string }[] = [
        ...(node.hasRgb ? [{ value: 'rgb', label: 'Source RGB' }] : []),
        { value: 'elevation', label: 'Elevation ramp' },
        ...(node.hasIntensity ? [{ value: 'intensity', label: 'Intensity' }] : []),
        ...scalarKeys.filter(k => k !== 'intensity').map(k => ({ value: `scalar:${k}`, label: `Scalar: ${k}` })),
        { value: 'uniform', label: 'Uniform color' },
      ];
      out.push({
        kind: 'choice',
        key: 'colorMode',
        label: 'Color by',
        options: colorOptions,
        get: n => {
          const d = self<typeof node>(n).display ?? {};
          if (d.colorMode === 'scalar' && d.colorProperty) return `scalar:${d.colorProperty}`;
          return d.colorMode ?? (node.hasRgb ? 'rgb' : node.hasIntensity ? 'intensity' : 'elevation');
        },
        set: (n, value) => {
          const cur = self<typeof node>(n);
          const d = { ...(cur.display ?? {}) };
          if (value.startsWith('scalar:')) {
            d.colorMode = 'scalar';
            d.colorProperty = value.slice(7);
          } else {
            d.colorMode = value as NonNullable<typeof d.colorMode>;
            delete d.colorProperty;
          }
          return replace(n, i, { ...cur, display: d });
        },
      });
      out.push({
        kind: 'choice',
        key: 'colormap',
        label: 'Colormap',
        options: POINT_CLOUD_COLORMAP_OPTIONS,
        get: n => self<typeof node>(n).display?.colormap ?? 'turbo',
        set: (n, value) => {
          const cur = self<typeof node>(n);
          return replace(n, i, { ...cur, display: { ...(cur.display ?? {}), colormap: value as NonNullable<NonNullable<typeof cur.display>['colormap']> } });
        },
      });
      number('pointSize', 'Point size (px)', undefined, n => (n as typeof node).display?.pointSize ?? 3, (n, value) => {
        const cur = n as typeof node;
        const clamped = Number.isFinite(value) ? Math.max(1, Math.min(20, value)) : 3;
        return { ...cur, display: { ...(cur.display ?? {}), pointSize: clamped } };
      }, { min: 1, max: 20 });
      number('subsample', 'Subsample', '%', n => Math.round(((n as typeof node).display?.subsample ?? 1) * 100), (n, value) => {
        const cur = n as typeof node;
        const ratio = Number.isFinite(value) ? Math.max(0.01, Math.min(1, value / 100)) : 1;
        return { ...cur, display: { ...(cur.display ?? {}), subsample: ratio } };
      }, { min: 1, max: 100 });
      break;
    }
    default:
      return undefined;
  }
  return out;
}
