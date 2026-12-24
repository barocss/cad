// Patterns of instances (roadmap row 10 ③, RS7.4): a seed instance repeated along a line or about an axis. The pattern
// is the document's (`instancePatterns`); its occurrences are instances regenerated from the seed after every edit
// (expandPatterns), driven — grounded, so no mate moves them — and sharing the seed's part definition, so the BOM, the
// revisions and every export see one part placed `count` times. A mate may hold an occurrence as its fixed side.
import { brepEnclosingBounds, evaluateCadPart } from '@barocss/cad';
import type { InstanceMirror, InstanceMirrorPlane, InstancePattern, ModelNode, PartInstance, StudioDoc } from '../doc/types';
import type { InertiaTensor6, Mat3Tuple, PhysicalOverride, PrincipalInertiaSpec } from '../doc/physicalOverride';
import { withIds } from '../doc/ids';
import { contentKey } from '../engine/evalMemo';
import { withBeadRetry } from '../engine/part';
import { firstProblem, refusal, type CadModelCode } from '../engine/refusal';
import { axisAngle, clean, DEG, eulerOf, matMul, placementOf, type Mat3 } from '../engine/placement';
import { mirrorPlaneProblem } from '../engine/linkedDesignCheck';
import { takenInstanceIds } from './takenIds';
import { freshPartId, revisionOf } from './definitions';
import { patternProblem, patternsProblem, PATTERN_MAX, PATTERN_MIN, PATTERN_SPACING_MAX } from './patternCheck';
import { solveDoc, type Edited, type SolveProblem } from './edit';
import { checkPartDelete } from '../frames/skeleton';
import { BASE, type Vec3 } from './mates';
import { hostOf } from '../engine/occurrences';
import { isSameOrAncestorRef, nameOfStep, stepHoldWords, stepHolding } from './steps';

export { PATTERN_MAX, PATTERN_MIN, PATTERN_SPACING_MAX };

type Tuple3 = [number, number, number];
/** A copy of a vector as given (a value that is not one is left for `check` to refuse). */
const copy3 = <T>(v: T): T => Array.isArray(v) ? [...v] as T : v;
const unit = (v: readonly number[]): Tuple3 => {
  const n = Math.hypot(v[0], v[1], v[2]);
  // Preserve ordinary arithmetic. Accepted finite directions can still overflow their norm or
  // lose relative precision in the subnormal range; rescale only those exceptional magnitudes.
  if (Number.isFinite(n) && n >= 2 ** -1022) return [v[0] / n, v[1] / n, v[2] / n];
  const scale = Math.max(Math.abs(v[0]), Math.abs(v[1]), Math.abs(v[2]));
  const x = v[0] / scale, y = v[1] / scale, z = v[2] / scale, length = Math.hypot(x, y, z);
  return [x / length, y / length, z / length];
};

function inheritedSeedMeta(seed: PartInstance): Partial<PartInstance> {
  return {
    ...(seed.frameIsolation ? { frameIsolation: seed.frameIsolation } : {}),
    ...(seed.joints ? { joints: seed.joints } : {}),
    ...(seed.looks ? { looks: seed.looks } : {}),
    ...(seed.hidden ? { hidden: true } : {}),
    ...(seed.part ? { part: seed.part } : {}),
    ...(seed.linkedDesign ? { linkedDesign: seed.linkedDesign } : {}),
    ...(seed.configurationRowId ? { configurationRowId: seed.configurationRowId } : {}),
    ...(seed.configuration ? { configuration: seed.configuration } : {}),
    ...(seed.partNumber ? { partNumber: seed.partNumber } : {}),
    ...(seed.parameterOverrides ? { parameterOverrides: seed.parameterOverrides } : {}),
    ...(seed.physicalOverride ? { physicalOverride: seed.physicalOverride } : {}),
    ...(seed.collisionOverride ? { collisionOverride: seed.collisionOverride } : {}),
  };
}

/** Resolves an `InstanceMirrorPlane` to its origin (mm) and unit normal. */
function resolveMirrorPlane(plane: InstanceMirrorPlane): { origin: Tuple3; normal: Tuple3 } {
  if (plane === 'xy') return { origin: [0, 0, 0], normal: [0, 0, 1] };
  if (plane === 'xz') return { origin: [0, 0, 0], normal: [0, 1, 0] };
  if (plane === 'yz') return { origin: [0, 0, 0], normal: [1, 0, 0] };
  return { origin: [plane.origin[0], plane.origin[1], plane.origin[2]], normal: unit(plane.normal) };
}

/** Builds an opposite-hand copy of a part `StudioDoc` by reflecting each output solid across `localPlane` (`keep: false`). */
function mirrorPartDocLocally(doc: StudioDoc, localPlane: 'xy' | 'xz' | 'yz'): StudioDoc {
  const entries = Object.entries(doc.outputs ?? {});
  if (!entries.length || doc.instances?.length) return doc;
  const nodes: ModelNode[] = [...doc.nodes];
  const outputs: StudioDoc['outputs'] = {};
  for (const [key, ref] of entries) {
    const mirrorIndex = nodes.length;
    nodes.push({ kind: 'mirror', parent: ref, plane: localPlane, keep: false });
    outputs[key] = { node: mirrorIndex, side: 'solid' };
  }
  return withIds({ ...doc, nodes, outputs });
}

