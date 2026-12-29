// Core feature-editor fields for holes, fillets, chamfers, threads, faces, drafts, meshes, and shells.
import { CadPartLimits } from '@barocss/cad';
import { dimNumber, HOLE_PLANE, type Dim, type HolePattern, type ModelNode } from '../doc/types';
import { SEW_TOLERANCE_LABEL, sewTolerance } from '../engine/sew';
import { boxShellWalls, perFaceWallKey, perFaceWallLabel, sameWallNormal } from '../engine/shellWalls';
import { makeNumberAdder, replace, type EditScope, type Nodes, type RawEditField } from './editFieldContext';
import { diagnoseFilletSection, editableHoleEnd, filletSectionField, holeEndField, holeThreadField, shellCornerField, shellOpening, shellOpeningField, sketchFields, validateConicRho } from './editFieldHelpers';
import { diagnoseFilletRadiusMode, filletRadiusMode, setFilletRadiusMode } from './filletRadiusMode';
import { canSetShellCorner, shellCornerOptions } from './shellCorner';

const FILLET_RADIUS_MODE_OPTIONS = [{ value: 'constant', label: 'Constant' }, { value: 'varying', label: 'Varying' }] as const;
const OVERFLOW_ROLL_OPTIONS = [{ value: 'no', label: 'Strict' }, { value: 'yes', label: 'Roll over step' }] as const;
const KEEP_EDGE_OPTIONS = [{ value: 'no', label: 'Off' }, { value: 'yes', label: 'Keep edge' }] as const;
const OVERFLOW_MODE_OPTIONS = Object.freeze([{ value: 'none', label: 'Strict' }, { value: 'auto', label: 'Auto consume' }]);
const CORNER_SOLUTION_OPTIONS = Object.freeze([{ value: 'hollow', label: 'Hollow' }, { value: 'raised', label: 'Raised' }]);
const CHAMFER_PROFILE_OPTIONS = [
  { value: 'equal', label: 'Equal (45°)' },
  { value: 'two-distance', label: 'Two distances' },
  { value: 'distance-angle', label: 'Distance & angle' },
] as const;
const NO_YES_DEFAULT_FLIPPED_OPTIONS = [{ value: 'no', label: 'Default' }, { value: 'yes', label: 'Flipped' }] as const;
const THICKEN_SIDE_OPTIONS = [{ value: 'normal', label: 'Normal' }, { value: 'reverse', label: 'Reverse' }, { value: 'both', label: 'Both' }] as const;
const EMBOSS_ENGRAVE_OPTIONS = [{ value: 'emboss', label: 'Emboss' }, { value: 'engrave', label: 'Engrave' }] as const;
const TEXT_ORIENTATION_OPTIONS = [{ value: 'auto', label: 'Longer side' }, { value: 'x', label: 'X' }, { value: 'y', label: 'Y' }] as const;
const FACE_KNURL_PATTERN_OPTIONS = [
  { value: 'diamond', label: 'Diamond (RGE)' },
  { value: 'straight', label: 'Straight (RAA)' },
  { value: 'diagonal-right', label: 'Diagonal R (RBL)' },
  { value: 'diagonal-left', label: 'Diagonal L (RBR)' },
] as const;
const FACE_KNURL_MODE_OPTIONS = [
  { value: 'raised', label: 'Raised (proud)' },
  { value: 'cut', label: 'Cut (flush OD)' },
] as const;
const FACE_KNURL_END_OPTIONS = [
  { value: '+', label: 'The + end' },
  { value: '-', label: 'The − end' },
] as const;
const CRUSH_RIB_PROFILE_OPTIONS = [
  { value: 'pointed', label: 'Pointed (triangular)' },
  { value: 'flat', label: 'Flat (trapezoidal)' },
] as const;
const CRUSH_RIB_END_OPTIONS = [
  { value: '+', label: 'The + end' },
  { value: '-', label: 'The − end' },
] as const;
const FACE_DOME_SHAPE_OPTIONS = [
  { value: 'elliptical', label: 'Elliptical' },
  { value: 'spherical', label: 'Spherical' },
] as const;
const FACE_DOME_DIRECTION_OPTIONS = [
  { value: 'convex', label: 'Convex (dome)' },
  { value: 'concave', label: 'Concave (dish)' },
] as const;
const FACE_DOME_STYLE_OPTIONS = [
  { value: 'continuous', label: 'Smooth' },
  { value: 'faceted', label: 'Faceted' },
] as const;

