import { withNode } from '../doc/graph';
import type { ModelNode } from '../doc/types';
import { refOf } from './bodyRef';
import { faceUVBasis, projectWorldToFaceUV } from './enclosureCommands';
import type { Command, Field, HandleSpec } from './commands';
import type { BodyResult } from '../engine/evaluate';
import { add, cross, dot, len, scale, sub, type Vec3 } from '../engine/vec3';
import { refusal } from '../engine/refusal';
import { ok, no } from './sheetCommandsBaseAndFlange';
import { sheetBeadPick, unitVec, SHEET_KNOCKOUT_NO_FACE, SHEET_CARD_GUIDE_FIELDS, SHEET_HALF_SHEAR_FIELDS, SHEET_LANCE_TAB_FIELDS, SHEET_FLAT_CUT_SHAPE_OPTIONS } from './sheetCommandsFormAndPunch';
export const SHEET_FLAT_CUT_FIELDS: readonly Field[] = [
  { key: 'shape', label: 'Cut shape', kind: 'choice', options: SHEET_FLAT_CUT_SHAPE_OPTIONS },
  { key: 'diameter', label: 'Diameter', kind: 'mm', min: 2, max: 200, step: 1, when: v => v.shape === 'circle' || !v.shape },
  { key: 'length', label: 'Slot length', kind: 'mm', min: 4, max: 240, step: 1, when: v => v.shape === 'slot' },
  { key: 'width', label: 'Width', kind: 'mm', min: 2, max: 200, step: 1, when: v => v.shape === 'rectangle' || v.shape === 'slot' },
  { key: 'height', label: 'Height', kind: 'mm', min: 2, max: 200, step: 1, when: v => v.shape === 'rectangle' },
  { key: 'angleDeg', label: 'Rotation', kind: 'deg', min: -180, max: 180, step: 15, when: v => v.shape === 'rectangle' || v.shape === 'slot' },
  { key: 'u', label: 'Flat X', kind: 'mm', step: 0.5 },
  { key: 'v', label: 'Flat Y', kind: 'mm', step: 0.5 },
];
export const SHEET_FLAT_CUT_NO_SHEET = no('Select a sheet-metal body or face to cut across its flat pattern and refold.');

const SHEET_KNOCKOUT_FIELDS: readonly Field[] = [
  { key: 'diameter', label: 'Diameter', kind: 'mm', min: 6, step: 1 },
  { key: 'outerDiameter', label: 'Outer Ø (0: single)', kind: 'mm', min: 0, step: 1 },
  { key: 'kerfWidth', label: 'Kerf width', kind: 'mm', min: 0.3, step: 0.1 },
  { key: 'tabCount', label: 'Micro-tabs', kind: 'count', min: 2, max: 4 },
  { key: 'tabWidth', label: 'Tab width', kind: 'mm', min: 0.6, step: 0.2 },
  { key: 'angle', label: 'Tab angle', kind: 'deg', min: -180, max: 180, step: 15 },
  { key: 'depth', label: 'Depth (0: through)', kind: 'mm', min: 0, step: 0.2 },
  { key: 'u', label: 'Centre U', kind: 'mm' },
  { key: 'v', label: 'Centre V', kind: 'mm' },
];

/**
 * Sheet-Metal Conduit Knock-out (#2790): cuts circular arc kerf slots leaving 2–4 retaining micro-tabs
 * and optional staggered dual-size concentric outer knockout ring.
 */
