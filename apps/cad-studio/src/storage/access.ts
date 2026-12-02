// CG6 S1 (DA-4): opening a project in the browser. A folder on disk where the browser offers the folder picker
// (showDirectoryPicker); otherwise a project in the browser's own private file system, which every current browser has.
// The last folder's handle is kept in IndexedDB, so Reopen finds it after a reload; the browser asks the person again
// for access (on a click) before it is read.
import { handleStore, type DirHandle, type HandleStoreScope } from './handleStore';
import type { ProjectStore } from './store';

type Permission = 'granted' | 'denied' | 'prompt';
interface PermissionHandle { queryPermission?(o: { mode: 'readwrite' }): Promise<Permission>; requestPermission?(o: { mode: 'readwrite' }): Promise<Permission> }
type PickerWindow = { showDirectoryPicker?(o?: { mode?: 'readwrite'; id?: string }): Promise<DirHandle> };
type StorageWithDir = { getDirectory?(): Promise<DirHandle>; persist?(): Promise<boolean> };

/** Whether the browser lets the person pick a folder on disk. */
export const canPickFolder = () => typeof window !== 'undefined' && typeof (window as unknown as PickerWindow).showDirectoryPicker === 'function';
/** Whether the browser keeps project files of its own (the origin-private file system). */
export const canKeepInBrowser = () => typeof navigator !== 'undefined' && typeof (navigator.storage as unknown as StorageWithDir | undefined)?.getDirectory === 'function';

/** A folder the person picks (null when they cancel); kept as the one Reopen offers. */
export async function pickFolder(): Promise<ProjectStore | null> {
  let dir: DirHandle;
  try { dir = await (window as unknown as PickerWindow).showDirectoryPicker!({ mode: 'readwrite', id: 'barocss-project' }); }
  catch (e) { if ((e as { name?: string })?.name === 'AbortError') return null; throw e; }
  await remember(dir);
  const scope = await resolveFolderScope(dir);
  return handleStore(dir, 'folder', scope);
}

const PROJECTS = 'projects';
async function browserRoot(): Promise<DirHandle> {
  const storage = navigator.storage as unknown as StorageWithDir;
  // (Asked once, best effort: kept data is then not dropped when the browser runs short of space.)
  void storage.persist?.().catch(() => false);
  return (await storage.getDirectory!()).getDirectoryHandle(PROJECTS, { create: true });
}
/** A project kept in this browser, by name (made when new). */
export async function browserProject(name: string): Promise<ProjectStore> {
  const dir = await (await browserRoot()).getDirectoryHandle(name, { create: true });
  return handleStore(dir, 'browser', { browserProject: name });
}
/** The projects kept in this browser, by name. */
export async function browserProjects(): Promise<string[]> {
  const out: string[] = [];
  for await (const [name, h] of (await browserRoot()).entries()) if (h.kind === 'directory') out.push(name);
  return out.sort();
}

// ——— the last folder, for Reopen
const DB = 'studio.projects', STORE = 'handles', RECENT = 'recent';
function openDb(): Promise<IDBDatabase | null> {
  return new Promise(resolve => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null);
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE);
      r.onsuccess = () => resolve(r.result); r.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}
async function remember(dir: DirHandle): Promise<void> {
  const db = await openDb(); if (!db) return;
  try { await new Promise<void>(resolve => { const t = db.transaction(STORE, 'readwrite'); t.objectStore(STORE).put(dir, RECENT); t.oncomplete = t.onerror = t.onabort = () => resolve(); }); }
  catch { /* a handle the browser cannot keep: Reopen then not offered */ } finally { db.close(); }
}
/** The last folder picked, when the browser kept its handle (its name, to offer Reopen). */
export async function recentFolder(): Promise<DirHandle | null> {
  const db = await openDb(); if (!db) return null;
  try { return await new Promise<DirHandle | null>(resolve => { const r = db.transaction(STORE, 'readonly').objectStore(STORE).get(RECENT); r.onsuccess = () => resolve((r.result as DirHandle) ?? null); r.onerror = () => resolve(null); }); }
  catch { return null; } finally { db.close(); }
}
/** The last folder reopened (call on a click: the browser may ask the person for access again); null when refused. */
export async function reopenFolder(dir: DirHandle): Promise<ProjectStore | null> {
  const h = dir as unknown as PermissionHandle, mode = { mode: 'readwrite' as const };
  let state = await h.queryPermission?.(mode) ?? 'granted';
  if (state === 'prompt') state = await h.requestPermission?.(mode) ?? 'denied';
  if (state !== 'granted') return null;
  const scope = await resolveFolderScope(dir);
  return handleStore(dir, 'folder', scope);
}

