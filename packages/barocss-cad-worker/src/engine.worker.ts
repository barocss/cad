/// <reference lib="webworker" />
import type { DrawingBodySelector } from '@barocss/cad-model/drawing/scope';
import { readNativeEdgeCurve } from '@barocss/cad-model/engine/nativeEdgeCurve';
import { editableStepCopy } from '@barocss/cad-model/engine/editableStepCopy';
import { importStudioStepAssemblyAsync } from '@barocss/cad-model/engine/stepAssembly';
import { brepsFor, deferMasses, evaluateDoc, evaluateDocAsync, evaluatePart, evaluatePartAsync, evaluatePlaced, evaluatePreviewAsync, evaluateVolumes, massOfRef, shareMeshes, exportStudioStep, stepDirectGeometryLoss, stlFor, type BodyResult, type EvalResult, type PartSlot, type StudioStepRootScope } from '@barocss/cad-model/engine/evaluate';
import { nativeMassEnvelope, type NativeMassEnvelope, type NativeMassSource } from '@barocss/cad-model/engine/nativeMassWire';
import { MeshSender } from '@barocss/cad-model/engine/meshWire';
import { bodyKeyOf, currentFaceEndDistance, partSnapshot, resolveAssociativeSketch } from '@barocss/cad-model/engine/part';
import { prefixDoc } from '@barocss/cad-model/engine/doc';
import { validateRoundedInsetDocument } from '@barocss/cad-model/sketch/internal/roundedInsetRecipe';
import { relinkAssociativeInset } from '@barocss/cad-model/app/associativeInsetRelink';
import { isRefusal } from '@barocss/cad-model/engine/refusal';
import { planeOf, profileRings } from '@barocss/cad-model/app/profiles';
import { toLocal } from '@barocss/cad-model/sketch/plane';
import { readEdgeContinuity, type ContinuityRequest } from '@barocss/cad-model/engine/edgeContinuity';
import { nativeMidpointPlane, type NativeMidpointFace } from '@barocss/cad-model/app/nativeMidpointPlane';
import { projectMaterialFootprint } from '@barocss/cad-model/engine/materialFootprint';
import { projectViews } from '@barocss/cad-model/drawing/project';
import { sectionsCut } from '@barocss/cad-model/drawing/section';
import { detailLetter, isDetailRef, type DimView, type DrawingSection, type DrawingSettings } from '@barocss/cad-model/drawing/types';
import { fixRound, fixRoundsOutcome, fixRoundsStart, type DrawingFix, type DrawingIssue } from '@barocss/cad-model/drawing/issues';
import { forSheet, mergeSheet } from '@barocss/cad-model/drawing/sheets';
import { drawingInputs } from '@barocss/cad-model/chat/drawing';
import { WireReceiver, type WireDoc } from '@barocss/cad-model/engine/wireDoc';
import { receiveStepMetadata, type StepMetadata } from './stepMetadata';
import { mouldView } from './mouldView';
import { proposalDiffFor } from '@barocss/cad-model/chat/proposalDiff';
import { proposalIsStale } from '@barocss/cad-model/chat/proposals';
import { racetrackAccessProposal, reviewedRacetrackAccessEvidence } from '@barocss/cad-model/chat/racetrackAccessProposalReview';
import { requirementEvidenceRevision } from '@barocss/cad-model/util/digest';
import { proposalDrawingCallouts } from './proposalDrawingCallouts';
import { runRobotSweep, runRobotWorkspace, type RobotSweepInput, type RobotWorkspaceInput } from './robotTasks';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import type { Proposal } from '@barocss/cad-model/engine/schema/proposals';
import { CadOperationAbortError, checkOutput, diagnoseMesh, inspectStepPresentationLosses, isAbortError, massPropertiesOf, repairMesh, stepMeshes, stepSizeProblem, stepTessellatedChars, type CadOperationProgress, type MeshRepairSteps } from '@barocss/cad';