type V3 = [number, number, number];
const v3Unit = (v: readonly number[]): V3 | null => {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-12 ? [v[0] / l, v[1] / l, v[2] / l] : null;
};
const v3Cross = (a: readonly number[], b: readonly number[]): V3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const v3Dot = (a: readonly number[], b: readonly number[]): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const v3Rotate = (v: readonly number[], axis: V3, deg: number): V3 => {
  const rad = (deg * Math.PI) / 180;
  const c = Math.cos(rad), s = Math.sin(rad), kDotV = v3Dot(axis, v), kXv = v3Cross(axis, v);
  return [
    v[0] * c + kXv[0] * s + axis[0] * kDotV * (1 - c),
    v[1] * c + kXv[1] * s + axis[1] * kDotV * (1 - c),
    v[2] * c + kXv[2] * s + axis[2] * kDotV * (1 - c),
  ];
};
function holePlaneAxisAndAngle(plane: { origin: readonly number[]; normal: readonly number[]; xAxis: readonly number[] }) {
  const n = v3Unit(plane.normal), u = v3Unit(plane.xAxis);
  if (!n || !u) return null;
  const axis = v3Unit(v3Cross(n, u));
  if (!axis) return null;
  const fallback: V3 = Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const fDot = v3Dot(fallback, axis);
  const r0 = v3Unit([fallback[0] - axis[0] * fDot, fallback[1] - axis[1] * fDot, fallback[2] - axis[2] * fDot]);
  if (!r0) return null;
  const r90 = v3Cross(axis, r0);
  const angle = Math.round(((Math.atan2(v3Dot(n, r90), v3Dot(n, r0)) * 180) / Math.PI) * 1e6) / 1e6;
  return { n, u, axis, angle };
}
function holeParentAxisPoint(
  nodes: Nodes,
  parentNode: number,
  origin: readonly number[],
  axis: V3,
  parameters: Record<string, number>,
): V3 {
  const parent = nodes[parentNode];
  if (parent?.kind === 'extrude') {
    const sk = nodes[parent.sketch];
    if (sk?.kind === 'sketch' && sk.profile === 'circle') {
      const cx = dimNumber(sk.center[0], parameters);
      const cy = dimNumber(sk.center[1], parameters);
      if (Number.isFinite(cx) && Number.isFinite(cy)) {
        const pl = sk.plane;
        let center3: V3 = [cx, cy, 0];
        if (pl) {
          const yAx = v3Cross(pl.normal, pl.xAxis);
          center3 = [
            pl.origin[0] + pl.xAxis[0] * cx + yAx[0] * cy,
            pl.origin[1] + pl.xAxis[1] * cx + yAx[1] * cy,
            pl.origin[2] + pl.xAxis[2] * cx + yAx[2] * cy,
          ];
        }
        const t = v3Dot([origin[0] - center3[0], origin[1] - center3[1], origin[2] - center3[2]], axis);
        return [center3[0] + axis[0] * t, center3[1] + axis[1] * t, center3[2] + axis[2] * t];
      }
    }
  }
  const t = v3Dot(origin, axis);
  return [axis[0] * t, axis[1] * t, axis[2] * t];
}

