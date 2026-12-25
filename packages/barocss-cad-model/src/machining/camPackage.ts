// G23's data side, B (the S0 in decisions-outer.md, with the GPU lane's additions): CNC8's 2.5D preview as an ordered
// tool-tip path, for the GPU lane's material-removal preview — NOT FOR PRODUCTION, no G-code (see docs/cnc-safety-contract.md), its banner
// first. Each setup has one frame (world → machine, column-major 4×4; the tool's axis its +Z) and a program of typed
// moves: a rapid only at the safe height, then down into the cut by a ramp along the pocket's first loop or by a plunge,
// the loops fed at each level from the outermost in (linked at depth inside the pocket), a retract back up before the
// next level and at the end; a hole drilled by a plunge and a retract. The safe height (the stock's top along the axis
// and 5 mm), the ramp's angle (3°) and the plunge-or-ramp choice are estimates, said. The tool is a whole shape (flat,
// ball or bull with its corner radius, its flute length, its shank); the stock CNC7b's, as a solid, or its refusal.
import type { StudioDoc } from '../doc/types';
import type { BodyResult } from '../engine/evaluate';
import { camPreview, NOT_FOR_PRODUCTION, type DrillPoint, type PocketPass } from './cam';
import { extractTextEngravingPaths, planFollowLineEngraving, type TextEngravingPath } from './engrave';
import { chooseStock } from './stock';
import { DIRECTION_NAMES, DIRECTIONS } from './access';
import { madeBodies } from '../engine/elements';
import type { Vec3 } from '../doc/refTypes';
import { dot } from '../engine/vec3';

export const CAM_PACKAGE_VERSION = 'cam-package-v1';
export type MoveKind = 'rapid' | 'feed' | 'plunge' | 'ramp' | 'retract';
/** A move of the tool's tip, in its setup's machine frame (mm). */
export interface Move { kind: MoveKind; a: Vec3; b: Vec3 }
/** A pass: a pocket's loop at a level, a hole, or a follow-line text engraving pass; its moves [from, to) of its setup's program. */
export interface Pass { kind: 'pocket' | 'drill' | 'engrave'; feature: string; level?: number; loop?: number; from: number; to: number }
export interface ToolShape {
  kind: 'flat' | 'ball' | 'bull'; diameter: number; cornerRadius: number; fluteLength: number; shankDiameter: number;
  basis: { diameter: 'given' | 'estimate'; shape: 'given' | 'estimate' };
}
export interface SetupProgram {
  setup: string;
  /** World → machine, column-major: the setup's axes, the tool's axis machine +Z. */
  frame: number[];
  axis: Vec3;
  safeZ: { value: number; basis: 'estimate' };
  entry: { rampAngle: number; basis: 'estimate'; rule: string };
  moves: Move[]; passes: Pass[];
  /** What this setup leaves to another (O161: a through hole is drilled once, by the first setup that reaches it). */
  notes?: string[];
}
export type StockSolid = { kind: 'box'; min: Vec3; max: Vec3 } | { kind: 'cylinder'; start: Vec3; axis: Vec3; length: number; diameter: number };
export interface CamToolRefusal {
  readonly feature: string;
  readonly setup: string;
  readonly code: 'CAM_TOOL_TOO_LARGE';
  readonly holeDiameter: number;
  readonly toolDiameter: number;
  readonly holeDiameterMM: number;
  readonly toolDiameterMM: number;
  readonly message: string;
}
export interface CamPackageOptions {
  readonly toolDiameter?: number;
  readonly tool?: Partial<Omit<ToolShape, 'basis'>>;
  /** Optional dedicated drill tool diameter (mm) for hole operations (#5456). */
  readonly drillToolDiameter?: number;
  /** Optional dedicated drill tool shape for hole operations (#5456). */
  readonly drillTool?: Partial<Omit<ToolShape, 'basis'>>;
  /** Optional per-feature tool diameter (mm) or partial tool shape overrides, keyed by feature id (#5456). */
  readonly operationTools?: Readonly<Record<string, number | Partial<Omit<ToolShape, 'basis'>>>>;
}
export interface CamPackage {
  banner: string; notForProduction: true; version: typeof CAM_PACKAGE_VERSION;
  tool: ToolShape;
  drillTool?: ToolShape;
  stepover: number; stepdown: number; basis: string;
  stock: StockSolid | { refused: { code: string; message: string } };
  setups: SetupProgram[];
  skipped: readonly { feature: string; why: string }[];
  /** Operations refused by name (O166): a hole narrower than the tool is not drilled — a plunge would overcut it. */
  refusals?: CamToolRefusal[];
}

