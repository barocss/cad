import { CadPartLimits } from '@barocss/cad';
import { splitPlaneProblem, splitPlaneText } from './splitPlaneInput';
import { validateConicRho } from './editFieldHelpers';
import { currentLinkedRevolveAxis, currentPocketSketch, resolveFitMeshSectionSketch } from '../engine/part';
import { resolveDrivenSketch } from '../sketch/driven';
// Editing a feature already in the part by dragging: the feature's own dimensions (the feature editor's
// fields, app/editFields.ts) as a command, with arrows in the viewport where they act. Selecting a body
// shows them; dragging one opens the edit with the usual preview, limits and Apply.
import { bandSurfaceEditCommand } from './bandSurfaceCommand';
import { blendSurfaceEditCommand } from './blendSurfaceCommand';
import { projectCurveEditCommand } from './projectCurveCommand';
import { surfaceEmbossEditCommand } from './surfaceEmbossCommand';
import { dropStaleMade, parentsOf, prefixDoc } from '../doc/graph';
import { featureLabel } from '../doc/labels';
import { dimNumber, type ModelNode, type SketchNode, type StudioDoc } from '../doc/types';
import { isShellKind, isShellNode } from '../engine/shellCornerPolicy';
import { toWorld } from '../sketch/plane';
import { refusal } from '../engine/refusal';
import { editFields, isSketchAnchoredCut } from './editFields';
import { planeOf, profileMiddle } from './profiles';
import { resolveSketchPlaneRef } from './resolveSketchPlaneRef';
import { replaceRange } from '../engine/featureDuplicate';
import { commands, type Command, type Ctx, type Field, type HandleSpec, type Selection, type Values } from './commands';
import type { BodyResult } from '../engine/evaluate';
import { closedFilletDisplayFace, closedFilletDragLimit } from '../engine/nativeFilletTorus';
import { bodyKeyFor, featureId, nodeIndexOf } from '../doc/ids';
import { refOf } from './bodyRef';
import { canonical } from '../util/revision';
import { boundsOf } from '../engine/bounds';
import { textEditCommand } from './textCommand';
import { cylindricalWrapEditCommand } from './cylindricalWrapCommand';
import { textReliefEditCommand } from './textReliefCommand';
import { linearSpanHandles } from './linearSpanHandles';
import { namedHoleEntry } from './holeEntry';
import { splitPlaneHandle } from './splitPlaneHandle';
import { holePatternEditProblem } from './holePatternInput';
import type { Vec3 as V3 } from '../doc/refTypes';

const ok = { ok: true as const };
const num = (v: unknown) => typeof v === 'number' ? v : NaN;

/** The nodes with the edit's values written into them (only the fields whose value changed). */
function edited(nodes: readonly ModelNode[], index: number, v: Values, params?: Record<string, number>): ModelNode[] {
  let out = [...nodes];
  for (const f of editFields(nodes, index, params)) {
    // End/axis changes belong to History's explicit draft controls, not a frozen drag HUD.
    if (!(f.key in v) || f.kind === 'toggle' || ((nodes[index]?.kind === 'hole' && f.key === 'end') || (nodes[index]?.kind === 'extrude' && f.key === 'cutDepthMode') || (nodes[index]?.kind === 'revolve' && (f.key === 'sketchAxis' || f.key === 'fixedAxisPosition')) || (nodes[index]?.kind === 'circular-pattern' && f.key === 'patternAxis') || (isShellKind(nodes[index]?.kind) && f.key === 'shellOpening') || (nodes[index]?.kind === 'fillet' && (f.key === 'filletSection' || f.key === 'filletRadiusMode')))) continue;
    if (f.kind === 'number') {
      const x = Number(v[f.key]);
      const unchangedStart = f.key === 'from' && isSketchAnchoredCut(nodes, index) && x === f.get(nodes);
      if (Number.isFinite(x) && !unchangedStart && x !== f.get(out)) out = f.set(out, x);
    }
    else if (String(v[f.key]) !== f.get(out)) out = f.set(out, String(v[f.key]));
  }
  return out;
}

/** Arrows for an extrude's profile and distance: width and depth (a rectangle), diameter (a circle), distance. */
function extrudeHandles(nodes: readonly ModelNode[], index: number, params: Readonly<Record<string, number>> = {}): HandleSpec[] {
  const e = nodes[index] as Extract<ModelNode, { kind: 'extrude' }>, raw = nodes[e.sketch];
  const sk = raw?.kind === 'driven-sketch' ? resolveDrivenSketch(raw, params) : raw as SketchNode | undefined;
  if (!sk || sk.kind !== 'sketch') return [];
  const plane = planeOf(sk), n = plane.normal, h = num(e.height), from = num(e.from ?? 0);
  if (!Number.isFinite(h)) return [];
  const at = (u: number, v: number, z: number): V3 => { const p = toWorld(plane, [u, v]); return [p[0] + n[0] * z, p[1] + n[1] * z, p[2] + n[2] * z]; };
  const x = plane.xAxis, y: V3 = [n[1] * x[2] - n[2] * x[1], n[2] * x[0] - n[0] * x[2], n[0] * x[1] - n[1] * x[0]];
  const cut = isSketchAnchoredCut(nodes, index);
  const top = cut ? -Math.abs(h) : from + h, mid = from + h / 2;
  const sign = cut ? -1 : Math.sign(h) || 1, scale = cut ? 1 : sign, out: HandleSpec[] = [];
  let c: [number, number] | null = null;
  if (sk.profile === 'rectangle') {
    const [x0, y0] = sk.min.map(num), [x1, y1] = sk.max.map(num);
    if ([x0, y0, x1, y1].every(Number.isFinite)) {
      out.push({ key: 'w', at: at(x1, (y0 + y1) / 2, mid), dir: [...x] as V3, min: 1 }, { key: 'd', at: at((x0 + x1) / 2, y1, mid), dir: y, min: 1 });
      c = [(x0 + x1) / 2, (y0 + y1) / 2];
    }
  } else if (sk.profile === 'circle') {
    const [cx, cy] = sk.center.map(num), r = num(sk.radius);
    if ([cx, cy, r].every(Number.isFinite)) { out.push({ key: 'dia', at: at(cx + r, cy, mid), dir: [...x] as V3, scale: 2, min: 0.5, step: 0.5 }); c = [cx, cy]; }
  } else {
    try {
      const m = profileMiddle(sk, params);
      if (Number.isFinite(m[0]) && Number.isFinite(m[1])) c = m;
    } catch { /* fall through */ }
  }
  if (c) {
    out.push({ key: 'h', at: at(c[0], c[1], top), dir: [n[0] * sign, n[1] * sign, n[2] * sign], scale, min: scale > 0 ? 0.1 : -Infinity, ...(scale < 0 ? { max: -0.1 } : {}) });
    if (e.cutDepth !== 'through') {
      out.push({ key: 'draft', at: at(c[0], c[1], top), dir: [...x] as V3, scale: 1, min: -60, max: 60, step: 1, unit: '°' });
    }
  }
  return out;
}

