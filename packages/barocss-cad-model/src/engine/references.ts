// Stored face and edge references with their geometry (A1.3b, A1.3c). Every place the document names a face or
// an edge keeps a compact signature of what it named (`Sig`):
// - a fillet's or chamfer's edges, a shell's open faces, a draft's faces (`node.sigs`, by name; geometry from
//   the feature's parent body);
// - a mate's faces, on the base part or an instance (`sig`; geometry from the part's face table: plane or
//   cylinder, in the part's own coordinates);
// - a drawing dimension's edges (`sig`) and a body's per-face colours (`look.faceSigs`; geometry from the part's
//   bodies).
// Holes and face-anchored sketches store their placement as geometry (a centre and an axis, a DocPlane), not
// as a face's name: nothing to match. Selections an agent holds are not stored in the document (A4's proposals,
// when they hold some, join this list).
//
// - Written: a reference gets its signature when it is written (from what it was picked on).
// - Refreshed: only after an accepted edit went through the prior-document match (engine/rematch.ts), and
//   never for one still marked re-matched; not on open, a plain re-evaluation or a kernel change, so a
//   renumbering that still resolves (to the wrong face) cannot overwrite a good signature.
// - Verified (on open, with no prior document): the one matcher (rematch.ts `matchSignature`) runs against the
//   stored signature. Its clear best being the name stored, the reference stands; another name, it is
//   substituted and marked re-matched (until confirmed). Unclear or gone, it is a problem: the document opens,
//   the feature holding it is held (suppressed, with the reason) so the rest builds, and the user picks.
import { frameFace, type FaceTable, type MateFace } from '../assembly/mates';
import { tablesFor } from '../assembly/faces';
import type { DimPoint, DrawingNote } from '../doc/drawingTypes';
import { checkDrawingBodyOwner } from './drawingScopeCheck';
import { bodyKeyFor, featureId } from '../doc/ids';
import { prefixDoc } from '../doc/graph';
import type { BodyRef, ModelNode, StudioDoc } from '../doc/types';
import { rememberedEvaluate } from './evalMemo';
import { joinedBossFillets } from './joinedBossPattern';
import type { BodyResult, EvalResult } from './evaluate';
import { hasSplitShellCapAmbiguity, isSplitCapFace, matchSignature, rankAlike, signaturesOf, type Signature } from './rematch';
import { resolveVerifyViaLineage } from './lineageResolve';
import type { DisplayEdge, Vec3 } from './mesh';
import { hasRotatedPivotBinding, rotatedPivotStockMode } from './pivotStock';
import { splitShellFaceChecker } from './splitShellFace';

/** A stored signature (rounded: positions to 1e-6 mm, directions to 1e-9, sizes to 1e-6). */
/** `n`: the kernel names its display face or edge carried together, when more than one (Signature's `shared`). */
import { fromSig, roundVec3, sameDatumTargetSourceSig, toSig, type Sig } from '../doc/refTypes';
export { fromSig, sameDatumTargetSourceSig, toSig, type Sig } from '../doc/refTypes';

type Evaluate = (doc: StudioDoc) => Promise<EvalResult | null>;
type Tables = (part: string) => FaceTable | undefined;

/** One stored reference: what it names, and where its geometry is. */
export interface Ref {
  where: string; edge: boolean; name: string; sig?: Sig; rematched: boolean;
  nativeFace?: true | 'plane' | 'individual';
  /** A Pivot face requires the authored native name and orientation. */
  exactName?: true;
  /** Selected-body drawing references never search excluded outputs; null means the owner is invalid. */
  drawingBodyKey?: string | null;
  /** Datum targets keep their exact edge name and require an explicitly selected endpoint. */
  datumTarget?: true; noteTarget?: true; targetEndpoint?: 'min' | 'max';
  /** Cylinder side-diameter face references keep any valid half-cylinder name of the same live display face. */
  cylinderFace?: true;
  /** `node`: that feature's parent body; `part`: that part's face table (a mate); neither: the part's bodies. */
  node: number | null; parent?: { node: number; side: string }; part?: string;
  /** The name it had before a re-match (while marked). */
  was?: string;
  /** Names it `to` (its stored signature kept), marked re-matched or not. */
  rename(to: string, mark: boolean): void;
  setSig(sig: Sig): void;
  /** Its re-match confirmed: the mark gone. */
  clear(): void;
}

type Named = { sigs?: Record<string, Sig>; rematched?: Record<string, string> };
type Pointed = { sig?: Sig; was?: string };

/** The list of names a feature references (its key), or null. */
function refKey(node: ModelNode): 'edges' | 'open' | 'faces' | null {
  const key = node.kind === 'fillet' || node.kind === 'chamfer' || node.kind === 'direct-move-edge' || node.kind === 'sheet-flange' || node.kind === 'sheet-corner-relief' ? 'edges' : node.kind === 'sheet-path-flange' && node.edges?.length ? 'edges' : node.kind === 'dogbone' ? (node.edges?.length ? 'edges' : node.faces?.length ? 'faces' : null) : node.kind === 'shell' || node.kind === 'shell-corner' ? 'open' : node.kind === 'draft' || node.kind === 'full-round' || node.kind === 'face-fillet' || node.kind === 'text-relief' || node.kind === 'profile-relief' || node.kind === 'cylindrical-wrap' || node.kind === 'project-curve' || node.kind === 'surface-emboss' || node.kind === 'offset-surface' || node.kind === 'offset-face' || node.kind === 'replace-face' || node.kind === 'delete-face' || node.kind === 'transform-face' ? 'faces' : null;
  return key && 'parent' in node && node.parent ? key : null;
}
/** A band surface's, tab-and-slot's, or freeform surface node's entity-name groups, each paired with its own parent body. */
const bandGroups = (node: ModelNode): { parent: BodyRef; list: string[]; edge: boolean }[] | null =>
  node.kind === 'band-surface' || node.kind === 'blend-surface'
    ? [{ parent: node.a.parent, list: node.a.edges, edge: true }, { parent: node.b.parent, list: node.b.edges, edge: true }]
    : node.kind === 'tab-and-slot'
      ? [{ parent: node.plateA, list: node.edges, edge: true }, { parent: node.plateB, list: node.faces, edge: false }]
      : node.kind === 'surface-patch' && node.sides?.length
        ? node.sides.map(s => ({ parent: s.parent, list: s.edges, edge: true }))
        : (node.kind === 'ruled-surface' || node.kind === 'surface-extrude') && node.parent && node.edges?.length
          ? [{ parent: node.parent, list: node.edges, edge: true }]
          : node.kind === 'extend-surface' && node.edges?.length
            ? [{ parent: node.parent, list: node.edges, edge: true }]
            : null;
