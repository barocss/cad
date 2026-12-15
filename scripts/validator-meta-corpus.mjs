/**
 * Kernel Validator Meta-Verification Corpus (`#3730`).
 *
 * Negative counterpart to the closed-form known-good analytic oracle (`#3602`):
 * proves that every verification tool (`checkBrep`, `check`, `interference`,
 * `analyze_fea`, `analyze_thermal`, `tolerance`, `dfm`, and `export_step`
 * self cross-validation) actively rejects reproducible known-bad inputs for the
 * EXACT expected reason code — never silently passing (`false-pass`) and never
 * failing for an unrelated reason (`wrong-reason`).
 */
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGES_DIR = join(ROOT, 'packages');
const pkgExportsCache = new Map();

function getPublishExports(pkgDir) {
  let cached = pkgExportsCache.get(pkgDir);
  if (cached !== undefined) return cached;
  const pkgJsonPath = join(pkgDir, 'package.json');
  if (!existsSync(pkgJsonPath)) {
    pkgExportsCache.set(pkgDir, null);
    return null;
  }
  const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
  cached = pkg.publishConfig?.exports ?? null;
  pkgExportsCache.set(pkgDir, cached);
  return cached;
}

function resolveBarocssPackageDist(specifier) {
  if (!specifier.startsWith('@barocss/')) return null;
  const rest = specifier.slice('@barocss/'.length);
  const slash = rest.indexOf('/');
  const pkgShort = slash === -1 ? rest : rest.slice(0, slash);
  const sub = slash === -1 ? '' : rest.slice(slash + 1);
  const pkgDir = join(PACKAGES_DIR, `barocss-${pkgShort}`);
  const distDir = join(pkgDir, 'dist');
  if (!existsSync(distDir)) return null;

  const pubExports = getPublishExports(pkgDir);
  const exportKey = sub ? `./${sub}` : '.';
  if (pubExports && Object.hasOwn(pubExports, exportKey)) {
    const target = pubExports[exportKey];
    const rel = typeof target === 'string' ? target : target?.import ?? target?.default;
    if (typeof rel === 'string') {
      const candidate = join(pkgDir, rel);
      if (existsSync(candidate)) return candidate;
    }
  }
  if (!sub) {
    const idx = join(distDir, 'index.js');
    return existsSync(idx) ? idx : null;
  }
  for (const rel of [`${sub}.js`, join(sub, 'index.js')]) {
    const candidate = join(distDir, rel);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = resolveBarocssPackageDist(specifier);
    if (resolved) {
      return { shortCircuit: true, url: pathToFileURL(resolved).href };
    }
    return nextResolve(specifier, context);
  },
});

const {
  checkBrep: defaultCheckBrep,
  exportStep,
  validateExportMesh: defaultValidateExportMesh,
  verifyStepRoundTrip: defaultVerifyStepRoundTrip,
} = await import(pathToFileURL(join(PACKAGES_DIR, 'barocss-cad/dist/index.js')).href);
const { createBoxBrep } = await import(pathToFileURL(join(PACKAGES_DIR, 'barocss-cad/dist/api/index.js')).href);
const { emptyDoc } = await import(pathToFileURL(join(PACKAGES_DIR, 'barocss-cad-model/dist/engine/doc.js')).href);
const { withNode } = await import(pathToFileURL(join(PACKAGES_DIR, 'barocss-cad-model/dist/doc/graph.js')).href);
const { evaluateDoc } = await import(pathToFileURL(join(PACKAGES_DIR, 'barocss-cad-model/dist/engine/evaluate.js')).href);
const { interference: defaultInterference } = await import(pathToFileURL(join(PACKAGES_DIR, 'barocss-cad-model/dist/analysis/analysis.js')).href);
const {
  analyzeDfmForDoc: defaultAnalyzeDfmForDoc,
  analyzeFeaForDoc: defaultAnalyzeFeaForDoc,
  analyzeThermalForDoc: defaultAnalyzeThermalForDoc,
  analyzeToleranceStackUp: defaultAnalyzeToleranceStackUp,
  checkDocument: defaultCheckDocument,
} = await import(pathToFileURL(join(PACKAGES_DIR, 'barocss-cad-cli/dist/index.js')).href);

export const VALIDATOR_META_MIN_CASES = 16;

export const DEFAULT_VALIDATORS = Object.freeze({
  checkBrep: defaultCheckBrep,
  checkDocument: defaultCheckDocument,
  interference: defaultInterference,
  analyzeFeaForDoc: defaultAnalyzeFeaForDoc,
  analyzeThermalForDoc: defaultAnalyzeThermalForDoc,
  analyzeToleranceStackUp: defaultAnalyzeToleranceStackUp,
  analyzeDfmForDoc: defaultAnalyzeDfmForDoc,
  verifyStepRoundTrip: defaultVerifyStepRoundTrip,
  validateExportMesh: defaultValidateExportMesh,
});

// ---- Reproducible Known-Bad Recipe Builders -----------------------------------------------------------

function makeBoxDoc(width = 20, depth = 20, height = 20) {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [width, depth] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height });
  return doc;
}

/** 1. Open shell: remove one face from a closed solid box -> boundary edges with only 1 coedge. */
function makeOpenShellBrep() {
  const box = createBoxBrep(20, 20, 20, 'kb_open_shell');
  const removedFace = box.faces[0];
  const removedLoops = new Set(removedFace.loops);
  const removedCoedges = new Set(
    box.loops.filter(l => removedLoops.has(l.id)).flatMap(l => l.coedges),
  );
  return {
    ...box,
    shells: box.shells.map(s => ({ ...s, faces: s.faces.filter(fid => fid !== removedFace.id) })),
    faces: box.faces.filter(f => f.id !== removedFace.id),
    loops: box.loops.filter(l => !removedLoops.has(l.id)),
    coedges: box.coedges
      .filter(c => !removedCoedges.has(c.id))
      .map(c => (c.twin && removedCoedges.has(c.twin) ? { ...c, twin: null } : c)),
  };
}

