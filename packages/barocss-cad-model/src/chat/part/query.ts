// The v2 `query` group's part handlers (R3, moved verbatim from chat/tools.ts's runPartTool): reads of the part
// that change nothing.
import { measureBetween, measureItem, type MeasurePick } from '../../app/measure';
import { lookOf } from '../../app/bodies';
import { partBreps, rebuildFromScratch } from '../../engine/evaluate';
import { rebuildReport } from '../../team/rebuild';
import { datumToFace, datumWorld, readReferences } from '../references';
import { resolveEdge, resolveFace, resolveNames, type Resolved } from '../names';
import { factsOf } from '../observe';
import { draftAnalysis, interference, massProperties, section, wallThickness } from '../../analysis/analysis';
import { type FitLimits } from '@barocss/cad';
import { checkFit } from '@barocss/cad-parts';
import { fitLimits, FitError } from '@barocss/cad-parts';
import { cutListCsv } from '@barocss/cad-frames';
import { partCutList } from '../../app/cutList';
import { nestCutList } from '../../frames/nesting';
import { followedStale, staleText } from '../../frames/skeleton';
import { weldList } from '../../frames/welds';
import { beadAccounting } from '../../frames/beadAccounting';
import { type ChatState, type Evaluate, type ToolOutcome, type PartHandler, type CallOptions, v3, json, describeBodies, features, fail, strings } from '../toolKit';
import { r3Signed as r3 } from '../../util/round';
import { isObj } from '../../util/guards';
import { revisionOf } from '../../util/revision';
import { variabilityView } from '../variability';
import { featureId } from '../../doc/ids';
import { directInspectionRevision, visibleDirectGeometry } from '../sweepSource';
import { heldFinishRecovery } from './heldFinishRecovery';

/** D155: a fit's limits as a result shows them (each row's deviations, sizes, table and row, estimate and source). */
export const fitView = (l: FitLimits) => ({ kind: l.kind, clearanceMin: l.clearanceMin, clearanceMax: l.clearanceMax, estimate: l.estimate,
  hole: { class: l.hole.class, nominal: l.hole.nominal, upper: l.hole.upper, lower: l.hole.lower, min: l.hole.min, max: l.hole.max, table: l.hole.table, row: l.hole.row, estimate: l.hole.estimate, ...(l.hole.source ? { source: l.hole.source } : {}) },
  shaft: { class: l.shaft.class, nominal: l.shaft.nominal, upper: l.shaft.upper, lower: l.shaft.lower, min: l.shaft.min, max: l.shaft.max, table: l.shaft.table, row: l.shaft.row, estimate: l.shaft.estimate, ...(l.shaft.source ? { source: l.shaft.source } : {}) } });

