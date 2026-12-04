import type { DrawingBodySelector } from '@barocss/cad-model/drawing/scope';
import type { NativeEdgeCurveReply } from '@barocss/cad-model/engine/nativeEdgeCurve';
import type { EditableStepCopy } from '@barocss/cad-model/engine/editableStepCopy';
import type { StudioStepAssemblyImport } from '@barocss/cad-model/engine/stepAssembly';
import type { ContinuityReply, ContinuityRequest } from '@barocss/cad-model/engine/edgeContinuity';
import { rememberFaceTable } from '@barocss/cad-model/assembly/faces';
import type { BodyResult, EvalResult, PartSlot, VolumeEvaluation, StudioStep, StudioStepRootScope } from '@barocss/cad-model/engine/evaluate';
import { MeshReceiver, type WireResult } from '@barocss/cad-model/engine/meshWire';
import type { DisplayMesh } from '@barocss/cad-model/engine/mesh';
import type { Proposal } from '@barocss/cad-model/engine/schema/proposals';
import type { FriendlyError } from '@barocss/cad-model/engine/errors';
import type { PlanarFaceOutlineInsetAssociation, SketchNode, StudioDoc } from '@barocss/cad-model/engine/doc';
import type { DrawingResult } from '@barocss/cad-model/drawing/project';
import type { DrawingSection } from '@barocss/cad-model/drawing/types';
import type { TimedSweep } from '@barocss/cad-model/robot/ccd';
import type { WorkspaceMap } from '@barocss/cad-model/robot/workspace';
import { stepMetadata } from './stepMetadata';
import { WireSender } from '@barocss/cad-model/engine/wireDoc';
import { lookKey } from '@barocss/cad-model/app';
import { CadOperationAbortError, type CadOperationProgress, type MeshDiagnosis, type MeshRepairResult, type MeshRepairSteps, type StepPresentationLossSummary } from '@barocss/cad';
import { Lanes, type LaneReply } from './lanes';
import { receiveNativeMass, receiveNativeMassPatch, type NativeMassSource } from '@barocss/cad-model/engine/nativeMassWire';
import type { SketchPlane } from '@barocss/cad-model/sketch/plane';
import type { relinkAssociativeInset } from '@barocss/cad-model/app/associativeInsetRelink';
import type { NativeMidpointFace } from '@barocss/cad-model/app/nativeMidpointPlane';
import type { DrawingAutoFixOptions, DrawingAutoFixResult, MassReply } from './engine.worker';
import type { ProposalCalloutReply } from './proposalDrawingCallouts';
import type { RobotSweepInput, RobotWorkspaceInput } from './robotTasks';

export type { LaneReply } from './lanes';
export type { CadOperationProgress } from '@barocss/cad';
export type { DrawingAutoFixOptions, DrawingAutoFixResult, MassReply } from './engine.worker';

export interface WorkerOperationOptions {
  readonly signal?: AbortSignal;
  readonly onProgress?: (progress: CadOperationProgress) => void;
}

/** A proposal's diff as the viewport overlays it (G12). */
export interface ProposalOverlay {
  added: { mesh: DisplayMesh; volume: number } | null;
  removed: { mesh: DisplayMesh; volume: number } | null;
  changedFaces: { name: string; kind: 'added' | 'removed' | 'changed' }[];
  method: 'boolean' | 'faces';
  why: string | null;
  stockRemovedMM3?: number;
  directSheets?: { positions: Float32Array; normals: Float32Array; indices: Uint32Array }[];
}

export interface InsetRelinkPreview {
  association: PlanarFaceOutlineInsetAssociation;
  plane: SketchPlane;
  rings: [number, number][][];
  volume: number;
}
export type InsetRelinkReply = { preview: InsetRelinkPreview } | { error: string; field?: 'insetMM' };
export type StoredInsetReply = { ok: true } | { error: string; roundedInsetOpeningClosed?: true };
export type FaceEndDistanceReply = { distance: number } | { error: string };
export type MidpointPlaneReply = { plane: SketchPlane } | { error: string };
export type FootprintReply = { sketch: SketchNode } | { error: string };
export type VolumeReply = VolumeEvaluation | { ok: false; error: 'stopped' };
export type RobotSweepReply = { sweep: TimedSweep } | { error: string };
export type RobotWorkspaceReply = { workspace: WorkspaceMap } | { error: string };
export type DrawingAutoFixReply = { autoFix: DrawingAutoFixResult } | { error: string };

