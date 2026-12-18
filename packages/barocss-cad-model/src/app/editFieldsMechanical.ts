// Feature-editor fields for machine elements, gears, shafts, springs, cams, drives, sheet metal, and structural frames.
import { type ModelNode } from '../doc/types';
import type { BearingAssemblyInput } from '../engine/bearingContext';
import { EMPTY_DIM_CONTEXT, makeNumberAdder, replace, type EditScope, type Nodes, type RawEditField } from './editFieldContext';

import { SHEET_GUSSET_PROFILE_CHOICE_OPTIONS, SHEET_GUSSET_STYLE_CHOICE_OPTIONS, SHEET_LOFTED_FORMING_CHOICE_OPTIONS, SHEET_LOFTED_SIDE_CHOICE_OPTIONS, DIMPLE_SHAPE_CHOICE_OPTIONS, SHEET_CARD_GUIDE_STYLE_OPTIONS, SHEET_HALF_SHEAR_SHAPE_OPTIONS, SHEET_HALF_SHEAR_RECESS_OPTIONS, SHEET_HALF_SHEAR_DIRECTION_OPTIONS, SHEET_LANCE_TAB_DIRECTION_OPTIONS, SHEET_FLAT_CUT_SHAPE_CHOICE_OPTIONS, SPLIT_LINE_MODE_CHOICE_OPTIONS, SPLIT_LINE_AXIS_CHOICE_OPTIONS, SHEET_DIRECTION_UP_DOWN_OPTIONS, SHEET_PERFORATE_PATTERN_OPTIONS, FINGER_JOINT_START_OPTIONS, DOGBONE_STYLE_OPTIONS, DOGBONE_FLUSH_WALL_OPTIONS } from './editFieldsMechanicalChoices';
import { editFieldsMachineElements } from './editFieldsMachineElements';
import { editFieldsSheetAndFrame } from './editFieldsSheetAndFrame';

