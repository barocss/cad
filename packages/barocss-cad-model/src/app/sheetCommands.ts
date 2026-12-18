import { withNode } from '../doc/graph';
import type { ModelNode } from '../doc/types';
import { refOf } from './bodyRef';
import type { Command, HandleSpec, Values } from './commands';
import type { BodyResult } from '../engine/evaluate';
import type { DisplayEdge, DisplayMesh } from '../engine/mesh';
import { add, cross, dot, scale, sub, type Vec3 } from '../engine/vec3';
import { refusal } from '../engine/refusal';
import { ok, no, SHEET_GUSSET_FIELDS, SHEET_GUSSET_DEFAULTS, SHEET_LOFTED_SKETCH_FIELDS, SHEET_LOFTED_PRESET_FIELDS, SHEET_LOFTED_DEFAULTS, SHEET_CONVERT_FIELDS, SHEET_PERFORATE_DEFAULTS, SHEET_HEM_DEFAULTS, SHEET_SKIN_NO_FACE, SHEET_PERFORATE_NO_FACE, SHEET_CONVERT_NO_FACE, SHEET_GUSSET_NO_BEND_FACE, sheetPlateCommand, sheetProfileCommand, sheetEdge, flangeEdgeProblem, SHEET_DIMPLE_FIELDS, SHEET_PERFORATE_FIELDS, SHEET_HEM_FIELDS, SHEET_JOG_FIELDS, SHEET_BEND_FIELDS, finite3, cleanZero, sheetFlangeFrame } from './sheetCommandsBaseAndFlange';
import { sheetFlangeCommand, sheetCornerReliefCommand, sheetBeadPick, unitVec, sheetPathFlangeCommand, sheetBeadCommand, sheetFaceFrame, sheetLouverCommand, sheetExtrudedHoleCommand, sheetBridgeLanceCommand } from './sheetCommandsFormAndPunch';
import { SHEET_FLAT_CUT_FIELDS, SHEET_FLAT_CUT_NO_SHEET, sheetKnockoutCommand, sheetCardGuideCommand, sheetHalfShearCommand, sheetLanceTabCommand, sheetFlatCutPick, flatCutRefFrame } from './sheetCommandsConvertAndJoinery';
export { sheetPlateCommand, profilePath, sheetProfileCommand } from './sheetCommandsBaseAndFlange';
export { sheetFlangeCommand, sheetCornerReliefCommand, sheetPathFlangeCommand, sheetBeadCommand, sheetLouverCommand, sheetExtrudedHoleCommand, sheetBridgeLanceCommand } from './sheetCommandsFormAndPunch';
export { sheetKnockoutCommand, sheetCardGuideCommand, sheetHalfShearCommand, sheetLanceTabCommand } from './sheetCommandsConvertAndJoinery';

/**
 * Simultaneous Sheet-Metal Flat Cut (#2988 / #2213): unfolds the sheet body into flat-pattern coordinates,
 * punches a round, rectangular, or stadium slot opening (including right across bend zones), and refolds to 3D.
 */
