// Private request-scoped native probes for fully bound existing polyline silhouettes.
import type { Brep, BrepFace, BrepEdge } from './brep-core.js';
import type { Point } from '../types.js';
import { tessellateBrepWithParameters, segmentKey, type BrepMesh } from './brep-tessellate.js';
import { createNativeMeshPreparationAccount, NativeMeshPreparationCapacity } from './brep-hidden-native-mesh-capacity.js';
import { curveEvaluator } from '../core/math.js';
import { dot } from '../core/vec3.js';
import { createRectangularIsoBinder, NativeIsoBudgetError, type NativeIsoJoin, type NativeRectangle } from './brep-hidden-native-iso-binding.js';
import { createNativeProbeBudget, maximumNativeProbeQueries, NativeProbeInvariantError, NativeProbePreparationCapacity, type NativeProbeQueryLease } from './brep-hidden-native-probe-budget.js';

const NATIVE_SEAM_LIMITS = Object.freeze({ bodies: 64, topologyRecords: 16384, meshBytes: 16 * 1024 * 1024, segments: 65536, candidateAttempts: 4096, descriptors: 64 });
type Candidate = { name: string; s0: number; s1: number; samples: () => number[]; at?: (s: number) => Point; probe?: (s: number) => Point };
/** Created only by the owning polyline factory, without an extra samples() call. */
export interface NativePolylineSampling { readonly kind: 'owning-polyline-samples'; readonly count: number; readonly samples: () => number[]; readonly s0: number; readonly s1: number }
type Frame = { right: Point; up: Point; toward: Point };
type Table = { edge: BrepEdge; points: Float64Array; parameters: readonly number[]; faces: readonly BrepFace[] };
type Metadata = { kind: 'ready'; tables: readonly Table[]; bindings: Map<BrepEdge, NativeIsoJoin | null> } | { kind: 'declined'; reason: string };
type RequestMetadata = { breps: readonly Brep[]; meshes: readonly BrepMesh[]; frame: Frame; quality: number; metadata: Map<Brep, Metadata> };
type GeometryContext = { budget: ReturnType<typeof createNativeProbeBudget>; binder: ReturnType<typeof createRectangularIsoBinder>; meshBuilds: number; exactMeshGuards: number; outputRecordBytes: number; meshAccount: ReturnType<typeof createNativeMeshPreparationAccount> };
export interface NativeSeamDescriptor { readonly kind: 'native-seam-source'; readonly indexDomain: readonly [number, number] }
export type NativeSeamBindResult = { readonly kind: 'ready'; readonly descriptor: NativeSeamDescriptor } | { readonly kind: 'declined'; readonly reason: string };
export type NativeSeamActivation = { readonly kind: 'active'; readonly probe: (s: number) => Point; readonly finish: () => void; readonly maximumQueries: number; readonly recordCut?: (cut: number, a: number, b: number, visibleAtA: boolean) => void }
  | { readonly kind: 'declined'; readonly reason: string };
function source(condition: unknown, detail: string): asserts condition { if (!condition) throw new NativeProbeInvariantError(detail); }
function charge(s: GeometryContext, count: number): void { s.budget.chargePreparation(count); }

const fields = ['faceId', 'kind', 'vertexOffset', 'vertexCount', 'indexOffset', 'indexCount'] as const;
function meshBytes(m: BrepMesh): number { return m.positions.byteLength + m.normals.byteLength + m.indices.byteLength + m.edges.reduce((n, e) => n + e.points.byteLength, 0); }
function sameArray(s: GeometryContext, a: Float64Array | Uint32Array, b: Float64Array | Uint32Array): boolean {
  if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b) || a.byteLength !== b.byteLength) return false;
  charge(s, a.byteLength);
  const x = new Uint8Array(a.buffer, a.byteOffset, a.byteLength), y = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}
