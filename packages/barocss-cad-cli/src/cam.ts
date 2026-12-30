/**
 * End-to-End CAM Pipeline Bridge for `@barocss/cad-cli` (CLI + MCP, Part of #4712, #3463, #3464).
 *
 * Connects `@barocss/cad-cae` CAM engines directly to `.barocad` scripts, `.bcad` documents,
 * and live `StudioDoc` sessions:
 *   1. `cam_plan` / `plan` (`cam-job-mcp.ts` + `cam-pipeline.ts` + `machine-definition.ts`)
 *   2. `cam_soft_jaw` / `soft_jaw` (`soft-jaw-setup-sheet.ts` + watertight B-Rep STEP AP242 solids)
 *   3. `cam_simulate_stock` / `simulate_stock` (`multi-dexel-stock.ts` + Z-map gouge check)
 *   4. `cam_backplot` / `backplot` (`gcode-backplotter.ts` with WCS/tool offset auditing)
 *   5. `cam_emit_gcode` / `emit_gcode` (`gcode-workflow.ts` + strict `gcode-release-gate.ts` enforcement)
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  brepEnclosingBounds,
  brepMassProperties,
  computeExportSha256,
  tessellateBrep,
  type Brep,
} from '@barocss/cad';
import {
  CAM_OFFSET_DECLARATION_SCHEMA,
  backplotGCodeProgram,
  buildSoftJawSetupPackage,
  createCamJobSpec,
  createCamOffsetDeclaration,
  createMultiDexelStock,
  inspectMultiDexelStock,
  resolveCamMachine,
  runCamGCodeWorkflow,
  runCamJobSpec,
  simulateCutZMap,
  subtractTiltedToolFromStock,
  validateToolpathAgainstMachine,
  verifyGCodeReleaseBinding,
  type BackplotAabb3,
  type BackplotOptions,
  type BackplotResult,
  type CamCoolantMode,
  type CamCutParams,
  type CamGCodePolicyBypassInput,
  type CamGCodePolicyState,
  type CamGCodeReleaseMode,
  type CamJobOperationSpec,
  type CamJobSpec,
  type CamMachineViolation,
  type CamOffsetDeclaration,
  type CamOffsetDeclarationInput,
  type CamPostDialect,
  type CamToolSpec,
  type CamToolpath,
  type CamWcsCode,
  type CamXY2D,
  type CamZMapSpec,
  type FixVec2,
  type FixVec3,
  type SetupSheetToolEntry,
  type SoftJawSetupPackage,
} from '@barocss/cad-cae';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc, snapshotOf, type BodyResult } from '@barocss/cad-model/engine/evaluate';
import { CliRefusalError, loadBcadDocument, roundNum, roundVec3, toCliRefusal, writeAtomicBytes } from './refusal.ts';

export const CAM_PLAN_SCHEMA = 'barocss-cli-cam-plan' as const;
export const CAM_SOFT_JAW_SCHEMA = 'barocss-cli-cam-soft-jaw' as const;
export const CAM_SIMULATE_STOCK_SCHEMA = 'barocss-cli-cam-simulate-stock' as const;
export const CAM_BACKPLOT_SCHEMA = 'barocss-cli-cam-backplot' as const;
export const CAM_EMIT_GCODE_SCHEMA = 'barocss-cli-cam-emit-gcode' as const;

export type CamReleaseTier = CamGCodePolicyState; // 'preview' | 'verified' | 'releasable'

export interface BarocadCompileRuntime {
  readonly compileBarocad: (source: string) => {
    readonly ok: boolean;
    readonly doc?: StudioDoc;
    readonly errors?: readonly string[];
  };
}

let cachedBarocadRuntime: BarocadCompileRuntime | null | undefined;

async function tryLoadBarocadRuntime(): Promise<BarocadCompileRuntime | null> {
  if (cachedBarocadRuntime) return cachedBarocadRuntime;
  const distCandidates: string[] = ['@barocss/' + 'barocad'];
  const srcCandidates: string[] = [];
  const seenPaths = new Set<string>();
  const addCandidate = (absPath: string, isSrc: boolean) => {
    if (seenPaths.has(absPath)) return;
    seenPaths.add(absPath);
    if (existsSync(absPath)) {
      if (isSrc) srcCandidates.push(absPath);
      else distCandidates.push(pathToFileURL(absPath).href);
    }
  };

  const baseDirs: string[] = [];
  if (typeof import.meta.dirname === 'string' && import.meta.dirname.length > 0) {
    baseDirs.push(import.meta.dirname);
  }
  try {
    baseDirs.push(dirname(fileURLToPath(import.meta.url)));
  } catch {
    // Ignore non-file URLs
  }
  baseDirs.push(process.cwd());

  for (const baseDir of baseDirs) {
    for (const rel of [
      '../../barocss-barocad/dist/index.js',
      '../../../barocss-barocad/dist/index.js',
      '../../../packages/barocss-barocad/dist/index.js',
      'packages/barocss-barocad/dist/index.js',
    ]) {
      addCandidate(resolve(baseDir, rel), false);
    }
    for (const rel of [
      '../../barocss-barocad/src/index.ts',
      '../../../barocss-barocad/src/index.ts',
      '../../../packages/barocss-barocad/src/index.ts',
      'packages/barocss-barocad/src/index.ts',
    ]) {
      addCandidate(resolve(baseDir, rel), true);
    }
  }

  for (const specifier of distCandidates) {
    try {
      const mod = (await import(specifier)) as Partial<BarocadCompileRuntime>;
      if (typeof mod.compileBarocad === 'function') {
        cachedBarocadRuntime = { compileBarocad: mod.compileBarocad };
        return cachedBarocadRuntime;
      }
    } catch {
      // Try next candidate
    }
  }

  // Fallback for monorepo source checkouts where `barocss-barocad/dist` has not been built yet:
  // bundle `packages/barocss-barocad/src/index.ts` once in a temp directory when esbuild is available.
  if (srcCandidates.length > 0) {
    let esbuildBuild: ((opts: Record<string, unknown>) => Promise<unknown>) | null = null;
    for (const baseDir of baseDirs) {
      try {
        const req = createRequire(join(baseDir, 'package.json'));
        const esbuildMod = req('es' + 'build') as { build?: (opts: Record<string, unknown>) => Promise<unknown> };
        if (typeof esbuildMod.build === 'function') {
          esbuildBuild = esbuildMod.build;
          break;
        }
      } catch {
        // Try next base directory
      }
    }
    if (esbuildBuild) {
      const tmp = mkdtempSync(join(tmpdir(), 'barocss-barocad-rt-'));
      try {
        const outFile = join(tmp, 'barocad.mjs');
        await esbuildBuild({
          entryPoints: [srcCandidates[0]],
          outfile: outFile,
          bundle: true,
          platform: 'node',
          format: 'esm',
          target: 'node22',
          logLevel: 'silent',
        });
        const mod = (await import(pathToFileURL(outFile).href)) as Partial<BarocadCompileRuntime>;
        if (typeof mod.compileBarocad === 'function') {
          cachedBarocadRuntime = { compileBarocad: mod.compileBarocad };
          return cachedBarocadRuntime;
        }
      } catch {
        // Source bundle failed
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    }
  }
  return null;
}

export interface CamWorkpieceInput {
  readonly source?: string;
  readonly docPath?: string;
  readonly doc?: StudioDoc;
  readonly body?: string;
  readonly partName?: string;
  readonly barocadRuntime?: BarocadCompileRuntime;
}

export interface ResolvedCamWorkpiece {
  readonly sourceKind: 'barocad' | 'bcad' | 'doc';
  readonly partName: string;
  readonly bodyKey: string;
  readonly doc: StudioDoc;
  readonly brep: Brep;
  readonly volumeMM3: number;
  readonly bboxMM: {
    readonly min: readonly [number, number, number];
    readonly max: readonly [number, number, number];
    readonly size: readonly [number, number, number];
  };
  readonly contourMM: readonly FixVec2[];
}

function collectDocSolidBodies(
  doc: StudioDoc,
): Array<{ readonly bodyKey: string; readonly label: string; readonly brep: Brep }> {
  const solids: Array<{ readonly bodyKey: string; readonly label: string; readonly brep: Brep }> = [];
  if (doc.nodes.length > 0) {
    const ev = evaluateDoc(doc, 0, 8, false);
    if (!ev.ok) {
      throw new CliRefusalError(toCliRefusal(ev.error, 'EVALUATION_FAILED'));
    }
    const snap = snapshotOf(doc);
    snap.outputs.forEach((output, i) => {
      if (!output.brep) return;
      const body: BodyResult | undefined = ev.bodies[i];
      const key = body?.key ?? output.id;
      solids.push({ bodyKey: key, label: key, brep: output.brep });
    });
  }
  if (solids.length === 0 && Array.isArray(doc.instances) && doc.instances.length > 0) {
    for (const inst of doc.instances) {
      if (!inst.doc || inst.doc.nodes.length === 0) continue;
      const ev = evaluateDoc(inst.doc, 0, 8, false);
      if (!ev.ok) continue;
      const snap = snapshotOf(inst.doc);
      snap.outputs.forEach((output, i) => {
        if (!output.brep) return;
        const body: BodyResult | undefined = ev.bodies[i];
        const key = `${inst.id}:${body?.key ?? output.id}`;
        solids.push({ bodyKey: key, label: inst.name || inst.id, brep: output.brep });
      });
    }
  }
  return solids;
}

function signedArea2D(poly: readonly FixVec2[]): number {
  let area2 = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  return 0.5 * area2;
}

function cleanLoop2D(raw: readonly FixVec2[]): FixVec2[] {
  const deduped: FixVec2[] = [];
  for (const [x, y] of raw) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const prev = deduped[deduped.length - 1];
    if (!prev || Math.hypot(x - prev[0], y - prev[1]) > 1e-4) {
      deduped.push([roundNum(x, 4), roundNum(y, 4)]);
    }
  }
  while (
    deduped.length > 1
    && Math.hypot(deduped[0][0] - deduped[deduped.length - 1][0], deduped[0][1] - deduped[deduped.length - 1][1]) <= 1e-4
  ) {
    deduped.pop();
  }
  if (deduped.length < 3) return [];
  const area = signedArea2D(deduped);
  if (!Number.isFinite(area) || Math.abs(area) <= 1e-4) return [];
  return area > 0 ? deduped : [...deduped].reverse();
}

function convexHull2D(points: readonly FixVec2[]): FixVec2[] {
  if (points.length < 3) return [];
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: FixVec2, a: FixVec2, b: FixVec2) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: FixVec2[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 1e-9) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: FixVec2[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 1e-9) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return cleanLoop2D([...lower, ...upper]);
}

function extractWorkpieceContour2D(
  brep: Brep,
  bbox: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] },
): readonly FixVec2[] {
  // 1. Prefer the outer loop of the largest horizontal planar face at zMin or zMax
  //    (preserves non-convex L/U/stepped contours accurately for soft-jaw synthesis and profile CAM).
  const vertexById = new Map(brep.vertices.map(v => [v.id, v]));
  const coedgeById = new Map(brep.coedges.map(ce => [ce.id, ce]));
  const edgeById = new Map(brep.edges.map(e => [e.id, e]));
  const loopById = new Map(brep.loops.map(l => [l.id, l]));

  let bestLoop: FixVec2[] | null = null;
  let bestArea = 0;

  for (const face of brep.faces) {
    const desc = face.analytic;
    if (!desc || desc.kind !== 'plane') continue;
    if (Math.abs(desc.normal[2]) < 0.995) continue;
    const zPlane = desc.origin[2];
    const nearTopOrBottom =
      Math.abs(zPlane - bbox.min[2]) <= 1e-3 || Math.abs(zPlane - bbox.max[2]) <= 1e-3;
    if (!nearTopOrBottom) continue;

    for (const loopId of face.loops) {
      const loop = loopById.get(loopId);
      if (!loop || loop.kind !== 'outer') continue;
      const pts: FixVec2[] = [];
      for (const ceId of loop.coedges) {
        const ce = coedgeById.get(ceId);
        if (!ce) continue;
        const edge = edgeById.get(ce.edge);
        if (!edge) continue;
        const vId = ce.sense === 'forward' ? edge.vertices[0] : edge.vertices[1];
        const v = vertexById.get(vId);
        if (!v) continue;
        pts.push([v.point[0], v.point[1]]);
      }
      const cleaned = cleanLoop2D(pts);
      if (cleaned.length >= 3) {
        const area = Math.abs(signedArea2D(cleaned));
        if (area > bestArea) {
          bestArea = area;
          bestLoop = cleaned;
        }
      }
    }
  }

  const bboxArea = Math.max(1e-6, (bbox.max[0] - bbox.min[0]) * (bbox.max[1] - bbox.min[1]));
  if (bestLoop && bestArea >= 0.1 * bboxArea) {
    return bestLoop;
  }

  // 2. Fallback: 2D convex hull of tessellated mesh vertices in XY.
  try {
    const mesh = tessellateBrep(brep, { segmentsPerQuarter: 8 });
    const xyPts: FixVec2[] = [];
    for (let i = 0; i < mesh.positions.length; i += 3) {
      xyPts.push([mesh.positions[i], mesh.positions[i + 1]]);
    }
    const hull = convexHull2D(xyPts);
    if (hull.length >= 3) return hull;
  } catch {
    // Fallback to bounding rectangle below
  }

  // 3. Guaranteed non-degenerate bounding box rectangle fallback.
  return [
    [roundNum(bbox.min[0], 4), roundNum(bbox.min[1], 4)],
    [roundNum(bbox.max[0], 4), roundNum(bbox.min[1], 4)],
    [roundNum(bbox.max[0], 4), roundNum(bbox.max[1], 4)],
    [roundNum(bbox.min[0], 4), roundNum(bbox.max[1], 4)],
  ];
}

function extractInternalVerticalHoles(
  brep: Brep,
  bbox: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] },
): Array<{ readonly center: CamXY2D; readonly diameterMM: number; readonly topZMM: number; readonly bottomZMM: number }> {
  const holes: Array<{
    readonly center: CamXY2D;
    readonly diameterMM: number;
    readonly topZMM: number;
    readonly bottomZMM: number;
  }> = [];
  const seenCenters: Array<readonly [number, number, number]> = [];
  const spanX = bbox.max[0] - bbox.min[0];
  const spanY = bbox.max[1] - bbox.min[1];
  const maxHoleRadius = 0.45 * Math.min(spanX, spanY);

  for (const face of brep.faces) {
    const desc = face.analytic;
    if (!desc || desc.kind !== 'cylinder') continue;
    if (Math.abs(desc.axis[2]) < 0.995) continue;
    const r = desc.radius;
    if (!Number.isFinite(r) || r <= 0.25 || r > maxHoleRadius) continue;
    const cx = desc.origin[0];
    const cy = desc.origin[1];
    // Must lie strictly inside the XY bounding footprint to be an internal bore (not an exterior boss).
    if (
      cx - r <= bbox.min[0] + 1e-3
      || cx + r >= bbox.max[0] - 1e-3
      || cy - r <= bbox.min[1] + 1e-3
      || cy + r >= bbox.max[1] - 1e-3
    ) {
      continue;
    }
    const alreadySeen = seenCenters.some(
      ([sx, sy, sr]) => Math.hypot(sx - cx, sy - cy) <= 1e-2 && Math.abs(sr - r) <= 1e-2,
    );
    if (alreadySeen) continue;
    seenCenters.push([cx, cy, r]);
    holes.push({
      center: [roundNum(cx, 4), roundNum(cy, 4)],
      diameterMM: roundNum(r * 2, 4),
      topZMM: roundNum(bbox.max[2], 4),
      bottomZMM: roundNum(bbox.min[2], 4),
    });
  }
  return holes;
}

/**
 * Resolves a `.barocad` source string, `.barocad` or `.bcad` file path, or live `StudioDoc`
 * into an evaluated solid B-Rep workpiece with bounding box and 2D XY contour.
 */
