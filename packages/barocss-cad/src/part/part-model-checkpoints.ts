import { BrepError, isFacetFace, type Brep } from '../brep/brep-core.js';
import { isPrismaticSolidError } from '../features/prismatic-solid.js';
import { unitNamedField } from '../document/unit-named.js';
import { isCurvedArrangementError } from '../brep/curved-arrangement.js';
import { booleanAnalyticBatch } from '../brep/analytic-boolean.js';
import { isMeshBrepError } from '../mesh/mesh-brep.js';
import { curveDomain, evaluateCurve, validateCurve } from '../core/math.js';
import { evaluatePlaneAlongPath, PlaneAlongPathError } from '../nurbs/curves/plane-along-path.js';
import { fitCurvesToMeshSection, type MeshSectionPlaneInput } from '../mesh/mesh-section-fit.js';
import type { MeshToCadInput } from '../mesh/mesh-to-cad.js';
import { ConstructionPlaneError, evaluateMidplane, evaluateOffsetPlane, evaluatePlaneAtAngle, evaluateTangentPlane, evaluateThreePointPlane, extractAxisLineFromEdge, extractCurvedSurfaceCarrier, extractPlanarSupport, resolveBrepEdgeByName, resolveBrepVertexById, type AxisLine, type PlanarSupport } from '../features/construction-planes.js';
import { isThinExtrudeError, type ThinChainSegmentInput } from '../features/thin-extrude.js';
import { isSolidMassError } from '../brep/solid-mass.js';
import { isExtrudedProfileError, type ProfileSegmentInput } from '../features/extruded-profile-solid.js';
import type { Curve, Point } from '../types.js';
import { add } from '../core/vec3.js';
import { getFrameEndpointBeadHooks } from './part-registry.js';
import { expectOf } from './part-expect.js';
import { kernelDiagnosticOf, type KernelDiagnostic } from '../core/barocss-error.js';
import { isAbortError, reportStageProgress, throwIfCancelled } from '../core/cancel.js';
import type { ActiveSolidCandidate } from '../features/termination-helpers.js';
import { boundaryBindingRefusal } from './part-boundary-refusal-internal.js';
import { CadPartError, CadPartLimits, isRecord, isMeshArray, meshArrayOk, resolvedDefinition, resolvedDefinitionTracked, empty, profiling, setProfiling, brepOf, facetTriangles, unionAll } from './part-runtime.js';
import type { CadPartDim, CadPartAxis, CadPartPoint2, CadPartPoint3, CadPartLoopSegment, CadPartSketchPlane, CadPartFeature, CadPartDocument, CadPartErrorCode, CadPartSnapshot, Part, PatternStep, Result, Frame, CadPartEvaluationOptions, CadPartFeatureProfile } from './part-types.js';
import { propagateCosmeticThreads, attachPartLineageSpec, expectedThen, ID, type Cache, featureStageLabel, type ActiveBooleanBatchChain, hasSpecialPartMetadata, planBooleanBatchChains, makeDimResolvers, snapshotState, deepFreeze, type Tools, frameOf, ADMITTED_PATTERN_TARGET_KINDS } from './part-model-geometry-utils.js';
import { collectSnapshotOutputs, equationCurveOuter, sketchOuter, sideTagsOf } from './part-model-threads-holes.js';
import { operation } from './part-model-boolean-batch.js';
export function admit(input: unknown): CadPartDocument {
  const fail = (detail: string, feature: string | null = null): never => { throw new CadPartError('FORMAT', feature, detail); };
  if (!isRecord(input) || input.format !== 'barocss-cad-part' || input.version !== 1 || input.units !== 'mm') fail('a barocss-cad-part version 1 document in mm is required');
  const doc = input as unknown as CadPartDocument;
  if (!isRecord(doc.parameters) || Object.keys(doc.parameters).length > CadPartLimits.parameters) fail('parameters must be an object of at most 256 entries');
  for (const [k, v] of Object.entries(doc.parameters)) if (!ID.test(k) || typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > CadPartLimits.length) fail(`parameter ${k} must be a finite number within ±10000`);
  if (!Array.isArray(doc.features) || doc.features.length > CadPartLimits.features) fail(`features must be an array of at most ${CadPartLimits.features} features`);
  const seen = new Set<string>();
  for (const f of doc.features) {
    if (!isRecord(f) || typeof f.id !== 'string' || !ID.test(f.id)) fail('every feature needs an id (a letter, then letters, digits, _ or -)');
    if (seen.has(f.id)) fail('duplicate feature id', f.id);
    seen.add(f.id);
    const named = admittedFrozen.has(f) ? null : unitNamedField(f);
    if (named) fail(`${named.path} is not a field: a length, angle or force carries no unit in its name (R7.7b, D281) — it is ${named.field}`, f.id);
  }
  return copyDocument(doc) as CadPartDocument;
}
/** A deep copy of the document's JSON values; a mesh's typed arrays shared as they are (they are never changed). */
function copyDocument(v: unknown): unknown {
  if (isMeshArray(v) || (v !== null && typeof v === 'object' && admittedFrozen.has(v))) return v;
  if (Array.isArray(v)) return v.map(copyDocument);
  if (v && typeof v === 'object') { const out: Record<string, unknown> = {}; for (const [k, x] of Object.entries(v)) if (x !== undefined) out[k] = copyDocument(x); return out; }
  if (typeof v === 'number' && !Number.isFinite(v)) return null;
  return v;
}

