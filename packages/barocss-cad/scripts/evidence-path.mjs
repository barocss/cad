import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export const DEFAULT_EVIDENCE_BASE = join(tmpdir(), 'barocss-cad-evidence');

export function resolveEvidenceRoot(envVarName, ...subpath) {
  const explicit = process.env[envVarName];
  if (explicit) return resolve(explicit);
  const base = process.env.BAROCSS_EVIDENCE_DIR
    ? resolve(process.env.BAROCSS_EVIDENCE_DIR)
    : DEFAULT_EVIDENCE_BASE;
  return resolve(base, ...subpath);
}
