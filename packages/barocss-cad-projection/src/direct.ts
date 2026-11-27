import { compileCadModel, type Model } from '@barocss/cad';
import { projectGeometry } from './scene.js';
import type { GeometryProjectionDocument, ProjectionItem, ProjectionTrimLoop, SceneProjectionOptions } from './scene-types.js';

/** Structural Direct input. This type does not depend on CAD Model or Studio. */
export interface ProjectionDirectObject {
  id: string;
  name?: string;
  source: string;
  geometry: string;
  hidden?: boolean;
  trims?: readonly ProjectionTrimLoop[];
}
export interface ProjectionDirectData {
  sources: Readonly<Record<string, string>>;
  objects: readonly ProjectionDirectObject[];
}
export interface ProjectionSourceIssue { id: string; source?: string; message: string }
/** Source conversion is atomic: no visible object is silently dropped. */
export class ProjectionSourceError extends Error {
  constructor(readonly issues: readonly ProjectionSourceIssue[]) {
    super(issues.map(issue => `${issue.id}: ${issue.message}`).join('; '));
    this.name = 'ProjectionSourceError';
  }
}

/** Resolve visible Direct objects. Hidden references are retained without compiling their source. */
export function projectionGeometryFromDirect(data: ProjectionDirectData): ProjectionItem[] {
  if (!data || !Array.isArray(data.objects) || !data.sources || typeof data.sources !== 'object') throw new ProjectionSourceError([{ id: 'direct', message: 'Direct input needs sources and an objects array.' }]);
  const compiled = new Map<string, Model | Error>(), items: ProjectionItem[] = [], issues: ProjectionSourceIssue[] = [];
  const ids = new Set<string>();
  for (const object of data.objects) {
    const id = object?.id;
    if (typeof id !== 'string' || !id.length || ids.has(id)) {
      issues.push({ id: typeof id === 'string' ? id : 'direct', message: 'Direct object IDs must be nonempty and unique.' });
      continue;
    }
    ids.add(id);
    if (object.hidden !== undefined && typeof object.hidden !== 'boolean') { issues.push({ id, message: 'hidden must be a boolean when supplied.' }); continue; }
    if (object.hidden) { items.push({ id, kind: 'hidden' }); continue; }
    try {
      if (typeof object.source !== 'string' || typeof object.geometry !== 'string') throw new Error('The object needs source and geometry IDs.');
      let model = compiled.get(object.source);
      if (!model) {
        try {
          const source = data.sources[object.source];
          if (typeof source !== 'string') throw new Error(`Source ${object.source} is missing.`);
          const result = compileCadModel(source, { sourceVersion: 0 });
          if (!result.ok) throw new Error(result.diagnostics.map(diagnostic => diagnostic.message).join('; ') || 'The source does not compile.');
          model = result.model;
        } catch (cause) { model = cause instanceof Error ? cause : new Error(String(cause)); }
        compiled.set(object.source, model);
      }
      if (model instanceof Error) throw model;
      const geometry = model.objects.find(value => value.id === object.geometry);
      if (!geometry) throw new Error(`Geometry ${object.geometry} is missing from source ${object.source}.`);
      if (geometry.kind === 'curve') {
        if (object.trims?.length) throw new Error('UV trim loops apply to surfaces, not curves.');
        items.push({ id, kind: 'curve', curve: geometry });
      } else if (geometry.kind === 'surface') items.push({ id, kind: 'surface', surface: geometry, ...(object.trims ? { trims: object.trims } : {}) });
      else throw new Error('The geometry is not a curve or surface.');
    } catch (cause) { issues.push({ id, source: object.source, message: cause instanceof Error ? cause.message : String(cause) }); }
  }
  if (issues.length) throw new ProjectionSourceError(issues);
  return items;
}

/** Resolve a compiled native geometry Model without importing an application document. */
export function projectionGeometryFromModel(model: Model): ProjectionItem[] {
  if (!model || model.version !== 0 || model.lengthUnit !== 'mm' || !Array.isArray(model.objects)) throw new ProjectionSourceError([{ id: 'model', message: 'Expected a native version-0 geometry Model in millimetres.' }]);
  const items: ProjectionItem[] = [], issues: ProjectionSourceIssue[] = [], ids = new Set<string>();
  for (const geometry of model.objects) {
    const id = geometry?.id;
    if (typeof id !== 'string' || !id.length || ids.has(id)) { issues.push({ id: typeof id === 'string' ? id : 'model', message: 'Geometry IDs must be nonempty and unique.' }); continue; }
    ids.add(id);
    if (geometry.kind === 'curve') items.push({ id, kind: 'curve', curve: geometry });
    else if (geometry.kind === 'surface') items.push({ id, kind: 'surface', surface: geometry });
    else issues.push({ id, message: 'The model object is not a curve or surface.' });
  }
  if (issues.length) throw new ProjectionSourceError(issues);
  return items;
}

/** Compile Direct sources, then use the shared mixed-geometry projection pipeline. */
export function projectDirectGeometry(data: ProjectionDirectData, options: SceneProjectionOptions = {}): GeometryProjectionDocument {
  return projectGeometry(projectionGeometryFromDirect(data), options);
}
/** Project a compiled Model with the same camera, visibility, and coverage contract. */
export function projectModel(model: Model, options: SceneProjectionOptions = {}): GeometryProjectionDocument {
  return projectGeometry(projectionGeometryFromModel(model), options);
}
