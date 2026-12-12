#!/usr/bin/env node
/**
 * AST-Powered 13-Package SDK Code Hygiene Scanner (`@barocss/*`).
 *
 * Scans all 13 publishable MIT packages (`packages/*\/src/**\/*.{ts,tsx}`) using the
 * TypeScript Compiler AST and reports exact counts & top hotspots for:
 *   1. Duplicate helper functions (exact normalized body clones + repeated internal helper names)
 *   2. Duplicate type / interface definitions (exact normalized shape clones + repeated internal type names)
 *   3. Nested functions inside functions (`function foo()` declarations & named block-body closures)
 *
 * Usage:
 *   node scripts/audit-sdk-code-hygiene.mjs [--json] [--pkg barocss-cad-projection] [--top 15]
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative, resolve } from 'node:path';

const REPO = resolve(import.meta.dirname, '..');
const ts = createRequire(join(REPO, 'package.json'))('typescript');

const PACKAGES_DIR = join(REPO, 'packages');
const MIN_FUNC_BODY_CHARS = 60;
const MIN_TYPE_SHAPE_CHARS = 40;

/** Non-regressing workspace hygiene ceilings enforced by `pnpm check:hygiene` (`--check`). */
const SDK_HYGIENE_CEILINGS = Object.freeze({
  exactDuplicateFunctionExtraCopies: 559,
  repeatedInternalFunctionExtraCopies: 3502,
  exactDuplicateTypeExtraCopies: 580,
  repeatedInternalTypeExtraCopies: 928,
  nestedFunctionDeclarations: 133,
  nestedNamedBlockClosures: 2825,
});

function parseArgs(argv) {
  let json = false;
  let check = false;
  let pkgFilter = null;
  let top = 15;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') json = true;
    else if (a === '--check') check = true;
    else if (a === '--pkg' && argv[i + 1]) pkgFilter = argv[++i];
    else if (a === '--top' && argv[i + 1]) top = Math.max(1, Number(argv[++i]));
  }
  return { json, check, pkgFilter, top };
}

function collectSourceFiles(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (entry === 'node_modules' || entry === 'dist' || entry === '__tests__') continue;
      collectSourceFiles(full, out);
    } else if (
      (entry.endsWith('.ts') || entry.endsWith('.tsx')) &&
      !entry.endsWith('.d.ts') &&
      !entry.endsWith('.generated.ts')
    ) {
      out.push(full);
    }
  }
  return out;
}

const printer = ts.createPrinter({ removeComments: true });

function normalizeNode(node, sf) {
  return printer
    .printNode(ts.EmitHint.Unspecified, node, sf)
    .replace(/\s+/g, ' ')
    .trim();
}

function isExported(node) {
  return Boolean(
    node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword),
  );
}

function lineOf(sf, pos) {
  return sf.getLineAndCharacterOfPosition(pos).line + 1;
}