const localBoundsCache = new Map<string, { min: Tuple3; max: Tuple3 } | null>();

function localBoundsOf(doc: StudioDoc, depth = 0): { min: Tuple3; max: Tuple3 } | null {
  if (depth > 8) return null;
  if (!doc.nodes.length && !doc.instances?.length) return null;
  const ownKey = doc.nodes.length ? contentKey(doc) : '';
  const instSig = doc.instances?.length
    ? doc.instances.map(ci => `${ci.id}:${ci.position.join(',')}:${ci.rotation.join(',')}:${ci.hidden ? 'h' : 'v'}:${contentKey(ci.doc)}`).join('|')
    : '';
  const cacheKey = `${ownKey}#${instSig}`;
  if (localBoundsCache.has(cacheKey)) return localBoundsCache.get(cacheKey)!;

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const includePoint = (x: number, y: number, z: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  };
  if (doc.nodes.length) {
    try {
      const outputs = withBeadRetry(doc, part => evaluateCadPart(part)).outputs;
      for (const o of outputs) {
        const b = brepEnclosingBounds(o.brep);
        if (b && b.min.length === 3 && b.max.length === 3) {
          includePoint(b.min[0], b.min[1], b.min[2]);
          includePoint(b.max[0], b.max[1], b.max[2]);
        }
      }
    } catch { /* non-evaluable seed doc: fall back cleanly */ }
  }
  if (doc.instances?.length) {
    for (const ci of doc.instances) {
      if (ci.hidden) continue;
      const cb = localBoundsOf(ci.doc, depth + 1);
      if (!cb) continue;
      const { m: cm, t: ct } = placementOf(ci);
      for (let mask = 0; mask < 8; mask++) {
        const lx = mask & 1 ? cb.max[0] : cb.min[0];
        const ly = mask & 2 ? cb.max[1] : cb.min[1];
        const lz = mask & 4 ? cb.max[2] : cb.min[2];
        includePoint(
          cm[0] * lx + cm[1] * ly + cm[2] * lz + ct[0],
          cm[3] * lx + cm[4] * ly + cm[5] * lz + ct[1],
          cm[6] * lx + cm[7] * ly + cm[8] * lz + ct[2],
        );
      }
    }
  }
  const res = minX <= maxX ? { min: [minX, minY, minZ] as Tuple3, max: [maxX, maxY, maxZ] as Tuple3 } : null;
  localBoundsCache.set(cacheKey, res);
  if (localBoundsCache.size > 128) localBoundsCache.delete(localBoundsCache.keys().next().value!);
  return res;
}

function reflectPhysicalOverride(ov: PhysicalOverride, fDiag: Tuple3): PhysicalOverride {
  if (!ov || typeof ov !== 'object') return ov;
  const [f0, f1, f2] = fDiag;
  let next: PhysicalOverride = { ...ov };
  if (Array.isArray(ov.centerOfMassLocal) && ov.centerOfMassLocal.length === 3 && ov.centerOfMassLocal.every(Number.isFinite)) {
    next = {
      ...next,
      centerOfMassLocal: [
        clean(ov.centerOfMassLocal[0] * f0),
        clean(ov.centerOfMassLocal[1] * f1),
        clean(ov.centerOfMassLocal[2] * f2),
      ],
    };
  }
  if (ov.inertiaTensorLocal !== undefined) {
    if (Array.isArray(ov.inertiaTensorLocal) && ov.inertiaTensorLocal.length === 6 && ov.inertiaTensorLocal.every(Number.isFinite)) {
      const [ixx, iyy, izz, ixy, ixz, iyz] = ov.inertiaTensorLocal as unknown as InertiaTensor6;
      next = {
        ...next,
        inertiaTensorLocal: [
          ixx,
          iyy,
          izz,
          clean(f0 * f1 * ixy),
          clean(f0 * f2 * ixz),
          clean(f1 * f2 * iyz),
        ],
      };
    } else if (typeof ov.inertiaTensorLocal === 'object' && ov.inertiaTensorLocal !== null) {
      const spec = ov.inertiaTensorLocal as PrincipalInertiaSpec;
      if (Array.isArray(spec.axes) && spec.axes.length === 9 && spec.axes.every(Number.isFinite)) {
        const a = spec.axes;
        // Right-handed reflected principal basis A' = F · A · F (det(A') = +1, A' D A'ᵀ = F (A D Aᵀ) F)
        const axes: Mat3Tuple = [
          clean(f0 * a[0] * f0), clean(f0 * a[1] * f1), clean(f0 * a[2] * f2),
          clean(f1 * a[3] * f0), clean(f1 * a[4] * f1), clean(f1 * a[5] * f2),
          clean(f2 * a[6] * f0), clean(f2 * a[7] * f1), clean(f2 * a[8] * f2),
        ];
        next = { ...next, inertiaTensorLocal: { ...spec, axes } };
      }
    }
  }
  return next;
}

