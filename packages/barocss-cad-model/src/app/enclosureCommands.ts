// Interactive Studio commands for injection-molded enclosure DFM features (#1195):
// Mounting Boss, Lip & Groove, Snap-Fit Hook, and Vent / Grill.
import { withNode } from '../doc/graph';
import type { CableGrommetNode, CaptiveNutSlotNode, KeyholeSlotNode, LipGrooveNode, LivingHingeNode, MountingBossNode, PanelCutoutNode, PlasticRestNode, SnapFitNode, SnapGrooveNode, VentNode, WebNode } from '../doc/nodeTypes';
import type { DisplayFace, Vec3 } from '../engine/mesh';
import { refusal } from '../engine/refusal';
import { cross, dot } from '../engine/vec3';
import { refOf } from './bodyRef';
import type { Command, Ctx, Field, Values } from './commands';
import { pickedSketches } from './profiles';

interface SelectedPlanarFace {
  readonly body: Ctx['bodies'][number];
  readonly faceIndex: number;
  readonly face: DisplayFace;
  readonly faceName: string;
  readonly uv: [number, number];
}

const rHalf = (v: number) => Math.round(v * 2) / 2;

export function faceUVBasis(normal: Vec3): { uAxis: Vec3; vAxis: Vec3; nAxis: Vec3 } {
  const nl = Math.hypot(normal[0], normal[1], normal[2]) || 1;
  const nAxis: Vec3 = [normal[0] / nl, normal[1] / nl, normal[2] / nl];
  const ax = Math.abs(nAxis[0]), ay = Math.abs(nAxis[1]), az = Math.abs(nAxis[2]);
  if (az >= 1 - 1e-6) return { uAxis: [1, 0, 0], vAxis: [0, 1, 0], nAxis };
  if (ax >= 1 - 1e-6) return { uAxis: [0, 1, 0], vAxis: [0, 0, 1], nAxis };
  if (ay >= 1 - 1e-6) return { uAxis: [1, 0, 0], vAxis: [0, 0, 1], nAxis };
  const h = Math.hypot(nAxis[0], nAxis[1]);
  const uAxis: Vec3 = h > 1e-9 ? [-nAxis[1] / h, nAxis[0] / h, 0] : [1, 0, 0];
  const vAxis = cross(nAxis, uAxis);
  return { uAxis, vAxis, nAxis };
}

export function projectWorldToFaceUV(point: Vec3, normal: Vec3): [number, number] {
  const { uAxis, vAxis } = faceUVBasis(normal);
  return [dot(point, uAxis), dot(point, vAxis)];
}

export function selectedPlanarFace(ctx: Ctx): SelectedPlanarFace | null {
  if (ctx.selection.faces.length !== 1 || ctx.selection.edges.length > 0 || ctx.direct?.length) return null;
  const sel = ctx.selection.faces[0];
  const body = ctx.bodies[sel.body];
  const face = body?.mesh.faces[sel.face];
  if (!body || !face || face.kind !== 'plane') return null;
  const faceName = face.name.split('+')[0];
  if (!faceName) return null;
  const anchor = ctx.pick ?? face.centroid;
  const [u, v] = projectWorldToFaceUV(anchor, face.normal);
  return { body, faceIndex: sel.face, face, faceName, uv: [rHalf(u), rHalf(v)] };
}

export function faceUVBounds(picked: SelectedPlanarFace): { minU: number; maxU: number; minV: number; maxV: number; spanU: number; spanV: number } | null {
  const { positions, faceOfVertex } = picked.body.mesh;
  const { uAxis, vAxis } = faceUVBasis(picked.face.normal);
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  let count = 0;
  for (let i = 0; i < faceOfVertex.length; i++) {
    if (faceOfVertex[i] !== picked.faceIndex) continue;
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    const u = x * uAxis[0] + y * uAxis[1] + z * uAxis[2];
    const v = x * vAxis[0] + y * vAxis[1] + z * vAxis[2];
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
    count++;
  }
  if (count === 0) return null;
  return { minU, maxU, minV, maxV, spanU: maxU - minU, spanV: maxV - minV };
}

function defaultVentDimensions(picked: SelectedPlanarFace | null): { width: number; height: number } {
  if (!picked) return { width: 40, height: 24 };
  const bounds = faceUVBounds(picked);
  if (!bounds) return { width: 40, height: 24 };
  const margin = 2;
  const availU = Math.max(0, Math.min(picked.uv[0] - bounds.minU, bounds.maxU - picked.uv[0]) - margin) * 2;
  const availV = Math.max(0, Math.min(picked.uv[1] - bounds.minV, bounds.maxV - picked.uv[1]) - margin) * 2;
  const maxW = Math.min(bounds.spanU * 0.6, availU > 0 ? availU : bounds.spanU * 0.6);
  const maxH = Math.min(bounds.spanV * 0.6, availV > 0 ? availV : bounds.spanV * 0.6);
  return {
    width: Math.min(40, Math.max(8, rHalf(maxW))),
    height: Math.min(24, Math.max(8, rHalf(maxH))),
  };
}

const ok = { ok: true } as const;
const no = (reason: string) => ({ ok: false as const, reason });
const MOUNTING_BOSS_NO_FACE = no('Select one planar face to place the mounting boss on.');
const LIP_GROOVE_NO_FACE = no('Select the open rim face of a shelled enclosure body.');
const SNAP_FIT_NO_FACE = no('Select one planar face to mount the snap-fit hook on.');
const VENT_NO_FACE = no('Select one planar face to cut the vent grill into.');
const WEB_NO_FACE = no('Select one planar face (e.g. an enclosure floor or plate face) to build a stiffening rib web on.');
const PLASTIC_REST_NO_FACE = no('Select one planar face to place the rest pad on.');
const WEB_DEFAULTS: Values = {
  pattern: 'grid',
  rows: 2,
  columns: 2,
  spokeCount: 6,
  ribThickness: 1.6,
  height: 8,
  draft: 0,
  margin: 0,
  angle: 0,
};

type HeatSetInsertPresetId = 'm2' | 'm2.5' | 'm3' | 'm4' | 'm5';
interface HeatSetInsertPreset {
  readonly outerDiameter: number;
  readonly height: number;
  readonly holeDiameter: number;
  readonly holeDepth: number;
  readonly draft: number;
  readonly ribCount: number;
  readonly ribThickness: number;
  readonly ribHeight: number;
  readonly ribLength: number;
}

/** Standard Ruthex / CNC Kitchen / McMaster-Carr brass heat-set insert boss dimensions (#2651). */
export const HEAT_SET_BOSS_PRESETS: Readonly<Record<HeatSetInsertPresetId, HeatSetInsertPreset>> = {
  m2: { outerDiameter: 6.4, height: 6.5, holeDiameter: 3.2, holeDepth: 4.5, draft: 1, ribCount: 4, ribThickness: 1.2, ribHeight: 4.5, ribLength: 3.5 },
  'm2.5': { outerDiameter: 7.6, height: 7.5, holeDiameter: 4.0, holeDepth: 5.5, draft: 1, ribCount: 4, ribThickness: 1.4, ribHeight: 5, ribLength: 4 },
  m3: { outerDiameter: 8.4, height: 9, holeDiameter: 4.0, holeDepth: 6.5, draft: 1.5, ribCount: 4, ribThickness: 1.6, ribHeight: 6, ribLength: 4.5 },
  m4: { outerDiameter: 10.8, height: 12, holeDiameter: 5.6, holeDepth: 9, draft: 1.5, ribCount: 4, ribThickness: 2.0, ribHeight: 8, ribLength: 5.5 },
  m5: { outerDiameter: 12.8, height: 14, holeDiameter: 6.4, holeDepth: 10.5, draft: 1.5, ribCount: 4, ribThickness: 2.4, ribHeight: 9.5, ribLength: 6.5 },
};

const MOUNTING_BOSS_PRESET_OPTIONS = [
  { value: 'custom', label: 'Custom' },
  { value: 'm2', label: 'M2 Heat-Set Insert (Ø3.2 bore)' },
  { value: 'm2.5', label: 'M2.5 Heat-Set Insert (Ø4.0 bore)' },
  { value: 'm3', label: 'M3 Heat-Set Insert (Ø4.0 bore)' },
  { value: 'm4', label: 'M4 Heat-Set Insert (Ø5.6 bore)' },
  { value: 'm5', label: 'M5 Heat-Set Insert (Ø6.4 bore)' },
] as const;

const MOUNTING_BOSS_DIM_KEYS = [
  'outerDiameter', 'height', 'holeDiameter', 'holeDepth', 'draft',
  'ribCount', 'ribThickness', 'ribHeight', 'ribLength',
] as const;

const MOUNTING_BOSS_FIELDS: readonly Field[] = [
  { key: 'preset', label: 'Insert preset', kind: 'choice', options: MOUNTING_BOSS_PRESET_OPTIONS },
  { key: 'outerDiameter', label: 'Outer Ø', kind: 'mm', min: 0.4 },
  { key: 'height', label: 'Height', kind: 'mm', min: 0.1 },
  { key: 'holeDiameter', label: 'Pilot hole Ø', kind: 'mm', min: 0 },
  { key: 'holeDepth', label: 'Hole depth', kind: 'mm', min: 0.1, when: v => Number(v.holeDiameter ?? 0) > 0 },
  { key: 'draft', label: 'Draft angle', kind: 'deg', min: 0, max: 25, step: 0.5 },
  { key: 'ribCount', label: 'Radial ribs', kind: 'count', min: 0, max: 12 },
  { key: 'ribThickness', label: 'Rib thickness', kind: 'mm', min: 0.1, when: v => Number(v.ribCount ?? 0) > 0 },
  { key: 'ribHeight', label: 'Rib height', kind: 'mm', min: 0.1, when: v => Number(v.ribCount ?? 0) > 0 },
  { key: 'ribLength', label: 'Rib length', kind: 'mm', min: 0.1, when: v => Number(v.ribCount ?? 0) > 0 },
  { key: 'ribAngle', label: 'Rib angle', kind: 'deg', min: -180, max: 180, step: 15, when: v => Number(v.ribCount ?? 0) > 0 },
  { key: 'x', label: 'Centre U', kind: 'mm' },
  { key: 'y', label: 'Centre V', kind: 'mm' },
];

const LIP_GROOVE_DEFAULTS: Values = {
  mode: 'lip',
  side: 'inner',
  lipHeight: 2.5,
  lipThickness: 1.5,
  clearance: 0.15,
};

