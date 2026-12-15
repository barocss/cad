import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import {
  compareBodies,
  importStepWithReport,
  type BodyComparisonResult,
  type Brep,
  type CompareBodiesOptions,
} from '@barocss/cad';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc, partBreps } from '@barocss/cad-model/engine/evaluate';
import { CliRefusalError, loadBcadDocument, toCliRefusal } from './refusal.ts';

export interface ComparedBodySourceInfo {
  readonly kind: 'session' | 'bcad' | 'step';
  readonly path: string | null;
  readonly bodyKey: string;
  readonly faceCount: number;
}

export interface CompareBodiesCliReport extends BodyComparisonResult {
  readonly sourceA: ComparedBodySourceInfo;
  readonly sourceB: ComparedBodySourceInfo;
}

function splitSingleBodiesForSelection(brep: Brep): readonly { readonly id: string; readonly brep: Brep }[] {
  if (brep.bodies.length <= 1) {
    return brep.bodies.length === 1 ? [{ id: brep.bodies[0].id, brep }] : [];
  }
  return brep.bodies.map(body => {
    const shells = brep.shells.filter(x => x.body === body.id);
    const faceIds = new Set(shells.flatMap(x => x.faces));
    const faces = brep.faces.filter(f => faceIds.has(f.id));
    const loopIds = new Set(faces.flatMap(f => f.loops));
    const loops = brep.loops.filter(l => loopIds.has(l.id));
    const coIds = new Set(loops.flatMap(l => l.coedges));
    const coedges = brep.coedges.filter(c => coIds.has(c.id));
    const edgeIds = new Set(coedges.map(c => c.edge));
    const edges = brep.edges.filter(e => edgeIds.has(e.id));
    const vIds = new Set(edges.flatMap(e => e.vertices));
    return {
      id: body.id,
      brep: {
        ...brep,
        bodies: [body],
        shells,
        faces,
        loops,
        coedges,
        edges,
        vertices: brep.vertices.filter(v => vIds.has(v.id)),
      },
    };
  });
}

export function resolveBodyFromDoc(
  doc: StudioDoc,
  bodySelector: string | undefined,
  kind: 'session' | 'bcad',
  sourcePath: string | null,
): { readonly brep: Brep; readonly source: ComparedBodySourceInfo } {
  const evaluated = evaluateDoc(doc, 0, 8, false);
  if (!evaluated.ok) {
    throw new CliRefusalError(toCliRefusal(evaluated.error, 'EVALUATION_FAILED'));
  }
  const entries = partBreps(doc);
  if (entries.length === 0) {
    throw new CliRefusalError({
      code: 'NO_BODY',
      message: `No evaluated B-Rep body found in ${sourcePath ?? 'active session document'}.`,
    });
  }

  let selected = entries[0];
  if (bodySelector !== undefined && bodySelector.trim().length > 0) {
    const wanted = bodySelector.trim();
    const byKey = entries.find(e => e.key === wanted);
    if (byKey) {
      selected = byKey;
    } else if (/^\d+$/.test(wanted)) {
      const idx = Number.parseInt(wanted, 10);
      if (idx >= 0 && idx < entries.length) {
        selected = entries[idx];
      } else {
        throw new CliRefusalError({
          code: 'NO_BODY',
          message: `Body index ${wanted} out of range (available: ${entries.map(e => e.key).join(', ')}).`,
        });
      }
    } else {
      throw new CliRefusalError({
        code: 'NO_BODY',
        message: `Body "${wanted}" not found (available: ${entries.map(e => e.key).join(', ')}).`,
      });
    }
  }

  return {
    brep: selected.brep,
    source: {
      kind,
      path: sourcePath,
      bodyKey: selected.key,
      faceCount: selected.brep.faces.length,
    },
  };
}