/** Builds the mirrored occurrence derived from `seed` across `mirror.plane` (#3870). */
function mirroredOccurrenceOf(seed: PartInstance, mirror: InstanceMirror): PartInstance {
  const { origin: O, normal: n } = resolveMirrorPlane(mirror.plane);
  const { m, t } = placementOf(seed);
  // Householder reflection H = I - 2 n nᵀ
  const H: Mat3 = [
    1 - 2 * n[0] * n[0], -2 * n[0] * n[1], -2 * n[0] * n[2],
    -2 * n[1] * n[0], 1 - 2 * n[1] * n[1], -2 * n[1] * n[2],
    -2 * n[2] * n[0], -2 * n[2] * n[1], 1 - 2 * n[2] * n[2],
  ];
  const d: Tuple3 = [t[0] - O[0], t[1] - O[1], t[2] - O[2]];
  const t0: Tuple3 = [
    O[0] + H[0] * d[0] + H[1] * d[1] + H[2] * d[2],
    O[1] + H[3] * d[0] + H[4] * d[1] + H[5] * d[2],
    O[2] + H[6] * d[0] + H[7] * d[1] + H[8] * d[2],
  ];
  // Choose dominant local normal axis from seed-local normal nLocal = Rᵀ · n so rotated seeds flip the plane-aligned axis
  const nLocal: Tuple3 = [
    m[0] * n[0] + m[3] * n[1] + m[6] * n[2],
    m[1] * n[0] + m[4] * n[1] + m[7] * n[2],
    m[2] * n[0] + m[5] * n[1] + m[8] * n[2],
  ];
  const ax = Math.abs(nLocal[0]) >= Math.abs(nLocal[1]) && Math.abs(nLocal[0]) >= Math.abs(nLocal[2])
    ? 0
    : Math.abs(nLocal[1]) >= Math.abs(nLocal[2])
      ? 1
      : 2;
  const fDiag: Tuple3 = [ax === 0 ? -1 : 1, ax === 1 ? -1 : 1, ax === 2 ? -1 : 1];
  const F: Mat3 = [
    fDiag[0], 0, 0,
    0, fDiag[1], 0,
    0, 0, fDiag[2],
  ];
  const HR = matMul(H, m as Mat3);
  const properR = matMul(HR, F);
  const rotation = [...eulerOf(properR)] as Tuple3;
  // When handed=false, local geometry is unreflected so properR · cLocal + position must equal O + H(R · cLocal + t - O) = t0 + H · R · cLocal;
  // adding H · R · (I - F) · cLocal = 2 · cLocal[ax] · col_ax(HR) places off-origin parts at their exact Householder mirror center.
  let position: Tuple3;
  if (mirror.handed) {
    position = [clean(t0[0]), clean(t0[1]), clean(t0[2])];
  } else {
    const lb = localBoundsOf(seed.doc);
    const twoCAx = lb ? lb.min[ax] + lb.max[ax] : 0;
    position = [
      clean(t0[0] + twoCAx * HR[ax]),
      clean(t0[1] + twoCAx * HR[3 + ax]),
      clean(t0[2] + twoCAx * HR[6 + ax]),
    ];
  }
  // When handed=true, reflect local geometry across F's cardinal plane: properR · (F · x) = H · R · x (exact world mirror!)
  const localPlane: 'xy' | 'xz' | 'yz' = ax === 0 ? 'yz' : ax === 1 ? 'xz' : 'xy';
  const copyDoc = mirror.handed ? mirrorPartDocLocally(seed.doc, localPlane) : seed.doc;
  const meta = inheritedSeedMeta(seed);
  if (mirror.handed) {
    if (meta.physicalOverride) meta.physicalOverride = reflectPhysicalOverride(meta.physicalOverride, fDiag);
    if (meta.looks) {
      let changedLooks = false;
      const nextLooks: NonNullable<PartInstance['looks']> = {};
      for (const [k, look] of Object.entries(meta.looks)) {
        if (look?.physicalOverride) {
          changedLooks = true;
          nextLooks[k] = { ...look, physicalOverride: reflectPhysicalOverride(look.physicalOverride, fDiag) };
        } else {
          nextLooks[k] = look;
        }
      }
      if (changedLooks) meta.looks = nextLooks;
    }
  }
  return {
    id: `${mirror.id}-1`,
    name: `${seed.name} (Mirror)`,
    doc: copyDoc,
    position,
    rotation,
    grounded: true,
    ...meta,
    mirror: { id: mirror.id, seed: mirror.seed },
  };
}

