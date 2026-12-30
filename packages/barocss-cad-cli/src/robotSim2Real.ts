/**
 * BaroCAD -> Sim2Real Robotics Exporter (`export_usd` / `export_urdf` / `export_mjcf` with
 * `multi_convex` collision decomposition) + Direct `.barocad` Robotics Analysis +
 * `#4928` Stop-for-Review `annotate_review` & External Motion-Clip Verification (`Part of #3459, #4928`).
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { convexHull } from '@barocss/cad';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc, placeBody, type BodyResult, type EvalResult } from '@barocss/cad-model/engine/evaluate';
import { eulerOf, rotationMatrix } from '@barocss/cad-model/engine/placement';
import { isRefusal } from '@barocss/cad-model/engine/refusal';
import {
  composeInto,
  exportMjcf,
  exportUrdf,
  forwardKinematics,
  gravityIn,
  gravityJson,
  gravityTorques,
  importMjcfToStudioDoc,
  importUrdfToStudioDoc,
  jointValuesIn,
  jointValuesOut,
  linkBodies,
  linkMasses,
  moveJson,
  moveTorques,
  pathClearanceJson,
  PUBLIC_GRAVITY,
  readMjcf,
  readUrdf,
  sizeActuators,
  sizeCoupled,
  sweepLinks,
  sweepPath,
  treeInertia,
  withoutCams,
  type JointTree,
  type LinkInertia,
  type MjcfExportOptions,
  type Motor,
  type MultiConvexOptions,
  type Reducer,
  type RobotCollisionMode,
  type SweepLink,
  type UrdfExportOptions,
  type UrdfPart,
} from '@barocss/cad-model/robot';
import { exportUsd, type UsdExportOptions } from '@barocss/cad-model/robot/usd';
import { partsOf, robotViewOf, treeOf, type RobotView } from '@barocss/cad-model/robot/verbs';
import { moveArgs } from '@barocss/cad-model/robot/native/duty';
import { isHiddenEntryName } from './mcpHardening.ts';
import { isPlainRecord } from './pathGuard.ts';
import { CliRefusalError, loadBcadDocument, roundNum, writeAtomicBytes } from './refusal.ts';
import {
  ROBOT_MCP_REFUSAL_CODES,
  validateRobotInputSafety,
  type RobotExportBinaryFile,
  type RobotExportHashes,
} from './robotMcpTools.ts';

export { type MultiConvexOptions };

export const ROBOT_USD_EXPORT_SCHEMA = 'barocss-robot-usd-export' as const;
export const ROBOT_ANNOTATE_REVIEW_SCHEMA = 'barocss-robot-annotate-review' as const;

export const CLI_ROBOT_COLLISION_MODES = [
  'box',
  'convex_hull',
  'multi_convex',
  'exact_mesh',
] as const;
export type CliRobotCollisionMode = (typeof CLI_ROBOT_COLLISION_MODES)[number];

export const ROBOT_REVIEW_REFUSAL_CODES = {
  REVIEW_REQUIRED: 'REVIEW_REQUIRED',
  REVIEW_TOKEN_MISMATCH: 'REVIEW_TOKEN_MISMATCH',
  INVALID_CLIP: 'ROBOT_INVALID_MOTION_CLIP',
  USD_EXPORT_REFUSED: 'ROBOT_USD_EXPORT_REFUSED',
} as const;

interface BarocadRobotAssemblyLike {
  readonly robot: StudioDoc['robot'];
  readonly tree: JointTree;
  readonly partOf: (part: string) => UrdfPart | null;
  readonly urdfOptions: UrdfExportOptions;
  readonly mjcfOptions: MjcfExportOptions;
}

export interface BarocadRobotRuntime {
  readonly compileBarocad: (source: string) => {
    readonly ok: boolean;
    readonly doc?: StudioDoc;
    readonly errors?: readonly string[];
    readonly mates?: readonly unknown[];
    readonly parts?: readonly string[];
    readonly evalResult?: EvalResult;
  };
  readonly buildBarocadRobot: (compiled: unknown) => BarocadRobotAssemblyLike;
}

let cachedBarocadRobotRuntime: BarocadRobotRuntime | null | undefined;

async function tryLoadBarocadRobotRuntime(): Promise<BarocadRobotRuntime | null> {
  if (cachedBarocadRobotRuntime) return cachedBarocadRobotRuntime;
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
      const mod = (await import(specifier)) as Partial<BarocadRobotRuntime>;
      if (typeof mod.compileBarocad === 'function' && typeof mod.buildBarocadRobot === 'function') {
        cachedBarocadRobotRuntime = {
          compileBarocad: mod.compileBarocad,
          buildBarocadRobot: mod.buildBarocadRobot,
        };
        return cachedBarocadRobotRuntime;
      }
    } catch {
      // Try next candidate
    }
  }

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
      const tmp = mkdtempSync(join(tmpdir(), 'barocss-barocad-robot-rt-'));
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
        const mod = (await import(pathToFileURL(outFile).href)) as Partial<BarocadRobotRuntime>;
        if (typeof mod.compileBarocad === 'function' && typeof mod.buildBarocadRobot === 'function') {
          cachedBarocadRobotRuntime = {
            compileBarocad: mod.compileBarocad,
            buildBarocadRobot: mod.buildBarocadRobot,
          };
          return cachedBarocadRobotRuntime;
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

function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex');
}

export function validateCliCollisionMode(
  raw: unknown,
  label = 'collisionMode',
): CliRobotCollisionMode | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || !(CLI_ROBOT_COLLISION_MODES as readonly string[]).includes(raw)) {
    throw new CliRefusalError({
      code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
      message: `${label} must be one of ${CLI_ROBOT_COLLISION_MODES.join(', ')} (got "${String(raw)}").`,
    });
  }
  return raw as CliRobotCollisionMode;
}

export interface RobotAssemblyInput {
  readonly source?: string;
  readonly docPath?: string;
  readonly urdf?: string;
  readonly mjcf?: string;
  readonly doc?: StudioDoc;
  readonly barocadRuntime?: BarocadRobotRuntime;
}

export interface ResolvedRobotAssembly {
  readonly sourceKind: 'barocad' | 'bcad' | 'urdf' | 'mjcf' | 'doc';
  readonly doc: StudioDoc;
  readonly tree: JointTree;
  readonly partOf: (part: string) => UrdfPart | null;
  readonly urdfOptions: UrdfExportOptions;
  readonly mjcfOptions: MjcfExportOptions;
  readonly view?: RobotView;
  readonly importWarnings: readonly string[];
}

async function evalStudioDocForRobot(doc: StudioDoc): Promise<RobotView> {
  const evaluate = async (d: StudioDoc): Promise<EvalResult | null> =>
    d.nodes.length ? evaluateDoc(d, 0, 8, false) : null;
  const ev = doc.nodes.length ? evaluateDoc(doc, 0, 8, false) : null;
  const bodies: readonly BodyResult[] = ev && ev.ok ? ev.bodies : [];
  return robotViewOf(doc, bodies, evaluate);
}

/**
 * Resolves a `.barocad` source/file, `.bcad` document, imported URDF/MJCF XML, or live `StudioDoc`
 * into an export- and analysis-ready `ResolvedRobotAssembly`.
 */
