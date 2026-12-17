import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  PORTABLE_LIBRARY_FORMAT,
  PORTABLE_LIBRARY_REMOVED_DIR,
  PROVENANCE_ADVISORY_NOTICE,
  PortableLibraryError,
  PortableLibraryStore,
  applyLibraryItemToDesign,
  assertLibraryOperationPermission,
  computeItemRevision,
  createPortableLibraryItem,
  isNetworkMountPath,
  parsePortableLibraryManifest,
  validatePortableLibraryItem,
} from '../src/portableLibrary.ts';

function withTempDir(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'bcadlib-test-'));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('portableLibrary (barocss-library/1)', () => {
  it('validates manifest, numeric bounds, revision hashing, and revision-pinned application', () => {
    const manifestJson = JSON.stringify({
      format: PORTABLE_LIBRARY_FORMAT,
      id: 'team-standards',
      name: 'Team Engineering Library',
      provenance: {
        license: 'CC-BY-4.0',
        author: 'Materials Team',
        sourceUrl: 'https://example.com/materials',
      },
    });
    const manifest = parsePortableLibraryManifest(manifestJson);
    assert.equal(manifest.format, PORTABLE_LIBRARY_FORMAT);
    assert.equal(manifest.provenance.license, 'CC-BY-4.0');

    assert.throws(
      () => parsePortableLibraryManifest(JSON.stringify({ format: 'unknown/0', id: 'bad', name: 'Bad', provenance: { license: 'MIT' } })),
      (err: unknown) => err instanceof PortableLibraryError && err.code === 'INVALID_MANIFEST',
    );

    const al6061V1 = createPortableLibraryItem({
      kind: 'material',
      id: 'al-6061-t6',
      name: 'Aluminum 6061-T6',
      densityKgM3: 2700,
      youngsModulusPa: 68.9e9,
      poissonsRatio: 0.33,
      provenance: { license: 'MIT', author: 'CAD Team' },
    });
    const al6061V2 = createPortableLibraryItem({
      kind: 'material',
      id: 'al-6061-t6',
      name: 'Aluminum 6061-T6',
      densityKgM3: 2710,
      youngsModulusPa: 68.9e9,
      poissonsRatio: 0.33,
      provenance: { license: 'MIT', author: 'CAD Team' },
    });
    assert.notEqual(al6061V1.revision, al6061V2.revision);
    assert.equal(
      al6061V1.revision,
      computeItemRevision({
        kind: 'material',
        id: 'al-6061-t6',
        name: 'Aluminum 6061-T6',
        densityKgM3: 2700,
        youngsModulusPa: 68.9e9,
        poissonsRatio: 0.33,
        provenance: { license: 'MIT', author: 'CAD Team' },
      }),
    );

    // Invalid numeric bounds rejected
    assert.throws(
      () =>
        createPortableLibraryItem({
          kind: 'material',
          id: 'bad-density',
          name: 'Bad Density',
          densityKgM3: 0,
          provenance: { license: 'MIT' },
        }),
      (err: unknown) => err instanceof PortableLibraryError && err.code === 'INVALID_ITEM',
    );
    assert.throws(
      () =>
        createPortableLibraryItem({
          kind: 'appearance',
          id: 'bad-color',
          name: 'Bad Color',
          baseColorSrgb: [1.2, 0.2, 0.2],
          opacity: 1,
          roughness: 0.4,
          provenance: { license: 'MIT' },
        }),
      (err: unknown) => err instanceof PortableLibraryError && err.code === 'INVALID_ITEM',
    );
    assert.throws(
      () =>
        createPortableLibraryItem({
          kind: 'appearance',
          id: 'bad-opacity',
          name: 'Bad Opacity',
          baseColorSrgb: [0.5, 0.5, 0.5],
          opacity: -0.1,
          roughness: 0.4,
          provenance: { license: 'MIT' },
        }),
      (err: unknown) => err instanceof PortableLibraryError && err.code === 'INVALID_ITEM',
    );

    // Revision tampering rejected
    assert.throws(
      () => validatePortableLibraryItem({ ...al6061V1, revision: 'sha256:0000' }),
      (err: unknown) => err instanceof PortableLibraryError && err.code === 'REVISION_MISMATCH',
    );

    // Applying a new revision preserves existing pinned revision unless replaceExisting is true
    const refsAfterV1 = applyLibraryItemToDesign([], manifest.id, al6061V1);
    const refsAfterV2 = applyLibraryItemToDesign(refsAfterV1, manifest.id, al6061V2);
    assert.equal(refsAfterV2.length, 2);
    assert.equal(refsAfterV2[0].revision, al6061V1.revision);
    assert.equal(refsAfterV2[1].revision, al6061V2.revision);
    assert.equal(refsAfterV2[0].provenanceNotice, PROVENANCE_ADVISORY_NOTICE);
  });

  it('initializes folders before manifest, writes atomically, scans cleanly, and rejects duplicate IDs', () => {
    withTempDir((root) => {
      const store = new PortableLibraryStore(root);
      const { manifestPath } = store.initializeLibrary({
        id: 'acme-lib',
        name: 'ACME Standard Library',
        provenance: { license: 'Apache-2.0' },
      });
      assert.equal(existsSync(manifestPath), true);
      assert.equal(existsSync(join(root, 'materials')), true);
      assert.equal(existsSync(join(root, 'appearances')), true);

      const { item: mat } = store.writeItem({
        kind: 'material',
        id: 'steel-304',
        name: 'Stainless Steel 304',
        densityKgM3: 8000,
        provenance: { license: 'Apache-2.0' },
      });
      store.writeItem({
        kind: 'appearance',
        id: 'brushed-metal',
        name: 'Brushed Metal',
        baseColorSrgb: [0.78, 0.79, 0.81],
        opacity: 1,
        roughness: 0.35,
        metallic: 0.9,
        provenance: { license: 'Apache-2.0' },
      });

      const scanned = store.scanLibrary();
      assert.equal(scanned.materials.length, 1);
      assert.equal(scanned.appearances.length, 1);
      assert.equal(scanned.materials[0].revision, mat.revision);
      assert.equal(scanned.readOnly, false);

      // Duplicate ID stored under another filename must fail scan
      writeFileSync(
        join(root, 'materials', 'steel-304-dup.json'),
        readFileSync(join(root, 'materials', 'steel-304.json'), 'utf8'),
      );
      assert.throws(
        () => store.scanLibrary(),
        (err: unknown) => err instanceof PortableLibraryError && err.code === 'DUPLICATE_ITEM_ID',
      );
    });
  });

  it('soft-deletes to .removed/<kind>/ with collision suffix, excludes from scan, and restores cleanly', () => {
    withTempDir((root) => {
      const store = new PortableLibraryStore(root);
      store.initializeLibrary({
        id: 'trash-test',
        name: 'Trash Test',
        provenance: { license: 'MIT' },
      });
      store.writeItem({
        kind: 'material',
        id: 'pla',
        name: 'PLA',
        densityKgM3: 1240,
        provenance: { license: 'MIT' },
      });
      const firstDelete = store.deleteItem('material', 'pla');
      assert.equal(firstDelete.fileName, 'pla.json');
      assert.equal(existsSync(join(root, PORTABLE_LIBRARY_REMOVED_DIR, 'materials', 'pla.json')), true);

      store.writeItem({
        kind: 'material',
        id: 'pla',
        name: 'PLA',
        densityKgM3: 1250,
        provenance: { license: 'MIT' },
      });
      const secondDelete = store.deleteItem('material', 'pla');
      assert.equal(secondDelete.fileName, 'pla-1.json');

      const scanned = store.scanLibrary();
      assert.equal(scanned.materials.length, 0);
      assert.equal(scanned.stats.skippedRemovedEntries, 1);

      const restored = store.restoreRemovedItem('material', secondDelete.fileName);
      if (restored.item.kind !== 'material') assert.fail('Expected restored item to be a material');
      assert.equal(restored.item.densityKgM3, 1250);
      assert.equal(store.scanLibrary().materials.length, 1);
    });
  });

  it('rejects symlinks and enforces scan file-count / byte-size caps', () => {
    withTempDir((root) => {
      const store = new PortableLibraryStore(root, {
        scanLimits: { maxFiles: 2, maxFileBytes: 512, maxTotalBytes: 1024 },
      });
      store.initializeLibrary({
        id: 'cap-lib',
        name: 'Cap Lib',
        provenance: { license: 'MIT' },
      });
      store.writeItem({
        kind: 'material',
        id: 'm1',
        name: 'M1',
        densityKgM3: 1000,
        provenance: { license: 'MIT' },
      });
      store.writeItem({
        kind: 'material',
        id: 'm2',
        name: 'M2',
        densityKgM3: 1100,
        provenance: { license: 'MIT' },
      });

      assert.throws(
        () => store.scanLibrary(),
        (err: unknown) => err instanceof PortableLibraryError && err.code === 'SCAN_LIMIT_EXCEEDED',
      );
    });

    withTempDir((root) => {
      const target = join(root, 'outside.json');
      writeFileSync(target, '{"evil":true}');
      const libDir = join(root, 'lib');
      const store = new PortableLibraryStore(libDir);
      store.initializeLibrary({
        id: 'sym-lib',
        name: 'Sym Lib',
        provenance: { license: 'MIT' },
      });
      const linkPath = join(libDir, 'materials', 'linked.json');
      symlinkSync(target, linkPath);

      assert.throws(
        () => store.scanLibrary(),
        (err: unknown) => err instanceof PortableLibraryError && err.code === 'SYMLINK_REJECTED',
      );
      assert.throws(
        () =>
          store.writeItem({
            kind: 'material',
            id: 'linked',
            name: 'Linked',
            densityKgM3: 1000,
            provenance: { license: 'MIT' },
          }),
        (err: unknown) => err instanceof PortableLibraryError && err.code === 'SYMLINK_REJECTED',
      );
    });
  });

  it('defaults network mounts to read-only and gates plugin location changes and AI writes', () => {
    assert.equal(isNetworkMountPath('\\\\nas.local\\cad-lib'), true);
    assert.equal(isNetworkMountPath('/Volumes/smb/cad-lib'), true);
    assert.equal(isNetworkMountPath('/tmp/local-cad-lib'), false);

    withTempDir((root) => {
      const readOnlyNetStore = new PortableLibraryStore(root, { isNetworkMount: true });
      assert.equal(readOnlyNetStore.readOnly, true);
      assert.throws(
        () =>
          readOnlyNetStore.initializeLibrary({
            id: 'net-lib',
            name: 'Net Lib',
            provenance: { license: 'MIT' },
          }),
        (err: unknown) => err instanceof PortableLibraryError && err.code === 'NETWORK_MOUNT_READ_ONLY',
      );

      const writableNetStore = new PortableLibraryStore(root, {
        isNetworkMount: true,
        allowNetworkWrite: true,
      });
      assert.equal(writableNetStore.readOnly, false);
      writableNetStore.initializeLibrary({
        id: 'net-lib',
        name: 'Net Lib',
        provenance: { license: 'MIT' },
      });
    });

    // Plugin cannot mutate library locations
    assert.throws(
      () => assertLibraryOperationPermission('register_location', { actor: 'plugin' }),
      (err: unknown) => err instanceof PortableLibraryError && err.code === 'PERMISSION_DENIED',
    );
    assert.throws(
      () => assertLibraryOperationPermission('change_location', { actor: 'ai-assistant', userApprovedFileWrite: true }),
      (err: unknown) => err instanceof PortableLibraryError && err.code === 'PERMISSION_DENIED',
    );
    assert.equal(
      assertLibraryOperationPermission('register_location', { actor: 'app-settings' }).permissionGroup,
      'settings',
    );

    // AI assistant writes are classified under 'file' and require approval
    assert.throws(
      () => assertLibraryOperationPermission('write_item', { actor: 'ai-assistant' }),
      (err: unknown) => err instanceof PortableLibraryError && err.code === 'APPROVAL_REQUIRED',
    );
    const approved = assertLibraryOperationPermission('write_item', {
      actor: 'ai-assistant',
      userApprovedFileWrite: true,
    });
    assert.equal(approved.allowed, true);
    assert.equal(approved.permissionGroup, 'file');
    assert.equal(approved.requiresApproval, true);
  });
});