/** The STEP reply over the wire: the file, or the refusal's words (R7.3c: exportStudioStep throws; the wire keeps `{ error }`). */
function stepReply(doc: StudioDoc, name: string, meshes?: 'auto' | 'tessellated' | 'planar', rootScope?: StudioStepRootScope): ReturnType<typeof exportStudioStep> | { error: string } {
  try { return exportStudioStep(doc, { name, meshes, rootScope }); } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
}

export interface DrawingAutoFixOptions {
  wholeSettings: DrawingSettings;
  sheetIndex: number;
  protectedDetails: readonly string[];
  allowAutoDimension: boolean;
}

export interface DrawingAutoFixResult {
  settings: DrawingSettings;
  applied: DrawingFix[];
  left: DrawingIssue[];
}

function runDrawingAutoFix(doc: StudioDoc, options: DrawingAutoFixOptions): DrawingAutoFixResult | { error: string } {
  const { wholeSettings, sheetIndex, protectedDetails, allowAutoDimension } = options;
  const protectedLetters = new Set(protectedDetails);
  const protectedView = (view: DimView | undefined) => !!view && isDetailRef(view) && protectedLetters.has(detailLetter(view));
  const protectedDimension = (id: string) => protectedView(wholeSettings.dimensions.find(dim => dim.id === id)?.view);
  const only = (fix: DrawingFix): boolean => {
    switch (fix.kind) {
      case 'remove-detail': return !protectedLetters.has(fix.detail);
      case 'remove': return !protectedDimension(fix.dim);
      case 'remove-frame': {
        const frame = wholeSettings.frames?.find(f => f.id === fix.frame);
        return !frame || (frame.dim === undefined ? !protectedView(frame.view) : !protectedDimension(frame.dim));
      }
      case 'auto-dimension': return allowAutoDimension;
      default: return true;
    }
  };
  let cur = forSheet(wholeSettings, sheetIndex);
  const first = drawingInputs(doc, cur);
  if (typeof first === 'string') return { error: first };
  let step = fixRound(fixRoundsStart(first), first, only);
  while (step.next) {
    cur = step.next;
    const nextDoc: StudioDoc = { ...doc, drawing: mergeSheet(wholeSettings, sheetIndex, cur) };
    const nextInputs = drawingInputs(nextDoc, cur);
    if (typeof nextInputs === 'string') {
      step = fixRoundsOutcome(step.state);
      break;
    }
    step = fixRound(step.state, nextInputs, only);
  }
  return { settings: step.settings, applied: step.applied, left: step.left };
}