export async function resolveRobotAssembly(input: RobotAssemblyInput): Promise<ResolvedRobotAssembly> {
  const compileBarocadText = async (sourceText: string): Promise<ResolvedRobotAssembly> => {
    const rt = input.barocadRuntime ?? (await tryLoadBarocadRobotRuntime());
    if (!rt) {
      throw new CliRefusalError({
        code: 'BAROCAD_RUNTIME_UNAVAILABLE',
        message: 'Unable to load @barocss/barocad compiler to build articulated robot from .barocad source.',
      });
    }
    const compiled = rt.compileBarocad(sourceText);
    if (!compiled.ok || !compiled.doc) {
      throw new CliRefusalError({
        code: 'BAROCAD_COMPILE_FAILED',
        message: `Failed to compile .barocad robot: ${(compiled.errors ?? ['unknown error']).join('; ')}`,
      });
    }
    const built = rt.buildBarocadRobot(compiled);
    return {
      sourceKind: 'barocad',
      doc: compiled.doc,
      tree: built.tree,
      partOf: built.partOf,
      urdfOptions: built.urdfOptions,
      mjcfOptions: built.mjcfOptions,
      importWarnings: [],
    };
  };

  if (typeof input.source === 'string' && input.source.trim().length > 0) {
    return compileBarocadText(input.source);
  }
  if (typeof input.urdf === 'string' && input.urdf.trim().length > 0) {
    const imported = importUrdfToStudioDoc(input.urdf);
    const view = await evalStudioDocForRobot(imported.doc);
    return {
      sourceKind: 'urdf',
      doc: imported.doc,
      tree: treeOf(view),
      partOf: partsOf(view),
      urdfOptions: {},
      mjcfOptions: {},
      view,
      importWarnings: [],
    };
  }
  if (typeof input.mjcf === 'string' && input.mjcf.trim().length > 0) {
    const imported = importMjcfToStudioDoc(input.mjcf);
    const view = await evalStudioDocForRobot(imported.doc);
    return {
      sourceKind: 'mjcf',
      doc: imported.doc,
      tree: treeOf(view),
      partOf: partsOf(view),
      urdfOptions: {},
      mjcfOptions: {},
      view,
      importWarnings: [],
    };
  }
  if (typeof input.docPath === 'string' && input.docPath.trim().length > 0) {
    const abs = resolve(input.docPath.trim());
    if (!existsSync(abs)) {
      throw new CliRefusalError({ code: 'FILE_NOT_FOUND', message: `Robot file not found: ${input.docPath}` });
    }
    const lower = abs.toLowerCase();
    if (lower.endsWith('.barocad')) {
      return compileBarocadText(readFileSync(abs, 'utf8'));
    }
    if (lower.endsWith('.urdf')) {
      const imported = importUrdfToStudioDoc(readFileSync(abs, 'utf8'));
      const view = await evalStudioDocForRobot(imported.doc);
      return {
        sourceKind: 'urdf',
        doc: imported.doc,
        tree: treeOf(view),
        partOf: partsOf(view),
        urdfOptions: {},
        mjcfOptions: {},
        view,
        importWarnings: [],
      };
    }
    if (lower.endsWith('.xml') || lower.endsWith('.mjcf')) {
      const imported = importMjcfToStudioDoc(readFileSync(abs, 'utf8'));
      const view = await evalStudioDocForRobot(imported.doc);
      return {
        sourceKind: 'mjcf',
        doc: imported.doc,
        tree: treeOf(view),
        partOf: partsOf(view),
        urdfOptions: {},
        mjcfOptions: {},
        view,
        importWarnings: [],
      };
    }
    const loaded = await loadBcadDocument(abs, { writeBackupOnMigrate: false });
    if (!loaded.ok) throw new CliRefusalError(loaded.refusal);
    const view = await evalStudioDocForRobot(loaded.doc);
    return {
      sourceKind: 'bcad',
      doc: loaded.doc,
      tree: treeOf(view),
      partOf: partsOf(view),
      urdfOptions: {},
      mjcfOptions: {},
      view,
      importWarnings: [],
    };
  }
  if (input.doc) {
    const view = await evalStudioDocForRobot(input.doc);
    return {
      sourceKind: 'doc',
      doc: input.doc,
      tree: treeOf(view),
      partOf: partsOf(view),
      urdfOptions: {},
      mjcfOptions: {},
      view,
      importWarnings: [],
    };
  }
  throw new CliRefusalError({
    code: ROBOT_MCP_REFUSAL_CODES.INVALID_INPUT,
    message: 'Robot action requires `source` (.barocad), `docPath`, `urdf`, `mjcf`, or an active session document.',
  });
}

// ---------------------------------------------------------------------------
// Part A: Sim2Real Exporters (`export_usd`, `export_urdf`, `export_mjcf`)
// ---------------------------------------------------------------------------

export interface ExportRobotUsdOptions {
  readonly name?: string;
  readonly collisionMode?: CliRobotCollisionMode;
  readonly multiConvex?: MultiConvexOptions;
  readonly leaveOut?: readonly 'cam'[];
  readonly out?: string;
}

export interface ExportRobotUsdReport {
  readonly schema: typeof ROBOT_USD_EXPORT_SCHEMA;
  readonly ok: true;
  readonly format: 'usd';
  readonly sourceKind: ResolvedRobotAssembly['sourceKind'];
  readonly name: string;
  readonly collisionMode: RobotCollisionMode;
  readonly usda: string;
  readonly usdaSha256: string;
  readonly bytes: number;
  readonly linkCount: number;
  readonly jointCount: number;
  readonly collisionPrimCount: number;
  readonly multiConvexHullCount: number;
  readonly names: { readonly links: Record<string, string>; readonly joints: Record<string, string> };
  readonly notes: readonly string[];
  readonly out: string | null;
}