/** The occurrences k = 1 … count − 1 of a pattern, not skipped, as the seed would have them placed. */
function occurrencesOf(seed: PartInstance, p: InstancePattern): PartInstance[] {
  const out: PartInstance[] = [], skip = new Set(p.skip ?? []);
  const u = p.kind === 'linear' ? unit(p.dir) : unit(p.axis), { m, t } = placementOf(seed);
  const meta = inheritedSeedMeta(seed);
  for (let k = 1; k < p.count; k++) {
    if (skip.has(k)) continue;
    let position: Tuple3, rotation: Tuple3;
    if (p.kind === 'linear') {
      position = [clean(seed.position[0] + k * p.spacing * u[0]), clean(seed.position[1] + k * p.spacing * u[1]), clean(seed.position[2] + k * p.spacing * u[2])];
      rotation = [...seed.rotation];
    } else {
      const R = axisAngle(u, k * p.angle * DEG);
      // A cardinal rotation never changes the axial coordinate. Its axis origin's axial
      // component is irrelevant: do not subtract/add it (large values can erase small t).
      const axial = u.findIndex((v, i) => Math.abs(v) === 1 && u.every((x, j) => i === j || x === 0));
      const d = t.map((v, i) => i === axial ? 0 : v - p.origin[i]);
      position = [0, 1, 2].map(i => i === axial ? t[i] : clean(R[i * 3] * d[0] + R[i * 3 + 1] * d[1] + R[i * 3 + 2] * d[2] + p.origin[i])) as Tuple3;
      rotation = p.kind === 'circular-fixed' ? [...seed.rotation] : [...eulerOf(matMul(R, m as Mat3))] as Tuple3;
    }
    out.push({ id: `${p.id}-${k}`, name: `${seed.name} ${k + 1}`, doc: seed.doc, position, rotation, grounded: true, ...meta, pattern: { id: p.id, k } });
  }
  return out;
}

/**
 * The document with every pattern's and mirror's occurrences regenerated from its seed: the old ones removed,
 * the new ones put right after the seed (stable ids `<pattern>-<k>`, `<mirror>-1`). A pattern or mirror whose
 * seed is gone is dropped.
 */
export function expandPatterns(doc: StudioDoc): StudioDoc {
  const patterns = doc.instancePatterns;
  const mirrors = doc.instanceMirrors;
  const hasDerived = doc.instances?.some(i => i.pattern || i.mirror);
  if (!patterns?.length && !mirrors?.length && !hasDerived) return doc;
  const own = (doc.instances ?? []).filter(i => !i.pattern && !i.mirror);
  const livePatterns = (patterns ?? []).filter(p => own.some(i => i.id === p.seed));
  const liveMirrors = (mirrors ?? []).filter(m => own.some(i => i.id === m.seed));
  // (A pattern/mirror that breaks its rules — a file's, a doc built by hand, or a handed mirror on a sub-assembly — makes no occurrences: never NaN or distorted H·R·F.)
  const soundPattern = (p: InstancePattern, seed: PartInstance) => patternProblem(seed.name, p) === undefined;
  const soundMirror = (m: InstanceMirror, seed: PartInstance) =>
    mirrorPlaneProblem(m.plane, `Mirror of ${seed.name}`) === null
    && !(m.handed && seed.doc.instances?.length);
  const instances = own.flatMap(i => [
    i,
    ...livePatterns.filter(p => p.seed === i.id && soundPattern(p, i)).flatMap(p => occurrencesOf(i, p)),
    ...liveMirrors.filter(m => m.seed === i.id && soundMirror(m, i)).map(m => mirroredOccurrenceOf(i, m)),
  ]);
  const out: StudioDoc = { ...doc, instances };
  if (livePatterns.length) out.instancePatterns = livePatterns.length === patterns!.length ? patterns : livePatterns; else delete out.instancePatterns;
  if (liveMirrors.length) out.instanceMirrors = liveMirrors.length === mirrors!.length ? mirrors : liveMirrors; else delete out.instanceMirrors;
  return out;
}

const names = (doc: StudioDoc) => (doc.instancePatterns ?? []).map(p => p.id).join(', ') || 'none';
const nameOf = (doc: StudioDoc, id: string) => { const i = doc.instances?.find(x => x.id === id); return i ? `${i.name} (${id})` : id; };

/** A pattern's values checked, each refusal naming the part and the bound. */
function check(who: string, p: InstancePattern): void {
  const why = patternProblem(who, p);
  if (why) throw refusal('PATTERN_VALUE', why);
}
/** The document's patterns checked together (a copy numbered as a placed part is). */
function checkAll(doc: Parameters<typeof patternsProblem>[0]): void {
  const why = patternsProblem(doc);
  if (why) throw refusal('PATTERN_VALUE', why);
}

