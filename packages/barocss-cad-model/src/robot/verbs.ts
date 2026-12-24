import { looksDocOf } from '../assembly/looks';
import { cutDocOf, withCutNodes } from '../assembly/cuts';
import { convexHull, type GearPlacement } from '@barocss/cad';
import type { StudioDoc } from '../doc/types';
import { placeBody, type BodyResult, type EvalResult } from '../engine/evaluate';
import { BASE } from '../assembly/mates';
import { tablesFor } from '../assembly/faces';
import { solveDoc } from '../assembly/edit';
import { eulerOf, rotationMatrix } from '../engine/placement';
import { composeInto, forwardKinematics, gearPairAt } from './fk';
import { framePoses } from './frames';
import { treeInertia, type LinkInertia, type V3 } from './inertia';
import { exportUrdf, withoutCams, type UrdfExportOptions, type UrdfResult } from './urdf';
import { exportMjcf, type MjcfClosure, type MjcfExportOptions, type MjcfResult } from './mjcf';
import { closeLoops, closureOfDoc, loopCloserOf, loopResidual, type LoopCloser } from './loop';
import { checkMaxSamples, sweepLinks, sweepPath, type SweepLink, type SweepResult } from './sweep';
import { gravityTorques, linkBodies, linkMasses, moveTorques, type MoveLimits } from './dynamics';
import { sizeActuators, sizeCoupled, type Motor, type Reducer } from './actuators';
import type { ProfileKind } from './profile';
import { jointTreeOf, readRobot, type JointSettings, type JointTree, type RobotSettings } from './joints';
import { r6 } from '../util/round';
import { isRefusal, refusal, refused } from '../engine/refusal';
import { checkPath, duration, motionNamed, poseAt, timedPathOf, type Motion, type MotionPath } from './motion';
import { CCD_TOLERANCE, sweepTimed, timeAt, timePath, type TimedPath } from './ccd';
import { gravityIn, gravityJson, moveJson, PUBLIC_GRAVITY, pathClearanceJson, timedClearanceJson } from './reports';
import { moveArgs } from './native/duty';
import { jointValuesIn, jointValuesOut } from './units';
export { jointValuesIn, jointValuesOut } from './units';

type Evaluate = (doc: StudioDoc) => Promise<EvalResult | null>;
export interface RobotView { readonly doc: StudioDoc; readonly bodies: readonly BodyResult[]; readonly parts: ReadonlyMap<string, readonly BodyResult[]> }

export async function robotViewOf(doc: StudioDoc, bodies: readonly BodyResult[], evaluate: Evaluate): Promise<RobotView> {
  const parts = new Map<string, readonly BodyResult[]>();
  const solved = solveDoc(doc).doc;
  for (const inst of solved.instances ?? []) { const r = await evaluate(cutDocOf(inst, solved)); parts.set(inst.id, r?.ok ? r.bodies : []); }
  return { doc, bodies, parts };
}
export const viewWith = (view: RobotView, doc: StudioDoc): RobotView => ({ ...view, doc });

