// R12c.7 (D162): connector envelopes from the user's rows (none built in), each citing its source or flagged an
// estimate — the opening a panel needs, the mating body's envelope, and the keep-out in front of the opening its plug
// and cable need. A composition of existing features: the opening's section (a stadium, a rounded rectangle or a
// circle) extruded and cut from the panel by the analytic Boolean; the body's section extruded along the opening's
// axis, seated at the opening's bottom. Its fit is a declared fit checked by exact Boolean overlap (as LIB2's): the
// body must touch nothing of the panel (`CONNECTOR_FIT`); its gaps across and how far it stands out are reported.
// The keep-out is a box in A6.3's form (a frame and a size) for the part's keep-out check.
//
// The opening's frame on a flat face: z the face's outward normal, x its width — the face's own x, world X projected
// on the face (world Y when the face is square to X), turned `rotation` degrees about z — and y = z × x.
import type { Brep } from '@barocss/cad/plugin';
import type { Point } from '@barocss/cad/plugin';
import { booleanAnalytic, faceGeometry } from '@barocss/cad/plugin';
import { brepMassProperties } from '@barocss/cad/plugin';
import { transformBrep, type BrepAffine } from '@barocss/cad/plugin';
import { extrudeSketchBrep, type MachineLoopSegment } from './machine-primitives.js';
import { cross } from '@barocss/cad/plugin';
import { isFrom, kernelRefusal, type KernelError } from '@barocss/cad/plugin';

export type ConnectorCode = 'INVALID_INPUT' | 'CONNECTOR_PLACEMENT' | 'CONNECTOR_FIT';
/** This module's refusal (R7.3a batch 2: the ConnectorError class folded, D279): a BarocssError, `details.source` 'connector'. */
export const connectorError = (code: ConnectorCode, detail: string) => kernelRefusal('connector', code, `connector: ${detail}`) as KernelError & { readonly code: ConnectorCode };
/** Whether something thrown is this module's refusal. */
export const isConnectorError = (e: unknown): e is KernelError & { readonly code: ConnectorCode } => isFrom<ConnectorCode>(e, 'connector');
const fail = (code: ConnectorCode, detail: string): never => { throw connectorError(code, detail); };
const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
const r6 = (x: number) => +x.toFixed(6);

