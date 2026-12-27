// Edit fields for sheet-metal base/flange/jog and structural frame nodes.
import { frameGeometry } from '../doc/graph';
import { type Dim, type FrameCorners, type FrameNotch, type ModelNode } from '../doc/types';
import type { BearingAssemblyInput } from '../engine/bearingContext';
import { makeNumberAdder, replace, type EditScope, type Nodes, type RawEditField } from './editFieldContext';
import { frameAnchorField, frameSectionRowField, MEMBER_FIELD_LABELS, sketchFields } from './editFieldHelpers';
import { flangeMeasureEdit } from './flangeMeasureEdit';
import { flangePositionEdit } from './flangePositionEdit';
import { flangeRadiusEdit } from './flangeRadiusEdit';
import { flangeRadiusSourceEdit } from './flangeRadiusSourceEdit';

import { FRAME_CORNERS_OPTIONS, FRAME_BASE_PLATE_BOLT_OPTIONS, FRAME_LUG_STYLE_OPTIONS, FRAME_CLAMP_STYLE_OPTIONS, FRAME_SPLICE_ROWS_OPTIONS, FRAME_MULTI_OPTIONS, FRAME_TEE_OPTIONS, FRAME_NOTCH_OPTIONS, MEMBER_DIRECTION_OPTIONS, MEMBER_END_OPTIONS, END_CAP_FIT_OPTIONS, END_START_OPTIONS, SHEET_DIRECTION_NORMAL_OPTIONS, SHEET_DIRECTION_UP_DOWN_OPTIONS, CORNER_OVERLAP_OPTIONS, SHEET_HEM_TYPE_OPTIONS, SHEET_BEAD_END_OPTIONS } from './editFieldsMechanicalChoices';