export const mountingBossCommand: Command = {
  id: 'mounting-boss',
  label: 'Mounting Boss',
  icon: 'cad-cylinder',
  group: 'create',
  keywords: 'boss standoff screw mount enclosure injection dfm rib pilot hole heat set insert m2 m3 m4 m5 brass',
  hint: 'Add a parametric screw or heat-set insert mounting boss (M2–M5 presets or custom) with pilot hole, draft, and radial stiffening ribs',
  available: ctx => selectedPlanarFace(ctx) ? ok : MOUNTING_BOSS_NO_FACE,
  defaults: (ctx): Values => {
    const picked = selectedPlanarFace(ctx);
    return {
      preset: 'custom',
      outerDiameter: 10,
      height: 14,
      holeDiameter: 3.5,
      holeDepth: 11,
      draft: 1.5,
      ribCount: 4,
      ribThickness: 1.6,
      ribHeight: 9,
      ribLength: 5,
      ribAngle: 0,
      x: picked?.uv[0] ?? 0,
      y: picked?.uv[1] ?? 0,
    };
  },
  derive: (_ctx, values, changed): Values => {
    if (changed.includes('preset')) {
      const id = String(values.preset ?? 'custom');
      if (id in HEAT_SET_BOSS_PRESETS) {
        return { ...values, ...HEAT_SET_BOSS_PRESETS[id as HeatSetInsertPresetId] };
      }
      return values;
    }
    if (values.preset && values.preset !== 'custom' && changed.some(k => (MOUNTING_BOSS_DIM_KEYS as readonly string[]).includes(k))) {
      return { ...values, preset: 'custom' };
    }
    return values;
  },
  fields: ctx => {
    const picked = selectedPlanarFace(ctx);
    if (!picked) return MOUNTING_BOSS_FIELDS;
    const nAxis = picked.face.normal;
    const faceProj = dot(picked.face.centroid, nAxis);
    const b = picked.body.mesh.bounds;
    const maxProj = Math.max(b.min[0] * nAxis[0], b.max[0] * nAxis[0])
      + Math.max(b.min[1] * nAxis[1], b.max[1] * nAxis[1])
      + Math.max(b.min[2] * nAxis[2], b.max[2] * nAxis[2]);
    const interiorNormalSpan = maxProj - faceProj;
    if (!(Number.isFinite(interiorNormalSpan) && interiorNormalSpan > 0.5)) return MOUNTING_BOSS_FIELDS;
    const maxHeight = +interiorNormalSpan.toFixed(3);
    return MOUNTING_BOSS_FIELDS.map(f => (f.key === 'height' ? { ...f, max: maxHeight } : f));
  },
  steps: ctx => {
    const picked = selectedPlanarFace(ctx);
    return picked ? [{ label: 'Face', text: picked.faceName, done: true }] : [];
  },
  handles: (ctx, v) => {
    const picked = selectedPlanarFace(ctx);
    if (!picked) return [];
    const { uAxis, vAxis, nAxis } = faceUVBasis(picked.face.normal);
    const u = Number(v.x), w = Number(v.y), h = Number(v.height), od = Number(v.outerDiameter);
    if (![u, w, h, od].every(Number.isFinite)) return [];
    const planeDist = dot(picked.face.centroid, nAxis);
    const base: Vec3 = [
      u * uAxis[0] + w * vAxis[0] + planeDist * nAxis[0],
      u * uAxis[1] + w * vAxis[1] + planeDist * nAxis[1],
      u * uAxis[2] + w * vAxis[2] + planeDist * nAxis[2],
    ];
    return [
      { key: 'x', at: base, dir: uAxis, pair: { key: 'y', dir: vAxis } },
      { key: 'height', at: [base[0] + nAxis[0] * h, base[1] + nAxis[1] * h, base[2] + nAxis[2] * h], dir: nAxis, min: 0.1 },
      {
        key: 'outerDiameter',
        at: [
          base[0] + uAxis[0] * (od / 2) + nAxis[0] * (h / 2),
          base[1] + uAxis[1] * (od / 2) + nAxis[1] * (h / 2),
          base[2] + uAxis[2] * (od / 2) + nAxis[2] * (h / 2),
        ],
        dir: uAxis,
        min: 0.4,
        scale: 2,
      },
    ];
  },
  build: (ctx, v) => {
    const picked = selectedPlanarFace(ctx);
    if (!picked) throw refusal('BAD_REFERENCE', 'Select one planar face to place the mounting boss on.');
    const outerDiameter = Number(v.outerDiameter);
    const height = Number(v.height);
    const holeDiameter = Number(v.holeDiameter ?? 0);
    const holeDepth = Number(v.holeDepth ?? height);
    const draft = Number(v.draft ?? 0);
    const rawRibCount = Number(v.ribCount ?? 0);
    if (!Number.isInteger(rawRibCount) || rawRibCount < 0 || rawRibCount > 12) {
      throw refusal('VALUE', `Radial rib count (${v.ribCount}) must be an integer between 0 and 12.`);
    }
    const ribCount = rawRibCount;
    if (!(Number.isFinite(outerDiameter) && outerDiameter >= 0.4)) {
      throw refusal('VALUE', 'Mounting boss outer diameter must be at least 0.4 mm.');
    }
    if (!(Number.isFinite(height) && height >= 0.1)) {
      throw refusal('VALUE', 'Mounting boss height must be at least 0.1 mm.');
    }
    if (!(Number.isFinite(draft) && draft >= 0 && draft < 30)) {
      throw refusal('VALUE', 'Mounting boss draft angle must be between 0° and 30°.');
    }
    if (!(Number.isFinite(holeDiameter) && holeDiameter >= 0)) {
      throw refusal('VALUE', 'Mounting boss pilot hole diameter must be non-negative.');
    }
    if (holeDiameter > 0) {
      const topOuterDiameter = outerDiameter - 2 * height * Math.tan((draft * Math.PI) / 180);
      if (holeDiameter >= outerDiameter) {
        throw refusal('VALUE', `Pilot hole diameter (${holeDiameter} mm) must be smaller than boss outer diameter (${outerDiameter} mm).`);
      }
      if (holeDiameter > topOuterDiameter - 0.2) {
        throw refusal('VALUE', `Pilot hole diameter (${holeDiameter} mm) leaves less than 0.1 mm wall at the top (top OD ${topOuterDiameter.toFixed(2)} mm).`);
      }
    }
    // Enforce normal-axis cavity envelope when placed on an interior housing face (#5429).
    const nAxis = picked.face.normal;
    const faceProj = dot(picked.face.centroid, nAxis);
    const b = picked.body.mesh.bounds;
    const maxProj = Math.max(b.min[0] * nAxis[0], b.max[0] * nAxis[0])
      + Math.max(b.min[1] * nAxis[1], b.max[1] * nAxis[1])
      + Math.max(b.min[2] * nAxis[2], b.max[2] * nAxis[2]);
    const interiorNormalSpan = maxProj - faceProj;
    if (Number.isFinite(interiorNormalSpan) && interiorNormalSpan > 0.5 && height > interiorNormalSpan + 1e-4) {
      const safeMax = +interiorNormalSpan.toFixed(3);
      throw refusal('VALUE', `Mounting boss height (${height} mm) exceeds housing cavity depth along face normal (safe max ${safeMax} mm).`, { safeMax });
    }
    const ribThickness = Number(v.ribThickness ?? 1.6);
    const ribHeight = Number(v.ribHeight ?? height * 0.75);
    const ribLength = Number(v.ribLength ?? outerDiameter * 0.5);
    const ribAngle = Number(v.ribAngle ?? 0);
    const x = Number(v.x), y = Number(v.y);
    const node: MountingBossNode = {
      kind: 'mounting-boss',
      parent: refOf(picked.body),
      face: picked.faceName,
      center: [x, y],
      outerDiameter,
      height,
      ...(holeDiameter > 0 ? { holeDiameter, holeDepth } : {}),
      ...(draft > 0 ? { draft } : {}),
      ...(ribCount > 0 ? { ribCount, ribThickness, ribHeight, ribLength, ...(ribAngle !== 0 ? { ribAngle } : {}) } : {}),
    };
    return withNode(ctx.doc, node);
  },
};

export const LIP_GROOVE_FIELDS: readonly Field[] = [
  { key: 'mode', label: 'Type', kind: 'choice', options: [{ value: 'lip', label: 'Lip (raised)' }, { value: 'groove', label: 'Groove (recessed)' }] },
  { key: 'side', label: 'Side', kind: 'choice', options: [{ value: 'inner', label: 'Inner wall' }, { value: 'outer', label: 'Outer wall' }] },
  { key: 'lipHeight', label: 'Lip height', kind: 'mm', min: 0.1, step: 0.5 },
  { key: 'lipThickness', label: 'Lip thickness', kind: 'mm', min: 0.1, step: 0.1 },
  { key: 'clearance', label: 'Clearance', kind: 'mm', min: 0, step: 0.05 },
];
const SNAP_FIT_FIELDS: readonly Field[] = [
  { key: 'beamLength', label: 'Beam length', kind: 'mm', min: 0.5 },
  { key: 'width', label: 'Width', kind: 'mm', min: 0.3 },
  { key: 'baseThickness', label: 'Base thickness', kind: 'mm', min: 0.2, step: 0.1 },
  { key: 'tipThickness', label: 'Tip thickness', kind: 'mm', min: 0.15, step: 0.1 },
  { key: 'hookUndercut', label: 'Hook undercut', kind: 'mm', min: 0.1, step: 0.1 },
  { key: 'entryAngle', label: 'Entry angle', kind: 'deg', min: 5, max: 85 },
  { key: 'retentionAngle', label: 'Retention angle', kind: 'deg', min: 15, max: 90 },
  { key: 'direction', label: 'Hook direction', kind: 'deg', min: -180, max: 360, step: 15 },
  { key: 'x', label: 'Position U', kind: 'mm' },
  { key: 'y', label: 'Position V', kind: 'mm' },
];

