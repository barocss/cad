// Lightweight direct-geometry model lookup and pole editing shared by history/route tools without pulling
// IGES, surface intersection, trimming, or higher-order NURBS surface builders into the main bundle.
import { compileCadModel, type Curve, editSourceCurveControlPolygon, editSourceSurfaceControlNetWide, type Model, type Surface } from '@barocss/cad';
import { nextFreeId } from '../util/ids';
import { refusal } from './refusal';

import type { DirectGeometry, DirectObject } from '../doc/renderTypes';
export type { DirectGeometry, DirectObject } from '../doc/renderTypes';
export const emptyDirect = (): DirectGeometry => ({ sources: {}, objects: [] });

const compiled = new Map<string, Model>();
/** A source's model (compiled once per text). */
export function modelOf(text: string): Model {
  let m = compiled.get(text);
  if (!m) {
    const r = compileCadModel(text, { sourceVersion: 0 });
    if (!r.ok) throw refusal('DIRECT_SOURCE', r.diagnostics.map(d => d.message).join('; ') || 'The CAD source does not compile.');
    m = r.model; compiled.set(text, m);
    if (compiled.size > 256) compiled.delete(compiled.keys().next().value!);
  }
  return m;
}

/** An object's curve or surface. */
export function geometryOf(d: DirectGeometry, o: DirectObject): Curve | Surface {
  const g = modelOf(d.sources[o.source]).objects.find(x => x.id === o.geometry);
  if (!g || (g.kind !== 'curve' && g.kind !== 'surface')) throw refusal('DIRECT_PICK', `${o.name} is not a curve or a surface of its source.`);
  return g as Curve | Surface;
}

/** Name visible objects whose sources cannot supply geometry, without rewriting those sources. */
export function directOpenProblems(d: DirectGeometry | undefined): string[] {
  if (!d || !Array.isArray(d.objects)) return [];
  const problems: string[] = [];
  const sources = new Map<string, string>();
  for (const o of d.objects) {
    if (!o || o.hidden) continue;
    let result: Model | string | undefined = sources.get(o.source);
    if (result === undefined) {
      const source = d.sources && Object.hasOwn(d.sources, o.source) ? d.sources[o.source] : undefined;
      if (typeof source !== 'string') result = 'The CAD source is missing.';
      else {
        try { result = modelOf(source); }
        catch (e) { result = e instanceof Error ? e.message : 'The CAD source could not be read.'; }
      }
      if (typeof result === 'string') sources.set(o.source, result);
    }
    const reason = typeof result === 'string' ? result
      : result.objects.some(g => g.id === o.geometry && (g.kind === 'curve' || g.kind === 'surface'))
        ? null : `Curve or surface #${o.geometry} is missing.`;
    if (reason) problems.push(`${o.name || o.id} (source ${o.source}): ${reason}`);
    if (problems.length === 4) break; // Enough to show three examples and signal truncation.
  }
  return problems;
}

function directObject(d: DirectGeometry, id: string): DirectObject {
  const o = d.objects.find(x => x.id === id);
  if (!o) throw refusal('DIRECT_PICK', 'No such object.');
  return o;
}

function refineSource(d: DirectGeometry, id: string, text: string): DirectGeometry {
  const key = nextFreeId('src_', new Set(Object.keys(d.sources)));
  return { sources: { ...d.sources, [key]: text }, objects: d.objects.map(o => o.id === id ? { ...o, source: key } : o) };
}

/** The poles of a curve (keys "i") or a surface (keys "i,j"), for picking and dragging in the viewport. */
export function polesOf(d: DirectGeometry, id: string): { key: string; at: [number, number, number] }[] {
  const g = geometryOf(d, directObject(d, id));
  if (g.kind === 'curve') return g.controlPoints.map((p, i) => ({ key: String(i), at: [p[0], p[1], p[2]] }));
  return g.controlPoints.flatMap((row, i) => row.map((p, j) => ({ key: `${i},${j}`, at: [p[0], p[1], p[2]] as [number, number, number] })));
}

export function editCurvePole(d: DirectGeometry, id: string, index: number, pole: { xMM?: number; yMM?: number; zMM?: number; weight?: number }): DirectGeometry {
  const o = directObject(d, id);
  const r = editSourceCurveControlPolygon({ source: d.sources[o.source], sourceVersion: 0, curveId: o.geometry, edits: { poleEdits: [{ index, ...pole }] } });
  return refineSource(d, id, r.source);
}

export interface SurfaceControlNetPoleEdit {
  uIndex: number;
  vIndex: number;
  xMM?: number;
  yMM?: number;
  zMM?: number;
  weight?: number;
}

export function editSurfacePole(d: DirectGeometry, id: string, uIndex: number, vIndex: number, pole: { xMM?: number; yMM?: number; zMM?: number; weight?: number }): DirectGeometry {
  const o = directObject(d, id);
  const r = editSourceSurfaceControlNetWide({ source: d.sources[o.source], sourceVersion: 0, surfaceId: o.geometry, edits: { poleEdits: [{ uIndex, vIndex, ...pole }] } });
  return refineSource(d, id, r.source);
}

/** Edit multiple surface control-net poles (row, column, or local region) in one atomic Source0 edit. */
export function editSurfacePoles(d: DirectGeometry, id: string, poleEdits: readonly SurfaceControlNetPoleEdit[]): DirectGeometry {
  const o = directObject(d, id);
  const r = editSourceSurfaceControlNetWide({
    source: d.sources[o.source],
    sourceVersion: 0,
    surfaceId: o.geometry,
    edits: { poleEdits: poleEdits.map(edit => ({ ...edit })) },
  });
  return refineSource(d, id, r.source);
}

/** The object with one pole (a `polesOf` key) moved to `at`. */
export function movePole(d: DirectGeometry, id: string, key: string, at: readonly number[]): DirectGeometry {
  const pole = { xMM: at[0], yMM: at[1], zMM: at[2] }, [i, j] = key.split(',').map(Number);
  return key.includes(',') ? editSurfacePole(d, id, i, j, pole) : editCurvePole(d, id, i, pole);
}
