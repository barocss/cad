// Feature-editor fields for machine elements, gears, shafts, springs, cams, drives, sheet metal, and structural frames.
import { frameGeometry } from '../doc/graph';
import { dimNumber, type Dim, type FrameCorners, type FrameNotch, type ModelNode } from '../doc/types';
import type { BearingAssemblyInput } from '../engine/bearingContext';
import { helixOf } from '../engine/part';
import { EMPTY_DIM_CONTEXT, makeNumberAdder, replace, type EditScope, type Nodes, type RawEditField } from './editFieldContext';
import { insideDistance, meanConeDistance, meshDistance } from './editFieldGearMath';
import { frameAnchorField, frameSectionRowField, MEMBER_FIELD_LABELS, sketchFields } from './editFieldHelpers';
import { flangeMeasureEdit } from './flangeMeasureEdit';
import { flangePositionEdit } from './flangePositionEdit';
import { flangeRadiusEdit } from './flangeRadiusEdit';
import { flangeRadiusSourceEdit } from './flangeRadiusSourceEdit';
import { bearingHousingOptions, bearingHousingPatch, bearingHousingValue } from './shaftCommands';

const SHEET_GUSSET_PROFILE_CHOICE_OPTIONS = [
  { value: 'triangular', label: 'Triangular' },
  { value: 'flat', label: 'Flat back' },
] as const;
const T_SLOT_NUT_STYLE_CHOICE_OPTIONS = [
  { value: 'din-508', label: 'DIN 508 (machined)' },
  { value: 'extrusion', label: 'Extrusion (2020/4040)' },
] as const;
const SHEET_GUSSET_STYLE_CHOICE_OPTIONS = [
  { value: 'stamped', label: 'Stamped (hollow back)' },
  { value: 'solid', label: 'Solid rib' },
] as const;
const SHEET_LOFTED_FORMING_CHOICE_OPTIONS = [
  { value: 'bent', label: 'Bent (press-brake)' },
  { value: 'formed', label: 'Formed (smooth roll)' },
] as const;
const SHEET_LOFTED_SIDE_CHOICE_OPTIONS = [
  { value: 'outside', label: 'Outside' },
  { value: 'inside', label: 'Inside' },
  { value: 'midplane', label: 'Midplane' },
] as const;
const DIMPLE_SHAPE_CHOICE_OPTIONS = [
  { value: 'round', label: 'Round' },
  { value: 'rectangle', label: 'Rectangle' },
  { value: 'hex', label: 'Hexagon' },
] as const;
const RACK_ROOT_OPTIONS = [
  { value: 'spur-rack@1', label: 'Filleted' },
  { value: 'spur-rack@0', label: 'Schematic' },
] as const;
const INTERNAL_GEAR_ROOT_OPTIONS = [
  { value: 'internal-gear@1', label: 'Cut by a pinion-type cutter' },
  { value: 'internal-gear@0', label: 'Schematic' },
] as const;
const TURNBUCKLE_STYLE_OPTIONS = [
  { value: 'open-body', label: 'Open-body frame' },
  { value: 'hex-body', label: 'Hex-body sleeve' },
] as const;
const CORNER_BRACKET_GUSSET_OPTIONS = [
  { value: 'twin-side', label: 'Twin side ribs' },
  { value: 'center', label: 'Center rib' },
  { value: 'none', label: 'No gusset (L-plate)' },
] as const;
const CORNER_BRACKET_HOLES_OPTIONS = [
  { value: '1', label: '1 per leg' },
  { value: '2', label: '2 per leg' },
] as const;
const ROD_END_STYLE_OPTIONS = [
  { value: 'male', label: 'Male threaded stud' },
  { value: 'female', label: 'Female tapped barrel' },
] as const;
const SPUR_GEAR_ROOT_OPTIONS = [
  { value: 'spur-gear@1', label: 'Cut by the rack' },
  { value: 'spur-gear@0', label: 'Schematic' },
] as const;
const HAND_RIGHT_LEFT_OPTIONS = [
  { value: 'right', label: 'Right' },
  { value: 'left', label: 'Left' },
] as const;
const HAND_LEFT_RIGHT_OPTIONS = [
  { value: 'left', label: 'Left' },
  { value: 'right', label: 'Right' },
] as const;
const CHAIN_LINKS_OPTIONS = [
  { value: 'whole', label: 'Whole' },
  { value: 'even', label: 'Even' },
] as const;
const SPRING_HOOKS_OPTIONS = [
  { value: 'machine-loop', label: 'Machine loops' },
  { value: 'crossover', label: 'Crossover' },
] as const;
const SPRING_ENDS_OPTIONS = [
  { value: 'closed-ground', label: 'Closed and ground' },
  { value: 'closed', label: 'Closed' },
  { value: 'open', label: 'Open' },
] as const;
const RATCHET_HAND_CHOICE_OPTIONS = [
  { value: 'ccw', label: 'CCW (standard)' },
  { value: 'cw', label: 'CW (reversed)' },
] as const;
const SHAFT_COLLAR_STYLE_OPTIONS = [
  { value: 'split-clamp', label: 'Split clamping collar' },
  { value: 'set-screw', label: 'DIN 705 set-screw collar' },
] as const;
const EYE_BOLT_STYLE_OPTIONS = [
  { value: 'bolt', label: 'DIN 580 Eye Bolt (stud)' },
  { value: 'nut', label: 'DIN 582 Eye Nut (bored)' },
] as const;
const FRAME_CORNERS_OPTIONS = [
  { value: 'mitre', label: 'Mitre' },
  { value: 'butt', label: 'Butt' },
  { value: 'none', label: 'None' },
] as const;
const FRAME_BASE_PLATE_BOLT_OPTIONS = [
  { value: '4-bolt', label: '4-bolt corner' },
  { value: '2-bolt', label: '2-bolt flange' },
  { value: 'none', label: 'Blank (no holes)' },
] as const;
const FRAME_LUG_STYLE_OPTIONS = [
  { value: 'single', label: 'Single lifting lug' },
  { value: 'clevis', label: 'Twin clevis bracket' },
] as const;
const FRAME_CLAMP_STYLE_OPTIONS = [
  { value: 'u-strap', label: 'Two-bolt U-strap' },
  { value: 'p-clip', label: 'Single-ear P-clip' },
] as const;
const FRAME_SPLICE_ROWS_OPTIONS = [
  { value: '2', label: '2 rows (double)' },
  { value: '1', label: '1 row (single)' },
] as const;