export async function resolveCamWorkpiece(input: CamWorkpieceInput): Promise<ResolvedCamWorkpiece> {
  let doc: StudioDoc | undefined;
  let sourceKind: 'barocad' | 'bcad' | 'doc' = 'doc';
  let inferredName = input.partName?.trim() || '';

  if (typeof input.source === 'string' && input.source.trim().length > 0) {
    const rt = input.barocadRuntime ?? (await tryLoadBarocadRuntime());
    if (!rt) {
      throw new CliRefusalError({
        code: 'BAROCAD_RUNTIME_UNAVAILABLE',
        message: 'Unable to load @barocss/barocad compiler to evaluate .barocad workpiece source.',
      });
    }
    const compiled = rt.compileBarocad(input.source);
    if (!compiled.ok || !compiled.doc) {
      throw new CliRefusalError({
        code: 'BAROCAD_COMPILE_FAILED',
        message: `Failed to compile .barocad workpiece: ${(compiled.errors ?? ['unknown error']).join('; ')}`,
      });
    }
    doc = compiled.doc;
    sourceKind = 'barocad';
    if (!inferredName) inferredName = 'barocad_part';
  } else if (typeof input.docPath === 'string' && input.docPath.trim().length > 0) {
    const absPath = resolve(input.docPath.trim());
    if (!existsSync(absPath)) {
      throw new CliRefusalError({ code: 'FILE_NOT_FOUND', message: `Workpiece file not found: ${input.docPath}` });
    }
    if (!inferredName) {
      inferredName = basename(absPath).replace(/\.(barocad|bcad|json)$/i, '') || 'workpiece';
    }
    if (absPath.toLowerCase().endsWith('.barocad')) {
      const sourceText = readFileSync(absPath, 'utf8');
      const rt = input.barocadRuntime ?? (await tryLoadBarocadRuntime());
      if (!rt) {
        throw new CliRefusalError({
          code: 'BAROCAD_RUNTIME_UNAVAILABLE',
          message: 'Unable to load @barocss/barocad compiler to evaluate .barocad file.',
        });
      }
      const compiled = rt.compileBarocad(sourceText);
      if (!compiled.ok || !compiled.doc) {
        throw new CliRefusalError({
          code: 'BAROCAD_COMPILE_FAILED',
          message: `Failed to compile ${input.docPath}: ${(compiled.errors ?? ['unknown error']).join('; ')}`,
        });
      }
      doc = compiled.doc;
      sourceKind = 'barocad';
    } else {
      const loaded = await loadBcadDocument(absPath, { writeBackupOnMigrate: false });
      if (!loaded.ok) {
        throw new CliRefusalError(loaded.refusal);
      }
      doc = loaded.doc;
      sourceKind = 'bcad';
    }
  } else if (input.doc) {
    doc = input.doc;
    sourceKind = 'doc';
    if (!inferredName) inferredName = 'session_part';
  } else {
    throw new CliRefusalError({
      code: 'MISSING_WORKPIECE',
      message: 'CAM action requires a workpiece via `source` (.barocad text), `path`/`docPath` (.barocad or .bcad file), or an active session document.',
    });
  }

  const solids = collectDocSolidBodies(doc);
  if (solids.length === 0) {
    throw new CliRefusalError({
      code: 'NO_BODY',
      message: 'No evaluated solid B-Rep body found in the workpiece document.',
    });
  }

  const selector = input.body?.trim() || input.partName?.trim();
  const picked = selector
    ? solids.find(s => s.bodyKey === selector || s.label === selector || s.bodyKey.endsWith(`:${selector}`)) ?? solids[0]
    : solids[0];

  const bounds = brepEnclosingBounds(picked.brep);
  if (!bounds) {
    throw new CliRefusalError({
      code: 'INVALID_GEOMETRY',
      message: 'Failed to compute enclosing bounding box of the evaluated workpiece B-Rep.',
    });
  }
  const min = roundVec3(bounds.min);
  const max = roundVec3(bounds.max);
  const size: readonly [number, number, number] = [
    roundNum(max[0] - min[0], 4),
    roundNum(max[1] - min[1], 4),
    roundNum(max[2] - min[2], 4),
  ];
  if (!(size[0] > 1e-6 && size[1] > 1e-6 && size[2] > 1e-6)) {
    throw new CliRefusalError({
      code: 'DEGENERATE_WORKPIECE',
      message: `Workpiece bounding box is degenerate: size=${JSON.stringify(size)}`,
    });
  }

  const massProps = brepMassProperties(picked.brep, 1);
  const contourMM = extractWorkpieceContour2D(picked.brep, { min, max });

  return {
    sourceKind,
    partName: inferredName || picked.label || 'workpiece',
    bodyKey: picked.bodyKey,
    doc,
    brep: picked.brep,
    volumeMM3: roundNum(massProps.volume, 4),
    bboxMM: { min, max, size },
    contourMM,
  };
}