export const sheetKnockoutCommand: Command = {
  id: 'sheet-knockout', label: 'Knock-out', icon: 'cad-sheet-knockout', group: 'modify',
  keywords: 'sheet metal knockout conduit electrical enclosure punch micro tab concentric pg metric disc',
  hint: 'Cut a circular conduit knock-out with retaining micro-tabs (and optional dual concentric outer ring) on a sheet-metal face',
  available: ctx => sheetBeadPick(ctx) ? ok : SHEET_KNOCKOUT_NO_FACE,
  fields: () => SHEET_KNOCKOUT_FIELDS,
  defaults: ctx => {
    const p = sheetBeadPick(ctx);
    const uv = p ? projectWorldToFaceUV(ctx.pick ?? p.face.centroid, p.face.normal).map(v => Math.round(v * 2) / 2) : [0, 0];
    return {
      diameter: 20,
      outerDiameter: 0,
      kerfWidth: 0.8,
      tabCount: 2,
      tabWidth: 2.5,
      angle: 0,
      depth: 0,
      u: uv[0],
      v: uv[1],
    };
  },
  handles: (ctx, v): HandleSpec[] => {
    const p = sheetBeadPick(ctx);
    if (!p) return [];
    const diameter = Number(v.diameter), outerDiameter = Number(v.outerDiameter ?? 0);
    const u = Number(v.u), vv = Number(v.v);
    if (![diameter, outerDiameter, u, vv].every(Number.isFinite)) return [];
    const { uAxis, vAxis, nAxis } = faceUVBasis(p.face.normal);
    const planeDist = dot(p.face.centroid, nAxis);
    const c: Vec3 = [
      u * uAxis[0] + vv * vAxis[0] + planeDist * nAxis[0],
      u * uAxis[1] + vv * vAxis[1] + planeDist * nAxis[1],
      u * uAxis[2] + vv * vAxis[2] + planeDist * nAxis[2],
    ];
    const out: HandleSpec[] = [
      { key: 'u', at: c, dir: uAxis, pair: { key: 'v', dir: vAxis } },
      { key: 'diameter', at: add(c, scale(uAxis, diameter / 2)), dir: uAxis, scale: 2, min: 6, step: 1 },
    ];
    if (outerDiameter > 0) {
      out.push({ key: 'outerDiameter', at: add(c, scale(vAxis, outerDiameter / 2)), dir: vAxis, scale: 2, min: 10, step: 1 });
    }
    return out;
  },
  steps: ctx => {
    const p = sheetBeadPick(ctx);
    return [{ label: 'Face', text: p ? p.faceName : 'pick a planar face of a sheet body', done: !!p }];
  },
  build: (ctx, v) => {
    const p = sheetBeadPick(ctx);
    if (!p) throw refusal('SHEET_PICK', 'Pick a planar skin face of a sheet-metal body.');
    const diameter = Number(v.diameter);
    const outerDiameter = Number(v.outerDiameter ?? 0);
    const kerfWidth = Number(v.kerfWidth ?? 0.8);
    const tabCount = Math.round(Number(v.tabCount ?? 2));
    const tabWidth = Number(v.tabWidth ?? 2.5);
    const angle = Number(v.angle ?? 0);
    const depth = Number(v.depth ?? 0);
    const u = Number(v.u), vv = Number(v.v);
    if (!(diameter > 0 && kerfWidth > 0 && tabWidth > 0)) {
      throw refusal('SHEET_VALUE', 'Give positive knock-out diameter, kerf width, and tab width.');
    }
    const node: ModelNode = {
      kind: 'sheet-knockout',
      parent: refOf(p.body),
      face: p.faceName,
      center: [u, vv],
      diameter,
      ...(outerDiameter > 0 ? { outerDiameter } : {}),
      kerfWidth,
      tabCount,
      tabWidth,
      ...(angle !== 0 ? { angle } : {}),
      ...(depth > 0 ? { depth } : {}),
    };
    return withNode(ctx.doc, node);
  },
};

/**
 * Sheet-Metal Card Guide (#2824): twin parallel raised PCB / slide-panel guide rails (lanced or embossed).
 */