export const sheetFlatCutCommand: Command = {
  id: 'sheet-flat-cut', label: 'Flat Cut', icon: 'cad-sheet-flat-cut', group: 'modify',
  keywords: 'sheet metal flat cut unfold refold across bend slot hole cutout simultaneous pattern',
  hint: 'Unfold a bent sheet-metal body, cut a circle, rectangle, or slot across flat faces or bend lines, and refold cleanly into 3D',
  available: ctx => sheetFlatCutPick(ctx) ? ok : SHEET_FLAT_CUT_NO_SHEET,
  fields: () => SHEET_FLAT_CUT_FIELDS,
  defaults: ctx => {
    const p = sheetFlatCutPick(ctx);
    const flat = p?.body.flat;
    let u = 25;
    let vv = 20;
    if (flat && flat.bends.length > 0) {
      const b = flat.bends[0];
      u = Math.round(((b.centre[0][0] + b.centre[1][0]) / 2) * 2) / 2;
      vv = Math.round(((b.centre[0][1] + b.centre[1][1]) / 2) * 2) / 2;
    } else if (flat) {
      u = Math.round(((flat.box.min[0] + flat.box.max[0]) / 2) * 2) / 2;
      vv = Math.round(((flat.box.min[1] + flat.box.max[1]) / 2) * 2) / 2;
    } else if (p) {
      const box = p.body.mesh.bounds;
      u = Math.round(((box.max[0] - box.min[0]) / 2) * 2) / 2;
      vv = Math.round(((box.max[1] - box.min[1]) / 2) * 2) / 2;
    }
    return {
      shape: 'circle',
      diameter: 12,
      length: 18,
      width: 10,
      height: 10,
      angleDeg: 0,
      u,
      v: vv,
    };
  },
  handles: (ctx, v): HandleSpec[] => {
    const p = sheetFlatCutPick(ctx);
    if (!p) return [];
    const u = Number(v.u), vv = Number(v.v);
    const shape = v.shape === 'rectangle' || v.shape === 'slot' ? v.shape : 'circle';
    const diameter = Number(v.diameter ?? 12);
    const length = Number(v.length ?? 18);
    const width = Number(v.width ?? 10);
    const height = Number(v.height ?? 10);
    const ang = (Number(v.angleDeg ?? 0) * Math.PI) / 180;
    if (![u, vv, diameter, length, width, height, ang].every(Number.isFinite)) return [];
    const { origin, e1, e2 } = flatCutRefFrame(p.body);
    const flatMin = p.body.flat?.box.min ?? [0, 0];
    const c = add(add(origin, scale(e1, u - flatMin[0])), scale(e2, vv - flatMin[1]));
    const cs = Math.cos(ang), sn = Math.sin(ang);
    const rotU: Vec3 = [
      e1[0] * cs + e2[0] * sn,
      e1[1] * cs + e2[1] * sn,
      e1[2] * cs + e2[2] * sn,
    ];
    const rotV: Vec3 = [
      -e1[0] * sn + e2[0] * cs,
      -e1[1] * sn + e2[1] * cs,
      -e1[2] * sn + e2[2] * cs,
    ];
    const out: HandleSpec[] = [
      { key: 'u', at: c, dir: e1, pair: { key: 'v', dir: e2 } },
    ];
    if (shape === 'circle') {
      out.push({ key: 'diameter', at: add(c, scale(e1, diameter / 2)), dir: e1, scale: 2, min: 2, max: 200, step: 1 });
    } else if (shape === 'rectangle') {
      out.push(
        { key: 'width', at: add(c, scale(rotU, width / 2)), dir: rotU, scale: 2, min: 2, max: 200, step: 1 },
        { key: 'height', at: add(c, scale(rotV, height / 2)), dir: rotV, scale: 2, min: 2, max: 200, step: 1 },
      );
    } else {
      out.push(
        { key: 'length', at: add(c, scale(rotU, length / 2)), dir: rotU, scale: 2, min: 4, max: 240, step: 1 },
        { key: 'width', at: add(c, scale(rotV, width / 2)), dir: rotV, scale: 2, min: 2, max: 200, step: 1 },
      );
    }
    return out;
  },
  steps: ctx => {
    const p = sheetFlatCutPick(ctx);
    return [{ label: 'Sheet', text: p ? `${p.body.key}${p.body.flat?.bends.length ? ` (${p.body.flat.bends.length} bend${p.body.flat.bends.length > 1 ? 's' : ''})` : ''}` : 'pick a sheet-metal body', done: !!p }];
  },
  build: (ctx, v) => {
    const p = sheetFlatCutPick(ctx);
    if (!p) throw refusal('SHEET_PICK', 'Select a sheet-metal body to apply a Flat Cut.');
    const shape = v.shape === 'rectangle' || v.shape === 'slot' ? v.shape : 'circle';
    const u = Number(v.u), vv = Number(v.v);
    const angleDeg = Number(v.angleDeg ?? 0);
    if (!Number.isFinite(u) || !Number.isFinite(vv)) {
      throw refusal('SHEET_VALUE', 'Give finite flat-pattern X/Y coordinates.');
    }
    if (shape === 'circle') {
      const diameter = Number(v.diameter);
      if (!(diameter >= 2)) throw refusal('SHEET_VALUE', 'Flat cut diameter must be at least 2 mm.');
      return withNode(ctx.doc, {
        kind: 'sheet-flat-cut',
        parent: refOf(p.body),
        shape: 'circle',
        center: [u, vv],
        diameter,
      });
    }
    if (shape === 'rectangle') {
      const width = Number(v.width), height = Number(v.height);
      if (!(width >= 2 && height >= 2)) throw refusal('SHEET_VALUE', 'Flat cut rectangle width and height must be at least 2 mm.');
      return withNode(ctx.doc, {
        kind: 'sheet-flat-cut',
        parent: refOf(p.body),
        shape: 'rectangle',
        center: [u, vv],
        width,
        height,
        ...(angleDeg !== 0 ? { angleDeg } : {}),
      });
    }
    const length = Number(v.length), width = Number(v.width);
    if (!(length >= 4 && width >= 2 && length >= width)) {
      throw refusal('SHEET_VALUE', 'Flat cut slot requires length ≥ width ≥ 2 mm and length ≥ 4 mm.');
    }
    return withNode(ctx.doc, {
      kind: 'sheet-flat-cut',
      parent: refOf(p.body),
      shape: 'slot',
      center: [u, vv],
      length,
      width,
      ...(angleDeg !== 0 ? { angleDeg } : {}),
    });
  },
};

/**
 * Stamped Sheet-Metal Dimple / Emboss / Standoff (#2594): presses a round, rectangular, or hex constant-thickness emboss with optional central pilot hole.
 */