export function* evaluateWithSteps(input: CadPartDocument, previous: Cache | undefined, options: CadPartEvaluationOptions): Generator<void, CadPartSnapshot, void> {
  const doc = admit(input), cache: Cache = new Map(), results = new Map<string, Result>(), pendingMemos: PendingFeatureMemo[] = [];
  const featureRecords = new Map<string, { readonly memoKey: string; readonly inputDeps: readonly string[]; readonly result: Result }>();
  let currentMemoKey: string | null = null;
  let currentInputDeps: readonly string[] = [];
  const lookup = (key: string, deps: readonly Result[]) => previous?.get(key)?.find(e => e.deps.length === deps.length && e.deps.every((d, i) => d === deps[i]))?.result;
  const remember = (key: string, deps: readonly Result[], result: Result) => {
    currentMemoKey = key;
    const list = cache.get(key); if (list) list.push({ deps, result }); else cache.set(key, [{ deps, result }]);
  };
  const featureKinds = new Map<string, CadPartFeature['kind']>(doc.features.map(feature => [feature.id, feature.kind]));
  const featureKind: Tools['featureKind'] = id => featureKinds.get(id);
  const consumed = new Map<string, Set<number> | 'all'>(), features: { id: string; kind: CadPartFeature['kind']; dependencies: string[] }[] = [];
  const evaluated: string[] = [], reusedIds: string[] = [], profile: Record<string, CadPartFeatureProfile> | null = options.profile === true ? {} : null;
  const plannedBatchChains = !previous && !profile ? planBooleanBatchChains(doc.features) : null;
  const activeBatchChains = plannedBatchChains ? new Map<string, ActiveBooleanBatchChain>() : null;
  // One frame plan per evaluation. A participant cannot escape a peer's refusal through the result cache.
  const beadPlans = new Map<string, Map<string, Result | CadPartError>>();
  const endpointBead: Tools['endpointBead'] = (f, byMember, frame) => {
    const hooks = getFrameEndpointBeadHooks();
    if (!hooks) {
      throw new CadPartError('CAPABILITY', f.id, 'frame weld-bead evaluation requires @barocss/cad-frames (call registerCadFramesOperations())');
    }
    let plan = beadPlans.get(frame);
    if (!plan) { plan = hooks.planEndpointBeads(doc.features, byMember, frame, doc.parameters); beadPlans.set(frame, plan); }
    const entry = plan.get(f.id)!;
    if (entry instanceof CadPartError) throw entry;
    return entry;
  };
  const totalFeatures = Math.max(1, doc.features.length);
  for (let featureIndex = 0; featureIndex < doc.features.length; featureIndex++) {
    const feature = doc.features[featureIndex];
    throwIfCancelled(options.signal);
    reportStageProgress(featureStageLabel(feature.kind), featureIndex, totalFeatures, feature.id, feature.id);
    yield;
    throwIfCancelled(options.signal);
    const at = feature.id, deps: string[] = [];
    currentMemoKey = null;
    currentInputDeps = deps;
    let started = 0;
    if (profile) { setProfiling({ booleans: 0, planarBooleans: 0, tessellations: 0, sweeps: 0, shells: 0, finishes: 0 }); started = performance.now(); }
    const fail = (code: CadPartErrorCode, detail: string, diagnostic?: KernelDiagnostic): never => { throw new CadPartError(code, at, detail, undefined, diagnostic); };
    const { dim, xy, xyz } = makeDimResolvers(doc.parameters, fail);
    const integer = (v: unknown, what: string, lo: number, hi: number): number => { if (!Number.isInteger(v) || (v as number) < lo || (v as number) > hi) fail('INPUT', `${what} must be an integer from ${lo} to ${hi}`); return v as number; };
    const axisOf = (v: unknown): CadPartAxis => { if (v !== 'x' && v !== 'y' && v !== 'z') fail('INPUT', 'axis must be x, y or z'); return v as CadPartAxis; };
    const ref: Tools['ref'] = (r, what) => {
      if (typeof r !== 'string') fail('REFERENCE', `${what} must name an earlier feature`);
      const [id, k, extra] = (r as string).split('/');
      const result = results.get(id); if (!result || extra !== undefined) fail('REFERENCE', `${what}: no earlier feature ${r}`);
      deps.push(id);
      let part = k === undefined ? null : Number(k);
      const author = doc.features.find(f => f.id === id);
      if (part !== null && author?.kind === 'frame' && author.bends !== undefined && result!.kind === 'solid') part = result!.parts.findIndex(p => p.member?.frame?.member === part);

      if (part !== null && !(Number.isInteger(part) && part >= 0 && ((result!.kind === 'solid' && part < result!.parts.length) || (result!.kind === 'curve' && part < result!.curves.length)))) fail('REFERENCE', `${what}: ${r} is not a part`);
      return { id, part, result: result!, author };
    };
    const solids = (r: unknown, what: string, allowEmpty = false): Part[] => {
      const { id, part, result } = ref(r, what);
      if (result.kind !== 'solid') fail('REFERENCE', `${what}: ${id} is a ${result.kind}, not a solid`);
      const parts = (result as Extract<Result, { kind: 'solid' }>).parts, picked = part === null ? parts : [parts[part]];
      if (!allowEmpty && picked.every(p => empty(p.solid))) fail('SELECTION', `${what}: ${r} is empty`);
      const used = consumed.get(id); if (part === null) consumed.set(id, 'all'); else if (used !== 'all') consumed.set(id, (used ?? new Set()).add(part));
      return picked.filter(p => !empty(p.solid));
    };
    const activeSolids: Tools['activeSolids'] = () => {
      const active: ActiveSolidCandidate[] = [];
      for (let i = 0; i < featureIndex; i++) {
        const fid = doc.features[i].id;
        const r = results.get(fid);
        if (!r || r.kind !== 'solid') continue;
        const used = consumed.get(fid);
        if (used === 'all') continue;
        let pushedAny = false;
        r.parts.forEach((part, k) => {
          if (used?.has(k) || empty(part.solid)) return;
          active.push({ id: fid, partIndex: k, part });
          pushedAny = true;
        });
        if (pushedAny) deps.push(fid);
      }
      return active;
    };
    const consumePart: Tools['consumePart'] = (id, partIndex) => {
      const r = results.get(id);
      if (!r || r.kind !== 'solid') return;
      const used = consumed.get(id);
      if (used === 'all') return;
      const next = used ?? new Set<number>();
      next.add(partIndex);
      if (next.size >= r.parts.length) consumed.set(id, 'all');
      else consumed.set(id, next);
    };
    const cutSource: Tools['cutSource'] = (r, source, pattern = 'rectangular') => {
      const selected = ref(r, 'target'), author = doc.features.find(f => f.id === selected.id);
      if (source !== undefined && (pattern === 'linear' || pattern === 'rectangular' || pattern === 'circular')) {
        const label = `${pattern} feature pattern source`;
        const previous = ref(source, label), prototype = previous.author;
        const isEarlierGeneralSource = !!(
          prototype
          && (prototype.kind !== 'difference' || pattern === 'circular')
          && ADMITTED_PATTERN_TARGET_KINDS.has(prototype.kind)
        );
        if (
          author
          && isEarlierGeneralSource
          && selected.part === null
          && previous.part === null
          && source === previous.id
          && (selected.id !== previous.id || pattern === 'circular' || prototype.kind !== 'difference')
          && !('suppressed' in author && author.suppressed)
          && !('suppressed' in prototype && prototype.suppressed)
        ) {
          const used = consumed.get(selected.id);
          if (used === 'all' || used?.has(0)) return fail('REFERENCE', 'feature pattern target must still be active');
          if (selected.result.kind !== 'solid' || selected.result.parts.length !== 1 || empty(selected.result.parts[0].solid)) {
            return fail('REFERENCE', 'feature pattern target must be one nonempty solid');
          }
          const selectedBrep = brepOf({ solid: selected.result.parts[0].solid }, selected.id);
          if (selectedBrep.bodies.length !== 1 || selectedBrep.bodies[0].kind !== 'solid') {
            return fail('REFERENCE', 'feature pattern target must be one nonempty solid');
          }
          const PLACING_KINDS = new Set(['translate', 'rotate', 'scale', 'mirror', 'linear-pattern', 'circular-pattern', 'curve-body-pattern']);
          const visited = new Set<string>();
          const walkToSource = (curId: string): boolean => {
            if (curId === previous.id) return true;
            if (visited.has(curId)) return false;
            visited.add(curId);
            const curFeat = doc.features.find(feat => feat.id === curId) as (CadPartFeature & Record<string, unknown>) | undefined;
            if (!curFeat || ('suppressed' in curFeat && curFeat.suppressed) || PLACING_KINDS.has(curFeat.kind)) return false;
            const parentRef = typeof curFeat.target === 'string' ? curFeat.target : typeof curFeat.parent === 'string' ? curFeat.parent : undefined;
            if (!parentRef) return false;
            const resolvedParent = ref(parentRef, `${label} ancestor`);
            if (resolvedParent.part !== null) return false;
            return walkToSource(resolvedParent.id);
          };
          if (walkToSource(selected.id)) {
            if (prototype.kind === 'union' || prototype.kind === 'difference') {
              const base = solids(prototype.target, `${prototype.kind} target`, true), tool = solids(prototype.tool, `${prototype.kind} tool`, true);
              if (base.length !== 1) return fail('REFERENCE', `feature pattern ${prototype.kind} must have one base solid`);
              const op: PatternStep['op'] = prototype.kind === 'union' ? 'union' : 'difference';
              return {
                seed: solids(r, 'target')[0],
                resolveSteps: (id: string) => tool.length ? [{ op, solid: unionAll(tool.map(p => p.solid), id) }] : [],
              };
            }
            if (previous.result.kind === 'solid' && previous.result.parts.length === 1 && previous.result.parts[0].patternSteps?.length) {
              const steps = previous.result.parts[0].patternSteps;
              return { seed: solids(r, 'target')[0], resolveSteps: () => steps };
            }
          }
        }
      }
      if (!author || !ADMITTED_PATTERN_TARGET_KINDS.has(author.kind)) return fail('REFERENCE', 'feature pattern target must be a difference, union, hole, or detail feature');
      if ('suppressed' in author && author.suppressed) {
        return fail('REFERENCE', author.kind === 'difference' ? 'feature pattern target must be an unsuppressed difference' : `feature pattern target must be an unsuppressed ${author.kind}`);
      }
      const used = consumed.get(selected.id);
      if (used === 'all' || used?.has(0)) return fail('REFERENCE', 'feature pattern target must still be active');
      if (selected.result.kind !== 'solid' || selected.result.parts.length !== 1 || empty(selected.result.parts[0].solid)) return fail('REFERENCE', 'feature pattern target must be one nonempty solid');
      // One Part may hold several B-rep bodies; count the existing representation without mutating the cached Part.
      const selectedBrep = brepOf({ solid: selected.result.parts[0].solid }, selected.id);
      if (selectedBrep.bodies.length !== 1 || selectedBrep.bodies[0].kind !== 'solid') return fail('REFERENCE', 'feature pattern target must be one nonempty solid');
      if (source !== undefined) {
        const label = `${pattern} feature pattern source`;
        const previous = ref(source, label), prototype = previous.author;
        const invalidChain = () => fail('REFERENCE', pattern === 'circular'
          ? `${label} must be an unsuppressed hole, union, detail, or difference feature in the current target's history`
          : `${label} must be an earlier unsuppressed difference in the current target's direct Difference chain`);
        if (selected.part !== null || previous.part !== null || source !== previous.id || selected.id === previous.id
          || author.kind !== 'difference' || prototype?.kind !== 'difference' || ('suppressed' in prototype && prototype.suppressed)) return invalidChain();
        const original = (reference: unknown, what: string): Part => {
          const producer = ref(reference, what);
          if (producer.part !== null || producer.author?.kind !== 'extrude' || ('suppressed' in producer.author && producer.author.suppressed))
            return fail('CAPABILITY', `${label} needs original rectangular extrusions for the stock and every cutter`);
          const sketch = ref(producer.author.sketch, `${what} sketch`).author;
          if (sketch?.kind !== 'sketch' || sketch.profile !== 'rectangle' || ('suppressed' in sketch && sketch.suppressed) || sketch.holes?.length || sketch.regions?.length)
            return fail('CAPABILITY', `${label} needs original rectangular extrusions for the stock and every cutter`);
          if (producer.result.kind !== 'solid' || producer.result.parts.length !== 1 || empty(producer.result.parts[0].solid))
            return fail('REFERENCE', `${what} must be one nonempty solid`);
          return producer.result.parts[0];
        };
        const links: { result: Part; cutterRef: string }[] = [], seen = new Set<string>();
        for (let link = selected; ; ) {
          const cut = link.author;
          if (link.part !== null || seen.has(link.id) || cut?.kind !== 'difference' || ('suppressed' in cut && cut.suppressed)
            || link.result.kind !== 'solid' || link.result.parts.length !== 1 || empty(link.result.parts[0].solid)) return invalidChain();
          seen.add(link.id);
          links.push({ result: link.result.parts[0], cutterRef: cut.tool });
          if (link.id === previous.id) break;
          const parent = ref(cut.target, `${label} parent`);
          if (cut.target !== parent.id) return invalidChain();
          link = parent;
        }
        links.reverse();
        if (pattern === 'linear' || pattern === 'rectangular' || pattern === 'fill' || pattern === 'path') {
          const sourceTool = ref(prototype.tool, `${label} original cutter`);
          const sourceSketch = sourceTool.author?.kind === 'extrude' ? ref(sourceTool.author.sketch, `${label} original sketch`).author : undefined;
          if (sourceSketch?.kind === 'sketch' && sourceSketch.profile === 'circle') {
            const requirement = `${label} needs one original circular extrusion followed by original rectangular or circular extrusions on upright rectangular stock`;
            if (links.length < 2) return fail('CAPABILITY', requirement);
            const exactOriginal = (reference: unknown, profiles: readonly ('circle' | 'rectangle')[], what: string): Part => {
              const producer = ref(reference, what);
              if (reference !== producer.id || producer.part !== null || producer.author?.kind !== 'extrude' || ('suppressed' in producer.author && producer.author.suppressed)
                || (producer.author.draft !== undefined && producer.author.draft !== 0)) return fail('CAPABILITY', requirement);
              const sketch = ref(producer.author.sketch, `${what} sketch`).author;
              if (sketch?.kind !== 'sketch' || !profiles.some(profile => sketch.profile === profile) || ('suppressed' in sketch && sketch.suppressed)
                || sketch.holes?.length || sketch.regions?.length) return fail('CAPABILITY', requirement);
              if (producer.result.kind !== 'solid' || producer.result.parts.length !== 1 || empty(producer.result.parts[0].solid))
                return fail('REFERENCE', `${what} must be one nonempty solid`);
              return producer.result.parts[0];
            };
            const stock = exactOriginal(prototype.target, ['rectangle'], 'source stock');
            const first = { result: links[0].result, cutter: exactOriginal(links[0].cutterRef, ['circle'], 'source circular cutter') };
            const later = links.slice(1).map((link, i) => ({ result: link.result, cutter: exactOriginal(link.cutterRef, ['rectangle', 'circle'], `source later cutter ${i + 1}`) }));
            return { seed: solids(r, 'target')[0], resolveSteps: () => [{ op: 'difference', solid: first.cutter.solid }], priorCircular: { stock, first, later } };
          }
        }
        const stock = original(prototype.target, 'source stock');
        const stages = links.map((link, i) => ({ result: link.result, cutter: original(link.cutterRef, `source chain cutter ${i + 1}`) }));
        return { seed: solids(r, 'target')[0], resolveSteps: () => [{ op: 'difference', solid: stages[0].cutter.solid }], prior: { stock, stages } };
      }
      if (author.kind === 'difference' || author.kind === 'union') {
        // Resolve the original operands as dependencies; never replace or truncate their history.
        const base = solids(author.target, `${author.kind} target`, true), tool = solids(author.tool, `${author.kind} tool`, true);
        if (base.length !== 1) return fail('REFERENCE', `feature pattern ${author.kind} must have one base solid`);
        const op: PatternStep['op'] = author.kind === 'union' ? 'union' : 'difference';
        return {
          seed: solids(r, 'target')[0],
          resolveSteps: (id: string) => tool.length ? [{ op, solid: unionAll(tool.map(p => p.solid), id) }] : [],
        };
      }
      const seed = solids(r, 'target')[0];
      if (!seed.patternSteps) return fail('REFERENCE', `feature pattern target ${author.kind} has no patternable feature operation`);
      const steps = seed.patternSteps;
      return { seed, resolveSteps: () => steps };
    };

    let result: Result;
    const f = feature as CadPartFeature & Record<string, unknown>;
    // A feature whose resolved definition and inputs are unchanged is reused.
    try {
      if (f.kind === 'plane-along-path') {
        const rawPath = f.path;
        if (!isRecord(rawPath)) fail('INPUT', 'path must be a NURBS curve or { target, edge }');
        const hasT = f.t !== undefined;
        const hasDist = f.distance !== undefined || f.distanceMm !== undefined;
        if (f.distance !== undefined && f.distanceMm !== undefined) fail('INPUT', 'specify at most one of distance or distanceMm');
        if (hasT === hasDist) fail('INPUT', 'specify exactly one of t or distanceMm');
        const tVal = hasT ? f.t : undefined;
        if (tVal !== undefined && (typeof tVal !== 'number' || !Number.isFinite(tVal) || tVal < 0 || tVal > 1)) {
          fail('PARAMETER', 't must be a finite number in [0, 1]');
        }
        const distDim = f.distanceMm !== undefined ? f.distanceMm : f.distance;
        const distVal = distDim !== undefined ? dim(distDim as CadPartDim, 'distance', false) : undefined;
        if (distVal !== undefined && distVal < 0) fail('PARAMETER', 'distance must be non-negative');
        const fromEnd = f.fromEnd === undefined ? false : f.fromEnd;
        const flip = f.flip === undefined ? false : f.flip;
        if (typeof fromEnd !== 'boolean') fail('INPUT', 'fromEnd must be a boolean');
        if (typeof flip !== 'boolean') fail('INPUT', 'flip must be a boolean');

        let curve: Curve;
        const pathObj = rawPath as Record<string, unknown>;
        if ('target' in pathObj || 'edge' in pathObj) {
          if (typeof pathObj.target !== 'string' || typeof pathObj.edge !== 'string' || !pathObj.edge) {
            fail('INPUT', 'edge path must be { target, edge }');
          }
          const targetId = pathObj.target as string;
          const edgeName = pathObj.edge as string;
          const owner = ref(targetId, 'path target');
          if (owner.result.kind !== 'solid') fail('REFERENCE', `path target: ${owner.id} is a ${owner.result.kind}, not a solid`);
          const solidResult = owner.result as Extract<Result, { kind: 'solid' }>;
          const parts = owner.part === null ? solidResult.parts : [solidResult.parts[owner.part]];
          if (parts.length !== 1 || empty(parts[0].solid)) fail('SELECTION', `path target: ${targetId} must resolve to one nonempty solid`);
          const targetBrep = brepOf(parts[0], owner.id);
          let matches = targetBrep.edges.filter(e => e.name === edgeName || e.id === edgeName);
          if (!matches.length) matches = targetBrep.edges.filter(e => e.name !== undefined && e.name.split('#')[0] === edgeName);
          if (matches.length !== 1) fail('REFERENCE', matches.length ? `edge ${edgeName} is ambiguous on ${targetId}` : `no edge ${edgeName} on ${targetId}`);
          curve = matches[0].curve;
        } else {
          curve = {
            kind: 'curve',
            id: `${at}_path`,
            degree: pathObj.degree as number,
            knots: pathObj.knots as number[],
            controlPoints: pathObj.controlPoints as Point[],
            weights: pathObj.weights as number[],
          };
          try { validateCurve(curve); } catch (cause) { fail('INPUT', `path: ${cause instanceof Error ? cause.message : String(cause)}`); }
        }

        const key = featureMemoKey(at, f, doc, pendingMemos);
        const inputs = deps.map(d => results.get(d)!);
        const reused = lookup(key, inputs);
        if (reused) {
          result = reused;
          reusedIds.push(at);
        } else {
          let evaluatedPlane: ReturnType<typeof evaluatePlaneAlongPath>;
          try {
            evaluatedPlane = evaluatePlaneAlongPath(curve, {
              ...(tVal !== undefined ? { t: tVal } : {}),
              ...(distVal !== undefined ? { distanceMm: distVal } : {}),
              fromEnd,
              flip,
            });
          } catch (cause) {
            if (cause instanceof PlaneAlongPathError) {
              fail(cause.code === 'RANGE' ? 'PARAMETER' : cause.code === 'INPUT' ? 'INPUT' : 'GEOMETRY', cause.message.replace(/^Plane along path:\s*/, ''));
            }
            throw cause;
          }
          const plane: CadPartSketchPlane = {
            origin: evaluatedPlane.origin,
            normal: evaluatedPlane.normal,
            xAxis: evaluatedPlane.xAxis,
          };
          result = {
            kind: 'plane',
            plane,
            frame: frameOf(plane, xyz, fail),
            parameter: evaluatedPlane.parameter,
            arcLength: evaluatedPlane.arcLength,
            totalLength: evaluatedPlane.totalLength,
            ratio: evaluatedPlane.ratio,
          };
          evaluated.push(at);
        }
        remember(key, inputs, result);
      } else if (f.kind === 'fit-mesh-section') {
        const hasTarget = f.target !== undefined;
        const hasArrays = f.positions !== undefined || f.indices !== undefined;
        if (hasTarget === hasArrays) fail('INPUT', 'fit-mesh-section requires either target OR positions/indices');
        if (f.plane !== undefined && f.planeRef !== undefined) fail('INPUT', 'fit-mesh-section cannot specify both plane and planeRef');
        let sectionMesh: MeshToCadInput;
        if (hasTarget) {
          const targetRef = ref(f.target, 'target');
          if (targetRef.result.kind !== 'solid') fail('REFERENCE', `target: ${targetRef.id} is not a solid`);
          const solidResult = targetRef.result as Extract<Result, { kind: 'solid' }>;
          const picked = targetRef.part === null ? solidResult.parts : [solidResult.parts[targetRef.part]];
          if (picked.length !== 1 || empty(picked[0].solid)) fail('REFERENCE', 'fit-mesh-section expects one nonempty target part');
          const s = picked[0].solid;
          if (s.kind === 'brep' && s.brep.faces.every(isFacetFace)) {
            const tri = facetTriangles(s.brep);
            sectionMesh = { positions: tri.positions, indices: tri.indices };
          } else {
            sectionMesh = brepOf(picked[0], at);
          }
        } else {
          const P = f.positions as unknown, I = f.indices as unknown;
          if (!meshArrayOk(P, 'positions')) fail('INPUT', 'positions must be x, y, z numbers within ±10000 mm');
          const nv = (P as ArrayLike<number>).length / 3;
          if (I !== undefined && !meshArrayOk(I, 'indices', nv)) fail('INPUT', `indices must be three vertex numbers a triangle, at most ${CadPartLimits.meshTriangles} triangles`);
          sectionMesh = { positions: P as ArrayLike<number>, ...(I !== undefined ? { indices: I as ArrayLike<number> } : {}) };
        }
        let planeInput: MeshSectionPlaneInput | undefined;
        if (f.planeRef !== undefined) {
          const planeOwner = ref(f.planeRef, 'planeRef');
          if (planeOwner.part !== null || planeOwner.result.kind !== 'plane') fail('REFERENCE', `planeRef: ${String(f.planeRef)} is not a construction plane`);
          const pr = planeOwner.result as Extract<Result, { kind: 'plane' }>;
          planeInput = { origin: pr.frame.o, normal: pr.plane.normal, xAxis: pr.plane.xAxis };
        } else if (f.plane !== undefined) {
          const rp = f.plane;
          if (rp === 'xy' || rp === 'xz' || rp === 'yz') planeInput = rp;
          else if (isRecord(rp)) {
            planeInput = {
              origin: xyz(rp.origin as CadPartPoint3, 'plane origin'),
              normal: xyz(rp.normal as CadPartPoint3, 'plane normal'),
              xAxis: xyz(rp.xAxis as CadPartPoint3, 'plane xAxis'),
            };
          } else fail('INPUT', 'plane must be xy, xz, yz, or { origin, normal, xAxis }');
        }
        const offsetVal = f.offset === undefined ? 0 : dim(f.offset as CadPartDim, 'offset', false);
        try {
          const fitted = fitCurvesToMeshSection(sectionMesh, {
            ...(planeInput ? { plane: planeInput } : {}),
            offset: offsetVal,
            ...(typeof f.lineTolerance === 'number' ? { lineToleranceMM: f.lineTolerance } : {}),
            ...(typeof f.arcTolerance === 'number' ? { arcToleranceMM: f.arcTolerance } : {}),
            ...(typeof f.minCircleVertices === 'number' ? { minCircleVertices: f.minCircleVertices } : {}),
          });
          const p = fitted.plane;
          const isDefaultXY = Math.hypot(p.origin[0] as number, p.origin[1] as number, p.origin[2] as number) <= 1e-12
            && Math.abs((p.normal[2] as number) - 1) <= 1e-12 && Math.abs((p.xAxis[0] as number) - 1) <= 1e-12;
          const frame = isDefaultXY ? undefined : frameOf(p, xyz, fail);
          const circleLoop = fitted.sketch.profile === 'circle'
            ? { center: fitted.sketch.center as [number, number], radius: fitted.sketch.radius }
            : undefined;
          const res: Result = {
            kind: 'sketch',
            outer: fitted.outer,
            ...(fitted.holes.length ? { holes: fitted.holes } : {}),
            ...(frame ? { frame } : {}),
            ...(circleLoop ? { authoredCircle: circleLoop } : {}),
          };
          const inputs = deps.map(d => results.get(d)!);
          const key = `fit-mesh-section:${featureMemoKey(at, f, doc, pendingMemos)}`;
          result = lookup(key, inputs) ?? res;
          remember(key, inputs, result);
        } catch (cause) {
          if (isMeshBrepError(cause)) fail('GEOMETRY', cause.message);
          throw cause;
        }
      } else if (f.kind === 'tangent-plane' || f.kind === 'plane-at-angle' || f.kind === 'three-point-plane' || f.kind === 'midplane' || f.kind === 'offset-plane') {
        const resolveSolidBrep = (targetId: string, role: string): Brep => {
          const owner = ref(targetId, role);
          if (owner.result.kind !== 'solid') fail('REFERENCE', `${role}: ${owner.id} is a ${owner.result.kind}, not a solid`);
          const solidResult = owner.result as Extract<Result, { kind: 'solid' }>;
          const parts = owner.part === null ? solidResult.parts : [solidResult.parts[owner.part]];
          if (parts.length !== 1 || empty(parts[0].solid)) fail('SELECTION', `${role}: ${targetId} must resolve to one nonempty solid`);
          return brepOf(parts[0], owner.id);
        };
        const frameToPlanar = (fr: Frame): PlanarSupport => ({
          origin: fr.o,
          normal: [fr.m[2], fr.m[5], fr.m[8]],
          xAxis: [fr.m[0], fr.m[3], fr.m[6]],
        });
        const resolvePlanarTarget = (raw: unknown, role: string): PlanarSupport => {
          if (!isRecord(raw)) fail('INPUT', `${role} must be a planar target`);
          const obj = raw as Record<string, unknown>;
          if ('planeRef' in obj) {
            if (typeof obj.planeRef !== 'string' || !obj.planeRef) fail('INPUT', `${role}.planeRef must be a string`);
            const owner = ref(obj.planeRef, role);
            if (owner.part !== null || owner.result.kind !== 'plane') fail('REFERENCE', `${role}: ${obj.planeRef} is not a construction plane`);
            return frameToPlanar((owner.result as Extract<Result, { kind: 'plane' }>).frame);
          }
          if ('plane' in obj) {
            return frameToPlanar(frameOf(obj.plane as CadPartSketchPlane, xyz, fail));
          }
          if (typeof obj.target !== 'string' || !Array.isArray(obj.faces)) fail('INPUT', `${role} must be { target, faces }, { plane }, or { planeRef }`);
          const brep = resolveSolidBrep(obj.target as string, role);
          return extractPlanarSupport(brep, obj.faces as string[]);
        };
        const resolvePointSource = (raw: unknown, role: string): Point => {
          if (Array.isArray(raw)) return xyz(raw as [CadPartDim, CadPartDim, CadPartDim], role);
          if (!isRecord(raw)) fail('INPUT', `${role} must be [x, y, z], { target, vertex }, or { target, edge }`);
          const obj = raw as Record<string, unknown>;
          if (typeof obj.target !== 'string') fail('INPUT', `${role} must be [x, y, z], { target, vertex }, or { target, edge }`);
          const brep = resolveSolidBrep(obj.target as string, role);
          if ('vertex' in obj && obj.vertex !== undefined) {
            return resolveBrepVertexById(brep, obj.vertex as string, role).point;
          }
          if ('edge' in obj && obj.edge !== undefined) {
            const edge = resolveBrepEdgeByName(brep, obj.edge as string, role);
            const [t0, t1] = curveDomain(edge.curve);
            const end = obj.end === undefined ? 'start' : obj.end;
            if (end !== 'start' && end !== 'end' && end !== 'mid') fail('INPUT', `${role}.end must be start, end, or mid`);
            const t = end === 'start' ? t0 : end === 'end' ? t1 : 0.5 * (t0 + t1);
            return evaluateCurve(edge.curve, t);
          }
          return fail('INPUT', `${role} must specify vertex or edge`);
        };
        const resolveAxisSource = (raw: unknown, role: string): AxisLine => {
          if (raw === 'x' || raw === 'y' || raw === 'z') {
            return { origin: [0, 0, 0], direction: raw === 'x' ? [1, 0, 0] : raw === 'y' ? [0, 1, 0] : [0, 0, 1] };
          }
          if (!isRecord(raw)) fail('INPUT', `${role} must be 'x' | 'y' | 'z', { target, edge }, or { origin, direction }`);
          const obj = raw as Record<string, unknown>;
          if ('edge' in obj || 'target' in obj) {
            if (typeof obj.target !== 'string' || typeof obj.edge !== 'string') fail('INPUT', `${role} edge axis must be { target, edge }`);
            const brep = resolveSolidBrep(obj.target as string, role);
            return extractAxisLineFromEdge(resolveBrepEdgeByName(brep, obj.edge as string, role));
          }
          if ('origin' in obj && 'direction' in obj) {
            return {
              origin: xyz(obj.origin as [CadPartDim, CadPartDim, CadPartDim], `${role}.origin`),
              direction: xyz(obj.direction as [CadPartDim, CadPartDim, CadPartDim], `${role}.direction`),
            };
          }
          return fail('INPUT', `${role} must be a valid axis source`);
        };

        const flip = f.flip === undefined ? false : f.flip;
        if (typeof flip !== 'boolean') fail('INPUT', 'flip must be a boolean');

        let computePlane: () => {
          plane: CadPartSketchPlane;
          contactPoint?: Point;
          angle?: number;
          parallel?: boolean;
        };

        try {
          if (f.kind === 'tangent-plane') {
            const rawSrc = (f as { source?: unknown }).source;
            if (!isRecord(rawSrc)) fail('INPUT', 'tangent-plane source must be { target, faces }');
            const srcObj = rawSrc as Record<string, unknown>;
            if (typeof srcObj.target !== 'string' || !Array.isArray(srcObj.faces)) {
              fail('INPUT', 'tangent-plane source must be { target, faces }');
            }
            const brep = resolveSolidBrep(srcObj.target as string, 'tangent-plane source');
            const carrier = extractCurvedSurfaceCarrier(brep, srcObj.faces as string[]);
            const angle = f.angle !== undefined ? dim(f.angle as CadPartDim, 'angle', false) : undefined;
            const elevation = (f as { elevation?: CadPartDim }).elevation !== undefined
              ? dim((f as { elevation?: CadPartDim }).elevation, 'elevation', false)
              : undefined;
            const rawRefPt = (f as { referencePoint?: unknown }).referencePoint;
            const rawParallel = (f as { parallelPlane?: unknown }).parallelPlane;
            const referencePoint = rawRefPt !== undefined ? resolvePointSource(rawRefPt, 'referencePoint') : undefined;
            const parallelPlane = rawParallel !== undefined ? resolvePlanarTarget(rawParallel, 'parallelPlane') : undefined;
            computePlane = () => evaluateTangentPlane(carrier, { angle, elevation, referencePoint, parallelPlane, flip });
          } else if (f.kind === 'plane-at-angle') {
            const axis = resolveAxisSource((f as { axis?: unknown }).axis, 'plane-at-angle axis');
            const angle = dim(f.angle as CadPartDim, 'angle', false);
            const rawRef = (f as { referencePlane?: unknown }).referencePlane;
            const referencePlane = rawRef !== undefined ? resolvePlanarTarget(rawRef, 'referencePlane') : undefined;
            computePlane = () => evaluatePlaneAtAngle({ axis, angle, referencePlane, flip });
          } else if (f.kind === 'three-point-plane') {
            const rawPts = (f as { points?: unknown }).points;
            if (!Array.isArray(rawPts) || rawPts.length !== 3) fail('INPUT', 'three-point-plane points must have length 3');
            const ptArr = rawPts as unknown[];
            const points: [Point, Point, Point] = [
              resolvePointSource(ptArr[0], 'points[0]'),
              resolvePointSource(ptArr[1], 'points[1]'),
              resolvePointSource(ptArr[2], 'points[2]'),
            ];
            computePlane = () => evaluateThreePointPlane({ points, flip });
          } else if (f.kind === 'offset-plane') {
            const source = resolvePlanarTarget((f as { source?: unknown }).source, 'offset-plane source');
            const offset = dim(f.offset as CadPartDim, 'offset', false);
            computePlane = () => evaluateOffsetPlane({ source, offset, flip });
          } else {
            const a = resolvePlanarTarget((f as { a?: unknown }).a, 'midplane a');
            const b = resolvePlanarTarget((f as { b?: unknown }).b, 'midplane b');
            const alternate = (f as { alternate?: unknown }).alternate === undefined ? false : (f as { alternate?: boolean }).alternate;
            if (typeof alternate !== 'boolean') fail('INPUT', 'alternate must be a boolean');
            computePlane = () => evaluateMidplane({ a, b, alternate, flip });
          }
        } catch (cause) {
          if (cause instanceof ConstructionPlaneError) fail('GEOMETRY', cause.message);
          throw cause;
        }

        const key = featureMemoKey(at, f, doc, pendingMemos);
        const inputs = deps.map(d => results.get(d)!);
        const reused = lookup(key, inputs);
        if (reused) {
          result = reused;
          reusedIds.push(at);
        } else {
          let evaluatedPlane: ReturnType<typeof computePlane>;
          try {
            evaluatedPlane = computePlane();
          } catch (cause) {
            if (cause instanceof ConstructionPlaneError) fail('GEOMETRY', cause.message);
            throw cause;
          }
          const plane: CadPartSketchPlane = evaluatedPlane.plane;
          result = {
            kind: 'plane',
            plane,
            frame: frameOf(plane, xyz, fail),
            ...(evaluatedPlane.contactPoint !== undefined ? { contactPoint: evaluatedPlane.contactPoint } : {}),
            ...(evaluatedPlane.angle !== undefined ? { angle: evaluatedPlane.angle } : {}),
            ...(evaluatedPlane.parallel !== undefined ? { parallel: evaluatedPlane.parallel } : {}),
          };
          evaluated.push(at);
        }
        remember(key, inputs, result);
      } else if (f.kind === 'sketch') {
        const cached = f.planeRef === undefined && admittedFrozen.has(f) ? lookupSketchMemo(f, doc.parameters) : undefined;
        if (cached) { result = lookup(cached.key, []) ?? cached.sketch; remember(cached.key, [], result); } else {
          const usedParams = new Map<string, number>();
          const dimTrack: Tools['dim'] = (v, what, positive) => { const x = dim(v, what, positive); if (isRecord(v) && typeof (v as { parameter?: unknown }).parameter === 'string') usedParams.set((v as { parameter: string }).parameter, x); return x; };
          const xyTrack: Tools['xy'] = (p, what) => { if (!Array.isArray(p) || p.length !== 2) fail('INPUT', `${what} must be [x, y]`); return [dimTrack(p![0], what), dimTrack(p![1], what)]; };
          const xyzTrack: Tools['xyz'] = (p, what) => { if (!Array.isArray(p) || p.length !== 3) fail('INPUT', `${what} must be [x, y, z]`); return [dimTrack(p![0], what), dimTrack(p![1], what), dimTrack(p![2], what)]; };
          const sketch = resolveSketchResult(
            f, at, doc, dimTrack, xyTrack, xyzTrack,
            (planeRef) => {
              const planeOwner = ref(planeRef, 'planeRef');
              if (planeOwner.part !== null || planeOwner.result.kind !== 'plane') fail('REFERENCE', `planeRef: ${String(planeRef)} is not a construction plane`);
              return (planeOwner.result as Extract<Result, { kind: 'plane' }>).frame;
            },
            fail, usedParams,
          );
          const inputs = deps.map(d => results.get(d)!);
          const key = 'sketch:' + JSON.stringify(sketch); result = lookup(key, inputs) ?? sketch; remember(key, inputs, result);
          if (f.planeRef === undefined) pendingMemos.push({ kind: 'sketch', feature: f, params: [...usedParams], key, sketch: result }); }
      } else {
        const batchNode = plannedBatchChains?.get(at);
        let batchedResult: Result | undefined;
        if (batchNode && activeBatchChains) {
          const isHead = batchNode.index === 0;
          const isTail = batchNode.index === batchNode.length - 1;
          const existingChain = activeBatchChains.get(batchNode.chainId);
          if (isHead) {
            const targetRef = ref(f.target, 'target');
            const targetParts = solids(f.target, 'target', true);
            const toolParts = solids(f.tool, 'tool', true);
            if (targetParts.length === 1 && targetParts[0].solid.kind === 'brep'
              && !hasSpecialPartMetadata(targetParts[0])
              && targetRef.author?.kind !== 'sweep-curve'
              && toolParts.length <= 1
              && (!toolParts.length || !hasSpecialPartMetadata(toolParts[0]))) {
              const chain: ActiveBooleanBatchChain = {
                op: batchNode.op,
                basePart: targetParts[0],
                baseBrep: targetParts[0].solid.brep,
                toolParts: toolParts.length ? [toolParts[0]] : [],
                toolBreps: toolParts.length ? [brepOf(toolParts[0], at)] : [],
                lastStepId: at,
                aborted: false,
              };
              activeBatchChains.set(batchNode.chainId, chain);
              batchedResult = { kind: 'solid', parts: [targetParts[0]] };
              evaluated.push(at);
            }
          } else if (existingChain && !existingChain.aborted) {
            solids(f.target, 'target', true);
            const toolParts = solids(f.tool, 'tool', true);
            const toolOk = toolParts.length <= 1 && (!toolParts.length || !hasSpecialPartMetadata(toolParts[0]));
            if (toolOk) {
              if (toolParts.length === 1) {
                existingChain.toolParts.push(toolParts[0]);
                existingChain.toolBreps.push(brepOf(toolParts[0], at));
              }
              existingChain.lastStepId = at;
              if (!isTail) {
                batchedResult = { kind: 'solid', parts: [existingChain.basePart] };
                evaluated.push(at);
              } else {
                activeBatchChains.delete(batchNode.chainId);
                const finalBrep = existingChain.toolBreps.length
                  ? booleanAnalyticBatch(existingChain.baseBrep, existingChain.toolBreps, existingChain.op, { id: at })
                  : existingChain.baseBrep;
                const finalPart: Part = {
                  solid: { kind: 'brep', brep: finalBrep },
                  lineageOp: { opId: at, opKind: f.kind, inputs: [existingChain.basePart, ...existingChain.toolParts] },
                };
                batchedResult = { kind: 'solid', parts: [finalPart] };
                evaluated.push(at);
              }
            } else {
              // Flush accumulated tools cleanly onto the previous step before running this step normally.
              existingChain.aborted = true;
              activeBatchChains.delete(batchNode.chainId);
              const flushedBrep = existingChain.toolBreps.length
                ? booleanAnalyticBatch(existingChain.baseBrep, existingChain.toolBreps, existingChain.op, { id: existingChain.lastStepId })
                : existingChain.baseBrep;
              results.set(existingChain.lastStepId, {
                kind: 'solid',
                parts: [{ solid: { kind: 'brep', brep: flushedBrep } }],
              });
            }
          }
        }
        if (batchedResult !== undefined) {
          result = batchedResult;
        } else {
          const tools = { dim, xy, xyz, integer, axisOf, solids, ref, featureKind, cutSource, activeSolids, consumePart, fail, at, endpointBead }, run = operation(f, tools);
          // (O19: stored names checked against what they named before the feature builds on them, D277.)
          const shellChecksOwnReferences = f.kind === 'shell' || (f.kind === 'shell-walls' && Array.isArray(f.open));
          const expect = shellChecksOwnReferences ? null : expectOf(f, fail), compute = expect && f.kind !== 'band-surface' && f.kind !== 'blend-surface' && f.kind !== 'project-curve' && f.kind !== 'surface-patch' && f.kind !== 'ruled-surface' && f.kind !== 'offset-surface' ? expectedThen(f, tools, expect, run) : run;
          // Named results belong to their feature: equal geometry under another id has different persistent names.
          const key = featureMemoKey(at, f, doc, pendingMemos), inputs = deps.map(d => results.get(d)!);
          const reused = lookup(key, inputs);
          result = reused ?? propagateCosmeticThreads(f, deps, results, attachPartLineageSpec(f, deps, results, compute()), doc.parameters);
          (reused ? reusedIds : evaluated).push(at);
          remember(key, inputs, result);
        }
      }
    } catch (cause) {
      if (isAbortError(cause)) throw cause;
      if (cause instanceof CadPartError) throw cause;
      const binding = boundaryBindingRefusal(cause);
      if (binding) throw new CadPartError(binding.code, at, binding.message);
      // Kernel refusals keep their own reason; anything else is reported, never swallowed.
      const known = cause instanceof BrepError || isPrismaticSolidError(cause) || isCurvedArrangementError(cause) || isExtrudedProfileError(cause) || isThinExtrudeError(cause) || isSolidMassError(cause);
      throw new CadPartError('GEOMETRY', at, known ? (cause as Error).message : `unexpected kernel failure: ${cause instanceof Error ? cause.message : String(cause)}`, undefined, kernelDiagnosticOf(cause));
    }
    results.set(at, result); features.push({ id: at, kind: f.kind, dependencies: [...new Set(deps)] });
    const recKey = currentMemoKey ?? featureMemoKey(at, f, doc, pendingMemos);
    featureRecords.set(at, { memoKey: recKey, inputDeps: [...currentInputDeps], result });
    if (profile) { profile[at] = Object.freeze({ wallTime: (performance.now() - started) / 1000, calls: Object.freeze(profiling!) }); setProfiling(null); }
  }
  // Outputs: parts not consumed by a later feature, plus first-class 3D curve outputs.
  yield;
  throwIfCancelled(options.signal);
  if (doc.features.length > 0) reportStageProgress('Complete', doc.features.length, doc.features.length);
  // Cap retained consumed B-rep caches in long linear chains (#4309) so 300-step chains stay bounded in memory
  // without breaking incremental reevaluation of recent steps.
  const MAX_RETAINED_CONSUMED_BREP_FACES = 8_000;
  let retainedConsumedBrepFaces = 0;
  for (let fi = doc.features.length - 1; fi >= 0; fi--) {
    const fid = doc.features[fi].id;
    if (consumed.get(fid) !== 'all') continue;
    const res = results.get(fid);
    if (!res || res.kind !== 'solid') continue;
    let brepFaces = 0;
    for (const part of res.parts) {
      if (part.brep !== undefined) brepFaces += part.brep.faces.length;
      else if (part.solid.kind === 'brep') brepFaces += part.solid.brep.faces.length;
    }
    if (brepFaces > 0) {
      retainedConsumedBrepFaces += brepFaces;
      if (retainedConsumedBrepFaces > MAX_RETAINED_CONSUMED_BREP_FACES) {
        const rec = featureRecords.get(fid);
        if (rec) {
          cache.delete(rec.memoKey);
          featureRecords.delete(fid);
        }
        for (const part of res.parts) {
          if (part.solid.kind === 'upright' && part.brep !== undefined) part.brep = undefined;
        }
      }
    }
  }
  const { outputs, curveOutputs } = collectSnapshotOutputs(doc.features, results, consumed);
  const snapshot: CadPartSnapshot = {
    document: commitFrozenDocument(doc, pendingMemos), outputs: Object.freeze(outputs),
    ...(curveOutputs.length ? { curves: Object.freeze(curveOutputs) } : {}),
    features: deepFreeze(features), recomputation: deepFreeze({ evaluated, reused: reusedIds }),
    ...(profile ? { profile: Object.freeze(profile) } : undefined),
  };
  snapshotState.set(snapshot, { cache, featureRecords, consumed, ...(options ? { options } : {}) });
  return Object.freeze(snapshot);
}