function normalizeOffsetDeclaration(
  raw: CamOffsetDeclaration | CamOffsetDeclarationInput | undefined,
): CamOffsetDeclaration | undefined {
  if (!raw) return undefined;
  if ('schema' in raw && raw.schema === CAM_OFFSET_DECLARATION_SCHEMA) {
    return raw as CamOffsetDeclaration;
  }
  return createCamOffsetDeclaration(raw as CamOffsetDeclarationInput);
}

export interface CamPlanInput extends CamWorkpieceInput {
  readonly machine?: string;
  readonly dialect?: CamPostDialect;
  readonly coolant?: CamCoolantMode;
  readonly millTool?: Partial<CamToolSpec>;
  readonly drillTool?: Partial<CamToolSpec>;
  readonly params?: Partial<CamCutParams>;
  readonly operations?: readonly CamJobOperationSpec[];
  readonly stockMarginXYMM?: number;
  readonly cutDepthMM?: number;
  readonly simulateZMap?: boolean;
}

export interface CamPlanReport {
  readonly schema: typeof CAM_PLAN_SCHEMA;
  readonly ok: true;
  readonly sourceKind: 'barocad' | 'bcad' | 'doc';
  readonly partName: string;
  readonly bodyKey: string;
  readonly workpieceBoundsMM: ResolvedCamWorkpiece['bboxMM'];
  readonly workpieceContourMM: readonly FixVec2[];
  readonly machineId: string;
  readonly dialect: CamPostDialect;
  readonly jobSpec: CamJobSpec;
  readonly jobHash: string;
  readonly operationCount: number;
  readonly operationsSummary: readonly {
    readonly index: number;
    readonly featureId: string;
    readonly featureKind: string;
    readonly setup: string;
    readonly moveCount: number;
    readonly cutDistanceMM: number;
    readonly clearanceOk: boolean;
    readonly zmapGouges: number;
  }[];
  readonly skipped: readonly unknown[];
  readonly validation: {
    readonly ok: boolean;
    readonly allClearanceOk: boolean;
    readonly allMachineLimitsOk: boolean;
    readonly totalRapidCollisions: number;
    readonly totalGouges: number;
  };
  readonly machineViolations: readonly CamMachineViolation[];
  readonly toolpaths: readonly CamToolpath[];
}

