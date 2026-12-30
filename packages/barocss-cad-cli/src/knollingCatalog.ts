/**
 * Single-Part Exploded Knolling Catalog Generator (Handbook Tier 2 Item 4 — Sections 2-1, 4).
 *
 * Isolates every `part` in a multi-part `.barocad` or `.bcad` assembly, verifies monolithic
 * single-connected-solid topology (`manifold`, `shells === 1`, `openShells === 0`), computes
 * per-part bounding boxes and volumes, arranges all parts on a deterministic non-overlapping XY
 * Knolling grid, and optionally renders an annotated PNG Knolling catalog sheet and/or writes an
 * exploded `.bcad` Knolling assembly document.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  brepEnclosingBounds,
  brepMassProperties,
  checkOutput,
  type Brep,
} from '@barocss/cad';
import { encodePngBytes, renderPictureView, type PictureViewId } from '@barocss/cad-agent/views';
import { emptyDoc, type PartInstance, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { evaluateDoc, snapshotOf, type BodyResult } from '@barocss/cad-model/engine/evaluate';
import { digestOf, sha256Hex } from '@barocss/cad-model/util/digest';
import { revisionOf } from '@barocss/cad-model/util/revision';
import { decodeReferenceImage } from './imageCodec.ts';
import { CliRefusalError, loadBcadDocument, roundNum, roundVec3, saveBcadDocumentSafe, toCliRefusal, writeAtomicBytes } from './refusal.ts';

export const KNOLLING_CATALOG_SCHEMA = 'barocss-cad-knolling-catalog' as const;
export const KNOLLING_CATALOG_VERSION = 1 as const;

export interface KnollingBarocadRuntime {
  readonly compileBarocad: (source: string) => {
    readonly ok: boolean;
    readonly doc?: StudioDoc;
    readonly errors?: readonly string[];
  };
}

export interface KnollingCatalogInput {
  readonly doc?: StudioDoc;
  readonly source?: string;
  readonly docPath?: string;
  /** Number of columns in the Knolling grid (default: ceil(sqrt(partCount))). */
  readonly columns?: number;
  /** Minimum XY clearance margin in mm between adjacent parts on the Knolling grid (default: 15 mm). */
  readonly paddingMm?: number;
  /** Camera view for per-part Knolling PNG tiles (default: 'isometric'). */
  readonly view?: PictureViewId;
  /** Per-part square render tile size in pixels (default: 192, range [64, 512]). */
  readonly tilePx?: number;
  /** Optional workspace-scoped PNG path to write the rendered Knolling catalog sheet. */
  readonly sheetOut?: string;
  /** Optional workspace-scoped .bcad path to write the exploded Knolling grid assembly. */
  readonly docOut?: string;
  readonly barocadRuntime?: KnollingBarocadRuntime;
}

export interface KnollingPartEntry {
  readonly index: number;
  readonly partId: string;
  readonly partName: string;
  readonly valid: boolean;
  readonly manifold: boolean;
  readonly singleConnectedSolid: boolean;
  readonly shells: number;
  readonly openShells: number;
  readonly boundaryEdges: number;
  readonly faces: number;
  readonly edges: number;
  readonly vertices: number;
  readonly volumeMm3: number | null;
  readonly bboxMm: {
    readonly min: readonly [number, number, number];
    readonly max: readonly [number, number, number];
    readonly size: readonly [number, number, number];
  };
  readonly knollingPlacement: {
    readonly row: number;
    readonly col: number;
    readonly gridCellOriginMm: readonly [number, number, number];
    readonly positionMm: readonly [number, number, number];
    readonly placedMinMm: readonly [number, number, number];
    readonly placedMaxMm: readonly [number, number, number];
  };
  readonly issues: readonly string[];
}