const lipGrooveCommand: Command = {
  id: 'lip-groove',
  label: 'Lip & Groove',
  icon: 'cad-shell',
  group: 'modify',
  keywords: 'lip groove rim flange mating shell enclosure housing step rabbet dfm',
  hint: 'Create a stepped mating lip or rabbet groove around the open rim of a shelled enclosure half',
  available: ctx => selectedPlanarFace(ctx) ? ok : LIP_GROOVE_NO_FACE,
  defaults: () => LIP_GROOVE_DEFAULTS,
  fields: () => LIP_GROOVE_FIELDS,
  steps: ctx => {
    const picked = selectedPlanarFace(ctx);
    return picked ? [{ label: 'Rim face', text: picked.faceName, done: true }] : [];
  },
  handles: (ctx, v) => {
    const picked = selectedPlanarFace(ctx);
    if (!picked) return [];
    const { uAxis, nAxis } = faceUVBasis(picked.face.normal);
    const lipHeight = Number(v.lipHeight);
    const lipThickness = Number(v.lipThickness);
    if (!Number.isFinite(lipHeight) || !Number.isFinite(lipThickness)) return [];
    const sign = v.mode === 'groove' ? -1 : 1;
    const hDir: Vec3 = [nAxis[0] * sign || 0, nAxis[1] * sign || 0, nAxis[2] * sign || 0];
    const c = picked.face.centroid;
    return [
      { key: 'lipHeight', at: [c[0] + hDir[0] * lipHeight, c[1] + hDir[1] * lipHeight, c[2] + hDir[2] * lipHeight], dir: hDir, min: 0.1, step: 0.5 },
      { key: 'lipThickness', at: [c[0] + uAxis[0] * lipThickness, c[1] + uAxis[1] * lipThickness, c[2] + uAxis[2] * lipThickness], dir: uAxis, min: 0.1, step: 0.1 },
    ];
  },
  build: (ctx, v) => {
    const picked = selectedPlanarFace(ctx);
    if (!picked) throw refusal('BAD_REFERENCE', 'Select the open rim face of a shelled enclosure body.');
    const side = v.side === 'outer' ? 'outer' : 'inner';
    const mode = v.mode === 'groove' ? 'groove' : 'lip';
    const node: LipGrooveNode = {
      kind: 'lip-groove',
      parent: refOf(picked.body),
      face: picked.faceName,
      lipHeight: Number(v.lipHeight),
      lipThickness: Number(v.lipThickness),
      clearance: Number(v.clearance ?? 0),
      side,
      mode,
    };
    return withNode(ctx.doc, node);
  },
};

export const snapFitCommand: Command = {
  id: 'snap-fit',
  label: 'Snap-Fit Hook',
  icon: 'cad-extrude',
  group: 'create',
  keywords: 'snap fit hook cantilever latch clip enclosure injection dfm undercut',
  hint: 'Add a tapered cantilever snap-fit latch with hook undercut, entry ramp, and retention angle',
  available: ctx => selectedPlanarFace(ctx) ? ok : SNAP_FIT_NO_FACE,
  defaults: (ctx): Values => {
    const picked = selectedPlanarFace(ctx);
    return {
      beamLength: 10,
      width: 8,
      baseThickness: 2.2,
      tipThickness: 1.3,
      hookUndercut: 1.4,
      entryAngle: 30,
      retentionAngle: 85,
      direction: 0,
      x: picked?.uv[0] ?? 0,
      y: picked?.uv[1] ?? 0,
    };
  },
  fields: () => SNAP_FIT_FIELDS,
  steps: ctx => {
    const picked = selectedPlanarFace(ctx);
    return picked ? [{ label: 'Face', text: picked.faceName, done: true }] : [];
  },
  handles: (ctx, v) => {
    const picked = selectedPlanarFace(ctx);
    if (!picked) return [];
    const { uAxis, vAxis, nAxis } = faceUVBasis(picked.face.normal);
    const u = Number(v.x), w = Number(v.y), len = Number(v.beamLength);
    if (![u, w, len].every(Number.isFinite)) return [];
    const planeDist = dot(picked.face.centroid, nAxis);
    const base: Vec3 = [
      u * uAxis[0] + w * vAxis[0] + planeDist * nAxis[0],
      u * uAxis[1] + w * vAxis[1] + planeDist * nAxis[1],
      u * uAxis[2] + w * vAxis[2] + planeDist * nAxis[2],
    ];
    return [
      { key: 'x', at: base, dir: uAxis, pair: { key: 'y', dir: vAxis } },
      { key: 'beamLength', at: [base[0] + nAxis[0] * len, base[1] + nAxis[1] * len, base[2] + nAxis[2] * len], dir: nAxis, min: 0.5 },
    ];
  },
  build: (ctx, v) => {
    const picked = selectedPlanarFace(ctx);
    if (!picked) throw refusal('BAD_REFERENCE', 'Select one planar face to mount the snap-fit hook on.');
    const beamLength = Number(v.beamLength);
    const hookUndercut = Number(v.hookUndercut);
    if (!(Number.isFinite(beamLength) && beamLength >= 0.5)) {
      throw refusal('VALUE', 'Snap-fit beam length must be at least 0.5 mm.');
    }
    if (!(Number.isFinite(hookUndercut) && hookUndercut >= 0.1)) {
      throw refusal('VALUE', 'Snap-fit hook undercut must be at least 0.1 mm.');
    }
    if (hookUndercut > beamLength + 1e-6) {
      throw refusal('VALUE', `Snap-fit hook undercut (${hookUndercut} mm) exceeds cantilever beam length (safe max ${+beamLength.toFixed(3)} mm).`, { safeMax: +beamLength.toFixed(3) });
    }
    const node: SnapFitNode = {
      kind: 'snap-fit',
      parent: refOf(picked.body),
      face: picked.faceName,
      position: [Number(v.x), Number(v.y)],
      direction: Number(v.direction ?? 0),
      baseThickness: Number(v.baseThickness),
      tipThickness: Number(v.tipThickness),
      beamLength,
      width: Number(v.width),
      hookUndercut,
      entryAngle: Number(v.entryAngle ?? 30),
      retentionAngle: Number(v.retentionAngle ?? 85),
    };
    return withNode(ctx.doc, node);
  },
};

export const ventCommand: Command = {
  id: 'vent',
  label: 'Vent / Grill',
  icon: 'cad-pattern-linear',
  group: 'modify',
  keywords: 'vent grill cooling slot honeycomb radial perforation airflow enclosure dfm',
  hint: 'Cut a parametric linear, honeycomb, or radial cooling vent pattern into a planar wall',
  available: ctx => selectedPlanarFace(ctx) ? ok : VENT_NO_FACE,
  defaults: (ctx): Values => {
    const picked = selectedPlanarFace(ctx);
    const { width, height } = defaultVentDimensions(picked);
    return {
      pattern: 'linear',
      boundary: 'rectangle',
      width,
      height,
      rimWidth: 2,
      sparWidth: 2,
      slotWidth: 3,
      depth: 0,
      spokeCount: 6,
      angle: 0,
      x: picked?.uv[0] ?? 0,
      y: picked?.uv[1] ?? 0,
    };
  },
  fields: (ctx, values): Field[] => {
    const hasSketch = pickedSketches(ctx.doc.nodes, ctx.selection.sketches).length === 1;
    const pattern = String(values?.pattern ?? 'linear');
    const boundary = String(values?.boundary ?? 'rectangle');
    return [
      {
        key: 'pattern',
        label: 'Pattern',
        kind: 'choice',
        options: [
          { value: 'linear', label: 'Linear slots' },
          { value: 'honeycomb', label: 'Honeycomb' },
          { value: 'radial', label: 'Radial rings' },
          { value: 'grid', label: 'Grid' },
        ],
      },
      {
        key: 'boundary',
        label: 'Boundary',
        kind: 'choice',
        options: [{ value: 'rectangle', label: 'Rectangle' }, { value: 'circle', label: 'Circle' }],
        when: () => !hasSketch,
      },
      { key: 'width', label: boundary === 'circle' ? 'Diameter' : 'Width', kind: 'mm', min: 2, when: () => !hasSketch },
      { key: 'height', label: 'Height', kind: 'mm', min: 2, when: () => !hasSketch && boundary === 'rectangle' },
      { key: 'rimWidth', label: 'Rim width', kind: 'mm', min: 0, step: 0.5 },
      { key: 'sparWidth', label: 'Spar width', kind: 'mm', min: 0.2, step: 0.2 },
      { key: 'slotWidth', label: 'Slot width', kind: 'mm', min: 0.3, step: 0.2 },
      { key: 'depth', label: 'Cut depth (0: through)', kind: 'mm', min: 0, step: 0.5 },
      { key: 'spokeCount', label: 'Radial spars', kind: 'count', min: 3, max: 16, when: () => pattern === 'radial' },
      { key: 'angle', label: 'Pattern angle', kind: 'deg', min: -180, max: 180, step: 15 },
      { key: 'x', label: 'Centre U', kind: 'mm', when: () => !hasSketch },
      { key: 'y', label: 'Centre V', kind: 'mm', when: () => !hasSketch },
    ];
  },
  steps: ctx => {
    const picked = selectedPlanarFace(ctx);
    const sketches = pickedSketches(ctx.doc.nodes, ctx.selection.sketches);
    return [
      ...(picked ? [{ label: 'Face', text: picked.faceName, done: true }] : []),
      ...(sketches.length === 1 ? [{ label: 'Outline', text: `Sketch ${sketches[0] + 1}`, done: true }] : []),
    ];
  },
  handles: (ctx, v) => {
    const picked = selectedPlanarFace(ctx);
    if (!picked) return [];
    const { uAxis, vAxis, nAxis } = faceUVBasis(picked.face.normal);
    const hasSketch = pickedSketches(ctx.doc.nodes, ctx.selection.sketches).length === 1;
    if (hasSketch) {
      const slot = Number(v.slotWidth);
      if (!Number.isFinite(slot)) return [];
      const c = picked.face.centroid;
      return [{ key: 'slotWidth', at: [c[0] + uAxis[0] * slot, c[1] + uAxis[1] * slot, c[2] + uAxis[2] * slot], dir: uAxis, min: 0.3, step: 0.2 }];
    }
    const u = Number(v.x), w = Number(v.y), width = Number(v.width), height = Number(v.height);
    if (![u, w, width].every(Number.isFinite)) return [];
    const planeDist = dot(picked.face.centroid, nAxis);
    const base: Vec3 = [
      u * uAxis[0] + w * vAxis[0] + planeDist * nAxis[0],
      u * uAxis[1] + w * vAxis[1] + planeDist * nAxis[1],
      u * uAxis[2] + w * vAxis[2] + planeDist * nAxis[2],
    ];
    const halfW = width / 2;
    const out = [
      { key: 'x', at: base, dir: uAxis, pair: { key: 'y', dir: vAxis } },
      { key: 'width', at: [base[0] + uAxis[0] * halfW, base[1] + uAxis[1] * halfW, base[2] + uAxis[2] * halfW] as Vec3, dir: uAxis, scale: 2, min: 2 },
    ];
    if (v.boundary !== 'circle' && Number.isFinite(height)) {
      const halfH = height / 2;
      out.push({ key: 'height', at: [base[0] + vAxis[0] * halfH, base[1] + vAxis[1] * halfH, base[2] + vAxis[2] * halfH] as Vec3, dir: vAxis, scale: 2, min: 2 });
    }
    return out;
  },
  build: (ctx, v) => {
    const picked = selectedPlanarFace(ctx);
    if (!picked) throw refusal('BAD_REFERENCE', 'Select one planar face to cut the vent grill into.');
    const sketches = pickedSketches(ctx.doc.nodes, ctx.selection.sketches);
    const pattern = v.pattern === 'honeycomb' || v.pattern === 'radial' || v.pattern === 'grid' ? v.pattern : 'linear';
    const boundary = v.boundary === 'circle' ? 'circle' : 'rectangle';
    const node: VentNode = {
      kind: 'vent',
      parent: refOf(picked.body),
      face: picked.faceName,
      ...(sketches.length === 1
        ? { sketch: sketches[0] }
        : {
          boundary,
          center: [Number(v.x), Number(v.y)],
          width: Number(v.width),
          ...(boundary === 'rectangle' ? { height: Number(v.height) } : {}),
        }),
      pattern,
      rimWidth: Number(v.rimWidth ?? 2),
      sparWidth: Number(v.sparWidth),
      slotWidth: Number(v.slotWidth),
      ...(Number(v.depth ?? 0) > 0 ? { depth: Number(v.depth) } : {}),
      ...(Number(v.angle ?? 0) !== 0 ? { angle: Number(v.angle) } : {}),
      ...(pattern === 'radial' ? { spokeCount: Math.round(Number(v.spokeCount ?? 6)) } : {}),
    };
    return withNode(ctx.doc, node);
  },
};