/** Where a reference's candidates are looked up: its feature and that feature's parent body (a band has two). */
const parentKey = (node: number, parent: { node: number; side: string }) => `${node}|${parent.node}|${parent.side}`;
function writableDimPoint(point: DimPoint): DimPoint {
  if (point.at === 'pcd' && point.ring) return { ...point, ring: point.ring.map(member => ({ ...member })) };
  if (point.at === 'virtual-sharp' && point.second) return { ...point, second: { ...point.second } };
  return { ...point };
}
/**
 * The document with a copy of every object the references' setters change — a referencing feature and its list,
 * mate sides, dimension points, body looks — and the rest shared (PERF3 A6: a deep copy of the whole document,
 * an imported STEP text and all, on every check; every node then new to the engine's wire and memo).
 */
function writable(d: StudioDoc): StudioDoc {
  const out: StudioDoc = { ...d, nodes: d.nodes.map(n => {
    if (n.kind === 'band-surface' || n.kind === 'blend-surface') return { ...n, a: { ...n.a, edges: [...n.a.edges] }, b: { ...n.b, edges: [...n.b.edges] } };
    if (n.kind === 'tab-and-slot') return { ...n, edges: [n.edges[0]], faces: [n.faces[0]] };
    if (n.kind === 'surface-patch' && n.sides) return { ...n, sides: n.sides.map(s => ({ ...s, edges: [...s.edges] })) };
    if ((n.kind === 'ruled-surface' || n.kind === 'surface-extrude') && n.edges) return { ...n, edges: [...n.edges] };
    if (n.kind === 'extend-surface' && n.edges) return { ...n, edges: [...n.edges] };
    if (n.kind === 'shell-walls' && 'version' in n && n.version === 2) return { ...n, open: [...n.open], walls: { ...n.walls } };
    const key = refKey(n); return key ? { ...n, [key]: [...(n as unknown as Record<string, string[]>)[key]] } as ModelNode : n;
  }) };
  if (d.mates) out.mates = d.mates.map(m => ({ ...m, a: { ...m.a }, b: { ...m.b } }));
  if (d.drawing?.dimensions) out.drawing = {
    ...d.drawing,
    dimensions: d.drawing.dimensions.map(dimension => {
      if (dimension.kind === 'pcd') return { ...dimension, ring: dimension.ring.map(member => ({ ...member })) };
      if (dimension.kind === 'linear') return { ...dimension, a: writableDimPoint(dimension.a), b: writableDimPoint(dimension.b) };
      if (dimension.kind === 'angle') return { ...dimension, a: { ...dimension.a }, b: { ...dimension.b } };
      if (dimension.kind === 'arc-length') return { ...dimension, arc: { ...dimension.arc } };
      if (dimension.kind === 'chamfer') return { ...dimension, chamfer: { ...dimension.chamfer }, adjacent: { ...dimension.adjacent } };
      if (dimension.kind === 'radial-thickness' || dimension.kind === 'circle-separation') return { ...dimension, first: { ...dimension.first }, second: { ...dimension.second } };
      if (dimension.kind === 'cylinder-diameter') return { ...dimension, cylinder: { ...dimension.cylinder } };
      return { ...dimension };
    }),
  };
  if (d.drawing?.datumTargets) out.drawing = { ...(out.drawing ?? d.drawing), datumTargets: d.drawing.datumTargets.map(t => !t.point ? { ...t } : ({ ...t, point: { ...t.point, near: [...t.point.near] as Vec3, ...(t.point.sig ? { sig: { ...t.point.sig, p: [...t.point.sig.p] as Vec3, ...(t.point.sig.d ? { d: [...t.point.sig.d] as Vec3 } : {}) } } : {}) } }) as typeof t) };
  if (d.drawing?.notes) out.drawing = { ...(out.drawing ?? d.drawing), notes: d.drawing.notes.map((n): DrawingNote => {
    const t = n.leader?.target;
    return !t ? n : { ...n, leader: { ...n.leader!, at: [...n.leader!.at], target: { ...t, near: [...t.near], sig: t.sig ? { ...t.sig, p: [...t.sig.p], ...(t.sig.d ? { d: [...t.sig.d] as Vec3 } : {}) } : t.sig } } };
  }) };
  if (d.drawing?.arcCenterlines) out.drawing = { ...(out.drawing ?? d.drawing), arcCenterlines: d.drawing.arcCenterlines.map(ac => ({ ...ac, first: { ...ac.first }, second: { ...ac.second } })) };
  if (d.drawing?.centerMarkGroups) out.drawing = { ...(out.drawing ?? d.drawing), centerMarkGroups: d.drawing.centerMarkGroups.map(g => ({ ...g, members: g.members.map(m => ({ ...m })) })) };
  if (d.drawing?.bisectorCenterlines) out.drawing = { ...(out.drawing ?? d.drawing), bisectorCenterlines: d.drawing.bisectorCenterlines.map(cl => ({ ...cl, first: { ...cl.first }, second: { ...cl.second } })) };
  if (d.drawing?.virtualSharps) out.drawing = { ...(out.drawing ?? d.drawing), virtualSharps: d.drawing.virtualSharps.map(vs => ({ ...vs, first: { ...vs.first }, second: { ...vs.second } })) };
  if (d.drawing?.centerOfMass) out.drawing = { ...(out.drawing ?? d.drawing), centerOfMass: d.drawing.centerOfMass.map(cm => ({ ...cm })) };
  if (d.drawing?.ordinateGroups) out.drawing = { ...(out.drawing ?? d.drawing), ordinateGroups: d.drawing.ordinateGroups.map(og => ({ ...og, origin: writableDimPoint(og.origin), members: og.members.map(m => ({ ...m, point: writableDimPoint(m.point) })) })) };
  if (d.drawing?.baselineGroups) out.drawing = { ...(out.drawing ?? d.drawing), baselineGroups: d.drawing.baselineGroups.map(bg => ({ ...bg, origin: writableDimPoint(bg.origin), members: bg.members.map(m => ({ ...m, point: writableDimPoint(m.point) })) })) };
  if (d.drawing?.holeTables) out.drawing = { ...(out.drawing ?? d.drawing), holeTables: d.drawing.holeTables.map(ht => ({ ...ht, origin: writableDimPoint(ht.origin), members: ht.members.map(m => ({ ...m, rim: { ...m.rim } })) })) };
  if (d.bodies) { const bodies: NonNullable<StudioDoc['bodies']> = {}; for (const [k, look] of Object.entries(d.bodies)) bodies[k] = { ...look }; out.bodies = bodies; }
  return out;
}
/**
 * The document and its stored references: a copy the references' setters change, or (`readOnly`, for reading
 * them only) the document itself, whose setters must then not be called.
 */