export function exportRobotUsdFromAssembly(
  resolved: ResolvedRobotAssembly,
  options: ExportRobotUsdOptions = {},
): ExportRobotUsdReport {
  const name = options.name?.trim() || 'robot';
  const collisionMode = validateCliCollisionMode(options.collisionMode);
  const w = options.leaveOut?.includes('cam')
    ? withoutCams(resolved.tree)
    : { tree: resolved.tree, notes: [] as string[] };
  const usdOpts: UsdExportOptions | undefined =
    collisionMode !== undefined || options.multiConvex !== undefined
      ? {
          ...(collisionMode ? { collisionMode } : {}),
          ...(options.multiConvex ? { multiConvex: options.multiConvex } : {}),
        }
      : undefined;

  const res = exportUsd(w.tree, resolved.partOf, name, [], usdOpts);
  if (!res.ok) {
    throw new CliRefusalError({
      code: res.refusals[0]?.code ?? ROBOT_REVIEW_REFUSAL_CODES.USD_EXPORT_REFUSED,
      message: `USD refused: ${res.refusals.map(r => `[${r.code}] ${r.message}`).join(' ')}`,
      details: { refusals: res.refusals },
    });
  }

  const notes = w.notes.length ? [...res.notes, ...w.notes] : res.notes;
  const usdaSha256 = sha256Hex(res.usda);
  const bytes = Buffer.byteLength(res.usda, 'utf8');
  const collisionPrimCount = (res.usda.match(/PhysicsCollisionAPI/g) ?? []).length;
  const multiConvexHullCount = (res.usda.match(/def Mesh "collision_\d+"/g) ?? []).length;

  let savedOut: string | null = null;
  if (typeof options.out === 'string' && options.out.trim().length > 0) {
    savedOut = writeAtomicBytes(options.out.trim(), Buffer.from(res.usda, 'utf8')).path;
  }

  return {
    schema: ROBOT_USD_EXPORT_SCHEMA,
    ok: true,
    format: 'usd',
    sourceKind: resolved.sourceKind,
    name,
    collisionMode: collisionMode ?? 'convex_hull',
    usda: res.usda,
    usdaSha256,
    bytes,
    linkCount: Object.keys(res.names.links).length,
    jointCount: Object.keys(res.names.joints).length,
    collisionPrimCount,
    multiConvexHullCount,
    names: res.names,
    notes,
    out: savedOut,
  };
}

function buildBundleHashes(xml: string, files: readonly RobotExportBinaryFile[]): RobotExportHashes {
  const xmlSha256 = sha256Hex(xml);
  const fileHashes = files.map(f => ({
    path: f.path,
    bytes: typeof f.data === 'string' ? Buffer.byteLength(f.data) : f.data.byteLength,
    sha256: sha256Hex(f.data),
  }));
  const canonicalManifest = JSON.stringify({
    xmlSha256,
    files: [...fileHashes].sort((a, b) => a.path.localeCompare(b.path)),
  });
  return { xmlSha256, bundleSha256: sha256Hex(canonicalManifest), files: fileHashes };
}

export function exportRobotUrdfOrMjcfFromAssembly(
  resolved: ResolvedRobotAssembly,
  format: 'urdf' | 'mjcf',
  options: {
    readonly name?: string;
    readonly leaveOut?: readonly 'cam'[];
    readonly collisionMode?: CliRobotCollisionMode;
    readonly multiConvex?: MultiConvexOptions;
    readonly out?: string;
    readonly writeMeshes?: boolean;
    readonly scopeMeshPath?: (targetPath: string) => string;
  } = {},
): {
  readonly content: Record<string, unknown>;
  readonly exportHashes: RobotExportHashes;
  readonly summary: string;
  readonly out: string | null;
  readonly writtenFiles: readonly { readonly path: string; readonly outPath: string; readonly bytes: number; readonly sha256: string }[];
} {
  const name = options.name?.trim() || 'robot';
  const collisionMode = validateCliCollisionMode(options.collisionMode);
  const w = options.leaveOut?.includes('cam')
    ? withoutCams(resolved.tree)
    : { tree: resolved.tree, notes: [] as string[] };

  let xml: string;
  let files: readonly RobotExportBinaryFile[];
  let notes: string[];
  let checkIssues: string[];
  let summary: string;

  if (format === 'mjcf') {
    const mjcfOpts: MjcfExportOptions = {
      ...resolved.mjcfOptions,
      ...(collisionMode ? { collisionMode } : {}),
      ...(options.multiConvex ? { multiConvex: options.multiConvex } : {}),
    };
    const r = exportMjcf(w.tree, resolved.partOf, name, [], mjcfOpts);
    if (!r.ok) {
      throw new CliRefusalError({
        code: r.refusals[0]?.code ?? ROBOT_MCP_REFUSAL_CODES.UNAVAILABLE,
        message: `MJCF refused: ${r.refusals.map(x => `[${x.code}] ${x.message}`).join(' ')}`,
      });
    }
    const check = readMjcf(r.xml, new Set(r.files.map(f => f.path)));
    xml = r.xml;
    files = r.files;
    notes = [...r.notes, ...w.notes];
    checkIssues = check.issues;
    summary = `MJCF: ${check.model.bodies.length} bodies${check.issues.length ? `, ${check.issues.length} issues` : ''}`;
  } else {
    const urdfOpts: UrdfExportOptions = {
      ...resolved.urdfOptions,
      ...(collisionMode ? { collisionMode } : {}),
      ...(options.multiConvex ? { multiConvex: options.multiConvex } : {}),
    };
    const r = exportUrdf(w.tree, resolved.partOf, name, urdfOpts);
    if (!r.ok) {
      throw new CliRefusalError({
        code: r.refusals[0]?.code ?? ROBOT_MCP_REFUSAL_CODES.UNAVAILABLE,
        message: `URDF refused: ${r.refusals.map(x => `[${x.code}] ${x.message}`).join(' ')}`,
      });
    }
    const check = readUrdf(r.urdf, new Set(r.files.map(f => f.path)));
    xml = r.urdf;
    files = r.files;
    notes = [...r.notes, ...w.notes];
    checkIssues = check.issues;
    summary = `URDF: ${check.model.links.length} links, ${check.model.joints.length} joints${check.issues.length ? `, ${check.issues.length} issues` : ''}`;
  }

  const exportHashes = buildBundleHashes(xml, files);
  let savedOut: string | null = null;
  const writtenFiles: Array<{ path: string; outPath: string; bytes: number; sha256: string }> = [];

  if (typeof options.out === 'string' && options.out.trim().length > 0) {
    const outPath = options.out.trim();
    const outDir = dirname(outPath);
    const writeMeshes = options.writeMeshes !== false;
    const validatedTargets: Array<{ file: RobotExportBinaryFile; targetPath: string }> = [];
    if (writeMeshes) {
      for (const f of files) {
        const rel = f.path.trim();
        const segs = rel.split(/[\\/]+/);
        if (
          !rel
          || rel.includes('\0')
          || isAbsolute(rel)
          || segs.some(seg => !seg || seg === '.' || seg === '..' || isHiddenEntryName(seg))
        ) {
          throw new CliRefusalError({
            code: 'FILE_SCOPE_DENIED',
            message: `Refusing unsafe mesh bundle path "${f.path}" during export_${format}.`,
            details: { path: f.path },
          });
        }
        const candidate = join(outDir, rel);
        const scoped = options.scopeMeshPath ? options.scopeMeshPath(candidate) : candidate;
        validatedTargets.push({ file: f, targetPath: scoped });
      }
    }
    const writtenXml = writeAtomicBytes(outPath, Buffer.from(xml, 'utf8'));
    savedOut = writtenXml.path;
    for (const { file, targetPath } of validatedTargets) {
      const buf = typeof file.data === 'string' ? Buffer.from(file.data, 'utf8') : file.data;
      const wMesh = writeAtomicBytes(targetPath, buf);
      writtenFiles.push({
        path: file.path,
        outPath: wMesh.path,
        bytes: wMesh.bytes,
        sha256: wMesh.sha256,
      });
    }
  }

  const content: Record<string, unknown> = {
    ...(format === 'mjcf' ? { mjcf: xml } : { urdf: xml }),
    collisionMode: collisionMode ?? 'convex_hull',
    files: files.map(f => ({
      path: f.path,
      bytes: typeof f.data === 'string' ? Buffer.byteLength(f.data) : f.data.byteLength,
    })),
    notes,
    check: checkIssues,
  };
  return { content, exportHashes, summary, out: savedOut, writtenFiles };
}