function thinExtrudeHandles(nodes: readonly ModelNode[], index: number, params: Readonly<Record<string, number>> = {}): HandleSpec[] {
  const e = nodes[index] as Extract<ModelNode, { kind: 'thin-extrude' }>;
  if ((e.extent ?? 'blind') === 'to-object' || e.sketch === undefined) return [];
  const sk = nodes[e.sketch];
  if (!sk || sk.kind !== 'sketch') return [];
  const plane = planeOf(sk), n = plane.normal;
  const h = num(e.height ?? 10), from = num(e.from ?? 0);
  if (!Number.isFinite(h)) return [];
  const mid = profileMiddle(sk, params);
  const p = toWorld(plane, mid);
  const tip = from + ((e.extent ?? 'blind') === 'symmetric' ? 0.5 * h : h);
  const sign = h >= 0 ? 1 : -1;
  const out: HandleSpec[] = [{ key: 'h', at: [p[0] + n[0] * tip, p[1] + n[1] * tip, p[2] + n[2] * tip], dir: [n[0] * sign, n[1] * sign, n[2] * sign], min: 0.1 }];
  if (e.extent === 'two-sided') {
    const h2 = num(e.height2 ?? 0);
    if (Number.isFinite(h2)) {
      const tip2 = from - h2;
      out.push({ key: 'height2', at: [p[0] + n[0] * tip2, p[1] + n[1] * tip2, p[2] + n[2] * tip2], dir: [-n[0], -n[1], -n[2]], min: 0 });
    }
  }
  return out;
}

/** The box round the bodies feature `index` made (a split's two halves together). */
function madeBounds(ctx: Ctx, index: number): { min: V3; max: V3 } | null {
  const key = bodyKeyFor(ctx.doc.nodes, index), own = ctx.bodies.filter(b => b.key === key || b.key.startsWith(`${key}_`));
  if (!own.length) return null;
  return boundsOf(own);
}
/** A split's plane (an arrow along its normal, kept inside the body) and a row's spacing and count. */
function placedHandles(ctx: Ctx, nodes: readonly ModelNode[], index: number): HandleSpec[] {
  const n = nodes[index], was = ctx.doc.nodes[index];
  if (n.kind === 'split' && ctx.splitSourceBounds?.doc === ctx.doc && ctx.splitSourceBounds.index === index
    && ctx.splitSourceBounds.isCurrent()) {
    const box = ctx.splitSourceBounds.bounds;
    if (box.min.every((value, i) => Number.isFinite(value) && Number.isFinite(box.max[i]) && value <= box.max[i])) {
      const normal: V3 = n.normal ?? [n.axis === 'x' ? 1 : 0, n.axis === 'y' ? 1 : 0, n.axis === 'z' ? 1 : 0];
      const at = dimNumber(n.at, ctx.doc.parameters);
      return splitPlaneHandle(box, normal, at);
    }
  }
  if (n.kind === 'split' && n.normal) {
    const sides = ctx.bodies.filter(body => body.ref?.node === index);
    if (sides.length !== 2 || !sides.some(body => body.ref?.side === 'negative')
      || !sides.some(body => body.ref?.side === 'positive')) return [];
    const at = dimNumber(n.at, ctx.doc.parameters);
    return splitPlaneHandle(boundsOf(sides), n.normal, at);
  }
  const box = madeBounds(ctx, index); if (!box) return [];
  if (n.kind === 'split') {
    const k = 'xyz'.indexOf(n.axis), at = [0, 1, 2].map(i => (box.min[i] + box.max[i]) / 2) as V3, dir: V3 = [0, 0, 0]; dir[k] = 1; at[k] = num(n.at);
    return [{ key: 'at', at, dir, min: Math.ceil((box.min[k] + 0.5) * 2) / 2, max: Math.floor((box.max[k] - 0.5) * 2) / 2, step: 0.5 }];
  }
  if (n.kind === 'linear-span-pattern' && was?.kind === 'linear-span-pattern') {
    if (n.axis !== was.axis) return [];
    const k = 'xyz'.indexOf(n.axis), seedMax: V3 = [...box.max];
    seedMax[k] -= was.span;
    if (seedMax[k] <= box.min[k]) return [];
    return linearSpanHandles({ min: box.min, max: seedMax }, n.axis, n.span, n.count);
  }
  if (n.kind !== 'linear-pattern' || was?.kind !== 'linear-pattern') return [];
  // The first copy's extent: the row's, less the spacing of the copies after it (as it stands now).
  const k = 'xyz'.indexOf(n.axis), s0 = num(was.spacing), n0 = was.count, len = box.max[k] - box.min[k] - Math.abs(s0) * (n0 - 1);
  if (was.axis !== n.axis || !(len > 0)) return [];
  const s = num(n.spacing), count = n.count, c = [0, 1, 2].map(i => (box.min[i] + box.max[i]) / 2) as V3, dir: V3 = [0, 0, 0]; dir[k] = 1;
  const at = (d: number): V3 => { const p = [...c] as V3; p[k] = d; return p; };
  const signed = n.result === 'separate';
  const seedMin = s0 < 0 ? box.max[k] - len : box.min[k], seedMax = seedMin + len;
  const handles: HandleSpec[] = [{ key: 'spacing', at: at(seedMin + len / 2 + s), dir, ...(signed ? {} : { min: 1 }) }];
  if (!(signed && s === 0)) {
    const countDir: V3 = [...dir];
    const countEnd = signed && s < 0 ? seedMin : seedMax;
    if (signed && s < 0) countDir[k] = -1;
    const interval = signed ? Math.abs(s) : Math.max(1, s);
    handles.push({ key: 'count', at: at(countEnd + s * (count - 1)), dir: countDir, scale: 1 / interval, min: 2, max: 24, unit: '' });
  }
  return handles;
}
/** A revolve's angle: an arc about its axis from the profile's middle (one-side, symmetric, or two-sided). */
function revolveHandles(nodes: readonly ModelNode[], index: number, params?: Readonly<Record<string, number>>): HandleSpec[] {
  const r = nodes[index] as Extract<ModelNode, { kind: 'revolve' }>, raw = nodes[r.sketch];
  const sk = raw?.kind === 'driven-sketch' ? resolveDrivenSketch(raw, params ?? {}) : raw as SketchNode | undefined;
  if (!sk || sk.kind !== 'sketch') return [];
  const plane = planeOf(sk), o: [number, number] = r.origin ? [num(r.origin[0]), num(r.origin[1])] : [0, 0];
  const d0: [number, number] = r.dir ?? (r.axis === 'x' ? [1, 0] : [0, 1]), l = Math.hypot(d0[0], d0[1]) || 1, d: [number, number] = [d0[0] / l, d0[1] / l];
  let m: [number, number]; try { m = profileMiddle(sk, params); } catch { return []; }
  const t = (m[0] - o[0]) * d[0] + (m[1] - o[1]) * d[1], foot: [number, number] = [o[0] + d[0] * t, o[1] + d[1] * t];
  const centre = toWorld(plane, foot), from = toWorld(plane, m), tip = toWorld(plane, [foot[0] + d[0], foot[1] + d[1]]), axis: V3 = [tip[0] - centre[0], tip[1] - centre[1], tip[2] - centre[2]];
  if (Math.hypot(from[0] - centre[0], from[1] - centre[1], from[2] - centre[2]) < 1e-6) return [];
  const rx = from[0] - centre[0], ry = from[1] - centre[1], rz = from[2] - centre[2];
  const cx = axis[1] * rz - axis[2] * ry, cy = axis[2] * rx - axis[0] * rz, cz = axis[0] * ry - axis[1] * rx;
  const sweepAxis: V3 = cx * plane.normal[0] + cy * plane.normal[1] + cz * plane.normal[2] >= 0 ? axis : [-axis[0], -axis[1], -axis[2]];
  const axisOffsetHandle = (): HandleSpec[] => {
    if (r.axisRef || r.dir) return [];
    const offset2D: [number, number] = r.axis === 'x' ? [0, 1] : [1, 0];
    const offTip = toWorld(plane, [foot[0] + offset2D[0], foot[1] + offset2D[1]]);
    const offDir: V3 = [offTip[0] - centre[0], offTip[1] - centre[1], offTip[2] - centre[2]];
    const ol = Math.hypot(offDir[0], offDir[1], offDir[2]);
    if (!(ol > 1e-6)) return [];
    return [{ key: 'axisOffset', at: centre, dir: [offDir[0] / ol, offDir[1] / ol, offDir[2] / ol], step: 1 }];
  };
  if (r.direction === 'symmetric') {
    const al = Math.hypot(sweepAxis[0], sweepAxis[1], sweepAxis[2]) || 1;
    const kx = sweepAxis[0] / al, ky = sweepAxis[1] / al, kz = sweepAxis[2] / al;
    const a = (-(r.angle ?? 360) / 2) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), dotK = rx * kx + ry * ky + rz * kz;
    const symFrom: V3 = [
      centre[0] + rx * c + (ky * rz - kz * ry) * s + kx * dotK * (1 - c),
      centre[1] + ry * c + (kz * rx - kx * rz) * s + ky * dotK * (1 - c),
      centre[2] + rz * c + (kx * ry - ky * rx) * s + kz * dotK * (1 - c),
    ];
    return [{ key: 'deg', at: symFrom, dir: sweepAxis, scale: 2, min: 1, max: 360, step: 15, arc: { centre, axis: sweepAxis, from: symFrom } }, ...axisOffsetHandle()];
  }
  if (r.direction === 'two-sided') {
    const oppAxis: V3 = [-sweepAxis[0], -sweepAxis[1], -sweepAxis[2]];
    const a2 = r.angle2 ?? 60;
    return [
      { key: 'deg', at: from, dir: sweepAxis, min: 1, max: Math.max(1, 360 - a2), step: 15, arc: { centre, axis: sweepAxis, from } },
      { key: 'deg2', at: from, dir: oppAxis, min: 1, max: Math.max(1, 360 - (r.angle ?? 360)), step: 15, arc: { centre, axis: oppAxis, from } },
      ...axisOffsetHandle(),
    ];
  }
  return [{ key: 'deg', at: from, dir: axis, min: 1, max: 360, step: 15, arc: { centre, axis, from } }, ...axisOffsetHandle()];
}

