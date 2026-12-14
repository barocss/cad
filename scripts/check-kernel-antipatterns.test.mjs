import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanKernelAntipatterns } from './check-kernel-antipatterns.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('check-kernel-antipatterns passes on the live workspace with 0 violations across @barocss/cad and @barocss/plugin-*', () => {
  const report = scanKernelAntipatterns(REPO_ROOT);
  assert.equal(report.ok, true, JSON.stringify(report.violations, null, 2));
  assert.equal(report.violations.length, 0);
  assert.ok(report.scannedFiles >= 700, `expected >= 700 scanned TypeScript files, got ${report.scannedFiles}`);
});

test('check-kernel-antipatterns rejects single-cell 3D Math.round template, array-join, and string-concat vertex keys', () => {
  const dir = mkdtempSync(join(tmpdir(), 'antipattern-round-'));
  try {
    mkdirSync(join(dir, 'packages/barocss-cad/src/brep'), { recursive: true });
    mkdirSync(join(dir, 'packages/barocss-plugin-sample/src'), { recursive: true });

    writeFileSync(
      join(dir, 'packages/barocss-cad/src/brep/bad-template.ts'),
      `export function weldBad(pts: [number, number, number][], tol: number) {
        const map = new Map<string, number>();
        for (let i = 0; i < pts.length; i++) {
          const [x, y, z] = pts[i];
          const k = \`\${Math.round(x / tol)},\${Math.round(y / tol)},\${Math.round(z / tol)}\`;
          if (!map.has(k)) map.set(k, i);
        }
        return map.size;
      }\n`,
    );

    writeFileSync(
      join(dir, 'packages/barocss-cad/src/brep/bad-array-join.ts'),
      `export function weldArr(x: number, y: number, z: number, tol: number) {
        return [Math.round(x / tol), Math.round(y / tol), Math.round(z / tol)].join(':');
      }\n`,
    );

    writeFileSync(
      join(dir, 'packages/barocss-plugin-sample/src/bad-concat.ts'),
      `export function weldConcat(p: readonly [number, number, number], tol: number) {
        return Math.round(p[0] / tol) + '_' + Math.round(p[1] / tol) + '_' + Math.round(p[2] / tol);
      }\n`,
    );

    const report = scanKernelAntipatterns(dir);
    assert.equal(report.ok, false);
    assert.equal(report.violations.length, 3);
    assert.ok(report.violations.every(v => v.rule === 'SINGLE_CELL_3D_COORD_KEY'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('check-kernel-antipatterns rejects single-cell 3D Math.floor keys without 27-neighbor search, but allows 27-neighbor SpatialVertexIndex27 pattern', () => {
  const dir = mkdtempSync(join(tmpdir(), 'antipattern-floor-'));
  try {
    mkdirSync(join(dir, 'packages/barocss-cad/src/mesh'), { recursive: true });
    mkdirSync(join(dir, 'packages/barocss-cad/src/core'), { recursive: true });

    // Bad: single-cell Math.floor key without 27-neighbor traversal
    writeFileSync(
      join(dir, 'packages/barocss-cad/src/mesh/bad-floor-weld.ts'),
      `export function badFloorKey(x: number, y: number, z: number, h: number) {
        const buckets = new Map<string, number>();
        const key = \`\${Math.floor(x / h)},\${Math.floor(y / h)},\${Math.floor(z / h)}\`;
        return buckets.get(key) ?? -1;
      }\n`,
    );

    // Good: 2D pitch bin (only 2 coordinates, non-3D vertex welding)
    writeFileSync(
      join(dir, 'packages/barocss-cad/src/mesh/ok-2d-bin.ts'),
      `export function bin2D(mx: number, my: number, spacing: number) {
        return \`\${Math.floor(mx / spacing)}:\${Math.floor(my / spacing)}\`;
      }\n`,
    );

    // Good: 3D Math.floor home-cell key paired with 27-neighbor {-1, 0, 1}^3 lookup
    writeFileSync(
      join(dir, 'packages/barocss-cad/src/core/ok-27-neighbor.ts'),
      `export class GoodWelder27 {
        private readonly buckets = new Map<string, number[]>();
        insert(x: number, y: number, z: number, inv: number): number {
          const cx = Math.floor(x * inv), cy = Math.floor(y * inv), cz = Math.floor(z * inv);
          for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
              for (let dz = -1; dz <= 1; dz++) {
                const b = this.buckets.get(\`\${cx + dx},\${cy + dy},\${cz + dz}\`);
                if (b && b.length > 0) return b[0];
              }
            }
          }
          const homeKey = \`\${Math.floor(x * inv)},\${Math.floor(y * inv)},\${Math.floor(z * inv)}\`;
          this.buckets.set(homeKey, [0]);
          return 0;
        }
      }\n`,
    );

    const report = scanKernelAntipatterns(dir);
    assert.equal(report.ok, false);
    assert.equal(report.violations.length, 1);
    assert.equal(report.violations[0].file, 'packages/barocss-cad/src/mesh/bad-floor-weld.ts');
    assert.equal(report.violations[0].rule, 'SINGLE_CELL_3D_COORD_KEY');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('check-kernel-antipatterns rejects new .map(Math.round/floor).join() coordinate keys and blocks growth in allowlisted files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'antipattern-mapjoin-'));
  try {
    mkdirSync(join(dir, 'packages/barocss-cad/src/brep'), { recursive: true });
    mkdirSync(join(dir, 'packages/barocss-cad/src/blend'), { recursive: true });

    // New file using .map(v => Math.round(v / tol)).join(',') -> MUST FAIL
    writeFileSync(
      join(dir, 'packages/barocss-cad/src/brep/new-feature.ts'),
      `export const pointKey = (p: number[], tol: number) => p.map(v => Math.round(v / tol)).join(',');\n`,
    );

    // Allowlisted file exceeding its frozen maxCount (maxCount = 1 for blend-laws.ts, adding 2) -> MUST FAIL
    writeFileSync(
      join(dir, 'packages/barocss-cad/src/blend/blend-laws.ts'),
      `const r = (v: number) => Math.round(v * 1e6);
       export const k1 = (p: number[]) => p.map(v => Math.round(v * 1e6)).join(':');
       export const k2 = (p: number[]) => p.map(r).join(':');\n`,
    );

    const report = scanKernelAntipatterns(dir);
    assert.equal(report.ok, false);
    assert.equal(report.violations.length, 2);
    assert.ok(report.violations.every(v => v.rule === 'ARRAY_MAP_ROUND_JOIN_KEY'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