// ---------------------------------------------------------------------------
// Direct `.barocad` / ResolvedRobotAssembly Robotics Analysis Helpers
// ---------------------------------------------------------------------------

function buildSweepLinksFromAssembly(resolved: ResolvedRobotAssembly): SweepLink[] {
  const worldBodies = new Map<string, readonly BodyResult[]>();
  for (const link of resolved.tree.links) {
    if (link.part === null) continue;
    const part = resolved.partOf(link.part);
    if (!part) continue;
    const isIdentity =
      part.position.every(v => Math.abs(v) < 1e-12) && part.rotation.every(v => Math.abs(v) < 1e-12);
    if (isIdentity) {
      worldBodies.set(link.part, part.bodies);
    } else {
      const R = rotationMatrix([part.rotation[0], part.rotation[1], part.rotation[2]]);
      const t: [number, number, number] = [part.position[0], part.position[1], part.position[2]];
      worldBodies.set(
        link.part,
        part.bodies.map(b =>
          placeBody(
            {
              ...b,
              mesh: {
                ...b.mesh,
                positions: b.mesh.positions.slice(),
                normals: b.mesh.normals.slice(),
                edgeLines: b.mesh.edgeLines.slice(),
              },
            },
            R,
            t,
          ),
        ),
      );
    }
  }
  return sweepLinks(resolved.tree, p => worldBodies.get(p), pts => convexHull(pts).positions);
}

/**
 * Runs read-only robotics analysis verbs directly on a `ResolvedRobotAssembly`
 * (including `.barocad` assemblies lowered via `buildBarocadRobot`).
 */