const SAFE_ABOVE_MM = 5, RAMP_DEG = 3;
/** A setup's machine axes: x, y across, z its direction (the tool's axis, out of the material), right-handed. */
function axesOf(n: readonly number[]): [Vec3, Vec3, Vec3] {
  const X = Math.abs(n[0]) < 0.9 ? [0, 1, 2].map(k => [1, 0, 0][k] - n[0] * n[k]) : [0, 1, 2].map(k => [0, 1, 0][k] - n[1] * n[k]), l = Math.hypot(X[0], X[1], X[2]);
  const x: Vec3 = [X[0] / l, X[1] / l, X[2] / l], y: Vec3 = [n[1] * x[2] - n[2] * x[1], n[2] * x[0] - n[0] * x[2], n[0] * x[1] - n[1] * x[0]];
  return [x, y, [n[0], n[1], n[2]]];
}

function validateAndBuildToolShape(
  diameter: number,
  diameterBasis: 'given' | 'estimate',
  spec: Partial<Omit<ToolShape, 'basis'>> | undefined,
  label: string,
): ToolShape {
  const kind = spec?.kind ?? 'flat';
  if (kind !== 'flat' && kind !== 'ball' && kind !== 'bull') {
    throw new RangeError(`[CAM_INVALID_TOOL] ${label}.kind must be 'flat', 'ball', or 'bull' (got ${String(kind)})`);
  }
  if (spec?.cornerRadius !== undefined) {
    const cr = spec.cornerRadius;
    if (!Number.isFinite(cr) || cr < 0 || cr > diameter / 2) {
      throw new RangeError(`[CAM_INVALID_TOOL] ${label}.cornerRadius (${String(cr)}) must be finite and within [0, ${diameter / 2}]`);
    }
  }
  if (spec?.fluteLength !== undefined && (!Number.isFinite(spec.fluteLength) || !(spec.fluteLength > 0))) {
    throw new RangeError(`[CAM_INVALID_TOOL] ${label}.fluteLength must be a finite positive number (got ${String(spec.fluteLength)})`);
  }
  if (spec?.shankDiameter !== undefined && (!Number.isFinite(spec.shankDiameter) || !(spec.shankDiameter > 0))) {
    throw new RangeError(`[CAM_INVALID_TOOL] ${label}.shankDiameter must be a finite positive number (got ${String(spec.shankDiameter)})`);
  }
  return {
    kind,
    diameter,
    cornerRadius: kind === 'ball' ? diameter / 2 : kind === 'bull' ? spec?.cornerRadius ?? diameter / 4 : 0,
    fluteLength: spec?.fluteLength ?? 3 * diameter,
    shankDiameter: spec?.shankDiameter ?? diameter,
    basis: { diameter: diameterBasis, shape: spec ? 'given' : 'estimate' },
  };
}

