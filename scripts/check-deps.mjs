/* eslint-disable no-console */
// Dependency-graph and layer-boundary ratchet for @barocss/cad and @barocss/cad-model (#905).
// Mirrors packages/barocss-cad/scripts/code-shape.mjs: parses TypeScript AST imports/exports and fails `--check`
// when any PR introduces:
//   1. A new runtime file-level strongly connected component (SCC), or grows/merges an existing baseline SCC.
//   2. A new upward cross-layer import edge (runtime or type-only), or upgrades a baselined type-only upward edge to runtime.
// Fixing existing cycles or upward edges only lowers the counts; `--write` records the updated baseline.
//
// Usage:
//   node scripts/check-deps.mjs [--check | --write] [--pkg @barocss/cad | @barocss/cad-model]
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const ts = createRequire(resolve(process.env.REPO_DEPS_ROOT ?? root, 'package.json'))('typescript');
const baselineFile = join(import.meta.dirname, 'check-deps-baseline.json');

/**
 * Architectural layer tiers per package (lower number = lower layer; edges must point downward or within the same tier).
 * An import from layer A to layer B where A < B is an upward layer violation.
 */
const PACKAGES = {
  '@barocss/cad': {
    srcDir: join(root, 'packages/barocss-cad/src'),
    excludeFromLayers: new Set(['index.ts']),
    layers: {
      core: 0,
      document: 1,
      language: 1,
      nurbs: 1,
      intersect: 1,
      sketch: 1,
      'exact-proof': 1,
      paired: 1,
      'translated-strip': 1,
      'planar-solids': 1,
      brep: 2,
      mesh: 2,
      features: 3,
      analysis: 3,
      blend: 3,
      cam: 3,
      'frame-sheet': 3,
      machine: 3,
      io: 3,
      internal: 3,
      part: 4,
      api: 5,
      architecture: 5,
      assembly: 5,
      'direct-edit': 5,
      surface: 5,
      worker: 5,
      plugin: 5,
      spi: 5,
    },
  },
  '@barocss/cad-model': {
    srcDir: join(root, 'packages/barocss-cad-model/src'),
    excludeFromLayers: new Set(['index.ts', 'api.ts']),
    layers: {
      util: 0,
      doc: 0,
      schema: 0,
      history: 1,
      engine: 1,
      sketch: 2,
      assembly: 2,
      drawing: 2,
      frames: 2,
      robot: 2,
      routing: 2,
      procedural: 2,
      subd: 2,
      analysis: 2,
      bom: 2,
      io: 2,
      library: 2,
      standards: 2,
      print: 2,
      machining: 2,
      mould: 2,
      casting: 2,
      app: 3,
      commands: 3,
      chat: 4,
      team: 4,
      versions: 4,
      api: 5,
    },
  },
};

const toPosix = p => (sep === '/' ? p : p.split(sep).join('/'));

/** All .ts source files (excluding .d.ts) under dir, in deterministic order. */
function sources(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sources(full));
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

/** Resolve a relative module specifier to a POSIX path under srcDir, or null if external/missing. */
function resolveLocal(fromFile, spec, srcDir, fileSet) {
  if (!spec.startsWith('.')) return null;
  const raw = resolve(dirname(fromFile), spec);
  const stripped = raw.replace(/\.(mjs|cjs|js|ts|tsx)$/, '');
  for (const candidate of [raw, `${stripped}.ts`, join(stripped, 'index.ts')]) {
    if (fileSet.has(candidate)) return toPosix(relative(srcDir, candidate));
  }
  return null;
}