export function runAssemblyRobotAnalysis(
  resolved: ResolvedRobotAssembly,
  toolName: string,
  args: Record<string, unknown>,
): { readonly content: unknown; readonly summary: string } {
  const tree = resolved.tree;
  const r6 = (v: number) => Math.round(v * 1e6) / 1e6 + 0;

  if (toolName === 'get_joints' || toolName === 'robot_list_joints') {
    const content = {
      base: tree.base,
      links: tree.links.map(l => ({ id: l.id, name: l.name, part: l.part })),
      joints: tree.joints.map(j => ({
        key: j.key,
        type: j.type,
        parent: j.parent,
        child: j.child,
        axis: j.axis,
        origin: j.origin,
        ...(j.limit?.lower !== undefined ? { lower: j.type === 'prismatic' ? j.limit.lower : r6(j.limit.lower * (180 / Math.PI)) } : {}),
        ...(j.limit?.upper !== undefined ? { upper: j.type === 'prismatic' ? j.limit.upper : r6(j.limit.upper * (180 / Math.PI)) } : {}),
        ...(j.limit?.effort !== undefined ? { effort: j.limit.effort } : {}),
        ...(j.limit?.velocity !== undefined ? { velocity: j.type === 'prismatic' ? j.limit.velocity : r6(j.limit.velocity * (180 / Math.PI)) } : {}),
        ...(j.mimic ? { mimic: j.mimic } : {}),
      })),
      loops: tree.loops,
      couplings: tree.couplings,
      problems: tree.problems,
    };
    return {
      content,
      summary: `${tree.joints.length} joints, ${tree.loops.length} loops, ${tree.problems.length} problems`,
    };
  }

  if (toolName === 'link_inertia') {
    const inertia = treeInertia(tree, resolved.partOf);
    return {
      content: { links: inertia },
      summary: `${inertia.length} links inertia computed`,
    };
  }

  if (toolName === 'forward_kinematics' || toolName === 'set_pose') {
    const rawValues = args.values ?? {};
    if (!isPlainRecord(rawValues) || Object.values(rawValues).some(v => typeof v !== 'number' || !Number.isFinite(v))) {
      throw new CliRefusalError({ code: ROBOT_MCP_REFUSAL_CODES.BAD_VALUES, message: '"values" must map joint keys to finite numbers.' });
    }
    const knownKeys = new Set(tree.joints.map(j => j.key));
    const unknown = Object.keys(rawValues).filter(k => !knownKeys.has(k));
    if (unknown.length > 0) {
      throw new CliRefusalError({
        code: ROBOT_MCP_REFUSAL_CODES.JOINT_UNKNOWN,
        message: `Unknown joint key(s): ${unknown.join(', ')}; joints: ${[...knownKeys].join(', ') || 'none'}.`,
      });
    }
    const qIn = jointValuesIn(tree, rawValues as Record<string, number>);
    const fk = forwardKinematics(tree, qIn);
    const links = tree.links
      .filter(l => l.part !== null)
      .flatMap(l => {
        const m = fk.motions.get(l.id);
        if (!m) return [];
        const p = resolved.partOf(l.part!);
        const M = {
          R: Float64Array.from(p ? rotationMatrix([p.rotation[0], p.rotation[1], p.rotation[2]]) : [1, 0, 0, 0, 1, 0, 0, 0, 1]),
          t: Float64Array.from(p ? p.position : [0, 0, 0]),
        };
        const pose = composeInto({ R: new Float64Array(9), t: new Float64Array(3) }, m, M);
        return [{ link: l.id, name: l.name, position: [...pose.t].map(r6), rotation: eulerOf([...pose.R] as never).map(r6) }];
      });
    const valuesOut = jointValuesOut(tree, fk.values);
    return {
      content: { values: valuesOut, links, out_of_limits: fk.outOfLimits },
      summary: `${links.length} links placed`,
    };
  }

  if (toolName === 'gravity_torques') {
    const rawValues = args.values ?? {};
    if (!isPlainRecord(rawValues) || Object.values(rawValues).some(v => typeof v !== 'number' || !Number.isFinite(v))) {
      throw new CliRefusalError({ code: ROBOT_MCP_REFUSAL_CODES.BAD_VALUES, message: '"values" must map joint keys to finite numbers.' });
    }
    const knownKeys = new Set(tree.joints.map(j => j.key));
    const unknown = Object.keys(rawValues).filter(k => !knownKeys.has(k));
    if (unknown.length > 0) {
      throw new CliRefusalError({
        code: ROBOT_MCP_REFUSAL_CODES.JOINT_UNKNOWN,
        message: `Unknown joint key(s): ${unknown.join(', ')}.`,
      });
    }
    const gRaw = args.g === undefined ? [0, 0, -PUBLIC_GRAVITY] : args.g;
    if (!Array.isArray(gRaw) || gRaw.length !== 3 || gRaw.some(x => typeof x !== 'number' || !Number.isFinite(x))) {
      throw new CliRefusalError({ code: ROBOT_MCP_REFUSAL_CODES.BAD_VALUES, message: '"g" must be [x, y, z] finite mm/s².' });
    }
    const siG = gravityIn(gRaw as [number, number, number]);
    const qIn = jointValuesIn(tree, rawValues as Record<string, number>);
    const raw = gravityTorques(tree, linkMasses(tree, resolved.partOf), qIn, siG);
    const out = gravityJson(tree, raw, siG);
    return { content: out, summary: `gravity torques computed for ${tree.joints.length} joints` };
  }

  if (toolName === 'motion_torques') {
    const mv = moveArgs(tree, args);
    if ('error' in mv) {
      throw new CliRefusalError({ code: ROBOT_MCP_REFUSAL_CODES.BAD_VALUES, message: mv.error });
    }
    const gRaw = args.g === undefined ? [0, 0, -PUBLIC_GRAVITY] : args.g;
    if (!Array.isArray(gRaw) || gRaw.length !== 3 || gRaw.some(x => typeof x !== 'number' || !Number.isFinite(x))) {
      throw new CliRefusalError({ code: ROBOT_MCP_REFUSAL_CODES.BAD_VALUES, message: '"g" must be [x, y, z] finite mm/s².' });
    }
    const siG = gravityIn(gRaw as [number, number, number]);
    const res = moveTorques(tree, linkBodies(tree, resolved.partOf), mv.from, mv.to, mv.profile, mv.limits, siG);
    const out = moveJson(tree, res, siG);
    return { content: out, summary: `motion torques (${mv.profile}, ${r6(res.duration)} s)` };
  }

  if (toolName === 'size_actuators') {
    const mv = moveArgs(tree, args);
    if ('error' in mv) {
      throw new CliRefusalError({ code: ROBOT_MCP_REFUSAL_CODES.BAD_VALUES, message: mv.error });
    }
    const bodies = linkBodies(tree, resolved.partOf);
    const so = {
      motors: Array.isArray(args.motors) ? (args.motors as readonly Motor[]) : [],
      reducers: Array.isArray(args.reducers) ? (args.reducers as readonly Reducer[]) : [],
      ...(typeof args.dwell === 'number' ? { dwell: args.dwell } : {}),
      ...(typeof args.serviceLife === 'number' ? { life: args.serviceLife } : {}),
      ...(typeof args.inertia_ratio_max === 'number' ? { inertiaRatio: args.inertia_ratio_max } : {}),
      ...(typeof args.stopDeceleration === 'number' ? { estop: args.stopDeceleration } : {}),
    };
    const coupled = args.coupled === true;
    const cs = coupled ? sizeCoupled(tree, bodies, mv.from, mv.to, mv.profile, mv.limits, so) : null;
    const sizing = cs ? cs.sizing : sizeActuators(tree, bodies, mv.from, mv.to, mv.profile, mv.limits, so);
    return { content: { sizing, ...(cs ? { coupled: cs } : {}) }, summary: `actuators sized` };
  }

  if (toolName === 'sweep_path') {
    const fromRaw = (args.from ?? {}) as Record<string, number>;
    const toRaw = (args.to ?? {}) as Record<string, number>;
    const qFrom = jointValuesIn(tree, fromRaw);
    const qTo = jointValuesIn(tree, toRaw);
    const links = buildSweepLinksFromAssembly(resolved);
    const r = sweepPath(tree, links, qFrom, qTo);
    return {
      content: {
        clear: r.clear,
        ...(r.contact ? { contact: { s: r6(r.contact.s), links: r.contact.links, values: jointValuesOut(tree, r.contact.values) } } : {}),
        minClearance: pathClearanceJson(r.minClearance),
        samples: r.samples,
        pairs: r.pairs.length,
        skipped: r.skipped,
        designed: r.designed,
      },
      summary: r.clear ? `clear (${r.samples} steps)` : `contact ${r.contact?.links.join('–') ?? 'exhausted'}`,
    };
  }

  if (toolName === 'check_path') {
    const motionName = typeof args.motion === 'string' ? args.motion.trim() : '';
    const motionsList = resolved.doc.robot?.motions;
    const stored = Array.isArray(motionsList)
      ? motionsList.find(m => m.name === motionName)
      : undefined;
    const storedWaypoints = stored?.path?.waypoints;
    if (!stored || !Array.isArray(storedWaypoints) || storedWaypoints.length < 2) {
      throw new CliRefusalError({
        code: ROBOT_MCP_REFUSAL_CODES.MOTION_UNKNOWN,
        message: `Stored motion "${motionName}" not found or has fewer than 2 waypoints.`,
      });
    }
    const links = buildSweepLinksFromAssembly(resolved);
    let clear = true;
    let samples = 0;
    let minClearanceMm: number | null = null;
    let firstContact: { segment: number; s: number; links: [string, string] } | null = null;
    for (let i = 0; i < storedWaypoints.length - 1; i++) {
      const wp0 = storedWaypoints[i];
      const wp1 = storedWaypoints[i + 1];
      const q0 = jointValuesIn(tree, wp0);
      const q1 = jointValuesIn(tree, wp1);
      const seg = sweepPath(tree, links, q0, q1);
      samples += seg.samples;
      if (seg.minClearance && (minClearanceMm === null || seg.minClearance.mm < minClearanceMm)) {
        minClearanceMm = seg.minClearance.mm;
      }
      if (!seg.clear) {
        clear = false;
        if (!firstContact && seg.contact) {
          firstContact = { segment: i, s: r6(seg.contact.s), links: seg.contact.links };
        }
        break;
      }
    }
    return {
      content: {
        motion: motionName,
        clear,
        samples,
        minClearanceMm: minClearanceMm !== null ? r6(minClearanceMm) : null,
        ...(firstContact ? { contact: firstContact } : {}),
      },
      summary: clear ? `clear (${samples} steps)` : `contact in segment ${firstContact?.segment ?? 0}`,
    };
  }

  throw new CliRefusalError({
    code: ROBOT_MCP_REFUSAL_CODES.UNKNOWN_TOOL,
    message: `Unsupported .barocad robotics analysis tool "${toolName}".`,
  });
}

// ---------------------------------------------------------------------------
// Part B: #4928 Stop-for-Review `annotate_review` & External Motion-Clip Verification
// ---------------------------------------------------------------------------

export interface RobotAnnotateWarning {
  readonly code:
    | 'UNBOUNDED_JOINT'
    | 'MISSING_ACTUATOR_LIMITS'
    | 'ZERO_OR_TINY_MASS'
    | 'CLOSED_LOOP_DETECTED'
    | 'TREE_PROBLEM'
    | 'IMPORT_WARNING';
  readonly target: string;
  readonly message: string;
}

export interface RobotAnnotateJointSpec {
  readonly key: string;
  readonly type: string;
  readonly parent: string;
  readonly child: string;
  readonly axis: readonly [number, number, number];
  readonly originMM: readonly [number, number, number];
  readonly unit: 'deg' | 'mm' | 'fixed';
  readonly lower: number | null;
  readonly upper: number | null;
  readonly effort: number | null;
  readonly velocity: number | null;
  readonly mimic: { readonly joint: string; readonly multiplier: number; readonly offset: number } | null;
}