/** A hole's centre (a puck on its face) and diameter (an arrow at the rim), where it goes in. */
function holeHandles(ctx: Ctx, nodes: readonly ModelNode[], index: number): HandleSpec[] {
  const h = nodes[index] as Extract<ModelNode, { kind: 'hole' }>;
  const c = h.center.map(num), r = num(h.radius);
  if (![...c, r].every(Number.isFinite)) return [];
  if (h.plane) {
    const p = h.plane;
    const nLen = Math.hypot(p.normal[0], p.normal[1], p.normal[2]) || 1;
    const xLen = Math.hypot(p.xAxis[0], p.xAxis[1], p.xAxis[2]) || 1;
    const n: V3 = [p.normal[0] / nLen, p.normal[1] / nLen, p.normal[2] / nLen];
    const u: V3 = [p.xAxis[0] / xLen, p.xAxis[1] / xLen, p.xAxis[2] / xLen];
    const vRaw: V3 = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
    const vLen = Math.hypot(vRaw[0], vRaw[1], vRaw[2]) || 1;
    const v: V3 = [vRaw[0] / vLen, vRaw[1] / vLen, vRaw[2] / vLen];
    const pt = (cu: number, cv: number, depthOff = 0): V3 => [
      p.origin[0] + u[0] * cu + v[0] * cv - n[0] * depthOff,
      p.origin[1] + u[1] * cu + v[1] * cv - n[1] * depthOff,
      p.origin[2] + u[2] * cu + v[2] * cv - n[2] * depthOff,
    ];
    const out: HandleSpec[] = [
      { key: 'c0', at: pt(c[0], c[1]), dir: u, pair: { key: 'c1', dir: v } },
      { key: 'dia', at: pt(c[0] + r, c[1]), dir: u, scale: 2, min: 0.5, step: 0.5 },
    ];
    if (h.depth !== undefined) {
      const depth = num(h.depth);
      if (Number.isFinite(depth)) {
        out.push({ key: 'depth', at: pt(c[0], c[1], depth), dir: [-n[0], -n[1], -n[2]], min: 0.5, step: 0.5 });
      }
    }
    if (h.counterbore !== undefined) {
      const cbDia = num(h.counterbore.diameter), cbDepth = num(h.counterbore.depth);
      if (Number.isFinite(cbDia) && cbDia > 0) {
        out.push({ key: 'cbDia', at: pt(c[0] - cbDia / 2, c[1]), dir: [-u[0], -u[1], -u[2]], scale: 2, min: 1, step: 0.5 });
      }
      if (Number.isFinite(cbDepth) && cbDepth > 0) {
        const off = Number.isFinite(cbDia) ? -(cbDia + 2 * r) / 4 : -r;
        out.push({ key: 'cbDepth', at: pt(c[0] + off, c[1], cbDepth), dir: [-n[0], -n[1], -n[2]], min: 0.5, step: 0.5 });
      }
    }
    if (h.countersink !== undefined && Number.isFinite(h.countersink) && h.countersink > 0) {
      out.push({ key: 'csk', at: pt(c[0] - h.countersink / 2, c[1]), dir: [-u[0], -u[1], -u[2]], scale: 2, min: 1, step: 0.5 });
    }
    return out;
  }
  const axis = h.axis ?? 'z', k = 'xyz'.indexOf(axis);
  const [a, b] = ({ z: [0, 1], x: [1, 2], y: [0, 2] } as const)[axis];
  const entry = h.face ? namedHoleEntry(ctx.doc, index) : undefined;
  if (h.face && !h.side && !entry) return [];
  const side = h.side ?? entry?.side ?? 'max';
  let level = entry?.coordinate ?? (side === 'min' ? Infinity : -Infinity);
  if (!entry) {
    const key = bodyKeyFor(nodes, index);
    const mesh = ctx.bodies.find(x => x.key === key || x.key.startsWith(`${key}_`))?.mesh; if (!mesh) return [];
    const fid = `${featureId(nodes, index)}.`, own = new Set(mesh.faces.flatMap(f => f.name.split('+').some(s => s.startsWith(fid)) ? [f.index] : []));
    for (let v = 0; v < mesh.faceOfVertex.length; v++) if (own.has(mesh.faceOfVertex[v])) level = side === 'min' ? Math.min(level, mesh.positions[v * 3 + k]) : Math.max(level, mesh.positions[v * 3 + k]);
  }
  if (!Number.isFinite(level)) return [];
  const point = (u: number, w: number): V3 => { const p: V3 = [0, 0, 0]; p[a] = u; p[b] = w; p[k] = level; return p; };
  const unit = (i: number): V3 => { const d: V3 = [0, 0, 0]; d[i] = 1; return d; };
  const negUnit = (i: number): V3 => { const d: V3 = [0, 0, 0]; d[i] = -1; return d; };
  const inward = side === 'min' ? 1 : -1;
  const down: V3 = [0, 0, 0]; down[k] = inward;
  const out: HandleSpec[] = [{ key: 'c0', at: point(c[0], c[1]), dir: unit(a), pair: { key: 'c1', dir: unit(b) } }, { key: 'dia', at: point(c[0] + r, c[1]), dir: unit(a), scale: 2, min: 0.5, step: 0.5 }];
  // A blind hole's depth: an arrow down the bore from where it goes in; deeper is further in.
  if (h.depth !== undefined) {
    const depth = num(h.depth), was = ctx.doc.nodes[index], d0 = was?.kind === 'hole' ? num(was.depth ?? NaN) : NaN;
    // (The bore's end now is the start level plus the depth it has; the arrow sits at the depth being dragged.)
    if (Number.isFinite(depth + d0)) { const p = point(c[0], c[1]); p[k] = level + inward * depth; out.push({ key: 'depth', at: p, dir: down, min: 0.5, step: 0.5 }); }
  }
  if (h.counterbore !== undefined) {
    const cbDia = num(h.counterbore.diameter), cbDepth = num(h.counterbore.depth);
    if (Number.isFinite(cbDia) && cbDia > 0) {
      out.push({ key: 'cbDia', at: point(c[0] - cbDia / 2, c[1]), dir: negUnit(a), scale: 2, min: 1, step: 0.5 });
    }
    if (Number.isFinite(cbDepth) && cbDepth > 0) {
      const p = point(c[0] - (Number.isFinite(cbDia) ? (cbDia + 2 * r) / 4 : r), c[1]);
      p[k] = level + inward * cbDepth;
      out.push({ key: 'cbDepth', at: p, dir: down, min: 0.5, step: 0.5 });
    }
  }
  if (h.countersink !== undefined && Number.isFinite(h.countersink) && h.countersink > 0) {
    out.push({ key: 'csk', at: point(c[0] - h.countersink / 2, c[1]), dir: negUnit(a), scale: 2, min: 1, step: 0.5 });
  }
  return out;
}