export function treeOf(view: RobotView): JointTree {
  const solved = solveDoc(view.doc), gearsOf = (bs: readonly BodyResult[]) => bs.flatMap(b => (b.gear ? [b.gear] : [])), gears = new Map<string, GearPlacement[]>([[BASE, gearsOf(view.bodies)]]);
  for (const inst of solved.doc.instances ?? []) gears.set(inst.id, gearsOf(view.parts.get(inst.id) ?? []));
  const baseHasSolid = view.bodies.length > 0 ? view.bodies.some(b => b.volume !== null && b.volume > 0) : undefined;
  return jointTreeOf(solved.doc, { instances: solved.doc.instances ?? [], problems: solved.problems }, tablesFor(solved.doc), p => gears.get(p) ?? [], { baseHasSolid });
}
export function partsOf(view: RobotView) {
  const solved = solveDoc(view.doc).doc;
  return (p: string) => {
    if (p === BASE) return { doc: view.doc, bodies: view.bodies, position: [0, 0, 0], rotation: [0, 0, 0] };
    const i = solved.instances?.find(x => x.id === p);
    return i
      ? {
          doc: withCutNodes(looksDocOf(i), i, solved),
          bodies: view.parts.get(p) ?? [],
          position: i.position,
          rotation: i.rotation,
          ...(i.physicalOverride ? { physicalOverride: i.physicalOverride } : {}),
          ...(i.collisionOverride ? { collisionOverride: i.collisionOverride } : {}),
        }
      : null;
  };
}
export function sweepLinksOf(view: RobotView, t: JointTree): SweepLink[] {
  const solved = solveDoc(view.doc).doc, world = new Map<string, readonly BodyResult[]>([[BASE, view.bodies]]);
  for (const i of solved.instances ?? []) world.set(i.id, (view.parts.get(i.id) ?? []).map(b => placeBody({ ...b, mesh: { ...b.mesh, positions: b.mesh.positions.slice(), normals: b.mesh.normals.slice(), edgeLines: b.mesh.edgeLines.slice() } }, rotationMatrix(i.rotation), i.position)));
  return sweepLinks(t, p => world.get(p), pts => convexHull(pts).positions);
}

export function closedValues(view: RobotView, values: Readonly<Record<string, number>>, t: JointTree = treeOf(view)): { values: Record<string, number>; closed: { drivers: string[]; solved: string[]; residual: number } | null } {
  const c = loopCloserOf(view.doc, t);
  if (!c) return { values: { ...values }, closed: null };
  const drivers = Object.keys(values).filter(k => c.all.includes(k)), out = closeLoops(t, c, Object.fromEntries(drivers.map(k => [k, values[k]])));
  return { values: { ...values, ...out.q }, closed: { drivers, solved: c.free.filter(k => !drivers.includes(k)), residual: out.residual } };
}

export function poseOf(view: RobotView, given: Readonly<Record<string, number>>, t: JointTree = treeOf(view), close = true) {
  const unknownKeys = Object.keys(given).filter(k => !t.joints.some(j => j.key === k));
  const { values, closed } = unknownKeys.length || !close ? { values: { ...given }, closed: null } : closedValues(view, given, t);
  const fk = forwardKinematics(t, values), solved = solveDoc(view.doc).doc, r = (v: number) => Math.round(v * 1e6) / 1e6 + 0;
  const links = t.links.filter(l => l.part !== null).flatMap(l => {
    const m = fk.motions.get(l.id); if (!m) return [];
    const inst = solved.instances?.find(i => i.id === l.id), M = { R: Float64Array.from(inst ? rotationMatrix(inst.rotation) : [1, 0, 0, 0, 1, 0, 0, 0, 1]), t: Float64Array.from(inst ? inst.position : [0, 0, 0]) };
    const pose = composeInto({ R: new Float64Array(9), t: new Float64Array(3) }, m, M);
    return [{ link: l.id, name: l.name, position: [...pose.t].map(r), rotation: eulerOf([...pose.R] as never).map(r) }];
  });
  const gears = t.couplings.map(c => { const at = gearPairAt(c, fk.values), home = gearPairAt(c, {}); return { leader: c.leader, follower: c.follower, phase: r(at.phase), homePhase: r(home.phase), held: Math.abs(at.phase - home.phase) < 1e-6, backlash: r(at.backlash) }; });
  const frames = [...framePoses(t, fk.motions)].map(([frame, p]) => ({ frame, link: t.frames!.find(f => f.name === frame)!.link, position: p.o.map(r), rotation: eulerOf(p.R).map(r) }));
  return { unknown: fk.unknown, reply: { values: fk.values, links, ...(frames.length ? { frames } : {}), gears, out_of_limits: fk.outOfLimits, ...(closed ? { loops: { drivers: closed.drivers, solved: closed.solved, residual: closed.residual } } : {}) } };
}

export function notCertified(at: number, least: number | undefined, coordinate: 'path' | 'time'): string {
  return `the sweep ran out of its sample budget at ${coordinate === 'path' ? 's' : 't'} = ${r6(at)}${coordinate === 'time' ? ' s' : ''} (least clearance ${least === undefined ? 'none met' : `${r6(least)} mm`}); the rest of the path is unchecked`;
}