/** Extract local outgoing edges from a TS file, mapping target -> 'runtime' | 'type'. */
function extractEdges(file, srcDir, fileSet) {
  const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  const selfRel = toPosix(relative(srcDir, file));
  const edges = new Map();
  const record = (spec, kind) => {
    const target = resolveLocal(file, spec, srcDir, fileSet);
    if (!target || target === selfRel) return;
    if (edges.get(target) !== 'runtime') edges.set(target, kind);
  };
  const visit = node => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const ic = node.importClause;
      let isTypeOnly = false;
      if (ic) {
        if (ic.isTypeOnly) isTypeOnly = true;
        else if (
          !ic.name &&
          ic.namedBindings &&
          ts.isNamedImports(ic.namedBindings) &&
          ic.namedBindings.elements.length > 0 &&
          ic.namedBindings.elements.every(el => el.isTypeOnly)
        ) {
          isTypeOnly = true;
        }
      }
      record(node.moduleSpecifier.text, isTypeOnly ? 'type' : 'runtime');
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      let isTypeOnly = Boolean(node.isTypeOnly);
      if (
        !isTypeOnly &&
        node.exportClause &&
        ts.isNamedExports(node.exportClause) &&
        node.exportClause.elements.length > 0 &&
        node.exportClause.elements.every(el => el.isTypeOnly)
      ) {
        isTypeOnly = true;
      }
      record(node.moduleSpecifier.text, isTypeOnly ? 'type' : 'runtime');
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      record(node.moduleReference.expression.text, node.isTypeOnly ? 'type' : 'runtime');
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length > 0 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      record(node.arguments[0].text, 'runtime');
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    ) {
      record(node.argument.literal.text, 'type');
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return edges;
}

/** Tarjan strongly connected components of size >= 2. */
function findSccs(nodes, adj) {
  let nextIndex = 0;
  const index = new Map();
  const lowlink = new Map();
  const onStack = new Set();
  const stack = [];
  const sccs = [];

  const strongConnect = v => {
    index.set(v, nextIndex);
    lowlink.set(v, nextIndex);
    nextIndex++;
    stack.push(v);
    onStack.add(v);

    for (const w of adj.get(v) ?? []) {
      if (!index.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v), lowlink.get(w)));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v), index.get(w)));
      }
    }

    if (lowlink.get(v) === index.get(v)) {
      const component = [];
      while (true) {
        const w = stack.pop();
        onStack.delete(w);
        component.push(w);
        if (w === v) break;
      }
      if (component.length > 1) sccs.push(component.sort());
    }
  };

  for (const node of nodes) if (!index.has(node)) strongConnect(node);
  return sccs.sort((a, b) => b.length - a.length || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}

function analyzePackage(pkgName, spec) {
  const files = sources(spec.srcDir);
  const fileSet = new Set(files);
  const rels = files.map(f => toPosix(relative(spec.srcDir, f)));
  const runtimeAdj = new Map();
  const layerViolations = {};
  const unmappedDirs = new Set();

  for (let i = 0; i < files.length; i++) {
    const from = rels[i];
    const edges = extractEdges(files[i], spec.srcDir, fileSet);
    const runtimeTargets = [];
    const fromDir = from.includes('/') ? from.split('/')[0] : null;
    if (fromDir && !(fromDir in spec.layers)) unmappedDirs.add(fromDir);

    for (const [to, kind] of [...edges.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      if (kind === 'runtime') runtimeTargets.push(to);
      if (spec.excludeFromLayers.has(from) || spec.excludeFromLayers.has(to)) continue;
      const toDir = to.includes('/') ? to.split('/')[0] : null;
      if (toDir && !(toDir in spec.layers)) unmappedDirs.add(toDir);
      if (fromDir && toDir && fromDir in spec.layers && toDir in spec.layers) {
        if (spec.layers[fromDir] < spec.layers[toDir]) {
          layerViolations[`${from} -> ${to}`] = kind;
        }
      }
    }
    runtimeAdj.set(from, runtimeTargets);
  }

  return {
    fileCount: rels.length,
    runtimeSccs: findSccs(rels, runtimeAdj),
    layerViolations,
    unmappedDirs: [...unmappedDirs].sort(),
  };
}

function checkAgainstBaseline(pkgName, current, base) {
  const failures = [];

  for (const dir of current.unmappedDirs) {
    failures.push(`${pkgName}: unmapped top-level directory "${dir}" — add it to PACKAGES['${pkgName}'].layers in scripts/check-deps.mjs`);
  }

  const baseSccs = (base?.runtimeSccs ?? []).map(scc => new Set(scc));
  for (const scc of current.runtimeSccs) {
    const contained = baseSccs.some(baseSet => scc.every(file => baseSet.has(file)));
    if (!contained) {
      // Find the closest baseline SCC to highlight newly added files if any.
      let bestOverlap = null;
      let bestCount = 0;
      for (const baseSet of baseSccs) {
        const overlap = scc.filter(file => baseSet.has(file)).length;
        if (overlap > bestCount) {
          bestCount = overlap;
          bestOverlap = baseSet;
        }
      }
      if (bestOverlap && bestCount > 0) {
        const added = scc.filter(file => !bestOverlap.has(file));
        failures.push(
          `${pkgName}: runtime SCC (${scc.length} files) grew beyond baseline; new/merged files: [${added.join(', ')}]`
        );
      } else {
        failures.push(`${pkgName}: new runtime SCC (${scc.length} files): [${scc.join(', ')}]`);
      }
    }
  }

  const baseViolations = base?.layerViolations ?? {};
  for (const [edge, kind] of Object.entries(current.layerViolations)) {
    const baseKind = baseViolations[edge];
    if (!baseKind) {
      failures.push(`${pkgName}: new upward layer violation (${kind}): ${edge}`);
    } else if (baseKind === 'type' && kind === 'runtime') {
      failures.push(`${pkgName}: upward layer violation upgraded type -> runtime: ${edge}`);
    }
  }

  return failures;
}

// ---- CLI -----------------------------------------------------------------------------------------
const args = process.argv.slice(2);
let mode = 'report';
let pkgFilter = null;
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === '--check') mode = 'check';
  else if (arg === '--write') mode = 'write';
  else if (arg === '--pkg' && i + 1 < args.length) pkgFilter = args[++i];
  else if (arg.startsWith('--pkg=')) pkgFilter = arg.slice('--pkg='.length);
  else {
    console.error(`check-deps: unknown argument "${arg}"`);
    process.exit(2);
  }
}