const orderIndependentPrimitives = new Set(['box', 'cylinder', 'sphere', 'cone', 'torus', 'tube', 'wedge', 'prism']);

/**
 * A shape made by a shape command (its solid remembers the command and values): that command again, on
 * those values, rebuilding its sketch and solid in place — with all its arrows and its puck. Null when the
 * nodes were changed since (by the feature editor), so its values no longer describe them.
 */
function shapeEdit(index: number, nodes: readonly ModelNode[], rows: Pick<StudioDoc, 'fastenerSizes'> & Partial<Pick<StudioDoc, 'parameters'>>): Command | null {
  const node = nodes[index], solid = node && (node.kind === 'extrude' || node.kind === 'revolve' || node.kind === 'union' || node.kind === 'rotate' || node.kind === 'thread') ? node : null, made = solid?.made;
  const cmd = made && commands.find(c => c.id === made.command), n = made?.nodes ?? 2, start = index - n + 1;
  if (!solid || !made || !cmd?.build || start < 0) return null;
  if (n === 2 && (solid.kind === 'union' || solid.kind === 'rotate' || solid.kind === 'thread' || solid.sketch !== index - 1 || nodes[index - 1]?.kind !== 'sketch')) return null;
  // (Rebuilt in place; a different number of steps — a bolt made a nut — renumbers what follows.)
  const rebuild = (ctx: Ctx, v: Values) => replaceRange(ctx.doc, start, n, cmd.build!({ ...ctx, doc: { ...ctx.doc, nodes: ctx.doc.nodes.slice(0, start) } }, v).nodes.slice(start));
  // (The probe has the document's fastener sizes, O7: a fastener rebuilds from its size's row.)
  const probe: Ctx = { doc: { nodes: [...nodes], ...(rows.fastenerSizes ? { fastenerSizes: rows.fastenerSizes } : {}) } as Ctx['doc'], bodies: [], selection: { faces: [], edges: [], bodies: [] } };
  try {
    // holeD is fit evidence, never a geometry input. Legacy mismatches can still open for repair;
    // only this recognition probe omits that evidence, not the returned edit/build command.
    const replayHole = made.command === 'fastener' && Object.hasOwn(made.values, 'holeD');
    const replay = rebuild(probe, replayHole ? { ...made.values, holeD: 0 } : made.values).nodes.slice(start, index + 1);
    if (replayHole) {
      const top = replay[replay.length - 1];
      if (!top || !('made' in top) || top.made?.command !== 'fastener') return null;
      replay[replay.length - 1] = { ...top, made: { ...top.made, values: { ...top.made.values, holeD: made.values.holeD } } };
    }
    // A native primitive can reorder JSON object keys without changing the recipe.
    // Canonical equality still requires exact field values and preserves array order.
    const serialize = orderIndependentPrimitives.has(made.command) ? canonical : JSON.stringify;
    if (serialize(replay) !== serialize(nodes.slice(start, index + 1))) return null;
  } catch { return null; }
  const steps = made.command === 'fastener' && cmd.steps
    ? (ctx: Ctx, values: Values) => cmd.steps!(ctx, values).map(step => step.label === 'Hole'
      ? { ...step, label: 'Saved hole', done: false, text: `${step.text}. Snapshot only, not linked to the current hole. If the hole moved, update Axis at X/Y and Seat at Z.` }
      : step)
    : cmd.steps;
  return { ...cmd, id: 'edit', label: `Edit ${cmd.label}`, group: 'modify', available: () => ok, defaults: () => ({ ...made.values }), build: rebuild, place: undefined, steps };
}