export type WorkerRequest =
  | { type: 'evaluate'; id: number; doc: WireDoc; revision: number; nativeSource: NativeMassSource; screwWinding?: number }
  | { type: 'part'; id: number; doc: WireDoc; revision: number; slot?: PartSlot; nativeSource: NativeMassSource; screwWinding?: number }
  /** A part's bodies' volumes, no meshes (a clash probe, PERF3 B12). */
  | { type: 'volumes'; id: number; doc: WireDoc; intersection: number }
  | { type: 'placed'; id: number; doc: WireDoc; base: WireDoc; place: { m: number[]; t: [number, number, number] }; revision: number; nativeSource: NativeMassSource }
  | { type: 'preview'; id: number; doc: WireDoc; revision: number; cutFeature?: string; flangeFeature?: string }
  | { type: 'insetRelink'; id: number; doc: WireDoc; index: number; pick: Parameters<typeof relinkAssociativeInset>[2]; revision: number }
  | { type: 'verifyStoredInsets'; id: number; doc: WireDoc }
  | { type: 'faceEndDistance'; id: number; doc: WireDoc; index: number }
  | { type: 'nativeEdgeCurve'; id: number; doc: WireDoc; key: string; picked: Parameters<typeof readNativeEdgeCurve>[2] }
  | { type: 'edgeContinuity'; id: number; doc: WireDoc; key: string; input: ContinuityRequest }
  | { type: 'midpointPlane'; id: number; doc: WireDoc; key: string; faces: readonly [NativeMidpointFace, NativeMidpointFace] }
  | { type: 'projectFootprint'; id: number; doc: WireDoc; key: string }
  | { type: 'section'; id: number; doc: WireDoc; revision: number }
  /** The mould's parting loops, and its halves when asked (G6: the tooling's Booleans, off the main thread). */
  | { type: 'mould'; id: number; doc: WireDoc; revision: number; halves: boolean; mould: StudioDoc['mould'] }
  | { type: 'proposalDiff'; id: number; doc: WireDoc; proposed: WireDoc; revision: number; key: { revision: string; proposal: string }; review?: Proposal }
  | { type: 'proposalDrawingCallouts'; id: number; doc: WireDoc; proposed: WireDoc }
  | { type: 'stl'; id: number; doc: WireDoc; key: string; options?: Parameters<typeof stlFor>[2] }
  | { type: 'step'; id: number; doc: WireDoc; metadata: StepMetadata; name: string; meshes?: 'auto' | 'tessellated' | 'planar'; rootScope?: StudioStepRootScope }
  | { type: 'editableStepCopy'; id: number; doc: WireDoc }
  /** A STEP file's meshes when it holds nothing else (R3.5), for the repair gate. */
  | { type: 'stepMeshes'; id: number; step: string }
  /** A STEP assembly file decoded into a multi-level StudioDoc with shared definitions and placements (#805). */
  | { type: 'stepAssembly'; id: number; step: string; name: string; reportPresentationLosses?: true }
  | { type: 'drawing'; id: number; doc: WireDoc; options?: { tangentEdges?: boolean; sections?: DrawingSection[]; orientation?: 'x+' | 'y+' | 'x-'; made?: boolean; body?: DrawingBodySelector } }
  /** Drawing multi-round auto-fix (64-try placement loop), off the main thread (#915). */
  | { type: 'drawingAutoFix'; id: number; doc: WireDoc; options: DrawingAutoFixOptions }
  /** Robot continuous collision sweep (`sweepLinks` + `sweepTimed`), off the main thread (#915). */
  | { type: 'robotSweep'; id: number; input: RobotSweepInput }
  /** Robot workspace voxel map (`sweepLinks` + `workspaceMap`), off the main thread (#915). */
  | { type: 'robotWorkspace'; id: number; input: RobotWorkspaceInput }
  /** A mesh checked and repaired (M3, D47), off the main thread; a repair posts its stages as it goes. */
  | { type: 'diagnose'; id: number; positions: ArrayLike<number>; indices: ArrayLike<number> }
  | { type: 'repair'; id: number; positions: ArrayLike<number>; indices: ArrayLike<number>; steps: MeshRepairSteps }
  | { type: 'cancel'; id: number };

const wire = new WireReceiver(), meshesOut = new MeshSender();
// (The kept meshes are handed out as they are; the sender copies only what the client does not hold.)
shareMeshes(true);

// O18 (P): the part's evaluation replies without its bodies' mass properties (deferMasses); then, a few bodies a tick,
// the worker works them out and posts them by mass ref, unplaced (the client places them by each body's massPlace — the
// path a placed part would take, kept ready). A newer evaluation of the part drops the part's queued ones (its own reply
// queues what it still needs), so an edit's reply never waits for an old evaluation's masses.
export type MassReply = { masses: { ref: number; fields: Pick<BodyResult, 'volume' | 'mass' | 'centroid' | 'inertia' | 'volumeBasis' | 'massMethod'>; nativeMass: NativeMassEnvelope }[] };
/** How long one tick works out masses before it yields to the next request (one body at least). */
const MASS_TICK_MS = 30;
/** How long the worker waits with no request before it starts on masses: one body's (a spring's quadrature, ~2 s) cannot be
 *  stopped once started, so an edit made right after a reply goes first. */