export const sheetCardGuideCommand: Command = {
  id: 'sheet-card-guide', label: 'Card Guide', icon: 'cad-sheet-card-guide', group: 'modify',
  keywords: 'sheet metal card guide pcb rail slide channel lanced embossed chassis forming tool',
  hint: 'Form twin parallel raised PCB / slide-panel card guide rails (lanced bridge or sealed embossed) on a sheet-metal face',
  available: ctx => sheetBeadPick(ctx) ? ok : SHEET_KNOCKOUT_NO_FACE,
  fields: () => SHEET_CARD_GUIDE_FIELDS,
  defaults: ctx => {
    const p = sheetBeadPick(ctx);
    const uv = p ? projectWorldToFaceUV(ctx.pick ?? p.face.centroid, p.face.normal).map(v => Math.round(v * 2) / 2) : [0, 0];
    return {
      style: 'lanced',
      length: 36,
      slotWidth: 2.2,
      railHeight: 5,
      railWidth: 3.5,
      leadIn: 4,
      angle: 0,
      u: uv[0],
      v: uv[1],
    };
  },
  handles: (ctx, v): HandleSpec[] => {
    const p = sheetBeadPick(ctx);
    if (!p) return [];
    const length = Number(v.length), slotWidth = Number(v.slotWidth), railHeight = Number(v.railHeight);
    const u = Number(v.u), vv = Number(v.v), ang = (Number(v.angle ?? 0) * Math.PI) / 180;
    if (![length, slotWidth, railHeight, u, vv, ang].every(Number.isFinite)) return [];
    const { uAxis, vAxis, nAxis } = faceUVBasis(p.face.normal);
    const planeDist = dot(p.face.centroid, nAxis);
    const c: Vec3 = [
      u * uAxis[0] + vv * vAxis[0] + planeDist * nAxis[0],
      u * uAxis[1] + vv * vAxis[1] + planeDist * nAxis[1],
      u * uAxis[2] + vv * vAxis[2] + planeDist * nAxis[2],
    ];
    const cs = Math.cos(ang), sn = Math.sin(ang);
    const rotU: Vec3 = [
      uAxis[0] * cs + vAxis[0] * sn,
      uAxis[1] * cs + vAxis[1] * sn,
      uAxis[2] * cs + vAxis[2] * sn,
    ];
    const rotV: Vec3 = [
      -uAxis[0] * sn + vAxis[0] * cs,
      -uAxis[1] * sn + vAxis[1] * cs,
      -uAxis[2] * sn + vAxis[2] * cs,
    ];
    const railMidY = slotWidth / 2 + Number(v.railWidth ?? 3.5) / 2;
    return [
      { key: 'u', at: c, dir: uAxis, pair: { key: 'v', dir: vAxis } },
      { key: 'length', at: add(c, scale(rotU, length / 2)), dir: rotU, scale: 2, min: 10, step: 2 },
      { key: 'slotWidth', at: add(c, scale(rotV, slotWidth / 2)), dir: rotV, scale: 2, min: 0.8, step: 0.2 },
      { key: 'railHeight', at: add(add(c, scale(rotV, railMidY)), scale(nAxis, railHeight)), dir: nAxis, min: 1, step: 0.5 },
    ];
  },
  steps: ctx => {
    const p = sheetBeadPick(ctx);
    return [{ label: 'Face', text: p ? p.faceName : 'pick a planar face of a sheet body', done: !!p }];
  },
  build: (ctx, v) => {
    const p = sheetBeadPick(ctx);
    if (!p) throw refusal('SHEET_PICK', 'Pick a planar skin face of a sheet-metal body.');
    const style = v.style === 'embossed' ? 'embossed' : 'lanced';
    const length = Number(v.length);
    const slotWidth = Number(v.slotWidth);
    const railHeight = Number(v.railHeight);
    const railWidth = Number(v.railWidth ?? 3.5);
    const leadIn = Number(v.leadIn ?? 4);
    const angle = Number(v.angle ?? 0);
    const u = Number(v.u), vv = Number(v.v);
    if (!(length > 0 && slotWidth > 0 && railHeight > 0 && railWidth > 0)) {
      throw refusal('SHEET_VALUE', 'Give positive card guide length, slot width, rail height, and rail width.');
    }
    const node: ModelNode = {
      kind: 'sheet-card-guide',
      parent: refOf(p.body),
      face: p.faceName,
      center: [u, vv],
      style,
      length,
      slotWidth,
      railHeight,
      railWidth,
      leadIn,
      ...(angle !== 0 ? { angle } : {}),
    };
    return withNode(ctx.doc, node);
  },
};

/**
 * Sheet-Metal Half-Shear (#2853): stamped round or obround registration dowel with matching opposite-face recess.
 */
