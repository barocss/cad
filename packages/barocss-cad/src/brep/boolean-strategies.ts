// Pluggable pre-boolean, finite-contact, and post-boolean strategy table for analytic Booleans.
// Isolates family-specific shape recognizers and exact pcurve rebinders from core analytic-boolean.ts.
import type { Curve } from '../types.js';
import { BrepError, checkBrep, type Brep } from './brep-core.js';
import { segAt as segAtAny } from './curved-arrangement.js';
import { to3, type Curve3, type FiniteContactRange, type GFace, type P3 } from './analytic-surface.js';
import { baseName } from './polyhedral-boolean.js';
import { exactCoincidentGear } from './exact-coincident-gear.js';
import { bindHalfRingIntersection } from './exact-ring-intersect.js';
import { bindHalfRectangularDuctIntersection } from './exact-rectangular-duct-intersect.js';
import { bindRacetrackAccessBindings, racetrackAccessCandidate } from './racetrack-access-bindings.js';
import { bindOpenRmfEndCutBindings, openRmfEndCutCandidate } from './open-rmf-end-cut-bindings.js';
import {
  bindStraightSweepDisjointBoxBindings,
  bindStraightSweepEndCutBindings,
  straightSweepEndCutCandidate,
} from './straight-sweep-end-cut-bindings.js';
import { bindQuarterSweepRadialCutBindings, quarterSweepRadialCutCandidate } from './quarter-sweep-radial-cut-bindings.js';
import {
  finiteRuledContactIntervals,
  finiteRuledRollingTool,
  type FiniteRuledRollingTool,
} from './finite-ruled-contact.js';
import { prepareFittedStockInteriorProof } from './fitted-stock-volume-proof.js';
import { indexById, indexFieldById } from '../core/kernel-ssot-utils.js';

export type BooleanStrategyOperation = 'union' | 'intersection' | 'difference';

export interface BooleanStrategyFaceSource {
  readonly operand: 0 | 1;
  readonly faceId: string;
}

export interface BooleanStrategyFaceSourceSet {
  readonly sources: readonly BooleanStrategyFaceSource[];
  readonly complete: boolean;
}

export interface BooleanStrategySources {
  readonly faceSources: ReadonlyMap<string, BooleanStrategyFaceSourceSet>;
  readonly complete: boolean;
}

export interface PreBooleanStrategyContext {
  readonly a: Brep;
  readonly b: Brep;
  readonly operation: BooleanStrategyOperation;
  readonly id: string;
  readonly exactEdges: boolean;
  readonly exactDomainMap: boolean;
}

export interface PreBooleanStrategyResult {
  readonly brep: Brep;
  readonly facePairs?: ReadonlyMap<string, readonly [string, string]>;
}

export interface PostBooleanGateContext {
  readonly a: Brep;
  readonly b: Brep;
  readonly operation: BooleanStrategyOperation;
  readonly exactEdges: boolean;
}

export interface PostBooleanStrategyContext extends PostBooleanGateContext {
  readonly stitched: Brep;
  readonly tol: number;
  readonly sources?: BooleanStrategySources;
}

export interface FiniteContactPlan {
  readonly clippedOwners: Set<string>;
  readonly blendName: string;
  readonly blends: ReadonlySet<string>;
  readonly neighbors: ReadonlySet<GFace>;
  readonly seams: readonly { readonly curve: Curve3; readonly a: GFace; readonly b: GFace }[];
  readonly insideStock: (point: P3) => boolean;
}

export interface FiniteContactHooks {
  readonly curve3: (curve: Curve, forward: boolean) => Curve3;
  readonly offSurface: (face: GFace, point: P3, limit: number) => number;
  readonly onCurve: (curve: Curve3, point: P3, eps: number) => number | null;
  readonly cutPair: (fa: GFace, fb: GFace, tol: number, span: number, touching: boolean, touched: P3[]) => void;
}

export interface ActiveFiniteContactStrategy {
  readonly plan: FiniteContactPlan;
  readonly revisitSeams: (uncut: ReadonlyMap<GFace, Set<GFace>>, tol: number, span: number, touched: P3[]) => void;
  readonly validateResult: (result: Brep, openByBody: (brep: Brep) => number) => void;
}