const PIPE_FLANGE_STYLE_OPTIONS = [
  { value: 'slip-on', label: 'Slip-on collar' },
  { value: 'weld-neck', label: 'Weld-neck tapered' },
  { value: 'blind', label: 'Blind cover' },
] as const;
const LOBED_KNOB_POCKET_OPTIONS = [
  { value: 'top', label: 'Top hex-nut pocket' },
  { value: 'bottom', label: 'Bottom hex-nut pocket' },
  { value: 'none', label: 'None (plain bore)' },
] as const;
const SHEET_CARD_GUIDE_STYLE_OPTIONS = [
  { value: 'lanced', label: 'Lanced bridge rails' },
  { value: 'embossed', label: 'Embossed sealed rails' },
] as const;
const SHEET_HALF_SHEAR_SHAPE_OPTIONS = [
  { value: 'round', label: 'Round dowel' },
  { value: 'obround', label: 'Obround locator' },
] as const;
const SHEET_HALF_SHEAR_RECESS_OPTIONS = [
  { value: 'yes', label: 'Stamped half-shear (with opposite recess)' },
  { value: 'no', label: 'Solid projection boss (no recess)' },
] as const;
const SHEET_HALF_SHEAR_DIRECTION_OPTIONS = [
  { value: 'up', label: 'Outward (+face normal)' },
  { value: 'down', label: 'Opposite side (−face normal)' },
] as const;
const SHEET_LANCE_TAB_DIRECTION_OPTIONS = SHEET_HALF_SHEAR_DIRECTION_OPTIONS;
const SHEET_FLAT_CUT_SHAPE_CHOICE_OPTIONS = [
  { value: 'circle', label: 'Round hole' },
  { value: 'rectangle', label: 'Rectangle cutout' },
  { value: 'slot', label: 'Stadium slot' },
] as const;
const SPLIT_LINE_MODE_CHOICE_OPTIONS = [
  { value: 'intersection', label: 'Plane intersection' },
  { value: 'silhouette', label: 'Silhouette parting line' },
  { value: 'projection', label: 'Sketch projection' },
] as const;
const SPLIT_LINE_AXIS_CHOICE_OPTIONS = [
  { value: 'x', label: 'X axis' },
  { value: 'y', label: 'Y axis' },
  { value: 'z', label: 'Z axis' },
] as const;
const FRAME_MULTI_OPTIONS = [
  { value: 'order', label: 'Ordered trim' },
  { value: 'none', label: 'None' },
] as const;
const FRAME_TEE_OPTIONS = [
  { value: 'butt', label: 'Butt' },
  { value: 'cope', label: 'Cope' },
  { value: 'none', label: 'None' },
] as const;
const FRAME_NOTCH_OPTIONS = [
  { value: 'none', label: 'None' },
  { value: 'holesaw', label: 'Hole saw' },
  { value: 'v', label: 'V notch' },
] as const;
const MEMBER_DIRECTION_OPTIONS = [
  { value: '1', label: 'Its own direction' },
  { value: '-1', label: 'The other way' },
] as const;
const MEMBER_END_OPTIONS = [
  { value: 'end', label: 'Its end' },
  { value: 'start', label: 'Its start' },
] as const;
const END_CAP_FIT_OPTIONS = [
  { value: 'over', label: 'Over the end' },
  { value: 'inset', label: 'In the bore (a plug)' },
] as const;
const END_START_OPTIONS = [
  { value: 'end', label: 'End' },
  { value: 'start', label: 'Start' },
] as const;
const SHEET_DIRECTION_NORMAL_OPTIONS = [
  { value: 'up', label: 'Up (normal)' },
  { value: 'down', label: 'Down (reverse)' },
] as const;
const SHEET_DIRECTION_UP_DOWN_OPTIONS = [
  { value: 'up', label: 'Up' },
  { value: 'down', label: 'Down' },
] as const;
const CORNER_OVERLAP_OPTIONS = [
  { value: 'none', label: 'None' },
  { value: 'butt', label: 'Butt' },
  { value: 'partial', label: 'Partial overlap' },
  { value: 'full', label: 'Full overlap' },
] as const;
const SHEET_HEM_TYPE_OPTIONS = [
  { value: 'open', label: 'Open (180° + gap)' },
  { value: 'closed', label: 'Closed (flat 180°)' },
  { value: 'teardrop', label: 'Teardrop' },
  { value: 'rolled', label: 'Rolled' },
] as const;
const SHEET_BEAD_END_OPTIONS = [
  { value: 'rounded', label: 'Rounded' },
  { value: 'lance', label: 'Lance' },
  { value: 'flat', label: 'Flat' },
] as const;
const SHEET_PERFORATE_PATTERN_OPTIONS = [
  { value: 'hex', label: 'Hexagonal' },
  { value: 'round', label: 'Round' },
  { value: 'square', label: 'Square' },
  { value: 'slotted', label: 'Slotted' },
] as const;
const FINGER_JOINT_START_OPTIONS = [
  { value: 'tab', label: 'Tab' },
  { value: 'slot', label: 'Slot' },
] as const;
const DOGBONE_STYLE_OPTIONS = [
  { value: 'classic-dogbone', label: 'Classic dogbone' },
  { value: 't-bone', label: 'T-bone' },
  { value: 'minimal', label: 'Minimal' },
] as const;
const DOGBONE_FLUSH_WALL_OPTIONS = [
  { value: 'auto', label: 'Longer wall' },
  { value: 'flip', label: 'Adjacent wall' },
] as const;