export function editFieldsCoreHolesAndFinishes(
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
    case 'blind-drill-hole':
      number('dia', 'Diameter', 'mm', (n, ctx) => ctx.num((n as typeof node).radius) * 2, (n, v) => ({ ...(n as typeof node), radius: v / 2 }));
      (['X', 'Y'] as const).forEach((axis, k) => number('c' + k, 'Centre ' + axis, 'mm', (n, ctx) => ctx.num((n as typeof node).center[k]), (n, v) => {
        const center: [Dim, Dim] = [...(n as typeof node).center];
        center[k] = v;
        return { ...(n as typeof node), center };
      }));
      number('depth', 'Cylindrical depth', 'mm', (n, ctx) => ctx.num((n as typeof node).depth), (n, v) => ({ ...(n as typeof node), depth: v }));
      number('pointAngle', 'Drill point angle', '°', n => (n as typeof node).pointAngle ?? 118, (n, v) => ({ ...(n as typeof node), pointAngle: v }));
      break;
    case 'hole':
      if (editableHoleEnd(nodes, i)) out.push(holeEndField(i));
      if (node.thread) out.push(holeThreadField(nodes, i, scope));
      number('dia', 'Diameter', 'mm', (n, ctx) => ctx.num((n as typeof node).radius) * 2, (n, v) => ({ ...(n as typeof node), radius: v / 2 }));
      if (node.plane) {
        (['Tangent offset', 'Axial offset'] as const).forEach((label, k) => number('c' + k, label, 'mm', (n, ctx) => ctx.num((n as typeof node).center[k]), (n, v) => { const c = [...(n as typeof node).center] as [Dim, Dim]; c[k] = v; return { ...(n as typeof node), center: c }; }));
        if (holePlaneAxisAndAngle(node.plane)) {
          number('angle', 'Angle', '°', n => {
            const pl = (n as typeof node).plane;
            return pl ? (holePlaneAxisAndAngle(pl)?.angle ?? 0) : 0;
          }, (n, v) => {
            const hole = n as typeof node;
            const info = hole.plane ? holePlaneAxisAndAngle(hole.plane) : null;
            if (!info || !hole.plane || !Number.isFinite(v)) return hole;
            const delta = v - info.angle;
            if (Math.abs(delta) < 1e-9) return hole;
            const pivot = holeParentAxisPoint(nodes, hole.parent.node, hole.plane.origin, info.axis, parameters);
            const rel: V3 = [
              hole.plane.origin[0] - pivot[0],
              hole.plane.origin[1] - pivot[1],
              hole.plane.origin[2] - pivot[2],
            ];
            const rotRel = v3Rotate(rel, info.axis, delta);
            const nextOrigin: V3 = [pivot[0] + rotRel[0], pivot[1] + rotRel[1], pivot[2] + rotRel[2]];
            const nextNormal = v3Unit(v3Rotate(info.n, info.axis, delta)) ?? info.n;
            const nextXAxis = v3Unit(v3Rotate(info.u, info.axis, delta)) ?? info.u;
            const nextPlane = { origin: nextOrigin, normal: nextNormal, xAxis: nextXAxis };
            const nextFromObject = hole.fromObject && typeof hole.fromObject === 'object' && 'plane' in hole.fromObject
              ? { ...hole.fromObject, plane: nextPlane }
              : hole.fromObject;
            return { ...hole, plane: nextPlane, ...(nextFromObject !== undefined ? { fromObject: nextFromObject } : {}) };
          });
        }
      } else {
        HOLE_PLANE[node.axis ?? 'z'].forEach((axis, k) => number('c' + k, 'Centre ' + axis.toUpperCase(), 'mm', (n, ctx) => ctx.num((n as typeof node).center[k]), (n, v) => { const c = [...(n as typeof node).center] as [Dim, Dim]; c[k] = v; return { ...(n as typeof node), center: c }; }));
      }
      if (node.depth !== undefined) number('depth', 'Depth', 'mm', (n, ctx) => ctx.num((n as typeof node).depth), (n, v) => ({ ...(n as typeof node), depth: v }));
      if (node.counterbore !== undefined) {
        number('cbDia', 'Counterbore Ø', 'mm', (n, ctx) => ctx.num((n as typeof node).counterbore!.diameter), (n, v) => ({ ...(n as typeof node), counterbore: { ...(n as typeof node).counterbore!, diameter: v } }));
        number('cbDepth', 'Counterbore depth', 'mm', (n, ctx) => ctx.num((n as typeof node).counterbore!.depth), (n, v) => ({ ...(n as typeof node), counterbore: { ...(n as typeof node).counterbore!, depth: v } }));
      }
      if (node.countersink !== undefined) {
        number('csk', 'Countersink Ø', 'mm', n => (n as typeof node).countersink ?? 0, (n, v) => ({ ...(n as typeof node), countersink: v }));
        number('csa', 'Countersink angle', '°', n => (n as typeof node).countersinkAngle ?? 90, (n, v) => ({ ...(n as typeof node), countersinkAngle: v }));
      }
      if (node.pattern) {
        number('count', 'Copies', undefined, n => (n as typeof node).pattern?.count ?? 1, (n, v) => ({ ...(n as typeof node), pattern: { ...(n as typeof node).pattern!, count: v } }), { min: 1, max: 64 });
        const selector = 'step' in node.pattern ? 'step' : 'about';
        const label = selector === 'step' ? 'Step ' : 'Circle centre ';
        const coordinates = (pattern: HolePattern | undefined) => {
          if (!pattern) return undefined;
          if (selector === 'step') return 'step' in pattern ? pattern.step : undefined;
          return 'about' in pattern ? pattern.about : undefined;
        };
        HOLE_PLANE[node.axis ?? 'z'].forEach((axis, k) => number(selector + k, label + axis.toUpperCase(), 'mm',
          n => coordinates((n as typeof node).pattern)?.[k] ?? NaN,
          (n, value) => {
            const hole = n as typeof node, pattern = hole.pattern;
            const previous = coordinates(pattern);
            if (!pattern || !previous || !Number.isFinite(value)) return hole;
            const point: [number, number] = [...previous];
            point[k] = value;
            return { ...hole, pattern: { ...pattern, [selector]: point } };
          }));
      }
      break;
    case 'fillet': {
      const filletOpts = { scope, parameters };
      const validFilletRadius = (v: number) => Number.isFinite(v) && v > 0 && v <= CadPartLimits.length;
      const validFilletPercent = (v: number) => Number.isFinite(v) && v > 0 && v < 100;
      const validG2Tension = (v: number) => Number.isFinite(v) && v > 0 && v < 1;
      if (diagnoseFilletRadiusMode(nodes, i, filletOpts).eligible) {
        out.push({ kind: 'choice', key: 'filletRadiusMode', label: 'Radius mode', options: FILLET_RADIUS_MODE_OPTIONS, get: ns => filletRadiusMode(ns, i, filletOpts)?.mode ?? '', set: (ns, value) => setFilletRadiusMode(ns, i, value, filletOpts) });
      }
      if (diagnoseFilletSection(nodes, i, { scope }).eligible) out.push(filletSectionField(i, { scope }));
      if (node.radii) {
        const k = (n: ModelNode) => n as typeof node, last = node.radii.length - 1;
        const hasPositionedRadii = node.edges.length >= 3 && node.radii.length === node.edges.length && node.radii.every(p => !p.atEnd && p.fraction === undefined);
        if (hasPositionedRadii) {
          node.radii.forEach((point, idx) => {
            number(`r${idx}`, `Radius at ${point.at.join(', ')}`, 'mm', (n, ctx) => ctx.num(k(n).radii![idx].radius), (n, v) => validFilletRadius(v) ? ({
              ...k(n), radii: k(n).radii!.map((p, j) => j === idx ? { ...p, radius: v } : p),
            }) : n);
          });
        } else {
          number('r', 'Start radius', 'mm', (n, ctx) => ctx.num(k(n).radii![0].radius), (n, v) => validFilletRadius(v) ? ({ ...k(n), radius: v, radii: k(n).radii!.map((p, idx) => idx === 0 ? { ...p, radius: v } : p) }) : n);
          number('r1', 'End radius', 'mm', (n, ctx) => ctx.num(k(n).radii![last].radius), (n, v) => validFilletRadius(v) ? ({ ...k(n), radii: k(n).radii!.map((p, idx) => idx === last ? { ...p, radius: v } : p) }) : n);
          const interior = node.radii.slice(1, last);
          if ((interior.length === 1 || interior.length === 2) && interior.every(point => point.fraction !== undefined)) {
            interior.forEach((_, index) => {
              const station = index + 1, key = index === 0 ? 'station' : 'station2';
              const label = interior.length === 1 ? 'Interior' : `Interior ${station}`;
              number(key + 'At', label + ' position (%)', undefined, n => k(n).radii![station].fraction! * 100, (n, v) => validFilletPercent(v) ? ({
                ...k(n), radii: k(n).radii!.map((p, idx) => idx === station ? { ...p, fraction: v / 100 } : p),
              }) : n);
              number(key + 'Radius', label + ' radius', 'mm', (n, ctx) => ctx.num(k(n).radii![station].radius), (n, v) => validFilletRadius(v) ? ({
                ...k(n), radii: k(n).radii!.map((p, idx) => idx === station ? { ...p, radius: v } : p),
              }) : n);
            });
          }
        }
      } else number('r', 'Radius', 'mm', (n, ctx) => ctx.num((n as typeof node).radius), (n, v) => validFilletRadius(v) ? ({ ...(n as typeof node), radius: v }) : n);
      if (node.section?.kind === 'conic') number('rho', 'Rho', undefined, n => ((n as typeof node).section as { rho: number }).rho, (n, v) => validateConicRho(v).ok ? ({ ...(n as typeof node), section: { kind: 'conic', rho: v } }) : n);
      if (node.section?.kind === 'g2') number('tension', 'Tension', undefined, n => ((n as typeof node).section as { tension?: number }).tension ?? 0.5, (n, v) => validG2Tension(v) ? ({ ...(n as typeof node), section: { kind: 'g2', tension: v } }) : n);
      out.push({
        kind: 'choice', key: 'rollOver', label: 'Step roll-over',
        options: OVERFLOW_ROLL_OPTIONS,
        get: ns => self<typeof node>(ns).rollOver ? 'yes' : 'no',
        set: (ns, value) => {
          const next = { ...self<typeof node>(ns) };
          if (value === 'yes') next.rollOver = true; else delete next.rollOver;
          return replace(ns, i, next);
        },
      });
      out.push({
        kind: 'choice', key: 'keepTopEdge', label: 'Keep top edge',
        options: KEEP_EDGE_OPTIONS,
        get: ns => self<typeof node>(ns).keepTopEdge ? 'yes' : 'no',
        set: (ns, value) => {
          const next = { ...self<typeof node>(ns) };
          if (value === 'yes') next.keepTopEdge = true; else delete next.keepTopEdge;
          return replace(ns, i, next);
        },
      });
      out.push({
        kind: 'choice', key: 'overflow', label: 'Face overflow',
        options: OVERFLOW_MODE_OPTIONS,
        get: ns => self<typeof node>(ns).overflow ?? 'none',
        set: (ns, value) => {
          const next = { ...self<typeof node>(ns) };
          if (value === 'auto') next.overflow = 'auto'; else delete next.overflow;
          return replace(ns, i, next);
        },
      });
      out.push({
        kind: 'choice', key: 'cornerSolution', label: 'Corner solution',
        options: CORNER_SOLUTION_OPTIONS,
        get: ns => self<typeof node>(ns).cornerSolution ?? 'hollow',
        set: (ns, value) => {
          const next = { ...self<typeof node>(ns) };
          if (value === 'raised') next.cornerSolution = 'raised'; else delete next.cornerSolution;
          return replace(ns, i, next);
        },
      });
      break;
    }
    case 'keyway': {
      const k = (n: ModelNode) => n as typeof node;
      number('b', 'Width', 'mm', (n, ctx) => ctx.num(k(n).width), (n, v) => ({ ...k(n), width: v }));
      number('t2', 'Depth', 'mm', (n, ctx) => ctx.num(k(n).depth), (n, v) => ({ ...k(n), depth: v }));
      number('angle', 'Angle', '°', n => k(n).angle ?? 0, (n, v) => {
        const next = { ...k(n) }; if (v === 0) delete next.angle; else next.angle = v; return next;
      });
      break;
    }
    case 'face-fillet': number('r', 'Radius', 'mm', (n, ctx) => ctx.num((n as typeof node).radius), (n, v) => ({ ...(n as typeof node), radius: v })); break;
    case 'chamfer': {
      const k = (n: ModelNode) => n as typeof node;
      const modeOf = (c: typeof node): 'equal' | 'two-distance' | 'distance-angle' =>
        c.distance2 !== undefined ? 'two-distance' : c.angle !== undefined ? 'distance-angle' : 'equal';
      out.push({
        kind: 'choice', key: 'chamferProfile', label: 'Type',
        options: CHAMFER_PROFILE_OPTIONS,
        get: ns => modeOf(self<typeof node>(ns)),
        set: (ns, value) => {
          if (value !== 'equal' && value !== 'two-distance' && value !== 'distance-angle') return [...ns];
          const cur = self<typeof node>(ns), next = { ...cur };
          const baseD = dimNumber(cur.distance, parameters);
          if (value === 'equal') {
            delete next.distance2; delete next.angle; delete next.flip;
          } else if (value === 'two-distance') {
            delete next.angle;
            if (next.distance2 === undefined) next.distance2 = Number.isFinite(baseD) && baseD > 0 ? baseD : 2;
          } else {
            delete next.distance2;
            if (next.angle === undefined) next.angle = 30;
          }
          return replace(ns, i, next);
        },
      });
      const mode = modeOf(node);
      number('d', mode === 'two-distance' ? 'Distance 1' : 'Distance', 'mm', (n, ctx) => ctx.num(k(n).distance), (n, v) => ({ ...k(n), distance: v }));
      if (mode === 'two-distance') {
        number('d2', 'Distance 2', 'mm', (n, ctx) => ctx.num(k(n).distance2 ?? k(n).distance), (n, v) => ({ ...k(n), distance2: v }));
      }
      if (mode === 'distance-angle') {
        number('angle', 'Angle', '°', n => k(n).angle ?? 30, (n, v) => ({ ...k(n), angle: v }));
      }
      if (mode !== 'equal') {
        out.push({
          kind: 'choice', key: 'flip', label: 'Direction',
          options: NO_YES_DEFAULT_FLIPPED_OPTIONS,
          get: ns => self<typeof node>(ns).flip ? 'yes' : 'no',
          set: (ns, value) => {
            const next = { ...self<typeof node>(ns) };
            if (value === 'yes') next.flip = true; else delete next.flip;
            return replace(ns, i, next);
          },
        });
      }
      out.push({
        kind: 'choice', key: 'overflow', label: 'Face overflow',
        options: OVERFLOW_MODE_OPTIONS,
        get: ns => self<typeof node>(ns).overflow ?? 'none',
        set: (ns, value) => {
          const next = { ...self<typeof node>(ns) };
          if (value === 'auto') next.overflow = 'auto'; else delete next.overflow;
          return replace(ns, i, next);
        },
      });
      break;
    }
    case 'thicken':
      number('t', 'Thickness', 'mm', (n, ctx) => ctx.num((n as typeof node).thickness), (n, v) => ({ ...(n as typeof node), thickness: v }));
      out.push({
        kind: 'choice', key: 'side', label: 'Side', options: THICKEN_SIDE_OPTIONS,
        get: ns => self<typeof node>(ns).side ?? 'normal', set: (ns, value) => {
          if (!['normal', 'reverse', 'both'].includes(value)) throw new Error('[VALUE] Thicken side is normal, reverse or both.');
          const next = { ...self<typeof node>(ns) };
          if (value === 'normal') delete next.side; else next.side = value as 'reverse' | 'both';
          return replace(ns, i, next);
        },
      });
      break;
    case 'sew': number('tol', SEW_TOLERANCE_LABEL, 'mm', n => (n as typeof node).tolerance ?? 0, (n, v) => { const next = { ...(n as typeof node) }; if (next.targets?.length) { if (!Number.isFinite(v) || v < 0 || v > 1) return next; } else { sewTolerance(next.surfaces ?? [], v); } if (v > 0) next.tolerance = v; else delete next.tolerance; return next; }); break;
    case 'thread': {
      const th = (n: ModelNode) => n as typeof node;
      number('d', 'Nominal Ø', 'mm', n => th(n).diameter, (n, diameter) => ({ ...th(n), diameter }));
      number('pitch', 'Pitch', 'mm', n => th(n).pitch, (n, pitch) => ({ ...th(n), pitch }));
      if (node.length !== undefined) {
        number('len', 'Length', 'mm', n => th(n).length ?? 0, (n, length) => ({ ...th(n), length }));
      }
      number('seat', 'Seat Z', 'mm', n => th(n).seat, (n, seat) => ({ ...th(n), seat }));
      (['X', 'Y'] as const).forEach((axis, k) => number('c' + k, 'Centre ' + axis, 'mm', n => th(n).center[k], (n, v) => {
        const center: [number, number] = [...th(n).center];
        center[k] = v;
        return { ...th(n), center };
      }));
      out.push({
        kind: 'choice', key: 'form', label: 'Form',
        options: [{ value: 'helical', label: 'Helical' }, { value: 'faceted', label: 'Faceted' }],
        get: ns => self<typeof node>(ns).form ?? 'helical',
        set: (ns, value) => replace(ns, i, { ...self<typeof node>(ns), form: value === 'faceted' ? 'faceted' : 'helical' }),
      });
      break;
    }
    case 'face-thread':
      number('pitch', 'Pitch', 'mm', (n, ctx) => ctx.num((n as typeof node).pitch), (n, pitch) => ({ ...(n as typeof node), pitch }));
      number('len', 'Length (0: whole face)', 'mm', (n, ctx) => ctx.num((n as typeof node).length ?? 0), (n, length) => {
        const next = { ...(n as typeof node) }; if (length === 0) delete next.length; else next.length = length; return next;
      });
      if (node.diameter !== undefined) {
        number('diameter', 'Nominal Ø', 'mm', (n, ctx) => ctx.num((n as typeof node).diameter!), (n, diameter) => ({ ...(n as typeof node), diameter }));
      }
      if (node.diameter === undefined) number('relief', 'Relief groove', 'mm', (n, ctx) => {
        const thread = n as typeof node;
        if (thread.relief !== undefined) return ctx.num(thread.relief);
        return dimNumber(thread.pitch, parameters);
      }, (n, relief) => ({ ...(n as typeof node), relief }));
      number('flankAngle', 'Flank angle', '°', (n, ctx) => ctx.num((n as typeof node).flankAngle ?? 60), (n, flankAngle) => {
        const next = { ...(n as typeof node) }; if (flankAngle === 60) delete next.flankAngle; else next.flankAngle = flankAngle; return next;
      });
      number('startOffset', 'Start offset', 'mm', (n, ctx) => ctx.num((n as typeof node).startOffset ?? 0), (n, startOffset) => {
        const next = { ...(n as typeof node) }; if (startOffset === 0) delete next.startOffset; else next.startOffset = startOffset; return next;
      });
      for (const [key, label, options] of [
        ['hand', 'Hand', [{ value: 'right', label: 'Right' }, { value: 'left', label: 'Left' }]],
        ['end', 'From', [{ value: '+', label: 'The + end' }, { value: '-', label: 'The − end' }]],
      ] as const) out.push({
        kind: 'choice', key, label, options: [...options],
        get: ns => self<typeof node>(ns)[key] ?? options[0].value,
        set: (ns, value) => {
          if (!options.some(option => option.value === value)) return [...ns];
          const next = { ...self<typeof node>(ns) };
          if (value === options[0].value) delete next[key];
          else if (key === 'hand') next.hand = 'left'; else next.end = '-';
          return replace(ns, i, next);
        },
      });
      break;
    case 'face-dome':
      number('height', 'Height', 'mm', (n, ctx) => ctx.num((n as typeof node).height), (n, height) => ({
        ...(n as typeof node),
        height: Math.max(0.2, height),
      }));
      out.push({
        kind: 'choice',
        key: 'shape',
        label: 'Profile',
        options: FACE_DOME_SHAPE_OPTIONS,
        get: ns => self<typeof node>(ns).shape ?? 'elliptical',
        set: (ns, value) => {
          const next = { ...self<typeof node>(ns) };
          if (value === 'spherical') next.shape = 'spherical';
          else delete next.shape;
          return replace(ns, i, next);
        },
      });
      out.push({
        kind: 'choice',
        key: 'direction',
        label: 'Direction',
        options: FACE_DOME_DIRECTION_OPTIONS,
        get: ns => self<typeof node>(ns).direction ?? 'convex',
        set: (ns, value) => {
          const next = { ...self<typeof node>(ns) };
          if (value === 'concave') next.direction = 'concave';
          else delete next.direction;
          return replace(ns, i, next);
        },
      });
      number('inset', 'Rim inset', 'mm', (n, ctx) => ctx.num((n as typeof node).inset ?? 0), (n, inset) => {
        const next = { ...(n as typeof node) };
        if (inset <= 0) delete next.inset;
        else next.inset = inset;
        return next;
      });
      out.push({
        kind: 'choice',
        key: 'style',
        label: 'Style',
        options: FACE_DOME_STYLE_OPTIONS,
        get: ns => (self<typeof node>(ns).continuous === false ? 'faceted' : 'continuous'),
        set: (ns, value) => {
          const next = { ...self<typeof node>(ns) };
          if (value === 'faceted') next.continuous = false;
          else delete next.continuous;
          return replace(ns, i, next);
        },
      });
      break;
    case 'crush-rib':
      out.push({
        kind: 'choice', key: 'profile', label: 'Profile',
        options: CRUSH_RIB_PROFILE_OPTIONS,
        get: ns => self<typeof node>(ns).profile ?? 'pointed',
        set: (ns, v) => replace(ns, i, { ...self<typeof node>(ns), profile: v === 'flat' ? 'flat' : 'pointed' }),
      });
      number('count', 'Ribs', undefined, n => (n as typeof node).count ?? 3, (n, v) => ({ ...(n as typeof node), count: Math.max(3, Math.min(12, Math.round(v))) }), { min: 3, max: 12 });
      number('height', 'Protrusion', 'mm', (n, ctx) => ctx.num((n as typeof node).height ?? 0.5), (n, height) => ({ ...(n as typeof node), height: Math.max(0.1, height) }));
      number('width', 'Base width', 'mm', (n, ctx) => ctx.num((n as typeof node).width ?? 1.2), (n, width) => ({ ...(n as typeof node), width: Math.max(0.3, width) }));
      number('leadIn', 'Lead-in chamfer', 'mm', (n, ctx) => ctx.num((n as typeof node).leadIn ?? 1.2), (n, leadIn) => ({ ...(n as typeof node), leadIn: Math.max(0, leadIn) }));
      number('len', 'Length (0: auto)', 'mm', (n, ctx) => ctx.num((n as typeof node).length ?? 0), (n, length) => {
        const next = { ...(n as typeof node) }; if (length <= 0) delete next.length; else next.length = length; return next;
      });
      number('startOffset', 'Start offset', 'mm', (n, ctx) => ctx.num((n as typeof node).startOffset ?? 0.5), (n, startOffset) => ({ ...(n as typeof node), startOffset: Math.max(0, startOffset) }));
      number('angle', 'Angle', '°', n => (n as typeof node).angle ?? 0, (n, angle) => ({ ...(n as typeof node), angle }));
      out.push({
        kind: 'choice', key: 'end', label: 'Entry end',
        options: CRUSH_RIB_END_OPTIONS,
        get: ns => self<typeof node>(ns).end ?? '+',
        set: (ns, v) => {
          const next = { ...self<typeof node>(ns) };
          if (v === '-') next.end = '-'; else delete next.end;
          return replace(ns, i, next);
        },
      });
      break;
    case 'face-knurl':
      out.push({
        kind: 'choice', key: 'pattern', label: 'Pattern',
        options: FACE_KNURL_PATTERN_OPTIONS,
        get: ns => self<typeof node>(ns).pattern ?? 'diamond',
        set: (ns, v) => replace(ns, i, { ...self<typeof node>(ns), pattern: (v === 'straight' || v === 'diagonal-right' || v === 'diagonal-left' ? v : 'diamond') }),
      });
      out.push({
        kind: 'choice', key: 'mode', label: 'Mode',
        options: FACE_KNURL_MODE_OPTIONS,
        get: ns => self<typeof node>(ns).mode ?? 'raised',
        set: (ns, v) => replace(ns, i, { ...self<typeof node>(ns), mode: v === 'cut' ? 'cut' : 'raised' }),
      });
      number('count', 'Teeth', undefined, n => (n as typeof node).count ?? 24, (n, v) => ({ ...(n as typeof node), count: Math.max(8, Math.min(64, Math.round(v))) }), { min: 8, max: 64 });
      number('depth', 'Depth', 'mm', (n, ctx) => ctx.num((n as typeof node).depth ?? 0.6), (n, depth) => ({ ...(n as typeof node), depth: Math.max(0.15, depth) }));
      if ((node.pattern ?? 'diamond') !== 'straight') {
        number('helixAngle', 'Helix angle', '°', n => (n as typeof node).helixAngle ?? 30, (n, v) => ({ ...(n as typeof node), helixAngle: Math.max(15, Math.min(45, v)) }), { min: 15, max: 45 });
      }
      number('len', 'Length (0: auto)', 'mm', (n, ctx) => ctx.num((n as typeof node).length ?? 0), (n, length) => {
        const next = { ...(n as typeof node) }; if (length <= 0) delete next.length; else next.length = length; return next;
      });
      number('startOffset', 'Start offset', 'mm', (n, ctx) => ctx.num((n as typeof node).startOffset ?? 1), (n, startOffset) => ({ ...(n as typeof node), startOffset: Math.max(0, startOffset) }));
      out.push({
        kind: 'choice', key: 'end', label: 'From',
        options: FACE_KNURL_END_OPTIONS,
        get: ns => self<typeof node>(ns).end ?? '+',
        set: (ns, v) => {
          const next = { ...self<typeof node>(ns) };
          if (v === '-') next.end = '-'; else delete next.end;
          return replace(ns, i, next);
        },
      });
      break;
    case 'transform-face':
      if (node.mode === 'normal-offset') {
        number('distance', 'Normal distance', 'mm', (n, ctx) => ctx.num((n as typeof node).distance ?? 0), (n, distance) => ({ ...(n as typeof node), distance }));
      } else if (node.mode === 'resize-cylinder') {
        number('radius', 'New radius', 'mm', (n, ctx) => ctx.num((n as typeof node).radius ?? 5), (n, radius) => ({ ...(n as typeof node), radius }));
      } else if (node.mode === 'translate') {
        number('dx', 'Offset X', 'mm', (n, ctx) => ctx.num(((n as typeof node).offset ?? [0, 0, 0])[0]), (n, x) => { const cur = (n as typeof node).offset ?? [0, 0, 0]; return { ...(n as typeof node), offset: [x, cur[1], cur[2]] }; });
        number('dy', 'Offset Y', 'mm', (n, ctx) => ctx.num(((n as typeof node).offset ?? [0, 0, 0])[1]), (n, y) => { const cur = (n as typeof node).offset ?? [0, 0, 0]; return { ...(n as typeof node), offset: [cur[0], y, cur[2]] }; });
        number('dz', 'Offset Z', 'mm', (n, ctx) => ctx.num(((n as typeof node).offset ?? [0, 0, 0])[2]), (n, z) => { const cur = (n as typeof node).offset ?? [0, 0, 0]; return { ...(n as typeof node), offset: [cur[0], cur[1], z] }; });
      } else {
        number('angle', 'Angle', '°', (n, ctx) => ctx.num((n as typeof node).angle ?? 0), (n, angle) => ({ ...(n as typeof node), angle }));
      }
      break;
    case 'direct-move-edge':
      if (node.mode === 'fillet') {
        number('radius', 'Fillet radius', 'mm', (n, ctx) => ctx.num((n as typeof node).radius ?? 1), (n, radius) => ({ ...(n as typeof node), radius }));
      } else if (node.mode === 'chamfer') {
        number('distance', 'Chamfer distance', 'mm', (n, ctx) => ctx.num((n as typeof node).distance ?? 1), (n, distance) => ({ ...(n as typeof node), distance }));
        if (node.distance2 !== undefined) {
          number('distance2', 'Second distance', 'mm', (n, ctx) => ctx.num((n as typeof node).distance2 ?? 1), (n, distance2) => ({ ...(n as typeof node), distance2 }));
        }
      } else if (node.mode === 'slide') {
        number('distance', 'Slide distance', 'mm', (n, ctx) => ctx.num((n as typeof node).distance ?? 0), (n, distance) => ({ ...(n as typeof node), distance }));
      } else if (node.mode === 'tilt') {
        number('angle', 'Tilt angle', '°', (n, ctx) => ctx.num((n as typeof node).angle ?? 0), (n, angle) => ({ ...(n as typeof node), angle }));
      } else {
        number('dx', 'Offset X', 'mm', (n, ctx) => ctx.num(((n as typeof node).offset ?? [0, 0, 0])[0]), (n, x) => { const cur = (n as typeof node).offset ?? [0, 0, 0]; return { ...(n as typeof node), offset: [x, cur[1], cur[2]] }; });
        number('dy', 'Offset Y', 'mm', (n, ctx) => ctx.num(((n as typeof node).offset ?? [0, 0, 0])[1]), (n, y) => { const cur = (n as typeof node).offset ?? [0, 0, 0]; return { ...(n as typeof node), offset: [cur[0], y, cur[2]] }; });
        number('dz', 'Offset Z', 'mm', (n, ctx) => ctx.num(((n as typeof node).offset ?? [0, 0, 0])[2]), (n, z) => { const cur = (n as typeof node).offset ?? [0, 0, 0]; return { ...(n as typeof node), offset: [cur[0], cur[1], z] }; });
      }
      break;
    case 'profile-relief':
      out.push({
        kind: 'choice', key: 'mode', label: 'Operation',
        options: EMBOSS_ENGRAVE_OPTIONS,
        get: n => self<typeof node>(n).mode,
        set: (n, v) => replace(n, i, { ...self<typeof node>(n), mode: v === 'engrave' ? 'engrave' : 'emboss' }),
      });
      number('depth', 'Depth', 'mm', (n, ctx) => ctx.num((n as typeof node).depth), (n, depth) => ({ ...(n as typeof node), depth }));
      number('clearance', 'Clearance', 'mm', n => (n as typeof node).clearance ?? 0, (n, v) => {
        const next = { ...(n as typeof node) };
        if (v > 0) next.clearance = v; else delete next.clearance;
        return next;
      });
      node.sketches.forEach((s, k) => out.push(...sketchFields(nodes, s, node.sketches.length > 1 ? `Profile ${k + 1} · ` : '', parameters)));
      break;
    case 'full-round':
      out.push({
        kind: 'choice', key: 'along', label: 'Along',
        options: TEXT_ORIENTATION_OPTIONS,
        get: ns => self<typeof node>(ns).along ?? 'auto', set: (ns, value) => {
          if (value !== 'auto' && value !== 'x' && value !== 'y') return [...ns];
          const next = { ...self<typeof node>(ns) };
          if (value === 'auto') delete next.along; else next.along = value;
          return replace(ns, i, next);
        },
      });
      break;
    case 'draft':
      number('deg', 'Angle', '°', n => (n as typeof node).angle, (n, v) => ({ ...(n as typeof node), angle: v }));
      if (node.neutral !== undefined) number('neutral', 'Neutral coordinate', 'mm', (n, ctx) => ctx.num((n as typeof node).neutral!), (n, v) => ({ ...(n as typeof node), neutral: v }));
      break;
    case 'decimate': {
      type D = Extract<ModelNode, { kind: 'decimate' }>;
      const without = (n: D, k: 'maxError' | 'featureAngle' | 'ratio' | 'triangles') => { const o = { ...n }; delete o[k]; return o; };
      if (node.triangles !== undefined) {
        number('triangles', 'Target triangles', undefined, n => (n as D).triangles ?? 100, (n, v) => ({ ...without(n as D, 'ratio'), triangles: Math.max(4, Math.round(v)) }), { min: 4, max: 1_000_000 });
      } else {
        number('keep', 'Keep', '%', n => +(100 * ((n as D).ratio ?? 0.25)).toPrecision(6), (n, v) => ({ ...without(n as D, 'triangles'), ratio: v / 100 }));
      }
      number('maxError', 'Max error', 'mm', n => (n as D).maxError ?? 0, (n, v) => v > 0 ? { ...(n as D), maxError: v } : without(n as D, 'maxError'));
      number('crease', 'Crease angle', '°', n => (n as D).featureAngle ?? 0, (n, v) => v > 0 ? { ...(n as D), featureAngle: v } : without(n as D, 'featureAngle'));
      break;
    }
    case 'convert-mesh-to-cad': {
      type C = Extract<ModelNode, { kind: 'convert-mesh-to-cad' }>;
      number('planarAngle', 'Planar angle', '°', n => (n as C).planarAngle ?? 2.5, (n, v) => ({ ...(n as C), planarAngle: v }));
      number('smoothAngle', 'Smooth angle', '°', n => (n as C).smoothAngle ?? 42, (n, v) => ({ ...(n as C), smoothAngle: v }));
      break;
    }
    case 'fit-mesh-section': {
      type F = Extract<ModelNode, { kind: 'fit-mesh-section' }>;
      number('offset', 'Offset', 'mm', (n, ctx) => ctx.num((n as F).offset ?? 0), (n, v) => ({ ...(n as F), offset: v }));
      break;
    }
    case 'shell':
    case 'shell-corner':
      if (node.kind === 'shell' && scope?.doc?.direct === undefined && !scope?.doc?.instances?.length && shellOpening(nodes, i)) out.push(shellOpeningField(i));
      number('t', 'Wall', 'mm', (n, ctx) => ctx.num((n as typeof node).thickness), (n, v) => ({ ...(n as typeof node), thickness: v }));
      if (node.floorThickness !== undefined)
        number('floorThickness', 'Floor thickness', 'mm', n => (n as typeof node).floorThickness!,
          (n, v) => ({ ...(n as typeof node), floorThickness: v }));
      if (node.ceilingThickness !== undefined)
        number('ceilingThickness', 'Ceiling thickness', 'mm', n => (n as typeof node).ceilingThickness!,
          (n, v) => ({ ...(n as typeof node), ceilingThickness: v }));
      if (node.join !== undefined || canSetShellCorner(nodes, node.parent, node.open)) out.push(shellCornerField(i));
      break;
    case 'shell-walls':
      if ('version' in node && node.version === 2) {
        const wallNames = Object.keys(node.walls);
        for (const faceName of wallNames) {
          number(
            perFaceWallKey(faceName),
            perFaceWallLabel(faceName, wallNames),
            'mm',
            n => (n as Extract<ModelNode, { kind: 'shell-walls'; version: 2 }>).walls[faceName],
            (n, value) => {
              const cur = n as Extract<ModelNode, { kind: 'shell-walls'; version: 2 }>;
              return { ...cur, walls: { ...cur.walls, [faceName]: value } };
            },
          );
        }
        if (node.join !== undefined || canSetShellCorner(nodes, node.parent, node.open)) {
          out.push({
            kind: 'choice',
            key: 'join',
            label: 'Inner corner',
            options: shellCornerOptions,
            get: n => {
              const cur = self<ModelNode>(n);
              return cur.kind === 'shell-walls' && 'version' in cur && cur.version === 2 ? cur.join ?? 'default' : 'default';
            },
            set: (n, value) => {
              const cur = self<ModelNode>(n);
              if (cur.kind !== 'shell-walls' || !('version' in cur) || cur.version !== 2 || (value !== 'default' && value !== 'sharp' && value !== 'arc')) {
                return [...n];
              }
              const next = { ...cur };
              if (value === 'default') delete next.join;
              else next.join = value;
              return replace(n, i, next);
            },
          });
        }
        break;
      }
      for (const side of boxShellWalls) {
        const face = Object.keys(node.walls).find(name => sameWallNormal(node.sigs[name]?.d, side.normal));
        if (!face) continue;
        number(side.key, side.label, 'mm', n => (n as typeof node).walls[face],
          (n, value) => ({ ...(n as typeof node), walls: { ...(n as typeof node).walls, [face]: value } }));
      }
      break;
    default:
      return undefined;
  }
  return out;
}