export function editFieldsSheetAndFrame(
  nodes: Nodes,
  i: number,
  bearingAssembly: BearingAssemblyInput | undefined,
  scope: EditScope | undefined,
  parameters: Record<string, number>,
): RawEditField[] | null {
  const node = nodes[i];
  if (!node) return null;
  const out: RawEditField[] = [];
  const self = <T extends ModelNode>(n: Nodes) => n[i] as T;
  const number = makeNumberAdder(i, out);
  switch (node.kind) {
    case 'sheet-base': case 'sheet-contour': {
      type S = Extract<ModelNode, { kind: 'sheet-base' | 'sheet-contour' }>;
      if (node.kind === 'sheet-base') out.push(...sketchFields(nodes, node.sketch, '', parameters));
      number('t', 'Thickness', 'mm', (n, ctx) => ctx.num((n as S).thickness), (n, v) => ({ ...(n as S), thickness: v }));
      number('r', 'Bend radius', 'mm', (n, ctx) => ctx.num((n as S).bendRadius), (n, v) => ({ ...(n as S), bendRadius: v }));
      if (node.kFactor !== undefined) number('k', 'K-factor', undefined, n => (n as S).kFactor!, (n, v) => ({ ...(n as S), kFactor: v }) as S);
      if (node.kind === 'sheet-contour') {
        type Contour = Extract<ModelNode, { kind: 'sheet-contour' }>;
        number('w', 'Width', 'mm', (n, ctx) => ctx.num((n as Contour).width), (n, v) => ({ ...(n as Contour), width: v }));
        node.path.forEach((_, p) => [0, 1].forEach(axis => {
          number(`path${p}.${axis}`, `Path point ${p + 1} local ${'XY'[axis]}`, 'mm', (n, ctx) => ctx.num((n as Contour).path[p][axis]), (n, v) => {
            const contour = n as Contour;
            return {
              ...contour, path: contour.path.map((point, index) => {
                if (index !== p) return point;
                const next: [Dim, Dim] = [...point]; next[axis] = v; return next;
              }),
            };
          });
        }));
      }
      return out;
    }
    case 'frame': {
      out.push(frameAnchorField(i, 'frame'));
      type F = Extract<ModelNode, { kind: 'frame' }>;
      if (node.section.kind === 'library') out.push(frameSectionRowField(nodes, i, scope));
      if (node.section.kind !== 'sketch' && node.section.kind !== 'library') for (const key of [...new Set([...Object.keys(node.section), ...(node.section.kind === 'channel' ? ['toeRadius', 'flangeSlope'] : [])])].filter(k => k !== 'kind' && k !== 'cells' && k !== 'openSlots')) {
        number('s.' + key, MEMBER_FIELD_LABELS[key] ?? key, key === 'flangeSlope' ? undefined : 'mm', (n, ctx) => ctx.num(((n as F).section as unknown as Record<string, Dim>)[key] ?? 0), (n, v) => {
          const f = n as F, estimates = f.estimates?.filter(e => e !== key);
          const next: F = { ...f, section: { ...f.section, [key]: v } as F['section'] };
          if (estimates?.length) next.estimates = estimates; else delete next.estimates;
          return next;
        });
      }
      number('roll', 'Roll', '°', n => (n as F).roll ?? 0, (n, v) => { const f = { ...(n as F) }; if (v) f.roll = v; else delete f.roll; return f; });
      out.push({
        kind: 'choice', key: 'corners', label: 'Corners', options: FRAME_CORNERS_OPTIONS,
        get: n => { const c = self<F>(n).corners; return c ? c.default ?? 'mitre' : 'none'; },
        set: (n, v) => { const f = self<F>(n); return replace(n, i, { ...f, corners: { ...f.corners, default: v as 'mitre' | 'butt' | 'cope' | 'none' } }); },
      });
      out.push({
        kind: 'choice', key: 'multi', label: 'Three or more members', options: FRAME_MULTI_OPTIONS,
        get: n => self<F>(n).corners?.multi ?? 'none', set: (n, v) => { const f = self<F>(n); return replace(n, i, { ...f, corners: { ...f.corners, multi: v as 'order' | 'none' } }); },
      });
      out.push({
        kind: 'choice', key: 'tee', label: 'T-joints', options: FRAME_TEE_OPTIONS,
        get: n => self<F>(n).corners?.tee ?? 'none', set: (n, v) => { const f = self<F>(n); return replace(n, i, { ...f, corners: { ...f.corners, tee: v as 'butt' | 'cope' | 'none' } }); },
      });
      number('gap', 'Weld end gap', 'mm', (n, ctx) => ctx.num((n as F).corners?.gap ?? 0), (n, v) => {
        const f = n as F; return { ...f, corners: { ...f.corners, gap: v } };
      });
      const geo = frameGeometry(nodes, node), gp = 'points' in geo ? geo.points : node.points, gs = 'segments' in geo ? geo.segments : node.segments;
      gp.forEach((_, p) => {
        const meet = gs.flatMap((g, k) => (Array.isArray(g) ? g[0] === p || g[1] === p : 'from' in g && (g.from === p || g.to === p)) ? [k] : []);
        if (!meet.length || meet.length > 2) return;
        const through = meet.length === 2 ? meet : gs.map((_, k) => k).filter(k => !meet.includes(k));
        const options = [{ value: 'default', label: 'As the frame' }, { value: 'mitre', label: 'Mitre' }, ...through.map(k => ({ value: `butt:${k}`, label: `Butt, member ${k + 1} through` })), ...through.map(k => ({ value: `cope:${k}`, label: `Cope, member ${k + 1} through` })), { value: 'none', label: 'None' }];
        out.push({
          kind: 'choice', key: `corner${p}`, label: `Corner at point ${p + 1}`, options,
          get: n => { const e = self<F>(n).corners?.at?.find(x => x.point === p); return !e ? 'default' : e.kind === 'butt' || e.kind === 'cope' ? `${e.kind}:${e.through ?? through[0]}` : e.kind; },
          set: (n, v) => {
            const f = self<F>(n), rest = (f.corners?.at ?? []).filter(x => x.point !== p);
            const old = f.corners?.at?.find(x => x.point === p), kept = old?.gap !== undefined ? { gap: old.gap } : {};
            const entry = v === 'default' ? [] : v.startsWith('butt:') || v.startsWith('cope:') ? [{ point: p, kind: v.slice(0, 4) as 'butt' | 'cope', through: Number(v.slice(5)), ...kept, ...(v.startsWith('cope:') && old?.notch ? { notch: old.notch } : {}) }] : [{ point: p, kind: v as 'mitre' | 'none', ...kept }];
            const at = [...rest, ...entry], corners = { ...(f.corners ?? {}), ...(at.length ? { at } : {}) };
            if (!at.length) delete corners.at;
            return replace(n, i, { ...f, corners });
          },
        });
        type Entry = NonNullable<FrameCorners['at']>[number];
        const entryOf = (f: F): Entry => f.corners?.at?.find(x => x.point === p) ?? { point: p, kind: meet.length === 2 ? f.corners?.default ?? 'mitre' : f.corners?.tee ?? 'none' };
        const put = (f: F, entry: Entry): F => ({ ...f, corners: { ...f.corners, at: [...(f.corners?.at ?? []).filter(x => x.point !== p), entry] } });
        number(`corner${p}.gap`, `Point ${p + 1} weld gap`, 'mm', (n, ctx) => ctx.num(entryOf(n as F).gap ?? (n as F).corners?.gap ?? 0), (n, v) => put(n as F, { ...entryOf(n as F), gap: v }));
        out.push({
          kind: 'choice', key: `corner${p}.notch`, label: `Point ${p + 1} notch`, options: FRAME_NOTCH_OPTIONS,
          get: n => entryOf(self<F>(n)).notch?.kind ?? 'none', set: (n, v) => {
            const f = self<F>(n), entry = { ...entryOf(f) };
            if (v === 'none') delete entry.notch;
            else {
              entry.kind = 'cope'; entry.through ??= through[0];
              if (v === 'holesaw') entry.notch = { kind: 'holesaw', diameter: 50, offset: 0 };
              else if (v === 'v') entry.notch = { kind: 'v', depth: 10, angle: 90 };
              else return [...n];
            }
            return replace(n, i, put(f, entry));
          },
        });
        const notch = entryOf(node).notch;
        const cutterField = (key: string, label: string, unit: 'mm' | '°', field: 'diameter' | 'offset' | 'depth' | 'angle') => number(`corner${p}.${key}`, `Point ${p + 1} ${label}`, unit, (n, ctx) => {
          const cut = entryOf(n as F).notch; return cut ? ctx.num((cut as unknown as Record<string, Dim>)[field] ?? 0) : NaN;
        }, (n, v) => {
          const f = n as F, e = entryOf(f); return e.notch ? put(f, { ...e, notch: { ...e.notch, [field]: v } as FrameNotch }) : f;
        });
        if (notch?.kind === 'holesaw') { cutterField('notchDiameter', 'hole saw diameter', 'mm', 'diameter'); cutterField('notchOffset', 'hole saw offset', 'mm', 'offset'); }
        if (notch?.kind === 'v') { cutterField('notchDepth', 'V depth', 'mm', 'depth'); cutterField('notchAngle', 'V included angle', '°', 'angle'); }
      });
      if (!node.follows) node.segments.forEach((g, segment) => {
        if (Array.isArray(g) || !('center' in g)) return;
        (['X', 'Y', 'Z'] as const).forEach((axis, c) => number(`arc${segment}.center.${axis.toLowerCase()}`, `Arc ${segment + 1} center ${axis}`, 'mm', (n, ctx) => {
          const arc = (n as F).segments[segment]; return !Array.isArray(arc) && 'center' in arc ? ctx.num(arc.center[c]) : NaN;
        }, (n, v) => {
          const f = n as F, segments = f.segments.map((arc, j) => j === segment && !Array.isArray(arc) && 'center' in arc ? { ...arc, center: arc.center.map((x, k) => k === c ? v : x) as typeof arc.center } : arc);
          return { ...f, segments };
        }));
      });
      node.bends?.forEach((_, bend) => number(`bend${bend}.radius`, `Bend ${bend + 1} radius`, 'mm', (n, ctx) => ctx.num((n as F).bends![bend].radius), (n, v) => {
        const f = n as F; return { ...f, bends: f.bends!.map((b, j) => j === bend ? { ...b, radius: v } : b) };
      }));
      if (!node.follows) node.points.forEach((_, p) => (['X', 'Y', 'Z'] as const).forEach((axis, c) => number(`p${p}.${axis.toLowerCase()}`, `Point ${p + 1} ${axis}`, 'mm', (n, ctx) => ctx.num((n as F).points[p][c]), (n, v) => {
        const f = n as F, points = f.points.map((q, j) => j === p ? q.map((x, k) => k === c ? v : x) as F['points'][number] : q);
        return { ...f, points };
      })));
      return out;
    }
    case 'skeleton': {
      type S = Extract<ModelNode, { kind: 'skeleton' }>;
      node.points.forEach((_, p) => (['X', 'Y', 'Z'] as const).forEach((axis, c) => number(`p${p}.${axis.toLowerCase()}`, `Point ${p + 1} ${axis}`, 'mm', (n, ctx) => ctx.num((n as S).points[p][c]), (n, v) => {
        const f = n as S, points = f.points.map((q, j) => j === p ? q.map((x, k) => k === c ? v : x) as S['points'][number] : q);
        return { ...f, points };
      })));
      return out;
    }
    case 'gusset': {
      type G = Extract<ModelNode, { kind: 'gusset' }>;
      number('l1', 'Leg along first member', 'mm', n => (n as G).legs[0], (n, v) => {
        const g = n as G; return { ...g, legs: [v, g.legs[1]] };
      });
      number('l2', 'Leg along second member', 'mm', n => (n as G).legs[1], (n, v) => {
        const g = n as G; return { ...g, legs: [g.legs[0], v] };
      });
      number('thickness', 'Thickness', 'mm', n => (n as G).thickness, (n, thickness) => ({ ...(n as G), thickness }));
      number('clip', 'Corner clip', 'mm', n => (n as G).clip ?? 0, (n, v) => {
        const g = { ...(n as G) }; if (v) g.clip = v; else delete g.clip; return g;
      });
      number('offset', 'Plane offset', 'mm', n => (n as G).offset ?? 0, (n, v) => {
        const g = { ...(n as G) }; if (v) g.offset = v; else delete g.offset; return g;
      });
      if (node.along !== undefined) {
        out.push({
          kind: 'choice', key: 'along', label: 'Along through member',
          options: MEMBER_DIRECTION_OPTIONS,
          get: n => String(self<G>(n).along ?? 1),
          set: (n, v) => replace(n, i, { ...self<G>(n), along: v === '-1' ? -1 : 1 }),
        });
      }
      return out;
    }
    case 'end-cap': {
      type C = Extract<ModelNode, { kind: 'end-cap' }>;
      out.push({
        kind: 'choice', key: 'end', label: 'Member end',
        options: MEMBER_END_OPTIONS,
        get: n => self<C>(n).end,
        set: (n, v) => replace(n, i, { ...self<C>(n), end: v === 'start' ? 'start' : 'end' }),
      });
      out.push({
        kind: 'choice', key: 'fit', label: 'Fit',
        options: END_CAP_FIT_OPTIONS,
        get: n => self<C>(n).fit,
        set: (n, v) => replace(n, i, { ...self<C>(n), fit: v === 'inset' ? 'inset' : 'over' }),
      });
      number('thickness', 'Thickness', 'mm', n => (n as C).thickness, (n, thickness) => ({ ...(n as C), thickness }));
      return out;
    }
    case 'frame-base-plate': {
      type B = Extract<ModelNode, { kind: 'frame-base-plate' }>;
      number('width', 'Plate width', 'mm', (n, ctx) => ctx.num((n as B).width), (n, width) => ({ ...(n as B), width }));
      number('length', 'Plate length', 'mm', (n, ctx) => ctx.num((n as B).length), (n, length) => ({ ...(n as B), length }));
      number('thickness', 'Thickness', 'mm', (n, ctx) => ctx.num((n as B).thickness), (n, thickness) => ({ ...(n as B), thickness }));
      number('cornerRadius', 'Corner radius', 'mm', (n, ctx) => (n as B).cornerRadius !== undefined ? ctx.num((n as B).cornerRadius!) : 0, (n, cornerRadius) => {
        const next = { ...(n as B) };
        if (cornerRadius > 0) next.cornerRadius = cornerRadius;
        else delete next.cornerRadius;
        return next;
      });
      out.push({
        kind: 'choice', key: 'boltPattern', label: 'Bolt pattern',
        options: FRAME_BASE_PLATE_BOLT_OPTIONS,
        get: n => self<B>(n).boltPattern ?? '4-bolt',
        set: (n, v) => {
          const cur = self<B>(n);
          const boltPattern = v === '2-bolt' || v === 'none' ? v : '4-bolt';
          return replace(n, i, {
            ...cur,
            boltPattern,
            ...(boltPattern !== 'none' ? { boltHoleDiameter: cur.boltHoleDiameter ?? 10, boltMargin: cur.boltMargin ?? 12 } : {}),
          });
        },
      });
      if ((node.boltPattern ?? '4-bolt') !== 'none') {
        number('boltHoleDiameter', 'Bolt hole Ø', 'mm', (n, ctx) => ctx.num((n as B).boltHoleDiameter ?? 10), (n, boltHoleDiameter) => ({ ...(n as B), boltHoleDiameter }));
        number('boltMargin', 'Edge margin', 'mm', (n, ctx) => ctx.num((n as B).boltMargin ?? 12), (n, boltMargin) => ({ ...(n as B), boltMargin }));
      }
      number('angle', 'Rotation', '°', n => (n as B).angle ?? 0, (n, angle) => ({ ...(n as B), angle }));
      number('centerU', 'Centre U', 'mm', (n, ctx) => ctx.num((n as B).center[0]), (n, u) => ({ ...(n as B), center: [u, (n as B).center[1]] }));
      number('centerV', 'Centre V', 'mm', (n, ctx) => ctx.num((n as B).center[1]), (n, v) => ({ ...(n as B), center: [(n as B).center[0], v] }));
      return out;
    }
    case 'frame-lug': {
      type L = Extract<ModelNode, { kind: 'frame-lug' }>;
      out.push({
        kind: 'choice', key: 'style', label: 'Style',
        options: FRAME_LUG_STYLE_OPTIONS,
        get: n => self<L>(n).style ?? 'single',
        set: (n, v) => {
          const cur = self<L>(n);
          const style = v === 'clevis' ? 'clevis' : 'single';
          return replace(n, i, {
            ...cur,
            style,
            ...(style === 'clevis' ? { clevisGap: cur.clevisGap ?? 14 } : {}),
          });
        },
      });
      number('width', 'Lug width', 'mm', (n, ctx) => ctx.num((n as L).width), (n, width) => ({ ...(n as L), width }));
      number('height', 'Pin reach', 'mm', (n, ctx) => ctx.num((n as L).height), (n, height) => ({ ...(n as L), height }));
      number('thickness', 'Ear thickness', 'mm', (n, ctx) => ctx.num((n as L).thickness), (n, thickness) => ({ ...(n as L), thickness }));
      number('holeDiameter', 'Pin hole Ø', 'mm', (n, ctx) => ctx.num((n as L).holeDiameter), (n, holeDiameter) => ({ ...(n as L), holeDiameter }));
      if ((node.style ?? 'single') === 'clevis') {
        number('clevisGap', 'Clevis gap', 'mm', (n, ctx) => ctx.num((n as L).clevisGap ?? 14), (n, clevisGap) => ({ ...(n as L), clevisGap }));
      }
      number('angle', 'Rotation', '°', n => (n as L).angle ?? 0, (n, angle) => ({ ...(n as L), angle }));
      number('centerU', 'Centre U', 'mm', (n, ctx) => ctx.num((n as L).center[0]), (n, u) => ({ ...(n as L), center: [u, (n as L).center[1]] }));
      number('centerV', 'Centre V', 'mm', (n, ctx) => ctx.num((n as L).center[1]), (n, v) => ({ ...(n as L), center: [(n as L).center[0], v] }));
      return out;
    }
    case 'frame-clamp': {
      type C = Extract<ModelNode, { kind: 'frame-clamp' }>;
      out.push({
        kind: 'choice', key: 'style', label: 'Style',
        options: FRAME_CLAMP_STYLE_OPTIONS,
        get: n => self<C>(n).style ?? 'u-strap',
        set: (n, v) => replace(n, i, { ...self<C>(n), style: v === 'p-clip' ? 'p-clip' : 'u-strap' }),
      });
      number('tubeDiameter', 'Tube OD', 'mm', (n, ctx) => ctx.num((n as C).tubeDiameter), (n, tubeDiameter) => ({ ...(n as C), tubeDiameter }));
      number('bandWidth', 'Band width', 'mm', (n, ctx) => ctx.num((n as C).bandWidth), (n, bandWidth) => ({ ...(n as C), bandWidth }));
      number('thickness', 'Strap thickness', 'mm', (n, ctx) => ctx.num((n as C).thickness), (n, thickness) => ({ ...(n as C), thickness }));
      number('earLength', 'Ear length', 'mm', (n, ctx) => ctx.num((n as C).earLength), (n, earLength) => ({ ...(n as C), earLength }));
      number('boltHoleDiameter', 'Bolt hole Ø (0: none)', 'mm', (n, ctx) => (n as C).boltHoleDiameter !== undefined ? ctx.num((n as C).boltHoleDiameter!) : 5.5, (n, boltHoleDiameter) => ({ ...(n as C), boltHoleDiameter }));
      number('standoff', 'Standoff height', 'mm', (n, ctx) => (n as C).standoff !== undefined ? ctx.num((n as C).standoff!) : 0, (n, standoff) => {
        const cur = n as C;
        if (standoff > 0) return { ...cur, standoff };
        const next: C = { ...cur };
        delete next.standoff;
        return next;
      });
      number('angle', 'Rotation', '°', n => (n as C).angle ?? 0, (n, angle) => ({ ...(n as C), angle }));
      number('centerU', 'Centre U', 'mm', (n, ctx) => ctx.num((n as C).center[0]), (n, u) => ({ ...(n as C), center: [u, (n as C).center[1]] }));
      number('centerV', 'Centre V', 'mm', (n, ctx) => ctx.num((n as C).center[1]), (n, v) => ({ ...(n as C), center: [(n as C).center[0], v] }));
      return out;
    }
    case 'frame-splice': {
      type S = Extract<ModelNode, { kind: 'frame-splice' }>;
      number('length', 'Plate length', 'mm', (n, ctx) => ctx.num((n as S).length), (n, length) => ({ ...(n as S), length }));
      number('width', 'Plate width', 'mm', (n, ctx) => ctx.num((n as S).width), (n, width) => ({ ...(n as S), width }));
      number('thickness', 'Thickness', 'mm', (n, ctx) => ctx.num((n as S).thickness), (n, thickness) => ({ ...(n as S), thickness }));
      number('chamfer', 'Corner chamfer', 'mm', (n, ctx) => ctx.num((n as S).chamfer ?? 4), (n, chamfer) => ({ ...(n as S), chamfer: Math.max(0, chamfer) }));
      number('boltDiameter', 'Bolt hole Ø', 'mm', (n, ctx) => ctx.num((n as S).boltDiameter), (n, boltDiameter) => ({ ...(n as S), boltDiameter }));
      number('boltsPerSide', 'Bolts / side', undefined, n => (n as S).boltsPerSide ?? 2, (n, count) => ({ ...(n as S), boltsPerSide: Math.max(1, Math.min(4, Math.round(count))) }));
      out.push({
        kind: 'choice', key: 'boltRows', label: 'Bolt rows',
        options: FRAME_SPLICE_ROWS_OPTIONS,
        get: n => String(self<S>(n).boltRows ?? 2),
        set: (n, v) => {
          const cur = self<S>(n);
          const boltRows: 1 | 2 = v === '1' ? 1 : 2;
          return replace(n, i, { ...cur, boltRows, ...(boltRows === 2 ? { rowGauge: cur.rowGauge ?? 24 } : {}) });
        },
      });
      number('seamSpan', 'Seam span', 'mm', (n, ctx) => ctx.num((n as S).seamSpan ?? 32), (n, seamSpan) => ({ ...(n as S), seamSpan }));
      if ((node.boltsPerSide ?? 2) > 1) {
        number('boltPitch', 'Bolt pitch', 'mm', (n, ctx) => ctx.num((n as S).boltPitch ?? 24), (n, boltPitch) => ({ ...(n as S), boltPitch }));
      }
      if ((node.boltRows ?? 2) === 2) {
        number('rowGauge', 'Row gauge', 'mm', (n, ctx) => ctx.num((n as S).rowGauge ?? 24), (n, rowGauge) => ({ ...(n as S), rowGauge }));
      }
      number('angle', 'Rotation', '°', n => (n as S).angle ?? 0, (n, angle) => ({ ...(n as S), angle }));
      number('centerU', 'Centre U', 'mm', (n, ctx) => ctx.num((n as S).center[0]), (n, u) => ({ ...(n as S), center: [u, (n as S).center[1]] }));
      number('centerV', 'Centre V', 'mm', (n, ctx) => ctx.num((n as S).center[1]), (n, v) => ({ ...(n as S), center: [(n as S).center[0], v] }));
      return out;
    }
    case 'weld-bead': {
      type W = Extract<ModelNode, { kind: 'weld-bead' }>;
      number('leg', 'Leg size', 'mm', (n, ctx) => ctx.num((n as W).leg), (n, leg) => ({ ...(n as W), leg }));
      if ('member' in node.on) {
        out.push({
          kind: 'choice', key: 'end', label: 'Member end',
          options: END_START_OPTIONS,
          get: n => { const on = self<W>(n).on; return 'member' in on ? on.end : 'end'; },
          set: (n, v) => {
            const cur = self<W>(n);
            if (!('member' in cur.on)) return [...n];
            return replace(n, i, { ...cur, on: { member: cur.on.member, end: v === 'start' ? 'start' : 'end' } });
          },
        });
        out.push({
          kind: 'toggle', key: 'inner', label: 'Inner bore fillet',
          get: n => !!self<W>(n).inner,
          set: (n, inner) => {
            const next = { ...self<W>(n) };
            if (inner) next.inner = true; else delete next.inner;
            return replace(n, i, next);
          },
        });
      }
      return out;
    }
    case 'frame-member': {
      out.push(frameAnchorField(i, 'frame-member'));
      type M = Extract<ModelNode, { kind: 'frame-member' }>;
      const sec = node.section;
      if (sec.kind === 'library') out.push(frameSectionRowField(nodes, i, scope));
      if (sec.kind !== 'sketch' && sec.kind !== 'library') for (const key of [...new Set([...Object.keys(sec), ...(sec.kind === 'channel' ? ['toeRadius', 'flangeSlope'] : [])])].filter(k => k !== 'kind' && k !== 'cells' && k !== 'openSlots')) {
        number('s.' + key, MEMBER_FIELD_LABELS[key] ?? key, key === 'flangeSlope' ? undefined : 'mm', (n, ctx) => ctx.num(((n as M).section as unknown as Record<string, Dim>)[key] ?? 0), (n, v) => {
          const m = n as M, estimates = m.estimates?.filter(e => e !== key);
          const next: M = { ...m, section: { ...m.section, [key]: v } as M['section'] };
          if (estimates?.length) next.estimates = estimates; else delete next.estimates;
          return next;
        });
      }
      if ([...node.start, ...node.end].every(v => typeof v === 'number')) number('len', 'Length', 'mm', n => { const m = n as M, [a, b] = [m.start as number[], m.end as number[]]; return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]); }, (n, v) => {
        const m = n as M, a = m.start as number[], b = m.end as number[], L = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
        return { ...m, end: [0, 1, 2].map(k => a[k] + (b[k] - a[k]) * v / L) as [number, number, number] };
      });
      number('roll', 'Roll', '°', n => (n as M).roll ?? 0, (n, v) => { const m = { ...(n as M) }; if (v) m.roll = v; else delete m.roll; return m; });
      return out;
    }
    case 'sheet-corner-relief':
      number('size', 'Size', 'mm', (n, ctx) => ctx.num((n as Extract<ModelNode, { kind: 'sheet-corner-relief' }>).size), (n, v) => ({ ...(n as Extract<ModelNode, { kind: 'sheet-corner-relief' }>), size: v }));
      return out;
    case 'sheet-flange': {
      type F = Extract<ModelNode, { kind: 'sheet-flange' }>;
      const radiusSource = flangeRadiusSourceEdit(scope?.doc, nodes, i); if (radiusSource) out.push(radiusSource);
      const radius = flangeRadiusEdit(scope?.doc, nodes, i); if (radius) out.push(radius);
      const position = flangePositionEdit(scope?.doc, nodes, i); if (position) out.push(position);
      const measure = flangeMeasureEdit(scope?.doc, nodes, i); if (measure) out.push(measure);
      number('length', 'Length', 'mm', (n, ctx) => ctx.num((n as F).length), (n, v) => ({ ...(n as F), length: v }));
      number('angle', 'Angle', '°', n => (n as F).angle ?? (n as F).angleDegrees ?? 90, (n, v) => { const next = { ...(n as F), angle: v }; delete next.angleDegrees; return next; });
      out.push({
        kind: 'choice', key: 'direction', label: 'Direction',
        options: SHEET_DIRECTION_NORMAL_OPTIONS,
        get: n => self<F>(n).flip ? 'down' : 'up',
        set: (n, v) => {
          const next = { ...self<F>(n) };
          if (v === 'down') next.flip = true;
          else delete next.flip;
          return replace(n, i, next);
        },
      });
      if (node.offsets) [0, 1].forEach(k => number('o' + k, k ? 'Offset at end' : 'Offset at start', 'mm', (n, ctx) => ctx.num((n as F).offsets![k]), (n, v) => { const o = [...(n as F).offsets!] as [Dim, Dim]; o[k] = v; return { ...(n as F), offsets: o }; }));
      if (node.cornerOverlap || scope?.doc) {
        out.push({
          kind: 'choice', key: 'cornerOverlap', label: 'Corner overlap',
          options: CORNER_OVERLAP_OPTIONS,
          get: n => self<F>(n).cornerOverlap ?? 'none',
          set: (n, v) => {
            const next = { ...self<F>(n) };
            if (v === 'none') {
              delete next.cornerOverlap; delete next.cornerGap; delete next.gap; delete next.overlapRatio;
            } else {
              next.cornerOverlap = v as 'butt' | 'partial' | 'full' | 'miter';
              next.cornerGap ??= 0.2;
              if (v === 'partial') next.overlapRatio ??= 0.5;
              else delete next.overlapRatio;
            }
            return replace(n, i, next);
          },
        });
      }
      if (node.cornerOverlap) {
        number('cornerGap', 'Corner gap', 'mm', (n, ctx) => ctx.num((n as F).cornerGap ?? (n as F).gap ?? 0.2), (n, v) => {
          const next = { ...(n as F), cornerGap: v };
          delete next.gap;
          return next;
        });
        if (node.cornerOverlap === 'partial') {
          number('overlapRatio', 'Overlap ratio', undefined, n => (n as F).overlapRatio ?? 0.5, (n, v) => ({ ...(n as F), overlapRatio: v }));
        }
      }
      return out;
    }
    case 'sheet-hem': {
      type H = Extract<ModelNode, { kind: 'sheet-hem' }>;
      out.push({
        kind: 'choice', key: 'hemType', label: 'Hem type',
        options: SHEET_HEM_TYPE_OPTIONS,
        get: n => self<H>(n).hemType ?? 'open',
        set: (n, v) => {
          const cur = self<H>(n);
          const hemType = v as NonNullable<H['hemType']>;
          if (hemType === 'rolled') {
            const next: H = { ...cur, hemType, radius: cur.radius ?? 2.5, angle: cur.angle ?? 250 };
            delete next.length;
            delete next.gap;
            return replace(n, i, next);
          }
          if (hemType === 'teardrop') {
            const next: H = { ...cur, hemType, length: 2, radius: cur.radius ?? 2, angle: Math.min(250, cur.angle ?? 220) };
            delete next.gap;
            return replace(n, i, next);
          }
          if (hemType === 'closed') {
            const next: H = { ...cur, hemType, length: cur.length ?? 8 };
            delete next.gap;
            delete next.radius;
            delete next.angle;
            return replace(n, i, next);
          }
          const next: H = { ...cur, hemType: 'open', length: cur.length ?? 8, gap: cur.gap ?? 2 };
          delete next.radius;
          delete next.angle;
          return replace(n, i, next);
        },
      });
      const kind = node.hemType ?? 'open';
      if (kind !== 'rolled') {
        number('length', 'Length', 'mm', (n, ctx) => ctx.num((n as H).length ?? 8), (n, v) => ({ ...(n as H), length: v }));
      }
      if (kind === 'open') {
        number('gap', 'Gap', 'mm', (n, ctx) => ctx.num((n as H).gap ?? 2), (n, v) => ({ ...(n as H), gap: v }));
      }
      if (kind === 'teardrop' || kind === 'rolled') {
        number('radius', 'Roll radius', 'mm', (n, ctx) => ctx.num((n as H).radius ?? (kind === 'rolled' ? 2.5 : 2)), (n, v) => ({ ...(n as H), radius: v }));
        number('angle', 'Roll angle', '°', n => (n as H).angle ?? (kind === 'rolled' ? 250 : 220), (n, v) => ({ ...(n as H), angle: v }));
      }
      out.push({
        kind: 'choice', key: 'direction', label: 'Direction',
        options: SHEET_DIRECTION_NORMAL_OPTIONS,
        get: n => self<H>(n).flip ? 'down' : 'up',
        set: (n, v) => {
          const next = { ...self<H>(n) };
          if (v === 'down') next.flip = true;
          else delete next.flip;
          return replace(n, i, next);
        },
      });
      return out;
    }
    case 'sheet-jog': {
      type J = Extract<ModelNode, { kind: 'sheet-jog' }>;
      number('offset', 'Step offset', 'mm', (n, ctx) => ctx.num((n as J).offset ?? 10), (n, v) => ({ ...(n as J), offset: v }));
      number('length', 'Return length', 'mm', (n, ctx) => ctx.num((n as J).length ?? 15), (n, v) => ({ ...(n as J), length: v }));
      number('angle', 'Bend angle', '°', n => (n as J).angle ?? 90, (n, v) => ({ ...(n as J), angle: v }));
      out.push({
        kind: 'choice', key: 'direction', label: 'Direction',
        options: SHEET_DIRECTION_NORMAL_OPTIONS,
        get: n => self<J>(n).flip ? 'down' : 'up',
        set: (n, v) => {
          const next = { ...self<J>(n) };
          if (v === 'down') next.flip = true;
          else delete next.flip;
          return replace(n, i, next);
        },
      });
      return out;
    }
    case 'sheet-bend': {
      type B = Extract<ModelNode, { kind: 'sheet-bend' }>;
      number('distance', 'Bend distance', 'mm', (n, ctx) => ctx.num((n as B).distance ?? 20), (n, v) => ({ ...(n as B), distance: v }));
      number('angle', 'Bend angle', '°', n => (n as B).angle ?? 90, (n, v) => ({ ...(n as B), angle: v }));
      out.push({
        kind: 'choice', key: 'direction', label: 'Direction',
        options: SHEET_DIRECTION_NORMAL_OPTIONS,
        get: n => self<B>(n).flip ? 'down' : 'up',
        set: (n, v) => {
          const next = { ...self<B>(n) };
          if (v === 'down') next.flip = true;
          else delete next.flip;
          return replace(n, i, next);
        },
      });
      return out;
    }
    case 'sheet-path-flange': {
      type PF = Extract<ModelNode, { kind: 'sheet-path-flange' }>;
      if (node.height !== undefined) number('height', 'Height', 'mm', (n, ctx) => ctx.num((n as PF).height ?? 20), (n, v) => ({ ...(n as PF), height: v }));
      if (node.length !== undefined || node.height === undefined) number('length', 'Length', 'mm', (n, ctx) => ctx.num((n as PF).length ?? 20), (n, v) => ({ ...(n as PF), length: v }));
      if (node.width !== undefined) number('width', 'Width', 'mm', (n, ctx) => ctx.num((n as PF).width ?? 20), (n, v) => ({ ...(n as PF), width: v }));
      number('angle', 'Angle', '°', n => (n as PF).angle ?? (n as PF).angleDegrees ?? 90, (n, v) => ({ ...(n as PF), angle: v }));
      if (node.thickness !== undefined) number('thickness', 'Thickness', 'mm', (n, ctx) => ctx.num((n as PF).thickness ?? 1.5), (n, v) => ({ ...(n as PF), thickness: v }));
      if (node.bendRadius !== undefined) number('bendRadius', 'Bend radius', 'mm', (n, ctx) => ctx.num((n as PF).bendRadius ?? 1.5), (n, v) => ({ ...(n as PF), bendRadius: v }));
      if (node.kFactor !== undefined) number('kFactor', 'K-factor', undefined, n => (n as PF).kFactor ?? 0.5, (n, v) => ({ ...(n as PF), kFactor: v }));
      return out;
    }
    case 'sheet-bead': {
      type B = Extract<ModelNode, { kind: 'sheet-bead' }>;
      number('width', 'Width', 'mm', (n, ctx) => ctx.num((n as B).width), (n, v) => ({ ...(n as B), width: v }));
      number('depth', 'Depth', 'mm', (n, ctx) => ctx.num((n as B).depth), (n, v) => ({ ...(n as B), depth: v }));
      number('draftAngle', 'Draft angle', '°', n => (n as B).draftAngle ?? 0, (n, v) => ({ ...(n as B), draftAngle: v }));
      number('filletRadius', 'Fillet radius', 'mm', (n, ctx) => ctx.num((n as B).filletRadius ?? 0), (n, v) => ({ ...(n as B), filletRadius: v }));
      out.push({
        kind: 'choice', key: 'endCondition', label: 'End condition',
        options: SHEET_BEAD_END_OPTIONS,
        get: n => self<B>(n).endCondition ?? 'rounded',
        set: (n, v) => replace(n, i, { ...self<B>(n), endCondition: v as 'rounded' | 'lance' | 'flat' }),
      });
      out.push({
        kind: 'choice', key: 'direction', label: 'Direction',
        options: SHEET_DIRECTION_UP_DOWN_OPTIONS,
        get: n => self<B>(n).direction ?? 'up',
        set: (n, v) => replace(n, i, { ...self<B>(n), direction: v as 'up' | 'down' }),
      });
      return out;
    }
    default:
      return null;
  }
}