export const webCommand: Command = {
  id: 'web',
  label: 'Web',
  icon: 'cad-web',
  group: 'create',
  keywords: 'web rib grid stiffening ribs enclosure plastic internal ribs cross diagonal radial draft',
  hint: 'Add a stiffening rib network (Grid, Cross, Diagonal, or Radial) clipped to a planar face boundary with optional mold draft',
  available: ctx => selectedPlanarFace(ctx) ? ok : WEB_NO_FACE,
  defaults: () => WEB_DEFAULTS,
  fields: (_ctx, values): Field[] => {
    const pattern = String(values?.pattern ?? 'grid');
    return [
      {
        key: 'pattern',
        label: 'Pattern',
        kind: 'choice',
        options: [
          { value: 'grid', label: 'Grid' },
          { value: 'cross', label: 'Cross (+)' },
          { value: 'diagonal', label: 'Diagonal (×)' },
          { value: 'radial', label: 'Radial spokes' },
        ],
      },
      { key: 'rows', label: 'Rows', kind: 'count', min: 0, max: 12, when: () => pattern === 'grid' },
      { key: 'columns', label: 'Columns', kind: 'count', min: 0, max: 12, when: () => pattern === 'grid' },
      { key: 'spokeCount', label: 'Spokes', kind: 'count', min: 3, max: 16, when: () => pattern === 'radial' },
      { key: 'ribThickness', label: 'Rib thickness', kind: 'mm', min: 0.2 },
      { key: 'height', label: 'Height', kind: 'mm', min: 0.1 },
      { key: 'draft', label: 'Draft angle', kind: 'deg', min: 0, max: 15, step: 0.5 },
      { key: 'margin', label: 'Wall inset', kind: 'mm', min: 0 },
      { key: 'angle', label: 'Angle', kind: 'deg', min: -180, max: 180, step: 15 },
    ];
  },
  steps: ctx => {
    const picked = selectedPlanarFace(ctx);
    return picked ? [{ label: 'Face', text: picked.faceName, done: true }] : [];
  },
  handles: (ctx, v) => {
    const picked = selectedPlanarFace(ctx);
    if (!picked) return [];
    const { nAxis } = faceUVBasis(picked.face.normal);
    const h = Number(v.height);
    if (!Number.isFinite(h)) return [];
    const base = picked.face.centroid;
    return [
      { key: 'height', at: [base[0] + nAxis[0] * h, base[1] + nAxis[1] * h, base[2] + nAxis[2] * h] as Vec3, dir: nAxis, min: 0.1 },
    ];
  },
  build: (ctx, v) => {
    const picked = selectedPlanarFace(ctx);
    if (!picked) throw refusal('BAD_REFERENCE', 'Select one planar face to build a stiffening rib web on.');
    const pattern = v.pattern === 'cross' || v.pattern === 'diagonal' || v.pattern === 'radial' ? v.pattern : 'grid';
    const rows = Math.round(Number(v.rows ?? 2));
    const columns = Math.round(Number(v.columns ?? 2));
    const spokeCount = Math.round(Number(v.spokeCount ?? 6));
    const ribThickness = Number(v.ribThickness);
    const height = Number(v.height);
    const draft = Number(v.draft ?? 0);
    const margin = Number(v.margin ?? 0);
    const angle = Number(v.angle ?? 0);
    const node: WebNode = {
      kind: 'web',
      parent: refOf(picked.body),
      face: picked.faceName,
      pattern,
      ...(pattern === 'grid' ? { rows, columns } : {}),
      ...(pattern === 'radial' ? { spokeCount } : {}),
      ribThickness,
      height,
      ...(draft > 0 ? { draft } : {}),
      ...(margin > 0 ? { margin } : {}),
      ...(angle !== 0 ? { angle } : {}),
    };
    return withNode(ctx.doc, node);
  },
};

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

const PLASTIC_REST_FIELDS: readonly Field[] = [
  { key: 'mode', label: 'Mode', kind: 'choice', options: PLASTIC_REST_MODE_OPTIONS },
  { key: 'shape', label: 'Shape', kind: 'choice', options: PLASTIC_REST_SHAPE_OPTIONS },
  { key: 'width', label: 'Width / Ø', kind: 'mm', min: 1 },
  { key: 'length', label: 'Length', kind: 'mm', min: 1, when: v => v.shape !== 'circle' },
  { key: 'height', label: 'Height / depth', kind: 'mm', min: 0.2 },
  { key: 'cornerRadius', label: 'Corner radius', kind: 'mm', min: 0, when: v => (v.shape ?? 'rectangle') === 'rectangle' },
  { key: 'draft', label: 'Draft angle', kind: 'deg', min: 0, max: 25, step: 0.5 },
  { key: 'rimWidth', label: 'Rim width', kind: 'mm', min: 0.4, when: v => v.mode === 'stepped' },
  { key: 'recessDepth', label: 'Seat depth', kind: 'mm', min: 0.2, when: v => v.mode === 'stepped' },
  { key: 'angle', label: 'Rotation', kind: 'deg', min: -180, max: 180, step: 15 },
  { key: 'x', label: 'Centre U', kind: 'mm' },
  { key: 'y', label: 'Centre V', kind: 'mm' },
];

const LIVING_HINGE_NO_FACE = no('Select one planar face to cut the living hinge on.');

const LIVING_HINGE_PATTERN_OPTIONS = [
  { value: 'staggered', label: 'Staggered kerf' },
  { value: 'straight', label: 'Parallel slots' },
  { value: 'lattice', label: 'Lattice (2-3 split)' },
] as const;

const LIVING_HINGE_FIELDS: readonly Field[] = [
  { key: 'pattern', label: 'Pattern', kind: 'choice', options: LIVING_HINGE_PATTERN_OPTIONS },
  { key: 'hingeLength', label: 'Bend length', kind: 'mm', min: 4 },
  { key: 'hingeWidth', label: 'Zone width', kind: 'mm', min: 2 },
  { key: 'slitWidth', label: 'Slit kerf', kind: 'mm', min: 0.3, step: 0.1 },
  { key: 'slitPitch', label: 'Slit pitch', kind: 'mm', min: 0.8, step: 0.2 },
  { key: 'bridgeWidth', label: 'Bridge width', kind: 'mm', min: 0.4, step: 0.2 },
  { key: 'depth', label: 'Depth (0 = through)', kind: 'mm', min: 0, step: 0.5 },
  { key: 'angle', label: 'Rotation', kind: 'deg', min: -180, max: 180, step: 15 },
  { key: 'x', label: 'Centre U', kind: 'mm' },
  { key: 'y', label: 'Centre V', kind: 'mm' },
];

const SNAP_GROOVE_NO_FACE = no('Select one planar face to place the snap groove on.');

const SNAP_GROOVE_STYLE_OPTIONS = [
  { value: 'pocket', label: 'Recessed pocket' },
  { value: 'window', label: 'Through window' },
  { value: 'loop', label: 'Raised catch loop' },
] as const;

const SNAP_GROOVE_FIELDS: readonly Field[] = [
  { key: 'style', label: 'Style', kind: 'choice', options: SNAP_GROOVE_STYLE_OPTIONS },
  { key: 'width', label: 'Width', kind: 'mm', min: 0.8, step: 0.5 },
  { key: 'height', label: 'Length', kind: 'mm', min: 0.8, step: 0.5 },
  { key: 'depth', label: 'Depth / clearance', kind: 'mm', min: 0.2, step: 0.5, when: v => v.style !== 'window' },
  { key: 'wallThickness', label: 'Loop thickness', kind: 'mm', min: 0.4, step: 0.2, when: v => v.style === 'loop' },
  { key: 'leadIn', label: 'Entry lead-in', kind: 'mm', min: 0, step: 0.5, when: v => v.style !== 'loop' },
  { key: 'angle', label: 'Rotation', kind: 'deg', min: -180, max: 180, step: 15 },
  { key: 'x', label: 'Centre U', kind: 'mm' },
  { key: 'y', label: 'Centre V', kind: 'mm' },
];

const KEYHOLE_SLOT_NO_FACE = no('Select one planar face to cut the keyhole slot into.');

const KEYHOLE_SLOT_STYLE_OPTIONS = [
  { value: 'through', label: 'Through keyhole' },
  { value: 'stepped', label: 'Stepped locking undercut' },
] as const;

const KEYHOLE_SLOT_FIELDS: readonly Field[] = [
  { key: 'style', label: 'Style', kind: 'choice', options: KEYHOLE_SLOT_STYLE_OPTIONS },
  { key: 'headDiameter', label: 'Entry head Ø', kind: 'mm', min: 2, step: 0.5 },
  { key: 'neckWidth', label: 'Neck width', kind: 'mm', min: 1, step: 0.5 },
  { key: 'slotLength', label: 'Slot length', kind: 'mm', min: 2, step: 0.5 },
  { key: 'ledgeThickness', label: 'Locking ledge', kind: 'mm', min: 0.4, step: 0.5, when: v => v.style === 'stepped' },
  { key: 'depth', label: 'Depth (0 = through)', kind: 'mm', min: 0, step: 0.5 },
  { key: 'angle', label: 'Direction', kind: 'deg', min: -180, max: 180, step: 15 },
  { key: 'x', label: 'Entry U', kind: 'mm' },
  { key: 'y', label: 'Entry V', kind: 'mm' },
];

const CAPTIVE_NUT_NO_FACE = no('Select one planar face to cut the captive nut trap into.');

const CAPTIVE_NUT_ENTRY_OPTIONS = [
  { value: 'top', label: 'Drop-in hex pocket' },
  { value: 'side', label: 'Side-entry slide trap' },
] as const;