/** The package: the tool's whole shape (`tool` given, else a flat end mill of CNC8's diameter, its flute 3 D and shank D, estimates). */
export function camPackage(doc: StudioDoc, all: readonly BodyResult[], o: CamPackageOptions = {}): CamPackage {
  if (o.tool?.diameter !== undefined && (!Number.isFinite(o.tool.diameter) || !(o.tool.diameter > 0))) {
    throw new RangeError(`[CAM_INVALID_TOOL] tool.diameter must be a finite positive number (got ${String(o.tool.diameter)})`);
  }
  if (o.toolDiameter !== undefined && (!Number.isFinite(o.toolDiameter) || !(o.toolDiameter > 0))) {
    throw new RangeError(`[CAM_INVALID_TOOL] toolDiameter must be a finite positive number (got ${String(o.toolDiameter)})`);
  }
  if (o.drillTool?.diameter !== undefined && (!Number.isFinite(o.drillTool.diameter) || !(o.drillTool.diameter > 0))) {
    throw new RangeError(`[CAM_INVALID_TOOL] drillTool.diameter must be a finite positive number (got ${String(o.drillTool.diameter)})`);
  }
  if (o.drillToolDiameter !== undefined && (!Number.isFinite(o.drillToolDiameter) || !(o.drillToolDiameter > 0))) {
    throw new RangeError(`[CAM_INVALID_TOOL] drillToolDiameter must be a finite positive number (got ${String(o.drillToolDiameter)})`);
  }
  const rawDiameter = o.tool?.diameter !== undefined ? o.tool.diameter : o.toolDiameter;
  const rawDrillDiameter = o.drillTool?.diameter !== undefined ? o.drillTool.diameter : o.drillToolDiameter;
  let opToolDiameters: Record<string, number> | undefined;
  if (o.operationTools !== undefined) {
    opToolDiameters = {};
    for (const [featId, spec] of Object.entries(o.operationTools)) {
      if (typeof spec === 'number') {
        if (!Number.isFinite(spec) || !(spec > 0)) {
          throw new RangeError(`[CAM_INVALID_TOOL] operationTools["${featId}"] must be a finite positive number (got ${String(spec)})`);
        }
        opToolDiameters[featId] = spec;
      } else if (spec && typeof spec === 'object') {
        if (spec.diameter === undefined || !Number.isFinite(spec.diameter) || !(spec.diameter > 0)) {
          throw new RangeError(`[CAM_INVALID_TOOL] operationTools["${featId}"].diameter must be a finite positive number (got ${String(spec.diameter)})`);
        }
        validateAndBuildToolShape(spec.diameter, 'given', spec, `operationTools["${featId}"]`);
        opToolDiameters[featId] = spec.diameter;
      } else {
        throw new RangeError(`[CAM_INVALID_TOOL] operationTools["${featId}"] must be a positive diameter or tool spec`);
      }
    }
  }
  const bodies = madeBodies(doc.nodes, all); // (O160: the stock, the safe height and the cuts are the made part's.)
  const p = camPreview(doc, bodies, {
    ...(rawDiameter !== undefined ? { toolDiameter: rawDiameter } : {}),
    ...(rawDrillDiameter !== undefined ? { drillToolDiameter: rawDrillDiameter } : {}),
    ...(opToolDiameters !== undefined ? { operationTools: opToolDiameters } : {}),
  });
  const D = p.tool.diameter;
  const tool = validateAndBuildToolShape(D, p.tool.basis, o.tool, 'tool');
  const drillTool = rawDrillDiameter !== undefined || o.drillTool !== undefined
    ? validateAndBuildToolShape(rawDrillDiameter ?? D, rawDrillDiameter !== undefined ? 'given' : p.tool.basis, o.drillTool, 'drillTool')
    : undefined;
  const st = chooseStock(doc, bodies, 'cnc-milling');
  const stock: CamPackage['stock'] = st.ok ? ('min' in st.choice.placement ? { kind: 'box', min: [...st.choice.placement.min] as Vec3, max: [...st.choice.placement.max] as Vec3 } : { kind: 'cylinder', start: [...st.choice.placement.start] as Vec3, axis: [...st.choice.placement.axis] as Vec3, length: st.choice.placement.length, diameter: st.choice.placement.diameter }) : { refused: { code: st.code, message: st.message } };
  // (The highest point to keep clear of: the stock's corners, else the part's box.)
  const corners: Vec3[] = [];
  if ('kind' in stock && stock.kind === 'box') for (let i = 0; i < 8; i++) corners.push([i & 1 ? stock.max[0] : stock.min[0], i & 2 ? stock.max[1] : stock.min[1], i & 4 ? stock.max[2] : stock.min[2]]);
  else if ('kind' in stock) { const r = stock.diameter / 2; for (const t of [0, stock.length]) for (let i = 0; i < 8; i++) corners.push([0, 1, 2].map(k => stock.start[k] + t * stock.axis[k] + (i & (1 << k) ? r : -r)) as Vec3); }
  else for (const b of bodies) for (let i = 0; i < 8; i++) corners.push([0, 1, 2].map(k => i & (1 << k) ? b.mesh.bounds.max[k] : b.mesh.bounds.min[k]) as Vec3);
  const engravingPaths = extractTextEngravingPaths(doc, all);
  if (!corners.length) {
    for (const path of engravingPaths) for (const stroke of path.strokes) for (const pt of stroke.points) corners.push(pt);
  }
  const setups = new Map<string, SetupProgram>();
  const programOf = (setup: string): SetupProgram => {
    const had = setups.get(setup); if (had) return had;
    const n = DIRECTIONS[DIRECTION_NAMES.indexOf(setup)], [x, y, z] = axesOf(n), top = Math.max(...corners.map(c => dot(c, n)));
    const prog: SetupProgram = { setup, frame: [x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, 0, 0, 0, 1].map(v => v + 0), axis: z, safeZ: { value: top + SAFE_ABOVE_MM, basis: 'estimate' },
      entry: { rampAngle: RAMP_DEG, basis: 'estimate', rule: `a ramp at ${RAMP_DEG}° along the level's first loop where it is long enough for the step down, else a plunge` }, moves: [], passes: [] };
    setups.set(setup, prog);
    return prog;
  };
  // (O161: a feature reachable from several setups — a through hole, or a bore milled as a circular pocket, from both ends
  // — is made once, by the first of them in setup order, the order the operations bring the setups in; each other setup
  // that has work of its own says so.)
  const order: string[] = [];
  for (const op of p.operations) if (!order.includes(op.setup)) order.push(op.setup);
  const madeIn = new Map<string, string>(), alsoFrom = new Map<string, string[]>();
  for (const op of p.operations) {
    const had = madeIn.get(op.feature);
    if (had === undefined || order.indexOf(op.setup) < order.indexOf(had)) madeIn.set(op.feature, op.setup);
    const from = alsoFrom.get(op.feature) ?? []; if (!from.includes(op.setup)) from.push(op.setup); alsoFrom.set(op.feature, from);
  }
  // (O166: a plunge of the tool makes a hole of the tool's diameter, so a narrower hole would come out too big: that
  // operation is refused by name, typed, and the rest of the program kept.)
  const refusals: NonNullable<CamPackage['refusals']> = [];
  for (const op of p.operations) {
    if (madeIn.get(op.feature) !== op.setup) continue;
    if (op.kind === 'drill') {
      const drillDiam = opToolDiameters?.[op.feature] ?? drillTool?.diameter ?? tool.diameter;
      if (op.diameter < drillDiam - 1e-9) {
        refusals.push({
          feature: op.feature,
          setup: op.setup,
          code: 'CAM_TOOL_TOO_LARGE',
          holeDiameter: op.diameter,
          toolDiameter: drillDiam,
          holeDiameterMM: op.diameter,
          toolDiameterMM: drillDiam,
          message: `Ø${op.diameter} hole is narrower than the Ø${drillDiam} tool: a plunge would overcut it`,
        });
        continue;
      }
    }
    if (op.kind === 'pocket') pocketMoves(programOf(op.setup), op); else drillMoves(programOf(op.setup), op);
  }
  for (const path of engravingPaths) {
    const dirIndex = DIRECTIONS.findIndex(d => dot(path.plane.normal, d) > 1 - 1e-6);
    if (dirIndex < 0) continue;
    engraveMoves(programOf(DIRECTION_NAMES[dirIndex]), path, p.stepdown);
  }
  for (const r of refusals) { const s = setups.get(r.setup); if (s) (s.notes ??= []).push(`${r.feature}: [${r.code}] ${r.message}`); }
  for (const [feature, from] of alsoFrom) {
    const by = madeIn.get(feature)!;
    for (const setup of from) { const s = setup === by ? undefined : setups.get(setup); if (s) (s.notes ??= []).push(`${feature}: ${p.operations.some(o => o.feature === feature && o.kind === 'drill') ? 'drilled' : 'milled'} in the ${by} setup, not again here`); }
  }
  for (const s of setups.values()) { const last = s.moves.at(-1); if (last && last.b[2] < s.safeZ.value) s.moves.push({ kind: 'retract', a: last.b, b: [last.b[0], last.b[1], s.safeZ.value] }); }
  return { banner: NOT_FOR_PRODUCTION, notForProduction: true, version: CAM_PACKAGE_VERSION, tool, ...(drillTool ? { drillTool } : {}), stepover: p.stepover, stepdown: p.stepdown, basis: p.basis, stock, setups: [...setups.values()], skipped: p.skipped, ...(refusals.length ? { refusals } : {}) };
}