// The live fields of the document that name a placed part by id (and so stop its removal): the robot's base, joints and
// frames, the inputs' bindings and the drawing's scope and balloons. The mates and the features (a base frame following a
// part's sketch) are read apart. Past records and text — history, baselines, proposals, the brief — never block.
const REFERRERS: readonly (readonly [string, (doc: StudioDoc) => unknown])[] = [['robot', d => d.robot], ['variability', d => d.variability], ['drawing.scope', d => d.drawing?.scope], ['drawing.balloons', d => (d.drawing as { balloons?: unknown } | undefined)?.balloons], ['assemblyCuts', d => d.assemblyCuts?.map(c => c.targets)]];
const SEPARATORS = /[~/:,\s]/;
/** Where a string in `value` (or a key; a joint's `a~b`, a face's `id/face` read by its parts) satisfies `named`: its path, or undefined. */
function mention(value: unknown, named: (token: string) => boolean, path: string, depth = 0): string | undefined {
  if (typeof value === 'string') return value.split(SEPARATORS).some(named) ? path : undefined;
  if (!value || typeof value !== 'object' || depth > 8) return undefined;
  if (Array.isArray(value)) {
    for (const [i, x] of value.entries()) { const at = mention(x, named, `${path}[${i}]`, depth + 1); if (at) return at; }
    return undefined;
  }
  for (const [k, x] of Object.entries(value)) {
    if (k.split(SEPARATORS).some(named)) return `${path}.${k}`;
    const at = mention(x, named, `${path}.${k}`, depth + 1); if (at) return at;
  }
  return undefined;
}
/** What names a part by id in the document, as words: a mate (its id), or the robot, drawing … field's path; undefined when nothing does. */
function referrerOf(doc: StudioDoc, named: (token: string) => boolean): string | undefined {
  const m = (doc.mates ?? []).find(x => named(hostOf(x.a.part)) || named(hostOf(x.b.part)));
  if (m) return `mate ${m.id}`;
  const step = stepHolding(doc, t => named(hostOf(t))); if (step) return `step ${nameOfStep(step)} lists it`;
  for (const [path, of] of REFERRERS) { const at = mention(of(doc), named, path); if (at) return at; }
  return undefined;
}

/** What is named in the document stops its removal: a mate or another field that holds one of `gone`. */
function referenced(doc: StudioDoc, gone: readonly PartInstance[], what: string): void {
  for (const o of gone) {
    // (The features: a base frame following a copy's sketch is the part-delete rule's to say.)
    const by = referrerOf(doc, t => t === o.id) ?? firstProblem(checkPartDelete(doc, o.id));
    if (by) throw refusal('PATTERN_REFERENCED', `${what} would remove ${nameOf(doc, o.id)}, and ${/^mate /.test(by) ? `${by} holds it` : /\s/.test(by) ? by : `${by} refers to it`}: change that first.`, { by, part: o.id });
  }
}

/** The least `pat<n>` that no pattern, placed part, mate or other field of the document has or names (a deleted pattern's id is not taken again while a frame still points at its copies). */
function freshPatternId(doc: StudioDoc): string {
  const used = (t: string, id: string) => t === id || t.startsWith(`${id}-`);
  // Held drawing and bearing references survive removal. A new pattern is not their old owner.
  const reserved = [...takenInstanceIds(doc)];
  for (let n = 1; ; n++) {
    const id = `pat${n}`;
    if (!(doc.instancePatterns ?? []).some(p => p.id === id) && !reserved.some(t => used(t, id)) && !referrerOf(doc, t => used(t, id))) return id;
  }
}

/** The occurrences `doc` has that `next` no longer has. */
const lost = (doc: StudioDoc, next: StudioDoc) => (doc.instances ?? []).filter(i => i.pattern && !next.instances?.some(x => x.id === i.id));

const find = (doc: StudioDoc, id: string) => {
  const p = doc.instancePatterns?.find(x => x.id === id);
  if (!p) throw refusal('NO_PATTERN', `No pattern "${String(id)}"; patterns: ${names(doc)}.`);
  return p;
};

export type PatternOrientation = 'rotate' | 'keep';

type LinearPattern = Extract<InstancePattern, { kind: 'linear' }>;
type CircularPattern = Exclude<InstancePattern, LinearPattern>;
/** A pattern to add: the seed, the count with the seed, and a line or an axis. */
export type AddPatternOptions = (Omit<LinearPattern, 'id'> | (Omit<CircularPattern, 'id' | 'kind'> & { kind: 'circular' }))
  & { orientation?: PatternOrientation };

function checkOrientation(who: string, circular: boolean, orientation: unknown): void {
  if (orientation !== undefined && (!circular || (orientation !== 'rotate' && orientation !== 'keep'))) {
    throw refusal('PATTERN_VALUE', `Pattern of ${who}: orientation must be rotate or keep for a circular pattern.`);
  }
}