export const sheetHalfShearCommand: Command = {
  id: 'sheet-half-shear', label: 'Half-Shear', icon: 'cad-sheet-half-shear', group: 'modify',
  keywords: 'sheet metal half shear locator pin registration dowel dimple projection stamp emboss obround',
  hint: 'Stamp a precision round or obround half-shear locating dowel with matching opposite-face recess on a sheet-metal face',
  available: ctx => sheetBeadPick(ctx) ? ok : SHEET_KNOCKOUT_NO_FACE,
  fields: () => SHEET_HALF_SHEAR_FIELDS,
  defaults: ctx => {
    const p = sheetBeadPick(ctx);
    const t = p?.body.sheet?.thickness ?? 1.5;
    const uv = p ? projectWorldToFaceUV(ctx.pick ?? p.face.centroid, p.face.normal).map(v => Math.round(v * 2) / 2) : [0, 0];
    const defaultDepth = Math.max(0.3, Math.round(t * 0.55 * 10) / 10);
    return {
      shape: 'round',
      diameter: 6,
      slotLength: 14,
      depth: defaultDepth,
      chamfer: 0.2,
      recess: 'yes',
      direction: 'up',
      angle: 0,
      u: uv[0],
      v: uv[1],
    };
  },
  handles: (ctx, v): HandleSpec[] => {
    const p = sheetBeadPick(ctx);
    if (!p) return [];
    const diameter = Number(v.diameter), depth = Number(v.depth);
    const slotLength = Number(v.slotLength ?? diameter * 2);
    const u = Number(v.u), vv = Number(v.v), ang = (Number(v.angle ?? 0) * Math.PI) / 180;
    if (![diameter, depth, slotLength, u, vv, ang].every(Number.isFinite)) return [];
    const { uAxis, vAxis, nAxis } = faceUVBasis(p.face.normal);
    const planeDist = dot(p.face.centroid, nAxis);
    const c: Vec3 = [
      u * uAxis[0] + vv * vAxis[0] + planeDist * nAxis[0],
      u * uAxis[1] + vv * vAxis[1] + planeDist * nAxis[1],
      u * uAxis[2] + vv * vAxis[2] + planeDist * nAxis[2],
    ];
    const cs = Math.cos(ang), sn = Math.sin(ang);
    const rotU: Vec3 = [
      uAxis[0] * cs + vAxis[0] * sn,
      uAxis[1] * cs + vAxis[1] * sn,
      uAxis[2] * cs + vAxis[2] * sn,
    ];
    const rotV: Vec3 = [
      -uAxis[0] * sn + vAxis[0] * cs,
      -uAxis[1] * sn + vAxis[1] * cs,
      -uAxis[2] * sn + vAxis[2] * cs,
    ];
    const t = p.body.sheet?.thickness ?? 1.5;
    const up = v.direction !== 'down';
    const dDir: Vec3 = up ? nAxis : [-nAxis[0], -nAxis[1], -nAxis[2]];
    const tipZ = up ? depth : -(t + depth);
    const tipAt = add(c, scale(nAxis, tipZ));
    const maxDepth = v.recess === 'no' ? 10 : Math.max(0.3, Math.floor(t * 0.85 * 20) / 20);
    const out: HandleSpec[] = [
      { key: 'u', at: c, dir: uAxis, pair: { key: 'v', dir: vAxis } },
      { key: 'depth', at: tipAt, dir: dDir, min: 0.2, max: maxDepth, step: 0.1, flipOnZero: { key: 'direction', normal: 'up', flipped: 'down', minAbs: 0.2 } },
      { key: 'diameter', at: add(tipAt, scale(rotV, diameter / 2)), dir: rotV, scale: 2, min: 1.5, step: 0.5 },
    ];
    if (v.shape === 'obround') {
      out.push({ key: 'slotLength', at: add(tipAt, scale(rotU, slotLength / 2)), dir: rotU, scale: 2, min: diameter + 1, step: 1 });
    } else {
      const ch = Number(v.chamfer ?? 0);
      out.push({ key: 'chamfer', at: add(tipAt, scale(rotU, Math.max(0.4, diameter / 2 - ch))), dir: [-rotU[0], -rotU[1], -rotU[2]], min: 0, max: Math.max(0.5, diameter * 0.2), step: 0.1 });
    }
    return out;
  },
  steps: ctx => {
    const p = sheetBeadPick(ctx);
    return [{ label: 'Face', text: p ? p.faceName : 'pick a planar face of a sheet body', done: !!p }];
  },
  build: (ctx, v) => {
    const p = sheetBeadPick(ctx);
    if (!p) throw refusal('SHEET_PICK', 'Pick a planar skin face of a sheet-metal body.');
    const shape = v.shape === 'obround' ? 'obround' : 'round';
    const diameter = Number(v.diameter);
    const slotLength = Number(v.slotLength ?? diameter * 2);
    const depth = Number(v.depth);
    const chamfer = Number(v.chamfer ?? 0);
    const recess = v.recess !== 'no';
    const direction = v.direction === 'down' ? 'down' : 'up';
    const angle = Number(v.angle ?? 0);
    const u = Number(v.u), vv = Number(v.v);
    if (!(diameter >= 1.5 && depth >= 0.2)) {
      throw refusal('SHEET_VALUE', 'Give valid half-shear diameter (≥ 1.5 mm) and depth (≥ 0.2 mm).');
    }
    const node: ModelNode = {
      kind: 'sheet-half-shear',
      parent: refOf(p.body),
      face: p.faceName,
      center: [u, vv],
      shape,
      diameter,
      ...(shape === 'obround' ? { slotLength } : {}),
      depth,
      ...(shape === 'round' && chamfer > 0 ? { chamfer } : {}),
      recess,
      direction,
      ...(shape === 'obround' && angle !== 0 ? { angle } : {}),
    };
    return withNode(ctx.doc, node);
  },
};