/** Returns raw edit fields for mechanical / sheet-metal / structural-frame nodes, or null if handled by core. */
export function editFieldsMechanical(
  nodes: Nodes,
  i: number,
  bearingAssembly: BearingAssemblyInput | undefined,
  scope: EditScope | undefined,
  parameters: Record<string, number>,
): RawEditField[] | null {
  const machine = editFieldsMachineElements(nodes, i, bearingAssembly, scope, parameters);
  if (machine !== null) return machine;
  const sheetFrame = editFieldsSheetAndFrame(nodes, i, bearingAssembly, scope, parameters);
  if (sheetFrame !== null) return sheetFrame;
  const node = nodes[i];
  if (!node) return null;
  const out: RawEditField[] = [];
  const self = <T extends ModelNode>(n: Nodes) => n[i] as T;
  const number = makeNumberAdder(i, out);
  switch (node.kind) {
    case 'sheet-louver': {
      type L = Extract<ModelNode, { kind: 'sheet-louver' }>;
      number('length', 'Length', 'mm', (n, ctx) => ctx.num((n as L).length), (n, v) => ({ ...(n as L), length: v }));
      number('width', 'Width', 'mm', (n, ctx) => ctx.num((n as L).width), (n, v) => ({ ...(n as L), width: v }));
      number('height', 'Height', 'mm', (n, ctx) => ctx.num((n as L).height), (n, v) => ({ ...(n as L), height: v }));
      number('count', 'Louvers', undefined, n => (n as L).count ?? 1, (n, v) => {
        const c = Math.max(1, Math.min(12, Math.round(v)));
        const cur = n as L;
        return { ...cur, count: c, ...(c > 1 && cur.spacing === undefined ? { spacing: typeof cur.width === 'number' ? cur.width + 4 : 12 } : {}) };
      }, { min: 1, max: 12 });
      if ((node.count ?? 1) > 1) {
        number('spacing', 'Spacing', 'mm', (n, ctx) => ctx.num((n as L).spacing ?? 12), (n, v) => ({ ...(n as L), spacing: v }));
      }
      number('angle', 'Angle', '°', n => (n as L).angle ?? 0, (n, v) => ({ ...(n as L), angle: v }));
      out.push({
        kind: 'choice', key: 'direction', label: 'Direction',
        options: SHEET_DIRECTION_UP_DOWN_OPTIONS,
        get: n => self<L>(n).direction ?? 'up',
        set: (n, v) => replace(n, i, { ...self<L>(n), direction: v as 'up' | 'down' }),
      });
      return out;
    }
    case 'sheet-extruded-hole': {
      type EH = Extract<ModelNode, { kind: 'sheet-extruded-hole' }>;
      number('innerDiameter', 'Inner diameter', 'mm', (n, ctx) => ctx.num((n as EH).innerDiameter), (n, v) => ({ ...(n as EH), innerDiameter: Math.max(1.2, v) }));
      number('height', 'Collar height', 'mm', (n, ctx) => ctx.num((n as EH).height), (n, v) => ({ ...(n as EH), height: Math.max(0.5, v) }));
      number('wallThickness', 'Wall thickness', 'mm', (n, ctx) => ctx.num((n as EH).wallThickness ?? 1.2), (n, v) => ({ ...(n as EH), wallThickness: Math.max(0.3, v) }));
      number('flare', 'Root flare', 'mm', (n, ctx) => ctx.num((n as EH).flare ?? 0.7), (n, v) => ({ ...(n as EH), flare: Math.max(0, v) }));
      number('count', 'Collars', undefined, n => (n as EH).count ?? 1, (n, v) => {
        const c = Math.max(1, Math.min(12, Math.round(v)));
        const cur = n as EH;
        return { ...cur, count: c, ...(c > 1 && cur.spacing === undefined ? { spacing: typeof cur.innerDiameter === 'number' ? cur.innerDiameter + 12 : 18 } : {}) };
      }, { min: 1, max: 12 });
      if ((node.count ?? 1) > 1) {
        number('spacing', 'Spacing', 'mm', (n, ctx) => ctx.num((n as EH).spacing ?? 18), (n, v) => ({ ...(n as EH), spacing: v }));
        number('angle', 'Angle', '°', n => (n as EH).angle ?? 0, (n, v) => ({ ...(n as EH), angle: v }));
      }
      out.push({
        kind: 'choice', key: 'direction', label: 'Direction',
        options: SHEET_DIRECTION_UP_DOWN_OPTIONS,
        get: n => self<EH>(n).direction ?? 'up',
        set: (n, v) => replace(n, i, { ...self<EH>(n), direction: v as 'up' | 'down' }),
      });
      return out;
    }
    case 'sheet-bridge-lance': {
      type BL = Extract<ModelNode, { kind: 'sheet-bridge-lance' }>;
      number('length', 'Bridge length', 'mm', (n, ctx) => ctx.num((n as BL).length), (n, v) => ({ ...(n as BL), length: v }));
      number('width', 'Strap width', 'mm', (n, ctx) => ctx.num((n as BL).width), (n, v) => ({ ...(n as BL), width: v }));
      number('height', 'Clearance height', 'mm', (n, ctx) => ctx.num((n as BL).height), (n, v) => ({ ...(n as BL), height: v }));
      number('legAngle', 'Leg angle', '°', n => (n as BL).legAngle ?? 60, (n, v) => ({ ...(n as BL), legAngle: Math.max(30, Math.min(85, v)) }), { min: 30, max: 85 });
      number('count', 'Bridges', undefined, n => (n as BL).count ?? 1, (n, v) => {
        const c = Math.max(1, Math.min(12, Math.round(v)));
        const cur = n as BL;
        return { ...cur, count: c, ...(c > 1 && cur.spacing === undefined ? { spacing: typeof cur.width === 'number' ? cur.width + 6 : 12 } : {}) };
      }, { min: 1, max: 12 });
      if ((node.count ?? 1) > 1) {
        number('spacing', 'Spacing', 'mm', (n, ctx) => ctx.num((n as BL).spacing ?? 12), (n, v) => ({ ...(n as BL), spacing: v }));
      }
      number('angle', 'Angle', '°', n => (n as BL).angle ?? 0, (n, v) => ({ ...(n as BL), angle: v }));
      out.push({
        kind: 'choice', key: 'direction', label: 'Direction',
        options: SHEET_DIRECTION_UP_DOWN_OPTIONS,
        get: n => self<BL>(n).direction ?? 'up',
        set: (n, v) => replace(n, i, { ...self<BL>(n), direction: v as 'up' | 'down' }),
      });
      return out;
    }
    case 'sheet-knockout': {
      type KO = Extract<ModelNode, { kind: 'sheet-knockout' }>;
      number('diameter', 'Diameter', 'mm', (n, ctx) => ctx.num((n as KO).diameter), (n, v) => ({ ...(n as KO), diameter: Math.max(6, v) }));
      number('outerDiameter', 'Outer Ø (0: single)', 'mm', (n, ctx) => (n as KO).outerDiameter !== undefined ? ctx.num((n as KO).outerDiameter!) : 0, (n, v) => {
        const next = { ...(n as KO) };
        if (v > 0) next.outerDiameter = v;
        else delete next.outerDiameter;
        return next;
      });
      number('kerfWidth', 'Kerf width', 'mm', (n, ctx) => ctx.num((n as KO).kerfWidth ?? 0.8), (n, v) => ({ ...(n as KO), kerfWidth: Math.max(0.3, v) }));
      number('tabCount', 'Micro-tabs', undefined, n => (n as KO).tabCount ?? 2, (n, v) => ({ ...(n as KO), tabCount: Math.max(2, Math.min(4, Math.round(v))) }), { min: 2, max: 4 });
      number('tabWidth', 'Tab width', 'mm', (n, ctx) => ctx.num((n as KO).tabWidth ?? 2.5), (n, v) => ({ ...(n as KO), tabWidth: Math.max(0.6, v) }));
      number('angle', 'Tab angle', '°', n => (n as KO).angle ?? 0, (n, v) => ({ ...(n as KO), angle: v }));
      number('depth', 'Depth (0: through)', 'mm', (n, ctx) => (n as KO).depth !== undefined ? ctx.num((n as KO).depth!) : 0, (n, v) => {
        const next = { ...(n as KO) };
        if (v > 0) next.depth = v;
        else delete next.depth;
        return next;
      });
      number('centerU', 'Centre U', 'mm', (n, ctx) => ctx.num((n as KO).center[0]), (n, u) => ({ ...(n as KO), center: [u, (n as KO).center[1]] }));
      number('centerV', 'Centre V', 'mm', (n, ctx) => ctx.num((n as KO).center[1]), (n, v) => ({ ...(n as KO), center: [(n as KO).center[0], v] }));
      return out;
    }
    case 'sheet-card-guide': {
      type CG = Extract<ModelNode, { kind: 'sheet-card-guide' }>;
      out.push({
        kind: 'choice', key: 'style', label: 'Style',
        options: SHEET_CARD_GUIDE_STYLE_OPTIONS,
        get: n => self<CG>(n).style ?? 'lanced',
        set: (n, v) => replace(n, i, { ...self<CG>(n), style: v === 'embossed' ? 'embossed' : 'lanced' }),
      });
      number('length', 'Guide length', 'mm', (n, ctx) => ctx.num((n as CG).length), (n, v) => ({ ...(n as CG), length: Math.max(10, v) }));
      number('slotWidth', 'Card slot width', 'mm', (n, ctx) => ctx.num((n as CG).slotWidth), (n, v) => ({ ...(n as CG), slotWidth: Math.max(0.8, v) }));
      number('railHeight', 'Rail height', 'mm', (n, ctx) => ctx.num((n as CG).railHeight), (n, v) => ({ ...(n as CG), railHeight: Math.max(1, v) }));
      number('railWidth', 'Rail width', 'mm', (n, ctx) => ctx.num((n as CG).railWidth ?? 3.5), (n, v) => ({ ...(n as CG), railWidth: Math.max(1, v) }));
      number('leadIn', 'Entry ramp', 'mm', (n, ctx) => ctx.num((n as CG).leadIn ?? 4), (n, v) => ({ ...(n as CG), leadIn: Math.max(0, v) }));
      number('angle', 'Rotation', '°', n => (n as CG).angle ?? 0, (n, v) => ({ ...(n as CG), angle: v }));
      number('centerU', 'Centre U', 'mm', (n, ctx) => ctx.num((n as CG).center[0]), (n, u) => ({ ...(n as CG), center: [u, (n as CG).center[1]] }));
      number('centerV', 'Centre V', 'mm', (n, ctx) => ctx.num((n as CG).center[1]), (n, v) => ({ ...(n as CG), center: [(n as CG).center[0], v] }));
      return out;
    }
    case 'sheet-half-shear': {
      type HS = Extract<ModelNode, { kind: 'sheet-half-shear' }>;
      out.push({
        kind: 'choice', key: 'shape', label: 'Shape',
        options: SHEET_HALF_SHEAR_SHAPE_OPTIONS,
        get: n => self<HS>(n).shape ?? 'round',
        set: (n, v) => {
          const cur = self<HS>(n);
          const shape = v === 'obround' ? 'obround' : 'round';
          return replace(n, i, {
            ...cur,
            shape,
            ...(shape === 'obround' && cur.slotLength === undefined ? { slotLength: typeof cur.diameter === 'number' ? Math.max(cur.diameter + 4, cur.diameter * 2) : 14 } : {}),
          });
        },
      });
      number('diameter', 'Dowel Ø / width', 'mm', (n, ctx) => ctx.num((n as HS).diameter), (n, v) => ({ ...(n as HS), diameter: Math.max(1.5, v) }));
      if ((node.shape ?? 'round') === 'obround') {
        number('slotLength', 'Obround length', 'mm', (n, ctx) => ctx.num((n as HS).slotLength ?? 14), (n, v) => ({ ...(n as HS), slotLength: Math.max(3, v) }));
      }
      number('depth', 'Shear depth', 'mm', (n, ctx) => ctx.num((n as HS).depth), (n, v) => ({ ...(n as HS), depth: Math.max(0.2, v) }));
      if ((node.shape ?? 'round') !== 'obround') {
        number('chamfer', 'Tip chamfer', 'mm', (n, ctx) => ctx.num((n as HS).chamfer ?? 0), (n, v) => ({ ...(n as HS), chamfer: Math.max(0, v) }));
      }
      out.push({
        kind: 'choice', key: 'recess', label: 'Opposite recess',
        options: SHEET_HALF_SHEAR_RECESS_OPTIONS,
        get: n => self<HS>(n).recess === false ? 'no' : 'yes',
        set: (n, v) => replace(n, i, { ...self<HS>(n), recess: v !== 'no' }),
      });
      out.push({
        kind: 'choice', key: 'direction', label: 'Direction',
        options: SHEET_HALF_SHEAR_DIRECTION_OPTIONS,
        get: n => self<HS>(n).direction === 'down' ? 'down' : 'up',
        set: (n, v) => replace(n, i, { ...self<HS>(n), direction: v === 'down' ? 'down' : 'up' }),
      });
      if ((node.shape ?? 'round') === 'obround') {
        number('angle', 'Rotation', '°', n => (n as HS).angle ?? 0, (n, v) => ({ ...(n as HS), angle: v }));
      }
      number('centerU', 'Centre U', 'mm', (n, ctx) => ctx.num((n as HS).center[0]), (n, u) => ({ ...(n as HS), center: [u, (n as HS).center[1]] }));
      number('centerV', 'Centre V', 'mm', (n, ctx) => ctx.num((n as HS).center[1]), (n, v) => ({ ...(n as HS), center: [(n as HS).center[0], v] }));
      return out;
    }
    case 'sheet-lance-tab': {
      type LT = Extract<ModelNode, { kind: 'sheet-lance-tab' }>;
      number('length', 'Tab length', 'mm', (n, ctx) => ctx.num((n as LT).length), (n, v) => ({ ...(n as LT), length: Math.max(4, v) }));
      number('width', 'Tab width', 'mm', (n, ctx) => ctx.num((n as LT).width), (n, v) => ({ ...(n as LT), width: Math.max(2.5, v) }));
      number('bendAngle', 'Bend angle', '°', n => (n as LT).bendAngle ?? 90, (n, v) => ({ ...(n as LT), bendAngle: Math.min(90, Math.max(20, v)) }));
      number('holeDiameter', 'Hole Ø (0: solid)', 'mm', (n, ctx) => ctx.num((n as LT).holeDiameter ?? 0), (n, v) => ({ ...(n as LT), holeDiameter: Math.max(0, v) }));
      out.push({
        kind: 'choice', key: 'direction', label: 'Direction',
        options: SHEET_LANCE_TAB_DIRECTION_OPTIONS,
        get: n => self<LT>(n).direction === 'down' ? 'down' : 'up',
        set: (n, v) => replace(n, i, { ...self<LT>(n), direction: v === 'down' ? 'down' : 'up' }),
      });
      number('angle', 'Rotation', '°', n => (n as LT).angle ?? 0, (n, v) => ({ ...(n as LT), angle: v }));
      number('centerU', 'Centre U', 'mm', (n, ctx) => ctx.num((n as LT).center[0]), (n, u) => ({ ...(n as LT), center: [u, (n as LT).center[1]] }));
      number('centerV', 'Centre V', 'mm', (n, ctx) => ctx.num((n as LT).center[1]), (n, v) => ({ ...(n as LT), center: [(n as LT).center[0], v] }));
      return out;
    }
    case 'sheet-flat-cut': {
      type FC = Extract<ModelNode, { kind: 'sheet-flat-cut' }>;
      out.push({
        kind: 'choice', key: 'shape', label: 'Cut shape',
        options: SHEET_FLAT_CUT_SHAPE_CHOICE_OPTIONS,
        get: n => self<FC>(n).shape,
        set: (n, v) => {
          const cur = self<FC>(n);
          const shape = (v === 'rectangle' || v === 'slot' ? v : 'circle') as FC['shape'];
          if (shape === 'circle') {
            return replace(n, i, { ...cur, shape, diameter: cur.diameter ?? cur.width ?? 12 });
          }
          if (shape === 'rectangle') {
            return replace(n, i, { ...cur, shape, width: cur.width ?? cur.diameter ?? 12, height: cur.height ?? cur.width ?? 10 });
          }
          return replace(n, i, { ...cur, shape, length: cur.length ?? 18, width: cur.width ?? cur.diameter ?? 8 });
        },
      });
      if (node.shape === 'circle') {
        number('diameter', 'Diameter', 'mm', (n, ctx) => ctx.num((n as FC).diameter ?? 12), (n, v) => ({ ...(n as FC), diameter: Math.max(2, v) }));
      } else if (node.shape === 'rectangle') {
        number('width', 'Width', 'mm', (n, ctx) => ctx.num((n as FC).width ?? 12), (n, v) => ({ ...(n as FC), width: Math.max(2, v) }));
        number('height', 'Height', 'mm', (n, ctx) => ctx.num((n as FC).height ?? 10), (n, v) => ({ ...(n as FC), height: Math.max(2, v) }));
        number('angleDeg', 'Rotation', '°', n => (n as FC).angleDeg ?? 0, (n, v) => ({ ...(n as FC), angleDeg: v }));
      } else {
        number('length', 'Slot length', 'mm', (n, ctx) => ctx.num((n as FC).length ?? 18), (n, v) => ({ ...(n as FC), length: Math.max(4, v) }));
        number('width', 'Width', 'mm', (n, ctx) => ctx.num((n as FC).width ?? 8), (n, v) => ({ ...(n as FC), width: Math.max(2, v) }));
        number('angleDeg', 'Rotation', '°', n => (n as FC).angleDeg ?? 0, (n, v) => ({ ...(n as FC), angleDeg: v }));
      }
      number('centerU', 'Flat X', 'mm', (n, ctx) => ctx.num((n as FC).center[0]), (n, u) => ({ ...(n as FC), center: [u, (n as FC).center[1]] }));
      number('centerV', 'Flat Y', 'mm', (n, ctx) => ctx.num((n as FC).center[1]), (n, v) => ({ ...(n as FC), center: [(n as FC).center[0], v] }));
      return out;
    }
    case 'defeature': {
      type DF = Extract<ModelNode, { kind: 'defeature' }>;
      const readLimit = (opt: boolean | Record<string, number | undefined> | undefined, key: string): number =>
        typeof opt === 'object' && opt !== null ? Number(opt[key] ?? 0) : opt === true ? 999 : 0;
      number('holeMaxDiameter', 'Max hole Ø (0: keep)', 'mm', n => readLimit((n as DF).removeHoles, 'maxDiameter'), (n, v) => {
        const cur = { ...(n as DF) };
        if (v > 0) cur.removeHoles = { maxDiameter: v };
        else delete cur.removeHoles;
        return cur;
      });
      number('filletMaxRadius', 'Max fillet R (0: keep)', 'mm', n => readLimit((n as DF).removeFillets, 'maxRadius'), (n, v) => {
        const cur = { ...(n as DF) };
        if (v > 0) cur.removeFillets = { maxRadius: v };
        else delete cur.removeFillets;
        return cur;
      });
      number('chamferMaxWidth', 'Max chamfer W (0: keep)', 'mm', n => readLimit((n as DF).removeChamfers, 'maxWidth'), (n, v) => {
        const cur = { ...(n as DF) };
        if (v > 0) cur.removeChamfers = { maxWidth: v };
        else delete cur.removeChamfers;
        return cur;
      });
      number('pocketMaxDepth', 'Max pocket depth (0: keep)', 'mm', n => readLimit((n as DF).removePockets, 'maxDepth'), (n, v) => {
        const cur = { ...(n as DF) };
        if (v > 0) cur.removePockets = { maxDepth: v };
        else delete cur.removePockets;
        return cur;
      });
      number('bossMaxDiameter', 'Max boss Ø (0: keep)', 'mm', n => readLimit((n as DF).removeBosses, 'maxDiameter'), (n, v) => {
        const cur = { ...(n as DF) };
        if (v > 0) cur.removeBosses = { maxDiameter: v };
        else delete cur.removeBosses;
        return cur;
      });
      return out;
    }
    case 'split-line': {
      type SL = Extract<ModelNode, { kind: 'split-line' }>;
      out.push({
        kind: 'choice', key: 'mode', label: 'Split mode',
        options: SPLIT_LINE_MODE_CHOICE_OPTIONS,
        get: n => self<SL>(n).mode,
        set: (n, v) => {
          const cur = self<SL>(n);
          const mode = (v === 'silhouette' || v === 'projection' ? v : 'intersection') as SL['mode'];
          return replace(n, i, { ...cur, mode });
        },
      });
      if (node.mode === 'intersection') {
        out.push({
          kind: 'choice', key: 'planeAxis', label: 'Cut plane axis',
          options: SPLIT_LINE_AXIS_CHOICE_OPTIONS,
          get: n => self<SL>(n).planeAxis ?? 'x',
          set: (n, v) => replace(n, i, { ...self<SL>(n), planeAxis: (v === 'y' || v === 'z' ? v : 'x') }),
        });
        number('planeOffset', 'Plane position', 'mm', (n, ctx) => ctx.num((n as SL).planeOffset ?? 0), (n, v) => ({ ...(n as SL), planeOffset: v }));
      } else {
        out.push({
          kind: 'choice', key: 'pullAxis', label: 'Pull direction',
          options: SPLIT_LINE_AXIS_CHOICE_OPTIONS,
          get: n => self<SL>(n).pullAxis ?? 'z',
          set: (n, v) => replace(n, i, { ...self<SL>(n), pullAxis: (v === 'x' || v === 'y' ? v : 'z') }),
        });
      }
      return out;
    }
    case 'sheet-dimple': {
      type D = Extract<ModelNode, { kind: 'sheet-dimple' }>;
      out.push({
        kind: 'choice', key: 'shape', label: 'Shape',
        options: DIMPLE_SHAPE_CHOICE_OPTIONS,
        get: n => self<D>(n).shape ?? 'round',
        set: (n, v) => {
          const cur = self<D>(n);
          const shape = v as 'round' | 'rectangle' | 'hex';
          return replace(n, i, {
            ...cur,
            shape,
            ...(shape === 'rectangle' && cur.length === undefined ? { length: typeof cur.size === 'number' ? Math.round(cur.size * 1.4) : 22 } : {}),
          });
        },
      });
      number('size', (node.shape ?? 'round') === 'rectangle' ? 'Width' : 'Diameter', 'mm', (n, ctx) => ctx.num((n as D).size), (n, v) => ({ ...(n as D), size: Math.max(4, v) }));
      if (node.shape === 'rectangle') {
        number('length', 'Length', 'mm', (n, ctx) => ctx.num((n as D).length ?? (n as D).size), (n, v) => ({ ...(n as D), length: Math.max(4, v) }));
      }
      number('depth', 'Depth', 'mm', (n, ctx) => ctx.num((n as D).depth), (n, v) => ({ ...(n as D), depth: Math.max(0.5, v) }));
      number('draftAngle', 'Draft angle', '°', n => (n as D).draftAngle ?? 0, (n, v) => ({ ...(n as D), draftAngle: Math.max(0, Math.min(60, v)) }));
      number('holeDiameter', 'Pilot hole Ø', 'mm', (n, ctx) => (n as D).holeDiameter !== undefined ? ctx.num((n as D).holeDiameter!) : 0, (n, v) => {
        const cur = { ...(n as D) };
        if (v > 0) cur.holeDiameter = v;
        else delete cur.holeDiameter;
        return cur;
      });
      if ((node.shape ?? 'round') !== 'round') {
        number('angle', 'Angle', '°', n => (n as D).angle ?? 0, (n, v) => ({ ...(n as D), angle: v }));
      }
      out.push({
        kind: 'choice', key: 'direction', label: 'Direction',
        options: SHEET_DIRECTION_UP_DOWN_OPTIONS,
        get: n => self<D>(n).direction ?? 'up',
        set: (n, v) => replace(n, i, { ...self<D>(n), direction: v as 'up' | 'down' }),
      });
      return out;
    }
    case 'sheet-convert': {
      type C = Extract<ModelNode, { kind: 'sheet-convert' }>;
      number('bendRadius', 'Bend radius', 'mm', (n, ctx) => ctx.num((n as C).bendRadius), (n, v) => ({ ...(n as C), bendRadius: Math.max(0.1, v) }));
      number('kFactor', 'K-factor', undefined, n => (n as C).kFactor ?? 0.5, (n, v) => ({ ...(n as C), kFactor: Math.max(0, Math.min(1, v)) }));
      return out;
    }
    case 'sheet-gusset': {
      type G = Extract<ModelNode, { kind: 'sheet-gusset' }>;
      out.push({
        kind: 'choice', key: 'profile', label: 'Profile',
        options: SHEET_GUSSET_PROFILE_CHOICE_OPTIONS,
        get: n => self<G>(n).profile ?? 'triangular',
        set: (n, v) => replace(n, i, { ...self<G>(n), profile: v === 'flat' ? 'flat' : 'triangular' }),
      });
      out.push({
        kind: 'choice', key: 'style', label: 'Style',
        options: SHEET_GUSSET_STYLE_CHOICE_OPTIONS,
        get: n => self<G>(n).stamped === false ? 'solid' : 'stamped',
        set: (n, v) => replace(n, i, { ...self<G>(n), stamped: v !== 'solid' }),
      });
      number('width', 'Width', 'mm', (n, ctx) => ctx.num((n as G).width), (n, v) => ({ ...(n as G), width: Math.max(1, v) }));
      number('leg1', 'Leg 1 length', 'mm', (n, ctx) => ctx.num((n as G).leg1), (n, v) => ({ ...(n as G), leg1: Math.max(2, v) }));
      number('leg2', 'Leg 2 length', 'mm', (n, ctx) => ctx.num((n as G).leg2 ?? (n as G).leg1), (n, v) => ({ ...(n as G), leg2: Math.max(2, v) }));
      number('count', 'Gussets', undefined, n => (n as G).count ?? 1, (n, v) => {
        const c = Math.max(1, Math.min(8, Math.round(v)));
        const cur = n as G;
        return { ...cur, count: c, ...(c > 1 && cur.spacing === undefined ? { spacing: typeof cur.width === 'number' ? cur.width + 6 : 16 } : {}) };
      }, { min: 1, max: 8 });
      if ((node.count ?? 1) > 1) {
        number('spacing', 'Spacing', 'mm', (n, ctx) => ctx.num((n as G).spacing ?? 16), (n, v) => ({ ...(n as G), spacing: Math.max(2, v) }));
      }
      number('offset', 'Offset', 'mm', (n, ctx) => (n as G).offset !== undefined ? ctx.num((n as G).offset!) : 0, (n, v) => ({ ...(n as G), offset: v }));
      return out;
    }
    case 'sheet-lofted-flange': {
      type LF = Extract<ModelNode, { kind: 'sheet-lofted-flange' }>;
      type SK = Extract<ModelNode, { kind: 'sketch' }>;
      const skAIdx = node.sketchA;
      const skBIdx = node.sketchB;
      const skA = nodes[skAIdx];
      const skB = nodes[skBIdx];
      const sketchZ = (s: SK): number | null => {
        if (!s.plane) return 0;
        const nrm = s.plane.normal;
        return Math.abs(nrm[0]) < 1e-6 && Math.abs(nrm[1]) < 1e-6 && Math.abs(Math.abs(nrm[2]) - 1) < 1e-6
          ? s.plane.origin[2]
          : null;
      };
      if (skA?.kind === 'sketch' && skB?.kind === 'sketch') {
        const zA0 = sketchZ(skA);
        const zB0 = sketchZ(skB);
        if (zA0 !== null && zB0 !== null) {
          const sign = zB0 >= zA0 ? 1 : -1;
          out.push({
            kind: 'number', key: 'height', label: 'Height', unit: 'mm',
            get: n => {
              const a = n[skAIdx], b = n[skBIdx];
              if (a?.kind !== 'sketch' || b?.kind !== 'sketch') return 45;
              const za = sketchZ(a) ?? 0, zb = sketchZ(b) ?? 0;
              return Math.abs(zb - za);
            },
            set: (n, v) => {
              const a = n[skAIdx], b = n[skBIdx];
              if (a?.kind !== 'sketch' || b?.kind !== 'sketch') return [...n];
              const za = sketchZ(a) ?? 0;
              const h = Math.max(2, v);
              const prevPlane = b.plane ?? { origin: [0, 0, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number], xAxis: [1, 0, 0] as [number, number, number] };
              return replace(n, skBIdx, {
                ...b,
                plane: { ...prevPlane, origin: [prevPlane.origin[0], prevPlane.origin[1], za + sign * h] },
              });
            },
          });
        }
        if (skA.profile === 'circle') {
          out.push({
            kind: 'number', key: 'baseW', label: 'Base Ø', unit: 'mm',
            get: (n, ctx = EMPTY_DIM_CONTEXT) => {
              const a = n[skAIdx];
              return a?.kind === 'sketch' && a.profile === 'circle' ? 2 * ctx.num(a.radius) : 60;
            },
            set: (n, v) => {
              const a = n[skAIdx];
              if (a?.kind !== 'sketch' || a.profile !== 'circle') return [...n];
              return replace(n, skAIdx, { ...a, radius: Math.max(2, v / 2) });
            },
          });
        } else if (skA.profile === 'rectangle') {
          out.push({
            kind: 'number', key: 'baseW', label: 'Base width', unit: 'mm',
            get: (n, ctx = EMPTY_DIM_CONTEXT) => {
              const a = n[skAIdx];
              return a?.kind === 'sketch' && a.profile === 'rectangle' ? Math.abs(ctx.num(a.max[0]) - ctx.num(a.min[0])) : 60;
            },
            set: (n, v, ctx = EMPTY_DIM_CONTEXT) => {
              const a = n[skAIdx];
              if (a?.kind !== 'sketch' || a.profile !== 'rectangle') return [...n];
              const cx = (ctx.num(a.min[0]) + ctx.num(a.max[0])) / 2;
              const half = Math.max(2, v / 2);
              return replace(n, skAIdx, { ...a, min: [cx - half, a.min[1]], max: [cx + half, a.max[1]] });
            },
          });
          out.push({
            kind: 'number', key: 'baseD', label: 'Base depth', unit: 'mm',
            get: (n, ctx = EMPTY_DIM_CONTEXT) => {
              const a = n[skAIdx];
              return a?.kind === 'sketch' && a.profile === 'rectangle' ? Math.abs(ctx.num(a.max[1]) - ctx.num(a.min[1])) : 60;
            },
            set: (n, v, ctx = EMPTY_DIM_CONTEXT) => {
              const a = n[skAIdx];
              if (a?.kind !== 'sketch' || a.profile !== 'rectangle') return [...n];
              const cy = (ctx.num(a.min[1]) + ctx.num(a.max[1])) / 2;
              const half = Math.max(2, v / 2);
              return replace(n, skAIdx, { ...a, min: [a.min[0], cy - half], max: [a.max[0], cy + half] });
            },
          });
        }
        if (skB.profile === 'circle') {
          out.push({
            kind: 'number', key: 'topD', label: 'Top Ø', unit: 'mm',
            get: (n, ctx = EMPTY_DIM_CONTEXT) => {
              const b = n[skBIdx];
              return b?.kind === 'sketch' && b.profile === 'circle' ? 2 * ctx.num(b.radius) : 36;
            },
            set: (n, v) => {
              const b = n[skBIdx];
              if (b?.kind !== 'sketch' || b.profile !== 'circle') return [...n];
              return replace(n, skBIdx, { ...b, radius: Math.max(2, v / 2) });
            },
          });
        } else if (skB.profile === 'rectangle') {
          out.push({
            kind: 'number', key: 'topD', label: 'Top width', unit: 'mm',
            get: (n, ctx = EMPTY_DIM_CONTEXT) => {
              const b = n[skBIdx];
              return b?.kind === 'sketch' && b.profile === 'rectangle' ? Math.abs(ctx.num(b.max[0]) - ctx.num(b.min[0])) : 36;
            },
            set: (n, v, ctx = EMPTY_DIM_CONTEXT) => {
              const b = n[skBIdx];
              if (b?.kind !== 'sketch' || b.profile !== 'rectangle') return [...n];
              const cx = (ctx.num(b.min[0]) + ctx.num(b.max[0])) / 2;
              const half = Math.max(2, v / 2);
              return replace(n, skBIdx, { ...b, min: [cx - half, b.min[1]], max: [cx + half, b.max[1]] });
            },
          });
          out.push({
            kind: 'number', key: 'topDepth', label: 'Top depth', unit: 'mm',
            get: (n, ctx = EMPTY_DIM_CONTEXT) => {
              const b = n[skBIdx];
              return b?.kind === 'sketch' && b.profile === 'rectangle' ? Math.abs(ctx.num(b.max[1]) - ctx.num(b.min[1])) : 36;
            },
            set: (n, v, ctx = EMPTY_DIM_CONTEXT) => {
              const b = n[skBIdx];
              if (b?.kind !== 'sketch' || b.profile !== 'rectangle') return [...n];
              const cy = (ctx.num(b.min[1]) + ctx.num(b.max[1])) / 2;
              const half = Math.max(2, v / 2);
              return replace(n, skBIdx, { ...b, min: [b.min[0], cy - half], max: [b.max[0], cy + half] });
            },
          });
        }
      }
      out.push({
        kind: 'choice', key: 'forming', label: 'Forming',
        options: SHEET_LOFTED_FORMING_CHOICE_OPTIONS,
        get: n => self<LF>(n).forming ?? 'bent',
        set: (n, v) => replace(n, i, { ...self<LF>(n), forming: v === 'formed' ? 'formed' : 'bent' }),
      });
      out.push({
        kind: 'choice', key: 'side', label: 'Thickness side',
        options: SHEET_LOFTED_SIDE_CHOICE_OPTIONS,
        get: n => self<LF>(n).side ?? 'outside',
        set: (n, v) => replace(n, i, { ...self<LF>(n), side: v === 'inside' || v === 'midplane' ? v : 'outside' }),
      });
      number('thickness', 'Thickness', 'mm', (n, ctx) => ctx.num((n as LF).thickness), (n, v) => ({ ...(n as LF), thickness: Math.max(0.2, v) }));
      number('bendRadius', 'Bend radius', 'mm', (n, ctx) => ctx.num((n as LF).bendRadius), (n, v) => ({ ...(n as LF), bendRadius: Math.max(0, v) }));
      if ((node.forming ?? 'bent') !== 'formed') {
        number('facetsPerQuarter', 'Facets / corner', undefined, n => (n as LF).facetsPerQuarter ?? 3, (n, v) => ({ ...(n as LF), facetsPerQuarter: Math.max(1, Math.min(12, Math.round(v))) }), { min: 1, max: 12 });
      }
      number('seamGap', 'Seam gap', 'mm', (n, ctx) => (n as LF).seamGap !== undefined ? ctx.num((n as LF).seamGap!) : 0, (n, v) => ({ ...(n as LF), seamGap: Math.max(0, v) }));
      number('kFactor', 'K-factor', undefined, n => (n as LF).kFactor ?? 0.44, (n, v) => ({ ...(n as LF), kFactor: Math.max(0, Math.min(1, v)) }));
      return out;
    }
    case 'sheet-perforate': {
      type PF = Extract<ModelNode, { kind: 'sheet-perforate' }>;
      out.push({
        kind: 'choice', key: 'pattern', label: 'Pattern',
        options: SHEET_PERFORATE_PATTERN_OPTIONS,
        get: n => self<PF>(n).pattern,
        set: (n, v) => {
          const pat = v as PF['pattern'];
          const cur = self<PF>(n);
          const next: PF = { ...cur, pattern: pat };
          if (pat === 'slotted') {
            next.slotLength ??= typeof cur.holeSize === 'number' ? cur.holeSize * 2 : 10;
          } else {
            delete next.slotLength;
          }
          return replace(n, i, next);
        },
      });
      number('holeSize', 'Hole size', 'mm', (n, ctx) => ctx.num((n as PF).holeSize), (n, v) => ({ ...(n as PF), holeSize: v }));
      if (node.pattern === 'slotted') {
        number('slotLength', 'Slot length', 'mm', (n, ctx) => ctx.num((n as PF).slotLength ?? 10), (n, v) => ({ ...(n as PF), slotLength: v }));
      }
      number('pitch', 'Pitch', 'mm', (n, ctx) => ctx.num((n as PF).pitch), (n, v) => ({ ...(n as PF), pitch: v }));
      number('pitchY', 'Row pitch (0: match Pitch)', 'mm', (n, ctx) => (n as PF).pitchY !== undefined ? ctx.num((n as PF).pitchY!) : 0, (n, v) => {
        const next = { ...(n as PF) };
        if (v > 0) next.pitchY = v;
        else delete next.pitchY;
        return next;
      });
      number('margin', 'Margin', 'mm', (n, ctx) => ctx.num((n as PF).margin ?? 0), (n, v) => ({ ...(n as PF), margin: v }));
      number('bendMargin', 'Bend clearance', 'mm', (n, ctx) => ctx.num((n as PF).bendMargin ?? (n as PF).margin ?? 0), (n, v) => ({ ...(n as PF), bendMargin: v }));
      number('angle', 'Angle', '°', n => (n as PF).angle ?? (n as PF).angleDegrees ?? 0, (n, v) => { const next = { ...(n as PF), angle: v }; delete next.angleDegrees; return next; });
      return out;
    }
    case 'tab-and-slot': {
      type TS = Extract<ModelNode, { kind: 'tab-and-slot' }>;
      number('length', 'Tab length', 'mm', (n, ctx) => ctx.num((n as TS).length), (n, v) => ({ ...(n as TS), length: v }));
      number('height', 'Tab height', 'mm', (n, ctx) => ctx.num((n as TS).height), (n, v) => ({ ...(n as TS), height: v }));
      if (node.count !== undefined) number('count', 'Tab count', undefined, n => (n as TS).count ?? 1, (n, v) => ({ ...(n as TS), count: Math.max(1, Math.round(v)) }));
      if (node.pitch !== undefined) number('pitch', 'Pitch', 'mm', (n, ctx) => ctx.num((n as TS).pitch ?? 10), (n, v) => ({ ...(n as TS), pitch: v }));
      number('edgeOffset', 'Edge offset', 'mm', (n, ctx) => ctx.num((n as TS).edgeOffset ?? 0), (n, v) => ({ ...(n as TS), edgeOffset: v }));
      number('clearance', 'Slot clearance', 'mm', (n, ctx) => ctx.num((n as TS).clearance ?? 0), (n, v) => ({ ...(n as TS), clearance: v }));
      if (node.through === false && node.slotDepth !== undefined) {
        number('slotDepth', 'Slot depth', 'mm', (n, ctx) => ctx.num((n as TS).slotDepth ?? 4), (n, v) => ({ ...(n as TS), slotDepth: v }));
      }
      return out;
    }
    case 'finger-joint': {
      type FJ = Extract<ModelNode, { kind: 'finger-joint' }>;
      if (node.fingerCount !== undefined) number('fingerCount', 'Finger count', undefined, n => (n as FJ).fingerCount ?? 5, (n, v) => ({ ...(n as FJ), fingerCount: Math.max(2, Math.round(v)) }));
      if (node.fingerWidth !== undefined) number('fingerWidth', 'Finger width', 'mm', (n, ctx) => ctx.num((n as FJ).fingerWidth ?? 12), (n, v) => ({ ...(n as FJ), fingerWidth: v }));
      number('clearance', 'Kerf clearance', 'mm', (n, ctx) => ctx.num((n as FJ).clearance ?? 0), (n, v) => ({ ...(n as FJ), clearance: v }));
      out.push({
        kind: 'choice', key: 'startWithTab', label: 'Plate A starts',
        options: FINGER_JOINT_START_OPTIONS,
        get: n => self<FJ>(n).startWithTab === false ? 'slot' : 'tab',
        set: (n, v) => replace(n, i, { ...self<FJ>(n), startWithTab: v !== 'slot' }),
      });
      return out;
    }
    case 'dogbone': {
      type DB = Extract<ModelNode, { kind: 'dogbone' }>;
      number('bitDiameter', 'Bit diameter', 'mm', (n, ctx) => ctx.num((n as DB).bitDiameter), (n, v) => ({ ...(n as DB), bitDiameter: v }));
      out.push({
        kind: 'choice', key: 'style', label: 'Relief style',
        options: DOGBONE_STYLE_OPTIONS,
        get: n => self<DB>(n).style ?? 'classic-dogbone',
        set: (n, v) => {
          const next = { ...self<DB>(n), style: v as 'classic-dogbone' | 't-bone' | 'minimal' };
          if (v !== 't-bone') delete next.flip;
          return replace(n, i, next);
        },
      });
      if ((node.style ?? 'classic-dogbone') === 't-bone') {
        out.push({
          kind: 'choice', key: 'flip', label: 'Flush wall',
          options: DOGBONE_FLUSH_WALL_OPTIONS,
          get: n => self<DB>(n).flip ? 'flip' : 'auto',
          set: (n, v) => {
            const next = { ...self<DB>(n) };
            if (v === 'flip') next.flip = true; else delete next.flip;
            return replace(n, i, next);
          },
        });
      }
      return out;
    }
    default:
      return null;
  }
}