export interface BooleanStrategy {
  readonly id: string;
  /** Optional fast-path run before general Boolean; returning non-null short-circuits. */
  readonly preBoolean?: (ctx: PreBooleanStrategyContext) => PreBooleanStrategyResult | null;
  /** Cheap gate: true if this strategy applies and requires stitched face provenance. */
  readonly needsFaceTrace?: (ctx: PostBooleanGateContext) => boolean;
  /** Optional post-stitch rebind; returning non-null replaces the stitched B-rep. */
  readonly postBoolean?: (ctx: PostBooleanStrategyContext) => Brep | null;
  /** Optional finite-contact rolling-tool preparation hook. */
  readonly prepareFiniteContact?: (
    a: Brep,
    b: Brep,
    operation: BooleanStrategyOperation,
    A: readonly GFace[],
    B: readonly GFace[],
    contact: ReadonlySet<string>,
    rounded: ReadonlySet<string>,
    tol: number,
    hooks: FiniteContactHooks,
  ) => ActiveFiniteContactStrategy | null;
}

function refused(detail: string): BrepError {
  return new BrepError('GEOMETRY', 'analytic Boolean: ' + detail);
}

function nativeEdgeOwners(brep: Brep): Map<string, string[]> {
  const faces = indexFieldById(brep.loops, 'face');
  const uses = new Map<string, Brep['coedges'][number][]>();
  for (const use of brep.coedges) {
    const list = uses.get(use.edge);
    if (list) list.push(use); else uses.set(use.edge, [use]);
  }
  const result = new Map<string, string[]>();
  for (const [id, list] of uses) {
    if (list.length !== 2 || list[0].twin !== list[1].id || list[1].twin !== list[0].id || list[0].sense === list[1].sense) continue;
    const a = faces.get(list[0].loop), b = faces.get(list[1].loop);
    if (a && b && a !== b) result.set(id, [a, b]);
  }
  return result;
}

/** Bind a continued rolling tool to every blend patch's actual contact edge on its original stock wall. */
function prepareFiniteContactCuts(
  receipt: FiniteRuledRollingTool,
  a: Brep,
  b: Brep,
  A: readonly GFace[],
  B: readonly GFace[],
  contact: ReadonlySet<string>,
  rounded: ReadonlySet<string>,
  tol: number,
  hooks: FiniteContactHooks,
): FiniteContactPlan {
  const refuse = () => refused('the continued rolling-tool contact cannot be bound to its original finite boundary');
  if (receipt.stock !== a || receipt.contacts.length !== 1 || b.source.family !== 'rolling-ball-tool') throw refuse();
  const insideStock = prepareFittedStockInteriorProof(a);
  if (!insideStock) throw refuse();
  const { chart, rim } = receipt.contacts[0];
  const stock = A.find(face => face.id === chart.face.id);
  if (!stock || stock.surf.kind !== 'nurbs' || !rounded.has(baseName(chart.face.name ?? '')) || !rounded.has(baseName(rim.cap.name ?? ''))) {
    throw refuse();
  }
  const toolFaces = indexById(B);
  const toolOwners = nativeEdgeOwners(b);
  const blendName = `${b.source.id}.face`, wallName = `${b.source.id}.wall`;
  const blends = new Set(B.filter(face => face.name === blendName && contact.has(face.id)).map(face => face.id));
  const bound = new Set<string>();
  const curves = new Map<Curve, FiniteContactRange>();
  const seams: { curve: Curve3; a: GFace; b: GFace }[] = [];
  for (const edge of b.edges) {
    const owners = toolOwners.get(edge.id);
    if (!owners || !owners.every(id => contact.has(id))) continue;
    const blend = owners.find(id => blends.has(id));
    if (!blend) continue;
    const peer = owners.find(id => id !== blend)!;
    if (blends.has(peer)) {
      seams.push({ curve: hooks.curve3(edge.curve, true), a: toolFaces.get(blend)!, b: toolFaces.get(peer)! });
    } else if (toolFaces.get(peer)?.name === wallName) {
      const ranges = finiteRuledContactIntervals(chart, edge.curve, tol);
      if (!ranges) continue;
      if (bound.has(blend)) throw refuse();
      bound.add(blend);
      curves.set(edge.curve, { ranges, owners });
    }
  }
  if (!bound.size || bound.size !== blends.size) throw refuse();
  const clippedOwners = new Set<string>();
  stock.finiteContacts = curves;
  stock.clippedContactOwners = clippedOwners;
  const stockOwners = nativeEdgeOwners(a);
  const neighbors = new Set<GFace>();
  for (const track of chart.tracks) {
    const peer = stockOwners.get(track.id)?.find(id => id !== stock.id);
    const face = A.find(f => f.id === peer);
    if (face?.surf.kind === 'nurbs') neighbors.add(face);
  }
  return { clippedOwners, blendName, blends, neighbors, seams, insideStock };
}