/**
 * Sheet-Metal Lance Tab (#2940): 3-sided sheared U-cut opening with a single-hinged bent retaining / grounding tab.
 */
export const sheetLanceTabCommand: Command = {
  id: 'sheet-lance-tab', label: 'Lance Tab', icon: 'cad-sheet-lance-tab', group: 'modify',
  keywords: 'sheet metal lance tab punch shear bent tab retaining clip wire tie ground lug ear cutout',
  hint: 'Punch a 3-sided lanced U-cut and bend a single-hinged retaining, wire-clip, or grounding tab on a sheet-metal face',
  available: ctx => sheetBeadPick(ctx) ? ok : SHEET_KNOCKOUT_NO_FACE,
  fields: () => SHEET_LANCE_TAB_FIELDS,
  defaults: ctx => {
    const p = sheetBeadPick(ctx);
    const uv = p ? projectWorldToFaceUV(ctx.pick ?? p.face.centroid, p.face.normal).map(v => Math.round(v * 2) / 2) : [0, 0];
    return {
      length: 14,
      width: 10,
      bendAngle: 90,
      holeDiameter: 4,
      direction: 'up',
      angle: 0,
      u: uv[0],
      v: uv[1],
    };
  },
  handles: (ctx, v): HandleSpec[] => {
    const p = sheetBeadPick(ctx);
    if (!p) return [];
    const length = Number(v.length), width = Number(v.width);
    const bendAngle = Number(v.bendAngle ?? 90);
    const holeDiameter = Number(v.holeDiameter ?? 0);
    const u = Number(v.u), vv = Number(v.v), ang = (Number(v.angle ?? 0) * Math.PI) / 180;
    if (![length, width, bendAngle, holeDiameter, u, vv, ang].every(Number.isFinite)) return [];
    const { uAxis, vAxis, nAxis } = faceUVBasis(p.face.normal);
    const planeDist = dot(p.face.centroid, nAxis);
    const c: Vec3 = [
      u * uAxis[0] + vv * vAxis[0] + planeDist * nAxis[0],
      u * uAxis[1] + vv * vAxis[1] + planeDist * nAxis[1],
      u * uAxis[2] + vv * vAxis[2] + planeDist * nAxis[2],
    ];
    const cs = Math.cos(ang), sn = Math.sin(ang);
    const rotU: Vec3 = [
      uAxis[0] * cs + vAxis[0] * sn,
      uAxis[1] * cs + vAxis[1] * sn,
      uAxis[2] * cs + vAxis[2] * sn,
    ];
    const rotV: Vec3 = [
      -uAxis[0] * sn + vAxis[0] * cs,
      -uAxis[1] * sn + vAxis[1] * cs,
      -uAxis[2] * sn + vAxis[2] * cs,
    ];
    const t = p.body.sheet?.thickness ?? 1.5;
    const up = v.direction !== 'down';
    const theta = (Math.min(90, Math.max(20, bendAngle)) * Math.PI) / 180;
    const signZ = up ? 1 : -1;
    const baseZ = up ? 0 : -t;
    const hingeAt = add(add(c, scale(rotU, -length / 2)), scale(nAxis, baseZ));
    const bladeDir: Vec3 = [
      rotU[0] * Math.cos(theta) + nAxis[0] * signZ * Math.sin(theta),
      rotU[1] * Math.cos(theta) + nAxis[1] * signZ * Math.sin(theta),
      rotU[2] * Math.cos(theta) + nAxis[2] * signZ * Math.sin(theta),
    ];
    const tipAt = add(hingeAt, scale(bladeDir, length));
    const midAt = add(hingeAt, scale(bladeDir, length * 0.55));
    const out: HandleSpec[] = [
      { key: 'u', at: c, dir: uAxis, pair: { key: 'v', dir: vAxis } },
      { key: 'length', at: tipAt, dir: bladeDir, min: 4, max: 120, step: 1 },
      { key: 'width', at: add(midAt, scale(rotV, width / 2)), dir: rotV, scale: 2, min: 2.5, max: 80, step: 1 },
    ];
    if (holeDiameter > 0) {
      out.push({ key: 'holeDiameter', at: add(midAt, scale(rotV, -holeDiameter / 2)), dir: [-rotV[0], -rotV[1], -rotV[2]], scale: 2, min: 0, max: Math.max(2, Math.min(length, width) - 2), step: 0.5 });
    }
    return out;
  },
  steps: ctx => {
    const p = sheetBeadPick(ctx);
    return [{ label: 'Face', text: p ? p.faceName : 'pick a planar face of a sheet body', done: !!p }];
  },
  build: (ctx, v) => {
    const p = sheetBeadPick(ctx);
    if (!p) throw refusal('SHEET_PICK', 'Pick a planar skin face of a sheet-metal body.');
    const length = Number(v.length);
    const width = Number(v.width);
    const bendAngle = Number(v.bendAngle ?? 90);
    const holeDiameter = Number(v.holeDiameter ?? 0);
    const direction = v.direction === 'down' ? 'down' : 'up';
    const angle = Number(v.angle ?? 0);
    const u = Number(v.u), vv = Number(v.v);
    if (!(length >= 4 && width >= 2.5 && bendAngle >= 20 && bendAngle <= 90)) {
      throw refusal('SHEET_VALUE', 'Give valid lance tab length (≥ 4 mm), width (≥ 2.5 mm), and bend angle (20°–90°).');
    }
    const node: ModelNode = {
      kind: 'sheet-lance-tab',
      parent: refOf(p.body),
      face: p.faceName,
      center: [u, vv],
      length,
      width,
      bendAngle,
      ...(holeDiameter > 0 ? { holeDiameter } : {}),
      direction,
      ...(angle !== 0 ? { angle } : {}),
    };
    return withNode(ctx.doc, node);
  },
};