export function referencesOf(source: StudioDoc, readOnly = false): { doc: StudioDoc; refs: Ref[] } {
  const doc = readOnly ? source : writable(source), refs: Ref[] = [];
  doc.nodes.forEach((node, k) => {
    if (node.kind === 'shell-walls' && 'version' in node && node.version === 2) {
      const n = node as unknown as Record<string, unknown> & Named;
      const pushWallRef = (name: string, renameFn: (to: string) => void) => refs.push({
        where: `feature ${k}`, edge: false, node: k, parent: node.parent, name, sig: n.sigs?.[name],
        rematched: !!n.rematched?.[name], was: n.rematched?.[name],
        rename(to, mark) {
          const from = name, sig = n.sigs?.[from];
          renameFn(to);
          if (sig) { n.sigs = { ...n.sigs }; delete n.sigs[from]; n.sigs[to] = sig; }
          if (mark) { n.rematched = { ...n.rematched, [to]: n.rematched?.[from] ?? from }; delete n.rematched[from]; }
          name = to;
        },
        setSig(sig) { n.sigs = { ...n.sigs, [name]: sig }; },
        clear() {
          if (n.rematched) {
            n.rematched = { ...n.rematched };
            delete n.rematched[name];
            if (!Object.keys(n.rematched).length) delete n.rematched;
          }
        },
      });
      node.open.forEach((_, i) => pushWallRef(node.open[i], to => { node.open[i] = to; }));
      for (const wallName of Object.keys(node.walls)) {
        pushWallRef(wallName, to => {
          const updated: Record<string, number> = {};
          for (const [keyName, val] of Object.entries(node.walls)) {
            updated[keyName === wallName ? to : keyName] = val;
          }
          node.walls = updated;
        });
      }
      return;
    }
    const key = refKey(node), groups = bandGroups(node) ?? (key && 'parent' in node ? [{ parent: node.parent, list: (node as unknown as Record<string, string[]>)[key], edge: key === 'edges' }] : null);
    if (!groups) return;
    const n = node as unknown as Record<string, unknown> & Named;
    const hinge = node.kind === 'draft' ? node.hingeEdge : undefined;
    const nativeFace = node.kind === 'replace-face' || hinge !== undefined ? 'plane'
      : node.kind === 'offset-face' || node.kind === 'transform-face' ? node.sigs?.[node.faces[0]]?.k === 'curved' ? 'individual' : 'plane'
      : node.kind === 'delete-face' ? node.sigs?.[node.faces[0]]?.k === 'plane' ? 'plane' : 'individual'
      : node.kind === 'cylindrical-wrap' ? true : undefined;
    for (const { parent, list, edge } of groups) list.forEach((name, i) => refs.push({
      where: `feature ${k}`, nativeFace, edge, node: k, parent, name, sig: n.sigs?.[name], rematched: !!n.rematched?.[name], was: n.rematched?.[name],
      ...(hinge !== undefined ? { exactName: true } : {}),
      rename(to, mark) {
        const from = list[i], sig = n.sigs?.[from]; list[i] = to;
        if (sig) { n.sigs = { ...n.sigs }; delete n.sigs[from]; n.sigs[to] = sig; }
        if (mark) { n.rematched = { ...n.rematched, [to]: n.rematched?.[from] ?? from }; delete n.rematched[from]; }
      },
      setSig(sig) { n.sigs = { ...n.sigs, [list[i]]: sig }; },
      clear() { if (n.rematched) { n.rematched = { ...n.rematched }; delete n.rematched[list[i]]; if (!Object.keys(n.rematched).length) delete n.rematched; } },
    }));
    if (node.kind === 'draft' && hinge !== undefined) {
      const where = `feature ${k} fixed edge`;
      refs.push({ where, edge: true, exactName: true, node: k, parent: node.parent, name: hinge, sig: node.sigs?.[hinge], rematched: false,
        rename(to) { node.hingeEdge = to; },
        setSig(sig) { node.sigs = { ...node.sigs, [node.hingeEdge!]: sig }; },
        clear() {},
      });
    }
  });
  for (const mate of doc.mates ?? []) for (const side of [mate.a, mate.b] as (typeof mate.a & Pointed)[]) {
    // (A lock's faces are unused, ''; an origin plane is the part's own, not a face of its B-rep.)
    if (!side.face || frameFace(side.face)) continue;
    refs.push({ ...pointed(`mate ${mate.id}`, false, side, () => side.face, f => { side.face = f; }), part: side.part });
  }
  const drawingStart = refs.length;
  for (const d of doc.drawing?.dimensions ?? []) {
    if (d.kind === 'diameter' || d.kind === 'radius') { const x: Pointed & { edge: string } = d; refs.push(pointed(`dimension ${d.id}`, true, x, () => x.edge, e => { x.edge = e; })); }
    else if (d.kind === 'arc-length') { const x: Pointed & { edge: string } = d.arc; refs.push(pointed(`dimension ${d.id}`, true, x, () => x.edge, e => { x.edge = e; })); }
    else if (d.kind === 'chamfer') for (const x of [d.chamfer, d.adjacent] as (Pointed & { edge: string })[]) refs.push(pointed(`dimension ${d.id}`, true, x, () => x.edge, e => { x.edge = e; }));
    else if (d.kind === 'radial-thickness' || d.kind === 'circle-separation') for (const x of [d.first, d.second] as (Pointed & { edge: string })[]) refs.push(pointed(`dimension ${d.id}`, true, x, () => x.edge, e => { x.edge = e; }));
    else if (d.kind === 'cylinder-diameter') { const x: Pointed & { face: string } = d.cylinder; refs.push({ ...pointed(`dimension ${d.id}`, false, x, () => x.face, f => { x.face = f; }), nativeFace: true, cylinderFace: true }); }
    // (A pitch circle, or a point at its centre: each member hole's edge, R14.5.)
    else if (d.kind === 'pcd') for (const m of d.ring as (Pointed & { edge: string })[]) refs.push(pointed(`dimension ${d.id}`, true, m, () => m.edge, e => { m.edge = e; }));
    else if ('a' in d) for (const p of [d.a, d.b] as unknown as (Pointed & { edge: string; at?: string; ring?: (Pointed & { edge: string })[]; second?: Pointed & { edge: string } })[]) {
      if (p.at === 'com') continue;
      if (p.at === 'pcd' && p.ring) for (const m of p.ring) refs.push(pointed(`dimension ${d.id}`, true, m, () => m.edge, e => { m.edge = e; }));
      else if (p.at === 'virtual-sharp' && p.second) {
        refs.push(pointed(`dimension ${d.id}`, true, p, () => p.edge, e => { p.edge = e; }));
        refs.push(pointed(`dimension ${d.id}`, true, p.second, () => p.second!.edge, e => { p.second!.edge = e; }));
      } else refs.push(pointed(`dimension ${d.id}`, true, p, () => p.edge, e => { p.edge = e; }));
    }
  }
  for (const target of doc.drawing?.datumTargets ?? []) {
    const point = target.point;
    if (!point) continue; // a line or area target is placed by view points, not by a reference
    refs.push({ ...pointed(`datum target ${target.id}`, true, point, () => point.edge, edge => { point.edge = edge; }), datumTarget: true, targetEndpoint: point.endpoint });
  }
  for (const note of doc.drawing?.notes ?? []) {
    const target = note.leader?.target;
    if (target) refs.push({ ...pointed(`note ${note.id}`, true, target, () => target.edge, edge => { target.edge = edge; }), noteTarget: true, targetEndpoint: target.endpoint });
  }
  for (const ac of doc.drawing?.arcCenterlines ?? []) {
    for (const side of [ac.first, ac.second] as (Pointed & { edge: string })[]) {
      refs.push(pointed(`arc-centerline ${ac.id}`, true, side, () => side.edge, edge => { side.edge = edge; }));
    }
  }
  for (const cmg of doc.drawing?.centerMarkGroups ?? []) {
    for (const member of cmg.members as (Pointed & { edge: string })[]) {
      refs.push(pointed(`center-mark-group ${cmg.id}`, true, member, () => member.edge, edge => { member.edge = edge; }));
    }
  }
  for (const cl of doc.drawing?.bisectorCenterlines ?? []) {
    for (const side of [cl.first, cl.second] as (Pointed & { edge: string })[]) {
      refs.push(pointed(`bisector-centerline ${cl.id}`, true, side, () => side.edge, edge => { side.edge = edge; }));
    }
  }
  for (const vs of doc.drawing?.virtualSharps ?? []) {
    for (const side of [vs.first, vs.second] as (Pointed & { edge: string })[]) {
      refs.push(pointed(`virtual-sharp ${vs.id}`, true, side, () => side.edge, edge => { side.edge = edge; }));
    }
  }
  const pushPointRefs = (where: string, p: Pointed & { edge: string; at?: string; ring?: (Pointed & { edge: string })[]; second?: Pointed & { edge: string } }) => {
    if (p.at === 'com') return;
    if (p.at === 'pcd' && p.ring) for (const m of p.ring) refs.push(pointed(where, true, m, () => m.edge, e => { m.edge = e; }));
    else if (p.at === 'virtual-sharp' && p.second) {
      refs.push(pointed(where, true, p, () => p.edge, e => { p.edge = e; }));
      refs.push(pointed(where, true, p.second, () => p.second!.edge, e => { p.second!.edge = e; }));
    } else refs.push(pointed(where, true, p, () => p.edge, e => { p.edge = e; }));
  };
  for (const og of doc.drawing?.ordinateGroups ?? []) {
    pushPointRefs(`ordinate-group ${og.id} origin`, og.origin as unknown as Pointed & { edge: string; at?: string; ring?: (Pointed & { edge: string })[]; second?: Pointed & { edge: string } });
    for (const m of og.members) {
      pushPointRefs(`ordinate-group ${og.id}.${m.id}`, m.point as unknown as Pointed & { edge: string; at?: string; ring?: (Pointed & { edge: string })[]; second?: Pointed & { edge: string } });
    }
  }
  for (const bg of doc.drawing?.baselineGroups ?? []) {
    pushPointRefs(`baseline-group ${bg.id} origin`, bg.origin as unknown as Pointed & { edge: string; at?: string; ring?: (Pointed & { edge: string })[]; second?: Pointed & { edge: string } });
    for (const m of bg.members) {
      pushPointRefs(`baseline-group ${bg.id}.${m.id}`, m.point as unknown as Pointed & { edge: string; at?: string; ring?: (Pointed & { edge: string })[]; second?: Pointed & { edge: string } });
    }
  }
  for (const ht of doc.drawing?.holeTables ?? []) {
    pushPointRefs(`hole-table ${ht.id} origin`, ht.origin as unknown as Pointed & { edge: string; at?: string; ring?: (Pointed & { edge: string })[]; second?: Pointed & { edge: string } });
    for (const m of ht.members) {
      refs.push(pointed(`hole-table ${ht.id}.${m.id}`, true, m.rim, () => m.rim.edge, e => { m.rim.edge = e; }));
    }
  }
  for (const ec of doc.drawing?.edgeConditions ?? []) {
    refs.push(pointed(`edge-condition ${ec.id}`, true, ec.edge, () => ec.edge.edge, e => { ec.edge.edge = e; }));
  }
  const scope = doc.drawing?.scope;
  if (scope?.kind === 'part' && scope.body) {
    const key = checkDrawingBodyOwner(doc, scope.body).length ? null : scope.body.key;
    for (const ref of refs.slice(drawingStart)) ref.drawingBodyKey = key;
  }
  for (const [key, look] of Object.entries(doc.bodies ?? {})) {
    if (!look.faces) continue;
    const l = look;
    for (const name of Object.keys(look.faces)) refs.push({
      where: `colours of ${key}`, edge: false, node: null, name, sig: l.faceSigs?.[name], rematched: !!l.facesWas?.[name], was: l.facesWas?.[name],
      rename(to, mark) {
        const faces = { ...l.faces! }; faces[to] = faces[name]; delete faces[name]; l.faces = faces;
        if (l.faceSigs?.[name]) { l.faceSigs = { ...l.faceSigs, [to]: l.faceSigs[name] }; delete l.faceSigs[name]; }
        if (mark) { l.facesWas = { ...l.facesWas, [to]: l.facesWas?.[name] ?? name }; delete l.facesWas[name]; }
      },
      setSig(sig) { l.faceSigs = { ...l.faceSigs, [name]: sig }; },
      clear() { if (l.facesWas) { l.facesWas = { ...l.facesWas }; delete l.facesWas[name]; if (!Object.keys(l.facesWas).length) delete l.facesWas; } },
    });
  }
  return { doc, refs };
}
function pointed(where: string, edge: boolean, at: Pointed, get: () => string, set: (name: string) => void): Ref {
  return { where, edge, node: null, name: get(), sig: at.sig, rematched: at.was !== undefined, was: at.was,
    rename(to, mark) { const was = get(); set(to); if (mark) at.was = at.was ?? was; },
    setSig(sig) { at.sig = sig; },
    clear() { delete at.was; } };
}