/** 2. Non-manifold edge: attach a 3rd coedge to an existing interior edge of a closed box. */
function makeNonManifoldEdgeBrep() {
  const box = createBoxBrep(20, 20, 20, 'kb_non_manifold');
  const baseFace = box.faces[0];
  const baseLoop = box.loops.find(l => l.id === baseFace.loops[0]);
  const extraFaceId = `${baseFace.id}_fin`;
  const extraLoopId = `${baseLoop.id}_fin`;
  const extraCoedges = baseLoop.coedges.map((cid, idx, arr) => {
    const src = box.coedges.find(c => c.id === cid);
    const nextCid = arr[(idx + 1) % arr.length];
    const prevCid = arr[(idx - 1 + arr.length) % arr.length];
    return {
      ...src,
      id: `${cid}_fin`,
      loop: extraLoopId,
      twin: null,
      next: `${nextCid}_fin`,
      prev: `${prevCid}_fin`,
    };
  });
  return {
    ...box,
    shells: box.shells.map(s => (s.id === baseFace.shell ? { ...s, faces: [...s.faces, extraFaceId] } : s)),
    faces: [...box.faces, { ...baseFace, id: extraFaceId, name: undefined, loops: [extraLoopId] }],
    loops: [...box.loops, { ...baseLoop, id: extraLoopId, face: extraFaceId, coedges: extraCoedges.map(c => c.id) }],
    coedges: [...box.coedges, ...extraCoedges],
  };
}

/** 3. Disconnected vertex-edge gap: shift vertex v0 by +5 mm without updating incident edge curves. */
function makeVertexEdgeGapBrep() {
  const box = createBoxBrep(20, 20, 20, 'kb_vertex_gap');
  const v0 = box.vertices[0];
  return {
    ...box,
    vertices: box.vertices.map((v, idx) =>
      idx === 0 ? { ...v, point: [v0.point[0] + 5, v0.point[1], v0.point[2]] } : v,
    ),
  };
}

/** 4. Broken topology reference: face points to a missing loop ID. */
function makeBrokenReferenceBrep() {
  const box = createBoxBrep(20, 20, 20, 'kb_broken_ref');
  return {
    ...box,
    faces: box.faces.map((f, idx) =>
      idx === 0 ? { ...f, loops: [...f.loops, 'missing_loop_id'] } : f,
    ),
  };
}

/** 5. Self-crossing / twisted loop topology: swap two coedges inside a planar face loop -> crossing/broken vertex chain. */
function makeSelfCrossingLoopBrep() {
  const box = createBoxBrep(20, 20, 20, 'kb_crossing_loop');
  const targetLoop = box.loops[0];
  const swapped = [
    targetLoop.coedges[0],
    targetLoop.coedges[2],
    targetLoop.coedges[1],
    targetLoop.coedges[3],
  ];
  const coedgeMap = new Map(box.coedges.map(c => [c.id, c]));
  for (let i = 0; i < swapped.length; i++) {
    const id = swapped[i];
    const orig = coedgeMap.get(id);
    coedgeMap.set(id, {
      ...orig,
      next: swapped[(i + 1) % swapped.length],
      prev: swapped[(i - 1 + swapped.length) % swapped.length],
    });
  }
  return {
    ...box,
    loops: box.loops.map(l => (l.id === targetLoop.id ? { ...l, coedges: swapped } : l)),
    coedges: box.coedges.map(c => coedgeMap.get(c.id)),
  };
}

/** 6. Overlapping 2-body document (two 20x20x20 solids overlapping by 10x20x20 = 4000 mm^3). */
function makeOverlappingSolidsDoc() {
  let doc = emptyDoc();
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [20, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 20 });
  doc = withNode(doc, { kind: 'sketch', profile: 'rectangle', min: [10, 0], max: [30, 20] });
  doc = withNode(doc, { kind: 'extrude', sketch: 2, height: 20 });
  return doc;
}

/** 7. Unsolvable assembly mate referencing missing faces. */
function makeBrokenMateAssemblyDoc() {
  const block = makeBoxDoc(20, 20, 20);
  return {
    ...emptyDoc(),
    instances: [
      { id: 'block_a', name: 'Block A', doc: block, position: [0, 0, 0], rotation: [0, 0, 0] },
      { id: 'block_b', name: 'Block B', doc: block, position: [40, 0, 0], rotation: [0, 0, 0] },
    ],
    mates: [
      {
        id: 'bad_coincident_mate',
        kind: 'coincident',
        a: { part: 'block_a', face: 'n1.nonexistent_face_a' },
        b: { part: 'block_b', face: 'n1.nonexistent_face_b' },
      },
    ],
  };
}

/** 8. Scaled STEP helper for corrupted export cross-validation fixtures. */
function scaleStepCoordinates(stepText, factor) {
  return stepText.replace(
    /CARTESIAN_POINT\('([^']*)',\(([-+0-9.Eed]+),([-+0-9.Eed]+),([-+0-9.Eed]+)\)\)/g,
    (_m, label, x, y, z) =>
      `CARTESIAN_POINT('${label}',(${Number(x) * factor},${Number(y) * factor},${Number(z) * factor}))`,
  );
}

/** 9. Unit cube triangle mesh [0, 10]^3 with 12 outward-wound triangles for mesh export validation fixtures. */
function makeUnitCubeTriangleMesh(size = 10) {
  const s = size;
  return {
    positions: new Float64Array([
      0, 0, 0, s, 0, 0, s, s, 0, 0, s, 0,
      0, 0, s, s, 0, s, s, s, s, 0, s, s,
    ]),
    indices: new Uint32Array([
      0, 2, 1, 0, 3, 2,
      4, 5, 6, 4, 6, 7,
      0, 1, 5, 0, 5, 4,
      3, 7, 6, 3, 6, 2,
      0, 4, 7, 0, 7, 3,
      1, 2, 6, 1, 6, 5,
    ]),
  };
}

