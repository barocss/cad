import type { Command } from '@barocss/cad-model/app/commands';
import { BASE, KIND_LABEL, type FaceTable, type Mate, type MateRef, type Problem } from '@barocss/cad-model/assembly/mates';
import type { AssemblyStep, StudioDoc } from '@barocss/cad-model/engine/doc';
import { hostOf } from '@barocss/cad-model/engine/occurrences';
import type { RenderCamera } from '@barocss/cad-model/engine/render';
import {
  isSameOrAncestorRef, refsOverlap, resolveOccurrence, stepCoveringOccurrence,
  stepOfOccurrence, stepStateOf, stepsOf, type StepState,
} from '@barocss/cad-model/assembly/steps';
import { OrbitCamera } from '../viewport/camera';
import { singleNested, singleTop } from '../assembly/nestedSelection';

// Roadmap 10 ⑥: the Steps panel's pure rules — which parts a step shows, hides, highlights and fades, the explode scale and the camera it
// recommends, what the selection offers, and step connection explanations. Display only: nothing here reads or writes a placement,
// a body, the BOM or an export; the session's position (which step is shown) is the panel's own and is never saved.

type Vec3 = [number, number, number];
/** The studio's own palette command that opens the Steps panel (the palette lists it after the model's). */
export const STEPS_COMMAND: Command = {
  id: 'assembly-steps', label: 'Assembly steps', icon: 'open_with', group: 'inspect', keywords: 'steps instructions assembly sequence order guide manual',
  hint: 'Explain how the assembly goes together, step by step: the parts each step adds, a view and an explode scale (display only)',
  available: ctx => ctx.doc.instances?.length ? { ok: true } : { ok: false, reason: 'Assembly steps need placed parts: add a part to the assembly first.' },
};

const isValidSteppableRef = (doc: Pick<StudioDoc, 'instances'>, id: string): boolean => {
  if (!id || id === BASE || id.includes('#')) return false;
  const r = resolveOccurrence(doc, id);
  return !!r && !r.nestedHidden;
};

/** Presentation state of a mate's counterpart relative to the currently shown step. */
export type StepConnectionPartnerState = 'base' | 'installed' | 'active' | 'waiting' | 'missing';
/** Native #814 mate health reported alongside step presentation without altering solver state. */
export type StepConnectionMateStatus = 'solved' | 'conflict' | 'missing-part' | 'missing-face' | 'pending';
/** A read-only mate connection touching one of the current step's active occurrences. */
export interface StepConnection {
  mateId: string;
  kind: Mate['kind'];
  kindLabel: string;
  from: MateRef;
  to: MateRef;
  partnerState: StepConnectionPartnerState;
  partnerStepIndex?: number;
  partnerStepName?: string;
  mateStatus: StepConnectionMateStatus;
  mateReason?: string;
}

/** What the viewport shows for one step. */
export interface StepsDisplay {
  state: StepState;
  /** Whole top-level waiting instances left out of the view (unless waiting parts are shown faded). */
  hidden: ReadonlySet<string>;
  /** Nested waiting occurrence paths hidden inside partially visible sub-assemblies (when not faded). */
  hiddenNested: ReadonlySet<string>;
  /** Nested waiting occurrence paths dimmed inside partially visible sub-assemblies (when faded). */
  fadedNested: ReadonlySet<string>;
  /** Hosts kept opaque while whole waiting hosts fade (the viewer's isolate), or undefined when nothing fades. */
  opaque: readonly string[] | undefined;
  /** The step's own occurrences (top-level ids or nested paths), drawn highlighted. */
  highlight: readonly string[];
  /** The display-only explode scale: the step's, or 0. */
  explode: number;
}
/** The step `index` (clamped into the steps) as the viewport shows it; null when the document has no steps. `faded`: waiting parts drawn faded instead of left out. */
export function stepsDisplay(doc: Pick<StudioDoc, 'assemblySteps' | 'instances'>, index: number, faded: boolean): StepsDisplay | null {
  const n = stepsOf(doc).length; if (!n) return null;
  const state = stepStateOf(doc, clampStep(index, n)), waiting = state.waiting;
  const wholeWaiting = waiting.filter(id => !id.includes('/'));
  const nestedWaiting = waiting.filter(id => id.includes('/'));
  const shownHosts = [...new Set([...state.installed, ...state.active].map(hostOf))];
  return {
    state,
    hidden: faded ? new Set() : new Set(wholeWaiting),
    hiddenNested: faded ? new Set() : new Set(nestedWaiting),
    fadedNested: faded ? new Set(nestedWaiting) : new Set(),
    opaque: faded && wholeWaiting.length ? shownHosts : undefined,
    highlight: state.active,
    explode: state.step.explode ?? 0,
  };
}