export interface ConnectorSection { readonly shape: 'stadium' | 'rect' | 'round'; readonly width: number; readonly height: number; readonly cornerRadius?: number }
export interface ConnectorRow {
  readonly id: string; readonly name?: string;
  /** The opening: its section and how deep it is cut into the face. */
  readonly opening: ConnectorSection & { readonly depth: number };
  /** The mating body (a plug's envelope): its section and its length from the opening's bottom. */
  readonly body?: ConnectorSection & { readonly length: number };
  /** The space in front of the opening the plug and its cable need: grown by a margin round the body (or the opening), this deep. */
  readonly keepOut?: { readonly margin: number; readonly depth: number };
  readonly source?: string; readonly estimate?: boolean;
}
function sectionProblem(s: unknown, at: string, extra: string): string | null {
  if (typeof s !== 'object' || s === null) return `${at} must be { shape: stadium | rect | round, width, height, cornerRadius?, ${extra} }`;
  const o = s as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!['shape', 'width', 'height', 'cornerRadius', extra].includes(k)) return `${at}: unknown field ${k}`;
  if (!['stadium', 'rect', 'round'].includes(o.shape as string)) return `${at}: shape must be stadium, rect or round`;
  for (const k of ['width', 'height', extra]) if (!(num(o[k]) && (o[k] as number) > 0)) return `${at}: ${k} must be a number of mm above 0`;
  const w = o.width as number, h = o.height as number;
  if (o.shape === 'stadium' && !(w >= h)) return `${at}: a stadium's width ${w} is at least its height ${h} (its ends are half circles)`;
  if (o.shape === 'round' && w !== h) return `${at}: a round section's width and height are its diameter (${w} ≠ ${h})`;
  if (o.cornerRadius !== undefined && (o.shape !== 'rect' || !(num(o.cornerRadius) && (o.cornerRadius as number) >= 0 && (o.cornerRadius as number) < Math.min(w, h) / 2))) return `${at}: cornerRadius belongs to a rect, 0 to under half its smaller side`;
  return null;
}
/** Why a connector row is not one, or null. */
export function connectorRowProblem(r: unknown): string | null {
  if (typeof r !== 'object' || r === null || Array.isArray(r)) return 'a connector row is an object { id, opening, body?, keepOut?, source | estimate }';
  const o = r as Record<string, unknown>, at = typeof o.id === 'string' && o.id.trim() ? `connector row ${o.id}` : '';
  if (!at) return 'a connector row needs an id';
  for (const k of Object.keys(o)) if (!['id', 'name', 'opening', 'body', 'keepOut', 'source', 'estimate'].includes(k)) return `${at}: unknown field ${k}`;
  const p = sectionProblem(o.opening, `${at}: opening`, 'depth') ?? (o.body === undefined ? null : sectionProblem(o.body, `${at}: body`, 'length'));
  if (p) return p;
  const op = o.opening as ConnectorSection, b = o.body as ConnectorSection | undefined;
  if (b && !(b.width <= op.width && b.height <= op.height)) return `${at}: the body ${b.width} × ${b.height} is larger than its opening ${op.width} × ${op.height}`;
  const k = o.keepOut as Record<string, unknown> | undefined;
  if (k !== undefined && !(typeof k === 'object' && k !== null && num(k.margin) && (k.margin as number) >= 0 && num(k.depth) && (k.depth as number) > 0 && Object.keys(k).every(x => x === 'margin' || x === 'depth'))) return `${at}: keepOut must be { margin (0 or more), depth (above 0) }`;
  if ((o.source !== undefined) === (o.estimate === true)) return `${at}: cite its source or say estimate: true — ${o.source !== undefined ? 'not both' : 'never neither'}`;
  if (o.source !== undefined && typeof o.source !== 'string') return `${at}: source must be text`;
  return null;
}
/** A section's area in closed form: a stadium (w − h)h + πh²/4, a rounded rectangle wh − (4 − π)r², a circle πw²/4. */
export function connectorSectionArea(s: ConnectorSection): number {
  const w = s.width, h = s.height, r = s.cornerRadius ?? 0;
  return s.shape === 'stadium' ? (w - h) * h + Math.PI * h * h / 4 : s.shape === 'round' ? Math.PI * w * w / 4 : w * h - (4 - Math.PI) * r * r;
}
/** The section as a closed sketch loop about the origin, x along its width (counter-clockwise). */
function loop(s: ConnectorSection): MachineLoopSegment[] {
  const w = s.width / 2, h = s.height / 2;
  const arc = (x: number, y: number, cx: number, cy: number): MachineLoopSegment => ({ kind: 'arc', start: [x, y], center: [cx, cy], direction: 'ccw' });
  const line = (x: number, y: number): MachineLoopSegment => ({ kind: 'line', start: [x, y] });
  if (s.shape === 'round') return [arc(w, 0, 0, 0), arc(-w, 0, 0, 0)];
  if (s.shape === 'stadium') { const a = w - h; return a > 0 ? [line(-a, -h), arc(a, -h, a, 0), line(a, h), arc(-a, h, -a, 0)] : [arc(w, 0, 0, 0), arc(-w, 0, 0, 0)]; }
  const r = s.cornerRadius ?? 0;
  if (!r) return [line(-w, -h), line(w, -h), line(w, h), line(-w, h)];
  return [
    line(-w + r, -h),
    arc(w - r, -h, w - r, -h + r),
    line(w, -h + r),
    arc(w, h - r, w - r, h - r),
    line(w - r, h),
    arc(-w + r, h, -w + r, h - r),
    line(-w, h - r),
    arc(-w, -h + r, -w + r, -h + r),
  ];
}
/** A section extruded `height` along +Z from `z0`, its faces named under `id`. */
function prism(id: string, s: ConnectorSection, z0: number, height: number, tag: string): Brep {
  const segs = loop(s), sub = `${id}__${tag}`;
  const extruded = extrudeSketchBrep(sub, { profile: 'loop', segments: segs, plane: { origin: [0, 0, z0], normal: [0, 0, 1], xAxis: [1, 0, 0] }, sideTags: { outer: segs.map((_, i) => `${tag}${i + 1}`) } }, height);
  const prefix = `${sub}.side[`;
  return transformBrep(extruded, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
    nm => nm.split('|').map(q => q.startsWith(prefix) ? `${id}.${q.slice(prefix.length, q.indexOf(']'))}${q.slice(q.indexOf(']') + 1)}` : q.startsWith(`${sub}.`) ? `${id}.${tag}.${q.slice(sub.length + 1)}` : q).join('|'));
}
const vol = (b: Brep) => brepMassProperties(b, 1, { quadratureSegments: 12 }).volume;
const unit = (v: readonly number[]): Point => { const n = Math.hypot(v[0], v[1], v[2]); return [v[0] / n, v[1] / n, v[2] / n]; };
/** The opening's frame on a face of outward normal n at `origin`: x the face's width direction turned `rotation` about n. */
export function connectorFrame(origin: readonly number[], normal: readonly number[], rotation = 0): { readonly origin: Point; readonly x: Point; readonly y: Point; readonly z: Point } {
  const z = unit(normal), ref: Point = Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], d = ref[0] * z[0] + ref[1] * z[1] + ref[2] * z[2];
  const x0 = unit([ref[0] - d * z[0], ref[1] - d * z[1], ref[2] - d * z[2]]), y0 = cross(z, x0), c = Math.cos(rotation * Math.PI / 180), s = Math.sin(rotation * Math.PI / 180);
  const x: Point = [c * x0[0] + s * y0[0], c * x0[1] + s * y0[1], c * x0[2] + s * y0[2]];
  return { origin: [origin[0], origin[1], origin[2]], x, y: cross(z, x), z };
}
const affine = (f: ReturnType<typeof connectorFrame>): BrepAffine => ({ matrix: [f.x[0], f.y[0], f.z[0], f.x[1], f.y[1], f.z[1], f.x[2], f.y[2], f.z[2]], offset: f.origin });

