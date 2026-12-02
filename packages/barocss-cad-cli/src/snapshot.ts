import { brepEnclosingBounds, checkOutput, type Brep } from '@barocss/cad';
import { solveDoc } from '@barocss/cad-model/assembly/edit';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc, snapshotOf, type BodyResult } from '@barocss/cad-model/engine/evaluate';
import { digestOf, sha256Text } from '@barocss/cad-model/util/digest';
import { canonical, revisionOf } from '@barocss/cad-model/util/revision';
import { roundNum, roundVec3, toCliRefusal, type CliRefusal } from './refusal.ts';

export interface BodySnapshot {
  key: string;
  name?: string;
  ref?: { node: number; side: string };
  family: string;
  role?: 'infill';
  volumeMm3: number | null;
  surfaceAreaMm2: number | null;
  areaBasis: 'exact' | 'display mesh' | null;
  massG: number | null;
  centroidMm: [number, number, number] | null;
  bboxMm: { min: [number, number, number]; max: [number, number, number] };
  topology: {
    kind: string | null;
    counts: {
      bodies: number;
      shells: number;
      faces: number;
      loops: number;
      coedges: number;
      edges: number;
      vertices: number;
    } | null;
    eulerGenus: (number | null)[];
    openShells: number | null;
    boundaryEdges: number | null;
    pieces: number;
    innerShells: number;
    brepValid: boolean | null;
    brepIssues: readonly string[];
  };
  meshCounts: {
    vertices: number;
    triangles: number;
    faces: number;
    edges: number;
  };
  sha256: string;
}

export interface DocSnapshot {
  schema: 'barocss-cad-snapshot';
  version: 1;
  ok: boolean;
  file?: string;
  document: {
    format: 'bcad';
    units: 'mm' | 'inch';
    revision: string;
    digest: string;
    featureCount: number;
    parameterCount: number;
    instanceCount: number;
    mateCount: number;
    requirementCount: number;
  };
  totals: {
    bodyCount: number;
    volumeMm3: number;
    surfaceAreaMm2: number;
    massG: number;
    bboxMm: { min: [number, number, number]; max: [number, number, number] } | null;
  };
  bodies: BodySnapshot[];
  refusals: CliRefusal[];
  snapshotSha256: string;
}

function serializeBodySnapshot(
  doc: StudioDoc,
  body: BodyResult,
  rootChecks: ReadonlyMap<string, ReturnType<typeof checkOutput>>,
  rootBreps: ReadonlyMap<string, Brep>,
): BodySnapshot {
  const check = rootChecks.get(body.key);
  const topo = body.topology;
  const counts = check
    ? {
        bodies: check.counts.bodies,
        shells: check.counts.shells,
        faces: check.counts.faces,
        loops: check.counts.loops,
        coedges: check.counts.coedges,
        edges: check.counts.edges,
        vertices: check.counts.vertices,
      }
    : null;

  const volumeMm3 = typeof body.volume === 'number' && Number.isFinite(body.volume) ? roundNum(body.volume, 6) : null;
  const surfaceAreaMm2 = typeof body.area === 'number' && Number.isFinite(body.area) ? roundNum(body.area, 6) : null;
  const massG = typeof body.mass === 'number' && Number.isFinite(body.mass) ? roundNum(body.mass, 6) : null;
  const centroidMm = body.centroid ? roundVec3(body.centroid, 6) : null;
  const brep = rootBreps.get(body.key);
  let bboxMin: [number, number, number] = [...body.mesh.bounds.min];
  let bboxMax: [number, number, number] = [...body.mesh.bounds.max];
  if (brep) {
    const brepBbox = brepEnclosingBounds(brep);
    if (brepBbox.min.every(Number.isFinite) && brepBbox.max.every(Number.isFinite)) {
      const meshValid = bboxMin.every(Number.isFinite) && bboxMax.every(Number.isFinite);
      bboxMin = meshValid
        ? [
            Math.min(bboxMin[0], brepBbox.min[0]),
            Math.min(bboxMin[1], brepBbox.min[1]),
            Math.min(bboxMin[2], brepBbox.min[2]),
          ]
        : [...brepBbox.min];
      bboxMax = meshValid
        ? [
            Math.max(bboxMax[0], brepBbox.max[0]),
            Math.max(bboxMax[1], brepBbox.max[1]),
            Math.max(bboxMax[2], brepBbox.max[2]),
          ]
        : [...brepBbox.max];
    }
  }
  const bboxMm = {
    min: roundVec3(bboxMin, 6),
    max: roundVec3(bboxMax, 6),
  };

  const topologySection: BodySnapshot['topology'] = {
    kind: topo?.kind ?? null,
    counts,
    eulerGenus: check ? check.topology.map(t => t.genus) : [],
    openShells: topo?.openShells ?? null,
    boundaryEdges: topo?.boundaryEdges ?? null,
    pieces: body.pieces ?? 1,
    innerShells: body.innerShells ?? 0,
    brepValid: check ? check.valid : null,
    brepIssues: check ? [...check.issues] : [],
  };

  const meshCounts = {
    vertices: Math.floor(body.mesh.positions.length / 3),
    triangles: Math.floor(body.mesh.indices.length / 3),
    faces: body.mesh.faces.length,
    edges: body.mesh.edges.length,
  };

  const name = doc.bodies?.[body.key]?.name;
  const core = {
    key: body.key,
    ...(name ? { name } : {}),
    ...(body.ref ? { ref: { node: body.ref.node, side: body.ref.side } } : {}),
    family: body.family,
    ...(body.role ? { role: body.role } : {}),
    volumeMm3,
    surfaceAreaMm2,
    areaBasis: body.areaBasis ?? null,
    massG,
    centroidMm,
    bboxMm,
    topology: topologySection,
    meshCounts,
  };

  return {
    ...core,
    sha256: sha256Text(canonical(core)),
  };
}