const CAPTIVE_NUT_FIELDS: readonly Field[] = [
  { key: 'entry', label: 'Entry', kind: 'choice', options: CAPTIVE_NUT_ENTRY_OPTIONS },
  { key: 'acrossFlats', label: 'Nut across flats', kind: 'mm', min: 4, step: 0.2 },
  { key: 'nutDepth', label: 'Nut depth', kind: 'mm', min: 1.5, step: 0.2 },
  { key: 'boltDiameter', label: 'Bolt bore Ø (0: none)', kind: 'mm', min: 0, step: 0.2 },
  { key: 'seatDepth', label: 'Retaining roof', kind: 'mm', min: 0.6, step: 0.2, when: v => v.entry === 'side' },
  { key: 'slotLength', label: 'Slide length', kind: 'mm', min: 4, step: 0.5, when: v => v.entry === 'side' },
  { key: 'depth', label: 'Bore depth (0 = through)', kind: 'mm', min: 0, step: 0.5 },
  { key: 'angle', label: 'Direction', kind: 'deg', min: -180, max: 180, step: 15 },
  { key: 'x', label: 'Centre U', kind: 'mm' },
  { key: 'y', label: 'Centre V', kind: 'mm' },
];

const PANEL_CUTOUT_NO_FACE = no('Select one planar face to cut the panel cutout into.');

const PANEL_CUTOUT_STYLE_OPTIONS = [
  { value: 'double-d', label: 'Double-D flats' },
  { value: 'd-flat', label: 'Single D-flat' },
  { value: 'keyed', label: 'Keyed notch' },
] as const;

const PANEL_CUTOUT_FIELDS: readonly Field[] = [
  { key: 'style', label: 'Style', kind: 'choice', options: PANEL_CUTOUT_STYLE_OPTIONS },
  { key: 'diameter', label: 'Bore Ø', kind: 'mm', min: 4, step: 0.5 },
  { key: 'flatSpan', label: 'Across flats / D-span', kind: 'mm', min: 2, step: 0.2, when: v => v.style !== 'keyed' },
  { key: 'keyWidth', label: 'Keyway width', kind: 'mm', min: 1.2, step: 0.2, when: v => v.style === 'keyed' },
  { key: 'keyDepth', label: 'Keyway depth', kind: 'mm', min: 0.8, step: 0.2, when: v => v.style === 'keyed' },
  { key: 'mountHoleDiameter', label: 'Mount holes Ø (0: none)', kind: 'mm', min: 0, step: 0.2 },
  { key: 'mountHoleSpacing', label: 'Mount hole spacing', kind: 'mm', min: 8, step: 0.5, when: v => Number(v.mountHoleDiameter ?? 0) > 0 },
  { key: 'depth', label: 'Cut depth (0 = through)', kind: 'mm', min: 0, step: 0.5 },
  { key: 'angle', label: 'Rotation', kind: 'deg', min: -180, max: 180, step: 15 },
  { key: 'x', label: 'Centre U', kind: 'mm' },
  { key: 'y', label: 'Centre V', kind: 'mm' },
];

const PANEL_CUTOUT_DEFAULTS_BASE: Readonly<Record<string, string | number>> = {
  style: 'double-d',
  diameter: 16,
  flatSpan: 13.5,
  keyWidth: 3.2,
  keyDepth: 1.8,
  mountHoleDiameter: 3.2,
  mountHoleSpacing: 26,
  depth: 0,
  angle: 0,
};

const CABLE_GROMMET_NO_FACE = no('Select one planar face to place the cable grommet on.');

const CABLE_GROMMET_STYLE_OPTIONS = [
  { value: 'round', label: 'Round cable bore' },
  { value: 'slot', label: 'Stadium cable slot' },
  { value: 'twin', label: 'Twin parallel bores' },
] as const;

const CABLE_GROMMET_FIELDS: readonly Field[] = [
  { key: 'style', label: 'Style', kind: 'choice', options: CABLE_GROMMET_STYLE_OPTIONS },
  { key: 'boreDiameter', label: 'Cable bore Ø', kind: 'mm', min: 2, step: 0.5 },
  { key: 'span', label: 'Slot length / twin pitch', kind: 'mm', min: 6, step: 1, when: v => v.style !== 'round' },
  { key: 'flangeDepth', label: 'Recess flange depth (0: none)', kind: 'mm', min: 0, step: 0.2 },
  { key: 'flangeDiameter', label: 'Recess flange Ø', kind: 'mm', min: 6, step: 0.5, when: v => Number(v.flangeDepth ?? 0) > 0 },
  { key: 'collarHeight', label: 'Anti-chafe collar height (0: none)', kind: 'mm', min: 0, step: 0.5 },
  { key: 'collarWall', label: 'Collar wall thickness', kind: 'mm', min: 0.8, step: 0.2, when: v => Number(v.collarHeight ?? 0) > 0 },
  { key: 'depth', label: 'Cut depth (0 = through)', kind: 'mm', min: 0, step: 0.5 },
  { key: 'angle', label: 'Rotation', kind: 'deg', min: -180, max: 180, step: 15 },
  { key: 'x', label: 'Centre U', kind: 'mm' },
  { key: 'y', label: 'Centre V', kind: 'mm' },
];

const CABLE_GROMMET_DEFAULTS_BASE: Readonly<Record<string, string | number>> = {
  style: 'round',
  boreDiameter: 10,
  span: 22,
  flangeDiameter: 20,
  flangeDepth: 1.5,
  collarHeight: 6,
  collarWall: 2.2,
  depth: 0,
  angle: 0,
};

export const plasticRestCommand: Command = {
  id: 'plastic-rest',
  label: 'Rest',
  icon: 'cad-plastic-rest',
  group: 'create',
  keywords: 'plastic rest mounting pad landing boss seat pocket label pcb enclosure recess draft',
  hint: 'Add a raised, recessed, or stepped flat mounting pad/rest on an enclosure wall with draft angle',
  available: ctx => selectedPlanarFace(ctx) ? ok : PLASTIC_REST_NO_FACE,
  defaults: (ctx): Values => {
    const picked = selectedPlanarFace(ctx);
    const bounds = picked ? faceUVBounds(picked) : null;
    const defW = bounds ? Math.min(24, Math.max(8, rHalf(bounds.spanU * 0.35))) : 24;
    const defL = bounds ? Math.min(16, Math.max(8, rHalf(bounds.spanV * 0.35))) : 16;
    return {
      mode: 'raised',
      shape: 'rectangle',
      width: defW,
      length: defL,
      height: 3.5,
      cornerRadius: 2,
      draft: 1.5,
      rimWidth: 2,
      recessDepth: 1.5,
      angle: 0,
      x: picked?.uv[0] ?? 0,
      y: picked?.uv[1] ?? 0,
    };
  },
  fields: () => PLASTIC_REST_FIELDS,
  steps: ctx => {
    const picked = selectedPlanarFace(ctx);
    return picked ? [{ label: 'Face', text: picked.faceName, done: true }] : [];
  },
  handles: (ctx, v) => {
    const picked = selectedPlanarFace(ctx);
    if (!picked) return [];
    const { uAxis, vAxis, nAxis } = faceUVBasis(picked.face.normal);
    const u = Number(v.x), w = Number(v.y), h = Number(v.height), bw = Number(v.width), bl = Number(v.length ?? bw);
    const ang = (Number(v.angle ?? 0) * Math.PI) / 180;
    if (![u, w, h, bw, bl, ang].every(Number.isFinite)) return [];
    const planeDist = dot(picked.face.centroid, nAxis);
    const base: Vec3 = [
      u * uAxis[0] + w * vAxis[0] + planeDist * nAxis[0],
      u * uAxis[1] + w * vAxis[1] + planeDist * nAxis[1],
      u * uAxis[2] + w * vAxis[2] + planeDist * nAxis[2],
    ];
    const cosA = Math.cos(ang), sinA = Math.sin(ang);
    const rotU: Vec3 = [
      uAxis[0] * cosA + vAxis[0] * sinA,
      uAxis[1] * cosA + vAxis[1] * sinA,
      uAxis[2] * cosA + vAxis[2] * sinA,
    ];
    const rotV: Vec3 = [
      -uAxis[0] * sinA + vAxis[0] * cosA,
      -uAxis[1] * sinA + vAxis[1] * cosA,
      -uAxis[2] * sinA + vAxis[2] * cosA,
    ];
    const sign = v.mode === 'recessed' ? -1 : 1;
    const hDir: Vec3 = [nAxis[0] * sign, nAxis[1] * sign, nAxis[2] * sign];
    const midZ = sign * h * 0.5;
    const out = [
      { key: 'x', at: base, dir: uAxis, pair: { key: 'y', dir: vAxis } },
      {
        key: 'height',
        at: [base[0] + hDir[0] * h, base[1] + hDir[1] * h, base[2] + hDir[2] * h] as Vec3,
        dir: hDir,
        min: 0.2,
      },
      {
        key: 'width',
        at: [
          base[0] + rotU[0] * (bw / 2) + nAxis[0] * midZ,
          base[1] + rotU[1] * (bw / 2) + nAxis[1] * midZ,
          base[2] + rotU[2] * (bw / 2) + nAxis[2] * midZ,
        ] as Vec3,
        dir: rotU,
        min: 1,
        scale: 2,
      },
    ];
    if (v.shape !== 'circle') {
      out.push({
        key: 'length',
        at: [
          base[0] + rotV[0] * (bl / 2) + nAxis[0] * midZ,
          base[1] + rotV[1] * (bl / 2) + nAxis[1] * midZ,
          base[2] + rotV[2] * (bl / 2) + nAxis[2] * midZ,
        ] as Vec3,
        dir: rotV,
        min: 1,
        scale: 2,
      });
    }
    return out;
  },
  build: (ctx, v) => {
    const picked = selectedPlanarFace(ctx);
    if (!picked) throw refusal('BAD_REFERENCE', 'Select one planar face to place the rest pad on.');
    const mode = v.mode === 'recessed' || v.mode === 'stepped' ? v.mode : 'raised';
    const shape = v.shape === 'stadium' || v.shape === 'circle' ? v.shape : 'rectangle';
    const width = Number(v.width);
    const length = shape === 'circle' ? width : Number(v.length ?? width);
    const height = Number(v.height);
    const cornerRadius = shape === 'rectangle' ? Number(v.cornerRadius ?? 0) : 0;
    const draft = Number(v.draft ?? 0);
    const angle = Number(v.angle ?? 0);
    const rimWidth = Number(v.rimWidth ?? 2);
    const recessDepth = Number(v.recessDepth ?? 1.5);
    const x = Number(v.x), y = Number(v.y);
    const node: PlasticRestNode = {
      kind: 'plastic-rest',
      parent: refOf(picked.body),
      face: picked.faceName,
      center: [x, y],
      shape,
      mode,
      width,
      ...(shape !== 'circle' ? { length } : {}),
      height,
      ...(shape === 'rectangle' && cornerRadius > 0 ? { cornerRadius } : {}),
      ...(angle !== 0 ? { angle } : {}),
      ...(draft > 0 ? { draft } : {}),
      ...(mode === 'stepped' ? { rimWidth, recessDepth } : {}),
    };
    return withNode(ctx.doc, node);
  },
};