export function sheetFlatCutPick(ctx: Parameters<Command['available']>[0]): { body: BodyResult; faceName?: string } | null {
  if (ctx.selection.faces.length === 1) {
    const sel = ctx.selection.faces[0];
    const body = ctx.bodies[sel.body];
    if (body?.sheet) {
      const face = body.mesh.faces[sel.face];
      return { body, faceName: face?.nativePlaneName ?? face?.name.split('+')[0] };
    }
  }
  if (ctx.selection.bodies.length === 1) {
    const body = ctx.bodies[ctx.selection.bodies[0]];
    if (body?.sheet) return { body };
  }
  const sheetBodies = ctx.bodies.filter(b => Boolean(b.sheet));
  if (sheetBodies.length === 1) return { body: sheetBodies[0] };
  return null;
}

export function flatCutRefFrame(body: BodyResult): { origin: Vec3; e1: Vec3; e2: Vec3; n: Vec3 } {
  const want = body.flat?.fixedFace?.split('#')[0];
  let best = body.mesh.faces.find(f => f.kind === 'plane' && want && (f.nativePlaneName === want || f.name.split('+')[0].split('#')[0] === want));
  if (!best) best = body.mesh.faces.find(f => f.kind === 'plane');
  const n = unitVec(best?.exact?.kind === 'plane' ? best.exact.n : best?.normal ?? [0, 0, 1]);
  let e1 = sub([1, 0, 0], scale(n, n[0]));
  if (len(e1) < 0.5) e1 = sub([0, 1, 0], scale(n, n[1]));
  e1 = unitVec(e1);
  const e2 = unitVec(cross(n, e1));
  const box = body.mesh.bounds;
  const faceO = best?.exact?.kind === 'plane' ? best.exact.o : (best?.centroid ?? [box.min[0], box.min[1], box.max[2]]);
  const planeD = dot(faceO, n);
  const basePt: Vec3 = [box.min[0], box.min[1], box.min[2]];
  const shiftN = planeD - dot(basePt, n);
  const origin = add(basePt, scale(n, shiftN));
  return { origin, e1, e2, n };
}
