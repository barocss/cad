#!/usr/bin/env node
/**
 * Permanent Static Kernel Anti-Pattern Guard (`pnpm check:antipatterns`).
 *
 * Scans `packages/barocss-cad/src/` and `packages/barocss-plugin-<name>/src/` for
 * fragile floating-point vertex-welding / point-quantization anti-patterns:
 *
 *   1. `SINGLE_CELL_3D_COORD_KEY`:
 *      Template literals, string concatenations, or `[...].join(...)` expressions
 *      that quantize 3 spatial coordinates via `Math.round(...)` or `Math.floor(...)`
 *      into a single-cell hash key without a 27-neighbor (`{-1, 0, 1}^3`) cell traversal
 *      in the enclosing function/class.
 *      (Points separated by `2e-9 mm` across `(k + 0.5) * tol` or `k * tol` split into
 *      distinct cells; use `SpatialVertexIndex27` / `weldPoints27` / `weldPositions27`.)
 *
 *   2. `ARRAY_MAP_ROUND_JOIN_KEY`:
 *      `point.map(v => Math.round(v / tol)).join(',')` (or `Math.floor`) single-cell
 *      coordinate quantization keys. Existing legacy non-welding caches/signatures are
 *      strictly frozen in `FROZEN_MAP_JOIN_ALLOWLIST` with per-file max counts so zero
 *      new occurrences can ever be introduced.
 *
 * Usage:
 *   node scripts/check-kernel-antipatterns.mjs
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(ROOT, 'package.json'));
const ts = require('typescript');

/**
 * Frozen legacy/non-welding `.map(...Math.round/floor...).join(...)` occurrences on `origin/main`.
 * Each entry caps the maximum permitted occurrences in that exact file (`maxCount`), blocking any
 * new occurrence anywhere in the codebase and preventing growth inside allowlisted files.
 */
export const FROZEN_MAP_JOIN_ALLOWLIST = Object.freeze({
  'packages/barocss-cad/src/api/spec.ts': {
    maxCount: 2,
    reason: 'Distinct open-edge endpoint pre-check before fillet endRadius evaluation (non-welding)',
  },
  'packages/barocss-cad/src/blend/blend-laws.ts': {
    maxCount: 1,
    reason: 'Chord-width preview station sample deduplication (non-topology display sampling)',
  },
  'packages/barocss-cad/src/blend/edge-finish.ts': {
    maxCount: 1,
    reason: 'Analytic plane-cylinder fillet surface cache signature key (non-welding)',
  },
  'packages/barocss-cad/src/blend/general-shell.ts': {
    maxCount: 1,
    reason: 'Canonical offset-plane / axis signature key helper (non-vertex-welding)',
  },
  'packages/barocss-cad/src/blend/per-face-shell.ts': {
    maxCount: 8,
    reason: 'Analytic plane/cylinder/sphere/cone/torus surface-support group signature keys (non-vertex-welding)',
  },
  'packages/barocss-cad/src/brep/brep-hidden-line.ts': {
    maxCount: 1,
    reason: '2D projected HLR polyline segment chaining key (non-3D B-Rep vertex welding)',
  },
  'packages/barocss-cad/src/document/fit-coupon.ts': {
    maxCount: 3,
    reason: 'Print-orientation human-readable formatting and mating fingerprint string (non-welding)',
  },
  'packages/barocss-cad/src/features/surface-emboss.ts': {
    maxCount: 2,
    reason: '2D UV region ring midpoint set membership check (non-3D vertex welding; 3D uses SpatialVertexIndex27)',
  },
  'packages/barocss-cad/src/io/step-colours.ts': {
    maxCount: 1,
    reason: 'sRGB 0..255 hex colour string formatting (#rrggbb)',
  },
});

/**
 * Frozen explicit allowlist for 3-coordinate cell keys where cell ranges are traversed by
 * AABB bounds (`x0..x1`) rather than `-1..1` neighbor offsets.
 */
export const FROZEN_3D_KEY_ALLOWLIST = Object.freeze({});

function toPosix(p) {
  return p.split(sep).join('/');
}

function walkTypeScriptFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  const entries = readdirSync(dir).sort();
  for (const name of entries) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      walkTypeScriptFiles(full, out);
    } else if (/\.tsx?$/.test(name) && !name.endsWith('.d.ts')) {
      out.push(full);
    }
  }
  return out;
}

function collectTargetSourceDirs(rootDir) {
  const pkgsDir = join(rootDir, 'packages');
  if (!existsSync(pkgsDir)) return [];
  const dirs = [];
  const cadSrc = join(pkgsDir, 'barocss-cad', 'src');
  if (existsSync(cadSrc)) dirs.push(cadSrc);

  for (const entry of readdirSync(pkgsDir).sort()) {
    if (!entry.startsWith('barocss-plugin-')) continue;
    const pluginSrc = join(pkgsDir, entry, 'src');
    if (existsSync(pluginSrc)) dirs.push(pluginSrc);
  }
  return dirs;
}

function isMathRoundOrFloorCall(node) {
  if (!ts.isCallExpression(node)) return null;
  const expr = node.expression;
  if (
    ts.isPropertyAccessExpression(expr)
    && ts.isIdentifier(expr.expression)
    && expr.expression.text === 'Math'
    && (expr.name.text === 'round' || expr.name.text === 'floor')
  ) {
    return expr.name.text;
  }
  return null;
}

function countMathQuantizeCalls(node) {
  let roundCount = 0;
  let floorCount = 0;
  const visit = cur => {
    const kind = isMathRoundOrFloorCall(cur);
    if (kind === 'round') roundCount++;
    else if (kind === 'floor') floorCount++;
    ts.forEachChild(cur, visit);
  };
  visit(node);
  return { roundCount, floorCount, total: roundCount + floorCount };
}

function isMapCallbackWithMathQuantize(callNode) {
  if (!ts.isCallExpression(callNode)) return false;
  if (!ts.isPropertyAccessExpression(callNode.expression)) return false;
  if (callNode.expression.name.text !== 'join') return false;

  const target = callNode.expression.expression;
  if (!ts.isCallExpression(target)) return false;
  if (!ts.isPropertyAccessExpression(target.expression)) return false;
  if (target.expression.name.text !== 'map') return false;
  if (target.arguments.length === 0) return false;

  const mapper = target.arguments[0];
  const { total } = countMathQuantizeCalls(mapper);
  if (total > 0) return true;

  // Also catch `pts.map(r).join(',')` where `r` is a local helper `const r = x => Math.round(...)`
  if (ts.isIdentifier(mapper)) {
    return { helperIdent: mapper.text };
  }
  return false;
}

function isArrayLiteralJoin3DQuantize(callNode) {
  if (!ts.isCallExpression(callNode)) return null;
  if (!ts.isPropertyAccessExpression(callNode.expression)) return null;
  if (callNode.expression.name.text !== 'join') return null;
  const target = callNode.expression.expression;
  if (!ts.isArrayLiteralExpression(target)) return null;
  if (target.elements.length !== 3) return null;

  let roundCount = 0;
  let floorCount = 0;
  for (const el of target.elements) {
    if (ts.isSpreadElement(el)) return null;
    const c = countMathQuantizeCalls(el);
    roundCount += c.roundCount;
    floorCount += c.floorCount;
  }
  if (roundCount + floorCount >= 3) {
    return { roundCount, floorCount };
  }
  return null;
}

function collectStringConcatParts(node, out = []) {
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    collectStringConcatParts(node.left, out);
    collectStringConcatParts(node.right, out);
    return out;
  }
  out.push(node);
  return out;
}

function isStringConcat3DQuantize(node) {
  if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.PlusToken) return null;
  // Only evaluate top-level `+` chain so we don't report inner sub-chains twice
  if (node.parent && ts.isBinaryExpression(node.parent) && node.parent.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return null;
  }
  const parts = collectStringConcatParts(node);
  const hasStringLiteral = parts.some(p => ts.isStringLiteral(p) || ts.isNoSubstitutionTemplateLiteral(p));
  if (!hasStringLiteral) return null;

  let roundCount = 0;
  let floorCount = 0;
  for (const p of parts) {
    const c = countMathQuantizeCalls(p);
    roundCount += c.roundCount;
    floorCount += c.floorCount;
  }
  if (roundCount + floorCount >= 3) {
    return { roundCount, floorCount };
  }
  return null;
}