const MASS_IDLE_MS = 200;
let lastRequestAt = 0;
let activeRequest = false;
const partMasses: { ref: number; source: NativeMassSource }[] = [];
let massTicking = false;
function queueMasses(result: EvalResult, source: NativeMassSource): void {
  if (!result.ok) return;
  for (const b of result.bodies) if (b.massRef !== undefined && !partMasses.some(m => m.ref === b.massRef)) partMasses.push({ ref: b.massRef, source });
  if (!massTicking && partMasses.length) { massTicking = true; setTimeout(massTick, MASS_IDLE_MS); }
}
function massTick(): void {
  // (A request came in the meantime: wait until the worker has been idle for MASS_IDLE_MS.)
  const quiet = performance.now() - lastRequestAt;
  if (activeRequest || quiet < MASS_IDLE_MS) { setTimeout(massTick, activeRequest ? MASS_IDLE_MS : MASS_IDLE_MS - quiet); return; }
  massTicking = false;
  const t0 = performance.now(), out: MassReply['masses'] = [];
  while (performance.now() - t0 < MASS_TICK_MS) {
    const item = partMasses.shift(); if (!item) break;
    const { ref, source } = item, fields = massOfRef(ref);
    if (fields) out.push({ ref, fields, nativeMass: nativeMassEnvelope(source, fields, ref) });
  }
  if (out.length) (self as unknown as Worker).postMessage({ masses: out } satisfies MassReply);
  if (partMasses.length) { massTicking = true; setTimeout(massTick, 0); }
}
const setImmediateFn = (globalThis as { setImmediate?: (cb: () => void) => unknown }).setImmediate;
const yieldTick: () => Promise<void> = typeof setImmediateFn === 'function'
  ? () => new Promise(resolve => setImmediateFn(resolve))
  : typeof MessageChannel === 'function'
    ? () => new Promise(resolve => {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => {
        ch.port1.close();
        ch.port2.close();
        resolve();
      };
      ch.port2.postMessage(undefined);
    })
    : () => new Promise(resolve => setTimeout(resolve, 0));

