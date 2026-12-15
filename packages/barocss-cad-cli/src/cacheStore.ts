// Disk-backed content-addressed Trusted Geometry Cache Store for `@barocss/cad-cli` (#3869).
// Deduplicates exact canonical B-Rep payloads by SHA-256 across documents & revisions under
// `<storeDir>/bodies/<sha[0..1]>/<sha>.brep.json` and stores manifests under
// `<storeDir>/manifests/<manifestKey>.json` using atomic writes and SHA-256 verification on read.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { TrustedGeometryCacheStore } from '@barocss/cad-model/doc';
import { sha256Hex } from '@barocss/cad-model/util/digest';
import { writeAtomicBytes } from './refusal.ts';

const HEX64_RE = /^[0-9a-f]{64}$/;

/** Default local trusted geometry cache store directory (`~/.barocss-cad/cache`). */
export function defaultTrustedCacheStoreDir(): string {
  return join(homedir(), '.barocss-cad', 'cache');
}

/** Filesystem-backed content-addressed `TrustedGeometryCacheStore` with atomic writes & SHA-256 verification. */
export class FileSystemTrustedCacheStore implements TrustedGeometryCacheStore {
  readonly rootDir: string;

  constructor(rootDir: string = defaultTrustedCacheStoreDir()) {
    this.rootDir = resolve(rootDir);
  }

  private bodyPath(sha256: string): string {
    return join(this.rootDir, 'bodies', sha256.slice(0, 2), `${sha256}.brep.json`);
  }

  private manifestPath(manifestKey: string): string {
    return join(this.rootDir, 'manifests', `${manifestKey}.json`);
  }

  private meshPath(manifestKey: string): string {
    return join(this.rootDir, 'meshes', `${manifestKey}.bin`);
  }

  putBody(sha256: string, bytes: Uint8Array): void {
    if (!HEX64_RE.test(sha256)) {
      throw new Error(`[VALUE] Invalid body sha256 "${sha256}".`);
    }
    const target = this.bodyPath(sha256);
    if (existsSync(target)) return;
    if (sha256Hex(bytes) !== sha256) {
      throw new Error(`[CONTAINER_DAMAGED] Body bytes do not match sha256 ${sha256.slice(0, 12)}…`);
    }
    writeAtomicBytes(target, bytes);
  }

  getBody(sha256: string): Uint8Array | null {
    if (!HEX64_RE.test(sha256)) return null;
    const target = this.bodyPath(sha256);
    if (!existsSync(target)) return null;
    try {
      const buf = readFileSync(target);
      const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
      if (sha256Hex(bytes) !== sha256) return null;
      return new Uint8Array(bytes);
    } catch {
      return null;
    }
  }

  hasBody(sha256: string): boolean {
    return HEX64_RE.test(sha256) && existsSync(this.bodyPath(sha256));
  }

  putManifest(manifestKey: string, manifestBytes: Uint8Array): void {
    if (!HEX64_RE.test(manifestKey)) {
      throw new Error(`[VALUE] Invalid manifest key "${manifestKey}".`);
    }
    writeAtomicBytes(this.manifestPath(manifestKey), manifestBytes);
  }

  getManifest(manifestKey: string): Uint8Array | null {
    if (!HEX64_RE.test(manifestKey)) return null;
    const target = this.manifestPath(manifestKey);
    if (!existsSync(target)) return null;
    try {
      const buf = readFileSync(target);
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    } catch {
      return null;
    }
  }

  putDisplayMesh(manifestKey: string, meshBytes: Uint8Array): void {
    if (!HEX64_RE.test(manifestKey)) return;
    writeAtomicBytes(this.meshPath(manifestKey), meshBytes);
  }

  getDisplayMesh(manifestKey: string): Uint8Array | null {
    if (!HEX64_RE.test(manifestKey)) return null;
    const target = this.meshPath(manifestKey);
    if (!existsSync(target)) return null;
    try {
      const buf = readFileSync(target);
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    } catch {
      return null;
    }
  }

  stats(): { readonly bodyCount: number; readonly manifestCount: number; readonly totalBodyBytes: number } {
    let bodyCount = 0;
    let totalBodyBytes = 0;
    const bodiesDir = join(this.rootDir, 'bodies');
    if (existsSync(bodiesDir)) {
      for (const prefix of readdirSync(bodiesDir)) {
        const sub = join(bodiesDir, prefix);
        try {
          if (!statSync(sub).isDirectory()) continue;
          for (const file of readdirSync(sub)) {
            if (!file.endsWith('.brep.json')) continue;
            bodyCount++;
            totalBodyBytes += statSync(join(sub, file)).size;
          }
        } catch {
          // ignore unreadable entry
        }
      }
    }
    let manifestCount = 0;
    const manifestsDir = join(this.rootDir, 'manifests');
    if (existsSync(manifestsDir)) {
      mkdirSync(manifestsDir, { recursive: true });
      for (const file of readdirSync(manifestsDir)) {
        if (file.endsWith('.json')) manifestCount++;
      }
    }
    return { bodyCount, manifestCount, totalBodyBytes };
  }
}