function revisitFiniteContactSeams(
  plan: FiniteContactPlan,
  uncut: ReadonlyMap<GFace, Set<GFace>>,
  tol: number,
  span: number,
  touched: P3[],
  hooks: FiniteContactHooks,
): void {
  for (const [stock, remaining] of uncut) {
    for (const seam of plan.seams) {
      const target = remaining.has(seam.a) ? seam.a : remaining.has(seam.b) ? seam.b : undefined;
      if (!target) continue;
      const donor = target === seam.a ? seam.b : seam.a;
      if (remaining.has(donor)) continue;
      let reachesSeam = false;
      for (let i = 0; i < donor.cuts.length && !reachesSeam; i++) {
        const cut = donor.cuts[i];
        const p0 = to3(donor, segAtAny(cut, 0));
        if (hooks.offSurface(stock, p0, tol) <= tol && hooks.onCurve(seam.curve, p0, tol) !== null) {
          reachesSeam = true;
          break;
        }
        const p1 = to3(donor, segAtAny(cut, 1));
        if (hooks.offSurface(stock, p1, tol) <= tol && hooks.onCurve(seam.curve, p1, tol) !== null) {
          reachesSeam = true;
        }
      }
      if (!reachesSeam) continue;
      remaining.delete(target);
      hooks.cutPair(stock, target, tol, span, false, touched);
    }
  }
}

export const DEFAULT_BOOLEAN_STRATEGIES: readonly BooleanStrategy[] = [
  {
    id: 'exact-coincident-gear',
    preBoolean: ({ a, b, operation, id, exactDomainMap }) => {
      if ((operation !== 'intersection' && operation !== 'union') || exactDomainMap) return null;
      return exactCoincidentGear(a, b, id);
    },
  },
  {
    id: 'half-ring-intersection',
    postBoolean: ({ a, b, stitched, operation, tol, exactEdges }) => {
      if (!exactEdges || operation !== 'intersection') return null;
      return bindHalfRingIntersection(a, b, stitched, tol) ?? null;
    },
  },
  {
    id: 'half-rectangular-duct-intersection',
    postBoolean: ({ a, b, stitched, operation, tol, exactEdges }) => {
      if (!exactEdges || operation !== 'intersection') return null;
      return bindHalfRectangularDuctIntersection(a, b, stitched, tol) ?? null;
    },
  },
  {
    id: 'racetrack-access',
    needsFaceTrace: ({ a, b, operation }) => operation === 'difference' && racetrackAccessCandidate(a, b),
    postBoolean: ({ a, b, stitched, operation, tol, exactEdges, sources }) => {
      if (!exactEdges || operation !== 'difference' || !racetrackAccessCandidate(a, b)) return null;
      return bindRacetrackAccessBindings(a, b, stitched, tol, sources) ?? null;
    },
  },
  {
    id: 'open-rmf-end-cut',
    needsFaceTrace: ({ a, b, operation, exactEdges }) => operation === 'difference' && exactEdges && openRmfEndCutCandidate(a, b),
    postBoolean: ({ a, b, stitched, operation, tol, exactEdges, sources }) => {
      if (!exactEdges || operation !== 'difference' || !openRmfEndCutCandidate(a, b)) return null;
      return bindOpenRmfEndCutBindings(a, b, stitched, tol, sources) ?? null;
    },
  },
  {
    id: 'straight-sweep-end-cut',
    needsFaceTrace: ({ a, b, operation, exactEdges }) => operation === 'difference' && exactEdges && straightSweepEndCutCandidate(a, b),
    postBoolean: ({ a, b, stitched, operation, tol, exactEdges, sources }) => {
      if (!exactEdges || operation !== 'difference' || !straightSweepEndCutCandidate(a, b)) return null;
      return bindStraightSweepEndCutBindings(a, b, stitched, tol, sources)
        ?? bindStraightSweepDisjointBoxBindings(a, b, stitched, tol, sources)
        ?? null;
    },
  },
  {
    id: 'quarter-sweep-radial-cut',
    needsFaceTrace: ({ a, b, operation, exactEdges }) => operation === 'difference' && exactEdges && quarterSweepRadialCutCandidate(a, b),
    postBoolean: ({ a, b, stitched, operation, tol, exactEdges, sources }) => {
      if (!exactEdges || operation !== 'difference' || !quarterSweepRadialCutCandidate(a, b)) return null;
      return bindQuarterSweepRadialCutBindings(a, b, stitched, tol, sources) ?? null;
    },
  },
  {
    id: 'finite-ruled-rolling-tool',
    prepareFiniteContact: (a, b, operation, A, B, contact, rounded, tol, hooks) => {
      const receipt = finiteRuledRollingTool(b);
      if (!receipt) return null;
      if (operation !== 'difference') throw refused('a continued rolling tool requires a Difference');
      const plan = prepareFiniteContactCuts(receipt, a, b, A, B, contact, rounded, tol, hooks);
      return {
        plan,
        revisitSeams: (uncut, revisitTol, span, touched) => {
          revisitFiniteContactSeams(plan, uncut, revisitTol, span, touched, hooks);
          if (!plan.clippedOwners.size) {
            throw refused('the continued rolling tool has no admitted partial contact on its original wall');
          }
        },
        validateResult: (result, openByBody) => {
          const report = checkBrep(result, { strict: true });
          if (!report.valid || result.bodies.length !== 1 || report.topology[0]?.genus !== 0 || openByBody(result)) {
            throw refused(`the clipped rolling-tool contact does not leave one closed solid${report.issues[0] ? `: ${report.issues[0]}` : ''}`);
          }
        },
      };
    },
  },
];