/** A world point in a setup's machine frame. */
const toMachine = (s: SetupProgram, w: readonly number[]): Vec3 => { const f = s.frame; return [f[0] * w[0] + f[4] * w[1] + f[8] * w[2] + 0, f[1] * w[0] + f[5] * w[1] + f[9] * w[2] + 0, f[2] * w[0] + f[6] * w[1] + f[10] * w[2] + 0]; };
/** From where the tool is to `to`: up to the safe height, across, down — or nothing if it is there. */
function linkTo(s: SetupProgram, to: Vec3): void {
  const last = s.moves.at(-1), at = last ? last.b : null, safe = s.safeZ.value;
  if (at && at[2] < safe) s.moves.push({ kind: 'retract', a: at, b: [at[0], at[1], safe] });
  const from: Vec3 = at ? [at[0], at[1], safe] : [to[0], to[1], safe];
  if (!at || from[0] !== to[0] || from[1] !== to[1]) s.moves.push({ kind: 'rapid', a: from, b: [to[0], to[1], safe] });
}

/**
 * A pocket loop's point at a depth, in the setup's machine frame. The loops are the floor's outline projected on the plane's
 * axes ([p·X, p·Y], absolute, cam.ts outlineOf), so the origin adds only its height along the normal: `top` = o·n + the
 * full depth, the top face's height, and a level is measured down from it. (Adding the whole origin, as before O157,
 * shifted the program by the origin's in-plane part.)
 */