export interface KnollingCatalogReport {
  readonly schema: typeof KNOLLING_CATALOG_SCHEMA;
  readonly version: typeof KNOLLING_CATALOG_VERSION;
  readonly ok: true;
  readonly passed: boolean;
  readonly sourceKind: 'doc' | 'barocad';
  readonly revision: string;
  readonly digest: string;
  readonly partCount: number;
  readonly manifoldPartCount: number;
  readonly monolithicPartCount: number;
  readonly grid: {
    readonly rows: number;
    readonly columns: number;
    readonly cellWidthMm: number;
    readonly cellDepthMm: number;
    readonly paddingMm: number;
    readonly totalWidthMm: number;
    readonly totalDepthMm: number;
  };
  readonly parts: readonly KnollingPartEntry[];
  readonly sheetOut?: string;
  readonly sheetSha256?: string;
  readonly sheetDimensionsPx?: readonly [number, number];
  readonly docOut?: string;
}

let cachedKnollingBarocadRuntime: KnollingBarocadRuntime | null | undefined;

async function tryLoadKnollingBarocadRuntime(): Promise<KnollingBarocadRuntime | null> {
  if (cachedKnollingBarocadRuntime) return cachedKnollingBarocadRuntime;
  const candidates: string[] = ['@barocss/' + 'barocad'];
  const srcCandidates: string[] = [];
  const seen = new Set<string>();
  const baseDirs: string[] = [];
  const addBaseDir = (dir: string) => {
    const abs = resolve(dir);
    if (!baseDirs.includes(abs)) baseDirs.push(abs);
  };
  try {
    addBaseDir(dirname(fileURLToPath(import.meta.url)));
  } catch {
    // Ignore non-file URLs
  }
  const cwd = process.cwd();
  addBaseDir(cwd);
  addBaseDir(resolve(cwd, '..'));
  addBaseDir(resolve(cwd, '../..'));

  const addFile = (absPath: string, isSrc = false) => {
    if (seen.has(absPath)) return;
    seen.add(absPath);
    if (existsSync(absPath)) {
      if (isSrc) srcCandidates.push(absPath);
      else candidates.push(pathToFileURL(absPath).href);
    }
  };

  for (const baseDir of baseDirs) {
    for (const rel of [
      'packages/barocss-barocad/dist/index.js',
      '../barocss-barocad/dist/index.js',
      '../../barocss-barocad/dist/index.js',
      '../../../barocss-barocad/dist/index.js',
      '../../packages/barocss-barocad/dist/index.js',
      '../../../packages/barocss-barocad/dist/index.js',
    ]) {
      addFile(resolve(baseDir, rel), false);
    }
    for (const rel of [
      'packages/barocss-barocad/src/index.ts',
      '../barocss-barocad/src/index.ts',
      '../../barocss-barocad/src/index.ts',
      '../../../barocss-barocad/src/index.ts',
      '../../packages/barocss-barocad/src/index.ts',
      '../../../packages/barocss-barocad/src/index.ts',
    ]) {
      addFile(resolve(baseDir, rel), true);
    }
  }

  for (const spec of candidates) {
    try {
      const mod = (await import(spec)) as Partial<KnollingBarocadRuntime>;
      if (typeof mod.compileBarocad === 'function') {
        cachedKnollingBarocadRuntime = { compileBarocad: mod.compileBarocad };
        return cachedKnollingBarocadRuntime;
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
      const tmp = mkdtempSync(join(tmpdir(), 'barocss-barocad-knoll-rt-'));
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
        const mod = (await import(pathToFileURL(outFile).href)) as Partial<KnollingBarocadRuntime>;
        if (typeof mod.compileBarocad === 'function') {
          cachedKnollingBarocadRuntime = { compileBarocad: mod.compileBarocad };
          return cachedKnollingBarocadRuntime;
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

// Compact 5x7 uppercase bitmap font for deterministic zero-dependency PNG tile labels
const FONT_5X7: Readonly<Record<string, readonly string[]>> = {
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['01110', '10000', '11110', '10001', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11100', '10010', '10001', '10001', '10001', '10010', '11100'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01110'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  J: ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '_': ['00000', '00000', '00000', '00000', '00000', '00000', '11111'],
  ':': ['00000', '00100', '00100', '00000', '00100', '00100', '00000'],
  '/': ['00001', '00010', '00010', '00100', '01000', '01000', '10000'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
};

function drawBitmapText(
  rgba: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  x0: number,
  y0: number,
  text: string,
  rgb: readonly [number, number, number],
  maxX: number,
): void {
  const upper = text.toUpperCase();
  let cx = x0;
  for (let i = 0; i < upper.length; i++) {
    if (cx + 5 > maxX) break;
    const glyph = FONT_5X7[upper[i]] ?? FONT_5X7[' '];
    for (let gy = 0; gy < 7; gy++) {
      const py = y0 + gy;
      if (py < 0 || py >= imgH) continue;
      const rowStr = glyph[gy];
      for (let gx = 0; gx < 5; gx++) {
        if (rowStr[gx] !== '1') continue;
        const px = cx + gx;
        if (px < 0 || px >= imgW) continue;
        const o = (py * imgW + px) * 4;
        rgba[o] = rgb[0];
        rgba[o + 1] = rgb[1];
        rgba[o + 2] = rgb[2];
        rgba[o + 3] = 255;
      }
    }
    cx += 6;
  }
}

interface IsolatedPartData {
  readonly partId: string;
  readonly partName: string;
  readonly partDoc: StudioDoc;
  readonly bodies: readonly BodyResult[];
  readonly breps: readonly Brep[];
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  readonly size: readonly [number, number, number];
  readonly valid: boolean;
  readonly manifold: boolean;
  readonly singleConnectedSolid: boolean;
  readonly shells: number;
  readonly openShells: number;
  readonly boundaryEdges: number;
  readonly faces: number;
  readonly edges: number;
  readonly vertices: number;
  readonly volumeMm3: number | null;
  readonly issues: readonly string[];
}

function isolatePartStats(
  partId: string,
  partName: string,
  partDoc: StudioDoc,
  bodyIdxFilter?: number,
): IsolatedPartData | null {
  const ev = evaluateDoc(partDoc, 0, 8, false);
  if (!ev.ok) {
    throw new CliRefusalError(toCliRefusal(ev.error, 'EVALUATION_FAILED'));
  }
  const snap = snapshotOf(partDoc);
  const selectedBodies: BodyResult[] = [];
  const selectedOutputs: (typeof snap.outputs)[number][] = [];

  if (bodyIdxFilter !== undefined) {
    const out = snap.outputs[bodyIdxFilter];
    const body = ev.bodies[bodyIdxFilter];
    if (!out?.brep || !body) return null;
    selectedBodies.push(body);
    selectedOutputs.push(out);
  } else {
    snap.outputs.forEach((out, idx) => {
      const body = ev.bodies[idx];
      if (!out?.brep || !body) return;
      selectedBodies.push(body);
      selectedOutputs.push(out);
    });
  }
  if (selectedOutputs.length === 0) return null;
  const selectedBreps: Brep[] = selectedOutputs.map((o) => o.brep!);

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let valid = true;
  let manifold = true;
  let shells = 0;
  let openShells = 0;
  let boundaryEdges = 0;
  let faces = 0;
  let edges = 0;
  let vertices = 0;
  let volumeSum = 0;
  let hasVolume = false;
  const issues: string[] = [];

  for (const out of selectedOutputs) {
    const brep = out.brep!;
    const chk = checkOutput(out);
    if (!chk.valid) valid = false;
    const brepOpenShells = brep.shells.filter((s) => !s.closed).length;
    let brepBoundaryEdges = 0;
    let brepNonManifoldEdges = 0;
    const edgeUses = new Map<string, number>();
    for (const ce of brep.coedges) {
      edgeUses.set(ce.edge, (edgeUses.get(ce.edge) ?? 0) + 1);
    }
    for (const uses of edgeUses.values()) {
      if (uses === 1) brepBoundaryEdges++;
      else if (uses > 2) brepNonManifoldEdges++;
    }
    if (!chk.valid || brepOpenShells > 0 || brepBoundaryEdges > 0 || brepNonManifoldEdges > 0) {
      manifold = false;
    }
    shells += brep.shells.length;
    openShells += brepOpenShells;
    boundaryEdges += brepBoundaryEdges;
    faces += brep.faces.length;
    edges += brep.edges.length;
    vertices += brep.vertices.length;
    for (const iss of chk.issues) issues.push(iss);

    const bounds = brepEnclosingBounds(brep);
    minX = Math.min(minX, bounds.min[0]);
    minY = Math.min(minY, bounds.min[1]);
    minZ = Math.min(minZ, bounds.min[2]);
    maxX = Math.max(maxX, bounds.max[0]);
    maxY = Math.max(maxY, bounds.max[1]);
    maxZ = Math.max(maxZ, bounds.max[2]);

    try {
      const mp = brepMassProperties(brep, 1.0);
      if (Number.isFinite(mp.volume) && mp.volume > 0) {
        volumeSum += mp.volume;
        hasVolume = true;
      }
    } catch {
      // Ignore mass property failure on open sheet
    }
  }

  const singleConnectedSolid = valid && manifold && openShells === 0 && shells === 1;
  if (!singleConnectedSolid && shells > 1) {
    issues.push(`Part "${partName}" has ${shells} disconnected solid shells (expected 1 monolithic connected solid).`);
  }

  const size: [number, number, number] = [
    Math.max(0, maxX - minX),
    Math.max(0, maxY - minY),
    Math.max(0, maxZ - minZ),
  ];

  return {
    partId,
    partName,
    partDoc,
    bodies: selectedBodies,
    breps: selectedBreps,
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
    size,
    valid,
    manifold,
    singleConnectedSolid,
    shells,
    openShells,
    boundaryEdges,
    faces,
    edges,
    vertices,
    volumeMm3: hasVolume ? roundNum(volumeSum, 4) : null,
    issues,
  };
}

function collectIsolatedParts(doc: StudioDoc): readonly IsolatedPartData[] {
  const results: IsolatedPartData[] = [];

  const collectRecursive = (curDoc: StudioDoc, prefixId: string, prefixName: string) => {
    if (curDoc.nodes.length > 0) {
      const ev = evaluateDoc(curDoc, 0, 8, false);
      if (!ev.ok) {
        throw new CliRefusalError(toCliRefusal(ev.error, 'EVALUATION_FAILED'));
      }
      const hasInstances = (curDoc.instances?.length ?? 0) > 0;
      if (prefixId === 'base' && !hasInstances && ev.bodies.length > 1) {
        const bodyMeta = (curDoc as StudioDoc & { readonly bodies?: Readonly<Record<string, { readonly name?: string }>> }).bodies;
        for (let i = 0; i < ev.bodies.length; i++) {
          const bKey = ev.bodies[i]?.key ?? `body_${i}`;
          const bName = bodyMeta?.[bKey]?.name || bKey;
          const stats = isolatePartStats(bKey, bName, curDoc, i);
          if (stats) results.push(stats);
        }
      } else {
        const stats = isolatePartStats(prefixId, prefixName, curDoc);
        if (stats) results.push(stats);
      }
    }

    for (const inst of curDoc.instances ?? []) {
      if (inst.hidden) continue;
      const pInst = inst as PartInstance;
      const childId = prefixId === 'base' ? pInst.id : `${prefixId}/${pInst.id}`;
      const childName = pInst.name || pInst.id;
      collectRecursive(pInst.doc, childId, childName);
    }
  };

  collectRecursive(doc, 'base', 'base');
  return results;
}

/**
 * Generates an exploded single-part Knolling catalog from a `.barocad` script, `.bcad` file,
 * or `StudioDoc`, isolating every part on a deterministic non-overlapping XY grid, reporting
 * monolithic manifold & bbox metadata, and optionally writing a PNG catalog sheet and/or `.bcad`.
 */
export async function generateKnollingCatalog(
  input: KnollingCatalogInput,
): Promise<KnollingCatalogReport> {
  if (!input || typeof input !== 'object') {
    throw new CliRefusalError({ code: 'INVALID_PARAMS', message: 'knolling_catalog requires an input object.' });
  }

  const paddingMm = input.paddingMm ?? 15;
  if (typeof paddingMm !== 'number' || !Number.isFinite(paddingMm) || paddingMm < 0) {
    throw new CliRefusalError({ code: 'INVALID_PARAMS', message: 'paddingMm must be a finite non-negative number.' });
  }
  const tilePx = input.tilePx ?? 192;
  if (typeof tilePx !== 'number' || !Number.isInteger(tilePx) || tilePx < 64 || tilePx > 512) {
    throw new CliRefusalError({ code: 'INVALID_PARAMS', message: 'tilePx must be an integer in [64, 512].' });
  }
  if (
    input.columns !== undefined &&
    (typeof input.columns !== 'number' || !Number.isInteger(input.columns) || input.columns < 1 || input.columns > 64)
  ) {
    throw new CliRefusalError({ code: 'INVALID_PARAMS', message: 'columns must be an integer in [1, 64].' });
  }

  let doc: StudioDoc;
  let sourceKind: 'doc' | 'barocad' = 'doc';

  if (typeof input.source === 'string' && input.source.trim().length > 0) {
    sourceKind = 'barocad';
    const rt = input.barocadRuntime ?? (await tryLoadKnollingBarocadRuntime());
    if (!rt) {
      throw new CliRefusalError({
        code: 'BAROCAD_UNAVAILABLE',
        message: '@barocss/barocad runtime is unavailable to compile inline .barocad source.',
      });
    }
    const compiled = rt.compileBarocad(input.source);
    if (!compiled.ok || !compiled.doc) {
      throw new CliRefusalError({
        code: 'BAROCAD_COMPILE_FAILED',
        message: `Failed to compile .barocad source: ${(compiled.errors ?? []).join('; ') || 'unknown error'}`,
      });
    }
    doc = compiled.doc;
  } else if (typeof input.docPath === 'string' && input.docPath.trim().length > 0) {
    const targetPath = input.docPath.trim();
    if (!existsSync(targetPath)) {
      throw new CliRefusalError({ code: 'FILE_NOT_FOUND', message: `Document not found: ${targetPath}` });
    }
    if (targetPath.toLowerCase().endsWith('.barocad')) {
      sourceKind = 'barocad';
      const rt = input.barocadRuntime ?? (await tryLoadKnollingBarocadRuntime());
      if (!rt) {
        throw new CliRefusalError({
          code: 'BAROCAD_UNAVAILABLE',
          message: '@barocss/barocad runtime is unavailable to compile .barocad file.',
        });
      }
      const compiled = rt.compileBarocad(readFileSync(targetPath, 'utf8'));
      if (!compiled.ok || !compiled.doc) {
        throw new CliRefusalError({
          code: 'BAROCAD_COMPILE_FAILED',
          message: `Failed to compile "${targetPath}": ${(compiled.errors ?? []).join('; ') || 'unknown error'}`,
        });
      }
      doc = compiled.doc;
    } else {
      const loaded = await loadBcadDocument(targetPath, { writeBackupOnMigrate: false });
      if (!loaded.ok) throw new CliRefusalError(loaded.refusal);
      doc = loaded.doc;
    }
  } else if (input.doc && typeof input.doc === 'object') {
    doc = input.doc;
  } else {
    throw new CliRefusalError({
      code: 'INVALID_PARAMS',
      message: 'knolling_catalog requires `source`, `docPath`, or `doc`.',
    });
  }

  const isolated = collectIsolatedParts(doc);
  if (isolated.length === 0) {
    throw new CliRefusalError({
      code: 'NO_BODY',
      message: 'Assembly contains zero solid parts to lay out in the Knolling catalog.',
    });
  }

  const cols = input.columns ?? Math.max(1, Math.ceil(Math.sqrt(isolated.length)));
  const rows = Math.ceil(isolated.length / cols);
  const maxSizeX = Math.max(1, ...isolated.map((p) => p.size[0]));
  const maxSizeY = Math.max(1, ...isolated.map((p) => p.size[1]));
  const cellWidthMm = roundNum(maxSizeX + paddingMm, 4);
  const cellDepthMm = roundNum(maxSizeY + paddingMm, 4);

  const knollingInstances: PartInstance[] = [];
  const entries: KnollingPartEntry[] = isolated.map((part, idx) => {
    const row = Math.floor(idx / cols);
    const col = idx % cols;
    const cellOriginX = col * cellWidthMm;
    const cellOriginY = row * cellDepthMm;
    const centerX = cellOriginX + cellWidthMm * 0.5;
    const centerY = cellOriginY + cellDepthMm * 0.5;
    // Place part centered in its XY cell with its bottom face resting on z = 0
    const partCenterX = 0.5 * (part.min[0] + part.max[0]);
    const partCenterY = 0.5 * (part.min[1] + part.max[1]);
    const posX = centerX - partCenterX;
    const posY = centerY - partCenterY;
    const posZ = -part.min[2];
    const placedMin: [number, number, number] = [part.min[0] + posX, part.min[1] + posY, part.min[2] + posZ];
    const placedMax: [number, number, number] = [part.max[0] + posX, part.max[1] + posY, part.max[2] + posZ];

    knollingInstances.push({
      id: `knoll_${idx}_${part.partId.replace(/[^a-zA-Z0-9_-]/g, '_')}`,
      name: part.partName,
      doc: { ...part.partDoc, instances: [], mates: [] },
      position: [roundNum(posX, 4), roundNum(posY, 4), roundNum(posZ, 4)],
      rotation: [0, 0, 0],
      grounded: idx === 0,
    });

    return {
      index: idx,
      partId: part.partId,
      partName: part.partName,
      valid: part.valid,
      manifold: part.manifold,
      singleConnectedSolid: part.singleConnectedSolid,
      shells: part.shells,
      openShells: part.openShells,
      boundaryEdges: part.boundaryEdges,
      faces: part.faces,
      edges: part.edges,
      vertices: part.vertices,
      volumeMm3: part.volumeMm3,
      bboxMm: {
        min: roundVec3(part.min),
        max: roundVec3(part.max),
        size: roundVec3(part.size),
      },
      knollingPlacement: {
        row,
        col,
        gridCellOriginMm: roundVec3([cellOriginX, cellOriginY, 0]),
        positionMm: roundVec3([posX, posY, posZ]),
        placedMinMm: roundVec3(placedMin),
        placedMaxMm: roundVec3(placedMax),
      },
      issues: part.issues,
    };
  });

  let sheetOut: string | undefined;
  let sheetSha256: string | undefined;
  let sheetDimensionsPx: readonly [number, number] | undefined;

  if (typeof input.sheetOut === 'string' && input.sheetOut.trim().length > 0) {
    const pad = 10;
    const headerH = 26;
    const border = 2;
    const cellW = tilePx + border * 2;
    const cellH = tilePx + headerH + border * 2;
    const sheetW = cols * cellW + (cols + 1) * pad;
    const sheetH = rows * cellH + (rows + 1) * pad;
    const sheet = new Uint8ClampedArray(sheetW * sheetH * 4);
    for (let i = 0; i < sheet.length; i += 4) {
      sheet[i] = 24;
      sheet[i + 1] = 27;
      sheet[i + 2] = 32;
      sheet[i + 3] = 255;
    }

    const view: PictureViewId = input.view ?? 'isometric';
    for (let idx = 0; idx < isolated.length; idx++) {
      const part = isolated[idx];
      const entry = entries[idx];
      const r = Math.floor(idx / cols);
      const c = idx % cols;
      const x0 = pad + c * (cellW + pad);
      const y0 = pad + r * (cellH + pad);
      const statusRgb: readonly [number, number, number] = entry.singleConnectedSolid
        ? [46, 204, 113]
        : [231, 76, 60];

      // Draw border + dark label header band
      for (let ty = 0; ty < cellH; ty++) {
        for (let tx = 0; tx < cellW; tx++) {
          const dst = ((y0 + ty) * sheetW + (x0 + tx)) * 4;
          const onBorder = tx < border || ty < border || tx >= cellW - border || ty >= cellH - border;
          if (onBorder) {
            sheet[dst] = statusRgb[0];
            sheet[dst + 1] = statusRgb[1];
            sheet[dst + 2] = statusRgb[2];
          } else if (ty < border + headerH) {
            sheet[dst] = 34;
            sheet[dst + 1] = 38;
            sheet[dst + 2] = 46;
          } else {
            sheet[dst] = 248;
            sheet[dst + 1] = 250;
            sheet[dst + 2] = 252;
          }
          sheet[dst + 3] = 255;
        }
      }

      // Render isolated part tile
      const rendered = await renderPictureView(part.partDoc, part.bodies, {
        view,
        size: tilePx,
        padding: 0.14,
      });
      if (typeof rendered !== 'string') {
        const decoded = decodeReferenceImage(rendered.png);
        for (let py = 0; py < tilePx; py++) {
          const sy = Math.min(decoded.height - 1, Math.floor((py * decoded.height) / tilePx));
          for (let px = 0; px < tilePx; px++) {
            const sx = Math.min(decoded.width - 1, Math.floor((px * decoded.width) / tilePx));
            const sOff = (sy * decoded.width + sx) * 4;
            const dOff = ((y0 + border + headerH + py) * sheetW + (x0 + border + px)) * 4;
            sheet[dOff] = decoded.data[sOff];
            sheet[dOff + 1] = decoded.data[sOff + 1];
            sheet[dOff + 2] = decoded.data[sOff + 2];
            sheet[dOff + 3] = 255;
          }
        }
      }

      // Crisp 5x7 pixel labels: part name + dimensions + status
      const titleLine = `${entry.partName} ${entry.singleConnectedSolid ? 'OK' : 'FAIL'}`;
      const dimLine = `${roundNum(entry.bboxMm.size[0], 1)}X${roundNum(entry.bboxMm.size[1], 1)}X${roundNum(entry.bboxMm.size[2], 1)}MM`;
      drawBitmapText(sheet, sheetW, sheetH, x0 + border + 5, y0 + border + 4, titleLine, [240, 244, 248], x0 + cellW - border - 4);
      drawBitmapText(sheet, sheetW, sheetH, x0 + border + 5, y0 + border + 14, dimLine, statusRgb, x0 + cellW - border - 4);
    }

    const pngBytes = await encodePngBytes(sheet, sheetW, sheetH);
    sheetSha256 = sha256Hex(pngBytes);
    sheetOut = writeAtomicBytes(input.sheetOut.trim(), pngBytes).path;
    sheetDimensionsPx = [sheetW, sheetH];
  }

  let docOut: string | undefined;
  if (typeof input.docOut === 'string' && input.docOut.trim().length > 0) {
    const knollDoc: StudioDoc = {
      ...emptyDoc(),
      instances: knollingInstances,
    };
    const saved = await saveBcadDocumentSafe(input.docOut.trim(), knollDoc);
    docOut = saved.path;
  }

  const manifoldPartCount = entries.filter((e) => e.manifold && e.valid).length;
  const monolithicPartCount = entries.filter((e) => e.singleConnectedSolid).length;
  const passed = monolithicPartCount === entries.length;

  return {
    schema: KNOLLING_CATALOG_SCHEMA,
    version: KNOLLING_CATALOG_VERSION,
    ok: true,
    passed,
    sourceKind,
    revision: revisionOf(doc),
    digest: digestOf(doc),
    partCount: entries.length,
    manifoldPartCount,
    monolithicPartCount,
    grid: {
      rows,
      columns: cols,
      cellWidthMm,
      cellDepthMm,
      paddingMm,
      totalWidthMm: roundNum(cols * cellWidthMm, 4),
      totalDepthMm: roundNum(rows * cellDepthMm, 4),
    },
    parts: entries,
    ...(sheetOut ? { sheetOut, sheetSha256, sheetDimensionsPx } : {}),
    ...(docOut ? { docOut } : {}),
  };
}