function buildPlanSpecAndStock(
  wp: ResolvedCamWorkpiece,
  input: CamPlanInput,
): {
  readonly machineId: string;
  readonly dialect: CamPostDialect;
  readonly spec: CamJobSpec;
  readonly stock: CamZMapSpec;
} {
  const machineId = input.machine?.trim() || 'haas-vf2-fanuc';
  const machine = resolveCamMachine(machineId);
  if (!machine) {
    throw new CliRefusalError({
      code: 'MACHINE_NOT_FOUND',
      message: `Unknown CAM machine definition "${machineId}".`,
    });
  }
  const dialect: CamPostDialect = input.dialect ?? machine.postDialect;
  const minSpanXY = Math.min(wp.bboxMM.size[0], wp.bboxMM.size[1]);
  const defaultMillDia = roundNum(Math.max(1, Math.min(6, minSpanXY * 0.25)), 3);
  const millTool: CamToolSpec = {
    number: input.millTool?.number ?? 1,
    kind: input.millTool?.kind ?? 'flat-endmill',
    diameterMM: input.millTool?.diameterMM ?? defaultMillDia,
    fluteLengthMM: input.millTool?.fluteLengthMM ?? Math.max(12, wp.bboxMM.size[2] + 4),
    ...(input.millTool?.flutes !== undefined ? { flutes: input.millTool.flutes } : {}),
  };
  const drillTool: CamToolSpec | undefined = input.drillTool
    ? {
        number: input.drillTool.number ?? 2,
        kind: input.drillTool.kind ?? 'drill',
        diameterMM: input.drillTool.diameterMM ?? Math.min(millTool.diameterMM, 4),
        fluteLengthMM: input.drillTool.fluteLengthMM ?? Math.max(15, wp.bboxMM.size[2] + 5),
      }
    : undefined;

  const stockMarginXY = input.stockMarginXYMM ?? Math.max(4, millTool.diameterMM * 1.25);
  if (!Number.isFinite(stockMarginXY) || stockMarginXY < 0) {
    throw new CliRefusalError({
      code: 'INVALID_PARAMS',
      message: 'stockMarginXYMM must be a finite non-negative number.',
    });
  }
  const stockTopZMM = wp.bboxMM.max[2];
  const stockBottomZMM = wp.bboxMM.min[2];
  const safeZMM = input.params?.safeZMM ?? roundNum(stockTopZMM + 6, 3);
  const defaultStepdown = roundNum(Math.max(0.5, Math.min(2, wp.bboxMM.size[2] * 0.5)), 3);
  const params: CamCutParams = {
    spindleRpm: input.params?.spindleRpm ?? Math.min(8000, machine.limits.maxSpindleRpm),
    feedRateMMPerMin: input.params?.feedRateMMPerMin ?? Math.min(800, machine.limits.maxFeedRateMMPerMin),
    plungeRateMMPerMin: input.params?.plungeRateMMPerMin ?? Math.min(250, machine.limits.maxFeedRateMMPerMin),
    safeZMM,
    stepdownMM: input.params?.stepdownMM ?? defaultStepdown,
    stepoverRatio: input.params?.stepoverRatio ?? 0.45,
  };

  let operations: readonly CamJobOperationSpec[];
  if (Array.isArray(input.operations) && input.operations.length > 0) {
    operations = input.operations;
  } else {
    const cutDepth = input.cutDepthMM ?? Math.min(4, Math.max(1, wp.bboxMM.size[2] * 0.5));
    if (!Number.isFinite(cutDepth) || cutDepth <= 0) {
      throw new CliRefusalError({
        code: 'INVALID_PARAMS',
        message: 'cutDepthMM must be a positive finite number.',
      });
    }
    const bottomZMM = roundNum(Math.max(stockBottomZMM, stockTopZMM - cutDepth), 4);
    const derived: CamJobOperationSpec[] = [];

    // 1. Add recognized internal vertical holes first if a drill or smaller mill can machine them.
    const holes = extractInternalVerticalHoles(wp.brep, wp.bboxMM);
    for (let i = 0; i < holes.length; i++) {
      const h = holes[i];
      if (h.diameterMM > millTool.diameterMM + 0.1 || (drillTool && Math.abs(h.diameterMM - drillTool.diameterMM) <= 0.1)) {
        derived.push({
          id: `hole_${i + 1}`,
          kind: 'hole',
          setup: 'Setup1',
          center: h.center,
          diameterMM: h.diameterMM,
          topZMM: h.topZMM,
          bottomZMM: Math.max(bottomZMM, h.bottomZMM),
        });
      }
    }

    // 2. Add exterior contour profile pass around the workpiece silhouette.
    derived.push({
      id: 'outer_profile',
      kind: 'profile',
      setup: 'Setup1',
      contour: wp.contourMM,
      topZMM: stockTopZMM,
      bottomZMM,
    });
    operations = derived;
  }

  const lowestOpZ = operations.reduce((acc, op) => Math.min(acc, op.bottomZMM), stockTopZMM);
  const stock: CamZMapSpec = {
    minX: roundNum(wp.bboxMM.min[0] - stockMarginXY, 3),
    maxX: roundNum(wp.bboxMM.max[0] + stockMarginXY, 3),
    minY: roundNum(wp.bboxMM.min[1] - stockMarginXY, 3),
    maxY: roundNum(wp.bboxMM.max[1] + stockMarginXY, 3),
    stockTopZMM,
    stockBottomZMM,
    nx: 40,
    ny: 40,
    referenceHeightFn: () => lowestOpZ,
    gougeToleranceMM: 0.05,
  };

  const coolant: CamCoolantMode =
    input.coolant ?? (machine.supportedCoolantModes.includes('flood') ? 'flood' : 'off');

  const spec = createCamJobSpec({
    jobName: `${wp.partName}_cam`,
    setup: 'Setup1',
    stock,
    millTool,
    ...(drillTool ? { drillTool } : {}),
    params,
    coolant,
    postDialect: dialect,
    operations,
  });

  return { machineId: machine.id, dialect, spec, stock };
}

/**
 * Action 1 (`cam_plan` / `plan`): Compile/resolve workpiece, synthesize or validate `CamJobSpec`,
 * generate deterministic toolpaths, and validate against clearance & machine limits.
 */