/** sweep_path's reply: a straight joint move checked for contact between the links (or chord-closed along kinematic loops when `o.close` is true). */
export function sweepOf(view: RobotView, from: Readonly<Record<string, number>>, to: Readonly<Record<string, number>>, t: JointTree = treeOf(view), o: { maxSamples?: number; close?: boolean } = {}) {
  if (o.maxSamples !== undefined) checkMaxSamples(o.maxSamples);
  let closer: LoopCloser | null = null;
  if (o.close && t.loops.length) {
    try {
      closer = loopCloserOf(view.doc, t);
    } catch (e) {
      if (!isRefusal(e, 'LOOP_MATE_UNSUPPORTED') && !isRefusal(e, 'CAM_IN_LOOP')) throw e;
    }
  }
  if (closer) {
    const links = sweepLinksOf(view, t);
    const loopDrvFrom = Object.fromEntries(Object.keys(from).filter(k => closer.all.includes(k)).map(k => [k, from[k]]));
    const loopDrvTo = Object.fromEntries(Object.keys(to).filter(k => closer.all.includes(k)).map(k => [k, to[k]]));
    const c0 = closeLoops(t, closer, loopDrvFrom, {});
    closeLoops(t, closer, loopDrvTo, c0.q);

    const passiveSet = new Set(closer.free.filter(k => !closer.drivers.includes(k)));
    const interpKeys = [...new Set([...Object.keys(from), ...Object.keys(to)])].filter(k => !passiveSet.has(k));
    const turnOf = (k: string) => t.joints.find(j => j.key === k)?.type !== 'prismatic';
    const span = Math.max(
      0,
      ...interpKeys.map(k => Math.abs((to[k] ?? 0) - (from[k] ?? 0)) / (turnOf(k) ? CHORD_TURN : CHORD_SLIDE)),
    );
    const n = Math.max(1, Math.ceil(span));
    let prev: Record<string, number> = { ...from, ...c0.q };
    let qa: Record<string, number> = prev;
    let samples = 0, chords = 0, worst = 0;
    let pairsCount = 0;
    const skipped: SweepResult['skipped'] = [], designed: SweepResult['designed'] = [];
    let min: SweepResult['minClearance'] = null;

    for (let i = 1; i <= n; i++) {
      const u = i / n;
      const interp = Object.fromEntries(interpKeys.map(k => [k, (from[k] ?? 0) + u * ((to[k] ?? 0) - (from[k] ?? 0))]));
      const drv = Object.fromEntries(Object.keys(interp).filter(k => closer.all.includes(k)).map(k => [k, interp[k]]));
      const cb = closeLoops(t, closer, drv, prev);
      const qb: Record<string, number> = { ...interp, ...cb.q };
      prev = qb;
      const mid = Object.fromEntries(Object.keys({ ...qa, ...qb }).map(k => [k, ((qa[k] ?? 0) + (qb[k] ?? 0)) * 0.5]));
      worst = Math.max(worst, loopResidual(t, closer, mid));
      chords++;
      const r = sweepPath(t, links, qa, qb, o.maxSamples !== undefined ? { maxSamples: o.maxSamples } : {});
      const mapS = (localS: number) => (i - 1 + localS) / n;
      samples += r.samples;
      pairsCount = Math.max(pairsCount, r.pairs.length);
      for (const x of r.skipped) if (!skipped.some(y => y.links.join() === x.links.join())) skipped.push(x);
      for (const x of r.designed) if (!designed.some(y => y.links.join() === x.links.join())) designed.push(x);
      if (r.minClearance && (!min || r.minClearance.mm < min.mm)) {
        min = { mm: r.minClearance.mm, s: mapS(r.minClearance.s), links: r.minClearance.links };
      }
      if (r.exhausted) {
        const exS = mapS(r.exhausted.s);
        return {
          reply: {
            clear: false,
            exhausted: { s: r6(exS), samples: r.exhausted.samples, reason: 'sample budget' },
            minClearance: pathClearanceJson(min),
            samples,
            pairs: pairsCount,
            skipped,
            designed,
            loops: { chords, chordResidual: Number(worst.toPrecision(3)) },
          },
          summary: `not certified: ${notCertified(exS, min?.mm, 'path')}`,
        };
      }
      if (r.contact) {
        const ctS = mapS(r.contact.s);
        return {
          rawContactValues: r.contact.values as Readonly<Record<string, number>>,
          reply: {
            clear: false,
            contact: {
              s: r6(ctS),
              values: Object.fromEntries(Object.entries(r.contact.values).map(([k, v]) => [k, r6(v)])),
              links: r.contact.links,
            },
            minClearance: pathClearanceJson(min),
            samples,
            pairs: pairsCount,
            skipped,
            designed,
            loops: { chords, chordResidual: Number(worst.toPrecision(3)) },
          },
          summary: `contact ${r.contact.links.join('–')} at s ${r6(ctS)}`,
        };
      }
      qa = qb;
    }
    return {
      reply: {
        clear: true,
        minClearance: pathClearanceJson(min),
        samples,
        pairs: pairsCount,
        skipped,
        designed,
        loops: { chords, chordResidual: Number(worst.toPrecision(3)) },
      },
      summary: `clear (${samples} steps)`,
    };
  }
  const r = sweepPath(t, sweepLinksOf(view, t), from, to, o.maxSamples !== undefined ? { maxSamples: o.maxSamples } : {});
  return { ...(r.contact ? { rawContactValues: r.contact.values as Readonly<Record<string, number>> } : {}),
    reply: { clear: r.clear, ...(r.contact ? { contact: { s: r6(r.contact.s), values: Object.fromEntries(Object.entries(r.contact.values).map(([k, v]) => [k, r6(v)])), links: r.contact.links } } : {}), ...(r.exhausted ? { exhausted: { s: r6(r.exhausted.s), samples: r.exhausted.samples, reason: 'sample budget' } } : {}), minClearance: pathClearanceJson(r.minClearance), samples: r.samples, pairs: r.pairs.length, skipped: r.skipped, designed: r.designed },
    summary: r.clear ? `clear (${r.samples} steps)` : r.exhausted ? `not certified: ${notCertified(r.exhausted.s, r.minClearance?.mm, 'path')}` : `contact ${r.contact!.links.join('–')} at s ${r6(r.contact!.s)}` };
}

