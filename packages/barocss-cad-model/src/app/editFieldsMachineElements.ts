// Edit fields for gears, bearings, shafts, linkages, cams, and COTS hardware.
import { dimNumber, ISO_FASTENER_DIMS, type ModelNode } from '../doc/types';
import { unwrapTransformNodeIndex } from '../doc/graph';
import type { BearingAssemblyInput } from '../engine/bearingContext';
import { helixOf } from '../engine/part';
import { EMPTY_DIM_CONTEXT, makeNumberAdder, replace, type EditScope, type Nodes, type RawEditField } from './editFieldContext';
import { insideDistance, meanConeDistance, meshDistance } from './editFieldGearMath';
import { bearingHousingOptions, bearingHousingPatch, bearingHousingValue } from './shaftCommands';

import { T_SLOT_NUT_STYLE_CHOICE_OPTIONS, RACK_ROOT_OPTIONS, INTERNAL_GEAR_ROOT_OPTIONS, TURNBUCKLE_STYLE_OPTIONS, CORNER_BRACKET_GUSSET_OPTIONS, CORNER_BRACKET_HOLES_OPTIONS, ROD_END_STYLE_OPTIONS, SPUR_GEAR_ROOT_OPTIONS, HAND_RIGHT_LEFT_OPTIONS, HAND_LEFT_RIGHT_OPTIONS, CHAIN_LINKS_OPTIONS, SPRING_HOOKS_OPTIONS, SPRING_ENDS_OPTIONS, RATCHET_HAND_CHOICE_OPTIONS, SHAFT_COLLAR_STYLE_OPTIONS, EYE_BOLT_STYLE_OPTIONS, PIPE_FLANGE_STYLE_OPTIONS, LOBED_KNOB_POCKET_OPTIONS } from './editFieldsMechanicalChoices';