export async function runCamPlanForWorkpiece(input: CamPlanInput): Promise<CamPlanReport> {
  const wp = await resolveCamWorkpiece(input);
  const { machineId, dialect, spec } = buildPlanSpecAndStock(wp, input);
  const machine = resolveCamMachine(machineId)!;
  const run = runCamJobSpec(spec, { simulateZMap: input.simulateZMap ?? true });
  const toolpaths = run.job.operations.map(op => op.toolpath);
  const machineViolations: CamMachineViolation[] = [];
  for (const tp of toolpaths) {
    for (const v of validateToolpathAgainstMachine(tp, machine).violations) {
      machineViolations.push(v);
    }
  }
  const hasMachineError = machineViolations.some(v => v.severity === 'error');
  const operationsSummary = run.job.operations.map(op => ({
    index: op.index,
    featureId: op.featureId,
    featureKind: op.featureKind,
    setup: op.setup,
    moveCount: op.toolpath.moves.length,
    cutDistanceMM: roundNum(op.toolpath.stats.cuttingLengthMM, 3),
    clearanceOk: op.clearance.ok,
    zmapGouges: op.simulation?.gougeCount ?? 0,
  }));

  return {
    schema: CAM_PLAN_SCHEMA,
    ok: true,
    sourceKind: wp.sourceKind,
    partName: wp.partName,
    bodyKey: wp.bodyKey,
    workpieceBoundsMM: wp.bboxMM,
    workpieceContourMM: wp.contourMM,
    machineId,
    dialect,
    jobSpec: spec,
    jobHash: run.jobHash,
    operationCount: run.operationCount,
    operationsSummary,
    skipped: run.skipped,
    validation: {
      ...run.validation,
      allMachineLimitsOk: run.validation.allMachineLimitsOk && !hasMachineError,
      ok: run.validation.ok && !hasMachineError,
    },
    machineViolations,
    toolpaths,
  };
}

export interface CamSoftJawInput extends CamWorkpieceInput {
  readonly workpieceContourMM?: readonly FixVec2[];
  readonly machineId?: string;
  readonly postDialect?: CamPostDialect;
  readonly wcsCode?: CamWcsCode;
  readonly wcsOriginMM?: FixVec3;
  readonly offsets?: CamOffsetDeclaration | CamOffsetDeclarationInput;
  readonly viseGripForceN?: number;
  readonly pocketStepDepthMM?: number;
  readonly radialClearanceMM?: number;
  readonly cornerReliefRadiusMM?: number;
  readonly stopPinSide?: 'left' | 'right';
  readonly stopPinDiameterMM?: number;
  readonly stopPinStickoutMM?: number;
  readonly tools?: readonly SetupSheetToolEntry[];
  readonly stepOut?: string;
  readonly htmlOut?: string;
}

export interface CamSoftJawReport {
  readonly schema: typeof CAM_SOFT_JAW_SCHEMA;
  readonly ok: true;
  readonly partName: string;
  readonly workpieceContourMM: readonly FixVec2[];
  readonly setupSheet: SoftJawSetupPackage['setupSheet'];
  readonly setupSheetHtml: string;
  readonly softJaws: SoftJawSetupPackage['softJaws'];
  readonly brep: {
    readonly valid: boolean;
    readonly dogboneReliefCount: number;
    readonly stationaryJaw: {
      readonly jawId: 'stationary-jaw';
      readonly valid: boolean;
      readonly blankVolumeMM3: number;
      readonly machinedVolumeMM3: number;
      readonly removedVolumeMM3: number;
      readonly faceCount: number;
      readonly cylinderFaceCount: number;
    };
    readonly movableJaw: {
      readonly jawId: 'movable-jaw';
      readonly valid: boolean;
      readonly blankVolumeMM3: number;
      readonly machinedVolumeMM3: number;
      readonly removedVolumeMM3: number;
      readonly faceCount: number;
      readonly cylinderFaceCount: number;
    };
  };
  readonly stepText: string;
  readonly stepSha256: string;
  readonly stepOut?: string;
  readonly htmlOut?: string;
}

/**
 * Action 2 (`cam_soft_jaw` / `soft_jaw`): Synthesizes 6-inch vise soft-jaw pockets,
 * dogbone corner reliefs, printable HTML setup sheet, AND exact watertight 3D B-Rep
 * soft-jaw solids exported as ISO 10303-21 STEP AP242.
 */
export async function runCamSoftJawForWorkpiece(input: CamSoftJawInput): Promise<CamSoftJawReport> {
  let partName = input.partName?.trim() || 'workpiece';
  let contourMM: readonly FixVec2[];
  if (Array.isArray(input.workpieceContourMM) && input.workpieceContourMM.length >= 3) {
    contourMM = input.workpieceContourMM;
  } else {
    const wp = await resolveCamWorkpiece(input);
    partName = input.partName?.trim() || wp.partName;
    contourMM = wp.contourMM;
  }

  const offsets = normalizeOffsetDeclaration(input.offsets);
  let pkg: SoftJawSetupPackage;
  try {
    pkg = buildSoftJawSetupPackage({
      partName,
      workpieceContourMM: contourMM,
      ...(input.machineId ? { machineId: input.machineId } : {}),
      ...(input.postDialect ? { postDialect: input.postDialect } : {}),
      ...(input.wcsCode ? { wcsCode: input.wcsCode } : {}),
      ...(input.wcsOriginMM ? { wcsOriginMM: input.wcsOriginMM } : {}),
      ...(offsets ? { offsets } : {}),
      ...(input.viseGripForceN !== undefined ? { viseGripForceN: input.viseGripForceN } : {}),
      ...(input.pocketStepDepthMM !== undefined ? { pocketStepDepthMM: input.pocketStepDepthMM } : {}),
      ...(input.radialClearanceMM !== undefined ? { radialClearanceMM: input.radialClearanceMM } : {}),
      ...(input.cornerReliefRadiusMM !== undefined ? { cornerReliefRadiusMM: input.cornerReliefRadiusMM } : {}),
      ...(input.stopPinSide ? { stopPinSide: input.stopPinSide } : {}),
      ...(input.stopPinDiameterMM !== undefined ? { stopPinDiameterMM: input.stopPinDiameterMM } : {}),
      ...(input.stopPinStickoutMM !== undefined ? { stopPinStickoutMM: input.stopPinStickoutMM } : {}),
      ...(input.tools ? { tools: input.tools } : {}),
      includeBrepStep: true,
    });
  } catch (err) {
    throw new CliRefusalError({
      code: 'CAM_SOFT_JAW_INVALID',
      message: err instanceof Error ? err.message : String(err),
    });
  }

  const bp = pkg.brepPackage;
  if (!bp || !bp.valid) {
    throw new CliRefusalError({
      code: 'CAM_SOFT_JAW_BREP_FAILED',
      message: 'Failed to synthesize watertight B-Rep soft-jaw solids.',
    });
  }

  const stepSha256 = computeExportSha256(bp.combinedStepText);
  let stepOut: string | undefined;
  let htmlOut: string | undefined;
  if (typeof input.stepOut === 'string' && input.stepOut.trim().length > 0) {
    stepOut = writeAtomicBytes(input.stepOut.trim(), Buffer.from(bp.combinedStepText, 'utf8')).path;
  }
  if (typeof input.htmlOut === 'string' && input.htmlOut.trim().length > 0) {
    htmlOut = writeAtomicBytes(input.htmlOut.trim(), Buffer.from(pkg.setupSheetHtml, 'utf8')).path;
  }

  return {
    schema: CAM_SOFT_JAW_SCHEMA,
    ok: true,
    partName,
    workpieceContourMM: contourMM,
    setupSheet: pkg.setupSheet,
    setupSheetHtml: pkg.setupSheetHtml,
    softJaws: pkg.softJaws,
    brep: {
      valid: bp.valid,
      dogboneReliefCount: bp.dogboneReliefCount,
      stationaryJaw: {
        jawId: 'stationary-jaw',
        valid: bp.stationaryJaw.valid,
        blankVolumeMM3: bp.stationaryJaw.blankVolumeMM3,
        machinedVolumeMM3: bp.stationaryJaw.machinedVolumeMM3,
        removedVolumeMM3: bp.stationaryJaw.removedVolumeMM3,
        faceCount: bp.stationaryJaw.faceCount,
        cylinderFaceCount: bp.stationaryJaw.cylinderFaceCount,
      },
      movableJaw: {
        jawId: 'movable-jaw',
        valid: bp.movableJaw.valid,
        blankVolumeMM3: bp.movableJaw.blankVolumeMM3,
        machinedVolumeMM3: bp.movableJaw.machinedVolumeMM3,
        removedVolumeMM3: bp.movableJaw.removedVolumeMM3,
        faceCount: bp.movableJaw.faceCount,
        cylinderFaceCount: bp.movableJaw.cylinderFaceCount,
      },
    },
    stepText: bp.combinedStepText,
    stepSha256,
    ...(stepOut ? { stepOut } : {}),
    ...(htmlOut ? { htmlOut } : {}),
  };
}