export interface RobotAnnotateLinkSpec {
  readonly id: string;
  readonly name: string;
  readonly isBase: boolean;
  readonly isDummy: boolean;
  readonly massKg: number;
  readonly comM: readonly [number, number, number] | null;
}

export interface RobotAnnotateProposeReport {
  readonly schema: typeof ROBOT_ANNOTATE_REVIEW_SCHEMA;
  readonly version: 1;
  readonly mode: 'propose';
  readonly status: 'awaiting_review';
  readonly sourceKind: ResolvedRobotAssembly['sourceKind'];
  readonly base: string;
  readonly reviewToken: string;
  readonly linkCount: number;
  readonly jointCount: number;
  readonly movingJointCount: number;
  readonly links: readonly RobotAnnotateLinkSpec[];
  readonly joints: readonly RobotAnnotateJointSpec[];
  readonly warnings: readonly RobotAnnotateWarning[];
  readonly summary: string;
}

export interface RobotExternalMotionVerifyInput {
  readonly approvedReviewToken?: string;
  readonly waypoints?: readonly Record<string, number>[];
  readonly durationS?: number;
  readonly dtS?: number;
  readonly profile?: 'trapezoid' | 's-curve';
  readonly g?: readonly [number, number, number];
}

export interface RobotExternalMotionSegmentReport {
  readonly segmentIndex: number;
  readonly durationS: number;
  readonly clear: boolean;
  readonly minClearanceMm: number | null;
  readonly contact: { readonly s: number; readonly links: readonly [string, string] } | null;
  readonly samples: number;
  readonly jointPeakTorques: Readonly<Record<string, {
    readonly peak: number;
    readonly rms: number;
    readonly unit: 'N·m' | 'N';
    readonly ratedEffort: number | null;
    readonly utilization: number | null;
    readonly withinEffortLimit: boolean;
  }>>;
}

export interface RobotAnnotateVerifyMotionReport {
  readonly schema: typeof ROBOT_ANNOTATE_REVIEW_SCHEMA;
  readonly version: 1;
  readonly mode: 'verify_motion';
  readonly status: 'verified' | 'failed';
  readonly passed: boolean;
  readonly sourceKind: ResolvedRobotAssembly['sourceKind'];
  readonly base: string;
  readonly reviewToken: string;
  readonly waypointCount: number;
  readonly segmentCount: number;
  readonly totalDurationS: number;
  readonly profile: 'trapezoid' | 's-curve';
  readonly clearance: {
    readonly allClear: boolean;
    readonly globalMinClearanceMm: number | null;
    readonly collisionSegments: readonly number[];
  };
  readonly torques: {
    readonly effortLimitsOk: boolean;
    readonly maxEffortUtilization: number | null;
    readonly exceededJoints: readonly string[];
    readonly peakByJoint: Readonly<Record<string, {
      readonly peak: number;
      readonly unit: 'N·m' | 'N';
      readonly ratedEffort: number | null;
      readonly utilization: number | null;
    }>>;
  };
  readonly limitViolations: readonly {
    readonly waypointIndex: number;
    readonly joint: string;
    readonly value: number;
    readonly lower: number | null;
    readonly upper: number | null;
    readonly unit: 'deg' | 'mm';
  }[];
  readonly segments: readonly RobotExternalMotionSegmentReport[];
  readonly summary: string;
}

function buildCanonicalAnnotationPayload(
  resolved: ResolvedRobotAssembly,
): {
  readonly links: readonly RobotAnnotateLinkSpec[];
  readonly joints: readonly RobotAnnotateJointSpec[];
  readonly reviewToken: string;
  readonly inertiaMap: ReadonlyMap<string, LinkInertia>;
} {
  const tree = resolved.tree;
  const inertias = treeInertia(tree, resolved.partOf);
  const inertiaMap = new Map<string, LinkInertia>(inertias.map(li => [li.link, li]));
  const DEG = 180 / Math.PI;

  const links: RobotAnnotateLinkSpec[] = tree.links.map(l => {
    const li = inertiaMap.get(l.id);
    return {
      id: l.id,
      name: l.name,
      isBase: l.id === tree.base,
      isDummy: l.part === null,
      massKg: li ? roundNum(li.massKg, 6) : 0,
      comM: li ? [roundNum(li.comM[0], 6), roundNum(li.comM[1], 6), roundNum(li.comM[2], 6)] : null,
    };
  });

  const joints: RobotAnnotateJointSpec[] = tree.joints.map(j => {
    const isPrismatic = j.type === 'prismatic';
    const isFixed = j.type === 'fixed';
    const unit: 'deg' | 'mm' | 'fixed' = isFixed ? 'fixed' : isPrismatic ? 'mm' : 'deg';
    const scale = isPrismatic ? 1 : DEG;
    return {
      key: j.key,
      type: j.type,
      parent: j.parent,
      child: j.child,
      axis: [roundNum(j.axis[0], 6), roundNum(j.axis[1], 6), roundNum(j.axis[2], 6)],
      originMM: [roundNum(j.origin[0], 4), roundNum(j.origin[1], 4), roundNum(j.origin[2], 4)],
      unit,
      lower: j.limit?.lower !== undefined ? roundNum(j.limit.lower * scale, 6) : null,
      upper: j.limit?.upper !== undefined ? roundNum(j.limit.upper * scale, 6) : null,
      effort: j.limit?.effort !== undefined ? roundNum(j.limit.effort, 6) : null,
      velocity: j.limit?.velocity !== undefined ? roundNum(j.limit.velocity * scale, 6) : null,
      mimic: j.mimic
        ? {
            joint: j.mimic.joint,
            multiplier: roundNum(j.mimic.multiplier, 6),
            offset: roundNum(j.mimic.offset, 6),
          }
        : null,
    };
  });

  const canonical = JSON.stringify({
    schema: ROBOT_ANNOTATE_REVIEW_SCHEMA,
    base: tree.base,
    links: links.map(l => ({ id: l.id, isDummy: l.isDummy, massKg: l.massKg })),
    joints: joints.map(j => ({
      key: j.key,
      type: j.type,
      parent: j.parent,
      child: j.child,
      axis: j.axis,
      originMM: j.originMM,
      lower: j.lower,
      upper: j.upper,
      effort: j.effort,
      velocity: j.velocity,
      mimic: j.mimic,
    })),
  });
  const reviewToken = sha256Hex(canonical);
  return { links, joints, reviewToken, inertiaMap };
}

/**
 * `#4928` Stage 1 (`mode: 'propose'`): Inspects the robot kinematic tree, joint axes, limits,
 * and link masses and returns a Stop-for-Review checkpoint with a deterministic SHA-256 `reviewToken`.
 */