export const livingHingeCommand: Command = {
  id: 'living-hinge',
  label: 'Living Hinge',
  icon: 'cad-living-hinge',
  group: 'create',
  keywords: 'plastic living hinge kerf bend flexure slit compliant laser fold staggered lattice enclosure',
  hint: 'Cut a compliant kerf-bend living hinge slit array through or into a planar wall',
  available: ctx => selectedPlanarFace(ctx) ? ok : LIVING_HINGE_NO_FACE,
  defaults: (ctx): Values => {
    const picked = selectedPlanarFace(ctx);
    const bounds = picked ? faceUVBounds(picked) : null;
    const defLen = bounds ? Math.min(48, Math.max(18, rHalf(bounds.spanV * 0.85))) : 36;
    const defWid = bounds ? Math.min(24, Math.max(10, rHalf(bounds.spanU * 0.25))) : 18;
    return {
      pattern: 'staggered',
      hingeLength: defLen,
      hingeWidth: defWid,
      slitWidth: 1.2,
      slitPitch: 3,
      bridgeWidth: 3,
      depth: 0,
      angle: 0,
      x: picked?.uv[0] ?? 0,
      y: picked?.uv[1] ?? 0,
    };
  },
  fields: () => LIVING_HINGE_FIELDS,
  steps: ctx => {
    const picked = selectedPlanarFace(ctx);
    return picked ? [{ label: 'Face', text: picked.faceName, done: true }] : [];
  },
  handles: (ctx, v) => {
    const picked = selectedPlanarFace(ctx);
    if (!picked) return [];
    const { uAxis, vAxis, nAxis } = faceUVBasis(picked.face.normal);
    const u = Number(v.x), w = Number(v.y), hw = Number(v.hingeWidth), hl = Number(v.hingeLength);
    const ang = (Number(v.angle ?? 0) * Math.PI) / 180;
    if (![u, w, hw, hl, ang].every(Number.isFinite)) return [];
    const planeDist = dot(picked.face.centroid, nAxis);
    const base: Vec3 = [
      u * uAxis[0] + w * vAxis[0] + planeDist * nAxis[0],
      u * uAxis[1] + w * vAxis[1] + planeDist * nAxis[1],
      u * uAxis[2] + w * vAxis[2] + planeDist * nAxis[2],
    ];
    const cosA = Math.cos(ang), sinA = Math.sin(ang);
    const rotU: Vec3 = [
      uAxis[0] * cosA + vAxis[0] * sinA,
      uAxis[1] * cosA + vAxis[1] * sinA,
      uAxis[2] * cosA + vAxis[2] * sinA,
    ];
    const rotV: Vec3 = [
      -uAxis[0] * sinA + vAxis[0] * cosA,
      -uAxis[1] * sinA + vAxis[1] * cosA,
      -uAxis[2] * sinA + vAxis[2] * cosA,
    ];
    return [
      { key: 'x', at: base, dir: uAxis, pair: { key: 'y', dir: vAxis } },
      {
        key: 'hingeWidth',
        at: [base[0] + rotU[0] * (hw / 2), base[1] + rotU[1] * (hw / 2), base[2] + rotU[2] * (hw / 2)] as Vec3,
        dir: rotU,
        min: 2,
        scale: 2,
      },
      {
        key: 'hingeLength',
        at: [base[0] + rotV[0] * (hl / 2), base[1] + rotV[1] * (hl / 2), base[2] + rotV[2] * (hl / 2)] as Vec3,
        dir: rotV,
        min: 4,
        scale: 2,
      },
    ];
  },
  build: (ctx, v) => {
    const picked = selectedPlanarFace(ctx);
    if (!picked) throw refusal('BAD_REFERENCE', 'Select one planar face to cut the living hinge on.');
    const pattern = v.pattern === 'straight' || v.pattern === 'lattice' ? v.pattern : 'staggered';
    const hingeLength = Number(v.hingeLength);
    const hingeWidth = Number(v.hingeWidth);
    const slitWidth = Number(v.slitWidth);
    const slitPitch = Number(v.slitPitch);
    const bridgeWidth = Number(v.bridgeWidth);
    const depth = Number(v.depth ?? 0);
    const angle = Number(v.angle ?? 0);
    const x = Number(v.x), y = Number(v.y);
    const node: LivingHingeNode = {
      kind: 'living-hinge',
      parent: refOf(picked.body),
      face: picked.faceName,
      center: [x, y],
      pattern,
      hingeLength,
      hingeWidth,
      slitWidth,
      slitPitch,
      bridgeWidth,
      ...(depth > 0 ? { depth } : {}),
      ...(angle !== 0 ? { angle } : {}),
    };
    return withNode(ctx.doc, node);
  },
};

export const snapGrooveCommand: Command = {
  id: 'snap-groove',
  label: 'Snap Groove',
  icon: 'cad-snap-groove',
  group: 'create',
  keywords: 'plastic snap groove catch pocket window loop latch receiver enclosure cantilever hook',
  hint: 'Cut a mating snap-fit catch pocket or through-window, or add a raised bridge catch loop on a planar wall',
  available: ctx => selectedPlanarFace(ctx) ? ok : SNAP_GROOVE_NO_FACE,
  defaults: (ctx): Values => {
    const picked = selectedPlanarFace(ctx);
    return {
      style: 'pocket',
      width: 10,
      height: 6,
      depth: 2.5,
      wallThickness: 2,
      leadIn: 1.5,
      angle: 0,
      x: picked?.uv[0] ?? 0,
      y: picked?.uv[1] ?? 0,
    };
  },
  fields: () => SNAP_GROOVE_FIELDS,
  steps: ctx => {
    const picked = selectedPlanarFace(ctx);
    return picked ? [{ label: 'Face', text: picked.faceName, done: true }] : [];
  },
  handles: (ctx, v) => {
    const picked = selectedPlanarFace(ctx);
    if (!picked) return [];
    const { uAxis, vAxis, nAxis } = faceUVBasis(picked.face.normal);
    const u = Number(v.x), w = Number(v.y), wid = Number(v.width), hgt = Number(v.height), d = Number(v.depth ?? 2.5);
    const ang = (Number(v.angle ?? 0) * Math.PI) / 180;
    if (![u, w, wid, hgt, d, ang].every(Number.isFinite)) return [];
    const planeDist = dot(picked.face.centroid, nAxis);
    const base: Vec3 = [
      u * uAxis[0] + w * vAxis[0] + planeDist * nAxis[0],
      u * uAxis[1] + w * vAxis[1] + planeDist * nAxis[1],
      u * uAxis[2] + w * vAxis[2] + planeDist * nAxis[2],
    ];
    const cosA = Math.cos(ang), sinA = Math.sin(ang);
    const rotU: Vec3 = [
      uAxis[0] * cosA + vAxis[0] * sinA,
      uAxis[1] * cosA + vAxis[1] * sinA,
      uAxis[2] * cosA + vAxis[2] * sinA,
    ];
    const rotV: Vec3 = [
      -uAxis[0] * sinA + vAxis[0] * cosA,
      -uAxis[1] * sinA + vAxis[1] * cosA,
      -uAxis[2] * sinA + vAxis[2] * cosA,
    ];
    const handles: ReturnType<NonNullable<Command['handles']>> = [
      { key: 'x', at: base, dir: uAxis, pair: { key: 'y', dir: vAxis } },
      {
        key: 'width',
        at: [base[0] + rotU[0] * (wid / 2), base[1] + rotU[1] * (wid / 2), base[2] + rotU[2] * (wid / 2)] as Vec3,
        dir: rotU,
        min: 0.8,
        scale: 2,
      },
      {
        key: 'height',
        at: [base[0] + rotV[0] * (hgt / 2), base[1] + rotV[1] * (hgt / 2), base[2] + rotV[2] * (hgt / 2)] as Vec3,
        dir: rotV,
        min: 0.8,
        scale: 2,
      },
    ];
    if (v.style !== 'window') {
      const sign = v.style === 'loop' ? 1 : -1;
      const depthDir: Vec3 = [nAxis[0] * sign, nAxis[1] * sign, nAxis[2] * sign];
      handles.push({
        key: 'depth',
        at: [base[0] + depthDir[0] * d, base[1] + depthDir[1] * d, base[2] + depthDir[2] * d] as Vec3,
        dir: depthDir,
        min: 0.2,
      });
    }
    return handles;
  },
  build: (ctx, v) => {
    const picked = selectedPlanarFace(ctx);
    if (!picked) throw refusal('BAD_REFERENCE', 'Select one planar face to place the snap groove on.');
    const style = v.style === 'window' || v.style === 'loop' ? v.style : 'pocket';
    const width = Number(v.width);
    const height = Number(v.height);
    const depth = Number(v.depth ?? 2.5);
    const wallThickness = Number(v.wallThickness ?? 2);
    const leadIn = Number(v.leadIn ?? 1.5);
    const angle = Number(v.angle ?? 0);
    const x = Number(v.x), y = Number(v.y);
    const node: SnapGrooveNode = {
      kind: 'snap-groove',
      parent: refOf(picked.body),
      face: picked.faceName,
      center: [x, y],
      style,
      width,
      height,
      ...(style !== 'window' ? { depth } : {}),
      ...(style === 'loop' ? { wallThickness } : { leadIn }),
      ...(angle !== 0 ? { angle } : {}),
    };
    return withNode(ctx.doc, node);
  },
};