export interface EngineClientOptions {
  /** Override worker creation (e.g., custom bundler entry or test mock). */
  createWorker?: () => Worker;
}

// A review depends on the authored revision fields. Transport the nodes through the usual shared table.
function packProposalReview(wire: WireSender, doc: StudioDoc) {
  const packed = wire.pack(doc, { assemblyCuts: true });
  return { ...packed, doc: { ...doc, nodes: packed.doc.nodes, proposals: undefined, history: undefined } };
}

/** Build a CadOperationAbortError preserving any string or Error reason attached to `signal`. */
function abortErrorFromSignal(signal?: AbortSignal): CadOperationAbortError {
  const reason = signal?.reason;
  return new CadOperationAbortError(
    typeof reason === 'string' && reason
      ? reason
      : reason instanceof Error && reason.message
        ? reason.message
        : 'Operation aborted',
  );
}

/** An evaluation's face table kept on this side (by the part's content), so face reads here do not evaluate it again (PERF3 A1). */
function remembered(doc: StudioDoc, r: EvalResult): void { if (r.ok && r.faceTable) rememberFaceTable(doc, r.faceTable); }

/** One worker; the newest evaluation wins and stale replies are dropped. */
export class EngineClient {
  private worker: Worker | null = null;
  private state: 'idle' | 'active' | 'failed' | 'disposed' = 'idle';
  private failure: FriendlyError | null = null;
  private next = 1;
  private epoch = 0;
  private nativeSources = new Map<number, NativeMassSource>();
  private massSource: NativeMassSource | null = null;
  private pending = new Map<number, (data: unknown) => void>();
  private rejectors = new Map<number, (reason: unknown) => void>();
  private signalCleanups = new Map<number, () => void>();
  /** Progress or stage updates as the worker posts them, by request. */
  private progress = new Map<number, (stageOrProgress: string | CadOperationProgress) => void>();
  private latestEval = 0;
  /** Every request's document goes through this, in the order the worker receives them. */
  private wire: WireSender | null = null;
  /** Replies' meshes by slot (the worker sends only those it has not sent there last time, PERF3 B12), and each evaluation's slot. */
  private meshesIn = new MeshReceiver();
  private slots = new Map<number, string>();
  /** O9: the lanes requests go on (lanes.ts): a newer request on a lane makes the older come back stale. */
  private lanes = new Lanes();
  /** O18: who hears the masses the worker posts after an evaluation's reply (by mass ref, unplaced). */
  private massListeners = new Set<(masses: MassReply['masses']) => void>();

  private failureListeners = new Set<(error: FriendlyError) => void>();
  private readonly createWorker: () => Worker;

  constructor(options?: EngineClientOptions) {
    this.createWorker = options?.createWorker ?? (() => new Worker(new URL('./engine.worker.ts', import.meta.url), { type: 'module' }));
  }

