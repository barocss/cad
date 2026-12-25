import type { FillFeaturePatternRegion } from '@barocss/cad/api';
import type { CurveFeaturePatternPath } from '../engine/curveFeaturePattern';
import type { ExtrudeJoinEvidence } from './profileCommands';
import type { SewSnapshot } from '../engine/sew';
import type { ThickenSnapshot } from '../engine/thicken';
import type { BodyRef, StudioDoc } from '../doc/types';
import type { BodyResult, ProjectedCurveResult } from '../engine/evaluate';
import type { BearingAssemblyInput } from '../engine/bearingContext';
import { selectedBodies } from './bodyRef';
import type { PrinterProfile } from '../doc/materials';

export interface FaceSel { body: number; face: number }
export interface EdgeSel { body: number; edge: number }
export interface VertexSel { body: number; at: [number, number, number] }
/** `sketches`: finished sketches picked as profiles (node indices; see app/profiles.ts). */
/** `vertices`: corners picked (ends of edges), by body and position. */
export interface Selection { faces: FaceSel[]; edges: EdgeSel[]; bodies: number[]; sketches?: number[]; profileRegions?: { sketch: number; indices: number[] }; sketchEdges?: { sketch: number; indices: number[] }; vertices?: VertexSel[] }
/** `direct`: the direct curves and surfaces picked (their ids). */
/** placedPartCount overrides the evaluated document for assembly-only availability after metadata-only edits. */
export interface Ctx { readonly preview?: boolean; rectangularCutSource?: BodyRef; splitSourceBounds?: { doc: StudioDoc; index: number; bounds: { min: [number, number, number]; max: [number, number, number] }; isCurrent(): boolean }; placedPartCount?: number; splitPlanePick?: FaceSel; rotateVertex?: VertexSel; moveVertices?: readonly [VertexSel, VertexSel]; viewportEndFace?: true; extrudeJoin?: ExtrudeJoinEvidence; extrudeJoinLooks?: Pick<StudioDoc, 'bodies'> & { nameOf?(body: BodyResult): string }; sewSnapshot?: SewSnapshot; thickenSnapshot?: ThickenSnapshot; fillPatternRegion?: FillFeaturePatternRegion; fillPatternAnchor?: readonly [number, number]; curvePatternPath?: CurveFeaturePatternPath; selectedInstance?: { id: string; name: string; bodies: readonly BodyResult[] }; placedInstances?: readonly { id: string; bodies: readonly BodyResult[] }[]; doc: StudioDoc; bodies: BodyResult[]; projectedCurves?: ProjectedCurveResult[]; selection: Selection; instanceSelection?: readonly string[]; instanceBodies?: ReadonlyMap<string, readonly BodyResult[]>; pick?: [number, number, number]; holeSnapStep?: number; direct?: string[]; bearingAssembly?: BearingAssemblyInput; printers?: readonly PrinterProfile[] }

export type Values = Record<string, number | string>;
/** `when`: shown (and required) only for these values. */
export type Field = (
  | { key: string; label: string; kind: 'mm' | 'count' | 'deg' | 'ratio' | 'number'; min?: number; max?: number; step?: number }
  | { key: string; label: string; kind: 'text'; maxLength: number; optional?: boolean }
  | { key: string; label: string; kind: 'file'; accept: string; maxLength: number; filename(value: number | string): string | null }
  | { key: string; label: string; kind: 'choice'; options: readonly { value: string; label: string }[]; /** Why there is nothing to choose, when the options are none (O7: no rows loaded). */ empty?: string;
      /** Why a value is none of them, when that has a typed refusal of its own (O14: no such row). */ unknown?: (value: string) => string }
) & { when?: (values: Values) => boolean };
export const shownFields = (fields: readonly Field[], values: Values) => fields.filter(f => !f.when || f.when(values));

export interface Command {
  id: string; label: string; icon: string; shortcut?: string; group: 'create' | 'modify' | 'pattern' | 'combine' | 'inspect';
  keywords?: string;
  /** One line on what it does (the rail's tooltip). */
  hint?: string;
  available(ctx: Ctx): { ok: true } | { ok: false; reason: string; code?: string };
  /** Its fields (`values`: the current ones, when they decide what is offered). */
  fields?(ctx: Ctx, values?: Values): readonly Field[];
  defaults?(ctx: Ctx): Values;
  build?(ctx: Ctx, values: Values): StudioDoc;
  /** Commands without a build run a UI action (sketch mode, measure, select, …). */
  action?: 'sketch' | 'measure' | 'interference' | 'cage' | 'assembly-cut' | 'select';
  /** Arrows in the viewport that drag one of the values (see viewport/gizmo.ts FeatureHandle). */
  handles?(ctx: Ctx, values: Values): HandleSpec[];
  /** A face, edge, or vertex clicked in the viewport while it runs (e.g., revolve axis, align face, snap target): new values, or why it cannot be used. */
  onPick?(ctx: Ctx, values: Values, hit: { face: FaceSel | null; edge: EdgeSel | null; vertex?: VertexSel | null; additive?: boolean; instance?: string; instanceFace?: FaceSel | null }): Values | { error: string } | null;
  /** What it works on, shown at the top of its HUD: each pick done or still to make. */
  steps?(ctx: Ctx, values: Values): readonly { label: string; text: string; done: boolean }[];
  /**
   * A new shape placed with the pointer before it is sized: the values that stand it at `point` (on the
   * ground or an upward face). Starting it puts it under the pointer; a click (or a drop from the rail) sets it.
   * `hole`: placed at a round hole's rim (its diameter, depth and whether it runs through).
   */
  place?(values: Values, point: [number, number, number], normal?: [number, number, number], hole?: PlacedHole): Values;
  /** Values that follow others (a move's Δ and the position it lands at): `changed` are the keys just set; `previous` is supplied by patchValues before the patch. */
  derive?(ctx: Ctx, values: Values, changed: readonly string[], previous?: Values): Values;
}