export const keyholeSlotCommand: Command = {
  id: 'keyhole-slot',
  label: 'Keyhole Slot',
  icon: 'cad-keyhole-slot',
  group: 'create',
  keywords: 'keyhole slot wall mount hang screw pan head enclosure bracket undercut t-slot pear',
  hint: 'Cut a wall-mount screw-head keyhole slot (entry bore + narrow locking slot + optional stepped head clearance undercut) on a planar face',
  available: ctx => selectedPlanarFace(ctx) ? ok : KEYHOLE_SLOT_NO_FACE,
  defaults: (ctx): Values => {
    const picked = selectedPlanarFace(ctx);
    return {
      style: 'through',
      headDiameter: 10,
      neckWidth: 5,
      slotLength: 14,
      ledgeThickness: 2,
      depth: 0,
      angle: 0,
      x: picked ? rHalf(picked.uv[0] - 5) : 0,
      y: picked?.uv[1] ?? 0,
    };
  },
  fields: () => KEYHOLE_SLOT_FIELDS,
  steps: ctx => {
    const picked = selectedPlanarFace(ctx);
    return picked ? [{ label: 'Face', text: picked.faceName, done: true }] : [];
  },
  handles: (ctx, v) => {
    const picked = selectedPlanarFace(ctx);
    if (!picked) return [];
    const { uAxis, vAxis, nAxis } = faceUVBasis(picked.face.normal);
    const u = Number(v.x), w = Number(v.y);
    const headD = Number(v.headDiameter), neckW = Number(v.neckWidth), slotL = Number(v.slotLength);
    const ang = (Number(v.angle ?? 0) * Math.PI) / 180;
    if (![u, w, headD, neckW, slotL, ang].every(Number.isFinite)) return [];
    const planeDist = dot(picked.face.centroid, nAxis);
    const base: Vec3 = [
      u * uAxis[0] + w * vAxis[0] + planeDist * nAxis[0],
      u * uAxis[1] + w * vAxis[1] + planeDist * nAxis[1],
      u * uAxis[2] + w * vAxis[2] + planeDist * nAxis[2],
    ];
    const cosA = Math.cos(ang), sinA = Math.sin(ang);
    const rotU: Vec3 = [
      uAxis[0] * cosA + vAxis[0] * sinA,
      uAxis[1] * cosA + vAxis[1] * sinA,
      uAxis[2] * cosA + vAxis[2] * sinA,
    ];
    const rotV: Vec3 = [
      -uAxis[0] * sinA + vAxis[0] * cosA,
      -uAxis[1] * sinA + vAxis[1] * cosA,
      -uAxis[2] * sinA + vAxis[2] * cosA,
    ];
    const negRotU: Vec3 = [-rotU[0], -rotU[1], -rotU[2]];
    const neckAnchor = Math.max(headD * 0.55, slotL * 0.7);
    return [
      { key: 'x', at: base, dir: uAxis, pair: { key: 'y', dir: vAxis } },
      {
        key: 'slotLength',
        at: [base[0] + rotU[0] * slotL, base[1] + rotU[1] * slotL, base[2] + rotU[2] * slotL] as Vec3,
        dir: rotU,
        min: 2,
      },
      {
        key: 'headDiameter',
        at: [base[0] + negRotU[0] * (headD / 2), base[1] + negRotU[1] * (headD / 2), base[2] + negRotU[2] * (headD / 2)] as Vec3,
        dir: negRotU,
        min: 2,
        scale: 2,
      },
      {
        key: 'neckWidth',
        at: [
          base[0] + rotU[0] * neckAnchor + rotV[0] * (neckW / 2),
          base[1] + rotU[1] * neckAnchor + rotV[1] * (neckW / 2),
          base[2] + rotU[2] * neckAnchor + rotV[2] * (neckW / 2),
        ] as Vec3,
        dir: rotV,
        min: 1,
        scale: 2,
      },
    ];
  },
  build: (ctx, v) => {
    const picked = selectedPlanarFace(ctx);
    if (!picked) throw refusal('BAD_REFERENCE', 'Select one planar face to cut the keyhole slot into.');
    const style = v.style === 'stepped' ? 'stepped' : 'through';
    const headDiameter = Number(v.headDiameter);
    const neckWidth = Number(v.neckWidth);
    const slotLength = Number(v.slotLength);
    const ledgeThickness = Number(v.ledgeThickness ?? 2);
    const depth = Number(v.depth ?? 0);
    const angle = Number(v.angle ?? 0);
    const x = Number(v.x), y = Number(v.y);
    const node: KeyholeSlotNode = {
      kind: 'keyhole-slot',
      parent: refOf(picked.body),
      face: picked.faceName,
      center: [x, y],
      style,
      headDiameter,
      neckWidth,
      slotLength,
      ...(depth > 0 ? { depth } : {}),
      ...(style === 'stepped' ? { ledgeThickness } : {}),
      ...(angle !== 0 ? { angle } : {}),
    };
    return withNode(ctx.doc, node);
  },
};

export const captiveNutSlotCommand: Command = {
  id: 'captive-nut-slot',
  label: 'Captive Nut Trap',
  icon: 'cad-captive-nut-slot',
  group: 'create',
  keywords: 'captive nut trap hex pocket slot m3 m4 m5 m6 t-nut 3d print enclosure fastener insert',
  hint: 'Cut a drop-in hexagonal nut counterbore or side-entry captive nut slide trap with coaxial bolt clearance bore on a planar face',
  available: ctx => selectedPlanarFace(ctx) ? ok : CAPTIVE_NUT_NO_FACE,
  defaults: (ctx): Values => {
    const picked = selectedPlanarFace(ctx);
    return {
      entry: 'top',
      acrossFlats: 8.2,
      nutDepth: 4.2,
      boltDiameter: 5.4,
      seatDepth: 2.0,
      slotLength: 18,
      depth: 0,
      angle: 0,
      x: picked?.uv[0] ?? 0,
      y: picked?.uv[1] ?? 0,
    };
  },
  fields: () => CAPTIVE_NUT_FIELDS,
  steps: ctx => {
    const picked = selectedPlanarFace(ctx);
    return picked ? [{ label: 'Face', text: picked.faceName, done: true }] : [];
  },
  handles: (ctx, v) => {
    const picked = selectedPlanarFace(ctx);
    if (!picked) return [];
    const { uAxis, vAxis, nAxis } = faceUVBasis(picked.face.normal);
    const u = Number(v.x), w = Number(v.y);
    const af = Number(v.acrossFlats), nutD = Number(v.nutDepth), boltD = Number(v.boltDiameter ?? 0);
    const slotL = Number(v.slotLength ?? 18), seatD = Number(v.seatDepth ?? 2.0);
    const ang = (Number(v.angle ?? 0) * Math.PI) / 180;
    if (![u, w, af, nutD, boltD, slotL, seatD, ang].every(Number.isFinite)) return [];
    const planeDist = dot(picked.face.centroid, nAxis);
    const base: Vec3 = [
      u * uAxis[0] + w * vAxis[0] + planeDist * nAxis[0],
      u * uAxis[1] + w * vAxis[1] + planeDist * nAxis[1],
      u * uAxis[2] + w * vAxis[2] + planeDist * nAxis[2],
    ];
    const cosA = Math.cos(ang), sinA = Math.sin(ang);
    const rotU: Vec3 = [
      uAxis[0] * cosA + vAxis[0] * sinA,
      uAxis[1] * cosA + vAxis[1] * sinA,
      uAxis[2] * cosA + vAxis[2] * sinA,
    ];
    const rotV: Vec3 = [
      -uAxis[0] * sinA + vAxis[0] * cosA,
      -uAxis[1] * sinA + vAxis[1] * cosA,
      -uAxis[2] * sinA + vAxis[2] * cosA,
    ];
    const negN: Vec3 = [-nAxis[0], -nAxis[1], -nAxis[2]];
    const sideMode = v.entry === 'side';
    const fourthHandle = sideMode
      ? {
          key: 'slotLength',
          at: [
            base[0] + rotU[0] * slotL + negN[0] * (seatD + nutD / 2),
            base[1] + rotU[1] * slotL + negN[1] * (seatD + nutD / 2),
            base[2] + rotU[2] * slotL + negN[2] * (seatD + nutD / 2),
          ] as Vec3,
          dir: rotU,
          min: 4,
        }
      : {
          key: 'nutDepth',
          at: [
            base[0] + rotU[0] * (af / Math.sqrt(3)) + negN[0] * nutD,
            base[1] + rotU[1] * (af / Math.sqrt(3)) + negN[1] * nutD,
            base[2] + rotU[2] * (af / Math.sqrt(3)) + negN[2] * nutD,
          ] as Vec3,
          dir: negN,
          min: 1.5,
        };
    const rBolt = Math.max(1.5, boltD / 2);
    return [
      { key: 'x', at: base, dir: uAxis, pair: { key: 'y', dir: vAxis } },
      {
        key: 'acrossFlats',
        at: [base[0] + rotV[0] * (af / 2), base[1] + rotV[1] * (af / 2), base[2] + rotV[2] * (af / 2)] as Vec3,
        dir: rotV,
        min: 4,
        scale: 2,
      },
      {
        key: 'boltDiameter',
        at: [base[0] - rotU[0] * rBolt, base[1] - rotU[1] * rBolt, base[2] - rotU[2] * rBolt] as Vec3,
        dir: [-rotU[0], -rotU[1], -rotU[2]] as Vec3,
        min: 0,
        scale: 2,
      },
      fourthHandle,
    ];
  },
  build: (ctx, v) => {
    const picked = selectedPlanarFace(ctx);
    if (!picked) throw refusal('BAD_REFERENCE', 'Select one planar face to cut the captive nut trap into.');
    const entry = v.entry === 'side' ? 'side' : 'top';
    const acrossFlats = Number(v.acrossFlats);
    const nutDepth = Number(v.nutDepth);
    const boltDiameter = Number(v.boltDiameter ?? 0);
    const seatDepth = Number(v.seatDepth ?? 2.0);
    const slotLength = Number(v.slotLength ?? 18);
    const depth = Number(v.depth ?? 0);
    const angle = Number(v.angle ?? 0);
    const x = Number(v.x), y = Number(v.y);
    const node: CaptiveNutSlotNode = {
      kind: 'captive-nut-slot',
      parent: refOf(picked.body),
      face: picked.faceName,
      center: [x, y],
      entry,
      acrossFlats,
      nutDepth,
      ...(boltDiameter > 0 ? { boltDiameter } : { boltDiameter: 0 }),
      ...(entry === 'side' ? { seatDepth, slotLength } : {}),
      ...(depth > 0 ? { depth } : {}),
      ...(angle !== 0 ? { angle } : {}),
    };
    return withNode(ctx.doc, node);
  },
};