/**
 * The keep-out in front of an opening (A6.3's form: a box from its frame's origin along x, normal × x and normal): the
 * body's section (or the opening's) grown by the row's margin, the row's depth out from the seated body's front (or the
 * face, with no body); none without a keepOut.
 */
export function connectorKeepOut(row: ConnectorRow, center: readonly number[], normal: readonly number[], rotation = 0): ConnectorReport['keepOut'] {
  const ko = row.keepOut;
  if (!ko) return undefined;
  // (From the seated body's front — the plug itself fills the space up to there — or from the face without a body: the
  // panel and the plug then only touch it, and neither enters it.)
  const f = connectorFrame(center, normal, rotation), around = row.body ?? row.opening, W = around.width + 2 * ko.margin, H = around.height + 2 * ko.margin;
  const out = row.body ? Math.max(0, row.body.length - row.opening.depth) : 0;
  const o: Point = [0, 1, 2].map(k => center[k] - W / 2 * f.x[k] - H / 2 * f.y[k] + out * f.z[k]) as Point;
  return { frame: { origin: o, normal: f.z, xAxis: f.x }, size: [W, H, ko.depth], clearance: 0 };
}
export interface ConnectorReport {
  readonly generator: 'connector@0'; readonly row: string; readonly name?: string; readonly estimate: boolean; readonly source?: string;
  readonly opening: ConnectorSection & { readonly depth: number; readonly area: number };
  readonly frame: { readonly origin: Point; readonly x: Point; readonly y: Point; readonly z: Point };
  /** The body seated in the opening: its gaps across (each side), how far it stands out of the face, its overlap with the panel. */
  readonly body?: ConnectorSection & { readonly length: number; readonly area: number; readonly gapWidth: number; readonly gapHeight: number; readonly standsOut: number; readonly overlap?: number };
  /** In A6.3's form: a box from its frame's origin along x, normal × x and normal. */
  readonly keepOut?: { readonly frame: { readonly origin: Point; readonly normal: Point; readonly xAxis: Point }; readonly size: readonly [number, number, number]; readonly clearance: 0 };
  readonly envelopeOnly: true;
}
export interface ConnectorSpec { readonly row: ConnectorRow; readonly face: string; readonly center: readonly number[]; readonly rotation?: number }
/** The opening cut into `target` at its flat face, centred at `center`, and the report (with the keep-out). */
export function connectorOpening(target: Brep, spec: ConnectorSpec, id: string): { readonly brep: Brep; readonly report: ConnectorReport } {
  const p = connectorRowProblem(spec.row); if (p) fail('INVALID_INPUT', p);
  const row = spec.row, face = target.faces.find(f => f.name === spec.face) ?? target.faces.find(f => f.name?.replace(/#\d+$/, '') === spec.face) ?? fail('INVALID_INPUT', `no face ${spec.face}`);
  const g = faceGeometry(face);
  if (g.kind !== 'plane') fail('CONNECTOR_PLACEMENT', `${spec.face} is not flat: an opening is cut into a flat face`);
  const pl = g as Extract<typeof g, { kind: 'plane' }>, c = spec.center;
  if (!(Array.isArray(c) && c.length === 3 && c.every(num))) fail('INVALID_INPUT', 'center must be a point [x, y, z] on the face');
  const off = (c[0] - pl.o[0]) * pl.n[0] + (c[1] - pl.o[1]) * pl.n[1] + (c[2] - pl.o[2]) * pl.n[2];
  if (Math.abs(off) > 1e-6) fail('CONNECTOR_PLACEMENT', `the opening's centre is ${r6(off)} mm off the face's plane`);
  const f = connectorFrame(c, pl.n, spec.rotation ?? 0), op = row.opening;
  // (The cutter from the face down its depth, and a hair proud of it so the cut is clean at the face.)
  const cutter = transformBrep(prism(id, op, -op.depth, op.depth + 1, 'opening'), affine(f));
  const area = connectorSectionArea(op);
  const before = vol(target), brep = booleanAnalytic(target, cutter, 'difference'), removed = before - vol(brep), want = area * op.depth;
  if (Math.abs(removed - want) > 1e-6 * Math.max(1, want)) {
    // Distinguish (a) lateral run-off / off-body placement from (b) a clean through-wall cutout
    // on a thin injection shell (wallThickness < op.depth, #5315) using a shallow surface probe slice.
    const effDepth = area > 0 ? removed / area : 0;
    let fitsFace = false;
    if (effDepth > 1e-4) {
      const probeDepth = Math.min(op.depth * 0.5, 0.05, effDepth * 0.5);
      const probe = transformBrep(prism(`${id}__probe`, op, -probeDepth, probeDepth + 0.5, 'opening'), affine(f));
      const probeRemoved = before - vol(booleanAnalytic(target, probe, 'difference'));
      const probeWant = area * probeDepth;
      fitsFace = Math.abs(probeRemoved - probeWant) <= 1e-4 * Math.max(1, probeWant);
    }
    if (!fitsFace) {
      fail('CONNECTOR_PLACEMENT', `the opening runs off the face (it took ${r6(removed)} mm³ of the ${r6(want)} its full section and depth would): move it onto the face, or the panel is thinner than its depth`);
    }
  }
  const b = row.body;
  const body = b ? { ...b, area: connectorSectionArea(b), gapWidth: (op.width - b.width) / 2, gapHeight: (op.height - b.height) / 2, standsOut: b.length - op.depth } : undefined;
  const keepOut = connectorKeepOut(row, c, pl.n, spec.rotation ?? 0);
  return { brep, report: { generator: 'connector@0', row: row.id, ...(row.name ? { name: row.name } : {}), estimate: row.estimate === true, ...(row.source ? { source: row.source } : {}), opening: { ...op, area }, frame: f, ...(body ? { body } : {}), ...(keepOut ? { keepOut } : {}), envelopeOnly: true } };
}
/** The body's envelope seated in its opening (from the opening's bottom, `length` out along its axis), and its overlap with the panel (the declared fit). */
export function connectorBody(panel: Brep, report: ConnectorReport, id: string): { readonly brep: Brep; readonly overlap: number } {
  const b = report.body ?? fail('INVALID_INPUT', `the connector row ${report.row} has no body`), f = report.frame;
  const brep = transformBrep(prism(id, b, -report.opening.depth, b.length, 'body'), affine(f));
  let overlap = 0;
  try { const both = booleanAnalytic(panel, brep, 'intersection'); overlap = both.bodies.length ? vol(both) : 0; } catch (cause) { if (!(cause instanceof Error && /empty|no solid|nothing/i.test(cause.message))) throw cause; overlap = 0; }
  if (overlap > 1e-6) fail('CONNECTOR_FIT', `the body overlaps the panel by ${r6(overlap)} mm³: it does not fit its opening (the declared fit is touching at most)`);
  return { brep, overlap: overlap };
}

/** Built-in standard connector catalog rows with explicit datasheet source citations or estimate flags (#4481). */
export const BUILTIN_CONNECTOR_ROWS: readonly ConnectorRow[] = [
  {
    id: 'usb-c-receptacle',
    name: 'USB Type-C Receptacle',
    opening: { shape: 'stadium', width: 9.0, height: 3.2, depth: 3.0 },
    body: { shape: 'stadium', width: 8.34, height: 2.56, length: 6.5 },
    keepOut: { margin: 2.0, depth: 18.0 },
    source: 'USB Type-C Cable and Connector Specification Release 2.3 (Section 3.2.1 receptacle interface 8.34 x 2.56 mm; typical panel cutout clearance)',
  },
  {
    id: 'hdmi-type-a',
    name: 'HDMI Type A Receptacle',
    opening: { shape: 'rect', width: 15.0, height: 5.5, cornerRadius: 0.5, depth: 3.0 },
    body: { shape: 'rect', width: 14.0, height: 4.55, cornerRadius: 0.3, length: 9.5 },
    keepOut: { margin: 2.5, depth: 25.0 },
    source: 'HDMI Specification 2.1 (Type A plug envelope ~14.0 x 4.55 mm; panel cutout clearance)',
  },
  {
    id: 'rj45-8p8c',
    name: 'RJ45 8P8C Modular Jack',
    opening: { shape: 'rect', width: 16.4, height: 14.0, cornerRadius: 0.4, depth: 3.0 },
    body: { shape: 'rect', width: 15.8, height: 13.5, cornerRadius: 0.2, length: 16.0 },
    keepOut: { margin: 2.0, depth: 30.0 },
    source: 'IEC 60603-7 (8P8C modular jack nominal panel opening ~15.8 x 13.5 mm)',
  },
  {
    id: 'usb-a-receptacle',
    name: 'USB Standard-A Receptacle',
    opening: { shape: 'rect', width: 13.2, height: 5.6, cornerRadius: 0.3, depth: 3.0 },
    body: { shape: 'rect', width: 12.0, height: 4.5, cornerRadius: 0.2, length: 12.0 },
    keepOut: { margin: 2.0, depth: 25.0 },
    source: 'USB 3.2 Specification (Standard-A receptacle nominal interface 12.0 x 4.5 mm; panel cutout clearance)',
  },
  {
    id: 'dc-barrel-5.5x2.1',
    name: 'DC Barrel Jack 5.5x2.1 mm Panel Mount',
    opening: { shape: 'round', width: 8.0, height: 8.0, depth: 3.0 },
    body: { shape: 'round', width: 7.2, height: 7.2, length: 10.0 },
    keepOut: { margin: 2.0, depth: 20.0 },
    estimate: true,
  },
  {
    id: 'audio-3.5mm',
    name: '3.5 mm Audio Jack Panel Mount',
    opening: { shape: 'round', width: 6.2, height: 6.2, depth: 3.0 },
    body: { shape: 'round', width: 5.8, height: 5.8, length: 12.0 },
    keepOut: { margin: 1.5, depth: 20.0 },
    estimate: true,
  },
];

/** Lookup a built-in connector row by exact id (case-insensitive). */
export function getBuiltinConnectorRow(id: string): ConnectorRow | undefined {
  const key = id.trim().toLowerCase();
  return BUILTIN_CONNECTOR_ROWS.find(row => row.id.toLowerCase() === key);
}
