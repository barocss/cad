// Semantic parameter/feature diff and unified Code-CAD text diff between two StudioDoc revisions.
import { featureId, type StudioDoc } from '@barocss/cad-model/doc';
import { extractDocumentMetadata } from './ast.js';
import { studioDocToCodeCad } from './emitter.js';

export interface CodeCadDiffReport {
  readonly identical: boolean;
  readonly addedParameters: readonly string[];
  readonly removedParameters: readonly string[];
  readonly changedParameters: readonly { readonly name: string; readonly before: number; readonly after: number }[];
  readonly addedNodes: readonly string[];
  readonly removedNodes: readonly string[];
  readonly changedNodes: readonly string[];
  readonly addedDocumentFields: readonly string[];
  readonly removedDocumentFields: readonly string[];
  readonly changedDocumentFields: readonly string[];
  readonly unifiedLines: readonly string[];
}

/** Maximum flat `Int32Array` cell budget (`(m' + 1) * (n' + 1) <= 1_000_000`, <= 4 MiB) for exact LCS diffing (#4108). */
export const MAX_LCS_DIFF_CELLS = 1_000_000;

function computeBoundedUnifiedDiff(codeA: readonly string[], codeB: readonly string[]): string[] {
  const m = codeA.length;
  const n = codeB.length;

  // 1. O(min(m, n)) common prefix & suffix trimming so localized edits in huge docs shrink to a tiny middle window.
  let prefix = 0;
  const minLen = Math.min(m, n);
  while (prefix < minLen && codeA[prefix] === codeB[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < m - prefix
    && suffix < n - prefix
    && codeA[m - 1 - suffix] === codeB[n - 1 - suffix]
  ) {
    suffix++;
  }

  const unifiedLines: string[] = [];
  for (let p = 0; p < prefix; p++) {
    unifiedLines.push(`  ${codeA[p]}`);
  }

  const midM = m - prefix - suffix;
  const midN = n - prefix - suffix;

  if (midM === 0) {
    for (let j = 0; j < midN; j++) {
      unifiedLines.push(`+ ${codeB[prefix + j]}`);
    }
  } else if (midN === 0) {
    for (let i = 0; i < midM; i++) {
      unifiedLines.push(`- ${codeA[prefix + i]}`);
    }
  } else if ((midM + 1) * (midN + 1) <= MAX_LCS_DIFF_CELLS) {
    // 2. Bounded flat Int32Array exact LCS DP (<= 4 MiB max allocation).
    const stride = midN + 1;
    const dp = new Int32Array((midM + 1) * stride);
    for (let i = midM - 1; i >= 0; i--) {
      const aLine = codeA[prefix + i];
      const rowOffset = i * stride;
      const nextRowOffset = (i + 1) * stride;
      for (let j = midN - 1; j >= 0; j--) {
        if (aLine === codeB[prefix + j]) {
          dp[rowOffset + j] = dp[nextRowOffset + j + 1] + 1;
        } else {
          const down = dp[nextRowOffset + j];
          const right = dp[rowOffset + j + 1];
          dp[rowOffset + j] = down >= right ? down : right;
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < midM || j < midN) {
      if (i < midM && j < midN && codeA[prefix + i] === codeB[prefix + j]) {
        unifiedLines.push(`  ${codeA[prefix + i]}`);
        i++;
        j++;
      } else if (j < midN && (i === midM || dp[i * stride + j + 1] >= dp[(i + 1) * stride + j])) {
        unifiedLines.push(`+ ${codeB[prefix + j]}`);
        j++;
      } else {
        unifiedLines.push(`- ${codeA[prefix + i]}`);
        i++;
      }
    }
  } else {
    // 3. Linear-time O(midM + midN) fallback when changed middle exceeds MAX_LCS_DIFF_CELLS (prevents OOM / event-loop stall).
    for (let i = 0; i < midM; i++) {
      unifiedLines.push(`- ${codeA[prefix + i]}`);
    }
    for (let j = 0; j < midN; j++) {
      unifiedLines.push(`+ ${codeB[prefix + j]}`);
    }
  }

  for (let s = suffix - 1; s >= 0; s--) {
    unifiedLines.push(`  ${codeA[m - 1 - s]}`);
  }

  return unifiedLines;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter(k => obj[k] !== undefined)
    .sort();
  return `{${keys.map(k => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

/** Compute both a semantic parameter/feature diff and a readable unified Code-CAD text diff. */
export function diffCodeCadDocs(docA: StudioDoc, docB: StudioDoc): CodeCadDiffReport {
  const codeA = studioDocToCodeCad(docA, { includeHeader: false }).trimEnd().split('\n');
  const codeB = studioDocToCodeCad(docB, { includeHeader: false }).trimEnd().split('\n');

  const addedParameters: string[] = [];
  const removedParameters: string[] = [];
  const changedParameters: { readonly name: string; readonly before: number; readonly after: number }[] = [];

  for (const k of Object.keys(docB.parameters)) {
    if (!Object.hasOwn(docA.parameters, k)) addedParameters.push(k);
    else if (Math.abs(docA.parameters[k] - docB.parameters[k]) > 1e-12) {
      changedParameters.push({ name: k, before: docA.parameters[k], after: docB.parameters[k] });
    }
  }
  for (const k of Object.keys(docA.parameters)) {
    if (!Object.hasOwn(docB.parameters, k)) removedParameters.push(k);
  }

  const mapA = new Map(docA.nodes.map((n, i) => [featureId(docA.nodes, i), canonicalJson(n)]));
  const mapB = new Map(docB.nodes.map((n, i) => [featureId(docB.nodes, i), canonicalJson(n)]));
  const addedNodes: string[] = [];
  const removedNodes: string[] = [];
  const changedNodes: string[] = [];

  for (const [id, json] of mapB) {
    if (!mapA.has(id)) addedNodes.push(id);
    else if (mapA.get(id) !== json) changedNodes.push(id);
  }
  for (const id of mapA.keys()) {
    if (!mapB.has(id)) removedNodes.push(id);
  }

  const metaA = extractDocumentMetadata(docA);
  const metaB = extractDocumentMetadata(docB);
  const addedDocumentFields: string[] = [];
  const removedDocumentFields: string[] = [];
  const changedDocumentFields: string[] = [];

  for (const k of Object.keys(metaB)) {
    if (!Object.hasOwn(metaA, k)) addedDocumentFields.push(k);
    else if (canonicalJson(metaA[k]) !== canonicalJson(metaB[k])) changedDocumentFields.push(k);
  }
  for (const k of Object.keys(metaA)) {
    if (!Object.hasOwn(metaB, k)) removedDocumentFields.push(k);
  }

  const unifiedLines = computeBoundedUnifiedDiff(codeA, codeB);

  const identical =
    addedParameters.length === 0
    && removedParameters.length === 0
    && changedParameters.length === 0
    && addedNodes.length === 0
    && removedNodes.length === 0
    && changedNodes.length === 0
    && addedDocumentFields.length === 0
    && removedDocumentFields.length === 0
    && changedDocumentFields.length === 0
    && canonicalJson(docA.outputs) === canonicalJson(docB.outputs);

  return {
    identical,
    addedParameters,
    removedParameters,
    changedParameters,
    addedNodes,
    removedNodes,
    changedNodes,
    addedDocumentFields,
    removedDocumentFields,
    changedDocumentFields,
    unifiedLines,
  };
}