  /** Construction has no worker or global subscription. A committed caller acquires them on its first request. */
  private start(): boolean {
    if (this.state === 'active') return true;
    if (this.state === 'failed' || this.state === 'disposed') return false;
    const epoch = ++this.epoch;
    try {
      this.worker = this.createWorker();
      this.wire = new WireSender(); this.state = 'active';
      this.worker.onerror = event => { if (epoch === this.epoch) { event.preventDefault(); this.fail(new Error(event.message || 'The engine worker failed.')); } };
      this.worker.onmessageerror = () => { if (epoch === this.epoch) this.fail(new Error('The engine worker reply could not be read.')); };
      this.worker.onmessage = (event: MessageEvent<{ id: number; cancelled?: boolean; progress?: string | CadOperationProgress; result?: WireResult; nativeMass?: unknown[]; error?: string } | MassReply>) => {
        if (epoch !== this.epoch) return;
        if ('masses' in event.data) {
          const source = this.massSource;
          const current = source ? event.data.masses.filter(m => receiveNativeMassPatch(m.fields, m.ref, m.nativeMass, source)) : [];
          if (current.length) for (const listen of this.massListeners) listen(current);
          return;
        }
        if (event.data.progress !== undefined) { this.progress.get(event.data.id)?.(event.data.progress); return; }
        this.cleanupRequestMeta(event.data.id);
        // (Every evaluation reply, stale ones too, in the order posted: the held meshes follow the worker's.)
        const slot = this.slots.get(event.data.id);
        this.slots.delete(event.data.id);
        if (slot !== undefined && event.data.result) {
          try { (event.data as { result: EvalResult }).result = this.meshesIn.unpack(slot, event.data.result); }
          catch (e) { (event.data as { result: EvalResult }).result = { ok: false, revision: 0, error: { title: 'Evaluation lost', hint: 'Evaluate again.', detail: e instanceof Error ? e.message : String(e) }, wallTime: 0 }; }
        }
        const source = this.nativeSources.get(event.data.id);
        this.nativeSources.delete(event.data.id);
        const result = event.data.result as EvalResult | undefined;
        if (source && result?.ok && result.revision === source.revision && (source.slot !== 'evaluate' || source.requestId === this.latestEval)) {
          const envelopes = event.data.nativeMass;
          if (Array.isArray(envelopes) && envelopes.length === result.bodies.length) {
            for (let i = 0; i < result.bodies.length; i++) receiveNativeMass(result.bodies[i], envelopes[i], source);
          }
        }
        const reject = this.rejectors.get(event.data.id);
        this.rejectors.delete(event.data.id);
        const resolve = this.pending.get(event.data.id);
        this.pending.delete(event.data.id);
        if (event.data.cancelled && reject) {
          reject(new CadOperationAbortError(typeof event.data.error === 'string' ? event.data.error : 'Operation cancelled'));
          return;
        }
        resolve?.(event.data);
      };
      return true;
    } catch (error) { this.fail(error); return false; }
  }
  /**
   * Stops whatever the worker is computing (a long Boolean on a mesh, D42): the worker is ended and a new one
   * started (its caches empty); every request waiting gets a refusal ("Stopped").
   */
  restart(): boolean {
    if (this.state === 'disposed') return false;
    const teardown = this.retire('idle');
    if (teardown) { this.fail(teardown); return false; }
    this.failure = null; return this.start();
  }

  /** Final release. A disposed client cannot restart or acquire another worker. */
  dispose(): void {
    if (this.state === 'disposed') return;
    this.retire('disposed'); this.massListeners.clear(); this.failureListeners.clear(); this.lanes = new Lanes();
  }

  /** Worker failure is terminal until an explicit host restart. It does not silently change the host's worker session. */
  onFailure(listen: (error: FriendlyError) => void): () => void {
    if (this.state === 'disposed') return () => {};
    this.failureListeners.add(listen); return () => { this.failureListeners.delete(listen); };
  }

  private refusal(error: FriendlyError = { title: 'Stopped', hint: 'The computation was stopped.', detail: '' }) {
    return { result: { ok: false as const, revision: 0, error, wallTime: 0 }, step: { error: 'cancelled' }, drawing: { ok: false, error }, bytes: null, error: 'stopped', why: 'stopped', cancelledEvaluation: this.latestEval };
  }

  private cleanupRequestMeta(id: number): void {
    this.progress.delete(id);
    this.signalCleanups.get(id)?.();
    this.signalCleanups.delete(id);
  }

  private bindOperationOptions(id: number, options: WorkerOperationOptions | undefined, reject: (reason: unknown) => void): boolean {
    if (options?.signal?.aborted) {
      reject(abortErrorFromSignal(options.signal));
      return false;
    }
    if (options?.onProgress) {
      const cb = options.onProgress;
      this.progress.set(id, p => cb(typeof p === 'string' ? { stage: p, completed: 0, total: 1, fraction: 0 } : p));
    }
    if (options?.signal) {
      this.rejectors.set(id, reject);
      const signal = options.signal;
      const onAbort = () => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        this.rejectors.delete(id);
        // Keep `this.slots` until the worker reply arrives so MeshReceiver stays aligned with MeshSender
        // if the worker packed a result before receiving `{ type: 'cancel', id }`.
        this.nativeSources.delete(id);
        this.cleanupRequestMeta(id);
        if (this.latestEval === id) { this.latestEval = 0; this.massSource = null; }
        if (this.worker && this.state === 'active') {
          try { this.worker.postMessage({ type: 'cancel', id }); } catch { /* Best-effort cancel notification. */ }
        }
        reject(abortErrorFromSignal(signal));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.signalCleanups.set(id, () => signal.removeEventListener('abort', onAbort));
    }
    return true;
  }