/**
 * Hydrate a warm, frozen `CadPartSnapshot` (with populated incremental `reevaluate` cache) directly
 * from verified exact checkpoints — zero timeline re-evaluation and zero STEP re-parsing (#3869).
 * Refuses adoption cleanly (`ok: false`) if any feature, memo key, or B-Rep exactness check mismatches.
 */
export function resolveSketchResult(
  f: CadPartFeature & Record<string, unknown>,
  at: string,
  doc: ReturnType<typeof admit>,
  dimTrack: Tools['dim'],
  xyTrack: Tools['xy'],
  xyzTrack: Tools['xyz'],
  resolvePlaneFrame: (planeRef: unknown) => Frame,
  fail: (code: CadPartErrorCode, detail: string, diagnostic?: KernelDiagnostic) => never,
  usedParams = new Map<string, number>(),
): Extract<Result, { kind: 'sketch' }> {
  if (f.plane !== undefined && f.planeRef !== undefined) fail('INPUT', 'sketch cannot specify both plane and planeRef');
  let frame: Frame | undefined;
  if (f.planeRef !== undefined) {
    frame = resolvePlaneFrame(f.planeRef);
  } else if (f.plane !== undefined) {
    frame = frameOf(f.plane as CadPartSketchPlane, xyzTrack, fail);
  }
  const loops = (key: 'regions' | 'holes') => {
    const list = f[key] as unknown;
    if (list === undefined) return {};
    if (!Array.isArray(list) || list.length > CadPartLimits.edges) fail('INPUT', `${key} must list up to 64 loops`);
    return { [key]: (list as unknown[]).map((segments, i) => sketchOuter({ profile: 'loop', segments }, xyTrack, (code, detail) => fail(code, `${key}[${i}]: ${detail}`))) };
  };
  const isExplicitOpen = (f.profile === 'polygon' || f.profile === 'loop') && f.closed === false;
  if (f.profile === 'curve') {
    if (f.regions !== undefined || f.holes !== undefined) fail('INPUT', 'curve sketches cannot specify regions or holes');
    const rawCurves = f.curves as unknown;
    if (!Array.isArray(rawCurves) || !rawCurves.length || rawCurves.length > CadPartLimits.edges) fail('INPUT', 'curve sketch needs 1 to 64 NURBS curves');
    const curves = (rawCurves as Record<string, unknown>[]).map((c, idx) => {
      if (!isRecord(c) || !Array.isArray(c.knots) || !Array.isArray(c.controlPoints) || !Array.isArray(c.weights) || typeof c.degree !== 'number') {
        fail('INPUT', `curves[${idx}] must be a NURBS curve`);
      }
      const curve: Curve = {
        kind: 'curve',
        id: `${at}_c${idx}`,
        degree: c.degree as number,
        knots: [...(c.knots as number[])],
        controlPoints: (c.controlPoints as unknown[]).map(p => xyzTrack(p as [CadPartDim, CadPartDim, CadPartDim], `curves[${idx}].controlPoints`)),
        weights: [...(c.weights as number[])],
      };
      try { validateCurve(curve); } catch (cause) { fail('INPUT', `curves[${idx}]: ${cause instanceof Error ? cause.message : String(cause)}`); }
      return curve;
    });
    return {
      kind: 'sketch',
      outer: [],
      ...(f.closed === true ? {} : { open: true }),
      openCurves: curves,
      ...(frame ? { frame } : {}),
    };
  }
  if (isExplicitOpen) {
    if (f.regions !== undefined || f.holes !== undefined) fail('INPUT', 'open sketches cannot specify regions or holes');
    let openChain: ThinChainSegmentInput[];
    if (f.profile === 'polygon') {
      if (!Array.isArray(f.points) || f.points.length < 2 || f.points.length > CadPartLimits.points) fail('INPUT', 'an open polygon needs 2 to 1024 points');
      const pts = (f.points as CadPartPoint2[]).map((p, i) => xyTrack(p, `point ${i}`));
      openChain = pts.slice(0, -1).map((start, i) => ({ kind: 'line', start, end: pts[i + 1] }));
    } else {
      if (!Array.isArray(f.segments) || !f.segments.length || f.segments.length > CadPartLimits.points) fail('INPUT', 'an open loop needs 1 to 1024 segments');
      const endPt = f.end === undefined ? undefined : xyTrack(f.end as CadPartPoint2, 'end');
      const rawSegs = f.segments as CadPartLoopSegment[];
      openChain = rawSegs.map((s, i): ThinChainSegmentInput => {
        if (!isRecord(s) || (s.kind !== 'line' && s.kind !== 'arc')) {
          return fail('INPUT', `segment ${i} must be a line or an arc with direction ccw or cw`);
        }
        const segEnd = s.end !== undefined ? xyTrack(s.end, `segment ${i} end`)
          : i < rawSegs.length - 1 ? xyTrack(rawSegs[i + 1].start, `segment ${i + 1} start`)
          : endPt ?? fail('INPUT', `open loop segment ${i} requires an end point`);
        if (s.kind === 'line') return { kind: 'line', start: xyTrack(s.start, `segment ${i} start`), end: segEnd };
        if (s.direction === 'ccw' || s.direction === 'cw') {
          return { kind: 'arc', start: xyTrack(s.start, `segment ${i} start`), end: segEnd, center: xyTrack(s.center, `segment ${i} center`), direction: s.direction };
        }
        return fail('INPUT', `segment ${i} must be a line or an arc with direction ccw or cw`);
      });
    }
    const tags = f.sideTags === undefined ? undefined : sideTagsOf(f.sideTags, { outer: openChain }, fail);
    return { kind: 'sketch', outer: [], open: true, openChain, ...(frame ? { frame } : {}), ...(tags ? { tags } : {}) };
  }
  if (f.closed !== undefined && typeof f.closed !== 'boolean') fail('INPUT', 'closed must be a boolean');
  const authoredCircle = f.profile === 'circle' ? { center: xyTrack(f.center as CadPartPoint2, 'center'), radius: dimTrack(f.radius as CadPartDim, 'radius', true) } : undefined;
  const outer: ProfileSegmentInput[] = authoredCircle
    ? [{ kind: 'arc', start: [authoredCircle.center[0] + authoredCircle.radius, authoredCircle.center[1]], center: authoredCircle.center, direction: 'ccw' }]
    : f.profile === 'equation-curve'
      ? equationCurveOuter(f, dimTrack, doc.parameters, usedParams, fail)
      : sketchOuter(f, xyTrack, fail);
  const drawn = { outer, ...loops('regions'), ...loops('holes') } as { outer: ProfileSegmentInput[]; regions?: ProfileSegmentInput[][]; holes?: ProfileSegmentInput[][] };
  const tags = f.sideTags === undefined ? undefined : sideTagsOf(f.sideTags, drawn, fail);
  return { kind: 'sketch', ...drawn, ...(frame ? { frame } : {}), ...(tags ? { tags } : {}), ...(authoredCircle ? { authoredCircle } : {}) };
}

