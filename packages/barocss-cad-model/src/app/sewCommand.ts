import type { RawNurbsSurface } from '@barocss/cad/api';
import type { Command, Ctx, Field, Values } from './commands';

const OK = { ok: true as const };
const SEW_FIELDS: readonly Field[] = [{ key: 'tol', label: SEW_TOLERANCE_LABEL, kind: 'mm', min: 0, max: 1 }];
const SEW_DEFAULTS: Values = { tol: 0 };
import { withNode } from '../doc/graph';
import { partBreps, type BodyResult } from '../engine/evaluate';
import { SEW_TOLERANCE_LABEL, sewNode, sewSnapshot, type SewSnapshot } from '../engine/sew';
import { selectedBodies } from './bodyRef';

function selectedSheetBodies(ctx: Ctx): BodyResult[] {
  const sheets: BodyResult[] = [];
  for (const bi of selectedBodies(ctx.selection)) {
    const body = ctx.bodies[bi];
    if (body?.topology?.kind === 'sheet') sheets.push(body);
  }
  return sheets;
}

function planarQuadSurfaceOf(
  brep: ReturnType<typeof partBreps>[number]['brep'],
  face: ReturnType<typeof partBreps>[number]['brep']['faces'][number],
): RawNurbsSurface | null {
  if (face.analytic?.kind !== 'plane' || face.loops.length !== 1) return null;
  const loop = brep.loops.find(l => l.id === face.loops[0]);
  if (!loop || loop.coedges.length !== 4) return null;
  const coedgeById = new Map(brep.coedges.map(c => [c.id, c]));
  const edgeById = new Map(brep.edges.map(e => [e.id, e]));
  const pts: [number, number, number][] = [];
  for (const cid of loop.coedges) {
    const coedge = coedgeById.get(cid);
    const edge = coedge && edgeById.get(coedge.edge);
    if (!coedge || !edge) return null;
    if (edge.curve.degree !== 1 || edge.curve.controlPoints.length !== 2) return null;
    const p = coedge.sense === 'forward' ? edge.curve.controlPoints[0] : edge.curve.controlPoints[1];
    pts.push([p[0], p[1], p[2]]);
  }
  const [p0, p1, p2, p3] = pts;
  return {
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [[p0, p3], [p1, p2]],
    weights: [[1, 1], [1, 1]],
  };
}

function sheetSewSnapshot(ctx: Ctx): SewSnapshot | null {
  if (ctx.sewSnapshot || ctx.direct?.length) return null;
  const picked = selectedBodies(ctx.selection);
  if (picked.length < 2) return null;
  const sheets = selectedSheetBodies(ctx);
  if (sheets.length !== picked.length) return null;

  let breps: { key: string; brep: ReturnType<typeof partBreps>[number]['brep'] }[];
  try {
    breps = partBreps(ctx.doc);
  } catch {
    return null;
  }
  const byKey = new Map(breps.map(entry => [entry.key, entry.brep]));
  const surfaces: RawNurbsSurface[] = [];
  const names: string[] = [];

  for (const sheet of sheets) {
    const brep = byKey.get(sheet.key);
    if (!brep || !brep.faces.length) return null;
    const multi = brep.faces.length > 1;
    for (let fi = 0; fi < brep.faces.length; fi++) {
      const face = brep.faces[fi];
      const planarQuad = planarQuadSurfaceOf(brep, face);
      if (planarQuad) {
        surfaces.push(planarQuad);
        names.push(multi ? `${sheet.key} · ${face.name ?? face.id}` : sheet.key);
        continue;
      }
      const s = face.surface;
      if (s.kind !== 'surface') return null;
      surfaces.push({
        degreeU: s.degreeU,
        degreeV: s.degreeV,
        knotsU: s.knotsU,
        knotsV: s.knotsV,
        controlPoints: s.controlPoints,
        weights: s.weights,
      });
      names.push(multi ? `${sheet.key} · ${face.name ?? face.id}` : sheet.key);
    }
  }
  if (surfaces.length < 2 || surfaces.length > 64) return null;
  return { surfaces, names };
}

function resolveSewSnapshot(ctx: Ctx): SewSnapshot {
  const fromSheets = sheetSewSnapshot(ctx);
  if (fromSheets) return sewSnapshot({ doc: ctx.doc, sewSnapshot: fromSheets });
  return sewSnapshot(ctx);
}

export const sewCommand: Command = {
  id: 'sew', label: 'Sew', icon: 'cad-shell', group: 'create', keywords: 'surfaces join solid snapshot',
  hint: 'Stitch two or more touching open surfaces into a single joined body or solid',
  available(ctx) {
    try { resolveSewSnapshot(ctx); return OK; }
    catch (error) {
      if (!ctx.direct?.length && !ctx.sewSnapshot) {
        return { ok: false, reason: 'Select 2 to 64 open surface bodies (Shift-click to add) to sew into a closed solid.' };
      }
      return { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
  },
  fields: () => SEW_FIELDS,
  defaults: () => SEW_DEFAULTS,
  steps: ctx => [{ label: 'Copied sources', text: resolveSewSnapshot(ctx).names.join(', '), done: true }],
  build(ctx, values) {
    const fromSheets = sheetSewSnapshot(ctx);
    const snap = fromSheets ? sewSnapshot({ doc: ctx.doc, sewSnapshot: fromSheets }) : sewSnapshot(ctx);
    const next = withNode(ctx.doc, sewNode(snap, values.tol as number));
    if (fromSheets || ctx.sewSnapshot || !ctx.doc.direct) return next;
    const ids = new Set(ctx.direct);
    return { ...next, direct: { ...ctx.doc.direct, objects: ctx.doc.direct.objects.map(o => ids.has(o.id) ? { ...o, hidden: true } : o) } };
  },
};