export async function loadBodyFromFile(
  filePath: string,
  bodySelector?: string,
): Promise<{ readonly brep: Brep; readonly source: ComparedBodySourceInfo; readonly importWarnings: readonly string[] }> {
  const absPath = resolve(filePath);
  if (!existsSync(absPath)) {
    throw new CliRefusalError({
      code: 'FILE_NOT_FOUND',
      message: `Input file not found: ${absPath}`,
    });
  }
  if (statSync(absPath).isDirectory()) {
    throw new CliRefusalError({
      code: 'INVALID_FORMAT',
      message: `Expected a .bcad or .step/.stp file, got directory: ${absPath}`,
    });
  }

  const ext = extname(absPath).toLowerCase();
  if (ext === '.bcad' || ext === '.json') {
    const loaded = await loadBcadDocument(absPath);
    if (!loaded.ok) {
      throw new CliRefusalError(loaded.refusal);
    }
    const resolved = resolveBodyFromDoc(loaded.doc, bodySelector, 'bcad', absPath);
    return { ...resolved, importWarnings: [] };
  }

  if (ext === '.step' || ext === '.stp') {
    const text = readFileSync(absPath, 'utf8');
    const report = importStepWithReport(text);
    const importWarnings: string[] = [];
    if (!report.validation.valid) {
      importWarnings.push(
        `STEP import validation (${absPath}) reported ${report.validation.issues.length} issue(s): ${report.validation.issues.slice(0, 3).join('; ')}`,
      );
    }
    const pieces = splitSingleBodiesForSelection(report.brep);
    if (pieces.length === 0) {
      throw new CliRefusalError({
        code: 'NO_BODY',
        message: `STEP file contains no solid/sheet B-Rep bodies: ${absPath}`,
      });
    }

    let selectedBrep = report.brep;
    let bodyKey = pieces.length === 1 ? pieces[0].id : `all(${pieces.length})`;
    if (bodySelector !== undefined && bodySelector.trim().length > 0) {
      const wanted = bodySelector.trim();
      const byId = pieces.find(p => p.id === wanted);
      if (byId) {
        selectedBrep = byId.brep;
        bodyKey = byId.id;
      } else if (/^\d+$/.test(wanted)) {
        const idx = Number.parseInt(wanted, 10);
        if (idx >= 0 && idx < pieces.length) {
          selectedBrep = pieces[idx].brep;
          bodyKey = pieces[idx].id;
        } else {
          throw new CliRefusalError({
            code: 'NO_BODY',
            message: `STEP body index ${wanted} out of range (available: ${pieces.map(p => p.id).join(', ')}).`,
          });
        }
      } else {
        throw new CliRefusalError({
          code: 'NO_BODY',
          message: `STEP body "${wanted}" not found (available: ${pieces.map(p => p.id).join(', ')}).`,
        });
      }
    }

    return {
      brep: selectedBrep,
      source: {
        kind: 'step',
        path: absPath,
        bodyKey,
        faceCount: selectedBrep.faces.length,
      },
      importWarnings,
    };
  }

  throw new CliRefusalError({
    code: 'INVALID_FORMAT',
    message: `Unsupported file extension "${ext || '(none)'}" for compare-bodies. Expected .bcad, .step, or .stp.`,
  });
}

export function runBodyComparison(
  a: { readonly brep: Brep; readonly source: ComparedBodySourceInfo; readonly importWarnings?: readonly string[] },
  b: { readonly brep: Brep; readonly source: ComparedBodySourceInfo; readonly importWarnings?: readonly string[] },
  options: CompareBodiesOptions = {},
): CompareBodiesCliReport {
  const result = compareBodies(a.brep, b.brep, options);
  const extraWarnings = [...(a.importWarnings ?? []), ...(b.importWarnings ?? [])];
  return {
    ...result,
    warnings: extraWarnings.length > 0 ? [...extraWarnings, ...result.warnings] : result.warnings,
    sourceA: a.source,
    sourceB: b.source,
  };
}