export function inertiaOf(view: RobotView, t: JointTree = treeOf(view)): LinkInertia[] {
  return treeInertia(t, partsOf(view));
}
export function gravityRawOf(view: RobotView, values: Readonly<Record<string, number>>, g: readonly [number, number, number], t: JointTree = treeOf(view)) {
  const closer = t.loops.length ? loopCloserOf(view.doc, t) : null;
  const closed = closer ? closedValues(view, values, t).values : values;
  return gravityTorques(t, linkMasses(t, partsOf(view)), closed, g as [number, number, number], closer);
}
export function moveRawOf(view: RobotView, mv: Move, t: JointTree = treeOf(view), g?: readonly [number, number, number]) {
  const closer = t.loops.length ? loopCloserOf(view.doc, t) : null;
  if (closer) {
    const d0 = Object.fromEntries(Object.keys(mv.from).filter(k => closer.all.includes(k)).map(k => [k, mv.from[k]]));
    const d1 = Object.fromEntries(Object.keys(mv.to).filter(k => closer.all.includes(k)).map(k => [k, mv.to[k]]));
    const c0 = closeLoops(t, closer, d0, {});
    closeLoops(t, closer, d1, c0.q);
  }
  return moveTorques(t, linkBodies(t, partsOf(view)), mv.from, mv.to, mv.profile, mv.limits, g as [number, number, number] | undefined, closer);
}
export function gravityOf(view: RobotView, args: Record<string, unknown>, t: JointTree = treeOf(view)) {
  const keys = new Set(t.joints.map(j => j.key)), given = (args.values ?? {}) as Record<string, unknown>;
  if (!given || typeof given !== 'object' || Array.isArray(given) || Object.values(given).some(v => typeof v !== 'number' || !Number.isFinite(v))) throw refusal('BAD_VALUES', '"values" is {joint key: number}.');
  const bad = Object.keys(given).filter(k => !keys.has(k)); if (bad.length) throw refusal('BAD_VALUES', `No joint ${bad.join(', ')}; joints: ${[...keys].join(', ') || 'none'}.`);
  const g = args.g === undefined ? [0, 0, -PUBLIC_GRAVITY] : args.g;
  if (!Array.isArray(g) || g.length !== 3 || g.some(x => typeof x !== 'number' || !Number.isFinite(x))) throw refusal('BAD_VALUES', '"g" is [x, y, z] in mm/s².');
  const siG = gravityIn(g as [number, number, number]);
  return gravityJson(t, gravityRawOf(view, jointValuesIn(t, given as Record<string, number>), siG, t), siG);
}
export interface Move { from: Record<string, number>; to: Record<string, number>; profile: ProfileKind; limits: (k: string) => MoveLimits }
export function movesOf(view: RobotView, args: Record<string, unknown>, t: JointTree = treeOf(view)) {
  const mv = moveArgs(t, args); if ('error' in mv) throw refusal('BAD_VALUES', mv.error);
  const g = args.g === undefined ? [0, 0, -PUBLIC_GRAVITY] : args.g;
  if (!Array.isArray(g) || g.length !== 3 || g.some(x => typeof x !== 'number' || !Number.isFinite(x))) throw refusal('BAD_VALUES', '"g" is [x, y, z] in mm/s².');
  const siG = gravityIn(g as [number, number, number]);
  return moveJson(t, moveRawOf(view, mv, t, siG), siG);
}
export function sizeOf(view: RobotView, mv: Move, so: { motors: readonly Motor[]; reducers: readonly Reducer[]; dwell?: number; life?: number; inertiaRatio?: number; estop?: number; g?: V3 }, coupled: boolean, t: JointTree = treeOf(view)) {
  const bodies = linkBodies(t, partsOf(view)), cs = coupled ? sizeCoupled(t, bodies, mv.from, mv.to, mv.profile, mv.limits, so) : null;
  return { sizing: cs ? cs.sizing : sizeActuators(t, bodies, mv.from, mv.to, mv.profile, mv.limits, so), coupled: cs };
}
export function urdfOf(view: RobotView, name: string, t: JointTree = treeOf(view), o: UrdfExportOptions & { leaveOut?: readonly 'cam'[] } = {}): UrdfResult {
  const w = o.leaveOut?.includes('cam') ? withoutCams(t) : { tree: t, notes: [] }, out = exportUrdf(w.tree, partsOf(view), name, o);
  return out.ok && w.notes.length ? { ...out, notes: [...out.notes, ...w.notes] } : out;
}
export function mjcfOf(view: RobotView, name: string, t0: JointTree = treeOf(view), o: MjcfExportOptions & { leaveOut?: readonly 'cam'[] } = {}): MjcfResult {
  const w = o.leaveOut?.includes('cam') ? withoutCams(t0) : { tree: t0, notes: [] }, t = w.tree, closures: MjcfClosure[] = [], left: string[] = [];
  for (const l of t.loops) { try { closures.push(closureOfDoc(view.doc, t, l)); } catch (e) { left.push(`${l.parts.join('–')}: ${e instanceof Error ? e.message : String(e)}`); } }
  const out = exportMjcf(t, partsOf(view), name, closures, o);
  return out.ok && (left.length || w.notes.length) ? { ...out, notes: [...out.notes, ...left.map(x => `loop not written (${x})`), ...w.notes] } : out;
}