function pocketPoint(s: SetupProgram, op: PocketPass, q: readonly number[], depth: number, top: number): Vec3 {
  const X = op.plane.x, Y = op.plane.y, n = op.plane.normal, h = top - depth;
  return toMachine(s, [q[0] * X[0] + q[1] * Y[0] + h * n[0], q[0] * X[1] + q[1] * Y[1] + h * n[1], q[0] * X[2] + q[1] * Y[2] + h * n[2]]);
}

function pocketMoves(s: SetupProgram, op: PocketPass): void {
  if (!op.loops.length) return;
  const o = op.plane.origin, n = op.plane.normal, top = o[0] * n[0] + o[1] * n[1] + o[2] * n[2] + op.levels.at(-1)!;
  const at = (q: readonly number[], depth: number): Vec3 => pocketPoint(s, op, q, depth, top);
  let prev = 0;
  for (const level of op.levels) {
    op.loops.forEach((loop, j) => {
      const from = s.moves.length, pts = loop.map(q => at(q, level));
      if (j === 0) {
        // (Down into the cut: through the air cleared so far by a plunge, then a ramp along the loop or a plunge.)
        const start = pts[0], above = at(loop[0], prev); linkTo(s, start);
        s.moves.push({ kind: 'plunge', a: [start[0], start[1], s.safeZ.value], b: above });
        const need = (level - prev) / Math.tan(RAMP_DEG * Math.PI / 180);
        let len = 0; for (let i = 0; i < pts.length; i++) len += Math.hypot(pts[(i + 1) % pts.length][0] - pts[i][0], pts[(i + 1) % pts.length][1] - pts[i][1]);
        if (len >= need && need > 0) {
          let walked = 0, here: Vec3 = above;
          for (let i = 0; i < pts.length && walked < need; i++) {
            const b = pts[(i + 1) % pts.length], seg = Math.hypot(b[0] - pts[i][0], b[1] - pts[i][1]), t = Math.min(1, (need - walked) / seg);
            const end: Vec3 = [pts[i][0] + t * (b[0] - pts[i][0]), pts[i][1] + t * (b[1] - pts[i][1]), above[2] - (above[2] - start[2]) * Math.min(1, (walked + t * seg) / need)];
            s.moves.push({ kind: 'ramp', a: here, b: end }); here = end; walked += t * seg;
          }
          // (Back to the loop's start at depth, along it, then round the whole loop.)
          s.moves.push({ kind: 'feed', a: here, b: start });
        } else if (level > prev) s.moves.push({ kind: 'plunge', a: above, b: start });
      } else {
        // (Inward to the next loop at depth: inside the pocket, cutting.)
        const last = s.moves.at(-1)!.b; s.moves.push({ kind: 'feed', a: last, b: pts[0] });
      }
      for (let i = 0; i < pts.length; i++) s.moves.push({ kind: 'feed', a: pts[i], b: pts[(i + 1) % pts.length] });
      s.passes.push({ kind: 'pocket', feature: op.feature, level, loop: j, from, to: s.moves.length });
    });
    prev = level;
  }
}