export function editFieldsMachineElements(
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
    case 'rack': {
      const k = (n: ModelNode) => n as typeof node;
      if (!node.mesh) number('m', 'Module', 'mm', (n, ctx) => ctx.num(k(n).module), (n, v) => k(n).mesh ? n : ({ ...k(n), module: v }));
      if (!node.mesh) number('pa', 'Pressure angle α', '°', n => k(n).pressureAngle ?? 20, (n, v) => { const next = { ...k(n) }; if (Math.abs(v - 20) < 1e-12) delete next.pressureAngle; else next.pressureAngle = v; return next; });
      number('z', 'Teeth', undefined, n => k(n).teeth, (n, v) => ({ ...k(n), teeth: Math.round(v) }));
      number('b', 'Face width', 'mm', (n, ctx) => ctx.num(k(n).faceWidth), (n, v) => ({ ...k(n), faceWidth: v }));
      number('h', 'Height', 'mm', (n, ctx) => ctx.num(k(n).height), (n, v) => ({ ...k(n), height: v }));
      number('ds', 'Thinner by', 'mm', (n, ctx) => ctx.num(k(n).thicknessReduction ?? 0), (n, v) => ({ ...k(n), thicknessReduction: v }));
      out.push({
        kind: 'choice', key: 'root', label: 'Root', options: RACK_ROOT_OPTIONS, get: n => self<typeof node>(n).generator,
        set: (n, v) => { const next = { ...self<typeof node>(n), generator: v as 'spur-rack@0' | 'spur-rack@1' }; if (v !== 'spur-rack@1') delete next.rootFillet; return replace(n, i, next); },
      });
      const rootDefault = (n: Nodes) => {
        const rack = self<typeof node>(n), parent = rack.mesh ? n[rack.mesh.gear] : undefined;
        const module = rack.mesh ? parent?.kind === 'gear' ? parent.module : NaN : rack.module;
        return 0.38 * dimNumber(module, parameters);
      };
      if (node.generator === 'spur-rack@1') out.push({
        kind: 'number', key: 'rf', label: 'Root fillet', unit: 'mm',
        get: (n, ctx = EMPTY_DIM_CONTEXT) => self<typeof node>(n).rootFillet !== undefined ? ctx.num(self<typeof node>(n).rootFillet!) : rootDefault(n),
        set: (n, v) => { const next = { ...self<typeof node>(n) }; if (Math.abs(v - rootDefault(n)) < 1e-12) delete next.rootFillet; else next.rootFillet = v; return replace(n, i, next); },
      });
      if (!node.mesh) number('ang', 'Angle', '°', n => k(n).angle ?? 0, (n, v) => ({ ...k(n), angle: v }));
      else {
        number('dir', 'Direction', '°', n => k(n).mesh!.direction ?? -90, (n, v) => ({ ...k(n), mesh: { ...k(n).mesh!, direction: v } }));
        number('ph', 'Slide', 'mm', (n, ctx) => ctx.num(k(n).mesh!.phase ?? 0), (n, v) => ({ ...k(n), mesh: { ...k(n).mesh!, phase: v } }));
      }
      return out;
    }
    case 'internal-gear': {
      const g = (n: ModelNode) => n as typeof node;
      number('m', node.helixAngle ? 'Normal module' : 'Module', 'mm', (n, ctx) => ctx.num(g(n).module), (n, v) => ({ ...g(n), module: v }));
      number('pa', 'Pressure angle α', '°', n => g(n).pressureAngle ?? 20, (n, v) => { const next = { ...g(n) }; if (Math.abs(v - 20) < 1e-12) delete next.pressureAngle; else next.pressureAngle = v; return next; });
      number('helix', 'Helix angle β', '°', n => g(n).helixAngle ?? 0, (n, v) => { const next = { ...g(n) }; if (v) { next.helixAngle = v; next.hand ??= 'right'; } else { delete next.helixAngle; delete next.hand; } return next; });
      if (node.helixAngle) out.push({ kind: 'choice', key: 'hand', label: 'Hand', options: HAND_RIGHT_LEFT_OPTIONS, get: n => self<typeof node>(n).hand ?? 'right', set: (n, v) => replace(n, i, { ...self<typeof node>(n), hand: v as 'right' | 'left' }) });
      number('z', 'Teeth', undefined, n => g(n).teeth, (n, v) => ({ ...g(n), teeth: Math.round(v) }));
      number('b', 'Face width', 'mm', (n, ctx) => ctx.num(g(n).faceWidth), (n, v) => ({ ...g(n), faceWidth: v }));
      number('rim', 'Rim Ø', 'mm', (n, ctx) => ctx.num(g(n).rim), (n, v) => ({ ...g(n), rim: v }));
      number('shift', 'Profile shift x', undefined, n => g(n).profileShift ?? 0, (n, v) => { const next = { ...g(n) }; delete next.shiftDefault; if (v) next.profileShift = v; else delete next.profileShift; return next; });
      number('ds', 'Thinner by', 'mm', (n, ctx) => ctx.num(g(n).thicknessReduction ?? 0), (n, v) => ({ ...g(n), thicknessReduction: v }));
      number('x', 'Centre X', 'mm', n => g(n).center?.[0] ?? 0, (n, v) => ({ ...g(n), center: [v, g(n).center?.[1] ?? 0] as [number, number] }));
      number('y', 'Centre Y', 'mm', n => g(n).center?.[1] ?? 0, (n, v) => ({ ...g(n), center: [g(n).center?.[0] ?? 0, v] as [number, number] }));
      number('z', 'At Z', 'mm', (n, ctx) => ctx.num(g(n).from ?? 0), (n, v) => { const next = { ...g(n) }; if (v) next.from = v; else delete next.from; return next; });
      number('rot', 'Rotation', '°', n => g(n).rotation ?? 0, (n, v) => ({ ...g(n), rotation: v }));
      if (!node.helixAngle) {
        out.push({
          kind: 'choice', key: 'root', label: 'Root', options: INTERNAL_GEAR_ROOT_OPTIONS, get: n => self<typeof node>(n).generator,
          set: (n, v) => { const next = { ...self<typeof node>(n), generator: v as 'internal-gear@0' | 'internal-gear@1' }; if (v === 'internal-gear@1') next.cutter ??= { teeth: 24 }; else delete next.cutter; return replace(n, i, next); },
        });
        if (node.cutter) {
          number('cz', 'Cutter teeth', undefined, n => g(n).cutter?.teeth ?? 24, (n, v) => ({ ...g(n), cutter: { ...g(n).cutter!, teeth: Math.round(v) } }));
          number('cx', 'Cutter shift x0', undefined, n => g(n).cutter?.shift ?? 0, (n, v) => { const c = { ...g(n).cutter! }; if (v) c.shift = v; else delete c.shift; return { ...g(n), cutter: c }; });
          number('cr', 'Cutter tip radius (0: the estimate)', 'mm', (n, ctx) => ctx.num(g(n).cutter?.tipRadius ?? 0), (n, v) => { const c = { ...g(n).cutter! }; if (v) c.tipRadius = v; else delete c.tipRadius; return { ...g(n), cutter: c }; });
        }
      }
      return out;
    }
    case 'bearing': {
      const value = (ns: Nodes) => { const n = ns[i] as Extract<ModelNode, { kind: 'bearing' }>; return n.housingRef ? bearingHousingValue(n.housingRef) : n.housing === undefined ? 'none' : String(n.housing); };
      const options = bearingHousingOptions(nodes.slice(0, i), bearingAssembly, bearingAssembly ? undefined : scope?.context), current = value(nodes);
      if (!options.some(o => o.value === current)) options.push({ value: current, label: `Current housing: ${current}` });
      out.push({
        kind: 'choice', key: 'housing', label: 'Housing', options, get: value, set: (ns, v) => {
          const n = { ...ns[i] } as Extract<ModelNode, { kind: 'bearing' }>; delete n.housing; delete n.housingRef;
          return replace(ns, i, { ...n, ...bearingHousingPatch(v) });
        },
      });
      const own = bearingAssembly?.owner === 'base' ? bearingAssembly.root : bearingAssembly?.root.instances?.find(p => p.id === bearingAssembly.owner)?.doc;
      const classes = [...new Set([...(bearingAssembly?.root.fits?.tables ?? []), ...(own?.fits?.tables ?? []), ...(scope?.fits?.tables ?? [])].flatMap(t => t.rows.map(r => r.class)))];
      for (const [key, label, capital] of [['shaftClass', 'Shaft seat class', false], ['housingClass', 'Housing seat class', true]] as const) {
        const current = (node as Extract<ModelNode, { kind: 'bearing' }>)[key], choices = [{ value: 'none', label: 'None' }, ...classes.filter(c => capital ? /^[A-Z]/.test(c) : /^[a-z]/.test(c)).map(c => ({ value: c, label: c }))];
        if (current && !choices.some(c => c.value === current)) choices.push({ value: current, label: current });
        out.push({
          kind: 'choice', key, label, options: choices, get: ns => (ns[i] as Extract<ModelNode, { kind: 'bearing' }>)[key] ?? 'none', set: (ns, value) => {
            const next = { ...ns[i] } as Extract<ModelNode, { kind: 'bearing' }>; if (value === 'none') delete next[key]; else next[key] = value;
            return replace(ns, i, next);
          },
        });
      }
      return out;
    }
    case 'pin': {
      for (const [key, property, label] of [
        ['d', 'diameter', "Ø (0: the hole's)"], ['L', 'length', 'Length (0: shaft step diameter)'],
      ] as const) number(key, label, 'mm', n => n.kind === 'pin' ? n[property] ?? 0 : NaN, (n, value) => {
        if (n.kind !== 'pin') return n;
        const next = { ...n };
        if (value === 0) delete next[property]; else next[property] = value;
        return next;
      });
      return out;
    }
    case 'shaft': {
      const g = (n: ModelNode) => n as typeof node;
      node.steps.forEach((_, k) => {
        const step = (n: ModelNode, patch: Partial<typeof node.steps[number]>) => ({ ...g(n), steps: g(n).steps.map((s, j) => j === k ? { ...s, ...patch } : s) });
        number(`d${k + 1}`, `Step ${k + 1} Ø`, 'mm', (n, ctx) => ctx.num(g(n).steps[k].diameter), (n, v) => step(n, { diameter: v }));
        number(`l${k + 1}`, `Step ${k + 1} length`, 'mm', (n, ctx) => ctx.num(g(n).steps[k].length), (n, v) => step(n, { length: v }));
        node.steps[k].keyseats?.forEach((_, j) => {
          const seat = (n: ModelNode, patch: Record<string, number>) => step(n, { keyseats: g(n).steps[k].keyseats!.map((x, idx) => idx === j ? { ...x, ...patch } : x) });
          number(`k${k + 1}.${j + 1}b`, `Keyseat (step ${k + 1}) width`, 'mm', n => g(n).steps[k].keyseats![j].width, (n, v) => seat(n, { width: v }));
          number(`k${k + 1}.${j + 1}t`, `Keyseat (step ${k + 1}) depth`, 'mm', n => g(n).steps[k].keyseats![j].depth, (n, v) => seat(n, { depth: v }));
          number(`k${k + 1}.${j + 1}l`, `Keyseat (step ${k + 1}) length`, 'mm', n => g(n).steps[k].keyseats![j].length, (n, v) => seat(n, { length: v }));
          number(`keyseatOffset${k}.${j}`, `Keyseat ${j + 1} (step ${k + 1}) from step start`, 'mm', n => g(n).steps[k].keyseats![j].offset, (n, v) => seat(n, { offset: v }));
        });
        node.steps[k].grooves?.forEach((_, j) => {
          const groove = (n: ModelNode, patch: Record<string, number>) => step(n, { grooves: g(n).steps[k].grooves!.map((x, idx) => idx === j ? { ...x, ...patch } : x) });
          number(`g${k + 1}.${j + 1}d`, `Groove (step ${k + 1}) Ø`, 'mm', n => g(n).steps[k].grooves![j].diameter, (n, v) => groove(n, { diameter: v }));
          number(`g${k + 1}.${j + 1}w`, `Groove (step ${k + 1}) width`, 'mm', n => g(n).steps[k].grooves![j].width, (n, v) => groove(n, { width: v }));
          if (node.steps[k].grooves!.length === 1) number(`grooveOffset${k}.${j}`, `Groove ${j + 1} (step ${k + 1}) from step start`, 'mm', n => g(n).steps[k].grooves![j].at, (n, v) => groove(n, { at: v }));
        });
      });
      number('r', 'Shoulder fillets', 'mm', n => g(n).steps.find(s => s.fillet)?.fillet ?? 0, (n, v) => ({ ...g(n), steps: g(n).steps.map((s, j) => { const x = { ...s }; if (v > 0 && j < g(n).steps.length - 1) x.fillet = v; else delete x.fillet; return x; }) }));
      number('c', 'End chamfers', 'mm', n => g(n).chamfers?.[0] ?? 0, (n, v) => { const x = { ...g(n) }; if (v > 0) x.chamfers = [v, v]; else delete x.chamfers; return x; });
      if (node.holes?.length) {
        node.holes.forEach((_, j) => {
          const patchHole = (n: ModelNode, patch: Partial<NonNullable<typeof node.holes>[number]>) => {
            const nextHoles = (g(n).holes ?? []).map((h, idx) => idx === j ? { ...h, ...patch } : h);
            return { ...g(n), holes: nextHoles };
          };
          number(`h${j + 1}d`, `Cross hole ${j + 1} Ø`, 'mm', n => g(n).holes?.[j]?.diameter ?? 0, (n, v) => {
            if (!(v > 0)) {
              const rest = (g(n).holes ?? []).filter((_, idx) => idx !== j);
              const next = { ...g(n) };
              if (rest.length) next.holes = rest; else delete next.holes;
              return next;
            }
            return patchHole(n, { diameter: v });
          });
          number(`h${j + 1}z`, `Cross hole ${j + 1} at Z`, 'mm', n => g(n).holes?.[j]?.at ?? 0, (n, v) => v > 0 ? patchHole(n, { at: v }) : g(n));
          number(`h${j + 1}a`, `Cross hole ${j + 1} angle`, '°', n => g(n).holes?.[j]?.angle ?? 0, (n, v) => patchHole(n, { angle: v }));
        });
      } else {
        number('hd', 'Cross hole Ø (0: none)', 'mm', () => 0, (n, v) => {
          if (!(v > 0)) return g(n);
          const totalLen = g(n).steps.reduce((acc, s) => acc + (typeof s.length === 'number' ? s.length : 0), 0);
          return { ...g(n), holes: [{ diameter: v, at: Math.max(1, totalLen / 2) }] };
        });
      }
      number('rot', 'Rotation', '°', n => g(n).rotation ?? 0, (n, v) => ({ ...g(n), rotation: v }));
      return out;
    }
    case 'sprocket': case 'pulley': case 'coupling': case 'belt': {
      const g = (n: ModelNode) => n as Record<string, unknown> & ModelNode, has = (k: string) => (node as Record<string, unknown>)[k] !== undefined;
      const keyed = (key: string, label: string, unit: 'mm' | '°' | undefined, k: string, drop = false) => number(key, label, unit, n => Number(g(n)[k] ?? 0), (n, v) => { const next = { ...g(n) }; if (drop && !(v > 0)) delete next[k]; else next[k] = v; return next as ModelNode; });
      if (node.kind === 'sprocket') { keyed('teeth', 'Teeth', undefined, 'teeth'); keyed('tip', 'Tip Ø', 'mm', 'tip'); keyed('w', 'Tooth width', 'mm', 'width'); }
      if (node.kind === 'pulley') { if (has('teeth')) keyed('teeth', 'Grooves (teeth)', undefined, 'teeth'); if (has('diameter')) keyed('d', 'Diameter', 'mm', 'diameter'); if (has('grooves')) keyed('n', 'Grooves', undefined, 'grooves'); if (has('width')) keyed('w', 'Face width', 'mm', 'width'); }
      if (node.kind === 'sprocket' || node.kind === 'pulley') keyed('bore', 'Bore Ø (0: none)', 'mm', 'bore', true);
      const chainLinksEditable = (n: Nodes): boolean => {
        const belt = n[i];
        if (belt?.kind !== 'belt' || !belt.row || belt.wheels.length !== 2 || belt.wheels[0] === belt.wheels[1]
          || !belt.wheels.every(index => Number.isInteger(index) && index >= 0 && index < i && n[index]?.kind === 'sprocket' && (n[index] as Extract<ModelNode, { kind: 'sprocket' }>).row === belt.row)) return false;
        if (!scope?.doc) return true;
        const rows = scope.doc.drives?.rows.filter(row => row.id === belt.row) ?? [];
        return rows.length === 1 && rows[0].kind === 'chain';
      };
      if (node.kind === 'belt' && chainLinksEditable(nodes)) out.push({ kind: 'choice', key: 'links', label: 'Links (a chain)', options: CHAIN_LINKS_OPTIONS, get: n => self<typeof node>(n).rounding ?? 'whole', set: (n, v) => chainLinksEditable(n) ? replace(n, i, { ...self<typeof node>(n), rounding: v as 'whole' | 'even' }) : [...n] });
      if (node.kind !== 'belt') {
        number('x', 'Centre X', 'mm', n => ((g(n).center as [number, number] | undefined)?.[0]) ?? 0, (n, v) => ({ ...g(n), center: [v, ((g(n).center as [number, number] | undefined)?.[1]) ?? 0] as [number, number] } as ModelNode));
        number('y', 'Centre Y', 'mm', n => ((g(n).center as [number, number] | undefined)?.[1]) ?? 0, (n, v) => ({ ...g(n), center: [((g(n).center as [number, number] | undefined)?.[0]) ?? 0, v] as [number, number] } as ModelNode));
        number('z', 'At Z', 'mm', n => Number(g(n).from ?? 0), (n, v) => { const next = { ...g(n) }; if (v) next.from = v; else delete next.from; return next as ModelNode; });
        keyed('rot', 'Rotation', '°', 'rotation');
      }
      return out;
    }
    case 'pipe-flange': {
      type F = Extract<ModelNode, { kind: 'pipe-flange' }>;
      out.push({
        kind: 'choice', key: 'style', label: 'Style',
        options: PIPE_FLANGE_STYLE_OPTIONS,
        get: n => self<F>(n).style ?? 'slip-on',
        set: (n, v) => {
          const cur = self<F>(n);
          const style = v === 'weld-neck' || v === 'blind' ? v : 'slip-on';
          return replace(n, i, {
            ...cur,
            style,
            ...(style !== 'blind' ? { boreDiameter: cur.boreDiameter ?? 35, hubDiameter: cur.hubDiameter ?? 54, hubHeight: cur.hubHeight ?? 14 } : {}),
            ...(style === 'weld-neck' ? { neckDiameter: cur.neckDiameter ?? 44 } : {}),
          });
        },
      });
      number('outerDiameter', 'Flange OD', 'mm', (n, ctx) => ctx.num((n as F).outerDiameter), (n, outerDiameter) => ({ ...(n as F), outerDiameter }));
      number('flangeThickness', 'Flange thickness', 'mm', (n, ctx) => ctx.num((n as F).flangeThickness), (n, flangeThickness) => ({ ...(n as F), flangeThickness }));
      if ((node.style ?? 'slip-on') !== 'blind') {
        number('boreDiameter', 'Bore Ø', 'mm', (n, ctx) => ctx.num((n as F).boreDiameter ?? 35), (n, boreDiameter) => ({ ...(n as F), boreDiameter }));
      }
      number('boltCircleDiameter', 'Bolt circle (PCD)', 'mm', (n, ctx) => ctx.num((n as F).boltCircleDiameter), (n, boltCircleDiameter) => ({ ...(n as F), boltCircleDiameter }));
      number('boltCount', 'Bolt count', undefined, n => (n as F).boltCount ?? 6, (n, boltCount) => ({ ...(n as F), boltCount: Math.round(boltCount) }), { min: 3, max: 16 });
      number('boltHoleDiameter', 'Bolt hole Ø', 'mm', (n, ctx) => ctx.num((n as F).boltHoleDiameter), (n, boltHoleDiameter) => ({ ...(n as F), boltHoleDiameter }));
      number('raisedFaceDiameter', 'Raised face Ø', 'mm', (n, ctx) => (n as F).raisedFaceDiameter !== undefined ? ctx.num((n as F).raisedFaceDiameter!) : 0, (n, raisedFaceDiameter) => {
        const next = { ...(n as F) };
        if (raisedFaceDiameter > 0) next.raisedFaceDiameter = raisedFaceDiameter;
        else delete next.raisedFaceDiameter;
        return next;
      });
      number('raisedFaceHeight', 'Raised face height', 'mm', (n, ctx) => (n as F).raisedFaceHeight !== undefined ? ctx.num((n as F).raisedFaceHeight!) : 0, (n, raisedFaceHeight) => {
        const next = { ...(n as F) };
        if (raisedFaceHeight > 0) next.raisedFaceHeight = raisedFaceHeight;
        else delete next.raisedFaceHeight;
        return next;
      });
      if ((node.style ?? 'slip-on') !== 'blind') {
        number('hubDiameter', 'Hub base Ø', 'mm', (n, ctx) => ctx.num((n as F).hubDiameter ?? 54), (n, hubDiameter) => ({ ...(n as F), hubDiameter }));
        number('hubHeight', 'Hub height', 'mm', (n, ctx) => ctx.num((n as F).hubHeight ?? 14), (n, hubHeight) => ({ ...(n as F), hubHeight }));
      }
      if (node.style === 'weld-neck') {
        number('neckDiameter', 'Weld-neck top Ø', 'mm', (n, ctx) => ctx.num((n as F).neckDiameter ?? 44), (n, neckDiameter) => ({ ...(n as F), neckDiameter }));
      }
      number('rotation', 'Rotation', '°', n => (n as F).rotation ?? 0, (n, rotation) => ({ ...(n as F), rotation }));
      return out;
    }
    case 'lobed-knob': {
      type K = Extract<ModelNode, { kind: 'lobed-knob' }>;
      number('outerDiameter', 'Outer Ø', 'mm', (n, ctx) => ctx.num((n as K).outerDiameter), (n, outerDiameter) => ({ ...(n as K), outerDiameter }));
      number('gripHeight', 'Grip height', 'mm', (n, ctx) => ctx.num((n as K).gripHeight), (n, gripHeight) => ({ ...(n as K), gripHeight }));
      number('lobeCount', 'Lobes', undefined, n => (n as K).lobeCount ?? 5, (n, lobeCount) => ({ ...(n as K), lobeCount: Math.round(lobeCount) }), { min: 3, max: 8 });
      number('scallopRadius', 'Scallop radius', 'mm', (n, ctx) => ctx.num((n as K).scallopRadius ?? 8), (n, scallopRadius) => ({ ...(n as K), scallopRadius }));
      number('scallopDepth', 'Scallop depth', 'mm', (n, ctx) => ctx.num((n as K).scallopDepth ?? 5.5), (n, scallopDepth) => ({ ...(n as K), scallopDepth }));
      number('hubHeight', 'Hub height (0 = flat)', 'mm', (n, ctx) => ctx.num((n as K).hubHeight ?? 10), (n, hubHeight) => ({ ...(n as K), hubHeight }));
      if (Number(node.hubHeight ?? 10) > 0) {
        number('hubDiameter', 'Hub Ø', 'mm', (n, ctx) => ctx.num((n as K).hubDiameter ?? 22), (n, hubDiameter) => ({ ...(n as K), hubDiameter }));
      }
      number('boreDiameter', 'Shaft bore Ø', 'mm', (n, ctx) => ctx.num((n as K).boreDiameter ?? 6.4), (n, boreDiameter) => ({ ...(n as K), boreDiameter }));
      if (Number(node.boreDiameter ?? 6.4) > 0) {
        number('boreDepth', 'Bore depth (0 = through)', 'mm', (n, ctx) => (n as K).boreDepth !== undefined ? ctx.num((n as K).boreDepth!) : 0, (n, boreDepth) => {
          const next = { ...(n as K) };
          if (boreDepth > 0) next.boreDepth = boreDepth;
          else delete next.boreDepth;
          return next;
        });
      }
      out.push({
        kind: 'choice', key: 'pocketSide', label: 'Hex pocket',
        options: LOBED_KNOB_POCKET_OPTIONS,
        get: n => self<K>(n).pocketSide ?? 'top',
        set: (n, v) => {
          const cur = self<K>(n);
          const pocketSide = v === 'bottom' || v === 'none' ? v : 'top';
          return replace(n, i, {
            ...cur,
            pocketSide,
            ...(pocketSide !== 'none' ? { hexAcrossFlats: cur.hexAcrossFlats ?? 10.2, hexDepth: cur.hexDepth ?? 5.5 } : {}),
          });
        },
      });
      if ((node.pocketSide ?? 'top') !== 'none') {
        number('hexAcrossFlats', 'Hex across flats', 'mm', (n, ctx) => ctx.num((n as K).hexAcrossFlats ?? 10.2), (n, hexAcrossFlats) => ({ ...(n as K), hexAcrossFlats }));
        number('hexDepth', 'Hex pocket depth', 'mm', (n, ctx) => ctx.num((n as K).hexDepth ?? 5.5), (n, hexDepth) => ({ ...(n as K), hexDepth }));
      }
      number('topChamfer', 'Top chamfer', 'mm', (n, ctx) => ctx.num((n as K).topChamfer ?? 1.5), (n, topChamfer) => ({ ...(n as K), topChamfer }));
      number('rotation', 'Rotation', '°', n => (n as K).rotation ?? 0, (n, rotation) => ({ ...(n as K), rotation }));
      return out;
    }
    case 'ratchet-wheel': {
      type R = Extract<ModelNode, { kind: 'ratchet-wheel' }>;
      out.push({
        kind: 'choice', key: 'hand', label: 'Drive hand',
        options: RATCHET_HAND_CHOICE_OPTIONS,
        get: n => self<R>(n).hand ?? 'ccw',
        set: (n, v) => replace(n, i, { ...self<R>(n), hand: v === 'cw' ? 'cw' : 'ccw' }),
      });
      number('outerDiameter', 'Outer Ø', 'mm', (n, ctx) => ctx.num((n as R).outerDiameter), (n, outerDiameter) => ({ ...(n as R), outerDiameter }));
      number('toothCount', 'Teeth', undefined, n => (n as R).toothCount ?? 16, (n, toothCount) => ({ ...(n as R), toothCount: Math.round(toothCount) }), { min: 6, max: 60 });
      number('toothDepth', 'Tooth depth', 'mm', (n, ctx) => ctx.num((n as R).toothDepth), (n, toothDepth) => ({ ...(n as R), toothDepth }));
      number('thickness', 'Wheel thickness', 'mm', (n, ctx) => ctx.num((n as R).thickness), (n, thickness) => ({ ...(n as R), thickness }));
      number('tipLand', 'Tip land', 'mm', (n, ctx) => ctx.num((n as R).tipLand ?? 1.5), (n, tipLand) => ({ ...(n as R), tipLand }));
      number('rakeAngle', 'Catch rake', '°', n => (n as R).rakeAngle ?? 12, (n, rakeAngle) => ({ ...(n as R), rakeAngle }));
      number('hubHeight', 'Hub height (0: flat)', 'mm', (n, ctx) => (n as R).hubHeight !== undefined ? ctx.num((n as R).hubHeight!) : 0, (n, hubHeight) => {
        const cur = n as R;
        if (hubHeight > 0) return { ...cur, hubHeight, hubDiameter: cur.hubDiameter ?? 26 };
        const next: R = { ...cur, hubHeight: 0 };
        delete next.hubDiameter;
        return next;
      });
      if ((node.hubHeight !== undefined ? dimNumber(node.hubHeight, parameters) : 0) > 0) {
        number('hubDiameter', 'Hub Ø', 'mm', (n, ctx) => ctx.num((n as R).hubDiameter ?? 26), (n, hubDiameter) => ({ ...(n as R), hubDiameter }));
      }
      number('boreDiameter', 'Bore Ø (0: solid)', 'mm', (n, ctx) => (n as R).boreDiameter !== undefined ? ctx.num((n as R).boreDiameter!) : 0, (n, boreDiameter) => {
        const cur = n as R;
        if (boreDiameter > 0) return { ...cur, boreDiameter };
        const next: R = { ...cur, boreDiameter: 0 };
        delete next.keywayWidth;
        delete next.keywayDepth;
        return next;
      });
      if ((node.boreDiameter !== undefined ? dimNumber(node.boreDiameter, parameters) : 0) > 0) {
        number('keywayWidth', 'Keyway width', 'mm', (n, ctx) => (n as R).keywayWidth !== undefined ? ctx.num((n as R).keywayWidth!) : 0, (n, keywayWidth) => {
          const cur = n as R;
          if (keywayWidth > 0) return { ...cur, keywayWidth, keywayDepth: cur.keywayDepth ?? 1.8 };
          const next: R = { ...cur };
          delete next.keywayWidth;
          delete next.keywayDepth;
          return next;
        });
        if ((node.keywayWidth !== undefined ? dimNumber(node.keywayWidth, parameters) : 0) > 0) {
          number('keywayDepth', 'Keyway depth', 'mm', (n, ctx) => (n as R).keywayDepth !== undefined ? ctx.num((n as R).keywayDepth!) : 0, (n, keywayDepth) => {
            const cur = n as R;
            if (keywayDepth > 0) return { ...cur, keywayDepth };
            const next: R = { ...cur };
            delete next.keywayDepth;
            return next;
          });
        }
      }
      number('rotation', 'Rotation', '°', n => (n as R).rotation ?? 0, (n, rotation) => ({ ...(n as R), rotation }));
      return out;
    }
    case 'geneva-wheel': {
      type G = Extract<ModelNode, { kind: 'geneva-wheel' }>;
      number('slotCount', 'Slots (stations)', undefined, n => (n as G).slotCount ?? 6, (n, slotCount) => ({ ...(n as G), slotCount: Math.round(slotCount) }), { min: 3, max: 12 });
      number('centerDistance', 'Center distance', 'mm', (n, ctx) => ctx.num((n as G).centerDistance), (n, centerDistance) => ({ ...(n as G), centerDistance }));
      number('pinDiameter', 'Drive pin Ø', 'mm', (n, ctx) => ctx.num((n as G).pinDiameter), (n, pinDiameter) => ({ ...(n as G), pinDiameter }));
      number('slotClearance', 'Slot clearance', 'mm', (n, ctx) => ctx.num((n as G).slotClearance ?? 0.2), (n, slotClearance) => ({ ...(n as G), slotClearance }));
      number('thickness', 'Wheel thickness', 'mm', (n, ctx) => ctx.num((n as G).thickness), (n, thickness) => ({ ...(n as G), thickness }));
      number('lockingRadius', 'Locking R (0: auto)', 'mm', (n, ctx) => (n as G).lockingRadius !== undefined ? ctx.num((n as G).lockingRadius!) : 0, (n, lockingRadius) => {
        const cur = n as G;
        if (lockingRadius > 0) return { ...cur, lockingRadius };
        const next: G = { ...cur };
        delete next.lockingRadius;
        return next;
      });
      number('hubHeight', 'Hub height (0: flat)', 'mm', (n, ctx) => (n as G).hubHeight !== undefined ? ctx.num((n as G).hubHeight!) : 0, (n, hubHeight) => {
        const cur = n as G;
        if (hubHeight > 0) return { ...cur, hubHeight, hubDiameter: cur.hubDiameter ?? 24 };
        const next: G = { ...cur, hubHeight: 0 };
        delete next.hubDiameter;
        return next;
      });
      if ((node.hubHeight !== undefined ? dimNumber(node.hubHeight, parameters) : 0) > 0) {
        number('hubDiameter', 'Hub Ø', 'mm', (n, ctx) => ctx.num((n as G).hubDiameter ?? 24), (n, hubDiameter) => ({ ...(n as G), hubDiameter }));
      }
      number('boreDiameter', 'Bore Ø (0: solid)', 'mm', (n, ctx) => (n as G).boreDiameter !== undefined ? ctx.num((n as G).boreDiameter!) : 0, (n, boreDiameter) => {
        const cur = n as G;
        if (boreDiameter > 0) return { ...cur, boreDiameter };
        const next: G = { ...cur, boreDiameter: 0 };
        delete next.keywayWidth;
        delete next.keywayDepth;
        return next;
      });
      if ((node.boreDiameter !== undefined ? dimNumber(node.boreDiameter, parameters) : 0) > 0) {
        number('keywayWidth', 'Keyway width', 'mm', (n, ctx) => (n as G).keywayWidth !== undefined ? ctx.num((n as G).keywayWidth!) : 0, (n, keywayWidth) => {
          const cur = n as G;
          if (keywayWidth > 0) return { ...cur, keywayWidth, keywayDepth: cur.keywayDepth ?? 1.4 };
          const next: G = { ...cur };
          delete next.keywayWidth;
          delete next.keywayDepth;
          return next;
        });
        if ((node.keywayWidth !== undefined ? dimNumber(node.keywayWidth, parameters) : 0) > 0) {
          number('keywayDepth', 'Keyway depth', 'mm', (n, ctx) => (n as G).keywayDepth !== undefined ? ctx.num((n as G).keywayDepth!) : 0, (n, keywayDepth) => {
            const cur = n as G;
            if (keywayDepth > 0) return { ...cur, keywayDepth };
            const next: G = { ...cur };
            delete next.keywayDepth;
            return next;
          });
        }
      }
      number('rotation', 'Rotation', '°', n => (n as G).rotation ?? 0, (n, rotation) => ({ ...(n as G), rotation }));
      return out;
    }
    case 'handwheel': {
      type H = Extract<ModelNode, { kind: 'handwheel' }>;
      number('outerDiameter', 'Outer Ø', 'mm', (n, ctx) => ctx.num((n as H).outerDiameter), (n, outerDiameter) => ({ ...(n as H), outerDiameter }));
      number('rimDiameter', 'Rim section Ø', 'mm', (n, ctx) => ctx.num((n as H).rimDiameter ?? 14), (n, rimDiameter) => ({ ...(n as H), rimDiameter }));
      number('spokeCount', 'Spokes', undefined, n => (n as H).spokeCount ?? 3, (n, spokeCount) => ({ ...(n as H), spokeCount: Math.round(spokeCount) }), { min: 2, max: 6 });
      number('spokeWidth', 'Spoke width', 'mm', (n, ctx) => ctx.num((n as H).spokeWidth ?? 10), (n, spokeWidth) => ({ ...(n as H), spokeWidth }));
      number('spokeThickness', 'Spoke thickness', 'mm', (n, ctx) => ctx.num((n as H).spokeThickness ?? 8), (n, spokeThickness) => ({ ...(n as H), spokeThickness }));
      number('hubDiameter', 'Hub Ø', 'mm', (n, ctx) => ctx.num((n as H).hubDiameter ?? 28), (n, hubDiameter) => ({ ...(n as H), hubDiameter }));
      number('hubHeight', 'Hub height', 'mm', (n, ctx) => ctx.num((n as H).hubHeight ?? 24), (n, hubHeight) => ({ ...(n as H), hubHeight }));
      number('boreDiameter', 'Bore Ø (0: solid)', 'mm', (n, ctx) => (n as H).boreDiameter !== undefined ? ctx.num((n as H).boreDiameter!) : 12, (n, boreDiameter) => {
        const cur = n as H;
        if (boreDiameter > 0) return { ...cur, boreDiameter };
        const next: H = { ...cur, boreDiameter: 0 };
        delete next.keywayWidth;
        delete next.keywayDepth;
        return next;
      });
      if ((node.boreDiameter !== undefined ? dimNumber(node.boreDiameter, parameters) : 12) > 0) {
        number('keywayWidth', 'Keyway width', 'mm', (n, ctx) => (n as H).keywayWidth !== undefined ? ctx.num((n as H).keywayWidth!) : 0, (n, keywayWidth) => {
          const cur = n as H;
          if (keywayWidth > 0) return { ...cur, keywayWidth, keywayDepth: cur.keywayDepth ?? 1.8 };
          const next: H = { ...cur };
          delete next.keywayWidth;
          delete next.keywayDepth;
          return next;
        });
        if ((node.keywayWidth !== undefined ? dimNumber(node.keywayWidth, parameters) : 0) > 0) {
          number('keywayDepth', 'Keyway depth', 'mm', (n, ctx) => (n as H).keywayDepth !== undefined ? ctx.num((n as H).keywayDepth!) : 0, (n, keywayDepth) => {
            const cur = n as H;
            if (keywayDepth > 0) return { ...cur, keywayDepth };
            const next: H = { ...cur };
            delete next.keywayDepth;
            return next;
          });
        }
      }
      number('handleHeight', 'Handle height (0: none)', 'mm', (n, ctx) => (n as H).handleHeight !== undefined ? ctx.num((n as H).handleHeight!) : 36, (n, handleHeight) => {
        const cur = n as H;
        if (handleHeight > 0) return { ...cur, handleHeight, handleDiameter: cur.handleDiameter ?? 14 };
        const next: H = { ...cur, handleHeight: 0 };
        delete next.handleDiameter;
        return next;
      });
      if ((node.handleHeight !== undefined ? dimNumber(node.handleHeight, parameters) : 36) > 0) {
        number('handleDiameter', 'Handle grip Ø', 'mm', (n, ctx) => ctx.num((n as H).handleDiameter ?? 14), (n, handleDiameter) => ({ ...(n as H), handleDiameter }));
      }
      number('rotation', 'Rotation', '°', n => (n as H).rotation ?? 0, (n, rotation) => ({ ...(n as H), rotation }));
      return out;
    }
    case 'eye-bolt': {
      type E = Extract<ModelNode, { kind: 'eye-bolt' }>;
      out.push({
        kind: 'choice',
        key: 'style',
        label: 'Style',
        options: EYE_BOLT_STYLE_OPTIONS,
        get: n => self<E>(n).style ?? 'bolt',
        set: (n, v) => {
          const cur = self<E>(n);
          const style = v === 'nut' ? 'nut' as const : 'bolt' as const;
          return replace(n, i, {
            ...cur,
            style,
            ...(style === 'bolt'
              ? { shankDiameter: cur.shankDiameter ?? 12, shankLength: cur.shankLength ?? 22 }
              : { boreDiameter: cur.boreDiameter ?? 10, boreDepth: cur.boreDepth ?? 10 }),
          });
        },
      });
      number('eyeInnerDiameter', 'Eye inner Ø', 'mm', (n, ctx) => ctx.num((n as E).eyeInnerDiameter), (n, eyeInnerDiameter) => ({ ...(n as E), eyeInnerDiameter }));
      number('ringDiameter', 'Ring thickness', 'mm', (n, ctx) => ctx.num((n as E).ringDiameter), (n, ringDiameter) => ({ ...(n as E), ringDiameter }));
      number('shoulderDiameter', 'Shoulder Ø', 'mm', (n, ctx) => ctx.num((n as E).shoulderDiameter), (n, shoulderDiameter) => ({ ...(n as E), shoulderDiameter }));
      number('shoulderHeight', 'Shoulder height', 'mm', (n, ctx) => ctx.num((n as E).shoulderHeight), (n, shoulderHeight) => ({ ...(n as E), shoulderHeight }));
      if ((node.style ?? 'bolt') === 'bolt') {
        number('shankDiameter', 'Shank Ø', 'mm', (n, ctx) => ctx.num((n as E).shankDiameter ?? 12), (n, shankDiameter) => ({ ...(n as E), shankDiameter }));
        number('shankLength', 'Shank length', 'mm', (n, ctx) => ctx.num((n as E).shankLength ?? 22), (n, shankLength) => ({ ...(n as E), shankLength }));
      } else {
        number('boreDiameter', 'Base bore Ø', 'mm', (n, ctx) => ctx.num((n as E).boreDiameter ?? 10), (n, boreDiameter) => ({ ...(n as E), boreDiameter }));
        number('boreDepth', 'Bore depth', 'mm', (n, ctx) => ctx.num((n as E).boreDepth ?? 10), (n, boreDepth) => ({ ...(n as E), boreDepth }));
      }
      number('rotation', 'Rotation', '°', n => (n as E).rotation ?? 0, (n, rotation) => ({ ...(n as E), rotation }));
      return out;
    }    case 'shaft-collar': {
      type S = Extract<ModelNode, { kind: 'shaft-collar' }>;
      out.push({
        kind: 'choice',
        key: 'style',
        label: 'Style',
        options: SHAFT_COLLAR_STYLE_OPTIONS,
        get: n => self<S>(n).style ?? 'split-clamp',
        set: (n, v) => {
          const cur = self<S>(n);
          const style = v === 'set-screw' ? 'set-screw' as const : 'split-clamp' as const;
          return replace(n, i, {
            ...cur,
            style,
            ...(style === 'set-screw' ? { screwCount: cur.screwCount ?? 1 } : { slitWidth: cur.slitWidth ?? 2.0 }),
          });
        },
      });
      number('boreDiameter', 'Bore Ø', 'mm', (n, ctx) => ctx.num((n as S).boreDiameter), (n, boreDiameter) => ({ ...(n as S), boreDiameter }));
      number('outerDiameter', 'Outer Ø', 'mm', (n, ctx) => ctx.num((n as S).outerDiameter), (n, outerDiameter) => ({ ...(n as S), outerDiameter }));
      number('width', 'Width', 'mm', (n, ctx) => ctx.num((n as S).width), (n, width) => ({ ...(n as S), width }));
      number('chamfer', 'End chamfer', 'mm', (n, ctx) => ctx.num((n as S).chamfer ?? 1.0), (n, chamfer) => ({ ...(n as S), chamfer }));
      number('screwDiameter', 'Screw Ø', 'mm', (n, ctx) => ctx.num((n as S).screwDiameter ?? 4.5), (n, screwDiameter) => ({ ...(n as S), screwDiameter }));
      if ((node.style ?? 'split-clamp') === 'set-screw') {
        number('screwCount', 'Set screws (1–2)', undefined, n => (n as S).screwCount ?? 1, (n, screwCount) => ({ ...(n as S), screwCount: Math.round(screwCount) }), { min: 1, max: 2 });
      } else {
        number('slitWidth', 'Clamp slit width', 'mm', (n, ctx) => ctx.num((n as S).slitWidth ?? 2.0), (n, slitWidth) => ({ ...(n as S), slitWidth }));
      }
      number('rotation', 'Rotation', '°', n => (n as S).rotation ?? 0, (n, rotation) => ({ ...(n as S), rotation }));
      return out;
    }
    case 'bellcrank': {
      type BC = Extract<ModelNode, { kind: 'bellcrank' }>;
      number('armAngle', 'Arm angle', '°', n => (n as BC).armAngle ?? 90, (n, armAngle) => ({ ...(n as BC), armAngle }), { min: 60, max: 180 });
      number('arm1Length', 'Arm 1 length', 'mm', (n, ctx) => ctx.num((n as BC).arm1Length), (n, arm1Length) => ({ ...(n as BC), arm1Length }));
      number('arm2Length', 'Arm 2 length', 'mm', (n, ctx) => ctx.num((n as BC).arm2Length), (n, arm2Length) => ({ ...(n as BC), arm2Length }));
      number('thickness', 'Plate thickness', 'mm', (n, ctx) => ctx.num((n as BC).thickness), (n, thickness) => ({ ...(n as BC), thickness }));
      number('pivotOuterDiameter', 'Pivot outer Ø', 'mm', (n, ctx) => ctx.num((n as BC).pivotOuterDiameter ?? 24), (n, pivotOuterDiameter) => ({ ...(n as BC), pivotOuterDiameter }));
      number('pivotBoreDiameter', 'Pivot bore Ø (0: solid)', 'mm', (n, ctx) => ctx.num((n as BC).pivotBoreDiameter ?? 10), (n, pivotBoreDiameter) => {
        const cur = n as BC;
        if (pivotBoreDiameter > 0) return { ...cur, pivotBoreDiameter };
        const next: BC = { ...cur, pivotBoreDiameter: 0 };
        delete next.keywayWidth;
        delete next.keywayDepth;
        return next;
      });
      number('endOuterDiameter', 'End boss Ø', 'mm', (n, ctx) => ctx.num((n as BC).endOuterDiameter ?? 16), (n, endOuterDiameter) => ({ ...(n as BC), endOuterDiameter }));
      number('endBoreDiameter', 'End pin Ø (0: solid)', 'mm', (n, ctx) => ctx.num((n as BC).endBoreDiameter ?? 6), (n, endBoreDiameter) => ({ ...(n as BC), endBoreDiameter }));
      number('hubHeight', 'Pivot hub height (0: flat)', 'mm', (n, ctx) => ctx.num((n as BC).hubHeight ?? 6), (n, hubHeight) => ({ ...(n as BC), hubHeight: Math.max(0, hubHeight) }));
      number('slotLength', 'Adjust slot length (0: solid)', 'mm', (n, ctx) => (n as BC).slotLength !== undefined ? ctx.num((n as BC).slotLength!) : 0, (n, slotLength) => {
        const cur = n as BC;
        if (slotLength > 0) return { ...cur, slotLength, slotWidth: cur.slotWidth ?? 5 };
        const next: BC = { ...cur };
        delete next.slotLength;
        delete next.slotWidth;
        return next;
      });
      if ((node.slotLength !== undefined ? dimNumber(node.slotLength, parameters) : 0) > 0) {
        number('slotWidth', 'Adjust slot width', 'mm', (n, ctx) => ctx.num((n as BC).slotWidth ?? 5), (n, slotWidth) => ({ ...(n as BC), slotWidth }));
      }
      if ((node.pivotBoreDiameter !== undefined ? dimNumber(node.pivotBoreDiameter, parameters) : 10) > 0) {
        number('keywayWidth', 'Keyway width', 'mm', (n, ctx) => (n as BC).keywayWidth !== undefined ? ctx.num((n as BC).keywayWidth!) : 0, (n, keywayWidth) => {
          const cur = n as BC;
          if (keywayWidth > 0) return { ...cur, keywayWidth, keywayDepth: cur.keywayDepth ?? 1.4 };
          const next: BC = { ...cur };
          delete next.keywayWidth;
          delete next.keywayDepth;
          return next;
        });
        if ((node.keywayWidth !== undefined ? dimNumber(node.keywayWidth, parameters) : 0) > 0) {
          number('keywayDepth', 'Keyway depth', 'mm', (n, ctx) => (n as BC).keywayDepth !== undefined ? ctx.num((n as BC).keywayDepth!) : 0, (n, keywayDepth) => {
            const cur = n as BC;
            if (keywayDepth > 0) return { ...cur, keywayDepth };
            const next: BC = { ...cur };
            delete next.keywayDepth;
            return next;
          });
        }
      }
      number('rotation', 'Rotation', '°', n => (n as BC).rotation ?? 0, (n, rotation) => ({ ...(n as BC), rotation }));
      return out;
    }
    case 'clevis-fork': {
      type CF = Extract<ModelNode, { kind: 'clevis-fork' }>;
      number('forkLength', 'Fork length', 'mm', (n, ctx) => ctx.num((n as CF).forkLength), (n, forkLength) => ({ ...(n as CF), forkLength }));
      number('forkWidth', 'Fork width', 'mm', (n, ctx) => ctx.num((n as CF).forkWidth), (n, forkWidth) => ({ ...(n as CF), forkWidth }));
      number('forkHeight', 'Fork height', 'mm', (n, ctx) => ctx.num((n as CF).forkHeight), (n, forkHeight) => ({ ...(n as CF), forkHeight }));
      number('slotWidth', 'Tang slot width', 'mm', (n, ctx) => ctx.num((n as CF).slotWidth), (n, slotWidth) => ({ ...(n as CF), slotWidth }));
      number('slotDepth', 'Tang slot depth', 'mm', (n, ctx) => ctx.num((n as CF).slotDepth), (n, slotDepth) => ({ ...(n as CF), slotDepth }));
      number('pinBoreDiameter', 'Pin bore Ø (0: solid)', 'mm', (n, ctx) => ctx.num((n as CF).pinBoreDiameter ?? 10), (n, pinBoreDiameter) => ({ ...(n as CF), pinBoreDiameter: Math.max(0, pinBoreDiameter) }));
      number('shankLength', 'Shank length (0: weld-on)', 'mm', (n, ctx) => ctx.num((n as CF).shankLength ?? 16), (n, shankLength) => {
        const cur = n as CF;
        if (shankLength > 0) return { ...cur, shankLength };
        const next: CF = { ...cur, shankLength: 0, rodBoreDiameter: 0 };
        delete next.rodBoreDepth;
        return next;
      });
      if ((node.shankLength !== undefined ? dimNumber(node.shankLength, parameters) : 16) > 0) {
        number('shankDiameter', 'Shank Ø', 'mm', (n, ctx) => ctx.num((n as CF).shankDiameter ?? 18), (n, shankDiameter) => ({ ...(n as CF), shankDiameter }));
        number('rodBoreDiameter', 'Rod bore Ø (0: solid stud)', 'mm', (n, ctx) => ctx.num((n as CF).rodBoreDiameter ?? 10), (n, rodBoreDiameter) => {
          const cur = n as CF;
          if (rodBoreDiameter > 0) return { ...cur, rodBoreDiameter, rodBoreDepth: cur.rodBoreDepth ?? 14 };
          const next: CF = { ...cur, rodBoreDiameter: 0 };
          delete next.rodBoreDepth;
          return next;
        });
        if ((node.rodBoreDiameter !== undefined ? dimNumber(node.rodBoreDiameter, parameters) : 10) > 0) {
          number('rodBoreDepth', 'Rod bore depth', 'mm', (n, ctx) => ctx.num((n as CF).rodBoreDepth ?? 14), (n, rodBoreDepth) => ({ ...(n as CF), rodBoreDepth }));
        }
      }
      number('rotation', 'Rotation', '°', n => (n as CF).rotation ?? 0, (n, rotation) => ({ ...(n as CF), rotation }));
      return out;
    }
    case 'turnbuckle': {
      type TB = Extract<ModelNode, { kind: 'turnbuckle' }>;
      out.push({
        kind: 'choice', key: 'style', label: 'Style',
        options: TURNBUCKLE_STYLE_OPTIONS,
        get: n => (self<TB>(n).style ?? 'open-body'),
        set: (n, v) => {
          const cur = self<TB>(n);
          const style = v === 'hex-body' ? 'hex-body' : 'open-body';
          return replace(n, i, {
            ...cur,
            style,
            ...(style === 'hex-body'
              ? { windowWidth: cur.windowWidth !== undefined && dimNumber(cur.windowWidth, parameters) <= dimNumber(cur.bodyWidth, parameters) - 4 ? cur.windowWidth : 6 }
              : {
                  bodyHeight: cur.bodyHeight ?? 14,
                  windowLength: cur.windowLength ?? 44,
                  windowWidth: cur.windowWidth ?? 14,
                  bossDiameter: cur.bossDiameter ?? 18,
                  bossLength: cur.bossLength ?? 16,
                }),
          });
        },
      });
      const isHex = node.style === 'hex-body';
      number('bodyLength', 'Body length', 'mm', (n, ctx) => ctx.num((n as TB).bodyLength), (n, bodyLength) => ({ ...(n as TB), bodyLength }));
      number('bodyWidth', isHex ? 'Hex across flats' : 'Frame width', 'mm', (n, ctx) => ctx.num((n as TB).bodyWidth), (n, bodyWidth) => ({ ...(n as TB), bodyWidth }));
      if (!isHex) {
        number('bodyHeight', 'Frame thickness', 'mm', (n, ctx) => ctx.num((n as TB).bodyHeight ?? 14), (n, bodyHeight) => ({ ...(n as TB), bodyHeight }));
        number('windowLength', 'Window length', 'mm', (n, ctx) => ctx.num((n as TB).windowLength ?? 44), (n, windowLength) => ({ ...(n as TB), windowLength }));
        number('windowWidth', 'Window width', 'mm', (n, ctx) => ctx.num((n as TB).windowWidth ?? 14), (n, windowWidth) => ({ ...(n as TB), windowWidth }));
        number('bossLength', 'End boss length (0: flat)', 'mm', (n, ctx) => ctx.num((n as TB).bossLength ?? 16), (n, bossLength) => ({ ...(n as TB), bossLength: Math.max(0, bossLength) }));
        if ((node.bossLength !== undefined ? dimNumber(node.bossLength, parameters) : 16) > 0) {
          number('bossDiameter', 'End boss Ø', 'mm', (n, ctx) => ctx.num((n as TB).bossDiameter ?? 18), (n, bossDiameter) => ({ ...(n as TB), bossDiameter }));
        }
      } else {
        number('windowWidth', 'Cross-hole Ø (0: solid)', 'mm', (n, ctx) => ctx.num((n as TB).windowWidth ?? 6), (n, windowWidth) => ({ ...(n as TB), windowWidth: Math.max(0, windowWidth) }));
      }
      number('boreDiameter', 'Axial bore Ø (0: solid)', 'mm', (n, ctx) => ctx.num((n as TB).boreDiameter ?? 10), (n, boreDiameter) => ({ ...(n as TB), boreDiameter: Math.max(0, boreDiameter) }));
      number('rotation', 'Rotation', '°', n => (n as TB).rotation ?? 0, (n, rotation) => ({ ...(n as TB), rotation }));
      return out;
    }
    case 'pillow-block': {
      type PB = Extract<ModelNode, { kind: 'pillow-block' }>;
      number('boreDiameter', 'Bearing bore Ø', 'mm', (n, ctx) => ctx.num((n as PB).boreDiameter), (n, boreDiameter) => ({ ...(n as PB), boreDiameter }));
      number('housingOuterDiameter', 'Housing outer Ø', 'mm', (n, ctx) => ctx.num((n as PB).housingOuterDiameter), (n, housingOuterDiameter) => ({ ...(n as PB), housingOuterDiameter }));
      number('centerHeight', 'Shaft center height', 'mm', (n, ctx) => ctx.num((n as PB).centerHeight), (n, centerHeight) => ({ ...(n as PB), centerHeight }));
      number('housingWidth', 'Housing width', 'mm', (n, ctx) => ctx.num((n as PB).housingWidth), (n, housingWidth) => ({ ...(n as PB), housingWidth }));
      number('baseLength', 'Base length', 'mm', (n, ctx) => ctx.num((n as PB).baseLength), (n, baseLength) => ({ ...(n as PB), baseLength }));
      number('baseWidth', 'Base width', 'mm', (n, ctx) => ctx.num((n as PB).baseWidth), (n, baseWidth) => ({ ...(n as PB), baseWidth }));
      number('baseThickness', 'Base thickness', 'mm', (n, ctx) => ctx.num((n as PB).baseThickness), (n, baseThickness) => ({ ...(n as PB), baseThickness }));
      number('boltHoleDiameter', 'Bolt hole Ø (0: none)', 'mm', (n, ctx) => ctx.num((n as PB).boltHoleDiameter ?? 10), (n, boltHoleDiameter) => ({ ...(n as PB), boltHoleDiameter: Math.max(0, boltHoleDiameter) }));
      if ((node.boltHoleDiameter !== undefined ? dimNumber(node.boltHoleDiameter, parameters) : 10) > 0) {
        number('boltSpacing', 'Bolt spacing', 'mm', (n, ctx) => ctx.num((n as PB).boltSpacing ?? 90), (n, boltSpacing) => ({ ...(n as PB), boltSpacing }));
        number('boltSlotLength', 'Bolt slot travel (0: round)', 'mm', (n, ctx) => ctx.num((n as PB).boltSlotLength ?? 6), (n, boltSlotLength) => ({ ...(n as PB), boltSlotLength: Math.max(0, boltSlotLength) }));
      }
      number('greaseBossHeight', 'Grease boss height (0: none)', 'mm', (n, ctx) => ctx.num((n as PB).greaseBossHeight ?? 5), (n, greaseBossHeight) => ({ ...(n as PB), greaseBossHeight: Math.max(0, greaseBossHeight) }));
      number('rotation', 'Rotation', '°', n => (n as PB).rotation ?? 0, (n, rotation) => ({ ...(n as PB), rotation }));
      return out;
    }
    case 'frame-corner-bracket': {
      type CB = Extract<ModelNode, { kind: 'frame-corner-bracket' }>;
      out.push({
        kind: 'choice', key: 'gussetStyle', label: 'Gusset style',
        options: CORNER_BRACKET_GUSSET_OPTIONS,
        get: n => self<CB>(n).gussetStyle ?? 'twin-side',
        set: (n, v) => {
          const cur = self<CB>(n);
          const gussetStyle = v === 'center' ? 'center' : v === 'none' ? 'none' : 'twin-side';
          return replace(n, i, {
            ...cur,
            gussetStyle,
            ...(gussetStyle !== 'none' ? { gussetThickness: cur.gussetThickness ?? 5 } : {}),
          });
        },
      });
      number('legLength', 'Bottom leg length', 'mm', (n, ctx) => ctx.num((n as CB).legLength), (n, legLength) => ({ ...(n as CB), legLength }));
      number('legHeight', 'Vertical leg height', 'mm', (n, ctx) => ctx.num((n as CB).legHeight), (n, legHeight) => ({ ...(n as CB), legHeight }));
      number('width', 'Bracket width', 'mm', (n, ctx) => ctx.num((n as CB).width), (n, width) => ({ ...(n as CB), width }));
      number('wallThickness', 'Wall thickness', 'mm', (n, ctx) => ctx.num((n as CB).wallThickness), (n, wallThickness) => ({ ...(n as CB), wallThickness }));
      if ((node.gussetStyle ?? 'twin-side') !== 'none') {
        number('gussetThickness', 'Gusset rib thickness', 'mm', (n, ctx) => ctx.num((n as CB).gussetThickness ?? 5), (n, gussetThickness) => ({ ...(n as CB), gussetThickness }));
      }
      number('boltDiameter', 'Bolt hole Ø (0: none)', 'mm', (n, ctx) => ctx.num((n as CB).boltDiameter ?? 8.5), (n, boltDiameter) => ({ ...(n as CB), boltDiameter: Math.max(0, boltDiameter) }));
      if ((node.boltDiameter !== undefined ? dimNumber(node.boltDiameter, parameters) : 8.5) > 0) {
        number('slotLength', 'Slot travel (0: round)', 'mm', (n, ctx) => ctx.num((n as CB).slotLength ?? 6), (n, slotLength) => ({ ...(n as CB), slotLength: Math.max(0, slotLength) }));
        out.push({
          kind: 'choice', key: 'holesPerLeg', label: 'Holes per leg',
          options: CORNER_BRACKET_HOLES_OPTIONS,
          get: n => String(self<CB>(n).holesPerLeg ?? 1),
          set: (n, v) => replace(n, i, { ...self<CB>(n), holesPerLeg: v === '2' ? 2 : 1 }),
        });
      }
      number('rotation', 'Rotation', '°', n => (n as CB).rotation ?? 0, (n, rotation) => ({ ...(n as CB), rotation }));
      return out;
    }
    case 'rod-end': {
      type RE = Extract<ModelNode, { kind: 'rod-end' }>;
      out.push({
        kind: 'choice', key: 'shankStyle', label: 'Shank style',
        options: ROD_END_STYLE_OPTIONS,
        get: n => self<RE>(n).shankStyle ?? 'male',
        set: (n, v) => {
          const cur = self<RE>(n);
          const shankStyle = v === 'female' ? 'female' : 'male';
          return replace(n, i, {
            ...cur,
            shankStyle,
            ...(shankStyle === 'female'
              ? {
                  shankDiameter: Math.max(dimNumber(cur.shankDiameter, parameters), 14),
                  shankBoreDiameter: cur.shankBoreDiameter ?? 8,
                  shankBoreDepth: cur.shankBoreDepth ?? 16,
                  wrenchFlat: 0,
                }
              : { wrenchFlat: cur.wrenchFlat ?? 12 }),
          });
        },
      });
      number('boreDiameter', 'Eye bore Ø', 'mm', (n, ctx) => ctx.num((n as RE).boreDiameter), (n, boreDiameter) => ({ ...(n as RE), boreDiameter }));
      number('ballWidth', 'Ball width', 'mm', (n, ctx) => ctx.num((n as RE).ballWidth), (n, ballWidth) => ({ ...(n as RE), ballWidth }));
      number('headDiameter', 'Eye outer Ø', 'mm', (n, ctx) => ctx.num((n as RE).headDiameter), (n, headDiameter) => ({ ...(n as RE), headDiameter }));
      number('headThickness', 'Eye thickness', 'mm', (n, ctx) => ctx.num((n as RE).headThickness), (n, headThickness) => ({ ...(n as RE), headThickness }));
      number('centerToEnd', 'Center to end', 'mm', (n, ctx) => ctx.num((n as RE).centerToEnd), (n, centerToEnd) => ({ ...(n as RE), centerToEnd }));
      number('shankDiameter', 'Shank Ø', 'mm', (n, ctx) => ctx.num((n as RE).shankDiameter), (n, shankDiameter) => ({ ...(n as RE), shankDiameter }));
      if ((node.shankStyle ?? 'male') === 'female') {
        number('shankBoreDiameter', 'Female bore Ø', 'mm', (n, ctx) => ctx.num((n as RE).shankBoreDiameter ?? 8), (n, shankBoreDiameter) => ({ ...(n as RE), shankBoreDiameter }));
        number('shankBoreDepth', 'Female bore depth', 'mm', (n, ctx) => ctx.num((n as RE).shankBoreDepth ?? 16), (n, shankBoreDepth) => ({ ...(n as RE), shankBoreDepth }));
      }
      number('wrenchFlat', 'Hex wrench flat (0: none)', 'mm', (n, ctx) => ctx.num((n as RE).wrenchFlat ?? 0), (n, wrenchFlat) => ({ ...(n as RE), wrenchFlat: Math.max(0, wrenchFlat) }));
      number('rotation', 'Rotation', '°', n => (n as RE).rotation ?? 0, (n, rotation) => ({ ...(n as RE), rotation }));
      return out;
    }

    case 't-slot-nut': {
      type T = Extract<ModelNode, { kind: 't-slot-nut' }>;
      out.push({
        kind: 'choice',
        key: 'style',
        label: 'Style',
        options: T_SLOT_NUT_STYLE_CHOICE_OPTIONS,
        get: n => self<T>(n).style ?? 'din-508',
        set: (n, v) => replace(n, i, { ...self<T>(n), style: v === 'extrusion' ? 'extrusion' : 'din-508' }),
      });
      number('flangeWidth', 'Flange width', 'mm', (n, ctx) => ctx.num((n as T).flangeWidth), (n, flangeWidth) => ({ ...(n as T), flangeWidth }));
      number('flangeThickness', 'Flange thickness', 'mm', (n, ctx) => ctx.num((n as T).flangeThickness), (n, flangeThickness) => ({ ...(n as T), flangeThickness }));
      number('neckWidth', 'Neck width', 'mm', (n, ctx) => ctx.num((n as T).neckWidth), (n, neckWidth) => ({ ...(n as T), neckWidth }));
      number('neckHeight', 'Neck height', 'mm', (n, ctx) => ctx.num((n as T).neckHeight), (n, neckHeight) => ({ ...(n as T), neckHeight }));
      number('length', 'Length', 'mm', (n, ctx) => ctx.num((n as T).length), (n, length) => ({ ...(n as T), length }));
      number('boreDiameter', 'Bore Ø (0: solid)', 'mm', (n, ctx) => (n as T).boreDiameter !== undefined ? ctx.num((n as T).boreDiameter!) : 8.5, (n, boreDiameter) => {
        const cur = n as T;
        if (boreDiameter > 0) return { ...cur, boreDiameter };
        const next: T = { ...cur, boreDiameter: 0 };
        delete next.boreDepth;
        return next;
      });
      if ((node.boreDiameter !== undefined ? dimNumber(node.boreDiameter, parameters) : 8.5) > 0) {
        number('boreDepth', 'Bore depth (0: thru)', 'mm', (n, ctx) => (n as T).boreDepth !== undefined ? ctx.num((n as T).boreDepth!) : 0, (n, boreDepth) => ({ ...(n as T), boreDepth }));
      }
      number('neckBevel', 'Top neck bevel', 'mm', (n, ctx) => (n as T).neckBevel !== undefined ? ctx.num((n as T).neckBevel!) : 1.2, (n, neckBevel) => ({ ...(n as T), neckBevel }));
      number('rotation', 'Rotation', '°', n => (n as T).rotation ?? 0, (n, rotation) => ({ ...(n as T), rotation }));
      return out;
    }
    case 'jaw-coupling': {
      type JC = Extract<ModelNode, { kind: 'jaw-coupling' }>;
      number('outerDiameter', 'Outer Ø', 'mm', (n, ctx) => ctx.num((n as JC).outerDiameter), (n, outerDiameter) => ({ ...(n as JC), outerDiameter }));
      number('hubLength', 'Hub length', 'mm', (n, ctx) => ctx.num((n as JC).hubLength), (n, hubLength) => ({ ...(n as JC), hubLength }));
      number('jawHeight', 'Jaw height', 'mm', (n, ctx) => ctx.num((n as JC).jawHeight), (n, jawHeight) => ({ ...(n as JC), jawHeight }));
      number('jawCount', 'Jaw count (2–6)', undefined, n => (n as JC).jawCount ?? 3, (n, jawCount) => ({ ...(n as JC), jawCount: Math.max(2, Math.min(6, Math.round(jawCount))) }), { min: 2, max: 6 });
      number('jawInnerDiameter', 'Spider pocket Ø', 'mm', (n, ctx) => (n as JC).jawInnerDiameter !== undefined ? ctx.num((n as JC).jawInnerDiameter!) : Math.round(ctx.num((n as JC).outerDiameter) * 0.55 * 10) / 10, (n, jawInnerDiameter) => ({ ...(n as JC), jawInnerDiameter }));
      number('jawFillRatio', 'Jaw fill ratio', undefined, n => (n as JC).jawFillRatio ?? 0.44, (n, jawFillRatio) => ({ ...(n as JC), jawFillRatio }));
      number('boreDiameter', 'Shaft bore Ø (0: solid)', 'mm', (n, ctx) => (n as JC).boreDiameter !== undefined ? ctx.num((n as JC).boreDiameter!) : 12, (n, boreDiameter) => {
        const cur = n as JC;
        if (boreDiameter > 0) return { ...cur, boreDiameter };
        const next: JC = { ...cur, boreDiameter: 0 };
        delete next.keywayWidth;
        delete next.keywayDepth;
        return next;
      });
      if ((node.boreDiameter !== undefined ? dimNumber(node.boreDiameter, parameters) : 12) > 0) {
        number('keywayWidth', 'Keyway width', 'mm', (n, ctx) => (n as JC).keywayWidth !== undefined ? ctx.num((n as JC).keywayWidth!) : 0, (n, keywayWidth) => {
          const cur = n as JC;
          if (keywayWidth > 0) return { ...cur, keywayWidth, keywayDepth: cur.keywayDepth ?? 1.8 };
          const next: JC = { ...cur };
          delete next.keywayWidth;
          delete next.keywayDepth;
          return next;
        });
        if ((node.keywayWidth !== undefined ? dimNumber(node.keywayWidth, parameters) : 0) > 0) {
          number('keywayDepth', 'Keyway depth', 'mm', (n, ctx) => (n as JC).keywayDepth !== undefined ? ctx.num((n as JC).keywayDepth!) : 0, (n, keywayDepth) => {
            const cur = n as JC;
            if (keywayDepth > 0) return { ...cur, keywayDepth };
            const next: JC = { ...cur };
            delete next.keywayDepth;
            return next;
          });
        }
      }
      number('setScrewDiameter', 'Set-screw Ø (0: none)', 'mm', (n, ctx) => (n as JC).setScrewDiameter !== undefined ? ctx.num((n as JC).setScrewDiameter!) : 5, (n, setScrewDiameter) => ({ ...(n as JC), setScrewDiameter: Math.max(0, setScrewDiameter) }));
      number('rotation', 'Rotation', '°', n => (n as JC).rotation ?? 0, (n, rotation) => ({ ...(n as JC), rotation }));
      return out;
    }
    case 'wing-nut': {
      type WN = Extract<ModelNode, { kind: 'wing-nut' }>;
      number('boreDiameter', 'Bore Ø (0: solid)', 'mm', (n, ctx) => (n as WN).boreDiameter !== undefined ? ctx.num((n as WN).boreDiameter!) : 8, (n, boreDiameter) => ({ ...(n as WN), boreDiameter: Math.max(0, boreDiameter) }));
      if ((node.boreDiameter !== undefined ? dimNumber(node.boreDiameter, parameters) : 8) > 0) {
        number('boreDepth', 'Bore depth (0: thru)', 'mm', (n, ctx) => (n as WN).boreDepth !== undefined ? ctx.num((n as WN).boreDepth!) : 0, (n, boreDepth) => ({ ...(n as WN), boreDepth: Math.max(0, boreDepth) }));
      }
      number('hubDiameter', 'Hub Ø', 'mm', (n, ctx) => ctx.num((n as WN).hubDiameter), (n, hubDiameter) => ({ ...(n as WN), hubDiameter }));
      number('hubHeight', 'Hub height', 'mm', (n, ctx) => ctx.num((n as WN).hubHeight), (n, hubHeight) => ({ ...(n as WN), hubHeight }));
      number('flangeHeight', 'Washer flange height (0: none)', 'mm', (n, ctx) => (n as WN).flangeHeight !== undefined ? ctx.num((n as WN).flangeHeight!) : 2.5, (n, flangeHeight) => ({ ...(n as WN), flangeHeight: Math.max(0, flangeHeight) }));
      if ((node.flangeHeight !== undefined ? dimNumber(node.flangeHeight, parameters) : 2.5) > 0) {
        number('flangeDiameter', 'Washer flange Ø', 'mm', (n, ctx) => (n as WN).flangeDiameter !== undefined ? ctx.num((n as WN).flangeDiameter!) : 22, (n, flangeDiameter) => ({ ...(n as WN), flangeDiameter }));
      }
      number('wingSpan', 'Wing span', 'mm', (n, ctx) => ctx.num((n as WN).wingSpan), (n, wingSpan) => ({ ...(n as WN), wingSpan }));
      number('wingHeight', 'Wing height', 'mm', (n, ctx) => ctx.num((n as WN).wingHeight), (n, wingHeight) => ({ ...(n as WN), wingHeight }));
      number('wingThickness', 'Wing thickness', 'mm', (n, ctx) => ctx.num((n as WN).wingThickness), (n, wingThickness) => ({ ...(n as WN), wingThickness }));
      number('wingTipRadius', 'Wing tip radius', 'mm', (n, ctx) => (n as WN).wingTipRadius !== undefined ? ctx.num((n as WN).wingTipRadius!) : 6.5, (n, wingTipRadius) => ({ ...(n as WN), wingTipRadius }));
      number('rotation', 'Rotation', '°', n => (n as WN).rotation ?? 0, (n, rotation) => ({ ...(n as WN), rotation }));
      return out;
    }
    case 'cam': {
      const g = (n: ModelNode) => n as typeof node, top = (n: ModelNode) => Math.max(...g(n).segments.map(x => x.to ?? 0));
      number('rb', 'Base circle radius', 'mm', n => g(n).base, (n, v) => ({ ...g(n), base: v }));
      if (node.follower === 'roller') number('rr', 'Roller radius', 'mm', n => g(n).roller ?? 0, (n, v) => ({ ...g(n), roller: v }));
      number('h', node.motion === 'oscillating' ? 'Swing' : 'Lift', node.motion === 'oscillating' ? '°' : 'mm', top, (n, v) => { const k = top(n) > 0 ? v / top(n) : 0; return { ...g(n), segments: g(n).segments.map(x => x.to === undefined ? x : { ...x, to: x.to * k }) }; });
      number('t', 'Thickness', 'mm', n => g(n).thickness, (n, v) => ({ ...g(n), thickness: v }));
      number('bore', 'Bore Ø (0: none)', 'mm', n => g(n).bore ?? 0, (n, v) => { const next = { ...g(n) }; if (v > 0) next.bore = v; else delete next.bore; return next; });
      number('rot', 'Rotation', '°', n => g(n).rotation ?? 0, (n, v) => ({ ...g(n), rotation: v }));
      return out;
    }
    case 'spring': {
      const g = (n: ModelNode) => n as typeof node;
      out.push({
        kind: 'choice',
        key: 'type',
        label: 'Type',
        options: [
          { value: 'compression', label: 'Compression' },
          { value: 'extension', label: 'Extension' },
          { value: 'torsion', label: 'Torsion' },
        ],
        get: n => self<typeof node>(n).type ?? 'compression',
        set: (n, v) => {
          const cur = self<typeof node>(n);
          const next = { ...cur };
          if (v === 'extension') {
            next.type = 'extension';
            delete next.ends;
            delete next.freeLength;
            delete next.legLengths;
            delete next.youngsModulus;
            delete next.youngsModulusEstimate;
            delete next.moment;
            next.hooks = next.hooks ?? 'machine-loop';
            delete next.pitch;
          } else if (v === 'torsion') {
            next.type = 'torsion';
            delete next.ends;
            delete next.freeLength;
            delete next.hooks;
            delete next.initialTension;
            delete next.shearModulus;
            delete next.shearModulusEstimate;
            delete next.load;
            next.legLengths = next.legLengths ?? [20, 20];
            delete next.pitch;
          } else {
            delete next.type;
            delete next.hooks;
            delete next.initialTension;
            delete next.legLengths;
            delete next.youngsModulus;
            delete next.youngsModulusEstimate;
            delete next.moment;
            next.ends = next.ends ?? 'closed-ground';
            if (next.pitch === undefined && next.freeLength === undefined) next.pitch = 5;
          }
          return replace(n, i, next);
        },
      });
      number('d', 'Wire Ø', 'mm', (n, ctx) => ctx.num(g(n).wire), (n, v) => ({ ...g(n), wire: v }));
      number('D', 'Mean coil Ø', 'mm', (n, ctx) => ctx.num(g(n).diameter), (n, v) => ({ ...g(n), diameter: v }));
      number('n', 'Active coils', undefined, n => g(n).activeCoils, (n, v) => ({ ...g(n), activeCoils: v }));
      if (node.type) {
        number('p', 'Pitch (0: close-wound)', 'mm', (n, ctx) => ctx.num(g(n).pitch ?? 0), (n, v) => { const next = { ...g(n) }; if (v > 0) next.pitch = v; else delete next.pitch; return next; });
        if (node.type === 'extension') {
          out.push({ kind: 'choice', key: 'hooks', label: 'Hooks', options: SPRING_HOOKS_OPTIONS, get: n => self<typeof node>(n).hooks ?? 'machine-loop', set: (n, v) => replace(n, i, { ...self<typeof node>(n), hooks: v as 'machine-loop' | 'crossover' }) });
          number('Fi', 'Initial tension (N, yours)', undefined, n => g(n).initialTension ?? 0, (n, v) => { const next = { ...g(n) }; if (v > 0) next.initialTension = v; else delete next.initialTension; return next; });
        } else {
          number('L0', 'Start leg', 'mm', n => (g(n).legLengths ?? [20, 20])[0], (n, v) => ({ ...g(n), legLengths: [v, (g(n).legLengths ?? [20, 20])[1]] }));
          number('L1', 'End leg', 'mm', n => (g(n).legLengths ?? [20, 20])[1], (n, v) => ({ ...g(n), legLengths: [(g(n).legLengths ?? [20, 20])[0], v] }));
        }
      } else if (node.freeLength !== undefined) number('L0', 'Free length', 'mm', (n, ctx) => ctx.num(g(n).freeLength ?? 0), (n, v) => ({ ...g(n), freeLength: v }));
      else number('p', 'Pitch', 'mm', (n, ctx) => ctx.num(g(n).pitch ?? 0), (n, v) => ({ ...g(n), pitch: v }));
      if (!node.type) out.push({ kind: 'choice', key: 'ends', label: 'Ends', options: SPRING_ENDS_OPTIONS, get: n => self<typeof node>(n).ends ?? 'closed-ground', set: (n, v) => replace(n, i, { ...self<typeof node>(n), ends: v as typeof node.ends }) });
      out.push({ kind: 'choice', key: 'hand', label: 'Hand', options: HAND_RIGHT_LEFT_OPTIONS, get: n => self<typeof node>(n).hand, set: (n, v) => replace(n, i, { ...self<typeof node>(n), hand: v as 'right' | 'left' }) });
      if (node.type === 'torsion') {
        number('E', "Young's modulus E (MPa)", undefined, n => g(n).youngsModulus ?? 0, (n, v) => { const next = { ...g(n) }; delete next.youngsModulusEstimate; if (v > 0) next.youngsModulus = v; else delete next.youngsModulus; return next; });
        number('M', 'Working moment (N·mm)', undefined, n => g(n).moment ?? 0, (n, v) => { const next = { ...g(n) }; if (v > 0) next.moment = v; else delete next.moment; return next; });
      } else {
        number('G', 'Shear modulus G (MPa)', undefined, n => g(n).shearModulus ?? 0, (n, v) => { const next = { ...g(n) }; delete next.shearModulusEstimate; if (v > 0) next.shearModulus = v; else delete next.shearModulus; return next; });
        number('F', 'Working load (N)', undefined, n => g(n).load ?? 0, (n, v) => { const next = { ...g(n) }; if (v > 0) next.load = v; else delete next.load; return next; });
      }
      number('rot', 'Rotation', '°', n => g(n).rotation ?? 0, (n, v) => ({ ...g(n), rotation: v }));
      return out;
    }
    case 'worm-wheel': {
      const g = (n: ModelNode) => n as typeof node;
      number('m', 'Axial module', 'mm', (n, ctx) => ctx.num(g(n).module), (n, v) => ({ ...g(n), module: v }));
      number('starts', 'Worm starts', undefined, n => g(n).starts, (n, v) => ({ ...g(n), starts: Math.max(1, Math.min(4, Math.round(v))) }));
      number('d1', 'Worm reference Ø', 'mm', (n, ctx) => ctx.num(g(n).diameter), (n, v) => ({ ...g(n), diameter: v }));
      out.push({ kind: 'choice', key: 'hand', label: 'Hand', options: HAND_RIGHT_LEFT_OPTIONS, get: n => self<typeof node>(n).hand, set: (n, v) => replace(n, i, { ...self<typeof node>(n), hand: v as 'right' | 'left' }) });
      number('z', 'Teeth', undefined, n => g(n).teeth, (n, v) => ({ ...g(n), teeth: Math.round(v) }));
      number('b', 'Face width', 'mm', (n, ctx) => ctx.num(g(n).faceWidth), (n, v) => ({ ...g(n), faceWidth: v }));
      number('bore', 'Bore', 'mm', (n, ctx) => ctx.num(g(n).bore ?? 0), (n, v) => ({ ...g(n), bore: v }));
      number('ds', 'Spaces wider by', 'mm', (n, ctx) => ctx.num(g(n).thicknessReduction ?? 0), (n, v) => ({ ...g(n), thicknessReduction: v }));
      number('rot', 'Rotation', '°', n => g(n).rotation ?? 0, (n, v) => ({ ...g(n), rotation: v }));
      return out;
    }
    case 'worm': {
      const g = (n: ModelNode) => n as typeof node;
      if (!node.mesh) {
        number('m', 'Axial module', 'mm', (n, ctx) => ctx.num(g(n).module ?? 2), (n, v) => ({ ...g(n), module: v }));
        number('d1', 'Reference Ø', 'mm', (n, ctx) => ctx.num(g(n).diameter ?? 20), (n, v) => ({ ...g(n), diameter: v }));
        out.push({ kind: 'choice', key: 'hand', label: 'Hand', options: HAND_RIGHT_LEFT_OPTIONS, get: n => self<typeof node>(n).hand ?? 'right', set: (n, v) => replace(n, i, { ...self<typeof node>(n), hand: v as 'right' | 'left' }) });
      }
      number('starts', 'Starts', undefined, n => g(n).starts, (n, v) => ({ ...g(n), starts: Math.max(1, Math.min(4, Math.round(v))) }));
      const throated = (n: Nodes) => {
        const m = self<typeof node>(n).mesh;
        return !!m && n[unwrapTransformNodeIndex(n, m.gear)]?.kind === 'worm-wheel';
      };
      out.push({
        kind: 'choice', key: 'form', label: 'Worm form', options: throated(nodes)
          ? [{ value: 'ZA', label: 'ZA · required for throated wheel' }]
          : [{ value: 'ZI', label: 'ZI · involute' }, { value: 'ZA', label: 'ZA · straight sides' }],
        get: n => self<typeof node>(n).form,
        set: (n, v) => throated(n) && v === 'ZI' ? [...n] : replace(n, i, { ...self<typeof node>(n), form: v as 'ZI' | 'ZA' }),
      });
      number('L', 'Length', 'mm', (n, ctx) => ctx.num(g(n).length), (n, v) => ({ ...g(n), length: v }));
      number('bore', 'Bore', 'mm', (n, ctx) => ctx.num(g(n).bore ?? 0), (n, v) => ({ ...g(n), bore: v }));
      number('ds', 'Thinner by (axial)', 'mm', (n, ctx) => ctx.num(g(n).thicknessReduction ?? 0), (n, v) => ({ ...g(n), thicknessReduction: v }));
      if (!node.mesh) {
        number('x', 'Centre X', 'mm', n => g(n).center?.[0] ?? 0, (n, v) => ({ ...g(n), center: [v, g(n).center?.[1] ?? 0] as [number, number] }));
        number('y', 'Centre Y', 'mm', n => g(n).center?.[1] ?? 0, (n, v) => ({ ...g(n), center: [g(n).center?.[0] ?? 0, v] as [number, number] }));
        number('z', 'At Z', 'mm', (n, ctx) => ctx.num(g(n).from ?? 0), (n, v) => { const next = { ...g(n) }; if (v) next.from = v; else delete next.from; return next; });
        number('rot', 'Rotation', '°', n => g(n).rotation ?? 0, (n, v) => ({ ...g(n), rotation: v }));
      } else {
        number('dir', 'Direction', '°', n => g(n).mesh!.direction ?? 0, (n, v) => ({ ...g(n), mesh: { ...g(n).mesh!, direction: v } }));
        number('ph', 'Phase', '°', n => g(n).mesh!.phase ?? 0, (n, v) => ({ ...g(n), mesh: { ...g(n).mesh!, phase: v } }));
      }
      return out;
    }
    case 'bolt': {
      const g = (n: ModelNode) => n as typeof node;
      const sizes = Object.keys(ISO_FASTENER_DIMS).map(value => ({ value, label: value }));
      out.push({ kind: 'choice', key: 'size', label: 'Size', options: sizes, get: n => self<typeof node>(n).size, set: (n, v) => replace(n, i, { ...self<typeof node>(n), size: v }) });
      number('length', 'Length', 'mm', (n, ctx) => ctx.num(g(n).length), (n, v) => ({ ...g(n), length: v }));
      out.push({
        kind: 'choice', key: 'head', label: 'Head',
        options: [{ value: 'hex', label: 'Hex' }, { value: 'socket', label: 'Socket cap' }, { value: 'button', label: 'Button' }],
        get: n => self<typeof node>(n).head ?? 'hex',
        set: (n, v) => replace(n, i, { ...self<typeof node>(n), head: v as 'hex' | 'socket' | 'button' }),
      });
      out.push({
        kind: 'choice', key: 'modelled', label: 'Thread',
        options: [{ value: 'false', label: 'Smooth' }, { value: 'true', label: 'Helical' }],
        get: n => self<typeof node>(n).modelled ? 'true' : 'false',
        set: (n, v) => {
          const next = { ...self<typeof node>(n) };
          if (v === 'true') next.modelled = true; else delete next.modelled;
          return replace(n, i, next);
        },
      });
      number('x', 'Centre X', 'mm', n => g(n).center?.[0] ?? 0, (n, v) => ({ ...g(n), center: [v, g(n).center?.[1] ?? 0] as [number, number] }));
      number('y', 'Centre Y', 'mm', n => g(n).center?.[1] ?? 0, (n, v) => ({ ...g(n), center: [g(n).center?.[0] ?? 0, v] as [number, number] }));
      number('z', 'At Z', 'mm', (n, ctx) => ctx.num(g(n).from ?? 0), (n, v) => { const next = { ...g(n) }; if (v) next.from = v; else delete next.from; return next; });
      number('rot', 'Rotation', '°', n => g(n).rotation ?? 0, (n, v) => { const next = { ...g(n) }; if (v) next.rotation = v; else delete next.rotation; return next; });
      return out;
    }
    case 'nut': {
      const g = (n: ModelNode) => n as typeof node;
      const sizes = Object.keys(ISO_FASTENER_DIMS).map(value => ({ value, label: value }));
      out.push({ kind: 'choice', key: 'size', label: 'Size', options: sizes, get: n => self<typeof node>(n).size, set: (n, v) => replace(n, i, { ...self<typeof node>(n), size: v }) });
      out.push({
        kind: 'choice', key: 'modelled', label: 'Thread',
        options: [{ value: 'false', label: 'Smooth' }, { value: 'true', label: 'Helical' }],
        get: n => self<typeof node>(n).modelled ? 'true' : 'false',
        set: (n, v) => {
          const next = { ...self<typeof node>(n) };
          if (v === 'true') next.modelled = true; else delete next.modelled;
          return replace(n, i, next);
        },
      });
      number('x', 'Centre X', 'mm', n => g(n).center?.[0] ?? 0, (n, v) => ({ ...g(n), center: [v, g(n).center?.[1] ?? 0] as [number, number] }));
      number('y', 'Centre Y', 'mm', n => g(n).center?.[1] ?? 0, (n, v) => ({ ...g(n), center: [g(n).center?.[0] ?? 0, v] as [number, number] }));
      number('z', 'At Z', 'mm', (n, ctx) => ctx.num(g(n).from ?? 0), (n, v) => { const next = { ...g(n) }; if (v) next.from = v; else delete next.from; return next; });
      number('rot', 'Rotation', '°', n => g(n).rotation ?? 0, (n, v) => { const next = { ...g(n) }; if (v) next.rotation = v; else delete next.rotation; return next; });
      return out;
    }
    case 'bevel-gear': {
      const g = (n: ModelNode) => n as typeof node;
      if (!node.mesh) {
        number('m', 'Module (heel)', 'mm', (n, ctx) => ctx.num(g(n).module), (n, v) => ({ ...g(n), module: v }));
        number('pa', 'Pressure angle α', '°', n => g(n).pressureAngle ?? 20, (n, v) => { const next = { ...g(n) }; if (Math.abs(v - 20) < 1e-12) delete next.pressureAngle; else next.pressureAngle = v; return next; });
        number('z', 'Teeth', undefined, n => g(n).teeth, (n, v) => ({ ...g(n), teeth: Math.round(v) }));
        number('zm', "Mate's teeth", undefined, n => g(n).mateTeeth, (n, v) => ({ ...g(n), mateTeeth: Math.round(v) }));
        number('sigma', 'Shaft angle Σ', '°', n => g(n).shaftAngle ?? 90, (n, v) => { const next = { ...g(n) }; if (v === 90) delete next.shaftAngle; else next.shaftAngle = v; return next; });
        number('beta', 'Spiral angle β', '°', n => g(n).spiral?.angle ?? 0, (n, v, ctx) => { const next = { ...g(n) }; if (v > 0) next.spiral = next.spiral ? { ...next.spiral, angle: v } : { hand: 'left', cutterRadius: meanConeDistance(next, ctx), cutterEstimate: true, angle: v }; else delete next.spiral; return next; });
        if (node.spiral) {
          out.push({ kind: 'choice', key: 'hand', label: 'Hand', options: HAND_LEFT_RIGHT_OPTIONS, get: n => self<typeof node>(n).spiral?.hand ?? 'left', set: (n, v) => replace(n, i, { ...self<typeof node>(n), spiral: { ...self<typeof node>(n).spiral!, hand: v as 'right' | 'left' } }) });
          number('rc', 'Cutter radius', 'mm', (n, ctx) => ctx.num(g(n).spiral!.cutterRadius), (n, v) => { const s = { ...g(n).spiral!, cutterRadius: v }; delete s.cutterEstimate; return { ...g(n), spiral: s }; });
        }
      }
      number('b', 'Face width', 'mm', (n, ctx) => ctx.num(g(n).faceWidth), (n, v) => ({ ...g(n), faceWidth: v }));
      number('bore', 'Bore', 'mm', (n, ctx) => ctx.num(g(n).bore ?? 0), (n, v) => ({ ...g(n), bore: v }));
      number('ds', 'Thinner by', 'mm', (n, ctx) => ctx.num(g(n).thicknessReduction ?? 0), (n, v) => ({ ...g(n), thicknessReduction: v }));
      if (!node.mesh) {
        number('x', 'Centre X', 'mm', n => g(n).center?.[0] ?? 0, (n, v) => ({ ...g(n), center: [v, g(n).center?.[1] ?? 0] as [number, number] }));
        number('y', 'Centre Y', 'mm', n => g(n).center?.[1] ?? 0, (n, v) => ({ ...g(n), center: [g(n).center?.[0] ?? 0, v] as [number, number] }));
        number('z', 'At Z', 'mm', (n, ctx) => ctx.num(g(n).from ?? 0), (n, v) => { const next = { ...g(n) }; if (v) next.from = v; else delete next.from; return next; });
        number('rot', 'Rotation', '°', n => g(n).rotation ?? 0, (n, v) => ({ ...g(n), rotation: v }));
      }
      else {
        number('dir', 'Direction', '°', n => g(n).mesh!.direction ?? 0, (n, v) => ({ ...g(n), mesh: { ...g(n).mesh!, direction: v } }));
        number('ph', 'Phase', '°', n => g(n).mesh!.phase ?? 0, (n, v) => ({ ...g(n), mesh: { ...g(n).mesh!, phase: v } }));
      }
      return out;
    }
    case 'gear': {
      const g = (n: ModelNode) => n as typeof node, helix = helixOf(node, nodes);
      number('m', helix ? 'Normal module' : 'Module', 'mm', (n, ctx) => ctx.num(g(n).module), (n, v) => ({ ...g(n), module: v }));
      if (!node.mesh) {
        number('pa', 'Pressure angle α', '°', n => g(n).pressureAngle ?? 20, (n, v) => { const next = { ...g(n) }; if (Math.abs(v - 20) < 1e-12) delete next.pressureAngle; else next.pressureAngle = v; return next; });
        number('helix', 'Helix angle β', '°', n => g(n).helixAngle ?? 0, (n, v) => { const next = { ...g(n) }; if (v) { next.helixAngle = v; next.hand ??= 'right'; } else { delete next.helixAngle; delete next.hand; } return next; });
        if (node.helixAngle) out.push({ kind: 'choice', key: 'hand', label: 'Hand', options: HAND_RIGHT_LEFT_OPTIONS, get: n => self<typeof node>(n).hand ?? 'right', set: (n, v) => replace(n, i, { ...self<typeof node>(n), hand: v as 'right' | 'left' }) });
      }
      number('z', 'Teeth', undefined, n => g(n).teeth, (n, v) => ({ ...g(n), teeth: Math.round(v) }));
      number('b', 'Face width', 'mm', (n, ctx) => ctx.num(g(n).faceWidth), (n, v) => ({ ...g(n), faceWidth: v }));
      number('shift', 'Profile shift x', undefined, n => g(n).profileShift ?? 0, (n, v) => { const next = { ...g(n) }; if (v) next.profileShift = v; else delete next.profileShift; return next; });
      number('bore', 'Bore', 'mm', (n, ctx) => ctx.num(g(n).bore ?? 0), (n, v) => ({ ...g(n), bore: v }));
      number('ds', 'Thinner by', 'mm', (n, ctx) => ctx.num(g(n).thicknessReduction ?? 0), (n, v) => ({ ...g(n), thicknessReduction: v }));
      out.push({
        kind: 'choice', key: 'root', label: 'Root', options: SPUR_GEAR_ROOT_OPTIONS, get: n => self<typeof node>(n).generator,
        set: (n, v) => { const next = { ...self<typeof node>(n), generator: v as 'spur-gear@0' | 'spur-gear@1' }; if (v !== 'spur-gear@1') delete next.toolTipRadius; return replace(n, i, next); },
      });
      if (node.generator === 'spur-gear@1') number('rho', 'Tool tip radius', 'mm', (n, ctx) => ctx.num(g(n).toolTipRadius ?? 0.38 * ctx.num(g(n).module)), (n, v, ctx) => { const next = { ...g(n) }; if (Math.abs(v - 0.38 * ctx.num(next.module)) < 1e-12) delete next.toolTipRadius; else next.toolTipRadius = v; return next; });
      if (!node.mesh) {
        number('x', 'Centre X', 'mm', n => g(n).center?.[0] ?? 0, (n, v) => ({ ...g(n), center: [v, g(n).center?.[1] ?? 0] as [number, number] }));
        number('y', 'Centre Y', 'mm', n => g(n).center?.[1] ?? 0, (n, v) => ({ ...g(n), center: [g(n).center?.[0] ?? 0, v] as [number, number] }));
        number('z', 'At Z', 'mm', (n, ctx) => ctx.num(g(n).from ?? 0), (n, v) => { const next = { ...g(n) }; if (v) next.from = v; else delete next.from; return next; });
        number('rot', 'Rotation', '°', n => g(n).rotation ?? 0, (n, v) => ({ ...g(n), rotation: v }));
      }
      else {
        const other = nodes[node.mesh.gear];
        const nominal = (n: ModelNode, ctx: Parameters<typeof meshDistance>[3]) => other?.kind === 'gear' ? meshDistance(other, g(n), nodes, ctx) : other?.kind === 'internal-gear' ? insideDistance(other, g(n), nodes, ctx) : 0;
        number('dir', 'Direction', '°', n => g(n).mesh!.direction ?? 0, (n, v) => ({ ...g(n), mesh: { ...g(n).mesh!, direction: v } }));
        number('a', 'Centre distance', 'mm', (n, ctx) => ctx.num(g(n).mesh!.centerDistance ?? nominal(n, ctx)), (n, v, ctx) => { const mesh = { ...g(n).mesh! }; if (Math.abs(v - nominal(n, ctx)) < 1e-9) delete mesh.centerDistance; else mesh.centerDistance = v; return { ...g(n), mesh }; });
        number('ph', 'Phase', '°', n => g(n).mesh!.phase ?? 0, (n, v) => ({ ...g(n), mesh: { ...g(n).mesh!, phase: v } }));
      }
      return out;
    }
    default:
      return null;
  }
}