/** Whether any stored reference has no signature (without copying the document). */
function unsigned(doc: StudioDoc): boolean {
  for (const n of doc.nodes) {
    if (n.kind === 'shell-walls' && 'version' in n && n.version === 2) {
      if ([...n.open, ...Object.keys(n.walls)].some(name => !n.sigs?.[name])) return true;
      continue;
    }
    if (n.kind === 'draft' && n.hingeEdge !== undefined && !n.sigs?.[n.hingeEdge]) return true;
    if (n.kind === 'band-surface' || n.kind === 'blend-surface') { if ([...n.a.edges, ...n.b.edges].some(name => !n.sigs?.[name])) return true; continue; }
    if (n.kind === 'tab-and-slot') { if ([...n.edges, ...n.faces].some(name => !n.sigs?.[name])) return true; continue; }
    const freeformGroups = bandGroups(n);
    if (freeformGroups) { if (freeformGroups.some(g => g.list.some(name => !n.sigs?.[name]))) return true; continue; }
    const key = refKey(n), list = key && (n as unknown as Record<string, string[]>)[key];
    if (list?.some(name => !n.sigs?.[name])) return true;
  }
  for (const m of doc.mates ?? []) for (const side of [m.a, m.b]) if (side.face && !frameFace(side.face) && !side.sig) return true;
  for (const d of doc.drawing?.dimensions ?? []) {
    const unsignedPoint = (p: { sig?: unknown; at?: string; ring?: { sig?: unknown }[]; second?: { sig?: unknown } }) => p.at === 'com' ? false : p.at === 'pcd' ? (p.ring ?? []).some(m => !m.sig) : p.at === 'virtual-sharp' && p.second ? !p.sig || !p.second.sig : !p.sig;
    if (d.kind === 'pcd' ? d.ring.some(m => !m.sig) : d.kind === 'arc-length' ? !d.arc.sig : d.kind === 'chamfer' ? !d.chamfer.sig || !d.adjacent.sig : d.kind === 'radial-thickness' || d.kind === 'circle-separation' ? !d.first.sig || !d.second.sig : d.kind === 'cylinder-diameter' ? !d.cylinder.sig : 'a' in d ? (d.kind === 'linear' ? unsignedPoint(d.a) || unsignedPoint(d.b) : !d.a.sig || !d.b.sig) : !d.sig) return true;
  }
  for (const target of doc.drawing?.datumTargets ?? []) if (target.point && target.point.endpoint !== undefined && !target.point.sig && target.point.was === undefined) return true;
  for (const ac of doc.drawing?.arcCenterlines ?? []) if (!ac.first.sig || !ac.second.sig) return true;
  for (const cmg of doc.drawing?.centerMarkGroups ?? []) if (cmg.members.some(m => !m.sig)) return true;
  for (const cl of doc.drawing?.bisectorCenterlines ?? []) if (!cl.first.sig || !cl.second.sig) return true;
  for (const vs of doc.drawing?.virtualSharps ?? []) if (!vs.first.sig || !vs.second.sig) return true;
  const unsignedDimPoint = (p: { sig?: unknown; at?: string; ring?: { sig?: unknown }[]; second?: { sig?: unknown } }) => p.at === 'com' ? false : p.at === 'pcd' ? (p.ring ?? []).some(m => !m.sig) : p.at === 'virtual-sharp' && p.second ? !p.sig || !p.second.sig : !p.sig;
  for (const og of doc.drawing?.ordinateGroups ?? []) {
    if (unsignedDimPoint(og.origin)) return true;
    if (og.members.some(m => unsignedDimPoint(m.point))) return true;
  }
  for (const bg of doc.drawing?.baselineGroups ?? []) {
    if (unsignedDimPoint(bg.origin)) return true;
    if (bg.members.some(m => unsignedDimPoint(m.point))) return true;
  }
  for (const ht of doc.drawing?.holeTables ?? []) {
    if (unsignedDimPoint(ht.origin)) return true;
    if (ht.members.some(m => !m.rim.sig)) return true;
  }
  for (const look of Object.values(doc.bodies ?? {})) if (look.faces && Object.keys(look.faces).some(f => !look.faceSigs?.[f])) return true;
  return false;
}