function sameMesh(s: GeometryContext, a: BrepMesh, b: BrepMesh): boolean {
  if (a.faces.length > NATIVE_SEAM_LIMITS.topologyRecords || b.faces.length > NATIVE_SEAM_LIMITS.topologyRecords
    || a.edges.length > NATIVE_SEAM_LIMITS.topologyRecords || b.edges.length > NATIVE_SEAM_LIMITS.topologyRecords) throw new NativeProbePreparationCapacity('Fresh mesh record bound exceeded.');
  charge(s, a.edges.length + b.edges.length);
  if (meshBytes(a) > NATIVE_SEAM_LIMITS.meshBytes || meshBytes(b) > NATIVE_SEAM_LIMITS.meshBytes) throw new NativeProbePreparationCapacity('Body mesh byte limit exceeded.');
  if (a.faces.length !== b.faces.length || a.edges.length !== b.edges.length) return false;
  if (!sameArray(s, a.positions, b.positions) || !sameArray(s, a.normals, b.normals) || !sameArray(s, a.indices, b.indices)) return false;
  charge(s, a.faces.length * 16 + a.edges.length * 4);
  for (let i = 0; i < a.faces.length; i++) {
    const x = a.faces[i], y = b.faces[i];
    if (Reflect.ownKeys(x).length !== fields.length || Reflect.ownKeys(y).length !== fields.length || !fields.every(key => Object.is(x[key], y[key]))) return false;
  }
  for (let i = 0; i < a.edges.length; i++) if (a.edges[i].edgeId !== b.edges[i].edgeId || !sameArray(s, a.edges[i].points, b.edges[i].points)) return false;
  return true;
}
function point(points: Float64Array, i: number): Point { return [points[3 * i], points[3 * i + 1], points[3 * i + 2]]; }
const pointSame = (a: Point, b: Point) => a.every((x, k) => Object.is(x, b[k]));
function metadata(s: GeometryContext, r: RequestMetadata, body: Brep, ordinary: BrepMesh): Metadata {
  const cached = r.metadata.get(body); if (cached) return cached;
  const records = body.edges.length + body.faces.length + body.coedges.length + body.loops.length + body.vertices.length + body.shells.length + body.bodies.length;
  if (records > NATIVE_SEAM_LIMITS.topologyRecords || ordinary.faces.length > NATIVE_SEAM_LIMITS.topologyRecords || ordinary.edges.length > NATIVE_SEAM_LIMITS.topologyRecords) throw new NativeProbePreparationCapacity('Body metadata topology limit exceeded.');
  charge(s, records * 8 + ordinary.edges.length);
  if (meshBytes(ordinary) > NATIVE_SEAM_LIMITS.meshBytes) throw new NativeProbePreparationCapacity('Ordinary mesh byte limit exceeded before fresh metadata.');
  // The account prebooks the generic logical envelope before owning allocations.
  const preparation = s.meshAccount.prepare(body, ordinary, r.quality); let retainMetadata = false;
  try {
    s.meshBuilds++;
    // Use the owning tessellator, once lazily per body/request; never a copied sampler.
    const enriched = tessellateBrepWithParameters(body, { segmentsPerQuarter: r.quality }, null, preparation.guard);
    let result: Metadata;
    try {
      if (!sameMesh(s, ordinary, enriched.mesh)) result = { kind: 'declined', reason: 'fresh-parameterized-mesh-not-byte-identical-to-actual-ordinary-mesh' };
      else {
        s.exactMeshGuards++;
        const byId = new Map(body.edges.map(edge => [edge.id, edge])), faces = new Map(body.faces.map(face => [face.id, face])), loops = new Map(body.loops.map(loop => [loop.id, loop]));
        source(byId.size === body.edges.length && faces.size === body.faces.length && loops.size === body.loops.length, 'Duplicate actual source IDs.');
        const curveOwners = new Map<object, number>(), owners = new Map<BrepEdge, BrepFace[]>();
        for (const edge of body.edges) curveOwners.set(edge.curve, (curveOwners.get(edge.curve) ?? 0) + 1);
        for (const co of body.coedges) {
          const edge = byId.get(co.edge), loop = loops.get(co.loop), face = loop && faces.get(loop.face);
          source(edge && loop && face, 'Dangling actual edge/coedge/face metadata owner.');
          const row = owners.get(edge); if (row) row.push(face); else owners.set(edge, [face]);
        }
        // Inventory EVERY unordered spatial key before trusting any overwritten Map entry.
        const inventory = new Set<string>(); let inventoryCount = 0, hasCollision = false, ambiguousCurve = false, repeatedStation = false;
        for (const meshEdge of enriched.mesh.edges) {
          const edge = byId.get(meshEdge.edgeId); source(edge, 'Fresh mesh edge has no actual native owner.');
          if (curveOwners.get(edge.curve) !== 1) ambiguousCurve = true;
          const count = meshEdge.points.length / 3;
          source(Number.isInteger(count) && count >= 2, 'Invalid fresh native edge sample shape.');
          if (inventoryCount + count - 1 > NATIVE_SEAM_LIMITS.segments) throw new NativeProbePreparationCapacity('Native segment metadata limit exceeded.');
          charge(s, count * 16); inventoryCount += count - 1;
          const stations = new Set<string>();
          for (let i = 0; i < count; i++) { const key = point(meshEdge.points, i).join(','); if (stations.has(key)) repeatedStation = true; stations.add(key); }
          for (let i = 0; i + 1 < count; i++) { const key = segmentKey(point(meshEdge.points, i), point(meshEdge.points, i + 1)); if (inventory.has(key)) hasCollision = true; inventory.add(key); }
        }
        if (hasCollision || ambiguousCurve || repeatedStation) result = { kind: 'declined', reason: hasCollision ? 'ambiguous-spatial-segment-key-collision' : ambiguousCurve ? 'ambiguous-native-curve-object-owner' : 'repeated-native-edge-station' };
        else {
          const tables: Table[] = [];
          for (const meshEdge of enriched.mesh.edges) {
            const edge = byId.get(meshEdge.edgeId); source(edge, 'Fresh mesh edge has no actual native owner.');
            const points = meshEdge.points, count = points.length / 3;
            charge(s, count * 32);
            const parameters: number[] = [];
            for (let i = 0; i + 1 < count; i++) {
              const a = point(points, i), b = point(points, i + 1), hit = enriched.segments.get(segmentKey(a, b));
              source(hit && hit.curve === edge.curve && pointSame(hit.from, a), 'Native parameter record lost actual curve/from identity.');
              source(Number.isFinite(hit.tFrom) && Number.isFinite(hit.tTo) && hit.tFrom < hit.tTo, 'Invalid native parameter interval.');
              if (i === 0) parameters.push(hit.tFrom); else source(Object.is(parameters.at(-1), hit.tFrom), 'Native sample parameter intervals are not contiguous.');
              parameters.push(hit.tTo);
            }
            source(parameters.length === count && Object.is(parameters[0], edge.curve.knots[edge.curve.degree]) && Object.is(parameters.at(-1), edge.curve.knots[edge.curve.controlPoints.length]), 'Native parameter records do not cover the complete stored edge domain.');
            tables.push({ edge, points, parameters: Object.freeze(parameters), faces: owners.get(edge) ?? [] });
          }
          source(inventory.size === enriched.segments.size && inventoryCount === inventory.size && tables.length === body.edges.length, 'Unmapped/extraneous actual native segment inventory.');
          result = { kind: 'ready', tables, bindings: new Map() };
        }
      }
    } finally {
      // Fresh request-private maps only. Do not retain full face UV/evaluator tables.
      enriched.parameters.clear(); enriched.segments.clear();
    }
    r.metadata.set(body, result); retainMetadata = result.kind === 'ready'; return result;
  } finally { preparation.finish(retainMetadata); }
}
function matchChain(s: GeometryContext, r: RequestMetadata, chain: readonly Point[], table: Pick<Table, 'points'>, eps: number, reverse: boolean): boolean {
  if (chain.length * 3 !== table.points.length) return false;
  charge(s, chain.length * 32);
  for (let i = 0; i < chain.length; i++) {
    const native = point(table.points, reverse ? chain.length - 1 - i : i), p = chain[i];
    if (!pointSame([dot(p, r.frame.right), dot(p, r.frame.up), 0], [dot(native, r.frame.right), dot(native, r.frame.up), 0])
      || Math.hypot(p[0] - native[0], p[1] - native[1], p[2] - native[2]) > eps) return false;
  }
  return true;
}
/** Private one-HLR-request owner. No global mutable installer, debug sink or geometry cache. */
export function createNativeSeamSupport(input: { breps: readonly Brep[]; meshes: readonly BrepMesh[]; frame: Frame; quality: number }) {
  source(input.breps.length === input.meshes.length, 'Owning native body/mesh list differs.');
  const budget = createNativeProbeBudget();
  const s: GeometryContext = { budget, binder: createRectangularIsoBinder(), meshBuilds: 0, exactMeshGuards: 0, outputRecordBytes: 0, meshAccount: createNativeMeshPreparationAccount(count => budget.chargePreparation(count)) };
  const r: RequestMetadata = { ...input, metadata: new Map() };
  let closed = false, visibilityStarted = false, bindingCapacityUnavailable = false, attempts = 0, prepared = 0, declines = 0, activated = 0;
  let descriptors = new WeakMap<NativeSeamDescriptor, { candidate: Candidate; sampling: NativePolylineSampling; evaluate: (parameter: number) => Point; ordinary?: (parameter: number) => Point; front?: (point: Point) => boolean; outputActive: boolean; outputRemaining: number; outputCuts?: Map<number, { a: number; b: number; visibleParameter: number; visibleAtA: boolean; point: Point | null }> }>();
  const settled = new WeakSet<NativeSeamDescriptor>();
  const decline = (reason: string): NativeSeamBindResult => { declines++; return { kind: 'declined', reason }; };
  const metadataPreflight = (body: Brep, mesh: BrepMesh): boolean => {
    if (r.metadata.has(body)) return true;
    const records = body.edges.length + body.faces.length + body.coedges.length + body.loops.length + body.vertices.length + body.shells.length + body.bodies.length;
    if (records > NATIVE_SEAM_LIMITS.topologyRecords || mesh.faces.length > NATIVE_SEAM_LIMITS.topologyRecords || mesh.edges.length > NATIVE_SEAM_LIMITS.topologyRecords) return false;
    // Synchronous preflight before the additional owning tessellation. This is the
    // preserved metadata charge envelope if its full exact mesh guard succeeds.
    let bytes = mesh.positions.byteLength + mesh.normals.byteLength + mesh.indices.byteLength, stations = 0;
    for (const edge of mesh.edges) { bytes += edge.points.byteLength; stations += edge.points.length / 3; }
    if (!Number.isSafeInteger(stations) || stations < 2 || bytes > NATIVE_SEAM_LIMITS.meshBytes || stations - mesh.edges.length > NATIVE_SEAM_LIMITS.segments) return false;
    const work = records * 8 + 7 * mesh.edges.length + 16 * mesh.faces.length + 48 * stations + bytes;
    return s.budget.canPrepare(work);
  };
  return {
    snapshot() { return Object.freeze({ attempts, prepared, declines, activated, meshBuilds: s.meshBuilds, exactMeshGuards: s.exactMeshGuards,
      bindingCapacityUnavailable, phase: closed ? 'closed' : visibilityStarted ? 'visibility' : 'preparation', outputRecordBytes: s.outputRecordBytes, meshCapacity: s.meshAccount.snapshot(), budget: s.budget.snapshot(), bindingBudget: s.binder.snapshot() }); },
    bind(context: { candidate: Candidate; sampling?: NativePolylineSampling; brep: Brep; face: BrepFace; chain: readonly Point[]; ordinaryMesh: BrepMesh; nativeBoundary?: { edge: BrepEdge; prepare(plane: NativeRectangle, other: BrepFace): ((point: Point) => boolean) | null } }): NativeSeamBindResult {
      source(!closed && !visibilityStarted && s.budget.snapshot().activeLeases === 0, 'Binding outside preparation lifetime.');
      const { candidate, sampling, brep: body, face, chain, ordinaryMesh: ordinary } = context;
      if (r.breps.length > NATIVE_SEAM_LIMITS.bodies) return decline('optional-body-capacity');
      if (attempts >= NATIVE_SEAM_LIMITS.candidateAttempts || prepared >= NATIVE_SEAM_LIMITS.descriptors) return decline('optional-candidate-capacity');
      attempts++;
      if (!sampling || sampling.kind !== 'owning-polyline-samples' || sampling.samples !== candidate.samples || sampling.s0 !== candidate.s0 || sampling.s1 !== candidate.s1
        || !Number.isSafeInteger(sampling.count) || sampling.count < chain.length) return decline('unavailable-original-polyline-sampling');
      try {
        charge(s, r.breps.length * 2 + body.faces.length + 16);
        const bi = r.breps.indexOf(body);
        if (bi < 0 || r.breps.lastIndexOf(body) !== bi) return decline('ambiguous-body-instance');
        source(r.meshes[bi] === ordinary && body.faces.includes(face), 'Foreign candidate mesh/face object.');
        if (chain.length < 3 || candidate.s0 !== 0 || candidate.s1 !== chain.length - 1 || candidate.probe !== undefined || face.surface.kind !== 'surface') return decline('not-an-unbound-complete-polyline-candidate');
        const rows = face.surface.controlPoints;
        if (rows.length < 2 || rows.length > 16 || !rows[0] || rows[0].length < 2 || rows[0].length > 16) return decline('optional-native-coefficient-capacity');
        let magnitude = 1; charge(s, rows.length * rows[0].length * 4);
        for (const row of face.surface.controlPoints) for (const pole of row) for (const x of pole) magnitude = Math.max(magnitude, Math.abs(x));
        const eps = 1024 * Number.EPSILON * magnitude;
        // Rejection only: a future byte-identical fresh mesh cannot add an edge
        // station chain absent from this actual ordinary mesh. Scan ALL edges,
        // so this gate cannot invent incident-face ownership or native t values.
        if (ordinary.edges.length > NATIVE_SEAM_LIMITS.topologyRecords) return decline('optional-ordinary-edge-capacity');
        charge(s, ordinary.edges.length);
        let possibleOrdinaryMatch = false;
        for (const edge of ordinary.edges) {
          if (matchChain(s, r, chain, edge, eps, false) || matchChain(s, r, chain, edge, eps, true)) { possibleOrdinaryMatch = true; break; }
        }
        if (!possibleOrdinaryMatch) return decline('no-ordinary-whole-edge-chain');
        if (!metadataPreflight(body, ordinary)) return decline('optional-metadata-capacity');
        const info = metadata(s, r, body, ordinary); if (info.kind === 'declined') return decline(info.reason);
        const matches: { table: Table; reverse: boolean }[] = [];
        charge(s, info.tables.length + body.coedges.length);
        for (const table of info.tables) if (table.faces.includes(face)) for (const reverse of [false, true]) if (matchChain(s, r, chain, table, eps, reverse)) matches.push({ table, reverse });
        if (matches.length !== 1) return decline(matches.length ? 'ambiguous-whole-native-chain' : 'no-whole-native-edge-sample-chain');
        const { table, reverse } = matches[0], incident = table.faces;
        if (incident.length !== 2 || incident[0] === incident[1]) return decline('not-two-distinct-incident-faces');
        let front: ((point: Point) => boolean) | undefined, bound: number;
        if (context.nativeBoundary) {
          if (table.edge !== context.nativeBoundary.edge || !candidate.at) return decline('foreign-native-boundary-owner');
          if (bindingCapacityUnavailable) return decline('optional-native-binding-capacity');
          const plane = s.binder.bindFirstRectangle(body, table.edge, face, incident.find(f => f !== face)!);
          if (!plane) return decline('whole-native-planar-rectangle-binding-declined');
          const prepared = context.nativeBoundary.prepare(plane, incident.find(f => f !== face)!);
          if (!prepared) return decline('whole-native-cubic-cylinder-trim-binding-declined');
          front = prepared; bound = plane.boundaries.find(b => b.edge === table.edge)!.coefficientRoundoffMM;
        } else {
          let binding = info.bindings.get(table.edge);
          if (binding === undefined) {
            if (bindingCapacityUnavailable) return decline('optional-native-binding-capacity');
            const result = s.binder.bind(body, table.edge, incident[0], incident[1]); binding = result.kind === 'bound' ? result.binding : null; info.bindings.set(table.edge, binding);
          }
          if (!binding) return decline('whole-native-rectangular-iso-binding-declined');
          bound = Math.min(binding.firstBoundary.coefficientRoundoffMM, binding.secondBoundary.coefficientRoundoffMM);
        }
        if (!matchChain(s, r, chain, table, bound, reverse)) return decline('chain-outside-complete-native-coefficient-bound');
        charge(s, 512 + table.parameters.length * 2);
        const parameters = Object.freeze(reverse ? table.parameters.slice().reverse() : table.parameters.slice()), n = parameters.length - 1, evaluate = curveEvaluator(table.edge.curve);
        const descriptor: NativeSeamDescriptor = Object.freeze({ kind: 'native-seam-source', indexDomain: Object.freeze([0, n]) as readonly [number, number] });
        const nativeAt = (parameter: number): Point => {
          source(Number.isFinite(parameter) && parameter >= 0 && parameter <= n, 'Native query outside its original index domain.');
          const i = Math.min(n - 1, Math.max(0, Math.floor(parameter))), fraction = parameter - i;
          const t = fraction === 0 ? parameters[i] : fraction === 1 ? parameters[i + 1] : parameters[i] + (parameters[i + 1] - parameters[i]) * fraction;
          return evaluate(t);
        };
        descriptors.set(descriptor, { candidate, sampling: Object.freeze({ kind: sampling.kind, count: sampling.count, samples: sampling.samples, s0: sampling.s0, s1: sampling.s1 }), evaluate: nativeAt, ordinary: front ? candidate.at : undefined, front, outputActive: false, outputRemaining: 0 });
        prepared++; return { kind: 'ready', descriptor };
      } catch (error) {
        if (error instanceof NativeIsoBudgetError) { bindingCapacityUnavailable = true; return decline('optional-native-binding-capacity'); }
        if (error instanceof NativeMeshPreparationCapacity) { r.metadata.set(body, { kind: 'declined', reason: 'optional-metadata-allocation-capacity' }); return decline('optional-metadata-allocation-capacity'); }
        if (error instanceof NativeProbePreparationCapacity) return decline('optional-preparation-capacity');
        throw error;
      }
    },
    activate(descriptor: NativeSeamDescriptor, candidate: Candidate): NativeSeamActivation {
      source(!closed && !settled.has(descriptor), 'Native source activation repeated or outside its owner lifetime.');
      const bound = descriptors.get(descriptor); source(bound && bound.candidate === candidate, 'Native descriptor belongs to another source/candidate owner.');
      source(s.meshAccount.snapshot().workingLogicalBytes === 0, 'Native visibility during metadata allocation.');
      visibilityStarted = true; settled.add(descriptor);
      const currentSampling = () => candidate.samples === bound.sampling.samples && candidate.s0 === bound.sampling.s0 && candidate.s1 === bound.sampling.s1 && candidate.probe === undefined && (!bound.front || candidate.at === bound.ordinary);
      if (!currentSampling()) return { kind: 'declined', reason: 'original-polyline-sampling-or-probe-changed' };
      if (bound.front) {
        // Primary edges emit each visible run twice (ink + final output), two endpoints each.
        // At most N initial states means at most N runs. Prebook all D0/front-sign output work
        // in the SAME existing allowance before the first native visibility call.
        const maximum = maximumNativeProbeQueries(bound.sampling.count), outputCount = 4 * bound.sampling.count;
        const outputWork = (outputCount + bound.sampling.count) * 64, visibilityWork = maximum === undefined ? Infinity : maximum * 64;
        const recordBytes = 256 * bound.sampling.count;
        if (!Number.isSafeInteger(recordBytes) || recordBytes > NATIVE_SEAM_LIMITS.meshBytes - s.meshAccount.snapshot().retainedLogicalBytes - s.outputRecordBytes
          || !s.budget.canPrepare(outputWork + visibilityWork)) return { kind: 'declined', reason: 'optional-whole-visibility-and-output-capacity' };
        charge(s, outputWork); bound.outputRemaining = outputCount;
        s.outputRecordBytes += recordBytes; // Existing logical 16 MiB allowance; no cap increase.
        bound.outputCuts = new Map(); // Allocate only after the complete retained record booking.
      }
      const lease: NativeProbeQueryLease | undefined = s.budget.reserveVisibility(bound.sampling.count);
      if (!lease) return { kind: 'declined', reason: 'optional-whole-visibility-capacity' };
      activated++; bound.outputActive = bound.front !== undefined; let complete = false;
      return { kind: 'active', maximumQueries: lease.maximumQueries,
        probe(parameter: number): Point {
          source(!closed && !complete && currentSampling(), 'Native query after request/lease completion or changed sampler/probe.');
          lease.consume(); // Complete candidate work was reserved before its first native call.
          const native = bound.evaluate(parameter);
          return !bound.front || bound.front(native) ? native : bound.ordinary!(parameter);
        },
        ...(bound.front ? { recordCut(cut: number, a: number, b: number, visibleAtA: boolean): void {
          source(!closed && !complete && currentSampling(), 'Native cut record outside its owning active visibility pass.');
          source(Number.isFinite(a) && Number.isFinite(b) && a < b && a >= candidate.s0 && b <= candidate.s1
            && cut === (a + b) / 2 && (visibleAtA === true || visibleAtA === false), 'Invalid original visibility bracket.');
          const cuts = bound.outputCuts;
          source(cuts && cuts.size < bound.sampling.count - 1 && !cuts.has(cut), 'Native cut record exceeded its complete prepaid source bound.');
          // intervals supplies the ACTUAL tested visible-side a/b after all occluders.
          const visibleParameter = visibleAtA ? a : b, point = bound.evaluate(visibleParameter);
          cuts.set(cut, { a, b, visibleParameter, visibleAtA, point: bound.front!(point) ? point : null });
        } } : {}),
        finish(): void { lease.finish(); complete = true; },
      };
    },
    outputPoint(descriptor: NativeSeamDescriptor, candidate: Candidate, parameter: number, side: 'start' | 'end'): Point | undefined {
      const bound = descriptors.get(descriptor);
      source(!closed && bound?.candidate === candidate, 'Native output belongs to a different candidate/request.');
      if (!bound.outputActive) return;
      source(s.budget.snapshot().activeLeases === 0 && candidate.at === bound.ordinary && candidate.samples === bound.sampling.samples
        && candidate.s0 === bound.sampling.s0 && candidate.s1 === bound.sampling.s1 && candidate.probe === undefined,
        'Native output lost its completed visibility or original source callbacks.');
      source(bound.outputRemaining > 0, 'Native visible output exceeded its complete prepaid endpoint allowance.');
      bound.outputRemaining--; // Complete record/D0/front-sign/output allowance prepaid before visibility.
      source(side === 'start' || side === 'end', 'Unknown visible output endpoint role.');
      const cut = bound.outputCuts?.get(parameter);
      // Only this ACTUAL cut's visible-side D0, with the same endpoint role.
      // Domain/unrecorded/absorbed/back endpoints retain the ordinary q12 output.
      if (!cut || cut.visibleAtA !== (side === 'end')) return;
      source(cut.visibleParameter >= cut.a && cut.visibleParameter <= cut.b, 'Visible endpoint escaped its actual source bracket.');
      return cut.point ?? undefined;
    },
    close(): void {
      source(!closed && s.budget.snapshot().activeLeases === 0, 'Native support closed twice or with active visibility.');
      r.metadata.clear(); descriptors = new WeakMap(); s.outputRecordBytes = 0; s.meshAccount.close(); closed = true;
    },
  };
}