const strategies: BooleanStrategy[] = [...DEFAULT_BOOLEAN_STRATEGIES];

/** Return the active ordered boolean strategy table. */
export function getBooleanStrategies(): readonly BooleanStrategy[] {
  return strategies;
}

/** Register a custom boolean strategy (replaces an existing strategy with the same id). */
export function registerBooleanStrategy(strategy: BooleanStrategy): void {
  const index = strategies.findIndex(existing => existing.id === strategy.id);
  if (index >= 0) strategies[index] = strategy;
  else strategies.push(strategy);
}

/** Remove a registered boolean strategy by id. */
export function unregisterBooleanStrategy(id: string): boolean {
  const index = strategies.findIndex(existing => existing.id === id);
  if (index < 0) return false;
  strategies.splice(index, 1);
  return true;
}

/** Run pre-boolean fast-path strategies; returns the first matching result or null. */
export function runPreBooleanStrategies(ctx: PreBooleanStrategyContext): PreBooleanStrategyResult | null {
  for (let i = 0; i < strategies.length; i++) {
    const fn = strategies[i].preBoolean;
    if (!fn) continue;
    const hit = fn(ctx);
    if (hit) return hit;
  }
  return null;
}

/** Return true if any registered strategy requires stitched face provenance for this Boolean. */
export function needsStrategyFaceTrace(ctx: PostBooleanGateContext): boolean {
  for (let i = 0; i < strategies.length; i++) {
    const fn = strategies[i].needsFaceTrace;
    if (fn && fn(ctx)) return true;
  }
  return false;
}

/** Run post-boolean rebind strategies in order; returns the first rebound B-rep or null. */
export function runPostBooleanStrategies(ctx: PostBooleanStrategyContext): Brep | null {
  if (!ctx.exactEdges) return null;
  for (let i = 0; i < strategies.length; i++) {
    const fn = strategies[i].postBoolean;
    if (!fn) continue;
    const hit = fn(ctx);
    if (hit) return hit;
  }
  return null;
}

/** Prepare any matching finite-contact strategy (e.g., continued rolling-ball tool). */
export function prepareFiniteContactStrategy(
  a: Brep,
  b: Brep,
  operation: BooleanStrategyOperation,
  A: readonly GFace[],
  B: readonly GFace[],
  contact: ReadonlySet<string>,
  rounded: ReadonlySet<string>,
  tol: number,
  hooks: FiniteContactHooks,
): ActiveFiniteContactStrategy | null {
  for (let i = 0; i < strategies.length; i++) {
    const fn = strategies[i].prepareFiniteContact;
    if (!fn) continue;
    const hit = fn(a, b, operation, A, B, contact, rounded, tol, hooks);
    if (hit) return hit;
  }
  return null;
}
