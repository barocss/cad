#!/usr/bin/env node
/**
 * BaroCSS CAD Engine Deep QA Runner (`pnpm qa:engine`).
 *
 * Executes all 6 Engine Deep QA suites (`docs/qa/suites/01..06`) directly against live
 * workspace TypeScript packages (`@barocss/cad`, `@barocss/cad-model`, `@barocss/cad-sheet`)
 * and enforces the 6-point Kernel Invariant Oracle (watertightness, signed volume, bounding
 * spike/flap detection, C0/self-intersection safety, STEP/DXF/.bcad round-trip, perf budget).
 *
 * Usage:
 *   node scripts/qa-engine.mjs [--suite=01..06] [--json] [--strict]
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = import.meta.dirname;
const REPO = resolve(HERE, '..');
const { build: esbuild } = createRequire(join(REPO, 'package.json'))('esbuild');

const ARGS = new Set(process.argv.slice(2));
const JSON_OUT = ARGS.has('--json');
const STRICT = ARGS.has('--strict');
const SUITE_ARG = [...ARGS].find(a => a.startsWith('--suite='))?.slice('--suite='.length) ?? null;

const WORKSPACE_PACKAGES = Object.freeze([
  'barocss-cad',
  'barocss-cad-frames',
  'barocss-cad-sheet',
  'barocss-cad-parts',
  'barocss-cad-projection',
  'barocss-cad-model',
  'barocss-gpu',
]);

function createWorkspaceResolverPlugin() {
  const exactExports = new Map();
  const wildcardPrefixes = [];

  for (const dir of WORKSPACE_PACKAGES) {
    const pkgDir = join(REPO, 'packages', dir);
    const pkgPath = join(pkgDir, 'package.json');
    if (!existsSync(pkgPath)) continue;
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    for (const [subpath, target] of Object.entries(pkg.exports ?? {})) {
      const resolved =
        typeof target === 'string'
          ? target
          : target?.['barocss-source'] ?? target?.import ?? target?.default;
      if (typeof resolved !== 'string') continue;
      if (subpath.includes('*')) {
        const prefix = `${pkg.name}${subpath.slice(1).split('*')[0]}`;
        const targetPrefix = join(pkgDir, resolved.split('*')[0]);
        const targetSuffix = resolved.split('*')[1] ?? '';
        wildcardPrefixes.push({ prefix, targetPrefix, targetSuffix });
      } else {
        const key = subpath === '.' ? pkg.name : `${pkg.name}${subpath.slice(1)}`;
        exactExports.set(key, join(pkgDir, resolved));
      }
    }
  }

  return {
    name: 'barocss-qa-engine-workspace-resolver',
    setup(buildApi) {
      buildApi.onResolve({ filter: /^@barocss\// }, (args) => {
        const hit = exactExports.get(args.path);
        if (hit) return { path: hit };
        for (const w of wildcardPrefixes) {
          if (args.path.startsWith(w.prefix)) {
            const rest = args.path.slice(w.prefix.length);
            const candidate = `${w.targetPrefix}${rest}${w.targetSuffix}`;
            if (existsSync(candidate)) return { path: candidate };
          }
        }
        return null;
      });
    },
  };
}

async function loadWorkspaceRuntime() {
  const scratchDir = mkdtempSync(join(tmpdir(), 'barocss-qa-engine-'));
  const bundlePath = join(scratchDir, 'qa-engine-bundle.mjs');
  const entrySource = [
    'export * as cad from "@barocss/cad";',
    'export * as cadApi from "@barocss/cad/api";',
    'export * as cadAssembly from "@barocss/cad/assembly";',
    'export * as cadSheet from "@barocss/cad-sheet";',
    'export * as modelApi from "@barocss/cad-model/api";',
    'export { commands } from "@barocss/cad-model/app";',
    'export { emptyDoc, starterDoc, withNode, prefixDoc, withIds } from "@barocss/cad-model/doc";',
    'export { evaluateDoc, snapshotOf, captureSignatures } from "@barocss/cad-model/engine";',
    'export { encodeStudioFile, readStudioFileWithCache } from "@barocss/cad-model/engine/container";',
  ].join('\n');

  await esbuild({
    stdin: { contents: entrySource, resolveDir: REPO, loader: 'js' },
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    outfile: bundlePath,
    logLevel: 'silent',
    plugins: [createWorkspaceResolverPlugin()],
  });

  const runtime = await import(pathToFileURL(bundlePath).href);
  return {
    runtime,
    cleanup: () => rmSync(scratchDir, { recursive: true, force: true }),
  };
}

// ---------------------------------------------------------------------------
// Kernel Invariant Oracle (INV-1 .. INV-6)
// ---------------------------------------------------------------------------

/** Quantize vertex coordinates to 1e-4 mm for manifold edge welding across per-face split vertices. */
function weldKey(x, y, z) {
  return `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
}

function analyzeSolidMesh(mesh) {
  const pos = mesh.positions;
  const idx = mesh.indices;
  const tris = Math.floor(idx.length / 3);
  let nanVertices = 0;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  const vertCount = Math.floor(pos.length / 3);
  const weldMap = new Map();
  const weldedId = new Int32Array(vertCount);
  let nextWeld = 0;

  for (let i = 0; i < vertCount; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      nanVertices++;
      weldedId[i] = -1;
      continue;
    }
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    const k = weldKey(x, y, z);
    let id = weldMap.get(k);
    if (id === undefined) {
      id = nextWeld++;
      weldMap.set(k, id);
    }
    weldedId[i] = id;
  }

  let signedVolume6 = 0;
  let degenerateTris = 0;
  const edgeCounts = new Map();

  for (let t = 0; t < tris; t++) {
    const i0 = idx[t * 3], i1 = idx[t * 3 + 1], i2 = idx[t * 3 + 2];
    const w0 = weldedId[i0], w1 = weldedId[i1], w2 = weldedId[i2];
    if (w0 < 0 || w1 < 0 || w2 < 0 || w0 === w1 || w1 === w2 || w2 === w0) {
      degenerateTris++;
      continue;
    }
    const ax = pos[i0 * 3], ay = pos[i0 * 3 + 1], az = pos[i0 * 3 + 2];
    const bx = pos[i1 * 3], by = pos[i1 * 3 + 1], bz = pos[i1 * 3 + 2];
    const cx = pos[i2 * 3], cy = pos[i2 * 3 + 1], cz = pos[i2 * 3 + 2];
    signedVolume6 +=
      ax * (by * cz - bz * cy) -
      ay * (bx * cz - bz * cx) +
      az * (bx * cy - by * cx);

    const pairs = [[w0, w1], [w1, w2], [w2, w0]];
    for (const [u, v] of pairs) {
      const ek = u < v ? `${u}:${v}` : `${v}:${u}`;
      edgeCounts.set(ek, (edgeCounts.get(ek) ?? 0) + 1);
    }
  }

  let boundaryEdges = 0;
  let nonManifoldEdges = 0;
  for (const count of edgeCounts.values()) {
    if (count === 1) boundaryEdges++;
    else if (count > 2) nonManifoldEdges++;
  }

  return {
    tris,
    nanVertices,
    degenerateTris,
    boundaryEdges,
    nonManifoldEdges,
    signedVolume: signedVolume6 / 6,
    bounds: { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] },
  };
}

export function assertSolidInvariants(body, opts = {}) {
  if (!body || !body.mesh) throw new Error('INV-1: missing evaluated body or display mesh');
  const m = analyzeSolidMesh(body.mesh);
  if (m.nanVertices > 0) throw new Error(`INV-2: ${m.nanVertices} non-finite vertices`);
  if (m.tris < 4) throw new Error(`INV-1: insufficient triangles (${m.tris})`);
  if (!opts.allowOpen && (m.boundaryEdges > 0 || m.nonManifoldEdges > 0)) {
    throw new Error(`INV-1: non-watertight mesh (boundary=${m.boundaryEdges}, nonManifold=${m.nonManifoldEdges})`);
  }
  if (!opts.allowOpen && (!Number.isFinite(m.signedVolume) || m.signedVolume <= 0)) {
    throw new Error(`INV-2: non-positive or non-finite signed volume (${String(m.signedVolume)})`);
  }
  if (!opts.allowOpen && body.volume !== undefined) {
    if (!Number.isFinite(body.volume) || body.volume <= 0) {
      throw new Error(`INV-2: non-finite or non-positive body.volume (${String(body.volume)})`);
    }
    const relErr = Math.abs(m.signedVolume - body.volume) / body.volume;
    const tol = opts.volumeRelTol ?? 0.03;
    if (!Number.isFinite(relErr) || relErr > tol) {
      throw new Error(`INV-2: mesh signedVolume (${m.signedVolume.toFixed(2)}) diverges from body.volume (${body.volume.toFixed(2)}), relErr=${(relErr * 100).toFixed(2)}%`);
    }
  }
  if (opts.expectedVolume !== undefined) {
    const tol = opts.expectedVolumeRelTol ?? 0.025;
    const rel = Math.abs(body.volume - opts.expectedVolume) / Math.max(1e-6, opts.expectedVolume);
    if (!Number.isFinite(body.volume) || !Number.isFinite(rel) || rel > tol) {
      throw new Error(`INV-2: body.volume=${String(body.volume)} != expected ${opts.expectedVolume.toFixed(2)} (rel=${Number.isFinite(rel) ? `${(rel * 100).toFixed(2)}%` : String(rel)})`);
    }
  }
  if (opts.envelope) {
    const { min, max, tol = 0.05 } = opts.envelope;
    const leaks = [];
    for (let k = 0; k < 3; k++) {
      if (m.bounds.min[k] < min[k] - tol) leaks.push(`${['X','Y','Z'][k]}min=${m.bounds.min[k].toFixed(3)}<${min[k]}`);
      if (m.bounds.max[k] > max[k] + tol) leaks.push(`${['X','Y','Z'][k]}max=${m.bounds.max[k].toFixed(3)}>${max[k]}`);
    }
    if (leaks.length) {
      throw new Error(`INV-3: bounding envelope spike/flap detected (${leaks.join(', ')})`);
    }
  }
  if (opts.brep && typeof opts.checkBrep === 'function') {
    const chk = opts.checkBrep(opts.brep, { strict: true });
    if (!chk.valid) {
      throw new Error(`INV-1: strict checkBrep failed: ${(chk.issues ?? []).join('; ')}`);
    }
  }
  const faceCount = opts.brep && Array.isArray(opts.brep.faces)
    ? opts.brep.faces.length
    : Array.isArray(body.mesh?.faces)
      ? body.mesh.faces.length
      : null;
  if (opts.maxFaces !== undefined) {
    if (faceCount === null) {
      throw new Error(`INV-6: maxFaces=${opts.maxFaces} requested without B-Rep or mesh face metadata`);
    }
    if (faceCount > opts.maxFaces) {
      throw new Error(`INV-6: B-Rep face explosion (${faceCount} > maxFaces ${opts.maxFaces})`);
    }
  }
  if (opts.maxTris !== undefined && m.tris > opts.maxTris) {
    throw new Error(`INV-6: triangle explosion (${m.tris} > max ${opts.maxTris})`);
  }
  return { ...m, faces: faceCount ?? 0 };
}

// Helper: build rounded-rectangle loop segments (CCW) on XY: [0..W] x [0..H], corner radius R
function roundedRectLoop(W, H, R) {
  return [
    { kind: 'line', start: [R, 0] },
    { kind: 'arc', start: [W - R, 0], center: [W - R, R], direction: 'ccw' },
    { kind: 'line', start: [W, R] },
    { kind: 'arc', start: [W, H - R], center: [W - R, H - R], direction: 'ccw' },
    { kind: 'line', start: [W - R, H] },
    { kind: 'arc', start: [R, H], center: [R, H - R], direction: 'ccw' },
    { kind: 'line', start: [0, H - R] },
    { kind: 'arc', start: [0, R], center: [R, R], direction: 'ccw' },
  ];
}

function makeSeededRng(seed) {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function buildCmd(rt, id, doc, bodies, selection, overrides = {}) {
  const cmd = rt.commands.find(c => c.id === id);
  if (!cmd) throw new Error(`Command not found: ${id}`);
  const idDoc = rt.withIds(doc);
  const ctx = { doc: idDoc, bodies, curves: [], selection: { bodies: [], faces: [], edges: [], ...selection } };
  const avail = cmd.available(ctx);
  if (!avail.ok) throw new Error(`Command ${id} unavailable: ${avail.reason}`);
  const defaults = cmd.defaults ? cmd.defaults(ctx) : {};
  const validKeys = new Set([
    ...Object.keys(defaults),
    ...((cmd.fields ? cmd.fields(ctx, defaults) : []).map(f => f.key)),
  ]);
  for (const key of Object.keys(overrides)) {
    if (!validKeys.has(key)) {
      throw new Error(`Command ${id}: unknown override key "${key}" (valid keys: ${[...validKeys].join(', ')})`);
    }
  }
  const next = cmd.build(ctx, { ...defaults, ...overrides });
  return rt.withIds(rt.captureSignatures(next, bodies));
}

function evalOrThrow(rt, doc, label = 'evaluateDoc') {
  const idDoc = rt.withIds(doc);
  const ev = rt.evaluateDoc(idDoc, 0);
  if (!ev.ok) {
    const msg = ev.error?.detail || ev.error?.hint || ev.error?.title || JSON.stringify(ev.error);
    throw new Error(`${label} failed: ${msg}`);
  }
  return { ...ev, doc: idDoc };
}

function isCylFace(f) {
  return f && (f.kind === 'cylinder' || f.kind === 'cylindrical' || (f.kind !== 'plane' && typeof f.radius === 'number' && f.radius > 0));
}

function faceCenterZ(body, faceIdx) {
  const mesh = body.mesh;
  const f = mesh.faces[faceIdx];
  if (f?.center) return f.center[2];
  let sum = 0, cnt = 0;
  for (let v = 0; v < mesh.faceOfVertex.length; v++) {
    if (Math.round(mesh.faceOfVertex[v]) === faceIdx) {
      sum += mesh.positions[v * 3 + 2];
      cnt++;
    }
  }
  return cnt > 0 ? sum / cnt : NaN;
}

function makeBoxBrep(rt, w, d, h) {
  const doc = rt.withIds({
    ...rt.emptyDoc(),
    nodes: [
      { kind: 'sketch', profile: 'rectangle', min: [-w / 2, -d / 2], max: [w / 2, d / 2] },
      { kind: 'extrude', sketch: 0, height: h },
    ],
  });
  const snap = rt.snapshotOf(doc);
  const brep = snap.outputs[0]?.brep;
  if (!brep) throw new Error('Failed to build box B-Rep');
  return brep;
}

// ---------------------------------------------------------------------------
// 6 Engine Deep QA Suites
// ---------------------------------------------------------------------------

function buildSuites(rt) {
  const { cad, cadApi, cadAssembly, cadSheet, modelApi, emptyDoc, starterDoc, evaluateDoc, snapshotOf, encodeStudioFile, readStudioFileWithCache, withIds } = rt;
  const evDoc = (doc, label) => evalOrThrow(rt, doc, label);
  const runCmd = (id, doc, bodies, selection, overrides) => buildCmd(rt, id, doc, bodies, selection, overrides);

  return [
    // =========================================================================
    // SUITE 01 — 복합 솔리드 & 불리언 체이닝
    // =========================================================================
    {
      id: '01',
      name: 'Solid & Boolean Chaining',
      cases: [
        {
          id: 'TC-ENG-01-01',
          title: 'Bracket-01 watertightness & analytic volume',
          budgetMs: 500,
          run() {
            const ev = evDoc(starterDoc());
            const expected = 64 * 32 * 8 - Math.PI * 4 * 4 * 8;
            return assertSolidInvariants(ev.bodies[0], { expectedVolume: expected, envelope: { min: [0, 0, 0], max: [64, 32, 8] } });
          },
        },
        {
          id: 'TC-ENG-01-02',
          title: 'Rounded rectangle (40x21 R4) extrude 10mm integrity',
          budgetMs: 600,
          run() {
            const doc = withIds({
              ...emptyDoc(),
              nodes: [
                { kind: 'sketch', profile: 'loop', segments: roundedRectLoop(40, 21, 4) },
                { kind: 'extrude', sketch: 0, height: 10 },
              ],
            });
            const ev = evDoc(doc);
            const expected = (40 * 21 - (4 - Math.PI) * 16) * 10;
            return assertSolidInvariants(ev.bodies[0], { expectedVolume: expected, envelope: { min: [0, 0, 0], max: [40, 21, 10] } });
          },
        },
        {
          id: 'TC-ENG-01-03',
          title: 'Pocket cut then re-extrude Join directly on pocket floor (studio#649)',
          budgetMs: 1200,
          run() {
            let doc = withIds({
              ...emptyDoc(),
              nodes: [
                { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
                { kind: 'extrude', sketch: 0, height: 20 },
                { kind: 'sketch', profile: 'rectangle', min: [18, 12], max: [42, 28], plane: { origin: [0, 0, 20], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
              ],
            });
            let ev = evDoc(doc);
            doc = runCmd('extrude', ev.doc, ev.bodies, { sketches: [2] }, { h: 8, op: 'cut' });
            ev = evDoc(doc, 'pocket cut');
            const floorFace = ev.bodies[0].mesh.faces.findIndex(
              (f, idx) => f.kind === 'plane' && f.normal[2] > 0.99 && Math.abs(faceCenterZ(ev.bodies[0], idx) - 12) < 0.25,
            );
            if (floorFace < 0) throw new Error('Pocket floor face at z=12 not found');
            doc = runCmd('extrude', ev.doc, ev.bodies, { faces: [{ body: 0, face: floorFace }] }, { h: 6, op: 'join' });
            ev = evDoc(doc, 'pocket floor join extrude');
            const expected = 60 * 40 * 20 - 24 * 16 * 8 + 24 * 16 * 6;
            return assertSolidInvariants(ev.bodies[0], { expectedVolume: expected, envelope: { min: [0, 0, 0], max: [60, 40, 20] } });
          },
        },
        {
          id: 'TC-ENG-01-04',
          title: 'Shell + through hole + internal boss chain',
          budgetMs: 1500,
          run() {
            let doc = withIds({
              ...emptyDoc(),
              nodes: [
                { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [50, 40] },
                { kind: 'extrude', sketch: 0, height: 25 },
              ],
            });
            let ev = evDoc(doc);
            const topFace = ev.bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99);
            doc = runCmd('shell', ev.doc, ev.bodies, { faces: [{ body: 0, face: topFace }] }, { t: 2.5 });
            ev = evDoc(doc, 'shell');
            const sideFace = ev.bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[0] > 0.99);
            doc = runCmd('hole', ev.doc, ev.bodies, { faces: [{ body: 0, face: sideFace }] }, { d: 8 });
            ev = evDoc(doc, 'shell + hole');
            return assertSolidInvariants(ev.bodies[0], { envelope: { min: [0, 0, 0], max: [50, 40, 25] } });
          },
        },
        {
          id: 'TC-ENG-01-05',
          title: 'Slot profile extrude + Mirror (new body)',
          budgetMs: 1000,
          run() {
            const slotLoop = [
              { kind: 'line', start: [6, 0] },
              { kind: 'arc', start: [24, 0], center: [24, 6], direction: 'ccw' },
              { kind: 'line', start: [24, 12] },
              { kind: 'arc', start: [6, 12], center: [6, 6], direction: 'ccw' },
            ];
            const doc = withIds({
              ...emptyDoc(),
              nodes: [
                { kind: 'sketch', profile: 'loop', segments: slotLoop },
                { kind: 'extrude', sketch: 0, height: 10 },
              ],
            });
            const ev = evDoc(doc);
            const v0 = ev.bodies[0].volume;
            // 1. Tangent-touching mirror across yz (x=0): produces 2 strict-manifold bodies tangent at (0, 6, z)
            const tangentDoc = runCmd('mirror', ev.doc, ev.bodies, { bodies: [0] }, { plane: 'yz', result: 'separate' });
            const evTangent = evDoc(tangentDoc, 'mirror tangent');
            if (evTangent.bodies.length !== 2) throw new Error(`Mirror separate expected 2 bodies, got ${evTangent.bodies.length}`);
            const snapT = rt.snapshotOf(tangentDoc);
            for (const out of snapT.outputs) {
              const tChk = rt.cad.checkBrep(out.brep, { strict: true });
              if (!tChk.valid) throw new Error(`INV-1: tangent mirror B-rep invalid: ${tChk.issues.join('; ')}`);
            }
            const totalTangentVol = evTangent.bodies.reduce((s, b) => s + b.volume, 0);
            if (Math.abs(totalTangentVol - 2 * v0) > v0 * 0.02) {
              throw new Error(`INV-2: tangent mirror volume ${totalTangentVol} != 2*${v0}`);
            }
            // 2. Overlapping mirror across x=0 (at: 0): merges cleanly into 1 strict watertight single-shell solid
            const overlapSlot = [
              { kind: 'line', start: [4, 0] },
              { kind: 'arc', start: [24, 0], center: [24, 6], direction: 'ccw' },
              { kind: 'line', start: [24, 12] },
              { kind: 'arc', start: [4, 12], center: [4, 6], direction: 'ccw' },
            ];
            let doc2 = withIds({
              ...emptyDoc(),
              nodes: [
                { kind: 'sketch', profile: 'loop', segments: overlapSlot },
                { kind: 'extrude', sketch: 0, height: 10 },
              ],
            });
            let ev2 = evDoc(doc2);
            doc2 = runCmd('mirror', ev2.doc, ev2.bodies, { bodies: [0] }, { plane: 'yz', at: 0, result: 'combined' });
            ev2 = evDoc(doc2, 'mirror overlap');
            const snapO = rt.snapshotOf(doc2);
            const oBrep = snapO.outputs[snapO.outputs.length - 1].brep;
            const oChk = rt.cad.checkBrep(oBrep, { strict: true });
            if (!oChk.valid || oBrep.bodies.length !== 1) {
              throw new Error(`INV-1: overlap mirror expected 1 strict solid, got bodies=${oBrep.bodies.length}, valid=${oChk.valid}`);
            }
            return assertSolidInvariants(ev2.bodies[0]);
          },
        },
        {
          id: 'TC-ENG-01-06',
          title: 'NEMA-17 4-hole circular pattern through-holes (#4192)',
          budgetMs: 1200,
          run() {
            const holes = [[31 / 2, 31 / 2], [-31 / 2, 31 / 2], [-31 / 2, -31 / 2], [31 / 2, -31 / 2]];
            const doc = withIds({
              ...emptyDoc(),
              nodes: [
                { kind: 'sketch', profile: 'rectangle', min: [-21, -21], max: [21, 21] },
                { kind: 'extrude', sketch: 0, height: 6 },
                ...holes.map(([x, y], i) => ({
                  kind: 'hole',
                  parent: { node: i === 0 ? 1 : 1 + i, side: 'solid' },
                  center: [x, y],
                  radius: 1.6,
                })),
              ],
            });
            const ev = evDoc(doc);
            const expected = 42 * 42 * 6 - 4 * Math.PI * 1.6 * 1.6 * 6;
            return assertSolidInvariants(ev.bodies[0], { expectedVolume: expected, envelope: { min: [-21, -21, 0], max: [21, 21, 6] } });
          },
        },
        {
          id: 'TC-ENG-01-07',
          title: 'Disjoint Boolean Intersect & Union refuse cleanly (#4163, #4169)',
          budgetMs: 800,
          run() {
            const base = withIds({
              ...emptyDoc(),
              nodes: [
                { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
                { kind: 'extrude', sketch: 0, height: 10 },
                { kind: 'sketch', profile: 'rectangle', min: [30, 0], max: [40, 10] },
                { kind: 'extrude', sketch: 2, height: 10 },
              ],
            });
            // Direct kernel document evaluation for disjoint union & intersect
            const evUnion = evaluateDoc(withIds({ ...base, nodes: [...base.nodes, { kind: 'union', parent: { node: 1, side: 'solid' }, tool: { node: 3, side: 'solid' } }] }), 0);
            if (evUnion.ok) throw new Error('Disjoint union must refuse cleanly instead of succeeding');
            const evInt = evaluateDoc(withIds({ ...base, nodes: [...base.nodes, { kind: 'intersect', parent: { node: 1, side: 'solid' }, tool: { node: 3, side: 'solid' } }] }), 0);
            if (evInt.ok) throw new Error('Disjoint intersect must refuse cleanly instead of vanishing');
            return { tris: 0 };
          },
        },
        {
          id: 'TC-ENG-01-08',
          title: '3-body chained Boolean (Union -> Difference)',
          budgetMs: 1500,
          run() {
            let doc = withIds({
              ...emptyDoc(),
              nodes: [
                { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 30] },
                { kind: 'extrude', sketch: 0, height: 20 },
                { kind: 'sketch', profile: 'circle', center: [30, 15], radius: 10 },
                { kind: 'extrude', sketch: 2, height: 20 },
              ],
            });
            let ev = evDoc(doc);
            doc = runCmd('union', ev.doc, ev.bodies, { bodies: [0, 1] });
            ev = evDoc(doc, 'union');
            const skIdx = ev.doc.nodes.length;
            doc = withIds({
              ...ev.doc,
              nodes: [
                ...ev.doc.nodes,
                { kind: 'sketch', profile: 'circle', center: [15, 15], radius: 6 },
                { kind: 'extrude', sketch: skIdx, height: 20 },
              ],
            });
            ev = evDoc(doc);
            doc = runCmd('difference', ev.doc, ev.bodies, { bodies: [0, 1] });
            ev = evDoc(doc, 'difference');
            return assertSolidInvariants(ev.bodies[0], { envelope: { min: [0, 0, 0], max: [40, 30, 20] } });
          },
        },
        {
          id: 'TC-ENG-01-09',
          title: 'Steinmetz 2- & 3-cylinder intersection (R=15) analytic volume < 1e-12 & strict B-Rep (#5454)',
          budgetMs: 2500,
          run() {
            const { part: kPart, Location } = cadApi;
            const D1 = { density: 1 };
            const R = 15;
            const H = 40;
            const cylZ = kPart('steinmetz').cylinder({ r: R, h: H }).moved(Location.of({ position: [0, 0, -H / 2] }));
            const st2 = cylZ.intersect(q =>
              q.cylinder({ r: R, h: H })
                .moved(Location.of({ position: [0, 0, -H / 2] }))
                .moved(Location.of({ rotation: [0, 90, 0] })),
            );
            const v2 = st2.mass(D1).volume;
            const exp2 = (16 / 3) * R * R * R; // 18,000 mm^3
            const rel2 = Math.abs(v2 - exp2) / exp2;
            if (rel2 >= 1e-12) {
              throw new Error(`INV-2 (Steinmetz 2-cyl): volume=${v2} != ${exp2} (relErr=${rel2.toExponential(3)} >= 1e-12)`);
            }
            const brep2 = cad.evaluateCadPart(st2.doc).outputs[0].brep;
            const chk2 = cad.checkBrep(brep2, { strict: true });
            if (!chk2.valid) throw new Error(`INV-1 (Steinmetz 2-cyl): strict checkBrep failed: ${chk2.issues.join('; ')}`);
            if (brep2.faces.length > 12) throw new Error(`INV-6 (Steinmetz 2-cyl): face explosion (${brep2.faces.length} > 12)`);

            const st3 = st2.intersect(q =>
              q.cylinder({ r: R, h: H })
                .moved(Location.of({ position: [0, 0, -H / 2] }))
                .moved(Location.of({ rotation: [90, 0, 0] })),
            );
            const v3 = st3.mass(D1).volume;
            const exp3 = 8 * (2 - Math.SQRT2) * R * R * R; // 15,816.233815926433 mm^3
            const rel3 = Math.abs(v3 - exp3) / exp3;
            if (rel3 >= 1e-12) {
              throw new Error(`INV-2 (Steinmetz 3-cyl): volume=${v3} != ${exp3} (relErr=${rel3.toExponential(3)} >= 1e-12)`);
            }
            const brep3 = cad.evaluateCadPart(st3.doc).outputs[0].brep;
            const mesh3 = st3.meshes()[0];
            return assertSolidInvariants(
              { mesh: mesh3, volume: v3 },
              {
                brep: brep3,
                checkBrep: cad.checkBrep,
                maxFaces: 16,
                expectedVolume: exp3,
                expectedVolumeRelTol: 1e-12,
                envelope: { min: [-R, -R, -R], max: [R, R, R], tol: 0.05 },
              },
            );
          },
        },
        {
          id: 'TC-ENG-01-10',
          title: 'Inscribed tangent cylinder subtraction refuses cleanly without invalid B-Rep (#4200)',
          budgetMs: 1200,
          run() {
            const { part: kPart, Location, BarocssError } = cadApi;
            const cases = [
              ['cyl-in-cyl tangent', () => kPart('t1').cylinder({ r: 10, h: 20 }).subtract(q => q.cylinder({ r: 5, h: 20 }).moved(Location.of({ position: [5, 0, 0] })))],
              ['cyl-in-box tangent', () => kPart('t2').box({ w: 20, d: 20, h: 20 }).subtract(q => q.cylinder({ r: 5, h: 20 }).moved(Location.of({ position: [5, 10, 0] })))],
            ];
            for (const [label, build] of cases) {
              try {
                const p = build();
                const brep = cad.evaluateCadPart(p.doc).outputs[0]?.brep;
                const chk = brep ? cad.checkBrep(brep, { strict: true }) : { valid: false, issues: ['missing brep'] };
                if (!chk.valid) {
                  throw new Error(`INV-1 (#4200 ${label}): silently returned invalid B-Rep: ${chk.issues.join('; ')}`);
                }
              } catch (err) {
                if (!(err instanceof BarocssError)) {
                  throw new Error(`INV-1 (#4200 ${label}): expected structured BarocssError refusal, got ${err}`);
                }
              }
            }
            return { tris: 0 };
          },
        },
      ],
    },

    // =========================================================================
    // SUITE 02 — 필렛 · 모따기 · 직접 편집 극한
    // =========================================================================
    {
      id: '02',
      name: 'Fillet, Chamfer & Direct Edit Extremes',
      cases: [
        {
          id: 'TC-ENG-02-01',
          title: 'Rounded rect (40x21 R4) top chamfer 1.5mm has zero bottom spikes/flaps (#4198)',
          budgetMs: 1500,
          run() {
            let doc = withIds({
              ...emptyDoc(),
              nodes: [
                { kind: 'sketch', profile: 'loop', segments: roundedRectLoop(40, 21, 4) },
                { kind: 'extrude', sketch: 0, height: 10 },
              ],
            });
            let ev = evDoc(doc);
            const topEdges = ev.bodies[0].mesh.edges
              .map((e, i) => ({ e, i }))
              .filter(({ e }) => Math.abs((e.a?.[2] ?? e.mid?.[2] ?? 0) - 10) < 0.05 && Math.abs((e.b?.[2] ?? e.mid?.[2] ?? 0) - 10) < 0.05)
              .map(({ i }) => ({ body: 0, edge: i }));
            if (topEdges.length === 0) throw new Error('No top edges found on rounded rect extrude');
            // Test BOTH full top chain chamfer AND single top straight edge chamfer (#4198)!
            for (const edgeSet of [topEdges, [topEdges[0]]]) {
              const d = runCmd('chamfer', ev.doc, ev.bodies, { edges: edgeSet }, { distance: 1.5 });
              const evC = evDoc(d, `rounded rect top chamfer (${edgeSet.length} edges)`);
              assertSolidInvariants(evC.bodies[0], {
                envelope: { min: [0, 0, 0], max: [40, 21, 10], tol: 0.05 },
              });
              const pos = evC.bodies[0].mesh.positions;
              let cornerSpikes = 0;
              for (let v = 0; v < pos.length; v += 3) {
                const x = pos[v], y = pos[v + 1], z = pos[v + 2];
                if (z < 2.0) {
                  const dx = Math.max(0, 4 - x, x - 36);
                  const dy = Math.max(0, 4 - y, y - 17);
                  if (dx > 0 && dy > 0 && Math.hypot(dx, dy) > 4.08) cornerSpikes++;
                }
              }
              if (cornerSpikes > 0) {
                throw new Error(`INV-3 (#4198): ${cornerSpikes} spike/flap vertices protruding outside bottom R4 corner envelope (${edgeSet.length} edges)!`);
              }
            }
            doc = runCmd('chamfer', ev.doc, ev.bodies, { edges: topEdges }, { distance: 1.5 });
            ev = evDoc(doc, 'rounded rect top chamfer');
            return assertSolidInvariants(ev.bodies[0], {
              envelope: { min: [0, 0, 0], max: [40, 21, 10], tol: 0.05 },
            });
          },
        },
        {
          id: 'TC-ENG-02-02',
          title: 'Rounded rect (40x21 R4) top tangent chain fillet R1.5',
          budgetMs: 1500,
          run() {
            let doc = withIds({
              ...emptyDoc(),
              nodes: [
                { kind: 'sketch', profile: 'loop', segments: roundedRectLoop(40, 21, 4) },
                { kind: 'extrude', sketch: 0, height: 10 },
              ],
            });
            let ev = evDoc(doc);
            const topEdges = ev.bodies[0].mesh.edges
              .map((e, i) => ({ e, i }))
              .filter(({ e }) => Math.abs((e.a?.[2] ?? 0) - 10) < 0.05 && Math.abs((e.b?.[2] ?? 0) - 10) < 0.05)
              .map(({ i }) => ({ body: 0, edge: i }));
            doc = runCmd('fillet', ev.doc, ev.bodies, { edges: topEdges }, { radius: 1.5 });
            ev = evDoc(doc, 'rounded rect top fillet');
            return assertSolidInvariants(ev.bodies[0], { envelope: { min: [0, 0, 0], max: [40, 21, 10], tol: 0.05 } });
          },
        },
        {
          id: 'TC-ENG-02-03',
          title: '3-edge corner intersection fillet (Suitcase Corner R4)',
          budgetMs: 1500,
          run() {
            let doc = withIds({
              ...emptyDoc(),
              nodes: [
                { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
                { kind: 'extrude', sketch: 0, height: 20 },
              ],
            });
            let ev = evDoc(doc);
            const cornerEdges = ev.bodies[0].mesh.edges
              .map((e, i) => ({ e, i }))
              .filter(({ e }) => {
                const touches = p => Math.hypot(p[0] - 40, p[1] - 30, p[2] - 20) < 0.05;
                return e.a && e.b && (touches(e.a) || touches(e.b));
              })
              .map(({ i }) => ({ body: 0, edge: i }));
            if (cornerEdges.length !== 3) throw new Error(`Expected 3 corner edges, got ${cornerEdges.length}`);
            doc = runCmd('fillet', ev.doc, ev.bodies, { edges: cornerEdges }, { radius: 4 });
            ev = evDoc(doc, '3-edge corner fillet');
            return assertSolidInvariants(ev.bodies[0], { envelope: { min: [0, 0, 0], max: [40, 30, 20], tol: 0.05 } });
          },
        },
        {
          id: 'TC-ENG-02-04',
          title: 'Oversize fillet/chamfer cleanly refused without corrupt mesh',
          budgetMs: 800,
          run() {
            const base = withIds({
              ...emptyDoc(),
              nodes: [
                { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [10, 10] },
                { kind: 'extrude', sketch: 0, height: 10 },
              ],
            });
            const ev = evDoc(base);
            const allEdges = ev.bodies[0].mesh.edges.map((_, i) => ({ body: 0, edge: i }));
            const badFillet = runCmd('fillet', ev.doc, ev.bodies, { edges: allEdges }, { radius: 8 });
            const res = evaluateDoc(badFillet, 0);
            if (res.ok) throw new Error('Oversize R8 fillet on 10mm cube must refuse cleanly');
            return { tris: 0 };
          },
        },
        {
          id: 'TC-ENG-02-05',
          title: 'Through-hole inner cylinder offset-face +2mm and -1mm (studio#550)',
          budgetMs: 1200,
          run() {
            const ev0 = evDoc(starterDoc());
            const holeFace = ev0.bodies[0].mesh.faces.findIndex(isCylFace);
            if (holeFace < 0) throw new Error('Hole cylinder face not found');
            const docPlus = runCmd('offset-face', ev0.doc, ev0.bodies, { faces: [{ body: 0, face: holeFace }] }, { d: 2 });
            const evPlus = evDoc(docPlus, 'offset-face +2');
            if (evPlus.bodies[0].volume <= ev0.bodies[0].volume) {
              throw new Error(`Expected +2mm hole wall offset to increase solid volume (${evPlus.bodies[0].volume} <= ${ev0.bodies[0].volume})`);
            }
            const docMinus = runCmd('offset-face', ev0.doc, ev0.bodies, { faces: [{ body: 0, face: holeFace }] }, { d: -1 });
            const evMinus = evDoc(docMinus, 'offset-face -1');
            if (evMinus.bodies[0].volume >= ev0.bodies[0].volume) {
              throw new Error('Expected -1mm hole wall offset to enlarge hole & decrease volume');
            }
            return assertSolidInvariants(evMinus.bodies[0], { envelope: { min: [0, 0, 0], max: [64, 32, 8] } });
          },
        },
        {
          id: 'TC-ENG-02-06',
          title: 'Planar offset-face +5mm followed by top edge fillet R2',
          budgetMs: 1000,
          run() {
            let doc = withIds({
              ...emptyDoc(),
              nodes: [
                { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 30] },
                { kind: 'extrude', sketch: 0, height: 10 },
              ],
            });
            let ev = evDoc(doc);
            const topFace = ev.bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99);
            doc = runCmd('offset-face', ev.doc, ev.bodies, { faces: [{ body: 0, face: topFace }] }, { d: 5 });
            ev = evDoc(doc, 'offset-face +5');
            const topEdge = ev.bodies[0].mesh.edges.findIndex(e => e.a && e.b && Math.abs(e.a[2] - 15) < 0.05 && Math.abs(e.b[2] - 15) < 0.05);
            doc = runCmd('fillet', ev.doc, ev.bodies, { edges: [{ body: 0, edge: topEdge }] }, { radius: 2 });
            ev = evDoc(doc, 'post-offset fillet');
            return assertSolidInvariants(ev.bodies[0], { envelope: { min: [0, 0, 0], max: [40, 30, 15], tol: 0.05 } });
          },
        },
        {
          id: 'TC-ENG-02-07',
          title: 'Parametric rebuild W=60->80 H=10->15 preserves hole',
          budgetMs: 1000,
          run() {
            const make = (W, H) => withIds({
              ...emptyDoc(),
              parameters: { W, H },
              nodes: [
                { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [{ parameter: 'W' }, 30] },
                { kind: 'extrude', sketch: 0, height: { parameter: 'H' } },
                { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [20, 15], radius: 4 },
              ],
            });
            const ev1 = evDoc(make(60, 10));
            const ev2 = evDoc(make(80, 15));
            const expected2 = 80 * 30 * 15 - Math.PI * 16 * 15;
            if (ev2.bodies[0].volume <= ev1.bodies[0].volume) throw new Error('Rebuild volume did not scale');
            return assertSolidInvariants(ev2.bodies[0], { expectedVolume: expected2, envelope: { min: [0, 0, 0], max: [80, 30, 15] } });
          },
        },
        {
          id: 'TC-ENG-02-08',
          title: 'Hollow shell on solid cylinder without BOOLEAN_REFUSED (studio#666)',
          budgetMs: 1500,
          run() {
            let doc = withIds({
              ...emptyDoc(),
              nodes: [
                { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 15 },
                { kind: 'extrude', sketch: 0, height: 30 },
              ],
            });
            let ev = evDoc(doc);
            const v0 = ev.bodies[0].volume;
            const topFace = ev.bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99);
            doc = runCmd('shell', ev.doc, ev.bodies, { faces: [{ body: 0, face: topFace }] }, { t: 2 });
            ev = evDoc(doc, 'cylinder hollow shell');
            if (ev.bodies[0].volume >= v0) throw new Error('Hollowed cylinder did not reduce volume');
            return assertSolidInvariants(ev.bodies[0], { envelope: { min: [-15, -15, 0], max: [15, 15, 30], tol: 0.1 } });
          },
        },
      ],
    },

    // =========================================================================
    // SUITE 03 — 곡면 · NURBS · 봉합(Sew)
    // =========================================================================
    {
      id: '03',
      name: 'Surface, NURBS & Sew Torture',
      cases: [
        {
          id: 'TC-ENG-03-01',
          title: 'Offset surface 5mm -> Thicken 3mm preserves Bracket-01 hole',
          budgetMs: 1200,
          run() {
            let ev = evDoc(starterDoc());
            const topFace = ev.bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99);
            let doc = runCmd('offset-surface', ev.doc, ev.bodies, { faces: [{ body: 0, face: topFace }] }, { distance: 5 });
            ev = evDoc(doc, 'offset-surface');
            const surfIdx = ev.bodies.length - 1;
            doc = runCmd('thicken', ev.doc, ev.bodies, { bodies: [surfIdx] }, { t: 3 });
            ev = evDoc(doc, 'thicken');
            const outBody = ev.bodies[ev.bodies.length - 1];
            const outBrep = snapshotOf(doc).outputs.at(-1)?.brep;
            const expected = (64 * 32 - Math.PI * 16) * 3;
            return assertSolidInvariants(outBody, { expectedVolume: expected, brep: outBrep, checkBrep: cad.checkBrep, maxFaces: 12 });
          },
        },
        {
          id: 'TC-ENG-03-02',
          title: 'Holed solid Unstitch all faces -> Sew restores solid (#4158, #4159, #4176)',
          budgetMs: 1500,
          run() {
            let ev = evDoc(starterDoc());
            const v0 = ev.bodies[0].volume;
            const allFaces = ev.bodies[0].mesh.faces.map((_, i) => ({ body: 0, face: i }));
            let doc = runCmd('unstitch-surface', ev.doc, ev.bodies, { faces: allFaces });
            ev = evDoc(doc, 'unstitch');
            const bodyIndices = ev.bodies.map((_, i) => i);
            doc = runCmd('sew', ev.doc, ev.bodies, { bodies: bodyIndices });
            ev = evDoc(doc, 'sew');
            return assertSolidInvariants(ev.bodies[0], { expectedVolume: v0 });
          },
        },
        {
          id: 'TC-ENG-03-03',
          title: 'Open 3-point arc -> Surface Extrude -> Thicken to solid',
          budgetMs: 1200,
          run() {
            let doc = withIds({
              ...emptyDoc(),
              nodes: [
                {
                  kind: 'sketch',
                  profile: 'loop',
                  segments: [{ kind: 'arc', start: [0, 0], end: [20, 0], center: [10, -5], direction: 'cw' }],
                  end: [20, 0],
                  closed: false,
                },
              ],
            });
            let ev = evDoc(doc);
            doc = runCmd('surface-extrude', ev.doc, ev.bodies, { sketches: [0] }, { distance: 20 });
            ev = evDoc(doc, 'surface-extrude');
            doc = runCmd('thicken', ev.doc, ev.bodies, { bodies: [0] }, { t: 2 });
            ev = evDoc(doc, 'thicken curved');
            const thickBrep = snapshotOf(doc).outputs.at(-1)?.brep;
            return assertSolidInvariants(ev.bodies[0], { brep: thickBrep, checkBrep: cad.checkBrep, maxFaces: 12 });
          },
        },
        {
          id: 'TC-ENG-03-04',
          title: 'Multi-section Loft (30x30 rect -> R10 circle) watertight solid',
          budgetMs: 1500,
          run() {
            let doc = withIds({
              ...emptyDoc(),
              nodes: [
                { kind: 'sketch', profile: 'rectangle', min: [-15, -15], max: [15, 15] },
                { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 10, plane: { origin: [0, 0, 25], normal: [0, 0, 1], xAxis: [1, 0, 0] } },
              ],
            });
            let ev = evDoc(doc);
            doc = runCmd('loft', ev.doc, ev.bodies, { sketches: [0, 1] });
            ev = evDoc(doc, 'loft');
            return assertSolidInvariants(ev.bodies[0], { envelope: { min: [-15, -15, 0], max: [15, 15, 25], tol: 0.2 } });
          },
        },
        {
          id: 'TC-ENG-03-05',
          title: 'Sweep circular profile along 90-degree bent path',
          budgetMs: 1500,
          run() {
            const doc = withIds({
              ...emptyDoc(),
              nodes: [
                {
                  kind: 'sketch',
                  profile: 'circle',
                  center: [0, 0],
                  radius: 3,
                  plane: { origin: [0, 0, 0], normal: [1, 0, 0], xAxis: [0, 1, 0] },
                },
                {
                  kind: 'sweep',
                  sketch: 0,
                  path: [
                    { kind: 'straight', length: 20 },
                    { kind: 'bend', radius: 10, angle: 90, toward: 'y' },
                    { kind: 'straight', length: 15 },
                  ],
                },
              ],
            });
            const ev = evDoc(doc, 'sweep');
            return assertSolidInvariants(ev.bodies[0]);
          },
        },
        {
          id: 'TC-ENG-03-06',
          title: 'Surface Extrude closed rect -> Cap Surface closes top/bottom',
          budgetMs: 1200,
          run() {
            let doc = withIds({
              ...emptyDoc(),
              nodes: [{ kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] }],
            });
            let ev = evDoc(doc);
            doc = runCmd('surface-extrude', ev.doc, ev.bodies, { sketches: [0] }, { distance: 15 });
            ev = evDoc(doc, 'surface-extrude');
            doc = runCmd('cap-surface', ev.doc, ev.bodies, { bodies: [0] });
            ev = evDoc(doc, 'cap-surface');
            return assertSolidInvariants(ev.bodies[0]);
          },
        },
        {
          id: 'TC-ENG-03-07',
          title: 'Revolve 360° solid stability & analytic volume',
          budgetMs: 1000,
          run() {
            let doc = withIds({
              ...emptyDoc(),
              nodes: [{ kind: 'sketch', profile: 'rectangle', min: [10, 0], max: [20, 15] }],
            });
            let ev = evDoc(doc);
            doc = runCmd('revolve', ev.doc, ev.bodies, { sketches: [0] }, { deg: 360 });
            ev = evDoc(doc, 'revolve');
            const expected = Math.PI * (20 * 20 - 10 * 10) * 15;
            return assertSolidInvariants(ev.bodies[0], { expectedVolume: expected });
          },
        },
      ],
    },

    // =========================================================================
    // SUITE 04 — 판금 · 플라스틱 · 제조 피처
    // =========================================================================
    {
      id: '04',
      name: 'Sheet Metal, Plastic & Manufacturing Features',
      cases: [
        {
          id: 'TC-ENG-04-01',
          title: 'Sheet plate 1.5mm + 90° flange 20mm + flat pattern + DXF (studio#611)',
          budgetMs: 1500,
          run() {
            let doc = withIds({ ...emptyDoc(), nodes: [{ kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [43, 26] }] });
            let ev = evDoc(doc);
            doc = runCmd('sheet-plate', ev.doc, ev.bodies, { sketches: [0] }, { t: 1.5 });
            ev = evDoc(doc, 'sheet-plate');
            const edge = ev.bodies[0].mesh.edges.findIndex(
              e => e.straight && Math.abs(e.a[2] - 1.5) < 0.01 && Math.abs(e.b[2] - 1.5) < 0.01 && Math.abs(e.a[1]) < 0.01 && Math.abs(e.b[1]) < 0.01,
            );
            doc = runCmd('sheet-flange', ev.doc, ev.bodies, { edges: [{ body: 0, edge }] }, { length: 20, angle: 90 });
            ev = evDoc(doc, 'sheet-flange');
            const body = ev.bodies[0];
            if (!body.flat || body.flat.bends.length !== 1) throw new Error('INV-4: missing flat pattern or bend');
            const dxfDoc = cadSheet.flatPatternDxf(body.flat);
            const dxfOut = cad.writeDxf(dxfDoc, { version: 'AC1015' });
            if (!dxfOut.bytes || dxfOut.bytes.length < 100) throw new Error('INV-5: invalid flat DXF bytes');
            return assertSolidInvariants(body);
          },
        },
        {
          id: 'TC-ENG-04-02',
          title: 'Offset surface 5mm -> Thicken 3mm -> Sheet Convert -> Flange 20mm 90° -> Flat Pattern (#4197)',
          budgetMs: 2500,
          run() {
            let ev = evDoc(starterDoc());
            const topFace = ev.bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99);
            let doc = runCmd('offset-surface', ev.doc, ev.bodies, { faces: [{ body: 0, face: topFace }] }, { distance: 5 });
            ev = evDoc(doc, 'offset-surface');
            const surfIdx = ev.bodies.length - 1;
            doc = runCmd('thicken', ev.doc, ev.bodies, { bodies: [surfIdx] }, { t: 3 });
            ev = evDoc(doc, 'thicken');
            const thickIdx = ev.bodies.length - 1;
            const thickTopFace = ev.bodies[thickIdx].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99);
            doc = runCmd('sheet-convert', ev.doc, ev.bodies, { faces: [{ body: thickIdx, face: thickTopFace }] });
            ev = evDoc(doc, 'sheet-convert');
            const sheetIdx = ev.bodies.length - 1;
            const straightEdge = ev.bodies[sheetIdx].mesh.edges.findIndex(
              e => e.straight && Math.hypot(e.a[0] - e.b[0], e.a[1] - e.b[1]) > 20 && Math.abs(e.a[2] - e.b[2]) < 0.05,
            );
            if (straightEdge < 0) throw new Error('No straight edge found on converted sheet body');
            doc = runCmd('sheet-flange', ev.doc, ev.bodies, { edges: [{ body: sheetIdx, edge: straightEdge }] }, { length: 20, angle: 90 });
            ev = evDoc(doc, 'converted sheet flange');
            const sheetBody = ev.bodies[ev.bodies.length - 1];
            if (sheetBody.flatRefused) {
              throw new Error(`INV-4 (#4197): flat pattern refused: ${sheetBody.flatRefused}`);
            }
            if (!sheetBody.flat) throw new Error('INV-4 (#4197): sheetBody.flat is missing');
            return assertSolidInvariants(sheetBody);
          },
        },
        {
          id: 'TC-ENG-04-03',
          title: 'Sheet Louver default settings on sheet plate (studio#696)',
          budgetMs: 1500,
          run() {
            let doc = withIds({ ...emptyDoc(), nodes: [{ kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] }] });
            let ev = evDoc(doc);
            doc = runCmd('sheet-plate', ev.doc, ev.bodies, { sketches: [0] }, { t: 1.5 });
            ev = evDoc(doc, 'sheet-plate');
            const topFace = ev.bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99);
            doc = runCmd('sheet-louver', ev.doc, ev.bodies, { faces: [{ body: 0, face: topFace }] });
            ev = evDoc(doc, 'sheet-louver');
            return assertSolidInvariants(ev.bodies[0]);
          },
        },
        {
          id: 'TC-ENG-04-04',
          title: 'Plastic Vent (38.5x12 overlapping Hole Ø8 at default center) on Bracket-01 top face (#4196)',
          budgetMs: 2500,
          run() {
            const ev = evDoc(starterDoc());
            const topFace = ev.bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99);
            // Case A: Default Studio vent on Bracket-01 top face (U=29.5, V=24 -> exact tangency with Hole Ø8 at y=20)
            const docA = runCmd('vent', ev.doc, ev.bodies, { faces: [{ body: 0, face: topFace }] }, { width: 38.5, height: 12, x: 29.5, y: 24 });
            const evA = evDoc(docA, 'vent 38.5x12 tangent to Hole Ø8 (#4196)');
            assertSolidInvariants(evA.bodies[0], { envelope: { min: [0, 0, 0], max: [64, 32, 8], tol: 0.05 } });
            // Case B: Rotated 12x12 angle 15° at U=29.5, V=24 (second repro from #4196)
            const docB = runCmd('vent', ev.doc, ev.bodies, { faces: [{ body: 0, face: topFace }] }, { width: 12, height: 12, angle: 15, x: 29.5, y: 24 });
            const evB = evDoc(docB, 'vent 12x12 15° tangent to Hole Ø8 (#4196)');
            return assertSolidInvariants(evB.bodies[0], { envelope: { min: [0, 0, 0], max: [64, 32, 8], tol: 0.05 } });
          },
        },
        {
          id: 'TC-ENG-04-05',
          title: 'Plastic Vent control on unholed flat plate',
          budgetMs: 2000,
          run() {
            let doc = withIds({
              ...emptyDoc(),
              nodes: [
                { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [64, 32] },
                { kind: 'extrude', sketch: 0, height: 8 },
              ],
            });
            let ev = evDoc(doc);
            const v0 = ev.bodies[0].volume;
            const topFace = ev.bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99);
            doc = runCmd('vent', ev.doc, ev.bodies, { faces: [{ body: 0, face: topFace }] });
            ev = evDoc(doc, 'vent control');
            if (ev.bodies[0].volume >= v0) throw new Error('Vent did not cut material');
            return assertSolidInvariants(ev.bodies[0]);
          },
        },
        {
          id: 'TC-ENG-04-06',
          title: 'Plastic Mounting Boss on flat plate',
          budgetMs: 2000,
          run() {
            let doc = withIds({
              ...emptyDoc(),
              nodes: [
                { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
                { kind: 'extrude', sketch: 0, height: 4 },
              ],
            });
            let ev = evDoc(doc);
            const v0 = ev.bodies[0].volume;
            const topFace = ev.bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99);
            doc = runCmd('mounting-boss', ev.doc, ev.bodies, { faces: [{ body: 0, face: topFace }] });
            ev = evDoc(doc, 'mounting-boss');
            if (ev.bodies[0].volume <= v0) throw new Error('Mounting boss did not add volume');
            return assertSolidInvariants(ev.bodies[0]);
          },
        },
        {
          id: 'TC-ENG-04-07',
          title: 'Plastic Snap-Fit on flat plate',
          budgetMs: 2000,
          run() {
            let doc = withIds({
              ...emptyDoc(),
              nodes: [
                { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [60, 40] },
                { kind: 'extrude', sketch: 0, height: 4 },
              ],
            });
            let ev = evDoc(doc);
            const v0 = ev.bodies[0].volume;
            const topFace = ev.bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99);
            doc = runCmd('snap-fit', ev.doc, ev.bodies, { faces: [{ body: 0, face: topFace }] });
            ev = evDoc(doc, 'snap-fit');
            if (ev.bodies[0].volume <= v0) throw new Error('Snap-fit did not add volume');
            return assertSolidInvariants(ev.bodies[0]);
          },
        },
        {
          id: 'TC-ENG-04-08',
          title: 'Cylinder Ø16x24 Thread (M16x1)',
          budgetMs: 3000,
          run() {
            let doc = withIds({
              ...emptyDoc(),
              nodes: [
                { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 8 },
                { kind: 'extrude', sketch: 0, height: 24 },
              ],
            });
            let ev = evDoc(doc);
            const cylFace = ev.bodies[0].mesh.faces.findIndex(isCylFace);
            if (cylFace < 0) throw new Error('Cylinder face not found');
            doc = runCmd('face-thread', ev.doc, ev.bodies, { faces: [{ body: 0, face: cylFace }] });
            ev = evDoc(doc, 'face-thread');
            return assertSolidInvariants(ev.bodies[0]);
          },
        },
        {
          id: 'TC-ENG-04-09',
          title: 'Cylinder Ø16x24 Knurl Diamond 24T performance & triangle budget (studio#582)',
          budgetMs: 5000,
          run() {
            let doc = withIds({
              ...emptyDoc(),
              nodes: [
                { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 8 },
                { kind: 'extrude', sketch: 0, height: 24 },
              ],
            });
            let ev = evDoc(doc);
            const cylFace = ev.bodies[0].mesh.faces.findIndex(isCylFace);
            if (cylFace < 0) throw new Error('Cylinder face not found');
            doc = runCmd('face-knurl', ev.doc, ev.bodies, { faces: [{ body: 0, face: cylFace }] }, { pattern: 'diamond', count: 24 });
            ev = evDoc(doc, 'face-knurl diamond 24T');
            return assertSolidInvariants(ev.bodies[0], { maxTris: 120_000 });
          },
        },
        {
          id: 'TC-ENG-04-10',
          title: 'Sheet metal bendAllowance/bendDeduction/outsideSetback negative, NaN & 180°+ guards (#4251)',
          budgetMs: 500,
          run() {
            const mustThrow = [
              ['bendAllowance(NaN)', () => cadSheet.bendAllowance(Number.NaN, 2, 2, 0.4)],
              ['bendAllowance(R=-2)', () => cadSheet.bendAllowance(Math.PI / 2, -2, 2, 0.4)],
              ['bendAllowance(T=-2)', () => cadSheet.bendAllowance(Math.PI / 2, 2, -2, 0.4)],
              ['bendAllowance(K=1.5)', () => cadSheet.bendAllowance(Math.PI / 2, 2, 2, 1.5)],
              ['bendAllowance(K=-0.1)', () => cadSheet.bendAllowance(Math.PI / 2, 2, 2, -0.1)],
              ['bendDeduction(NaN)', () => cadSheet.bendDeduction(Number.NaN, 2, 2, 0.4)],
              ['outsideSetback(angle<=0)', () => cadSheet.outsideSetback(-0.5, 2, 2)],
            ];
            for (const [label, fn] of mustThrow) {
              let threw = false;
              try {
                fn();
              } catch {
                threw = true;
              }
              if (!threw) throw new Error(`INV-2 (#4251): ${label} must throw structured error`);
            }
            for (const angle of [Math.PI, 1.25 * Math.PI]) {
              const ossb = cadSheet.outsideSetback(angle, 2, 2);
              const bd = cadSheet.bendDeduction(angle, 2, 2, 0.4);
              if (!Number.isNaN(ossb) || !Number.isNaN(bd)) {
                throw new Error(`INV-2 (#4251): angle=${angle} (>= pi) must yield NaN for OSSB/BD, got ossb=${ossb}, bd=${bd}`);
              }
            }
            const ba90 = cadSheet.bendAllowance(Math.PI / 2, 2, 2, 0.4);
            const ossb90 = cadSheet.outsideSetback(Math.PI / 2, 2, 2);
            const bd90 = cadSheet.bendDeduction(Math.PI / 2, 2, 2, 0.4);
            const expBa = (Math.PI / 2) * (2 + 0.4 * 2);
            if (Math.abs(ba90 - expBa) > 1e-12 || Math.abs(ossb90 - 4) > 1e-12 || Math.abs(bd90 - (8 - expBa)) > 1e-12) {
              throw new Error(`INV-2 (#4251): 90 deg closed-form mismatch (ba=${ba90}, ossb=${ossb90}, bd=${bd90})`);
            }
            return { tris: 0 };
          },
        },
      ],
    },

    // =========================================================================
    // SUITE 05 — 어셈블리 · 컨테이너 · 교환 라운드트립
    // =========================================================================
    {
      id: '05',
      name: 'Assembly, Container & Interop Round-Trip',
      cases: [
        {
          id: 'TC-ENG-05-01',
          title: 'Assembly mate DOF convergence (6 -> <6 -> 0 DOF, studio#579)',
          budgetMs: 800,
          run() {
            const box = makeBoxBrep(rt, 20, 20, 10);
            const asm0 = cadAssembly.createAssembly('DofTest');
            asm0.addPart('a', box, { fixed: true }).addPart('b', box, { transform: { position: [0, 0, 20] } });
            const s0 = cadAssembly.solveAssembly(asm0);
            if (s0.degreesOfFreedom !== 6) throw new Error(`Expected 6 DOF, got ${s0.degreesOfFreedom}`);

            const asm1 = cadAssembly.createAssembly('DofTest');
            asm1.addPart('a', box, { fixed: true }).addPart('b', box, { transform: { position: [0, 0, 20] } });
            asm1.addMate({ id: 'm1', kind: 'coincident', targetA: { part: 'a', origin: [0, 0, 10], axis: [0, 0, 1] }, targetB: { part: 'b', origin: [0, 0, 0], axis: [0, 0, -1] } });
            const s1 = cadAssembly.solveAssembly(asm1);
            if (s1.degreesOfFreedom >= 6) throw new Error(`Coincident mate did not reduce DOF (${s1.degreesOfFreedom})`);

            const asm2 = cadAssembly.createAssembly('DofTest');
            asm2.addPart('a', box, { fixed: true }).addPart('b', box, { transform: { position: [0, 0, 20] } });
            asm2.addMate({ id: 'm2', kind: 'rigid', targetA: { part: 'a', origin: [0, 0, 10], axis: [0, 0, 1] }, targetB: { part: 'b', origin: [0, 0, 0], axis: [0, 0, -1] } });
            const s2 = cadAssembly.solveAssembly(asm2);
            if (s2.degreesOfFreedom !== 0) throw new Error(`Rigid mate expected 0 DOF, got ${s2.degreesOfFreedom}`);
            return { tris: 0 };
          },
        },
        {
          id: 'TC-ENG-05-02',
          title: 'Assembly interference classification (clear / press-fit / collision)',
          budgetMs: 1000,
          run() {
            const box = makeBoxBrep(rt, 20, 20, 20);
            const checkGap = (dx, opts) => {
              const asm = cadAssembly.createAssembly('IntTest');
              asm.addPart('a', box, { fixed: true }).addPart('b', box, { transform: { position: [20 + dx, 0, 0] } });
              return cadAssembly.checkAssemblyInterference(cadAssembly.solveAssembly(asm), { computeExactVolume: true, ...opts });
            };
            const rClear = checkGap(5, {});
            if (rClear.hasCollision) throw new Error('Clear gap +5mm reported collision');
            const rPress = checkGap(-0.03, { inferPressFitMaxDepthMm: 0.05 });
            if (rPress.intentionalPairCount !== 1 || rPress.collisionPairCount !== 0) {
              throw new Error(`Press-fit -0.03mm misclassified: intentional=${rPress.intentionalPairCount}, collision=${rPress.collisionPairCount}`);
            }
            const rHit = checkGap(-2, { inferPressFitMaxDepthMm: 0.05 });
            if (!rHit.hasCollision || rHit.collisionPairCount !== 1) throw new Error('Collision -2mm not detected');
            return { tris: 0 };
          },
        },
        {
          id: 'TC-ENG-05-03',
          title: '.bcad embedded display-mesh-cache round-trip with custom outputs keys (studio#560)',
          budgetMs: 1000,
          async run() {
            const base = starterDoc();
            const customDoc = { ...base, outputs: { base_link: { node: base.nodes.length - 1, side: 'solid' } } };
            const ev = evDoc(customDoc);
            const bytes = encodeStudioFile(ev.doc, { cachedBodies: ev.bodies, cache: 'embedded' });
            const reopened = await readStudioFileWithCache(bytes);
            if ('error' in reopened) throw new Error(`INV-5 (#560): reopen failed: ${reopened.error}`);
            if (!reopened.cachedBodies?.length) throw new Error('INV-5 (#560): embedded display-mesh cache missed on reopen');
            return { tris: ev.bodies[0].mesh.indices.length / 3 };
          },
        },
        {
          id: 'TC-ENG-05-04',
          title: 'STEP AP214/AP242 write -> read round-trip volume fidelity',
          budgetMs: 1500,
          run() {
            const snap = snapshotOf(starterDoc());
            const brep = snap.outputs[0]?.brep;
            if (!brep) throw new Error('Missing B-Rep on starterDoc');
            const v0 = cad.brepMassProperties(brep, 2700).volume;
            const stepText = cad.exportStep(brep);
            const imported = cad.importStep(stepText);
            if (!imported) throw new Error('INV-5: STEP import returned empty B-Rep');
            const v1 = cad.brepMassProperties(imported, 2700).volume;
            const rel = Math.abs(v1 - v0) / v0;
            if (rel > 0.01) throw new Error(`INV-5: STEP round-trip volume drift ${(rel * 100).toFixed(2)}%`);
            return { tris: 0 };
          },
        },
        {
          id: 'TC-ENG-05-05',
          title: 'Binary STL export byte-length & finite normal check',
          budgetMs: 800,
          run() {
            const ev = evDoc(starterDoc());
            const m = ev.bodies[0].mesh;
            const stl = cad.encodeBinaryStl(m.positions, m.indices);
            if (!(stl instanceof Uint8Array) || stl.byteLength < 84) throw new Error('Invalid STL bytes');
            const count = new DataView(stl.buffer, stl.byteOffset, stl.byteLength).getUint32(80, true);
            if (stl.byteLength !== 84 + count * 50 || count < 12) {
              throw new Error(`INV-5: STL byteLength=${stl.byteLength} mismatch for ${count} tris`);
            }
            return { tris: count };
          },
        },
        {
          id: 'TC-ENG-05-06',
          title: 'Sheet flat pattern DXF (default / shop / cut-only) export validity',
          budgetMs: 1200,
          run() {
            let doc = withIds({ ...emptyDoc(), nodes: [{ kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [40, 25] }] });
            let ev = evDoc(doc);
            doc = runCmd('sheet-plate', ev.doc, ev.bodies, { sketches: [0] }, { t: 1.5 });
            ev = evDoc(doc);
            const edge = ev.bodies[0].mesh.edges.findIndex(e => e.straight && Math.abs(e.a[2] - 1.5) < 0.01 && Math.abs(e.b[2] - 1.5) < 0.01 && Math.abs(e.a[1]) < 0.01);
            doc = runCmd('sheet-flange', ev.doc, ev.bodies, { edges: [{ body: 0, edge }] }, { length: 15, angle: 90 });
            ev = evDoc(doc);
            const flat = ev.bodies[0].flat;
            for (const profile of ['default', 'shop', 'cut-only']) {
              const out = cad.writeDxf(cadSheet.flatPatternDxf(flat, { profile }), { version: 'AC1015' });
              const txt = new TextDecoder().decode(out.bytes);
              if (!txt.includes('ENTITIES') || !txt.includes('EOF')) {
                throw new Error(`INV-5: malformed DXF for profile ${profile}`);
              }
            }
            return { tris: ev.bodies[0].mesh.indices.length / 3 };
          },
        },
        {
          id: 'TC-ENG-05-07',
          title: 'Coplanar half-height assembly interference exact volume 2,000 mm³ (#4212)',
          budgetMs: 1000,
          run() {
            const { part: kPart, Location } = cadApi;
            const b1 = cad.evaluateCadPart(kPart('co1').box({ w: 20, d: 20, h: 10 }).doc).outputs[0].brep;
            const b2 = cad.evaluateCadPart(kPart('co2').box({ w: 20, d: 20, h: 10 }).moved(Location.of({ position: [10, 0, 0] })).doc).outputs[0].brep;
            const asm = cadAssembly.createAssembly('CoplanarHalfHeight2000');
            asm.addPart('a', b1, { fixed: true }).addPart('b', b2, { transform: { position: [0, 0, 0] } });
            const inter = cadAssembly.checkAssemblyInterference(cadAssembly.solveAssembly(asm), { computeExactVolume: true });
            if (!inter.hasCollision || inter.collisionPairCount !== 1 || inter.pairs.length !== 1) {
              throw new Error(`INV-2 (#4212): expected 1 collision pair, got hasCollision=${inter.hasCollision}, count=${inter.collisionPairCount}`);
            }
            const vol = inter.pairs[0].interferenceVolumeMm3;
            const rel = Math.abs(vol - 2000) / 2000;
            if (!Number.isFinite(vol) || rel > 1e-6) {
              throw new Error(`INV-2 (#4212): expected exact interference volume 2000 mm³, got ${vol} (rel=${rel})`);
            }
            return { tris: 0 };
          },
        },
      ],
    },

    // =========================================================================
    // SUITE 06 — 결정적 시드 퍼징 & 성능 예산 게이트
    // =========================================================================
    {
      id: '06',
      name: 'Seeded Fuzzing & Performance Budgets',
      cases: [
        {
          id: 'TC-ENG-06-01',
          title: '12-Seed rounded-rect extrude + top chamfer spike fuzzing (#4198)',
          budgetMs: 6000,
          run() {
            let totalTris = 0;
            for (let seed = 1; seed <= 12; seed++) {
              const rng = makeSeededRng(seed * 7919);
              const W = 25 + Math.round(rng() * 50);
              const H = 18 + Math.round(rng() * 40);
              const R = 2 + Math.round(rng() * 4);
              const D = 8 + Math.round(rng() * 16);
              const C = +(0.6 + rng() * 1.2).toFixed(2);
              let doc = withIds({
                ...emptyDoc(),
                nodes: [
                  { kind: 'sketch', profile: 'loop', segments: roundedRectLoop(W, H, R) },
                  { kind: 'extrude', sketch: 0, height: D },
                ],
              });
              let ev = evDoc(doc, `seed ${seed} extrude`);
              const topEdges = ev.bodies[0].mesh.edges
                .map((e, i) => ({ e, i }))
                .filter(({ e }) => e.a && e.b && Math.abs(e.a[2] - D) < 0.05 && Math.abs(e.b[2] - D) < 0.05)
                .map(({ i }) => ({ body: 0, edge: i }));
              doc = runCmd('chamfer', ev.doc, ev.bodies, { edges: topEdges }, { distance: C });
              ev = evDoc(doc, `seed ${seed} chamfer(${W}x${H} R${R} D${D} C${C})`);
              const st = assertSolidInvariants(ev.bodies[0], {
                envelope: { min: [0, 0, 0], max: [W, H, D], tol: 0.08 },
              });
              totalTris += st.tris;
            }
            return { tris: totalTris };
          },
        },
        {
          id: 'TC-ENG-06-02',
          title: '12-Seed Boolean cut (block minus random holes/pockets)',
          budgetMs: 5000,
          run() {
            let totalTris = 0;
            for (let seed = 1; seed <= 12; seed++) {
              const rng = makeSeededRng(seed * 3571);
              const W = 40 + Math.round(rng() * 40);
              const H = 30 + Math.round(rng() * 30);
              const D = 10 + Math.round(rng() * 15);
              const r = 2 + Math.round(rng() * 4);
              const cx = r + 4 + rng() * (W - 2 * r - 8);
              const cy = r + 4 + rng() * (H - 2 * r - 8);
              const doc = withIds({
                ...emptyDoc(),
                nodes: [
                  { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [W, H] },
                  { kind: 'extrude', sketch: 0, height: D },
                  { kind: 'hole', parent: { node: 1, side: 'solid' }, center: [cx, cy], radius: r },
                ],
              });
              const ev = evDoc(doc, `seed ${seed} hole`);
              const st = assertSolidInvariants(ev.bodies[0], {
                expectedVolume: W * H * D - Math.PI * r * r * D,
                envelope: { min: [0, 0, 0], max: [W, H, D], tol: 0.05 },
              });
              totalTris += st.tris;
            }
            return { tris: totalTris };
          },
        },
        {
          id: 'TC-ENG-06-03',
          title: '8-Seed sheet plate + flange (30°..135°) + flat pattern fuzzing',
          budgetMs: 5000,
          run() {
            let totalTris = 0;
            for (let seed = 1; seed <= 8; seed++) {
              const rng = makeSeededRng(seed * 4211);
              const t = +(1 + rng() * 2).toFixed(2);
              const angle = 30 + Math.round(rng() * 105);
              const len = 12 + Math.round(rng() * 20);
              let doc = withIds({ ...emptyDoc(), nodes: [{ kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [45, 30] }] });
              let ev = evDoc(doc);
              doc = runCmd('sheet-plate', ev.doc, ev.bodies, { sketches: [0] }, { t });
              ev = evDoc(doc);
              const edge = ev.bodies[0].mesh.edges.findIndex(
                e => e.straight && Math.abs(e.a[2] - t) < 0.05 && Math.abs(e.b[2] - t) < 0.05 && Math.abs(e.a[1]) < 0.05 && Math.abs(e.b[1]) < 0.05,
              );
              if (edge < 0) throw new Error(`seed ${seed}: front top edge not found at z=${t}`);
              doc = runCmd('sheet-flange', ev.doc, ev.bodies, { edges: [{ body: 0, edge }] }, { length: len, angle });
              ev = evDoc(doc, `seed ${seed} flange(t=${t}, a=${angle}, L=${len})`);
              if (!ev.bodies[0].flat) throw new Error(`seed ${seed}: missing flat pattern`);
              const st = assertSolidInvariants(ev.bodies[0]);
              totalTris += st.tris;
            }
            return { tris: totalTris };
          },
        },
        {
          id: 'TC-ENG-06-04',
          title: '8-Seed cylinder shell robustness fuzzing',
          budgetMs: 4000,
          run() {
            let totalTris = 0;
            for (let seed = 1; seed <= 8; seed++) {
              const rng = makeSeededRng(seed * 6133);
              const r = 10 + Math.round(rng() * 15);
              const h = 15 + Math.round(rng() * 25);
              const t = +(1.2 + rng() * 2.0).toFixed(2);
              let doc = withIds({
                ...emptyDoc(),
                nodes: [
                  { kind: 'sketch', profile: 'circle', center: [0, 0], radius: r },
                  { kind: 'extrude', sketch: 0, height: h },
                ],
              });
              let ev = evDoc(doc);
              const topFace = ev.bodies[0].mesh.faces.findIndex(f => f.kind === 'plane' && f.normal[2] > 0.99);
              doc = runCmd('shell', ev.doc, ev.bodies, { faces: [{ body: 0, face: topFace }] }, { t });
              ev = evDoc(doc, `seed ${seed} shell(r=${r}, h=${h}, t=${t})`);
              const st = assertSolidInvariants(ev.bodies[0]);
              totalTris += st.tris;
            }
            return { tris: totalTris };
          },
        },
        {
          id: 'TC-ENG-06-05',
          title: '26-feature parametric hole array rebuild <= 1500ms',
          budgetMs: 1500,
          run() {
            const nodes = [
              { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [200, 100] },
              { kind: 'extrude', sketch: 0, height: 10 },
            ];
            for (let i = 0; i < 24; i++) {
              const col = i % 8;
              const row = Math.floor(i / 8);
              nodes.push({
                kind: 'hole',
                parent: { node: nodes.length - 1, side: 'solid' },
                center: [15 + col * 24, 20 + row * 30],
                radius: 3,
              });
            }
            const doc = withIds({ ...emptyDoc(), nodes });
            const ev = evDoc(doc);
            return assertSolidInvariants(ev.bodies[0], { envelope: { min: [0, 0, 0], max: [200, 100, 10] } });
          },
        },
        {
          id: 'TC-ENG-06-06',
          title: '20-body assembly solve + interference <= 1000ms',
          budgetMs: 1000,
          run() {
            const box = makeBoxBrep(rt, 10, 10, 10);
            const asm = cadAssembly.createAssembly('Grid20');
            for (let i = 0; i < 20; i++) {
              asm.addPart(`p_${i}`, box, {
                fixed: i === 0,
                transform: { position: [(i % 5) * 15, Math.floor(i / 5) * 15, 0] },
              });
            }
            const solved = cadAssembly.solveAssembly(asm);
            const inter = cadAssembly.checkAssemblyInterference(solved, { computeExactVolume: false });
            if (inter.hasCollision) throw new Error('Clear 20-part grid reported collision');
            return { tris: 0 };
          },
        },
        {
          id: 'TC-ENG-06-07',
          title: 'KernelPart (@barocss/cad/api) <-> StudioPart (@barocss/cad-model/api) facade parity (#5452, #5454)',
          budgetMs: 2500,
          run() {
            const { part: kPart, param, BarocssError } = cadApi;
            const { part: sPart } = modelApi;
            const D1 = { density: 1 };
            const assertVolParity = (stage, kv, sv) => {
              const absErr = Math.abs(kv - sv);
              const relErr = absErr / Math.max(1e-9, Math.abs(sv));
              if (absErr >= 1e-9 && relErr >= 1e-9) {
                throw new Error(`PARITY (${stage}): KernelPart vol=${kv} != StudioPart vol=${sv} (abs=${absErr.toExponential(3)}, rel=${relErr.toExponential(3)})`);
              }
            };

            let kp = kPart('parity').parameter('W', 40).box({ w: param('W'), d: 30, h: 20 });
            let sp = sPart('parity').parameter('W', 40).box({ w: param('W'), d: 30, h: 20 });
            assertVolParity('box', kp.mass(D1).volume, sp.mass(D1).volume);

            kp = kp.hole(b => b.faces().facing('+z'), { d: 8, x: 20, y: 15 });
            sp = sp.hole(b => b.faces().facing('+z'), { d: 8, x: 20, y: 15 });
            assertVolParity('hole', kp.mass(D1).volume, sp.mass(D1).volume);

            kp = kp.fillet(b => b.edges().parallelTo('z'), { radius: 2 });
            sp = sp.fillet(b => b.edges().parallelTo('z'), { radius: 2 });
            assertVolParity('fillet', kp.mass(D1).volume, sp.mass(D1).volume);

            kp = kp.shell(b => b.faces().facing('-z'), { t: 2 });
            sp = sp.shell(b => b.faces().facing('-z'), { t: 2 });
            const kVol1 = kp.mass(D1).volume;
            const sVol1 = sp.mass(D1).volume;
            assertVolParity('shell', kVol1, sVol1);

            const kKinds = kp.features().map(f => f.kind);
            const sKinds = sp.features().map(f => f.kind);
            if (kKinds.join(',') !== sKinds.join(',')) {
              throw new Error(`PARITY (features): KernelPart=[${kKinds}] != StudioPart=[${sKinds}]`);
            }

            const kp2 = kp.withParameters({ W: 50 });
            const sp2 = sp.withParameters({ W: 50 });
            assertVolParity('withParameters(W=50)', kp2.mass(D1).volume, sp2.mass(D1).volume);

            const sHoleId = sp.features().find(f => f.kind === 'hole')?.id;
            const kHoleId = kp.features().find(f => f.kind === 'hole')?.id;
            const sSup = sp.suppressed(sHoleId, true);
            const sSupVol = sSup.mass(D1).volume;
            if (Math.abs(sSupVol - sVol1) < 1e-3) {
              throw new Error(`PARITY (StudioPart.suppressed): suppressing ${sHoleId} did not change volume (${sSupVol})`);
            }
            const sRestoredVol = sSup.suppressed(sHoleId, false).mass(D1).volume;
            assertVolParity('StudioPart.unsuppressed', sRestoredVol, sVol1);

            // KernelPart.suppressed(): verify exact parity if supported, or structured UNAVAILABLE refusal (#5452)
            try {
              const kSup = kp.suppressed(kHoleId, true);
              assertVolParity('KernelPart.suppressed(true)', kSup.mass(D1).volume, sSupVol);
              const kRestored = kSup.suppressed(kHoleId, false);
              assertVolParity('KernelPart.suppressed(false)', kRestored.mass(D1).volume, sVol1);
            } catch (err) {
              if (!(err instanceof BarocssError) || err.code !== 'UNAVAILABLE') {
                throw err;
              }
            }

            const kBrep = cad.evaluateCadPart(kp2.doc).outputs[0].brep;
            const kMesh = kp2.meshes()[0];
            return assertSolidInvariants(
              { mesh: kMesh, volume: kp2.mass(D1).volume },
              { brep: kBrep, checkBrep: cad.checkBrep, maxFaces: 32 },
            );
          },
        },
        {
          id: 'TC-ENG-06-08',
          title: '144-cell (12x12) high-genus hole pattern <= 5000ms & STEP AP242 294-face round-trip (#5452, #5454)',
          budgetMs: 5000,
          run() {
            const { part: kPart, BarocssError } = cadApi;
            const D1 = { density: 1 };
            const expectedVol = 140 * 140 * 6 - 144 * Math.PI * 2.5 * 2.5 * 6;

            // Prefer single-call 12x12 rectangularFeaturePattern if supported; otherwise verify clean
            // structured cap refusal (#5452) and exercise the exact 144-hole grid via 3 x (12x4) bands.
            let plate;
            try {
              plate = kPart('grid144')
                .box({ w: 140, d: 140, h: 6 })
                .hole(b => b.faces().facing('+z'), { d: 5, x: 15, y: 15 })
                .rectangularFeaturePattern({ axis: 'x', count: 12, spacing: 10, axis2: 'y', count2: 12, spacing2: 10 });
            } catch (err) {
              if (!(err instanceof BarocssError) || (err.code !== 'VALUE' && err.code !== 'INPUT')) {
                throw err;
              }
              plate = kPart('grid144').box({ w: 140, d: 140, h: 6 });
              for (let band = 0; band < 3; band++) {
                plate = plate
                  .hole(b => b.faces().facing('+z'), { d: 5, x: 15, y: 15 + band * 40 })
                  .rectangularFeaturePattern({ axis: 'x', count: 12, spacing: 10, axis2: 'y', count2: 4, spacing2: 10 });
              }
            }

            const brep = cad.evaluateCadPart(plate.doc).outputs[0].brep;
            const chk = cad.checkBrep(brep, { strict: true });
            if (!chk.valid) throw new Error(`INV-1 (144-hole): strict checkBrep failed: ${chk.issues.join('; ')}`);
            if (brep.faces.length !== 294) {
              throw new Error(`INV-6 (144-hole): expected 294 B-Rep faces, got ${brep.faces.length}`);
            }

            const vol = plate.mass(D1).volume;
            const volRel = Math.abs(vol - expectedVol) / expectedVol;
            if (volRel > 1e-9) {
              throw new Error(`INV-2 (144-hole): volume=${vol} != expected ${expectedVol} (rel=${volRel.toExponential(3)})`);
            }

            // STEP AP242 round-trip face-count & volume preservation
            const stepText = cad.exportStep(brep);
            const reimp = cad.importStep(stepText);
            if (!reimp) throw new Error('INV-5 (144-hole): STEP AP242 import returned empty B-Rep');
            if (reimp.faces.length !== 294) {
              throw new Error(`INV-5 (144-hole): STEP AP242 round-trip face count ${reimp.faces.length} != 294`);
            }
            const reimpVol = cad.brepMassProperties(reimp, 1).volume;
            const stepRel = Math.abs(reimpVol - expectedVol) / expectedVol;
            if (stepRel > 1e-6) {
              throw new Error(`INV-5 (144-hole): STEP AP242 round-trip volume drift ${stepRel.toExponential(3)}`);
            }

            return { tris: 0, faces: brep.faces.length };
          },
        },
      ],
    },
  ];
}