function scanPackage(pkgDir) {
  const srcDir = join(PACKAGES_DIR, pkgDir, 'src');
  const files = collectSourceFiles(srcDir).sort();

  const topFunctions = [];
  const types = [];
  const nestedDecls = [];
  const nestedNamedClosures = [];

  for (const filePath of files) {
    const relPath = relative(REPO, filePath);
    const sourceText = readFileSync(filePath, 'utf8');
    const scriptKind = filePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const sf = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true, scriptKind);

    for (const stmt of sf.statements) {
      if (ts.isFunctionDeclaration(stmt) && stmt.name && stmt.body) {
        const bodyNorm = normalizeNode(stmt.body, sf);
        const paramsNorm = stmt.parameters.map((p) => normalizeNode(p, sf)).join(', ');
        topFunctions.push({
          pkg: pkgDir,
          file: relPath,
          line: lineOf(sf, stmt.getStart(sf)),
          name: stmt.name.text,
          exported: isExported(stmt),
          key: `(${paramsNorm}) => ${bodyNorm}`,
          bodyLen: bodyNorm.length,
        });
      } else if (ts.isVariableStatement(stmt)) {
        const exp = isExported(stmt);
        for (const decl of stmt.declarationList.declarations) {
          if (
            ts.isIdentifier(decl.name) &&
            decl.initializer &&
            (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer)) &&
            decl.initializer.body
          ) {
            const bodyNorm = normalizeNode(decl.initializer.body, sf);
            const paramsNorm = decl.initializer.parameters.map((p) => normalizeNode(p, sf)).join(', ');
            topFunctions.push({
              pkg: pkgDir,
              file: relPath,
              line: lineOf(sf, decl.getStart(sf)),
              name: decl.name.text,
              exported: exp,
              key: `(${paramsNorm}) => ${bodyNorm}`,
              bodyLen: bodyNorm.length,
            });
          }
        }
      } else if (ts.isInterfaceDeclaration(stmt)) {
        const membersNorm = stmt.members.map((m) => normalizeNode(m, sf)).join('; ');
        types.push({
          pkg: pkgDir,
          file: relPath,
          line: lineOf(sf, stmt.getStart(sf)),
          kind: 'interface',
          name: stmt.name.text,
          exported: isExported(stmt),
          shapeKey: `{ ${membersNorm} }`,
          shapeLen: membersNorm.length,
        });
      } else if (ts.isTypeAliasDeclaration(stmt)) {
        const rhsNorm = normalizeNode(stmt.type, sf);
        types.push({
          pkg: pkgDir,
          file: relPath,
          line: lineOf(sf, stmt.getStart(sf)),
          kind: 'type',
          name: stmt.name.text,
          exported: isExported(stmt),
          shapeKey: rhsNorm,
          shapeLen: rhsNorm.length,
        });
      }
    }

    function walkNested(node, fnDepth, outerFnName) {
      let nextDepth = fnDepth;
      let nextOuter = outerFnName;

      if (ts.isFunctionDeclaration(node) && node.body) {
        const name = node.name?.text ?? '<anonymous>';
        if (fnDepth >= 1) {
          nestedDecls.push({
            pkg: pkgDir,
            file: relPath,
            line: lineOf(sf, node.getStart(sf)),
            name,
            outer: outerFnName,
            lines: lineOf(sf, node.getEnd()) - lineOf(sf, node.getStart(sf)) + 1,
          });
        }
        nextDepth = fnDepth + 1;
        nextOuter = name;
      } else if (ts.isMethodDeclaration(node) && node.body) {
        const name = ts.isIdentifier(node.name) ? node.name.text : '<method>';
        nextDepth = fnDepth + 1;
        nextOuter = name;
      } else if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
        if (
          fnDepth >= 1 &&
          ts.isVariableDeclaration(node.parent) &&
          ts.isIdentifier(node.parent.name) &&
          ts.isBlock(node.body)
        ) {
          nestedNamedClosures.push({
            pkg: pkgDir,
            file: relPath,
            line: lineOf(sf, node.parent.getStart(sf)),
            name: node.parent.name.text,
            outer: outerFnName,
            lines: lineOf(sf, node.getEnd()) - lineOf(sf, node.getStart(sf)) + 1,
          });
        }
        nextDepth = fnDepth + 1;
        if (ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)) {
          nextOuter = node.parent.name.text;
        }
      }

      ts.forEachChild(node, (child) => walkNested(child, nextDepth, nextOuter));
    }

    walkNested(sf, 0, '<module>');
  }

  return { files: files.length, topFunctions, types, nestedDecls, nestedNamedClosures };
}