export const sheetDimpleCommand: Command = {
  id: 'sheet-dimple', label: 'Dimple', icon: 'cad-sheet-dimple', group: 'modify', keywords: 'sheet metal dimple emboss standoff boss stamp form punch pilot hole',
  hint: 'Stamp a constant-thickness round, rectangular, or hex dimple / emboss (with optional central pilot hole) on a planar sheet-metal face',
  available: ctx => sheetBeadPick(ctx) ? ok : SHEET_SKIN_NO_FACE,
  fields: () => SHEET_DIMPLE_FIELDS,
  defaults: ctx => {
    const p = sheetBeadPick(ctx);
    const T = p?.body.sheet?.thickness ?? 1.5;
    const uv = p ? sheetFaceFrame(p.face).centerUV : [0, 0];
    return {
      shape: 'round',
      size: 16,
      length: 22,
      depth: Math.max(3, Math.ceil((T + 1.5) * 2) / 2),
      draftAngle: 15,
      holeDiameter: 0,
      angle: 0,
      direction: 'up',
      u: uv[0],
      v: uv[1],
    };
  },
  handles: (ctx, v): HandleSpec[] => {
    const p = sheetBeadPick(ctx);
    if (!p) return [];
    const size = Number(v.size), depth = Number(v.depth);
    const u = Number(v.u), vv = Number(v.v);
    if (![size, depth, u, vv].every(Number.isFinite)) return [];
    const f = sheetFaceFrame(p.face);
    const c = add(f.origin, add(scale(f.uAxis, u), scale(f.vAxis, vv)));
    const sign = v.direction === 'down' ? -1 : 1;
    const hDir: Vec3 = [f.normal[0] * sign, f.normal[1] * sign, f.normal[2] * sign];
    const out: HandleSpec[] = [
      { key: 'u', at: c, dir: f.uAxis, pair: { key: 'v', dir: f.vAxis } },
      { key: 'depth', at: add(c, scale(hDir, depth)), dir: hDir, min: 0.5, step: 0.5, flipOnZero: { key: 'direction', normal: 'up', flipped: 'down', minAbs: 0.5 } },
      { key: 'size', at: add(c, scale(f.uAxis, size / 2)), dir: f.uAxis, scale: 2, min: 4, step: 1 },
    ];
    if (v.shape === 'rectangle') {
      const length = Number(v.length ?? size);
      if (Number.isFinite(length)) {
        out.push({ key: 'length', at: add(c, scale(f.vAxis, length / 2)), dir: f.vAxis, scale: 2, min: 4, step: 1 });
      }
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
    const shape = v.shape === 'rectangle' || v.shape === 'hex' ? v.shape : 'round';
    const size = Number(v.size);
    const length = shape === 'rectangle' ? Number(v.length ?? size) : undefined;
    const depth = Number(v.depth);
    const draftAngle = Number(v.draftAngle ?? 15);
    const holeDiameter = Number(v.holeDiameter ?? 0);
    const angle = shape !== 'round' ? Number(v.angle ?? 0) : 0;
    const u = Number(v.u), vv = Number(v.v);
    if (!(size > 0 && depth > 0)) {
      throw refusal('SHEET_VALUE', 'Give positive dimple size and depth.');
    }
    if (shape === 'rectangle' && !(length && length > 0)) {
      throw refusal('SHEET_VALUE', 'Give a positive rectangular dimple length.');
    }
    const direction = v.direction === 'down' ? 'down' : 'up';
    const node: ModelNode = {
      kind: 'sheet-dimple',
      parent: refOf(p.body),
      face: p.faceName,
      center: [u, vv],
      shape,
      size,
      ...(length !== undefined ? { length } : {}),
      depth,
      ...(draftAngle !== 0 ? { draftAngle } : {}),
      ...(holeDiameter > 0 ? { holeDiameter } : {}),
      ...(angle !== 0 ? { angle } : {}),
      direction,
    };
    return withNode(ctx.doc, node);
  },
};

export const sheetPerforateCommand: Command = {
  id: 'sheet-perforate', label: 'Perforate', icon: 'cad-sheet-perforate', group: 'modify', keywords: 'sheet metal perforate pattern hole hex round square slot vent grille',
  hint: 'Perforate a planar sheet face with a hex, round, square, or slotted pattern strictly inside an optional closed sketch boundary',
  available: ctx => sheetBeadPick(ctx) ? ok : SHEET_PERFORATE_NO_FACE,
  fields: () => SHEET_PERFORATE_FIELDS,
  defaults: () => SHEET_PERFORATE_DEFAULTS,
  handles: (ctx, v): HandleSpec[] => {
    const p = sheetBeadPick(ctx);
    if (!p) return [];
    const holeSize = Number(v.holeSize), pitch = Number(v.pitch);
    if (!Number.isFinite(holeSize) || !Number.isFinite(pitch)) return [];
    const n = unitVec(p.face.exact?.kind === 'plane' ? p.face.exact.n : p.face.normal);
    const seed: Vec3 = Math.abs(n[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0];
    const uAxis = unitVec(sub(seed, scale(n, dot(seed, n))));
    const vAxis = unitVec(cross(n, uAxis));
    const c: Vec3 = [p.face.centroid[0], p.face.centroid[1], p.face.centroid[2]];
    return [
      {
        key: 'holeSize',
        at: add(c, scale(uAxis, holeSize / 2)),
        dir: uAxis,
        scale: 2,
        min: 0.2,
        step: 0.5,
      },
      {
        key: 'pitch',
        at: add(c, scale(vAxis, pitch)),
        dir: vAxis,
        min: 0.3,
        step: 0.5,
      },
    ];
  },
  steps: ctx => {
    const p = sheetBeadPick(ctx);
    return [{ label: 'Face', text: p ? `${p.faceName}${p.sketch ? ` + Sketch ${p.sketch.index + 1}` : ''}` : 'pick a planar face of a sheet body', done: !!p }];
  },
  build: (ctx, v) => {
    const p = sheetBeadPick(ctx);
    if (!p) throw refusal('SHEET_PICK', 'Pick a planar skin face of a sheet-metal body.');
    const pattern = v.pattern === 'round' || v.pattern === 'square' || v.pattern === 'slotted' ? v.pattern : 'hex';
    const holeSize = Number(v.holeSize), slotLength = Number(v.slotLength), pitch = Number(v.pitch), pitchY = Number(v.pitchY ?? 0), margin = Number(v.margin), bendMargin = Number(v.bendMargin), angle = Number(v.angle);
    if (!(holeSize > 0) || !(pitch > 0) || !(pitchY >= 0) || margin < 0 || bendMargin < 0 || !Number.isFinite(angle)) {
      throw refusal('SHEET_VALUE', 'Give positive hole size and pitch, and non-negative row pitch and clearances.');
    }
    if (pattern === 'slotted' && !(slotLength > holeSize)) {
      throw refusal('SHEET_VALUE', 'Slot length must exceed hole size.');
    }
    const node: ModelNode = {
      kind: 'sheet-perforate',
      parent: refOf(p.body),
      face: p.faceName,
      ...(p.sketch ? { boundarySketch: p.sketch.index } : {}),
      pattern,
      holeSize,
      ...(pattern === 'slotted' ? { slotLength } : {}),
      pitch,
      ...(pitchY > 0 ? { pitchY } : {}),
      margin,
      bendMargin,
      ...(angle !== 0 ? { angle } : {}),
    };
    return withNode(ctx.doc, node);
  },
};

function sheetHemHandles(body: BodyResult, edge: DisplayEdge, v: Values): HandleSpec[] {
  const frame = sheetFlangeFrame(body, edge);
  if (!frame || !body.sheet) return [];
  const T = body.sheet.thickness;
  const hemType = String(v.hemType ?? 'open');
  const o0 = Number(v.o0 ?? 0), o1 = Number(v.o1 ?? 0);
  if (!Number.isFinite(o0) || !Number.isFinite(o1)) return [];
  const flip = v.direction === 'down';
  const n = flip ? cleanZero(scale(frame.n, -1)) : frame.n;
  const mid = scale(add(frame.a, frame.b), 0.5);
  const baseMid = flip ? add(mid, scale(frame.n, -T)) : mid;
  const hingeMid = cleanZero(o0 === o1 ? baseMid : add(baseMid, scale(frame.u, (o0 - o1) / 2)));
  const out: HandleSpec[] = [];
  if (hemType === 'open' || hemType === 'closed') {
    const length = Number(v.length ?? 8);
    const gap = hemType === 'open' ? Number(v.gap ?? 2) : Math.max(0.1, 0.1 * T);
    if (!Number.isFinite(length) || !Number.isFinite(gap)) return [];
    const R = gap / 2;
    const retDir = cleanZero(scale(frame.m, -1));
    const tipAt = cleanZero(add(hingeMid, add(scale(frame.m, -length), scale(n, 2 * R + T / 2))));
    if (finite3(tipAt) && finite3(retDir)) out.push({ key: 'length', at: tipAt, dir: retDir, min: 0.5, step: 0.5 });
    if (hemType === 'open') {
      const gapAt = cleanZero(add(hingeMid, add(scale(frame.m, -length / 2), scale(n, 2 * R + T))));
      if (finite3(gapAt) && finite3(n)) out.push({ key: 'gap', at: gapAt, dir: n, min: 0.2, step: 0.5 });
    }
  } else {
    const radius = Number(v.radius ?? (hemType === 'rolled' ? 2.5 : 2));
    const angle = Number(v.angle ?? (hemType === 'rolled' ? 250 : 220));
    if (!Number.isFinite(radius) || !Number.isFinite(angle)) return [];
    const radAt = cleanZero(add(hingeMid, add(scale(frame.m, radius + T), scale(n, radius))));
    if (finite3(radAt) && finite3(frame.m)) out.push({ key: 'radius', at: radAt, dir: frame.m, min: 0.5, step: 0.5 });
    if (hemType === 'teardrop') {
      const length = Number(v.length ?? 2);
      const th = angle * Math.PI / 180;
      const cos = Math.cos(th), sin = Math.sin(th);
      const legDir = cleanZero(add(scale(frame.m, cos), scale(n, sin)));
      const xTip = (radius + T / 2) * sin + length * cos;
      const yTip = radius - (radius + T / 2) * cos + length * sin;
      const tipAt = cleanZero(add(hingeMid, add(scale(frame.m, xTip), scale(n, yTip))));
      if (Number.isFinite(length) && finite3(tipAt) && finite3(legDir)) {
        out.push({ key: 'length', at: tipAt, dir: legDir, min: 0.2, step: 0.5 });
      }
    }
  }
  return out;
}

const HEM_PICK = 'Pick one straight edge on the skin of a sheet-metal body.';
export const sheetHemCommand: Command = {
  id: 'sheet-hem', label: 'Hem', icon: 'cad-sheet-hem', group: 'modify', keywords: 'sheet metal hem fold rolled teardrop open closed safety edge',
  hint: 'Fold a straight sheet-metal edge back onto itself (Open, Closed, Teardrop, or Rolled) with exact flat-pattern unfolding',
  available: ctx => { const problem = flangeEdgeProblem(sheetEdge(ctx)); return problem ? no(problem) : ok; },
  fields: () => SHEET_HEM_FIELDS,
  defaults: () => SHEET_HEM_DEFAULTS,
  derive: (_ctx, v, changed) => {
    if (!changed.includes('hemType')) return v;
    if (v.hemType === 'teardrop') return { ...v, length: 2, radius: 2, angle: 220 };
    if (v.hemType === 'rolled') return { ...v, radius: 2.5, angle: 250 };
    if (v.hemType === 'open' || v.hemType === 'closed') {
      return { ...v, length: Number(v.length) < 3 ? 8 : v.length };
    }
    return v;
  },
  steps: ctx => {
    const p = sheetEdge(ctx), problem = flangeEdgeProblem(p);
    return [{ label: 'Edge', text: problem ?? p?.edge.names[0] ?? HEM_PICK, done: !problem }];
  },
  handles: (ctx, v) => {
    const p = sheetEdge(ctx);
    if (!p || flangeEdgeProblem(p)) return [];
    return sheetHemHandles(p.body, p.edge, v);
  },
  build: (ctx, v) => {
    const p = sheetEdge(ctx), problem = flangeEdgeProblem(p);
    if (!p || problem) throw refusal('SHEET_PICK', problem ?? HEM_PICK);
    const hemType = (v.hemType === 'closed' || v.hemType === 'teardrop' || v.hemType === 'rolled' ? v.hemType : 'open') as 'open' | 'closed' | 'teardrop' | 'rolled';
    const length = Number(v.length ?? 8), gap = Number(v.gap ?? 2), radius = Number(v.radius ?? 2), angle = Number(v.angle ?? 220);
    const o0 = Number(v.o0 ?? 0), o1 = Number(v.o1 ?? 0);
    if (hemType !== 'rolled' && !(length > 0)) throw refusal('SHEET_VALUE', 'Give the hem a length above 0 mm.');
    if (hemType === 'open' && !(gap > 0)) throw refusal('SHEET_VALUE', 'Give an open hem a gap above 0 mm.');
    if ((hemType === 'teardrop' || hemType === 'rolled') && !(radius > 0)) throw refusal('SHEET_VALUE', 'Give the hem a roll radius above 0 mm.');
    if (hemType === 'teardrop' && !(angle >= 185 && angle <= 250)) throw refusal('SHEET_VALUE', 'A teardrop hem bends between 185° and 250°.');
    if (hemType === 'rolled' && !(angle >= 185 && angle <= 270)) throw refusal('SHEET_VALUE', 'A rolled hem bends between 185° and 270°.');
    const partWidth = o0 > 0 || o1 > 0;
    const node: ModelNode = {
      kind: 'sheet-hem',
      parent: refOf(p.body),
      edges: [p.edge.names[0]],
      hemType,
      ...(hemType !== 'rolled' ? { length } : {}),
      ...(hemType === 'open' ? { gap } : {}),
      ...(hemType === 'teardrop' || hemType === 'rolled' ? { radius, angle } : {}),
      ...(partWidth ? { offsets: [o0, o1] as [number, number] } : {}),
      ...(v.direction === 'down' ? { flip: true } : {}),
    };
    return withNode(ctx.doc, node);
  },
};

function sheetJogHandles(body: BodyResult, edge: DisplayEdge, v: Values): HandleSpec[] {
  const frame = sheetFlangeFrame(body, edge);
  if (!frame || !body.sheet) return [];
  const T = body.sheet.thickness;
  const R = body.sheet.bendRadius;
  const offset = Number(v.offset ?? 10);
  const length = Number(v.length ?? 15);
  const angle = Number(v.angle ?? 90);
  const o0 = Number(v.o0 ?? 0), o1 = Number(v.o1 ?? 0);
  if (!Number.isFinite(offset) || !Number.isFinite(length) || !Number.isFinite(angle) || !Number.isFinite(o0) || !Number.isFinite(o1)) return [];
  const flip = v.direction === 'down';
  const n = flip ? cleanZero(scale(frame.n, -1)) : frame.n;
  const th = Math.max(15, Math.min(90, angle)) * Math.PI / 180;
  const s = Math.sin(th), k = Math.cos(th);
  const minOffset = (2 * R + T) * (1 - k);
  const minAbs = +(minOffset + 0.2).toFixed(2);
  const riser = Math.max(0, (offset - minOffset) / s);
  const xStepEnd = (2 * R + T) * s + riser * k;
  const mid = scale(add(frame.a, frame.b), 0.5);
  const baseMid = flip ? add(mid, scale(frame.n, -T)) : mid;
  const hingeMid = cleanZero(o0 === o1 ? baseMid : add(baseMid, scale(frame.u, (o0 - o1) / 2)));
  const out: HandleSpec[] = [];
  const offsetAt = cleanZero(add(hingeMid, add(scale(frame.m, xStepEnd + length * 0.5), scale(n, offset))));
  if (finite3(offsetAt) && finite3(n)) {
    out.push({ key: 'offset', at: offsetAt, dir: n, min: minAbs, step: 0.5, flipOnZero: { key: 'direction', normal: 'up', flipped: 'down', minAbs } });
  }
  const tipAt = cleanZero(add(hingeMid, add(scale(frame.m, xStepEnd + length), scale(n, offset - T * 0.5))));
  if (finite3(tipAt) && finite3(frame.m)) {
    out.push({ key: 'length', at: tipAt, dir: frame.m, min: 0.5, step: 0.5 });
  }
  return out;
}

const JOG_PICK = 'Pick one straight edge on the skin of a sheet-metal body.';
export const sheetJogCommand: Command = {
  id: 'sheet-jog', label: 'Jog', icon: 'cad-sheet-jog', group: 'modify', keywords: 'sheet metal jog z-bend offset flange step double bend',
  hint: 'Add a two-bend offset step (Z-bend / jog) along a straight sheet-metal edge with exact flat-pattern unfolding',
  available: ctx => { const problem = flangeEdgeProblem(sheetEdge(ctx)); return problem ? no(problem) : ok; },
  fields: () => SHEET_JOG_FIELDS,
  defaults: ctx => {
    const p = sheetEdge(ctx);
    const T = p?.body.sheet?.thickness ?? 1.5;
    const R = p?.body.sheet?.bendRadius ?? 2;
    const defaultOffset = Math.max(10, Math.ceil(2 * R + T + 4));
    return { offset: defaultOffset, length: 15, angle: 90, direction: 'up', o0: 0, o1: 0 };
  },
  steps: ctx => {
    const p = sheetEdge(ctx), problem = flangeEdgeProblem(p);
    return [{ label: 'Edge', text: problem ?? p?.edge.names[0] ?? JOG_PICK, done: !problem }];
  },
  handles: (ctx, v) => {
    const p = sheetEdge(ctx);
    if (!p || flangeEdgeProblem(p)) return [];
    return sheetJogHandles(p.body, p.edge, v);
  },
  build: (ctx, v) => {
    const p = sheetEdge(ctx), problem = flangeEdgeProblem(p);
    if (!p || problem) throw refusal('SHEET_PICK', problem ?? JOG_PICK);
    const offset = Number(v.offset ?? 10), length = Number(v.length ?? 15), angle = Number(v.angle ?? 90);
    const o0 = Number(v.o0 ?? 0), o1 = Number(v.o1 ?? 0);
    if (!(offset > 0)) throw refusal('SHEET_VALUE', 'Give the jog a step offset above 0 mm.');
    if (!(length > 0)) throw refusal('SHEET_VALUE', 'Give the jog a return flange length above 0 mm.');
    if (!(angle >= 15 && angle <= 90)) throw refusal('SHEET_VALUE', 'A jog bends between 15° and 90°.');
    const partWidth = o0 > 0 || o1 > 0;
    const node: ModelNode = {
      kind: 'sheet-jog',
      parent: refOf(p.body),
      edges: [p.edge.names[0]],
      offset,
      length,
      ...(angle !== 90 ? { angle } : {}),
      ...(partWidth ? { offsets: [o0, o1] as [number, number] } : {}),
      ...(v.direction === 'down' ? { flip: true } : {}),
    };
    return withNode(ctx.doc, node);
  },
};

function sheetBendHandles(body: BodyResult, edge: DisplayEdge, v: Values): HandleSpec[] {
  const frame = sheetFlangeFrame(body, edge);
  if (!frame || !body.sheet) return [];
  const T = body.sheet.thickness;
  const R = body.sheet.bendRadius;
  const K = body.sheet.kFactor ?? 0.44;
  const distance = Number(v.distance ?? 20);
  const angle = Number(v.angle ?? 90);
  const o0 = Number(v.o0 ?? 0), o1 = Number(v.o1 ?? 0);
  if (!Number.isFinite(distance) || !Number.isFinite(angle) || !Number.isFinite(o0) || !Number.isFinite(o1)) return [];
  const th = Math.max(1, Math.min(175, angle)) * Math.PI / 180;
  const ba = th * (R + K * T);
  const minDist = +(ba + 0.5).toFixed(2);
  const mid = scale(add(frame.a, frame.b), 0.5);
  const hingeMid = cleanZero(o0 === o1 ? mid : add(mid, scale(frame.u, (o0 - o1) / 2)));
  const inward = cleanZero(scale(frame.m, -1));
  const at = cleanZero(add(hingeMid, scale(inward, distance)));
  if (!finite3(at) || !finite3(inward)) return [];
  return [{ key: 'distance', at, dir: inward, min: minDist, step: 1, unit: 'mm' }];
}

const BEND_PICK = 'Pick one straight edge on the skin of a flat sheet-metal plate to fold inward.';
export const sheetBendCommand: Command = {
  id: 'sheet-bend', label: 'Bend', icon: 'cad-sheet-bend', group: 'modify', keywords: 'sheet metal sketched bend fold crease interior plate',
  hint: 'Fold an existing flat sheet-metal plate along an interior bend line offset from a picked edge while preserving the flat blank length',
  available: ctx => { const problem = flangeEdgeProblem(sheetEdge(ctx)); return problem ? no(problem) : ok; },
  fields: () => SHEET_BEND_FIELDS,
  defaults: ctx => {
    const p = sheetEdge(ctx);
    const T = p?.body.sheet?.thickness ?? 1.5;
    const R = p?.body.sheet?.bendRadius ?? 2;
    const minNeeded = Math.ceil((Math.PI / 2) * (R + 0.5 * T) + 6);
    return { distance: Math.max(20, minNeeded), angle: 90, direction: 'up', o0: 0, o1: 0 };
  },
  steps: ctx => {
    const p = sheetEdge(ctx), problem = flangeEdgeProblem(p);
    return [{ label: 'Edge', text: problem ?? p?.edge.names[0] ?? BEND_PICK, done: !problem }];
  },
  handles: (ctx, v) => {
    const p = sheetEdge(ctx);
    if (!p || flangeEdgeProblem(p)) return [];
    return sheetBendHandles(p.body, p.edge, v);
  },
  build: (ctx, v) => {
    const p = sheetEdge(ctx), problem = flangeEdgeProblem(p);
    if (!p || problem) throw refusal('SHEET_PICK', problem ?? BEND_PICK);
    const distance = Number(v.distance ?? 20), angle = Number(v.angle ?? 90);
    const o0 = Number(v.o0 ?? 0), o1 = Number(v.o1 ?? 0);
    if (!(distance > 0)) throw refusal('SHEET_VALUE', 'Give the bend a distance above 0 mm.');
    if (!(angle >= 1 && angle <= 175)) throw refusal('SHEET_VALUE', 'A sheet bend must be between 1° and 175°.');
    const partWidth = o0 > 0 || o1 > 0;
    const node: ModelNode = {
      kind: 'sheet-bend',
      parent: refOf(p.body),
      edges: [p.edge.names[0]],
      distance,
      ...(angle !== 90 ? { angle } : {}),
      ...(partWidth ? { offsets: [o0, o1] as [number, number] } : {}),
      ...(v.direction === 'down' ? { flip: true } : {}),
    };
    return withNode(ctx.doc, node);
  },
};

function sheetConvertPick(ctx: Parameters<Command['available']>[0]): { body: BodyResult; face: DisplayMesh['faces'][number]; faceName: string; detectedThickness: number | null } | null {
  if (ctx.selection.faces.length !== 1) return null;
  const pick = ctx.selection.faces[0];
  const body = ctx.bodies[pick.body];
  const face = body?.mesh.faces[pick.face];
  if (!body || body.topology?.kind === 'sheet' || body.family === 'point-cloud' || !face || face.kind !== 'plane' || !face.name) return null;
  const n = unitVec(face.exact?.kind === 'plane' ? face.exact.n : face.normal);
  const o: Vec3 = face.exact?.kind === 'plane' ? [face.exact.o[0], face.exact.o[1], face.exact.o[2]] : [face.centroid[0], face.centroid[1], face.centroid[2]];
  let bestSep: number | null = null;
  for (const other of body.mesh.faces) {
    if (other === face || other.kind !== 'plane') continue;
    const on = unitVec(other.exact?.kind === 'plane' ? other.exact.n : other.normal);
    if (dot(on, n) > -0.999) continue;
    const oo: Vec3 = other.exact?.kind === 'plane' ? [other.exact.o[0], other.exact.o[1], other.exact.o[2]] : [other.centroid[0], other.centroid[1], other.centroid[2]];
    const sep = dot(sub(o, oo), n);
    if (sep > 1e-4 && (bestSep === null || sep < bestSep)) {
      bestSep = sep;
    }
  }
  const faceName = face.nativePlaneName ?? face.name.split('+')[0];
  return { body, face, faceName, detectedThickness: bestSep !== null ? Math.round(bestSep * 100) / 100 : null };
}

/**
 * Convert to Sheet Metal (#2612): attaches sheet-metal metadata (auto-detected thickness, bend radius, K-factor)
 * to a planar-plate solid body so Flange, Bend, Hem, Jog, Louver, Dimple, Perforate, and Flat Pattern unlock immediately.
 */
export const sheetConvertCommand: Command = {
  id: 'sheet-convert', label: 'Convert to sheet', icon: 'cad-sheet-convert', group: 'create', keywords: 'sheet metal convert solid plate thickness bend radius k-factor rule',
  hint: 'Convert a planar-plate solid into Sheet Metal (auto-detecting plate thickness) so Flange, Bend, Louver, Dimple, and Flat Pattern work on it',
  available: ctx => sheetConvertPick(ctx) ? ok : SHEET_CONVERT_NO_FACE,
  fields: () => SHEET_CONVERT_FIELDS,
  defaults: ctx => {
    const p = sheetConvertPick(ctx);
    const t = p?.body.sheet?.thickness ?? p?.detectedThickness ?? 1.5;
    return {
      r: p?.body.sheet?.bendRadius ?? Math.min(4, Math.max(0.5, Math.round(t * 2) / 2)),
      k: p?.body.sheet?.kFactor ?? 0.5,
    };
  },
  steps: ctx => {
    const p = sheetConvertPick(ctx);
    const tText = p?.detectedThickness !== null && p?.detectedThickness !== undefined ? ` (T = ${p.detectedThickness} mm)` : '';
    return [{ label: 'Face', text: p ? `${p.faceName}${tText}` : 'pick one planar skin face of a solid plate', done: !!p }];
  },
  build: (ctx, v) => {
    const p = sheetConvertPick(ctx);
    if (!p) throw refusal('SHEET_PICK', 'Pick one planar skin face of a solid plate to convert to sheet metal.');
    const bendRadius = Number(v.r), kFactor = Number(v.k);
    if (!(bendRadius > 0)) throw refusal('SHEET_VALUE', 'Give the sheet a bend radius above 0.');
    if (!(kFactor >= 0 && kFactor <= 1)) throw refusal('SHEET_VALUE', 'The K-factor lies from 0 to 1; 0.3–0.5 is usual.');
    const node: ModelNode = {
      kind: 'sheet-convert',
      parent: refOf(p.body),
      face: p.faceName,
      bendRadius,
      kFactor,
    };
    return withNode(ctx.doc, node);
  },
};

function sheetBendFacePick(ctx: Parameters<Command['available']>[0]) {
  if (ctx.selection.faces.length !== 1) return null;
  const sel = ctx.selection.faces[0];
  const body = ctx.bodies[sel.body];
  const face = body?.mesh.faces[sel.face];
  if (!body?.sheet || !face || (face.kind !== 'curved' && face.exact?.kind !== 'cylinder') || !face.name) return null;
  const rawName = face.name.split('+')[0];
  const axis: Vec3 = face.exact?.kind === 'cylinder'
    ? unitVec([face.exact.a[0], face.exact.a[1], face.exact.a[2]])
    : [0, 0, 1];
  return { body, face, faceName: rawName, axis };
}

/**
 * Stamped Sheet-Metal Bend Gusset (#2652): presses one or more triangular or flat-back stiffening gussets across a sheet-metal bend.
 */
export const sheetGussetCommand: Command = {
  id: 'sheet-gusset', label: 'Bend gusset', icon: 'cad-sheet-gusset', group: 'modify', keywords: 'sheet metal bend gusset rib stiffener reinforce stamp corner brace',
  hint: 'Stamp a triangular or flat-back stiffening gusset across a cylindrical sheet-metal bend',
  available: ctx => sheetBendFacePick(ctx) ? ok : SHEET_GUSSET_NO_BEND_FACE,
  fields: () => SHEET_GUSSET_FIELDS,
  defaults: () => SHEET_GUSSET_DEFAULTS,
  handles: (ctx, v): HandleSpec[] => {
    const p = sheetBendFacePick(ctx);
    if (!p) return [];
    const width = Number(v.width), leg1 = Number(v.leg1), offset = Number(v.offset ?? 0);
    if (![width, leg1, offset].every(Number.isFinite)) return [];
    const axis = p.axis;
    const baseC: Vec3 = [p.face.centroid[0], p.face.centroid[1], p.face.centroid[2]];
    const c = add(baseC, scale(axis, offset));
    const n = unitVec([p.face.normal[0], p.face.normal[1], p.face.normal[2]]);
    return [
      { key: 'offset', at: c, dir: axis, step: 1 },
      { key: 'width', at: add(c, scale(axis, width / 2)), dir: axis, scale: 2, min: 1, step: 0.5 },
      { key: 'leg1', at: add(c, scale(n, leg1 / 2)), dir: n, scale: 2, min: 2, step: 1 },
    ];
  },
  steps: ctx => {
    const p = sheetBendFacePick(ctx);
    return [{ label: 'Bend face', text: p ? p.faceName : 'pick one cylindrical bend face of a sheet body', done: !!p }];
  },
  build: (ctx, v) => {
    const p = sheetBendFacePick(ctx);
    if (!p) throw refusal('SHEET_PICK', 'Pick one cylindrical bend face of a sheet-metal body.');
    const width = Number(v.width), leg1 = Number(v.leg1), leg2 = Number(v.leg2 ?? leg1);
    const count = Math.round(Number(v.count ?? 1));
    const spacing = Number(v.spacing ?? width + 6);
    const offset = Number(v.offset ?? 0);
    if (!(width > 0.5 && leg1 > 0.5 && leg2 > 0.5)) {
      throw refusal('SHEET_VALUE', 'Give positive gusset width and leg lengths.');
    }
    const profile = v.profile === 'flat' ? 'flat' : 'triangular';
    const stamped = v.style !== 'solid';
    const node: ModelNode = {
      kind: 'sheet-gusset',
      parent: refOf(p.body),
      face: p.faceName,
      width,
      leg1,
      ...(Math.abs(leg2 - leg1) > 1e-6 ? { leg2 } : {}),
      profile,
      stamped,
      ...(count > 1 ? { count, spacing } : {}),
      ...(Math.abs(offset) > 1e-6 ? { offset } : {}),
    };
    return withNode(ctx.doc, node);
  },
};

function twoSelectedSketches(ctx: Parameters<Command['available']>[0]): [number, number] | null {
  const sks = ctx.selection.sketches ?? [];
  if (sks.length !== 2) return null;
  const a = sks[0], b = sks[1];
  if (a === b) return null;
  const na = ctx.doc.nodes[a], nb = ctx.doc.nodes[b];
  if (!na || !nb || (na.kind !== 'sketch' && na.kind !== 'driven-sketch') || (nb.kind !== 'sketch' && nb.kind !== 'driven-sketch')) return null;
  return [a, b];
}

/**
 * Sheet-Metal Lofted Flange (#2707): constant-thickness square-to-round / hopper / shroud transition
 * between two selected sketches or via built-in parametric transition presets.
 */
export const sheetLoftedFlangeCommand: Command = {
  id: 'sheet-lofted-flange', label: 'Lofted flange', icon: 'cad-sheet-lofted-flange', group: 'create',
  keywords: 'sheet metal lofted flange bend transition square to round hopper cone funnel shroud',
  hint: 'Build a constant-thickness sheet-metal transition (square-to-round, hopper, or between 2 sketches) with press-brake facets and optional seam gap',
  available: () => ok,
  fields: ctx => (twoSelectedSketches(ctx) ? SHEET_LOFTED_SKETCH_FIELDS : SHEET_LOFTED_PRESET_FIELDS),
  defaults: () => SHEET_LOFTED_DEFAULTS,
  handles: (ctx, v): HandleSpec[] => {
    if (twoSelectedSketches(ctx)) return [];
    const h = Number(v.height ?? 45), bw = Number(v.baseW ?? 60), td = Number(v.topD ?? 36);
    if (![h, bw, td].every(Number.isFinite)) return [];
    return [
      { key: 'height', at: [0, 0, h], dir: [0, 0, 1], min: 4, step: 2 },
      { key: 'baseW', at: [bw / 2, 0, 0], dir: [1, 0, 0], scale: 2, min: 8, step: 2 },
      { key: 'topD', at: [td / 2, 0, h], dir: [1, 0, 0], scale: 2, min: 6, step: 2 },
    ];
  },
  steps: (ctx, v) => {
    const pair = twoSelectedSketches(ctx);
    return pair
      ? [{ label: 'Profiles', text: `2 selected sketches (${v.forming === 'formed' ? 'formed' : 'press-brake bent'})`, done: true }]
      : [{ label: 'Transition', text: `${String(v.shape ?? 'square-to-round').replace(/-/g, ' ')} · H${v.height} · T${v.t} mm`, done: true }];
  },
  build: (ctx, v) => {
    const thickness = Number(v.t), bendRadius = Number(v.r), kFactor = Number(v.k ?? 0.44);
    const seamGap = Math.max(0, Number(v.seamGap ?? 0));
    const forming = v.forming === 'formed' ? 'formed' as const : 'bent' as const;
    const side = v.side === 'inside' || v.side === 'midplane' ? v.side : 'outside' as const;
    const facetsPerQuarter = forming === 'bent' ? Math.max(1, Math.min(12, Math.round(Number(v.facets ?? 3)))) : undefined;
    if (!(thickness > 0 && bendRadius >= 0 && kFactor >= 0 && kFactor <= 1)) {
      throw refusal('SHEET_VALUE', 'Give positive thickness, non-negative bend radius, and K-factor in [0, 1].');
    }
    const pair = twoSelectedSketches(ctx);
    let doc = ctx.doc;
    let sketchA: number, sketchB: number;
    if (pair) {
      [sketchA, sketchB] = pair;
    } else {
      const baseW = Number(v.baseW), baseD = Number(v.baseD ?? baseW), topD = Number(v.topD), height = Number(v.height);
      if (!(baseW >= 4 && baseD >= 4 && topD >= 4 && height >= 2)) {
        throw refusal('SHEET_VALUE', 'Give positive base size, top size, and transition height.');
      }
      const shape = String(v.shape ?? 'square-to-round');
      const skANode: ModelNode = shape === 'round-to-round'
        ? { kind: 'sketch', profile: 'circle', center: [0, 0], radius: baseW / 2, plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] } }
        : { kind: 'sketch', profile: 'rectangle', min: [-baseW / 2, -baseD / 2], max: [baseW / 2, baseD / 2], plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [1, 0, 0] } };
      const skBNode: ModelNode = shape === 'square-to-square'
        ? { kind: 'sketch', profile: 'rectangle', min: [-topD / 2, -topD / 2], max: [topD / 2, topD / 2], plane: { origin: [0, 0, height], normal: [0, 0, 1], xAxis: [1, 0, 0] } }
        : { kind: 'sketch', profile: 'circle', center: [0, 0], radius: topD / 2, plane: { origin: [0, 0, height], normal: [0, 0, 1], xAxis: [1, 0, 0] } };
      sketchA = doc.nodes.length;
      doc = withNode(doc, skANode);
      sketchB = doc.nodes.length;
      doc = withNode(doc, skBNode);
    }
    const node: ModelNode = {
      kind: 'sheet-lofted-flange',
      sketchA,
      sketchB,
      thickness,
      bendRadius,
      kFactor,
      forming,
      ...(facetsPerQuarter !== undefined ? { facetsPerQuarter } : {}),
      side,
      ...(seamGap > 0 ? { seamGap } : {}),
    };
    return withNode(doc, node);
  },
};

export const sheetCommands = [sheetPlateCommand, sheetProfileCommand, sheetConvertCommand, sheetFlangeCommand, sheetBendCommand, sheetHemCommand, sheetJogCommand, sheetPathFlangeCommand, sheetGussetCommand, sheetLoftedFlangeCommand, sheetBeadCommand, sheetLouverCommand, sheetBridgeLanceCommand, sheetExtrudedHoleCommand, sheetKnockoutCommand, sheetCardGuideCommand, sheetHalfShearCommand, sheetLanceTabCommand, sheetFlatCutCommand, sheetDimpleCommand, sheetPerforateCommand, sheetCornerReliefCommand];