  private retire(state: 'idle' | 'failed' | 'disposed', error?: FriendlyError): Error | null {
    const cancelled = this.refusal(error), pending = this.pending, worker = this.worker, wire = this.wire;
    const cleanups = [...this.signalCleanups.values()];
    this.epoch++; this.state = state;
    this.worker = null; this.wire = null; this.meshesIn = new MeshReceiver();
    this.pending = new Map(); this.rejectors.clear(); this.signalCleanups.clear(); this.progress.clear(); this.slots.clear(); this.nativeSources.clear(); this.massSource = null; this.latestEval = 0;
    for (const cleanup of cleanups) cleanup();
    let teardown: Error | null = null;
    const record = (cause: unknown) => { teardown ??= cause instanceof Error ? cause : new Error(String(cause)); };
    try {
      if (worker) {
        try { worker.onmessage = null; worker.onerror = null; worker.onmessageerror = null; } catch (cause) { record(cause); }
        try { worker.terminate(); } catch (cause) { record(cause); }
      }
    } finally {
      try { wire?.dispose(); } finally {
        try { for (const resolve of pending.values()) resolve(cancelled); } finally { pending.clear(); }
      }
    }
    return teardown;
  }

  private fail(cause: unknown): void {
    if (this.state === 'disposed' || this.state === 'failed') return;
    const error = { title: 'Engine worker failed', hint: 'Your document is unchanged. Retry to start the engine again.', detail: cause instanceof Error ? cause.message : String(cause) };
    this.failure = error; this.retire('failed', error);
    for (const listen of this.failureListeners) listen(error);
  }

  /** Prepare and post together: a failed pack must never leave a sender available for another request. */
  private post(id: number, prepare: () => unknown): void {
    if (!this.start()) {
      const cancelled = this.refusal(this.failure ?? undefined), resolve = this.pending.get(id);
      this.pending.delete(id); this.rejectors.delete(id); this.cleanupRequestMeta(id); this.slots.delete(id); this.nativeSources.delete(id);
      if (this.latestEval === id) { this.latestEval = 0; this.massSource = null; }
      resolve?.(cancelled); return;
    }
    try { this.worker!.postMessage(prepare()); } catch (error) { this.fail(error); }
  }

  /** O18: the deferred masses as the worker works them out (each a body's, by its `massRef`); the returned function stops listening. */
  onMasses(listen: (masses: MassReply['masses']) => void): () => void { if (this.state === 'disposed') return () => {}; this.massListeners.add(listen); return () => { this.massListeners.delete(listen); }; }

  /**
   * O9: a request on a lane — `engine.latest('preview', { revision, source }, () => engine.preview(doc, revision))` — its
   * reply, stale when a newer request went on the same lane first (a late reply never overwrites what overtook it).
   */
  latest<T>(lane: string, asked: { revision: number; source: string }, request: () => Promise<T>): Promise<LaneReply<T>> { return this.state === 'disposed' ? Promise.resolve({ stale: true, lane, revision: asked.revision }) : this.lanes.run(lane, asked, request); }

  evaluate(doc: StudioDoc, revision: number, screwWinding?: number, options?: WorkerOperationOptions): Promise<EvalResult | null> {
    if (options?.signal?.aborted) {
      return Promise.reject(abortErrorFromSignal(options.signal));
    }
    const id = this.next++; this.latestEval = id;
    return new Promise((resolve, reject) => {
      if (!this.bindOperationOptions(id, options, reject)) return;
      this.pending.set(id, data => { const r = (data as { result: EvalResult }).result; remembered(doc, r); resolve(id === this.latestEval || (data as { cancelledEvaluation?: number }).cancelledEvaluation === id ? r : null); });
      this.slots.set(id, 'evaluate');
      this.post(id, () => {
        const nativeSource = { epoch: this.epoch, requestId: id, revision, slot: 'evaluate' };
        this.nativeSources.set(id, nativeSource); this.massSource = nativeSource;
        return { type: 'evaluate', id, doc: this.wire!.pack(doc), revision, nativeSource, screwWinding };
      });
    });
  }