export function withJoints(doc: StudioDoc, o: { base?: string; joints?: Readonly<Record<string, JointSettings | null>> }): StudioDoc {
  const was = readRobot(doc.robot), next: RobotSettings = { version: 1, ...(was.base ? { base: was.base } : {}), joints: { ...(was.joints ?? {}) }, ...(was.frames ? { frames: was.frames } : {}), ...(was.motions ? { motions: was.motions } : {}) };
  if (o.base !== undefined) { if (o.base === BASE) delete next.base; else next.base = o.base; }
  for (const [key, s] of Object.entries(o.joints ?? {})) { if (s === null) delete next.joints![key]; else next.joints![key] = { ...s }; }
  if (!Object.keys(next.joints!).length) delete next.joints;
  const robot = next.base || next.joints || next.frames || next.motions ? next : undefined, out = { ...doc };
  if (robot) out.robot = robot; else delete out.robot;
  return out;
}

const DEG = Math.PI / 180;
const turning = (t: JointTree, key: string) => { const j = t.joints.find(x => x.key === key); return j?.type === 'revolute' || j?.type === 'continuous'; };

const round9 = (x: number) => Math.round(x * 1e9) / 1e9 + 0;
function checkLimits(t: JointTree, v: Readonly<Record<string, number>>, at: string) {
  for (const [key, x] of Object.entries(v)) {
    const j = t.joints.find(y => y.key === key), l = j?.limit; if (!l) continue;
    const k = turning(t, key) ? 1 / DEG : 1, u = k === 1 ? ' mm' : '°', lo = l.lower !== undefined ? l.lower * k : -Infinity, up = l.upper !== undefined ? l.upper * k : Infinity;
    if (x < lo - 1e-9 || x > up + 1e-9) throw refusal('JOINT_LIMIT', `${at}${key} = ${round9(x)}${u} is outside its limits ${Number.isFinite(lo) ? `${round9(lo)}${u}` : '−∞'} to ${Number.isFinite(up) ? `${round9(up)}${u}` : '∞'}`);
  }
}
export function setPose(view: RobotView, values: Readonly<Record<string, number>>, t: JointTree = treeOf(view)) {
  checkLimits(t, values, '');
  const rad = jointValuesIn(t, values), bad = checkPath(t, { waypoints: [{}, rad], profile: 'trapezoid', limits: { default: { v: 1, a: 1 } } }).filter(p => p.code !== 'LIMITS_MISSING');
  if (bad.length) throw refused(bad[0]);
  const p = poseOf(view, rad, t);
  return { ...p.reply, values: jointValuesOut(t, p.reply.values) };
}
export function withWaypoint(view: RobotView, o: { motion: string; values?: Readonly<Record<string, number>>; at?: number; remove?: number; limits?: MotionPath['limits'] }, t: JointTree = treeOf(view)): StudioDoc {
  const robot = readRobot(view.doc.robot), motions = [...(robot.motions ?? [])], i = motions.findIndex(m => m.name === o.motion);
  const was: Motion = i >= 0 ? motions[i] : { name: o.motion, path: { waypoints: [{}], profile: 'trapezoid' } }, waypoints = [...was.path.waypoints];
  if (o.remove !== undefined) {
    if (i < 0) throw refusal('MOTION_UNKNOWN', `no motion ${o.motion} (motions: ${motions.map(m => m.name).join(', ') || 'none'})`);
    if (!Number.isInteger(o.remove) || o.remove < 0 || o.remove >= waypoints.length) throw refusal('VALUE', `waypoint ${o.remove} is not one of ${o.motion}'s 0–${waypoints.length - 1}`);
    waypoints.splice(o.remove, 1);
  } else if (o.values || !o.limits) {
    if (!o.values) throw refusal('VALUE', 'a waypoint needs its joint values (degrees, mm)');
    const at = o.at ?? waypoints.length;
    if (!Number.isInteger(at) || at < 0 || at > waypoints.length) throw refusal('VALUE', `at is 0–${waypoints.length} (where the waypoint goes)`);
    waypoints.splice(at, 0, { ...o.values });
    const closer = loopCloserOf(view.doc, t);
    if (closer) closeLoops(t, closer, jointValuesIn(t, o.values));
  }
  const next: Motion = { name: o.motion, path: { ...was.path, waypoints, ...(o.limits ? { limits: { ...was.path.limits, ...o.limits } } : {}) } };
  waypoints.forEach((w, k) => checkLimits(t, w, `waypoint ${k}: `));
  if (waypoints.length >= 2) { const bad = checkPath(t, timedPathOf(t, next.path)).filter(p => p.code !== 'LIMITS_MISSING'); if (bad.length) throw refused(bad[0]); }
  if (i >= 0) motions[i] = next; else motions.push(next);
  return { ...view.doc, robot: { ...robot, motions } };
}
function playable(t: JointTree, m: Motion) {
  m.path.waypoints.forEach((w, k) => checkLimits(t, w, `${m.name}, waypoint ${k}: `));
  const path = timedPathOf(t, m.path), bad = checkPath(t, path);
  if (bad.length) throw refused(bad[0]);
  return path;
}
const CHORD_TURN = Math.PI / 180, CHORD_SLIDE = 1;
function closedAt(t: JointTree, closer: LoopCloser, path: TimedPath, times: readonly number[]): Record<string, number>[] {
  let prev: Record<string, number> = {};
  return times.map(at => { const q = poseAt(t, path, at), out = closeLoops(t, closer, q, prev); prev = out.q; return { ...q, ...out.q }; });
}
export function motionPlaybackAt(doc: StudioDoc, t: JointTree, motion: MotionPath, at?: number) {
  const path = playable(t, { name: 'path', path: motion }), T = duration(path), end = at === undefined ? T : Math.min(T, Math.max(0, at));
  const closer = loopCloserOf(doc, t);
  if (closer) {
    const drivers = new Set(path.waypoints.flatMap(w => Object.keys(w)));
    const bounded = t.joints.find(j => closer.all.includes(j.key) && !drivers.has(j.key) && (j.limit?.lower !== undefined || j.limit?.upper !== undefined));
    if (bounded) throw refusal('LOOP_OPEN', `${bounded.key}: this facade does not yet certify finite passive joint limits along a closed motion`);
    const driven = { ...path, waypoints: path.waypoints.map(w => Object.fromEntries([...drivers].map(key => [key, w[key] ?? 0]))) };
    const times = [0, ...timePath(t, driven).map(g => g.t0 + g.duration).filter(time => time <= end), end];
    const poses = closedAt(t, closer, driven, times);
    poses.forEach((q, k) => checkLimits(t, jointValuesOut(t, q), `at ${times[k]} s: `));
    return { duration: T, values: poseAt(t, driven, end), closedValues: poses[poses.length - 1] };
  }
  const values = poseAt(t, path, end);
  return { duration: T, values, closedValues: values };
}
export function motionPlaybackOf(view: RobotView, motion: MotionPath, at?: number, t: JointTree = treeOf(view)) {
  const { duration, values } = motionPlaybackAt(view.doc, t, motion, at);
  return { duration, values };
}
function sweepClosed(view: RobotView, t: JointTree, closer: LoopCloser, path: TimedPath, o: { maxSamples?: number } = {}) {
  if (o.maxSamples !== undefined) checkMaxSamples(o.maxSamples);
  const links = sweepLinksOf(view, t), segments = timePath(t, path), skipped: SweepResult['skipped'] = [], designed: SweepResult['designed'] = [];
  let prev: Record<string, number> = {}, qa: Record<string, number> = { ...closeLoops(t, closer, path.waypoints[0], {}).q, ...path.waypoints[0] };
  prev = qa;
  let samples = 0, chords = 0, worst = 0, min: { mm: number; t: number; links: [string, string] } | null = null;
  const turn = (k: string) => t.joints.find(j => j.key === k)?.type !== 'prismatic';
  for (let k = 0; k < segments.length; k++) {
    const g = segments[k]; if (!g.profile) continue;
    const span = Math.max(0, ...Object.keys({ ...g.from, ...g.to }).map(key => Math.abs((g.to[key] ?? 0) - (g.from[key] ?? 0)) / (turn(key) ? CHORD_TURN : CHORD_SLIDE)));
    const n = Math.max(1, Math.ceil(span));
    for (let i = 1; i <= n; i++) {
      const u = i / n, drv = Object.fromEntries(Object.keys({ ...g.from, ...g.to }).map(key => [key, (g.from[key] ?? 0) + u * ((g.to[key] ?? 0) - (g.from[key] ?? 0))]));
      const qb = { ...drv, ...closeLoops(t, closer, drv, prev).q }; prev = qb;
      const mid = Object.fromEntries(Object.keys({ ...qa, ...qb }).map(key => [key, ((qa[key] ?? 0) + (qb[key] ?? 0)) / 2]));
      worst = Math.max(worst, loopResidual(t, closer, mid)); chords++;
      const r = sweepPath(t, links, qa, qb, { tolerance: CCD_TOLERANCE, ...(o.maxSamples !== undefined ? { maxSamples: o.maxSamples } : {}) }), at = (s: number) => g.t0 + timeAt(g.profile, (i - 1 + s) / n);
      samples += r.samples;
      for (const x of r.skipped) if (!skipped.some(y => y.links.join() === x.links.join())) skipped.push(x);
      for (const x of r.designed) if (!designed.some(y => y.links.join() === x.links.join())) designed.push(x);
      if (r.minClearance && (!min || r.minClearance.mm < min.mm)) min = { mm: r.minClearance.mm, t: at(r.minClearance.s), links: r.minClearance.links };
      if (r.exhausted) return { clear: false, exhausted: { segment: k, t: at(r.exhausted.s), samples: r.exhausted.samples }, minClearance: min, samples, skipped, designed, chords, worst };
      if (r.contact) return { clear: false, toi: at(r.contact.s), segment: k, links: r.contact.links, values: r.contact.values, minClearance: min, samples, skipped, designed, chords, worst };
      qa = qb;
    }
  }
  return { clear: true, minClearance: min, samples, skipped, designed, chords, worst };
}
export function checkMotion(view: RobotView, name: string, t: JointTree = treeOf(view), o: { maxSamples?: number } = {}) {
  if (o.maxSamples !== undefined) checkMaxSamples(o.maxSamples);
  const m = motionNamed(readRobot(view.doc.robot).motions, name), path = playable(t, m), closer = loopCloserOf(view.doc, t);
  if (closer) {
    const r = sweepClosed(view, t, closer, path, o), contact = r.clear || r.exhausted ? undefined : { time: r6(r.toi!), segment: r.segment!, links: r.links!, values: jointValuesOut(t, r.values ?? {}) };
    return { motion: name, duration: r6(duration(path)), clear: r.clear, ...(contact ? { contact } : {}), ...(r.exhausted ? { exhausted: { segment: r.exhausted.segment, time: r6(r.exhausted.t), samples: r.exhausted.samples, reason: 'sample budget' } } : {}),
      minClearance: timedClearanceJson(r.minClearance), samples: r.samples, skipped: r.skipped, designed: r.designed,
      loops: { chords: r.chords, chordResidual: Number(r.worst.toPrecision(3)) } };
  }
  const r = sweepTimed(t, sweepLinksOf(view, t), path, o);
  const contact = r.clear || r.exhausted ? undefined : { time: r6(r.toi!), segment: r.segment!, links: r.links!, values: jointValuesOut(t, r.values ?? {}) };
  return { motion: name, duration: r6(duration(path)), clear: r.clear, ...(contact ? { contact } : {}), ...(r.exhausted ? { exhausted: { segment: r.exhausted.segment, time: r6(r.exhausted.t), samples: r.exhausted.samples, reason: 'sample budget' } } : {}),
    minClearance: timedClearanceJson(r.minClearance), samples: r.samples, skipped: r.skipped, designed: r.designed };
}
export function playMotion(view: RobotView, name: string, samples = 30, t: JointTree = treeOf(view)) {
  const m = motionNamed(readRobot(view.doc.robot).motions, name), path = playable(t, m), T = duration(path), n = Math.max(2, Math.min(200, Math.round(samples)));
  const times = Array.from({ length: n }, (_, k) => (T * k) / (n - 1)), closer = loopCloserOf(view.doc, t), poses = closer ? closedAt(t, closer, path, times) : times.map(at => poseAt(t, path, at));
  const frames = poses.map((q, k) => { const p = poseOf(view, q, t, false).reply; return { time: r6(times[k]), values: jointValuesOut(t, p.values), links: p.links }; });
  return { motion: name, duration: r6(T), samples: frames };
}