/**
 * A mate face as a signature: a plane's point and normal, a cylinder's axis point, direction (one way) and radius; a
 * sphere's centre and radius; a cone's apex, axis and half-angle; an edge's middle (a circle's centre), direction one
 * way and length or radius (O24 c).
 */
function mateSignature(f: MateFace): Signature {
  if (f.kind === 'plane') return { kind: 'plane', at: f.point, dir: f.normal, size: 0 };
  if (f.kind === 'sphere') return { kind: f.outer ? 'sphere' : 'socket', at: f.point, dir: null, size: 0, radius: f.radius };
  if (f.kind === 'curve') return { kind: f.closed ? 'curve-closed' : 'curve', at: f.point, dir: null, size: f.length };
  const a = f.axis, k = Math.abs(a[0]) > 1e-12 ? 0 : Math.abs(a[1]) > 1e-12 ? 1 : 2, s = a[k] < 0 ? -1 : 1, d: Vec3 = [a[0] * s, a[1] * s, a[2] * s];
  if (f.kind === 'slot') return { kind: f.slotKind === 'arc' ? 'slot-arc' : 'slot-straight', at: [(f.point[0] + f.end[0]) / 2, (f.point[1] + f.end[1]) / 2, (f.point[2] + f.end[2]) / 2], dir: d, size: f.length, radius: f.radius };
  if (f.kind === 'cone') return { kind: f.outer ? 'cone' : 'cone-seat', at: f.point, dir: f.axis, size: 0, radius: f.half };
  if (f.kind === 'line') return { kind: 'edge-line', at: [f.point[0] + a[0] * f.length / 2, f.point[1] + a[1] * f.length / 2, f.point[2] + a[2] * f.length / 2], dir: d, size: f.length };
  if (f.kind === 'circle') return { kind: 'edge-circle', at: f.point, dir: d, size: 0, radius: f.radius };
  return { kind: f.outer ? 'cylinder' : 'bore', at: f.point, dir: d, size: 0, radius: f.radius };
}