if (typeof self !== 'undefined') {
  const COMPLETED_LIMIT = 512;
  const activeControllers = new Map<number, AbortController>();
  const cancelledIds = new Set<number>();
  const completedIds = new Set<number>();
  const markCompleted = (id: number) => {
    completedIds.add(id);
    if (completedIds.size > COMPLETED_LIMIT) completedIds.delete(completedIds.values().next().value!);
  };
  const startOp = (id: number, post: (data: unknown, transfer?: Transferable[]) => void): AbortController | null => {
    if (cancelledIds.delete(id)) {
      markCompleted(id);
      post({ id, cancelled: true, error: 'Operation cancelled' });
      return null;
    }
    const controller = new AbortController();
    activeControllers.set(id, controller);
    return controller;
  };
  const endOp = (id: number, controller: AbortController) => {
    if (activeControllers.get(id) === controller) activeControllers.delete(id);
    cancelledIds.delete(id);
    markCompleted(id);
  };
  const requestQueue: Exclude<WorkerRequest, { type: 'cancel' }>[] = [];
  let draining = false;

  const handleRequest = async (eventData: Exclude<WorkerRequest, { type: 'cancel' }>) => {
    const post = (data: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(data, transfer);
    const emitProgress = (id: number) => (progress: CadOperationProgress) => post({ id, progress });
    try {
      if (eventData.type === 'diagnose') {
        const { id, positions, indices } = eventData;
        try { post({ id, diagnosis: diagnoseMesh(positions, indices) }); } catch (e) { post({ id, error: e instanceof Error ? e.message : String(e) }); }
        return;
      }
      if (eventData.type === 'robotSweep') {
        const { id, input } = eventData;
        try { post({ id, sweep: runRobotSweep(input) }); } catch (e) { post({ id, error: e instanceof Error ? e.message : String(e) }); }
        return;
      }
      if (eventData.type === 'robotWorkspace') {
        const { id, input } = eventData;
        try { post({ id, workspace: runRobotWorkspace(input) }); } catch (e) { post({ id, error: e instanceof Error ? e.message : String(e) }); }
        return;
      }
      if (eventData.type === 'stepMeshes') {
        const { id, step } = eventData;
        const controller = startOp(id, post);
        if (!controller) return;
        // Too large: refused unread (D49); no tessellated record: not a mesh file, and not parsed twice.
        const tooLarge = stepSizeProblem(step);
        if (tooLarge) { endOp(id, controller); post({ id, error: tooLarge }); return; }
        if (!stepTessellatedChars(step)) { endOp(id, controller); post({ id, meshes: null }); return; }
        try {
          const m = stepMeshes(step, { signal: controller.signal, onProgress: emitProgress(id) });
          if (controller.signal.aborted) throw new CadOperationAbortError();
          post({ id, meshes: m }, m ? m.flatMap(x => [x.positions.buffer, x.indices.buffer]) : []);
        } catch (e) {
          if (isAbortError(e)) post({ id, cancelled: true, error: e instanceof Error ? e.message : 'Operation cancelled' });
          else post({ id, error: e instanceof Error ? e.message : String(e) });
        } finally { endOp(id, controller); }
        return;
      }
      if (eventData.type === 'stepAssembly') {
        const { id, step, name } = eventData;
        const controller = startOp(id, post);
        if (!controller) return;
        const tooLarge = stepSizeProblem(step);
        if (tooLarge) { endOp(id, controller); post({ id, error: tooLarge }); return; }
        try {
          const assembly = await importStudioStepAssemblyAsync(step, name, { signal: controller.signal, onProgress: emitProgress(id) }, yieldTick);
          if (controller.signal.aborted) throw new CadOperationAbortError();
          const presentationLosses = eventData.reportPresentationLosses ? inspectStepPresentationLosses(step) : undefined;
          post({ id, assembly, ...(presentationLosses ? { presentationLosses } : {}) });
        } catch (e) {
          if (isAbortError(e)) post({ id, cancelled: true, error: e instanceof Error ? e.message : 'Operation cancelled' });
          else post({ id, error: e instanceof Error ? e.message : String(e) });
        } finally { endOp(id, controller); }
        return;
      }
      if (eventData.type === 'repair') {
        const { id, positions, indices, steps } = eventData;
        const controller = startOp(id, post);
        if (!controller) return;
        try {
          const r = repairMesh(positions, indices, steps, stage => {
            if (controller.signal.aborted) throw new CadOperationAbortError();
            post({ id, progress: stage });
          });
          if (controller.signal.aborted) throw new CadOperationAbortError();
          post({ id, repair: r }, [r.positions.buffer, r.indices.buffer, r.fill.buffer]);
        } catch (e) {
          if (isAbortError(e)) post({ id, cancelled: true, error: e instanceof Error ? e.message : 'Operation cancelled' });
          else post({ id, error: e instanceof Error ? e.message : String(e) });
        } finally { endOp(id, controller); }
        return;
      }
      // (The documents unpacked in the order the client packed them: the request's, then a placed part's base.)
      const doc = wire.unpack(eventData.doc), base = eventData.type === 'placed' ? wire.unpack(eventData.base) : null;
      const proposed = 'proposed' in eventData ? wire.unpack(eventData.proposed) : null;
      const request = { ...eventData, doc };
      if (request.type === 'drawingAutoFix') {
        try {
          const autoFix = runDrawingAutoFix(doc, request.options);
          if ('error' in autoFix) post({ id: request.id, error: autoFix.error });
          else post({ id: request.id, autoFix });
        } catch (error) {
          post({ id: request.id, error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      if (request.type === 'insetRelink') {
        try {
          const candidate = relinkAssociativeInset(doc, request.index, request.pick);
          const evaluated = evaluatePart(candidate.doc, request.revision, 8, 'check');
          if (!evaluated.ok) { post({ id: request.id, error: evaluated.error.detail || evaluated.error.hint || evaluated.error.title }); return; }
          const volume = evaluated.bodies.find(body => body.key === candidate.outputKey)?.volume;
          const association = candidate.resolved.association;
          if (!association || typeof volume !== 'number' || !Number.isFinite(volume) || volume <= 0) {
            throw new Error('The replacement extrusion did not produce a solid.');
          }
          const plane = planeOf(candidate.resolved);
          const rings = profileRings(candidate.resolved, candidate.doc.parameters).map(ring => ring.map(point => toLocal(plane, point)));
          post({ id: request.id, preview: { association, plane, rings, volume } });
        } catch (error) {
          post({ id: request.id, error: error instanceof Error ? error.message : String(error),
            ...(isRefusal(error, 'BAD_REFERENCE') && error.details?.field === 'insetMM' ? { field: 'insetMM' } : {}) });
        }
        return;
      }
      if (request.type === 'verifyStoredInsets') {
        try {
          if (doc.nodes.some(node => node.kind === 'rounded-rectangle-inset')) {
            validateRoundedInsetDocument(doc, true);
            if (!doc.nodes[2]?.suppressed) {
              const insetDoc = doc.nodes.length === 3 ? doc : prefixDoc(doc, 3);
              const { outputs } = partSnapshot(insetDoc);
              const [output] = outputs;
              if (outputs.length !== 1 || output.feature !== insetDoc.nodes[2].id || !Object.hasOwn(insetDoc.outputs, bodyKeyOf(output.id, insetDoc.nodes))
                || output.brep.bodies.length !== 1 || output.brep.bodies[0].kind !== 'solid' || output.brep.shells.length !== 1 || !output.brep.shells[0].closed
                || !checkOutput(output).valid) {
                throw new Error('Rounded rectangle inset: the extrusion must produce one valid closed solid.');
              }
              const { volume } = massPropertiesOf(output);
              if (!Number.isFinite(volume) || volume <= 0) {
                throw new Error('Rounded rectangle inset: the extrusion must have positive volume.');
              }
            }
          }
          for (const [index, node] of doc.nodes.entries()) {
            if (node.kind === 'sketch' && node.profile !== 'band' && node.association !== undefined) resolveAssociativeSketch(doc, index);
          }
          post({ id: request.id, ok: true });
        } catch (error) {
          post({ id: request.id, error: error instanceof Error ? error.message : String(error),
            ...(isRefusal(error, 'BAD_REFERENCE') && error.details?.roundedInsetOpeningClosed === true ? { roundedInsetOpeningClosed: true } : {}) });
        }
        return;
      }
      if (request.type === 'faceEndDistance') {
        try { post({ id: request.id, distance: currentFaceEndDistance(doc, request.index) }); }
        catch (error) { post({ id: request.id, error: error instanceof Error ? error.message : String(error) }); }
        return;
      }
      if (request.type === 'nativeEdgeCurve') {
        try { post({ id: request.id, ...readNativeEdgeCurve(doc, request.key, request.picked) }); }
        catch (error) { post({ id: request.id, error: error instanceof Error ? error.message : String(error) }); }
        return;
      }
      if (request.type === 'edgeContinuity') {
        try { post({ id: request.id, ...readEdgeContinuity(doc, request.key, request.input) }); }
        catch (error) { post({ id: request.id, error: error instanceof Error ? error.message : String(error) }); }
        return;
      }
      if (request.type === 'midpointPlane') {
        try { post({ id: request.id, plane: nativeMidpointPlane(doc, request.key, request.faces) }); }
        catch (error) { post({ id: request.id, error: error instanceof Error ? error.message.replace(/^\[[A-Z_]+\] /, '') : String(error) }); }
        return;
      }
      if (request.type === 'projectFootprint') {
        try { post({ id: request.id, sketch: projectMaterialFootprint(doc, request.key) }); }
        catch (error) { post({ id: request.id, error: error instanceof Error ? error.message : String(error) }); }
        return;
      }
      if (request.type === 'evaluate' || request.type === 'part' || request.type === 'placed' || request.type === 'preview' || request.type === 'section') {
        const deferred = request.type === 'evaluate';
        const controller = startOp(request.id, post);
        if (!controller) return;
        if (request.type === 'evaluate') partMasses.length = 0;
        const evalOpts = { signal: controller.signal, onProgress: emitProgress(request.id) };
        deferMasses(deferred);
        let result: EvalResult;
        try {
          if (request.type === 'placed') result = evaluatePlaced(request.doc, base!, request.place, request.revision);
          else if (request.type === 'part') result = await evaluatePartAsync(request.doc, request.revision, 8, request.slot, request.screwWinding, evalOpts, yieldTick);
          else if (request.type === 'preview' || request.type === 'section') {
            result = await evaluatePreviewAsync(request.doc, request.revision, 8, request.type, request.type === 'preview' ? request.cutFeature : undefined, request.type === 'preview' ? request.flangeFeature : undefined, evalOpts, yieldTick);
          } else result = await evaluateDocAsync(request.doc, request.revision, 8, true, request.screwWinding, { ...evalOpts, smoothDisplay: true }, yieldTick);
          if (controller.signal.aborted) throw new CadOperationAbortError();
        } catch (e) {
          if (isAbortError(e)) {
            post({ id: request.id, cancelled: true, error: e instanceof Error ? e.message : 'Operation cancelled' });
            return;
          }
          throw e;
        } finally {
          deferMasses(false);
          endOp(request.id, controller);
        }
        const out = meshesOut.pack(replySlot(request), result);
        const nativeMass = 'nativeSource' in request && result.ok ? result.bodies.map(b => nativeMassEnvelope(request.nativeSource, b)) : [];
        (self as unknown as Worker).postMessage({ id: request.id, result: out.result, nativeMass }, out.transfer);
        if (deferred && 'nativeSource' in request) queueMasses(result, request.nativeSource);
      } else if (request.type === 'mould') {
        const part = evaluateDoc(request.doc, request.revision);
        let view: ReturnType<typeof mouldView> = null, why: string | null = null;
        try { view = part.ok ? mouldView({ ...request.doc, mould: request.mould }, part.bodies, request.halves) : null; } catch (e) { why = e instanceof Error ? e.message : String(e); }
        const halves = view?.halves, out = meshesOut.pack('mould', { ok: true, revision: request.revision, wallTime: 0, bodies: halves ? [...halves.plus, ...halves.minus] : [] });
        (self as unknown as Worker).postMessage({ id: request.id, result: out.result, mould: view && { pull: view.pull, loops: view.loops, why: view.why, plus: halves?.plus.length ?? 0, halves: !!halves }, why: why ?? (part.ok ? null : 'the part does not evaluate') }, out.transfer);
      } else if (request.type === 'proposalDiff') {
        const a = evaluatePart(request.doc, request.revision, 8, 'read'), b = evaluatePart(proposed!, request.revision, 8, 'agent');
        if (!a.ok || !b.ok) { (self as unknown as Worker).postMessage({ id: request.id, diff: null, why: 'a side does not build' }); return; }
        let d: ReturnType<typeof proposalDiffFor> | null = null, why: string | null = null;
        let stockRemovedMM3: number | undefined;
        try {
          d = proposalDiffFor(request.key, { doc, bodies: a.bodies }, { doc: proposed!, bodies: b.bodies });
          if (request.review && !proposalIsStale(request.review, requirementEvidenceRevision(doc))) {
            const access = racetrackAccessProposal(doc, request.review);
            if (access) stockRemovedMM3 = reviewedRacetrackAccessEvidence(doc, proposed!, access)?.racetrackAccess.volume.removed;
          }
        } catch (e) { why = e instanceof Error ? e.message : String(e); }
        const sides = d ? [d.added, d.removed] : [], bodies = sides.flatMap((m, i) => m ? [{ ...a.bodies[0], key: i ? 'removed' : 'added', mesh: m.mesh }] : []);
        const out = meshesOut.pack('proposalDiff', { ok: true, revision: request.revision, wallTime: 0, bodies });
        (self as unknown as Worker).postMessage({ id: request.id, result: out.result, diff: d && {
          added: d.added?.volume ?? null, removed: d.removed?.volume ?? null, changedFaces: d.changedFaces, method: d.method, why: d.why ?? null,
          ...(stockRemovedMM3 === undefined ? {} : { stockRemovedMM3 }),
        }, why }, out.transfer);
      } else if (request.type === 'proposalDrawingCallouts') {
        try { post({ id: request.id, callouts: proposalDrawingCallouts(doc, proposed!) }); }
        catch (e) { post({ id: request.id, callouts: { error: e instanceof Error ? e.message : String(e) } }); }
      } else if (request.type === 'volumes') {
        (self as unknown as Worker).postMessage({ id: request.id, volumes: evaluateVolumes(request.doc, 'probe', request.intersection) });
      } else if (request.type === 'drawing') {
        const made = !!request.options?.made, body = request.options?.body;
        const r = body && request.options?.sections?.length ? { error: 'Selected-body drawings do not support sections.' } : brepsFor(request.doc, { made, ...(body ? { body } : {}) });
        const drawing = 'error' in r ? { ok: false as const, error: r.error } : projectViews(r.breps, r.prefixes, request.options);
        if (drawing.ok && request.options?.sections?.length) drawing.sections = sectionsCut(request.doc, request.options.sections, request.options.orientation, made);
        (self as unknown as Worker).postMessage({ id: request.id, drawing });
      } else if (request.type === 'step') {
        const controller = startOp(request.id, post);
        if (!controller) return;
        try {
          const step = stepReply(receiveStepMetadata(request.doc, request.metadata), request.name, request.meshes, request.rootScope);
          if (!('error' in step) && request.metadata.hasDirectGeometry && !step.omitted?.includes(stepDirectGeometryLoss))
            step.omitted = [...(step.omitted ?? []), stepDirectGeometryLoss];
          (self as unknown as Worker).postMessage({ id: request.id, step });
        } finally {
          endOp(request.id, controller);
        }
      } else if (request.type === 'editableStepCopy') {
        post({ id: request.id, copy: editableStepCopy(request.doc, true) });
      } else {
        try {
          const bytes = stlFor(request.doc, request.key, request.options);
          (self as unknown as Worker).postMessage({ id: request.id, bytes }, bytes ? [bytes.buffer] : []);
        } catch (e) {
          (self as unknown as Worker).postMessage({ id: request.id, bytes: null, error: e instanceof Error ? e.message : String(e) });
        }
      }
    } finally {
      markCompleted(eventData.id);
    }
  };

  const drainQueue = async () => {
    draining = true;
    try {
      while (requestQueue.length > 0) {
        const next = requestQueue.shift()!;
        activeRequest = true;
        lastRequestAt = performance.now();
        try {
          await handleRequest(next);
        } catch (error) {
          setTimeout(() => { throw error; }, 0);
        } finally {
          activeRequest = false;
          lastRequestAt = performance.now();
        }
      }
    } finally {
      draining = false;
    }
  };

  self.onmessage = (event: MessageEvent<WorkerRequest>) => {
    if (event.data.type === 'cancel') {
      const id = event.data.id;
      const controller = activeControllers.get(id);
      if (controller) {
        controller.abort();
      } else if (!completedIds.has(id)) {
        cancelledIds.add(id);
        if (cancelledIds.size > COMPLETED_LIMIT) cancelledIds.delete(cancelledIds.values().next().value!);
      }
      return;
    }
    lastRequestAt = performance.now();
    requestQueue.push(event.data);
    if (!draining) void drainQueue();
  };
}
/** Which reply slot a request's meshes are kept in (the client names the same: EngineClient.slotOf). */
function replySlot(r: { type: string; slot?: string }): string { return r.type === 'part' ? `part:${r.slot ?? 'part'}` : r.type; }