export interface CamSimulateStockInput extends CamPlanInput {
  readonly stockStepMM?: number;
}

export interface CamSimulateStockReport {
  readonly schema: typeof CAM_SIMULATE_STOCK_SCHEMA;
  readonly ok: true;
  readonly partName: string;
  readonly jobHash: string;
  readonly stockBoundsMM: {
    readonly min: readonly [number, number, number];
    readonly max: readonly [number, number, number];
  };
  readonly stepMM: number;
  readonly initialVolumeMM3: number;
  readonly remainingVolumeMM3: number;
  readonly removedVolumeMM3: number;
  readonly removalPct: number;
  readonly gridVolumesMM3: { readonly x: number; readonly y: number; readonly z: number };
  readonly totalRays: number;
  readonly undercutRayCount: number;
  readonly cutSegmentsSimulated: number;
  readonly zmap: {
    readonly gougeCount: number;
    readonly maxGougeDepthMM: number;
    readonly rapidCollisionCount: number;
    readonly passed: boolean;
  };
  readonly passed: boolean;
}

/**
 * Action 3 (`cam_simulate_stock` / `simulate_stock`): Simulates tri-dexel volumetric IPW
 * material removal (`multi-dexel-stock.ts`) + Z-map gouge/rapid collision verification
 * across planned workpiece toolpaths.
 */
export async function runCamSimulateStockForWorkpiece(
  input: CamSimulateStockInput,
): Promise<CamSimulateStockReport> {
  const plan = await runCamPlanForWorkpiece(input);
  const stockSpec = plan.jobSpec.stock;
  if (!stockSpec) {
    throw new CliRefusalError({
      code: 'CAM_STOCK_MISSING',
      message: 'CAM stock bounds are required for multi-dexel stock simulation.',
    });
  }

  const spanX = stockSpec.maxX - stockSpec.minX;
  const spanY = stockSpec.maxY - stockSpec.minY;
  const spanZ = stockSpec.stockTopZMM - stockSpec.stockBottomZMM;
  const maxSpan = Math.max(spanX, spanY, spanZ);
  const autoStep = roundNum(Math.max(0.5, Math.min(2.5, maxSpan / 28)), 3);
  const stepMM = input.stockStepMM ?? autoStep;
  if (!Number.isFinite(stepMM) || stepMM <= 0) {
    throw new CliRefusalError({
      code: 'INVALID_PARAMS',
      message: 'stockStepMM must be a positive finite number.',
    });
  }

  const stockMin: readonly [number, number, number] = [stockSpec.minX, stockSpec.minY, stockSpec.stockBottomZMM];
  const stockMax: readonly [number, number, number] = [stockSpec.maxX, stockSpec.maxY, stockSpec.stockTopZMM];
  const dexel = createMultiDexelStock({ min: stockMin, max: stockMax, step: stepMM });
  const initialVolumeMM3 = roundNum(inspectMultiDexelStock(dexel).remainingVolumeMm3, 3);

  let cutSegmentsSimulated = 0;
  let zmapGougeCount = 0;
  let zmapMaxGougeDepthMM = 0;
  let zmapRapidCollisionCount = 0;

  for (const tp of plan.toolpaths) {
    const zmap = simulateCutZMap(tp, stockSpec);
    zmapGougeCount += zmap.gougeCount;
    zmapMaxGougeDepthMM = Math.max(zmapMaxGougeDepthMM, zmap.maxGougeDepthMM);
    zmapRapidCollisionCount += zmap.rapidCollisionCount;

    const toolRadius = tp.tool.diameterMM * 0.5;
    const fluteLength = tp.tool.fluteLengthMM ?? Math.max(12, spanZ + 4);
    const tipKind: 'flat' | 'ball' = tp.tool.kind === 'ball-nose' ? 'ball' : 'flat';
    const samplePitch = Math.max(stepMM * 0.75, toolRadius * 0.5);

    let prev: readonly [number, number, number] | null = null;
    for (const mv of tp.moves) {
      const curr: readonly [number, number, number] = [mv.x, mv.y, mv.z];
      if (mv.kind !== 'rapid' && prev) {
        const dist = Math.hypot(curr[0] - prev[0], curr[1] - prev[1], curr[2] - prev[2]);
        const steps = Math.max(1, Math.min(200, Math.ceil(dist / samplePitch)));
        for (let s = 0; s <= steps; s++) {
          const t = s / steps;
          const px = prev[0] + (curr[0] - prev[0]) * t;
          const py = prev[1] + (curr[1] - prev[1]) * t;
          const pz = prev[2] + (curr[2] - prev[2]) * t;
          if (pz < stockSpec.stockTopZMM + 1e-6) {
            subtractTiltedToolFromStock(dexel, [px, py, pz], [0, 0, 1], fluteLength, toolRadius, tipKind);
          }
        }
        cutSegmentsSimulated++;
      }
      prev = curr;
    }
  }

  const after = inspectMultiDexelStock(dexel);
  const remainingVolumeMM3 = roundNum(after.remainingVolumeMm3, 3);
  const removedVolumeMM3 = roundNum(Math.max(0, initialVolumeMM3 - remainingVolumeMM3), 3);
  const removalPct = initialVolumeMM3 > 1e-9 ? roundNum((removedVolumeMM3 / initialVolumeMM3) * 100, 3) : 0;
  const zmapPassed = zmapGougeCount === 0 && zmapRapidCollisionCount === 0;

  return {
    schema: CAM_SIMULATE_STOCK_SCHEMA,
    ok: true,
    partName: plan.partName,
    jobHash: plan.jobHash,
    stockBoundsMM: { min: stockMin, max: stockMax },
    stepMM,
    initialVolumeMM3,
    remainingVolumeMM3,
    removedVolumeMM3,
    removalPct,
    gridVolumesMM3: {
      x: roundNum(after.gridVolumesMm3.x, 3),
      y: roundNum(after.gridVolumesMm3.y, 3),
      z: roundNum(after.gridVolumesMm3.z, 3),
    },
    totalRays: after.totalRays,
    undercutRayCount: after.undercutRayCount,
    cutSegmentsSimulated,
    zmap: {
      gougeCount: zmapGougeCount,
      maxGougeDepthMM: roundNum(zmapMaxGougeDepthMM, 4),
      rapidCollisionCount: zmapRapidCollisionCount,
      passed: zmapPassed,
    },
    passed: zmapPassed && removedVolumeMM3 > 0,
  };
}