/** The evaluated body or bodies owning `ref`'s candidate geometry. */
function bodiesOf(ref: Ref, finals: readonly BodyResult[], parents: ReadonlyMap<string, BodyResult | undefined>): readonly BodyResult[] {
  return ref.drawingBodyKey !== undefined ? finals.filter(b => b.key === ref.drawingBodyKey)
    : ref.node === null ? finals
    : [ref.parent ? parents.get(parentKey(ref.node, ref.parent)) : undefined].filter((b): b is BodyResult => !!b);
}

/** The faces' (or edges') signatures a reference is matched among. */
function candidatesOf(ref: Ref, finals: readonly BodyResult[], parents: ReadonlyMap<string, BodyResult | undefined>, tables: Tables): Map<string, Signature> | null {
  if (ref.part !== undefined) {
    const t = tables(ref.part); if (!t) return null;
    const out = new Map<string, Signature>();
    for (const [name, f] of Object.entries(t)) if (!frameFace(name)) out.set(name, mateSignature(f));
    return out;
  }
  const bodies = bodiesOf(ref, finals, parents);
  if (!bodies.length) return ref.drawingBodyKey !== undefined ? new Map() : null;
  const out = new Map<string, Signature>();
  for (const b of bodies) { const s = signaturesOf(b, ref.nativeFace); for (const [n, sig] of ref.edge ? s.edges : s.faces) out.set(n, sig); }
  return out;
}

/**
 * Signatures for the references `doc` has none for, from what they were picked on: `bodies` (the part as it
 * stood when they were written; a feature's parent among them, as a new feature is added on a body) and the
 * parts' face tables (a mate).
 */
export function captureSignatures(doc: StudioDoc, bodies: readonly BodyResult[], tables: Tables = tablesFor(doc)): StudioDoc {
  // (Every commit passes here: the document is copied only when a reference lacks its signature.)
  if (!unsigned(doc)) return doc;
  const { doc: out, refs } = referencesOf(doc);
  let changed = false;
  for (const ref of refs) {
    if (ref.sig || ref.noteTarget) continue;
    // A legacy near-only target must remain unresolved, even when another reference needs capture.
    if (ref.datumTarget && (!ref.targetEndpoint || ref.rematched)) continue;
    const body = ref.parent ? bodies.find(b => b.key === bodyKeyFor(out.nodes, ref.parent!.node, ref.parent!.side)) : undefined;
    const sig = candidatesOf(ref, bodies, new Map(ref.node !== null && ref.parent ? [[parentKey(ref.node, ref.parent), body]] : []), tables)?.get(ref.name);
    if (sig) { ref.setSig(toSig(sig)); changed = true; }
  }
  return changed ? out : doc;
}

/** Each named feature's parent body as it stands (the document evaluated up to that feature). */
async function parentBodies(doc: StudioDoc, refs: readonly Ref[], evaluate: Evaluate): Promise<Map<string, BodyResult | undefined>> {
  const out = new Map<string, BodyResult | undefined>();
  for (const ref of refs) {
    if (ref.node === null || !ref.parent || out.has(parentKey(ref.node, ref.parent))) continue;
    const r = await rememberedEvaluate(evaluate)(prefixDoc(doc, ref.node));
    out.set(parentKey(ref.node, ref.parent), r?.ok ? r.bodies.find(b => b.key === bodyKeyFor(doc.nodes, ref.parent!.node, ref.parent!.side)) : undefined);
  }
  return out;
}

/**
 * Every signature taken again from the part as it now stands (after an accepted edit, its names already matched
 * against the document before it), except a reference still marked re-matched.
 */
export async function refreshSignatures(doc: StudioDoc, finals: readonly BodyResult[], evaluate: Evaluate, tables: Tables = tablesFor(doc)): Promise<StudioDoc> {
  const { doc: out, refs } = referencesOf(doc), live = refs.filter(r => !r.rematched && !r.datumTarget && !r.noteTarget);
  if (!live.length) return doc;
  const parents = await parentBodies(out, live, evaluate);
  for (const ref of live) { const sig = candidatesOf(ref, finals, parents, tables)?.get(ref.name); if (sig) ref.setSig(toSig(sig)); }
  return out;
}

/** A displaced variable-radius edge needs two exact endpoints with an unambiguous assignment. */
function fitsVaryingEndpoints(radii: readonly { at: Vec3 }[], edge: DisplayEdge): boolean {
  if (!edge.nativeLine || edge.names.length !== 1) return false;
  const nearer = ({ at }: { at: Vec3 }) => {
    const a = Math.hypot(at[0] - edge.a[0], at[1] - edge.a[1], at[2] - edge.a[2]);
    const b = Math.hypot(at[0] - edge.b[0], at[1] - edge.b[1], at[2] - edge.b[2]);
    const separation = 1e-9 * Math.max(1, a, b);
    return Math.abs(a - b) > separation ? Math.sign(a - b) : 0;
  };
  const first = nearer(radii[0]), second = nearer(radii[1]);
  return first !== 0 && first === -second;
}

/** Both semicircles have the same chord signature. Keep the authored half of a certified cap rim. */
function matchHalfRingFilletRim(node: ModelNode, ref: Ref, match: string, body: BodyResult | undefined): string | string[] {
  const sig = ref.sig, rims = body?.halfRingFilletRims;
  if (!ref.edge || !sig || sig.k !== 'curve' || sig.d || sig.r !== undefined || (sig.n ?? 1) !== 1
      || ref.rematched || ref.was !== undefined || node.kind !== 'fillet' || node.radii
      || node.section || typeof node.radius !== 'number' || !(node.radius > 0) || !rims) return match;
  const bothRims = node.edges.length > 1 && rims.every(rim => node.edges.some(edge => rim.edges.includes(edge)))
    && node.edges.every(edge => rims.some(rim => rim.edges.includes(edge)));
  if (node.edges.length !== 1 && !bothRims) return match;
  const rim = rims.find(candidate => candidate.edges.includes(ref.name));
  if (rim?.edges.includes(match) && roundVec3(rim.center, 1e-6).every((coordinate, axis) => coordinate === sig.p[axis])) return ref.name;
  // A proposal from another cap would make both authored targets refer to that end.
  return bothRims ? [match] : match;
}