// ---- Failure Classifiers (Map Raw Validator Outputs -> Canonical Failure Code + Reason) ---------------

function classifyBrepIssue(report) {
  if (report.valid) return { rejected: false, code: null, detail: 'checkBrep returned valid=true' };
  const joined = (report.issues ?? []).join(' | ');
  if (/missing|does not point back/i.test(joined)) {
    return { rejected: true, code: 'BREP_BROKEN_REFERENCE', detail: joined };
  }
  if (/end is .* from vertex/i.test(joined)) {
    return { rejected: true, code: 'BREP_VERTEX_EDGE_GAP', detail: joined };
  }
  if (/does not end where .* starts|crossing|self-intersect|disagree with the loop order/i.test(joined)) {
    return { rejected: true, code: 'BREP_SELF_CROSSING_LOOP', detail: joined };
  }
  if (/has [3-9]\d* uses|more than 2|3 coedge|used .* times|shared by/i.test(joined)) {
    return { rejected: true, code: 'BREP_NON_MANIFOLD_EDGE', detail: joined };
  }
  if (/has 1 uses in a closed shell|open|boundary|twin|not closed|euler/i.test(joined)) {
    return { rejected: true, code: 'BREP_OPEN_SHELL', detail: joined };
  }
  return { rejected: true, code: 'BREP_OTHER_FAILURE', detail: joined || 'invalid without issues' };
}

// ---- Known-Bad Corpus Catalog -------------------------------------------------------------------------