export interface CamBackplotInput extends CamPlanInput {
  readonly gcode?: string;
  readonly gcodePath?: string;
  readonly stockTopZMM?: number;
  readonly stockBoundsXY?: {
    readonly minX: number;
    readonly maxX: number;
    readonly minY: number;
    readonly maxY: number;
  };
  readonly rapidRateMMPerMin?: number;
  readonly holderRadiusMM?: number;
  readonly fixtureZones?: readonly BackplotAabb3[];
  readonly offsets?: CamOffsetDeclaration | CamOffsetDeclarationInput;
  readonly fixtureCoordinateSpace?: 'part' | 'machine';
}

export interface CamBackplotReport {
  readonly schema: typeof CAM_BACKPLOT_SCHEMA;
  readonly ok: true;
  readonly passed: boolean;
  readonly source: 'gcode' | 'gcode-file' | 'workpiece-preview';
  readonly moveCount: number;
  readonly rapidGougeCount: number;
  readonly fixtureCollisionCount: number;
  readonly modalMismatchCount: number;
  readonly totalRapidDistanceMM: number;
  readonly totalCutDistanceMM: number;
  readonly estimatedCycleTimeSec: number;
  readonly boundsMM: BackplotResult['boundsMM'];
  readonly machineBoundsMM: BackplotResult['machineBoundsMM'];
  readonly violations: BackplotResult['violations'];
  readonly undeclaredAssumptions: BackplotResult['undeclaredAssumptions'];
  readonly offsetInspection?: BackplotResult['offsetInspection'];
  readonly movesPreview: readonly BackplotResult['moves'][number][];
}

/**
 * Action 4 (`cam_backplot` / `backplot`): Parses & audits RS-274/Fanuc/GRBL G-code
 * (directly provided, from a file, or generated in preview mode from a `.barocad`/`StudioDoc` workpiece)
 * for rapid gouges, holder-vs-fixture collisions, and WCS/tool offset modal consistency.
 */
export async function runCamBackplot(input: CamBackplotInput): Promise<CamBackplotReport> {
  let gcodeText: string;
  let source: 'gcode' | 'gcode-file' | 'workpiece-preview';
  let defaultStockTopZ = input.stockTopZMM;
  let defaultStockBoundsXY = input.stockBoundsXY;

  if (typeof input.gcode === 'string' && input.gcode.trim().length > 0) {
    gcodeText = input.gcode;
    source = 'gcode';
  } else if (typeof input.gcodePath === 'string' && input.gcodePath.trim().length > 0) {
    const absPath = resolve(input.gcodePath.trim());
    if (!existsSync(absPath)) {
      throw new CliRefusalError({ code: 'FILE_NOT_FOUND', message: `G-code file not found: ${input.gcodePath}` });
    }
    gcodeText = readFileSync(absPath, 'utf8');
    source = 'gcode-file';
  } else {
    const emitted = await runCamEmitGCodeForWorkpiece({
      ...input,
      releaseTier: 'preview',
      mode: 'preview',
      verify: false,
      requireDeclaredOffsets: false,
      bypass: undefined,
      out: undefined,
    });
    gcodeText = emitted.gcode;
    source = 'workpiece-preview';
    if (defaultStockTopZ === undefined && emitted.stockBoundsMM) {
      defaultStockTopZ = emitted.stockBoundsMM.max[2];
    }
    if (defaultStockBoundsXY === undefined && emitted.stockBoundsMM) {
      defaultStockBoundsXY = {
        minX: emitted.stockBoundsMM.min[0],
        maxX: emitted.stockBoundsMM.max[0],
        minY: emitted.stockBoundsMM.min[1],
        maxY: emitted.stockBoundsMM.max[1],
      };
    }
  }

  const offsets = normalizeOffsetDeclaration(input.offsets);
  const opts: BackplotOptions = {
    ...(defaultStockTopZ !== undefined ? { stockTopZMM: defaultStockTopZ } : {}),
    ...(defaultStockBoundsXY ? { stockBoundsXY: defaultStockBoundsXY } : {}),
    ...(input.rapidRateMMPerMin !== undefined ? { rapidRateMMPerMin: input.rapidRateMMPerMin } : {}),
    ...(input.holderRadiusMM !== undefined ? { holderRadiusMM: input.holderRadiusMM } : {}),
    ...(input.fixtureZones ? { fixtureZones: input.fixtureZones } : {}),
    ...(offsets ? { offsets } : {}),
    ...(input.fixtureCoordinateSpace ? { fixtureCoordinateSpace: input.fixtureCoordinateSpace } : {}),
  };

  let res: BackplotResult;
  try {
    res = backplotGCodeProgram(gcodeText, opts);
  } catch (err) {
    throw new CliRefusalError({
      code: 'CAM_BACKPLOT_INVALID',
      message: err instanceof Error ? err.message : String(err),
    });
  }

  return {
    schema: CAM_BACKPLOT_SCHEMA,
    ok: true,
    passed: res.ok,
    source,
    moveCount: res.moveCount,
    rapidGougeCount: res.rapidGougeCount,
    fixtureCollisionCount: res.fixtureCollisionCount,
    modalMismatchCount: res.modalMismatchCount,
    totalRapidDistanceMM: res.totalRapidDistanceMM,
    totalCutDistanceMM: res.totalCutDistanceMM,
    estimatedCycleTimeSec: res.estimatedCycleTimeSec,
    boundsMM: res.boundsMM,
    machineBoundsMM: res.machineBoundsMM,
    violations: res.violations,
    undeclaredAssumptions: res.undeclaredAssumptions,
    ...(res.offsetInspection ? { offsetInspection: res.offsetInspection } : {}),
    movesPreview: res.moves.slice(0, 64),
  };
}

export interface CamEmitGCodeInput extends CamPlanInput {
  /** Requested release tier: `'preview'` (default), `'verified'`, or `'releasable'`. */
  readonly releaseTier?: CamReleaseTier;
  /** Low-level release gate mode override (`'preview' | 'release'`); derived from `releaseTier` when omitted. */
  readonly mode?: CamGCodeReleaseMode;
  /** Run full 3-check verification evidence (Z-map + clearance + emitted G-code replay). Defaults to `true` for `'verified'`, `false` unless explicitly enabled for `'preview'`/`'releasable'` when testing refusal, OR set `verify: true` to run verification. */
  readonly verify?: boolean;
  /** When true, refuses `'releasable'` emission if any WCS or H/D tool offset assumption is undeclared. */
  readonly requireDeclaredOffsets?: boolean;
  readonly offsets?: CamOffsetDeclaration | CamOffsetDeclarationInput;
  readonly wcs?: CamWcsCode;
  readonly programName?: string;
  readonly bypass?: CamGCodePolicyBypassInput;
  readonly out?: string;
}

export interface CamEmitGCodeReport {
  readonly schema: typeof CAM_EMIT_GCODE_SCHEMA;
  readonly ok: true;
  readonly partName: string;
  readonly machineId: string;
  readonly dialect: CamPostDialect;
  readonly postId: string;
  readonly jobHash: string;
  readonly requestedTier: CamReleaseTier;
  readonly policyState: CamGCodePolicyState;
  readonly notForProduction: boolean;
  readonly bindingValid: boolean;
  readonly gcodeSha256: string;
  readonly evidenceSha256: string;
  readonly releaseBundleSha256: string;
  readonly stockBoundsMM?: {
    readonly min: readonly [number, number, number];
    readonly max: readonly [number, number, number];
  };
  readonly verification: {
    readonly allPassed: boolean;
    readonly zmap: Record<string, unknown>;
    readonly clearance: Record<string, unknown>;
    readonly replay: Record<string, unknown>;
  };
  readonly blockingReasons: readonly string[];
  readonly undeclaredAssumptions: readonly unknown[];
  readonly gcode: string;
  readonly out?: string;
}