type SketchMemo = { readonly params: readonly [string, number][]; readonly key: string; readonly sketch: Result };
type FeatureKeyMemo = { readonly at: string; readonly params: readonly [string, number | undefined][]; readonly key: string };
export type PendingFeatureMemo =
  | { readonly kind: 'sketch'; readonly feature: CadPartFeature; readonly params: readonly [string, number][]; readonly key: string; readonly sketch: Result }
  | { readonly kind: 'feature'; readonly feature: CadPartFeature; readonly at: string; readonly params: readonly [string, number | undefined][]; readonly key: string };

const admittedFrozen = new WeakSet<object>();
const sketchMemos = new WeakMap<object, SketchMemo>();
const featureKeyMemos = new WeakMap<object, FeatureKeyMemo>();

function paramsMatch(params: readonly [string, number | undefined][], current: Readonly<Record<string, number>>): boolean {
  for (let i = 0; i < params.length; i++) {
    const [name, prev] = params[i];
    const cur = Object.hasOwn(current, name) ? current[name] : undefined;
    if (!Object.is(cur, prev)) return false;
  }
  return true;
}

function lookupSketchMemo(feature: object, parameters: Readonly<Record<string, number>>): SketchMemo | undefined {
  const hit = sketchMemos.get(feature);
  return hit && paramsMatch(hit.params, parameters) ? hit : undefined;
}