/** Mates touching occurrences introduced by `state.active`, classifying step visibility separately from #814 mate status. */
export function stepConnections(
  doc: Pick<StudioDoc, 'instances' | 'assemblySteps' | 'mates'>,
  state: StepState,
  assembly?: { problems?: readonly Problem[]; tables?: ReadonlyMap<string, FaceTable>; tableFor?(part: string): FaceTable | undefined },
): StepConnection[] {
  const mates = doc.mates ?? [], steps = stepsOf(doc);
  if (!mates.length || !state.active.length) return [];
  const lastIndex = Math.max(0, steps.length - 1);
  const endpointValid = (part: string) => part === BASE || isValidSteppableRef(doc, part);
  const tableReadyFor = (part: string) => !assembly?.tables || assembly.tables.has(part === BASE ? BASE : hostOf(part));
  const out: StepConnection[] = [];

  for (const m of mates) {
    const aActive = state.active.some(id => isSameOrAncestorRef(id, m.a.part));
    const bActive = state.active.some(id => isSameOrAncestorRef(id, m.b.part));
    if (!aActive && !bActive) continue;
    const from = aActive ? m.a : m.b;
    const to = aActive ? m.b : m.a;

    let partnerState: StepConnectionPartnerState;
    let partnerStepIndex: number | undefined;
    let partnerStepName: string | undefined;
    if (to.part === BASE) {
      partnerState = 'base';
    } else if (!isValidSteppableRef(doc, to.part)) {
      partnerState = 'missing';
    } else {
      const covering = stepCoveringOccurrence(doc, to.part);
      if (!covering) {
        partnerState = state.index === lastIndex ? 'installed' : 'waiting';
      } else {
        partnerStepIndex = covering.index;
        partnerStepName = covering.step.name;
        partnerState = covering.index < state.index ? 'installed' : covering.index === state.index ? 'active' : 'waiting';
      }
    }

    const problem = assembly?.problems?.find(p => p.mate === m.id);
    let mateStatus: StepConnectionMateStatus;
    if (!endpointValid(m.a.part) || !endpointValid(m.b.part)) {
      mateStatus = 'missing-part';
    } else if (m.kind !== 'lock' && assembly?.tableFor) {
      if (!tableReadyFor(m.a.part) || !tableReadyFor(m.b.part)) {
        mateStatus = 'pending';
      } else if (!assembly.tableFor(m.a.part)?.[m.a.face] || !assembly.tableFor(m.b.part)?.[m.b.face]) {
        mateStatus = 'missing-face';
      } else {
        mateStatus = problem ? 'conflict' : 'solved';
      }
    } else {
      mateStatus = problem ? 'conflict' : 'solved';
    }

    out.push({
      mateId: m.id,
      kind: m.kind,
      kindLabel: KIND_LABEL[m.kind] ?? m.kind,
      from,
      to,
      partnerState,
      ...(partnerStepIndex !== undefined ? { partnerStepIndex, partnerStepName } : {}),
      mateStatus,
      ...(problem?.reason ? { mateReason: problem.reason } : {}),
    });
  }
  return out;
}

/** A position kept among `count` steps (0 when there are none). */
export const clampStep = (index: number, count: number): number => count > 0 ? Math.max(0, Math.min(count - 1, Math.trunc(Number.isFinite(index) ? index : 0))) : 0;
/** The position after moving `by` steps, kept among the steps (Prev and Next stop at the ends). */
export const stepAfter = (index: number, by: number, count: number): number => clampStep(index + by, count);

export const STEP_PLAYBACK_INTERVAL_MS = 1200;
export const STEP_PLAYBACK_SPEEDS = [0.5, 1, 2] as const;
export type StepPlaybackSpeed = (typeof STEP_PLAYBACK_SPEEDS)[number];