/** Returns raw edit fields for mechanical / sheet-metal / structural-frame nodes, or null if handled by core. */
export function editFieldsMechanical(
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
      number('helix', 'Helix angle β', '°', n => g(n).helixAngle ?? 0, (n, v) => { const next = { ...g(n) }; if (v) { next.helixAngle = v; next.hand ??= 'right'; } else { delete next.helixAngle; delete next.hand; } return next; });
      if (node.helixAngle) out.push({ kind: 'choice', key: 'hand', label: 'Hand', options: HAND_RIGHT_LEFT_OPTIONS, get: n => self<typeof node>(n).hand ?? 'right', set: (n, v) => replace(n, i, { ...self<typeof node>(n), hand: v as 'right' | 'left' }) });
      number('z', 'Teeth', undefined, n => g(n).teeth, (n, v) => ({ ...g(n), teeth: Math.round(v) }));
      number('b', 'Face width', 'mm', (n, ctx) => ctx.num(g(n).faceWidth), (n, v) => ({ ...g(n), faceWidth: v }));
      number('rim', 'Rim Ø', 'mm', (n, ctx) => ctx.num(g(n).rim), (n, v) => ({ ...g(n), rim: v }));
      number('shift', 'Profile shift x', undefined, n => g(n).profileShift ?? 0, (n, v) => { const next = { ...g(n) }; delete next.shiftDefault; if (v) next.profileShift = v; else delete next.profileShift; return next; });
      number('ds', 'Thinner by', 'mm', (n, ctx) => ctx.num(g(n).thicknessReduction ?? 0), (n, v) => ({ ...g(n), thicknessReduction: v }));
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
      if (node.kind !== 'belt') keyed('rot', 'Rotation', '°', 'rotation');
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
      number('starts', 'Starts', undefined, n => g(n).starts, (n, v) => ({ ...g(n), starts: Math.max(1, Math.min(4, Math.round(v))) }));
      const throated = (n: Nodes) => n[self<typeof node>(n).mesh.gear]?.kind === 'worm-wheel';
      out.push({
        kind: 'choice', key: 'form', label: 'Worm form', options: throated(nodes)
          ? [{ value: 'ZA', label: 'ZA · throated wheel' }]
          : [{ value: 'ZI', label: 'ZI · involute' }, { value: 'ZA', label: 'ZA · straight sides' }],
        get: n => self<typeof node>(n).form,
        set: (n, v) => throated(n) && v === 'ZI' ? [...n] : replace(n, i, { ...self<typeof node>(n), form: v as 'ZI' | 'ZA' }),
      });
      number('L', 'Length', 'mm', (n, ctx) => ctx.num(g(n).length), (n, v) => ({ ...g(n), length: v }));
      number('bore', 'Bore', 'mm', (n, ctx) => ctx.num(g(n).bore ?? 0), (n, v) => ({ ...g(n), bore: v }));
      number('ds', 'Thinner by (axial)', 'mm', (n, ctx) => ctx.num(g(n).thicknessReduction ?? 0), (n, v) => ({ ...g(n), thicknessReduction: v }));
      number('dir', 'Direction', '°', n => g(n).mesh.direction ?? 0, (n, v) => ({ ...g(n), mesh: { ...g(n).mesh, direction: v } }));
      number('ph', 'Phase', '°', n => g(n).mesh.phase ?? 0, (n, v) => ({ ...g(n), mesh: { ...g(n).mesh, phase: v } }));
      return out;
    }
    case 'bevel-gear': {
      const g = (n: ModelNode) => n as typeof node;
      if (!node.mesh) {
        number('m', 'Module (heel)', 'mm', (n, ctx) => ctx.num(g(n).module), (n, v) => ({ ...g(n), module: v }));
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
      if (!node.mesh) number('rot', 'Rotation', '°', n => g(n).rotation ?? 0, (n, v) => ({ ...g(n), rotation: v }));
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
      if (!node.mesh) number('rot', 'Rotation', '°', n => g(n).rotation ?? 0, (n, v) => ({ ...g(n), rotation: v }));
      else {
        const other = nodes[node.mesh.gear];
        const nominal = (n: ModelNode, ctx: Parameters<typeof meshDistance>[3]) => other?.kind === 'gear' ? meshDistance(other, g(n), nodes, ctx) : other?.kind === 'internal-gear' ? insideDistance(other, g(n), nodes, ctx) : 0;
        number('dir', 'Direction', '°', n => g(n).mesh!.direction ?? 0, (n, v) => ({ ...g(n), mesh: { ...g(n).mesh!, direction: v } }));
        number('a', 'Centre distance', 'mm', (n, ctx) => ctx.num(g(n).mesh!.centerDistance ?? nominal(n, ctx)), (n, v, ctx) => { const mesh = { ...g(n).mesh! }; if (Math.abs(v - nominal(n, ctx)) < 1e-9) delete mesh.centerDistance; else mesh.centerDistance = v; return { ...g(n), mesh }; });
        number('ph', 'Phase', '°', n => g(n).mesh!.phase ?? 0, (n, v) => ({ ...g(n), mesh: { ...g(n).mesh!, phase: v } }));
      }
      return out;
    }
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
        set: (n, v) => { const f = self<F>(n); return replace(n, i, { ...f, corners: { ...f.corners, default: v as 'mitre' | 'butt' | 'none' } }); },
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
              next.cornerOverlap = v as 'butt' | 'partial' | 'full';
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