/** add_pattern: `seed` repeated (its first occurrences k = 1 … count − 1 beside it); the seed becomes a shared definition when it was not. */
export function addInstancePattern(doc: StudioDoc, o: AddPatternOptions): Edited & { id: string } {
  const instances = doc.instances ?? [], seed = instances.find(i => i.id === o.seed);
  if (!seed) throw refusal('PATTERN_VALUE', `No part "${String(o.seed)}" to repeat; parts: ${instances.filter(i => !i.pattern).map(i => i.id).join(', ') || `none (${BASE} is the fixed base part)`}.`);
  if (seed.pattern) throw refusal('PATTERN_VALUE', `${nameOf(doc, seed.id)} is itself occurrence ${seed.pattern.k} of pattern ${seed.pattern.id}: repeat its seed, or edit that pattern.`);
  const was = (doc.instancePatterns ?? []).find(p => p.seed === seed.id);
  if (was) throw refusal('PATTERN_VALUE', `${nameOf(doc, seed.id)} is the seed of pattern ${was.id} already: edit that pattern.`);
  const id = freshPatternId(doc);
  const { orientation, ...shape } = o;
  if (shape.kind !== 'linear' && shape.kind !== 'circular') throw refusal('PATTERN_VALUE', `Pattern of ${seed.name}: kind is linear or circular.`);
  checkOrientation(seed.name, shape.kind === 'circular', orientation);
  const p: InstancePattern = shape.kind === 'linear'
    ? { ...shape, id, dir: copy3(shape.dir) }
    : { ...shape, id, kind: orientation === 'keep' ? 'circular-fixed' : 'circular', axis: copy3(shape.axis), origin: copy3(shape.origin) };
  if (o.skip?.length) p.skip = [...new Set(o.skip)].sort((a, b) => a - b);
  else delete p.skip;
  check(seed.name, p);
  checkAll({ instances, instancePatterns: [...(doc.instancePatterns ?? []), p] });
  // (The occurrences are the seed's part: one definition, so the BOM and the revisions see one part placed count times.)
  const shared = seed.part ? instances : instances.map((i): PartInstance => i === seed ? { ...i, part: { id: freshPartId(doc), rev: revisionOf(i.doc) } } : i);
  return { ...solveDoc({ ...doc, instances: shared, instancePatterns: [...(doc.instancePatterns ?? []), p] }, instances), id };
}

export interface EditPatternOptions { id: string; count?: number; skip?: number[]; spacing?: number; dir?: Vec3; angle?: number; axis?: Vec3; origin?: Vec3; orientation?: PatternOrientation }
/** edit_pattern: a pattern's count, skipped occurrences and line or axis changed (each left out: kept); occurrences a mate holds stay. */
export function editInstancePattern(doc: StudioDoc, o: EditPatternOptions): Edited {
  const old = find(doc, o.id), who = doc.instances?.find(i => i.id === old.seed)?.name ?? old.seed;
  checkOrientation(who, old.kind !== 'linear', o.orientation);
  const alien = old.kind === 'linear' ? (['angle', 'axis', 'origin'] as const).filter(k => o[k] !== undefined) : (['spacing', 'dir'] as const).filter(k => o[k] !== undefined);
  if (alien.length) throw refusal('PATTERN_VALUE', `Pattern of ${who}: a ${old.kind} pattern has no ${alien.join(' or ')}${old.kind === 'linear' ? ' (angle, axis and origin are a circular pattern\'s)' : ' (spacing and dir are a linear pattern\'s)'}.`);
  // (A lower count leaves the skipped numbers it no longer has out of the list, unless the same call gives the list.)
  const kept = o.skip !== undefined ? o.skip : o.count !== undefined && Number.isInteger(o.count) ? (old.skip ?? []).filter(k => k < o.count!) : undefined;
  const next = { ...old, ...(o.count !== undefined ? { count: o.count } : {}), ...(kept !== undefined ? { skip: [...new Set(kept)].sort((a, b) => a - b) } : {}),
    ...(old.kind === 'linear' ? { ...(o.spacing !== undefined ? { spacing: o.spacing } : {}), ...(o.dir !== undefined ? { dir: copy3(o.dir) } : {}) } : { ...(o.orientation !== undefined ? { kind: o.orientation === 'keep' ? 'circular-fixed' : 'circular' } : {}), ...(o.angle !== undefined ? { angle: o.angle } : {}), ...(o.axis !== undefined ? { axis: copy3(o.axis) } : {}), ...(o.origin !== undefined ? { origin: copy3(o.origin) } : {}) }) } as InstancePattern;
  if (!next.skip?.length) delete next.skip;
  check(who, next);
  const list = doc.instancePatterns!.map(p => p === old ? next : p);
  checkAll({ instances: doc.instances, instancePatterns: list });
  const after = expandPatterns({ ...doc, instancePatterns: list });
  referenced(doc, lost(doc, after), `Changing pattern ${old.id}`);
  return solveDoc(after, doc.instances);
}

/** delete_pattern: the pattern and its occurrences removed (the seed stays); refused while a mate holds an occurrence. */
export function deleteInstancePattern(doc: StudioDoc, id: string): Edited {
  const p = find(doc, id), rest = doc.instancePatterns!.filter(x => x !== p);
  const next: StudioDoc = { ...doc, instancePatterns: rest.length ? rest : undefined };
  if (!rest.length) delete next.instancePatterns;
  const after = expandPatterns(next);
  referenced(doc, lost(doc, after), `Deleting pattern ${p.id}`);
  return solveDoc(after, doc.instances);
}