/** A History row belongs to one complete, exactly replayable saved Fastener group, or none. */
export function fastenerHistoryEdit(index: number, nodes: readonly ModelNode[], rows: Pick<StudioDoc, 'fastenerSizes'> & Partial<Pick<StudioDoc, 'parameters'>> = {}): { command: Command; ownerIndex: number; startIndex: number } | null {
  if (!Number.isInteger(index) || index < 0 || index >= nodes.length) return null;
  const owners: { ownerIndex: number; startIndex: number }[] = [];
  for (const [ownerIndex, node] of nodes.entries()) {
    if (!('made' in node) || node.made?.command !== 'fastener') continue;
    const count = node.made.nodes ?? 2, startIndex = ownerIndex - count + 1;
    if (!Number.isInteger(count) || count < 1 || startIndex < 0) {
      // A malformed owner cannot establish where its group starts.
      if (ownerIndex >= index) return null;
      continue;
    }
    if (index >= startIndex && index <= ownerIndex) owners.push({ ownerIndex, startIndex });
  }
  if (owners.length !== 1) return null;
  const { ownerIndex, startIndex } = owners[0];
  // No nested or overlapping command may also claim any member of this group.
  for (const [at, node] of nodes.entries()) {
    if (at === ownerIndex || !('made' in node) || !node.made) continue;
    const count = node.made.nodes ?? 2, start = at - count + 1;
    if (at >= startIndex && at <= ownerIndex) return null;
    if (Number.isInteger(count) && count > 0 && start <= ownerIndex && at >= startIndex) return null;
  }
  const edit = shapeEdit(ownerIndex, nodes, rows);
  if (!edit?.build) return null;
  const owns = (ctx: Ctx) => ctx.doc.nodes.length === nodes.length && nodes.every((node, i) => ctx.doc.nodes[i] === node)
    && ctx.doc.fastenerSizes === rows.fastenerSizes;
  const command: Command = { ...edit,
    fields: edit.fields && ((ctx, values) => edit.fields!(ctx, values).filter(field => field.key !== 'insert')),
    available: ctx => owns(ctx) ? edit.available(ctx) : FASTENER_SOURCE_CHANGED,
    build: (ctx, values) => {
      if (!owns(ctx)) throw refusal('VALUE', 'The saved fastener source changed. Open its History again.');
      if (values.insert === 'instance') throw refusal('VALUE', 'Edit this saved fastener in its current part. Inserting an assembly instance is a separate command.');
      return edit.build!(ctx, values);
    } };
  return { command, ownerIndex, startIndex };
}

const FASTENER_SOURCE_CHANGED = { ok: false as const, reason: 'The saved fastener source changed. Open its History again.' };
const primitiveMinima = { box: { w: 1, d: 1, h: 1 }, cylinder: { r: 0.5, h: 1 } };

function isEditablePrimitive(nodes: readonly ModelNode[], sketchIndex: number, command: keyof typeof primitiveMinima): boolean {
  const extrusion = nodes[sketchIndex + 1];
  if (extrusion?.kind !== 'extrude' || extrusion.made?.command !== command || (extrusion.made.nodes ?? 2) !== 2) return false;
  const values = extrusion.made.values;
  if (!values || (values.up !== undefined && values.up !== '+z')) return false;
  const minima: Readonly<Record<string, number>> = primitiveMinima[command];
  for (const key of [...Object.keys(minima), 'x', 'y', 'z']) {
    const value = values[key];
    if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return false;
    const n = Number(value);
    if (!Number.isFinite(n) || n < (minima[key] ?? -Infinity)) return false;
  }
  return shapeEdit(sketchIndex + 1, nodes, {}) !== null;
}

/** Check that Studio can rebuild these two authored nodes through the standard Box command. */
export function isEditableBox(nodes: readonly ModelNode[], sketchIndex: number): boolean {
  return isEditablePrimitive(nodes, sketchIndex, 'box');
}

/** Check that Studio can rebuild these two authored nodes through the standard Cylinder command. */
export function isEditableCylinder(nodes: readonly ModelNode[], sketchIndex: number): boolean {
  return isEditablePrimitive(nodes, sketchIndex, 'cylinder');
}

/** Retain the Box command after changing the extents of its original sketch. */
export function updateBoxFootprint(before: readonly ModelNode[], after: ModelNode[], index: number): ModelNode[] {
  const original = before[index], sketch = after[index], extrusion = before[index + 1];
  if (original?.kind !== 'sketch' || original.profile !== 'rectangle' || sketch?.kind !== 'sketch' || sketch.profile !== 'rectangle'
      || extrusion?.kind !== 'extrude' || extrusion.made?.command !== 'box' || after[index + 1] !== extrusion
      || !Array.isArray(sketch.min) || !Array.isArray(sketch.max) || sketch.max.length !== 2
      || (sketch.max[0] === original.max[0] && sketch.max[1] === original.max[1])
      || canonical({ ...sketch, max: original.max }) !== canonical(original)
      || !isEditableBox(before, index)) return after;
  const [x, y] = sketch.min, [maxX, maxY] = sketch.max;
  if (typeof x !== 'number' || typeof y !== 'number' || typeof maxX !== 'number' || typeof maxY !== 'number') return after;
  // A 1 mm input can subtract to slightly less than 1 mm at a decimal origin.
  const { made } = extrusion;
  const w = maxX === original.max[0] ? made.values.w : Math.max(1, maxX - x);
  const d = maxY === original.max[1] ? made.values.d : Math.max(1, maxY - y);
  if (x + Number(w) !== maxX || y + Number(d) !== maxY) return after;
  const next = [...after];
  next[index] = { ...original, max: sketch.max };
  next[index + 1] = { ...extrusion, made: { ...made, values: { ...made.values, w, d } } };
  return isEditableBox(next, index) ? next : after;
}