/**
 * Action 5 (`cam_emit_gcode` / `emit_gcode`): Runs the unified `gcode-workflow.ts` +
 * `gcode-release-gate.ts` emission pipeline. Strictly enforces `preview | verified | releasable`
 * policy gates and NEVER emits unverified G-code as `releasable`.
 */
export async function runCamEmitGCodeForWorkpiece(
  input: CamEmitGCodeInput,
): Promise<CamEmitGCodeReport> {
  const requestedTier: CamReleaseTier =
    input.releaseTier ?? (input.mode === 'release' ? 'releasable' : 'preview');
  if (requestedTier !== 'preview' && requestedTier !== 'verified' && requestedTier !== 'releasable') {
    throw new CliRefusalError({
      code: 'INVALID_PARAMS',
      message: `releaseTier must be one of: preview, verified, releasable (got "${String(requestedTier)}").`,
    });
  }

  // Bypassed G-code is NEVER releasable (CNC Safety Contract #3742/#3751).
  if (requestedTier === 'releasable' && input.bypass !== undefined) {
    throw new CliRefusalError({
      code: 'CAM_GCODE_RELEASE_REFUSED',
      message: 'Bypassed G-code cannot be emitted with releaseTier="releasable"; use releaseTier="preview" with bypass for audit-watermarked output.',
    });
  }

  const wp = await resolveCamWorkpiece(input);
  const { machineId, dialect, spec, stock } = buildPlanSpecAndStock(wp, input);
  const run = runCamJobSpec(spec, { simulateZMap: false });
  const toolpaths = run.job.operations.map(op => op.toolpath);
  if (toolpaths.length === 0) {
    throw new CliRefusalError({
      code: 'CAM_NO_OPERATIONS',
      message: 'Cannot emit G-code because no valid machining toolpaths were generated for the workpiece.',
    });
  }

  // Safety invariant:
  // - `releaseTier === 'releasable'` requires explicit `verify: true` (default false unless caller opts into verification!)
  //   so unverified calls to `releasable` are ALWAYS refused by `gcode-release-gate.ts`.
  // - `releaseTier === 'verified'` runs verification unless `verify === false` (in which case refused).
  // - `releaseTier === 'preview'` runs without verification by default (guaranteed `preview` + NOT FOR PRODUCTION watermark).
  const shouldRunVerification =
    input.verify !== undefined
      ? input.verify
      : requestedTier === 'verified';

  const mode: CamGCodeReleaseMode =
    requestedTier === 'releasable' ? 'release' : (input.mode ?? 'preview');
  const offsets = normalizeOffsetDeclaration(input.offsets);
  const programName = (input.programName?.trim() || `${wp.partName}_CAM`).replace(/[^A-Za-z0-9_]/g, '_').toUpperCase();

  const workflow = runCamGCodeWorkflow(toolpaths, {
    machine: machineId,
    dialect,
    mode,
    coolant: spec.coolant,
    programName,
    ...(input.wcs ? { wcs: input.wcs } : {}),
    ...(offsets ? { offsets } : {}),
    ...(input.bypass ? { bypass: input.bypass } : {}),
    ...(shouldRunVerification
      ? {
          verification: {
            stock,
            clearance: { stock },
            ...(offsets ? { replay: { offsets } } : {}),
          },
        }
      : {}),
  });

  if (!workflow.ok) {
    throw new CliRefusalError({
      code: workflow.code,
      message: `CAM G-code release gate refused emission at stage "${workflow.stage}": ${workflow.reasons.join('; ')}`,
      details: {
        stage: workflow.stage,
        machineId: workflow.machineId,
        dialect: workflow.dialect,
        policyState: workflow.policyState,
        reasons: workflow.reasons,
        ...(workflow.verification ? { verification: workflow.verification } : {}),
      },
    });
  }

  const artifact = workflow.artifact;
  const binding = verifyGCodeReleaseBinding(artifact);
  if (!binding.valid) {
    throw new CliRefusalError({
      code: 'CAM_GCODE_BINDING_INVALID',
      message: `G-code SHA-256 release binding check failed: ${binding.mismatches.join('; ')}`,
    });
  }

  if (requestedTier === 'verified' && !artifact.verification.allPassed) {
    throw new CliRefusalError({
      code: 'CAM_GCODE_VERIFICATION_REQUIRED',
      message: `releaseTier="verified" requires all 3 verification checks to PASS: ${artifact.blockingReasons.join('; ')}`,
      details: {
        policyState: artifact.policyState,
        verification: artifact.verification,
        blockingReasons: artifact.blockingReasons,
      },
    });
  }

  if (requestedTier === 'releasable') {
    if (artifact.policyState !== 'releasable' || artifact.notForProduction !== false || !artifact.verification.allPassed) {
      throw new CliRefusalError({
        code: 'CAM_GCODE_RELEASE_REFUSED',
        message: `Refusing releasable G-code emission: artifact policyState="${artifact.policyState}", notForProduction=${String(artifact.notForProduction)}.`,
        details: {
          policyState: artifact.policyState,
          blockingReasons: artifact.blockingReasons,
          verification: artifact.verification,
        },
      });
    }
    if (input.requireDeclaredOffsets === true && artifact.undeclaredAssumptions.length > 0) {
      throw new CliRefusalError({
        code: 'CAM_OFFSETS_UNDECLARED',
        message: `Refusing releasable G-code emission: ${artifact.undeclaredAssumptions.length} undeclared WCS/tool offset assumption(s) present.`,
        details: {
          undeclaredAssumptions: artifact.undeclaredAssumptions,
        },
      });
    }
  }

  let outPath: string | undefined;
  if (typeof input.out === 'string' && input.out.trim().length > 0) {
    outPath = writeAtomicBytes(input.out.trim(), Buffer.from(artifact.gcode, 'utf8')).path;
  }

  return {
    schema: CAM_EMIT_GCODE_SCHEMA,
    ok: true,
    partName: wp.partName,
    machineId: workflow.machineId,
    dialect: workflow.dialect,
    postId: workflow.postId,
    jobHash: artifact.jobHash,
    requestedTier,
    policyState: artifact.policyState,
    notForProduction: artifact.notForProduction,
    bindingValid: binding.valid,
    gcodeSha256: artifact.gcodeSha256,
    evidenceSha256: artifact.evidenceSha256,
    releaseBundleSha256: artifact.releaseBundleSha256,
    stockBoundsMM: {
      min: [stock.minX, stock.minY, stock.stockBottomZMM],
      max: [stock.maxX, stock.maxY, stock.stockTopZMM],
    },
    verification: {
      allPassed: artifact.verification.allPassed,
      zmap: { ...artifact.verification.zmap },
      clearance: { ...artifact.verification.clearance },
      replay: { ...artifact.verification.replay },
    },
    blockingReasons: artifact.blockingReasons,
    undeclaredAssumptions: artifact.undeclaredAssumptions,
    gcode: artifact.gcode,
    ...(outPath ? { out: outPath } : {}),
  };
}