// ——— canonical same-origin native folder lock scopes (by FileSystemHandle.isSameEntry)
const SCOPE_DB = 'studio.folderScopes', SCOPE_STORE = 'scopes', MAX_FOLDER_SCOPES = 64;
interface StoredFolderScope { id: string; handle: DirHandle; usedAt: number }
const memoryFolderScopes: StoredFolderScope[] = [];

function openScopeDb(): Promise<IDBDatabase | null> {
  return new Promise(resolve => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null);
      const r = indexedDB.open(SCOPE_DB, 1);
      r.onupgradeneeded = () => {
        if (!r.result.objectStoreNames.contains(SCOPE_STORE)) {
          r.result.createObjectStore(SCOPE_STORE, { keyPath: 'id' });
        }
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => resolve(null);
      r.onblocked = () => resolve(null);
    } catch { resolve(null); }
  });
}

async function readFolderScopes(db: IDBDatabase): Promise<StoredFolderScope[]> {
  try {
    return await new Promise<StoredFolderScope[]>(resolve => {
      const req = db.transaction(SCOPE_STORE, 'readonly').objectStore(SCOPE_STORE).getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result as StoredFolderScope[] : []);
      req.onerror = () => resolve([]);
    });
  } catch { return []; }
}

async function writeFolderScopes(db: IDBDatabase, put: StoredFolderScope[], removeIds: readonly string[]): Promise<boolean> {
  try {
    return await new Promise<boolean>(resolve => {
      const tx = db.transaction(SCOPE_STORE, 'readwrite');
      const store = tx.objectStore(SCOPE_STORE);
      for (const entry of put) store.put(entry);
      for (const id of removeIds) store.delete(id);
      tx.oncomplete = () => resolve(true);
      tx.onerror = tx.onabort = () => resolve(false);
    });
  } catch { return false; }
}

const freshFolderId = () => typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
  ? crypto.randomUUID()
  : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

async function resolveFolderScope(dir: DirHandle): Promise<HandleStoreScope | undefined> {
  if (typeof dir.isSameEntry !== 'function') return undefined;
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (!locks?.request) return { folder: null };
  return locks.request('barocss:folder:scope-registry', async () => {
    const db = await openScopeDb();
    try {
      if (db) {
        const entries = (await readFolderScopes(db)).sort((a, b) => b.usedAt - a.usedAt);
        for (const entry of entries) {
          try {
            if (await dir.isSameEntry!(entry.handle)) {
              await writeFolderScopes(db, [{ id: entry.id, handle: dir, usedAt: Date.now() }], []);
              return { folder: entry.id };
            }
          } catch { /* Stale or revoked stored handle: skip and check remaining entries. */ }
        }
        const id = freshFolderId();
        const expiredIds = entries.slice(MAX_FOLDER_SCOPES - 1).map(entry => entry.id);
        if (await writeFolderScopes(db, [{ id, handle: dir, usedAt: Date.now() }], expiredIds)) {
          return { folder: id };
        }
      }
      for (const entry of memoryFolderScopes) {
        try {
          if (await dir.isSameEntry!(entry.handle)) {
            entry.usedAt = Date.now();
            return { folder: entry.id };
          }
        } catch { /* Ignore non-comparable mock handle. */ }
      }
      const id = freshFolderId();
      memoryFolderScopes.unshift({ id, handle: dir, usedAt: Date.now() });
      if (memoryFolderScopes.length > MAX_FOLDER_SCOPES) memoryFolderScopes.length = MAX_FOLDER_SCOPES;
      return { folder: id };
    } finally { db?.close(); }
  });
}