function groupBy(items, keyFn) {
  const map = new Map();
  for (const item of items) {
    const k = keyFn(item);
    let arr = map.get(k);
    if (!arr) {
      arr = [];
      map.set(k, arr);
    }
    arr.push(item);
  }
  return map;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const pkgDirs = readdirSync(PACKAGES_DIR)
    .filter((d) => {
      if (args.pkgFilter && d !== args.pkgFilter) return false;
      const pkgJsonPath = join(PACKAGES_DIR, d, 'package.json');
      try {
        const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
        return !pkg.private;
      } catch {
        return false;
      }
    })
    .sort();

  const allTopFunctions = [];
  const allTypes = [];
  const allNestedDecls = [];
  const allNestedClosures = [];
  let totalFiles = 0;

  const byPkg = {};
  for (const pkgDir of pkgDirs) {
    const res = scanPackage(pkgDir);
    totalFiles += res.files;
    allTopFunctions.push(...res.topFunctions);
    allTypes.push(...res.types);
    allNestedDecls.push(...res.nestedDecls);
    allNestedClosures.push(...res.nestedNamedClosures);
    byPkg[pkgDir] = {
      files: res.files,
      topFunctions: res.topFunctions.length,
      types: res.types.length,
      nestedDecls: res.nestedDecls.length,
      nestedNamedClosures: res.nestedNamedClosures.length,
    };
  }

  // 1a. Exact-body duplicate functions across distinct files
  const exactFuncGroups = [...groupBy(
    allTopFunctions.filter((f) => f.bodyLen >= MIN_FUNC_BODY_CHARS),
    (f) => f.key,
  ).values()]
    .filter((g) => new Set(g.map((x) => x.file)).size >= 2)
    .sort((a, b) => b.length - a.length || b[0].bodyLen - a[0].bodyLen);

  // 1b. Repeated internal (non-exported) function names across distinct files
  const repeatedInternalFuncNames = [...groupBy(
    allTopFunctions.filter((f) => !f.exported && f.bodyLen >= 25),
    (f) => f.name,
  ).entries()]
    .filter(([, g]) => new Set(g.map((x) => x.file)).size >= 2)
    .sort((a, b) => b[1].length - a[1].length);

  // 2a. Exact-shape duplicate types across distinct files
  const exactTypeGroups = [...groupBy(
    allTypes.filter((t) => t.shapeLen >= MIN_TYPE_SHAPE_CHARS),
    (t) => t.shapeKey,
  ).values()]
    .filter((g) => new Set(g.map((x) => x.file)).size >= 2)
    .sort((a, b) => b.length - a.length || b[0].shapeLen - a[0].shapeLen);

  // 2b. Repeated internal (non-exported) type/interface names across distinct files
  const repeatedInternalTypeNames = [...groupBy(
    allTypes.filter((t) => !t.exported),
    (t) => t.name,
  ).entries()]
    .filter(([, g]) => new Set(g.map((x) => x.file)).size >= 2)
    .sort((a, b) => b[1].length - a[1].length);

  // 3. Nested function hotspots by file
  const nestedByFile = [...groupBy([...allNestedDecls, ...allNestedClosures], (n) => n.file).entries()]
    .map(([file, items]) => ({
      file,
      pkg: items[0].pkg,
      nestedDecls: allNestedDecls.filter((d) => d.file === file).length,
      nestedClosures: allNestedClosures.filter((c) => c.file === file).length,
      total: items.length,
    }))
    .sort((a, b) => b.total - a.total);

  const summary = {
    packagesScanned: pkgDirs.length,
    filesScanned: totalFiles,
    totals: {
      exactDuplicateFunctionGroups: exactFuncGroups.length,
      exactDuplicateFunctionExtraCopies: exactFuncGroups.reduce((s, g) => s + (g.length - 1), 0),
      repeatedInternalFunctionNames: repeatedInternalFuncNames.length,
      repeatedInternalFunctionExtraCopies: repeatedInternalFuncNames.reduce((s, [, g]) => s + (g.length - 1), 0),
      exactDuplicateTypeGroups: exactTypeGroups.length,
      exactDuplicateTypeExtraCopies: exactTypeGroups.reduce((s, g) => s + (g.length - 1), 0),
      repeatedInternalTypeNames: repeatedInternalTypeNames.length,
      repeatedInternalTypeExtraCopies: repeatedInternalTypeNames.reduce((s, [, g]) => s + (g.length - 1), 0),
      nestedFunctionDeclarations: allNestedDecls.length,
      nestedNamedBlockClosures: allNestedClosures.length,
      nestedTotal: allNestedDecls.length + allNestedClosures.length,
    },
    byPkg,
    topExactDuplicateFunctions: exactFuncGroups.slice(0, args.top).map((g) => ({
      count: g.length,
      bodyLen: g[0].bodyLen,
      names: [...new Set(g.map((x) => x.name))],
      locations: g.map((x) => `${x.file}:${x.line}`),
    })),
    topRepeatedInternalFunctions: repeatedInternalFuncNames.slice(0, args.top).map(([name, g]) => ({
      name,
      count: g.length,
      pkgs: [...new Set(g.map((x) => x.pkg))],
      locations: g.slice(0, 6).map((x) => `${x.file}:${x.line}`),
    })),
    topExactDuplicateTypes: exactTypeGroups.slice(0, args.top).map((g) => ({
      count: g.length,
      shapeLen: g[0].shapeLen,
      names: [...new Set(g.map((x) => x.name))],
      locations: g.map((x) => `${x.file}:${x.line}`),
    })),
    topRepeatedInternalTypes: repeatedInternalTypeNames.slice(0, args.top).map(([name, g]) => ({
      name,
      count: g.length,
      pkgs: [...new Set(g.map((x) => x.pkg))],
      locations: g.slice(0, 6).map((x) => `${x.file}:${x.line}`),
    })),
    topNestedFiles: nestedByFile.slice(0, args.top),
  };

  if (args.json) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  console.log(`\nBaroCSS CAD 13-Package SDK Code Hygiene Audit (${pkgDirs.length} packages, ${totalFiles} files)`);
  console.log(`  1a. Exact-body duplicate functions  : ${summary.totals.exactDuplicateFunctionGroups} groups (${summary.totals.exactDuplicateFunctionExtraCopies} extra copies)`);
  console.log(`  1b. Repeated internal helper names  : ${summary.totals.repeatedInternalFunctionNames} names (${summary.totals.repeatedInternalFunctionExtraCopies} extra copies)`);
  console.log(`  2a. Exact-shape duplicate types     : ${summary.totals.exactDuplicateTypeGroups} groups (${summary.totals.exactDuplicateTypeExtraCopies} extra copies)`);
  console.log(`  2b. Repeated internal type names    : ${summary.totals.repeatedInternalTypeNames} names (${summary.totals.repeatedInternalTypeExtraCopies} extra copies)`);
  console.log(`  3a. Nested function declarations    : ${summary.totals.nestedFunctionDeclarations}`);
  console.log(`  3b. Nested named block closures     : ${summary.totals.nestedNamedBlockClosures}`);
  console.log(`  3.  Total nested helpers            : ${summary.totals.nestedTotal}`);

  console.log(`\nTop Exact-Body Duplicate Functions (top ${args.top}):`);
  for (const item of summary.topExactDuplicateFunctions) {
    console.log(`  x${item.count} [${item.names.join(', ')}] (${item.bodyLen} chars): ${item.locations.slice(0, 4).join(', ')}${item.locations.length > 4 ? ` (+${item.locations.length - 4})` : ''}`);
  }

  console.log(`\nTop Exact-Shape Duplicate Types (top ${args.top}):`);
  for (const item of summary.topExactDuplicateTypes) {
    console.log(`  x${item.count} [${item.names.join(', ')}] (${item.shapeLen} chars): ${item.locations.slice(0, 4).join(', ')}${item.locations.length > 4 ? ` (+${item.locations.length - 4})` : ''}`);
  }

  console.log(`\nTop Repeated Internal Types (top ${args.top}):`);
  for (const item of summary.topRepeatedInternalTypes) {
    console.log(`  x${item.count} [${item.name}] (${item.pkgs.join(', ')}): ${item.locations.slice(0, 4).join(', ')}`);
  }

  console.log(`\nTop Nested-Function Files (top ${args.top}):`);
  for (const item of summary.topNestedFiles) {
    console.log(`  ${String(item.total).padStart(3)} (decl=${item.nestedDecls}, closure=${item.nestedClosures})  ${item.file}`);
  }
  if (args.check) {
    if (args.pkgFilter) {
      throw new Error('--check applies only to the full 13-package workspace (omit --pkg)');
    }
    const violations = [];
    for (const [metric, ceiling] of Object.entries(SDK_HYGIENE_CEILINGS)) {
      const actual = summary.totals[metric];
      if (actual > ceiling) {
        violations.push(`${metric}: ${actual} > ceiling ${ceiling}`);
      }
    }
    if (violations.length > 0) {
      console.error(`\nSDK Hygiene Ratchet FAILED:\n  - ${violations.join('\n  - ')}`);
      process.exitCode = 1;
    } else if (!args.json) {
      console.log(
        `\nSDK Hygiene Ratchet PASSED (dupFn=${summary.totals.exactDuplicateFunctionExtraCopies}/${SDK_HYGIENE_CEILINGS.exactDuplicateFunctionExtraCopies}, dupType=${summary.totals.exactDuplicateTypeExtraCopies}/${SDK_HYGIENE_CEILINGS.exactDuplicateTypeExtraCopies}, nestedDecl=${summary.totals.nestedFunctionDeclarations}/${SDK_HYGIENE_CEILINGS.nestedFunctionDeclarations})`,
      );
    }
  }
}

main();