export const panelCutoutCommand: Command = {
  id: 'panel-cutout',
  label: 'Panel Cutout',
  icon: 'cad-panel-cutout',
  group: 'create',
  keywords: 'panel cutout double-d d-flat keyed bulkhead switch potentiometer connector bnc gland mounting ears enclosure',
  hint: 'Cut an anti-rotation Double-D, D-flat, or keyed bulkhead panel cutout with optional twin flange mounting holes on a planar face',
  available: ctx => selectedPlanarFace(ctx) ? ok : PANEL_CUTOUT_NO_FACE,
  defaults: (ctx): Values => {
    const picked = selectedPlanarFace(ctx);
    return {
      ...PANEL_CUTOUT_DEFAULTS_BASE,
      x: picked?.uv[0] ?? 0,
      y: picked?.uv[1] ?? 0,
    };
  },
  fields: () => PANEL_CUTOUT_FIELDS,
  steps: ctx => {
    const picked = selectedPlanarFace(ctx);
    return picked ? [{ label: 'Face', text: picked.faceName, done: true }] : [];
  },
  handles: (ctx, v) => {
    const picked = selectedPlanarFace(ctx);
    if (!picked) return [];
    const { uAxis, vAxis, nAxis } = faceUVBasis(picked.face.normal);
    const u = Number(v.x), w = Number(v.y);
    const dia = Number(v.diameter), flat = Number(v.flatSpan ?? dia * 0.85);
    const keyD = Number(v.keyDepth ?? 1.8);
    const earDia = Number(v.mountHoleDiameter ?? 0), earSpan = Number(v.mountHoleSpacing ?? dia + 10);
    const ang = (Number(v.angle ?? 0) * Math.PI) / 180;
    if (![u, w, dia, flat, keyD, earDia, earSpan, ang].every(Number.isFinite)) return [];
    const planeDist = dot(picked.face.centroid, nAxis);
    const base: Vec3 = [
      u * uAxis[0] + w * vAxis[0] + planeDist * nAxis[0],
      u * uAxis[1] + w * vAxis[1] + planeDist * nAxis[1],
      u * uAxis[2] + w * vAxis[2] + planeDist * nAxis[2],
    ];
    const cosA = Math.cos(ang), sinA = Math.sin(ang);
    const rotU: Vec3 = [
      uAxis[0] * cosA + vAxis[0] * sinA,
      uAxis[1] * cosA + vAxis[1] * sinA,
      uAxis[2] * cosA + vAxis[2] * sinA,
    ];
    const rotV: Vec3 = [
      -uAxis[0] * sinA + vAxis[0] * cosA,
      -uAxis[1] * sinA + vAxis[1] * cosA,
      -uAxis[2] * sinA + vAxis[2] * cosA,
    ];
    const r = dia / 2;
    const out = [
      { key: 'x', at: base, dir: uAxis, pair: { key: 'y', dir: vAxis } },
      {
        key: 'diameter',
        at: [base[0] + rotU[0] * r, base[1] + rotU[1] * r, base[2] + rotU[2] * r] as Vec3,
        dir: rotU,
        min: 4,
        scale: 2,
      },
    ];
    if (v.style === 'keyed') {
      out.push({
        key: 'keyDepth',
        at: [base[0] + rotV[0] * (r + keyD), base[1] + rotV[1] * (r + keyD), base[2] + rotV[2] * (r + keyD)] as Vec3,
        dir: rotV,
        min: 0.8,
        scale: 1,
      });
    } else {
      const yFlat = v.style === 'd-flat' ? flat - r : flat / 2;
      out.push({
        key: 'flatSpan',
        at: [base[0] + rotV[0] * yFlat, base[1] + rotV[1] * yFlat, base[2] + rotV[2] * yFlat] as Vec3,
        dir: rotV,
        min: 2,
        scale: v.style === 'd-flat' ? 1 : 2,
      });
    }
    if (earDia > 0) {
      out.push({
        key: 'mountHoleSpacing',
        at: [base[0] - rotU[0] * (earSpan / 2), base[1] - rotU[1] * (earSpan / 2), base[2] - rotU[2] * (earSpan / 2)] as Vec3,
        dir: [-rotU[0], -rotU[1], -rotU[2]] as Vec3,
        min: 8,
        scale: 2,
      });
    }
    return out;
  },
  build: (ctx, v) => {
    const picked = selectedPlanarFace(ctx);
    if (!picked) throw refusal('BAD_REFERENCE', 'Select one planar face to cut the panel cutout into.');
    const style = v.style === 'd-flat' ? 'd-flat' : v.style === 'keyed' ? 'keyed' : 'double-d';
    const diameter = Number(v.diameter);
    const flatSpan = Number(v.flatSpan ?? diameter * 0.85);
    const keyWidth = Number(v.keyWidth ?? 3.2);
    const keyDepth = Number(v.keyDepth ?? 1.8);
    const mountHoleDiameter = Number(v.mountHoleDiameter ?? 0);
    const mountHoleSpacing = Number(v.mountHoleSpacing ?? diameter + 10);
    const depth = Number(v.depth ?? 0);
    const angle = Number(v.angle ?? 0);
    const x = Number(v.x), y = Number(v.y);
    const node: PanelCutoutNode = {
      kind: 'panel-cutout',
      parent: refOf(picked.body),
      face: picked.faceName,
      center: [x, y],
      style,
      diameter,
      ...(style !== 'keyed' ? { flatSpan } : { keyWidth, keyDepth }),
      ...(mountHoleDiameter > 0 ? { mountHoleDiameter, mountHoleSpacing } : { mountHoleDiameter: 0 }),
      ...(depth > 0 ? { depth } : {}),
      ...(angle !== 0 ? { angle } : {}),
    };
    return withNode(ctx.doc, node);
  },
};

export const cableGrommetCommand: Command = {
  id: 'cable-grommet',
  label: 'Cable Grommet',
  icon: 'cad-cable-grommet',
  group: 'create',
  keywords: 'cable grommet strain relief bushing bulkhead cord pass through anti chafe collar sleeve enclosure wire exit',
  hint: 'Add a stepped bulkhead cable grommet pass-through (round, stadium slot, or twin bore) with optional recessed flange seat & raised anti-chafe collar',
  available: ctx => selectedPlanarFace(ctx) ? ok : CABLE_GROMMET_NO_FACE,
  defaults: (ctx): Values => {
    const picked = selectedPlanarFace(ctx);
    return {
      ...CABLE_GROMMET_DEFAULTS_BASE,
      x: picked?.uv[0] ?? 0,
      y: picked?.uv[1] ?? 0,
    };
  },
  fields: () => CABLE_GROMMET_FIELDS,
  steps: ctx => {
    const picked = selectedPlanarFace(ctx);
    return picked ? [{ label: 'Face', text: picked.faceName, done: true }] : [];
  },
  handles: (ctx, v) => {
    const picked = selectedPlanarFace(ctx);
    if (!picked) return [];
    const { uAxis, vAxis, nAxis } = faceUVBasis(picked.face.normal);
    const u = Number(v.x), w = Number(v.y);
    const bore = Number(v.boreDiameter);
    const span = Number(v.span ?? bore * 2.2);
    const flD = Number(v.flangeDiameter ?? bore + 10);
    const flDepth = Number(v.flangeDepth ?? 0);
    const colH = Number(v.collarHeight ?? 0);
    const colW = Number(v.collarWall ?? 2.2);
    const ang = (Number(v.angle ?? 0) * Math.PI) / 180;
    if (![u, w, bore, span, flD, flDepth, colH, colW, ang].every(Number.isFinite)) return [];
    const planeDist = dot(picked.face.centroid, nAxis);
    const base: Vec3 = [
      u * uAxis[0] + w * vAxis[0] + planeDist * nAxis[0],
      u * uAxis[1] + w * vAxis[1] + planeDist * nAxis[1],
      u * uAxis[2] + w * vAxis[2] + planeDist * nAxis[2],
    ];
    const cosA = Math.cos(ang), sinA = Math.sin(ang);
    const rotU: Vec3 = [
      uAxis[0] * cosA + vAxis[0] * sinA,
      uAxis[1] * cosA + vAxis[1] * sinA,
      uAxis[2] * cosA + vAxis[2] * sinA,
    ];
    const rotV: Vec3 = [
      -uAxis[0] * sinA + vAxis[0] * cosA,
      -uAxis[1] * sinA + vAxis[1] * cosA,
      -uAxis[2] * sinA + vAxis[2] * cosA,
    ];
    const r = bore / 2;
    const out = [
      { key: 'x', at: base, dir: uAxis, pair: { key: 'y', dir: vAxis } },
      {
        key: 'boreDiameter',
        at: [base[0] + rotV[0] * r, base[1] + rotV[1] * r, base[2] + rotV[2] * r] as Vec3,
        dir: rotV,
        min: 2,
        scale: 2,
      },
    ];
    if (colH > 0) {
      const colR = r + colW;
      out.push({
        key: 'collarHeight',
        at: [
          base[0] + rotU[0] * colR + nAxis[0] * colH,
          base[1] + rotU[1] * colR + nAxis[1] * colH,
          base[2] + rotU[2] * colR + nAxis[2] * colH,
        ] as Vec3,
        dir: nAxis,
        min: 0,
        scale: 1,
      });
    }
    if (v.style !== 'round') {
      const reach = v.style === 'slot' ? span / 2 : span / 2 + r;
      out.push({
        key: 'span',
        at: [base[0] + rotU[0] * reach, base[1] + rotU[1] * reach, base[2] + rotU[2] * reach] as Vec3,
        dir: rotU,
        min: bore + 2,
        scale: 2,
      });
    } else if (flDepth > 0 && flD > 0) {
      out.push({
        key: 'flangeDiameter',
        at: [base[0] - rotU[0] * (flD / 2), base[1] - rotU[1] * (flD / 2), base[2] - rotU[2] * (flD / 2)] as Vec3,
        dir: [-rotU[0], -rotU[1], -rotU[2]] as Vec3,
        min: bore + 2,
        scale: 2,
      });
    }
    return out;
  },
  build: (ctx, v) => {
    const picked = selectedPlanarFace(ctx);
    if (!picked) throw refusal('BAD_REFERENCE', 'Select one planar face to place the cable grommet on.');
    const style = v.style === 'slot' ? 'slot' : v.style === 'twin' ? 'twin' : 'round';
    const boreDiameter = Number(v.boreDiameter);
    const span = Number(v.span ?? (style === 'slot' ? boreDiameter * 2.2 : boreDiameter + 6));
    const flangeDepth = Number(v.flangeDepth ?? 0);
    const flangeDiameter = Number(v.flangeDiameter ?? boreDiameter + 10);
    const collarHeight = Number(v.collarHeight ?? 0);
    const collarWall = Number(v.collarWall ?? 2.2);
    const depth = Number(v.depth ?? 0);
    const angle = Number(v.angle ?? 0);
    const x = Number(v.x), y = Number(v.y);
    const node: CableGrommetNode = {
      kind: 'cable-grommet',
      parent: refOf(picked.body),
      face: picked.faceName,
      center: [x, y],
      style,
      boreDiameter,
      ...(style !== 'round' ? { span } : {}),
      ...(flangeDepth > 0 ? { flangeDiameter, flangeDepth } : { flangeDepth: 0 }),
      collarHeight,
      ...(collarHeight > 0 ? { collarWall } : {}),
      ...(depth > 0 ? { depth } : {}),
      ...(angle !== 0 ? { angle } : {}),
    };
    return withNode(ctx.doc, node);
  },
};

export const enclosureCommands: Command[] = [
  mountingBossCommand,
  lipGrooveCommand,
  snapFitCommand,
  snapGrooveCommand,
  keyholeSlotCommand,
  captiveNutSlotCommand,
  panelCutoutCommand,
  cableGrommetCommand,
  ventCommand,
  webCommand,
  plasticRestCommand,
  livingHingeCommand,
];