function findEnclosingScopeNode(node) {
  let cur = node.parent;
  while (cur) {
    if (
      ts.isClassDeclaration(cur)
      || ts.isClassExpression(cur)
    ) {
      return cur;
    }
    cur = cur.parent;
  }
  cur = node.parent;
  while (cur) {
    if (
      ts.isFunctionDeclaration(cur)
      || ts.isMethodDeclaration(cur)
      || ts.isFunctionExpression(cur)
      || ts.isArrowFunction(cur)
    ) {
      // Climb to outermost enclosing function if nested helper arrow function (`const key = ...`) is used
      let outer = cur;
      let p = cur.parent;
      while (p) {
        if (ts.isFunctionDeclaration(p) || ts.isMethodDeclaration(p) || ts.isClassDeclaration(p)) {
          outer = p;
        }
        p = p.parent;
      }
      return outer;
    }
    cur = cur.parent;
  }
  return node.getSourceFile();
}

/**
 * Checks whether an enclosing class/function scope performs 3D neighbor bucket traversal
 * (`for (let dx = -1; dx <= 1; dx++)` or `x0..x1, y0..y1, z0..z1` 3-axis range loops).
 */
function scopeHas27NeighborTraversal(scopeNode, sourceText) {
  const text = sourceText.slice(scopeNode.pos, scopeNode.end);
  // Standard 3x3x3 neighbor loops: three nested loops from -1 to 1 (or <= 1)
  const minusOneLoops = text.match(/for\s*\(\s*(?:let|var)\s+\w+\s*=\s*-\s*1\s*;\s*\w+\s*<=\s*1\s*;/g);
  if (minusOneLoops && minusOneLoops.length >= 3) return true;

  // Bounded neighbor offset variables (e.g. `x0 = ... ? -1 : 0, x1 = ... ? 1 : 0` + 3 nested `for` loops)
  const hasNegOneOffset = /-\s*1\s*:\s*0/.test(text) && /\?\s*1\s*:\s*0/.test(text);
  const nestedForCount = (text.match(/for\s*\(\s*(?:let|var)\s+\w+\s*=/g) ?? []).length;
  if (hasNegOneOffset && nestedForCount >= 3) return true;

  return false;
}

function collectQuantizeHelpers(sf) {
  const helpers = new Set();
  const visit = node => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      if (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer)) {
        if (countMathQuantizeCalls(node.initializer.body).total > 0) {
          helpers.add(node.name.text);
        }
      }
    } else if (ts.isFunctionDeclaration(node) && node.name && node.body) {
      if (countMathQuantizeCalls(node.body).total > 0) {
        helpers.add(node.name.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return helpers;
}

/**
 * Scans `packages/barocss-cad/src/` and `packages/barocss-plugin-<name>/src/` under `rootDir`.
 */
export function scanKernelAntipatterns(rootDir = ROOT) {
  const targetDirs = collectTargetSourceDirs(rootDir);
  const violations = [];
  const mapJoinCountsByFile = new Map();
  let scannedFiles = 0;

  for (const dir of targetDirs) {
    const files = walkTypeScriptFiles(dir);
    for (const file of files) {
      scannedFiles++;
      const relFile = toPosix(relative(rootDir, file));
      const source = readFileSync(file, 'utf8');
      const sf = ts.createSourceFile(file, source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
      const quantizeHelpers = collectQuantizeHelpers(sf);

      const recordViolation = (node, rule, reason) => {
        const { line, character } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        violations.push({
          file: relFile,
          line: line + 1,
          column: character + 1,
          rule,
          snippet: node.getText(sf).replace(/\s+/g, ' ').slice(0, 140),
          reason,
        });
      };

      const check3DKeyNode = (node, roundCount, floorCount) => {
        if (FROZEN_3D_KEY_ALLOWLIST[relFile]) return;
        // `Math.round` 3D string keys are NEVER valid even with 27-neighbor floor loops;
        // `Math.floor` 3D home-bucket keys are valid ONLY inside a 27-neighbor spatial index scope.
        if (roundCount > 0) {
          recordViolation(
            node,
            'SINGLE_CELL_3D_COORD_KEY',
            '3D Math.round coordinate string key splits vertices straddling (k + 0.5) * tol; use SpatialVertexIndex27 / weldPoints27 / weldPositions27.',
          );
          return;
        }
        if (floorCount >= 3) {
          const scope = findEnclosingScopeNode(node);
          if (!scopeHas27NeighborTraversal(scope, source)) {
            recordViolation(
              node,
              'SINGLE_CELL_3D_COORD_KEY',
              '3D Math.floor coordinate string key without 27-neighbor ({-1, 0, 1}^3) cell lookup splits vertices across cell walls; use SpatialVertexIndex27.',
            );
          }
        }
      };

      const visit = node => {
        // 1a. Template literal with >= 3 Math.round / Math.floor coordinate spans
        if (ts.isTemplateExpression(node)) {
          let roundCount = 0;
          let floorCount = 0;
          for (const span of node.templateSpans) {
            const c = countMathQuantizeCalls(span.expression);
            roundCount += c.roundCount;
            floorCount += c.floorCount;
          }
          if (roundCount + floorCount >= 3) {
            check3DKeyNode(node, roundCount, floorCount);
          }
        }

        // 1b. `[Math.round(x), Math.round(y), Math.round(z)].join(...)`
        const arrJoin = isArrayLiteralJoin3DQuantize(node);
        if (arrJoin) {
          check3DKeyNode(node, arrJoin.roundCount, arrJoin.floorCount);
        }

        // 1c. `Math.round(x) + ',' + Math.round(y) + ',' + Math.round(z)`
        const concat3D = isStringConcat3DQuantize(node);
        if (concat3D) {
          check3DKeyNode(node, concat3D.roundCount, concat3D.floorCount);
        }

        // 2. `pt.map(v => Math.round(v / tol)).join(',')`
        const mapJoin = isMapCallbackWithMathQuantize(node);
        if (
          mapJoin === true
          || (typeof mapJoin === 'object' && mapJoin !== null && quantizeHelpers.has(mapJoin.helperIdent))
        ) {
          const nextCount = (mapJoinCountsByFile.get(relFile) ?? 0) + 1;
          mapJoinCountsByFile.set(relFile, nextCount);
          const allow = FROZEN_MAP_JOIN_ALLOWLIST[relFile];
          if (!allow || nextCount > allow.maxCount) {
            recordViolation(
              node,
              'ARRAY_MAP_ROUND_JOIN_KEY',
              allow
                ? `Exceeded frozen allowlist count (${nextCount} > ${allow.maxCount}) for .map(Math.round/floor).join() in ${relFile}; use SpatialVertexIndex27.`
                : 'Single-cell .map(Math.round/floor).join() coordinate key is forbidden; use SpatialVertexIndex27 / weldPoints27 / weldPositions27.',
            );
          }
        }

        ts.forEachChild(node, visit);
      };

      visit(sf);
    }
  }

  return {
    ok: violations.length === 0,
    scannedFiles,
    violations,
  };
}

function main() {
  const report = scanKernelAntipatterns(ROOT);
  if (!report.ok) {
    process.stderr.write(
      `[check-kernel-antipatterns] FAILED with ${report.violations.length} violation(s) across ${report.scannedFiles} scanned TypeScript files:\n`,
    );
    for (const v of report.violations) {
      process.stderr.write(
        `  - ${v.file}:${v.line}:${v.column} [${v.rule}] ${v.reason}\n    > ${v.snippet}\n`,
      );
    }
    process.exit(1);
  }
  process.stdout.write(
    `[check-kernel-antipatterns] OK (${report.scannedFiles} TypeScript files scanned across @barocss/cad & @barocss/plugin-*; 0 single-cell 3D welding anti-patterns).\n`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
