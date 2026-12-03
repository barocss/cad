// CG6 S1 (DA-4): a project held in memory — for tests, and where neither a folder nor the browser's storage is offered
// (Save then downloads, as before).
import { sha256Hex } from '@barocss/cad-model/doc';
import { checkPath, isUnder, refusal, type ProjectStore, type StoreEntry } from './store';

export function memoryStore(name = 'Project'): ProjectStore & { files: Map<string, { bytes: Uint8Array; tag: string; sha256: string }> } {
  const files = new Map<string, { bytes: Uint8Array; tag: string; sha256: string }>();
  let serial = 0;
  return {
    kind: 'memory', name, files,
    async list(dir) {
      const out: StoreEntry[] = [];
      for (const [path, f] of files) if (isUnder(path, dir)) out.push({ path, size: f.bytes.length, tag: f.tag });
      return out.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
    },
    async read(path) {
      checkPath(path);
      const f = files.get(path);
      return f ? { bytes: f.bytes.slice(), tag: f.tag, sha256: f.sha256 } : null;
    },
    async write(path, bytes, o = {}) {
      checkPath(path);
      const current = files.get(path);
      const had = current?.tag ?? null;
      const hadSha = current?.sha256 ?? null;
      if (o.expect !== undefined && o.expect !== had) throw refusal('STORAGE_CHANGED', `${path} changed since it was read`);
      if (o.expectSha256 !== undefined && o.expectSha256 !== hadSha) throw refusal('STORAGE_CHANGED', `${path} changed since it was read`);
      const tag = `m${++serial}`;
      const sha256 = sha256Hex(bytes);
      files.set(path, { bytes: bytes.slice(), tag, sha256 });
      return { tag, sha256 };
    },
    async remove(path, { expect, expectSha256 } = {}) {
      checkPath(path);
      const current = files.get(path);
      if (expect !== undefined && current?.tag !== expect) throw refusal('STORAGE_CHANGED', `${path} changed since it was read`);
      if (expectSha256 !== undefined && current?.sha256 !== expectSha256) throw refusal('STORAGE_CHANGED', `${path} changed since it was read`);
      files.delete(path);
    },
  };
}