export function proposeRobotAnnotationReview(
  resolved: ResolvedRobotAssembly,
): RobotAnnotateProposeReport {
  const { links, joints, reviewToken } = buildCanonicalAnnotationPayload(resolved);
  const warnings: RobotAnnotateWarning[] = [];

  for (const w of resolved.importWarnings) {
    warnings.push({ code: 'IMPORT_WARNING', target: resolved.tree.base, message: w });
  }
  for (const p of resolved.tree.problems) {
    warnings.push({
      code: 'TREE_PROBLEM',
      target: p.mates?.[0] ?? p.joint ?? resolved.tree.base,
      message: p.message,
    });
  }
  for (const loop of resolved.tree.loops) {
    warnings.push({
      code: 'CLOSED_LOOP_DETECTED',
      target: loop.mates.join(','),
      message: `Closed kinematic loop detected across mates [${loop.mates.join(', ')}] (verify loop closure before motion).`,
    });
  }
  for (const l of links) {
    if (!l.isDummy && l.massKg <= 1e-6) {
      warnings.push({
        code: 'ZERO_OR_TINY_MASS',
        target: l.id,
        message: `Link "${l.id}" has zero or negligible mass (${l.massKg} kg); verify geometry or physicalOverride before inverse dynamics.`,
      });
    }
  }
  for (const j of joints) {
    if (j.type === 'fixed') continue;
    if (j.lower === null || j.upper === null || j.type === 'continuous') {
      warnings.push({
        code: 'UNBOUNDED_JOINT',
        target: j.key,
        message: `Moving joint "${j.key}" (${j.type}) has unbounded travel limits; confirm range before approving motion verification.`,
      });
    }
    if (j.effort === null || j.velocity === null) {
      warnings.push({
        code: 'MISSING_ACTUATOR_LIMITS',
        target: j.key,
        message: `Moving joint "${j.key}" is missing effort or velocity rating; actuator margin checks will be incomplete.`,
      });
    }
  }

  const movingJointCount = joints.filter(j => j.type !== 'fixed').length;
  return {
    schema: ROBOT_ANNOTATE_REVIEW_SCHEMA,
    version: 1,
    mode: 'propose',
    status: 'awaiting_review',
    sourceKind: resolved.sourceKind,
    base: resolved.tree.base,
    reviewToken,
    linkCount: links.length,
    jointCount: joints.length,
    movingJointCount,
    links,
    joints,
    warnings,
    summary: `Stop-for-Review: ${links.length} links, ${movingJointCount} moving joints, ${warnings.length} warning(s); approve reviewToken ${reviewToken.slice(0, 12)}... before verify_motion.`,
  };
}

/**
 * `#4928` Stage 2 (`mode: 'verify_motion'`): Enforces explicit `approvedReviewToken` matching
 * the current robot specification (refusing with `REVIEW_REQUIRED` / `REVIEW_TOKEN_MISMATCH`),
 * then verifies an external joint-space motion clip for joint limits, swept link clearance,
 * and peak/RMS inverse-dynamics actuator torques.
 */