/**
 * Generates a deterministic typed JSON snapshot with per-body volume, surface area,
 * bounding box, topology counts, content hashes, and refusals.
 */
export function buildDocSnapshot(doc: StudioDoc, file?: string): DocSnapshot {
  const documentMeta = {
    format: 'bcad' as const,
    units: (doc.units ?? 'mm') as 'mm' | 'inch',
    revision: revisionOf(doc),
    digest: digestOf(doc),
    featureCount: doc.nodes.length,
    parameterCount: Object.keys(doc.parameters ?? {}).length,
    instanceCount: doc.instances?.length ?? 0,
    mateCount: doc.mates?.length ?? 0,
    requirementCount: doc.requirements?.length ?? 0,
  };

  const evaluated = evaluateDoc(doc, 0, 8, false);
  const refusals: CliRefusal[] = [];

  if (!evaluated.ok) {
    refusals.push(toCliRefusal(evaluated.error, 'EVALUATION_FAILED'));
    const emptyPayload = { document: documentMeta, totals: { bodyCount: 0, volumeMm3: 0, surfaceAreaMm2: 0, massG: 0, bboxMm: null }, bodies: [], refusals };
    return {
      schema: 'barocss-cad-snapshot',
      version: 1,
      ok: false,
      ...(file ? { file } : {}),
      ...emptyPayload,
      snapshotSha256: sha256Text(canonical(emptyPayload)),
    };
  }

  const rootChecks = new Map<string, ReturnType<typeof checkOutput>>();
  const rootBreps = new Map<string, Brep>();
  if (doc.nodes.length > 0) {
    try {
      const snap = snapshotOf(doc);
      snap.outputs.forEach((output, i) => {
        const body = evaluated.bodies[i];
        const check = checkOutput(output);
        if (body) {
          rootChecks.set(body.key, check);
          if (output.brep) rootBreps.set(body.key, output.brep);
        }
        if (!check.valid) {
          refusals.push({
            code: 'BREP_INVALID',
            message: `Body ${body?.key ?? output.id} failed strict B-rep check.`,
            details: { body: body?.key ?? output.id, issues: check.issues },
          });
        }
      });
    } catch (error) {
      refusals.push(toCliRefusal(error, 'BREP_INVALID'));
    }
  }

  if ((doc.instances?.length ?? 0) > 0 || (doc.mates?.length ?? 0) > 0) {
    const solved = solveDoc(doc);
    for (const problem of solved.problems) {
      refusals.push({
        code: 'ASSEMBLY_SOLVE_FAILED',
        message: problem.reason,
        details: { mate: problem.mate, ...(problem.pattern ? { pattern: problem.pattern } : {}) },
      });
    }
  }

  const bodies = [...evaluated.bodies]
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map(b => serializeBodySnapshot(doc, b, rootChecks, rootBreps));

  let totalVol = 0;
  let totalArea = 0;
  let totalMass = 0;
  let min: [number, number, number] | null = null;
  let max: [number, number, number] | null = null;

  for (const b of bodies) {
    totalVol += b.volumeMm3 ?? 0;
    totalArea += b.surfaceAreaMm2 ?? 0;
    totalMass += b.massG ?? 0;
    if (!min || !max) {
      min = [...b.bboxMm.min];
      max = [...b.bboxMm.max];
    } else {
      min = [Math.min(min[0], b.bboxMm.min[0]), Math.min(min[1], b.bboxMm.min[1]), Math.min(min[2], b.bboxMm.min[2])];
      max = [Math.max(max[0], b.bboxMm.max[0]), Math.max(max[1], b.bboxMm.max[1]), Math.max(max[2], b.bboxMm.max[2])];
    }
  }

  const totals = {
    bodyCount: bodies.length,
    volumeMm3: roundNum(totalVol, 6),
    surfaceAreaMm2: roundNum(totalArea, 6),
    massG: roundNum(totalMass, 6),
    bboxMm: min && max ? { min, max } : null,
  };

  const payload = {
    document: documentMeta,
    totals,
    bodies,
    refusals,
  };

  return {
    schema: 'barocss-cad-snapshot',
    version: 1,
    ok: refusals.length === 0,
    ...(file ? { file } : {}),
    ...payload,
    snapshotSha256: sha256Text(canonical(payload)),
  };
}