export const VALIDATOR_META_CASES = Object.freeze([
  // --- checkBrep (5 cases) ---
  {
    id: 'kb-brep-open-shell',
    validator: 'checkBrep',
    title: 'Closed solid with missing face (open shell boundary)',
    recipe: 'createBoxBrep(20,20,20) with faces[0] and its loop/coedges removed while body.kind remains "solid"',
    expectedCode: 'BREP_OPEN_SHELL',
    expectedDetailPattern: /open|boundary|twin|closed|euler|manifold/i,
    async run(v) {
      const report = v.checkBrep(makeOpenShellBrep(), { strict: true });
      return classifyBrepIssue(report);
    },
  },
  {
    id: 'kb-brep-non-manifold-edge',
    validator: 'checkBrep',
    title: 'Non-manifold edge shared by 3 faces (fin attached to box edge)',
    recipe: 'createBoxBrep(20,20,20) with duplicate fin face sharing edges of faces[0]',
    expectedCode: 'BREP_NON_MANIFOLD_EDGE',
    expectedDetailPattern: /non-manifold|is not manifold|has [3-9]\d* uses|more than 2|3 coedge|used .* times|shared by/i,
    async run(v) {
      const report = v.checkBrep(makeNonManifoldEdgeBrep(), { strict: true });
      return classifyBrepIssue(report);
    },
  },
  {
    id: 'kb-brep-vertex-edge-gap',
    validator: 'checkBrep',
    title: 'Edge endpoint disconnected from vertex by +5 mm (> tolerance)',
    recipe: 'createBoxBrep(20,20,20) with vertices[0].point shifted +5 mm in X',
    expectedCode: 'BREP_VERTEX_EDGE_GAP',
    expectedDetailPattern: /end is .* from vertex/i,
    async run(v) {
      const report = v.checkBrep(makeVertexEdgeGapBrep(), { strict: true });
      return classifyBrepIssue(report);
    },
  },
  {
    id: 'kb-brep-broken-reference',
    validator: 'checkBrep',
    title: 'Face references nonexistent loop ID',
    recipe: 'createBoxBrep(20,20,20) with faces[0].loops appended "missing_loop_id"',
    expectedCode: 'BREP_BROKEN_REFERENCE',
    expectedDetailPattern: /missing_loop_id|missing/i,
    async run(v) {
      const report = v.checkBrep(makeBrokenReferenceBrep(), { strict: true });
      return classifyBrepIssue(report);
    },
  },
  {
    id: 'kb-brep-self-crossing-loop',
    validator: 'checkBrep',
    title: 'Swapped coedge loop order creating disconnected/crossing face boundary',
    recipe: 'createBoxBrep(20,20,20) with loops[0].coedges [0,2,1,3] swapped',
    expectedCode: 'BREP_SELF_CROSSING_LOOP',
    expectedDetailPattern: /does not end where .* starts|crossing|disagree/i,
    async run(v) {
      const report = v.checkBrep(makeSelfCrossingLoopBrep(), { strict: true });
      return classifyBrepIssue(report);
    },
  },

  // --- CLI checkDocument (2 cases) ---
  {
    id: 'kb-check-evaluation-failure',
    validator: 'check',
    title: 'Document with invalid fillet edge reference fails checkDocument (exitCode=1)',
    recipe: 'StudioDoc(box 20x20x20) + fillet referencing missing edge "n1.missing_edge"',
    expectedCode: 'EVALUATION_FAILED',
    expectedDetailPattern: /missing_edge|not found|edge|fillet|refusal|evaluation/i,
    async run(v) {
      const broken = withNode(makeBoxDoc(20, 20, 20), {
        kind: 'fillet',
        parent: { node: 1, side: 'solid' },
        edges: ['n1.missing_edge'],
        radius: 2,
      });
      const report = await v.checkDocument(broken);
      if (report.ok || report.exitCode === 0) {
        return { rejected: false, code: null, detail: 'checkDocument returned ok=true' };
      }
      const code = !report.evaluation?.ok ? 'EVALUATION_FAILED' : (report.refusals?.[0]?.code ?? 'UNKNOWN');
      const detail = report.evaluation?.error?.message ?? report.refusals?.[0]?.message ?? '';
      return { rejected: true, code, detail };
    },
  },
  {
    id: 'kb-check-hard-requirement-failed',
    validator: 'check',
    title: 'Document violating hard Z-height requirement fails checkDocument (exitCode=3)',
    recipe: 'StudioDoc(box 20x20x20) + hard requirement bbox.z >= 50 mm',
    expectedCode: 'REQUIREMENT_FAILED',
    expectedDetailPattern: /hard requirement|requirement/i,
    async run(v) {
      const doc = {
        ...makeBoxDoc(20, 20, 20),
        requirements: [
          {
            id: 'R_HEIGHT',
            source: 'height must be at least 50 mm',
            hard: true,
            check: { op: '>=', query: { fn: 'bbox', axis: 'z' }, value: 50, unit: 'mm' },
          },
        ],
      };
      const report = await v.checkDocument(doc);
      if (report.ok || report.exitCode === 0) {
        return { rejected: false, code: null, detail: 'checkDocument passed despite violated hard requirement' };
      }
      const ref = report.refusals?.find(r => r.code === 'REQUIREMENT_FAILED') ?? report.refusals?.[0];
      return {
        rejected: true,
        code: ref?.code ?? `EXIT_${report.exitCode}`,
        detail: ref?.message ?? `exitCode=${report.exitCode}`,
      };
    },
  },

  // --- Assembly interference & mate solver (2 cases) ---
  {
    id: 'kb-interference-overlapping-solids',
    validator: 'interference',
    title: 'Two overlapping 20x20x20 solids (4000 mm^3 clash) detected by interference()',
    recipe: 'StudioDoc with overlapping boxes [0..20]^3 and [10..30]x[0..20]^2 (exact overlap 4000 mm^3)',
    expectedCode: 'ASSEMBLY_INTERFERENCE_DETECTED',
    expectedDetailPattern: /overlap=4000mm3/i,
    async run(v) {
      const doc = makeOverlappingSolidsDoc();
      const ev = evaluateDoc(doc, 0, 8, false);
      const pairs = await v.interference(doc, ev.bodies, async d => evaluateDoc(d, 0, 8, false));
      const clash = pairs.find(p => typeof p.overlap === 'number' && p.overlap > 100);
      if (!clash) {
        return { rejected: false, code: null, detail: 'interference() reported zero overlapping solid pairs' };
      }
      return {
        rejected: true,
        code: 'ASSEMBLY_INTERFERENCE_DETECTED',
        detail: `pair=${clash.a}<->${clash.b} overlap=${Math.round(clash.overlap)}mm3`,
      };
    },
  },
  {
    id: 'kb-assembly-unsolvable-mate',
    validator: 'interference',
    title: 'Assembly with unresolvable mate references fails checkDocument with ASSEMBLY_SOLVE_FAILED',
    recipe: 'StudioDoc with 2 instances + coincident mate referencing missing faces',
    expectedCode: 'ASSEMBLY_SOLVE_FAILED',
    expectedDetailPattern: /mate|face|solve|missing|find/i,
    async run(v) {
      const doc = makeBrokenMateAssemblyDoc();
      const report = await v.checkDocument(doc);
      if (report.ok || report.assembly?.ok) {
        return { rejected: false, code: null, detail: 'checkDocument reported assembly.ok=true on broken mate' };
      }
      const ref = report.refusals?.find(r => r.code === 'ASSEMBLY_SOLVE_FAILED') ?? report.refusals?.[0];
      return {
        rejected: true,
        code: ref?.code ?? 'UNKNOWN',
        detail: ref?.message ?? report.assembly?.problems?.[0]?.reason ?? '',
      };
    },
  },

  // --- Structural FEA (2 cases) ---
  {
    id: 'kb-fea-fos-below-target',
    validator: 'analyze_fea',
    title: 'Overloaded slender cantilever bar fails target safety factor (FoS < 1.5)',
    recipe: 'StudioDoc(beam 80x8x8 mm, aluminum-6061) fixed at -x, tip load [0,0,-5000] N at +x, targetSafetyFactor=1.5',
    expectedCode: 'FEA_FOS_BELOW_TARGET',
    expectedDetailPattern: /minSafetyFactor=/i,
    async run(v) {
      const beam = makeBoxDoc(80, 8, 8);
      const report = v.analyzeFeaForDoc(beam, {
        material: 'aluminum-6061',
        voxelSizeMM: 4,
        fixedFace: '-x',
        loadFace: '+x',
        loadForceN: [0, 0, -5000],
        targetSafetyFactor: 1.5,
      });
      if (report.passed || !(report.minSafetyFactor < report.targetSafetyFactor)) {
        return {
          rejected: false,
          code: null,
          detail: `FEA unexpectedly passed (minSafetyFactor=${report.minSafetyFactor})`,
        };
      }
      return {
        rejected: true,
        code: 'FEA_FOS_BELOW_TARGET',
        detail: `minSafetyFactor=${report.minSafetyFactor} < target=${report.targetSafetyFactor}`,
      };
    },
  },
  {
    id: 'kb-fea-invalid-material',
    validator: 'analyze_fea',
    title: 'Unknown FEA material preset rejected with INVALID_MATERIAL',
    recipe: 'analyzeFeaForDoc(box, { material: "unobtainium-9000" })',
    expectedCode: 'INVALID_MATERIAL',
    expectedDetailPattern: /unknown fea material/i,
    async run(v) {
      try {
        v.analyzeFeaForDoc(makeBoxDoc(20, 20, 20), { material: 'unobtainium-9000' });
        return { rejected: false, code: null, detail: 'analyzeFeaForDoc accepted unknown material' };
      } catch (err) {
        const code = err?.refusal?.code ?? err?.code ?? 'UNSTRUCTURED_ERROR';
        const detail = err?.refusal?.message ?? err?.message ?? String(err);
        return { rejected: true, code, detail };
      }
    },
  },

  // --- Thermal Conduction (2 cases) ---
  {
    id: 'kb-thermal-over-temperature',
    validator: 'analyze_thermal',
    title: 'High heat flux on low-conductivity ABS block exceeds maxAllowedTempC (80 C)',
    recipe: 'StudioDoc(40x20x20 mm, abs), minX=25 C, maxX flux=25000 W/m^2, maxAllowedTempC=80',
    expectedCode: 'THERMAL_OVER_TEMPERATURE',
    expectedDetailPattern: /maxTempC=/i,
    async run(v) {
      const block = makeBoxDoc(40, 20, 20);
      const report = v.analyzeThermalForDoc(block, {
        material: 'abs',
        resolution: [8, 6, 6],
        boundaries: {
          minX: { kind: 'fixed-temp', tempC: 25 },
          maxX: { kind: 'heat-flux', fluxWPerM2: 25000 },
        },
        maxAllowedTempC: 80,
      });
      if (report.passed || !(report.maxTempC > 80)) {
        return {
          rejected: false,
          code: null,
          detail: `Thermal unexpectedly passed (maxTempC=${report.maxTempC})`,
        };
      }
      return {
        rejected: true,
        code: 'THERMAL_OVER_TEMPERATURE',
        detail: `maxTempC=${report.maxTempC} > maxAllowedTempC=80`,
      };
    },
  },
  {
    id: 'kb-thermal-invalid-boundaries',
    validator: 'analyze_thermal',
    title: 'Empty thermal boundary map rejected with INVALID_THERMAL_BOUNDARIES',
    recipe: 'analyzeThermalForDoc(box, { boundaries: {} })',
    expectedCode: 'INVALID_THERMAL_BOUNDARIES',
    expectedDetailPattern: /thermal boundaries/i,
    async run(v) {
      try {
        v.analyzeThermalForDoc(makeBoxDoc(20, 20, 20), { boundaries: {} });
        return { rejected: false, code: null, detail: 'analyzeThermalForDoc accepted empty boundaries' };
      } catch (err) {
        const code = err?.refusal?.code ?? err?.code ?? 'UNSTRUCTURED_ERROR';
        const detail = err?.refusal?.message ?? err?.message ?? String(err);
        return { rejected: true, code, detail };
      }
    },
  },

  // --- Tolerance Stack-Up (2 cases) ---
  {
    id: 'kb-tolerance-stackup-out-of-spec',
    validator: 'tolerance',
    title: '3-part 1D tolerance stack-up violates tight spec [29.8, 30.2] and target Cpk 1.33',
    recipe: '3 contributors of 10 +/- 0.5 mm (worst-case 28.5..31.5 mm) vs spec [29.8, 30.2]',
    expectedCode: 'TOLERANCE_STACKUP_OUT_OF_SPEC',
    expectedDetailPattern: /worstCasePass=false/i,
    async run(v) {
      const report = v.analyzeToleranceStackUp({
        contributors: [
          { id: 'c1', name: 'Housing', nominal: 10, plusTol: 0.5, minusTol: 0.5, sensitivity: 1 },
          { id: 'c2', name: 'Spacer', nominal: 10, plusTol: 0.5, minusTol: 0.5, sensitivity: 1 },
          { id: 'c3', name: 'Cover', nominal: 10, plusTol: 0.5, minusTol: 0.5, sensitivity: 1 },
        ],
        spec: { lsl: 29.8, usl: 30.2 },
        targetCpk: 1.33,
      });
      if (report.passed || report.worstCase?.passesSpec !== false) {
        return {
          rejected: false,
          code: null,
          detail: `Tolerance stack-up unexpectedly passed (cpk=${report.capability?.cpk})`,
        };
      }
      return {
        rejected: true,
        code: 'TOLERANCE_STACKUP_OUT_OF_SPEC',
        detail: `worstCasePass=${report.worstCase.passesSpec} cpk=${report.capability?.cpk}`,
      };
    },
  },
  {
    id: 'kb-tolerance-empty-contributors',
    validator: 'tolerance',
    title: 'Empty tolerance contributors list rejected with TOLERANCE_EMPTY_CONTRIBUTORS',
    recipe: 'analyzeToleranceStackUp({ contributors: [] })',
    expectedCode: 'TOLERANCE_EMPTY_CONTRIBUTORS',
    expectedDetailPattern: /non-empty contributors/i,
    async run(v) {
      try {
        v.analyzeToleranceStackUp({ contributors: [] });
        return { rejected: false, code: null, detail: 'analyzeToleranceStackUp accepted empty contributors' };
      } catch (err) {
        const code = err?.refusal?.code ?? err?.code ?? 'UNSTRUCTURED_ERROR';
        const detail = err?.refusal?.message ?? err?.message ?? String(err);
        return { rejected: true, code, detail };
      }
    },
  },

  // --- DFM Manufacturability (1 case) ---
  {
    id: 'kb-dfm-thin-wall-violation',
    validator: 'dfm',
    title: 'Ultrathin 0.4 mm plate fails DFM minimum wall thickness threshold (1.5 mm)',
    recipe: 'StudioDoc(40x40x0.4 mm plate) analyzed with minWallMM=1.5',
    expectedCode: 'DFM_THIN_WALL_VIOLATION',
    expectedDetailPattern: /globalMinThicknessMM=/i,
    async run(v) {
      const thinPlate = makeBoxDoc(40, 40, 0.4);
      const report = v.analyzeDfmForDoc(thinPlate, { minWallMM: 1.5 });
      if (report.passed || report.wallThickness?.passedMinWall !== false) {
        return {
          rejected: false,
          code: null,
          detail: `DFM unexpectedly passed thin wall (min=${report.wallThickness?.globalMinThicknessMM} mm)`,
        };
      }
      return {
        rejected: true,
        code: 'DFM_THIN_WALL_VIOLATION',
        detail: `globalMinThicknessMM=${report.wallThickness.globalMinThicknessMM} < minWallMM=1.5`,
      };
    },
  },

  // --- export_step Self Cross-Validation (#3731 tie-in, 2 cases) ---
  {
    id: 'kb-export-step-corrupted-scale',
    validator: 'export_step',
    title: 'Scaled STEP payload (1.15x coordinates) caught by verifyStepRoundTrip volume check',
    recipe: 'exportStep(box 20x20x20) with all CARTESIAN_POINT coords scaled by 1.15',
    expectedCode: 'EXPORT_CROSS_VALIDATION_VOLUME_MISMATCH',
    expectedDetailPattern: /volume mismatch/i,
    async run(v) {
      const box = createBoxBrep(20, 20, 20, 'kb_step_scale');
      const scaled = scaleStepCoordinates(exportStep(box, { name: 'kb_step_scale', timestamp: '1970-01-01T00:00:00Z' }), 1.15);
      const report = v.verifyStepRoundTrip(box, scaled);
      if (report.ok) {
        return { rejected: false, code: null, detail: 'verifyStepRoundTrip silently passed scaled STEP' };
      }
      const volIssue = report.issues?.find(i => i.code === 'EXPORT_CROSS_VALIDATION_VOLUME_MISMATCH') ?? report.issues?.[0];
      return {
        rejected: true,
        code: volIssue?.code ?? 'UNKNOWN',
        detail: volIssue?.message ?? '',
      };
    },
  },
  {
    id: 'kb-export-step-truncated-payload',
    validator: 'export_step',
    title: 'Truncated STEP payload caught by verifyStepRoundTrip re-import guard',
    recipe: 'exportStep(box 20x20x20) truncated to first 25% of text',
    expectedCode: 'EXPORT_CROSS_VALIDATION_REIMPORT_FAILED',
    expectedDetailPattern: /re-import failed/i,
    async run(v) {
      const box = createBoxBrep(20, 20, 20, 'kb_step_trunc');
      const raw = exportStep(box, { name: 'kb_step_trunc', timestamp: '1970-01-01T00:00:00Z' });
      const report = v.verifyStepRoundTrip(box, raw.slice(0, Math.floor(raw.length / 4)));
      if (report.ok) {
        return { rejected: false, code: null, detail: 'verifyStepRoundTrip silently passed truncated STEP' };
      }
      const primary = report.issues?.[0];
      return {
        rejected: true,
        code: primary?.code ?? 'UNKNOWN',
        detail: primary?.message ?? '',
      };
    },
  },

  // --- export_mesh Post-Tessellation Validation (#4069, 4 cases) ---
  {
    id: 'kb-export-mesh-open-boundary',
    validator: 'export_mesh',
    title: 'Open mesh with missing face (4 open boundary edges) caught by validateExportMesh',
    recipe: '10mm cube triangle mesh with -Z face (2 triangles) removed',
    expectedCode: 'MESH_OPEN_BOUNDARY_EDGES',
    expectedDetailPattern: /open boundary edge/i,
    async run(v) {
      const cube = makeUnitCubeTriangleMesh(10);
      const report = v.validateExportMesh(cube.positions, cube.indices.slice(6), { format: 'stl', policy: 'refuse' });
      if (report.ok) {
        return { rejected: false, code: null, detail: 'validateExportMesh silently passed open mesh' };
      }
      const primary = report.issues?.[0];
      return { rejected: true, code: primary?.code ?? 'UNKNOWN', detail: primary?.message ?? '' };
    },
  },
  {
    id: 'kb-export-mesh-non-manifold-edge',
    validator: 'export_mesh',
    title: 'Non-manifold edge shared by 3 triangles (fin attached) caught by validateExportMesh',
    recipe: '10mm cube triangle mesh with extra fin triangle attached along edge 0-1',
    expectedCode: 'MESH_NON_MANIFOLD_EDGES',
    expectedDetailPattern: /non-manifold edge/i,
    async run(v) {
      const cube = makeUnitCubeTriangleMesh(10);
      const positions = new Float64Array([...cube.positions, 5, -5, 5]);
      const indices = new Uint32Array([...cube.indices, 0, 1, 8]);
      const report = v.validateExportMesh(positions, indices, { format: 'stl', policy: 'refuse' });
      if (report.ok) {
        return { rejected: false, code: null, detail: 'validateExportMesh silently passed non-manifold mesh' };
      }
      const primary = report.issues?.find(i => i.code === 'MESH_NON_MANIFOLD_EDGES') ?? report.issues?.[0];
      return { rejected: true, code: primary?.code ?? 'UNKNOWN', detail: primary?.message ?? '' };
    },
  },
  {
    id: 'kb-export-mesh-inverted-normals',
    validator: 'export_mesh',
    title: 'Flipped triangle winding caught by validateExportMesh normal consistency check',
    recipe: '10mm cube triangle mesh with triangle 0 winding reversed [0,2,1] -> [0,1,2]',
    expectedCode: 'MESH_INVERTED_NORMALS',
    expectedDetailPattern: /inverted|inconsistent/i,
    async run(v) {
      const cube = makeUnitCubeTriangleMesh(10);
      const flipped = new Uint32Array(cube.indices);
      flipped[1] = cube.indices[2];
      flipped[2] = cube.indices[1];
      const report = v.validateExportMesh(cube.positions, flipped, { format: 'stl', policy: 'refuse' });
      if (report.ok) {
        return { rejected: false, code: null, detail: 'validateExportMesh silently passed inverted normal mesh' };
      }
      const primary = report.issues?.[0];
      return { rejected: true, code: primary?.code ?? 'UNKNOWN', detail: primary?.message ?? '' };
    },
  },
  {
    id: 'kb-export-mesh-degenerate-triangles',
    validator: 'export_mesh',
    title: 'Zero-area collinear triangle caught by validateExportMesh degenerate check',
    recipe: '10mm cube triangle mesh with extra collinear triangle (0,0,0)-(5,0,0)-(10,0,0)',
    expectedCode: 'MESH_DEGENERATE_TRIANGLES',
    expectedDetailPattern: /degenerate/i,
    async run(v) {
      const cube = makeUnitCubeTriangleMesh(10);
      const positions = new Float64Array([...cube.positions, 5, 0, 0]);
      const indices = new Uint32Array([...cube.indices, 0, 8, 1]);
      const report = v.validateExportMesh(positions, indices, { format: 'stl', policy: 'refuse' });
      if (report.ok) {
        return { rejected: false, code: null, detail: 'validateExportMesh silently passed degenerate triangle mesh' };
      }
      const primary = report.issues?.[0];
      return { rejected: true, code: primary?.code ?? 'UNKNOWN', detail: primary?.message ?? '' };
    },
  },
]);