/** Interval in milliseconds for one discrete timed playback step at `speed`. */
export function playbackIntervalMs(speed: StepPlaybackSpeed): number {
  return Math.round(STEP_PLAYBACK_INTERVAL_MS / speed);
}

/** Starting position and active state when starting playback from `index` over `count` steps. */
export function stepPlaybackStart(index: number, count: number): { nextIndex: number; playing: boolean } {
  if (count <= 1) return { nextIndex: clampStep(index, count), playing: false };
  const current = clampStep(index, count);
  return { nextIndex: current >= count - 1 ? 0 : current, playing: true };
}

/** Next step and continuation state for one timed playback tick (discrete, no physics/tour interpolation). */
export function stepPlaybackNext(index: number, count: number, repeat: boolean): { nextIndex: number; keepPlaying: boolean } {
  if (count <= 1) return { nextIndex: clampStep(index, count), keepPlaying: false };
  const current = clampStep(index, count);
  if (current + 1 < count) return { nextIndex: current + 1, keepPlaying: true };
  return repeat ? { nextIndex: 0, keepPlaying: true } : { nextIndex: current, keepPlaying: false };
}

/** Map a step navigation key to the target step index, or null when the key does not navigate steps. */
export function stepKeyNavigation(key: string, current: number, count: number): number | null {
  if (count <= 0) return null;
  if (key === 'ArrowLeft' || key === 'ArrowUp' || key === 'PageUp') return stepAfter(current, -1, count);
  if (key === 'ArrowRight' || key === 'ArrowDown' || key === 'PageDown') return stepAfter(current, 1, count);
  if (key === 'Home') return 0;
  if (key === 'End') return clampStep(count - 1, count);
  return null;
}

/** Whether the host environment currently requests reduced motion (safe in SSR/Node). */
export function prefersReducedMotion(
  win: { matchMedia?(query: string): { matches: boolean } } | undefined = typeof window !== 'undefined' ? window : undefined,
): boolean {
  try {
    return win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true;
  } catch {
    return false;
  }
}

/** The orbit camera a recommended view means: the eye's distance and direction from the target. (The orbit camera does not roll, so `up` is kept in the file but the viewer's own up, +Z, is used.) */
export function cameraOfView(view: NonNullable<AssemblyStep['view']>, now: Pick<RenderCamera, 'fovY' | 'ortho'>): RenderCamera {
  const d: Vec3 = [view.eye[0] - view.target[0], view.eye[1] - view.target[1], view.eye[2] - view.target[2]], distance = Math.max(1, Math.hypot(d[0], d[1], d[2]));
  return { target: [...view.target], distance, yaw: Math.atan2(d[1], d[0]), pitch: Math.asin(Math.max(-1, Math.min(1, d[2] / distance))), fovY: now.fovY, ortho: now.ortho };
}
/** The recommended view that records a camera: where its eye is, what it looks at and which way is up. */
export function viewOfCamera(camera: RenderCamera): NonNullable<AssemblyStep['view']> {
  const c = new OrbitCamera(); c.target = [...camera.target]; c.distance = camera.distance; c.yaw = camera.yaw; c.pitch = camera.pitch;
  const b = c.basis(), r = (v: number[]) => v.map(x => +x.toFixed(4)) as Vec3;
  return { eye: r(b.eye), target: r(camera.target), up: r(b.up) };
}

/** What the selection offers while the panel is open: the step that introduces the one selected part or nested occurrence (`via` set when covered through a whole ancestor sub-assembly), or that it is in no step. */
export type StepOffer = { kind: 'go'; index: number; name: string; part: string; via?: string } | { kind: 'none'; part: string } | null;
export function stepOffer(doc: Pick<StudioDoc, 'assemblySteps' | 'instances'>, selection: readonly string[], shown: number): StepOffer {
  const id = singleTop(selection) ?? singleNested(selection);
  if (!id || !isValidSteppableRef(doc, id)) return null;
  const covering = stepCoveringOccurrence(doc, id);
  if (!covering) {
    if (!id.includes('/') && stepsOf(doc).some(s => s.add.some(entry => isSameOrAncestorRef(id, entry)))) return null;
    return stepsOf(doc).length ? { kind: 'none', part: id } : null;
  }
  return covering.index === shown ? null : {
    kind: 'go', index: covering.index, name: covering.step.name, part: id,
    ...(covering.via !== id ? { via: covering.via } : {}),
  };
}