export function featureMemoKey(at: string, f: CadPartFeature & Record<string, unknown>, doc: CadPartDocument, pendingMemos: PendingFeatureMemo[]): string {
  const beadHooks = getFrameEndpointBeadHooks();
  if (beadHooks?.isEndpointBead(f)) return JSON.stringify([at, f.kind, resolvedDefinition(f, doc.parameters), beadHooks.endpointContext(doc.features, f.frame, doc.parameters)]);
  if (admittedFrozen.has(f)) {
    const hit = featureKeyMemos.get(f);
    if (hit && hit.at === at && paramsMatch(hit.params, doc.parameters)) return hit.key;
  }
  const usedParams = new Map<string, number | undefined>();
  const key = JSON.stringify([at, f.kind, resolvedDefinitionTracked(f, doc.parameters, usedParams)]);
  pendingMemos.push({ kind: 'feature', feature: f, at, params: [...usedParams], key });
  return key;
}

export function commitFrozenDocument(doc: CadPartDocument, pendingMemos: readonly PendingFeatureMemo[]): CadPartDocument {
  deepFreeze(doc);
  for (const f of doc.features) admittedFrozen.add(f);
  for (const m of pendingMemos) {
    if (m.kind === 'sketch') sketchMemos.set(m.feature, { params: m.params, key: m.key, sketch: m.sketch });
    else featureKeyMemos.set(m.feature, { at: m.at, params: m.params, key: m.key });
  }
  return doc;
}