/** The edit of feature `index`, or null when it has no dimension to drag; `rows`: the document's (a fastener's sizes, O7). */
export function editCommand(index: number, nodes: readonly ModelNode[], rows: Pick<StudioDoc, 'fastenerSizes'> & Partial<Pick<StudioDoc, 'parameters'>> = {}): Command | null {
  const node = nodes[index]; if (!node) return null;
  if (node.kind === 'text') return textEditCommand(index, node);
  if (node.kind === 'cylindrical-wrap') return cylindricalWrapEditCommand(index, node);
  if (node.kind === 'band-surface') return bandSurfaceEditCommand(index, node);
  if (node.kind === 'blend-surface') return blendSurfaceEditCommand(index, node);
  if (node.kind === 'project-curve') return projectCurveEditCommand(index, node);
  if (node.kind === 'surface-emboss') return surfaceEmbossEditCommand(index, node);
  if (node.kind === 'text-relief') return textReliefEditCommand(index, node);
  const shape = shapeEdit(index, nodes, rows); if (shape) return shape;
  const fields = editFields(nodes, index, rows.parameters).filter(f => f.kind !== 'toggle' && !(node.kind === 'hole' && f.key === 'end') && !(node.kind === 'extrude' && f.key === 'cutDepthMode') && !(node.kind === 'revolve' && (f.key === 'sketchAxis' || f.key === 'fixedAxisPosition')) && !(node.kind === 'circular-pattern' && f.key === 'patternAxis') && !(isShellKind(node.kind) && f.key === 'shellOpening') && !(node.kind === 'fillet' && (f.key === 'filletSection' || f.key === 'filletRadiusMode')) && !(f.kind === 'number' && Number.isNaN(f.get(nodes))));
  if (!fields.length) return null;
  return {
    id: 'edit', label: node.kind === 'split' ? 'Edit Split' : `Edit ${featureLabel(node, index, nodes)}`, icon: 'edit', group: 'modify', hint: 'Change this feature',
    available: () => ok,
    fields: (): Field[] => fields.map(f => {
      if (f.kind === 'choice') return { key: f.key, label: f.label, kind: 'choice' as const, options: f.options };
      if (f.kind !== 'number') return { key: f.key, label: f.label, kind: 'number' as const };
      const isCount = Boolean(f.integerRange) || (!f.unit && /(?:^count\d*$|Count$|PerSide$|^teeth$|^starts$|^z$|^n$)/.test(f.key));
      const kind: 'deg' | 'mm' | 'count' | 'number' =
        f.unit === '°' ? 'deg' : f.unit === 'mm' ? 'mm' : isCount ? 'count' : 'number';
      return {
        key: f.key,
        label: f.label,
        kind,
        ...(f.integerRange ? { min: f.integerRange.min, max: f.integerRange.max, step: 1 } : isCount ? { min: 1, step: 1 } : {}),
      };
    }),
    defaults: (ctx: Ctx) => Object.fromEntries(fields.map(f => [f.key, f.get(ctx.doc.nodes) as number | string])),
    ...(node.kind === 'split' ? { steps: (ctx: Ctx, v: Values) => {
      const current = edited(ctx.doc.nodes, index, v, ctx.doc.parameters)[index];
      if (current.kind !== 'split' || splitPlaneProblem(current)) return [];
      const at = dimNumber(current.at, ctx.doc.parameters);
      return Number.isFinite(at) ? [{ label: 'Plane', text: `${current.normal ? splitPlaneText(current.normal) : current.axis.toUpperCase()} = ${at}`, done: true }] : [];
    } } : {}),
    build: (ctx, v) => {
      if (isSketchAnchoredCut(ctx.doc.nodes, index) && 'h' in v && (!Number.isFinite(Number(v.h)) || Number(v.h) <= 0))
        throw refusal('VALUE', 'Cut Distance must be greater than 0 mm.');
      if (ctx.doc.nodes[index]?.kind === 'fillet') {
        for (const rk of Object.keys(v)) {
          if (rk === 'r' || rk === 'stationRadius' || rk === 'station2Radius' || /^r\d+$/.test(rk)) {
            const rv = Number(v[rk]);
            if (!Number.isFinite(rv) || rv <= 0 || rv > CadPartLimits.length)
              throw refusal('VALUE', 'Fillet radius must be a finite number greater than 0 mm and within model limits.');
          }
        }
        for (const pk of ['stationAt', 'station2At'] as const) {
          if (pk in v) {
            const pv = Number(v[pk]);
            if (!Number.isFinite(pv) || pv <= 0 || pv >= 100)
              throw refusal('VALUE', 'Interior station position must be strictly between 0% and 100%.');
          }
        }
        if ('rho' in v) {
          const rhoCheck = validateConicRho(Number(v.rho));
          if (!rhoCheck.ok) throw refusal('VALUE', `[${rhoCheck.code}] ${rhoCheck.reason}`);
        }
        if ('tension' in v) {
          const tv = Number(v.tension);
          if (!Number.isFinite(tv) || !(tv > 0 && tv < 1))
            throw refusal('VALUE', 'G2 section tension must be a finite number strictly between 0 and 1.');
        }
      }
      const next = edited(ctx.doc.nodes, index, v, ctx.doc.parameters);
      const splitProblem = splitPlaneProblem(next[index]);
      if (splitProblem) throw refusal('SPLIT_PLANE', splitProblem);
      const holeProblem = holePatternEditProblem(ctx.doc.nodes[index], next[index], ctx.doc.parameters);
      if (holeProblem) throw refusal('HOLE_PATTERN', holeProblem);
      const result = { ...ctx.doc, nodes: dropStaleMade(ctx.doc.nodes, next) };
      const before = ctx.doc.nodes[index], after = result.nodes[index];
      const outputsChanged = (before?.kind === 'split' && after?.kind === 'split' && before.outputSide !== after.outputSide)
        || ((before?.kind === 'linear-pattern' || before?.kind === 'curve-body-pattern')
          && after?.kind === before.kind
          && (before.result !== after.result || (after.result === 'separate' && before.count !== after.count)));
      return outputsChanged ? prefixDoc(result, result.nodes.length) : result;
    },
    handles: (ctx, v) => {
      const now = edited(ctx.doc.nodes, index, v, ctx.doc.parameters), n = now[index];
      if (splitPlaneProblem(n)) return [];
      if (n.kind === 'extrude' || n.kind === 'revolve' || n.kind === 'thin-extrude') {
        const skIndex = n.sketch;
        if (skIndex !== undefined) {
          const raw = now[skIndex];
          if (raw?.kind === 'fit-mesh-section') {
            try { now[skIndex] = resolveFitMeshSectionSketch(ctx.doc, skIndex); }
            catch { return []; }
          } else if (raw?.kind === 'sketch' && raw.pocketFloor) {
            try { now[skIndex] = { ...raw, plane: currentPocketSketch(ctx.doc, skIndex).plane }; }
            catch { return []; }
          } else if (raw?.kind === 'sketch' && raw.planeRef !== undefined && !raw.plane) {
            now[skIndex] = resolveSketchPlaneRef(ctx.doc, raw);
          }
        }
      }
      if (n.kind === 'extrude') return extrudeHandles(now, index, ctx.doc.parameters);
      if (n.kind === 'thin-extrude') return thinExtrudeHandles(now, index, ctx.doc.parameters);
      if (n.kind === 'hole') return holeHandles(ctx, now, index);
      if (n.kind === 'split' || n.kind === 'linear-pattern' || n.kind === 'linear-span-pattern') return placedHandles(ctx, now, index);
      if (n.kind === 'revolve') {
        if (n.axisRef) {
          try { now[index] = { ...n, ...currentLinkedRevolveAxis(ctx.doc, index) }; }
          catch { return []; }
        }
        return revolveHandles(now, index, ctx.doc.parameters);
      }
      // A shell's wall: on its largest inside face, into the hollow; further in is thicker.
      if (isShellNode(n)) {
        const was = ctx.doc.nodes[index], t0 = isShellNode(was) ? num(was.thickness) : NaN, t = num(n.thickness);
        const body = ctx.bodies.find(b => b.key === bodyKeyFor(now, index)), fid = `${featureId(now, index)}.`, inner = body?.mesh.faces.filter(f => f.kind === 'plane' && f.name.split('+').some(s => s.startsWith(fid))).sort((a, b) => b.area - a.area)[0];
        if (!inner || !Number.isFinite(t0 + t)) return [];
        const m = inner.normal, at = [0, 1, 2].map(k => inner.centroid[k] + m[k] * (t - t0)) as V3;
        return [{ key: 't', at, dir: [...m] as V3, min: 0.1, step: 0.5 }];
      }
      // A fillet or chamfer: on its round (or cut) face, out of the body; out is larger.
      if (n.kind === 'fillet' || n.kind === 'chamfer') {
        const body = ctx.bodies.find(b => b.key === bodyKeyFor(now, index)), fid = `${featureId(now, index)}.`;
        const upper = n.kind === 'fillet' ? body?.nativeClosedFilletTorusPair?.[0] : undefined;
        const face = upper && body ? closedFilletDisplayFace(body.mesh.faces, upper)
          : body?.mesh.faces.find(f => f.name.split('+').some(s => s.startsWith(fid)));
        if (!face) return [];
        return [{ key: n.kind === 'fillet' ? 'r' : 'd', at: [...face.centroid] as V3, dir: [...face.normal] as V3, min: 0.1, step: 0.5,
          ...(upper ? { max: closedFilletDragLimit(upper.majorRadius + upper.radius, upper.height) } : {}) }];
      }
      // Transform & pattern re-edit handles (#5270)
      if (n.kind === 'translate') {
        const box = madeBounds(ctx, index);
        const c: V3 = box ? [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2] : [num(n.offset[0]) || 0, num(n.offset[1]) || 0, num(n.offset[2]) || 0];
        return [
          { key: 'o0', at: c, dir: [1, 0, 0] },
          { key: 'o1', at: c, dir: [0, 1, 0] },
          { key: 'o2', at: c, dir: [0, 0, 1] },
        ];
      }
      if (n.kind === 'rotate') {
        const box = madeBounds(ctx, index);
        const pivot: V3 = n.pivot
          ? [num(n.pivot[0]) || 0, num(n.pivot[1]) || 0, num(n.pivot[2]) || 0]
          : box ? [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2] : [0, 0, 0];
        const axis: V3 = n.axis === 'x' ? [1, 0, 0] : n.axis === 'y' ? [0, 1, 0] : [0, 0, 1];
        const r = box ? Math.max(8, Math.hypot(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]) * 0.35) : 12;
        const radial: V3 = n.axis === 'x' ? [0, r, 0] : [r, 0, 0];
        const from: V3 = [pivot[0] + radial[0], pivot[1] + radial[1], pivot[2] + radial[2]];
        return [{ key: 'deg', at: from, dir: axis, step: 5, unit: '°', arc: { centre: pivot, axis, from } }];
      }
      if (n.kind === 'scale') {
        const box = madeBounds(ctx, index);
        const pivot: V3 = n.pivot
          ? [num(n.pivot[0]) || 0, num(n.pivot[1]) || 0, num(n.pivot[2]) || 0]
          : box ? [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2] : [0, 0, 0];
        const half: V3 = box ? [Math.max(1, (box.max[0] - box.min[0]) / 2), Math.max(1, (box.max[1] - box.min[1]) / 2), Math.max(1, (box.max[2] - box.min[2]) / 2)] : [10, 10, 10];
        if (n.scaleX !== undefined || n.scaleY !== undefined || n.scaleZ !== undefined) {
          return [
            { key: 'sx', at: [pivot[0] + half[0], pivot[1], pivot[2]], dir: [1, 0, 0], scale: 1 / half[0], min: 0.05, max: 1000, step: 0.05, unit: '×' },
            { key: 'sy', at: [pivot[0], pivot[1] + half[1], pivot[2]], dir: [0, 1, 0], scale: 1 / half[1], min: 0.05, max: 1000, step: 0.05, unit: '×' },
            { key: 'sz', at: [pivot[0], pivot[1], pivot[2] + half[2]], dir: [0, 0, 1], scale: 1 / half[2], min: 0.05, max: 1000, step: 0.05, unit: '×' },
          ];
        }
        return [{ key: 'k', at: [pivot[0] + half[0], pivot[1], pivot[2]], dir: [1, 0, 0], scale: 1 / half[0], min: 0.05, max: 1000, step: 0.05, unit: '×' }];
      }
      if (n.kind === 'circular-pattern') {
        const box = madeBounds(ctx, index);
        const pivot: V3 = [num(n.pivot?.[0] ?? 0) || 0, num(n.pivot?.[1] ?? 0) || 0, num(n.pivot?.[2] ?? 0) || 0];
        const axis: V3 = n.axisVector
          ? (() => { const l = Math.hypot(n.axisVector[0], n.axisVector[1], n.axisVector[2]) || 1; return [n.axisVector[0] / l, n.axisVector[1] / l, n.axisVector[2] / l]; })()
          : n.axis === 'x' ? [1, 0, 0] : n.axis === 'y' ? [0, 1, 0] : [0, 0, 1];
        const r = box ? Math.max(8, Math.hypot(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]) * 0.35) : 15;
        const radial: V3 = Math.abs(axis[0]) < 0.9 ? [r, 0, 0] : [0, r, 0];
        const from: V3 = [pivot[0] + radial[0], pivot[1] + radial[1], pivot[2] + radial[2]];
        const out: HandleSpec[] = [];
        if (typeof n.span === 'number' && Number.isFinite(n.span)) {
          out.push({ key: 'span', at: from, dir: axis, min: 1, max: 360, step: 15, unit: '°', arc: { centre: pivot, axis, from } });
        } else {
          out.push({ key: 'count', at: from, dir: axis, min: 2, max: 64, step: 1, unit: '' });
        }
        return out;
      }
      if (n.kind === 'curve-body-pattern') {
        const box = madeBounds(ctx, index);
        const c: V3 = box ? [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, box.max[2]] : [0, 0, 0];
        const out: HandleSpec[] = [];
        if (n.spacingMode === 'spacing') {
          out.push({ key: 'spacing', at: c, dir: [1, 0, 0], min: 0.5, step: 1 });
        } else if (n.spacingMode === 'count') {
          out.push({ key: 'count', at: c, dir: [1, 0, 0], scale: 0.1, min: 1, max: 64, step: 1, unit: '' });
        }
        out.push({ key: 'startOffset', at: box ? [box.min[0], (box.min[1] + box.max[1]) / 2, box.max[2]] : c, dir: [1, 0, 0], step: 1 });
        return out;
      }
      // Machine-element re-edit handles (#5304)
      if (n.kind === 'gear' || n.kind === 'internal-gear' || n.kind === 'worm-wheel') {
        const m = dimNumber(n.module, ctx.doc.parameters), z = n.teeth, b = dimNumber(n.faceWidth, ctx.doc.parameters);
        const cx = n.center ? dimNumber(n.center[0], ctx.doc.parameters) : 0;
        const cy = n.center ? dimNumber(n.center[1], ctx.doc.parameters) : 0;
        const zz = n.from !== undefined ? dimNumber(n.from, ctx.doc.parameters) : 0;
        if ([m, z, b, cx, cy, zz].every(Number.isFinite)) {
          return [{ key: 'b', at: [cx + (m * z) / 2, cy, zz + b], dir: [0, 0, 1], min: 0.5 }];
        }
        return [];
      }
      if (n.kind === 'bevel-gear') {
        const m = dimNumber(n.module, ctx.doc.parameters), z = n.teeth, zm = n.mateTeeth, b = dimNumber(n.faceWidth, ctx.doc.parameters);
        const cx = n.center ? dimNumber(n.center[0], ctx.doc.parameters) : 0;
        const cy = n.center ? dimNumber(n.center[1], ctx.doc.parameters) : 0;
        const apexZ = n.from !== undefined ? dimNumber(n.from, ctx.doc.parameters) : 0;
        const sigma = n.shaftAngle ?? 90;
        if ([m, z, zm, b, cx, cy, apexZ].every(Number.isFinite) && z > 0 && zm > 0) {
          const Sigma = (sigma > 0 && sigma < 180 ? sigma : 90) * Math.PI / 180;
          const delta = Math.atan2(Math.sin(Sigma), zm / z + Math.cos(Sigma));
          const sinD = Math.sin(delta), cosD = Math.cos(delta);
          const Re = sinD > 1e-6 ? (m * z) / (2 * sinD) : (m * z) / 2;
          return [{ key: 'b', at: [cx + Re * sinD, cy, apexZ + Re * cosD], dir: [sinD, 0, cosD], min: 0.5 }];
        }
        return [];
      }
      if (n.kind === 'shaft') {
        const cx = n.center ? dimNumber(n.center[0], ctx.doc.parameters) : 0;
        const cy = n.center ? dimNumber(n.center[1], ctx.doc.parameters) : 0;
        const zz = n.from !== undefined ? dimNumber(n.from, ctx.doc.parameters) : 0;
        const s0 = n.steps[0];
        if (s0 && [cx, cy, zz].every(Number.isFinite)) {
          const d1 = dimNumber(s0.diameter, ctx.doc.parameters), l1 = dimNumber(s0.length, ctx.doc.parameters);
          if (Number.isFinite(d1) && Number.isFinite(l1)) {
            return [
              { key: 'l1', at: [cx, cy, zz + l1], dir: [0, 0, 1], min: 0.5 },
              { key: 'd1', at: [cx + d1 / 2, cy, zz + l1 / 2], dir: [1, 0, 0], scale: 2, min: 1 },
            ];
          }
        }
        return [];
      }
      if (n.kind === 'keyway') {
        const box = madeBounds(ctx, index);
        const body = ctx.bodies.find(b => b.key === bodyKeyFor(now, index));
        const fid = `${featureId(now, index)}.`;
        const kwFace = body?.mesh.faces.find(f => f.name.split('+').some(s => s.startsWith(fid)));
        const at: V3 = kwFace ? [...kwFace.centroid] : box ? [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, box.max[2]] : [0, 0, 0];
        const dir: V3 = kwFace ? [-kwFace.normal[0], -kwFace.normal[1], -kwFace.normal[2]] : [1, 0, 0];
        return [
          { key: 't2', at, dir, min: 0.2, step: 0.2 },
          { key: 'b', at, dir: [0, 1, 0], min: 0.5, step: 0.5 },
        ];
      }
      if (n.kind === 'bearing') {
        const box = madeBounds(ctx, index);
        if (!box) return [];
        const c: V3 = [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2];
        return [{ key: 'housing', at: [box.max[0], c[1], c[2]], dir: [1, 0, 0] }];
      }
      if (n.kind === 'pillow-block') {
        const cx = n.center ? dimNumber(n.center[0], ctx.doc.parameters) : 0;
        const cy = n.center ? dimNumber(n.center[1], ctx.doc.parameters) : 0;
        const zz = n.from !== undefined ? dimNumber(n.from, ctx.doc.parameters) : 0;
        const ch = dimNumber(n.centerHeight, ctx.doc.parameters), hw = dimNumber(n.housingWidth, ctx.doc.parameters);
        if ([cx, cy, zz, ch, hw].every(Number.isFinite)) {
          return [
            { key: 'centerHeight', at: [cx, cy, zz + ch], dir: [0, 0, 1], min: 5 },
            { key: 'housingWidth', at: [cx, cy + hw / 2, zz + ch], dir: [0, 1, 0], scale: 2, min: 5 },
          ];
        }
        return [];
      }
      if (n.kind === 'spring') {
        const D = dimNumber(n.diameter, ctx.doc.parameters);
        const cx = n.center ? dimNumber(n.center[0], ctx.doc.parameters) : 0;
        const cy = n.center ? dimNumber(n.center[1], ctx.doc.parameters) : 0;
        const zz = n.from !== undefined ? dimNumber(n.from, ctx.doc.parameters) : 0;
        if ([D, cx, cy, zz].every(Number.isFinite)) {
          return [{ key: 'D', at: [cx + D / 2, cy, zz], dir: [1, 0, 0], scale: 2, min: 1 }];
        }
        return [];
      }
      if (n.kind === 'face-thread') {
        const body = ctx.bodies.find(b => b.key === bodyKeyFor(now, index));
        const fid = `${featureId(now, index)}.`;
        const face = body?.mesh.faces.find(f => f.name.split('+').some(s => s.startsWith(fid)));
        const box = madeBounds(ctx, index);
        const at: V3 = face ? [...face.centroid] : box ? [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, box.max[2]] : [0, 0, 0];
        return [{ key: 'len', at, dir: [0, 0, 1], min: 0, step: 0.5 }];
      }
      return [];
    },
  };
}