/** An explicit, atomic transfer offer for several exact occurrences (top-level or nested). */
export interface StepBatchTransferOffer { target: string; parts: readonly string[] }
export function stepBatchTransferOffer(doc: Pick<StudioDoc, 'assemblySteps' | 'instances'>, selection: readonly string[], shown: number): StepBatchTransferOffer | null {
  const steps = stepsOf(doc);
  if (!Number.isInteger(shown) || shown < 0 || shown >= steps.length) return null;
  const target = steps[shown], parts = [...new Set(selection)];
  if (parts.length < 2 || parts.some(id => !isValidSteppableRef(doc, id))) return null;
  for (let i = 0; i < parts.length; i++) {
    for (let j = i + 1; j < parts.length; j++) if (refsOverlap(parts[i], parts[j])) return null;
    const targetConflict = target.add.some(existing => existing !== parts[i] && refsOverlap(parts[i], existing));
    if (targetConflict) return null;
  }
  const remainingConflict = parts.some(id => steps.some(s => s.id !== target.id && s.add.some(other => !parts.includes(other) && refsOverlap(id, other))));
  if (remainingConflict) return null;
  // Add selected remains the non-transferring action. Offer this separate action
  // only when at least one member must leave another instruction step.
  if (!parts.some(id => { const at = stepOfOccurrence(doc, id); return at !== undefined && at.index !== shown; })) return null;
  return { target: target.id, parts };
}

/** The selection the viewport lights (outline and gizmo) while a step is shown: entries on hidden waiting parts are left out, host or nested path alike. */
export const shownSelection = (
  selection: readonly string[],
  hidden: ReadonlySet<string>,
  hiddenNested?: ReadonlySet<string>,
): readonly string[] => {
  if (!hidden.size && !hiddenNested?.size) return selection;
  return selection.filter(id => {
    const clean = id.split('#')[0];
    if (hidden.has(hostOf(clean))) return false;
    if (hiddenNested?.size && (hiddenNested.has(clean) || [...hiddenNested].some(h => isSameOrAncestorRef(h, clean) || isSameOrAncestorRef(clean, h)))) return false;
    return true;
  });
};

/** Exact current-step navigation only (top-level id or valid nested occurrence path). No name/path remapping or document edits. */
export function canSelectStepPart(doc: Pick<StudioDoc, 'assemblySteps' | 'instances'>, index: number, stepId: string, partId: string): boolean {
  const steps = stepsOf(doc), instances = doc.instances ?? [];
  if (!Number.isSafeInteger(index) || index < 0 || index >= steps.length || steps[index].id !== stepId) return false;
  if (!isValidSteppableRef(doc, partId) || steps.filter(s => s.id === stepId).length !== 1) return false;
  if (new Set(instances.map(i => i.id)).size !== instances.length) return false;
  return steps[index].add.filter(id => id === partId).length === 1
    && steps.reduce((count, step) => count + step.add.filter(id => id === partId).length, 0) === 1;
}

/** Remove only an explicit selection wholly owned by the current instruction step. Never promote paths or filter mixed selections. */
export interface StepBatchTakeOutOffer { target: string; parts: readonly string[] }
export function stepBatchTakeOutOffer(doc: Pick<StudioDoc, 'assemblySteps' | 'instances'>, selection: readonly string[], shown: number): StepBatchTakeOutOffer | null {
  const steps = stepsOf(doc);
  if (!Number.isSafeInteger(shown) || shown < 0 || shown >= steps.length || selection.length < 2 || new Set(selection).size !== selection.length) return null;
  const target = steps[shown];
  // The core replacement normalizes duplicates; do not let this action clean unrelated retained members.
  if (new Set(target.add).size !== target.add.length || !selection.every(id => typeof id === 'string' && canSelectStepPart(doc, shown, target.id, id))) return null;
  return { target: target.id, parts: [...selection] };
}