/** skip_occurrence: one occurrence left out of its pattern (edit_pattern's skip restores it); refused while a mate holds it. */
export function skipOccurrence(doc: StudioDoc, occurrence: string): Edited {
  const inst = doc.instances?.find(i => i.id === occurrence);
  if (!inst?.pattern) throw refusal('NO_PATTERN', `${inst ? nameOf(doc, inst.id) : `"${String(occurrence)}"`} is not an occurrence of a pattern; occurrences: ${(doc.instances ?? []).filter(i => i.pattern).map(i => i.id).join(', ') || 'none'}.`);
  const p = find(doc, inst.pattern.id);
  return editInstancePattern(doc, { id: p.id, skip: [...(p.skip ?? []), inst.pattern.k] });
}

/** Options for adding an assembly-level occurrence mirror (`addInstanceMirror`, #3870). */
export interface AddMirrorOptions {
  seed: string;
  plane: InstanceMirrorPlane;
  handed?: boolean;
}

function freshMirrorId(doc: StudioDoc): string {
  const used = (t: string, id: string) => t === id || t.startsWith(`${id}-`);
  const reserved = [...takenInstanceIds(doc)];
  for (let n = 1; ; n++) {
    const id = `mir${n}`;
    if (!(doc.instanceMirrors ?? []).some(m => m.id === id) && !reserved.some(t => used(t, id)) && !referrerOf(doc, t => used(t, id))) return id;
  }
}

/** Adds an assembly-level mirror derived from `o.seed` across `o.plane` (#3870). */
export function addInstanceMirror(doc: StudioDoc, o: AddMirrorOptions): Edited & { id: string; copyId: string } {
  const instances = doc.instances ?? [];
  const seed = instances.find(i => i.id === o.seed);
  if (!seed) {
    throw refusal('MIRROR_VALUE', `No part "${String(o.seed)}" to mirror; parts: ${instances.filter(i => !i.pattern && !i.mirror).map(i => i.id).join(', ') || `none (${BASE} is the fixed base part)`}.`);
  }
  if (seed.pattern || seed.mirror) {
    throw refusal('MIRROR_VALUE', `${nameOf(doc, seed.id)} is a derived occurrence: mirror its seed instead.`);
  }
  const planeErr = mirrorPlaneProblem(o.plane, `Mirror of ${seed.name}`);
  if (planeErr) throw refusal('MIRROR_VALUE', planeErr);
  if (o.handed && seed.doc.instances?.length) {
    throw refusal('MIRROR_VALUE', `Mirror of ${seed.name}: opposite-hand geometry mirroring (handed: true) is only supported for single-part occurrences; omit handed or set handed: false for sub-assemblies.`);
  }
  const id = freshMirrorId(doc);
  const plane: InstanceMirrorPlane = typeof o.plane === 'string'
    ? o.plane
    : { origin: copy3(o.plane.origin), normal: copy3(o.plane.normal) };
  const mirror: InstanceMirror = {
    id,
    seed: seed.id,
    plane,
    ...(o.handed ? { handed: true } : {}),
  };
  const shared = seed.part
    ? instances
    : instances.map((i): PartInstance => i === seed ? { ...i, part: { id: freshPartId(doc), rev: revisionOf(i.doc) } } : i);
  const solved = solveDoc({ ...doc, instances: shared, instanceMirrors: [...(doc.instanceMirrors ?? []), mirror] }, instances);
  return { ...solved, id, copyId: `${id}-1` };
}

/** Removes an assembly-level mirror and its derived copy; refused while a mate or downstream reference holds the copy (#3870). */
export function deleteInstanceMirror(doc: StudioDoc, id: string): Edited {
  const m = doc.instanceMirrors?.find(x => x.id === id);
  if (!m) {
    throw refusal('NO_MIRROR', `No mirror "${String(id)}"; mirrors: ${(doc.instanceMirrors ?? []).map(x => x.id).join(', ') || 'none'}.`);
  }
  const rest = doc.instanceMirrors!.filter(x => x !== m);
  const next: StudioDoc = { ...doc, instanceMirrors: rest.length ? rest : undefined };
  if (!rest.length) delete next.instanceMirrors;
  const after = expandPatterns(next);
  const dropped = (doc.instances ?? []).filter(i => i.mirror && !after.instances?.some(x => x.id === i.id));
  referenced(doc, dropped, `Deleting mirror ${m.id}`);
  return solveDoc(after, doc.instances);
}

/** Why a part's placement cannot be edited by hand: it is an occurrence the seed drives. */
export function drivenRefusal(doc: StudioDoc, id: string, what: string) {
  const inst = doc.instances?.find(i => i.id === id);
  if (inst?.pattern) {
    const seed = doc.instancePatterns?.find(p => p.id === inst.pattern!.id)?.seed ?? '';
    return refusal('PATTERN_DRIVEN', `${nameOf(doc, id)} is occurrence ${inst.pattern.k} of pattern ${inst.pattern.id}, driven by its seed ${nameOf(doc, seed)}: ${what}`);
  }
  if (inst?.mirror) {
    return refusal('PATTERN_DRIVEN', `${nameOf(doc, id)} is the mirrored copy of mirror ${inst.mirror.id}, driven by its seed ${nameOf(doc, inst.mirror.seed)}: ${what}`);
  }
  return undefined;
}