export interface Verified { where: string; was: string; now: string }
/** A reference that cannot be told: several as near (`candidates`), or none alike (gone). */
export interface Problem { index: number; where: string; node: number | null; name: string; candidates: string[]; reason?: 'ambiguous-split-cap' | 'ambiguous-fillet-endpoints' }
/**
 * The stored references checked against their signatures (a document opened, no prior one to compare with):
 * those whose geometry is now named otherwise substituted and marked; those that cannot be told listed, and the
 * features holding them held (suppressed, `held` saying why) so the rest of the part builds.
 */
export async function verifyReferences(doc: StudioDoc, finals: readonly BodyResult[], evaluate: Evaluate, tables: Tables = tablesFor(doc),
  options?: { preserveAgentRematch?: boolean }): Promise<{ doc: StudioDoc; changes: Verified[]; problems: Problem[] }> {
  const { doc: out, refs } = referencesOf(doc);
  if (!refs.some(r => r.sig || r.datumTarget || r.noteTarget)) return { doc, changes: [], problems: [] };
  const memoEvaluate = rememberedEvaluate(evaluate);
  const fixedBossFillets = joinedBossFillets(doc);
  const parents = new Map<string, BodyResult | undefined>();
  const ensureParent = async (ref: Ref) => {
    if (ref.node === null || !ref.parent) return;
    const key = parentKey(ref.node, ref.parent);
    if (parents.has(key)) return;
    // Evaluate each feature's parent against the current `out` so holding an earlier feature lets later ones verify.
    const r = await memoEvaluate(prefixDoc(out, ref.node));
    parents.set(key, r?.ok ? r.bodies.find(b => b.key === bodyKeyFor(out.nodes, ref.parent!.node, ref.parent!.side)) : undefined);
  };
  const changes: Verified[] = [], problems: Problem[] = [];
  const checkSplitShellFace = splitShellFaceChecker();
  for (let index = 0; index < refs.length; index++) {
    const ref = refs[index];
    if (ref.datumTarget || ref.noteTarget) {
      const live = candidatesOf(ref, finals, parents, tables)?.get(ref.name);
      if (!ref.targetEndpoint || !ref.sig || ref.rematched || !live || !sameDatumTargetSourceSig(ref.sig, toSig(live)))
        problems.push({ index, where: ref.where, node: ref.node, name: ref.name, candidates: [] });
      continue;
    }
    if (!ref.sig) continue;
    await ensureParent(ref);
    const fixedBossEdge = ref.edge && ref.node !== null && fixedBossFillets.has(ref.node);
    const cands = candidatesOf(ref, finals, parents, tables) ?? (fixedBossEdge || ref.exactName ? new Map<string, Signature>() : null);
    if (!cands) continue;
    const splitCap = ref.nativeFace !== 'plane' && ref.node !== null && !ref.edge && isSplitCapFace(out.nodes, ref.name);
    const parent = splitCap && ref.parent ? parents.get(parentKey(ref.node!, ref.parent)) : undefined;
    const ambiguous = parent !== undefined && hasSplitShellCapAmbiguity(out.nodes, out.nodes[ref.node!], parent, ref.name);
    const node = ref.node === null ? undefined : out.nodes[ref.node];
    const authored = ref.was ?? ref.name;
    const splitOpening = checkSplitShellFace(out, node, authored);
    let m: string | string[];
    if (splitOpening !== undefined) {
      if (ref.name !== authored) {
        changes.push({ where: ref.where, was: ref.name, now: authored });
        ref.clear();
        ref.rename(authored, false);
        ref.name = authored;
      }
      m = splitOpening && cands.has(authored) ? authored : [];
    } else if (ref.exactName) {
      const live = cands.get(ref.name);
      const rotatedMode = node && rotatedPivotStockMode(out.nodes, node);
      if (rotatedMode && node?.kind === 'draft' && node.hingeEdge !== undefined && ref.node !== null) {
        const stock = parents.get(parentKey(ref.node, node.parent));
        m = live?.kind === ref.sig.k && stock && hasRotatedPivotBinding(stock, node.faces[0], node.hingeEdge, rotatedMode) ? ref.name : [];
      } else m = live && rankAlike(fromSig(ref.sig), new Map([[ref.name, live]]), ref.edge).length ? ref.name : [];
    } else if (fixedBossEdge) {
      // Side tags and the cap name still identify the same rim after a dimension changes its position.
      // Require one live native line with that exact name, and never rank a replacement for these rims.
      const live = ref.node !== null && ref.parent ? parents.get(parentKey(ref.node, ref.parent)) : undefined;
      const edges = live?.mesh.edges.filter(edge => edge.nativeLine && edge.names.length === 1 && edge.names[0] === ref.name);
      m = edges?.length === 1 ? ref.name : [];
    } else if (splitCap) {
      m = cands.has(ref.name) && !ambiguous ? ref.name : [];
    } else {
      // 1st priority: kernel B-Rep topology lineage (TNP v2); geometric signature matching is fallback.
      const refBodies = ref.part !== undefined ? [] : bodiesOf(ref, finals, parents);
      const lineageMatch = resolveVerifyViaLineage(refBodies, ref.name, fromSig(ref.sig), cands, ref.edge, matchSignature);
      m = lineageMatch !== null ? lineageMatch : matchSignature(fromSig(ref.sig), cands, ref.edge);
    }
    // The bounded wrap and offset use their original named faces.
    if ((node?.kind === 'cylindrical-wrap' || node?.kind === 'offset-face' || node?.kind === 'replace-face' || node?.kind === 'delete-face') && m !== ref.name) m = [];
    const finish = ref.edge && (node?.kind === 'fillet' || node?.kind === 'chamfer') ? node : undefined;
    if (finish && ref.node !== null && ref.parent && typeof m === 'string' && m !== ref.name && cands.has(ref.name))
      m = matchHalfRingFilletRim(finish, ref, m, parents.get(parentKey(ref.node, ref.parent)));
    const splitFinish = finish && (finish.parent.side === 'negative' || finish.parent.side === 'positive') &&
      ref.name.split('|').some(face => face.startsWith(featureId(out.nodes, finish.parent.node) + '.cut.') && isSplitCapFace(out.nodes, face));
    const varying = finish?.kind === 'fillet' && finish.edges.length === 1 && !finish.section &&
      finish.radii?.length === 2 && finish.radii.every(radius => radius.atEnd === true && typeof radius.radius === 'number')
      ? finish.radii : undefined;
    // A Constant Fillet with two to four distinct straight lines can have a retired
    // slot while its other authored lines stay valid, even before downstream features.
    // Do not rename that slot or lose explicit recovery on Open.
    const constantLineGroup = finish?.kind === 'fillet' &&
      finish.edges.length >= 2 && finish.edges.length <= 4 && new Set(finish.edges).size === finish.edges.length &&
      !finish.radii && finish.section === undefined &&
      finish.edges.every(edge => finish.sigs?.[edge]?.k === 'line' && finish.sigs[edge].n === undefined);
    const needsChoice = !options?.preserveAgentRematch && (ref.sig.n ?? 1) === 1 && finish &&
      (finish.kind === 'chamfer'
        ? finish.edges.every(edge => finish.sigs?.[edge] && (finish.sigs[edge].n ?? 1) === 1)
        : constantLineGroup || (finish.edges.length === 1 && !finish.section && (!finish.radii || varying !== undefined)));
    // Reopen a previously saved unconfirmed match as a decision on the authored edge.
    if (needsChoice && !finish.suppressed && ref.was && ref.was !== ref.name && m !== ref.was) {
      const authored = cands.get(ref.was);
      if (typeof m !== 'string' || authored === undefined || authored !== cands.get(m)) {
        const original = ref.was;
        ref.clear();
        ref.rename(original, false);
        ref.name = original;
        if (typeof m === 'string') m = [m];
      }
    }
    // A fractional station stays on its authored edge.
    if (finish?.kind === 'fillet' && finish.radii?.some(point => point.fraction !== undefined) && m !== ref.name) m = [];
    // These edges keep their authored name until the user chooses a different live edge.
    if (typeof m === 'string' && m !== ref.name && (node?.kind === 'band-surface' || node?.kind === 'blend-surface' || splitFinish || needsChoice)) {
      const live = cands.get(ref.name);
      if (!(live !== undefined && live === cands.get(m))) m = [m];
    }
    if (typeof m === 'string') {
      if (m !== ref.name) {
        // Keep an existing name of the same live display edge (or merged cylindrical face), not merely an equal signature.
        const live = cands.get(ref.name);
        if ((ref.edge || ref.cylinderFace) && live !== undefined && live === cands.get(m)) continue;
        changes.push({ where: ref.where, was: ref.name, now: m }); ref.rename(m, true);
      }
      continue;
    }
    let reason: Problem['reason'] = ambiguous ? 'ambiguous-split-cap' : undefined;
    if (needsChoice && varying && ref.node !== null && ref.parent && m.length) {
      const body = parents.get(parentKey(ref.node, ref.parent));
      const edges = body?.mesh.edges.filter(edge => fitsVaryingEndpoints(varying, edge)) ?? [];
      m = m.filter(name => edges.some(edge => edge.names[0] === name));
      if (!m.length) reason = 'ambiguous-fillet-endpoints';
    }
    problems.push({ index, where: ref.where, node: ref.node, name: ref.name, candidates: m, ...(reason ? { reason } : {}) });
    if (ref.node !== null) {
      const n = out.nodes[ref.node];
      const held = reason === 'ambiguous-fillet-endpoints' ? `Fillet endpoints cannot be matched for "${ref.name}"`
        : ambiguous ? `Split cap "${ref.name}" is ambiguous` : m.length ? `"${ref.name}" could be ${m.join(' or ')}` : `"${ref.name}" is gone`;
      if (!n.suppressed) out.nodes[ref.node] = { ...n, suppressed: true, held };
    }
  }
  return { doc: changes.length || problems.length ? prefixDoc(out, out.nodes.length) : doc, changes, problems };
}

