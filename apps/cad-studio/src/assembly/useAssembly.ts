import { nextMateId } from '@barocss/cad-model/assembly/mateIds';
// The studio's mate workflow: reads the parts' faces, re-solves the assembly whenever an instance, a mate
// or a part changes, and runs "Add mate" (two face picks) and mate edits, refusing what cannot be met.
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { PartInstance, StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import { validateBallOptions, validateFastenedOptions, validateUniversalOptions, validateCylindricalOptions, validatePathOptions, validateSlotOptions, validateGearOptions, validateRackPinionOptions, validateScrewOptions } from '@barocss/cad-model/assembly/connectors';
import { groundSelection } from './groundSelection';
import { FaceClient } from './faceClient';
import { flattenAssembly } from '@barocss/cad-model/engine/flatten';
import { faceOriginOf, flatFaceOf, hostOf, occurrenceProblem, pathTable, splitPart } from '@barocss/cad-model/engine/occurrences';
import { bodyDocOf } from '@barocss/cad-model/assembly/flexible';
import { isFlexibleChildPart } from '@barocss/cad-model/assembly';
import { drivenRefusal, seedMateRefusal, unsettledRefusal } from '@barocss/cad-model/assembly/patterns';
import { resolved } from '@barocss/cad-model/assembly/edit';
import { BASE, captureLinkHome, mateKindsOf, lockRel, mateRefusal, prepareCouplingEdit, solveAssembly, type FaceTable, type Freedom, type FreedomAxes, type Mate, type MateKind, type MateRef, type PathOrientation, type Problem, type ScrewHand } from '@barocss/cad-model/assembly/mates';

/** A face clicked while adding a mate: on the base part (a body and face to highlight) or on an instance. */
export interface MatePick { ref: MateRef; body?: number; face?: number }
export interface MateDraft {
  kind: MateKind | 'auto';
  distance: number;
  angle: number;
  flip: boolean;
  orientation?: PathOrientation;
  ratio?: number;
  teethA?: number;
  teethB?: number;
  reverse?: boolean;
  pitchRadius?: number;
  pitchMmPerRev?: number;
  hand?: ScrewHand;
  picks: MatePick[];
  error?: string;
}
const EMPTY_TABLES = new Map<string, FaceTable>();
const EMPTY_PROBLEMS: Problem[] = [];
const EMPTY_FREEDOM: Record<string, Freedom> = {};
const EMPTY_FREEDOM_AXES: Record<string, FreedomAxes> = {};
const FACES_PENDING = 'The current parts’ faces are unavailable. Wait for their evaluation or fix the current part error.';
type Hit = { face: { body: number; face: number } | null; instance?: string; instanceFace?: { body: number; face: number } };

export interface Assembly {
  mates: Mate[]; problems: Problem[]; tables: Map<string, FaceTable>;
  /** A part's mateable faces: an instance's own (a sub-assembly's too), or a part inside one by its path (`sub1/p2`). */
  tableFor(part: string): FaceTable | undefined;
  /** What each mated instance can still do (see Solved.freedom). */
  freedom: Record<string, Freedom>;
  /** Free slide basis vectors and hinge rotation axis per mated instance (see Solved.freedomAxes). */
  freedomAxes: Record<string, FreedomAxes>;
  draft: MateDraft | null; selected: string | null;
  currentDraft(): MateDraft | null;
  start(): void; cancel(): void; setDraft(patch: Partial<MateDraft>): void; select(id: string | null): void;
  /** A viewport click while adding a mate (true: it was taken). */
  pick(hit: Hit): boolean;
  /** Locks a part to another (or the base part) where it stands now; the reason when it cannot be. */
  lock(part: string, to: string): string | null;
  /** Picks a face by name while adding a mate (an origin plane: `origin:xy`, `origin:xz`, `origin:yz`). */
  pickFace(ref: MateRef): void;
  /** Changes a mate, re-solving; the reason when it cannot be met (nothing changes then). */
  edit(id: string, patch: Partial<Mate>): string | null;
  remove(id: string): void;
  /** Fixes an instance in place or frees it; the reason when a mate still moves it. */
  ground(id: string, on: boolean): string | null;
  groundMany(ids: readonly string[], on: boolean): string | null;
  /** The mates without those on a part (when it is removed). */
  without(part: string): Mate[];
  /**
   * What to show picked: the faces clicked while adding a mate, else the selected mate's two faces —
   * base part faces (`faces`), instance faces, and the instances to outline while adding.
   */
  highlight: { faces: { body: number; face: number }[]; instanceFaces: { id: string; body: number; face: number }[]; instances: string[] };
}

/** Match the model's precommit pattern refusal using the Studio's current face tables. */
function patternMateRefusal(doc: StudioDoc, mate: Mate, mates: Mate[], instances: PartInstance[], tableFor: (part: string) => FaceTable | undefined): string | null {
  if (!doc.instancePatterns?.length) return null;
  const out = resolved({ ...doc, instances, mates }, next => solveAssembly(next.instances!, next.mates!, tableFor, doc.instances));
  if (out.last?.pending) return FACES_PENDING;
  return unsettledRefusal(out.problems, mate.id, doc, hostOf(mate.a.part), hostOf(mate.b.part))?.message ?? null;
}

export function useAssembly({ doc, evaluated, bodies, instanceBodies, setDoc, commit, readFaces, variantPreview = false }: {
  doc: StudioDoc; evaluated: StudioDoc; bodies: BodyResult[];
  instanceBodies: Map<string, { bodies: BodyResult[] }>;
  variantPreview?: boolean;
  setDoc: Dispatch<SetStateAction<StudioDoc>>;
  /** Current-root linked evaluations, with exact immediate owner and local input; no flattening here. */
  readFaces?(owner: string, input: StudioDoc): Promise<FaceTable | null>;
  /** One undoable change of the instances and the mates together. */
  commit(instances: PartInstance[], mates: Mate[]): void;
}): Assembly {
  const client = useMemo(() => new FaceClient(), []);
  const instances = useMemo(() => doc.instances ?? [], [doc.instances]);
  const mates = useMemo(() => doc.mates ?? [], [doc.mates]);
  const sourceKey = useMemo(() => ({}), [readFaces, evaluated, instances]);
  const currentSource = useRef(sourceKey); currentSource.current = sourceKey;
  const [faceResult, setFaceResult] = useState<{ key: object; linked: boolean; tables: Map<string, FaceTable> | null } | null>(null);
  const linkedScope = !!readFaces || !!faceResult?.linked;
  const currentTables = faceResult?.key === sourceKey && faceResult.tables !== null;
  const facesUnavailable = linkedScope && !currentTables;
  // A linked result can never bleed into another root/setup or back into the legacy reader.
  const tables = !instances.length || facesUnavailable ? EMPTY_TABLES : faceResult?.tables ?? EMPTY_TABLES;
  const facesPending = useCallback(() => facesUnavailable || currentSource.current !== sourceKey, [facesUnavailable, sourceKey]);
  const [problems, setProblems] = useState<Problem[]>([]);
  const [freedom, setFreedom] = useState<Record<string, Freedom>>({});
  const [freedomAxes, setFreedomAxes] = useState<Record<string, FreedomAxes>>({});
  const [draft, setDraftView] = useState<MateDraft | null>(null);
  // The draft as of the last pick, ahead of React's re-render (two picks can come before it).
  const draftRef = useRef<MateDraft | null>(null);
  const setDraftState = useCallback((next: MateDraft | null) => { draftRef.current = next; setDraftView(next); }, []);
  const [selected, setSelected] = useState<string | null>(null);

  // Linked inputs stay local and keep their explicit occurrence context in the host callback.
  useEffect(() => {
    if (!instances.length) { setFaceResult({ key: sourceKey, linked: false, tables: EMPTY_TABLES }); return; }
    let live = true;
    const current = () => live && currentSource.current === sourceKey;
    const unavailable = () => {
      if (current()) setFaceResult(previous => ({ key: sourceKey, linked: !!readFaces || !!previous?.linked, tables: null }));
    };
    // Wrap each call before starting the group: even mixed sync throws/rejections stay handled.
    const take = (owner: string, input: StudioDoc) => Promise.resolve().then(() => {
      if (!current()) return null;
      return readFaces ? readFaces(owner, input) : client.table(owner === BASE ? input : flattenAssembly(input));
    });
    void Promise.all([take(BASE, evaluated), ...instances.map(i => take(i.id, bodyDocOf(i)))]).then(ts => {
      if (!current()) return;
      if (ts.some(table => !table || typeof table !== 'object' || Array.isArray(table))) { unavailable(); return; }
      setFaceResult({ key: sourceKey, linked: !!readFaces, tables: new Map([[BASE, ts[0]!], ...instances.map((i, k) => [i.id, ts[k + 1]!] as [string, FaceTable])]) });
    }, unavailable);
    return () => { live = false; };
  }, [client, evaluated, instances, readFaces, sourceKey]);

  // A part's faces: an instance's by its id; a part inside a sub-assembly by its path (`sub1/p2`), from the folded
  // sub-assembly's table, by its own names (undefined where the path leads nowhere).
  const tableFor = useCallback((part: string): FaceTable | undefined => {
    if (!part.includes('/')) {
      // (A sub-assembly's own faces: a part inside is mated by its path, not by a folded name that moves with its siblings.)
      const whole = tables.get(part), sub = instances.find(i => i.id === part)?.doc;
      return whole && sub?.instances?.length ? pathTable(whole, sub, []) : whole;
    }
    const host = tables.get(hostOf(part)), inst = instances.find(i => i.id === hostOf(part)), path = splitPart(part).path;
    return host && inst && !occurrenceProblem(inst.doc, inst.id, path) ? pathTable(host, inst.doc, path) : undefined;
  }, [tables, instances]);

  const solve = useCallback((list: readonly PartInstance[], ms: readonly Mate[]) => facesPending()
    ? { instances: [...list], problems: EMPTY_PROBLEMS, pending: true, freedom: EMPTY_FREEDOM }
    : solveAssembly(list, ms, tableFor), [tableFor, facesPending]);

  // Re-solve after every change (a typed placement, a mate, an edited part): a mated instance follows, and
  // one whose part moved is carried along with it. The result replaces the document in place (it is the
  // same state, solved), so undo skips it.
  const lastSolved = useRef<readonly PartInstance[] | undefined>(undefined);
  useEffect(() => {
    // Variant geometry has its own solved placements. Use only current master faces for authored writeback.
    if (variantPreview || !currentTables || facesPending()) { setProblems(EMPTY_PROBLEMS); setFreedom(EMPTY_FREEDOM); setFreedomAxes(EMPTY_FREEDOM_AXES); return; }
    if (!mates.length) { setProblems([]); setFreedom({}); setFreedomAxes({}); lastSolved.current = instances; return; }
    // (One settled solve through the patterns: written back only when it differs, never when a pattern does not settle —
    // that is shown as a problem — so the placements it writes are its own fixed point and the effect stops.)
    const out = resolved({ ...doc, instances, mates: [...mates] }, d => solveAssembly(d.instances!, d.mates!, tableFor, lastSolved.current));
    if (!out.last || out.last.pending) return;
    lastSolved.current = out.instances ?? instances;
    setProblems(out.problems); setFreedom(out.last.freedom); setFreedomAxes(out.last.freedomAxes ?? EMPTY_FREEDOM_AXES);
    if (out.instances) setDoc(d => d.instances === doc.instances ? { ...d, instances: out.instances! } : d);
  }, [solve, instances, mates, facesPending, variantPreview, currentTables]);

  const isFixed = useCallback((part: string) => {
    if (part === BASE) return true;
    const inst = instances.find(i => i.id === hostOf(part));
    return !!inst?.grounded && !isFlexibleChildPart(inst, part);
  }, [instances]);
  const faceOf = (ref: MateRef) => tableFor(ref.part)?.[ref.face];

  /** Adds the mate the two picks make, or says why not (and keeps the first pick). */
  const finish = (d: MateDraft): MateDraft | null => {
    if (facesPending()) return { ...d, picks: [d.picks[0]], error: FACES_PENDING };
    let [first, second] = d.picks;
    if (hostOf(first.ref.part) === hostOf(second.ref.part)) return { ...d, picks: [first], error: 'Both faces are on the same part. Pick the second face on another part.' };
    const chase = seedMateRefusal(doc, first.ref.part, second.ref.part);
    if (chase) return { ...d, picks: [first], error: chase.message };
    // The second pick moves, unless its part is fixed: then the first one does (except gear / rack-pinion which keep pinion/rack order).
    if (isFixed(second.ref.part)) {
      if (isFixed(first.ref.part)) return { ...d, picks: [first], error: 'Both parts are fixed. Pick a face on a part that can move (an instance not fixed in place).' };
      if (d.kind !== 'gear' && d.kind !== 'rack-pinion') [first, second] = [second, first];
    }
    const fa = faceOf(first.ref), fb = faceOf(second.ref);
    if (!fa || !fb) return { ...d, picks: [d.picks[0]], error: 'This part’s faces are still being read. Click the face again in a moment.' };
    let kinds: MateKind[];
    try { kinds = mateKindsOf({ a: first.ref, b: second.ref }, { a: fa, b: fb }); } catch (e) { return { ...d, picks: [d.picks[0]], error: String(e instanceof Error ? e.message : e) }; }
    const kind = d.kind === 'auto' ? kinds[0] ?? 'coincident' : d.kind;
    const gearRatio = kind === 'gear'
      ? (d.teethA !== undefined && d.teethB !== undefined ? d.teethA / d.teethB : (d.ratio ?? 1))
      : undefined;
    const rawMate: Mate = {
      id: nextMateId(doc, mates.length + 1), kind, a: first.ref, b: second.ref,
      ...(kind === 'distance' ? { distance: d.distance } : {}),
      ...(kind === 'angle' ? { angle: d.angle } : {}),
      ...(kind === 'path' ? { orientation: d.orientation ?? 'tangent', pathRatio: 0.5 } : {}),
      ...(kind === 'slot' ? { pathRatio: 0.5 } : {}),
      ...(kind === 'gear' ? { ratio: gearRatio, ...(d.teethA !== undefined && d.teethB !== undefined ? { teethA: d.teethA, teethB: d.teethB } : {}), ...(d.reverse ? { reverse: true } : {}) } : {}),
      ...(kind === 'rack-pinion' ? { pitchRadius: d.pitchRadius ?? 20, ...(d.reverse ? { reverse: true } : {}) } : {}),
      ...(kind === 'screw' ? { pitchMmPerRev: d.pitchMmPerRev ?? 2, ...(d.hand ? { hand: d.hand } : {}), ...(d.flip ? { flip: true } : {}) } : {}),
      ...(kind !== 'concentric' && kind !== 'slot' && kind !== 'screw' && kind !== 'gear' && kind !== 'rack-pinion' && d.flip ? { flip: true } : {}),
    };
    try {
      validateGearOptions(rawMate.kind, rawMate, true);
      validateRackPinionOptions(rawMate.kind, rawMate, true);
      validateScrewOptions(rawMate.kind, rawMate, true);
    } catch (e) { return { ...d, picks: [d.picks[0]], error: String(e instanceof Error ? e.message : e) }; }
    const home = captureLinkHome(instances, mates, rawMate, tableFor);
    const mate: Mate = home !== undefined ? { ...rawMate, home } : rawMate;
    const why = mateRefusal(mate, fa, fb);
    if (why) return { ...d, picks: [d.picks[0]], error: why };
    const beforeProblems = new Set(solve(instances, mates).problems.map(p => p.mate));
    const r = solve(instances, [...mates, mate]);
    const problem = r.problems.find(p => p.mate === mate.id) ?? r.problems.find(p => !beforeProblems.has(p.mate));
    if (r.pending) return { ...d, picks: [d.picks[0]], error: 'The parts’ faces are still being read. Click the face again in a moment.' };
    if (problem) return { ...d, picks: [d.picks[0]], error: problem.reason };
    const patternWhy = patternMateRefusal(doc, mate, [...mates, mate], r.instances, tableFor);
    if (patternWhy) return { ...d, picks: [d.picks[0]], error: patternWhy };
    commit(r.instances, [...mates, mate]); setSelected(mate.id);
    return null;
  };

  const pick = (hit: Hit): boolean => {
    const draft = draftRef.current;
    if (!draft) return false;
    let p: MatePick | null = null;
    // A display face may join coplanar faces ("a+b"): the first that is a mateable face names it.
    const named = (part: string, name: string | undefined) => name?.split('+').find(x => tables.get(part)?.[x]) ?? name?.split('+')[0];
    if (hit.instance && hit.instanceFace) {
      const face = instanceBodies.get(hit.instance)?.bodies[hit.instanceFace.body]?.mesh.faces[hit.instanceFace.face];
      const name = named(hit.instance, face?.name), sub = instances.find(i => i.id === hit.instance)?.doc;
      // (A face of a part inside a sub-assembly is kept by that part's path and its own name, not the folded one's, which
      // moves with its siblings.)
      const at = name && sub?.instances?.length ? faceOriginOf(sub, name) : null;
      if (name) p = { ref: at?.path.length ? { part: `${hit.instance}/${at.path.join('/')}`, face: at.face } : { part: hit.instance, face: at?.face ?? name } };
    } else if (hit.face) {
      const name = named(BASE, bodies[hit.face.body]?.mesh.faces[hit.face.face]?.name);
      if (name) p = { ref: { part: BASE, face: name }, body: hit.face.body, face: hit.face.face };
    }
    if (p) addPick(p);
    return true;
  };
  const addPick = (p: MatePick) => {
    const draft = draftRef.current;
    if (!draft) return;
    if (facesPending()) { setDraftState({ ...draft, error: FACES_PENDING }); return; }
    if (!tableFor(p.ref.part)?.[p.ref.face] && tables.has(hostOf(p.ref.part))) { setDraftState({ ...draft, error: 'This face cannot be mated: pick a flat face or a round (cylindrical) one.' }); return; }
    const next = { ...draft, error: undefined, picks: draft.picks.length >= 2 ? [p] : [...draft.picks, p] };
    setDraftState(next.picks.length === 2 ? finish(next) : next);
  };
  const pickRef = useRef(pick); pickRef.current = pick;

  // Dev/test hook: a click on an instance's face by its persistent name (canvas picks are not reproducible).
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    (window as unknown as { __studioPickInstanceFace: (id: string, name: string) => boolean }).__studioPickInstanceFace = (id, name) => {
      const list = instanceBodies.get(id)?.bodies ?? [];
      for (const [b, body] of list.entries()) {
        const f = body.mesh.faces.findIndex(x => x.name.split('+').includes(name));
        if (f >= 0) return pickRef.current({ face: null, instance: id, instanceFace: { body: b, face: f } });
      }
      return false;
    };
  }, [instanceBodies]);

  const edit = (id: string, patch: Partial<Mate>): string | null => {
    if (facesPending()) return FACES_PENDING;
    const old = mates.find(m => m.id === id);
    if (!old) return 'This mate is no longer in the assembly.';
    let mate: Mate = { ...old, ...patch };
    if ('pathDistance' in patch) {
      if (patch.pathDistance === undefined) delete mate.pathDistance;
      else delete mate.pathRatio;
    }
    if ('pathRatio' in patch) {
      if (patch.pathRatio === undefined) delete mate.pathRatio;
      else delete mate.pathDistance;
    }
    if ('upVector' in patch && patch.upVector === undefined) delete mate.upVector;
    if ('driveAngle' in patch) {
      if (patch.driveAngle === undefined) delete mate.driveAngle;
      else delete mate.driveDistance;
    }
    if ('driveDistance' in patch) {
      if (patch.driveDistance === undefined) delete mate.driveDistance;
      else delete mate.driveAngle;
    }
    if (mate.kind === 'gear') {
      if (patch.teethA !== undefined || patch.teethB !== undefined) {
        if (mate.teethA && mate.teethB && patch.ratio === undefined) mate.ratio = mate.teethA / mate.teethB;
      } else if (patch.ratio !== undefined && mate.teethA !== undefined && mate.teethB !== undefined && Math.abs(patch.ratio - mate.teethA / mate.teethB) > 1e-6) {
        delete mate.teethA;
        delete mate.teethB;
      }
      if (patch.teethA === undefined && 'teethA' in patch) delete mate.teethA;
      if (patch.teethB === undefined && 'teethB' in patch) delete mate.teethB;
    }
    try {
      validateFastenedOptions(mate.kind, patch);
      validateBallOptions(mate.kind, patch);
      validateUniversalOptions(mate.kind, patch);
      validateCylindricalOptions(mate.kind, patch);
      validatePathOptions(mate.kind, patch);
      validateSlotOptions(mate.kind, patch);
      validateGearOptions(mate.kind, patch, false);
      validateRackPinionOptions(mate.kind, patch, false);
      validateScrewOptions(mate.kind, patch, false);
      // Switching mate kind drops old kind-only scalar fields.
      if (mate.kind !== old.kind) {
        if (mate.kind !== 'distance') delete mate.distance;
        if (mate.kind !== 'angle') delete mate.angle;
        if (mate.kind === 'ball' || mate.kind === 'universal' || mate.kind === 'cylindrical' || mate.kind === 'gear' || mate.kind === 'rack-pinion') delete mate.flip;
        if (mate.kind !== 'path' && mate.kind !== 'slot') { delete mate.pathDistance; delete mate.pathRatio; }
        if (mate.kind !== 'path') { delete mate.orientation; delete mate.upVector; }
        if (mate.kind !== 'gear') { delete mate.ratio; delete mate.teethA; delete mate.teethB; }
        if (mate.kind !== 'gear' && mate.kind !== 'rack-pinion') delete mate.reverse;
        if (mate.kind !== 'rack-pinion') delete mate.pitchRadius;
        if (mate.kind !== 'screw') { delete mate.pitchMmPerRev; delete mate.hand; }
        if (mate.kind !== 'gear' && mate.kind !== 'rack-pinion' && mate.kind !== 'screw') { delete mate.driveAngle; delete mate.driveDistance; delete mate.home; }
        if (mate.kind === 'rack-pinion' && mate.pitchRadius === undefined) mate.pitchRadius = 20;
        if (mate.kind === 'gear' && mate.ratio === undefined && (mate.teethA === undefined || mate.teethB === undefined)) mate.ratio = 1;
        if (mate.kind === 'screw' && mate.pitchMmPerRev === undefined) mate.pitchMmPerRev = 2;
      }
      if ((mate.kind === 'gear' || mate.kind === 'rack-pinion' || mate.kind === 'screw') && (!mate.home || mate.kind !== old.kind)) {
        const home = captureLinkHome(instances, mates, mate, tableFor);
        if (home) mate = { ...mate, home };
      }
      validateFastenedOptions(mate.kind, mate);
      validateBallOptions(mate.kind, mate);
      validateUniversalOptions(mate.kind, mate);
      validateCylindricalOptions(mate.kind, mate);
      validatePathOptions(mate.kind, mate);
      validateSlotOptions(mate.kind, mate);
      validateGearOptions(mate.kind, mate, true);
      validateRackPinionOptions(mate.kind, mate, true);
      validateScrewOptions(mate.kind, mate, true);
    } catch (e) { return String(e instanceof Error ? e.message : e); }
    const next = prepareCouplingEdit(mates, mate, {
      ...('driveAngle' in patch ? { driveAngle: patch.driveAngle ?? null } : {}),
      ...('driveDistance' in patch ? { driveDistance: patch.driveDistance ?? null } : {}),
    });
    const why = mateRefusal(mate, faceOf(mate.a), faceOf(mate.b));
    if (why) return why;
    const beforeProblems = new Set(solve(instances, mates).problems.map(p => p.mate));
    const r = solve(instances, next), problem = r.problems.find(p => p.mate === id) ?? r.problems.find(p => !beforeProblems.has(p.mate));
    if (r.pending) return FACES_PENDING;
    if (problem) return problem.reason;
    const patternWhy = patternMateRefusal(doc, mate, next, r.instances, tableFor);
    if (patternWhy) return patternWhy;
    commit(r.instances, next); return null;
  };

  return {
    mates, problems: facesUnavailable ? EMPTY_PROBLEMS : problems, tables, tableFor, freedom: facesUnavailable ? EMPTY_FREEDOM : freedom, freedomAxes: facesUnavailable ? EMPTY_FREEDOM_AXES : freedomAxes, draft, selected, currentDraft: () => draftRef.current,
    start: () => { setDraftState({ kind: 'auto', distance: 10, angle: 90, flip: false, orientation: 'tangent', ratio: 1, reverse: false, pitchRadius: 20, pitchMmPerRev: 2, hand: 'right', picks: [] }); setSelected(null); },
    cancel: () => setDraftState(null),
    setDraft: patch => { if (draftRef.current) setDraftState({ ...draftRef.current, ...patch }); },
    select: setSelected,
    pick, edit, pickFace: ref => addPick({ ref }),
    lock: (part, to) => {
      if (facesPending()) return FACES_PENDING;
      const b = instances.find(i => i.id === part), a = to === BASE ? null : instances.find(i => i.id === to);
      if (!b || (to !== BASE && !a)) return 'Pick the part to lock it to.';
      const driven = drivenRefusal(doc, part, 'it never moves for a lock; lock another part to it.') ?? seedMateRefusal(doc, part, to);
      if (driven) return driven.message;
      const mate: Mate = { id: nextMateId(doc, mates.length + 1), kind: 'lock', a: { part: to, face: '' }, b: { part, face: '' }, rel: lockRel(a ?? null, b) };
      const beforeProblems = new Set(solve(instances, mates).problems.map(p => p.mate));
      const r = solve(instances, [...mates, mate]), problem = r.problems.find(p => p.mate === mate.id) ?? r.problems.find(p => !beforeProblems.has(p.mate));
      if (r.pending) return FACES_PENDING;
      if (problem) return problem.reason;
      const patternWhy = patternMateRefusal(doc, mate, [...mates, mate], r.instances, tableFor);
      if (patternWhy) return patternWhy;
      commit(r.instances, [...mates, mate]); setSelected(mate.id); return null;
    },
    remove: id => {
      const next = mates.filter(m => m.id !== id);
      const r = next.length && !facesPending() ? solve(instances, next) : null;
      commit(r && !r.pending ? r.instances : instances, next);
      if (selected === id) setSelected(null);
    },
    ground: (id, on) => {
      if (facesPending()) return FACES_PENDING;
      const by = mates.filter(m => hostOf(m.b.part) === id);
      if (on && by.length) return `${by.length} mate${by.length > 1 ? 's' : ''} move${by.length > 1 ? '' : 's'} this part. Delete ${by.length > 1 ? 'them' : 'it'} first, or fix the other part instead.`;
      commit(instances.map(i => i.id === id ? { ...i, grounded: on || undefined } : i), mates); return null;
    },
    groundMany: (ids, on) => {
      if (facesPending()) return FACES_PENDING;
      const next = groundSelection(doc, ids, on);
      if (next.error !== undefined) return next.error;
      if (next.instances.some((i, index) => i !== instances[index])) commit(next.instances, mates);
      return null;
    },
    without: part => mates.filter(m => hostOf(m.a.part) !== part && hostOf(m.b.part) !== part),
    highlight: (() => {
      const sel = mates.find(m => m.id === selected), refs = draft ? draft.picks.map(p => p.ref) : sel ? [sel.a, sel.b] : [];
      // A face by name on the part's evaluated bodies (display faces may join coplanar faces: "a+b").
      const locate = (ref: MateRef) => {
        // (The display's names are the folded sub-assembly's: a path ref is read back through them.)
        const host = hostOf(ref.part), sub = instances.find(i => i.id === host)?.doc, name = ref.part === host || !sub ? ref.face : flatFaceOf(sub, splitPart(ref.part).path, ref.face);
        if (name === null) return null;
        for (const [body, b] of (ref.part === BASE ? bodies : instanceBodies.get(host)?.bodies ?? []).entries()) {
          const face = b.mesh.faces.findIndex(f => f.name.split('+').includes(name));
          if (face >= 0) return { body, face };
        }
        return null;
      };
      return {
        faces: refs.filter(r => r.part === BASE).flatMap(r => { const at = locate(r); return at ? [at] : []; }),
        instanceFaces: refs.filter(r => r.part !== BASE).flatMap(r => { const at = locate(r); return at ? [{ id: hostOf(r.part), ...at }] : []; }),
        instances: (draft?.picks ?? []).filter(p => p.ref.part !== BASE).map(p => hostOf(p.ref.part)),
      };
    })(),
  };
}