export function verifyExternalMotionClip(
  resolved: ResolvedRobotAssembly,
  input: RobotExternalMotionVerifyInput,
): RobotAnnotateVerifyMotionReport {
  const safetyErr = validateRobotInputSafety(input, 'annotate_review');
  if (safetyErr) {
    throw new CliRefusalError({ code: safetyErr.code, message: safetyErr.message });
  }

  if (typeof input.approvedReviewToken !== 'string' || !input.approvedReviewToken.trim()) {
    throw new CliRefusalError({
      code: ROBOT_REVIEW_REFUSAL_CODES.REVIEW_REQUIRED,
      message: 'verify_motion requires an explicit approvedReviewToken from a prior mode="propose" Stop-for-Review checkpoint.',
    });
  }

  const { joints, reviewToken } = buildCanonicalAnnotationPayload(resolved);
  const suppliedToken = input.approvedReviewToken.trim();
  if (suppliedToken !== reviewToken) {
    throw new CliRefusalError({
      code: ROBOT_REVIEW_REFUSAL_CODES.REVIEW_TOKEN_MISMATCH,
      message: 'approvedReviewToken does not match the current robot joint/mass specification (stale or mismatched review). Re-run mode="propose" and approve the new reviewToken.',
      details: {
        suppliedReviewToken: suppliedToken,
        expectedReviewToken: reviewToken,
      },
    });
  }

  if (!Array.isArray(input.waypoints) || input.waypoints.length < 2) {
    throw new CliRefusalError({
      code: ROBOT_REVIEW_REFUSAL_CODES.INVALID_CLIP,
      message: 'verify_motion requires "waypoints" with at least 2 joint-space pose objects.',
    });
  }
  const tree = resolved.tree;
  const knownJointKeys = new Set(tree.joints.map(j => j.key));
  const jointSpecByKey = new Map(joints.map(j => [j.key, j]));

  for (let wi = 0; wi < input.waypoints.length; wi++) {
    const wp = input.waypoints[wi];
    if (!isPlainRecord(wp)) {
      throw new CliRefusalError({
        code: ROBOT_REVIEW_REFUSAL_CODES.INVALID_CLIP,
        message: `waypoints[${wi}] must be a plain object mapping joint keys to finite numbers.`,
      });
    }
    for (const [k, v] of Object.entries(wp)) {
      if (!knownJointKeys.has(k)) {
        throw new CliRefusalError({
          code: ROBOT_MCP_REFUSAL_CODES.JOINT_UNKNOWN,
          message: `waypoints[${wi}]: unknown joint key "${k}"; joints: ${[...knownJointKeys].join(', ') || 'none'}.`,
        });
      }
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        throw new CliRefusalError({
          code: ROBOT_REVIEW_REFUSAL_CODES.INVALID_CLIP,
          message: `waypoints[${wi}].${k} must be a finite number.`,
        });
      }
    }
  }

  const profile: 'trapezoid' | 's-curve' =
    input.profile === undefined ? 'trapezoid' : input.profile;
  if (profile !== 'trapezoid' && profile !== 's-curve') {
    throw new CliRefusalError({
      code: ROBOT_REVIEW_REFUSAL_CODES.INVALID_CLIP,
      message: `profile must be "trapezoid" or "s-curve" (got "${String(profile)}").`,
    });
  }

  const segmentCount = input.waypoints.length - 1;
  let segmentDurationS: number;
  if (input.dtS !== undefined) {
    if (typeof input.dtS !== 'number' || !Number.isFinite(input.dtS) || input.dtS <= 0) {
      throw new CliRefusalError({
        code: ROBOT_REVIEW_REFUSAL_CODES.INVALID_CLIP,
        message: 'dtS must be a positive finite number in seconds.',
      });
    }
    segmentDurationS = input.dtS;
  } else if (input.durationS !== undefined) {
    if (typeof input.durationS !== 'number' || !Number.isFinite(input.durationS) || input.durationS <= 0) {
      throw new CliRefusalError({
        code: ROBOT_REVIEW_REFUSAL_CODES.INVALID_CLIP,
        message: 'durationS must be a positive finite number in seconds.',
      });
    }
    segmentDurationS = input.durationS / segmentCount;
  } else {
    segmentDurationS = 1.0;
  }

  const gRaw = input.g === undefined ? [0, 0, -PUBLIC_GRAVITY] : input.g;
  if (!Array.isArray(gRaw) || gRaw.length !== 3 || gRaw.some(x => typeof x !== 'number' || !Number.isFinite(x))) {
    throw new CliRefusalError({
      code: ROBOT_REVIEW_REFUSAL_CODES.INVALID_CLIP,
      message: '"g" must be [x, y, z] finite numbers in mm/s².',
    });
  }
  const siG = gravityIn(gRaw as [number, number, number]);

  // 1. Check joint travel limits across all waypoints
  const limitViolations: Array<{
    readonly waypointIndex: number;
    readonly joint: string;
    readonly value: number;
    readonly lower: number | null;
    readonly upper: number | null;
    readonly unit: 'deg' | 'mm';
  }> = [];
  for (let wi = 0; wi < input.waypoints.length; wi++) {
    const wp = input.waypoints[wi] as Record<string, number>;
    for (const [k, rawV] of Object.entries(wp)) {
      const v = Number(rawV);
      const js = jointSpecByKey.get(k);
      if (!js || js.unit === 'fixed') continue;
      const belowLower = js.lower !== null && v < js.lower - 1e-6;
      const aboveUpper = js.upper !== null && v > js.upper + 1e-6;
      if (belowLower || aboveUpper) {
        limitViolations.push({
          waypointIndex: wi,
          joint: k,
          value: roundNum(v, 4),
          lower: js.lower,
          upper: js.upper,
          unit: js.unit,
        });
      }
    }
  }

  // 2. Sweep each consecutive segment for link collisions & inverse-dynamics peak torques
  const sweepLinkList = buildSweepLinksFromAssembly(resolved);
  const bodiesMap = linkBodies(tree, resolved.partOf);
  const segments: RobotExternalMotionSegmentReport[] = [];
  const collisionSegments: number[] = [];
  let globalMinClearanceMm: number | null = null;
  let allClear = true;

  const peakByJoint: Record<string, {
    peak: number;
    unit: 'N·m' | 'N';
    ratedEffort: number | null;
    utilization: number | null;
  }> = {};
  const exceededJointsSet = new Set<string>();
  let maxEffortUtilization: number | null = null;

  for (let si = 0; si < segmentCount; si++) {
    const wpA = input.waypoints[si];
    const wpB = input.waypoints[si + 1];
    const qA = jointValuesIn(tree, wpA);
    const qB = jointValuesIn(tree, wpB);

    const sweepRes = sweepPath(tree, sweepLinkList, qA, qB);
    if (!sweepRes.clear) {
      allClear = false;
      collisionSegments.push(si);
    }
    const segMinClr = sweepRes.minClearance ? roundNum(sweepRes.minClearance.mm, 4) : null;
    if (segMinClr !== null && (globalMinClearanceMm === null || segMinClr < globalMinClearanceMm)) {
      globalMinClearanceMm = segMinClr;
    }

    // Derive synchronized trapezoidal/s-curve velocity & accel limits for segmentDurationS
    const dynRes = moveTorques(
      tree,
      bodiesMap,
      qA,
      qB,
      profile,
      (key: string) => {
        const dq = Math.abs((qB[key] ?? 0) - (qA[key] ?? 0));
        // 1/3 accel, 1/3 cruise, 1/3 decel trapezoid -> v = 1.5 * dq / T, a = 4.5 * dq / T^2
        const vMin = 1e-3;
        const velocity = Math.max(vMin, (1.5 * dq) / segmentDurationS);
        const acceleration = Math.max(vMin * 2, (4.5 * dq) / (segmentDurationS * segmentDurationS));
        const jerk = Math.max(vMin * 4, (27 * dq) / (segmentDurationS * segmentDurationS * segmentDurationS));
        return { velocity, acceleration, ...(profile === 's-curve' ? { jerk } : {}) };
      },
      siG,
    );

    const jointPeakTorques: Record<string, {
      readonly peak: number;
      readonly rms: number;
      readonly unit: 'N·m' | 'N';
      readonly ratedEffort: number | null;
      readonly utilization: number | null;
      readonly withinEffortLimit: boolean;
    }> = {};

    for (const j of tree.joints) {
      if (j.type === 'fixed') continue;
      const stats = dynRes.joints[j.key];
      const peak = stats ? roundNum(Math.abs(stats.peak), 6) : 0;
      const rms = stats ? roundNum(Math.abs(stats.rms), 6) : 0;
      const unit: 'N·m' | 'N' = j.type === 'prismatic' ? 'N' : 'N·m';
      const ratedEffort = j.limit?.effort !== undefined && j.limit.effort > 0 ? roundNum(j.limit.effort, 6) : null;
      const utilization = ratedEffort !== null ? roundNum(peak / ratedEffort, 6) : null;
      const withinEffortLimit = utilization === null || utilization <= 1 + 1e-6;
      if (!withinEffortLimit) exceededJointsSet.add(j.key);
      if (utilization !== null && (maxEffortUtilization === null || utilization > maxEffortUtilization)) {
        maxEffortUtilization = utilization;
      }

      jointPeakTorques[j.key] = { peak, rms, unit, ratedEffort, utilization, withinEffortLimit };
      const existing = peakByJoint[j.key];
      if (!existing || peak > existing.peak) {
        peakByJoint[j.key] = { peak, unit, ratedEffort, utilization };
      }
    }

    segments.push({
      segmentIndex: si,
      durationS: roundNum(dynRes.duration > 0 ? dynRes.duration : segmentDurationS, 4),
      clear: sweepRes.clear,
      minClearanceMm: segMinClr,
      contact: sweepRes.contact
        ? { s: roundNum(sweepRes.contact.s, 6), links: sweepRes.contact.links }
        : null,
      samples: sweepRes.samples,
      jointPeakTorques,
    });
  }

  const exceededJoints = [...exceededJointsSet];
  const effortLimitsOk = exceededJoints.length === 0;
  const passed = allClear && effortLimitsOk && limitViolations.length === 0;
  const totalDurationS = roundNum(segments.reduce((acc, s) => acc + s.durationS, 0), 4);

  return {
    schema: ROBOT_ANNOTATE_REVIEW_SCHEMA,
    version: 1,
    mode: 'verify_motion',
    status: passed ? 'verified' : 'failed',
    passed,
    sourceKind: resolved.sourceKind,
    base: tree.base,
    reviewToken,
    waypointCount: input.waypoints.length,
    segmentCount,
    totalDurationS,
    profile,
    clearance: {
      allClear,
      globalMinClearanceMm,
      collisionSegments,
    },
    torques: {
      effortLimitsOk,
      maxEffortUtilization,
      exceededJoints,
      peakByJoint,
    },
    limitViolations,
    segments,
    summary: passed
      ? `Verified ${segmentCount} segment(s): clear (min clearance ${globalMinClearanceMm ?? 'n/a'} mm), all joint & effort limits within bounds.`
      : `Motion verification FAILED: clear=${String(allClear)}, effortLimitsOk=${String(effortLimitsOk)}, limitViolations=${limitViolations.length}.`,
  };
}

export function isRefusalErrorMessage(err: unknown): string {
  if (isRefusal(err)) return `[${err.code}] ${err.message}`;
  return err instanceof Error ? err.message : String(err);
}