// The user's say on a re-match (A1.3c): every marked reference, by its place in `referencesOf`'s list.
export interface Marked { index: number; where: string; node: number | null; edge: boolean; was: string; now: string }
/** The references marked re-matched (substituted by a match, not yet confirmed). */
export function markedReferences(doc: StudioDoc): Marked[] {
  return referencesOf(doc, true).refs.flatMap((r, index) => r.rematched ? [{ index, where: r.where, node: r.node, edge: r.edge, was: r.was ?? r.name, now: r.name }] : []);
}
/**
 * Reference `index` confirmed (as it is, or as `to`, another of its candidates): its mark gone, its signature
 * taken from that face (edge) as the part now stands, and its feature released if it was held for it.
 */
export async function confirmReference(doc: StudioDoc, index: number, finals: readonly BodyResult[], evaluate: Evaluate, to?: string, tables: Tables = tablesFor(doc), pending?: Problem): Promise<StudioDoc> {
  const { doc: out, refs } = referencesOf(doc), ref = refs[index];
  if (!ref || ref.datumTarget || ref.noteTarget) return doc;
  const parents = await parentBodies(out, [ref], evaluate), sig = candidatesOf(ref, finals, parents, tables)?.get(to ?? ref.name);
  // Stale or caller-supplied choices cannot cross the selected drawing body boundary.
  if (ref.drawingBodyKey !== undefined && !sig) return doc;
  if (to !== undefined && to !== ref.name) { ref.rename(to, false); ref.name = to; }
  ref.clear();
  if (sig) ref.setSig(toSig(sig));
  // The reference setter owns the current node object. Capture the signature before releasing a held copy.
  if (ref.node !== null && out.nodes[ref.node].held) {
    const n = { ...out.nodes[ref.node] };
    if (pending?.node === ref.node) {
      n.held = pending.candidates.length ? `"${pending.name}" could be ${pending.candidates.join(' or ')}` : `"${pending.name}" is gone`;
    } else {
      delete n.held;
      delete n.suppressed;
    }
    out.nodes[ref.node] = n;
  }
  return prefixDoc(out, out.nodes.length);
}
/** The faces (edges) reference `index` could be: those alike its stored signature, nearest first (at most `n`). */
export async function candidatesFor(doc: StudioDoc, index: number, finals: readonly BodyResult[], evaluate: Evaluate, n = 4, tables: Tables = tablesFor(doc)): Promise<string[]> {
  const { doc: out, refs } = referencesOf(doc), ref = refs[index];
  if (!ref?.sig || ref.datumTarget || ref.noteTarget) return [];
  const cands = candidatesOf(ref, finals, await parentBodies(out, [ref], evaluate), tables);
  return cands ? rankAlike(fromSig(ref.sig), cands, ref.edge).slice(0, n) : [];
}