/** The values after `patch`, with the ones that follow them recomputed. */
export function patchValues(cmd: Command, ctx: Ctx, values: Values, patch: Values): Values {
  const next = { ...values, ...patch };
  return cmd.derive ? cmd.derive(ctx, next, Object.keys(patch), values) : next;
}
/**
 * The values a caller gave all at once (the agent's run_command, the facade's verbs), each kept as given; the others
 * recomputed from them (O20). patchValues takes a patch as the studio sets it, one value (or a placement) at a
 * time, where a derived value may follow it; given together, a derived value must never replace a given one — a
 * split's given `at` was moved to the body's middle because its `axis` was given too.
 */
export function givenValues(cmd: Command, ctx: Ctx, values: Values, given: Values): Values {
  return { ...patchValues(cmd, ctx, values, given), ...given };
}
/**
 * A value dragged in the viewport: an arrow at `at` along `dir`; the value becomes start + mm × `scale`
 * (default 1), in steps of `step` (default 1), held between `min` and `max`.
 */
export interface HandleSpec {
  key: string; at: [number, number, number]; dir: [number, number, number]; scale?: number; step?: number; min?: number; max?: number;
  /** Offset a straight arrow across its projected axis so nearby arrows remain distinct. */
  screenOffset?: number;
  /** An angle handle: an arc about `axis` through `centre` from `from` (then `at` and `dir` are unused). */
  arc?: { centre: [number, number, number]; axis: [number, number, number]; from: [number, number, number];
    /** Measure this opt-in angle in its actual world plane, rather than its screen image. */
    worldPlane?: true };
  /** What its readout counts in (default mm; an arc's degrees). */
  unit?: string;
  /** A puck that drags `key` along `dir` and `pair.key` along `pair.dir` at once (a centre on a face). */
  pair?: { key: string; dir: [number, number, number] };
  /** When dragged across zero, flip a companion choice field (e.g. Extrude join ↔ cut) while keeping the scalar positive. */
  flipOnZero?: { key: string; normal: string; flipped: string; minAbs?: number };
}

/**
 * A selection carried onto newly evaluated bodies: each face, edge and body to the one of the same body
 * key and persistent name (dropped when it is gone). Picked sketches are document nodes and stay.
 */
export function carrySelection(sel: Selection, from: readonly BodyResult[], to: readonly BodyResult[]): Selection {
  if (from === to) return sel;
  const index = new Map(to.map((b, i) => [b.key, i]));
  // (A body that became another — a hole added to it — is found by the names it still carries.)
  const faces = sel.faces.flatMap(f => {
    const b = from[f.body], face = b?.mesh.faces[f.face]; if (!face) return [];
    const names = face.name.split('+'), same = (g: { name: string }) => g.name.split('+').some(n => names.includes(n)), i = index.get(b.key);
    const at = i !== undefined ? [i] : to.flatMap((t, k) => t.mesh.faces.some(same) ? [k] : []);
    if (at.length !== 1) return [];
    const hit = to[at[0]].mesh.faces.find(same);
    return hit ? [{ body: at[0], face: hit.index }] : [];
  });
  const edges = sel.edges.flatMap(e => {
    const b = from[e.body], edge = b?.mesh.edges[e.edge]; if (!edge) return [];
    const same = (g: { names: string[] }) => g.names.some(n => edge.names.includes(n)), i = index.get(b.key);
    const at = i !== undefined ? [i] : to.flatMap((t, k) => t.mesh.edges.some(same) ? [k] : []);
    if (at.length !== 1) return [];
    const hit = to[at[0]].mesh.edges.find(same);
    return hit ? [{ body: at[0], edge: hit.index }] : [];
  });
  const bodies = sel.bodies.flatMap(k => { const i = from[k] ? index.get(from[k].key) : undefined; return i === undefined ? [] : [i]; });
  const out: Selection = { faces, edges, bodies, ...(sel.sketches ? { sketches: sel.sketches } : {}) };
  return JSON.stringify(out) === JSON.stringify(sel) ? sel : out;
}


export const ok = { ok: true } as const;

export function singlePrintTargetBody(ctx: Ctx): BodyResult | null {
  if (ctx.bodies.length === 1) return ctx.bodies[0];
  const picked = selectedBodies(ctx.selection);
  return picked.length === 1 ? ctx.bodies[picked[0]] ?? null : null;
}
export const no = (reason: string) => ({ ok: false as const, reason });
export const r1 = (v: number) => Math.round(v);

export function rectangularCutSource(ctx: Ctx, parent: BodyRef): BodyRef | undefined {
  const source = ctx.rectangularCutSource;
  return source && source.node === parent.node && source.side === parent.side
    && Object.keys(source).sort().join(',') === 'node,side' ? undefined : source;
}

export interface PlacedHole { d: number; depth: number; through: boolean }
