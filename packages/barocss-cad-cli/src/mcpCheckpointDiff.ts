// Pure-TypeScript checkpoint/restore/diff contract for structured MCP (#4794).
// Zero runtime imports.

export interface McpCheckpointEntry {
  readonly id: string;
  readonly label: string;
  readonly revision: number;
  readonly entityHashes: ReadonlyMap<string, string>;
}

export interface McpCheckpointDiff {
  readonly fromId: string;
  readonly toId: string;
  readonly fromRevision: number;
  readonly toRevision: number;
  readonly addedIds: readonly string[];
  readonly modifiedIds: readonly string[];
  readonly removedIds: readonly string[];
  readonly unchangedCount: number;
}

export interface McpRestoreDecision {
  readonly allowed: boolean;
  readonly reason: 'ok' | 'not_found' | 'revision_mismatch';
  readonly target: McpCheckpointEntry | null;
  readonly diff: McpCheckpointDiff | null;
}

function assertRevision(revision: number, name: string): void {
  if (typeof revision !== 'number' || !Number.isInteger(revision) || revision < 0) {
    throw new RangeError(`${name} must be a non-negative integer`);
  }
}

export function createMcpCheckpoint(
  id: string,
  label: string,
  revision: number,
  entityHashes: ReadonlyArray<readonly [string, string]>,
): McpCheckpointEntry {
  if (!id || typeof id !== 'string') {
    throw new RangeError('checkpoint id must be a non-empty string');
  }
  if (typeof label !== 'string') {
    throw new RangeError('checkpoint label must be a string');
  }
  assertRevision(revision, 'revision');
  if (!Array.isArray(entityHashes)) {
    throw new RangeError('entityHashes must be an array of [entityId, hash] tuples');
  }

  const map = new Map<string, string>();
  for (let i = 0; i < entityHashes.length; i += 1) {
    const pair = entityHashes[i];
    if (!Array.isArray(pair) || pair.length !== 2 || !pair[0] || typeof pair[0] !== 'string' || typeof pair[1] !== 'string') {
      throw new RangeError(`entityHashes[${i}] must be a [nonEmptyId, hashString] tuple`);
    }
    map.set(pair[0], pair[1]);
  }

  return { id, label, revision, entityHashes: map };
}

export function diffMcpCheckpoints(
  from: McpCheckpointEntry,
  to: McpCheckpointEntry,
): McpCheckpointDiff {
  const addedIds: string[] = [];
  const modifiedIds: string[] = [];
  const removedIds: string[] = [];
  let unchangedCount = 0;

  for (const [id, hash] of to.entityHashes.entries()) {
    const prevHash = from.entityHashes.get(id);
    if (prevHash === undefined) {
      addedIds.push(id);
    } else if (prevHash !== hash) {
      modifiedIds.push(id);
    } else {
      unchangedCount += 1;
    }
  }

  for (const id of from.entityHashes.keys()) {
    if (!to.entityHashes.has(id)) {
      removedIds.push(id);
    }
  }

  addedIds.sort((a, b) => a.localeCompare(b));
  modifiedIds.sort((a, b) => a.localeCompare(b));
  removedIds.sort((a, b) => a.localeCompare(b));

  return {
    fromId: from.id,
    toId: to.id,
    fromRevision: from.revision,
    toRevision: to.revision,
    addedIds,
    modifiedIds,
    removedIds,
    unchangedCount,
  };
}

export function evaluateMcpRestore(
  checkpoints: readonly McpCheckpointEntry[],
  targetId: string,
  current: McpCheckpointEntry,
  expectedRevision?: number,
): McpRestoreDecision {
  if (expectedRevision !== undefined) {
    assertRevision(expectedRevision, 'expectedRevision');
    if (expectedRevision !== current.revision) {
      return {
        allowed: false,
        reason: 'revision_mismatch',
        target: null,
        diff: null,
      };
    }
  }

  const target = checkpoints.find((cp) => cp.id === targetId) ?? null;
  if (!target) {
    return {
      allowed: false,
      reason: 'not_found',
      target: null,
      diff: null,
    };
  }

  return {
    allowed: true,
    reason: 'ok',
    target,
    diff: diffMcpCheckpoints(current, target),
  };
}