function drillMoves(s: SetupProgram, op: DrillPoint): void {
  const from = s.moves.length, entry = toMachine(s, op.at), bottom = toMachine(s, op.at.map((v, k) => v + op.depth * op.axis[k]));
  linkTo(s, entry);
  s.moves.push({ kind: 'plunge', a: [entry[0], entry[1], s.safeZ.value], b: bottom }, { kind: 'retract', a: bottom, b: [entry[0], entry[1], s.safeZ.value] });
  s.passes.push({ kind: 'drill', feature: op.feature, from, to: s.moves.length });
}

function engraveMoves(s: SetupProgram, path: TextEngravingPath, stepdown: number): void {
  if (!path.strokes.length) return;
  const plan = planFollowLineEngraving([path], { stepdown });
  const safe = s.safeZ.value;
  for (const pass of plan.passes) {
    const from = s.moves.length;
    for (let i = pass.from; i < pass.to; i++) {
      const m = plan.moves[i];
      const a = toMachine(s, m.a);
      const b = toMachine(s, m.b);
      if (m.kind === 'rapid') {
        linkTo(s, [b[0], b[1], b[2]]);
      } else if (m.kind === 'plunge') {
        linkTo(s, [b[0], b[1], b[2]]);
        s.moves.push({ kind: 'plunge', a: [b[0], b[1], safe], b });
      } else if (m.kind === 'retract') {
        s.moves.push({ kind: 'retract', a, b: [b[0], b[1], safe] });
      } else {
        s.moves.push({ kind: 'feed', a, b });
      }
    }
    s.passes.push({ kind: 'engrave', feature: path.feature, level: pass.level, from, to: s.moves.length });
  }
}