/** Nodes that place a body elsewhere: a feature before one is no longer where its own dimensions say. */
const PLACING = new Set(['translate', 'rotate', 'scale', 'mirror', 'linear-pattern', 'linear-span-pattern', 'circular-pattern', 'curve-body-pattern']);
/**
 * The feature a picked face or edge belongs to (the newest one its persistent names come from: a hole's
 * wall, the box's top), so picking it edits that feature, and not only the body's last one. Null when
 * nothing is picked that way, or a move, turn, scale, mirror or pattern since then has placed it elsewhere.
 */
export function featureOfPick(sel: Selection, bodies: readonly BodyResult[], nodes: readonly ModelNode[]): number | null {
  const face = sel.faces.length === 1 && !sel.edges.length ? bodies[sel.faces[0].body]?.mesh.faces[sel.faces[0].face] : undefined;
  const edge = sel.edges.length === 1 && !sel.faces.length ? bodies[sel.edges[0].body]?.mesh.edges[sel.edges[0].edge] : undefined;
  const body = bodies[(face ? sel.faces[0] : sel.edges[0])?.body ?? -1];
  const names = face ? face.name.split('+') : edge ? edge.names.flatMap(n => n.split('|')) : [];
  const owners = names.flatMap(n => { const m = /^(n\d+)\./.exec(n), i = m ? nodeIndexOf(nodes, m[1]) : -1; return i >= 0 ? [i] : []; });
  if (!body || !owners.length) return null;
  const owner = Math.max(...owners), top = /^b\d+/.test(body.key) ? refOf(body).node : NaN;
  // The path from the body's node down to the owner: nothing on it may have placed the body.
  const placed = (i: number, seen = new Set<number>()): boolean | null => {
    if (i === owner) return false;
    if (seen.has(i) || !nodes[i]) return null; seen.add(i);
    for (const p of parentsOf(nodes[i])) { const r = placed(p, seen); if (r !== null) return r || PLACING.has(nodes[i].kind); }
    return null;
  };
  return Number.isFinite(top) && placed(top) === false ? owner : null;
}