  /** A command's preview (its own cache, no mass properties): never dropped as stale. */
  preview(doc: StudioDoc, revision: number, cutFeature?: string, flangeFeature?: string, options?: WorkerOperationOptions): Promise<EvalResult> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      if (!this.bindOperationOptions(id, options, reject)) return;
      this.pending.set(id, data => resolve((data as { result: EvalResult }).result));
      this.slots.set(id, 'preview');
      this.post(id, () => ({ type: 'preview', id, doc: this.wire!.pack(doc), revision, cutFeature, ...(flangeFeature ? { flangeFeature } : {}) }));
    });
  }

  previewInsetRelink(doc: StudioDoc, index: number, pick: Parameters<typeof relinkAssociativeInset>[2], revision: number): Promise<InsetRelinkReply> {
    const id = this.next++;
    return new Promise(resolve => {
      this.pending.set(id, data => resolve(data as InsetRelinkReply));
      this.post(id, () => ({ type: 'insetRelink', id, doc: this.wire!.pack(doc), index, pick, revision }));
    });
  }

  verifyStoredInsets(doc: StudioDoc): Promise<StoredInsetReply> {
    const id = this.next++;
    return new Promise(resolve => {
      this.pending.set(id, data => resolve(data as StoredInsetReply));
      this.post(id, () => ({ type: 'verifyStoredInsets', id, doc: this.wire!.pack(doc) }));
    });
  }

  faceEndDistance(doc: StudioDoc, index: number): Promise<FaceEndDistanceReply> {
    const id = this.next++;
    return new Promise(resolve => {
      this.pending.set(id, data => resolve(data as FaceEndDistanceReply));
      this.post(id, () => ({ type: 'faceEndDistance', id, doc: this.wire!.pack(doc), index }));
    });
  }

  nativeEdgeCurve(doc: StudioDoc, key: string, picked: DisplayMesh['edges'][number]['nativeJoint']): Promise<NativeEdgeCurveReply> {
    const id = this.next++;
    return new Promise(resolve => {
      this.pending.set(id, data => resolve(data as NativeEdgeCurveReply));
      this.post(id, () => ({ type: 'nativeEdgeCurve', id, doc: this.wire!.pack(doc), key, picked }));
    });
  }

  edgeContinuity(doc: StudioDoc, key: string, input: ContinuityRequest): Promise<ContinuityReply> {
    const id = this.next++;
    return new Promise(resolve => {
      this.pending.set(id, data => resolve(data as ContinuityReply));
      this.post(id, () => ({ type: 'edgeContinuity', id, doc: this.wire!.pack(doc), key, input }));
    });
  }

  midpointPlane(doc: StudioDoc, key: string, faces: readonly [NativeMidpointFace, NativeMidpointFace]): Promise<MidpointPlaneReply> {
    const id = this.next++;
    return new Promise(resolve => {
      this.pending.set(id, data => resolve(data as MidpointPlaneReply));
      this.post(id, () => ({ type: 'midpointPlane', id, doc: this.wire!.pack(doc), key, faces }));
    });
  }

  projectFootprint(doc: StudioDoc, key: string): Promise<FootprintReply> {
    const id = this.next++;
    return new Promise(resolve => {
      this.pending.set(id, data => resolve(data as FootprintReply));
      this.post(id, () => ({ type: 'projectFootprint', id, doc: this.wire!.pack(doc), key }));
    });
  }

  /** The section view's split part (a cache of its own, so dragging the plane leaves a command's preview alone). */
  section(doc: StudioDoc, revision: number): Promise<EvalResult> {
    const id = this.next++;
    return new Promise(resolve => {
      this.pending.set(id, data => resolve((data as { result: EvalResult }).result));
      this.slots.set(id, 'section');
      this.post(id, () => ({ type: 'section', id, doc: this.wire!.pack(doc), revision }));
    });
  }

  /**
   * The mould's view (G6): its parting loops, and its two halves' bodies when asked (built in the worker); null without a
   * pull, with why when the halves cannot be built.
   */
  mould(doc: StudioDoc, revision: number, halves: boolean): Promise<{ pull: [number, number, number]; loops: { points: [number, number, number][]; closed: boolean; flat: boolean }[]; why: string | null; plus: BodyResult[]; minus: BodyResult[] } | { error: string } | null> {
    const id = this.next++;
    return new Promise(resolve => {
      this.pending.set(id, data => {
        const d = data as { result: EvalResult; mould: { pull: [number, number, number]; loops: { points: [number, number, number][]; closed: boolean; flat: boolean }[]; why: string | null; plus: number; halves: boolean } | null; why: string | null };
        if (d.why) { resolve({ error: d.why }); return; }
        if (!d.mould) { resolve(null); return; }
        const bodies = d.result.ok ? d.result.bodies : [];
        resolve({ pull: d.mould.pull, loops: d.mould.loops, why: d.mould.why, plus: bodies.slice(0, d.mould.plus), minus: bodies.slice(d.mould.plus) });
      });
      this.slots.set(id, 'mould');
      this.post(id, () => ({ type: 'mould', id, doc: this.wire!.pack(doc), revision, halves, mould: doc.mould }));
    });
  }

  /**
   * Another part on its own (an instance, or a check's, an agent's or a reference's version of this one): never
   * dropped as stale. `slot`: what it is for — each keeps its own last snapshot in the worker (PERF3 B12).
   */
  part(doc: StudioDoc, revision: number, slot: PartSlot = 'part', screwWinding?: number, options?: WorkerOperationOptions): Promise<EvalResult> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      if (!this.bindOperationOptions(id, options, reject)) return;
      this.pending.set(id, data => { const r = (data as { result: EvalResult }).result; remembered(doc, r); resolve(r); });
      this.slots.set(id, `part:${slot}`);
      this.post(id, () => {
        const nativeSource = { epoch: this.epoch, requestId: id, revision, slot: `part:${slot}` };
        this.nativeSources.set(id, nativeSource);
        return { type: 'part', id, doc: this.wire!.pack(doc), revision, slot, nativeSource, screwWinding };
      });
    });
  }

  /**
   * What a proposal adds to and takes from the part (G12, `proposalDiff` in the worker, kept there by `key`): the added and
   * removed material's meshes and volumes, the faces by persistent name, and the method ('faces': the Boolean refused, why).
   */
  proposalDiff(base: StudioDoc, proposed: StudioDoc, revision: number, key: { revision: string; proposal: string }, review?: Proposal): Promise<ProposalOverlay | { error: string }> {
    const id = this.next++;
    return new Promise(resolve => {
      this.pending.set(id, data => {
        const d = data as { result?: EvalResult; diff: (Omit<ProposalOverlay, 'added' | 'removed' | 'directSheets'> & { added: number | null; removed: number | null }) | null; why: string | null };
        if (!d.diff) { resolve({ error: d.why ?? 'stopped' }); return; }
        const bodies = d.result?.ok ? d.result.bodies : [], mesh = (k: string) => bodies.find(b => b.key === k)?.mesh ?? null;
        const { added, removed, ...details } = d.diff;
        resolve({ ...details, added: added !== null ? { mesh: mesh('added')!, volume: added } : null, removed: removed !== null ? { mesh: mesh('removed')!, volume: removed } : null });
      });
      this.slots.set(id, 'proposalDiff');
      this.post(id, () => {
        const baseWire = review ? packProposalReview(this.wire!, base) : this.wire!.pack(base);
        const proposedWire = review ? packProposalReview(this.wire!, proposed) : this.wire!.pack(proposed);
        return { type: 'proposalDiff', id, doc: baseWire, proposed: proposedWire, revision, key, review };
      });
    });
  }

  proposalDrawingCallouts(working: StudioDoc, candidate: StudioDoc): Promise<ProposalCalloutReply> {
    const id = this.next++;
    return new Promise(resolve => {
      this.pending.set(id, data => resolve((data as { callouts?: ProposalCalloutReply }).callouts ?? { error: 'Drawing check stopped.' }));
      this.post(id, () => {
        return { type: 'proposalDrawingCallouts', id, doc: packProposalReview(this.wire!, working), proposed: packProposalReview(this.wire!, candidate) };
      });
    });
  }

  /** A part's bodies' volumes only, no meshes (a clash probe's intersection). */
  volumes(doc: StudioDoc): Promise<VolumeReply> {
    const id = this.next++;
    return new Promise(resolve => {
      this.pending.set(id, data => resolve((data as { volumes?: VolumeEvaluation }).volumes ?? { ok: false, error: 'stopped' }));
      this.post(id, () => ({ type: 'volumes', id, doc: this.wire!.pack(doc), intersection: doc.nodes.length - 1 }));
    });
  }

  /** A placed part's display bodies (copies of one part share its tessellation): never dropped as stale. */
  placed(doc: StudioDoc, base: StudioDoc, place: { m: number[]; t: [number, number, number] }, revision: number): Promise<EvalResult> {
    const id = this.next++;
    return new Promise(resolve => {
      this.pending.set(id, data => resolve((data as { result: EvalResult }).result));
      this.slots.set(id, 'placed');
      this.post(id, () => {
        const nativeSource = { epoch: this.epoch, requestId: id, revision, slot: 'placed' };
        this.nativeSources.set(id, nativeSource);
        return { type: 'placed', id, doc: this.wire!.pack(doc), base: this.wire!.pack(base), place, revision, nativeSource };
      });
    });
  }

  /** Offload robot continuous collision sweep (`sweepLinks` + `sweepTimed`) to the engine worker (#915). */
  robotSweep(input: RobotSweepInput): Promise<RobotSweepReply> {
    const id = this.next++;
    return new Promise(resolve => {
      this.pending.set(id, data => {
        const d = data as { sweep?: TimedSweep; error?: string };
        resolve(d.sweep ? { sweep: d.sweep } : { error: d.error ?? 'stopped' });
      });
      this.post(id, () => ({ type: 'robotSweep', id, input }));
    });
  }

  /** Offload robot workspace voxel mapping (`sweepLinks` + `workspaceMap`) to the engine worker (#915). */
  robotWorkspace(input: RobotWorkspaceInput): Promise<RobotWorkspaceReply> {
    const id = this.next++;
    return new Promise(resolve => {
      this.pending.set(id, data => {
        const d = data as { workspace?: WorkspaceMap; error?: string };
        resolve(d.workspace ? { workspace: d.workspace } : { error: d.error ?? 'stopped' });
      });
      this.post(id, () => ({ type: 'robotWorkspace', id, input }));
    });
  }

  /** Offload multi-round drawing auto-fix (`fixRound` 64-try placement loop) to the engine worker (#915). */
  drawingAutoFix(doc: StudioDoc, options: DrawingAutoFixOptions): Promise<DrawingAutoFixReply> {
    const id = this.next++;
    return new Promise(resolve => {
      this.pending.set(id, data => {
        const d = data as { autoFix?: DrawingAutoFixResult; error?: string };
        resolve(d.autoFix ? { autoFix: d.autoFix } : { error: d.error ?? 'stopped' });
      });
      this.post(id, () => ({ type: 'drawingAutoFix', id, doc: this.wire!.pack(doc, { assemblyCuts: true }), options }));
    });
  }

  /** A STEP file's meshes when it holds nothing else (R3.5), else null. */
  stepMeshes(step: string, options?: WorkerOperationOptions): Promise<{ name: string; positions: Float64Array; indices: Uint32Array }[] | null | { error: string }> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      if (!this.bindOperationOptions(id, options, reject)) return;
      this.pending.set(id, data => { const d = data as { meshes?: { name: string; positions: Float64Array; indices: Uint32Array }[] | null; error?: string }; resolve(d.error ? { error: d.error } : d.meshes ?? null); });
      this.post(id, () => ({ type: 'stepMeshes', id, step }));
    });
  }
  /** A STEP assembly decoded into a multi-level StudioDoc with shared definitions and placements, or null for a plain part (#805). */
  stepAssembly(step: string, name: string, options?: WorkerOperationOptions & { onPresentationLosses?: (result: StepPresentationLossSummary) => void }): Promise<StudioStepAssemblyImport | null | { error: string }> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      if (!this.bindOperationOptions(id, options, reject)) return;
      this.pending.set(id, data => {
        const d = data as { assembly?: StudioStepAssemblyImport | null; error?: string; presentationLosses?: StepPresentationLossSummary };
        if (!d.error && d.presentationLosses) options?.onPresentationLosses?.(d.presentationLosses);
        resolve(d.error ? { error: d.error } : d.assembly ?? null);
      });
      this.post(id, () => ({ type: 'stepAssembly', id, step, name, ...(options?.onPresentationLosses ? { reportPresentationLosses: true } : {}) }));
    });
  }
  /** What is wrong with a mesh (M3), worked out in the worker. */
  diagnose(positions: ArrayLike<number>, indices: ArrayLike<number>): Promise<MeshDiagnosis | { error: string }> {
    const id = this.next++;
    return new Promise(resolve => {
      this.pending.set(id, data => { const d = data as { diagnosis?: MeshDiagnosis; error?: string }; resolve(d.diagnosis ?? { error: d.error ?? 'stopped' }); });
      this.post(id, () => ({ type: 'diagnose', id, positions, indices }));
    });
  }
  /** A mesh repaired by the steps in the worker, its stages told as it goes; stopped by `restart` or `signal`. */
  repair(positions: ArrayLike<number>, indices: ArrayLike<number>, steps: MeshRepairSteps, onStage: (stage: string) => void, options?: WorkerOperationOptions): Promise<MeshRepairResult | { error: string }> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      if (!this.bindOperationOptions(id, options, reject)) return;
      this.progress.set(id, stageOrProgress => {
        if (typeof stageOrProgress === 'string') onStage(stageOrProgress);
        else { onStage(stageOrProgress.stage); options?.onProgress?.(stageOrProgress); }
      });
      this.pending.set(id, data => { const d = data as { repair?: MeshRepairResult; error?: string }; resolve(d.repair ?? { error: d.error ?? 'stopped' }); });
      this.post(id, () => ({ type: 'repair', id, positions, indices, steps }));
    });
  }

  step(doc: StudioDoc, name: string, meshes?: 'auto' | 'tessellated' | 'planar', rootScope?: StudioStepRootScope, options?: WorkerOperationOptions): Promise<StudioStep | { error: string }> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      if (!this.bindOperationOptions(id, options, reject)) return;
      this.pending.set(id, data => resolve((data as { step: StudioStep | { error: string } }).step));
      this.post(id, () => ({ type: 'step', id, doc: this.wire!.pack(doc), metadata: stepMetadata(doc), name, ...(meshes ? { meshes } : {}), rootScope }));
    });
  }

  editableStepCopy(doc: StudioDoc): Promise<EditableStepCopy> {
    const id = this.next++;
    return new Promise(resolve => {
      this.pending.set(id, data => resolve((data as { copy?: EditableStepCopy }).copy ?? { error: 'Editable STEP check stopped.' }));
      this.post(id, () => ({ type: 'editableStepCopy', id, doc: this.wire!.pack(doc) }));
    });
  }

  /** The part's drawing views (hidden-line projections), never dropped as stale. */
  /** `made` (O174): a part's drawing — its bought elements left out of the views and the sections; an assembly's keeps them. */
  drawing(doc: StudioDoc, options: { tangentEdges?: boolean; sections?: DrawingSection[]; orientation?: 'x+' | 'y+' | 'x-'; made?: boolean; body?: DrawingBodySelector } = {}): Promise<DrawingResult> {
    const id = this.next++;
    return new Promise(resolve => {
      this.pending.set(id, data => resolve((data as { drawing: DrawingResult }).drawing));
      this.post(id, () => ({ type: 'drawing', id, doc: this.wire!.pack(doc, { assemblyCuts: true }), options }));
    });
  }

  stl(
    doc: StudioDoc,
    key: string,
    options?: {
      readonly segmentsPerQuarter?: number;
      readonly format?: 'binary' | 'ascii-named-faces';
      readonly unitScale?: number;
      readonly orientToBed?: boolean;
      readonly direction?: readonly number[];
    },
  ): Promise<Uint8Array | { error: string } | null> {
    const id = this.next++;
    let resolvedOptions = options;
    if (options?.orientToBed && !options.direction) {
      const look = doc.bodies?.[lookKey(doc.nodes, { key })] ?? doc.bodies?.[key];
      const dir = look?.printFace
        ? [-look.printFace.normal[0], -look.printFace.normal[1], -look.printFace.normal[2]]
        : doc.print?.direction;
      if (dir) resolvedOptions = { ...options, direction: dir };
    }
    return new Promise(resolve => {
      this.pending.set(id, data => {
        const d = data as { bytes?: Uint8Array | null; error?: string };
        resolve(typeof d.error === 'string' ? { error: d.error } : d.bytes ?? null);
      });
      this.post(id, () => ({ type: 'stl', id, doc: this.wire!.pack(doc), key, ...(resolvedOptions ? { options: resolvedOptions } : {}) }));
    });
  }
}