// ---------------------------------------------------------------------------
// Main Runner & Scorecard Formatter
// ---------------------------------------------------------------------------

async function main() {
  const tBoot = performance.now();
  const { runtime, cleanup } = await loadWorkspaceRuntime();
  const bootMs = performance.now() - tBoot;

  try {
    const allSuites = buildSuites(runtime);
    const selected = SUITE_ARG ? allSuites.filter(s => s.id === SUITE_ARG) : allSuites;
    if (SUITE_ARG && selected.length === 0) {
      console.error(`Unknown --suite=${SUITE_ARG}. Expected 01..06.`);
      process.exit(2);
    }

    const results = [];
    for (const suite of selected) {
      for (const tc of suite.cases) {
        const t0 = performance.now();
        let status = 'PASS';
        let error = null;
        let tris = 0;
        let faces = 0;
        try {
          const out = await tc.run();
          tris = out?.tris ?? 0;
          faces = out?.faces ?? 0;
          const wallMs = performance.now() - t0;
          if (tc.budgetMs && wallMs > tc.budgetMs) {
            status = 'FAIL';
            error = `INV-6: wallMs=${wallMs.toFixed(1)}ms exceeded budget ${tc.budgetMs}ms`;
          }
        } catch (err) {
          status = 'FAIL';
          error = err instanceof Error ? err.message : String(err);
        }
        const wallMs = +(performance.now() - t0).toFixed(1);
        results.push({ suite: suite.id, suiteName: suite.name, id: tc.id, title: tc.title, status, wallMs, budgetMs: tc.budgetMs, tris, faces, error });
      }
    }

    const passed = results.filter(r => r.status === 'PASS').length;
    const failed = results.filter(r => r.status === 'FAIL').length;

    if (JSON_OUT) {
      console.log(JSON.stringify({ bootMs: +bootMs.toFixed(1), total: results.length, passed, failed, results }, null, 2));
    } else {
      console.log(`\n=== BaroCSS CAD Engine Deep QA Scorecard (boot ${bootMs.toFixed(0)}ms) ===`);
      for (const suite of selected) {
        const sRows = results.filter(r => r.suite === suite.id);
        const sPass = sRows.filter(r => r.status === 'PASS').length;
        console.log(`\n[Suite ${suite.id}] ${suite.name}: ${sPass}/${sRows.length} PASS`);
        for (const r of sRows) {
          const mark = r.status === 'PASS' ? 'PASS' : 'FAIL';
          const metrics = [`${r.wallMs}ms`];
          if (r.tris) metrics.push(`${r.tris} tris`);
          if (r.faces) metrics.push(`${r.faces} faces`);
          console.log(`  ${mark}  ${r.id}  (${metrics.join(', ')})  ${r.title}`);
          if (r.error) console.log(`        -> ${r.error}`);
        }
      }
      console.log(`\nTOTAL: ${passed}/${results.length} PASS, ${failed} FAIL\n`);
    }

    if (STRICT && failed > 0) process.exit(1);
  } finally {
    cleanup();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  await main();
}