/** The refusal when a mate's two parts are both fixed: an occurrence among them is the pattern's, so the words name it. */
export function bothFixedRefusal(doc: StudioDoc, a: string, b: string, code: CadModelCode, message: string) {
  return drivenRefusal(doc, a, 'it never moves for a mate; mate it as the fixed side to a free part.') ?? drivenRefusal(doc, b, 'it never moves for a mate; mate it as the fixed side to a free part.') ?? refusal(code, message);
}

/** The refusal for deleting a part a pattern holds: an occurrence (skip it, or delete the pattern) or a seed in use. */
export function patternDeleteRefusal(doc: StudioDoc, id: string) {
  const own = drivenRefusal(doc, id, 'skip it (edit_pattern skip) or delete the pattern/mirror.');
  if (own) return own;
  const cut = doc.assemblyCuts?.find(c => c.targets.includes(id));
  if (cut) return refusal('PATTERN_REFERENCED', `${nameOf(doc, id)} is cut by ${cut.name ? `${cut.name} (${cut.id})` : cut.id}: delete that cut, or take the part off its targets, first.`, { cut: cut.id });
  const step = stepHolding(doc, t => isSameOrAncestorRef(id, t));
  if (step) return refusal('PATTERN_REFERENCED', stepHoldWords(doc, id, step), { step: step.id });
  const p = doc.instancePatterns?.find(x => x.seed === id);
  if (p) return refusal('PATTERN_REFERENCED', `${nameOf(doc, id)} is the seed of pattern ${p.id}: delete that pattern first.`, { pattern: p.id });
  const m = doc.instanceMirrors?.find(x => x.seed === id);
  return m ? refusal('PATTERN_REFERENCED', `${nameOf(doc, id)} is the seed of mirror ${m.id}: delete that mirror first.`, { mirror: m.id }) : undefined;
}

/** A mate or lock between a copy and its own seed would chase itself (the seed moves the copy, the copy moves the seed): refused. */
export function seedMateRefusal(doc: StudioDoc, a: string, b: string) {
  const [p, q] = [hostOf(a), hostOf(b)];
  for (const [x, y] of [[p, q], [q, p]]) {
    const inst = doc.instances?.find(i => i.id === x);
    if (inst?.pattern && doc.instancePatterns?.find(p => p.id === inst.pattern!.id)?.seed === y) return refusal('PATTERN_DRIVEN', `${nameOf(doc, x)} is a copy of ${nameOf(doc, y)} (pattern ${inst.pattern.id}): a mate between them would chase itself. Mate the copy to another part.`);
    if (inst?.mirror && inst.mirror.seed === y) return refusal('PATTERN_DRIVEN', `${nameOf(doc, x)} is a mirrored copy of ${nameOf(doc, y)} (mirror ${inst.mirror.id}): a mate between them would chase itself. Mate the copy to another part.`);
  }
  return undefined;
}

/** The mates joined to the pattern's seed and copies, through parts other than the base (the cycle a pattern that does not settle is on). */
function cycleMates(doc: StudioDoc, pattern: string): string[] {
  const seed = doc.instancePatterns?.find(p => p.id === pattern)?.seed, reach = new Set((doc.instances ?? []).filter(i => i.id === seed || i.pattern?.id === pattern).map(i => i.id)), out = new Set<string>();
  for (let grew = true; grew;) {
    grew = false;
    for (const m of doc.mates ?? []) {
      const ends = [hostOf(m.a.part), hostOf(m.b.part)];
      if (out.has(m.id) || !ends.some(e => reach.has(e))) continue;
      out.add(m.id); grew = true;
      for (const e of ends) if (e !== BASE) reach.add(e);
    }
  }
  return [...out];
}
/** The problems for patterns that do not settle: each names the pattern and every mate on its cycle (the one that closed it included). */
export function unsettledProblems(doc: StudioDoc, ids: readonly string[]): SolveProblem[] {
  return ids.map(id => { const mates = cycleMates(doc, id); return { mate: mates[0] ?? id, pattern: id, mates, reason: `Pattern ${id} does not settle: the seed moves for ${mates.length > 1 ? 'mates' : 'mate'} ${mates.join(', ')} and its copies move with it, which moves the mated parts again. Delete one of those mates.` }; });
}
/** The refusal for a new mate `id` that leaves a pattern unsettled (the document is left as it was). */
export function unsettledRefusal(problems: readonly SolveProblem[], id: string, doc: StudioDoc, a: string, b: string) {
  const p = problems.find(x => x.pattern && x.mates?.includes(id));
  return p ? refusal('MATE_UNMET', `Mate ${id} (${nameOf(doc, a)} to ${nameOf(doc, b)}) would leave pattern ${p.pattern} unsettled: ${p.reason.replace(/^Pattern \S+ does not settle: /, '')}`, { mate: id }) : undefined;
}