async function getPartSummaryTool(state: ChatState, args: Record<string, unknown>, evaluate: Evaluate, { responseFormat }: CallOptions): Promise<ToolOutcome> {
  // Big parts (lofted figures) have hundreds of faces: list them for one body at a time, the rest by count.
  const only = typeof args.body === 'string' ? args.body : null;
  if (only && !state.bodies.some(b => b.key === only)) return fail(state, `No body "${only}"; bodies: ${state.bodies.map(b => b.key).join(', ') || 'none'}.`);
  const pageSize = 60;
  const many = state.bodies.reduce((n, b) => n + b.mesh.faces.length + b.mesh.edges.length, 0) > 160, page = Math.max(1, Math.floor(Number(args.page) || 1));
  const list = describeBodies(state.doc, state.bodies, false).map((b, i) => responseFormat !== 'concise' && (only === b.key || (!only && (!many || responseFormat === 'detailed'))) ? describeBodies(state.doc, [state.bodies[i]], true, pageSize, page)[0] : b);
  const stale = followedStale(state.doc);
  const { curves, surfaces } = await visibleDirectGeometry(state.doc.direct);
  const recovery = responseFormat !== 'concise' && await heldFinishRecovery(state, evaluate, only, page, pageSize);
  const rawFeatures = features(state.doc);
  const fullFeatures = responseFormat === 'concise'
    ? null
    : rawFeatures.map(f => ({
        index: f.index, label: f.label,
        ...(f.node.kind === 'sketch' ? { id: featureId(state.doc.nodes, f.index) } : {}),
        node: f.node.kind === 'sketch' ? { kind: 'sketch', profile: f.node.profile } : f.node,
      }));
  const compactLargeFeatures = responseFormat !== 'detailed' && responseFormat !== 'concise' && (
    rawFeatures.length > 60 || (fullFeatures !== null && json(fullFeatures).length > 16_000)
  );
  const tailOnlyFeatures = responseFormat !== 'detailed' && rawFeatures.length > 150;
  const featureCounts = tailOnlyFeatures
    ? rawFeatures.reduce<Record<string, number>>((acc, f) => {
        acc[f.node.kind] = (acc[f.node.kind] ?? 0) + 1;
        return acc;
      }, {})
    : null;
  const compactFeatures = responseFormat === 'concise' || compactLargeFeatures || tailOnlyFeatures
    ? (tailOnlyFeatures ? rawFeatures.slice(-40) : rawFeatures).map(f => ({
        index: f.index, label: f.label, kind: f.node.kind,
        ...(f.node.kind === 'sketch' ? { id: featureId(state.doc.nodes, f.index) } : {}),
      }))
    : fullFeatures!;
  const notes: string[] = [];
  if (many && !only) notes.push('Faces and edges are listed per body: call again with {"body": key}.');
  if (tailOnlyFeatures) {
    notes.push(`Showing last ${compactFeatures.length} of ${rawFeatures.length} features (counts in feature_counts) to stay within tool output limits: call query.edit_fields {"index": i} or pass response_format: "detailed".`);
  } else if (compactLargeFeatures) {
    notes.push('Raw feature nodes omitted to stay within tool output limits: call query.edit_fields {"index": i} or pass response_format: "detailed".');
  }
  const body = { feature_count: state.doc.nodes.length, facts: factsOf(state.doc, state.bodies), parameters: state.doc.parameters,
    ...(featureCounts ? { feature_counts: featureCounts } : {}),
    features: compactFeatures,
    ...(recovery ? { held_finish_recovery: recovery } : {}),
    ...(curves.length ? { direct_curves: curves } : {}),
    ...(surfaces.length ? { direct_surfaces: surfaces } : {}),
    ...(!state.partOf && (curves.length || surfaces.length) ? { direct_revision: directInspectionRevision(state.doc) } : {}),
    bodies: list, ...(notes.length ? { note: notes.join(' ') } : {}),
    // (FRf2, O125: frames following a placed part's sketch that changed since linked — current geometry, to relink.)
    ...(stale.length ? { followed_changed: stale.map(x => ({ frame: x.frame, part: x.part, sketch: x.sketch, was: x.was, now: x.now, message: staleText(x) })) } : {}),
    // (O11: the assembly's inputs, its variants and the active one — the master is what the tools edit.)
    ...(state.doc.variability ? { variability: variabilityView(state.doc.variability) } : {}) };
  return { state, content: json(body), isError: false, changed: false, summary: `${state.doc.nodes.length} features, ${state.bodies.length} bod${state.bodies.length === 1 ? 'y' : 'ies'}` };
}
async function measureTool(state: ChatState, args: Record<string, unknown>): Promise<ToolOutcome> {
  // (A datum against a face, A6.3: "a" a datum id, "b" a face of the part.)
  if (typeof args.a === 'string' && /^D\d+$/.test(args.a)) {
    const set = readReferences(state.doc.references), d0 = set.datums.find(x => x.id === args.a);
    if (!d0) return fail(state, `No datum ${args.a}; datums: ${set.datums.map(x => x.id).join(', ') || 'none'}.`);
    const r = args.b === undefined ? 'measure takes the datum and a face of the part ("b")' : resolveFace(state.doc.nodes, state.bodies, args.b);
    if (typeof r === 'string') return fail(state, r);
    if (r.length !== 1) return fail(state, `${JSON.stringify(args.b)} is ${r.length} faces; measure takes one.`);
    const f = resolveNames(state.bodies, { faces: [r[0]] }).selection.faces[0];
    if (!f) return fail(state, `No face ${r[0]} on the part.`);
    const m = datumToFace(datumWorld(set, d0), state.bodies[f.body].mesh, f.face);
    return { state, content: json({ label: `${args.a} to ${r[0]}`, distance: Number(m.distance.toPrecision(12)), ...(m.angle !== null ? { angle: Number(m.angle.toPrecision(9)) } : {}), what: m.what }), isError: false, changed: false, summary: `${args.a} to ${r[0]}` };
  }
  const names: string[] = [], resolved: Resolved[] = [];
  for (const s of [args.a ?? '', ...(args.b === undefined ? [] : [args.b])]) {
    const r = isObj(s) && 'between' in s ? resolveEdge(state.doc.nodes, state.bodies, s) : resolveFace(state.doc.nodes, state.bodies, typeof s === 'string' || isObj(s) ? s : String(s));
    if (typeof r === 'string') return fail(state, r);
    if (r.length !== 1) return fail(state, `${JSON.stringify(s)} is ${r.length} faces; measure takes one.`);
    names.push(r[0]); if (typeof s !== 'string') resolved.push({ selector: s, names: r });
  }
  const picks: { body: number; pick: MeasurePick }[] = [];
  for (const n of names) {
    const { selection } = resolveNames(state.bodies, { faces: [n] });
    const e = selection.faces[0] ? null : resolveNames(state.bodies, { edges: [n] }).selection.edges[0];
    const f = selection.faces[0];
    if (f) picks.push({ body: f.body, pick: { body: f.body, face: f.face } });
    else if (e) picks.push({ body: e.body, pick: { body: e.body, edge: e.edge } });
    else return fail(state, `No face or edge named "${n}".`);
  }
  const mesh = (i: number) => state.bodies[picks[i].body].mesh;
  const out = picks.length === 1 ? measureItem(mesh(0), picks[0].pick) : (() => {
    const m = measureBetween(mesh(0), picks[0].pick, mesh(1), picks[1].pick);
    return { distance: r3(m.distance), from: v3(m.a), to: v3(m.b), ...(m.angle === undefined ? {} : { angle: r3(m.angle) }), ...(m.normalDistance === undefined ? {} : { normalDistance: r3(m.normalDistance) }) };
  })();
  return { state, content: json(resolved.length ? { ...out, resolved } : out), isError: false, changed: false, summary: json(out) };
}
async function weldListTool(state: ChatState): Promise<ToolOutcome> {
  // (FRd1, O118: read only — each joint, its seam from the geometry and its weld, the person's or the rule's.)
  const w = weldList(state.doc, state.bodies);
  if (!w.joints.length && !w.orphaned.length) return fail(state, 'The part has no weld joints: frame members meeting at a corner, a butt or a face.');
  return { state, content: json({ joints: w.joints.map((j, k) => ({ label: `W${k + 1}`, ...j })), totals: w.totals, orphaned: w.orphaned, notes: w.notes }), isError: false, changed: false, summary: `${w.totals.count} welds, ${w.totals.seamLength} mm of seam` };
}
async function fitClearanceTool(state: ChatState, args: Record<string, unknown>): Promise<ToolOutcome> {
  // (D155: a hole and a shaft — two faces with their classes, or two classes at a size — their limits from the user's
  // tables and, for faces, the pair at MMC and LMC by the kernel's checkFit. Read only; a class with no row says what to load.)
  const tables = state.doc.fits?.tables ?? [];
  try {
    if (typeof args.hole === 'string' && typeof args.shaft === 'string') {
      const classOfFace = (f: string) => state.doc.fits?.faces?.find(x => x.face === f || x.face === f.replace(/#\d+$/, ''))?.class;
      const hc = typeof args.hole_class === 'string' ? args.hole_class : classOfFace(args.hole), sc = typeof args.shaft_class === 'string' ? args.shaft_class : classOfFace(args.shaft);
      if (!hc || !sc) return fail(state, `[FIT_FACE] ${!hc ? args.hole : args.shaft} carries no tolerance class: give hole_class / shaft_class, or set the face's class first.`);
      const breps = partBreps(state.doc), find = (name: string) => { for (const b of breps) { const f = b.brep.faces.find(x => x.name === name) ?? b.brep.faces.find(x => x.name?.replace(/#\d+$/, '') === name); if (f) return { brep: b.brep, face: f.id }; } return null; };
      const h = find(args.hole), sh = find(args.shaft);
      if (!h || !sh) return fail(state, `[FIT_FACE] no face ${!h ? args.hole : args.shaft} on the part (names from query.summary).`);
      const c = checkFit(tables, { ...h, class: hc }, { ...sh, class: sc });
      return { state, content: json({ ...fitView(c.limits), offset: c.offset, length: c.length, margin: c.margin, mmc: c.mmc, lmc: c.lmc, contradicted: c.contradicted, message: c.message }), isError: false, changed: false, summary: `${hc}/${sc}: ${c.limits.kind}, ${c.limits.clearanceMin} … ${c.limits.clearanceMax} mm` };
    }
    if (typeof args.hole_class === 'string' && typeof args.shaft_class === 'string' && typeof args.size === 'number') {
      const l = fitLimits(tables, args.hole_class, args.shaft_class, args.size);
      return { state, content: json(fitView(l)), isError: false, changed: false, summary: `${args.hole_class}/${args.shaft_class} at Ø${args.size}: ${l.kind}` };
    }
    return fail(state, 'Give hole and shaft (faces; their classes, or hole_class and shaft_class), or hole_class, shaft_class and size (mm).');
  } catch (e) { if (e instanceof FitError) return fail(state, e.message); throw e; }
}
async function massPropertiesTool(state: ChatState, args: Record<string, unknown>): Promise<ToolOutcome> {
  const { areaPrecision, expectedRevision, expectedDirectRevision } = args;
  const fullArea = areaPrecision === 'full';
  if (areaPrecision !== undefined && !fullArea)
    return fail(state, 'Set areaPrecision to full or leave it out for the compact reply.', { code: 'MASS_INPUT' });
  let revision: string | undefined, directRevision: string | undefined;
  if (fullArea || expectedRevision !== undefined) {
    if (typeof expectedRevision !== 'string' || !/^[a-f0-9]{16}$/.test(expectedRevision))
      return fail(state, 'Use the current expectedRevision from query.rebuild for the same part.', { code: 'MASS_INPUT' });
    revision = revisionOf(state.doc);
    if (revision !== expectedRevision)
      return fail(state, 'The part changed since the requested revision. Read the current part again.', { code: 'MASS_STALE', revision, expectedRevision });
  }
  // Some Model features depend on live Direct curves, which the Model revision excludes.
  if (expectedDirectRevision !== undefined || (fullArea && state.doc.direct?.objects.length)) {
    if (typeof expectedDirectRevision !== 'string' || !/^[a-f0-9]{64}$/.test(expectedDirectRevision))
      return fail(state, 'For a part with Direct geometry, pass expectedDirectRevision from query.summary in the base part scope.', { code: 'MASS_INPUT' });
    directRevision = directInspectionRevision(state.doc);
    if (directRevision !== expectedDirectRevision)
      return fail(state, 'The Direct geometry changed. Read the current part again.', { code: 'MASS_STALE', direct_revision: directRevision, expectedDirectRevision });
  }
  const keys = strings(args.bodies), shown = keys.length ? state.bodies.filter(b => keys.includes(b.key)) : state.bodies;
  if (keys.length && shown.length !== keys.length) return fail(state, `No body ${keys.filter(k => !state.bodies.some(b => b.key === k)).join(', ')} (bodies: ${state.bodies.map(b => b.key).join(', ')}).`);
  const out = massProperties(state.doc, shown, fullArea ? 'full' : 'compact');
  const accounting = beadAccounting(state.doc, state.bodies);
  const note = out.some(b => b.unresolved_material !== undefined || b.material_invalid)
    ? 'An unset or unresolved material uses an aluminium estimate. Set the material before using its mass.'
    : out.some(b => b.assumed) ? 'a body without a material is taken as aluminium: set its material before using its mass' : undefined;
  return { state, content: json({ bodies: out, ...(revision ? { revision } : {}), ...(directRevision ? { direct_revision: directRevision } : {}),
    ...(accounting ? { beadAccounting: accounting } : {}), ...(note ? { note } : {}) }), isError: false, changed: false, summary: `${accounting && !accounting.complete ? 'incomplete welded-part accounting; ' : ''}mass of ${out.length} reported bodies` };
}
/** O10: the part built from nothing, each feature timed (the studio's Rebuild panel shows the last evaluation instead). */
async function rebuildReportTool(state: ChatState): Promise<ToolOutcome> {
  const report = rebuildReport(state.doc, rebuildFromScratch(state.doc, 0), { basis: 'from scratch' });
  if (!report) return fail(state, 'The part does not evaluate, so it has no rebuild to report.');
  return { state, content: json(report), isError: false, changed: false, summary: `${report.built} features built in ${(report.builtTime * 1000).toFixed(1)} ms (${(report.evaluationTime * 1000).toFixed(0)} ms in all)${report.loops.length ? `; ${report.loops.length} mate loop${report.loops.length === 1 ? '' : 's'}` : ''}` };
}
async function interferenceTool(state: ChatState, args: Record<string, unknown>, evaluate: Evaluate): Promise<ToolOutcome> {
  const out = await interference(state.doc, state.bodies, evaluate, strings(args.bodies));
  return { state, content: json({ pairs: out, note: 'overlap by the kernel; clearance on the display mesh (to its chord error on curved faces)' }), isError: false, changed: false, summary: `${out.length} pairs` };
}
async function sectionTool(state: ChatState, args: Record<string, unknown>, evaluate: Evaluate): Promise<ToolOutcome> {
  const axis = String(args.axis), at = Number(args.at);
  if (!['x', 'y', 'z'].includes(axis) || !Number.isFinite(at)) return fail(state, 'A section takes an axis (x, y or z) and where along it (at, mm).');
  const out = await section(state.doc, state.bodies, evaluate, axis as 'x' | 'y' | 'z', at);
  if (typeof out === 'string') return fail(state, out);
  return { state, content: json({ axis, at, cut: out }), isError: false, changed: false, summary: `section ${axis} = ${at}` };
}

type AxisDir = '-z' | '+z' | '-x' | '+x' | '-y' | '+y';
const AXIS_DIRS: Readonly<Record<AxisDir, readonly [number, number, number]>> = {
  '-z': [0, 0, -1], '+z': [0, 0, 1],
  '-x': [-1, 0, 0], '+x': [1, 0, 0],
  '-y': [0, -1, 0], '+y': [0, 1, 0],
};

function parseProbeDir(raw: unknown): { dir: [number, number, number]; axisDir?: AxisDir } | { error: string } {
  if (raw === undefined) return { dir: [0, 0, -1], axisDir: '-z' };
  if (typeof raw === 'string') {
    const key = raw.trim().toLowerCase() as AxisDir;
    const preset = AXIS_DIRS[key];
    if (preset) return { dir: [preset[0], preset[1], preset[2]], axisDir: key };
    return { error: `dir must be "-z", "+z", "-x", "+x", "-y", "+y", or [dx, dy, dz] (got "${raw}").` };
  }
  if (Array.isArray(raw) && raw.length === 3 && raw.every(v => typeof v === 'number' && Number.isFinite(v))) {
    const [dx, dy, dz] = raw as [number, number, number];
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-12) return { error: 'dir vector must be non-zero.' };
    return { dir: [dx / len, dy / len, dz / len] };
  }
  return { error: 'dir must be "-z", "+z", "-x", "+x", "-y", "+y", or [dx, dy, dz].' };
}

function rayHitsAabb(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  min: readonly [number, number, number], max: readonly [number, number, number],
): boolean {
  let tmin = 0, tmax = Infinity;
  const axes: readonly [number, number, number, number][] = [
    [ox, dx, min[0] - 1e-4, max[0] + 1e-4],
    [oy, dy, min[1] - 1e-4, max[1] + 1e-4],
    [oz, dz, min[2] - 1e-4, max[2] + 1e-4],
  ];
  for (const [o, d, lo, hi] of axes) {
    if (Math.abs(d) < 1e-12) {
      if (o < lo || o > hi) return false;
    } else {
      let t1 = (lo - o) / d, t2 = (hi - o) / d;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      if (t1 > tmin) tmin = t1;
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) return false;
    }
  }
  return tmax >= 0;
}

interface ProbeHit {
  body: string;
  name?: string;
  face?: string;
  point: [number, number, number];
  normal: [number, number, number];
  distance: number;
}

async function probeSurfaceTool(state: ChatState, args: Record<string, unknown>): Promise<ToolOutcome> {
  const keys = strings(args.bodies);
  const candidates = keys.length
    ? state.bodies.filter(b => keys.includes(b.key))
    : state.bodies.filter(b => !lookOf(state.doc, b).hidden);
  if (keys.length && candidates.length !== keys.length) {
    const missing = keys.filter(k => !state.bodies.some(b => b.key === k));
    return fail(state, `No body ${missing.join(', ')} (bodies: ${state.bodies.map(b => b.key).join(', ') || 'none'}).`);
  }
  if (!candidates.length) return fail(state, 'No visible bodies to probe.');

  let rawPoints: unknown[];
  if (Array.isArray(args.points)) {
    rawPoints = args.points;
  } else if (args.x !== undefined || args.y !== undefined || args.z !== undefined) {
    rawPoints = [{ x: args.x, y: args.y, z: args.z, dir: args.dir }];
  } else {
    return fail(state, 'Pass points: [{x?, y?, z?, dir?}] or single-ray x/y/z/dir.');
  }
  if (rawPoints.length < 1 || rawPoints.length > 64) {
    return fail(state, 'probe_surface accepts between 1 and 64 rays per call.');
  }

  // Overall bounds across candidate bodies for auto-placing omitted ray-axis origin coordinate
  const minB: [number, number, number] = [Infinity, Infinity, Infinity];
  const maxB: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const b of candidates) {
    for (let k = 0; k < 3; k++) {
      if (b.mesh.bounds.min[k] < minB[k]) minB[k] = b.mesh.bounds.min[k];
      if (b.mesh.bounds.max[k] > maxB[k]) maxB[k] = b.mesh.bounds.max[k];
    }
  }
  const margin = 100;
  const returnAll = args.all === true;
  const results: Record<string, unknown>[] = [];
  let hitCount = 0;

  for (let pi = 0; pi < rawPoints.length; pi++) {
    const item = rawPoints[pi];
    if (!isObj(item)) return fail(state, `points[${pi}] must be an object {x?, y?, z?, dir?}.`);
    const parsedDir = parseProbeDir(item.dir);
    if ('error' in parsedDir) return fail(state, `points[${pi}]: ${parsedDir.error}`);
    const { dir, axisDir } = parsedDir;
    const readCoord = (v: unknown, axisIdx: 0 | 1 | 2): number | { error: string } => {
      if (typeof v === 'number' && Number.isFinite(v)) return v;
      if (v === undefined && axisDir) {
        if (axisIdx === 2 && axisDir === '-z') return maxB[2] + margin;
        if (axisIdx === 2 && axisDir === '+z') return minB[2] - margin;
        if (axisIdx === 0 && axisDir === '-x') return maxB[0] + margin;
        if (axisIdx === 0 && axisDir === '+x') return minB[0] - margin;
        if (axisIdx === 1 && axisDir === '-y') return maxB[1] + margin;
        if (axisIdx === 1 && axisDir === '+y') return minB[1] - margin;
      }
      return { error: `missing numeric coordinate "${['x', 'y', 'z'][axisIdx]}"` };
    };
    const ox = readCoord(item.x, 0), oy = readCoord(item.y, 1), oz = readCoord(item.z, 2);
    if (isObj(ox)) return fail(state, `points[${pi}]: ${ox.error}`);
    if (isObj(oy)) return fail(state, `points[${pi}]: ${oy.error}`);
    if (isObj(oz)) return fail(state, `points[${pi}]: ${oz.error}`);
    const [dx, dy, dz] = dir;

    const hits: ProbeHit[] = [];
    for (const b of candidates) {
      const m = b.mesh;
      if (!rayHitsAabb(ox, oy, oz, dx, dy, dz, m.bounds.min, m.bounds.max)) continue;
      const P = m.positions, N = m.normals, idx = m.indices, fov = m.faceOfVertex;
      const ownName = lookOf(state.doc, b).name;
      for (let t = 0; t < idx.length; t += 3) {
        const i0 = idx[t], i1 = idx[t + 1], i2 = idx[t + 2];
        const v0x = P[i0 * 3], v0y = P[i0 * 3 + 1], v0z = P[i0 * 3 + 2];
        const e1x = P[i1 * 3] - v0x, e1y = P[i1 * 3 + 1] - v0y, e1z = P[i1 * 3 + 2] - v0z;
        const e2x = P[i2 * 3] - v0x, e2y = P[i2 * 3 + 1] - v0y, e2z = P[i2 * 3 + 2] - v0z;
        // Möller–Trumbore ray-triangle intersection
        const px = dy * e2z - dz * e2y;
        const py = dz * e2x - dx * e2z;
        const pz = dx * e2y - dy * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (Math.abs(det) < 1e-12) continue;
        const invDet = 1 / det;
        const sx = ox - v0x, sy = oy - v0y, sz = oz - v0z;
        const u = (sx * px + sy * py + sz * pz) * invDet;
        if (u < -1e-6 || u > 1 + 1e-6) continue;
        const qx = sy * e1z - sz * e1y;
        const qy = sz * e1x - sx * e1z;
        const qz = sx * e1y - sy * e1x;
        const v = (dx * qx + dy * qy + dz * qz) * invDet;
        if (v < -1e-6 || u + v > 1 + 1e-6) continue;
        const dist = (e2x * qx + e2y * qy + e2z * qz) * invDet;
        if (dist < -1e-6) continue;
        const clampedDist = Math.max(0, dist);
        const w = 1 - u - v;
        let nx = w * N[i0 * 3] + u * N[i1 * 3] + v * N[i2 * 3];
        let ny = w * N[i0 * 3 + 1] + u * N[i1 * 3 + 1] + v * N[i2 * 3 + 1];
        let nz = w * N[i0 * 3 + 2] + u * N[i1 * 3 + 2] + v * N[i2 * 3 + 2];
        const nLen = Math.hypot(nx, ny, nz);
        if (nLen > 1e-9) { nx /= nLen; ny /= nLen; nz /= nLen; }
        else {
          const cx = e1y * e2z - e1z * e2y, cy = e1z * e2x - e1x * e2z, cz = e1x * e2y - e1y * e2x;
          const cLen = Math.hypot(cx, cy, cz) || 1;
          nx = cx / cLen; ny = cy / cLen; nz = cz / cLen;
        }
        const fIdx = Math.round(fov[i0]);
        const faceName = m.faces[fIdx]?.name?.split('+')[0];
        hits.push({
          body: b.key,
          ...(ownName ? { name: ownName } : {}),
          ...(faceName ? { face: faceName } : {}),
          point: [r3(ox + dx * clampedDist), r3(oy + dy * clampedDist), r3(oz + dz * clampedDist)],
          normal: [r3(nx), r3(ny), r3(nz)],
          distance: r3(clampedDist),
        });
      }
    }

    hits.sort((a, b) => a.distance - b.distance);
    // Deduplicate shared-edge double hits on the same body within 1e-3 mm
    const deduped: ProbeHit[] = [];
    for (const h of hits) {
      const prev = deduped[deduped.length - 1];
      if (prev && prev.body === h.body && Math.abs(prev.distance - h.distance) < 1e-3) continue;
      deduped.push(h);
    }
    const nearest = deduped[0] ?? null;
    if (nearest) hitCount++;
    results.push({
      query: { origin: [r3(ox), r3(oy), r3(oz)], dir: [r3(dx), r3(dy), r3(dz)] },
      hit: nearest,
      ...(returnAll ? { all_hits: deduped } : {}),
    });
  }

  return {
    state,
    content: json({ results, note: 'Exact raycast on the evaluated display mesh (good to chord tolerance on curved faces).' }),
    isError: false,
    changed: false,
    summary: `probed ${results.length} ray${results.length === 1 ? '' : 's'} (${hitCount} hit${hitCount === 1 ? '' : 's'})`,
  };
}
async function wallThicknessOrDraft(name: string, state: ChatState, args: Record<string, unknown>): Promise<ToolOutcome> {
  const b = state.bodies.find(x => x.key === String(args.body)) ?? (state.bodies.length === 1 && args.body === undefined ? state.bodies[0] : undefined);
  if (!b) return fail(state, `Which body? ${state.bodies.map(x => x.key).join(', ')}`);
  if (name === 'wall_thickness') {
    const out = wallThickness(b, args.below === undefined ? undefined : Number(args.below));
    return { state, content: json({ ...out, note: 'on the display mesh: good to its chord error on curved walls' }), isError: false, changed: false, summary: `wall of ${b.key}` };
  }
  const pull = Array.isArray(args.pull) && args.pull.length === 3 ? args.pull.map(Number) as [number, number, number] : [0, 0, 1] as [number, number, number];
  const out = draftAnalysis(state.doc, b, pull, args.draftMin === undefined ? 1 : Number(args.draftMin));
  return { state, content: json(out), isError: false, changed: false, summary: `draft of ${b.key}` };
}
const wallThicknessTool = (state: ChatState, args: Record<string, unknown>) => wallThicknessOrDraft('wall_thickness', state, args);
const draftTool = (state: ChatState, args: Record<string, unknown>) => wallThicknessOrDraft('draft', state, args);
async function cutListTool(state: ChatState, args: Record<string, unknown>): Promise<ToolOutcome> {
  // (FR4a, D127: read only; the bodies' own materials, else the part's default.)
  const list = partCutList(state.doc, state.bodies);
  if (!list) return fail(state, 'The part has no frame members: make a frame (add_features kind "frame") or a structural member first.');
  // (FRb, O116: with stock lengths loaded, the pieces nested into them; else the result says how to load them.)
  const rows = list.rows.map(r => ({ ...r, names: r.pieces.map(k => list.names[k] ?? k) })), nest = nestCutList(state.doc, list);
  const nesting = nest.ok ? nest.nesting : { error: `[${nest.code}] ${nest.message}` };
  return {
    state,
    content: json({
      rows,
      totals: list.totals,
      ...(list.plates?.length ? { plates: list.plates } : {}),
      ...(list.weldBeads?.length ? { weldBeads: list.weldBeads } : {}),
      ...(list.summary ? { summary: list.summary } : {}),
      densities: 'estimates (the materials library\'s)',
      nesting,
      ...(args.csv === true ? { csv: cutListCsv(list) } : {}),
    }),
    isError: false,
    changed: false,
    summary: `${list.totals.quantity} pieces in ${list.rows.length} rows${nest.ok ? `; ${nest.nesting.totals.bars} bars, ${nest.nesting.totals.waste} mm waste` : ''}`,
  };
}

/** The query group's handlers, by v1 tool name (R3). */
export const QUERY_HANDLERS: Readonly<Record<string, PartHandler>> = { get_part_summary: getPartSummaryTool, measure: measureTool, weld_list: weldListTool, fit_clearance: fitClearanceTool, mass_properties: massPropertiesTool, rebuild_report: rebuildReportTool, interference: interferenceTool, section: sectionTool, probe_surface: probeSurfaceTool, wall_thickness: wallThicknessTool, draft: draftTool, cut_list: cutListTool };