if (pkgFilter && !(pkgFilter in PACKAGES)) {
  console.error(`check-deps: unknown package "${pkgFilter}" (expected one of: ${Object.keys(PACKAGES).join(', ')})`);
  process.exit(2);
}
if (mode === 'write' && pkgFilter) {
  console.error('check-deps: --write must update all packages together (omit --pkg)');
  process.exit(2);
}

const selected = pkgFilter ? [pkgFilter] : Object.keys(PACKAGES);
const results = {};
for (const pkgName of selected) {
  results[pkgName] = analyzePackage(pkgName, PACKAGES[pkgName]);
}

const summaryLine = (pkgName, r) => {
  const vals = Object.values(r.layerViolations);
  const rtLayer = vals.filter(k => k === 'runtime').length;
  const tyLayer = vals.filter(k => k === 'type').length;
  const sccFiles = r.runtimeSccs.reduce((sum, s) => sum + s.length, 0);
  return `${pkgName}: runtime-sccs=${r.runtimeSccs.length} (${sccFiles} files), upward-layer=${vals.length} (runtime ${rtLayer}, type ${tyLayer})`;
};

if (mode === 'write') {
  const out = {};
  for (const pkgName of Object.keys(PACKAGES)) {
    const r = results[pkgName];
    if (r.unmappedDirs.length) {
      console.error(`check-deps: unmapped directories in ${pkgName}: ${r.unmappedDirs.join(', ')}`);
      process.exit(1);
    }
    out[pkgName] = {
      runtimeSccs: r.runtimeSccs,
      layerViolations: r.layerViolations,
    };
  }
  writeFileSync(baselineFile, JSON.stringify(out, null, 2) + '\n');
  console.log('check-deps baseline written:');
  for (const pkgName of Object.keys(PACKAGES)) console.log('  ' + summaryLine(pkgName, results[pkgName]));
} else {
  const base = existsSync(baselineFile) ? JSON.parse(readFileSync(baselineFile, 'utf8')) : {};
  const failures = [];
  for (const pkgName of selected) {
    console.log('check-deps ' + summaryLine(pkgName, results[pkgName]));
    failures.push(...checkAgainstBaseline(pkgName, results[pkgName], base[pkgName]));
  }
  if (failures.length) {
    console.error(
      'check-deps: regressions detected against scripts/check-deps-baseline.json (see scripts/check-deps.mjs):\n  ' +
        failures.join('\n  ')
    );
    if (mode === 'check') process.exit(1);
  }
}