// ---- Evaluator & Suite Runner -------------------------------------------------------------------------

export async function evaluateValidatorMetaCase(entry, validators = DEFAULT_VALIDATORS) {
  const merged = { ...DEFAULT_VALIDATORS, ...validators };
  try {
    const outcome = await entry.run(merged);
    if (!outcome || !outcome.rejected) {
      return {
        id: entry.id,
        validator: entry.validator,
        title: entry.title,
        expectedCode: entry.expectedCode,
        observedCode: null,
        status: 'false-pass',
        passed: false,
        detail: outcome?.detail ?? 'Validator accepted known-bad input',
      };
    }
    const codeMatches = outcome.code === entry.expectedCode;
    const detailMatches = entry.expectedDetailPattern
      ? entry.expectedDetailPattern.test(String(outcome.detail ?? ''))
      : true;
    if (!codeMatches || !detailMatches) {
      return {
        id: entry.id,
        validator: entry.validator,
        title: entry.title,
        expectedCode: entry.expectedCode,
        observedCode: outcome.code,
        status: 'wrong-reason',
        passed: false,
        detail: `expected ${entry.expectedCode} (${entry.expectedDetailPattern}), got ${outcome.code}: ${outcome.detail}`,
      };
    }
    return {
      id: entry.id,
      validator: entry.validator,
      title: entry.title,
      expectedCode: entry.expectedCode,
      observedCode: outcome.code,
      status: 'rejected-as-expected',
      passed: true,
      detail: String(outcome.detail ?? '').slice(0, 140),
    };
  } catch (error) {
    return {
      id: entry.id,
      validator: entry.validator,
      title: entry.title,
      expectedCode: entry.expectedCode,
      observedCode: 'UNEXPECTED_EXCEPTION',
      status: 'unexpected-crash',
      passed: false,
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function runValidatorMetaSuite(cases = VALIDATOR_META_CASES, options = {}) {
  const validators = options.validators ?? DEFAULT_VALIDATORS;
  const minCases = options.minCases ?? VALIDATOR_META_MIN_CASES;
  const results = [];
  for (const entry of cases) {
    results.push(await evaluateValidatorMetaCase(entry, validators));
  }

  const passed = results.filter(r => r.passed).length;
  const falsePassCount = results.filter(r => r.status === 'false-pass').length;
  const wrongReasonCount = results.filter(r => r.status === 'wrong-reason').length;
  const crashCount = results.filter(r => r.status === 'unexpected-crash').length;
  const failures = results.filter(r => !r.passed);

  const byValidatorMap = new Map();
  for (const r of results) {
    const cur = byValidatorMap.get(r.validator) ?? { validator: r.validator, total: 0, passed: 0, failed: 0 };
    cur.total++;
    if (r.passed) cur.passed++;
    else cur.failed++;
    byValidatorMap.set(r.validator, cur);
  }
  const byValidator = [...byValidatorMap.values()];
  const ok = results.length >= minCases && failures.length === 0;

  return {
    schema: 'barocss-validator-meta-report',
    version: 1,
    ok,
    total: results.length,
    minCases,
    passed,
    failed: failures.length,
    falsePassCount,
    wrongReasonCount,
    crashCount,
    detectionRate: results.length > 0 ? passed / results.length : 0,
    byValidator,
    failures,
    results,
  };
}

/**
 * Built-in mutation self-test (`#3730` acceptance criterion #2):
 * Proves that intentionally neutralizing ANY validator into a rubber-stamp pass
 * OR returning a wrong refusal code deterministically fails the meta-gate.
 */
export async function runValidatorMetaSelfTest() {
  const probes = [
    {
      id: 'self-test-neutralize-checkBrep',
      description: 'Neutralized checkBrep returning valid=true must trigger false-pass',
      caseId: 'kb-brep-open-shell',
      expectedFailureStatus: 'false-pass',
      validators: {
        checkBrep: () => ({ valid: true, issues: [], counts: {}, topology: [], maximumVertexGap: 0, maximumPcurveGap: 0, maximumEdgeSurfaceGap: 0 }),
      },
    },
    {
      id: 'self-test-wrong-reason-checkBrep',
      description: 'checkBrep failing for unrelated reference error on open-shell case must trigger wrong-reason',
      caseId: 'kb-brep-open-shell',
      expectedFailureStatus: 'wrong-reason',
      validators: {
        checkBrep: () => ({ valid: false, issues: ['reference: bogus missing ref'] }),
      },
    },
    {
      id: 'self-test-neutralize-interference',
      description: 'Neutralized interference() returning [] must trigger false-pass',
      caseId: 'kb-interference-overlapping-solids',
      expectedFailureStatus: 'false-pass',
      validators: {
        interference: async () => [],
      },
    },
    {
      id: 'self-test-neutralize-fea',
      description: 'Neutralized analyzeFeaForDoc returning passed=true must trigger false-pass',
      caseId: 'kb-fea-fos-below-target',
      expectedFailureStatus: 'false-pass',
      validators: {
        analyzeFeaForDoc: () => ({ passed: true, minSafetyFactor: 99, targetSafetyFactor: 1.5 }),
      },
    },
    {
      id: 'self-test-neutralize-tolerance',
      description: 'Neutralized analyzeToleranceStackUp returning passed=true must trigger false-pass',
      caseId: 'kb-tolerance-stackup-out-of-spec',
      expectedFailureStatus: 'false-pass',
      validators: {
        analyzeToleranceStackUp: () => ({ passed: true, worstCase: { passesSpec: true }, capability: { cpk: 5 } }),
      },
    },
    {
      id: 'self-test-neutralize-export-step',
      description: 'Neutralized verifyStepRoundTrip returning ok=true must trigger false-pass',
      caseId: 'kb-export-step-corrupted-scale',
      expectedFailureStatus: 'false-pass',
      validators: {
        verifyStepRoundTrip: () => ({ ok: true, status: 'passed', issues: [] }),
      },
    },
    {
      id: 'self-test-neutralize-export-mesh',
      description: 'Neutralized validateExportMesh returning ok=true must trigger false-pass',
      caseId: 'kb-export-mesh-open-boundary',
      expectedFailureStatus: 'false-pass',
      validators: {
        validateExportMesh: () => ({ ok: true, status: 'passed', issues: [] }),
      },
    },
  ];

  const byId = new Map(VALIDATOR_META_CASES.map(c => [c.id, c]));
  const probeResults = [];
  for (const probe of probes) {
    const targetCase = byId.get(probe.caseId);
    const evaluated = await evaluateValidatorMetaCase(targetCase, probe.validators);
    const caught = evaluated.passed === false && evaluated.status === probe.expectedFailureStatus;
    probeResults.push({
      id: probe.id,
      description: probe.description,
      caseId: probe.caseId,
      expectedFailureStatus: probe.expectedFailureStatus,
      observedStatus: evaluated.status,
      caught,
    });
  }

  return {
    ok: probeResults.every(p => p.caught),
    total: probeResults.length,
    caught: probeResults.filter(p => p.caught).length,
    probes: probeResults,
  };
}

// ---- Human-Readable Summary & Markdown Report ---------------------------------------------------------

export function formatValidatorMetaSummary(report, selfTest = null) {
  const lines = [
    `Validator Meta-Verification Corpus (#3730): ${report.passed} / ${report.total} rejected as expected (${(report.detectionRate * 100).toFixed(1)}%) — ${report.ok ? 'PASS' : 'FAIL'}`,
    `  false-pass=${report.falsePassCount}, wrong-reason=${report.wrongReasonCount}, unexpected-crash=${report.crashCount}`,
    '  Coverage by validator:',
    ...report.byValidator.map(v => `    - ${v.validator}: ${v.passed}/${v.total}`),
  ];
  if (report.failures.length > 0) {
    lines.push('  Failures:');
    for (const f of report.failures) {
      lines.push(`    - [${f.status}] ${f.id} (${f.validator}): expected=${f.expectedCode} observed=${String(f.observedCode)} — ${f.detail}`);
    }
  }
  if (selfTest) {
    lines.push(`  Neutralized-validator self-test: ${selfTest.caught} / ${selfTest.total} mutations caught — ${selfTest.ok ? 'PASS' : 'FAIL'}`);
  }
  return lines.join('\n');
}

export function formatValidatorMetaMarkdownDoc(report, selfTest = null) {
  const lines = [
    '# Kernel Validator Meta-Verification Corpus (`#3730`)',
    '',
    '> Auto-generated by `node scripts/check-validator-meta.mjs --write-doc`. Do not hand-edit.',
    '',
    '## Overview',
    '',
    `This negative verification corpus is the known-bad counterpart to the closed-form analytic oracle (\`docs/oracle.md\`, \`#3602\`).`,
    `Every entry encodes a reproducible defective B-Rep, document, assembly, CAE model, or STEP payload and asserts that its target validator rejects it for the **exact expected failure code and reason** (both silent \`false-pass\` and \`wrong-reason\` rejections fail CI).`,
    '',
    `- **Detection Rate**: **${report.passed} / ${report.total}** (${(report.detectionRate * 100).toFixed(1)}%)`,
    `- **False Passes**: \`${report.falsePassCount}\``,
    `- **Wrong-Reason Rejections**: \`${report.wrongReasonCount}\``,
    ...(selfTest ? [`- **Neutralized-Validator Self-Test**: **${selfTest.caught} / ${selfTest.total}** mutations caught`] : []),
    '',
    '## Coverage by Validator',
    '',
    '| Validator | Known-Bad Cases | Rejected As Expected | Status |',
    '| --- | ---: | ---: | --- |',
    ...report.byValidator.map(v => `| \`${v.validator}\` | ${v.total} | ${v.passed} | ${v.failed === 0 ? 'PASS' : 'FAIL'} |`),
    '',
    '## Known-Bad Corpus Catalog',
    '',
    '| Case ID | Validator | Expected Failure Code | Status | Recipe |',
    '| --- | --- | --- | --- | --- |',
    ...report.results.map(r => {
      const meta = VALIDATOR_META_CASES.find(c => c.id === r.id);
      return `| \`${r.id}\` | \`${r.validator}\` | \`${r.expectedCode}\` | ${r.status} | ${meta?.recipe ?? r.title} |`;
    }),
    '',
    '## New Validator & Refusal Code Checklist',
    '',
    'Whenever a PR adds a new validator, engineering check, or structured refusal code:',
    '',
    '1. Add at least one reproducible known-bad case to `scripts/validator-meta-corpus.mjs` asserting both `expectedCode` and `expectedDetailPattern`.',
    '2. Confirm the case fails with `false-pass` if the new check is bypassed, and fails with `wrong-reason` if it emits an unrelated error code.',
    '3. Regenerate this report with `node scripts/check-validator-meta.mjs --write-doc`.',
    '4. Verify `pnpm check:validator-meta` and `node --test scripts/check-validator-meta.test.mjs` both pass.',
    '',
  ];
  return `${lines.join('\n')}`;
}
